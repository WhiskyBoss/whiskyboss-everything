/* WhiskyBoss Everything — pro-video.js
 * 專業影片剪輯核心邏輯（無 UI）：時間軸模型、關鍵影格、轉場、濾鏡、
 * 程序化影像來源、音訊合成、序列化、WebM 匯出。
 * 純邏輯，可在 Node vm（僅 {console}）載入；DOM 僅在匯出時以 guard 存取。
 *
 * 重疊政策（overlap policy）：REJECT。
 *   addClip / moveClip 若會與同軌道既有片段重疊（或軌道已鎖定），
 *   直接拒絕並回傳 null，原專案不做任何更動。trimClip 則夾限（clamp）
 *   在鄰近片段邊界之前，不會產生重疊。需要推擠行為時請用
 *   insertClipRipple / rippleDelete 明確操作。
 *
 * 軌道順序：project.tracks[0] 為最底層，索引越大越上層。
 * 關鍵影格時間 t 為「相對片段起點」的秒數。
 * transform.rotation 單位為度（degrees），x/y 為畫面比例偏移（0.5 = 半寬）。
 */
(function () {
  'use strict';
  var KOS = globalThis.KOS || (globalThis.KOS = {});
  KOS.pro = KOS.pro || {};

  /* ================================================================
   * 0. 共用工具（優先用 KOS.pro.shared，缺席時用本地 fallback）
   * ================================================================ */
  var shared = (KOS.pro && KOS.pro.shared) || null;

  function localClamp(v, lo, hi) {
    v = Number(v);
    if (!isFinite(v)) return lo;
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }
  function localLerp(a, b, t) { return a + (b - a) * t; }
  var clamp = (shared && typeof shared.clamp === 'function') ? shared.clamp : localClamp;
  var lerp = (shared && typeof shared.lerp === 'function') ? shared.lerp : localLerp;

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, fallback) { return isNum(v) ? v : fallback; }
  function str(v, fallback) { return (typeof v === 'string' && v.length) ? v : fallback; }
  function bool(v, fallback) { return (typeof v === 'boolean') ? v : fallback; }
  function round(v, places) {
    var m = Math.pow(10, places == null ? 3 : places);
    return Math.round(v * m) / m;
  }
  function mod(n, m) { return ((n % m) + m) % m; }
  function fract(v) { return v - Math.floor(v); }
  function smoothstep(a, b, x) {
    var t = clamp((x - a) / (b - a || 1e-9), 0, 1);
    return t * t * (3 - 2 * t);
  }
  function sign(v) { return v < 0 ? -1 : (v > 0 ? 1 : 0); }

  var uidCounter = 0;
  function uid(prefix) {
    uidCounter += 1;
    if (shared && typeof shared.uid === 'function') {
      try {
        /* 附上本地計數，保證即使 shared.uid 重複也不撞 id */
        return String(shared.uid(prefix || 'id')) + '-' + uidCounter.toString(36);
      } catch (e) { /* fall through */ }
    }
    var rand = Math.floor(Math.random() * 0xffffff).toString(36);
    return (prefix || 'id') + '-' + uidCounter.toString(36) + '-' + rand;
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

  /* 確定性偽隨機（種子化），程序化來源與測試共用，避免 Math.random 抖動 */
  function hashSeed(seed) {
    var h = 2166136261 >>> 0;
    var s = String(seed == null ? 'kavalan' : seed);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function makeRng(seed) {
    var state = hashSeed(seed) || 1;
    return function rng() {
      state ^= state << 13; state >>>= 0;
      state ^= state >> 17;
      state ^= state << 5; state >>>= 0;
      return state / 4294967296;
    };
  }
  function hash2(x, y, seed) {
    var h = hashSeed(seed == null ? 0 : seed);
    h = Math.imul(h ^ Math.imul(x | 0, 374761393), 668265263);
    h = Math.imul(h ^ Math.imul(y | 0, 2246822519), 3266489917);
    h ^= h >> 13;
    return (h >>> 0) / 4294967296;
  }
  /* 值噪聲（value noise）+ fbm，供 plasma / 雲霧類來源使用 */
  function valueNoise(x, y, seed) {
    var xi = Math.floor(x), yi = Math.floor(y);
    var xf = x - xi, yf = y - yi;
    var u = xf * xf * (3 - 2 * xf);
    var v = yf * yf * (3 - 2 * yf);
    var a = hash2(xi, yi, seed);
    var b = hash2(xi + 1, yi, seed);
    var c = hash2(xi, yi + 1, seed);
    var d = hash2(xi + 1, yi + 1, seed);
    return lerp(lerp(a, b, u), lerp(c, d, u), v);
  }
  function fbm(x, y, seed, octaves) {
    var sum = 0, amp = 0.5, freq = 1, norm = 0;
    var n = octaves == null ? 4 : octaves;
    for (var i = 0; i < n; i++) {
      sum += amp * valueNoise(x * freq, y * freq, (seed || 0) + i * 101);
      norm += amp;
      amp *= 0.5;
      freq *= 2.03;
    }
    return norm ? sum / norm : 0;
  }

  /* ---------------- 顏色工具 ---------------- */
  function clamp255(v) { return Math.round(clamp(v, 0, 255)); }
  function rgbString(r, g, b, a) {
    if (a == null || a >= 1) return 'rgb(' + clamp255(r) + ',' + clamp255(g) + ',' + clamp255(b) + ')';
    return 'rgba(' + clamp255(r) + ',' + clamp255(g) + ',' + clamp255(b) + ',' + clamp(a, 0, 1) + ')';
  }
  function hslToRgb(h, s, l) {
    h = mod(h, 360) / 360;
    s = clamp(s, 0, 1); l = clamp(l, 0, 1);
    if (s === 0) { var g0 = clamp255(l * 255); return [g0, g0, g0]; }
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    var p = 2 * l - q;
    function hue2rgb(t) {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    }
    return [
      clamp255(hue2rgb(h + 1 / 3) * 255),
      clamp255(hue2rgb(h) * 255),
      clamp255(hue2rgb(h - 1 / 3) * 255)
    ];
  }
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    var d = max - min;
    var s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    var h;
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
    return [h, s, l];
  }
  function hexToRgb(hex) {
    if (typeof hex !== 'string') return [0, 0, 0];
    var m = hex.replace(/^#/, '');
    if (m.length === 3) m = m[0] + m[0] + m[1] + m[1] + m[2] + m[2];
    if (!/^[0-9a-fA-F]{6}$/.test(m)) return [0, 0, 0];
    return [parseInt(m.slice(0, 2), 16), parseInt(m.slice(2, 4), 16), parseInt(m.slice(4, 6), 16)];
  }
  function rgbToHex(r, g, b) {
    function part(v) {
      var s = clamp255(v).toString(16);
      return s.length < 2 ? '0' + s : s;
    }
    return '#' + part(r) + part(g) + part(b);
  }
  function mixColor(c1, c2, t) {
    return [
      lerp(c1[0], c2[0], t),
      lerp(c1[1], c2[1], t),
      lerp(c1[2], c2[2], t)
    ];
  }
  function gradientColor(stops, t) {
    /* stops: [[pos, [r,g,b]], ...] 已排序 */
    if (!stops || !stops.length) return [0, 0, 0];
    t = clamp(t, 0, 1);
    if (t <= stops[0][0]) return stops[0][1].slice();
    for (var i = 1; i < stops.length; i++) {
      if (t <= stops[i][0]) {
        var span = stops[i][0] - stops[i - 1][0] || 1e-9;
        return mixColor(stops[i - 1][1], stops[i][1], (t - stops[i - 1][0]) / span);
      }
    }
    return stops[stops.length - 1][1].slice();
  }
  function luminance(r, g, b) { return 0.2126 * r + 0.7152 * g + 0.0722 * b; }

  /* ================================================================
   * 1. 緩動函數（easing）— 關鍵影格與轉場共用
   * ================================================================ */
  var EASINGS = {
    'linear': { id: 'linear', name: '線性', fn: function (t) { return t; } },
    'ease-in': { id: 'ease-in', name: '緩入', fn: function (t) { return t * t; } },
    'ease-out': { id: 'ease-out', name: '緩出', fn: function (t) { return 1 - (1 - t) * (1 - t); } },
    'ease-in-out': {
      id: 'ease-in-out', name: '緩入緩出',
      fn: function (t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }
    },
    'ease-in-cubic': { id: 'ease-in-cubic', name: '三次緩入', fn: function (t) { return t * t * t; } },
    'ease-out-cubic': {
      id: 'ease-out-cubic', name: '三次緩出',
      fn: function (t) { return 1 - Math.pow(1 - t, 3); }
    },
    'ease-in-out-cubic': {
      id: 'ease-in-out-cubic', name: '三次緩入緩出',
      fn: function (t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
    },
    'sine-in': {
      id: 'sine-in', name: '正弦緩入',
      fn: function (t) { return 1 - Math.cos(t * Math.PI / 2); }
    },
    'sine-out': {
      id: 'sine-out', name: '正弦緩出',
      fn: function (t) { return Math.sin(t * Math.PI / 2); }
    },
    'sine-in-out': {
      id: 'sine-in-out', name: '正弦緩入緩出',
      fn: function (t) { return -(Math.cos(Math.PI * t) - 1) / 2; }
    },
    'back-out': {
      id: 'back-out', name: '回彈緩出',
      fn: function (t) {
        var c1 = 1.70158, c3 = c1 + 1;
        return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
      }
    },
    'back-in': {
      id: 'back-in', name: '回彈緩入',
      fn: function (t) {
        var c1 = 1.70158, c3 = c1 + 1;
        return c3 * t * t * t - c1 * t * t;
      }
    },
    'elastic-out': {
      id: 'elastic-out', name: '彈性緩出',
      fn: function (t) {
        if (t === 0 || t === 1) return t;
        var c4 = (2 * Math.PI) / 3;
        return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * c4) + 1;
      }
    },
    'bounce-out': {
      id: 'bounce-out', name: '彈跳緩出',
      fn: function (t) {
        var n1 = 7.5625, d1 = 2.75;
        if (t < 1 / d1) return n1 * t * t;
        if (t < 2 / d1) { t -= 1.5 / d1; return n1 * t * t + 0.75; }
        if (t < 2.5 / d1) { t -= 2.25 / d1; return n1 * t * t + 0.9375; }
        t -= 2.625 / d1;
        return n1 * t * t + 0.984375;
      }
    },
    'step': { id: 'step', name: '階梯（保持）', fn: function (t) { return t >= 1 ? 1 : 0; } },
    'smooth': {
      id: 'smooth', name: '平滑步進',
      fn: function (t) { return t * t * (3 - 2 * t); }
    }
  };
  function applyEasing(name, t) {
    var e = EASINGS[name] || EASINGS['ease-in-out'];
    return e.fn(clamp(t, 0, 1));
  }
  function listEasings() {
    return Object.keys(EASINGS).map(function (k) {
      return { id: EASINGS[k].id, name: EASINGS[k].name };
    });
  }

  /* ================================================================
   * 2. 專案 / 軌道 / 片段模型
   * ================================================================ */
  var PROJECT_VERSION = 1;
  var MIN_CLIP_DURATION = 0.1;
  var EPS = 1e-6;
  var TRACK_TYPES = ['video', 'text', 'audio'];
  var TRACK_TYPE_NAMES = { video: '影片軌', text: '文字軌', audio: '音訊軌' };
  var KEYFRAME_PROPS = ['opacity', 'x', 'y', 'scale', 'rotation'];

  var RESOLUTION_PRESETS = [
    { id: '720p', name: 'HD 720p（1280×720）', width: 1280, height: 720 },
    { id: '1080p', name: 'Full HD 1080p（1920×1080）', width: 1920, height: 1080 },
    { id: '4k', name: '4K UHD（3840×2160）', width: 3840, height: 2160 },
    { id: 'vertical', name: '直式 9:16（1080×1920）', width: 1080, height: 1920 },
    { id: 'square', name: '方形 1:1（1080×1080）', width: 1080, height: 1080 },
    { id: 'cinema', name: '電影寬銀幕（2560×1080）', width: 2560, height: 1080 },
    { id: '480p', name: 'SD 480p（854×480）', width: 854, height: 480 }
  ];
  var FPS_PRESETS = [12, 15, 24, 25, 30, 48, 50, 60];

  function defaultTransform() { return { x: 0, y: 0, scale: 1, rotation: 0 }; }
  function normalizeTransform(tr) {
    tr = tr || {};
    return {
      x: num(tr.x, 0),
      y: num(tr.y, 0),
      scale: clamp(num(tr.scale, 1), 0.01, 20),
      rotation: num(tr.rotation, 0)
    };
  }
  function emptyKeyframes() {
    return { opacity: [], x: [], y: [], scale: [], rotation: [] };
  }
  function normalizeKeyframes(kf) {
    var out = emptyKeyframes();
    if (!kf || typeof kf !== 'object') return out;
    KEYFRAME_PROPS.forEach(function (prop) {
      var list = Array.isArray(kf[prop]) ? kf[prop] : [];
      out[prop] = list.filter(function (f) {
        return f && isNum(f.t) && isNum(f.value);
      }).map(function (f) {
        return {
          t: Math.max(0, f.t),
          value: f.value,
          easing: EASINGS[f.easing] ? f.easing : 'ease-in-out'
        };
      }).sort(function (a, b) { return a.t - b.t; });
    });
    return out;
  }
  function normalizeTransition(tr) {
    if (!tr || typeof tr !== 'object') return null;
    var type = TRANSITIONS[tr.type] ? tr.type : null;
    if (!type) return null;
    return { type: type, duration: clamp(num(tr.duration, 0.5), 0, 30) };
  }

  function createProject(opts) {
    opts = opts || {};
    var preset = null;
    if (opts.resolution) {
      for (var i = 0; i < RESOLUTION_PRESETS.length; i++) {
        if (RESOLUTION_PRESETS[i].id === opts.resolution) preset = RESOLUTION_PRESETS[i];
      }
    }
    var project = {
      version: PROJECT_VERSION,
      id: str(opts.id, uid('project')),
      name: str(opts.name, '未命名專案'),
      width: Math.round(clamp(num(opts.width, preset ? preset.width : 1920), 16, 7680)),
      height: Math.round(clamp(num(opts.height, preset ? preset.height : 1080), 16, 4320)),
      fps: clamp(num(opts.fps, 30), 1, 240),
      background: str(opts.background, '#000000'),
      tracks: [],
      markers: [],
      duration: 0,          /* 快取，由 refreshDuration 維護 */
      createdAt: num(opts.createdAt, 0),
      modifiedAt: num(opts.modifiedAt, 0)
    };
    if (opts.withDefaultTracks !== false && !opts.tracks) {
      addTrack(project, 'video', '影片 1');
      addTrack(project, 'text', '文字 1');
      addTrack(project, 'audio', '音訊 1');
    }
    if (Array.isArray(opts.tracks)) {
      opts.tracks.forEach(function (t) {
        var track = addTrack(project, t.type, t.name);
        if (track && Array.isArray(t.clips)) {
          t.clips.forEach(function (c) { addClip(project, track.id, c); });
        }
      });
    }
    refreshDuration(project);
    return project;
  }

  function addTrack(project, type, name) {
    if (!project || !Array.isArray(project.tracks)) return null;
    type = TRACK_TYPES.indexOf(type) >= 0 ? type : 'video';
    var count = project.tracks.filter(function (t) { return t.type === type; }).length;
    var track = {
      id: uid('track'),
      name: str(name, TRACK_TYPE_NAMES[type] + ' ' + (count + 1)),
      type: type,
      clips: [],
      muted: false,
      locked: false,
      visible: true,
      volume: 1,
      height: 56
    };
    project.tracks.push(track);
    return track;
  }

  function getTrack(project, trackId) {
    if (!project || !Array.isArray(project.tracks)) return null;
    for (var i = 0; i < project.tracks.length; i++) {
      if (project.tracks[i].id === trackId) return project.tracks[i];
    }
    return null;
  }
  function trackIndex(project, trackId) {
    if (!project) return -1;
    for (var i = 0; i < project.tracks.length; i++) {
      if (project.tracks[i].id === trackId) return i;
    }
    return -1;
  }
  function removeTrack(project, trackId) {
    var idx = trackIndex(project, trackId);
    if (idx < 0) return false;
    project.tracks.splice(idx, 1);
    refreshDuration(project);
    return true;
  }
  function moveTrack(project, trackId, delta) {
    /* delta +1 往上層移（索引變大），-1 往下層 */
    var idx = trackIndex(project, trackId);
    if (idx < 0) return false;
    var target = clamp(idx + (delta > 0 ? 1 : -1), 0, project.tracks.length - 1);
    if (target === idx) return false;
    var track = project.tracks.splice(idx, 1)[0];
    project.tracks.splice(target, 0, track);
    return true;
  }
  function setTrackFlags(project, trackId, flags) {
    var track = getTrack(project, trackId);
    if (!track || !flags) return null;
    if (typeof flags.muted === 'boolean') track.muted = flags.muted;
    if (typeof flags.locked === 'boolean') track.locked = flags.locked;
    if (typeof flags.visible === 'boolean') track.visible = flags.visible;
    if (isNum(flags.volume)) track.volume = clamp(flags.volume, 0, 2);
    if (typeof flags.name === 'string' && flags.name) track.name = flags.name;
    return track;
  }

  /* ---------------- 片段基本量測 ---------------- */
  function clipDuration(clip) {
    if (!clip) return 0;
    var speed = clamp(num(clip.speed, 1), 0.05, 16);
    return Math.max(0, (num(clip.out, 0) - num(clip.in, 0)) / speed);
  }
  function clipEnd(clip) { return num(clip && clip.start, 0) + clipDuration(clip); }
  function clipSourceTime(clip, timelineT) {
    return num(clip.in, 0) + (timelineT - num(clip.start, 0)) * clamp(num(clip.speed, 1), 0.05, 16);
  }
  function refreshDuration(project) {
    if (!project) return 0;
    var max = 0;
    project.tracks.forEach(function (track) {
      track.clips.forEach(function (clip) {
        var end = clipEnd(clip);
        if (end > max) max = end;
      });
    });
    project.duration = round(max, 6);
    return project.duration;
  }
  function projectDuration(project) {
    if (!project) return 0;
    return refreshDuration(project);
  }
  function sortTrackClips(track) {
    track.clips.sort(function (a, b) { return a.start - b.start; });
    return track.clips;
  }
  function findClip(project, clipId) {
    if (!project) return null;
    for (var i = 0; i < project.tracks.length; i++) {
      var track = project.tracks[i];
      for (var j = 0; j < track.clips.length; j++) {
        if (track.clips[j].id === clipId) {
          return { clip: track.clips[j], track: track, trackIndex: i, clipIndex: j };
        }
      }
    }
    return null;
  }
  function allClips(project) {
    var out = [];
    if (!project) return out;
    project.tracks.forEach(function (track) {
      track.clips.forEach(function (clip) { out.push(clip); });
    });
    return out;
  }
  function overlaps(aStart, aEnd, bStart, bEnd) {
    return aStart < bEnd - EPS && bStart < aEnd - EPS;
  }
  function trackHasOverlap(track, start, end, ignoreClipId) {
    for (var i = 0; i < track.clips.length; i++) {
      var c = track.clips[i];
      if (ignoreClipId && c.id === ignoreClipId) continue;
      if (overlaps(start, end, c.start, clipEnd(c))) return c;
    }
    return null;
  }
  function neighbours(track, clip) {
    sortTrackClips(track);
    var prev = null, next = null;
    track.clips.forEach(function (c) {
      if (c === clip) return;
      if (clipEnd(c) <= clip.start + EPS) prev = c;
      if (c.start >= clipEnd(clip) - EPS && !next) next = c;
    });
    return { prev: prev, next: next };
  }

  /* ---------------- 片段建立與編輯 ---------------- */
  function makeClip(trackId, opts) {
    opts = opts || {};
    var speed = clamp(num(opts.speed, 1), 0.05, 16);
    var inPoint = Math.max(0, num(opts.in, 0));
    var outPoint = num(opts.out, NaN);
    if (!isNum(outPoint)) {
      var dur = num(opts.duration, 4);
      outPoint = inPoint + Math.max(MIN_CLIP_DURATION, dur) * speed;
    }
    if (outPoint - inPoint < MIN_CLIP_DURATION * speed) {
      outPoint = inPoint + MIN_CLIP_DURATION * speed;
    }
    var clip = {
      id: str(opts.id, uid('clip')),
      trackId: trackId,
      sourceId: opts.sourceId == null ? null : String(opts.sourceId),
      name: str(opts.name, '片段'),
      start: Math.max(0, num(opts.start, 0)),
      in: inPoint,
      out: outPoint,
      speed: speed,
      opacity: clamp(num(opts.opacity, 1), 0, 1),
      volume: clamp(num(opts.volume, 1), 0, 2),
      transform: normalizeTransform(opts.transform),
      filterId: FILTERS[opts.filterId] ? opts.filterId : 'none',
      filterAmount: clamp(num(opts.filterAmount, 1), 0, 2),
      text: typeof opts.text === 'string' ? opts.text : null,
      textStyle: normalizeTextStyle(opts.textStyle),
      params: (opts.params && typeof opts.params === 'object') ? deepClone(opts.params) : {},
      keyframes: normalizeKeyframes(opts.keyframes),
      transitionIn: normalizeTransition(opts.transitionIn),
      transitionOut: normalizeTransition(opts.transitionOut),
      color: str(opts.color, null)
    };
    return clip;
  }
  function normalizeTextStyle(style) {
    style = style || {};
    return {
      fontSize: clamp(num(style.fontSize, 64), 8, 400),
      fontFamily: str(style.fontFamily, 'sans-serif'),
      bold: bool(style.bold, true),
      color: str(style.color, '#ffffff'),
      strokeColor: str(style.strokeColor, '#000000'),
      strokeWidth: clamp(num(style.strokeWidth, 0), 0, 24),
      align: ['left', 'center', 'right'].indexOf(style.align) >= 0 ? style.align : 'center',
      background: typeof style.background === 'string' ? style.background : null,
      letterSpacing: clamp(num(style.letterSpacing, 0), -10, 60),
      lineHeight: clamp(num(style.lineHeight, 1.25), 0.8, 3)
    };
  }

  /* addClip：重疊或軌道鎖定 -> 回傳 null（REJECT 政策，見檔頭） */
  function addClip(project, trackId, clipOpts) {
    var track = getTrack(project, trackId);
    if (!track || track.locked) return null;
    var clip = makeClip(trackId, clipOpts || {});
    if (trackHasOverlap(track, clip.start, clipEnd(clip), null)) return null;
    track.clips.push(clip);
    sortTrackClips(track);
    refreshDuration(project);
    return clip;
  }
  /* 在軌道末端接續加入（append），永遠不重疊 */
  function appendClip(project, trackId, clipOpts) {
    var track = getTrack(project, trackId);
    if (!track) return null;
    var end = 0;
    track.clips.forEach(function (c) { end = Math.max(end, clipEnd(c)); });
    var opts = deepClone(clipOpts || {});
    opts.start = end;
    return addClip(project, trackId, opts);
  }
  function removeClip(project, clipId) {
    var found = findClip(project, clipId);
    if (!found || found.track.locked) return false;
    found.track.clips.splice(found.clipIndex, 1);
    refreshDuration(project);
    return true;
  }
  /* moveClip：重疊/鎖定/目標軌道不存在 -> 回傳 null 且不更動 */
  function moveClip(project, clipId, newStart, newTrackId) {
    var found = findClip(project, clipId);
    if (!found) return null;
    var clip = found.clip;
    var targetTrack = newTrackId ? getTrack(project, newTrackId) : found.track;
    if (!targetTrack || targetTrack.locked || found.track.locked) return null;
    var start = Math.max(0, num(newStart, clip.start));
    var end = start + clipDuration(clip);
    if (trackHasOverlap(targetTrack, start, end, clip.id)) return null;
    if (targetTrack !== found.track) {
      found.track.clips.splice(found.clipIndex, 1);
      clip.trackId = targetTrack.id;
      targetTrack.clips.push(clip);
    }
    clip.start = start;
    sortTrackClips(targetTrack);
    refreshDuration(project);
    return clip;
  }
  /* trimClip：edge 'start'|'end'（別名 left/right），delta 為時間軸秒數。
   * 夾限規則：in >= 0、start >= 0、片段長度 >= 0.1、不侵入鄰居。 */
  function trimClip(project, clipId, edge, delta) {
    var found = findClip(project, clipId);
    if (!found || found.track.locked || !isNum(delta)) return null;
    var clip = found.clip;
    var nb = neighbours(found.track, clip);
    var speed = clip.speed;
    if (edge === 'start' || edge === 'left') {
      var maxGrow = Math.min(clip.start, clip.in / speed);
      if (nb.prev) maxGrow = Math.min(maxGrow, clip.start - clipEnd(nb.prev));
      var maxShrink = clipDuration(clip) - MIN_CLIP_DURATION;
      var applied = clamp(delta, -Math.max(0, maxGrow), Math.max(0, maxShrink));
      clip.start += applied;
      clip.in += applied * speed;
      /* 關鍵影格時間相對片段起點，起點移動時整體平移以保持絕對位置 */
      KEYFRAME_PROPS.forEach(function (prop) {
        clip.keyframes[prop].forEach(function (f) { f.t -= applied; });
        clip.keyframes[prop] = clip.keyframes[prop].filter(function (f) { return f.t >= -EPS; });
        clip.keyframes[prop].forEach(function (f) { if (f.t < 0) f.t = 0; });
      });
    } else if (edge === 'end' || edge === 'right') {
      var maxGrowEnd = nb.next ? (nb.next.start - clipEnd(clip)) : Infinity;
      var maxShrinkEnd = clipDuration(clip) - MIN_CLIP_DURATION;
      var appliedEnd = clamp(delta, -Math.max(0, maxShrinkEnd), Math.max(0, maxGrowEnd));
      clip.out += appliedEnd * speed;
    } else {
      return null;
    }
    if (clip.in < 0) clip.in = 0;
    sortTrackClips(found.track);
    refreshDuration(project);
    return clip;
  }
  function setClipSpeed(project, clipId, speed) {
    var found = findClip(project, clipId);
    if (!found || found.track.locked) return null;
    var clip = found.clip;
    var oldDuration = clipDuration(clip);
    var newSpeed = clamp(num(speed, clip.speed), 0.05, 16);
    var newDuration = (clip.out - clip.in) / newSpeed;
    var nb = neighbours(found.track, clip);
    if (nb.next && clip.start + newDuration > nb.next.start + EPS) return null;
    clip.speed = newSpeed;
    /* 關鍵影格依長度比例縮放，保持相對位置 */
    if (oldDuration > 0) {
      var ratio = newDuration / oldDuration;
      KEYFRAME_PROPS.forEach(function (prop) {
        clip.keyframes[prop].forEach(function (f) { f.t *= ratio; });
      });
    }
    refreshDuration(project);
    return clip;
  }
  function duplicateClip(project, clipId, offset) {
    var found = findClip(project, clipId);
    if (!found) return null;
    var copy = deepClone(found.clip);
    copy.id = uid('clip');
    copy.name = found.clip.name + ' 複本';
    copy.start = isNum(offset) ? Math.max(0, found.clip.start + offset) : clipEnd(found.clip);
    if (trackHasOverlap(found.track, copy.start, clipEnd(copy), null)) {
      /* 往後找第一個可放的位置 */
      var spot = findFreeSlot(found.track, clipDuration(copy), copy.start);
      if (spot == null) return null;
      copy.start = spot;
    }
    found.track.clips.push(copy);
    sortTrackClips(found.track);
    refreshDuration(project);
    return copy;
  }
  function findFreeSlot(track, duration, fromTime) {
    sortTrackClips(track);
    var cursor = Math.max(0, num(fromTime, 0));
    for (var i = 0; i < track.clips.length; i++) {
      var c = track.clips[i];
      if (clipEnd(c) <= cursor + EPS) continue;
      if (c.start - cursor >= duration - EPS) return cursor;
      cursor = Math.max(cursor, clipEnd(c));
    }
    return cursor;
  }
  function splitClip(project, clipId, atTime) {
    var found = findClip(project, clipId);
    if (!found || found.track.locked || !isNum(atTime)) return null;
    var clip = found.clip;
    var start = clip.start, end = clipEnd(clip);
    if (atTime <= start + EPS || atTime >= end - EPS) return null;
    var leftDur = atTime - start;
    var rightDur = end - atTime;
    if (leftDur < MIN_CLIP_DURATION / 2 || rightDur < MIN_CLIP_DURATION / 2) return null;
    var splitSource = clipSourceTime(clip, atTime);
    var left = deepClone(clip);
    var right = deepClone(clip);
    left.id = clip.id;
    right.id = uid('clip');
    left.out = splitSource;
    left.transitionOut = null;
    right.start = atTime;
    right.in = splitSource;
    right.transitionIn = null;
    right.name = clip.name + '（後段）';
    /* 關鍵影格分割：左段保留切點前，右段平移 -leftDur */
    KEYFRAME_PROPS.forEach(function (prop) {
      left.keyframes[prop] = clip.keyframes[prop]
        .filter(function (f) { return f.t <= leftDur + EPS; })
        .map(function (f) { return deepClone(f); });
      right.keyframes[prop] = clip.keyframes[prop]
        .filter(function (f) { return f.t >= leftDur - EPS; })
        .map(function (f) {
          var c = deepClone(f);
          c.t = Math.max(0, f.t - leftDur);
          return c;
        });
    });
    found.track.clips.splice(found.clipIndex, 1, left, right);
    sortTrackClips(found.track);
    refreshDuration(project);
    return [left, right];
  }
  function splitAllAt(project, atTime) {
    /* 在時間點切開所有跨越該點的片段，回傳被切的數量 */
    var count = 0;
    var ids = [];
    allClips(project).forEach(function (clip) {
      if (atTime > clip.start + EPS && atTime < clipEnd(clip) - EPS) ids.push(clip.id);
    });
    ids.forEach(function (id) { if (splitClip(project, id, atTime)) count += 1; });
    return count;
  }
  function rippleDelete(project, clipId, opts) {
    opts = opts || {};
    var found = findClip(project, clipId);
    if (!found || found.track.locked) return false;
    var clip = found.clip;
    var dur = clipDuration(clip);
    var cutStart = clip.start;
    found.track.clips.splice(found.clipIndex, 1);
    var tracks = opts.allTracks ? project.tracks : [found.track];
    tracks.forEach(function (track) {
      if (track.locked) return;
      track.clips.forEach(function (c) {
        if (c.start >= cutStart + dur - EPS) c.start -= dur;
      });
      sortTrackClips(track);
    });
    /* 標記點一併平移 */
    if (Array.isArray(project.markers)) {
      project.markers.forEach(function (m) {
        if (m.t >= cutStart + dur - EPS) m.t -= dur;
      });
    }
    refreshDuration(project);
    return true;
  }
  function insertClipRipple(project, trackId, clipOpts) {
    /* 在指定時間插入並把同軌道後續片段往後推（不拒絕） */
    var track = getTrack(project, trackId);
    if (!track || track.locked) return null;
    var clip = makeClip(trackId, clipOpts || {});
    var dur = clipDuration(clip);
    track.clips.forEach(function (c) {
      if (clipEnd(c) > clip.start + EPS) c.start += dur;
    });
    track.clips.push(clip);
    sortTrackClips(track);
    refreshDuration(project);
    return clip;
  }
  function liftClip(project, clipId) {
    /* 移除片段但保留空缺（與 rippleDelete 相對） */
    return removeClip(project, clipId);
  }
  function closeGaps(project, trackId) {
    var track = getTrack(project, trackId);
    if (!track || track.locked) return 0;
    sortTrackClips(track);
    var cursor = 0, moved = 0;
    track.clips.forEach(function (c) {
      if (Math.abs(c.start - cursor) > EPS) { c.start = cursor; moved += 1; }
      cursor = clipEnd(c);
    });
    refreshDuration(project);
    return moved;
  }
  function trackGaps(track) {
    sortTrackClips(track);
    var gaps = [];
    var cursor = 0;
    track.clips.forEach(function (c) {
      if (c.start > cursor + EPS) gaps.push({ start: cursor, end: c.start, duration: c.start - cursor });
      cursor = Math.max(cursor, clipEnd(c));
    });
    return gaps;
  }
  function setClipProps(project, clipId, props) {
    var found = findClip(project, clipId);
    if (!found || !props) return null;
    var clip = found.clip;
    if (typeof props.name === 'string' && props.name) clip.name = props.name;
    if (isNum(props.opacity)) clip.opacity = clamp(props.opacity, 0, 1);
    if (isNum(props.volume)) clip.volume = clamp(props.volume, 0, 2);
    if (props.transform) clip.transform = normalizeTransform(
      Object.assign({}, clip.transform, props.transform));
    if (props.filterId && FILTERS[props.filterId]) clip.filterId = props.filterId;
    if (isNum(props.filterAmount)) clip.filterAmount = clamp(props.filterAmount, 0, 2);
    if (typeof props.text === 'string') clip.text = props.text;
    if (props.textStyle) clip.textStyle = normalizeTextStyle(
      Object.assign({}, clip.textStyle, props.textStyle));
    if (props.params && typeof props.params === 'object') {
      clip.params = Object.assign({}, clip.params, deepClone(props.params));
    }
    if ('transitionIn' in props) clip.transitionIn = normalizeTransition(props.transitionIn);
    if ('transitionOut' in props) clip.transitionOut = normalizeTransition(props.transitionOut);
    if (typeof props.color === 'string') clip.color = props.color;
    return clip;
  }

  /* ---------------- 標記點 / 章節 ---------------- */
  function addMarker(project, t, label, color) {
    if (!project || !isNum(t)) return null;
    project.markers = Array.isArray(project.markers) ? project.markers : [];
    var marker = {
      id: uid('marker'),
      t: Math.max(0, t),
      label: str(label, '標記'),
      color: str(color, '#f5c518')
    };
    project.markers.push(marker);
    project.markers.sort(function (a, b) { return a.t - b.t; });
    return marker;
  }
  function removeMarker(project, markerId) {
    if (!project || !Array.isArray(project.markers)) return false;
    var idx = project.markers.findIndex(function (m) { return m.id === markerId; });
    if (idx < 0) return false;
    project.markers.splice(idx, 1);
    return true;
  }
  function nextMarker(project, t) {
    if (!project || !Array.isArray(project.markers)) return null;
    for (var i = 0; i < project.markers.length; i++) {
      if (project.markers[i].t > t + EPS) return project.markers[i];
    }
    return null;
  }
  function prevMarker(project, t) {
    if (!project || !Array.isArray(project.markers)) return null;
    var found = null;
    project.markers.forEach(function (m) { if (m.t < t - EPS) found = m; });
    return found;
  }

  /* ================================================================
   * 3. 關鍵影格
   * ================================================================ */
  function addKeyframe(clip, prop, t, value, easing) {
    if (!clip || KEYFRAME_PROPS.indexOf(prop) < 0 || !isNum(t) || !isNum(value)) return null;
    clip.keyframes = normalizeKeyframes(clip.keyframes);
    var list = clip.keyframes[prop];
    var time = clamp(t, 0, Math.max(clipDuration(clip), t));
    for (var i = 0; i < list.length; i++) {
      if (Math.abs(list[i].t - time) < 1e-4) {
        list[i].value = value;
        if (easing && EASINGS[easing]) list[i].easing = easing;
        return list[i];
      }
    }
    var frame = {
      t: time,
      value: value,
      easing: EASINGS[easing] ? easing : 'ease-in-out'
    };
    list.push(frame);
    list.sort(function (a, b) { return a.t - b.t; });
    return frame;
  }
  function removeKeyframe(clip, prop, t) {
    if (!clip || !clip.keyframes || !Array.isArray(clip.keyframes[prop])) return false;
    var list = clip.keyframes[prop];
    var idx = -1;
    var best = Infinity;
    list.forEach(function (f, i) {
      var d = Math.abs(f.t - t);
      if (d < best) { best = d; idx = i; }
    });
    if (idx < 0 || best > 1e-3) return false;
    list.splice(idx, 1);
    return true;
  }
  function clearKeyframes(clip, prop) {
    if (!clip) return false;
    clip.keyframes = normalizeKeyframes(clip.keyframes);
    if (prop) {
      if (KEYFRAME_PROPS.indexOf(prop) < 0) return false;
      clip.keyframes[prop] = [];
    } else {
      clip.keyframes = emptyKeyframes();
    }
    return true;
  }
  /* sampleKeyframes：t 相對片段起點。
   * 區段緩動取「左側影格」的 easing（往下一格的曲線）。 */
  function sampleKeyframes(frames, t, defaultValue) {
    if (!Array.isArray(frames) || !frames.length) return defaultValue;
    var sorted = frames.slice().sort(function (a, b) { return a.t - b.t; });
    if (t <= sorted[0].t) return sorted[0].value;
    var last = sorted[sorted.length - 1];
    if (t >= last.t) return last.value;
    for (var i = 0; i < sorted.length - 1; i++) {
      var a = sorted[i], b = sorted[i + 1];
      if (t >= a.t && t <= b.t) {
        var span = b.t - a.t;
        if (span <= EPS) return b.value;
        var p = applyEasing(a.easing, (t - a.t) / span);
        return lerp(a.value, b.value, p);
      }
    }
    return defaultValue;
  }
  function hasKeyframes(clip, prop) {
    return !!(clip && clip.keyframes && Array.isArray(clip.keyframes[prop]) &&
      clip.keyframes[prop].length);
  }
  /* 產生淡入淡出的 opacity 關鍵影格（常用預設） */
  function applyFadeKeyframes(clip, fadeIn, fadeOut) {
    if (!clip) return null;
    var dur = clipDuration(clip);
    clearKeyframes(clip, 'opacity');
    var base = clamp(num(clip.opacity, 1), 0, 1);
    if (fadeIn > 0) {
      addKeyframe(clip, 'opacity', 0, 0, 'ease-out');
      addKeyframe(clip, 'opacity', Math.min(fadeIn, dur), base, 'linear');
    }
    if (fadeOut > 0) {
      addKeyframe(clip, 'opacity', Math.max(0, dur - fadeOut), base, 'ease-in');
      addKeyframe(clip, 'opacity', dur, 0, 'linear');
    }
    return clip;
  }
  /* Ken Burns：緩慢推近 + 平移 */
  function applyKenBurns(clip, opts) {
    if (!clip) return null;
    opts = opts || {};
    var dur = clipDuration(clip);
    var fromScale = num(opts.fromScale, 1);
    var toScale = num(opts.toScale, 1.25);
    addKeyframe(clip, 'scale', 0, fromScale, 'sine-in-out');
    addKeyframe(clip, 'scale', dur, toScale, 'linear');
    addKeyframe(clip, 'x', 0, num(opts.fromX, -0.03), 'sine-in-out');
    addKeyframe(clip, 'x', dur, num(opts.toX, 0.03), 'linear');
    addKeyframe(clip, 'y', 0, num(opts.fromY, 0.02), 'sine-in-out');
    addKeyframe(clip, 'y', dur, num(opts.toY, -0.02), 'linear');
    return clip;
  }

  /* ================================================================
   * 4. 轉場註冊表
   * apply(progress)：progress=1 完全就位，0 完全離場/未進場。
   * 進場轉場 p 由 0->1，出場轉場 p 由 1->0，同一函數兩用。
   * 回傳 {opacityMul, offsetX, offsetY, scaleMul, rotationAdd, clipReveal}
   * offset 單位為畫面比例；clipReveal 0..1 供 wipe 類裁切使用。
   * ================================================================ */
  function transitionResult(opacityMul, offsetX, offsetY, scaleMul, rotationAdd, clipReveal) {
    return {
      opacityMul: clamp(num(opacityMul, 1), 0, 1),
      offsetX: num(offsetX, 0),
      offsetY: num(offsetY, 0),
      scaleMul: Math.max(0.001, num(scaleMul, 1)),
      rotationAdd: num(rotationAdd, 0),
      clipReveal: clamp(num(clipReveal, 1), 0, 1)
    };
  }
  var TRANSITIONS = {
    'cut': {
      id: 'cut', name: '硬切', description: '直接切換，無漸變',
      apply: function (p) {
        return transitionResult(p > 0 ? 1 : 0, 0, 0, 1, 0, p > 0 ? 1 : 0);
      }
    },
    'fade': {
      id: 'fade', name: '淡入淡出', description: '不透明度漸變（至黑/自黑）',
      apply: function (p) {
        return transitionResult(applyEasing('sine-in-out', p), 0, 0, 1, 0, 1);
      }
    },
    'dissolve': {
      id: 'dissolve', name: '交叉溶解', description: '與下層畫面交叉混合',
      apply: function (p) {
        return transitionResult(clamp(p, 0, 1), 0, 0, 1, 0, 1);
      }
    },
    'slide-left': {
      id: 'slide-left', name: '向左滑入', description: '自右側滑入定位',
      apply: function (p) {
        var e = applyEasing('ease-out-cubic', p);
        return transitionResult(1, (1 - e) * 1.0, 0, 1, 0, 1);
      }
    },
    'slide-right': {
      id: 'slide-right', name: '向右滑入', description: '自左側滑入定位',
      apply: function (p) {
        var e = applyEasing('ease-out-cubic', p);
        return transitionResult(1, -(1 - e) * 1.0, 0, 1, 0, 1);
      }
    },
    'slide-up': {
      id: 'slide-up', name: '向上滑入', description: '自下方滑入定位',
      apply: function (p) {
        var e = applyEasing('ease-out-cubic', p);
        return transitionResult(1, 0, (1 - e) * 1.0, 1, 0, 1);
      }
    },
    'wipe': {
      id: 'wipe', name: '擦除', description: '由左至右揭露畫面',
      apply: function (p) {
        var e = applyEasing('ease-in-out', p);
        return transitionResult(e > 0 ? 1 : 0, 0, 0, 1, 0, e);
      }
    },
    'zoom': {
      id: 'zoom', name: '縮放', description: '自小放大並淡入',
      apply: function (p) {
        var e = applyEasing('ease-out-cubic', p);
        return transitionResult(e, 0, 0, 0.25 + 0.75 * e, 0, 1);
      }
    },
    'spin': {
      id: 'spin', name: '旋轉', description: '旋轉一圈縮放進場',
      apply: function (p) {
        var e = applyEasing('ease-out-cubic', p);
        return transitionResult(e, 0, 0, 0.3 + 0.7 * e, (1 - e) * -360, 1);
      }
    },
    'blur-fade': {
      id: 'blur-fade', name: '模糊淡入', description: '淡入並帶模糊感（以縮放近似）',
      apply: function (p) {
        var e = applyEasing('sine-in-out', p);
        return transitionResult(e, 0, 0, 1 + (1 - e) * 0.08, 0, 1);
      }
    }
  };
  function listTransitions() {
    return Object.keys(TRANSITIONS).map(function (k) {
      var t = TRANSITIONS[k];
      return { id: t.id, name: t.name, description: t.description };
    });
  }
  /* 計算片段在時間 t 的轉場合成結果（進場與出場相乘/相加） */
  function evaluateTransition(clip, t) {
    var local = t - clip.start;
    var dur = clipDuration(clip);
    var result = transitionResult(1, 0, 0, 1, 0, 1);
    function combine(r) {
      result.opacityMul *= r.opacityMul;
      result.offsetX += r.offsetX;
      result.offsetY += r.offsetY;
      result.scaleMul *= r.scaleMul;
      result.rotationAdd += r.rotationAdd;
      result.clipReveal = Math.min(result.clipReveal, r.clipReveal);
    }
    if (clip.transitionIn && clip.transitionIn.duration > 0) {
      var pIn = clamp(local / clip.transitionIn.duration, 0, 1);
      if (pIn < 1) combine(TRANSITIONS[clip.transitionIn.type].apply(pIn));
    }
    if (clip.transitionOut && clip.transitionOut.duration > 0) {
      var remaining = dur - local;
      var pOut = clamp(remaining / clip.transitionOut.duration, 0, 1);
      if (pOut < 1) combine(TRANSITIONS[clip.transitionOut.type].apply(pOut));
    }
    return result;
  }

  /* ================================================================
   * 5. 濾鏡註冊表
   * css(amount)：amount 0=無效果，1=標準強度，>1 加強。
   * applyToPixel(r,g,b,amount) -> [r,g,b]（可測試的純函數；blur/vignette
   * 為空間效果，像素函數回傳原色並以 spatial 標記）。
   * ================================================================ */
  function pixelIdentity(r, g, b) { return [r, g, b]; }
  var FILTERS = {
    'none': {
      id: 'none', name: '無', spatial: false,
      css: function () { return 'none'; },
      applyToPixel: pixelIdentity
    },
    'grayscale': {
      id: 'grayscale', name: '黑白', spatial: false,
      css: function (a) { return 'grayscale(' + round(clamp(a, 0, 1) * 100, 1) + '%)'; },
      applyToPixel: function (r, g, b, a) {
        var gray = luminance(r, g, b);
        var t = clamp(a, 0, 1);
        return [lerp(r, gray, t), lerp(g, gray, t), lerp(b, gray, t)];
      }
    },
    'sepia': {
      id: 'sepia', name: '復古棕褐', spatial: false,
      css: function (a) { return 'sepia(' + round(clamp(a, 0, 1) * 100, 1) + '%)'; },
      applyToPixel: function (r, g, b, a) {
        var sr = clamp255(0.393 * r + 0.769 * g + 0.189 * b);
        var sg = clamp255(0.349 * r + 0.686 * g + 0.168 * b);
        var sb = clamp255(0.272 * r + 0.534 * g + 0.131 * b);
        var t = clamp(a, 0, 1);
        return [lerp(r, sr, t), lerp(g, sg, t), lerp(b, sb, t)];
      }
    },
    'invert': {
      id: 'invert', name: '反相', spatial: false,
      css: function (a) { return 'invert(' + round(clamp(a, 0, 1) * 100, 1) + '%)'; },
      applyToPixel: function (r, g, b, a) {
        var t = clamp(a, 0, 1);
        return [lerp(r, 255 - r, t), lerp(g, 255 - g, t), lerp(b, 255 - b, t)];
      }
    },
    'blur': {
      id: 'blur', name: '模糊', spatial: true,
      css: function (a) { return 'blur(' + round(clamp(a, 0, 2) * 8, 2) + 'px)'; },
      applyToPixel: pixelIdentity
    },
    'brightness': {
      id: 'brightness', name: '亮度', spatial: false,
      css: function (a) { return 'brightness(' + round(1 + clamp(a, 0, 2) * 0.35, 3) + ')'; },
      applyToPixel: function (r, g, b, a) {
        var mul = 1 + clamp(a, 0, 2) * 0.35;
        return [clamp255(r * mul), clamp255(g * mul), clamp255(b * mul)];
      }
    },
    'contrast': {
      id: 'contrast', name: '對比', spatial: false,
      css: function (a) { return 'contrast(' + round(1 + clamp(a, 0, 2) * 0.4, 3) + ')'; },
      applyToPixel: function (r, g, b, a) {
        var mul = 1 + clamp(a, 0, 2) * 0.4;
        function adj(v) { return clamp255(((v / 255 - 0.5) * mul + 0.5) * 255); }
        return [adj(r), adj(g), adj(b)];
      }
    },
    'saturate': {
      id: 'saturate', name: '飽和度', spatial: false,
      css: function (a) { return 'saturate(' + round(1 + clamp(a, 0, 2) * 0.8, 3) + ')'; },
      applyToPixel: function (r, g, b, a) {
        var mul = 1 + clamp(a, 0, 2) * 0.8;
        var gray = luminance(r, g, b);
        return [
          clamp255(gray + (r - gray) * mul),
          clamp255(gray + (g - gray) * mul),
          clamp255(gray + (b - gray) * mul)
        ];
      }
    },
    'hue': {
      id: 'hue', name: '色相旋轉', spatial: false,
      css: function (a) { return 'hue-rotate(' + round(clamp(a, 0, 2) * 90, 1) + 'deg)'; },
      applyToPixel: function (r, g, b, a) {
        var hsl = rgbToHsl(r, g, b);
        return hslToRgb(hsl[0] + clamp(a, 0, 2) * 90, hsl[1], hsl[2]);
      }
    },
    'vignette': {
      id: 'vignette', name: '暗角', spatial: true,
      css: function () { return 'none'; },
      applyToPixel: pixelIdentity,
      /* 空間強度：距離中心越遠越暗，u/v 為 0..1 座標 */
      spatialFactor: function (u, v, a) {
        var dx = u - 0.5, dy = v - 0.5;
        var dist = Math.sqrt(dx * dx + dy * dy) * 2;
        return 1 - clamp(a, 0, 2) * 0.55 * smoothstep(0.45, 1.35, dist);
      }
    },
    'glitch-lite': {
      id: 'glitch-lite', name: '故障藝術（輕量）', spatial: true,
      css: function (a) {
        return 'saturate(' + round(1 + clamp(a, 0, 2) * 0.6, 3) + ') ' +
          'contrast(' + round(1 + clamp(a, 0, 2) * 0.25, 3) + ')';
      },
      applyToPixel: function (r, g, b, a) {
        /* 通道錯位需空間資訊；像素層做色偏近似 */
        var t = clamp(a, 0, 2);
        return [
          clamp255(r + 18 * t),
          clamp255(g - 10 * t),
          clamp255(b + 24 * t)
        ];
      },
      channelOffset: function (t, a) {
        var jump = Math.sin(Math.floor(t * 12) * 127.1) * 43758.5453;
        var frac = fract(jump);
        return Math.round((frac - 0.5) * 24 * clamp(a, 0, 2));
      }
    },
    'warm': {
      id: 'warm', name: '暖色調', spatial: false,
      css: function (a) { return 'sepia(' + round(clamp(a, 0, 1) * 35, 1) + '%) saturate(1.15)'; },
      applyToPixel: function (r, g, b, a) {
        var t = clamp(a, 0, 2);
        return [clamp255(r * (1 + 0.12 * t)), clamp255(g * (1 + 0.03 * t)),
          clamp255(b * (1 - 0.14 * t))];
      }
    },
    'cool': {
      id: 'cool', name: '冷色調', spatial: false,
      css: function (a) { return 'hue-rotate(' + round(clamp(a, 0, 2) * -12, 1) + 'deg) saturate(1.05)'; },
      applyToPixel: function (r, g, b, a) {
        var t = clamp(a, 0, 2);
        return [clamp255(r * (1 - 0.1 * t)), clamp255(g * (1 + 0.02 * t)),
          clamp255(b * (1 + 0.14 * t))];
      }
    },
    'noir': {
      id: 'noir', name: '黑色電影', spatial: false,
      css: function (a) {
        return 'grayscale(' + round(clamp(a, 0, 1) * 100, 1) + '%) contrast(1.45) brightness(0.92)';
      },
      applyToPixel: function (r, g, b, a) {
        var gray = luminance(r, g, b);
        var adj = clamp255(((gray / 255 - 0.5) * 1.45 + 0.5) * 255 * 0.92);
        var t = clamp(a, 0, 1);
        return [lerp(r, adj, t), lerp(g, adj, t), lerp(b, adj, t)];
      }
    }
  };
  function listFilters() {
    return Object.keys(FILTERS).map(function (k) {
      return { id: FILTERS[k].id, name: FILTERS[k].name, spatial: !!FILTERS[k].spatial };
    });
  }
  function filterCss(filterId, amount) {
    var f = FILTERS[filterId] || FILTERS.none;
    return f.css(num(amount, 1));
  }
  function applyFilterToPixel(filterId, r, g, b, amount) {
    var f = FILTERS[filterId] || FILTERS.none;
    var out = f.applyToPixel(clamp255(r), clamp255(g), clamp255(b), num(amount, 1));
    return [clamp255(out[0]), clamp255(out[1]), clamp255(out[2])];
  }
  /* 濾鏡組合（依序套用多個） */
  function applyFilterChain(chain, r, g, b) {
    var px = [r, g, b];
    (chain || []).forEach(function (item) {
      px = applyFilterToPixel(item.filterId || item.id, px[0], px[1], px[2],
        num(item.amount, 1));
    });
    return px;
  }
  function filterChainCss(chain) {
    var parts = (chain || []).map(function (item) {
      return filterCss(item.filterId || item.id, num(item.amount, 1));
    }).filter(function (s) { return s && s !== 'none'; });
    return parts.length ? parts.join(' ') : 'none';
  }

  /* ================================================================
   * 6. 程序化影像來源
   * 每個來源：{id, name, category, defaultDuration, params schema,
   *   render(ctx,w,h,t,params), sampleColor(x,y,t,params)->[r,g,b]}
   * sampleColor 座標 x/y 為 0..1；render 對 stub ctx 安全（逐方法檢查）。
   * params schema: {key:{label,type:'number'|'color'|'text'|'boolean',
   *   default,min,max,step}}
   * ================================================================ */
  function ctxHas(ctx, method) { return !!ctx && typeof ctx[method] === 'function'; }
  function fillRect(ctx, x, y, w, h, style) {
    if (!ctxHas(ctx, 'fillRect')) return;
    if (style != null) ctx.fillStyle = style;
    ctx.fillRect(x, y, w, h);
  }
  function fillCircle(ctx, x, y, r, style) {
    if (!ctxHas(ctx, 'beginPath') || !ctxHas(ctx, 'arc') || !ctxHas(ctx, 'fill')) {
      fillRect(ctx, x - r, y - r, r * 2, r * 2, style);
      return;
    }
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0.1, r), 0, Math.PI * 2);
    if (style != null) ctx.fillStyle = style;
    ctx.fill();
  }
  function strokeLine(ctx, x1, y1, x2, y2, style, width) {
    if (!ctxHas(ctx, 'beginPath') || !ctxHas(ctx, 'moveTo') ||
        !ctxHas(ctx, 'lineTo') || !ctxHas(ctx, 'stroke')) return;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    if (style != null) ctx.strokeStyle = style;
    if (width != null) ctx.lineWidth = width;
    ctx.stroke();
  }
  function fillTextSafe(ctx, text, x, y, style, font, align) {
    if (!ctxHas(ctx, 'fillText')) return;
    if (font) ctx.font = font;
    if (align) ctx.textAlign = align;
    if (style != null) ctx.fillStyle = style;
    ctx.fillText(String(text), x, y);
  }
  function linearGradientSafe(ctx, x0, y0, x1, y1, stops, fallback) {
    if (!ctxHas(ctx, 'createLinearGradient')) return fallback || '#000000';
    try {
      var grad = ctx.createLinearGradient(x0, y0, x1, y1);
      if (!grad || typeof grad.addColorStop !== 'function') return fallback || '#000000';
      stops.forEach(function (s) { grad.addColorStop(clamp(s[0], 0, 1), s[1]); });
      return grad;
    } catch (e) {
      return fallback || '#000000';
    }
  }
  function radialGradientSafe(ctx, x, y, r0, r1, stops, fallback) {
    if (!ctxHas(ctx, 'createRadialGradient')) return fallback || '#000000';
    try {
      var grad = ctx.createRadialGradient(x, y, r0, x, y, Math.max(r1, r0 + 1));
      if (!grad || typeof grad.addColorStop !== 'function') return fallback || '#000000';
      stops.forEach(function (s) { grad.addColorStop(clamp(s[0], 0, 1), s[1]); });
      return grad;
    } catch (e) {
      return fallback || '#000000';
    }
  }
  function paramDefaults(source) {
    var out = {};
    var schema = (source && source.params) || {};
    Object.keys(schema).forEach(function (key) { out[key] = schema[key].default; });
    return out;
  }
  function resolveParams(source, params) {
    if (params && source && params.__kosResolvedFor === source.id) return params;
    var out = paramDefaults(source);
    if (params && typeof params === 'object') {
      Object.keys(params).forEach(function (key) {
        if (params[key] !== undefined) out[key] = params[key];
      });
    }
    /* 依 schema 夾限數值參數 */
    var schema = (source && source.params) || {};
    Object.keys(schema).forEach(function (key) {
      var spec = schema[key];
      if (spec.type === 'number') {
        out[key] = clamp(num(out[key], spec.default),
          spec.min == null ? -Infinity : spec.min,
          spec.max == null ? Infinity : spec.max);
      }
    });
    if (source && source.id) {
      try {
        Object.defineProperty(out, '__kosResolvedFor', {
          value: source.id, enumerable: false
        });
      } catch (e) { /* 標記失敗不影響功能 */ }
    }
    return out;
  }
  function numParam(label, def, min, max, step) {
    return { label: label, type: 'number', default: def, min: min, max: max, step: step || 0.01 };
  }
  function colorParam(label, def) { return { label: label, type: 'color', default: def }; }
  function textParam(label, def) { return { label: label, type: 'text', default: def }; }

  var SOURCES = {};

  /* ---- 1. 漸層波浪 ---- */
  SOURCES['gradient-waves'] = {
    id: 'gradient-waves', name: '漸層波浪', category: '抽象',
    defaultDuration: 8,
    params: {
      hue: numParam('色相', 210, 0, 360, 1),
      waves: numParam('波浪層數', 5, 1, 12, 1),
      speed: numParam('速度', 1, 0, 4),
      amplitude: numParam('振幅', 0.06, 0, 0.3)
    },
    sampleColor: function (x, y, t, params) {
      var p = resolveParams(this, params);
      var wave = 0;
      for (var i = 0; i < p.waves; i++) {
        wave += Math.sin((x * (2 + i) + t * p.speed * (0.4 + i * 0.13)) * Math.PI * 2 +
          i * 1.7) * p.amplitude / (i + 1);
      }
      var v = clamp(y + wave, 0, 1);
      return gradientColor([
        [0, hslToRgb(p.hue + 40, 0.85, 0.72)],
        [0.5, hslToRgb(p.hue, 0.8, 0.45)],
        [1, hslToRgb(p.hue - 50, 0.85, 0.16)]
      ], v);
    },
    render: function (ctx, w, h, t, params) {
      var p = resolveParams(this, params);
      var rows = 48;
      for (var r = 0; r < rows; r++) {
        var y0 = (r / rows) * h;
        var c = this.sampleColor(0.5, r / rows, t, p);
        fillRect(ctx, 0, y0, w, h / rows + 1, rgbString(c[0], c[1], c[2]));
      }
      for (var i = 0; i < p.waves; i++) {
        var baseY = h * (0.2 + 0.65 * (i / Math.max(1, p.waves)));
        var col = hslToRgb(p.hue + i * 14, 0.9, 0.78);
        var prevX = 0;
        var prevY = baseY + Math.sin(t * p.speed + i) * h * p.amplitude;
        for (var x = 8; x <= w; x += 8) {
          var yy = baseY + Math.sin((x / w) * (3 + i) * Math.PI * 2 +
            t * p.speed * (1 + i * 0.2) + i * 1.7) * h * p.amplitude;
          strokeLine(ctx, prevX, prevY, x, yy,
            rgbString(col[0], col[1], col[2], 0.55), 2.5);
          prevX = x; prevY = yy;
        }
      }
    }
  };

  /* ---- 2. 電漿（plasma） ---- */
  SOURCES['plasma'] = {
    id: 'plasma', name: '電漿', category: '抽象',
    defaultDuration: 10,
    params: {
      scale: numParam('紋理尺度', 6, 1, 20),
      speed: numParam('速度', 1, 0, 4),
      hueShift: numParam('色相偏移', 0, 0, 360, 1)
    },
    sampleColor: function (x, y, t, params) {
      var p = resolveParams(this, params);
      var tt = t * p.speed;
      var v = Math.sin(x * p.scale + tt) +
        Math.sin(y * p.scale * 0.9 - tt * 1.3) +
        Math.sin((x + y) * p.scale * 0.6 + tt * 0.7) +
        Math.sin(Math.sqrt(Math.pow(x - 0.5, 2) + Math.pow(y - 0.5, 2)) *
          p.scale * 2.2 - tt * 2);
      var n = (v / 4 + 1) / 2;
      return hslToRgb(p.hueShift + n * 320, 0.85, 0.28 + n * 0.38);
    },
    render: function (ctx, w, h, t, params) {
      var p = resolveParams(this, params);
      var cols = 64, rows = 36;
      var cw = w / cols, ch = h / rows;
      for (var j = 0; j < rows; j++) {
        for (var i = 0; i < cols; i++) {
          var c = this.sampleColor(i / cols, j / rows, t, p);
          fillRect(ctx, i * cw, j * ch, cw + 1, ch + 1, rgbString(c[0], c[1], c[2]));
        }
      }
    }
  };

  /* ---- 3. 星空 ---- */
  SOURCES['starfield'] = {
    id: 'starfield', name: '星空飛行', category: '太空',
    defaultDuration: 10,
    params: {
      stars: numParam('星星數量', 220, 20, 800, 1),
      speed: numParam('飛行速度', 1, 0, 5),
      seed: numParam('隨機種子', 42, 0, 9999, 1)
    },
    starAt: function (index, t, p) {
      var rng = makeRng(p.seed * 1000 + index);
      var angle = rng() * Math.PI * 2;
      var radius = 0.05 + rng() * 0.95;
      var depth = fract(rng() + t * 0.12 * p.speed * (0.4 + radius));
      var scale = 0.08 + depth * depth * 1.5;
      return {
        x: 0.5 + Math.cos(angle) * radius * scale,
        y: 0.5 + Math.sin(angle) * radius * scale * 0.62,
        size: 0.4 + depth * depth * 3.2,
        brightness: 0.25 + depth * 0.75,
        hue: 200 + rng() * 80
      };
    },
    sampleColor: function (x, y, t, params) {
      var p = resolveParams(this, params);
      var bg = gradientColor([[0, [4, 6, 24]], [1, [10, 8, 36]]], y);
      var best = 0;
      for (var i = 0; i < Math.min(p.stars, 160); i++) {
        var s = this.starAt(i, t, p);
        var d = Math.hypot(s.x - x, (s.y - y) * 1.6);
        if (d < 0.012) best = Math.max(best, (1 - d / 0.012) * s.brightness);
      }
      return mixColor(bg, [255, 255, 255], clamp(best, 0, 1));
    },
    render: function (ctx, w, h, t, params) {
      var p = resolveParams(this, params);
      fillRect(ctx, 0, 0, w, h, linearGradientSafe(ctx, 0, 0, 0, h,
        [[0, '#040618'], [1, '#0a0824']], '#06061c'));
      for (var i = 0; i < p.stars; i++) {
        var s = this.starAt(i, t, p);
        if (s.x < -0.05 || s.x > 1.05 || s.y < -0.05 || s.y > 1.05) continue;
        var col = hslToRgb(s.hue, 0.35, 0.55 + s.brightness * 0.4);
        fillCircle(ctx, s.x * w, s.y * h, s.size,
          rgbString(col[0], col[1], col[2], s.brightness));
        if (s.brightness > 0.8) {
          var dx = (s.x - 0.5) * w * 0.04 * p.speed;
          var dy = (s.y - 0.5) * h * 0.04 * p.speed;
          strokeLine(ctx, s.x * w - dx, s.y * h - dy, s.x * w, s.y * h,
            rgbString(255, 255, 255, 0.35), 1);
        }
      }
    }
  };

  /* ---- 4. 彈跳球 ---- */
  SOURCES['bouncing-balls'] = {
    id: 'bouncing-balls', name: '彈跳球', category: '動畫',
    defaultDuration: 8,
    params: {
      balls: numParam('球的數量', 9, 1, 40, 1),
      gravity: numParam('重力', 1, 0.1, 3),
      seed: numParam('隨機種子', 7, 0, 9999, 1)
    },
    ballAt: function (index, t, p) {
      var rng = makeRng(p.seed * 7919 + index * 131);
      var radius = 0.025 + rng() * 0.045;
      var x0 = radius + rng() * (1 - radius * 2);
      var vx = (rng() - 0.5) * 0.55;
      var phase = rng();
      var hue = rng() * 360;
      /* 水平：三角波反射 */
      var span = 1 - radius * 2;
      var rawX = mod(x0 - radius + vx * t, span * 2);
      var x = radius + (rawX > span ? span * 2 - rawX : rawX);
      /* 垂直：拋物線彈跳，週期依重力 */
      var period = 1.5 / Math.sqrt(p.gravity) * (0.8 + phase * 0.5);
      var local = fract(t / period + phase);
      var height = 0.55 + phase * 0.35;
      var y = 1 - radius - height * 4 * local * (1 - local);
      var squash = local < 0.06 || local > 0.94 ? 0.72 : 1;
      return { x: x, y: y, radius: radius, hue: hue, squash: squash };
    },
    sampleColor: function (x, y, t, params) {
      var p = resolveParams(this, params);
      var bg = gradientColor([[0, [18, 22, 44]], [0.85, [30, 36, 70]], [1, [52, 44, 66]]], y);
      for (var i = 0; i < p.balls; i++) {
        var b = this.ballAt(i, t, p);
        var dx = x - b.x, dy = (y - b.y) / b.squash;
        var d = Math.sqrt(dx * dx + dy * dy);
        if (d < b.radius) {
          var shade = 0.55 + 0.45 * (1 - d / b.radius) - dy / b.radius * 0.25;
          return hslToRgb(b.hue, 0.82, clamp(0.32 + shade * 0.35, 0.1, 0.85));
        }
      }
      return bg;
    },
    render: function (ctx, w, h, t, params) {
      var p = resolveParams(this, params);
      fillRect(ctx, 0, 0, w, h, linearGradientSafe(ctx, 0, 0, 0, h,
        [[0, '#12162c'], [0.85, '#1e2446'], [1, '#342c42']], '#161a30'));
      fillRect(ctx, 0, h * 0.94, w, h * 0.06, 'rgba(255,255,255,0.08)');
      for (var i = 0; i < p.balls; i++) {
        var b = this.ballAt(i, t, p);
        var bx = b.x * w, by = b.y * h, br = b.radius * Math.min(w, h) * 1.6;
        /* 地面陰影 */
        fillCircle(ctx, bx, h * 0.95, br * 0.85, 'rgba(0,0,0,0.35)');
        var grad = radialGradientSafe(ctx, bx - br * 0.35, by - br * 0.35, br * 0.1,
          br * 1.15, [
            [0, rgbString.apply(null, hslToRgb(b.hue, 0.85, 0.82))],
            [0.55, rgbString.apply(null, hslToRgb(b.hue, 0.82, 0.55))],
            [1, rgbString.apply(null, hslToRgb(b.hue, 0.8, 0.3))]
          ], rgbString.apply(null, hslToRgb(b.hue, 0.8, 0.5)));
        if (ctxHas(ctx, 'save') && ctxHas(ctx, 'translate') &&
            ctxHas(ctx, 'scale') && ctxHas(ctx, 'restore')) {
          ctx.save();
          ctx.translate(bx, by);
          ctx.scale(1, b.squash);
          fillCircle(ctx, 0, 0, br, grad);
          ctx.restore();
        } else {
          fillCircle(ctx, bx, by, br, grad);
        }
      }
    }
  };

  /* ---- 5. 正弦隧道 ---- */
  SOURCES['sine-tunnel'] = {
    id: 'sine-tunnel', name: '正弦隧道', category: '抽象',
    defaultDuration: 10,
    params: {
      rings: numParam('環數', 26, 4, 80, 1),
      speed: numParam('速度', 1, 0, 4),
      hue: numParam('色相', 280, 0, 360, 1)
    },
    centerAt: function (depth, t, p) {
      return {
        x: 0.5 + Math.sin(t * 0.7 * p.speed + depth * 3.2) * 0.14 * depth,
        y: 0.5 + Math.cos(t * 0.55 * p.speed + depth * 2.6) * 0.11 * depth
      };
    },
    sampleColor: function (x, y, t, params) {
      var p = resolveParams(this, params);
      var c = this.centerAt(0, t, p);
      var dx = x - c.x, dy = (y - c.y) * 1.4;
      var dist = Math.sqrt(dx * dx + dy * dy);
      var angle = Math.atan2(dy, dx);
      var ring = fract(1 / (dist + 0.06) * 0.55 - t * p.speed * 0.9 +
        Math.sin(angle * 6 + t) * 0.08);
      var band = smoothstep(0, 0.18, ring) * smoothstep(0.55, 0.3, ring);
      var fade = clamp(1 - dist * 1.15, 0, 1);
      var col = hslToRgb(p.hue + ring * 90, 0.85, 0.12 + band * 0.5);
      return mixColor([6, 4, 16], col, fade);
    },
    render: function (ctx, w, h, t, params) {
      var p = resolveParams(this, params);
      fillRect(ctx, 0, 0, w, h, '#060410');
      for (var i = p.rings - 1; i >= 0; i--) {
        var depth = fract(i / p.rings + t * 0.14 * p.speed);
        var c = this.centerAt(depth, t, p);
        var radius = Math.pow(depth, 1.7) * Math.max(w, h) * 0.78 + 4;
        var col = hslToRgb(p.hue + depth * 110, 0.85, 0.2 + depth * 0.42);
        if (ctxHas(ctx, 'beginPath') && ctxHas(ctx, 'arc') && ctxHas(ctx, 'stroke')) {
          ctx.beginPath();
          ctx.arc(c.x * w, c.y * h, radius, 0, Math.PI * 2);
          ctx.strokeStyle = rgbString(col[0], col[1], col[2], 0.25 + depth * 0.75);
          ctx.lineWidth = 1.5 + depth * 7;
          ctx.stroke();
        } else {
          fillCircle(ctx, c.x * w, c.y * h, radius,
            rgbString(col[0], col[1], col[2], 0.2));
        }
      }
    }
  };

  /* ---- 6. 棋盤縮放 ---- */
  SOURCES['checker-zoom'] = {
    id: 'checker-zoom', name: '棋盤縮放', category: '圖案',
    defaultDuration: 8,
    params: {
      speed: numParam('速度', 1, 0, 4),
      colorA: colorParam('顏色 A', '#f2f2f2'),
      colorB: colorParam('顏色 B', '#14141c'),
      rotate: numParam('旋轉速度', 0.15, -2, 2)
    },
    sampleColor: function (x, y, t, params) {
      var p = resolveParams(this, params);
      var dx = x - 0.5, dy = (y - 0.5) * 0.75;
      var angle = t * p.rotate;
      var rx = dx * Math.cos(angle) - dy * Math.sin(angle);
      var ry = dx * Math.sin(angle) + dy * Math.cos(angle);
      var zoom = Math.pow(2, fract(t * 0.22 * p.speed));
      var cx = Math.floor(rx * 8 * zoom + 100);
      var cy = Math.floor(ry * 8 * zoom + 100);
      var on = mod(cx + cy, 2) === 0;
      var dist = Math.sqrt(dx * dx + dy * dy);
      var shade = clamp(1 - dist * 0.55, 0.35, 1);
      var base = hexToRgb(on ? p.colorA : p.colorB);
      return [base[0] * shade, base[1] * shade, base[2] * shade];
    },
    render: function (ctx, w, h, t, params) {
      var p = resolveParams(this, params);
      var cols = 48, rows = 27;
      var cw = w / cols, ch = h / rows;
      for (var j = 0; j < rows; j++) {
        for (var i = 0; i < cols; i++) {
          var c = this.sampleColor((i + 0.5) / cols, (j + 0.5) / rows, t, p);
          fillRect(ctx, i * cw, j * ch, cw + 1, ch + 1, rgbString(c[0], c[1], c[2]));
        }
      }
    }
  };

  /* ---- 7. 雜訊靜電 ---- */
  SOURCES['noise-static'] = {
    id: 'noise-static', name: '電視雜訊', category: '效果',
    defaultDuration: 6,
    params: {
      grain: numParam('顆粒大小', 4, 1, 24, 1),
      colorNoise: numParam('彩色雜訊比例', 0.25, 0, 1),
      rollSpeed: numParam('掃描滾動速度', 0.4, 0, 3)
    },
    sampleColor: function (x, y, t, params) {
      var p = resolveParams(this, params);
      var frame = Math.floor(t * 24);
      var gx = Math.floor(x * 160 / p.grain * 4);
      var gy = Math.floor(y * 90 / p.grain * 4);
      var n = hash2(gx + frame * 977, gy - frame * 613, 17);
      var roll = 0.82 + 0.18 * Math.sin((y + t * p.rollSpeed) * Math.PI * 2);
      var v = n * 255 * roll;
      if (hash2(gx, gy + frame, 99) < p.colorNoise) {
        return [v, hash2(gy, gx + frame, 31) * 255 * roll,
          hash2(gx + gy, frame, 57) * 255 * roll];
      }
      return [v, v, v];
    },
    render: function (ctx, w, h, t, params) {
      var p = resolveParams(this, params);
      var cell = Math.max(2, p.grain * 2);
      var cols = Math.ceil(w / cell), rows = Math.ceil(h / cell);
      for (var j = 0; j < rows; j++) {
        for (var i = 0; i < cols; i++) {
          var c = this.sampleColor(i / cols, j / rows, t, p);
          fillRect(ctx, i * cell, j * cell, cell, cell, rgbString(c[0], c[1], c[2]));
        }
      }
      var barY = mod(t * p.rollSpeed, 1.2) * h - h * 0.1;
      fillRect(ctx, 0, barY, w, h * 0.08, 'rgba(255,255,255,0.10)');
    }
  };

  /* ---- 8. 同心圓波紋 ---- */
  SOURCES['radial-rings'] = {
    id: 'radial-rings', name: '同心圓波紋', category: '抽象',
    defaultDuration: 8,
    params: {
      frequency: numParam('波紋密度', 14, 2, 40),
      speed: numParam('擴散速度', 1, 0, 4),
      hue: numParam('色相', 190, 0, 360, 1)
    },
    sampleColor: function (x, y, t, params) {
      var p = resolveParams(this, params);
      var cx = 0.5 + Math.sin(t * 0.4) * 0.08;
      var cy = 0.5 + Math.cos(t * 0.33) * 0.08;
      var dist = Math.hypot(x - cx, (y - cy) * 1.35);
      var wave = Math.sin(dist * p.frequency * Math.PI * 2 - t * p.speed * 5);
      var n = wave * 0.5 + 0.5;
      var fade = clamp(1 - dist * 0.9, 0, 1);
      return hslToRgb(p.hue + n * 70, 0.8, 0.08 + n * 0.42 * fade + 0.1 * fade);
    },
    render: function (ctx, w, h, t, params) {
      var p = resolveParams(this, params);
      fillRect(ctx, 0, 0, w, h, '#04121e');
      var cx = (0.5 + Math.sin(t * 0.4) * 0.08) * w;
      var cy = (0.5 + Math.cos(t * 0.33) * 0.08) * h;
      var maxR = Math.hypot(w, h) * 0.62;
      var count = Math.round(p.frequency * 2.2);
      for (var i = count; i >= 0; i--) {
        var phase = fract(i / count + t * p.speed * 0.18);
        var radius = phase * maxR;
        var col = hslToRgb(p.hue + phase * 70, 0.8, 0.5);
        if (ctxHas(ctx, 'beginPath') && ctxHas(ctx, 'arc') && ctxHas(ctx, 'stroke')) {
          ctx.beginPath();
          ctx.arc(cx, cy, Math.max(1, radius), 0, Math.PI * 2);
          ctx.strokeStyle = rgbString(col[0], col[1], col[2], (1 - phase) * 0.85);
          ctx.lineWidth = 3 + (1 - phase) * 9;
          ctx.stroke();
        }
      }
    }
  };

  /* ---- 9. 矩陣雨（lite） ---- */
  var MATRIX_GLYPHS = 'アイウエオカキクケコサシスセソ0123456789ABCDEF<>/\\|+=*';
  SOURCES['matrix-rain'] = {
    id: 'matrix-rain', name: '矩陣數字雨', category: '效果',
    defaultDuration: 10,
    params: {
      columns: numParam('欄數', 42, 8, 120, 1),
      speed: numParam('下落速度', 1, 0.1, 4),
      hue: numParam('色相', 120, 0, 360, 1)
    },
    columnState: function (col, t, p) {
      var rng = makeRng(col * 31337 + 5);
      var speedMul = 0.5 + rng() * 1.1;
      var length = 6 + Math.floor(rng() * 14);
      var head = mod(rng() * 2 + t * 0.22 * p.speed * speedMul, 1.7) - 0.35;
      return { head: head, length: length, speedMul: speedMul, seed: rng() };
    },
    glyphAt: function (col, row, t) {
      var idx = Math.floor(hash2(col * 17, row * 31 + Math.floor(t * 8), 3) *
        MATRIX_GLYPHS.length);
      return MATRIX_GLYPHS.charAt(clamp(idx, 0, MATRIX_GLYPHS.length - 1));
    },
    sampleColor: function (x, y, t, params) {
      var p = resolveParams(this, params);
      var col = Math.floor(x * p.columns);
      var state = this.columnState(col, t, p);
      var cellH = 1 / 30;
      var behind = (state.head - y) / cellH;
      if (behind < 0 || behind > state.length) return [2, 10, 4];
      var fade = 1 - behind / state.length;
      if (behind < 1) return [210, 255, 220];
      var colRgb = hslToRgb(p.hue, 0.95, 0.12 + fade * 0.42);
      return colRgb;
    },
    render: function (ctx, w, h, t, params) {
      var p = resolveParams(this, params);
      fillRect(ctx, 0, 0, w, h, '#020a04');
      var colW = w / p.columns;
      var rows = 30;
      var rowH = h / rows;
      var fontSize = Math.max(10, Math.min(colW, rowH) * 0.92);
      for (var c = 0; c < p.columns; c++) {
        var state = this.columnState(c, t, p);
        for (var k = 0; k < state.length; k++) {
          var y = state.head - k / rows;
          if (y < -0.05 || y > 1.05) continue;
          var row = Math.floor(y * rows);
          var fade = 1 - k / state.length;
          var col = k === 0 ? [215, 255, 225] :
            hslToRgb(p.hue, 0.95, 0.14 + fade * 0.4);
          fillTextSafe(ctx, this.glyphAt(c, row, t), c * colW + colW / 2,
            y * h, rgbString(col[0], col[1], col[2], 0.25 + fade * 0.75),
            'bold ' + fontSize + 'px monospace', 'center');
        }
      }
    }
  };

  /* ---- 10. 日落漸層 ---- */
  SOURCES['sunset-gradient'] = {
    id: 'sunset-gradient', name: '日落海面', category: '風景',
    defaultDuration: 12,
    params: {
      sunHeight: numParam('太陽高度', 0.42, 0.1, 0.8),
      warmth: numParam('暖色程度', 1, 0, 2),
      clouds: numParam('雲層量', 0.5, 0, 1)
    },
    sampleColor: function (x, y, t, params) {
      var p = resolveParams(this, params);
      var horizon = 0.68;
      var sunX = 0.5 + Math.sin(t * 0.05) * 0.04;
      var sunY = horizon - p.sunHeight * 0.5 + Math.sin(t * 0.08) * 0.012;
      if (y < horizon) {
        var sky = gradientColor([
          [0, [38, 32, 92]],
          [0.45, [148, 62, 120]],
          [0.78, [238, 110, 74]],
          [1, [252, 186, 92]]
        ], clamp(y / horizon, 0, 1));
        var cloud = fbm(x * 5 + t * 0.02, y * 9, 7, 3);
        var cloudMask = smoothstep(0.55, 0.78, cloud) * p.clouds *
          smoothstep(0.05, 0.3, y / horizon);
        sky = mixColor(sky, [70, 40, 88], cloudMask * 0.65);
        var sunDist = Math.hypot(x - sunX, (y - sunY) * 1.5);
        if (sunDist < 0.085) return [255, 236, 180];
        var glow = clamp(1 - sunDist * 3.2, 0, 1);
        sky = mixColor(sky, [255, 170, 80], glow * glow * 0.55 * p.warmth);
        return sky;
      }
      var depth = (y - horizon) / (1 - horizon);
      var sea = gradientColor([
        [0, [236, 128, 80]],
        [0.35, [112, 62, 104]],
        [1, [26, 28, 70]]
      ], depth);
      var ripple = Math.sin(x * 140 + Math.sin(y * 90 + t * 2.2) * 3 + t * 1.5);
      var sunPath = Math.exp(-Math.pow((x - sunX) * 9, 2));
      var sparkle = sunPath * (0.35 + 0.65 * Math.max(0, ripple)) * (1 - depth * 0.6);
      sea = mixColor(sea, [255, 196, 110], clamp(sparkle, 0, 0.9));
      return sea;
    },
    render: function (ctx, w, h, t, params) {
      var p = resolveParams(this, params);
      var horizon = h * 0.68;
      fillRect(ctx, 0, 0, w, horizon, linearGradientSafe(ctx, 0, 0, 0, horizon,
        [[0, '#26205c'], [0.45, '#943e78'], [0.78, '#ee6e4a'], [1, '#fcba5c']],
        '#943e78'));
      var sunX = w * (0.5 + Math.sin(t * 0.05) * 0.04);
      var sunY = horizon - p.sunHeight * h * 0.5;
      fillCircle(ctx, sunX, sunY, h * 0.16, 'rgba(255,170,80,0.28)');
      fillCircle(ctx, sunX, sunY, h * 0.085, '#ffecb4');
      /* 雲帶 */
      for (var i = 0; i < 7; i++) {
        var cy = h * (0.1 + i * 0.075);
        var drift = mod(i * 0.37 + t * 0.008 * (1 + i * 0.2), 1.3) - 0.15;
        fillRect(ctx, drift * w, cy, w * (0.22 + (i % 3) * 0.09), h * 0.018,
          'rgba(70,40,88,' + (0.32 * p.clouds) + ')');
      }
      fillRect(ctx, 0, horizon, w, h - horizon,
        linearGradientSafe(ctx, 0, horizon, 0, h,
          [[0, '#ec8050'], [0.35, '#703e68'], [1, '#1a1c46']], '#703e68'));
      for (var r = 0; r < 42; r++) {
        var yy = horizon + (r / 42) * (h - horizon);
        var width = w * (0.02 + (r / 42) * 0.16);
        var jitter = Math.sin(r * 12.9 + t * 2.4) * w * 0.012;
        fillRect(ctx, sunX - width / 2 + jitter, yy, width, 2,
          'rgba(255,205,120,' + (0.5 - r / 42 * 0.32) + ')');
      }
    }
  };

  /* ---- 11. 網格扭曲 ---- */
  SOURCES['grid-warp'] = {
    id: 'grid-warp', name: '網格扭曲', category: '圖案',
    defaultDuration: 8,
    params: {
      density: numParam('網格密度', 18, 4, 48, 1),
      warp: numParam('扭曲強度', 0.6, 0, 2),
      hue: numParam('色相', 160, 0, 360, 1)
    },
    warped: function (x, y, t, p) {
      var dx = Math.sin(y * 6 + t * 1.4) * 0.035 * p.warp +
        Math.sin((x + y) * 4 - t) * 0.02 * p.warp;
      var dy = Math.cos(x * 6 - t * 1.2) * 0.035 * p.warp;
      var cx = x - 0.5, cy = y - 0.5;
      var bulge = 1 + Math.exp(-(cx * cx + cy * cy) * 7) * 0.35 * p.warp *
        (0.7 + 0.3 * Math.sin(t * 2));
      return { x: 0.5 + (x - 0.5 + dx) * bulge, y: 0.5 + (y - 0.5 + dy) * bulge };
    },
    sampleColor: function (x, y, t, params) {
      var p = resolveParams(this, params);
      var wpt = this.warped(x, y, t, p);
      var gx = Math.abs(fract(wpt.x * p.density) - 0.5);
      var gy = Math.abs(fract(wpt.y * p.density * 0.62) - 0.5);
      var line = smoothstep(0.46, 0.5, Math.max(gx, gy));
      var bg = hslToRgb(p.hue + 160, 0.55, 0.07);
      var fg = hslToRgb(p.hue, 0.9, 0.62);
      return mixColor(bg, fg, line);
    },
    render: function (ctx, w, h, t, params) {
      var p = resolveParams(this, params);
      var bg = hslToRgb(p.hue + 160, 0.55, 0.07);
      fillRect(ctx, 0, 0, w, h, rgbString(bg[0], bg[1], bg[2]));
      var fg = hslToRgb(p.hue, 0.9, 0.62);
      var style = rgbString(fg[0], fg[1], fg[2], 0.85);
      var steps = 40;
      var lines = Math.round(p.density);
      var i, s, pt, prev;
      for (i = 0; i <= lines; i++) {
        prev = null;
        for (s = 0; s <= steps; s++) {
          pt = this.warped(i / lines, s / steps, t, p);
          if (prev) strokeLine(ctx, prev.x * w, prev.y * h, pt.x * w, pt.y * h, style, 1.6);
          prev = pt;
        }
      }
      var rows = Math.round(p.density * 0.62);
      for (i = 0; i <= rows; i++) {
        prev = null;
        for (s = 0; s <= steps; s++) {
          pt = this.warped(s / steps, i / rows, t, p);
          if (prev) strokeLine(ctx, prev.x * w, prev.y * h, pt.x * w, pt.y * h, style, 1.6);
          prev = pt;
        }
      }
    }
  };

  /* ---- 12. 粒子噴泉 ---- */
  SOURCES['particles-fountain'] = {
    id: 'particles-fountain', name: '粒子噴泉', category: '粒子',
    defaultDuration: 8,
    params: {
      particles: numParam('粒子數量', 260, 20, 900, 1),
      spread: numParam('擴散角度', 0.45, 0.05, 1.4),
      hue: numParam('色相', 36, 0, 360, 1),
      gravity: numParam('重力', 1, 0.2, 3)
    },
    particleAt: function (index, t, p) {
      var rng = makeRng(index * 104729 + 11);
      var life = 1.6 + rng() * 1.3;
      var age = mod(t + rng() * life * 7, life);
      var u = age / life;
      var angle = -Math.PI / 2 + (rng() - 0.5) * 2 * p.spread;
      var velocity = 0.62 + rng() * 0.5;
      var x = 0.5 + Math.cos(angle) * velocity * age * 0.62;
      var y = 0.94 + Math.sin(angle) * velocity * age * 0.78 +
        0.5 * p.gravity * age * age * 0.42;
      return {
        x: x, y: y, u: u,
        size: 1.2 + (1 - u) * 3.4,
        alpha: clamp(1 - u * 1.15, 0, 1),
        hue: p.hue + (rng() - 0.5) * 60 + u * 40
      };
    },
    sampleColor: function (x, y, t, params) {
      var p = resolveParams(this, params);
      var bg = gradientColor([[0, [8, 10, 26]], [1, [22, 16, 36]]], y);
      var best = 0, bestHue = p.hue;
      for (var i = 0; i < Math.min(p.particles, 200); i++) {
        var pt = this.particleAt(i, t, p);
        var d = Math.hypot(pt.x - x, (pt.y - y) * 1.5);
        if (d < 0.014) {
          var v = (1 - d / 0.014) * pt.alpha;
          if (v > best) { best = v; bestHue = pt.hue; }
        }
      }
      return mixColor(bg, hslToRgb(bestHue, 0.95, 0.66), clamp(best, 0, 1));
    },
    render: function (ctx, w, h, t, params) {
      var p = resolveParams(this, params);
      fillRect(ctx, 0, 0, w, h, linearGradientSafe(ctx, 0, 0, 0, h,
        [[0, '#080a1a'], [1, '#161024']], '#0c0a1c'));
      fillRect(ctx, 0, h * 0.94, w, h * 0.06, 'rgba(255,255,255,0.06)');
      for (var i = 0; i < p.particles; i++) {
        var pt = this.particleAt(i, t, p);
        if (pt.y > 1.02 || pt.alpha <= 0) continue;
        var col = hslToRgb(pt.hue, 0.95, 0.62);
        fillCircle(ctx, pt.x * w, pt.y * h, pt.size,
          rgbString(col[0], col[1], col[2], pt.alpha));
      }
      fillCircle(ctx, w * 0.5, h * 0.94, Math.min(w, h) * 0.018,
        'rgba(255,230,180,0.9)');
    }
  };

  /* ---- 13. 標題卡 ---- */
  SOURCES['title-card'] = {
    id: 'title-card', name: '標題卡', category: '文字',
    defaultDuration: 5,
    params: {
      title: textParam('主標題', 'WhiskyBoss 影片'),
      subtitle: textParam('副標題', '專業剪輯示範'),
      background: colorParam('背景色', '#101828'),
      accent: colorParam('強調色', '#f5c518'),
      hue: numParam('背景色相', 222, 0, 360, 1)
    },
    sampleColor: function (x, y, t, params) {
      var p = resolveParams(this, params);
      var base = hexToRgb(p.background);
      var accent = hexToRgb(p.accent);
      var diag = clamp((x + y) / 2, 0, 1);
      var col = mixColor(base, hslToRgb(p.hue, 0.55, 0.2), diag * 0.55);
      var barY = 0.585;
      var reveal = clamp(t / 0.9, 0, 1);
      if (Math.abs(y - barY) < 0.006 && x > 0.5 - 0.16 * reveal &&
          x < 0.5 + 0.16 * reveal) {
        return accent;
      }
      var ring = Math.hypot(x - 0.5, (y - 0.5) * 1.4);
      if (Math.abs(ring - 0.42) < 0.004) return mixColor(col, accent, 0.5);
      return col;
    },
    render: function (ctx, w, h, t, params) {
      var p = resolveParams(this, params);
      fillRect(ctx, 0, 0, w, h, linearGradientSafe(ctx, 0, 0, w, h,
        [[0, p.background],
         [1, rgbString.apply(null, hslToRgb(p.hue, 0.55, 0.2))]], p.background));
      var reveal = applyEasing('ease-out-cubic', clamp(t / 0.9, 0, 1));
      var titleAlpha = clamp(t / 0.6, 0, 1);
      var rise = (1 - applyEasing('ease-out-cubic', clamp(t / 0.8, 0, 1))) * h * 0.04;
      fillRect(ctx, w * (0.5 - 0.16 * reveal), h * 0.582, w * 0.32 * reveal,
        Math.max(3, h * 0.008), p.accent);
      var titleSize = Math.round(h * 0.105);
      fillTextSafe(ctx, p.title, w / 2, h * 0.5 + rise,
        'rgba(255,255,255,' + titleAlpha + ')',
        'bold ' + titleSize + 'px sans-serif', 'center');
      var subAlpha = clamp((t - 0.35) / 0.6, 0, 1);
      fillTextSafe(ctx, p.subtitle, w / 2, h * 0.66 + rise * 0.6,
        'rgba(220,228,245,' + subAlpha * 0.92 + ')',
        Math.round(h * 0.042) + 'px sans-serif', 'center');
      if (ctxHas(ctx, 'beginPath') && ctxHas(ctx, 'arc') && ctxHas(ctx, 'stroke')) {
        ctx.beginPath();
        ctx.arc(w / 2, h / 2, Math.min(w, h) * 0.42,
          -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * reveal);
        ctx.strokeStyle = p.accent;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
  };

  /* ---- 14. 彩色條（SMPTE 風格） ---- */
  var COLOR_BARS = [
    [192, 192, 192], [192, 192, 0], [0, 192, 192], [0, 192, 0],
    [192, 0, 192], [192, 0, 0], [0, 0, 192]
  ];
  SOURCES['color-bars'] = {
    id: 'color-bars', name: '彩色條測試圖', category: '測試',
    defaultDuration: 6,
    params: {
      showTone: numParam('顯示 1kHz 提示（1=是）', 1, 0, 1, 1),
      label: textParam('標籤文字', 'WHISKYBOSS 測試圖')
    },
    sampleColor: function (x, y, t, params) {
      resolveParams(this, params);
      if (y < 0.67) {
        var idx = clamp(Math.floor(x * 7), 0, 6);
        return COLOR_BARS[idx].slice();
      }
      if (y < 0.75) {
        var mid = [[0, 0, 128], [24, 24, 24], [128, 0, 128], [24, 24, 24],
          [0, 128, 128], [24, 24, 24], [128, 128, 128]];
        return mid[clamp(Math.floor(x * 7), 0, 6)].slice();
      }
      if (x < 0.2) return [12, 32, 64];
      if (x < 0.36) return [255, 255, 255];
      if (x < 0.52) return [48, 0, 96];
      var steps = [16, 28, 44, 64, 96, 140, 196, 255];
      var si = clamp(Math.floor((x - 0.52) / 0.48 * steps.length), 0, steps.length - 1);
      var v = steps[si];
      return [v, v, v];
    },
    render: function (ctx, w, h, t, params) {
      var p = resolveParams(this, params);
      var i, bw = w / 7;
      for (i = 0; i < 7; i++) {
        var c = COLOR_BARS[i];
        fillRect(ctx, i * bw, 0, bw + 1, h * 0.67, rgbString(c[0], c[1], c[2]));
      }
      var mid = ['#000080', '#181818', '#800080', '#181818', '#008080', '#181818', '#808080'];
      for (i = 0; i < 7; i++) fillRect(ctx, i * bw, h * 0.67, bw + 1, h * 0.08, mid[i]);
      fillRect(ctx, 0, h * 0.75, w * 0.2, h * 0.25, '#0c2040');
      fillRect(ctx, w * 0.2, h * 0.75, w * 0.16, h * 0.25, '#ffffff');
      fillRect(ctx, w * 0.36, h * 0.75, w * 0.16, h * 0.25, '#300060');
      var steps = [16, 28, 44, 64, 96, 140, 196, 255];
      for (i = 0; i < steps.length; i++) {
        fillRect(ctx, w * (0.52 + 0.48 * i / steps.length), h * 0.75,
          w * 0.48 / steps.length + 1, h * 0.25,
          rgbString(steps[i], steps[i], steps[i]));
      }
      fillTextSafe(ctx, p.label, w / 2, h * 0.9, 'rgba(0,0,0,0.72)',
        'bold ' + Math.round(h * 0.045) + 'px sans-serif', 'center');
      if (p.showTone) {
        var blink = fract(t) < 0.5;
        fillCircle(ctx, w * 0.94, h * 0.08, h * 0.022,
          blink ? '#ff4040' : 'rgba(255,64,64,0.25)');
      }
    }
  };

  /* ---- 15. 萬花筒 ---- */
  SOURCES['kaleidoscope'] = {
    id: 'kaleidoscope', name: '萬花筒', category: '抽象',
    defaultDuration: 10,
    params: {
      segments: numParam('對稱段數', 10, 4, 24, 1),
      speed: numParam('速度', 1, 0, 4),
      hue: numParam('色相', 300, 0, 360, 1)
    },
    fold: function (x, y, t, p) {
      var dx = x - 0.5, dy = (y - 0.5) * 1.35;
      var radius = Math.hypot(dx, dy);
      var angle = Math.atan2(dy, dx) + t * 0.12 * p.speed;
      var sector = Math.PI * 2 / p.segments;
      var folded = mod(angle, sector);
      if (folded > sector / 2) folded = sector - folded;
      return {
        x: Math.cos(folded) * radius,
        y: Math.sin(folded) * radius,
        radius: radius,
        angle: folded
      };
    },
    sampleColor: function (x, y, t, params) {
      var p = resolveParams(this, params);
      var f = this.fold(x, y, t, p);
      var n = fbm(f.x * 7 + t * 0.16 * p.speed, f.y * 7 - t * 0.11 * p.speed, 23, 4);
      var rings = 0.5 + 0.5 * Math.sin(f.radius * 34 - t * 2.2 * p.speed + n * 7);
      var value = clamp(n * 0.72 + rings * 0.38, 0, 1);
      return hslToRgb(p.hue + value * 150 + f.radius * 60, 0.88,
        0.1 + value * 0.5);
    },
    render: function (ctx, w, h, t, params) {
      var p = resolveParams(this, params);
      var cols = 64, rows = 36;
      var cw = w / cols, ch = h / rows;
      for (var j = 0; j < rows; j++) {
        for (var i = 0; i < cols; i++) {
          var c = this.sampleColor((i + 0.5) / cols, (j + 0.5) / rows, t, p);
          fillRect(ctx, i * cw, j * ch, cw + 1, ch + 1, rgbString(c[0], c[1], c[2]));
        }
      }
    }
  };

  /* ---- 16. 極光 ---- */
  SOURCES['aurora'] = {
    id: 'aurora', name: '極光夜空', category: '風景',
    defaultDuration: 14,
    params: {
      intensity: numParam('極光強度', 1, 0, 2),
      hue: numParam('極光色相', 140, 60, 300, 1),
      speed: numParam('飄動速度', 1, 0, 3)
    },
    curtain: function (x, t, p, layer) {
      return 0.3 + layer * 0.09 +
        Math.sin(x * 5.2 + t * 0.35 * p.speed + layer * 1.9) * 0.055 +
        Math.sin(x * 11.7 - t * 0.22 * p.speed + layer) * 0.025;
    },
    sampleColor: function (x, y, t, params) {
      var p = resolveParams(this, params);
      var col = gradientColor([[0, [3, 6, 22]], [0.7, [8, 18, 40]], [1, [14, 26, 48]]], y);
      var star = hash2(Math.floor(x * 240), Math.floor(y * 140), 5);
      if (star > 0.997 && y < 0.8) col = mixColor(col, [255, 255, 255], 0.85);
      for (var layer = 0; layer < 3; layer++) {
        var edge = this.curtain(x, t, p, layer);
        var below = y - edge;
        if (below > 0 && below < 0.34) {
          var rays = 0.55 + 0.45 * Math.sin(x * 90 + layer * 7 +
            Math.sin(x * 13 + t * p.speed) * 2.4);
          var fall = Math.exp(-below * (7 - layer * 1.4));
          var glow = fall * rays * p.intensity * (0.75 - layer * 0.16);
          var auroraCol = hslToRgb(p.hue + layer * 42 + below * 120, 0.92, 0.58);
          col = mixColor(col, auroraCol, clamp(glow, 0, 0.92));
        }
      }
      if (y > 0.86) {
        var ridge = 0.86 + Math.sin(x * 9.3) * 0.018 + Math.sin(x * 23.7) * 0.008;
        if (y > ridge) col = mixColor(col, [6, 12, 24], 0.88);
      }
      return col;
    },
    render: function (ctx, w, h, t, params) {
      var p = resolveParams(this, params);
      fillRect(ctx, 0, 0, w, h, linearGradientSafe(ctx, 0, 0, 0, h,
        [[0, '#030616'], [0.7, '#081228'], [1, '#0e1a30']], '#060e20'));
      var rng = makeRng(99);
      for (var i = 0; i < 180; i++) {
        var sx = rng() * w, sy = rng() * h * 0.8;
        fillCircle(ctx, sx, sy, 0.8 + rng() * 1.3,
          'rgba(255,255,255,' + (0.35 + rng() * 0.6) + ')');
      }
      for (var layer = 2; layer >= 0; layer--) {
        var steps = 56;
        for (var s = 0; s < steps; s++) {
          var x = s / steps;
          var edge = this.curtain(x, t, p, layer);
          var col = hslToRgb(p.hue + layer * 42, 0.92, 0.58);
          var grad = linearGradientSafe(ctx, 0, edge * h, 0, (edge + 0.34) * h,
            [[0, rgbString(col[0], col[1], col[2], 0.5 * p.intensity)],
             [1, rgbString(col[0], col[1], col[2], 0)]],
            rgbString(col[0], col[1], col[2], 0.3));
          fillRect(ctx, x * w, edge * h, w / steps + 1, h * 0.34, grad);
        }
      }
      fillRect(ctx, 0, h * 0.88, w, h * 0.12, '#060c18');
    }
  };

  /* ---- 17. 曼德博集合（輕量） ---- */
  SOURCES['mandelbrot-lite'] = {
    id: 'mandelbrot-lite', name: '曼德博碎形', category: '數學',
    defaultDuration: 12,
    params: {
      zoomSpeed: numParam('縮放速度', 0.32, 0, 1.5),
      iterations: numParam('迭代次數', 42, 12, 120, 1),
      hue: numParam('色相', 24, 0, 360, 1)
    },
    escape: function (cx, cy, maxIter) {
      var zx = 0, zy = 0, i = 0;
      while (zx * zx + zy * zy <= 4 && i < maxIter) {
        var nextX = zx * zx - zy * zy + cx;
        zy = 2 * zx * zy + cy;
        zx = nextX;
        i += 1;
      }
      if (i >= maxIter) return -1;
      var logZn = Math.log(zx * zx + zy * zy) / 2;
      var nu = Math.log(logZn / Math.LN2) / Math.LN2;
      return i + 1 - nu;
    },
    sampleColor: function (x, y, t, params) {
      var p = resolveParams(this, params);
      var zoom = Math.exp(-mod(t * p.zoomSpeed, 5.2));
      var scale = 3.1 * zoom;
      var cx = -0.743643887 + (x - 0.5) * scale;
      var cy = 0.131825904 + (y - 0.5) * scale * 0.62;
      var esc = this.escape(cx, cy, Math.round(p.iterations));
      if (esc < 0) return [4, 4, 10];
      var n = fract(esc / 18);
      return hslToRgb(p.hue + n * 290, 0.85, 0.16 + 0.5 * Math.pow(n, 0.65));
    },
    render: function (ctx, w, h, t, params) {
      var p = resolveParams(this, params);
      var cols = 80, rows = 45;
      var cw = w / cols, ch = h / rows;
      for (var j = 0; j < rows; j++) {
        for (var i = 0; i < cols; i++) {
          var c = this.sampleColor((i + 0.5) / cols, (j + 0.5) / rows, t, p);
          fillRect(ctx, i * cw, j * ch, cw + 1, ch + 1, rgbString(c[0], c[1], c[2]));
        }
      }
    }
  };

  /* ---- 18. 熔岩燈 ---- */
  SOURCES['lava-lamp'] = {
    id: 'lava-lamp', name: '熔岩燈', category: '抽象',
    defaultDuration: 12,
    params: {
      blobs: numParam('熔岩球數量', 8, 3, 20, 1),
      hue: numParam('色相', 18, 0, 360, 1),
      speed: numParam('流動速度', 1, 0, 3)
    },
    blobAt: function (index, t, p) {
      var rng = makeRng(index * 27183 + 3);
      var baseX = 0.18 + rng() * 0.64;
      var period = 7 + rng() * 6;
      var phase = rng();
      var u = 0.5 - 0.5 * Math.cos((t * p.speed / period + phase) * Math.PI * 2);
      return {
        x: baseX + Math.sin(t * 0.3 * p.speed + index * 2.1) * 0.045,
        y: 0.88 - u * 0.72,
        radius: 0.07 + rng() * 0.085,
        stretch: 1 + Math.sin(u * Math.PI) * 0.35
      };
    },
    sampleColor: function (x, y, t, params) {
      var p = resolveParams(this, params);
      var field = 0;
      for (var i = 0; i < p.blobs; i++) {
        var b = this.blobAt(i, t, p);
        var dx = x - b.x, dy = (y - b.y) / b.stretch;
        var d2 = dx * dx + dy * dy;
        field += (b.radius * b.radius) / (d2 + 0.0006);
      }
      var bg = gradientColor([[0, [24, 8, 34]], [1, [52, 12, 30]]], y);
      var inside = smoothstep(0.82, 1.12, field);
      var hot = hslToRgb(p.hue + clamp(field - 1, 0, 1.6) * 26, 0.95,
        0.34 + clamp(field - 0.8, 0, 1.4) * 0.2);
      return mixColor(bg, hot, inside);
    },
    render: function (ctx, w, h, t, params) {
      var p = resolveParams(this, params);
      var cols = 64, rows = 36;
      var cw = w / cols, ch = h / rows;
      for (var j = 0; j < rows; j++) {
        for (var i = 0; i < cols; i++) {
          var c = this.sampleColor((i + 0.5) / cols, (j + 0.5) / rows, t, p);
          fillRect(ctx, i * cw, j * ch, cw + 1, ch + 1, rgbString(c[0], c[1], c[2]));
        }
      }
    }
  };

  function getSource(sourceId) { return SOURCES[sourceId] || null; }
  function listSources() {
    return Object.keys(SOURCES).map(function (k) {
      var s = SOURCES[k];
      return {
        id: s.id, name: s.name, category: s.category,
        defaultDuration: s.defaultDuration,
        params: deepClone(s.params)
      };
    });
  }
  function sourceCategories() {
    var seen = {};
    Object.keys(SOURCES).forEach(function (k) { seen[SOURCES[k].category] = true; });
    return Object.keys(seen);
  }
  function renderSource(ctx, sourceId, w, h, t, params) {
    var source = getSource(sourceId);
    if (!source || !ctx) return false;
    try {
      source.render(ctx, Math.max(1, w), Math.max(1, h), Math.max(0, num(t, 0)), params || {});
      return true;
    } catch (e) {
      return false;
    }
  }
  function sampleSourceColor(sourceId, x, y, t, params) {
    var source = getSource(sourceId);
    if (!source || typeof source.sampleColor !== 'function') return null;
    var c = source.sampleColor(clamp(x, 0, 1), clamp(y, 0, 1), Math.max(0, num(t, 0)), params || {});
    return [clamp255(c[0]), clamp255(c[1]), clamp255(c[2])];
  }
  /* 由來源取樣建立色票（供 UI 色彩分析） */
  function sourcePalette(sourceId, t, params, count) {
    var n = clamp(Math.round(num(count, 6)), 2, 16);
    var palette = [];
    var buckets = {};
    for (var j = 0; j < 12; j++) {
      for (var i = 0; i < 20; i++) {
        var c = sampleSourceColor(sourceId, i / 19, j / 11, t, params);
        if (!c) return palette;
        var key = Math.round(c[0] / 42) + '-' + Math.round(c[1] / 42) + '-' +
          Math.round(c[2] / 42);
        if (!buckets[key]) buckets[key] = { color: c, count: 0 };
        buckets[key].count += 1;
      }
    }
    var sorted = Object.keys(buckets).map(function (k) { return buckets[k]; })
      .sort(function (a, b) { return b.count - a.count; });
    for (var m = 0; m < Math.min(n, sorted.length); m++) {
      var col = sorted[m].color;
      palette.push({ hex: rgbToHex(col[0], col[1], col[2]), rgb: col, weight: sorted[m].count });
    }
    return palette;
  }

  /* ================================================================
   * 7. 音訊來源（資料描述 + 純函數 frequencyAt / amplitudeAt）
   * frequencyAt(t, params) 回傳 Hz 數字或 Hz 陣列（和弦）。
   * sampleAt(t, params) 回傳 -1..1 的 PCM 取樣（純合成，可離線混音）。
   * ================================================================ */
  function midiToFreq(midi) { return 440 * Math.pow(2, (midi - 69) / 12); }
  function freqToMidi(freq) { return 69 + 12 * Math.log2(Math.max(1, freq) / 440); }
  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  function midiName(midi) {
    return NOTE_NAMES[mod(Math.round(midi), 12)] + (Math.floor(midi / 12) - 1);
  }
  function waveSample(waveform, phase) {
    var p = fract(phase);
    switch (waveform) {
      case 'square': return p < 0.5 ? 0.72 : -0.72;
      case 'sawtooth': return 2 * p - 1;
      case 'triangle': return p < 0.5 ? 4 * p - 1 : 3 - 4 * p;
      case 'sine':
      default: return Math.sin(p * Math.PI * 2);
    }
  }
  function adsrEnvelope(t, duration, attack, decay, sustain, release) {
    if (t < 0 || t > duration) return 0;
    if (t < attack) return attack > 0 ? t / attack : 1;
    if (t < attack + decay) {
      var d = decay > 0 ? (t - attack) / decay : 1;
      return 1 - (1 - sustain) * d;
    }
    var releaseStart = duration - release;
    if (t > releaseStart) {
      var r = release > 0 ? (t - releaseStart) / release : 1;
      return sustain * (1 - clamp(r, 0, 1));
    }
    return sustain;
  }

  var AUDIO_SOURCES = {
    'sine-sweep': {
      id: 'sine-sweep', name: '正弦掃頻', category: '測試音',
      defaultDuration: 6, waveform: 'sine',
      params: {
        startFreq: numParam('起始頻率 Hz', 110, 20, 8000, 1),
        endFreq: numParam('結束頻率 Hz', 1760, 20, 16000, 1),
        duration: numParam('掃頻時長（秒）', 6, 0.5, 60),
        volume: numParam('音量', 0.6, 0, 1)
      },
      frequencyAt: function (t, params) {
        var p = resolveParams(this, params);
        var u = clamp(t / p.duration, 0, 1);
        /* 對數掃頻（聽覺均勻） */
        return p.startFreq * Math.pow(p.endFreq / p.startFreq, u);
      },
      amplitudeAt: function (t, params) {
        var p = resolveParams(this, params);
        return p.volume * adsrEnvelope(t, p.duration, 0.05, 0.1, 0.9, 0.25);
      },
      phaseAt: function (t, params) {
        /* 對數掃頻的相位積分解析解 */
        var p = resolveParams(this, params);
        var ratio = p.endFreq / p.startFreq;
        var k = Math.log(ratio) / p.duration;
        if (Math.abs(k) < 1e-9) return p.startFreq * t;
        return p.startFreq * (Math.exp(k * Math.min(t, p.duration)) - 1) / k;
      },
      sampleAt: function (t, params) {
        return Math.sin(this.phaseAt(t, params) * Math.PI * 2) *
          this.amplitudeAt(t, params);
      }
    },
    'chord-pad': {
      id: 'chord-pad', name: '和弦鋪底', category: '音樂',
      defaultDuration: 12, waveform: 'triangle',
      params: {
        rootMidi: numParam('根音（MIDI）', 57, 24, 96, 1),
        chord: textParam('和弦類型', 'minor7'),
        duration: numParam('時長（秒）', 12, 1, 120),
        volume: numParam('音量', 0.5, 0, 1),
        detune: numParam('失諧量（音分）', 6, 0, 50, 1)
      },
      intervals: function (params) {
        var p = resolveParams(this, params);
        var table = {
          'major': [0, 4, 7], 'minor': [0, 3, 7],
          'major7': [0, 4, 7, 11], 'minor7': [0, 3, 7, 10],
          'dom7': [0, 4, 7, 10], 'sus4': [0, 5, 7],
          'dim': [0, 3, 6], 'aug': [0, 4, 8],
          'add9': [0, 4, 7, 14], 'power': [0, 7, 12]
        };
        return table[p.chord] || table.minor7;
      },
      frequencyAt: function (t, params) {
        var p = resolveParams(this, params);
        var drift = Math.sin(t * 0.23) * 2; /* 緩慢音分漂移 */
        return this.intervals(p).map(function (iv) {
          return midiToFreq(p.rootMidi + iv) * Math.pow(2, drift / 1200);
        });
      },
      amplitudeAt: function (t, params) {
        var p = resolveParams(this, params);
        var swell = 0.82 + 0.18 * Math.sin(t * 0.5);
        return p.volume * swell *
          adsrEnvelope(t, p.duration, Math.min(1.6, p.duration * 0.25),
            0.6, 0.85, Math.min(2, p.duration * 0.3));
      },
      sampleAt: function (t, params) {
        var p = resolveParams(this, params);
        var freqs = this.frequencyAt(t, p);
        var sum = 0;
        for (var i = 0; i < freqs.length; i++) {
          sum += waveSample('triangle', freqs[i] * t);
          sum += 0.55 * waveSample('sine',
            freqs[i] * Math.pow(2, p.detune / 1200) * t);
          sum += 0.28 * waveSample('sine', freqs[i] * 2 * t);
        }
        return (sum / (freqs.length * 1.83)) * this.amplitudeAt(t, p);
      }
    },
    'noise': {
      id: 'noise', name: '噪聲', category: '效果',
      defaultDuration: 6, waveform: 'noise',
      params: {
        color: textParam('噪聲顏色 white/pink/brown', 'pink'),
        duration: numParam('時長（秒）', 6, 0.5, 120),
        volume: numParam('音量', 0.45, 0, 1),
        seed: numParam('隨機種子', 3, 0, 9999, 1)
      },
      frequencyAt: function () { return 0; }, /* 寬頻，無主頻 */
      amplitudeAt: function (t, params) {
        var p = resolveParams(this, params);
        return p.volume * adsrEnvelope(t, p.duration, 0.08, 0.15, 0.9, 0.3);
      },
      whiteAt: function (index, seed) {
        return hash2(index, seed * 131, 71) * 2 - 1;
      },
      sampleAt: function (t, params) {
        var p = resolveParams(this, params);
        var index = Math.floor(t * 44100);
        var value;
        if (p.color === 'white') {
          value = this.whiteAt(index, p.seed);
        } else if (p.color === 'brown') {
          /* 以移動平均近似布朗噪聲（無狀態、可重現） */
          var sumB = 0;
          for (var i = 0; i < 64; i++) sumB += this.whiteAt(index - i, p.seed);
          value = clamp(sumB / 64 * 2.6, -1, 1);
        } else {
          var sumP = 0;
          var taps = [1, 2, 4, 8, 16, 32];
          for (var j = 0; j < taps.length; j++) {
            sumP += this.whiteAt(Math.floor(index / taps[j]), p.seed + j) / (j + 1);
          }
          value = clamp(sumP / 2.45, -1, 1);
        }
        return value * this.amplitudeAt(t, p);
      }
    },
    'arpeggio': {
      id: 'arpeggio', name: '琶音', category: '音樂',
      defaultDuration: 10, waveform: 'triangle',
      params: {
        rootMidi: numParam('根音（MIDI）', 60, 24, 96, 1),
        bpm: numParam('速度 BPM', 112, 40, 240, 1),
        pattern: textParam('音型 major/minor/penta', 'penta'),
        volume: numParam('音量', 0.55, 0, 1),
        duration: numParam('時長（秒）', 10, 1, 120)
      },
      scaleNotes: function (params) {
        var p = resolveParams(this, params);
        var table = {
          'major': [0, 4, 7, 12, 16, 19, 24],
          'minor': [0, 3, 7, 12, 15, 19, 24],
          'penta': [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24]
        };
        var base = table[p.pattern] || table.penta;
        var up = base.slice();
        var down = base.slice(0, -1).reverse();
        return up.concat(down);
      },
      noteAt: function (t, params) {
        var p = resolveParams(this, params);
        var stepDur = 60 / p.bpm / 2; /* 八分音符 */
        var step = Math.floor(t / stepDur);
        var notes = this.scaleNotes(p);
        var midi = p.rootMidi + notes[mod(step, notes.length)];
        return { midi: midi, step: step, stepTime: t - step * stepDur, stepDur: stepDur };
      },
      frequencyAt: function (t, params) {
        return midiToFreq(this.noteAt(t, params).midi);
      },
      amplitudeAt: function (t, params) {
        var p = resolveParams(this, params);
        var note = this.noteAt(t, p);
        return p.volume * adsrEnvelope(note.stepTime, note.stepDur * 1.8,
          0.008, note.stepDur * 0.7, 0.35, note.stepDur * 0.5) *
          adsrEnvelope(t, p.duration, 0.05, 0.1, 0.95, 0.4);
      },
      sampleAt: function (t, params) {
        var freq = this.frequencyAt(t, params);
        var tone = waveSample('triangle', freq * t) * 0.8 +
          waveSample('sine', freq * 2 * t) * 0.25;
        return tone * this.amplitudeAt(t, params);
      }
    },
    'bass-pulse': {
      id: 'bass-pulse', name: '低音脈衝', category: '音樂',
      defaultDuration: 10, waveform: 'sine',
      params: {
        rootMidi: numParam('根音（MIDI）', 36, 18, 72, 1),
        bpm: numParam('速度 BPM', 100, 40, 240, 1),
        volume: numParam('音量', 0.7, 0, 1),
        duration: numParam('時長（秒）', 10, 1, 120)
      },
      frequencyAt: function (t, params) {
        var p = resolveParams(this, params);
        var beat = Math.floor(t / (60 / p.bpm));
        var progression = [0, 0, 7, 5, 0, 0, 10, 7];
        return midiToFreq(p.rootMidi + progression[mod(beat, progression.length)]);
      },
      amplitudeAt: function (t, params) {
        var p = resolveParams(this, params);
        var beatDur = 60 / p.bpm;
        var local = mod(t, beatDur);
        return p.volume * Math.exp(-local * 6.5) *
          adsrEnvelope(t, p.duration, 0.02, 0.1, 0.95, 0.35);
      },
      sampleAt: function (t, params) {
        var freq = this.frequencyAt(t, params);
        var body = Math.sin(freq * t * Math.PI * 2) +
          0.35 * Math.sin(freq * 2 * t * Math.PI * 2);
        return (body / 1.35) * this.amplitudeAt(t, params);
      }
    },
    'tone-1k': {
      id: 'tone-1k', name: '1kHz 測試音', category: '測試音',
      defaultDuration: 5, waveform: 'sine',
      params: {
        frequency: numParam('頻率 Hz', 1000, 20, 16000, 1),
        duration: numParam('時長（秒）', 5, 0.5, 120),
        volume: numParam('音量', 0.4, 0, 1)
      },
      frequencyAt: function (t, params) {
        return resolveParams(this, params).frequency;
      },
      amplitudeAt: function (t, params) {
        var p = resolveParams(this, params);
        return p.volume * adsrEnvelope(t, p.duration, 0.02, 0.05, 0.95, 0.12);
      },
      sampleAt: function (t, params) {
        return Math.sin(this.frequencyAt(t, params) * t * Math.PI * 2) *
          this.amplitudeAt(t, params);
      }
    }
  };
  function getAudioSource(id) { return AUDIO_SOURCES[id] || null; }
  function listAudioSources() {
    return Object.keys(AUDIO_SOURCES).map(function (k) {
      var s = AUDIO_SOURCES[k];
      return {
        id: s.id, name: s.name, category: s.category,
        defaultDuration: s.defaultDuration, waveform: s.waveform,
        params: deepClone(s.params)
      };
    });
  }
  function audioFrequencyAt(sourceId, t, params) {
    var s = getAudioSource(sourceId);
    if (!s) return null;
    return s.frequencyAt(Math.max(0, num(t, 0)), params || {});
  }
  function audioSampleAt(sourceId, t, params) {
    var s = getAudioSource(sourceId);
    if (!s) return 0;
    return clamp(s.sampleAt(Math.max(0, num(t, 0)), params || {}), -1, 1);
  }

  /* 時間 t 正在發聲的音訊層 */
  function audioLayersAt(project, t) {
    var layers = [];
    if (!project) return layers;
    project.tracks.forEach(function (track, trackIdx) {
      if (track.type !== 'audio' || track.muted) return;
      track.clips.forEach(function (clip) {
        if (t < clip.start || t >= clipEnd(clip)) return;
        var sourceTime = clipSourceTime(clip, t);
        var fade = evaluateTransition(clip, t).opacityMul;
        layers.push({
          clipId: clip.id,
          trackId: track.id,
          trackIndex: trackIdx,
          sourceId: clip.sourceId,
          sourceTime: sourceTime,
          volume: clamp(num(clip.volume, 1) * num(track.volume, 1) * fade, 0, 2),
          frequency: clip.sourceId ? audioFrequencyAt(clip.sourceId, sourceTime, clip.params) : null
        });
      });
    });
    return layers;
  }
  /* 離線混音：把整個專案音訊軌合成 PCM（Float32Array，單聲道）。
   * 長度上限保護：最多 10 分鐘 / 44.1kHz。 */
  function renderAudioSamples(project, opts) {
    opts = opts || {};
    var sampleRate = clamp(Math.round(num(opts.sampleRate, 44100)), 8000, 96000);
    var duration = clamp(num(opts.duration, projectDuration(project)), 0, 600);
    var total = Math.floor(duration * sampleRate);
    var samples = new Float32Array(total);
    if (!project || total === 0) return { samples: samples, sampleRate: sampleRate, duration: duration };
    var audioClips = [];
    project.tracks.forEach(function (track) {
      if (track.type !== 'audio' || track.muted) return;
      track.clips.forEach(function (clip) {
        var source = getAudioSource(clip.sourceId);
        if (source) {
          audioClips.push({
            clip: clip,
            trackVolume: num(track.volume, 1),
            params: resolveParams(source, clip.params || {})
          });
        }
      });
    });
    audioClips.forEach(function (entry) {
      var clip = entry.clip;
      var startSample = Math.max(0, Math.floor(clip.start * sampleRate));
      var endSample = Math.min(total, Math.ceil(clipEnd(clip) * sampleRate));
      for (var i = startSample; i < endSample; i++) {
        var t = i / sampleRate;
        var sourceTime = clipSourceTime(clip, t);
        var fade = evaluateTransition(clip, t).opacityMul;
        var value = audioSampleAt(clip.sourceId, sourceTime, entry.params);
        samples[i] += value * num(clip.volume, 1) * entry.trackVolume * fade;
      }
    });
    /* 軟限幅，避免削波 */
    var peak = 0;
    for (var j = 0; j < total; j++) peak = Math.max(peak, Math.abs(samples[j]));
    if (peak > 0.98) {
      var gain = 0.98 / peak;
      for (var k = 0; k < total; k++) samples[k] *= gain;
    }
    return { samples: samples, sampleRate: sampleRate, duration: duration, peak: peak };
  }
  /* WAV（16-bit PCM）編碼 -> Uint8Array */
  function encodeWAV(samples, sampleRate) {
    var sr = Math.round(num(sampleRate, 44100));
    var n = samples ? samples.length : 0;
    var buffer = new ArrayBuffer(44 + n * 2);
    var view = new DataView(buffer);
    function writeString(offset, text) {
      for (var i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    }
    writeString(0, 'RIFF');
    view.setUint32(4, 36 + n * 2, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);          /* PCM */
    view.setUint16(22, 1, true);          /* mono */
    view.setUint32(24, sr, true);
    view.setUint32(28, sr * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, n * 2, true);
    for (var i = 0; i < n; i++) {
      var v = clamp(samples[i], -1, 1);
      view.setInt16(44 + i * 2, Math.round(v * 32767), true);
    }
    return new Uint8Array(buffer);
  }
  function waveformPeaks(samples, buckets) {
    var n = clamp(Math.round(num(buckets, 120)), 1, 4000);
    var peaks = [];
    if (!samples || !samples.length) return peaks;
    var per = samples.length / n;
    for (var i = 0; i < n; i++) {
      var start = Math.floor(i * per);
      var end = Math.min(samples.length, Math.floor((i + 1) * per));
      var min = 0, max = 0, sumSq = 0;
      for (var j = start; j < end; j++) {
        if (samples[j] < min) min = samples[j];
        if (samples[j] > max) max = samples[j];
        sumSq += samples[j] * samples[j];
      }
      peaks.push({
        min: round(min, 4), max: round(max, 4),
        rms: round(Math.sqrt(sumSq / Math.max(1, end - start)), 4)
      });
    }
    return peaks;
  }
  function loudnessEstimate(samples) {
    if (!samples || !samples.length) return { peakDb: -Infinity, rmsDb: -Infinity };
    var peak = 0, sumSq = 0;
    for (var i = 0; i < samples.length; i++) {
      peak = Math.max(peak, Math.abs(samples[i]));
      sumSq += samples[i] * samples[i];
    }
    var rms = Math.sqrt(sumSq / samples.length);
    return {
      peak: round(peak, 4),
      rms: round(rms, 4),
      peakDb: peak > 0 ? round(20 * Math.log10(peak), 2) : -Infinity,
      rmsDb: rms > 0 ? round(20 * Math.log10(rms), 2) : -Infinity,
      note: '示意估計，非廣播響度標準'
    };
  }

  /* ================================================================
   * 8. 影格評估（evaluateFrame）與畫布渲染
   * ================================================================ */
  function clipsAt(project, t) {
    var out = [];
    if (!project || !isNum(t)) return out;
    project.tracks.forEach(function (track, trackIdx) {
      track.clips.forEach(function (clip) {
        if (t >= clip.start && t < clipEnd(clip)) {
          out.push({ clip: clip, track: track, trackIndex: trackIdx });
        }
      });
    });
    return out;
  }
  function evaluateClip(clip, track, trackIdx, t) {
    var local = t - clip.start;
    var baseOpacity = hasKeyframes(clip, 'opacity')
      ? sampleKeyframes(clip.keyframes.opacity, local, clip.opacity)
      : clip.opacity;
    var transform = {
      x: hasKeyframes(clip, 'x')
        ? sampleKeyframes(clip.keyframes.x, local, clip.transform.x) : clip.transform.x,
      y: hasKeyframes(clip, 'y')
        ? sampleKeyframes(clip.keyframes.y, local, clip.transform.y) : clip.transform.y,
      scale: hasKeyframes(clip, 'scale')
        ? sampleKeyframes(clip.keyframes.scale, local, clip.transform.scale)
        : clip.transform.scale,
      rotation: hasKeyframes(clip, 'rotation')
        ? sampleKeyframes(clip.keyframes.rotation, local, clip.transform.rotation)
        : clip.transform.rotation
    };
    var tr = evaluateTransition(clip, t);
    transform.x += tr.offsetX;
    transform.y += tr.offsetY;
    transform.scale *= tr.scaleMul;
    transform.rotation += tr.rotationAdd;
    return {
      clipId: clip.id,
      trackId: track.id,
      trackIndex: trackIdx,
      trackType: track.type,
      name: clip.name,
      sourceId: clip.sourceId,
      sourceTime: clipSourceTime(clip, t),
      localTime: local,
      progress: clipDuration(clip) > 0 ? local / clipDuration(clip) : 0,
      opacity: clamp(baseOpacity * tr.opacityMul, 0, 1),
      transform: transform,
      filterId: clip.filterId,
      filterAmount: clip.filterAmount,
      filterCss: filterCss(clip.filterId, clip.filterAmount),
      text: clip.text,
      textStyle: deepClone(clip.textStyle),
      params: deepClone(clip.params || {}),
      clipReveal: tr.clipReveal,
      volume: clip.volume
    };
  }
  /* evaluateFrame：回傳由底至頂排序的可見圖層（影片+文字軌） */
  function evaluateFrame(project, t) {
    var layers = [];
    if (!project || !isNum(t)) return layers;
    project.tracks.forEach(function (track, trackIdx) {
      if (track.type === 'audio' || track.visible === false) return;
      track.clips.forEach(function (clip) {
        if (t < clip.start || t >= clipEnd(clip)) return;
        var layer = evaluateClip(clip, track, trackIdx, t);
        if (layer.opacity > 0.0005 || layer.clipReveal > 0) layers.push(layer);
      });
    });
    layers.sort(function (a, b) { return a.trackIndex - b.trackIndex; });
    return layers;
  }
  function frameAtTime(project, frameIndex) {
    var fps = project ? clamp(num(project.fps, 30), 1, 240) : 30;
    return Math.max(0, num(frameIndex, 0)) / fps;
  }
  function timeToFrame(project, t) {
    var fps = project ? clamp(num(project.fps, 30), 1, 240) : 30;
    return Math.round(Math.max(0, num(t, 0)) * fps);
  }
  function totalFrames(project) {
    return Math.ceil(projectDuration(project) *
      clamp(num(project && project.fps, 30), 1, 240));
  }

  /* 把一影格畫到 canvas ctx（guarded；stub ctx 不崩潰） */
  function renderFrame(ctx, project, t, width, height) {
    if (!ctx || !project) return { ok: false, reason: '缺少 ctx 或專案' };
    var w = Math.max(1, num(width, project.width));
    var h = Math.max(1, num(height, project.height));
    try {
      fillRect(ctx, 0, 0, w, h, project.background || '#000000');
      var layers = evaluateFrame(project, t);
      layers.forEach(function (layer) {
        renderLayer(ctx, layer, w, h);
      });
      return { ok: true, layers: layers.length };
    } catch (e) {
      return { ok: false, reason: String(e && e.message || e) };
    }
  }
  function renderLayer(ctx, layer, w, h) {
    var canTransform = ctxHas(ctx, 'save') && ctxHas(ctx, 'restore') &&
      ctxHas(ctx, 'translate') && ctxHas(ctx, 'scale') && ctxHas(ctx, 'rotate');
    if (canTransform) {
      ctx.save();
      ctx.translate(w / 2 + layer.transform.x * w, h / 2 + layer.transform.y * h);
      ctx.rotate(layer.transform.rotation * Math.PI / 180);
      ctx.scale(layer.transform.scale, layer.transform.scale);
      ctx.translate(-w / 2, -h / 2);
    }
    var prevAlpha = ctx.globalAlpha;
    var prevFilter = ctx.filter;
    try {
      ctx.globalAlpha = clamp(layer.opacity, 0, 1);
      if (layer.filterCss && layer.filterCss !== 'none') {
        try { ctx.filter = layer.filterCss; } catch (e) { /* 舊瀏覽器忽略 */ }
      }
      if (layer.clipReveal < 1 && ctxHas(ctx, 'beginPath') &&
          ctxHas(ctx, 'rect') && ctxHas(ctx, 'clip')) {
        ctx.beginPath();
        ctx.rect(0, 0, w * layer.clipReveal, h);
        ctx.clip();
      }
      if (layer.sourceId && getSource(layer.sourceId)) {
        renderSource(ctx, layer.sourceId, w, h, layer.sourceTime, layer.params);
      } else if (layer.trackType === 'text' || layer.text) {
        renderTextLayer(ctx, layer, w, h);
      } else {
        fillRect(ctx, 0, 0, w, h, '#1a1a24');
        fillTextSafe(ctx, layer.name || '片段', w / 2, h / 2,
          'rgba(255,255,255,0.75)', Math.round(h * 0.05) + 'px sans-serif', 'center');
      }
      if (layer.text && layer.sourceId && getSource(layer.sourceId)) {
        renderTextLayer(ctx, layer, w, h);
      }
      if (layer.filterId === 'vignette') {
        var strength = clamp(layer.filterAmount, 0, 2);
        var grad = radialGradientSafe(ctx, w / 2, h / 2,
          Math.min(w, h) * 0.36, Math.max(w, h) * 0.72,
          [[0, 'rgba(0,0,0,0)'],
           [1, 'rgba(0,0,0,' + clamp(0.62 * strength, 0, 0.95) + ')']],
          'rgba(0,0,0,0)');
        fillRect(ctx, 0, 0, w, h, grad);
      }
      if (layer.filterId === 'glitch-lite') {
        var offset = FILTERS['glitch-lite'].channelOffset(layer.sourceTime,
          layer.filterAmount);
        if (offset !== 0) {
          fillRect(ctx, offset, h * 0.32, w, h * 0.045, 'rgba(255,0,80,0.20)');
          fillRect(ctx, -offset, h * 0.58, w, h * 0.035, 'rgba(0,220,255,0.20)');
        }
      }
    } finally {
      ctx.globalAlpha = prevAlpha == null ? 1 : prevAlpha;
      try { ctx.filter = prevFilter || 'none'; } catch (e) { /* ignore */ }
      if (canTransform) ctx.restore();
    }
  }
  function renderTextLayer(ctx, layer, w, h) {
    var style = layer.textStyle || normalizeTextStyle(null);
    var lines = String(layer.text || '').split('\n');
    var scale = h / 1080;
    var fontSize = Math.max(10, style.fontSize * scale);
    var lineHeight = fontSize * style.lineHeight;
    var totalHeight = lineHeight * lines.length;
    var startY = h / 2 - totalHeight / 2 + fontSize * 0.82;
    var x = style.align === 'left' ? w * 0.08 :
      (style.align === 'right' ? w * 0.92 : w / 2);
    if (style.background) {
      fillRect(ctx, w * 0.12, h / 2 - totalHeight / 2 - fontSize * 0.35,
        w * 0.76, totalHeight + fontSize * 0.7, style.background);
    }
    var font = (style.bold ? 'bold ' : '') + Math.round(fontSize) + 'px ' +
      style.fontFamily;
    lines.forEach(function (line, i) {
      var y = startY + i * lineHeight;
      if (style.strokeWidth > 0 && ctxHas(ctx, 'strokeText')) {
        ctx.font = font;
        ctx.textAlign = style.align;
        ctx.strokeStyle = style.strokeColor;
        ctx.lineWidth = style.strokeWidth * scale;
        ctx.strokeText(line, x, y);
      }
      fillTextSafe(ctx, line, x, y, style.color, font, style.align);
    });
  }

  /* ================================================================
   * 9. 時間碼 / 吸附 / 統計 / 驗證
   * ================================================================ */
  function frameTimecode(t, fps) {
    var rate = clamp(num(fps, 30), 1, 240);
    var totalFramesCount = Math.round(Math.max(0, num(t, 0)) * rate);
    var frames = totalFramesCount % Math.round(rate);
    var totalSeconds = Math.floor(totalFramesCount / Math.round(rate));
    var seconds = totalSeconds % 60;
    var minutes = Math.floor(totalSeconds / 60) % 60;
    var hours = Math.floor(totalSeconds / 3600);
    function pad(v) { return (v < 10 ? '0' : '') + v; }
    return pad(hours) + ':' + pad(minutes) + ':' + pad(seconds) + ':' + pad(frames);
  }
  function timecode(t) {
    var total = Math.max(0, num(t, 0));
    var minutes = Math.floor(total / 60);
    var seconds = total - minutes * 60;
    var secText = seconds < 10 ? '0' + seconds.toFixed(1) : seconds.toFixed(1);
    return minutes + ':' + secText;
  }
  function parseTimecode(text, fps) {
    if (typeof text !== 'string') return null;
    var parts = text.trim().split(':');
    if (parts.length < 2 || parts.length > 4) return null;
    var nums = parts.map(function (p) { return Number(p); });
    if (nums.some(function (n) { return !isFinite(n) || n < 0; })) return null;
    var rate = clamp(num(fps, 30), 1, 240);
    if (parts.length === 4) {
      return nums[0] * 3600 + nums[1] * 60 + nums[2] + nums[3] / rate;
    }
    if (parts.length === 3) return nums[0] * 3600 + nums[1] * 60 + nums[2];
    return nums[0] * 60 + nums[1];
  }
  function snapTime(t, grid) {
    var g = num(grid, 0);
    if (g <= 0) return Math.max(0, num(t, 0));
    return Math.max(0, Math.round(num(t, 0) / g) * g);
  }
  function snapToClips(project, t, threshold) {
    /* 吸附到最近的片段邊界 / 標記點（threshold 秒內） */
    var limit = num(threshold, 0.18);
    var best = null, bestDist = limit;
    function consider(candidate) {
      var d = Math.abs(candidate - t);
      if (d < bestDist) { bestDist = d; best = candidate; }
    }
    allClips(project).forEach(function (clip) {
      consider(clip.start);
      consider(clipEnd(clip));
    });
    (project.markers || []).forEach(function (m) { consider(m.t); });
    consider(0);
    return best == null ? t : best;
  }
  function projectStats(project) {
    var stats = {
      duration: projectDuration(project),
      tracks: project ? project.tracks.length : 0,
      clips: 0,
      videoClips: 0, textClips: 0, audioClips: 0,
      keyframes: 0,
      transitions: 0,
      sourcesUsed: {},
      longestClip: 0,
      gaps: 0
    };
    if (!project) return stats;
    project.tracks.forEach(function (track) {
      stats.gaps += trackGaps(track).length;
      track.clips.forEach(function (clip) {
        stats.clips += 1;
        if (track.type === 'video') stats.videoClips += 1;
        if (track.type === 'text') stats.textClips += 1;
        if (track.type === 'audio') stats.audioClips += 1;
        KEYFRAME_PROPS.forEach(function (prop) {
          stats.keyframes += clip.keyframes[prop].length;
        });
        if (clip.transitionIn) stats.transitions += 1;
        if (clip.transitionOut) stats.transitions += 1;
        if (clip.sourceId) {
          stats.sourcesUsed[clip.sourceId] =
            (stats.sourcesUsed[clip.sourceId] || 0) + 1;
        }
        stats.longestClip = Math.max(stats.longestClip, clipDuration(clip));
      });
    });
    stats.longestClip = round(stats.longestClip, 3);
    stats.duration = round(stats.duration, 3);
    return stats;
  }
  function validateProject(project) {
    var errors = [], warnings = [];
    if (!project || typeof project !== 'object') {
      return { ok: false, errors: ['專案不是物件'], warnings: warnings };
    }
    if (!isNum(project.width) || project.width <= 0) errors.push('寬度無效');
    if (!isNum(project.height) || project.height <= 0) errors.push('高度無效');
    if (!isNum(project.fps) || project.fps <= 0) errors.push('fps 無效');
    if (!Array.isArray(project.tracks)) {
      errors.push('tracks 不是陣列');
      return { ok: false, errors: errors, warnings: warnings };
    }
    var seenIds = {};
    project.tracks.forEach(function (track, ti) {
      if (TRACK_TYPES.indexOf(track.type) < 0) {
        errors.push('軌道 ' + ti + ' 類型無效：' + track.type);
      }
      if (!Array.isArray(track.clips)) {
        errors.push('軌道 ' + ti + ' clips 不是陣列');
        return;
      }
      var sorted = track.clips.slice().sort(function (a, b) { return a.start - b.start; });
      for (var i = 0; i < sorted.length; i++) {
        var clip = sorted[i];
        if (seenIds[clip.id]) errors.push('片段 id 重複：' + clip.id);
        seenIds[clip.id] = true;
        if (clip.start < 0) errors.push('片段「' + clip.name + '」start < 0');
        if (clip.in < 0) errors.push('片段「' + clip.name + '」in < 0');
        if (clipDuration(clip) < MIN_CLIP_DURATION - EPS) {
          warnings.push('片段「' + clip.name + '」短於最短長度');
        }
        if (clip.sourceId && !getSource(clip.sourceId) &&
            !getAudioSource(clip.sourceId)) {
          warnings.push('片段「' + clip.name + '」來源不存在：' + clip.sourceId);
        }
        if (i > 0 && overlaps(sorted[i - 1].start, clipEnd(sorted[i - 1]),
            clip.start, clipEnd(clip))) {
          errors.push('軌道「' + track.name + '」片段重疊：' +
            sorted[i - 1].name + ' / ' + clip.name);
        }
        if (clip.transitionIn && clip.transitionIn.duration > clipDuration(clip)) {
          warnings.push('片段「' + clip.name + '」進場轉場長於片段本身');
        }
      }
    });
    return { ok: errors.length === 0, errors: errors, warnings: warnings };
  }
  function repairProject(project) {
    /* 就地修復：排序、夾限數值、移除重疊的後到片段，回傳修復報告 */
    var report = { removedClips: 0, fixedValues: 0 };
    if (!project || !Array.isArray(project.tracks)) return report;
    project.width = Math.round(clamp(num(project.width, 1920), 16, 7680));
    project.height = Math.round(clamp(num(project.height, 1080), 16, 4320));
    project.fps = clamp(num(project.fps, 30), 1, 240);
    project.tracks.forEach(function (track) {
      track.clips = (track.clips || []).filter(function (clip) {
        return clip && isNum(clip.start) && isNum(clip.in) && isNum(clip.out);
      });
      track.clips.forEach(function (clip) {
        if (clip.start < 0) { clip.start = 0; report.fixedValues += 1; }
        if (clip.in < 0) { clip.in = 0; report.fixedValues += 1; }
        clip.speed = clamp(num(clip.speed, 1), 0.05, 16);
        clip.opacity = clamp(num(clip.opacity, 1), 0, 1);
        clip.transform = normalizeTransform(clip.transform);
        clip.keyframes = normalizeKeyframes(clip.keyframes);
        clip.trackId = track.id;
      });
      sortTrackClips(track);
      var kept = [];
      var cursor = 0;
      track.clips.forEach(function (clip) {
        if (clip.start < cursor - EPS) {
          report.removedClips += 1;
          return;
        }
        kept.push(clip);
        cursor = clipEnd(clip);
      });
      track.clips = kept;
    });
    refreshDuration(project);
    return report;
  }

  /* ================================================================
   * 10. 序列化 / VFS 存取
   * ================================================================ */
  function serializeProject(project) {
    if (!project) return null;
    var data = {
      app: 'kavalan-video',
      version: PROJECT_VERSION,
      id: project.id,
      name: project.name,
      width: project.width,
      height: project.height,
      fps: project.fps,
      background: project.background,
      duration: projectDuration(project),
      markers: deepClone(project.markers || []),
      tracks: project.tracks.map(function (track) {
        return {
          id: track.id,
          name: track.name,
          type: track.type,
          muted: !!track.muted,
          locked: !!track.locked,
          visible: track.visible !== false,
          volume: num(track.volume, 1),
          height: num(track.height, 56),
          clips: track.clips.map(function (clip) {
            return {
              id: clip.id,
              trackId: track.id,
              sourceId: clip.sourceId,
              name: clip.name,
              start: round(clip.start, 6),
              in: round(clip.in, 6),
              out: round(clip.out, 6),
              speed: clip.speed,
              opacity: clip.opacity,
              volume: clip.volume,
              transform: deepClone(clip.transform),
              filterId: clip.filterId,
              filterAmount: clip.filterAmount,
              text: clip.text,
              textStyle: deepClone(clip.textStyle),
              params: deepClone(clip.params || {}),
              keyframes: deepClone(clip.keyframes),
              transitionIn: deepClone(clip.transitionIn),
              transitionOut: deepClone(clip.transitionOut),
              color: clip.color || null
            };
          })
        };
      })
    };
    return data;
  }
  function serializeToJSON(project, pretty) {
    var data = serializeProject(project);
    return data ? JSON.stringify(data, null, pretty ? 2 : 0) : null;
  }
  function deserializeProject(input) {
    var data = input;
    if (typeof input === 'string') {
      try { data = JSON.parse(input); }
      catch (e) { throw new Error('專案 JSON 解析失敗：' + e.message); }
    }
    if (!data || typeof data !== 'object') throw new Error('專案資料不是物件');
    if (data.app && data.app !== 'kavalan-video') {
      throw new Error('不是 WhiskyBoss 影片專案（app=' + data.app + '）');
    }
    if (isNum(data.version) && data.version > PROJECT_VERSION) {
      throw new Error('專案版本 ' + data.version + ' 高於支援版本 ' + PROJECT_VERSION);
    }
    if (!Array.isArray(data.tracks)) throw new Error('專案缺少 tracks 陣列');
    var project = createProject({
      id: data.id,
      name: data.name,
      width: data.width,
      height: data.height,
      fps: data.fps,
      background: data.background,
      withDefaultTracks: false
    });
    project.markers = Array.isArray(data.markers) ? data.markers
      .filter(function (m) { return m && isNum(m.t); })
      .map(function (m) {
        return {
          id: str(m.id, uid('marker')),
          t: Math.max(0, m.t),
          label: str(m.label, '標記'),
          color: str(m.color, '#f5c518')
        };
      }) : [];
    data.tracks.forEach(function (trackData) {
      var track = addTrack(project, trackData.type, trackData.name);
      if (!track) return;
      if (trackData.id) track.id = String(trackData.id);
      track.muted = bool(trackData.muted, false);
      track.locked = bool(trackData.locked, false);
      track.visible = bool(trackData.visible, true);
      track.volume = clamp(num(trackData.volume, 1), 0, 2);
      track.height = clamp(num(trackData.height, 56), 28, 160);
      (Array.isArray(trackData.clips) ? trackData.clips : []).forEach(function (clipData) {
        /* 直接以 makeClip 正規化後放入；重疊者由 repairProject 處理，
         * 但先嘗試正常 addClip 以保留 REJECT 語意並記錄略過數 */
        var clip = makeClip(track.id, clipData);
        if (trackHasOverlap(track, clip.start, clipEnd(clip), null)) {
          project._skippedClips = (project._skippedClips || 0) + 1;
          return;
        }
        track.clips.push(clip);
      });
      sortTrackClips(track);
    });
    refreshDuration(project);
    var validation = validateProject(project);
    if (!validation.ok) {
      throw new Error('專案驗證失敗：' + validation.errors.join('；'));
    }
    return project;
  }
  function saveToVFS(project, path) {
    if (!KOS.fs || typeof KOS.fs.write !== 'function') {
      return { ok: false, reason: 'KOS.fs 不可用（未載入虛擬檔案系統）' };
    }
    if (!project || !path) return { ok: false, reason: '缺少專案或路徑' };
    try {
      var json = serializeToJSON(project, true);
      KOS.fs.write(path, json);
      return { ok: true, path: path, bytes: json.length };
    } catch (e) {
      return { ok: false, reason: String(e && e.message || e) };
    }
  }
  function loadFromVFS(path) {
    if (!KOS.fs || typeof KOS.fs.read !== 'function') return null;
    try {
      var content = KOS.fs.read(path);
      if (content == null) return null;
      return deserializeProject(String(content));
    } catch (e) {
      return null;
    }
  }
  function cloneProject(project, newName) {
    var copy = deserializeProject(serializeProject(project));
    copy.id = uid('project');
    if (newName) copy.name = newName;
    /* 片段與軌道換新 id，避免與原專案混淆 */
    copy.tracks.forEach(function (track) {
      track.id = uid('track');
      track.clips.forEach(function (clip) {
        clip.id = uid('clip');
        clip.trackId = track.id;
      });
    });
    return copy;
  }

  /* ================================================================
   * 11. 復原歷史（快照式 undo/redo）
   * ================================================================ */
  function createHistory(limit) {
    var max = clamp(Math.round(num(limit, 60)), 2, 500);
    var undoStack = [];
    var redoStack = [];
    return {
      push: function (project) {
        var snapshot = serializeToJSON(project, false);
        if (!snapshot) return false;
        if (undoStack.length && undoStack[undoStack.length - 1] === snapshot) {
          return false;
        }
        undoStack.push(snapshot);
        if (undoStack.length > max) undoStack.shift();
        redoStack = [];
        return true;
      },
      undo: function (currentProject) {
        if (undoStack.length < 1) return null;
        var current = serializeToJSON(currentProject, false);
        var snapshot = undoStack.pop();
        if (snapshot === current && undoStack.length) {
          redoStack.push(current);
          snapshot = undoStack.pop();
        } else if (current) {
          redoStack.push(current);
        }
        try { return deserializeProject(snapshot); }
        catch (e) { return null; }
      },
      redo: function (currentProject) {
        if (!redoStack.length) return null;
        var current = serializeToJSON(currentProject, false);
        if (current) undoStack.push(current);
        var snapshot = redoStack.pop();
        try { return deserializeProject(snapshot); }
        catch (e) { return null; }
      },
      canUndo: function () { return undoStack.length > 0; },
      canRedo: function () { return redoStack.length > 0; },
      clear: function () { undoStack = []; redoStack = []; },
      depth: function () {
        return { undo: undoStack.length, redo: redoStack.length, limit: max };
      }
    };
  }

  /* ================================================================
   * 12. 預設專案與範本
   * ================================================================ */
  function demoProject() {
    var project = createProject({
      name: 'WhiskyBoss 示範影片',
      width: 1920, height: 1080, fps: 30,
      withDefaultTracks: false
    });
    var v1 = addTrack(project, 'video', '主影片');
    var v2 = addTrack(project, 'video', '疊加效果');
    var tx = addTrack(project, 'text', '字幕');
    var au = addTrack(project, 'audio', '配樂');
    var fx = addTrack(project, 'audio', '音效');
    var rhythm = addTrack(project, 'audio', '節奏');

    var title = addClip(project, v1.id, {
      sourceId: 'title-card', name: '開場標題', start: 0, duration: 4,
      params: { title: 'WhiskyBoss 影片', subtitle: '專業剪輯 · 程序化來源示範' },
      transitionOut: { type: 'fade', duration: 0.7 }
    });
    var sunset = addClip(project, v1.id, {
      sourceId: 'sunset-gradient', name: '日落海面', start: 4, duration: 6,
      transitionIn: { type: 'dissolve', duration: 1 },
      transitionOut: { type: 'fade', duration: 0.8 }
    });
    if (sunset) applyKenBurns(sunset, { fromScale: 1.02, toScale: 1.18 });
    var plasma = addClip(project, v1.id, {
      sourceId: 'plasma', name: '電漿', start: 10, duration: 5,
      filterId: 'saturate', filterAmount: 0.7,
      transitionIn: { type: 'zoom', duration: 0.6 },
      transitionOut: { type: 'wipe', duration: 0.6 }
    });
    var stars = addClip(project, v1.id, {
      sourceId: 'starfield', name: '星空飛行', start: 15, duration: 6,
      params: { stars: 320, speed: 1.4 },
      transitionIn: { type: 'fade', duration: 0.8 }
    });
    if (stars) {
      addKeyframe(stars, 'opacity', 0, 0.4, 'ease-out');
      addKeyframe(stars, 'opacity', 1.2, 1, 'linear');
      addKeyframe(stars, 'rotation', 0, -2, 'sine-in-out');
      addKeyframe(stars, 'rotation', 6, 2, 'linear');
    }
    var balls = addClip(project, v1.id, {
      sourceId: 'bouncing-balls', name: '彈跳球', start: 21, duration: 5,
      params: { balls: 12 },
      transitionIn: { type: 'slide-left', duration: 0.55 },
      transitionOut: { type: 'slide-right', duration: 0.55 }
    });
    var kaleido = addClip(project, v1.id, {
      sourceId: 'kaleidoscope', name: '萬花筒結尾', start: 26, duration: 6,
      params: { segments: 12 },
      transitionIn: { type: 'spin', duration: 0.8 },
      transitionOut: { type: 'fade', duration: 1.2 }
    });
    if (kaleido) applyFadeKeyframes(kaleido, 0, 1.2);
    void title; void plasma; void balls;

    /* 疊加層：半透明粒子 + 暗角感 */
    var particles = addClip(project, v2.id, {
      sourceId: 'particles-fountain', name: '粒子疊加', start: 10, duration: 5,
      opacity: 0.55,
      transitionIn: { type: 'fade', duration: 0.8 },
      transitionOut: { type: 'fade', duration: 0.8 }
    });
    if (particles) {
      addKeyframe(particles, 'opacity', 0, 0, 'ease-out');
      addKeyframe(particles, 'opacity', 1, 0.55, 'linear');
      addKeyframe(particles, 'opacity', 4, 0.55, 'ease-in');
      addKeyframe(particles, 'opacity', 5, 0, 'linear');
    }
    addClip(project, v2.id, {
      sourceId: 'aurora', name: '極光疊加', start: 15, duration: 6,
      opacity: 0.5, filterId: 'vignette', filterAmount: 0.8
    });

    /* 字幕 */
    var subtitles = [
      [0.4, 3.4, '歡迎來到 WhiskyBoss 影片編輯器'],
      [4.6, 5.2, '所有畫面皆為程序化即時生成'],
      [10.6, 4.2, '關鍵影格、轉場與濾鏡自由組合'],
      [15.6, 5.2, '多軌時間軸 · 由底至頂合成'],
      [21.6, 4.2, '速度、裁切、分割，一應俱全'],
      [26.6, 5, '感謝觀賞']
    ];
    subtitles.forEach(function (entry) {
      addClip(project, tx.id, {
        name: '字幕', start: entry[0], duration: entry[1],
        text: entry[2],
        transform: { x: 0, y: 0.38, scale: 1, rotation: 0 },
        textStyle: {
          fontSize: 52, color: '#ffffff', strokeColor: '#000000',
          strokeWidth: 5, bold: true
        },
        transitionIn: { type: 'fade', duration: 0.3 },
        transitionOut: { type: 'fade', duration: 0.3 }
      });
    });

    /* 音訊：和弦鋪底 + 琶音 + 低音 */
    addClip(project, au.id, {
      sourceId: 'chord-pad', name: '和弦鋪底 Am7', start: 0, duration: 16,
      params: { rootMidi: 57, chord: 'minor7', duration: 16, volume: 0.5 },
      volume: 0.9,
      transitionIn: { type: 'fade', duration: 1.5 },
      transitionOut: { type: 'fade', duration: 1.5 }
    });
    addClip(project, au.id, {
      sourceId: 'chord-pad', name: '和弦鋪底 Fmaj7', start: 16, duration: 16,
      params: { rootMidi: 53, chord: 'major7', duration: 16, volume: 0.5 },
      volume: 0.9,
      transitionIn: { type: 'fade', duration: 1.5 },
      transitionOut: { type: 'fade', duration: 2 }
    });
    addClip(project, fx.id, {
      sourceId: 'arpeggio', name: '琶音', start: 4, duration: 17,
      params: { rootMidi: 69, bpm: 112, pattern: 'penta', duration: 17, volume: 0.4 },
      volume: 0.8
    });
    addClip(project, rhythm.id, {
      sourceId: 'bass-pulse', name: '低音脈衝', start: 10, duration: 16,
      params: { rootMidi: 33, bpm: 112, duration: 16, volume: 0.55 },
      volume: 0.85
    });

    addMarker(project, 0, '開場');
    addMarker(project, 10, '電漿段');
    addMarker(project, 21, '彈跳球段');
    addMarker(project, 26, '結尾');
    refreshDuration(project);
    return project;
  }

  var TEMPLATES = [
    {
      id: 'intro', name: '頻道片頭（6 秒）',
      build: function () {
        var p = createProject({ name: '頻道片頭', withDefaultTracks: false });
        var v = addTrack(p, 'video', '主影片');
        var a = addTrack(p, 'audio', '配樂');
        var card = addClip(p, v.id, {
          sourceId: 'title-card', name: '標題', start: 0, duration: 3.5,
          params: { title: '我的頻道', subtitle: '每週更新' },
          transitionOut: { type: 'zoom', duration: 0.5 }
        });
        if (card) applyKenBurns(card, { fromScale: 1, toScale: 1.08 });
        addClip(p, v.id, {
          sourceId: 'gradient-waves', name: '波浪背景', start: 3.5, duration: 2.5,
          transitionIn: { type: 'fade', duration: 0.5 },
          transitionOut: { type: 'fade', duration: 0.6 }
        });
        addClip(p, a.id, {
          sourceId: 'arpeggio', name: '片頭琶音', start: 0, duration: 6,
          params: { rootMidi: 72, bpm: 132, pattern: 'major', duration: 6, volume: 0.5 }
        });
        return p;
      }
    },
    {
      id: 'slideshow', name: '照片輪播（程序化風景）',
      build: function () {
        var p = createProject({ name: '風景輪播', withDefaultTracks: false });
        var v = addTrack(p, 'video', '主影片');
        var tx = addTrack(p, 'text', '說明文字');
        var a = addTrack(p, 'audio', '配樂');
        var scenes = [
          ['sunset-gradient', '黃昏海岸'],
          ['aurora', '北境極光'],
          ['starfield', '銀河飛行'],
          ['gradient-waves', '潮汐波浪'],
          ['lava-lamp', '熔岩流光']
        ];
        scenes.forEach(function (scene, i) {
          var clip = addClip(p, v.id, {
            sourceId: scene[0], name: scene[1], start: i * 4, duration: 4,
            transitionIn: { type: 'dissolve', duration: 0.9 },
            transitionOut: { type: 'dissolve', duration: 0.9 }
          });
          if (clip) applyKenBurns(clip, {
            fromScale: 1.04, toScale: 1.16,
            fromX: i % 2 ? 0.03 : -0.03, toX: i % 2 ? -0.03 : 0.03
          });
          addClip(p, tx.id, {
            name: '說明', start: i * 4 + 0.4, duration: 3.2, text: scene[1],
            transform: { x: -0.32, y: 0.36, scale: 1, rotation: 0 },
            textStyle: { fontSize: 46, align: 'left', strokeWidth: 4 },
            transitionIn: { type: 'slide-right', duration: 0.45 },
            transitionOut: { type: 'fade', duration: 0.4 }
          });
        });
        addClip(p, a.id, {
          sourceId: 'chord-pad', name: '舒緩鋪底', start: 0, duration: 20,
          params: { rootMidi: 55, chord: 'major7', duration: 20, volume: 0.45 }
        });
        return p;
      }
    },
    {
      id: 'test-pattern', name: '測試圖與測試音',
      build: function () {
        var p = createProject({ name: '訊號測試', withDefaultTracks: false });
        var v = addTrack(p, 'video', '主影片');
        var a = addTrack(p, 'audio', '測試音');
        addClip(p, v.id, {
          sourceId: 'color-bars', name: '彩色條', start: 0, duration: 6
        });
        addClip(p, v.id, {
          sourceId: 'checker-zoom', name: '棋盤', start: 6, duration: 4,
          transitionIn: { type: 'cut', duration: 0.1 }
        });
        addClip(p, a.id, {
          sourceId: 'tone-1k', name: '1kHz', start: 0, duration: 6,
          params: { frequency: 1000, duration: 6, volume: 0.35 }
        });
        addClip(p, a.id, {
          sourceId: 'sine-sweep', name: '掃頻', start: 6, duration: 4,
          params: { startFreq: 55, endFreq: 3520, duration: 4, volume: 0.4 }
        });
        return p;
      }
    },
    {
      id: 'vertical-short', name: '直式短影音（9:16）',
      build: function () {
        var p = createProject({
          name: '直式短影音', resolution: 'vertical', withDefaultTracks: false
        });
        var v = addTrack(p, 'video', '主影片');
        var tx = addTrack(p, 'text', '大字標題');
        var a = addTrack(p, 'audio', '配樂');
        addClip(p, v.id, {
          sourceId: 'plasma', name: '電漿背景', start: 0, duration: 9,
          params: { scale: 4.5, speed: 1.3 }
        });
        addClip(p, v.id, {
          sourceId: 'particles-fountain', name: '粒子', start: 9, duration: 6,
          transitionIn: { type: 'fade', duration: 0.6 }
        });
        var headline = addClip(p, tx.id, {
          name: '標題', start: 0.3, duration: 8.4, text: '三秒看懂\n關鍵影格',
          textStyle: { fontSize: 92, strokeWidth: 8 },
          transitionIn: { type: 'zoom', duration: 0.45 },
          transitionOut: { type: 'fade', duration: 0.4 }
        });
        if (headline) {
          addKeyframe(headline, 'scale', 0, 0.7, 'back-out');
          addKeyframe(headline, 'scale', 0.6, 1, 'linear');
        }
        addClip(p, a.id, {
          sourceId: 'bass-pulse', name: '節奏低音', start: 0, duration: 15,
          params: { rootMidi: 36, bpm: 128, duration: 15, volume: 0.6 }
        });
        return p;
      }
    }
  ];
  function listTemplates() {
    return TEMPLATES.map(function (t) { return { id: t.id, name: t.name }; });
  }
  function buildTemplate(templateId) {
    for (var i = 0; i < TEMPLATES.length; i++) {
      if (TEMPLATES[i].id === templateId) return TEMPLATES[i].build();
    }
    return null;
  }
  /* 常用片段預設（供 UI 一鍵套用） */
  var CLIP_PRESETS = [
    {
      id: 'fade-in-out', name: '淡入淡出（0.5 秒）',
      apply: function (clip) {
        clip.transitionIn = { type: 'fade', duration: 0.5 };
        clip.transitionOut = { type: 'fade', duration: 0.5 };
        return clip;
      }
    },
    {
      id: 'ken-burns', name: 'Ken Burns 推近',
      apply: function (clip) { return applyKenBurns(clip, {}); }
    },
    {
      id: 'lower-third', name: '下三分之一字幕',
      apply: function (clip) {
        clip.transform = { x: -0.28, y: 0.34, scale: 1, rotation: 0 };
        clip.textStyle = normalizeTextStyle(Object.assign({}, clip.textStyle, {
          fontSize: 48, align: 'left', background: 'rgba(0,0,0,0.45)'
        }));
        clip.transitionIn = { type: 'slide-right', duration: 0.4 };
        clip.transitionOut = { type: 'fade', duration: 0.35 };
        return clip;
      }
    },
    {
      id: 'slow-motion', name: '慢動作 0.5×',
      apply: function (clip) { clip.speed = 0.5; return clip; }
    },
    {
      id: 'noir-look', name: '黑色電影調色',
      apply: function (clip) {
        clip.filterId = 'noir';
        clip.filterAmount = 1;
        return clip;
      }
    },
    {
      id: 'pop-in', name: '彈跳進場',
      apply: function (clip) {
        addKeyframe(clip, 'scale', 0, 0.4, 'back-out');
        addKeyframe(clip, 'scale', 0.55, 1, 'linear');
        addKeyframe(clip, 'opacity', 0, 0, 'ease-out');
        addKeyframe(clip, 'opacity', 0.3, clip.opacity, 'linear');
        return clip;
      }
    }
  ];
  function listClipPresets() {
    return CLIP_PRESETS.map(function (p) { return { id: p.id, name: p.name }; });
  }
  function applyClipPreset(clip, presetId) {
    for (var i = 0; i < CLIP_PRESETS.length; i++) {
      if (CLIP_PRESETS[i].id === presetId) return CLIP_PRESETS[i].apply(clip);
    }
    return null;
  }

  /* ================================================================
   * 13. 匯出：WebM（瀏覽器）、SRT 字幕、EDL、估計
   * ================================================================ */
  function exportCapabilities() {
    var hasDocument = typeof document !== 'undefined';
    var hasRecorder = typeof MediaRecorder !== 'undefined';
    var mimeTypes = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm'
    ];
    var supported = null;
    if (hasRecorder && typeof MediaRecorder.isTypeSupported === 'function') {
      for (var i = 0; i < mimeTypes.length; i++) {
        try {
          if (MediaRecorder.isTypeSupported(mimeTypes[i])) {
            supported = mimeTypes[i];
            break;
          }
        } catch (e) { /* 繼續嘗試下一個 */ }
      }
    }
    return {
      webm: !!(hasDocument && hasRecorder && supported),
      mimeType: supported,
      hasDocument: hasDocument,
      hasMediaRecorder: hasRecorder,
      captureStream: hasDocument &&
        typeof HTMLCanvasElement !== 'undefined' &&
        !!HTMLCanvasElement.prototype.captureStream
    };
  }
  /* exportWebM(project, canvas, opts) -> Promise<{ok, blob?, reason?}>
   * 以即時播放方式錄製：逐影格 evaluateFrame + renderFrame，
   * 音訊經 WebAudio 合成混入（若可用）。非瀏覽器環境回傳 ok:false。 */
  function exportWebM(project, canvas, opts) {
    opts = opts || {};
    var caps = exportCapabilities();
    if (!caps.webm) {
      return Promise.resolve({
        ok: false,
        reason: '此環境不支援 WebM 匯出（需要瀏覽器 MediaRecorder + canvas.captureStream）'
      });
    }
    if (!project) return Promise.resolve({ ok: false, reason: '缺少專案' });
    var duration = clamp(num(opts.duration, projectDuration(project)), 0.1, 3600);
    var fps = clamp(num(opts.fps, project.fps || 30), 1, 60);
    var width = Math.round(clamp(num(opts.width, project.width), 16, 3840));
    var height = Math.round(clamp(num(opts.height, project.height), 16, 2160));
    var workCanvas = canvas;
    if (!workCanvas || typeof workCanvas.captureStream !== 'function') {
      try {
        workCanvas = document.createElement('canvas');
      } catch (e) {
        return Promise.resolve({ ok: false, reason: '無法建立 canvas' });
      }
    }
    workCanvas.width = width;
    workCanvas.height = height;
    var ctx = null;
    try { ctx = workCanvas.getContext('2d'); } catch (e) { ctx = null; }
    if (!ctx) return Promise.resolve({ ok: false, reason: '無法取得 2d context' });

    return new Promise(function (resolve) {
      var stream;
      try {
        stream = workCanvas.captureStream(fps);
      } catch (e) {
        resolve({ ok: false, reason: 'captureStream 失敗：' + (e && e.message || e) });
        return;
      }
      /* 音訊軌：離線混音後經 AudioContext 串流混入 */
      var audioCtx = null;
      var audioSource = null;
      try {
        var AudioCtor = (typeof AudioContext !== 'undefined') ? AudioContext :
          (typeof webkitAudioContext !== 'undefined' ? webkitAudioContext : null);
        if (AudioCtor && opts.includeAudio !== false) {
          var mix = renderAudioSamples(project, { duration: duration });
          if (mix.samples.length) {
            audioCtx = new AudioCtor();
            var buffer = audioCtx.createBuffer(1, mix.samples.length, mix.sampleRate);
            buffer.copyToChannel(mix.samples, 0);
            audioSource = audioCtx.createBufferSource();
            audioSource.buffer = buffer;
            var destination = audioCtx.createMediaStreamDestination();
            audioSource.connect(destination);
            destination.stream.getAudioTracks().forEach(function (track) {
              stream.addTrack(track);
            });
          }
        }
      } catch (e) {
        audioCtx = null;
        audioSource = null;
      }
      var recorder;
      try {
        recorder = new MediaRecorder(stream, {
          mimeType: caps.mimeType,
          videoBitsPerSecond: Math.round(num(opts.videoBitsPerSecond, 8000000)),
          audioBitsPerSecond: 160000
        });
      } catch (e) {
        resolve({ ok: false, reason: 'MediaRecorder 建立失敗：' + (e && e.message || e) });
        return;
      }
      var chunks = [];
      recorder.ondataavailable = function (event) {
        if (event.data && event.data.size) chunks.push(event.data);
      };
      recorder.onerror = function (event) {
        resolve({
          ok: false,
          reason: '錄製錯誤：' + ((event.error && event.error.message) || '未知')
        });
      };
      recorder.onstop = function () {
        if (audioCtx && typeof audioCtx.close === 'function') {
          try { audioCtx.close(); } catch (e) { /* ignore */ }
        }
        var blob = null;
        try { blob = new Blob(chunks, { type: caps.mimeType }); }
        catch (e) { blob = null; }
        resolve({
          ok: !!blob,
          blob: blob,
          mimeType: caps.mimeType,
          duration: duration,
          width: width,
          height: height,
          fps: fps,
          bytes: blob ? blob.size : 0,
          reason: blob ? undefined : 'Blob 建立失敗'
        });
      };
      var totalFramesCount = Math.ceil(duration * fps);
      var frame = 0;
      var startedAt = null;
      function drawFrame(now) {
        if (startedAt == null) startedAt = now;
        var elapsed = (now - startedAt) / 1000;
        var targetFrame = Math.min(totalFramesCount, Math.floor(elapsed * fps));
        while (frame <= targetFrame && frame < totalFramesCount) {
          renderFrame(ctx, project, frame / fps, width, height);
          frame += 1;
        }
        if (typeof opts.onProgress === 'function') {
          try { opts.onProgress(clamp(elapsed / duration, 0, 1)); }
          catch (e) { /* 回呼錯誤不中斷匯出 */ }
        }
        if (elapsed < duration) {
          requestAnimationFrame(drawFrame);
        } else {
          renderFrame(ctx, project, Math.max(0, duration - 1 / fps), width, height);
          try { recorder.stop(); } catch (e) { /* onstop 仍會觸發或已停止 */ }
        }
      }
      try {
        recorder.start(250);
        if (audioSource) audioSource.start();
        requestAnimationFrame(drawFrame);
      } catch (e) {
        resolve({ ok: false, reason: '啟動錄製失敗：' + (e && e.message || e) });
      }
    });
  }
  function srtTimestamp(t) {
    var total = Math.max(0, num(t, 0));
    var hours = Math.floor(total / 3600);
    var minutes = Math.floor(total / 60) % 60;
    var seconds = Math.floor(total) % 60;
    var millis = Math.floor((total - Math.floor(total)) * 1000);
    function pad(v, n) {
      var s = String(v);
      while (s.length < n) s = '0' + s;
      return s;
    }
    return pad(hours, 2) + ':' + pad(minutes, 2) + ':' + pad(seconds, 2) +
      ',' + pad(millis, 3);
  }
  function exportSRT(project) {
    if (!project) return '';
    var entries = [];
    project.tracks.forEach(function (track) {
      if (track.type !== 'text') return;
      track.clips.forEach(function (clip) {
        if (clip.text) {
          entries.push({ start: clip.start, end: clipEnd(clip), text: clip.text });
        }
      });
    });
    entries.sort(function (a, b) { return a.start - b.start; });
    return entries.map(function (entry, i) {
      return (i + 1) + '\n' + srtTimestamp(entry.start) + ' --> ' +
        srtTimestamp(entry.end) + '\n' + entry.text + '\n';
    }).join('\n');
  }
  function exportEDL(project) {
    /* 簡化 CMX3600 風格剪輯決策表（示意） */
    if (!project) return '';
    var lines = ['TITLE: ' + project.name, 'FCM: NON-DROP FRAME', ''];
    var eventNo = 1;
    project.tracks.forEach(function (track) {
      if (track.type === 'audio') return;
      sortTrackClips(track);
      track.clips.forEach(function (clip) {
        function tc(t) { return frameTimecode(t, project.fps).replace(/:/g, ':'); }
        lines.push(
          pad3(eventNo) + '  ' + padReel(clip.sourceId || 'TEXT') +
          ' V     C        ' +
          tc(clip.in) + ' ' + tc(clip.out) + ' ' +
          tc(clip.start) + ' ' + tc(clipEnd(clip)));
        lines.push('* FROM CLIP NAME: ' + clip.name + '（軌道：' + track.name + '）');
        eventNo += 1;
      });
    });
    function pad3(v) {
      var s = String(v);
      while (s.length < 3) s = '0' + s;
      return s;
    }
    function padReel(v) {
      var s = String(v).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      while (s.length < 8) s += ' ';
      return s;
    }
    return lines.join('\n') + '\n';
  }
  function thumbnailTimes(project, count) {
    var duration = projectDuration(project);
    var n = clamp(Math.round(num(count, 8)), 1, 60);
    var times = [];
    if (duration <= 0) return times;
    for (var i = 0; i < n; i++) {
      times.push(round(duration * (i + 0.5) / n, 3));
    }
    return times;
  }
  function estimateExportSize(project, opts) {
    opts = opts || {};
    var duration = projectDuration(project);
    var width = num(opts.width, project ? project.width : 1920);
    var height = num(opts.height, project ? project.height : 1080);
    var fps = num(opts.fps, project ? project.fps : 30);
    /* 經驗公式（示意）：每像素每影格約 0.11 bit（VP9 中等品質） */
    var videoBps = width * height * fps * 0.11;
    var audioBps = 160000;
    var bytes = (videoBps + audioBps) / 8 * duration;
    return {
      duration: round(duration, 2),
      videoBitsPerSecond: Math.round(videoBps),
      audioBitsPerSecond: audioBps,
      estimatedBytes: Math.round(bytes),
      estimatedMB: round(bytes / 1048576, 2),
      note: '示意估計，實際大小依畫面複雜度而異'
    };
  }
  /* 匯出單一影格為 data URL（瀏覽器限定，guarded） */
  function exportFrameImage(project, t, opts) {
    opts = opts || {};
    if (typeof document === 'undefined') {
      return { ok: false, reason: '此環境無 DOM，無法匯出影格圖片' };
    }
    try {
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(clamp(num(opts.width, project.width), 16, 3840));
      canvas.height = Math.round(clamp(num(opts.height, project.height), 16, 2160));
      var ctx = canvas.getContext('2d');
      var result = renderFrame(ctx, project, t, canvas.width, canvas.height);
      if (!result.ok) return result;
      return {
        ok: true,
        dataUrl: canvas.toDataURL(opts.format || 'image/png'),
        width: canvas.width,
        height: canvas.height,
        time: t
      };
    } catch (e) {
      return { ok: false, reason: String(e && e.message || e) };
    }
  }

  /* ================================================================
   * 14. 播放控制器（純狀態機；UI 以 rAF 驅動 tick）
   * ================================================================ */
  function createPlayer(project, opts) {
    opts = opts || {};
    var state = {
      project: project || null,
      time: clamp(num(opts.startTime, 0), 0, Infinity),
      playing: false,
      rate: clamp(num(opts.rate, 1), -4, 4) || 1,
      loop: !!opts.loop,
      rangeIn: isNum(opts.rangeIn) ? Math.max(0, opts.rangeIn) : null,
      rangeOut: isNum(opts.rangeOut) ? Math.max(0, opts.rangeOut) : null,
      lastTickMs: null
    };
    function duration() { return state.project ? projectDuration(state.project) : 0; }
    function clampTime(t) {
      var lo = state.rangeIn == null ? 0 : state.rangeIn;
      var hi = state.rangeOut == null ? duration() : Math.min(state.rangeOut, duration());
      return clamp(t, lo, Math.max(lo, hi));
    }
    return {
      get time() { return state.time; },
      get playing() { return state.playing; },
      get rate() { return state.rate; },
      setProject: function (next) {
        state.project = next;
        state.time = clampTime(state.time);
      },
      play: function () {
        if (state.time >= duration() - EPS && state.rate > 0) state.time = 0;
        state.playing = true;
        state.lastTickMs = null;
        return state.time;
      },
      pause: function () {
        state.playing = false;
        state.lastTickMs = null;
        return state.time;
      },
      toggle: function () {
        return state.playing ? this.pause() : this.play();
      },
      seek: function (t) {
        state.time = clampTime(num(t, 0));
        return state.time;
      },
      setRate: function (rate) {
        state.rate = clamp(num(rate, 1), -4, 4) || 1;
        return state.rate;
      },
      setLoop: function (loop, rangeIn, rangeOut) {
        state.loop = !!loop;
        state.rangeIn = isNum(rangeIn) ? Math.max(0, rangeIn) : null;
        state.rangeOut = isNum(rangeOut) ? Math.max(0, rangeOut) : null;
        state.time = clampTime(state.time);
      },
      stepFrames: function (frames) {
        var fps = state.project ? clamp(num(state.project.fps, 30), 1, 240) : 30;
        state.playing = false;
        state.time = clampTime(state.time + num(frames, 1) / fps);
        return state.time;
      },
      jumpToMarker: function (direction) {
        if (!state.project) return state.time;
        var marker = direction >= 0
          ? nextMarker(state.project, state.time)
          : prevMarker(state.project, state.time);
        if (marker) state.time = clampTime(marker.t);
        else state.time = direction >= 0 ? duration() : 0;
        return state.time;
      },
      /* tick(nowMs)：以外部時鐘推進；回傳 {time, playing, ended, layers} */
      tick: function (nowMs) {
        var ended = false;
        if (state.playing && isNum(nowMs)) {
          if (state.lastTickMs != null) {
            var dt = Math.max(0, (nowMs - state.lastTickMs) / 1000) * state.rate;
            var next = state.time + dt;
            var hi = state.rangeOut == null ? duration()
              : Math.min(state.rangeOut, duration());
            var lo = state.rangeIn == null ? 0 : state.rangeIn;
            if (state.rate > 0 && next >= hi) {
              if (state.loop && hi > lo) {
                next = lo + mod(next - lo, hi - lo);
              } else {
                next = hi;
                state.playing = false;
                ended = true;
              }
            } else if (state.rate < 0 && next <= lo) {
              if (state.loop && hi > lo) {
                next = hi - mod(lo - next, hi - lo);
              } else {
                next = lo;
                state.playing = false;
                ended = true;
              }
            }
            state.time = next;
          }
          state.lastTickMs = nowMs;
        }
        return {
          time: state.time,
          playing: state.playing,
          ended: ended,
          timecode: frameTimecode(state.time,
            state.project ? state.project.fps : 30),
          layers: state.project ? evaluateFrame(state.project, state.time) : [],
          audio: state.project ? audioLayersAt(state.project, state.time) : []
        };
      }
    };
  }

  /* ================================================================
   * 15. 公開 API
   * ================================================================ */
  KOS.pro.video = {
    VERSION: PROJECT_VERSION,
    MIN_CLIP_DURATION: MIN_CLIP_DURATION,
    TRACK_TYPES: TRACK_TYPES.slice(),
    TRACK_TYPE_NAMES: deepClone(TRACK_TYPE_NAMES),
    KEYFRAME_PROPS: KEYFRAME_PROPS.slice(),
    RESOLUTION_PRESETS: deepClone(RESOLUTION_PRESETS),
    FPS_PRESETS: FPS_PRESETS.slice(),
    OVERLAP_POLICY: 'reject',

    /* 模型與編輯 */
    createProject: createProject,
    addTrack: addTrack,
    removeTrack: removeTrack,
    moveTrack: moveTrack,
    getTrack: getTrack,
    trackIndex: trackIndex,
    setTrackFlags: setTrackFlags,
    makeClip: makeClip,
    addClip: addClip,
    appendClip: appendClip,
    removeClip: removeClip,
    moveClip: moveClip,
    trimClip: trimClip,
    splitClip: splitClip,
    splitAllAt: splitAllAt,
    duplicateClip: duplicateClip,
    setClipSpeed: setClipSpeed,
    setClipProps: setClipProps,
    findClip: findClip,
    allClips: allClips,
    findFreeSlot: findFreeSlot,
    rippleDelete: rippleDelete,
    insertClipRipple: insertClipRipple,
    liftClip: liftClip,
    closeGaps: closeGaps,
    trackGaps: trackGaps,
    clipDuration: clipDuration,
    clipEnd: clipEnd,
    clipSourceTime: clipSourceTime,
    projectDuration: projectDuration,
    refreshDuration: refreshDuration,

    /* 標記點 */
    addMarker: addMarker,
    removeMarker: removeMarker,
    nextMarker: nextMarker,
    prevMarker: prevMarker,

    /* 關鍵影格與緩動 */
    addKeyframe: addKeyframe,
    removeKeyframe: removeKeyframe,
    clearKeyframes: clearKeyframes,
    sampleKeyframes: sampleKeyframes,
    hasKeyframes: hasKeyframes,
    applyFadeKeyframes: applyFadeKeyframes,
    applyKenBurns: applyKenBurns,
    EASINGS: EASINGS,
    applyEasing: applyEasing,
    listEasings: listEasings,

    /* 轉場與濾鏡 */
    TRANSITIONS: TRANSITIONS,
    listTransitions: listTransitions,
    evaluateTransition: evaluateTransition,
    FILTERS: FILTERS,
    listFilters: listFilters,
    filterCss: filterCss,
    applyFilterToPixel: applyFilterToPixel,
    applyFilterChain: applyFilterChain,
    filterChainCss: filterChainCss,

    /* 程序化來源 */
    SOURCES: SOURCES,
    getSource: getSource,
    listSources: listSources,
    sourceCategories: sourceCategories,
    renderSource: renderSource,
    sampleSourceColor: sampleSourceColor,
    sourcePalette: sourcePalette,
    paramDefaults: paramDefaults,
    resolveParams: resolveParams,

    /* 音訊 */
    AUDIO_SOURCES: AUDIO_SOURCES,
    getAudioSource: getAudioSource,
    listAudioSources: listAudioSources,
    audioFrequencyAt: audioFrequencyAt,
    audioSampleAt: audioSampleAt,
    audioLayersAt: audioLayersAt,
    renderAudioSamples: renderAudioSamples,
    encodeWAV: encodeWAV,
    waveformPeaks: waveformPeaks,
    loudnessEstimate: loudnessEstimate,
    midiToFreq: midiToFreq,
    freqToMidi: freqToMidi,
    midiName: midiName,
    adsrEnvelope: adsrEnvelope,

    /* 影格評估與渲染 */
    clipsAt: clipsAt,
    evaluateFrame: evaluateFrame,
    evaluateClip: evaluateClip,
    renderFrame: renderFrame,
    frameAtTime: frameAtTime,
    timeToFrame: timeToFrame,
    totalFrames: totalFrames,

    /* 時間工具與分析 */
    frameTimecode: frameTimecode,
    timecode: timecode,
    parseTimecode: parseTimecode,
    snapTime: snapTime,
    snapToClips: snapToClips,
    projectStats: projectStats,
    validateProject: validateProject,
    repairProject: repairProject,

    /* 序列化與歷史 */
    serializeProject: serializeProject,
    serializeToJSON: serializeToJSON,
    deserializeProject: deserializeProject,
    saveToVFS: saveToVFS,
    loadFromVFS: loadFromVFS,
    cloneProject: cloneProject,
    createHistory: createHistory,

    /* 範本與預設 */
    demoProject: demoProject,
    listTemplates: listTemplates,
    buildTemplate: buildTemplate,
    listClipPresets: listClipPresets,
    applyClipPreset: applyClipPreset,

    /* 匯出與播放 */
    exportCapabilities: exportCapabilities,
    exportWebM: exportWebM,
    exportSRT: exportSRT,
    exportEDL: exportEDL,
    exportFrameImage: exportFrameImage,
    thumbnailTimes: thumbnailTimes,
    estimateExportSize: estimateExportSize,
    createPlayer: createPlayer,

    /* 工具（供 UI 共用） */
    util: {
      clamp: clamp,
      lerp: lerp,
      uid: uid,
      deepClone: deepClone,
      hslToRgb: hslToRgb,
      rgbToHsl: rgbToHsl,
      hexToRgb: hexToRgb,
      rgbToHex: rgbToHex,
      rgbString: rgbString,
      makeRng: makeRng,
      valueNoise: valueNoise,
      fbm: fbm
    }
  };
})();
