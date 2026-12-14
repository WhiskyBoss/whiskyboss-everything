// voxel-render.js — Voxelcraft WebGL1 renderer, procedural texture atlas,
// chunk meshing with per-vertex AO, entities, particles, weather, minimap,
// and a software (voxel-space raymarch) fallback when WebGL is unavailable.
//
// Load order: ... voxel-player, voxel-render, voxel-ui.
// Everything here is defensive: the file loads headlessly in Node, the pure
// meshing / matrix / atlas-descriptor functions work without DOM or GL, and
// missing sibling modules (BLOCKS / TEXTURES / MOBS) degrade to colour cubes
// and built-in texture descriptors instead of throwing.
//
// Vertex format (chunk meshes, interleaved Float32Array, V.VERTEX_STRIDE=11):
//   [x, y, z, u, v, light, ao, faceShade, tintR, tintG, tintB]
//   x/y/z     world-space position (blocks are unit cubes, min corner integer)
//   u/v       atlas coordinates (already inset by half a texel)
//   light     0..1 combined sky+block light sampled in the cell the face
//             looks into; sky contribution is scaled by a uniform at draw
//             time via a second encoding: light = blockLight, and skyLight
//             is folded in at mesh time against opts.skyBrightness (default
//             1). Re-mesh (or accept the approximation) when day/night flips
//             hard; the renderer also multiplies a global brightness uniform
//             so night still darkens without remeshing.
//   ao        0..1 ambient occlusion factor (1 = fully open)
//   faceShade fixed directional shading (top 1, bottom .55, x .8, z .65)
//   tint      per-vertex colour multiplier (grass/leaves biome tint, wire
//             power colour, water colour, crop growth, ...)
// Indices are not used for chunk meshes: quads are emitted as two triangles
// (6 vertices) so the AO diagonal flip can be chosen per quad. Culled
// meshing is used rather than greedy meshing: greedy rectangles would need
// UVs that repeat inside one atlas tile (impossible with a plain atlas
// without per-vertex tile bounds) and would break per-vertex AO/light
// gradients. V.greedyRectangles() is provided and used for the cloud layer,
// where a single repeating texture makes merging safe.
//
// Meta conventions assumed when a block carries no richer object data
// (facing: 0=north(-z) 1=east(+x) 2=south(+z) 3=west(-x)):
//   door      facing=meta&3, open=meta&4, topHalf=meta&8
//   stairs    facing=meta&3, upsideDown=meta&4
//   slab      top=meta&1 (or meta>=8)
//   crop      stage=meta&7
//   wire      power=meta&15
//   repeater  facing=meta&3, delay=(meta>>2)&3, powered=meta&16
//   lever     facing=meta&3, on=meta&8, mount=(meta>>4)&3 (0 wall 1 floor 2 ceil)
//   button    facing=meta&3, pressed=meta&8
//   torch     facing=meta&7 (0 floor, 1..4 wall N/E/S/W)
//   bed       facing=meta&3, head=meta&8
//   sign      rotation=meta&15 (standing), facing=meta&3 (wall)
//   snow      layers=(meta&7)+1
//   liquid    level=meta&7 (0 = source/full)
//   farmland  moisture=meta&7
//   rail      shape=meta&15 (0 NS,1 EW,2..5 curves,6..9 slopes)
//   log       axis=(meta>>2)&3 (0 y,1 x,2 z) when textures need rotating
(function () {
  'use strict';
  var KOS = globalThis.KOS || (globalThis.KOS = {});
  var V = KOS.voxel || (KOS.voxel = {});

  V.CHUNK = V.CHUNK || 16;
  V.WORLD_H = V.WORLD_H || 64;
  V.VERTEX_STRIDE = 11;
  V.VERTEX_FORMAT = 'x,y,z,u,v,light,ao,faceShade,tintR,tintG,tintB';
  V.RENDER_VERSION = '1.0.0';

  // ---------------------------------------------------------------- utils
  function clamp(x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); }
  function clamp01(x) { return x < 0 ? 0 : (x > 1 ? 1 : x); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function smoothstep(a, b, x) {
    var t = clamp01((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  }
  function fract(x) { return x - Math.floor(x); }
  function deg2rad(d) { return d * Math.PI / 180; }
  function isNum(x) { return typeof x === 'number' && isFinite(x); }
  function nowMs() {
    if (typeof performance !== 'undefined' && performance.now) return performance.now();
    return Date.now();
  }

  // Deterministic string hash (FNV-1a) — seeds every texture so the atlas is
  // byte-identical across loads and machines.
  function hashString(str) {
    var h = 0x811c9dc5;
    str = String(str);
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }
  function hash3(x, y, z, seed) {
    var h = (seed | 0) ^ Math.imul(x | 0, 0x8da6b343) ^
      Math.imul(y | 0, 0xd8163841) ^ Math.imul(z | 0, 0xcb1ab31f);
    h = Math.imul(h ^ (h >>> 13), 0x165667b1);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  // mulberry32: tiny fast seeded PRNG, good enough for texture noise.
  function makeRng(seed) {
    var a = (seed >>> 0) || 1;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function rngRange(rng, lo, hi) { return lo + rng() * (hi - lo); }
  function rngInt(rng, lo, hi) { return lo + Math.floor(rng() * (hi - lo + 1)); }
  function rngPick(rng, arr) { return arr[Math.floor(rng() * arr.length) % arr.length]; }

  // ---------------------------------------------------------------- colour
  // Colours travel as [r,g,b] or [r,g,b,a] floats in 0..1 internally.
  function parseColor(c, fallback) {
    if (c == null) return fallback ? fallback.slice() : [1, 1, 1, 1];
    if (Array.isArray(c) || (typeof c === 'object' && c.length != null)) {
      var r = c[0], g = c[1], b = c[2], a = c.length > 3 ? c[3] : 1;
      // Accept 0..255 triples as well as 0..1.
      if (r > 1 || g > 1 || b > 1) { r /= 255; g /= 255; b /= 255; }
      if (a > 1) a /= 255;
      return [clamp01(r || 0), clamp01(g || 0), clamp01(b || 0), clamp01(a == null ? 1 : a)];
    }
    if (typeof c === 'number') {
      return [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255, 1];
    }
    if (typeof c === 'object') {
      return [clamp01(isNum(c.r) ? c.r : 1), clamp01(isNum(c.g) ? c.g : 1),
        clamp01(isNum(c.b) ? c.b : 1), clamp01(isNum(c.a) ? c.a : 1)];
    }
    var s = String(c).trim().toLowerCase();
    if (NAMED_COLORS[s]) return parseColor(NAMED_COLORS[s], fallback);
    var m = s.match(/^#?([0-9a-f]{3,8})$/);
    if (m) {
      var hex = m[1];
      if (hex.length === 3) hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
      if (hex.length === 6) hex += 'ff';
      if (hex.length === 8) {
        return [parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255,
          parseInt(hex.slice(4, 6), 16) / 255, parseInt(hex.slice(6, 8), 16) / 255];
      }
    }
    m = s.match(/rgba?\(([^)]+)\)/);
    if (m) {
      var parts = m[1].split(',').map(function (p) { return parseFloat(p); });
      return parseColor(parts, fallback);
    }
    return fallback ? fallback.slice() : [1, 0, 1, 1]; // loud magenta = bad data
  }
  function colorToCss(c, alpha) {
    var col = parseColor(c);
    var a = alpha == null ? col[3] : alpha;
    return 'rgba(' + Math.round(col[0] * 255) + ',' + Math.round(col[1] * 255) + ',' +
      Math.round(col[2] * 255) + ',' + clamp01(a).toFixed(3) + ')';
  }
  function shadeColor(c, f) {
    var col = parseColor(c);
    return [clamp01(col[0] * f), clamp01(col[1] * f), clamp01(col[2] * f), col[3]];
  }
  function mixColor(a, b, t) {
    var ca = parseColor(a), cb = parseColor(b);
    return [lerp(ca[0], cb[0], t), lerp(ca[1], cb[1], t),
      lerp(ca[2], cb[2], t), lerp(ca[3], cb[3], t)];
  }
  function varyColor(c, amt, rng) {
    var f = 1 + (rng() * 2 - 1) * amt;
    return shadeColor(c, f);
  }
  function hslToRgb(h, s, l) {
    h = fract(h); s = clamp01(s); l = clamp01(l);
    if (s === 0) return [l, l, l, 1];
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    var p = 2 * l - q;
    function hue(t) {
      t = fract(t);
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    }
    return [hue(h + 1 / 3), hue(h), hue(h - 1 / 3), 1];
  }
  var NAMED_COLORS = {
    white: '#f9fffe', orange: '#f9801d', magenta: '#c74ebd', light_blue: '#3ab3da',
    yellow: '#fed83d', lime: '#80c71f', pink: '#f38baa', gray: '#474f52',
    light_gray: '#9d9d97', cyan: '#169c9c', purple: '#8932b8', blue: '#3c44aa',
    brown: '#835432', green: '#5e7c16', red: '#b02e26', black: '#1d1d21',
    grass: '#7cbd6b', leaves: '#48b518', water: '#3f76e4', lava: '#e25822'
  };
  var DYE_NAMES = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime',
    'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green',
    'red', 'black'];
  V.DYE_NAMES = DYE_NAMES;

  // ------------------------------------------------------------- matrices
  // Column-major 4x4 matrices (WebGL order), plain Arrays of 16 numbers.
  function matIdentity() {
    return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  }
  function matMultiply(a, b) { // returns a * b (b applied first)
    var o = new Array(16);
    for (var c = 0; c < 4; c++) {
      for (var r = 0; r < 4; r++) {
        o[c * 4 + r] =
          a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] +
          a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return o;
  }
  function matPerspective(fovRad, aspect, near, far) {
    var f = 1 / Math.tan(fovRad / 2);
    var nf = 1 / (near - far);
    return [f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0];
  }
  function matOrtho(l, r, b, t, n, f) {
    return [2 / (r - l), 0, 0, 0,
      0, 2 / (t - b), 0, 0,
      0, 0, -2 / (f - n), 0,
      -(r + l) / (r - l), -(t + b) / (t - b), -(f + n) / (f - n), 1];
  }
  function vecNormalize(v) {
    var len = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) || 1;
    return [v[0] / len, v[1] / len, v[2] / len];
  }
  function vecCross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0]];
  }
  function vecDot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function matLookAt(eye, center, up) {
    var z = vecNormalize([eye[0] - center[0], eye[1] - center[1], eye[2] - center[2]]);
    var x = vecNormalize(vecCross(up, z));
    var y = vecCross(z, x);
    return [x[0], y[0], z[0], 0,
      x[1], y[1], z[1], 0,
      x[2], y[2], z[2], 0,
      -vecDot(x, eye), -vecDot(y, eye), -vecDot(z, eye), 1];
  }
  // Camera convention (shared contract):
  // forward = (-sin(yaw)cos(pitch), sin(pitch), -cos(yaw)cos(pitch))
  function cameraForward(cam) {
    var yaw = cam.yaw || 0, pitch = cam.pitch || 0;
    var cp = Math.cos(pitch);
    return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
  }
  function cameraRight(cam) {
    var yaw = cam.yaw || 0;
    return [Math.cos(yaw), 0, -Math.sin(yaw)];
  }
  function cameraUp(cam) {
    return vecCross(cameraRight(cam), cameraForward(cam));
  }
  function matViewFromCamera(cam) {
    var f = cameraForward(cam);
    var eye = [cam.x || 0, cam.y || 0, cam.z || 0];
    // Avoid the degenerate up vector when looking straight up/down.
    var up = Math.abs(f[1]) > 0.999 ? [0, 0, f[1] > 0 ? 1 : -1] : [0, 1, 0];
    return matLookAt(eye, [eye[0] + f[0], eye[1] + f[1], eye[2] + f[2]], up);
  }
  function matTranslate(x, y, z) {
    var m = matIdentity(); m[12] = x; m[13] = y; m[14] = z; return m;
  }
  function matScale(x, y, z) {
    return [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
  }
  function matRotateX(a) {
    var c = Math.cos(a), s = Math.sin(a);
    return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
  }
  function matRotateY(a) {
    var c = Math.cos(a), s = Math.sin(a);
    return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
  }
  function matRotateZ(a) {
    var c = Math.cos(a), s = Math.sin(a);
    return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  }
  function matRotateAxis(axis, a) {
    var n = vecNormalize(axis), x = n[0], y = n[1], z = n[2];
    var c = Math.cos(a), s = Math.sin(a), t = 1 - c;
    return [t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0,
      t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
      t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0,
      0, 0, 0, 1];
  }
  function matTransformPoint(m, p) {
    var x = p[0], y = p[1], z = p[2];
    var w = m[3] * x + m[7] * y + m[11] * z + m[15];
    var iw = w !== 0 ? 1 / w : 1;
    return [(m[0] * x + m[4] * y + m[8] * z + m[12]) * iw,
      (m[1] * x + m[5] * y + m[9] * z + m[13]) * iw,
      (m[2] * x + m[6] * y + m[10] * z + m[14]) * iw];
  }
  function matTransformDir(m, d) {
    return vecNormalize([
      m[0] * d[0] + m[4] * d[1] + m[8] * d[2],
      m[1] * d[0] + m[5] * d[1] + m[9] * d[2],
      m[2] * d[0] + m[6] * d[1] + m[10] * d[2]]);
  }
  // General 4x4 inverse via Gauss-Jordan with partial pivoting.
  // Returns identity for singular matrices.
  function matInvert(m) {
    // Work on rows: a[row][col] = m[col*4+row]; augment with identity.
    var a = [];
    for (var r = 0; r < 4; r++) {
      a.push([m[r], m[4 + r], m[8 + r], m[12 + r],
        r === 0 ? 1 : 0, r === 1 ? 1 : 0, r === 2 ? 1 : 0, r === 3 ? 1 : 0]);
    }
    for (var col = 0; col < 4; col++) {
      var pivot = col, best = Math.abs(a[col][col]);
      for (var r2 = col + 1; r2 < 4; r2++) {
        if (Math.abs(a[r2][col]) > best) { best = Math.abs(a[r2][col]); pivot = r2; }
      }
      if (best < 1e-12) return matIdentity();
      if (pivot !== col) { var tmp = a[col]; a[col] = a[pivot]; a[pivot] = tmp; }
      var div = a[col][col];
      for (var j = 0; j < 8; j++) a[col][j] /= div;
      for (var r3 = 0; r3 < 4; r3++) {
        if (r3 === col) continue;
        var factor = a[r3][col];
        if (factor === 0) continue;
        for (var j2 = 0; j2 < 8; j2++) a[r3][j2] -= factor * a[col][j2];
      }
    }
    var out = new Array(16);
    for (var r4 = 0; r4 < 4; r4++) {
      for (var c4 = 0; c4 < 4; c4++) out[c4 * 4 + r4] = a[r4][4 + c4];
    }
    return out;
  }
  // Frustum planes from a view-projection matrix (Gribb–Hartmann).
  function frustumFromMatrix(m) {
    function plane(a, b, c, d) {
      var len = Math.sqrt(a * a + b * b + c * c) || 1;
      return [a / len, b / len, c / len, d / len];
    }
    return [
      plane(m[3] + m[0], m[7] + m[4], m[11] + m[8], m[15] + m[12]),   // left
      plane(m[3] - m[0], m[7] - m[4], m[11] - m[8], m[15] - m[12]),   // right
      plane(m[3] + m[1], m[7] + m[5], m[11] + m[9], m[15] + m[13]),   // bottom
      plane(m[3] - m[1], m[7] - m[5], m[11] - m[9], m[15] - m[13]),   // top
      plane(m[3] + m[2], m[7] + m[6], m[11] + m[10], m[15] + m[14]),  // near
      plane(m[3] - m[2], m[7] - m[6], m[11] - m[10], m[15] - m[14])   // far
    ];
  }
  function frustumContainsBox(planes, minX, minY, minZ, maxX, maxY, maxZ) {
    for (var i = 0; i < 6; i++) {
      var p = planes[i];
      // Positive vertex: the corner furthest along the plane normal.
      var px = p[0] >= 0 ? maxX : minX;
      var py = p[1] >= 0 ? maxY : minY;
      var pz = p[2] >= 0 ? maxZ : minZ;
      if (p[0] * px + p[1] * py + p[2] * pz + p[3] < 0) return false;
    }
    return true;
  }
  function frustumContainsSphere(planes, x, y, z, r) {
    for (var i = 0; i < 6; i++) {
      var p = planes[i];
      if (p[0] * x + p[1] * y + p[2] * z + p[3] < -r) return false;
    }
    return true;
  }
  // Merge a boolean/key mask into maximal rectangles (greedy scan). Used for
  // the cloud layer; exported because it is genuinely handy for minimaps too.
  function greedyRectangles(mask, w, h) {
    var used = new Uint8Array(w * h), rects = [];
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var key = mask[y * w + x];
        if (!key || used[y * w + x]) continue;
        var rw = 1;
        while (x + rw < w && mask[y * w + x + rw] === key && !used[y * w + x + rw]) rw++;
        var rh = 1, grow = true;
        while (y + rh < h && grow) {
          for (var i = 0; i < rw; i++) {
            if (mask[(y + rh) * w + x + i] !== key || used[(y + rh) * w + x + i]) { grow = false; break; }
          }
          if (grow) rh++;
        }
        for (var yy = 0; yy < rh; yy++) {
          for (var xx = 0; xx < rw; xx++) used[(y + yy) * w + x + xx] = 1;
        }
        rects.push({ x: x, y: y, w: rw, h: rh, key: key });
      }
    }
    return rects;
  }
  V.mat = {
    identity: matIdentity, multiply: matMultiply, perspective: matPerspective,
    ortho: matOrtho, lookAt: matLookAt, viewFromCamera: matViewFromCamera,
    translate: matTranslate, scale: matScale, rotateX: matRotateX,
    rotateY: matRotateY, rotateZ: matRotateZ, rotateAxis: matRotateAxis,
    transformPoint: matTransformPoint, transformDir: matTransformDir,
    invert: matInvert, frustumFromMatrix: frustumFromMatrix,
    frustumContainsBox: frustumContainsBox,
    frustumContainsSphere: frustumContainsSphere
  };
  V.cameraForward = cameraForward;
  V.cameraRight = cameraRight;
  V.cameraUp = cameraUp;
  V.greedyRectangles = greedyRectangles;
  V.parseColor = parseColor;
  V.colorToCss = colorToCss;
  V.hashString = hashString;
  V.makeRng = makeRng;

  // ------------------------------------------------------- block lookup
  // Sibling modules may represent a block as a numeric id, a string name, or
  // an object. Normalise everything to a definition object (or null = air).
  var AIR_NAMES = { air: 1, '': 1, none: 1, void: 1, cave_air: 1 };
  function blockTable() {
    if (V.BLOCKS) return V.BLOCKS;
    if (V.blocks) return V.blocks;
    return null;
  }
  function lookupBlockDef(key) {
    var table = blockTable();
    if (!table || key == null) return null;
    if (Array.isArray(table)) {
      if (typeof key === 'number') return table[key] || null;
      for (var i = 0; i < table.length; i++) {
        var b = table[i];
        if (b && (b.name === key || b.id === key || b.key === key)) return b;
      }
      return null;
    }
    if (table[key]) return table[key];
    // Numeric id into an object table keyed by name: scan once, cache.
    if (typeof key === 'number') {
      if (!lookupBlockDef._byId || lookupBlockDef._src !== table) {
        lookupBlockDef._byId = {};
        lookupBlockDef._src = table;
        for (var name in table) {
          var def = table[name];
          if (def && typeof def.id === 'number') lookupBlockDef._byId[def.id] = def;
        }
      }
      return lookupBlockDef._byId[key] || null;
    }
    return null;
  }
  function normalizeBlock(raw) {
    if (raw == null || raw === 0 || raw === false) return null;
    if (typeof raw === 'number') {
      var byId = lookupBlockDef(raw);
      if (byId) return ensureDefShape(byId, raw);
      return ensureDefShape({ id: raw, name: 'block_' + raw }, raw);
    }
    if (typeof raw === 'string') {
      if (AIR_NAMES[raw]) return null;
      var byName = lookupBlockDef(raw);
      if (byName) return ensureDefShape(byName, raw);
      return ensureDefShape({ name: raw }, raw);
    }
    if (typeof raw === 'object') {
      var key = raw.id != null ? raw.id : (raw.type != null ? raw.type : raw.name);
      if (key === 0 || (typeof key === 'string' && AIR_NAMES[key])) return null;
      var base = key != null ? lookupBlockDef(key) : null;
      if (base && base !== raw) {
        // Instance object carrying meta/facing/etc over a shared definition.
        var merged = {};
        for (var k in base) merged[k] = base[k];
        for (var k2 in raw) merged[k2] = raw[k2];
        return ensureDefShape(merged, key);
      }
      return ensureDefShape(raw, key);
    }
    return null;
  }
  // Fill in name/renderType/opacity/colour from whatever the definition
  // provides, inferring from the name when fields are absent. Mutates and
  // caches on the definition object itself (marked _renderReady) so the hot
  // meshing loop does not redo string work per block.
  function ensureDefShape(def, key) {
    if (!def || typeof def !== 'object') return null;
    if (def._renderReady) return def;
    var name = String(def.name || def.key || def.idName ||
      (typeof key === 'string' ? key : '') || 'block').toLowerCase();
    def._rname = name;
    if (AIR_NAMES[name]) { def._renderReady = true; def._air = true; return def; }
    def._liquid = !!(def.liquid || def.isLiquid || /^(water|lava|flowing_)/.test(name));
    def._renderType = def.renderType || def.render || inferRenderType(name, def);
    var rt = def._renderType;
    var seeThrough = def.transparent || def.isTransparent ||
      rt === 'cross' || rt === 'torch' || rt === 'wire' || rt === 'rail' ||
      rt === 'ladder' || rt === 'crop' || rt === 'plate' || rt === 'lever' ||
      rt === 'button' || rt === 'glass' || rt === 'pane' || rt === 'leaves' ||
      rt === 'liquid' || rt === 'door' || rt === 'fence' || rt === 'sign' ||
      rt === 'slab' || rt === 'stairs' || rt === 'snow' || rt === 'carpet' ||
      rt === 'trapdoor' || rt === 'bed' || rt === 'cactus' || rt === 'repeater' ||
      rt === 'lantern' || rt === 'chain' || rt === 'pot' || rt === 'head' ||
      rt === 'cake' || rt === 'anvil' || rt === 'wall' || rt === 'gate';
    def._opaque = def.opaque != null ? !!def.opaque :
      (def.isOpaque != null ? !!def.isOpaque : !seeThrough);
    if (def._liquid) def._opaque = false;
    def._color = parseColor(def.color || def.colour || def.mapColor ||
      fallbackColorForName(name));
    def._tint = def.tint ? parseColor(def.tint) : inferTint(name);
    def._emissive = clamp01(isNum(def.lightLevel) ? def.lightLevel / 15 :
      (isNum(def.emissive) ? def.emissive : inferEmissive(name)));
    def._renderReady = true;
    return def;
  }
  function inferRenderType(name, def) {
    if (/water|lava/.test(name)) return 'liquid';
    if (/redstone_wire|redstone_dust/.test(name)) return 'wire';
    if (/repeater|comparator/.test(name)) return 'repeater';
    if (/pressure_plate|_plate$/.test(name)) return 'plate';
    if (/lever/.test(name)) return 'lever';
    if (/button/.test(name)) return 'button';
    if (/trapdoor/.test(name)) return 'trapdoor';
    if (/door/.test(name)) return 'door';
    if (/fence_gate|_gate$/.test(name)) return 'gate';
    if (/fence/.test(name)) return 'fence';
    if (/_wall$|cobblestone_wall|brick_wall/.test(name)) return 'wall';
    if (/ladder/.test(name)) return 'ladder';
    if (/rail/.test(name)) return 'rail';
    if (/torch|lantern|campfire/.test(name)) return /lantern/.test(name) ? 'lantern' : 'torch';
    if (/chain/.test(name)) return 'chain';
    if (/sign/.test(name)) return 'sign';
    if (/bed$|_bed$/.test(name)) return 'bed';
    if (/slab/.test(name)) return 'slab';
    if (/stairs/.test(name)) return 'stairs';
    if (/carpet/.test(name)) return 'carpet';
    if (/snow_layer|layer_snow|top_snow/.test(name)) return 'snow';
    if (/farmland/.test(name)) return 'farmland';
    if (/cactus/.test(name)) return 'cactus';
    if (/glass_pane|iron_bars|_pane$/.test(name)) return 'pane';
    if (/glass|ice$|frosted_ice/.test(name)) return 'glass';
    if (/leaves|leaf/.test(name)) return 'leaves';
    if (/wheat|carrot|potato|beetroot|nether_wart|cocoa|sweet_berry|melon_stem|pumpkin_stem|crop/.test(name)) return 'crop';
    if (/flower|sapling|grass$|fern|bush|kelp|seagrass|coral|mushroom(?!_block)|dead_bush|tall_grass|vine|glow_lichen|hanging_roots|spore_blossom/.test(name) &&
        !/grass_block|mycelium|podzol/.test(name)) return 'cross';
    if (/flower_pot|_pot$/.test(name)) return 'pot';
    if (/head|skull/.test(name)) return 'head';
    if (/cake/.test(name)) return 'cake';
    if (/anvil/.test(name)) return 'anvil';
    if (/path$|dirt_path|grass_path/.test(name)) return 'path';
    if (/brewing_stand|end_rod|lightning_rod|pointed_dripstone|candle/.test(name)) return 'rod';
    return 'cube';
  }
  function inferTint(name) {
    if (/grass_block|grass$|fern|vine|lily/.test(name)) return parseColor('#91bd59');
    if (/leaves|leaf/.test(name)) {
      if (/birch/.test(name)) return parseColor('#80a755');
      if (/spruce/.test(name)) return parseColor('#619961');
      if (/cherry/.test(name)) return parseColor('#ffffff');
      if (/mangrove/.test(name)) return parseColor('#8db127');
      return parseColor('#59ae30');
    }
    if (/water/.test(name)) return parseColor('#3f76e4');
    return null;
  }
  function inferEmissive(name) {
    if (/glowstone|sea_lantern|shroomlight|froglight|redstone_lamp_on|lantern|torch|campfire|lava|magma|end_rod|beacon|conduit/.test(name)) return 1;
    if (/glow_lichen|glow_berries|amethyst|enchanting/.test(name)) return 0.5;
    if (/redstone_ore|deepslate_redstone/.test(name)) return 0.35;
    return 0;
  }
  // Keyword colour table so colour-only blocks (and the 2D fallback /
  // minimap) still read correctly with no texture data at all.
  var COLOR_KEYWORDS = [
    [/grass_block|mycelium/, '#7cbd6b'], [/podzol/, '#6b4a2f'],
    [/dirt|farmland|path/, '#866043'], [/stone|andesite|diorite|granite|cobble|deepslate|tuff|calcite/, '#7d7d7d'],
    [/bedrock/, '#3a3a3a'], [/sand(?!stone)|gravel/, '#dbd3a0'],
    [/sandstone/, '#d8cfa3'], [/log|wood|stem|hyphae/, '#6b5334'],
    [/plank/, '#a0824f'], [/leaves|leaf/, '#3e8f2f'], [/glass|ice/, '#cfe8ef'],
    [/brick/, '#96604f'], [/water/, '#3f76e4'], [/lava/, '#e25822'],
    [/snow/, '#f2fbfb'], [/obsidian/, '#1a1226'], [/netherrack|nether_brick/, '#6e2727'],
    [/end_stone/, '#dde39a'], [/glowstone/, '#f7c873'], [/tnt/, '#db4a2a'],
    [/pumpkin|melon/, '#c98a1d'], [/cactus|kelp|seagrass/, '#3d7a2e'],
    [/wool|carpet|bed/, '#e8e8e8'], [/concrete/, '#9a9a9a'],
    [/terracotta/, '#985e43'], [/prismarine/, '#5f9c8f'], [/coral/, '#e06a8a'],
    [/copper/, '#c06a4a'], [/amethyst/, '#9a6fd0'], [/sculk/, '#0e2a30'],
    [/cherry/, '#f2b8d0'], [/mangrove/, '#7a4a3a'], [/bamboo/, '#b8c95e'],
    [/gold/, '#f6d24a'], [/diamond/, '#6fe8dd'], [/emerald/, '#3fd96a'],
    [/iron|anvil|chain|rail/, '#c8c8c8'], [/coal/, '#2a2a2a'],
    [/redstone/, '#c01616'], [/lapis/, '#2a4ac8'], [/quartz/, '#ece6da'],
    [/bookshelf/, '#8a6a42'], [/chest|barrel|crafting|furnace/, '#9a7a4a'],
    [/torch|lantern|campfire/, '#f2a93b'], [/flower|rose|tulip|orchid|poppy/, '#d94a6a'],
    [/wheat|crop|carrot|potato|beetroot/, '#c9b458'], [/mushroom/, '#b04a3a'],
    [/honey|beehive|bee_nest/, '#e8a81c'], [/slime/, '#6fc95e'],
    [/soul_sand|basalt|blackstone/, '#4a3f3a'], [/crimson/, '#7a2a3a'],
    [/warped/, '#2a7a72'], [/purpur/, '#b08ac0'], [/sponge/, '#c9c95e'],
    [/clay/, '#9aa4b0'], [/mud/, '#5a4a3d'], [/moss/, '#5a7a3a'],
    [/dripstone/, '#8a6a58'], [/bone/, '#e3dcc8'], [/hay/, '#d8b84a']
  ];
  function fallbackColorForName(name) {
    for (var i = 0; i < COLOR_KEYWORDS.length; i++) {
      if (COLOR_KEYWORDS[i][0].test(name)) return COLOR_KEYWORDS[i][1];
    }
    // Stable pastel from the name hash so unknown blocks differ visibly.
    return hslToRgb((hashString(name) % 360) / 360, 0.35, 0.55);
  }
  function blockName(def) { return def ? (def._rname || String(def.name || 'block')) : 'air'; }
  function isOpaqueDef(def) { return !!def && !def._air && def._opaque; }
  function isAirDef(def) { return !def || !!def._air; }
  // Texture name for a face: def.textures {top,side,bottom,front,back,all}
  // or def.texture (string) or the block name itself.
  function faceTextureName(def, face) {
    var t = def.textures || def.texture;
    if (typeof t === 'string') return t;
    if (t && typeof t === 'object') {
      if (face === 'top' && t.top) return t.top;
      if (face === 'bottom' && t.bottom) return t.bottom;
      if (face === 'front' && t.front) return t.front;
      if (face === 'back' && (t.back || t.front)) return t.back || t.front;
      if (t.side) return t.side;
      if (t.all) return t.all;
      if (t.top) return t.top;
    }
    var name = blockName(def);
    if (face === 'top') return name + '_top';
    if (face === 'bottom') return name + '_bottom';
    return name;
  }
  V.normalizeBlock = normalizeBlock;
  V.blockColor = function (raw) {
    var def = normalizeBlock(raw);
    return def ? def._color.slice() : [0, 0, 0, 0];
  };
  V.isOpaqueBlock = function (raw) { return isOpaqueDef(normalizeBlock(raw)); };

  // ------------------------------------------------- texture tile painter
  // A tiny pixel DSL. Patterns draw into a 16x16 float RGBA buffer so the
  // exact same code path produces a canvas atlas in the browser and plain
  // data headlessly (tests, fallback colour averaging, minimap swatches).
  var TILE = 16;
  function TilePainter(seed) {
    this.w = TILE; this.h = TILE;
    this.px = new Float32Array(TILE * TILE * 4);
    this.rng = makeRng(seed);
    this.seed = seed;
  }
  TilePainter.prototype.idx = function (x, y) {
    x = ((x % TILE) + TILE) % TILE; // wrap: patterns tile seamlessly
    y = ((y % TILE) + TILE) % TILE;
    return (y * TILE + x) * 4;
  };
  TilePainter.prototype.set = function (x, y, color) {
    var c = parseColor(color), i = this.idx(x, y);
    this.px[i] = c[0]; this.px[i + 1] = c[1]; this.px[i + 2] = c[2]; this.px[i + 3] = c[3];
    return this;
  };
  TilePainter.prototype.blend = function (x, y, color, alpha) {
    var c = parseColor(color), i = this.idx(x, y), a = clamp01(alpha == null ? c[3] : alpha);
    this.px[i] = lerp(this.px[i], c[0], a);
    this.px[i + 1] = lerp(this.px[i + 1], c[1], a);
    this.px[i + 2] = lerp(this.px[i + 2], c[2], a);
    this.px[i + 3] = Math.max(this.px[i + 3], a);
    return this;
  };
  TilePainter.prototype.get = function (x, y) {
    var i = this.idx(x, y);
    return [this.px[i], this.px[i + 1], this.px[i + 2], this.px[i + 3]];
  };
  TilePainter.prototype.fill = function (color) {
    var c = parseColor(color);
    for (var i = 0; i < this.px.length; i += 4) {
      this.px[i] = c[0]; this.px[i + 1] = c[1]; this.px[i + 2] = c[2]; this.px[i + 3] = c[3];
    }
    return this;
  };
  TilePainter.prototype.clear = function () { this.px.fill(0); return this; };
  TilePainter.prototype.rect = function (x, y, w, h, color) {
    for (var yy = y; yy < y + h; yy++) for (var xx = x; xx < x + w; xx++) this.set(xx, yy, color);
    return this;
  };
  TilePainter.prototype.frame = function (x, y, w, h, color, thick) {
    thick = thick || 1;
    for (var t = 0; t < thick; t++) {
      this.hline(x + t, y + t, w - t * 2, color);
      this.hline(x + t, y + h - 1 - t, w - t * 2, color);
      this.vline(x + t, y + t, h - t * 2, color);
      this.vline(x + w - 1 - t, y + t, h - t * 2, color);
    }
    return this;
  };
  TilePainter.prototype.hline = function (x, y, len, color) {
    for (var i = 0; i < len; i++) this.set(x + i, y, color);
    return this;
  };
  TilePainter.prototype.vline = function (x, y, len, color) {
    for (var i = 0; i < len; i++) this.set(x, y + i, color);
    return this;
  };
  TilePainter.prototype.line = function (x0, y0, x1, y1, color) {
    var steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (var i = 0; i <= steps; i++) {
      this.set(Math.round(lerp(x0, x1, i / steps)), Math.round(lerp(y0, y1, i / steps)), color);
    }
    return this;
  };
  TilePainter.prototype.circle = function (cx, cy, r, color, filled) {
    for (var y = Math.floor(cy - r); y <= cy + r; y++) {
      for (var x = Math.floor(cx - r); x <= cx + r; x++) {
        var d = Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy));
        if (filled ? d <= r : Math.abs(d - r) < 0.6) this.set(x, y, color);
      }
    }
    return this;
  };
  // Per-pixel value noise around a base colour; the workhorse texture.
  TilePainter.prototype.noise = function (base, amt, palette) {
    var c = parseColor(base);
    for (var y = 0; y < TILE; y++) {
      for (var x = 0; x < TILE; x++) {
        if (palette && palette.length && this.rng() < 0.35) {
          this.set(x, y, varyColor(rngPick(this.rng, palette), amt * 0.5, this.rng));
        } else {
          this.set(x, y, varyColor(c, amt, this.rng));
        }
      }
    }
    return this;
  };
  // Smoother blotchy noise: random walk blobs over the base.
  TilePainter.prototype.blotch = function (base, colors, blobs, size) {
    this.noise(base, 0.06);
    for (var i = 0; i < blobs; i++) {
      var cx = rngInt(this.rng, 0, 15), cy = rngInt(this.rng, 0, 15);
      var col = rngPick(this.rng, colors);
      var r = rngRange(this.rng, size * 0.5, size);
      for (var y = Math.floor(cy - r); y <= cy + r; y++) {
        for (var x = Math.floor(cx - r); x <= cx + r; x++) {
          var d = Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy));
          if (d < r && this.rng() < 1 - d / r) this.blend(x, y, col, 0.55);
        }
      }
    }
    return this;
  };
  TilePainter.prototype.speckle = function (color, count, size) {
    size = size || 1;
    for (var i = 0; i < count; i++) {
      var x = rngInt(this.rng, 0, 15), y = rngInt(this.rng, 0, 15);
      this.rect(x, y, size, size, varyColor(color, 0.12, this.rng));
      if (size > 1 && this.rng() < 0.5) this.set(x + size, y + 1, varyColor(color, 0.15, this.rng));
    }
    return this;
  };
  // Ore-style mineral clusters: a few angular blobs with a bright core.
  TilePainter.prototype.clusters = function (color, hi, count) {
    for (var i = 0; i < count; i++) {
      var x = rngInt(this.rng, 1, 13), y = rngInt(this.rng, 1, 13);
      var shape = rngInt(this.rng, 0, 3);
      this.set(x, y, hi); this.set(x + 1, y, color); this.set(x, y + 1, color);
      if (shape !== 0) this.set(x + 1, y + 1, varyColor(color, 0.1, this.rng));
      if (shape === 2) { this.set(x + 2, y, color); this.set(x, y + 2, color); }
      if (shape === 3) { this.set(x - 1, y + 1, color); this.set(x + 1, y - 1, hi); }
    }
    return this;
  };
  TilePainter.prototype.checker = function (a, b, size) {
    for (var y = 0; y < TILE; y++) {
      for (var x = 0; x < TILE; x++) {
        var on = (Math.floor(x / size) + Math.floor(y / size)) % 2 === 0;
        this.set(x, y, varyColor(on ? a : b, 0.04, this.rng));
      }
    }
    return this;
  };
  TilePainter.prototype.stripes = function (colors, width, vertical) {
    for (var y = 0; y < TILE; y++) {
      for (var x = 0; x < TILE; x++) {
        var band = Math.floor((vertical ? x : y) / width) % colors.length;
        this.set(x, y, varyColor(colors[band], 0.05, this.rng));
      }
    }
    return this;
  };
  TilePainter.prototype.gradient = function (top, bottom, vertical) {
    for (var y = 0; y < TILE; y++) {
      for (var x = 0; x < TILE; x++) {
        var t = (vertical === false ? x : y) / (TILE - 1);
        this.set(x, y, varyColor(mixColor(top, bottom, t), 0.03, this.rng));
      }
    }
    return this;
  };
  // Brick courses with staggered joints and mortar lines.
  TilePainter.prototype.bricks = function (brick, mortar, rowH, brickW) {
    rowH = rowH || 4; brickW = brickW || 8;
    this.noise(mortar, 0.05);
    for (var row = 0; row < TILE / rowH; row++) {
      var y0 = row * rowH;
      var offset = (row % 2) * (brickW / 2);
      for (var bx = -1; bx < TILE / brickW + 1; bx++) {
        var x0 = bx * brickW + offset;
        var tone = varyColor(brick, 0.14, this.rng);
        for (var y = y0; y < y0 + rowH - 1; y++) {
          for (var x = x0; x < x0 + brickW - 1; x++) {
            this.set(x, y, varyColor(tone, 0.06, this.rng));
          }
        }
        this.hline(x0, y0, brickW - 1, shadeColor(tone, 1.18)); // top bevel
      }
    }
    return this;
  };
  // Horizontal planks with grain streaks and butt joints.
  TilePainter.prototype.planks = function (base, dark, rows) {
    rows = rows || 4;
    var rh = TILE / rows;
    for (var r = 0; r < rows; r++) {
      var tone = varyColor(base, 0.1, this.rng);
      for (var y = r * rh; y < (r + 1) * rh; y++) {
        for (var x = 0; x < TILE; x++) {
          var grain = Math.sin((x + r * 7) * 0.9 + this.rng() * 2) * 0.05;
          this.set(x, y, shadeColor(varyColor(tone, 0.05, this.rng), 1 + grain));
        }
      }
      this.hline(0, (r + 1) * rh - 1, TILE, dark);
      var joint = rngInt(this.rng, 2, 13);
      this.vline(joint, r * rh, rh - 1, dark);
      if (this.rng() < 0.6) this.set(rngInt(this.rng, 1, 14), r * rh + 1, dark); // knot
    }
    return this;
  };
  // Concentric growth rings for log ends.
  TilePainter.prototype.rings = function (light, dark, bark) {
    for (var y = 0; y < TILE; y++) {
      for (var x = 0; x < TILE; x++) {
        if (x === 0 || y === 0 || x === 15 || y === 15) {
          this.set(x, y, varyColor(bark, 0.12, this.rng));
        } else {
          var d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
          var band = Math.floor(d + this.rng() * 0.4) % 2 === 0;
          this.set(x, y, varyColor(band ? light : dark, 0.06, this.rng));
        }
      }
    }
    return this;
  };
  // Vertical bark streaks.
  TilePainter.prototype.bark = function (base, dark, light) {
    for (var x = 0; x < TILE; x++) {
      var colTone = rngRange(this.rng, 0.82, 1.12);
      for (var y = 0; y < TILE; y++) {
        var c = shadeColor(base, colTone * rngRange(this.rng, 0.9, 1.08));
        if (this.rng() < 0.08) c = parseColor(dark);
        else if (this.rng() < 0.05) c = parseColor(light);
        this.set(x, y, c);
      }
    }
    // A few deep cracks.
    for (var i = 0; i < 3; i++) {
      var cx = rngInt(this.rng, 0, 15), cy = rngInt(this.rng, 0, 8);
      this.vline(cx, cy, rngInt(this.rng, 4, 8), dark);
    }
    return this;
  };
  // Crack lines: random walks from a centre, used for breaking stages,
  // ice, stone bricks weathering, obsidian shards.
  TilePainter.prototype.cracks = function (color, walks, len) {
    for (var i = 0; i < walks; i++) {
      var x = rngInt(this.rng, 3, 12), y = rngInt(this.rng, 3, 12);
      var dx = rngPick(this.rng, [-1, 0, 1]), dy = rngPick(this.rng, [-1, 0, 1]);
      if (dx === 0 && dy === 0) dx = 1;
      for (var s = 0; s < len; s++) {
        this.set(x, y, color);
        if (this.rng() < 0.3) dx = clamp(dx + rngPick(this.rng, [-1, 0, 1]), -1, 1);
        if (this.rng() < 0.3) dy = clamp(dy + rngPick(this.rng, [-1, 0, 1]), -1, 1);
        if (dx === 0 && dy === 0) dy = 1;
        x += dx; y += dy;
        if (x < 0 || x > 15 || y < 0 || y > 15) break;
      }
    }
    return this;
  };
  // Woven textile: alternating warp/weft shading.
  TilePainter.prototype.weave = function (base, dark) {
    for (var y = 0; y < TILE; y++) {
      for (var x = 0; x < TILE; x++) {
        var over = (x + y) % 2 === 0;
        var c = over ? varyColor(base, 0.05, this.rng) : shadeColor(base, 0.86);
        if (x % 4 === 3 || y % 4 === 3) c = mixColor(c, dark, 0.25);
        this.set(x, y, c);
      }
    }
    return this;
  };
  TilePainter.prototype.averageColor = function () {
    var r = 0, g = 0, b = 0, a = 0, n = 0;
    for (var i = 0; i < this.px.length; i += 4) {
      if (this.px[i + 3] <= 0.01) continue;
      r += this.px[i]; g += this.px[i + 1]; b += this.px[i + 2]; a += this.px[i + 3]; n++;
    }
    if (!n) return [0, 0, 0, 0];
    return [r / n, g / n, b / n, a / n];
  };
  TilePainter.prototype.toImageData = function (doc) {
    var data;
    if (doc && doc.createElement) {
      var cv = doc.createElement('canvas'); cv.width = TILE; cv.height = TILE;
      var ctx = cv.getContext('2d');
      data = ctx.createImageData(TILE, TILE);
    } else if (typeof ImageData !== 'undefined') {
      data = new ImageData(TILE, TILE);
    } else {
      return null;
    }
    for (var i = 0; i < this.px.length; i++) {
      data.data[i] = Math.round(clamp01(this.px[i]) * 255);
    }
    return data;
  };
  V.TilePainter = TilePainter;

  // ---------------------------------------------------- texture patterns
  // Each pattern receives a TilePainter and a palette array
  // [base, dark, light, accent, accent2] (any entry may be missing).
  function pal(palette, i, fallback) {
    return (palette && palette[i]) || fallback;
  }
  var PATTERNS = {};
  PATTERNS.noise = function (p, palette) {
    p.noise(pal(palette, 0, '#888888'), 0.09,
      palette && palette.length > 1 ? palette.slice(1) : null);
  };
  PATTERNS.smooth = function (p, palette) {
    p.noise(pal(palette, 0, '#aaaaaa'), 0.025);
  };
  PATTERNS.blotch = function (p, palette) {
    p.blotch(pal(palette, 0, '#888888'),
      [pal(palette, 1, '#666666'), pal(palette, 2, '#aaaaaa'),
       pal(palette, 3, '#777777')], 14, 3.2);
  };
  PATTERNS.grass_top = function (p, palette) {
    p.noise(pal(palette, 0, '#7cbd6b'), 0.1,
      [pal(palette, 1, '#5da34c'), pal(palette, 2, '#9ad67f')]);
    p.speckle(pal(palette, 2, '#a8e08a'), 26, 1);
    p.speckle(pal(palette, 1, '#4e8f3e'), 18, 1);
  };
  PATTERNS.grass_side = function (p, palette) {
    // Dirt body with a jagged grass fringe hanging from the top edge.
    p.noise(pal(palette, 3, '#866043'), 0.12,
      [pal(palette, 4, '#6e4f35'), '#9a7752']);
    p.speckle('#a8895e', 12, 1);
    for (var x = 0; x < TILE; x++) {
      var depth = 3 + Math.floor(p.rng() * 3);
      for (var y = 0; y < depth; y++) {
        p.set(x, y, varyColor(pal(palette, 0, '#7cbd6b'), 0.1, p.rng));
      }
      if (p.rng() < 0.4) p.set(x, depth, pal(palette, 1, '#5da34c'));
    }
  };
  PATTERNS.dirt = function (p, palette) {
    p.noise(pal(palette, 0, '#866043'), 0.13,
      [pal(palette, 1, '#6e4f35'), pal(palette, 2, '#9a7752')]);
    p.speckle('#b08c5e', 10, 1);
    p.speckle('#5d4330', 8, 1);
  };
  PATTERNS.stone = function (p, palette) {
    p.blotch(pal(palette, 0, '#7d7d7d'),
      [pal(palette, 1, '#6a6a6a'), pal(palette, 2, '#8f8f8f')], 10, 3.6);
    p.speckle('#5f5f5f', 8, 1);
  };
  PATTERNS.cobble = function (p, palette) {
    p.fill(pal(palette, 1, '#4c4c4c'));
    var cells = [[0, 0, 5, 4], [5, 0, 6, 5], [11, 0, 5, 4], [0, 4, 4, 5],
      [4, 5, 6, 4], [10, 4, 6, 5], [0, 9, 6, 4], [6, 9, 5, 4], [11, 9, 5, 4],
      [0, 13, 5, 3], [5, 13, 6, 3], [11, 13, 5, 3]];
    for (var i = 0; i < cells.length; i++) {
      var c = cells[i];
      var tone = varyColor(pal(palette, 0, '#7a7a7a'), 0.16, p.rng);
      for (var y = c[1]; y < c[1] + c[3] - 1; y++) {
        for (var x = c[0]; x < c[0] + c[2] - 1; x++) {
          p.set(x, y, varyColor(tone, 0.07, p.rng));
        }
      }
      p.hline(c[0], c[1], c[2] - 1, shadeColor(tone, 1.22));
      p.vline(c[0], c[1], c[3] - 1, shadeColor(tone, 1.12));
    }
    p.speckle(pal(palette, 3, '#5a7a3a'), 5, 1); // moss hints
  };
  PATTERNS.bedrock = function (p, palette) {
    p.blotch(pal(palette, 0, '#565656'),
      [pal(palette, 1, '#222222'), pal(palette, 2, '#8a8a8a'), '#333333'], 16, 4);
    p.speckle('#111111', 14, 2);
  };
  PATTERNS.sand = function (p, palette) {
    p.noise(pal(palette, 0, '#dbd3a0'), 0.05,
      [pal(palette, 1, '#cfc48e'), pal(palette, 2, '#ece3b8')]);
    p.speckle('#b8ac72', 10, 1);
  };
  PATTERNS.gravel = function (p, palette) {
    p.noise(pal(palette, 0, '#8a7f7a'), 0.1);
    var tones = ['#6e625c', '#9a8d84', '#7a6a5e', '#a89a8c', '#5e564f'];
    for (var i = 0; i < 26; i++) {
      p.rect(rngInt(p.rng, 0, 14), rngInt(p.rng, 0, 14), 2, 2,
        varyColor(rngPick(p.rng, tones), 0.08, p.rng));
    }
  };
  PATTERNS.planks = function (p, palette) {
    p.planks(pal(palette, 0, '#a0824f'), pal(palette, 1, '#6e5836'), 4);
  };
  PATTERNS.log_side = function (p, palette) {
    p.bark(pal(palette, 0, '#6b5334'), pal(palette, 1, '#4a3823'),
      pal(palette, 2, '#8a6f47'));
  };
  PATTERNS.log_top = function (p, palette) {
    p.rings(pal(palette, 2, '#b09a63'), pal(palette, 0, '#8a744a'),
      pal(palette, 1, '#5d4a2e'));
  };
  PATTERNS.leaves = function (p, palette) {
    p.noise(pal(palette, 0, '#3e8f2f'), 0.16,
      [pal(palette, 1, '#2c6b20'), pal(palette, 2, '#57b03f')]);
    // Cut-out holes (alpha test discards these in fancy mode).
    for (var i = 0; i < 30; i++) {
      var x = rngInt(p.rng, 0, 15), y = rngInt(p.rng, 0, 15);
      p.set(x, y, [0, 0, 0, 0]);
      if (p.rng() < 0.35) p.set(x + 1, y, [0, 0, 0, 0]);
    }
    p.speckle(pal(palette, 2, '#6cc24e'), 16, 1);
  };
  PATTERNS.glass = function (p, palette) {
    p.clear();
    var frame = pal(palette, 0, '#dff2f5');
    p.frame(0, 0, 16, 16, frame, 1);
    // Diagonal shine streaks.
    for (var i = 0; i < 6; i++) p.blend(3 + i, 10 - i, '#ffffff', 0.55);
    for (var j = 0; j < 4; j++) p.blend(9 + j, 13 - j, '#ffffff', 0.4);
    p.blend(1, 1, frame, 0.5); p.blend(14, 14, frame, 0.5);
  };
  PATTERNS.brick = function (p, palette) {
    p.bricks(pal(palette, 0, '#96604f'), pal(palette, 1, '#b8a898'), 4, 8);
  };
  PATTERNS.stone_brick = function (p, palette) {
    p.bricks(pal(palette, 0, '#7a7a7a'), pal(palette, 1, '#555555'), 4, 8);
    p.cracks('#4a4a4a', 2, 5);
    p.speckle('#5a7a3a', 4, 1);
  };
  PATTERNS.sandstone_side = function (p, palette) {
    p.noise(pal(palette, 0, '#d8cfa3'), 0.04,
      [pal(palette, 1, '#c9bd8d'), pal(palette, 2, '#e8dfba')]);
    p.hline(0, 0, 16, pal(palette, 2, '#efe6c4'));
    p.hline(0, 11, 16, pal(palette, 1, '#bfae7c'));
    p.hline(0, 12, 16, pal(palette, 1, '#bfae7c'));
    // Carved glyph-ish marks in the middle band.
    var ink = shadeColor(pal(palette, 0, '#d8cfa3'), 0.72);
    p.frame(2, 3, 5, 6, ink, 1); p.set(4, 5, ink); p.set(4, 6, ink);
    p.frame(9, 3, 5, 6, ink, 1); p.hline(10, 5, 3, ink); p.set(11, 7, ink);
  };
  PATTERNS.sandstone_top = function (p, palette) {
    p.noise(pal(palette, 0, '#d8cfa3'), 0.04);
    p.frame(0, 0, 16, 16, pal(palette, 1, '#bfb07e'), 1);
    p.frame(3, 3, 10, 10, shadeColor(pal(palette, 0, '#d8cfa3'), 0.85), 1);
  };
  PATTERNS.ore = function (p, palette) {
    PATTERNS.stone(p, ['#7d7d7d', '#6a6a6a', '#8f8f8f']);
    p.clusters(pal(palette, 0, '#333333'), pal(palette, 2, '#777777'), 5);
  };
  PATTERNS.ore_deepslate = function (p, palette) {
    PATTERNS.deepslate(p, palette);
    p.clusters(pal(palette, 3, '#dddddd'), pal(palette, 4, '#ffffff'), 5);
  };
  PATTERNS.deepslate = function (p, palette) {
    p.stripes([pal(palette, 0, '#4a4a52'), pal(palette, 1, '#3d3d45'),
      pal(palette, 2, '#565660')], 2, false);
    for (var i = 0; i < 40; i++) {
      p.blend(rngInt(p.rng, 0, 15), rngInt(p.rng, 0, 15), '#2e2e36', 0.5);
    }
  };
  PATTERNS.wool = function (p, palette) {
    p.weave(pal(palette, 0, '#e8e8e8'), pal(palette, 1, '#b8b8b8'));
  };
  PATTERNS.concrete = function (p, palette) {
    p.noise(pal(palette, 0, '#9a9a9a'), 0.03);
    p.speckle(shadeColor(pal(palette, 0, '#9a9a9a'), 0.92), 8, 1);
  };
  PATTERNS.concrete_powder = function (p, palette) {
    p.noise(pal(palette, 0, '#9a9a9a'), 0.09,
      [shadeColor(pal(palette, 0, '#9a9a9a'), 0.88),
       shadeColor(pal(palette, 0, '#9a9a9a'), 1.1)]);
  };
  PATTERNS.terracotta = function (p, palette) {
    p.noise(pal(palette, 0, '#985e43'), 0.06,
      [pal(palette, 1, '#8a5138'), pal(palette, 2, '#a86a4c')]);
    p.speckle(shadeColor(pal(palette, 0, '#985e43'), 0.8), 6, 1);
  };
  PATTERNS.glazed_terracotta = function (p, palette) {
    var base = pal(palette, 0, '#985e43'), acc = pal(palette, 3, '#e8d8b8');
    p.noise(base, 0.04);
    p.frame(0, 0, 16, 16, acc, 1);
    p.frame(3, 3, 10, 10, acc, 1);
    p.circle(7.5, 7.5, 2.4, acc, true);
    p.circle(7.5, 7.5, 1.2, base, true);
    p.set(0, 0, acc); p.set(15, 0, acc); p.set(0, 15, acc); p.set(15, 15, acc);
    p.line(0, 8, 3, 8, acc); p.line(12, 8, 15, 8, acc);
    p.line(8, 0, 8, 3, acc); p.line(8, 12, 8, 15, acc);
  };
  PATTERNS.bookshelf = function (p, palette) {
    p.planks(pal(palette, 0, '#a0824f'), pal(palette, 1, '#6e5836'), 4);
    var spineColors = ['#a83a32', '#3a5ea8', '#3f8f4f', '#c9a13b', '#7a3a8f',
      '#b86a2a', '#2a7a7a', '#8f2a4a'];
    var shelves = [1, 9];
    for (var s = 0; s < shelves.length; s++) {
      var y0 = shelves[s];
      p.rect(0, y0, 16, 6, '#3a2c1c');
      var x = 0;
      while (x < 15) {
        var w = rngInt(p.rng, 1, 3);
        var col = rngPick(p.rng, spineColors);
        for (var yy = y0; yy < y0 + 6; yy++) {
          for (var xx = x; xx < Math.min(16, x + w); xx++) {
            p.set(xx, yy, varyColor(col, 0.08, p.rng));
          }
        }
        p.hline(x, y0 + 1, w, '#e8d8a8'); // gilt band
        if (p.rng() < 0.5) p.hline(x, y0 + 4, w, '#e8d8a8');
        x += w + (p.rng() < 0.2 ? 1 : 0);
      }
    }
  };
  PATTERNS.furnace_front = function (p, palette) {
    PATTERNS.cobble(p, ['#7a7a7a', '#4c4c4c', '#8a8a8a']);
    p.rect(3, 6, 10, 7, '#1c1c1c');
    p.frame(3, 6, 10, 7, '#3a3a3a', 1);
    // Ember glow at the mouth bottom (lit variant uses brighter palette).
    var ember = pal(palette, 3, '#5a3a22');
    for (var x = 4; x < 12; x++) {
      if (p.rng() < 0.8) p.set(x, 11, varyColor(ember, 0.25, p.rng));
      if (p.rng() < 0.4) p.set(x, 10, varyColor(ember, 0.3, p.rng));
    }
    p.hline(3, 4, 10, '#4c4c4c');
  };
  PATTERNS.crafting_top = function (p, palette) {
    p.planks(pal(palette, 0, '#a0824f'), pal(palette, 1, '#6e5836'), 4);
    var ink = '#4a3823';
    p.frame(2, 2, 12, 12, ink, 1);
    p.vline(6, 2, 12, ink); p.vline(10, 2, 12, ink);
    p.hline(2, 6, 12, ink); p.hline(2, 10, 12, ink);
  };
  PATTERNS.crafting_side = function (p, palette) {
    p.planks(pal(palette, 0, '#a0824f'), pal(palette, 1, '#6e5836'), 4);
    p.frame(1, 1, 6, 6, '#5d4a2e', 1); // saw silhouette block
    p.line(2, 5, 6, 2, '#c8c8c8'); p.line(2, 6, 6, 3, '#9a9a9a');
    p.frame(9, 1, 6, 6, '#5d4a2e', 1); // hammer block
    p.rect(11, 2, 3, 2, '#7a7a7a'); p.vline(12, 4, 3, '#6e5836');
  };
  PATTERNS.tnt_side = function (p, palette) {
    p.noise(pal(palette, 0, '#db4a2a'), 0.08,
      [pal(palette, 1, '#c23d22'), '#e85f3a']);
    p.rect(0, 5, 16, 6, '#e8e0d0');
    p.hline(0, 5, 16, '#2a2a2a'); p.hline(0, 10, 16, '#2a2a2a');
    // Blocky "TNT" lettering.
    var ink = '#1c1c1c';
    p.hline(1, 6, 3, ink); p.vline(2, 6, 4, ink);            // T
    p.vline(6, 6, 4, ink); p.vline(9, 6, 4, ink);
    p.set(7, 7, ink); p.set(8, 8, ink);                        // N
    p.hline(12, 6, 3, ink); p.vline(13, 6, 4, ink);           // T
  };
  PATTERNS.tnt_top = function (p, palette) {
    p.noise(pal(palette, 0, '#db4a2a'), 0.08);
    p.frame(2, 2, 12, 12, '#e8e0d0', 1);
    p.rect(6, 6, 4, 4, '#2a2a2a');
    p.set(7, 7, '#f2c93b'); p.set(8, 8, '#f2c93b');
  };
  PATTERNS.pumpkin_side = function (p, palette) {
    for (var x = 0; x < TILE; x++) {
      var rib = (x % 4 === 0) ? 0.78 : (x % 4 === 2 ? 1.1 : 1);
      for (var y = 0; y < TILE; y++) {
        p.set(x, y, shadeColor(varyColor(pal(palette, 0, '#c98a1d'), 0.05, p.rng), rib));
      }
    }
    p.hline(0, 0, 16, pal(palette, 1, '#a86f14'));
  };
  PATTERNS.pumpkin_face = function (p, palette) {
    PATTERNS.pumpkin_side(p, palette);
    var ink = pal(palette, 3, '#2a1c08');
    p.rect(2, 5, 3, 3, ink); p.rect(11, 5, 3, 3, ink);      // eyes
    p.rect(7, 8, 2, 2, ink);                                 // nose
    p.rect(3, 11, 10, 3, ink);                               // grin
    p.set(5, 11, pal(palette, 0, '#c98a1d'));
    p.set(10, 11, pal(palette, 0, '#c98a1d'));
    p.set(7, 13, pal(palette, 0, '#c98a1d'));
  };
  PATTERNS.melon_side = function (p, palette) {
    for (var x = 0; x < TILE; x++) {
      var stripe = (x % 4 < 2);
      for (var y = 0; y < TILE; y++) {
        var wobble = Math.sin(y * 0.7 + x) > 0.6;
        var c = stripe !== wobble ? pal(palette, 0, '#6a9a2e') : pal(palette, 1, '#4a7420');
        p.set(x, y, varyColor(c, 0.06, p.rng));
      }
    }
  };
  PATTERNS.cactus = function (p, palette) {
    for (var x = 0; x < TILE; x++) {
      var rib = (x % 4 === 0) ? 0.75 : 1;
      for (var y = 0; y < TILE; y++) {
        p.set(x, y, shadeColor(varyColor(pal(palette, 0, '#3d7a2e'), 0.05, p.rng), rib));
      }
    }
    p.speckle('#e8e8c8', 12, 1); // spines
  };
  PATTERNS.door = function (p, palette) {
    p.planks(pal(palette, 0, '#a0824f'), pal(palette, 1, '#6e5836'), 4);
    var ink = pal(palette, 1, '#5d4a2e');
    p.frame(2, 1, 12, 6, ink, 1);
    p.frame(2, 9, 12, 6, ink, 1);
    p.rect(12, 7, 2, 2, '#3a3a3a'); // handle
    p.set(12, 7, '#c8c8c8');
  };
  PATTERNS.door_iron = function (p, palette) {
    p.noise(pal(palette, 0, '#c8c8c8'), 0.04);
    var ink = '#6e6e6e';
    p.frame(1, 1, 14, 14, ink, 1);
    p.rect(4, 2, 8, 4, '#2e3a40'); // window
    p.vline(8, 2, 4, ink);
    p.rect(12, 8, 2, 2, '#3a3a3a');
    p.speckle('#8a8a8a', 6, 1);
  };
  PATTERNS.ladder = function (p, palette) {
    p.clear();
    var wood = pal(palette, 0, '#a0824f'), dark = pal(palette, 1, '#6e5836');
    for (var y = 0; y < TILE; y++) {
      p.set(2, y, varyColor(wood, 0.08, p.rng));
      p.set(13, y, varyColor(wood, 0.08, p.rng));
    }
    [2, 6, 10, 14].forEach(function (ry) {
      p.hline(2, ry, 12, wood);
      p.hline(2, ry + 1 > 15 ? ry : ry, 12, wood);
      p.set(2, ry, dark); p.set(13, ry, dark);
    });
  };
  PATTERNS.rail = function (p, palette) {
    p.clear();
    var tie = pal(palette, 1, '#6e5836'), steel = pal(palette, 0, '#9a9a9a');
    [1, 5, 9, 13].forEach(function (ty) { p.rect(2, ty, 12, 2, tie); });
    p.vline(3, 0, 16, steel); p.vline(12, 0, 16, steel);
    p.vline(4, 0, 16, shadeColor(steel, 1.25));
    p.vline(11, 0, 16, shadeColor(steel, 1.25));
    if (palette && palette[3]) { // powered / detector accent
      p.vline(7, 0, 16, palette[3]); p.vline(8, 0, 16, palette[3]);
    }
  };
  PATTERNS.crop = function (p, palette, desc) {
    // Growth stage comes from the descriptor (crop_0 .. crop_7): taller,
    // denser, and more golden as stage rises.
    p.clear();
    var stage = clamp((desc && desc.stage) || 0, 0, 7);
    var h = 3 + Math.round(stage * 1.7);
    var green = pal(palette, 0, '#5a9a2e');
    var gold = pal(palette, 3, '#d8b84a');
    var stalks = 4 + stage;
    for (var i = 0; i < stalks; i++) {
      var x = 1 + Math.floor((i / stalks) * 14) + rngInt(p.rng, 0, 1);
      var top = 15 - h + rngInt(p.rng, -1, 1);
      for (var y = 15; y >= top; y--) {
        var t = (15 - y) / Math.max(1, h);
        var c = mixColor(green, gold, clamp01((stage - 4) / 3) * t);
        p.set(x, y, varyColor(c, 0.1, p.rng));
        if (y % 3 === 0 && p.rng() < 0.7) p.set(x + (p.rng() < 0.5 ? -1 : 1), y, varyColor(green, 0.12, p.rng));
      }
      if (stage >= 6) { // grain head
        p.set(x - 1, top, gold); p.set(x + 1, top, gold); p.set(x, top - 1, gold);
      }
    }
  };
  PATTERNS.flower = function (p, palette) {
    p.clear();
    var stem = '#3d7a2e', petal = pal(palette, 0, '#d94a6a');
    var centre = pal(palette, 3, '#f2d13b');
    p.vline(7, 8, 8, stem); p.vline(8, 10, 6, shadeColor(stem, 0.85));
    p.set(5, 12, stem); p.set(6, 12, stem); p.set(10, 13, stem); p.set(9, 13, stem);
    p.circle(7.5, 5, 3.2, petal, true);
    p.circle(7.5, 5, 1.6, centre, true);
    p.speckle(shadeColor(petal, 1.2), 5, 1);
  };
  PATTERNS.tall_grass = function (p, palette) {
    p.clear();
    var base = pal(palette, 0, '#6aa84f');
    for (var i = 0; i < 26; i++) {
      var x = rngInt(p.rng, 0, 15);
      var h = rngInt(p.rng, 6, 15);
      var lean = rngPick(p.rng, [-1, 0, 0, 1]);
      for (var y = 15; y > 15 - h; y--) {
        p.set(x + (y < 8 ? lean : 0), y, varyColor(base, 0.16, p.rng));
      }
    }
  };
  PATTERNS.sapling = function (p, palette) {
    p.clear();
    p.vline(7, 9, 7, '#6e5836'); p.vline(8, 11, 5, '#5d4a2e');
    p.circle(7.5, 6, 4, pal(palette, 0, '#3e8f2f'), true);
    p.circle(5, 8, 2.4, shadeColor(pal(palette, 0, '#3e8f2f'), 1.15), true);
    p.circle(10, 8, 2.4, shadeColor(pal(palette, 0, '#3e8f2f'), 0.85), true);
    for (var i = 0; i < 10; i++) p.set(rngInt(p.rng, 3, 12), rngInt(p.rng, 2, 9), [0, 0, 0, 0]);
  };
  PATTERNS.water = function (p, palette) {
    var base = pal(palette, 0, '#3f76e4');
    for (var y = 0; y < TILE; y++) {
      for (var x = 0; x < TILE; x++) {
        var wave = Math.sin(x * 0.8 + y * 1.7) * 0.5 + Math.sin((x + y) * 0.5) * 0.5;
        var c = shadeColor(base, 0.92 + wave * 0.14);
        if (wave > 0.82) c = mixColor(c, '#cfe4ff', 0.45);
        c[3] = 0.78;
        p.set(x, y, c);
      }
    }
  };
  PATTERNS.lava = function (p, palette) {
    var base = pal(palette, 0, '#e25822');
    p.blotch(base, ['#f28c1d', '#c23d10', '#f6c93b'], 16, 3.4);
    for (var i = 0; i < TILE * TILE; i++) {
      var idx = i * 4;
      p.px[idx + 3] = 1;
    }
    p.speckle('#ffe27a', 14, 1);
    p.cracks('#8f2408', 3, 7);
  };
  PATTERNS.snow = function (p, palette) {
    p.noise(pal(palette, 0, '#f2fbfb'), 0.03,
      [pal(palette, 1, '#e2f0f2'), '#ffffff']);
    p.speckle('#ffffff', 18, 1);
  };
  PATTERNS.ice = function (p, palette) {
    p.noise(pal(palette, 0, '#a8c8e8'), 0.05,
      [pal(palette, 1, '#8fb4dc'), pal(palette, 2, '#c4dcf2')]);
    p.cracks('#e8f4ff', 5, 8);
    p.cracks('#7aa4cc', 3, 6);
    for (var i = 0; i < TILE * TILE; i++) p.px[i * 4 + 3] = 0.88;
  };
  PATTERNS.obsidian = function (p, palette) {
    p.blotch(pal(palette, 0, '#1a1226'),
      [pal(palette, 1, '#0e0a18'), pal(palette, 2, '#2e2145'), '#241a38'], 14, 3.4);
    p.cracks('#4a3570', 4, 7); // violet shards
    p.speckle('#5e4a8a', 8, 1);
  };
  PATTERNS.glowstone = function (p, palette) {
    p.fill(pal(palette, 1, '#8a5a22'));
    for (var cy = 0; cy < 4; cy++) {
      for (var cx = 0; cx < 4; cx++) {
        var tone = varyColor(pal(palette, 0, '#f7c873'), 0.18, p.rng);
        p.rect(cx * 4, cy * 4, 3, 3, tone);
        p.set(cx * 4 + 1, cy * 4 + 1, '#fff2c8');
      }
    }
    p.speckle('#ffdf8a', 12, 1);
  };
  PATTERNS.redstone_wire = function (p, palette, desc) {
    p.clear();
    var col = pal(palette, 0, '#c01616');
    var shape = (desc && desc.shape) || 'dot';
    if (shape === 'cross' || shape === 'line_h') p.rect(0, 7, 16, 2, col);
    if (shape === 'cross' || shape === 'line_v') p.rect(7, 0, 2, 16, col);
    p.rect(6, 6, 4, 4, col);
    p.rect(7, 7, 2, 2, shadeColor(col, 1.35));
    p.speckle(shadeColor(col, 0.7), 6, 1);
  };
  PATTERNS.lamp = function (p, palette, desc) {
    var on = desc && desc.on;
    p.frame(0, 0, 16, 16, '#4a3a22', 2);
    if (on) {
      p.rect(2, 2, 12, 12, pal(palette, 0, '#f7c873'));
      p.circle(7.5, 7.5, 3.4, '#fff2c8', true);
      p.speckle('#ffdf8a', 10, 1);
    } else {
      p.rect(2, 2, 12, 12, pal(palette, 0, '#8a6a42'));
      p.frame(4, 4, 8, 8, '#6e5836', 1);
      for (var i = 0; i < 24; i++) {
        p.blend(rngInt(p.rng, 2, 13), rngInt(p.rng, 2, 13), '#5d4a2e', 0.4);
      }
    }
  };
  PATTERNS.piston_head = function (p, palette) {
    p.planks(pal(palette, 0, '#b89a63'), pal(palette, 1, '#8a744a'), 4);
    p.frame(0, 0, 16, 16, '#6e5836', 1);
    p.frame(3, 3, 10, 10, '#8a744a', 1);
  };
  PATTERNS.piston_side = function (p, palette) {
    PATTERNS.cobble(p, ['#8a8a8a', '#5a5a5a', '#9a9a9a']);
    p.rect(0, 0, 16, 4, pal(palette, 0, '#b89a63'));
    p.hline(0, 4, 16, '#6e5836');
  };
  PATTERNS.bed_top = function (p, palette) {
    p.weave(pal(palette, 0, '#b02e26'), pal(palette, 1, '#7a1f1a'));
    p.rect(0, 0, 16, 5, '#f2f2f2'); // pillow
    p.frame(1, 1, 14, 4, '#c8c8c8', 1);
    p.hline(0, 5, 16, shadeColor(pal(palette, 0, '#b02e26'), 0.7));
  };
  PATTERNS.bed_side = function (p, palette) {
    p.rect(0, 0, 16, 7, pal(palette, 0, '#b02e26'));
    p.rect(0, 0, 5, 5, '#f2f2f2');
    p.rect(0, 7, 16, 5, '#8a6a42');
    p.hline(0, 9, 16, '#6e5836'); p.hline(0, 11, 16, '#6e5836');
    p.rect(1, 12, 2, 4, '#5d4a2e'); p.rect(13, 12, 2, 4, '#5d4a2e');
  };
  PATTERNS.sign = function (p, palette) {
    p.planks(pal(palette, 0, '#b89a63'), pal(palette, 1, '#8a744a'), 4);
    p.frame(0, 0, 16, 16, '#6e5836', 1);
    // Faint carved text lines.
    [4, 7, 10].forEach(function (y) {
      var x = 2;
      while (x < 12) {
        var w = rngInt(p.rng, 2, 4);
        p.hline(x, y, w, '#5d4a2e');
        x += w + 1;
      }
    });
  };
  PATTERNS.chest = function (p, palette) {
    p.planks(pal(palette, 0, '#9a7a4a'), pal(palette, 1, '#6e5836'), 4);
    var ink = '#4a3823';
    p.frame(0, 0, 16, 16, ink, 1);
    p.hline(0, 5, 16, ink);
    p.rect(7, 4, 2, 4, '#c8c8c8'); // latch
    p.set(7, 5, '#3a3a3a'); p.set(8, 5, '#3a3a3a');
  };
  PATTERNS.chest_top = function (p, palette) {
    p.planks(pal(palette, 0, '#9a7a4a'), pal(palette, 1, '#6e5836'), 4);
    p.frame(0, 0, 16, 16, '#4a3823', 1);
    p.frame(3, 3, 10, 10, '#6e5836', 1);
  };
  PATTERNS.farmland = function (p, palette, desc) {
    var wet = desc && desc.wet;
    var base = wet ? '#4a3421' : pal(palette, 0, '#6e4f35');
    for (var y = 0; y < TILE; y++) {
      var furrow = (y % 4 === 3);
      for (var x = 0; x < TILE; x++) {
        var c = furrow ? shadeColor(base, 0.68) : varyColor(base, 0.1, p.rng);
        p.set(x, y, c);
      }
    }
    p.speckle(wet ? '#5d4330' : '#8a6a48', 14, 1);
  };
  PATTERNS.mycelium_top = function (p, palette) {
    p.blotch(pal(palette, 0, '#7a6a72'),
      [pal(palette, 1, '#5e5058'), pal(palette, 2, '#97858e'), '#6a5a66'], 16, 3);
    p.speckle('#b8a8b2', 10, 1);
  };
  PATTERNS.podzol_top = function (p, palette) {
    p.noise(pal(palette, 0, '#6b4a2f'), 0.12,
      [pal(palette, 1, '#54381f'), pal(palette, 2, '#7f5a3a')]);
    p.speckle('#8a6a48', 12, 1);
    p.speckle('#3d7a2e', 6, 1);
  };
  PATTERNS.prismarine = function (p, palette) {
    p.bricks(pal(palette, 0, '#5f9c8f'), pal(palette, 1, '#477a6e'), 4, 8);
    p.speckle('#8fd0c0', 10, 1);
    p.speckle('#3a6a5e', 6, 1);
  };
  PATTERNS.coral = function (p, palette) {
    p.clear();
    var col = pal(palette, 0, '#e06a8a');
    // Branching fan coral silhouette.
    function branch(x, y, dx, len, depth) {
      for (var i = 0; i < len; i++) {
        p.set(x, y, varyColor(col, 0.12, p.rng));
        p.set(x + 1, y, varyColor(col, 0.12, p.rng));
        y--; x += dx;
        if (y < 0) return;
      }
      if (depth > 0) {
        branch(x, y, -1, Math.max(2, len - 2), depth - 1);
        branch(x, y, 1, Math.max(2, len - 2), depth - 1);
        branch(x, y, 0, Math.max(2, len - 1), depth - 1);
      }
    }
    branch(7, 15, 0, 5, 2);
    p.speckle(shadeColor(col, 1.25), 10, 1);
  };
  PATTERNS.kelp = function (p, palette) {
    p.clear();
    var col = pal(palette, 0, '#3d7a2e');
    for (var y = 0; y < TILE; y++) {
      var sway = Math.round(Math.sin(y * 0.55) * 2);
      p.set(7 + sway, y, varyColor(col, 0.1, p.rng));
      p.set(8 + sway, y, shadeColor(col, 0.85));
      if (y % 3 === 0) {
        p.set(5 + sway, y, varyColor(col, 0.15, p.rng));
        p.set(6 + sway, y, varyColor(col, 0.15, p.rng));
        p.set(10 + sway, y + 1 > 15 ? y : y + 1, varyColor(col, 0.15, p.rng));
      }
    }
  };
  PATTERNS.bamboo = function (p, palette) {
    p.clear();
    var col = pal(palette, 0, '#b8c95e'), dark = pal(palette, 1, '#7a8f3a');
    for (var y = 0; y < TILE; y++) {
      var node = (y % 5 === 4);
      p.rect(6, y, 4, 1, node ? dark : varyColor(col, 0.06, p.rng));
    }
    p.set(4, 3, col); p.set(5, 3, col); p.set(11, 7, col); p.set(10, 7, col);
    p.set(4, 9, col); p.set(11, 12, col);
  };
  PATTERNS.lantern = function (p, palette) {
    p.fill('#3a3a3a');
    p.rect(3, 3, 10, 10, pal(palette, 0, '#f7c873'));
    p.circle(7.5, 7.5, 2.6, '#fff2c8', true);
    p.frame(3, 3, 10, 10, '#2a2a2a', 1);
    p.vline(5, 3, 10, '#2a2a2a'); p.vline(10, 3, 10, '#2a2a2a');
    p.hline(5, 1, 6, '#2a2a2a'); p.hline(5, 14, 6, '#2a2a2a');
  };
  PATTERNS.campfire = function (p, palette) {
    p.clear();
    // Crossed logs.
    p.line(2, 13, 13, 10, '#6b5334'); p.line(2, 14, 13, 11, '#5d4a2e');
    p.line(13, 13, 2, 10, '#7a5f3d'); p.line(13, 14, 2, 11, '#6b5334');
    p.circle(5, 12, 1.4, '#b09a63', true); p.circle(11, 12, 1.4, '#b09a63', true);
    // Flames.
    var flame = pal(palette, 0, '#f28c1d');
    for (var i = 0; i < 22; i++) {
      var x = rngInt(p.rng, 5, 10), y = rngInt(p.rng, 3, 10);
      var t = (10 - y) / 7;
      if (Math.abs(x - 7.5) < 3 - t * 2) {
        p.set(x, y, mixColor(flame, '#ffe27a', t * p.rng()));
      }
    }
    p.speckle('#c23d10', 6, 1);
  };
  PATTERNS.barrel_side = function (p, palette) {
    for (var x = 0; x < TILE; x++) {
      var stave = (x % 4 === 3) ? 0.72 : 1;
      for (var y = 0; y < TILE; y++) {
        p.set(x, y, shadeColor(varyColor(pal(palette, 0, '#8a6a42'), 0.06, p.rng), stave));
      }
    }
    p.hline(0, 2, 16, '#4a4a4a'); p.hline(0, 13, 16, '#4a4a4a'); // hoops
  };
  PATTERNS.barrel_top = function (p, palette) {
    p.planks(pal(palette, 0, '#8a6a42'), pal(palette, 1, '#5d4a2e'), 4);
    p.frame(0, 0, 16, 16, '#4a4a4a', 1);
    p.circle(7.5, 7.5, 3, '#6e5836', false);
  };
  PATTERNS.beehive = function (p, palette) {
    p.stripes([pal(palette, 0, '#c9982e'), pal(palette, 1, '#a87c22'),
      pal(palette, 2, '#e0b04a')], 3, false);
    p.speckle('#8a6416', 12, 1);
    if (palette && palette[3]) p.rect(6, 6, 4, 3, '#3a2c10'); // entrance
  };
  PATTERNS.honey = function (p, palette) {
    p.blotch(pal(palette, 0, '#e8a81c'),
      ['#f6c93b', '#c98a12', '#ffdf6a'], 12, 3.6);
    for (var i = 0; i < TILE * TILE; i++) p.px[i * 4 + 3] = 0.92;
    p.speckle('#fff2a8', 10, 1);
  };
  PATTERNS.slime = function (p, palette) {
    p.noise(pal(palette, 0, '#6fc95e'), 0.07,
      [pal(palette, 1, '#57a848'), pal(palette, 2, '#8fe07a')]);
    p.frame(2, 2, 12, 12, shadeColor(pal(palette, 0, '#6fc95e'), 0.75), 1);
    for (var i = 0; i < TILE * TILE; i++) p.px[i * 4 + 3] = 0.72;
  };
  PATTERNS.copper = function (p, palette, desc) {
    // Oxidation stage 0 (bright) .. 3 (full verdigris).
    var stage = clamp((desc && desc.stage) || 0, 0, 3);
    var bases = ['#c06a4a', '#b87a5a', '#6aa88f', '#4f9c84'];
    var accents = ['#d98a63', '#7ab89c', '#4f9c84', '#6fc0a8'];
    p.noise(bases[stage], 0.07);
    // Patina blotches proportional to oxidation stage.
    for (var i = 0; i < stage * 7; i++) {
      var cx = rngInt(p.rng, 0, 15), cy = rngInt(p.rng, 0, 15);
      p.circle(cx, cy, rngRange(p.rng, 1, 2.6), accents[stage], true);
    }
    p.frame(0, 0, 16, 16, shadeColor(bases[stage], 0.8), 1);
    p.set(1, 1, '#5a5a5a'); p.set(14, 1, '#5a5a5a');
    p.set(1, 14, '#5a5a5a'); p.set(14, 14, '#5a5a5a'); // rivets
  };
  PATTERNS.amethyst = function (p, palette) {
    p.blotch(pal(palette, 0, '#8a6ac0'),
      [pal(palette, 1, '#6e4ea8'), pal(palette, 2, '#b08ae0'), '#7a5ab5'], 14, 3);
    // Crystal facets: bright triangles.
    for (var i = 0; i < 6; i++) {
      var x = rngInt(p.rng, 1, 12), y = rngInt(p.rng, 1, 12);
      p.set(x, y, '#e0ccff'); p.set(x + 1, y + 1, '#c9a8f2');
      p.set(x, y + 1, '#a87fd8'); p.set(x + 1, y, '#b894e8');
    }
    p.speckle('#ffffff', 6, 1);
  };
  PATTERNS.sculk = function (p, palette) {
    p.blotch(pal(palette, 0, '#0e2a30'),
      [pal(palette, 1, '#081a20'), '#14383f', '#0a2229'], 14, 3.4);
    // Glowing teal veins: branching walks.
    for (var i = 0; i < 4; i++) {
      var x = rngInt(p.rng, 2, 13), y = rngInt(p.rng, 2, 13);
      for (var s = 0; s < 9; s++) {
        p.set(x, y, '#2ee8d8');
        if (p.rng() < 0.4) p.blend(x + 1, y, '#1a9c8f', 0.7);
        x = clamp(x + rngPick(p.rng, [-1, 0, 1]), 0, 15);
        y = clamp(y + rngPick(p.rng, [-1, 0, 1]), 0, 15);
      }
    }
    p.speckle('#b8fff5', 5, 1);
  };
  PATTERNS.cherry_leaves = function (p, palette) {
    p.noise(pal(palette, 0, '#f2b8d0'), 0.12,
      [pal(palette, 1, '#e89ab8'), pal(palette, 2, '#ffd6e6'), '#ffffff']);
    for (var i = 0; i < 22; i++) {
      p.set(rngInt(p.rng, 0, 15), rngInt(p.rng, 0, 15), [0, 0, 0, 0]);
    }
    p.speckle('#ffffff', 14, 1); // blossom highlights
  };
  PATTERNS.mangrove_roots = function (p, palette) {
    p.clear();
    var col = pal(palette, 0, '#5d4034');
    // Tangled root strands with mud between.
    for (var i = 0; i < 7; i++) {
      var x = rngInt(p.rng, 0, 14);
      for (var y = 0; y < TILE; y++) {
        p.set(x, y, varyColor(col, 0.14, p.rng));
        p.set(x + 1, y, shadeColor(col, 0.8));
        if (p.rng() < 0.25) x = clamp(x + rngPick(p.rng, [-1, 1]), 0, 14);
      }
    }
    p.speckle('#3d7a2e', 8, 1); // moss
  };
  PATTERNS.metal_block = function (p, palette) {
    var base = pal(palette, 0, '#c8c8c8');
    p.noise(base, 0.035);
    p.frame(0, 0, 16, 16, shadeColor(base, 0.72), 1);
    p.frame(2, 2, 12, 12, shadeColor(base, 0.85), 1);
    p.hline(2, 2, 12, shadeColor(base, 1.18));
    p.vline(2, 2, 12, shadeColor(base, 1.1));
    p.speckle(shadeColor(base, 1.25), 6, 1);
  };
  PATTERNS.quartz = function (p, palette) {
    p.noise(pal(palette, 0, '#ece6da'), 0.03,
      [pal(palette, 1, '#ddd4c4'), '#f7f2e8']);
    p.vline(0, 0, 16, '#c9bfa8'); p.vline(15, 0, 16, '#c9bfa8');
    p.hline(0, 0, 16, '#f7f2e8'); p.hline(0, 15, 16, '#c9bfa8');
  };
  PATTERNS.quartz_pillar = function (p, palette) {
    for (var x = 0; x < TILE; x++) {
      var flute = (x % 4 === 0) ? 0.82 : (x % 4 === 2 ? 1.06 : 1);
      for (var y = 0; y < TILE; y++) {
        p.set(x, y, shadeColor(varyColor(pal(palette, 0, '#ece6da'), 0.03, p.rng), flute));
      }
    }
    p.hline(0, 0, 16, '#c9bfa8'); p.hline(0, 15, 16, '#c9bfa8');
  };
  PATTERNS.netherrack = function (p, palette) {
    p.blotch(pal(palette, 0, '#6e2727'),
      [pal(palette, 1, '#571d1d'), pal(palette, 2, '#863434'), '#4a1818'], 16, 3.2);
    p.speckle('#9a4444', 8, 1);
  };
  PATTERNS.soul_sand = function (p, palette) {
    p.noise(pal(palette, 0, '#5a4a3d'), 0.1,
      [pal(palette, 1, '#46382d'), pal(palette, 2, '#6e5a48')]);
    // Ghostly face impressions.
    p.rect(3, 4, 2, 3, '#33281f'); p.rect(11, 4, 2, 3, '#33281f');
    p.rect(6, 10, 4, 3, '#33281f');
  };
  PATTERNS.basalt = function (p, palette) {
    for (var x = 0; x < TILE; x++) {
      var tone = rngRange(p.rng, 0.85, 1.1);
      for (var y = 0; y < TILE; y++) {
        p.set(x, y, shadeColor(varyColor(pal(palette, 0, '#4a4348'), 0.05, p.rng), tone));
      }
    }
    p.speckle('#2e2a2e', 10, 1);
  };
  PATTERNS.end_stone = function (p, palette) {
    p.blotch(pal(palette, 0, '#dde39a'),
      [pal(palette, 1, '#c9cf82'), pal(palette, 2, '#eef2b8')], 12, 3.4);
    p.speckle('#a8ae6a', 8, 1);
  };
  PATTERNS.purpur = function (p, palette) {
    p.bricks(pal(palette, 0, '#b08ac0'), pal(palette, 1, '#8f6aa0'), 4, 8);
    p.speckle('#cba8dc', 8, 1);
  };
  PATTERNS.mushroom_block = function (p, palette) {
    p.noise(pal(palette, 0, '#b04a3a'), 0.08,
      [pal(palette, 1, '#96402f'), pal(palette, 2, '#c45a47')]);
    for (var i = 0; i < 5; i++) {
      p.circle(rngInt(p.rng, 2, 13), rngInt(p.rng, 2, 13),
        rngRange(p.rng, 1.2, 2.2), '#e8dcc8', true);
    }
  };
  PATTERNS.sponge = function (p, palette) {
    p.noise(pal(palette, 0, '#c9c95e'), 0.1,
      [pal(palette, 1, '#a8a848'), pal(palette, 2, '#e0e07a')]);
    for (var i = 0; i < 16; i++) {
      p.circle(rngInt(p.rng, 1, 14), rngInt(p.rng, 1, 14),
        rngRange(p.rng, 0.7, 1.4), '#8f8f3d', true);
    }
  };
  PATTERNS.clay = function (p, palette) {
    p.blotch(pal(palette, 0, '#9aa4b0'),
      [pal(palette, 1, '#88929e'), pal(palette, 2, '#aeb8c2')], 8, 4);
  };
  PATTERNS.mud = function (p, palette) {
    p.blotch(pal(palette, 0, '#5a4a3d'),
      [pal(palette, 1, '#46382d'), pal(palette, 2, '#6e5c4a')], 12, 3.4);
    p.speckle('#33281f', 10, 1);
  };
  PATTERNS.moss = function (p, palette) {
    p.noise(pal(palette, 0, '#5a7a3a'), 0.14,
      [pal(palette, 1, '#46602c'), pal(palette, 2, '#74a04c')]);
    p.speckle('#8fc25e', 16, 1);
  };
  PATTERNS.dripstone = function (p, palette) {
    p.stripes([pal(palette, 0, '#8a6a58'), pal(palette, 1, '#755848'),
      pal(palette, 2, '#a07e68')], 2, false);
    p.speckle('#5d4638', 8, 1);
  };
  PATTERNS.bone = function (p, palette) {
    p.noise(pal(palette, 0, '#e3dcc8'), 0.04);
    p.vline(3, 0, 16, '#c4bba2'); p.vline(12, 0, 16, '#c4bba2');
    p.hline(0, 0, 16, '#efe8d6'); p.hline(0, 15, 16, '#c4bba2');
  };
  PATTERNS.hay = function (p, palette) {
    for (var y = 0; y < TILE; y++) {
      for (var x = 0; x < TILE; x++) {
        var strand = Math.sin(x * 2.1 + y * 0.4) > 0.3;
        p.set(x, y, varyColor(strand ? pal(palette, 0, '#d8b84a') : '#b89a38', 0.08, p.rng));
      }
    }
    p.hline(0, 3, 16, '#8a6a22'); p.hline(0, 12, 16, '#8a6a22'); // twine
  };
  PATTERNS.enchanting = function (p, palette) {
    PATTERNS.obsidian(p, palette);
    p.rect(0, 0, 16, 3, '#3a2a52');
    p.speckle('#c9a8f2', 12, 1); // glyph sparkles
    p.set(7, 1, '#e0ccff'); p.set(8, 1, '#e0ccff');
  };
  PATTERNS.anvil = function (p, palette) {
    p.noise(pal(palette, 0, '#4a4a4e'), 0.05);
    p.hline(0, 0, 16, '#6a6a70'); p.hline(0, 15, 16, '#2e2e32');
    p.speckle('#7a7a80', 8, 1);
    p.cracks('#2a2a2e', 2, 5);
  };
  PATTERNS.torch = function (p, palette) {
    p.clear();
    p.rect(7, 6, 2, 10, '#6e5836'); // stick
    p.rect(6, 3, 4, 4, pal(palette, 0, '#f2a93b'));
    p.rect(7, 2, 2, 3, '#ffe27a');
    p.set(7, 1, '#fff6c8'); p.set(8, 1, '#fff6c8');
    p.set(6, 6, '#c23d10'); p.set(9, 6, '#c23d10');
  };
  PATTERNS.chain = function (p, palette) {
    p.clear();
    var col = pal(palette, 0, '#5a5a5e');
    for (var y = 0; y < TILE; y += 4) {
      p.frame(6, y, 4, 4, col, 1);
      p.set(7, y + 1, shadeColor(col, 1.3));
    }
  };
  PATTERNS.vine = function (p, palette) {
    p.clear();
    var col = pal(palette, 0, '#3d7a2e');
    for (var i = 0; i < 6; i++) {
      var x = rngInt(p.rng, 0, 14);
      var len = rngInt(p.rng, 6, 16);
      for (var y = 0; y < len; y++) {
        p.set(x, y, varyColor(col, 0.15, p.rng));
        if (y % 3 === 0) p.set(x + 1, y, varyColor(col, 0.2, p.rng));
        if (p.rng() < 0.15) x = clamp(x + rngPick(p.rng, [-1, 1]), 0, 14);
      }
    }
  };
  PATTERNS.cobweb = function (p, palette) {
    p.clear();
    var col = [0.92, 0.94, 0.96, 0.85];
    for (var i = 0; i < 8; i++) {
      var a = i * Math.PI / 4;
      p.line(7, 7, Math.round(7 + Math.cos(a) * 8), Math.round(7 + Math.sin(a) * 8), col);
    }
    [3, 5, 7].forEach(function (r) { p.circle(7.5, 7.5, r, col, false); });
  };
  PATTERNS.fire = function (p, palette) {
    p.clear();
    var base = pal(palette, 0, '#f28c1d');
    for (var y = 0; y < TILE; y++) {
      var t = y / 15; // 0 top .. 1 bottom
      var halfW = 2 + t * 5;
      for (var x = 0; x < TILE; x++) {
        var d = Math.abs(x - 7.5) / halfW;
        if (d < 1 && p.rng() < 1.15 - d) {
          var c = mixColor('#ffe27a', base, clamp01(d + (1 - t) * 0.4));
          if (t > 0.85 && p.rng() < 0.4) c = parseColor('#c23d10');
          c[3] = 0.92;
          p.set(x, y, c);
        }
      }
    }
  };
  PATTERNS.portal = function (p, palette) {
    p.blotch(pal(palette, 0, '#5a2a9c'),
      ['#3d1a70', '#7a44c9', '#2a1050'], 14, 3.6);
    for (var i = 0; i < TILE * TILE; i++) p.px[i * 4 + 3] = 0.82;
    p.speckle('#c9a8f2', 14, 1);
    p.cracks('#b894e8', 3, 8);
  };
  PATTERNS.bedrock_frame = function (p, palette) { PATTERNS.bedrock(p, palette); };
  PATTERNS.command = function (p, palette) {
    p.noise(pal(palette, 0, '#c9862e'), 0.05);
    p.frame(1, 1, 14, 14, '#6e4a16', 1);
    p.circle(7.5, 7.5, 3, '#e8b04a', false);
    p.set(7, 7, '#fff2c8'); p.set(8, 8, '#fff2c8');
  };
  PATTERNS.structure = function (p, palette) {
    p.noise(pal(palette, 0, '#8a7a8f'), 0.05);
    p.frame(0, 0, 16, 16, '#5a4a63', 1);
    p.line(0, 0, 15, 15, '#5a4a63'); p.line(15, 0, 0, 15, '#5a4a63');
  };
  PATTERNS.jigsaw = function (p, palette) {
    p.noise(pal(palette, 0, '#7a6a5a'), 0.06);
    p.frame(3, 3, 10, 10, '#4a3d30', 1);
    p.rect(7, 1, 2, 3, '#4a3d30'); p.rect(7, 12, 2, 3, '#4a3d30');
    p.rect(1, 7, 3, 2, '#4a3d30'); p.rect(12, 7, 3, 2, '#4a3d30');
  };
  PATTERNS.candle = function (p, palette) {
    p.clear();
    p.rect(6, 6, 4, 10, pal(palette, 0, '#ece2cc'));
    p.rect(6, 6, 4, 2, shadeColor(pal(palette, 0, '#ece2cc'), 0.88));
    p.set(7, 4, '#3a3a3a'); p.set(8, 4, '#3a3a3a');
    p.rect(7, 1, 2, 3, '#f6c93b');
    p.set(7, 0, '#fff2a8'); p.set(8, 0, '#fff2a8');
  };
  PATTERNS.flower_pot = function (p, palette) {
    p.clear();
    p.rect(4, 6, 8, 2, pal(palette, 0, '#a85a3a'));
    for (var y = 8; y < 15; y++) {
      var inset = Math.floor((y - 8) / 3);
      p.rect(4 + inset, y, 8 - inset * 2, 1, varyColor(pal(palette, 0, '#a85a3a'), 0.07, p.rng));
    }
    p.rect(5, 5, 6, 1, '#4a3421'); // soil
  };
  PATTERNS.skull = function (p, palette) {
    p.noise(pal(palette, 0, '#d8d8d0'), 0.05);
    p.rect(3, 5, 3, 4, '#1c1c1c'); p.rect(10, 5, 3, 4, '#1c1c1c'); // sockets
    p.rect(7, 9, 2, 3, '#1c1c1c'); // nose
    [4, 6, 8, 10].forEach(function (x) { p.vline(x, 13, 3, '#8a8a82'); }); // teeth
  };
  PATTERNS.cake_side = function (p, palette) {
    p.rect(0, 4, 16, 12, pal(palette, 0, '#e8d8b0'));
    p.rect(0, 4, 16, 4, '#f7f2e8'); // icing
    for (var x = 0; x < TILE; x += 3) p.set(x, 8, '#f7f2e8');
    p.speckle('#d94a6a', 6, 1); // berries in icing band rows
    p.hline(0, 15, 16, '#c9b88a');
  };
  PATTERNS.cake_top = function (p, palette) {
    p.fill('#f7f2e8');
    p.frame(0, 0, 16, 16, '#e0d4b8', 1);
    [[3, 3], [12, 3], [7, 7], [3, 12], [12, 12]].forEach(function (pt) {
      p.circle(pt[0], pt[1], 1.3, '#d94a6a', true);
      p.set(pt[0], pt[1] - 1, '#3d7a2e');
    });
  };
  PATTERNS.brewing = function (p, palette) {
    p.clear();
    p.rect(7, 2, 2, 9, '#8a8a8a');
    p.rect(2, 11, 12, 2, '#5a5a5a');
    p.circle(7.5, 13.5, 1.8, '#f28c1d', true);
    p.rect(3, 7, 2, 4, '#3f76e4'); p.rect(11, 7, 2, 4, '#c01616');
    p.set(3, 6, '#c8c8c8'); p.set(11, 6, '#c8c8c8');
  };
  PATTERNS.end_rod = function (p, palette) {
    p.clear();
    p.rect(7, 0, 2, 16, '#e8e4f2');
    p.rect(6, 6, 4, 4, '#ffffff');
    p.speckle('#c9b8f2', 6, 1);
  };
  PATTERNS.lightning_rod = function (p, palette) {
    p.clear();
    p.rect(7, 0, 2, 16, pal(palette, 0, '#c06a4a'));
    p.circle(7.5, 3, 2, shadeColor(pal(palette, 0, '#c06a4a'), 1.2), true);
    p.rect(5, 13, 6, 3, shadeColor(pal(palette, 0, '#c06a4a'), 0.8));
  };
  PATTERNS.dripstone_tip = function (p, palette) {
    p.clear();
    for (var y = 0; y < TILE; y++) {
      var halfW = Math.max(0, 5 - Math.floor(y / 2.4));
      p.rect(8 - halfW, y, halfW * 2, 1,
        varyColor(pal(palette, 0, '#8a6a58'), 0.08, p.rng));
    }
  };
  PATTERNS.azalea = function (p, palette) {
    PATTERNS.leaves(p, ['#4a7a3a', '#38602c', '#5e9a48']);
    p.speckle('#e89ab8', 18, 1); // pink blooms
    p.speckle('#ffffff', 6, 1);
  };
  PATTERNS.glow_berries = function (p, palette) {
    PATTERNS.vine(p, palette);
    for (var i = 0; i < 6; i++) {
      var x = rngInt(p.rng, 2, 13), y = rngInt(p.rng, 3, 13);
      p.rect(x, y, 2, 2, '#f6a83b');
      p.set(x, y, '#ffe27a');
    }
  };
  PATTERNS.hanging_roots = function (p, palette) {
    p.clear();
    var col = pal(palette, 0, '#7a5a42');
    for (var i = 0; i < 9; i++) {
      var x = rngInt(p.rng, 0, 15), len = rngInt(p.rng, 5, 15);
      for (var y = 0; y < len; y++) {
        p.set(x, y, varyColor(col, 0.14, p.rng));
        if (p.rng() < 0.12) x = clamp(x + rngPick(p.rng, [-1, 1]), 0, 15);
      }
    }
  };
  PATTERNS.spore_blossom = function (p, palette) {
    p.clear();
    p.circle(7.5, 8, 5, pal(palette, 0, '#d94a7a'), true);
    p.circle(7.5, 8, 2.6, '#f2c93b', true);
    p.speckle('#a82a52', 10, 1);
    p.rect(7, 0, 2, 4, '#3d7a2e');
  };
  PATTERNS.big_dripleaf = function (p, palette) {
    p.clear();
    p.vline(7, 8, 8, '#3d7a2e');
    for (var y = 0; y < 9; y++) {
      var halfW = Math.round(Math.sin(y / 8 * Math.PI) * 7);
      p.rect(8 - halfW, y, halfW * 2, 1, varyColor(pal(palette, 0, '#4a9a3a'), 0.08, p.rng));
    }
    p.vline(7, 0, 9, '#2c6b20');
  };
  PATTERNS.moss_carpet = function (p, palette) { PATTERNS.moss(p, palette); };
  PATTERNS.powder_snow = function (p, palette) {
    p.noise('#f7fcfd', 0.02);
    p.speckle('#e2f0f2', 10, 1);
    for (var i = 0; i < TILE * TILE; i++) p.px[i * 4 + 3] = 0.94;
  };
  PATTERNS.tinted_glass = function (p, palette) {
    p.fill([0.16, 0.14, 0.2, 0.72]);
    p.frame(0, 0, 16, 16, [0.3, 0.27, 0.38, 0.95], 1);
    for (var i = 0; i < 5; i++) p.blend(3 + i, 10 - i, '#8a7ab8', 0.35);
  };
  PATTERNS.light_block = function (p, palette) {
    p.clear();
    p.frame(5, 5, 6, 6, [1, 0.95, 0.6, 0.9], 1);
    p.set(7, 7, [1, 1, 0.85, 1]); p.set(8, 8, [1, 1, 0.85, 1]);
  };
  PATTERNS.barrier = function (p, palette) {
    p.clear();
    p.circle(7.5, 7.5, 6, [0.85, 0.2, 0.2, 0.9], false);
    p.line(3, 12, 12, 3, [0.85, 0.2, 0.2, 0.9]);
  };
  PATTERNS.jukebox = function (p, palette) {
    p.planks(pal(palette, 0, '#8a6a42'), pal(palette, 1, '#5d4a2e'), 4);
    p.frame(0, 0, 16, 16, '#4a3823', 1);
    p.rect(5, 9, 6, 3, '#2a2a2a');
  };
  PATTERNS.note_block = function (p, palette) {
    p.planks(pal(palette, 0, '#8a6a42'), pal(palette, 1, '#5d4a2e'), 4);
    p.frame(2, 2, 12, 12, '#5d4a2e', 1);
    p.circle(10, 10, 2, '#3a2c1c', true);
    p.vline(12, 4, 7, '#3a2c1c'); p.line(12, 4, 9, 6, '#3a2c1c');
  };
  PATTERNS.dispenser_front = function (p, palette) {
    PATTERNS.cobble(p, ['#7a7a7a', '#4c4c4c', '#8a8a8a']);
    p.circle(7.5, 7.5, 3.2, '#2a2a2a', true);
    p.circle(7.5, 7.5, 1.6, '#0e0e0e', true);
    p.circle(7.5, 7.5, 3.2, '#4c4c4c', false);
  };
  PATTERNS.dropper_front = function (p, palette) {
    PATTERNS.cobble(p, ['#7a7a7a', '#4c4c4c', '#8a8a8a']);
    p.rect(5, 5, 6, 6, '#2a2a2a');
    p.frame(5, 5, 6, 6, '#4c4c4c', 1);
  };
  PATTERNS.observer_front = function (p, palette) {
    PATTERNS.cobble(p, ['#6a6a6a', '#424242', '#7a7a7a']);
    p.rect(4, 5, 3, 3, '#c01616'); p.rect(9, 5, 3, 3, '#c01616');
    p.hline(5, 12, 6, '#2a2a2a');
  };
  PATTERNS.piston_top = function (p, palette) { PATTERNS.piston_head(p, palette); };
  PATTERNS.tnt_bottom = function (p, palette) { PATTERNS.tnt_top(p, palette); };
  PATTERNS.grass_path_top = function (p, palette) {
    p.noise(pal(palette, 0, '#a89058'), 0.08,
      [pal(palette, 1, '#94804a'), pal(palette, 2, '#bca468')]);
    p.speckle('#7cbd6b', 8, 1);
  };
  PATTERNS.grass_path_side = function (p, palette) {
    PATTERNS.grass_side(p, palette);
    p.rect(0, 0, 16, 2, pal(palette, 0, '#a89058'));
  };

  // ------------------------------------------- built-in texture registry
  // Descriptor: {pattern, palette:[base,dark,light,accent,accent2], stage,
  // shape, on, wet}. Sibling V.TEXTURES entries override these by name.
  var BUILTIN_TEXTURES = {};
  function regTex(name, pattern, palette, extra) {
    var d = { pattern: pattern, palette: palette || [] };
    if (extra) for (var k in extra) d[k] = extra[k];
    BUILTIN_TEXTURES[name] = d;
    return d;
  }
  (function buildBuiltinTextures() {
    regTex('grass_block_top', 'grass_top', ['#7cbd6b', '#5da34c', '#9ad67f']);
    regTex('grass_block_side', 'grass_side', ['#7cbd6b', '#5da34c', '#9ad67f', '#866043', '#6e4f35']);
    regTex('grass_top', 'grass_top', ['#7cbd6b', '#5da34c', '#9ad67f']);
    regTex('grass_side', 'grass_side', ['#7cbd6b', '#5da34c', '#9ad67f', '#866043', '#6e4f35']);
    regTex('dirt', 'dirt', ['#866043', '#6e4f35', '#9a7752']);
    regTex('coarse_dirt', 'dirt', ['#7a5a40', '#5d4330', '#8f6f50']);
    regTex('rooted_dirt', 'dirt', ['#866043', '#6e4f35', '#9a7752']);
    regTex('stone', 'stone', ['#7d7d7d', '#6a6a6a', '#8f8f8f']);
    regTex('smooth_stone', 'smooth', ['#9a9a9a']);
    regTex('cobblestone', 'cobble', ['#7a7a7a', '#4c4c4c', '#8a8a8a', '#5a7a3a']);
    regTex('mossy_cobblestone', 'cobble', ['#6e7a6a', '#424c42', '#7f8f7a', '#4a7a3a']);
    regTex('bedrock', 'bedrock', ['#565656', '#222222', '#8a8a8a']);
    regTex('sand', 'sand', ['#dbd3a0', '#cfc48e', '#ece3b8']);
    regTex('red_sand', 'sand', ['#be6620', '#a8551a', '#d67c32']);
    regTex('gravel', 'gravel', ['#8a7f7a']);
    regTex('clay', 'clay', ['#9aa4b0', '#88929e', '#aeb8c2']);
    regTex('mud', 'mud', ['#5a4a3d', '#46382d', '#6e5c4a']);
    regTex('moss_block', 'moss', ['#5a7a3a', '#46602c', '#74a04c']);
    regTex('snow', 'snow', ['#f2fbfb', '#e2f0f2', '#ffffff']);
    regTex('snow_block', 'snow', ['#f2fbfb', '#e2f0f2', '#ffffff']);
    regTex('powder_snow', 'powder_snow', []);
    regTex('ice', 'ice', ['#a8c8e8', '#8fb4dc', '#c4dcf2']);
    regTex('packed_ice', 'ice', ['#8fb8e0', '#7498c4', '#aacdf0']);
    regTex('blue_ice', 'ice', ['#6a9ad8', '#527cb5', '#8ab5e8']);
    regTex('obsidian', 'obsidian', ['#1a1226', '#0e0a18', '#2e2145']);
    regTex('crying_obsidian', 'obsidian', ['#241238', '#160a24', '#3d2060']);
    regTex('glowstone', 'glowstone', ['#f7c873', '#8a5a22']);
    regTex('netherrack', 'netherrack', ['#6e2727', '#571d1d', '#863434']);
    regTex('soul_sand', 'soul_sand', ['#5a4a3d', '#46382d', '#6e5a48']);
    regTex('soul_soil', 'mud', ['#4a3d33', '#382c24', '#5a4a3d']);
    regTex('basalt_side', 'basalt', ['#4a4348']);
    regTex('basalt_top', 'stone', ['#5a5358', '#4a4348', '#6a6368']);
    regTex('blackstone', 'stone', ['#2e2a30', '#201d22', '#3d383f']);
    regTex('end_stone', 'end_stone', ['#dde39a', '#c9cf82', '#eef2b8']);
    regTex('purpur_block', 'purpur', ['#b08ac0', '#8f6aa0']);
    regTex('mycelium_top', 'mycelium_top', ['#7a6a72', '#5e5058', '#97858e']);
    regTex('mycelium_side', 'grass_side', ['#7a6a72', '#5e5058', '#97858e', '#866043', '#6e4f35']);
    regTex('podzol_top', 'podzol_top', ['#6b4a2f', '#54381f', '#7f5a3a']);
    regTex('podzol_side', 'grass_side', ['#6b4a2f', '#54381f', '#7f5a3a', '#866043', '#6e4f35']);
    regTex('farmland', 'farmland', ['#6e4f35']);
    regTex('farmland_moist', 'farmland', ['#4a3421'], { wet: true });
    regTex('dirt_path_top', 'grass_path_top', ['#a89058', '#94804a', '#bca468']);
    regTex('dirt_path_side', 'grass_path_side', ['#a89058', '#94804a', '#bca468', '#866043', '#6e4f35']);
    regTex('grass_path_top', 'grass_path_top', ['#a89058', '#94804a', '#bca468']);
    regTex('grass_path_side', 'grass_path_side', ['#a89058', '#94804a', '#bca468', '#866043', '#6e4f35']);
    regTex('glass', 'glass', ['#dff2f5']);
    regTex('tinted_glass', 'tinted_glass', []);
    regTex('water', 'water', ['#3f76e4']);
    regTex('water_still', 'water', ['#3f76e4']);
    regTex('water_flow', 'water', ['#3568d4']);
    regTex('lava', 'lava', ['#e25822']);
    regTex('lava_still', 'lava', ['#e25822']);
    regTex('lava_flow', 'lava', ['#d64f1a']);
    regTex('fire', 'fire', ['#f28c1d']);
    regTex('soul_fire', 'fire', ['#3fc9d8']);
    regTex('nether_portal', 'portal', ['#5a2a9c']);
    regTex('portal', 'portal', ['#5a2a9c']);
    regTex('cobweb', 'cobweb', []);
    regTex('torch', 'torch', ['#f2a93b']);
    regTex('soul_torch', 'torch', ['#5fd8e8']);
    regTex('redstone_torch', 'torch', ['#e83a2a']);
    regTex('lantern', 'lantern', ['#f7c873']);
    regTex('soul_lantern', 'lantern', ['#8fe8f2']);
    regTex('campfire', 'campfire', ['#f28c1d']);
    regTex('soul_campfire', 'campfire', ['#3fc9d8']);
    regTex('chain', 'chain', ['#5a5a5e']);
    regTex('ladder', 'ladder', ['#a0824f', '#6e5836']);
    regTex('rail', 'rail', ['#9a9a9a', '#6e5836']);
    regTex('powered_rail', 'rail', ['#9a9a9a', '#6e5836', null, '#d8a81c']);
    regTex('detector_rail', 'rail', ['#9a9a9a', '#6e5836', null, '#c01616']);
    regTex('activator_rail', 'rail', ['#9a9a9a', '#6e5836', null, '#e83a2a']);
    regTex('redstone_wire', 'redstone_wire', ['#c01616'], { shape: 'cross' });
    regTex('redstone_wire_dot', 'redstone_wire', ['#c01616'], { shape: 'dot' });
    regTex('redstone_wire_line', 'redstone_wire', ['#c01616'], { shape: 'line_h' });
    regTex('redstone_lamp', 'lamp', ['#8a6a42'], { on: false });
    regTex('redstone_lamp_on', 'lamp', ['#f7c873'], { on: true });
    regTex('piston_head', 'piston_head', ['#b89a63', '#8a744a']);
    regTex('piston_side', 'piston_side', ['#b89a63']);
    regTex('sticky_piston_side', 'piston_side', ['#8fae4a']);
    regTex('tnt_side', 'tnt_side', ['#db4a2a', '#c23d22']);
    regTex('tnt_top', 'tnt_top', ['#db4a2a']);
    regTex('tnt_bottom', 'tnt_bottom', ['#db4a2a']);
    regTex('bookshelf', 'bookshelf', ['#a0824f', '#6e5836']);
    regTex('crafting_table_top', 'crafting_top', ['#a0824f', '#6e5836']);
    regTex('crafting_table_side', 'crafting_side', ['#a0824f', '#6e5836']);
    regTex('crafting_table_front', 'crafting_side', ['#a0824f', '#6e5836']);
    regTex('furnace_front', 'furnace_front', ['#7a7a7a', '#4c4c4c', '#8a8a8a', '#5a3a22']);
    regTex('furnace_front_on', 'furnace_front', ['#7a7a7a', '#4c4c4c', '#8a8a8a', '#f28c1d']);
    regTex('furnace_side', 'cobble', ['#7a7a7a', '#4c4c4c', '#8a8a8a']);
    regTex('furnace_top', 'cobble', ['#6e6e6e', '#424242', '#7f7f7f']);
    regTex('blast_furnace_front', 'furnace_front', ['#5a5a5e', '#333336', '#6e6e72', '#f28c1d']);
    regTex('smoker_front', 'furnace_front', ['#7a6a52', '#4c4030', '#8a7a60', '#f28c1d']);
    regTex('chest', 'chest', ['#9a7a4a', '#6e5836']);
    regTex('chest_top', 'chest_top', ['#9a7a4a', '#6e5836']);
    regTex('chest_side', 'chest', ['#9a7a4a', '#6e5836']);
    regTex('trapped_chest', 'chest', ['#9a7a4a', '#6e5836']);
    regTex('ender_chest', 'chest', ['#2a3a3a', '#16201f']);
    regTex('barrel_side', 'barrel_side', ['#8a6a42']);
    regTex('barrel_top', 'barrel_top', ['#8a6a42', '#5d4a2e']);
    regTex('beehive', 'beehive', ['#c9982e', '#a87c22', '#e0b04a']);
    regTex('beehive_front', 'beehive', ['#c9982e', '#a87c22', '#e0b04a', '#3a2c10']);
    regTex('bee_nest', 'beehive', ['#b8892e', '#96701e', '#d0a03e']);
    regTex('honey_block', 'honey', ['#e8a81c']);
    regTex('honeycomb_block', 'beehive', ['#e0a82e', '#c98a1c', '#f6c93b']);
    regTex('slime_block', 'slime', ['#6fc95e', '#57a848', '#8fe07a']);
    regTex('sign', 'sign', ['#b89a63', '#8a744a']);
    regTex('oak_sign', 'sign', ['#b89a63', '#8a744a']);
    regTex('bed_top', 'bed_top', ['#b02e26', '#7a1f1a']);
    regTex('bed_side', 'bed_side', ['#b02e26']);
    regTex('red_bed_top', 'bed_top', ['#b02e26', '#7a1f1a']);
    regTex('red_bed_side', 'bed_side', ['#b02e26']);
    regTex('cake_side', 'cake_side', ['#e8d8b0']);
    regTex('cake_top', 'cake_top', []);
    regTex('flower_pot', 'flower_pot', ['#a85a3a']);
    regTex('skeleton_skull', 'skull', ['#d8d8d0']);
    regTex('wither_skeleton_skull', 'skull', ['#3a3a3a']);
    regTex('zombie_head', 'skull', ['#4a7a3a']);
    regTex('creeper_head', 'skull', ['#4a9a3a']);
    regTex('dragon_head', 'skull', ['#2a2a32']);
    regTex('anvil', 'anvil', ['#4a4a4e']);
    regTex('enchanting_table_top', 'enchanting', ['#1a1226', '#0e0a18', '#2e2145']);
    regTex('enchanting_table_side', 'enchanting', ['#1a1226', '#0e0a18', '#2e2145']);
    regTex('brewing_stand', 'brewing', []);
    regTex('end_rod', 'end_rod', []);
    regTex('lightning_rod', 'lightning_rod', ['#c06a4a']);
    regTex('pointed_dripstone', 'dripstone_tip', ['#8a6a58']);
    regTex('dripstone_block', 'dripstone', ['#8a6a58', '#755848', '#a07e68']);
    regTex('candle', 'candle', ['#ece2cc']);
    regTex('azalea_leaves', 'azalea', []);
    regTex('flowering_azalea_leaves', 'azalea', []);
    regTex('glow_berries', 'glow_berries', ['#3d7a2e']);
    regTex('cave_vines', 'glow_berries', ['#3d7a2e']);
    regTex('hanging_roots', 'hanging_roots', ['#7a5a42']);
    regTex('spore_blossom', 'spore_blossom', ['#d94a7a']);
    regTex('big_dripleaf', 'big_dripleaf', ['#4a9a3a']);
    regTex('small_dripleaf', 'big_dripleaf', ['#4a9a3a']);
    regTex('moss_carpet', 'moss_carpet', ['#5a7a3a', '#46602c', '#74a04c']);
    regTex('vine', 'vine', ['#3d7a2e']);
    regTex('glow_lichen', 'vine', ['#5e9a8a']);
    regTex('sculk', 'sculk', ['#0e2a30', '#081a20']);
    regTex('sculk_vein', 'sculk', ['#0e2a30', '#081a20']);
    regTex('sculk_catalyst', 'sculk', ['#12333a', '#081a20']);
    regTex('amethyst_block', 'amethyst', ['#8a6ac0', '#6e4ea8', '#b08ae0']);
    regTex('budding_amethyst', 'amethyst', ['#7a5ab5', '#5d4294', '#a87fd8']);
    regTex('calcite', 'smooth', ['#e0ded4']);
    regTex('tuff', 'stone', ['#6a7264', '#57604f', '#7d8776']);
    regTex('deepslate', 'deepslate', ['#4a4a52', '#3d3d45', '#565660']);
    regTex('cobbled_deepslate', 'cobble', ['#4a4a52', '#2e2e36', '#5a5a64']);
    regTex('polished_deepslate', 'deepslate', ['#52525c', '#44444e', '#60606c']);
    regTex('deepslate_bricks', 'stone_brick', ['#4a4a52', '#2e2e36']);
    regTex('deepslate_tiles', 'stone_brick', ['#42424c', '#2a2a32']);
    regTex('prismarine', 'prismarine', ['#5f9c8f', '#477a6e']);
    regTex('prismarine_bricks', 'prismarine', ['#6aada0', '#527f73']);
    regTex('dark_prismarine', 'prismarine', ['#3a6a5e', '#2a5046']);
    regTex('sea_lantern', 'glowstone', ['#cfe8e2', '#6a9a92']);
    regTex('sponge', 'sponge', ['#c9c95e', '#a8a848', '#e0e07a']);
    regTex('wet_sponge', 'sponge', ['#a8a84e', '#8a8a3d', '#c2c26a']);
    regTex('bone_block_side', 'bone', ['#e3dcc8']);
    regTex('bone_block_top', 'bone', ['#e3dcc8']);
    regTex('hay_block_side', 'hay', ['#d8b84a']);
    regTex('hay_block_top', 'hay', ['#d8b84a']);
    regTex('dried_kelp_block', 'noise', ['#3a5a2e', '#2c4622', '#4a6e3a']);
    regTex('command_block', 'command', ['#c9862e']);
    regTex('structure_block', 'structure', ['#8a7a8f']);
    regTex('jigsaw', 'jigsaw', ['#7a6a5a']);
    regTex('light', 'light_block', []);
    regTex('barrier', 'barrier', []);
    regTex('jukebox', 'jukebox', ['#8a6a42', '#5d4a2e']);
    regTex('note_block', 'note_block', ['#8a6a42', '#5d4a2e']);
    regTex('dispenser_front', 'dispenser_front', []);
    regTex('dropper_front', 'dropper_front', []);
    regTex('observer_front', 'observer_front', []);
    regTex('observer_side', 'cobble', ['#6a6a6a', '#424242', '#7a7a7a']);
    regTex('quartz_block', 'quartz', ['#ece6da', '#ddd4c4']);
    regTex('quartz_pillar', 'quartz_pillar', ['#ece6da']);
    regTex('chiseled_quartz_block', 'quartz', ['#ece6da', '#ddd4c4']);
    regTex('smooth_quartz', 'smooth', ['#f2ece0']);
    regTex('sandstone', 'sandstone_side', ['#d8cfa3', '#c9bd8d', '#e8dfba']);
    regTex('sandstone_top', 'sandstone_top', ['#d8cfa3', '#bfb07e']);
    regTex('sandstone_bottom', 'sandstone_top', ['#d8cfa3', '#bfb07e']);
    regTex('red_sandstone', 'sandstone_side', ['#be6620', '#a8551a', '#d67c32']);
    regTex('red_sandstone_top', 'sandstone_top', ['#be6620', '#9a4c16']);
    regTex('bricks', 'brick', ['#96604f', '#b8a898']);
    regTex('brick', 'brick', ['#96604f', '#b8a898']);
    regTex('stone_bricks', 'stone_brick', ['#7a7a7a', '#555555']);
    regTex('mossy_stone_bricks', 'stone_brick', ['#6e7a6a', '#4a524a']);
    regTex('cracked_stone_bricks', 'stone_brick', ['#757575', '#4f4f4f']);
    regTex('nether_bricks', 'brick', ['#3a1f24', '#241418']);
    regTex('red_nether_bricks', 'brick', ['#5e1f1f', '#3d1414']);
    regTex('end_stone_bricks', 'brick', ['#dde39a', '#b8be78']);
    regTex('andesite', 'stone', ['#8a8a8a', '#767676', '#9c9c9c']);
    regTex('diorite', 'stone', ['#c8c8c8', '#a8a8a8', '#e0e0e0']);
    regTex('granite', 'stone', ['#9a6a58', '#7f5546', '#b0826e']);
    regTex('polished_andesite', 'smooth', ['#8f8f8f']);
    regTex('polished_diorite', 'smooth', ['#d0d0d0']);
    regTex('polished_granite', 'smooth', ['#a2725e']);
    regTex('terracotta', 'terracotta', ['#985e43', '#8a5138', '#a86a4c']);

    // Wood families: log / planks / leaves / door / fence / sign / sapling.
    var WOODS = {
      oak: ['#6b5334', '#4a3823', '#8a6f47', '#a0824f', '#6e5836', '#3e8f2f'],
      spruce: ['#4a3823', '#33261a', '#5d4a2e', '#6e5638', '#4a3823', '#2c5a34'],
      birch: ['#d8d0c0', '#3a3a3a', '#ece4d4', '#c9b88a', '#a89058', '#6aa84f'],
      jungle: ['#5d4a2e', '#40331f', '#7a5f3d', '#a87a52', '#7a5836', '#3d9a2e'],
      acacia: ['#6e5a4a', '#4c3d30', '#8a7460', '#b86a3a', '#8a4c26', '#5a9a3a'],
      dark_oak: ['#3d2c1c', '#2a1e12', '#52402a', '#5d4630', '#40301f', '#2c6b20'],
      mangrove: ['#5d4034', '#40302a', '#7a5648', '#8a4a3a', '#63352a', '#4a8f3a'],
      cherry: ['#4a3040', '#33222e', '#63455a', '#e8c8d0', '#c49aa8', '#f2b8d0'],
      crimson: ['#5e2a3a', '#42202c', '#7a3a4c', '#7a3a4c', '#5e2a3a', '#a83a52'],
      warped: ['#2a5a56', '#1e403d', '#3a7a72', '#2e7a72', '#1e5a52', '#3fc9b8'],
      bamboo: ['#b8c95e', '#7a8f3a', '#d0e07a', '#c9b86a', '#a89048', '#6aa84f']
    };
    for (var wood in WOODS) {
      var w = WOODS[wood];
      regTex(wood + '_log', 'log_side', [w[0], w[1], w[2]]);
      regTex(wood + '_log_top', 'log_top', [w[2], w[1], '#b09a63']);
      regTex(wood + '_wood', 'log_side', [w[0], w[1], w[2]]);
      regTex('stripped_' + wood + '_log', 'log_side', [w[3], w[4], w[2]]);
      regTex('stripped_' + wood + '_log_top', 'log_top', [w[2], w[4], '#b09a63']);
      regTex(wood + '_planks', 'planks', [w[3], w[4]]);
      regTex(wood + '_leaves', wood === 'cherry' ? 'cherry_leaves' : 'leaves',
        [w[5], shadeCss(w[5], 0.7), shadeCss(w[5], 1.25)]);
      regTex(wood + '_door', 'door', [w[3], w[4]]);
      regTex(wood + '_trapdoor', 'door', [w[3], w[4]]);
      regTex(wood + '_fence', 'planks', [w[3], w[4]]);
      regTex(wood + '_sign', 'sign', [w[3], w[4]]);
      regTex(wood + '_sapling', 'sapling', [w[5]]);
      regTex(wood + '_stem', 'log_side', [w[0], w[1], w[2]]);
      regTex(wood + '_hyphae', 'log_side', [w[0], w[1], w[2]]);
    }
    regTex('mangrove_roots', 'mangrove_roots', ['#5d4034']);
    regTex('muddy_mangrove_roots', 'mangrove_roots', ['#4a3428']);
    regTex('bamboo_stalk', 'bamboo', ['#b8c95e', '#7a8f3a']);
    regTex('bamboo', 'bamboo', ['#b8c95e', '#7a8f3a']);
    regTex('iron_door', 'door_iron', ['#c8c8c8']);
    regTex('iron_trapdoor', 'door_iron', ['#c8c8c8']);
    regTex('iron_bars', 'chain', ['#8a8a8a']);

    // Ores in stone and deepslate, plus raw metal blocks.
    var ORES = {
      coal: ['#2a2a2a', '#555555'], iron: ['#d8af93', '#f2d8c4'],
      gold: ['#f6d24a', '#ffe98a'], diamond: ['#6fe8dd', '#c2fff7'],
      emerald: ['#3fd96a', '#8ff2a8'], redstone: ['#e83a2a', '#ff7a5e'],
      lapis: ['#2a4ac8', '#6a8ae8'], copper: ['#c06a4a', '#e89a72']
    };
    for (var ore in ORES) {
      regTex(ore + '_ore', 'ore', [ORES[ore][0], '#7d7d7d', ORES[ore][1]]);
      regTex('deepslate_' + ore + '_ore', 'ore_deepslate',
        ['#4a4a52', '#3d3d45', '#565660', ORES[ore][0], ORES[ore][1]]);
      regTex('nether_' + ore + '_ore', 'ore', [ORES[ore][0], '#6e2727', ORES[ore][1]]);
    }
    regTex('nether_gold_ore', 'ore', ['#f6d24a', '#6e2727', '#ffe98a']);
    regTex('nether_quartz_ore', 'ore', ['#ece6da', '#6e2727', '#ffffff']);
    regTex('ancient_debris', 'ore', ['#7a5a4a', '#4a382c', '#a87f68']);
    var METALS = {
      iron_block: '#d8d8d8', gold_block: '#f6d24a', diamond_block: '#6fe8dd',
      emerald_block: '#3fd96a', redstone_block: '#c01616',
      lapis_block: '#2a4ac8', coal_block: '#2a2a2a', netherite_block: '#4a3d3d',
      raw_iron_block: '#c9a88a', raw_gold_block: '#e8b83a', raw_copper_block: '#b87a5a'
    };
    for (var metal in METALS) regTex(metal, 'metal_block', [METALS[metal]]);
    // Copper oxidation stages.
    var copperStages = ['', 'exposed_', 'weathered_', 'oxidized_'];
    for (var cs = 0; cs < 4; cs++) {
      regTex(copperStages[cs] + 'copper', 'copper', [], { stage: cs });
      regTex(copperStages[cs] + 'cut_copper', 'copper', [], { stage: cs });
      regTex('waxed_' + copperStages[cs] + 'copper', 'copper', [], { stage: cs });
    }
    regTex('copper_block', 'copper', [], { stage: 0 });

    // Dye-coloured families.
    for (var di = 0; di < DYE_NAMES.length; di++) {
      var dye = DYE_NAMES[di], dyeHex = NAMED_COLORS[dye];
      regTex(dye + '_wool', 'wool', [dyeHex, shadeCss(dyeHex, 0.75)]);
      regTex(dye + '_carpet', 'wool', [dyeHex, shadeCss(dyeHex, 0.75)]);
      regTex(dye + '_concrete', 'concrete', [dyeHex]);
      regTex(dye + '_concrete_powder', 'concrete_powder', [dyeHex]);
      regTex(dye + '_terracotta', 'terracotta',
        [mixCss(dyeHex, '#985e43', 0.45), shadeCss(dyeHex, 0.7), shadeCss(dyeHex, 1.15)]);
      regTex(dye + '_glazed_terracotta', 'glazed_terracotta',
        [mixCss(dyeHex, '#985e43', 0.35), null, null, '#e8d8b8']);
      regTex(dye + '_stained_glass', 'glass', [dyeHex]);
      regTex(dye + '_stained_glass_pane', 'glass', [dyeHex]);
      regTex(dye + '_bed_top', 'bed_top', [dyeHex, shadeCss(dyeHex, 0.65)]);
      regTex(dye + '_bed_side', 'bed_side', [dyeHex]);
      regTex(dye + '_candle', 'candle', [dyeHex]);
      regTex(dye + '_shulker_box', 'metal_block', [dyeHex]);
      regTex(dye + '_banner', 'wool', [dyeHex, shadeCss(dyeHex, 0.75)]);
    }
    regTex('shulker_box', 'metal_block', ['#8f6aa0']);

    // Plants, crops (8 stages each), flowers, coral.
    var CROPS = { wheat: '#d8b84a', carrots: '#e8862a', potatoes: '#c9a86a',
      beetroots: '#a83a4a', nether_wart: '#a82a2a', cocoa: '#8a5a32',
      sweet_berry_bush: '#c0163a', melon_stem: '#d8b84a', pumpkin_stem: '#d8b84a' };
    for (var crop in CROPS) {
      for (var st = 0; st < 8; st++) {
        regTex(crop + '_' + st, 'crop', ['#5a9a2e', null, null, CROPS[crop]],
          { stage: st });
      }
      regTex(crop, 'crop', ['#5a9a2e', null, null, CROPS[crop]], { stage: 7 });
    }
    regTex('grass', 'tall_grass', ['#6aa84f']);
    regTex('short_grass', 'tall_grass', ['#6aa84f']);
    regTex('tall_grass', 'tall_grass', ['#6aa84f']);
    regTex('fern', 'tall_grass', ['#4a8f3a']);
    regTex('large_fern', 'tall_grass', ['#4a8f3a']);
    regTex('dead_bush', 'tall_grass', ['#8a6a42']);
    regTex('seagrass', 'kelp', ['#3d9a5e']);
    regTex('tall_seagrass', 'kelp', ['#3d9a5e']);
    regTex('kelp', 'kelp', ['#3d7a2e']);
    regTex('kelp_plant', 'kelp', ['#3d7a2e']);
    var FLOWERS = { dandelion: '#f2d13b', poppy: '#d94a3a', blue_orchid: '#5e9ad8',
      allium: '#c98ae0', azure_bluet: '#e8e8e8', red_tulip: '#d94a3a',
      orange_tulip: '#e8862a', white_tulip: '#f2f2f2', pink_tulip: '#f2a8c0',
      oxeye_daisy: '#f2f2e8', cornflower: '#5e7ad8', lily_of_the_valley: '#f2f7e8',
      sunflower: '#f6c93b', lilac: '#c98ae0', rose_bush: '#d94a3a',
      peony: '#f2a8c0', wither_rose: '#2a2a2a', torchflower: '#e8862a',
      pitcher_plant: '#5e9a8a', pink_petals: '#f2b8d0' };
    for (var flower in FLOWERS) {
      regTex(flower, 'flower', [FLOWERS[flower], null, null, '#f2d13b']);
    }
    regTex('brown_mushroom', 'flower', ['#a87a52', null, null, '#e8dcc8']);
    regTex('red_mushroom', 'flower', ['#c93a2a', null, null, '#ffffff']);
    regTex('crimson_fungus', 'flower', ['#a83a52', null, null, '#e89ab8']);
    regTex('warped_fungus', 'flower', ['#2e9a8f', null, null, '#8fe8dd']);
    regTex('brown_mushroom_block', 'mushroom_block', ['#a87a52', '#8a6242', '#c49a6e']);
    regTex('red_mushroom_block', 'mushroom_block', ['#b04a3a', '#96402f', '#c45a47']);
    regTex('mushroom_stem', 'noise', ['#e0d6c2', '#c9bda2', '#f0e8d8']);
    var CORALS = { tube: '#3a5ea8', brain: '#e06a8a', bubble: '#a83a8f',
      fire: '#c93a2a', horn: '#e8c93b' };
    for (var coral in CORALS) {
      regTex(coral + '_coral', 'coral', [CORALS[coral]]);
      regTex(coral + '_coral_fan', 'coral', [CORALS[coral]]);
      regTex(coral + '_coral_block', 'blotch',
        [CORALS[coral], shadeCss(CORALS[coral], 0.7), shadeCss(CORALS[coral], 1.25)]);
      regTex('dead_' + coral + '_coral', 'coral', ['#8a8578']);
      regTex('dead_' + coral + '_coral_block', 'blotch', ['#8a8578', '#6e6a5e', '#a8a294']);
    }
    regTex('pumpkin_side', 'pumpkin_side', ['#c98a1d', '#a86f14']);
    regTex('pumpkin_top', 'pumpkin_side', ['#c98a1d', '#a86f14']);
    regTex('carved_pumpkin', 'pumpkin_face', ['#c98a1d', '#a86f14', null, '#2a1c08']);
    regTex('jack_o_lantern', 'pumpkin_face', ['#e09a22', '#b87c16', null, '#f6c93b']);
    regTex('melon_side', 'melon_side', ['#6a9a2e', '#4a7420']);
    regTex('melon_top', 'melon_side', ['#6a9a2e', '#4a7420']);
    regTex('cactus_side', 'cactus', ['#3d7a2e']);
    regTex('cactus_top', 'cactus', ['#478a36']);
    regTex('cactus', 'cactus', ['#3d7a2e']);
    regTex('sugar_cane', 'bamboo', ['#a8d86a', '#7ab04a']);
    regTex('lily_pad', 'noise', ['#3d7a2e', '#2c5a20', '#57a03e']);
  })();
  function shadeCss(hex, f) {
    var c = shadeColor(hex, f);
    return '#' + [c[0], c[1], c[2]].map(function (v) {
      var s = Math.round(clamp01(v) * 255).toString(16);
      return s.length < 2 ? '0' + s : s;
    }).join('');
  }
  function mixCss(a, b, t) {
    var c = mixColor(a, b, t);
    return '#' + [c[0], c[1], c[2]].map(function (v) {
      var s = Math.round(clamp01(v) * 255).toString(16);
      return s.length < 2 ? '0' + s : s;
    }).join('');
  }
  // Infer a descriptor for an unknown texture name from its suffixes and
  // keywords, so blocks added by sibling modules still get a sane tile.
  function inferTextureDescriptor(name) {
    var n = String(name || '').toLowerCase();
    if (BUILTIN_TEXTURES[n]) return BUILTIN_TEXTURES[n];
    var dye = null;
    for (var i = 0; i < DYE_NAMES.length; i++) {
      if (n.indexOf(DYE_NAMES[i] + '_') === 0) { dye = DYE_NAMES[i]; break; }
    }
    var dyeHex = dye ? NAMED_COLORS[dye] : null;
    var stageMatch = n.match(/_(\d)$/);
    if (/_leaves$/.test(n)) return { pattern: 'leaves', palette: ['#3e8f2f', '#2c6b20', '#57b03f'] };
    if (/_planks$/.test(n)) return { pattern: 'planks', palette: ['#a0824f', '#6e5836'] };
    if (/_log_top$|_stem_top$/.test(n)) return { pattern: 'log_top', palette: ['#b09a63', '#5d4a2e', '#c9b57e'] };
    if (/_log$|_wood$|_stem$|_hyphae$/.test(n)) return { pattern: 'log_side', palette: ['#6b5334', '#4a3823', '#8a6f47'] };
    if (/_ore$/.test(n)) return { pattern: 'ore', palette: ['#c9c9c9', '#7d7d7d', '#ffffff'] };
    if (/_wool$|_carpet$/.test(n) && dyeHex) return { pattern: 'wool', palette: [dyeHex, shadeCss(dyeHex, 0.75)] };
    if (/_concrete_powder$/.test(n) && dyeHex) return { pattern: 'concrete_powder', palette: [dyeHex] };
    if (/_concrete$/.test(n) && dyeHex) return { pattern: 'concrete', palette: [dyeHex] };
    if (/_glazed_terracotta$/.test(n) && dyeHex) {
      return { pattern: 'glazed_terracotta', palette: [mixCss(dyeHex, '#985e43', 0.35), null, null, '#e8d8b8'] };
    }
    if (/_terracotta$/.test(n)) {
      return { pattern: 'terracotta', palette: dyeHex ?
        [mixCss(dyeHex, '#985e43', 0.45), shadeCss(dyeHex, 0.7)] : ['#985e43', '#8a5138'] };
    }
    if (/glass/.test(n)) return { pattern: 'glass', palette: [dyeHex || '#dff2f5'] };
    if (/_bricks$|_brick$/.test(n)) return { pattern: 'brick', palette: ['#8a6a5a', '#b8a898'] };
    if (/_door$|_trapdoor$/.test(n)) return { pattern: 'door', palette: ['#a0824f', '#6e5836'] };
    if (/_fence$|_gate$/.test(n)) return { pattern: 'planks', palette: ['#a0824f', '#6e5836'] };
    if (/_sign$/.test(n)) return { pattern: 'sign', palette: ['#b89a63', '#8a744a'] };
    if (/_sapling$/.test(n)) return { pattern: 'sapling', palette: ['#3e8f2f'] };
    if (stageMatch && /wheat|carrot|potato|beetroot|wart|crop|bush|stem/.test(n)) {
      return { pattern: 'crop', palette: ['#5a9a2e', null, null, '#d8b84a'],
        stage: parseInt(stageMatch[1], 10) };
    }
    if (/flower|tulip|orchid|poppy|daisy|rose|allium|lilac|peony|sunflower/.test(n)) {
      return { pattern: 'flower', palette: ['#d94a6a', null, null, '#f2d13b'] };
    }
    if (/grass/.test(n) && /side/.test(n)) return BUILTIN_TEXTURES.grass_side;
    if (/grass/.test(n)) return BUILTIN_TEXTURES.grass_top;
    if (/dirt|soil/.test(n)) return BUILTIN_TEXTURES.dirt;
    if (/sand/.test(n)) return BUILTIN_TEXTURES.sand;
    if (/stone|cobble|andesite|diorite|granite|tuff|calcite/.test(n)) return BUILTIN_TEXTURES.stone;
    if (/water/.test(n)) return BUILTIN_TEXTURES.water;
    if (/lava/.test(n)) return BUILTIN_TEXTURES.lava;
    if (/snow/.test(n)) return BUILTIN_TEXTURES.snow;
    if (/ice/.test(n)) return BUILTIN_TEXTURES.ice;
    if (/obsidian/.test(n)) return BUILTIN_TEXTURES.obsidian;
    if (/torch/.test(n)) return BUILTIN_TEXTURES.torch;
    if (/lantern/.test(n)) return BUILTIN_TEXTURES.lantern;
    if (/chest|barrel|crate/.test(n)) return BUILTIN_TEXTURES.chest;
    if (/furnace|smoker/.test(n)) return BUILTIN_TEXTURES.furnace_front;
    if (/crafting/.test(n)) return BUILTIN_TEXTURES.crafting_table_side;
    if (/tnt/.test(n)) return BUILTIN_TEXTURES.tnt_side;
    if (/pumpkin/.test(n)) return BUILTIN_TEXTURES.pumpkin_side;
    if (/melon/.test(n)) return BUILTIN_TEXTURES.melon_side;
    if (/cactus/.test(n)) return BUILTIN_TEXTURES.cactus_side;
    if (/bed/.test(n)) return /top/.test(n) ? BUILTIN_TEXTURES.bed_top : BUILTIN_TEXTURES.bed_side;
    if (/rail/.test(n)) return BUILTIN_TEXTURES.rail;
    if (/ladder/.test(n)) return BUILTIN_TEXTURES.ladder;
    if (/wire|redstone/.test(n)) return BUILTIN_TEXTURES.redstone_wire;
    if (/lamp/.test(n)) return BUILTIN_TEXTURES.redstone_lamp;
    if (/copper/.test(n)) {
      var stage = /oxidized/.test(n) ? 3 : /weathered/.test(n) ? 2 : /exposed/.test(n) ? 1 : 0;
      return { pattern: 'copper', palette: [], stage: stage };
    }
    if (/amethyst/.test(n)) return BUILTIN_TEXTURES.amethyst_block;
    if (/sculk/.test(n)) return BUILTIN_TEXTURES.sculk;
    if (/prismarine/.test(n)) return BUILTIN_TEXTURES.prismarine;
    if (/coral/.test(n)) return { pattern: 'coral', palette: ['#e06a8a'] };
    if (/kelp|seagrass/.test(n)) return BUILTIN_TEXTURES.kelp;
    if (/bamboo/.test(n)) return BUILTIN_TEXTURES.bamboo_stalk;
    if (/honey|beehive|bee_nest/.test(n)) return BUILTIN_TEXTURES.honey_block;
    if (/slime/.test(n)) return BUILTIN_TEXTURES.slime_block;
    if (/deepslate/.test(n)) return BUILTIN_TEXTURES.deepslate;
    if (/quartz/.test(n)) return BUILTIN_TEXTURES.quartz_block;
    if (/nether/.test(n)) return BUILTIN_TEXTURES.netherrack;
    if (/end_stone|purpur/.test(n)) return BUILTIN_TEXTURES.end_stone;
    if (/mushroom/.test(n)) return BUILTIN_TEXTURES.red_mushroom_block;
    if (/sponge/.test(n)) return BUILTIN_TEXTURES.sponge;
    if (/bone/.test(n)) return BUILTIN_TEXTURES.bone_block_side;
    if (/hay/.test(n)) return BUILTIN_TEXTURES.hay_block_side;
    if (/_block$/.test(n)) {
      var base = fallbackColorForName(n);
      return { pattern: 'metal_block', palette: [typeof base === 'string' ? base : '#9a9a9a'] };
    }
    // Last resort: coloured noise from the keyword colour table. Never
    // magenta-checkerboard; unknown blocks still look intentional.
    var col = fallbackColorForName(n);
    var hex = typeof col === 'string' ? col : shadeCss('#9a9a9a', 1);
    return { pattern: 'noise', palette: [hex, shadeCss(hex, 0.78), shadeCss(hex, 1.18)] };
  }
  // Normalise a sibling-provided descriptor: may be a string (pattern name
  // or colour), {palette,pattern}, {color}, {base,...}, or a draw function.
  function normalizeTextureDescriptor(name, raw) {
    if (raw == null) return inferTextureDescriptor(name);
    if (typeof raw === 'function') return { draw: raw, palette: [] };
    if (typeof raw === 'string') {
      if (PATTERNS[raw]) return { pattern: raw, palette: [] };
      if (/^#|rgb/.test(raw)) return { pattern: 'noise', palette: [raw, shadeCss(raw, 0.8), shadeCss(raw, 1.15)] };
      return inferTextureDescriptor(raw);
    }
    if (typeof raw === 'object') {
      var palette = raw.palette || raw.colors || raw.colours || null;
      if (!palette && (raw.color || raw.colour || raw.base)) {
        var c = raw.color || raw.colour || raw.base;
        palette = [c, raw.dark || shadeCss(typeof c === 'string' ? c : '#888888', 0.78),
          raw.light || shadeCss(typeof c === 'string' ? c : '#888888', 1.18),
          raw.accent || null, raw.accent2 || null];
      }
      var desc = {
        pattern: raw.pattern || raw.type || null,
        palette: palette || [],
        stage: raw.stage, shape: raw.shape, on: raw.on, wet: raw.wet,
        draw: typeof raw.draw === 'function' ? raw.draw : null
      };
      if (!desc.pattern && !desc.draw) {
        var inferred = inferTextureDescriptor(name);
        desc.pattern = inferred.pattern;
        if (!desc.palette.length) desc.palette = inferred.palette;
        if (desc.stage == null) desc.stage = inferred.stage;
      }
      return desc;
    }
    return inferTextureDescriptor(name);
  }
  function collectTextureDescriptors() {
    var out = {};
    var name;
    for (name in BUILTIN_TEXTURES) out[name] = BUILTIN_TEXTURES[name];
    var provided = V.TEXTURES || V.textures || null;
    if (provided) {
      if (Array.isArray(provided)) {
        for (var i = 0; i < provided.length; i++) {
          var item = provided[i];
          if (typeof item === 'string') out[item] = normalizeTextureDescriptor(item, null);
          else if (item && item.name) out[item.name] = normalizeTextureDescriptor(item.name, item);
        }
      } else if (typeof provided === 'object') {
        for (name in provided) out[name] = normalizeTextureDescriptor(name, provided[name]);
      }
    }
    // Also register every texture referenced by block definitions so the
    // atlas contains tiles the mesher will actually ask for.
    var table = blockTable();
    if (table) {
      var defs = Array.isArray(table) ? table : Object.keys(table).map(function (k) { return table[k]; });
      for (var j = 0; j < defs.length; j++) {
        var def = defs[j];
        if (!def || typeof def !== 'object') continue;
        var t = def.textures || def.texture;
        var names = [];
        if (typeof t === 'string') names.push(t);
        else if (t && typeof t === 'object') {
          for (var face in t) if (typeof t[face] === 'string') names.push(t[face]);
        }
        if (!names.length && def.name) {
          names.push(def.name, def.name + '_top', def.name + '_side', def.name + '_bottom');
        }
        for (var q = 0; q < names.length; q++) {
          if (!out[names[q]]) out[names[q]] = inferTextureDescriptor(names[q]);
        }
      }
    }
    return out;
  }

  // ------------------------------------------------------------ atlas
  var atlasState = null; // {canvas, cols, rows, tileSize, index:Map, avg:{}}
  function paintTile(name, desc) {
    var painter = new TilePainter(hashString('voxel-tex:' + name));
    try {
      if (desc && desc.draw) {
        // Sibling draw functions may expect (ctx,x,y,size) canvas style or
        // our painter; try painter first, fall back to a tiny canvas shim.
        var ret = desc.draw(painter, 0, 0, TILE);
        if (ret === false) throw new Error('draw declined');
        if (painter.averageColor()[3] === 0 && typeof document !== 'undefined') {
          var cv = document.createElement('canvas');
          cv.width = TILE; cv.height = TILE;
          var ctx = cv.getContext('2d');
          desc.draw(ctx, 0, 0, TILE);
          var img = ctx.getImageData(0, 0, TILE, TILE);
          for (var i = 0; i < painter.px.length; i++) painter.px[i] = img.data[i] / 255;
        }
      } else {
        var fn = PATTERNS[desc && desc.pattern] || PATTERNS.noise;
        fn(painter, (desc && desc.palette) || [], desc || {});
      }
    } catch (err) {
      // A broken descriptor must never take the renderer down with it.
      painter = new TilePainter(hashString('voxel-tex:' + name));
      PATTERNS.noise(painter, [fallbackColorForName(name)], {});
    }
    return painter;
  }
  // buildAtlas(document?) -> {canvas|null, cols, rows, tileSize, names,
  //   index, average(name)} — deterministic: names sorted, per-name seeds.
  function buildAtlas(doc) {
    var descriptors = collectTextureDescriptors();
    var names = Object.keys(descriptors).sort();
    var cols = 16;
    var rows = Math.max(1, Math.ceil(names.length / cols));
    var index = {};
    var averages = {};
    var painters = {};
    for (var i = 0; i < names.length; i++) {
      index[names[i]] = i;
      painters[names[i]] = paintTile(names[i], descriptors[names[i]]);
      averages[names[i]] = painters[names[i]].averageColor();
    }
    var canvas = null;
    var useDoc = doc || (typeof document !== 'undefined' ? document : null);
    if (useDoc && useDoc.createElement) {
      try {
        canvas = useDoc.createElement('canvas');
        canvas.width = cols * TILE;
        canvas.height = rows * TILE;
        var ctx = canvas.getContext('2d');
        if (ctx) {
          // One ImageData for the whole atlas: faster and avoids 500+
          // putImageData calls.
          var img = ctx.createImageData(canvas.width, canvas.height);
          for (var n = 0; n < names.length; n++) {
            var tileX = (n % cols) * TILE, tileY = Math.floor(n / cols) * TILE;
            var px = painters[names[n]].px;
            for (var y = 0; y < TILE; y++) {
              for (var x = 0; x < TILE; x++) {
                var src = (y * TILE + x) * 4;
                var dst = ((tileY + y) * canvas.width + tileX + x) * 4;
                img.data[dst] = Math.round(clamp01(px[src]) * 255);
                img.data[dst + 1] = Math.round(clamp01(px[src + 1]) * 255);
                img.data[dst + 2] = Math.round(clamp01(px[src + 2]) * 255);
                img.data[dst + 3] = Math.round(clamp01(px[src + 3]) * 255);
              }
            }
          }
          ctx.putImageData(img, 0, 0);
        } else {
          canvas = null;
        }
      } catch (err) {
        canvas = null; // headless / blocked canvas: data-only atlas
      }
    }
    atlasState = {
      canvas: canvas, cols: cols, rows: rows, tileSize: TILE,
      names: names, index: index, averages: averages,
      descriptors: descriptors,
      width: cols * TILE, height: rows * TILE,
      average: function (name) {
        return (averages[name] || fallbackAverage(name)).slice();
      }
    };
    return atlasState;
  }
  function fallbackAverage(name) {
    var c = parseColor(fallbackColorForName(String(name || '')));
    return c;
  }
  function ensureAtlas() {
    if (!atlasState) buildAtlas();
    return atlasState;
  }
  // textureUV(name) -> {u0,v0,u1,v1,index} inset by half a texel so linear
  // filtering never bleeds neighbouring tiles. Unknown names resolve via
  // inference aliases (name_side -> name, etc.) then to a stable slot.
  function textureUV(name) {
    var atlas = ensureAtlas();
    var key = String(name || 'stone');
    var idx = atlas.index[key];
    if (idx == null) {
      var aliases = [key + '_side', key.replace(/_side$/, ''), key.replace(/_top$/, ''),
        key.replace(/_bottom$/, ''), key + '_top', 'stone'];
      for (var i = 0; i < aliases.length; i++) {
        if (atlas.index[aliases[i]] != null) { idx = atlas.index[aliases[i]]; break; }
      }
    }
    if (idx == null) idx = hashString(key) % Math.max(1, atlas.names.length);
    var col = idx % atlas.cols, row = Math.floor(idx / atlas.cols);
    var insetU = 0.5 / atlas.width, insetV = 0.5 / atlas.height;
    var u0 = col / atlas.cols + insetU;
    var u1 = (col + 1) / atlas.cols - insetU;
    // Canvas row 0 is the top; GL v=0 is the bottom (we flip Y on upload,
    // so v grows downward in tile space here — see uploadAtlas).
    var v0 = row / atlas.rows + insetV;
    var v1 = (row + 1) / atlas.rows - insetV;
    return { u0: u0, v0: v0, u1: u1, v1: v1, index: idx, name: atlas.names[idx] };
  }
  function textureAverage(name) {
    var atlas = ensureAtlas();
    if (atlas.averages[name]) return atlas.averages[name].slice();
    var uv = textureUV(name);
    return (atlas.averages[uv.name] || fallbackAverage(name)).slice();
  }
  V.buildAtlas = buildAtlas;
  V.textureUV = textureUV;
  V.textureAverage = textureAverage;
  V.PATTERNS = PATTERNS;
  V.BUILTIN_TEXTURES = BUILTIN_TEXTURES;
  V.inferTextureDescriptor = inferTextureDescriptor;
  V.getAtlas = ensureAtlas;
  // Call after sibling modules register new BLOCKS/TEXTURES late.
  V.invalidateAtlas = function () { atlasState = null; return ensureAtlas(); };

  // --------------------------------------------------------- world access
  // Adapts whatever world object sibling modules provide:
  //   world.getBlock(x,y,z) / getMeta / getLight (preferred)
  //   world.chunks: Map "cx,cz" -> {cx,cz,blocks,meta,light,meshDirty}
  //   chunk.blocks typed array, index (y<<8)|(z<<4)|x (documented guess,
  //   only used when no getBlock exists)
  function chunkKey(cx, cz) { return cx + ',' + cz; }
  function makeWorldAccess(world, opts) {
    opts = opts || {};
    var defCache = new Map();
    var columnTopCache = new Map();
    var hasGetBlock = world && typeof world.getBlock === 'function';
    var hasGetMeta = world && typeof world.getMeta === 'function';
    var hasGetLight = world && typeof world.getLight === 'function';
    function rawBlock(x, y, z) {
      if (y < 0) return null;
      if (y >= V.WORLD_H) return null;
      if (hasGetBlock) {
        try { return world.getBlock(x, y, z); } catch (err) { return null; }
      }
      if (world && world.chunks) {
        var cx = Math.floor(x / V.CHUNK), cz = Math.floor(z / V.CHUNK);
        var chunk = world.chunks.get ? world.chunks.get(chunkKey(cx, cz))
          : world.chunks[chunkKey(cx, cz)];
        if (!chunk || !chunk.blocks) return null;
        var lx = x - cx * V.CHUNK, lz = z - cz * V.CHUNK;
        var idx = (y << 8) | (lz << 4) | lx;
        return idx < chunk.blocks.length ? chunk.blocks[idx] : null;
      }
      return null;
    }
    function get(x, y, z) {
      var raw = rawBlock(x, y, z);
      if (raw == null || raw === 0) return null;
      if (typeof raw === 'object') {
        var defObj = normalizeBlock(raw);
        return isAirDef(defObj) ? null : defObj;
      }
      var cached = defCache.get(raw);
      if (cached !== undefined) return cached;
      var def = normalizeBlock(raw);
      if (isAirDef(def)) def = null;
      defCache.set(raw, def);
      return def;
    }
    function meta(x, y, z) {
      if (hasGetMeta) {
        try {
          var m = world.getMeta(x, y, z);
          if (isNum(m)) return m | 0;
          if (m && typeof m === 'object') return m;
        } catch (err) { /* fall through */ }
      }
      var raw = rawBlock(x, y, z);
      if (raw && typeof raw === 'object') {
        if (isNum(raw.meta)) return raw.meta | 0;
        if (isNum(raw.data)) return raw.data | 0;
        return raw; // rich object: facing/open/etc read by shape emitters
      }
      if (world && world.chunks && !hasGetBlock) {
        var cx = Math.floor(x / V.CHUNK), cz = Math.floor(z / V.CHUNK);
        var chunk = world.chunks.get ? world.chunks.get(chunkKey(cx, cz))
          : world.chunks[chunkKey(cx, cz)];
        if (chunk && chunk.meta) {
          var lx = x - cx * V.CHUNK, lz = z - cz * V.CHUNK;
          var idx = (y << 8) | (lz << 4) | lx;
          if (idx < chunk.meta.length) return chunk.meta[idx] | 0;
        }
      }
      return 0;
    }
    function columnTop(x, z) {
      var key = x + ',' + z;
      var cached = columnTopCache.get(key);
      if (cached !== undefined) return cached;
      var top = -1;
      for (var y = V.WORLD_H - 1; y >= 0; y--) {
        var def = get(x, y, z);
        if (def && def._opaque) { top = y; break; }
      }
      columnTopCache.set(key, top);
      return top;
    }
    // light(x,y,z) -> {sky:0..1, block:0..1}
    function light(x, y, z) {
      if (hasGetLight) {
        try {
          var raw = world.getLight(x, y, z);
          var parsed = parseLight(raw);
          if (parsed) return parsed;
        } catch (err) { /* fall through to estimate */ }
      }
      // Estimate: sky light falls off below the surface column; block light
      // comes from emissive neighbours. Only used when the world module
      // provides no lighting of its own.
      var top = columnTop(x, z);
      var sky;
      if (y > top) sky = 1;
      else sky = clamp01(1 - (top - y + 1) * 0.22);
      var block = 0;
      var self = get(x, y, z);
      if (self) block = Math.max(block, self._emissive);
      var dirs = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
      for (var i = 0; i < dirs.length; i++) {
        var n = get(x + dirs[i][0], y + dirs[i][1], z + dirs[i][2]);
        if (n && n._emissive > 0) block = Math.max(block, n._emissive * 0.85);
      }
      return { sky: sky, block: block };
    }
    return {
      world: world, get: get, meta: meta, light: light,
      rawBlock: rawBlock, columnTop: columnTop,
      hasLight: hasGetLight
    };
  }
  function parseLight(raw) {
    if (raw == null) return null;
    if (typeof raw === 'number') {
      if (raw > 15) { // packed: sky in high nibble, block in low
        return { sky: ((raw >> 4) & 15) / 15, block: (raw & 15) / 15 };
      }
      var v = clamp01(raw / 15);
      return { sky: v, block: v };
    }
    if (Array.isArray(raw)) {
      return { sky: clamp01((raw[0] || 0) > 1 ? raw[0] / 15 : raw[0] || 0),
        block: clamp01((raw[1] || 0) > 1 ? raw[1] / 15 : raw[1] || 0) };
    }
    if (typeof raw === 'object') {
      var sky = raw.sky != null ? raw.sky : raw.skyLight;
      var block = raw.block != null ? raw.block : raw.blockLight;
      if (sky == null && block == null) return null;
      return {
        sky: clamp01((sky || 0) > 1 ? sky / 15 : (sky || 0)),
        block: clamp01((block || 0) > 1 ? block / 15 : (block || 0))
      };
    }
    return null;
  }
  function combineLight(l, skyBrightness) {
    var sky = l.sky * (skyBrightness == null ? 1 : skyBrightness);
    return clamp01(Math.max(sky, l.block));
  }
  V.makeWorldAccess = makeWorldAccess;
  V.parseLight = parseLight;

  // ------------------------------------------------------------ meshing
  var FACES = [
    { name: 'px', dir: [1, 0, 0], shade: 0.8, tex: 'side',
      corners: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]] },
    { name: 'nx', dir: [-1, 0, 0], shade: 0.8, tex: 'side',
      corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
    { name: 'py', dir: [0, 1, 0], shade: 1.0, tex: 'top',
      corners: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] },
    { name: 'ny', dir: [0, -1, 0], shade: 0.55, tex: 'bottom',
      corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
    { name: 'pz', dir: [0, 0, 1], shade: 0.65, tex: 'side',
      corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
    { name: 'nz', dir: [0, 0, -1], shade: 0.65, tex: 'side',
      corners: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] }
  ];
  var FACE_BY_NAME = {};
  FACES.forEach(function (f) { FACE_BY_NAME[f.name] = f; });
  var AO_LEVELS = [0.42, 0.62, 0.8, 1.0];
  // UV (0..1 in tile space, v=0 at texture top) for a point on a face.
  function faceUV(faceName, lx, ly, lz) {
    switch (faceName) {
      case 'px': return [1 - lz, 1 - ly];
      case 'nx': return [lz, 1 - ly];
      case 'py': return [lx, lz];
      case 'ny': return [lx, lz];
      case 'pz': return [lx, 1 - ly];
      case 'nz': return [1 - lx, 1 - ly];
      default: return [lx, 1 - ly];
    }
  }
  function MeshBuilder() {
    this.layers = { opaque: [], cutout: [], transparent: [], water: [] };
    this.quadCount = 0;
  }
  MeshBuilder.prototype.quad = function (layer, verts) {
    // verts: 4 x [x,y,z,u,v,light,ao,shade,tr,tg,tb], CCW from outside.
    var arr = this.layers[layer] || this.layers.opaque;
    var aoSumA = verts[0][6] + verts[2][6];
    var aoSumB = verts[1][6] + verts[3][6];
    var order = aoSumA >= aoSumB ? [0, 1, 2, 0, 2, 3] : [1, 2, 3, 1, 3, 0];
    for (var i = 0; i < 6; i++) {
      var v = verts[order[i]];
      for (var j = 0; j < 11; j++) arr.push(v[j]);
    }
    this.quadCount++;
  };
  MeshBuilder.prototype.quadDouble = function (layer, verts) {
    this.quad(layer, verts);
    this.quad(layer, [verts[3], verts[2], verts[1], verts[0]]);
  };
  MeshBuilder.prototype.finish = function () {
    var out = {};
    for (var k in this.layers) out[k] = new Float32Array(this.layers[k]);
    out.quadCount = this.quadCount;
    return out;
  };
  // Per-vertex AO for one face of the block at (x,y,z): classic 3-neighbour
  // rule in the plane of the cell the face looks into.
  function faceAO(access, x, y, z, face, enabled) {
    if (!enabled) return [1, 1, 1, 1];
    var nx = x + face.dir[0], ny = y + face.dir[1], nz = z + face.dir[2];
    var axis = face.dir[0] !== 0 ? 0 : (face.dir[1] !== 0 ? 1 : 2);
    var t1 = (axis + 1) % 3, t2 = (axis + 2) % 3;
    var result = [1, 1, 1, 1];
    for (var i = 0; i < 4; i++) {
      var corner = face.corners[i];
      var s1 = corner[t1] ? 1 : -1;
      var s2 = corner[t2] ? 1 : -1;
      var o1 = [0, 0, 0]; o1[t1] = s1;
      var o2 = [0, 0, 0]; o2[t2] = s2;
      var side1 = isOpaqueDef(access.get(nx + o1[0], ny + o1[1], nz + o1[2])) ? 1 : 0;
      var side2 = isOpaqueDef(access.get(nx + o2[0], ny + o2[1], nz + o2[2])) ? 1 : 0;
      var corn = isOpaqueDef(access.get(nx + o1[0] + o2[0], ny + o1[1] + o2[1],
        nz + o1[2] + o2[2])) ? 1 : 0;
      var level = (side1 && side2) ? 0 : 3 - (side1 + side2 + corn);
      result[i] = AO_LEVELS[level];
    }
    return result;
  }
  // Emit one axis-aligned box (local coords 0..1) for block at (x,y,z).
  // opts: {layer, tex:{top,bottom,side,front,back} or string, tint:[r,g,b],
  //        light, aoEnabled, access, faces:['px',...] subset,
  //        cullBottom/cullTop booleans, uvScale, shadeScale, frontDir}
  function emitBox(builder, access, x, y, z, box, opts) {
    opts = opts || {};
    var layer = opts.layer || 'opaque';
    var tint = opts.tint || [1, 1, 1];
    var light = opts.light == null ? 1 : opts.light;
    for (var fi = 0; fi < FACES.length; fi++) {
      var face = FACES[fi];
      if (opts.faces && opts.faces.indexOf(face.name) < 0) continue;
      if (face.name === 'ny' && opts.cullBottom) continue;
      if (face.name === 'py' && opts.cullTop) continue;
      var texName = resolveBoxTexture(opts.tex, face, opts.frontDir);
      var uv = textureUV(texName);
      var ao = faceAO(access, x, y, z, face, opts.aoEnabled);
      // Partial boxes sample light from the neighbouring cell for side
      // faces when the caller did not pin a single light value.
      var faceLight = light;
      if (opts.light == null && access) {
        faceLight = combineLight(access.light(
          x + face.dir[0], y + face.dir[1], z + face.dir[2]), opts.skyBrightness);
      }
      var verts = [];
      for (var ci = 0; ci < 4; ci++) {
        var c = face.corners[ci];
        var lx = c[0] ? box[3] : box[0];
        var ly = c[1] ? box[4] : box[1];
        var lz = c[2] ? box[5] : box[2];
        var fuv = faceUV(face.name, lx, ly, lz);
        var u = lerp(uv.u0, uv.u1, fuv[0]);
        var v = lerp(uv.v0, uv.v1, fuv[1]);
        verts.push([x + lx, y + ly, z + lz, u, v, faceLight, ao[ci],
          face.shade * (opts.shadeScale || 1), tint[0], tint[1], tint[2]]);
      }
      builder.quad(layer, verts);
    }
  }
  function resolveBoxTexture(tex, face, frontDir) {
    if (typeof tex === 'string') return tex;
    if (!tex) return 'stone';
    if (face.name === 'py') return tex.top || tex.all || tex.side || 'stone';
    if (face.name === 'ny') return tex.bottom || tex.all || tex.side || 'stone';
    if (frontDir != null) {
      var frontFace = ['nz', 'px', 'pz', 'nx'][frontDir & 3];
      var backFace = ['pz', 'nx', 'nz', 'px'][frontDir & 3];
      if (face.name === frontFace && tex.front) return tex.front;
      if (face.name === backFace && (tex.back || tex.front)) return tex.back || tex.front;
    }
    return tex.side || tex.all || tex.top || 'stone';
  }
  function defTextures(def) {
    return {
      top: faceTextureName(def, 'top'),
      bottom: faceTextureName(def, 'bottom'),
      side: faceTextureName(def, 'side'),
      front: faceTextureName(def, 'front'),
      back: faceTextureName(def, 'back')
    };
  }
  function layerForDef(def, opts) {
    var rt = def._renderType;
    if (rt === 'liquid') return /lava/.test(blockName(def)) ? 'opaque' : 'water';
    if (rt === 'glass' || rt === 'pane') return 'transparent';
    if (rt === 'leaves' || rt === 'cross' || rt === 'crop' || rt === 'torch' ||
        rt === 'ladder' || rt === 'rail' || rt === 'wire' || rt === 'lantern' ||
        rt === 'chain' || rt === 'pot' || rt === 'rod') return 'cutout';
    if (def.transparent && !def._opaque) return 'transparent';
    return 'opaque';
  }
  function tintForDef(def, opts) {
    if (def.tint) {
      var t = parseColor(def.tint);
      return [t[0], t[1], t[2]];
    }
    if (opts && opts.applyTint && def._tint) {
      return [def._tint[0], def._tint[1], def._tint[2]];
    }
    return [1, 1, 1];
  }
  // Should the face of `def` towards `neighbor` be drawn?
  function shouldRenderFace(def, neighbor, opts) {
    if (!neighbor) return true;
    if (neighbor._opaque) return false;
    var rt = def._renderType, nrt = neighbor._renderType;
    var sameKind = blockName(def) === blockName(neighbor);
    if (rt === 'glass' && nrt === 'glass') return false;
    if (rt === 'leaves' && nrt === 'leaves') return !!(opts && opts.fancyLeaves);
    if (rt === 'liquid' && nrt === 'liquid') return false;
    if (rt === 'pane' && nrt === 'pane' && sameKind) return false;
    if (rt === 'ice' || /ice/.test(blockName(def))) {
      if (/ice/.test(blockName(neighbor))) return false;
    }
    // Full cubes next to partial blocks still show their face (the partial
    // block culls its own coplanar face instead — see emitBox cullBottom).
    return true;
  }

  // ------------------------------------------------------ shape emitters
  function metaNum(meta) { return isNum(meta) ? meta | 0 : 0; }
  function metaProp(meta, key, fallback) {
    if (meta && typeof meta === 'object' && meta[key] != null) return meta[key];
    return fallback;
  }
  function facingOf(meta, def) {
    var f = metaProp(meta, 'facing', null);
    if (typeof f === 'string') {
      return { north: 0, east: 1, south: 2, west: 3 }[f.toLowerCase()] || 0;
    }
    if (isNum(f)) return f & 3;
    if (def && isNum(def.facing)) return def.facing & 3;
    return metaNum(meta) & 3;
  }
  var FACING_DIR = [[0, -1], [1, 0], [0, 1], [-1, 0]]; // N E S W (x,z)
  function makeShapeCtx(builder, access, x, y, z, def, meta, opts) {
    return {
      builder: builder, access: access, x: x, y: y, z: z, def: def,
      meta: meta, opts: opts, tex: defTextures(def),
      tint: tintForDef(def, opts), layer: layerForDef(def, opts),
      aoEnabled: opts.ao !== false,
      skyBrightness: opts.skyBrightness,
      neighbor: function (dx, dy, dz) { return access.get(x + dx, y + dy, z + dz); },
      lightAt: function (dx, dy, dz) {
        return combineLight(access.light(x + dx, y + dy, z + dz), opts.skyBrightness);
      },
      selfLight: function () {
        return combineLight(access.light(x, y, z), opts.skyBrightness);
      },
      belowOpaque: function () { return isOpaqueDef(access.get(x, y - 1, z)); },
      aboveOpaque: function () { return isOpaqueDef(access.get(x, y + 1, z)); }
    };
  }
  function ctxBox(ctx, box, extra) {
    var o = {
      layer: ctx.layer, tex: ctx.tex, tint: ctx.tint,
      aoEnabled: ctx.aoEnabled, skyBrightness: ctx.skyBrightness,
      cullBottom: ctx.belowOpaque()
    };
    if (extra) for (var k in extra) o[k] = extra[k];
    emitBox(ctx.builder, ctx.access, ctx.x, ctx.y, ctx.z, box, o);
  }
  function emitCube(ctx) {
    var faces = [];
    for (var i = 0; i < FACES.length; i++) {
      var face = FACES[i];
      var neighbor = ctx.neighbor(face.dir[0], face.dir[1], face.dir[2]);
      if (shouldRenderFace(ctx.def, neighbor, ctx.opts)) faces.push(face.name);
    }
    if (!faces.length) return;
    emitBox(ctx.builder, ctx.access, ctx.x, ctx.y, ctx.z,
      [0, 0, 0, 1, 1, 1], {
        layer: ctx.layer, tex: ctx.tex, tint: ctx.tint, faces: faces,
        aoEnabled: ctx.aoEnabled, skyBrightness: ctx.skyBrightness
      });
  }
  // Two diagonal quads (plants, saplings, flowers, kelp...).
  function emitCross(ctx, scale, heightScale) {
    var s = scale == null ? 0.85 : scale;
    var h = heightScale == null ? 1 : heightScale;
    var inset = (1 - s) / 2;
    var texName = ctx.tex.side;
    var uv = textureUV(texName);
    var light = Math.max(ctx.selfLight(), ctx.lightAt(0, 1, 0) * 0.9);
    var tint = ctx.tint;
    var quads = [
      [[inset, 0, inset], [1 - inset, 0, 1 - inset],
       [1 - inset, h, 1 - inset], [inset, h, inset]],
      [[1 - inset, 0, inset], [inset, 0, 1 - inset],
       [inset, h, 1 - inset], [1 - inset, h, inset]]
    ];
    for (var q = 0; q < quads.length; q++) {
      var verts = [];
      var uvs = [[uv.u0, uv.v1], [uv.u1, uv.v1], [uv.u1, uv.v0], [uv.u0, uv.v0]];
      for (var i = 0; i < 4; i++) {
        var p = quads[q][i];
        verts.push([ctx.x + p[0], ctx.y + p[1], ctx.z + p[2],
          uvs[i][0], uvs[i][1], light, 1, 0.92, tint[0], tint[1], tint[2]]);
      }
      ctx.builder.quadDouble('cutout', verts);
    }
  }
  function emitTorch(ctx) {
    var meta = metaNum(ctx.meta);
    var mount = metaProp(ctx.meta, 'mount', null);
    var facing = facingOf(ctx.meta, ctx.def);
    var isLantern = ctx.def._renderType === 'lantern' || /lantern/.test(blockName(ctx.def));
    var isCampfire = /campfire/.test(blockName(ctx.def));
    if (isCampfire) {
      ctxBox(ctx, [0.06, 0, 0.06, 0.94, 0.42, 0.94],
        { layer: 'cutout', tex: ctx.tex.side, cullBottom: true });
      return;
    }
    if (isLantern) {
      var hanging = metaProp(ctx.meta, 'hanging', (meta & 8) !== 0);
      var ly = hanging ? 0.32 : 0.02;
      ctxBox(ctx, [0.31, ly, 0.31, 0.69, ly + 0.55, 0.69],
        { layer: 'cutout', tex: ctx.tex.side, cullBottom: false });
      if (hanging) {
        ctxBox(ctx, [0.46, ly + 0.55, 0.46, 0.54, 1, 0.54],
          { layer: 'cutout', tex: 'chain', cullBottom: false });
      }
      return;
    }
    // Torch: small tilted box. Wall torches lean away from their wall.
    var wall = mount === 'wall' || (mount == null && meta >= 1 && meta <= 4);
    var lean = wall ? 0.22 : 0;
    var dir = FACING_DIR[facing];
    var cx = 0.5 + (wall ? dir[0] * 0.28 : 0);
    var cz = 0.5 + (wall ? dir[1] * 0.28 : 0);
    var baseY = wall ? 0.18 : 0;
    // Two stacked boxes approximate the lean without rotated geometry.
    ctxBox(ctx, [cx - 0.07, baseY, cz - 0.07, cx + 0.07, baseY + 0.34, cz + 0.07],
      { layer: 'cutout', tex: 'oak_planks', cullBottom: !wall && ctx.belowOpaque() });
    var hx = cx + (wall ? dir[0] * lean : 0);
    var hz = cz + (wall ? dir[1] * lean : 0);
    ctxBox(ctx, [hx - 0.11, baseY + 0.3, hz - 0.11, hx + 0.11, baseY + 0.62, hz + 0.11],
      { layer: 'cutout', tex: ctx.tex.side, cullBottom: false, light: 1 });
  }
  function emitWire(ctx) {
    var power = clamp(metaProp(ctx.meta, 'power', metaNum(ctx.meta) & 15), 0, 15);
    // Connections: neighbours that are wire or solid blocks get an arm.
    var arms = [];
    for (var f = 0; f < 4; f++) {
      var d = FACING_DIR[f];
      var n = ctx.neighbor(d[0], 0, d[1]);
      var nUp = ctx.neighbor(d[0], 1, d[1]);
      var nDown = ctx.neighbor(d[0], -1, d[1]);
      var connects = (n && n._renderType === 'wire') ||
        (nUp && nUp._renderType === 'wire') ||
        (nDown && nDown._renderType === 'wire' && !(n && n._opaque)) ||
        (n && n._opaque);
      if (connects) arms.push(f);
    }
    var bright = 0.25 + (power / 15) * 0.75;
    var tint = [bright, bright * (0.35 + power / 15 * 0.4), bright * 0.35];
    var light = Math.max(ctx.selfLight(), power / 15 * 0.7);
    function flatQuad(x0, z0, x1, z1, texName) {
      var uv = textureUV(texName);
      var y = ctx.y + 0.02;
      var verts = [
        [ctx.x + x0, y, ctx.z + z1, uv.u0, uv.v1, light, 1, 1, tint[0], tint[1], tint[2]],
        [ctx.x + x1, y, ctx.z + z1, uv.u1, uv.v1, light, 1, 1, tint[0], tint[1], tint[2]],
        [ctx.x + x1, y, ctx.z + z0, uv.u1, uv.v0, light, 1, 1, tint[0], tint[1], tint[2]],
        [ctx.x + x0, y, ctx.z + z0, uv.u0, uv.v0, light, 1, 1, tint[0], tint[1], tint[2]]
      ];
      ctx.builder.quad('cutout', verts);
    }
    if (!arms.length) {
      flatQuad(0.3, 0.3, 0.7, 0.7, 'redstone_wire_dot');
      return;
    }
    flatQuad(0.36, 0.36, 0.64, 0.64, 'redstone_wire_dot');
    arms.forEach(function (f) {
      var d = FACING_DIR[f];
      if (d[0] === 1) flatQuad(0.5, 0.42, 1, 0.58, 'redstone_wire_line');
      if (d[0] === -1) flatQuad(0, 0.42, 0.5, 0.58, 'redstone_wire_line');
      if (d[1] === 1) flatQuad(0.42, 0.5, 0.58, 1, 'redstone_wire_line');
      if (d[1] === -1) flatQuad(0.42, 0, 0.58, 0.5, 'redstone_wire_line');
    });
  }
  function emitDoor(ctx) {
    var meta = metaNum(ctx.meta);
    var facing = facingOf(ctx.meta, ctx.def);
    var open = metaProp(ctx.meta, 'open', (meta & 4) !== 0);
    var hingeRight = metaProp(ctx.meta, 'hinge', null) === 'right' || (meta & 16) !== 0;
    var thick = 0.19;
    // Closed: slab against the facing edge. Open: rotated 90 degrees to
    // lie along the hinge side. (Two-block doors emit per half; the
    // texture's top/bottom halves come from the block name suffix when
    // present, else the same tile.)
    var box;
    var effFacing = open ? (facing + (hingeRight ? 3 : 1)) & 3 : facing;
    if (effFacing === 0) box = hingeRight && open ? [1 - thick, 0, 0, 1, 1, 1] : [0, 0, 0, 1, 1, thick];
    else if (effFacing === 2) box = [0, 0, 1 - thick, 1, 1, 1];
    else if (effFacing === 1) box = [1 - thick, 0, 0, 1, 1, 1];
    else box = [0, 0, 0, thick, 1, 1];
    if (open && !hingeRight) {
      if (facing === 0) box = [0, 0, 0, thick, 1, 1];
      if (facing === 2) box = [1 - thick, 0, 0, 1, 1, 1];
      if (facing === 1) box = [0, 0, 0, 1, 1, thick];
      if (facing === 3) box = [0, 0, 1 - thick, 1, 1, 1];
    }
    ctxBox(ctx, box, { layer: 'opaque', frontDir: facing, cullBottom: ctx.belowOpaque() });
  }
  function emitSlab(ctx) {
    var meta = metaNum(ctx.meta);
    var top = metaProp(ctx.meta, 'half', null) === 'top' ||
      metaProp(ctx.meta, 'top', (meta & 1) !== 0 || meta >= 8);
    var box = top ? [0, 0.5, 0, 1, 1, 1] : [0, 0, 0, 1, 0.5, 1];
    ctxBox(ctx, box, {
      cullBottom: !top && ctx.belowOpaque(),
      cullTop: top && ctx.aboveOpaque()
    });
  }
  function emitStairs(ctx) {
    var meta = metaNum(ctx.meta);
    var facing = facingOf(ctx.meta, ctx.def);
    var upsideDown = metaProp(ctx.meta, 'half', null) === 'top' || (meta & 4) !== 0;
    var d = FACING_DIR[facing];
    // Lower (full footprint) half + raised quarter toward facing.
    var base = upsideDown ? [0, 0.5, 0, 1, 1, 1] : [0, 0, 0, 1, 0.5, 1];
    ctxBox(ctx, base, { cullBottom: !upsideDown && ctx.belowOpaque(),
      cullTop: upsideDown && ctx.aboveOpaque() });
    var step;
    var y0 = upsideDown ? 0.001 : 0.5, y1 = upsideDown ? 0.5 : 1;
    if (d[1] === -1) step = [0, y0, 0, 1, y1, 0.5];
    else if (d[1] === 1) step = [0, y0, 0.5, 1, y1, 1];
    else if (d[0] === 1) step = [0.5, y0, 0, 1, y1, 1];
    else step = [0, y0, 0, 0.5, y1, 1];
    ctxBox(ctx, step, { cullBottom: false, cullTop: false });
    // Corner shaping: if a perpendicular stair neighbour forms an inner or
    // outer corner, add/remove a quarter step. Approximation: add the
    // quarter when the side neighbour stair faces into this one.
    var sideDirs = [(facing + 1) & 3, (facing + 3) & 3];
    for (var i = 0; i < sideDirs.length; i++) {
      var sd = FACING_DIR[sideDirs[i]];
      var n = ctx.neighbor(sd[0], 0, sd[1]);
      if (n && n._renderType === 'stairs') {
        var nMeta = metaNum(ctx.access.meta(ctx.x + sd[0], ctx.y, ctx.z + sd[1]));
        if ((nMeta & 3) === facing) {
          var qx0 = sd[0] === 1 ? 0.5 : 0, qx1 = sd[0] === -1 ? 0.5 : 1;
          var qz0 = sd[1] === 1 ? 0.5 : 0, qz1 = sd[1] === -1 ? 0.5 : 1;
          if (d[0] !== 0) { qx0 = d[0] === 1 ? 0.5 : 0; qx1 = d[0] === 1 ? 1 : 0.5; }
          if (d[1] !== 0) { qz0 = d[1] === 1 ? 0.5 : 0; qz1 = d[1] === 1 ? 1 : 0.5; }
          ctxBox(ctx, [qx0, y0, qz0, qx1, y1, qz1],
            { cullBottom: false, cullTop: false });
        }
      }
    }
  }
  function connectsTo(ctx, dx, dz, kinds) {
    var n = ctx.neighbor(dx, 0, dz);
    if (!n) return false;
    if (n._opaque) return true;
    return kinds.indexOf(n._renderType) >= 0;
  }
  function emitFence(ctx) {
    var isWall = ctx.def._renderType === 'wall';
    var isGate = ctx.def._renderType === 'gate';
    var meta = metaNum(ctx.meta);
    if (isGate) {
      var facing = facingOf(ctx.meta, ctx.def);
      var open = metaProp(ctx.meta, 'open', (meta & 4) !== 0);
      if (open) {
        // Two swung panels against the posts.
        ctxBox(ctx, [0, 0.15, 0.42, 0.14, 0.95, 0.58], { cullBottom: false });
        ctxBox(ctx, [0.86, 0.15, 0.42, 1, 0.95, 0.58], { cullBottom: false });
      } else if (facing === 0 || facing === 2) {
        ctxBox(ctx, [0, 0.15, 0.42, 1, 0.95, 0.58], { cullBottom: false });
        ctxBox(ctx, [0.42, 0.3, 0.4, 0.58, 0.8, 0.6], { cullBottom: false });
      } else {
        ctxBox(ctx, [0.42, 0.15, 0, 0.58, 0.95, 1], { cullBottom: false });
        ctxBox(ctx, [0.4, 0.3, 0.42, 0.6, 0.8, 0.58], { cullBottom: false });
      }
      return;
    }
    var postHalf = isWall ? 0.25 : 0.13;
    var postTop = isWall ? 0.92 : 1;
    ctxBox(ctx, [0.5 - postHalf, 0, 0.5 - postHalf, 0.5 + postHalf, postTop, 0.5 + postHalf],
      { cullBottom: ctx.belowOpaque() });
    var kinds = isWall ? ['wall', 'fence', 'gate'] : ['fence', 'gate', 'wall'];
    for (var f = 0; f < 4; f++) {
      var d = FACING_DIR[f];
      if (!connectsTo(ctx, d[0], d[1], kinds)) continue;
      var railHalf = isWall ? 0.19 : 0.07;
      var heights = isWall ? [[0.05, 0.88]] : [[0.42, 0.58], [0.78, 0.94]];
      for (var hi = 0; hi < heights.length; hi++) {
        var hy = heights[hi];
        var box;
        if (d[0] === 1) box = [0.5, hy[0], 0.5 - railHalf, 1, hy[1], 0.5 + railHalf];
        else if (d[0] === -1) box = [0, hy[0], 0.5 - railHalf, 0.5, hy[1], 0.5 + railHalf];
        else if (d[1] === 1) box = [0.5 - railHalf, hy[0], 0.5, 0.5 + railHalf, hy[1], 1];
        else box = [0.5 - railHalf, hy[0], 0, 0.5 + railHalf, hy[1], 0.5];
        ctxBox(ctx, box, { cullBottom: false });
      }
    }
  }
  function emitLadder(ctx) {
    var facing = facingOf(ctx.meta, ctx.def);
    var d = FACING_DIR[facing];
    // Plane just off the wall it hangs on (facing = outward direction).
    var off = 0.06;
    var corners;
    if (facing === 0) corners = [[0, 0, off], [1, 0, off], [1, 1, off], [0, 1, off]];
    else if (facing === 2) corners = [[1, 0, 1 - off], [0, 0, 1 - off], [0, 1, 1 - off], [1, 1, 1 - off]];
    else if (facing === 1) corners = [[1 - off, 0, 0], [1 - off, 0, 1], [1 - off, 1, 1], [1 - off, 1, 0]];
    else corners = [[off, 0, 1], [off, 0, 0], [off, 1, 0], [off, 1, 1]];
    var uv = textureUV(ctx.tex.side);
    var light = ctx.selfLight();
    var uvs = [[uv.u0, uv.v1], [uv.u1, uv.v1], [uv.u1, uv.v0], [uv.u0, uv.v0]];
    var verts = corners.map(function (p, i) {
      return [ctx.x + p[0], ctx.y + p[1], ctx.z + p[2], uvs[i][0], uvs[i][1],
        light, 1, 0.85, ctx.tint[0], ctx.tint[1], ctx.tint[2]];
    });
    ctx.builder.quadDouble('cutout', verts);
    void d;
  }
  function emitRail(ctx) {
    var meta = metaNum(ctx.meta);
    var shape = metaProp(ctx.meta, 'shape', meta & 15);
    // Flat quad; curves/slopes approximated by rotating the tile via UV
    // permutation and lifting one edge for slopes.
    var uv = textureUV(ctx.tex.side);
    var light = Math.max(ctx.selfLight(), ctx.lightAt(0, 1, 0) * 0.9);
    var y0 = 0.03, y1 = 0.03, x0 = 0, x1 = 1, z0 = 0, z1 = 1;
    var rotate = 0;
    if (shape === 1) rotate = 1;                    // east-west
    else if (shape >= 2 && shape <= 5) rotate = shape - 2; // curves
    else if (shape >= 6 && shape <= 9) {            // slopes
      var slopeDir = shape - 6;
      if (slopeDir === 0) y0 = 0.55;
      if (slopeDir === 1) y1 = 0.55;
      rotate = slopeDir % 2;
    }
    var corners = [[x0, y0, z1], [x1, y0, z1], [x1, y1, z0], [x0, y1, z0]];
    var uvCorners = [[uv.u0, uv.v1], [uv.u1, uv.v1], [uv.u1, uv.v0], [uv.u0, uv.v0]];
    for (var r = 0; r < rotate; r++) uvCorners.push(uvCorners.shift());
    var verts = corners.map(function (p, i) {
      return [ctx.x + p[0], ctx.y + p[1], ctx.z + p[2],
        uvCorners[i][0], uvCorners[i][1], light, 1, 1,
        ctx.tint[0], ctx.tint[1], ctx.tint[2]];
    });
    ctx.builder.quadDouble('cutout', verts);
  }
  function emitPlate(ctx) {
    var pressed = metaProp(ctx.meta, 'pressed', (metaNum(ctx.meta) & 1) !== 0);
    var h = pressed ? 0.03 : 0.07;
    ctxBox(ctx, [0.06, 0, 0.06, 0.94, h, 0.94], { cullBottom: ctx.belowOpaque() });
  }
  function emitLever(ctx) {
    var meta = metaNum(ctx.meta);
    var on = metaProp(ctx.meta, 'on', (meta & 8) !== 0);
    var mount = metaProp(ctx.meta, 'mount', (meta >> 4) & 3); // 0 wall 1 floor 2 ceil
    var facing = facingOf(ctx.meta, ctx.def);
    var d = FACING_DIR[facing];
    if (mount === 1 || mount === 'floor') {
      ctxBox(ctx, [0.28, 0, 0.28, 0.72, 0.12, 0.72],
        { tex: 'cobblestone', cullBottom: ctx.belowOpaque() });
      var tilt = on ? 0.18 : -0.18;
      ctxBox(ctx, [0.44 + d[0] * tilt, 0.1, 0.44 + d[1] * tilt,
        0.56 + d[0] * tilt, 0.62, 0.56 + d[1] * tilt],
        { tex: 'oak_planks', cullBottom: false });
    } else if (mount === 2 || mount === 'ceiling') {
      ctxBox(ctx, [0.28, 0.88, 0.28, 0.72, 1, 0.72],
        { tex: 'cobblestone', cullBottom: false, cullTop: ctx.aboveOpaque() });
      ctxBox(ctx, [0.44, 0.38, 0.44, 0.56, 0.9, 0.56],
        { tex: 'oak_planks', cullBottom: false });
    } else {
      var bx = 0.5 - d[0] * 0.42, bz = 0.5 - d[1] * 0.42;
      ctxBox(ctx, [bx - 0.22, 0.28, bz - 0.22, bx + 0.22, 0.72, bz + 0.22],
        { tex: 'cobblestone', cullBottom: false });
      var hy = on ? 0.62 : 0.3;
      ctxBox(ctx, [0.44 + d[0] * 0.12, hy, 0.44 + d[1] * 0.12,
        0.56 + d[0] * 0.12, hy + 0.34, 0.56 + d[1] * 0.12],
        { tex: 'oak_planks', cullBottom: false });
    }
  }
  function emitButton(ctx) {
    var meta = metaNum(ctx.meta);
    var pressed = metaProp(ctx.meta, 'pressed', (meta & 8) !== 0);
    var facing = facingOf(ctx.meta, ctx.def);
    var d = FACING_DIR[facing];
    var depth = pressed ? 0.05 : 0.11;
    var cx = 0.5 - d[0] * (0.5 - depth / 2);
    var cz = 0.5 - d[1] * (0.5 - depth / 2);
    var hw = d[0] !== 0 ? depth / 2 : 0.19;
    var hd = d[1] !== 0 ? depth / 2 : 0.19;
    ctxBox(ctx, [cx - hw, 0.38, cz - hd, cx + hw, 0.62, cz + hd],
      { cullBottom: false });
  }
  function emitRepeater(ctx) {
    var meta = metaNum(ctx.meta);
    var facing = facingOf(ctx.meta, ctx.def);
    var powered = metaProp(ctx.meta, 'powered', (meta & 16) !== 0);
    var delay = clamp(metaProp(ctx.meta, 'delay', (meta >> 2) & 3), 0, 3);
    var isComparator = /comparator/.test(blockName(ctx.def));
    ctxBox(ctx, [0, 0, 0, 1, 0.13, 1],
      { tex: 'smooth_stone', cullBottom: ctx.belowOpaque() });
    var d = FACING_DIR[facing];
    // Two redstone torches: fixed at back, sliding with delay at front.
    var backOff = 0.32, frontOff = -0.05 - delay * 0.11;
    function torchAt(off, lit) {
      var cx = 0.5 + d[0] * off, cz = 0.5 + d[1] * off;
      ctxBox(ctx, [cx - 0.07, 0.13, cz - 0.07, cx + 0.07, 0.38, cz + 0.07],
        { layer: 'cutout', tex: lit ? 'redstone_torch' : 'torch',
          cullBottom: false, light: lit ? 0.95 : undefined });
    }
    torchAt(backOff, true);
    torchAt(frontOff, powered);
    if (isComparator) {
      // Third torch at the front centre, quartz-ish base tint.
      torchAt(-0.34, powered);
    }
  }
  function emitCrop(ctx) {
    var meta = metaNum(ctx.meta);
    var stage = clamp(metaProp(ctx.meta, 'stage', meta & 7), 0, 7);
    // Texture name carries the stage when the atlas has it.
    var baseName = blockName(ctx.def);
    var staged = baseName + '_' + stage;
    var savedSide = ctx.tex.side;
    if (ensureAtlas().index[staged] != null) ctx.tex.side = staged;
    var h = 0.35 + stage * 0.09;
    emitCross(ctx, 0.9, Math.min(1, h));
    ctx.tex.side = savedSide;
  }
  function emitBed(ctx) {
    var meta = metaNum(ctx.meta);
    var facing = facingOf(ctx.meta, ctx.def);
    var head = metaProp(ctx.meta, 'head', (meta & 8) !== 0);
    ctxBox(ctx, [0.03, 0.22, 0.03, 0.97, 0.56, 0.97],
      { frontDir: facing, cullBottom: false });
    // Legs.
    [[0.05, 0.05], [0.85, 0.05], [0.05, 0.85], [0.85, 0.85]].forEach(function (p) {
      ctxBox(ctx, [p[0], 0, p[1], p[0] + 0.1, 0.24, p[1] + 0.1],
        { tex: 'oak_planks', cullBottom: ctx.belowOpaque() });
    });
    if (head) {
      var d = FACING_DIR[facing];
      var px = 0.5 - d[0] * 0.28, pz = 0.5 - d[1] * 0.28;
      ctxBox(ctx, [px - 0.34, 0.56, pz - 0.34, px + 0.34, 0.68, pz + 0.34],
        { tex: 'white_wool', cullBottom: false });
    }
  }
  function emitSign(ctx) {
    var meta = metaNum(ctx.meta);
    var wall = /wall_sign/.test(blockName(ctx.def)) ||
      metaProp(ctx.meta, 'wall', false);
    if (wall) {
      var facing = facingOf(ctx.meta, ctx.def);
      var d = FACING_DIR[facing];
      var cx = 0.5 - d[0] * 0.42, cz = 0.5 - d[1] * 0.42;
      var hw = d[0] !== 0 ? 0.05 : 0.46;
      var hd = d[1] !== 0 ? 0.05 : 0.46;
      ctxBox(ctx, [cx - hw, 0.28, cz - hd, cx + hw, 0.82, cz + hd],
        { frontDir: facing, cullBottom: false });
      return;
    }
    var rotation = clamp(metaProp(ctx.meta, 'rotation', meta & 15), 0, 15);
    var angle = rotation / 16 * Math.PI * 2;
    // Board approximated axis-aligned to the nearest quarter turn, post
    // always centred; 16-step rotation would need rotated quads (the
    // entity renderer does those, chunk meshing stays axis-aligned).
    var quarter = Math.round(rotation / 4) & 3;
    void angle;
    ctxBox(ctx, [0.44, 0, 0.44, 0.56, 0.5, 0.56],
      { tex: 'oak_planks', cullBottom: ctx.belowOpaque() });
    if (quarter === 0 || quarter === 2) {
      ctxBox(ctx, [0.04, 0.42, 0.43, 0.96, 0.94, 0.57],
        { frontDir: quarter === 0 ? 2 : 0, cullBottom: false });
    } else {
      ctxBox(ctx, [0.43, 0.42, 0.04, 0.57, 0.94, 0.96],
        { frontDir: quarter === 1 ? 1 : 3, cullBottom: false });
    }
  }
  function emitCactus(ctx) {
    var inset = 1 / 16;
    ctxBox(ctx, [inset, 0, inset, 1 - inset, 1, 1 - inset],
      { cullBottom: ctx.belowOpaque(), cullTop: false });
  }
  function emitSnowLayer(ctx) {
    var meta = metaNum(ctx.meta);
    var layers = clamp(metaProp(ctx.meta, 'layers', (meta & 7) + 1), 1, 8);
    var h = layers / 8;
    ctxBox(ctx, [0, 0, 0, 1, h, 1],
      { cullBottom: ctx.belowOpaque(), cullTop: layers === 8 && ctx.aboveOpaque() });
  }
  function emitCarpet(ctx) {
    ctxBox(ctx, [0, 0, 0, 1, 0.07, 1], { cullBottom: ctx.belowOpaque() });
  }
  function emitFarmland(ctx) {
    var meta = metaNum(ctx.meta);
    var moisture = clamp(metaProp(ctx.meta, 'moisture', meta & 7), 0, 7);
    var saved = ctx.tex.top;
    if (moisture >= 7 && ensureAtlas().index.farmland_moist != null) {
      ctx.tex.top = 'farmland_moist';
    }
    ctxBox(ctx, [0, 0, 0, 1, 0.94, 1], { cullBottom: ctx.belowOpaque() });
    ctx.tex.top = saved;
  }
  function emitPath(ctx) {
    ctxBox(ctx, [0, 0, 0, 1, 0.94, 1], { cullBottom: ctx.belowOpaque() });
  }
  function emitTrapdoor(ctx) {
    var meta = metaNum(ctx.meta);
    var facing = facingOf(ctx.meta, ctx.def);
    var open = metaProp(ctx.meta, 'open', (meta & 4) !== 0);
    var top = metaProp(ctx.meta, 'half', null) === 'top' || (meta & 8) !== 0;
    var thick = 0.19;
    if (!open) {
      var y0 = top ? 1 - thick : 0;
      ctxBox(ctx, [0, y0, 0, 1, y0 + thick, 1],
        { cullBottom: !top && ctx.belowOpaque(), cullTop: top && ctx.aboveOpaque() });
      return;
    }
    var d = FACING_DIR[facing];
    var box;
    if (d[1] === -1) box = [0, 0, 0, 1, 1, thick];
    else if (d[1] === 1) box = [0, 0, 1 - thick, 1, 1, 1];
    else if (d[0] === 1) box = [1 - thick, 0, 0, 1, 1, 1];
    else box = [0, 0, 0, thick, 1, 1];
    ctxBox(ctx, box, { frontDir: facing, cullBottom: false });
  }
  function emitPane(ctx) {
    var isBars = /bars/.test(blockName(ctx.def));
    var thick = isBars ? 0.09 : 0.07;
    // Centre post plus arms toward connecting neighbours (glass, panes,
    // opaque blocks).
    ctxBox(ctx, [0.5 - thick, 0, 0.5 - thick, 0.5 + thick, 1, 0.5 + thick],
      { layer: 'transparent', cullBottom: false });
    for (var f = 0; f < 4; f++) {
      var d = FACING_DIR[f];
      var n = ctx.neighbor(d[0], 0, d[1]);
      var connects = n && (n._opaque || n._renderType === 'pane' ||
        n._renderType === 'glass');
      if (!connects) continue;
      var box;
      if (d[0] === 1) box = [0.5, 0, 0.5 - thick, 1, 1, 0.5 + thick];
      else if (d[0] === -1) box = [0, 0, 0.5 - thick, 0.5, 1, 0.5 + thick];
      else if (d[1] === 1) box = [0.5 - thick, 0, 0.5, 0.5 + thick, 1, 1];
      else box = [0.5 - thick, 0, 0, 0.5 + thick, 1, 0.5];
      ctxBox(ctx, box, { layer: 'transparent', cullBottom: false });
    }
  }
  function emitGlass(ctx) {
    // Full cube, but faces between two glass blocks are culled by
    // shouldRenderFace; stained glass tints via its texture colour.
    emitCube(ctx);
  }
  function emitLiquid(ctx) {
    var meta = metaNum(ctx.meta);
    var level = clamp(metaProp(ctx.meta, 'level', meta & 7), 0, 7);
    var isLava = /lava/.test(blockName(ctx.def));
    var above = ctx.neighbor(0, 1, 0);
    var aboveSame = above && above._renderType === 'liquid' &&
      (/lava/.test(blockName(above)) === isLava);
    var height = aboveSame ? 1 : (level === 0 ? 0.875 : 0.875 - level * 0.09);
    height = clamp(height, 0.12, 1);
    var layer = isLava ? 'opaque' : 'water';
    var tint = ctx.tint;
    if (!ctx.def.tint && !isLava) tint = [1, 1, 1]; // texture carries colour
    var faces = [];
    // Top surface only when not covered by same liquid.
    if (!aboveSame) faces.push('py');
    var below = ctx.neighbor(0, -1, 0);
    if (!below || (!below._opaque && below._renderType !== 'liquid')) faces.push('ny');
    for (var f = 0; f < 4; f++) {
      var d = FACING_DIR[f];
      var n = ctx.neighbor(d[0], 0, d[1]);
      var faceName = ['nz', 'px', 'pz', 'nx'][f];
      if (!n) { faces.push(faceName); continue; }
      if (n._opaque) continue;
      if (n._renderType === 'liquid' && (/lava/.test(blockName(n)) === isLava)) continue;
      faces.push(faceName);
    }
    if (!faces.length) return;
    var light = isLava ? 1 : Math.max(ctx.selfLight(), 0.35);
    emitBox(ctx.builder, ctx.access, ctx.x, ctx.y, ctx.z,
      [0, 0, 0, 1, height, 1], {
        layer: layer, tex: ctx.tex, tint: tint, faces: faces,
        aoEnabled: false, skyBrightness: ctx.skyBrightness,
        light: isLava ? 1 : (ctx.opts.liquidLight == null ? undefined : light)
      });
    // Flowing surface hint: a slightly raised cross quad when level > 0
    // gives the surface a visible current direction in still frames.
    if (level > 0 && !aboveSame && !isLava) {
      var uv = textureUV(ctx.tex.top);
      var y = ctx.y + height + 0.005;
      var verts = [
        [ctx.x, y, ctx.z + 1, uv.u0, uv.v1, light, 1, 1, 1.08, 1.08, 1.08],
        [ctx.x + 1, y, ctx.z + 1, uv.u1, uv.v1, light, 1, 1, 1.08, 1.08, 1.08],
        [ctx.x + 1, y, ctx.z, uv.u1, uv.v0, light, 1, 1, 1.08, 1.08, 1.08],
        [ctx.x, y, ctx.z, uv.u0, uv.v0, light, 1, 1, 1.08, 1.08, 1.08]
      ];
      ctx.builder.quad('water', verts);
    }
  }
  function emitPot(ctx) {
    ctxBox(ctx, [0.31, 0, 0.31, 0.69, 0.38, 0.69],
      { layer: 'cutout', cullBottom: ctx.belowOpaque() });
    var plant = metaProp(ctx.meta, 'plant', null) || ctx.def.plant;
    if (plant) {
      var saved = ctx.tex.side;
      ctx.tex.side = String(plant);
      emitCross(ctx, 0.55, 0.75);
      ctx.tex.side = saved;
    }
  }
  function emitHead(ctx) {
    var meta = metaNum(ctx.meta);
    var rotation = clamp(metaProp(ctx.meta, 'rotation', meta & 15), 0, 15);
    var quarter = Math.round(rotation / 4) & 3;
    ctxBox(ctx, [0.25, 0, 0.25, 0.75, 0.5, 0.75],
      { frontDir: [2, 1, 0, 3][quarter], cullBottom: ctx.belowOpaque() });
  }
  function emitCake(ctx) {
    var meta = metaNum(ctx.meta);
    var bites = clamp(metaProp(ctx.meta, 'bites', meta & 7), 0, 6);
    var x0 = 0.06 + bites * 0.13;
    ctxBox(ctx, [x0, 0, 0.06, 0.94, 0.5, 0.94],
      { cullBottom: ctx.belowOpaque() });
  }
  function emitAnvil(ctx) {
    var facing = facingOf(ctx.meta, ctx.def);
    var alongX = facing === 1 || facing === 3;
    ctxBox(ctx, [0.12, 0, 0.12, 0.88, 0.22, 0.88],
      { cullBottom: ctx.belowOpaque() });
    ctxBox(ctx, [0.31, 0.22, 0.31, 0.69, 0.62, 0.69], { cullBottom: false });
    if (alongX) ctxBox(ctx, [0, 0.62, 0.19, 1, 1, 0.81], { cullBottom: false });
    else ctxBox(ctx, [0.19, 0.62, 0, 0.81, 1, 1], { cullBottom: false });
  }
  function emitChain(ctx) {
    ctxBox(ctx, [0.42, 0, 0.42, 0.58, 1, 0.58],
      { layer: 'cutout', cullBottom: false, cullTop: false });
  }
  function emitRod(ctx) {
    var isCandle = /candle/.test(blockName(ctx.def));
    var meta = metaNum(ctx.meta);
    var count = isCandle ? clamp(metaProp(ctx.meta, 'candles', (meta & 3) + 1), 1, 4) : 1;
    var offsets = [[0, 0], [-0.16, 0.12], [0.16, -0.1], [0.05, 0.2]];
    for (var i = 0; i < count; i++) {
      var cx = 0.5 + offsets[i][0], cz = 0.5 + offsets[i][1];
      var w = isCandle ? 0.11 : 0.07;
      var h = isCandle ? 0.42 : 1;
      ctxBox(ctx, [cx - w, 0, cz - w, cx + w, h, cz + w],
        { layer: 'cutout', cullBottom: ctx.belowOpaque(), cullTop: false });
    }
  }
  function emitLeaves(ctx) {
    // Fancy: interior faces drawn. Fast: culled against other leaves.
    emitCube(ctx);
  }
  var SHAPE_EMITTERS = {
    cube: emitCube, cross: function (ctx) { emitCross(ctx); },
    torch: emitTorch, lantern: emitTorch, wire: emitWire, door: emitDoor,
    slab: emitSlab, stairs: emitStairs, fence: emitFence, wall: emitFence,
    gate: emitFence, ladder: emitLadder, rail: emitRail, plate: emitPlate,
    lever: emitLever, button: emitButton, repeater: emitRepeater,
    crop: emitCrop, bed: emitBed, sign: emitSign, cactus: emitCactus,
    snow: emitSnowLayer, carpet: emitCarpet, farmland: emitFarmland,
    path: emitPath, trapdoor: emitTrapdoor, pane: emitPane, glass: emitGlass,
    liquid: emitLiquid, pot: emitPot, head: emitHead, cake: emitCake,
    anvil: emitAnvil, chain: emitChain, rod: emitRod, leaves: emitLeaves
  };
  // meshChunk(world, cx, cz, opts) — pure, no GL. opts: {ao:true,
  // fancyLeaves:true, skyBrightness:1, yMin, yMax, applyTint}
  function meshChunk(world, cx, cz, opts) {
    opts = opts || {};
    if (opts.fancyLeaves == null) opts.fancyLeaves = true;
    ensureAtlas();
    var access = opts.access || makeWorldAccess(world, opts);
    var builder = new MeshBuilder();
    var x0 = cx * V.CHUNK, z0 = cz * V.CHUNK;
    var yMin = clamp(opts.yMin == null ? 0 : opts.yMin, 0, V.WORLD_H - 1);
    var yMax = clamp(opts.yMax == null ? V.WORLD_H - 1 : opts.yMax, yMin, V.WORLD_H - 1);
    var blocks = 0;
    for (var y = yMin; y <= yMax; y++) {
      for (var z = z0; z < z0 + V.CHUNK; z++) {
        for (var x = x0; x < x0 + V.CHUNK; x++) {
          var def = access.get(x, y, z);
          if (!def) continue;
          blocks++;
          var meta = access.meta(x, y, z);
          var ctx = makeShapeCtx(builder, access, x, y, z, def, meta, opts);
          var emitter = SHAPE_EMITTERS[def._renderType] || emitCube;
          try {
            emitter(ctx);
          } catch (err) {
            // One bad block shape must not lose the whole chunk.
            try { emitCube(ctx); } catch (err2) { /* skip block */ }
          }
        }
      }
    }
    var finished = builder.finish();
    var totalVerts = 0;
    ['opaque', 'cutout', 'transparent', 'water'].forEach(function (k) {
      totalVerts += finished[k].length / V.VERTEX_STRIDE;
    });
    return {
      cx: cx, cz: cz,
      opaque: finished.opaque, cutout: finished.cutout,
      transparent: finished.transparent, water: finished.water,
      quadCount: finished.quadCount,
      vertexCount: totalVerts,
      triangleCount: totalVerts / 3,
      blockCount: blocks
    };
  }
  V.meshChunk = meshChunk;
  V.MeshBuilder = MeshBuilder;
  V.FACES = FACES;
  V.faceAO = faceAO;
  V.shouldRenderFace = shouldRenderFace;

  // ------------------------------------------------------------ shaders
  var BLOCK_VERT = [
    'attribute vec3 aPos;',
    'attribute vec2 aUV;',
    'attribute vec3 aData;',   // light, ao, faceShade
    'attribute vec3 aTint;',
    'uniform mat4 uMVP;',
    'uniform vec3 uCamPos;',
    'uniform float uBrightness;',
    'varying vec2 vUV;',
    'varying vec3 vColor;',
    'varying float vDist;',
    'void main() {',
    '  vec4 wp = vec4(aPos, 1.0);',
    '  gl_Position = uMVP * wp;',
    '  vUV = aUV;',
    '  float lightCurve = mix(0.16, 1.0, pow(clamp(aData.x, 0.0, 1.0), 1.35));',
    '  vColor = aTint * aData.z * aData.y * lightCurve * uBrightness;',
    '  vDist = distance(aPos, uCamPos);',
    '}'
  ].join('\n');
  var BLOCK_FRAG = [
    'precision mediump float;',
    'uniform sampler2D uTex;',
    'uniform vec3 uFogColor;',
    'uniform float uFogNear;',
    'uniform float uFogFar;',
    'uniform float uAlphaTest;',
    'uniform float uAlpha;',
    'varying vec2 vUV;',
    'varying vec3 vColor;',
    'varying float vDist;',
    'void main() {',
    '  vec4 tex = texture2D(uTex, vUV);',
    '  if (tex.a < uAlphaTest) discard;',
    '  vec3 col = tex.rgb * vColor;',
    '  float fogF = smoothstep(uFogNear, uFogFar, vDist);',
    '  col = mix(col, uFogColor, fogF);',
    '  gl_FragColor = vec4(col, tex.a * uAlpha);',
    '}'
  ].join('\n');
  var COLOR_VERT = [
    'attribute vec3 aPos;',
    'attribute vec4 aColor;',
    'uniform mat4 uMVP;',
    'uniform vec3 uCamPos;',
    'uniform float uPointSize;',
    'varying vec4 vColor;',
    'varying float vDist;',
    'void main() {',
    '  gl_Position = uMVP * vec4(aPos, 1.0);',
    '  gl_PointSize = uPointSize;',
    '  vColor = aColor;',
    '  vDist = distance(aPos, uCamPos);',
    '}'
  ].join('\n');
  var COLOR_FRAG = [
    'precision mediump float;',
    'uniform vec3 uFogColor;',
    'uniform float uFogNear;',
    'uniform float uFogFar;',
    'uniform float uAlpha;',
    'varying vec4 vColor;',
    'varying float vDist;',
    'void main() {',
    '  float fogF = smoothstep(uFogNear, uFogFar, vDist);',
    '  vec3 col = mix(vColor.rgb, uFogColor, fogF);',
    '  gl_FragColor = vec4(col, vColor.a * uAlpha);',
    '}'
  ].join('\n');
  var SKY_VERT = [
    'attribute vec3 aPos;',
    'uniform mat4 uMVP;',
    'varying vec3 vDir;',
    'void main() {',
    '  vDir = aPos;',
    '  vec4 p = uMVP * vec4(aPos, 1.0);',
    '  gl_Position = p.xyww;', // pin to far plane
    '}'
  ].join('\n');
  var SKY_FRAG = [
    'precision mediump float;',
    'uniform vec3 uZenith;',
    'uniform vec3 uHorizon;',
    'uniform vec3 uGround;',
    'uniform vec3 uSunDir;',
    'uniform vec3 uSunGlow;',
    'varying vec3 vDir;',
    'void main() {',
    '  vec3 d = normalize(vDir);',
    '  vec3 col;',
    '  if (d.y >= 0.0) col = mix(uHorizon, uZenith, pow(d.y, 0.62));',
    '  else col = mix(uHorizon, uGround, pow(-d.y, 0.7));',
    '  float sunAmt = pow(max(dot(d, normalize(uSunDir)), 0.0), 18.0);',
    '  col += uSunGlow * sunAmt;',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');
  function compileShader(gl, type, source) {
    var shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      var log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error('著色器編譯失敗：' + log);
    }
    return shader;
  }
  function makeProgram(gl, vertSrc, fragSrc, attribs) {
    var vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
    var fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
    var prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    // Bind attribute locations before linking so VAO-less state setup is
    // stable across programs.
    attribs.forEach(function (name, i) { gl.bindAttribLocation(prog, i, name); });
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      var log = gl.getProgramInfoLog(prog);
      gl.deleteProgram(prog);
      throw new Error('著色器連結失敗：' + log);
    }
    var uniforms = {};
    var count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
    for (var i = 0; i < count; i++) {
      var info = gl.getActiveUniform(prog, i);
      uniforms[info.name] = gl.getUniformLocation(prog, info.name);
    }
    return { program: prog, uniforms: uniforms, attribs: attribs };
  }
  function uploadTexture(gl, canvas, opts) {
    opts = opts || {};
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    // No mipmaps: atlas tiles would bleed into each other at distance.
    // NEAREST keeps the pixel-art look; half-texel UV insets prevent seams.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S,
      opts.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T,
      opts.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (canvas) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    } else {
      // 1x1 magenta placeholder so draws never sample an incomplete texture.
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA,
        gl.UNSIGNED_BYTE, new Uint8Array([255, 0, 255, 255]));
    }
    return tex;
  }
  function makeBuffer(gl, data, dynamic) {
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    return { buf: buf, count: data.length };
  }
  // --------------------------------------------------------- environment
  // Normalise the many shapes env/time data may arrive in.
  function resolveEnv(env, world) {
    env = env || {};
    var out = {};
    var t = env.timeOfDay != null ? env.timeOfDay :
      (env.time != null ? env.time :
        (env.dayTime != null ? env.dayTime :
          (world && world.timeOfDay != null ? world.timeOfDay :
            (world && world.time != null ? world.time : 0.32))));
    var f;
    if (t > 24) f = (t % 24000) / 24000;       // Minecraft ticks
    else if (t > 1) f = (t % 24) / 24;          // hours: 6 = sunrise-ish
    else f = t;                                  // 0 sunrise, .25 noon
    if (t > 1 && t <= 24) f = fract(f - 0.25);  // convert clock to cycle
    out.timeFraction = fract(f);
    var sunAngle = env.sunAngle != null ? env.sunAngle : out.timeFraction * Math.PI * 2;
    out.sunDir = env.sunDir ? vecNormalize(env.sunDir) :
      vecNormalize([Math.cos(sunAngle), Math.sin(sunAngle), 0.28]);
    out.moonDir = [-out.sunDir[0], -out.sunDir[1], -out.sunDir[2]];
    var sunH = out.sunDir[1];
    out.skyBrightness = env.skyBrightness != null ? clamp01(env.skyBrightness) :
      clamp01(0.14 + 0.86 * smoothstep(-0.12, 0.32, sunH));
    out.isNight = sunH < -0.05;
    out.starAlpha = clamp01(smoothstep(0.02, -0.22, sunH));
    // Sky palette by sun height: night -> dawn -> day -> dusk.
    var dayZen = parseColor('#6fb7e8'), dayHor = parseColor('#cfe8f5');
    var nightZen = parseColor('#050914'), nightHor = parseColor('#101a30');
    var dawnHor = parseColor('#f2a65a'), dawnZen = parseColor('#5a6aa8');
    var dayAmt = smoothstep(-0.05, 0.35, sunH);
    var dawnAmt = clamp01(1 - Math.abs(sunH) / 0.28) * (sunH > -0.3 ? 1 : 0);
    out.zenith = mixColor(mixColor(nightZen, dayZen, dayAmt), dawnZen, dawnAmt * 0.55);
    out.horizon = mixColor(mixColor(nightHor, dayHor, dayAmt), dawnHor, dawnAmt * 0.8);
    out.ground = shadeColor(out.horizon, 0.55);
    out.sunGlow = mixColor(parseColor('#000000'), parseColor('#f2a65a'),
      dawnAmt * 0.7 + dayAmt * 0.12);
    if (env.fogColor) out.fogColor = parseColor(env.fogColor);
    else out.fogColor = out.horizon;
    out.weather = env.weather || (world && world.weather) || 'clear';
    if (env.raining) out.weather = 'rain';
    if (env.snowing) out.weather = 'snow';
    out.underwater = !!(env.underwater || env.inWater || env.cameraInWater);
    out.inLava = !!env.inLava;
    out.entities = env.entities || env.mobs ||
      (world && (world.entities || world.mobs)) || [];
    out.droppedItems = env.droppedItems || env.items ||
      (world && (world.droppedItems || world.items)) || [];
    out.projectiles = env.projectiles || (world && world.projectiles) || [];
    out.xpOrbs = env.xpOrbs || env.orbs || (world && world.xpOrbs) || [];
    out.highlight = env.highlight || env.targetBlock || env.selectedBlock || null;
    out.breaking = env.breaking || env.breakProgress || null;
    out.heldBlock = env.heldBlock || env.heldItem || env.held ||
      (env.player && (env.player.heldBlock || env.player.heldItem || env.player.held)) || null;
    out.swing = env.swing != null ? env.swing : (env.swingProgress || 0);
    out.bobPhase = env.bobPhase || 0;
    out.bobAmount = env.bobAmount == null ? 0 : env.bobAmount;
    out.player = env.player || (world && world.player) || null;
    out.time = env.now != null ? env.now : nowMs() / 1000;
    out.cloudCover = env.cloudCover == null ? 0.55 : clamp01(env.cloudCover);
    out.showClouds = env.showClouds !== false;
    out.showHand = env.showHand !== false;
    return out;
  }
  V.resolveEnv = resolveEnv;

  // ------------------------------------------------------------ particles
  var PARTICLE_TYPES = {
    block_break: { life: [0.4, 0.9], speed: [1.2, 3.2], gravity: -14, size: [0.05, 0.11], drag: 0.6 },
    smoke: { life: [0.8, 1.8], speed: [0.2, 0.7], gravity: 1.6, size: [0.12, 0.3], grow: 0.35, color: [0.32, 0.32, 0.34, 0.55] },
    large_smoke: { life: [1.2, 2.6], speed: [0.3, 1], gravity: 1.2, size: [0.3, 0.6], grow: 0.5, color: [0.25, 0.25, 0.27, 0.6] },
    flame: { life: [0.35, 0.8], speed: [0.15, 0.6], gravity: 2.4, size: [0.08, 0.18], shrink: 0.8, color: [0.98, 0.55, 0.12, 0.95], additive: true },
    soul_flame: { life: [0.35, 0.8], speed: [0.15, 0.6], gravity: 2.4, size: [0.08, 0.18], shrink: 0.8, color: [0.25, 0.85, 0.9, 0.95], additive: true },
    lava_drip: { life: [0.6, 1.2], speed: [0.05, 0.2], gravity: -9, size: [0.05, 0.09], color: [0.95, 0.45, 0.1, 1], additive: true },
    splash: { life: [0.3, 0.7], speed: [1, 3], gravity: -12, size: [0.04, 0.09], color: [0.45, 0.65, 0.95, 0.85] },
    bubble: { life: [0.6, 1.4], speed: [0.1, 0.4], gravity: 3.5, size: [0.04, 0.1], color: [0.8, 0.92, 1, 0.7] },
    heart: { life: [0.8, 1.4], speed: [0.1, 0.4], gravity: 1.1, size: [0.12, 0.2], color: [0.95, 0.3, 0.45, 1], pulse: true },
    crit: { life: [0.3, 0.6], speed: [1.5, 3.5], gravity: -4, size: [0.05, 0.1], color: [1, 0.9, 0.45, 1], additive: true },
    magic_crit: { life: [0.3, 0.6], speed: [1.5, 3.5], gravity: -4, size: [0.05, 0.1], color: [0.55, 0.75, 1, 1], additive: true },
    portal: { life: [0.7, 1.6], speed: [0.4, 1.2], gravity: 0, size: [0.06, 0.14], color: [0.62, 0.36, 0.95, 0.9], additive: true, swirl: true },
    enchant: { life: [0.8, 1.8], speed: [0.2, 0.8], gravity: 0.4, size: [0.06, 0.12], color: [0.65, 0.9, 0.55, 0.95], additive: true, swirl: true },
    explosion: { life: [0.5, 1.1], speed: [3, 8], gravity: -3, size: [0.2, 0.5], grow: 0.8, color: [0.95, 0.6, 0.25, 0.9], additive: true },
    explosion_smoke: { life: [0.9, 2], speed: [1.5, 4.5], gravity: 0.8, size: [0.3, 0.7], grow: 0.7, color: [0.3, 0.29, 0.28, 0.65] },
    rain_splash: { life: [0.25, 0.5], speed: [0.6, 1.6], gravity: -10, size: [0.03, 0.06], color: [0.65, 0.78, 0.95, 0.8] },
    snow_puff: { life: [0.5, 1], speed: [0.4, 1.2], gravity: -2.5, size: [0.06, 0.14], color: [0.96, 0.98, 1, 0.9] },
    happy_villager: { life: [0.6, 1.2], speed: [0.2, 0.7], gravity: 1.4, size: [0.07, 0.13], color: [0.4, 0.95, 0.4, 1], additive: true },
    angry_villager: { life: [0.7, 1.3], speed: [0.1, 0.4], gravity: 1.6, size: [0.12, 0.18], color: [0.45, 0.12, 0.12, 1], pulse: true },
    note: { life: [0.7, 1.3], speed: [0.1, 0.4], gravity: 1.8, size: [0.12, 0.18], color: [0.5, 0.85, 0.4, 1], pulse: true },
    damage: { life: [0.3, 0.6], speed: [1, 2.6], gravity: -11, size: [0.05, 0.1], color: [0.75, 0.12, 0.12, 1] },
    totem: { life: [0.8, 1.8], speed: [1, 3.4], gravity: -3, size: [0.07, 0.14], color: [0.95, 0.8, 0.3, 1], additive: true },
    glow: { life: [0.6, 1.4], speed: [0.15, 0.6], gravity: 0.5, size: [0.05, 0.11], color: [0.75, 0.95, 0.55, 0.95], additive: true },
    sculk_charge: { life: [0.5, 1.1], speed: [0.5, 1.6], gravity: 0.8, size: [0.06, 0.12], color: [0.18, 0.91, 0.85, 0.95], additive: true, swirl: true },
    cherry_petal: { life: [1.4, 2.8], speed: [0.2, 0.7], gravity: -1.1, size: [0.07, 0.13], color: [0.98, 0.78, 0.87, 0.95], flutter: true },
    ash: { life: [1.2, 2.6], speed: [0.15, 0.6], gravity: -1.4, size: [0.04, 0.09], color: [0.55, 0.53, 0.52, 0.8], flutter: true }
  };
  var particlePool = [];
  var PARTICLE_CAP = 4000;
  function spawnParticles(type, x, y, z, n, opts) {
    opts = opts || {};
    var cfg = PARTICLE_TYPES[type] || PARTICLE_TYPES.smoke;
    var count = n == null ? 10 : n;
    var baseColor = opts.color ? parseColor(opts.color) :
      (opts.block ? blockParticleColor(opts.block) :
        (cfg.color ? cfg.color.slice() : [0.8, 0.8, 0.8, 1]));
    for (var i = 0; i < count; i++) {
      if (particlePool.length >= PARTICLE_CAP) particlePool.shift();
      var theta = Math.random() * Math.PI * 2;
      var phi = Math.acos(2 * Math.random() - 1);
      var speed = rngRange(Math.random, cfg.speed[0], cfg.speed[1]) *
        (opts.speedScale || 1);
      var spread = opts.spread == null ? 0.35 : opts.spread;
      var col = baseColor.slice();
      if (type === 'flame' || type === 'explosion') {
        col = mixColor(col, [1, 0.9, 0.4, 1], Math.random() * 0.6);
      } else {
        var v = 0.85 + Math.random() * 0.3;
        col[0] = clamp01(col[0] * v); col[1] = clamp01(col[1] * v);
        col[2] = clamp01(col[2] * v);
      }
      particlePool.push({
        type: type,
        x: x + (Math.random() - 0.5) * spread,
        y: y + (Math.random() - 0.5) * spread,
        z: z + (Math.random() - 0.5) * spread,
        vx: Math.sin(phi) * Math.cos(theta) * speed + (opts.vx || 0),
        vy: Math.cos(phi) * speed * 0.8 + (opts.vy || 0) +
          (cfg.gravity > 0 ? 0.4 : 0),
        vz: Math.sin(phi) * Math.sin(theta) * speed + (opts.vz || 0),
        life: 0,
        maxLife: rngRange(Math.random, cfg.life[0], cfg.life[1]),
        size: rngRange(Math.random, cfg.size[0], cfg.size[1]) * (opts.sizeScale || 1),
        color: col,
        gravity: cfg.gravity, drag: cfg.drag || 0.25,
        grow: cfg.grow || 0, shrink: cfg.shrink || 0,
        additive: !!cfg.additive, swirl: !!cfg.swirl,
        flutter: !!cfg.flutter, pulse: !!cfg.pulse,
        spin: Math.random() * Math.PI * 2,
        spinSpeed: (Math.random() - 0.5) * 7,
        seed: Math.random() * 100
      });
    }
    return count;
  }
  function blockParticleColor(block) {
    var def = normalizeBlock(block);
    if (!def) return [0.8, 0.8, 0.8, 1];
    var avg = textureAverage(faceTextureName(def, 'side'));
    if (avg[3] < 0.2) avg = def._color;
    return [avg[0], avg[1], avg[2], 1];
  }
  function updateParticles(dt) {
    dt = Math.min(dt || 0.016, 0.1);
    for (var i = particlePool.length - 1; i >= 0; i--) {
      var p = particlePool[i];
      p.life += dt;
      if (p.life >= p.maxLife) { particlePool.splice(i, 1); continue; }
      p.vy += p.gravity * dt;
      var dragF = Math.max(0, 1 - p.drag * dt);
      p.vx *= dragF; p.vz *= dragF;
      if (p.gravity > 0) p.vy *= Math.max(0, 1 - 0.8 * dt);
      if (p.swirl) {
        var ang = p.life * 5 + p.seed;
        p.vx += Math.cos(ang) * dt * 2.2;
        p.vz += Math.sin(ang) * dt * 2.2;
      }
      if (p.flutter) {
        p.vx += Math.sin(p.life * 6 + p.seed) * dt * 1.6;
        p.vz += Math.cos(p.life * 5 + p.seed) * dt * 1.6;
        if (p.vy < -1.1) p.vy = -1.1;
      }
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      p.spin += p.spinSpeed * dt;
    }
  }
  // Build billboard quads split by blend mode. Returns {normal, additive}
  // Float32Arrays in colour-vertex format [x,y,z,r,g,b,a].
  function particleGeometry(camera) {
    var right = cameraRight(camera);
    var up = cameraUp(camera);
    var normal = [], additive = [];
    for (var i = 0; i < particlePool.length; i++) {
      var p = particlePool[i];
      var t = p.life / p.maxLife;
      var alpha = p.color[3] * (t < 0.12 ? t / 0.12 : 1 - smoothstep(0.55, 1, t));
      if (alpha <= 0.01) continue;
      var size = p.size * (1 + p.grow * t) * (1 - p.shrink * t * 0.7);
      if (p.pulse) size *= 1 + Math.sin(p.life * 9 + p.seed) * 0.18;
      var cosS = Math.cos(p.spin) * size, sinS = Math.sin(p.spin) * size;
      var corners = [];
      var signs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
      for (var c = 0; c < 4; c++) {
        var lx = signs[c][0] * cosS - signs[c][1] * sinS;
        var ly = signs[c][0] * sinS + signs[c][1] * cosS;
        corners.push([
          p.x + right[0] * lx + up[0] * ly,
          p.y + right[1] * lx + up[1] * ly,
          p.z + right[2] * lx + up[2] * ly
        ]);
      }
      var arr = p.additive ? additive : normal;
      var order = [0, 1, 2, 0, 2, 3];
      for (var o = 0; o < 6; o++) {
        var v = corners[order[o]];
        arr.push(v[0], v[1], v[2], p.color[0], p.color[1], p.color[2], alpha);
      }
    }
    return { normal: new Float32Array(normal), additive: new Float32Array(additive) };
  }
  V.spawnParticles = spawnParticles;
  V.PARTICLE_TYPES = PARTICLE_TYPES;
  V.clearParticles = function () { particlePool.length = 0; };
  V.particleCount = function () { return particlePool.length; };

  // ------------------------------------------------------------- entities
  // Model part: {name, size:[w,h,d], offset:[x,y,z] (centre, model space,
  // y up from feet), pivot:[x,y,z], color, texture, swing:'leg'|'arm'|
  // 'legDiag'|'wing'|'tail'|'head', phase:0|PI, rot:[rx,ry,rz]}
  // Model space: forward is -z, matching RotY(yaw) with the shared camera
  // yaw convention.
  function part(name, size, offset, color, extra) {
    var p = { name: name, size: size, offset: offset, color: color };
    if (extra) for (var k in extra) p[k] = extra[k];
    if (!p.pivot) p.pivot = [offset[0], offset[1] + size[1] / 2, offset[2]];
    return p;
  }
  function humanoidModel(skin, shirt, pants, hair) {
    return [
      part('head', [0.5, 0.5, 0.5], [0, 1.55, 0], skin, { swing: 'head', pivot: [0, 1.32, 0] }),
      part('hair', [0.54, 0.16, 0.54], [0, 1.78, 0.01], hair, { swing: 'head', pivot: [0, 1.32, 0] }),
      part('torso', [0.55, 0.72, 0.3], [0, 0.98, 0], shirt),
      part('armL', [0.22, 0.68, 0.24], [-0.4, 0.98, 0], shirt, { swing: 'arm', phase: Math.PI, pivot: [-0.4, 1.3, 0] }),
      part('armR', [0.22, 0.68, 0.24], [0.4, 0.98, 0], shirt, { swing: 'arm', phase: 0, pivot: [0.4, 1.3, 0] }),
      part('legL', [0.24, 0.72, 0.26], [-0.15, 0.36, 0], pants, { swing: 'leg', phase: 0, pivot: [-0.15, 0.72, 0] }),
      part('legR', [0.24, 0.72, 0.26], [0.15, 0.36, 0], pants, { swing: 'leg', phase: Math.PI, pivot: [0.15, 0.72, 0] })
    ];
  }
  function quadrupedModel(body, head, leg, opts) {
    opts = opts || {};
    var bodyY = opts.bodyY || 0.72, bodyLen = opts.bodyLen || 1.05;
    var parts = [
      part('body', [0.62, 0.55, bodyLen], [0, bodyY, 0.05], body),
      part('head', [0.46, 0.46, 0.46], [0, bodyY + 0.18, -bodyLen / 2 - 0.18], head,
        { swing: 'head', pivot: [0, bodyY + 0.1, -bodyLen / 2] })
    ];
    if (opts.snout) {
      parts.push(part('snout', [0.28, 0.22, 0.22],
        [0, bodyY + 0.05, -bodyLen / 2 - 0.48], opts.snout,
        { swing: 'head', pivot: [0, bodyY + 0.1, -bodyLen / 2] }));
    }
    if (opts.ears) {
      parts.push(part('earL', [0.1, 0.18, 0.06], [-0.18, bodyY + 0.5, -bodyLen / 2 - 0.1], head,
        { swing: 'head', pivot: [0, bodyY + 0.1, -bodyLen / 2] }));
      parts.push(part('earR', [0.1, 0.18, 0.06], [0.18, bodyY + 0.5, -bodyLen / 2 - 0.1], head,
        { swing: 'head', pivot: [0, bodyY + 0.1, -bodyLen / 2] }));
    }
    if (opts.horns) {
      parts.push(part('hornL', [0.09, 0.3, 0.09], [-0.3, bodyY + 0.42, -bodyLen / 2 - 0.12], '#d8d0c0',
        { swing: 'head', pivot: [0, bodyY + 0.1, -bodyLen / 2] }));
      parts.push(part('hornR', [0.09, 0.3, 0.09], [0.3, bodyY + 0.42, -bodyLen / 2 - 0.12], '#d8d0c0',
        { swing: 'head', pivot: [0, bodyY + 0.1, -bodyLen / 2] }));
    }
    var legY = (bodyY - 0.27) / 2, legH = bodyY - 0.27;
    var legPos = [[-0.2, -bodyLen / 2 + 0.16, 0], [0.2, -bodyLen / 2 + 0.16, Math.PI],
      [-0.2, bodyLen / 2 - 0.08, Math.PI], [0.2, bodyLen / 2 - 0.08, 0]];
    legPos.forEach(function (lp, i) {
      parts.push(part('leg' + i, [0.2, legH, 0.22], [lp[0], legY, lp[1]], leg,
        { swing: 'leg', phase: lp[2], pivot: [lp[0], legH, lp[1]] }));
    });
    if (opts.tail !== false) {
      parts.push(part('tail', [0.12, 0.5, 0.12], [0, bodyY + 0.05, bodyLen / 2 + 0.18],
        opts.tailColor || leg, { swing: 'tail', pivot: [0, bodyY + 0.28, bodyLen / 2 + 0.1] }));
    }
    if (opts.saddle) {
      parts.push(part('saddle', [0.5, 0.12, 0.55], [0, bodyY + 0.33, 0], '#7a4a2a'));
    }
    if (opts.wool) {
      parts.push(part('wool', [0.78, 0.68, bodyLen * 0.92], [0, bodyY + 0.03, 0.05], opts.wool));
    }
    return parts;
  }
  var BUILTIN_MODELS = {};
  (function buildModels() {
    BUILTIN_MODELS.player = humanoidModel('#c89878', '#2a9a9a', '#3a4a9a', '#4a3421');
    BUILTIN_MODELS.zombie = humanoidModel('#4a7a3a', '#2a6a6a', '#3a3a6a', '#2c4a22');
    BUILTIN_MODELS.husk = humanoidModel('#b89a6a', '#8a6a42', '#6e5836', '#7a5a38');
    BUILTIN_MODELS.drowned = humanoidModel('#3a7a72', '#2a5a52', '#2a4a42', '#1e4038');
    BUILTIN_MODELS.skeleton = humanoidModel('#d8d8d0', '#c9c9c0', '#b8b8ae', '#d8d8d0');
    BUILTIN_MODELS.stray = humanoidModel('#c9d4d8', '#8aa4ae', '#a8bcc2', '#c9d4d8');
    BUILTIN_MODELS.wither_skeleton = humanoidModel('#2e2e2e', '#242424', '#1c1c1c', '#2e2e2e');
    BUILTIN_MODELS.villager = humanoidModel('#b88a62', '#6e5836', '#4a3a28', '#3a2c1c');
    BUILTIN_MODELS.wandering_trader = humanoidModel('#b88a62', '#2a4a8a', '#2a3a6a', '#3a2c1c');
    BUILTIN_MODELS.pillager = humanoidModel('#8a9a8a', '#4a4a52', '#33333a', '#2a2a2a');
    BUILTIN_MODELS.vindicator = humanoidModel('#8a9a8a', '#3a3a42', '#2a2a32', '#2a2a2a');
    BUILTIN_MODELS.evoker = humanoidModel('#8a9a8a', '#2a2a32', '#1e1e26', '#2a2a2a');
    BUILTIN_MODELS.witch = humanoidModel('#c9a87a', '#3a2a4a', '#2a1e38', '#1c1c1c');
    BUILTIN_MODELS.enderman = [
      part('head', [0.42, 0.42, 0.42], [0, 2.62, 0], '#16161c', { swing: 'head', pivot: [0, 2.42, 0] }),
      part('torso', [0.5, 1.0, 0.3], [0, 1.92, 0], '#1c1c22'),
      part('armL', [0.16, 1.35, 0.18], [-0.36, 1.75, 0], '#16161c', { swing: 'arm', phase: Math.PI, pivot: [-0.36, 2.4, 0] }),
      part('armR', [0.16, 1.35, 0.18], [0.36, 1.75, 0], '#16161c', { swing: 'arm', phase: 0, pivot: [0.36, 2.4, 0] }),
      part('legL', [0.18, 1.45, 0.2], [-0.14, 0.72, 0], '#16161c', { swing: 'leg', phase: 0, pivot: [-0.14, 1.45, 0] }),
      part('legR', [0.18, 1.45, 0.2], [0.14, 0.72, 0], '#16161c', { swing: 'leg', phase: Math.PI, pivot: [0.14, 1.45, 0] })
    ];
    BUILTIN_MODELS.creeper = [
      part('head', [0.55, 0.55, 0.55], [0, 1.42, 0], '#4a9a3a', { swing: 'head', pivot: [0, 1.16, 0] }),
      part('body', [0.5, 0.85, 0.36], [0, 0.74, 0], '#57a848'),
      part('legFL', [0.22, 0.36, 0.26], [-0.16, 0.18, -0.14], '#3d8a30', { swing: 'leg', phase: 0, pivot: [-0.16, 0.36, -0.14] }),
      part('legFR', [0.22, 0.36, 0.26], [0.16, 0.18, -0.14], '#3d8a30', { swing: 'leg', phase: Math.PI, pivot: [0.16, 0.36, -0.14] }),
      part('legBL', [0.22, 0.36, 0.26], [-0.16, 0.18, 0.16], '#3d8a30', { swing: 'leg', phase: Math.PI, pivot: [-0.16, 0.36, 0.16] }),
      part('legBR', [0.22, 0.36, 0.26], [0.16, 0.18, 0.16], '#3d8a30', { swing: 'leg', phase: 0, pivot: [0.16, 0.36, 0.16] })
    ];
    BUILTIN_MODELS.spider = (function () {
      var parts = [
        part('abdomen', [0.85, 0.6, 1.0], [0, 0.62, 0.45], '#3a3230'),
        part('head', [0.6, 0.55, 0.6], [0, 0.6, -0.42], '#453c3a', { swing: 'head', pivot: [0, 0.55, -0.15] })
      ];
      for (var i = 0; i < 4; i++) {
        var z = -0.35 + i * 0.34;
        parts.push(part('legL' + i, [0.95, 0.11, 0.11], [-0.72, 0.55, z], '#332c2a',
          { swing: 'legDiag', phase: i % 2 ? Math.PI : 0, pivot: [-0.3, 0.6, z] }));
        parts.push(part('legR' + i, [0.95, 0.11, 0.11], [0.72, 0.55, z], '#332c2a',
          { swing: 'legDiag', phase: i % 2 ? 0 : Math.PI, pivot: [0.3, 0.6, z] }));
      }
      return parts;
    })();
    BUILTIN_MODELS.cave_spider = BUILTIN_MODELS.spider;
    BUILTIN_MODELS.pig = quadrupedModel('#e89ab0', '#f0a8bc', '#e08aa0',
      { snout: '#d97a94', ears: true, tailColor: '#e89ab0', bodyY: 0.66 });
    BUILTIN_MODELS.cow = quadrupedModel('#6e4a38', '#7a5642', '#5d3e2e',
      { snout: '#c9a8a0', horns: true, ears: true, bodyY: 0.82, bodyLen: 1.15 });
    BUILTIN_MODELS.mooshroom = quadrupedModel('#a83a2a', '#b84a3a', '#96402f',
      { snout: '#c9a8a0', horns: true, bodyY: 0.82, bodyLen: 1.15 });
    BUILTIN_MODELS.sheep = quadrupedModel('#c9c2b4', '#8a7a6a', '#6e5f52',
      { ears: true, wool: '#ece8e0', bodyY: 0.78 });
    BUILTIN_MODELS.chicken = [
      part('body', [0.42, 0.5, 0.55], [0, 0.52, 0.05], '#f2f2f2'),
      part('head', [0.3, 0.36, 0.32], [0, 0.92, -0.28], '#f7f7f7', { swing: 'head', pivot: [0, 0.78, -0.15] }),
      part('beak', [0.18, 0.1, 0.16], [0, 0.88, -0.5], '#e8a81c', { swing: 'head', pivot: [0, 0.78, -0.15] }),
      part('wattle', [0.14, 0.18, 0.08], [0, 0.72, -0.42], '#c93a2a', { swing: 'head', pivot: [0, 0.78, -0.15] }),
      part('wingL', [0.08, 0.4, 0.45], [-0.26, 0.55, 0.05], '#e0e0e0', { swing: 'wing', pivot: [-0.22, 0.72, 0.05] }),
      part('wingR', [0.08, 0.4, 0.45], [0.26, 0.55, 0.05], '#e0e0e0', { swing: 'wing', pivot: [0.22, 0.72, 0.05] }),
      part('legL', [0.07, 0.32, 0.07], [-0.11, 0.16, 0], '#e8a81c', { swing: 'leg', phase: 0, pivot: [-0.11, 0.32, 0] }),
      part('legR', [0.07, 0.32, 0.07], [0.11, 0.16, 0], '#e8a81c', { swing: 'leg', phase: Math.PI, pivot: [0.11, 0.32, 0] })
    ];
    BUILTIN_MODELS.wolf = quadrupedModel('#b8b2a8', '#c9c2b8', '#a89f94',
      { snout: '#8a8078', ears: true, bodyY: 0.62, bodyLen: 0.95 });
    BUILTIN_MODELS.cat = quadrupedModel('#c9862e', '#d89a42', '#b87626',
      { ears: true, bodyY: 0.5, bodyLen: 0.8 });
    BUILTIN_MODELS.ocelot = BUILTIN_MODELS.cat;
    BUILTIN_MODELS.fox = quadrupedModel('#d87a32', '#e08a42', '#4a3428',
      { snout: '#f2ece0', ears: true, tailColor: '#d87a32', bodyY: 0.52, bodyLen: 0.85 });
    BUILTIN_MODELS.rabbit = [
      part('body', [0.36, 0.42, 0.5], [0, 0.42, 0.05], '#b8a894'),
      part('head', [0.32, 0.34, 0.34], [0, 0.74, -0.3], '#c9b8a4', { swing: 'head', pivot: [0, 0.6, -0.14] }),
      part('earL', [0.09, 0.42, 0.05], [-0.1, 1.08, -0.26], '#b8a894', { swing: 'head', pivot: [0, 0.6, -0.14] }),
      part('earR', [0.09, 0.42, 0.05], [0.1, 1.08, -0.26], '#b8a894', { swing: 'head', pivot: [0, 0.6, -0.14] }),
      part('legL', [0.12, 0.28, 0.3], [-0.12, 0.14, 0.14], '#a8947c', { swing: 'leg', phase: 0, pivot: [-0.12, 0.28, 0.14] }),
      part('legR', [0.12, 0.28, 0.3], [0.12, 0.14, 0.14], '#a8947c', { swing: 'leg', phase: 0, pivot: [0.12, 0.28, 0.14] })
    ];
    BUILTIN_MODELS.horse = quadrupedModel('#7a5238', '#8a5f42', '#6b4630',
      { snout: '#5d3e2a', ears: true, saddle: true, bodyY: 1.05, bodyLen: 1.35, tailColor: '#3a2c1c' });
    BUILTIN_MODELS.donkey = quadrupedModel('#8a8578', '#9a9488', '#7a7568',
      { snout: '#c9c2b4', ears: true, bodyY: 0.95, bodyLen: 1.2 });
    BUILTIN_MODELS.llama = quadrupedModel('#d8cdb8', '#e8ddc8', '#c9bca4',
      { ears: true, bodyY: 1.0, bodyLen: 1.05 });
    BUILTIN_MODELS.goat = quadrupedModel('#d8d4cc', '#e8e4dc', '#c9c4ba',
      { horns: true, ears: true, bodyY: 0.72, bodyLen: 0.95 });
    BUILTIN_MODELS.polar_bear = quadrupedModel('#ece8e0', '#f4f0e8', '#ddd8ce',
      { snout: '#d8d2c6', ears: true, bodyY: 0.92, bodyLen: 1.3 });
    BUILTIN_MODELS.panda = quadrupedModel('#f0ece4', '#f7f4ec', '#2a2a2a',
      { ears: true, bodyY: 0.88, bodyLen: 1.2 });
    BUILTIN_MODELS.bee = [
      part('body', [0.52, 0.5, 0.68], [0, 0.55, 0], '#e8b83a'),
      part('stripe', [0.54, 0.52, 0.18], [0, 0.55, 0.16], '#3a2c1c'),
      part('head', [0.42, 0.42, 0.36], [0, 0.58, -0.48], '#f2c93b', { swing: 'head', pivot: [0, 0.55, -0.3] }),
      part('wingL', [0.5, 0.04, 0.36], [-0.42, 0.86, -0.05], '#e8f4f8', { swing: 'wing', pivot: [-0.15, 0.82, -0.05] }),
      part('wingR', [0.5, 0.04, 0.36], [0.42, 0.86, -0.05], '#e8f4f8', { swing: 'wing', pivot: [0.15, 0.82, -0.05] })
    ];
    BUILTIN_MODELS.bat = [
      part('body', [0.34, 0.42, 0.44], [0, 0.55, 0], '#4a3d38'),
      part('head', [0.3, 0.3, 0.3], [0, 0.72, -0.32], '#5a4a44', { swing: 'head', pivot: [0, 0.62, -0.18] }),
      part('wingL', [0.75, 0.04, 0.42], [-0.55, 0.68, 0], '#3a2f2c', { swing: 'wing', pivot: [-0.16, 0.68, 0] }),
      part('wingR', [0.75, 0.04, 0.42], [0.55, 0.68, 0], '#3a2f2c', { swing: 'wing', pivot: [0.16, 0.68, 0] })
    ];
    BUILTIN_MODELS.squid = (function () {
      var parts = [part('mantle', [0.62, 0.85, 0.62], [0, 0.95, 0], '#3a4a7a')];
      for (var i = 0; i < 6; i++) {
        var a = i / 6 * Math.PI * 2;
        parts.push(part('tentacle' + i, [0.11, 0.65, 0.11],
          [Math.cos(a) * 0.22, 0.3, Math.sin(a) * 0.22], '#2e3d66',
          { swing: 'tail', phase: a, pivot: [Math.cos(a) * 0.22, 0.62, Math.sin(a) * 0.22] }));
      }
      return parts;
    })();
    BUILTIN_MODELS.cod = [
      part('body', [0.28, 0.4, 0.75], [0, 0.45, 0], '#a8875e', { swing: 'tail', pivot: [0, 0.45, -0.2] }),
      part('tail', [0.06, 0.42, 0.3], [0, 0.45, 0.5], '#96754e', { swing: 'tail', pivot: [0, 0.45, 0.32] })
    ];
    BUILTIN_MODELS.salmon = BUILTIN_MODELS.cod;
    BUILTIN_MODELS.tropical_fish = BUILTIN_MODELS.cod;
    BUILTIN_MODELS.pufferfish = [part('body', [0.55, 0.55, 0.6], [0, 0.45, 0], '#c9a83a')];
    BUILTIN_MODELS.turtle = [
      part('shell', [0.95, 0.4, 1.15], [0, 0.42, 0.05], '#4a7a3a'),
      part('head', [0.32, 0.3, 0.36], [0, 0.42, -0.72], '#6a9a52', { swing: 'head', pivot: [0, 0.4, -0.5] }),
      part('flipperFL', [0.42, 0.09, 0.3], [-0.62, 0.28, -0.38], '#6a9a52', { swing: 'wing', pivot: [-0.42, 0.3, -0.38] }),
      part('flipperFR', [0.42, 0.09, 0.3], [0.62, 0.28, -0.38], '#6a9a52', { swing: 'wing', pivot: [0.42, 0.3, -0.38] }),
      part('flipperBL', [0.42, 0.09, 0.3], [-0.62, 0.28, 0.48], '#6a9a52', { swing: 'wing', phase: Math.PI, pivot: [-0.42, 0.3, 0.48] }),
      part('flipperBR', [0.42, 0.09, 0.3], [0.62, 0.28, 0.48], '#6a9a52', { swing: 'wing', phase: Math.PI, pivot: [0.42, 0.3, 0.48] })
    ];
    BUILTIN_MODELS.slime = [part('body', [0.85, 0.8, 0.85], [0, 0.42, 0], '#6fc95e'),
      part('core', [0.45, 0.42, 0.45], [0, 0.42, 0], '#4a9a3e')];
    BUILTIN_MODELS.magma_cube = [part('body', [0.85, 0.8, 0.85], [0, 0.42, 0], '#7a2a16'),
      part('core', [0.5, 0.48, 0.5], [0, 0.42, 0], '#e25822')];
    BUILTIN_MODELS.blaze = (function () {
      var parts = [part('head', [0.5, 0.5, 0.5], [0, 1.55, 0], '#f2c93b', { swing: 'head', pivot: [0, 1.32, 0] })];
      for (var i = 0; i < 8; i++) {
        var a = i / 8 * Math.PI * 2;
        parts.push(part('rod' + i, [0.11, 0.55, 0.11],
          [Math.cos(a) * 0.42, 0.75 + (i % 2) * 0.25, Math.sin(a) * 0.42], '#e8a81c',
          { swing: 'tail', phase: a, pivot: [Math.cos(a) * 0.42, 1.05, Math.sin(a) * 0.42] }));
      }
      return parts;
    })();
    BUILTIN_MODELS.ghast = [
      part('body', [1.5, 1.5, 1.5], [0, 1.6, 0], '#ece8e4', { swing: 'head', pivot: [0, 1.6, 0] }),
      part('tentacleL', [0.18, 0.9, 0.18], [-0.45, 0.45, -0.3], '#ddd8d2', { swing: 'tail', pivot: [-0.45, 0.9, -0.3] }),
      part('tentacleR', [0.18, 0.9, 0.18], [0.45, 0.45, -0.3], '#ddd8d2', { swing: 'tail', phase: 2, pivot: [0.45, 0.9, -0.3] }),
      part('tentacleC', [0.18, 1.0, 0.18], [0, 0.4, 0.35], '#ddd8d2', { swing: 'tail', phase: 4, pivot: [0, 0.9, 0.35] })
    ];
    BUILTIN_MODELS.iron_golem = [
      part('head', [0.52, 0.55, 0.52], [0, 2.32, 0], '#c9c2b4', { swing: 'head', pivot: [0, 2.06, 0] }),
      part('torso', [0.95, 1.05, 0.6], [0, 1.55, 0], '#b8b0a0'),
      part('armL', [0.34, 1.35, 0.38], [-0.68, 1.38, 0], '#b0a894', { swing: 'arm', phase: Math.PI, pivot: [-0.68, 2.02, 0] }),
      part('armR', [0.34, 1.35, 0.38], [0.68, 1.38, 0], '#b0a894', { swing: 'arm', phase: 0, pivot: [0.68, 2.02, 0] }),
      part('legL', [0.38, 1.05, 0.42], [-0.26, 0.52, 0], '#a89f8c', { swing: 'leg', phase: 0, pivot: [-0.26, 1.05, 0] }),
      part('legR', [0.38, 1.05, 0.42], [0.26, 0.52, 0], '#a89f8c', { swing: 'leg', phase: Math.PI, pivot: [0.26, 1.05, 0] })
    ];
    BUILTIN_MODELS.snow_golem = [
      part('head', [0.55, 0.55, 0.55], [0, 1.55, 0], '#c98a1d', { swing: 'head', pivot: [0, 1.3, 0] }),
      part('body', [0.75, 0.75, 0.75], [0, 0.95, 0], '#f2fbfb'),
      part('base', [0.9, 0.6, 0.9], [0, 0.3, 0], '#e8f4f6'),
      part('armL', [0.65, 0.08, 0.08], [-0.65, 1.15, 0], '#6e5836', { swing: 'wing', pivot: [-0.36, 1.15, 0] }),
      part('armR', [0.65, 0.08, 0.08], [0.65, 1.15, 0], '#6e5836', { swing: 'wing', pivot: [0.36, 1.15, 0] })
    ];
    BUILTIN_MODELS.warden = [
      part('head', [0.7, 0.65, 0.65], [0, 2.45, 0], '#12333a', { swing: 'head', pivot: [0, 2.14, 0] }),
      part('torso', [0.95, 1.25, 0.55], [0, 1.55, 0], '#0e2a30'),
      part('armL', [0.36, 1.5, 0.4], [-0.7, 1.3, 0], '#0c2429', { swing: 'arm', phase: Math.PI, pivot: [-0.7, 2.05, 0] }),
      part('armR', [0.36, 1.5, 0.4], [0.7, 1.3, 0], '#0c2429', { swing: 'arm', phase: 0, pivot: [0.7, 2.05, 0] }),
      part('legL', [0.4, 1.0, 0.44], [-0.28, 0.5, 0], '#0c2429', { swing: 'leg', phase: 0, pivot: [-0.28, 1.0, 0] }),
      part('legR', [0.4, 1.0, 0.44], [0.28, 0.5, 0], '#0c2429', { swing: 'leg', phase: Math.PI, pivot: [0.28, 1.0, 0] })
    ];
    BUILTIN_MODELS.ender_dragon = (function () {
      var parts = [
        part('body', [1.1, 1.0, 3.2], [0, 1.6, 0.6], '#1c1c26'),
        part('neck', [0.6, 0.6, 1.4], [0, 1.9, -1.6], '#22222e', { swing: 'head', pivot: [0, 1.7, -0.9] }),
        part('head', [0.8, 0.7, 1.1], [0, 2.0, -2.7], '#262633', { swing: 'head', pivot: [0, 1.7, -0.9] }),
        part('wingL', [3.4, 0.08, 1.5], [-2.2, 2.15, -0.2], '#2e2e3d', { swing: 'wing', pivot: [-0.5, 2.1, -0.2] }),
        part('wingR', [3.4, 0.08, 1.5], [2.2, 2.15, -0.2], '#2e2e3d', { swing: 'wing', pivot: [0.5, 2.1, -0.2] })
      ];
      for (var i = 0; i < 5; i++) {
        parts.push(part('tail' + i, [0.7 - i * 0.1, 0.65 - i * 0.09, 1.0],
          [0, 1.55 - i * 0.08, 2.6 + i * 0.95], '#1c1c26',
          { swing: 'tail', phase: i * 0.7, pivot: [0, 1.6, 2.2 + i * 0.95] }));
      }
      return parts;
    })();
    BUILTIN_MODELS.wither = [
      part('headC', [0.55, 0.55, 0.55], [0, 2.2, 0], '#2a2a2a', { swing: 'head', pivot: [0, 1.95, 0] }),
      part('headL', [0.42, 0.42, 0.42], [-0.75, 2.05, 0], '#333333', { swing: 'head', pivot: [-0.4, 1.9, 0] }),
      part('headR', [0.42, 0.42, 0.42], [0.75, 2.05, 0], '#333333', { swing: 'head', pivot: [0.4, 1.9, 0] }),
      part('torso', [1.5, 0.55, 0.45], [0, 1.72, 0], '#242424'),
      part('spine', [0.4, 1.1, 0.35], [0, 0.95, 0], '#1c1c1c')
    ];
    BUILTIN_MODELS.boat = [
      part('hull', [1.35, 0.45, 1.9], [0, 0.32, 0], '#8a6a42'),
      part('rim', [1.5, 0.14, 2.05], [0, 0.58, 0], '#75582f'),
      part('seat', [1.1, 0.1, 0.4], [0, 0.5, 0.35], '#a0824f')
    ];
    BUILTIN_MODELS.minecart = [
      part('bin', [0.95, 0.55, 0.95], [0, 0.45, 0], '#6e6e72'),
      part('rim', [1.02, 0.12, 1.02], [0, 0.76, 0], '#55555a')
    ];
    BUILTIN_MODELS.armor_stand = humanoidModel('#a0824f', '#8a6a42', '#75582f', '#a0824f');
    BUILTIN_MODELS.item_frame = [part('frame', [0.7, 0.7, 0.08], [0, 0.6, 0], '#8a6a42')];
    BUILTIN_MODELS.painting = [part('canvas', [0.95, 0.95, 0.07], [0, 0.6, 0], '#c9b88a')];
  })();
  function resolveModel(entity) {
    var type = String(entity.type || entity.kind || entity.mobType || 'player').toLowerCase();
    if (entity.model && Array.isArray(entity.model)) return entity.model;
    if (entity.parts && Array.isArray(entity.parts)) return entity.parts;
    var mobs = V.MOBS || V.mobs || null;
    if (mobs) {
      var entry = Array.isArray(mobs) ?
        mobs.filter(function (m) { return m && (m.type === type || m.name === type); })[0] :
        mobs[type];
      if (entry) {
        if (Array.isArray(entry)) return entry;
        if (Array.isArray(entry.parts)) return entry.parts;
        if (Array.isArray(entry.model)) return entry.model;
        if (entry.model && Array.isArray(entry.model.parts)) return entry.model.parts;
      }
    }
    if (BUILTIN_MODELS[type]) return BUILTIN_MODELS[type];
    // Keyword fallbacks for unknown mob types.
    if (/skeleton/.test(type)) return BUILTIN_MODELS.skeleton;
    if (/zombie|husk|drowned/.test(type)) return BUILTIN_MODELS.zombie;
    if (/spider/.test(type)) return BUILTIN_MODELS.spider;
    if (/villager|trader|pillager|vindicator|evoker|witch|player|human/.test(type)) return BUILTIN_MODELS.villager;
    if (/fish|cod|salmon/.test(type)) return BUILTIN_MODELS.cod;
    if (/horse|donkey|mule/.test(type)) return BUILTIN_MODELS.horse;
    if (/dragon/.test(type)) return BUILTIN_MODELS.ender_dragon;
    if (/slime|cube/.test(type)) return BUILTIN_MODELS.slime;
    if (/boat|raft/.test(type)) return BUILTIN_MODELS.boat;
    if (/cart/.test(type)) return BUILTIN_MODELS.minecart;
    return BUILTIN_MODELS.player;
  }
  function normalizePart(raw) {
    // Accept sibling part shapes: {size|box|dimensions, offset|pos|position,
    // from/to corners, color|colour|texture, pivot|origin}.
    var size = raw.size || raw.box || raw.dimensions || raw.scale;
    var offset = raw.offset || raw.pos || raw.position || raw.center || raw.centre;
    if (!size && raw.from && raw.to) {
      size = [Math.abs(raw.to[0] - raw.from[0]), Math.abs(raw.to[1] - raw.from[1]),
        Math.abs(raw.to[2] - raw.from[2])];
      offset = [(raw.from[0] + raw.to[0]) / 2, (raw.from[1] + raw.to[1]) / 2,
        (raw.from[2] + raw.to[2]) / 2];
    }
    if (!size) size = [0.5, 0.5, 0.5];
    if (!offset) offset = [0, size[1] / 2, 0];
    // Parts authored in 1/16-block units (Minecraft model style) are
    // detected by magnitude and scaled down.
    var unitScale = (size[0] > 4 || size[1] > 4 || Math.abs(offset[1]) > 6) ? 1 / 16 : 1;
    return {
      name: raw.name || 'part',
      size: [size[0] * unitScale, size[1] * unitScale, size[2] * unitScale],
      offset: [offset[0] * unitScale, offset[1] * unitScale, offset[2] * unitScale],
      pivot: raw.pivot || raw.origin ?
        [(raw.pivot || raw.origin)[0] * unitScale,
         (raw.pivot || raw.origin)[1] * unitScale,
         (raw.pivot || raw.origin)[2] * unitScale] :
        [offset[0] * unitScale, (offset[1] + size[1] / 2) * unitScale, offset[2] * unitScale],
      color: raw.color || raw.colour || null,
      texture: raw.texture || null,
      swing: raw.swing || inferSwing(raw.name),
      phase: raw.phase || 0,
      rot: raw.rot || raw.rotation || null
    };
  }
  function inferSwing(name) {
    var n = String(name || '').toLowerCase();
    if (/head|neck/.test(n)) return 'head';
    if (/leg|foot/.test(n)) return 'leg';
    if (/arm|hand/.test(n)) return 'arm';
    if (/wing|flipper|fin/.test(n)) return 'wing';
    if (/tail/.test(n)) return 'tail';
    return null;
  }
  // Append one transformed box to colour and/or textured vertex arrays.
  // matrix maps model space -> world space. Colour boxes use the colour
  // format [x,y,z,r,g,b,a]; textured boxes use the chunk vertex format.
  function emitTransformedBox(colorArr, texArr, matrix, centre, size, style) {
    var hx = size[0] / 2, hy = size[1] / 2, hz = size[2] / 2;
    var min = [centre[0] - hx, centre[1] - hy, centre[2] - hz];
    var max = [centre[0] + hx, centre[1] + hy, centre[2] + hz];
    for (var fi = 0; fi < FACES.length; fi++) {
      var face = FACES[fi];
      var verts = [];
      for (var ci = 0; ci < 4; ci++) {
        var c = face.corners[ci];
        var local = [c[0] ? max[0] : min[0], c[1] ? max[1] : min[1],
          c[2] ? max[2] : min[2]];
        verts.push(matTransformPoint(matrix, local));
      }
      var order = [0, 1, 2, 0, 2, 3];
      var faceTex = style.textures ?
        (face.name === 'py' ? style.textures.top :
          face.name === 'ny' ? style.textures.bottom :
          face.name === 'nz' && style.textures.front ? style.textures.front :
          style.textures.side) : style.texture;
      if (faceTex && texArr) {
        var uv = textureUV(faceTex);
        var uvs = [[uv.u0, uv.v1], [uv.u1, uv.v1], [uv.u1, uv.v0], [uv.u0, uv.v0]];
        var tint = style.tint || [1, 1, 1];
        for (var o = 0; o < 6; o++) {
          var idx = order[o], v = verts[idx];
          texArr.push(v[0], v[1], v[2], uvs[idx][0], uvs[idx][1],
            style.light == null ? 1 : style.light, 1, face.shade,
            tint[0], tint[1], tint[2]);
        }
      } else if (colorArr) {
        var col = parseColor(style.color || '#c9c9c9');
        if (style.hurt) col = mixColor(col, [0.9, 0.15, 0.12, 1], 0.55);
        var shade = face.shade * (style.light == null ? 1 : 0.35 + style.light * 0.65);
        for (var o2 = 0; o2 < 6; o2++) {
          var v2 = verts[order[o2]];
          colorArr.push(v2[0], v2[1], v2[2],
            clamp01(col[0] * shade), clamp01(col[1] * shade),
            clamp01(col[2] * shade), col[3] * (style.alpha == null ? 1 : style.alpha));
        }
      }
    }
  }
  function entityWalkPhase(entity, time) {
    if (isNum(entity.walkPhase)) return entity.walkPhase;
    if (isNum(entity.walkCycle)) return entity.walkCycle;
    var speed = Math.sqrt((entity.vx || 0) * (entity.vx || 0) +
      (entity.vz || 0) * (entity.vz || 0));
    if (entity.moving || speed > 0.15) {
      return time * (4 + speed * 2.2) + (entity.id || 0);
    }
    return 0;
  }
  function buildEntityGeometry(entities, time, access) {
    var colorArr = [], texArr = [];
    var nameTags = [];
    entities = entities || [];
    for (var ei = 0; ei < entities.length; ei++) {
      var e = entities[ei];
      if (!e || e.dead && (e.deathTime || 0) > 1) continue;
      var type = String(e.type || e.kind || 'player').toLowerCase();
      var ex = e.x || 0, ey = e.y || 0, ez = e.z || 0;
      var yaw = e.yaw || 0;
      var light = 1;
      if (access) {
        light = combineLight(access.light(Math.floor(ex), Math.floor(ey + 0.5),
          Math.floor(ez)), 1);
        light = Math.max(light, 0.32);
      }
      var hurt = (e.hurtTime || 0) > 0 || e.hurt;
      // Special entity kinds rendered as blocks / items.
      if (type === 'primed_tnt' || type === 'tnt' || e.primedTnt) {
        var fuse = e.fuse == null ? 40 : e.fuse;
        var flash = Math.floor(fuse / 4) % 2 === 0;
        var pulse = 1 + Math.max(0, (12 - fuse)) * 0.012;
        var mTnt = matMultiply(matTranslate(ex, ey, ez),
          matScale(pulse, pulse, pulse));
        emitTransformedBox(colorArr, texArr, mTnt, [0, 0.5, 0], [0.98, 0.98, 0.98],
          { texture: 'tnt_side', light: 1, tint: flash ? [1.7, 1.7, 1.7] : [1, 1, 1] });
        continue;
      }
      if (type === 'falling_block' || e.fallingBlock) {
        var fbDef = normalizeBlock(e.block || e.blockType || 'sand');
        var fbTex = fbDef ? faceTextureName(fbDef, 'side') : 'sand';
        var mFb = matTranslate(ex, ey, ez);
        emitTransformedBox(colorArr, texArr, mFb, [0, 0.5, 0], [0.98, 0.98, 0.98],
          { texture: fbTex, light: light });
        continue;
      }
      var scale = e.scale || (e.baby || e.isBaby ? 0.52 : 1);
      if (isNum(e.size) && e.size > 0 && type === 'slime') scale = e.size;
      var deathTilt = 0;
      if (e.dead || (e.health != null && e.health <= 0)) {
        deathTilt = Math.min(1, e.deathTime || 0.6) * Math.PI / 2;
      }
      var bob = e.flying || /bee|bat|blaze|ghast|dragon|wither/.test(type) ?
        Math.sin(time * 2.6 + (e.id || 0)) * 0.09 : 0;
      var baseMatrix = matMultiply(
        matTranslate(ex, ey + bob, ez),
        matMultiply(matRotateY(yaw),
          matMultiply(matRotateZ(deathTilt), matScale(scale, scale, scale))));
      var model = resolveModel(e);
      var walk = entityWalkPhase(e, time);
      var moving = walk !== 0;
      var headYaw = clamp(e.headYaw != null ? e.headYaw - yaw : (e.lookYaw || 0), -1.1, 1.1);
      var headPitch = clamp(e.headPitch != null ? e.headPitch : (e.pitch || 0), -0.9, 0.9);
      var attackSwing = e.attackSwing || e.swingProgress || 0;
      for (var pi = 0; pi < model.length; pi++) {
        var rawPart = model[pi];
        var p = rawPart._normalized || (rawPart._normalized = normalizePart(rawPart));
        var rot = matIdentity();
        if (p.swing === 'leg' && moving) {
          rot = matRotateX(Math.sin(walk + p.phase) * 0.75);
        } else if (p.swing === 'legDiag' && moving) {
          rot = matRotateY(Math.sin(walk + p.phase) * 0.4);
        } else if (p.swing === 'arm') {
          var armAngle = moving ? Math.sin(walk + p.phase) * 0.65 : 0;
          if (/armR|right/i.test(p.name) && attackSwing > 0) {
            armAngle = -Math.sin(attackSwing * Math.PI) * 1.9;
          }
          if (e.armsRaised) armAngle = -2.6;
          rot = matRotateX(armAngle);
        } else if (p.swing === 'wing') {
          var flap = Math.sin(time * (e.flying ? 16 : 5) + p.phase) *
            (e.flying ? 0.85 : 0.22);
          rot = matRotateZ((p.offset[0] < 0 ? -1 : 1) * flap);
        } else if (p.swing === 'tail') {
          rot = matRotateY(Math.sin(time * 3.2 + p.phase + walk * 0.6) * 0.35);
        } else if (p.swing === 'head') {
          rot = matMultiply(matRotateY(headYaw), matRotateX(-headPitch));
        }
        if (p.rot) {
          rot = matMultiply(rot, matMultiply(matRotateX(p.rot[0] || 0),
            matMultiply(matRotateY(p.rot[1] || 0), matRotateZ(p.rot[2] || 0))));
        }
        // Rotate about the part pivot, in model space.
        var partMatrix = matMultiply(baseMatrix,
          matMultiply(matTranslate(p.pivot[0], p.pivot[1], p.pivot[2]),
            matMultiply(rot,
              matTranslate(-p.pivot[0], -p.pivot[1], -p.pivot[2]))));
        var style = {
          color: p.color || e.color || '#c9c9c9',
          texture: p.texture || e.texture || null,
          light: light, hurt: hurt,
          alpha: e.alpha == null ? 1 : e.alpha
        };
        if (/enderman|dragon/.test(type) && p.swing === 'head') {
          // Eyes are drawn as a separate small glowing box below.
        }
        emitTransformedBox(colorArr, texArr, partMatrix, p.offset, p.size, style);
        if (p.swing === 'head' && /enderman|spider|dragon|warden/.test(type)) {
          var eyeColor = /spider/.test(type) ? '#e83a2a' :
            /warden/.test(type) ? '#2ee8d8' : '#c98ae0';
          [-0.11, 0.11].forEach(function (eyeX) {
            emitTransformedBox(colorArr, null, partMatrix,
              [eyeX, p.offset[1] + 0.03, p.offset[2] - p.size[2] / 2 - 0.012],
              [0.09, 0.05, 0.02], { color: eyeColor, light: 1 });
          });
        }
        if (p.swing === 'head' && /creeper/.test(type)) {
          // Face: two eyes + frown.
          [[-0.13, 0.06], [0.13, 0.06], [0, -0.12]].forEach(function (fp) {
            emitTransformedBox(colorArr, null, partMatrix,
              [fp[0], p.offset[1] + fp[1], p.offset[2] - p.size[2] / 2 - 0.012],
              [0.13, 0.16, 0.02], { color: '#14260f', light: 1 });
          });
        }
      }
      // Held item in the right hand (simple cube/quad at hand height).
      var held = e.heldItem || e.heldBlock || e.held;
      if (held) {
        var heldDef = normalizeBlock(held);
        var handMatrix = matMultiply(baseMatrix,
          matTranslate(0.48, 0.78, -0.18));
        if (heldDef) {
          emitTransformedBox(colorArr, texArr, handMatrix, [0, 0, 0],
            [0.3, 0.3, 0.3],
            { texture: faceTextureName(heldDef, 'side'), light: light });
        }
      }
      var displayName = e.nameTag || e.displayName || e.name;
      if (displayName && e.nameTagVisible !== false && !e.dead) {
        var height = (e.height || 1.9) * scale;
        nameTags.push({
          text: String(displayName), x: ex, y: ey + height + 0.42, z: ez,
          health: e.health, maxHealth: e.maxHealth
        });
      }
    }
    return {
      color: new Float32Array(colorArr),
      textured: new Float32Array(texArr),
      nameTags: nameTags
    };
  }
  function buildDroppedItemGeometry(items, time, access) {
    var colorArr = [], texArr = [];
    (items || []).forEach(function (item, i) {
      if (!item) return;
      var x = item.x || 0, y = item.y || 0, z = item.z || 0;
      var bob = Math.sin(time * 2.4 + (item.id || i) * 1.7) * 0.07;
      var spin = time * 1.6 + (item.id || i);
      var def = normalizeBlock(item.block || item.item || item.type || item.name);
      var matrix = matMultiply(matTranslate(x, y + 0.28 + bob, z),
        matRotateY(spin));
      var light = access ?
        Math.max(0.35, combineLight(access.light(Math.floor(x), Math.floor(y), Math.floor(z)), 1)) : 1;
      if (def && def._renderType === 'cube' || (def && item.isBlock)) {
        emitTransformedBox(colorArr, texArr, matrix, [0, 0, 0], [0.32, 0.32, 0.32],
          { texture: faceTextureName(def, 'side'), light: light });
      } else {
        // Flat item sprite: two crossed quads with the item texture.
        var texName = item.texture || (def ? faceTextureName(def, 'side') : 'stone');
        var uv = textureUV(texName);
        var s = 0.24;
        var quads = [
          [[-s, -s, 0], [s, -s, 0], [s, s, 0], [-s, s, 0]],
          [[0, -s, -s], [0, -s, s], [0, s, s], [0, s, -s]]
        ];
        quads.forEach(function (quad) {
          var uvs = [[uv.u0, uv.v1], [uv.u1, uv.v1], [uv.u1, uv.v0], [uv.u0, uv.v0]];
          var verts = quad.map(function (p, vi) {
            var w = matTransformPoint(matrix, p);
            return [w[0], w[1], w[2], uvs[vi][0], uvs[vi][1], light, 1, 0.95, 1, 1, 1];
          });
          [0, 1, 2, 0, 2, 3, 3, 2, 1, 3, 1, 0].forEach(function (idx) {
            var v = verts[idx];
            for (var j = 0; j < 11; j++) texArr.push(v[j]);
          });
        });
      }
      var count = item.count || item.amount || 1;
      if (count > 1) {
        // Stack hint: a second smaller cube offset behind.
        var m2 = matMultiply(matTranslate(x + 0.12, y + 0.2 + bob, z + 0.08),
          matRotateY(spin + 0.7));
        if (def) {
          emitTransformedBox(colorArr, texArr, m2, [0, 0, 0], [0.24, 0.24, 0.24],
            { texture: faceTextureName(def, 'side'), light: light });
        }
      }
    });
    return { color: new Float32Array(colorArr), textured: new Float32Array(texArr) };
  }
  function buildProjectileGeometry(projectiles, orbs, camera, time) {
    var colorArr = [], texArr = [];
    (projectiles || []).forEach(function (pr) {
      if (!pr) return;
      var x = pr.x || 0, y = pr.y || 0, z = pr.z || 0;
      var vx = pr.vx || 0, vy = pr.vy || 0, vz = pr.vz || 0;
      var type = String(pr.type || pr.kind || 'arrow').toLowerCase();
      if (/fireball|charge|pearl|egg|snowball|potion|trident/.test(type)) {
        var col = /fire/.test(type) ? '#f28c1d' : /pearl/.test(type) ? '#2a7a72' :
          /snow/.test(type) ? '#f2fbfb' : /potion/.test(type) ? '#c93a7a' : '#e8e0d0';
        var s = /fire/.test(type) ? 0.34 + Math.sin(time * 18) * 0.04 : 0.2;
        emitTransformedBox(colorArr, null, matTranslate(x, y, z), [0, 0, 0],
          [s, s, s], { color: col, light: 1 });
        if (/fire/.test(type) && Math.random() < 0.7) {
          spawnParticles('flame', x, y, z, 1, { spread: 0.15 });
        }
        return;
      }
      // Arrow: shaft + head + fletching, oriented along velocity.
      var speed = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
      var yaw = Math.atan2(-vx, -vz);
      var pitch = Math.asin(clamp(vy / speed, -1, 1));
      var m = matMultiply(matTranslate(x, y, z),
        matMultiply(matRotateY(yaw), matRotateX(pitch)));
      emitTransformedBox(colorArr, null, m, [0, 0, 0.12], [0.045, 0.045, 0.62],
        { color: '#a0824f', light: 1 });
      emitTransformedBox(colorArr, null, m, [0, 0, -0.26], [0.09, 0.09, 0.16],
        { color: '#c9c9c9', light: 1 });
      emitTransformedBox(colorArr, null, m, [0, 0, 0.4], [0.16, 0.02, 0.14],
        { color: '#f2f2f2', light: 1 });
      emitTransformedBox(colorArr, null, m, [0, 0, 0.4], [0.02, 0.16, 0.14],
        { color: '#f2f2f2', light: 1 });
      void texArr;
    });
    // XP orbs: pulsing billboards, green-yellow by value.
    var right = cameraRight(camera), up = cameraUp(camera);
    (orbs || []).forEach(function (orb, i) {
      if (!orb) return;
      var value = orb.value || orb.amount || 1;
      var size = 0.09 + Math.min(0.16, value * 0.012) +
        Math.sin(time * 6 + (orb.id || i)) * 0.02;
      var col = value >= 37 ? [0.95, 0.85, 0.3, 0.95] : [0.55, 0.95, 0.35, 0.95];
      var cx = orb.x || 0, cy = (orb.y || 0) + Math.sin(time * 3 + i) * 0.06,
        cz = orb.z || 0;
      var signs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
      var corners = signs.map(function (sg) {
        return [cx + (right[0] * sg[0] + up[0] * sg[1]) * size,
          cy + (right[1] * sg[0] + up[1] * sg[1]) * size,
          cz + (right[2] * sg[0] + up[2] * sg[1]) * size];
      });
      [0, 1, 2, 0, 2, 3].forEach(function (idx) {
        var v = corners[idx];
        colorArr.push(v[0], v[1], v[2], col[0], col[1], col[2], col[3]);
      });
    });
    return { color: new Float32Array(colorArr), textured: new Float32Array(texArr) };
  }
  V.BUILTIN_MODELS = BUILTIN_MODELS;
  V.buildEntityGeometry = buildEntityGeometry;

  // ------------------------------------------------------------ renderer
  function createRenderer(canvas, world, opts) {
    opts = opts || {};
    var stats = { drawCalls: 0, triangles: 0, chunksMeshed: 0,
      chunksDrawn: 0, particles: 0, fps: 0 };
    if (!canvas || typeof canvas.getContext !== 'function') {
      return {
        ok: false, error: '找不到畫布，無法建立渲染器。', stats: stats,
        render: function () { return stats; },
        resize: function () {}, setRenderDistance: function () {},
        invalidateChunk: function () {}, dispose: function () {}
      };
    }
    var gl = null;
    try {
      var glOpts = { antialias: opts.antialias !== false, alpha: false,
        depth: true, stencil: false, powerPreference: 'high-performance',
        preserveDrawingBuffer: !!opts.preserveDrawingBuffer };
      gl = canvas.getContext('webgl', glOpts) ||
        canvas.getContext('experimental-webgl', glOpts);
    } catch (err) { gl = null; }
    if (!gl) {
      // Graceful degradation: same interface, software voxel-space render.
      return {
        ok: false,
        error: '此瀏覽器不支援 WebGL，已改用軟體渲染（畫質較低但仍可遊玩）。',
        stats: stats,
        render: function (camera, dt, env) {
          return renderFallback2D(canvas, world, camera, env);
        },
        resize: function (w, h) { canvas.width = w; canvas.height = h; },
        setRenderDistance: function () {},
        invalidateChunk: function () {},
        spawnParticles: spawnParticles,
        dispose: function () {}
      };
    }

    var state = {
      disposed: false, contextLost: false, time: 0,
      renderDistance: clamp(opts.renderDistance || 4, 1, 16),
      fancyLeaves: opts.fancyLeaves !== false,
      ao: opts.ao !== false,
      meshBudget: opts.meshBudget || 3,
      maxDpr: opts.maxDpr || 2,
      chunkCache: new Map(), dirty: new Set(),
      nameTags: new Map(), frame: 0, lastFpsTime: nowMs(), fpsFrames: 0,
      rainDrops: null, snowFlakes: null, access: null
    };
    var programs = null, atlasTex = null, cloudTex = null;
    var skyBuffer = null, starBuffer = null, dynamicBuffer = null;
    var atlas = null; // built in initGL (picks up sibling TEXTURES)

    function initGL() {
      programs = {
        block: makeProgram(gl, BLOCK_VERT, BLOCK_FRAG,
          ['aPos', 'aUV', 'aData', 'aTint']),
        color: makeProgram(gl, COLOR_VERT, COLOR_FRAG, ['aPos', 'aColor']),
        sky: makeProgram(gl, SKY_VERT, SKY_FRAG, ['aPos'])
      };
      atlas = buildAtlas();
      atlasTex = uploadTexture(gl, atlas.canvas);
      cloudTex = uploadTexture(gl, makeCloudCanvas(), { repeat: true });
      skyBuffer = makeBuffer(gl, makeSkyCube(), false);
      starBuffer = makeBuffer(gl, makeStars(750), false);
      dynamicBuffer = gl.createBuffer();
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
    }
    function makeSkyCube() {
      // Unit cube corners; only direction matters (shader pins depth).
      var verts = [];
      FACES.forEach(function (face) {
        var order = [0, 1, 2, 0, 2, 3];
        order.forEach(function (idx) {
          var c = face.corners[idx];
          verts.push(c[0] * 2 - 1, c[1] * 2 - 1, c[2] * 2 - 1);
        });
      });
      return new Float32Array(verts);
    }
    function makeStars(count) {
      var rng = makeRng(0x57a25);
      var verts = [];
      for (var i = 0; i < count; i++) {
        var theta = rng() * Math.PI * 2;
        var y = rng() * 2 - 0.25; // mostly above horizon
        var r = Math.sqrt(Math.max(0, 1 - Math.min(1, y * y)));
        var bright = 0.45 + rng() * 0.55;
        verts.push(Math.cos(theta) * r, y, Math.sin(theta) * r,
          bright, bright, bright * 1.02, 1);
      }
      return new Float32Array(verts);
    }
    function makeCloudCanvas() {
      if (typeof document === 'undefined') return null;
      var cv = document.createElement('canvas');
      cv.width = 128; cv.height = 128;
      var ctx = cv.getContext('2d');
      if (!ctx) return null;
      var img = ctx.createImageData(128, 128);
      // Tileable value noise: lattice wraps at 8 cells.
      function lattice(x, y) {
        x = ((x % 8) + 8) % 8; y = ((y % 8) + 8) % 8;
        return hash3(x, y, 77, 1234);
      }
      function noise(x, y) {
        var xi = Math.floor(x), yi = Math.floor(y);
        var xf = x - xi, yf = y - yi;
        var sx = xf * xf * (3 - 2 * xf), sy = yf * yf * (3 - 2 * yf);
        return lerp(lerp(lattice(xi, yi), lattice(xi + 1, yi), sx),
          lerp(lattice(xi, yi + 1), lattice(xi + 1, yi + 1), sx), sy);
      }
      for (var py = 0; py < 128; py++) {
        for (var px = 0; px < 128; px++) {
          var n = noise(px / 16, py / 16) * 0.65 + noise(px / 6, py / 6) * 0.35;
          var a = smoothstep(0.52, 0.72, n);
          var idx = (py * 128 + px) * 4;
          img.data[idx] = 255; img.data[idx + 1] = 255; img.data[idx + 2] = 255;
          img.data[idx + 3] = Math.round(a * 235);
        }
      }
      ctx.putImageData(img, 0, 0);
      return cv;
    }
    try {
      initGL();
    } catch (err) {
      return {
        ok: false, error: 'WebGL 初始化失敗：' + err.message, stats: stats,
        render: function (camera, dt, env) {
          return renderFallback2D(canvas, world, camera, env);
        },
        resize: function () {}, setRenderDistance: function () {},
        invalidateChunk: function () {}, spawnParticles: spawnParticles,
        dispose: function () {}
      };
    }
    function onContextLost(ev) {
      ev.preventDefault();
      state.contextLost = true;
    }
    function onContextRestored() {
      state.contextLost = false;
      state.chunkCache.clear();
      state.dirty.clear();
      state.nameTags.clear();
      try { initGL(); } catch (err) { state.contextLost = true; }
    }
    if (canvas.addEventListener) {
      canvas.addEventListener('webglcontextlost', onContextLost);
      canvas.addEventListener('webglcontextrestored', onContextRestored);
    }

    function setAttribs(count) {
      for (var i = 0; i < 4; i++) {
        if (i < count) gl.enableVertexAttribArray(i);
        else gl.disableVertexAttribArray(i);
      }
    }
    function bindBlockAttribs() {
      setAttribs(4);
      var stride = V.VERTEX_STRIDE * 4;
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 12);
      gl.vertexAttribPointer(2, 3, gl.FLOAT, false, stride, 20);
      gl.vertexAttribPointer(3, 3, gl.FLOAT, false, stride, 32);
    }
    function bindColorAttribs() {
      setAttribs(2);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    }
    function setBlockUniforms(mvp, camPos, fog, alphaTest, alpha, brightness) {
      var u = programs.block.uniforms;
      gl.uniformMatrix4fv(u.uMVP, false, mvp);
      gl.uniform3f(u.uCamPos, camPos[0], camPos[1], camPos[2]);
      gl.uniform3f(u.uFogColor, fog.color[0], fog.color[1], fog.color[2]);
      gl.uniform1f(u.uFogNear, fog.near);
      gl.uniform1f(u.uFogFar, fog.far);
      gl.uniform1f(u.uAlphaTest, alphaTest);
      gl.uniform1f(u.uAlpha, alpha == null ? 1 : alpha);
      gl.uniform1f(u.uBrightness, brightness == null ? 1 : brightness);
      gl.uniform1i(u.uTex, 0);
    }
    function setColorUniforms(mvp, camPos, fog, pointSize, alpha) {
      var u = programs.color.uniforms;
      gl.uniformMatrix4fv(u.uMVP, false, mvp);
      gl.uniform3f(u.uCamPos, camPos[0], camPos[1], camPos[2]);
      gl.uniform3f(u.uFogColor, fog.color[0], fog.color[1], fog.color[2]);
      gl.uniform1f(u.uFogNear, fog.near);
      gl.uniform1f(u.uFogFar, fog.far);
      gl.uniform1f(u.uPointSize, pointSize || 1);
      if (u.uAlpha) gl.uniform1f(u.uAlpha, alpha == null ? 1 : alpha);
    }
    function drawBlockData(data, mode) {
      if (!data || !data.length) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, dynamicBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      bindBlockAttribs();
      gl.drawArrays(mode || gl.TRIANGLES, 0, data.length / V.VERTEX_STRIDE);
      stats.drawCalls++;
      stats.triangles += data.length / V.VERTEX_STRIDE / 3;
    }
    function drawColorData(data, mode) {
      if (!data || !data.length) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, dynamicBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      bindColorAttribs();
      gl.drawArrays(mode || gl.TRIANGLES, 0, data.length / 7);
      stats.drawCalls++;
      if (!mode || mode === gl.TRIANGLES) stats.triangles += data.length / 21;
    }
    function uploadChunkMesh(mesh) {
      var layers = {};
      ['opaque', 'cutout', 'transparent', 'water'].forEach(function (name) {
        var data = mesh[name];
        if (data && data.length) {
          layers[name] = makeBuffer(gl, data, false);
          layers[name].verts = data.length / V.VERTEX_STRIDE;
        } else {
          layers[name] = null;
        }
      });
      return layers;
    }
    function disposeChunk(entry) {
      if (!entry || !entry.layers) return;
      for (var k in entry.layers) {
        if (entry.layers[k]) gl.deleteBuffer(entry.layers[k].buf);
      }
      entry.layers = null;
    }
    function worldHasChunk(cx, cz) {
      if (!world || !world.chunks) return true;
      var chunk = world.chunks.get ? world.chunks.get(chunkKey(cx, cz))
        : world.chunks[chunkKey(cx, cz)];
      return !!chunk;
    }
    function updateChunks(camera, env) {
      var ccx = Math.floor(camera.x / V.CHUNK);
      var ccz = Math.floor(camera.z / V.CHUNK);
      var rd = state.renderDistance;
      var needed = [];
      for (var dx = -rd; dx <= rd; dx++) {
        for (var dz = -rd; dz <= rd; dz++) {
          if (dx * dx + dz * dz > (rd + 0.5) * (rd + 0.5)) continue;
          var cx = ccx + dx, cz = ccz + dz;
          if (!worldHasChunk(cx, cz)) continue;
          var key = chunkKey(cx, cz);
          var entry = state.chunkCache.get(key);
          var chunkObj = null;
          if (world && world.chunks) {
            chunkObj = world.chunks.get ? world.chunks.get(key) : world.chunks[key];
          }
          var dirty = !entry || state.dirty.has(key) ||
            (chunkObj && chunkObj.meshDirty);
          if (dirty) {
            needed.push({ cx: cx, cz: cz, key: key,
              dist: dx * dx + dz * dz, chunkObj: chunkObj });
          }
        }
      }
      needed.sort(function (a, b) { return a.dist - b.dist; });
      var budget = state.frame < 4 ? Math.max(state.meshBudget, 8) : state.meshBudget;
      var access = makeWorldAccess(world);
      state.access = access;
      for (var i = 0; i < Math.min(budget, needed.length); i++) {
        var job = needed[i];
        var mesh = meshChunk(world, job.cx, job.cz, {
          ao: state.ao, fancyLeaves: state.fancyLeaves,
          skyBrightness: 1, access: access
        });
        var old = state.chunkCache.get(job.key);
        if (old) disposeChunk(old);
        state.chunkCache.set(job.key, {
          cx: job.cx, cz: job.cz, layers: uploadChunkMesh(mesh),
          triangles: mesh.triangleCount, lastSeen: state.frame
        });
        state.dirty.delete(job.key);
        if (job.chunkObj) job.chunkObj.meshDirty = false;
        stats.chunksMeshed++;
      }
      // Evict far chunks to bound GPU memory.
      state.chunkCache.forEach(function (entry, key) {
        var ddx = entry.cx - ccx, ddz = entry.cz - ccz;
        if (ddx * ddx + ddz * ddz > (rd + 2) * (rd + 2)) {
          disposeChunk(entry);
          state.chunkCache.delete(key);
        }
      });
      return { ccx: ccx, ccz: ccz };
    }
    function drawSky(camera, proj, view, env, fog) {
      if (env.underwater || env.inLava) return;
      var rotView = view.slice();
      rotView[12] = 0; rotView[13] = 0; rotView[14] = 0;
      var mvp = matMultiply(proj, rotView);
      gl.useProgram(programs.sky.program);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      var u = programs.sky.uniforms;
      gl.uniformMatrix4fv(u.uMVP, false, mvp);
      gl.uniform3f(u.uZenith, env.zenith[0], env.zenith[1], env.zenith[2]);
      gl.uniform3f(u.uHorizon, env.horizon[0], env.horizon[1], env.horizon[2]);
      gl.uniform3f(u.uGround, env.ground[0], env.ground[1], env.ground[2]);
      gl.uniform3f(u.uSunDir, env.sunDir[0], env.sunDir[1], env.sunDir[2]);
      gl.uniform3f(u.uSunGlow, env.sunGlow[0], env.sunGlow[1], env.sunGlow[2]);
      gl.bindBuffer(gl.ARRAY_BUFFER, skyBuffer.buf);
      setAttribs(1);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 36);
      stats.drawCalls++;
      // Stars.
      if (env.starAlpha > 0.02) {
        gl.useProgram(programs.color.program);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        setColorUniforms(mvp, [0, 0, 0],
          { color: [0, 0, 0], near: 1e7, far: 1e8 },
          Math.max(1.5, (canvas.height / 540) * 1.8), env.starAlpha);
        gl.bindBuffer(gl.ARRAY_BUFFER, starBuffer.buf);
        bindColorAttribs();
        gl.drawArrays(gl.POINTS, 0, starBuffer.count / 7);
        stats.drawCalls++;
        gl.disable(gl.BLEND);
      }
      // Sun (square, as tradition demands) and moon.
      var right = cameraRight(camera), up = cameraUp(camera);
      function celestial(dir, size, color, alpha) {
        if (dir[1] < -0.28 || alpha <= 0.02) return;
        var cx = camera.x + dir[0] * 380;
        var cy = camera.y + dir[1] * 380;
        var cz = camera.z + dir[2] * 380;
        var corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(function (sg) {
          return [cx + (right[0] * sg[0] + up[0] * sg[1]) * size,
            cy + (right[1] * sg[0] + up[1] * sg[1]) * size,
            cz + (right[2] * sg[0] + up[2] * sg[1]) * size];
        });
        var arr = [];
        [0, 1, 2, 0, 2, 3].forEach(function (idx) {
          var v = corners[idx];
          arr.push(v[0], v[1], v[2], color[0], color[1], color[2], alpha);
        });
        gl.useProgram(programs.color.program);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        var mvpWorld = matMultiply(proj, view);
        setColorUniforms(mvpWorld, [camera.x, camera.y, camera.z],
          { color: fog.color, near: 1e7, far: 1e8 }, 1, 1);
        drawColorData(new Float32Array(arr));
        gl.disable(gl.BLEND);
      }
      var sunAlpha = clamp01(smoothstep(-0.22, -0.02, env.sunDir[1]));
      celestial(env.sunDir, 26, [1, 0.92, 0.62], sunAlpha);
      celestial(env.sunDir, 34, [1, 0.75, 0.4], sunAlpha * 0.22); // halo
      var moonAlpha = clamp01(smoothstep(-0.18, 0.02, env.moonDir[1]));
      celestial(env.moonDir, 17, [0.9, 0.93, 0.98], moonAlpha);
      gl.enable(gl.CULL_FACE);
      gl.depthMask(true);
    }
    function cloudDensity(wx, wz) {
      function lattice(x, z) { return hash3(x, z, 991, 4242); }
      function noise(x, z) {
        var xi = Math.floor(x), zi = Math.floor(z);
        var xf = x - xi, zf = z - zi;
        var sx = xf * xf * (3 - 2 * xf), sz = zf * zf * (3 - 2 * zf);
        return lerp(lerp(lattice(xi, zi), lattice(xi + 1, zi), sx),
          lerp(lattice(xi, zi + 1), lattice(xi + 1, zi + 1), sx), sz);
      }
      return noise(wx / 55, wz / 55) * 0.68 + noise(wx / 19, wz / 19) * 0.32;
    }
    function drawClouds(camera, mvp, env, fog, brightness) {
      if (!env.showClouds || env.underwater || env.inLava) return;
      var cell = 12, grid = 42;
      var drift = state.time * 1.35;
      var originX = Math.floor((camera.x - drift) / cell) * cell - grid / 2 * cell;
      var originZ = Math.floor(camera.z / cell) * cell - grid / 2 * cell;
      var mask = new Array(grid * grid);
      var threshold = 1.02 - env.cloudCover * 0.62;
      for (var gz = 0; gz < grid; gz++) {
        for (var gx = 0; gx < grid; gx++) {
          var wx = originX + gx * cell + drift;
          var wz = originZ + gz * cell;
          mask[gz * grid + gx] = cloudDensity(wx, wz) > threshold ? 1 : 0;
        }
      }
      var rects = greedyRectangles(mask, grid, grid);
      if (!rects.length) return;
      var cloudY = V.WORLD_H + 14;
      var verts = [];
      rects.forEach(function (r) {
        var x0 = originX + r.x * cell + drift, x1 = x0 + r.w * cell;
        var z0 = originZ + r.y * cell, z1 = z0 + r.h * cell;
        var u0 = x0 / 96, u1 = x1 / 96, v0 = z0 / 96, v1 = z1 / 96;
        var quad = [
          [x0, cloudY, z1, u0, v1], [x1, cloudY, z1, u1, v1],
          [x1, cloudY, z0, u1, v0], [x0, cloudY, z0, u0, v0]
        ];
        [0, 1, 2, 0, 2, 3, 3, 2, 1, 3, 1, 0].forEach(function (idx) {
          var q = quad[idx];
          verts.push(q[0], q[1], q[2], q[3], q[4], 1, 1, 1, 1, 1, 1);
        });
      });
      gl.useProgram(programs.block.program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, cloudTex);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      setBlockUniforms(mvp, [camera.x, camera.y, camera.z], fog, 0.02,
        0.62, brightness);
      drawBlockData(new Float32Array(verts));
      gl.enable(gl.CULL_FACE);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.bindTexture(gl.TEXTURE_2D, atlasTex);
    }
    function initWeather() {
      var rng = makeRng(0x9a17);
      state.rainDrops = [];
      state.snowFlakes = [];
      for (var i = 0; i < 520; i++) {
        state.rainDrops.push({ x: (rng() - 0.5) * 38, y: rng() * 28,
          z: (rng() - 0.5) * 38, speed: 19 + rng() * 8 });
        state.snowFlakes.push({ x: (rng() - 0.5) * 38, y: rng() * 28,
          z: (rng() - 0.5) * 38, speed: 1.8 + rng() * 1.6, phase: rng() * 9 });
      }
    }
    function drawWeather(camera, mvp, env, fog, dt) {
      if (env.weather !== 'rain' && env.weather !== 'thunder' &&
          env.weather !== 'snow') return;
      if (env.underwater || env.inLava) return;
      if (!state.rainDrops) initWeather();
      var access = state.access || makeWorldAccess(world);
      gl.useProgram(programs.color.program);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      setColorUniforms(mvp, [camera.x, camera.y, camera.z], fog,
        Math.max(2, canvas.height / 320), 1);
      if (env.weather === 'snow') {
        var pts = [];
        state.snowFlakes.forEach(function (f) {
          f.y -= f.speed * dt;
          f.x += Math.sin(state.time * 1.4 + f.phase) * dt * 0.7;
          if (f.y < -4) { f.y = 26; f.x = (Math.random() - 0.5) * 38; f.z = (Math.random() - 0.5) * 38; }
          pts.push(camera.x + f.x, camera.y + f.y - 6, camera.z + f.z,
            0.96, 0.98, 1, 0.9);
        });
        drawColorData(new Float32Array(pts), gl.POINTS);
      } else {
        var lines = [];
        var wind = env.weather === 'thunder' ? 3.2 : 1.4;
        state.rainDrops.forEach(function (d) {
          d.y -= d.speed * dt;
          d.x += wind * dt;
          if (d.y < -6) {
            d.y = 24; d.x = (Math.random() - 0.5) * 38;
            d.z = (Math.random() - 0.5) * 38;
          }
          if (d.x > 20) d.x -= 40;
          var wx = camera.x + d.x, wy = camera.y + d.y - 4, wz = camera.z + d.z;
          lines.push(wx, wy, wz, 0.62, 0.72, 0.92, 0.42);
          lines.push(wx - wind * 0.035, wy + 0.75, wz, 0.62, 0.72, 0.92, 0.12);
        });
        drawColorData(new Float32Array(lines), gl.LINES);
        // Ground splashes near the camera.
        if (Math.random() < 0.85) {
          var sx = camera.x + (Math.random() - 0.5) * 22;
          var sz = camera.z + (Math.random() - 0.5) * 22;
          var top = access.columnTop(Math.floor(sx), Math.floor(sz));
          if (top >= 0 && top < camera.y + 4) {
            spawnParticles('rain_splash', sx, top + 1.05, sz, 2, { spread: 0.2 });
          }
        }
        if (env.weather === 'thunder' && Math.random() < dt * 0.14) {
          env._lightning = 1; // UI/audio may react to the strike
          spawnParticles('crit', camera.x + (Math.random() - 0.5) * 30,
            camera.y + 14, camera.z + (Math.random() - 0.5) * 30, 6,
            { spread: 1.5 });
        }
      }
      gl.enable(gl.CULL_FACE);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
    function boxEdgeLines(x, y, z, expand, color) {
      var x0 = x - expand, y0 = y - expand, z0 = z - expand;
      var x1 = x + 1 + expand, y1 = y + 1 + expand, z1 = z + 1 + expand;
      var corners = [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1],
        [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]];
      var edges = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7],
        [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
      var arr = [];
      edges.forEach(function (e) {
        [corners[e[0]], corners[e[1]]].forEach(function (p) {
          arr.push(p[0], p[1], p[2], color[0], color[1], color[2], color[3]);
        });
      });
      return new Float32Array(arr);
    }
    function drawHighlightAndCracks(camera, mvp, env, fog) {
      var target = env.highlight;
      var breaking = env.breaking;
      if (!target && !breaking) return;
      gl.useProgram(programs.color.program);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      setColorUniforms(mvp, [camera.x, camera.y, camera.z],
        { color: fog.color, near: 1e7, far: 1e8 }, 1, 1);
      function posOf(t) {
        if (Array.isArray(t)) return t;
        return [t.x, t.y, t.z];
      }
      if (target) {
        var p = posOf(target);
        drawColorData(boxEdgeLines(Math.floor(p[0]), Math.floor(p[1]),
          Math.floor(p[2]), 0.003, [0.05, 0.05, 0.05, 0.75]), gl.LINES);
      }
      if (breaking) {
        var bp = posOf(breaking);
        var bx = Math.floor(bp[0]), by = Math.floor(bp[1]), bz = Math.floor(bp[2]);
        var stage = breaking.stage != null ? clamp(breaking.stage, 0, 9) :
          clamp(Math.floor((breaking.progress || 0) * 10), 0, 9);
        if (stage > 0) {
          var rng = makeRng(hashString('crack:' + bx + ',' + by + ',' + bz));
          var lines = [];
          var walks = 2 + stage * 2;
          for (var w = 0; w < walks; w++) {
            var face = FACES[Math.floor(rng() * 6) % 6];
            var u = 0.2 + rng() * 0.6, v = 0.2 + rng() * 0.6;
            var steps = 3 + Math.floor(rng() * (2 + stage));
            var prev = crackPoint(bx, by, bz, face, u, v);
            for (var s = 0; s < steps; s++) {
              u = clamp(u + (rng() - 0.5) * 0.34, 0.03, 0.97);
              v = clamp(v + (rng() - 0.5) * 0.34, 0.03, 0.97);
              var next = crackPoint(bx, by, bz, face, u, v);
              lines.push(prev[0], prev[1], prev[2], 0.08, 0.06, 0.05, 0.85);
              lines.push(next[0], next[1], next[2], 0.08, 0.06, 0.05, 0.85);
              prev = next;
            }
          }
          drawColorData(new Float32Array(lines), gl.LINES);
        }
        drawColorData(boxEdgeLines(bx, by, bz, 0.004,
          [0.1, 0.08, 0.06, 0.5]), gl.LINES);
      }
      gl.enable(gl.CULL_FACE);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
    function crackPoint(bx, by, bz, face, u, v) {
      var e = 0.004;
      switch (face.name) {
        case 'px': return [bx + 1 + e, by + v, bz + u];
        case 'nx': return [bx - e, by + v, bz + u];
        case 'py': return [bx + u, by + 1 + e, bz + v];
        case 'ny': return [bx + u, by - e, bz + v];
        case 'pz': return [bx + u, by + v, bz + 1 + e];
        default: return [bx + u, by + v, bz - e];
      }
    }
    function nameTagTexture(tag) {
      var key = tag.text + '|' + (tag.health == null ? '' :
        Math.round(tag.health) + '/' + Math.round(tag.maxHealth || 20));
      var cached = state.nameTags.get(key);
      if (cached) return cached;
      if (typeof document === 'undefined') return null;
      var cv = document.createElement('canvas');
      var ctx = cv.getContext('2d');
      if (!ctx) return null;
      ctx.font = '600 30px sans-serif';
      var textW = Math.ceil(ctx.measureText(tag.text).width);
      cv.width = Math.max(48, textW + 24);
      cv.height = tag.health != null && tag.maxHealth ? 58 : 44;
      ctx = cv.getContext('2d');
      ctx.fillStyle = 'rgba(8,10,14,0.55)';
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.font = '600 30px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = 'rgba(0,0,0,0.8)';
      ctx.shadowOffsetY = 2;
      ctx.fillText(tag.text, cv.width / 2, 22);
      if (tag.health != null && tag.maxHealth) {
        var frac = clamp01(tag.health / tag.maxHealth);
        ctx.shadowOffsetY = 0;
        ctx.fillStyle = 'rgba(0,0,0,0.7)';
        ctx.fillRect(6, 44, cv.width - 12, 8);
        ctx.fillStyle = frac > 0.5 ? '#5ec95e' : (frac > 0.25 ? '#e8c93b' : '#d94a3a');
        ctx.fillRect(7, 45, (cv.width - 14) * frac, 6);
      }
      var tex = uploadTexture(gl, cv);
      var entry = { tex: tex, aspect: cv.width / cv.height };
      if (state.nameTags.size > 72) {
        var firstKey = state.nameTags.keys().next().value;
        var old = state.nameTags.get(firstKey);
        if (old) gl.deleteTexture(old.tex);
        state.nameTags.delete(firstKey);
      }
      state.nameTags.set(key, entry);
      return entry;
    }
    function drawNameTags(camera, mvp, tags, fog) {
      if (!tags || !tags.length) return;
      var right = cameraRight(camera);
      gl.useProgram(programs.block.program);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      tags.forEach(function (tag) {
        var dx = tag.x - camera.x, dy = tag.y - camera.y, dz = tag.z - camera.z;
        var dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist > 42 || dist < 0.5) return;
        var entry = nameTagTexture(tag);
        if (!entry) return;
        var h = 0.36, w = Math.min(2.4, h * entry.aspect);
        var corners = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
        var uvs = [[0, 1], [1, 1], [1, 0], [0, 0]];
        var verts = [];
        [0, 1, 2, 0, 2, 3].forEach(function (idx) {
          var c = corners[idx];
          verts.push(
            tag.x + right[0] * c[0], tag.y + c[1], tag.z + right[2] * c[0],
            uvs[idx][0], uvs[idx][1], 1, 1, 1, 1, 1, 1);
        });
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, entry.tex);
        setBlockUniforms(mvp, [camera.x, camera.y, camera.z],
          { color: fog.color, near: 1e7, far: 1e8 }, 0.02, 1, 1);
        drawBlockData(new Float32Array(verts));
      });
      gl.enable(gl.CULL_FACE);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.bindTexture(gl.TEXTURE_2D, atlasTex);
    }
    function drawViewmodel(camera, proj, env, brightness) {
      if (!env.showHand) return;
      var swing = clamp01(env.swing || 0);
      var swingArc = Math.sin(swing * Math.PI);
      var bobX = Math.sin(env.bobPhase || 0) * (env.bobAmount || 0) * 0.05;
      var bobY = -Math.abs(Math.cos(env.bobPhase || 0)) * (env.bobAmount || 0) * 0.045;
      var held = env.heldBlock;
      var texArr = [], colorArr = [];
      var baseX = 0.54 + bobX - swingArc * 0.22;
      var baseY = -0.56 + bobY + swingArc * 0.14;
      var baseZ = -0.95 + swingArc * 0.12;
      // Arm.
      var armMatrix = matMultiply(
        matTranslate(baseX + 0.1, baseY - 0.24, baseZ + 0.16),
        matMultiply(matRotateX(-0.55 - swingArc * 0.7), matRotateZ(0.24)));
      emitTransformedBox(colorArr, null, armMatrix, [0, 0, 0], [0.2, 0.58, 0.2],
        { color: '#c89878', light: 1 });
      emitTransformedBox(colorArr, null,
        matMultiply(armMatrix, matTranslate(0, -0.2, 0)), [0, 0, 0],
        [0.23, 0.24, 0.23], { color: '#2a9a9a', light: 1 });
      if (held) {
        var heldName = typeof held === 'string' ? held :
          (held.name || held.type || held.id);
        var isItem = held && typeof held === 'object' && (held.isItem || held.item) ||
          (typeof heldName === 'string' &&
            /sword|pickaxe|_axe|shovel|hoe|bow|arrow|apple|bread|ingot|stick|bucket|potion|book|compass|clock|fishing|shears|flint|bone|egg|seed|beef|pork|chicken|mutton|rabbit|fish|milk|diamond|emerald|pearl|rod|torch|sign|door|bed|boat|minecart|rail|ladder|flower|sapling/.test(heldName));
        var matrix = matMultiply(matTranslate(baseX, baseY, baseZ),
          matMultiply(matRotateY(-0.55 - swingArc * 0.5),
            matMultiply(matRotateX(0.16 - swingArc * 0.9),
              matScale(0.36, 0.36, 0.36))));
        if (isItem) {
          var uv = textureUV(String(heldName));
          var s = 0.62;
          var quad = [[-s, -s, 0], [s, -s, 0], [s, s, 0], [-s, s, 0]];
          var uvs = [[uv.u0, uv.v1], [uv.u1, uv.v1], [uv.u1, uv.v0], [uv.u0, uv.v0]];
          var verts = quad.map(function (p, i) {
            var w = matTransformPoint(matrix, p);
            return [w[0], w[1], w[2], uvs[i][0], uvs[i][1], 1, 1, 0.96, 1, 1, 1];
          });
          [0, 1, 2, 0, 2, 3, 3, 2, 1, 3, 1, 0].forEach(function (idx) {
            var v = verts[idx];
            for (var j = 0; j < 11; j++) texArr.push(v[j]);
          });
        } else {
          var def = normalizeBlock(held);
          emitTransformedBox(colorArr, texArr, matrix, [0, 0, 0], [1, 1, 1], {
            texture: def ? faceTextureName(def, 'side') : 'stone',
            textures: def ? defTextures(def) : null, light: 1
          });
        }
      }
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.disable(gl.CULL_FACE);
      var fogOff = { color: [0, 0, 0], near: 1e7, far: 1e8 };
      if (colorArr.length) {
        gl.useProgram(programs.color.program);
        setColorUniforms(proj, [0, 0, 0], fogOff, 1, 1);
        drawColorData(new Float32Array(colorArr));
      }
      if (texArr.length) {
        gl.useProgram(programs.block.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, atlasTex);
        setBlockUniforms(proj, [0, 0, 0], fogOff, 0.35, 1, brightness);
        drawBlockData(new Float32Array(texArr));
      }
      gl.enable(gl.CULL_FACE);
    }
    function resize(w, h) {
      var dpr = Math.min(state.maxDpr,
        (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
      var cw = w || canvas.clientWidth || canvas.width || 800;
      var ch = h || canvas.clientHeight || canvas.height || 600;
      var pw = Math.max(1, Math.round(cw * dpr));
      var ph = Math.max(1, Math.round(ch * dpr));
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
      return { width: canvas.width, height: canvas.height, dpr: dpr };
    }
    function render(camera, dt, envRaw) {
      if (state.disposed) return stats;
      if (state.contextLost) return stats;
      camera = camera || { x: 0, y: 40, z: 0, yaw: 0, pitch: 0 };
      dt = clamp(dt == null ? 0.016 : dt, 0, 0.1);
      state.time += dt;
      state.frame++;
      stats.drawCalls = 0;
      stats.triangles = 0;
      stats.chunksDrawn = 0;
      // FPS estimate over a rolling half-second window.
      state.fpsFrames++;
      var tNow = nowMs();
      if (tNow - state.lastFpsTime >= 500) {
        stats.fps = Math.round(state.fpsFrames * 1000 / (tNow - state.lastFpsTime));
        state.fpsFrames = 0;
        state.lastFpsTime = tNow;
      }
      if (canvas.clientWidth && canvas.clientHeight) resize();
      else gl.viewport(0, 0, canvas.width, canvas.height);
      var env = resolveEnv(envRaw, world);
      var access = makeWorldAccess(world);
      state.access = access;
      // Camera-in-liquid detection when the caller did not say.
      if (!env.underwater && !env.inLava) {
        var eyeBlock = access.get(Math.floor(camera.x), Math.floor(camera.y),
          Math.floor(camera.z));
        if (eyeBlock && eyeBlock._renderType === 'liquid') {
          if (/lava/.test(blockName(eyeBlock))) env.inLava = true;
          else env.underwater = true;
        }
      }
      var aspect = canvas.width / Math.max(1, canvas.height);
      var fov = camera.fov == null ? deg2rad(75) :
        (camera.fov > 3 ? deg2rad(camera.fov) : camera.fov);
      var far = Math.max(220, state.renderDistance * V.CHUNK * 1.9);
      var proj = matPerspective(fov, aspect, 0.08, far);
      var view = matViewFromCamera(camera);
      var mvp = matMultiply(proj, view);
      var camPos = [camera.x, camera.y, camera.z];
      // Fog: distance-based normally, dense and coloured in liquid.
      var fog;
      if (env.inLava) {
        fog = { color: parseColor('#c93d08'), near: 0.1, far: 3.2 };
      } else if (env.underwater) {
        fog = { color: parseColor('#1d4e9e'), near: 2, far: 26 };
      } else {
        var fogFar = state.renderDistance * V.CHUNK * 0.98;
        var weatherScale = env.weather === 'rain' || env.weather === 'thunder' ? 0.62 :
          (env.weather === 'snow' ? 0.72 : 1);
        fog = { color: env.fogColor, near: fogFar * 0.5 * weatherScale,
          far: fogFar * weatherScale };
      }
      var brightness = 0.34 + 0.66 * env.skyBrightness;
      if (env.weather === 'rain' || env.weather === 'thunder') brightness *= 0.82;
      if (env.underwater) brightness *= 0.85;
      gl.clearColor(fog.color[0], fog.color[1], fog.color[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      drawSky(camera, proj, view, env, fog);
      updateChunks(camera, env);
      var planes = frustumFromMatrix(mvp);
      var visible = [];
      state.chunkCache.forEach(function (entry) {
        var minX = entry.cx * V.CHUNK, minZ = entry.cz * V.CHUNK;
        if (!frustumContainsBox(planes, minX, 0, minZ,
            minX + V.CHUNK, V.WORLD_H, minZ + V.CHUNK)) return;
        var dx = minX + 8 - camera.x, dz = minZ + 8 - camera.z;
        visible.push({ entry: entry, dist: dx * dx + dz * dz });
      });
      visible.sort(function (a, b) { return a.dist - b.dist; });
      stats.chunksDrawn = visible.length;
      gl.useProgram(programs.block.program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, atlasTex);
      function drawChunkLayer(layerName, alphaTest, blend, depthWrite, alpha) {
        if (blend) {
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        } else gl.disable(gl.BLEND);
        gl.depthMask(depthWrite);
        setBlockUniforms(mvp, camPos, fog, alphaTest, alpha, brightness);
        // Transparent layers draw back-to-front.
        var list = blend ? visible.slice().reverse() : visible;
        for (var i = 0; i < list.length; i++) {
          var layer = list[i].entry.layers && list[i].entry.layers[layerName];
          if (!layer) continue;
          gl.bindBuffer(gl.ARRAY_BUFFER, layer.buf);
          bindBlockAttribs();
          gl.drawArrays(gl.TRIANGLES, 0, layer.verts);
          stats.drawCalls++;
          stats.triangles += layer.verts / 3;
        }
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }
      drawChunkLayer('opaque', 0.0, false, true, 1);
      drawChunkLayer('cutout', 0.45, false, true, 1);
      // Entities, dropped items, projectiles, orbs.
      var entityGeo = buildEntityGeometry(env.entities, state.time, access);
      var itemGeo = buildDroppedItemGeometry(env.droppedItems, state.time, access);
      var projGeo = buildProjectileGeometry(env.projectiles, env.xpOrbs,
        camera, state.time);
      gl.useProgram(programs.block.program);
      gl.bindTexture(gl.TEXTURE_2D, atlasTex);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      setBlockUniforms(mvp, camPos, fog, 0.35, 1, brightness);
      drawBlockData(entityGeo.textured);
      drawBlockData(itemGeo.textured);
      gl.useProgram(programs.color.program);
      gl.disable(gl.CULL_FACE);
      setColorUniforms(mvp, camPos, fog, 1, 1);
      drawColorData(entityGeo.color);
      drawColorData(itemGeo.color);
      // Orbs/projectiles glow: additive pass.
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.depthMask(false);
      drawColorData(projGeo.color);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.enable(gl.CULL_FACE);
      drawClouds(camera, mvp, env, fog, brightness);
      // Particles (normal, then additive after transparent layers).
      updateParticles(dt);
      stats.particles = particlePool.length;
      var particleGeo = particleGeometry(camera);
      gl.useProgram(programs.color.program);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      setColorUniforms(mvp, camPos, fog, 1, 1);
      drawColorData(particleGeo.normal);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      gl.enable(gl.CULL_FACE);
      drawWeather(camera, mvp, env, fog, dt);
      // Water then other transparent blocks, back-to-front.
      gl.useProgram(programs.block.program);
      gl.bindTexture(gl.TEXTURE_2D, atlasTex);
      drawChunkLayer('water', 0.0, true, false, env.underwater ? 0.55 : 0.82);
      drawChunkLayer('transparent', 0.02, true, false, 1);
      // Additive particles on top.
      if (particleGeo.additive.length) {
        gl.useProgram(programs.color.program);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        gl.depthMask(false);
        gl.disable(gl.CULL_FACE);
        setColorUniforms(mvp, camPos, fog, 1, 1);
        drawColorData(particleGeo.additive);
        gl.enable(gl.CULL_FACE);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }
      drawHighlightAndCracks(camera, mvp, env, fog);
      drawNameTags(camera, mvp, entityGeo.nameTags, fog);
      drawViewmodel(camera, proj, env, brightness);
      return stats;
    }
    function invalidateChunk(cx, cz) {
      state.dirty.add(chunkKey(cx, cz));
    }
    function invalidateBlock(x, y, z) {
      var cx = Math.floor(x / V.CHUNK), cz = Math.floor(z / V.CHUNK);
      invalidateChunk(cx, cz);
      var lx = x - cx * V.CHUNK, lz = z - cz * V.CHUNK;
      if (lx === 0) invalidateChunk(cx - 1, cz);
      if (lx === V.CHUNK - 1) invalidateChunk(cx + 1, cz);
      if (lz === 0) invalidateChunk(cx, cz - 1);
      if (lz === V.CHUNK - 1) invalidateChunk(cx, cz + 1);
      void y;
    }
    function dispose() {
      if (state.disposed) return;
      state.disposed = true;
      state.chunkCache.forEach(function (entry) { disposeChunk(entry); });
      state.chunkCache.clear();
      state.nameTags.forEach(function (entry) { gl.deleteTexture(entry.tex); });
      state.nameTags.clear();
      if (atlasTex) gl.deleteTexture(atlasTex);
      if (cloudTex) gl.deleteTexture(cloudTex);
      if (skyBuffer) gl.deleteBuffer(skyBuffer.buf);
      if (starBuffer) gl.deleteBuffer(starBuffer.buf);
      if (dynamicBuffer) gl.deleteBuffer(dynamicBuffer);
      if (programs) {
        for (var k in programs) gl.deleteProgram(programs[k].program);
      }
      if (canvas.removeEventListener) {
        canvas.removeEventListener('webglcontextlost', onContextLost);
        canvas.removeEventListener('webglcontextrestored', onContextRestored);
      }
    }
    resize(opts.width, opts.height);
    return {
      ok: true, error: null, stats: stats, gl: gl, canvas: canvas,
      render: render, resize: resize,
      setRenderDistance: function (n) {
        state.renderDistance = clamp(Math.round(n) || 4, 1, 16);
        return state.renderDistance;
      },
      getRenderDistance: function () { return state.renderDistance; },
      setFancyLeaves: function (on) {
        state.fancyLeaves = !!on;
        state.chunkCache.forEach(function (entry, key) { state.dirty.add(key); });
      },
      setAO: function (on) {
        state.ao = !!on;
        state.chunkCache.forEach(function (entry, key) { state.dirty.add(key); });
      },
      invalidateChunk: invalidateChunk,
      invalidateBlock: invalidateBlock,
      invalidateAll: function () {
        state.chunkCache.forEach(function (entry, key) { state.dirty.add(key); });
      },
      spawnParticles: spawnParticles,
      dispose: dispose
    };
  }
  V.createRenderer = createRenderer;

  // ------------------------------------------------------------- minimap
  function surfaceInfo(access, x, z) {
    var top = access.columnTop(x, z);
    var startY = Math.min(V.WORLD_H - 1, Math.max(top + 8, top));
    var waterY = -1, waterDef = null;
    for (var y = startY; y >= 0; y--) {
      var def = access.get(x, y, z);
      if (!def) continue;
      var rt = def._renderType;
      if (rt === 'liquid') {
        if (waterY < 0) { waterY = y; waterDef = def; }
        continue;
      }
      if (rt === 'cross' || rt === 'torch' || rt === 'wire' ||
          rt === 'rail' || rt === 'ladder' || rt === 'crop' ||
          rt === 'plate' || rt === 'lever' || rt === 'button') continue;
      var color = textureAverage(faceTextureName(def, 'top'));
      if (color[3] < 0.25) color = def._color;
      if (waterY >= 0) {
        var depth = waterY - y;
        var waterColor = /lava/.test(blockName(waterDef)) ?
          parseColor('#e25822') : parseColor('#2e5ec9');
        var blendAmt = clamp01(0.45 + depth * 0.13);
        color = mixColor(color, waterColor, blendAmt);
        return { y: waterY, groundY: y, def: waterDef, color: color,
          water: true, depth: depth };
      }
      return { y: y, groundY: y, def: def, color: color, water: false, depth: 0 };
    }
    if (waterY >= 0) {
      return { y: waterY, groundY: waterY, def: waterDef,
        color: parseColor('#2e5ec9'), water: true, depth: 4 };
    }
    return { y: -1, groundY: -1, def: null, color: [0.05, 0.05, 0.08, 1],
      water: false, depth: 0 };
  }
  // renderMinimap(canvasOrCtx, world, player, opts{radius, rotate, entities,
  // markers, showCoords}) — top-down surface colours, height shading,
  // player arrow, mob dots, optional waypoints.
  function renderMinimap(canvasOrCtx, world, player, opts) {
    opts = opts || {};
    var ctx = null, canvas = null;
    if (canvasOrCtx && typeof canvasOrCtx.getContext === 'function') {
      canvas = canvasOrCtx;
      ctx = canvas.getContext('2d');
    } else if (canvasOrCtx && typeof canvasOrCtx.fillRect === 'function') {
      ctx = canvasOrCtx;
      canvas = ctx.canvas;
    }
    if (!ctx || !canvas) return false;
    var w = canvas.width || 160, h = canvas.height || 160;
    var radius = opts.radius || 48;
    var access = makeWorldAccess(world);
    var px = player ? (player.x || 0) : 0;
    var pz = player ? (player.z || 0) : 0;
    var yaw = player ? (player.yaw || 0) : 0;
    var rotate = !!opts.rotate;
    var scale = Math.min(w, h) / (radius * 2);
    // Sample the surface into an ImageData buffer for speed.
    var img = null;
    try { img = ctx.createImageData(w, h); } catch (err) { img = null; }
    var cosY = Math.cos(yaw), sinY = Math.sin(yaw);
    function worldAt(sx, sy) {
      var ox = (sx - w / 2) / scale;
      var oz = (sy - h / 2) / scale;
      if (rotate) {
        // Forward (-sin yaw, -cos yaw) points up on the map.
        var rx = ox * cosY - oz * sinY;
        var rz = -ox * sinY - oz * cosY;
        return [px + rx, pz + rz];
      }
      return [px + ox, pz + oz];
    }
    var heightCache = new Map();
    function infoAt(wx, wz) {
      var key = wx + ',' + wz;
      var cached = heightCache.get(key);
      if (!cached) {
        cached = surfaceInfo(access, wx, wz);
        heightCache.set(key, cached);
      }
      return cached;
    }
    for (var sy = 0; sy < h; sy++) {
      for (var sx = 0; sx < w; sx++) {
        var wp = worldAt(sx, sy);
        var wx = Math.floor(wp[0]), wz = Math.floor(wp[1]);
        var info = infoAt(wx, wz);
        var col = info.color;
        // Hill shading from the north-west neighbour height difference.
        var north = infoAt(wx, wz - 1);
        var west = infoAt(wx - 1, wz);
        var shade = 1 + clamp((info.y - north.y) * 0.09 +
          (info.y - west.y) * 0.05, -0.38, 0.38);
        if (info.water) shade = 1 - clamp(info.depth * 0.03, 0, 0.25);
        var r = clamp01(col[0] * shade), g = clamp01(col[1] * shade),
          b = clamp01(col[2] * shade);
        // Distance vignette toward the map edge.
        var ddx = (sx - w / 2) / (w / 2), ddy = (sy - h / 2) / (h / 2);
        var vig = 1 - clamp01((ddx * ddx + ddy * ddy - 0.55)) * 0.35;
        if (img) {
          var idx = (sy * w + sx) * 4;
          img.data[idx] = Math.round(r * vig * 255);
          img.data[idx + 1] = Math.round(g * vig * 255);
          img.data[idx + 2] = Math.round(b * vig * 255);
          img.data[idx + 3] = 255;
        } else {
          ctx.fillStyle = colorToCss([r * vig, g * vig, b * vig, 1]);
          ctx.fillRect(sx, sy, 1, 1);
        }
      }
    }
    if (img) ctx.putImageData(img, 0, 0);
    function toMap(wx, wz) {
      var ox = wx - px, oz = wz - pz;
      if (rotate) {
        var mx = ox * cosY - oz * sinY;
        var mz = -ox * sinY - oz * cosY;
        return [w / 2 + mx * scale, h / 2 - mz * scale];
      }
      return [w / 2 + ox * scale, h / 2 + oz * scale];
    }
    // Mob / entity dots.
    var entities = opts.entities || (world && (world.entities || world.mobs)) || [];
    entities.forEach(function (e) {
      if (!e || e === player) return;
      var mp = toMap(e.x || 0, e.z || 0);
      if (mp[0] < 2 || mp[1] < 2 || mp[0] > w - 2 || mp[1] > h - 2) return;
      var hostile = /zombie|skeleton|creeper|spider|enderman|witch|pillager|warden|blaze|ghast|slime|magma|drowned|husk|stray/.test(
        String(e.type || e.kind || '').toLowerCase());
      ctx.fillStyle = hostile ? '#e83a2a' : '#7ee87e';
      ctx.strokeStyle = 'rgba(0,0,0,0.65)';
      ctx.beginPath();
      ctx.arc(mp[0], mp[1], 2.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    });
    // Waypoint markers.
    (opts.markers || []).forEach(function (marker) {
      var mp = toMap(marker.x || 0, marker.z || 0);
      var clampedX = clamp(mp[0], 7, w - 7), clampedY = clamp(mp[1], 7, h - 7);
      ctx.fillStyle = marker.color || '#f6c93b';
      ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      ctx.beginPath();
      ctx.moveTo(clampedX, clampedY - 6);
      ctx.lineTo(clampedX + 4.5, clampedY + 4);
      ctx.lineTo(clampedX - 4.5, clampedY + 4);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      if (marker.label) {
        ctx.font = '10px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(String(marker.label), clampedX, clampedY + 15);
      }
    });
    // Player arrow (points along facing; up when map rotates with player).
    var arrowAngle = rotate ? -Math.PI / 2 :
      Math.atan2(-Math.cos(yaw), -Math.sin(yaw));
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(arrowAngle);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = 'rgba(0,0,0,0.8)';
    ctx.beginPath();
    ctx.moveTo(8, 0);
    ctx.lineTo(-5.5, -5);
    ctx.lineTo(-3, 0);
    ctx.lineTo(-5.5, 5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    // North indicator + frame + coordinates.
    ctx.fillStyle = 'rgba(8,10,14,0.55)';
    ctx.beginPath();
    ctx.arc(w - 14, 14, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', w - 14, 14);
    if (rotate) {
      ctx.strokeStyle = '#e83a2a';
      ctx.beginPath();
      ctx.moveTo(w - 14, 14);
      ctx.lineTo(w - 14 + Math.sin(yaw) * 8, 14 - Math.cos(yaw) * 8);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
    if (opts.showCoords && player) {
      ctx.font = '11px monospace';
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(8,10,14,0.55)';
      var label = Math.floor(px) + ', ' + Math.floor(player.y || 0) + ', ' +
        Math.floor(pz);
      ctx.fillRect(4, h - 18, ctx.measureText(label).width + 10, 14);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(label, 9, h - 10);
    }
    return { scale: scale, radius: radius, width: w, height: h };
  }
  V.renderMinimap = renderMinimap;
  V.surfaceInfo = function (world, x, z) {
    return surfaceInfo(makeWorldAccess(world), Math.floor(x), Math.floor(z));
  };

  // ------------------------------------------- software fallback renderer
  // Voxel-space (Comanche-style) column raymarch: for each screen column,
  // march along the ray and project the terrain surface height. Gives a
  // recognisable 3D view with nothing but Canvas2D.
  function renderFallback2D(canvas, world, camera, envRaw) {
    if (!canvas || typeof canvas.getContext !== 'function') return false;
    var ctx = null;
    try { ctx = canvas.getContext('2d'); } catch (err) { ctx = null; }
    if (!ctx) return false;
    camera = camera || { x: 0, y: 40, z: 0, yaw: 0, pitch: 0 };
    var env = resolveEnv(envRaw, world);
    var w = canvas.width || 800, h = canvas.height || 600;
    var access = makeWorldAccess(world);
    // Sky gradient.
    var grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, colorToCss(env.zenith));
    grad.addColorStop(0.55, colorToCss(env.horizon));
    grad.addColorStop(1, colorToCss(env.ground));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    var fov = camera.fov == null ? deg2rad(75) :
      (camera.fov > 3 ? deg2rad(camera.fov) : camera.fov);
    var focal = (h / 2) / Math.tan(fov / 2);
    var horizon = h / 2 + Math.tan(clamp(camera.pitch || 0, -1.2, 1.2)) * focal;
    // Sun disc.
    var fwd = cameraForward(camera);
    var sunDot = vecDot(fwd, env.sunDir);
    if (sunDot > 0.55 && !env.underwater) {
      var right = cameraRight(camera), up = cameraUp(camera);
      var sx = w / 2 + vecDot(right, env.sunDir) / sunDot * focal;
      var sy = h / 2 - vecDot(up, env.sunDir) / sunDot * focal;
      ctx.fillStyle = 'rgba(255,240,190,0.95)';
      ctx.fillRect(sx - 16, sy - 16, 32, 32);
    }
    var eyeY = camera.y;
    var maxDist = 84;
    var colStep = w > 900 ? 3 : 2;
    var surfaceCache = new Map();
    function surfaceAt(wx, wz) {
      var key = wx + ',' + wz;
      var cached = surfaceCache.get(key);
      if (!cached) {
        cached = surfaceInfo(access, wx, wz);
        surfaceCache.set(key, cached);
      }
      return cached;
    }
    var fogColor = env.underwater ? parseColor('#1d4e9e') : env.horizon;
    var brightness = 0.4 + 0.6 * env.skyBrightness;
    for (var sx2 = 0; sx2 < w; sx2 += colStep) {
      var ndc = (sx2 / w) * 2 - 1;
      var angle = Math.atan(ndc * Math.tan(fov / 2) * (w / h));
      var rayYaw = (camera.yaw || 0) + angle;
      var dirX = -Math.sin(rayYaw), dirZ = -Math.cos(rayYaw);
      var cosA = Math.cos(angle);
      var bottom = h;
      var prevHeight = null;
      var t = 0.4;
      while (t < maxDist && bottom > 0) {
        var wx = Math.floor(camera.x + dirX * t);
        var wz = Math.floor(camera.z + dirZ * t);
        var info = surfaceAt(wx, wz);
        var surfY = info.y + 1;
        var perp = Math.max(0.2, t * cosA);
        var screenY = horizon - (surfY - eyeY) * focal / perp;
        if (screenY < bottom) {
          var col = info.color;
          // Slope shading: rising ground faces the camera brighter.
          var slope = prevHeight == null ? 0 : clamp(info.y - prevHeight, -3, 3);
          var shade = brightness * (0.82 + slope * 0.07);
          var fogAmt = smoothstep(maxDist * 0.45, maxDist, t);
          if (env.underwater) fogAmt = smoothstep(2, 24, t);
          var mixed = mixColor(shadeColor(col, shade), fogColor, fogAmt);
          ctx.fillStyle = colorToCss(mixed);
          var drawY = Math.max(0, Math.floor(screenY));
          ctx.fillRect(sx2, drawY, colStep, Math.ceil(bottom - drawY));
          bottom = screenY;
        }
        prevHeight = info.y;
        t += 0.22 + t * 0.014;
      }
    }
    // Entity markers as simple billboards (software mode keeps it honest:
    // labelled dots, not fake 3D models).
    var entities = env.entities || [];
    entities.forEach(function (e) {
      if (!e) return;
      var dx = (e.x || 0) - camera.x, dy = (e.y || 0) + 1 - eyeY,
        dz = (e.z || 0) - camera.z;
      var dist = Math.sqrt(dx * dx + dz * dz);
      if (dist < 1 || dist > maxDist) return;
      var toEnt = Math.atan2(-dx, -dz);
      var rel = toEnt - (camera.yaw || 0);
      while (rel > Math.PI) rel -= Math.PI * 2;
      while (rel < -Math.PI) rel += Math.PI * 2;
      if (Math.abs(rel) > fov) return;
      var ex = w / 2 + Math.tan(rel) * focal * (w / h) / (w / h);
      var ey = horizon - dy * focal / dist;
      var size = clamp(focal * 1.8 / dist, 3, 90);
      var hostile = /zombie|skeleton|creeper|spider|enderman/.test(
        String(e.type || '').toLowerCase());
      ctx.fillStyle = hostile ? 'rgba(200,50,40,0.9)' : 'rgba(90,180,90,0.9)';
      ctx.fillRect(ex - size / 4, ey - size / 2, size / 2, size);
      if (e.name || e.nameTag) {
        ctx.font = '11px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(String(e.nameTag || e.name), ex, ey - size / 2 - 4);
      }
    });
    // Crosshair + mode label.
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(w / 2 - 9, h / 2); ctx.lineTo(w / 2 + 9, h / 2);
    ctx.moveTo(w / 2, h / 2 - 9); ctx.lineTo(w / 2, h / 2 + 9);
    ctx.stroke();
    ctx.font = '12px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(8,10,14,0.55)';
    var label = '軟體渲染模式（WebGL 不可用）';
    ctx.fillRect(8, 8, ctx.measureText(label).width + 14, 20);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, 15, 22);
    if (env.underwater || env.inLava) {
      ctx.fillStyle = env.inLava ? 'rgba(220,80,20,0.45)' : 'rgba(30,80,180,0.4)';
      ctx.fillRect(0, 0, w, h);
    }
    return true;
  }
  V.renderFallback2D = renderFallback2D;
  V.chunkKey = chunkKey;

  // ---------------------------------------------------------- raycasting
  // Voxel DDA (Amanatides & Woo). Returns the first solid block hit:
  // {x,y,z,face:[nx,ny,nz],distance,def,point:[x,y,z]} or null. The UI
  // uses this for block highlight / breaking; the fallback renderer and
  // minimap share the same world-access rules.
  function raycastBlock(world, origin, dir, maxDist) {
    var access = makeWorldAccess(world);
    var d = vecNormalize(dir);
    var x = Math.floor(origin[0]), y = Math.floor(origin[1]),
      z = Math.floor(origin[2]);
    var stepX = d[0] > 0 ? 1 : -1, stepY = d[1] > 0 ? 1 : -1,
      stepZ = d[2] > 0 ? 1 : -1;
    function boundaryDist(pos, cell, step, component) {
      if (component === 0) return Infinity;
      var boundary = step > 0 ? cell + 1 - pos : pos - cell;
      return Math.abs(boundary / component);
    }
    var tMaxX = boundaryDist(origin[0], x, stepX, d[0]);
    var tMaxY = boundaryDist(origin[1], y, stepY, d[1]);
    var tMaxZ = boundaryDist(origin[2], z, stepZ, d[2]);
    var tDeltaX = d[0] === 0 ? Infinity : Math.abs(1 / d[0]);
    var tDeltaY = d[1] === 0 ? Infinity : Math.abs(1 / d[1]);
    var tDeltaZ = d[2] === 0 ? Infinity : Math.abs(1 / d[2]);
    var face = [0, 0, 0];
    var t = 0;
    var limit = maxDist == null ? 8 : maxDist;
    // Check the starting cell first (camera inside a block edge case).
    var startDef = access.get(x, y, z);
    if (startDef && startDef._opaque) {
      return { x: x, y: y, z: z, face: [0, 1, 0], distance: 0,
        def: startDef, point: origin.slice() };
    }
    while (t <= limit) {
      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        x += stepX; t = tMaxX; tMaxX += tDeltaX;
        face = [-stepX, 0, 0];
      } else if (tMaxY < tMaxZ) {
        y += stepY; t = tMaxY; tMaxY += tDeltaY;
        face = [0, -stepY, 0];
      } else {
        z += stepZ; t = tMaxZ; tMaxZ += tDeltaZ;
        face = [0, 0, -stepZ];
      }
      if (t > limit) break;
      if (y < 0 || y >= V.WORLD_H) {
        if (y < 0 && d[1] < 0) break;
        continue;
      }
      var def = access.get(x, y, z);
      if (!def) continue;
      var rt = def._renderType;
      // Non-targetable shapes: liquids and wire never block the ray.
      if (rt === 'liquid' || rt === 'wire' || rt === 'rail') continue;
      return {
        x: x, y: y, z: z, face: face, distance: t, def: def,
        point: [origin[0] + d[0] * t, origin[1] + d[1] * t,
          origin[2] + d[2] * t],
        placeX: x + face[0], placeY: y + face[1], placeZ: z + face[2]
      };
    }
    return null;
  }
  V.raycastBlock = raycastBlock;
})();
