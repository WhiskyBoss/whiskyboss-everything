/* WhiskyBoss Everything — pro-gis-ui.js
   GIS 地圖編輯器 UI（site #1002, pro 模組）。
   向量地圖畫布（平移/縮放/經緯網/比例尺/指北針）、圖層管理、繪圖與頂點
   編輯、屬性表、空間分析（緩衝/交集/空間連接/量測/最近城市/半徑人口
   估計）、路網路徑（A* 與 Dijkstra 比較）、面量圖（choropleth）、
   GeoJSON 匯入/匯出、VFS 存讀。
   核心 KOS.pro.gis 由 pro-gis 核心檔先行載入；本檔以防禦式 adapter 使用它：
   每個核心呼叫都驗證回傳形狀，形狀不符或核心缺席時改用本檔內建的
   同名幾何實作，確保 UI 在任何載入順序下都能運作。
   地圖為教學示意，非官方邊界/資料；非專業設計依據。
   Plain script, no modules, no external dependencies. zh-TW UI. */
var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.pro = KOS.pro || {};

(function () {
  'use strict';

  /* ================================================================ */
  /* 小工具                                                            */
  /* ================================================================ */

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, fallback) {
    var n = typeof v === 'number' ? v : parseFloat(v);
    return isFinite(n) ? n : (fallback || 0);
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  var uidSeq = 1;
  function uid(prefix) {
    uidSeq += 1;
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + uidSeq.toString(36);
  }
  function fmt(n, digits) {
    if (!isFinite(n)) return '—';
    var d = digits == null ? 2 : digits;
    return Number(n).toLocaleString('zh-TW', {
      minimumFractionDigits: d, maximumFractionDigits: d
    });
  }
  function fmtInt(n) {
    if (!isFinite(n)) return '—';
    return Math.round(n).toLocaleString('zh-TW');
  }
  function fmtKm(km) {
    if (!isFinite(km)) return '—';
    if (km < 1) return fmt(km * 1000, 0) + ' m';
    if (km < 100) return fmt(km, 2) + ' km';
    return fmt(km, 1) + ' km';
  }
  function fmtArea(km2) {
    if (!isFinite(km2)) return '—';
    if (km2 < 0.01) return fmt(km2 * 1000000, 0) + ' m²';
    if (km2 < 100) return fmt(km2, 3) + ' km²';
    return fmt(km2, 1) + ' km²';
  }
  function fmtLonLat(lon, lat) {
    if (!isFinite(lon) || !isFinite(lat)) return '—';
    return Math.abs(lon).toFixed(5) + '°' + (lon >= 0 ? 'E' : 'W') + ', ' +
      Math.abs(lat).toFixed(5) + '°' + (lat >= 0 ? 'N' : 'S');
  }
  function clone(obj) {
    if (obj == null) return obj;
    try { return JSON.parse(JSON.stringify(obj)); } catch (e) { return obj; }
  }
  function notify(title, body) {
    try { if (KOS.notify) KOS.notify(title, body, '🗺️'); } catch (e) { /* ignore */ }
  }
  function core() {
    try { return (KOS.pro && KOS.pro.gis) || null; } catch (e) { return null; }
  }
  /* 呼叫核心函式並驗證；失敗回傳 undefined，呼叫端改用 fallback。 */
  function coreCall(name, args, validate) {
    var c = core();
    if (!c || typeof c[name] !== 'function') return undefined;
    try {
      var out = c[name].apply(c, args || []);
      if (validate && !validate(out)) return undefined;
      return out;
    } catch (e) { return undefined; }
  }
  function isCoordPair(v) {
    return Array.isArray(v) && v.length >= 2 && isNum(+v[0]) && isNum(+v[1]) &&
      Math.abs(+v[0]) <= 540 && Math.abs(+v[1]) <= 270;
  }
  function isCoordList(v) {
    return Array.isArray(v) && v.length >= 2 && v.every(isCoordPair);
  }

  var PALETTE = ['#e4572e', '#2e86ab', '#57a773', '#f2b134', '#8e6cc8',
    '#d64570', '#3aa6a0', '#7a5c2e', '#4c6fff', '#c0ca33'];
  var CHORO_PALETTES = {
    '藍色階': ['#eff3ff', '#c6dbef', '#9ecae1', '#6baed6', '#3182bd', '#08519c'],
    '綠色階': ['#edf8e9', '#c7e9c0', '#a1d99b', '#74c476', '#31a354', '#006d2c'],
    '橘紅階': ['#feedde', '#fdd0a2', '#fdae6b', '#fd8d3c', '#e6550d', '#a63603'],
    '紫色階': ['#f2f0f7', '#dadaeb', '#bcbddc', '#9e9ac8', '#756bb1', '#54278f'],
    '紅黃綠': ['#d73027', '#fc8d59', '#fee08b', '#d9ef8b', '#91cf60', '#1a9850']
  };

  /* ================================================================ */
  /* 內建幾何（核心缺席/形狀不符時的 fallback，公式與核心同義）          */
  /* ================================================================ */

  var EARTH_R_KM = 6371.0088;
  var DEG = Math.PI / 180;

  function fbHaversineKm(a, b) {
    var dLat = (b[1] - a[1]) * DEG;
    var dLon = (b[0] - a[0]) * DEG;
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(a[1] * DEG) * Math.cos(b[1] * DEG) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * EARTH_R_KM * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  function haversineKm(a, b) {
    var out = coreCall('haversineKm', [a, b], isNum);
    if (out === undefined) out = coreCall('haversineKm', [a[0], a[1], b[0], b[1]], isNum);
    return out === undefined ? fbHaversineKm(a, b) : out;
  }
  function fbLineLengthKm(coords) {
    var total = 0;
    for (var i = 1; i < coords.length; i++) total += fbHaversineKm(coords[i - 1], coords[i]);
    return total;
  }
  function lineLengthKm(coords) {
    if (!coords || coords.length < 2) return 0;
    var out = coreCall('lineLengthKm', [coords], isNum);
    return out === undefined ? fbLineLengthKm(coords) : out;
  }
  /* 球面多邊形面積（Chamberlain–Duquette 近似）。ring 可閉合或未閉合。 */
  function fbPolygonAreaKm2(ring) {
    if (!ring || ring.length < 3) return 0;
    var total = 0;
    for (var i = 0; i < ring.length; i++) {
      var p1 = ring[i];
      var p2 = ring[(i + 1) % ring.length];
      total += (p2[0] - p1[0]) * DEG *
        (2 + Math.sin(p1[1] * DEG) + Math.sin(p2[1] * DEG));
    }
    return Math.abs(total * EARTH_R_KM * EARTH_R_KM / 2);
  }
  function polygonAreaKm2(ring) {
    if (!ring || ring.length < 3) return 0;
    var out = coreCall('polygonAreaKm2', [ring], isNum);
    if (out === undefined) out = coreCall('polygonAreaKm2', [{ type: 'Polygon', coordinates: [ring] }], isNum);
    return out === undefined ? fbPolygonAreaKm2(ring) : out;
  }
  function fbPointInPolygon(pt, ring) {
    var inside = false;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var xi = ring[i][0], yi = ring[i][1];
      var xj = ring[j][0], yj = ring[j][1];
      var intersect = ((yi > pt[1]) !== (yj > pt[1])) &&
        (pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }
  function pointInPolygon(pt, ring) {
    var out = coreCall('pointInPolygon', [pt, ring],
      function (v) { return typeof v === 'boolean'; });
    return out === undefined ? fbPointInPolygon(pt, ring) : out;
  }
  function destPoint(origin, bearingDeg, distKm) {
    var d = distKm / EARTH_R_KM;
    var br = bearingDeg * DEG;
    var lat1 = origin[1] * DEG, lon1 = origin[0] * DEG;
    var lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) +
      Math.cos(lat1) * Math.sin(d) * Math.cos(br));
    var lon2 = lon1 + Math.atan2(Math.sin(br) * Math.sin(d) * Math.cos(lat1),
      Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
    return [lon2 / DEG, lat2 / DEG];
  }
  function fbBufferPoint(center, radiusKm, steps) {
    var n = steps || 48;
    var ring = [];
    for (var i = 0; i < n; i++) ring.push(destPoint(center, i * 360 / n, radiusKm));
    return ring;
  }
  function bufferPointRing(center, radiusKm) {
    var out = coreCall('bufferPoint', [center, radiusKm], function (v) {
      return isCoordList(v) || isCoordList(v && v.coordinates && v.coordinates[0]) ||
        isCoordList(v && v.geometry && v.geometry.coordinates &&
          v.geometry.coordinates[0]);
    });
    var ring = extractRing(out);
    return ring || fbBufferPoint(center, radiusKm, 48);
  }
  function extractRing(v) {
    if (isCoordList(v)) return v.map(function (p) { return [+p[0], +p[1]]; });
    if (v && v.coordinates && isCoordList(v.coordinates[0])) {
      return v.coordinates[0].map(function (p) { return [+p[0], +p[1]]; });
    }
    if (v && v.geometry) return extractRing(v.geometry);
    if (v && isCoordList(v.ring)) return extractRing(v.ring);
    if (v && isCoordList(v.coords)) return extractRing(v.coords);
    return null;
  }
  /* 線緩衝：沿線取樣，每點左右偏移後串成封閉環（教學近似）。 */
  function fbBufferLine(coords, radiusKm) {
    if (!coords || coords.length < 2) return [];
    var left = [], right = [];
    for (var i = 0; i < coords.length; i++) {
      var prev = coords[Math.max(0, i - 1)];
      var next = coords[Math.min(coords.length - 1, i + 1)];
      var bearing = Math.atan2(next[0] - prev[0], next[1] - prev[1]) / DEG;
      left.push(destPoint(coords[i], bearing - 90, radiusKm));
      right.push(destPoint(coords[i], bearing + 90, radiusKm));
    }
    var capEnd = [], capStart = [];
    var endBearing = Math.atan2(coords[coords.length - 1][0] - coords[coords.length - 2][0],
      coords[coords.length - 1][1] - coords[coords.length - 2][1]) / DEG;
    var startBearing = Math.atan2(coords[1][0] - coords[0][0],
      coords[1][1] - coords[0][1]) / DEG;
    var k;
    for (k = 0; k <= 8; k++) {
      capEnd.push(destPoint(coords[coords.length - 1],
        endBearing - 90 + k * 180 / 8, radiusKm));
      capStart.push(destPoint(coords[0],
        startBearing + 90 + k * 180 / 8, radiusKm));
    }
    return left.concat(capEnd, right.reverse(), capStart);
  }
  function bufferLineRing(coords, radiusKm) {
    var out = coreCall('bufferLine', [coords, radiusKm], function (v) {
      return !!extractRing(v);
    });
    return extractRing(out) || fbBufferLine(coords, radiusKm);
  }
  /* 面緩衝近似：以質心為原點，依各頂點方向外推 radiusKm。 */
  function fbBufferPolygon(ring, radiusKm) {
    var c = centroid(ring);
    return ring.map(function (p) {
      var d = fbHaversineKm(c, p);
      if (d < 1e-9) return destPoint(p, 0, radiusKm);
      var bearing = Math.atan2(p[0] - c[0], p[1] - c[1]) / DEG;
      return destPoint(p, bearing, radiusKm);
    });
  }
  function bufferPolygonRing(ring, radiusKm) {
    var out = coreCall('bufferPolygon', [ring, radiusKm], function (v) {
      return !!extractRing(v);
    });
    if (!extractRing(out)) {
      out = coreCall('buffer', [ring, radiusKm], function (v) { return !!extractRing(v); });
    }
    return extractRing(out) || fbBufferPolygon(ring, radiusKm);
  }
  function centroid(coords) {
    if (!coords || !coords.length) return [0, 0];
    if (isCoordPair(coords)) return [+coords[0], +coords[1]];
    var sx = 0, sy = 0;
    coords.forEach(function (p) { sx += p[0]; sy += p[1]; });
    return [sx / coords.length, sy / coords.length];
  }
  function bboxOf(coords) {
    var pts = isCoordPair(coords) ? [coords] : (coords || []);
    if (!pts.length) return null;
    var minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
    pts.forEach(function (p) {
      minLon = Math.min(minLon, p[0]); maxLon = Math.max(maxLon, p[0]);
      minLat = Math.min(minLat, p[1]); maxLat = Math.max(maxLat, p[1]);
    });
    return { minLon: minLon, minLat: minLat, maxLon: maxLon, maxLat: maxLat };
  }
  function mergeBbox(a, b) {
    if (!a) return b;
    if (!b) return a;
    return {
      minLon: Math.min(a.minLon, b.minLon), minLat: Math.min(a.minLat, b.minLat),
      maxLon: Math.max(a.maxLon, b.maxLon), maxLat: Math.max(a.maxLat, b.maxLat)
    };
  }
  function signedArea2(ring) {
    var s = 0;
    for (var i = 0; i < ring.length; i++) {
      var p = ring[i], q = ring[(i + 1) % ring.length];
      s += p[0] * q[1] - q[0] * p[1];
    }
    return s;
  }
  /* Sutherland–Hodgman 多邊形裁切（clip 需為凸多邊形時最準確；
     一般示意圖形亦可得到合理近似交集）。 */
  function fbClipPolygon(subject, clip) {
    if (!subject || subject.length < 3 || !clip || clip.length < 3) return [];
    var clipRing = signedArea2(clip) < 0 ? clip.slice().reverse() : clip.slice();
    var output = subject.slice();
    function inside(p, a, b) {
      return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) >= -1e-12;
    }
    function intersect(p1, p2, a, b) {
      var r = [p2[0] - p1[0], p2[1] - p1[1]];
      var s = [b[0] - a[0], b[1] - a[1]];
      var denom = r[0] * s[1] - r[1] * s[0];
      if (Math.abs(denom) < 1e-15) return p2;
      var t = ((a[0] - p1[0]) * s[1] - (a[1] - p1[1]) * s[0]) / denom;
      return [p1[0] + t * r[0], p1[1] + t * r[1]];
    }
    for (var i = 0; i < clipRing.length && output.length; i++) {
      var a = clipRing[i];
      var b = clipRing[(i + 1) % clipRing.length];
      var input = output;
      output = [];
      for (var j = 0; j < input.length; j++) {
        var cur = input[j];
        var prev = input[(j + input.length - 1) % input.length];
        var curIn = inside(cur, a, b);
        var prevIn = inside(prev, a, b);
        if (curIn) {
          if (!prevIn) output.push(intersect(prev, cur, a, b));
          output.push(cur);
        } else if (prevIn) {
          output.push(intersect(prev, cur, a, b));
        }
      }
    }
    return output.length >= 3 ? output : [];
  }
  function intersectRings(ringA, ringB) {
    var out = coreCall('intersectPolygons', [ringA, ringB], function (v) {
      return !!extractRing(v) || (Array.isArray(v) && v.length === 0);
    });
    var ring = extractRing(out);
    if (ring) return ring;
    if (Array.isArray(out) && out.length === 0) return [];
    return fbClipPolygon(ringA, ringB);
  }
  /* 等距/分位數分級（核心 classify 優先）。回傳 breaks（長度 classes+1）。 */
  function fbClassify(values, classes, method) {
    var vals = values.filter(isNum).slice().sort(function (a, b) { return a - b; });
    if (!vals.length) return [0, 1];
    var n = Math.max(2, Math.min(6, classes || 5));
    var breaks = [];
    var i;
    if (method === 'quantile') {
      for (i = 0; i <= n; i++) {
        var idx = Math.min(vals.length - 1, Math.floor(i * vals.length / n));
        breaks.push(i === n ? vals[vals.length - 1] : vals[idx]);
      }
    } else if (method === 'stddev') {
      var mean = vals.reduce(function (s, v) { return s + v; }, 0) / vals.length;
      var sd = Math.sqrt(vals.reduce(function (s, v) {
        return s + (v - mean) * (v - mean);
      }, 0) / vals.length) || 1;
      for (i = 0; i <= n; i++) breaks.push(mean + (i - n / 2) * sd);
      breaks[0] = Math.min(breaks[0], vals[0]);
      breaks[n] = Math.max(breaks[n], vals[vals.length - 1]);
    } else {
      var lo = vals[0], hi = vals[vals.length - 1];
      if (hi === lo) hi = lo + 1;
      for (i = 0; i <= n; i++) breaks.push(lo + (hi - lo) * i / n);
    }
    for (i = 1; i < breaks.length; i++) {
      if (breaks[i] <= breaks[i - 1]) breaks[i] = breaks[i - 1] + 1e-9;
    }
    return breaks;
  }
  function classifyBreaks(values, classes, method) {
    var out = coreCall('classify', [values, classes, method], function (v) {
      return (Array.isArray(v) && v.length >= 3 && v.every(isNum)) ||
        (v && Array.isArray(v.breaks) && v.breaks.length >= 3);
    });
    if (Array.isArray(out)) return out.slice();
    if (out && Array.isArray(out.breaks)) return out.breaks.slice();
    out = coreCall('choroplethBreaks', [values, classes, method], function (v) {
      return Array.isArray(v) && v.length >= 3 && v.every(isNum);
    });
    if (Array.isArray(out)) return out.slice();
    return fbClassify(values, classes, method);
  }
  function classIndex(value, breaks) {
    if (!isNum(value)) return -1;
    for (var i = 0; i < breaks.length - 1; i++) {
      if (value <= breaks[i + 1] || i === breaks.length - 2) return i;
    }
    return breaks.length - 2;
  }

  /* ================================================================ */
  /* 資料正規化：把核心/GeoJSON 的各種形狀統一成內部模型                  */
  /* 內部模型 map = { name, layers: [{ id, name, color, visible,      */
  /*   opacity, features: [{ id, type, coords, properties }] }] }     */
  /* type: 'point'（coords=[lon,lat]）| 'line' | 'polygon'（coords 陣列）*/
  /* ================================================================ */

  function normCoord(p) { return [num(p && p[0]), num(p && p[1])]; }
  function normCoordList(list) {
    return (list || []).filter(isCoordPair).map(normCoord);
  }
  function stripClosing(ring) {
    if (ring.length > 3) {
      var a = ring[0], b = ring[ring.length - 1];
      if (Math.abs(a[0] - b[0]) < 1e-12 && Math.abs(a[1] - b[1]) < 1e-12) {
        return ring.slice(0, -1);
      }
    }
    return ring;
  }
  function featureName(f) {
    var p = (f && f.properties) || {};
    return p.name || p.Name || p.NAME || p.title || p.label || f.id || '未命名';
  }
  /* 單一 feature（GeoJSON 或核心形狀）→ 內部 features 陣列（Multi* 會拆開）。 */
  function normalizeFeature(raw, fallbackProps) {
    if (!raw) return [];
    var props = clone(raw.properties || raw.props || fallbackProps || {}) || {};
    var geom = raw.geometry || raw.geom || raw;
    var type = geom.type || raw.type || '';
    var coords = geom.coordinates || raw.coordinates || raw.coords || raw.ring || raw.points;
    var out = [];
    function push(t, c, suffix) {
      var p = clone(props) || {};
      if (suffix && p.name) p.name = p.name + suffix;
      out.push({ id: uid('f'), type: t, coords: c, properties: p });
    }
    if (type === 'Point' || (isCoordPair(coords) && type !== 'LineString')) {
      if (isCoordPair(coords)) push('point', normCoord(coords));
      else if (isNum(raw.lon) && isNum(raw.lat)) push('point', [raw.lon, raw.lat]);
      else if (isNum(raw.lng) && isNum(raw.lat)) push('point', [raw.lng, raw.lat]);
      else if (isNum(raw.x) && isNum(raw.y)) push('point', [raw.x, raw.y]);
    } else if (type === 'MultiPoint') {
      (coords || []).forEach(function (c, i) {
        if (isCoordPair(c)) push('point', normCoord(c), ' #' + (i + 1));
      });
    } else if (type === 'LineString' || type === 'line' || type === 'polyline') {
      var line = normCoordList(coords);
      if (line.length >= 2) push('line', line);
    } else if (type === 'MultiLineString') {
      (coords || []).forEach(function (part, i) {
        var l = normCoordList(part);
        if (l.length >= 2) push('line', l, ' #' + (i + 1));
      });
    } else if (type === 'Polygon' || type === 'polygon') {
      var ring = Array.isArray(coords) && isCoordList(coords[0])
        ? stripClosing(normCoordList(coords[0]))
        : stripClosing(normCoordList(coords));
      if (ring.length >= 3) push('polygon', ring);
    } else if (type === 'MultiPolygon') {
      (coords || []).forEach(function (part, i) {
        var r = part && isCoordList(part[0])
          ? stripClosing(normCoordList(part[0])) : [];
        if (r.length >= 3) push('polygon', r, ' #' + (i + 1));
      });
    } else if (isCoordList(coords)) {
      var list = normCoordList(coords);
      var closed = list.length > 3 &&
        Math.abs(list[0][0] - list[list.length - 1][0]) < 1e-9 &&
        Math.abs(list[0][1] - list[list.length - 1][1]) < 1e-9;
      if (closed) push('polygon', stripClosing(list));
      else if (list.length >= 2) push('line', list);
    }
    return out;
  }
  function normalizeLayer(raw, index) {
    var features = [];
    var rawFeatures = (raw && (raw.features || raw.items || raw.data)) || [];
    if (Array.isArray(rawFeatures)) {
      rawFeatures.forEach(function (f) {
        normalizeFeature(f).forEach(function (nf) { features.push(nf); });
      });
    }
    return {
      id: (raw && raw.id) || uid('layer'),
      name: (raw && (raw.name || raw.title)) || ('圖層 ' + (index + 1)),
      color: (raw && (raw.color || raw.colour)) || PALETTE[index % PALETTE.length],
      visible: !raw || raw.visible !== false,
      opacity: raw && isNum(raw.opacity) ? clamp(raw.opacity, 0.05, 1) : 0.85,
      features: features
    };
  }
  /* 任意地圖形狀 → 內部模型。支援：{layers:[...]}、GeoJSON
     FeatureCollection、{features:[...]}、圖層陣列、null。 */
  function normalizeMap(raw, fallbackName) {
    if (!raw) return { name: fallbackName || '未命名地圖', layers: [] };
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw); } catch (e) {
        return { name: fallbackName || '未命名地圖', layers: [] };
      }
    }
    if (Array.isArray(raw)) {
      return {
        name: fallbackName || '未命名地圖',
        layers: raw.map(function (l, i) { return normalizeLayer(l, i); })
      };
    }
    if (Array.isArray(raw.layers)) {
      return {
        name: raw.name || raw.title || fallbackName || '未命名地圖',
        layers: raw.layers.map(function (l, i) { return normalizeLayer(l, i); })
      };
    }
    if (raw.type === 'FeatureCollection' || Array.isArray(raw.features)) {
      /* 依 properties.layer 分組，否則依幾何型別分組。 */
      var groups = {};
      var order = [];
      (raw.features || []).forEach(function (f) {
        var g = (f.properties && (f.properties.layer || f.properties._layer)) ||
          ((f.geometry && f.geometry.type) || '其他');
        if (!groups[g]) { groups[g] = []; order.push(g); }
        groups[g].push(f);
      });
      var typeNames = {
        Point: '點圖層', MultiPoint: '點圖層', LineString: '線圖層',
        MultiLineString: '線圖層', Polygon: '面圖層', MultiPolygon: '面圖層'
      };
      return {
        name: raw.name || fallbackName || '匯入地圖',
        layers: order.map(function (g, i) {
          return normalizeLayer({
            name: typeNames[g] || g, features: groups[g],
            color: PALETTE[i % PALETTE.length]
          }, i);
        })
      };
    }
    if (raw.type === 'Feature' || raw.geometry) {
      return {
        name: fallbackName || '匯入地圖',
        layers: [normalizeLayer({ name: '匯入圖層', features: [raw] }, 0)]
      };
    }
    return { name: raw.name || fallbackName || '未命名地圖', layers: [] };
  }
  function mapFeatureCount(map) {
    return (map.layers || []).reduce(function (s, l) {
      return s + l.features.length;
    }, 0);
  }
  function featureBbox(f) { return bboxOf(f.coords); }
  function layerBbox(layer) {
    var bb = null;
    layer.features.forEach(function (f) { bb = mergeBbox(bb, featureBbox(f)); });
    return bb;
  }
  function mapBbox(map) {
    var bb = null;
    (map.layers || []).forEach(function (l) { bb = mergeBbox(bb, layerBbox(l)); });
    return bb;
  }
  function featureCentroid(f) {
    return f.type === 'point' ? f.coords.slice() : centroid(f.coords);
  }
  function featureMeasure(f) {
    if (f.type === 'line') return { lengthKm: lineLengthKm(f.coords) };
    if (f.type === 'polygon') {
      var ring = f.coords.concat([f.coords[0]]);
      return {
        lengthKm: lineLengthKm(ring),
        areaKm2: polygonAreaKm2(f.coords)
      };
    }
    return {};
  }

  /* GeoJSON 匯出（核心 exportGeoJSON 優先，形狀驗證後採用）。 */
  function toGeoJSON(map) {
    var features = [];
    (map.layers || []).forEach(function (layer) {
      layer.features.forEach(function (f) {
        var geometry = null;
        if (f.type === 'point') {
          geometry = { type: 'Point', coordinates: f.coords.slice() };
        } else if (f.type === 'line') {
          geometry = { type: 'LineString', coordinates: clone(f.coords) };
        } else if (f.type === 'polygon') {
          geometry = {
            type: 'Polygon',
            coordinates: [f.coords.concat([f.coords[0]])]
          };
        }
        if (!geometry) return;
        var props = clone(f.properties) || {};
        props.layer = layer.name;
        features.push({ type: 'Feature', geometry: geometry, properties: props });
      });
    });
    return { type: 'FeatureCollection', name: map.name, features: features };
  }
  function exportGeoJSONString(map) {
    var out = coreCall('exportGeoJSON', [map], function (v) {
      return (typeof v === 'string' && v.indexOf('Feature') !== -1) ||
        (v && (v.type === 'FeatureCollection' || Array.isArray(v.features)));
    });
    if (typeof out === 'string') return out;
    if (out) return JSON.stringify(out, null, 2);
    return JSON.stringify(toGeoJSON(map), null, 2);
  }
  function importGeoJSONText(text) {
    var parsed = null;
    try { parsed = JSON.parse(text); } catch (e) {
      throw new Error('JSON 解析失敗：' + e.message);
    }
    var out = coreCall('importGeoJSON', [parsed], function (v) {
      return v && (Array.isArray(v.layers) || Array.isArray(v.features));
    });
    if (!out) {
      out = coreCall('importGeoJSON', [text], function (v) {
        return v && (Array.isArray(v.layers) || Array.isArray(v.features));
      });
    }
    var map = normalizeMap(out || parsed, '匯入地圖');
    if (!mapFeatureCount(map)) throw new Error('檔案中找不到可辨識的圖徵');
    return map;
  }

  /* ================================================================ */
  /* 示範資料（核心 demoMap/sampleCities 缺席時的教學示意 fallback）      */
  /* 座標為概略位置，人口為約略量級，皆非官方資料。                      */
  /* ================================================================ */

  var FALLBACK_CITIES = [
    { name: '台北', lon: 121.565, lat: 25.033, population: 2600000 },
    { name: '新北', lon: 121.465, lat: 25.012, population: 4000000 },
    { name: '基隆', lon: 121.742, lat: 25.128, population: 360000 },
    { name: '桃園', lon: 121.301, lat: 24.993, population: 2300000 },
    { name: '新竹', lon: 120.968, lat: 24.804, population: 450000 },
    { name: '苗栗', lon: 120.820, lat: 24.560, population: 540000 },
    { name: '台中', lon: 120.684, lat: 24.137, population: 2800000 },
    { name: '彰化', lon: 120.562, lat: 24.051, population: 1250000 },
    { name: '南投', lon: 120.987, lat: 23.961, population: 480000 },
    { name: '雲林', lon: 120.389, lat: 23.709, population: 670000 },
    { name: '嘉義', lon: 120.449, lat: 23.480, population: 260000 },
    { name: '台南', lon: 120.227, lat: 22.990, population: 1850000 },
    { name: '高雄', lon: 120.312, lat: 22.620, population: 2730000 },
    { name: '屏東', lon: 120.488, lat: 22.552, population: 800000 },
    { name: '宜蘭', lon: 121.754, lat: 24.702, population: 450000 },
    { name: '花蓮', lon: 121.605, lat: 23.987, population: 320000 },
    { name: '台東', lon: 121.144, lat: 22.758, population: 210000 },
    { name: '澎湖', lon: 119.579, lat: 23.571, population: 105000 }
  ];
  function normalizeCities(raw) {
    var list = Array.isArray(raw) ? raw : (raw && (raw.cities || raw.items)) || null;
    if (!list || !list.length) return null;
    var cities = [];
    list.forEach(function (c, i) {
      if (!c) return;
      if (Array.isArray(c) && c.length >= 3) {
        cities.push({
          name: String(c[0]), lon: num(c[1]), lat: num(c[2]),
          population: num(c[3], 0)
        });
        return;
      }
      var lon = isNum(c.lon) ? c.lon : (isNum(c.lng) ? c.lng :
        (isCoordPair(c.coords) ? c.coords[0] :
          (isCoordPair(c.coordinates) ? c.coordinates[0] : NaN)));
      var lat = isNum(c.lat) ? c.lat :
        (isCoordPair(c.coords) ? c.coords[1] :
          (isCoordPair(c.coordinates) ? c.coordinates[1] : NaN));
      if (!isFinite(lon) || !isFinite(lat)) return;
      cities.push({
        name: c.name || c.title || ('城市 ' + (i + 1)),
        lon: lon, lat: lat,
        population: num(c.population != null ? c.population : c.pop, 0)
      });
    });
    return cities.length ? cities : null;
  }
  function sampleCities() {
    var c = core();
    var raw = null;
    if (c) {
      raw = typeof c.sampleCities === 'function'
        ? coreCall('sampleCities', []) : c.sampleCities;
    }
    return normalizeCities(raw) || clone(FALLBACK_CITIES);
  }
  /* 台灣本島概略輪廓（示意，非官方邊界）。 */
  var ISLAND_OUTLINE = [
    [121.95, 25.30], [121.55, 25.28], [121.20, 25.05], [120.95, 24.85],
    [120.65, 24.45], [120.30, 24.10], [120.10, 23.75], [120.05, 23.35],
    [120.10, 22.95], [120.20, 22.55], [120.75, 21.95], [120.95, 22.15],
    [121.15, 22.65], [121.35, 23.15], [121.60, 23.85], [121.85, 24.45],
    [121.90, 24.95]
  ];
  function fallbackDemoMap() {
    var cities = FALLBACK_CITIES;
    var cityFeatures = cities.map(function (c) {
      return {
        id: uid('f'), type: 'point', coords: [c.lon, c.lat],
        properties: { name: c.name, population: c.population, kind: '城市（示意）' }
      };
    });
    /* 區域分區（示意矩形/多邊形，附示意人口密度供面量圖）。 */
    var zones = [
      { name: '北部區', density: 1850, ring: [[120.75, 24.55], [122.05, 24.55], [122.05, 25.35], [120.75, 25.35]] },
      { name: '中部區', density: 720, ring: [[120.05, 23.55], [121.05, 23.55], [121.05, 24.55], [120.05, 24.55]] },
      { name: '南部區', density: 980, ring: [[120.0, 21.85], [120.95, 21.85], [120.95, 23.55], [120.0, 23.55]] },
      { name: '東部區', density: 95, ring: [[121.05, 22.35], [122.0, 22.35], [122.0, 24.55], [121.05, 24.55]] },
      { name: '離島區', density: 210, ring: [[119.35, 23.35], [119.80, 23.35], [119.80, 23.80], [119.35, 23.80]] }
    ];
    var zoneFeatures = zones.map(function (z) {
      return {
        id: uid('f'), type: 'polygon', coords: clone(z.ring),
        properties: { name: z.name, density: z.density, kind: '分區（示意）' }
      };
    });
    function roadLine(names, label) {
      var coords = names.map(function (n) {
        var city = cities.filter(function (c) { return c.name === n; })[0];
        return [city.lon, city.lat];
      });
      return {
        id: uid('f'), type: 'line', coords: coords,
        properties: { name: label, kind: '路線（示意）' }
      };
    }
    return {
      name: '台灣示範地圖（教學示意）',
      layers: [
        { id: uid('layer'), name: '分區（示意）', color: '#2e86ab', visible: true, opacity: 0.45, features: zoneFeatures },
        {
          id: uid('layer'), name: '主要路線（示意）', color: '#f2b134', visible: true, opacity: 0.95,
          features: [
            roadLine(['基隆', '台北', '桃園', '新竹', '苗栗', '台中', '彰化', '雲林', '嘉義', '台南', '高雄', '屏東'], '西部縱貫（示意）'),
            roadLine(['台北', '宜蘭', '花蓮', '台東', '屏東'], '東部路線（示意）'),
            roadLine(['台中', '南投', '嘉義'], '中部橫貫（示意）')
          ]
        },
        { id: uid('layer'), name: '城市（示意）', color: '#e4572e', visible: true, opacity: 1, features: cityFeatures }
      ]
    };
  }
  function loadDemoMap() {
    var out = coreCall('demoMap', [], function (v) {
      return v && (Array.isArray(v.layers) || Array.isArray(v.features));
    });
    if (out) {
      var map = normalizeMap(out, '示範地圖');
      if (mapFeatureCount(map)) return map;
    }
    return fallbackDemoMap();
  }
  function createEmptyMap(name) {
    var out = coreCall('createMap', [name || '未命名地圖'], function (v) {
      return v && (Array.isArray(v.layers) || Array.isArray(v.features));
    });
    if (out) {
      var map = normalizeMap(out, name);
      if (map.layers.length) return map;
    }
    return {
      name: name || '未命名地圖',
      layers: [{
        id: uid('layer'), name: '圖層 1', color: PALETTE[0],
        visible: true, opacity: 0.85, features: []
      }]
    };
  }

  /* ================================================================ */
  /* 路網與路徑搜尋（核心 buildRoadGraph/routeAStar 優先）              */
  /* 內部圖形 graph = { nodes: [{id,name,lon,lat}],                    */
  /*                    adj: { id: [{to, km}] } }                     */
  /* ================================================================ */

  function fbBuildRoadGraph(cities, neighborsPerNode) {
    var k = neighborsPerNode || 3;
    var nodes = cities.map(function (c, i) {
      return { id: 'n' + i, name: c.name, lon: c.lon, lat: c.lat };
    });
    var adj = {};
    nodes.forEach(function (n) { adj[n.id] = []; });
    function addEdge(a, b) {
      var km = fbHaversineKm([a.lon, a.lat], [b.lon, b.lat]) * 1.18; /* 道路曲折係數（示意） */
      if (!adj[a.id].some(function (e) { return e.to === b.id; })) {
        adj[a.id].push({ to: b.id, km: km });
      }
      if (!adj[b.id].some(function (e) { return e.to === a.id; })) {
        adj[b.id].push({ to: a.id, km: km });
      }
    }
    nodes.forEach(function (n) {
      var sorted = nodes.filter(function (m) { return m.id !== n.id; })
        .map(function (m) {
          return { node: m, d: fbHaversineKm([n.lon, n.lat], [m.lon, m.lat]) };
        })
        .sort(function (a, b) { return a.d - b.d; });
      sorted.slice(0, k).forEach(function (s) { addEdge(n, s.node); });
    });
    /* 保證連通：把孤立元件以最近邊接上主元件。 */
    function componentOf(startId) {
      var seen = {};
      var stack = [startId];
      while (stack.length) {
        var cur = stack.pop();
        if (seen[cur]) continue;
        seen[cur] = true;
        adj[cur].forEach(function (e) { stack.push(e.to); });
      }
      return seen;
    }
    var guard = 0;
    while (guard++ < nodes.length) {
      var main = componentOf(nodes[0].id);
      var outside = nodes.filter(function (n) { return !main[n.id]; });
      if (!outside.length) break;
      var best = null;
      outside.forEach(function (o) {
        nodes.forEach(function (m) {
          if (!main[m.id]) return;
          var d = fbHaversineKm([o.lon, o.lat], [m.lon, m.lat]);
          if (!best || d < best.d) best = { a: o, b: m, d: d };
        });
      });
      if (!best) break;
      addEdge(best.a, best.b);
    }
    return { nodes: nodes, adj: adj, source: 'fallback' };
  }
  function normalizeGraph(raw, cities) {
    if (!raw || typeof raw !== 'object') return null;
    var rawNodes = raw.nodes || raw.vertices || raw.cities || null;
    var nodes = [];
    if (Array.isArray(rawNodes)) {
      rawNodes.forEach(function (n, i) {
        if (!n) return;
        var lon = isNum(n.lon) ? n.lon : (isNum(n.lng) ? n.lng :
          (isCoordPair(n.coords) ? n.coords[0] : NaN));
        var lat = isNum(n.lat) ? n.lat :
          (isCoordPair(n.coords) ? n.coords[1] : NaN);
        if (!isFinite(lon) || !isFinite(lat)) return;
        nodes.push({
          id: String(n.id != null ? n.id : 'n' + i),
          name: n.name || n.title || ('節點 ' + (i + 1)),
          lon: lon, lat: lat
        });
      });
    }
    if (!nodes.length) return null;
    var byId = {};
    nodes.forEach(function (n) { byId[n.id] = n; });
    var adj = {};
    nodes.forEach(function (n) { adj[n.id] = []; });
    function link(aId, bId, km) {
      aId = String(aId); bId = String(bId);
      if (!byId[aId] || !byId[bId] || aId === bId) return;
      var dist = isNum(km) && km > 0 ? km
        : fbHaversineKm([byId[aId].lon, byId[aId].lat],
          [byId[bId].lon, byId[bId].lat]) * 1.18;
      if (!adj[aId].some(function (e) { return e.to === bId; })) {
        adj[aId].push({ to: bId, km: dist });
      }
      if (!adj[bId].some(function (e) { return e.to === aId; })) {
        adj[bId].push({ to: aId, km: dist });
      }
    }
    var edges = raw.edges || raw.links || raw.roads || null;
    if (Array.isArray(edges)) {
      edges.forEach(function (e) {
        if (!e) return;
        if (Array.isArray(e)) { link(e[0], e[1], e[2]); return; }
        link(e.from != null ? e.from : (e.a != null ? e.a : e.source),
          e.to != null ? e.to : (e.b != null ? e.b : e.target),
          e.km != null ? e.km : (e.distance != null ? e.distance : e.weight));
      });
    }
    var rawAdj = raw.adj || raw.adjacency || raw.neighbors || null;
    if (rawAdj && typeof rawAdj === 'object') {
      Object.keys(rawAdj).forEach(function (id) {
        (rawAdj[id] || []).forEach(function (e) {
          if (e && typeof e === 'object') {
            link(id, e.to != null ? e.to : e.id,
              e.km != null ? e.km : (e.distance != null ? e.distance : e.weight));
          } else link(id, e, null);
        });
      });
    }
    var edgeCount = 0;
    nodes.forEach(function (n) { edgeCount += adj[n.id].length; });
    if (!edgeCount) return null;
    /* 節點若無名稱對應城市，補上最近城市名方便下拉選單。 */
    nodes.forEach(function (n) {
      if (/^節點 /.test(n.name) && cities && cities.length) {
        var best = nearestCity([n.lon, n.lat], cities);
        if (best) n.name = best.city.name;
      }
    });
    return { nodes: nodes, adj: adj, source: 'core', raw: raw };
  }
  function buildRoadGraph(cities) {
    var out = coreCall('buildRoadGraph', [cities], function (v) {
      return v && typeof v === 'object';
    });
    var graph = normalizeGraph(out, cities);
    if (graph) return graph;
    out = coreCall('buildRoadGraph', [], function (v) {
      return v && typeof v === 'object';
    });
    graph = normalizeGraph(out, cities);
    if (graph) return graph;
    return fbBuildRoadGraph(cities, 3);
  }
  function graphNodeById(graph, id) {
    return graph.nodes.filter(function (n) { return n.id === String(id); })[0] || null;
  }
  function nearestNode(graph, lonLat) {
    var out = null;
    if (graph.raw) {
      out = coreCall('nearestNode', [graph.raw, lonLat], function (v) {
        return v && (v.id != null || isNum(v.lon));
      });
      if (!out) {
        out = coreCall('nearestNode', [graph.raw, lonLat[0], lonLat[1]],
          function (v) { return v && (v.id != null || isNum(v.lon)); });
      }
    }
    if (out && out.id != null && graphNodeById(graph, out.id)) {
      return graphNodeById(graph, out.id);
    }
    var best = null, bestD = Infinity;
    graph.nodes.forEach(function (n) {
      var d = fbHaversineKm(lonLat, [n.lon, n.lat]);
      if (d < bestD) { bestD = d; best = n; }
    });
    return best;
  }
  /* 通用最佳優先搜尋：useHeuristic=true 為 A*，false 為 Dijkstra。 */
  function searchRoute(graph, startId, goalId, useHeuristic) {
    var start = graphNodeById(graph, startId);
    var goal = graphNodeById(graph, goalId);
    if (!start || !goal) return null;
    function heuristic(n) {
      return useHeuristic
        ? fbHaversineKm([n.lon, n.lat], [goal.lon, goal.lat]) : 0;
    }
    var dist = {};
    var prev = {};
    var visited = {};
    var visitedCount = 0;
    var open = [{ id: start.id, f: heuristic(start), g: 0 }];
    dist[start.id] = 0;
    while (open.length) {
      var bi = 0;
      for (var i = 1; i < open.length; i++) {
        if (open[i].f < open[bi].f) bi = i;
      }
      var cur = open.splice(bi, 1)[0];
      if (visited[cur.id]) continue;
      visited[cur.id] = true;
      visitedCount += 1;
      if (cur.id === goal.id) break;
      (graph.adj[cur.id] || []).forEach(function (e) {
        var nd = dist[cur.id] + e.km;
        if (dist[e.to] == null || nd < dist[e.to] - 1e-12) {
          dist[e.to] = nd;
          prev[e.to] = cur.id;
          var node = graphNodeById(graph, e.to);
          open.push({ id: e.to, g: nd, f: nd + (node ? heuristic(node) : 0) });
        }
      });
    }
    if (dist[goal.id] == null) {
      return { found: false, visited: visitedCount, path: [], km: Infinity };
    }
    var pathIds = [];
    var cursor = goal.id;
    while (cursor) {
      pathIds.unshift(cursor);
      if (cursor === start.id) break;
      cursor = prev[cursor];
    }
    var path = pathIds.map(function (id) {
      var n = graphNodeById(graph, id);
      return { id: n.id, name: n.name, lon: n.lon, lat: n.lat };
    });
    return {
      found: true, visited: visitedCount, path: path,
      km: dist[goal.id],
      coords: path.map(function (n) { return [n.lon, n.lat]; })
    };
  }
  function normalizeRouteResult(raw, graph) {
    if (!raw || typeof raw !== 'object') return null;
    var rawPath = raw.path || raw.route || raw.nodes || raw.coords ||
      raw.coordinates || null;
    if (!Array.isArray(rawPath) || !rawPath.length) return null;
    var path = [];
    rawPath.forEach(function (p) {
      if (p == null) return;
      if (typeof p === 'string' || typeof p === 'number') {
        var node = graphNodeById(graph, p);
        if (node) path.push({ id: node.id, name: node.name, lon: node.lon, lat: node.lat });
        return;
      }
      if (isCoordPair(p)) {
        var near = nearestNode(graph, p);
        path.push({
          id: near ? near.id : uid('n'),
          name: near ? near.name : fmtLonLat(p[0], p[1]),
          lon: +p[0], lat: +p[1]
        });
        return;
      }
      var lon = isNum(p.lon) ? p.lon : (isNum(p.lng) ? p.lng : NaN);
      var lat = isNum(p.lat) ? p.lat : NaN;
      if (isFinite(lon) && isFinite(lat)) {
        path.push({
          id: String(p.id != null ? p.id : uid('n')),
          name: p.name || fmtLonLat(lon, lat), lon: lon, lat: lat
        });
      } else if (p.id != null) {
        var n2 = graphNodeById(graph, p.id);
        if (n2) path.push({ id: n2.id, name: n2.name, lon: n2.lon, lat: n2.lat });
      }
    });
    if (path.length < 2) return null;
    var km = isNum(raw.km) ? raw.km
      : (isNum(raw.distanceKm) ? raw.distanceKm
        : (isNum(raw.distance) ? raw.distance
          : (isNum(raw.cost) ? raw.cost : NaN)));
    if (!isFinite(km)) {
      km = lineLengthKm(path.map(function (n) { return [n.lon, n.lat]; })) * 1.18;
    }
    return {
      found: true, path: path, km: km,
      visited: isNum(raw.visited) ? raw.visited
        : (isNum(raw.visitedCount) ? raw.visitedCount : null),
      coords: path.map(function (n) { return [n.lon, n.lat]; }),
      fromCore: true
    };
  }
  function routeAStar(graph, startId, goalId) {
    if (graph.raw) {
      var attempts = [
        [graph.raw, startId, goalId],
        [graph.raw, graphNodeById(graph, startId), graphNodeById(graph, goalId)]
      ];
      for (var i = 0; i < attempts.length; i++) {
        var out = coreCall('routeAStar', attempts[i], function (v) {
          return v && typeof v === 'object';
        });
        var route = normalizeRouteResult(out, graph);
        if (route) return route;
      }
    }
    return searchRoute(graph, startId, goalId, true);
  }
  function routeDijkstra(graph, startId, goalId) {
    var c = core();
    var names = ['routeDijkstra', 'dijkstra', 'routeDijkstraKm'];
    if (graph.raw && c) {
      for (var i = 0; i < names.length; i++) {
        if (typeof c[names[i]] !== 'function') continue;
        var out = coreCall(names[i], [graph.raw, startId, goalId],
          function (v) { return v && typeof v === 'object'; });
        var route = normalizeRouteResult(out, graph);
        if (route) return route;
      }
    }
    return searchRoute(graph, startId, goalId, false);
  }
  function coreHasDijkstra() {
    var c = core();
    return !!(c && (typeof c.routeDijkstra === 'function' ||
      typeof c.dijkstra === 'function'));
  }
  function nearestCity(lonLat, cities) {
    var out = coreCall('nearestFeature', [lonLat,
      cities.map(function (c) {
        return {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
          properties: { name: c.name }
        };
      })], function (v) { return v && typeof v === 'object'; });
    var best = null, bestD = Infinity;
    cities.forEach(function (c) {
      var d = haversineKm(lonLat, [c.lon, c.lat]);
      if (d < bestD) { bestD = d; best = c; }
    });
    if (out) {
      var name = (out.properties && out.properties.name) || out.name ||
        (out.feature && out.feature.properties && out.feature.properties.name);
      var match = cities.filter(function (c) { return c.name === name; })[0];
      if (match) {
        return { city: match, km: haversineKm(lonLat, [match.lon, match.lat]), fromCore: true };
      }
    }
    return best ? { city: best, km: bestD, fromCore: false } : null;
  }
  /* 空間連接：每個面內含的點數。核心 spatialJoin 優先，否則逐一判定。 */
  function spatialJoinCounts(pointFeatures, polygonFeatures) {
    var out = coreCall('spatialJoin', [pointFeatures, polygonFeatures],
      function (v) { return Array.isArray(v) && v.length === polygonFeatures.length; });
    if (Array.isArray(out)) {
      var counts = out.map(function (entry) {
        if (isNum(entry)) return entry;
        if (entry && isNum(entry.count)) return entry.count;
        if (entry && Array.isArray(entry.points)) return entry.points.length;
        if (entry && Array.isArray(entry.features)) return entry.features.length;
        if (entry && Array.isArray(entry.joined)) return entry.joined.length;
        return null;
      });
      if (counts.every(isNum)) return counts;
    }
    return polygonFeatures.map(function (poly) {
      var n = 0;
      pointFeatures.forEach(function (pt) {
        if (pointInPolygon(pt.coords, poly.coords)) n += 1;
      });
      return n;
    });
  }
  /* 半徑內人口估計（示意）：城市人口依距離衰減加權 + 面積密度粗估。 */
  function populationWithinRadius(center, radiusKm, cities) {
    var rows = [];
    var weighted = 0;
    var insidePop = 0;
    cities.forEach(function (c) {
      var d = haversineKm(center, [c.lon, c.lat]);
      if (d <= radiusKm) {
        insidePop += c.population || 0;
        var weight = 1 - 0.5 * (d / Math.max(radiusKm, 1e-9));
        weighted += (c.population || 0) * weight;
        rows.push({ name: c.name, km: d, population: c.population || 0, weight: weight });
      }
    });
    rows.sort(function (a, b) { return a.km - b.km; });
    return {
      rows: rows,
      insidePopulation: insidePop,
      weightedEstimate: Math.round(weighted),
      areaKm2: Math.PI * radiusKm * radiusKm
    };
  }

  /* ================================================================ */
  /* 樣式（pro-gis- 前綴，只注入一次）                                  */
  /* ================================================================ */

  var STYLE_ID = 'pro-gis-style';
  function injectStyle() {
    if (typeof document === 'undefined') return;
    if (document.getElementById(STYLE_ID)) return;
    var css = [
      '.pro-gis-root{display:flex;flex-direction:column;height:100%;min-height:0;',
      ' font-size:13px;color:inherit;background:transparent}',
      '.pro-gis-toolbar{display:flex;flex-wrap:wrap;gap:4px;align-items:center;',
      ' padding:6px 8px;border-bottom:1px solid rgba(128,128,128,.35)}',
      '.pro-gis-toolbar .pro-gis-sep{width:1px;align-self:stretch;',
      ' background:rgba(128,128,128,.35);margin:2px 3px}',
      '.pro-gis-btn{padding:4px 9px;border:1px solid rgba(128,128,128,.5);',
      ' border-radius:6px;background:rgba(128,128,128,.12);color:inherit;',
      ' cursor:pointer;font-size:12.5px;line-height:1.25;white-space:nowrap}',
      '.pro-gis-btn:hover{background:rgba(128,128,128,.25)}',
      '.pro-gis-btn:disabled{opacity:.45;cursor:default}',
      '.pro-gis-btn.pro-gis-active{background:#2e86ab;color:#fff;border-color:#2e86ab}',
      '.pro-gis-btn.pro-gis-danger{border-color:rgba(214,69,69,.7)}',
      '.pro-gis-btn.pro-gis-primary{background:#2e86ab;color:#fff;border-color:#2e86ab}',
      '.pro-gis-main{display:flex;flex:1;min-height:0}',
      '.pro-gis-side{width:308px;flex:0 0 308px;display:flex;flex-direction:column;',
      ' border-right:1px solid rgba(128,128,128,.35);min-height:0}',
      '.pro-gis-tabs{display:flex;gap:2px;padding:6px 6px 0;flex-wrap:wrap}',
      '.pro-gis-tab{padding:5px 10px;border:1px solid rgba(128,128,128,.4);',
      ' border-bottom:none;border-radius:7px 7px 0 0;cursor:pointer;',
      ' background:rgba(128,128,128,.08);color:inherit;font-size:12.5px}',
      '.pro-gis-tab.pro-gis-active{background:rgba(46,134,171,.28);font-weight:600}',
      '.pro-gis-panel{flex:1;overflow-y:auto;padding:10px;min-height:0;',
      ' border-top:1px solid rgba(128,128,128,.35)}',
      '.pro-gis-panel h4{margin:12px 0 6px;font-size:13px}',
      '.pro-gis-panel h4:first-child{margin-top:0}',
      '.pro-gis-panel p{margin:4px 0;line-height:1.5}',
      '.pro-gis-row{display:flex;gap:6px;align-items:center;margin:5px 0;flex-wrap:wrap}',
      '.pro-gis-row label{flex:0 0 auto}',
      '.pro-gis-input,.pro-gis-select,.pro-gis-textarea{padding:4px 6px;',
      ' border:1px solid rgba(128,128,128,.5);border-radius:5px;',
      ' background:rgba(128,128,128,.08);color:inherit;font-size:12.5px;min-width:0}',
      '.pro-gis-input{flex:1}',
      '.pro-gis-select{flex:1;max-width:100%}',
      '.pro-gis-textarea{width:100%;box-sizing:border-box;min-height:74px;',
      ' font-family:ui-monospace,monospace;font-size:11.5px}',
      '.pro-gis-num{width:76px;flex:0 0 76px}',
      '.pro-gis-layer{border:1px solid rgba(128,128,128,.4);border-radius:8px;',
      ' padding:7px 8px;margin:7px 0;background:rgba(128,128,128,.06)}',
      '.pro-gis-layer.pro-gis-active-layer{border-color:#2e86ab;',
      ' box-shadow:0 0 0 1px #2e86ab inset}',
      '.pro-gis-layer-head{display:flex;gap:6px;align-items:center}',
      '.pro-gis-layer-name{flex:1;font-weight:600;min-width:0;overflow:hidden;',
      ' text-overflow:ellipsis;white-space:nowrap}',
      '.pro-gis-badge{font-size:11px;padding:1px 6px;border-radius:8px;',
      ' background:rgba(128,128,128,.22);white-space:nowrap}',
      '.pro-gis-swatch{width:26px;height:22px;padding:0;border:1px solid rgba(128,128,128,.5);',
      ' border-radius:5px;background:none;cursor:pointer;flex:0 0 auto}',
      '.pro-gis-icon-btn{padding:2px 6px;border:1px solid rgba(128,128,128,.45);',
      ' border-radius:5px;background:rgba(128,128,128,.1);color:inherit;',
      ' cursor:pointer;font-size:12px;line-height:1.3}',
      '.pro-gis-icon-btn:hover{background:rgba(128,128,128,.25)}',
      '.pro-gis-feat-list{margin:6px 0 2px;padding:0;list-style:none;',
      ' max-height:168px;overflow-y:auto}',
      '.pro-gis-feat-list li{padding:3px 6px;border-radius:5px;cursor:pointer;',
      ' display:flex;gap:6px;align-items:center}',
      '.pro-gis-feat-list li:hover{background:rgba(128,128,128,.18)}',
      '.pro-gis-feat-list li.pro-gis-selected{background:rgba(46,134,171,.35)}',
      '.pro-gis-table{width:100%;border-collapse:collapse;margin:6px 0}',
      '.pro-gis-table th,.pro-gis-table td{border:1px solid rgba(128,128,128,.35);',
      ' padding:3px 5px;text-align:left;vertical-align:middle;font-size:12px}',
      '.pro-gis-table th{background:rgba(128,128,128,.15)}',
      '.pro-gis-table .pro-gis-input{width:100%;box-sizing:border-box;border:none;',
      ' background:transparent;padding:2px}',
      '.pro-gis-result{border:1px solid rgba(128,128,128,.4);border-radius:8px;',
      ' padding:8px;margin:8px 0;background:rgba(46,134,171,.08);line-height:1.55}',
      '.pro-gis-result:empty{display:none}',
      '.pro-gis-log{font-size:12px;line-height:1.6;max-height:190px;overflow-y:auto;',
      ' border:1px solid rgba(128,128,128,.3);border-radius:8px;padding:6px 9px;',
      ' background:rgba(128,128,128,.05)}',
      '.pro-gis-log div{border-bottom:1px dotted rgba(128,128,128,.3);padding:2px 0}',
      '.pro-gis-log div:last-child{border-bottom:none}',
      '.pro-gis-muted{opacity:.72;font-size:12px;line-height:1.5}',
      '.pro-gis-canvas-wrap{flex:1;position:relative;min-width:0;min-height:0;',
      ' overflow:hidden;background:#0d2233}',
      '.pro-gis-canvas{position:absolute;inset:0;width:100%;height:100%;',
      ' display:block;touch-action:none}',
      '.pro-gis-readout{position:absolute;left:8px;bottom:8px;padding:3px 9px;',
      ' border-radius:6px;background:rgba(10,25,38,.78);color:#eaf4fb;',
      ' font-size:12px;font-family:ui-monospace,monospace;pointer-events:none;',
      ' max-width:calc(100% - 16px);box-sizing:border-box}',
      '.pro-gis-zoomctl{position:absolute;right:8px;top:8px;display:flex;',
      ' flex-direction:column;gap:4px}',
      '.pro-gis-zoomctl button{width:30px;height:30px;border-radius:7px;',
      ' border:1px solid rgba(255,255,255,.35);background:rgba(10,25,38,.78);',
      ' color:#eaf4fb;cursor:pointer;font-size:16px;line-height:1}',
      '.pro-gis-zoomctl button:hover{background:rgba(46,134,171,.85)}',
      '.pro-gis-legend{position:absolute;right:8px;bottom:8px;padding:7px 10px;',
      ' border-radius:8px;background:rgba(10,25,38,.82);color:#eaf4fb;',
      ' font-size:12px;line-height:1.7;pointer-events:none;max-width:230px}',
      '.pro-gis-legend:empty{display:none}',
      '.pro-gis-legend .pro-gis-chip{display:inline-block;width:14px;height:10px;',
      ' border:1px solid rgba(255,255,255,.5);border-radius:2px;margin-right:6px;',
      ' vertical-align:middle}',
      '.pro-gis-hint{position:absolute;left:8px;top:8px;padding:4px 10px;',
      ' border-radius:6px;background:rgba(10,25,38,.78);color:#ffe9a8;',
      ' font-size:12.5px;pointer-events:none;max-width:calc(100% - 64px)}',
      '.pro-gis-hint:empty{display:none}',
      '.pro-gis-footer{display:flex;gap:10px;align-items:center;flex-wrap:wrap;',
      ' padding:5px 9px;border-top:1px solid rgba(128,128,128,.35);font-size:12px}',
      '.pro-gis-status{flex:1;min-width:160px}',
      '@media (max-width:760px){.pro-gis-side{width:230px;flex-basis:230px}}'
    ].join('\n');
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = css;
    document.head.appendChild(style);
  }

  /* DOM 小幫手（僅在 open() 內、瀏覽器環境呼叫）。 */
  function el(tag, className, text, parent) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    if (parent) parent.appendChild(node);
    return node;
  }
  function btn(label, title, parent, onClick, className) {
    var b = el('button', 'pro-gis-btn' + (className ? ' ' + className : ''), label, parent);
    b.type = 'button';
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function iconBtn(label, title, parent, onClick) {
    var b = el('button', 'pro-gis-icon-btn', label, parent);
    b.type = 'button';
    b.title = title || label;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function selectEl(parent, options, value, onChange) {
    var s = el('select', 'pro-gis-select', null, parent);
    (options || []).forEach(function (o) {
      var opt = el('option', null, o.label, s);
      opt.value = o.value;
    });
    if (value != null) s.value = value;
    if (onChange) s.addEventListener('change', function () { onChange(s.value); });
    return s;
  }
  function setOptions(select, options, keepValue) {
    var prev = keepValue ? select.value : null;
    select.innerHTML = '';
    (options || []).forEach(function (o) {
      var opt = el('option', null, o.label, select);
      opt.value = o.value;
    });
    if (prev != null && options.some(function (o) { return String(o.value) === String(prev); })) {
      select.value = prev;
    }
  }
  function textInput(parent, value, placeholder, onChange) {
    var input = el('input', 'pro-gis-input', null, parent);
    input.type = 'text';
    input.value = value == null ? '' : value;
    if (placeholder) input.placeholder = placeholder;
    if (onChange) {
      input.addEventListener('change', function () { onChange(input.value); });
    }
    return input;
  }
  function numberInput(parent, value, min, max, step) {
    var input = el('input', 'pro-gis-input pro-gis-num', null, parent);
    input.type = 'number';
    input.value = value;
    if (min != null) input.min = min;
    if (max != null) input.max = max;
    input.step = step || 'any';
    return input;
  }
  function checkbox(parent, label, checked, onChange) {
    var wrap = el('label', 'pro-gis-row', null, parent);
    wrap.style.margin = '2px 0';
    var box = el('input', null, null, wrap);
    box.type = 'checkbox';
    box.checked = !!checked;
    el('span', null, label, wrap);
    if (onChange) {
      box.addEventListener('change', function () { onChange(box.checked); });
    }
    return box;
  }
  function downloadText(filename, text, mime) {
    var blob = new Blob([text], { type: mime || 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  function hexToRgba(hex, alpha) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return 'rgba(46,134,171,' + alpha + ')';
    var n = parseInt(m[1], 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' +
      (n & 255) + ',' + alpha + ')';
  }

  /* ================================================================ */
  /* App 本體                                                          */
  /* ================================================================ */

  var TOOLS = [
    { id: 'select', label: '🖱 選取', hint: '點選圖徵查看屬性；拖曳空白處平移地圖' },
    { id: 'pan', label: '✋ 平移', hint: '拖曳平移地圖，滾輪縮放' },
    { id: 'point', label: '📍 點', hint: '在作用圖層點一下新增點圖徵' },
    { id: 'line', label: '〰 線', hint: '逐點點擊加入頂點，雙擊或按 Enter 完成線' },
    { id: 'polygon', label: '⬠ 面', hint: '逐點點擊加入頂點，雙擊或按 Enter 完成面' },
    { id: 'rect', label: '▭ 矩形', hint: '拖曳拉出矩形分區' },
    { id: 'edit', label: '✎ 編輯頂點', hint: '拖曳已選圖徵的頂點；Alt+點頂點刪除該頂點' },
    { id: 'measure', label: '📏 量測', hint: '逐點點擊量距離；三點以上同時估面積，雙擊結束' },
    { id: 'route-pick', label: '🧭 路線點選', hint: '依序點起點與終點，自動吸附最近路網節點' }
  ];
  var BASEMAPS = {
    dark: { label: '深色', bg: '#0d2233', land: '#17384d', landEdge: '#2e5a74', grid: 'rgba(160,200,230,.16)', gridLabel: 'rgba(200,228,248,.55)', text: '#eaf4fb' },
    light: { label: '淺色', bg: '#e8f0f2', land: '#cfe3c8', landEdge: '#8fb573', grid: 'rgba(60,90,110,.18)', gridLabel: 'rgba(50,80,100,.6)', text: '#17303f' },
    terrain: { label: '地形示意', bg: '#b9d6de', land: '#a8c686', landEdge: '#6b8f4e', grid: 'rgba(70,100,80,.2)', gridLabel: 'rgba(60,90,60,.65)', text: '#20301c' }
  };

  function openGis(args, win) {
    injectStyle();
    var body = win && win.body ? win.body : document.body;
    body.innerHTML = '';

    var cities = sampleCities();
    var graph = buildRoadGraph(cities);

    var state = {
      map: loadDemoMap(),
      activeLayerId: null,
      selected: null,            /* { layerId, featureId } */
      tool: 'select',
      view: { centerLon: 120.95, centerLat: 23.75, scale: 260 },
      basemap: 'dark',
      showGraticule: true,
      showLabels: true,
      showRoadGraph: false,
      snap: true,
      draft: null,               /* { type:'line'|'polygon', coords:[...] } */
      rectDraft: null,           /* { start:[lon,lat], end:[lon,lat] } */
      measure: [],               /* 量測點 [[lon,lat],...] */
      measureDone: false,
      route: null,               /* { astar, dijkstra, startId, goalId } */
      routePickStage: 0,
      choro: null,               /* { layerId, property, breaks, colors, palette } */
      cursor: null,              /* [lon,lat] */
      hoverFeature: null,
      history: [],
      future: [],
      log: []
    };
    if (state.map.layers.length) {
      state.activeLayerId = state.map.layers[state.map.layers.length - 1].id;
    }

    /* ---------------- 版面骨架 ---------------- */
    var root = el('div', 'pro-gis-root', null, body);
    var toolbar = el('div', 'pro-gis-toolbar', null, root);
    var main = el('div', 'pro-gis-main', null, root);
    var side = el('div', 'pro-gis-side', null, main);
    var canvasWrap = el('div', 'pro-gis-canvas-wrap', null, main);
    var canvas = el('canvas', 'pro-gis-canvas', null, canvasWrap);
    var hintEl = el('div', 'pro-gis-hint', null, canvasWrap);
    var readoutEl = el('div', 'pro-gis-readout', '—', canvasWrap);
    var legendEl = el('div', 'pro-gis-legend', null, canvasWrap);
    var zoomCtl = el('div', 'pro-gis-zoomctl', null, canvasWrap);
    var footer = el('div', 'pro-gis-footer', null, root);
    var statusEl = el('span', 'pro-gis-status', '', footer);
    el('span', 'pro-gis-muted',
      '地圖為教學示意，非官方邊界/資料；非專業設計依據。', footer);

    var tabsEl = el('div', 'pro-gis-tabs', null, side);
    var panels = {};
    var tabBtns = {};
    ['layers:圖層', 'props:屬性', 'analysis:分析', 'route:路線', 'data:資料']
      .forEach(function (spec) {
        var parts = spec.split(':');
        var b = el('button', 'pro-gis-tab', parts[1], tabsEl);
        b.type = 'button';
        b.addEventListener('click', function () { showPanel(parts[0]); });
        tabBtns[parts[0]] = b;
        panels[parts[0]] = el('div', 'pro-gis-panel', null, side);
      });
    function showPanel(name) {
      Object.keys(panels).forEach(function (key) {
        panels[key].style.display = key === name ? '' : 'none';
        tabBtns[key].classList.toggle('pro-gis-active', key === name);
      });
    }
    showPanel('layers');

    /* ---------------- 工具列 ---------------- */
    var toolBtns = {};
    TOOLS.forEach(function (tool) {
      toolBtns[tool.id] = btn(tool.label, tool.hint + '（快捷鍵見說明）', toolbar,
        function () { setTool(tool.id); });
    });
    el('div', 'pro-gis-sep', null, toolbar);
    var undoBtn = btn('↩ 復原', 'Ctrl+Z', toolbar, undo);
    var redoBtn = btn('↪ 重做', 'Ctrl+Y', toolbar, redo);
    btn('🗑 刪除所選', 'Delete 鍵', toolbar, deleteSelected, 'pro-gis-danger');
    el('div', 'pro-gis-sep', null, toolbar);
    btn('⌂ 全圖', '縮放至全部圖徵範圍', toolbar, function () { fitToMap(); });
    btn('🎓 示範地圖', '載入內建教學示範地圖', toolbar, function () {
      pushHistory();
      state.map = loadDemoMap();
      afterMapReplaced('已載入示範地圖（教學示意）');
    });
    btn('📄 新地圖', '建立空白地圖', toolbar, function () {
      pushHistory();
      state.map = createEmptyMap('未命名地圖');
      afterMapReplaced('已建立新地圖');
    });

    var zoomInBtn = el('button', null, '+', zoomCtl);
    zoomInBtn.title = '放大';
    zoomInBtn.addEventListener('click', function () { zoomBy(1.35); });
    var zoomOutBtn = el('button', null, '−', zoomCtl);
    zoomOutBtn.title = '縮小';
    zoomOutBtn.addEventListener('click', function () { zoomBy(1 / 1.35); });
    var zoomFitBtn = el('button', null, '⌂', zoomCtl);
    zoomFitBtn.title = '全圖範圍';
    zoomFitBtn.addEventListener('click', function () { fitToMap(); });

    function setTool(toolId) {
      state.tool = toolId;
      if (toolId !== 'line' && toolId !== 'polygon') state.draft = null;
      if (toolId !== 'measure') { /* 保留量測結果供檢視 */ }
      if (toolId === 'route-pick') state.routePickStage = 0;
      Object.keys(toolBtns).forEach(function (id) {
        toolBtns[id].classList.toggle('pro-gis-active', id === toolId);
      });
      var tool = TOOLS.filter(function (t) { return t.id === toolId; })[0];
      hintEl.textContent = tool ? tool.hint : '';
      canvas.style.cursor = toolId === 'pan' ? 'grab'
        : (toolId === 'select' ? 'default' : 'crosshair');
      draw();
    }
    function setStatus(text) { statusEl.textContent = text; }
    function addLog(text) {
      var now = new Date();
      state.log.unshift(pad2(now.getHours()) + ':' + pad2(now.getMinutes()) +
        ':' + pad2(now.getSeconds()) + '　' + text);
      if (state.log.length > 60) state.log.length = 60;
      renderLog();
    }

    /* ---------------- 歷史（復原/重做） ---------------- */
    function snapshot() {
      return JSON.stringify({
        map: state.map, activeLayerId: state.activeLayerId,
        selected: state.selected, choro: state.choro
      });
    }
    function pushHistory() {
      state.history.push(snapshot());
      if (state.history.length > 60) state.history.shift();
      state.future = [];
      refreshHistoryBtns();
    }
    function restoreSnapshot(json) {
      try {
        var data = JSON.parse(json);
        state.map = data.map;
        state.activeLayerId = data.activeLayerId;
        state.selected = data.selected;
        state.choro = data.choro;
        state.draft = null;
        refreshAll();
      } catch (e) { setStatus('復原失敗：' + e.message); }
    }
    function undo() {
      if (!state.history.length) return;
      state.future.push(snapshot());
      restoreSnapshot(state.history.pop());
      refreshHistoryBtns();
      setStatus('已復原');
    }
    function redo() {
      if (!state.future.length) return;
      state.history.push(snapshot());
      restoreSnapshot(state.future.pop());
      refreshHistoryBtns();
      setStatus('已重做');
    }
    function refreshHistoryBtns() {
      undoBtn.disabled = !state.history.length;
      redoBtn.disabled = !state.future.length;
    }

    /* ---------------- 查詢輔助 ---------------- */
    function layerById(id) {
      return state.map.layers.filter(function (l) { return l.id === id; })[0] || null;
    }
    function activeLayer() {
      return layerById(state.activeLayerId) || state.map.layers[0] || null;
    }
    function selectedFeature() {
      if (!state.selected) return null;
      var layer = layerById(state.selected.layerId);
      if (!layer) return null;
      var feature = layer.features.filter(function (f) {
        return f.id === state.selected.featureId;
      })[0];
      return feature ? { layer: layer, feature: feature } : null;
    }
    function selectFeature(layerId, featureId, switchPanel) {
      state.selected = featureId ? { layerId: layerId, featureId: featureId } : null;
      if (layerId) state.activeLayerId = layerId;
      refreshLayers();
      renderProps();
      draw();
      if (switchPanel && featureId) showPanel('props');
    }
    function coreSyncAddFeature(layer, feature) {
      coreCall('addFeature', [state.map, layer.id, feature]);
      coreCall('addFeature', [layer, feature]);
    }
    function coreSyncRemoveFeature(layer, feature) {
      coreCall('removeFeature', [state.map, layer.id, feature.id]);
      coreCall('removeFeature', [layer, feature.id]);
    }
    function addFeatureToLayer(layer, feature, selectIt) {
      layer.features.push(feature);
      coreSyncAddFeature(layer, feature);
      if (selectIt) {
        state.selected = { layerId: layer.id, featureId: feature.id };
        state.activeLayerId = layer.id;
      }
      refreshLayers();
      renderProps();
      draw();
      return feature;
    }
    function addLayer(name, color) {
      var layer = {
        id: uid('layer'),
        name: name || ('圖層 ' + (state.map.layers.length + 1)),
        color: color || PALETTE[state.map.layers.length % PALETTE.length],
        visible: true, opacity: 0.85, features: []
      };
      state.map.layers.push(layer);
      coreCall('addLayer', [state.map, layer]);
      state.activeLayerId = layer.id;
      refreshLayers();
      refreshAnalysisSelects();
      draw();
      return layer;
    }
    function afterMapReplaced(message) {
      state.selected = null;
      state.draft = null;
      state.measure = [];
      state.route = null;
      state.choro = null;
      state.activeLayerId = state.map.layers.length
        ? state.map.layers[state.map.layers.length - 1].id : null;
      refreshAll();
      fitToMap();
      setStatus(message + '；共 ' + state.map.layers.length + ' 圖層、' +
        mapFeatureCount(state.map) + ' 圖徵');
      addLog(message);
    }
    function refreshAll() {
      refreshLayers();
      renderProps();
      refreshAnalysisSelects();
      renderLegend();
      refreshHistoryBtns();
      draw();
    }

    /* ---------------- 投影與視圖 ---------------- */
    /* 等距圓柱投影（教學示意）：x 依 cos(中心緯度) 校正。核心 project/
       unproject 若回傳可驗證的形狀則優先採用，否則用內建公式。 */
    function canvasSize() {
      var rect = canvasWrap.getBoundingClientRect();
      return {
        w: Math.max(50, rect.width || canvasWrap.clientWidth || 640),
        h: Math.max(50, rect.height || canvasWrap.clientHeight || 480)
      };
    }
    function project(lonLat) {
      var size = canvasSize();
      var out = coreCall('project', [lonLat[0], lonLat[1], state.view, size],
        function (v) {
          return (Array.isArray(v) && isNum(v[0]) && isNum(v[1])) ||
            (v && isNum(v.x) && isNum(v.y));
        });
      if (Array.isArray(out)) return { x: out[0], y: out[1] };
      if (out && isNum(out.x)) return { x: out.x, y: out.y };
      var kx = state.view.scale * Math.cos(state.view.centerLat * DEG);
      return {
        x: size.w / 2 + (lonLat[0] - state.view.centerLon) * kx,
        y: size.h / 2 - (lonLat[1] - state.view.centerLat) * state.view.scale
      };
    }
    function unproject(px, py) {
      var size = canvasSize();
      var out = coreCall('unproject', [px, py, state.view, size], function (v) {
        return isCoordPair(v) || (v && isNum(v.lon) && isNum(v.lat));
      });
      if (isCoordPair(out)) return [+out[0], +out[1]];
      if (out && isNum(out.lon)) return [out.lon, out.lat];
      var kx = state.view.scale * Math.cos(state.view.centerLat * DEG);
      return [
        state.view.centerLon + (px - size.w / 2) / kx,
        state.view.centerLat - (py - size.h / 2) / state.view.scale
      ];
    }
    function zoomBy(factor, anchorPx) {
      var size = canvasSize();
      var anchor = anchorPx || { x: size.w / 2, y: size.h / 2 };
      var before = unproject(anchor.x, anchor.y);
      state.view.scale = clamp(state.view.scale * factor, 18, 60000);
      var after = unproject(anchor.x, anchor.y);
      state.view.centerLon += before[0] - after[0];
      state.view.centerLat += before[1] - after[1];
      clampView();
      draw();
    }
    function clampView() {
      state.view.centerLon = clamp(state.view.centerLon, -180, 180);
      state.view.centerLat = clamp(state.view.centerLat, -85, 85);
    }
    function fitToBbox(bb, padding) {
      if (!bb) return;
      var size = canvasSize();
      var pad = padding == null ? 46 : padding;
      var spanLon = Math.max(0.02, bb.maxLon - bb.minLon);
      var spanLat = Math.max(0.02, bb.maxLat - bb.minLat);
      state.view.centerLon = (bb.minLon + bb.maxLon) / 2;
      state.view.centerLat = (bb.minLat + bb.maxLat) / 2;
      var kx = Math.cos(state.view.centerLat * DEG);
      var scaleX = (size.w - pad * 2) / (spanLon * kx);
      var scaleY = (size.h - pad * 2) / spanLat;
      state.view.scale = clamp(Math.min(scaleX, scaleY), 18, 60000);
      draw();
    }
    function fitToMap() {
      var bb = mapBbox(state.map) || bboxOf(ISLAND_OUTLINE);
      fitToBbox(bb);
      setStatus('已縮放至全圖範圍');
    }
    function zoomToFeature(feature) {
      if (feature.type === 'point') {
        state.view.centerLon = feature.coords[0];
        state.view.centerLat = feature.coords[1];
        state.view.scale = Math.max(state.view.scale, 1400);
        draw();
      } else {
        fitToBbox(featureBbox(feature), 70);
      }
    }
    function graticuleStep() {
      var targetPx = 90;
      var raw = targetPx / state.view.scale;
      var steps = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5,
        1, 2, 5, 10, 20, 45];
      for (var i = 0; i < steps.length; i++) {
        if (steps[i] >= raw) return steps[i];
      }
      return 45;
    }
    function niceScaleKm() {
      /* 目標約 110px 的「整數」公里數。 */
      var kmPerDegLat = 110.574;
      var pxPerKm = state.view.scale / kmPerDegLat;
      var rawKm = 110 / pxPerKm;
      var choices = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
      var best = choices[0];
      choices.forEach(function (c) {
        if (Math.abs(Math.log(c / rawKm)) < Math.abs(Math.log(best / rawKm))) best = c;
      });
      return { km: best, px: best * pxPerKm };
    }

    /* ---------------- 畫布繪製 ---------------- */
    function resizeCanvas() {
      var size = canvasSize();
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(size.w * dpr);
      canvas.height = Math.round(size.h * dpr);
      draw();
    }
    function pathCoords(ctx, coords, close) {
      coords.forEach(function (c, i) {
        var p = project(c);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      if (close && coords.length > 2) ctx.closePath();
    }
    function choroColorFor(layer, feature) {
      if (!state.choro || state.choro.layerId !== layer.id) return null;
      var value = num(feature.properties[state.choro.property], NaN);
      var idx = classIndex(value, state.choro.breaks);
      if (idx < 0) return 'rgba(150,150,150,.45)';
      return state.choro.colors[Math.min(idx, state.choro.colors.length - 1)];
    }
    function drawFeature(ctx, layer, feature, isSelected, isHover) {
      var theme = BASEMAPS[state.basemap];
      var fill = choroColorFor(layer, feature);
      ctx.save();
      ctx.globalAlpha = layer.opacity;
      if (feature.type === 'polygon') {
        ctx.beginPath();
        pathCoords(ctx, feature.coords, true);
        ctx.fillStyle = fill ? hexToRgba(fill, 0.78)
          : hexToRgba(layer.color, isSelected ? 0.5 : 0.32);
        ctx.fill();
        ctx.lineWidth = isSelected ? 2.6 : (isHover ? 2.2 : 1.6);
        ctx.strokeStyle = isSelected ? '#ffd166' : layer.color;
        ctx.stroke();
      } else if (feature.type === 'line') {
        ctx.beginPath();
        pathCoords(ctx, feature.coords, false);
        ctx.lineWidth = isSelected ? 4 : (isHover ? 3.4 : 2.4);
        ctx.strokeStyle = isSelected ? '#ffd166' : layer.color;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.stroke();
        ctx.beginPath();
        pathCoords(ctx, feature.coords, false);
        ctx.lineWidth = 1.1;
        ctx.strokeStyle = theme.bg === '#0d2233'
          ? 'rgba(255,255,255,.75)' : 'rgba(20,40,55,.55)';
        ctx.stroke();
      } else if (feature.type === 'point') {
        var p = project(feature.coords);
        var pop = num(feature.properties.population, 0);
        var r = pop > 0 ? clamp(3.5 + Math.sqrt(pop) / 320, 4, 11) : 5;
        if (isSelected || isHover) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, r + 5, 0, Math.PI * 2);
          ctx.strokeStyle = '#ffd166';
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = fill || layer.color;
        ctx.fill();
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = 'rgba(255,255,255,.9)';
        ctx.stroke();
      }
      ctx.restore();
      if (state.showLabels && feature.properties && feature.properties.name) {
        var anchor = feature.type === 'point'
          ? project(feature.coords)
          : project(featureCentroid(feature));
        var size = canvasSize();
        if (anchor.x > -60 && anchor.x < size.w + 60 &&
            anchor.y > -20 && anchor.y < size.h + 20) {
          ctx.save();
          ctx.font = feature.type === 'point' ? '12px sans-serif' : '11.5px sans-serif';
          ctx.textAlign = 'center';
          ctx.lineWidth = 3;
          ctx.strokeStyle = state.basemap === 'dark'
            ? 'rgba(8,22,34,.85)' : 'rgba(255,255,255,.85)';
          var label = String(feature.properties.name);
          var ly = feature.type === 'point' ? anchor.y - 10 : anchor.y;
          ctx.strokeText(label, anchor.x, ly);
          ctx.fillStyle = theme.text;
          ctx.fillText(label, anchor.x, ly);
          ctx.restore();
        }
      }
    }
    function drawVertices(ctx, feature) {
      var coords = feature.type === 'point' ? [feature.coords] : feature.coords;
      coords.forEach(function (c) {
        var p = project(c);
        ctx.save();
        ctx.fillStyle = '#ffd166';
        ctx.strokeStyle = '#5a3d00';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.rect(p.x - 4.5, p.y - 4.5, 9, 9);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      });
    }
    function draw() {
      var ctx = canvas.getContext('2d');
      if (!ctx) return;
      var size = canvasSize();
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(size.w * dpr) ||
          canvas.height !== Math.round(size.h * dpr)) {
        canvas.width = Math.round(size.w * dpr);
        canvas.height = Math.round(size.h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var theme = BASEMAPS[state.basemap];
      canvasWrap.style.background = theme.bg;
      ctx.fillStyle = theme.bg;
      ctx.fillRect(0, 0, size.w, size.h);

      /* 示意陸地輪廓 */
      ctx.beginPath();
      pathCoords(ctx, ISLAND_OUTLINE, true);
      ctx.fillStyle = theme.land;
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = theme.landEdge;
      ctx.stroke();
      if (state.basemap === 'terrain') {
        ctx.save();
        ctx.clip();
        for (var t = 0; t < 7; t++) {
          ctx.beginPath();
          var ridge = ISLAND_OUTLINE.map(function (c) {
            var cc = centroid(ISLAND_OUTLINE);
            var f = 1 - t * 0.11;
            return [cc[0] + (c[0] - cc[0]) * f, cc[1] + (c[1] - cc[1]) * f];
          });
          pathCoords(ctx, ridge, true);
          ctx.strokeStyle = 'rgba(90,120,70,' + (0.16 + t * 0.05) + ')';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        ctx.restore();
      }

      /* 經緯網 */
      if (state.showGraticule) {
        var step = graticuleStep();
        var nw = unproject(0, 0);
        var se = unproject(size.w, size.h);
        ctx.save();
        ctx.strokeStyle = theme.grid;
        ctx.fillStyle = theme.gridLabel;
        ctx.lineWidth = 1;
        ctx.font = '10.5px ui-monospace,monospace';
        var lon = Math.floor(nw[0] / step) * step;
        for (; lon <= se[0] + step; lon += step) {
          var px = project([lon, nw[1]]).x;
          ctx.beginPath();
          ctx.moveTo(px, 0);
          ctx.lineTo(px, size.h);
          ctx.stroke();
          ctx.fillText(lon.toFixed(step < 0.01 ? 3 : step < 1 ? 2 : 0) + '°E',
            px + 3, size.h - 6);
        }
        var lat = Math.floor(se[1] / step) * step;
        for (; lat <= nw[1] + step; lat += step) {
          var py = project([nw[0], lat]).y;
          ctx.beginPath();
          ctx.moveTo(0, py);
          ctx.lineTo(size.w, py);
          ctx.stroke();
          ctx.fillText(lat.toFixed(step < 0.01 ? 3 : step < 1 ? 2 : 0) + '°N',
            4, py - 3);
        }
        ctx.restore();
      }

      /* 路網（可選顯示） */
      if (state.showRoadGraph) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255,209,102,.4)';
        ctx.lineWidth = 1.2;
        var drawn = {};
        graph.nodes.forEach(function (n) {
          (graph.adj[n.id] || []).forEach(function (e) {
            var key = [n.id, e.to].sort().join('|');
            if (drawn[key]) return;
            drawn[key] = true;
            var m = graphNodeById(graph, e.to);
            if (!m) return;
            var a = project([n.lon, n.lat]);
            var b = project([m.lon, m.lat]);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          });
        });
        graph.nodes.forEach(function (n) {
          var p = project([n.lon, n.lat]);
          ctx.beginPath();
          ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
          ctx.fillStyle = '#ffd166';
          ctx.fill();
        });
        ctx.restore();
      }

      /* 圖層（由下而上） */
      state.map.layers.forEach(function (layer) {
        if (!layer.visible) return;
        layer.features.forEach(function (feature) {
          var isSel = state.selected &&
            state.selected.layerId === layer.id &&
            state.selected.featureId === feature.id;
          var isHover = state.hoverFeature &&
            state.hoverFeature.layerId === layer.id &&
            state.hoverFeature.featureId === feature.id;
          drawFeature(ctx, layer, feature, isSel, isHover);
        });
      });

      /* 路線 */
      if (state.route && state.route.astar && state.route.astar.found) {
        var coords = state.route.astar.coords;
        ctx.save();
        ctx.beginPath();
        pathCoords(ctx, coords, false);
        ctx.lineWidth = 5.5;
        ctx.strokeStyle = 'rgba(255,209,102,.85)';
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.beginPath();
        pathCoords(ctx, coords, false);
        ctx.lineWidth = 2.4;
        ctx.strokeStyle = '#e4572e';
        ctx.stroke();
        [coords[0], coords[coords.length - 1]].forEach(function (c, i) {
          var p = project(c);
          ctx.beginPath();
          ctx.arc(p.x, p.y, 8, 0, Math.PI * 2);
          ctx.fillStyle = i === 0 ? '#57a773' : '#d64545';
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = '#fff';
          ctx.stroke();
          ctx.fillStyle = '#fff';
          ctx.font = 'bold 10px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(i === 0 ? '起' : '終', p.x, p.y + 3.5);
        });
        ctx.restore();
      }

      /* 量測 */
      if (state.measure.length) {
        ctx.save();
        ctx.beginPath();
        pathCoords(ctx, state.measure, state.measure.length >= 3);
        ctx.lineWidth = 2.2;
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = '#ffd166';
        if (state.measure.length >= 3) {
          ctx.fillStyle = 'rgba(255,209,102,.18)';
          ctx.fill();
        }
        ctx.stroke();
        ctx.setLineDash([]);
        state.measure.forEach(function (c, i) {
          var p = project(c);
          ctx.beginPath();
          ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = '#ffd166';
          ctx.fill();
          ctx.strokeStyle = '#5a3d00';
          ctx.stroke();
          if (i > 0) {
            var prev = project(state.measure[i - 1]);
            var segKm = haversineKm(state.measure[i - 1], c);
            ctx.font = '11.5px sans-serif';
            ctx.textAlign = 'center';
            ctx.lineWidth = 3;
            ctx.strokeStyle = 'rgba(8,22,34,.85)';
            var mx = (p.x + prev.x) / 2, my = (p.y + prev.y) / 2 - 6;
            ctx.strokeText(fmtKm(segKm), mx, my);
            ctx.fillStyle = '#ffe9a8';
            ctx.fillText(fmtKm(segKm), mx, my);
          }
        });
        ctx.restore();
      }

      /* 繪製中草稿 */
      if (state.draft && state.draft.coords.length) {
        ctx.save();
        ctx.beginPath();
        pathCoords(ctx, state.draft.coords, state.draft.type === 'polygon');
        ctx.lineWidth = 2.2;
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = '#7ee0ff';
        if (state.draft.type === 'polygon' && state.draft.coords.length >= 3) {
          ctx.fillStyle = 'rgba(126,224,255,.2)';
          ctx.fill();
        }
        ctx.stroke();
        ctx.setLineDash([]);
        state.draft.coords.forEach(function (c) {
          var p = project(c);
          ctx.beginPath();
          ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
          ctx.fillStyle = '#7ee0ff';
          ctx.fill();
        });
        if (state.cursor) {
          var last = project(state.draft.coords[state.draft.coords.length - 1]);
          var cur = project(state.cursor);
          ctx.beginPath();
          ctx.moveTo(last.x, last.y);
          ctx.lineTo(cur.x, cur.y);
          ctx.strokeStyle = 'rgba(126,224,255,.55)';
          ctx.stroke();
        }
        ctx.restore();
      }
      if (state.rectDraft) {
        var a = project(state.rectDraft.start);
        var b = project(state.rectDraft.end);
        ctx.save();
        ctx.strokeStyle = '#7ee0ff';
        ctx.fillStyle = 'rgba(126,224,255,.18)';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 4]);
        var rx = Math.min(a.x, b.x), ry = Math.min(a.y, b.y);
        var rw = Math.abs(b.x - a.x), rh = Math.abs(b.y - a.y);
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.restore();
      }

      /* 編輯頂點 */
      var sel = selectedFeature();
      if (sel && (state.tool === 'edit' || state.tool === 'select')) {
        if (state.tool === 'edit') drawVertices(ctx, sel.feature);
      }

      drawScaleBar(ctx, size);
      drawNorthArrow(ctx, size);
      updateReadout();
    }
    function drawScaleBar(ctx, size) {
      var scale = niceScaleKm();
      var x = size.w - scale.px - 18;
      var y = size.h - 34;
      ctx.save();
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'center';
      var dark = state.basemap === 'dark';
      ctx.fillStyle = dark ? 'rgba(10,25,38,.72)' : 'rgba(255,255,255,.78)';
      ctx.fillRect(x - 6, y - 16, scale.px + 12, 30);
      ctx.fillStyle = dark ? '#eaf4fb' : '#17303f';
      ctx.fillRect(x, y, scale.px / 2, 5);
      ctx.strokeStyle = dark ? '#eaf4fb' : '#17303f';
      ctx.strokeRect(x, y, scale.px, 5);
      ctx.fillText(fmtKm(scale.km) + '（示意）', x + scale.px / 2, y - 4);
      ctx.restore();
    }
    function drawNorthArrow(ctx, size) {
      var x = size.w - 30;
      var y = 64;
      ctx.save();
      ctx.translate(x, y);
      ctx.beginPath();
      ctx.arc(0, 0, 17, 0, Math.PI * 2);
      ctx.fillStyle = state.basemap === 'dark'
        ? 'rgba(10,25,38,.72)' : 'rgba(255,255,255,.8)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(128,160,180,.7)';
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, -13);
      ctx.lineTo(5, 4);
      ctx.lineTo(0, 0);
      ctx.lineTo(-5, 4);
      ctx.closePath();
      ctx.fillStyle = '#e4572e';
      ctx.fill();
      ctx.fillStyle = state.basemap === 'dark' ? '#eaf4fb' : '#17303f';
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('N', 0, 14);
      ctx.restore();
    }
    function updateReadout() {
      var parts = [];
      if (state.cursor) parts.push(fmtLonLat(state.cursor[0], state.cursor[1]));
      parts.push('縮放 ' + fmt(state.view.scale, 0) + ' px/°');
      parts.push(state.map.layers.length + ' 圖層 / ' +
        mapFeatureCount(state.map) + ' 圖徵');
      var sel = selectedFeature();
      if (sel) parts.push('已選：' + featureName(sel.feature));
      readoutEl.textContent = parts.join('　·　');
    }

    /* ---------------- 命中測試與吸附 ---------------- */
    function distToSegmentPx(px, py, a, b) {
      var dx = b.x - a.x, dy = b.y - a.y;
      var len2 = dx * dx + dy * dy;
      var t = len2 === 0 ? 0
        : clamp(((px - a.x) * dx + (py - a.y) * dy) / len2, 0, 1);
      var cx = a.x + t * dx, cy = a.y + t * dy;
      return Math.hypot(px - cx, py - cy);
    }
    function hitTest(px, py) {
      var lonLat = unproject(px, py);
      for (var li = state.map.layers.length - 1; li >= 0; li--) {
        var layer = state.map.layers[li];
        if (!layer.visible) continue;
        for (var fi = layer.features.length - 1; fi >= 0; fi--) {
          var f = layer.features[fi];
          var hit = false;
          if (f.type === 'point') {
            var p = project(f.coords);
            hit = Math.hypot(px - p.x, py - p.y) <= 11;
          } else if (f.type === 'line') {
            for (var i = 1; i < f.coords.length && !hit; i++) {
              hit = distToSegmentPx(px, py,
                project(f.coords[i - 1]), project(f.coords[i])) <= 7;
            }
          } else if (f.type === 'polygon') {
            hit = pointInPolygon(lonLat, f.coords);
            if (!hit) {
              for (var j = 0; j < f.coords.length && !hit; j++) {
                hit = distToSegmentPx(px, py, project(f.coords[j]),
                  project(f.coords[(j + 1) % f.coords.length])) <= 6;
              }
            }
          }
          if (hit) return { layer: layer, feature: f };
        }
      }
      return null;
    }
    function snapCoord(lonLat, px, py) {
      if (!state.snap) return lonLat;
      var best = null, bestD = 12;
      state.map.layers.forEach(function (layer) {
        if (!layer.visible) return;
        layer.features.forEach(function (f) {
          var coords = f.type === 'point' ? [f.coords] : f.coords;
          coords.forEach(function (c) {
            var p = project(c);
            var d = Math.hypot(px - p.x, py - p.y);
            if (d < bestD) { bestD = d; best = c; }
          });
        });
      });
      if (best) return best.slice();
      return [Math.round(lonLat[0] / 0.005) * 0.005,
        Math.round(lonLat[1] / 0.005) * 0.005];
    }
    function vertexAt(feature, px, py) {
      var coords = feature.type === 'point' ? [feature.coords] : feature.coords;
      for (var i = 0; i < coords.length; i++) {
        var p = project(coords[i]);
        if (Math.hypot(px - p.x, py - p.y) <= 10) return i;
      }
      return -1;
    }

    /* ---------------- 繪圖完成 ---------------- */
    function defaultFeatureName(type, layer) {
      var names = { point: '新點', line: '新線', polygon: '新分區' };
      var count = layer.features.filter(function (f) { return f.type === type; }).length;
      return names[type] + ' ' + (count + 1);
    }
    function finishDraft() {
      if (!state.draft) return;
      var layer = activeLayer();
      if (!layer) { setStatus('沒有作用圖層，請先新增圖層'); return; }
      var coords = state.draft.coords;
      var type = state.draft.type;
      if ((type === 'line' && coords.length < 2) ||
          (type === 'polygon' && coords.length < 3)) {
        setStatus(type === 'line' ? '線至少需要 2 個頂點' : '面至少需要 3 個頂點');
        return;
      }
      pushHistory();
      var feature = {
        id: uid('f'), type: type, coords: clone(coords),
        properties: { name: defaultFeatureName(type, layer), kind: '手繪' }
      };
      state.draft = null;
      addFeatureToLayer(layer, feature, true);
      var m = featureMeasure(feature);
      setStatus('已新增「' + feature.properties.name + '」' +
        (m.lengthKm ? '，長度 ' + fmtKm(m.lengthKm) : '') +
        (m.areaKm2 ? '，面積 ' + fmtArea(m.areaKm2) : ''));
      addLog('新增圖徵 ' + feature.properties.name + '（' + layer.name + '）');
    }
    function cancelDraft() {
      state.draft = null;
      state.rectDraft = null;
      draw();
    }
    function deleteSelected() {
      var sel = selectedFeature();
      if (!sel) { setStatus('尚未選取圖徵'); return; }
      pushHistory();
      sel.layer.features = sel.layer.features.filter(function (f) {
        return f.id !== sel.feature.id;
      });
      coreSyncRemoveFeature(sel.layer, sel.feature);
      setStatus('已刪除「' + featureName(sel.feature) + '」');
      addLog('刪除圖徵 ' + featureName(sel.feature));
      state.selected = null;
      refreshAll();
    }
    function duplicateSelected() {
      var sel = selectedFeature();
      if (!sel) { setStatus('尚未選取圖徵'); return; }
      pushHistory();
      var copy = clone(sel.feature);
      copy.id = uid('f');
      var offset = 0.03;
      if (copy.type === 'point') {
        copy.coords = [copy.coords[0] + offset, copy.coords[1] - offset];
      } else {
        copy.coords = copy.coords.map(function (c) {
          return [c[0] + offset, c[1] - offset];
        });
      }
      copy.properties = copy.properties || {};
      copy.properties.name = (copy.properties.name || '圖徵') + ' 複本';
      addFeatureToLayer(sel.layer, copy, true);
      setStatus('已複製圖徵');
    }

    /* ---------------- 滑鼠/觸控互動 ---------------- */
    var drag = null; /* { kind:'pan'|'vertex'|'rect'|'maybe-pan', ... } */
    function eventPos(ev) {
      var rect = canvas.getBoundingClientRect();
      return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
    }
    canvas.addEventListener('wheel', function (ev) {
      ev.preventDefault();
      var pos = eventPos(ev);
      zoomBy(ev.deltaY < 0 ? 1.16 : 1 / 1.16, pos);
    }, { passive: false });
    canvas.addEventListener('pointerdown', function (ev) {
      canvas.setPointerCapture(ev.pointerId);
      var pos = eventPos(ev);
      var lonLat = unproject(pos.x, pos.y);
      var snapped = snapCoord(lonLat, pos.x, pos.y);
      if (ev.button === 1 || ev.button === 2 || state.tool === 'pan') {
        drag = {
          kind: 'pan', startX: pos.x, startY: pos.y,
          centerLon: state.view.centerLon, centerLat: state.view.centerLat
        };
        canvas.style.cursor = 'grabbing';
        return;
      }
      if (state.tool === 'point') {
        var layer = activeLayer();
        if (!layer) { setStatus('沒有作用圖層，請先新增圖層'); return; }
        pushHistory();
        var feature = {
          id: uid('f'), type: 'point', coords: snapped,
          properties: { name: defaultFeatureName('point', layer), kind: '手繪' }
        };
        addFeatureToLayer(layer, feature, true);
        setStatus('已新增點 ' + fmtLonLat(snapped[0], snapped[1]));
        return;
      }
      if (state.tool === 'line' || state.tool === 'polygon') {
        if (!state.draft || state.draft.type !== state.tool) {
          state.draft = { type: state.tool, coords: [] };
        }
        var last = state.draft.coords[state.draft.coords.length - 1];
        if (!last || Math.abs(last[0] - snapped[0]) > 1e-9 ||
            Math.abs(last[1] - snapped[1]) > 1e-9) {
          state.draft.coords.push(snapped);
        }
        var draftMeasure = state.draft.type === 'line'
          ? '目前長度 ' + fmtKm(lineLengthKm(state.draft.coords))
          : (state.draft.coords.length >= 3
            ? '目前面積 ' + fmtArea(polygonAreaKm2(state.draft.coords)) : '');
        setStatus('已加入頂點 ' + state.draft.coords.length + '，' + draftMeasure +
          '；雙擊或 Enter 完成');
        draw();
        return;
      }
      if (state.tool === 'rect') {
        drag = { kind: 'rect' };
        state.rectDraft = { start: snapped, end: snapped };
        draw();
        return;
      }
      if (state.tool === 'measure') {
        if (state.measureDone) { state.measure = []; state.measureDone = false; }
        state.measure.push(lonLat);
        updateMeasureStatus();
        draw();
        return;
      }
      if (state.tool === 'route-pick') {
        var node = nearestNode(graph, lonLat);
        if (!node) { setStatus('路網中沒有節點'); return; }
        if (state.routePickStage === 0) {
          routeStartSelect.value = node.id;
          state.routePickStage = 1;
          setStatus('起點節點：' + node.name + '，再點終點');
          hintEl.textContent = '已選起點「' + node.name + '」，請點終點附近';
        } else {
          routeEndSelect.value = node.id;
          state.routePickStage = 0;
          runRouting();
          showPanel('route');
        }
        draw();
        return;
      }
      if (state.tool === 'edit') {
        var sel = selectedFeature();
        if (sel) {
          var vi = vertexAt(sel.feature, pos.x, pos.y);
          if (vi >= 0) {
            if (ev.altKey) {
              deleteVertex(sel, vi);
              return;
            }
            pushHistory();
            drag = { kind: 'vertex', index: vi, moved: false };
            return;
          }
        }
        var hitEdit = hitTest(pos.x, pos.y);
        if (hitEdit) {
          selectFeature(hitEdit.layer.id, hitEdit.feature.id, false);
          setStatus('已選「' + featureName(hitEdit.feature) + '」，拖曳黃色頂點編輯');
        } else {
          drag = {
            kind: 'pan', startX: pos.x, startY: pos.y,
            centerLon: state.view.centerLon, centerLat: state.view.centerLat
          };
        }
        return;
      }
      /* select 工具 */
      var hit = hitTest(pos.x, pos.y);
      if (hit) {
        selectFeature(hit.layer.id, hit.feature.id, false);
        setStatus('已選「' + featureName(hit.feature) + '」（' + hit.layer.name +
          '）；到「屬性」分頁編輯');
        drag = {
          kind: 'maybe-pan', startX: pos.x, startY: pos.y,
          centerLon: state.view.centerLon, centerLat: state.view.centerLat
        };
      } else {
        selectFeature(state.activeLayerId, null, false);
        drag = {
          kind: 'pan', startX: pos.x, startY: pos.y,
          centerLon: state.view.centerLon, centerLat: state.view.centerLat
        };
        canvas.style.cursor = 'grabbing';
      }
    });
    canvas.addEventListener('pointermove', function (ev) {
      var pos = eventPos(ev);
      state.cursor = unproject(pos.x, pos.y);
      if (!drag) {
        if (state.tool === 'select' || state.tool === 'edit') {
          var hit = hitTest(pos.x, pos.y);
          var next = hit
            ? { layerId: hit.layer.id, featureId: hit.feature.id } : null;
          var changed = JSON.stringify(next) !== JSON.stringify(state.hoverFeature);
          state.hoverFeature = next;
          canvas.style.cursor = hit ? 'pointer' : 'default';
          if (changed) { draw(); return; }
        }
        updateReadout();
        if (state.draft) draw();
        return;
      }
      if (drag.kind === 'pan' || drag.kind === 'maybe-pan') {
        var dx = pos.x - drag.startX;
        var dy = pos.y - drag.startY;
        if (drag.kind === 'maybe-pan' && Math.hypot(dx, dy) < 4) return;
        var kx = state.view.scale * Math.cos(state.view.centerLat * DEG);
        state.view.centerLon = drag.centerLon - dx / kx;
        state.view.centerLat = drag.centerLat + dy / state.view.scale;
        clampView();
        draw();
      } else if (drag.kind === 'vertex') {
        var sel = selectedFeature();
        if (!sel) return;
        var snapped = snapCoord(state.cursor, pos.x, pos.y);
        if (sel.feature.type === 'point') sel.feature.coords = snapped;
        else sel.feature.coords[drag.index] = snapped;
        drag.moved = true;
        draw();
        renderPropsGeometry(sel);
      } else if (drag.kind === 'rect') {
        state.rectDraft.end = snapCoord(state.cursor, pos.x, pos.y);
        var ring = rectRing(state.rectDraft.start, state.rectDraft.end);
        setStatus('矩形面積 ' + fmtArea(polygonAreaKm2(ring)) +
          '，放開滑鼠完成');
        draw();
      }
    });
    function endDrag(ev) {
      if (!drag) return;
      var pos = eventPos(ev);
      if (drag.kind === 'rect' && state.rectDraft) {
        var ring = rectRing(state.rectDraft.start, state.rectDraft.end);
        var layer = activeLayer();
        state.rectDraft = null;
        if (layer && polygonAreaKm2(ring) > 0.0001) {
          pushHistory();
          var feature = {
            id: uid('f'), type: 'polygon', coords: ring,
            properties: {
              name: defaultFeatureName('polygon', layer), kind: '矩形分區'
            }
          };
          addFeatureToLayer(layer, feature, true);
          setStatus('已新增矩形分區，面積 ' + fmtArea(polygonAreaKm2(ring)));
        } else {
          setStatus('矩形太小，已取消');
          draw();
        }
      }
      if (drag.kind === 'vertex' && drag.moved) {
        var sel = selectedFeature();
        if (sel) {
          setStatus('已移動頂點：' + featureName(sel.feature));
          refreshLayers();
          renderProps();
        }
      }
      drag = null;
      canvas.style.cursor = state.tool === 'pan' ? 'grab' : 'crosshair';
      if (state.tool === 'select') canvas.style.cursor = 'default';
      void pos;
    }
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', function () {
      drag = null;
      state.rectDraft = null;
      draw();
    });
    canvas.addEventListener('pointerleave', function () {
      state.cursor = null;
      state.hoverFeature = null;
      updateReadout();
    });
    canvas.addEventListener('dblclick', function (ev) {
      ev.preventDefault();
      if (state.tool === 'line' || state.tool === 'polygon') {
        /* 雙擊的第二下已多加一個頂點，移除重複的最後一點。 */
        if (state.draft && state.draft.coords.length >= 2) {
          var coords = state.draft.coords;
          var a = coords[coords.length - 1];
          var b = coords[coords.length - 2];
          if (haversineKm(a, b) < 0.01) coords.pop();
        }
        finishDraft();
      } else if (state.tool === 'measure') {
        state.measureDone = true;
        updateMeasureStatus();
        draw();
      } else if (state.tool === 'select') {
        var pos = eventPos(ev);
        var hit = hitTest(pos.x, pos.y);
        if (hit) {
          selectFeature(hit.layer.id, hit.feature.id, true);
          zoomToFeature(hit.feature);
        }
      }
    });
    canvas.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
    function rectRing(a, b) {
      return [
        [Math.min(a[0], b[0]), Math.min(a[1], b[1])],
        [Math.max(a[0], b[0]), Math.min(a[1], b[1])],
        [Math.max(a[0], b[0]), Math.max(a[1], b[1])],
        [Math.min(a[0], b[0]), Math.max(a[1], b[1])]
      ];
    }
    function deleteVertex(sel, index) {
      if (sel.feature.type === 'point') {
        setStatus('點圖徵只有一個座標，請用刪除圖徵');
        return;
      }
      var min = sel.feature.type === 'polygon' ? 3 : 2;
      if (sel.feature.coords.length <= min) {
        setStatus('頂點數已達下限（' + min + '），無法再刪');
        return;
      }
      pushHistory();
      sel.feature.coords.splice(index, 1);
      setStatus('已刪除頂點，剩 ' + sel.feature.coords.length + ' 個');
      refreshAll();
    }
    function measureSummary() {
      var pts = state.measure;
      if (pts.length < 2) return null;
      var total = lineLengthKm(pts);
      var area = pts.length >= 3 ? polygonAreaKm2(pts) : null;
      var perimeter = pts.length >= 3
        ? lineLengthKm(pts.concat([pts[0]])) : null;
      return { totalKm: total, areaKm2: area, perimeterKm: perimeter };
    }
    function updateMeasureStatus() {
      var s = measureSummary();
      if (!s) {
        setStatus('量測：已點 ' + state.measure.length + ' 點，再點下一點');
        return;
      }
      setStatus('量測距離 ' + fmtKm(s.totalKm) +
        (s.areaKm2 != null
          ? '；封閉面積 ' + fmtArea(s.areaKm2) + '，周長 ' + fmtKm(s.perimeterKm)
          : '') + (state.measureDone ? '（已結束，再點重新開始）' : '；雙擊結束'));
    }

    /* ---------------- 圖層面板 ---------------- */
    var layersPanel = panels.layers;
    el('h4', null, '地圖與顯示', layersPanel);
    var mapNameRow = el('div', 'pro-gis-row', null, layersPanel);
    el('label', null, '地圖名稱', mapNameRow);
    var mapNameInput = textInput(mapNameRow, state.map.name, '地圖名稱',
      function (v) {
        state.map.name = v || '未命名地圖';
        setStatus('地圖改名為「' + state.map.name + '」');
      });
    var basemapRow = el('div', 'pro-gis-row', null, layersPanel);
    el('label', null, '底圖（示意）', basemapRow);
    selectEl(basemapRow, Object.keys(BASEMAPS).map(function (key) {
      return { value: key, label: BASEMAPS[key].label };
    }), state.basemap, function (v) {
      state.basemap = v;
      draw();
    });
    checkbox(layersPanel, '顯示經緯網（graticule）', state.showGraticule,
      function (v) { state.showGraticule = v; draw(); });
    checkbox(layersPanel, '顯示圖徵標籤', state.showLabels,
      function (v) { state.showLabels = v; draw(); });
    checkbox(layersPanel, '繪圖吸附（鄰近頂點/格網）', state.snap,
      function (v) { state.snap = v; });
    checkbox(layersPanel, '顯示路網節點與邊（示意）', state.showRoadGraph,
      function (v) { state.showRoadGraph = v; draw(); });

    el('h4', null, '搜尋圖徵', layersPanel);
    var searchRow = el('div', 'pro-gis-row', null, layersPanel);
    var searchInput = textInput(searchRow, '', '輸入名稱關鍵字…', null);
    btn('搜尋', '依名稱搜尋並縮放至第一個符合圖徵', searchRow, searchFeature);
    searchInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') searchFeature();
    });
    var searchResultEl = el('div', 'pro-gis-muted', '', layersPanel);
    function searchFeature() {
      var q = searchInput.value.trim().toLowerCase();
      if (!q) { setStatus('請輸入搜尋關鍵字'); return; }
      var matches = [];
      state.map.layers.forEach(function (layer) {
        layer.features.forEach(function (f) {
          var hay = JSON.stringify(f.properties || {}).toLowerCase();
          if (hay.indexOf(q) !== -1) matches.push({ layer: layer, feature: f });
        });
      });
      if (!matches.length) {
        searchResultEl.textContent = '找不到符合「' + q + '」的圖徵';
        return;
      }
      searchResultEl.textContent = '找到 ' + matches.length + ' 個，已選取第一個：' +
        featureName(matches[0].feature);
      selectFeature(matches[0].layer.id, matches[0].feature.id, false);
      zoomToFeature(matches[0].feature);
    }

    el('h4', null, '圖層（上層覆蓋下層）', layersPanel);
    var layerListEl = el('div', null, null, layersPanel);
    var addLayerRow = el('div', 'pro-gis-row', null, layersPanel);
    btn('＋ 新增圖層', '新增空白圖層並設為作用圖層', addLayerRow, function () {
      pushHistory();
      var layer = addLayer();
      setStatus('已新增圖層「' + layer.name + '」');
    });
    btn('全部顯示', null, addLayerRow, function () {
      state.map.layers.forEach(function (l) { l.visible = true; });
      refreshLayers();
      draw();
    });
    btn('全部隱藏', null, addLayerRow, function () {
      state.map.layers.forEach(function (l) { l.visible = false; });
      refreshLayers();
      draw();
    });
    el('p', 'pro-gis-muted',
      '點圖層卡片設為作用圖層（新圖徵畫在這裡）；眼睛切換顯示，色票改顏色，' +
      '滑桿調不透明度，↑↓ 調整繪製順序。', layersPanel);

    function typeIcon(type) {
      return type === 'point' ? '📍' : (type === 'line' ? '〰' : '⬠');
    }
    function refreshLayers() {
      mapNameInput.value = state.map.name;
      layerListEl.innerHTML = '';
      if (!state.map.layers.length) {
        el('p', 'pro-gis-muted', '尚無圖層，請按「新增圖層」。', layerListEl);
        return;
      }
      /* 面板由上而下顯示最上層。 */
      state.map.layers.slice().reverse().forEach(function (layer) {
        var card = el('div', 'pro-gis-layer' +
          (layer.id === state.activeLayerId ? ' pro-gis-active-layer' : ''),
          null, layerListEl);
        var head = el('div', 'pro-gis-layer-head', null, card);
        var visBtn = iconBtn(layer.visible ? '👁' : '🚫',
          layer.visible ? '隱藏圖層' : '顯示圖層', head, function (ev) {
            ev.stopPropagation();
            layer.visible = !layer.visible;
            refreshLayers();
            draw();
          });
        void visBtn;
        var colorInput = el('input', 'pro-gis-swatch', null, head);
        colorInput.type = 'color';
        colorInput.value = /^#[0-9a-f]{6}$/i.test(layer.color)
          ? layer.color : '#2e86ab';
        colorInput.title = '圖層顏色';
        colorInput.addEventListener('click', function (ev) { ev.stopPropagation(); });
        colorInput.addEventListener('input', function () {
          layer.color = colorInput.value;
          draw();
        });
        el('span', 'pro-gis-layer-name', layer.name, head).title = layer.name;
        el('span', 'pro-gis-badge', layer.features.length + ' 圖徵', head);
        card.addEventListener('click', function () {
          state.activeLayerId = layer.id;
          refreshLayers();
          draw();
          setStatus('作用圖層：' + layer.name);
        });

        var controls = el('div', 'pro-gis-row', null, card);
        var nameInput = textInput(controls, layer.name, '圖層名稱', function (v) {
          layer.name = v || layer.name;
          refreshLayers();
          refreshAnalysisSelects();
        });
        nameInput.addEventListener('click', function (ev) { ev.stopPropagation(); });
        iconBtn('↑', '上移一層（較晚繪製）', controls, function (ev) {
          ev.stopPropagation();
          moveLayer(layer.id, 1);
        });
        iconBtn('↓', '下移一層（較早繪製）', controls, function (ev) {
          ev.stopPropagation();
          moveLayer(layer.id, -1);
        });
        iconBtn('⌂', '縮放至圖層範圍', controls, function (ev) {
          ev.stopPropagation();
          var bb = layerBbox(layer);
          if (bb) fitToBbox(bb, 60);
          else setStatus('圖層沒有圖徵');
        });
        iconBtn('⧉', '複製圖層', controls, function (ev) {
          ev.stopPropagation();
          pushHistory();
          var copy = clone(layer);
          copy.id = uid('layer');
          copy.name = layer.name + ' 複本';
          copy.features.forEach(function (f) { f.id = uid('f'); });
          state.map.layers.push(copy);
          state.activeLayerId = copy.id;
          refreshAll();
          setStatus('已複製圖層「' + layer.name + '」');
        });
        iconBtn('🗑', '刪除圖層', controls, function (ev) {
          ev.stopPropagation();
          pushHistory();
          state.map.layers = state.map.layers.filter(function (l) {
            return l.id !== layer.id;
          });
          coreCall('removeLayer', [state.map, layer.id]);
          if (state.selected && state.selected.layerId === layer.id) {
            state.selected = null;
          }
          if (state.activeLayerId === layer.id) {
            state.activeLayerId = state.map.layers.length
              ? state.map.layers[state.map.layers.length - 1].id : null;
          }
          if (state.choro && state.choro.layerId === layer.id) {
            state.choro = null;
            renderLegend();
          }
          refreshAll();
          setStatus('已刪除圖層「' + layer.name + '」');
        });

        var opacityRow = el('div', 'pro-gis-row', null, card);
        el('label', 'pro-gis-muted', '不透明度', opacityRow);
        var opacity = el('input', null, null, opacityRow);
        opacity.type = 'range';
        opacity.min = '0.05';
        opacity.max = '1';
        opacity.step = '0.05';
        opacity.value = layer.opacity;
        opacity.style.flex = '1';
        opacity.addEventListener('click', function (ev) { ev.stopPropagation(); });
        opacity.addEventListener('input', function () {
          layer.opacity = num(opacity.value, 0.85);
          draw();
        });
        el('span', 'pro-gis-muted', Math.round(layer.opacity * 100) + '%', opacityRow);

        if (layer.features.length) {
          var list = el('ul', 'pro-gis-feat-list', null, card);
          layer.features.slice(0, 80).forEach(function (f) {
            var isSel = state.selected &&
              state.selected.layerId === layer.id &&
              state.selected.featureId === f.id;
            var li = el('li', isSel ? 'pro-gis-selected' : '', null, list);
            el('span', null, typeIcon(f.type), li);
            var nameSpan = el('span', null, featureName(f), li);
            nameSpan.style.flex = '1';
            nameSpan.style.overflow = 'hidden';
            nameSpan.style.textOverflow = 'ellipsis';
            nameSpan.style.whiteSpace = 'nowrap';
            li.title = '點選圖徵；雙擊縮放並開屬性';
            li.addEventListener('click', function (ev) {
              ev.stopPropagation();
              selectFeature(layer.id, f.id, false);
            });
            li.addEventListener('dblclick', function (ev) {
              ev.stopPropagation();
              selectFeature(layer.id, f.id, true);
              zoomToFeature(f);
            });
          });
          if (layer.features.length > 80) {
            el('li', 'pro-gis-muted',
              '…其餘 ' + (layer.features.length - 80) + ' 個圖徵未列出', list);
          }
        }
      });
    }
    function moveLayer(layerId, delta) {
      var idx = state.map.layers.findIndex(function (l) { return l.id === layerId; });
      var next = idx + delta;
      if (idx < 0 || next < 0 || next >= state.map.layers.length) return;
      pushHistory();
      var tmp = state.map.layers[idx];
      state.map.layers[idx] = state.map.layers[next];
      state.map.layers[next] = tmp;
      refreshLayers();
      draw();
    }

    /* ---------------- 屬性面板 ---------------- */
    var propsPanel = panels.props;
    var propsBody = el('div', null, null, propsPanel);
    function renderPropsGeometry(sel) {
      var node = propsBody.querySelector('.pro-gis-geom-info');
      if (node && sel) node.innerHTML = geometryInfoHtml(sel.feature);
    }
    function geometryInfoHtml(feature) {
      var m = featureMeasure(feature);
      var c = featureCentroid(feature);
      var bb = featureBbox(feature);
      var rows = [];
      rows.push('型別：' + (feature.type === 'point' ? '點'
        : feature.type === 'line' ? '線' : '面'));
      if (feature.type !== 'point') {
        rows.push('頂點數：' + feature.coords.length);
      }
      rows.push((feature.type === 'point' ? '座標：' : '質心：') +
        esc(fmtLonLat(c[0], c[1])));
      if (m.lengthKm != null) {
        rows.push((feature.type === 'polygon' ? '周長：' : '長度：') +
          esc(fmtKm(m.lengthKm)));
      }
      if (m.areaKm2 != null) rows.push('面積：' + esc(fmtArea(m.areaKm2)));
      if (bb && feature.type !== 'point') {
        rows.push('範圍：' + esc(fmtLonLat(bb.minLon, bb.minLat)) + ' ～ ' +
          esc(fmtLonLat(bb.maxLon, bb.maxLat)));
      }
      return rows.join('<br>');
    }
    function renderProps() {
      propsBody.innerHTML = '';
      var sel = selectedFeature();
      el('h4', null, '圖徵屬性', propsBody);
      if (!sel) {
        el('p', 'pro-gis-muted',
          '尚未選取圖徵。在地圖上點選，或在「圖層」分頁的清單中點選。', propsBody);
        var stats = el('div', 'pro-gis-result', null, propsBody);
        var counts = { point: 0, line: 0, polygon: 0 };
        state.map.layers.forEach(function (l) {
          l.features.forEach(function (f) { counts[f.type] += 1; });
        });
        stats.innerHTML = '<b>地圖統計</b><br>圖層 ' + state.map.layers.length +
          ' 個、圖徵 ' + mapFeatureCount(state.map) + ' 個（點 ' + counts.point +
          '、線 ' + counts.line + '、面 ' + counts.polygon + '）';
        return;
      }
      var layer = sel.layer;
      var feature = sel.feature;
      el('p', 'pro-gis-muted', '圖層：' + layer.name, propsBody);
      var geomInfo = el('div', 'pro-gis-result pro-gis-geom-info', null, propsBody);
      geomInfo.innerHTML = geometryInfoHtml(feature);

      var table = el('table', 'pro-gis-table', null, propsBody);
      var headRow = el('tr', null, null, table);
      el('th', null, '欄位', headRow);
      el('th', null, '值', headRow);
      el('th', null, '', headRow);
      var props = feature.properties || (feature.properties = {});
      Object.keys(props).forEach(function (key) {
        var row = el('tr', null, null, table);
        var keyCell = el('td', null, null, row);
        var keyInput = textInput(keyCell, key, '欄位名', function (newKey) {
          newKey = newKey.trim();
          if (!newKey || newKey === key) { renderProps(); return; }
          if (Object.prototype.hasOwnProperty.call(props, newKey)) {
            setStatus('欄位「' + newKey + '」已存在');
            renderProps();
            return;
          }
          pushHistory();
          props[newKey] = props[key];
          delete props[key];
          refreshLayers();
          renderProps();
          draw();
        });
        void keyInput;
        var valCell = el('td', null, null, row);
        var valInput = textInput(valCell, String(props[key]), '值',
          function (v) {
            pushHistory();
            var asNum = parseFloat(v);
            props[key] = (v.trim() !== '' && isFinite(asNum) &&
              String(asNum) === v.trim()) ? asNum : v;
            refreshLayers();
            draw();
            setStatus('已更新 ' + key + ' = ' + v);
          });
        void valInput;
        var delCell = el('td', null, null, row);
        iconBtn('✕', '刪除欄位', delCell, function () {
          pushHistory();
          delete props[key];
          renderProps();
          draw();
        });
      });
      if (!Object.keys(props).length) {
        var emptyRow = el('tr', null, null, table);
        var td = el('td', 'pro-gis-muted', '（無屬性欄位）', emptyRow);
        td.colSpan = 3;
      }
      var addRow = el('div', 'pro-gis-row', null, propsBody);
      var newKeyInput = textInput(addRow, '', '新欄位名', null);
      var newValInput = textInput(addRow, '', '值', null);
      btn('＋ 欄位', '新增屬性欄位', addRow, function () {
        var key = newKeyInput.value.trim();
        if (!key) { setStatus('請輸入欄位名'); return; }
        pushHistory();
        var v = newValInput.value;
        var asNum = parseFloat(v);
        props[key] = (v.trim() !== '' && isFinite(asNum) &&
          String(asNum) === v.trim()) ? asNum : v;
        renderProps();
        draw();
      });

      el('h4', null, '圖徵操作', propsBody);
      var ops = el('div', 'pro-gis-row', null, propsBody);
      btn('⌂ 縮放至圖徵', null, ops, function () { zoomToFeature(feature); });
      btn('⧉ 複製', null, ops, duplicateSelected);
      btn('✎ 編輯頂點', '切換到頂點編輯工具', ops, function () { setTool('edit'); });
      btn('🗑 刪除', null, ops, deleteSelected, 'pro-gis-danger');
      var moveRow = el('div', 'pro-gis-row', null, propsBody);
      el('label', null, '移到圖層', moveRow);
      var moveSelect = selectEl(moveRow, state.map.layers.map(function (l) {
        return { value: l.id, label: l.name };
      }), layer.id, null);
      btn('移動', null, moveRow, function () {
        var target = layerById(moveSelect.value);
        if (!target || target.id === layer.id) return;
        pushHistory();
        layer.features = layer.features.filter(function (f) {
          return f.id !== feature.id;
        });
        target.features.push(feature);
        state.selected = { layerId: target.id, featureId: feature.id };
        state.activeLayerId = target.id;
        refreshAll();
        setStatus('已移到圖層「' + target.name + '」');
      });
      el('p', 'pro-gis-muted',
        '提示：數值欄位（如 population、density）可用於面量圖著色與分析。',
        propsBody);
    }

    /* ---------------- 分析面板 ---------------- */
    var analysisPanel = panels.analysis;

    el('h4', null, '緩衝區（Buffer）', analysisPanel);
    el('p', 'pro-gis-muted', '以已選圖徵為中心產生指定半徑的緩衝面，存入新圖層。',
      analysisPanel);
    var bufferRow = el('div', 'pro-gis-row', null, analysisPanel);
    el('label', null, '半徑 km', bufferRow);
    var bufferRadius = numberInput(bufferRow, 10, 0.1, 500, 'any');
    btn('產生緩衝區', null, bufferRow, runBuffer);
    function runBuffer() {
      var sel = selectedFeature();
      if (!sel) { setStatus('請先選取一個圖徵再做緩衝'); showPanel('layers'); return; }
      var radius = num(bufferRadius.value, NaN);
      if (!isFinite(radius) || radius <= 0) {
        setStatus('半徑必須為正數（km）');
        return;
      }
      var ring = null;
      if (sel.feature.type === 'point') {
        ring = bufferPointRing(sel.feature.coords, radius);
      } else if (sel.feature.type === 'line') {
        ring = bufferLineRing(sel.feature.coords, radius);
      } else {
        ring = bufferPolygonRing(sel.feature.coords, radius);
      }
      if (!ring || ring.length < 3) {
        setStatus('緩衝區產生失敗');
        return;
      }
      pushHistory();
      var layer = addLayer('緩衝 ' + fmtKm(radius) + '：' +
        featureName(sel.feature), '#3aa6a0');
      layer.opacity = 0.55;
      var feature = {
        id: uid('f'), type: 'polygon', coords: stripClosing(ring),
        properties: {
          name: featureName(sel.feature) + ' 緩衝區',
          radiusKm: radius, kind: '緩衝區（示意）'
        }
      };
      addFeatureToLayer(layer, feature, true);
      var area = polygonAreaKm2(feature.coords);
      setStatus('緩衝區完成，面積約 ' + fmtArea(area));
      addLog('緩衝區：' + featureName(sel.feature) + ' 半徑 ' + fmtKm(radius) +
        '，面積 ' + fmtArea(area));
      showResult('<b>緩衝區</b>：' + esc(featureName(sel.feature)) +
        ' 半徑 ' + esc(fmtKm(radius)) + '<br>面積約 ' + esc(fmtArea(area)) +
        '（教學近似）');
    }

    el('h4', null, '圖層交集（Intersect）', analysisPanel);
    el('p', 'pro-gis-muted', '計算兩個面圖層兩兩交集，結果存入新圖層。',
      analysisPanel);
    var intersectRowA = el('div', 'pro-gis-row', null, analysisPanel);
    el('label', null, '圖層 A', intersectRowA);
    var intersectA = selectEl(intersectRowA, [], null, null);
    var intersectRowB = el('div', 'pro-gis-row', null, analysisPanel);
    el('label', null, '圖層 B', intersectRowB);
    var intersectB = selectEl(intersectRowB, [], null, null);
    var intersectBtnRow = el('div', 'pro-gis-row', null, analysisPanel);
    btn('計算交集', null, intersectBtnRow, runIntersect);
    function polygonFeaturesOf(layer) {
      return layer ? layer.features.filter(function (f) {
        return f.type === 'polygon';
      }) : [];
    }
    function runIntersect() {
      var layerA = layerById(intersectA.value);
      var layerB = layerById(intersectB.value);
      if (!layerA || !layerB) { setStatus('請選擇兩個圖層'); return; }
      if (layerA.id === layerB.id) {
        setStatus('交集需要兩個不同圖層');
        return;
      }
      var polysA = polygonFeaturesOf(layerA);
      var polysB = polygonFeaturesOf(layerB);
      if (!polysA.length || !polysB.length) {
        setStatus('兩個圖層都必須含有面圖徵');
        return;
      }
      var results = [];
      polysA.forEach(function (a) {
        polysB.forEach(function (b) {
          var ring = intersectRings(a.coords, b.coords);
          if (ring && ring.length >= 3) {
            var area = polygonAreaKm2(ring);
            if (area > 0.0001) {
              results.push({
                id: uid('f'), type: 'polygon', coords: stripClosing(ring),
                properties: {
                  name: featureName(a) + ' ∩ ' + featureName(b),
                  areaKm2: Math.round(area * 1000) / 1000,
                  kind: '交集（示意）'
                }
              });
            }
          }
        });
      });
      if (!results.length) {
        setStatus('兩圖層沒有重疊區域');
        showResult('<b>交集</b>：「' + esc(layerA.name) + '」與「' +
          esc(layerB.name) + '」沒有重疊區域。');
        return;
      }
      pushHistory();
      var layer = addLayer('交集：' + layerA.name + ' ∩ ' + layerB.name, '#d64570');
      layer.opacity = 0.65;
      results.forEach(function (f) { layer.features.push(f); });
      refreshAll();
      var totalArea = results.reduce(function (s, f) {
        return s + polygonAreaKm2(f.coords);
      }, 0);
      setStatus('交集完成：' + results.length + ' 個面，總面積 ' + fmtArea(totalArea));
      addLog('交集 ' + layerA.name + ' ∩ ' + layerB.name + '：' +
        results.length + ' 面，' + fmtArea(totalArea));
      showResult('<b>交集</b>：「' + esc(layerA.name) + '」∩「' + esc(layerB.name) +
        '」<br>' + results.length + ' 個交集面，總面積 ' +
        esc(fmtArea(totalArea)) + '（教學近似）');
    }

    el('h4', null, '空間連接（Spatial Join）', analysisPanel);
    el('p', 'pro-gis-muted', '統計每個面圖徵內含的點圖徵數量。', analysisPanel);
    var joinRowP = el('div', 'pro-gis-row', null, analysisPanel);
    el('label', null, '點圖層', joinRowP);
    var joinPoints = selectEl(joinRowP, [], null, null);
    var joinRowG = el('div', 'pro-gis-row', null, analysisPanel);
    el('label', null, '面圖層', joinRowG);
    var joinPolys = selectEl(joinRowG, [], null, null);
    var joinWriteBack = checkbox(analysisPanel,
      '把數量寫回面圖徵屬性 join_count', true, null);
    var joinBtnRow = el('div', 'pro-gis-row', null, analysisPanel);
    btn('執行空間連接', null, joinBtnRow, runSpatialJoin);
    function runSpatialJoin() {
      var pointLayer = layerById(joinPoints.value);
      var polyLayer = layerById(joinPolys.value);
      if (!pointLayer || !polyLayer) { setStatus('請選擇點與面圖層'); return; }
      var points = pointLayer.features.filter(function (f) {
        return f.type === 'point';
      });
      var polys = polygonFeaturesOf(polyLayer);
      if (!points.length || !polys.length) {
        setStatus('點圖層需含點、面圖層需含面圖徵');
        return;
      }
      var counts = spatialJoinCounts(points, polys);
      if (joinWriteBack.checked) {
        pushHistory();
        polys.forEach(function (poly, i) {
          poly.properties = poly.properties || {};
          poly.properties.join_count = counts[i];
        });
        refreshLayers();
        renderProps();
      }
      var matched = counts.reduce(function (s, c) { return s + c; }, 0);
      var rowsHtml = polys.map(function (poly, i) {
        return '<tr><td>' + esc(featureName(poly)) + '</td><td>' + counts[i] +
          '</td><td>' + esc(fmtArea(polygonAreaKm2(poly.coords))) + '</td></tr>';
      }).join('');
      showResult('<b>空間連接</b>：「' + esc(pointLayer.name) + '」→「' +
        esc(polyLayer.name) + '」<br>' + points.length + ' 個點中 ' + matched +
        ' 個落在面內' +
        '<table class="pro-gis-table"><tr><th>面圖徵</th><th>點數</th>' +
        '<th>面積</th></tr>' + rowsHtml + '</table>');
      setStatus('空間連接完成：' + matched + '/' + points.length + ' 點落在面內');
      addLog('空間連接 ' + pointLayer.name + ' → ' + polyLayer.name + '：' +
        matched + '/' + points.length);
    }

    el('h4', null, '量測與查詢', analysisPanel);
    var measureRow = el('div', 'pro-gis-row', null, analysisPanel);
    btn('📏 量測工具', '切換到量測工具，在地圖上逐點點擊', measureRow, function () {
      setTool('measure');
      setStatus('量測模式：在地圖上逐點點擊，雙擊結束');
    });
    btn('清除量測', null, measureRow, function () {
      state.measure = [];
      state.measureDone = false;
      draw();
      setStatus('已清除量測');
    });
    var nearestRow = el('div', 'pro-gis-row', null, analysisPanel);
    btn('🏙 最近城市', '以已選圖徵或地圖中心查詢最近城市', nearestRow, runNearestCity);
    btn('📍 以游標查詢', '以目前游標位置查詢最近城市', nearestRow, function () {
      if (!state.cursor) { setStatus('請先把游標移到地圖上'); return; }
      reportNearestCity(state.cursor, '游標位置');
    });
    function runNearestCity() {
      var sel = selectedFeature();
      var center = sel ? featureCentroid(sel.feature)
        : [state.view.centerLon, state.view.centerLat];
      reportNearestCity(center, sel ? featureName(sel.feature) : '地圖中心');
    }
    function reportNearestCity(center, fromLabel) {
      var result = nearestCity(center, cities);
      if (!result) { setStatus('沒有城市資料'); return; }
      var ranked = cities.map(function (c) {
        return { city: c, km: haversineKm(center, [c.lon, c.lat]) };
      }).sort(function (a, b) { return a.km - b.km; }).slice(0, 5);
      var rowsHtml = ranked.map(function (r) {
        return '<tr><td>' + esc(r.city.name) + '</td><td>' + esc(fmtKm(r.km)) +
          '</td><td>' + esc(fmtInt(r.city.population)) + '</td></tr>';
      }).join('');
      showResult('<b>最近城市</b>（自' + esc(fromLabel) + ' ' +
        esc(fmtLonLat(center[0], center[1])) + '）<br>最近：<b>' +
        esc(result.city.name) + '</b>，直線距離 ' + esc(fmtKm(result.km)) +
        '（示意）<table class="pro-gis-table"><tr><th>城市</th><th>距離</th>' +
        '<th>人口（示意）</th></tr>' + rowsHtml + '</table>');
      setStatus('最近城市：' + result.city.name + '（' + fmtKm(result.km) + '）');
      addLog('最近城市查詢：' + fromLabel + ' → ' + result.city.name +
        ' ' + fmtKm(result.km));
    }

    el('h4', null, '半徑內人口估計（示意）', analysisPanel);
    el('p', 'pro-gis-muted',
      '以已選圖徵（或地圖中心）為圓心，加總半徑內城市人口並依距離衰減加權。' +
      '僅供教學示意，非人口統計。', analysisPanel);
    var popRow = el('div', 'pro-gis-row', null, analysisPanel);
    el('label', null, '半徑 km', popRow);
    var popRadius = numberInput(popRow, 50, 1, 500, 'any');
    btn('估計人口', null, popRow, runPopulation);
    function runPopulation() {
      var radius = num(popRadius.value, NaN);
      if (!isFinite(radius) || radius <= 0) {
        setStatus('半徑必須為正數（km）');
        return;
      }
      var sel = selectedFeature();
      var center = sel ? featureCentroid(sel.feature)
        : [state.view.centerLon, state.view.centerLat];
      var result = populationWithinRadius(center, radius, cities);
      var rowsHtml = result.rows.map(function (r) {
        return '<tr><td>' + esc(r.name) + '</td><td>' + esc(fmtKm(r.km)) +
          '</td><td>' + esc(fmtInt(r.population)) + '</td><td>' +
          esc(fmt(r.weight, 2)) + '</td></tr>';
      }).join('');
      showResult('<b>半徑人口估計（示意）</b><br>圓心：' +
        esc(sel ? featureName(sel.feature) : '地圖中心') + ' ' +
        esc(fmtLonLat(center[0], center[1])) + '，半徑 ' + esc(fmtKm(radius)) +
        '<br>範圍面積約 ' + esc(fmtArea(result.areaKm2)) +
        '<br>半徑內城市人口合計：<b>' + esc(fmtInt(result.insidePopulation)) +
        '</b> 人<br>距離衰減加權估計：<b>' + esc(fmtInt(result.weightedEstimate)) +
        '</b> 人（示意）' +
        (result.rows.length
          ? '<table class="pro-gis-table"><tr><th>城市</th><th>距離</th>' +
            '<th>人口</th><th>權重</th></tr>' + rowsHtml + '</table>'
          : '<br>半徑內沒有示範城市。'));
      setStatus('半徑 ' + fmtKm(radius) + ' 內估計人口 ' +
        fmtInt(result.weightedEstimate) + ' 人（示意）');
      addLog('半徑人口估計：' + fmtKm(radius) + ' → ' +
        fmtInt(result.weightedEstimate) + ' 人（示意）');
      /* 同時畫出半徑圈方便對照。 */
      pushHistory();
      var layer = addLayer('人口估計半徑 ' + fmtKm(radius), '#8e6cc8');
      layer.opacity = 0.4;
      addFeatureToLayer(layer, {
        id: uid('f'), type: 'polygon',
        coords: stripClosing(bufferPointRing(center, radius)),
        properties: {
          name: '估計半徑 ' + fmtKm(radius),
          weightedPopulation: result.weightedEstimate,
          kind: '人口估計（示意）'
        }
      }, true);
    }

    el('h4', null, '面量圖（Choropleth）', analysisPanel);
    el('p', 'pro-gis-muted', '依數值屬性分級著色面（或點）圖徵，並顯示圖例。',
      analysisPanel);
    var choroRowL = el('div', 'pro-gis-row', null, analysisPanel);
    el('label', null, '圖層', choroRowL);
    var choroLayerSelect = selectEl(choroRowL, [], null, function () {
      refreshChoroProperties();
    });
    var choroRowP = el('div', 'pro-gis-row', null, analysisPanel);
    el('label', null, '數值欄位', choroRowP);
    var choroPropSelect = selectEl(choroRowP, [], null, null);
    var choroRowC = el('div', 'pro-gis-row', null, analysisPanel);
    el('label', null, '分級方式', choroRowC);
    var choroMethod = selectEl(choroRowC, [
      { value: 'equal', label: '等距分級' },
      { value: 'quantile', label: '分位數分級' },
      { value: 'stddev', label: '標準差分級' }
    ], 'equal', null);
    var choroRowN = el('div', 'pro-gis-row', null, analysisPanel);
    el('label', null, '級數', choroRowN);
    var choroClasses = numberInput(choroRowN, 5, 2, 6, 1);
    el('label', null, '色階', choroRowN);
    var choroPalette = selectEl(choroRowN,
      Object.keys(CHORO_PALETTES).map(function (name) {
        return { value: name, label: name };
      }), '藍色階', null);
    var choroBtnRow = el('div', 'pro-gis-row', null, analysisPanel);
    btn('套用面量圖', null, choroBtnRow, runChoropleth, 'pro-gis-primary');
    btn('清除面量圖', null, choroBtnRow, function () {
      state.choro = null;
      renderLegend();
      draw();
      setStatus('已清除面量圖著色');
    });
    function numericProperties(layer) {
      var keys = {};
      if (!layer) return [];
      layer.features.forEach(function (f) {
        Object.keys(f.properties || {}).forEach(function (key) {
          if (isNum(num(f.properties[key], NaN)) &&
              typeof f.properties[key] === 'number') keys[key] = true;
        });
      });
      return Object.keys(keys);
    }
    function refreshChoroProperties() {
      var layer = layerById(choroLayerSelect.value);
      var props = numericProperties(layer);
      setOptions(choroPropSelect, props.length
        ? props.map(function (p) { return { value: p, label: p }; })
        : [{ value: '', label: '（此圖層無數值欄位）' }], true);
    }
    function runChoropleth() {
      var layer = layerById(choroLayerSelect.value);
      var property = choroPropSelect.value;
      if (!layer || !property) {
        setStatus('請選擇含數值欄位的圖層');
        return;
      }
      var values = layer.features.map(function (f) {
        return num(f.properties[property], NaN);
      }).filter(isNum);
      if (values.length < 2) {
        setStatus('數值欄位至少需要 2 個圖徵有值');
        return;
      }
      var classes = clamp(Math.round(num(choroClasses.value, 5)), 2, 6);
      var breaks = classifyBreaks(values, classes, choroMethod.value);
      var palette = CHORO_PALETTES[choroPalette.value] || CHORO_PALETTES['藍色階'];
      var colors = [];
      for (var i = 0; i < breaks.length - 1; i++) {
        var idx = Math.round(i * (palette.length - 1) /
          Math.max(1, breaks.length - 2));
        colors.push(palette[idx]);
      }
      state.choro = {
        layerId: layer.id, property: property, breaks: breaks,
        colors: colors, palette: choroPalette.value,
        method: choroMethod.value
      };
      layer.visible = true;
      refreshLayers();
      renderLegend();
      draw();
      setStatus('面量圖已套用：' + layer.name + ' 依 ' + property +
        ' 分 ' + (breaks.length - 1) + ' 級');
      addLog('面量圖：' + layer.name + ' / ' + property + '（' +
        (breaks.length - 1) + ' 級）');
    }
    function renderLegend() {
      if (!state.choro) { legendEl.innerHTML = ''; return; }
      var layer = layerById(state.choro.layerId);
      var html = '<b>' + esc(layer ? layer.name : '圖層') + '</b><br>' +
        esc(state.choro.property) + '<br>';
      for (var i = 0; i < state.choro.breaks.length - 1; i++) {
        html += '<span class="pro-gis-chip" style="background:' +
          esc(state.choro.colors[i]) + '"></span>' +
          esc(fmt(state.choro.breaks[i], 1)) + ' – ' +
          esc(fmt(state.choro.breaks[i + 1], 1)) + '<br>';
      }
      html += '<span class="pro-gis-muted" style="color:#cfe3f2">分級著色（示意）</span>';
      legendEl.innerHTML = html;
    }

    var analysisResult = el('div', 'pro-gis-result', '', analysisPanel);
    function showResult(html) { analysisResult.innerHTML = html; }
    el('h4', null, '操作紀錄', analysisPanel);
    var logEl = el('div', 'pro-gis-log', '', analysisPanel);
    function renderLog() {
      logEl.innerHTML = state.log.length
        ? state.log.map(function (line) {
          return '<div>' + esc(line) + '</div>';
        }).join('')
        : '<div class="pro-gis-muted">尚無紀錄</div>';
    }
    renderLog();

    function refreshAnalysisSelects() {
      var options = state.map.layers.map(function (l) {
        return { value: l.id, label: l.name + '（' + l.features.length + '）' };
      });
      [intersectA, intersectB, joinPoints, joinPolys, choroLayerSelect]
        .forEach(function (select) { setOptions(select, options, true); });
      /* 預設挑選合理的圖層組合。 */
      var polyLayers = state.map.layers.filter(function (l) {
        return polygonFeaturesOf(l).length;
      });
      var pointLayers = state.map.layers.filter(function (l) {
        return l.features.some(function (f) { return f.type === 'point'; });
      });
      if (polyLayers[0]) {
        intersectA.value = polyLayers[0].id;
        joinPolys.value = polyLayers[0].id;
        choroLayerSelect.value = polyLayers[0].id;
      }
      if (polyLayers[1]) intersectB.value = polyLayers[1].id;
      else if (polyLayers[0]) intersectB.value = polyLayers[0].id;
      if (pointLayers[0]) joinPoints.value = pointLayers[0].id;
      refreshChoroProperties();
    }

    /* ---------------- 路線面板 ---------------- */
    var routePanel = panels.route;
    el('h4', null, '路網路徑規劃（示意）', routePanel);
    el('p', 'pro-gis-muted',
      '路網由示範城市節點與近鄰邊構成（或核心 buildRoadGraph 提供），' +
      '距離含道路曲折係數，時間以平均車速粗估，皆為教學示意，非導航依據。',
      routePanel);
    var routeStartRow = el('div', 'pro-gis-row', null, routePanel);
    el('label', null, '起點', routeStartRow);
    var routeStartSelect = selectEl(routeStartRow, [], null, null);
    var routeEndRow = el('div', 'pro-gis-row', null, routePanel);
    el('label', null, '終點', routeEndRow);
    var routeEndSelect = selectEl(routeEndRow, [], null, null);
    var routeSpeedRow = el('div', 'pro-gis-row', null, routePanel);
    el('label', null, '平均車速 km/h（示意）', routeSpeedRow);
    var routeSpeed = numberInput(routeSpeedRow, 70, 10, 130, 1);
    var routeBtnRow = el('div', 'pro-gis-row', null, routePanel);
    btn('🧭 規劃路線', '以 A* 搜尋最短路徑並與 Dijkstra 比較', routeBtnRow,
      runRouting, 'pro-gis-primary');
    btn('⇄ 交換起終點', null, routeBtnRow, function () {
      var tmp = routeStartSelect.value;
      routeStartSelect.value = routeEndSelect.value;
      routeEndSelect.value = tmp;
      if (state.route) runRouting();
    });
    btn('🗺 地圖點選', '在地圖上依序點起點與終點，吸附最近節點', routeBtnRow,
      function () {
        setTool('route-pick');
        setStatus('路線點選：先點起點附近，再點終點附近');
      });
    btn('清除路線', null, routeBtnRow, function () {
      state.route = null;
      routeResult.innerHTML = '';
      draw();
      setStatus('已清除路線');
    });
    var routeGraphInfo = el('p', 'pro-gis-muted', '', routePanel);
    var routeResult = el('div', 'pro-gis-result', '', routePanel);
    function refreshRouteSelects() {
      var options = graph.nodes.map(function (n) {
        return { value: n.id, label: n.name };
      });
      setOptions(routeStartSelect, options, true);
      setOptions(routeEndSelect, options, true);
      if (graph.nodes.length > 1 && routeStartSelect.value === routeEndSelect.value) {
        routeEndSelect.value = graph.nodes[graph.nodes.length - 1].id;
      }
      var edgeCount = 0;
      graph.nodes.forEach(function (n) {
        edgeCount += (graph.adj[n.id] || []).length;
      });
      routeGraphInfo.textContent = '路網：' + graph.nodes.length + ' 節點、' +
        Math.round(edgeCount / 2) + ' 條邊（來源：' +
        (graph.source === 'core' ? '核心 buildRoadGraph' : '內建示意路網') +
        '；Dijkstra：' + (coreHasDijkstra() ? '核心提供' : '內建實作') + '）';
    }
    function formatDuration(hours) {
      if (!isFinite(hours)) return '—';
      var totalMin = Math.round(hours * 60);
      var h = Math.floor(totalMin / 60);
      var m = totalMin % 60;
      return (h ? h + ' 小時 ' : '') + m + ' 分鐘';
    }
    function runRouting() {
      var startId = routeStartSelect.value;
      var goalId = routeEndSelect.value;
      if (!startId || !goalId) { setStatus('請選擇起點與終點'); return; }
      if (startId === goalId) {
        setStatus('起點與終點相同，請改選不同城市');
        return;
      }
      var astar = routeAStar(graph, startId, goalId);
      var dijkstra = routeDijkstra(graph, startId, goalId);
      if (!astar || !astar.found) {
        state.route = null;
        routeResult.innerHTML = '找不到路徑：兩節點在示意路網中不連通。';
        draw();
        return;
      }
      state.route = {
        astar: astar, dijkstra: dijkstra, startId: startId, goalId: goalId
      };
      var speed = clamp(num(routeSpeed.value, 70), 10, 130);
      var hours = astar.km / speed;
      var straightKm = haversineKm(astar.coords[0],
        astar.coords[astar.coords.length - 1]);
      var stops = astar.path.map(function (n) { return n.name; }).join(' → ');
      var compareHtml = '';
      if (dijkstra && dijkstra.found) {
        var aVisited = astar.visited == null ? '—' : astar.visited;
        var dVisited = dijkstra.visited == null ? '—' : dijkstra.visited;
        var saved = (isNum(astar.visited) && isNum(dijkstra.visited) &&
          dijkstra.visited > 0)
          ? Math.max(0, Math.round((1 - astar.visited / dijkstra.visited) * 100))
          : null;
        compareHtml = '<table class="pro-gis-table">' +
          '<tr><th>演算法</th><th>距離</th><th>造訪節點</th><th>路徑節點</th></tr>' +
          '<tr><td>A*' + (astar.fromCore ? '（核心）' : '') + '</td><td>' +
          esc(fmtKm(astar.km)) + '</td><td>' + esc(String(aVisited)) +
          '</td><td>' + astar.path.length + '</td></tr>' +
          '<tr><td>Dijkstra' + (dijkstra.fromCore ? '（核心）' : '') +
          '</td><td>' + esc(fmtKm(dijkstra.km)) + '</td><td>' +
          esc(String(dVisited)) + '</td><td>' + dijkstra.path.length +
          '</td></tr></table>' +
          (saved != null
            ? 'A* 以啟發函數少造訪約 ' + saved + '% 節點（示意路網）。'
            : '');
      }
      routeResult.innerHTML =
        '<b>' + esc(astar.path[0].name) + ' → ' +
        esc(astar.path[astar.path.length - 1].name) + '</b><br>' +
        '路徑：' + esc(stops) + '<br>' +
        '道路距離約 <b>' + esc(fmtKm(astar.km)) + '</b>（直線 ' +
        esc(fmtKm(straightKm)) + '）<br>' +
        '以 ' + esc(fmt(speed, 0)) + ' km/h 估計約 <b>' +
        esc(formatDuration(hours)) + '</b>（示意）' + compareHtml;
      setStatus('路線完成：' + fmtKm(astar.km) + '，約 ' +
        formatDuration(hours) + '（示意）');
      addLog('路線 ' + astar.path[0].name + ' → ' +
        astar.path[astar.path.length - 1].name + '：' + fmtKm(astar.km));
      var bb = bboxOf(astar.coords);
      if (bb) {
        bb.minLon -= 0.15; bb.maxLon += 0.15;
        bb.minLat -= 0.15; bb.maxLat += 0.15;
        fitToBbox(bb, 60);
      } else draw();
    }
    var routeSaveRow = el('div', 'pro-gis-row', null, routePanel);
    btn('把路線存為圖層', '將目前路線存成線圖徵圖層', routeSaveRow, function () {
      if (!state.route || !state.route.astar.found) {
        setStatus('尚未規劃路線');
        return;
      }
      pushHistory();
      var astar = state.route.astar;
      var layer = addLayer('路線：' + astar.path[0].name + ' → ' +
        astar.path[astar.path.length - 1].name, '#e4572e');
      addFeatureToLayer(layer, {
        id: uid('f'), type: 'line', coords: clone(astar.coords),
        properties: {
          name: astar.path[0].name + ' → ' +
            astar.path[astar.path.length - 1].name,
          distanceKm: Math.round(astar.km * 100) / 100,
          stops: astar.path.map(function (n) { return n.name; }).join(' → '),
          kind: '路線（示意）'
        }
      }, true);
      setStatus('路線已存為圖層');
    });
    el('p', 'pro-gis-muted',
      '快捷：工具列「🧭 路線點選」可在地圖上點選起終點，自動吸附最近路網節點。',
      routePanel);

    /* ---------------- 資料面板（匯入/匯出/VFS） ---------------- */
    var dataPanel = panels.data;
    el('h4', null, 'GeoJSON 匯入 / 匯出', dataPanel);
    var importRow = el('div', 'pro-gis-row', null, dataPanel);
    var fileInput = el('input', null, null, importRow);
    fileInput.type = 'file';
    fileInput.accept = '.geojson,.json,application/geo+json,application/json';
    fileInput.style.flex = '1';
    fileInput.style.minWidth = '0';
    fileInput.addEventListener('change', function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          pushHistory();
          state.map = importGeoJSONText(String(reader.result || ''));
          afterMapReplaced('已匯入 GeoJSON：' + file.name);
          notify('GIS 地圖編輯', '已匯入 ' + file.name + '，共 ' +
            mapFeatureCount(state.map) + ' 圖徵');
        } catch (e) {
          setStatus('匯入失敗：' + e.message);
        }
        fileInput.value = '';
      };
      reader.onerror = function () { setStatus('讀取檔案失敗'); };
      reader.readAsText(file);
    });
    var exportRow = el('div', 'pro-gis-row', null, dataPanel);
    btn('⬇ 匯出 GeoJSON', '下載目前地圖為 .geojson', exportRow, function () {
      var text = exportGeoJSONString(state.map);
      var filename = (state.map.name || 'map').replace(/[\\/:*?"<>|]/g, '_') +
        '.geojson';
      downloadText(filename, text, 'application/geo+json;charset=utf-8');
      setStatus('已匯出 ' + filename + '（' + mapFeatureCount(state.map) + ' 圖徵）');
      addLog('匯出 GeoJSON：' + filename);
    });
    btn('⧉ 複製 GeoJSON', '複製 GeoJSON 到剪貼簿', exportRow, function () {
      var text = exportGeoJSONString(state.map);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () {
          setStatus('GeoJSON 已複製到剪貼簿');
        }, function () {
          pasteArea.value = text;
          setStatus('剪貼簿不可用，已填入下方文字框');
        });
      } else {
        pasteArea.value = text;
        setStatus('剪貼簿不可用，已填入下方文字框');
      }
    });
    el('p', 'pro-gis-muted', '或把 GeoJSON 貼到下方文字框再匯入：', dataPanel);
    var pasteArea = el('textarea', 'pro-gis-textarea', null, dataPanel);
    pasteArea.placeholder = '{"type":"FeatureCollection","features":[...]}';
    pasteArea.spellcheck = false;
    var pasteRow = el('div', 'pro-gis-row', null, dataPanel);
    btn('匯入貼上的 GeoJSON', null, pasteRow, function () {
      var text = pasteArea.value.trim();
      if (!text) { setStatus('文字框是空的'); return; }
      try {
        pushHistory();
        state.map = importGeoJSONText(text);
        afterMapReplaced('已匯入貼上的 GeoJSON');
      } catch (e) {
        setStatus('匯入失敗：' + e.message);
      }
    });
    btn('填入目前 GeoJSON', null, pasteRow, function () {
      pasteArea.value = exportGeoJSONString(state.map);
    });

    el('h4', null, '虛擬檔案系統（VFS）存讀', dataPanel);
    var vfsRow = el('div', 'pro-gis-row', null, dataPanel);
    el('label', null, '路徑', vfsRow);
    var vfsPath = textInput(vfsRow, '/home/user/gis-map.json', '/home/user/…', null);
    var vfsBtnRow = el('div', 'pro-gis-row', null, dataPanel);
    btn('💾 存到 VFS', '以核心 serialize（或內建 JSON）存檔', vfsBtnRow, saveToVfs);
    btn('📂 從 VFS 載入', '載入先前存檔或 GeoJSON', vfsBtnRow, loadFromVfs);
    var vfsStatus = el('p', 'pro-gis-muted', '', dataPanel);
    function serializeMap() {
      var out = coreCall('serialize', [state.map], function (v) {
        return (typeof v === 'string' && v.length > 2) ||
          (v && typeof v === 'object');
      });
      if (typeof out === 'string') return out;
      if (out) return JSON.stringify(out, null, 2);
      return JSON.stringify({
        format: 'kavalan-gis-ui', version: 1, map: state.map
      }, null, 2);
    }
    function deserializeMap(text) {
      var out = coreCall('deserialize', [text], function (v) {
        return v && (Array.isArray(v.layers) || Array.isArray(v.features));
      });
      if (out) {
        var fromCore = normalizeMap(out, '載入地圖');
        if (mapFeatureCount(fromCore) || fromCore.layers.length) return fromCore;
      }
      var parsed = JSON.parse(text);
      if (parsed && parsed.format === 'kavalan-gis-ui' && parsed.map) {
        return normalizeMap(parsed.map, parsed.map.name);
      }
      return importGeoJSONText(text);
    }
    function saveToVfs() {
      var path = vfsPath.value.trim();
      if (!path) { setStatus('請輸入 VFS 路徑'); return; }
      if (!KOS.fs || typeof KOS.fs.write !== 'function') {
        vfsStatus.textContent = 'VFS（KOS.fs）目前不可用，無法存檔。';
        setStatus('VFS 不可用');
        return;
      }
      try {
        var dir = path.slice(0, path.lastIndexOf('/')) || '/';
        if (KOS.fs.exists && !KOS.fs.exists(dir) && KOS.fs.mkdir) {
          var parts = dir.split('/').filter(Boolean);
          var cur = '';
          parts.forEach(function (part) {
            cur += '/' + part;
            if (!KOS.fs.exists(cur)) KOS.fs.mkdir(cur);
          });
        }
        KOS.fs.write(path, serializeMap());
        vfsStatus.textContent = '已存到 ' + path + '（' +
          mapFeatureCount(state.map) + ' 圖徵）';
        setStatus('已存檔到 ' + path);
        addLog('VFS 存檔：' + path);
      } catch (e) {
        vfsStatus.textContent = '存檔失敗：' + e.message;
        setStatus('存檔失敗：' + e.message);
      }
    }
    function loadFromVfs() {
      var path = vfsPath.value.trim();
      if (!path) { setStatus('請輸入 VFS 路徑'); return; }
      if (!KOS.fs || typeof KOS.fs.read !== 'function') {
        vfsStatus.textContent = 'VFS（KOS.fs）目前不可用，無法載入。';
        setStatus('VFS 不可用');
        return;
      }
      try {
        var text = KOS.fs.read(path);
        pushHistory();
        state.map = deserializeMap(String(text));
        afterMapReplaced('已從 VFS 載入 ' + path);
        vfsStatus.textContent = '已載入 ' + path;
      } catch (e) {
        vfsStatus.textContent = '載入失敗：' + e.message;
        setStatus('載入失敗：' + e.message);
      }
    }

    el('h4', null, '範例與重設', dataPanel);
    var sampleRow = el('div', 'pro-gis-row', null, dataPanel);
    btn('🎓 載入示範地圖', null, sampleRow, function () {
      pushHistory();
      state.map = loadDemoMap();
      afterMapReplaced('已載入示範地圖（教學示意）');
    });
    btn('📄 空白地圖', null, sampleRow, function () {
      pushHistory();
      state.map = createEmptyMap('未命名地圖');
      afterMapReplaced('已建立空白地圖');
    });
    btn('🏙 城市點圖層', '把示範城市加入為新點圖層', sampleRow, function () {
      pushHistory();
      var layer = addLayer('城市（示意）', '#e4572e');
      cities.forEach(function (c) {
        layer.features.push({
          id: uid('f'), type: 'point', coords: [c.lon, c.lat],
          properties: { name: c.name, population: c.population, kind: '城市（示意）' }
        });
      });
      refreshAll();
      setStatus('已加入 ' + cities.length + ' 個城市點（示意）');
    });
    el('h4', null, '操作說明', dataPanel);
    el('p', 'pro-gis-muted',
      '平移：拖曳地圖或方向鍵；縮放：滾輪、＋/− 按鈕或 +/- 鍵。' +
      '工具快捷鍵：V 選取、H 平移、P 點、L 線、G 面、R 矩形、E 編輯頂點、' +
      'M 量測。Enter 完成繪圖，Esc 取消，Delete 刪除所選，' +
      'Ctrl+Z 復原、Ctrl+Y 重做。編輯頂點時 Alt+點頂點可刪除該頂點。',
      dataPanel);
    el('p', 'pro-gis-muted',
      '核心狀態：' + (core() ? 'KOS.pro.gis 已載入（防禦式使用）'
        : 'KOS.pro.gis 未載入，使用內建幾何實作') +
      '；城市資料 ' + cities.length + ' 筆（示意）。', dataPanel);

    /* ---------------- 鍵盤 ---------------- */
    function isTypingTarget(ev) {
      var t = ev.target;
      return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' ||
        t.tagName === 'SELECT' || t.isContentEditable);
    }
    function onKeyDown(ev) {
      if (!document.body.contains(root)) return;
      if (isTypingTarget(ev)) return;
      var key = ev.key;
      if ((ev.ctrlKey || ev.metaKey) && key.toLowerCase() === 'z') {
        ev.preventDefault();
        if (ev.shiftKey) redo(); else undo();
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && key.toLowerCase() === 'y') {
        ev.preventDefault();
        redo();
        return;
      }
      if (key === 'Enter' && state.draft) { finishDraft(); return; }
      if (key === 'Escape') {
        cancelDraft();
        if (state.measure.length && !state.measureDone) {
          state.measureDone = true;
          updateMeasureStatus();
        }
        setStatus('已取消目前繪製');
        return;
      }
      if (key === 'Delete' || key === 'Backspace') {
        ev.preventDefault();
        deleteSelected();
        return;
      }
      if (key === '+' || key === '=') { zoomBy(1.3); return; }
      if (key === '-' || key === '_') { zoomBy(1 / 1.3); return; }
      var panStep = 60 / state.view.scale;
      if (key === 'ArrowLeft') { state.view.centerLon -= panStep; draw(); return; }
      if (key === 'ArrowRight') { state.view.centerLon += panStep; draw(); return; }
      if (key === 'ArrowUp') { state.view.centerLat += panStep; draw(); return; }
      if (key === 'ArrowDown') { state.view.centerLat -= panStep; draw(); return; }
      var toolKeys = {
        v: 'select', h: 'pan', p: 'point', l: 'line',
        g: 'polygon', r: 'rect', e: 'edit', m: 'measure'
      };
      var tool = toolKeys[key.toLowerCase()];
      if (tool) setTool(tool);
    }
    document.addEventListener('keydown', onKeyDown);

    /* ---------------- 尺寸與清理 ---------------- */
    var resizeObserver = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(function () { resizeCanvas(); });
      resizeObserver.observe(canvasWrap);
    }
    if (win && typeof win.onResize === 'function') {
      try { win.onResize(function () { resizeCanvas(); }); } catch (e) { /* ignore */ }
    }
    if (win && typeof win.onClose === 'function') {
      try {
        win.onClose(function () {
          document.removeEventListener('keydown', onKeyDown);
          if (resizeObserver) resizeObserver.disconnect();
        });
      } catch (e) { /* ignore */ }
    }

    /* ---------------- 開啟參數與初始化 ---------------- */
    if (args && typeof args === 'object') {
      if (args.map) {
        var fromArgs = normalizeMap(args.map, args.name || '開啟地圖');
        if (fromArgs.layers.length) {
          state.map = fromArgs;
          state.activeLayerId = fromArgs.layers[fromArgs.layers.length - 1].id;
        }
      } else if (args.geojson) {
        try {
          state.map = importGeoJSONText(
            typeof args.geojson === 'string'
              ? args.geojson : JSON.stringify(args.geojson));
          state.activeLayerId = state.map.layers.length
            ? state.map.layers[state.map.layers.length - 1].id : null;
        } catch (e) { setStatus('開啟參數 GeoJSON 解析失敗：' + e.message); }
      } else if (args.path && KOS.fs && KOS.fs.read) {
        try {
          state.map = deserializeMap(String(KOS.fs.read(args.path)));
          state.activeLayerId = state.map.layers.length
            ? state.map.layers[state.map.layers.length - 1].id : null;
          vfsPath.value = args.path;
        } catch (e) { setStatus('開啟檔案失敗：' + e.message); }
      }
      if (args.tool && toolBtns[args.tool]) state.tool = args.tool;
    }
    refreshRouteSelects();
    refreshAll();
    setTool(state.tool);
    /* 等版面完成後再 fit，避免 canvas 尺寸為 0。 */
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(function () {
        resizeCanvas();
        fitToMap();
      });
    } else {
      resizeCanvas();
      fitToMap();
    }
    setStatus('示範地圖已載入（教學示意）：' + state.map.layers.length +
      ' 圖層、' + mapFeatureCount(state.map) + ' 圖徵');
    addLog('開啟 GIS 地圖編輯器');
    return {
      getState: function () { return state; },
      draw: draw,
      fitToMap: fitToMap
    };
  }

  /* ================================================================ */
  /* 對外 API（供整合與 headless 測試）                                  */
  /* ================================================================ */

  KOS.pro.gisUI = {
    version: '1.0.0',
    open: openGis,
    normalizeMap: normalizeMap,
    normalizeCities: normalizeCities,
    toGeoJSON: toGeoJSON,
    importGeoJSONText: importGeoJSONText,
    exportGeoJSONString: exportGeoJSONString,
    fallbackDemoMap: fallbackDemoMap,
    loadDemoMap: loadDemoMap,
    sampleCities: sampleCities,
    buildRoadGraph: buildRoadGraph,
    routeAStar: routeAStar,
    routeDijkstra: routeDijkstra,
    nearestCity: nearestCity,
    spatialJoinCounts: spatialJoinCounts,
    populationWithinRadius: populationWithinRadius,
    classifyBreaks: classifyBreaks,
    /* 純邏輯測試入口 */
    _test: {
      haversineKm: haversineKm,
      fbHaversineKm: fbHaversineKm,
      lineLengthKm: lineLengthKm,
      polygonAreaKm2: polygonAreaKm2,
      pointInPolygon: pointInPolygon,
      bufferPointRing: bufferPointRing,
      bufferLineRing: bufferLineRing,
      bufferPolygonRing: bufferPolygonRing,
      intersectRings: intersectRings,
      fbClipPolygon: fbClipPolygon,
      fbClassify: fbClassify,
      classIndex: classIndex,
      fbBuildRoadGraph: fbBuildRoadGraph,
      searchRoute: searchRoute,
      nearestNode: nearestNode,
      normalizeFeature: normalizeFeature,
      normalizeGraph: normalizeGraph,
      mapFeatureCount: mapFeatureCount,
      featureMeasure: featureMeasure,
      FALLBACK_CITIES: FALLBACK_CITIES,
      ISLAND_OUTLINE: ISLAND_OUTLINE
    }
  };

  if (typeof document !== 'undefined' && KOS.registerApp) {
    KOS.registerApp({
      id: 'pro-gis',
      name: 'GIS 地圖編輯',
      icon: '🗺️',
      category: '專業工具',
      width: 1100,
      height: 720,
      open: function (args, win) { return openGis(args, win); }
    });
  }
})();
