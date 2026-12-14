var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.pro = KOS.pro || {};
(function () {
  'use strict';

  /* ============================================================
     WhiskyBoss Everything — GIS 地理資訊核心 (pro-gis)
     純邏輯、零外部相依、可在 Node vm 以 {console} 載入。
     座標一律 WGS84 經緯度（度）：[lon, lat] 或 {lon, lat}。
     距離單位公里、面積平方公里、方位角以正北為 0 度順時針。
     範例資料（海岸線／城市／河川／道路／分區）皆為手繪示意，
     非官方邊界、非測量成果，不得用於導航或法定用途。
     平面幾何（pointInPolygon 等）採經緯度平面近似：小範圍
     （縣市尺度）誤差可忽略；跨越換日線或近極區不適用。
     ============================================================ */

  var PI = Math.PI;
  var DEG = PI / 180;
  var RAD = 180 / PI;
  var EARTH_R_KM = 6371.0088;
  var EPS = 1e-9;
  var TAIWAN_CENTER = { lon: 120.95, lat: 23.7 };
  var LAYER_TYPES = ['polygon', 'line', 'point', 'mixed'];
  var GEOMETRY_TYPES = ['Point', 'LineString', 'Polygon',
    'MultiPoint', 'MultiLineString', 'MultiPolygon'];
  var LAYER_COLORS = ['#2f9e6e', '#3a7bd5', '#e67e22', '#9b59b6',
    '#e74c3c', '#16a085', '#d4a017', '#5d6d7e', '#c0397b', '#27ae60'];

  var idCounter = 0;
  function nextId(prefix) {
    idCounter += 1;
    var shared = KOS.pro && KOS.pro.shared;
    if (shared && typeof shared.nextId === 'function') {
      try { return shared.nextId(prefix || 'gis'); } catch (e) { /* 改用內建 */ }
    }
    return (prefix || 'gis') + '-' + idCounter.toString(36) + '-' +
      Math.floor(Math.random() * 0xffffff).toString(36);
  }
  function nowIso() {
    var shared = KOS.pro && KOS.pro.shared;
    if (shared && typeof shared.nowIso === 'function') {
      try { return shared.nowIso(); } catch (e) { /* 改用內建 */ }
    }
    return new Date().toISOString();
  }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function clamp(v, lo, hi) {
    if (lo > hi) { var t = lo; lo = hi; hi = t; }
    return v < lo ? lo : (v > hi ? hi : v);
  }
  function clamp01(v) { return clamp(v, 0, 1); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function roundTo(v, digits) {
    var f = Math.pow(10, digits || 0);
    return Math.round(v * f) / f;
  }
  function deepClone(obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) {
      var arr = new Array(obj.length);
      for (var i = 0; i < obj.length; i++) arr[i] = deepClone(obj[i]);
      return arr;
    }
    var out = {};
    for (var k in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, k)) out[k] = deepClone(obj[k]);
    }
    return out;
  }
  function toNumber(v, fallback) {
    var n = typeof v === 'string' ? parseFloat(v) : v;
    return isNum(n) ? n : (fallback === undefined ? NaN : fallback);
  }

  /* ---------------- 座標正規化 ---------------- */

  // 接受 [lon,lat]、{lon,lat}、{lng,lat}、{x,y}、Feature(Point)。
  function toCoord(pt) {
    if (!pt) return null;
    if (Array.isArray(pt)) {
      if (pt.length >= 2 && isNum(pt[0]) && isNum(pt[1])) return [pt[0], pt[1]];
      return null;
    }
    if (pt.type === 'Feature' && pt.geometry) return toCoord(pt.geometry);
    if (pt.type === 'Point' && Array.isArray(pt.coordinates)) {
      return toCoord(pt.coordinates);
    }
    var lon = pt.lon !== undefined ? pt.lon :
      (pt.lng !== undefined ? pt.lng : pt.x);
    var lat = pt.lat !== undefined ? pt.lat : pt.y;
    if (isNum(lon) && isNum(lat)) return [lon, lat];
    return null;
  }
  function toLonLat(pt) {
    var c = toCoord(pt);
    return c ? { lon: c[0], lat: c[1] } : null;
  }
  function isValidCoord(pt) {
    var c = toCoord(pt);
    return !!c && c[0] >= -180 && c[0] <= 180 && c[1] >= -90 && c[1] <= 90;
  }
  function normalizeLon(lon) {
    var v = ((lon + 540) % 360) - 180;
    return v === -180 && lon > 0 ? 180 : v;
  }
  function clampLat(lat) { return clamp(lat, -90, 90); }
  function coordsEqual(a, b, tol) {
    var ca = toCoord(a), cb = toCoord(b);
    if (!ca || !cb) return false;
    var t = tol === undefined ? EPS : tol;
    return Math.abs(ca[0] - cb[0]) <= t && Math.abs(ca[1] - cb[1]) <= t;
  }
  // 從各種輸入取出座標陣列（線）：LineString 幾何／Feature／[[lon,lat],...]
  function toLineCoords(input) {
    if (!input) return null;
    if (Array.isArray(input)) {
      if (input.length && toCoord(input[0]) && !Array.isArray(input[0][0])) {
        var out = [];
        for (var i = 0; i < input.length; i++) {
          var c = toCoord(input[i]);
          if (c) out.push(c);
        }
        return out.length ? out : null;
      }
      return null;
    }
    if (input.type === 'Feature') return toLineCoords(input.geometry);
    if (input.type === 'LineString') return toLineCoords(input.coordinates);
    if (input.type === 'MultiLineString' && input.coordinates.length) {
      return toLineCoords(input.coordinates[0]);
    }
    return null;
  }
  // 從各種輸入取出多邊形環陣列：Polygon 幾何／Feature／[ring]／ring 本身。
  function toPolygonRings(input) {
    if (!input) return null;
    if (input.type === 'Feature') return toPolygonRings(input.geometry);
    if (input.type === 'Polygon') return deepClone(input.coordinates);
    if (input.type === 'MultiPolygon' && input.coordinates.length) {
      return deepClone(input.coordinates[0]);
    }
    if (Array.isArray(input) && input.length) {
      // ring: [[lon,lat],...]
      if (toCoord(input[0]) && !Array.isArray(input[0][0])) {
        return [toLineCoords(input)];
      }
      // rings: [[[lon,lat],...], ...]
      if (Array.isArray(input[0]) && input[0].length &&
          toCoord(input[0][0])) {
        var rings = [];
        for (var i = 0; i < input.length; i++) {
          var r = toLineCoords(input[i]);
          if (r) rings.push(r);
        }
        return rings.length ? rings : null;
      }
    }
    return null;
  }
  function geometryOf(input) {
    if (!input) return null;
    if (input.type === 'Feature') return input.geometry || null;
    if (GEOMETRY_TYPES.indexOf(input.type) >= 0) return input;
    return null;
  }
  // 走訪幾何所有座標，cb([lon,lat])；回傳座標數。
  function eachCoord(geometry, cb) {
    var g = geometryOf(geometry) || geometry;
    if (!g || !g.coordinates) return 0;
    var count = 0;
    (function walk(node) {
      if (!Array.isArray(node)) return;
      if (node.length >= 2 && isNum(node[0]) && isNum(node[1]) &&
          !Array.isArray(node[0])) {
        cb([node[0], node[1]]); count += 1; return;
      }
      for (var i = 0; i < node.length; i++) walk(node[i]);
    })(g.coordinates);
    return count;
  }
  function allCoords(geometry) {
    var out = [];
    eachCoord(geometry, function (c) { out.push(c); });
    return out;
  }

  /* ---------------- 投影與大地測量 ---------------- */

  // 等距圓柱（equirectangular）投影：以 center 為原點，單位公里。
  // x 向東、y 向北。適合台灣尺度的地方圖幅。
  function project(lon, lat, center) {
    var c = toCoord(center) || [TAIWAN_CENTER.lon, TAIWAN_CENTER.lat];
    var p;
    if (isNum(lon) && isNum(lat)) p = [lon, lat];
    else p = toCoord(lon);
    if (!p) return null;
    var x = EARTH_R_KM * (p[0] - c[0]) * DEG * Math.cos(c[1] * DEG);
    var y = EARTH_R_KM * (p[1] - c[1]) * DEG;
    return [x, y];
  }
  // project 的逆運算：unproject(xKm, yKm, center) 或 unproject([x,y], center)
  function unproject(x, y, center) {
    var pt, c;
    if (Array.isArray(x)) { pt = x; c = toCoord(y); }
    else { pt = [x, y]; c = toCoord(center); }
    if (!c) c = [TAIWAN_CENTER.lon, TAIWAN_CENTER.lat];
    var cosLat = Math.cos(c[1] * DEG);
    if (Math.abs(cosLat) < 1e-6) cosLat = cosLat < 0 ? -1e-6 : 1e-6;
    var lon = c[0] + pt[0] / (EARTH_R_KM * DEG * cosLat);
    var lat = c[1] + pt[1] / (EARTH_R_KM * DEG);
    return [normalizeLon(lon), clampLat(lat)];
  }
  // Web Mercator（公尺），供圖磚／顯示換算；緯度夾在 ±85.0511。
  function lonLatToMercator(lon, lat) {
    var p = isNum(lon) ? [lon, lat] : toCoord(lon);
    if (!p) return null;
    var la = clamp(p[1], -85.05112878, 85.05112878) * DEG;
    return [
      EARTH_R_KM * 1000 * p[0] * DEG,
      EARTH_R_KM * 1000 * Math.log(Math.tan(PI / 4 + la / 2))
    ];
  }
  function mercatorToLonLat(x, y) {
    var pt = Array.isArray(x) ? x : [x, y];
    var lon = pt[0] / (EARTH_R_KM * 1000) * RAD;
    var lat = (2 * Math.atan(Math.exp(pt[1] / (EARTH_R_KM * 1000))) -
      PI / 2) * RAD;
    return [normalizeLon(lon), lat];
  }
  // Haversine 大圓距離（公里）。
  function haversineKm(a, b) {
    var ca = toCoord(a), cb = toCoord(b);
    if (!ca || !cb) return NaN;
    var dLat = (cb[1] - ca[1]) * DEG;
    var dLon = (cb[0] - ca[0]) * DEG;
    var la1 = ca[1] * DEG, la2 = cb[1] * DEG;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(la1) * Math.cos(la2) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * EARTH_R_KM * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  // 球面餘弦定律版（長距離交叉驗證用）。
  function greatCircleKm(a, b) {
    var ca = toCoord(a), cb = toCoord(b);
    if (!ca || !cb) return NaN;
    var la1 = ca[1] * DEG, la2 = cb[1] * DEG;
    var dLon = (cb[0] - ca[0]) * DEG;
    var cosC = Math.sin(la1) * Math.sin(la2) +
      Math.cos(la1) * Math.cos(la2) * Math.cos(dLon);
    return EARTH_R_KM * Math.acos(clamp(cosC, -1, 1));
  }
  // 初始方位角（度，0=北、90=東，順時針）。
  function bearingDeg(a, b) {
    var ca = toCoord(a), cb = toCoord(b);
    if (!ca || !cb) return NaN;
    var la1 = ca[1] * DEG, la2 = cb[1] * DEG;
    var dLon = (cb[0] - ca[0]) * DEG;
    var y = Math.sin(dLon) * Math.cos(la2);
    var x = Math.cos(la1) * Math.sin(la2) -
      Math.sin(la1) * Math.cos(la2) * Math.cos(dLon);
    return (Math.atan2(y, x) * RAD + 360) % 360;
  }
  function finalBearingDeg(a, b) {
    return (bearingDeg(b, a) + 180) % 360;
  }
  function compassPoint(deg) {
    var names = ['北', '北北東', '東北', '東北東', '東', '東南東', '東南',
      '南南東', '南', '南南西', '西南', '西南西', '西', '西北西', '西北', '北北西'];
    var d = ((deg % 360) + 360) % 360;
    return names[Math.round(d / 22.5) % 16];
  }
  // 由起點、方位角、距離求終點：destinationPoint(pt, bearing, km)
  // 亦支援 destinationPoint(lon, lat, bearing, km)。
  function destinationPoint(pt, bearing, distKm) {
    var start, brg, dist;
    if (isNum(pt) && isNum(bearing) && isNum(distKm) &&
        arguments.length >= 4) {
      start = [pt, bearing]; brg = distKm; dist = arguments[3];
    } else {
      start = toCoord(pt); brg = bearing; dist = distKm;
    }
    if (!start || !isNum(brg) || !isNum(dist)) return null;
    var d = dist / EARTH_R_KM;
    var th = brg * DEG;
    var la1 = start[1] * DEG, lo1 = start[0] * DEG;
    var sinLa2 = Math.sin(la1) * Math.cos(d) +
      Math.cos(la1) * Math.sin(d) * Math.cos(th);
    var la2 = Math.asin(clamp(sinLa2, -1, 1));
    var lo2 = lo1 + Math.atan2(
      Math.sin(th) * Math.sin(d) * Math.cos(la1),
      Math.cos(d) - Math.sin(la1) * Math.sin(la2));
    return [normalizeLon(lo2 * RAD), la2 * RAD];
  }
  // 大圓中點。
  function midpoint(a, b) {
    var ca = toCoord(a), cb = toCoord(b);
    if (!ca || !cb) return null;
    var la1 = ca[1] * DEG, la2 = cb[1] * DEG;
    var dLon = (cb[0] - ca[0]) * DEG;
    var bx = Math.cos(la2) * Math.cos(dLon);
    var by = Math.cos(la2) * Math.sin(dLon);
    var la3 = Math.atan2(Math.sin(la1) + Math.sin(la2),
      Math.sqrt((Math.cos(la1) + bx) * (Math.cos(la1) + bx) + by * by));
    var lo3 = ca[0] * DEG + Math.atan2(by, Math.cos(la1) + bx);
    return [normalizeLon(lo3 * RAD), la3 * RAD];
  }
  // 沿大圓內插 t（0..1）。
  function interpolateGreatCircle(a, b, t) {
    var ca = toCoord(a), cb = toCoord(b);
    if (!ca || !cb) return null;
    var dist = haversineKm(ca, cb);
    if (dist < EPS) return ca.slice();
    return destinationPoint(ca, bearingDeg(ca, cb), dist * clamp01(t));
  }
  // 線性（經緯度）內插，小範圍夠用。
  function interpolateLinear(a, b, t) {
    var ca = toCoord(a), cb = toCoord(b);
    if (!ca || !cb) return null;
    return [lerp(ca[0], cb[0], t), lerp(ca[1], cb[1], t)];
  }
  // 點到大圓線段的最短距離（公里）與最近點（投影近似）。
  function distancePointToSegmentKm(pt, a, b) {
    var p = toCoord(pt), ca = toCoord(a), cb = toCoord(b);
    if (!p || !ca || !cb) return { distanceKm: NaN, nearest: null, t: 0 };
    var center = midpoint(ca, cb) || ca;
    var pp = project(p[0], p[1], center);
    var pa = project(ca[0], ca[1], center);
    var pb = project(cb[0], cb[1], center);
    var dx = pb[0] - pa[0], dy = pb[1] - pa[1];
    var len2 = dx * dx + dy * dy;
    var t = len2 < EPS ? 0 :
      clamp01(((pp[0] - pa[0]) * dx + (pp[1] - pa[1]) * dy) / len2);
    var nx = pa[0] + dx * t, ny = pa[1] + dy * t;
    var ddx = pp[0] - nx, ddy = pp[1] - ny;
    return {
      distanceKm: Math.sqrt(ddx * ddx + ddy * ddy),
      nearest: unproject(nx, ny, center),
      t: t
    };
  }
  function kmPerDegreeLat(lat) {
    var la = (lat || 0) * DEG;
    return 111.13292 - 0.55982 * Math.cos(2 * la) +
      0.00117 * Math.cos(4 * la);
  }
  function kmPerDegreeLon(lat) {
    var la = (lat || 0) * DEG;
    return 111.41288 * Math.cos(la) - 0.0935 * Math.cos(3 * la);
  }
  // 十進位度 -> 度分秒字串。
  function formatDMS(value, isLat) {
    if (!isNum(value)) return '—';
    var hemi = isLat ? (value >= 0 ? 'N' : 'S') : (value >= 0 ? 'E' : 'W');
    var abs = Math.abs(value);
    var d = Math.floor(abs);
    var mFloat = (abs - d) * 60;
    var m = Math.floor(mFloat);
    var s = (mFloat - m) * 60;
    return d + '°' + m + '′' + s.toFixed(1) + '″' + hemi;
  }
  function formatCoord(pt, digits) {
    var c = toCoord(pt);
    if (!c) return '—';
    var d = digits === undefined ? 5 : digits;
    return c[1].toFixed(d) + ', ' + c[0].toFixed(d);
  }
  function formatCoordZh(pt) {
    var c = toCoord(pt);
    if (!c) return '—';
    return (c[1] >= 0 ? '北緯 ' : '南緯 ') + Math.abs(c[1]).toFixed(4) +
      '°、' + (c[0] >= 0 ? '東經 ' : '西經 ') + Math.abs(c[0]).toFixed(4) + '°';
  }
  // 解析 "25.03, 121.56" / "121.56 25.03" 等輸入（緯,經優先判讀）。
  function parseCoord(text) {
    if (typeof text !== 'string') return toCoord(text);
    var nums = text.match(/-?\d+(?:\.\d+)?/g);
    if (!nums || nums.length < 2) return null;
    var a = parseFloat(nums[0]), b = parseFloat(nums[1]);
    // 若第一個數超出緯度範圍，視為經度在前。
    if (Math.abs(a) > 90 && Math.abs(b) <= 90) return [a, b];
    return [b, a];
  }

  /* ---------------- 邊界框 BBox ---------------- */
  // 統一形狀 {minLon, minLat, maxLon, maxLat}；輸入亦接受
  // [minLon,minLat,maxLon,maxLat] 與 {west,south,east,north}。

  function normalizeBBox(input) {
    if (!input) return null;
    if (Array.isArray(input) && input.length >= 4) {
      return {
        minLon: Math.min(input[0], input[2]),
        minLat: Math.min(input[1], input[3]),
        maxLon: Math.max(input[0], input[2]),
        maxLat: Math.max(input[1], input[3])
      };
    }
    var minLon = input.minLon !== undefined ? input.minLon : input.west;
    var minLat = input.minLat !== undefined ? input.minLat : input.south;
    var maxLon = input.maxLon !== undefined ? input.maxLon : input.east;
    var maxLat = input.maxLat !== undefined ? input.maxLat : input.north;
    if (![minLon, minLat, maxLon, maxLat].every(isNum)) return null;
    return {
      minLon: Math.min(minLon, maxLon), minLat: Math.min(minLat, maxLat),
      maxLon: Math.max(minLon, maxLon), maxLat: Math.max(minLat, maxLat)
    };
  }
  function bboxFromCoords(coords) {
    if (!coords || !coords.length) return null;
    var minLon = Infinity, minLat = Infinity;
    var maxLon = -Infinity, maxLat = -Infinity, seen = false;
    for (var i = 0; i < coords.length; i++) {
      var c = toCoord(coords[i]);
      if (!c) continue;
      seen = true;
      if (c[0] < minLon) minLon = c[0];
      if (c[0] > maxLon) maxLon = c[0];
      if (c[1] < minLat) minLat = c[1];
      if (c[1] > maxLat) maxLat = c[1];
    }
    return seen ? { minLon: minLon, minLat: minLat,
      maxLon: maxLon, maxLat: maxLat } : null;
  }
  function bboxUnion(a, b) {
    var ba = normalizeBBox(a), bb = normalizeBBox(b);
    if (!ba) return bb;
    if (!bb) return ba;
    return {
      minLon: Math.min(ba.minLon, bb.minLon),
      minLat: Math.min(ba.minLat, bb.minLat),
      maxLon: Math.max(ba.maxLon, bb.maxLon),
      maxLat: Math.max(ba.maxLat, bb.maxLat)
    };
  }
  function bboxIntersect(a, b) {
    var ba = normalizeBBox(a), bb = normalizeBBox(b);
    if (!ba || !bb) return null;
    var out = {
      minLon: Math.max(ba.minLon, bb.minLon),
      minLat: Math.max(ba.minLat, bb.minLat),
      maxLon: Math.min(ba.maxLon, bb.maxLon),
      maxLat: Math.min(ba.maxLat, bb.maxLat)
    };
    return (out.minLon <= out.maxLon && out.minLat <= out.maxLat) ? out : null;
  }
  function bboxContainsPoint(bbox, pt) {
    var bb = normalizeBBox(bbox), c = toCoord(pt);
    if (!bb || !c) return false;
    return c[0] >= bb.minLon && c[0] <= bb.maxLon &&
      c[1] >= bb.minLat && c[1] <= bb.maxLat;
  }
  function bboxIntersects(a, b) { return !!bboxIntersect(a, b); }
  function bboxCenter(bbox) {
    var bb = normalizeBBox(bbox);
    if (!bb) return null;
    return [(bb.minLon + bb.maxLon) / 2, (bb.minLat + bb.maxLat) / 2];
  }
  function bboxWidthKm(bbox) {
    var bb = normalizeBBox(bbox);
    if (!bb) return NaN;
    var midLat = (bb.minLat + bb.maxLat) / 2;
    return haversineKm([bb.minLon, midLat], [bb.maxLon, midLat]);
  }
  function bboxHeightKm(bbox) {
    var bb = normalizeBBox(bbox);
    if (!bb) return NaN;
    var midLon = (bb.minLon + bb.maxLon) / 2;
    return haversineKm([midLon, bb.minLat], [midLon, bb.maxLat]);
  }
  function bboxAreaKm2(bbox) {
    var w = bboxWidthKm(bbox), h = bboxHeightKm(bbox);
    return isNum(w) && isNum(h) ? w * h : NaN;
  }
  function bboxExpandKm(bbox, km) {
    var bb = normalizeBBox(bbox);
    if (!bb || !isNum(km)) return null;
    var midLat = (bb.minLat + bb.maxLat) / 2;
    var dLat = km / kmPerDegreeLat(midLat);
    var dLon = km / Math.max(1e-6, kmPerDegreeLon(midLat));
    return {
      minLon: bb.minLon - dLon, minLat: clampLat(bb.minLat - dLat),
      maxLon: bb.maxLon + dLon, maxLat: clampLat(bb.maxLat + dLat)
    };
  }
  function bboxExpandRatio(bbox, ratio) {
    var bb = normalizeBBox(bbox);
    if (!bb) return null;
    var dx = (bb.maxLon - bb.minLon) * ratio;
    var dy = (bb.maxLat - bb.minLat) * ratio;
    return { minLon: bb.minLon - dx, minLat: bb.minLat - dy,
      maxLon: bb.maxLon + dx, maxLat: bb.maxLat + dy };
  }
  function bboxToPolygon(bbox) {
    var bb = normalizeBBox(bbox);
    if (!bb) return null;
    return { type: 'Polygon', coordinates: [[
      [bb.minLon, bb.minLat], [bb.maxLon, bb.minLat],
      [bb.maxLon, bb.maxLat], [bb.minLon, bb.maxLat],
      [bb.minLon, bb.minLat]
    ]] };
  }
  function bboxToArray(bbox) {
    var bb = normalizeBBox(bbox);
    return bb ? [bb.minLon, bb.minLat, bb.maxLon, bb.maxLat] : null;
  }
  // 依 bbox 與畫布尺寸估算合適 zoom（Web Mercator 256px 圖磚）。
  function zoomForBBox(bbox, widthPx, heightPx) {
    var bb = normalizeBBox(bbox);
    if (!bb) return 8;
    var w = widthPx || 800, h = heightPx || 600;
    var lonSpan = Math.max(1e-9, bb.maxLon - bb.minLon);
    var latSpan = Math.max(1e-9, bb.maxLat - bb.minLat);
    var zoomLon = Math.log2(360 * w / (256 * lonSpan));
    var zoomLat = Math.log2(180 * h / (256 * latSpan));
    return clamp(Math.floor(Math.min(zoomLon, zoomLat)), 1, 19);
  }
  function metersPerPixel(lat, zoom) {
    return 156543.03392 * Math.cos((lat || 0) * DEG) / Math.pow(2, zoom);
  }

  /* ---------------- 平面幾何基礎（投影公里座標） ---------------- */

  function cross2(ax, ay, bx, by) { return ax * by - ay * bx; }
  // 點 c 相對線段 a->b 的方向：>0 左側、<0 右側、0 共線。
  function orient2(a, b, c) {
    return cross2(b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1]);
  }
  function pointOnSegment2(p, a, b, tol) {
    var t = tol === undefined ? 1e-9 : tol;
    if (Math.abs(orient2(a, b, p)) > t) return false;
    return p[0] >= Math.min(a[0], b[0]) - t &&
      p[0] <= Math.max(a[0], b[0]) + t &&
      p[1] >= Math.min(a[1], b[1]) - t &&
      p[1] <= Math.max(a[1], b[1]) + t;
  }
  // 兩線段是否相交（含端點接觸）；回傳交點或 null（平面座標）。
  function segmentIntersection2(p1, p2, p3, p4) {
    var d1x = p2[0] - p1[0], d1y = p2[1] - p1[1];
    var d2x = p4[0] - p3[0], d2y = p4[1] - p3[1];
    var denom = cross2(d1x, d1y, d2x, d2y);
    if (Math.abs(denom) < EPS) {
      if (pointOnSegment2(p3, p1, p2)) return p3.slice();
      if (pointOnSegment2(p4, p1, p2)) return p4.slice();
      if (pointOnSegment2(p1, p3, p4)) return p1.slice();
      return null;
    }
    var t = cross2(p3[0] - p1[0], p3[1] - p1[1], d2x, d2y) / denom;
    var u = cross2(p3[0] - p1[0], p3[1] - p1[1], d1x, d1y) / denom;
    if (t >= -EPS && t <= 1 + EPS && u >= -EPS && u <= 1 + EPS) {
      var tc = clamp01(t);
      return [p1[0] + d1x * tc, p1[1] + d1y * tc];
    }
    return null;
  }
  function segmentsIntersect(a, b, c, d) {
    var ca = toCoord(a), cb = toCoord(b), cc = toCoord(c), cd = toCoord(d);
    if (!ca || !cb || !cc || !cd) return false;
    return !!segmentIntersection2(ca, cb, cc, cd);
  }
  function segmentIntersection(a, b, c, d) {
    var ca = toCoord(a), cb = toCoord(b), cc = toCoord(c), cd = toCoord(d);
    if (!ca || !cb || !cc || !cd) return null;
    return segmentIntersection2(ca, cb, cc, cd);
  }
  // 環是否閉合（首尾相同）。
  function ringIsClosed(ring) {
    return !!ring && ring.length >= 2 &&
      coordsEqual(ring[0], ring[ring.length - 1], 1e-12);
  }
  function closeRing(ring) {
    var pts = toLineCoords(ring) || [];
    if (pts.length && !ringIsClosed(pts)) pts.push(pts[0].slice());
    return pts;
  }
  function openRing(ring) {
    var pts = toLineCoords(ring) || [];
    if (pts.length >= 2 && ringIsClosed(pts)) pts = pts.slice(0, -1);
    return pts;
  }
  // 有號面積（經緯度平面，平方度）：>0 逆時針（GeoJSON 外環慣例）。
  function ringSignedAreaDeg(ring) {
    var pts = openRing(ring);
    var sum = 0;
    for (var i = 0; i < pts.length; i++) {
      var a = pts[i], b = pts[(i + 1) % pts.length];
      sum += a[0] * b[1] - b[0] * a[1];
    }
    return sum / 2;
  }
  function ringIsCCW(ring) { return ringSignedAreaDeg(ring) > 0; }
  // 強制環方向：外環 CCW、內環（洞）CW。
  function orientRing(ring, wantCCW) {
    var pts = closeRing(ring);
    var isCCW = ringSignedAreaDeg(pts) > 0;
    if (isCCW !== !!wantCCW) pts.reverse();
    return pts;
  }
  function normalizePolygonRings(rings) {
    if (!rings) return null;
    return rings.map(function (ring, i) {
      return orientRing(ring, i === 0);
    });
  }
  // 投影後鞋帶公式面積（km²），有號。
  function ringAreaKm2(ring, center) {
    var pts = openRing(ring);
    if (pts.length < 3) return 0;
    var c = toCoord(center) || bboxCenter(bboxFromCoords(pts)) || pts[0];
    var sum = 0;
    for (var i = 0; i < pts.length; i++) {
      var a = project(pts[i][0], pts[i][1], c);
      var b = project(pts[(i + 1) % pts.length][0],
        pts[(i + 1) % pts.length][1], c);
      sum += a[0] * b[1] - b[0] * a[1];
    }
    return sum / 2;
  }
  // 多邊形面積（km²）：外環減洞。接受幾何／Feature／rings／ring。
  function polygonAreaKm2(input) {
    var rings = toPolygonRings(input);
    if (!rings || !rings.length) return 0;
    var area = Math.abs(ringAreaKm2(rings[0]));
    for (var i = 1; i < rings.length; i++) {
      area -= Math.abs(ringAreaKm2(rings[i]));
    }
    return Math.max(0, area);
  }
  // 球面面積近似（Chamberlain–Duquette），大範圍較準。
  function polygonAreaSphericalKm2(input) {
    var rings = toPolygonRings(input);
    if (!rings || !rings.length) return 0;
    function ringArea(ring) {
      var pts = openRing(ring);
      var total = 0;
      for (var i = 0; i < pts.length; i++) {
        var a = pts[i], b = pts[(i + 1) % pts.length];
        total += (b[0] - a[0]) * DEG *
          (2 + Math.sin(a[1] * DEG) + Math.sin(b[1] * DEG));
      }
      return Math.abs(total * EARTH_R_KM * EARTH_R_KM / 2);
    }
    var area = ringArea(rings[0]);
    for (var i = 1; i < rings.length; i++) area -= ringArea(rings[i]);
    return Math.max(0, area);
  }
  // 線長度（km）：接受座標陣列／LineString／Feature。
  function lineLengthKm(input) {
    var pts = toLineCoords(input);
    if (!pts || pts.length < 2) return 0;
    var total = 0;
    for (var i = 1; i < pts.length; i++) {
      total += haversineKm(pts[i - 1], pts[i]);
    }
    return total;
  }
  function ringPerimeterKm(ring) {
    var pts = closeRing(ring);
    return lineLengthKm(pts);
  }
  function polygonPerimeterKm(input) {
    var rings = toPolygonRings(input);
    if (!rings || !rings.length) return 0;
    return ringPerimeterKm(rings[0]);
  }
  // 幾何總長度：線取線長、多邊形取外環周長、點為 0。
  function geometryLengthKm(geometry) {
    var g = geometryOf(geometry);
    if (!g) return 0;
    if (g.type === 'LineString') return lineLengthKm(g.coordinates);
    if (g.type === 'MultiLineString') {
      return g.coordinates.reduce(function (s, line) {
        return s + lineLengthKm(line);
      }, 0);
    }
    if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
      return polygonPerimeterKm(g);
    }
    return 0;
  }
  function geometryAreaKm2(geometry) {
    var g = geometryOf(geometry);
    if (!g) return 0;
    if (g.type === 'Polygon') return polygonAreaKm2(g);
    if (g.type === 'MultiPolygon') {
      return g.coordinates.reduce(function (s, poly) {
        return s + polygonAreaKm2(poly);
      }, 0);
    }
    return 0;
  }
  // 沿線累計距離表（km），供里程定位。
  function cumulativeDistances(line) {
    var pts = toLineCoords(line) || [];
    var out = [0];
    for (var i = 1; i < pts.length; i++) {
      out.push(out[i - 1] + haversineKm(pts[i - 1], pts[i]));
    }
    return out;
  }
  // 線上距起點 distKm 處的點。
  function pointAlongLine(line, distKm) {
    var pts = toLineCoords(line);
    if (!pts || !pts.length) return null;
    if (distKm <= 0) return pts[0].slice();
    var acc = 0;
    for (var i = 1; i < pts.length; i++) {
      var seg = haversineKm(pts[i - 1], pts[i]);
      if (acc + seg >= distKm) {
        var t = seg < EPS ? 0 : (distKm - acc) / seg;
        return interpolateLinear(pts[i - 1], pts[i], t);
      }
      acc += seg;
    }
    return pts[pts.length - 1].slice();
  }
  function pointAtFraction(line, fraction) {
    return pointAlongLine(line, lineLengthKm(line) * clamp01(fraction));
  }
  // 線段方位角序列。
  function lineBearings(line) {
    var pts = toLineCoords(line) || [];
    var out = [];
    for (var i = 1; i < pts.length; i++) {
      out.push(bearingDeg(pts[i - 1], pts[i]));
    }
    return out;
  }
  // 轉彎角（度，左轉為正）序列，評估路線曲折度。
  function lineTurnAngles(line) {
    var bearings = lineBearings(line);
    var out = [];
    for (var i = 1; i < bearings.length; i++) {
      var d = bearings[i] - bearings[i - 1];
      while (d > 180) d -= 360;
      while (d < -180) d += 360;
      out.push(d);
    }
    return out;
  }
  function sinuosity(line) {
    var pts = toLineCoords(line);
    if (!pts || pts.length < 2) return 1;
    var straight = haversineKm(pts[0], pts[pts.length - 1]);
    if (straight < EPS) return 1;
    return lineLengthKm(pts) / straight;
  }

  /* ---------------- 點在多邊形內 / 質心 ---------------- */

  // 射線法（ray casting），經緯度平面近似；邊界上視為內部。
  function pointInRing(pt, ring) {
    var p = toCoord(pt);
    var pts = openRing(ring);
    if (!p || pts.length < 3) return false;
    var inside = false;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var xi = pts[i][0], yi = pts[i][1];
      var xj = pts[j][0], yj = pts[j][1];
      if (pointOnSegment2(p, pts[j], pts[i], 1e-12)) return true;
      var crosses = (yi > p[1]) !== (yj > p[1]);
      if (crosses) {
        var xInt = xi + (p[1] - yi) / (yj - yi) * (xj - xi);
        if (p[0] < xInt) inside = !inside;
      }
    }
    return inside;
  }
  // pointInPolygon(pt, ring)：ring 可為單環、rings 陣列或 Polygon 幾何。
  // 有洞時：須在外環內且不在任一洞內。
  function pointInPolygon(pt, ringOrPolygon) {
    var rings = toPolygonRings(ringOrPolygon);
    if (!rings || !rings.length) return false;
    if (!pointInRing(pt, rings[0])) return false;
    for (var i = 1; i < rings.length; i++) {
      if (pointInRing(pt, rings[i])) return false;
    }
    return true;
  }
  // 點是否落在 Feature 內／上：多邊形用內含、線用容差距離、點用距離。
  function pointInFeature(pt, feature, toleranceKm) {
    var p = toCoord(pt);
    var g = geometryOf(feature);
    if (!p || !g) return false;
    var tol = toleranceKm === undefined ? 0.05 : toleranceKm;
    if (g.type === 'Point') return haversineKm(p, g.coordinates) <= tol;
    if (g.type === 'MultiPoint') {
      return g.coordinates.some(function (c) {
        return haversineKm(p, c) <= tol;
      });
    }
    if (g.type === 'LineString') {
      return distancePointToLineKm(p, g.coordinates).distanceKm <= tol;
    }
    if (g.type === 'MultiLineString') {
      return g.coordinates.some(function (line) {
        return distancePointToLineKm(p, line).distanceKm <= tol;
      });
    }
    if (g.type === 'Polygon') return pointInPolygon(p, g);
    if (g.type === 'MultiPolygon') {
      return g.coordinates.some(function (poly) {
        return pointInPolygon(p, poly);
      });
    }
    return false;
  }
  function distancePointToLineKm(pt, line) {
    var pts = toLineCoords(line);
    var p = toCoord(pt);
    if (!p || !pts || !pts.length) {
      return { distanceKm: Infinity, nearest: null, segmentIndex: -1, t: 0 };
    }
    if (pts.length === 1) {
      return { distanceKm: haversineKm(p, pts[0]),
        nearest: pts[0].slice(), segmentIndex: 0, t: 0 };
    }
    var best = { distanceKm: Infinity, nearest: null, segmentIndex: -1, t: 0 };
    for (var i = 1; i < pts.length; i++) {
      var r = distancePointToSegmentKm(p, pts[i - 1], pts[i]);
      if (r.distanceKm < best.distanceKm) {
        best = { distanceKm: r.distanceKm, nearest: r.nearest,
          segmentIndex: i - 1, t: r.t };
      }
    }
    return best;
  }
  // 點到多邊形距離：內部為 0，否則到外環最短距離。
  function distancePointToPolygonKm(pt, polygon) {
    var rings = toPolygonRings(polygon);
    if (!rings || !rings.length) return Infinity;
    if (pointInPolygon(pt, rings)) return 0;
    return distancePointToLineKm(pt, closeRing(rings[0])).distanceKm;
  }
  function distancePointToFeatureKm(pt, feature) {
    var p = toCoord(pt);
    var g = geometryOf(feature);
    if (!p || !g) return Infinity;
    if (g.type === 'Point') return haversineKm(p, g.coordinates);
    if (g.type === 'MultiPoint') {
      return Math.min.apply(null, g.coordinates.map(function (c) {
        return haversineKm(p, c);
      }));
    }
    if (g.type === 'LineString') {
      return distancePointToLineKm(p, g.coordinates).distanceKm;
    }
    if (g.type === 'MultiLineString') {
      return Math.min.apply(null, g.coordinates.map(function (line) {
        return distancePointToLineKm(p, line).distanceKm;
      }));
    }
    if (g.type === 'Polygon') return distancePointToPolygonKm(p, g);
    if (g.type === 'MultiPolygon') {
      return Math.min.apply(null, g.coordinates.map(function (poly) {
        return distancePointToPolygonKm(p, poly);
      }));
    }
    return Infinity;
  }
  // 質心：多邊形用投影鞋帶質心、線用長度加權、點回傳自身。
  function centroid(input) {
    var g = geometryOf(input);
    if (g) {
      if (g.type === 'Point') return g.coordinates.slice();
      if (g.type === 'LineString') return lineCentroid(g.coordinates);
      if (g.type === 'Polygon') return polygonCentroid(g.coordinates);
      if (g.type === 'MultiPoint') return meanCenter(g.coordinates);
      if (g.type === 'MultiLineString') {
        var all = [];
        g.coordinates.forEach(function (l) { all = all.concat(l); });
        return meanCenter(all);
      }
      if (g.type === 'MultiPolygon' && g.coordinates.length) {
        return polygonCentroid(g.coordinates[0]);
      }
      return null;
    }
    var rings = toPolygonRings(input);
    if (rings && rings.length && rings[0].length >= 3 &&
        Array.isArray(input) && Array.isArray(input[0]) &&
        Array.isArray(input[0][0])) {
      return polygonCentroid(rings);
    }
    var line = toLineCoords(input);
    if (line && line.length >= 3 && ringIsClosed(line)) {
      return polygonCentroid([line]);
    }
    if (line) return lineCentroid(line);
    return toCoord(input);
  }
  function meanCenter(coords) {
    var pts = toLineCoords(coords);
    if (!pts || !pts.length) return null;
    var sx = 0, sy = 0;
    pts.forEach(function (p) { sx += p[0]; sy += p[1]; });
    return [sx / pts.length, sy / pts.length];
  }
  function lineCentroid(line) {
    var pts = toLineCoords(line);
    if (!pts || !pts.length) return null;
    if (pts.length === 1) return pts[0].slice();
    var total = 0, sx = 0, sy = 0;
    for (var i = 1; i < pts.length; i++) {
      var seg = haversineKm(pts[i - 1], pts[i]);
      var mid = midpoint(pts[i - 1], pts[i]);
      sx += mid[0] * seg; sy += mid[1] * seg; total += seg;
    }
    if (total < EPS) return meanCenter(pts);
    return [sx / total, sy / total];
  }
  function polygonCentroid(ringsInput) {
    var rings = toPolygonRings(ringsInput);
    if (!rings || !rings.length) return null;
    var ring = openRing(rings[0]);
    if (ring.length < 3) return meanCenter(ring);
    var center = bboxCenter(bboxFromCoords(ring)) || ring[0];
    var pts = ring.map(function (p) { return project(p[0], p[1], center); });
    var crossSum = 0, cx = 0, cy = 0;
    for (var i = 0; i < pts.length; i++) {
      var a = pts[i], b = pts[(i + 1) % pts.length];
      var cr = a[0] * b[1] - b[0] * a[1];
      crossSum += cr;
      cx += (a[0] + b[0]) * cr;
      cy += (a[1] + b[1]) * cr;
    }
    if (Math.abs(crossSum) < EPS) return meanCenter(ring);
    var factor = 1 / (3 * crossSum);
    return unproject(cx * factor, cy * factor, center);
  }
  // 保證落在多邊形內的代表點（質心若在外，退回最近頂點／邊中點搜尋）。
  function poleOfInaccessibilityLite(polygon) {
    var rings = toPolygonRings(polygon);
    if (!rings || !rings.length) return null;
    var c = polygonCentroid(rings);
    if (c && pointInPolygon(c, rings)) return c;
    var bb = bboxFromCoords(rings[0]);
    var best = null, bestDist = -1;
    for (var ix = 0; ix <= 10; ix++) {
      for (var iy = 0; iy <= 10; iy++) {
        var p = [lerp(bb.minLon, bb.maxLon, ix / 10),
          lerp(bb.minLat, bb.maxLat, iy / 10)];
        if (!pointInPolygon(p, rings)) continue;
        var d = distancePointToLineKm(p, closeRing(rings[0])).distanceKm;
        if (d > bestDist) { bestDist = d; best = p; }
      }
    }
    return best || c;
  }
  // 加權平均中心（權重可為函式或數字陣列）。
  function weightedCenter(points, weights) {
    var pts = toLineCoords(points);
    if (!pts || !pts.length) return null;
    var sx = 0, sy = 0, sw = 0;
    pts.forEach(function (p, i) {
      var w = typeof weights === 'function' ? weights(p, i) :
        (Array.isArray(weights) ? weights[i] : 1);
      if (!isNum(w) || w < 0) w = 0;
      sx += p[0] * w; sy += p[1] * w; sw += w;
    });
    if (sw < EPS) return meanCenter(pts);
    return [sx / sw, sy / sw];
  }
  // 標準距離（km）：點群離散程度。
  function standardDistanceKm(points, center) {
    var pts = toLineCoords(points);
    if (!pts || !pts.length) return NaN;
    var c = toCoord(center) || meanCenter(pts);
    var sum = 0;
    pts.forEach(function (p) {
      var d = haversineKm(p, c);
      sum += d * d;
    });
    return Math.sqrt(sum / pts.length);
  }

  /* ---------------- 緩衝區 Buffer ---------------- */

  // 點緩衝：以 destinationPoint 逐方位取點，面積趨近 πr²。
  function bufferPoint(pt, radiusKm, steps) {
    var c = toCoord(pt);
    if (!c || !isNum(radiusKm) || radiusKm <= 0) return null;
    var n = Math.max(8, Math.floor(steps || 64));
    var ring = [];
    for (var i = 0; i < n; i++) {
      ring.push(destinationPoint(c, i * 360 / n, radiusKm));
    }
    ring.push(ring[0].slice());
    return { type: 'Polygon', coordinates: [ring] };
  }
  // 在投影平面計算線的偏移帶（左右各 radius），含圓形端帽。
  function offsetStripProjected(ptsKm, radiusKm, capSteps) {
    var left = [], right = [];
    var n = ptsKm.length;
    function normalAt(i) {
      var a = ptsKm[Math.max(0, i - 1)];
      var b = ptsKm[Math.min(n - 1, i + 1)];
      var dx = b[0] - a[0], dy = b[1] - a[1];
      var len = Math.sqrt(dx * dx + dy * dy) || 1;
      return [-dy / len, dx / len]; // 左法向量
    }
    for (var i = 0; i < n; i++) {
      var nv = normalAt(i);
      left.push([ptsKm[i][0] + nv[0] * radiusKm,
        ptsKm[i][1] + nv[1] * radiusKm]);
      right.push([ptsKm[i][0] - nv[0] * radiusKm,
        ptsKm[i][1] - nv[1] * radiusKm]);
    }
    var ring = left.slice();
    // 終點圓帽：由左側繞過端點到右側。
    var endDir = [ptsKm[n - 1][0] - ptsKm[n - 2][0],
      ptsKm[n - 1][1] - ptsKm[n - 2][1]];
    var endLen = Math.sqrt(endDir[0] * endDir[0] +
      endDir[1] * endDir[1]) || 1;
    endDir = [endDir[0] / endLen, endDir[1] / endLen];
    var steps = capSteps || 10;
    var startAngle = Math.atan2(left[n - 1][1] - ptsKm[n - 1][1],
      left[n - 1][0] - ptsKm[n - 1][0]);
    for (var s = 1; s < steps; s++) {
      var ang = startAngle - PI * s / steps;
      ring.push([ptsKm[n - 1][0] + Math.cos(ang) * radiusKm,
        ptsKm[n - 1][1] + Math.sin(ang) * radiusKm]);
    }
    for (var j = n - 1; j >= 0; j--) ring.push(right[j]);
    var startAngle2 = Math.atan2(right[0][1] - ptsKm[0][1],
      right[0][0] - ptsKm[0][0]);
    for (var s2 = 1; s2 < steps; s2++) {
      var ang2 = startAngle2 - PI * s2 / steps;
      ring.push([ptsKm[0][0] + Math.cos(ang2) * radiusKm,
        ptsKm[0][1] + Math.sin(ang2) * radiusKm]);
    }
    ring.push(ring[0].slice());
    return ring;
  }
  // 線緩衝（示意近似）：偏移帶 + 圓形端帽；尖銳轉彎可能自交。
  function bufferLine(line, radiusKm, capSteps) {
    var pts = toLineCoords(line);
    if (!pts || pts.length < 2 || !isNum(radiusKm) || radiusKm <= 0) {
      return null;
    }
    var center = bboxCenter(bboxFromCoords(pts)) || pts[0];
    var ptsKm = pts.map(function (p) {
      return project(p[0], p[1], center);
    });
    var ringKm = offsetStripProjected(ptsKm, radiusKm, capSteps);
    var ring = ringKm.map(function (p) {
      return unproject(p[0], p[1], center);
    });
    return { type: 'Polygon', coordinates: [ring] };
  }
  // 多邊形緩衝（示意近似）：逐邊向外偏移、頂點以斜接（miter，
  // 上限夾制）連接；凹多邊形或大半徑可能自交，僅供示意。
  // radiusKm 為負時向內收縮。
  function bufferPolygon(polygon, radiusKm) {
    var rings = toPolygonRings(polygon);
    if (!rings || !rings.length || !isNum(radiusKm) || radiusKm === 0) {
      return null;
    }
    var ring = openRing(orientRing(rings[0], true)); // CCW
    if (ring.length < 3) return null;
    var center = bboxCenter(bboxFromCoords(ring)) || ring[0];
    var pts = ring.map(function (p) { return project(p[0], p[1], center); });
    var n = pts.length;
    var out = [];
    for (var i = 0; i < n; i++) {
      var prev = pts[(i - 1 + n) % n];
      var cur = pts[i];
      var next = pts[(i + 1) % n];
      // CCW 多邊形的外法向量為邊方向右側 (dy, -dx)。
      function edgeNormal(a, b) {
        var dx = b[0] - a[0], dy = b[1] - a[1];
        var len = Math.sqrt(dx * dx + dy * dy) || 1;
        return [dy / len, -dx / len];
      }
      var n1 = edgeNormal(prev, cur);
      var n2 = edgeNormal(cur, next);
      var mx = n1[0] + n2[0], my = n1[1] + n2[1];
      var mLen = Math.sqrt(mx * mx + my * my);
      if (mLen < EPS) { mx = n2[0]; my = n2[1]; mLen = 1; }
      mx /= mLen; my /= mLen;
      var cosHalf = mx * n2[0] + my * n2[1];
      var scale = radiusKm / Math.max(0.35, cosHalf);
      scale = clamp(scale, -Math.abs(radiusKm) * 3,
        Math.abs(radiusKm) * 3);
      out.push(unproject(cur[0] + mx * scale, cur[1] + my * scale, center));
    }
    out.push(out[0].slice());
    return { type: 'Polygon', coordinates: [out] };
  }
  // 依幾何型別分派緩衝。
  function bufferGeometry(geometry, radiusKm, steps) {
    var g = geometryOf(geometry);
    if (!g) return null;
    if (g.type === 'Point') return bufferPoint(g.coordinates, radiusKm, steps);
    if (g.type === 'LineString') return bufferLine(g.coordinates, radiusKm);
    if (g.type === 'Polygon') return bufferPolygon(g, radiusKm);
    if (g.type === 'MultiPoint' && g.coordinates.length) {
      return bufferPoint(g.coordinates[0], radiusKm, steps);
    }
    return null;
  }
  // 環形（donut）緩衝帶：外圈半徑 rOuter、內圈 rInner（洞）。
  function bufferRing(pt, rInnerKm, rOuterKm, steps) {
    var outer = bufferPoint(pt, rOuterKm, steps);
    var inner = bufferPoint(pt, rInnerKm, steps);
    if (!outer || !inner) return null;
    return { type: 'Polygon',
      coordinates: [outer.coordinates[0],
        orientRing(inner.coordinates[0], false)] };
  }

  /* ---------------- 裁切與交集 ---------------- */

  // Sutherland–Hodgman：以 clipRing 裁 subjectRing（平面經緯度）。
  // clip 多邊形須為凸（或近凸）結果才正確；凹 clip 僅供示意。
  function clipRingSutherland(subjectRing, clipRing) {
    var subject = openRing(subjectRing);
    var clip = openRing(clipRing);
    if (subject.length < 3 || clip.length < 3) return [];
    var clipCCW = ringSignedAreaDeg(clip) > 0;
    function inside(p, a, b) {
      var cr = orient2(a, b, p);
      return clipCCW ? cr >= -EPS : cr <= EPS;
    }
    function edgeIntersection(p1, p2, a, b) {
      var d1 = orient2(a, b, p1);
      var d2 = orient2(a, b, p2);
      var denom = d1 - d2;
      if (Math.abs(denom) < EPS) return p2.slice();
      var t = d1 / denom;
      return [p1[0] + (p2[0] - p1[0]) * t,
        p1[1] + (p2[1] - p1[1]) * t];
    }
    var output = subject.slice();
    for (var e = 0; e < clip.length; e++) {
      var a = clip[e];
      var b = clip[(e + 1) % clip.length];
      var input = output;
      output = [];
      if (!input.length) break;
      for (var i = 0; i < input.length; i++) {
        var cur = input[i];
        var prev = input[(i - 1 + input.length) % input.length];
        var curIn = inside(cur, a, b);
        var prevIn = inside(prev, a, b);
        if (curIn) {
          if (!prevIn) output.push(edgeIntersection(prev, cur, a, b));
          output.push(cur.slice());
        } else if (prevIn) {
          output.push(edgeIntersection(prev, cur, a, b));
        }
      }
    }
    return output;
  }
  // 兩多邊形交集 -> Polygon 幾何或 null（Sutherland–Hodgman，
  // b 為裁切多邊形，b 凸時正確；文件已註明限制）。
  function intersectPolygons(a, b) {
    var ringsA = toPolygonRings(a);
    var ringsB = toPolygonRings(b);
    if (!ringsA || !ringsB) return null;
    var clipped = clipRingSutherland(ringsA[0], ringsB[0]);
    if (clipped.length < 3) return null;
    var ring = closeRing(clipped);
    if (Math.abs(ringAreaKm2(ring)) < 1e-9) return null;
    return { type: 'Polygon', coordinates: [ring] };
  }
  function intersectionAreaKm2(a, b) {
    var inter = intersectPolygons(a, b);
    return inter ? polygonAreaKm2(inter) : 0;
  }
  // 多邊形是否相交：頂點內含或邊相交（一般情形皆可）。
  function polygonIntersects(a, b) {
    var ringsA = toPolygonRings(a);
    var ringsB = toPolygonRings(b);
    if (!ringsA || !ringsB) return false;
    var bbA = bboxFromCoords(ringsA[0]);
    var bbB = bboxFromCoords(ringsB[0]);
    if (!bboxIntersects(bbA, bbB)) return false;
    var ringA = openRing(ringsA[0]);
    var ringB = openRing(ringsB[0]);
    var i, j;
    for (i = 0; i < ringA.length; i++) {
      if (pointInPolygon(ringA[i], ringsB)) return true;
    }
    for (i = 0; i < ringB.length; i++) {
      if (pointInPolygon(ringB[i], ringsA)) return true;
    }
    for (i = 0; i < ringA.length; i++) {
      var a1 = ringA[i], a2 = ringA[(i + 1) % ringA.length];
      for (j = 0; j < ringB.length; j++) {
        var b1 = ringB[j], b2 = ringB[(j + 1) % ringB.length];
        if (segmentIntersection2(a1, a2, b1, b2)) return true;
      }
    }
    return false;
  }
  // a 是否完全包含 b（頂點皆在內且邊不穿越）。
  function polygonContains(a, b) {
    var ringsA = toPolygonRings(a);
    var ringsB = toPolygonRings(b);
    if (!ringsA || !ringsB) return false;
    var ringB = openRing(ringsB[0]);
    return ringB.every(function (p) { return pointInPolygon(p, ringsA); });
  }
  // 線是否與多邊形相交（端點在內或任一邊相交）。
  function lineIntersectsPolygon(line, polygon) {
    var pts = toLineCoords(line);
    var rings = toPolygonRings(polygon);
    if (!pts || !rings) return false;
    for (var i = 0; i < pts.length; i++) {
      if (pointInPolygon(pts[i], rings)) return true;
    }
    var ring = openRing(rings[0]);
    for (var s = 1; s < pts.length; s++) {
      for (var e = 0; e < ring.length; e++) {
        if (segmentIntersection2(pts[s - 1], pts[s],
            ring[e], ring[(e + 1) % ring.length])) return true;
      }
    }
    return false;
  }
  function linesIntersect(lineA, lineB) {
    var a = toLineCoords(lineA), b = toLineCoords(lineB);
    if (!a || !b) return false;
    for (var i = 1; i < a.length; i++) {
      for (var j = 1; j < b.length; j++) {
        if (segmentIntersection2(a[i - 1], a[i], b[j - 1], b[j])) {
          return true;
        }
      }
    }
    return false;
  }
  function lineIntersectionPoints(lineA, lineB) {
    var a = toLineCoords(lineA), b = toLineCoords(lineB);
    var out = [];
    if (!a || !b) return out;
    for (var i = 1; i < a.length; i++) {
      for (var j = 1; j < b.length; j++) {
        var p = segmentIntersection2(a[i - 1], a[i], b[j - 1], b[j]);
        if (p) out.push(p);
      }
    }
    return out;
  }
  // 通用幾何相交判斷（點／線／面任意組合）。
  function geometryIntersects(ga, gb) {
    var a = geometryOf(ga), b = geometryOf(gb);
    if (!a || !b) return false;
    if (!bboxIntersects(featureBBox(a), featureBBox(b))) return false;
    var aPoly = a.type === 'Polygon' || a.type === 'MultiPolygon';
    var bPoly = b.type === 'Polygon' || b.type === 'MultiPolygon';
    var aLine = a.type === 'LineString' || a.type === 'MultiLineString';
    var bLine = b.type === 'LineString' || b.type === 'MultiLineString';
    if (aPoly && bPoly) return polygonIntersects(a, b);
    if (aLine && bPoly) return lineIntersectsPolygon(a, b);
    if (aPoly && bLine) return lineIntersectsPolygon(b, a);
    if (aLine && bLine) return linesIntersect(a, b);
    if (a.type === 'Point') return pointInFeature(a.coordinates, b, 0.01);
    if (b.type === 'Point') return pointInFeature(b.coordinates, a, 0.01);
    return false;
  }
  // 以 bbox 裁切線（逐段保留落在框內的子段，示意）。
  function clipLineToBBox(line, bbox) {
    var pts = toLineCoords(line);
    var bb = normalizeBBox(bbox);
    if (!pts || !bb) return [];
    var segments = [];
    var current = [];
    function flush() {
      if (current.length >= 2) segments.push(current);
      current = [];
    }
    for (var i = 0; i < pts.length; i++) {
      if (bboxContainsPoint(bb, pts[i])) {
        current.push(pts[i].slice());
      } else {
        flush();
      }
    }
    flush();
    return segments;
  }
  // 以 bbox 裁切多邊形（Sutherland–Hodgman，bbox 為凸故正確）。
  function clipPolygonToBBox(polygon, bbox) {
    var clip = bboxToPolygon(bbox);
    if (!clip) return null;
    return intersectPolygons(polygon, clip);
  }

  /* ---------------- 凸包 / 簡化 / 平滑 / 加密 ---------------- */

  // Andrew monotone chain 凸包（經緯度平面）。
  function convexHull(points) {
    var pts = toLineCoords(points);
    if (!pts || pts.length < 3) {
      return pts ? { type: 'Polygon',
        coordinates: [closeRing(pts)] } : null;
    }
    var sorted = pts.slice().sort(function (a, b) {
      return a[0] - b[0] || a[1] - b[1];
    });
    var uniq = [];
    sorted.forEach(function (p) {
      if (!uniq.length || !coordsEqual(p, uniq[uniq.length - 1], 1e-12)) {
        uniq.push(p);
      }
    });
    if (uniq.length < 3) {
      return { type: 'Polygon', coordinates: [closeRing(uniq)] };
    }
    function build(seq) {
      var hull = [];
      seq.forEach(function (p) {
        while (hull.length >= 2 &&
            orient2(hull[hull.length - 2], hull[hull.length - 1], p) <= 0) {
          hull.pop();
        }
        hull.push(p);
      });
      return hull;
    }
    var lower = build(uniq);
    var upper = build(uniq.slice().reverse());
    lower.pop(); upper.pop();
    var ring = lower.concat(upper);
    ring.push(ring[0].slice());
    return { type: 'Polygon', coordinates: [ring] };
  }
  // Douglas–Peucker 簡化（容差公里，投影平面計算）。
  function simplifyLine(line, toleranceKm) {
    var pts = toLineCoords(line);
    if (!pts || pts.length <= 2) return pts ? pts.slice() : null;
    var tol = toleranceKm === undefined ? 0.1 : toleranceKm;
    var center = bboxCenter(bboxFromCoords(pts)) || pts[0];
    var proj = pts.map(function (p) { return project(p[0], p[1], center); });
    var keep = new Array(pts.length).fill(false);
    keep[0] = keep[pts.length - 1] = true;
    function perpDist(p, a, b) {
      var dx = b[0] - a[0], dy = b[1] - a[1];
      var len = Math.sqrt(dx * dx + dy * dy);
      if (len < EPS) {
        return Math.sqrt((p[0] - a[0]) * (p[0] - a[0]) +
          (p[1] - a[1]) * (p[1] - a[1]));
      }
      return Math.abs(cross2(dx, dy, p[0] - a[0], p[1] - a[1])) / len;
    }
    var stack = [[0, pts.length - 1]];
    while (stack.length) {
      var range = stack.pop();
      var start = range[0], end = range[1];
      var maxDist = 0, maxIdx = -1;
      for (var i = start + 1; i < end; i++) {
        var d = perpDist(proj[i], proj[start], proj[end]);
        if (d > maxDist) { maxDist = d; maxIdx = i; }
      }
      if (maxDist > tol && maxIdx > 0) {
        keep[maxIdx] = true;
        stack.push([start, maxIdx]);
        stack.push([maxIdx, end]);
      }
    }
    return pts.filter(function (_, i) { return keep[i]; });
  }
  function simplifyPolygon(polygon, toleranceKm) {
    var rings = toPolygonRings(polygon);
    if (!rings) return null;
    var out = rings.map(function (ring) {
      var simplified = simplifyLine(closeRing(ring), toleranceKm);
      return closeRing(simplified || ring);
    });
    return { type: 'Polygon', coordinates: out };
  }
  // Chaikin 角切平滑（iterations 次）。
  function smoothLine(line, iterations, closed) {
    var pts = toLineCoords(line);
    if (!pts || pts.length < 3) return pts ? pts.slice() : null;
    var iters = iterations === undefined ? 2 : iterations;
    var current = closed ? openRing(pts) : pts.slice();
    for (var k = 0; k < iters; k++) {
      var next = [];
      if (!closed) next.push(current[0].slice());
      var count = closed ? current.length : current.length - 1;
      for (var i = 0; i < count; i++) {
        var a = current[i];
        var b = current[(i + 1) % current.length];
        next.push([lerp(a[0], b[0], 0.25), lerp(a[1], b[1], 0.25)]);
        next.push([lerp(a[0], b[0], 0.75), lerp(a[1], b[1], 0.75)]);
      }
      if (!closed) next.push(current[current.length - 1].slice());
      current = next;
    }
    if (closed) current.push(current[0].slice());
    return current;
  }
  // 加密：每段切到不超過 maxSegmentKm。
  function densifyLine(line, maxSegmentKm) {
    var pts = toLineCoords(line);
    if (!pts || pts.length < 2) return pts ? pts.slice() : null;
    var maxSeg = maxSegmentKm || 1;
    var out = [pts[0].slice()];
    for (var i = 1; i < pts.length; i++) {
      var seg = haversineKm(pts[i - 1], pts[i]);
      var parts = Math.max(1, Math.ceil(seg / maxSeg));
      for (var s = 1; s <= parts; s++) {
        out.push(interpolateLinear(pts[i - 1], pts[i], s / parts));
      }
    }
    return out;
  }
  // 依里程切分線為兩段。
  function splitLineAtDistance(line, distKm) {
    var pts = toLineCoords(line);
    if (!pts || pts.length < 2) return null;
    var total = lineLengthKm(pts);
    var cut = clamp(distKm, 0, total);
    var cutPoint = pointAlongLine(pts, cut);
    var first = [], second = [cutPoint];
    var acc = 0;
    for (var i = 0; i < pts.length; i++) {
      if (acc <= cut) first.push(pts[i].slice());
      if (i > 0) {
        var seg = haversineKm(pts[i - 1], pts[i]);
        if (acc < cut && acc + seg > cut) {
          // 切點已加入 second；first 補切點
          first.push(cutPoint.slice());
        }
        if (acc + seg > cut) second.push(pts[i].slice());
        acc += seg;
      }
    }
    if (!coordsEqual(first[first.length - 1], cutPoint)) {
      first.push(cutPoint.slice());
    }
    return { first: first, second: second, cutPoint: cutPoint };
  }
  function reverseLine(line) {
    var pts = toLineCoords(line);
    return pts ? pts.slice().reverse() : null;
  }
  // 最小包圍矩形（軸對齊即 bbox；回傳多邊形與長寬）。
  function minimumBoundingRectangle(points) {
    var hull = convexHull(points);
    if (!hull) return null;
    var ring = openRing(hull.coordinates[0]);
    var center = bboxCenter(bboxFromCoords(ring)) || ring[0];
    var pts = ring.map(function (p) { return project(p[0], p[1], center); });
    var best = null;
    for (var i = 0; i < pts.length; i++) {
      var a = pts[i], b = pts[(i + 1) % pts.length];
      var angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
      var cos = Math.cos(-angle), sin = Math.sin(-angle);
      var minX = Infinity, minY = Infinity;
      var maxX = -Infinity, maxY = -Infinity;
      pts.forEach(function (p) {
        var rx = p[0] * cos - p[1] * sin;
        var ry = p[0] * sin + p[1] * cos;
        if (rx < minX) minX = rx;
        if (rx > maxX) maxX = rx;
        if (ry < minY) minY = ry;
        if (ry > maxY) maxY = ry;
      });
      var area = (maxX - minX) * (maxY - minY);
      if (!best || area < best.areaKm2) {
        var corners = [[minX, minY], [maxX, minY],
          [maxX, maxY], [minX, maxY]].map(function (c) {
          var ux = c[0] * Math.cos(angle) - c[1] * Math.sin(angle);
          var uy = c[0] * Math.sin(angle) + c[1] * Math.cos(angle);
          return unproject(ux, uy, center);
        });
        corners.push(corners[0].slice());
        best = {
          polygon: { type: 'Polygon', coordinates: [corners] },
          areaKm2: area,
          widthKm: maxX - minX,
          heightKm: maxY - minY,
          angleDeg: angle * RAD
        };
      }
    }
    return best;
  }
  // 環自交檢查（非相鄰邊相交即自交）。
  function ringSelfIntersects(ring) {
    var pts = openRing(ring);
    var n = pts.length;
    if (n < 4) return false;
    for (var i = 0; i < n; i++) {
      var a1 = pts[i], a2 = pts[(i + 1) % n];
      for (var j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        var b1 = pts[j], b2 = pts[(j + 1) % n];
        if (segmentIntersection2(a1, a2, b1, b2)) return true;
      }
    }
    return false;
  }
  // 幾何有效性檢查，回傳問題清單（空陣列 = 有效）。
  function validateGeometry(geometry) {
    var problems = [];
    var g = geometryOf(geometry);
    if (!g) return ['幾何不存在或型別不支援'];
    if (GEOMETRY_TYPES.indexOf(g.type) < 0) {
      problems.push('不支援的幾何型別：' + g.type);
    }
    var coords = allCoords(g);
    if (!coords.length) problems.push('幾何沒有任何座標');
    coords.forEach(function (c, i) {
      if (!isValidCoord(c)) {
        problems.push('第 ' + (i + 1) + ' 個座標超出經緯度範圍');
      }
    });
    if (g.type === 'LineString' && g.coordinates.length < 2) {
      problems.push('LineString 至少需要 2 個點');
    }
    if (g.type === 'Polygon') {
      g.coordinates.forEach(function (ring, ri) {
        if (ring.length < 4) {
          problems.push('多邊形環 ' + ri + ' 至少需要 4 個點（含閉合）');
        }
        if (!ringIsClosed(ring)) {
          problems.push('多邊形環 ' + ri + ' 未閉合');
        }
        if (ringSelfIntersects(ring)) {
          problems.push('多邊形環 ' + ri + ' 自交');
        }
      });
    }
    return problems;
  }
  // 修復幾何：閉合環、移除重複連續點、校正環方向。
  function repairGeometry(geometry) {
    var g = deepClone(geometryOf(geometry));
    if (!g) return null;
    function dedupe(pts) {
      var out = [];
      (pts || []).forEach(function (p) {
        var c = toCoord(p);
        if (c && (!out.length ||
            !coordsEqual(c, out[out.length - 1], 1e-12))) out.push(c);
      });
      return out;
    }
    if (g.type === 'LineString') g.coordinates = dedupe(g.coordinates);
    if (g.type === 'Polygon') {
      g.coordinates = g.coordinates.map(function (ring, i) {
        return orientRing(closeRing(dedupe(openRing(ring))), i === 0);
      });
    }
    if (g.type === 'MultiLineString') {
      g.coordinates = g.coordinates.map(dedupe);
    }
    if (g.type === 'MultiPolygon') {
      g.coordinates = g.coordinates.map(function (poly) {
        return poly.map(function (ring, i) {
          return orientRing(closeRing(dedupe(openRing(ring))), i === 0);
        });
      });
    }
    return g;
  }
  // 平移幾何（公里，東／北）。
  function translateGeometry(geometry, eastKm, northKm) {
    var g = deepClone(geometryOf(geometry));
    if (!g) return null;
    function shift(node) {
      if (!Array.isArray(node)) return node;
      if (node.length >= 2 && isNum(node[0]) && isNum(node[1]) &&
          !Array.isArray(node[0])) {
        var center = [node[0], node[1]];
        var p = project(node[0], node[1], center);
        return unproject(p[0] + eastKm, p[1] + northKm, center);
      }
      return node.map(shift);
    }
    g.coordinates = shift(g.coordinates);
    return g;
  }
  // 以中心點旋轉幾何（度，逆時針為正；投影平面運算）。
  function rotateGeometry(geometry, angleDeg, centerPt) {
    var g = deepClone(geometryOf(geometry));
    if (!g) return null;
    var center = toCoord(centerPt) || centroid(g) || TAIWAN_CENTER;
    var c = toCoord(center);
    var th = angleDeg * DEG;
    var cos = Math.cos(th), sin = Math.sin(th);
    function rot(node) {
      if (!Array.isArray(node)) return node;
      if (node.length >= 2 && isNum(node[0]) && isNum(node[1]) &&
          !Array.isArray(node[0])) {
        var p = project(node[0], node[1], c);
        return unproject(p[0] * cos - p[1] * sin,
          p[0] * sin + p[1] * cos, c);
      }
      return node.map(rot);
    }
    g.coordinates = rot(g.coordinates);
    return g;
  }
  // 以中心點等比縮放幾何。
  function scaleGeometry(geometry, factor, centerPt) {
    var g = deepClone(geometryOf(geometry));
    if (!g || !isNum(factor) || factor <= 0) return null;
    var center = toCoord(centerPt) || centroid(g);
    var c = toCoord(center);
    function scl(node) {
      if (!Array.isArray(node)) return node;
      if (node.length >= 2 && isNum(node[0]) && isNum(node[1]) &&
          !Array.isArray(node[0])) {
        var p = project(node[0], node[1], c);
        return unproject(p[0] * factor, p[1] * factor, c);
      }
      return node.map(scl);
    }
    g.coordinates = scl(g.coordinates);
    return g;
  }
  // 將點吸附到最近的頂點（容差公里內），回傳吸附後座標或原點。
  function snapPoint(pt, candidateCoords, toleranceKm) {
    var p = toCoord(pt);
    if (!p) return null;
    var tol = toleranceKm === undefined ? 0.5 : toleranceKm;
    var best = null, bestDist = Infinity;
    (candidateCoords || []).forEach(function (c) {
      var cc = toCoord(c);
      if (!cc) return;
      var d = haversineKm(p, cc);
      if (d < bestDist) { bestDist = d; best = cc; }
    });
    if (best && bestDist <= tol) {
      return { point: best.slice(), snapped: true, distanceKm: bestDist };
    }
    return { point: p.slice(), snapped: false, distanceKm: bestDist };
  }

  /* ---------------- 地圖模型 ---------------- */
  // map = {id, name, center:{lon,lat}, zoom, layers:[layer], meta}
  // layer = {id, name, type, color, visible, opacity, features:[]}
  // feature = {id, type:'Feature', geometry, properties}

  function createMap(name, options) {
    var opts = options || {};
    var center = toLonLat(opts.center) ||
      { lon: TAIWAN_CENTER.lon, lat: TAIWAN_CENTER.lat };
    return {
      id: opts.id || nextId('map'),
      name: name || '未命名地圖',
      center: center,
      zoom: isNum(opts.zoom) ? opts.zoom : 8,
      layers: [],
      meta: {
        createdAt: nowIso(),
        updatedAt: nowIso(),
        note: opts.note || '',
        示意: true
      }
    };
  }
  function touchMap(map) {
    if (map && map.meta) map.meta.updatedAt = nowIso();
  }
  function createLayer(name, type, color) {
    var t = LAYER_TYPES.indexOf(type) >= 0 ? type : 'mixed';
    return {
      id: nextId('layer'),
      name: name || '未命名圖層',
      type: t,
      color: color || LAYER_COLORS[idCounter % LAYER_COLORS.length],
      visible: true,
      opacity: 1,
      features: []
    };
  }
  // addLayer(map, name, type, color) 或 addLayer(map, {name,type,...})
  function addLayer(map, nameOrLayer, type, color) {
    if (!map || !Array.isArray(map.layers)) return null;
    var layer;
    if (nameOrLayer && typeof nameOrLayer === 'object' &&
        Array.isArray(nameOrLayer.features)) {
      layer = nameOrLayer;
      if (!layer.id) layer.id = nextId('layer');
      if (layer.visible === undefined) layer.visible = true;
    } else if (nameOrLayer && typeof nameOrLayer === 'object') {
      layer = createLayer(nameOrLayer.name, nameOrLayer.type,
        nameOrLayer.color);
      if (nameOrLayer.opacity !== undefined) {
        layer.opacity = clamp01(nameOrLayer.opacity);
      }
      if (nameOrLayer.visible !== undefined) {
        layer.visible = !!nameOrLayer.visible;
      }
    } else {
      layer = createLayer(nameOrLayer, type, color);
    }
    map.layers.push(layer);
    touchMap(map);
    return layer;
  }
  function findLayer(map, layerIdOrName) {
    if (!map || !Array.isArray(map.layers)) return null;
    for (var i = 0; i < map.layers.length; i++) {
      if (map.layers[i].id === layerIdOrName ||
          map.layers[i].name === layerIdOrName) return map.layers[i];
    }
    return null;
  }
  function removeLayer(map, layerId) {
    if (!map || !Array.isArray(map.layers)) return false;
    var idx = map.layers.findIndex(function (l) {
      return l.id === layerId || l.name === layerId;
    });
    if (idx < 0) return false;
    map.layers.splice(idx, 1);
    touchMap(map);
    return true;
  }
  function moveLayer(map, layerId, newIndex) {
    if (!map) return false;
    var idx = map.layers.findIndex(function (l) { return l.id === layerId; });
    if (idx < 0) return false;
    var layer = map.layers.splice(idx, 1)[0];
    var target = clamp(Math.floor(newIndex), 0, map.layers.length);
    map.layers.splice(target, 0, layer);
    touchMap(map);
    return true;
  }
  function renameLayer(map, layerId, newName) {
    var layer = findLayer(map, layerId);
    if (!layer || !newName) return false;
    layer.name = String(newName);
    touchMap(map);
    return true;
  }
  function setLayerVisible(map, layerId, visible) {
    var layer = findLayer(map, layerId);
    if (!layer) return false;
    layer.visible = !!visible;
    return true;
  }
  function setLayerColor(map, layerId, color) {
    var layer = findLayer(map, layerId);
    if (!layer || !color) return false;
    layer.color = String(color);
    return true;
  }
  function setLayerOpacity(map, layerId, opacity) {
    var layer = findLayer(map, layerId);
    if (!layer || !isNum(opacity)) return false;
    layer.opacity = clamp01(opacity);
    return true;
  }
  function duplicateLayer(map, layerId, newName) {
    var layer = findLayer(map, layerId);
    if (!layer) return null;
    var copy = deepClone(layer);
    copy.id = nextId('layer');
    copy.name = newName || (layer.name + ' 複本');
    copy.features.forEach(function (f) { f.id = nextId('feat'); });
    map.layers.push(copy);
    touchMap(map);
    return copy;
  }
  function clearLayer(map, layerId) {
    var layer = findLayer(map, layerId);
    if (!layer) return false;
    layer.features = [];
    touchMap(map);
    return true;
  }
  function createFeature(geometry, properties, id) {
    return {
      id: id || nextId('feat'),
      type: 'Feature',
      geometry: deepClone(geometry),
      properties: deepClone(properties || {})
    };
  }
  // addFeature(map, layerId, geometry, properties)
  // geometry 亦可直接傳入完整 Feature。
  function addFeature(map, layerId, geometry, properties) {
    var layer = findLayer(map, layerId);
    if (!layer) return null;
    var feature;
    if (geometry && geometry.type === 'Feature') {
      feature = createFeature(geometry.geometry,
        properties || geometry.properties, geometry.id);
      // 避免與圖層內既有 id 衝突
      if (layer.features.some(function (f) { return f.id === feature.id; })) {
        feature.id = nextId('feat');
      }
    } else {
      var g = geometryOf(geometry);
      if (!g) return null;
      feature = createFeature(g, properties);
    }
    layer.features.push(feature);
    touchMap(map);
    return feature;
  }
  function addPointFeature(map, layerId, lon, lat, properties) {
    var coord = isNum(lon) ? [lon, lat] : toCoord(lon);
    if (!coord) return null;
    return addFeature(map, layerId,
      { type: 'Point', coordinates: coord },
      isNum(lon) ? properties : lat);
  }
  function addLineFeature(map, layerId, coords, properties) {
    var pts = toLineCoords(coords);
    if (!pts || pts.length < 2) return null;
    return addFeature(map, layerId,
      { type: 'LineString', coordinates: pts }, properties);
  }
  function addPolygonFeature(map, layerId, ringsOrRing, properties) {
    var rings = toPolygonRings(ringsOrRing);
    if (!rings) return null;
    return addFeature(map, layerId,
      { type: 'Polygon', coordinates: normalizePolygonRings(rings) },
      properties);
  }
  function findFeature(map, featureId) {
    if (!map || !Array.isArray(map.layers)) return null;
    for (var i = 0; i < map.layers.length; i++) {
      var layer = map.layers[i];
      for (var j = 0; j < layer.features.length; j++) {
        if (layer.features[j].id === featureId) {
          return { feature: layer.features[j], layer: layer, index: j };
        }
      }
    }
    return null;
  }
  // removeFeature(map, layerId, featureId) 或 removeFeature(map, featureId)
  function removeFeature(map, layerId, featureId) {
    if (featureId === undefined) {
      var found = findFeature(map, layerId);
      if (!found) return false;
      found.layer.features.splice(found.index, 1);
      touchMap(map);
      return true;
    }
    var layer = findLayer(map, layerId);
    if (!layer) return false;
    var idx = layer.features.findIndex(function (f) {
      return f.id === featureId;
    });
    if (idx < 0) return false;
    layer.features.splice(idx, 1);
    touchMap(map);
    return true;
  }
  function updateFeatureGeometry(map, featureId, geometry) {
    var found = findFeature(map, featureId);
    var g = geometryOf(geometry);
    if (!found || !g) return false;
    found.feature.geometry = deepClone(g);
    touchMap(map);
    return true;
  }
  function updateFeatureProperties(map, featureId, patch) {
    var found = findFeature(map, featureId);
    if (!found || !patch) return false;
    Object.keys(patch).forEach(function (k) {
      if (patch[k] === undefined) delete found.feature.properties[k];
      else found.feature.properties[k] = patch[k];
    });
    touchMap(map);
    return true;
  }
  function featureBBox(feature) {
    var g = geometryOf(feature);
    if (!g) return null;
    return bboxFromCoords(allCoords(g));
  }
  function layerBBox(layer) {
    if (!layer || !Array.isArray(layer.features)) return null;
    var bb = null;
    layer.features.forEach(function (f) {
      bb = bboxUnion(bb, featureBBox(f));
    });
    return bb;
  }
  function mapBBox(map, visibleOnly) {
    if (!map || !Array.isArray(map.layers)) return null;
    var bb = null;
    map.layers.forEach(function (layer) {
      if (visibleOnly && !layer.visible) return;
      bb = bboxUnion(bb, layerBBox(layer));
    });
    return bb;
  }
  // featuresInBBox(mapOrLayer, bbox, {visibleOnly}) -> Feature[]
  // 以要素 bbox 與查詢框相交判定（快速篩選）。
  function featuresInBBox(mapOrLayer, bbox, options) {
    var bb = normalizeBBox(bbox);
    if (!bb || !mapOrLayer) return [];
    var opts = options || {};
    var out = [];
    function scanLayer(layer) {
      if (opts.visibleOnly && !layer.visible) return;
      layer.features.forEach(function (f) {
        if (bboxIntersects(featureBBox(f), bb)) out.push(f);
      });
    }
    if (Array.isArray(mapOrLayer.layers)) {
      mapOrLayer.layers.forEach(scanLayer);
    } else if (Array.isArray(mapOrLayer.features)) {
      scanLayer(mapOrLayer);
    }
    return out;
  }
  function featuresAtPoint(map, pt, toleranceKm) {
    var out = [];
    if (!map) return out;
    map.layers.forEach(function (layer) {
      if (!layer.visible) return;
      layer.features.forEach(function (f) {
        if (pointInFeature(pt, f, toleranceKm)) {
          out.push({ feature: f, layer: layer });
        }
      });
    });
    return out;
  }
  function countFeatures(map) {
    if (!map) return 0;
    return map.layers.reduce(function (s, l) {
      return s + l.features.length;
    }, 0);
  }
  function mapSummary(map) {
    if (!map) return null;
    var bb = mapBBox(map);
    return {
      id: map.id,
      name: map.name,
      center: deepClone(map.center),
      zoom: map.zoom,
      layerCount: map.layers.length,
      featureCount: countFeatures(map),
      bbox: bb,
      layers: map.layers.map(function (l) {
        return {
          id: l.id, name: l.name, type: l.type, color: l.color,
          visible: l.visible, featureCount: l.features.length,
          bbox: layerBBox(l)
        };
      })
    };
  }
  // 將地圖視野對準內容 bbox（更新 center / zoom）。
  function fitMapToContent(map, widthPx, heightPx, paddingRatio) {
    var bb = mapBBox(map, true) || mapBBox(map);
    if (!bb) return map;
    var padded = bboxExpandRatio(bb, paddingRatio === undefined ?
      0.08 : paddingRatio);
    var center = bboxCenter(padded);
    map.center = { lon: center[0], lat: center[1] };
    map.zoom = zoomForBBox(padded, widthPx, heightPx);
    return map;
  }
  function setMapView(map, center, zoom) {
    var c = toLonLat(center);
    if (c) map.center = c;
    if (isNum(zoom)) map.zoom = clamp(zoom, 1, 19);
    return map;
  }
  // 合併多圖層為一（要素深複製、新 id）。
  function mergeLayers(map, layerIds, newName) {
    if (!map || !Array.isArray(layerIds)) return null;
    var merged = addLayer(map, newName || '合併圖層', 'mixed');
    layerIds.forEach(function (id) {
      var layer = findLayer(map, id);
      if (!layer || layer === merged) return;
      layer.features.forEach(function (f) {
        addFeature(map, merged.id, deepClone(f.geometry),
          deepClone(f.properties));
      });
    });
    return merged;
  }
  // 依屬性值拆分圖層。
  function splitLayerByProperty(map, layerId, key) {
    var layer = findLayer(map, layerId);
    if (!layer) return [];
    var groups = {};
    var order = [];
    layer.features.forEach(function (f) {
      var v = f.properties ? f.properties[key] : undefined;
      var label = v === undefined || v === null ? '（未分類）' : String(v);
      if (!groups[label]) { groups[label] = []; order.push(label); }
      groups[label].push(f);
    });
    return order.map(function (label) {
      var nl = addLayer(map, layer.name + ' - ' + label, layer.type);
      groups[label].forEach(function (f) {
        addFeature(map, nl.id, deepClone(f.geometry),
          deepClone(f.properties));
      });
      return nl;
    });
  }
  // 圖層統計：要素數、總長度、總面積、屬性數值欄位摘要。
  function layerStats(layer) {
    if (!layer) return null;
    var totalLength = 0, totalArea = 0;
    var byGeometry = {};
    var numeric = {};
    layer.features.forEach(function (f) {
      var g = f.geometry || {};
      byGeometry[g.type] = (byGeometry[g.type] || 0) + 1;
      totalLength += geometryLengthKm(g);
      totalArea += geometryAreaKm2(g);
      var props = f.properties || {};
      Object.keys(props).forEach(function (k) {
        if (isNum(props[k])) {
          if (!numeric[k]) numeric[k] = [];
          numeric[k].push(props[k]);
        }
      });
    });
    var fields = {};
    Object.keys(numeric).forEach(function (k) {
      var vals = numeric[k];
      var sum = vals.reduce(function (a, b) { return a + b; }, 0);
      fields[k] = {
        count: vals.length,
        min: Math.min.apply(null, vals),
        max: Math.max.apply(null, vals),
        sum: sum,
        mean: sum / vals.length
      };
    });
    return {
      layerId: layer.id,
      name: layer.name,
      featureCount: layer.features.length,
      byGeometry: byGeometry,
      totalLengthKm: totalLength,
      totalAreaKm2: totalArea,
      bbox: layerBBox(layer),
      numericFields: fields
    };
  }
  // 圖層內所有屬性鍵（出現次數排序）。
  function layerPropertyKeys(layer) {
    var counts = {};
    if (!layer) return [];
    layer.features.forEach(function (f) {
      Object.keys(f.properties || {}).forEach(function (k) {
        counts[k] = (counts[k] || 0) + 1;
      });
    });
    return Object.keys(counts).sort(function (a, b) {
      return counts[b] - counts[a];
    }).map(function (k) { return { key: k, count: counts[k] }; });
  }

  /* ---------------- 屬性查詢與空間查詢 ---------------- */

  var QUERY_OPS = ['=', '==', '!=', '<>', '>', '>=', '<', '<=',
    'contains', 'startsWith', 'endsWith', 'in', 'notIn', 'exists',
    'notExists', 'between', 'matches'];
  function compareValues(actual, op, value) {
    switch (op) {
      case '=': case '==': return actual === value ||
        String(actual) === String(value);
      case '!=': case '<>': return !(actual === value ||
        String(actual) === String(value));
      case '>': return toNumber(actual) > toNumber(value);
      case '>=': return toNumber(actual) >= toNumber(value);
      case '<': return toNumber(actual) < toNumber(value);
      case '<=': return toNumber(actual) <= toNumber(value);
      case 'contains':
        return actual !== undefined && actual !== null &&
          String(actual).indexOf(String(value)) >= 0;
      case 'startsWith':
        return actual !== undefined && actual !== null &&
          String(actual).indexOf(String(value)) === 0;
      case 'endsWith': {
        if (actual === undefined || actual === null) return false;
        var s = String(actual), suffix = String(value);
        return s.slice(s.length - suffix.length) === suffix;
      }
      case 'in':
        return Array.isArray(value) && value.some(function (v) {
          return v === actual || String(v) === String(actual);
        });
      case 'notIn':
        return Array.isArray(value) && !value.some(function (v) {
          return v === actual || String(v) === String(actual);
        });
      case 'exists': return actual !== undefined && actual !== null;
      case 'notExists': return actual === undefined || actual === null;
      case 'between':
        return Array.isArray(value) && value.length >= 2 &&
          toNumber(actual) >= toNumber(value[0]) &&
          toNumber(actual) <= toNumber(value[1]);
      case 'matches': {
        try { return new RegExp(String(value)).test(String(actual)); }
        catch (e) { return false; }
      }
      default: return false;
    }
  }
  // queryByProperty(layer, key, op, value) -> Feature[]
  function queryByProperty(layer, key, op, value) {
    if (!layer || !Array.isArray(layer.features)) return [];
    var operator = QUERY_OPS.indexOf(op) >= 0 ? op : '=';
    return layer.features.filter(function (f) {
      var actual = f.properties ? f.properties[key] : undefined;
      return compareValues(actual, operator, value);
    });
  }
  // 多條件查詢：conditions = [{key, op, value}], mode 'and'|'or'
  function queryByProperties(layer, conditions, mode) {
    if (!layer || !Array.isArray(conditions) || !conditions.length) {
      return layer ? layer.features.slice() : [];
    }
    return layer.features.filter(function (f) {
      var results = conditions.map(function (cond) {
        var actual = f.properties ? f.properties[cond.key] : undefined;
        return compareValues(actual, cond.op || '=', cond.value);
      });
      return mode === 'or' ?
        results.some(Boolean) : results.every(Boolean);
    });
  }
  // 簡易查詢字串解析："population > 100000" / "name contains 台"
  function parseQueryExpression(text) {
    if (typeof text !== 'string') return null;
    var m = text.trim().match(
      /^([^\s<>=!]+)\s*(>=|<=|!=|<>|==|=|>|<|contains|startsWith|endsWith)\s*(.+)$/);
    if (!m) return null;
    var raw = m[3].trim().replace(/^['"]|['"]$/g, '');
    var value = /^-?\d+(?:\.\d+)?$/.test(raw) ? parseFloat(raw) : raw;
    return { key: m[1], op: m[2], value: value };
  }
  function queryByExpression(layer, text) {
    var cond = parseQueryExpression(text);
    if (!cond) return [];
    return queryByProperty(layer, cond.key, cond.op, cond.value);
  }
  function searchFeatures(map, keyword) {
    var out = [];
    if (!map || !keyword) return out;
    var kw = String(keyword).toLowerCase();
    map.layers.forEach(function (layer) {
      layer.features.forEach(function (f) {
        var props = f.properties || {};
        var hit = Object.keys(props).some(function (k) {
          return String(props[k]).toLowerCase().indexOf(kw) >= 0;
        });
        if (hit) out.push({ feature: f, layer: layer });
      });
    });
    return out;
  }
  // 最近要素：回傳 {feature, distanceKm} 或 null。
  function nearestFeature(pt, layer) {
    var p = toCoord(pt);
    if (!p || !layer || !Array.isArray(layer.features) ||
        !layer.features.length) return null;
    var best = null, bestDist = Infinity;
    layer.features.forEach(function (f) {
      var d = distancePointToFeatureKm(p, f);
      if (d < bestDist) { bestDist = d; best = f; }
    });
    return best ? { feature: best, distanceKm: bestDist } : null;
  }
  function nearestFeatures(pt, layer, k) {
    var p = toCoord(pt);
    if (!p || !layer) return [];
    return layer.features.map(function (f) {
      return { feature: f, distanceKm: distancePointToFeatureKm(p, f) };
    }).sort(function (a, b) {
      return a.distanceKm - b.distanceKm;
    }).slice(0, k || 5);
  }
  function featuresWithinRadius(pt, layer, radiusKm) {
    var p = toCoord(pt);
    if (!p || !layer) return [];
    return layer.features.map(function (f) {
      return { feature: f, distanceKm: distancePointToFeatureKm(p, f) };
    }).filter(function (r) {
      return r.distanceKm <= radiusKm;
    }).sort(function (a, b) { return a.distanceKm - b.distanceKm; });
  }
  // 空間連接：每個多邊形內有多少點。
  // 回傳 [{polygonId, feature, count, points:[feature...], properties}]
  function spatialJoin(pointsLayer, polygonsLayer) {
    if (!pointsLayer || !polygonsLayer) return [];
    var polygons = polygonsLayer.features.filter(function (f) {
      return f.geometry &&
        (f.geometry.type === 'Polygon' ||
         f.geometry.type === 'MultiPolygon');
    });
    var points = pointsLayer.features.filter(function (f) {
      return f.geometry && f.geometry.type === 'Point';
    });
    return polygons.map(function (poly) {
      var inside = points.filter(function (pt) {
        return pointInPolygon(pt.geometry.coordinates, poly.geometry);
      });
      return {
        polygonId: poly.id,
        feature: poly,
        properties: poly.properties || {},
        count: inside.length,
        points: inside,
        pointIds: inside.map(function (p) { return p.id; })
      };
    });
  }
  // 空間連接（加總版）：每多邊形加總點的數值屬性。
  function spatialJoinSum(pointsLayer, polygonsLayer, valueKey) {
    return spatialJoin(pointsLayer, polygonsLayer).map(function (row) {
      var sum = row.points.reduce(function (s, p) {
        var v = p.properties ? p.properties[valueKey] : 0;
        return s + (isNum(v) ? v : 0);
      }, 0);
      row.sum = sum;
      row.mean = row.count ? sum / row.count : 0;
      row.valueKey = valueKey;
      return row;
    });
  }
  // 點落在哪個多邊形（第一個命中）。
  function locatePointInLayer(pt, polygonsLayer) {
    if (!polygonsLayer) return null;
    for (var i = 0; i < polygonsLayer.features.length; i++) {
      var f = polygonsLayer.features[i];
      if (f.geometry && f.geometry.type === 'Polygon' &&
          pointInPolygon(pt, f.geometry)) return f;
    }
    return null;
  }
  // 兩圖層交集矩陣（要素兩兩是否相交的配對清單）。
  function layerIntersectionPairs(layerA, layerB) {
    var pairs = [];
    if (!layerA || !layerB) return pairs;
    layerA.features.forEach(function (fa) {
      layerB.features.forEach(function (fb) {
        if (geometryIntersects(fa.geometry, fb.geometry)) {
          pairs.push({ a: fa, b: fb });
        }
      });
    });
    return pairs;
  }
  // 緩衝圖層：為每要素建立緩衝多邊形新圖層。
  function bufferLayer(map, layerId, radiusKm, newName) {
    var layer = findLayer(map, layerId);
    if (!layer) return null;
    var out = addLayer(map, newName || (layer.name + ' 緩衝 ' +
      radiusKm + 'km'), 'polygon', layer.color);
    layer.features.forEach(function (f) {
      var buf = bufferGeometry(f.geometry, radiusKm);
      if (buf) {
        var props = deepClone(f.properties || {});
        props.sourceId = f.id;
        props.bufferKm = radiusKm;
        addFeature(map, out.id, buf, props);
      }
    });
    return out;
  }
  // 裁切圖層到多邊形（僅保留相交要素；多邊形要素做交集裁切）。
  function clipLayerToPolygon(map, layerId, polygon, newName) {
    var layer = findLayer(map, layerId);
    if (!layer) return null;
    var out = addLayer(map, newName || (layer.name + ' 裁切'),
      layer.type, layer.color);
    layer.features.forEach(function (f) {
      var g = f.geometry;
      if (!g) return;
      if (g.type === 'Polygon') {
        var inter = intersectPolygons(g, polygon);
        if (inter) {
          addFeature(map, out.id, inter, deepClone(f.properties));
        }
      } else if (geometryIntersects(g, polygon)) {
        addFeature(map, out.id, deepClone(g), deepClone(f.properties));
      }
    });
    return out;
  }
  // 依屬性融合（dissolve）：同組要素合併為 MultiPolygon／清單，
  // 並計算總面積（示意：不做布林聯集，重疊處會重複計）。
  function dissolveByProperty(map, layerId, key, newName) {
    var layer = findLayer(map, layerId);
    if (!layer) return null;
    var groups = {};
    var order = [];
    layer.features.forEach(function (f) {
      var v = f.properties ? f.properties[key] : undefined;
      var label = v === undefined || v === null ? '（未分類）' : String(v);
      if (!groups[label]) { groups[label] = []; order.push(label); }
      groups[label].push(f);
    });
    var out = addLayer(map, newName || (layer.name + ' 融合'),
      'mixed', layer.color);
    order.forEach(function (label) {
      var polys = [], points = [], lines = [];
      var totalArea = 0, totalLength = 0;
      groups[label].forEach(function (f) {
        if (!f.geometry) return;
        if (f.geometry.type === 'Polygon') {
          polys.push(f.geometry.coordinates);
          totalArea += polygonAreaKm2(f.geometry);
        } else if (f.geometry.type === 'MultiPolygon') {
          f.geometry.coordinates.forEach(function (p) { polys.push(p); });
          totalArea += geometryAreaKm2(f.geometry);
        } else if (f.geometry.type === 'Point') {
          points.push(f.geometry.coordinates);
        } else if (f.geometry.type === 'LineString') {
          lines.push(f.geometry.coordinates);
          totalLength += lineLengthKm(f.geometry.coordinates);
        }
      });
      var geometry = null;
      if (polys.length) {
        geometry = polys.length === 1 ?
          { type: 'Polygon', coordinates: polys[0] } :
          { type: 'MultiPolygon', coordinates: polys };
      } else if (lines.length) {
        geometry = lines.length === 1 ?
          { type: 'LineString', coordinates: lines[0] } :
          { type: 'MultiLineString', coordinates: lines };
      } else if (points.length) {
        geometry = points.length === 1 ?
          { type: 'Point', coordinates: points[0] } :
          { type: 'MultiPoint', coordinates: points };
      }
      if (!geometry) return;
      var props = {};
      props[key] = label;
      props.featureCount = groups[label].length;
      props.totalAreaKm2 = roundTo(totalArea, 3);
      props.totalLengthKm = roundTo(totalLength, 3);
      props.示意 = '融合未做布林聯集';
      addFeature(map, out.id, geometry, props);
    });
    return out;
  }
  // 網格空間索引：加速 bbox 查詢。
  function buildGridIndex(layer, cellDegrees) {
    var cell = cellDegrees || 0.5;
    var cells = {};
    var features = (layer && layer.features) || [];
    features.forEach(function (f) {
      var bb = featureBBox(f);
      if (!bb) return;
      var x0 = Math.floor(bb.minLon / cell);
      var x1 = Math.floor(bb.maxLon / cell);
      var y0 = Math.floor(bb.minLat / cell);
      var y1 = Math.floor(bb.maxLat / cell);
      for (var x = x0; x <= x1; x++) {
        for (var y = y0; y <= y1; y++) {
          var key = x + ':' + y;
          if (!cells[key]) cells[key] = [];
          cells[key].push(f);
        }
      }
    });
    return {
      cellDegrees: cell,
      cells: cells,
      featureCount: features.length,
      queryBBox: function (bbox) {
        var bb = normalizeBBox(bbox);
        if (!bb) return [];
        var seen = {};
        var out = [];
        var x0 = Math.floor(bb.minLon / cell);
        var x1 = Math.floor(bb.maxLon / cell);
        var y0 = Math.floor(bb.minLat / cell);
        var y1 = Math.floor(bb.maxLat / cell);
        for (var x = x0; x <= x1; x++) {
          for (var y = y0; y <= y1; y++) {
            var list = cells[x + ':' + y] || [];
            list.forEach(function (f) {
              if (!seen[f.id] && bboxIntersects(featureBBox(f), bb)) {
                seen[f.id] = true;
                out.push(f);
              }
            });
          }
        }
        return out;
      },
      queryPoint: function (pt) {
        var c = toCoord(pt);
        if (!c) return [];
        var key = Math.floor(c[0] / cell) + ':' +
          Math.floor(c[1] / cell);
        return (cells[key] || []).filter(function (f) {
          return pointInFeature(c, f);
        });
      }
    };
  }
  // 點群最近鄰平均距離與最近鄰指數（<1 群聚、≈1 隨機、>1 均勻）。
  function nearestNeighborIndex(points) {
    var pts = toLineCoords(points);
    if (!pts || pts.length < 2) return null;
    var bb = bboxFromCoords(pts);
    var area = bboxAreaKm2(bb);
    var total = 0;
    pts.forEach(function (p, i) {
      var best = Infinity;
      pts.forEach(function (q, j) {
        if (i === j) return;
        var d = haversineKm(p, q);
        if (d < best) best = d;
      });
      total += best;
    });
    var observed = total / pts.length;
    var density = pts.length / area;
    var expected = 0.5 / Math.sqrt(density);
    return {
      count: pts.length,
      observedMeanKm: observed,
      expectedMeanKm: expected,
      index: expected > 0 ? observed / expected : NaN,
      interpretation: observed / expected < 0.8 ? '群聚分布' :
        (observed / expected > 1.2 ? '均勻分布' : '接近隨機分布'),
      示意: '以 bbox 面積估計，僅供教學示意'
    };
  }

  /* ---------------- GeoJSON 匯入匯出 ---------------- */

  function featureToGeoJSON(feature) {
    return {
      type: 'Feature',
      id: feature.id,
      geometry: deepClone(feature.geometry),
      properties: deepClone(feature.properties || {})
    };
  }
  // exportGeoJSON(mapOrLayer) -> FeatureCollection 物件。
  // 地圖匯出時每要素 properties 附加 _layer 名稱。
  function exportGeoJSON(mapOrLayer, options) {
    var opts = options || {};
    var features = [];
    if (!mapOrLayer) {
      return { type: 'FeatureCollection', features: [] };
    }
    if (Array.isArray(mapOrLayer.layers)) {
      mapOrLayer.layers.forEach(function (layer) {
        if (opts.visibleOnly && !layer.visible) return;
        layer.features.forEach(function (f) {
          var gj = featureToGeoJSON(f);
          gj.properties = gj.properties || {};
          gj.properties._layer = layer.name;
          gj.properties._layerType = layer.type;
          gj.properties._layerColor = layer.color;
          features.push(gj);
        });
      });
      return {
        type: 'FeatureCollection',
        name: mapOrLayer.name,
        features: features
      };
    }
    if (Array.isArray(mapOrLayer.features)) {
      features = mapOrLayer.features.map(featureToGeoJSON);
      return {
        type: 'FeatureCollection',
        name: mapOrLayer.name,
        features: features
      };
    }
    if (mapOrLayer.type === 'Feature') {
      return { type: 'FeatureCollection',
        features: [featureToGeoJSON(mapOrLayer)] };
    }
    return { type: 'FeatureCollection', features: [] };
  }
  function exportGeoJSONString(mapOrLayer, pretty) {
    return JSON.stringify(exportGeoJSON(mapOrLayer),
      null, pretty === false ? 0 : 2);
  }
  // 驗證 GeoJSON 結構，回傳 {valid, errors, featureCount}。
  function validateGeoJSON(json) {
    var errors = [];
    var data = json;
    if (typeof json === 'string') {
      try { data = JSON.parse(json); }
      catch (e) {
        return { valid: false, errors: ['JSON 解析失敗：' + e.message],
          featureCount: 0 };
      }
    }
    if (!data || typeof data !== 'object') {
      return { valid: false, errors: ['不是物件'], featureCount: 0 };
    }
    var features = null;
    if (data.type === 'FeatureCollection') {
      if (!Array.isArray(data.features)) {
        errors.push('FeatureCollection 缺少 features 陣列');
      } else features = data.features;
    } else if (data.type === 'Feature') {
      features = [data];
    } else if (GEOMETRY_TYPES.indexOf(data.type) >= 0) {
      features = [{ type: 'Feature', geometry: data, properties: {} }];
    } else {
      errors.push('不支援的 GeoJSON 型別：' + data.type);
    }
    var count = 0;
    if (features) {
      features.forEach(function (f, i) {
        if (!f || f.type !== 'Feature') {
          errors.push('第 ' + (i + 1) + ' 個元素不是 Feature');
          return;
        }
        if (!f.geometry) {
          errors.push('第 ' + (i + 1) + ' 個 Feature 缺少 geometry');
          return;
        }
        var problems = validateGeometry(f.geometry);
        // 未閉合環在匯入時可修復，不視為致命錯誤。
        problems = problems.filter(function (p) {
          return p.indexOf('未閉合') < 0 && p.indexOf('自交') < 0;
        });
        problems.forEach(function (p) {
          errors.push('第 ' + (i + 1) + ' 個 Feature：' + p);
        });
        if (!problems.length) count += 1;
      });
    }
    return { valid: errors.length === 0, errors: errors,
      featureCount: count };
  }
  function geometryLayerType(geometry) {
    if (!geometry) return 'mixed';
    if (geometry.type === 'Point' || geometry.type === 'MultiPoint') {
      return 'point';
    }
    if (geometry.type === 'LineString' ||
        geometry.type === 'MultiLineString') return 'line';
    if (geometry.type === 'Polygon' ||
        geometry.type === 'MultiPolygon') return 'polygon';
    return 'mixed';
  }
  // importGeoJSON(map, json, layerName) -> 新圖層（失敗回傳 null）。
  // 接受物件或 JSON 字串；自動修復未閉合環。
  function importGeoJSON(map, json, layerName) {
    if (!map) return null;
    var data = json;
    if (typeof json === 'string') {
      try { data = JSON.parse(json); }
      catch (e) { return null; }
    }
    var check = validateGeoJSON(data);
    if (!check.valid && check.featureCount === 0) return null;
    var features = [];
    if (data.type === 'FeatureCollection') features = data.features;
    else if (data.type === 'Feature') features = [data];
    else if (GEOMETRY_TYPES.indexOf(data.type) >= 0) {
      features = [{ type: 'Feature', geometry: data, properties: {} }];
    }
    var types = {};
    features.forEach(function (f) {
      if (f.geometry) types[geometryLayerType(f.geometry)] = true;
    });
    var typeKeys = Object.keys(types);
    var layerType = typeKeys.length === 1 ? typeKeys[0] : 'mixed';
    var layer = addLayer(map,
      layerName || data.name || '匯入圖層', layerType);
    var imported = 0;
    features.forEach(function (f) {
      if (!f || !f.geometry) return;
      var repaired = repairGeometry(f.geometry);
      if (!repaired) return;
      var props = deepClone(f.properties || {});
      delete props._layer;
      delete props._layerType;
      delete props._layerColor;
      if (addFeature(map, layer.id, repaired, props)) imported += 1;
    });
    layer.importedCount = imported;
    layer.importErrors = check.errors;
    if (imported > 0) {
      var bb = layerBBox(layer);
      if (bb && !map.layers.some(function (l) {
          return l !== layer && l.features.length;
        })) {
        var center = bboxCenter(bb);
        map.center = { lon: center[0], lat: center[1] };
      }
    }
    return layer;
  }
  // CSV 匯入點圖層：需含 lon/lng 與 lat 欄（或經度/緯度）。
  function importCSVPoints(map, csvText, layerName) {
    if (!map || typeof csvText !== 'string') return null;
    var lines = csvText.trim().split(/\r?\n/);
    if (lines.length < 2) return null;
    function splitRow(row) {
      var out = [], cur = '', inQuote = false;
      for (var i = 0; i < row.length; i++) {
        var ch = row[i];
        if (ch === '"') {
          if (inQuote && row[i + 1] === '"') { cur += '"'; i++; }
          else inQuote = !inQuote;
        } else if (ch === ',' && !inQuote) {
          out.push(cur); cur = '';
        } else cur += ch;
      }
      out.push(cur);
      return out.map(function (s) { return s.trim(); });
    }
    var header = splitRow(lines[0]);
    var lonIdx = -1, latIdx = -1;
    header.forEach(function (h, i) {
      var key = h.toLowerCase();
      if (['lon', 'lng', 'longitude', '經度', 'x'].indexOf(key) >= 0) {
        lonIdx = i;
      }
      if (['lat', 'latitude', '緯度', 'y'].indexOf(key) >= 0) latIdx = i;
    });
    if (lonIdx < 0 || latIdx < 0) return null;
    var layer = addLayer(map, layerName || 'CSV 點圖層', 'point');
    var count = 0;
    for (var r = 1; r < lines.length; r++) {
      if (!lines[r].trim()) continue;
      var cells = splitRow(lines[r]);
      var lon = parseFloat(cells[lonIdx]);
      var lat = parseFloat(cells[latIdx]);
      if (!isValidCoord([lon, lat])) continue;
      var props = {};
      header.forEach(function (h, i) {
        if (i === lonIdx || i === latIdx) return;
        var v = cells[i];
        props[h] = /^-?\d+(?:\.\d+)?$/.test(v || '') ?
          parseFloat(v) : v;
      });
      addPointFeature(map, layer.id, lon, lat, props);
      count += 1;
    }
    layer.importedCount = count;
    return layer;
  }
  // 圖層匯出 CSV（點圖層含經緯度；其他型別含質心）。
  function exportLayerCSV(layer) {
    if (!layer) return '';
    var keys = layerPropertyKeys(layer).map(function (k) { return k.key; });
    var header = ['id', 'lon', 'lat'].concat(keys);
    function esc(v) {
      var s = v === undefined || v === null ? '' : String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }
    var rows = [header.join(',')];
    layer.features.forEach(function (f) {
      var c = centroid(f.geometry) || ['', ''];
      var cells = [f.id, c[0], c[1]];
      keys.forEach(function (k) {
        cells.push(f.properties ? f.properties[k] : '');
      });
      rows.push(cells.map(esc).join(','));
    });
    return rows.join('\n');
  }
  // KML 簡易匯出（點／線／面），供外部軟體開啟。
  function exportKML(mapOrLayer) {
    var fc = exportGeoJSON(mapOrLayer);
    function escXml(s) {
      return String(s === undefined || s === null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    }
    function coordStr(coords) {
      return coords.map(function (c) {
        return c[0] + ',' + c[1] + ',0';
      }).join(' ');
    }
    var placemarks = fc.features.map(function (f) {
      var g = f.geometry || {};
      var name = escXml((f.properties &&
        (f.properties.name || f.properties.名稱)) || f.id);
      var geomXml = '';
      if (g.type === 'Point') {
        geomXml = '<Point><coordinates>' + coordStr([g.coordinates]) +
          '</coordinates></Point>';
      } else if (g.type === 'LineString') {
        geomXml = '<LineString><coordinates>' +
          coordStr(g.coordinates) + '</coordinates></LineString>';
      } else if (g.type === 'Polygon') {
        geomXml = '<Polygon><outerBoundaryIs><LinearRing>' +
          '<coordinates>' + coordStr(g.coordinates[0]) +
          '</coordinates></LinearRing></outerBoundaryIs></Polygon>';
      }
      return '<Placemark><name>' + name + '</name>' + geomXml +
        '</Placemark>';
    });
    return '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' +
      '<name>' + escXml(fc.name || 'WhiskyBoss GIS') + '</name>' +
      placemarks.join('\n') + '</Document></kml>';
  }

  /* ---------------- 序列化與 VFS 存檔 ---------------- */

  function serialize(map) {
    if (!map) return null;
    return JSON.stringify({
      format: 'kavalan-gis-map',
      version: 1,
      savedAt: nowIso(),
      map: deepClone(map)
    }, null, 2);
  }
  function deserialize(json) {
    var data = json;
    if (typeof json === 'string') {
      try { data = JSON.parse(json); }
      catch (e) { return null; }
    }
    if (!data) return null;
    var raw = data.format === 'kavalan-gis-map' ? data.map : data;
    if (!raw || !Array.isArray(raw.layers)) return null;
    var map = createMap(raw.name || '未命名地圖', {
      id: raw.id, center: raw.center, zoom: raw.zoom
    });
    map.meta = deepClone(raw.meta || map.meta);
    raw.layers.forEach(function (rawLayer) {
      var layer = addLayer(map, {
        name: rawLayer.name, type: rawLayer.type,
        color: rawLayer.color, visible: rawLayer.visible,
        opacity: rawLayer.opacity
      });
      if (rawLayer.id) layer.id = rawLayer.id;
      (rawLayer.features || []).forEach(function (f) {
        if (f && f.geometry) {
          addFeature(map, layer.id, repairGeometry(f.geometry),
            deepClone(f.properties || {}));
          var added = layer.features[layer.features.length - 1];
          if (added && f.id) added.id = f.id;
        }
      });
    });
    return map;
  }
  function vfsAvailable() {
    return !!(KOS.fs && typeof KOS.fs.writeFile === 'function');
  }
  // 存入 VFS（guarded：無 KOS.fs 時回傳 false，不拋錯）。
  function saveMapToVFS(map, path) {
    if (!map || !path || !vfsAvailable()) return false;
    try {
      var text = serialize(map);
      var result = KOS.fs.writeFile(path, text);
      return result !== false;
    } catch (e) { return false; }
  }
  function loadMapFromVFS(path) {
    if (!path || !KOS.fs || typeof KOS.fs.readFile !== 'function') {
      return null;
    }
    try {
      var content = KOS.fs.readFile(path);
      var text = typeof content === 'string' ? content :
        (content && content.content);
      if (!text) return null;
      return deserialize(text);
    } catch (e) { return null; }
  }
  function saveGeoJSONToVFS(mapOrLayer, path) {
    if (!path || !vfsAvailable()) return false;
    try {
      return KOS.fs.writeFile(path,
        exportGeoJSONString(mapOrLayer)) !== false;
    } catch (e) { return false; }
  }
  function loadGeoJSONFromVFS(map, path, layerName) {
    if (!map || !path || !KOS.fs ||
        typeof KOS.fs.readFile !== 'function') return null;
    try {
      var content = KOS.fs.readFile(path);
      var text = typeof content === 'string' ? content :
        (content && content.content);
      if (!text) return null;
      return importGeoJSON(map, text, layerName);
    } catch (e) { return null; }
  }
  // localStorage 備援（經 KOS.storage，guarded）。
  function saveMapToStorage(map, key) {
    if (!map || !KOS.storage ||
        typeof KOS.storage.set !== 'function') return false;
    try {
      KOS.storage.set(key || 'gis:map', serialize(map));
      return true;
    } catch (e) { return false; }
  }
  function loadMapFromStorage(key) {
    if (!KOS.storage || typeof KOS.storage.get !== 'function') return null;
    try {
      var text = KOS.storage.get(key || 'gis:map');
      return text ? deserialize(text) : null;
    } catch (e) { return null; }
  }

  /* ---------------- 路網與路徑規劃 ---------------- */
  // nodes: [{id, lon, lat, name}]；edges: [{from, to, speedKmh?, name?,
  //   oneWay?, distanceKm?}]。權重預設 haversine 直線距離（示意）。

  function buildRoadGraph(nodes, edges) {
    var nodeMap = {};
    var nodeList = [];
    (nodes || []).forEach(function (n) {
      var coord = toCoord(n);
      if (!coord) return;
      var node = {
        id: n.id !== undefined ? n.id : nextId('node'),
        lon: coord[0], lat: coord[1],
        name: n.name || String(n.id)
      };
      nodeMap[node.id] = node;
      nodeList.push(node);
    });
    var adjacency = {};
    nodeList.forEach(function (n) { adjacency[n.id] = []; });
    var edgeList = [];
    (edges || []).forEach(function (e) {
      var from = nodeMap[e.from];
      var to = nodeMap[e.to];
      if (!from || !to) return;
      var dist = isNum(e.distanceKm) ? e.distanceKm :
        haversineKm([from.lon, from.lat], [to.lon, to.lat]);
      var speed = isNum(e.speedKmh) && e.speedKmh > 0 ?
        e.speedKmh : 60;
      var edge = {
        from: e.from, to: e.to,
        name: e.name || '',
        distanceKm: dist,
        speedKmh: speed,
        timeMin: dist / speed * 60,
        oneWay: !!e.oneWay
      };
      edgeList.push(edge);
      adjacency[e.from].push({
        to: e.to, distanceKm: dist, speedKmh: speed,
        timeMin: edge.timeMin, name: edge.name
      });
      if (!e.oneWay) {
        adjacency[e.to].push({
          to: e.from, distanceKm: dist, speedKmh: speed,
          timeMin: edge.timeMin, name: edge.name
        });
      }
    });
    return {
      nodes: nodeList,
      nodeMap: nodeMap,
      edges: edgeList,
      adjacency: adjacency,
      示意: '距離為節點間直線距離近似，非實際道路里程'
    };
  }
  function graphNode(graph, id) {
    return graph && graph.nodeMap ? graph.nodeMap[id] || null : null;
  }
  // 最近節點：回傳 {node, distanceKm, id} 或 null。
  function nearestNode(graph, lon, lat) {
    var p = isNum(lon) ? [lon, lat] : toCoord(lon);
    if (!graph || !p || !graph.nodes.length) return null;
    var best = null, bestDist = Infinity;
    graph.nodes.forEach(function (n) {
      var d = haversineKm(p, [n.lon, n.lat]);
      if (d < bestDist) { bestDist = d; best = n; }
    });
    return { node: best, id: best.id, distanceKm: bestDist };
  }
  function nearestNodes(graph, lon, lat, k) {
    var p = isNum(lon) ? [lon, lat] : toCoord(lon);
    if (!graph || !p) return [];
    return graph.nodes.map(function (n) {
      return { node: n, id: n.id,
        distanceKm: haversineKm(p, [n.lon, n.lat]) };
    }).sort(function (a, b) {
      return a.distanceKm - b.distanceKm;
    }).slice(0, k || 5);
  }
  // 簡易二元堆積優先佇列（Dijkstra / A* 共用）。
  function createMinHeap() {
    var items = [];
    function swap(i, j) {
      var t = items[i]; items[i] = items[j]; items[j] = t;
    }
    return {
      size: function () { return items.length; },
      push: function (priority, value) {
        items.push({ priority: priority, value: value });
        var i = items.length - 1;
        while (i > 0) {
          var parent = (i - 1) >> 1;
          if (items[parent].priority <= items[i].priority) break;
          swap(parent, i);
          i = parent;
        }
      },
      pop: function () {
        if (!items.length) return null;
        var top = items[0];
        var last = items.pop();
        if (items.length) {
          items[0] = last;
          var i = 0;
          for (;;) {
            var left = i * 2 + 1, right = left + 1, smallest = i;
            if (left < items.length &&
                items[left].priority < items[smallest].priority) {
              smallest = left;
            }
            if (right < items.length &&
                items[right].priority < items[smallest].priority) {
              smallest = right;
            }
            if (smallest === i) break;
            swap(i, smallest);
            i = smallest;
          }
        }
        return top;
      }
    };
  }
  function reconstructRoute(graph, prev, startId, endId, costKey) {
    if (startId !== endId && !prev[endId]) return null;
    var path = [];
    var cur = endId;
    var guard = 0;
    while (cur !== undefined && cur !== null) {
      path.unshift(cur);
      if (cur === startId) break;
      cur = prev[cur] ? prev[cur].from : null;
      guard += 1;
      if (guard > graph.nodes.length + 5) return null;
    }
    if (path[0] !== startId) return null;
    var distanceKm = 0, timeMin = 0;
    var legs = [];
    for (var i = 1; i < path.length; i++) {
      var step = prev[path[i]];
      distanceKm += step.distanceKm;
      timeMin += step.timeMin;
      legs.push({
        from: path[i - 1], to: path[i],
        fromName: graph.nodeMap[path[i - 1]].name,
        toName: graph.nodeMap[path[i]].name,
        roadName: step.name || '',
        distanceKm: step.distanceKm,
        timeMin: step.timeMin,
        bearingDeg: bearingDeg(
          [graph.nodeMap[path[i - 1]].lon,
            graph.nodeMap[path[i - 1]].lat],
          [graph.nodeMap[path[i]].lon, graph.nodeMap[path[i]].lat])
      });
    }
    return {
      path: path,
      nodeNames: path.map(function (id) {
        return graph.nodeMap[id].name;
      }),
      distanceKm: distanceKm,
      timeMin: timeMin,
      legs: legs,
      costKey: costKey || 'distanceKm',
      geometry: {
        type: 'LineString',
        coordinates: path.map(function (id) {
          var n = graph.nodeMap[id];
          return [n.lon, n.lat];
        })
      }
    };
  }
  // A*：啟發函式為直線距離（或以最高速換算的時間下界）。
  // options: {cost: 'distance'|'time', maxSpeedKmh}
  function routeAStar(graph, startId, endId, options) {
    if (!graph || !graph.nodeMap[startId] || !graph.nodeMap[endId]) {
      return null;
    }
    var opts = options || {};
    var costKey = opts.cost === 'time' ? 'timeMin' : 'distanceKm';
    var goal = graph.nodeMap[endId];
    var maxSpeed = opts.maxSpeedKmh || 110;
    function heuristic(id) {
      var n = graph.nodeMap[id];
      var d = haversineKm([n.lon, n.lat], [goal.lon, goal.lat]);
      return costKey === 'timeMin' ? d / maxSpeed * 60 : d;
    }
    var gScore = {};
    var prev = {};
    var closed = {};
    gScore[startId] = 0;
    var heap = createMinHeap();
    heap.push(heuristic(startId), startId);
    var visited = 0;
    while (heap.size()) {
      var current = heap.pop().value;
      if (closed[current]) continue;
      closed[current] = true;
      visited += 1;
      if (current === endId) break;
      var neighbors = graph.adjacency[current] || [];
      for (var i = 0; i < neighbors.length; i++) {
        var edge = neighbors[i];
        var tentative = gScore[current] + edge[costKey];
        if (gScore[edge.to] === undefined ||
            tentative < gScore[edge.to]) {
          gScore[edge.to] = tentative;
          prev[edge.to] = {
            from: current,
            distanceKm: edge.distanceKm,
            timeMin: edge.timeMin,
            name: edge.name
          };
          heap.push(tentative + heuristic(edge.to), edge.to);
        }
      }
    }
    if (gScore[endId] === undefined) return null;
    var route = reconstructRoute(graph, prev, startId, endId, costKey);
    if (route) {
      route.algorithm = 'A*';
      route.visitedCount = visited;
    }
    return route;
  }
  // Dijkstra（全圖或至終點），供與 A* 對照。
  function routeDijkstra(graph, startId, endId, options) {
    if (!graph || !graph.nodeMap[startId]) return null;
    var opts = options || {};
    var costKey = opts.cost === 'time' ? 'timeMin' : 'distanceKm';
    var dist = {};
    var prev = {};
    var closed = {};
    dist[startId] = 0;
    var heap = createMinHeap();
    heap.push(0, startId);
    var visited = 0;
    while (heap.size()) {
      var entry = heap.pop();
      var current = entry.value;
      if (closed[current]) continue;
      if (entry.priority > dist[current]) continue;
      closed[current] = true;
      visited += 1;
      if (endId !== undefined && current === endId) break;
      var neighbors = graph.adjacency[current] || [];
      for (var i = 0; i < neighbors.length; i++) {
        var edge = neighbors[i];
        var tentative = dist[current] + edge[costKey];
        if (dist[edge.to] === undefined || tentative < dist[edge.to]) {
          dist[edge.to] = tentative;
          prev[edge.to] = {
            from: current,
            distanceKm: edge.distanceKm,
            timeMin: edge.timeMin,
            name: edge.name
          };
          heap.push(tentative, edge.to);
        }
      }
    }
    if (endId === undefined || endId === null) {
      return { distances: dist, previous: prev, visitedCount: visited,
        costKey: costKey };
    }
    if (dist[endId] === undefined) return null;
    var route = reconstructRoute(graph, prev, startId, endId, costKey);
    if (route) {
      route.algorithm = 'Dijkstra';
      route.visitedCount = visited;
    }
    return route;
  }
  // 兩座標間路線：吸附最近節點後 A*。
  function routeBetweenCoords(graph, fromPt, toPt, options) {
    var start = nearestNode(graph, fromPt);
    var end = nearestNode(graph, toPt);
    if (!start || !end) return null;
    var route = routeAStar(graph, start.id, end.id, options);
    if (!route) return null;
    route.accessKm = start.distanceKm + end.distanceKm;
    route.startNode = start.node;
    route.endNode = end.node;
    return route;
  }
  // 多停靠點路線（依序串接）。
  function routeVia(graph, stopIds, options) {
    if (!graph || !Array.isArray(stopIds) || stopIds.length < 2) {
      return null;
    }
    var fullPath = [];
    var totalDist = 0, totalTime = 0;
    var legs = [];
    for (var i = 1; i < stopIds.length; i++) {
      var seg = routeAStar(graph, stopIds[i - 1], stopIds[i], options);
      if (!seg) return null;
      totalDist += seg.distanceKm;
      totalTime += seg.timeMin;
      legs = legs.concat(seg.legs);
      if (i === 1) fullPath = seg.path.slice();
      else fullPath = fullPath.concat(seg.path.slice(1));
    }
    return {
      path: fullPath,
      nodeNames: fullPath.map(function (id) {
        return graph.nodeMap[id].name;
      }),
      distanceKm: totalDist,
      timeMin: totalTime,
      legs: legs,
      geometry: {
        type: 'LineString',
        coordinates: fullPath.map(function (id) {
          var n = graph.nodeMap[id];
          return [n.lon, n.lat];
        })
      }
    };
  }
  // 可達範圍（等時圈示意）：預算內可達節點 + 其凸包。
  function reachableWithin(graph, startId, budget, options) {
    var opts = options || {};
    var costKey = opts.cost === 'time' ? 'timeMin' : 'distanceKm';
    var result = routeDijkstra(graph, startId, null, opts);
    if (!result) return null;
    var reachable = [];
    Object.keys(result.distances).forEach(function (id) {
      if (result.distances[id] <= budget) {
        var n = graph.nodeMap[id];
        reachable.push({ node: n, id: id,
          cost: result.distances[id] });
      }
    });
    reachable.sort(function (a, b) { return a.cost - b.cost; });
    var hull = reachable.length >= 3 ?
      convexHull(reachable.map(function (r) {
        return [r.node.lon, r.node.lat];
      })) : null;
    return {
      startId: startId,
      budget: budget,
      costKey: costKey,
      reachable: reachable,
      count: reachable.length,
      hull: hull,
      示意: '凸包為可達範圍示意，非真實等時圈'
    };
  }
  // 最近鄰 + 2-opt 巡迴排序（TSP 近似，示意）。
  function orderStopsNearest(graph, startId, stopIds) {
    if (!graph || !graph.nodeMap[startId]) return null;
    var remaining = (stopIds || []).filter(function (id) {
      return graph.nodeMap[id] && id !== startId;
    });
    var order = [startId];
    var current = startId;
    while (remaining.length) {
      var bestIdx = -1, bestDist = Infinity;
      remaining.forEach(function (id, i) {
        var route = routeAStar(graph, current, id);
        var d = route ? route.distanceKm : Infinity;
        if (d < bestDist) { bestDist = d; bestIdx = i; }
      });
      if (bestIdx < 0 || !isFinite(bestDist)) break;
      current = remaining.splice(bestIdx, 1)[0];
      order.push(current);
    }
    // 2-opt 改進（以直線距離估計段成本）。
    function straight(a, b) {
      var na = graph.nodeMap[a], nb = graph.nodeMap[b];
      return haversineKm([na.lon, na.lat], [nb.lon, nb.lat]);
    }
    var improved = true;
    var guard = 0;
    while (improved && guard < 50) {
      improved = false;
      guard += 1;
      for (var i = 1; i < order.length - 1; i++) {
        for (var j = i + 1; j < order.length; j++) {
          var before = straight(order[i - 1], order[i]) +
            (j + 1 < order.length ? straight(order[j], order[j + 1]) : 0);
          var after = straight(order[i - 1], order[j]) +
            (j + 1 < order.length ? straight(order[i], order[j + 1]) : 0);
          if (after < before - EPS) {
            var segment = order.slice(i, j + 1).reverse();
            order = order.slice(0, i).concat(segment)
              .concat(order.slice(j + 1));
            improved = true;
          }
        }
      }
    }
    var route = routeVia(graph, order);
    return {
      order: order,
      route: route,
      distanceKm: route ? route.distanceKm : NaN,
      timeMin: route ? route.timeMin : NaN
    };
  }
  // 圖連通性與基本統計。
  function graphStats(graph) {
    if (!graph) return null;
    var degrees = graph.nodes.map(function (n) {
      return (graph.adjacency[n.id] || []).length;
    });
    var totalEdgeKm = graph.edges.reduce(function (s, e) {
      return s + e.distanceKm;
    }, 0);
    // 連通分量（BFS，忽略方向）。
    var undirected = {};
    graph.nodes.forEach(function (n) { undirected[n.id] = []; });
    graph.edges.forEach(function (e) {
      undirected[e.from].push(e.to);
      undirected[e.to].push(e.from);
    });
    var seen = {};
    var components = 0;
    graph.nodes.forEach(function (n) {
      if (seen[n.id]) return;
      components += 1;
      var queue = [n.id];
      seen[n.id] = true;
      while (queue.length) {
        var cur = queue.pop();
        undirected[cur].forEach(function (nb) {
          if (!seen[nb]) { seen[nb] = true; queue.push(nb); }
        });
      }
    });
    return {
      nodeCount: graph.nodes.length,
      edgeCount: graph.edges.length,
      totalEdgeKm: totalEdgeKm,
      meanDegree: degrees.length ?
        degrees.reduce(function (a, b) { return a + b; }, 0) /
        degrees.length : 0,
      maxDegree: degrees.length ? Math.max.apply(null, degrees) : 0,
      isolatedNodes: degrees.filter(function (d) { return d === 0; }).length,
      components: components
    };
  }
  // 路線轉中文逐段說明。
  function describeRoute(route) {
    if (!route) return '無可行路線';
    var lines = [];
    lines.push('全程約 ' + route.distanceKm.toFixed(1) + ' 公里，' +
      '估計 ' + Math.round(route.timeMin) + ' 分鐘（示意）。');
    route.legs.forEach(function (leg, i) {
      lines.push((i + 1) + '. ' + leg.fromName + ' → ' + leg.toName +
        (leg.roadName ? '（' + leg.roadName + '）' : '') + '，' +
        compassPoint(leg.bearingDeg) + '向 ' +
        leg.distanceKm.toFixed(1) + ' 公里');
    });
    return lines.join('\n');
  }
  function formatDuration(timeMin) {
    if (!isNum(timeMin)) return '—';
    var total = Math.round(timeMin);
    var h = Math.floor(total / 60);
    var m = total % 60;
    if (h === 0) return m + ' 分鐘';
    return h + ' 小時 ' + m + ' 分鐘';
  }
  function formatDistance(km) {
    if (!isNum(km)) return '—';
    if (km < 1) return Math.round(km * 1000) + ' 公尺';
    return km.toFixed(km < 10 ? 2 : 1) + ' 公里';
  }

  /* ---------------- 範例資料（全部示意） ---------------- */
  // 以下座標為手繪近似，僅供教學與介面示範：
  // 非官方邊界、非測量成果、人口為概略示意值。

  var SAMPLE_NOTE = '示意資料：手繪近似，非官方邊界／非即時統計';

  // 台灣本島海岸線近似（順時針，70+ 點）。
  function taiwanCoastline() {
    var ring = [
      [121.74, 25.16], [121.82, 25.13], [121.90, 25.06], [121.96, 24.98],
      [122.00, 24.88], [121.96, 24.78], [121.90, 24.68], [121.86, 24.55],
      [121.84, 24.42], [121.83, 24.32], [121.82, 24.22], [121.80, 24.12],
      [121.74, 24.05], [121.68, 23.99], [121.62, 23.95], [121.58, 23.86],
      [121.54, 23.74], [121.50, 23.62], [121.46, 23.50], [121.42, 23.38],
      [121.40, 23.26], [121.36, 23.14], [121.32, 23.02], [121.27, 22.92],
      [121.22, 22.82], [121.18, 22.72], [121.14, 22.62], [121.10, 22.52],
      [121.04, 22.42], [120.98, 22.32], [120.94, 22.20], [120.90, 22.08],
      [120.88, 21.98], [120.86, 21.90], [120.80, 21.90], [120.74, 21.95],
      [120.68, 22.03], [120.62, 22.14], [120.56, 22.26], [120.50, 22.38],
      [120.42, 22.48], [120.34, 22.56], [120.26, 22.64], [120.19, 22.74],
      [120.14, 22.86], [120.11, 22.98], [120.09, 23.10], [120.08, 23.22],
      [120.10, 23.34], [120.13, 23.46], [120.16, 23.58], [120.18, 23.70],
      [120.22, 23.82], [120.27, 23.93], [120.34, 24.03], [120.43, 24.12],
      [120.52, 24.20], [120.61, 24.29], [120.69, 24.39], [120.77, 24.50],
      [120.86, 24.61], [120.94, 24.72], [121.03, 24.82], [121.12, 24.91],
      [121.21, 24.98], [121.30, 25.05], [121.38, 25.12], [121.44, 25.19],
      [121.50, 25.25], [121.57, 25.29], [121.64, 25.28], [121.69, 25.23],
      [121.72, 25.19]
    ];
    ring.push(ring[0].slice());
    return { type: 'Polygon', coordinates: [ring] };
  }
  // 主要城市／縣市中心近似座標與人口示意（萬人，概略）。
  function sampleCities() {
    var rows = [
      ['taipei', '臺北市', 121.565, 25.033, 250, '北部'],
      ['newtaipei', '新北市', 121.465, 25.012, 400, '北部'],
      ['keelung', '基隆市', 121.740, 25.128, 36, '北部'],
      ['taoyuan', '桃園市', 121.301, 24.993, 230, '北部'],
      ['hsinchu-city', '新竹市', 120.968, 24.804, 45, '北部'],
      ['hsinchu-county', '新竹縣', 121.125, 24.838, 58, '北部'],
      ['yilan', '宜蘭縣', 121.754, 24.702, 45, '東部'],
      ['miaoli', '苗栗縣', 120.820, 24.565, 54, '中部'],
      ['taichung', '臺中市', 120.673, 24.148, 282, '中部'],
      ['changhua', '彰化縣', 120.562, 24.052, 125, '中部'],
      ['nantou', '南投縣', 120.987, 23.960, 48, '中部'],
      ['yunlin', '雲林縣', 120.431, 23.709, 67, '中部'],
      ['chiayi-city', '嘉義市', 120.449, 23.480, 26, '南部'],
      ['chiayi-county', '嘉義縣', 120.574, 23.452, 49, '南部'],
      ['tainan', '臺南市', 120.227, 22.999, 185, '南部'],
      ['kaohsiung', '高雄市', 120.312, 22.620, 273, '南部'],
      ['pingtung', '屏東縣', 120.488, 22.672, 81, '南部'],
      ['taitung', '臺東縣', 121.144, 22.758, 21, '東部'],
      ['hualien', '花蓮縣', 121.601, 23.974, 32, '東部'],
      ['penghu', '澎湖縣', 119.579, 23.571, 11, '離島'],
      ['kinmen', '金門縣', 118.318, 24.437, 14, '離島'],
      ['lienchiang', '連江縣', 119.950, 26.160, 1.4, '離島']
    ];
    return rows.map(function (r) {
      return {
        id: r[0], name: r[1], lon: r[2], lat: r[3],
        populationWan: r[4],
        population: Math.round(r[4] * 10000),
        region: r[5],
        示意: SAMPLE_NOTE
      };
    });
  }
  function sampleCityById(id) {
    var cities = sampleCities();
    for (var i = 0; i < cities.length; i++) {
      if (cities[i].id === id) return cities[i];
    }
    return null;
  }
  // 主要河川近似流路（上游 -> 出海口，示意）。
  function sampleRivers() {
    var rows = [
      ['淡水河', [[121.45, 24.85], [121.50, 24.95], [121.52, 25.05],
        [121.48, 25.13], [121.44, 25.18]]],
      ['蘭陽溪', [[121.45, 24.55], [121.60, 24.62], [121.72, 24.68],
        [121.82, 24.72]]],
      ['大甲溪', [[121.25, 24.35], [121.05, 24.28], [120.85, 24.30],
        [120.65, 24.35], [120.50, 24.38]]],
      ['濁水溪', [[121.05, 23.85], [120.85, 23.82], [120.65, 23.80],
        [120.45, 23.82], [120.25, 23.85], [120.16, 23.86]]],
      ['曾文溪', [[120.75, 23.30], [120.55, 23.22], [120.38, 23.15],
        [120.20, 23.08], [120.09, 23.05]]],
      ['高屏溪', [[120.75, 22.85], [120.60, 22.72], [120.48, 22.60],
        [120.42, 22.48], [120.40, 22.38]]],
      ['秀姑巒溪', [[121.15, 23.45], [121.28, 23.42], [121.40, 23.40],
        [121.48, 23.42]]],
      ['卑南溪', [[121.00, 22.85], [121.08, 22.80], [121.15, 22.76],
        [121.18, 22.74]]]
    ];
    return rows.map(function (r) {
      return {
        name: r[0],
        geometry: { type: 'LineString', coordinates: r[1] },
        lengthKm: roundTo(lineLengthKm(r[1]), 1),
        示意: SAMPLE_NOTE
      };
    });
  }
  // 主要山峰近似（示意高度）。
  function samplePeaks() {
    var rows = [
      ['玉山', 120.957, 23.470, 3952],
      ['雪山', 121.232, 24.385, 3886],
      ['秀姑巒山', 121.057, 23.496, 3825],
      ['南湖大山', 121.439, 24.365, 3742],
      ['中央尖山', 121.425, 24.299, 3705],
      ['奇萊主山', 121.326, 24.084, 3560],
      ['合歡山', 121.272, 24.143, 3417],
      ['大霸尖山', 121.258, 24.461, 3492],
      ['北大武山', 120.762, 22.627, 3092],
      ['陽明山', 121.547, 25.170, 1120]
    ];
    return rows.map(function (r) {
      return { name: r[0], lon: r[1], lat: r[2],
        elevationM: r[3], 示意: SAMPLE_NOTE };
    });
  }
  // 區域分區示意多邊形（非行政邊界）。
  function sampleZones() {
    var rows = [
      ['北部示意區', [[120.80, 24.55], [122.02, 24.55], [122.02, 25.32],
        [120.80, 25.32]]],
      ['中部示意區', [[120.05, 23.55], [121.35, 23.55], [121.35, 24.55],
        [120.05, 24.55]]],
      ['南部示意區', [[120.00, 21.85], [121.05, 21.85], [121.05, 23.55],
        [120.00, 23.55]]],
      ['東部示意區', [[121.05, 22.35], [122.02, 22.35], [122.02, 24.55],
        [121.35, 24.55], [121.35, 23.55], [121.05, 23.55]]]
    ];
    return rows.map(function (r) {
      var ring = closeRing(r[1]);
      return {
        name: r[0],
        geometry: { type: 'Polygon', coordinates: [ring] },
        areaKm2: roundTo(polygonAreaKm2([ring]), 1),
        示意: '區域劃分示意，非行政邊界'
      };
    });
  }
  // 城市間道路邊（示意路網：西部走廊＋東部走廊＋橫貫連結）。
  function sampleRoadEdges() {
    var pairs = [
      ['keelung', 'taipei', '國道1號示意', 90],
      ['taipei', 'newtaipei', '市區道路示意', 50],
      ['newtaipei', 'taoyuan', '國道1號示意', 100],
      ['taoyuan', 'hsinchu-county', '國道1號示意', 100],
      ['hsinchu-county', 'hsinchu-city', '省道示意', 70],
      ['hsinchu-city', 'miaoli', '國道1號示意', 100],
      ['miaoli', 'taichung', '國道1號示意', 100],
      ['taichung', 'changhua', '國道1號示意', 100],
      ['changhua', 'yunlin', '國道1號示意', 100],
      ['yunlin', 'chiayi-county', '國道1號示意', 100],
      ['chiayi-county', 'chiayi-city', '省道示意', 60],
      ['chiayi-city', 'tainan', '國道1號示意', 100],
      ['tainan', 'kaohsiung', '國道1號示意', 100],
      ['kaohsiung', 'pingtung', '國道3號示意', 90],
      ['taipei', 'yilan', '國道5號示意', 80],
      ['yilan', 'hualien', '蘇花公路示意', 50],
      ['hualien', 'taitung', '台11線示意', 60],
      ['taitung', 'pingtung', '南迴公路示意', 50],
      ['taichung', 'nantou', '國道6號示意', 80],
      ['nantou', 'chiayi-county', '省道示意', 50],
      ['nantou', 'hualien', '中橫示意', 40],
      ['changhua', 'nantou', '省道示意', 60],
      ['hsinchu-county', 'yilan', '北橫示意', 40],
      ['kaohsiung', 'taitung', '南橫示意', 40],
      ['taoyuan', 'taipei', '國道2號示意', 90],
      ['miaoli', 'hsinchu-county', '省道示意', 60],
      ['yunlin', 'nantou', '省道示意', 50],
      ['pingtung', 'tainan', '省道示意', 70]
    ];
    return pairs.map(function (p) {
      return { from: p[0], to: p[1], name: p[2], speedKmh: p[3] };
    });
  }
  function sampleRoadNetwork() {
    var cities = sampleCities().filter(function (c) {
      return c.region !== '離島';
    });
    var nodes = cities.map(function (c) {
      return { id: c.id, lon: c.lon, lat: c.lat, name: c.name };
    });
    var graph = buildRoadGraph(nodes, sampleRoadEdges());
    graph.示意 = '城市節點直線連結示意，非實際道路線形與里程';
    return graph;
  }
  // 依距離自動連邊（近鄰圖），供自訂節點使用。
  function connectNearNodes(nodes, maxDistanceKm, maxNeighbors) {
    var edges = [];
    var seen = {};
    (nodes || []).forEach(function (n) {
      var candidates = (nodes || []).filter(function (m) {
        return m.id !== n.id;
      }).map(function (m) {
        return { node: m,
          distanceKm: haversineKm([n.lon, n.lat], [m.lon, m.lat]) };
      }).filter(function (c) {
        return c.distanceKm <= (maxDistanceKm || 80);
      }).sort(function (a, b) {
        return a.distanceKm - b.distanceKm;
      }).slice(0, maxNeighbors || 3);
      candidates.forEach(function (c) {
        var key = [n.id, c.node.id].sort().join('|');
        if (seen[key]) return;
        seen[key] = true;
        edges.push({ from: n.id, to: c.node.id,
          name: '近鄰連結示意', speedKmh: 60 });
      });
    });
    return edges;
  }
  // 示範地圖：海岸線＋城市＋河川＋道路＋分區＋山峰。
  function demoMap() {
    var map = createMap('台灣示意地圖', {
      center: { lon: 120.95, lat: 23.7 }, zoom: 8,
      note: SAMPLE_NOTE
    });
    var coastLayer = addLayer(map, '海岸線（示意）', 'polygon', '#7fb3d5');
    addFeature(map, coastLayer.id, taiwanCoastline(), {
      name: '台灣本島（示意）', 示意: SAMPLE_NOTE
    });
    var zoneLayer = addLayer(map, '區域分區（示意）', 'polygon', '#f5cba7');
    sampleZones().forEach(function (zone) {
      addFeature(map, zoneLayer.id, zone.geometry, {
        name: zone.name, areaKm2: zone.areaKm2, 示意: zone.示意
      });
    });
    var riverLayer = addLayer(map, '河川（示意）', 'line', '#2e86c1');
    sampleRivers().forEach(function (river) {
      addFeature(map, riverLayer.id, river.geometry, {
        name: river.name, lengthKm: river.lengthKm, 示意: SAMPLE_NOTE
      });
    });
    var roadLayer = addLayer(map, '道路（示意）', 'line', '#b03a2e');
    var graph = sampleRoadNetwork();
    graph.edges.forEach(function (edge) {
      var a = graph.nodeMap[edge.from];
      var b = graph.nodeMap[edge.to];
      addLineFeature(map, roadLayer.id,
        [[a.lon, a.lat], [b.lon, b.lat]], {
          name: edge.name,
          from: a.name, to: b.name,
          distanceKm: roundTo(edge.distanceKm, 1),
          speedKmh: edge.speedKmh,
          示意: SAMPLE_NOTE
        });
    });
    var cityLayer = addLayer(map, '城市（示意）', 'point', '#e67e22');
    sampleCities().forEach(function (city) {
      addPointFeature(map, cityLayer.id, city.lon, city.lat, {
        name: city.name,
        cityId: city.id,
        population: city.population,
        populationWan: city.populationWan,
        region: city.region,
        示意: SAMPLE_NOTE
      });
    });
    var peakLayer = addLayer(map, '山峰（示意）', 'point', '#6c3483');
    peakLayer.visible = false;
    samplePeaks().forEach(function (peak) {
      addPointFeature(map, peakLayer.id, peak.lon, peak.lat, {
        name: peak.name, elevationM: peak.elevationM,
        示意: SAMPLE_NOTE
      });
    });
    map.meta.sampleData = true;
    map.meta.示意 = SAMPLE_NOTE;
    return map;
  }
  // 空白台灣圖幅（僅海岸線底圖）。
  function taiwanBaseMap(name) {
    var map = createMap(name || '台灣底圖（示意）', {
      center: { lon: 120.95, lat: 23.7 }, zoom: 8
    });
    var layer = addLayer(map, '海岸線（示意）', 'polygon', '#aed6f1');
    addFeature(map, layer.id, taiwanCoastline(), {
      name: '台灣本島（示意）', 示意: SAMPLE_NOTE
    });
    return map;
  }

  /* ---------------- 分級與專題分析 ---------------- */

  function numericValues(values) {
    return (values || []).filter(isNum).slice()
      .sort(function (a, b) { return a - b; });
  }
  function valueStats(values) {
    var vals = numericValues(values);
    if (!vals.length) return null;
    var sum = vals.reduce(function (a, b) { return a + b; }, 0);
    var mean = sum / vals.length;
    var variance = vals.reduce(function (s, v) {
      return s + (v - mean) * (v - mean);
    }, 0) / vals.length;
    function quantile(q) {
      var pos = (vals.length - 1) * q;
      var base = Math.floor(pos);
      var rest = pos - base;
      if (vals[base + 1] !== undefined) {
        return vals[base] + rest * (vals[base + 1] - vals[base]);
      }
      return vals[base];
    }
    return {
      count: vals.length,
      min: vals[0],
      max: vals[vals.length - 1],
      sum: sum,
      mean: mean,
      median: quantile(0.5),
      q1: quantile(0.25),
      q3: quantile(0.75),
      stdDev: Math.sqrt(variance),
      variance: variance
    };
  }
  // 等距分級斷點（回傳 k+1 個邊界值）。
  function equalIntervalBreaks(values, k) {
    var vals = numericValues(values);
    var classes = Math.max(1, Math.floor(k || 5));
    if (!vals.length) return [];
    var min = vals[0], max = vals[vals.length - 1];
    if (min === max) return [min, max];
    var breaks = [];
    for (var i = 0; i <= classes; i++) {
      breaks.push(min + (max - min) * i / classes);
    }
    return breaks;
  }
  // 分位數分級斷點（每級筆數接近相等）。
  function quantileBreaks(values, k) {
    var vals = numericValues(values);
    var classes = Math.max(1, Math.floor(k || 5));
    if (!vals.length) return [];
    var breaks = [vals[0]];
    for (var i = 1; i < classes; i++) {
      var pos = (vals.length - 1) * i / classes;
      var base = Math.floor(pos);
      var rest = pos - base;
      var v = vals[base + 1] !== undefined ?
        vals[base] + rest * (vals[base + 1] - vals[base]) : vals[base];
      breaks.push(v);
    }
    breaks.push(vals[vals.length - 1]);
    return breaks;
  }
  // Jenks 自然斷點（動態規劃精確版，n 過大時先抽樣至 300）。
  function jenksBreaks(values, k) {
    var vals = numericValues(values);
    var classes = Math.max(1, Math.floor(k || 5));
    if (!vals.length) return [];
    if (vals.length <= classes) {
      var uniq = [];
      vals.forEach(function (v) {
        if (uniq.indexOf(v) < 0) uniq.push(v);
      });
      return [uniq[0]].concat(uniq.slice(1)).concat(
        [uniq[uniq.length - 1]]);
    }
    var data = vals;
    if (data.length > 300) {
      var sampled = [];
      var step = data.length / 300;
      for (var s = 0; s < 300; s++) {
        sampled.push(data[Math.floor(s * step)]);
      }
      sampled.push(data[data.length - 1]);
      data = sampled;
    }
    var n = data.length;
    // 前綴和與平方和，快速計算區間變異。
    var prefix = [0], prefixSq = [0];
    data.forEach(function (v, i) {
      prefix.push(prefix[i] + v);
      prefixSq.push(prefixSq[i] + v * v);
    });
    function ssd(from, to) { // [from, to) 的離差平方和
      var count = to - from;
      if (count <= 0) return 0;
      var sum = prefix[to] - prefix[from];
      var sumSq = prefixSq[to] - prefixSq[from];
      return sumSq - sum * sum / count;
    }
    var INF = Infinity;
    var dp = [];
    var cut = [];
    for (var c = 0; c <= classes; c++) {
      dp.push(new Array(n + 1).fill(INF));
      cut.push(new Array(n + 1).fill(0));
    }
    dp[0][0] = 0;
    for (var cls = 1; cls <= classes; cls++) {
      for (var end = cls; end <= n; end++) {
        for (var start = cls - 1; start < end; start++) {
          if (dp[cls - 1][start] === INF) continue;
          var cost = dp[cls - 1][start] + ssd(start, end);
          if (cost < dp[cls][end]) {
            dp[cls][end] = cost;
            cut[cls][end] = start;
          }
        }
      }
    }
    var breaks = [data[0]];
    var boundaries = [];
    var endIdx = n;
    for (var cc = classes; cc >= 2; cc--) {
      var startIdx = cut[cc][endIdx];
      boundaries.unshift(data[startIdx]);
      endIdx = startIdx;
    }
    breaks = breaks.concat(boundaries);
    breaks.push(data[n - 1]);
    return breaks;
  }
  // 標準差分級斷點。
  function stdDevBreaks(values, k) {
    var stats = valueStats(values);
    if (!stats) return [];
    var classes = Math.max(1, Math.floor(k || 5));
    var breaks = [stats.min];
    var half = Math.floor(classes / 2);
    for (var i = -half; i <= half; i++) {
      var v = stats.mean + i * stats.stdDev;
      if (v > stats.min && v < stats.max) breaks.push(v);
    }
    breaks.push(stats.max);
    return breaks.sort(function (a, b) { return a - b; })
      .filter(function (v, idx, arr) {
        return idx === 0 || v > arr[idx - 1];
      });
  }
  // choroplethBreaks(values, k, method)
  // method: 'equal' | 'quantile' | 'jenks' | 'stddev'
  function choroplethBreaks(values, k, method) {
    switch (method) {
      case 'quantile': return quantileBreaks(values, k);
      case 'jenks': return jenksBreaks(values, k);
      case 'stddev': return stdDevBreaks(values, k);
      case 'equal': default: return equalIntervalBreaks(values, k);
    }
  }
  // classify(value, breaks) -> 級別索引（0 起）；超出範圍夾至兩端。
  function classify(value, breaks) {
    if (!isNum(value) || !Array.isArray(breaks) || breaks.length < 2) {
      return -1;
    }
    if (value <= breaks[0]) return 0;
    if (value >= breaks[breaks.length - 1]) return breaks.length - 2;
    for (var i = 1; i < breaks.length - 1; i++) {
      if (value <= breaks[i]) return i - 1;
    }
    return breaks.length - 2;
  }
  function classCounts(values, breaks) {
    var counts = new Array(Math.max(0, breaks.length - 1)).fill(0);
    (values || []).forEach(function (v) {
      var idx = classify(v, breaks);
      if (idx >= 0) counts[idx] += 1;
    });
    return counts;
  }
  function classLabels(breaks, digits, unit) {
    var d = digits === undefined ? 1 : digits;
    var labels = [];
    for (var i = 0; i < breaks.length - 1; i++) {
      labels.push(breaks[i].toFixed(d) + ' – ' +
        breaks[i + 1].toFixed(d) + (unit || ''));
    }
    return labels;
  }
  // 色階產生：兩色線性內插（hex）。
  function hexToRgb(hex) {
    var m = String(hex).replace('#', '');
    if (m.length === 3) {
      m = m.split('').map(function (ch) { return ch + ch; }).join('');
    }
    var num = parseInt(m, 16);
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
  }
  function rgbToHex(rgb) {
    return '#' + rgb.map(function (v) {
      var s = clamp(Math.round(v), 0, 255).toString(16);
      return s.length === 1 ? '0' + s : s;
    }).join('');
  }
  function colorRamp(fromHex, toHex, steps) {
    var a = hexToRgb(fromHex), b = hexToRgb(toHex);
    var n = Math.max(2, steps || 5);
    var out = [];
    for (var i = 0; i < n; i++) {
      var t = n === 1 ? 0 : i / (n - 1);
      out.push(rgbToHex([
        lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)
      ]));
    }
    return out;
  }
  var CHOROPLETH_PALETTES = {
    綠色: ['#e5f5e0', '#a1d99b', '#41ab5d', '#238b45', '#005a32'],
    藍色: ['#eff3ff', '#bdd7e7', '#6baed6', '#3182bd', '#08519c'],
    橘色: ['#feedde', '#fdbe85', '#fd8d3c', '#e6550d', '#a63603'],
    紅色: ['#fee5d9', '#fcae91', '#fb6a4a', '#de2d26', '#a50f15'],
    紫色: ['#f2f0f7', '#cbc9e2', '#9e9ac8', '#756bb1', '#54278f']
  };
  function paletteColor(paletteName, classIndex, classCount) {
    var palette = CHOROPLETH_PALETTES[paletteName] ||
      CHOROPLETH_PALETTES['綠色'];
    if (classCount <= 1) return palette[palette.length - 1];
    var pos = classIndex / (classCount - 1) * (palette.length - 1);
    var lo = Math.floor(pos), hi = Math.ceil(pos);
    if (lo === hi) return palette[lo];
    var a = hexToRgb(palette[lo]), b = hexToRgb(palette[hi]);
    var t = pos - lo;
    return rgbToHex([lerp(a[0], b[0], t), lerp(a[1], b[1], t),
      lerp(a[2], b[2], t)]);
  }
  // 為圖層要素依屬性分級著色，回傳 {breaks, counts, assignments}。
  function choroplethLayer(layer, valueKey, options) {
    var opts = options || {};
    if (!layer) return null;
    var values = layer.features.map(function (f) {
      return f.properties ? f.properties[valueKey] : undefined;
    }).filter(isNum);
    var breaks = choroplethBreaks(values, opts.classes || 5,
      opts.method || 'jenks');
    var classCount = Math.max(1, breaks.length - 1);
    var assignments = layer.features.map(function (f) {
      var v = f.properties ? f.properties[valueKey] : undefined;
      var idx = isNum(v) ? classify(v, breaks) : -1;
      return {
        featureId: f.id,
        value: v,
        classIndex: idx,
        color: idx >= 0 ?
          paletteColor(opts.palette || '綠色', idx, classCount) :
          '#cccccc'
      };
    });
    return {
      valueKey: valueKey,
      method: opts.method || 'jenks',
      breaks: breaks,
      labels: classLabels(breaks, opts.digits, opts.unit),
      counts: classCounts(values, breaks),
      assignments: assignments
    };
  }
  // 密度：densityPerKm2(count, areaKm2) 或 densityPerKm2(feature, key)
  function densityPerKm2(countOrFeature, areaOrKey) {
    if (isNum(countOrFeature) && isNum(areaOrKey)) {
      return areaOrKey > 0 ? countOrFeature / areaOrKey : NaN;
    }
    var feature = countOrFeature;
    var key = areaOrKey || 'population';
    if (!feature || !feature.geometry) return NaN;
    var area = geometryAreaKm2(feature.geometry);
    var value = feature.properties ? feature.properties[key] : undefined;
    if (!isNum(value) || area <= 0) return NaN;
    return value / area;
  }
  // 緩衝覆蓋估計：半徑內城市人口加總（城市點示意）。
  function populationWithinRadius(centerPt, radiusKm, cities) {
    var center = toCoord(centerPt);
    var list = cities || sampleCities();
    if (!center) return null;
    var inside = list.map(function (city) {
      var coord = toCoord(city);
      var props = city.properties || city;
      return {
        city: city,
        name: props.name || city.name,
        distanceKm: coord ? haversineKm(center, coord) : Infinity,
        population: isNum(props.population) ? props.population : 0
      };
    }).filter(function (row) {
      return row.distanceKm <= radiusKm;
    }).sort(function (a, b) { return a.distanceKm - b.distanceKm; });
    var totalPop = inside.reduce(function (s, r) {
      return s + r.population;
    }, 0);
    var area = PI * radiusKm * radiusKm;
    return {
      center: center,
      radiusKm: radiusKm,
      cities: inside,
      cityCount: inside.length,
      population: totalPop,
      areaKm2: area,
      densityPerKm2: area > 0 ? totalPop / area : NaN,
      示意: '以城市中心點是否落入半徑估計，非人口分布模型'
    };
  }
  function bufferCoverage(centerPt, radiusKm, cities) {
    return populationWithinRadius(centerPt, radiusKm, cities);
  }
  // 服務覆蓋率：多個設施點半徑聯集覆蓋的城市人口比例（示意）。
  function serviceCoverage(facilityPoints, radiusKm, cities) {
    var list = cities || sampleCities();
    var facilities = (facilityPoints || []).map(toCoord)
      .filter(Boolean);
    var covered = [], uncovered = [];
    var coveredPop = 0, totalPop = 0;
    list.forEach(function (city) {
      var coord = toCoord(city);
      var pop = isNum(city.population) ? city.population : 0;
      totalPop += pop;
      var nearest = Infinity;
      facilities.forEach(function (f) {
        var d = haversineKm(coord, f);
        if (d < nearest) nearest = d;
      });
      var row = { city: city, name: city.name,
        nearestKm: nearest, population: pop };
      if (nearest <= radiusKm) {
        covered.push(row);
        coveredPop += pop;
      } else uncovered.push(row);
    });
    return {
      facilityCount: facilities.length,
      radiusKm: radiusKm,
      covered: covered,
      uncovered: uncovered,
      coveredPopulation: coveredPop,
      totalPopulation: totalPop,
      coverageRatio: totalPop > 0 ? coveredPop / totalPop : 0,
      示意: '以城市中心點估計覆蓋，非實際服務範圍'
    };
  }
  // IDW 反距離權重內插：samples = [{lon,lat,value}]。
  function idwInterpolate(samples, pt, power) {
    var p = toCoord(pt);
    if (!p || !samples || !samples.length) return NaN;
    var pow = power === undefined ? 2 : power;
    var numerator = 0, denominator = 0;
    for (var i = 0; i < samples.length; i++) {
      var s = samples[i];
      var coord = toCoord(s);
      var value = isNum(s.value) ? s.value :
        (s.properties && isNum(s.properties.value) ?
          s.properties.value : NaN);
      if (!coord || !isNum(value)) continue;
      var d = haversineKm(p, coord);
      if (d < 1e-6) return value;
      var w = 1 / Math.pow(d, pow);
      numerator += w * value;
      denominator += w;
    }
    return denominator > 0 ? numerator / denominator : NaN;
  }
  // IDW 網格（供熱力圖／等值面示意）。
  function idwGrid(samples, bbox, cols, rows, power) {
    var bb = normalizeBBox(bbox);
    if (!bb) return null;
    var nx = cols || 20, ny = rows || 20;
    var grid = [];
    var min = Infinity, max = -Infinity;
    for (var r = 0; r < ny; r++) {
      var row = [];
      var lat = lerp(bb.maxLat, bb.minLat, ny === 1 ? 0 : r / (ny - 1));
      for (var c = 0; c < nx; c++) {
        var lon = lerp(bb.minLon, bb.maxLon, nx === 1 ? 0 : c / (nx - 1));
        var v = idwInterpolate(samples, [lon, lat], power);
        row.push(v);
        if (isNum(v)) {
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }
      grid.push(row);
    }
    return { bbox: bb, cols: nx, rows: ny, grid: grid,
      min: min, max: max };
  }
  // 核密度估計（Gaussian kernel，單位：點/km²，示意）。
  function kernelDensityAt(points, pt, bandwidthKm) {
    var p = toCoord(pt);
    var pts = toLineCoords(points);
    if (!p || !pts || !pts.length) return NaN;
    var h = bandwidthKm || 10;
    var sum = 0;
    pts.forEach(function (q) {
      var d = haversineKm(p, q);
      var u = d / h;
      sum += Math.exp(-0.5 * u * u);
    });
    return sum / (pts.length * 2 * PI * h * h);
  }
  function kernelDensityGrid(points, bbox, cols, rows, bandwidthKm) {
    var bb = normalizeBBox(bbox);
    if (!bb) return null;
    var nx = cols || 24, ny = rows || 24;
    var grid = [];
    var max = 0;
    for (var r = 0; r < ny; r++) {
      var row = [];
      var lat = lerp(bb.maxLat, bb.minLat, ny === 1 ? 0 : r / (ny - 1));
      for (var c = 0; c < nx; c++) {
        var lon = lerp(bb.minLon, bb.maxLon, nx === 1 ? 0 : c / (nx - 1));
        var v = kernelDensityAt(points, [lon, lat], bandwidthKm);
        row.push(v);
        if (v > max) max = v;
      }
      grid.push(row);
    }
    return { bbox: bb, cols: nx, rows: ny, grid: grid, max: max,
      bandwidthKm: bandwidthKm || 10 };
  }
  // 熱點格網統計：bbox 切格計數。
  function gridCounts(points, bbox, cols, rows) {
    var bb = normalizeBBox(bbox);
    var pts = toLineCoords(points) || [];
    if (!bb) return null;
    var nx = cols || 10, ny = rows || 10;
    var grid = [];
    for (var r = 0; r < ny; r++) {
      grid.push(new Array(nx).fill(0));
    }
    var inside = 0;
    pts.forEach(function (p) {
      if (!bboxContainsPoint(bb, p)) return;
      inside += 1;
      var c = Math.min(nx - 1, Math.floor(
        (p[0] - bb.minLon) / (bb.maxLon - bb.minLon) * nx));
      var r2 = Math.min(ny - 1, Math.floor(
        (bb.maxLat - p[1]) / (bb.maxLat - bb.minLat) * ny));
      grid[r2][c] += 1;
    });
    var max = 0;
    grid.forEach(function (row) {
      row.forEach(function (v) { if (v > max) max = v; });
    });
    return { bbox: bb, cols: nx, rows: ny, grid: grid,
      max: max, insideCount: inside, totalCount: pts.length };
  }
  // Moran's I 空間自相關（以距離門檻定義鄰居，教學示意）。
  function moransI(samples, thresholdKm) {
    var pts = (samples || []).filter(function (s) {
      return toCoord(s) && isNum(s.value);
    });
    if (pts.length < 3) return null;
    var threshold = thresholdKm || 50;
    var mean = pts.reduce(function (s, p) { return s + p.value; }, 0) /
      pts.length;
    var numerator = 0, denominator = 0, weightSum = 0;
    pts.forEach(function (p) {
      denominator += (p.value - mean) * (p.value - mean);
    });
    for (var i = 0; i < pts.length; i++) {
      for (var j = 0; j < pts.length; j++) {
        if (i === j) continue;
        var d = haversineKm(toCoord(pts[i]), toCoord(pts[j]));
        var w = d <= threshold ? 1 : 0;
        if (!w) continue;
        weightSum += w;
        numerator += w * (pts[i].value - mean) * (pts[j].value - mean);
      }
    }
    if (denominator < EPS || weightSum === 0) return null;
    var value = (pts.length / weightSum) * (numerator / denominator);
    return {
      value: value,
      count: pts.length,
      thresholdKm: threshold,
      interpretation: value > 0.1 ? '正空間自相關（相似值聚集）' :
        (value < -0.1 ? '負空間自相關（相異值相鄰）' : '接近隨機'),
      示意: '教學示意，未做顯著性檢定'
    };
  }

  /* ---------------- 圖磚數學（不抓取外部圖磚） ---------------- */

  // 經緯度 -> XYZ 圖磚座標 {x, y, z}（Web Mercator）。
  function lonLatToTile(lon, lat, zoom) {
    var p = isNum(lon) ? [lon, lat] : toCoord(lon);
    var z = isNum(lon) ? zoom : lat;
    if (!p || !isNum(z)) return null;
    var n = Math.pow(2, z);
    var la = clamp(p[1], -85.05112878, 85.05112878) * DEG;
    var x = Math.floor((p[0] + 180) / 360 * n);
    var y = Math.floor((1 - Math.log(Math.tan(la) +
      1 / Math.cos(la)) / PI) / 2 * n);
    return {
      x: clamp(x, 0, n - 1),
      y: clamp(y, 0, n - 1),
      z: z
    };
  }
  // 圖磚西北角經緯度。
  function tileToLonLat(x, y, zoom) {
    var tile = (x && typeof x === 'object') ? x :
      { x: x, y: y, z: zoom };
    var n = Math.pow(2, tile.z);
    var lon = tile.x / n * 360 - 180;
    var latRad = Math.atan(Math.sinh(PI * (1 - 2 * tile.y / n)));
    return [lon, latRad * RAD];
  }
  // 圖磚涵蓋 bbox：tileBBox(x, y, z) 或 tileBBox({x,y,z})。
  function tileBBox(x, y, zoom) {
    var tile = (x && typeof x === 'object') ? x :
      { x: x, y: y, z: zoom };
    var nw = tileToLonLat(tile.x, tile.y, tile.z);
    var se = tileToLonLat(tile.x + 1, tile.y + 1, tile.z);
    return {
      minLon: nw[0], minLat: se[1],
      maxLon: se[0], maxLat: nw[1]
    };
  }
  function tileParent(tile) {
    if (!tile || tile.z <= 0) return null;
    return { x: Math.floor(tile.x / 2), y: Math.floor(tile.y / 2),
      z: tile.z - 1 };
  }
  function tileChildren(tile) {
    if (!tile) return [];
    return [
      { x: tile.x * 2, y: tile.y * 2, z: tile.z + 1 },
      { x: tile.x * 2 + 1, y: tile.y * 2, z: tile.z + 1 },
      { x: tile.x * 2, y: tile.y * 2 + 1, z: tile.z + 1 },
      { x: tile.x * 2 + 1, y: tile.y * 2 + 1, z: tile.z + 1 }
    ];
  }
  function tileNeighbors(tile) {
    if (!tile) return [];
    var n = Math.pow(2, tile.z);
    var out = [];
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        var x = tile.x + dx, y = tile.y + dy;
        if (x < 0 || y < 0 || x >= n || y >= n) continue;
        out.push({ x: x, y: y, z: tile.z });
      }
    }
    return out;
  }
  // bbox 在某 zoom 下涵蓋的圖磚清單（上限保護）。
  function tilesForBBox(bbox, zoom, maxTiles) {
    var bb = normalizeBBox(bbox);
    if (!bb || !isNum(zoom)) return [];
    var nw = lonLatToTile(bb.minLon, bb.maxLat, zoom);
    var se = lonLatToTile(bb.maxLon, bb.minLat, zoom);
    var limit = maxTiles || 4096;
    var out = [];
    for (var y = nw.y; y <= se.y; y++) {
      for (var x = nw.x; x <= se.x; x++) {
        out.push({ x: x, y: y, z: zoom });
        if (out.length >= limit) return out;
      }
    }
    return out;
  }
  function tileQuadkey(tile) {
    if (!tile) return '';
    var key = '';
    for (var i = tile.z; i > 0; i--) {
      var digit = 0;
      var mask = 1 << (i - 1);
      if (tile.x & mask) digit += 1;
      if (tile.y & mask) digit += 2;
      key += String(digit);
    }
    return key;
  }
  function quadkeyToTile(quadkey) {
    var x = 0, y = 0;
    var z = String(quadkey || '').length;
    for (var i = 0; i < z; i++) {
      var mask = 1 << (z - i - 1);
      var digit = parseInt(quadkey[i], 10);
      if (digit & 1) x |= mask;
      if (digit & 2) y |= mask;
    }
    return { x: x, y: y, z: z };
  }
  // 比例尺：zoom 與緯度下的地面解析度與概略比例尺分母。
  function scaleDenominator(lat, zoom, dpi) {
    var mpp = metersPerPixel(lat, zoom);
    var pixelsPerMeter = (dpi || 96) / 0.0254;
    return mpp * pixelsPerMeter;
  }
  function niceScaleBar(lat, zoom, targetPx) {
    var mpp = metersPerPixel(lat, zoom);
    var targetMeters = mpp * (targetPx || 100);
    var candidates = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000,
      10000, 20000, 50000, 100000, 200000, 500000];
    var chosen = candidates[0];
    candidates.forEach(function (c) {
      if (c <= targetMeters) chosen = c;
    });
    return {
      meters: chosen,
      label: chosen >= 1000 ? (chosen / 1000) + ' 公里' : chosen + ' 公尺',
      widthPx: chosen / mpp
    };
  }
  // 經緯線網（graticule）產生：回傳線段清單供繪製。
  function graticule(bbox, stepDegrees) {
    var bb = normalizeBBox(bbox);
    if (!bb) return [];
    var step = stepDegrees || 1;
    var lines = [];
    var startLon = Math.ceil(bb.minLon / step) * step;
    for (var lon = startLon; lon <= bb.maxLon; lon += step) {
      lines.push({
        kind: 'meridian', value: roundTo(lon, 6),
        coordinates: [[lon, bb.minLat], [lon, bb.maxLat]],
        label: formatDMS(lon, false)
      });
    }
    var startLat = Math.ceil(bb.minLat / step) * step;
    for (var lat = startLat; lat <= bb.maxLat; lat += step) {
      lines.push({
        kind: 'parallel', value: roundTo(lat, 6),
        coordinates: [[bb.minLon, lat], [bb.maxLon, lat]],
        label: formatDMS(lat, true)
      });
    }
    return lines;
  }
  function suggestGraticuleStep(zoom) {
    if (zoom <= 5) return 10;
    if (zoom <= 7) return 5;
    if (zoom <= 9) return 1;
    if (zoom <= 11) return 0.5;
    if (zoom <= 13) return 0.1;
    return 0.05;
  }

  /* ---------------- UTM 座標換算（WGS84） ---------------- */

  function utmZone(lon) {
    return clamp(Math.floor((lon + 180) / 6) + 1, 1, 60);
  }
  // 經緯度 -> UTM {zone, hemisphere, easting, northing}（公尺）。
  function lonLatToUTM(lon, lat) {
    var p = isNum(lon) ? [lon, lat] : toCoord(lon);
    if (!p) return null;
    var a = 6378137.0;
    var f = 1 / 298.257223563;
    var k0 = 0.9996;
    var e2 = f * (2 - f);
    var ep2 = e2 / (1 - e2);
    var zone = utmZone(p[0]);
    var lon0 = (zone - 1) * 6 - 180 + 3;
    var la = p[1] * DEG;
    var dLon = (p[0] - lon0) * DEG;
    var sinLa = Math.sin(la), cosLa = Math.cos(la), tanLa = Math.tan(la);
    var n = a / Math.sqrt(1 - e2 * sinLa * sinLa);
    var t = tanLa * tanLa;
    var c = ep2 * cosLa * cosLa;
    var aa = cosLa * dLon;
    var m = a * ((1 - e2 / 4 - 3 * e2 * e2 / 64 -
        5 * e2 * e2 * e2 / 256) * la -
      (3 * e2 / 8 + 3 * e2 * e2 / 32 + 45 * e2 * e2 * e2 / 1024) *
        Math.sin(2 * la) +
      (15 * e2 * e2 / 256 + 45 * e2 * e2 * e2 / 1024) *
        Math.sin(4 * la) -
      (35 * e2 * e2 * e2 / 3072) * Math.sin(6 * la));
    var easting = k0 * n * (aa + (1 - t + c) * aa * aa * aa / 6 +
      (5 - 18 * t + t * t + 72 * c - 58 * ep2) *
      Math.pow(aa, 5) / 120) + 500000;
    var northing = k0 * (m + n * tanLa * (aa * aa / 2 +
      (5 - t + 9 * c + 4 * c * c) * Math.pow(aa, 4) / 24 +
      (61 - 58 * t + t * t + 600 * c - 330 * ep2) *
      Math.pow(aa, 6) / 720));
    if (p[1] < 0) northing += 10000000;
    return {
      zone: zone,
      hemisphere: p[1] >= 0 ? 'N' : 'S',
      easting: easting,
      northing: northing
    };
  }
  function utmToLonLat(zone, hemisphere, easting, northing) {
    var a = 6378137.0;
    var f = 1 / 298.257223563;
    var k0 = 0.9996;
    var e2 = f * (2 - f);
    var ep2 = e2 / (1 - e2);
    var x = easting - 500000;
    var y = hemisphere === 'S' ? northing - 10000000 : northing;
    var m = y / k0;
    var mu = m / (a * (1 - e2 / 4 - 3 * e2 * e2 / 64 -
      5 * e2 * e2 * e2 / 256));
    var e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
    var j1 = 3 * e1 / 2 - 27 * Math.pow(e1, 3) / 32;
    var j2 = 21 * e1 * e1 / 16 - 55 * Math.pow(e1, 4) / 32;
    var j3 = 151 * Math.pow(e1, 3) / 96;
    var j4 = 1097 * Math.pow(e1, 4) / 512;
    var fp = mu + j1 * Math.sin(2 * mu) + j2 * Math.sin(4 * mu) +
      j3 * Math.sin(6 * mu) + j4 * Math.sin(8 * mu);
    var sinFp = Math.sin(fp), cosFp = Math.cos(fp), tanFp = Math.tan(fp);
    var c1 = ep2 * cosFp * cosFp;
    var t1 = tanFp * tanFp;
    var n1 = a / Math.sqrt(1 - e2 * sinFp * sinFp);
    var r1 = a * (1 - e2) / Math.pow(1 - e2 * sinFp * sinFp, 1.5);
    var d = x / (n1 * k0);
    var lat = fp - (n1 * tanFp / r1) * (d * d / 2 -
      (5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * ep2) *
      Math.pow(d, 4) / 24 +
      (61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * ep2 -
      3 * c1 * c1) * Math.pow(d, 6) / 720);
    var lon0 = (zone - 1) * 6 - 180 + 3;
    var lon = lon0 + ((d - (1 + 2 * t1 + c1) * Math.pow(d, 3) / 6 +
      (5 - 2 * c1 + 28 * t1 - 8 * c1 * c1 + 8 * ep2 + 24 * t1 * t1) *
      Math.pow(d, 5) / 120) / cosFp) * RAD;
    return [normalizeLon(lon), lat * RAD];
  }

  /* ---------------- 量測工具（純邏輯狀態） ---------------- */

  function createMeasure(mode) {
    return {
      mode: mode === 'area' ? 'area' : 'distance',
      points: [],
      addPoint: function (pt) {
        var c = toCoord(pt);
        if (c) this.points.push(c);
        return this.result();
      },
      undo: function () {
        this.points.pop();
        return this.result();
      },
      clear: function () {
        this.points = [];
        return this.result();
      },
      result: function () {
        if (this.mode === 'area') {
          var ring = this.points.length >= 3 ?
            closeRing(this.points) : null;
          return {
            mode: 'area',
            pointCount: this.points.length,
            areaKm2: ring ? polygonAreaKm2([ring]) : 0,
            perimeterKm: ring ? ringPerimeterKm(ring) : 0,
            points: deepClone(this.points)
          };
        }
        var segments = [];
        for (var i = 1; i < this.points.length; i++) {
          segments.push({
            from: this.points[i - 1].slice(),
            to: this.points[i].slice(),
            distanceKm: haversineKm(this.points[i - 1], this.points[i]),
            bearingDeg: bearingDeg(this.points[i - 1], this.points[i])
          });
        }
        return {
          mode: 'distance',
          pointCount: this.points.length,
          totalKm: lineLengthKm(this.points),
          segments: segments,
          points: deepClone(this.points)
        };
      }
    };
  }
  // 兩點量測摘要。
  function measureBetween(a, b) {
    var ca = toCoord(a), cb = toCoord(b);
    if (!ca || !cb) return null;
    var dist = haversineKm(ca, cb);
    var bearing = bearingDeg(ca, cb);
    return {
      from: ca, to: cb,
      distanceKm: dist,
      distanceText: formatDistance(dist),
      bearingDeg: bearing,
      compass: compassPoint(bearing),
      midpoint: midpoint(ca, cb)
    };
  }

  /* ---------------- 報告產生 ---------------- */

  function layerReportText(layer) {
    var stats = layerStats(layer);
    if (!stats) return '（無圖層）';
    var lines = [];
    lines.push('圖層：' + stats.name + '（' + stats.featureCount +
      ' 個要素）');
    var geomText = Object.keys(stats.byGeometry).map(function (k) {
      return k + '×' + stats.byGeometry[k];
    }).join('、');
    if (geomText) lines.push('幾何組成：' + geomText);
    if (stats.totalLengthKm > 0) {
      lines.push('總長度：' + stats.totalLengthKm.toFixed(1) + ' 公里');
    }
    if (stats.totalAreaKm2 > 0) {
      lines.push('總面積：' + stats.totalAreaKm2.toFixed(1) +
        ' 平方公里');
    }
    if (stats.bbox) {
      lines.push('範圍：' + formatCoordZh(
        [stats.bbox.minLon, stats.bbox.minLat]) + ' 至 ' +
        formatCoordZh([stats.bbox.maxLon, stats.bbox.maxLat]));
    }
    Object.keys(stats.numericFields).forEach(function (k) {
      var f = stats.numericFields[k];
      lines.push('欄位 ' + k + '：最小 ' + roundTo(f.min, 2) +
        '、平均 ' + roundTo(f.mean, 2) + '、最大 ' +
        roundTo(f.max, 2) + '、總和 ' + roundTo(f.sum, 2));
    });
    return lines.join('\n');
  }
  function mapReportText(map) {
    if (!map) return '（無地圖）';
    var summary = mapSummary(map);
    var lines = [];
    lines.push('地圖：' + summary.name);
    lines.push('中心：' + formatCoordZh(
      [summary.center.lon, summary.center.lat]) +
      '，縮放層級 ' + summary.zoom);
    lines.push('圖層 ' + summary.layerCount + ' 個、要素 ' +
      summary.featureCount + ' 個');
    map.layers.forEach(function (layer) {
      lines.push('');
      lines.push(layerReportText(layer));
    });
    lines.push('');
    lines.push('註：範例資料為示意，非官方邊界或即時統計。');
    return lines.join('\n');
  }
  // 要素資訊卡文字（供 UI 彈出視窗）。
  function featureInfoText(feature, layer) {
    if (!feature) return '（無要素）';
    var lines = [];
    var props = feature.properties || {};
    lines.push(props.name || props.名稱 || feature.id);
    if (layer) lines.push('圖層：' + layer.name);
    var g = feature.geometry || {};
    lines.push('幾何：' + (g.type || '未知'));
    var c = centroid(g);
    if (c) lines.push('位置：' + formatCoordZh(c));
    var len = geometryLengthKm(g);
    if (len > 0) lines.push('長度／周長：' + formatDistance(len));
    var area = geometryAreaKm2(g);
    if (area > 0) {
      lines.push('面積：' + area.toFixed(2) + ' 平方公里');
    }
    Object.keys(props).forEach(function (k) {
      if (k === 'name' || k.charAt(0) === '_') return;
      lines.push(k + '：' + props[k]);
    });
    return lines.join('\n');
  }

  /* ---------------- 匯出 ---------------- */

  KOS.pro.gis = {
    version: '1.0.0',
    EARTH_R_KM: EARTH_R_KM,
    TAIWAN_CENTER: deepClone(TAIWAN_CENTER),
    LAYER_TYPES: LAYER_TYPES.slice(),
    GEOMETRY_TYPES: GEOMETRY_TYPES.slice(),
    LAYER_COLORS: LAYER_COLORS.slice(),
    SAMPLE_NOTE: SAMPLE_NOTE,
    QUERY_OPS: QUERY_OPS.slice(),
    CHOROPLETH_PALETTES: deepClone(CHOROPLETH_PALETTES),

    // 座標與投影
    toCoord: toCoord,
    toLonLat: toLonLat,
    isValidCoord: isValidCoord,
    normalizeLon: normalizeLon,
    clampLat: clampLat,
    coordsEqual: coordsEqual,
    toLineCoords: toLineCoords,
    toPolygonRings: toPolygonRings,
    geometryOf: geometryOf,
    eachCoord: eachCoord,
    allCoords: allCoords,
    project: project,
    unproject: unproject,
    lonLatToMercator: lonLatToMercator,
    mercatorToLonLat: mercatorToLonLat,
    haversineKm: haversineKm,
    greatCircleKm: greatCircleKm,
    bearingDeg: bearingDeg,
    finalBearingDeg: finalBearingDeg,
    compassPoint: compassPoint,
    destinationPoint: destinationPoint,
    midpoint: midpoint,
    interpolateGreatCircle: interpolateGreatCircle,
    interpolateLinear: interpolateLinear,
    distancePointToSegmentKm: distancePointToSegmentKm,
    kmPerDegreeLat: kmPerDegreeLat,
    kmPerDegreeLon: kmPerDegreeLon,
    formatDMS: formatDMS,
    formatCoord: formatCoord,
    formatCoordZh: formatCoordZh,
    parseCoord: parseCoord,

    // BBox
    normalizeBBox: normalizeBBox,
    bboxFromCoords: bboxFromCoords,
    bboxUnion: bboxUnion,
    bboxIntersect: bboxIntersect,
    bboxContainsPoint: bboxContainsPoint,
    bboxIntersects: bboxIntersects,
    bboxCenter: bboxCenter,
    bboxWidthKm: bboxWidthKm,
    bboxHeightKm: bboxHeightKm,
    bboxAreaKm2: bboxAreaKm2,
    bboxExpandKm: bboxExpandKm,
    bboxExpandRatio: bboxExpandRatio,
    bboxToPolygon: bboxToPolygon,
    bboxToArray: bboxToArray,
    zoomForBBox: zoomForBBox,
    metersPerPixel: metersPerPixel,

    // 幾何
    segmentsIntersect: segmentsIntersect,
    segmentIntersection: segmentIntersection,
    ringIsClosed: ringIsClosed,
    closeRing: closeRing,
    openRing: openRing,
    ringSignedAreaDeg: ringSignedAreaDeg,
    ringIsCCW: ringIsCCW,
    orientRing: orientRing,
    normalizePolygonRings: normalizePolygonRings,
    ringAreaKm2: ringAreaKm2,
    polygonAreaKm2: polygonAreaKm2,
    polygonAreaSphericalKm2: polygonAreaSphericalKm2,
    lineLengthKm: lineLengthKm,
    ringPerimeterKm: ringPerimeterKm,
    polygonPerimeterKm: polygonPerimeterKm,
    geometryLengthKm: geometryLengthKm,
    geometryAreaKm2: geometryAreaKm2,
    cumulativeDistances: cumulativeDistances,
    pointAlongLine: pointAlongLine,
    pointAtFraction: pointAtFraction,
    lineBearings: lineBearings,
    lineTurnAngles: lineTurnAngles,
    sinuosity: sinuosity,
    pointInRing: pointInRing,
    pointInPolygon: pointInPolygon,
    pointInFeature: pointInFeature,
    distancePointToLineKm: distancePointToLineKm,
    distancePointToPolygonKm: distancePointToPolygonKm,
    distancePointToFeatureKm: distancePointToFeatureKm,
    centroid: centroid,
    meanCenter: meanCenter,
    lineCentroid: lineCentroid,
    polygonCentroid: polygonCentroid,
    poleOfInaccessibilityLite: poleOfInaccessibilityLite,
    weightedCenter: weightedCenter,
    standardDistanceKm: standardDistanceKm,

    // 緩衝與裁切
    bufferPoint: bufferPoint,
    bufferLine: bufferLine,
    bufferPolygon: bufferPolygon,
    bufferGeometry: bufferGeometry,
    bufferRing: bufferRing,
    clipRingSutherland: clipRingSutherland,
    intersectPolygons: intersectPolygons,
    intersectionAreaKm2: intersectionAreaKm2,
    polygonIntersects: polygonIntersects,
    polygonContains: polygonContains,
    lineIntersectsPolygon: lineIntersectsPolygon,
    linesIntersect: linesIntersect,
    lineIntersectionPoints: lineIntersectionPoints,
    geometryIntersects: geometryIntersects,
    clipLineToBBox: clipLineToBBox,
    clipPolygonToBBox: clipPolygonToBBox,
    convexHull: convexHull,
    simplifyLine: simplifyLine,
    simplifyPolygon: simplifyPolygon,
    smoothLine: smoothLine,
    densifyLine: densifyLine,
    splitLineAtDistance: splitLineAtDistance,
    reverseLine: reverseLine,
    minimumBoundingRectangle: minimumBoundingRectangle,
    ringSelfIntersects: ringSelfIntersects,
    validateGeometry: validateGeometry,
    repairGeometry: repairGeometry,
    translateGeometry: translateGeometry,
    rotateGeometry: rotateGeometry,
    scaleGeometry: scaleGeometry,
    snapPoint: snapPoint,

    // 地圖模型
    createMap: createMap,
    createLayer: createLayer,
    addLayer: addLayer,
    findLayer: findLayer,
    removeLayer: removeLayer,
    moveLayer: moveLayer,
    renameLayer: renameLayer,
    setLayerVisible: setLayerVisible,
    setLayerColor: setLayerColor,
    setLayerOpacity: setLayerOpacity,
    duplicateLayer: duplicateLayer,
    clearLayer: clearLayer,
    createFeature: createFeature,
    addFeature: addFeature,
    addPointFeature: addPointFeature,
    addLineFeature: addLineFeature,
    addPolygonFeature: addPolygonFeature,
    findFeature: findFeature,
    removeFeature: removeFeature,
    updateFeatureGeometry: updateFeatureGeometry,
    updateFeatureProperties: updateFeatureProperties,
    featureBBox: featureBBox,
    layerBBox: layerBBox,
    mapBBox: mapBBox,
    featuresInBBox: featuresInBBox,
    featuresAtPoint: featuresAtPoint,
    countFeatures: countFeatures,
    mapSummary: mapSummary,
    fitMapToContent: fitMapToContent,
    setMapView: setMapView,
    mergeLayers: mergeLayers,
    splitLayerByProperty: splitLayerByProperty,
    layerStats: layerStats,
    layerPropertyKeys: layerPropertyKeys,

    // 查詢
    compareValues: compareValues,
    queryByProperty: queryByProperty,
    queryByProperties: queryByProperties,
    parseQueryExpression: parseQueryExpression,
    queryByExpression: queryByExpression,
    searchFeatures: searchFeatures,
    nearestFeature: nearestFeature,
    nearestFeatures: nearestFeatures,
    featuresWithinRadius: featuresWithinRadius,
    spatialJoin: spatialJoin,
    spatialJoinSum: spatialJoinSum,
    locatePointInLayer: locatePointInLayer,
    layerIntersectionPairs: layerIntersectionPairs,
    bufferLayer: bufferLayer,
    clipLayerToPolygon: clipLayerToPolygon,
    dissolveByProperty: dissolveByProperty,
    buildGridIndex: buildGridIndex,
    nearestNeighborIndex: nearestNeighborIndex,

    // GeoJSON / 序列化 / VFS
    featureToGeoJSON: featureToGeoJSON,
    exportGeoJSON: exportGeoJSON,
    exportGeoJSONString: exportGeoJSONString,
    validateGeoJSON: validateGeoJSON,
    geometryLayerType: geometryLayerType,
    importGeoJSON: importGeoJSON,
    importCSVPoints: importCSVPoints,
    exportLayerCSV: exportLayerCSV,
    exportKML: exportKML,
    serialize: serialize,
    deserialize: deserialize,
    saveMapToVFS: saveMapToVFS,
    loadMapFromVFS: loadMapFromVFS,
    saveToVFS: saveMapToVFS,
    loadFromVFS: loadMapFromVFS,
    saveGeoJSONToVFS: saveGeoJSONToVFS,
    loadGeoJSONFromVFS: loadGeoJSONFromVFS,
    saveMapToStorage: saveMapToStorage,
    loadMapFromStorage: loadMapFromStorage,

    // 路網
    buildRoadGraph: buildRoadGraph,
    graphNode: graphNode,
    nearestNode: nearestNode,
    nearestNodes: nearestNodes,
    createMinHeap: createMinHeap,
    routeAStar: routeAStar,
    routeDijkstra: routeDijkstra,
    dijkstra: routeDijkstra,
    routeBetweenCoords: routeBetweenCoords,
    routeVia: routeVia,
    reachableWithin: reachableWithin,
    orderStopsNearest: orderStopsNearest,
    graphStats: graphStats,
    describeRoute: describeRoute,
    formatDuration: formatDuration,
    formatDistance: formatDistance,

    // 範例資料（示意）
    taiwanCoastline: taiwanCoastline,
    sampleCities: sampleCities,
    sampleCityById: sampleCityById,
    sampleRivers: sampleRivers,
    samplePeaks: samplePeaks,
    sampleZones: sampleZones,
    sampleRoadEdges: sampleRoadEdges,
    sampleRoadNetwork: sampleRoadNetwork,
    connectNearNodes: connectNearNodes,
    demoMap: demoMap,
    taiwanBaseMap: taiwanBaseMap,

    // 分析
    valueStats: valueStats,
    equalIntervalBreaks: equalIntervalBreaks,
    quantileBreaks: quantileBreaks,
    jenksBreaks: jenksBreaks,
    stdDevBreaks: stdDevBreaks,
    choroplethBreaks: choroplethBreaks,
    classify: classify,
    classCounts: classCounts,
    classLabels: classLabels,
    hexToRgb: hexToRgb,
    rgbToHex: rgbToHex,
    colorRamp: colorRamp,
    paletteColor: paletteColor,
    choroplethLayer: choroplethLayer,
    densityPerKm2: densityPerKm2,
    populationWithinRadius: populationWithinRadius,
    bufferCoverage: bufferCoverage,
    serviceCoverage: serviceCoverage,
    idwInterpolate: idwInterpolate,
    idwGrid: idwGrid,
    kernelDensityAt: kernelDensityAt,
    kernelDensityGrid: kernelDensityGrid,
    gridCounts: gridCounts,
    moransI: moransI,

    // 圖磚與座標系統
    lonLatToTile: lonLatToTile,
    tileToLonLat: tileToLonLat,
    tileBBox: tileBBox,
    tileParent: tileParent,
    tileChildren: tileChildren,
    tileNeighbors: tileNeighbors,
    tilesForBBox: tilesForBBox,
    tileQuadkey: tileQuadkey,
    quadkeyToTile: quadkeyToTile,
    scaleDenominator: scaleDenominator,
    niceScaleBar: niceScaleBar,
    graticule: graticule,
    suggestGraticuleStep: suggestGraticuleStep,
    utmZone: utmZone,
    lonLatToUTM: lonLatToUTM,
    utmToLonLat: utmToLonLat,

    // 量測與報告
    createMeasure: createMeasure,
    measureBetween: measureBetween,
    layerReportText: layerReportText,
    mapReportText: mapReportText,
    featureInfoText: featureInfoText
  };
})();
