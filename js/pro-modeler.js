var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.pro = KOS.pro || {};
(function () {
  'use strict';

  /* ============================================================
     WhiskyBoss Everything — Pro 3D 建模核心 (pro-modeler)
     純邏輯、零外部相依、無 DOM，可在 Node vm 以 {console} 載入。
     UI 由其他檔案負責；本檔只提供幾何 / 材質 / 場景 / 檔案格式。

     座標系：右手座標，Y 軸向上，Z 軸朝向觀看者。
     角度：transform.rotation 與所有公開 API 一律使用「度」。
     矩陣：長度 16 的 row-major 陣列，m[row * 4 + col]，
           點變換為 p' = M * [x, y, z, 1]。
     Euler 順序：M = T * Rz * Ry * Rx * S（先縮放，再依 X、Y、Z 旋轉，
           最後平移；以欄向量慣例解讀）。
     網格模型：
       {
         name: '立方體',
         vertices: [[x, y, z], ...],
         faces: [[i, j, k, ...], ...],        // 多邊形面，逆時針 = 外法線
         faceMaterials: [materialOrNull, ...],// 可選，逐面材質
         uvs: [[u, v], ...],                  // 可選，逐頂點
         material: {id, name, color, roughness, metalness, emissive},
         transform: {position, rotation(度), scale},
         visible: true
       }
     faceMaterials 元素可為材質物件、預設材質 id 字串、
     MATERIALS 索引數字，或 null（沿用 mesh.material）。

     已知限制（誠實標示）：
       - 不提供布林運算（CSG）；booleanLite 明確回報不支援，
         僅提供包圍盒交集 / 聯集等輔助判斷。
       - bevelLite 為「頂點截角」近似倒角（示意），不是 CAD 圓角。
       - decimateLite 為頂點叢集簡化（示意），不保證拓撲品質。
       - 凹多邊形面以耳切法三角化；自交多邊形結果不保證。
     ============================================================ */

  var PI = Math.PI;
  var TAU = PI * 2;
  var DEG = PI / 180;
  var EPS = 1e-9;
  var shared = (KOS.pro && KOS.pro.shared) || null;

  /* ---------------- 純量工具 ---------------- */

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function num(v, fallback) {
    return isNum(v) ? v : fallback;
  }

  function clamp(v, lo, hi) {
    if (lo > hi) { var t = lo; lo = hi; hi = t; }
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  function clamp01(v) {
    return clamp(v, 0, 1);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function inverseLerp(a, b, v) {
    if (Math.abs(b - a) < EPS) return 0;
    return (v - a) / (b - a);
  }

  function remap(v, inLo, inHi, outLo, outHi) {
    return lerp(outLo, outHi, inverseLerp(inLo, inHi, v));
  }

  function smoothstep(edge0, edge1, x) {
    var t = clamp01(inverseLerp(edge0, edge1, x));
    return t * t * (3 - 2 * t);
  }

  function smootherstep(edge0, edge1, x) {
    var t = clamp01(inverseLerp(edge0, edge1, x));
    return t * t * t * (t * (t * 6 - 15) + 10);
  }

  function deg2rad(d) {
    return d * DEG;
  }

  function rad2deg(r) {
    return r / DEG;
  }

  function wrapDegrees(d) {
    var r = d % 360;
    if (r > 180) r -= 360;
    if (r < -180) r += 360;
    return r;
  }

  function lerpAngleDeg(a, b, t) {
    return a + wrapDegrees(b - a) * t;
  }

  function roundTo(v, places) {
    var f = Math.pow(10, places === undefined ? 6 : places);
    return Math.round(v * f) / f;
  }

  function formatNumber(v, places) {
    var p = places === undefined ? 4 : places;
    var s = Number(v).toFixed(p);
    if (s.indexOf('.') >= 0) {
      s = s.replace(/0+$/, '').replace(/\.$/, '');
    }
    if (s === '-0') s = '0';
    return s;
  }

  /* 具種子的偽隨機（mulberry32），讓雕刻噪聲 / 測試可重現。 */
  function makeRng(seed) {
    var state = (seed === undefined ? 123456789 : seed) >>> 0;
    if (state === 0) state = 0x9e3779b9;
    return function () {
      state = (state + 0x6d2b79f5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashString(str) {
    var h = 2166136261;
    var s = String(str);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  var idCounter = 0;
  function nextId(prefix) {
    if (shared && typeof shared.nextId === 'function') {
      try { return shared.nextId(prefix || 'obj'); } catch (e) { /* fall through */ }
    }
    idCounter += 1;
    return (prefix || 'obj') + '-' + idCounter.toString(36) + '-' +
      (Date.now() % 100000).toString(36);
  }

  function deepClone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      var arr = new Array(value.length);
      for (var i = 0; i < value.length; i++) arr[i] = deepClone(value[i]);
      return arr;
    }
    var out = {};
    for (var k in value) {
      if (Object.prototype.hasOwnProperty.call(value, k)) {
        out[k] = deepClone(value[k]);
      }
    }
    return out;
  }

  /* ---------------- 三維向量 ---------------- */

  function vec3(x, y, z) {
    if (Array.isArray(x)) return [num(x[0], 0), num(x[1], 0), num(x[2], 0)];
    return [num(x, 0), num(y, 0), num(z, 0)];
  }

  function vClone(a) {
    return [a[0], a[1], a[2]];
  }

  function vAdd(a, b) {
    return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  }

  function vSub(a, b) {
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  }

  function vScale(a, s) {
    return [a[0] * s, a[1] * s, a[2] * s];
  }

  function vNeg(a) {
    return [-a[0], -a[1], -a[2]];
  }

  function vDot(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  }

  function vCross(a, b) {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0]
    ];
  }

  function vLenSq(a) {
    return vDot(a, a);
  }

  function vLen(a) {
    return Math.sqrt(vLenSq(a));
  }

  function vDist(a, b) {
    return vLen(vSub(a, b));
  }

  function vDistSq(a, b) {
    var dx = a[0] - b[0];
    var dy = a[1] - b[1];
    var dz = a[2] - b[2];
    return dx * dx + dy * dy + dz * dz;
  }

  function vNormalize(a, fallback) {
    var len = vLen(a);
    if (len < EPS) return fallback ? vClone(fallback) : [0, 1, 0];
    return [a[0] / len, a[1] / len, a[2] / len];
  }

  function vLerp(a, b, t) {
    return [
      lerp(a[0], b[0], t),
      lerp(a[1], b[1], t),
      lerp(a[2], b[2], t)
    ];
  }

  function vMid(a, b) {
    return vLerp(a, b, 0.5);
  }

  function vReflect(v, n) {
    var d = 2 * vDot(v, n);
    return [v[0] - d * n[0], v[1] - d * n[1], v[2] - d * n[2]];
  }

  function vAngleDeg(a, b) {
    var la = vLen(a);
    var lb = vLen(b);
    if (la < EPS || lb < EPS) return 0;
    return rad2deg(Math.acos(clamp(vDot(a, b) / (la * lb), -1, 1)));
  }

  function vProjectOnto(v, axis) {
    var lenSq = vLenSq(axis);
    if (lenSq < EPS) return [0, 0, 0];
    return vScale(axis, vDot(v, axis) / lenSq);
  }

  function vReject(v, axis) {
    return vSub(v, vProjectOnto(v, axis));
  }

  /* 任取一條與 n 不平行的軸，造出正交基底 {tangent, bitangent}。 */
  function orthonormalBasis(n) {
    var normal = vNormalize(n);
    var helper = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    var tangent = vNormalize(vCross(helper, normal));
    var bitangent = vCross(normal, tangent);
    return { normal: normal, tangent: tangent, bitangent: bitangent };
  }

  /* 繞任意軸旋轉（Rodrigues 公式），angleDeg 為度。 */
  function vRotateAxis(v, axis, angleDeg) {
    var k = vNormalize(axis);
    var th = deg2rad(angleDeg);
    var c = Math.cos(th);
    var s = Math.sin(th);
    var term1 = vScale(v, c);
    var term2 = vScale(vCross(k, v), s);
    var term3 = vScale(k, vDot(k, v) * (1 - c));
    return vAdd(vAdd(term1, term2), term3);
  }

  function closestPointOnSegment(p, a, b) {
    var ab = vSub(b, a);
    var lenSq = vLenSq(ab);
    if (lenSq < EPS) return vClone(a);
    var t = clamp01(vDot(vSub(p, a), ab) / lenSq);
    return vAdd(a, vScale(ab, t));
  }

  function distancePointToSegment(p, a, b) {
    return vDist(p, closestPointOnSegment(p, a, b));
  }

  /* 點到平面（point + normal）的帶號距離，正值在法線側。 */
  function signedDistanceToPlane(p, planePoint, planeNormal) {
    return vDot(vSub(p, planePoint), vNormalize(planeNormal));
  }

  function projectPointOntoPlane(p, planePoint, planeNormal) {
    var n = vNormalize(planeNormal);
    return vSub(p, vScale(n, vDot(vSub(p, planePoint), n)));
  }

  /* ---------------- 4x4 矩陣（row-major） ---------------- */

  function matIdentity() {
    return [
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1
    ];
  }

  function matMultiply(a, b) {
    var out = new Array(16);
    for (var r = 0; r < 4; r++) {
      for (var c = 0; c < 4; c++) {
        var sum = 0;
        for (var k = 0; k < 4; k++) {
          sum += a[r * 4 + k] * b[k * 4 + c];
        }
        out[r * 4 + c] = sum;
      }
    }
    return out;
  }

  function matTranspose(m) {
    var out = new Array(16);
    for (var r = 0; r < 4; r++) {
      for (var c = 0; c < 4; c++) {
        out[c * 4 + r] = m[r * 4 + c];
      }
    }
    return out;
  }

  function matTranslation(p) {
    var v = vec3(p);
    return [
      1, 0, 0, v[0],
      0, 1, 0, v[1],
      0, 0, 1, v[2],
      0, 0, 0, 1
    ];
  }

  function matScale(s) {
    var v = Array.isArray(s) ? vec3(s) : [num(s, 1), num(s, 1), num(s, 1)];
    return [
      v[0], 0, 0, 0,
      0, v[1], 0, 0,
      0, 0, v[2], 0,
      0, 0, 0, 1
    ];
  }

  function matRotationX(deg) {
    var th = deg2rad(deg);
    var c = Math.cos(th);
    var s = Math.sin(th);
    return [
      1, 0, 0, 0,
      0, c, -s, 0,
      0, s, c, 0,
      0, 0, 0, 1
    ];
  }

  function matRotationY(deg) {
    var th = deg2rad(deg);
    var c = Math.cos(th);
    var s = Math.sin(th);
    return [
      c, 0, s, 0,
      0, 1, 0, 0,
      -s, 0, c, 0,
      0, 0, 0, 1
    ];
  }

  function matRotationZ(deg) {
    var th = deg2rad(deg);
    var c = Math.cos(th);
    var s = Math.sin(th);
    return [
      c, -s, 0, 0,
      s, c, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1
    ];
  }

  function matRotationAxis(axis, deg) {
    var k = vNormalize(axis);
    var th = deg2rad(deg);
    var c = Math.cos(th);
    var s = Math.sin(th);
    var t = 1 - c;
    var x = k[0], y = k[1], z = k[2];
    return [
      t * x * x + c, t * x * y - s * z, t * x * z + s * y, 0,
      t * x * y + s * z, t * y * y + c, t * y * z - s * x, 0,
      t * x * z - s * y, t * y * z + s * x, t * z * z + c, 0,
      0, 0, 0, 1
    ];
  }

  function matDeterminant(m) {
    function det3(a, b, c, d, e, f, g, h, i) {
      return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
    }
    return (
      m[0] * det3(m[5], m[6], m[7], m[9], m[10], m[11], m[13], m[14], m[15]) -
      m[1] * det3(m[4], m[6], m[7], m[8], m[10], m[11], m[12], m[14], m[15]) +
      m[2] * det3(m[4], m[5], m[7], m[8], m[9], m[11], m[12], m[13], m[15]) -
      m[3] * det3(m[4], m[5], m[6], m[8], m[9], m[10], m[12], m[13], m[14])
    );
  }

  /* 一般 4x4 逆矩陣（餘因子 / 伴隨矩陣法）；奇異時回傳 null。 */
  function matInverse(m) {
    var det = matDeterminant(m);
    if (Math.abs(det) < EPS) return null;
    var out = new Array(16);
    for (var r = 0; r < 4; r++) {
      for (var c = 0; c < 4; c++) {
        /* 餘子式：刪去第 r 列、第 c 行後的 3x3 行列式。 */
        var minor = [];
        for (var i = 0; i < 4; i++) {
          if (i === r) continue;
          for (var j = 0; j < 4; j++) {
            if (j === c) continue;
            minor.push(m[i * 4 + j]);
          }
        }
        var det3 =
          minor[0] * (minor[4] * minor[8] - minor[5] * minor[7]) -
          minor[1] * (minor[3] * minor[8] - minor[5] * minor[6]) +
          minor[2] * (minor[3] * minor[7] - minor[4] * minor[6]);
        var sign = ((r + c) % 2 === 0) ? 1 : -1;
        /* 伴隨矩陣 = 餘因子矩陣的轉置，故寫入 [c][r]。 */
        out[c * 4 + r] = sign * det3 / det;
      }
    }
    return out;
  }

  function transformPoint(m, p) {
    var x = p[0], y = p[1], z = p[2];
    var w = m[12] * x + m[13] * y + m[14] * z + m[15];
    var iw = Math.abs(w) < EPS ? 1 : 1 / w;
    return [
      (m[0] * x + m[1] * y + m[2] * z + m[3]) * iw,
      (m[4] * x + m[5] * y + m[6] * z + m[7]) * iw,
      (m[8] * x + m[9] * y + m[10] * z + m[11]) * iw
    ];
  }

  /* 方向向量變換：忽略平移，不做透視除法。 */
  function transformDirection(m, d) {
    return [
      m[0] * d[0] + m[1] * d[1] + m[2] * d[2],
      m[4] * d[0] + m[5] * d[1] + m[6] * d[2],
      m[8] * d[0] + m[9] * d[1] + m[10] * d[2]
    ];
  }

  /* 法線變換需用逆轉置的 3x3 部分；奇異時退回原方向。 */
  function transformNormal(m, n) {
    var inv = matInverse(m);
    if (!inv) return vNormalize(n);
    return vNormalize([
      inv[0] * n[0] + inv[4] * n[1] + inv[8] * n[2],
      inv[1] * n[0] + inv[5] * n[1] + inv[9] * n[2],
      inv[2] * n[0] + inv[6] * n[1] + inv[10] * n[2]
    ]);
  }

  function matLookAt(eye, target, up) {
    var e = vec3(eye);
    var forward = vNormalize(vSub(vec3(target), e), [0, 0, -1]);
    var right = vNormalize(vCross(forward, vec3(up || [0, 1, 0])), [1, 0, 0]);
    var trueUp = vCross(right, forward);
    return [
      right[0], right[1], right[2], -vDot(right, e),
      trueUp[0], trueUp[1], trueUp[2], -vDot(trueUp, e),
      -forward[0], -forward[1], -forward[2], vDot(forward, e),
      0, 0, 0, 1
    ];
  }

  function matPerspective(fovDeg, aspect, near, far) {
    var f = 1 / Math.tan(deg2rad(clamp(num(fovDeg, 50), 1, 179)) / 2);
    var a = Math.max(0.01, num(aspect, 1));
    var n = Math.max(0.001, num(near, 0.1));
    var fa = Math.max(n + 0.001, num(far, 500));
    return [
      f / a, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (fa + n) / (n - fa), (2 * fa * n) / (n - fa),
      0, 0, -1, 0
    ];
  }

  function matOrtho(left, right, bottom, top, near, far) {
    var rl = right - left;
    var tb = top - bottom;
    var fn = far - near;
    return [
      2 / rl, 0, 0, -(right + left) / rl,
      0, 2 / tb, 0, -(top + bottom) / tb,
      0, 0, -2 / fn, -(far + near) / fn,
      0, 0, 0, 1
    ];
  }

  /* ---------------- 顏色 ---------------- */

  function hexToRgb(hex) {
    if (Array.isArray(hex)) {
      return [clamp01(num(hex[0], 0)), clamp01(num(hex[1], 0)), clamp01(num(hex[2], 0))];
    }
    var s = String(hex || '#cccccc').trim();
    if (s.charAt(0) === '#') s = s.slice(1);
    if (s.length === 3) {
      s = s.charAt(0) + s.charAt(0) + s.charAt(1) + s.charAt(1) +
        s.charAt(2) + s.charAt(2);
    }
    var value = parseInt(s, 16);
    if (!isFinite(value) || s.length !== 6) return [0.8, 0.8, 0.8];
    return [
      ((value >> 16) & 255) / 255,
      ((value >> 8) & 255) / 255,
      (value & 255) / 255
    ];
  }

  function rgbToHex(rgb) {
    function part(v) {
      var n = Math.round(clamp01(v) * 255);
      var s = n.toString(16);
      return s.length === 1 ? '0' + s : s;
    }
    return '#' + part(rgb[0]) + part(rgb[1]) + part(rgb[2]);
  }

  function rgbToCss(rgb, alpha) {
    var r = Math.round(clamp01(rgb[0]) * 255);
    var g = Math.round(clamp01(rgb[1]) * 255);
    var b = Math.round(clamp01(rgb[2]) * 255);
    if (alpha === undefined || alpha >= 1) {
      return 'rgb(' + r + ',' + g + ',' + b + ')';
    }
    return 'rgba(' + r + ',' + g + ',' + b + ',' + clamp01(alpha) + ')';
  }

  function mixColor(a, b, t) {
    var ca = hexToRgb(a);
    var cb = hexToRgb(b);
    return [
      lerp(ca[0], cb[0], t),
      lerp(ca[1], cb[1], t),
      lerp(ca[2], cb[2], t)
    ];
  }

  function scaleColor(rgb, factor) {
    return [
      clamp01(rgb[0] * factor),
      clamp01(rgb[1] * factor),
      clamp01(rgb[2] * factor)
    ];
  }

  function srgbToLinearChannel(c) {
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function linearToSrgbChannel(c) {
    c = clamp01(c);
    return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  }

  function hslToRgb(h, s, l) {
    var hue = ((h % 360) + 360) % 360 / 360;
    var sat = clamp01(s);
    var lig = clamp01(l);
    if (sat < EPS) return [lig, lig, lig];
    var q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
    var p = 2 * lig - q;
    function channel(t) {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    }
    return [channel(hue + 1 / 3), channel(hue), channel(hue - 1 / 3)];
  }

  /* ---------------- 材質 ---------------- */

  /* 預設材質庫（PBR 風格參數；emissive 為 hex 或 [r,g,b]）。
     color / emissive 一律存 hex 字串，方便 UI 色票與 JSON 序列化。 */
  var MATERIALS = [
    { id: 'matte-white', name: '霧面白', color: '#f2f0eb', roughness: 0.85, metalness: 0.0, emissive: '#000000' },
    { id: 'charcoal', name: '炭黑', color: '#2b2e33', roughness: 0.7, metalness: 0.1, emissive: '#000000' },
    { id: 'crimson', name: '緋紅漆', color: '#b3232a', roughness: 0.35, metalness: 0.05, emissive: '#000000' },
    { id: 'ocean-blue', name: '海洋藍', color: '#1f6fb2', roughness: 0.4, metalness: 0.05, emissive: '#000000' },
    { id: 'forest-green', name: '森林綠', color: '#2e7d4f', roughness: 0.6, metalness: 0.0, emissive: '#000000' },
    { id: 'sun-yellow', name: '向日葵黃', color: '#f2c230', roughness: 0.5, metalness: 0.0, emissive: '#000000' },
    { id: 'tangerine', name: '橘子橙', color: '#e8762c', roughness: 0.5, metalness: 0.0, emissive: '#000000' },
    { id: 'violet', name: '紫羅蘭', color: '#7a4fa3', roughness: 0.45, metalness: 0.05, emissive: '#000000' },
    { id: 'rose-pink', name: '玫瑰粉', color: '#e58bb1', roughness: 0.55, metalness: 0.0, emissive: '#000000' },
    { id: 'polished-gold', name: '拋光金', color: '#d4af37', roughness: 0.22, metalness: 1.0, emissive: '#000000' },
    { id: 'brushed-silver', name: '拉絲銀', color: '#c0c4cc', roughness: 0.38, metalness: 1.0, emissive: '#000000' },
    { id: 'copper', name: '紅銅', color: '#b87333', roughness: 0.32, metalness: 1.0, emissive: '#000000' },
    { id: 'cast-iron', name: '鑄鐵', color: '#4a4d52', roughness: 0.62, metalness: 0.85, emissive: '#000000' },
    { id: 'chrome', name: '鉻亮面', color: '#e8ecf0', roughness: 0.08, metalness: 1.0, emissive: '#000000' },
    { id: 'oak-wood', name: '橡木', color: '#a97c50', roughness: 0.8, metalness: 0.0, emissive: '#000000' },
    { id: 'walnut-wood', name: '胡桃木', color: '#5d4037', roughness: 0.75, metalness: 0.0, emissive: '#000000' },
    { id: 'marble', name: '大理石', color: '#e6e2d8', roughness: 0.28, metalness: 0.0, emissive: '#000000' },
    { id: 'concrete', name: '清水混凝土', color: '#9a9a96', roughness: 0.95, metalness: 0.0, emissive: '#000000' },
    { id: 'terracotta', name: '陶土紅', color: '#b56545', roughness: 0.9, metalness: 0.0, emissive: '#000000' },
    { id: 'jade', name: '翡翠', color: '#3fa37c', roughness: 0.25, metalness: 0.0, emissive: '#06231a' },
    { id: 'rubber', name: '橡膠黑', color: '#1c1c1e', roughness: 0.98, metalness: 0.0, emissive: '#000000' },
    { id: 'ceramic-glaze', name: '陶瓷釉', color: '#dfe9ec', roughness: 0.15, metalness: 0.0, emissive: '#000000' },
    { id: 'neon-cyan', name: '霓虹青', color: '#123a44', roughness: 0.4, metalness: 0.0, emissive: '#19d3da' },
    { id: 'neon-magenta', name: '霓虹洋紅', color: '#3d1230', roughness: 0.4, metalness: 0.0, emissive: '#ff2e9a' },
    { id: 'warm-lamp', name: '暖光燈罩', color: '#f5e3b8', roughness: 0.6, metalness: 0.0, emissive: '#ffb84d' },
    { id: 'lava', name: '熔岩', color: '#3a1408', roughness: 0.85, metalness: 0.0, emissive: '#ff5a1f' },
    { id: 'ice', name: '冰晶', color: '#bfe6f2', roughness: 0.18, metalness: 0.0, emissive: '#1a3440' },
    { id: 'sand', name: '沙地', color: '#d9c08a', roughness: 1.0, metalness: 0.0, emissive: '#000000' },
    { id: 'grass', name: '草地', color: '#5da653', roughness: 0.95, metalness: 0.0, emissive: '#000000' },
    { id: 'sky-clay', name: '天空黏土', color: '#8fc7e8', roughness: 0.9, metalness: 0.0, emissive: '#000000' }
  ];

  function normalizeMaterial(input, fallbackName) {
    var src = input || {};
    if (typeof src === 'string') src = getMaterialPreset(src) || { color: src };
    if (typeof src === 'number') src = MATERIALS[src] || {};
    return {
      id: src.id || null,
      name: src.name || fallbackName || '自訂材質',
      color: rgbToHex(hexToRgb(src.color || '#c8ccd2')),
      roughness: clamp01(num(src.roughness, 0.6)),
      metalness: clamp01(num(src.metalness, 0)),
      emissive: rgbToHex(hexToRgb(src.emissive || '#000000')),
      opacity: clamp01(num(src.opacity, 1))
    };
  }

  function createMaterial(options) {
    return normalizeMaterial(options || {});
  }

  function cloneMaterial(material) {
    return normalizeMaterial(deepClone(material || {}));
  }

  function getMaterialPreset(id) {
    for (var i = 0; i < MATERIALS.length; i++) {
      if (MATERIALS[i].id === id) return cloneMaterial(MATERIALS[i]);
    }
    return null;
  }

  function listMaterials() {
    return MATERIALS.map(function (m) { return cloneMaterial(m); });
  }

  /* 解析逐面材質：物件 / id 字串 / 索引 / null 都可。 */
  function resolveFaceMaterial(mesh, faceIndex) {
    if (mesh && Array.isArray(mesh.faceMaterials)) {
      var entry = mesh.faceMaterials[faceIndex];
      if (entry !== null && entry !== undefined) {
        return normalizeMaterial(entry);
      }
    }
    return normalizeMaterial(mesh ? mesh.material : null);
  }

  function setFaceMaterial(mesh, faceIndex, material) {
    if (!mesh || faceIndex < 0 || faceIndex >= mesh.faces.length) return mesh;
    if (!Array.isArray(mesh.faceMaterials)) {
      mesh.faceMaterials = new Array(mesh.faces.length).fill(null);
    }
    while (mesh.faceMaterials.length < mesh.faces.length) {
      mesh.faceMaterials.push(null);
    }
    mesh.faceMaterials[faceIndex] =
      material === null ? null : normalizeMaterial(material);
    return mesh;
  }

  function paintFaces(mesh, faceIndices, material) {
    for (var i = 0; i < faceIndices.length; i++) {
      setFaceMaterial(mesh, faceIndices[i], material);
    }
    return mesh;
  }

  /* 依高度 / 法線方向批次上色，方便快速做出地形感配色。 */
  function paintByHeight(mesh, lowMaterial, highMaterial, options) {
    var opts = options || {};
    var stats = meshStats(mesh);
    var lo = opts.minY === undefined ? stats.bbox.min[1] : opts.minY;
    var hi = opts.maxY === undefined ? stats.bbox.max[1] : opts.maxY;
    var verts = worldVertices(mesh);
    for (var f = 0; f < mesh.faces.length; f++) {
      var c = faceCentroid(mesh, f, verts);
      var t = smoothstep(lo, hi, c[1]);
      var rgb = mixColor(
        normalizeMaterial(lowMaterial).color,
        normalizeMaterial(highMaterial).color, t);
      setFaceMaterial(mesh, f, {
        name: '高度漸層',
        color: rgbToHex(rgb),
        roughness: lerp(
          normalizeMaterial(lowMaterial).roughness,
          normalizeMaterial(highMaterial).roughness, t),
        metalness: lerp(
          normalizeMaterial(lowMaterial).metalness,
          normalizeMaterial(highMaterial).metalness, t),
        emissive: '#000000'
      });
    }
    return mesh;
  }

  /* ---------------- Transform ---------------- */

  function defaultTransform() {
    return {
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1]
    };
  }

  function normalizeTransform(input) {
    var src = input || {};
    var scale = src.scale;
    var scaleVec;
    if (Array.isArray(scale)) scaleVec = vec3(scale);
    else if (isNum(scale)) scaleVec = [scale, scale, scale];
    else scaleVec = [1, 1, 1];
    return {
      position: vec3(src.position || [0, 0, 0]),
      rotation: vec3(src.rotation || [0, 0, 0]),
      scale: scaleVec
    };
  }

  function cloneTransform(transform) {
    return normalizeTransform(deepClone(transform || {}));
  }

  function transformToMatrix(transform) {
    var t = normalizeTransform(transform);
    var m = matTranslation(t.position);
    m = matMultiply(m, matRotationZ(t.rotation[2]));
    m = matMultiply(m, matRotationY(t.rotation[1]));
    m = matMultiply(m, matRotationX(t.rotation[0]));
    m = matMultiply(m, matScale(t.scale));
    return m;
  }

  function isIdentityTransform(transform) {
    var t = normalizeTransform(transform);
    return vLen(t.position) < EPS &&
      Math.abs(wrapDegrees(t.rotation[0])) < 1e-9 &&
      Math.abs(wrapDegrees(t.rotation[1])) < 1e-9 &&
      Math.abs(wrapDegrees(t.rotation[2])) < 1e-9 &&
      Math.abs(t.scale[0] - 1) < EPS &&
      Math.abs(t.scale[1] - 1) < EPS &&
      Math.abs(t.scale[2] - 1) < EPS;
  }

  function interpolateTransform(a, b, t) {
    var ta = normalizeTransform(a);
    var tb = normalizeTransform(b);
    return {
      position: vLerp(ta.position, tb.position, t),
      rotation: [
        lerpAngleDeg(ta.rotation[0], tb.rotation[0], t),
        lerpAngleDeg(ta.rotation[1], tb.rotation[1], t),
        lerpAngleDeg(ta.rotation[2], tb.rotation[2], t)
      ],
      scale: vLerp(ta.scale, tb.scale, t)
    };
  }

  /* ---------------- 網格核心 ---------------- */

  function createMesh(options) {
    var opts = options || {};
    var mesh = {
      id: opts.id || nextId('mesh'),
      name: opts.name || '未命名物件',
      vertices: (opts.vertices || []).map(function (v) { return vec3(v); }),
      faces: (opts.faces || []).map(function (f) { return f.slice(); }),
      material: normalizeMaterial(opts.material),
      transform: normalizeTransform(opts.transform),
      visible: opts.visible !== false
    };
    if (opts.faceMaterials) {
      mesh.faceMaterials = opts.faceMaterials.map(function (m) {
        return m === null || m === undefined ? null : normalizeMaterial(m);
      });
    }
    if (opts.uvs) {
      mesh.uvs = opts.uvs.map(function (uv) {
        return [num(uv && uv[0], 0), num(uv && uv[1], 0)];
      });
    }
    if (opts.userData) mesh.userData = deepClone(opts.userData);
    return mesh;
  }

  function cloneMesh(mesh) {
    if (!mesh) return null;
    var copy = createMesh({
      id: mesh.id,
      name: mesh.name,
      vertices: mesh.vertices,
      faces: mesh.faces,
      material: mesh.material,
      transform: mesh.transform,
      visible: mesh.visible,
      faceMaterials: mesh.faceMaterials,
      uvs: mesh.uvs,
      userData: mesh.userData
    });
    return copy;
  }

  /* 檢查網格結構問題，回傳 {ok, issues:[zh-TW 訊息]}，不修改網格。 */
  function validateMesh(mesh) {
    var issues = [];
    if (!mesh || typeof mesh !== 'object') {
      return { ok: false, issues: ['網格不是物件'] };
    }
    if (!Array.isArray(mesh.vertices)) issues.push('vertices 不是陣列');
    if (!Array.isArray(mesh.faces)) issues.push('faces 不是陣列');
    if (issues.length) return { ok: false, issues: issues };
    var i, j;
    for (i = 0; i < mesh.vertices.length; i++) {
      var v = mesh.vertices[i];
      if (!Array.isArray(v) || v.length < 3 ||
          !isNum(v[0]) || !isNum(v[1]) || !isNum(v[2])) {
        issues.push('頂點 ' + i + ' 不是有效的 [x,y,z]');
      }
    }
    for (i = 0; i < mesh.faces.length; i++) {
      var face = mesh.faces[i];
      if (!Array.isArray(face) || face.length < 3) {
        issues.push('面 ' + i + ' 頂點數少於 3');
        continue;
      }
      var seen = {};
      for (j = 0; j < face.length; j++) {
        var idx = face[j];
        if (!Number.isInteger(idx) || idx < 0 || idx >= mesh.vertices.length) {
          issues.push('面 ' + i + ' 引用了不存在的頂點 ' + idx);
        }
        if (seen[idx]) issues.push('面 ' + i + ' 重複引用頂點 ' + idx);
        seen[idx] = true;
      }
    }
    if (mesh.uvs && mesh.uvs.length !== mesh.vertices.length) {
      issues.push('uvs 長度與 vertices 不一致');
    }
    if (mesh.faceMaterials &&
        mesh.faceMaterials.length !== mesh.faces.length) {
      issues.push('faceMaterials 長度與 faces 不一致');
    }
    return { ok: issues.length === 0, issues: issues };
  }

  function worldMatrix(mesh) {
    return transformToMatrix(mesh ? mesh.transform : null);
  }

  /* 世界座標頂點（套用 mesh.transform）。 */
  function worldVertices(mesh) {
    var m = worldMatrix(mesh);
    if (isIdentityTransform(mesh.transform)) {
      return mesh.vertices.map(vClone);
    }
    return mesh.vertices.map(function (v) { return transformPoint(m, v); });
  }

  function addVertex(mesh, v) {
    mesh.vertices.push(vec3(v));
    if (mesh.uvs) mesh.uvs.push([0, 0]);
    return mesh.vertices.length - 1;
  }

  function addFace(mesh, indices, material) {
    mesh.faces.push(indices.slice());
    if (mesh.faceMaterials || material !== undefined) {
      if (!mesh.faceMaterials) {
        mesh.faceMaterials = new Array(mesh.faces.length - 1).fill(null);
      }
      mesh.faceMaterials.push(
        material === undefined || material === null
          ? null : normalizeMaterial(material));
    }
    return mesh.faces.length - 1;
  }

  function renameMesh(mesh, name) {
    mesh.name = String(name || mesh.name);
    return mesh;
  }

  function setMeshMaterial(mesh, material) {
    mesh.material = normalizeMaterial(material);
    return mesh;
  }

  function setTransform(mesh, transform) {
    mesh.transform = normalizeTransform(transform);
    return mesh;
  }

  function setPosition(mesh, position) {
    mesh.transform = normalizeTransform(mesh.transform);
    mesh.transform.position = vec3(position);
    return mesh;
  }

  function setRotation(mesh, rotationDeg) {
    mesh.transform = normalizeTransform(mesh.transform);
    mesh.transform.rotation = vec3(rotationDeg);
    return mesh;
  }

  function setScale(mesh, scale) {
    mesh.transform = normalizeTransform(mesh.transform);
    mesh.transform.scale = Array.isArray(scale)
      ? vec3(scale) : [num(scale, 1), num(scale, 1), num(scale, 1)];
    return mesh;
  }

  /* ---------------- 基本形體 ----------------
     所有形體以原點為中心（平面 / 金字塔等另有註明），
     面序為逆時針朝外，封閉形體有號體積為正。 */

  function finishPrimitive(name, vertices, faces, options) {
    var opts = options || {};
    var mesh = createMesh({
      name: opts.name || name,
      vertices: vertices,
      faces: faces,
      material: opts.material,
      transform: opts.transform
    });
    if (opts.uvs) mesh.uvs = opts.uvs;
    else mesh.uvs = sphericalUV(mesh);
    return mesh;
  }

  function positive(value, fallback) {
    var v = num(value, fallback);
    return v > 0 ? v : fallback;
  }

  function segCount(value, fallback, min) {
    var v = Math.round(num(value, fallback));
    return Math.max(min || 3, v);
  }

  /* 立方體：8 頂點、6 個四邊形面。 */
  function box(width, height, depth, options) {
    var w = positive(width, 1) / 2;
    var h = positive(height, 1) / 2;
    var d = positive(depth, 1) / 2;
    var vertices = [
      [-w, -h, -d], [w, -h, -d], [w, h, -d], [-w, h, -d],
      [-w, -h, d], [w, -h, d], [w, h, d], [-w, h, d]
    ];
    var faces = [
      [0, 1, 5, 4],   /* 底 -Y */
      [3, 7, 6, 2],   /* 頂 +Y */
      [4, 5, 6, 7],   /* 前 +Z */
      [1, 0, 3, 2],   /* 後 -Z */
      [5, 1, 2, 6],   /* 右 +X */
      [0, 4, 7, 3]    /* 左 -X */
    ];
    var mesh = finishPrimitive('立方體', vertices, faces, options);
    mesh.uvs = boxUV(mesh);
    return mesh;
  }

  /* 圓角立方體（示意）：立方體細分後朝球面方向混合，
     radiusRatio 0..1 控制圓角程度，segments 控制細分次數。 */
  function roundedBox(width, height, depth, radiusRatio, segments, options) {
    var mesh = box(width, height, depth, options);
    var times = clamp(Math.round(num(segments, 2)), 1, 4);
    for (var i = 0; i < times; i++) mesh = subdivide(mesh);
    var ratio = clamp01(num(radiusRatio, 0.35));
    var half = [
      positive(width, 1) / 2,
      positive(height, 1) / 2,
      positive(depth, 1) / 2
    ];
    var minHalf = Math.min(half[0], half[1], half[2]);
    mesh.vertices = mesh.vertices.map(function (v) {
      var inner = [
        clamp(v[0], -(half[0] - minHalf * ratio), half[0] - minHalf * ratio),
        clamp(v[1], -(half[1] - minHalf * ratio), half[1] - minHalf * ratio),
        clamp(v[2], -(half[2] - minHalf * ratio), half[2] - minHalf * ratio)
      ];
      var dir = vSub(v, inner);
      var len = vLen(dir);
      if (len < EPS) return v;
      return vAdd(inner, vScale(dir, (minHalf * ratio) / len));
    });
    mesh.name = (options && options.name) || '圓角立方體（示意）';
    mesh.uvs = boxUV(mesh);
    return mesh;
  }

  /* 平面：XZ 地面，法線 +Y，可分段供雕刻 / 地形變形。 */
  function plane(width, depth, segX, segZ, options) {
    var w = positive(width, 1);
    var d = positive(depth, 1);
    var sx = segCount(segX, 1, 1);
    var sz = segCount(segZ, 1, 1);
    var vertices = [];
    var uvs = [];
    var ix, iz;
    for (iz = 0; iz <= sz; iz++) {
      for (ix = 0; ix <= sx; ix++) {
        vertices.push([
          -w / 2 + (ix / sx) * w,
          0,
          -d / 2 + (iz / sz) * d
        ]);
        uvs.push([ix / sx, iz / sz]);
      }
    }
    var faces = [];
    for (iz = 0; iz < sz; iz++) {
      for (ix = 0; ix < sx; ix++) {
        var a = iz * (sx + 1) + ix;
        var b = a + 1;
        var c = a + sx + 1;
        var e = c + 1;
        faces.push([a, c, e, b]);
      }
    }
    return finishPrimitive('平面', vertices, faces,
      Object.assign({}, options, { uvs: uvs }));
  }

  /* 直立平面（XY，法線 +Z），適合招牌 / 海報 / 牆面。 */
  function wallPlane(width, height, segX, segY, options) {
    var mesh = plane(width, height, segX, segY, options);
    mesh.vertices = mesh.vertices.map(function (v) {
      return [v[0], v[2], 0];
    });
    /* 座標映射後法線轉為 -Z，翻面修正為 +Z。 */
    mesh.faces = mesh.faces.map(function (f) { return f.slice().reverse(); });
    mesh.name = (options && options.name) || '直立平面';
    return mesh;
  }

  /* 球體：經緯分段，兩極為單一頂點避免退化三角形。 */
  function sphere(radius, widthSeg, heightSeg, options) {
    var r = positive(radius, 0.5);
    var ws = segCount(widthSeg, 24, 3);
    var hs = segCount(heightSeg, 16, 2);
    var vertices = [[0, r, 0]];
    var uvs = [[0.5, 1]];
    var ringStart = [];
    var i, j;
    for (i = 1; i < hs; i++) {
      var phi = (i / hs) * PI;
      ringStart.push(vertices.length);
      for (j = 0; j < ws; j++) {
        var theta = (j / ws) * TAU;
        vertices.push([
          r * Math.sin(phi) * Math.cos(theta),
          r * Math.cos(phi),
          r * Math.sin(phi) * Math.sin(theta)
        ]);
        uvs.push([j / ws, 1 - i / hs]);
      }
    }
    var bottomPole = vertices.length;
    vertices.push([0, -r, 0]);
    uvs.push([0.5, 0]);
    var faces = [];
    var firstRing = ringStart[0];
    for (j = 0; j < ws; j++) {
      var next = (j + 1) % ws;
      faces.push([0, firstRing + next, firstRing + j]);
    }
    for (i = 0; i < ringStart.length - 1; i++) {
      var upper = ringStart[i];
      var lower = ringStart[i + 1];
      for (j = 0; j < ws; j++) {
        var n = (j + 1) % ws;
        faces.push([upper + j, upper + n, lower + n, lower + j]);
      }
    }
    var lastRing = ringStart[ringStart.length - 1];
    for (j = 0; j < ws; j++) {
      var nb = (j + 1) % ws;
      faces.push([lastRing + j, lastRing + nb, bottomPole]);
    }
    return finishPrimitive('球體', vertices, faces,
      Object.assign({}, options, { uvs: uvs }));
  }

  /* 橢球：球體非等比縮放後烘焙。 */
  function ellipsoid(rx, ry, rz, widthSeg, heightSeg, options) {
    var mesh = sphere(1, widthSeg, heightSeg, options);
    mesh.vertices = mesh.vertices.map(function (v) {
      return [v[0] * positive(rx, 0.5), v[1] * positive(ry, 0.5),
        v[2] * positive(rz, 0.5)];
    });
    mesh.name = (options && options.name) || '橢球';
    return mesh;
  }

  /* 半球（開口朝下，含底面圓盤）。 */
  function hemisphere(radius, widthSeg, heightSeg, options) {
    var r = positive(radius, 0.5);
    var profile = [[0, -0.0]];
    var hs = segCount(heightSeg, 10, 2);
    for (var i = 0; i <= hs; i++) {
      var phi = (i / hs) * (PI / 2);
      profile.push([r * Math.cos(phi), r * Math.sin(phi)]);
    }
    var mesh = lathe(profile, segCount(widthSeg, 24, 3), options);
    mesh.name = (options && options.name) || '半球';
    return mesh;
  }

  /* 圓柱 / 圓台：側面四邊形 + 上下多邊形蓋面。
     openEnded 為真時不加蓋（水管 / 杯身）。 */
  function cylinder(radiusTop, radiusBottom, height, segments, options) {
    var rt = Math.max(0, num(radiusTop, 0.5));
    var rb = Math.max(0, num(radiusBottom, 0.5));
    var h = positive(height, 1);
    var seg = segCount(segments, 24, 3);
    var opts = options || {};
    var vertices = [];
    var uvs = [];
    var j;
    for (j = 0; j < seg; j++) {
      var thetaB = (j / seg) * TAU;
      vertices.push([rb * Math.cos(thetaB), -h / 2, rb * Math.sin(thetaB)]);
      uvs.push([j / seg, 0]);
    }
    for (j = 0; j < seg; j++) {
      var thetaT = (j / seg) * TAU;
      vertices.push([rt * Math.cos(thetaT), h / 2, rt * Math.sin(thetaT)]);
      uvs.push([j / seg, 1]);
    }
    var faces = [];
    for (j = 0; j < seg; j++) {
      var n = (j + 1) % seg;
      faces.push([j, seg + j, seg + n, n]);
    }
    if (!opts.openEnded) {
      var bottom = [];
      var top = [];
      for (j = 0; j < seg; j++) bottom.push(j);
      for (j = seg - 1; j >= 0; j--) top.push(seg + j);
      if (rb > EPS) faces.push(bottom);
      if (rt > EPS) faces.push(top);
    }
    var name = Math.abs(rt - rb) < EPS ? '圓柱' : '圓台';
    return finishPrimitive(name, vertices, faces,
      Object.assign({}, opts, { uvs: uvs }));
  }

  /* 圓錐：底面多邊形 + 側面三角形。 */
  function cone(radius, height, segments, options) {
    var r = positive(radius, 0.5);
    var h = positive(height, 1);
    var seg = segCount(segments, 24, 3);
    var vertices = [];
    var uvs = [];
    var j;
    for (j = 0; j < seg; j++) {
      var theta = (j / seg) * TAU;
      vertices.push([r * Math.cos(theta), -h / 2, r * Math.sin(theta)]);
      uvs.push([j / seg, 0]);
    }
    var apex = vertices.length;
    vertices.push([0, h / 2, 0]);
    uvs.push([0.5, 1]);
    var faces = [];
    for (j = 0; j < seg; j++) {
      var n = (j + 1) % seg;
      faces.push([j, apex, n]);
    }
    var base = [];
    for (j = 0; j < seg; j++) base.push(j);
    faces.push(base);
    return finishPrimitive('圓錐', vertices, faces,
      Object.assign({}, options, { uvs: uvs }));
  }

  /* 甜甜圈（環面）：軸為 Y，平放在地面上。 */
  function torus(majorRadius, minorRadius, radialSeg, tubularSeg, options) {
    var bigR = positive(majorRadius, 0.7);
    var smallR = positive(minorRadius, 0.25);
    var rs = segCount(radialSeg, 32, 3);
    var ts = segCount(tubularSeg, 16, 3);
    var vertices = [];
    var uvs = [];
    var i, j;
    for (i = 0; i < rs; i++) {
      var u = (i / rs) * TAU;
      for (j = 0; j < ts; j++) {
        var v = (j / ts) * TAU;
        var ring = bigR + smallR * Math.cos(v);
        vertices.push([
          ring * Math.cos(u),
          smallR * Math.sin(v),
          ring * Math.sin(u)
        ]);
        uvs.push([i / rs, j / ts]);
      }
    }
    var faces = [];
    for (i = 0; i < rs; i++) {
      var ni = (i + 1) % rs;
      for (j = 0; j < ts; j++) {
        var nj = (j + 1) % ts;
        var a = i * ts + j;
        var b = ni * ts + j;
        var c = ni * ts + nj;
        var d = i * ts + nj;
        faces.push([a, d, c, b]);
      }
    }
    return finishPrimitive('環面', vertices, faces,
      Object.assign({}, options, { uvs: uvs }));
  }

  /* 方金字塔：底面在 -h/2，尖頂在 +h/2。 */
  function pyramid(baseWidth, height, options) {
    var w = positive(baseWidth, 1) / 2;
    var h = positive(height, 1);
    var vertices = [
      [-w, -h / 2, -w], [w, -h / 2, -w],
      [w, -h / 2, w], [-w, -h / 2, w],
      [0, h / 2, 0]
    ];
    var faces = [
      [0, 1, 2, 3],
      [1, 0, 4],
      [2, 1, 4],
      [3, 2, 4],
      [0, 3, 4]
    ];
    return finishPrimitive('金字塔', vertices, faces, options);
  }

  /* 正多邊形錐體（sides 邊底面）。 */
  function polygonalPyramid(sides, radius, height, options) {
    var seg = segCount(sides, 5, 3);
    var mesh = cone(radius, height, seg, options);
    mesh.name = (options && options.name) || (seg + ' 角錐');
    return mesh;
  }

  /* 三角柱：三角形截面在 XY，沿 Z 擠出 depth。 */
  function prism(width, height, depth, options) {
    var w = positive(width, 1) / 2;
    var h = positive(height, 1) / 2;
    var d = positive(depth, 1) / 2;
    var vertices = [
      [-w, -h, d], [w, -h, d], [0, h, d],
      [-w, -h, -d], [w, -h, -d], [0, h, -d]
    ];
    var faces = [
      [0, 1, 2],
      [5, 4, 3],
      [3, 4, 1, 0],
      [4, 5, 2, 1],
      [5, 3, 0, 2]
    ];
    return finishPrimitive('三角柱', vertices, faces, options);
  }

  /* 楔形：直角三角形截面擠出，斜面朝 +X / +Y。 */
  function wedge(width, height, depth, options) {
    var w = positive(width, 1) / 2;
    var h = positive(height, 1) / 2;
    var d = positive(depth, 1) / 2;
    var vertices = [
      [-w, -h, d], [w, -h, d], [-w, h, d],
      [-w, -h, -d], [w, -h, -d], [-w, h, -d]
    ];
    var faces = [
      [0, 1, 2],
      [5, 4, 3],
      [3, 4, 1, 0],
      [4, 5, 2, 1],
      [5, 3, 0, 2]
    ];
    return finishPrimitive('楔形', vertices, faces, options);
  }

  /* 膠囊（簡化版）：圓柱身 + 上下半球，以 lathe 輪廓生成。
     height 為圓柱段高度，總高 = height + 2*radius。 */
  function capsuleLite(radius, height, segments, options) {
    var r = positive(radius, 0.4);
    var h = Math.max(0, num(height, 0.8));
    var seg = segCount(segments, 20, 3);
    var capSeg = Math.max(3, Math.round(seg / 3));
    var profile = [];
    var i;
    for (i = 0; i <= capSeg; i++) {
      var phiB = -PI / 2 + (i / capSeg) * (PI / 2);
      profile.push([
        Math.max(0, r * Math.cos(phiB)),
        -h / 2 + r * Math.sin(phiB)
      ]);
    }
    for (i = 1; i <= capSeg; i++) {
      var phiT = (i / capSeg) * (PI / 2);
      profile.push([
        Math.max(0, r * Math.cos(phiT)),
        h / 2 + r * Math.sin(phiT)
      ]);
    }
    var mesh = lathe(profile, seg, options);
    mesh.name = (options && options.name) || '膠囊（簡化）';
    return mesh;
  }

  /* 二十面體球：正二十面體逐次細分後投影到球面，
     分布比經緯球均勻，適合雕刻 / 變形起點。 */
  function icosphere(radius, subdivisions, options) {
    var r = positive(radius, 0.5);
    var t = (1 + Math.sqrt(5)) / 2;
    var vertices = [
      [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
      [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
      [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]
    ].map(function (v) { return vScale(vNormalize(v), r); });
    var faces = [
      [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
      [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
      [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
      [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]
    ];
    var mesh = finishPrimitive('二十面體球', vertices, faces, options);
    var times = clamp(Math.round(num(subdivisions, 1)), 0, 5);
    for (var i = 0; i < times; i++) {
      mesh = subdivide(mesh);
      mesh.vertices = mesh.vertices.map(function (v) {
        return vScale(vNormalize(v), r);
      });
    }
    mesh.name = (options && options.name) || '二十面體球';
    mesh.uvs = sphericalUV(mesh);
    return mesh;
  }

  function tetrahedron(radius, options) {
    var r = positive(radius, 0.6);
    var s = r / Math.sqrt(3);
    var vertices = [
      [s, s, s], [s, -s, -s], [-s, s, -s], [-s, -s, s]
    ];
    var faces = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]];
    var mesh = finishPrimitive('四面體', vertices, faces, options);
    if (meshStats(mesh).volume < 0) mesh = flipNormals(mesh);
    return mesh;
  }

  function octahedron(radius, options) {
    var r = positive(radius, 0.6);
    var vertices = [
      [r, 0, 0], [-r, 0, 0], [0, r, 0],
      [0, -r, 0], [0, 0, r], [0, 0, -r]
    ];
    var faces = [
      [2, 4, 0], [2, 0, 5], [2, 5, 1], [2, 1, 4],
      [3, 0, 4], [3, 5, 0], [3, 1, 5], [3, 4, 1]
    ];
    var mesh = finishPrimitive('八面體', vertices, faces, options);
    if (meshStats(mesh).volume < 0) mesh = flipNormals(mesh);
    return mesh;
  }

  /* 圓盤：XZ 平面扇形，法線 +Y（地面貼紙 / 陰影盤）。 */
  function disc(radius, segments, options) {
    var r = positive(radius, 0.5);
    var seg = segCount(segments, 32, 3);
    var vertices = [[0, 0, 0]];
    var uvs = [[0.5, 0.5]];
    var j;
    for (j = 0; j < seg; j++) {
      var theta = (j / seg) * TAU;
      vertices.push([r * Math.cos(theta), 0, r * Math.sin(theta)]);
      uvs.push([0.5 + 0.5 * Math.cos(theta), 0.5 + 0.5 * Math.sin(theta)]);
    }
    var faces = [];
    for (j = 0; j < seg; j++) {
      var n = (j + 1) % seg;
      faces.push([0, 1 + n, 1 + j]);
    }
    return finishPrimitive('圓盤', vertices, faces,
      Object.assign({}, options, { uvs: uvs }));
  }

  /* 圓環平面（甜甜圈的扁平版）：XZ 平面，法線 +Y。 */
  function ring(innerRadius, outerRadius, segments, options) {
    var ri = Math.max(0, num(innerRadius, 0.3));
    var ro = Math.max(ri + 0.001, num(outerRadius, 0.6));
    var seg = segCount(segments, 32, 3);
    var vertices = [];
    var uvs = [];
    var j;
    for (j = 0; j < seg; j++) {
      var theta = (j / seg) * TAU;
      vertices.push([ri * Math.cos(theta), 0, ri * Math.sin(theta)]);
      uvs.push([0, j / seg]);
    }
    for (j = 0; j < seg; j++) {
      var theta2 = (j / seg) * TAU;
      vertices.push([ro * Math.cos(theta2), 0, ro * Math.sin(theta2)]);
      uvs.push([1, j / seg]);
    }
    var faces = [];
    for (j = 0; j < seg; j++) {
      var n = (j + 1) % seg;
      faces.push([j, seg + j, seg + n, n]);
    }
    /* 上式面序法線朝下，翻正為 +Y。 */
    faces = faces.map(function (f) { return f.slice().reverse(); });
    return finishPrimitive('圓環', vertices, faces,
      Object.assign({}, options, { uvs: uvs }));
  }

  /* 車削體：profile 為 [[半徑, y], ...] 由下往上繞 Y 軸旋轉。
     半徑 0 的點收斂為單一極點；杯子、花瓶、棋子都靠它。 */
  function lathe(profile, segments, options) {
    var seg = segCount(segments, 28, 3);
    var points = (profile || []).map(function (p) {
      return [Math.max(0, num(p && p[0], 0)), num(p && p[1], 0)];
    });
    if (points.length < 2) points = [[0, -0.5], [0.5, -0.5], [0.5, 0.5], [0, 0.5]];
    var vertices = [];
    var uvs = [];
    var ringInfo = [];
    var i, j;
    for (i = 0; i < points.length; i++) {
      var radius = points[i][0];
      var y = points[i][1];
      if (radius < EPS) {
        ringInfo.push({ start: vertices.length, pole: true });
        vertices.push([0, y, 0]);
        uvs.push([0.5, i / (points.length - 1)]);
      } else {
        ringInfo.push({ start: vertices.length, pole: false });
        for (j = 0; j < seg; j++) {
          var theta = (j / seg) * TAU;
          vertices.push([radius * Math.cos(theta), y, radius * Math.sin(theta)]);
          uvs.push([j / seg, i / (points.length - 1)]);
        }
      }
    }
    var faces = [];
    for (i = 0; i < ringInfo.length - 1; i++) {
      var lower = ringInfo[i];
      var upper = ringInfo[i + 1];
      for (j = 0; j < seg; j++) {
        var n = (j + 1) % seg;
        if (lower.pole && upper.pole) continue;
        if (lower.pole) {
          faces.push([lower.start, upper.start + j, upper.start + n]);
        } else if (upper.pole) {
          faces.push([lower.start + j, upper.start, lower.start + n]);
        } else {
          faces.push([
            lower.start + j,
            upper.start + j,
            upper.start + n,
            lower.start + n
          ]);
        }
      }
    }
    return finishPrimitive('車削體', vertices, faces,
      Object.assign({}, options, { uvs: uvs }));
  }

  /* 沿路徑掃掠圓管：path 為 [[x,y,z], ...]，使用平行傳輸標架
     避免扭轉翻面；options: {radius, radialSeg, capped, radiusFn(t)}。 */
  function tube(path, radius, radialSeg, options) {
    var opts = options || {};
    var points = (path || []).map(vec3);
    if (points.length < 2) points = [[0, -0.6, 0], [0, 0.6, 0]];
    var seg = segCount(radialSeg, 12, 3);
    var baseRadius = positive(radius, 0.15);
    var tangents = [];
    var i, j;
    for (i = 0; i < points.length; i++) {
      var prev = points[Math.max(0, i - 1)];
      var next = points[Math.min(points.length - 1, i + 1)];
      tangents.push(vNormalize(vSub(next, prev), [0, 1, 0]));
    }
    var basis = orthonormalBasis(tangents[0]);
    var normal = basis.tangent;
    var vertices = [];
    var uvs = [];
    for (i = 0; i < points.length; i++) {
      var tangent = tangents[i];
      /* 平行傳輸：把上一段法線投影到與新切線垂直的平面。 */
      normal = vNormalize(vReject(normal, tangent), basis.tangent);
      var binormal = vNormalize(vCross(tangent, normal));
      var t01 = points.length === 1 ? 0 : i / (points.length - 1);
      var r = typeof opts.radiusFn === 'function'
        ? Math.max(0.001, num(opts.radiusFn(t01, i), baseRadius))
        : baseRadius;
      for (j = 0; j < seg; j++) {
        var theta = (j / seg) * TAU;
        var dir = vAdd(
          vScale(normal, Math.cos(theta)),
          vScale(binormal, Math.sin(theta)));
        vertices.push(vAdd(points[i], vScale(dir, r)));
        uvs.push([j / seg, t01]);
      }
    }
    var faces = [];
    for (i = 0; i < points.length - 1; i++) {
      for (j = 0; j < seg; j++) {
        var n = (j + 1) % seg;
        var a = i * seg + j;
        var b = i * seg + n;
        var c = (i + 1) * seg + n;
        var d = (i + 1) * seg + j;
        faces.push([a, b, c, d]);
      }
    }
    if (opts.capped !== false) {
      var startCenter = vertices.length;
      vertices.push(vClone(points[0]));
      uvs.push([0.5, 0]);
      var endCenter = vertices.length;
      vertices.push(vClone(points[points.length - 1]));
      uvs.push([0.5, 1]);
      var lastRing = (points.length - 1) * seg;
      for (j = 0; j < seg; j++) {
        var nj = (j + 1) % seg;
        faces.push([startCenter, nj, j]);
        faces.push([endCenter, lastRing + j, lastRing + nj]);
      }
    }
    return finishPrimitive('圓管', vertices, faces,
      Object.assign({}, opts, { uvs: uvs }));
  }

  /* 螺旋管：彈簧 / 螺旋樓梯扶手的基本形。 */
  function helixTube(turns, coilRadius, height, tubeRadius, options) {
    var totalTurns = positive(turns, 3);
    var steps = Math.max(16, Math.round(totalTurns * 32));
    var path = [];
    for (var i = 0; i <= steps; i++) {
      var t = i / steps;
      var theta = t * totalTurns * TAU;
      path.push([
        positive(coilRadius, 0.5) * Math.cos(theta),
        -positive(height, 1.2) / 2 + t * positive(height, 1.2),
        positive(coilRadius, 0.5) * Math.sin(theta)
      ]);
    }
    var mesh = tube(path, tubeRadius || 0.06, 10, options);
    mesh.name = (options && options.name) || '螺旋管';
    return mesh;
  }

  /* 二維形狀擠出：points 為 XY 平面 [[x,y], ...]，
     沿 +Z 擠出 depth 並置中；順時針輸入會自動反轉。
     凹形狀的蓋面靠耳切三角化，側壁逐邊生成。 */
  function extrudeShape2D(points, depth, options) {
    var opts = options || {};
    var pts = (points || []).map(function (p) {
      return [num(p && p[0], 0), num(p && p[1], 0)];
    });
    if (pts.length < 3) {
      pts = [[-0.5, -0.5], [0.5, -0.5], [0, 0.5]];
    }
    if (signedArea2D(pts) < 0) pts = pts.slice().reverse();
    var d = positive(depth, 0.4) / 2;
    var vertices = [];
    var i;
    for (i = 0; i < pts.length; i++) vertices.push([pts[i][0], pts[i][1], -d]);
    for (i = 0; i < pts.length; i++) vertices.push([pts[i][0], pts[i][1], d]);
    var n = pts.length;
    var faces = [];
    var back = [];
    var front = [];
    for (i = n - 1; i >= 0; i--) back.push(i);
    for (i = 0; i < n; i++) front.push(n + i);
    faces.push(back);
    faces.push(front);
    for (i = 0; i < n; i++) {
      var next = (i + 1) % n;
      faces.push([i, next, n + next, n + i]);
    }
    var mesh = finishPrimitive('擠出形狀', vertices, faces, opts);
    mesh.uvs = planarUV(mesh, 'xy');
    return mesh;
  }

  function signedArea2D(points) {
    var sum = 0;
    for (var i = 0; i < points.length; i++) {
      var a = points[i];
      var b = points[(i + 1) % points.length];
      sum += a[0] * b[1] - b[0] * a[1];
    }
    return sum / 2;
  }

  /* 星形擠出（徽章 / 裝飾）。 */
  function star(points, outerRadius, innerRadius, depth, options) {
    var count = segCount(points, 5, 3);
    var ro = positive(outerRadius, 0.6);
    var ri = Math.max(0.01, num(innerRadius, ro * 0.45));
    var shape = [];
    for (var i = 0; i < count * 2; i++) {
      var theta = (i / (count * 2)) * TAU + PI / 2;
      var r = i % 2 === 0 ? ro : ri;
      shape.push([r * Math.cos(theta), r * Math.sin(theta)]);
    }
    var mesh = extrudeShape2D(shape, depth || 0.25, options);
    mesh.name = (options && options.name) || '星形';
    return mesh;
  }

  /* 齒輪擠出：齒形以梯形近似（示意，非漸開線齒形）。 */
  function gear(teeth, radius, depth, options) {
    var count = segCount(teeth, 12, 4);
    var r = positive(radius, 0.6);
    var toothDepth = r * 0.18;
    var shape = [];
    for (var i = 0; i < count; i++) {
      var base = (i / count) * TAU;
      var step = TAU / count;
      var fractions = [0, 0.28, 0.42, 0.72, 0.86];
      var radii = [r - toothDepth, r - toothDepth, r, r, r - toothDepth];
      for (var k = 0; k < fractions.length; k++) {
        var theta = base + step * fractions[k];
        shape.push([
          radii[k] * Math.cos(theta),
          radii[k] * Math.sin(theta)
        ]);
      }
    }
    var mesh = extrudeShape2D(shape, depth || 0.3, options);
    mesh.name = (options && options.name) || '齒輪（示意齒形）';
    return mesh;
  }

  /* 階梯：由多個立方體合併，bottom 對齊 y=0 往上疊。 */
  function stairs(stepCount, width, stepHeight, stepDepth, options) {
    var count = segCount(stepCount, 5, 1);
    var parts = [];
    for (var i = 0; i < count; i++) {
      var h = positive(stepHeight, 0.18) * (i + 1);
      var part = box(width || 1.2, h, stepDepth || 0.32, options);
      part.transform.position = [
        0,
        h / 2,
        (count / 2 - i - 0.5) * positive(stepDepth, 0.32)
      ];
      parts.push(part);
    }
    var mesh = mergeMeshes(parts);
    mesh.name = (options && options.name) || '階梯';
    return mesh;
  }

  /* 拱門：左右柱 + 半圓拱頂（以 lathe 半環近似，示意）。 */
  function arch(width, height, depth, options) {
    var w = positive(width, 1.6);
    var h = positive(height, 2.2);
    var d = positive(depth, 0.4);
    var pillarW = w * 0.18;
    var left = box(pillarW, h, d, options);
    left.transform.position = [-(w / 2 - pillarW / 2), 0, 0];
    var right = box(pillarW, h, d, options);
    right.transform.position = [w / 2 - pillarW / 2, 0, 0];
    var lintel = box(w, pillarW, d, options);
    lintel.transform.position = [0, h / 2 - pillarW / 2, 0];
    var mesh = mergeMeshes([left, right, lintel]);
    mesh.name = (options && options.name) || '門框';
    return mesh;
  }

  /* 心形擠出：參數曲線取樣成 2D 輪廓再擠出。 */
  function heart(size, depth, options) {
    var s = positive(size, 0.05);
    var shape = [];
    var steps = 48;
    for (var i = 0; i < steps; i++) {
      var t = (i / steps) * TAU;
      var x = 16 * Math.pow(Math.sin(t), 3);
      var y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) -
        2 * Math.cos(3 * t) - Math.cos(4 * t);
      shape.push([x * s, y * s]);
    }
    var mesh = extrudeShape2D(shape, depth || 0.3, options);
    mesh.name = (options && options.name) || '愛心';
    return mesh;
  }

  /* ---------------- 形體目錄（供 UI 產生參數面板） ---------------- */

  function param(key, label, min, max, step, def) {
    return { key: key, label: label, min: min, max: max, step: step, default: def };
  }

  var PRIMITIVES = [
    { id: 'box', name: '立方體', category: '基本', params: [
      param('width', '寬', 0.05, 10, 0.05, 1),
      param('height', '高', 0.05, 10, 0.05, 1),
      param('depth', '深', 0.05, 10, 0.05, 1)] },
    { id: 'roundedBox', name: '圓角立方體（示意）', category: '基本', params: [
      param('width', '寬', 0.05, 10, 0.05, 1),
      param('height', '高', 0.05, 10, 0.05, 1),
      param('depth', '深', 0.05, 10, 0.05, 1),
      param('radiusRatio', '圓角比例', 0, 1, 0.05, 0.35)] },
    { id: 'plane', name: '平面', category: '基本', params: [
      param('width', '寬', 0.05, 50, 0.1, 4),
      param('depth', '深', 0.05, 50, 0.1, 4),
      param('segX', 'X 分段', 1, 64, 1, 8),
      param('segZ', 'Z 分段', 1, 64, 1, 8)] },
    { id: 'wallPlane', name: '直立平面', category: '基本', params: [
      param('width', '寬', 0.05, 20, 0.1, 2),
      param('height', '高', 0.05, 20, 0.1, 1.4)] },
    { id: 'sphere', name: '球體', category: '曲面', params: [
      param('radius', '半徑', 0.05, 5, 0.05, 0.5),
      param('widthSeg', '經度分段', 3, 96, 1, 24),
      param('heightSeg', '緯度分段', 2, 64, 1, 16)] },
    { id: 'ellipsoid', name: '橢球', category: '曲面', params: [
      param('rx', 'X 半徑', 0.05, 5, 0.05, 0.7),
      param('ry', 'Y 半徑', 0.05, 5, 0.05, 0.45),
      param('rz', 'Z 半徑', 0.05, 5, 0.05, 0.5)] },
    { id: 'hemisphere', name: '半球', category: '曲面', params: [
      param('radius', '半徑', 0.05, 5, 0.05, 0.6),
      param('widthSeg', '分段', 3, 72, 1, 28)] },
    { id: 'cylinder', name: '圓柱', category: '曲面', params: [
      param('radiusTop', '上半徑', 0, 5, 0.05, 0.5),
      param('radiusBottom', '下半徑', 0, 5, 0.05, 0.5),
      param('height', '高', 0.05, 10, 0.05, 1.2),
      param('segments', '分段', 3, 96, 1, 28)] },
    { id: 'cone', name: '圓錐', category: '曲面', params: [
      param('radius', '底半徑', 0.05, 5, 0.05, 0.55),
      param('height', '高', 0.05, 10, 0.05, 1.2),
      param('segments', '分段', 3, 96, 1, 28)] },
    { id: 'torus', name: '環面（甜甜圈）', category: '曲面', params: [
      param('majorRadius', '主半徑', 0.1, 5, 0.05, 0.7),
      param('minorRadius', '管半徑', 0.02, 2, 0.02, 0.25),
      param('radialSeg', '環向分段', 3, 96, 1, 36),
      param('tubularSeg', '管向分段', 3, 64, 1, 18)] },
    { id: 'pyramid', name: '金字塔', category: '多面體', params: [
      param('baseWidth', '底邊寬', 0.05, 10, 0.05, 1.2),
      param('height', '高', 0.05, 10, 0.05, 1)] },
    { id: 'prism', name: '三角柱', category: '多面體', params: [
      param('width', '寬', 0.05, 10, 0.05, 1),
      param('height', '高', 0.05, 10, 0.05, 1),
      param('depth', '深', 0.05, 10, 0.05, 1.4)] },
    { id: 'wedge', name: '楔形', category: '多面體', params: [
      param('width', '寬', 0.05, 10, 0.05, 1),
      param('height', '高', 0.05, 10, 0.05, 1),
      param('depth', '深', 0.05, 10, 0.05, 1.4)] },
    { id: 'capsule', name: '膠囊（簡化）', category: '曲面', params: [
      param('radius', '半徑', 0.05, 3, 0.05, 0.4),
      param('height', '柱段高', 0, 10, 0.05, 0.8),
      param('segments', '分段', 3, 72, 1, 24)] },
    { id: 'icosphere', name: '二十面體球', category: '多面體', params: [
      param('radius', '半徑', 0.05, 5, 0.05, 0.55),
      param('subdivisions', '細分次數', 0, 4, 1, 2)] },
    { id: 'tetrahedron', name: '四面體', category: '多面體', params: [
      param('radius', '半徑', 0.05, 5, 0.05, 0.7)] },
    { id: 'octahedron', name: '八面體', category: '多面體', params: [
      param('radius', '半徑', 0.05, 5, 0.05, 0.7)] },
    { id: 'disc', name: '圓盤', category: '平面', params: [
      param('radius', '半徑', 0.05, 10, 0.05, 0.8),
      param('segments', '分段', 3, 96, 1, 36)] },
    { id: 'ring', name: '圓環', category: '平面', params: [
      param('innerRadius', '內半徑', 0, 10, 0.05, 0.4),
      param('outerRadius', '外半徑', 0.05, 10, 0.05, 0.8),
      param('segments', '分段', 3, 96, 1, 36)] },
    { id: 'star', name: '星形', category: '擠出', params: [
      param('points', '角數', 3, 16, 1, 5),
      param('outerRadius', '外半徑', 0.05, 5, 0.05, 0.65),
      param('innerRadius', '內半徑', 0.02, 5, 0.02, 0.3),
      param('depth', '厚度', 0.02, 3, 0.02, 0.25)] },
    { id: 'gear', name: '齒輪（示意）', category: '擠出', params: [
      param('teeth', '齒數', 4, 40, 1, 12),
      param('radius', '半徑', 0.1, 5, 0.05, 0.65),
      param('depth', '厚度', 0.02, 3, 0.02, 0.3)] },
    { id: 'heart', name: '愛心', category: '擠出', params: [
      param('size', '大小係數', 0.01, 0.3, 0.005, 0.045),
      param('depth', '厚度', 0.02, 3, 0.02, 0.3)] },
    { id: 'stairs', name: '階梯', category: '建築', params: [
      param('stepCount', '階數', 1, 30, 1, 6),
      param('width', '寬', 0.2, 10, 0.1, 1.4),
      param('stepHeight', '階高', 0.02, 1, 0.02, 0.18),
      param('stepDepth', '階深', 0.05, 2, 0.02, 0.34)] },
    { id: 'arch', name: '門框', category: '建築', params: [
      param('width', '寬', 0.3, 10, 0.1, 1.8),
      param('height', '高', 0.3, 10, 0.1, 2.4),
      param('depth', '深', 0.05, 3, 0.05, 0.4)] },
    { id: 'helix', name: '螺旋管', category: '曲面', params: [
      param('turns', '圈數', 0.25, 20, 0.25, 3),
      param('coilRadius', '線圈半徑', 0.05, 3, 0.05, 0.5),
      param('height', '高', 0.1, 10, 0.1, 1.4),
      param('tubeRadius', '管半徑', 0.01, 0.5, 0.01, 0.06)] }
  ];

  function getPrimitiveDef(id) {
    for (var i = 0; i < PRIMITIVES.length; i++) {
      if (PRIMITIVES[i].id === id) return PRIMITIVES[i];
    }
    return null;
  }

  function primitiveDefaults(id) {
    var def = getPrimitiveDef(id);
    var out = {};
    if (!def) return out;
    def.params.forEach(function (p) { out[p.key] = p.default; });
    return out;
  }

  /* 依目錄 id + 參數物件建立形體，UI 表單直接對應。 */
  function createPrimitive(id, params, options) {
    var p = Object.assign(primitiveDefaults(id), params || {});
    var opts = options || {};
    switch (id) {
      case 'box': return box(p.width, p.height, p.depth, opts);
      case 'roundedBox':
        return roundedBox(p.width, p.height, p.depth, p.radiusRatio, 2, opts);
      case 'plane': return plane(p.width, p.depth, p.segX, p.segZ, opts);
      case 'wallPlane': return wallPlane(p.width, p.height, 1, 1, opts);
      case 'sphere': return sphere(p.radius, p.widthSeg, p.heightSeg, opts);
      case 'ellipsoid': return ellipsoid(p.rx, p.ry, p.rz, 28, 20, opts);
      case 'hemisphere': return hemisphere(p.radius, p.widthSeg, 12, opts);
      case 'cylinder':
        return cylinder(p.radiusTop, p.radiusBottom, p.height, p.segments, opts);
      case 'cone': return cone(p.radius, p.height, p.segments, opts);
      case 'torus':
        return torus(p.majorRadius, p.minorRadius, p.radialSeg, p.tubularSeg, opts);
      case 'pyramid': return pyramid(p.baseWidth, p.height, opts);
      case 'prism': return prism(p.width, p.height, p.depth, opts);
      case 'wedge': return wedge(p.width, p.height, p.depth, opts);
      case 'capsule': return capsuleLite(p.radius, p.height, p.segments, opts);
      case 'icosphere': return icosphere(p.radius, p.subdivisions, opts);
      case 'tetrahedron': return tetrahedron(p.radius, opts);
      case 'octahedron': return octahedron(p.radius, opts);
      case 'disc': return disc(p.radius, p.segments, opts);
      case 'ring': return ring(p.innerRadius, p.outerRadius, p.segments, opts);
      case 'star':
        return star(p.points, p.outerRadius, p.innerRadius, p.depth, opts);
      case 'gear': return gear(p.teeth, p.radius, p.depth, opts);
      case 'heart': return heart(p.size, p.depth, opts);
      case 'stairs':
        return stairs(p.stepCount, p.width, p.stepHeight, p.stepDepth, opts);
      case 'arch': return arch(p.width, p.height, p.depth, opts);
      case 'helix':
        return helixTube(p.turns, p.coilRadius, p.height, p.tubeRadius, opts);
      default:
        throw new Error('未知的形體 id：' + id);
    }
  }

  /* 車削輪廓預設（花瓶 / 杯子 / 棋子 / 燈罩），供 UI 一鍵套用。 */
  var LATHE_PRESETS = [
    { id: 'vase', name: '花瓶', profile: [
      [0, 0], [0.34, 0], [0.42, 0.12], [0.46, 0.45], [0.36, 0.85],
      [0.22, 1.05], [0.2, 1.25], [0.27, 1.38], [0.27, 1.45], [0, 1.45]] },
    { id: 'cup', name: '杯子（實心示意）', profile: [
      [0, 0], [0.3, 0], [0.34, 0.08], [0.4, 0.7], [0.43, 0.85], [0, 0.85]] },
    { id: 'pawn', name: '西洋棋兵', profile: [
      [0, 0], [0.34, 0], [0.34, 0.08], [0.24, 0.16], [0.18, 0.42],
      [0.26, 0.52], [0.26, 0.6], [0.16, 0.66], [0.2, 0.82],
      [0.14, 0.96], [0, 1.02]] },
    { id: 'lampshade', name: '燈罩', profile: [
      [0.52, 0], [0.5, 0.05], [0.3, 0.62], [0.28, 0.68]] },
    { id: 'bottle', name: '酒瓶', profile: [
      [0, 0], [0.32, 0], [0.34, 0.06], [0.34, 0.95], [0.3, 1.12],
      [0.12, 1.32], [0.11, 1.72], [0.14, 1.76], [0.14, 1.84], [0, 1.84]] },
    { id: 'bowl', name: '碗（實心示意）', profile: [
      [0, 0], [0.22, 0], [0.24, 0.06], [0.5, 0.28], [0.58, 0.46], [0, 0.46]] }
  ];

  function createLathePreset(id, segments, options) {
    for (var i = 0; i < LATHE_PRESETS.length; i++) {
      if (LATHE_PRESETS[i].id === id) {
        var mesh = lathe(LATHE_PRESETS[i].profile, segments || 36, options);
        mesh.name = (options && options.name) || LATHE_PRESETS[i].name;
        return mesh;
      }
    }
    throw new Error('未知的車削預設：' + id);
  }

  /* 擠出輪廓預設（箭頭 / 十字 / 閃電 / 房屋剪影）。 */
  var SHAPE_PRESETS = [
    { id: 'arrow', name: '箭頭', points: [
      [-0.7, -0.22], [0.15, -0.22], [0.15, -0.5], [0.75, 0],
      [0.15, 0.5], [0.15, 0.22], [-0.7, 0.22]] },
    { id: 'cross', name: '十字', points: [
      [-0.2, -0.7], [0.2, -0.7], [0.2, -0.2], [0.7, -0.2],
      [0.7, 0.2], [0.2, 0.2], [0.2, 0.7], [-0.2, 0.7],
      [-0.2, 0.2], [-0.7, 0.2], [-0.7, -0.2], [-0.2, -0.2]] },
    { id: 'bolt', name: '閃電', points: [
      [0.18, 0.8], [-0.34, 0.05], [-0.02, 0.05], [-0.2, -0.8],
      [0.38, -0.08], [0.04, -0.08]] },
    { id: 'house', name: '房屋剪影', points: [
      [-0.55, -0.55], [0.55, -0.55], [0.55, 0.1], [0, 0.65], [-0.55, 0.1]] },
    { id: 'hexagon', name: '六邊形', points: [
      [0.6, 0], [0.3, 0.52], [-0.3, 0.52],
      [-0.6, 0], [-0.3, -0.52], [0.3, -0.52]] }
  ];

  function createShapePreset(id, depth, options) {
    for (var i = 0; i < SHAPE_PRESETS.length; i++) {
      if (SHAPE_PRESETS[i].id === id) {
        var mesh = extrudeShape2D(SHAPE_PRESETS[i].points, depth || 0.3, options);
        mesh.name = (options && options.name) || SHAPE_PRESETS[i].name;
        return mesh;
      }
    }
    throw new Error('未知的擠出預設：' + id);
  }

  /* ---------------- UV 生成 ---------------- */

  /* 球面投影 UV：u 由方位角、v 由高度。 */
  function sphericalUV(mesh) {
    var stats = boundingBox(mesh.vertices);
    var center = stats.center;
    return mesh.vertices.map(function (v) {
      var d = vSub(v, center);
      var len = vLen(d);
      if (len < EPS) return [0.5, 0.5];
      var u = 0.5 + Math.atan2(d[2], d[0]) / TAU;
      var vv = 0.5 - Math.asin(clamp(d[1] / len, -1, 1)) / PI;
      return [u, vv];
    });
  }

  /* 圓柱投影 UV：繞 Y 軸展開，v 為正規化高度。 */
  function cylindricalUV(mesh) {
    var bbox = boundingBox(mesh.vertices);
    var height = Math.max(EPS, bbox.size[1]);
    return mesh.vertices.map(function (v) {
      var u = 0.5 + Math.atan2(v[2] - bbox.center[2],
        v[0] - bbox.center[0]) / TAU;
      var vv = (v[1] - bbox.min[1]) / height;
      return [u, vv];
    });
  }

  /* 平面投影 UV：axis 為 'xy' | 'xz' | 'yz'，正規化到包圍盒。 */
  function planarUV(mesh, axis) {
    var bbox = boundingBox(mesh.vertices);
    var pair = axis === 'xz' ? [0, 2] : axis === 'yz' ? [2, 1] : [0, 1];
    return mesh.vertices.map(function (v) {
      return [
        inverseLerp(bbox.min[pair[0]], bbox.max[pair[0]], v[pair[0]]),
        inverseLerp(bbox.min[pair[1]], bbox.max[pair[1]], v[pair[1]])
      ];
    });
  }

  /* 立方體投影 UV（逐頂點近似）：依頂點主導軸選投影面。
     注意逐頂點 UV 在共用頂點處無法完美接縫，屬輕量版。 */
  function boxUV(mesh) {
    var bbox = boundingBox(mesh.vertices);
    var center = bbox.center;
    return mesh.vertices.map(function (v) {
      var d = vSub(v, center);
      var ax = Math.abs(d[0]);
      var ay = Math.abs(d[1]);
      var az = Math.abs(d[2]);
      var pair;
      if (ax >= ay && ax >= az) pair = [2, 1];
      else if (ay >= ax && ay >= az) pair = [0, 2];
      else pair = [0, 1];
      return [
        inverseLerp(bbox.min[pair[0]], bbox.max[pair[0]], v[pair[0]]),
        inverseLerp(bbox.min[pair[1]], bbox.max[pair[1]], v[pair[1]])
      ];
    });
  }

  function computeUVs(mesh, mode) {
    var copy = cloneMesh(mesh);
    if (mode === 'box') copy.uvs = boxUV(copy);
    else if (mode === 'cylindrical') copy.uvs = cylindricalUV(copy);
    else if (mode === 'planar-xy') copy.uvs = planarUV(copy, 'xy');
    else if (mode === 'planar-xz') copy.uvs = planarUV(copy, 'xz');
    else if (mode === 'planar-yz') copy.uvs = planarUV(copy, 'yz');
    else copy.uvs = sphericalUV(copy);
    return copy;
  }

  function boundingBox(vertices) {
    if (!vertices || vertices.length === 0) {
      return {
        min: [0, 0, 0], max: [0, 0, 0],
        size: [0, 0, 0], center: [0, 0, 0]
      };
    }
    var min = [Infinity, Infinity, Infinity];
    var max = [-Infinity, -Infinity, -Infinity];
    for (var i = 0; i < vertices.length; i++) {
      for (var axis = 0; axis < 3; axis++) {
        if (vertices[i][axis] < min[axis]) min[axis] = vertices[i][axis];
        if (vertices[i][axis] > max[axis]) max[axis] = vertices[i][axis];
      }
    }
    return {
      min: min,
      max: max,
      size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
      center: vMid(min, max)
    };
  }

  /* ---------------- 網格變換操作 ----------------
     慣例：操作函式回傳「新網格」，不修改輸入（除非 options.inPlace）。
     transformMesh / translate / rotate / scale 是把變換烘焙進
     本地頂點，mesh.transform 保持不變；
     applyTransform 則把 mesh.transform 烘焙後歸零。 */

  function maybeInPlace(mesh, options) {
    return options && options.inPlace ? mesh : cloneMesh(mesh);
  }

  function matrixFromInput(input) {
    if (Array.isArray(input) && input.length === 16) return input.slice();
    if (input && typeof input === 'object') return transformToMatrix(input);
    return matIdentity();
  }

  function transformMesh(mesh, matrixOrTRS, options) {
    var out = maybeInPlace(mesh, options);
    var m = matrixFromInput(matrixOrTRS);
    out.vertices = out.vertices.map(function (v) {
      return transformPoint(m, v);
    });
    /* 鏡射類變換（行列式為負）會翻轉面序，補翻面維持外法線。 */
    if (matDeterminant(m) < 0) {
      out.faces = out.faces.map(function (f) { return f.slice().reverse(); });
    }
    return out;
  }

  function translateMesh(mesh, offset, options) {
    return transformMesh(mesh, matTranslation(vec3(offset)), options);
  }

  function rotateMesh(mesh, rotationDeg, options) {
    var r = vec3(rotationDeg);
    var m = matMultiply(matRotationZ(r[2]),
      matMultiply(matRotationY(r[1]), matRotationX(r[0])));
    return transformMesh(mesh, m, options);
  }

  function rotateMeshAxis(mesh, axis, angleDeg, pivot, options) {
    var p = vec3(pivot || [0, 0, 0]);
    var m = matMultiply(matTranslation(p),
      matMultiply(matRotationAxis(axis, angleDeg),
        matTranslation(vNeg(p))));
    return transformMesh(mesh, m, options);
  }

  function scaleMesh(mesh, scale, options) {
    return transformMesh(mesh, matScale(scale), options);
  }

  /* 把 mesh.transform 烘焙進頂點並歸零 transform。 */
  function applyTransform(mesh, options) {
    var out = maybeInPlace(mesh, options);
    var m = worldMatrix(out);
    out.vertices = out.vertices.map(function (v) {
      return transformPoint(m, v);
    });
    if (matDeterminant(m) < 0) {
      out.faces = out.faces.map(function (f) { return f.slice().reverse(); });
    }
    out.transform = defaultTransform();
    return out;
  }

  /* 把本地幾何中心移到原點（依包圍盒或質心）。 */
  function centerMesh(mesh, options) {
    var opts = options || {};
    var out = maybeInPlace(mesh, opts);
    var center = opts.mode === 'centroid'
      ? vertexCentroid(out.vertices)
      : boundingBox(out.vertices).center;
    out.vertices = out.vertices.map(function (v) { return vSub(v, center); });
    return out;
  }

  function vertexCentroid(vertices) {
    if (!vertices || vertices.length === 0) return [0, 0, 0];
    var sum = [0, 0, 0];
    for (var i = 0; i < vertices.length; i++) {
      sum = vAdd(sum, vertices[i]);
    }
    return vScale(sum, 1 / vertices.length);
  }

  /* 縮放到指定最大邊長（預設 1），並置中。 */
  function normalizeMesh(mesh, targetSize, options) {
    var out = centerMesh(mesh, options);
    var size = boundingBox(out.vertices).size;
    var maxSize = Math.max(size[0], size[1], size[2], EPS);
    var factor = positive(targetSize, 1) / maxSize;
    out.vertices = out.vertices.map(function (v) { return vScale(v, factor); });
    return out;
  }

  /* 讓包圍盒底面貼齊 y = groundY（本地座標）。 */
  function alignToGround(mesh, groundY, options) {
    var out = maybeInPlace(mesh, options);
    var bbox = boundingBox(out.vertices);
    var dy = num(groundY, 0) - bbox.min[1];
    out.vertices = out.vertices.map(function (v) {
      return [v[0], v[1] + dy, v[2]];
    });
    return out;
  }

  function snapVertices(mesh, step, options) {
    var out = maybeInPlace(mesh, options);
    var s = positive(step, 0.25);
    out.vertices = out.vertices.map(function (v) {
      return [
        Math.round(v[0] / s) * s,
        Math.round(v[1] / s) * s,
        Math.round(v[2] / s) * s
      ];
    });
    return out;
  }

  /* 鏡射：axis 為 'x' | 'y' | 'z'，面序自動修正維持外法線。 */
  function mirrorMesh(mesh, axis, options) {
    var scale = [1, 1, 1];
    var idx = axis === 'y' ? 1 : axis === 'z' ? 2 : 0;
    scale[idx] = -1;
    return transformMesh(mesh, matScale(scale), options);
  }

  /* 合併多個網格：各自 transform 烘焙進頂點，逐面材質保留。
     接受 mergeMeshes(a, b) 或 mergeMeshes([a, b, c])。 */
  function mergeMeshes() {
    var list = [];
    for (var a = 0; a < arguments.length; a++) {
      if (Array.isArray(arguments[a])) list = list.concat(arguments[a]);
      else if (arguments[a]) list.push(arguments[a]);
    }
    var vertices = [];
    var faces = [];
    var faceMaterials = [];
    var uvs = [];
    var hasUv = list.length > 0;
    list.forEach(function (mesh) {
      var baked = applyTransform(mesh);
      var offset = vertices.length;
      baked.vertices.forEach(function (v) { vertices.push(vClone(v)); });
      if (baked.uvs && baked.uvs.length === baked.vertices.length) {
        baked.uvs.forEach(function (uv) { uvs.push([uv[0], uv[1]]); });
      } else {
        hasUv = false;
        baked.vertices.forEach(function () { uvs.push([0, 0]); });
      }
      baked.faces.forEach(function (face, faceIndex) {
        faces.push(face.map(function (idx) { return idx + offset; }));
        var fm = baked.faceMaterials ? baked.faceMaterials[faceIndex] : null;
        faceMaterials.push(fm ? normalizeMaterial(fm)
          : normalizeMaterial(baked.material));
      });
    });
    var merged = createMesh({
      name: list.length === 1 ? list[0].name : '合併物件',
      vertices: vertices,
      faces: faces,
      material: list.length ? list[0].material : null,
      faceMaterials: faceMaterials
    });
    if (hasUv) merged.uvs = uvs;
    return merged;
  }

  /* 線性陣列複製：count 份，每份位移 offset（可再疊加旋轉 / 縮放）。 */
  function arrayCopy(mesh, count, offset, options) {
    var opts = options || {};
    var total = Math.max(1, Math.round(num(count, 3)));
    var step = vec3(offset || [1.2, 0, 0]);
    var parts = [];
    for (var i = 0; i < total; i++) {
      var copy = cloneMesh(mesh);
      copy.transform = normalizeTransform(copy.transform);
      copy.transform.position = vAdd(
        copy.transform.position, vScale(step, i));
      if (opts.rotationStep) {
        copy.transform.rotation = vAdd(
          copy.transform.rotation, vScale(vec3(opts.rotationStep), i));
      }
      if (opts.scaleStep) {
        var f = Math.pow(num(opts.scaleStep, 1), i);
        copy.transform.scale = vScale(copy.transform.scale, f);
      }
      copy.name = mesh.name + ' ' + (i + 1);
      parts.push(copy);
    }
    if (opts.asSceneObjects) return parts;
    return mergeMeshes(parts);
  }

  /* 環狀陣列：繞 Y 軸（或指定軸）均布 count 份。 */
  function radialArray(mesh, count, radius, options) {
    var opts = options || {};
    var total = Math.max(1, Math.round(num(count, 8)));
    var r = num(radius, 2);
    var center = vec3(opts.center || [0, 0, 0]);
    var parts = [];
    for (var i = 0; i < total; i++) {
      var angle = (i / total) * 360;
      var copy = cloneMesh(mesh);
      copy.transform = normalizeTransform(copy.transform);
      var rad = deg2rad(angle);
      copy.transform.position = [
        center[0] + r * Math.cos(rad),
        center[1] + copy.transform.position[1],
        center[2] + r * Math.sin(rad)
      ];
      if (opts.faceCenter !== false) {
        copy.transform.rotation = [
          copy.transform.rotation[0],
          copy.transform.rotation[1] - angle + 90,
          copy.transform.rotation[2]
        ];
      }
      copy.name = mesh.name + ' ' + (i + 1);
      parts.push(copy);
    }
    if (opts.asSceneObjects) return parts;
    return mergeMeshes(parts);
  }

  /* 格狀陣列：cols x rows，間距 spacing = [dx, dz]。 */
  function gridArray(mesh, cols, rows, spacing, options) {
    var opts = options || {};
    var c = Math.max(1, Math.round(num(cols, 3)));
    var r = Math.max(1, Math.round(num(rows, 3)));
    var sp = spacing || [1.4, 1.4];
    var parts = [];
    for (var iz = 0; iz < r; iz++) {
      for (var ix = 0; ix < c; ix++) {
        var copy = cloneMesh(mesh);
        copy.transform = normalizeTransform(copy.transform);
        copy.transform.position = vAdd(copy.transform.position, [
          (ix - (c - 1) / 2) * num(sp[0], 1.4),
          0,
          (iz - (r - 1) / 2) * num(sp[1], 1.4)
        ]);
        parts.push(copy);
      }
    }
    if (opts.asSceneObjects) return parts;
    return mergeMeshes(parts);
  }

  /* ---------------- 法線與三角化 ---------------- */

  /* Newell 法：對任意平面 / 近平面多邊形都穩健的面法線（未正規化版
     長度 = 2 * 面積，方向依面序右手定則）。 */
  function faceNormalRaw(vertices, face) {
    var n = [0, 0, 0];
    for (var i = 0; i < face.length; i++) {
      var a = vertices[face[i]];
      var b = vertices[face[(i + 1) % face.length]];
      n[0] += (a[1] - b[1]) * (a[2] + b[2]);
      n[1] += (a[2] - b[2]) * (a[0] + b[0]);
      n[2] += (a[0] - b[0]) * (a[1] + b[1]);
    }
    return n;
  }

  function computeFaceNormal(mesh, faceIndex, vertices) {
    var verts = vertices || mesh.vertices;
    var face = mesh.faces[faceIndex];
    if (!face) return [0, 1, 0];
    return vNormalize(faceNormalRaw(verts, face));
  }

  function computeFaceNormals(mesh, vertices) {
    var verts = vertices || mesh.vertices;
    return mesh.faces.map(function (face) {
      return vNormalize(faceNormalRaw(verts, face));
    });
  }

  function faceArea(mesh, faceIndex, vertices) {
    var verts = vertices || mesh.vertices;
    var face = mesh.faces[faceIndex];
    if (!face || face.length < 3) return 0;
    return vLen(faceNormalRaw(verts, face)) / 2;
  }

  function faceCentroid(mesh, faceIndex, vertices) {
    var verts = vertices || mesh.vertices;
    var face = mesh.faces[faceIndex];
    if (!face || face.length === 0) return [0, 0, 0];
    var sum = [0, 0, 0];
    for (var i = 0; i < face.length; i++) {
      sum = vAdd(sum, verts[face[i]]);
    }
    return vScale(sum, 1 / face.length);
  }

  /* 面積加權頂點法線（平滑著色用）。 */
  function computeVertexNormals(mesh, vertices) {
    var verts = vertices || mesh.vertices;
    var normals = mesh.vertices.map(function () { return [0, 0, 0]; });
    mesh.faces.forEach(function (face) {
      var raw = faceNormalRaw(verts, face);
      face.forEach(function (idx) {
        if (normals[idx]) normals[idx] = vAdd(normals[idx], raw);
      });
    });
    return normals.map(function (n) { return vNormalize(n); });
  }

  function triangleNormal(a, b, c) {
    return vNormalize(vCross(vSub(b, a), vSub(c, a)));
  }

  function triangleArea(a, b, c) {
    return vLen(vCross(vSub(b, a), vSub(c, a))) / 2;
  }

  /* 耳切法三角化單一多邊形面：投影到法線主導平面後在 2D 切割，
     可處理凹多邊形；失敗時退回扇形三角化。回傳頂點索引三角形。 */
  function triangulateFace(vertices, face) {
    if (!face || face.length < 3) return [];
    if (face.length === 3) return [[face[0], face[1], face[2]]];
    var normal = faceNormalRaw(vertices, face);
    var ax = Math.abs(normal[0]);
    var ay = Math.abs(normal[1]);
    var az = Math.abs(normal[2]);
    var drop = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
    var axes = [0, 1, 2].filter(function (a) { return a !== drop; });
    var pts2d = face.map(function (idx) {
      var v = vertices[idx];
      return [v[axes[0]], v[axes[1]]];
    });
    /* 投影可能翻轉方向；以有號面積決定耳切的繞向符號。 */
    var area2 = signedArea2D(pts2d);
    var orientation = area2 >= 0 ? 1 : -1;
    var indices = face.map(function (_, i) { return i; });
    var triangles = [];
    var guard = 0;
    function cross2(o, a, b) {
      return (a[0] - o[0]) * (b[1] - o[1]) -
        (a[1] - o[1]) * (b[0] - o[0]);
    }
    function pointInTriangle(p, a, b, c) {
      var d1 = cross2(a, b, p) * orientation;
      var d2 = cross2(b, c, p) * orientation;
      var d3 = cross2(c, a, p) * orientation;
      return d1 > EPS && d2 > EPS && d3 > EPS;
    }
    while (indices.length > 3 && guard < 10000) {
      guard += 1;
      var clipped = false;
      for (var i = 0; i < indices.length; i++) {
        var prev = indices[(i + indices.length - 1) % indices.length];
        var curr = indices[i];
        var next = indices[(i + 1) % indices.length];
        var a = pts2d[prev];
        var b = pts2d[curr];
        var c = pts2d[next];
        if (cross2(a, b, c) * orientation <= EPS) continue;
        var contains = false;
        for (var j = 0; j < indices.length; j++) {
          var k = indices[j];
          if (k === prev || k === curr || k === next) continue;
          if (pointInTriangle(pts2d[k], a, b, c)) {
            contains = true;
            break;
          }
        }
        if (contains) continue;
        triangles.push([face[prev], face[curr], face[next]]);
        indices.splice(i, 1);
        clipped = true;
        break;
      }
      if (!clipped) break;
    }
    if (indices.length === 3) {
      triangles.push([
        face[indices[0]], face[indices[1]], face[indices[2]]]);
      return triangles;
    }
    /* 退回扇形（自交 / 退化多邊形的最後手段）。 */
    var fan = [];
    for (var f = 1; f < face.length - 1; f++) {
      fan.push([face[0], face[f], face[f + 1]]);
    }
    return fan;
  }

  /* 整個網格三角化：回傳 [[i, j, k], ...]。 */
  function triangulate(mesh, vertices) {
    var verts = vertices || mesh.vertices;
    var out = [];
    mesh.faces.forEach(function (face) {
      triangulateFace(verts, face).forEach(function (tri) {
        out.push(tri);
      });
    });
    return out;
  }

  /* 三角化並保留來源面索引（揀選 / 逐面材質渲染用）。 */
  function triangulateWithFaceMap(mesh, vertices) {
    var verts = vertices || mesh.vertices;
    var out = [];
    mesh.faces.forEach(function (face, faceIndex) {
      triangulateFace(verts, face).forEach(function (tri) {
        out.push({ indices: tri, faceIndex: faceIndex });
      });
    });
    return out;
  }

  /* ---------------- 拓撲與統計 ---------------- */

  /* 建立邊表：key 為 "min_max"，記錄出現次數與方向。 */
  function buildEdges(mesh) {
    var map = {};
    var edges = [];
    mesh.faces.forEach(function (face, faceIndex) {
      for (var i = 0; i < face.length; i++) {
        var a = face[i];
        var b = face[(i + 1) % face.length];
        var lo = Math.min(a, b);
        var hi = Math.max(a, b);
        var key = lo + '_' + hi;
        if (!map[key]) {
          map[key] = {
            a: lo, b: hi, count: 0, faces: [], directed: []
          };
          edges.push(map[key]);
        }
        map[key].count += 1;
        map[key].faces.push(faceIndex);
        map[key].directed.push([a, b]);
      }
    });
    return edges;
  }

  function boundaryEdges(mesh) {
    return buildEdges(mesh).filter(function (e) { return e.count === 1; });
  }

  function nonManifoldEdges(mesh) {
    return buildEdges(mesh).filter(function (e) { return e.count > 2; });
  }

  /* 頂點鄰接表（雕刻平滑 / Laplacian 用）。 */
  function buildAdjacency(mesh) {
    var adjacency = mesh.vertices.map(function () { return {}; });
    mesh.faces.forEach(function (face) {
      for (var i = 0; i < face.length; i++) {
        var a = face[i];
        var b = face[(i + 1) % face.length];
        if (adjacency[a] && adjacency[b]) {
          adjacency[a][b] = true;
          adjacency[b][a] = true;
        }
      }
    });
    return adjacency.map(function (set) {
      return Object.keys(set).map(Number);
    });
  }

  function vertexFaces(mesh) {
    var result = mesh.vertices.map(function () { return []; });
    mesh.faces.forEach(function (face, faceIndex) {
      face.forEach(function (idx) {
        if (result[idx]) result[idx].push(faceIndex);
      });
    });
    return result;
  }

  /* 網格統計（以世界座標計算，含 transform）：
     volume 為有號四面體總和（面序朝外時為正），
     centroid 為體積質心（開放網格退回頂點平均），
     closed 表示每條邊恰被兩個面共用。 */
  function meshStats(mesh) {
    var verts = worldVertices(mesh);
    var triangles = triangulate(mesh, verts);
    var surfaceArea = 0;
    var volume6 = 0;
    var centroidAccum = [0, 0, 0];
    triangles.forEach(function (tri) {
      var a = verts[tri[0]];
      var b = verts[tri[1]];
      var c = verts[tri[2]];
      surfaceArea += triangleArea(a, b, c);
      var tetra6 = vDot(a, vCross(b, c));
      volume6 += tetra6;
      var tetraCentroid = vScale(vAdd(vAdd(a, b), c), 0.25);
      centroidAccum = vAdd(centroidAccum, vScale(tetraCentroid, tetra6));
    });
    var volume = volume6 / 6;
    var centroid;
    if (Math.abs(volume6) > EPS) {
      centroid = vScale(centroidAccum, 1 / volume6);
    } else {
      centroid = vertexCentroid(verts);
    }
    var edges = buildEdges(mesh);
    var boundary = 0;
    var nonManifold = 0;
    edges.forEach(function (e) {
      if (e.count === 1) boundary += 1;
      if (e.count > 2) nonManifold += 1;
    });
    var degenerate = 0;
    mesh.faces.forEach(function (face, i) {
      if (faceArea(mesh, i, verts) < 1e-12) degenerate += 1;
    });
    var used = {};
    mesh.faces.forEach(function (face) {
      face.forEach(function (idx) { used[idx] = true; });
    });
    var bbox = boundingBox(verts);
    return {
      name: mesh.name,
      vertexCount: mesh.vertices.length,
      faceCount: mesh.faces.length,
      triangleCount: triangles.length,
      edgeCount: edges.length,
      bbox: bbox,
      surfaceArea: surfaceArea,
      volume: volume,
      absVolume: Math.abs(volume),
      centroid: centroid,
      closed: mesh.faces.length > 0 && boundary === 0 && nonManifold === 0,
      boundaryEdgeCount: boundary,
      nonManifoldEdgeCount: nonManifold,
      degenerateFaceCount: degenerate,
      unusedVertexCount: mesh.vertices.length - Object.keys(used).length,
      eulerCharacteristic:
        mesh.vertices.length - edges.length + mesh.faces.length,
      diagonal: vLen(bbox.size)
    };
  }

  function meshVolume(mesh) {
    return meshStats(mesh).volume;
  }

  function meshSurfaceArea(mesh) {
    return meshStats(mesh).surfaceArea;
  }

  /* 邊長統計（量測工具用）。 */
  function edgeLengthStats(mesh) {
    var verts = worldVertices(mesh);
    var edges = buildEdges(mesh);
    if (edges.length === 0) {
      return { count: 0, min: 0, max: 0, mean: 0, total: 0 };
    }
    var min = Infinity;
    var max = 0;
    var total = 0;
    edges.forEach(function (e) {
      var len = vDist(verts[e.a], verts[e.b]);
      min = Math.min(min, len);
      max = Math.max(max, len);
      total += len;
    });
    return {
      count: edges.length,
      min: min,
      max: max,
      mean: total / edges.length,
      total: total
    };
  }

  /* 二面角統計：相鄰面法線夾角（度），銳邊偵測用。 */
  function dihedralAngles(mesh) {
    var verts = worldVertices(mesh);
    var normals = computeFaceNormals(mesh, verts);
    var result = [];
    buildEdges(mesh).forEach(function (edge) {
      if (edge.faces.length !== 2) return;
      var angle = vAngleDeg(
        normals[edge.faces[0]], normals[edge.faces[1]]);
      result.push({
        edge: [edge.a, edge.b],
        faces: edge.faces.slice(),
        angleDeg: angle
      });
    });
    return result;
  }

  function flipNormals(mesh, options) {
    var out = maybeInPlace(mesh, options);
    out.faces = out.faces.map(function (f) { return f.slice().reverse(); });
    return out;
  }

  /* 若封閉網格體積為負（面序朝內），自動翻正。 */
  function ensureOutwardNormals(mesh, options) {
    var out = maybeInPlace(mesh, options);
    var stats = meshStats(out);
    if (stats.closed && stats.volume < 0) {
      out.faces = out.faces.map(function (f) { return f.slice().reverse(); });
    }
    return out;
  }

  /* 焊接距離 eps 內的重複頂點（空間雜湊格），面索引重映射，
     焊接後產生的退化面（重複索引）會被移除。 */
  function weldVertices(mesh, eps, options) {
    var out = maybeInPlace(mesh, options);
    var tolerance = Math.max(1e-9, num(eps, 1e-6));
    var cell = tolerance;
    var grid = {};
    var remap = new Array(out.vertices.length);
    var newVertices = [];
    var newUvs = out.uvs ? [] : null;
    function cellKey(v) {
      return Math.floor(v[0] / cell) + ',' +
        Math.floor(v[1] / cell) + ',' + Math.floor(v[2] / cell);
    }
    out.vertices.forEach(function (v, index) {
      var found = -1;
      var cx = Math.floor(v[0] / cell);
      var cy = Math.floor(v[1] / cell);
      var cz = Math.floor(v[2] / cell);
      for (var dx = -1; dx <= 1 && found < 0; dx++) {
        for (var dy = -1; dy <= 1 && found < 0; dy++) {
          for (var dz = -1; dz <= 1 && found < 0; dz++) {
            var key = (cx + dx) + ',' + (cy + dy) + ',' + (cz + dz);
            var bucket = grid[key] || [];
            for (var i = 0; i < bucket.length; i++) {
              if (vDistSq(newVertices[bucket[i]], v) <= tolerance * tolerance) {
                found = bucket[i];
                break;
              }
            }
          }
        }
      }
      if (found >= 0) {
        remap[index] = found;
      } else {
        remap[index] = newVertices.length;
        newVertices.push(vClone(v));
        if (newUvs) {
          newUvs.push(out.uvs[index] ? out.uvs[index].slice() : [0, 0]);
        }
        var ownKey = cellKey(v);
        if (!grid[ownKey]) grid[ownKey] = [];
        grid[ownKey].push(remap[index]);
      }
    });
    var newFaces = [];
    var newFaceMaterials = out.faceMaterials ? [] : null;
    out.faces.forEach(function (face, faceIndex) {
      var mapped = [];
      face.forEach(function (idx) {
        var m = remap[idx];
        if (mapped[mapped.length - 1] !== m) mapped.push(m);
      });
      if (mapped.length > 1 && mapped[0] === mapped[mapped.length - 1]) {
        mapped.pop();
      }
      var unique = {};
      mapped.forEach(function (idx) { unique[idx] = true; });
      if (mapped.length >= 3 && Object.keys(unique).length === mapped.length) {
        newFaces.push(mapped);
        if (newFaceMaterials) {
          newFaceMaterials.push(out.faceMaterials[faceIndex] || null);
        }
      }
    });
    out.vertices = newVertices;
    out.faces = newFaces;
    if (newUvs) out.uvs = newUvs;
    if (newFaceMaterials) out.faceMaterials = newFaceMaterials;
    return out;
  }

  function removeUnusedVertices(mesh, options) {
    var out = maybeInPlace(mesh, options);
    var used = {};
    out.faces.forEach(function (face) {
      face.forEach(function (idx) { used[idx] = true; });
    });
    var remap = {};
    var vertices = [];
    var uvs = out.uvs ? [] : null;
    out.vertices.forEach(function (v, i) {
      if (!used[i]) return;
      remap[i] = vertices.length;
      vertices.push(vClone(v));
      if (uvs) uvs.push(out.uvs[i] ? out.uvs[i].slice() : [0, 0]);
    });
    out.vertices = vertices;
    out.faces = out.faces.map(function (face) {
      return face.map(function (idx) { return remap[idx]; });
    });
    if (uvs) out.uvs = uvs;
    return out;
  }

  function removeDegenerateFaces(mesh, options) {
    var out = maybeInPlace(mesh, options);
    var faces = [];
    var faceMaterials = out.faceMaterials ? [] : null;
    out.faces.forEach(function (face, i) {
      var unique = {};
      face.forEach(function (idx) { unique[idx] = true; });
      var ok = face.length >= 3 &&
        Object.keys(unique).length === face.length &&
        faceArea(out, i) >= 1e-14;
      if (ok) {
        faces.push(face);
        if (faceMaterials) faceMaterials.push(out.faceMaterials[i] || null);
      }
    });
    out.faces = faces;
    if (faceMaterials) out.faceMaterials = faceMaterials;
    return out;
  }

  /* 一鍵修復：焊接 -> 去退化面 -> 去未用頂點 -> 面序朝外。 */
  function repairMesh(mesh, options) {
    var opts = options || {};
    var out = cloneMesh(mesh);
    out = weldVertices(out, num(opts.eps, 1e-6), { inPlace: true });
    out = removeDegenerateFaces(out, { inPlace: true });
    out = removeUnusedVertices(out, { inPlace: true });
    out = ensureOutwardNormals(out, { inPlace: true });
    return out;
  }

  /* 連通元件：回傳每個元件的面索引陣列（合併物件拆解用）。 */
  function connectedComponents(mesh) {
    var faceAdjacency = mesh.faces.map(function () { return {}; });
    buildEdges(mesh).forEach(function (edge) {
      for (var i = 0; i < edge.faces.length; i++) {
        for (var j = 0; j < edge.faces.length; j++) {
          if (i !== j) faceAdjacency[edge.faces[i]][edge.faces[j]] = true;
        }
      }
    });
    var visited = new Array(mesh.faces.length).fill(false);
    var components = [];
    for (var start = 0; start < mesh.faces.length; start++) {
      if (visited[start]) continue;
      var stack = [start];
      var component = [];
      visited[start] = true;
      while (stack.length) {
        var current = stack.pop();
        component.push(current);
        Object.keys(faceAdjacency[current]).forEach(function (key) {
          var neighbor = Number(key);
          if (!visited[neighbor]) {
            visited[neighbor] = true;
            stack.push(neighbor);
          }
        });
      }
      components.push(component);
    }
    return components;
  }

  /* 依連通元件拆成多個網格。 */
  function splitMesh(mesh) {
    return connectedComponents(mesh).map(function (faceIndices, i) {
      var used = {};
      faceIndices.forEach(function (fi) {
        mesh.faces[fi].forEach(function (idx) { used[idx] = true; });
      });
      var remap = {};
      var vertices = [];
      Object.keys(used).map(Number).sort(function (a, b) { return a - b; })
        .forEach(function (idx) {
          remap[idx] = vertices.length;
          vertices.push(vClone(mesh.vertices[idx]));
        });
      var part = createMesh({
        name: mesh.name + ' #' + (i + 1),
        vertices: vertices,
        faces: faceIndices.map(function (fi) {
          return mesh.faces[fi].map(function (idx) { return remap[idx]; });
        }),
        material: mesh.material,
        transform: mesh.transform,
        faceMaterials: mesh.faceMaterials
          ? faceIndices.map(function (fi) {
              return mesh.faceMaterials[fi] || null;
            })
          : undefined
      });
      return part;
    });
  }

  /* ---------------- 編輯操作 ---------------- */

  /* 中點細分：
       - 三角形 -> 4 個三角形
       - 四邊形 -> 4 個四邊形（邊中點 + 面心）
       - 五邊形以上先耳切三角化，再逐三角形細分
     邊中點跨面共用，不產生裂縫。options.smooth 為真時
     細分後做一輪輕量 Laplacian 平滑（近似細分曲面，示意）。 */
  function subdivide(mesh, options) {
    var opts = options || {};
    var vertices = mesh.vertices.map(vClone);
    var uvs = mesh.uvs ? mesh.uvs.map(function (uv) { return uv.slice(); }) : null;
    var midpointCache = {};
    function midpoint(a, b) {
      var key = a < b ? a + '_' + b : b + '_' + a;
      if (midpointCache[key] !== undefined) return midpointCache[key];
      var idx = vertices.length;
      vertices.push(vMid(mesh.vertices[a], mesh.vertices[b]));
      if (uvs) {
        var ua = mesh.uvs[a] || [0, 0];
        var ub = mesh.uvs[b] || [0, 0];
        uvs.push([(ua[0] + ub[0]) / 2, (ua[1] + ub[1]) / 2]);
      }
      midpointCache[key] = idx;
      return idx;
    }
    var faces = [];
    var faceMaterials = mesh.faceMaterials ? [] : null;
    function pushFace(face, sourceIndex) {
      faces.push(face);
      if (faceMaterials) {
        faceMaterials.push(mesh.faceMaterials[sourceIndex] || null);
      }
    }
    mesh.faces.forEach(function (face, faceIndex) {
      if (face.length === 3) {
        var a = face[0], b = face[1], c = face[2];
        var ab = midpoint(a, b);
        var bc = midpoint(b, c);
        var ca = midpoint(c, a);
        pushFace([a, ab, ca], faceIndex);
        pushFace([ab, b, bc], faceIndex);
        pushFace([ca, bc, c], faceIndex);
        pushFace([ab, bc, ca], faceIndex);
      } else if (face.length === 4) {
        var v0 = face[0], v1 = face[1], v2 = face[2], v3 = face[3];
        var m01 = midpoint(v0, v1);
        var m12 = midpoint(v1, v2);
        var m23 = midpoint(v2, v3);
        var m30 = midpoint(v3, v0);
        var center = vertices.length;
        var centroid = faceCentroid(mesh, faceIndex);
        vertices.push(centroid);
        if (uvs) {
          var sumU = 0, sumV = 0;
          face.forEach(function (idx) {
            var uv = mesh.uvs[idx] || [0, 0];
            sumU += uv[0];
            sumV += uv[1];
          });
          uvs.push([sumU / 4, sumV / 4]);
        }
        pushFace([v0, m01, center, m30], faceIndex);
        pushFace([m01, v1, m12, center], faceIndex);
        pushFace([center, m12, v2, m23], faceIndex);
        pushFace([m30, center, m23, v3], faceIndex);
      } else {
        triangulateFace(mesh.vertices, face).forEach(function (tri) {
          var ab2 = midpoint(tri[0], tri[1]);
          var bc2 = midpoint(tri[1], tri[2]);
          var ca2 = midpoint(tri[2], tri[0]);
          pushFace([tri[0], ab2, ca2], faceIndex);
          pushFace([ab2, tri[1], bc2], faceIndex);
          pushFace([ca2, bc2, tri[2]], faceIndex);
          pushFace([ab2, bc2, ca2], faceIndex);
        });
      }
    });
    var out = createMesh({
      name: mesh.name,
      vertices: vertices,
      faces: faces,
      material: mesh.material,
      transform: mesh.transform,
      faceMaterials: faceMaterials || undefined
    });
    if (uvs) out.uvs = uvs;
    if (opts.smooth) {
      out = smoothMesh(out, 1, num(opts.smoothLambda, 0.35));
    }
    return out;
  }

  function subdivideTimes(mesh, times, options) {
    var out = mesh;
    var n = clamp(Math.round(num(times, 1)), 0, 6);
    for (var i = 0; i < n; i++) out = subdivide(out, options);
    return out;
  }

  /* 面擠出：把指定面沿其法線移動 distance（負值向內），
     生成側壁 + 新蓋面，原面被蓋面取代。回傳新網格，
     並在 out.userData.lastExtrudedFace 記錄新蓋面索引。 */
  function extrudeFace(mesh, faceIndex, distance, options) {
    var opts = options || {};
    var out = maybeInPlace(mesh, opts);
    var face = out.faces[faceIndex];
    if (!face) throw new Error('面索引不存在：' + faceIndex);
    var normal = computeFaceNormal(out, faceIndex);
    var direction = opts.direction
      ? vNormalize(vec3(opts.direction)) : normal;
    var offset = vScale(direction, num(distance, 0.4));
    var capIndices = face.map(function (idx) {
      var newIndex = out.vertices.length;
      out.vertices.push(vAdd(out.vertices[idx], offset));
      if (out.uvs) {
        out.uvs.push(out.uvs[idx] ? out.uvs[idx].slice() : [0, 0]);
      }
      return newIndex;
    });
    var walls = [];
    for (var i = 0; i < face.length; i++) {
      var next = (i + 1) % face.length;
      walls.push([face[i], face[next], capIndices[next], capIndices[i]]);
    }
    var sourceMaterial = out.faceMaterials
      ? out.faceMaterials[faceIndex] : null;
    out.faces[faceIndex] = capIndices;
    walls.forEach(function (wall) {
      out.faces.push(wall);
      if (out.faceMaterials) {
        out.faceMaterials.push(opts.wallMaterial
          ? normalizeMaterial(opts.wallMaterial) : sourceMaterial);
      }
    });
    out.userData = out.userData || {};
    out.userData.lastExtrudedFace = faceIndex;
    return out;
  }

  /* 多面同時擠出（逐面依序處理，索引以原始面為準：
     先擠後面的面避免新增面干擾——實際上新增面只附加在尾端，
     原始索引不變，故順序不限）。 */
  function extrudeFaces(mesh, faceIndices, distance, options) {
    var out = cloneMesh(mesh);
    faceIndices.forEach(function (faceIndex) {
      out = extrudeFace(out, faceIndex, distance,
        Object.assign({}, options, { inPlace: true }));
    });
    return out;
  }

  /* 面內縮（輕量版）：在面平面內把多邊形朝質心縮小，
     生成環狀四邊形 + 中央面。amount 為 0..0.95 比例，
     或 options.absolute 為真時為絕對距離。 */
  function insetFaceLite(mesh, faceIndex, amount, options) {
    var opts = options || {};
    var out = maybeInPlace(mesh, opts);
    var face = out.faces[faceIndex];
    if (!face) throw new Error('面索引不存在：' + faceIndex);
    var centroid = faceCentroid(out, faceIndex);
    var ratio = clamp(num(amount, 0.3), 0, 0.95);
    var innerIndices = face.map(function (idx) {
      var v = out.vertices[idx];
      var moved;
      if (opts.absolute) {
        var toCenter = vSub(centroid, v);
        var len = vLen(toCenter);
        var step = Math.min(num(amount, 0.1), len * 0.95);
        moved = len < EPS ? vClone(v)
          : vAdd(v, vScale(toCenter, step / len));
      } else {
        moved = vLerp(v, centroid, ratio);
      }
      var newIndex = out.vertices.length;
      out.vertices.push(moved);
      if (out.uvs) {
        out.uvs.push(out.uvs[idx] ? out.uvs[idx].slice() : [0, 0]);
      }
      return newIndex;
    });
    var ring = [];
    for (var i = 0; i < face.length; i++) {
      var next = (i + 1) % face.length;
      ring.push([face[i], face[next], innerIndices[next], innerIndices[i]]);
    }
    var sourceMaterial = out.faceMaterials
      ? out.faceMaterials[faceIndex] : null;
    out.faces[faceIndex] = innerIndices;
    ring.forEach(function (quad) {
      out.faces.push(quad);
      if (out.faceMaterials) out.faceMaterials.push(sourceMaterial);
    });
    out.userData = out.userData || {};
    out.userData.lastInsetFace = faceIndex;
    return out;
  }

  /* 倒角（示意）：頂點截角近似。每個頂點被一小面切掉，
     原面變成邊數加倍的多邊形。amount 為沿邊的絕對距離，
     自動夾限為邊長的 45% 以免自交。開放邊界頂點不生成截角面。 */
  function bevelLite(mesh, amount, options) {
    var opts = options || {};
    var dist = Math.max(0.0001, num(amount, 0.08));
    var vertices = [];
    var cutIndex = {};
    function cutPoint(from, to) {
      var key = from + '>' + to;
      if (cutIndex[key] !== undefined) return cutIndex[key];
      var a = mesh.vertices[from];
      var b = mesh.vertices[to];
      var len = vDist(a, b);
      var t = len < EPS ? 0 : Math.min(dist / len, 0.45);
      var idx = vertices.length;
      vertices.push(vLerp(a, b, t));
      cutIndex[key] = idx;
      return idx;
    }
    var faces = [];
    var faceMaterials = mesh.faceMaterials ? [] : null;
    mesh.faces.forEach(function (face, faceIndex) {
      var polygon = [];
      for (var i = 0; i < face.length; i++) {
        var current = face[i];
        var next = face[(i + 1) % face.length];
        polygon.push(cutPoint(current, next));
        polygon.push(cutPoint(next, current));
      }
      faces.push(polygon);
      if (faceMaterials) {
        faceMaterials.push(mesh.faceMaterials[faceIndex] || null);
      }
    });
    /* 每個原頂點生成截角面：收集其所有出邊切點，
       依繞頂點法線的角度排序，方向與法線一致。 */
    var adjacency = buildAdjacency(mesh);
    var vertexNormals = computeVertexNormals(mesh);
    var boundaryVertex = {};
    boundaryEdges(mesh).forEach(function (edge) {
      boundaryVertex[edge.a] = true;
      boundaryVertex[edge.b] = true;
    });
    mesh.vertices.forEach(function (v, vertexIndex) {
      if (boundaryVertex[vertexIndex] && !opts.includeBoundary) return;
      var neighbors = adjacency[vertexIndex];
      if (!neighbors || neighbors.length < 3) return;
      var normal = vertexNormals[vertexIndex];
      var basis = orthonormalBasis(normal);
      var points = neighbors.map(function (neighbor) {
        var idx = cutPoint(vertexIndex, neighbor);
        var d = vSub(vertices[idx], v);
        return {
          index: idx,
          angle: Math.atan2(
            vDot(d, basis.bitangent), vDot(d, basis.tangent))
        };
      });
      points.sort(function (a, b) { return a.angle - b.angle; });
      var polygon = points.map(function (p) { return p.index; });
      var polyNormal = faceNormalRaw(vertices, polygon);
      if (vDot(polyNormal, normal) < 0) polygon.reverse();
      faces.push(polygon);
      if (faceMaterials) faceMaterials.push(null);
    });
    var out = createMesh({
      name: mesh.name,
      vertices: vertices,
      faces: faces,
      material: mesh.material,
      transform: mesh.transform,
      faceMaterials: faceMaterials || undefined
    });
    out.uvs = sphericalUV(out);
    return out;
  }

  /* Laplacian 平滑：每輪把頂點朝鄰居平均移動 lambda 比例。
     options.preserveBoundary 為真時邊界頂點不動。 */
  function smoothMesh(mesh, iterations, lambda, options) {
    var opts = options || {};
    var out = maybeInPlace(mesh, opts);
    var rounds = clamp(Math.round(num(iterations, 1)), 0, 200);
    var factor = clamp(num(lambda, 0.5), 0, 1);
    var adjacency = buildAdjacency(out);
    var boundary = {};
    if (opts.preserveBoundary) {
      boundaryEdges(out).forEach(function (edge) {
        boundary[edge.a] = true;
        boundary[edge.b] = true;
      });
    }
    for (var round = 0; round < rounds; round++) {
      var next = out.vertices.map(function (v, i) {
        if (boundary[i] || adjacency[i].length === 0) return vClone(v);
        var sum = [0, 0, 0];
        adjacency[i].forEach(function (neighbor) {
          sum = vAdd(sum, out.vertices[neighbor]);
        });
        var average = vScale(sum, 1 / adjacency[i].length);
        return vLerp(v, average, factor);
      });
      out.vertices = next;
    }
    return out;
  }

  /* Taubin 平滑：正負 lambda 交替，減少 Laplacian 的體積收縮。 */
  function taubinSmooth(mesh, iterations, lambda, mu, options) {
    var out = cloneMesh(mesh);
    var rounds = clamp(Math.round(num(iterations, 5)), 0, 200);
    var lam = num(lambda, 0.5);
    var muValue = num(mu, -0.53);
    for (var i = 0; i < rounds; i++) {
      out = smoothMesh(out, 1, lam,
        Object.assign({}, options, { inPlace: true }));
      /* smoothMesh 夾限 lambda 於 0..1，負值需直接處理： */
      var adjacency = buildAdjacency(out);
      var snapshot = out.vertices.map(vClone);
      out.vertices = out.vertices.map(function (v, index) {
        if (adjacency[index].length === 0) return v;
        var sum = [0, 0, 0];
        adjacency[index].forEach(function (neighbor) {
          sum = vAdd(sum, snapshot[neighbor]);
        });
        var average = vScale(sum, 1 / adjacency[index].length);
        return vAdd(v, vScale(vSub(average, v), muValue));
      });
    }
    return out;
  }

  /* 雕刻筆刷：在 center 半徑 radius 內以平滑衰減推移頂點。
     mode:
       'inflate'  沿頂點法線膨脹（strength 為負則內凹）
       'smooth'   朝鄰居平均靠攏
       'flatten'  朝通過 center 的平面壓平（options.normal 定平面）
       'pinch'    朝 center 收攏
       'grab'     沿 options.direction 整體拖移
     options.falloff: 'smooth'（預設）| 'linear' | 'constant' */
  function sculpt(mesh, center, radius, strength, mode, options) {
    var opts = options || {};
    var out = maybeInPlace(mesh, opts);
    var brushCenter = vec3(center);
    var brushRadius = Math.max(0.0001, num(radius, 0.5));
    var amount = num(strength, 0.1);
    var brushMode = mode || 'inflate';
    var normals = computeVertexNormals(out);
    var adjacency = buildAdjacency(out);
    var snapshot = out.vertices.map(vClone);
    var planeNormal = opts.normal
      ? vNormalize(vec3(opts.normal)) : [0, 1, 0];
    var grabDirection = opts.direction
      ? vNormalize(vec3(opts.direction)) : [0, 1, 0];
    function falloff(distance) {
      var t = clamp01(distance / brushRadius);
      if (opts.falloff === 'constant') return t >= 1 ? 0 : 1;
      if (opts.falloff === 'linear') return 1 - t;
      var s = 1 - t * t;
      return s * s;
    }
    var moved = 0;
    out.vertices = out.vertices.map(function (v, i) {
      var distance = vDist(v, brushCenter);
      if (distance >= brushRadius) return v;
      var weight = falloff(distance);
      if (weight <= 0) return v;
      moved += 1;
      if (brushMode === 'inflate') {
        return vAdd(v, vScale(normals[i], amount * weight));
      }
      if (brushMode === 'smooth') {
        if (adjacency[i].length === 0) return v;
        var sum = [0, 0, 0];
        adjacency[i].forEach(function (neighbor) {
          sum = vAdd(sum, snapshot[neighbor]);
        });
        var average = vScale(sum, 1 / adjacency[i].length);
        return vLerp(v, average, clamp01(Math.abs(amount)) * weight);
      }
      if (brushMode === 'flatten') {
        var target = projectPointOntoPlane(v, brushCenter, planeNormal);
        return vLerp(v, target, clamp01(Math.abs(amount)) * weight);
      }
      if (brushMode === 'pinch') {
        return vLerp(v, brushCenter, clamp01(Math.abs(amount)) * weight);
      }
      if (brushMode === 'grab') {
        return vAdd(v, vScale(grabDirection, amount * weight));
      }
      return v;
    });
    out.userData = out.userData || {};
    out.userData.lastSculptMoved = moved;
    return out;
  }

  /* 沿筆觸路徑連續雕刻（滑鼠拖曳時逐點套用並插值補點）。 */
  function sculptStroke(mesh, points, radius, strength, mode, options) {
    var out = cloneMesh(mesh);
    var path = (points || []).map(vec3);
    if (path.length === 0) return out;
    var spacing = Math.max(0.01, num(radius, 0.5) * 0.4);
    for (var i = 0; i < path.length; i++) {
      if (i > 0) {
        var distance = vDist(path[i - 1], path[i]);
        var steps = Math.floor(distance / spacing);
        for (var s = 1; s < steps; s++) {
          var mid = vLerp(path[i - 1], path[i], s / steps);
          out = sculpt(out, mid, radius, strength, mode,
            Object.assign({}, options, { inPlace: true }));
        }
      }
      out = sculpt(out, path[i], radius, strength, mode,
        Object.assign({}, options, { inPlace: true }));
    }
    return out;
  }

  /* 簡化（示意）：頂點叢集法。把空間切成格子，同格頂點合併為
     質心，退化面移除。cellSize 越大簡化越兇；或以
     options.targetRatio（0..1）估算格子大小。 */
  function decimateLite(mesh, cellSize, options) {
    var opts = options || {};
    var bbox = boundingBox(mesh.vertices);
    var diagonal = Math.max(EPS, vLen(bbox.size));
    var cell = num(cellSize, 0);
    if (cell <= 0) {
      var ratio = clamp(num(opts.targetRatio, 0.5), 0.02, 1);
      cell = diagonal * 0.02 / Math.max(0.05, ratio);
    }
    var clusters = {};
    var remap = new Array(mesh.vertices.length);
    var sums = [];
    var counts = [];
    mesh.vertices.forEach(function (v, i) {
      var key = Math.floor((v[0] - bbox.min[0]) / cell) + ',' +
        Math.floor((v[1] - bbox.min[1]) / cell) + ',' +
        Math.floor((v[2] - bbox.min[2]) / cell);
      if (clusters[key] === undefined) {
        clusters[key] = sums.length;
        sums.push([0, 0, 0]);
        counts.push(0);
      }
      var cluster = clusters[key];
      remap[i] = cluster;
      sums[cluster] = vAdd(sums[cluster], v);
      counts[cluster] += 1;
    });
    var vertices = sums.map(function (sum, i) {
      return vScale(sum, 1 / counts[i]);
    });
    var faces = [];
    var faceMaterials = mesh.faceMaterials ? [] : null;
    var seenFaces = {};
    mesh.faces.forEach(function (face, faceIndex) {
      var mapped = [];
      face.forEach(function (idx) {
        var m = remap[idx];
        if (mapped[mapped.length - 1] !== m) mapped.push(m);
      });
      if (mapped.length > 1 && mapped[0] === mapped[mapped.length - 1]) {
        mapped.pop();
      }
      var unique = {};
      mapped.forEach(function (idx) { unique[idx] = true; });
      if (mapped.length < 3 ||
          Object.keys(unique).length !== mapped.length) return;
      var key = mapped.slice().sort(function (a, b) { return a - b; }).join('_');
      if (seenFaces[key]) return;
      seenFaces[key] = true;
      faces.push(mapped);
      if (faceMaterials) {
        faceMaterials.push(mesh.faceMaterials[faceIndex] || null);
      }
    });
    var out = createMesh({
      name: mesh.name,
      vertices: vertices,
      faces: faces,
      material: mesh.material,
      transform: mesh.transform,
      faceMaterials: faceMaterials || undefined
    });
    out.uvs = sphericalUV(out);
    return removeUnusedVertices(out, { inPlace: true });
  }

  /* ---------------- 變形器 ---------------- */

  /* 扭轉：繞 Y 軸（或 options.axis）依高度比例旋轉，totalDeg 為總角度。 */
  function twistMesh(mesh, totalDeg, options) {
    var opts = options || {};
    var out = maybeInPlace(mesh, opts);
    var bbox = boundingBox(out.vertices);
    var axis = opts.axis || 'y';
    var axisIndex = axis === 'x' ? 0 : axis === 'z' ? 2 : 1;
    var axisVector = axis === 'x' ? [1, 0, 0]
      : axis === 'z' ? [0, 0, 1] : [0, 1, 0];
    var lo = bbox.min[axisIndex];
    var hi = bbox.max[axisIndex];
    out.vertices = out.vertices.map(function (v) {
      var t = inverseLerp(lo, hi, v[axisIndex]);
      var angle = num(totalDeg, 90) * t;
      var pivot = [bbox.center[0], bbox.center[1], bbox.center[2]];
      pivot[axisIndex] = v[axisIndex];
      return vAdd(pivot,
        vRotateAxis(vSub(v, pivot), axisVector, angle));
    });
    return out;
  }

  /* 彎曲：把 Y 軸方向彎向 +X（曲率 curvature，弧度/單位長度近似）。
     屬示意變形，大曲率時體積不守恆。 */
  function bendMesh(mesh, curvature, options) {
    var out = maybeInPlace(mesh, options);
    var bbox = boundingBox(out.vertices);
    var k = num(curvature, 0.5);
    if (Math.abs(k) < EPS) return out;
    var baseY = bbox.min[1];
    out.vertices = out.vertices.map(function (v) {
      var y = v[1] - baseY;
      var angle = k * y;
      var radius = 1 / k;
      /* 截面寬度方向的 x 偏移隨彎曲一起旋轉。 */
      var localX = v[0] - bbox.center[0];
      var bentX = bbox.center[0] + radius * (1 - Math.cos(angle)) +
        localX * Math.cos(angle);
      var bentY = baseY + radius * Math.sin(angle) - localX * Math.sin(angle);
      return [bentX, bentY, v[2]];
    });
    return out;
  }

  /* 錐化：依高度縮放 XZ 截面，topScale 為頂部比例。 */
  function taperMesh(mesh, topScale, options) {
    var out = maybeInPlace(mesh, options);
    var bbox = boundingBox(out.vertices);
    out.vertices = out.vertices.map(function (v) {
      var t = inverseLerp(bbox.min[1], bbox.max[1], v[1]);
      var factor = lerp(1, num(topScale, 0.5), t);
      return [
        bbox.center[0] + (v[0] - bbox.center[0]) * factor,
        v[1],
        bbox.center[2] + (v[2] - bbox.center[2]) * factor
      ];
    });
    return out;
  }

  /* 剪切：x 隨 y 線性偏移（amount 為每單位高度的偏移量）。 */
  function shearMesh(mesh, amountX, amountZ, options) {
    var out = maybeInPlace(mesh, options);
    var bbox = boundingBox(out.vertices);
    out.vertices = out.vertices.map(function (v) {
      var y = v[1] - bbox.min[1];
      return [
        v[0] + num(amountX, 0.3) * y,
        v[1],
        v[2] + num(amountZ, 0) * y
      ];
    });
    return out;
  }

  /* 波浪變形：y += amplitude * sin(frequency * x + phase)，
     適合旗幟 / 水面 / 布料示意。 */
  function waveMesh(mesh, amplitude, frequency, phase, options) {
    var out = maybeInPlace(mesh, options);
    var amp = num(amplitude, 0.1);
    var freq = num(frequency, 3);
    var ph = num(phase, 0);
    var axis = (options && options.axis) || 'x';
    out.vertices = out.vertices.map(function (v) {
      var coord = axis === 'z' ? v[2] : v[0];
      return [v[0], v[1] + amp * Math.sin(freq * coord + ph), v[2]];
    });
    return out;
  }

  /* 球面化：把頂點朝包圍球面混合（amount 0..1），
     立方體 -> 圓潤球狀的經典變形。 */
  function spherifyMesh(mesh, amount, options) {
    var out = maybeInPlace(mesh, options);
    var bbox = boundingBox(out.vertices);
    var radius = Math.max(bbox.size[0], bbox.size[1], bbox.size[2]) / 2;
    var t = clamp01(num(amount, 0.6));
    out.vertices = out.vertices.map(function (v) {
      var d = vSub(v, bbox.center);
      if (vLen(d) < EPS) return v;
      var onSphere = vAdd(bbox.center, vScale(vNormalize(d), radius));
      return vLerp(v, onSphere, t);
    });
    return out;
  }

  /* 隨機噪聲位移（具種子可重現）：沿頂點法線推移。
     options.smoothNoise 為真時用低頻正弦混合，表面較連續。 */
  function noiseDisplace(mesh, amplitude, seed, options) {
    var opts = options || {};
    var out = maybeInPlace(mesh, opts);
    var amp = num(amplitude, 0.05);
    var normals = computeVertexNormals(out);
    if (opts.smoothNoise) {
      var rng = makeRng(seed);
      var waves = [];
      for (var i = 0; i < 6; i++) {
        waves.push({
          dir: vNormalize([rng() * 2 - 1, rng() * 2 - 1, rng() * 2 - 1]),
          freq: 1.5 + rng() * 3.5,
          phase: rng() * TAU
        });
      }
      out.vertices = out.vertices.map(function (v, index) {
        var sum = 0;
        waves.forEach(function (wave) {
          sum += Math.sin(vDot(v, wave.dir) * wave.freq + wave.phase);
        });
        var offset = (sum / waves.length) * amp;
        return vAdd(v, vScale(normals[index], offset));
      });
    } else {
      var random = makeRng(seed);
      out.vertices = out.vertices.map(function (v, index) {
        var offset = (random() * 2 - 1) * amp;
        return vAdd(v, vScale(normals[index], offset));
      });
    }
    return out;
  }

  /* 地形高度圖變形：把平面頂點 y 設為多頻正弦 / 噪聲高度（示意地形）。 */
  function terrainDisplace(mesh, amplitude, seed, options) {
    var opts = options || {};
    var out = maybeInPlace(mesh, opts);
    var amp = num(amplitude, 0.6);
    var rng = makeRng(seed === undefined ? 42 : seed);
    var waves = [];
    for (var i = 0; i < 8; i++) {
      var angle = rng() * TAU;
      waves.push({
        dx: Math.cos(angle),
        dz: Math.sin(angle),
        freq: 0.6 + rng() * 2.4,
        phase: rng() * TAU,
        weight: 1 / (i + 1)
      });
    }
    var weightSum = waves.reduce(function (s, w) { return s + w.weight; }, 0);
    out.vertices = out.vertices.map(function (v) {
      var sum = 0;
      waves.forEach(function (wave) {
        sum += wave.weight *
          Math.sin((v[0] * wave.dx + v[2] * wave.dz) * wave.freq + wave.phase);
      });
      var height = (sum / weightSum) * amp;
      if (opts.ridged) height = amp - Math.abs(height);
      return [v[0], height, v[2]];
    });
    return out;
  }

  /* ---------------- 選取輔助 ---------------- */

  function verticesInRadius(mesh, center, radius, options) {
    var verts = options && options.world
      ? worldVertices(mesh) : mesh.vertices;
    var c = vec3(center);
    var r = num(radius, 0.5);
    var result = [];
    verts.forEach(function (v, i) {
      if (vDist(v, c) <= r) result.push(i);
    });
    return result;
  }

  function facesInRadius(mesh, center, radius, options) {
    var verts = options && options.world
      ? worldVertices(mesh) : mesh.vertices;
    var c = vec3(center);
    var r = num(radius, 0.5);
    var result = [];
    mesh.faces.forEach(function (face, i) {
      if (vDist(faceCentroid(mesh, i, verts), c) <= r) result.push(i);
    });
    return result;
  }

  function facesByNormalDirection(mesh, direction, angleDeg) {
    var dir = vNormalize(vec3(direction));
    var limit = num(angleDeg, 30);
    var result = [];
    mesh.faces.forEach(function (face, i) {
      var normal = computeFaceNormal(mesh, i);
      if (vAngleDeg(normal, dir) <= limit) result.push(i);
    });
    return result;
  }

  /* 洪水填充選取：從種子面出發，擴散到法線夾角小於門檻的相鄰面
     （魔術棒選取平面區域）。 */
  function floodSelectFaces(mesh, seedFace, angleDeg) {
    if (!mesh.faces[seedFace]) return [];
    var limit = num(angleDeg, 25);
    var normals = computeFaceNormals(mesh);
    var faceAdjacency = mesh.faces.map(function () { return []; });
    buildEdges(mesh).forEach(function (edge) {
      for (var i = 0; i < edge.faces.length; i++) {
        for (var j = 0; j < edge.faces.length; j++) {
          if (i !== j) faceAdjacency[edge.faces[i]].push(edge.faces[j]);
        }
      }
    });
    var visited = {};
    var stack = [seedFace];
    var result = [];
    visited[seedFace] = true;
    while (stack.length) {
      var current = stack.pop();
      result.push(current);
      faceAdjacency[current].forEach(function (neighbor) {
        if (visited[neighbor]) return;
        if (vAngleDeg(normals[current], normals[neighbor]) <= limit) {
          visited[neighbor] = true;
          stack.push(neighbor);
        }
      });
    }
    return result.sort(function (a, b) { return a - b; });
  }

  function deleteFaces(mesh, faceIndices, options) {
    var out = maybeInPlace(mesh, options);
    var remove = {};
    faceIndices.forEach(function (i) { remove[i] = true; });
    var faces = [];
    var faceMaterials = out.faceMaterials ? [] : null;
    out.faces.forEach(function (face, i) {
      if (remove[i]) return;
      faces.push(face);
      if (faceMaterials) faceMaterials.push(out.faceMaterials[i] || null);
    });
    out.faces = faces;
    if (faceMaterials) out.faceMaterials = faceMaterials;
    return removeUnusedVertices(out, { inPlace: true });
  }

  /* 擷取選取面為獨立網格（分離選取）。 */
  function extractFaces(mesh, faceIndices, options) {
    var opts = options || {};
    var used = {};
    faceIndices.forEach(function (fi) {
      if (mesh.faces[fi]) {
        mesh.faces[fi].forEach(function (idx) { used[idx] = true; });
      }
    });
    var remap = {};
    var vertices = [];
    Object.keys(used).map(Number).sort(function (a, b) { return a - b; })
      .forEach(function (idx) {
        remap[idx] = vertices.length;
        vertices.push(vClone(mesh.vertices[idx]));
      });
    return createMesh({
      name: opts.name || (mesh.name + '（選取）'),
      vertices: vertices,
      faces: faceIndices.filter(function (fi) { return mesh.faces[fi]; })
        .map(function (fi) {
          return mesh.faces[fi].map(function (idx) { return remap[idx]; });
        }),
      material: mesh.material,
      transform: mesh.transform,
      faceMaterials: mesh.faceMaterials
        ? faceIndices.map(function (fi) {
            return mesh.faceMaterials[fi] || null;
          })
        : undefined
    });
  }

  /* 布林運算不支援的誠實回報 + 包圍盒層級輔助判斷。
     真 CSG 需要穩健的網格交線切割，超出輕量核心範圍。 */
  function booleanLite(meshA, meshB, operation) {
    return {
      supported: false,
      operation: operation || 'union',
      message: '布林運算（CSG）未實作：輕量核心僅提供包圍盒判斷，' +
        '請改用合併、擠出與雕刻組合形狀。',
      bboxOverlap: bboxOverlap(
        meshStats(meshA).bbox, meshStats(meshB).bbox)
    };
  }

  function bboxOverlap(a, b) {
    return a.min[0] <= b.max[0] && a.max[0] >= b.min[0] &&
      a.min[1] <= b.max[1] && a.max[1] >= b.min[1] &&
      a.min[2] <= b.max[2] && a.max[2] >= b.min[2];
  }

  function bboxUnion(a, b) {
    var min = [
      Math.min(a.min[0], b.min[0]),
      Math.min(a.min[1], b.min[1]),
      Math.min(a.min[2], b.min[2])
    ];
    var max = [
      Math.max(a.max[0], b.max[0]),
      Math.max(a.max[1], b.max[1]),
      Math.max(a.max[2], b.max[2])
    ];
    return {
      min: min, max: max,
      size: vSub(max, min),
      center: vMid(min, max)
    };
  }

  function bboxIntersection(a, b) {
    if (!bboxOverlap(a, b)) return null;
    var min = [
      Math.max(a.min[0], b.min[0]),
      Math.max(a.min[1], b.min[1]),
      Math.max(a.min[2], b.min[2])
    ];
    var max = [
      Math.min(a.max[0], b.max[0]),
      Math.min(a.max[1], b.max[1]),
      Math.min(a.max[2], b.max[2])
    ];
    return {
      min: min, max: max,
      size: vSub(max, min),
      center: vMid(min, max)
    };
  }

  function pointInBBox(point, bbox, margin) {
    var m = num(margin, 0);
    return point[0] >= bbox.min[0] - m && point[0] <= bbox.max[0] + m &&
      point[1] >= bbox.min[1] - m && point[1] <= bbox.max[1] + m &&
      point[2] >= bbox.min[2] - m && point[2] <= bbox.max[2] + m;
  }

  /* ---------------- 光線揀選 ---------------- */

  /* Möller–Trumbore 射線-三角形交點。
     回傳 {t, u, v, point} 或 null；options.cullBackfaces 時
     只接受正面（法線朝向射線來源）。 */
  function rayTriangle(origin, direction, a, b, c, options) {
    var opts = options || {};
    var edge1 = vSub(b, a);
    var edge2 = vSub(c, a);
    var pvec = vCross(direction, edge2);
    var det = vDot(edge1, pvec);
    if (opts.cullBackfaces) {
      if (det < EPS) return null;
    } else if (Math.abs(det) < EPS) {
      return null;
    }
    var invDet = 1 / det;
    var tvec = vSub(origin, a);
    var u = vDot(tvec, pvec) * invDet;
    if (u < -1e-9 || u > 1 + 1e-9) return null;
    var qvec = vCross(tvec, edge1);
    var v = vDot(direction, qvec) * invDet;
    if (v < -1e-9 || u + v > 1 + 1e-9) return null;
    var t = vDot(edge2, qvec) * invDet;
    if (t < num(opts.minDistance, 0)) return null;
    return {
      t: t,
      u: u,
      v: v,
      barycentric: [1 - u - v, u, v],
      point: vAdd(origin, vScale(direction, t))
    };
  }

  /* 射線揀選網格（世界座標，含 transform）。
     回傳最近命中 {faceIndex, triangle, point, distance, normal,
     barycentric} 或 null。direction 不必正規化，
     distance 以正規化方向計算。 */
  function raycastMesh(mesh, origin, direction, options) {
    var opts = options || {};
    var o = vec3(origin);
    var dir = vNormalize(vec3(direction));
    var verts = worldVertices(mesh);
    var triangles = triangulateWithFaceMap(mesh, verts);
    var best = null;
    triangles.forEach(function (entry) {
      var tri = entry.indices;
      var hit = rayTriangle(
        o, dir, verts[tri[0]], verts[tri[1]], verts[tri[2]], opts);
      if (!hit) return;
      if (best && hit.t >= best.distance) return;
      best = {
        faceIndex: entry.faceIndex,
        triangle: tri.slice(),
        point: hit.point,
        distance: hit.t,
        barycentric: hit.barycentric,
        normal: triangleNormal(verts[tri[0]], verts[tri[1]], verts[tri[2]]),
        mesh: mesh,
        objectId: mesh.id || null,
        objectName: mesh.name
      };
    });
    return best;
  }

  function raycastMeshAll(mesh, origin, direction, options) {
    var opts = options || {};
    var o = vec3(origin);
    var dir = vNormalize(vec3(direction));
    var verts = worldVertices(mesh);
    var hits = [];
    triangulateWithFaceMap(mesh, verts).forEach(function (entry) {
      var tri = entry.indices;
      var hit = rayTriangle(
        o, dir, verts[tri[0]], verts[tri[1]], verts[tri[2]], opts);
      if (hit) {
        hits.push({
          faceIndex: entry.faceIndex,
          triangle: tri.slice(),
          point: hit.point,
          distance: hit.t,
          barycentric: hit.barycentric,
          normal: triangleNormal(
            verts[tri[0]], verts[tri[1]], verts[tri[2]]),
          mesh: mesh,
          objectId: mesh.id || null,
          objectName: mesh.name
        });
      }
    });
    hits.sort(function (a, b) { return a.distance - b.distance; });
    return hits;
  }

  function raySphere(origin, direction, center, radius) {
    var o = vSub(vec3(origin), vec3(center));
    var dir = vNormalize(vec3(direction));
    var b = vDot(o, dir);
    var c = vDot(o, o) - radius * radius;
    var discriminant = b * b - c;
    if (discriminant < 0) return null;
    var sqrtDisc = Math.sqrt(discriminant);
    var t = -b - sqrtDisc;
    if (t < 0) t = -b + sqrtDisc;
    if (t < 0) return null;
    var point = vAdd(vec3(origin), vScale(dir, t));
    return {
      distance: t,
      point: point,
      normal: vNormalize(vSub(point, vec3(center)))
    };
  }

  function rayPlane(origin, direction, planePoint, planeNormal) {
    var dir = vNormalize(vec3(direction));
    var normal = vNormalize(vec3(planeNormal));
    var denom = vDot(dir, normal);
    if (Math.abs(denom) < EPS) return null;
    var t = vDot(vSub(vec3(planePoint), vec3(origin)), normal) / denom;
    if (t < 0) return null;
    return {
      distance: t,
      point: vAdd(vec3(origin), vScale(dir, t)),
      normal: normal
    };
  }

  /* 射線-AABB（slab 法），快速剔除 / 粗揀選用。 */
  function rayBox(origin, direction, bbox) {
    var o = vec3(origin);
    var dir = vec3(direction);
    var tMin = -Infinity;
    var tMax = Infinity;
    for (var axis = 0; axis < 3; axis++) {
      if (Math.abs(dir[axis]) < EPS) {
        if (o[axis] < bbox.min[axis] || o[axis] > bbox.max[axis]) {
          return null;
        }
      } else {
        var inv = 1 / dir[axis];
        var t1 = (bbox.min[axis] - o[axis]) * inv;
        var t2 = (bbox.max[axis] - o[axis]) * inv;
        if (t1 > t2) { var tmp = t1; t1 = t2; t2 = tmp; }
        tMin = Math.max(tMin, t1);
        tMax = Math.min(tMax, t2);
        if (tMin > tMax) return null;
      }
    }
    if (tMax < 0) return null;
    var distance = Math.max(0, tMin);
    return {
      distance: distance,
      exitDistance: tMax,
      point: vAdd(o, vScale(vNormalize(dir), distance))
    };
  }

  /* 點是否在封閉網格內（射線奇偶法；非封閉網格結果僅供參考）。 */
  function pointInMesh(mesh, point) {
    var hits = raycastMeshAll(mesh, point, [1, 0.123, 0.045]);
    var crossings = 0;
    var lastDistance = -Infinity;
    hits.forEach(function (hit) {
      if (hit.distance - lastDistance > 1e-7) {
        crossings += 1;
        lastDistance = hit.distance;
      }
    });
    return crossings % 2 === 1;
  }

  /* ---------------- 相機與投影 ---------------- */

  /* 建立相機：{eye, target, up, fov(度), aspect, near, far,
     viewMatrix, projMatrix, viewProjMatrix, forward, right, trueUp} */
  function makeCamera(options) {
    var opts = options || {};
    var eye = vec3(opts.eye || [4, 3, 6]);
    var target = vec3(opts.target || [0, 0.5, 0]);
    var up = vec3(opts.up || [0, 1, 0]);
    var fov = clamp(num(opts.fov, 50), 5, 170);
    var aspect = Math.max(0.05, num(opts.aspect, 16 / 9));
    var near = Math.max(0.001, num(opts.near, 0.1));
    var far = Math.max(near + 0.01, num(opts.far, 500));
    var viewMatrix = matLookAt(eye, target, up);
    var projMatrix = opts.orthographic
      ? matOrtho(
          -num(opts.orthoSize, 3) * aspect, num(opts.orthoSize, 3) * aspect,
          -num(opts.orthoSize, 3), num(opts.orthoSize, 3), near, far)
      : matPerspective(fov, aspect, near, far);
    var forward = vNormalize(vSub(target, eye), [0, 0, -1]);
    var right = vNormalize(vCross(forward, up), [1, 0, 0]);
    return {
      eye: eye,
      target: target,
      up: up,
      fov: fov,
      aspect: aspect,
      near: near,
      far: far,
      orthographic: !!opts.orthographic,
      viewMatrix: viewMatrix,
      projMatrix: projMatrix,
      viewProjMatrix: matMultiply(projMatrix, viewMatrix),
      forward: forward,
      right: right,
      trueUp: vCross(right, forward)
    };
  }

  /* 軌道相機：以方位角 / 仰角（度）+ 距離繞 target。 */
  function orbitCamera(options) {
    var opts = options || {};
    var target = vec3(opts.target || [0, 0.5, 0]);
    var azimuth = deg2rad(num(opts.azimuthDeg, 35));
    var elevation = deg2rad(clamp(num(opts.elevationDeg, 24), -89, 89));
    var distance = Math.max(0.1, num(opts.distance, 8));
    var eye = [
      target[0] + distance * Math.cos(elevation) * Math.sin(azimuth),
      target[1] + distance * Math.sin(elevation),
      target[2] + distance * Math.cos(elevation) * Math.cos(azimuth)
    ];
    return makeCamera(Object.assign({}, opts, {
      eye: eye,
      target: target
    }));
  }

  /* 世界點投影到螢幕：回傳 {x, y, depth, ndc, behind, viewZ}，
     width / height 為畫布像素尺寸。 */
  function projectPoint(point, camera, width, height) {
    var p = vec3(point);
    var view = transformPoint(camera.viewMatrix, p);
    var clipX = camera.projMatrix[0] * view[0] +
      camera.projMatrix[1] * view[1] +
      camera.projMatrix[2] * view[2] + camera.projMatrix[3];
    var clipY = camera.projMatrix[4] * view[0] +
      camera.projMatrix[5] * view[1] +
      camera.projMatrix[6] * view[2] + camera.projMatrix[7];
    var clipZ = camera.projMatrix[8] * view[0] +
      camera.projMatrix[9] * view[1] +
      camera.projMatrix[10] * view[2] + camera.projMatrix[11];
    var clipW = camera.projMatrix[12] * view[0] +
      camera.projMatrix[13] * view[1] +
      camera.projMatrix[14] * view[2] + camera.projMatrix[15];
    var behind = clipW <= EPS;
    var iw = behind ? 0 : 1 / clipW;
    var ndc = [clipX * iw, clipY * iw, clipZ * iw];
    return {
      x: (ndc[0] + 1) / 2 * width,
      y: (1 - ndc[1]) / 2 * height,
      depth: ndc[2],
      ndc: ndc,
      behind: behind,
      viewZ: view[2],
      distance: vDist(p, camera.eye)
    };
  }

  function projectVertices(mesh, camera, width, height) {
    return worldVertices(mesh).map(function (v) {
      return projectPoint(v, camera, width, height);
    });
  }

  /* 螢幕像素 -> 世界射線（滑鼠揀選用）。 */
  function screenRay(camera, pixelX, pixelY, width, height) {
    var ndcX = (pixelX / width) * 2 - 1;
    var ndcY = 1 - (pixelY / height) * 2;
    var tanHalf = Math.tan(deg2rad(camera.fov) / 2);
    var direction;
    var origin;
    if (camera.orthographic) {
      direction = camera.forward;
      origin = vAdd(camera.eye, vAdd(
        vScale(camera.right, ndcX * tanHalf * camera.aspect *
          vDist(camera.eye, camera.target)),
        vScale(camera.trueUp, ndcY * tanHalf *
          vDist(camera.eye, camera.target))));
    } else {
      direction = vNormalize(vAdd(camera.forward, vAdd(
        vScale(camera.right, ndcX * tanHalf * camera.aspect),
        vScale(camera.trueUp, ndcY * tanHalf))));
      origin = vClone(camera.eye);
    }
    return { origin: origin, direction: direction };
  }

  /* 把相機拉到剛好框住包圍盒的距離（框選全部）。 */
  function frameCamera(bbox, options) {
    var opts = options || {};
    var radius = Math.max(0.1, vLen(bbox.size) / 2);
    var fov = num(opts.fov, 50);
    var distance = radius / Math.tan(deg2rad(fov) / 2) *
      num(opts.padding, 1.25);
    return orbitCamera(Object.assign({}, opts, {
      target: bbox.center,
      distance: distance
    }));
  }

  /* ---------------- 光照與著色 ---------------- */

  var LIGHT_PRESETS = [
    { id: 'studio', name: '攝影棚', direction: [-0.5, -1, -0.35],
      color: '#ffffff', intensity: 1.0, ambient: 0.32 },
    { id: 'sunset', name: '夕陽', direction: [-1, -0.28, -0.2],
      color: '#ffb37a', intensity: 1.15, ambient: 0.22 },
    { id: 'overcast', name: '陰天', direction: [-0.2, -1, -0.1],
      color: '#dfe8f2', intensity: 0.65, ambient: 0.55 },
    { id: 'moonlight', name: '月光', direction: [0.4, -1, -0.5],
      color: '#9db8e8', intensity: 0.55, ambient: 0.16 },
    { id: 'dramatic', name: '戲劇側光', direction: [-1, -0.35, 0.15],
      color: '#fff2dd', intensity: 1.35, ambient: 0.1 }
  ];

  function getLightPreset(id) {
    for (var i = 0; i < LIGHT_PRESETS.length; i++) {
      if (LIGHT_PRESETS[i].id === id) return deepClone(LIGHT_PRESETS[i]);
    }
    return deepClone(LIGHT_PRESETS[0]);
  }

  /* Lambert 漫反射 + Blinn-Phong 高光 + 環境光 + 自發光。
     normal / lightDir（指向光源）/ viewDir（指向相機）皆為單位向量。
     options: {lightColor, intensity, ambient, ambientColor}
     回傳 [r, g, b]，各 0..1。 */
  function shadeFace(normal, lightDir, material, viewDir, options) {
    var opts = options || {};
    var mat = normalizeMaterial(material);
    var base = hexToRgb(mat.color);
    var emissive = hexToRgb(mat.emissive);
    var n = vNormalize(vec3(normal));
    var l = vNormalize(vec3(lightDir || [-0.5, 1, 0.35]));
    var lightColor = hexToRgb(opts.lightColor || '#ffffff');
    var intensity = num(opts.intensity, 1);
    var ambientAmount = num(opts.ambient, 0.3);
    var ambientColor = hexToRgb(opts.ambientColor || '#ffffff');
    var diffuse = Math.max(0, vDot(n, l));
    var specular = 0;
    if (viewDir) {
      var v = vNormalize(vec3(viewDir));
      var half = vNormalize(vAdd(l, v));
      var shininess = lerp(4, 220, 1 - mat.roughness);
      var specStrength = lerp(0.04, 0.9, Math.max(
        mat.metalness, (1 - mat.roughness) * 0.55));
      specular = Math.pow(Math.max(0, vDot(n, half)), shininess) *
        specStrength * diffuse;
    }
    /* 金屬的高光帶有本體色， dielectric 高光偏白。 */
    var specColor = mixColor([1, 1, 1], base, mat.metalness);
    var result = [0, 1, 2].map(function (channel) {
      var ambientTerm = base[channel] * ambientColor[channel] * ambientAmount;
      var diffuseTerm = base[channel] * lightColor[channel] *
        diffuse * intensity;
      var specularTerm = specColor[channel] * lightColor[channel] *
        specular * intensity;
      return clamp01(ambientTerm + diffuseTerm + specularTerm +
        emissive[channel]);
    });
    return result;
  }

  /* 半球光：依 法線 y 在天光色與地面色之間混合。 */
  function shadeHemisphere(normal, material, options) {
    var opts = options || {};
    var mat = normalizeMaterial(material);
    var base = hexToRgb(mat.color);
    var sky = hexToRgb(opts.skyColor || '#bfd9ea');
    var ground = hexToRgb(opts.groundColor || '#6b5a44');
    var t = clamp01(vNormalize(vec3(normal))[1] * 0.5 + 0.5);
    var ambient = mixColor(ground, sky, t);
    var intensity = num(opts.intensity, 0.85);
    return [0, 1, 2].map(function (channel) {
      return clamp01(base[channel] * ambient[channel] * intensity +
        hexToRgb(mat.emissive)[channel]);
    });
  }

  function applyFog(rgb, distance, options) {
    var opts = options || {};
    var fogColor = hexToRgb(opts.fogColor || '#cfd8e0');
    var near = num(opts.fogNear, 12);
    var far = Math.max(near + 0.01, num(opts.fogFar, 60));
    var t = smoothstep(near, far, distance);
    return mixColor(rgb, fogColor, t);
  }

  /* 軟體渲染清單：把場景 / 網格轉成已排序（遠到近）的
     螢幕多邊形，UI 只需逐一填色即可畫出 3D 預覽。
     options: {lightDirection（指向光源）, lightColor, intensity,
               ambient, cullBackfaces, selectedIds, wireframe} */
  function buildRenderList(sceneOrMesh, camera, width, height, options) {
    var opts = options || {};
    var meshes = isScene(sceneOrMesh)
      ? sceneOrMesh.objects.filter(function (o) { return o.visible !== false; })
      : [sceneOrMesh];
    var lightDir = vNormalize(vec3(opts.lightDirection || [-0.5, 1, 0.35]));
    var polygons = [];
    meshes.forEach(function (mesh) {
      var verts = worldVertices(mesh);
      var projected = verts.map(function (v) {
        return projectPoint(v, camera, width, height);
      });
      triangulateWithFaceMap(mesh, verts).forEach(function (entry) {
        var tri = entry.indices;
        if (projected[tri[0]].behind ||
            projected[tri[1]].behind ||
            projected[tri[2]].behind) return;
        var normal = triangleNormal(
          verts[tri[0]], verts[tri[1]], verts[tri[2]]);
        var centroid = vScale(vAdd(vAdd(
          verts[tri[0]], verts[tri[1]]), verts[tri[2]]), 1 / 3);
        var viewDir = vNormalize(vSub(camera.eye, centroid));
        if (opts.cullBackfaces !== false && vDot(normal, viewDir) <= 0) {
          return;
        }
        var material = resolveFaceMaterial(mesh, entry.faceIndex);
        var rgb = opts.flatColor
          ? hexToRgb(material.color)
          : shadeFace(normal, lightDir, material, viewDir, opts);
        if (opts.fog) {
          rgb = applyFog(rgb, vDist(centroid, camera.eye), opts);
        }
        var selected = opts.selectedIds &&
          opts.selectedIds.indexOf(mesh.id) >= 0;
        polygons.push({
          points: tri.map(function (idx) {
            return [projected[idx].x, projected[idx].y];
          }),
          depth: (projected[tri[0]].distance +
            projected[tri[1]].distance +
            projected[tri[2]].distance) / 3,
          color: rgb,
          cssColor: rgbToCss(rgb),
          normal: normal,
          centroid: centroid,
          faceIndex: entry.faceIndex,
          objectId: mesh.id || null,
          objectName: mesh.name,
          selected: !!selected,
          material: material
        });
      });
    });
    polygons.sort(function (a, b) { return b.depth - a.depth; });
    return polygons;
  }

  /* 線框邊清單（螢幕座標），疊加在填色多邊形上用。 */
  function buildWireframe(mesh, camera, width, height) {
    var verts = worldVertices(mesh);
    var projected = verts.map(function (v) {
      return projectPoint(v, camera, width, height);
    });
    return buildEdges(mesh)
      .filter(function (edge) {
        return !projected[edge.a].behind && !projected[edge.b].behind;
      })
      .map(function (edge) {
        return {
          a: [projected[edge.a].x, projected[edge.a].y],
          b: [projected[edge.b].x, projected[edge.b].y],
          depth: (projected[edge.a].distance +
            projected[edge.b].distance) / 2
        };
      });
  }

  /* 地面格線線段（世界座標），UI 投影後繪製。 */
  function gridLines(size, divisions) {
    var extent = positive(size, 10) / 2;
    var div = Math.max(1, Math.round(num(divisions, 10)));
    var lines = [];
    for (var i = 0; i <= div; i++) {
      var coord = -extent + (i / div) * extent * 2;
      lines.push({ a: [coord, 0, -extent], b: [coord, 0, extent],
        major: i === div / 2 });
      lines.push({ a: [-extent, 0, coord], b: [extent, 0, coord],
        major: i === div / 2 });
    }
    return lines;
  }

  /* 座標軸線段（X 紅、Y 綠、Z 藍，慣例配色）。 */
  function axisLines(length) {
    var len = positive(length, 1.5);
    return [
      { axis: 'x', color: '#e5484d', a: [0, 0, 0], b: [len, 0, 0] },
      { axis: 'y', color: '#46a758', a: [0, 0, 0], b: [0, len, 0] },
      { axis: 'z', color: '#3e7bfa', a: [0, 0, 0], b: [0, 0, len] }
    ];
  }

  /* ---------------- 場景 ---------------- */

  function createScene(options) {
    var opts = options || {};
    return {
      type: 'kavalan-scene',
      version: 1,
      id: opts.id || nextId('scene'),
      name: opts.name || '未命名場景',
      objects: [],
      background: opts.background || '#1a1d23',
      groundVisible: opts.groundVisible !== false,
      light: opts.light || getLightPreset('studio'),
      camera: opts.camera || {
        azimuthDeg: 35, elevationDeg: 24, distance: 9,
        target: [0, 0.6, 0], fov: 50
      }
    };
  }

  function isScene(value) {
    return !!value && typeof value === 'object' &&
      Array.isArray(value.objects);
  }

  function addObject(scene, mesh, options) {
    var opts = options || {};
    var object = opts.clone === false ? mesh : cloneMesh(mesh);
    if (!object.id || scene.objects.some(function (o) {
      return o.id === object.id;
    })) {
      object.id = nextId('obj');
    }
    if (opts.name) object.name = opts.name;
    if (opts.position) {
      object.transform = normalizeTransform(object.transform);
      object.transform.position = vec3(opts.position);
    }
    if (opts.rotation) {
      object.transform = normalizeTransform(object.transform);
      object.transform.rotation = vec3(opts.rotation);
    }
    if (opts.scale !== undefined) {
      object.transform = normalizeTransform(object.transform);
      object.transform.scale = Array.isArray(opts.scale)
        ? vec3(opts.scale) : [opts.scale, opts.scale, opts.scale];
    }
    if (opts.material) object.material = normalizeMaterial(opts.material);
    scene.objects.push(object);
    return object;
  }

  function getObject(scene, idOrName) {
    for (var i = 0; i < scene.objects.length; i++) {
      if (scene.objects[i].id === idOrName ||
          scene.objects[i].name === idOrName) {
        return scene.objects[i];
      }
    }
    return null;
  }

  function removeObject(scene, idOrName) {
    var index = -1;
    for (var i = 0; i < scene.objects.length; i++) {
      if (scene.objects[i].id === idOrName ||
          scene.objects[i].name === idOrName) {
        index = i;
        break;
      }
    }
    if (index < 0) return null;
    return scene.objects.splice(index, 1)[0];
  }

  function duplicateObject(scene, idOrName, offset) {
    var source = getObject(scene, idOrName);
    if (!source) return null;
    var copy = cloneMesh(source);
    copy.id = nextId('obj');
    copy.name = source.name + ' 複本';
    copy.transform.position = vAdd(
      copy.transform.position, vec3(offset || [0.6, 0, 0.6]));
    scene.objects.push(copy);
    return copy;
  }

  function renameObject(scene, idOrName, newName) {
    var object = getObject(scene, idOrName);
    if (object) object.name = String(newName);
    return object;
  }

  function setObjectVisible(scene, idOrName, visible) {
    var object = getObject(scene, idOrName);
    if (object) object.visible = visible !== false;
    return object;
  }

  function moveObjectInScene(scene, idOrName, direction) {
    var index = scene.objects.findIndex(function (o) {
      return o.id === idOrName || o.name === idOrName;
    });
    if (index < 0) return false;
    var target = clamp(index + (direction > 0 ? 1 : -1),
      0, scene.objects.length - 1);
    var item = scene.objects.splice(index, 1)[0];
    scene.objects.splice(target, 0, item);
    return true;
  }

  function clearScene(scene) {
    var removed = scene.objects.length;
    scene.objects = [];
    return removed;
  }

  function sceneBounds(scene) {
    var result = null;
    scene.objects.forEach(function (object) {
      if (object.visible === false) return;
      var bbox = boundingBox(worldVertices(object));
      result = result ? bboxUnion(result, bbox) : bbox;
    });
    return result || {
      min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0], center: [0, 0, 0]
    };
  }

  function sceneStats(scene) {
    var vertexCount = 0;
    var faceCount = 0;
    var triangleCount = 0;
    var surfaceArea = 0;
    var volume = 0;
    var visibleCount = 0;
    scene.objects.forEach(function (object) {
      var stats = meshStats(object);
      vertexCount += stats.vertexCount;
      faceCount += stats.faceCount;
      triangleCount += stats.triangleCount;
      surfaceArea += stats.surfaceArea;
      volume += stats.absVolume;
      if (object.visible !== false) visibleCount += 1;
    });
    return {
      name: scene.name,
      objectCount: scene.objects.length,
      visibleObjectCount: visibleCount,
      vertexCount: vertexCount,
      faceCount: faceCount,
      triangleCount: triangleCount,
      surfaceArea: surfaceArea,
      totalAbsVolume: volume,
      bbox: sceneBounds(scene)
    };
  }

  function raycastScene(scene, origin, direction, options) {
    var best = null;
    scene.objects.forEach(function (object) {
      if (object.visible === false) return;
      /* 先以包圍盒粗篩，省下大場景的逐三角形成本。 */
      var bbox = boundingBox(worldVertices(object));
      if (!rayBox(origin, direction, bbox)) return;
      var hit = raycastMesh(object, origin, direction, options);
      if (hit && (!best || hit.distance < best.distance)) best = hit;
    });
    return best;
  }

  /* 把整個場景合併成單一網格（匯出 / 雕刻用）。 */
  function flattenScene(scene, options) {
    var opts = options || {};
    var objects = scene.objects.filter(function (o) {
      return opts.includeHidden || o.visible !== false;
    });
    var merged = mergeMeshes(objects);
    merged.name = scene.name;
    return merged;
  }

  /* ---------------- 序列化 ---------------- */

  function serializeMesh(mesh) {
    var data = {
      id: mesh.id,
      name: mesh.name,
      vertices: mesh.vertices.map(function (v) {
        return [roundTo(v[0]), roundTo(v[1]), roundTo(v[2])];
      }),
      faces: mesh.faces.map(function (f) { return f.slice(); }),
      material: normalizeMaterial(mesh.material),
      transform: normalizeTransform(mesh.transform),
      visible: mesh.visible !== false
    };
    if (mesh.faceMaterials) {
      data.faceMaterials = mesh.faceMaterials.map(function (m) {
        return m ? normalizeMaterial(m) : null;
      });
    }
    if (mesh.uvs) {
      data.uvs = mesh.uvs.map(function (uv) {
        return [roundTo(uv[0]), roundTo(uv[1])];
      });
    }
    if (mesh.userData) data.userData = deepClone(mesh.userData);
    return data;
  }

  function deserializeMesh(data) {
    if (!data || typeof data !== 'object') {
      throw new Error('網格資料格式錯誤');
    }
    return createMesh({
      id: data.id,
      name: data.name,
      vertices: data.vertices,
      faces: data.faces,
      material: data.material,
      transform: data.transform,
      visible: data.visible,
      faceMaterials: data.faceMaterials,
      uvs: data.uvs,
      userData: data.userData
    });
  }

  function serializeScene(scene) {
    return JSON.stringify({
      type: 'kavalan-scene',
      version: 1,
      name: scene.name,
      background: scene.background,
      groundVisible: scene.groundVisible !== false,
      light: scene.light || null,
      camera: scene.camera || null,
      objects: scene.objects.map(serializeMesh)
    }, null, 2);
  }

  function deserializeScene(text) {
    var data = typeof text === 'string' ? JSON.parse(text) : text;
    if (!data || !Array.isArray(data.objects)) {
      throw new Error('場景資料格式錯誤：缺少 objects 陣列');
    }
    var scene = createScene({
      name: data.name,
      background: data.background,
      groundVisible: data.groundVisible,
      light: data.light || undefined,
      camera: data.camera || undefined
    });
    data.objects.forEach(function (objectData) {
      scene.objects.push(deserializeMesh(objectData));
    });
    return scene;
  }

  /* ---------------- VFS 存取（guarded） ----------------
     優先 KOS.fs（read / write / mkdir），其次 pro.shared 提供的
     檔案介面；兩者皆無時回報 {ok:false} 而非丟例外，
     讓 Node vm 測試與 UI 都能優雅處理。 */

  function vfsAvailable() {
    return !!(KOS.fs && typeof KOS.fs.write === 'function' &&
      typeof KOS.fs.read === 'function') ||
      !!(shared && typeof shared.writeFile === 'function');
  }

  function ensureParentDir(path) {
    if (!KOS.fs || typeof KOS.fs.mkdir !== 'function') return;
    var slash = path.lastIndexOf('/');
    if (slash <= 0) return;
    var dir = path.slice(0, slash);
    try {
      if (typeof KOS.fs.exists !== 'function' || !KOS.fs.exists(dir)) {
        KOS.fs.mkdir(dir, true);
      }
    } catch (e) { /* 目錄已存在或權限問題，交給寫入時回報 */ }
  }

  function saveTextToVFS(path, text) {
    try {
      if (KOS.fs && typeof KOS.fs.write === 'function') {
        ensureParentDir(path);
        KOS.fs.write(path, text);
        return { ok: true, path: path, bytes: text.length };
      }
      if (shared && typeof shared.writeFile === 'function') {
        shared.writeFile(path, text);
        return { ok: true, path: path, bytes: text.length };
      }
      return { ok: false, path: path, error: 'VFS 未連接（KOS.fs 不存在）' };
    } catch (e) {
      return { ok: false, path: path, error: String(e && e.message || e) };
    }
  }

  function loadTextFromVFS(path) {
    try {
      if (KOS.fs && typeof KOS.fs.read === 'function') {
        return { ok: true, path: path, text: KOS.fs.read(path) };
      }
      if (shared && typeof shared.readFile === 'function') {
        return { ok: true, path: path, text: shared.readFile(path) };
      }
      return { ok: false, path: path, error: 'VFS 未連接（KOS.fs 不存在）' };
    } catch (e) {
      return { ok: false, path: path, error: String(e && e.message || e) };
    }
  }

  function saveSceneToVFS(scene, path) {
    return saveTextToVFS(
      path || '/home/user/models/scene.kvscene.json',
      serializeScene(scene));
  }

  function loadSceneFromVFS(path) {
    var result = loadTextFromVFS(path);
    if (!result.ok) return result;
    try {
      return { ok: true, path: path, scene: deserializeScene(result.text) };
    } catch (e) {
      return { ok: false, path: path, error: String(e && e.message || e) };
    }
  }

  function saveMeshToVFS(mesh, path) {
    var target = path || '/home/user/models/model.obj';
    var text = /\.stl$/i.test(target)
      ? exportSTL(mesh)
      : /\.json$/i.test(target)
        ? JSON.stringify(serializeMesh(mesh), null, 2)
        : exportOBJ(mesh);
    return saveTextToVFS(target, text);
  }

  function loadMeshFromVFS(path) {
    var result = loadTextFromVFS(path);
    if (!result.ok) return result;
    try {
      var mesh;
      if (/\.stl$/i.test(path)) mesh = importSTL(result.text);
      else if (/\.json$/i.test(path)) {
        mesh = deserializeMesh(JSON.parse(result.text));
      } else mesh = importOBJ(result.text);
      return { ok: true, path: path, mesh: mesh };
    } catch (e) {
      return { ok: false, path: path, error: String(e && e.message || e) };
    }
  }

  /* ---------------- 復原歷史 ---------------- */

  /* 通用快照歷史：push 任意可序列化狀態（場景 JSON / 網格），
     undo / redo 回傳狀態副本。UI 編輯操作前 push 即可。 */
  function createHistory(limit) {
    var maxEntries = Math.max(2, Math.round(num(limit, 50)));
    var undoStack = [];
    var redoStack = [];
    function snapshot(state) {
      return typeof state === 'string' ? state : deepClone(state);
    }
    return {
      push: function (state, label) {
        undoStack.push({ state: snapshot(state), label: label || '' });
        if (undoStack.length > maxEntries) undoStack.shift();
        redoStack = [];
      },
      undo: function (currentState) {
        if (undoStack.length === 0) return null;
        var entry = undoStack.pop();
        if (currentState !== undefined) {
          redoStack.push({ state: snapshot(currentState), label: '' });
        }
        return snapshot(entry.state);
      },
      redo: function (currentState) {
        if (redoStack.length === 0) return null;
        var entry = redoStack.pop();
        if (currentState !== undefined) {
          undoStack.push({ state: snapshot(currentState), label: '' });
        }
        return snapshot(entry.state);
      },
      canUndo: function () { return undoStack.length > 0; },
      canRedo: function () { return redoStack.length > 0; },
      clear: function () { undoStack = []; redoStack = []; },
      labels: function () {
        return undoStack.map(function (entry) { return entry.label; });
      },
      size: function () { return undoStack.length; }
    };
  }

  /* ---------------- 關鍵影格動畫（輕量） ---------------- */

  /* track: [{time, transform}, ...]，sample 依時間插值。
     easing: 'linear' | 'smooth' | 'easeIn' | 'easeOut' */
  function sampleAnimation(track, time, easing) {
    if (!track || track.length === 0) return defaultTransform();
    var sorted = track.slice().sort(function (a, b) {
      return a.time - b.time;
    });
    if (time <= sorted[0].time) {
      return cloneTransform(sorted[0].transform);
    }
    var last = sorted[sorted.length - 1];
    if (time >= last.time) return cloneTransform(last.transform);
    for (var i = 0; i < sorted.length - 1; i++) {
      var a = sorted[i];
      var b = sorted[i + 1];
      if (time >= a.time && time <= b.time) {
        var t = inverseLerp(a.time, b.time, time);
        if (easing === 'smooth') t = smoothstep(0, 1, t);
        else if (easing === 'easeIn') t = t * t;
        else if (easing === 'easeOut') t = 1 - (1 - t) * (1 - t);
        return interpolateTransform(a.transform, b.transform, t);
      }
    }
    return cloneTransform(last.transform);
  }

  function applyAnimationAt(mesh, track, time, easing) {
    var copy = cloneMesh(mesh);
    copy.transform = sampleAnimation(track, time, easing);
    return copy;
  }

  /* 旋轉展示動畫軌：繞 Y 軸轉一圈，UI 預覽轉台用。 */
  function turntableTrack(duration, height) {
    var total = positive(duration, 6);
    var y = num(height, 0);
    var frames = [];
    for (var i = 0; i <= 4; i++) {
      frames.push({
        time: (i / 4) * total,
        transform: {
          position: [0, y, 0],
          rotation: [0, i * 90, 0],
          scale: [1, 1, 1]
        }
      });
    }
    return frames;
  }

  /* ---------------- OBJ 匯出 / 匯入 ---------------- */

  function objSafeName(name) {
    return String(name || 'object').replace(/\s+/g, '_');
  }

  /* 匯出 OBJ：接受單一網格或場景。頂點為世界座標（transform 烘焙），
     逐面材質以 usemtl 分組，附 vn 頂點法線與 vt（若有 UV）。 */
  function exportOBJ(meshOrScene, options) {
    var opts = options || {};
    var meshes = isScene(meshOrScene)
      ? meshOrScene.objects.filter(function (o) {
          return opts.includeHidden || o.visible !== false;
        })
      : [meshOrScene];
    var lines = [
      '# WhiskyBoss Everything Pro Modeler',
      '# 物件數：' + meshes.length
    ];
    if (opts.materialFile) lines.push('mtllib ' + opts.materialFile);
    var vertexOffset = 0;
    meshes.forEach(function (mesh) {
      var verts = worldVertices(mesh);
      var normals = computeVertexNormals(mesh, verts);
      lines.push('');
      lines.push('o ' + objSafeName(mesh.name));
      verts.forEach(function (v) {
        lines.push('v ' + formatNumber(v[0]) + ' ' +
          formatNumber(v[1]) + ' ' + formatNumber(v[2]));
      });
      if (mesh.uvs && mesh.uvs.length === mesh.vertices.length) {
        mesh.uvs.forEach(function (uv) {
          lines.push('vt ' + formatNumber(uv[0]) + ' ' + formatNumber(uv[1]));
        });
      }
      normals.forEach(function (n) {
        lines.push('vn ' + formatNumber(n[0]) + ' ' +
          formatNumber(n[1]) + ' ' + formatNumber(n[2]));
      });
      var hasUv = mesh.uvs && mesh.uvs.length === mesh.vertices.length;
      var currentMaterial = null;
      mesh.faces.forEach(function (face, faceIndex) {
        var material = resolveFaceMaterial(mesh, faceIndex);
        var materialKey = material.id || material.name;
        if (materialKey !== currentMaterial) {
          lines.push('usemtl ' + objSafeName(materialKey));
          currentMaterial = materialKey;
        }
        var refs = face.map(function (idx) {
          var oneBased = vertexOffset + idx + 1;
          return hasUv
            ? oneBased + '/' + oneBased + '/' + oneBased
            : oneBased + '//' + oneBased;
        });
        lines.push('f ' + refs.join(' '));
      });
      vertexOffset += verts.length;
    });
    return lines.join('\n') + '\n';
  }

  /* 產生配套 .mtl 材質檔內容（Kd 漫反射、Ks 高光、Ke 自發光、
     Ns 高光指數由 roughness 推導，d 透明度）。 */
  function exportMTL(meshOrScene) {
    var meshes = isScene(meshOrScene) ? meshOrScene.objects : [meshOrScene];
    var seen = {};
    var lines = ['# WhiskyBoss Everything Pro Modeler 材質'];
    meshes.forEach(function (mesh) {
      mesh.faces.forEach(function (face, faceIndex) {
        var material = resolveFaceMaterial(mesh, faceIndex);
        var key = objSafeName(material.id || material.name);
        if (seen[key]) return;
        seen[key] = true;
        var kd = hexToRgb(material.color);
        var ke = hexToRgb(material.emissive);
        var ksValue = lerp(0.04, 0.9, material.metalness);
        lines.push('');
        lines.push('newmtl ' + key);
        lines.push('# ' + material.name);
        lines.push('Kd ' + kd.map(function (c) {
          return formatNumber(c);
        }).join(' '));
        lines.push('Ks ' + [ksValue, ksValue, ksValue].map(function (c) {
          return formatNumber(c);
        }).join(' '));
        lines.push('Ke ' + ke.map(function (c) {
          return formatNumber(c);
        }).join(' '));
        lines.push('Ns ' + formatNumber(
          lerp(8, 400, 1 - material.roughness), 1));
        lines.push('d ' + formatNumber(material.opacity));
        lines.push('illum 2');
      });
    });
    return lines.join('\n') + '\n';
  }

  /* 解析 OBJ：支援 v / vt / vn / f（含 v/vt/vn 與負索引）、
     o / g 物件名、usemtl 材質名（對應預設材質或建立自訂）。
     vt / vn 內容優雅忽略（UV 會保留，法線重新計算）。
     回傳單一網格（多物件自動合併，逐面材質保留）。 */
  function importOBJ(text, options) {
    var scene = importOBJScene(text, options);
    if (scene.objects.length === 1) return scene.objects[0];
    var merged = flattenScene(scene, { includeHidden: true });
    merged.name = (options && options.name) || '匯入的 OBJ';
    return merged;
  }

  function importOBJScene(text, options) {
    var opts = options || {};
    var scene = createScene({ name: opts.name || '匯入的 OBJ 場景' });
    var allVertices = [];
    var allUvs = [];
    var current = null;
    var currentMaterial = null;
    function startObject(name) {
      current = {
        name: name || ('物件 ' + (scene.objects.length + 1)),
        faces: [],
        faceMaterials: [],
        usedVertices: {},
        uvByVertex: {}
      };
      return current;
    }
    function finishObject() {
      if (!current || current.faces.length === 0) return;
      var remap = {};
      var vertices = [];
      var uvs = [];
      var hasUv = false;
      Object.keys(current.usedVertices).map(Number)
        .sort(function (a, b) { return a - b; })
        .forEach(function (globalIndex) {
          remap[globalIndex] = vertices.length;
          vertices.push(vClone(allVertices[globalIndex]));
          var uv = current.uvByVertex[globalIndex];
          if (uv) hasUv = true;
          uvs.push(uv ? uv.slice() : [0, 0]);
        });
      var mesh = createMesh({
        name: current.name,
        vertices: vertices,
        faces: current.faces.map(function (face) {
          return face.map(function (idx) { return remap[idx]; });
        }),
        faceMaterials: current.faceMaterials
      });
      if (hasUv) mesh.uvs = uvs;
      scene.objects.push(mesh);
    }
    function resolveIndex(token, count) {
      var value = parseInt(token, 10);
      if (!isFinite(value) || value === 0) return -1;
      return value > 0 ? value - 1 : count + value;
    }
    startObject(opts.name || '匯入的物件');
    String(text || '').split(/\r?\n/).forEach(function (rawLine) {
      var line = rawLine.trim();
      if (!line || line.charAt(0) === '#') return;
      var parts = line.split(/\s+/);
      var keyword = parts[0];
      if (keyword === 'v') {
        allVertices.push([
          num(parseFloat(parts[1]), 0),
          num(parseFloat(parts[2]), 0),
          num(parseFloat(parts[3]), 0)
        ]);
      } else if (keyword === 'vt') {
        allUvs.push([
          num(parseFloat(parts[1]), 0),
          num(parseFloat(parts[2]), 0)
        ]);
      } else if (keyword === 'vn' || keyword === 'mtllib' ||
                 keyword === 's' || keyword === 'l' || keyword === 'p') {
        /* 法線 / 材質庫 / 平滑群組 / 線 / 點：優雅忽略。 */
      } else if (keyword === 'o' || keyword === 'g') {
        var groupName = parts.slice(1).join(' ');
        if (current && current.faces.length > 0) {
          finishObject();
          startObject(groupName);
        } else if (current) {
          current.name = groupName || current.name;
        }
      } else if (keyword === 'usemtl') {
        var materialName = parts.slice(1).join(' ');
        currentMaterial = getMaterialPreset(materialName) || {
          name: materialName,
          color: '#c8ccd2',
          roughness: 0.6,
          metalness: 0,
          emissive: '#000000'
        };
      } else if (keyword === 'f') {
        var face = [];
        for (var i = 1; i < parts.length; i++) {
          var segments = parts[i].split('/');
          var vertexIndex = resolveIndex(segments[0], allVertices.length);
          if (vertexIndex < 0 || vertexIndex >= allVertices.length) continue;
          face.push(vertexIndex);
          current.usedVertices[vertexIndex] = true;
          if (segments[1]) {
            var uvIndex = resolveIndex(segments[1], allUvs.length);
            if (uvIndex >= 0 && uvIndex < allUvs.length) {
              current.uvByVertex[vertexIndex] = allUvs[uvIndex];
            }
          }
        }
        if (face.length >= 3) {
          current.faces.push(face);
          current.faceMaterials.push(
            currentMaterial ? normalizeMaterial(currentMaterial) : null);
        }
      }
    });
    finishObject();
    if (scene.objects.length === 0) {
      throw new Error('OBJ 檔案中找不到任何面');
    }
    return scene;
  }

  /* ---------------- STL / PLY ---------------- */

  /* ASCII STL 匯出（三角化 + 面法線），3D 列印常用格式。 */
  function exportSTL(meshOrScene, options) {
    var opts = options || {};
    var meshes = isScene(meshOrScene)
      ? meshOrScene.objects.filter(function (o) {
          return opts.includeHidden || o.visible !== false;
        })
      : [meshOrScene];
    var name = isScene(meshOrScene) ? meshOrScene.name : meshOrScene.name;
    var lines = ['solid ' + objSafeName(name)];
    meshes.forEach(function (mesh) {
      var verts = worldVertices(mesh);
      triangulate(mesh, verts).forEach(function (tri) {
        var a = verts[tri[0]];
        var b = verts[tri[1]];
        var c = verts[tri[2]];
        var normal = triangleNormal(a, b, c);
        lines.push('  facet normal ' +
          normal.map(function (v) { return formatNumber(v, 6); }).join(' '));
        lines.push('    outer loop');
        [a, b, c].forEach(function (v) {
          lines.push('      vertex ' +
            v.map(function (coord) {
              return formatNumber(coord, 6);
            }).join(' '));
        });
        lines.push('    endloop');
        lines.push('  endfacet');
      });
    });
    lines.push('endsolid ' + objSafeName(name));
    return lines.join('\n') + '\n';
  }

  /* ASCII STL 匯入：逐 facet 讀頂點後焊接重複頂點。 */
  function importSTL(text, options) {
    var vertices = [];
    var faces = [];
    var pending = [];
    var name = (options && options.name) || '匯入的 STL';
    String(text || '').split(/\r?\n/).forEach(function (rawLine) {
      var line = rawLine.trim();
      if (line.indexOf('solid ') === 0 && vertices.length === 0) {
        var solidName = line.slice(6).trim();
        if (solidName) name = solidName;
      }
      if (line.indexOf('vertex ') === 0) {
        var parts = line.split(/\s+/);
        pending.push(vertices.length);
        vertices.push([
          num(parseFloat(parts[1]), 0),
          num(parseFloat(parts[2]), 0),
          num(parseFloat(parts[3]), 0)
        ]);
        if (pending.length === 3) {
          faces.push(pending);
          pending = [];
        }
      }
    });
    if (faces.length === 0) {
      throw new Error('STL 檔案中找不到任何三角形（僅支援 ASCII STL）');
    }
    var mesh = createMesh({
      name: name,
      vertices: vertices,
      faces: faces
    });
    return repairMesh(mesh, { eps: 1e-7 });
  }

  /* ASCII PLY 匯出（頂點色由逐面材質近似為逐頂點平均）。 */
  function exportPLY(mesh) {
    var verts = worldVertices(mesh);
    var triangles = triangulate(mesh, verts);
    var vertexColors = verts.map(function () { return [0, 0, 0, 0]; });
    triangulateWithFaceMap(mesh, verts).forEach(function (entry) {
      var rgb = hexToRgb(resolveFaceMaterial(mesh, entry.faceIndex).color);
      entry.indices.forEach(function (idx) {
        vertexColors[idx][0] += rgb[0];
        vertexColors[idx][1] += rgb[1];
        vertexColors[idx][2] += rgb[2];
        vertexColors[idx][3] += 1;
      });
    });
    var lines = [
      'ply',
      'format ascii 1.0',
      'comment WhiskyBoss Everything Pro Modeler',
      'element vertex ' + verts.length,
      'property float x',
      'property float y',
      'property float z',
      'property uchar red',
      'property uchar green',
      'property uchar blue',
      'element face ' + triangles.length,
      'property list uchar int vertex_indices',
      'end_header'
    ];
    verts.forEach(function (v, i) {
      var accum = vertexColors[i];
      var count = Math.max(1, accum[3]);
      var rgb = [0, 1, 2].map(function (channel) {
        return Math.round(clamp01(accum[channel] / count) * 255);
      });
      lines.push(
        formatNumber(v[0], 6) + ' ' + formatNumber(v[1], 6) + ' ' +
        formatNumber(v[2], 6) + ' ' + rgb.join(' '));
    });
    triangles.forEach(function (tri) {
      lines.push('3 ' + tri.join(' '));
    });
    return lines.join('\n') + '\n';
  }

  /* 依副檔名選擇匯出格式，回傳 {filename, mime, text}。 */
  function exportMeshFile(meshOrScene, format) {
    var fmt = String(format || 'obj').toLowerCase();
    var baseName = objSafeName(
      isScene(meshOrScene) ? meshOrScene.name : meshOrScene.name);
    if (fmt === 'stl') {
      return {
        filename: baseName + '.stl',
        mime: 'model/stl',
        text: exportSTL(meshOrScene)
      };
    }
    if (fmt === 'ply') {
      var mesh = isScene(meshOrScene)
        ? flattenScene(meshOrScene) : meshOrScene;
      return {
        filename: baseName + '.ply',
        mime: 'application/octet-stream',
        text: exportPLY(mesh)
      };
    }
    if (fmt === 'json' || fmt === 'kvscene') {
      return {
        filename: baseName + '.kvscene.json',
        mime: 'application/json',
        text: isScene(meshOrScene)
          ? serializeScene(meshOrScene)
          : JSON.stringify(serializeMesh(meshOrScene), null, 2)
      };
    }
    return {
      filename: baseName + '.obj',
      mime: 'text/plain',
      text: exportOBJ(meshOrScene, { materialFile: baseName + '.mtl' }),
      materialFilename: baseName + '.mtl',
      materialText: exportMTL(meshOrScene)
    };
  }

  function importMeshFile(filename, text) {
    var lower = String(filename || '').toLowerCase();
    if (/\.stl$/.test(lower)) return importSTL(text);
    if (/\.json$/.test(lower)) {
      var data = JSON.parse(text);
      if (data && Array.isArray(data.objects)) {
        return flattenScene(deserializeScene(data),
          { includeHidden: true });
      }
      return deserializeMesh(data);
    }
    return importOBJ(text);
  }

  /* ---------------- 示範場景 ---------------- */

  /* 預設展示場景：多種形體 + 材質 + 地面，開啟建模器即可見。 */
  function demoScene() {
    var scene = createScene({ name: '示範場景' });
    var ground = plane(14, 14, 14, 14, { name: '地面' });
    addObject(scene, ground, {
      position: [0, 0, 0],
      material: getMaterialPreset('concrete')
    });
    var cube = box(1.1, 1.1, 1.1, { name: '緋紅立方體' });
    addObject(scene, cube, {
      position: [-2.4, 0.55, 0.4],
      rotation: [0, 24, 0],
      material: getMaterialPreset('crimson')
    });
    var ball = sphere(0.65, 32, 22, { name: '拋光金球' });
    addObject(scene, ball, {
      position: [-0.7, 0.65, -0.5],
      material: getMaterialPreset('polished-gold')
    });
    var donut = torus(0.62, 0.24, 40, 20, { name: '玫瑰粉甜甜圈' });
    addObject(scene, donut, {
      position: [1.1, 0.24, 0.7],
      material: getMaterialPreset('rose-pink')
    });
    var coneMesh = cone(0.55, 1.5, 32, { name: '海洋藍圓錐' });
    addObject(scene, coneMesh, {
      position: [2.6, 0.75, -0.4],
      material: getMaterialPreset('ocean-blue')
    });
    var capsule = capsuleLite(0.34, 0.8, 24, { name: '翡翠膠囊' });
    addObject(scene, capsule, {
      position: [0.2, 0.74, 1.9],
      rotation: [0, 0, 18],
      material: getMaterialPreset('jade')
    });
    var vase = createLathePreset('vase', 40);
    addObject(scene, vase, {
      position: [-2.2, 0, -1.9],
      material: getMaterialPreset('ceramic-glaze')
    });
    var starMesh = star(5, 0.62, 0.28, 0.22, { name: '向日葵黃星星' });
    addObject(scene, starMesh, {
      position: [2.3, 0.85, 1.8],
      rotation: [0, -18, 0],
      material: getMaterialPreset('sun-yellow')
    });
    var gearMesh = gear(12, 0.62, 0.28, { name: '鑄鐵齒輪' });
    addObject(scene, gearMesh, {
      position: [-0.4, 0.72, -2.3],
      rotation: [90, 0, 0],
      material: getMaterialPreset('cast-iron')
    });
    var ico = icosphere(0.55, 2, { name: '霓虹青二十面體球' });
    addObject(scene, ico, {
      position: [3.4, 0.55, 1.1],
      material: getMaterialPreset('neon-cyan')
    });
    return scene;
  }

  /* 形體陳列場景：目錄中每個形體各一份排成格狀（教學 / 測試用）。 */
  function primitivesGalleryScene() {
    var scene = createScene({ name: '形體陳列' });
    var ground = plane(22, 18, 22, 18, { name: '地面' });
    addObject(scene, ground, {
      material: getMaterialPreset('concrete')
    });
    var materialIds = [
      'crimson', 'ocean-blue', 'forest-green', 'sun-yellow',
      'tangerine', 'violet', 'rose-pink', 'sky-clay'
    ];
    var cols = 5;
    PRIMITIVES.forEach(function (def, index) {
      if (def.id === 'plane' || def.id === 'wallPlane') return;
      var mesh = createPrimitive(def.id, {});
      var stats = meshStats(mesh);
      var col = index % cols;
      var row = Math.floor(index / cols);
      addObject(scene, mesh, {
        position: [
          (col - (cols - 1) / 2) * 2.6,
          -stats.bbox.min[1] + 0.02,
          (row - 2) * 2.8
        ],
        material: getMaterialPreset(
          materialIds[index % materialIds.length])
      });
    });
    return scene;
  }

  /* 小機器人場景：純粹由基本形體組裝，示範組合建模。 */
  function robotScene() {
    var scene = createScene({ name: '小機器人' });
    var ground = plane(12, 12, 12, 12, { name: '地面' });
    addObject(scene, ground, { material: getMaterialPreset('concrete') });
    var body = roundedBox(1.2, 1.4, 0.85, 0.3, 2, { name: '身體' });
    addObject(scene, body, {
      position: [0, 1.25, 0],
      material: getMaterialPreset('brushed-silver')
    });
    var head = roundedBox(0.95, 0.8, 0.8, 0.35, 2, { name: '頭' });
    addObject(scene, head, {
      position: [0, 2.45, 0],
      material: getMaterialPreset('matte-white')
    });
    [-0.22, 0.22].forEach(function (x, i) {
      var eye = sphere(0.11, 20, 14, { name: '眼睛 ' + (i + 1) });
      addObject(scene, eye, {
        position: [x, 2.52, 0.42],
        material: getMaterialPreset('neon-cyan')
      });
    });
    var antennaStem = cylinder(0.035, 0.035, 0.5, 10, { name: '天線桿' });
    addObject(scene, antennaStem, {
      position: [0, 3.05, 0],
      material: getMaterialPreset('cast-iron')
    });
    var antennaBall = sphere(0.12, 20, 14, { name: '天線球' });
    addObject(scene, antennaBall, {
      position: [0, 3.38, 0],
      material: getMaterialPreset('neon-magenta')
    });
    [-1, 1].forEach(function (side) {
      var arm = capsuleLite(0.16, 0.75, 18,
        { name: side < 0 ? '左臂' : '右臂' });
      addObject(scene, arm, {
        position: [side * 0.82, 1.35, 0],
        rotation: [0, 0, side * 14],
        material: getMaterialPreset('ocean-blue')
      });
      var leg = cylinder(0.2, 0.24, 0.55, 18,
        { name: side < 0 ? '左腿' : '右腿' });
      addObject(scene, leg, {
        position: [side * 0.34, 0.28, 0],
        material: getMaterialPreset('charcoal')
      });
      var foot = box(0.44, 0.14, 0.66,
        { name: side < 0 ? '左腳' : '右腳' });
      addObject(scene, foot, {
        position: [side * 0.34, 0.07, 0.08],
        material: getMaterialPreset('crimson')
      });
    });
    var chestLight = disc(0.2, 28, { name: '胸口燈' });
    addObject(scene, chestLight, {
      position: [0, 1.5, 0.44],
      rotation: [90, 0, 0],
      material: getMaterialPreset('warm-lamp')
    });
    var heartMesh = heart(0.028, 0.14, { name: '愛心徽章' });
    addObject(scene, heartMesh, {
      position: [1.7, 0.75, 0.9],
      rotation: [0, -24, 0],
      material: getMaterialPreset('rose-pink')
    });
    return scene;
  }

  /* 雪人場景：球體堆疊 + 圓錐鼻子 + 圓柱帽子。 */
  function snowmanScene() {
    var scene = createScene({ name: '雪人' });
    var ground = plane(14, 14, 14, 14, { name: '雪地' });
    addObject(scene, ground, {
      material: { name: '雪', color: '#eef3f7', roughness: 0.95,
        metalness: 0, emissive: '#000000' }
    });
    var tiers = [
      { radius: 0.95, y: 0.85 },
      { radius: 0.68, y: 2.05 },
      { radius: 0.48, y: 3.0 }
    ];
    tiers.forEach(function (tier, i) {
      var ball = sphere(tier.radius, 32, 22, { name: '雪球 ' + (i + 1) });
      addObject(scene, ball, {
        position: [0, tier.y, 0],
        material: { name: '雪', color: '#f7fafc', roughness: 0.9,
          metalness: 0, emissive: '#000000' }
      });
    });
    var nose = cone(0.09, 0.55, 16, { name: '紅蘿蔔鼻子' });
    addObject(scene, nose, {
      position: [0, 3.0, 0.62],
      rotation: [90, 0, 0],
      material: getMaterialPreset('tangerine')
    });
    [-0.16, 0.16].forEach(function (x, i) {
      var eye = sphere(0.055, 14, 10, { name: '眼睛 ' + (i + 1) });
      addObject(scene, eye, {
        position: [x, 3.16, 0.42],
        material: getMaterialPreset('charcoal')
      });
    });
    var hatBrim = cylinder(0.52, 0.52, 0.06, 32, { name: '帽簷' });
    addObject(scene, hatBrim, {
      position: [0, 3.42, 0],
      rotation: [0, 0, 6],
      material: getMaterialPreset('charcoal')
    });
    var hatTop = cylinder(0.34, 0.36, 0.55, 32, { name: '帽身' });
    addObject(scene, hatTop, {
      position: [0.03, 3.7, 0],
      rotation: [0, 0, 6],
      material: getMaterialPreset('charcoal')
    });
    [-1, 1].forEach(function (side) {
      var armPath = [
        [side * 0.55, 2.25, 0],
        [side * 1.15, 2.55, 0.1],
        [side * 1.55, 2.95, 0.15]
      ];
      var arm = tube(armPath, 0.045, 8,
        { name: side < 0 ? '左樹枝手' : '右樹枝手' });
      addObject(scene, arm, {
        material: getMaterialPreset('walnut-wood')
      });
    });
    return scene;
  }

  var SCENE_PRESETS = [
    { id: 'demo', name: '示範場景', build: demoScene },
    { id: 'robot', name: '小機器人', build: robotScene },
    { id: 'snowman', name: '雪人', build: snowmanScene },
    { id: 'gallery', name: '形體陳列', build: primitivesGalleryScene }
  ];

  function createScenePreset(id) {
    for (var i = 0; i < SCENE_PRESETS.length; i++) {
      if (SCENE_PRESETS[i].id === id) return SCENE_PRESETS[i].build();
    }
    return demoScene();
  }

  /* ---------------- 文字摘要（UI 狀態列 / 報表用） ---------------- */

  function meshSummaryText(mesh) {
    var stats = meshStats(mesh);
    var lines = [
      '名稱：' + mesh.name,
      '頂點：' + stats.vertexCount + '　面：' + stats.faceCount +
        '　三角形：' + stats.triangleCount,
      '尺寸：' + stats.bbox.size.map(function (v) {
        return formatNumber(v, 3);
      }).join(' × '),
      '表面積：' + formatNumber(stats.surfaceArea, 4),
      '體積：' + formatNumber(stats.volume, 4) +
        (stats.closed ? '（封閉）' : '（開放，僅供參考）'),
      '質心：(' + stats.centroid.map(function (v) {
        return formatNumber(v, 3);
      }).join(', ') + ')',
      '材質：' + normalizeMaterial(mesh.material).name
    ];
    if (stats.boundaryEdgeCount > 0) {
      lines.push('邊界邊：' + stats.boundaryEdgeCount);
    }
    if (stats.degenerateFaceCount > 0) {
      lines.push('退化面：' + stats.degenerateFaceCount + '（建議修復）');
    }
    return lines.join('\n');
  }

  function sceneSummaryText(scene) {
    var stats = sceneStats(scene);
    return [
      '場景：' + scene.name,
      '物件：' + stats.objectCount + '（可見 ' +
        stats.visibleObjectCount + '）',
      '頂點：' + stats.vertexCount + '　三角形：' + stats.triangleCount,
      '總表面積：' + formatNumber(stats.surfaceArea, 3),
      '總體積（絕對值）：' + formatNumber(stats.totalAbsVolume, 3)
    ].join('\n');
  }

  /* ---------------- 公開 API ---------------- */

  KOS.pro.modeler = {
    version: '1.0.0',
    /* 基礎數學 */
    clamp: clamp,
    lerp: lerp,
    deg2rad: deg2rad,
    rad2deg: rad2deg,
    makeRng: makeRng,
    vec3: vec3,
    vAdd: vAdd,
    vSub: vSub,
    vScale: vScale,
    vDot: vDot,
    vCross: vCross,
    vLen: vLen,
    vDist: vDist,
    vNormalize: vNormalize,
    vLerp: vLerp,
    vReflect: vReflect,
    vAngleDeg: vAngleDeg,
    vRotateAxis: vRotateAxis,
    matIdentity: matIdentity,
    matMultiply: matMultiply,
    matTranspose: matTranspose,
    matInverse: matInverse,
    matDeterminant: matDeterminant,
    matTranslation: matTranslation,
    matScale: matScale,
    matRotationX: matRotationX,
    matRotationY: matRotationY,
    matRotationZ: matRotationZ,
    matRotationAxis: matRotationAxis,
    matLookAt: matLookAt,
    matPerspective: matPerspective,
    matOrtho: matOrtho,
    transformPoint: transformPoint,
    transformDirection: transformDirection,
    transformNormal: transformNormal,
    hexToRgb: hexToRgb,
    rgbToHex: rgbToHex,
    rgbToCss: rgbToCss,
    mixColor: mixColor,
    hslToRgb: hslToRgb,
    /* 材質 */
    MATERIALS: MATERIALS,
    createMaterial: createMaterial,
    cloneMaterial: cloneMaterial,
    normalizeMaterial: normalizeMaterial,
    getMaterialPreset: getMaterialPreset,
    listMaterials: listMaterials,
    resolveFaceMaterial: resolveFaceMaterial,
    setFaceMaterial: setFaceMaterial,
    paintFaces: paintFaces,
    paintByHeight: paintByHeight,
    /* Transform / 網格核心 */
    defaultTransform: defaultTransform,
    normalizeTransform: normalizeTransform,
    cloneTransform: cloneTransform,
    transformToMatrix: transformToMatrix,
    isIdentityTransform: isIdentityTransform,
    interpolateTransform: interpolateTransform,
    createMesh: createMesh,
    cloneMesh: cloneMesh,
    validateMesh: validateMesh,
    worldMatrix: worldMatrix,
    worldVertices: worldVertices,
    addVertex: addVertex,
    addFace: addFace,
    renameMesh: renameMesh,
    setMeshMaterial: setMeshMaterial,
    setTransform: setTransform,
    setPosition: setPosition,
    setRotation: setRotation,
    setScale: setScale,
    boundingBox: boundingBox,
    /* 基本形體 */
    box: box,
    roundedBox: roundedBox,
    plane: plane,
    wallPlane: wallPlane,
    sphere: sphere,
    ellipsoid: ellipsoid,
    hemisphere: hemisphere,
    cylinder: cylinder,
    cone: cone,
    torus: torus,
    pyramid: pyramid,
    polygonalPyramid: polygonalPyramid,
    prism: prism,
    wedge: wedge,
    capsuleLite: capsuleLite,
    capsule: capsuleLite,
    icosphere: icosphere,
    tetrahedron: tetrahedron,
    octahedron: octahedron,
    disc: disc,
    ring: ring,
    lathe: lathe,
    tube: tube,
    helixTube: helixTube,
    extrudeShape2D: extrudeShape2D,
    signedArea2D: signedArea2D,
    star: star,
    gear: gear,
    heart: heart,
    stairs: stairs,
    arch: arch,
    PRIMITIVES: PRIMITIVES,
    getPrimitiveDef: getPrimitiveDef,
    primitiveDefaults: primitiveDefaults,
    createPrimitive: createPrimitive,
    LATHE_PRESETS: LATHE_PRESETS,
    createLathePreset: createLathePreset,
    SHAPE_PRESETS: SHAPE_PRESETS,
    createShapePreset: createShapePreset,
    /* UV */
    sphericalUV: sphericalUV,
    cylindricalUV: cylindricalUV,
    planarUV: planarUV,
    boxUV: boxUV,
    computeUVs: computeUVs,
    /* 變換與組合 */
    transformMesh: transformMesh,
    translateMesh: translateMesh,
    translate: translateMesh,
    rotateMesh: rotateMesh,
    rotate: rotateMesh,
    rotateMeshAxis: rotateMeshAxis,
    scaleMesh: scaleMesh,
    scale: scaleMesh,
    applyTransform: applyTransform,
    centerMesh: centerMesh,
    normalizeMesh: normalizeMesh,
    alignToGround: alignToGround,
    snapVertices: snapVertices,
    mirrorMesh: mirrorMesh,
    mirror: mirrorMesh,
    mergeMeshes: mergeMeshes,
    arrayCopy: arrayCopy,
    radialArray: radialArray,
    gridArray: gridArray,
    /* 法線 / 三角化 / 統計 */
    computeFaceNormal: computeFaceNormal,
    computeFaceNormals: computeFaceNormals,
    computeVertexNormals: computeVertexNormals,
    faceArea: faceArea,
    faceCentroid: faceCentroid,
    triangleNormal: triangleNormal,
    triangleArea: triangleArea,
    triangulateFace: triangulateFace,
    triangulate: triangulate,
    triangulateWithFaceMap: triangulateWithFaceMap,
    buildEdges: buildEdges,
    boundaryEdges: boundaryEdges,
    nonManifoldEdges: nonManifoldEdges,
    buildAdjacency: buildAdjacency,
    vertexFaces: vertexFaces,
    meshStats: meshStats,
    meshVolume: meshVolume,
    meshSurfaceArea: meshSurfaceArea,
    edgeLengthStats: edgeLengthStats,
    dihedralAngles: dihedralAngles,
    vertexCentroid: vertexCentroid,
    flipNormals: flipNormals,
    ensureOutwardNormals: ensureOutwardNormals,
    weldVertices: weldVertices,
    removeUnusedVertices: removeUnusedVertices,
    removeDegenerateFaces: removeDegenerateFaces,
    repairMesh: repairMesh,
    connectedComponents: connectedComponents,
    splitMesh: splitMesh,
    /* 編輯 */
    subdivide: subdivide,
    subdivideTimes: subdivideTimes,
    extrudeFace: extrudeFace,
    extrudeFaces: extrudeFaces,
    insetFaceLite: insetFaceLite,
    insetFace: insetFaceLite,
    bevelLite: bevelLite,
    bevel: bevelLite,
    smoothMesh: smoothMesh,
    taubinSmooth: taubinSmooth,
    sculpt: sculpt,
    sculptStroke: sculptStroke,
    decimateLite: decimateLite,
    decimate: decimateLite,
    /* 變形器 */
    twistMesh: twistMesh,
    bendMesh: bendMesh,
    taperMesh: taperMesh,
    shearMesh: shearMesh,
    waveMesh: waveMesh,
    spherifyMesh: spherifyMesh,
    noiseDisplace: noiseDisplace,
    terrainDisplace: terrainDisplace,
    /* 選取 */
    verticesInRadius: verticesInRadius,
    facesInRadius: facesInRadius,
    facesByNormalDirection: facesByNormalDirection,
    floodSelectFaces: floodSelectFaces,
    deleteFaces: deleteFaces,
    extractFaces: extractFaces,
    booleanLite: booleanLite,
    BOOLEAN_SUPPORTED: false,
    bboxOverlap: bboxOverlap,
    bboxUnion: bboxUnion,
    bboxIntersection: bboxIntersection,
    pointInBBox: pointInBBox,
    /* 揀選 / 相機 / 著色 */
    rayTriangle: rayTriangle,
    raycastMesh: raycastMesh,
    raycastMeshAll: raycastMeshAll,
    raycastScene: raycastScene,
    raySphere: raySphere,
    rayPlane: rayPlane,
    rayBox: rayBox,
    pointInMesh: pointInMesh,
    makeCamera: makeCamera,
    orbitCamera: orbitCamera,
    projectPoint: projectPoint,
    projectVertices: projectVertices,
    screenRay: screenRay,
    frameCamera: frameCamera,
    LIGHT_PRESETS: LIGHT_PRESETS,
    getLightPreset: getLightPreset,
    shadeFace: shadeFace,
    shadeHemisphere: shadeHemisphere,
    applyFog: applyFog,
    buildRenderList: buildRenderList,
    buildWireframe: buildWireframe,
    gridLines: gridLines,
    axisLines: axisLines,
    /* 場景 */
    createScene: createScene,
    isScene: isScene,
    addObject: addObject,
    getObject: getObject,
    removeObject: removeObject,
    duplicateObject: duplicateObject,
    renameObject: renameObject,
    setObjectVisible: setObjectVisible,
    moveObjectInScene: moveObjectInScene,
    clearScene: clearScene,
    sceneBounds: sceneBounds,
    sceneStats: sceneStats,
    flattenScene: flattenScene,
    serializeMesh: serializeMesh,
    deserializeMesh: deserializeMesh,
    serializeScene: serializeScene,
    deserializeScene: deserializeScene,
    /* VFS */
    vfsAvailable: vfsAvailable,
    saveTextToVFS: saveTextToVFS,
    loadTextFromVFS: loadTextFromVFS,
    saveSceneToVFS: saveSceneToVFS,
    loadSceneFromVFS: loadSceneFromVFS,
    saveMeshToVFS: saveMeshToVFS,
    loadMeshFromVFS: loadMeshFromVFS,
    /* 歷史 / 動畫 */
    createHistory: createHistory,
    sampleAnimation: sampleAnimation,
    applyAnimationAt: applyAnimationAt,
    turntableTrack: turntableTrack,
    /* 檔案格式 */
    exportOBJ: exportOBJ,
    exportMTL: exportMTL,
    importOBJ: importOBJ,
    importOBJScene: importOBJScene,
    exportSTL: exportSTL,
    importSTL: importSTL,
    exportPLY: exportPLY,
    exportMeshFile: exportMeshFile,
    importMeshFile: importMeshFile,
    /* 示範 */
    demoScene: demoScene,
    primitivesGalleryScene: primitivesGalleryScene,
    robotScene: robotScene,
    snowmanScene: snowmanScene,
    SCENE_PRESETS: SCENE_PRESETS,
    createScenePreset: createScenePreset,
    meshSummaryText: meshSummaryText,
    sceneSummaryText: sceneSummaryText
  };
})();
