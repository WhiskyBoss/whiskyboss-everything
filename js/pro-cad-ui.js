/* WhiskyBoss Everything — pro-cad-ui.js
   CAD 草圖 (site #1002, pro team): Canvas 2D parametric sketcher UI.
   Core geometry/solver lives in KOS.pro.cad (loaded before this file);
   this file is the interactive editor: tools, selection, constraints,
   layers, properties, dimensions, measurements, DXF/SVG/VFS I/O.
   Defensive adapter: tolerates several plausible core data shapes.
   If KOS.pro.cad is absent (standalone load), a compact fallback core
   is installed so the app still works; the real core always wins.
   Plain script, zero dependencies, zh-TW UI. Headless-safe. */
var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.pro = KOS.pro || {};

(function () {
  'use strict';

  /* ================================================================ */
  /* Small pure helpers                                                */
  /* ================================================================ */

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, dflt) { return isNum(v) ? v : (dflt || 0); }
  function dist(x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1;
    return Math.sqrt(dx * dx + dy * dy);
  }
  function distPt(a, b) { return dist(a.x, a.y, b.x, b.y); }
  function angleOf(x1, y1, x2, y2) { return Math.atan2(y2 - y1, x2 - x1); }
  function rad2deg(r) { return r * 180 / Math.PI; }
  function deg2rad(d) { return d * Math.PI / 180; }
  function normAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a <= -Math.PI) a += Math.PI * 2;
    return a;
  }
  function angleDiff(a, b) { return normAngle(a - b); }
  function fmt(v, digits) {
    if (!isNum(v)) return '—';
    var d = digits == null ? 2 : digits;
    var s = v.toFixed(d);
    if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return s === '-0' ? '0' : s;
  }
  function fmtLen(v) { return fmt(v, 2); }
  function fmtDeg(r) { return fmt(rad2deg(r), 1) + '°'; }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  var uidCounter = 1;
  function uid(prefix) {
    uidCounter += 1;
    return (prefix || 'id') + '_' + Date.now().toString(36) + '_' + uidCounter;
  }
  function deepClone(obj) {
    try { return JSON.parse(JSON.stringify(obj)); } catch (e) { return null; }
  }
  function pointSegDist(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1;
    var len2 = dx * dx + dy * dy;
    var t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2;
    t = clamp(t, 0, 1);
    var cx = x1 + t * dx, cy = y1 + t * dy;
    return { d: dist(px, py, cx, cy), x: cx, y: cy, t: t };
  }
  function polygonArea(pts) {
    var a = 0;
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i], q = pts[(i + 1) % pts.length];
      a += p.x * q.y - q.x * p.y;
    }
    return a / 2;
  }
  function polygonPerimeter(pts, closed) {
    var s = 0, n = pts.length;
    var lim = closed ? n : n - 1;
    for (var i = 0; i < lim; i++) s += distPt(pts[i], pts[(i + 1) % n]);
    return s;
  }
  function polygonCentroid(pts) {
    var a = polygonArea(pts);
    if (Math.abs(a) < 1e-12) {
      var sx = 0, sy = 0;
      pts.forEach(function (p) { sx += p.x; sy += p.y; });
      return { x: sx / Math.max(1, pts.length), y: sy / Math.max(1, pts.length) };
    }
    var cx = 0, cy = 0;
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i], q = pts[(i + 1) % pts.length];
      var cross = p.x * q.y - q.x * p.y;
      cx += (p.x + q.x) * cross;
      cy += (p.y + q.y) * cross;
    }
    return { x: cx / (6 * a), y: cy / (6 * a) };
  }
  function arcSweep(a1, a2) {
    var s = a2 - a1;
    while (s <= 0) s += Math.PI * 2;
    while (s > Math.PI * 2) s -= Math.PI * 2;
    return s;
  }
  function angleOnArc(a, a1, a2) {
    return arcSweep(a1, a) <= arcSweep(a1, a2) + 1e-9;
  }
  function lineIntersect(p1, p2, p3, p4) {
    var d = (p2.x - p1.x) * (p4.y - p3.y) - (p2.y - p1.y) * (p4.x - p3.x);
    if (Math.abs(d) < 1e-12) return null;
    var t = ((p3.x - p1.x) * (p4.y - p3.y) - (p3.y - p1.y) * (p4.x - p3.x)) / d;
    var u = ((p3.x - p1.x) * (p2.y - p1.y) - (p3.y - p1.y) * (p2.x - p1.x)) / d;
    if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
    return { x: p1.x + t * (p2.x - p1.x), y: p1.y + t * (p2.y - p1.y) };
  }
  function rotatePt(p, cx, cy, ang) {
    var c = Math.cos(ang), s = Math.sin(ang);
    var dx = p.x - cx, dy = p.y - cy;
    return { x: cx + dx * c - dy * s, y: cy + dx * s + dy * c };
  }
  function notify(title, body) {
    try { if (KOS.notify) KOS.notify(title, body); } catch (e) { /* ignore */ }
  }

  /* ================================================================ */
  /* Sketch shape accessors (adapter over core data shapes)            */
  /* ================================================================ */

  function cad() { return KOS.pro.cad || null; }
  function collList(coll) {
    if (!coll) return [];
    if (Array.isArray(coll)) return coll;
    if (typeof coll === 'object') {
      return Object.keys(coll).map(function (k) { return coll[k]; })
        .filter(function (v) { return v && typeof v === 'object'; });
    }
    return [];
  }
  function collKey(sk, names) {
    for (var i = 0; i < names.length; i++) {
      if (sk[names[i]] != null) return names[i];
    }
    return names[0];
  }
  function collAdd(sk, names, item) {
    var key = collKey(sk, names);
    if (sk[key] == null) sk[key] = [];
    if (Array.isArray(sk[key])) sk[key].push(item);
    else sk[key][String(item.id)] = item;
    return item;
  }
  function collRemove(sk, names, id) {
    var key = collKey(sk, names);
    var coll = sk[key];
    if (!coll) return;
    if (Array.isArray(coll)) {
      for (var i = coll.length - 1; i >= 0; i--) {
        if (String(coll[i].id) === String(id)) coll.splice(i, 1);
      }
    } else {
      delete coll[String(id)];
    }
  }
  var PT_KEYS = ['points', 'pts', 'vertices'];
  var ENT_KEYS = ['entities', 'ents', 'shapes', 'geometry'];
  function ptsOf(sk) {
    if (!sk) return [];
    return collList(sk[collKey(sk, PT_KEYS)]);
  }
  function entsOf(sk) {
    if (!sk) return [];
    return collList(sk[collKey(sk, ENT_KEYS)]);
  }
  function addPtToSketch(sk, pt) { return collAdd(sk, PT_KEYS, pt); }
  function addEntToSketch(sk, e) { return collAdd(sk, ENT_KEYS, e); }
  function removePtFromSketch(sk, id) { collRemove(sk, PT_KEYS, id); }
  function removeEntFromSketch(sk, id) { collRemove(sk, ENT_KEYS, id); }
  function consOf(sk) {
    if (!sk) return [];
    if (Array.isArray(sk.constraints)) return sk.constraints;
    if (Array.isArray(sk.cons)) return sk.cons;
    sk.constraints = [];
    return sk.constraints;
  }
  function layersOf(sk) {
    if (!sk) return [];
    if (Array.isArray(sk.layers)) return sk.layers;
    sk.layers = [];
    return sk.layers;
  }
  function ensureIds(sk) {
    ptsOf(sk).forEach(function (p, i) {
      if (p && p.id == null) p.id = 'p' + (i + 1);
    });
    entsOf(sk).forEach(function (e, i) {
      if (e && e.id == null) e.id = 'e' + (i + 1);
    });
    consOf(sk).forEach(function (c, i) {
      if (c && c.id == null) c.id = 'c' + (i + 1);
    });
    layersOf(sk).forEach(function (l, i) {
      if (l && l.id == null) l.id = 'layer' + (i + 1);
      if (l && l.visible == null) l.visible = true;
    });
    if (layersOf(sk).length === 0) {
      layersOf(sk).push({ id: 'layer1', name: '圖層 1', color: '#4da3ff', visible: true });
    }
    return sk;
  }
  function ptMap(sk) {
    var m = {};
    ptsOf(sk).forEach(function (p) { if (p) m[String(p.id)] = p; });
    return m;
  }
  function resolvePt(sk, ref) {
    if (ref == null) return null;
    if (typeof ref === 'object') {
      if (ref.id != null) {
        var byId = ptMap(sk)[String(ref.id)];
        if (byId) return byId;
      }
      if (isNum(ref.x) && isNum(ref.y)) return ref;
      return null;
    }
    var m = ptMap(sk);
    if (m[String(ref)]) return m[String(ref)];
    var idx = Number(ref);
    if (isNum(idx) && ptsOf(sk)[idx]) return ptsOf(sk)[idx];
    return null;
  }
  function entType(e) {
    if (!e) return 'unknown';
    var t = String(e.type || e.kind || '').toLowerCase();
    if (t === 'segment') return 'line';
    if (t === 'rect') return 'rectangle';
    if (t === 'poly') return 'polyline';
    if (t) return t;
    if (e.radius != null || e.r != null) return 'circle';
    if (Array.isArray(e.points) && e.points.length > 2) return 'polyline';
    return 'line';
  }
  function lineEnds(sk, e) {
    var a = resolvePt(sk, e.p1 != null ? e.p1 : (e.a != null ? e.a :
      (e.start != null ? e.start : (e.from != null ? e.from : null))));
    var b = resolvePt(sk, e.p2 != null ? e.p2 : (e.b != null ? e.b :
      (e.end != null ? e.end : (e.to != null ? e.to : null))));
    if ((!a || !b) && Array.isArray(e.points) && e.points.length >= 2) {
      a = a || resolvePt(sk, e.points[0]);
      b = b || resolvePt(sk, e.points[1]);
    }
    if (!a && isNum(e.x1) && isNum(e.y1)) a = { x: e.x1, y: e.y1 };
    if (!b && isNum(e.x2) && isNum(e.y2)) b = { x: e.x2, y: e.y2 };
    return (a && b) ? [a, b] : null;
  }
  function circleGeom(sk, e) {
    var c = resolvePt(sk, e.center != null ? e.center :
      (e.c != null ? e.c : (e.centerId != null ? e.centerId : null)));
    if (!c && isNum(e.cx) && isNum(e.cy)) c = { x: e.cx, y: e.cy };
    if (!c && isNum(e.x) && isNum(e.y)) c = { x: e.x, y: e.y };
    var r = isNum(e.radius) ? e.radius : (isNum(e.r) ? e.r :
      (isNum(e.diameter) ? e.diameter / 2 : NaN));
    if (!c || !isNum(r)) return null;
    return { c: c, r: Math.abs(r) };
  }
  function maybeDeg(v) {
    if (!isNum(v)) return NaN;
    return Math.abs(v) > Math.PI * 2 + 0.01 ? deg2rad(v) : v;
  }
  function arcGeom(sk, e) {
    var g = circleGeom(sk, e);
    if (!g) {
      var ends = lineEnds(sk, e);
      var mid = resolvePt(sk, e.p3 != null ? e.p3 : e.mid);
      if (ends && mid) {
        var cc = circumcenter(ends[0], mid, ends[1]);
        if (cc) {
          g = { c: cc, r: distPt(cc, ends[0]) };
          return {
            c: g.c, r: g.r,
            a1: angleOf(g.c.x, g.c.y, ends[0].x, ends[0].y),
            a2: angleOf(g.c.x, g.c.y, ends[1].x, ends[1].y)
          };
        }
      }
      return null;
    }
    var a1 = maybeDeg(isNum(e.startAngle) ? e.startAngle :
      (isNum(e.a1) ? e.a1 : (isNum(e.start) ? e.start : NaN)));
    var a2 = maybeDeg(isNum(e.endAngle) ? e.endAngle :
      (isNum(e.a2) ? e.a2 : (isNum(e.end) ? e.end : NaN)));
    if (!isNum(a1) || !isNum(a2)) {
      var p1 = resolvePt(sk, e.p1), p2 = resolvePt(sk, e.p2);
      if (p1 && p2) {
        a1 = angleOf(g.c.x, g.c.y, p1.x, p1.y);
        a2 = angleOf(g.c.x, g.c.y, p2.x, p2.y);
      } else {
        a1 = 0; a2 = Math.PI;
      }
    }
    return { c: g.c, r: g.r, a1: a1, a2: a2 };
  }
  function circumcenter(a, b, c) {
    var d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
    if (Math.abs(d) < 1e-12) return null;
    var ux = ((a.x * a.x + a.y * a.y) * (b.y - c.y) +
      (b.x * b.x + b.y * b.y) * (c.y - a.y) +
      (c.x * c.x + c.y * c.y) * (a.y - b.y)) / d;
    var uy = ((a.x * a.x + a.y * a.y) * (c.x - b.x) +
      (b.x * b.x + b.y * b.y) * (a.x - c.x) +
      (c.x * c.x + c.y * c.y) * (b.x - a.x)) / d;
    return { x: ux, y: uy };
  }
  function polyPts(sk, e) {
    var refs = e.points || e.pts || e.vertices || [];
    var out = [];
    refs.forEach(function (r) {
      var p = resolvePt(sk, r);
      if (p) out.push(p);
    });
    return out;
  }
  function rectCorners(sk, e) {
    var ends = lineEnds(sk, e);
    if (ends) {
      var a = ends[0], b = ends[1];
      return [
        { x: a.x, y: a.y }, { x: b.x, y: a.y },
        { x: b.x, y: b.y }, { x: a.x, y: b.y }
      ];
    }
    if (isNum(e.x) && isNum(e.y) && isNum(e.w) && isNum(e.h)) {
      return [
        { x: e.x, y: e.y }, { x: e.x + e.w, y: e.y },
        { x: e.x + e.w, y: e.y + e.h }, { x: e.x, y: e.y + e.h }
      ];
    }
    var pp = polyPts(sk, e);
    return pp.length >= 4 ? pp.slice(0, 4) : null;
  }
  function entDefiningPoints(sk, e) {
    var t = entType(e), out = [];
    if (t === 'line' || t === 'rectangle') {
      var ends = lineEnds(sk, e);
      if (ends) out = ends.slice();
    } else if (t === 'circle' || t === 'arc') {
      var g = circleGeom(sk, e);
      if (g && g.c.id != null) out.push(g.c);
      var p1 = resolvePt(sk, e.p1), p2 = resolvePt(sk, e.p2);
      if (p1) out.push(p1);
      if (p2) out.push(p2);
    } else if (t === 'polyline' || t === 'polygon') {
      out = polyPts(sk, e);
    } else if (t === 'point') {
      var p = resolvePt(sk, e.p1 != null ? e.p1 : e.point);
      if (p) out.push(p);
      else if (isNum(e.x) && isNum(e.y)) out.push(e);
    }
    return out.filter(function (p) { return p && isNum(p.x) && isNum(p.y); });
  }
  function entBBox(sk, e) {
    var t = entType(e);
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    function eat(x, y) {
      if (!isNum(x) || !isNum(y)) return;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    if (t === 'circle') {
      var g = circleGeom(sk, e);
      if (!g) return null;
      eat(g.c.x - g.r, g.c.y - g.r);
      eat(g.c.x + g.r, g.c.y + g.r);
    } else if (t === 'arc') {
      var ag = arcGeom(sk, e);
      if (!ag) return null;
      for (var i = 0; i <= 24; i++) {
        var a = ag.a1 + arcSweep(ag.a1, ag.a2) * i / 24;
        eat(ag.c.x + ag.r * Math.cos(a), ag.c.y + ag.r * Math.sin(a));
      }
      eat(ag.c.x, ag.c.y);
    } else if (t === 'rectangle') {
      var cs = rectCorners(sk, e);
      if (!cs) return null;
      cs.forEach(function (p) { eat(p.x, p.y); });
    } else {
      entDefiningPoints(sk, e).forEach(function (p) { eat(p.x, p.y); });
      if (t === 'polyline') polyPts(sk, e).forEach(function (p) { eat(p.x, p.y); });
    }
    if (!isFinite(minX)) return null;
    return { minX: minX, minY: minY, maxX: maxX, maxY: maxY };
  }
  function sketchBBox(sk) {
    var box = null;
    entsOf(sk).forEach(function (e) {
      var b = entBBox(sk, e);
      if (!b) return;
      if (!box) box = { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY };
      else {
        box.minX = Math.min(box.minX, b.minX);
        box.minY = Math.min(box.minY, b.minY);
        box.maxX = Math.max(box.maxX, b.maxX);
        box.maxY = Math.max(box.maxY, b.maxY);
      }
    });
    ptsOf(sk).forEach(function (p) {
      if (!p || !isNum(p.x)) return;
      if (!box) box = { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y };
      else {
        box.minX = Math.min(box.minX, p.x);
        box.minY = Math.min(box.minY, p.y);
        box.maxX = Math.max(box.maxX, p.x);
        box.maxY = Math.max(box.maxY, p.y);
      }
    });
    return box;
  }
  function entLengthOwn(sk, e) {
    var t = entType(e);
    if (t === 'line') {
      var ends = lineEnds(sk, e);
      return ends ? distPt(ends[0], ends[1]) : 0;
    }
    if (t === 'circle') {
      var g = circleGeom(sk, e);
      return g ? 2 * Math.PI * g.r : 0;
    }
    if (t === 'arc') {
      var ag = arcGeom(sk, e);
      return ag ? ag.r * arcSweep(ag.a1, ag.a2) : 0;
    }
    if (t === 'polyline' || t === 'polygon') {
      return polygonPerimeter(polyPts(sk, e), !!(e.closed || t === 'polygon'));
    }
    if (t === 'rectangle') {
      var cs = rectCorners(sk, e);
      return cs ? polygonPerimeter(cs, true) : 0;
    }
    return 0;
  }
  function entLength(sk, e) {
    var c = cad();
    if (c && typeof c.entityLength === 'function') {
      var tries = [[sk, e], [e, sk], [e]];
      for (var i = 0; i < tries.length; i++) {
        try {
          var v = c.entityLength.apply(null, tries[i]);
          if (isNum(v) && v >= 0) return v;
        } catch (err) { /* try next signature */ }
      }
    }
    return entLengthOwn(sk, e);
  }
  function entAreaOwn(sk, e) {
    var t = entType(e);
    if (t === 'circle') {
      var g = circleGeom(sk, e);
      return g ? Math.PI * g.r * g.r : 0;
    }
    if (t === 'rectangle') {
      var cs = rectCorners(sk, e);
      return cs ? Math.abs(polygonArea(cs)) : 0;
    }
    if ((t === 'polyline' && e.closed) || t === 'polygon') {
      return Math.abs(polygonArea(polyPts(sk, e)));
    }
    if (t === 'arc') {
      var ag = arcGeom(sk, e);
      if (!ag) return 0;
      var sweep = arcSweep(ag.a1, ag.a2);
      return 0.5 * ag.r * ag.r * (sweep - Math.sin(sweep));
    }
    return 0;
  }
  function distToEnt(sk, e, x, y) {
    var t = entType(e);
    if (t === 'line') {
      var ends = lineEnds(sk, e);
      return ends ? pointSegDist(x, y, ends[0].x, ends[0].y, ends[1].x, ends[1].y).d : Infinity;
    }
    if (t === 'circle') {
      var g = circleGeom(sk, e);
      return g ? Math.abs(dist(x, y, g.c.x, g.c.y) - g.r) : Infinity;
    }
    if (t === 'arc') {
      var ag = arcGeom(sk, e);
      if (!ag) return Infinity;
      var a = angleOf(ag.c.x, ag.c.y, x, y);
      if (angleOnArc(a, ag.a1, ag.a2)) {
        return Math.abs(dist(x, y, ag.c.x, ag.c.y) - ag.r);
      }
      var s = { x: ag.c.x + ag.r * Math.cos(ag.a1), y: ag.c.y + ag.r * Math.sin(ag.a1) };
      var en = { x: ag.c.x + ag.r * Math.cos(ag.a2), y: ag.c.y + ag.r * Math.sin(ag.a2) };
      return Math.min(dist(x, y, s.x, s.y), dist(x, y, en.x, en.y));
    }
    if (t === 'polyline' || t === 'polygon' || t === 'rectangle') {
      var pts = t === 'rectangle' ? (rectCorners(sk, e) || []) : polyPts(sk, e);
      var closed = t === 'rectangle' || t === 'polygon' || !!e.closed;
      var best = Infinity;
      var lim = closed ? pts.length : pts.length - 1;
      for (var i = 0; i < lim; i++) {
        var p = pts[i], q = pts[(i + 1) % pts.length];
        best = Math.min(best, pointSegDist(x, y, p.x, p.y, q.x, q.y).d);
      }
      return best;
    }
    if (t === 'point') {
      var dp = entDefiningPoints(sk, e);
      return dp.length ? dist(x, y, dp[0].x, dp[0].y) : Infinity;
    }
    return Infinity;
  }
  function entLabel(sk, e) {
    var t = entType(e);
    var names = {
      line: '直線', circle: '圓', arc: '圓弧', polyline: '折線',
      rectangle: '矩形', point: '點', polygon: '多邊形'
    };
    var base = (names[t] || t) + ' ' + (e.id || '');
    if (e.name) base += '「' + e.name + '」';
    return base;
  }
  function layerById(sk, id) {
    var found = null;
    layersOf(sk).forEach(function (l) {
      if (String(l.id) === String(id)) found = l;
    });
    return found;
  }
  function entLayer(sk, e) {
    var id = e.layerId != null ? e.layerId : e.layer;
    if (id != null) {
      var l = layerById(sk, id);
      if (l) return l;
      var byName = null;
      layersOf(sk).forEach(function (x) { if (x.name === id) byName = x; });
      if (byName) return byName;
    }
    return layersOf(sk)[0] || { id: 'layer1', name: '圖層 1', color: '#4da3ff', visible: true };
  }
  function entColor(sk, e) {
    if (e.color) return e.color;
    var l = entLayer(sk, e);
    return (l && l.color) || '#4da3ff';
  }
  function entVisible(sk, e) {
    if (e.visible === false || e.hidden) return false;
    var l = entLayer(sk, e);
    return !l || l.visible !== false;
  }

  /* ================================================================ */
  /* Internal constraint solver (fallback + backup)                    */
  /* Iterative projection: each constraint nudges points toward        */
  /* satisfaction; residual is the worst remaining violation.          */
  /* ================================================================ */

  var CONSTRAINT_TYPES = [
    'coincident', 'horizontal', 'vertical', 'parallel', 'perpendicular',
    'distance', 'angle', 'radius', 'diameter', 'equalLength',
    'tangent', 'pointOnLine', 'fixed'
  ];
  var CONSTRAINT_LABELS = {
    coincident: '重合', horizontal: '水平', vertical: '垂直',
    parallel: '平行', perpendicular: '垂直相交', distance: '距離',
    angle: '角度', radius: '半徑', diameter: '直徑',
    equalLength: '等長', tangent: '相切', pointOnLine: '點在線上',
    fixed: '固定'
  };
  var CONSTRAINT_GLYPHS = {
    coincident: '◎', horizontal: 'H', vertical: 'V', parallel: '∥',
    perpendicular: '⊥', distance: '↔', angle: '∠', radius: 'R',
    diameter: 'Ø', equalLength: '=', tangent: 'T',
    pointOnLine: '⊙', fixed: '⚓'
  };

  function constraintPoints(sk, c) {
    var refs = [];
    if (Array.isArray(c.refs)) {
      var pm = ptMap(sk);
      c.refs.forEach(function (r) {
        if (pm[String(r)]) refs.push(r);
      });
    }
    if (Array.isArray(c.points)) refs = refs.concat(c.points);
    if (c.p1 != null) refs.push(c.p1);
    if (c.p2 != null) refs.push(c.p2);
    if (c.point != null) refs.push(c.point);
    if (c.a != null && typeof c.a !== 'object') refs.push(c.a);
    if (c.b != null && typeof c.b !== 'object') refs.push(c.b);
    var out = [];
    refs.forEach(function (r) {
      var p = resolvePt(sk, r);
      if (p && out.indexOf(p) < 0) out.push(p);
    });
    return out;
  }
  function constraintEntities(sk, c) {
    var refs = [];
    if (Array.isArray(c.refs)) {
      var em = {};
      entsOf(sk).forEach(function (e) { em[String(e.id)] = e; });
      c.refs.forEach(function (r) {
        if (em[String(r)]) refs.push(r);
      });
    }
    if (Array.isArray(c.entities)) refs = refs.concat(c.entities);
    if (c.entity != null) refs.push(c.entity);
    if (c.e1 != null) refs.push(c.e1);
    if (c.e2 != null) refs.push(c.e2);
    if (c.line != null) refs.push(c.line);
    var byId = {};
    entsOf(sk).forEach(function (e) { byId[String(e.id)] = e; });
    var out = [];
    refs.forEach(function (r) {
      var e = (r && typeof r === 'object') ? r : byId[String(r)];
      if (e && out.indexOf(e) < 0) out.push(e);
    });
    return out;
  }
  function constraintValue(c) {
    if (isNum(c.value)) return c.value;
    if (isNum(c.distance)) return c.distance;
    if (isNum(c.angle)) return c.angle;
    if (isNum(c.radius)) return c.radius;
    if (isNum(c.diameter)) return c.diameter;
    return NaN;
  }
  function fixedPointIds(sk) {
    var set = {};
    consOf(sk).forEach(function (c) {
      if (c.type !== 'fixed') return;
      constraintPoints(sk, c).forEach(function (p) { set[String(p.id)] = true; });
      constraintEntities(sk, c).forEach(function (e) {
        entDefiningPoints(sk, e).forEach(function (p) {
          if (p.id != null) set[String(p.id)] = true;
        });
      });
    });
    return set;
  }
  function movePtToward(p, tx, ty, w, fixed) {
    if (!p || (p.id != null && fixed[String(p.id)])) return;
    p.x += (tx - p.x) * w;
    p.y += (ty - p.y) * w;
  }
  function lineOf(sk, c, idx) {
    var es = constraintEntities(sk, c);
    var lines = es.filter(function (e) { return entType(e) === 'line'; });
    if (lines[idx]) return lineEnds(sk, lines[idx]);
    var ps = constraintPoints(sk, c);
    if (idx === 0 && ps.length >= 2) return [ps[0], ps[1]];
    if (idx === 1 && ps.length >= 4) return [ps[2], ps[3]];
    return null;
  }
  function projectConstraint(sk, c, fixed) {
    var type = c.type;
    var ps = constraintPoints(sk, c);
    var es = constraintEntities(sk, c);
    var v = constraintValue(c);
    var i, ends, g;
    if (type === 'coincident' && ps.length >= 2) {
      var mx = (ps[0].x + ps[1].x) / 2, my = (ps[0].y + ps[1].y) / 2;
      movePtToward(ps[0], mx, my, 0.5, fixed);
      movePtToward(ps[1], mx, my, 0.5, fixed);
    } else if (type === 'fixed') {
      ps.forEach(function (p) {
        if (isNum(c.x) && isNum(c.y)) { p.x = c.x; p.y = c.y; }
      });
    } else if (type === 'horizontal' || type === 'vertical') {
      ends = lineOf(sk, c, 0) || (ps.length >= 2 ? [ps[0], ps[1]] : null);
      if (ends) {
        if (type === 'horizontal') {
          var hy = (ends[0].y + ends[1].y) / 2;
          movePtToward(ends[0], ends[0].x, hy, 0.5, fixed);
          movePtToward(ends[1], ends[1].x, hy, 0.5, fixed);
        } else {
          var vx = (ends[0].x + ends[1].x) / 2;
          movePtToward(ends[0], vx, ends[0].y, 0.5, fixed);
          movePtToward(ends[1], vx, ends[1].y, 0.5, fixed);
        }
      }
    } else if (type === 'distance') {
      var a = null, b = null;
      if (ps.length >= 2) { a = ps[0]; b = ps[1]; }
      else {
        ends = lineOf(sk, c, 0);
        if (ends) { a = ends[0]; b = ends[1]; }
      }
      if (a && b && isNum(v)) {
        var d = distPt(a, b) || 1e-9;
        var diff = (d - v) / d / 2;
        var dx = (b.x - a.x) * diff, dy = (b.y - a.y) * diff;
        movePtToward(a, a.x + dx, a.y + dy, 1, fixed);
        movePtToward(b, b.x - dx, b.y - dy, 1, fixed);
      }
    } else if (type === 'radius' || type === 'diameter') {
      es.forEach(function (e) {
        if (!isNum(v)) return;
        var target = type === 'radius' ? v : v / 2;
        if (isNum(e.radius)) e.radius += (target - e.radius) * 0.7;
        else if (isNum(e.r)) e.r += (target - e.r) * 0.7;
        else e.radius = target;
      });
    } else if (type === 'parallel' || type === 'perpendicular' || type === 'angle') {
      var l1 = lineOf(sk, c, 0), l2 = lineOf(sk, c, 1);
      if (l1 && l2) {
        var a1 = angleOf(l1[0].x, l1[0].y, l1[1].x, l1[1].y);
        var a2 = angleOf(l2[0].x, l2[0].y, l2[1].x, l2[1].y);
        var want = type === 'parallel' ? 0 :
          (type === 'perpendicular' ? Math.PI / 2 :
            (isNum(v) ? (Math.abs(v) > Math.PI * 2 ? deg2rad(v) : v) : 0));
        var err = angleDiff(a2 - a1, want);
        if (type === 'parallel') {
          err = angleDiff(a2 - a1, 0);
          if (Math.abs(err) > Math.PI / 2) err = angleDiff(a2 - a1, Math.PI);
        }
        rotateLineEnds(l1, err / 4, fixed);
        rotateLineEnds(l2, -err / 4, fixed);
      } else if (type === 'angle' && l1 && isNum(v)) {
        var cur = angleOf(l1[0].x, l1[0].y, l1[1].x, l1[1].y);
        var targetA = Math.abs(v) > Math.PI * 2 ? deg2rad(v) : v;
        rotateLineEnds(l1, angleDiff(targetA, cur) / 2, fixed);
      }
    } else if (type === 'equalLength') {
      var e1 = lineOf(sk, c, 0), e2 = lineOf(sk, c, 1);
      if (e1 && e2) {
        var len1 = distPt(e1[0], e1[1]), len2 = distPt(e2[0], e2[1]);
        var avg = (len1 + len2) / 2;
        scaleLineEnds(e1, avg, fixed);
        scaleLineEnds(e2, avg, fixed);
      } else if (es.length >= 2) {
        var r1 = circleGeom(sk, es[0]), r2 = circleGeom(sk, es[1]);
        if (r1 && r2) {
          var ravg = (r1.r + r2.r) / 2;
          [es[0], es[1]].forEach(function (e) {
            if (isNum(e.radius)) e.radius += (ravg - e.radius) * 0.5;
            else if (isNum(e.r)) e.r += (ravg - e.r) * 0.5;
          });
        }
      }
    } else if (type === 'pointOnLine') {
      var pt = ps[0];
      ends = null;
      es.forEach(function (e) { if (entType(e) === 'line') ends = lineEnds(sk, e); });
      if (!ends && ps.length >= 3) ends = [ps[1], ps[2]];
      if (pt && ends) {
        var proj = pointSegDist(pt.x, pt.y, ends[0].x, ends[0].y, ends[1].x, ends[1].y);
        movePtToward(pt, proj.x, proj.y, 0.7, fixed);
      }
    } else if (type === 'tangent') {
      projectTangent(sk, es, fixed);
    }
    return;
    function rotateLineEnds(ends2, ang, fixed2) {
      var cx = (ends2[0].x + ends2[1].x) / 2;
      var cy = (ends2[0].y + ends2[1].y) / 2;
      [0, 1].forEach(function (k) {
        var rp = rotatePt(ends2[k], cx, cy, ang);
        movePtToward(ends2[k], rp.x, rp.y, 1, fixed2);
      });
    }
    function scaleLineEnds(ends2, targetLen, fixed2) {
      var len = distPt(ends2[0], ends2[1]) || 1e-9;
      var cx = (ends2[0].x + ends2[1].x) / 2;
      var cy = (ends2[0].y + ends2[1].y) / 2;
      var f = 1 + (targetLen / len - 1) * 0.5;
      [0, 1].forEach(function (k) {
        movePtToward(ends2[k],
          cx + (ends2[k].x - cx) * f, cy + (ends2[k].y - cy) * f, 1, fixed2);
      });
    }
  }
  function projectTangent(sk, es, fixed) {
    if (es.length < 2) return;
    var a = es[0], b = es[1];
    var ga = circleGeom(sk, a), gb = circleGeom(sk, b);
    var la = entType(a) === 'line' ? lineEnds(sk, a) : null;
    var lb = entType(b) === 'line' ? lineEnds(sk, b) : null;
    if (ga && gb) {
      var d = distPt(ga.c, gb.c) || 1e-9;
      var want = ga.r + gb.r;
      var diff = (d - want) / d / 2;
      var dx = (gb.c.x - ga.c.x) * diff, dy = (gb.c.y - ga.c.y) * diff;
      if (ga.c.id != null) movePtToward(ga.c, ga.c.x + dx, ga.c.y + dy, 1, fixed);
      if (gb.c.id != null) movePtToward(gb.c, gb.c.x - dx, gb.c.y - dy, 1, fixed);
      return;
    }
    var g = ga || gb;
    var line = la || lb;
    if (g && line) {
      var proj = pointSegDist(g.c.x, g.c.y, line[0].x, line[0].y, line[1].x, line[1].y);
      var dd = dist(g.c.x, g.c.y, proj.x, proj.y) || 1e-9;
      var ux = (g.c.x - proj.x) / dd, uy = (g.c.y - proj.y) / dd;
      var tx = proj.x + ux * g.r, ty = proj.y + uy * g.r;
      if (g.c.id != null) movePtToward(g.c, tx, ty, 0.5, fixed);
    }
  }
  function constraintResidual(sk, c) {
    var ps = constraintPoints(sk, c);
    var es = constraintEntities(sk, c);
    var v = constraintValue(c);
    var ends, g;
    switch (c.type) {
      case 'coincident':
        return ps.length >= 2 ? distPt(ps[0], ps[1]) : 0;
      case 'fixed':
        if (ps.length && isNum(c.x) && isNum(c.y)) return dist(ps[0].x, ps[0].y, c.x, c.y);
        return 0;
      case 'horizontal':
        ends = lineOf(sk, c, 0);
        return ends ? Math.abs(ends[0].y - ends[1].y) : 0;
      case 'vertical':
        ends = lineOf(sk, c, 0);
        return ends ? Math.abs(ends[0].x - ends[1].x) : 0;
      case 'distance': {
        var a = ps[0], b = ps[1];
        if ((!a || !b)) { ends = lineOf(sk, c, 0); if (ends) { a = ends[0]; b = ends[1]; } }
        return (a && b && isNum(v)) ? Math.abs(distPt(a, b) - v) : 0;
      }
      case 'radius':
      case 'diameter': {
        var worst = 0;
        es.forEach(function (e) {
          g = circleGeom(sk, e);
          if (g && isNum(v)) {
            var target = c.type === 'radius' ? v : v / 2;
            worst = Math.max(worst, Math.abs(g.r - target));
          }
        });
        return worst;
      }
      case 'parallel': {
        var l1 = lineOf(sk, c, 0), l2 = lineOf(sk, c, 1);
        if (!l1 || !l2) return 0;
        var d1 = angleDiff(angleOf(l2[0].x, l2[0].y, l2[1].x, l2[1].y) -
          angleOf(l1[0].x, l1[0].y, l1[1].x, l1[1].y), 0);
        return Math.min(Math.abs(d1), Math.abs(Math.abs(d1) - Math.PI)) * 10;
      }
      case 'perpendicular': {
        var p1 = lineOf(sk, c, 0), p2 = lineOf(sk, c, 1);
        if (!p1 || !p2) return 0;
        var dd = Math.abs(angleDiff(
          angleOf(p2[0].x, p2[0].y, p2[1].x, p2[1].y) -
          angleOf(p1[0].x, p1[0].y, p1[1].x, p1[1].y), 0));
        return Math.abs(dd - Math.PI / 2) * 10;
      }
      case 'angle': {
        var target = isNum(v) ? (Math.abs(v) > Math.PI * 2 ? deg2rad(v) : v) : 0;
        var q1 = lineOf(sk, c, 0), q2 = lineOf(sk, c, 1);
        if (q1 && q2) {
          var rel = angleOf(q2[0].x, q2[0].y, q2[1].x, q2[1].y) -
            angleOf(q1[0].x, q1[0].y, q1[1].x, q1[1].y);
          return Math.abs(angleDiff(rel, target)) * 10;
        }
        if (q1) {
          return Math.abs(angleDiff(
            angleOf(q1[0].x, q1[0].y, q1[1].x, q1[1].y), target)) * 10;
        }
        return 0;
      }
      case 'equalLength': {
        if (es.length >= 2) {
          return Math.abs(entLengthOwn(sk, es[0]) - entLengthOwn(sk, es[1]));
        }
        var s1 = lineOf(sk, c, 0), s2 = lineOf(sk, c, 1);
        return (s1 && s2) ? Math.abs(distPt(s1[0], s1[1]) - distPt(s2[0], s2[1])) : 0;
      }
      case 'pointOnLine': {
        var pt = ps[0];
        ends = null;
        es.forEach(function (e) { if (entType(e) === 'line') ends = lineEnds(sk, e); });
        if (!ends && ps.length >= 3) ends = [ps[1], ps[2]];
        if (pt && ends) {
          return pointSegDist(pt.x, pt.y, ends[0].x, ends[0].y, ends[1].x, ends[1].y).d;
        }
        return 0;
      }
      case 'tangent': {
        if (es.length < 2) return 0;
        var ga = circleGeom(sk, es[0]), gb = circleGeom(sk, es[1]);
        if (ga && gb) return Math.abs(distPt(ga.c, gb.c) - (ga.r + gb.r));
        var gg = ga || gb;
        var line = null;
        es.forEach(function (e) { if (entType(e) === 'line') line = lineEnds(sk, e); });
        if (gg && line) {
          return Math.abs(pointSegDist(gg.c.x, gg.c.y,
            line[0].x, line[0].y, line[1].x, line[1].y).d - gg.r);
        }
        return 0;
      }
      default:
        return 0;
    }
  }
  var CONSTRAINT_DOF_COST = {
    coincident: 2, horizontal: 1, vertical: 1, parallel: 1,
    perpendicular: 1, distance: 1, angle: 1, radius: 1, diameter: 1,
    equalLength: 1, tangent: 1, pointOnLine: 1, fixed: 2
  };
  function solveInternal(sk, iterations) {
    ensureIds(sk);
    var fixed = fixedPointIds(sk);
    var cons = consOf(sk);
    var iters = iterations || 160;
    for (var it = 0; it < iters; it++) {
      var worst = 0;
      cons.forEach(function (c) {
        worst = Math.max(worst, constraintResidual(sk, c));
      });
      if (worst < 1e-7) break;
      cons.forEach(function (c) {
        try { projectConstraint(sk, c, fixed); } catch (e) { /* skip bad constraint */ }
      });
    }
    var residual = 0;
    var conflicts = [];
    cons.forEach(function (c) {
      var r = constraintResidual(sk, c);
      residual = Math.max(residual, r);
      if (r > 0.01) conflicts.push(c.id);
    });
    var dof = ptsOf(sk).length * 2;
    entsOf(sk).forEach(function (e) {
      var t = entType(e);
      if (t === 'circle' || t === 'arc') dof += 1;
    });
    cons.forEach(function (c) { dof -= (CONSTRAINT_DOF_COST[c.type] || 1); });
    return {
      ok: conflicts.length === 0,
      residual: residual,
      dofEstimate: dof,
      conflicts: conflicts
    };
  }
  function solveSketch(sk) {
    var c = cad();
    if (c && typeof c.solve === 'function') {
      try {
        var r = c.solve(sk);
        if (r && typeof r === 'object') {
          var conflicts = (r.conflicts || []).map(function (x) {
            return (x && typeof x === 'object') ? (x.id != null ? x.id : x) : x;
          });
          return {
            ok: r.ok != null ? !!r.ok : conflicts.length === 0,
            residual: isNum(r.residual) ? r.residual :
              (isNum(r.error) ? r.error : 0),
            dofEstimate: isNum(r.dofEstimate) ? r.dofEstimate :
              (isNum(r.dof) ? r.dof : null),
            conflicts: conflicts
          };
        }
      } catch (e) { /* fall through to internal solver */ }
    }
    return solveInternal(sk);
  }

  /* ================================================================ */
  /* Closed profiles, gear, DXF/SVG (internal implementations)         */
  /* ================================================================ */

  function closedProfilesInternal(sk) {
    var profiles = [];
    entsOf(sk).forEach(function (e) {
      var t = entType(e);
      if (t === 'circle') {
        var g = circleGeom(sk, e);
        if (g) profiles.push({
          kind: 'circle', entityId: e.id,
          area: Math.PI * g.r * g.r, perimeter: 2 * Math.PI * g.r,
          centroid: { x: g.c.x, y: g.c.y }
        });
      } else if (t === 'rectangle') {
        var cs = rectCorners(sk, e);
        if (cs) profiles.push({
          kind: 'rectangle', entityId: e.id,
          area: Math.abs(polygonArea(cs)),
          perimeter: polygonPerimeter(cs, true),
          centroid: polygonCentroid(cs), points: cs
        });
      } else if ((t === 'polyline' && e.closed) || t === 'polygon') {
        var pp = polyPts(sk, e);
        if (pp.length >= 3) profiles.push({
          kind: 'polyline', entityId: e.id,
          area: Math.abs(polygonArea(pp)),
          perimeter: polygonPerimeter(pp, true),
          centroid: polygonCentroid(pp), points: pp
        });
      }
    });
    /* Line cycles: build endpoint graph, walk unused edges. */
    var nodes = {};
    var edges = [];
    entsOf(sk).forEach(function (e) {
      if (entType(e) !== 'line') return;
      var ends = lineEnds(sk, e);
      if (!ends) return;
      var ka = keyOf(ends[0]), kb = keyOf(ends[1]);
      nodes[ka] = ends[0];
      nodes[kb] = ends[1];
      edges.push({ a: ka, b: kb, id: e.id, used: false });
    });
    function keyOf(p) {
      return p.id != null ? 'id:' + p.id :
        'xy:' + Math.round(p.x * 1000) + ',' + Math.round(p.y * 1000);
    }
    var adj = {};
    edges.forEach(function (ed, i) {
      (adj[ed.a] = adj[ed.a] || []).push(i);
      (adj[ed.b] = adj[ed.b] || []).push(i);
    });
    edges.forEach(function (startEdge) {
      if (startEdge.used) return;
      var path = [startEdge.a, startEdge.b];
      startEdge.used = true;
      var cur = startEdge.b;
      var guard = 0;
      while (cur !== path[0] && guard++ < 500) {
        var next = null;
        (adj[cur] || []).forEach(function (ei) {
          if (!next && !edges[ei].used) next = edges[ei];
        });
        if (!next) break;
        next.used = true;
        cur = next.a === cur ? next.b : next.a;
        if (cur !== path[0]) path.push(cur);
      }
      if (cur === path[0] && path.length >= 3) {
        var pts = path.map(function (k) { return nodes[k]; });
        var area = Math.abs(polygonArea(pts));
        if (area > 1e-9) profiles.push({
          kind: 'lines', area: area,
          perimeter: polygonPerimeter(pts, true),
          centroid: polygonCentroid(pts), points: pts
        });
      }
    });
    return profiles;
  }
  function closedProfiles(sk) {
    var c = cad();
    if (c && typeof c.closedProfiles === 'function') {
      try {
        var r = c.closedProfiles(sk);
        if (Array.isArray(r) && r.length) {
          return r.map(function (p) {
            return {
              kind: p.kind || p.type || 'profile',
              entityId: p.entityId || p.id,
              area: isNum(p.area) ? p.area : 0,
              perimeter: isNum(p.perimeter) ? p.perimeter :
                (isNum(p.length) ? p.length : 0),
              centroid: p.centroid || null,
              points: p.points || null
            };
          });
        }
        if (Array.isArray(r) && r.length === 0) {
          var own = closedProfilesInternal(sk);
          return own.length ? own : r;
        }
      } catch (e) { /* internal fallback */ }
    }
    return closedProfilesInternal(sk);
  }
  function gearPoints(teeth, moduleSize, cx, cy) {
    teeth = clamp(Math.round(teeth || 12), 4, 200);
    var m = Math.max(0.1, moduleSize || 4);
    var pitchR = m * teeth / 2;
    var outerR = pitchR + m;
    var rootR = Math.max(1, pitchR - 1.25 * m);
    var pts = [];
    var step = Math.PI * 2 / teeth;
    for (var i = 0; i < teeth; i++) {
      var a = i * step;
      var seq = [
        [rootR, a], [rootR, a + step * 0.28],
        [outerR, a + step * 0.40], [outerR, a + step * 0.60],
        [rootR, a + step * 0.72]
      ];
      seq.forEach(function (s) {
        pts.push({
          x: (cx || 0) + s[0] * Math.cos(s[1]),
          y: (cy || 0) + s[0] * Math.sin(s[1])
        });
      });
    }
    return { points: pts, pitchR: pitchR, outerR: outerR, rootR: rootR };
  }
  function dxfPair(code, value) { return code + '\n' + value + '\n'; }
  function exportDXFInternal(sk) {
    var out = '';
    out += dxfPair(0, 'SECTION') + dxfPair(2, 'HEADER');
    out += dxfPair(9, '$ACADVER') + dxfPair(1, 'AC1015');
    out += dxfPair(0, 'ENDSEC');
    out += dxfPair(0, 'SECTION') + dxfPair(2, 'ENTITIES');
    entsOf(sk).forEach(function (e) {
      if (!entVisible(sk, e)) return;
      var t = entType(e);
      var layerName = (entLayer(sk, e).name || '0').replace(/\s+/g, '_');
      if (t === 'line') {
        var ends = lineEnds(sk, e);
        if (!ends) return;
        out += dxfPair(0, 'LINE') + dxfPair(8, layerName);
        out += dxfPair(10, fmt(ends[0].x, 6)) + dxfPair(20, fmt(ends[0].y, 6)) + dxfPair(30, 0);
        out += dxfPair(11, fmt(ends[1].x, 6)) + dxfPair(21, fmt(ends[1].y, 6)) + dxfPair(31, 0);
      } else if (t === 'circle') {
        var g = circleGeom(sk, e);
        if (!g) return;
        out += dxfPair(0, 'CIRCLE') + dxfPair(8, layerName);
        out += dxfPair(10, fmt(g.c.x, 6)) + dxfPair(20, fmt(g.c.y, 6)) + dxfPair(30, 0);
        out += dxfPair(40, fmt(g.r, 6));
      } else if (t === 'arc') {
        var ag = arcGeom(sk, e);
        if (!ag) return;
        out += dxfPair(0, 'ARC') + dxfPair(8, layerName);
        out += dxfPair(10, fmt(ag.c.x, 6)) + dxfPair(20, fmt(ag.c.y, 6)) + dxfPair(30, 0);
        out += dxfPair(40, fmt(ag.r, 6));
        out += dxfPair(50, fmt(rad2deg(ag.a1), 4));
        out += dxfPair(51, fmt(rad2deg(ag.a2), 4));
      } else if (t === 'polyline' || t === 'polygon' || t === 'rectangle') {
        var pts = t === 'rectangle' ? (rectCorners(sk, e) || []) : polyPts(sk, e);
        if (pts.length < 2) return;
        out += dxfPair(0, 'LWPOLYLINE') + dxfPair(8, layerName);
        out += dxfPair(90, pts.length);
        out += dxfPair(70, (e.closed || t !== 'polyline') ? 1 : 0);
        pts.forEach(function (p) {
          out += dxfPair(10, fmt(p.x, 6)) + dxfPair(20, fmt(p.y, 6));
        });
      } else if (t === 'point') {
        var dp = entDefiningPoints(sk, e);
        if (!dp.length) return;
        out += dxfPair(0, 'POINT') + dxfPair(8, layerName);
        out += dxfPair(10, fmt(dp[0].x, 6)) + dxfPair(20, fmt(dp[0].y, 6)) + dxfPair(30, 0);
      }
    });
    out += dxfPair(0, 'ENDSEC') + dxfPair(0, 'EOF');
    return out;
  }
  function exportSVGInternal(sk) {
    var box = sketchBBox(sk) || { minX: -50, minY: -50, maxX: 50, maxY: 50 };
    var pad = 10;
    var w = Math.max(1, box.maxX - box.minX + pad * 2);
    var hgt = Math.max(1, box.maxY - box.minY + pad * 2);
    function sx(x) { return fmt(x - box.minX + pad, 3); }
    function sy(y) { return fmt(box.maxY - y + pad, 3); }
    var out = '<?xml version="1.0" encoding="UTF-8"?>\n';
    out += '<svg xmlns="http://www.w3.org/2000/svg" width="' + fmt(w, 1) +
      '" height="' + fmt(hgt, 1) + '" viewBox="0 0 ' + fmt(w, 1) + ' ' + fmt(hgt, 1) + '">\n';
    out += '<title>WhiskyBoss CAD 草圖（教學示意）</title>\n';
    out += '<rect width="100%" height="100%" fill="#ffffff"/>\n';
    entsOf(sk).forEach(function (e) {
      if (!entVisible(sk, e)) return;
      var t = entType(e);
      var col = entColor(sk, e);
      var dash = e.construction ? ' stroke-dasharray="4 3"' : '';
      var common = ' fill="none" stroke="' + esc(col) + '" stroke-width="1"' + dash;
      if (t === 'line') {
        var ends = lineEnds(sk, e);
        if (ends) out += '<line x1="' + sx(ends[0].x) + '" y1="' + sy(ends[0].y) +
          '" x2="' + sx(ends[1].x) + '" y2="' + sy(ends[1].y) + '"' + common + '/>\n';
      } else if (t === 'circle') {
        var g = circleGeom(sk, e);
        if (g) out += '<circle cx="' + sx(g.c.x) + '" cy="' + sy(g.c.y) +
          '" r="' + fmt(g.r, 3) + '"' + common + '/>\n';
      } else if (t === 'arc') {
        var ag = arcGeom(sk, e);
        if (ag) {
          var p1 = { x: ag.c.x + ag.r * Math.cos(ag.a1), y: ag.c.y + ag.r * Math.sin(ag.a1) };
          var p2 = { x: ag.c.x + ag.r * Math.cos(ag.a2), y: ag.c.y + ag.r * Math.sin(ag.a2) };
          var large = arcSweep(ag.a1, ag.a2) > Math.PI ? 1 : 0;
          out += '<path d="M ' + sx(p1.x) + ' ' + sy(p1.y) + ' A ' + fmt(ag.r, 3) +
            ' ' + fmt(ag.r, 3) + ' 0 ' + large + ' 0 ' + sx(p2.x) + ' ' + sy(p2.y) +
            '"' + common + '/>\n';
        }
      } else if (t === 'polyline' || t === 'polygon' || t === 'rectangle') {
        var pts = t === 'rectangle' ? (rectCorners(sk, e) || []) : polyPts(sk, e);
        if (pts.length >= 2) {
          var attr = pts.map(function (p) { return sx(p.x) + ',' + sy(p.y); }).join(' ');
          var tag = (e.closed || t !== 'polyline') ? 'polygon' : 'polyline';
          out += '<' + tag + ' points="' + attr + '"' + common + '/>\n';
        }
      }
    });
    out += '</svg>\n';
    return out;
  }
  function importDXFInternal(text) {
    var lines = String(text || '').split(/\r\n|\r|\n/);
    var pairs = [];
    for (var i = 0; i + 1 < lines.length; i += 2) {
      pairs.push({ code: parseInt(lines[i].trim(), 10), value: lines[i + 1].trim() });
    }
    var sk = createSketchInternal();
    var layerMap = {};
    function layerFor(name) {
      name = name || '0';
      if (layerMap[name]) return layerMap[name];
      var l = { id: uid('layer'), name: name === '0' ? '圖層 1' : name,
        color: '#4da3ff', visible: true };
      layersOf(sk).push(l);
      layerMap[name] = l;
      return l;
    }
    var cur = null;
    function flush() {
      if (!cur) return;
      var layer = layerFor(cur.layer);
      if (cur.type === 'LINE' && isNum(cur.x1) && isNum(cur.x2)) {
        var a = addPointInternal(sk, cur.x1, cur.y1 || 0);
        var b = addPointInternal(sk, cur.x2, cur.y2 || 0);
        addEntToSketch(sk, { id: uid('e'), type: 'line', p1: a.id, p2: b.id, layerId: layer.id });
      } else if (cur.type === 'CIRCLE' && isNum(cur.r)) {
        var c = addPointInternal(sk, cur.x1 || 0, cur.y1 || 0);
        addEntToSketch(sk, { id: uid('e'), type: 'circle', center: c.id,
          radius: cur.r, layerId: layer.id });
      } else if (cur.type === 'ARC' && isNum(cur.r)) {
        var ac = addPointInternal(sk, cur.x1 || 0, cur.y1 || 0);
        addEntToSketch(sk, { id: uid('e'), type: 'arc', center: ac.id, radius: cur.r,
          startAngle: deg2rad(cur.a1 || 0), endAngle: deg2rad(cur.a2 || 90),
          layerId: layer.id });
      } else if ((cur.type === 'LWPOLYLINE' || cur.type === 'POLYLINE') &&
          cur.verts && cur.verts.length >= 2) {
        var ids = cur.verts.map(function (v) {
          return addPointInternal(sk, v.x, v.y).id;
        });
        addEntToSketch(sk, { id: uid('e'), type: 'polyline', points: ids,
          closed: !!cur.closed, layerId: layer.id });
      } else if (cur.type === 'POINT') {
        var pp = addPointInternal(sk, cur.x1 || 0, cur.y1 || 0);
        addEntToSketch(sk, { id: uid('e'), type: 'point', p1: pp.id, layerId: layer.id });
      }
      cur = null;
    }
    pairs.forEach(function (pr) {
      if (pr.code === 0) {
        flush();
        if (['LINE', 'CIRCLE', 'ARC', 'LWPOLYLINE', 'POLYLINE', 'POINT']
            .indexOf(pr.value) >= 0) {
          cur = { type: pr.value, verts: [], pendingX: null };
        }
        return;
      }
      if (!cur) return;
      var v = parseFloat(pr.value);
      if (pr.code === 8) cur.layer = pr.value;
      else if (pr.code === 10) {
        if (cur.type === 'LWPOLYLINE' || cur.type === 'POLYLINE') cur.pendingX = v;
        else cur.x1 = v;
      } else if (pr.code === 20) {
        if (cur.type === 'LWPOLYLINE' || cur.type === 'POLYLINE') {
          if (cur.pendingX != null) cur.verts.push({ x: cur.pendingX, y: v });
          cur.pendingX = null;
        } else cur.y1 = v;
      } else if (pr.code === 11) cur.x2 = v;
      else if (pr.code === 21) cur.y2 = v;
      else if (pr.code === 40) cur.r = v;
      else if (pr.code === 50) cur.a1 = v;
      else if (pr.code === 51) cur.a2 = v;
      else if (pr.code === 70) cur.closed = (parseInt(pr.value, 10) & 1) === 1;
    });
    flush();
    if (layersOf(sk).length === 0) ensureIds(sk);
    return ensureIds(sk);
  }
  function createSketchInternal() {
    return {
      points: [], entities: [], constraints: [],
      layers: [{ id: 'layer1', name: '圖層 1', color: '#4da3ff', visible: true }]
    };
  }
  function addPointInternal(sk, x, y) {
    var p = { id: uid('p'), x: x, y: y };
    addPtToSketch(sk, p);
    return p;
  }
  function demoSketchInternal() {
    var sk = createSketchInternal();
    layersOf(sk).push({ id: 'layer2', name: '孔位', color: '#ffb84d', visible: true });
    layersOf(sk).push({ id: 'layer3', name: '輔助線', color: '#8a93a6', visible: true });
    function P(x, y) { return addPointInternal(sk, x, y); }
    function L(a, b, layer) {
      var e = { id: uid('e'), type: 'line', p1: a.id, p2: b.id, layerId: layer || 'layer1' };
      addEntToSketch(sk, e);
      return e;
    }
    var a = P(-60, -35), b = P(60, -35), c = P(60, 35), d = P(-60, 35);
    var l1 = L(a, b), l2 = L(b, c), l3 = L(c, d), l4 = L(d, a);
    [[-45, -20], [45, -20], [45, 20], [-45, 20]].forEach(function (xy) {
      var ctr = P(xy[0], xy[1]);
      addEntToSketch(sk, { id: uid('e'), type: 'circle', center: ctr.id,
        radius: 6, layerId: 'layer2' });
    });
    var slotC = P(0, 0);
    addEntToSketch(sk, { id: uid('e'), type: 'circle', center: slotC.id,
      radius: 14, layerId: 'layer2' });
    var arcC = P(0, 35);
    addEntToSketch(sk, { id: uid('e'), type: 'arc', center: arcC.id, radius: 20,
      startAngle: 0, endAngle: Math.PI, layerId: 'layer1' });
    var h1 = P(-70, 0), h2 = P(70, 0);
    var centerLine = L(h1, h2, 'layer3');
    centerLine.construction = true;
    function C(type, points, entities, value) {
      var con = { id: uid('c'), type: type, points: points || [],
        entities: entities || [] };
      if (value != null) con.value = value;
      consOf(sk).push(con);
      return con;
    }
    C('horizontal', [], [l1.id]);
    C('horizontal', [], [l3.id]);
    C('vertical', [], [l2.id]);
    C('vertical', [], [l4.id]);
    C('distance', [a.id, b.id], [], 120);
    C('distance', [b.id, c.id], [], 70);
    C('fixed', [slotC.id], []);
    var fixed = consOf(sk)[consOf(sk).length - 1];
    fixed.x = 0; fixed.y = 0;
    return ensureIds(sk);
  }
  function installFallbackCore() {
    if (KOS.pro.cad) return false;
    KOS.pro.cad = {
      _fallback: true,
      createSketch: createSketchInternal,
      addPoint: function (sk, x, y) { return addPointInternal(sk, x, y); },
      addLine: function (sk, p1, p2) {
        var e = { id: uid('e'), type: 'line', p1: p1, p2: p2 };
        addEntToSketch(sk, e);
        return e;
      },
      addCircle: function (sk, center, radius) {
        var e = { id: uid('e'), type: 'circle', center: center, radius: radius };
        addEntToSketch(sk, e);
        return e;
      },
      addArc: function (sk, center, radius, a1, a2) {
        var e = { id: uid('e'), type: 'arc', center: center, radius: radius,
          startAngle: a1, endAngle: a2 };
        addEntToSketch(sk, e);
        return e;
      },
      addPolyline: function (sk, points, closed) {
        var e = { id: uid('e'), type: 'polyline', points: points, closed: !!closed };
        addEntToSketch(sk, e);
        return e;
      },
      addRectangle: function (sk, p1, p2) {
        var e = { id: uid('e'), type: 'rectangle', p1: p1, p2: p2 };
        addEntToSketch(sk, e);
        return e;
      },
      removeEntity: function (sk, id) {
        removeEntFromSketch(sk, id);
      },
      movePoint: function (sk, id, x, y) {
        var p = resolvePt(sk, id);
        if (p) { p.x = x; p.y = y; }
        return p;
      },
      addConstraint: function (sk, con) {
        if (!con.id) con.id = uid('c');
        consOf(sk).push(con);
        return con;
      },
      solve: function (sk) { return solveInternal(sk); },
      dimensions: {
        measure: function (sk, dim) {
          if (!dim) return 0;
          if (dim.p1 != null && dim.p2 != null) {
            var a = resolvePt(sk, dim.p1), b = resolvePt(sk, dim.p2);
            return (a && b) ? distPt(a, b) : 0;
          }
          return 0;
        },
        format: function (v) { return fmtLen(v); }
      },
      addLayer: function (sk, name, color) {
        var l = { id: uid('layer'), name: name || '新圖層',
          color: color || '#4da3ff', visible: true };
        layersOf(sk).push(l);
        return l;
      },
      exportDXF: exportDXFInternal,
      exportSVG: exportSVGInternal,
      importDXF: importDXFInternal,
      serialize: function (sk) { return JSON.stringify(sk); },
      deserialize: function (data) {
        return ensureIds(typeof data === 'string' ? JSON.parse(data) : deepClone(data));
      },
      demoSketch: demoSketchInternal,
      gearProfile: function (teeth, moduleSize) {
        return gearPoints(teeth, moduleSize, 0, 0).points;
      },
      snapPoint: function (sk, x, y, tol) {
        var best = null, bestD = tol || 5;
        ptsOf(sk).forEach(function (p) {
          var d = dist(x, y, p.x, p.y);
          if (d < bestD) { bestD = d; best = { x: p.x, y: p.y, pointId: p.id, kind: 'endpoint' }; }
        });
        return best || { x: x, y: y, kind: 'free' };
      },
      entityLength: function (sk, e) { return entLengthOwn(sk, e); },
      closedProfiles: closedProfilesInternal
    };
    return true;
  }
  installFallbackCore();

  /* ================================================================ */
  /* Creation adapter: try core signatures, validate, else manual      */
  /* ================================================================ */

  function isSketchLike(o) {
    return !!o && typeof o === 'object' &&
      (o.entities != null || o.points != null ||
       o.ents != null || o.shapes != null);
  }
  function newSketch() {
    var c = cad();
    if (c && typeof c.createSketch === 'function') {
      try {
        var sk = c.createSketch();
        if (isSketchLike(sk)) return ensureIds(sk);
      } catch (e) { /* fallback below */ }
    }
    return ensureIds(createSketchInternal());
  }
  function addPointA(sk, x, y) {
    var c = cad();
    var before = ptsOf(sk).length;
    if (c && typeof c.addPoint === 'function') {
      var variants = [[sk, x, y], [sk, { x: x, y: y }]];
      for (var i = 0; i < variants.length; i++) {
        try {
          var r = c.addPoint.apply(null, variants[i]);
          var pts = ptsOf(sk);
          if (pts.length > before) {
            var p = pts[pts.length - 1];
            if (isNum(p.x) && isNum(p.y)) {
              if (p.id == null) p.id = uid('p');
              return p;
            }
            removePtFromSketch(sk, p.id);
          } else if (r && isNum(r.x) && isNum(r.y)) {
            if (r.id == null) r.id = uid('p');
            addPtToSketch(sk, r);
            return r;
          } else if (r != null && resolvePt(sk, r)) {
            return resolvePt(sk, r);
          }
        } catch (e) { /* try next signature */ }
      }
    }
    return addPointInternal(sk, x, y);
  }
  function tryAddEntity(sk, fnName, variants, manual) {
    var c = cad();
    if (c && typeof c[fnName] === 'function') {
      for (var i = 0; i < variants.length; i++) {
        var before = entsOf(sk).length;
        try {
          var r = c[fnName].apply(null, variants[i]);
          var ents = entsOf(sk);
          if (ents.length > before) {
            var e = ents[ents.length - 1];
            if (e.id == null) e.id = uid('e');
            if (entBBox(sk, e)) return e;
            removeEntFromSketch(sk, e.id);
          } else if (r && typeof r === 'object' && entType(r) !== 'unknown') {
            if (r.id == null) r.id = uid('e');
            addEntToSketch(sk, r);
            if (entBBox(sk, r)) return r;
            removeEntFromSketch(sk, r.id);
          }
        } catch (err) { /* try next signature */ }
      }
    }
    if (manual.id == null) manual.id = uid('e');
    addEntToSketch(sk, manual);
    return manual;
  }
  function addLineA(sk, pa, pb) {
    return tryAddEntity(sk, 'addLine', [
      [sk, pa.id, pb.id],
      [sk, pa.x, pa.y, pb.x, pb.y],
      [sk, pa, pb],
      [sk, { p1: pa.id, p2: pb.id }]
    ], { type: 'line', p1: pa.id, p2: pb.id });
  }
  function addCircleA(sk, center, radius) {
    return tryAddEntity(sk, 'addCircle', [
      [sk, center.id, radius],
      [sk, center.x, center.y, radius],
      [sk, center, radius],
      [sk, { center: center.id, radius: radius }]
    ], { type: 'circle', center: center.id, radius: radius });
  }
  function addArcA(sk, center, radius, a1, a2) {
    return tryAddEntity(sk, 'addArc', [
      [sk, center.id, radius, a1, a2],
      [sk, center.x, center.y, radius, a1, a2],
      [sk, { center: center.id, radius: radius, startAngle: a1, endAngle: a2 }]
    ], { type: 'arc', center: center.id, radius: radius,
      startAngle: a1, endAngle: a2 });
  }
  function addPolylineA(sk, points, closed) {
    var ids = points.map(function (p) { return p.id; });
    var coords = points.map(function (p) { return { x: p.x, y: p.y }; });
    var e = tryAddEntity(sk, 'addPolyline', [
      [sk, ids, { closed: !!closed }],
      [sk, ids, closed],
      [sk, coords, closed],
      [sk, { points: ids, closed: closed }]
    ], { type: 'polyline', points: ids, closed: !!closed });
    e.closed = !!closed;
    return e;
  }
  function addRectangleA(sk, pa, pb) {
    var c = cad();
    if (c && typeof c.addRectangle === 'function' && !c._fallback) {
      var before = entsOf(sk).length;
      try {
        var r = c.addRectangle(sk, pa.x, pa.y, pb.x, pb.y);
        if (r && Array.isArray(r.lines) && r.lines.length) {
          var byId = {};
          entsOf(sk).forEach(function (e) { byId[String(e.id)] = e; });
          var first = null;
          r.lines.forEach(function (id) {
            var line = byId[String(id)];
            if (line) {
              line._rectGroup = r.lines.slice();
              if (!first) first = line;
            }
          });
          if (first) return first;
        }
        if (entsOf(sk).length > before) {
          var ents = entsOf(sk);
          return ents[ents.length - 1];
        }
      } catch (e) { /* manual rectangle below */ }
    }
    return tryAddEntity(sk, 'addRectangle', [
      [sk, pa.id, pb.id],
      [sk, { x: Math.min(pa.x, pb.x), y: Math.min(pa.y, pb.y),
        w: Math.abs(pb.x - pa.x), h: Math.abs(pb.y - pa.y) }]
    ], { type: 'rectangle', p1: pa.id, p2: pb.id });
  }
  function removeEntityA(sk, e) {
    var c = cad();
    var before = entsOf(sk).length;
    if (c && typeof c.removeEntity === 'function') {
      var variants = [[sk, e.id], [sk, e]];
      for (var i = 0; i < variants.length; i++) {
        try {
          c.removeEntity.apply(null, variants[i]);
          if (entsOf(sk).length < before) break;
        } catch (err) { /* try next */ }
      }
    }
    removeEntFromSketch(sk, e.id);
    var cons = consOf(sk);
    for (var k = cons.length - 1; k >= 0; k--) {
      var refs = constraintEntities(sk, cons[k]);
      var hit = refs.some(function (r) { return String(r.id) === String(e.id); });
      if (hit) cons.splice(k, 1);
    }
  }
  function movePointA(sk, p, x, y) {
    var c = cad();
    if (c && typeof c.movePoint === 'function' && p.id != null) {
      try {
        c.movePoint(sk, p.id, x, y);
        if (Math.abs(p.x - x) < 1e-9 && Math.abs(p.y - y) < 1e-9) return;
      } catch (e) { /* direct set below */ }
      try {
        c.movePoint(sk, p, x, y);
        if (Math.abs(p.x - x) < 1e-9 && Math.abs(p.y - y) < 1e-9) return;
      } catch (e2) { /* direct set below */ }
    }
    p.x = x;
    p.y = y;
  }
  function addConstraintA(sk, con) {
    if (!con.id) con.id = uid('c');
    var c = cad();
    var before = consOf(sk).length;
    if (c && typeof c.addConstraint === 'function' && !c._fallback) {
      var refs = (con.points || []).concat(con.entities || []);
      if (con.type === 'pointOnLine') {
        refs = (con.points || []).concat(con.entities || []);
      }
      var variants = [
        [sk, con.type, refs, con.value],
        [sk, con],
        [sk, con.type, con]
      ];
      for (var i = 0; i < variants.length; i++) {
        try {
          c.addConstraint.apply(null, variants[i]);
          var cons = consOf(sk);
          if (cons.length > before) {
            var added = cons[cons.length - 1];
            if (added && added.type === con.type) {
              if (added.id == null) added.id = con.id;
              /* Make sure selection refs survive for glyphs/lists. */
              if (!added.points && con.points) added.points = con.points;
              if (!added.entities && con.entities) added.entities = con.entities;
              if (added.value == null && con.value != null) added.value = con.value;
              if (con.x != null && added.x == null) added.x = con.x;
              if (con.y != null && added.y == null) added.y = con.y;
              if (added.refs == null && refs.length) added.refs = refs;
              return added;
            }
            cons.splice(cons.length - 1, 1);
          }
        } catch (err) { /* try next signature */ }
      }
    }
    consOf(sk).push(con);
    return con;
  }
  function addLayerA(sk, name, color) {
    var c = cad();
    var before = layersOf(sk).length;
    if (c && typeof c.addLayer === 'function') {
      var variants = [[sk, name, color], [sk, { name: name, color: color }]];
      for (var i = 0; i < variants.length; i++) {
        try {
          var r = c.addLayer.apply(null, variants[i]);
          var layers = layersOf(sk);
          if (layers.length > before) {
            var l = layers[layers.length - 1];
            if (l.id == null) l.id = uid('layer');
            if (!l.name) l.name = name;
            l.color = color;
            if (l.visible == null) l.visible = true;
            return l;
          }
          if (r && typeof r === 'object') {
            if (r.id == null) r.id = uid('layer');
            layersOf(sk).push(r);
            return r;
          }
        } catch (e) { /* try next */ }
      }
    }
    var layer = { id: uid('layer'), name: name, color: color, visible: true };
    layersOf(sk).push(layer);
    return layer;
  }
  function serializeSketch(sk) {
    var c = cad();
    if (c && typeof c.serialize === 'function') {
      try {
        var r = c.serialize(sk);
        if (typeof r === 'string' && r.length > 2) return r;
        if (r && typeof r === 'object') return JSON.stringify(r);
      } catch (e) { /* JSON below */ }
    }
    return JSON.stringify(sk);
  }
  function deserializeSketch(text) {
    var c = cad();
    if (c && typeof c.deserialize === 'function') {
      try {
        var r = c.deserialize(text);
        if (isSketchLike(r)) return ensureIds(r);
      } catch (e) { /* JSON below */ }
      try {
        var obj = typeof text === 'string' ? JSON.parse(text) : text;
        var r2 = c.deserialize(obj);
        if (isSketchLike(r2)) return ensureIds(r2);
      } catch (e2) { /* JSON below */ }
    }
    var parsed = typeof text === 'string' ? JSON.parse(text) : deepClone(text);
    if (!isSketchLike(parsed)) throw new Error('不是有效的草圖資料');
    return ensureIds(parsed);
  }
  function exportText(sk, kind) {
    var c = cad();
    var fn = kind === 'dxf' ? 'exportDXF' : 'exportSVG';
    if (c && typeof c[fn] === 'function') {
      try {
        var r = c[fn](sk);
        if (typeof r === 'string' && r.length > 20) {
          var looksRight = kind === 'dxf' ?
            (r.indexOf('LINE') >= 0 || r.indexOf('CIRCLE') >= 0 ||
             entsOf(sk).length === 0) :
            (r.indexOf('<svg') >= 0);
          if (looksRight) return r;
        }
      } catch (e) { /* internal below */ }
    }
    return kind === 'dxf' ? exportDXFInternal(sk) : exportSVGInternal(sk);
  }
  function importDXFText(text) {
    var c = cad();
    if (c && typeof c.importDXF === 'function' && !c._fallback) {
      try {
        var r = c.importDXF(text);
        var imported = r && r.sketch ? r.sketch : r;
        if (isSketchLike(imported) && entsOf(imported).length) {
          var ownCount = 0;
          try { ownCount = entsOf(importDXFInternal(text)).length; } catch (e3) {}
          if (entsOf(imported).length >= ownCount) return ensureIds(imported);
        }
      } catch (e) { /* internal below */ }
      try {
        var sk = newSketch();
        var r2 = c.importDXF(sk, text);
        if (isSketchLike(r2) && entsOf(r2).length) return ensureIds(r2);
        if (entsOf(sk).length) return ensureIds(sk);
      } catch (e2) { /* internal below */ }
    }
    return importDXFInternal(text);
  }
  function demoSketchA() {
    var c = cad();
    if (c && typeof c.demoSketch === 'function') {
      try {
        var r = c.demoSketch();
        if (isSketchLike(r) && entsOf(r).length) return ensureIds(r);
      } catch (e) { /* try fill-in form */ }
      try {
        var sk = newSketch();
        var r2 = c.demoSketch(sk);
        if (isSketchLike(r2) && entsOf(r2).length) return ensureIds(r2);
        if (entsOf(sk).length) return ensureIds(sk);
      } catch (e2) { /* internal below */ }
    }
    return demoSketchInternal();
  }
  function measureDimension(sk, dim) {
    var c = cad();
    var fns = [];
    if (c && c.dimensions && typeof c.dimensions.measure === 'function') {
      fns.push(function () { return c.dimensions.measure(sk, dim); });
    }
    if (c && typeof c.measureDimension === 'function') {
      fns.push(function () {
        return c.measureDimension(sk, coreDimension(dim));
      });
    }
    if (c && typeof c.measure === 'function') {
      fns.push(function () { return c.measure(sk, dim); });
    }
    for (var i = 0; i < fns.length; i++) {
      try {
        var v = fns[i]();
        if (isNum(v) && v !== 0) return v;
        if (v && isNum(v.value)) return v.value;
      } catch (e) { /* next */ }
    }
    if (dim.kind === 'distance' && dim.p1 != null && dim.p2 != null) {
      var a = resolvePt(sk, dim.p1), b = resolvePt(sk, dim.p2);
      return (a && b) ? distPt(a, b) : 0;
    }
    if (dim.entityId != null) {
      var ent = null;
      entsOf(sk).forEach(function (e) {
        if (String(e.id) === String(dim.entityId)) ent = e;
      });
      if (ent) {
        var g = circleGeom(sk, ent);
        if (dim.kind === 'radius' && g) return g.r;
        if (dim.kind === 'diameter' && g) return g.r * 2;
        if (dim.kind === 'angle') {
          var ends = lineEnds(sk, ent);
          if (ends) return rad2deg(angleOf(ends[0].x, ends[0].y, ends[1].x, ends[1].y));
        }
        return entLength(sk, ent);
      }
    }
    return 0;
  }
  function coreDimension(dim) {
    var typeMap = { distance: 'linear', radius: 'radius',
      diameter: 'diameter', length: 'linear', angle: 'angle' };
    var refs = [];
    if (dim.p1 != null) refs.push(dim.p1);
    if (dim.p2 != null) refs.push(dim.p2);
    if (dim.entityId != null) refs.push(dim.entityId);
    return { type: typeMap[dim.kind] || 'linear', refs: refs };
  }
  function formatDimension(sk, dim, value) {
    var c = cad();
    if (c && typeof c.formatDimension === 'function' && !c._fallback) {
      try {
        var fr = c.formatDimension(sk, coreDimension(dim));
        if (typeof fr === 'string' && fr) {
          if (dim.kind === 'radius' && fr.indexOf('R') !== 0) return 'R' + fr;
          if (dim.kind === 'diameter' && fr.indexOf('Ø') !== 0) return 'Ø' + fr;
          return fr;
        }
      } catch (e) { /* own format */ }
    }
    if (c && c.dimensions && typeof c.dimensions.format === 'function') {
      try {
        var r = c.dimensions.format(value, dim);
        if (typeof r === 'string' && r) return r;
      } catch (e) { /* own format */ }
      try {
        var r2 = c.dimensions.format(sk, dim);
        if (typeof r2 === 'string' && r2) return r2;
      } catch (e2) { /* own format */ }
    }
    if (dim.kind === 'radius') return 'R' + fmtLen(value);
    if (dim.kind === 'diameter') return 'Ø' + fmtLen(value);
    if (dim.kind === 'angle') return fmt(value, 1) + '°';
    return fmtLen(value);
  }

  /* Snap candidates: endpoints, centers, midpoints, intersections, grid. */
  function snapCandidates(sk, x, y, tolWorld, gridSize) {
    var out = [];
    ptsOf(sk).forEach(function (p) {
      if (!p || !isNum(p.x)) return;
      var d = dist(x, y, p.x, p.y);
      if (d <= tolWorld) {
        out.push({ x: p.x, y: p.y, kind: 'endpoint', pointId: p.id, d: d });
      }
    });
    var lines = [];
    entsOf(sk).forEach(function (e) {
      if (!entVisible(sk, e)) return;
      var t = entType(e);
      if (t === 'line') {
        var ends = lineEnds(sk, e);
        if (ends) {
          lines.push(ends);
          var mx = (ends[0].x + ends[1].x) / 2;
          var my = (ends[0].y + ends[1].y) / 2;
          var md = dist(x, y, mx, my);
          if (md <= tolWorld) {
            out.push({ x: mx, y: my, kind: 'midpoint', entityId: e.id, d: md });
          }
        }
      } else if (t === 'circle' || t === 'arc') {
        var g = circleGeom(sk, e);
        if (g) {
          var cd = dist(x, y, g.c.x, g.c.y);
          if (cd <= tolWorld) {
            out.push({ x: g.c.x, y: g.c.y, kind: 'center',
              pointId: g.c.id, entityId: e.id, d: cd });
          }
          [0, Math.PI / 2, Math.PI, Math.PI * 1.5].forEach(function (a) {
            var qx = g.c.x + g.r * Math.cos(a);
            var qy = g.c.y + g.r * Math.sin(a);
            var qd = dist(x, y, qx, qy);
            if (qd <= tolWorld) {
              out.push({ x: qx, y: qy, kind: 'quadrant', entityId: e.id, d: qd });
            }
          });
        }
      } else if (t === 'rectangle') {
        var cs = rectCorners(sk, e);
        if (cs) cs.forEach(function (p) {
          var d2 = dist(x, y, p.x, p.y);
          if (d2 <= tolWorld) {
            out.push({ x: p.x, y: p.y, kind: 'endpoint', entityId: e.id, d: d2 });
          }
        });
      }
    });
    for (var i = 0; i < lines.length; i++) {
      for (var j = i + 1; j < lines.length; j++) {
        var hit = lineIntersect(lines[i][0], lines[i][1], lines[j][0], lines[j][1]);
        if (hit) {
          var hd = dist(x, y, hit.x, hit.y);
          if (hd <= tolWorld) {
            out.push({ x: hit.x, y: hit.y, kind: 'intersection', d: hd });
          }
        }
      }
    }
    if (gridSize > 0) {
      var gx = Math.round(x / gridSize) * gridSize;
      var gy = Math.round(y / gridSize) * gridSize;
      var gd = dist(x, y, gx, gy);
      if (gd <= tolWorld) out.push({ x: gx, y: gy, kind: 'grid', d: gd });
    }
    var priority = { endpoint: 0, center: 1, intersection: 2, midpoint: 3, quadrant: 4, grid: 5 };
    out.sort(function (a, b) {
      var pa = priority[a.kind] == null ? 9 : priority[a.kind];
      var pb = priority[b.kind] == null ? 9 : priority[b.kind];
      if (pa !== pb) return pa - pb;
      return a.d - b.d;
    });
    return out;
  }
  function snapAt(sk, x, y, tolWorld, gridSize, snapOn) {
    if (!snapOn) return { x: x, y: y, kind: 'free' };
    var c = cad();
    if (c && typeof c.snapPoint === 'function' && !c._fallback) {
      try {
        var r = c.snapPoint(sk, x, y, tolWorld);
        var snapKind = r && (r.kind || r.snappedTo);
        if (r && isNum(r.x) && isNum(r.y) &&
            dist(x, y, r.x, r.y) <= tolWorld * 1.5 &&
            (snapKind && snapKind !== 'free' && snapKind !== 'none' ||
             r.pointId != null || r.snapped)) {
          return { x: r.x, y: r.y, kind: snapKind || 'endpoint',
            pointId: r.pointId != null ? r.pointId : r.id,
            entityId: r.entityId };
        }
      } catch (e) { /* own snap below */ }
    }
    var cands = snapCandidates(sk, x, y, tolWorld, gridSize);
    if (cands.length) return cands[0];
    return { x: x, y: y, kind: 'free' };
  }
  var SNAP_LABELS = {
    endpoint: '端點', center: '圓心', midpoint: '中點',
    intersection: '交點', quadrant: '象限點', grid: '格線', free: ''
  };

  /* ================================================================ */
  /* Styles (injected once, pro-cad- prefix)                           */
  /* ================================================================ */

  var STYLE_ID = 'pro-cad-style';
  function injectStyle() {
    if (typeof document === 'undefined') return;
    if (document.getElementById(STYLE_ID)) return;
    var css = [
      '.pro-cad-root{display:flex;flex-direction:column;height:100%;min-height:0;',
      'font-size:13px;color:inherit;background:transparent;overflow:hidden}',
      '.pro-cad-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;',
      'padding:6px 8px;border-bottom:1px solid rgba(128,128,128,.35)}',
      '.pro-cad-bar2{background:rgba(128,128,128,.07)}',
      '.pro-cad-btn{padding:4px 9px;border:1px solid rgba(128,128,128,.5);',
      'border-radius:6px;background:rgba(128,128,128,.12);color:inherit;',
      'cursor:pointer;font-size:12.5px;line-height:1.25;white-space:nowrap}',
      '.pro-cad-btn:hover{background:rgba(128,128,128,.25)}',
      '.pro-cad-btn:disabled{opacity:.4;cursor:default}',
      '.pro-cad-btn-on{background:#2563eb!important;color:#fff!important;',
      'border-color:#2563eb!important}',
      '.pro-cad-btn-danger{border-color:rgba(220,60,60,.7);color:#e05252}',
      '.pro-cad-sep{width:1px;height:20px;background:rgba(128,128,128,.45);margin:0 2px}',
      '.pro-cad-input{padding:4px 6px;border:1px solid rgba(128,128,128,.5);',
      'border-radius:6px;background:rgba(128,128,128,.08);color:inherit;font-size:12.5px}',
      '.pro-cad-num{width:64px}',
      '.pro-cad-label{font-size:12px;opacity:.85;white-space:nowrap}',
      '.pro-cad-main{flex:1;display:flex;min-height:0}',
      '.pro-cad-tools{flex:0 0 92px;display:flex;flex-direction:column;gap:5px;',
      'padding:8px 6px;border-right:1px solid rgba(128,128,128,.35);overflow-y:auto}',
      '.pro-cad-tool{text-align:left;padding:6px 8px}',
      '.pro-cad-canvas-wrap{flex:1;position:relative;min-width:0;min-height:0;',
      'background:#10151f}',
      '.pro-cad-canvas{position:absolute;inset:0;width:100%;height:100%;',
      'display:block;touch-action:none;cursor:crosshair}',
      '.pro-cad-overlay{position:absolute;left:8px;bottom:8px;padding:4px 8px;',
      'border-radius:6px;background:rgba(10,14,22,.78);color:#dbe7ff;',
      'font-size:12px;pointer-events:none;max-width:92%}',
      '.pro-cad-overlay2{left:auto;right:8px;bottom:auto;top:8px;text-align:right}',
      '.pro-cad-side{flex:0 0 302px;border-left:1px solid rgba(128,128,128,.35);',
      'overflow-y:auto;padding:8px;display:flex;flex-direction:column;gap:10px}',
      '.pro-cad-section{border:1px solid rgba(128,128,128,.35);border-radius:8px;',
      'padding:8px;background:rgba(128,128,128,.05)}',
      '.pro-cad-section h3{margin:0 0 7px;font-size:13px}',
      '.pro-cad-grid-btns{display:flex;flex-wrap:wrap;gap:5px}',
      '.pro-cad-row{display:flex;align-items:center;gap:6px;margin:4px 0;flex-wrap:wrap}',
      '.pro-cad-list{display:flex;flex-direction:column;gap:4px;max-height:190px;',
      'overflow-y:auto}',
      '.pro-cad-item{display:flex;align-items:center;gap:6px;padding:4px 6px;',
      'border:1px solid rgba(128,128,128,.3);border-radius:6px;font-size:12px;',
      'cursor:pointer;background:rgba(128,128,128,.06)}',
      '.pro-cad-item:hover{background:rgba(128,128,128,.16)}',
      '.pro-cad-item-sel{border-color:#f59e0b;background:rgba(245,158,11,.16)}',
      '.pro-cad-item-conflict{border-color:#ef4444;background:rgba(239,68,68,.16)}',
      '.pro-cad-item .pro-cad-grow{flex:1;min-width:0;overflow:hidden;',
      'text-overflow:ellipsis;white-space:nowrap}',
      '.pro-cad-mini{padding:1px 6px;font-size:11.5px}',
      '.pro-cad-swatch{width:14px;height:14px;border-radius:3px;flex:0 0 auto;',
      'border:1px solid rgba(128,128,128,.6)}',
      '.pro-cad-status-ok{color:#22c55e;font-weight:600}',
      '.pro-cad-status-bad{color:#ef4444;font-weight:600}',
      '.pro-cad-status-warn{color:#f59e0b;font-weight:600}',
      '.pro-cad-mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px}',
      '.pro-cad-footer{padding:5px 10px;border-top:1px solid rgba(128,128,128,.35);',
      'font-size:12px;opacity:.85;display:flex;gap:14px;flex-wrap:wrap}',
      '.pro-cad-prompt{display:none;align-items:center;gap:6px;padding:6px 8px;',
      'background:rgba(37,99,235,.16);border-bottom:1px solid rgba(37,99,235,.5)}',
      '.pro-cad-check{display:inline-flex;align-items:center;gap:4px;font-size:12px;',
      'cursor:pointer;white-space:nowrap}',
      '.pro-cad-help{font-size:12px;line-height:1.65;opacity:.92}',
      '.pro-cad-help kbd{padding:0 4px;border:1px solid rgba(128,128,128,.55);',
      'border-bottom-width:2px;border-radius:4px;font-family:inherit;font-size:11px}',
      '@media (max-width:900px){.pro-cad-side{flex-basis:240px}',
      '.pro-cad-tools{flex-basis:76px}}'
    ].join('\n');
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = css;
    document.head.appendChild(style);
  }

  /* DOM helpers (browser only; called from open). */
  function el(tag, cls, text, parent) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    if (parent) parent.appendChild(node);
    return node;
  }
  function mkBtn(text, parent, onClick, title) {
    var b = el('button', 'pro-cad-btn', text, parent);
    b.type = 'button';
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function mkCheck(label, parent, checked, onChange) {
    var wrap = el('label', 'pro-cad-check', null, parent);
    var box = el('input', null, null, wrap);
    box.type = 'checkbox';
    box.checked = !!checked;
    el('span', null, label, wrap);
    box.addEventListener('change', function () { onChange(box.checked); });
    return box;
  }
  function mkNumInput(parent, value, title, width) {
    var input = el('input', 'pro-cad-input pro-cad-num', null, parent);
    input.type = 'number';
    input.value = value;
    input.step = 'any';
    if (title) input.title = title;
    if (width) input.style.width = width + 'px';
    return input;
  }
  function downloadText(filename, text, mime) {
    try {
      var blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      return true;
    } catch (e) {
      return false;
    }
  }

  /* ================================================================ */
  /* App registration                                                  */
  /* ================================================================ */

  var TOOLS = [
    { id: 'select', label: '↖ 選取', key: 'V', hint: '點選圖元/端點，拖曳端點即時求解；空白處拖曳框選' },
    { id: 'line', label: '╱ 直線', key: 'L', hint: '連續點擊畫線段鏈，Enter/Esc/右鍵結束，點回起點封閉' },
    { id: 'circle', label: '○ 圓', key: 'C', hint: '先點圓心，再點圓周決定半徑' },
    { id: 'arc', label: '◠ 圓弧', key: 'A', hint: '依序點圓心、起點、終點' },
    { id: 'polyline', label: '⌁ 折線', key: 'P', hint: '連續點擊加頂點，Enter 完成，點回起點封閉' },
    { id: 'rectangle', label: '▭ 矩形', key: 'R', hint: '點兩個對角點' },
    { id: 'dimension', label: '↔ 標註', key: 'D', hint: '點圖元加尺寸標註，或點兩端點標距離' },
    { id: 'delete', label: '✕ 刪除', key: 'X', hint: '點圖元或端點即刪除' }
  ];
  function toolHint(id) {
    for (var i = 0; i < TOOLS.length; i++) {
      if (TOOLS[i].id === id) return TOOLS[i].hint;
    }
    return '';
  }

  if (typeof document !== 'undefined' && KOS.registerApp) {
    KOS.registerApp({
      id: 'pro-cad',
      name: 'CAD 草圖',
      icon: '📐',
      category: '專業工具',
      width: 1100,
      height: 720,
      open: function (args, win) {
        args = args || {};
        injectStyle();
        var body = win && win.body ? win.body : document.body;
        body.innerHTML = '';

        /* ---------------- state ---------------- */
        var S = {
          sketch: newSketch(),
          tool: 'select',
          view: { scale: 3, ox: 0, oy: 0 },
          selEnt: {},
          selPts: {},
          hoverEnt: null,
          hoverPt: null,
          cursor: { x: 0, y: 0 },
          snap: { x: 0, y: 0, kind: 'free' },
          draft: null,
          drag: null,
          pan: null,
          box: null,
          spaceDown: false,
          activeLayerId: null,
          gridSize: 10,
          snapOn: true,
          showGrid: true,
          showConstraints: true,
          showDims: true,
          ortho: false,
          construction: false,
          dimensions: [],
          solver: null,
          undoStack: [],
          redoStack: [],
          dirty: false,
          filePath: '/home/user/sketch.cad.json',
          pointers: {},
          pinch: null,
          lastSolveAt: 0
        };
        S.activeLayerId = layersOf(S.sketch)[0].id;
        if (args.path && typeof args.path === 'string') S.filePath = args.path;
        if (args.demo) S.sketch = demoSketchA();
        if (args.sketch && isSketchLike(args.sketch)) S.sketch = ensureIds(args.sketch);
        S.activeLayerId = layersOf(S.sketch)[0].id;

        /* ---------------- DOM skeleton ---------------- */
        var root = el('div', 'pro-cad-root', null, body);
        var bar1 = el('div', 'pro-cad-bar', null, root);
        var promptBar = el('div', 'pro-cad-prompt', null, root);
        var bar2 = el('div', 'pro-cad-bar pro-cad-bar2', null, root);
        var main = el('div', 'pro-cad-main', null, root);
        var toolCol = el('div', 'pro-cad-tools', null, main);
        var canvasWrap = el('div', 'pro-cad-canvas-wrap', null, main);
        var canvas = el('canvas', 'pro-cad-canvas', null, canvasWrap);
        var overlay = el('div', 'pro-cad-overlay', '', canvasWrap);
        var overlay2 = el('div', 'pro-cad-overlay pro-cad-overlay2', '', canvasWrap);
        var side = el('div', 'pro-cad-side', null, main);
        var footer = el('div', 'pro-cad-footer', null, root);
        el('span', null, '📐 CAD 草圖 — 教學示意，非專業設計依據。', footer);
        var footerStat = el('span', 'pro-cad-mono', '', footer);
        var ctx = canvas.getContext('2d');
        if (!ctx) {
          /* Headless DOM without canvas support: no-op context. */
          ctx = new Proxy({}, {
            get: function (target, prop) {
              if (prop in target) return target[prop];
              return function () { return undefined; };
            },
            set: function (target, prop, value) {
              target[prop] = value;
              return true;
            }
          });
        }

        /* Prompt bar (value entry for constraints / names / paths). */
        var promptLabel = el('span', 'pro-cad-label', '', promptBar);
        var promptInput = el('input', 'pro-cad-input', null, promptBar);
        promptInput.style.width = '180px';
        var promptCb = null;
        mkBtn('確定', promptBar, confirmPrompt);
        mkBtn('取消', promptBar, hidePrompt);
        promptInput.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter') confirmPrompt();
          if (ev.key === 'Escape') hidePrompt();
          ev.stopPropagation();
        });
        function showPrompt(label, initial, cb) {
          promptLabel.textContent = label;
          promptInput.value = initial == null ? '' : String(initial);
          promptCb = cb;
          promptBar.style.display = 'flex';
          setTimeout(function () {
            promptInput.focus();
            promptInput.select();
          }, 0);
        }
        function hidePrompt() {
          promptBar.style.display = 'none';
          promptCb = null;
          canvas.focus && canvas.focus();
        }
        function confirmPrompt() {
          var cb = promptCb;
          var val = promptInput.value;
          hidePrompt();
          if (cb) cb(val);
        }

        /* ---------------- toolbar row 1 ---------------- */
        mkBtn('🆕 新草圖', bar1, function () {
          pushUndo();
          S.sketch = newSketch();
          afterSketchReplace('已建立新草圖');
        }, '清空並建立新草圖');
        mkBtn('🧩 範例', bar1, function () {
          pushUndo();
          S.sketch = demoSketchA();
          afterSketchReplace('已載入範例草圖（法蘭板）');
          fitView();
        }, '載入 core demoSketch 範例');
        el('span', 'pro-cad-sep', null, bar1);
        el('span', 'pro-cad-label', '齒輪 齒數', bar1);
        var gearTeeth = mkNumInput(bar1, 18, '齒數 4–200', 56);
        el('span', 'pro-cad-label', '模數', bar1);
        var gearModule = mkNumInput(bar1, 4, '模數（節圓直徑 = 模數 × 齒數）', 56);
        mkBtn('⚙ 產生齒輪', bar1, generateGear, '以目前游標/原點為中心產生齒形折線');
        el('span', 'pro-cad-sep', null, bar1);
        var undoBtn = mkBtn('↩ 復原', bar1, doUndo, 'Ctrl+Z');
        var redoBtn = mkBtn('↪ 重做', bar1, doRedo, 'Ctrl+Y / Ctrl+Shift+Z');
        mkBtn('🧹 清除', bar1, function () {
          showPrompt('清除全部圖元與約束？輸入「清除」確認', '', function (v) {
            if (v !== '清除') return;
            pushUndo();
            var layers = layersOf(S.sketch);
            S.sketch = newSketch();
            S.sketch.layers = layers;
            afterSketchReplace('已清除');
          });
        });
        el('span', 'pro-cad-sep', null, bar1);
        mkBtn('⬇ DXF', bar1, function () { exportFile('dxf'); }, '匯出 DXF 下載');
        mkBtn('⬇ SVG', bar1, function () { exportFile('svg'); }, '匯出 SVG 下載');
        var dxfFile = el('input', null, null, bar1);
        dxfFile.type = 'file';
        dxfFile.accept = '.dxf';
        dxfFile.style.display = 'none';
        mkBtn('⬆ 匯入 DXF', bar1, function () { dxfFile.click(); });
        dxfFile.addEventListener('change', function () {
          var f = dxfFile.files && dxfFile.files[0];
          if (!f) return;
          var reader = new FileReader();
          reader.onload = function () {
            try {
              pushUndo();
              S.sketch = importDXFText(String(reader.result || ''));
              afterSketchReplace('已匯入 DXF：' + f.name);
              fitView();
            } catch (e) {
              setStatus('DXF 匯入失敗：' + e.message, true);
            }
          };
          reader.readAsText(f);
          dxfFile.value = '';
        });
        el('span', 'pro-cad-sep', null, bar1);
        el('span', 'pro-cad-label', 'VFS 路徑', bar1);
        var pathInput = el('input', 'pro-cad-input', null, bar1);
        pathInput.value = S.filePath;
        pathInput.style.width = '190px';
        pathInput.title = '虛擬檔案系統路徑（.cad.json）';
        mkBtn('💾 存 VFS', bar1, saveToVfs, 'Ctrl+S');
        mkBtn('📂 讀 VFS', bar1, loadFromVfs);

        /* ---------------- toolbar row 2 ---------------- */
        mkCheck('格線', bar2, true, function (v) { S.showGrid = v; draw(); });
        el('span', 'pro-cad-label', '格距', bar2);
        var gridInput = mkNumInput(bar2, S.gridSize, '格線間距（世界單位）', 56);
        gridInput.addEventListener('change', function () {
          var v = parseFloat(gridInput.value);
          if (isNum(v) && v > 0) { S.gridSize = v; draw(); }
        });
        mkCheck('吸附', bar2, true, function (v) { S.snapOn = v; draw(); });
        mkCheck('正交', bar2, false, function (v) { S.ortho = v; });
        mkCheck('輔助線', bar2, false, function (v) { S.construction = v; });
        mkCheck('約束標記', bar2, true, function (v) {
          S.showConstraints = v; draw();
        });
        mkCheck('尺寸標註', bar2, true, function (v) { S.showDims = v; draw(); });
        el('span', 'pro-cad-sep', null, bar2);
        mkBtn('🔍＋', bar2, function () { zoomAt(canvasCssW() / 2, canvasCssH() / 2, 1.25); });
        mkBtn('🔍－', bar2, function () { zoomAt(canvasCssW() / 2, canvasCssH() / 2, 0.8); });
        mkBtn('⛶ 適應視窗', bar2, fitView, '縮放至全部圖元');
        mkBtn('⌖ 原點', bar2, function () {
          S.view.ox = canvasCssW() / 2;
          S.view.oy = canvasCssH() / 2;
          draw();
        });
        el('span', 'pro-cad-sep', null, bar2);
        mkBtn('▶ 求解', bar2, function () {
          runSolve(true);
          refreshPanels();
          draw();
        }, '執行約束求解');
        mkBtn('🗑 刪除選取', bar2, deleteSelection, 'Delete');
        mkBtn('⎘ 複製選取', bar2, duplicateSelection, '複製選取圖元並偏移');
        var statusMsg = el('span', 'pro-cad-label', '', bar2);
        statusMsg.style.marginLeft = 'auto';

        /* ---------------- tool palette ---------------- */
        var toolBtns = {};
        el('div', 'pro-cad-label', '工具', toolCol);
        TOOLS.forEach(function (t) {
          var b = mkBtn(t.label, toolCol, function () { setTool(t.id); },
            t.hint + '（' + t.key + '）');
          b.className += ' pro-cad-tool';
          toolBtns[t.id] = b;
        });
        el('div', 'pro-cad-label', '檢視', toolCol).style.marginTop = '8px';
        mkBtn('⛶ 適應', toolCol, fitView).className += ' pro-cad-tool';
        mkBtn('1:1 比例', toolCol, function () {
          S.view.scale = 3;
          draw();
        }).className += ' pro-cad-tool';
        var hintBox = el('div', 'pro-cad-help', '', toolCol);
        hintBox.style.marginTop = '8px';

        /* ---------------- sidebar sections ---------------- */
        function section(title) {
          var sec = el('div', 'pro-cad-section', null, side);
          el('h3', null, title, sec);
          return sec;
        }
        var solverSec = section('求解器狀態');
        var solverBody = el('div', null, null, solverSec);
        var conSec = section('約束');
        el('div', 'pro-cad-help',
          '先選取圖元/端點（Shift 多選），再點約束按鈕。距離/角度/半徑會跳出數值輸入。',
          conSec);
        var conBtnGrid = el('div', 'pro-cad-grid-btns', null, conSec);
        conBtnGrid.style.marginTop = '6px';
        var conList = el('div', 'pro-cad-list', null, conSec);
        conList.style.marginTop = '7px';
        var layerSec = section('圖層');
        var layerList = el('div', 'pro-cad-list', null, layerSec);
        var layerBtnRow = el('div', 'pro-cad-row', null, layerSec);
        mkBtn('＋ 新增圖層', layerBtnRow, addLayerUI);
        mkBtn('選取圖元→作用圖層', layerBtnRow, assignSelectionToActiveLayer);
        var propSec = section('屬性');
        var propBody = el('div', null, null, propSec);
        var measSec = section('量測');
        var measBody = el('div', null, null, measSec);
        var entSec = section('圖元清單');
        var entList = el('div', 'pro-cad-list', null, entSec);
        var helpSec = section('操作說明');
        var helpBody = el('div', 'pro-cad-help', null, helpSec);
        helpBody.innerHTML =
          '<kbd>V</kbd> 選取 <kbd>L</kbd> 直線 <kbd>C</kbd> 圓 <kbd>A</kbd> 弧 ' +
          '<kbd>P</kbd> 折線 <kbd>R</kbd> 矩形 <kbd>D</kbd> 標註 <kbd>X</kbd> 刪除<br>' +
          '滾輪縮放；中鍵/右鍵拖曳或按住 <kbd>Space</kbd> 平移；' +
          '拖曳端點即時重求解。<br>' +
          '<kbd>Shift</kbd> 多選 / 暫時正交；<kbd>Enter</kbd> 完成鏈；' +
          '<kbd>Esc</kbd> 取消；<kbd>Del</kbd> 刪除選取；' +
          '<kbd>Ctrl+Z/Y</kbd> 復原/重做；<kbd>Ctrl+S</kbd> 存 VFS。<br>' +
          '吸附：端點◎ 圓心 中點△ 交點× 象限點 格線。' +
          '自由度為示意估計，衝突約束以紅色標示。';

        /* ---------------- view transforms ---------------- */
        function canvasCssW() { return canvasWrap.clientWidth || 640; }
        function canvasCssH() { return canvasWrap.clientHeight || 480; }
        function worldToScreen(x, y) {
          return { x: S.view.ox + x * S.view.scale, y: S.view.oy - y * S.view.scale };
        }
        function screenToWorld(sx, sy) {
          return {
            x: (sx - S.view.ox) / S.view.scale,
            y: (S.view.oy - sy) / S.view.scale
          };
        }
        function zoomAt(sx, sy, factor) {
          var before = screenToWorld(sx, sy);
          S.view.scale = clamp(S.view.scale * factor, 0.05, 200);
          S.view.ox = sx - before.x * S.view.scale;
          S.view.oy = sy + before.y * S.view.scale;
          draw();
        }
        function fitView() {
          var box = sketchBBox(S.sketch);
          var w = canvasCssW(), h = canvasCssH();
          if (!box) {
            S.view.scale = 3;
            S.view.ox = w / 2;
            S.view.oy = h / 2;
            draw();
            return;
          }
          var bw = Math.max(10, box.maxX - box.minX);
          var bh = Math.max(10, box.maxY - box.minY);
          S.view.scale = clamp(Math.min(w / bw, h / bh) * 0.88, 0.05, 200);
          var cx = (box.minX + box.maxX) / 2;
          var cy = (box.minY + box.maxY) / 2;
          S.view.ox = w / 2 - cx * S.view.scale;
          S.view.oy = h / 2 + cy * S.view.scale;
          draw();
        }
        function resizeCanvas() {
          var dpr = window.devicePixelRatio || 1;
          var w = canvasCssW(), h = canvasCssH();
          canvas.width = Math.max(50, Math.round(w * dpr));
          canvas.height = Math.max(50, Math.round(h * dpr));
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          draw();
        }

        /* ---------------- status / selection helpers ---------------- */
        function setStatus(msg, isError) {
          statusMsg.textContent = msg || '';
          statusMsg.style.color = isError ? '#ef4444' : '';
          if (msg && !isError) {
            clearTimeout(setStatus._t);
            setStatus._t = setTimeout(function () {
              if (statusMsg.textContent === msg) statusMsg.textContent = '';
            }, 5000);
          }
        }
        function selEntIds() { return Object.keys(S.selEnt); }
        function selPtIds() { return Object.keys(S.selPts); }
        function selEntities() {
          var ids = {};
          selEntIds().forEach(function (id) { ids[id] = true; });
          return entsOf(S.sketch).filter(function (e) { return ids[String(e.id)]; });
        }
        function selPoints() {
          var ids = {};
          selPtIds().forEach(function (id) { ids[id] = true; });
          return ptsOf(S.sketch).filter(function (p) { return ids[String(p.id)]; });
        }
        function clearSelection() {
          S.selEnt = {};
          S.selPts = {};
        }
        function selectEntity(e, additive) {
          if (!additive) clearSelection();
          if (e) S.selEnt[String(e.id)] = true;
        }
        function selectPoint(p, additive) {
          if (!additive) clearSelection();
          if (p && p.id != null) S.selPts[String(p.id)] = true;
        }
        function setTool(id) {
          S.tool = id;
          S.draft = null;
          TOOLS.forEach(function (t) {
            toolBtns[t.id].classList.toggle('pro-cad-btn-on', t.id === id);
          });
          hintBox.textContent = toolHint(id);
          canvas.style.cursor = id === 'select' ? 'default' : 'crosshair';
          draw();
        }

        /* ---------------- undo / redo ---------------- */
        function snapshot() {
          return {
            sketch: serializeSketch(S.sketch),
            dimensions: deepClone(S.dimensions),
            activeLayerId: S.activeLayerId
          };
        }
        function restore(snap) {
          S.sketch = deserializeSketch(snap.sketch);
          S.dimensions = snap.dimensions || [];
          S.activeLayerId = snap.activeLayerId;
          if (!layerById(S.sketch, S.activeLayerId)) {
            S.activeLayerId = layersOf(S.sketch)[0].id;
          }
          clearSelection();
          S.draft = null;
          runSolve(false);
          refreshPanels();
          draw();
          updateUndoBtns();
        }
        function pushUndo() {
          S.undoStack.push(snapshot());
          if (S.undoStack.length > 120) S.undoStack.shift();
          S.redoStack = [];
          S.dirty = true;
          updateUndoBtns();
        }
        function doUndo() {
          if (!S.undoStack.length) return;
          S.redoStack.push(snapshot());
          restore(S.undoStack.pop());
          setStatus('已復原');
        }
        function doRedo() {
          if (!S.redoStack.length) return;
          S.undoStack.push(snapshot());
          restore(S.redoStack.pop());
          setStatus('已重做');
        }
        function updateUndoBtns() {
          undoBtn.disabled = S.undoStack.length === 0;
          redoBtn.disabled = S.redoStack.length === 0;
        }
        function afterSketchReplace(msg) {
          ensureIds(S.sketch);
          S.activeLayerId = (S.sketch.activeLayer &&
            layerById(S.sketch, S.sketch.activeLayer)) ?
            S.sketch.activeLayer : layersOf(S.sketch)[0].id;
          S.dimensions = [];
          if (Array.isArray(S.sketch.dimensions)) {
            S.sketch.dimensions.forEach(function (d) {
              var refs = d.refs || [];
              if ((d.type === 'linear' || d.type === 'horizontal' ||
                   d.type === 'vertical' || d.type === 'distance') &&
                  refs.length >= 2) {
                S.dimensions.push({ id: uid('dim'), kind: 'distance',
                  p1: refs[0], p2: refs[1] });
              } else if ((d.type === 'radius' || d.type === 'diameter') &&
                  refs.length >= 1) {
                S.dimensions.push({ id: uid('dim'), kind: d.type,
                  entityId: refs[0] });
              }
            });
          }
          clearSelection();
          S.draft = null;
          runSolve(false);
          refreshPanels();
          draw();
          updateUndoBtns();
          if (msg) setStatus(msg);
        }
        function markChanged(solve) {
          S.dirty = true;
          if (solve !== false) runSolve(false);
          refreshPanels();
          draw();
          updateUndoBtns();
        }
        function runSolve(announce) {
          try {
            S.solver = solveSketch(S.sketch);
          } catch (e) {
            S.solver = { ok: false, residual: NaN, dofEstimate: null, conflicts: [] };
          }
          if (announce) {
            if (S.solver.ok) setStatus('求解完成，殘差 ' + fmt(S.solver.residual, 6));
            else setStatus('求解有衝突約束 ' + S.solver.conflicts.length + ' 個', true);
          }
          return S.solver;
        }

        /* ---------------- rendering ---------------- */
        function gridStep() {
          var step = S.gridSize;
          while (step * S.view.scale < 14) step *= 5;
          while (step * S.view.scale > 140) step /= 5;
          return step;
        }
        function drawGrid(w, h) {
          ctx.fillStyle = '#10151f';
          ctx.fillRect(0, 0, w, h);
          if (!S.showGrid) return;
          var step = gridStep();
          var tl = screenToWorld(0, 0);
          var br = screenToWorld(w, h);
          var x0 = Math.floor(Math.min(tl.x, br.x) / step) * step;
          var x1 = Math.max(tl.x, br.x);
          var y0 = Math.floor(Math.min(tl.y, br.y) / step) * step;
          var y1 = Math.max(tl.y, br.y);
          ctx.lineWidth = 1;
          var x, y, s;
          for (x = x0; x <= x1; x += step) {
            var major = Math.abs(x / (step * 5) - Math.round(x / (step * 5))) < 1e-9;
            ctx.strokeStyle = major ? 'rgba(120,150,200,.28)' : 'rgba(120,150,200,.12)';
            s = worldToScreen(x, 0);
            ctx.beginPath();
            ctx.moveTo(Math.round(s.x) + 0.5, 0);
            ctx.lineTo(Math.round(s.x) + 0.5, h);
            ctx.stroke();
          }
          for (y = y0; y <= y1; y += step) {
            var majorY = Math.abs(y / (step * 5) - Math.round(y / (step * 5))) < 1e-9;
            ctx.strokeStyle = majorY ? 'rgba(120,150,200,.28)' : 'rgba(120,150,200,.12)';
            s = worldToScreen(0, y);
            ctx.beginPath();
            ctx.moveTo(0, Math.round(s.y) + 0.5);
            ctx.lineTo(w, Math.round(s.y) + 0.5);
            ctx.stroke();
          }
          /* Axes */
          var origin = worldToScreen(0, 0);
          ctx.strokeStyle = 'rgba(239,68,68,.65)';
          ctx.beginPath();
          ctx.moveTo(0, origin.y);
          ctx.lineTo(w, origin.y);
          ctx.stroke();
          ctx.strokeStyle = 'rgba(34,197,94,.65)';
          ctx.beginPath();
          ctx.moveTo(origin.x, 0);
          ctx.lineTo(origin.x, h);
          ctx.stroke();
          ctx.fillStyle = '#dbe7ff';
          ctx.font = '11px sans-serif';
          ctx.fillText('X', w - 16, origin.y - 5);
          ctx.fillText('Y', origin.x + 5, 14);
          ctx.beginPath();
          ctx.arc(origin.x, origin.y, 3, 0, Math.PI * 2);
          ctx.fill();
        }
        function strokeEntity(e, color, width, dash) {
          var sk = S.sketch;
          var t = entType(e);
          ctx.strokeStyle = color;
          ctx.lineWidth = width;
          ctx.setLineDash(dash || []);
          ctx.beginPath();
          if (t === 'line') {
            var ends = lineEnds(sk, e);
            if (!ends) return;
            var a = worldToScreen(ends[0].x, ends[0].y);
            var b = worldToScreen(ends[1].x, ends[1].y);
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          } else if (t === 'circle') {
            var g = circleGeom(sk, e);
            if (!g) return;
            var c = worldToScreen(g.c.x, g.c.y);
            ctx.arc(c.x, c.y, Math.abs(g.r * S.view.scale), 0, Math.PI * 2);
            ctx.stroke();
          } else if (t === 'arc') {
            var ag = arcGeom(sk, e);
            if (!ag) return;
            var ac = worldToScreen(ag.c.x, ag.c.y);
            /* Screen y is flipped: negate angles, draw CCW in screen space. */
            ctx.arc(ac.x, ac.y, Math.abs(ag.r * S.view.scale),
              -ag.a1, -ag.a2, true);
            ctx.stroke();
          } else if (t === 'polyline' || t === 'polygon' || t === 'rectangle') {
            var pts = t === 'rectangle' ? (rectCorners(sk, e) || []) : polyPts(sk, e);
            if (pts.length < 2) return;
            pts.forEach(function (p, i) {
              var s = worldToScreen(p.x, p.y);
              if (i === 0) ctx.moveTo(s.x, s.y);
              else ctx.lineTo(s.x, s.y);
            });
            if (e.closed || t !== 'polyline') ctx.closePath();
            ctx.stroke();
          } else if (t === 'point') {
            var dp = entDefiningPoints(sk, e);
            if (!dp.length) return;
            var sp = worldToScreen(dp[0].x, dp[0].y);
            ctx.moveTo(sp.x - 5, sp.y);
            ctx.lineTo(sp.x + 5, sp.y);
            ctx.moveTo(sp.x, sp.y - 5);
            ctx.lineTo(sp.x, sp.y + 5);
            ctx.stroke();
          }
          ctx.setLineDash([]);
        }
        function drawEntities() {
          var conflictEnts = {};
          if (S.solver) {
            (S.solver.conflicts || []).forEach(function (cid) {
              consOf(S.sketch).forEach(function (c) {
                if (String(c.id) === String(cid)) {
                  constraintEntities(S.sketch, c).forEach(function (e) {
                    conflictEnts[String(e.id)] = true;
                  });
                }
              });
            });
          }
          entsOf(S.sketch).forEach(function (e) {
            if (!entVisible(S.sketch, e)) return;
            var selected = !!S.selEnt[String(e.id)];
            var hovered = S.hoverEnt && String(S.hoverEnt.id) === String(e.id);
            if (selected) strokeEntity(e, 'rgba(245,158,11,.45)', 6);
            else if (hovered) strokeEntity(e, 'rgba(255,255,255,.35)', 5);
            var color = conflictEnts[String(e.id)] ? '#ef4444' :
              (selected ? '#fbbf24' : entColor(S.sketch, e));
            strokeEntity(e, color, selected ? 2.4 : 1.8,
              e.construction ? [7, 5] : null);
          });
        }
        function drawPoints() {
          var usedIds = {};
          entsOf(S.sketch).forEach(function (e) {
            if (!entVisible(S.sketch, e)) return;
            entDefiningPoints(S.sketch, e).forEach(function (p) {
              if (p.id != null) usedIds[String(p.id)] = true;
            });
            if (entType(e) === 'polyline') {
              polyPts(S.sketch, e).forEach(function (p) {
                if (p.id != null) usedIds[String(p.id)] = true;
              });
            }
          });
          ptsOf(S.sketch).forEach(function (p) {
            if (!p || !isNum(p.x)) return;
            if (!usedIds[String(p.id)] && S.tool !== 'select') return;
            var s = worldToScreen(p.x, p.y);
            var selected = !!S.selPts[String(p.id)];
            var hovered = S.hoverPt && String(S.hoverPt.id) === String(p.id);
            ctx.fillStyle = selected ? '#f59e0b' : (hovered ? '#ffffff' : '#93c5fd');
            ctx.strokeStyle = '#0b1020';
            ctx.lineWidth = 1;
            var r = selected || hovered ? 5 : 3.5;
            ctx.beginPath();
            ctx.rect(s.x - r, s.y - r, r * 2, r * 2);
            ctx.fill();
            ctx.stroke();
          });
        }
        function constraintAnchor(c) {
          var ps = constraintPoints(S.sketch, c);
          var es = constraintEntities(S.sketch, c);
          var pts = ps.slice();
          es.forEach(function (e) {
            var box = entBBox(S.sketch, e);
            if (box) pts.push({ x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 });
          });
          if (!pts.length) return null;
          var sx = 0, sy = 0;
          pts.forEach(function (p) { sx += p.x; sy += p.y; });
          return { x: sx / pts.length, y: sy / pts.length };
        }
        function drawConstraints() {
          if (!S.showConstraints) return;
          var conflicts = {};
          if (S.solver) {
            (S.solver.conflicts || []).forEach(function (id) {
              conflicts[String(id)] = true;
            });
          }
          ctx.font = 'bold 11px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          consOf(S.sketch).forEach(function (c, idx) {
            var anchor = constraintAnchor(c);
            if (!anchor) return;
            var s = worldToScreen(anchor.x, anchor.y);
            var off = (idx % 5) * 13 - 26;
            var gx = s.x + 12 + off * 0.4;
            var gy = s.y - 14 - (idx % 3) * 4;
            var bad = !!conflicts[String(c.id)];
            ctx.fillStyle = bad ? 'rgba(239,68,68,.92)' : 'rgba(37,99,235,.88)';
            ctx.beginPath();
            ctx.arc(gx, gy, 9, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = 'rgba(255,255,255,.75)';
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.fillStyle = '#fff';
            var glyph = CONSTRAINT_GLYPHS[c.type] || '?';
            ctx.fillText(glyph, gx, gy + 0.5);
            var v = constraintValue(c);
            if (isNum(v) && ['distance', 'angle', 'radius', 'diameter']
                .indexOf(c.type) >= 0) {
              ctx.fillStyle = bad ? '#fca5a5' : '#bfdbfe';
              ctx.font = '11px sans-serif';
              var label = c.type === 'angle' ?
                fmt(Math.abs(v) > Math.PI * 2 ? v : rad2deg(v), 1) + '°' :
                (c.type === 'radius' ? 'R' + fmtLen(v) :
                  (c.type === 'diameter' ? 'Ø' + fmtLen(v) : fmtLen(v)));
              ctx.fillText(label, gx, gy - 15);
              ctx.font = 'bold 11px sans-serif';
            }
          });
          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
        }
        function drawArrow(x, y, ang, color) {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x - 9 * Math.cos(ang - 0.42), y - 9 * Math.sin(ang - 0.42));
          ctx.lineTo(x - 9 * Math.cos(ang + 0.42), y - 9 * Math.sin(ang + 0.42));
          ctx.closePath();
          ctx.fill();
        }
        function drawDimensions() {
          if (!S.showDims) return;
          ctx.font = '12px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          S.dimensions.forEach(function (dim) {
            var value = measureDimension(S.sketch, dim);
            var label = formatDimension(S.sketch, dim, value);
            var color = '#facc15';
            ctx.strokeStyle = color;
            ctx.fillStyle = color;
            ctx.lineWidth = 1;
            if (dim.kind === 'distance' && dim.p1 != null && dim.p2 != null) {
              var a = resolvePt(S.sketch, dim.p1);
              var b = resolvePt(S.sketch, dim.p2);
              if (!a || !b) return;
              var sa = worldToScreen(a.x, a.y);
              var sb = worldToScreen(b.x, b.y);
              var ang = Math.atan2(sb.y - sa.y, sb.x - sa.x);
              var nx = -Math.sin(ang) * 22, ny = Math.cos(ang) * 22;
              ctx.beginPath();
              ctx.moveTo(sa.x, sa.y);
              ctx.lineTo(sa.x + nx * 1.25, sa.y + ny * 1.25);
              ctx.moveTo(sb.x, sb.y);
              ctx.lineTo(sb.x + nx * 1.25, sb.y + ny * 1.25);
              ctx.moveTo(sa.x + nx, sa.y + ny);
              ctx.lineTo(sb.x + nx, sb.y + ny);
              ctx.stroke();
              drawArrow(sa.x + nx, sa.y + ny, ang + Math.PI, color);
              drawArrow(sb.x + nx, sb.y + ny, ang, color);
              ctx.fillText(label, (sa.x + sb.x) / 2 + nx, (sa.y + sb.y) / 2 + ny - 9);
            } else if (dim.entityId != null) {
              var ent = null;
              entsOf(S.sketch).forEach(function (e) {
                if (String(e.id) === String(dim.entityId)) ent = e;
              });
              if (!ent) return;
              var box = entBBox(S.sketch, ent);
              if (!box) return;
              var g = circleGeom(S.sketch, ent);
              if ((dim.kind === 'radius' || dim.kind === 'diameter') && g) {
                var c = worldToScreen(g.c.x, g.c.y);
                var edge = worldToScreen(g.c.x + g.r * 0.7071, g.c.y + g.r * 0.7071);
                ctx.beginPath();
                ctx.moveTo(dim.kind === 'diameter' ?
                  worldToScreen(g.c.x - g.r * 0.7071, g.c.y - g.r * 0.7071).x : c.x,
                  dim.kind === 'diameter' ?
                  worldToScreen(g.c.x - g.r * 0.7071, g.c.y - g.r * 0.7071).y : c.y);
                ctx.lineTo(edge.x, edge.y);
                ctx.stroke();
                drawArrow(edge.x, edge.y, Math.atan2(edge.y - c.y, edge.x - c.x), color);
                ctx.fillText(label, edge.x + 16, edge.y - 10);
              } else {
                var mid = worldToScreen((box.minX + box.maxX) / 2, box.maxY);
                ctx.fillText(label, mid.x, mid.y - 12);
              }
            }
          });
          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
        }
        function drawDraft() {
          var d = S.draft;
          if (!d) return;
          var cur = { x: S.snap.x, y: S.snap.y };
          ctx.strokeStyle = '#facc15';
          ctx.fillStyle = '#facc15';
          ctx.lineWidth = 1.8;
          ctx.setLineDash([6, 4]);
          ctx.font = '12px sans-serif';
          function seg(a, b) {
            var sa = worldToScreen(a.x, a.y);
            var sb = worldToScreen(b.x, b.y);
            ctx.beginPath();
            ctx.moveTo(sa.x, sa.y);
            ctx.lineTo(sb.x, sb.y);
            ctx.stroke();
          }
          function labelAt(p, text) {
            var s = worldToScreen(p.x, p.y);
            ctx.fillText(text, s.x + 10, s.y - 10);
          }
          if (d.kind === 'line' || d.kind === 'polyline') {
            var pts = d.points;
            for (var i = 0; i + 1 < pts.length; i++) seg(pts[i], pts[i + 1]);
            if (pts.length) {
              seg(pts[pts.length - 1], cur);
              var last = pts[pts.length - 1];
              labelAt(cur, fmtLen(distPt(last, cur)) + ' ∠' +
                fmt(rad2deg(angleOf(last.x, last.y, cur.x, cur.y)), 1) + '°');
            }
            pts.forEach(function (p) {
              var s = worldToScreen(p.x, p.y);
              ctx.beginPath();
              ctx.arc(s.x, s.y, 4, 0, Math.PI * 2);
              ctx.fill();
            });
          } else if (d.kind === 'circle') {
            var c = worldToScreen(d.center.x, d.center.y);
            var r = distPt(d.center, cur);
            ctx.beginPath();
            ctx.arc(c.x, c.y, r * S.view.scale, 0, Math.PI * 2);
            ctx.stroke();
            seg(d.center, cur);
            labelAt(cur, 'R' + fmtLen(r) + ' Ø' + fmtLen(r * 2));
          } else if (d.kind === 'arc') {
            var ac = worldToScreen(d.center.x, d.center.y);
            if (!d.start) {
              seg(d.center, cur);
              labelAt(cur, 'R' + fmtLen(distPt(d.center, cur)));
            } else {
              var radius = distPt(d.center, d.start);
              var a1 = angleOf(d.center.x, d.center.y, d.start.x, d.start.y);
              var a2 = angleOf(d.center.x, d.center.y, cur.x, cur.y);
              ctx.beginPath();
              ctx.arc(ac.x, ac.y, radius * S.view.scale, -a1, -a2, true);
              ctx.stroke();
              seg(d.center, d.start);
              seg(d.center, { x: d.center.x + radius * Math.cos(a2),
                y: d.center.y + radius * Math.sin(a2) });
              labelAt(cur, 'R' + fmtLen(radius) + ' ' +
                fmt(rad2deg(arcSweep(a1, a2)), 1) + '°');
            }
          } else if (d.kind === 'rectangle') {
            var a = worldToScreen(d.corner.x, d.corner.y);
            var b = worldToScreen(cur.x, cur.y);
            ctx.beginPath();
            ctx.rect(Math.min(a.x, b.x), Math.min(a.y, b.y),
              Math.abs(b.x - a.x), Math.abs(b.y - a.y));
            ctx.stroke();
            labelAt(cur, fmtLen(Math.abs(cur.x - d.corner.x)) + ' × ' +
              fmtLen(Math.abs(cur.y - d.corner.y)));
          }
          ctx.setLineDash([]);
        }
        function drawSnapMarker() {
          if (!S.snapOn || !S.snap || S.snap.kind === 'free') return;
          var s = worldToScreen(S.snap.x, S.snap.y);
          ctx.strokeStyle = '#22c55e';
          ctx.lineWidth = 2;
          ctx.beginPath();
          if (S.snap.kind === 'endpoint') {
            ctx.rect(s.x - 7, s.y - 7, 14, 14);
          } else if (S.snap.kind === 'center') {
            ctx.arc(s.x, s.y, 8, 0, Math.PI * 2);
          } else if (S.snap.kind === 'midpoint') {
            ctx.moveTo(s.x, s.y - 8);
            ctx.lineTo(s.x + 8, s.y + 6);
            ctx.lineTo(s.x - 8, s.y + 6);
            ctx.closePath();
          } else if (S.snap.kind === 'intersection') {
            ctx.moveTo(s.x - 7, s.y - 7);
            ctx.lineTo(s.x + 7, s.y + 7);
            ctx.moveTo(s.x + 7, s.y - 7);
            ctx.lineTo(s.x - 7, s.y + 7);
          } else {
            ctx.moveTo(s.x - 8, s.y);
            ctx.lineTo(s.x + 8, s.y);
            ctx.moveTo(s.x, s.y - 8);
            ctx.lineTo(s.x, s.y + 8);
          }
          ctx.stroke();
          var label = SNAP_LABELS[S.snap.kind];
          if (label) {
            ctx.fillStyle = '#86efac';
            ctx.font = '11px sans-serif';
            ctx.fillText(label, s.x + 11, s.y + 14);
          }
        }
        function drawBoxSelect() {
          if (!S.box) return;
          var a = worldToScreen(S.box.x1, S.box.y1);
          var b = worldToScreen(S.box.x2, S.box.y2);
          ctx.fillStyle = 'rgba(37,99,235,.18)';
          ctx.strokeStyle = '#60a5fa';
          ctx.lineWidth = 1;
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.rect(Math.min(a.x, b.x), Math.min(a.y, b.y),
            Math.abs(b.x - a.x), Math.abs(b.y - a.y));
          ctx.fill();
          ctx.stroke();
          ctx.setLineDash([]);
        }
        function draw() {
          var w = canvasCssW(), h = canvasCssH();
          drawGrid(w, h);
          drawEntities();
          drawDimensions();
          drawConstraints();
          drawPoints();
          drawDraft();
          drawBoxSelect();
          drawSnapMarker();
          updateOverlay();
        }
        function updateOverlay() {
          var snapText = S.snap && S.snap.kind !== 'free' ?
            '　吸附：' + (SNAP_LABELS[S.snap.kind] || S.snap.kind) : '';
          overlay.textContent = '游標 (' + fmt(S.cursor.x) + ', ' + fmt(S.cursor.y) +
            ')　縮放 ' + fmt(S.view.scale, 2) + ' px/單位' + snapText +
            '　' + toolHint(S.tool);
          var ents = entsOf(S.sketch).length;
          var cons = consOf(S.sketch).length;
          var solverText = '';
          if (S.solver) {
            solverText = S.solver.ok ? '求解 ✓' :
              '衝突 ' + S.solver.conflicts.length;
            if (S.solver.dofEstimate != null) {
              solverText += '　自由度(示意) ' + S.solver.dofEstimate;
            }
          }
          overlay2.textContent = '圖元 ' + ents + '　端點 ' + ptsOf(S.sketch).length +
            '　約束 ' + cons + (solverText ? '　' + solverText : '');
          footerStat.textContent = '選取：圖元 ' + selEntIds().length +
            '、端點 ' + selPtIds().length +
            '　作用圖層：' + ((layerById(S.sketch, S.activeLayerId) || {}).name || '—') +
            (S.dirty ? '　● 未儲存' : '　✓ 已儲存');
        }

        /* ---------------- hit testing ---------------- */
        function pickPoint(x, y, tolPx) {
          var tol = (tolPx || 9) / S.view.scale;
          var best = null, bestD = tol;
          ptsOf(S.sketch).forEach(function (p) {
            if (!p || !isNum(p.x)) return;
            var d = dist(x, y, p.x, p.y);
            if (d <= bestD) { bestD = d; best = p; }
          });
          return best;
        }
        function pickEntity(x, y, tolPx) {
          var tol = (tolPx || 8) / S.view.scale;
          var best = null, bestD = tol;
          entsOf(S.sketch).forEach(function (e) {
            if (!entVisible(S.sketch, e)) return;
            var d = distToEnt(S.sketch, e, x, y);
            if (d <= bestD) { bestD = d; best = e; }
          });
          return best;
        }
        function applyOrtho(from, to, shiftKey) {
          if (!from || !(S.ortho || shiftKey)) return to;
          var dx = Math.abs(to.x - from.x);
          var dy = Math.abs(to.y - from.y);
          if (dx >= dy) return { x: to.x, y: from.y, kind: to.kind };
          return { x: from.x, y: to.y, kind: to.kind };
        }
        function draftAnchor() {
          var d = S.draft;
          if (!d) return null;
          if (d.kind === 'line' || d.kind === 'polyline') {
            return d.points[d.points.length - 1] || null;
          }
          if (d.kind === 'circle' || d.kind === 'arc') return d.center;
          if (d.kind === 'rectangle') return d.corner;
          return null;
        }
        function updateCursor(ev) {
          var rect = canvas.getBoundingClientRect();
          var sx = ev.clientX - rect.left;
          var sy = ev.clientY - rect.top;
          var world = screenToWorld(sx, sy);
          S.cursor = world;
          var tol = 11 / S.view.scale;
          S.snap = snapAt(S.sketch, world.x, world.y, tol,
            S.gridSize, S.snapOn);
          var anchor = draftAnchor();
          if (anchor && S.snap.kind === 'free') {
            var o = applyOrtho(anchor, S.snap, ev.shiftKey);
            S.snap = { x: o.x, y: o.y, kind: 'free' };
          }
          return { sx: sx, sy: sy, world: world };
        }
        function ensurePointAt(snap) {
          if (snap.pointId != null) {
            var existing = resolvePt(S.sketch, snap.pointId);
            if (existing) return existing;
          }
          var near = pickPoint(snap.x, snap.y, 4);
          if (near && dist(near.x, near.y, snap.x, snap.y) < 1e-6) return near;
          return addPointA(S.sketch, snap.x, snap.y);
        }
        function tagNewEntity(e) {
          if (!e) return e;
          e.layerId = S.activeLayerId;
          var layer = layerById(S.sketch, S.activeLayerId);
          if (layer) e.layer = layer.id;
          if (S.construction) e.construction = true;
          if (Array.isArray(e._rectGroup)) {
            var byId = {};
            entsOf(S.sketch).forEach(function (x) { byId[String(x.id)] = x; });
            e._rectGroup.forEach(function (id) {
              var line = byId[String(id)];
              if (line) {
                line.layerId = S.activeLayerId;
                line.layer = S.activeLayerId;
                if (S.construction) line.construction = true;
              }
            });
          }
          return e;
        }

        /* ---------------- tool commits ---------------- */
        function finishDraft(commit) {
          var d = S.draft;
          S.draft = null;
          if (!d || !commit) { draw(); return; }
          if (d.kind === 'polyline' && d.points.length >= 2) {
            pushUndo();
            var pts = d.points.map(function (p) { return ensurePointAt(p); });
            var e = tagNewEntity(addPolylineA(S.sketch, pts, !!d.closed));
            selectEntity(e, false);
            markChanged(true);
            setStatus('已建立折線（' + pts.length + ' 頂點' +
              (d.closed ? '，封閉' : '') + '）');
          } else {
            draw();
          }
        }
        function toolClick(snap, ev) {
          var additive = ev.shiftKey;
          if (S.tool === 'select') {
            var p = pickPoint(snap.x, snap.y, 10);
            var e = p ? null : pickEntity(snap.x, snap.y, 9);
            if (p) {
              if (additive && S.selPts[String(p.id)]) {
                delete S.selPts[String(p.id)];
              } else {
                selectPoint(p, additive);
              }
              refreshPanels();
              draw();
              return 'point';
            }
            if (e) {
              if (additive && S.selEnt[String(e.id)]) {
                delete S.selEnt[String(e.id)];
              } else {
                selectEntity(e, additive);
              }
              refreshPanels();
              draw();
              return 'entity';
            }
            if (!additive) {
              clearSelection();
              refreshPanels();
            }
            return 'empty';
          }
          if (S.tool === 'delete') {
            var dp = pickPoint(snap.x, snap.y, 10);
            var de = pickEntity(snap.x, snap.y, 9);
            if (de) {
              pushUndo();
              removeEntityA(S.sketch, de);
              delete S.selEnt[String(de.id)];
              S.dimensions = S.dimensions.filter(function (dim) {
                return String(dim.entityId) !== String(de.id);
              });
              markChanged(true);
              setStatus('已刪除 ' + entLabel(S.sketch, de));
            } else if (dp) {
              pushUndo();
              deletePoint(dp);
              markChanged(true);
              setStatus('已刪除端點 ' + dp.id);
            }
            return 'delete';
          }
          if (S.tool === 'dimension') {
            dimensionClick(snap);
            return 'dimension';
          }
          if (S.tool === 'line') {
            if (!S.draft) {
              S.draft = { kind: 'line', points: [{ x: snap.x, y: snap.y, pointId: snap.pointId }] };
              draw();
              return 'draft';
            }
            var first = S.draft.points[0];
            var last = S.draft.points[S.draft.points.length - 1];
            var closing = S.draft.points.length >= 2 &&
              dist(snap.x, snap.y, first.x, first.y) <= 10 / S.view.scale;
            var target = closing ? first : snap;
            if (dist(last.x, last.y, target.x, target.y) < 1e-9) return 'draft';
            pushUndo();
            var pa = ensurePointAt(last);
            var pb = ensurePointAt(target);
            var line = tagNewEntity(addLineA(S.sketch, pa, pb));
            selectEntity(line, false);
            if (closing) {
              S.draft = null;
              setStatus('已封閉線段鏈');
            } else {
              S.draft.points.push({ x: snap.x, y: snap.y, pointId: snap.pointId });
            }
            markChanged(true);
            return 'draft';
          }
          if (S.tool === 'polyline') {
            if (!S.draft) {
              S.draft = { kind: 'polyline', points: [{ x: snap.x, y: snap.y, pointId: snap.pointId }] };
              draw();
              return 'draft';
            }
            var pfirst = S.draft.points[0];
            if (S.draft.points.length >= 3 &&
                dist(snap.x, snap.y, pfirst.x, pfirst.y) <= 10 / S.view.scale) {
              S.draft.closed = true;
              finishDraft(true);
              return 'draft';
            }
            S.draft.points.push({ x: snap.x, y: snap.y, pointId: snap.pointId });
            draw();
            return 'draft';
          }
          if (S.tool === 'circle') {
            if (!S.draft) {
              S.draft = { kind: 'circle',
                center: { x: snap.x, y: snap.y, pointId: snap.pointId } };
              draw();
              return 'draft';
            }
            var radius = dist(S.draft.center.x, S.draft.center.y, snap.x, snap.y);
            if (radius < 1e-6) return 'draft';
            pushUndo();
            var center = ensurePointAt(S.draft.center);
            var circle = tagNewEntity(addCircleA(S.sketch, center, radius));
            S.draft = null;
            selectEntity(circle, false);
            markChanged(true);
            setStatus('已建立圓 R' + fmtLen(radius));
            return 'draft';
          }
          if (S.tool === 'arc') {
            if (!S.draft) {
              S.draft = { kind: 'arc',
                center: { x: snap.x, y: snap.y, pointId: snap.pointId },
                start: null };
              draw();
              return 'draft';
            }
            if (!S.draft.start) {
              if (dist(S.draft.center.x, S.draft.center.y, snap.x, snap.y) < 1e-6) {
                return 'draft';
              }
              S.draft.start = { x: snap.x, y: snap.y };
              draw();
              return 'draft';
            }
            var ar = dist(S.draft.center.x, S.draft.center.y,
              S.draft.start.x, S.draft.start.y);
            var a1 = angleOf(S.draft.center.x, S.draft.center.y,
              S.draft.start.x, S.draft.start.y);
            var a2 = angleOf(S.draft.center.x, S.draft.center.y, snap.x, snap.y);
            pushUndo();
            var acenter = ensurePointAt(S.draft.center);
            var arc = tagNewEntity(addArcA(S.sketch, acenter, ar, a1, a2));
            S.draft = null;
            selectEntity(arc, false);
            markChanged(true);
            setStatus('已建立圓弧 R' + fmtLen(ar));
            return 'draft';
          }
          if (S.tool === 'rectangle') {
            if (!S.draft) {
              S.draft = { kind: 'rectangle',
                corner: { x: snap.x, y: snap.y, pointId: snap.pointId } };
              draw();
              return 'draft';
            }
            if (Math.abs(snap.x - S.draft.corner.x) < 1e-6 ||
                Math.abs(snap.y - S.draft.corner.y) < 1e-6) return 'draft';
            pushUndo();
            var ca = ensurePointAt(S.draft.corner);
            var cb = ensurePointAt(snap);
            var rectEnt = tagNewEntity(addRectangleA(S.sketch, ca, cb));
            S.draft = null;
            selectEntity(rectEnt, false);
            markChanged(true);
            setStatus('已建立矩形 ' +
              fmtLen(Math.abs(cb.x - ca.x)) + ' × ' + fmtLen(Math.abs(cb.y - ca.y)));
            return 'draft';
          }
          return 'none';
        }
        function dimensionClick(snap) {
          var p = pickPoint(snap.x, snap.y, 10);
          if (p) {
            if (!S.draft || S.draft.kind !== 'dimension') {
              S.draft = { kind: 'dimension', p1: p.id };
              selectPoint(p, false);
              setStatus('標註：再點第二個端點');
              draw();
              return;
            }
            if (String(S.draft.p1) === String(p.id)) return;
            pushUndo();
            S.dimensions.push({ id: uid('dim'), kind: 'distance',
              p1: S.draft.p1, p2: p.id });
            S.draft = null;
            markChanged(false);
            setStatus('已加距離標註');
            return;
          }
          var e = pickEntity(snap.x, snap.y, 9);
          if (!e) return;
          var t = entType(e);
          var kind = 'length';
          if (t === 'circle' || t === 'arc') kind = evAltKey ? 'diameter' : 'radius';
          pushUndo();
          S.dimensions.push({ id: uid('dim'), kind: kind, entityId: e.id });
          selectEntity(e, false);
          markChanged(false);
          setStatus('已加' + (kind === 'radius' ? '半徑' :
            kind === 'diameter' ? '直徑' : '長度') + '標註（Alt+點圓 = 直徑）');
        }
        var evAltKey = false;
        function deletePoint(p) {
          var ents = entsOf(S.sketch);
          for (var i = ents.length - 1; i >= 0; i--) {
            var defs = entDefiningPoints(S.sketch, ents[i]);
            var uses = defs.some(function (q) {
              return String(q.id) === String(p.id);
            });
            if (entType(ents[i]) === 'polyline') {
              uses = uses || polyPts(S.sketch, ents[i]).some(function (q) {
                return String(q.id) === String(p.id);
              });
            }
            if (uses) removeEntityA(S.sketch, ents[i]);
          }
          removePtFromSketch(S.sketch, p.id);
          delete S.selPts[String(p.id)];
        }
        function deleteSelection() {
          var ents = selEntities();
          var pts = selPoints();
          if (!ents.length && !pts.length) {
            setStatus('沒有選取任何圖元', true);
            return;
          }
          pushUndo();
          ents.forEach(function (e) { removeEntityA(S.sketch, e); });
          pts.forEach(function (p) { deletePoint(p); });
          clearSelection();
          markChanged(true);
          setStatus('已刪除選取項目');
        }
        function duplicateSelection() {
          var ents = selEntities();
          if (!ents.length) {
            setStatus('先選取要複製的圖元', true);
            return;
          }
          pushUndo();
          var offset = Math.max(S.gridSize, 10);
          var newIds = [];
          ents.forEach(function (e) {
            var clone = deepClone(e);
            if (!clone) return;
            clone.id = uid('e');
            var ptClone = {};
            entDefiningPoints(S.sketch, e).forEach(function (p) {
              if (p.id != null && !ptClone[String(p.id)]) {
                var np = addPointA(S.sketch, p.x + offset, p.y + offset);
                ptClone[String(p.id)] = np.id;
              }
            });
            if (entType(e) === 'polyline') {
              polyPts(S.sketch, e).forEach(function (p) {
                if (p.id != null && !ptClone[String(p.id)]) {
                  var np2 = addPointA(S.sketch, p.x + offset, p.y + offset);
                  ptClone[String(p.id)] = np2.id;
                }
              });
              if (Array.isArray(clone.points)) {
                clone.points = clone.points.map(function (r) {
                  return ptClone[String(r)] || r;
                });
              }
            }
            ['p1', 'p2', 'center', 'a', 'b'].forEach(function (k) {
              if (clone[k] != null && ptClone[String(clone[k])]) {
                clone[k] = ptClone[String(clone[k])];
              }
            });
            if (isNum(clone.cx)) clone.cx += offset;
            if (isNum(clone.cy)) clone.cy += offset;
            if (isNum(clone.x) && entType(e) !== 'point') clone.x += offset;
            if (isNum(clone.y) && entType(e) !== 'point') clone.y += offset;
            addEntToSketch(S.sketch, clone);
            newIds.push(clone.id);
          });
          clearSelection();
          newIds.forEach(function (id) { S.selEnt[String(id)] = true; });
          markChanged(true);
          setStatus('已複製 ' + newIds.length + ' 個圖元（偏移 ' + offset + '）');
        }

        /* ---------------- pointer interaction ---------------- */
        canvas.tabIndex = 0;
        canvas.addEventListener('contextmenu', function (ev) {
          ev.preventDefault();
          if (S.draft) finishDraft(S.draft.kind === 'polyline');
        });
        canvas.addEventListener('wheel', function (ev) {
          ev.preventDefault();
          var rect = canvas.getBoundingClientRect();
          var factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
          zoomAt(ev.clientX - rect.left, ev.clientY - rect.top, factor);
        }, { passive: false });
        canvas.addEventListener('pointerdown', function (ev) {
          canvas.focus && canvas.focus();
          evAltKey = !!ev.altKey;
          var pos = updateCursor(ev);
          canvas.setPointerCapture && canvas.setPointerCapture(ev.pointerId);
          S.pointers[ev.pointerId] = { x: ev.clientX, y: ev.clientY };
          var pointerIds = Object.keys(S.pointers);
          if (pointerIds.length === 2) {
            var arr = pointerIds.map(function (id) { return S.pointers[id]; });
            S.pinch = {
              d: dist(arr[0].x, arr[0].y, arr[1].x, arr[1].y),
              scale: S.view.scale,
              cx: (arr[0].x + arr[1].x) / 2,
              cy: (arr[0].y + arr[1].y) / 2
            };
            S.drag = null;
            S.pan = null;
            return;
          }
          if (ev.button === 1 || ev.button === 2 || S.spaceDown) {
            S.pan = { sx: pos.sx, sy: pos.sy, ox: S.view.ox, oy: S.view.oy };
            canvas.style.cursor = 'grabbing';
            return;
          }
          if (ev.button !== 0) return;
          if (S.tool === 'select') {
            var p = pickPoint(S.snap.x, S.snap.y, 11);
            if (p && !ev.shiftKey) {
              selectPoint(p, false);
              pushUndo();
              S.drag = { kind: 'point', point: p, moved: false };
              refreshPanels();
              draw();
              return;
            }
            var e = pickEntity(S.snap.x, S.snap.y, 9);
            if (e && !ev.shiftKey &&
                S.selEnt[String(e.id)]) {
              pushUndo();
              var defs = entDefiningPoints(S.sketch, e);
              if (entType(e) === 'polyline') defs = polyPts(S.sketch, e);
              S.drag = {
                kind: 'entity', entity: e, moved: false,
                startX: S.cursor.x, startY: S.cursor.y,
                orig: defs.filter(function (q) { return q.id != null; })
                  .map(function (q) { return { p: q, x: q.x, y: q.y }; })
              };
              return;
            }
            var result = toolClick(S.snap, ev);
            if (result === 'empty') {
              S.box = { x1: S.cursor.x, y1: S.cursor.y,
                x2: S.cursor.x, y2: S.cursor.y, additive: ev.shiftKey };
            }
            return;
          }
          toolClick(S.snap, ev);
        });
        canvas.addEventListener('pointermove', function (ev) {
          if (S.pointers[ev.pointerId]) {
            S.pointers[ev.pointerId] = { x: ev.clientX, y: ev.clientY };
          }
          var pos = updateCursor(ev);
          if (S.pinch && Object.keys(S.pointers).length === 2) {
            var arr = Object.keys(S.pointers).map(function (id) {
              return S.pointers[id];
            });
            var d = dist(arr[0].x, arr[0].y, arr[1].x, arr[1].y);
            var rect = canvas.getBoundingClientRect();
            var cx = (arr[0].x + arr[1].x) / 2 - rect.left;
            var cy = (arr[0].y + arr[1].y) / 2 - rect.top;
            if (S.pinch.d > 0) {
              var target = clamp(S.pinch.scale * d / S.pinch.d, 0.05, 200);
              zoomAt(cx, cy, target / S.view.scale);
            }
            return;
          }
          if (S.pan) {
            S.view.ox = S.pan.ox + (pos.sx - S.pan.sx);
            S.view.oy = S.pan.oy + (pos.sy - S.pan.sy);
            draw();
            return;
          }
          if (S.drag && S.drag.kind === 'point') {
            var target = S.snap;
            if (target.pointId != null &&
                String(target.pointId) === String(S.drag.point.id)) {
              target = { x: S.cursor.x, y: S.cursor.y, kind: 'free' };
            }
            movePointA(S.sketch, S.drag.point, target.x, target.y);
            S.drag.moved = true;
            var now = Date.now();
            if (now - S.lastSolveAt > 16) {
              S.lastSolveAt = now;
              runSolve(false);
            }
            draw();
            return;
          }
          if (S.drag && S.drag.kind === 'entity') {
            var dx = S.cursor.x - S.drag.startX;
            var dy = S.cursor.y - S.drag.startY;
            if (S.snapOn && S.gridSize > 0 && !ev.altKey) {
              dx = Math.round(dx / S.gridSize) * S.gridSize;
              dy = Math.round(dy / S.gridSize) * S.gridSize;
            }
            S.drag.orig.forEach(function (o) {
              movePointA(S.sketch, o.p, o.x + dx, o.y + dy);
            });
            S.drag.moved = true;
            runSolve(false);
            draw();
            return;
          }
          if (S.box) {
            S.box.x2 = S.cursor.x;
            S.box.y2 = S.cursor.y;
            draw();
            return;
          }
          S.hoverPt = pickPoint(S.cursor.x, S.cursor.y, 10);
          S.hoverEnt = S.hoverPt ? null :
            pickEntity(S.cursor.x, S.cursor.y, 8);
          draw();
        });
        function endPointer(ev) {
          delete S.pointers[ev.pointerId];
          if (Object.keys(S.pointers).length < 2) S.pinch = null;
          if (S.pan) {
            S.pan = null;
            canvas.style.cursor = S.tool === 'select' ? 'default' : 'crosshair';
          }
          if (S.drag) {
            var wasMoved = S.drag.moved;
            S.drag = null;
            if (!wasMoved) {
              /* Click without drag: drop the speculative undo entry. */
              S.undoStack.pop();
              updateUndoBtns();
            } else {
              runSolve(false);
              refreshPanels();
            }
            draw();
          }
          if (S.box) {
            var box = S.box;
            S.box = null;
            var minX = Math.min(box.x1, box.x2);
            var maxX = Math.max(box.x1, box.x2);
            var minY = Math.min(box.y1, box.y2);
            var maxY = Math.max(box.y1, box.y2);
            if (maxX - minX > 1 / S.view.scale &&
                maxY - minY > 1 / S.view.scale) {
              if (!box.additive) clearSelection();
              entsOf(S.sketch).forEach(function (e) {
                if (!entVisible(S.sketch, e)) return;
                var b = entBBox(S.sketch, e);
                if (b && b.minX >= minX && b.maxX <= maxX &&
                    b.minY >= minY && b.maxY <= maxY) {
                  S.selEnt[String(e.id)] = true;
                }
              });
              ptsOf(S.sketch).forEach(function (p) {
                if (p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY) {
                  S.selPts[String(p.id)] = true;
                }
              });
              setStatus('框選：圖元 ' + selEntIds().length +
                '、端點 ' + selPtIds().length);
              refreshPanels();
            }
            draw();
          }
        }
        canvas.addEventListener('pointerup', endPointer);
        canvas.addEventListener('pointercancel', endPointer);
        canvas.addEventListener('pointerleave', function () {
          S.hoverEnt = null;
          S.hoverPt = null;
          draw();
        });
        canvas.addEventListener('dblclick', function () {
          if (S.draft) finishDraft(S.draft.kind === 'polyline');
        });

        /* ---------------- keyboard ---------------- */
        function onKeyDown(ev) {
          var tag = (ev.target && ev.target.tagName) || '';
          if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
          if (!root.isConnected) return;
          var key = ev.key;
          if (key === ' ') {
            S.spaceDown = true;
            canvas.style.cursor = 'grab';
            ev.preventDefault();
            return;
          }
          if ((ev.ctrlKey || ev.metaKey) && key.toLowerCase() === 'z') {
            ev.preventDefault();
            if (ev.shiftKey) doRedo(); else doUndo();
            return;
          }
          if ((ev.ctrlKey || ev.metaKey) && key.toLowerCase() === 'y') {
            ev.preventDefault();
            doRedo();
            return;
          }
          if ((ev.ctrlKey || ev.metaKey) && key.toLowerCase() === 's') {
            ev.preventDefault();
            saveToVfs();
            return;
          }
          if ((ev.ctrlKey || ev.metaKey) && key.toLowerCase() === 'd') {
            ev.preventDefault();
            duplicateSelection();
            return;
          }
          if (key === 'Escape') {
            if (S.draft) finishDraft(false);
            else { clearSelection(); refreshPanels(); draw(); }
            return;
          }
          if (key === 'Enter') {
            if (S.draft) finishDraft(S.draft.kind === 'polyline');
            return;
          }
          if (key === 'Delete' || key === 'Backspace') {
            ev.preventDefault();
            deleteSelection();
            return;
          }
          if (key.indexOf('Arrow') === 0) {
            ev.preventDefault();
            nudgeSelection(key, ev.shiftKey ? S.gridSize : 1);
            return;
          }
          var upper = key.toUpperCase();
          for (var i = 0; i < TOOLS.length; i++) {
            if (TOOLS[i].key === upper && !ev.ctrlKey && !ev.metaKey) {
              setTool(TOOLS[i].id);
              return;
            }
          }
          if (upper === 'G') { S.showGrid = !S.showGrid; draw(); }
          if (upper === 'F') fitView();
        }
        function onKeyUp(ev) {
          if (ev.key === ' ') {
            S.spaceDown = false;
            canvas.style.cursor = S.tool === 'select' ? 'default' : 'crosshair';
          }
        }
        function nudgeSelection(key, step) {
          var pts = selPoints();
          selEntities().forEach(function (e) {
            entDefiningPoints(S.sketch, e).forEach(function (p) {
              if (pts.indexOf(p) < 0) pts.push(p);
            });
          });
          if (!pts.length) return;
          pushUndo();
          var dx = key === 'ArrowRight' ? step : key === 'ArrowLeft' ? -step : 0;
          var dy = key === 'ArrowUp' ? step : key === 'ArrowDown' ? -step : 0;
          pts.forEach(function (p) {
            if (p.id != null) movePointA(S.sketch, p, p.x + dx, p.y + dy);
          });
          markChanged(true);
        }
        document.addEventListener('keydown', onKeyDown);
        document.addEventListener('keyup', onKeyUp);

        /* ---------------- constraints UI ---------------- */
        function selectionForConstraint() {
          return { entities: selEntities(), points: selPoints() };
        }
        function applyConstraint(type) {
          var sel = selectionForConstraint();
          var ents = sel.entities;
          var pts = sel.points;
          var lines = ents.filter(function (e) { return entType(e) === 'line'; });
          var curves = ents.filter(function (e) {
            return entType(e) === 'circle' || entType(e) === 'arc';
          });
          function fail(msg) { setStatus(msg, true); }
          function commit(con, msg) {
            pushUndo();
            addConstraintA(S.sketch, con);
            runSolve(false);
            refreshPanels();
            draw();
            if (S.solver && !S.solver.ok) {
              setStatus('已加約束，但求解有衝突（紅色標示）', true);
            } else {
              setStatus(msg || ('已加「' + CONSTRAINT_LABELS[type] + '」約束'));
            }
          }
          function askValue(label, initial, cb) {
            showPrompt(label, fmt(initial, 3), function (v) {
              var parsed = parseFloat(v);
              if (!isNum(parsed)) { fail('數值無效'); return; }
              cb(parsed);
            });
          }
          switch (type) {
            case 'coincident':
              if (pts.length < 2) return fail('重合：請 Shift 選取兩個端點');
              commit({ type: type, points: [pts[0].id, pts[1].id], entities: [] });
              break;
            case 'horizontal':
            case 'vertical':
              if (lines.length >= 1) {
                commit({ type: type, points: [], entities: [lines[0].id] });
              } else if (pts.length >= 2) {
                commit({ type: type, points: [pts[0].id, pts[1].id], entities: [] });
              } else return fail(CONSTRAINT_LABELS[type] + '：選一條直線或兩個端點');
              break;
            case 'parallel':
            case 'perpendicular':
              if (lines.length < 2) return fail(CONSTRAINT_LABELS[type] + '：Shift 選取兩條直線');
              commit({ type: type, points: [],
                entities: [lines[0].id, lines[1].id] });
              break;
            case 'equalLength':
              if (ents.length < 2) return fail('等長：Shift 選取兩個圖元');
              commit({ type: type, points: [],
                entities: [ents[0].id, ents[1].id] });
              break;
            case 'tangent':
              if (ents.length < 2) return fail('相切：Shift 選取圓/弧與直線或另一圓');
              commit({ type: type, points: [],
                entities: [ents[0].id, ents[1].id] });
              break;
            case 'pointOnLine':
              if (pts.length < 1 || lines.length < 1) {
                return fail('點在線上：選一個端點 + 一條直線（Shift 多選）');
              }
              commit({ type: type, points: [pts[0].id],
                entities: [lines[0].id] });
              break;
            case 'fixed': {
              var targetPts = pts.slice();
              if (!targetPts.length && ents.length) {
                targetPts = entDefiningPoints(S.sketch, ents[0])
                  .filter(function (p) { return p.id != null; });
              }
              if (!targetPts.length) return fail('固定：選一個端點或圖元');
              targetPts.forEach(function (p) {
                p.fixed = true;
                commit({ type: type, points: [p.id], entities: [],
                  x: p.x, y: p.y });
              });
              break;
            }
            case 'distance': {
              var a = null, b = null;
              if (pts.length >= 2) { a = pts[0]; b = pts[1]; }
              else if (lines.length >= 1) {
                var ends = lineEnds(S.sketch, lines[0]);
                if (ends) { a = ends[0]; b = ends[1]; }
              }
              if (!a || !b) return fail('距離：選兩個端點或一條直線');
              askValue('距離約束數值', distPt(a, b), function (v) {
                commit({ type: type, points: [a.id, b.id],
                  entities: lines.length ? [lines[0].id] : [], value: Math.abs(v) });
              });
              break;
            }
            case 'angle': {
              if (lines.length >= 2) {
                var e1 = lineEnds(S.sketch, lines[0]);
                var e2 = lineEnds(S.sketch, lines[1]);
                var cur = 0;
                if (e1 && e2) {
                  cur = rad2deg(angleDiff(
                    angleOf(e2[0].x, e2[0].y, e2[1].x, e2[1].y),
                    angleOf(e1[0].x, e1[0].y, e1[1].x, e1[1].y)));
                }
                askValue('兩線夾角（度）', cur, function (v) {
                  commit({ type: type, points: [],
                    entities: [lines[0].id, lines[1].id], value: v });
                });
              } else if (lines.length === 1) {
                var le = lineEnds(S.sketch, lines[0]);
                var curA = le ? rad2deg(angleOf(le[0].x, le[0].y, le[1].x, le[1].y)) : 0;
                askValue('直線角度（度，0 = 向右）', curA, function (v) {
                  commit({ type: type, points: [],
                    entities: [lines[0].id], value: v });
                });
              } else return fail('角度：選一條或兩條直線');
              break;
            }
            case 'radius':
            case 'diameter': {
              if (!curves.length) return fail(CONSTRAINT_LABELS[type] + '：選一個圓或圓弧');
              var g = circleGeom(S.sketch, curves[0]);
              var initial = g ? (type === 'radius' ? g.r : g.r * 2) : 10;
              askValue(CONSTRAINT_LABELS[type] + '約束數值', initial, function (v) {
                commit({ type: type, points: [],
                  entities: [curves[0].id], value: Math.abs(v) });
              });
              break;
            }
            default:
              fail('未知約束類型');
          }
        }
        CONSTRAINT_TYPES.forEach(function (type) {
          var b = mkBtn(CONSTRAINT_GLYPHS[type] + ' ' + CONSTRAINT_LABELS[type],
            conBtnGrid, function () { applyConstraint(type); },
            '套用「' + CONSTRAINT_LABELS[type] + '」約束到目前選取');
          b.className += ' pro-cad-mini';
        });

        /* ---------------- panels refresh ---------------- */
        function refreshPanels() {
          refreshSolver();
          refreshConstraints();
          refreshLayers();
          refreshProperties();
          refreshMeasurements();
          refreshEntityList();
          updateOverlay();
        }
        function refreshSolver() {
          solverBody.innerHTML = '';
          var s = S.solver;
          if (!s) {
            el('div', 'pro-cad-help', '尚未求解。', solverBody);
            return;
          }
          var row = el('div', 'pro-cad-row', null, solverBody);
          var badge = el('span',
            s.ok ? 'pro-cad-status-ok' : 'pro-cad-status-bad',
            s.ok ? '✓ 求解成功' : '✕ 有衝突約束', row);
          badge.style.fontSize = '13px';
          var table = el('div', 'pro-cad-mono', null, solverBody);
          var lines = [
            '殘差 residual：' + (isNum(s.residual) ? fmt(s.residual, 6) : '—'),
            '自由度 DOF（示意估計）：' +
              (s.dofEstimate == null ? '—' : s.dofEstimate +
                (s.dofEstimate === 0 ? '（完全約束）' :
                  s.dofEstimate < 0 ? '（過度約束）' : '（未完全約束）')),
            '約束數：' + consOf(S.sketch).length +
              '　圖元：' + entsOf(S.sketch).length +
              '　端點：' + ptsOf(S.sketch).length
          ];
          if (s.conflicts && s.conflicts.length) {
            lines.push('衝突約束：' + s.conflicts.join(', '));
          }
          table.textContent = lines.join('\n');
          table.style.whiteSpace = 'pre-line';
          var btnRow = el('div', 'pro-cad-row', null, solverBody);
          mkBtn('▶ 重新求解', btnRow, function () {
            runSolve(true);
            refreshPanels();
            draw();
          }).className += ' pro-cad-mini';
          mkBtn('清除全部約束', btnRow, function () {
            if (!consOf(S.sketch).length) return;
            pushUndo();
            S.sketch.constraints = [];
            markChanged(true);
            setStatus('已清除全部約束');
          }).className += ' pro-cad-mini';
        }
        function constraintDescribe(c) {
          var parts = [CONSTRAINT_GLYPHS[c.type] + ' ' +
            (CONSTRAINT_LABELS[c.type] || c.type)];
          var es = constraintEntities(S.sketch, c);
          var ps = constraintPoints(S.sketch, c);
          if (es.length) {
            parts.push(es.map(function (e) { return e.id; }).join(' + '));
          }
          if (ps.length) {
            parts.push(ps.map(function (p) { return p.id; }).join(' + '));
          }
          var v = constraintValue(c);
          if (isNum(v)) {
            parts.push(c.type === 'angle' ?
              fmt(Math.abs(v) > Math.PI * 2 ? v : rad2deg(v), 1) + '°' :
              '= ' + fmtLen(v));
          }
          return parts.join('　');
        }
        function refreshConstraints() {
          conList.innerHTML = '';
          var cons = consOf(S.sketch);
          if (!cons.length) {
            el('div', 'pro-cad-help', '（尚無約束）', conList);
            return;
          }
          var conflicts = {};
          if (S.solver) {
            (S.solver.conflicts || []).forEach(function (id) {
              conflicts[String(id)] = true;
            });
          }
          cons.forEach(function (c) {
            var item = el('div', 'pro-cad-item' +
              (conflicts[String(c.id)] ? ' pro-cad-item-conflict' : ''),
              null, conList);
            el('span', 'pro-cad-grow', constraintDescribe(c), item);
            var residual = constraintResidual(S.sketch, c);
            if (residual > 0.001) {
              el('span', 'pro-cad-status-bad', '殘差 ' + fmt(residual, 3), item);
            }
            var editBtn = mkBtn('✎', item, function (ev) {
              ev.stopPropagation();
              editConstraintValue(c);
            }, '修改數值');
            editBtn.className += ' pro-cad-mini';
            var delBtn = mkBtn('✕', item, function (ev) {
              ev.stopPropagation();
              pushUndo();
              var core = cad();
              if (core && typeof core.removeConstraint === 'function') {
                try { core.removeConstraint(S.sketch, c.id); } catch (e) {}
              }
              var arr = consOf(S.sketch);
              for (var i = arr.length - 1; i >= 0; i--) {
                if (String(arr[i].id) === String(c.id)) arr.splice(i, 1);
              }
              if (c.type === 'fixed') {
                constraintPoints(S.sketch, c).forEach(function (p) {
                  p.fixed = false;
                });
              }
              markChanged(true);
              setStatus('已刪除約束 ' + c.id);
            }, '刪除約束');
            delBtn.className += ' pro-cad-mini';
            item.addEventListener('click', function () {
              clearSelection();
              constraintEntities(S.sketch, c).forEach(function (e) {
                S.selEnt[String(e.id)] = true;
              });
              constraintPoints(S.sketch, c).forEach(function (p) {
                if (p.id != null) S.selPts[String(p.id)] = true;
              });
              refreshPanels();
              draw();
            });
          });
        }
        function editConstraintValue(c) {
          var v = constraintValue(c);
          if (!isNum(v)) {
            setStatus('此約束沒有數值可改', true);
            return;
          }
          var initial = c.type === 'angle' && Math.abs(v) <= Math.PI * 2 ?
            rad2deg(v) : v;
          showPrompt('修改「' + (CONSTRAINT_LABELS[c.type] || c.type) + '」數值' +
            (c.type === 'angle' ? '（度）' : ''), fmt(initial, 3), function (text) {
            var parsed = parseFloat(text);
            if (!isNum(parsed)) { setStatus('數值無效', true); return; }
            pushUndo();
            var newVal = c.type === 'angle' ? parsed : Math.abs(parsed);
            var core2 = cad();
            if (core2 && typeof core2.setConstraintValue === 'function') {
              try { core2.setConstraintValue(S.sketch, c.id, newVal); }
              catch (e) { c.value = newVal; }
            } else {
              c.value = newVal;
            }
            markChanged(true);
          });
        }
        function refreshLayers() {
          layerList.innerHTML = '';
          layersOf(S.sketch).forEach(function (layer) {
            var count = entsOf(S.sketch).filter(function (e) {
              return String(entLayer(S.sketch, e).id) === String(layer.id);
            }).length;
            var item = el('div', 'pro-cad-item' +
              (String(S.activeLayerId) === String(layer.id) ?
                ' pro-cad-item-sel' : ''), null, layerList);
            var swatch = el('span', 'pro-cad-swatch', null, item);
            swatch.style.background = layer.color || '#4da3ff';
            el('span', 'pro-cad-grow',
              layer.name + '（' + count + ' 圖元）' +
              (String(S.activeLayerId) === String(layer.id) ? '　● 作用中' : ''),
              item);
            var colorInput = el('input', null, null, item);
            colorInput.type = 'color';
            colorInput.value = /^#[0-9a-f]{6}$/i.test(layer.color || '') ?
              layer.color : '#4da3ff';
            colorInput.title = '圖層顏色';
            colorInput.style.width = '30px';
            colorInput.style.height = '22px';
            colorInput.style.padding = '0';
            colorInput.addEventListener('click', function (ev) {
              ev.stopPropagation();
            });
            colorInput.addEventListener('input', function () {
              layer.color = colorInput.value;
              swatch.style.background = layer.color;
              draw();
            });
            var eyeBtn = mkBtn(layer.visible === false ? '🙈' : '👁', item,
              function (ev) {
                ev.stopPropagation();
                layer.visible = layer.visible === false ? true : false;
                refreshLayers();
                draw();
              }, '切換可見');
            eyeBtn.className += ' pro-cad-mini';
            var renameBtn = mkBtn('✎', item, function (ev) {
              ev.stopPropagation();
              showPrompt('圖層名稱', layer.name, function (name) {
                if (!name.trim()) return;
                pushUndo();
                layer.name = name.trim();
                markChanged(false);
              });
            }, '重新命名');
            renameBtn.className += ' pro-cad-mini';
            var delBtn = mkBtn('✕', item, function (ev) {
              ev.stopPropagation();
              deleteLayer(layer);
            }, '刪除圖層（圖元移至第一圖層）');
            delBtn.className += ' pro-cad-mini';
            item.addEventListener('click', function () {
              S.activeLayerId = layer.id;
              refreshLayers();
              updateOverlay();
              setStatus('作用圖層：' + layer.name);
            });
          });
        }
        function addLayerUI() {
          var palette = ['#4da3ff', '#ffb84d', '#4ade80', '#f472b6',
            '#a78bfa', '#facc15', '#38bdf8', '#fb7185'];
          var idx = layersOf(S.sketch).length;
          showPrompt('新圖層名稱', '圖層 ' + (idx + 1), function (name) {
            if (!name.trim()) return;
            pushUndo();
            var layer = addLayerA(S.sketch, name.trim(),
              palette[idx % palette.length]);
            S.activeLayerId = layer.id;
            markChanged(false);
            setStatus('已新增圖層 ' + layer.name);
          });
        }
        function deleteLayer(layer) {
          if (layersOf(S.sketch).length <= 1) {
            setStatus('至少保留一個圖層', true);
            return;
          }
          pushUndo();
          var fallback = layersOf(S.sketch).filter(function (l) {
            return String(l.id) !== String(layer.id);
          })[0];
          entsOf(S.sketch).forEach(function (e) {
            if (String(entLayer(S.sketch, e).id) === String(layer.id)) {
              e.layerId = fallback.id;
              e.layer = fallback.id;
            }
          });
          S.sketch.layers = layersOf(S.sketch).filter(function (l) {
            return String(l.id) !== String(layer.id);
          });
          if (String(S.activeLayerId) === String(layer.id)) {
            S.activeLayerId = fallback.id;
          }
          markChanged(false);
          setStatus('已刪除圖層 ' + layer.name);
        }
        function assignSelectionToActiveLayer() {
          var ents = selEntities();
          if (!ents.length) {
            setStatus('先選取圖元再指派圖層', true);
            return;
          }
          pushUndo();
          ents.forEach(function (e) {
            e.layerId = S.activeLayerId;
            e.layer = S.activeLayerId;
          });
          markChanged(false);
          setStatus('已將 ' + ents.length + ' 個圖元移至作用圖層');
        }
        function propRow(label) {
          var row = el('div', 'pro-cad-row', null, propBody);
          el('span', 'pro-cad-label', label, row).style.minWidth = '74px';
          return row;
        }
        function propNum(row, value, onCommit, title) {
          var input = mkNumInput(row, fmt(value, 4), title, 82);
          input.addEventListener('change', function () {
            var v = parseFloat(input.value);
            if (!isNum(v)) { refreshProperties(); return; }
            pushUndo();
            onCommit(v);
            markChanged(true);
          });
          return input;
        }
        function refreshProperties() {
          propBody.innerHTML = '';
          var ents = selEntities();
          var pts = selPoints();
          if (!ents.length && !pts.length) {
            el('div', 'pro-cad-help',
              '未選取。點圖元或端點查看/編輯屬性；Shift 多選以套用約束。',
              propBody);
            return;
          }
          if (pts.length && !ents.length) {
            pts.slice(0, 4).forEach(function (p) {
              el('div', null, '端點 ' + p.id, propBody).style.fontWeight = '600';
              var rowX = propRow('X');
              propNum(rowX, p.x, function (v) {
                movePointA(S.sketch, p, v, p.y);
              });
              var rowY = propRow('Y');
              propNum(rowY, p.y, function (v) {
                movePointA(S.sketch, p, p.x, v);
              });
            });
            if (pts.length >= 2) {
              var dRow = propRow('兩點距離');
              el('span', 'pro-cad-mono', fmtLen(distPt(pts[0], pts[1])), dRow);
              var aRow = propRow('兩點角度');
              el('span', 'pro-cad-mono',
                fmtDeg(angleOf(pts[0].x, pts[0].y, pts[1].x, pts[1].y)), aRow);
            }
            return;
          }
          if (ents.length > 1) {
            el('div', 'pro-cad-help',
              '已選取 ' + ents.length + ' 個圖元、' + pts.length +
              ' 個端點。可套用約束、指派圖層、複製或刪除。', propBody);
            var total = ents.reduce(function (sum, e) {
              return sum + entLength(S.sketch, e);
            }, 0);
            var tRow = propRow('選取總長');
            el('span', 'pro-cad-mono', fmtLen(total), tRow);
            return;
          }
          var e = ents[0];
          var t = entType(e);
          el('div', null, entLabel(S.sketch, e), propBody).style.fontWeight = '600';
          var nameRow = propRow('名稱');
          var nameInput = el('input', 'pro-cad-input', null, nameRow);
          nameInput.value = e.name || '';
          nameInput.style.width = '130px';
          nameInput.placeholder = '（未命名）';
          nameInput.addEventListener('change', function () {
            pushUndo();
            e.name = nameInput.value.trim() || undefined;
            markChanged(false);
          });
          var layerRow = propRow('圖層');
          var layerSel = el('select', 'pro-cad-input', null, layerRow);
          layersOf(S.sketch).forEach(function (layer) {
            var opt = el('option', null, layer.name, layerSel);
            opt.value = layer.id;
            if (String(entLayer(S.sketch, e).id) === String(layer.id)) {
              opt.selected = true;
            }
          });
          layerSel.addEventListener('change', function () {
            pushUndo();
            e.layerId = layerSel.value;
            e.layer = layerSel.value;
            markChanged(false);
          });
          var flagRow = propRow('旗標');
          mkCheck('輔助線', flagRow, !!e.construction, function (v) {
            pushUndo();
            e.construction = v;
            markChanged(false);
          });
          mkCheck('隱藏', flagRow, e.visible === false, function (v) {
            pushUndo();
            e.visible = !v;
            markChanged(false);
          });
          var lenRow = propRow('長度');
          el('span', 'pro-cad-mono', fmtLen(entLength(S.sketch, e)), lenRow);
          var area = entAreaOwn(S.sketch, e);
          if (area > 0) {
            var areaRow = propRow('面積');
            el('span', 'pro-cad-mono', fmtLen(area), areaRow);
          }
          if (t === 'line') {
            var ends = lineEnds(S.sketch, e);
            if (ends) {
              [['起點', ends[0]], ['終點', ends[1]]].forEach(function (pair) {
                var row = propRow(pair[0] + ' X/Y');
                propNum(row, pair[1].x, function (v) {
                  movePointA(S.sketch, pair[1], v, pair[1].y);
                });
                propNum(row, pair[1].y, function (v) {
                  movePointA(S.sketch, pair[1], pair[1].x, v);
                });
              });
              var editLenRow = propRow('改長度');
              propNum(editLenRow, distPt(ends[0], ends[1]), function (v) {
                var ang = angleOf(ends[0].x, ends[0].y, ends[1].x, ends[1].y);
                movePointA(S.sketch, ends[1],
                  ends[0].x + Math.abs(v) * Math.cos(ang),
                  ends[0].y + Math.abs(v) * Math.sin(ang));
              }, '沿目前方向縮放終點');
              var angRow = propRow('角度°');
              propNum(angRow,
                rad2deg(angleOf(ends[0].x, ends[0].y, ends[1].x, ends[1].y)),
                function (v) {
                  var len = distPt(ends[0], ends[1]);
                  var a = deg2rad(v);
                  movePointA(S.sketch, ends[1],
                    ends[0].x + len * Math.cos(a),
                    ends[0].y + len * Math.sin(a));
                });
            }
          } else if (t === 'circle' || t === 'arc') {
            var g = circleGeom(S.sketch, e);
            if (g) {
              if (g.c.id != null) {
                var cRow = propRow('圓心 X/Y');
                propNum(cRow, g.c.x, function (v) {
                  movePointA(S.sketch, g.c, v, g.c.y);
                });
                propNum(cRow, g.c.y, function (v) {
                  movePointA(S.sketch, g.c, g.c.x, v);
                });
              }
              var rRow = propRow('半徑 R');
              propNum(rRow, g.r, function (v) { setRadius(e, Math.abs(v)); });
              var dRow2 = propRow('直徑 Ø');
              propNum(dRow2, g.r * 2, function (v) {
                setRadius(e, Math.abs(v) / 2);
              });
            }
            if (t === 'arc') {
              var ag = arcGeom(S.sketch, e);
              if (ag) {
                var a1Row = propRow('起始角°');
                propNum(a1Row, rad2deg(ag.a1), function (v) {
                  e.startAngle = deg2rad(v);
                });
                var a2Row = propRow('結束角°');
                propNum(a2Row, rad2deg(ag.a2), function (v) {
                  e.endAngle = deg2rad(v);
                });
                var sweepRow = propRow('掃掠角');
                el('span', 'pro-cad-mono',
                  fmt(rad2deg(arcSweep(ag.a1, ag.a2)), 1) + '°', sweepRow);
              }
            }
          } else if (t === 'polyline' || t === 'polygon') {
            var pp = polyPts(S.sketch, e);
            var vRow = propRow('頂點數');
            el('span', 'pro-cad-mono', String(pp.length), vRow);
            var closedRow = propRow('封閉');
            mkCheck('封閉折線', closedRow, !!e.closed, function (v) {
              pushUndo();
              e.closed = v;
              markChanged(true);
            });
            el('div', 'pro-cad-label', '頂點座標（每行 x, y）', propBody);
            var area2 = el('textarea', 'pro-cad-input', null, propBody);
            area2.rows = Math.min(8, Math.max(3, pp.length));
            area2.style.width = '100%';
            area2.style.boxSizing = 'border-box';
            area2.value = pp.map(function (p) {
              return fmt(p.x, 3) + ', ' + fmt(p.y, 3);
            }).join('\n');
            var applyRow = el('div', 'pro-cad-row', null, propBody);
            mkBtn('套用頂點座標', applyRow, function () {
              var coords = [];
              var ok = true;
              area2.value.split('\n').forEach(function (line) {
                if (!line.trim()) return;
                var parts = line.split(/[,\s]+/).filter(Boolean);
                var x = parseFloat(parts[0]);
                var y = parseFloat(parts[1]);
                if (!isNum(x) || !isNum(y)) ok = false;
                else coords.push({ x: x, y: y });
              });
              if (!ok || coords.length < 2) {
                setStatus('頂點座標格式錯誤（每行 x, y）', true);
                return;
              }
              pushUndo();
              var newPts = coords.map(function (c) {
                return addPointA(S.sketch, c.x, c.y);
              });
              e.points = newPts.map(function (p) { return p.id; });
              markChanged(true);
            }).className += ' pro-cad-mini';
          } else if (t === 'rectangle') {
            var cs = rectCorners(S.sketch, e);
            if (cs) {
              var wRow = propRow('寬 × 高');
              el('span', 'pro-cad-mono',
                fmtLen(Math.abs(cs[2].x - cs[0].x)) + ' × ' +
                fmtLen(Math.abs(cs[2].y - cs[0].y)), wRow);
              var endsR = lineEnds(S.sketch, e);
              if (endsR) {
                [['角點 1', endsR[0]], ['角點 2', endsR[1]]].forEach(function (pair) {
                  var row = propRow(pair[0] + ' X/Y');
                  propNum(row, pair[1].x, function (v) {
                    movePointA(S.sketch, pair[1], v, pair[1].y);
                  });
                  propNum(row, pair[1].y, function (v) {
                    movePointA(S.sketch, pair[1], pair[1].x, v);
                  });
                });
              }
            }
          }
          var actRow = el('div', 'pro-cad-row', null, propBody);
          mkBtn('↔ 加尺寸標註', actRow, function () {
            pushUndo();
            var kind = (t === 'circle' || t === 'arc') ? 'radius' : 'length';
            S.dimensions.push({ id: uid('dim'), kind: kind, entityId: e.id });
            markChanged(false);
          }).className += ' pro-cad-mini';
          mkBtn('⎘ 複製', actRow, duplicateSelection).className += ' pro-cad-mini';
          var del = mkBtn('🗑 刪除', actRow, deleteSelection);
          del.className += ' pro-cad-mini pro-cad-btn-danger';
        }
        function setRadius(e, r) {
          if (isNum(e.radius)) e.radius = r;
          else if (isNum(e.r)) e.r = r;
          else if (isNum(e.diameter)) e.diameter = r * 2;
          else e.radius = r;
        }
        function refreshMeasurements() {
          measBody.innerHTML = '';
          var totalLen = 0;
          var visibleCount = 0;
          entsOf(S.sketch).forEach(function (e) {
            if (!entVisible(S.sketch, e) || e.construction) return;
            totalLen += entLength(S.sketch, e);
            visibleCount++;
          });
          var box = sketchBBox(S.sketch);
          var lines = [
            '總長度（不含輔助線）：' + fmtLen(totalLen),
            '圖元：' + entsOf(S.sketch).length + '（可見 ' + visibleCount + '）'
          ];
          if (box) {
            lines.push('外框：' + fmtLen(box.maxX - box.minX) + ' × ' +
              fmtLen(box.maxY - box.minY));
            lines.push('範圍 X [' + fmt(box.minX) + ', ' + fmt(box.maxX) +
              ']　Y [' + fmt(box.minY) + ', ' + fmt(box.maxY) + ']');
          }
          var profiles = [];
          try { profiles = closedProfiles(S.sketch); } catch (e) { profiles = []; }
          if (profiles.length) {
            lines.push('封閉輪廓：' + profiles.length + ' 個');
            profiles.slice(0, 8).forEach(function (p, i) {
              lines.push('　#' + (i + 1) + ' ' + (p.kind || 'profile') +
                ' 面積 ' + fmtLen(p.area) + '　周長 ' + fmtLen(p.perimeter) +
                (p.centroid ? '　形心 (' + fmt(p.centroid.x) + ', ' +
                  fmt(p.centroid.y) + ')' : ''));
            });
            var areaSum = profiles.reduce(function (s, p) { return s + p.area; }, 0);
            lines.push('封閉面積合計：' + fmtLen(areaSum));
          } else {
            lines.push('封閉輪廓：無（畫封閉折線/矩形/圓或封閉線段鏈）');
          }
          var sel = selEntities();
          if (sel.length) {
            var selLen = sel.reduce(function (s, e) {
              return s + entLength(S.sketch, e);
            }, 0);
            lines.push('選取長度合計：' + fmtLen(selLen));
          }
          var pre = el('div', 'pro-cad-mono', lines.join('\n'), measBody);
          pre.style.whiteSpace = 'pre-line';
          if (S.dimensions.length) {
            el('div', 'pro-cad-label', '尺寸標註清單', measBody)
              .style.marginTop = '7px';
            var list = el('div', 'pro-cad-list', null, measBody);
            S.dimensions.forEach(function (dim) {
              var item = el('div', 'pro-cad-item', null, list);
              var value = measureDimension(S.sketch, dim);
              el('span', 'pro-cad-grow',
                (dim.kind === 'distance' ? '距離' :
                  dim.kind === 'radius' ? '半徑' :
                  dim.kind === 'diameter' ? '直徑' : '長度') +
                ' ' + formatDimension(S.sketch, dim, value), item);
              var delBtn = mkBtn('✕', item, function () {
                pushUndo();
                S.dimensions = S.dimensions.filter(function (d) {
                  return d.id !== dim.id;
                });
                markChanged(false);
              }, '刪除標註');
              delBtn.className += ' pro-cad-mini';
            });
            var clearRow = el('div', 'pro-cad-row', null, measBody);
            mkBtn('清除全部標註', clearRow, function () {
              pushUndo();
              S.dimensions = [];
              markChanged(false);
            }).className += ' pro-cad-mini';
          }
        }
        function refreshEntityList() {
          entList.innerHTML = '';
          var ents = entsOf(S.sketch);
          if (!ents.length) {
            el('div', 'pro-cad-help', '（尚無圖元，用左側工具開始畫）', entList);
            return;
          }
          ents.forEach(function (e) {
            var item = el('div', 'pro-cad-item' +
              (S.selEnt[String(e.id)] ? ' pro-cad-item-sel' : ''), null, entList);
            var swatch = el('span', 'pro-cad-swatch', null, item);
            swatch.style.background = entColor(S.sketch, e);
            el('span', 'pro-cad-grow',
              entLabel(S.sketch, e) + '　L=' + fmtLen(entLength(S.sketch, e)) +
              (e.construction ? '　輔助' : '') +
              (entVisible(S.sketch, e) ? '' : '　隱藏'), item);
            var eyeBtn = mkBtn(e.visible === false ? '🙈' : '👁', item,
              function (ev) {
                ev.stopPropagation();
                e.visible = e.visible === false ? true : false;
                refreshPanels();
                draw();
              }, '切換可見');
            eyeBtn.className += ' pro-cad-mini';
            var delBtn = mkBtn('✕', item, function (ev) {
              ev.stopPropagation();
              pushUndo();
              removeEntityA(S.sketch, e);
              delete S.selEnt[String(e.id)];
              markChanged(true);
            }, '刪除圖元');
            delBtn.className += ' pro-cad-mini';
            item.addEventListener('click', function (ev) {
              selectEntity(e, ev.shiftKey);
              refreshPanels();
              draw();
            });
            item.addEventListener('dblclick', function () {
              var b = entBBox(S.sketch, e);
              if (!b) return;
              S.view.ox = canvasCssW() / 2 -
                ((b.minX + b.maxX) / 2) * S.view.scale;
              S.view.oy = canvasCssH() / 2 +
                ((b.minY + b.maxY) / 2) * S.view.scale;
              draw();
            });
          });
        }

        /* ---------------- gear / export / VFS ---------------- */
        function generateGear() {
          var teeth = clamp(Math.round(parseFloat(gearTeeth.value) || 18), 4, 200);
          var moduleSize = clamp(parseFloat(gearModule.value) || 4, 0.1, 100);
          gearTeeth.value = teeth;
          gearModule.value = moduleSize;
          pushUndo();
          var cx = 0, cy = 0;
          var pts = null;
          var c = cad();
          if (c && typeof c.gearProfile === 'function' && !c._fallback) {
            try {
              var r = c.gearProfile(teeth, moduleSize);
              var gearPts = Array.isArray(r) ? r :
                (r && Array.isArray(r.points) ? r.points : null);
              if (gearPts && gearPts.length >= 8 &&
                  isNum(gearPts[0].x) && isNum(gearPts[0].y)) {
                pts = gearPts;
              } else if (isSketchLike(r) && entsOf(r).length) {
                mergeSketch(r);
                afterGear(teeth, moduleSize);
                return;
              }
            } catch (e) { /* own gear below */ }
          }
          if (!pts) pts = gearPoints(teeth, moduleSize, cx, cy).points;
          var pointObjs = pts.map(function (p) {
            return addPointA(S.sketch, p.x + cx, p.y + cy);
          });
          var gearEnt = tagNewEntity(addPolylineA(S.sketch, pointObjs, true));
          gearEnt.name = '齒輪 Z' + teeth + ' m' + moduleSize;
          var center = addPointA(S.sketch, cx, cy);
          var pitchR = moduleSize * teeth / 2;
          var pitch = tagNewEntity(addCircleA(S.sketch, center, pitchR));
          pitch.construction = true;
          pitch.name = '節圓';
          selectEntity(gearEnt, false);
          afterGear(teeth, moduleSize);
        }
        function mergeSketch(other) {
          ensureIds(other);
          var ptIdMap = {};
          ptsOf(other).forEach(function (p) {
            var np = addPointA(S.sketch, p.x, p.y);
            ptIdMap[String(p.id)] = np.id;
          });
          entsOf(other).forEach(function (e) {
            var clone = deepClone(e);
            clone.id = uid('e');
            ['p1', 'p2', 'center'].forEach(function (k) {
              if (clone[k] != null && ptIdMap[String(clone[k])]) {
                clone[k] = ptIdMap[String(clone[k])];
              }
            });
            if (Array.isArray(clone.points)) {
              clone.points = clone.points.map(function (r) {
                return ptIdMap[String(r)] || r;
              });
            }
            tagNewEntity(clone);
            addEntToSketch(S.sketch, clone);
          });
        }
        function afterGear(teeth, moduleSize) {
          markChanged(true);
          fitView();
          setStatus('已產生齒輪：齒數 ' + teeth + '、模數 ' + moduleSize +
            '、節圓 Ø' + fmtLen(moduleSize * teeth) + '（齒形為示意）');
        }
        function exportFile(kind) {
          var text = exportText(S.sketch, kind);
          var name = 'kavalan-sketch.' + kind;
          if (downloadText(name, text,
              kind === 'svg' ? 'image/svg+xml' : 'application/dxf')) {
            setStatus('已匯出 ' + name + '（' + text.length + ' bytes）');
            notify('CAD 草圖', '已匯出 ' + name);
          } else {
            setStatus('匯出失敗：瀏覽器不支援下載', true);
          }
        }
        function vfs() { return KOS.fs || null; }
        function ensureVfsDir(path) {
          var f = vfs();
          if (!f || !f.mkdir || !f.exists) return;
          var parts = path.split('/').filter(Boolean);
          parts.pop();
          var cur = '';
          parts.forEach(function (part) {
            cur += '/' + part;
            try {
              if (!f.exists(cur)) f.mkdir(cur);
            } catch (e) { /* already exists */ }
          });
        }
        function saveToVfs() {
          var path = pathInput.value.trim() || S.filePath;
          S.filePath = path;
          var f = vfs();
          if (!f || !f.write) {
            setStatus('VFS 不可用，改以下載 JSON', true);
            downloadText('kavalan-sketch.cad.json',
              serializeSketch(S.sketch), 'application/json');
            return;
          }
          try {
            ensureVfsDir(path);
            f.write(path, serializeSketch(S.sketch));
            S.dirty = false;
            updateOverlay();
            setStatus('已儲存到 VFS：' + path);
            notify('CAD 草圖', '已儲存 ' + path);
          } catch (e) {
            setStatus('VFS 儲存失敗：' + e.message, true);
          }
        }
        function loadFromVfs() {
          var path = pathInput.value.trim() || S.filePath;
          S.filePath = path;
          var f = vfs();
          if (!f || !f.read) {
            setStatus('VFS 不可用', true);
            return;
          }
          try {
            if (f.exists && !f.exists(path)) {
              setStatus('VFS 找不到檔案：' + path, true);
              return;
            }
            var text = f.read(path);
            pushUndo();
            S.sketch = deserializeSketch(String(text));
            S.dirty = false;
            afterSketchReplace('已從 VFS 載入：' + path);
            S.dirty = false;
            updateOverlay();
            fitView();
          } catch (e) {
            setStatus('VFS 載入失敗：' + e.message, true);
          }
        }

        /* ---------------- init / cleanup ---------------- */
        var resizeObserver = null;
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(function () { resizeCanvas(); });
          resizeObserver.observe(canvasWrap);
        }
        function onWindowResize() { resizeCanvas(); }
        window.addEventListener('resize', onWindowResize);
        if (win && typeof win.onClose === 'function') {
          win.onClose(function () {
            document.removeEventListener('keydown', onKeyDown);
            document.removeEventListener('keyup', onKeyUp);
            window.removeEventListener('resize', onWindowResize);
            if (resizeObserver) resizeObserver.disconnect();
          });
        }
        setTool('select');
        afterSketchReplace();
        updateUndoBtns();
        resizeCanvas();
        fitView();
        if (args.path && vfs() && vfs().exists && vfs().exists(args.path)) {
          loadFromVfs();
        }
        setStatus('就緒：選工具開始畫，或點「🧩 範例」載入範例草圖');
        return {
          getSketch: function () { return S.sketch; },
          setTool: setTool,
          fitView: fitView
        };
      }
    });
  }

  /* Headless-testable surface. */
  KOS.pro.cadUI = {
    version: '1.0.0',
    tools: TOOLS.map(function (t) { return t.id; }),
    constraintTypes: CONSTRAINT_TYPES.slice(),
    _test: {
      fmt: fmt,
      dist: dist,
      pointSegDist: pointSegDist,
      polygonArea: polygonArea,
      polygonPerimeter: polygonPerimeter,
      arcSweep: arcSweep,
      lineIntersect: lineIntersect,
      ensureIds: ensureIds,
      entType: entType,
      entLengthOwn: entLengthOwn,
      distToEnt: distToEnt,
      solveInternal: solveInternal,
      constraintResidual: constraintResidual,
      closedProfilesInternal: closedProfilesInternal,
      gearPoints: gearPoints,
      exportDXFInternal: exportDXFInternal,
      exportSVGInternal: exportSVGInternal,
      importDXFInternal: importDXFInternal,
      demoSketchInternal: demoSketchInternal,
      createSketchInternal: createSketchInternal,
      snapCandidates: snapCandidates,
      addPointA: addPointA,
      addLineA: addLineA,
      addCircleA: addCircleA,
      addConstraintA: addConstraintA,
      serializeSketch: serializeSketch,
      deserializeSketch: deserializeSketch
    }
  };
})();
