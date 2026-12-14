var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.pro = KOS.pro || {};
(function () {
  'use strict';

  /* ================================================================
     WhiskyBoss Pro — CAD 草圖核心 (pro-cad)
     純邏輯、零外部相依，可在 Node vm 以 { console } 載入；UI 另檔。
     座標系：右手平面座標，y 向上；長度單位預設 mm。
     角度慣例：實體欄位（arc / ellipse / dimension）一律用「度」，
     內部三角函數再轉弧度，避免 UI 與 DXF 之間反覆換算。
     求解器：Levenberg–Marquardt（數值 Jacobian + 正規方程），
     變數為自由點座標與圓/弧半徑、橢圓半軸；固定點不入變數向量。
     ================================================================ */

  var PI = Math.PI;
  var TAU = PI * 2;
  var DEG = PI / 180;
  var RAD = 180 / PI;
  var EPS = 1e-9;
  var GEOM_EPS = 1e-7;

  var shared = (KOS.pro && KOS.pro.shared) || null;

  /* ---------------- 基礎數值工具 ---------------- */

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function num(v, fallback) {
    return isNum(v) ? v : (fallback === undefined ? 0 : fallback);
  }

  function clamp(v, lo, hi) {
    if (lo > hi) { var t = lo; lo = hi; hi = t; }
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function almostEqual(a, b, tol) {
    return Math.abs(a - b) <= (tol === undefined ? 1e-6 : tol);
  }

  function sign(v) {
    if (v > 0) return 1;
    if (v < 0) return -1;
    return 0;
  }

  function roundTo(v, places) {
    var f = Math.pow(10, places === undefined ? 3 : places);
    return Math.round(v * f) / f;
  }

  // 去掉浮點尾巴：12.3400000001 -> "12.34"，整數不帶小數點。
  function fmtNum(v, places) {
    if (!isNum(v)) return '0';
    var p = places === undefined ? 3 : places;
    var s = v.toFixed(p);
    if (s.indexOf('.') >= 0) {
      s = s.replace(/0+$/, '').replace(/\.$/, '');
    }
    if (s === '-0') s = '0';
    return s;
  }

  function clone(obj) {
    if (obj === null || obj === undefined) return obj;
    return JSON.parse(JSON.stringify(obj));
  }

  function has(obj, key) {
    return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  }

  function keysOf(obj) {
    var out = [];
    if (!obj) return out;
    for (var k in obj) {
      if (has(obj, k)) out.push(k);
    }
    return out;
  }

  function escapeXml(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // DXF 圖層名不允許 < > / \ " : ; ? * | = ` 等字元，匯出時淨化。
  function sanitizeDxfName(s) {
    var out = String(s === undefined || s === null ? '0' : s)
      .replace(/[<>\/\\":;?*|=`]/g, '_')
      .trim();
    return out === '' ? '0' : out;
  }

  function sharedClamp(v, lo, hi) {
    if (shared && typeof shared.clamp === 'function') {
      try { return shared.clamp(v, lo, hi); } catch (e) { /* 落回本地實作 */ }
    }
    return clamp(v, lo, hi);
  }

  /* ---------------- 角度工具（度） ---------------- */

  // 正規化到 [0, 360)
  function normDeg(a) {
    a = num(a) % 360;
    if (a < 0) a += 360;
    return a;
  }

  // 正規化到 (-180, 180]，求角度殘差時用，避免跨越 ±180 跳變。
  function wrapDeg(a) {
    a = normDeg(a);
    if (a > 180) a -= 360;
    return a;
  }

  function angleDiffDeg(a, b) {
    return wrapDeg(a - b);
  }

  // 由 start 逆時針掃到 end 的角度量 [0, 360)；相同視為整圈 360。
  function sweepDeg(start, end) {
    var s = normDeg(end - start);
    return s === 0 ? 360 : s;
  }

  function degToRad(d) { return num(d) * DEG; }
  function radToDeg(r) { return num(r) * RAD; }

  /* ---------------- 二維向量（{x,y} 純物件） ---------------- */

  function vec(x, y) { return { x: num(x), y: num(y) }; }

  function vAdd(a, b) { return { x: a.x + b.x, y: a.y + b.y }; }
  function vSub(a, b) { return { x: a.x - b.x, y: a.y - b.y }; }
  function vScale(a, s) { return { x: a.x * s, y: a.y * s }; }
  function vNeg(a) { return { x: -a.x, y: -a.y }; }
  function vDot(a, b) { return a.x * b.x + a.y * b.y; }
  function vCross(a, b) { return a.x * b.y - a.y * b.x; }
  function vLen(a) { return Math.hypot(a.x, a.y); }
  function vLen2(a) { return a.x * a.x + a.y * a.y; }

  function vUnit(a) {
    var l = vLen(a);
    if (l < EPS) return { x: 0, y: 0 };
    return { x: a.x / l, y: a.y / l };
  }

  function vPerp(a) { return { x: -a.y, y: a.x }; }

  function vRotate(a, deg) {
    var r = degToRad(deg);
    var c = Math.cos(r);
    var s = Math.sin(r);
    return { x: a.x * c - a.y * s, y: a.x * s + a.y * c };
  }

  function vAngleDeg(a) {
    return normDeg(Math.atan2(a.y, a.x) * RAD);
  }

  function dist(a, b) {
    return Math.hypot(b.x - a.x, b.y - a.y);
  }

  function dist2(a, b) {
    var dx = b.x - a.x;
    var dy = b.y - a.y;
    return dx * dx + dy * dy;
  }

  function midpoint(a, b) {
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  function lerpPoint(a, b, t) {
    return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
  }

  function polar(cx, cy, r, deg) {
    var a = degToRad(deg);
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  }

  /* ---------------- 仿射矩陣 [a c e; b d f] ----------------
     點變換：x' = a*x + c*y + e，y' = b*x + d*y + f。          */

  function matIdentity() { return [1, 0, 0, 1, 0, 0]; }
  function matTranslate(dx, dy) { return [1, 0, 0, 1, num(dx), num(dy)]; }

  function matRotate(deg, cx, cy) {
    var r = degToRad(deg);
    var c = Math.cos(r);
    var s = Math.sin(r);
    cx = num(cx); cy = num(cy);
    return [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
  }

  function matScale(sx, sy, cx, cy) {
    if (sy === undefined) sy = sx;
    cx = num(cx); cy = num(cy);
    return [num(sx, 1), 0, 0, num(sy, 1), cx - num(sx, 1) * cx, cy - num(sy, 1) * cy];
  }

  // 對直線（過 p、方向角 deg）鏡射
  function matMirror(px, py, deg) {
    var r = degToRad(deg) * 2;
    var c = Math.cos(r);
    var s = Math.sin(r);
    px = num(px); py = num(py);
    return [c, s, s, -c, px - c * px - s * py, py - s * px + c * py];
  }

  function matMultiply(m, n) {
    // 回傳 m ∘ n（先套 n 再套 m）
    return [
      m[0] * n[0] + m[2] * n[1],
      m[1] * n[0] + m[3] * n[1],
      m[0] * n[2] + m[2] * n[3],
      m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4],
      m[1] * n[4] + m[3] * n[5] + m[5]
    ];
  }

  function matApply(m, p) {
    return {
      x: m[0] * p.x + m[2] * p.y + m[4],
      y: m[1] * p.x + m[3] * p.y + m[5]
    };
  }

  function matDet(m) {
    return m[0] * m[3] - m[2] * m[1];
  }

  function matInvert(m) {
    var det = matDet(m);
    if (Math.abs(det) < EPS) return null;
    var ia = m[3] / det;
    var ib = -m[1] / det;
    var ic = -m[2] / det;
    var id = m[0] / det;
    return [ia, ib, ic, id, -(ia * m[4] + ic * m[5]), -(ib * m[4] + id * m[5])];
  }

  // 判斷是否為相似變換（等比縮放+旋轉/鏡射），圓才能保持為圓。
  function matSimilarity(m) {
    var sx = Math.hypot(m[0], m[1]);
    var sy = Math.hypot(m[2], m[3]);
    var dot = m[0] * m[2] + m[1] * m[3];
    var similar = sx > EPS && Math.abs(sx - sy) <= 1e-9 * Math.max(sx, sy) &&
      Math.abs(dot) <= 1e-9 * sx * sy;
    return {
      similar: similar,
      scale: sx,
      scaleY: sy,
      rotationDeg: normDeg(Math.atan2(m[1], m[0]) * RAD),
      mirrored: matDet(m) < 0
    };
  }

  /* ---------------- 基本幾何查詢 ---------------- */

  // 點到無限直線的有號距離（左正右負，依 a->b 方向）
  function pointLineSignedDistance(p, a, b) {
    var ab = vSub(b, a);
    var l = vLen(ab);
    if (l < EPS) return dist(p, a);
    return vCross(ab, vSub(p, a)) / l;
  }

  function pointLineDistance(p, a, b) {
    return Math.abs(pointLineSignedDistance(p, a, b));
  }

  // 點投影到直線：回傳 {point, t}，t 為沿 a->b 的參數（0..1 在線段內）
  function projectPointOnLine(p, a, b) {
    var ab = vSub(b, a);
    var len2 = vLen2(ab);
    if (len2 < EPS) return { point: { x: a.x, y: a.y }, t: 0 };
    var t = vDot(vSub(p, a), ab) / len2;
    return { point: { x: a.x + ab.x * t, y: a.y + ab.y * t }, t: t };
  }

  function closestPointOnSegment(p, a, b) {
    var pr = projectPointOnLine(p, a, b);
    var t = clamp(pr.t, 0, 1);
    return {
      point: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t },
      t: t,
      distance: 0
    };
  }

  function pointSegmentDistance(p, a, b) {
    var c = closestPointOnSegment(p, a, b);
    c.distance = dist(p, c.point);
    return c;
  }

  function segmentLength(a, b) { return dist(a, b); }

  function segmentAngleDeg(a, b) {
    return vAngleDeg(vSub(b, a));
  }

  // 兩直線交點（無限延伸）；平行回傳 null
  function lineLineIntersection(a, b, c, d) {
    var r = vSub(b, a);
    var s = vSub(d, c);
    var denom = vCross(r, s);
    if (Math.abs(denom) < EPS) return null;
    var t = vCross(vSub(c, a), s) / denom;
    var u = vCross(vSub(c, a), r) / denom;
    return {
      point: { x: a.x + r.x * t, y: a.y + r.y * t },
      t: t,
      u: u
    };
  }

  // 兩線段交點（含端點）；不交回傳 null
  function segmentIntersection(a, b, c, d) {
    var hit = lineLineIntersection(a, b, c, d);
    if (!hit) {
      // 共線重疊：回傳重疊中點（若有）
      if (pointLineDistance(c, a, b) > GEOM_EPS) return null;
      var cand = [];
      [a, b].forEach(function (p) {
        var q = pointSegmentDistance(p, c, d);
        if (q.distance <= GEOM_EPS) cand.push(p);
      });
      [c, d].forEach(function (p) {
        var q = pointSegmentDistance(p, a, b);
        if (q.distance <= GEOM_EPS) cand.push(p);
      });
      if (cand.length === 0) return null;
      var mx = 0, my = 0;
      cand.forEach(function (p) { mx += p.x; my += p.y; });
      return { point: { x: mx / cand.length, y: my / cand.length }, t: 0.5, u: 0.5, collinear: true };
    }
    if (hit.t < -GEOM_EPS || hit.t > 1 + GEOM_EPS ||
        hit.u < -GEOM_EPS || hit.u > 1 + GEOM_EPS) return null;
    hit.t = clamp(hit.t, 0, 1);
    hit.u = clamp(hit.u, 0, 1);
    hit.point = lerpPoint(a, b, hit.t);
    return hit;
  }

  // 直線（a->b 無限）與圓交點陣列
  function lineCircleIntersections(a, b, center, r) {
    var pr = projectPointOnLine(center, a, b);
    var d = dist(center, pr.point);
    if (d > r + GEOM_EPS) return [];
    var ab = vUnit(vSub(b, a));
    if (vLen(ab) < EPS) return [];
    var h = Math.sqrt(Math.max(0, r * r - d * d));
    if (h < GEOM_EPS) return [{ point: pr.point, t: pr.t }];
    var p1 = vAdd(pr.point, vScale(ab, -h));
    var p2 = vAdd(pr.point, vScale(ab, h));
    var segLen = dist(a, b);
    return [
      { point: p1, t: pr.t - h / segLen },
      { point: p2, t: pr.t + h / segLen }
    ];
  }

  function segmentCircleIntersections(a, b, center, r) {
    return lineCircleIntersections(a, b, center, r).filter(function (h) {
      return h.t >= -GEOM_EPS && h.t <= 1 + GEOM_EPS;
    });
  }

  // 兩圓交點陣列（0 / 1 / 2 個）
  function circleCircleIntersections(c0, r0, c1, r1) {
    var d = dist(c0, c1);
    if (d < EPS) return [];
    if (d > r0 + r1 + GEOM_EPS) return [];
    if (d < Math.abs(r0 - r1) - GEOM_EPS) return [];
    var a = (r0 * r0 - r1 * r1 + d * d) / (2 * d);
    var h2 = r0 * r0 - a * a;
    var dir = vScale(vSub(c1, c0), 1 / d);
    var base = vAdd(c0, vScale(dir, a));
    if (h2 <= GEOM_EPS * GEOM_EPS) return [base];
    var h = Math.sqrt(h2);
    var perp = vPerp(dir);
    return [vAdd(base, vScale(perp, h)), vAdd(base, vScale(perp, -h))];
  }

  // 由外部點 p 向圓作切線的切點（p 在圓內回傳空陣列）
  function tangentPointsFromPoint(p, center, r) {
    var d = dist(p, center);
    if (d < r - GEOM_EPS) return [];
    if (Math.abs(d - r) <= GEOM_EPS) return [{ x: p.x, y: p.y }];
    var baseAng = Math.atan2(p.y - center.y, p.x - center.x);
    var off = Math.acos(clamp(r / d, -1, 1));
    return [
      polar(center.x, center.y, r, (baseAng + off) * RAD),
      polar(center.x, center.y, r, (baseAng - off) * RAD)
    ];
  }

  // 角度是否落在弧 start->end（逆時針）範圍內
  function angleOnArc(deg, start, end) {
    var sweep = sweepDeg(start, end);
    if (sweep >= 360) return true;
    return normDeg(deg - start) <= sweep + 1e-9;
  }

  function arcPoint(center, r, deg) {
    return polar(center.x, center.y, r, deg);
  }

  function arcMidAngle(start, end) {
    return normDeg(start + sweepDeg(start, end) / 2);
  }

  /* ---------------- 多邊形 / 折線 ---------------- */

  // 鞋帶公式有號面積（逆時針為正）
  function polygonSignedArea(pts) {
    var s = 0;
    var n = pts.length;
    for (var i = 0; i < n; i++) {
      var a = pts[i];
      var b = pts[(i + 1) % n];
      s += a.x * b.y - b.x * a.y;
    }
    return s / 2;
  }

  function polygonArea(pts) {
    return Math.abs(polygonSignedArea(pts));
  }

  function polygonPerimeter(pts, closed) {
    var s = 0;
    var n = pts.length;
    var limit = closed ? n : n - 1;
    for (var i = 0; i < limit; i++) {
      s += dist(pts[i], pts[(i + 1) % n]);
    }
    return s;
  }

  function polylineLength(pts, closed) {
    return polygonPerimeter(pts, !!closed);
  }

  // 多邊形形心（面積加權）；退化時退回頂點平均
  function polygonCentroid(pts) {
    var n = pts.length;
    if (n === 0) return { x: 0, y: 0 };
    var crossSum = 0;
    var cx = 0;
    var cy = 0;
    for (var i = 0; i < n; i++) {
      var a = pts[i];
      var b = pts[(i + 1) % n];
      var cr = a.x * b.y - b.x * a.y;
      crossSum += cr;
      cx += (a.x + b.x) * cr;
      cy += (a.y + b.y) * cr;
    }
    var area2 = crossSum; // = 2 * 有號面積
    if (Math.abs(area2) < EPS) {
      var sx = 0, sy = 0;
      pts.forEach(function (p) { sx += p.x; sy += p.y; });
      return { x: sx / n, y: sy / n };
    }
    return { x: cx / (3 * area2), y: cy / (3 * area2) };
  }

  // 多邊形面積慣性矩 Ix, Iy 與極慣性矩 J（對原點），工程估算用。
  function polygonInertia(pts) {
    var n = pts.length;
    var ix = 0, iy = 0, ixy = 0;
    for (var i = 0; i < n; i++) {
      var a = pts[i];
      var b = pts[(i + 1) % n];
      var cr = a.x * b.y - b.x * a.y;
      ix += cr * (a.y * a.y + a.y * b.y + b.y * b.y);
      iy += cr * (a.x * a.x + a.x * b.x + b.x * b.x);
      ixy += cr * (a.x * b.y + 2 * a.x * a.y + 2 * b.x * b.y + b.x * a.y);
    }
    ix /= 12; iy /= 12; ixy /= 24;
    var area = polygonSignedArea(pts);
    var c = polygonCentroid(pts);
    // 平行軸定理移到形心
    return {
      ix: ix - area * c.y * c.y,
      iy: iy - area * c.x * c.x,
      ixy: ixy - area * c.x * c.y,
      polar: (ix - area * c.y * c.y) + (iy - area * c.x * c.x),
      area: Math.abs(area),
      centroid: c
    };
  }

  function pointInPolygon(p, pts) {
    var inside = false;
    var n = pts.length;
    for (var i = 0, j = n - 1; i < n; j = i++) {
      var a = pts[i];
      var b = pts[j];
      var crosses = (a.y > p.y) !== (b.y > p.y);
      if (crosses) {
        var xInt = a.x + (p.y - a.y) / (b.y - a.y) * (b.x - a.x);
        if (p.x < xInt) inside = !inside;
      }
    }
    return inside;
  }

  function pointsBBox(pts) {
    if (!pts || pts.length === 0) return null;
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    pts.forEach(function (p) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    });
    return makeBBox(minX, minY, maxX, maxY);
  }

  function makeBBox(minX, minY, maxX, maxY) {
    return {
      minX: minX, minY: minY, maxX: maxX, maxY: maxY,
      width: maxX - minX,
      height: maxY - minY,
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2
    };
  }

  function bboxUnion(a, b) {
    if (!a) return b;
    if (!b) return a;
    return makeBBox(
      Math.min(a.minX, b.minX), Math.min(a.minY, b.minY),
      Math.max(a.maxX, b.maxX), Math.max(a.maxY, b.maxY));
  }

  function bboxContains(bb, p, margin) {
    var m = num(margin);
    return !!bb && p.x >= bb.minX - m && p.x <= bb.maxX + m &&
      p.y >= bb.minY - m && p.y <= bb.maxY + m;
  }

  function bboxExpand(bb, margin) {
    if (!bb) return null;
    var m = num(margin);
    return makeBBox(bb.minX - m, bb.minY - m, bb.maxX + m, bb.maxY + m);
  }

  // Andrew 單調鏈凸包，回傳逆時針頂點（不重複起點）
  function convexHull(pts) {
    var sorted = pts.slice().sort(function (a, b) {
      return a.x === b.x ? a.y - b.y : a.x - b.x;
    });
    var uniq = [];
    sorted.forEach(function (p) {
      var last = uniq[uniq.length - 1];
      if (!last || Math.abs(last.x - p.x) > EPS || Math.abs(last.y - p.y) > EPS) {
        uniq.push({ x: p.x, y: p.y });
      }
    });
    if (uniq.length < 3) return uniq;
    function cross(o, a, b) {
      return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    }
    var lower = [];
    uniq.forEach(function (p) {
      while (lower.length >= 2 &&
             cross(lower[lower.length - 2], lower[lower.length - 1], p) <= EPS) {
        lower.pop();
      }
      lower.push(p);
    });
    var upper = [];
    for (var i = uniq.length - 1; i >= 0; i--) {
      var p = uniq[i];
      while (upper.length >= 2 &&
             cross(upper[upper.length - 2], upper[upper.length - 1], p) <= EPS) {
        upper.pop();
      }
      upper.push(p);
    }
    lower.pop();
    upper.pop();
    return lower.concat(upper);
  }

  // Douglas–Peucker 折線簡化
  function simplifyPolyline(pts, tolerance) {
    var tol = tolerance === undefined ? 0.5 : Math.abs(num(tolerance));
    if (!pts || pts.length < 3) return (pts || []).slice();
    var keep = new Array(pts.length).fill(false);
    keep[0] = true;
    keep[pts.length - 1] = true;
    var stack = [[0, pts.length - 1]];
    while (stack.length > 0) {
      var range = stack.pop();
      var i0 = range[0];
      var i1 = range[1];
      var maxD = 0;
      var maxI = -1;
      for (var i = i0 + 1; i < i1; i++) {
        var d = pointLineDistance(pts[i], pts[i0], pts[i1]);
        if (d > maxD) { maxD = d; maxI = i; }
      }
      if (maxI >= 0 && maxD > tol) {
        keep[maxI] = true;
        stack.push([i0, maxI]);
        stack.push([maxI, i1]);
      }
    }
    return pts.filter(function (_, i) { return keep[i]; });
  }

  // Catmull-Rom 樣條取樣（spline-lite 顯示與長度估算）
  function catmullRomPoint(p0, p1, p2, p3, t) {
    var t2 = t * t;
    var t3 = t2 * t;
    function axis(a, b, c, d) {
      return 0.5 * ((2 * b) + (-a + c) * t +
        (2 * a - 5 * b + 4 * c - d) * t2 +
        (-a + 3 * b - 3 * c + d) * t3);
    }
    return {
      x: axis(p0.x, p1.x, p2.x, p3.x),
      y: axis(p0.y, p1.y, p2.y, p3.y)
    };
  }

  function sampleCatmullRom(pts, closed, segmentsPerSpan) {
    var n = pts.length;
    if (n < 2) return pts.slice();
    var seg = Math.max(2, Math.floor(num(segmentsPerSpan, 12)));
    var out = [];
    var spans = closed ? n : n - 1;
    function at(i) {
      if (closed) return pts[((i % n) + n) % n];
      return pts[clamp(i, 0, n - 1)];
    }
    for (var i = 0; i < spans; i++) {
      var p0 = at(i - 1);
      var p1 = at(i);
      var p2 = at(i + 1);
      var p3 = at(i + 2);
      for (var j = 0; j < seg; j++) {
        out.push(catmullRomPoint(p0, p1, p2, p3, j / seg));
      }
    }
    if (!closed) out.push({ x: pts[n - 1].x, y: pts[n - 1].y });
    return out;
  }

  function cubicBezierPoint(p0, p1, p2, p3, t) {
    var u = 1 - t;
    var w0 = u * u * u;
    var w1 = 3 * u * u * t;
    var w2 = 3 * u * t * t;
    var w3 = t * t * t;
    return {
      x: w0 * p0.x + w1 * p1.x + w2 * p2.x + w3 * p3.x,
      y: w0 * p0.y + w1 * p1.y + w2 * p2.y + w3 * p3.y
    };
  }

  function sampleCubicBezier(p0, p1, p2, p3, segments) {
    var seg = Math.max(2, Math.floor(num(segments, 24)));
    var out = [];
    for (var i = 0; i <= seg; i++) {
      out.push(cubicBezierPoint(p0, p1, p2, p3, i / seg));
    }
    return out;
  }

  // 橢圓周長（Ramanujan II 近似）
  function ellipsePerimeter(rx, ry) {
    rx = Math.abs(num(rx)); ry = Math.abs(num(ry));
    if (rx < EPS || ry < EPS) return 0;
    var h = Math.pow((rx - ry) / (rx + ry), 2);
    return PI * (rx + ry) * (1 + 3 * h / (10 + Math.sqrt(4 - 3 * h)));
  }

  function ellipsePoint(center, rx, ry, rotationDeg, tDeg) {
    var t = degToRad(tDeg);
    var local = { x: rx * Math.cos(t), y: ry * Math.sin(t) };
    var rot = vRotate(local, num(rotationDeg));
    return { x: center.x + rot.x, y: center.y + rot.y };
  }

  /* ================================================================
     草圖模型
     sketch = {
       name, units, points:{id:{id,x,y,fixed,name?}},
       entities:{id:entity}, constraints:[], dimensions:[],
       layers:[{id,name,color,visible,locked}], activeLayer,
       counters:{point,entity,constraint,dimension,layer}, meta
     }
     entity 依 type 帶不同欄位，共同欄位：id,type,layer,construction,
     visible,locked,name。所有幾何都引用 points 內的點 id，方便求解。
     ================================================================ */

  var ENTITY_TYPES = {
    line: { label: '直線', labelEn: 'Line' },
    circle: { label: '圓', labelEn: 'Circle' },
    arc: { label: '圓弧', labelEn: 'Arc' },
    polyline: { label: '聚合線', labelEn: 'Polyline' },
    spline: { label: '樣條曲線', labelEn: 'Spline' },
    ellipse: { label: '橢圓', labelEn: 'Ellipse' },
    point: { label: '點', labelEn: 'Point' }
  };

  var LAYER_COLORS = [
    '#e8e8e8', '#4da3ff', '#ffb84d', '#7dd87d', '#ff6b6b',
    '#c792ea', '#4dd0e1', '#ffd54d', '#f48fb1', '#a1887f'
  ];

  var DEFAULT_LAYERS = [
    { name: '輪廓', color: '#e8e8e8' },
    { name: '孔位', color: '#4da3ff' },
    { name: '中心線', color: '#ff6b6b' },
    { name: '尺寸', color: '#ffd54d' },
    { name: '建構線', color: '#9e9e9e' }
  ];

  function nextId(sketch, kind, prefix) {
    sketch.counters = sketch.counters || {};
    var n = (sketch.counters[kind] || 0) + 1;
    sketch.counters[kind] = n;
    var id = prefix + n;
    // 反序列化後 counters 可能落後，確保不撞號
    var pool = kind === 'point' ? sketch.points :
      kind === 'entity' ? sketch.entities : null;
    while (pool && has(pool, id)) {
      n += 1;
      sketch.counters[kind] = n;
      id = prefix + n;
    }
    return id;
  }

  function createSketch(name, opts) {
    opts = opts || {};
    var sketch = {
      version: 1,
      name: name || '未命名草圖',
      units: opts.units || 'mm',
      points: {},
      entities: {},
      constraints: [],
      dimensions: [],
      layers: [],
      activeLayer: null,
      counters: { point: 0, entity: 0, constraint: 0, dimension: 0, layer: 0 },
      meta: {
        createdAt: opts.createdAt || null,
        author: opts.author || '',
        note: opts.note || ''
      }
    };
    var layerDefs = opts.layers || DEFAULT_LAYERS;
    layerDefs.forEach(function (def) {
      addLayer(sketch, def.name, def);
    });
    if (sketch.layers.length > 0) {
      sketch.activeLayer = sketch.layers[0].id;
    }
    return sketch;
  }

  function isSketch(sketch) {
    return !!sketch && typeof sketch === 'object' &&
      !!sketch.points && !!sketch.entities &&
      Array.isArray(sketch.constraints) && Array.isArray(sketch.layers);
  }

  function requireSketch(sketch) {
    if (!isSketch(sketch)) throw new Error('不是有效的草圖物件');
    return sketch;
  }

  function getPoint(sketch, id) {
    if (!sketch || !id) return null;
    return sketch.points[id] || null;
  }

  function getEntity(sketch, id) {
    if (!sketch || !id) return null;
    return sketch.entities[id] || null;
  }

  function listPoints(sketch) {
    return keysOf(sketch.points).map(function (id) { return sketch.points[id]; });
  }

  function listEntities(sketch, filter) {
    var out = keysOf(sketch.entities).map(function (id) { return sketch.entities[id]; });
    if (typeof filter === 'function') out = out.filter(filter);
    else if (filter && filter.type) {
      out = out.filter(function (e) { return e.type === filter.type; });
    }
    if (filter && filter.layer) {
      out = out.filter(function (e) { return e.layer === filter.layer; });
    }
    if (filter && filter.visibleOnly) {
      out = out.filter(function (e) { return isEntityVisible(sketch, e); });
    }
    return out;
  }

  /* ---------------- 圖層 ---------------- */

  function addLayer(sketch, name, opts) {
    requireSketch(sketch);
    opts = opts || {};
    var id = opts.id || nextId(sketch, 'layer', 'L');
    var layer = {
      id: id,
      name: name || ('圖層 ' + id),
      color: opts.color || LAYER_COLORS[sketch.layers.length % LAYER_COLORS.length],
      visible: opts.visible !== false,
      locked: !!opts.locked,
      lineWidth: num(opts.lineWidth, 1),
      lineStyle: opts.lineStyle || 'solid'
    };
    sketch.layers.push(layer);
    if (!sketch.activeLayer) sketch.activeLayer = id;
    return id;
  }

  function getLayer(sketch, layerId) {
    for (var i = 0; i < sketch.layers.length; i++) {
      if (sketch.layers[i].id === layerId) return sketch.layers[i];
    }
    return null;
  }

  function findLayerByName(sketch, name) {
    for (var i = 0; i < sketch.layers.length; i++) {
      if (sketch.layers[i].name === name) return sketch.layers[i];
    }
    return null;
  }

  function ensureLayer(sketch, name, opts) {
    var existing = findLayerByName(sketch, name);
    if (existing) return existing.id;
    return addLayer(sketch, name, opts);
  }

  function setActiveLayer(sketch, layerId) {
    if (!getLayer(sketch, layerId)) return false;
    sketch.activeLayer = layerId;
    return true;
  }

  function updateLayer(sketch, layerId, patch) {
    var layer = getLayer(sketch, layerId);
    if (!layer || !patch) return null;
    ['name', 'color', 'visible', 'locked', 'lineWidth', 'lineStyle'].forEach(function (k) {
      if (has(patch, k)) layer[k] = patch[k];
    });
    return layer;
  }

  // 刪除圖層；其上實體移到 fallbackLayer（預設第一個其他圖層）
  function removeLayer(sketch, layerId, fallbackLayerId) {
    if (sketch.layers.length <= 1) return false;
    var idx = -1;
    sketch.layers.forEach(function (l, i) { if (l.id === layerId) idx = i; });
    if (idx < 0) return false;
    var fallback = fallbackLayerId && fallbackLayerId !== layerId &&
      getLayer(sketch, fallbackLayerId)
      ? fallbackLayerId
      : sketch.layers[idx === 0 ? 1 : 0].id;
    listEntities(sketch).forEach(function (e) {
      if (e.layer === layerId) e.layer = fallback;
    });
    sketch.layers.splice(idx, 1);
    if (sketch.activeLayer === layerId) sketch.activeLayer = fallback;
    return true;
  }

  function setEntityLayer(sketch, entityId, layerId) {
    var e = getEntity(sketch, entityId);
    if (!e || !getLayer(sketch, layerId)) return false;
    e.layer = layerId;
    return true;
  }

  function entitiesOnLayer(sketch, layerId) {
    return listEntities(sketch, { layer: layerId });
  }

  function isEntityVisible(sketch, entity) {
    if (!entity || entity.visible === false) return false;
    var layer = getLayer(sketch, entity.layer);
    return !layer || layer.visible !== false;
  }

  function isEntityLocked(sketch, entity) {
    if (!entity) return true;
    if (entity.locked) return true;
    var layer = getLayer(sketch, entity.layer);
    return !!(layer && layer.locked);
  }

  function layerStats(sketch) {
    return sketch.layers.map(function (layer) {
      var ents = entitiesOnLayer(sketch, layer.id);
      var byType = {};
      ents.forEach(function (e) { byType[e.type] = (byType[e.type] || 0) + 1; });
      return {
        id: layer.id,
        name: layer.name,
        color: layer.color,
        visible: layer.visible,
        locked: layer.locked,
        count: ents.length,
        byType: byType
      };
    });
  }

  /* ---------------- 點 ---------------- */

  function addPoint(sketch, x, y, opts) {
    requireSketch(sketch);
    opts = opts || {};
    var id = opts.id || nextId(sketch, 'point', 'p');
    var point = {
      id: id,
      x: num(x),
      y: num(y),
      fixed: !!opts.fixed
    };
    if (opts.name) point.name = String(opts.name);
    if (opts.construction) point.construction = true;
    sketch.points[id] = point;
    return id;
  }

  // 找距離內既有點，找不到就新增（繪圖時自動吸附共點）
  function addOrFindPoint(sketch, x, y, tolerance, opts) {
    var tol = tolerance === undefined ? GEOM_EPS : Math.abs(num(tolerance));
    var best = null;
    var bestD = Infinity;
    listPoints(sketch).forEach(function (p) {
      var d = Math.hypot(p.x - x, p.y - y);
      if (d < bestD) { bestD = d; best = p; }
    });
    if (best && bestD <= tol) return best.id;
    return addPoint(sketch, x, y, opts);
  }

  function movePoint(sketch, pointId, x, y, opts) {
    var p = getPoint(sketch, pointId);
    if (!p) return false;
    opts = opts || {};
    if (p.fixed && !opts.force) return false;
    p.x = num(x, p.x);
    p.y = num(y, p.y);
    return true;
  }

  function translatePoint(sketch, pointId, dx, dy, opts) {
    var p = getPoint(sketch, pointId);
    if (!p) return false;
    return movePoint(sketch, pointId, p.x + num(dx), p.y + num(dy), opts);
  }

  function setPointFixed(sketch, pointId, fixed) {
    var p = getPoint(sketch, pointId);
    if (!p) return false;
    p.fixed = !!fixed;
    return true;
  }

  // 哪些實體引用了這個點
  function entitiesUsingPoint(sketch, pointId) {
    return listEntities(sketch).filter(function (e) {
      return entityPointIds(e).indexOf(pointId) >= 0;
    });
  }

  function removePoint(sketch, pointId, opts) {
    opts = opts || {};
    if (!getPoint(sketch, pointId)) return false;
    var users = entitiesUsingPoint(sketch, pointId);
    if (users.length > 0 && !opts.cascade) return false;
    users.forEach(function (e) { removeEntity(sketch, e.id); });
    sketch.constraints = sketch.constraints.filter(function (c) {
      return c.refs.indexOf(pointId) < 0;
    });
    sketch.dimensions = sketch.dimensions.filter(function (d) {
      return d.refs.indexOf(pointId) < 0;
    });
    delete sketch.points[pointId];
    return true;
  }

  /* ---------------- 實體建立 ---------------- */

  function baseEntity(sketch, type, opts) {
    opts = opts || {};
    var layer = opts.layer || sketch.activeLayer ||
      (sketch.layers[0] && sketch.layers[0].id) || null;
    var entity = {
      id: opts.id || nextId(sketch, 'entity', 'e'),
      type: type,
      layer: layer,
      construction: !!opts.construction,
      visible: opts.visible !== false,
      locked: !!opts.locked
    };
    if (opts.name) entity.name = String(opts.name);
    if (opts.style) entity.style = clone(opts.style);
    return entity;
  }

  function registerEntity(sketch, entity) {
    sketch.entities[entity.id] = entity;
    return entity.id;
  }

  function resolvePointRef(sketch, ref) {
    // 允許傳入點 id，或 {x,y} 自動建點
    if (typeof ref === 'string') {
      if (!getPoint(sketch, ref)) throw new Error('找不到點：' + ref);
      return ref;
    }
    if (ref && isNum(ref.x) && isNum(ref.y)) {
      return addPoint(sketch, ref.x, ref.y, ref);
    }
    throw new Error('點參照格式錯誤');
  }

  function addLine(sketch, p1, p2, opts) {
    requireSketch(sketch);
    var e = baseEntity(sketch, 'line', opts);
    e.p1 = resolvePointRef(sketch, p1);
    e.p2 = resolvePointRef(sketch, p2);
    return registerEntity(sketch, e);
  }

  function addLineXY(sketch, x1, y1, x2, y2, opts) {
    opts = opts || {};
    var tol = opts.weldTolerance;
    var a = tol === undefined ? addPoint(sketch, x1, y1)
      : addOrFindPoint(sketch, x1, y1, tol);
    var b = tol === undefined ? addPoint(sketch, x2, y2)
      : addOrFindPoint(sketch, x2, y2, tol);
    return addLine(sketch, a, b, opts);
  }

  function addCircle(sketch, center, r, opts) {
    requireSketch(sketch);
    var e = baseEntity(sketch, 'circle', opts);
    e.center = resolvePointRef(sketch, center);
    e.r = Math.max(0, Math.abs(num(r)));
    return registerEntity(sketch, e);
  }

  function addCircleXY(sketch, cx, cy, r, opts) {
    return addCircle(sketch, addPoint(sketch, cx, cy), r, opts);
  }

  function addArc(sketch, center, r, startAngle, endAngle, opts) {
    requireSketch(sketch);
    var e = baseEntity(sketch, 'arc', opts);
    e.center = resolvePointRef(sketch, center);
    e.r = Math.max(0, Math.abs(num(r)));
    e.startAngle = normDeg(num(startAngle));
    e.endAngle = normDeg(num(endAngle));
    return registerEntity(sketch, e);
  }

  function addArcXY(sketch, cx, cy, r, startAngle, endAngle, opts) {
    return addArc(sketch, addPoint(sketch, cx, cy), r, startAngle, endAngle, opts);
  }

  // 三點定弧：起點、弧上點、終點 -> 圓心/半徑/角度
  function arcFromThreePoints(a, b, c) {
    var d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
    if (Math.abs(d) < EPS) return null;
    var a2 = a.x * a.x + a.y * a.y;
    var b2 = b.x * b.x + b.y * b.y;
    var c2 = c.x * c.x + c.y * c.y;
    var cx = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
    var cy = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
    var center = { x: cx, y: cy };
    var start = vAngleDeg(vSub(a, center));
    var mid = vAngleDeg(vSub(b, center));
    var end = vAngleDeg(vSub(c, center));
    // 若中點不在 start->end 逆時針弧上，交換起訖（改走另一側）
    if (!angleOnArc(mid, start, end)) {
      var t = start; start = end; end = t;
    }
    return {
      center: center,
      r: dist(center, a),
      startAngle: start,
      endAngle: end
    };
  }

  function addArcFromPoints(sketch, a, b, c, opts) {
    var arc = arcFromThreePoints(a, b, c);
    if (!arc) return null;
    return addArc(sketch, arc.center, arc.r, arc.startAngle, arc.endAngle, opts);
  }

  function addPolyline(sketch, pointRefs, opts) {
    requireSketch(sketch);
    opts = opts || {};
    var e = baseEntity(sketch, 'polyline', opts);
    e.points = (pointRefs || []).map(function (ref) {
      return resolvePointRef(sketch, ref);
    });
    e.closed = !!opts.closed;
    return registerEntity(sketch, e);
  }

  function addPolylineXY(sketch, coords, opts) {
    var refs = (coords || []).map(function (c) {
      return Array.isArray(c) ? { x: c[0], y: c[1] } : c;
    });
    return addPolyline(sketch, refs, opts);
  }

  function addSpline(sketch, pointRefs, opts) {
    requireSketch(sketch);
    opts = opts || {};
    var e = baseEntity(sketch, 'spline', opts);
    e.points = (pointRefs || []).map(function (ref) {
      return resolvePointRef(sketch, ref);
    });
    e.closed = !!opts.closed;
    e.tension = clamp(num(opts.tension, 0.5), 0, 1);
    return registerEntity(sketch, e);
  }

  function addEllipse(sketch, center, rx, ry, opts) {
    requireSketch(sketch);
    opts = opts || {};
    var e = baseEntity(sketch, 'ellipse', opts);
    e.center = resolvePointRef(sketch, center);
    e.rx = Math.max(0, Math.abs(num(rx)));
    e.ry = Math.max(0, Math.abs(num(ry)));
    e.rotation = normDeg(num(opts.rotation));
    return registerEntity(sketch, e);
  }

  function addPointEntity(sketch, pointRef, opts) {
    requireSketch(sketch);
    var e = baseEntity(sketch, 'point', opts);
    e.point = resolvePointRef(sketch, pointRef);
    return registerEntity(sketch, e);
  }

  // 矩形輔助：4 點 + 4 線；opts.constraints 時自動加水平/垂直（不鎖尺寸）
  function addRectangle(sketch, x, y, w, h, opts) {
    requireSketch(sketch);
    opts = opts || {};
    x = num(x); y = num(y); w = num(w); h = num(h);
    var p1 = addPoint(sketch, x, y, { fixed: !!opts.fixCorner });
    var p2 = addPoint(sketch, x + w, y);
    var p3 = addPoint(sketch, x + w, y + h);
    var p4 = addPoint(sketch, x, y + h);
    var lines = [
      addLine(sketch, p1, p2, opts),
      addLine(sketch, p2, p3, opts),
      addLine(sketch, p3, p4, opts),
      addLine(sketch, p4, p1, opts)
    ];
    var constraintIds = [];
    if (opts.constraints) {
      constraintIds.push(addConstraint(sketch, 'horizontal', [lines[0]]));
      constraintIds.push(addConstraint(sketch, 'horizontal', [lines[2]]));
      constraintIds.push(addConstraint(sketch, 'vertical', [lines[1]]));
      constraintIds.push(addConstraint(sketch, 'vertical', [lines[3]]));
      if (opts.constrainSize) {
        constraintIds.push(addConstraint(sketch, 'distance', [p1, p2], Math.abs(w)));
        constraintIds.push(addConstraint(sketch, 'distance', [p2, p3], Math.abs(h)));
      }
    }
    return { points: [p1, p2, p3, p4], lines: lines, constraints: constraintIds };
  }

  // 圓角矩形輪廓（聚合線取樣，圓角以多段近似；回傳實體 id）
  function roundedRectPoints(x, y, w, h, r, cornerSegments) {
    r = clamp(Math.abs(num(r)), 0, Math.min(Math.abs(w), Math.abs(h)) / 2);
    var seg = Math.max(2, Math.floor(num(cornerSegments, 6)));
    var corners = [
      { cx: x + w - r, cy: y + r, start: -90 },
      { cx: x + w - r, cy: y + h - r, start: 0 },
      { cx: x + r, cy: y + h - r, start: 90 },
      { cx: x + r, cy: y + r, start: 180 }
    ];
    var pts = [];
    corners.forEach(function (c) {
      for (var i = 0; i <= seg; i++) {
        pts.push(polar(c.cx, c.cy, r, c.start + 90 * i / seg));
      }
    });
    return pts;
  }

  function addRoundedRectangle(sketch, x, y, w, h, r, opts) {
    opts = clone(opts || {});
    opts.closed = true;
    return addPolylineXY(sketch, roundedRectPoints(x, y, w, h, r, opts.cornerSegments), opts);
  }

  // 長圓孔（slot / obround）：兩半圓 + 兩直線段的聚合線近似
  function slotPoints(cx, cy, length, width, angleDeg, arcSegments) {
    var r = Math.abs(num(width)) / 2;
    var half = Math.max(0, Math.abs(num(length)) / 2 - r);
    var seg = Math.max(4, Math.floor(num(arcSegments, 12)));
    var pts = [];
    var i;
    for (i = 0; i <= seg; i++) {
      pts.push({ x: half + r * Math.cos(-PI / 2 + PI * i / seg),
                 y: r * Math.sin(-PI / 2 + PI * i / seg) });
    }
    for (i = 0; i <= seg; i++) {
      pts.push({ x: -half + r * Math.cos(PI / 2 + PI * i / seg),
                 y: r * Math.sin(PI / 2 + PI * i / seg) });
    }
    return pts.map(function (p) {
      var rot = vRotate(p, num(angleDeg));
      return { x: cx + rot.x, y: cy + rot.y };
    });
  }

  function addSlot(sketch, cx, cy, length, width, opts) {
    opts = clone(opts || {});
    var angle = num(opts.angle);
    opts.closed = true;
    return addPolylineXY(
      sketch, slotPoints(cx, cy, length, width, angle, opts.arcSegments), opts);
  }

  // 正多邊形頂點座標（外接圓半徑 radius，rotation 為第一頂點角度）
  function regularPolygonPoints(cx, cy, radius, sides, rotationDeg) {
    var n = Math.max(3, Math.floor(num(sides, 6)));
    var pts = [];
    for (var i = 0; i < n; i++) {
      pts.push(polar(cx, cy, radius, num(rotationDeg) + 360 * i / n));
    }
    return pts;
  }

  function addRegularPolygon(sketch, cx, cy, radius, sides, opts) {
    opts = clone(opts || {});
    var rotation = num(opts.rotation, -90);
    opts.closed = true;
    return addPolylineXY(
      sketch, regularPolygonPoints(cx, cy, radius, sides, rotation), opts);
  }

  function starPoints(cx, cy, outerR, innerR, points, rotationDeg) {
    var n = Math.max(3, Math.floor(num(points, 5)));
    var pts = [];
    for (var i = 0; i < n * 2; i++) {
      var r = i % 2 === 0 ? outerR : innerR;
      pts.push(polar(cx, cy, r, num(rotationDeg, -90) + 180 * i / n));
    }
    return pts;
  }

  function addStar(sketch, cx, cy, outerR, innerR, points, opts) {
    opts = clone(opts || {});
    opts.closed = true;
    return addPolylineXY(
      sketch, starPoints(cx, cy, outerR, innerR, points, opts.rotation), opts);
  }

  /* ---------------- 實體引用與刪除 ---------------- */

  function entityPointIds(entity) {
    if (!entity) return [];
    switch (entity.type) {
      case 'line': return [entity.p1, entity.p2];
      case 'circle':
      case 'arc':
      case 'ellipse': return [entity.center];
      case 'polyline':
      case 'spline': return (entity.points || []).slice();
      case 'point': return [entity.point];
      default: return [];
    }
  }

  function remapEntityPoint(entity, oldId, newId) {
    var changed = false;
    if (entity.p1 === oldId) { entity.p1 = newId; changed = true; }
    if (entity.p2 === oldId) { entity.p2 = newId; changed = true; }
    if (entity.center === oldId) { entity.center = newId; changed = true; }
    if (entity.point === oldId) { entity.point = newId; changed = true; }
    if (Array.isArray(entity.points)) {
      entity.points = entity.points.map(function (id) {
        if (id === oldId) { changed = true; return newId; }
        return id;
      });
    }
    return changed;
  }

  // 刪除實體，連帶移除引用它的約束與尺寸（cascade）
  function removeEntity(sketch, entityId, opts) {
    opts = opts || {};
    var entity = getEntity(sketch, entityId);
    if (!entity) return false;
    delete sketch.entities[entityId];
    sketch.constraints = sketch.constraints.filter(function (c) {
      return c.refs.indexOf(entityId) < 0;
    });
    sketch.dimensions = sketch.dimensions.filter(function (d) {
      return d.refs.indexOf(entityId) < 0;
    });
    if (opts.removeOrphanPoints) {
      entityPointIds(entity).forEach(function (pid) {
        if (entitiesUsingPoint(sketch, pid).length === 0) {
          removePoint(sketch, pid, { cascade: true });
        }
      });
    }
    return true;
  }

  function duplicateEntity(sketch, entityId, opts) {
    opts = opts || {};
    var src = getEntity(sketch, entityId);
    if (!src) return null;
    var dx = num(opts.dx);
    var dy = num(opts.dy);
    var pointMap = {};
    entityPointIds(src).forEach(function (pid) {
      if (has(pointMap, pid)) return;
      if (opts.sharePoints && dx === 0 && dy === 0) {
        pointMap[pid] = pid;
        return;
      }
      var p = getPoint(sketch, pid);
      pointMap[pid] = addPoint(sketch, p.x + dx, p.y + dy, { fixed: p.fixed });
    });
    var copy = clone(src);
    copy.id = nextId(sketch, 'entity', 'e');
    if (opts.layer) copy.layer = opts.layer;
    entityPointIds(src).forEach(function (pid) {
      remapEntityPoint(copy, pid, pointMap[pid]);
    });
    sketch.entities[copy.id] = copy;
    return copy.id;
  }

  function setEntityConstruction(sketch, entityId, construction) {
    var e = getEntity(sketch, entityId);
    if (!e) return false;
    e.construction = !!construction;
    return true;
  }

  /* ---------------- 實體幾何查詢 ---------------- */

  function entityPoints(sketch, entity) {
    return entityPointIds(entity)
      .map(function (id) { return getPoint(sketch, id); })
      .filter(function (p) { return !!p; });
  }

  function lineEndpoints(sketch, entity) {
    var a = getPoint(sketch, entity.p1);
    var b = getPoint(sketch, entity.p2);
    if (!a || !b) return null;
    return { a: a, b: b };
  }

  // 實體端點（吸附/顯示用）：line 兩端、arc 兩端、polyline 首尾、圓心等
  function entityEndpoints(sketch, entity) {
    if (!entity) return [];
    var out = [];
    if (entity.type === 'line') {
      var ends = lineEndpoints(sketch, entity);
      if (ends) {
        out.push({ x: ends.a.x, y: ends.a.y, pointId: entity.p1, kind: 'endpoint' });
        out.push({ x: ends.b.x, y: ends.b.y, pointId: entity.p2, kind: 'endpoint' });
      }
    } else if (entity.type === 'arc') {
      var c = getPoint(sketch, entity.center);
      if (c) {
        var s = arcPoint(c, entity.r, entity.startAngle);
        var e = arcPoint(c, entity.r, entity.endAngle);
        out.push({ x: s.x, y: s.y, pointId: null, kind: 'endpoint', entityId: entity.id });
        out.push({ x: e.x, y: e.y, pointId: null, kind: 'endpoint', entityId: entity.id });
      }
    } else if (entity.type === 'polyline' || entity.type === 'spline') {
      var pts = entityPoints(sketch, entity);
      if (pts.length > 0) {
        out.push({ x: pts[0].x, y: pts[0].y, pointId: entity.points[0], kind: 'endpoint' });
        if (!entity.closed && pts.length > 1) {
          var last = pts[pts.length - 1];
          out.push({
            x: last.x, y: last.y,
            pointId: entity.points[entity.points.length - 1], kind: 'endpoint'
          });
        }
      }
    } else if (entity.type === 'point') {
      var p = getPoint(sketch, entity.point);
      if (p) out.push({ x: p.x, y: p.y, pointId: entity.point, kind: 'endpoint' });
    }
    return out;
  }

  function entityCenter(sketch, entity) {
    if (!entity) return null;
    if (entity.type === 'circle' || entity.type === 'arc' || entity.type === 'ellipse') {
      var c = getPoint(sketch, entity.center);
      return c ? { x: c.x, y: c.y, pointId: entity.center, kind: 'center' } : null;
    }
    if (entity.type === 'line') {
      var ends = lineEndpoints(sketch, entity);
      if (!ends) return null;
      var m = midpoint(ends.a, ends.b);
      return { x: m.x, y: m.y, pointId: null, kind: 'midpoint' };
    }
    var bb = entityBBox(sketch, entity);
    return bb ? { x: bb.cx, y: bb.cy, pointId: null, kind: 'center' } : null;
  }

  function entityMidpoints(sketch, entity) {
    if (!entity) return [];
    var out = [];
    if (entity.type === 'line') {
      var ends = lineEndpoints(sketch, entity);
      if (ends) {
        var m = midpoint(ends.a, ends.b);
        out.push({ x: m.x, y: m.y, pointId: null, kind: 'midpoint', entityId: entity.id });
      }
    } else if (entity.type === 'arc') {
      var c = getPoint(sketch, entity.center);
      if (c) {
        var p = arcPoint(c, entity.r, arcMidAngle(entity.startAngle, entity.endAngle));
        out.push({ x: p.x, y: p.y, pointId: null, kind: 'midpoint', entityId: entity.id });
      }
    } else if (entity.type === 'polyline') {
      var pts = entityPoints(sketch, entity);
      var n = pts.length;
      var limit = entity.closed ? n : n - 1;
      for (var i = 0; i < limit; i++) {
        var mm = midpoint(pts[i], pts[(i + 1) % n]);
        out.push({ x: mm.x, y: mm.y, pointId: null, kind: 'midpoint', entityId: entity.id });
      }
    }
    return out;
  }

  // 將實體取樣成折線點（顯示、匯出、近似計算共用）
  function sampleEntity(sketch, entity, opts) {
    opts = opts || {};
    if (!entity) return [];
    var curveSegments = Math.max(8, Math.floor(num(opts.curveSegments, 64)));
    var i, pts, c;
    switch (entity.type) {
      case 'point': {
        var p = getPoint(sketch, entity.point);
        return p ? [{ x: p.x, y: p.y }] : [];
      }
      case 'line': {
        var ends = lineEndpoints(sketch, entity);
        return ends
          ? [{ x: ends.a.x, y: ends.a.y }, { x: ends.b.x, y: ends.b.y }]
          : [];
      }
      case 'circle': {
        c = getPoint(sketch, entity.center);
        if (!c) return [];
        pts = [];
        for (i = 0; i < curveSegments; i++) {
          pts.push(polar(c.x, c.y, entity.r, 360 * i / curveSegments));
        }
        return pts;
      }
      case 'arc': {
        c = getPoint(sketch, entity.center);
        if (!c) return [];
        var sweep = sweepDeg(entity.startAngle, entity.endAngle);
        var seg = Math.max(2, Math.round(curveSegments * sweep / 360));
        pts = [];
        for (i = 0; i <= seg; i++) {
          pts.push(arcPoint(c, entity.r, entity.startAngle + sweep * i / seg));
        }
        return pts;
      }
      case 'ellipse': {
        c = getPoint(sketch, entity.center);
        if (!c) return [];
        pts = [];
        for (i = 0; i < curveSegments; i++) {
          pts.push(ellipsePoint(c, entity.rx, entity.ry, entity.rotation,
            360 * i / curveSegments));
        }
        return pts;
      }
      case 'polyline': {
        return entityPoints(sketch, entity).map(function (q) {
          return { x: q.x, y: q.y };
        });
      }
      case 'spline': {
        pts = entityPoints(sketch, entity).map(function (q) {
          return { x: q.x, y: q.y };
        });
        return sampleCatmullRom(pts, !!entity.closed,
          Math.max(2, Math.floor(num(opts.splineSegments, 16))));
      }
      default:
        return [];
    }
  }

  function isClosedEntity(entity) {
    if (!entity) return false;
    if (entity.type === 'circle' || entity.type === 'ellipse') return true;
    if ((entity.type === 'polyline' || entity.type === 'spline') && entity.closed) return true;
    return false;
  }

  function entityLength(sketch, entity) {
    if (!entity) return 0;
    switch (entity.type) {
      case 'point':
        return 0;
      case 'line': {
        var ends = lineEndpoints(sketch, entity);
        return ends ? dist(ends.a, ends.b) : 0;
      }
      case 'circle':
        return TAU * Math.abs(num(entity.r));
      case 'arc':
        return Math.abs(num(entity.r)) *
          degToRad(sweepDeg(entity.startAngle, entity.endAngle));
      case 'ellipse':
        return ellipsePerimeter(entity.rx, entity.ry);
      case 'polyline': {
        var pts = entityPoints(sketch, entity);
        return polylineLength(pts, !!entity.closed);
      }
      case 'spline': {
        var sampled = sampleEntity(sketch, entity, { splineSegments: 32 });
        return polylineLength(sampled, !!entity.closed);
      }
      default:
        return 0;
    }
  }

  function entityBBox(sketch, entity) {
    if (!entity) return null;
    var c;
    switch (entity.type) {
      case 'circle': {
        c = getPoint(sketch, entity.center);
        if (!c) return null;
        return makeBBox(c.x - entity.r, c.y - entity.r, c.x + entity.r, c.y + entity.r);
      }
      case 'arc': {
        c = getPoint(sketch, entity.center);
        if (!c) return null;
        // 端點 + 落在弧上的四個象限極值點
        var pts = [
          arcPoint(c, entity.r, entity.startAngle),
          arcPoint(c, entity.r, entity.endAngle)
        ];
        [0, 90, 180, 270].forEach(function (ang) {
          if (angleOnArc(ang, entity.startAngle, entity.endAngle)) {
            pts.push(arcPoint(c, entity.r, ang));
          }
        });
        return pointsBBox(pts);
      }
      case 'ellipse': {
        c = getPoint(sketch, entity.center);
        if (!c) return null;
        var rot = degToRad(num(entity.rotation));
        var ex = Math.sqrt(
          Math.pow(entity.rx * Math.cos(rot), 2) +
          Math.pow(entity.ry * Math.sin(rot), 2));
        var ey = Math.sqrt(
          Math.pow(entity.rx * Math.sin(rot), 2) +
          Math.pow(entity.ry * Math.cos(rot), 2));
        return makeBBox(c.x - ex, c.y - ey, c.x + ex, c.y + ey);
      }
      case 'spline':
        return pointsBBox(sampleEntity(sketch, entity));
      default:
        return pointsBBox(entityPoints(sketch, entity));
    }
  }

  // 封閉實體面積；開放實體回傳 0
  function entityArea(sketch, entity) {
    if (!entity) return 0;
    if (entity.type === 'circle') return PI * entity.r * entity.r;
    if (entity.type === 'ellipse') return PI * entity.rx * entity.ry;
    if (isClosedEntity(entity)) {
      return polygonArea(sampleEntity(sketch, entity));
    }
    return 0;
  }

  function entityCentroid(sketch, entity) {
    if (!entity) return null;
    var c = entityCenter(sketch, entity);
    if (entity.type === 'circle' || entity.type === 'ellipse') {
      return c ? { x: c.x, y: c.y } : null;
    }
    if (isClosedEntity(entity)) {
      return polygonCentroid(sampleEntity(sketch, entity));
    }
    var pts = sampleEntity(sketch, entity, { curveSegments: 48 });
    if (pts.length === 0) return null;
    if (pts.length === 1) return pts[0];
    // 線形心：依段長加權中點
    var total = 0, sx = 0, sy = 0;
    var closed = isClosedEntity(entity);
    var limit = closed ? pts.length : pts.length - 1;
    for (var i = 0; i < limit; i++) {
      var a = pts[i];
      var b = pts[(i + 1) % pts.length];
      var len = dist(a, b);
      total += len;
      sx += (a.x + b.x) / 2 * len;
      sy += (a.y + b.y) / 2 * len;
    }
    if (total < EPS) return pts[0];
    return { x: sx / total, y: sy / total };
  }

  // 點到實體的最短距離與最近點（點選命中測試用）
  function distanceToEntity(sketch, entity, p) {
    if (!entity || !p) return { distance: Infinity, point: null };
    var c, i;
    switch (entity.type) {
      case 'point': {
        var q = getPoint(sketch, entity.point);
        return q
          ? { distance: dist(p, q), point: { x: q.x, y: q.y } }
          : { distance: Infinity, point: null };
      }
      case 'line': {
        var ends = lineEndpoints(sketch, entity);
        if (!ends) return { distance: Infinity, point: null };
        var hit = pointSegmentDistance(p, ends.a, ends.b);
        return { distance: hit.distance, point: hit.point, t: hit.t };
      }
      case 'circle': {
        c = getPoint(sketch, entity.center);
        if (!c) return { distance: Infinity, point: null };
        var d = dist(p, c);
        var ang = d < EPS ? 0 : vAngleDeg(vSub(p, c));
        return {
          distance: Math.abs(d - entity.r),
          point: arcPoint(c, entity.r, ang)
        };
      }
      case 'arc': {
        c = getPoint(sketch, entity.center);
        if (!c) return { distance: Infinity, point: null };
        var angA = vAngleDeg(vSub(p, c));
        if (angleOnArc(angA, entity.startAngle, entity.endAngle)) {
          return {
            distance: Math.abs(dist(p, c) - entity.r),
            point: arcPoint(c, entity.r, angA)
          };
        }
        var s = arcPoint(c, entity.r, entity.startAngle);
        var e = arcPoint(c, entity.r, entity.endAngle);
        return dist(p, s) <= dist(p, e)
          ? { distance: dist(p, s), point: s }
          : { distance: dist(p, e), point: e };
      }
      default: {
        // polyline / spline / ellipse：取樣後逐段量測
        var pts = sampleEntity(sketch, entity, { curveSegments: 96 });
        if (pts.length === 0) return { distance: Infinity, point: null };
        if (pts.length === 1) return { distance: dist(p, pts[0]), point: pts[0] };
        var closed = isClosedEntity(entity);
        var limit = closed ? pts.length : pts.length - 1;
        var best = { distance: Infinity, point: null };
        for (i = 0; i < limit; i++) {
          var h = pointSegmentDistance(p, pts[i], pts[(i + 1) % pts.length]);
          if (h.distance < best.distance) {
            best = { distance: h.distance, point: h.point };
          }
        }
        return best;
      }
    }
  }

  function sketchBBox(sketch, opts) {
    opts = opts || {};
    var bb = null;
    listEntities(sketch).forEach(function (e) {
      if (opts.visibleOnly && !isEntityVisible(sketch, e)) return;
      if (opts.skipConstruction && e.construction) return;
      bb = bboxUnion(bb, entityBBox(sketch, e));
    });
    if (!bb && opts.includePoints) {
      bb = pointsBBox(listPoints(sketch));
    }
    return bb;
  }

  function totalLength(sketch, opts) {
    opts = opts || {};
    var sum = 0;
    listEntities(sketch).forEach(function (e) {
      if (opts.visibleOnly && !isEntityVisible(sketch, e)) return;
      if (opts.skipConstruction && e.construction) return;
      if (opts.layer && e.layer !== opts.layer) return;
      sum += entityLength(sketch, e);
    });
    return sum;
  }

  function sketchStats(sketch) {
    var byType = {};
    var construction = 0;
    listEntities(sketch).forEach(function (e) {
      byType[e.type] = (byType[e.type] || 0) + 1;
      if (e.construction) construction += 1;
    });
    var bb = sketchBBox(sketch);
    return {
      name: sketch.name,
      units: sketch.units,
      pointCount: keysOf(sketch.points).length,
      entityCount: keysOf(sketch.entities).length,
      constraintCount: sketch.constraints.length,
      dimensionCount: sketch.dimensions.length,
      layerCount: sketch.layers.length,
      byType: byType,
      constructionCount: construction,
      totalLength: totalLength(sketch),
      bbox: bb
    };
  }

  /* ================================================================
     封閉輪廓（closed profiles）
     直線段（含聚合線拆段）組成平面圖，以半邊（half-edge）面遍歷
     找出所有面：每個有向邊在終點選「與來向反方向夾角最順時針」
     的下一邊，即可沿面左側繞行；有號面積為正者為內部面，
     負者為外無限面（捨棄）。圓/橢圓/封閉聚合線/樣條直接成輪廓。
     ================================================================ */

  function collectSegments(sketch, opts) {
    opts = opts || {};
    var segments = [];
    listEntities(sketch).forEach(function (e) {
      if (e.construction && !opts.includeConstruction) return;
      if (opts.visibleOnly && !isEntityVisible(sketch, e)) return;
      if (e.type === 'line') {
        segments.push({ a: e.p1, b: e.p2, entityId: e.id });
      } else if (e.type === 'polyline' && !e.closed) {
        for (var i = 0; i + 1 < e.points.length; i++) {
          segments.push({ a: e.points[i], b: e.points[i + 1], entityId: e.id });
        }
      }
    });
    return segments.filter(function (s) {
      var a = getPoint(sketch, s.a);
      var b = getPoint(sketch, s.b);
      return a && b && dist(a, b) > GEOM_EPS;
    });
  }

  function faceProfilesFromSegments(sketch, segments) {
    // 鄰接表：pointId -> [{to, entityId, angle}]
    var adj = {};
    function addHalf(from, to, entityId) {
      var a = getPoint(sketch, from);
      var b = getPoint(sketch, to);
      if (!a || !b) return;
      if (!adj[from]) adj[from] = [];
      adj[from].push({
        from: from,
        to: to,
        entityId: entityId,
        angle: Math.atan2(b.y - a.y, b.x - a.x)
      });
    }
    segments.forEach(function (s) {
      addHalf(s.a, s.b, s.entityId);
      addHalf(s.b, s.a, s.entityId);
    });
    keysOf(adj).forEach(function (pid) {
      adj[pid].sort(function (x, y) { return x.angle - y.angle; });
    });

    function nextHalf(edge) {
      // 在 edge.to 處，找方向角「小於來向反方向、且最接近」者（順時針前一條）
      var outs = adj[edge.to] || [];
      if (outs.length === 0) return null;
      var backAngle = Math.atan2(
        getPoint(sketch, edge.from).y - getPoint(sketch, edge.to).y,
        getPoint(sketch, edge.from).x - getPoint(sketch, edge.to).x);
      var best = null;
      var bestDelta = Infinity;
      outs.forEach(function (cand) {
        // 由 backAngle 順時針轉到 cand.angle 的量 (0, 2π]
        var delta = backAngle - cand.angle;
        while (delta <= EPS) delta += TAU;
        while (delta > TAU) delta -= TAU;
        if (delta < bestDelta) { bestDelta = delta; best = cand; }
      });
      return best;
    }

    var visited = {};
    var profiles = [];
    keysOf(adj).forEach(function (pid) {
      adj[pid].forEach(function (start) {
        var startKey = start.from + '>' + start.to + ':' + start.entityId;
        if (visited[startKey]) return;
        var loop = [];
        var entityIds = [];
        var edge = start;
        var guard = 0;
        var maxSteps = segments.length * 2 + 4;
        while (edge && guard < maxSteps) {
          var key = edge.from + '>' + edge.to + ':' + edge.entityId;
          if (visited[key] && edge !== start) break;
          visited[key] = true;
          loop.push(edge.from);
          if (entityIds.indexOf(edge.entityId) < 0) entityIds.push(edge.entityId);
          edge = nextHalf(edge);
          guard += 1;
          if (edge && edge.from === start.from && edge.to === start.to &&
              edge.entityId === start.entityId) {
            break;
          }
        }
        if (loop.length < 3) return;
        var pts = loop.map(function (id) {
          var p = getPoint(sketch, id);
          return { x: p.x, y: p.y };
        });
        var signed = polygonSignedArea(pts);
        // 正面積 = 逆時針內部面；負 = 外面或洞的反向遍歷，捨棄
        if (signed <= GEOM_EPS) return;
        profiles.push({
          kind: 'lines',
          pointIds: loop.slice(),
          entityIds: entityIds,
          points: pts,
          area: signed,
          perimeter: polygonPerimeter(pts, true),
          centroid: polygonCentroid(pts),
          bbox: pointsBBox(pts),
          closed: true
        });
      });
    });
    return profiles;
  }

  function closedProfiles(sketch, opts) {
    opts = opts || {};
    var profiles = faceProfilesFromSegments(sketch, collectSegments(sketch, opts));
    listEntities(sketch).forEach(function (e) {
      if (e.construction && !opts.includeConstruction) return;
      if (opts.visibleOnly && !isEntityVisible(sketch, e)) return;
      if (!isClosedEntity(e)) return;
      var pts = sampleEntity(sketch, e, { curveSegments: 96 });
      if (pts.length < 3) return;
      profiles.push({
        kind: e.type,
        pointIds: entityPointIds(e),
        entityIds: [e.id],
        points: pts,
        area: entityArea(sketch, e),
        perimeter: entityLength(sketch, e),
        centroid: entityCentroid(sketch, e),
        bbox: entityBBox(sketch, e),
        closed: true
      });
    });
    profiles.sort(function (a, b) { return b.area - a.area; });
    return profiles;
  }

  // 最大輪廓視為板材外形，其內部的圓/封閉輪廓視為孔，估算淨面積。
  function netProfileArea(sketch, opts) {
    var profiles = closedProfiles(sketch, opts);
    if (profiles.length === 0) {
      return { grossArea: 0, holeArea: 0, netArea: 0, holes: [], outer: null };
    }
    var outer = profiles[0];
    var holes = [];
    var holeArea = 0;
    for (var i = 1; i < profiles.length; i++) {
      var p = profiles[i];
      if (p.centroid && pointInPolygon(p.centroid, outer.points)) {
        holes.push(p);
        holeArea += p.area;
      }
    }
    return {
      grossArea: outer.area,
      holeArea: holeArea,
      netArea: Math.max(0, outer.area - holeArea),
      holes: holes,
      outer: outer
    };
  }

  var MATERIALS = {
    steel: { label: '鋼', density: 7.85 },
    stainless: { label: '不鏽鋼', density: 7.93 },
    aluminum: { label: '鋁合金', density: 2.70 },
    copper: { label: '銅', density: 8.96 },
    brass: { label: '黃銅', density: 8.50 },
    titanium: { label: '鈦合金', density: 4.51 },
    acrylic: { label: '壓克力', density: 1.18 },
    plywood: { label: '合板', density: 0.60 }
  };

  // 板材質量估算（示意）：淨面積(mm²) × 厚度(mm) × 密度(g/cm³) / 1000 = g
  function plateMass(sketch, thickness, material) {
    var mat = MATERIALS[material] || MATERIALS.steel;
    var net = netProfileArea(sketch);
    var volumeCm3 = net.netArea * Math.abs(num(thickness)) / 1000;
    return {
      material: material || 'steel',
      materialLabel: mat.label,
      density: mat.density,
      thickness: Math.abs(num(thickness)),
      netArea: net.netArea,
      holeArea: net.holeArea,
      volumeCm3: volumeCm3,
      massGrams: volumeCm3 * mat.density,
      note: '示意估算，未計圓角與加工餘量'
    };
  }

  /* ================================================================
     約束（constraints）
     constraint = {id, type, refs:[id...], value, enabled, name?}
     refs 可為點 id 或實體 id，依類型而定（見 CONSTRAINT_TYPES.refs 說明）。
     每種約束提供殘差向量 residual(sketch, c) -> [r...]，理想值全為 0；
     長度類殘差單位為 mm，角度類以「弧度 × 特徵長度」縮放回 mm 量級，
     讓 LM 求解器各方程式權重相近。
     ================================================================ */

  var CONSTRAINT_TYPES = {
    coincident: {
      label: '重合', refs: '點, 點', residuals: 2, value: false,
      hint: '兩點位置相同'
    },
    horizontal: {
      label: '水平', refs: '直線 或 點, 點', residuals: 1, value: false,
      hint: '直線或兩點連線為水平'
    },
    vertical: {
      label: '垂直（鉛直）', refs: '直線 或 點, 點', residuals: 1, value: false,
      hint: '直線或兩點連線為鉛直'
    },
    parallel: {
      label: '平行', refs: '直線, 直線', residuals: 1, value: false,
      hint: '兩直線方向平行'
    },
    perpendicular: {
      label: '互相垂直', refs: '直線, 直線', residuals: 1, value: false,
      hint: '兩直線夾角 90°'
    },
    distance: {
      label: '距離', refs: '點, 點', residuals: 1, value: true,
      hint: '兩點距離 = value'
    },
    distanceX: {
      label: '水平距離', refs: '點, 點', residuals: 1, value: true,
      hint: 'x 差（有號）= value'
    },
    distanceY: {
      label: '鉛直距離', refs: '點, 點', residuals: 1, value: true,
      hint: 'y 差（有號）= value'
    },
    length: {
      label: '長度', refs: '直線', residuals: 1, value: true,
      hint: '直線長度 = value'
    },
    pointLineDistance: {
      label: '點線距離', refs: '點, 直線', residuals: 1, value: true,
      hint: '點到直線距離 = value'
    },
    angle: {
      label: '角度', refs: '直線, 直線', residuals: 1, value: true,
      hint: '兩直線夾角（度）= value'
    },
    radius: {
      label: '半徑', refs: '圓/弧', residuals: 1, value: true,
      hint: '半徑 = value'
    },
    diameter: {
      label: '直徑', refs: '圓/弧', residuals: 1, value: true,
      hint: '直徑 = value'
    },
    equalLength: {
      label: '等長', refs: '直線, 直線', residuals: 1, value: false,
      hint: '兩直線長度相等'
    },
    equalRadius: {
      label: '等半徑', refs: '圓/弧, 圓/弧', residuals: 1, value: false,
      hint: '兩圓/弧半徑相等'
    },
    tangent: {
      label: '相切', refs: '直線, 圓/弧 或 圓, 圓', residuals: 1, value: false,
      hint: '直線與圓相切，或兩圓外切'
    },
    pointOnLine: {
      label: '點在線上', refs: '點, 直線', residuals: 1, value: false,
      hint: '點落在直線（無限延伸）上'
    },
    pointOnCircle: {
      label: '點在圓上', refs: '點, 圓/弧', residuals: 1, value: false,
      hint: '點落在圓周上'
    },
    concentric: {
      label: '同心', refs: '圓/弧, 圓/弧', residuals: 2, value: false,
      hint: '兩圓/弧圓心重合'
    },
    midpoint: {
      label: '中點', refs: '點, 直線', residuals: 2, value: false,
      hint: '點為直線中點'
    },
    collinear: {
      label: '共線', refs: '點, 點, 點', residuals: 1, value: false,
      hint: '三點共線'
    },
    symmetric: {
      label: '對稱', refs: '點, 點, 對稱軸直線（或對稱中心點）',
      residuals: 2, value: false,
      hint: '兩點對直線或點對稱'
    },
    fixed: {
      label: '固定', refs: '點', residuals: 2, value: false,
      hint: '點固定於目前位置，不參與求解'
    }
  };

  function constraintLabel(type) {
    var def = CONSTRAINT_TYPES[type];
    return def ? def.label : String(type);
  }

  function addConstraint(sketch, type, refs, value, opts) {
    requireSketch(sketch);
    opts = opts || {};
    if (!CONSTRAINT_TYPES[type]) {
      throw new Error('未知的約束類型：' + type);
    }
    var constraint = {
      id: opts.id || nextId(sketch, 'constraint', 'c'),
      type: type,
      refs: (refs || []).slice(),
      value: value === undefined || value === null ? null : num(value),
      enabled: opts.enabled !== false
    };
    if (opts.name) constraint.name = String(opts.name);
    if (type === 'fixed' && constraint.refs[0]) {
      var p = getPoint(sketch, constraint.refs[0]);
      if (p) {
        p.fixed = true;
        constraint.anchor = { x: p.x, y: p.y };
      }
    }
    sketch.constraints.push(constraint);
    return constraint.id;
  }

  function getConstraint(sketch, constraintId) {
    for (var i = 0; i < sketch.constraints.length; i++) {
      if (sketch.constraints[i].id === constraintId) return sketch.constraints[i];
    }
    return null;
  }

  function removeConstraint(sketch, constraintId) {
    var before = sketch.constraints.length;
    var target = getConstraint(sketch, constraintId);
    sketch.constraints = sketch.constraints.filter(function (c) {
      return c.id !== constraintId;
    });
    if (target && target.type === 'fixed' && target.refs[0]) {
      // 沒有其他 fixed 約束時解除固定
      var stillFixed = sketch.constraints.some(function (c) {
        return c.type === 'fixed' && c.refs[0] === target.refs[0];
      });
      if (!stillFixed) setPointFixed(sketch, target.refs[0], false);
    }
    return sketch.constraints.length < before;
  }

  function setConstraintEnabled(sketch, constraintId, enabled) {
    var c = getConstraint(sketch, constraintId);
    if (!c) return false;
    c.enabled = !!enabled;
    return true;
  }

  function setConstraintValue(sketch, constraintId, value) {
    var c = getConstraint(sketch, constraintId);
    if (!c) return false;
    c.value = num(value);
    return true;
  }

  function constraintsForRef(sketch, refId) {
    return sketch.constraints.filter(function (c) {
      return c.refs.indexOf(refId) >= 0;
    });
  }

  /* ---- 殘差輔助：依 refs 取幾何 ---- */

  function refPoint(sketch, ref) {
    return getPoint(sketch, ref);
  }

  function refLineEnds(sketch, ref) {
    var e = getEntity(sketch, ref);
    if (!e || e.type !== 'line') return null;
    return lineEndpoints(sketch, e);
  }

  function refCircle(sketch, ref) {
    var e = getEntity(sketch, ref);
    if (!e || (e.type !== 'circle' && e.type !== 'arc')) return null;
    var c = getPoint(sketch, e.center);
    if (!c) return null;
    return { entity: e, center: c, r: e.r };
  }

  // horizontal/vertical 支援 [line] 或 [p, p] 兩種 refs
  function hvEnds(sketch, refs) {
    if (refs.length >= 2) {
      var a = refPoint(sketch, refs[0]);
      var b = refPoint(sketch, refs[1]);
      if (a && b) return { a: a, b: b };
    }
    return refLineEnds(sketch, refs[0]);
  }

  function lineDir(ends) {
    return vUnit(vSub(ends.b, ends.a));
  }

  function angleScale(endsA, endsB) {
    var la = endsA ? dist(endsA.a, endsA.b) : 0;
    var lb = endsB ? dist(endsB.a, endsB.b) : 0;
    return Math.max(10, Math.min(la || 10, lb || 10));
  }

  /* ---- 各約束殘差 ---- */

  var RESIDUALS = {
    coincident: function (sketch, c) {
      var a = refPoint(sketch, c.refs[0]);
      var b = refPoint(sketch, c.refs[1]);
      if (!a || !b) return [0, 0];
      return [a.x - b.x, a.y - b.y];
    },

    horizontal: function (sketch, c) {
      var ends = hvEnds(sketch, c.refs);
      if (!ends) return [0];
      return [ends.b.y - ends.a.y];
    },

    vertical: function (sketch, c) {
      var ends = hvEnds(sketch, c.refs);
      if (!ends) return [0];
      return [ends.b.x - ends.a.x];
    },

    parallel: function (sketch, c) {
      var ea = refLineEnds(sketch, c.refs[0]);
      var eb = refLineEnds(sketch, c.refs[1]);
      if (!ea || !eb) return [0];
      var da = lineDir(ea);
      // cross(單位方向A, 向量B) = |B|·sin(夾角)，單位 mm；
      // 用原始向量而非單位向量，避免求解器靠拉長線段降低角度誤差。
      return [vCross(da, vSub(eb.b, eb.a))];
    },

    perpendicular: function (sketch, c) {
      var ea = refLineEnds(sketch, c.refs[0]);
      var eb = refLineEnds(sketch, c.refs[1]);
      if (!ea || !eb) return [0];
      var da = lineDir(ea);
      // dot(單位方向A, 向量B) = |B|·cos(夾角)，理由同 parallel
      return [vDot(da, vSub(eb.b, eb.a))];
    },

    distance: function (sketch, c) {
      var a = refPoint(sketch, c.refs[0]);
      var b = refPoint(sketch, c.refs[1]);
      if (!a || !b) return [0];
      return [dist(a, b) - Math.abs(num(c.value))];
    },

    distanceX: function (sketch, c) {
      var a = refPoint(sketch, c.refs[0]);
      var b = refPoint(sketch, c.refs[1]);
      if (!a || !b) return [0];
      return [(b.x - a.x) - num(c.value)];
    },

    distanceY: function (sketch, c) {
      var a = refPoint(sketch, c.refs[0]);
      var b = refPoint(sketch, c.refs[1]);
      if (!a || !b) return [0];
      return [(b.y - a.y) - num(c.value)];
    },

    length: function (sketch, c) {
      var ends = refLineEnds(sketch, c.refs[0]);
      if (!ends) return [0];
      return [dist(ends.a, ends.b) - Math.abs(num(c.value))];
    },

    pointLineDistance: function (sketch, c) {
      var p = refPoint(sketch, c.refs[0]);
      var ends = refLineEnds(sketch, c.refs[1]);
      if (!p || !ends) return [0];
      return [pointLineDistance(p, ends.a, ends.b) - Math.abs(num(c.value))];
    },

    angle: function (sketch, c) {
      var ea = refLineEnds(sketch, c.refs[0]);
      var eb = refLineEnds(sketch, c.refs[1]);
      if (!ea || !eb) return [0];
      var angA = segmentAngleDeg(ea.a, ea.b);
      var angB = segmentAngleDeg(eb.a, eb.b);
      // 直線夾角取 [0,180)：方向反轉不改變夾角
      var diff = Math.abs(wrapDeg(angB - angA));
      if (diff > 90 && Math.abs(num(c.value)) <= 90) {
        // 目標為銳角時，以補角等價（直線無方向）
        diff = 180 - diff;
      }
      var errDeg = diff - Math.abs(num(c.value));
      return [degToRad(errDeg) * angleScale(ea, eb)];
    },

    radius: function (sketch, c) {
      var circ = refCircle(sketch, c.refs[0]);
      if (!circ) return [0];
      return [circ.r - Math.abs(num(c.value))];
    },

    diameter: function (sketch, c) {
      var circ = refCircle(sketch, c.refs[0]);
      if (!circ) return [0];
      return [2 * circ.r - Math.abs(num(c.value))];
    },

    equalLength: function (sketch, c) {
      var ea = refLineEnds(sketch, c.refs[0]);
      var eb = refLineEnds(sketch, c.refs[1]);
      if (!ea || !eb) return [0];
      return [dist(ea.a, ea.b) - dist(eb.a, eb.b)];
    },

    equalRadius: function (sketch, c) {
      var ca = refCircle(sketch, c.refs[0]);
      var cb = refCircle(sketch, c.refs[1]);
      if (!ca || !cb) return [0];
      return [ca.r - cb.r];
    },

    tangent: function (sketch, c) {
      var ends = refLineEnds(sketch, c.refs[0]);
      var circ = refCircle(sketch, c.refs[1]);
      if (ends && circ) {
        return [pointLineDistance(circ.center, ends.a, ends.b) - circ.r];
      }
      var ca = refCircle(sketch, c.refs[0]);
      var cb = refCircle(sketch, c.refs[1]);
      if (ca && cb) {
        // 外切：圓心距 = r1 + r2
        return [dist(ca.center, cb.center) - (ca.r + cb.r)];
      }
      // refs 順序顛倒（圓, 直線）也支援
      var circ2 = refCircle(sketch, c.refs[0]);
      var ends2 = refLineEnds(sketch, c.refs[1]);
      if (circ2 && ends2) {
        return [pointLineDistance(circ2.center, ends2.a, ends2.b) - circ2.r];
      }
      return [0];
    },

    pointOnLine: function (sketch, c) {
      var p = refPoint(sketch, c.refs[0]);
      var ends = refLineEnds(sketch, c.refs[1]);
      if (!p || !ends) return [0];
      return [pointLineSignedDistance(p, ends.a, ends.b)];
    },

    pointOnCircle: function (sketch, c) {
      var p = refPoint(sketch, c.refs[0]);
      var circ = refCircle(sketch, c.refs[1]);
      if (!p || !circ) return [0];
      return [dist(p, circ.center) - circ.r];
    },

    concentric: function (sketch, c) {
      var ca = refCircle(sketch, c.refs[0]);
      var cb = refCircle(sketch, c.refs[1]);
      if (!ca || !cb) return [0, 0];
      return [ca.center.x - cb.center.x, ca.center.y - cb.center.y];
    },

    midpoint: function (sketch, c) {
      var p = refPoint(sketch, c.refs[0]);
      var ends = refLineEnds(sketch, c.refs[1]);
      if (!p || !ends) return [0, 0];
      var m = midpoint(ends.a, ends.b);
      return [p.x - m.x, p.y - m.y];
    },

    collinear: function (sketch, c) {
      var a = refPoint(sketch, c.refs[0]);
      var b = refPoint(sketch, c.refs[1]);
      var p = refPoint(sketch, c.refs[2]);
      if (!a || !b || !p) return [0];
      return [pointLineSignedDistance(p, a, b)];
    },

    symmetric: function (sketch, c) {
      var a = refPoint(sketch, c.refs[0]);
      var b = refPoint(sketch, c.refs[1]);
      if (!a || !b) return [0, 0];
      var axisEnds = refLineEnds(sketch, c.refs[2]);
      if (axisEnds) {
        var m = midpoint(a, b);
        var r1 = pointLineSignedDistance(m, axisEnds.a, axisEnds.b);
        // 連線 a-b 應與軸垂直：dot(單位方向) 縮放
        var dAxis = lineDir(axisEnds);
        return [r1, vDot(dAxis, vSub(b, a))];
      }
      var center = refPoint(sketch, c.refs[2]);
      if (center) {
        var mm = midpoint(a, b);
        return [mm.x - center.x, mm.y - center.y];
      }
      return [0, 0];
    },

    fixed: function (sketch, c) {
      var p = refPoint(sketch, c.refs[0]);
      if (!p) return [0, 0];
      var anchor = c.anchor || p;
      return [p.x - anchor.x, p.y - anchor.y];
    }
  };

  function constraintResidual(sketch, constraint) {
    var fn = RESIDUALS[constraint.type];
    if (!fn) return [];
    var r = fn(sketch, constraint);
    // 防呆：殘差出現 NaN/Infinity 時以大值取代，讓求解器能退步
    return r.map(function (v) { return isNum(v) ? v : 1e6; });
  }

  function constraintResidualNorm(sketch, constraint) {
    var r = constraintResidual(sketch, constraint);
    var s = 0;
    r.forEach(function (v) { s += v * v; });
    return Math.sqrt(s);
  }

  // 目前所有啟用約束的殘差彙總（不求解，純評估）
  function evaluateConstraints(sketch) {
    var items = [];
    var sumSq = 0;
    var count = 0;
    sketch.constraints.forEach(function (c) {
      if (c.enabled === false) return;
      var r = constraintResidual(sketch, c);
      var norm = 0;
      r.forEach(function (v) { norm += v * v; sumSq += v * v; count += 1; });
      items.push({
        id: c.id,
        type: c.type,
        label: constraintLabel(c.type),
        refs: c.refs.slice(),
        value: c.value,
        residual: r,
        norm: Math.sqrt(norm)
      });
    });
    return {
      items: items,
      rms: count > 0 ? Math.sqrt(sumSq / count) : 0,
      maxNorm: items.reduce(function (m, it) { return Math.max(m, it.norm); }, 0),
      equationCount: count
    };
  }

  // 約束 refs 是否都指向存在的點/實體
  function validateConstraintRefs(sketch, constraint) {
    var missing = [];
    constraint.refs.forEach(function (ref) {
      if (!getPoint(sketch, ref) && !getEntity(sketch, ref)) {
        missing.push(ref);
      }
    });
    return { ok: missing.length === 0, missing: missing };
  }

  /* ================================================================
     約束求解器 — Levenberg–Marquardt
     變數向量 x：每個自由點的 (x, y)，每個圓/弧的 r，橢圓的 (rx, ry)。
     固定點（point.fixed）不入向量，等同無限剛性。
     方程：所有啟用約束的殘差堆疊 F(x)，目標 min ||F||²。
     Jacobian 以前向差分數值求得；每步解 (JᵀJ + λ·diag(JᵀJ)) δ = -JᵀF，
     試探步使殘差下降才接受並減 λ，否則加 λ 重試（標準 LM 流程）。
     半徑變數下限保護：試探值 < 0.001 時夾住，避免圓翻面發散。
     ================================================================ */

  function collectVariables(sketch) {
    var vars = [];
    listPoints(sketch).forEach(function (p) {
      if (p.fixed) return;
      vars.push({ kind: 'pointX', id: p.id });
      vars.push({ kind: 'pointY', id: p.id });
    });
    listEntities(sketch).forEach(function (e) {
      if (e.type === 'circle' || e.type === 'arc') {
        vars.push({ kind: 'radius', id: e.id });
      } else if (e.type === 'ellipse') {
        vars.push({ kind: 'ellipseRx', id: e.id });
        vars.push({ kind: 'ellipseRy', id: e.id });
      }
    });
    return vars;
  }

  function packVariables(sketch, vars) {
    return vars.map(function (v) {
      if (v.kind === 'pointX') return sketch.points[v.id].x;
      if (v.kind === 'pointY') return sketch.points[v.id].y;
      if (v.kind === 'radius') return sketch.entities[v.id].r;
      if (v.kind === 'ellipseRx') return sketch.entities[v.id].rx;
      if (v.kind === 'ellipseRy') return sketch.entities[v.id].ry;
      return 0;
    });
  }

  function unpackVariables(sketch, vars, x) {
    vars.forEach(function (v, i) {
      var value = x[i];
      if (v.kind === 'pointX') sketch.points[v.id].x = value;
      else if (v.kind === 'pointY') sketch.points[v.id].y = value;
      else if (v.kind === 'radius') sketch.entities[v.id].r = Math.max(0.001, value);
      else if (v.kind === 'ellipseRx') sketch.entities[v.id].rx = Math.max(0.001, value);
      else if (v.kind === 'ellipseRy') sketch.entities[v.id].ry = Math.max(0.001, value);
    });
  }

  function activeConstraints(sketch) {
    return sketch.constraints.filter(function (c) {
      return c.enabled !== false && validateConstraintRefs(sketch, c).ok;
    });
  }

  function residualVector(sketch, constraints) {
    var out = [];
    constraints.forEach(function (c) {
      var r = constraintResidual(sketch, c);
      for (var i = 0; i < r.length; i++) out.push(r[i]);
    });
    return out;
  }

  function sumSquares(vec) {
    var s = 0;
    for (var i = 0; i < vec.length; i++) s += vec[i] * vec[i];
    return s;
  }

  // 數值 Jacobian（前向差分）；會暫時擾動草圖，結束後還原 x0
  function numericJacobian(sketch, vars, constraints, x0, f0) {
    var m = f0.length;
    var n = vars.length;
    var J = [];
    for (var i = 0; i < m; i++) J.push(new Array(n).fill(0));
    var x = x0.slice();
    for (var j = 0; j < n; j++) {
      var h = 1e-6 * Math.max(1, Math.abs(x0[j]));
      x[j] = x0[j] + h;
      unpackVariables(sketch, vars, x);
      var f = residualVector(sketch, constraints);
      for (var r = 0; r < m; r++) {
        J[r][j] = (f[r] - f0[r]) / h;
      }
      x[j] = x0[j];
    }
    unpackVariables(sketch, vars, x0);
    return J;
  }

  // 解線性系統 A δ = b（高斯消去 + 部分主元）；奇異回傳 null
  function solveLinearSystem(Ain, bin) {
    var n = bin.length;
    if (n === 0) return [];
    var A = Ain.map(function (row) { return row.slice(); });
    var b = bin.slice();
    var col, row, k;
    for (col = 0; col < n; col++) {
      var pivot = col;
      var best = Math.abs(A[col][col]);
      for (row = col + 1; row < n; row++) {
        if (Math.abs(A[row][col]) > best) {
          best = Math.abs(A[row][col]);
          pivot = row;
        }
      }
      if (best < 1e-14) return null;
      if (pivot !== col) {
        var tmpRow = A[col]; A[col] = A[pivot]; A[pivot] = tmpRow;
        var tmpB = b[col]; b[col] = b[pivot]; b[pivot] = tmpB;
      }
      for (row = col + 1; row < n; row++) {
        var factor = A[row][col] / A[col][col];
        if (factor === 0) continue;
        for (k = col; k < n; k++) A[row][k] -= factor * A[col][k];
        b[row] -= factor * b[col];
      }
    }
    var x = new Array(n).fill(0);
    for (row = n - 1; row >= 0; row--) {
      var s = b[row];
      for (k = row + 1; k < n; k++) s -= A[row][k] * x[k];
      x[row] = s / A[row][row];
    }
    return x;
  }

  // 矩陣秩估計（列梯形消去 + 相對容差），供 DOF 估算
  function matrixRank(J, tol) {
    if (!J || J.length === 0 || J[0].length === 0) return 0;
    var A = J.map(function (row) { return row.slice(); });
    var m = A.length;
    var n = A[0].length;
    var maxAbs = 0;
    A.forEach(function (row) {
      row.forEach(function (v) { maxAbs = Math.max(maxAbs, Math.abs(v)); });
    });
    if (maxAbs < EPS) return 0;
    var threshold = (tol === undefined ? 1e-8 : tol) * maxAbs;
    var rank = 0;
    var row = 0;
    for (var col = 0; col < n && row < m; col++) {
      var pivot = -1;
      var best = threshold;
      for (var i = row; i < m; i++) {
        if (Math.abs(A[i][col]) > best) {
          best = Math.abs(A[i][col]);
          pivot = i;
        }
      }
      if (pivot < 0) continue;
      var tmp = A[row]; A[row] = A[pivot]; A[pivot] = tmp;
      var pivVal = A[row][col];
      for (var r = 0; r < m; r++) {
        if (r === row) continue;
        var factor = A[r][col] / pivVal;
        if (factor === 0) continue;
        for (var k = col; k < n; k++) A[r][k] -= factor * A[row][k];
      }
      rank += 1;
      row += 1;
    }
    return rank;
  }

  function solve(sketch, opts) {
    requireSketch(sketch);
    opts = opts || {};
    var maxIterations = Math.max(1, Math.floor(num(opts.iterations, 100)));
    var tolerance = opts.tolerance === undefined ? 1e-9 : Math.abs(num(opts.tolerance));
    var constraints = activeConstraints(sketch);
    var vars = collectVariables(sketch);
    var n = vars.length;

    function result(ok, residual, iterations, message) {
      var evaluated = evaluateConstraints(sketch);
      var conflicts = evaluated.items
        .filter(function (it) { return it.norm > Math.max(1e-6, tolerance * 100); })
        .sort(function (a, b) { return b.norm - a.norm; })
        .map(function (it) { return it.id; });
      return {
        ok: ok,
        residual: residual,
        rms: evaluated.rms,
        iterations: iterations,
        variableCount: n,
        equationCount: evaluated.equationCount,
        dofEstimate: estimateDof(sketch, vars, constraints),
        conflicts: conflicts,
        message: message || (ok ? '求解收斂' : '求解未收斂（可能過約束或互相衝突）')
      };
    }

    if (constraints.length === 0) {
      return result(true, 0, 0, '無啟用約束');
    }
    if (n === 0) {
      var fFixed = residualVector(sketch, constraints);
      var rmsFixed = Math.sqrt(sumSquares(fFixed) / Math.max(1, fFixed.length));
      return result(rmsFixed <= Math.max(tolerance, 1e-9), rmsFixed, 0,
        '全部點已固定，僅評估殘差');
    }

    var x = packVariables(sketch, vars);
    unpackVariables(sketch, vars, x);
    var f = residualVector(sketch, constraints);
    var cost = sumSquares(f);
    var lambda = num(opts.initialLambda, 1e-3);
    var iterations = 0;

    function rmsOf(costValue, m) {
      return Math.sqrt(costValue / Math.max(1, m));
    }

    if (rmsOf(cost, f.length) <= tolerance) {
      return result(true, rmsOf(cost, f.length), 0);
    }

    for (var iter = 0; iter < maxIterations; iter++) {
      iterations = iter + 1;
      var J = numericJacobian(sketch, vars, constraints, x, f);
      var m = f.length;

      // 正規方程矩陣 JᵀJ 與梯度 JᵀF
      var JTJ = [];
      var JTF = new Array(n).fill(0);
      var i, j, r;
      for (i = 0; i < n; i++) JTJ.push(new Array(n).fill(0));
      for (r = 0; r < m; r++) {
        for (i = 0; i < n; i++) {
          var jri = J[r][i];
          if (jri === 0) continue;
          JTF[i] += jri * f[r];
          for (j = i; j < n; j++) {
            JTJ[i][j] += jri * J[r][j];
          }
        }
      }
      for (i = 0; i < n; i++) {
        for (j = 0; j < i; j++) JTJ[i][j] = JTJ[j][i];
      }

      var accepted = false;
      var innerGuard = 0;
      // 等向阻尼 λ·s·I（Levenberg 形式）而非 λ·diag(JᵀJ)：
      // 後者在弱約束方向阻尼過小，會讓步伐沿近零空間漂移
      // （例如平行約束下端點沿線方向被推到很遠）。等向阻尼
      // 使步伐趨向最小範數解，幾何保持在初始位置附近。
      var diagSum = 0;
      for (i = 0; i < n; i++) diagSum += JTJ[i][i];
      var dampScale = Math.max(1, diagSum / Math.max(1, n));
      while (!accepted && innerGuard < 30) {
        innerGuard += 1;
        var damped = JTJ.map(function (row, idx) {
          var copy = row.slice();
          copy[idx] += lambda * dampScale + 1e-12;
          return copy;
        });
        var negGrad = JTF.map(function (v) { return -v; });
        var delta = solveLinearSystem(damped, negGrad);
        if (!delta) {
          lambda *= 10;
          if (lambda > 1e13) break;
          continue;
        }
        // 步長上限保護，避免遠距離跳躍到鏡像解
        var stepNorm = Math.sqrt(sumSquares(delta));
        var maxStep = num(opts.maxStep, 1000);
        if (stepNorm > maxStep) {
          var scaleDown = maxStep / stepNorm;
          delta = delta.map(function (v) { return v * scaleDown; });
        }
        var xTrial = x.map(function (v, idx) { return v + delta[idx]; });
        unpackVariables(sketch, vars, xTrial);
        var fTrial = residualVector(sketch, constraints);
        var costTrial = sumSquares(fTrial);
        if (isFinite(costTrial) && costTrial < cost) {
          var improvement = cost - costTrial;
          x = xTrial;
          f = fTrial;
          cost = costTrial;
          lambda = Math.max(lambda * 0.3, 1e-12);
          accepted = true;
          if (rmsOf(cost, f.length) <= tolerance) {
            unpackVariables(sketch, vars, x);
            return result(true, rmsOf(cost, f.length), iterations);
          }
          if (improvement <= tolerance * tolerance * Math.max(1, cost)) {
            // 進步量已低於容差量級，視為收斂（或卡在局部最小）
            unpackVariables(sketch, vars, x);
            var finalRms = rmsOf(cost, f.length);
            return result(finalRms <= Math.max(tolerance * 10, 1e-7),
              finalRms, iterations);
          }
        } else {
          lambda *= 10;
          if (lambda > 1e13) break;
        }
      }
      if (!accepted) break;
    }

    unpackVariables(sketch, vars, x);
    var finalResidual = rmsOf(cost, f.length);
    return result(finalResidual <= Math.max(tolerance * 10, 1e-7),
      finalResidual, iterations);
  }

  // 自由度估計（示意）：變數數 − Jacobian 秩。
  // 秩以數值容差判定，退化/冗餘約束下僅供參考，非嚴格 DOF 分析。
  function estimateDof(sketch, vars, constraints) {
    vars = vars || collectVariables(sketch);
    constraints = constraints || activeConstraints(sketch);
    if (vars.length === 0) return 0;
    if (constraints.length === 0) return vars.length;
    var x0 = packVariables(sketch, vars);
    var f0 = residualVector(sketch, constraints);
    var J = numericJacobian(sketch, vars, constraints, x0, f0);
    var rank = matrixRank(J);
    return Math.max(0, vars.length - rank);
  }

  function dofEstimate(sketch) {
    return estimateDof(sketch);
  }

  function isFullyConstrained(sketch, tolerance) {
    var evaluated = evaluateConstraints(sketch);
    var tol = tolerance === undefined ? 1e-6 : Math.abs(num(tolerance));
    return evaluated.rms <= tol && estimateDof(sketch) === 0;
  }

  // 拖曳點並即時求解：暫時固定被拖點到目標位置，解完還原固定狀態
  function dragPointAndSolve(sketch, pointId, x, y, opts) {
    var p = getPoint(sketch, pointId);
    if (!p) return { ok: false, residual: Infinity, message: '找不到點' };
    var wasFixed = p.fixed;
    p.x = num(x, p.x);
    p.y = num(y, p.y);
    p.fixed = true;
    var res = solve(sketch, opts);
    p.fixed = wasFixed;
    return res;
  }

  // 偵測互相衝突/冗餘：求解後殘差仍高者為衝突候選
  function diagnoseConstraints(sketch, opts) {
    var before = evaluateConstraints(sketch);
    var solved = solve(sketch, opts);
    var after = evaluateConstraints(sketch);
    var redundantHint = [];
    // 方程數 > 變數數且仍收斂，代表可能有冗餘約束（示意判斷）
    if (solved.ok && after.equationCount > solved.variableCount) {
      redundantHint.push('方程數多於變數數，可能存在冗餘約束（示意）');
    }
    return {
      ok: solved.ok,
      residualBefore: before.rms,
      residualAfter: after.rms,
      dofEstimate: solved.dofEstimate,
      conflicts: solved.conflicts,
      conflictDetails: after.items.filter(function (it) {
        return solved.conflicts.indexOf(it.id) >= 0;
      }),
      hints: redundantHint,
      message: solved.message
    };
  }

  /* ================================================================
     尺寸標註（dimensions）
     dimension = {id, type, refs, offset, text?, driving?}
     type: linear（兩點距離）/ horizontal / vertical / radius /
           diameter / angle（兩直線，度）/ arcLength
     offset 為標註線離幾何的距離（UI 繪製用），driving=true 表示
     此尺寸同時對應一條約束（constraintId），改值會驅動求解。
     ================================================================ */

  var DIMENSION_TYPES = {
    linear: { label: '線性尺寸', unit: 'length' },
    horizontal: { label: '水平尺寸', unit: 'length' },
    vertical: { label: '鉛直尺寸', unit: 'length' },
    radius: { label: '半徑尺寸', unit: 'length', prefix: 'R' },
    diameter: { label: '直徑尺寸', unit: 'length', prefix: '⌀' },
    angle: { label: '角度尺寸', unit: 'angle', suffix: '°' },
    arcLength: { label: '弧長尺寸', unit: 'length' }
  };

  var UNIT_FACTORS = {
    mm: { label: '毫米', toMm: 1 },
    cm: { label: '公分', toMm: 10 },
    m: { label: '公尺', toMm: 1000 },
    inch: { label: '英吋', toMm: 25.4 },
    ft: { label: '英尺', toMm: 304.8 }
  };

  function convertUnit(value, fromUnit, toUnit) {
    var from = UNIT_FACTORS[fromUnit] || UNIT_FACTORS.mm;
    var to = UNIT_FACTORS[toUnit] || UNIT_FACTORS.mm;
    return num(value) * from.toMm / to.toMm;
  }

  function addDimension(sketch, type, refs, opts) {
    requireSketch(sketch);
    opts = opts || {};
    if (!DIMENSION_TYPES[type]) throw new Error('未知的尺寸類型：' + type);
    var dim = {
      id: opts.id || nextId(sketch, 'dimension', 'd'),
      type: type,
      refs: (refs || []).slice(),
      offset: num(opts.offset, 10),
      driving: !!opts.driving,
      constraintId: opts.constraintId || null,
      precision: opts.precision === undefined ? 2 : Math.floor(num(opts.precision))
    };
    if (opts.text) dim.text = String(opts.text);
    if (opts.layer) dim.layer = opts.layer;
    sketch.dimensions.push(dim);
    return dim.id;
  }

  function getDimension(sketch, dimensionId) {
    for (var i = 0; i < sketch.dimensions.length; i++) {
      if (sketch.dimensions[i].id === dimensionId) return sketch.dimensions[i];
    }
    return null;
  }

  function removeDimension(sketch, dimensionId, opts) {
    opts = opts || {};
    var dim = getDimension(sketch, dimensionId);
    if (!dim) return false;
    sketch.dimensions = sketch.dimensions.filter(function (d) {
      return d.id !== dimensionId;
    });
    if (opts.removeDrivingConstraint && dim.constraintId) {
      removeConstraint(sketch, dim.constraintId);
    }
    return true;
  }

  function measureDimension(sketch, dim) {
    if (!dim) return 0;
    var a, b, circ, ea, eb;
    switch (dim.type) {
      case 'linear':
        a = refPoint(sketch, dim.refs[0]);
        b = refPoint(sketch, dim.refs[1]);
        return a && b ? dist(a, b) : 0;
      case 'horizontal':
        a = refPoint(sketch, dim.refs[0]);
        b = refPoint(sketch, dim.refs[1]);
        return a && b ? Math.abs(b.x - a.x) : 0;
      case 'vertical':
        a = refPoint(sketch, dim.refs[0]);
        b = refPoint(sketch, dim.refs[1]);
        return a && b ? Math.abs(b.y - a.y) : 0;
      case 'radius':
        circ = refCircle(sketch, dim.refs[0]);
        return circ ? circ.r : 0;
      case 'diameter':
        circ = refCircle(sketch, dim.refs[0]);
        return circ ? 2 * circ.r : 0;
      case 'arcLength': {
        var e = getEntity(sketch, dim.refs[0]);
        return e ? entityLength(sketch, e) : 0;
      }
      case 'angle':
        ea = refLineEnds(sketch, dim.refs[0]);
        eb = refLineEnds(sketch, dim.refs[1]);
        if (!ea || !eb) return 0;
        var diff = Math.abs(wrapDeg(
          segmentAngleDeg(eb.a, eb.b) - segmentAngleDeg(ea.a, ea.b)));
        return diff > 180 ? 360 - diff : diff;
      default:
        return 0;
    }
  }

  function formatDimension(sketch, dim, opts) {
    opts = opts || {};
    if (dim && dim.text && !opts.ignoreCustomText) return dim.text;
    var def = DIMENSION_TYPES[dim.type] || {};
    var value = measureDimension(sketch, dim);
    var places = opts.precision === undefined
      ? (dim.precision === undefined ? 2 : dim.precision)
      : opts.precision;
    if (def.unit === 'angle') {
      return fmtNum(value, places) + '°';
    }
    var unit = opts.unit || sketch.units || 'mm';
    var shown = convertUnit(value, sketch.units || 'mm', unit);
    var prefix = def.prefix || '';
    var suffix = opts.showUnit ? ' ' + unit : '';
    return prefix + fmtNum(shown, places) + suffix;
  }

  function formatLength(value, unit, precision) {
    return fmtNum(convertUnit(value, 'mm', unit || 'mm'),
      precision === undefined ? 2 : precision) + ' ' + (unit || 'mm');
  }

  // 尺寸標註繪製幾何：延伸線、標註線、箭頭位置、文字錨點（供 UI 直接畫）
  function dimensionLayout(sketch, dim) {
    if (!dim) return null;
    var offset = num(dim.offset, 10);
    var a, b;
    if (dim.type === 'linear' || dim.type === 'horizontal' ||
        dim.type === 'vertical') {
      a = refPoint(sketch, dim.refs[0]);
      b = refPoint(sketch, dim.refs[1]);
      if (!a || !b) return null;
      var pa = { x: a.x, y: a.y };
      var pb = { x: b.x, y: b.y };
      if (dim.type === 'horizontal') {
        var yLine = Math.max(a.y, b.y) + offset;
        return {
          kind: 'linear',
          extensionLines: [
            [{ x: a.x, y: a.y }, { x: a.x, y: yLine }],
            [{ x: b.x, y: b.y }, { x: b.x, y: yLine }]
          ],
          dimensionLine: [{ x: a.x, y: yLine }, { x: b.x, y: yLine }],
          arrows: [{ x: a.x, y: yLine }, { x: b.x, y: yLine }],
          textPos: { x: (a.x + b.x) / 2, y: yLine },
          value: measureDimension(sketch, dim),
          text: formatDimension(sketch, dim)
        };
      }
      if (dim.type === 'vertical') {
        var xLine = Math.min(a.x, b.x) - offset;
        return {
          kind: 'linear',
          extensionLines: [
            [{ x: a.x, y: a.y }, { x: xLine, y: a.y }],
            [{ x: b.x, y: b.y }, { x: xLine, y: b.y }]
          ],
          dimensionLine: [{ x: xLine, y: a.y }, { x: xLine, y: b.y }],
          arrows: [{ x: xLine, y: a.y }, { x: xLine, y: b.y }],
          textPos: { x: xLine, y: (a.y + b.y) / 2 },
          value: measureDimension(sketch, dim),
          text: formatDimension(sketch, dim)
        };
      }
      var dir = vUnit(vSub(pb, pa));
      var normal = vPerp(dir);
      var oa = vAdd(pa, vScale(normal, offset));
      var ob = vAdd(pb, vScale(normal, offset));
      return {
        kind: 'linear',
        extensionLines: [[pa, oa], [pb, ob]],
        dimensionLine: [oa, ob],
        arrows: [oa, ob],
        textPos: midpoint(oa, ob),
        value: measureDimension(sketch, dim),
        text: formatDimension(sketch, dim)
      };
    }
    if (dim.type === 'radius' || dim.type === 'diameter' ||
        dim.type === 'arcLength') {
      var circ = refCircle(sketch, dim.refs[0]);
      var entity = getEntity(sketch, dim.refs[0]);
      if (!circ && entity) {
        return {
          kind: 'leader',
          dimensionLine: [],
          arrows: [],
          textPos: entityCentroid(sketch, entity) || { x: 0, y: 0 },
          value: measureDimension(sketch, dim),
          text: formatDimension(sketch, dim)
        };
      }
      if (!circ) return null;
      var ang = entity && entity.type === 'arc'
        ? arcMidAngle(entity.startAngle, entity.endAngle) : 45;
      var rim = arcPoint(circ.center, circ.r, ang);
      var outside = arcPoint(circ.center, circ.r + Math.abs(offset), ang);
      var start = dim.type === 'diameter'
        ? arcPoint(circ.center, circ.r, ang + 180)
        : { x: circ.center.x, y: circ.center.y };
      return {
        kind: 'leader',
        extensionLines: [],
        dimensionLine: [start, rim],
        leaderLine: [rim, outside],
        arrows: [rim],
        textPos: outside,
        value: measureDimension(sketch, dim),
        text: formatDimension(sketch, dim)
      };
    }
    if (dim.type === 'angle') {
      var ea = refLineEnds(sketch, dim.refs[0]);
      var eb = refLineEnds(sketch, dim.refs[1]);
      if (!ea || !eb) return null;
      var hit = lineLineIntersection(ea.a, ea.b, eb.a, eb.b);
      var vertex = hit ? hit.point : midpoint(ea.a, eb.a);
      var radius = Math.abs(offset) + 10;
      var angA = segmentAngleDeg(ea.a, ea.b);
      var angB = segmentAngleDeg(eb.a, eb.b);
      var arcPts = [];
      var sweep = wrapDeg(angB - angA);
      var steps = 24;
      for (var i = 0; i <= steps; i++) {
        arcPts.push(polar(vertex.x, vertex.y, radius, angA + sweep * i / steps));
      }
      return {
        kind: 'angular',
        vertex: vertex,
        arcPoints: arcPts,
        dimensionLine: arcPts,
        arrows: [arcPts[arcPts.length - 1]],
        textPos: polar(vertex.x, vertex.y, radius + 6, angA + sweep / 2),
        value: measureDimension(sketch, dim),
        text: formatDimension(sketch, dim)
      };
    }
    return null;
  }

  // 建立「驅動尺寸」：尺寸 + 對應約束，改值後求解即更新幾何
  function addDrivingDimension(sketch, type, refs, value, opts) {
    opts = clone(opts || {});
    var constraintType = {
      linear: 'distance',
      horizontal: 'distanceX',
      vertical: 'distanceY',
      radius: 'radius',
      diameter: 'diameter',
      angle: 'angle'
    }[type];
    if (!constraintType) {
      throw new Error('此尺寸類型不支援驅動：' + type);
    }
    var constraintId = addConstraint(sketch, constraintType, refs, value);
    opts.driving = true;
    opts.constraintId = constraintId;
    var dimId = addDimension(sketch, type, refs, opts);
    return { dimensionId: dimId, constraintId: constraintId };
  }

  function setDrivingDimensionValue(sketch, dimensionId, value, solveOpts) {
    var dim = getDimension(sketch, dimensionId);
    if (!dim || !dim.constraintId) return null;
    setConstraintValue(sketch, dim.constraintId, value);
    return solve(sketch, solveOpts);
  }

  /* ================================================================
     變換（transforms）
     全草圖變換直接改點座標與圓/弧參數；相似變換（等比+旋轉/鏡射）
     保持圓/弧型別，一般仿射把圓轉成橢圓實體（保留 id 與圖層）。
     ================================================================ */

  function transformPointInPlace(p, m) {
    var q = matApply(m, p);
    p.x = q.x;
    p.y = q.y;
  }

  function applyMatrixToSketch(sketch, m, opts) {
    requireSketch(sketch);
    opts = opts || {};
    var sim = matSimilarity(m);
    var pointIds = opts.pointIds || keysOf(sketch.points);
    var pointSet = {};
    pointIds.forEach(function (id) { pointSet[id] = true; });
    pointIds.forEach(function (id) {
      var p = getPoint(sketch, id);
      if (p && (!p.fixed || opts.includeFixed)) transformPointInPlace(p, m);
    });
    listEntities(sketch).forEach(function (e) {
      var touched = entityPointIds(e).some(function (id) { return pointSet[id]; });
      if (!touched && opts.pointIds) return;
      if (e.type === 'circle' || e.type === 'arc') {
        if (sim.similar) {
          e.r *= sim.scale;
          if (e.type === 'arc') {
            if (sim.mirrored) {
              var s = normDeg(sim.rotationDeg * 2 - e.endAngle);
              var en = normDeg(sim.rotationDeg * 2 - e.startAngle);
              e.startAngle = s;
              e.endAngle = en;
            } else {
              e.startAngle = normDeg(e.startAngle + sim.rotationDeg);
              e.endAngle = normDeg(e.endAngle + sim.rotationDeg);
            }
          }
        } else if (e.type === 'circle') {
          // 一般仿射：圓 -> 橢圓（奇異值分解近似主軸）
          var ellipse = circleToEllipseParams(e.r, m);
          e.type = 'ellipse';
          e.rx = ellipse.rx;
          e.ry = ellipse.ry;
          e.rotation = ellipse.rotation;
          delete e.r;
        } else {
          e.r *= (sim.scale + sim.scaleY) / 2;
        }
      } else if (e.type === 'ellipse') {
        if (sim.similar) {
          e.rx *= sim.scale;
          e.ry *= sim.scale;
          e.rotation = sim.mirrored
            ? normDeg(sim.rotationDeg * 2 - e.rotation)
            : normDeg(e.rotation + sim.rotationDeg);
        } else {
          e.rx *= sim.scale;
          e.ry *= sim.scaleY;
          e.rotation = normDeg(e.rotation + sim.rotationDeg);
        }
      }
    });
    // 約束的 fixed anchor 跟著變換，避免求解把點拉回舊位置
    sketch.constraints.forEach(function (c) {
      if (c.type === 'fixed' && c.anchor) {
        c.anchor = matApply(m, c.anchor);
      }
    });
    return sketch;
  }

  // 仿射下單位圓像的主軸：對 M·Mᵀ 做 2x2 特徵分解
  function circleToEllipseParams(r, m) {
    var a = m[0] * m[0] + m[2] * m[2];
    var b = m[0] * m[1] + m[2] * m[3];
    var d = m[1] * m[1] + m[3] * m[3];
    var trace = a + d;
    var det = a * d - b * b;
    var disc = Math.sqrt(Math.max(0, trace * trace / 4 - det));
    var l1 = trace / 2 + disc;
    var l2 = Math.max(0, trace / 2 - disc);
    var rotation = 0.5 * Math.atan2(2 * b, a - d) * RAD;
    return {
      rx: Math.abs(num(r)) * Math.sqrt(Math.max(0, l1)),
      ry: Math.abs(num(r)) * Math.sqrt(l2),
      rotation: normDeg(rotation)
    };
  }

  function translateSketch(sketch, dx, dy, opts) {
    return applyMatrixToSketch(sketch, matTranslate(dx, dy),
      Object.assign({ includeFixed: true }, opts || {}));
  }

  function rotateSketch(sketch, deg, cx, cy, opts) {
    return applyMatrixToSketch(sketch, matRotate(deg, cx, cy),
      Object.assign({ includeFixed: true }, opts || {}));
  }

  function scaleSketch(sketch, sx, sy, cx, cy, opts) {
    if (sy === undefined || sy === null) sy = sx;
    return applyMatrixToSketch(sketch, matScale(sx, sy, cx, cy),
      Object.assign({ includeFixed: true }, opts || {}));
  }

  function mirrorSketch(sketch, px, py, axisAngleDeg, opts) {
    return applyMatrixToSketch(sketch, matMirror(px, py, axisAngleDeg || 90),
      Object.assign({ includeFixed: true }, opts || {}));
  }

  // 只變換選取實體涉及的點（共用點會連帶影響未選實體，屬預期行為）
  function transformSelection(sketch, entityIds, m) {
    var pointIds = [];
    (entityIds || []).forEach(function (id) {
      var e = getEntity(sketch, id);
      if (!e) return;
      entityPointIds(e).forEach(function (pid) {
        if (pointIds.indexOf(pid) < 0) pointIds.push(pid);
      });
    });
    return applyMatrixToSketch(sketch, m, { pointIds: pointIds, includeFixed: true });
  }

  function cloneSketch(sketch, newName) {
    var copy = deserialize(serialize(sketch));
    if (newName) copy.name = newName;
    return copy;
  }

  // 把 source 的幾何併入 target（重新編號，避免 id 衝突），回傳 id 對照表
  function mergeSketch(target, source, opts) {
    opts = opts || {};
    var dx = num(opts.dx);
    var dy = num(opts.dy);
    var pointMap = {};
    var entityMap = {};
    var layerMap = {};
    source.layers.forEach(function (layer) {
      layerMap[layer.id] = ensureLayer(target, layer.name, {
        color: layer.color, visible: layer.visible, locked: layer.locked
      });
    });
    listPoints(source).forEach(function (p) {
      pointMap[p.id] = addPoint(target, p.x + dx, p.y + dy, {
        fixed: p.fixed, name: p.name
      });
    });
    listEntities(source).forEach(function (e) {
      var copy = clone(e);
      copy.id = nextId(target, 'entity', 'e');
      copy.layer = layerMap[e.layer] || target.activeLayer;
      entityPointIds(e).forEach(function (pid) {
        remapEntityPoint(copy, pid, pointMap[pid]);
      });
      target.entities[copy.id] = copy;
      entityMap[e.id] = copy.id;
    });
    if (opts.includeConstraints) {
      source.constraints.forEach(function (c) {
        var refs = c.refs.map(function (ref) {
          return pointMap[ref] || entityMap[ref] || ref;
        });
        addConstraint(target, c.type, refs, c.value, { enabled: c.enabled });
      });
    }
    return { pointMap: pointMap, entityMap: entityMap, layerMap: layerMap };
  }

  /* ================================================================
     吸附與點選（snap / hit test）
     優先序：端點 > 圓心 > 中點 > 交點 > 格線；容差內取最近者，
     同距時依優先序。回傳 {x, y, snappedTo, pointId?, entityId?}
     ================================================================ */

  var SNAP_PRIORITY = {
    endpoint: 0,
    center: 1,
    midpoint: 2,
    intersection: 3,
    quadrant: 4,
    grid: 5,
    none: 6
  };

  function snapCandidates(sketch, x, y, tolerance, opts) {
    opts = opts || {};
    var tol = tolerance === undefined ? 5 : Math.abs(num(tolerance));
    var kinds = opts.kinds || ['endpoint', 'center', 'midpoint', 'intersection', 'quadrant'];
    var out = [];
    function consider(cand) {
      var d = Math.hypot(cand.x - x, cand.y - y);
      if (d <= tol) {
        cand.distance = d;
        out.push(cand);
      }
    }
    listEntities(sketch).forEach(function (e) {
      if (opts.visibleOnly && !isEntityVisible(sketch, e)) return;
      if (kinds.indexOf('endpoint') >= 0) {
        entityEndpoints(sketch, e).forEach(function (p) {
          consider({
            x: p.x, y: p.y, snappedTo: 'endpoint',
            pointId: p.pointId || null, entityId: e.id
          });
        });
        if (e.type === 'polyline' || e.type === 'spline') {
          entityPoints(sketch, e).forEach(function (p, i) {
            consider({
              x: p.x, y: p.y, snappedTo: 'endpoint',
              pointId: e.points[i], entityId: e.id
            });
          });
        }
      }
      if (kinds.indexOf('center') >= 0 &&
          (e.type === 'circle' || e.type === 'arc' || e.type === 'ellipse')) {
        var c = entityCenter(sketch, e);
        if (c) {
          consider({
            x: c.x, y: c.y, snappedTo: 'center',
            pointId: c.pointId || null, entityId: e.id
          });
        }
      }
      if (kinds.indexOf('midpoint') >= 0) {
        entityMidpoints(sketch, e).forEach(function (p) {
          consider({
            x: p.x, y: p.y, snappedTo: 'midpoint',
            pointId: null, entityId: e.id
          });
        });
      }
      if (kinds.indexOf('quadrant') >= 0 && e.type === 'circle') {
        var cc = getPoint(sketch, e.center);
        if (cc) {
          [0, 90, 180, 270].forEach(function (ang) {
            var q = arcPoint(cc, e.r, ang);
            consider({
              x: q.x, y: q.y, snappedTo: 'quadrant',
              pointId: null, entityId: e.id
            });
          });
        }
      }
    });
    if (kinds.indexOf('intersection') >= 0) {
      entityIntersections(sketch, { near: { x: x, y: y }, radius: tol * 4 })
        .forEach(function (hit) {
          consider({
            x: hit.point.x, y: hit.point.y, snappedTo: 'intersection',
            pointId: null, entityId: hit.entityIds[0], entityIds: hit.entityIds
          });
        });
    }
    out.sort(function (a, b) {
      var pa = SNAP_PRIORITY[a.snappedTo];
      var pb = SNAP_PRIORITY[b.snappedTo];
      if (Math.abs(a.distance - b.distance) > 1e-9) {
        return a.distance - b.distance;
      }
      return pa - pb;
    });
    return out;
  }

  function snapPoint(sketch, x, y, grid, tolerance, opts) {
    opts = opts || {};
    var tol = tolerance === undefined ? 5 : Math.abs(num(tolerance));
    var candidates = snapCandidates(sketch, x, y, tol, opts);
    if (candidates.length > 0) {
      var best = candidates[0];
      return {
        x: best.x,
        y: best.y,
        snappedTo: best.snappedTo,
        pointId: best.pointId || null,
        entityId: best.entityId || null,
        distance: best.distance
      };
    }
    var g = num(grid);
    if (g > 0) {
      // 格線吸附：啟用（grid > 0）即吸附到最近格點；
      // tolerance 只控制實體吸附（端點/圓心/…）的捕捉半徑。
      var gx = Math.round(x / g) * g;
      var gy = Math.round(y / g) * g;
      return {
        x: gx, y: gy, snappedTo: 'grid',
        pointId: null, entityId: null,
        distance: Math.hypot(gx - x, gy - y)
      };
    }
    return {
      x: num(x), y: num(y), snappedTo: 'none',
      pointId: null, entityId: null, distance: 0
    };
  }

  // 角度吸附：把 (x,y) 相對原點的方向吸到 step 度倍數，距離不變
  function snapAngle(x, y, originX, originY, stepDeg, toleranceDeg) {
    var dx = x - num(originX);
    var dy = y - num(originY);
    var r = Math.hypot(dx, dy);
    if (r < EPS) return { x: x, y: y, angle: 0, snapped: false };
    var step = Math.abs(num(stepDeg, 15)) || 15;
    var ang = normDeg(Math.atan2(dy, dx) * RAD);
    var snappedAng = Math.round(ang / step) * step;
    var tol = toleranceDeg === undefined ? step / 2 : Math.abs(num(toleranceDeg));
    if (Math.abs(angleDiffDeg(snappedAng, ang)) > tol) {
      return { x: x, y: y, angle: ang, snapped: false };
    }
    var p = polar(num(originX), num(originY), r, snappedAng);
    return { x: p.x, y: p.y, angle: normDeg(snappedAng), snapped: true };
  }

  function nearestEntity(sketch, x, y, tolerance, opts) {
    opts = opts || {};
    var tol = tolerance === undefined ? Infinity : Math.abs(num(tolerance));
    var p = { x: num(x), y: num(y) };
    var best = null;
    listEntities(sketch).forEach(function (e) {
      if (opts.visibleOnly && !isEntityVisible(sketch, e)) return;
      if (opts.skipConstruction && e.construction) return;
      if (opts.types && opts.types.indexOf(e.type) < 0) return;
      var hit = distanceToEntity(sketch, e, p);
      if (hit.distance <= tol && (!best || hit.distance < best.distance)) {
        best = {
          entityId: e.id,
          entity: e,
          distance: hit.distance,
          point: hit.point
        };
      }
    });
    return best;
  }

  function nearestPoint(sketch, x, y, tolerance) {
    var tol = tolerance === undefined ? Infinity : Math.abs(num(tolerance));
    var best = null;
    listPoints(sketch).forEach(function (p) {
      var d = Math.hypot(p.x - x, p.y - y);
      if (d <= tol && (!best || d < best.distance)) {
        best = { pointId: p.id, point: p, distance: d };
      }
    });
    return best;
  }

  // 框選：entity bbox 完全落在矩形內（contained）或相交（intersecting）
  function entitiesInRect(sketch, x1, y1, x2, y2, mode) {
    var rect = makeBBox(
      Math.min(x1, x2), Math.min(y1, y2),
      Math.max(x1, x2), Math.max(y1, y2));
    return listEntities(sketch).filter(function (e) {
      var bb = entityBBox(sketch, e);
      if (!bb) return false;
      if (mode === 'intersecting') {
        return bb.maxX >= rect.minX && bb.minX <= rect.maxX &&
          bb.maxY >= rect.minY && bb.minY <= rect.maxY;
      }
      return bb.minX >= rect.minX && bb.maxX <= rect.maxX &&
        bb.minY >= rect.minY && bb.maxY <= rect.maxY;
    }).map(function (e) { return e.id; });
  }

  /* ---------------- 實體交點 ---------------- */

  function pairIntersections(sketch, ea, eb) {
    var out = [];
    function push(point) {
      out.push({ point: point, entityIds: [ea.id, eb.id] });
    }
    var la = ea.type === 'line' ? lineEndpoints(sketch, ea) : null;
    var lb = eb.type === 'line' ? lineEndpoints(sketch, eb) : null;
    var ca = (ea.type === 'circle' || ea.type === 'arc') ? refCircle(sketch, ea.id) : null;
    var cb = (eb.type === 'circle' || eb.type === 'arc') ? refCircle(sketch, eb.id) : null;

    function onArc(entity, point) {
      if (entity.type !== 'arc') return true;
      var c = getPoint(sketch, entity.center);
      return angleOnArc(vAngleDeg(vSub(point, c)),
        entity.startAngle, entity.endAngle);
    }

    if (la && lb) {
      var hit = segmentIntersection(la.a, la.b, lb.a, lb.b);
      if (hit) push(hit.point);
    } else if (la && cb) {
      segmentCircleIntersections(la.a, la.b, cb.center, cb.r).forEach(function (h) {
        if (onArc(eb, h.point)) push(h.point);
      });
    } else if (lb && ca) {
      segmentCircleIntersections(lb.a, lb.b, ca.center, ca.r).forEach(function (h) {
        if (onArc(ea, h.point)) push(h.point);
      });
    } else if (ca && cb) {
      circleCircleIntersections(ca.center, ca.r, cb.center, cb.r)
        .forEach(function (p) {
          if (onArc(ea, p) && onArc(eb, p)) push(p);
        });
    } else {
      // 其餘型別以取樣折線求交（示意精度）
      var pa = sampleEntity(sketch, ea, { curveSegments: 72 });
      var pb = sampleEntity(sketch, eb, { curveSegments: 72 });
      var closedA = isClosedEntity(ea);
      var closedB = isClosedEntity(eb);
      var limitA = closedA ? pa.length : pa.length - 1;
      var limitB = closedB ? pb.length : pb.length - 1;
      for (var i = 0; i < limitA; i++) {
        for (var j = 0; j < limitB; j++) {
          var h2 = segmentIntersection(
            pa[i], pa[(i + 1) % pa.length],
            pb[j], pb[(j + 1) % pb.length]);
          if (h2) push(h2.point);
        }
      }
    }
    return out;
  }

  function entityIntersections(sketch, opts) {
    opts = opts || {};
    var entities = listEntities(sketch).filter(function (e) {
      if (e.construction && !opts.includeConstruction) return false;
      if (opts.visibleOnly && !isEntityVisible(sketch, e)) return false;
      return e.type !== 'point';
    });
    var out = [];
    for (var i = 0; i < entities.length; i++) {
      for (var j = i + 1; j < entities.length; j++) {
        // 共用端點的交點是平凡的，預設仍回傳，呼叫端可自行過濾
        var hits = pairIntersections(sketch, entities[i], entities[j]);
        hits.forEach(function (h) {
          if (opts.near && opts.radius !== undefined &&
              dist(h.point, opts.near) > opts.radius) return;
          out.push(h);
        });
      }
    }
    // 去重（同一交點可能被多對實體重複找到）
    var uniq = [];
    out.forEach(function (h) {
      var dup = uniq.some(function (u) {
        return dist(u.point, h.point) <= 1e-6;
      });
      if (!dup) uniq.push(h);
    });
    return uniq;
  }

  /* ================================================================
     編輯操作：分割、延伸、圓角、倒角、偏移、陣列、清理
     ================================================================ */

  // 在參數 t（0..1）處分割直線，回傳 {pointId, lines:[id,id]}
  function splitLine(sketch, lineId, t, opts) {
    opts = opts || {};
    var e = getEntity(sketch, lineId);
    if (!e || e.type !== 'line') return null;
    var ends = lineEndpoints(sketch, e);
    var tt = clamp(num(t, 0.5), 0, 1);
    var mid = lerpPoint(ends.a, ends.b, tt);
    var midId = addPoint(sketch, mid.x, mid.y);
    var layer = e.layer;
    var construction = e.construction;
    var p1 = e.p1;
    var p2 = e.p2;
    removeEntity(sketch, lineId);
    var l1 = addLine(sketch, p1, midId, { layer: layer, construction: construction });
    var l2 = addLine(sketch, midId, p2, { layer: layer, construction: construction });
    return { pointId: midId, lines: [l1, l2] };
  }

  function splitLineAtPoint(sketch, lineId, x, y) {
    var e = getEntity(sketch, lineId);
    if (!e || e.type !== 'line') return null;
    var ends = lineEndpoints(sketch, e);
    var pr = projectPointOnLine({ x: x, y: y }, ends.a, ends.b);
    return splitLine(sketch, lineId, pr.t);
  }

  // 延伸/縮短直線：end 為 'p1' 或 'p2'，delta 正值向外延伸
  function extendLine(sketch, lineId, end, delta) {
    var e = getEntity(sketch, lineId);
    if (!e || e.type !== 'line') return false;
    var ends = lineEndpoints(sketch, e);
    var dir = vUnit(vSub(ends.b, ends.a));
    if (vLen(dir) < EPS) return false;
    if (end === 'p1') {
      var a = getPoint(sketch, e.p1);
      a.x -= dir.x * num(delta);
      a.y -= dir.y * num(delta);
    } else {
      var b = getPoint(sketch, e.p2);
      b.x += dir.x * num(delta);
      b.y += dir.y * num(delta);
    }
    return true;
  }

  function setLineLength(sketch, lineId, newLength, keepEnd) {
    var e = getEntity(sketch, lineId);
    if (!e || e.type !== 'line') return false;
    var ends = lineEndpoints(sketch, e);
    var dir = vUnit(vSub(ends.b, ends.a));
    if (vLen(dir) < EPS) return false;
    var len = Math.abs(num(newLength));
    if (keepEnd === 'p2') {
      var a = getPoint(sketch, e.p1);
      a.x = ends.b.x - dir.x * len;
      a.y = ends.b.y - dir.y * len;
    } else {
      var b = getPoint(sketch, e.p2);
      b.x = ends.a.x + dir.x * len;
      b.y = ends.a.y + dir.y * len;
    }
    return true;
  }

  // 兩線共用端點處做圓角：縮短兩線並插入相切圓弧
  function filletLines(sketch, lineIdA, lineIdB, radius) {
    var ea = getEntity(sketch, lineIdA);
    var eb = getEntity(sketch, lineIdB);
    if (!ea || !eb || ea.type !== 'line' || eb.type !== 'line') return null;
    var sharedId = [ea.p1, ea.p2].filter(function (id) {
      return id === eb.p1 || id === eb.p2;
    })[0];
    if (!sharedId) return null;
    var corner = getPoint(sketch, sharedId);
    var otherAId = ea.p1 === sharedId ? ea.p2 : ea.p1;
    var otherBId = eb.p1 === sharedId ? eb.p2 : eb.p1;
    var otherA = getPoint(sketch, otherAId);
    var otherB = getPoint(sketch, otherBId);
    var dirA = vUnit(vSub(otherA, corner));
    var dirB = vUnit(vSub(otherB, corner));
    var cosAng = clamp(vDot(dirA, dirB), -1, 1);
    var ang = Math.acos(cosAng);
    if (ang < 1e-6 || Math.abs(ang - PI) < 1e-6) return null;
    var r = Math.abs(num(radius));
    var tangentDist = r / Math.tan(ang / 2);
    if (tangentDist > dist(corner, otherA) || tangentDist > dist(corner, otherB)) {
      return null;
    }
    var tA = vAdd(corner, vScale(dirA, tangentDist));
    var tB = vAdd(corner, vScale(dirB, tangentDist));
    var bisector = vUnit(vAdd(dirA, dirB));
    var centerDist = r / Math.sin(ang / 2);
    var center = vAdd(corner, vScale(bisector, centerDist));
    // 把兩線的共用端點改為各自切點（新點），原角點保留給其他引用
    var tAId = addPoint(sketch, tA.x, tA.y);
    var tBId = addPoint(sketch, tB.x, tB.y);
    remapEntityPoint(ea, sharedId, tAId);
    remapEntityPoint(eb, sharedId, tBId);
    var startAng = vAngleDeg(vSub(tA, center));
    var endAng = vAngleDeg(vSub(tB, center));
    // 選較短的弧（圓角弧 < 180°）
    if (sweepDeg(startAng, endAng) > 180) {
      var tmp = startAng; startAng = endAng; endAng = tmp;
    }
    var arcId = addArc(sketch, center, r, startAng, endAng, { layer: ea.layer });
    return {
      arcId: arcId,
      tangentPoints: [tAId, tBId],
      center: center,
      radius: r
    };
  }

  // 兩線共用端點處倒角：以直線段取代角點，distance 為兩邊切除長
  function chamferLines(sketch, lineIdA, lineIdB, distanceA, distanceB) {
    var ea = getEntity(sketch, lineIdA);
    var eb = getEntity(sketch, lineIdB);
    if (!ea || !eb || ea.type !== 'line' || eb.type !== 'line') return null;
    var sharedId = [ea.p1, ea.p2].filter(function (id) {
      return id === eb.p1 || id === eb.p2;
    })[0];
    if (!sharedId) return null;
    var corner = getPoint(sketch, sharedId);
    var otherA = getPoint(sketch, ea.p1 === sharedId ? ea.p2 : ea.p1);
    var otherB = getPoint(sketch, eb.p1 === sharedId ? eb.p2 : eb.p1);
    var dA = Math.abs(num(distanceA));
    var dB = distanceB === undefined ? dA : Math.abs(num(distanceB));
    if (dA > dist(corner, otherA) || dB > dist(corner, otherB)) return null;
    var pA = vAdd(corner, vScale(vUnit(vSub(otherA, corner)), dA));
    var pB = vAdd(corner, vScale(vUnit(vSub(otherB, corner)), dB));
    var pAId = addPoint(sketch, pA.x, pA.y);
    var pBId = addPoint(sketch, pB.x, pB.y);
    remapEntityPoint(ea, sharedId, pAId);
    remapEntityPoint(eb, sharedId, pBId);
    var chamferId = addLine(sketch, pAId, pBId, { layer: ea.layer });
    return { lineId: chamferId, points: [pAId, pBId] };
  }

  // 偏移複製：直線平行移動、圓/弧改半徑、聚合線逐點法向偏移（近似）
  function offsetEntity(sketch, entityId, distance, opts) {
    opts = opts || {};
    var e = getEntity(sketch, entityId);
    if (!e) return null;
    var d = num(distance);
    if (e.type === 'line') {
      var ends = lineEndpoints(sketch, e);
      var normal = vPerp(vUnit(vSub(ends.b, ends.a)));
      return duplicateEntity(sketch, entityId, {
        dx: normal.x * d, dy: normal.y * d, layer: opts.layer
      });
    }
    if (e.type === 'circle' || e.type === 'arc') {
      var copyId = duplicateEntity(sketch, entityId, { layer: opts.layer });
      var copy = getEntity(sketch, copyId);
      copy.r = Math.max(0.001, copy.r + d);
      return copyId;
    }
    if (e.type === 'polyline' || e.type === 'spline') {
      var pts = sampleEntity(sketch, e, { curveSegments: 64 });
      var offsetPts = offsetPolylinePoints(pts, d, isClosedEntity(e));
      return addPolylineXY(sketch, offsetPts, {
        closed: isClosedEntity(e),
        layer: opts.layer || e.layer
      });
    }
    return null;
  }

  function offsetPolylinePoints(pts, distance, closed) {
    var n = pts.length;
    if (n < 2) return pts.slice();
    var out = [];
    for (var i = 0; i < n; i++) {
      var prev = pts[closed ? (i - 1 + n) % n : Math.max(0, i - 1)];
      var next = pts[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
      var dir = vUnit(vSub(next, prev));
      var normal = vPerp(dir);
      out.push({
        x: pts[i].x + normal.x * distance,
        y: pts[i].y + normal.y * distance
      });
    }
    return out;
  }

  // 線性陣列：沿 (dx,dy) 複製 count 份（含原圖回傳全部 id）
  function arrayLinear(sketch, entityIds, count, dx, dy) {
    var n = Math.max(1, Math.floor(num(count, 1)));
    var created = [];
    for (var i = 1; i < n; i++) {
      (entityIds || []).forEach(function (id) {
        var copyId = duplicateEntity(sketch, id, { dx: dx * i, dy: dy * i });
        if (copyId) created.push(copyId);
      });
    }
    return created;
  }

  // 環形陣列：繞 (cx,cy) 每 stepDeg 複製一份
  function arrayPolar(sketch, entityIds, count, cx, cy, totalAngleDeg) {
    var n = Math.max(1, Math.floor(num(count, 1)));
    var total = totalAngleDeg === undefined ? 360 : num(totalAngleDeg);
    var step = Math.abs(total) >= 360 ? total / n : total / Math.max(1, n - 1);
    var created = [];
    for (var i = 1; i < n; i++) {
      var m = matRotate(step * i, cx, cy);
      (entityIds || []).forEach(function (id) {
        var copyId = duplicateEntity(sketch, id, {});
        if (!copyId) return;
        transformSelection(sketch, [copyId], m);
        created.push(copyId);
      });
    }
    return created;
  }

  function mirrorEntities(sketch, entityIds, px, py, axisAngleDeg) {
    var m = matMirror(px, py, axisAngleDeg === undefined ? 90 : axisAngleDeg);
    var created = [];
    (entityIds || []).forEach(function (id) {
      var copyId = duplicateEntity(sketch, id, {});
      if (!copyId) return;
      transformSelection(sketch, [copyId], m);
      created.push(copyId);
    });
    return created;
  }

  // 把聚合線拆成多條直線
  function explodePolyline(sketch, entityId) {
    var e = getEntity(sketch, entityId);
    if (!e || e.type !== 'polyline') return [];
    var pts = e.points.slice();
    var closed = e.closed;
    var layer = e.layer;
    removeEntity(sketch, entityId);
    var lines = [];
    var limit = closed ? pts.length : pts.length - 1;
    for (var i = 0; i < limit; i++) {
      lines.push(addLine(sketch, pts[i], pts[(i + 1) % pts.length], { layer: layer }));
    }
    return lines;
  }

  // 焊接重合點：距離 <= tolerance 的點合併到先出現者，更新所有引用
  function weldPoints(sketch, tolerance) {
    var tol = tolerance === undefined ? GEOM_EPS : Math.abs(num(tolerance));
    var points = listPoints(sketch);
    var remap = {};
    var kept = [];
    points.forEach(function (p) {
      var target = null;
      for (var i = 0; i < kept.length; i++) {
        if (Math.hypot(kept[i].x - p.x, kept[i].y - p.y) <= tol) {
          target = kept[i];
          break;
        }
      }
      if (target) remap[p.id] = target.id;
      else kept.push(p);
    });
    var merged = keysOf(remap).length;
    if (merged === 0) return { merged: 0, remap: {} };
    listEntities(sketch).forEach(function (e) {
      keysOf(remap).forEach(function (oldId) {
        remapEntityPoint(e, oldId, remap[oldId]);
      });
    });
    sketch.constraints.forEach(function (c) {
      c.refs = c.refs.map(function (ref) { return remap[ref] || ref; });
    });
    sketch.dimensions.forEach(function (d) {
      d.refs = d.refs.map(function (ref) { return remap[ref] || ref; });
    });
    keysOf(remap).forEach(function (oldId) {
      delete sketch.points[oldId];
    });
    return { merged: merged, remap: remap };
  }

  function removeOrphanPoints(sketch) {
    var used = {};
    listEntities(sketch).forEach(function (e) {
      entityPointIds(e).forEach(function (id) { used[id] = true; });
    });
    sketch.constraints.forEach(function (c) {
      c.refs.forEach(function (ref) { used[ref] = true; });
    });
    var removed = 0;
    listPoints(sketch).forEach(function (p) {
      if (!used[p.id]) {
        delete sketch.points[p.id];
        removed += 1;
      }
    });
    return removed;
  }

  // 清理：焊接重合點、移除零長直線/重複實體/孤兒點，回傳報告
  function cleanupSketch(sketch, opts) {
    opts = opts || {};
    var report = {
      weldedPoints: 0,
      removedZeroLength: 0,
      removedDuplicates: 0,
      removedOrphanPoints: 0
    };
    report.weldedPoints = weldPoints(sketch, opts.weldTolerance).merged;
    listEntities(sketch).forEach(function (e) {
      if (e.type === 'line' && entityLength(sketch, e) <= GEOM_EPS) {
        removeEntity(sketch, e.id);
        report.removedZeroLength += 1;
      }
    });
    var seen = {};
    listEntities(sketch).forEach(function (e) {
      var sig = entitySignature(sketch, e);
      if (seen[sig]) {
        removeEntity(sketch, e.id);
        report.removedDuplicates += 1;
      } else {
        seen[sig] = e.id;
      }
    });
    report.removedOrphanPoints = removeOrphanPoints(sketch);
    return report;
  }

  function entitySignature(sketch, e) {
    var pts = entityPoints(sketch, e).map(function (p) {
      return roundTo(p.x, 6) + ',' + roundTo(p.y, 6);
    });
    if (e.type === 'line') pts.sort();
    var extra = '';
    if (e.type === 'circle' || e.type === 'arc') extra = 'r' + roundTo(e.r, 6);
    if (e.type === 'arc') {
      extra += ':' + roundTo(e.startAngle, 4) + ':' + roundTo(e.endAngle, 4);
    }
    return e.type + '|' + pts.join(';') + '|' + extra;
  }

  // 草圖健康檢查：退化實體、懸空參照、未閉合輪廓提示
  function validateSketch(sketch) {
    var issues = [];
    listEntities(sketch).forEach(function (e) {
      entityPointIds(e).forEach(function (pid) {
        if (!getPoint(sketch, pid)) {
          issues.push({
            level: 'error', entityId: e.id,
            message: '實體 ' + e.id + ' 引用不存在的點 ' + pid
          });
        }
      });
      if (e.type === 'line' && entityLength(sketch, e) <= GEOM_EPS) {
        issues.push({
          level: 'warning', entityId: e.id,
          message: '直線 ' + e.id + ' 長度為零'
        });
      }
      if ((e.type === 'circle' || e.type === 'arc') && e.r <= GEOM_EPS) {
        issues.push({
          level: 'warning', entityId: e.id,
          message: '圓/弧 ' + e.id + ' 半徑為零'
        });
      }
      if ((e.type === 'polyline' || e.type === 'spline') && e.points.length < 2) {
        issues.push({
          level: 'warning', entityId: e.id,
          message: '聚合線/樣條 ' + e.id + ' 點數不足'
        });
      }
      if (!getLayer(sketch, e.layer)) {
        issues.push({
          level: 'warning', entityId: e.id,
          message: '實體 ' + e.id + ' 圖層不存在'
        });
      }
    });
    sketch.constraints.forEach(function (c) {
      var v = validateConstraintRefs(sketch, c);
      if (!v.ok) {
        issues.push({
          level: 'error', constraintId: c.id,
          message: '約束 ' + c.id + ' 引用不存在：' + v.missing.join(', ')
        });
      }
    });
    var evaluated = evaluateConstraints(sketch);
    if (evaluated.rms > 1e-6) {
      issues.push({
        level: 'info',
        message: '約束殘差 RMS = ' + fmtNum(evaluated.rms, 6) + '，建議執行求解'
      });
    }
    return {
      ok: !issues.some(function (i) { return i.level === 'error'; }),
      issues: issues,
      stats: sketchStats(sketch)
    };
  }

  /* ================================================================
     匯出 / 匯入
     DXF-lite：ASCII DXF（R12 風格群組碼），含 TABLES 圖層表與
     ENTITIES 區段（LINE / CIRCLE / ARC / LWPOLYLINE / ELLIPSE /
     POINT），尺寸以線段 + TEXT 寫入尺寸圖層（可關閉）。
     importDXF 解析 LINE / CIRCLE / ARC / LWPOLYLINE / POINT 回草圖。
     ================================================================ */

  function dxfPair(code, value) {
    return code + '\n' + value + '\n';
  }

  function dxfNum(v) {
    return fmtNum(num(v), 6);
  }

  function exportDXF(sketch, opts) {
    opts = opts || {};
    var out = '';
    out += dxfPair(0, 'SECTION');
    out += dxfPair(2, 'HEADER');
    out += dxfPair(9, '$ACADVER');
    out += dxfPair(1, 'AC1009');
    out += dxfPair(9, '$INSUNITS');
    out += dxfPair(70, sketch.units === 'inch' ? 1 : 4); // 4 = mm
    out += dxfPair(0, 'ENDSEC');

    // 圖層表
    out += dxfPair(0, 'SECTION');
    out += dxfPair(2, 'TABLES');
    out += dxfPair(0, 'TABLE');
    out += dxfPair(2, 'LAYER');
    out += dxfPair(70, sketch.layers.length);
    sketch.layers.forEach(function (layer, i) {
      out += dxfPair(0, 'LAYER');
      out += dxfPair(2, sanitizeDxfName(layer.name));
      out += dxfPair(70, layer.visible === false ? 1 : 0);
      out += dxfPair(62, (i % 7) + 1); // AutoCAD 顏色索引（示意對應）
      out += dxfPair(6, 'CONTINUOUS');
    });
    out += dxfPair(0, 'ENDTAB');
    out += dxfPair(0, 'ENDSEC');

    out += dxfPair(0, 'SECTION');
    out += dxfPair(2, 'ENTITIES');

    function layerName(entity) {
      var layer = getLayer(sketch, entity.layer);
      return sanitizeDxfName(layer ? layer.name : '0');
    }

    listEntities(sketch).forEach(function (e) {
      if (opts.visibleOnly && !isEntityVisible(sketch, e)) return;
      if (e.construction && opts.skipConstruction) return;
      var layer = layerName(e);
      var c, pts;
      switch (e.type) {
        case 'line': {
          var ends = lineEndpoints(sketch, e);
          if (!ends) break;
          out += dxfPair(0, 'LINE');
          out += dxfPair(8, layer);
          out += dxfPair(10, dxfNum(ends.a.x));
          out += dxfPair(20, dxfNum(ends.a.y));
          out += dxfPair(30, '0');
          out += dxfPair(11, dxfNum(ends.b.x));
          out += dxfPair(21, dxfNum(ends.b.y));
          out += dxfPair(31, '0');
          break;
        }
        case 'circle': {
          c = getPoint(sketch, e.center);
          if (!c) break;
          out += dxfPair(0, 'CIRCLE');
          out += dxfPair(8, layer);
          out += dxfPair(10, dxfNum(c.x));
          out += dxfPair(20, dxfNum(c.y));
          out += dxfPair(30, '0');
          out += dxfPair(40, dxfNum(e.r));
          break;
        }
        case 'arc': {
          c = getPoint(sketch, e.center);
          if (!c) break;
          out += dxfPair(0, 'ARC');
          out += dxfPair(8, layer);
          out += dxfPair(10, dxfNum(c.x));
          out += dxfPair(20, dxfNum(c.y));
          out += dxfPair(30, '0');
          out += dxfPair(40, dxfNum(e.r));
          out += dxfPair(50, dxfNum(e.startAngle));
          out += dxfPair(51, dxfNum(e.endAngle));
          break;
        }
        case 'ellipse': {
          c = getPoint(sketch, e.center);
          if (!c) break;
          var majorEnd = ellipsePoint(c, e.rx, 0, e.rotation, 0);
          out += dxfPair(0, 'ELLIPSE');
          out += dxfPair(8, layer);
          out += dxfPair(10, dxfNum(c.x));
          out += dxfPair(20, dxfNum(c.y));
          out += dxfPair(30, '0');
          out += dxfPair(11, dxfNum(majorEnd.x - c.x));
          out += dxfPair(21, dxfNum(majorEnd.y - c.y));
          out += dxfPair(31, '0');
          out += dxfPair(40, dxfNum(e.rx > EPS ? e.ry / e.rx : 1));
          out += dxfPair(41, '0');
          out += dxfPair(42, dxfNum(TAU));
          break;
        }
        case 'point': {
          var p = getPoint(sketch, e.point);
          if (!p) break;
          out += dxfPair(0, 'POINT');
          out += dxfPair(8, layer);
          out += dxfPair(10, dxfNum(p.x));
          out += dxfPair(20, dxfNum(p.y));
          out += dxfPair(30, '0');
          break;
        }
        case 'polyline':
        case 'spline': {
          pts = e.type === 'spline'
            ? sampleEntity(sketch, e, { splineSegments: 16 })
            : entityPoints(sketch, e);
          if (pts.length < 2) break;
          out += dxfPair(0, 'LWPOLYLINE');
          out += dxfPair(8, layer);
          out += dxfPair(90, pts.length);
          out += dxfPair(70, isClosedEntity(e) ? 1 : 0);
          pts.forEach(function (q) {
            out += dxfPair(10, dxfNum(q.x));
            out += dxfPair(20, dxfNum(q.y));
          });
          break;
        }
        default:
          break;
      }
    });

    if (opts.includeDimensions) {
      var dimLayer = sanitizeDxfName(opts.dimensionLayerName || '尺寸');
      sketch.dimensions.forEach(function (dim) {
        var layout = dimensionLayout(sketch, dim);
        if (!layout) return;
        var lines = [];
        (layout.extensionLines || []).forEach(function (seg) { lines.push(seg); });
        if (layout.dimensionLine && layout.dimensionLine.length >= 2 &&
            layout.kind === 'linear') {
          lines.push(layout.dimensionLine);
        }
        if (layout.leaderLine) lines.push(layout.leaderLine);
        lines.forEach(function (seg) {
          out += dxfPair(0, 'LINE');
          out += dxfPair(8, dimLayer);
          out += dxfPair(10, dxfNum(seg[0].x));
          out += dxfPair(20, dxfNum(seg[0].y));
          out += dxfPair(30, '0');
          out += dxfPair(11, dxfNum(seg[1].x));
          out += dxfPair(21, dxfNum(seg[1].y));
          out += dxfPair(31, '0');
        });
        if (layout.textPos) {
          out += dxfPair(0, 'TEXT');
          out += dxfPair(8, dimLayer);
          out += dxfPair(10, dxfNum(layout.textPos.x));
          out += dxfPair(20, dxfNum(layout.textPos.y));
          out += dxfPair(30, '0');
          out += dxfPair(40, dxfNum(opts.textHeight || 3.5));
          out += dxfPair(1, layout.text);
        }
      });
    }

    out += dxfPair(0, 'ENDSEC');
    out += dxfPair(0, 'EOF');
    return out;
  }

  // DXF-lite 匯入：逐對讀群組碼，收集 ENTITIES
  function importDXF(text, opts) {
    opts = opts || {};
    var sketch = createSketch(opts.name || 'DXF 匯入');
    var lines = String(text || '').split(/\r\n|\r|\n/);
    var pairs = [];
    for (var i = 0; i + 1 < lines.length; i += 2) {
      var code = parseInt(lines[i].trim(), 10);
      if (isNaN(code)) continue;
      pairs.push({ code: code, value: lines[i + 1].trim() });
    }
    var current = null;
    var entities = [];
    pairs.forEach(function (pair) {
      if (pair.code === 0) {
        if (current) entities.push(current);
        current = { type: pair.value, data: {}, vertices: [] };
        return;
      }
      if (!current) return;
      if (current.type === 'LWPOLYLINE' && pair.code === 10) {
        current.vertices.push({ x: parseFloat(pair.value), y: 0 });
        return;
      }
      if (current.type === 'LWPOLYLINE' && pair.code === 20 &&
          current.vertices.length > 0) {
        current.vertices[current.vertices.length - 1].y = parseFloat(pair.value);
        return;
      }
      // 同一碼重複時保留陣列（例如舊式 POLYLINE 頂點另行處理）
      if (has(current.data, pair.code)) {
        if (!Array.isArray(current.data[pair.code])) {
          current.data[pair.code] = [current.data[pair.code]];
        }
        current.data[pair.code].push(pair.value);
      } else {
        current.data[pair.code] = pair.value;
      }
    });
    if (current) entities.push(current);

    function f(data, code, fallback) {
      var v = data[code];
      if (Array.isArray(v)) v = v[0];
      var n = parseFloat(v);
      return isNaN(n) ? (fallback || 0) : n;
    }

    var imported = 0;
    var skipped = 0;
    entities.forEach(function (ent) {
      var layerName = ent.data[8];
      var layerId = layerName
        ? ensureLayer(sketch, String(layerName))
        : sketch.activeLayer;
      var o = { layer: layerId };
      switch (ent.type) {
        case 'LINE':
          addLineXY(sketch,
            f(ent.data, 10), f(ent.data, 20),
            f(ent.data, 11), f(ent.data, 21),
            Object.assign({ weldTolerance: GEOM_EPS }, o));
          imported += 1;
          break;
        case 'CIRCLE':
          addCircleXY(sketch, f(ent.data, 10), f(ent.data, 20),
            Math.abs(f(ent.data, 40)), o);
          imported += 1;
          break;
        case 'ARC':
          addArcXY(sketch, f(ent.data, 10), f(ent.data, 20),
            Math.abs(f(ent.data, 40)), f(ent.data, 50), f(ent.data, 51), o);
          imported += 1;
          break;
        case 'POINT':
          addPointEntity(sketch,
            { x: f(ent.data, 10), y: f(ent.data, 20) }, o);
          imported += 1;
          break;
        case 'LWPOLYLINE':
          if (ent.vertices.length >= 2) {
            addPolylineXY(sketch, ent.vertices,
              Object.assign({ closed: (parseInt(ent.data[70], 10) & 1) === 1 }, o));
            imported += 1;
          } else {
            skipped += 1;
          }
          break;
        case 'ELLIPSE': {
          var cx = f(ent.data, 10);
          var cy = f(ent.data, 20);
          var mx = f(ent.data, 11);
          var my = f(ent.data, 21);
          var rx = Math.hypot(mx, my);
          var ratio = Math.abs(f(ent.data, 40, 1));
          addEllipse(sketch, { x: cx, y: cy }, rx, rx * ratio,
            Object.assign({ rotation: vAngleDeg({ x: mx, y: my }) }, o));
          imported += 1;
          break;
        }
        default:
          if (['SECTION', 'ENDSEC', 'EOF', 'TABLE', 'ENDTAB', 'LAYER']
              .indexOf(ent.type) < 0) {
            skipped += 1;
          }
          break;
      }
    });
    weldPoints(sketch, GEOM_EPS);
    return { sketch: sketch, imported: imported, skipped: skipped };
  }

  function importDXFLite(text, opts) {
    return importDXF(text, opts).sketch;
  }

  /* ---------------- SVG 匯出 ---------------- */

  function svgPathFromPoints(pts, closed, flipY, height) {
    if (pts.length === 0) return '';
    function tx(p) { return fmtNum(p.x, 4); }
    function ty(p) { return fmtNum(flipY ? height - p.y : p.y, 4); }
    var d = 'M ' + tx(pts[0]) + ' ' + ty(pts[0]);
    for (var i = 1; i < pts.length; i++) {
      d += ' L ' + tx(pts[i]) + ' ' + ty(pts[i]);
    }
    if (closed) d += ' Z';
    return d;
  }

  function exportSVG(sketch, opts) {
    opts = opts || {};
    var bb = sketchBBox(sketch, { visibleOnly: opts.visibleOnly }) ||
      makeBBox(0, 0, 100, 100);
    var margin = num(opts.margin, 10);
    bb = bboxExpand(bb, margin);
    var width = Math.max(1, bb.width);
    var height = Math.max(1, bb.height);
    var strokeWidth = num(opts.strokeWidth, Math.max(width, height) / 400);
    var background = opts.background === undefined ? '#ffffff' : opts.background;

    // 以 viewBox + y 翻轉群組呈現，幾何座標保持原值
    var out = [];
    out.push('<?xml version="1.0" encoding="UTF-8"?>');
    out.push('<svg xmlns="http://www.w3.org/2000/svg" ' +
      'viewBox="' + fmtNum(bb.minX, 4) + ' ' + fmtNum(bb.minY, 4) + ' ' +
      fmtNum(width, 4) + ' ' + fmtNum(height, 4) + '" ' +
      'width="' + fmtNum(width, 2) + '" height="' + fmtNum(height, 2) + '">');
    out.push('<title>' + escapeXml(sketch.name) + '</title>');
    if (background) {
      out.push('<rect x="' + fmtNum(bb.minX, 4) + '" y="' + fmtNum(bb.minY, 4) +
        '" width="' + fmtNum(width, 4) + '" height="' + fmtNum(height, 4) +
        '" fill="' + escapeXml(background) + '"/>');
    }
    out.push('<g transform="translate(0 ' + fmtNum(bb.minY * 2 + height, 4) +
      ') scale(1 -1)" fill="none" stroke-linecap="round" stroke-linejoin="round">');

    sketch.layers.forEach(function (layer) {
      if (opts.visibleOnly && layer.visible === false) return;
      var ents = entitiesOnLayer(sketch, layer.id);
      if (ents.length === 0) return;
      out.push('<g id="layer-' + escapeXml(layer.id) + '" data-name="' +
        escapeXml(layer.name) + '" stroke="' + escapeXml(layer.color) +
        '" stroke-width="' + fmtNum(strokeWidth * num(layer.lineWidth, 1), 4) + '"' +
        (layer.visible === false ? ' display="none"' : '') + '>');
      ents.forEach(function (e) {
        if (opts.visibleOnly && e.visible === false) return;
        if (e.construction && opts.skipConstruction) return;
        var dash = e.construction ? ' stroke-dasharray="4 3"' : '';
        var c;
        switch (e.type) {
          case 'line': {
            var ends = lineEndpoints(sketch, e);
            if (!ends) break;
            out.push('<line x1="' + fmtNum(ends.a.x, 4) + '" y1="' + fmtNum(ends.a.y, 4) +
              '" x2="' + fmtNum(ends.b.x, 4) + '" y2="' + fmtNum(ends.b.y, 4) + '"' + dash + '/>');
            break;
          }
          case 'circle': {
            c = getPoint(sketch, e.center);
            if (!c) break;
            out.push('<circle cx="' + fmtNum(c.x, 4) + '" cy="' + fmtNum(c.y, 4) +
              '" r="' + fmtNum(e.r, 4) + '"' + dash + '/>');
            break;
          }
          case 'arc': {
            c = getPoint(sketch, e.center);
            if (!c) break;
            var s = arcPoint(c, e.r, e.startAngle);
            var en = arcPoint(c, e.r, e.endAngle);
            var sweep = sweepDeg(e.startAngle, e.endAngle);
            var largeArc = sweep > 180 ? 1 : 0;
            // y 翻轉群組內，逆時針弧對應 SVG sweep-flag 1
            out.push('<path d="M ' + fmtNum(s.x, 4) + ' ' + fmtNum(s.y, 4) +
              ' A ' + fmtNum(e.r, 4) + ' ' + fmtNum(e.r, 4) + ' 0 ' +
              largeArc + ' 1 ' + fmtNum(en.x, 4) + ' ' + fmtNum(en.y, 4) +
              '"' + dash + '/>');
            break;
          }
          case 'ellipse': {
            c = getPoint(sketch, e.center);
            if (!c) break;
            out.push('<ellipse cx="' + fmtNum(c.x, 4) + '" cy="' + fmtNum(c.y, 4) +
              '" rx="' + fmtNum(e.rx, 4) + '" ry="' + fmtNum(e.ry, 4) +
              '" transform="rotate(' + fmtNum(e.rotation, 4) + ' ' +
              fmtNum(c.x, 4) + ' ' + fmtNum(c.y, 4) + ')"' + dash + '/>');
            break;
          }
          case 'point': {
            var p = getPoint(sketch, e.point);
            if (!p) break;
            out.push('<circle cx="' + fmtNum(p.x, 4) + '" cy="' + fmtNum(p.y, 4) +
              '" r="' + fmtNum(strokeWidth * 2, 4) + '" fill="' +
              escapeXml(layer.color) + '" stroke="none"/>');
            break;
          }
          default: {
            var pts = sampleEntity(sketch, e, { curveSegments: 96 });
            out.push('<path d="' + svgPathFromPoints(pts, isClosedEntity(e), false, 0) +
              '"' + dash + '/>');
            break;
          }
        }
      });
      out.push('</g>');
    });

    if (opts.includeDimensions) {
      var fontSize = num(opts.fontSize, Math.max(width, height) / 40);
      out.push('<g stroke="#888888" stroke-width="' + fmtNum(strokeWidth / 2, 4) + '">');
      sketch.dimensions.forEach(function (dim) {
        var layout = dimensionLayout(sketch, dim);
        if (!layout) return;
        var segs = (layout.extensionLines || []).slice();
        if (layout.kind === 'linear' && layout.dimensionLine) {
          segs.push(layout.dimensionLine);
        }
        if (layout.leaderLine) segs.push(layout.leaderLine);
        segs.forEach(function (seg) {
          out.push('<line x1="' + fmtNum(seg[0].x, 4) + '" y1="' + fmtNum(seg[0].y, 4) +
            '" x2="' + fmtNum(seg[1].x, 4) + '" y2="' + fmtNum(seg[1].y, 4) + '"/>');
        });
        if (layout.textPos) {
          // 文字在翻轉群組內需再翻回來才不會上下顛倒
          out.push('<text x="' + fmtNum(layout.textPos.x, 4) + '" y="' +
            fmtNum(layout.textPos.y, 4) + '" font-size="' + fmtNum(fontSize, 3) +
            '" fill="#333333" stroke="none" text-anchor="middle" ' +
            'transform="translate(0 ' + fmtNum(layout.textPos.y * 2, 4) +
            ') scale(1 -1)">' + escapeXml(layout.text) + '</text>');
        }
      });
      out.push('</g>');
    }

    out.push('</g>');
    out.push('</svg>');
    return out.join('\n');
  }

  /* ---------------- 其他匯出：CSV / G-code / STL ---------------- */

  function exportPointsCSV(sketch) {
    var rows = ['id,x,y,fixed,name'];
    listPoints(sketch).forEach(function (p) {
      rows.push([p.id, fmtNum(p.x, 6), fmtNum(p.y, 6),
        p.fixed ? '1' : '0', p.name || ''].join(','));
    });
    return rows.join('\n');
  }

  function exportEntitiesCSV(sketch) {
    var rows = ['id,type,layer,length,area,construction'];
    listEntities(sketch).forEach(function (e) {
      var layer = getLayer(sketch, e.layer);
      rows.push([
        e.id, e.type, layer ? layer.name : '',
        fmtNum(entityLength(sketch, e), 4),
        fmtNum(entityArea(sketch, e), 4),
        e.construction ? '1' : '0'
      ].join(','));
    });
    return rows.join('\n');
  }

  // G-code-lite：沿封閉輪廓走刀（示意，未計刀具補償與進給安全）
  function exportGCode(sketch, opts) {
    opts = opts || {};
    var feed = num(opts.feed, 600);
    var plungeFeed = num(opts.plungeFeed, 200);
    var cutZ = num(opts.cutZ, -1);
    var safeZ = num(opts.safeZ, 5);
    var lines = [
      '; WhiskyBoss CAD G-code-lite（示意，請依機台確認）',
      '; 草圖：' + sketch.name,
      'G21 ; mm',
      'G90 ; 絕對座標',
      'G0 Z' + fmtNum(safeZ, 3)
    ];
    var profiles = closedProfiles(sketch);
    profiles.forEach(function (profile, idx) {
      lines.push('; 輪廓 ' + (idx + 1) + ' 面積 ' + fmtNum(profile.area, 2));
      var pts = profile.points;
      if (pts.length === 0) return;
      lines.push('G0 X' + fmtNum(pts[0].x, 3) + ' Y' + fmtNum(pts[0].y, 3));
      lines.push('G1 Z' + fmtNum(cutZ, 3) + ' F' + fmtNum(plungeFeed, 0));
      for (var i = 1; i < pts.length; i++) {
        lines.push('G1 X' + fmtNum(pts[i].x, 3) + ' Y' + fmtNum(pts[i].y, 3) +
          ' F' + fmtNum(feed, 0));
      }
      lines.push('G1 X' + fmtNum(pts[0].x, 3) + ' Y' + fmtNum(pts[0].y, 3) +
        ' F' + fmtNum(feed, 0));
      lines.push('G0 Z' + fmtNum(safeZ, 3));
    });
    lines.push('M2 ; 結束');
    return lines.join('\n');
  }

  // 把最大封閉輪廓拉伸成稜柱，輸出 ASCII STL（孔洞不處理，示意）
  function exportExtrudedSTL(sketch, thickness, opts) {
    opts = opts || {};
    var h = Math.abs(num(thickness, 10));
    var profiles = closedProfiles(sketch);
    if (profiles.length === 0) return 'solid kavalan\nendsolid kavalan\n';
    var pts = profiles[0].points;
    if (polygonSignedArea(pts) < 0) pts = pts.slice().reverse();
    var out = ['solid ' + (opts.name || 'kavalan-cad')];
    function facet(a, b, c) {
      var u = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
      var v = { x: c.x - a.x, y: c.y - a.y, z: c.z - a.z };
      var nx = u.y * v.z - u.z * v.y;
      var ny = u.z * v.x - u.x * v.z;
      var nz = u.x * v.y - u.y * v.x;
      var l = Math.hypot(nx, ny, nz) || 1;
      out.push('  facet normal ' + fmtNum(nx / l, 6) + ' ' +
        fmtNum(ny / l, 6) + ' ' + fmtNum(nz / l, 6));
      out.push('    outer loop');
      [a, b, c].forEach(function (p) {
        out.push('      vertex ' + fmtNum(p.x, 5) + ' ' +
          fmtNum(p.y, 5) + ' ' + fmtNum(p.z, 5));
      });
      out.push('    endloop');
      out.push('  endfacet');
    }
    var n = pts.length;
    var centroid = polygonCentroid(pts);
    var i;
    for (i = 0; i < n; i++) {
      var a = pts[i];
      var b = pts[(i + 1) % n];
      // 側面
      facet({ x: a.x, y: a.y, z: 0 }, { x: b.x, y: b.y, z: 0 },
        { x: b.x, y: b.y, z: h });
      facet({ x: a.x, y: a.y, z: 0 }, { x: b.x, y: b.y, z: h },
        { x: a.x, y: a.y, z: h });
      // 頂面（扇形三角化，凸/近凸輪廓適用，示意）
      facet({ x: centroid.x, y: centroid.y, z: h },
        { x: a.x, y: a.y, z: h }, { x: b.x, y: b.y, z: h });
      // 底面
      facet({ x: centroid.x, y: centroid.y, z: 0 },
        { x: b.x, y: b.y, z: 0 }, { x: a.x, y: a.y, z: 0 });
    }
    out.push('endsolid ' + (opts.name || 'kavalan-cad'));
    return out.join('\n');
  }

  /* ---------------- 序列化 / VFS ---------------- */

  function serialize(sketch) {
    requireSketch(sketch);
    return JSON.stringify({
      format: 'kavalan-cad-sketch',
      version: 1,
      sketch: sketch
    }, null, 2);
  }

  function deserialize(text) {
    var data = typeof text === 'string' ? JSON.parse(text) : text;
    var raw = data && data.sketch ? data.sketch : data;
    if (!raw || typeof raw !== 'object') {
      throw new Error('草圖資料格式錯誤');
    }
    var sketch = createSketch(raw.name || '未命名草圖', {
      units: raw.units || 'mm',
      layers: []
    });
    sketch.points = clone(raw.points || {});
    sketch.entities = clone(raw.entities || {});
    sketch.constraints = clone(raw.constraints || []);
    sketch.dimensions = clone(raw.dimensions || []);
    sketch.layers = clone(raw.layers || []);
    sketch.activeLayer = raw.activeLayer ||
      (sketch.layers[0] && sketch.layers[0].id) || null;
    sketch.counters = Object.assign(
      { point: 0, entity: 0, constraint: 0, dimension: 0, layer: 0 },
      clone(raw.counters || {}));
    sketch.meta = clone(raw.meta || {});
    if (sketch.layers.length === 0) {
      addLayer(sketch, '輪廓');
      sketch.activeLayer = sketch.layers[0].id;
    }
    // counters 若遺失，由既有 id 推回，避免新 id 撞號
    function bump(kind, ids, prefix) {
      ids.forEach(function (id) {
        var match = String(id).match(new RegExp('^' + prefix + '(\\d+)$'));
        if (match) {
          sketch.counters[kind] = Math.max(
            sketch.counters[kind], parseInt(match[1], 10));
        }
      });
    }
    bump('point', keysOf(sketch.points), 'p');
    bump('entity', keysOf(sketch.entities), 'e');
    bump('constraint', sketch.constraints.map(function (c) { return c.id; }), 'c');
    bump('dimension', sketch.dimensions.map(function (d) { return d.id; }), 'd');
    bump('layer', sketch.layers.map(function (l) { return l.id; }), 'L');
    return sketch;
  }

  function saveToVFS(sketch, path) {
    if (!KOS.fs || typeof KOS.fs.write !== 'function') {
      return { ok: false, error: 'VFS 未就緒' };
    }
    try {
      var dir = path.substring(0, path.lastIndexOf('/'));
      if (dir && KOS.fs.exists && !KOS.fs.exists(dir) &&
          typeof KOS.fs.mkdir === 'function') {
        KOS.fs.mkdir(dir, true);
      }
      KOS.fs.write(path, serialize(sketch));
      return { ok: true, path: path };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  }

  function loadFromVFS(path) {
    if (!KOS.fs || typeof KOS.fs.read !== 'function') {
      return { ok: false, error: 'VFS 未就緒' };
    }
    try {
      var text = KOS.fs.read(path);
      return { ok: true, sketch: deserialize(text), path: path };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  }

  function exportToVFS(sketch, path, format) {
    if (!KOS.fs || typeof KOS.fs.write !== 'function') {
      return { ok: false, error: 'VFS 未就緒' };
    }
    var content;
    if (format === 'dxf') content = exportDXF(sketch, { includeDimensions: true });
    else if (format === 'svg') content = exportSVG(sketch, { includeDimensions: true });
    else if (format === 'gcode') content = exportGCode(sketch);
    else if (format === 'stl') content = exportExtrudedSTL(sketch, 10);
    else content = serialize(sketch);
    try {
      KOS.fs.write(path, content);
      return { ok: true, path: path, bytes: content.length };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  }

  /* ================================================================
     參數化產生器與範例草圖
     ================================================================ */

  // 螺栓孔陣列座標：回傳 [{x,y,angle}...]
  function boltPattern(cx, cy, boltCircleRadius, count, startAngleDeg) {
    var n = Math.max(1, Math.floor(num(count, 4)));
    var start = num(startAngleDeg, 45);
    var out = [];
    for (var i = 0; i < n; i++) {
      var ang = start + 360 * i / n;
      var p = polar(cx, cy, boltCircleRadius, ang);
      out.push({ x: p.x, y: p.y, angle: normDeg(ang) });
    }
    return out;
  }

  function addBoltPattern(sketch, cx, cy, boltCircleRadius, count, holeRadius, opts) {
    opts = opts || {};
    var positions = boltPattern(cx, cy, boltCircleRadius, count, opts.startAngle);
    var holeLayer = opts.layer || ensureLayer(sketch, '孔位');
    var centerIds = [];
    var circleIds = [];
    positions.forEach(function (pos) {
      var pid = addPoint(sketch, pos.x, pos.y);
      centerIds.push(pid);
      circleIds.push(addCircle(sketch, pid, holeRadius, { layer: holeLayer }));
    });
    var boltCircleId = null;
    if (opts.drawBoltCircle !== false) {
      var centerLayer = ensureLayer(sketch, '中心線');
      boltCircleId = addCircleXY(sketch, cx, cy, boltCircleRadius, {
        layer: centerLayer, construction: true
      });
    }
    return {
      positions: positions,
      centerIds: centerIds,
      circleIds: circleIds,
      boltCircleId: boltCircleId
    };
  }

  /* 齒輪參數（標準全齒高，壓力角 20°）：
     模數 m、齒數 z：節圓 d=mz，齒頂圓 da=m(z+2)，齒根圓 df=m(z-2.5)。
     齒形以梯形近似漸開線（示意），供草圖輪廓與雷切/列印參考。 */
  function gearParams(teeth, moduleSize, opts) {
    opts = opts || {};
    var z = Math.max(6, Math.floor(num(teeth, 20)));
    var m = Math.max(0.1, num(moduleSize, 2));
    var pitchRadius = m * z / 2;
    var addendum = m * num(opts.addendumFactor, 1);
    var dedendum = m * num(opts.dedendumFactor, 1.25);
    return {
      teeth: z,
      module: m,
      pitchRadius: pitchRadius,
      pitchDiameter: pitchRadius * 2,
      tipRadius: pitchRadius + addendum,
      rootRadius: Math.max(0.1, pitchRadius - dedendum),
      circularPitch: PI * m,
      toothThickness: PI * m / 2,
      pressureAngle: num(opts.pressureAngle, 20),
      centerDistanceWith: function (otherTeeth) {
        return m * (z + Math.max(6, Math.floor(num(otherTeeth)))) / 2;
      }
    };
  }

  // 齒輪外形點列（梯形齒，含齒根圓弧取樣），回傳 {points, params}
  function gearProfile(teeth, moduleSize, opts) {
    opts = opts || {};
    var params = gearParams(teeth, moduleSize, opts);
    var cx = num(opts.cx);
    var cy = num(opts.cy);
    var z = params.teeth;
    var pitchAngle = 360 / z;
    // 齒厚佔節距比例（節圓上 0.5），齒頂較窄、齒根較寬，模擬壓力角收斂
    var tipHalf = pitchAngle * num(opts.tipFraction, 0.16);
    var rootHalf = pitchAngle * num(opts.rootFraction, 0.30);
    var rootArcSegments = Math.max(1, Math.floor(num(opts.rootArcSegments, 3)));
    var points = [];
    for (var i = 0; i < z; i++) {
      var centerAng = i * pitchAngle + num(opts.rotation);
      var a0 = centerAng - pitchAngle / 2;
      var seq = [
        { r: params.rootRadius, ang: a0 },
        { r: params.rootRadius, ang: centerAng - rootHalf },
        { r: params.tipRadius, ang: centerAng - tipHalf },
        { r: params.tipRadius, ang: centerAng + tipHalf },
        { r: params.rootRadius, ang: centerAng + rootHalf }
      ];
      // 齒根段 a0 -> center-rootHalf 之間補取樣點，讓根圓較圓滑
      for (var s = 1; s < rootArcSegments; s++) {
        var t = s / rootArcSegments;
        points.push(polar(cx, cy, params.rootRadius,
          lerp(a0, centerAng - rootHalf, t)));
      }
      seq.forEach(function (item) {
        points.push(polar(cx, cy, item.r, item.ang));
      });
    }
    return { points: points, params: params };
  }

  function addGear(sketch, cx, cy, teeth, moduleSize, opts) {
    opts = clone(opts || {});
    opts.cx = cx;
    opts.cy = cy;
    var profile = gearProfile(teeth, moduleSize, opts);
    var gearId = addPolylineXY(sketch, profile.points, {
      closed: true,
      layer: opts.layer || sketch.activeLayer,
      name: '齒輪 z=' + profile.params.teeth + ' m=' + profile.params.module
    });
    var extras = {};
    if (opts.boreRadius) {
      extras.boreId = addCircleXY(sketch, cx, cy, opts.boreRadius, {
        layer: ensureLayer(sketch, '孔位')
      });
    }
    if (opts.drawPitchCircle) {
      extras.pitchCircleId = addCircleXY(
        sketch, cx, cy, profile.params.pitchRadius, {
          layer: ensureLayer(sketch, '中心線'), construction: true
        });
    }
    return {
      entityId: gearId,
      params: profile.params,
      boreId: extras.boreId || null,
      pitchCircleId: extras.pitchCircleId || null
    };
  }

  // 凸輪輪廓：基圓 + 升程以餘弦規律變化（示意）
  function camProfilePoints(cx, cy, baseRadius, lift, opts) {
    opts = opts || {};
    var segments = Math.max(24, Math.floor(num(opts.segments, 96)));
    var riseAngle = clamp(num(opts.riseAngle, 120), 10, 350);
    var pts = [];
    for (var i = 0; i < segments; i++) {
      var ang = 360 * i / segments;
      var r = baseRadius;
      if (ang < riseAngle) {
        r += lift * 0.5 * (1 - Math.cos(PI * ang / riseAngle));
      } else if (ang < riseAngle * 2) {
        r += lift * 0.5 * (1 + Math.cos(PI * (ang - riseAngle) / riseAngle));
      }
      pts.push(polar(cx, cy, r, ang + num(opts.rotation)));
    }
    return pts;
  }

  /* 範例：法蘭板（flange plate）
     120×80 板、四角螺栓孔、中央軸孔；板外形以水平/垂直/距離約束
     完全定位（左下角固定），孔徑以半徑約束，附主要尺寸。 */
  function demoSketch() {
    var sketch = createSketch('法蘭板範例');
    var outlineLayer = ensureLayer(sketch, '輪廓');
    var holeLayer = ensureLayer(sketch, '孔位');
    var centerLayer = ensureLayer(sketch, '中心線');

    var rect = addRectangle(sketch, 0, 0, 120, 80, {
      layer: outlineLayer,
      fixCorner: true,
      constraints: true,
      constrainSize: true
    });

    // 中央軸孔 ⌀40
    var boreCenter = addPoint(sketch, 60, 40);
    var bore = addCircle(sketch, boreCenter, 20, { layer: holeLayer, name: '軸孔' });
    addConstraint(sketch, 'radius', [bore], 20);
    addConstraint(sketch, 'distanceX', [rect.points[0], boreCenter], 60);
    addConstraint(sketch, 'distanceY', [rect.points[0], boreCenter], 40);

    // 四角螺栓孔 ⌀9，邊距 15
    var boltPositions = [
      { x: 15, y: 15 }, { x: 105, y: 15 },
      { x: 105, y: 65 }, { x: 15, y: 65 }
    ];
    var boltCircles = [];
    boltPositions.forEach(function (pos, i) {
      var pid = addPoint(sketch, pos.x, pos.y);
      var cid = addCircle(sketch, pid, 4.5, {
        layer: holeLayer, name: '螺栓孔 ' + (i + 1)
      });
      boltCircles.push(cid);
      addConstraint(sketch, 'diameter', [cid], 9);
    });
    if (boltCircles.length > 1) {
      addConstraint(sketch, 'equalRadius', [boltCircles[0], boltCircles[1]]);
    }

    // 中心線（建構）
    addLineXY(sketch, -10, 40, 130, 40, {
      layer: centerLayer, construction: true
    });
    addLineXY(sketch, 60, -10, 60, 90, {
      layer: centerLayer, construction: true
    });

    // 尺寸標註
    addDimension(sketch, 'horizontal', [rect.points[0], rect.points[1]],
      { offset: 12 });
    addDimension(sketch, 'vertical', [rect.points[0], rect.points[3]],
      { offset: 12 });
    addDimension(sketch, 'diameter', [bore], { offset: 8 });
    addDimension(sketch, 'diameter', [boltCircles[0]], { offset: 8 });
    addDimension(sketch, 'linear', [rect.points[0], boreCenter], { offset: -10 });

    sketch.meta.note = '範例：120×80 法蘭板，中央 ⌀40 軸孔與四個 ⌀9 螺栓孔';
    return sketch;
  }

  // 圓形法蘭：外圓 + 軸孔 + 螺栓孔環
  function flangeSketch(opts) {
    opts = opts || {};
    var outerR = num(opts.outerRadius, 60);
    var boreR = num(opts.boreRadius, 20);
    var boltCount = Math.floor(num(opts.boltCount, 6));
    var boltCircleR = num(opts.boltCircleRadius, 45);
    var holeR = num(opts.holeRadius, 4.5);
    var sketch = createSketch(opts.name || '圓形法蘭');
    var center = addPoint(sketch, 0, 0, { fixed: true });
    var outer = addCircle(sketch, center, outerR, {
      layer: ensureLayer(sketch, '輪廓'), name: '外圓'
    });
    addConstraint(sketch, 'radius', [outer], outerR);
    var bore = addCircle(sketch, addPoint(sketch, 0, 0), boreR, {
      layer: ensureLayer(sketch, '孔位'), name: '軸孔'
    });
    addConstraint(sketch, 'concentric', [outer, bore]);
    addConstraint(sketch, 'diameter', [bore], boreR * 2);
    var bolts = addBoltPattern(sketch, 0, 0, boltCircleR, boltCount, holeR, {
      startAngle: num(opts.startAngle, 0)
    });
    bolts.circleIds.forEach(function (cid) {
      addConstraint(sketch, 'diameter', [cid], holeR * 2);
    });
    addDimension(sketch, 'diameter', [outer], { offset: 10 });
    addDimension(sketch, 'diameter', [bore], { offset: 8 });
    if (bolts.boltCircleId) {
      addDimension(sketch, 'diameter', [bolts.boltCircleId], { offset: 6 });
    }
    return sketch;
  }

  // 六角螺帽俯視：六角形（對邊距 acrossFlats）+ 內螺紋孔（示意）
  function hexNutSketch(acrossFlats, boreDiameter, opts) {
    opts = opts || {};
    var af = num(acrossFlats, 19);
    var circumRadius = af / Math.sqrt(3);
    var sketch = createSketch(opts.name || '六角螺帽');
    var hex = addRegularPolygon(sketch, 0, 0, circumRadius, 6, {
      rotation: 0, layer: ensureLayer(sketch, '輪廓')
    });
    var bore = addCircleXY(sketch, 0, 0, num(boreDiameter, 10) / 2, {
      layer: ensureLayer(sketch, '孔位')
    });
    addCircleXY(sketch, 0, 0, af / 2, {
      layer: ensureLayer(sketch, '中心線'), construction: true
    });
    addDimension(sketch, 'diameter', [bore], { offset: 6 });
    sketch.meta.note = '對邊距 ' + af + ' mm（示意）';
    return { sketch: sketch, hexId: hex, boreId: bore };
  }

  // L 型支架輪廓
  function bracketSketch(opts) {
    opts = opts || {};
    var w = num(opts.width, 100);
    var h = num(opts.height, 80);
    var t = num(opts.legThickness, 30);
    var sketch = createSketch(opts.name || 'L 型支架');
    var pts = [
      { x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: t },
      { x: t, y: t }, { x: t, y: h }, { x: 0, y: h }
    ];
    var ids = pts.map(function (p, i) {
      return addPoint(sketch, p.x, p.y, { fixed: i === 0 });
    });
    var lines = [];
    for (var i = 0; i < ids.length; i++) {
      lines.push(addLine(sketch, ids[i], ids[(i + 1) % ids.length], {
        layer: ensureLayer(sketch, '輪廓')
      }));
    }
    addConstraint(sketch, 'horizontal', [lines[0]]);
    addConstraint(sketch, 'vertical', [lines[1]]);
    addConstraint(sketch, 'horizontal', [lines[2]]);
    addConstraint(sketch, 'vertical', [lines[3]]);
    addConstraint(sketch, 'horizontal', [lines[4]]);
    addConstraint(sketch, 'vertical', [lines[5]]);
    addConstraint(sketch, 'distance', [ids[0], ids[1]], w);
    addConstraint(sketch, 'distance', [ids[5], ids[0]], h);
    // 兩腿各一孔
    var hole1 = addCircleXY(sketch, w - t / 2, t / 2, 5, {
      layer: ensureLayer(sketch, '孔位')
    });
    var hole2 = addCircleXY(sketch, t / 2, h - t / 2, 5, {
      layer: ensureLayer(sketch, '孔位')
    });
    addConstraint(sketch, 'equalRadius', [hole1, hole2]);
    addDimension(sketch, 'horizontal', [ids[0], ids[1]], { offset: 12 });
    addDimension(sketch, 'vertical', [ids[0], ids[5]], { offset: 12 });
    return sketch;
  }

  // 墊片：圓角矩形 + 四孔 + 中央大孔
  function gasketSketch(opts) {
    opts = opts || {};
    var w = num(opts.width, 140);
    var h = num(opts.height, 90);
    var sketch = createSketch(opts.name || '墊片');
    addRoundedRectangle(sketch, -w / 2, -h / 2, w, h, num(opts.cornerRadius, 12), {
      layer: ensureLayer(sketch, '輪廓')
    });
    addCircleXY(sketch, 0, 0, num(opts.boreRadius, 25), {
      layer: ensureLayer(sketch, '孔位')
    });
    var inset = num(opts.holeInset, 16);
    [
      { x: -w / 2 + inset, y: -h / 2 + inset },
      { x: w / 2 - inset, y: -h / 2 + inset },
      { x: w / 2 - inset, y: h / 2 - inset },
      { x: -w / 2 + inset, y: h / 2 - inset }
    ].forEach(function (pos) {
      addCircleXY(sketch, pos.x, pos.y, num(opts.holeRadius, 4), {
        layer: ensureLayer(sketch, '孔位')
      });
    });
    return sketch;
  }

  var PRESETS = [
    { id: 'flange-plate', label: '法蘭板（範例）', create: function () { return demoSketch(); } },
    { id: 'round-flange', label: '圓形法蘭', create: function () { return flangeSketch(); } },
    { id: 'bracket', label: 'L 型支架', create: function () { return bracketSketch(); } },
    { id: 'gasket', label: '墊片', create: function () { return gasketSketch(); } },
    {
      id: 'gear', label: '齒輪 z=20 m=2',
      create: function () {
        var s = createSketch('齒輪 z=20 m=2');
        addGear(s, 0, 0, 20, 2, { boreRadius: 6, drawPitchCircle: true });
        return s;
      }
    },
    {
      id: 'hex-nut', label: '六角螺帽 M10',
      create: function () { return hexNutSketch(19, 10).sketch; }
    }
  ];

  function createPreset(presetId) {
    for (var i = 0; i < PRESETS.length; i++) {
      if (PRESETS[i].id === presetId) return PRESETS[i].create();
    }
    return null;
  }

  /* ================================================================
     復原 / 重做歷史（序列化快照堆疊）
     ================================================================ */

  function createHistory(limit) {
    return {
      limit: Math.max(1, Math.floor(num(limit, 50))),
      undoStack: [],
      redoStack: []
    };
  }

  function historyPush(history, sketch, label) {
    history.undoStack.push({
      label: label || '編輯',
      snapshot: serialize(sketch)
    });
    while (history.undoStack.length > history.limit) {
      history.undoStack.shift();
    }
    history.redoStack.length = 0;
    return history.undoStack.length;
  }

  function historyUndo(history, currentSketch) {
    if (history.undoStack.length === 0) return null;
    if (currentSketch) {
      history.redoStack.push({
        label: '重做點',
        snapshot: serialize(currentSketch)
      });
    }
    var entry = history.undoStack.pop();
    return { sketch: deserialize(entry.snapshot), label: entry.label };
  }

  function historyRedo(history, currentSketch) {
    if (history.redoStack.length === 0) return null;
    if (currentSketch) {
      history.undoStack.push({
        label: '復原點',
        snapshot: serialize(currentSketch)
      });
    }
    var entry = history.redoStack.pop();
    return { sketch: deserialize(entry.snapshot), label: entry.label };
  }

  function historyState(history) {
    return {
      canUndo: history.undoStack.length > 0,
      canRedo: history.redoStack.length > 0,
      undoDepth: history.undoStack.length,
      redoDepth: history.redoStack.length,
      nextUndoLabel: history.undoStack.length
        ? history.undoStack[history.undoStack.length - 1].label : null
    };
  }

  /* ---------------- 公差與配合（示意） ----------------
     簡化版孔軸配合：給定公稱尺寸與配合代號估計間隙範圍。
     數值為教學示意，非 ISO 286 完整查表。 */
  var FIT_CLASSES = {
    'H7/g6': { label: '間隙配合（滑動）', hole: [0, 25], shaft: [-34, -9] },
    'H7/h6': { label: '間隙配合（定位）', hole: [0, 25], shaft: [-16, 0] },
    'H7/k6': { label: '過渡配合', hole: [0, 25], shaft: [2, 18] },
    'H7/p6': { label: '過盈配合（壓入）', hole: [0, 25], shaft: [26, 42] },
    'H8/f7': { label: '間隙配合（轉動）', hole: [0, 39], shaft: [-50, -25] }
  };

  function fitClearance(nominalMm, fitClass) {
    var fit = FIT_CLASSES[fitClass] || FIT_CLASSES['H7/g6'];
    // 偏差以 μm 計，依公稱尺寸粗略縮放（示意）
    var scale = Math.pow(Math.max(1, num(nominalMm, 25)) / 25, 1 / 3);
    var holeMin = fit.hole[0] * scale;
    var holeMax = fit.hole[1] * scale;
    var shaftMin = fit.shaft[0] * scale;
    var shaftMax = fit.shaft[1] * scale;
    return {
      nominal: num(nominalMm),
      fitClass: fitClass || 'H7/g6',
      label: fit.label,
      holeDeviationUm: [roundTo(holeMin, 1), roundTo(holeMax, 1)],
      shaftDeviationUm: [roundTo(shaftMin, 1), roundTo(shaftMax, 1)],
      minClearanceUm: roundTo(holeMin - shaftMax, 1),
      maxClearanceUm: roundTo(holeMax - shaftMin, 1),
      note: '示意估算，正式設計請查 ISO 286 公差表'
    };
  }

  /* ================================================================
     公開 API
     ================================================================ */

  KOS.pro.cad = {
    // 常數與目錄
    ENTITY_TYPES: ENTITY_TYPES,
    CONSTRAINT_TYPES: CONSTRAINT_TYPES,
    DIMENSION_TYPES: DIMENSION_TYPES,
    LAYER_COLORS: LAYER_COLORS,
    MATERIALS: MATERIALS,
    FIT_CLASSES: FIT_CLASSES,
    PRESETS: PRESETS.map(function (p) { return { id: p.id, label: p.label }; }),
    SNAP_PRIORITY: SNAP_PRIORITY,

    // 草圖與點
    createSketch: createSketch,
    isSketch: isSketch,
    addPoint: addPoint,
    addOrFindPoint: addOrFindPoint,
    getPoint: getPoint,
    listPoints: listPoints,
    movePoint: movePoint,
    translatePoint: translatePoint,
    setPointFixed: setPointFixed,
    removePoint: removePoint,
    entitiesUsingPoint: entitiesUsingPoint,

    // 實體建立
    addLine: addLine,
    addLineXY: addLineXY,
    addCircle: addCircle,
    addCircleXY: addCircleXY,
    addArc: addArc,
    addArcXY: addArcXY,
    addArcFromPoints: addArcFromPoints,
    arcFromThreePoints: arcFromThreePoints,
    addPolyline: addPolyline,
    addPolylineXY: addPolylineXY,
    addSpline: addSpline,
    addEllipse: addEllipse,
    addPointEntity: addPointEntity,
    addRectangle: addRectangle,
    addRoundedRectangle: addRoundedRectangle,
    roundedRectPoints: roundedRectPoints,
    addSlot: addSlot,
    slotPoints: slotPoints,
    addRegularPolygon: addRegularPolygon,
    regularPolygonPoints: regularPolygonPoints,
    addStar: addStar,
    starPoints: starPoints,

    // 實體管理
    getEntity: getEntity,
    listEntities: listEntities,
    removeEntity: removeEntity,
    duplicateEntity: duplicateEntity,
    setEntityConstruction: setEntityConstruction,
    entityPointIds: entityPointIds,
    entityPoints: entityPoints,

    // 圖層
    addLayer: addLayer,
    getLayer: getLayer,
    findLayerByName: findLayerByName,
    ensureLayer: ensureLayer,
    setActiveLayer: setActiveLayer,
    updateLayer: updateLayer,
    removeLayer: removeLayer,
    setEntityLayer: setEntityLayer,
    entitiesOnLayer: entitiesOnLayer,
    isEntityVisible: isEntityVisible,
    isEntityLocked: isEntityLocked,
    layerStats: layerStats,

    // 幾何查詢
    entityEndpoints: entityEndpoints,
    entityCenter: entityCenter,
    entityMidpoints: entityMidpoints,
    sampleEntity: sampleEntity,
    isClosedEntity: isClosedEntity,
    entityLength: entityLength,
    entityBBox: entityBBox,
    entityArea: entityArea,
    entityCentroid: entityCentroid,
    distanceToEntity: distanceToEntity,
    sketchBBox: sketchBBox,
    totalLength: totalLength,
    sketchStats: sketchStats,
    closedProfiles: closedProfiles,
    netProfileArea: netProfileArea,
    plateMass: plateMass,

    // 約束與求解
    addConstraint: addConstraint,
    getConstraint: getConstraint,
    removeConstraint: removeConstraint,
    setConstraintEnabled: setConstraintEnabled,
    setConstraintValue: setConstraintValue,
    constraintsForRef: constraintsForRef,
    constraintLabel: constraintLabel,
    constraintResidual: constraintResidual,
    constraintResidualNorm: constraintResidualNorm,
    evaluateConstraints: evaluateConstraints,
    validateConstraintRefs: validateConstraintRefs,
    solve: solve,
    dofEstimate: dofEstimate,
    isFullyConstrained: isFullyConstrained,
    dragPointAndSolve: dragPointAndSolve,
    diagnoseConstraints: diagnoseConstraints,

    // 尺寸
    addDimension: addDimension,
    getDimension: getDimension,
    removeDimension: removeDimension,
    measureDimension: measureDimension,
    formatDimension: formatDimension,
    formatLength: formatLength,
    dimensionLayout: dimensionLayout,
    addDrivingDimension: addDrivingDimension,
    setDrivingDimensionValue: setDrivingDimensionValue,
    convertUnit: convertUnit,

    // 變換
    applyMatrixToSketch: applyMatrixToSketch,
    translateSketch: translateSketch,
    rotateSketch: rotateSketch,
    scaleSketch: scaleSketch,
    mirrorSketch: mirrorSketch,
    transformSelection: transformSelection,
    cloneSketch: cloneSketch,
    mergeSketch: mergeSketch,
    matIdentity: matIdentity,
    matTranslate: matTranslate,
    matRotate: matRotate,
    matScale: matScale,
    matMirror: matMirror,
    matMultiply: matMultiply,
    matApply: matApply,
    matInvert: matInvert,
    matSimilarity: matSimilarity,

    // 吸附與點選
    snapPoint: snapPoint,
    snapCandidates: snapCandidates,
    snapAngle: snapAngle,
    nearestEntity: nearestEntity,
    nearestPoint: nearestPoint,
    entitiesInRect: entitiesInRect,
    entityIntersections: entityIntersections,

    // 編輯操作
    splitLine: splitLine,
    splitLineAtPoint: splitLineAtPoint,
    extendLine: extendLine,
    setLineLength: setLineLength,
    filletLines: filletLines,
    chamferLines: chamferLines,
    offsetEntity: offsetEntity,
    offsetPolylinePoints: offsetPolylinePoints,
    arrayLinear: arrayLinear,
    arrayPolar: arrayPolar,
    mirrorEntities: mirrorEntities,
    explodePolyline: explodePolyline,
    weldPoints: weldPoints,
    removeOrphanPoints: removeOrphanPoints,
    cleanupSketch: cleanupSketch,
    validateSketch: validateSketch,

    // 匯出 / 匯入 / 序列化
    exportDXF: exportDXF,
    importDXF: importDXF,
    importDXFLite: importDXFLite,
    exportSVG: exportSVG,
    exportPointsCSV: exportPointsCSV,
    exportEntitiesCSV: exportEntitiesCSV,
    exportGCode: exportGCode,
    exportExtrudedSTL: exportExtrudedSTL,
    serialize: serialize,
    deserialize: deserialize,
    saveToVFS: saveToVFS,
    loadFromVFS: loadFromVFS,
    exportToVFS: exportToVFS,

    // 產生器與範例
    demoSketch: demoSketch,
    flangeSketch: flangeSketch,
    hexNutSketch: hexNutSketch,
    bracketSketch: bracketSketch,
    gasketSketch: gasketSketch,
    gearParams: gearParams,
    gearProfile: gearProfile,
    addGear: addGear,
    camProfilePoints: camProfilePoints,
    boltPattern: boltPattern,
    addBoltPattern: addBoltPattern,
    createPreset: createPreset,
    fitClearance: fitClearance,

    // 歷史
    createHistory: createHistory,
    historyPush: historyPush,
    historyUndo: historyUndo,
    historyRedo: historyRedo,
    historyState: historyState,

    // 純幾何工具（UI 與其他模組共用）
    geom: {
      clamp: function (v, lo, hi) { return sharedClamp(v, lo, hi); },
      lerp: lerp,
      fmtNum: fmtNum,
      normDeg: normDeg,
      wrapDeg: wrapDeg,
      angleDiffDeg: angleDiffDeg,
      sweepDeg: sweepDeg,
      degToRad: degToRad,
      radToDeg: radToDeg,
      vec: vec,
      vAdd: vAdd,
      vSub: vSub,
      vScale: vScale,
      vDot: vDot,
      vCross: vCross,
      vLen: vLen,
      vUnit: vUnit,
      vPerp: vPerp,
      vRotate: vRotate,
      vAngleDeg: vAngleDeg,
      dist: dist,
      midpoint: midpoint,
      lerpPoint: lerpPoint,
      polar: polar,
      pointLineDistance: pointLineDistance,
      pointLineSignedDistance: pointLineSignedDistance,
      projectPointOnLine: projectPointOnLine,
      pointSegmentDistance: pointSegmentDistance,
      segmentAngleDeg: segmentAngleDeg,
      lineLineIntersection: lineLineIntersection,
      segmentIntersection: segmentIntersection,
      lineCircleIntersections: lineCircleIntersections,
      circleCircleIntersections: circleCircleIntersections,
      tangentPointsFromPoint: tangentPointsFromPoint,
      angleOnArc: angleOnArc,
      arcPoint: arcPoint,
      polygonSignedArea: polygonSignedArea,
      polygonArea: polygonArea,
      polygonPerimeter: polygonPerimeter,
      polygonCentroid: polygonCentroid,
      polygonInertia: polygonInertia,
      pointInPolygon: pointInPolygon,
      pointsBBox: pointsBBox,
      bboxUnion: bboxUnion,
      bboxContains: bboxContains,
      bboxExpand: bboxExpand,
      convexHull: convexHull,
      simplifyPolyline: simplifyPolyline,
      sampleCatmullRom: sampleCatmullRom,
      sampleCubicBezier: sampleCubicBezier,
      ellipsePerimeter: ellipsePerimeter,
      ellipsePoint: ellipsePoint
    }
  };
})();
