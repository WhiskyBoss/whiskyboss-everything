/* WhiskyBoss Everything — pro-modeler-ui.js
   「3D 建模」應用程式：軟體渲染視埠（畫家演算法 + 平面著色）、
   軌道相機、物件清單、變換／材質／光源面板、編輯操作
   （擠出／細分／倒角示意／平滑／鏡射／陣列／焊接／翻面）、
   雕刻模式（示意）、OBJ 匯入、OBJ/STL 匯出、場景 JSON 存讀 VFS、
   復原／重做快照與鍵盤快捷鍵。
   核心幾何由 KOS.pro.modeler（pro-modeler.js，先載入）提供；
   本檔以防禦方式呼叫核心：每次呼叫都驗證回傳網格形狀，
   失敗或形狀不符時退回本檔內建的等效實作，確保介面永遠可用。
   純邏輯輔助函式（投影、射線求交、矩陣、顏色）可在 Node 無 DOM
   環境載入測試；DOM 與應用註冊皆以 typeof document 守衛。
   教學示意，非專業設計依據。 */
var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.pro = KOS.pro || {};

(function () {
  'use strict';

  /* ================================================================ */
  /* 小型共用輔助函式                                                  */
  /* ================================================================ */

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, fallback) {
    var n = Number(v);
    return isFinite(n) ? n : (fallback === undefined ? 0 : fallback);
  }
  function deg2rad(d) { return d * Math.PI / 180; }
  function rad2deg(r) { return r * 180 / Math.PI; }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function fmt(v, digits) {
    if (!isNum(v)) return '—';
    var d = digits === undefined ? 2 : digits;
    var s = v.toFixed(d);
    if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return s === '-0' ? '0' : s;
  }
  function fmtInt(v) {
    if (!isNum(v)) return '—';
    return String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function uid(prefix) {
    uid.seq = (uid.seq || 0) + 1;
    return (prefix || 'obj') + '-' + Date.now().toString(36) + '-' + uid.seq;
  }
  function deepClone(value) {
    if (value === null || value === undefined) return value;
    try { return JSON.parse(JSON.stringify(value)); }
    catch (e) { return value; }
  }
  function notify(title, body) {
    try { if (KOS.notify) KOS.notify(title, body, '🧊'); } catch (e) { /* 忽略 */ }
  }
  function emit(name, data) {
    try { if (KOS.bus && KOS.bus.emit) KOS.bus.emit(name, data); } catch (e) { /* 忽略 */ }
  }

  /* ================================================================ */
  /* 顏色工具：hex / rgb 陣列 / {r,g,b} 之間互轉與著色                 */
  /* ================================================================ */

  function clamp255(v) { return Math.round(clamp(num(v, 0), 0, 255)); }

  function hexToRgb(hex) {
    if (typeof hex !== 'string') return null;
    var h = hex.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{3}$/.test(h)) {
      h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    }
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16)
    ];
  }

  function rgbToHex(rgb) {
    function part(v) {
      var s = clamp255(v).toString(16);
      return s.length < 2 ? '0' + s : s;
    }
    return '#' + part(rgb[0]) + part(rgb[1]) + part(rgb[2]);
  }

  /* 把各種顏色表示（'#rrggbb'、[r,g,b] 0-255、[r,g,b] 0-1、
     {r,g,b}、'rgb(r,g,b)'）正規化為 [r,g,b] 0-255；失敗回傳 null。 */
  function normalizeColor(color) {
    if (color === null || color === undefined) return null;
    if (typeof color === 'string') {
      var hex = hexToRgb(color);
      if (hex) return hex;
      var m = color.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
      if (m) return [clamp255(+m[1]), clamp255(+m[2]), clamp255(+m[3])];
      return null;
    }
    if (Array.isArray(color) && color.length >= 3) {
      var a = num(color[0], NaN), b = num(color[1], NaN), c = num(color[2], NaN);
      if (!isFinite(a) || !isFinite(b) || !isFinite(c)) return null;
      if (a <= 1 && b <= 1 && c <= 1) { a *= 255; b *= 255; c *= 255; }
      return [clamp255(a), clamp255(b), clamp255(c)];
    }
    if (typeof color === 'object' &&
        isNum(color.r) && isNum(color.g) && isNum(color.b)) {
      var r = color.r, g = color.g, bl = color.b;
      if (r <= 1 && g <= 1 && bl <= 1) { r *= 255; g *= 255; bl *= 255; }
      return [clamp255(r), clamp255(g), clamp255(bl)];
    }
    return null;
  }

  function cssColor(rgb, alpha) {
    if (alpha === undefined || alpha >= 1) {
      return 'rgb(' + clamp255(rgb[0]) + ',' + clamp255(rgb[1]) + ',' +
        clamp255(rgb[2]) + ')';
    }
    return 'rgba(' + clamp255(rgb[0]) + ',' + clamp255(rgb[1]) + ',' +
      clamp255(rgb[2]) + ',' + clamp(alpha, 0, 1).toFixed(3) + ')';
  }

  function mixColor(a, b, t) {
    t = clamp(t, 0, 1);
    return [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t
    ];
  }

  function scaleColor(rgb, factor) {
    return [rgb[0] * factor, rgb[1] * factor, rgb[2] * factor];
  }

  /* ================================================================ */
  /* 向量與矩陣（內部一律使用 [x,y,z] 陣列）                            */
  /* ================================================================ */

  function vAdd(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function vSub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function vScale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
  function vDot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function vCross(a, b) {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0]
    ];
  }
  function vLen(a) { return Math.sqrt(vDot(a, a)); }
  function vNorm(a) {
    var l = vLen(a);
    if (l < 1e-12) return [0, 0, 0];
    return [a[0] / l, a[1] / l, a[2] / l];
  }
  function vDist(a, b) { return vLen(vSub(a, b)); }
  function vLerp(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t,
            a[1] + (b[1] - a[1]) * t,
            a[2] + (b[2] - a[2]) * t];
  }

  /* 讀取 [x,y,z] 或 {x,y,z} 形式的向量；缺值以 fallback 補齊。 */
  function readVec(v, fallback) {
    var f = fallback || [0, 0, 0];
    if (Array.isArray(v)) {
      return [num(v[0], f[0]), num(v[1], f[1]), num(v[2], f[2])];
    }
    if (v && typeof v === 'object') {
      return [num(v.x, f[0]), num(v.y, f[1]), num(v.z, f[2])];
    }
    return [f[0], f[1], f[2]];
  }

  /* 寫回向量，保留原有表示形式（陣列或 {x,y,z}），
     避免破壞核心模組 serialize 時預期的形狀。 */
  function writeVec(target, key, vec) {
    var cur = target[key];
    if (cur && typeof cur === 'object' && !Array.isArray(cur)) {
      cur.x = vec[0]; cur.y = vec[1]; cur.z = vec[2];
    } else {
      target[key] = [vec[0], vec[1], vec[2]];
    }
    return target[key];
  }

  /* 3x3 矩陣以列優先 9 元素陣列表示。 */
  function matIdentity() { return [1, 0, 0, 0, 1, 0, 0, 0, 1]; }
  function matMul(a, b) {
    var out = new Array(9);
    for (var r = 0; r < 3; r++) {
      for (var c = 0; c < 3; c++) {
        out[r * 3 + c] =
          a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
      }
    }
    return out;
  }
  function matVec(m, v) {
    return [
      m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
      m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
      m[6] * v[0] + m[7] * v[1] + m[8] * v[2]
    ];
  }
  function matRotX(deg) {
    var r = deg2rad(deg), c = Math.cos(r), s = Math.sin(r);
    return [1, 0, 0, 0, c, -s, 0, s, c];
  }
  function matRotY(deg) {
    var r = deg2rad(deg), c = Math.cos(r), s = Math.sin(r);
    return [c, 0, s, 0, 1, 0, -s, 0, c];
  }
  function matRotZ(deg) {
    var r = deg2rad(deg), c = Math.cos(r), s = Math.sin(r);
    return [c, -s, 0, s, c, 0, 0, 0, 1];
  }
  /* 歐拉角 XYZ 順序（先套 X，再 Y，再 Z；角度單位：度）。 */
  function eulerMatrix(rotDeg) {
    return matMul(matRotZ(rotDeg[2]),
      matMul(matRotY(rotDeg[1]), matRotX(rotDeg[0])));
  }
  function matScale(s) { return [s[0], 0, 0, 0, s[1], 0, 0, 0, s[2]]; }

  /* 物件的模型矩陣：M = R * S（平移另外處理）。 */
  function objectMatrix(obj) {
    var rot = readVec(obj.rotation, [0, 0, 0]);
    var scl = readVec(obj.scale, [1, 1, 1]);
    return matMul(eulerMatrix(rot), matScale(scl));
  }

  function transformPoint(obj, matrix, p) {
    var pos = readVec(obj.position, [0, 0, 0]);
    var q = matVec(matrix, p);
    return [q[0] + pos[0], q[1] + pos[1], q[2] + pos[2]];
  }

  /* 法線變換：忽略非均勻縮放的逆轉置修正（示意渲染足夠），
     但保留符號以便鏡射後仍能判斷朝向。 */
  function transformNormal(matrix, n) {
    return vNorm(matVec(matrix, n));
  }

  /* ================================================================ */
  /* 網格形狀轉接層                                                    */
  /* 核心網格預期為 { vertices: [[x,y,z]...], faces: [[i,j,k...]...] }，*/
  /* 但本層同時容忍 verts/positions、{x,y,z} 頂點、                     */
  /* {indices:[...]} / {a,b,c} 面與 indices 三角形串流等變體。           */
  /* ================================================================ */

  function meshVertices(mesh) {
    if (!mesh || typeof mesh !== 'object') return [];
    var raw = mesh.vertices || mesh.verts || mesh.positions || mesh.points;
    if (!Array.isArray(raw)) return [];
    /* positions 可能是扁平陣列 [x,y,z,x,y,z...] */
    if (raw.length && typeof raw[0] === 'number') {
      var out = [];
      for (var i = 0; i + 2 < raw.length; i += 3) {
        out.push([num(raw[i]), num(raw[i + 1]), num(raw[i + 2])]);
      }
      return out;
    }
    return raw.map(function (v) { return readVec(v, [0, 0, 0]); });
  }

  function faceIndices(face) {
    if (Array.isArray(face)) {
      return face.map(function (i) { return Math.floor(num(i, -1)); })
        .filter(function (i) { return i >= 0; });
    }
    if (face && typeof face === 'object') {
      if (Array.isArray(face.indices)) return faceIndices(face.indices);
      if (Array.isArray(face.vertices)) return faceIndices(face.vertices);
      if (Array.isArray(face.verts)) return faceIndices(face.verts);
      if (isNum(face.a) && isNum(face.b) && isNum(face.c)) {
        return [Math.floor(face.a), Math.floor(face.b), Math.floor(face.c)];
      }
    }
    return [];
  }

  function meshFaces(mesh) {
    if (!mesh || typeof mesh !== 'object') return [];
    var raw = mesh.faces || mesh.triangles || mesh.polygons;
    if (Array.isArray(raw) && raw.length) {
      return raw.map(faceIndices).filter(function (f) { return f.length >= 3; });
    }
    var idx = mesh.indices || mesh.index;
    if (Array.isArray(idx) && idx.length >= 3) {
      var out = [];
      for (var i = 0; i + 2 < idx.length; i += 3) {
        out.push([Math.floor(idx[i]), Math.floor(idx[i + 1]),
                  Math.floor(idx[i + 2])]);
      }
      return out;
    }
    if (Array.isArray(raw)) return [];
    return [];
  }

  /* 驗證一個值是否為可用網格：頂點與面皆存在、座標有限、索引在範圍內。 */
  function isValidMesh(mesh) {
    if (!mesh || typeof mesh !== 'object') return false;
    var verts = meshVertices(mesh);
    var faces = meshFaces(mesh);
    if (!verts.length || !faces.length) return false;
    for (var i = 0; i < verts.length; i++) {
      if (!isFinite(verts[i][0]) || !isFinite(verts[i][1]) ||
          !isFinite(verts[i][2])) return false;
    }
    for (var f = 0; f < faces.length; f++) {
      for (var k = 0; k < faces[f].length; k++) {
        if (faces[f][k] >= verts.length) return false;
      }
    }
    return true;
  }

  /* 把任意形狀網格正規化為本檔標準形狀（深複製）。 */
  function normalizeMesh(mesh) {
    return {
      vertices: meshVertices(mesh).map(function (v) {
        return [v[0], v[1], v[2]];
      }),
      faces: meshFaces(mesh).map(function (f) { return f.slice(); })
    };
  }

  function cloneMesh(mesh) {
    if (!isValidMesh(mesh)) return { vertices: [], faces: [] };
    return normalizeMesh(mesh);
  }

  /* 面法線（Newell 法，適用多邊形面）。 */
  function faceNormal(verts, face) {
    var n = [0, 0, 0];
    for (var i = 0; i < face.length; i++) {
      var a = verts[face[i]];
      var b = verts[face[(i + 1) % face.length]];
      if (!a || !b) continue;
      n[0] += (a[1] - b[1]) * (a[2] + b[2]);
      n[1] += (a[2] - b[2]) * (a[0] + b[0]);
      n[2] += (a[0] - b[0]) * (a[1] + b[1]);
    }
    return vNorm(n);
  }

  function faceCentroid(verts, face) {
    var c = [0, 0, 0], count = 0;
    for (var i = 0; i < face.length; i++) {
      var v = verts[face[i]];
      if (!v) continue;
      c[0] += v[0]; c[1] += v[1]; c[2] += v[2]; count++;
    }
    if (!count) return c;
    return [c[0] / count, c[1] / count, c[2] / count];
  }

  /* 扇形三角化：多邊形面 -> 三角形索引串流 [[a,b,c],...] */
  function triangulateFace(face) {
    var tris = [];
    for (var i = 1; i + 1 < face.length; i++) {
      tris.push([face[0], face[i], face[i + 1]]);
    }
    return tris;
  }

  function triangulateMesh(mesh) {
    var faces = meshFaces(mesh);
    var tris = [];
    for (var i = 0; i < faces.length; i++) {
      var t = triangulateFace(faces[i]);
      for (var j = 0; j < t.length; j++) tris.push(t[j]);
    }
    return tris;
  }

  function meshBBox(verts) {
    if (!verts.length) {
      return { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0],
               center: [0, 0, 0] };
    }
    var min = verts[0].slice(), max = verts[0].slice();
    for (var i = 1; i < verts.length; i++) {
      for (var k = 0; k < 3; k++) {
        if (verts[i][k] < min[k]) min[k] = verts[i][k];
        if (verts[i][k] > max[k]) max[k] = verts[i][k];
      }
    }
    return {
      min: min, max: max,
      size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
      center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2,
               (min[2] + max[2]) / 2]
    };
  }

  /* 本地統計：頂點／面／三角形數、表面積、體積（散度定理，
     封閉網格才有意義）、包圍盒。核心 meshStats 不可用時使用。 */
  function localMeshStats(mesh) {
    var verts = meshVertices(mesh);
    var faces = meshFaces(mesh);
    var tris = triangulateMesh(mesh);
    var area = 0, volume = 0;
    for (var i = 0; i < tris.length; i++) {
      var a = verts[tris[i][0]], b = verts[tris[i][1]], c = verts[tris[i][2]];
      if (!a || !b || !c) continue;
      area += vLen(vCross(vSub(b, a), vSub(c, a))) / 2;
      volume += vDot(a, vCross(b, c)) / 6;
    }
    var bbox = meshBBox(verts);
    return {
      vertexCount: verts.length,
      faceCount: faces.length,
      triangleCount: tris.length,
      surfaceArea: area,
      volume: Math.abs(volume),
      bbox: bbox
    };
  }

  /* 頂點法線（面積加權平均），供雕刻與平滑使用。 */
  function localVertexNormals(mesh) {
    var verts = meshVertices(mesh);
    var faces = meshFaces(mesh);
    var normals = verts.map(function () { return [0, 0, 0]; });
    for (var i = 0; i < faces.length; i++) {
      var face = faces[i];
      var n = faceNormal(verts, face);
      /* 以面面積近似權重：扇形三角形面積總和 */
      var tris = triangulateFace(face), w = 0;
      for (var t = 0; t < tris.length; t++) {
        var a = verts[tris[t][0]], b = verts[tris[t][1]], c = verts[tris[t][2]];
        if (a && b && c) w += vLen(vCross(vSub(b, a), vSub(c, a))) / 2;
      }
      for (var k = 0; k < face.length; k++) {
        var idx = face[k];
        if (normals[idx]) {
          normals[idx][0] += n[0] * w;
          normals[idx][1] += n[1] * w;
          normals[idx][2] += n[2] * w;
        }
      }
    }
    return normals.map(function (n) {
      var l = vLen(n);
      return l < 1e-12 ? [0, 1, 0] : vScale(n, 1 / l);
    });
  }

  /* ================================================================ */
  /* 內建後備幾何（核心模組缺席或呼叫失敗時使用）                        */
  /* 每個基本體皆以原點為中心、Y 軸向上，面朝外（逆時針由外看）。        */
  /* ================================================================ */

  function fbBox(p) {
    var w = num(p.width, 2) / 2, h = num(p.height, 2) / 2, d = num(p.depth, 2) / 2;
    var v = [
      [-w, -h, -d], [w, -h, -d], [w, h, -d], [-w, h, -d],
      [-w, -h, d], [w, -h, d], [w, h, d], [-w, h, d]
    ];
    var f = [
      [4, 5, 6, 7], [1, 0, 3, 2], [5, 1, 2, 6],
      [0, 4, 7, 3], [7, 6, 2, 3], [0, 1, 5, 4]
    ];
    return { vertices: v, faces: f };
  }

  function fbPlane(p) {
    var w = num(p.width, 4), d = num(p.depth, 4);
    var sx = clamp(Math.round(num(p.segmentsX, 4)), 1, 64);
    var sz = clamp(Math.round(num(p.segmentsZ, 4)), 1, 64);
    var verts = [], faces = [], ix, iz;
    for (iz = 0; iz <= sz; iz++) {
      for (ix = 0; ix <= sx; ix++) {
        verts.push([-w / 2 + w * ix / sx, 0, -d / 2 + d * iz / sz]);
      }
    }
    for (iz = 0; iz < sz; iz++) {
      for (ix = 0; ix < sx; ix++) {
        var a = iz * (sx + 1) + ix, b = a + 1, c = a + sx + 1, e = c + 1;
        faces.push([a, c, e, b]);
      }
    }
    return { vertices: verts, faces: faces };
  }

  function fbSphere(p) {
    var r = Math.max(0.01, num(p.radius, 1));
    var ws = clamp(Math.round(num(p.widthSegments, 24)), 3, 96);
    var hs = clamp(Math.round(num(p.heightSegments, 16)), 2, 64);
    var verts = [], faces = [], iy, ix;
    for (iy = 0; iy <= hs; iy++) {
      var phi = Math.PI * iy / hs;
      var y = r * Math.cos(phi), ring = r * Math.sin(phi);
      for (ix = 0; ix <= ws; ix++) {
        var theta = 2 * Math.PI * ix / ws;
        verts.push([ring * Math.cos(theta), y, ring * Math.sin(theta)]);
      }
    }
    for (iy = 0; iy < hs; iy++) {
      for (ix = 0; ix < ws; ix++) {
        var a = iy * (ws + 1) + ix, b = a + 1, c = a + ws + 1, e = c + 1;
        if (iy === 0) faces.push([a, e, c]);
        else if (iy === hs - 1) faces.push([a, b, c]);
        else faces.push([a, b, e, c]);
      }
    }
    return { vertices: verts, faces: faces };
  }

  /* 通用旋轉體：profile 為 [[半徑, y], ...] 由下而上，
     capBottom/capTop 決定是否加中心蓋面。圓柱／圓錐／車削共用。 */
  function latheMesh(profile, segments, capBottom, capTop) {
    var seg = clamp(Math.round(segments), 3, 128);
    var verts = [], faces = [], i, j;
    for (i = 0; i < profile.length; i++) {
      var r = Math.max(0, profile[i][0]), y = profile[i][1];
      for (j = 0; j <= seg; j++) {
        var t = 2 * Math.PI * j / seg;
        verts.push([r * Math.cos(t), y, r * Math.sin(t)]);
      }
    }
    var ring = seg + 1;
    for (i = 0; i + 1 < profile.length; i++) {
      for (j = 0; j < seg; j++) {
        var a = i * ring + j, b = a + 1, c = a + ring, e = c + 1;
        if (profile[i][0] < 1e-9) faces.push([a, c, e]);
        else if (profile[i + 1][0] < 1e-9) faces.push([a, e, b]);
        else faces.push([a, c, e, b]);
      }
    }
    if (capBottom && profile[0][0] > 1e-9) {
      var bc = verts.length;
      verts.push([0, profile[0][1], 0]);
      for (j = 0; j < seg; j++) faces.push([bc, j, j + 1]);
    }
    if (capTop && profile[profile.length - 1][0] > 1e-9) {
      var tc = verts.length;
      var base = (profile.length - 1) * ring;
      verts.push([0, profile[profile.length - 1][1], 0]);
      for (j = 0; j < seg; j++) faces.push([tc, base + j + 1, base + j]);
    }
    return { vertices: verts, faces: faces };
  }

  function fbCylinder(p) {
    var rt = Math.max(0, num(p.radiusTop, num(p.radius, 0.8)));
    var rb = Math.max(0, num(p.radiusBottom, num(p.radius, 0.8)));
    var h = num(p.height, 2);
    return latheMesh([[rb, -h / 2], [rt, h / 2]],
      num(p.radialSegments, 24), true, true);
  }

  function fbCone(p) {
    var r = Math.max(0.01, num(p.radius, 1));
    var h = num(p.height, 2);
    return latheMesh([[r, -h / 2], [0, h / 2]],
      num(p.radialSegments, 24), true, false);
  }

  function fbTorus(p) {
    var R = Math.max(0.05, num(p.radius, 1));
    var r = Math.max(0.01, num(p.tube, 0.35));
    var radial = clamp(Math.round(num(p.radialSegments, 16)), 3, 64);
    var tubular = clamp(Math.round(num(p.tubularSegments, 32)), 3, 128);
    var verts = [], faces = [], i, j;
    for (i = 0; i <= tubular; i++) {
      var u = 2 * Math.PI * i / tubular;
      var cu = Math.cos(u), su = Math.sin(u);
      for (j = 0; j <= radial; j++) {
        var v = 2 * Math.PI * j / radial;
        var cv = Math.cos(v), sv = Math.sin(v);
        verts.push([(R + r * cv) * cu, r * sv, (R + r * cv) * su]);
      }
    }
    var ring = radial + 1;
    for (i = 0; i < tubular; i++) {
      for (j = 0; j < radial; j++) {
        var a = i * ring + j, b = a + ring, c = b + 1, e = a + 1;
        faces.push([a, e, c, b]);
      }
    }
    return { vertices: verts, faces: faces };
  }

  function fbPyramid(p) {
    var s = num(p.base, 2) / 2, h = num(p.height, 2);
    var verts = [
      [-s, -h / 2, -s], [s, -h / 2, -s], [s, -h / 2, s], [-s, -h / 2, s],
      [0, h / 2, 0]
    ];
    var faces = [[0, 4, 1], [1, 4, 2], [2, 4, 3], [3, 4, 0], [0, 1, 2, 3]];
    return { vertices: verts, faces: faces };
  }

  /* 三角稜柱：三角形截面在 XY 平面，沿 Z 擠出。 */
  function fbPrism(p) {
    var w = num(p.width, 2) / 2, h = num(p.height, 1.6), d = num(p.depth, 2) / 2;
    var verts = [
      [-w, -h / 2, -d], [w, -h / 2, -d], [0, h / 2, -d],
      [-w, -h / 2, d], [w, -h / 2, d], [0, h / 2, d]
    ];
    var faces = [
      [0, 2, 1], [3, 4, 5], [0, 1, 4, 3], [1, 2, 5, 4], [2, 0, 3, 5]
    ];
    return { vertices: verts, faces: faces };
  }

  function fbIcosphere(p) {
    var r = Math.max(0.01, num(p.radius, 1));
    var detail = clamp(Math.round(num(p.detail, 2)), 0, 5);
    var t = (1 + Math.sqrt(5)) / 2;
    var verts = [
      [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
      [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
      [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]
    ].map(function (v) { return vScale(vNorm(v), r); });
    var faces = [
      [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
      [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
      [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
      [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]
    ];
    for (var step = 0; step < detail; step++) {
      var cache = {};
      function midpoint(a, b) {
        var key = a < b ? a + '_' + b : b + '_' + a;
        if (cache[key] !== undefined) return cache[key];
        var m = vScale(vNorm(vLerp(verts[a], verts[b], 0.5)), r);
        verts.push(m);
        cache[key] = verts.length - 1;
        return cache[key];
      }
      var next = [];
      for (var i = 0; i < faces.length; i++) {
        var f = faces[i];
        var ab = midpoint(f[0], f[1]);
        var bc = midpoint(f[1], f[2]);
        var ca = midpoint(f[2], f[0]);
        next.push([f[0], ab, ca], [f[1], bc, ab],
                  [f[2], ca, bc], [ab, bc, ca]);
      }
      faces = next;
    }
    return { vertices: verts, faces: faces };
  }

  /* 車削預設輪廓（花瓶／酒杯／碗／燈罩），[半徑, y] 由下而上。 */
  var LATHE_PROFILES = {
    vase: { label: '花瓶', points: [[0.55, -1], [0.72, -0.85], [0.8, -0.4],
      [0.68, 0.1], [0.42, 0.55], [0.34, 0.85], [0.42, 1]] },
    goblet: { label: '酒杯', points: [[0.55, -1], [0.55, -0.92], [0.12, -0.8],
      [0.1, -0.25], [0.3, 0.05], [0.62, 0.45], [0.68, 0.9], [0.62, 1]] },
    bowl: { label: '碗', points: [[0.3, -0.55], [0.62, -0.45], [0.9, -0.1],
      [1.05, 0.35], [1.08, 0.55]] },
    lamp: { label: '燈罩', points: [[0.75, -0.8], [0.68, -0.2], [0.5, 0.4],
      [0.38, 0.8]] }
  };

  function fbLathe(p) {
    var prof = LATHE_PROFILES[p.profile] || LATHE_PROFILES.vase;
    var scale = Math.max(0.05, num(p.scale, 1));
    var points = prof.points.map(function (pt) {
      return [pt[0] * scale, pt[1] * scale];
    });
    return latheMesh(points, num(p.segments, 32), true, false);
  }

  /* 2D 形狀預設（星形／愛心近似／齒輪／十字），回傳 [[x,y],...]。 */
  function shape2DPoints(kind, size) {
    var s = Math.max(0.05, num(size, 1));
    var pts = [], i, a;
    if (kind === 'heart') {
      for (i = 0; i < 40; i++) {
        a = 2 * Math.PI * i / 40;
        var x = 16 * Math.pow(Math.sin(a), 3);
        var y = 13 * Math.cos(a) - 5 * Math.cos(2 * a) -
          2 * Math.cos(3 * a) - Math.cos(4 * a);
        pts.push([x * s / 16, y * s / 16]);
      }
      return pts;
    }
    if (kind === 'gear') {
      var teeth = 9;
      for (i = 0; i < teeth * 4; i++) {
        a = 2 * Math.PI * i / (teeth * 4);
        var rr = (i % 4 === 1 || i % 4 === 2) ? s : s * 0.78;
        pts.push([rr * Math.cos(a), rr * Math.sin(a)]);
      }
      return pts;
    }
    if (kind === 'cross') {
      var w = s * 0.36;
      return [[-w, -s], [w, -s], [w, -w], [s, -w], [s, w], [w, w],
              [w, s], [-w, s], [-w, w], [-s, w], [-s, -w], [-w, -w]];
    }
    /* 預設五角星 */
    for (i = 0; i < 10; i++) {
      a = Math.PI / 2 + i * Math.PI / 5;
      var rad = i % 2 === 0 ? s : s * 0.45;
      pts.push([rad * Math.cos(a), rad * Math.sin(a)]);
    }
    return pts;
  }

  /* 2D 多邊形沿 Z 擠出；前後蓋以扇形三角化（凸／星形可接受，示意）。 */
  function extrudePolygon(points, depth) {
    var d = num(depth, 0.6) / 2;
    var n = points.length;
    var verts = [], faces = [], i;
    for (i = 0; i < n; i++) verts.push([points[i][0], points[i][1], -d]);
    for (i = 0; i < n; i++) verts.push([points[i][0], points[i][1], d]);
    for (i = 1; i + 1 < n; i++) {
      faces.push([0, i + 1, i]);
      faces.push([n, n + i, n + i + 1]);
    }
    for (i = 0; i < n; i++) {
      var j = (i + 1) % n;
      faces.push([i, j, n + j, n + i]);
    }
    return { vertices: verts, faces: faces };
  }

  function fbExtrudeShape(p) {
    return extrudePolygon(
      shape2DPoints(p.shape || 'star', num(p.size, 1)), num(p.depth, 0.6));
  }

  var FALLBACK_PRIMITIVES = {
    box: fbBox, plane: fbPlane, sphere: fbSphere, cylinder: fbCylinder,
    cone: fbCone, torus: fbTorus, pyramid: fbPyramid, prism: fbPrism,
    icosphere: fbIcosphere, lathe: fbLathe, extrudeShape2D: fbExtrudeShape
  };

  /* ================================================================ */
  /* 內建後備編輯操作                                                  */
  /* ================================================================ */

  /* 擠出單一面：複製面頂點沿法線偏移、建立側牆、原面移至新位置。 */
  function fbExtrudeFace(mesh, faceIndex, distance) {
    var m = cloneMesh(mesh);
    var face = m.faces[faceIndex];
    if (!face) return m;
    var n = faceNormal(m.vertices, face);
    var offset = vScale(n, num(distance, 0.5));
    var newIdx = face.map(function (idx) {
      m.vertices.push(vAdd(m.vertices[idx], offset));
      return m.vertices.length - 1;
    });
    for (var i = 0; i < face.length; i++) {
      var j = (i + 1) % face.length;
      m.faces.push([face[i], face[j], newIdx[j], newIdx[i]]);
    }
    m.faces[faceIndex] = newIdx;
    return m;
  }

  /* 細分：每面以面心扇形切分（多邊形面 -> n 個四邊形需邊中點；
     此處採面心 + 邊中點的 Catmull-Clark 拓撲但不平滑位置，示意）。 */
  function fbSubdivide(mesh) {
    var src = cloneMesh(mesh);
    var verts = src.vertices.map(function (v) { return v.slice(); });
    var faces = [];
    var edgeMid = {};
    function midpoint(a, b) {
      var key = a < b ? a + '_' + b : b + '_' + a;
      if (edgeMid[key] !== undefined) return edgeMid[key];
      verts.push(vLerp(src.vertices[a], src.vertices[b], 0.5));
      edgeMid[key] = verts.length - 1;
      return edgeMid[key];
    }
    for (var i = 0; i < src.faces.length; i++) {
      var face = src.faces[i];
      var centroid = faceCentroid(src.vertices, face);
      verts.push(centroid);
      var ci = verts.length - 1;
      for (var k = 0; k < face.length; k++) {
        var a = face[k];
        var b = face[(k + 1) % face.length];
        var prev = face[(k + face.length - 1) % face.length];
        faces.push([a, midpoint(a, b), ci, midpoint(prev, a)]);
      }
    }
    return { vertices: verts, faces: faces };
  }

  /* 倒角示意：把每個頂點沿「相鄰面心平均方向」內縮，
     近似切角效果；非真正的邊倒角，介面標示示意。 */
  function fbBevelLite(mesh, amount) {
    var m = cloneMesh(mesh);
    var amt = clamp(num(amount, 0.12), 0, 0.9);
    var sums = m.vertices.map(function () { return [0, 0, 0]; });
    var counts = m.vertices.map(function () { return 0; });
    var bbox = meshBBox(m.vertices);
    var diag = Math.max(0.001, vLen(bbox.size));
    for (var i = 0; i < m.faces.length; i++) {
      var face = m.faces[i];
      var c = faceCentroid(m.vertices, face);
      for (var k = 0; k < face.length; k++) {
        var idx = face[k];
        sums[idx] = vAdd(sums[idx], c);
        counts[idx]++;
      }
    }
    for (var v = 0; v < m.vertices.length; v++) {
      if (!counts[v]) continue;
      var avg = vScale(sums[v], 1 / counts[v]);
      var dir = vSub(avg, m.vertices[v]);
      var len = vLen(dir);
      if (len < 1e-9) continue;
      var step = Math.min(len * amt, diag * 0.08 * amt * 4);
      m.vertices[v] = vAdd(m.vertices[v], vScale(dir, step / len));
    }
    return m;
  }

  /* Laplacian 平滑：頂點朝鄰居平均移動一小步。 */
  function fbSmooth(mesh, iterations, factor) {
    var m = cloneMesh(mesh);
    var iters = clamp(Math.round(num(iterations, 2)), 1, 20);
    var lam = clamp(num(factor, 0.4), 0.01, 1);
    var neighbors = m.vertices.map(function () { return {}; });
    m.faces.forEach(function (face) {
      for (var i = 0; i < face.length; i++) {
        var a = face[i], b = face[(i + 1) % face.length];
        neighbors[a][b] = true;
        neighbors[b][a] = true;
      }
    });
    for (var step = 0; step < iters; step++) {
      var next = m.vertices.map(function (v, idx) {
        var keys = Object.keys(neighbors[idx]);
        if (!keys.length) return v.slice();
        var avg = [0, 0, 0];
        keys.forEach(function (key) {
          var nv = m.vertices[Number(key)];
          avg[0] += nv[0]; avg[1] += nv[1]; avg[2] += nv[2];
        });
        avg = vScale(avg, 1 / keys.length);
        return vLerp(v, avg, lam);
      });
      m.vertices = next;
    }
    return m;
  }

  /* 鏡射：沿軸翻轉座標並反轉面序以維持朝外法線。 */
  function fbMirror(mesh, axis) {
    var m = cloneMesh(mesh);
    var k = axis === 'x' ? 0 : (axis === 'y' ? 1 : 2);
    m.vertices = m.vertices.map(function (v) {
      var out = v.slice();
      out[k] = -out[k];
      return out;
    });
    m.faces = m.faces.map(function (f) { return f.slice().reverse(); });
    return m;
  }

  /* 焊接：合併距離小於容差的頂點並移除退化面。 */
  function fbWeld(mesh, tolerance) {
    var m = cloneMesh(mesh);
    var tol = Math.max(1e-6, num(tolerance, 0.001));
    var cell = tol;
    var grid = {};
    var remap = new Array(m.vertices.length);
    var verts = [];
    function keyOf(v) {
      return Math.floor(v[0] / cell) + ',' + Math.floor(v[1] / cell) +
        ',' + Math.floor(v[2] / cell);
    }
    for (var i = 0; i < m.vertices.length; i++) {
      var v = m.vertices[i];
      var found = -1;
      /* 檢查自身與相鄰 26 個格子，避免邊界漏合併 */
      outer:
      for (var dx = -1; dx <= 1; dx++) {
        for (var dy = -1; dy <= 1; dy++) {
          for (var dz = -1; dz <= 1; dz++) {
            var key = (Math.floor(v[0] / cell) + dx) + ',' +
              (Math.floor(v[1] / cell) + dy) + ',' +
              (Math.floor(v[2] / cell) + dz);
            var bucket = grid[key];
            if (!bucket) continue;
            for (var b = 0; b < bucket.length; b++) {
              if (vDist(verts[bucket[b]], v) <= tol) {
                found = bucket[b];
                break outer;
              }
            }
          }
        }
      }
      if (found >= 0) {
        remap[i] = found;
      } else {
        remap[i] = verts.length;
        verts.push(v.slice());
        var k2 = keyOf(v);
        if (!grid[k2]) grid[k2] = [];
        grid[k2].push(remap[i]);
      }
    }
    var faces = [];
    m.faces.forEach(function (face) {
      var mapped = [];
      face.forEach(function (idx) {
        var r = remap[idx];
        if (mapped[mapped.length - 1] !== r) mapped.push(r);
      });
      if (mapped.length > 1 && mapped[0] === mapped[mapped.length - 1]) {
        mapped.pop();
      }
      var uniq = {};
      mapped.forEach(function (idx) { uniq[idx] = true; });
      if (Object.keys(uniq).length >= 3) faces.push(mapped);
    });
    return { vertices: verts, faces: faces };
  }

  function fbFlipNormals(mesh) {
    var m = cloneMesh(mesh);
    m.faces = m.faces.map(function (f) { return f.slice().reverse(); });
    return m;
  }

  /* 合併多個網格（各自套用平移偏移），回傳單一網格。 */
  function fbMergeMeshes(items) {
    var verts = [], faces = [];
    items.forEach(function (item) {
      var mesh = item.mesh || item;
      var offset = item.offset || [0, 0, 0];
      var base = verts.length;
      meshVertices(mesh).forEach(function (v) {
        verts.push([v[0] + offset[0], v[1] + offset[1], v[2] + offset[2]]);
      });
      meshFaces(mesh).forEach(function (f) {
        faces.push(f.map(function (i) { return i + base; }));
      });
    });
    return { vertices: verts, faces: faces };
  }

  /* 雕刻示意：在中心點周圍以平滑衰減移動頂點。
     mode: raise（沿法線抬起）/ lower（壓下）/ smooth（朝鄰居平均）/
     inflate（沿頂點法線膨脹）/ pinch（朝中心收縮）。 */
  function fbSculpt(mesh, center, radius, strength, mode) {
    var m = cloneMesh(mesh);
    var r = Math.max(0.01, num(radius, 0.6));
    var s = num(strength, 0.15);
    var normals = localVertexNormals(m);
    var avg = null;
    if (mode === 'smooth') {
      avg = [0, 0, 0];
      var count = 0;
      m.vertices.forEach(function (v) {
        if (vDist(v, center) <= r) {
          avg = vAdd(avg, v); count++;
        }
      });
      if (count) avg = vScale(avg, 1 / count);
    }
    for (var i = 0; i < m.vertices.length; i++) {
      var v = m.vertices[i];
      var d = vDist(v, center);
      if (d > r) continue;
      var falloff = 0.5 + 0.5 * Math.cos(Math.PI * d / r);
      var amt = s * falloff;
      if (mode === 'lower') {
        m.vertices[i] = vSub(v, vScale(normals[i], amt));
      } else if (mode === 'inflate') {
        m.vertices[i] = vAdd(v, vScale(normals[i], amt * 0.7));
      } else if (mode === 'pinch') {
        m.vertices[i] = vLerp(v, center, clamp(amt * 0.6, 0, 0.9));
      } else if (mode === 'smooth' && avg) {
        m.vertices[i] = vLerp(v, avg, clamp(Math.abs(amt), 0, 0.8));
      } else {
        m.vertices[i] = vAdd(v, vScale(normals[i], amt));
      }
    }
    return m;
  }

  /* ================================================================ */
  /* 相機與投影（純函式，可無 DOM 測試）                                */
  /* 軌道相機：azimuth（方位角，度）、elevation（仰角，度）、            */
  /* distance（距離）、target（注視點）、fov（垂直視角，度）。          */
  /* ================================================================ */

  function makeOrbitCamera() {
    return {
      azimuth: -38, elevation: 24, distance: 9,
      target: [0, 0.6, 0], fov: 45, near: 0.05, far: 200
    };
  }

  function cameraEye(cam) {
    var az = deg2rad(cam.azimuth), el = deg2rad(cam.elevation);
    var d = Math.max(0.1, cam.distance);
    return [
      cam.target[0] + d * Math.cos(el) * Math.sin(az),
      cam.target[1] + d * Math.sin(el),
      cam.target[2] + d * Math.cos(el) * Math.cos(az)
    ];
  }

  /* 相機基底：forward（視線方向）、right、up。 */
  function cameraBasis(cam) {
    var eye = cameraEye(cam);
    var forward = vNorm(vSub(cam.target, eye));
    var worldUp = Math.abs(forward[1]) > 0.999 ? [0, 0, 1] : [0, 1, 0];
    var right = vNorm(vCross(forward, worldUp));
    var up = vCross(right, forward);
    return { eye: eye, forward: forward, right: right, up: up };
  }

  /* 世界座標 -> 視埠座標。回傳 {x, y, depth, behind}，
     depth 為沿視線距離（越大越遠），behind 表示在近平面後。 */
  function projectPoint(cam, basis, p, width, height) {
    var rel = vSub(p, basis.eye);
    var depth = vDot(rel, basis.forward);
    var focal = (height / 2) / Math.tan(deg2rad(cam.fov) / 2);
    if (depth < cam.near) {
      return { x: width / 2, y: height / 2, depth: depth, behind: true };
    }
    var x = vDot(rel, basis.right);
    var y = vDot(rel, basis.up);
    return {
      x: width / 2 + x * focal / depth,
      y: height / 2 - y * focal / depth,
      depth: depth,
      behind: false
    };
  }

  /* 視埠像素 -> 世界射線（原點為相機位置）。 */
  function screenRay(cam, basis, px, py, width, height) {
    var focal = (height / 2) / Math.tan(deg2rad(cam.fov) / 2);
    var nx = (px - width / 2) / focal;
    var ny = (height / 2 - py) / focal;
    var dir = vNorm(vAdd(basis.forward,
      vAdd(vScale(basis.right, nx), vScale(basis.up, ny))));
    return { origin: basis.eye.slice(), direction: dir };
  }

  /* Möller–Trumbore 射線／三角形求交，回傳距離 t 或 null。 */
  function rayTriangle(origin, dir, a, b, c) {
    var e1 = vSub(b, a), e2 = vSub(c, a);
    var p = vCross(dir, e2);
    var det = vDot(e1, p);
    if (Math.abs(det) < 1e-12) return null;
    var inv = 1 / det;
    var tv = vSub(origin, a);
    var u = vDot(tv, p) * inv;
    if (u < -1e-9 || u > 1 + 1e-9) return null;
    var q = vCross(tv, e1);
    var v = vDot(dir, q) * inv;
    if (v < -1e-9 || u + v > 1 + 1e-9) return null;
    var t = vDot(e2, q) * inv;
    return t > 1e-9 ? t : null;
  }

  /* 對已變換至世界座標的網格做射線求交，
     回傳 {faceIndex, distance, point} 或 null。 */
  function raycastWorldMesh(worldVerts, faces, origin, dir) {
    var best = null;
    for (var i = 0; i < faces.length; i++) {
      var tris = triangulateFace(faces[i]);
      for (var t = 0; t < tris.length; t++) {
        var a = worldVerts[tris[t][0]];
        var b = worldVerts[tris[t][1]];
        var c = worldVerts[tris[t][2]];
        if (!a || !b || !c) continue;
        var hit = rayTriangle(origin, dir, a, b, c);
        if (hit !== null && (!best || hit < best.distance)) {
          best = {
            faceIndex: i,
            distance: hit,
            point: vAdd(origin, vScale(dir, hit))
          };
        }
      }
    }
    return best;
  }

  /* 平面著色（後備）：環境光 + Lambert 漫反射 + Blinn-Phong 高光，
     粗糙度控制高光銳利度，金屬度把高光染上材質色並降低漫反射。 */
  function shadeColor(baseRgb, normal, lightDir, viewDir, material) {
    var rough = clamp(num(material && material.roughness, 0.55), 0, 1);
    var metal = clamp(num(material && material.metalness, 0), 0, 1);
    var n = vNorm(normal);
    var l = vNorm(lightDir);
    var diffuse = Math.max(0, vDot(n, l));
    var ambient = 0.24;
    var lit = ambient + diffuse * 0.85;
    var col = scaleColor(baseRgb, lit * (1 - metal * 0.55));
    var half = vNorm(vAdd(l, vNorm(viewDir)));
    var specPower = 8 + (1 - rough) * 140;
    var spec = Math.pow(Math.max(0, vDot(n, half)), specPower) *
      (0.12 + (1 - rough) * 0.55) * (diffuse > 0 ? 1 : 0);
    var specColor = mixColor([255, 255, 255], baseRgb, metal * 0.85);
    col = vAdd(col, scaleColor(specColor, spec));
    return [clamp255(col[0]), clamp255(col[1]), clamp255(col[2])];
  }

  /* ================================================================ */
  /* 核心模組橋接層                                                    */
  /* KOS.pro.modeler 由 pro-modeler.js 提供；所有呼叫都包 try/catch    */
  /* 並驗證結果形狀，失敗時退回內建後備實作。                            */
  /* ================================================================ */

  function core() {
    return (KOS.pro && KOS.pro.modeler) || null;
  }

  function coreFn(name) {
    var m = core();
    return m && typeof m[name] === 'function' ? m[name] : null;
  }

  /* 依序嘗試多種參數簽名呼叫核心函式，以 validate 驗證結果；
     全部失敗回傳 undefined。呼叫前先深複製網格參數，
     避免失敗的嘗試部分竄改原始網格。 */
  function tryCoreCalls(fn, argSets, validate) {
    if (!fn) return undefined;
    for (var i = 0; i < argSets.length; i++) {
      try {
        var result = fn.apply(null, argSets[i]);
        if (validate(result)) return result;
      } catch (e) { /* 嘗試下一種簽名 */ }
    }
    return undefined;
  }

  /* 基本體定義：中文名、圖示、參數欄位（供參數面板產生滑桿）。 */
  var PRIMITIVES = [
    { kind: 'box', label: '立方體', icon: '⬛', params: [
      { key: 'width', label: '寬', min: 0.1, max: 8, step: 0.1, def: 2 },
      { key: 'height', label: '高', min: 0.1, max: 8, step: 0.1, def: 2 },
      { key: 'depth', label: '深', min: 0.1, max: 8, step: 0.1, def: 2 } ] },
    { kind: 'sphere', label: '球體', icon: '⚪', params: [
      { key: 'radius', label: '半徑', min: 0.1, max: 5, step: 0.05, def: 1.1 },
      { key: 'widthSegments', label: '經線段數', min: 4, max: 64, step: 1, def: 24 },
      { key: 'heightSegments', label: '緯線段數', min: 3, max: 48, step: 1, def: 16 } ] },
    { kind: 'cylinder', label: '圓柱', icon: '🛢️', params: [
      { key: 'radiusTop', label: '上半徑', min: 0, max: 4, step: 0.05, def: 0.8 },
      { key: 'radiusBottom', label: '下半徑', min: 0, max: 4, step: 0.05, def: 0.8 },
      { key: 'height', label: '高', min: 0.1, max: 8, step: 0.1, def: 2.2 },
      { key: 'radialSegments', label: '側面段數', min: 3, max: 64, step: 1, def: 24 } ] },
    { kind: 'cone', label: '圓錐', icon: '🔺', params: [
      { key: 'radius', label: '半徑', min: 0.1, max: 4, step: 0.05, def: 1 },
      { key: 'height', label: '高', min: 0.1, max: 8, step: 0.1, def: 2.2 },
      { key: 'radialSegments', label: '側面段數', min: 3, max: 64, step: 1, def: 24 } ] },
    { kind: 'torus', label: '環面', icon: '⭕', params: [
      { key: 'radius', label: '主半徑', min: 0.2, max: 4, step: 0.05, def: 1.1 },
      { key: 'tube', label: '管半徑', min: 0.05, max: 2, step: 0.05, def: 0.38 },
      { key: 'radialSegments', label: '管段數', min: 3, max: 48, step: 1, def: 16 },
      { key: 'tubularSegments', label: '環段數', min: 3, max: 96, step: 1, def: 36 } ] },
    { kind: 'plane', label: '平面', icon: '▭', params: [
      { key: 'width', label: '寬', min: 0.2, max: 12, step: 0.2, def: 4 },
      { key: 'depth', label: '深', min: 0.2, max: 12, step: 0.2, def: 4 },
      { key: 'segmentsX', label: 'X 段數', min: 1, max: 32, step: 1, def: 6 },
      { key: 'segmentsZ', label: 'Z 段數', min: 1, max: 32, step: 1, def: 6 } ] },
    { kind: 'pyramid', label: '金字塔', icon: '🔼', params: [
      { key: 'base', label: '底邊', min: 0.2, max: 8, step: 0.1, def: 2.4 },
      { key: 'height', label: '高', min: 0.1, max: 8, step: 0.1, def: 2 } ] },
    { kind: 'prism', label: '稜柱', icon: '◭', params: [
      { key: 'width', label: '寬', min: 0.2, max: 8, step: 0.1, def: 2.2 },
      { key: 'height', label: '高', min: 0.1, max: 8, step: 0.1, def: 1.8 },
      { key: 'depth', label: '深', min: 0.1, max: 8, step: 0.1, def: 2.4 } ] },
    { kind: 'icosphere', label: '二十面球', icon: '💎', params: [
      { key: 'radius', label: '半徑', min: 0.1, max: 5, step: 0.05, def: 1.1 },
      { key: 'detail', label: '細分層級', min: 0, max: 4, step: 1, def: 2 } ] },
    { kind: 'lathe', label: '車削', icon: '🏺', params: [
      { key: 'profile', label: '輪廓', type: 'select', def: 'vase',
        options: [ ['vase', '花瓶'], ['goblet', '酒杯'],
                   ['bowl', '碗'], ['lamp', '燈罩'] ] },
      { key: 'scale', label: '縮放', min: 0.2, max: 4, step: 0.1, def: 1.2 },
      { key: 'segments', label: '旋轉段數', min: 6, max: 96, step: 1, def: 36 } ] },
    { kind: 'extrudeShape2D', label: '2D 擠出', icon: '⭐', params: [
      { key: 'shape', label: '形狀', type: 'select', def: 'star',
        options: [ ['star', '星形'], ['heart', '愛心'],
                   ['gear', '齒輪'], ['cross', '十字'] ] },
      { key: 'size', label: '大小', min: 0.2, max: 4, step: 0.1, def: 1.1 },
      { key: 'depth', label: '厚度', min: 0.05, max: 4, step: 0.05, def: 0.6 } ] }
  ];

  function primitiveDef(kind) {
    for (var i = 0; i < PRIMITIVES.length; i++) {
      if (PRIMITIVES[i].kind === kind) return PRIMITIVES[i];
    }
    return null;
  }

  function defaultParams(kind) {
    var def = primitiveDef(kind);
    var out = {};
    if (!def) return out;
    def.params.forEach(function (p) { out[p.key] = p.def; });
    return out;
  }

  /* 位置參數猜測表：核心若採位置參數，依此順序傳入。 */
  var POSITIONAL_ARGS = {
    box: ['width', 'height', 'depth'],
    plane: ['width', 'depth', 'segmentsX', 'segmentsZ'],
    sphere: ['radius', 'widthSegments', 'heightSegments'],
    cylinder: ['radiusTop', 'radiusBottom', 'height', 'radialSegments'],
    cone: ['radius', 'height', 'radialSegments'],
    torus: ['radius', 'tube', 'radialSegments', 'tubularSegments'],
    pyramid: ['base', 'height'],
    prism: ['width', 'height', 'depth'],
    icosphere: ['radius', 'detail']
  };

  /* 建立基本體網格：先試核心（選項物件 -> 位置參數），
     驗證網格有效且包圍盒非退化；失敗退回內建後備。 */
  function createPrimitiveMesh(kind, params) {
    var p = {};
    var defaults = defaultParams(kind);
    Object.keys(defaults).forEach(function (k) { p[k] = defaults[k]; });
    if (params) {
      Object.keys(params).forEach(function (k) { p[k] = params[k]; });
    }
    var fn = coreFn(kind);
    if (fn) {
      /* 核心基本體採位置參數（box(width,height,depth) 等），
         必須先試位置參數：選項物件傳入時核心會以預設值
         產生有效但尺寸錯誤的網格，驗證無法分辨。 */
      var argSets = [];
      var order = POSITIONAL_ARGS[kind];
      if (order) {
        argSets.push(order.map(function (k) { return p[k]; }));
      }
      if (kind === 'lathe') {
        var prof = LATHE_PROFILES[p.profile] || LATHE_PROFILES.vase;
        argSets.push([prof.points.map(function (pt) {
          return [pt[0] * num(p.scale, 1), pt[1] * num(p.scale, 1)];
        }), p.segments]);
      }
      if (kind === 'extrudeShape2D') {
        argSets.push([shape2DPoints(p.shape, num(p.size, 1)), p.depth]);
      }
      argSets.push([deepClone(p)]);
      var mesh = tryCoreCalls(fn, argSets, function (result) {
        if (!isValidMesh(result)) return false;
        var bbox = meshBBox(meshVertices(result));
        return vLen(bbox.size) > 1e-6;
      });
      if (mesh !== undefined) return normalizeMesh(mesh);
    }
    var fallback = FALLBACK_PRIMITIVES[kind] || fbBox;
    return fallback(p);
  }

  /* ================================================================ */
  /* 場景與物件轉接層                                                  */
  /* 場景預期 { objects: [...] }；物件預期 { id, name, mesh,           */
  /* position, rotation, scale, material, visible }。                  */
  /* 本層容忍 children/items 陣列與 geometry 欄位等變體。               */
  /* ================================================================ */

  function sceneObjects(scene) {
    if (!scene) return [];
    if (Array.isArray(scene)) return scene;
    if (Array.isArray(scene.objects)) return scene.objects;
    if (Array.isArray(scene.children)) return scene.children;
    if (Array.isArray(scene.items)) return scene.items;
    scene.objects = [];
    return scene.objects;
  }

  function objectMesh(obj) {
    if (!obj) return null;
    if (isValidMesh(obj.mesh)) return obj.mesh;
    if (isValidMesh(obj.geometry)) return obj.geometry;
    if (isValidMesh(obj)) return obj;
    return obj.mesh || obj.geometry || null;
  }

  function setObjectMesh(obj, mesh) {
    var normalized = normalizeMesh(mesh);
    if (Array.isArray(obj.vertices) && Array.isArray(obj.faces)) {
      /* 核心物件本身即網格：把新幾何寫回物件本體，
         確保核心 exportOBJ / serialize 讀到最新形狀。 */
      obj.vertices = normalized.vertices;
      obj.faces = normalized.faces;
      if (obj.faceMaterials &&
          obj.faceMaterials.length !== normalized.faces.length) {
        delete obj.faceMaterials;
      }
      if (obj.uvs && obj.uvs.length !== normalized.vertices.length) {
        delete obj.uvs;
      }
      delete obj.mesh;
    } else if (obj.geometry !== undefined && obj.mesh === undefined) {
      obj.geometry = normalized;
    } else {
      obj.mesh = normalized;
    }
  }

  var DEFAULT_MATERIAL = {
    name: '預設', color: '#7fb2e5', roughness: 0.55, metalness: 0.05
  };

  /* 補齊物件缺少的欄位（id／名稱／變換／材質／可見性），
     保留核心已給的表示形式。 */
  function ensureObjectFields(obj, fallbackName) {
    if (!obj.id) obj.id = uid('obj');
    if (!obj.name) obj.name = fallbackName || '物件';
    /* 核心物件把變換放在 obj.transform.{position,rotation,scale}；
       在物件上安裝存取器，讓本檔的 obj.position 等寫法與
       transform 保持同步，核心匯出／序列化不會讀到舊值。 */
    if (!obj.transform || typeof obj.transform !== 'object') {
      obj.transform = {
        position: readVec(obj.position, [0, 0, 0]),
        rotation: readVec(obj.rotation, [0, 0, 0]),
        scale: readVec(obj.scale, [1, 1, 1])
      };
    } else {
      if (obj.transform.position === undefined) {
        obj.transform.position = readVec(obj.position, [0, 0, 0]);
      }
      if (obj.transform.rotation === undefined) {
        obj.transform.rotation = readVec(obj.rotation, [0, 0, 0]);
      }
      if (obj.transform.scale === undefined) {
        obj.transform.scale = readVec(obj.scale, [1, 1, 1]);
      }
    }
    ['position', 'rotation', 'scale'].forEach(function (key) {
      var desc = Object.getOwnPropertyDescriptor(obj, key);
      if (desc && desc.get) return;
      try {
        Object.defineProperty(obj, key, {
          enumerable: true,
          configurable: true,
          get: function () { return obj.transform[key]; },
          set: function (value) { obj.transform[key] = value; }
        });
      } catch (e) {
        obj[key] = obj.transform[key];
      }
    });
    if (obj.visible === undefined) obj.visible = true;
    if (!obj.material || typeof obj.material !== 'object') {
      obj.material = deepClone(DEFAULT_MATERIAL);
    } else {
      if (obj.material.color === undefined) {
        obj.material.color = DEFAULT_MATERIAL.color;
      }
      if (obj.material.roughness === undefined) obj.material.roughness = 0.55;
      if (obj.material.metalness === undefined) obj.material.metalness = 0.05;
    }
    return obj;
  }

  function createSceneSafe() {
    var fn = coreFn('createScene');
    if (fn) {
      try {
        var scene = fn();
        if (scene && typeof scene === 'object') {
          sceneObjects(scene);
          return scene;
        }
      } catch (e) { /* 退回本地場景 */ }
    }
    return { objects: [] };
  }

  /* 把網格包裝為場景物件並加入場景；優先用核心 addObject，
     驗證物件確實進入場景，否則直接推入物件陣列。 */
  function addMeshToScene(scene, mesh, name, material) {
    var obj = ensureObjectFields({
      id: uid('obj'),
      name: name || '物件',
      mesh: normalizeMesh(mesh),
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      visible: true,
      material: material ? deepClone(material) : deepClone(DEFAULT_MATERIAL)
    }, name);
    var fn = coreFn('addObject');
    if (fn) {
      var before = sceneObjects(scene).length;
      /* 核心簽名：addObject(scene, mesh, {name, material, ...})，
         會複製網格後推入 scene.objects 並回傳新物件。 */
      var attempts = [
        function () {
          return fn(scene, obj.mesh,
            { name: obj.name, material: deepClone(obj.material) });
        },
        function () { return fn(scene, obj.mesh); },
        function () { return fn(scene, obj); }
      ];
      for (var i = 0; i < attempts.length; i++) {
        try {
          var returned = attempts[i]();
          var list = sceneObjects(scene);
          if (list.length > before) {
            var added = list[list.length - 1];
            if (added !== obj) {
              /* 核心建立了自己的物件包裝：把我們的欄位併入 */
              if (!objectMesh(added) || !isValidMesh(objectMesh(added))) {
                setObjectMesh(added, obj.mesh);
              }
              ensureObjectFields(added, obj.name);
              added.name = obj.name;
              added.material = deepClone(obj.material);
              return added;
            }
            return obj;
          }
          if (returned && typeof returned === 'object' &&
              objectMesh(returned)) {
            ensureObjectFields(returned, obj.name);
            list.push(returned);
            return returned;
          }
        } catch (e) { /* 嘗試下一種簽名 */ }
      }
    }
    sceneObjects(scene).push(obj);
    return obj;
  }

  function removeObjectFromScene(scene, obj) {
    var list = sceneObjects(scene);
    var idx = list.indexOf(obj);
    var fn = coreFn('removeObject');
    if (fn && idx >= 0) {
      var attempts = [
        function () { return fn(scene, obj); },
        function () { return fn(scene, obj.id); },
        function () { return fn(scene, idx); }
      ];
      for (var i = 0; i < attempts.length; i++) {
        try {
          attempts[i]();
          if (sceneObjects(scene).indexOf(obj) < 0) return true;
        } catch (e) { /* 嘗試下一種簽名 */ }
      }
    }
    if (idx >= 0) list.splice(idx, 1);
    return idx >= 0;
  }

  /* 示範場景：優先核心 demoScene，驗證含有效物件；
     否則本地組裝（地面＋球＋環＋金字塔＋車削花瓶）。 */
  function demoSceneSafe() {
    var fn = coreFn('demoScene');
    if (fn) {
      try {
        var scene = fn();
        if (scene && typeof scene === 'object') {
          var list = sceneObjects(scene);
          var valid = list.filter(function (o) {
            return isValidMesh(objectMesh(o));
          });
          if (valid.length) {
            list.forEach(function (o, i) {
              ensureObjectFields(o, '示範物件 ' + (i + 1));
            });
            return scene;
          }
        }
      } catch (e) { /* 退回本地示範場景 */ }
    }
    var local = { objects: [] };
    var ground = addMeshToScene(local,
      createPrimitiveMesh('plane', { width: 9, depth: 9, segmentsX: 8, segmentsZ: 8 }),
      '地面', { name: '地面', color: '#3d4a3a', roughness: 0.95, metalness: 0 });
    writeVec(ground, 'position', [0, -1.2, 0]);
    var ball = addMeshToScene(local,
      createPrimitiveMesh('sphere', { radius: 1.05 }),
      '球體', { name: '紅漆', color: '#d9534f', roughness: 0.3, metalness: 0.1 });
    writeVec(ball, 'position', [-1.7, 0, 0.4]);
    var ring = addMeshToScene(local,
      createPrimitiveMesh('torus', { radius: 1.05, tube: 0.36 }),
      '環面', { name: '金屬', color: '#d8b25a', roughness: 0.25, metalness: 0.9 });
    writeVec(ring, 'position', [1.7, 0.15, -0.3]);
    writeVec(ring, 'rotation', [62, 0, 18]);
    var pyr = addMeshToScene(local,
      createPrimitiveMesh('pyramid', { base: 1.9, height: 2.1 }),
      '金字塔', { name: '砂岩', color: '#cbb27a', roughness: 0.9, metalness: 0 });
    writeVec(pyr, 'position', [0.1, -0.15, -2.1]);
    var vase = addMeshToScene(local,
      createPrimitiveMesh('lathe', { profile: 'vase', scale: 1.05 }),
      '花瓶', { name: '青瓷', color: '#6fb3a6', roughness: 0.35, metalness: 0.05 });
    writeVec(vase, 'position', [0.2, 0, 1.9]);
    var cube = addMeshToScene(local,
      createPrimitiveMesh('box', { width: 1.2, height: 1.2, depth: 1.2 }),
      '立方體', { name: '藍塑膠', color: '#4a7fd4', roughness: 0.5, metalness: 0.05 });
    writeVec(cube, 'position', [-2.6, -0.55, -1.9]);
    writeVec(cube, 'rotation', [0, 32, 0]);
    return local;
  }

  /* ================================================================ */
  /* 材質預設（核心 MATERIALS 優先，否則本地清單）                      */
  /* ================================================================ */

  var FALLBACK_MATERIALS = [
    { name: '藍塑膠', color: '#4a7fd4', roughness: 0.5, metalness: 0.05 },
    { name: '紅漆', color: '#d9534f', roughness: 0.3, metalness: 0.1 },
    { name: '青瓷', color: '#6fb3a6', roughness: 0.35, metalness: 0.05 },
    { name: '砂岩', color: '#cbb27a', roughness: 0.9, metalness: 0 },
    { name: '金屬金', color: '#d8b25a', roughness: 0.25, metalness: 0.9 },
    { name: '金屬銀', color: '#c9ced6', roughness: 0.3, metalness: 0.95 },
    { name: '銅', color: '#b87333', roughness: 0.35, metalness: 0.9 },
    { name: '霧面黑', color: '#2b2e33', roughness: 0.85, metalness: 0.2 },
    { name: '珍珠白', color: '#eef0f2', roughness: 0.2, metalness: 0.1 },
    { name: '木紋棕', color: '#8a5a33', roughness: 0.8, metalness: 0 },
    { name: '草綠', color: '#5d9c59', roughness: 0.85, metalness: 0 },
    { name: '紫晶', color: '#8e6cc8', roughness: 0.25, metalness: 0.3 }
  ];

  function materialPresets() {
    var m = core();
    var raw = m && m.MATERIALS;
    var list = [];
    function pushMaterial(name, mat) {
      if (!mat || typeof mat !== 'object') return;
      var rgb = normalizeColor(mat.color);
      if (!rgb) return;
      list.push({
        name: mat.name || name || '材質',
        color: rgbToHex(rgb),
        roughness: clamp(num(mat.roughness, 0.55), 0, 1),
        metalness: clamp(num(mat.metalness, 0), 0, 1)
      });
    }
    if (Array.isArray(raw)) {
      raw.forEach(function (mat) { pushMaterial(null, mat); });
    } else if (raw && typeof raw === 'object') {
      Object.keys(raw).forEach(function (key) { pushMaterial(key, raw[key]); });
    }
    return list.length ? list : FALLBACK_MATERIALS.slice();
  }

  /* ================================================================ */
  /* 編輯操作分派：核心優先（驗證結果），失敗退回後備                    */
  /* ================================================================ */

  /* 對網格套用操作並回傳新網格（不修改輸入）。
     op: extrude / subdivide / bevel / smooth / mirror / weld / flip */
  function applyMeshOp(op, mesh, opts) {
    opts = opts || {};
    var src = cloneMesh(mesh);
    var coreName = {
      extrude: 'extrudeFace', subdivide: 'subdivide', bevel: 'bevelLite',
      smooth: 'smoothMesh', mirror: 'mirror', weld: 'weldVertices',
      flip: 'flipNormals'
    }[op];
    var fn = coreName ? coreFn(coreName) : null;
    if (fn) {
      var argSets;
      if (op === 'extrude') {
        var face = src.faces[opts.faceIndex] || [];
        argSets = [
          [cloneMesh(src), opts.faceIndex, opts.distance],
          [cloneMesh(src), face.slice(), opts.distance],
          [cloneMesh(src), { faceIndex: opts.faceIndex, distance: opts.distance }]
        ];
      } else if (op === 'bevel') {
        argSets = [[cloneMesh(src), opts.amount],
                   [cloneMesh(src), { amount: opts.amount }]];
      } else if (op === 'smooth') {
        argSets = [[cloneMesh(src), opts.iterations],
                   [cloneMesh(src), { iterations: opts.iterations }]];
      } else if (op === 'mirror') {
        argSets = [[cloneMesh(src), opts.axis],
                   [cloneMesh(src), { axis: opts.axis }]];
      } else if (op === 'weld') {
        argSets = [[cloneMesh(src), opts.tolerance],
                   [cloneMesh(src), { tolerance: opts.tolerance }]];
      } else {
        argSets = [[cloneMesh(src)]];
      }
      /* 就地修改型核心：傳入複本後檢查複本本身是否被改好 */
      var mutated = cloneMesh(src);
      var allSets = argSets.concat([[mutated].concat(
        argSets[0].slice(1))]);
      var result = tryCoreCalls(fn, allSets, function (r) {
        return isValidMesh(r) || isValidMesh(mutated);
      });
      if (result !== undefined) {
        if (isValidMesh(result)) return normalizeMesh(result);
        if (isValidMesh(mutated)) return normalizeMesh(mutated);
      }
    }
    switch (op) {
      case 'extrude': return fbExtrudeFace(src, opts.faceIndex, opts.distance);
      case 'subdivide': return fbSubdivide(src);
      case 'bevel': return fbBevelLite(src, opts.amount);
      case 'smooth': return fbSmooth(src, opts.iterations, 0.4);
      case 'mirror': return fbMirror(src, opts.axis || 'x');
      case 'weld': return fbWeld(src, opts.tolerance);
      case 'flip': return fbFlipNormals(src);
      default: return src;
    }
  }

  /* 雕刻分派：核心 sculpt 優先；中心點為物件本地座標。 */
  function applySculpt(mesh, center, radius, strength, mode) {
    var src = cloneMesh(mesh);
    var fn = coreFn('sculpt');
    if (fn) {
      /* 核心 sculpt 模式：inflate / smooth / flatten / pinch / grab；
         本檔的 raise / lower 對映為 inflate 正／負強度。 */
      var coreMode = mode;
      var coreStrength = strength;
      if (mode === 'raise') coreMode = 'inflate';
      if (mode === 'lower') { coreMode = 'inflate'; coreStrength = -strength; }
      var argSets = [
        [cloneMesh(src), center.slice(), radius, coreStrength, coreMode]
      ];
      var result = tryCoreCalls(fn, argSets, function (r) {
        return isValidMesh(r);
      });
      if (result !== undefined) return normalizeMesh(result);
    }
    return fbSculpt(src, center, radius, strength, mode);
  }

  /* 統計分派：核心 meshStats 優先，正規化欄位名稱。 */
  function meshStatsSafe(mesh) {
    var fn = coreFn('meshStats');
    if (fn) {
      try {
        var s = fn(cloneMesh(mesh));
        if (s && typeof s === 'object') {
          var local = localMeshStats(mesh);
          var bboxRaw = s.bbox || s.boundingBox || s.bounds;
          var bbox = local.bbox;
          if (bboxRaw && bboxRaw.min && bboxRaw.max) {
            var mn = readVec(bboxRaw.min), mx = readVec(bboxRaw.max);
            bbox = { min: mn, max: mx,
              size: [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]],
              center: [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2,
                       (mn[2] + mx[2]) / 2] };
          }
          return {
            vertexCount: Math.round(num(
              s.vertexCount != null ? s.vertexCount : s.vertices,
              local.vertexCount)),
            faceCount: Math.round(num(
              s.faceCount != null ? s.faceCount : s.faces, local.faceCount)),
            triangleCount: Math.round(num(
              s.triangleCount != null ? s.triangleCount : s.triangles,
              local.triangleCount)),
            surfaceArea: num(
              s.surfaceArea != null ? s.surfaceArea : s.area,
              local.surfaceArea),
            volume: Math.abs(num(s.volume, local.volume)),
            bbox: bbox
          };
        }
      } catch (e) { /* 退回本地統計 */ }
    }
    return localMeshStats(mesh);
  }

  /* 面著色分派：核心 shadeFace 若回傳可辨識顏色則採用，否則本地著色。 */
  function shadeFaceSafe(baseRgb, normal, lightDir, viewDir, material) {
    var fn = coreFn('shadeFace');
    if (fn) {
      /* 核心簽名：shadeFace(normal, lightDir, material, viewDir)，
         回傳 [r,g,b] 0-1。 */
      var attempts = [
        [normal.slice(), lightDir.slice(), material, viewDir.slice()],
        [{ normal: normal.slice(), material: material,
           lightDirection: lightDir.slice(), viewDirection: viewDir.slice() }]
      ];
      for (var i = 0; i < attempts.length; i++) {
        try {
          var r = fn.apply(null, attempts[i]);
          var rgb = normalizeColor(r);
          if (rgb) return rgb;
          if (r && typeof r === 'object' && normalizeColor(r.color)) {
            return normalizeColor(r.color);
          }
        } catch (e) { /* 嘗試下一種簽名 */ }
      }
    }
    return shadeColor(baseRgb, normal, lightDir, viewDir, material);
  }

  /* ================================================================ */
  /* 匯入／匯出：OBJ、STL、場景 JSON（核心優先，本地後備）               */
  /* ================================================================ */

  /* 世界座標頂點（套用物件變換），匯出與渲染共用。 */
  function worldVertices(obj) {
    var mesh = objectMesh(obj);
    var verts = meshVertices(mesh);
    var matrix = objectMatrix(obj);
    return verts.map(function (v) { return transformPoint(obj, matrix, v); });
  }

  function localObjExport(scene) {
    var lines = ['# WhiskyBoss Everything 3D 建模匯出（教學示意）'];
    var offset = 1;
    sceneObjects(scene).forEach(function (obj) {
      var mesh = objectMesh(obj);
      if (!isValidMesh(mesh)) return;
      var verts = worldVertices(obj);
      var faces = meshFaces(mesh);
      lines.push('o ' + String(obj.name || 'object').replace(/\s+/g, '_'));
      verts.forEach(function (v) {
        lines.push('v ' + v[0].toFixed(6) + ' ' + v[1].toFixed(6) +
          ' ' + v[2].toFixed(6));
      });
      faces.forEach(function (f) {
        lines.push('f ' + f.map(function (i) { return i + offset; }).join(' '));
      });
      offset += verts.length;
    });
    return lines.join('\n') + '\n';
  }

  function exportObjSafe(scene) {
    var fn = coreFn('exportOBJ');
    if (fn) {
      var attempts = [
        function () { return fn(scene); },
        function () { return fn(sceneObjects(scene)); }
      ];
      for (var i = 0; i < attempts.length; i++) {
        try {
          var r = attempts[i]();
          if (typeof r === 'string' && /(^|\n)\s*v\s/.test(r)) return r;
        } catch (e) { /* 嘗試下一種簽名 */ }
      }
    }
    return localObjExport(scene);
  }

  /* ASCII STL；回傳字串。核心若回傳二進位（Uint8Array）亦可接受。 */
  function localStlExport(scene) {
    var lines = ['solid kavalan-model'];
    sceneObjects(scene).forEach(function (obj) {
      var mesh = objectMesh(obj);
      if (!isValidMesh(mesh)) return;
      var verts = worldVertices(obj);
      var tris = triangulateMesh(mesh);
      tris.forEach(function (tri) {
        var a = verts[tri[0]], b = verts[tri[1]], c = verts[tri[2]];
        if (!a || !b || !c) return;
        var n = vNorm(vCross(vSub(b, a), vSub(c, a)));
        lines.push('  facet normal ' + n[0].toFixed(6) + ' ' +
          n[1].toFixed(6) + ' ' + n[2].toFixed(6));
        lines.push('    outer loop');
        [a, b, c].forEach(function (v) {
          lines.push('      vertex ' + v[0].toFixed(6) + ' ' +
            v[1].toFixed(6) + ' ' + v[2].toFixed(6));
        });
        lines.push('    endloop');
        lines.push('  endfacet');
      });
    });
    lines.push('endsolid kavalan-model');
    return lines.join('\n') + '\n';
  }

  function exportStlSafe(scene) {
    var fn = coreFn('exportSTL');
    if (fn) {
      var attempts = [
        function () { return fn(scene); },
        function () { return fn(sceneObjects(scene)); }
      ];
      for (var i = 0; i < attempts.length; i++) {
        try {
          var r = attempts[i]();
          if (typeof r === 'string' && r.indexOf('facet') >= 0) return r;
          if (r && typeof r === 'object' &&
              typeof r.byteLength === 'number' && r.byteLength > 84) {
            return r;
          }
        } catch (e) { /* 嘗試下一種簽名 */ }
      }
    }
    return localStlExport(scene);
  }

  /* 本地 OBJ 解析：支援 v / f（含 v/vt/vn 形式與負索引）、
     o/g 分組為多個網格。回傳 [{name, mesh}, ...]。 */
  function localObjImport(text) {
    var verts = [];
    var groups = [];
    var current = { name: '匯入物件', faces: [] };
    groups.push(current);
    String(text || '').split(/\r?\n/).forEach(function (line) {
      var trimmed = line.trim();
      if (!trimmed || trimmed[0] === '#') return;
      var parts = trimmed.split(/\s+/);
      var head = parts[0];
      if (head === 'v' && parts.length >= 4) {
        verts.push([num(parts[1]), num(parts[2]), num(parts[3])]);
      } else if (head === 'f' && parts.length >= 4) {
        var face = [];
        for (var i = 1; i < parts.length; i++) {
          var idx = parseInt(parts[i].split('/')[0], 10);
          if (!isFinite(idx) || idx === 0) continue;
          if (idx < 0) idx = verts.length + idx + 1;
          face.push(idx - 1);
        }
        if (face.length >= 3) current.faces.push(face);
      } else if ((head === 'o' || head === 'g') && parts.length >= 2) {
        if (current.faces.length) {
          current = { name: parts.slice(1).join(' '), faces: [] };
          groups.push(current);
        } else {
          current.name = parts.slice(1).join(' ');
        }
      }
    });
    return groups
      .filter(function (g) { return g.faces.length; })
      .map(function (g) {
        /* 只保留該群組用到的頂點並重新編號 */
        var used = {};
        g.faces.forEach(function (f) {
          f.forEach(function (i) { used[i] = true; });
        });
        var remap = {};
        var outVerts = [];
        Object.keys(used).map(Number).sort(function (a, b) { return a - b; })
          .forEach(function (oldIdx) {
            if (verts[oldIdx]) {
              remap[oldIdx] = outVerts.length;
              outVerts.push(verts[oldIdx].slice());
            }
          });
        var outFaces = g.faces.map(function (f) {
          return f.map(function (i) { return remap[i]; })
            .filter(function (i) { return i !== undefined; });
        }).filter(function (f) { return f.length >= 3; });
        return { name: g.name, mesh: { vertices: outVerts, faces: outFaces } };
      })
      .filter(function (g) { return isValidMesh(g.mesh); });
  }

  /* OBJ 匯入分派：核心 importOBJ 可能回傳網格、物件或場景，逐一辨識。 */
  function importObjSafe(text) {
    var fn = coreFn('importOBJ');
    if (fn) {
      try {
        var r = fn(text);
        if (isValidMesh(r)) {
          return [{ name: '匯入物件', mesh: normalizeMesh(r) }];
        }
        if (r && typeof r === 'object') {
          var list = sceneObjects(r);
          var fromScene = list
            .filter(function (o) { return isValidMesh(objectMesh(o)); })
            .map(function (o) {
              return { name: o.name || '匯入物件',
                       mesh: normalizeMesh(objectMesh(o)) };
            });
          if (fromScene.length) return fromScene;
          if (isValidMesh(objectMesh(r))) {
            return [{ name: r.name || '匯入物件',
                      mesh: normalizeMesh(objectMesh(r)) }];
          }
        }
      } catch (e) { /* 退回本地解析 */ }
    }
    return localObjImport(text);
  }

  /* 場景序列化：核心 serialize 優先（字串或物件皆可），
     否則 JSON 化物件陣列（含網格／變換／材質）。 */
  function serializeSceneSafe(scene) {
    var fn = coreFn('serializeScene') || coreFn('serialize');
    if (fn) {
      try {
        var r = fn(scene);
        if (typeof r === 'string' && r.length > 2) return r;
        if (r && typeof r === 'object') return JSON.stringify(r);
      } catch (e) { /* 退回本地序列化 */ }
    }
    return JSON.stringify({
      app: 'kavalan-pro-3d',
      version: 1,
      objects: sceneObjects(scene).map(function (obj) {
        return {
          id: obj.id,
          name: obj.name,
          mesh: normalizeMesh(objectMesh(obj)),
          position: readVec(obj.position),
          rotation: readVec(obj.rotation),
          scale: readVec(obj.scale, [1, 1, 1]),
          visible: obj.visible !== false,
          material: deepClone(obj.material || DEFAULT_MATERIAL)
        };
      })
    }, null, 2);
  }

  function deserializeSceneSafe(text) {
    var fn = coreFn('deserializeScene') || coreFn('deserialize');
    if (fn) {
      var attempts = [
        function () { return fn(text); },
        function () { return fn(JSON.parse(text)); }
      ];
      for (var i = 0; i < attempts.length; i++) {
        try {
          var scene = attempts[i]();
          if (scene && typeof scene === 'object') {
            var list = sceneObjects(scene);
            if (list.every(function (o) {
              return isValidMesh(objectMesh(o));
            })) {
              list.forEach(function (o, j) {
                ensureObjectFields(o, '物件 ' + (j + 1));
              });
              return scene;
            }
          }
        } catch (e) { /* 嘗試下一種簽名 */ }
      }
    }
    var data = JSON.parse(text);
    var objects = Array.isArray(data) ? data : (data.objects || []);
    var local = { objects: [] };
    objects.forEach(function (raw, i) {
      if (!raw || !isValidMesh(objectMesh(raw))) return;
      var obj = ensureObjectFields(deepClone(raw), '物件 ' + (i + 1));
      setObjectMesh(obj, normalizeMesh(objectMesh(raw)));
      local.objects.push(obj);
    });
    return local;
  }

  /* 陣列複製：沿軸以間距複製 count 份（含原物件共 count+1 份的偏移清單）。
     回傳偏移向量陣列，不含原點。核心 arrayCopy 若可用由 UI 層嘗試。 */
  function arrayOffsets(axis, count, spacing) {
    var k = axis === 'x' ? 0 : (axis === 'y' ? 1 : 2);
    var out = [];
    for (var i = 1; i <= count; i++) {
      var offset = [0, 0, 0];
      offset[k] = spacing * i;
      out.push(offset);
    }
    return out;
  }

  /* ================================================================ */
  /* 樣式（只注入一次，pro3d- 前綴）                                    */
  /* ================================================================ */

  var STYLE_ID = 'pro3d-style';

  function injectStyle() {
    if (typeof document === 'undefined') return;
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = [
      '.pro3d-root{display:flex;flex-direction:column;height:100%;',
      '  background:#171a20;color:#e6e9ef;font-size:13px;overflow:hidden;',
      '  font-family:"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif}',
      '.pro3d-root *{box-sizing:border-box}',
      '.pro3d-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:4px;',
      '  padding:6px 8px;background:#20242e;border-bottom:1px solid #333a47}',
      '.pro3d-toolbar .pro3d-sep{width:1px;height:20px;background:#3a4252;',
      '  margin:0 4px}',
      '.pro3d-btn{background:#2b313e;color:#e6e9ef;border:1px solid #414a5c;',
      '  border-radius:6px;padding:4px 10px;cursor:pointer;font-size:12.5px;',
      '  line-height:1.5;white-space:nowrap}',
      '.pro3d-btn:hover{background:#374052}',
      '.pro3d-btn:active{background:#232833}',
      '.pro3d-btn:disabled{opacity:.4;cursor:default}',
      '.pro3d-btn.pro3d-on{background:#3d6fb4;border-color:#5b8fd0;color:#fff}',
      '.pro3d-btn.pro3d-danger:hover{background:#7a3436;border-color:#a04a4d}',
      '.pro3d-main{flex:1;display:flex;min-height:0}',
      '.pro3d-left{width:196px;flex:none;display:flex;flex-direction:column;',
      '  background:#1d212a;border-right:1px solid #333a47;min-height:0}',
      '.pro3d-right{width:262px;flex:none;overflow-y:auto;background:#1d212a;',
      '  border-left:1px solid #333a47;padding:8px;min-height:0}',
      '.pro3d-viewport{flex:1;position:relative;min-width:0;min-height:0;',
      '  background:#10131a}',
      '.pro3d-canvas{position:absolute;inset:0;width:100%;height:100%;',
      '  display:block;touch-action:none;cursor:grab}',
      '.pro3d-canvas.pro3d-sculpting{cursor:crosshair}',
      '.pro3d-hud{position:absolute;left:8px;top:8px;background:rgba(16,19,26,.78);',
      '  border:1px solid rgba(255,255,255,.14);border-radius:8px;',
      '  padding:6px 10px;font-size:12px;line-height:1.65;pointer-events:none;',
      '  color:#cfd8e6;white-space:pre-line}',
      '.pro3d-hud b{color:#fff}',
      '.pro3d-modebadge{position:absolute;right:8px;top:8px;',
      '  background:rgba(61,111,180,.9);color:#fff;border-radius:999px;',
      '  padding:3px 12px;font-size:12px;pointer-events:none;display:none}',
      '.pro3d-section{margin-bottom:12px;background:#232833;',
      '  border:1px solid #333a47;border-radius:8px;padding:8px 10px}',
      '.pro3d-section h4{margin:0 0 8px;font-size:12.5px;color:#9fb4d8;',
      '  letter-spacing:.06em;font-weight:600}',
      '.pro3d-section h4 .pro3d-tag{color:#e0b34c;font-size:11px;',
      '  margin-left:4px;letter-spacing:0}',
      '.pro3d-left h4{margin:8px 10px 6px;font-size:12.5px;color:#9fb4d8;',
      '  letter-spacing:.06em}',
      '.pro3d-objlist{flex:1;overflow-y:auto;padding:0 6px 6px;min-height:60px}',
      '.pro3d-obj{display:flex;align-items:center;gap:6px;padding:5px 7px;',
      '  border-radius:6px;cursor:pointer;border:1px solid transparent}',
      '.pro3d-obj:hover{background:#262c38}',
      '.pro3d-obj.pro3d-sel{background:#2e3d59;border-color:#46689e}',
      '.pro3d-obj .pro3d-swatch{width:12px;height:12px;border-radius:3px;',
      '  flex:none;border:1px solid rgba(255,255,255,.35)}',
      '.pro3d-obj .pro3d-objname{flex:1;overflow:hidden;text-overflow:ellipsis;',
      '  white-space:nowrap}',
      '.pro3d-obj .pro3d-objmeta{color:#8b96a8;font-size:11px;flex:none}',
      '.pro3d-obj .pro3d-eye{background:none;border:none;color:#aeb9cc;',
      '  cursor:pointer;padding:0 2px;font-size:13px;flex:none}',
      '.pro3d-empty{color:#7d8798;padding:10px 8px;line-height:1.7;font-size:12px}',
      '.pro3d-primgrid{display:grid;grid-template-columns:1fr 1fr;gap:5px;',
      '  padding:0 8px 8px}',
      '.pro3d-prim{background:#2b313e;border:1px solid #414a5c;border-radius:7px;',
      '  color:#e6e9ef;padding:6px 4px;cursor:pointer;font-size:12.5px;',
      '  text-align:center;line-height:1.45}',
      '.pro3d-prim:hover{background:#374052}',
      '.pro3d-prim.pro3d-on{background:#3d6fb4;border-color:#5b8fd0;color:#fff}',
      '.pro3d-row{display:flex;align-items:center;gap:6px;margin:5px 0}',
      '.pro3d-row label{width:64px;flex:none;color:#aeb9cc;font-size:12px}',
      '.pro3d-row input[type=range]{flex:1;min-width:0;accent-color:#5b8fd0}',
      '.pro3d-row input[type=number]{width:62px;flex:none;background:#171a20;',
      '  color:#e6e9ef;border:1px solid #414a5c;border-radius:5px;',
      '  padding:3px 5px;font-size:12px}',
      '.pro3d-row select,.pro3d-row input[type=text]{flex:1;min-width:0;',
      '  background:#171a20;color:#e6e9ef;border:1px solid #414a5c;',
      '  border-radius:5px;padding:4px 6px;font-size:12.5px}',
      '.pro3d-row input[type=color]{width:44px;height:26px;flex:none;',
      '  border:1px solid #414a5c;border-radius:5px;background:#171a20;',
      '  padding:1px;cursor:pointer}',
      '.pro3d-axis{width:16px;flex:none;text-align:center;font-weight:700;',
      '  font-size:12px}',
      '.pro3d-axis-x{color:#e06c60}.pro3d-axis-y{color:#7fc97f}',
      '.pro3d-axis-z{color:#6ea8e0}',
      '.pro3d-btnrow{display:flex;flex-wrap:wrap;gap:5px;margin:6px 0}',
      '.pro3d-btnrow .pro3d-btn{flex:1;text-align:center;padding:4px 4px}',
      '.pro3d-matgrid{display:grid;grid-template-columns:repeat(6,1fr);gap:5px;',
      '  margin:6px 0}',
      '.pro3d-mat{height:26px;border-radius:6px;cursor:pointer;',
      '  border:2px solid transparent;padding:0}',
      '.pro3d-mat:hover{border-color:#8fb3e0}',
      '.pro3d-mat.pro3d-on{border-color:#fff}',
      '.pro3d-stats{font-size:12.5px;line-height:1.85;color:#cfd8e6}',
      '.pro3d-stats b{color:#fff;font-weight:600}',
      '.pro3d-stats .pro3d-k{color:#8b96a8;display:inline-block;width:86px}',
      '.pro3d-hint{color:#7d8798;font-size:11.5px;line-height:1.65;margin:4px 0}',
      '.pro3d-footer{display:flex;justify-content:space-between;gap:10px;',
      '  padding:5px 10px;background:#20242e;border-top:1px solid #333a47;',
      '  color:#8b96a8;font-size:11.5px;flex-wrap:wrap}',
      '.pro3d-status{color:#b9c6da}',
      '@media (max-width:900px){.pro3d-left{width:150px}.pro3d-right{width:216px}}'
    ].join('\n');
    document.head.appendChild(style);
  }

  /* ================================================================ */
  /* 應用程式主體                                                      */
  /* ================================================================ */

  function openModeler(args, win) {
    args = args || {};
    injectStyle();
    var body = win.body;
    body.innerHTML = '';
    body.style.display = 'flex';
    body.style.flexDirection = 'column';
    body.style.height = '100%';
    body.style.overflow = 'hidden';
    body.style.padding = '0';

    var root = document.createElement('div');
    root.className = 'pro3d-root';
    root.tabIndex = 0;
    root.innerHTML = [
      '<div class="pro3d-toolbar">',
      '  <button class="pro3d-btn" data-act="undo" title="復原 (Ctrl+Z)">↩ 復原</button>',
      '  <button class="pro3d-btn" data-act="redo" title="重做 (Ctrl+Y)">↪ 重做</button>',
      '  <span class="pro3d-sep"></span>',
      '  <button class="pro3d-btn" data-act="wire" title="線框模式 (W)">🕸 線框</button>',
      '  <button class="pro3d-btn pro3d-on" data-act="grid" title="地面格線 (G)">▦ 格線</button>',
      '  <button class="pro3d-btn pro3d-on" data-act="axes" title="座標軸">✛ 座標軸</button>',
      '  <button class="pro3d-btn" data-act="verts" title="顯示頂點">• 頂點</button>',
      '  <button class="pro3d-btn" data-act="cull" title="背面剔除">◐ 背面剔除</button>',
      '  <button class="pro3d-btn" data-act="frame" title="框選全部 (F)">⛶ 框選全部</button>',
      '  <span class="pro3d-sep"></span>',
      '  <button class="pro3d-btn" data-act="sculpt" title="雕刻模式 (S，示意)">🗿 雕刻</button>',
      '  <span class="pro3d-sep"></span>',
      '  <button class="pro3d-btn" data-act="demo">🎬 示範場景</button>',
      '  <button class="pro3d-btn pro3d-danger" data-act="clear">🗑 清空</button>',
      '  <span class="pro3d-sep"></span>',
      '  <button class="pro3d-btn" data-act="import">📥 匯入 OBJ</button>',
      '  <button class="pro3d-btn" data-act="export-obj">📤 OBJ</button>',
      '  <button class="pro3d-btn" data-act="export-stl">📤 STL</button>',
      '</div>',
      '<div class="pro3d-main">',
      '  <div class="pro3d-left">',
      '    <h4>新增基本體</h4>',
      '    <div class="pro3d-primgrid" data-ref="primgrid"></div>',
      '    <div data-ref="primparams" style="padding:0 8px"></div>',
      '    <h4>物件清單</h4>',
      '    <div class="pro3d-objlist" data-ref="objlist"></div>',
      '    <div style="padding:6px 8px;border-top:1px solid #333a47">',
      '      <div class="pro3d-btnrow">',
      '        <button class="pro3d-btn" data-act="duplicate">⧉ 複製</button>',
      '        <button class="pro3d-btn pro3d-danger" data-act="delete">✕ 刪除</button>',
      '      </div>',
      '    </div>',
      '  </div>',
      '  <div class="pro3d-viewport" data-ref="viewport">',
      '    <canvas class="pro3d-canvas" data-ref="canvas"></canvas>',
      '    <div class="pro3d-hud" data-ref="hud"></div>',
      '    <div class="pro3d-modebadge" data-ref="modebadge">🗿 雕刻模式（示意）</div>',
      '  </div>',
      '  <div class="pro3d-right">',
      '    <div class="pro3d-section" data-ref="transform-panel"></div>',
      '    <div class="pro3d-section" data-ref="material-panel"></div>',
      '    <div class="pro3d-section" data-ref="light-panel"></div>',
      '    <div class="pro3d-section" data-ref="edit-panel"></div>',
      '    <div class="pro3d-section" data-ref="sculpt-panel"></div>',
      '    <div class="pro3d-section" data-ref="stats-panel"></div>',
      '    <div class="pro3d-section" data-ref="file-panel"></div>',
      '  </div>',
      '</div>',
      '<div class="pro3d-footer">',
      '  <span class="pro3d-status" data-ref="status"></span>',
      '  <span>教學示意，非專業設計依據。倒角／雕刻為示意效果。</span>',
      '</div>',
      '<input type="file" accept=".obj,text/plain" data-ref="fileinput"',
      '  style="display:none">'
    ].join('\n');
    body.appendChild(root);

    function ref(name) {
      return root.querySelector('[data-ref="' + name + '"]');
    }
    function actBtn(name) {
      return root.querySelector('[data-act="' + name + '"]');
    }

    /* ---------------- 狀態 ---------------- */
    var state = {
      scene: createSceneSafe(),
      selectedId: null,
      selectedFace: -1,
      camera: makeOrbitCamera(),
      light: { azimuth: 35, elevation: 55, intensity: 1 },
      view: { wireframe: false, grid: true, axes: true,
              vertices: false, cull: false },
      sculpt: { enabled: false, radius: 0.7, strength: 0.12, mode: 'raise' },
      pendingPrimitive: null,
      primitiveParams: {},
      undoStack: [],
      redoStack: [],
      dirty: false,
      closed: false
    };
    PRIMITIVES.forEach(function (def) {
      state.primitiveParams[def.kind] = defaultParams(def.kind);
    });

    var canvas = ref('canvas');
    var ctx = canvas.getContext('2d');
    var viewport = ref('viewport');
    var hudEl = ref('hud');
    var statusEl = ref('status');
    var renderQueued = false;

    function objects() { return sceneObjects(state.scene); }
    function selectedObject() {
      var list = objects();
      for (var i = 0; i < list.length; i++) {
        if (list[i].id === state.selectedId) return list[i];
      }
      return null;
    }
    function setStatus(text) { statusEl.textContent = text; }
    function markDirty() {
      state.dirty = true;
      try { win.setTitle('3D 建模 •'); } catch (e) { /* 忽略 */ }
    }
    function markClean() {
      state.dirty = false;
      try { win.setTitle('3D 建模'); } catch (e) { /* 忽略 */ }
    }

    /* ---------------- 復原／重做快照 ---------------- */
    var UNDO_LIMIT = 60;

    function snapshot() {
      return {
        json: serializeSceneSafe(state.scene),
        selectedId: state.selectedId,
        selectedFace: state.selectedFace
      };
    }

    /* 在任何會修改場景的操作之前呼叫。 */
    function pushUndo() {
      state.undoStack.push(snapshot());
      if (state.undoStack.length > UNDO_LIMIT) state.undoStack.shift();
      state.redoStack.length = 0;
      syncUndoButtons();
    }

    function restoreSnapshot(snap) {
      try {
        state.scene = deserializeSceneSafe(snap.json);
      } catch (e) {
        setStatus('⚠ 快照還原失敗：' + e.message);
        return false;
      }
      state.selectedId = snap.selectedId;
      state.selectedFace = snap.selectedFace;
      if (!selectedObject()) {
        var list = objects();
        state.selectedId = list.length ? list[0].id : null;
        state.selectedFace = -1;
      }
      refreshAll();
      return true;
    }

    function doUndo() {
      if (!state.undoStack.length) { setStatus('沒有可復原的操作'); return; }
      state.redoStack.push(snapshot());
      var snap = state.undoStack.pop();
      if (restoreSnapshot(snap)) setStatus('已復原');
      syncUndoButtons();
    }

    function doRedo() {
      if (!state.redoStack.length) { setStatus('沒有可重做的操作'); return; }
      state.undoStack.push(snapshot());
      var snap = state.redoStack.pop();
      if (restoreSnapshot(snap)) setStatus('已重做');
      syncUndoButtons();
    }

    function syncUndoButtons() {
      actBtn('undo').disabled = !state.undoStack.length;
      actBtn('redo').disabled = !state.redoStack.length;
    }

    function selectObject(id, faceIndex) {
      state.selectedId = id;
      state.selectedFace = faceIndex === undefined ? -1 : faceIndex;
      renderObjectList();
      syncTransformPanel();
      syncMaterialPanel();
      syncStatsPanel();
      syncEditPanel();
      requestRender();
    }

    /* ---------------- 軟體渲染器 ---------------- */
    /* 畫家演算法：所有面依平均深度由遠而近排序後逐一填色；
       平面著色（核心 shadeFace 或本地 Lambert+高光）；
       另繪地面格線、座標軸、選取面高亮、頂點與方向指示器。 */

    function lightDirection() {
      var az = deg2rad(state.light.azimuth);
      var el = deg2rad(state.light.elevation);
      return vNorm([
        Math.cos(el) * Math.sin(az),
        Math.sin(el),
        Math.cos(el) * Math.cos(az)
      ]);
    }

    function resizeCanvas() {
      var rect = viewport.getBoundingClientRect();
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      var w = Math.max(50, Math.round(rect.width));
      var h = Math.max(50, Math.round(rect.height));
      if (canvas.width !== Math.round(w * dpr) ||
          canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      return { width: w, height: h, dpr: dpr };
    }

    function requestRender() {
      if (renderQueued || state.closed) return;
      renderQueued = true;
      requestAnimationFrame(function () {
        renderQueued = false;
        if (!state.closed) render();
      });
    }

    function drawLine3D(cam, basis, a, b, w, h) {
      var pa = projectPoint(cam, basis, a, w, h);
      var pb = projectPoint(cam, basis, b, w, h);
      if (pa.behind || pb.behind) return;
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    }

    function drawGrid(cam, basis, w, h) {
      var extent = 6, step = 1, i;
      ctx.lineWidth = 1;
      for (i = -extent; i <= extent; i += step) {
        ctx.strokeStyle = i === 0 ? 'rgba(150,170,200,0.5)'
                                  : 'rgba(120,135,160,0.22)';
        drawLine3D(cam, basis, [i, 0, -extent], [i, 0, extent], w, h);
        drawLine3D(cam, basis, [-extent, 0, i], [extent, 0, i], w, h);
      }
    }

    function drawAxes(cam, basis, w, h) {
      var len = 3;
      var axes = [
        { dir: [len, 0, 0], color: '#e06c60', label: 'X' },
        { dir: [0, len, 0], color: '#7fc97f', label: 'Y' },
        { dir: [0, 0, len], color: '#6ea8e0', label: 'Z' }
      ];
      ctx.lineWidth = 1.6;
      axes.forEach(function (axis) {
        ctx.strokeStyle = axis.color;
        drawLine3D(cam, basis, [0, 0.001, 0], axis.dir, w, h);
        var p = projectPoint(cam, basis, axis.dir, w, h);
        if (!p.behind) {
          ctx.fillStyle = axis.color;
          ctx.font = 'bold 12px sans-serif';
          ctx.fillText(axis.label, p.x + 4, p.y - 4);
        }
      });
    }

    /* 右下角方向指示器：把世界軸方向投影到小圓盤上。 */
    function drawGizmo(basis, w, h) {
      var cx = w - 52, cy = h - 52, r = 34;
      ctx.beginPath();
      ctx.arc(cx, cy, r + 8, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(16,19,26,0.55)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.15)';
      ctx.lineWidth = 1;
      ctx.stroke();
      var axes = [
        { dir: [1, 0, 0], color: '#e06c60', label: 'X' },
        { dir: [0, 1, 0], color: '#7fc97f', label: 'Y' },
        { dir: [0, 0, 1], color: '#6ea8e0', label: 'Z' }
      ];
      var drawn = axes.map(function (axis) {
        return {
          label: axis.label, color: axis.color,
          x: cx + vDot(axis.dir, basis.right) * r,
          y: cy - vDot(axis.dir, basis.up) * r,
          depth: vDot(axis.dir, basis.forward)
        };
      }).sort(function (a, b) { return b.depth - a.depth; });
      drawn.forEach(function (axis) {
        ctx.strokeStyle = axis.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(axis.x, axis.y);
        ctx.stroke();
        ctx.fillStyle = axis.color;
        ctx.font = 'bold 11px sans-serif';
        ctx.fillText(axis.label, axis.x - 3, axis.y + 4);
      });
    }

    function render() {
      var size = resizeCanvas();
      var w = size.width, h = size.height;
      ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);

      /* 背景漸層 */
      var grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#232936');
      grad.addColorStop(0.55, '#161a22');
      grad.addColorStop(1, '#10131a');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      var cam = state.camera;
      var basis = cameraBasis(cam);
      var lightDir = lightDirection();

      if (state.view.grid) drawGrid(cam, basis, w, h);
      if (state.view.axes) drawAxes(cam, basis, w, h);

      /* 收集所有可見面並排序（畫家演算法） */
      var drawList = [];
      var totalVerts = 0, totalFaces = 0, totalTris = 0;
      var sel = selectedObject();

      objects().forEach(function (obj) {
        if (obj.visible === false) return;
        var mesh = objectMesh(obj);
        if (!isValidMesh(mesh)) return;
        var verts = meshVertices(mesh);
        var faces = meshFaces(mesh);
        var matrix = objectMatrix(obj);
        var world = verts.map(function (v) {
          return transformPoint(obj, matrix, v);
        });
        var projected = world.map(function (p) {
          return projectPoint(cam, basis, p, w, h);
        });
        totalVerts += verts.length;
        totalFaces += faces.length;
        var material = obj.material || DEFAULT_MATERIAL;
        var baseRgb = normalizeColor(material.color) || [127, 178, 229];

        faces.forEach(function (face, faceIndex) {
          totalTris += Math.max(0, face.length - 2);
          var depthSum = 0, behind = false;
          for (var i = 0; i < face.length; i++) {
            var p = projected[face[i]];
            if (!p || p.behind) { behind = true; break; }
            depthSum += p.depth;
          }
          if (behind) return;
          var normal = faceNormal(world, face);
          var centroid = faceCentroid(world, face);
          var viewDir = vNorm(vSub(basis.eye, centroid));
          var facing = vDot(normal, viewDir);
          if (state.view.cull && !state.view.wireframe && facing <= 0) return;
          drawList.push({
            obj: obj, face: face, faceIndex: faceIndex,
            projected: projected, normal: normal, centroid: centroid,
            depth: depthSum / face.length, facing: facing,
            baseRgb: baseRgb, material: material,
            isSelectedObj: sel && obj.id === sel.id,
            isSelectedFace: sel && obj.id === sel.id &&
              faceIndex === state.selectedFace
          });
        });

        if (state.view.vertices) {
          drawList.push({ vertexDots: projected, depth: -1e9 });
        }
      });

      drawList.sort(function (a, b) { return b.depth - a.depth; });

      drawList.forEach(function (item) {
        if (item.vertexDots) {
          ctx.fillStyle = 'rgba(255,220,130,0.9)';
          item.vertexDots.forEach(function (p) {
            if (p.behind) return;
            ctx.beginPath();
            ctx.arc(p.x, p.y, 2, 0, Math.PI * 2);
            ctx.fill();
          });
          return;
        }
        var face = item.face;
        ctx.beginPath();
        for (var i = 0; i < face.length; i++) {
          var p = item.projected[face[i]];
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.closePath();

        if (!state.view.wireframe) {
          var viewDir = vNorm(vSub(basis.eye, item.centroid));
          var rgb = shadeFaceSafe(item.baseRgb, item.normal, lightDir,
            viewDir, item.material);
          /* 光源強度與距離霧化（示意） */
          var fog = clamp((item.depth - cam.distance) / 40, 0, 0.35);
          rgb = mixColor(scaleColor(rgb, state.light.intensity),
            [22, 26, 34], fog);
          if (item.isSelectedFace) rgb = mixColor(rgb, [255, 190, 60], 0.55);
          else if (item.facing < 0) rgb = scaleColor(rgb, 0.55);
          ctx.fillStyle = cssColor(rgb);
          ctx.fill();
        }
        /* 邊線：選取物件較亮、選取面金色、線框模式用材質色 */
        if (item.isSelectedFace) {
          ctx.strokeStyle = '#ffc53d';
          ctx.lineWidth = 2.2;
        } else if (state.view.wireframe) {
          ctx.strokeStyle = cssColor(mixColor(item.baseRgb,
            [255, 255, 255], 0.25), 0.9);
          ctx.lineWidth = 1;
        } else if (item.isSelectedObj) {
          ctx.strokeStyle = 'rgba(160,200,255,0.55)';
          ctx.lineWidth = 1;
        } else {
          ctx.strokeStyle = 'rgba(10,12,16,0.35)';
          ctx.lineWidth = 1;
        }
        ctx.stroke();
      });

      /* 選取面質心標記 */
      if (sel && state.selectedFace >= 0 && sel.visible !== false) {
        var selMesh = objectMesh(sel);
        var selFaces = meshFaces(selMesh);
        if (selFaces[state.selectedFace]) {
          var worldSel = worldVertices(sel);
          var centroid = faceCentroid(worldSel, selFaces[state.selectedFace]);
          var cp = projectPoint(cam, basis, centroid, w, h);
          if (!cp.behind) {
            ctx.beginPath();
            ctx.arc(cp.x, cp.y, 4, 0, Math.PI * 2);
            ctx.fillStyle = '#ffc53d';
            ctx.fill();
            ctx.strokeStyle = '#7a5a00';
            ctx.lineWidth = 1.4;
            ctx.stroke();
          }
        }
      }

      drawGizmo(basis, w, h);
      updateHud(totalVerts, totalFaces, totalTris);
    }

    function updateHud(totalVerts, totalFaces, totalTris) {
      var sel = selectedObject();
      var lines = [];
      lines.push('物件 ' + objects().length + ' · 頂點 ' + fmtInt(totalVerts) +
        ' · 面 ' + fmtInt(totalFaces) + ' · 三角形 ' + fmtInt(totalTris));
      lines.push('相機距離 ' + fmt(state.camera.distance, 1) +
        ' · 方位 ' + fmt(state.camera.azimuth, 0) + '° · 仰角 ' +
        fmt(state.camera.elevation, 0) + '°');
      if (sel) {
        var faceText = state.selectedFace >= 0
          ? ' · 面 #' + state.selectedFace : '';
        lines.push('選取：' + sel.name + faceText);
      } else {
        lines.push('未選取物件（點擊模型選取）');
      }
      hudEl.textContent = lines.join('\n');
    }

    /* 框選全部：依場景包圍盒調整相機目標與距離。 */
    function frameAll() {
      var min = [Infinity, Infinity, Infinity];
      var max = [-Infinity, -Infinity, -Infinity];
      var found = false;
      objects().forEach(function (obj) {
        if (obj.visible === false) return;
        worldVertices(obj).forEach(function (v) {
          found = true;
          for (var k = 0; k < 3; k++) {
            if (v[k] < min[k]) min[k] = v[k];
            if (v[k] > max[k]) max[k] = v[k];
          }
        });
      });
      if (!found) {
        state.camera.target = [0, 0.6, 0];
        state.camera.distance = 9;
      } else {
        var center = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2,
                      (min[2] + max[2]) / 2];
        var radius = Math.max(0.5,
          vLen([max[0] - min[0], max[1] - min[1], max[2] - min[2]]) / 2);
        state.camera.target = center;
        state.camera.distance = clamp(
          radius / Math.tan(deg2rad(state.camera.fov) / 2) * 1.25, 2, 80);
      }
      requestRender();
    }

    /* ---------------- 物件清單 ---------------- */

    function renderObjectList() {
      var listEl = ref('objlist');
      var list = objects();
      if (!list.length) {
        listEl.innerHTML = '<div class="pro3d-empty">場景是空的。<br>' +
          '點左側基本體新增，或載入示範場景。</div>';
        return;
      }
      listEl.innerHTML = '';
      list.forEach(function (obj) {
        var row = document.createElement('div');
        row.className = 'pro3d-obj' +
          (obj.id === state.selectedId ? ' pro3d-sel' : '');
        var rgb = normalizeColor(obj.material && obj.material.color) ||
          [127, 178, 229];
        var stats = localMeshStats(objectMesh(obj));
        row.innerHTML =
          '<span class="pro3d-swatch" style="background:' +
            cssColor(rgb) + '"></span>' +
          '<span class="pro3d-objname" title="' + esc(obj.name) + '">' +
            esc(obj.name) + '</span>' +
          '<span class="pro3d-objmeta">' + fmtInt(stats.faceCount) +
            ' 面</span>' +
          '<button class="pro3d-eye" title="顯示／隱藏">' +
            (obj.visible === false ? '🙈' : '👁') + '</button>';
        row.addEventListener('click', function (ev) {
          if (ev.target.classList.contains('pro3d-eye')) return;
          selectObject(obj.id, -1);
          setStatus('已選取「' + obj.name + '」');
        });
        row.addEventListener('dblclick', function () {
          selectObject(obj.id, -1);
          frameAll();
        });
        row.querySelector('.pro3d-eye').addEventListener('click',
          function (ev) {
            ev.stopPropagation();
            obj.visible = obj.visible === false ? true : false;
            renderObjectList();
            requestRender();
          });
        listEl.appendChild(row);
      });
    }

    /* ---------------- 基本體面板 ---------------- */

    function renderPrimitiveGrid() {
      var grid = ref('primgrid');
      grid.innerHTML = '';
      PRIMITIVES.forEach(function (def) {
        var btn = document.createElement('button');
        btn.className = 'pro3d-prim' +
          (state.pendingPrimitive === def.kind ? ' pro3d-on' : '');
        btn.innerHTML = def.icon + '<br>' + esc(def.label);
        btn.title = '調整參數後新增' + def.label;
        btn.addEventListener('click', function () {
          state.pendingPrimitive =
            state.pendingPrimitive === def.kind ? null : def.kind;
          renderPrimitiveGrid();
          renderPrimitiveParams();
        });
        grid.appendChild(btn);
      });
    }

    function renderPrimitiveParams() {
      var panel = ref('primparams');
      var kind = state.pendingPrimitive;
      if (!kind) {
        panel.innerHTML = '<div class="pro3d-hint">點基本體調整參數，' +
          '再按「新增」放入場景；雙擊基本體直接以預設參數新增。</div>';
        return;
      }
      var def = primitiveDef(kind);
      var params = state.primitiveParams[kind];
      var html = '<div class="pro3d-section" style="margin:0 0 8px">' +
        '<h4>' + def.icon + ' ' + esc(def.label) + '參數</h4>';
      def.params.forEach(function (p) {
        if (p.type === 'select') {
          html += '<div class="pro3d-row"><label>' + esc(p.label) +
            '</label><select data-param="' + p.key + '">';
          p.options.forEach(function (opt) {
            html += '<option value="' + esc(opt[0]) + '"' +
              (params[p.key] === opt[0] ? ' selected' : '') + '>' +
              esc(opt[1]) + '</option>';
          });
          html += '</select></div>';
        } else {
          html += '<div class="pro3d-row"><label>' + esc(p.label) +
            '</label><input type="range" data-param="' + p.key +
            '" min="' + p.min + '" max="' + p.max + '" step="' + p.step +
            '" value="' + params[p.key] + '">' +
            '<input type="number" data-param-num="' + p.key +
            '" min="' + p.min + '" max="' + p.max + '" step="' + p.step +
            '" value="' + params[p.key] + '"></div>';
        }
      });
      html += '<div class="pro3d-btnrow">' +
        '<button class="pro3d-btn pro3d-on" data-ref="prim-add">＋ 新增' +
        esc(def.label) + '</button></div></div>';
      panel.innerHTML = html;

      def.params.forEach(function (p) {
        if (p.type === 'select') {
          var sel = panel.querySelector('[data-param="' + p.key + '"]');
          sel.addEventListener('change', function () {
            params[p.key] = sel.value;
          });
          return;
        }
        var range = panel.querySelector('[data-param="' + p.key + '"]');
        var number = panel.querySelector('[data-param-num="' + p.key + '"]');
        range.addEventListener('input', function () {
          params[p.key] = num(range.value, p.def);
          number.value = range.value;
        });
        number.addEventListener('change', function () {
          params[p.key] = clamp(num(number.value, p.def), p.min, p.max);
          range.value = params[p.key];
          number.value = params[p.key];
        });
      });
      panel.querySelector('[data-ref="prim-add"]')
        .addEventListener('click', function () {
          addPrimitive(kind);
        });
    }

    var primitiveCounters = {};
    function addPrimitive(kind) {
      pushUndo();
      var def = primitiveDef(kind);
      primitiveCounters[kind] = (primitiveCounters[kind] || 0) + 1;
      var name = def.label + ' ' + primitiveCounters[kind];
      var mesh = createPrimitiveMesh(kind, state.primitiveParams[kind]);
      var presets = materialPresets();
      var material = presets[
        (objects().length) % presets.length] || DEFAULT_MATERIAL;
      var obj = addMeshToScene(state.scene, mesh, name, material);
      /* 新物件稍微錯開，避免與既有物件完全重疊 */
      var n = objects().length - 1;
      writeVec(obj, 'position', [(n % 5 - 2) * 0.7, 0.4, ((n / 5 | 0) % 3 - 1) * 0.7]);
      markDirty();
      selectObject(obj.id, -1);
      setStatus('已新增「' + name + '」（' +
        fmtInt(meshFaces(mesh).length) + ' 面）');
      emit('pro3d:object-added', { id: obj.id, kind: kind });
    }

    /* ---------------- 變換面板 ---------------- */

    var TRANSFORM_GROUPS = [
      { key: 'position', label: '位置', min: -10, max: 10, step: 0.05,
        fallback: [0, 0, 0] },
      { key: 'rotation', label: '旋轉°', min: -180, max: 180, step: 1,
        fallback: [0, 0, 0] },
      { key: 'scale', label: '縮放', min: 0.05, max: 5, step: 0.05,
        fallback: [1, 1, 1] }
    ];
    var AXES = ['x', 'y', 'z'];

    function syncTransformPanel() {
      var panel = ref('transform-panel');
      var obj = selectedObject();
      if (!obj) {
        panel.innerHTML = '<h4>變換</h4>' +
          '<div class="pro3d-hint">選取物件後可調整位置／旋轉／縮放。</div>';
        return;
      }
      var html = '<h4>變換 — ' + esc(obj.name) + '</h4>' +
        '<div class="pro3d-row"><label>名稱</label>' +
        '<input type="text" data-ref="obj-name" value="' +
        esc(obj.name) + '"></div>';
      TRANSFORM_GROUPS.forEach(function (group) {
        var vec = readVec(obj[group.key], group.fallback);
        html += '<div class="pro3d-hint" style="margin-top:7px">' +
          group.label + '</div>';
        AXES.forEach(function (axis, i) {
          html += '<div class="pro3d-row">' +
            '<span class="pro3d-axis pro3d-axis-' + axis + '">' +
            axis.toUpperCase() + '</span>' +
            '<input type="range" data-transform="' + group.key + ':' + i +
            '" min="' + group.min + '" max="' + group.max +
            '" step="' + group.step + '" value="' +
            clamp(vec[i], group.min, group.max) + '">' +
            '<input type="number" data-transform-num="' + group.key + ':' + i +
            '" step="' + group.step + '" value="' + fmt(vec[i], 3) + '">' +
            '</div>';
        });
      });
      html += '<div class="pro3d-btnrow">' +
        '<button class="pro3d-btn" data-ref="reset-transform">重設變換</button>' +
        '<button class="pro3d-btn" data-ref="ground-object">貼齊地面</button>' +
        '</div>';
      panel.innerHTML = html;

      var nameInput = panel.querySelector('[data-ref="obj-name"]');
      nameInput.addEventListener('change', function () {
        var newName = nameInput.value.trim();
        if (newName) {
          obj.name = newName;
          markDirty();
          renderObjectList();
          syncStatsPanel();
          requestRender();
        } else {
          nameInput.value = obj.name;
        }
      });

      var snapshotTaken = false;
      TRANSFORM_GROUPS.forEach(function (group) {
        AXES.forEach(function (axis, i) {
          var range = panel.querySelector(
            '[data-transform="' + group.key + ':' + i + '"]');
          var number = panel.querySelector(
            '[data-transform-num="' + group.key + ':' + i + '"]');
          function applyValue(value, fromRange) {
            if (!snapshotTaken) { pushUndo(); snapshotTaken = true; }
            var vec = readVec(obj[group.key], group.fallback);
            vec[i] = value;
            writeVec(obj, group.key, vec);
            if (fromRange) number.value = fmt(value, 3);
            else range.value = clamp(value, group.min, group.max);
            markDirty();
            requestRender();
          }
          range.addEventListener('input', function () {
            applyValue(num(range.value), true);
          });
          range.addEventListener('change', function () {
            snapshotTaken = false;
          });
          number.addEventListener('change', function () {
            applyValue(num(number.value, group.fallback[i]), false);
            snapshotTaken = false;
          });
        });
      });

      panel.querySelector('[data-ref="reset-transform"]')
        .addEventListener('click', function () {
          pushUndo();
          writeVec(obj, 'position', [0, 0, 0]);
          writeVec(obj, 'rotation', [0, 0, 0]);
          writeVec(obj, 'scale', [1, 1, 1]);
          markDirty();
          syncTransformPanel();
          requestRender();
          setStatus('已重設「' + obj.name + '」變換');
        });
      panel.querySelector('[data-ref="ground-object"]')
        .addEventListener('click', function () {
          pushUndo();
          var world = worldVertices(obj);
          var bbox = meshBBox(world);
          var pos = readVec(obj.position);
          pos[1] -= bbox.min[1];
          writeVec(obj, 'position', pos);
          markDirty();
          syncTransformPanel();
          requestRender();
          setStatus('「' + obj.name + '」已貼齊地面（y=0）');
        });
    }

    /* ---------------- 材質面板 ---------------- */

    function syncMaterialPanel() {
      var panel = ref('material-panel');
      var obj = selectedObject();
      if (!obj) {
        panel.innerHTML = '<h4>材質</h4>' +
          '<div class="pro3d-hint">選取物件後可更換材質。</div>';
        return;
      }
      var material = obj.material || DEFAULT_MATERIAL;
      var rgb = normalizeColor(material.color) || [127, 178, 229];
      var presets = materialPresets();
      var html = '<h4>材質</h4><div class="pro3d-matgrid">';
      presets.forEach(function (preset, i) {
        var prgb = normalizeColor(preset.color) || [128, 128, 128];
        var active = rgbToHex(prgb) === rgbToHex(rgb) &&
          Math.abs(num(preset.roughness) - num(material.roughness, 0.55)) < 0.01;
        html += '<button class="pro3d-mat' + (active ? ' pro3d-on' : '') +
          '" data-mat="' + i + '" title="' + esc(preset.name) +
          '" style="background:' + cssColor(prgb) + '"></button>';
      });
      html += '</div>' +
        '<div class="pro3d-row"><label>顏色</label>' +
        '<input type="color" data-ref="mat-color" value="' + rgbToHex(rgb) +
        '"><span data-ref="mat-color-hex">' + rgbToHex(rgb) + '</span></div>' +
        '<div class="pro3d-row"><label>粗糙度</label>' +
        '<input type="range" data-ref="mat-rough" min="0" max="1" step="0.01" ' +
        'value="' + clamp(num(material.roughness, 0.55), 0, 1) + '">' +
        '<input type="number" data-ref="mat-rough-num" min="0" max="1" ' +
        'step="0.01" value="' + fmt(num(material.roughness, 0.55), 2) +
        '"></div>' +
        '<div class="pro3d-row"><label>金屬度</label>' +
        '<input type="range" data-ref="mat-metal" min="0" max="1" step="0.01" ' +
        'value="' + clamp(num(material.metalness, 0), 0, 1) + '">' +
        '<input type="number" data-ref="mat-metal-num" min="0" max="1" ' +
        'step="0.01" value="' + fmt(num(material.metalness, 0), 2) +
        '"></div>' +
        '<div class="pro3d-hint">粗糙度越低高光越銳利；金屬度越高，' +
        '高光越帶材質色（示意著色）。</div>';
      panel.innerHTML = html;

      panel.querySelectorAll('[data-mat]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          pushUndo();
          var preset = presets[Number(btn.getAttribute('data-mat'))];
          obj.material = deepClone(preset);
          markDirty();
          syncMaterialPanel();
          renderObjectList();
          requestRender();
          setStatus('材質改為「' + preset.name + '」');
        });
      });

      var colorInput = panel.querySelector('[data-ref="mat-color"]');
      colorInput.addEventListener('input', function () {
        if (!obj.material) obj.material = deepClone(DEFAULT_MATERIAL);
        obj.material.color = colorInput.value;
        panel.querySelector('[data-ref="mat-color-hex"]').textContent =
          colorInput.value;
        markDirty();
        renderObjectList();
        requestRender();
      });
      colorInput.addEventListener('change', function () {
        syncMaterialPanel();
      });

      function bindMaterialSlider(rangeRef, numRef, key) {
        var range = panel.querySelector('[data-ref="' + rangeRef + '"]');
        var number = panel.querySelector('[data-ref="' + numRef + '"]');
        range.addEventListener('input', function () {
          if (!obj.material) obj.material = deepClone(DEFAULT_MATERIAL);
          obj.material[key] = clamp(num(range.value), 0, 1);
          number.value = fmt(obj.material[key], 2);
          markDirty();
          requestRender();
        });
        number.addEventListener('change', function () {
          if (!obj.material) obj.material = deepClone(DEFAULT_MATERIAL);
          obj.material[key] = clamp(num(number.value), 0, 1);
          range.value = obj.material[key];
          markDirty();
          requestRender();
        });
      }
      bindMaterialSlider('mat-rough', 'mat-rough-num', 'roughness');
      bindMaterialSlider('mat-metal', 'mat-metal-num', 'metalness');
    }

    /* ---------------- 光源面板 ---------------- */

    function syncLightPanel() {
      var panel = ref('light-panel');
      panel.innerHTML = '<h4>光源方向</h4>' +
        '<div class="pro3d-row"><label>方位角</label>' +
        '<input type="range" data-ref="light-az" min="-180" max="180" ' +
        'step="1" value="' + state.light.azimuth + '">' +
        '<input type="number" data-ref="light-az-num" step="1" value="' +
        fmt(state.light.azimuth, 0) + '"></div>' +
        '<div class="pro3d-row"><label>仰角</label>' +
        '<input type="range" data-ref="light-el" min="-80" max="90" ' +
        'step="1" value="' + state.light.elevation + '">' +
        '<input type="number" data-ref="light-el-num" step="1" value="' +
        fmt(state.light.elevation, 0) + '"></div>' +
        '<div class="pro3d-row"><label>強度</label>' +
        '<input type="range" data-ref="light-int" min="0.2" max="1.8" ' +
        'step="0.05" value="' + state.light.intensity + '">' +
        '<input type="number" data-ref="light-int-num" step="0.05" value="' +
        fmt(state.light.intensity, 2) + '"></div>';
      function bind(rangeRef, numRef, key, lo, hi) {
        var range = panel.querySelector('[data-ref="' + rangeRef + '"]');
        var number = panel.querySelector('[data-ref="' + numRef + '"]');
        range.addEventListener('input', function () {
          state.light[key] = clamp(num(range.value), lo, hi);
          number.value = fmt(state.light[key], 2);
          requestRender();
        });
        number.addEventListener('change', function () {
          state.light[key] = clamp(num(number.value), lo, hi);
          range.value = state.light[key];
          requestRender();
        });
      }
      bind('light-az', 'light-az-num', 'azimuth', -180, 180);
      bind('light-el', 'light-el-num', 'elevation', -80, 90);
      bind('light-int', 'light-int-num', 'intensity', 0.2, 1.8);
    }

    /* ---------------- 編輯操作面板 ---------------- */

    var editParams = {
      extrudeDistance: 0.5, bevelAmount: 0.35, smoothIterations: 2,
      arrayAxis: 'x', arrayCount: 3, arraySpacing: 2.4,
      weldTolerance: 0.01
    };

    function syncEditPanel() {
      var panel = ref('edit-panel');
      var obj = selectedObject();
      var faceHint = state.selectedFace >= 0
        ? '已選取面 #' + state.selectedFace + '，可擠出。'
        : '先在視埠點擊一個面，再擠出。';
      panel.innerHTML = '<h4>編輯操作</h4>' +
        '<div class="pro3d-hint">' + faceHint + '</div>' +
        '<div class="pro3d-row"><label>擠出距離</label>' +
        '<input type="range" data-ref="extrude-dist" min="-2" max="3" ' +
        'step="0.05" value="' + editParams.extrudeDistance + '">' +
        '<input type="number" data-ref="extrude-dist-num" step="0.05" ' +
        'value="' + fmt(editParams.extrudeDistance, 2) + '"></div>' +
        '<div class="pro3d-btnrow">' +
        '<button class="pro3d-btn" data-ref="op-extrude"' +
        (obj && state.selectedFace >= 0 ? '' : ' disabled') +
        '>⬆ 擠出面</button>' +
        '<button class="pro3d-btn" data-ref="op-subdivide"' +
        (obj ? '' : ' disabled') + '>▦ 細分</button></div>' +
        '<div class="pro3d-row"><label>倒角量</label>' +
        '<input type="range" data-ref="bevel-amt" min="0.05" max="1" ' +
        'step="0.05" value="' + editParams.bevelAmount + '">' +
        '<input type="number" data-ref="bevel-amt-num" step="0.05" value="' +
        fmt(editParams.bevelAmount, 2) + '"></div>' +
        '<div class="pro3d-btnrow">' +
        '<button class="pro3d-btn" data-ref="op-bevel"' +
        (obj ? '' : ' disabled') + '>◇ 倒角<span class="pro3d-tag">示意</span></button>' +
        '<button class="pro3d-btn" data-ref="op-smooth"' +
        (obj ? '' : ' disabled') + '>〰 平滑</button></div>' +
        '<div class="pro3d-row"><label>平滑次數</label>' +
        '<input type="range" data-ref="smooth-iter" min="1" max="10" ' +
        'step="1" value="' + editParams.smoothIterations + '">' +
        '<input type="number" data-ref="smooth-iter-num" step="1" value="' +
        editParams.smoothIterations + '"></div>' +
        '<div class="pro3d-hint">鏡射（沿物件本地軸翻轉幾何）</div>' +
        '<div class="pro3d-btnrow">' +
        '<button class="pro3d-btn" data-ref="op-mirror-x"' +
        (obj ? '' : ' disabled') + '>鏡射 X</button>' +
        '<button class="pro3d-btn" data-ref="op-mirror-y"' +
        (obj ? '' : ' disabled') + '>鏡射 Y</button>' +
        '<button class="pro3d-btn" data-ref="op-mirror-z"' +
        (obj ? '' : ' disabled') + '>鏡射 Z</button></div>' +
        '<div class="pro3d-row"><label>陣列軸</label>' +
        '<select data-ref="array-axis">' +
        ['x', 'y', 'z'].map(function (a) {
          return '<option value="' + a + '"' +
            (editParams.arrayAxis === a ? ' selected' : '') + '>' +
            a.toUpperCase() + ' 軸</option>';
        }).join('') + '</select></div>' +
        '<div class="pro3d-row"><label>陣列數量</label>' +
        '<input type="range" data-ref="array-count" min="1" max="12" ' +
        'step="1" value="' + editParams.arrayCount + '">' +
        '<input type="number" data-ref="array-count-num" step="1" value="' +
        editParams.arrayCount + '"></div>' +
        '<div class="pro3d-row"><label>陣列間距</label>' +
        '<input type="range" data-ref="array-spacing" min="0.2" max="8" ' +
        'step="0.1" value="' + editParams.arraySpacing + '">' +
        '<input type="number" data-ref="array-spacing-num" step="0.1" ' +
        'value="' + fmt(editParams.arraySpacing, 1) + '"></div>' +
        '<div class="pro3d-btnrow">' +
        '<button class="pro3d-btn" data-ref="op-array"' +
        (obj ? '' : ' disabled') + '>▤ 陣列複製</button></div>' +
        '<div class="pro3d-row"><label>焊接容差</label>' +
        '<input type="range" data-ref="weld-tol" min="0.001" max="0.5" ' +
        'step="0.001" value="' + editParams.weldTolerance + '">' +
        '<input type="number" data-ref="weld-tol-num" step="0.001" value="' +
        fmt(editParams.weldTolerance, 3) + '"></div>' +
        '<div class="pro3d-btnrow">' +
        '<button class="pro3d-btn" data-ref="op-weld"' +
        (obj ? '' : ' disabled') + '>🔗 焊接頂點</button>' +
        '<button class="pro3d-btn" data-ref="op-flip"' +
        (obj ? '' : ' disabled') + '>⇋ 翻轉法線</button></div>' +
        '<div class="pro3d-btnrow">' +
        '<button class="pro3d-btn" data-ref="op-merge"' +
        (objects().length > 1 ? '' : ' disabled') +
        '>🧩 合併全部物件</button></div>';

      function bindParam(rangeRef, numRef, key, lo, hi) {
        var range = panel.querySelector('[data-ref="' + rangeRef + '"]');
        var number = panel.querySelector('[data-ref="' + numRef + '"]');
        if (!range || !number) return;
        range.addEventListener('input', function () {
          editParams[key] = clamp(num(range.value), lo, hi);
          number.value = fmt(editParams[key], 3);
        });
        number.addEventListener('change', function () {
          editParams[key] = clamp(num(number.value), lo, hi);
          range.value = editParams[key];
        });
      }
      bindParam('extrude-dist', 'extrude-dist-num', 'extrudeDistance', -2, 3);
      bindParam('bevel-amt', 'bevel-amt-num', 'bevelAmount', 0.05, 1);
      bindParam('smooth-iter', 'smooth-iter-num', 'smoothIterations', 1, 10);
      bindParam('array-count', 'array-count-num', 'arrayCount', 1, 12);
      bindParam('array-spacing', 'array-spacing-num', 'arraySpacing', 0.2, 8);
      bindParam('weld-tol', 'weld-tol-num', 'weldTolerance', 0.001, 0.5);
      panel.querySelector('[data-ref="array-axis"]')
        .addEventListener('change', function (ev) {
          editParams.arrayAxis = ev.target.value;
        });

      function onOp(refName, handler) {
        var btn = panel.querySelector('[data-ref="' + refName + '"]');
        if (btn) btn.addEventListener('click', handler);
      }
      onOp('op-extrude', function () { runMeshOp('extrude'); });
      onOp('op-subdivide', function () { runMeshOp('subdivide'); });
      onOp('op-bevel', function () { runMeshOp('bevel'); });
      onOp('op-smooth', function () { runMeshOp('smooth'); });
      onOp('op-mirror-x', function () { runMeshOp('mirror', { axis: 'x' }); });
      onOp('op-mirror-y', function () { runMeshOp('mirror', { axis: 'y' }); });
      onOp('op-mirror-z', function () { runMeshOp('mirror', { axis: 'z' }); });
      onOp('op-array', runArrayCopy);
      onOp('op-weld', function () { runMeshOp('weld'); });
      onOp('op-flip', function () { runMeshOp('flip'); });
      onOp('op-merge', runMergeAll);
    }

    var OP_LABELS = {
      extrude: '擠出面', subdivide: '細分', bevel: '倒角（示意）',
      smooth: '平滑', mirror: '鏡射', weld: '焊接頂點', flip: '翻轉法線'
    };

    function runMeshOp(op, extra) {
      var obj = selectedObject();
      if (!obj) { setStatus('請先選取物件'); return; }
      if (op === 'extrude' && state.selectedFace < 0) {
        setStatus('請先在視埠點擊要擠出的面');
        return;
      }
      var before = localMeshStats(objectMesh(obj));
      pushUndo();
      var opts = {
        faceIndex: state.selectedFace,
        distance: editParams.extrudeDistance,
        amount: editParams.bevelAmount,
        iterations: Math.round(editParams.smoothIterations),
        axis: (extra && extra.axis) || 'x',
        tolerance: editParams.weldTolerance
      };
      var result = applyMeshOp(op, objectMesh(obj), opts);
      if (!isValidMesh(result)) {
        state.undoStack.pop();
        syncUndoButtons();
        setStatus('⚠ ' + OP_LABELS[op] + '失敗，網格未變更');
        return;
      }
      setObjectMesh(obj, result);
      if (op !== 'extrude') state.selectedFace = -1;
      markDirty();
      renderObjectList();
      syncStatsPanel();
      syncEditPanel();
      requestRender();
      var after = localMeshStats(result);
      setStatus(OP_LABELS[op] + '完成：頂點 ' + fmtInt(before.vertexCount) +
        ' → ' + fmtInt(after.vertexCount) + '，面 ' +
        fmtInt(before.faceCount) + ' → ' + fmtInt(after.faceCount));
    }

    function runArrayCopy() {
      var obj = selectedObject();
      if (!obj) { setStatus('請先選取物件'); return; }
      var count = clamp(Math.round(editParams.arrayCount), 1, 12);
      var offsets = arrayOffsets(editParams.arrayAxis, count,
        editParams.arraySpacing);
      /* 核心 arrayCopy 若回傳物件／網格陣列則採用，否則本地複製 */
      var fn = coreFn('arrayCopy');
      var coreCopies = null;
      if (fn) {
        /* 核心簽名：arrayCopy(mesh, count, offset, {asSceneObjects})，
           回傳含原物件在內的 count 份；取第 2 份之後為新複本。 */
        try {
          var offsetVec = offsets.length ? offsets[0] : [0, 0, 0];
          var sourceMesh = (Array.isArray(obj.vertices) &&
              Array.isArray(obj.faces))
            ? obj
            : { vertices: meshVertices(objectMesh(obj)),
                faces: meshFaces(objectMesh(obj)),
                name: obj.name,
                transform: {
                  position: readVec(obj.position),
                  rotation: readVec(obj.rotation),
                  scale: readVec(obj.scale, [1, 1, 1])
                } };
          var r = fn(sourceMesh, count + 1, offsetVec.slice(),
            { asSceneObjects: true });
          if (Array.isArray(r) && r.length > 1 &&
              r.every(function (item) {
                return isValidMesh(objectMesh(item)) || isValidMesh(item);
              })) {
            coreCopies = r.slice(1);
          }
        } catch (e) { coreCopies = null; }
      }
      pushUndo();
      var basePos = readVec(obj.position);
      var created = 0;
      if (coreCopies) {
        coreCopies.forEach(function (item, idx) {
          var mesh = isValidMesh(item) ? item : objectMesh(item);
          var copy = addMeshToScene(state.scene, mesh,
            obj.name + ' 陣列 ' + (idx + 1), obj.material);
          writeVec(copy, 'position', vAdd(basePos,
            offsets[Math.min(idx, offsets.length - 1)]));
          writeVec(copy, 'rotation', readVec(obj.rotation));
          writeVec(copy, 'scale', readVec(obj.scale, [1, 1, 1]));
          created++;
        });
      } else {
        offsets.forEach(function (offset, idx) {
          var copy = addMeshToScene(state.scene,
            cloneMesh(objectMesh(obj)),
            obj.name + ' 陣列 ' + (idx + 1), obj.material);
          writeVec(copy, 'position', vAdd(basePos, offset));
          writeVec(copy, 'rotation', readVec(obj.rotation));
          writeVec(copy, 'scale', readVec(obj.scale, [1, 1, 1]));
          created++;
        });
      }
      markDirty();
      renderObjectList();
      requestRender();
      setStatus('陣列複製完成：新增 ' + created + ' 個物件（' +
        editParams.arrayAxis.toUpperCase() + ' 軸，間距 ' +
        fmt(editParams.arraySpacing, 1) + '）');
    }

    function runMergeAll() {
      var list = objects().filter(function (o) {
        return isValidMesh(objectMesh(o));
      });
      if (list.length < 2) { setStatus('至少需要兩個物件才能合併'); return; }
      pushUndo();
      var items = list.map(function (obj) {
        return { mesh: { vertices: worldVertices(obj),
                         faces: meshFaces(objectMesh(obj)) },
                 offset: [0, 0, 0] };
      });
      var merged = null;
      var fn = coreFn('mergeMeshes');
      if (fn) {
        var attempts = [
          function () {
            return fn(items.map(function (it) { return it.mesh; }));
          },
          function () { return fn(list); }
        ];
        for (var i = 0; i < attempts.length && !merged; i++) {
          try {
            var r = attempts[i]();
            if (isValidMesh(r)) merged = normalizeMesh(r);
          } catch (e) { /* 退回本地合併 */ }
        }
      }
      if (!merged) merged = fbMergeMeshes(items);
      var firstMaterial = list[0].material;
      state.scene = createSceneSafe();
      var obj = addMeshToScene(state.scene, merged, '合併物件', firstMaterial);
      markDirty();
      selectObject(obj.id, -1);
      setStatus('已合併 ' + list.length + ' 個物件為一（' +
        fmtInt(meshFaces(merged).length) + ' 面）');
    }

    /* ---------------- 雕刻面板 ---------------- */

    var SCULPT_MODES = [
      ['raise', '抬起'], ['lower', '壓下'], ['smooth', '平滑'],
      ['inflate', '膨脹'], ['pinch', '收縮']
    ];

    function syncSculptPanel() {
      var panel = ref('sculpt-panel');
      panel.innerHTML = '<h4>雕刻<span class="pro3d-tag">示意</span></h4>' +
        '<div class="pro3d-btnrow">' +
        '<button class="pro3d-btn' + (state.sculpt.enabled ? ' pro3d-on' : '') +
        '" data-ref="sculpt-toggle">' +
        (state.sculpt.enabled ? '🗿 雕刻中（點此結束）' : '🗿 開始雕刻') +
        '</button></div>' +
        '<div class="pro3d-row"><label>模式</label>' +
        '<select data-ref="sculpt-mode">' +
        SCULPT_MODES.map(function (m) {
          return '<option value="' + m[0] + '"' +
            (state.sculpt.mode === m[0] ? ' selected' : '') + '>' +
            m[1] + '</option>';
        }).join('') + '</select></div>' +
        '<div class="pro3d-row"><label>筆刷半徑</label>' +
        '<input type="range" data-ref="sculpt-radius" min="0.1" max="3" ' +
        'step="0.05" value="' + state.sculpt.radius + '">' +
        '<input type="number" data-ref="sculpt-radius-num" step="0.05" ' +
        'value="' + fmt(state.sculpt.radius, 2) + '"></div>' +
        '<div class="pro3d-row"><label>強度</label>' +
        '<input type="range" data-ref="sculpt-strength" min="0.01" max="0.6" ' +
        'step="0.01" value="' + state.sculpt.strength + '">' +
        '<input type="number" data-ref="sculpt-strength-num" step="0.01" ' +
        'value="' + fmt(state.sculpt.strength, 2) + '"></div>' +
        '<div class="pro3d-hint">雕刻模式下在模型上拖曳即可塑形（示意）；' +
        '建議先細分網格，頂點越密效果越細膩。右鍵拖曳仍可平移視角。</div>';
      panel.querySelector('[data-ref="sculpt-toggle"]')
        .addEventListener('click', function () {
          setSculptEnabled(!state.sculpt.enabled);
        });
      panel.querySelector('[data-ref="sculpt-mode"]')
        .addEventListener('change', function (ev) {
          state.sculpt.mode = ev.target.value;
        });
      function bindSculpt(rangeRef, numRef, key, lo, hi) {
        var range = panel.querySelector('[data-ref="' + rangeRef + '"]');
        var number = panel.querySelector('[data-ref="' + numRef + '"]');
        range.addEventListener('input', function () {
          state.sculpt[key] = clamp(num(range.value), lo, hi);
          number.value = fmt(state.sculpt[key], 2);
        });
        number.addEventListener('change', function () {
          state.sculpt[key] = clamp(num(number.value), lo, hi);
          range.value = state.sculpt[key];
        });
      }
      bindSculpt('sculpt-radius', 'sculpt-radius-num', 'radius', 0.1, 3);
      bindSculpt('sculpt-strength', 'sculpt-strength-num', 'strength',
        0.01, 0.6);
    }

    function setSculptEnabled(enabled) {
      state.sculpt.enabled = enabled;
      actBtn('sculpt').classList.toggle('pro3d-on', enabled);
      canvas.classList.toggle('pro3d-sculpting', enabled);
      ref('modebadge').style.display = enabled ? 'block' : 'none';
      syncSculptPanel();
      setStatus(enabled
        ? '雕刻模式（示意）：在模型上拖曳塑形，Esc 結束'
        : '已結束雕刻模式');
    }

    /* ---------------- 統計面板 ---------------- */

    function syncStatsPanel() {
      var panel = ref('stats-panel');
      var obj = selectedObject();
      var sceneVerts = 0, sceneFaces = 0;
      objects().forEach(function (o) {
        var s = localMeshStats(objectMesh(o));
        sceneVerts += s.vertexCount;
        sceneFaces += s.faceCount;
      });
      var html = '<h4>統計</h4><div class="pro3d-stats">' +
        '<div><span class="pro3d-k">場景物件</span><b>' +
        objects().length + '</b></div>' +
        '<div><span class="pro3d-k">場景頂點</span><b>' +
        fmtInt(sceneVerts) + '</b></div>' +
        '<div><span class="pro3d-k">場景面數</span><b>' +
        fmtInt(sceneFaces) + '</b></div>';
      if (obj) {
        var stats = meshStatsSafe(objectMesh(obj));
        var bbox = stats.bbox;
        html += '<div style="border-top:1px solid #333a47;margin-top:6px;' +
          'padding-top:6px"><span class="pro3d-k">選取物件</span><b>' +
          esc(obj.name) + '</b></div>' +
          '<div><span class="pro3d-k">頂點</span><b>' +
          fmtInt(stats.vertexCount) + '</b></div>' +
          '<div><span class="pro3d-k">面</span><b>' +
          fmtInt(stats.faceCount) + '</b></div>' +
          '<div><span class="pro3d-k">三角形</span><b>' +
          fmtInt(stats.triangleCount) + '</b></div>' +
          '<div><span class="pro3d-k">表面積</span><b>' +
          fmt(stats.surfaceArea, 3) + '</b></div>' +
          '<div><span class="pro3d-k">體積</span><b>' +
          fmt(stats.volume, 3) + '</b>（封閉網格）</div>' +
          '<div><span class="pro3d-k">包圍盒</span><b>' +
          fmt(bbox.size[0], 2) + ' × ' + fmt(bbox.size[1], 2) + ' × ' +
          fmt(bbox.size[2], 2) + '</b></div>' +
          '<div><span class="pro3d-k">盒中心</span><b>(' +
          fmt(bbox.center[0], 2) + ', ' + fmt(bbox.center[1], 2) + ', ' +
          fmt(bbox.center[2], 2) + ')</b></div>';
        if (state.selectedFace >= 0) {
          html += '<div><span class="pro3d-k">選取面</span><b>#' +
            state.selectedFace + '</b></div>';
        }
      }
      html += '</div>';
      panel.innerHTML = html;
    }

    /* ---------------- 檔案面板（VFS 存讀） ---------------- */

    function syncFilePanel() {
      var panel = ref('file-panel');
      panel.innerHTML = '<h4>場景檔案（VFS）</h4>' +
        '<div class="pro3d-row"><label>路徑</label>' +
        '<input type="text" data-ref="scene-path" ' +
        'value="/home/user/scene-3d.json"></div>' +
        '<div class="pro3d-btnrow">' +
        '<button class="pro3d-btn" data-ref="scene-save">💾 存檔</button>' +
        '<button class="pro3d-btn" data-ref="scene-load">📂 讀檔</button>' +
        '</div>' +
        '<div class="pro3d-hint">場景以 JSON 存入虛擬檔案系統；' +
        'OBJ 匯入／匯出與 STL 匯出在上方工具列。</div>';
      panel.querySelector('[data-ref="scene-save"]')
        .addEventListener('click', saveSceneToVfs);
      panel.querySelector('[data-ref="scene-load"]')
        .addEventListener('click', loadSceneFromVfs);
    }

    function scenePath() {
      var input = ref('file-panel').querySelector('[data-ref="scene-path"]');
      var path = input ? input.value.trim() : '';
      return path || '/home/user/scene-3d.json';
    }

    function saveSceneToVfs() {
      var path = scenePath();
      if (!KOS.fs || !KOS.fs.write) {
        setStatus('⚠ 虛擬檔案系統不可用，無法存檔');
        return;
      }
      try {
        var dir = path.slice(0, path.lastIndexOf('/')) || '/';
        if (KOS.fs.mkdir && KOS.fs.exists && !KOS.fs.exists(dir)) {
          KOS.fs.mkdir(dir, true);
        }
        KOS.fs.write(path, serializeSceneSafe(state.scene));
        markClean();
        setStatus('場景已存至 ' + path);
        notify('3D 建模', '場景已存至 ' + path);
        emit('pro3d:scene-saved', { path: path });
      } catch (e) {
        setStatus('⚠ 存檔失敗：' + e.message);
      }
    }

    function loadSceneFromVfs() {
      var path = scenePath();
      if (!KOS.fs || !KOS.fs.read) {
        setStatus('⚠ 虛擬檔案系統不可用，無法讀檔');
        return;
      }
      try {
        if (KOS.fs.exists && !KOS.fs.exists(path)) {
          setStatus('⚠ 找不到檔案：' + path);
          return;
        }
        var text = KOS.fs.read(path);
        pushUndo();
        state.scene = deserializeSceneSafe(text);
        var list = objects();
        state.selectedId = list.length ? list[0].id : null;
        state.selectedFace = -1;
        markClean();
        refreshAll();
        frameAll();
        setStatus('已載入場景 ' + path + '（' + list.length + ' 個物件）');
        emit('pro3d:scene-loaded', { path: path });
      } catch (e) {
        setStatus('⚠ 讀檔失敗：' + e.message);
      }
    }

    /* ---------------- 工具列與檔案匯出入 ---------------- */

    function downloadFile(filename, content, mime) {
      try {
        var blob = content instanceof Blob
          ? content
          : new Blob([content], { type: mime || 'text/plain' });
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
        setStatus('⚠ 下載失敗：' + e.message);
        return false;
      }
    }

    function exportObj() {
      if (!objects().length) { setStatus('場景是空的，沒有可匯出的物件'); return; }
      if (downloadFile('kavalan-model.obj', exportObjSafe(state.scene),
          'text/plain')) {
        setStatus('已匯出 OBJ（' + objects().length + ' 個物件）');
      }
    }

    function exportStl() {
      if (!objects().length) { setStatus('場景是空的，沒有可匯出的物件'); return; }
      var data = exportStlSafe(state.scene);
      var content = typeof data === 'string'
        ? data
        : new Blob([data], { type: 'model/stl' });
      if (downloadFile('kavalan-model.stl', content, 'model/stl')) {
        setStatus('已匯出 STL（' + objects().length + ' 個物件）');
      }
    }

    function importObjText(text, sourceName) {
      var groups = importObjSafe(text);
      if (!groups.length) {
        setStatus('⚠ 無法解析 OBJ 內容（找不到有效面）');
        return;
      }
      pushUndo();
      var last = null;
      groups.forEach(function (group, i) {
        var presets = materialPresets();
        last = addMeshToScene(state.scene, group.mesh,
          group.name || ('匯入物件 ' + (i + 1)),
          presets[(objects().length) % presets.length]);
      });
      markDirty();
      if (last) selectObject(last.id, -1);
      refreshAll();
      frameAll();
      setStatus('已匯入 ' + (sourceName || 'OBJ') + '：' + groups.length +
        ' 個物件');
      emit('pro3d:imported', { count: groups.length });
    }

    function duplicateSelected() {
      var obj = selectedObject();
      if (!obj) { setStatus('請先選取要複製的物件'); return; }
      pushUndo();
      var copy = addMeshToScene(state.scene, cloneMesh(objectMesh(obj)),
        obj.name + ' 複本', obj.material);
      writeVec(copy, 'position',
        vAdd(readVec(obj.position), [0.8, 0, 0.8]));
      writeVec(copy, 'rotation', readVec(obj.rotation));
      writeVec(copy, 'scale', readVec(obj.scale, [1, 1, 1]));
      copy.visible = obj.visible !== false;
      markDirty();
      selectObject(copy.id, -1);
      setStatus('已複製「' + obj.name + '」');
    }

    function deleteSelected() {
      var obj = selectedObject();
      if (!obj) { setStatus('請先選取要刪除的物件'); return; }
      pushUndo();
      removeObjectFromScene(state.scene, obj);
      var list = objects();
      state.selectedId = list.length ? list[list.length - 1].id : null;
      state.selectedFace = -1;
      markDirty();
      refreshAll();
      setStatus('已刪除「' + obj.name + '」（可復原）');
    }

    function loadDemo() {
      pushUndo();
      state.scene = demoSceneSafe();
      var list = objects();
      state.selectedId = list.length ? list[0].id : null;
      state.selectedFace = -1;
      markDirty();
      refreshAll();
      frameAll();
      setStatus('已載入示範場景（' + list.length + ' 個物件）');
    }

    function clearScene() {
      if (!objects().length) { setStatus('場景已經是空的'); return; }
      pushUndo();
      state.scene = createSceneSafe();
      state.selectedId = null;
      state.selectedFace = -1;
      markDirty();
      refreshAll();
      setStatus('場景已清空（可復原）');
    }

    function toggleView(key, btnName, label) {
      state.view[key] = !state.view[key];
      actBtn(btnName).classList.toggle('pro3d-on', state.view[key]);
      setStatus(label + (state.view[key] ? '：開' : '：關'));
      requestRender();
    }

    function bindToolbar() {
      actBtn('undo').addEventListener('click', doUndo);
      actBtn('redo').addEventListener('click', doRedo);
      actBtn('wire').addEventListener('click', function () {
        toggleView('wireframe', 'wire', '線框模式');
      });
      actBtn('grid').addEventListener('click', function () {
        toggleView('grid', 'grid', '地面格線');
      });
      actBtn('axes').addEventListener('click', function () {
        toggleView('axes', 'axes', '座標軸');
      });
      actBtn('verts').addEventListener('click', function () {
        toggleView('vertices', 'verts', '頂點顯示');
      });
      actBtn('cull').addEventListener('click', function () {
        toggleView('cull', 'cull', '背面剔除');
      });
      actBtn('frame').addEventListener('click', function () {
        frameAll();
        setStatus('已框選全部物件');
      });
      actBtn('sculpt').addEventListener('click', function () {
        setSculptEnabled(!state.sculpt.enabled);
      });
      actBtn('demo').addEventListener('click', loadDemo);
      actBtn('clear').addEventListener('click', clearScene);
      actBtn('duplicate').addEventListener('click', duplicateSelected);
      actBtn('delete').addEventListener('click', deleteSelected);
      actBtn('export-obj').addEventListener('click', exportObj);
      actBtn('export-stl').addEventListener('click', exportStl);
      var fileInput = ref('fileinput');
      actBtn('import').addEventListener('click', function () {
        fileInput.click();
      });
      fileInput.addEventListener('change', function () {
        var file = fileInput.files && fileInput.files[0];
        fileInput.value = '';
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function () {
          importObjText(String(reader.result || ''), file.name);
        };
        reader.onerror = function () {
          setStatus('⚠ 讀取檔案失敗：' + file.name);
        };
        reader.readAsText(file);
      });
      /* 雙擊基本體按鈕直接以目前參數新增 */
      ref('primgrid').addEventListener('dblclick', function (ev) {
        var btn = ev.target.closest ? ev.target.closest('.pro3d-prim') : null;
        if (!btn) return;
        var idx = Array.prototype.indexOf.call(
          ref('primgrid').children, btn);
        if (PRIMITIVES[idx]) addPrimitive(PRIMITIVES[idx].kind);
      });
    }

    /* ---------------- 視埠互動 ---------------- */
    /* 左鍵拖曳旋轉、右鍵／中鍵拖曳平移、滾輪縮放、點擊選取面；
       雕刻模式下左鍵拖曳塑形。觸控：單指旋轉、雙指縮放＋平移。 */

    function pickAt(px, py) {
      var size = resizeCanvas();
      var basis = cameraBasis(state.camera);
      var ray = screenRay(state.camera, basis, px, py,
        size.width, size.height);
      var best = null;
      objects().forEach(function (obj) {
        if (obj.visible === false) return;
        var mesh = objectMesh(obj);
        if (!isValidMesh(mesh)) return;
        var world = worldVertices(obj);
        var faces = meshFaces(mesh);
        var hit = null;
        /* 核心 raycastMesh(mesh, origin, direction) 以世界座標求交
           （內部套用 mesh.transform）；失敗或未命中時用本地求交。 */
        var fn = coreFn('raycastMesh');
        if (fn) {
          try {
            var coreMesh = (Array.isArray(obj.vertices) &&
                Array.isArray(obj.faces))
              ? obj
              : { vertices: meshVertices(mesh), faces: faces,
                  transform: {
                    position: readVec(obj.position),
                    rotation: readVec(obj.rotation),
                    scale: readVec(obj.scale, [1, 1, 1])
                  } };
            var r = fn(coreMesh, ray.origin.slice(),
              ray.direction.slice());
            if (r && isNum(r.distance) && isNum(r.faceIndex) &&
                faces[r.faceIndex]) {
              hit = {
                faceIndex: Math.floor(r.faceIndex),
                distance: r.distance,
                point: r.point ? readVec(r.point) : null
              };
            }
          } catch (e) { hit = null; }
        }
        if (!hit) {
          hit = raycastWorldMesh(world, faces, ray.origin, ray.direction);
        }
        if (hit && (!best || hit.distance < best.distance)) {
          best = { obj: obj, faceIndex: hit.faceIndex,
                   distance: hit.distance, point: hit.point };
        }
      });
      return best;
    }

    /* 世界座標點轉物件本地座標（逆變換：先扣平移、逆旋轉、除縮放）。 */
    function worldToLocal(obj, point) {
      var pos = readVec(obj.position);
      var rot = readVec(obj.rotation);
      var scl = readVec(obj.scale, [1, 1, 1]);
      var rel = vSub(point, pos);
      var unrotated = matVec(eulerMatrix(vScale(rot, -1)), rel);
      return [
        unrotated[0] / (scl[0] || 1),
        unrotated[1] / (scl[1] || 1),
        unrotated[2] / (scl[2] || 1)
      ];
    }

    var drag = null;

    function canvasPos(ev) {
      var rect = canvas.getBoundingClientRect();
      return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
    }

    function sculptDab(px, py) {
      var hit = pickAt(px, py);
      if (!hit || !hit.point) return false;
      var obj = hit.obj;
      if (obj.id !== state.selectedId) selectObject(obj.id, hit.faceIndex);
      var localPoint = worldToLocal(obj, hit.point);
      var scl = readVec(obj.scale, [1, 1, 1]);
      var avgScale = Math.max(0.05,
        (Math.abs(scl[0]) + Math.abs(scl[1]) + Math.abs(scl[2])) / 3);
      var result = applySculpt(objectMesh(obj), localPoint,
        state.sculpt.radius / avgScale,
        state.sculpt.strength / avgScale,
        state.sculpt.mode);
      if (isValidMesh(result)) {
        setObjectMesh(obj, result);
        markDirty();
        requestRender();
        return true;
      }
      return false;
    }

    function bindViewport() {
      canvas.addEventListener('contextmenu', function (ev) {
        ev.preventDefault();
      });

      canvas.addEventListener('pointerdown', function (ev) {
        root.focus();
        canvas.setPointerCapture(ev.pointerId);
        var pos = canvasPos(ev);
        var mode = 'orbit';
        if (ev.button === 2 || ev.button === 1 || ev.shiftKey) mode = 'pan';
        else if (state.sculpt.enabled && ev.button === 0) mode = 'sculpt';
        drag = {
          mode: mode, startX: pos.x, startY: pos.y,
          lastX: pos.x, lastY: pos.y, moved: 0,
          sculptSnapshotTaken: false
        };
        if (mode === 'sculpt') {
          pushUndo();
          drag.sculptSnapshotTaken = true;
          sculptDab(pos.x, pos.y);
        }
      });

      canvas.addEventListener('pointermove', function (ev) {
        if (!drag) return;
        var pos = canvasPos(ev);
        var dx = pos.x - drag.lastX;
        var dy = pos.y - drag.lastY;
        drag.moved += Math.abs(pos.x - drag.startX) +
          Math.abs(pos.y - drag.startY);
        drag.lastX = pos.x;
        drag.lastY = pos.y;
        var cam = state.camera;
        if (drag.mode === 'orbit') {
          cam.azimuth -= dx * 0.45;
          cam.elevation = clamp(cam.elevation + dy * 0.45, -85, 85);
          requestRender();
        } else if (drag.mode === 'pan') {
          var basis = cameraBasis(cam);
          var scale = cam.distance * 0.0016;
          cam.target = vAdd(cam.target,
            vAdd(vScale(basis.right, -dx * scale),
                 vScale(basis.up, dy * scale)));
          requestRender();
        } else if (drag.mode === 'sculpt') {
          sculptDab(pos.x, pos.y);
        }
      });

      function endDrag(ev) {
        if (!drag) return;
        var wasClick = drag.moved < 6 && drag.mode === 'orbit';
        var pos = canvasPos(ev);
        var mode = drag.mode;
        drag = null;
        if (mode === 'sculpt') {
          renderObjectList();
          syncStatsPanel();
          setStatus('雕刻完成（示意），可按 Ctrl+Z 復原');
          return;
        }
        if (wasClick) {
          var hit = pickAt(pos.x, pos.y);
          if (hit) {
            selectObject(hit.obj.id, hit.faceIndex);
            setStatus('已選取「' + hit.obj.name + '」面 #' + hit.faceIndex +
              '（距離 ' + fmt(hit.distance, 2) + '）');
          } else {
            selectObject(null, -1);
            setStatus('未選取物件');
          }
        }
      }
      canvas.addEventListener('pointerup', endDrag);
      canvas.addEventListener('pointercancel', function () { drag = null; });

      canvas.addEventListener('wheel', function (ev) {
        ev.preventDefault();
        var factor = Math.exp(ev.deltaY * 0.0012);
        state.camera.distance = clamp(state.camera.distance * factor,
          1.2, 80);
        requestRender();
      }, { passive: false });

      /* 觸控雙指縮放 */
      var pinch = null;
      canvas.addEventListener('touchstart', function (ev) {
        if (ev.touches.length === 2) {
          var a = ev.touches[0], b = ev.touches[1];
          pinch = {
            dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
            camDist: state.camera.distance
          };
          drag = null;
        }
      }, { passive: true });
      canvas.addEventListener('touchmove', function (ev) {
        if (pinch && ev.touches.length === 2) {
          ev.preventDefault();
          var a = ev.touches[0], b = ev.touches[1];
          var d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
          if (d > 0) {
            state.camera.distance = clamp(
              pinch.camDist * pinch.dist / d, 1.2, 80);
            requestRender();
          }
        }
      }, { passive: false });
      canvas.addEventListener('touchend', function () { pinch = null; });
    }

    /* ---------------- 鍵盤快捷鍵 ---------------- */

    function bindKeyboard() {
      root.addEventListener('keydown', function (ev) {
        var target = ev.target;
        var tag = target && target.tagName;
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
          if (ev.key !== 'Escape') return;
          target.blur();
          root.focus();
          return;
        }
        var key = ev.key.toLowerCase();
        if ((ev.ctrlKey || ev.metaKey) && key === 'z') {
          ev.preventDefault();
          if (ev.shiftKey) doRedo(); else doUndo();
        } else if ((ev.ctrlKey || ev.metaKey) && key === 'y') {
          ev.preventDefault();
          doRedo();
        } else if ((ev.ctrlKey || ev.metaKey) && key === 's') {
          ev.preventDefault();
          saveSceneToVfs();
        } else if ((ev.ctrlKey || ev.metaKey) && key === 'd') {
          ev.preventDefault();
          duplicateSelected();
        } else if (key === 'delete' || key === 'backspace') {
          ev.preventDefault();
          deleteSelected();
        } else if (key === 'w') {
          toggleView('wireframe', 'wire', '線框模式');
        } else if (key === 'g') {
          toggleView('grid', 'grid', '地面格線');
        } else if (key === 'f') {
          frameAll();
          setStatus('已框選全部物件');
        } else if (key === 's') {
          setSculptEnabled(!state.sculpt.enabled);
        } else if (key === 'escape') {
          if (state.sculpt.enabled) setSculptEnabled(false);
          else selectObject(null, -1);
        } else if (key.indexOf('arrow') === 0) {
          ev.preventDefault();
          var step = ev.shiftKey ? 10 : 3;
          if (key === 'arrowleft') state.camera.azimuth += step;
          if (key === 'arrowright') state.camera.azimuth -= step;
          if (key === 'arrowup') {
            state.camera.elevation = clamp(
              state.camera.elevation + step, -85, 85);
          }
          if (key === 'arrowdown') {
            state.camera.elevation = clamp(
              state.camera.elevation - step, -85, 85);
          }
          requestRender();
        }
      });
    }

    /* ---------------- 整體刷新與初始化 ---------------- */

    function refreshAll() {
      renderObjectList();
      syncTransformPanel();
      syncMaterialPanel();
      syncEditPanel();
      syncStatsPanel();
      syncUndoButtons();
      requestRender();
    }

    bindToolbar();
    bindViewport();
    bindKeyboard();
    renderPrimitiveGrid();
    renderPrimitiveParams();
    syncLightPanel();
    syncSculptPanel();
    syncFilePanel();

    /* 初始場景：args.sceneJson / args.objText / args.path 優先，
       否則載入示範場景讓使用者立刻看到模型。 */
    var initialized = false;
    try {
      if (args.sceneJson) {
        state.scene = deserializeSceneSafe(String(args.sceneJson));
        initialized = true;
      } else if (args.objText) {
        var groups = importObjSafe(String(args.objText));
        groups.forEach(function (group) {
          addMeshToScene(state.scene, group.mesh, group.name);
        });
        initialized = groups.length > 0;
      } else if (args.path && KOS.fs && KOS.fs.read &&
                 KOS.fs.exists && KOS.fs.exists(args.path)) {
        state.scene = deserializeSceneSafe(KOS.fs.read(args.path));
        initialized = true;
      }
    } catch (e) {
      setStatus('⚠ 初始場景載入失敗，改用示範場景：' + e.message);
      initialized = false;
    }
    if (!initialized) state.scene = demoSceneSafe();
    var initialList = objects();
    state.selectedId = initialList.length ? initialList[0].id : null;
    refreshAll();
    frameAll();
    markClean();
    setStatus('拖曳旋轉 · 右鍵平移 · 滾輪縮放 · 點擊面選取 · ' +
      'W 線框 · F 框選 · S 雕刻（示意）');
    root.focus();

    var resizeObserver = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(function () { requestRender(); });
      resizeObserver.observe(viewport);
    }
    if (win.onResize) {
      try { win.onResize(function () { requestRender(); }); }
      catch (e) { /* 忽略 */ }
    }
    if (win.onClose) {
      try {
        win.onClose(function () {
          state.closed = true;
          if (resizeObserver) resizeObserver.disconnect();
        });
      } catch (e) { /* 忽略 */ }
    }

    /* 供整合測試與其他應用程式操作的控制把手 */
    return {
      state: state,
      addPrimitive: addPrimitive,
      loadDemo: loadDemo,
      clearScene: clearScene,
      frameAll: frameAll,
      undo: doUndo,
      redo: doRedo,
      exportObj: function () { return exportObjSafe(state.scene); },
      exportStl: function () { return exportStlSafe(state.scene); },
      importObjText: importObjText,
      serialize: function () { return serializeSceneSafe(state.scene); }
    };
  }

  /* ================================================================ */
  /* 模組匯出與應用註冊                                                */
  /* ================================================================ */

  KOS.pro.modelerUI = {
    version: '1.0.0',
    open: openModeler,
    primitives: PRIMITIVES,
    /* 純邏輯輔助函式（供測試與其他模組重用） */
    createPrimitiveMesh: createPrimitiveMesh,
    applyMeshOp: applyMeshOp,
    applySculpt: applySculpt,
    meshStats: meshStatsSafe,
    materialPresets: materialPresets,
    demoScene: demoSceneSafe,
    createScene: createSceneSafe,
    addMeshToScene: addMeshToScene,
    exportOBJ: exportObjSafe,
    exportSTL: exportStlSafe,
    importOBJ: importObjSafe,
    serializeScene: serializeSceneSafe,
    deserializeScene: deserializeSceneSafe,
    _test: {
      clamp: clamp,
      hexToRgb: hexToRgb,
      rgbToHex: rgbToHex,
      normalizeColor: normalizeColor,
      eulerMatrix: eulerMatrix,
      matVec: matVec,
      readVec: readVec,
      writeVec: writeVec,
      meshVertices: meshVertices,
      meshFaces: meshFaces,
      isValidMesh: isValidMesh,
      normalizeMesh: normalizeMesh,
      faceNormal: faceNormal,
      triangulateMesh: triangulateMesh,
      localMeshStats: localMeshStats,
      localVertexNormals: localVertexNormals,
      fallbackPrimitives: FALLBACK_PRIMITIVES,
      fbExtrudeFace: fbExtrudeFace,
      fbSubdivide: fbSubdivide,
      fbBevelLite: fbBevelLite,
      fbSmooth: fbSmooth,
      fbMirror: fbMirror,
      fbWeld: fbWeld,
      fbFlipNormals: fbFlipNormals,
      fbMergeMeshes: fbMergeMeshes,
      fbSculpt: fbSculpt,
      shape2DPoints: shape2DPoints,
      extrudePolygon: extrudePolygon,
      makeOrbitCamera: makeOrbitCamera,
      cameraEye: cameraEye,
      cameraBasis: cameraBasis,
      projectPoint: projectPoint,
      screenRay: screenRay,
      rayTriangle: rayTriangle,
      raycastWorldMesh: raycastWorldMesh,
      shadeColor: shadeColor,
      sceneObjects: sceneObjects,
      objectMesh: objectMesh,
      ensureObjectFields: ensureObjectFields,
      arrayOffsets: arrayOffsets,
      localObjExport: localObjExport,
      localObjImport: localObjImport,
      localStlExport: localStlExport
    }
  };

  if (typeof document !== 'undefined' && KOS.registerApp) {
    KOS.registerApp({
      id: 'pro-3d',
      name: '3D 建模',
      icon: '🧊',
      category: '專業工具',
      width: 1100,
      height: 720,
      open: openModeler
    });
  }
})();
