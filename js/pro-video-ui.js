var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.pro = KOS.pro || {};
/* WhiskyBoss Everything #1002 — 影片剪輯 (pro-video) UI.
   Consumes KOS.pro.video (core, loaded before this file) defensively:
   every core call is existence-checked, wrapped in try/catch, and validated;
   when the core is missing or a call does not take effect, a local fallback
   model keeps the editor usable and the UI says so in zh-TW.
   All footage is procedural 示意素材. 教學示意，非專業設計依據。
   Loads headlessly in Node vm {console}: DOM/app registration is guarded
   behind typeof document !== 'undefined' && KOS.registerApp. */
(function () {
  'use strict';

  /* ============================== utilities ============================== */

  function clamp(v, lo, hi) {
    v = Number(v);
    if (!isFinite(v)) v = lo;
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  function num(v, fallback) {
    var n = Number(v);
    return isFinite(n) ? n : (fallback || 0);
  }

  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

  function deepClone(v) {
    if (v === null || v === undefined) return v;
    try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; }
  }

  var uidCounter = 0;
  function uid(prefix) {
    uidCounter += 1;
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' +
      uidCounter.toString(36) + '-' + Math.floor(Math.random() * 46656).toString(36);
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function pad3(n) { return (n < 100 ? (n < 10 ? '00' : '0') : '') + n; }

  /* seconds -> HH:MM:SS.mmm */
  function formatTimecode(sec) {
    sec = Math.max(0, num(sec, 0));
    var totalMs = Math.round(sec * 1000);
    var ms = totalMs % 1000;
    var s = Math.floor(totalMs / 1000) % 60;
    var m = Math.floor(totalMs / 60000) % 60;
    var h = Math.floor(totalMs / 3600000);
    return pad2(h) + ':' + pad2(m) + ':' + pad2(s) + '.' + pad3(ms);
  }

  /* seconds -> MM:SS.s (compact, for ruler / clip labels) */
  function formatShort(sec) {
    sec = Math.max(0, num(sec, 0));
    var m = Math.floor(sec / 60);
    var s = sec - m * 60;
    return pad2(m) + ':' + (s < 10 ? '0' : '') + s.toFixed(1);
  }

  /* seconds -> frame timecode HH:MM:SS:FF at fps */
  function formatFrames(sec, fps) {
    fps = clamp(Math.round(num(fps, 30)) || 30, 1, 240);
    sec = Math.max(0, num(sec, 0));
    var totalFrames = Math.round(sec * fps);
    var f = totalFrames % fps;
    var s = Math.floor(totalFrames / fps) % 60;
    var m = Math.floor(totalFrames / (fps * 60)) % 60;
    var h = Math.floor(totalFrames / (fps * 3600));
    return pad2(h) + ':' + pad2(m) + ':' + pad2(s) + ':' + pad2(f);
  }

  /* Parse "12.5", "1:23", "01:02:03.5", "01:02:03:15" (frames at fps). */
  function parseTimecode(text, fps) {
    if (text === null || text === undefined) return null;
    var t = String(text).trim();
    if (!t) return null;
    if (/^-?\d+(\.\d+)?$/.test(t)) return Math.max(0, parseFloat(t));
    var parts = t.split(':');
    if (parts.length < 2 || parts.length > 4) return null;
    var vals = [];
    for (var i = 0; i < parts.length; i++) {
      var v = parseFloat(parts[i]);
      if (!isFinite(v) || v < 0) return null;
      vals.push(v);
    }
    fps = clamp(Math.round(num(fps, 30)) || 30, 1, 240);
    if (vals.length === 2) return vals[0] * 60 + vals[1];
    if (vals.length === 3) return vals[0] * 3600 + vals[1] * 60 + vals[2];
    return vals[0] * 3600 + vals[1] * 60 + vals[2] + vals[3] / fps;
  }

  function formatBytes(bytes) {
    bytes = Math.max(0, num(bytes, 0));
    if (bytes < 1024) return Math.round(bytes) + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / 1048576).toFixed(2) + ' MB';
    return (bytes / 1073741824).toFixed(2) + ' GB';
  }

  function escapeHtml(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function hashColor(str) {
    var h = 0;
    var s = String(str || 'clip');
    for (var i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    var hue = Math.abs(h) % 360;
    return 'hsl(' + hue + ',52%,42%)';
  }

  function debounce(fn, wait) {
    var timer = null;
    return function () {
      var args = arguments;
      var self = this;
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () { timer = null; fn.apply(self, args); }, wait || 200);
    };
  }

  function lerp(a, b, t) { return a + (b - a) * t; }

  var EASINGS = {
    linear: { name: '線性', fn: function (t) { return t; } },
    easeIn: { name: '緩入', fn: function (t) { return t * t; } },
    easeOut: { name: '緩出', fn: function (t) { return 1 - (1 - t) * (1 - t); } },
    easeInOut: {
      name: '緩入緩出',
      fn: function (t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }
    },
    hold: { name: '保持（階梯）', fn: function (t) { return t >= 1 ? 1 : 0; } },
    smooth: { name: '平滑', fn: function (t) { return t * t * (3 - 2 * t); } }
  };

  function easeValue(name, t) {
    var e = EASINGS[name] || EASINGS.linear;
    return e.fn(clamp(t, 0, 1));
  }

  /* ============================ data model ============================ */
  /* Canonical clip:
     {id, sourceId, name, trackId, start, in, out, speed, opacity, volume,
      transform:{x,y,scale,rotation}, filterId, filterAmount(0..1),
      transitionIn:{id,duration}, transitionOut:{id,duration},
      text, textStyle:{fontSize,color,background,align,bold,outline,position},
      blend, flipX, flipY, reverse, color, params,
      keyframes:[{id,time(clip-relative),prop,property,value,easing}]}
     Canonical track: {id,name,type,hidden,muted,locked,height,clips:[]}
     Canonical project: {id,name,width,height,fps,background,tracks,markers} */

  var KF_PROPS = [
    { id: 'opacity', name: '不透明度', min: 0, max: 1, step: 0.01, unit: '' },
    { id: 'x', name: '位置 X', min: -960, max: 960, step: 1, unit: 'px' },
    { id: 'y', name: '位置 Y', min: -540, max: 540, step: 1, unit: 'px' },
    { id: 'scale', name: '縮放', min: 0.05, max: 4, step: 0.01, unit: '×' },
    { id: 'rotation', name: '旋轉', min: -180, max: 180, step: 0.5, unit: '°' },
    { id: 'volume', name: '音量', min: 0, max: 1.5, step: 0.01, unit: '' },
    { id: 'filterAmount', name: '濾鏡強度', min: 0, max: 1, step: 0.01, unit: '' }
  ];

  function kfPropDef(id) {
    for (var i = 0; i < KF_PROPS.length; i++) if (KF_PROPS[i].id === id) return KF_PROPS[i];
    return KF_PROPS[0];
  }

  var RESOLUTIONS = [
    { id: '854x480', name: '480p（854×480）', width: 854, height: 480 },
    { id: '1280x720', name: '720p HD（1280×720）', width: 1280, height: 720 },
    { id: '1920x1080', name: '1080p Full HD（1920×1080）', width: 1920, height: 1080 },
    { id: '2560x1440', name: '1440p QHD（2560×1440）', width: 2560, height: 1440 },
    { id: '1080x1080', name: '方形 1:1（1080×1080）', width: 1080, height: 1080 },
    { id: '1080x1350', name: '直式 4:5（1080×1350）', width: 1080, height: 1350 },
    { id: '1080x1920', name: '直式 9:16（1080×1920）', width: 1080, height: 1920 },
    { id: '2048x858', name: '電影寬銀幕（2048×858）', width: 2048, height: 858 }
  ];

  var BLEND_MODES = [
    { id: 'source-over', name: '正常' },
    { id: 'multiply', name: '色彩增值' },
    { id: 'screen', name: '濾色' },
    { id: 'overlay', name: '覆蓋' },
    { id: 'darken', name: '變暗' },
    { id: 'lighten', name: '變亮' },
    { id: 'color-dodge', name: '加亮顏色' },
    { id: 'color-burn', name: '加深顏色' },
    { id: 'hard-light', name: '強光' },
    { id: 'soft-light', name: '柔光' },
    { id: 'difference', name: '差異化' },
    { id: 'exclusion', name: '排除' },
    { id: 'hue', name: '色相' },
    { id: 'saturation', name: '飽和度' },
    { id: 'color', name: '顏色' },
    { id: 'luminosity', name: '明度' }
  ];

  var TEXT_PRESETS = [
    {
      id: 'title', name: '主標題', text: '影片標題', duration: 4,
      style: { fontSize: 92, color: '#ffffff', background: 'transparent', align: 'center', bold: true, outline: true, position: 'center' }
    },
    {
      id: 'subtitle', name: '字幕', text: '在這裡輸入字幕文字', duration: 3,
      style: { fontSize: 44, color: '#ffffff', background: 'rgba(0,0,0,0.55)', align: 'center', bold: false, outline: false, position: 'bottom' }
    },
    {
      id: 'lower-third', name: '人名條', text: '姓名｜職稱', duration: 4,
      style: { fontSize: 48, color: '#ffffff', background: 'rgba(16,42,86,0.82)', align: 'left', bold: true, outline: false, position: 'lower-left' }
    },
    {
      id: 'chapter', name: '章節卡', text: '第一章', duration: 3,
      style: { fontSize: 76, color: '#f5c86b', background: 'transparent', align: 'center', bold: true, outline: true, position: 'center' }
    },
    {
      id: 'quote', name: '引言', text: '「一句值得記住的話」', duration: 5,
      style: { fontSize: 54, color: '#fdf6e3', background: 'transparent', align: 'center', bold: false, outline: true, position: 'center' }
    },
    {
      id: 'credits', name: '片尾字幕', text: '導演　WhiskyBoss\n攝影　WhiskyBoss\n剪輯　WhiskyBoss', duration: 6,
      style: { fontSize: 40, color: '#e8ecf4', background: 'transparent', align: 'center', bold: false, outline: false, position: 'center' }
    },
    {
      id: 'big-number', name: '大數字', text: '1002', duration: 3,
      style: { fontSize: 180, color: '#ffd166', background: 'transparent', align: 'center', bold: true, outline: true, position: 'center' }
    },
    {
      id: 'warning', name: '警示文字', text: '注意：示意內容', duration: 3,
      style: { fontSize: 52, color: '#ffffff', background: 'rgba(160,32,32,0.85)', align: 'center', bold: true, outline: false, position: 'top' }
    }
  ];

  var EFFECT_PRESETS = [
    { id: 'none', name: '無效果', filterId: 'none', amount: 0, opacity: 1 },
    { id: 'cinematic', name: '電影感', filterId: 'contrast', amount: 0.55, opacity: 1 },
    { id: 'vintage', name: '復古底片', filterId: 'sepia', amount: 0.75, opacity: 1 },
    { id: 'mono', name: '黑白紀實', filterId: 'grayscale', amount: 1, opacity: 1 },
    { id: 'vivid', name: '鮮豔色彩', filterId: 'saturate', amount: 0.8, opacity: 1 },
    { id: 'dreamy', name: '夢幻柔焦', filterId: 'blur', amount: 0.35, opacity: 0.92 },
    { id: 'cold', name: '冷調夜景', filterId: 'hue', amount: 0.45, opacity: 1 },
    { id: 'warm', name: '暖陽午後', filterId: 'sepia', amount: 0.35, opacity: 1 },
    { id: 'ghost', name: '半透明疊影', filterId: 'none', amount: 0, opacity: 0.5 },
    { id: 'noir', name: '黑色電影', filterId: 'grayscale', amount: 1, opacity: 1 }
  ];

  function defaultTextStyle() {
    return {
      fontSize: 56, color: '#ffffff', background: 'rgba(0,0,0,0.45)',
      align: 'center', bold: true, outline: true, position: 'bottom',
      fontFamily: '"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif',
      lineHeight: 1.25, letterSpacing: 0
    };
  }

  function defaultTransform() { return { x: 0, y: 0, scale: 1, rotation: 0 }; }

  function makeClip(opts) {
    opts = opts || {};
    var dur = Math.max(0.1, num(opts.duration, 4));
    var clip = {
      id: opts.id || uid('clip'),
      sourceId: opts.sourceId || 'text',
      name: opts.name || '未命名片段',
      trackId: opts.trackId || null,
      start: Math.max(0, num(opts.start, 0)),
      in: Math.max(0, num(opts.in, 0)),
      out: 0,
      speed: clamp(num(opts.speed, 1) || 1, 0.05, 16),
      opacity: clamp(num(opts.opacity, 1), 0, 1),
      volume: clamp(num(opts.volume, 1), 0, 1.5),
      transform: Object.assign(defaultTransform(), isObj(opts.transform) ? opts.transform : {}),
      filterId: opts.filterId || 'none',
      filterAmount: clamp(num(opts.filterAmount, 0), 0, 1),
      transitionIn: normalizeTransition(opts.transitionIn),
      transitionOut: normalizeTransition(opts.transitionOut),
      text: opts.text || '',
      textStyle: Object.assign(defaultTextStyle(), isObj(opts.textStyle) ? opts.textStyle : {}),
      blend: opts.blend || 'source-over',
      flipX: !!opts.flipX,
      flipY: !!opts.flipY,
      reverse: !!opts.reverse,
      color: opts.color || null,
      params: isObj(opts.params) ? deepClone(opts.params) : {},
      keyframes: Array.isArray(opts.keyframes) ? deepClone(opts.keyframes) : []
    };
    clip.out = opts.out !== undefined ? Math.max(clip.in + 0.05, num(opts.out, clip.in + dur))
      : clip.in + dur * clip.speed;
    return clip;
  }

  function normalizeTransition(t) {
    if (!t) return { id: 'none', duration: 0.5 };
    if (typeof t === 'string') return { id: t, duration: 0.5 };
    if (isObj(t)) {
      return {
        id: t.id || t.type || t.transitionId || 'none',
        duration: clamp(num(t.duration, 0.5), 0, 10)
      };
    }
    return { id: 'none', duration: 0.5 };
  }

  function clipDuration(clip) {
    if (!clip) return 0;
    var span = Math.max(0.01, num(clip.out, 0) - num(clip.in, 0));
    return span / clamp(num(clip.speed, 1) || 1, 0.05, 16);
  }

  function clipEnd(clip) { return num(clip && clip.start, 0) + clipDuration(clip); }

  /* Coerce any core-shaped clip into canonical fields (in place, additive). */
  function normalizeClip(clip, trackId) {
    if (!isObj(clip)) return clip;
    if (!clip.id) clip.id = uid('clip');
    if (clip.sourceId === undefined) clip.sourceId = clip.source || clip.source_id || 'text';
    if (clip.name === undefined) clip.name = clip.title || clip.label || String(clip.sourceId);
    if (clip.trackId === undefined && trackId) clip.trackId = trackId;
    if (clip.start === undefined) {
      clip.start = num(clip.startTime !== undefined ? clip.startTime : clip.timelineStart, 0);
    }
    clip.start = Math.max(0, num(clip.start, 0));
    if (clip.in === undefined) {
      clip.in = num(clip.inPoint !== undefined ? clip.inPoint
        : (clip.sourceIn !== undefined ? clip.sourceIn : clip.trimIn), 0);
    }
    clip.in = Math.max(0, num(clip.in, 0));
    clip.speed = clamp(num(clip.speed, 1) || 1, 0.05, 16);
    if (clip.out === undefined) {
      var d = num(clip.duration !== undefined ? clip.duration : clip.length, 4);
      clip.out = clip.in + Math.max(0.05, d) * clip.speed;
    }
    if (clip.out <= clip.in) clip.out = clip.in + 0.05;
    clip.opacity = clamp(num(clip.opacity, 1), 0, 1);
    clip.volume = clamp(num(clip.volume, 1), 0, 1.5);
    if (!isObj(clip.transform)) clip.transform = defaultTransform();
    var tr = clip.transform;
    tr.x = num(tr.x !== undefined ? tr.x : tr.translateX, 0);
    tr.y = num(tr.y !== undefined ? tr.y : tr.translateY, 0);
    tr.scale = clamp(num(tr.scale, 1) || 1, 0.01, 16);
    tr.rotation = num(tr.rotation !== undefined ? tr.rotation : tr.rotate, 0);
    if (clip.filterId === undefined) clip.filterId = clip.filter || 'none';
    var fa = num(clip.filterAmount, 0);
    clip.filterAmount = clamp(fa > 1 ? fa / 100 : fa, 0, 1);
    clip.transitionIn = normalizeTransition(clip.transitionIn || clip.transition);
    clip.transitionOut = normalizeTransition(clip.transitionOut);
    if (clip.text === undefined) clip.text = '';
    if (!isObj(clip.textStyle)) clip.textStyle = defaultTextStyle();
    else clip.textStyle = Object.assign(defaultTextStyle(), clip.textStyle);
    if (!clip.blend) clip.blend = 'source-over';
    if (!isObj(clip.params)) clip.params = {};
    if (!Array.isArray(clip.keyframes)) clip.keyframes = [];
    clip.keyframes.forEach(function (kf) {
      if (!isObj(kf)) return;
      if (!kf.id) kf.id = uid('kf');
      kf.prop = kf.prop || kf.property || 'opacity';
      kf.property = kf.prop;
      kf.time = Math.max(0, num(kf.time, 0));
      kf.value = num(kf.value, 0);
      if (!kf.easing) kf.easing = 'linear';
    });
    return clip;
  }

  function makeTrack(opts) {
    opts = opts || {};
    return {
      id: opts.id || uid('track'),
      name: opts.name || '影片軌',
      type: opts.type || 'video',
      hidden: !!opts.hidden,
      muted: !!opts.muted,
      locked: !!opts.locked,
      height: clamp(num(opts.height, 56), 32, 140),
      clips: Array.isArray(opts.clips) ? opts.clips : []
    };
  }

  function normalizeTrack(track, index) {
    if (!isObj(track)) return makeTrack({ name: '軌道 ' + (index + 1) });
    if (!track.id) track.id = uid('track');
    if (!track.name) track.name = '軌道 ' + (index + 1);
    if (!track.type) track.type = /text|字幕|文字/.test(String(track.name)) ? 'text' : 'video';
    track.hidden = !!track.hidden;
    track.muted = !!track.muted;
    track.locked = !!track.locked;
    track.height = clamp(num(track.height, 56), 32, 140);
    if (!Array.isArray(track.clips)) track.clips = [];
    track.clips.forEach(function (c) { normalizeClip(c, track.id); });
    track.clips.sort(function (a, b) { return a.start - b.start; });
    return track;
  }

  function makeProject(opts) {
    opts = opts || {};
    var p = {
      id: opts.id || uid('project'),
      name: opts.name || '未命名專案',
      width: clamp(Math.round(num(opts.width, 1280)) || 1280, 16, 7680),
      height: clamp(Math.round(num(opts.height, 720)) || 720, 16, 4320),
      fps: clamp(Math.round(num(opts.fps, 30)) || 30, 1, 240),
      background: opts.background || '#000000',
      tracks: [],
      markers: Array.isArray(opts.markers) ? deepClone(opts.markers) : [],
      createdAt: opts.createdAt || Date.now(),
      modifiedAt: Date.now(),
      version: 1
    };
    if (Array.isArray(opts.tracks) && opts.tracks.length) {
      p.tracks = opts.tracks.map(function (t, i) { return normalizeTrack(deepClone(t), i); });
    } else {
      p.tracks = [
        makeTrack({ name: '文字軌 T1', type: 'text' }),
        makeTrack({ name: '影片軌 V2', type: 'video' }),
        makeTrack({ name: '影片軌 V1', type: 'video' })
      ];
    }
    return p;
  }

  /* Accept core project shapes: tracks[].clips, or flat project.clips. */
  function normalizeProject(project) {
    if (!isObj(project)) return null;
    if (!project.id) project.id = uid('project');
    if (!project.name) project.name = project.title || '未命名專案';
    project.width = clamp(Math.round(num(project.width, 1280)) || 1280, 16, 7680);
    project.height = clamp(Math.round(num(project.height, 720)) || 720, 16, 4320);
    project.fps = clamp(Math.round(num(project.fps, 30)) || 30, 1, 240);
    if (!project.background) project.background = '#000000';
    if (!Array.isArray(project.tracks)) project.tracks = [];
    if (Array.isArray(project.clips) && project.clips.length && !project.tracks.length) {
      var byTrack = {};
      project.clips.forEach(function (c) {
        var key = c.trackId || c.track || 'main';
        if (!byTrack[key]) byTrack[key] = [];
        byTrack[key].push(c);
      });
      Object.keys(byTrack).forEach(function (key, i) {
        project.tracks.push({ id: String(key), name: '軌道 ' + (i + 1), clips: byTrack[key] });
      });
      delete project.clips;
    }
    if (!project.tracks.length) {
      project.tracks = [makeTrack({ name: '影片軌 V1', type: 'video' })];
    }
    project.tracks = project.tracks.map(function (t, i) { return normalizeTrack(t, i); });
    if (!Array.isArray(project.markers)) project.markers = [];
    project.markers.forEach(function (m) {
      if (!m.id) m.id = uid('marker');
      m.time = Math.max(0, num(m.time, 0));
      if (!m.label) m.label = '標記';
      if (!m.color) m.color = '#f5b942';
    });
    project.markers.sort(function (a, b) { return a.time - b.time; });
    return project;
  }

  function projectDurationLocal(project) {
    var end = 0;
    if (!project || !Array.isArray(project.tracks)) return 0;
    project.tracks.forEach(function (track) {
      (track.clips || []).forEach(function (clip) {
        end = Math.max(end, clipEnd(clip));
      });
    });
    return end;
  }

  function allClips(project) {
    var out = [];
    if (!project) return out;
    (project.tracks || []).forEach(function (track) {
      (track.clips || []).forEach(function (clip) { out.push({ track: track, clip: clip }); });
    });
    return out;
  }

  function findClip(project, clipId) {
    var found = null;
    allClips(project).forEach(function (entry) {
      if (entry.clip.id === clipId) found = entry;
    });
    return found;
  }

  function findTrack(project, trackId) {
    if (!project) return null;
    for (var i = 0; i < (project.tracks || []).length; i++) {
      if (project.tracks[i].id === trackId) return project.tracks[i];
    }
    return null;
  }

  function clipBaseValue(clip, prop) {
    if (prop === 'opacity') return clip.opacity;
    if (prop === 'volume') return clip.volume;
    if (prop === 'filterAmount') return clip.filterAmount;
    if (prop === 'x') return clip.transform.x;
    if (prop === 'y') return clip.transform.y;
    if (prop === 'scale') return clip.transform.scale;
    if (prop === 'rotation') return clip.transform.rotation;
    return 0;
  }

  function setClipBaseValue(clip, prop, value) {
    var def = kfPropDef(prop);
    value = clamp(num(value, 0), def.min, def.max);
    if (prop === 'opacity') clip.opacity = value;
    else if (prop === 'volume') clip.volume = value;
    else if (prop === 'filterAmount') clip.filterAmount = value;
    else if (prop === 'x') clip.transform.x = value;
    else if (prop === 'y') clip.transform.y = value;
    else if (prop === 'scale') clip.transform.scale = value;
    else if (prop === 'rotation') clip.transform.rotation = value;
    return value;
  }

  /* Interpolated property value at clip-relative time relT. */
  function keyframeValue(clip, prop, relT) {
    var base = clipBaseValue(clip, prop);
    var kfs = (clip.keyframes || []).filter(function (k) { return k.prop === prop; })
      .slice().sort(function (a, b) { return a.time - b.time; });
    if (!kfs.length) return base;
    if (relT <= kfs[0].time) return kfs[0].value;
    var last = kfs[kfs.length - 1];
    if (relT >= last.time) return last.value;
    for (var i = 0; i < kfs.length - 1; i++) {
      var a = kfs[i];
      var b = kfs[i + 1];
      if (relT >= a.time && relT <= b.time) {
        var span = Math.max(0.0001, b.time - a.time);
        var t = easeValue(b.easing || a.easing, (relT - a.time) / span);
        return lerp(a.value, b.value, t);
      }
    }
    return base;
  }

  function transitionFactor(clip, relT, dur) {
    var factor = 1;
    var tin = clip.transitionIn || { id: 'none', duration: 0 };
    var tout = clip.transitionOut || { id: 'none', duration: 0 };
    if (tin.id && tin.id !== 'none' && tin.duration > 0 && relT < tin.duration) {
      factor *= clamp(relT / tin.duration, 0, 1);
    }
    var remain = dur - relT;
    if (tout.id && tout.id !== 'none' && tout.duration > 0 && remain < tout.duration) {
      factor *= clamp(remain / tout.duration, 0, 1);
    }
    return factor;
  }

  /* Local evaluateFrame fallback: bottom track first (array order is
     top-row-first in the UI, so iterate in reverse). */
  function evaluateLocal(project, t) {
    var layers = [];
    if (!project) return layers;
    var tracks = (project.tracks || []).slice().reverse();
    tracks.forEach(function (track) {
      if (track.hidden) return;
      (track.clips || []).forEach(function (clip) {
        var dur = clipDuration(clip);
        var rel = t - clip.start;
        if (rel < 0 || rel >= dur) return;
        var srcT = clip.reverse
          ? clip.out - rel * clip.speed
          : clip.in + rel * clip.speed;
        var opacity = keyframeValue(clip, 'opacity', rel) * transitionFactor(clip, rel, dur);
        layers.push({
          clipId: clip.id,
          trackId: track.id,
          sourceId: clip.sourceId,
          sourceTime: Math.max(0, srcT),
          opacity: clamp(opacity, 0, 1),
          volume: track.muted ? 0 : keyframeValue(clip, 'volume', rel),
          transform: {
            x: keyframeValue(clip, 'x', rel),
            y: keyframeValue(clip, 'y', rel),
            scale: keyframeValue(clip, 'scale', rel),
            rotation: keyframeValue(clip, 'rotation', rel)
          },
          filterId: clip.filterId,
          filterAmount: keyframeValue(clip, 'filterAmount', rel),
          text: clip.text || '',
          blend: clip.blend,
          flipX: clip.flipX,
          flipY: clip.flipY,
          clip: clip
        });
      });
    });
    return layers;
  }

  /* ==================== fallback procedural sources ==================== */
  /* Used only when KOS.pro.video.SOURCES is unavailable. Every source is
     procedural 示意素材 drawn with canvas paths; render(ctx,w,h,t,params). */

  function grad(ctx, w, h, stops, vertical) {
    var g = vertical === false ? ctx.createLinearGradient(0, 0, w, 0)
      : ctx.createLinearGradient(0, 0, 0, h);
    stops.forEach(function (s) { g.addColorStop(s[0], s[1]); });
    return g;
  }

  function seededRand(seed) {
    var s = Math.floor(Math.abs(seed) * 100000) % 2147483647;
    if (s <= 0) s += 2147483646;
    return function () {
      s = (s * 16807) % 2147483647;
      return (s - 1) / 2147483646;
    };
  }

  var FALLBACK_SOURCES = [
    {
      id: 'fb-sunset', name: '夕陽山景（示意）', category: '風景', duration: 12, icon: '🌇',
      description: '程序化夕陽、山巒與雲層，示意素材。',
      render: function (ctx, w, h, t) {
        ctx.fillStyle = grad(ctx, w, h, [[0, '#2b1055'], [0.45, '#7597de'], [0.72, '#ff9a5a'], [1, '#ffd194']]);
        ctx.fillRect(0, 0, w, h);
        var sunY = h * 0.62 - Math.sin(Math.min(1, t / 12) * Math.PI) * h * 0.08;
        var glow = ctx.createRadialGradient(w * 0.5, sunY, 10, w * 0.5, sunY, w * 0.34);
        glow.addColorStop(0, 'rgba(255,236,170,0.95)');
        glow.addColorStop(0.25, 'rgba(255,180,90,0.55)');
        glow.addColorStop(1, 'rgba(255,150,80,0)');
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#fff3c4';
        ctx.beginPath(); ctx.arc(w * 0.5, sunY, h * 0.085, 0, Math.PI * 2); ctx.fill();
        var layers = [
          { base: 0.66, amp: 0.10, color: '#4a3a6b', speed: 0.6 },
          { base: 0.76, amp: 0.13, color: '#33254d', speed: 1.1 },
          { base: 0.88, amp: 0.10, color: '#1d1533', speed: 1.8 }
        ];
        layers.forEach(function (L, li) {
          ctx.fillStyle = L.color;
          ctx.beginPath();
          ctx.moveTo(0, h);
          for (var x = 0; x <= w; x += 8) {
            var y = h * L.base
              - Math.abs(Math.sin(x * 0.004 + li * 2.1 + t * 0.02 * L.speed)) * h * L.amp
              - Math.sin(x * 0.011 + li * 5) * h * 0.02;
            ctx.lineTo(x, y);
          }
          ctx.lineTo(w, h);
          ctx.closePath();
          ctx.fill();
        });
        ctx.fillStyle = 'rgba(255,255,255,0.20)';
        for (var i = 0; i < 5; i++) {
          var cx = ((i * 0.23 + t * 0.008) % 1.2 - 0.1) * w;
          var cy = h * (0.14 + i * 0.07);
          ctx.beginPath();
          ctx.ellipse(cx, cy, w * 0.11, h * 0.022, 0, 0, Math.PI * 2);
          ctx.ellipse(cx + w * 0.05, cy - h * 0.012, w * 0.07, h * 0.018, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.strokeStyle = 'rgba(20,16,40,0.8)';
        ctx.lineWidth = Math.max(1.5, h * 0.004);
        for (var b = 0; b < 6; b++) {
          var bx = ((b * 0.17 + t * 0.03) % 1.15) * w;
          var by = h * (0.2 + (b % 3) * 0.05) + Math.sin(t * 3 + b) * h * 0.008;
          var wing = Math.sin(t * 9 + b * 1.7) * h * 0.012;
          ctx.beginPath();
          ctx.moveTo(bx - h * 0.03, by + wing);
          ctx.quadraticCurveTo(bx, by - h * 0.014, bx + h * 0.03, by + wing);
          ctx.stroke();
        }
      }
    },
    {
      id: 'fb-ocean', name: '海浪（示意）', category: '風景', duration: 10, icon: '🌊',
      description: '程序化海面波浪與泡沫，示意素材。',
      render: function (ctx, w, h, t) {
        ctx.fillStyle = grad(ctx, w, h, [[0, '#bfe8ff'], [0.38, '#7ec8e3'], [0.42, '#1d7fa8'], [1, '#0a4d73']]);
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#fff8d6';
        ctx.beginPath(); ctx.arc(w * 0.82, h * 0.16, h * 0.06, 0, Math.PI * 2); ctx.fill();
        for (var row = 0; row < 7; row++) {
          var baseY = h * (0.44 + row * 0.085);
          var amp = h * (0.008 + row * 0.004);
          ctx.fillStyle = 'rgba(' + (20 + row * 8) + ',' + (110 + row * 10) + ',160,' + (0.35 + row * 0.09) + ')';
          ctx.beginPath();
          ctx.moveTo(0, h);
          for (var x = 0; x <= w; x += 6) {
            var y = baseY + Math.sin(x * 0.012 + t * (1.4 + row * 0.25) + row * 1.8) * amp
              + Math.sin(x * 0.03 - t * 2.2 + row) * amp * 0.4;
            ctx.lineTo(x, y);
          }
          ctx.lineTo(w, h);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = 'rgba(255,255,255,' + (0.25 + row * 0.08) + ')';
          ctx.lineWidth = 1.5 + row * 0.4;
          ctx.beginPath();
          for (var x2 = 0; x2 <= w; x2 += 6) {
            var y2 = baseY + Math.sin(x2 * 0.012 + t * (1.4 + row * 0.25) + row * 1.8) * amp
              + Math.sin(x2 * 0.03 - t * 2.2 + row) * amp * 0.4;
            if (x2 === 0) ctx.moveTo(x2, y2); else ctx.lineTo(x2, y2);
          }
          ctx.stroke();
        }
        var rand = seededRand(42);
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        for (var i = 0; i < 90; i++) {
          var sx = rand() * w;
          var sy = h * 0.45 + rand() * h * 0.52;
          var tw = 0.4 + 0.6 * Math.abs(Math.sin(t * 2.4 + i * 1.31));
          ctx.globalAlpha = tw * 0.7;
          ctx.fillRect(sx, sy, 2 + rand() * 7, 1.6);
        }
        ctx.globalAlpha = 1;
      }
    },
    {
      id: 'fb-city', name: '城市夜景（示意）', category: '城市', duration: 14, icon: '🌃',
      description: '程序化城市天際線、燈火與車流，示意素材。',
      render: function (ctx, w, h, t) {
        ctx.fillStyle = grad(ctx, w, h, [[0, '#050914'], [0.55, '#101c3a'], [0.8, '#24365e'], [1, '#0a0f1e']]);
        ctx.fillRect(0, 0, w, h);
        var rand = seededRand(7);
        ctx.fillStyle = '#ffffff';
        for (var s = 0; s < 140; s++) {
          var sx = rand() * w;
          var sy = rand() * h * 0.5;
          ctx.globalAlpha = 0.25 + 0.75 * Math.abs(Math.sin(t * 1.5 + s));
          ctx.fillRect(sx, sy, 1.6, 1.6);
        }
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#f4f1de';
        ctx.beginPath(); ctx.arc(w * 0.86, h * 0.15, h * 0.05, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#101c3a';
        ctx.beginPath(); ctx.arc(w * 0.885, h * 0.135, h * 0.044, 0, Math.PI * 2); ctx.fill();
        var rows = [
          { base: 0.82, color: '#16233f', seed: 11, minH: 0.18, maxH: 0.42 },
          { base: 0.9, color: '#0d1628', seed: 23, minH: 0.22, maxH: 0.55 },
          { base: 1.0, color: '#060b16', seed: 37, minH: 0.26, maxH: 0.66 }
        ];
        rows.forEach(function (row, ri) {
          var r = seededRand(row.seed);
          var x = -10;
          while (x < w + 10) {
            var bw = w * (0.035 + r() * 0.05);
            var bh = h * (row.minH + r() * (row.maxH - row.minH));
            var by = h * row.base - bh;
            ctx.fillStyle = row.color;
            ctx.fillRect(x, by, bw, bh + h * 0.02);
            if (r() > 0.72) ctx.fillRect(x + bw * 0.42, by - h * 0.035, bw * 0.08, h * 0.035);
            var cols = Math.max(2, Math.floor(bw / (w * 0.011)));
            var floors = Math.max(3, Math.floor(bh / (h * 0.035)));
            for (var cx = 0; cx < cols; cx++) {
              for (var cy = 0; cy < floors; cy++) {
                var lit = seededRand(row.seed * 1000 + Math.floor(x) + cx * 31 + cy * 57)();
                var flicker = seededRand(cx * 91 + cy * 17 + ri)() > 0.92
                  ? (Math.sin(t * 2 + cx + cy) > 0 ? 1 : 0.15) : 1;
                if (lit > 0.42) {
                  ctx.fillStyle = lit > 0.85 ? 'rgba(170,220,255,' + (0.85 * flicker) + ')'
                    : 'rgba(255,205,110,' + (0.9 * flicker) + ')';
                  ctx.fillRect(
                    x + bw * 0.12 + cx * (bw * 0.76 / cols),
                    by + bh * 0.06 + cy * (bh * 0.88 / floors),
                    bw * 0.5 / cols, bh * 0.45 / floors);
                }
              }
            }
            x += bw + w * 0.004;
          }
        });
        ctx.fillStyle = '#04070f';
        ctx.fillRect(0, h * 0.94, w, h * 0.06);
        for (var car = 0; car < 14; car++) {
          var dir = car % 2 === 0 ? 1 : -1;
          var speed = 0.06 + (car % 5) * 0.018;
          var pos = ((car * 0.173 + t * speed * dir) % 1.2 + 1.2) % 1.2 - 0.1;
          var cy2 = h * (dir > 0 ? 0.955 : 0.978);
          ctx.fillStyle = dir > 0 ? 'rgba(255,240,190,0.95)' : 'rgba(255,70,60,0.95)';
          ctx.fillRect(pos * w, cy2, w * 0.016, h * 0.006);
          ctx.fillStyle = dir > 0 ? 'rgba(255,240,190,0.22)' : 'rgba(255,70,60,0.22)';
          ctx.fillRect(pos * w - dir * w * 0.03, cy2, w * 0.03, h * 0.006);
        }
      }
    },
    {
      id: 'fb-forest', name: '森林光影（示意）', category: '風景', duration: 12, icon: '🌲',
      description: '程序化森林、光束與螢火蟲，示意素材。',
      render: function (ctx, w, h, t) {
        ctx.fillStyle = grad(ctx, w, h, [[0, '#d9f2c2'], [0.4, '#7fb069'], [1, '#1b4332']]);
        ctx.fillRect(0, 0, w, h);
        for (var beam = 0; beam < 6; beam++) {
          var bx = w * (0.12 + beam * 0.16) + Math.sin(t * 0.4 + beam) * w * 0.01;
          var bg = ctx.createLinearGradient(bx, 0, bx + w * 0.1, h);
          bg.addColorStop(0, 'rgba(255,255,210,0.34)');
          bg.addColorStop(1, 'rgba(255,255,210,0)');
          ctx.fillStyle = bg;
          ctx.beginPath();
          ctx.moveTo(bx, 0); ctx.lineTo(bx + w * 0.045, 0);
          ctx.lineTo(bx + w * 0.16, h); ctx.lineTo(bx + w * 0.05, h);
          ctx.closePath(); ctx.fill();
        }
        var rows = [
          { base: 0.86, color: '#2d6a4f', seed: 5, scale: 0.55 },
          { base: 0.95, color: '#1b4332', seed: 9, scale: 0.8 },
          { base: 1.04, color: '#081c15', seed: 13, scale: 1.15 }
        ];
        rows.forEach(function (row) {
          var r = seededRand(row.seed);
          var x = -w * 0.03;
          while (x < w * 1.03) {
            var tw = w * 0.05 * row.scale * (0.7 + r() * 0.6);
            var th = h * 0.62 * row.scale * (0.75 + r() * 0.45);
            var baseY = h * row.base;
            var sway = Math.sin(t * 0.8 + x * 0.01) * w * 0.002 * row.scale;
            ctx.fillStyle = row.color;
            ctx.fillRect(x + tw * 0.44, baseY - th * 0.22, tw * 0.12, th * 0.22);
            for (var tier = 0; tier < 4; tier++) {
              var ty = baseY - th * (0.16 + tier * 0.21);
              var twd = tw * (1 - tier * 0.2);
              ctx.beginPath();
              ctx.moveTo(x + tw / 2 + sway * tier, ty - th * 0.3);
              ctx.lineTo(x + tw / 2 - twd / 2, ty);
              ctx.lineTo(x + tw / 2 + twd / 2, ty);
              ctx.closePath(); ctx.fill();
            }
            x += tw * (0.55 + r() * 0.4);
          }
        });
        for (var f = 0; f < 46; f++) {
          var fx = (seededRand(f * 3 + 1)() + Math.sin(t * 0.5 + f) * 0.02) * w;
          var fy = h * (0.35 + seededRand(f * 7 + 2)() * 0.55) + Math.cos(t * 0.9 + f * 1.3) * h * 0.015;
          var glowA = 0.25 + 0.75 * Math.pow(Math.abs(Math.sin(t * 1.6 + f * 2.1)), 3);
          ctx.fillStyle = 'rgba(255,255,160,' + glowA + ')';
          ctx.beginPath(); ctx.arc(fx, fy, 1.6 + glowA * 1.8, 0, Math.PI * 2); ctx.fill();
        }
      }
    },
    {
      id: 'fb-particles', name: '粒子星雲（示意）', category: '特效', duration: 10, icon: '✨',
      description: '程序化粒子星雲與軌跡，示意素材。',
      render: function (ctx, w, h, t) {
        ctx.fillStyle = grad(ctx, w, h, [[0, '#070218'], [0.55, '#160b36'], [1, '#05010f']]);
        ctx.fillRect(0, 0, w, h);
        var cx = w / 2;
        var cy = h / 2;
        for (var neb = 0; neb < 5; neb++) {
          var nx = cx + Math.cos(t * 0.12 + neb * 1.26) * w * 0.2;
          var ny = cy + Math.sin(t * 0.1 + neb * 1.26) * h * 0.18;
          var hues = [265, 315, 200, 160, 25];
          var ng = ctx.createRadialGradient(nx, ny, 0, nx, ny, w * 0.3);
          ng.addColorStop(0, 'hsla(' + hues[neb] + ',90%,62%,0.30)');
          ng.addColorStop(1, 'hsla(' + hues[neb] + ',90%,50%,0)');
          ctx.fillStyle = ng;
          ctx.fillRect(0, 0, w, h);
        }
        for (var i = 0; i < 260; i++) {
          var r = seededRand(i * 13 + 4);
          var angle = r() * Math.PI * 2 + t * (0.05 + r() * 0.22);
          var radius = Math.pow(r(), 0.6) * Math.min(w, h) * 0.52;
          var px = cx + Math.cos(angle) * radius * 1.45;
          var py = cy + Math.sin(angle) * radius * 0.82;
          var size = 0.7 + r() * 2.6;
          var hue = 200 + r() * 140;
          ctx.fillStyle = 'hsla(' + hue + ',95%,' + (62 + r() * 30) + '%,' +
            (0.35 + 0.65 * Math.abs(Math.sin(t * 2 + i))) + ')';
          ctx.beginPath(); ctx.arc(px, py, size, 0, Math.PI * 2); ctx.fill();
          if (i % 9 === 0) {
            ctx.strokeStyle = 'hsla(' + hue + ',95%,75%,0.35)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(px, py);
            ctx.lineTo(px - Math.cos(angle + Math.PI / 2) * 22, py - Math.sin(angle + Math.PI / 2) * 12);
            ctx.stroke();
          }
        }
        var core = ctx.createRadialGradient(cx, cy, 0, cx, cy, h * 0.16);
        core.addColorStop(0, 'rgba(255,255,255,0.95)');
        core.addColorStop(0.35, 'rgba(190,170,255,0.45)');
        core.addColorStop(1, 'rgba(140,110,255,0)');
        ctx.fillStyle = core;
        ctx.beginPath(); ctx.arc(cx, cy, h * 0.16, 0, Math.PI * 2); ctx.fill();
      }
    },
    {
      id: 'fb-waves', name: '聲波律動（示意）', category: '特效', duration: 8, icon: '🎵',
      description: '程序化音頻波形柱與同心圓，示意素材（無實際音訊）。',
      render: function (ctx, w, h, t) {
        ctx.fillStyle = grad(ctx, w, h, [[0, '#0b1026'], [1, '#1b0f2e']]);
        ctx.fillRect(0, 0, w, h);
        var bars = 56;
        var bw = w / bars;
        for (var i = 0; i < bars; i++) {
          var level = Math.abs(Math.sin(t * 2.6 + i * 0.42)) * 0.62
            + Math.abs(Math.sin(t * 5.1 + i * 1.17)) * 0.3
            + Math.abs(Math.sin(t * 0.9 + i * 0.08)) * 0.18;
          level = Math.min(1, level);
          var bh = level * h * 0.66;
          var hue = 175 + (i / bars) * 165;
          ctx.fillStyle = 'hsl(' + hue + ',88%,60%)';
          var x = i * bw + bw * 0.18;
          var y = h * 0.82 - bh;
          if (ctx.roundRect) {
            ctx.beginPath(); ctx.roundRect(x, y, bw * 0.64, bh, bw * 0.3); ctx.fill();
          } else {
            ctx.fillRect(x, y, bw * 0.64, bh);
          }
          ctx.fillStyle = 'hsla(' + hue + ',88%,60%,0.24)';
          ctx.fillRect(x, h * 0.84, bw * 0.64, bh * 0.3);
          if (level > 0.86) {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(x, y - h * 0.018, bw * 0.64, 3);
          }
        }
        ctx.strokeStyle = 'rgba(255,255,255,0.5)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (var px = 0; px <= w; px += 4) {
          var py = h * 0.2 + Math.sin(px * 0.02 + t * 6) * h * 0.035
            * Math.sin(px * 0.004 - t * 1.7);
          if (px === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    },
    {
      id: 'fb-grid', name: '復古網格（示意）', category: '特效', duration: 10, icon: '🕹️',
      description: '程序化合成波網格與太陽，示意素材。',
      render: function (ctx, w, h, t) {
        ctx.fillStyle = grad(ctx, w, h, [[0, '#12002e'], [0.52, '#3b0f5e'], [0.58, '#12002e'], [1, '#050014']]);
        ctx.fillRect(0, 0, w, h);
        var sunR = h * 0.26;
        var sunY = h * 0.56;
        ctx.save();
        ctx.beginPath(); ctx.arc(w / 2, sunY, sunR, 0, Math.PI * 2); ctx.clip();
        ctx.fillStyle = grad(ctx, w, h, [[0, '#ffe95a'], [0.5, '#ff9a3d'], [1, '#ff2e88']]);
        ctx.fillRect(w / 2 - sunR, sunY - sunR, sunR * 2, sunR * 2);
        ctx.fillStyle = '#12002e';
        for (var stripe = 0; stripe < 6; stripe++) {
          var sy = sunY + stripe * sunR * 0.17 + ((t * 14) % (sunR * 0.17));
          ctx.fillRect(w / 2 - sunR, sy, sunR * 2, 2 + stripe * 2.2);
        }
        ctx.restore();
        var horizon = h * 0.58;
        ctx.strokeStyle = 'rgba(0,240,255,0.75)';
        ctx.lineWidth = 1.6;
        for (var v = -14; v <= 14; v++) {
          ctx.beginPath();
          ctx.moveTo(w / 2 + v * w * 0.018, horizon);
          ctx.lineTo(w / 2 + v * w * 0.16, h);
          ctx.stroke();
        }
        for (var row = 0; row < 14; row++) {
          var p = ((row / 14) + (t * 0.24) % (1 / 14) * 1) % 1;
          var y = horizon + Math.pow(p, 2.1) * (h - horizon);
          ctx.strokeStyle = 'rgba(255,46,180,' + (0.25 + p * 0.7) + ')';
          ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
        }
        var rand = seededRand(99);
        ctx.fillStyle = '#ffffff';
        for (var s = 0; s < 90; s++) {
          ctx.globalAlpha = 0.3 + rand() * 0.7;
          ctx.fillRect(rand() * w, rand() * horizon * 0.9, 1.7, 1.7);
        }
        ctx.globalAlpha = 1;
      }
    },
    {
      id: 'fb-rain', name: '雨窗（示意）', category: '氛圍', duration: 12, icon: '🌧️',
      description: '程序化雨滴與模糊燈光，示意素材。',
      render: function (ctx, w, h, t) {
        ctx.fillStyle = grad(ctx, w, h, [[0, '#1c2b3a'], [0.6, '#2e4356'], [1, '#101a24']]);
        ctx.fillRect(0, 0, w, h);
        var bokehColors = ['255,190,90', '120,200,255', '255,120,150', '170,255,190'];
        for (var b = 0; b < 26; b++) {
          var r = seededRand(b * 17 + 3);
          var bx = r() * w;
          var by = h * 0.25 + r() * h * 0.65;
          var br = h * (0.03 + r() * 0.085);
          var bg = ctx.createRadialGradient(bx, by, 0, bx, by, br);
          var col = bokehColors[b % bokehColors.length];
          bg.addColorStop(0, 'rgba(' + col + ',0.5)');
          bg.addColorStop(1, 'rgba(' + col + ',0)');
          ctx.fillStyle = bg;
          ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2); ctx.fill();
        }
        ctx.strokeStyle = 'rgba(210,235,255,0.5)';
        ctx.lineWidth = 1.3;
        for (var i = 0; i < 150; i++) {
          var rr = seededRand(i * 29 + 8);
          var x = rr() * (w + 80) - 40;
          var fall = (rr() + t * (0.55 + rr() * 0.5)) % 1;
          var y = fall * (h + 60) - 30;
          var len = h * (0.025 + rr() * 0.04);
          ctx.globalAlpha = 0.16 + rr() * 0.5;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x - len * 0.16, y + len);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
        for (var d = 0; d < 60; d++) {
          var rd = seededRand(d * 41 + 6);
          var dx = rd() * w;
          var dy = (rd() + Math.max(0, Math.sin(t * 0.22 + d)) * 0.05) * h;
          var dr = 1.5 + rd() * 4.5;
          var dg = ctx.createRadialGradient(dx - dr * 0.3, dy - dr * 0.3, 0, dx, dy, dr);
          dg.addColorStop(0, 'rgba(255,255,255,0.85)');
          dg.addColorStop(0.5, 'rgba(190,225,255,0.28)');
          dg.addColorStop(1, 'rgba(160,205,240,0.05)');
          ctx.fillStyle = dg;
          ctx.beginPath(); ctx.arc(dx, dy, dr, 0, Math.PI * 2); ctx.fill();
        }
      }
    },
    {
      id: 'fb-solid', name: '純色背景（示意）', category: '背景', duration: 6, icon: '🟦',
      description: '可調色相的純色背景，示意素材。',
      render: function (ctx, w, h, t, params) {
        var hue = params && params.hue !== undefined ? num(params.hue, 222) : 222;
        var drift = params && params.animate ? Math.sin(t * 0.5) * 14 : 0;
        ctx.fillStyle = grad(ctx, w, h, [
          [0, 'hsl(' + (hue + drift) + ',58%,30%)'],
          [1, 'hsl(' + (hue + 34 + drift) + ',64%,16%)']
        ]);
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = 'rgba(255,255,255,0.05)';
        var cell = Math.max(24, w / 24);
        for (var x = 0; x < w; x += cell) {
          for (var y = 0; y < h; y += cell) {
            if (((x / cell) + (y / cell)) % 2 === 0) ctx.fillRect(x, y, cell, cell);
          }
        }
      }
    },
    {
      id: 'fb-bars', name: '測試色條（示意）', category: '背景', duration: 5, icon: '📺',
      description: 'SMPTE 風格測試色條，示意素材。',
      render: function (ctx, w, h, t) {
        var colors = ['#c0c0c0', '#c0c000', '#00c0c0', '#00c000', '#c000c0', '#c00000', '#0000c0'];
        var bw = w / colors.length;
        colors.forEach(function (c, i) {
          ctx.fillStyle = c;
          ctx.fillRect(i * bw, 0, bw + 1, h * 0.68);
        });
        var lower = ['#0000c0', '#131313', '#c000c0', '#131313', '#00c0c0', '#131313', '#c0c0c0'];
        lower.forEach(function (c, i) {
          ctx.fillStyle = c;
          ctx.fillRect(i * bw, h * 0.68, bw + 1, h * 0.14);
        });
        ctx.fillStyle = '#0a0a0a';
        ctx.fillRect(0, h * 0.82, w, h * 0.18);
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 ' + Math.round(h * 0.075) + 'px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(formatTimecode(t), w / 2, h * 0.91);
        var scanX = ((t * 0.22) % 1) * w;
        ctx.fillStyle = 'rgba(255,255,255,0.22)';
        ctx.fillRect(scanX, 0, 3, h * 0.82);
      }
    },
    {
      id: 'fb-countdown', name: '倒數計時（示意）', category: '特效', duration: 5, icon: '⏱️',
      description: '老電影風格倒數 leader，示意素材。',
      render: function (ctx, w, h, t) {
        ctx.fillStyle = '#181818';
        ctx.fillRect(0, 0, w, h);
        var cx = w / 2;
        var cy = h / 2;
        var R = Math.min(w, h) * 0.42;
        ctx.strokeStyle = 'rgba(255,255,255,0.75)';
        ctx.lineWidth = 2;
        [1, 0.78, 0.56].forEach(function (k) {
          ctx.beginPath(); ctx.arc(cx, cy, R * k, 0, Math.PI * 2); ctx.stroke();
        });
        ctx.beginPath();
        ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy);
        ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R);
        ctx.stroke();
        var sweep = (t % 1) * Math.PI * 2 - Math.PI / 2;
        ctx.fillStyle = 'rgba(255,255,255,0.13)';
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, R, -Math.PI / 2, sweep);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(sweep) * R, cy + Math.sin(sweep) * R);
        ctx.stroke();
        var remain = Math.max(0, Math.ceil(5 - t));
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 ' + Math.round(R * 0.95) + 'px Georgia,serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(remain), cx, cy + R * 0.03);
        var rand = seededRand(Math.floor(t * 24) + 1);
        ctx.fillStyle = 'rgba(255,255,255,0.5)';
        for (var i = 0; i < 70; i++) ctx.fillRect(rand() * w, rand() * h, 1.5, 1.5);
        ctx.fillStyle = 'rgba(0,0,0,0.55)';
        ctx.fillRect(0, 0, w, h * 0.055);
        ctx.fillRect(0, h * 0.945, w, h * 0.055);
      }
    },
    {
      id: 'text', name: '文字片段', category: '文字', duration: 4, icon: '🔤',
      description: '可編輯文字、字幕與標題卡。',
      render: function () { /* text is drawn by the UI layer renderer */ }
    }
  ];

  var FALLBACK_FILTERS = [
    { id: 'none', name: '無濾鏡', css: function () { return 'none'; } },
    { id: 'grayscale', name: '黑白', css: function (a) { return 'grayscale(' + a + ')'; } },
    { id: 'sepia', name: '復古棕褐', css: function (a) { return 'sepia(' + a + ')'; } },
    { id: 'saturate', name: '飽和度', css: function (a) { return 'saturate(' + (1 + a * 1.6) + ')'; } },
    { id: 'desaturate', name: '低飽和', css: function (a) { return 'saturate(' + (1 - a * 0.85) + ')'; } },
    { id: 'contrast', name: '對比', css: function (a) { return 'contrast(' + (1 + a * 0.9) + ') brightness(' + (1 - a * 0.08) + ')'; } },
    { id: 'brightness', name: '亮度', css: function (a) { return 'brightness(' + (1 + a * 0.8) + ')'; } },
    { id: 'darken', name: '暗角氛圍', css: function (a) { return 'brightness(' + (1 - a * 0.45) + ') contrast(' + (1 + a * 0.25) + ')'; } },
    { id: 'blur', name: '模糊', css: function (a) { return 'blur(' + (a * 9).toFixed(2) + 'px)'; } },
    { id: 'hue', name: '色相偏移', css: function (a) { return 'hue-rotate(' + Math.round(a * 180) + 'deg)'; } },
    { id: 'invert', name: '負片', css: function (a) { return 'invert(' + a + ')'; } },
    {
      id: 'cinematic', name: '電影調色',
      css: function (a) {
        return 'contrast(' + (1 + a * 0.45) + ') saturate(' + (1 - a * 0.22) +
          ') sepia(' + (a * 0.18) + ') brightness(' + (1 - a * 0.05) + ')';
      }
    },
    {
      id: 'warm', name: '暖色調',
      css: function (a) { return 'sepia(' + (a * 0.45) + ') saturate(' + (1 + a * 0.35) + ') brightness(' + (1 + a * 0.06) + ')'; }
    },
    {
      id: 'cold', name: '冷色調',
      css: function (a) { return 'hue-rotate(' + Math.round(a * 24) + 'deg) saturate(' + (1 - a * 0.18) + ') brightness(' + (1 + a * 0.03) + ')'; }
    }
  ];

  var FALLBACK_TRANSITIONS = [
    { id: 'none', name: '無轉場' },
    { id: 'fade', name: '淡入淡出' },
    { id: 'dissolve', name: '交叉溶解' },
    { id: 'slide-left', name: '向左滑入' },
    { id: 'slide-right', name: '向右滑入' },
    { id: 'slide-up', name: '向上滑入' },
    { id: 'zoom', name: '縮放進入' },
    { id: 'wipe', name: '擦除' },
    { id: 'blur-fade', name: '模糊淡入' }
  ];

  /* Normalize a core catalog (array or id->def map) into a list of defs. */
  function normalizeCatalog(raw, fallback) {
    var list = [];
    if (Array.isArray(raw)) {
      raw.forEach(function (item) {
        if (isObj(item)) list.push(item);
        else if (typeof item === 'string') list.push({ id: item, name: item });
      });
    } else if (isObj(raw)) {
      Object.keys(raw).forEach(function (key) {
        var item = raw[key];
        if (isObj(item)) {
          var copy = Object.assign({}, item);
          if (!copy.id) copy.id = key;
          list.push(copy);
        } else if (typeof item === 'function') {
          list.push({ id: key, name: key, render: item, css: item });
        } else if (typeof item === 'string') {
          list.push({ id: key, name: item });
        }
      });
    }
    if (!list.length) return fallback.slice();
    list.forEach(function (item, i) {
      if (!item.id) item.id = 'item-' + i;
      if (!item.name) item.name = item.title || item.label || String(item.id);
      if (!item.category) item.category = item.group || '一般';
      if (item.duration !== undefined) item.duration = Math.max(0.1, num(item.duration, 5));
    });
    return list;
  }

  function catalogById(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  /* Resolve a CSS filter string from a filter def at amount 0..1. */
  function filterCss(def, amount) {
    if (!def || def.id === 'none') return 'none';
    amount = clamp(num(amount, 0), 0, 1);
    if (amount <= 0.001) return 'none';
    try {
      if (typeof def.css === 'function') return String(def.css(amount) || 'none');
      if (typeof def.css === 'string') {
        return def.css.replace(/\{amount\}/g, String(amount))
          .replace(/\{percent\}/g, String(Math.round(amount * 100)));
      }
      if (typeof def.apply === 'function') return String(def.apply(amount) || 'none');
    } catch (e) { return 'none'; }
    var fb = catalogById(FALLBACK_FILTERS, def.id);
    if (fb && fb !== def) return filterCss(fb, amount);
    return 'none';
  }

  /* Transition transform offset for slide/zoom style transitions.
     progress 0..1 (0 = just started entering / about to leave). */
  function transitionOffset(transitionId, progress, entering) {
    var p = entering ? 1 - progress : progress;
    switch (transitionId) {
      case 'slide-left': return { dx: p, dy: 0, scale: 1 };
      case 'slide-right': return { dx: -p, dy: 0, scale: 1 };
      case 'slide-up': return { dx: 0, dy: p, scale: 1 };
      case 'slide-down': return { dx: 0, dy: -p, scale: 1 };
      case 'zoom': return { dx: 0, dy: 0, scale: entering ? 0.72 + progress * 0.28 : 1 + progress * 0.28 };
      default: return { dx: 0, dy: 0, scale: 1 };
    }
  }

  /* Pure helpers exposed for headless tests / other pro modules. */
  KOS.pro.videoUI = {
    version: '1.0.0',
    formatTimecode: formatTimecode,
    formatShort: formatShort,
    formatFrames: formatFrames,
    parseTimecode: parseTimecode,
    formatBytes: formatBytes,
    clamp: clamp,
    makeProject: makeProject,
    makeClip: makeClip,
    makeTrack: makeTrack,
    normalizeProject: normalizeProject,
    normalizeClip: normalizeClip,
    clipDuration: clipDuration,
    clipEnd: clipEnd,
    projectDuration: projectDurationLocal,
    evaluateLocal: evaluateLocal,
    keyframeValue: keyframeValue,
    transitionFactor: transitionFactor,
    transitionOffset: transitionOffset,
    filterCss: filterCss,
    normalizeCatalog: normalizeCatalog,
    fallbackSourceIds: FALLBACK_SOURCES.map(function (s) { return s.id; }),
    fallbackFilterIds: FALLBACK_FILTERS.map(function (f) { return f.id; }),
    fallbackTransitionIds: FALLBACK_TRANSITIONS.map(function (t) { return t.id; }),
    textPresets: TEXT_PRESETS.map(function (p) { return p.id; }),
    resolutions: RESOLUTIONS.map(function (r) { return r.id; })
  };

  /* ================================ CSS ================================ */

  var CSS_LINES = [
    '.pro-video-root{position:absolute;inset:0;display:flex;flex-direction:column;background:#10131c;color:#e8ecf4;',
    ' font:13px/1.45 "Noto Sans TC","PingFang TC","Microsoft JhengHei",system-ui,sans-serif;overflow:hidden;outline:none}',
    '.pro-video-root *{box-sizing:border-box}',
    '.pro-video-root button{font:inherit;color:inherit;background:#232a3d;border:1px solid #39435e;border-radius:6px;',
    ' padding:4px 10px;cursor:pointer;white-space:nowrap;line-height:1.35}',
    '.pro-video-root button:hover:not(:disabled){background:#2d3752;border-color:#4d5c85}',
    '.pro-video-root button:active:not(:disabled){transform:translateY(1px)}',
    '.pro-video-root button:disabled{opacity:.42;cursor:not-allowed}',
    '.pro-video-root button.pro-video-primary{background:#8a5a12;border-color:#c98a1e;color:#fff7e6}',
    '.pro-video-root button.pro-video-primary:hover:not(:disabled){background:#a56c16}',
    '.pro-video-root button.pro-video-danger{background:#5c2222;border-color:#8c3a3a}',
    '.pro-video-root button.pro-video-danger:hover:not(:disabled){background:#722b2b}',
    '.pro-video-root button.pro-video-on{background:#b97a14;border-color:#f5b942;color:#fff;',
    ' box-shadow:0 0 0 1px #f5b942 inset}',
    '.pro-video-root button.pro-video-ghost{background:transparent;border-color:transparent}',
    '.pro-video-root button.pro-video-ghost:hover:not(:disabled){background:#232a3d;border-color:#39435e}',
    '.pro-video-root input,.pro-video-root select,.pro-video-root textarea{font:inherit;color:#e8ecf4;',
    ' background:#0d1019;border:1px solid #39435e;border-radius:6px;padding:4px 8px;min-width:0}',
    '.pro-video-root input:focus,.pro-video-root select:focus,.pro-video-root textarea:focus{',
    ' outline:1px solid #f5b942;border-color:#f5b942}',
    '.pro-video-root input[type=range]{padding:0;accent-color:#f5b942;background:transparent;border:none}',
    '.pro-video-root input[type=color]{padding:1px;width:44px;height:26px;cursor:pointer}',
    '.pro-video-root input[type=checkbox]{accent-color:#f5b942;width:15px;height:15px;cursor:pointer}',
    '.pro-video-root ::-webkit-scrollbar{width:9px;height:9px}',
    '.pro-video-root ::-webkit-scrollbar-thumb{background:#39435e;border-radius:5px}',
    '.pro-video-root ::-webkit-scrollbar-thumb:hover{background:#4d5c85}',
    '.pro-video-root ::-webkit-scrollbar-track{background:transparent}',
    '.pro-video-root ::-webkit-scrollbar-corner{background:transparent}',
    /* toolbar */
    '.pro-video-toolbar{display:flex;align-items:center;gap:6px;padding:6px 10px;flex:0 0 auto;flex-wrap:wrap;',
    ' background:linear-gradient(180deg,#1e2538,#161c2b);border-bottom:1px solid #39435e}',
    '.pro-video-toolbar .pro-video-sep{width:1px;height:22px;background:#39435e;margin:0 3px;flex:0 0 auto}',
    '.pro-video-toolbar button{padding:4px 9px;font-size:12.5px}',
    '.pro-video-projname{font-size:15px;font-weight:700;color:#f5c86b;background:transparent;border:1px solid transparent;',
    ' border-radius:6px;padding:3px 7px;max-width:230px}',
    '.pro-video-projname:hover{border-color:#39435e}',
    '.pro-video-projname:focus{background:#0d1019}',
    '.pro-video-dirty{color:#f5b942;font-size:11px;min-width:52px}',
    '.pro-video-spacer{flex:1}',
    '.pro-video-corewarn{display:none;align-items:center;gap:8px;padding:5px 12px;font-size:12px;',
    ' background:#4a3410;color:#ffe1a8;border-bottom:1px solid #8a5a12;flex:0 0 auto}',
    '.pro-video-corewarn.pro-video-show{display:flex}',
    /* main split */
    '.pro-video-main{flex:1;display:flex;min-height:0}',
    '.pro-video-library{flex:0 0 218px;background:#151a29;border-right:1px solid #39435e;',
    ' display:flex;flex-direction:column;min-height:0}',
    '.pro-video-library h4,.pro-video-inspector h4{margin:10px 2px 6px;font-size:11px;color:#93a0ba;',
    ' letter-spacing:.12em;text-transform:uppercase}',
    '.pro-video-library h4:first-child{margin-top:2px}',
    '.pro-video-libhead{padding:8px 10px 6px;border-bottom:1px solid #232a3d;flex:0 0 auto}',
    '.pro-video-libhead input{width:100%}',
    '.pro-video-chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:7px}',
    '.pro-video-chip{font-size:11px;padding:2px 8px;border-radius:999px}',
    '.pro-video-chip.pro-video-on{background:#b97a14;border-color:#f5b942;color:#fff}',
    '.pro-video-libbody{flex:1;overflow-y:auto;padding:8px 10px;min-height:0}',
    '.pro-video-source{display:flex;gap:8px;align-items:center;width:100%;text-align:left;padding:5px;margin:0 0 6px;',
    ' background:#1a2033;border:1px solid #2c3550;border-radius:8px;cursor:grab}',
    '.pro-video-source:hover{border-color:#f5b942;background:#202842}',
    '.pro-video-source:active{cursor:grabbing}',
    '.pro-video-source canvas{flex:0 0 64px;width:64px;height:36px;border-radius:4px;background:#000;display:block}',
    '.pro-video-source .pro-video-smeta{flex:1;min-width:0}',
    '.pro-video-source .pro-video-sname{font-size:12.5px;font-weight:600;overflow:hidden;',
    ' text-overflow:ellipsis;white-space:nowrap}',
    '.pro-video-source .pro-video-sdesc{font-size:10.5px;color:#93a0ba;line-height:1.35;',
    ' display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}',
    '.pro-video-source .pro-video-sdur{font-size:10.5px;color:#f5c86b;font-variant-numeric:tabular-nums;flex:0 0 auto}',
    '.pro-video-presetgrid{display:grid;grid-template-columns:1fr 1fr;gap:5px}',
    '.pro-video-presetgrid button{font-size:12px;padding:6px 4px}',
    '.pro-video-libnote{font-size:11px;color:#93a0ba;line-height:1.6;margin:8px 2px}',
    /* preview column */
    '.pro-video-center{flex:1;display:flex;flex-direction:column;min-width:0;min-height:0;background:#0b0e16}',
    '.pro-video-stage{flex:1;display:flex;align-items:center;justify-content:center;min-height:0;',
    ' padding:12px;background:radial-gradient(ellipse at 50% 38%,#1a2136 0%,#0b0e16 72%);position:relative}',
    '.pro-video-screenwrap{position:relative;box-shadow:0 14px 44px rgba(0,0,0,.65);border:1px solid #39435e;',
    ' border-radius:4px;overflow:hidden;background:#000;line-height:0}',
    '.pro-video-screen{display:block;width:100%;height:100%;background:#000}',
    '.pro-video-screenlabel{position:absolute;left:8px;top:6px;font-size:10.5px;color:rgba(255,255,255,.82);',
    ' background:rgba(0,0,0,.45);padding:1px 7px;border-radius:999px;pointer-events:none;line-height:1.5}',
    '.pro-video-transport{flex:0 0 auto;padding:7px 12px 9px;background:#151a29;border-top:1px solid #232a3d}',
    '.pro-video-seekrow{display:flex;align-items:center;gap:10px}',
    '.pro-video-seek{flex:1;height:22px;cursor:pointer}',
    '.pro-video-timecode{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:15px;',
    ' font-variant-numeric:tabular-nums;color:#f5c86b;min-width:118px;text-align:center}',
    '.pro-video-timecode small{display:block;font-size:10px;color:#93a0ba;letter-spacing:.06em}',
    '.pro-video-btnrow{display:flex;align-items:center;gap:5px;margin-top:5px;flex-wrap:wrap}',
    '.pro-video-btnrow button{padding:4px 9px;font-size:12.5px}',
    '.pro-video-playbtn{font-size:16px!important;padding:4px 16px!important;min-width:58px}',
    '.pro-video-looprange{font-size:11.5px;color:#93a0ba;font-variant-numeric:tabular-nums}',
    '.pro-video-scopes{display:flex;gap:8px;align-items:stretch;margin-top:7px}',
    '.pro-video-scope{flex:1;background:#0d1019;border:1px solid #232a3d;border-radius:6px;padding:4px 7px}',
    '.pro-video-scope label{display:block;font-size:9.5px;color:#93a0ba;letter-spacing:.1em;margin-bottom:2px}',
    '.pro-video-scope canvas{width:100%;height:34px;display:block}',
    '.pro-video-meter{flex:0 0 118px}',
    '.pro-video-meterbar{height:9px;background:#1a2033;border-radius:4px;overflow:hidden;margin:3px 0}',
    '.pro-video-meterbar i{display:block;height:100%;width:0%;border-radius:4px;',
    ' background:linear-gradient(90deg,#2e9e6b 55%,#f5b942 78%,#e05f5f 96%)}',
    /* inspector */
    '.pro-video-inspector{flex:0 0 288px;background:#151a29;border-left:1px solid #39435e;',
    ' display:flex;flex-direction:column;min-height:0}',
    '.pro-video-tabs{display:flex;border-bottom:1px solid #39435e;flex:0 0 auto}',
    '.pro-video-tabs button{flex:1;border:none;border-radius:0;background:transparent;padding:8px 0;',
    ' font-size:12.5px;color:#93a0ba}',
    '.pro-video-tabs button:hover:not(:disabled){background:#1a2033;border-color:transparent}',
    '.pro-video-tabs button.pro-video-on{background:#232a3d;color:#f5c86b;box-shadow:0 -2px 0 #f5b942 inset}',
    '.pro-video-tabbody{flex:1;overflow-y:auto;padding:10px 12px;min-height:0}',
    '.pro-video-field{margin:0 0 9px}',
    '.pro-video-field>label{display:block;font-size:11.5px;color:#93a0ba;margin-bottom:3px}',
    '.pro-video-field input[type=text],.pro-video-field input[type=number],.pro-video-field select,',
    '.pro-video-field textarea{width:100%}',
    '.pro-video-field textarea{resize:vertical;min-height:52px}',
    '.pro-video-sliderrow{display:flex;align-items:center;gap:8px;margin:5px 0}',
    '.pro-video-sliderrow label{flex:0 0 72px;font-size:12px;color:#c6cede}',
    '.pro-video-sliderrow input[type=range]{flex:1}',
    '.pro-video-sliderrow .pro-video-val{flex:0 0 58px;text-align:right;font-variant-numeric:tabular-nums;',
    ' font-size:12px;color:#f5c86b}',
    '.pro-video-sliderrow input[type=number]{flex:0 0 74px;text-align:right}',
    '.pro-video-grid2{display:grid;grid-template-columns:1fr 1fr;gap:7px}',
    '.pro-video-grid3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:7px}',
    '.pro-video-checkrow{display:flex;align-items:center;gap:7px;margin:6px 0;font-size:12.5px;cursor:pointer}',
    '.pro-video-empty{padding:22px 12px;text-align:center;color:#93a0ba;line-height:1.75;font-size:12.5px}',
    '.pro-video-kv{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}',
    '.pro-video-kv td{padding:3px 4px;border-bottom:1px solid #232a3d;font-size:12.5px}',
    '.pro-video-kv td:first-child{color:#93a0ba;width:96px}',
    '.pro-video-kv td:last-child{text-align:right}',
    '.pro-video-kflist{margin:6px 0}',
    '.pro-video-kfitem{display:flex;align-items:center;gap:6px;padding:4px 7px;margin:0 0 4px;',
    ' background:#1a2033;border:1px solid #2c3550;border-radius:6px;font-size:12px;',
    ' font-variant-numeric:tabular-nums}',
    '.pro-video-kfitem .pro-video-kfdia{color:#f5b942;flex:0 0 auto}',
    '.pro-video-kfitem .pro-video-kfmeta{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.pro-video-kfitem button{padding:1px 7px;font-size:11.5px}',
    '.pro-video-kfitem.pro-video-now{border-color:#f5b942;background:#2a2416}',
    '.pro-video-swatches{display:flex;gap:5px;flex-wrap:wrap;margin:5px 0}',
    '.pro-video-swatch{width:30px;height:22px;border-radius:5px;border:1px solid #39435e;cursor:pointer;padding:0}',
    '.pro-video-swatch:hover{border-color:#f5b942}',
    '.pro-video-note{font-size:11px;color:#93a0ba;line-height:1.6;margin:7px 0}',
    '.pro-video-help{font-size:12px;color:#c6cede;line-height:1.85}',
    '.pro-video-help b{color:#e8ecf4;background:#232a3d;border:1px solid #39435e;border-radius:3px;',
    ' padding:0 5px;font-weight:600;font-size:11.5px}',
    '.pro-video-help h4{margin-top:14px}',
    /* timeline */
    '.pro-video-timeline{flex:0 0 auto;background:#121625;border-top:1px solid #39435e;display:flex;',
    ' flex-direction:column;max-height:46%}',
    '.pro-video-tltoolbar{display:flex;align-items:center;gap:5px;padding:5px 10px;flex-wrap:wrap;',
    ' border-bottom:1px solid #232a3d}',
    '.pro-video-tltoolbar button{padding:3px 9px;font-size:12px}',
    '.pro-video-tltoolbar label{font-size:11.5px;color:#93a0ba;display:flex;align-items:center;gap:5px}',
    '.pro-video-zoom{width:130px}',
    '.pro-video-tlbody{flex:1;display:flex;min-height:0;overflow:hidden}',
    '.pro-video-trackheads{flex:0 0 148px;background:#151a29;border-right:1px solid #39435e;',
    ' overflow:hidden;position:relative}',
    '.pro-video-rulercorner{height:26px;border-bottom:1px solid #232a3d;display:flex;align-items:center;',
    ' padding:0 8px;font-size:10.5px;color:#93a0ba;letter-spacing:.08em}',
    '.pro-video-trackhead{border-bottom:1px solid #232a3d;padding:5px 8px;display:flex;flex-direction:column;',
    ' justify-content:center;gap:3px;cursor:pointer}',
    '.pro-video-trackhead.pro-video-selected{background:#202842;box-shadow:2px 0 0 #f5b942 inset}',
    '.pro-video-trackhead .pro-video-thname{font-size:12px;font-weight:600;overflow:hidden;',
    ' text-overflow:ellipsis;white-space:nowrap;display:flex;gap:5px;align-items:center}',
    '.pro-video-trackhead .pro-video-thbtns{display:flex;gap:3px}',
    '.pro-video-trackhead .pro-video-thbtns button{padding:0 6px;font-size:10.5px;line-height:1.7;border-radius:4px}',
    '.pro-video-tlscroll{flex:1;overflow:auto;position:relative;min-width:0}',
    '.pro-video-tlcanvas{position:relative;min-height:100%}',
    '.pro-video-ruler{position:sticky;top:0;height:26px;background:#1a2033;border-bottom:1px solid #39435e;',
    ' z-index:6;cursor:ew-resize}',
    '.pro-video-ruler canvas{display:block}',
    '.pro-video-marker{position:absolute;top:0;width:11px;height:15px;margin-left:-5px;z-index:7;cursor:pointer;',
    ' clip-path:polygon(0 0,100% 0,100% 55%,50% 100%,0 55%)}',
    '.pro-video-lane{position:relative;border-bottom:1px solid #232a3d;',
    ' background:repeating-linear-gradient(90deg,transparent 0,transparent 59px,rgba(147,160,186,.07) 59px,rgba(147,160,186,.07) 60px)}',
    '.pro-video-lane.pro-video-selected{background-color:rgba(245,185,66,.045)}',
    '.pro-video-lane.pro-video-locked{opacity:.62}',
    '.pro-video-lane.pro-video-hiddenlane .pro-video-clip{opacity:.34;filter:grayscale(.7)}',
    '.pro-video-clip{position:absolute;top:4px;bottom:4px;border-radius:6px;overflow:hidden;cursor:grab;',
    ' border:1px solid rgba(255,255,255,.34);box-shadow:0 2px 7px rgba(0,0,0,.45);user-select:none;',
    ' -webkit-user-select:none;touch-action:none}',
    '.pro-video-clip:hover{border-color:rgba(255,255,255,.75)}',
    '.pro-video-clip.pro-video-selected{border-color:#f5b942;box-shadow:0 0 0 2px #f5b942,0 3px 10px rgba(0,0,0,.55);z-index:4}',
    '.pro-video-clip.pro-video-dragging{cursor:grabbing;opacity:.88;z-index:8}',
    '.pro-video-clip canvas.pro-video-thumb{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.55}',
    '.pro-video-clip .pro-video-clipshade{position:absolute;inset:0;',
    ' background:linear-gradient(180deg,rgba(0,0,0,.06),rgba(0,0,0,.42))}',
    '.pro-video-clip .pro-video-cliplabel{position:absolute;left:7px;right:7px;top:3px;font-size:11.5px;',
    ' font-weight:600;color:#fff;text-shadow:0 1px 3px rgba(0,0,0,.85);overflow:hidden;',
    ' text-overflow:ellipsis;white-space:nowrap;pointer-events:none}',
    '.pro-video-clip .pro-video-clipdur{position:absolute;left:7px;bottom:2px;font-size:10px;',
    ' color:rgba(255,255,255,.92);text-shadow:0 1px 3px rgba(0,0,0,.85);pointer-events:none;',
    ' font-variant-numeric:tabular-nums}',
    '.pro-video-clip .pro-video-clipbadges{position:absolute;right:5px;bottom:2px;font-size:10px;',
    ' pointer-events:none;text-shadow:0 1px 3px rgba(0,0,0,.9)}',
    '.pro-video-clip .pro-video-edge{position:absolute;top:0;bottom:0;width:9px;cursor:ew-resize;z-index:3}',
    '.pro-video-clip .pro-video-edge-l{left:0;border-radius:6px 0 0 6px}',
    '.pro-video-clip .pro-video-edge-r{right:0;border-radius:0 6px 6px 0}',
    '.pro-video-clip .pro-video-edge:hover{background:rgba(245,185,66,.55)}',
    '.pro-video-clip .pro-video-fadein,.pro-video-clip .pro-video-fadeout{position:absolute;top:0;bottom:0;',
    ' pointer-events:none;background:linear-gradient(90deg,rgba(0,0,0,.62),transparent)}',
    '.pro-video-clip .pro-video-fadein{left:0}',
    '.pro-video-clip .pro-video-fadeout{right:0;transform:scaleX(-1)}',
    '.pro-video-clip .pro-video-kfdots{position:absolute;left:0;right:0;bottom:0;height:9px;pointer-events:none}',
    '.pro-video-clip .pro-video-kfdot{position:absolute;bottom:1px;width:7px;height:7px;margin-left:-3.5px;',
    ' background:#f5b942;transform:rotate(45deg);border:1px solid rgba(0,0,0,.55)}',
    '.pro-video-playhead{position:absolute;top:0;bottom:0;width:2px;margin-left:-1px;background:#ff4757;',
    ' z-index:9;pointer-events:none;box-shadow:0 0 7px rgba(255,71,87,.8)}',
    '.pro-video-playhead::before{content:"";position:absolute;top:0;left:-6px;border:7px solid transparent;',
    ' border-top:9px solid #ff4757;border-bottom:none}',
    '.pro-video-loopregion{position:absolute;top:26px;bottom:0;background:rgba(245,185,66,.09);',
    ' border-left:1px dashed rgba(245,185,66,.75);border-right:1px dashed rgba(245,185,66,.75);',
    ' z-index:1;pointer-events:none}',
    '.pro-video-dropghost{position:absolute;top:4px;bottom:4px;border:2px dashed #f5b942;border-radius:6px;',
    ' background:rgba(245,185,66,.16);z-index:7;pointer-events:none;display:none}',
    '.pro-video-snapline{position:absolute;top:26px;bottom:0;width:1px;background:#2ee6a8;z-index:8;',
    ' pointer-events:none;display:none;box-shadow:0 0 6px rgba(46,230,168,.85)}',
    '.pro-video-tlempty{padding:16px;text-align:center;color:#93a0ba;font-size:12.5px}',
    /* status + footer */
    '.pro-video-statusbar{display:flex;align-items:center;gap:14px;padding:4px 12px;flex:0 0 auto;',
    ' background:#151a29;border-top:1px solid #232a3d;font-size:11.5px;color:#93a0ba;flex-wrap:wrap}',
    '.pro-video-statusbar .pro-video-status{flex:1;min-width:160px;overflow:hidden;',
    ' text-overflow:ellipsis;white-space:nowrap;color:#c6cede}',
    '.pro-video-statusbar .pro-video-stat{font-variant-numeric:tabular-nums;white-space:nowrap}',
    '.pro-video-footer{padding:3px 12px 5px;background:#10131c;font-size:10.5px;color:#6d7994;flex:0 0 auto}',
    /* modal + toast */
    '.pro-video-modal{position:absolute;inset:0;background:rgba(5,8,14,.66);display:flex;',
    ' align-items:center;justify-content:center;z-index:40;padding:16px}',
    '.pro-video-dialog{background:#1c2338;border:1px solid #4d5c85;border-radius:11px;',
    ' box-shadow:0 16px 48px rgba(0,0,0,.65);width:min(480px,100%);max-height:100%;overflow-y:auto;',
    ' padding:17px 19px}',
    '.pro-video-dialog h3{margin:0 0 12px;font-size:16px;color:#f5c86b}',
    '.pro-video-dialog .pro-video-dbody{font-size:13px;line-height:1.65;color:#dbe2f2}',
    '.pro-video-dialog .pro-video-dbtns{display:flex;gap:8px;justify-content:flex-end;margin-top:16px;flex-wrap:wrap}',
    '.pro-video-filelist{border:1px solid #39435e;border-radius:7px;max-height:210px;overflow-y:auto;margin:8px 0}',
    '.pro-video-filelist button{display:flex;width:100%;justify-content:space-between;gap:10px;border:none;',
    ' border-radius:0;background:transparent;padding:7px 10px;text-align:left;font-size:12.5px}',
    '.pro-video-filelist button:hover{background:#2d3752}',
    '.pro-video-filelist .pro-video-fempty{padding:14px;color:#93a0ba;font-size:12px;text-align:center}',
    '.pro-video-progress{height:12px;background:#0d1019;border:1px solid #39435e;border-radius:6px;',
    ' overflow:hidden;margin:10px 0 5px}',
    '.pro-video-progress i{display:block;height:100%;width:0%;background:linear-gradient(90deg,#c98a1e,#f5b942);',
    ' transition:width .18s ease}',
    '.pro-video-toast{position:absolute;left:50%;bottom:52px;transform:translateX(-50%) translateY(8px);',
    ' background:rgba(16,20,32,.96);border:1px solid #f5b942;color:#ffe9b8;border-radius:8px;',
    ' padding:8px 17px;font-size:13px;z-index:50;pointer-events:none;opacity:0;transition:all .25s ease;',
    ' max-width:92%;text-align:center;box-shadow:0 8px 26px rgba(0,0,0,.5)}',
    '.pro-video-toast.pro-video-show{opacity:1;transform:translateX(-50%) translateY(0)}',
    '.pro-video-fatal{padding:40px 28px;text-align:center;color:#ffb4a8;font-size:15px;line-height:1.85}',
    '@media (max-width:980px){.pro-video-library{flex-basis:172px}.pro-video-inspector{flex-basis:238px}',
    ' .pro-video-trackheads{flex-basis:112px}}',
    '@media (max-width:760px){.pro-video-library{display:none}.pro-video-inspector{flex-basis:205px}',
    ' .pro-video-scopes{display:none}.pro-video-timecode{min-width:96px;font-size:13px}}',
    '@media (max-width:560px){.pro-video-inspector{display:none}.pro-video-trackheads{flex-basis:84px}',
    ' .pro-video-trackhead .pro-video-thbtns{display:none}}'
  ];

  var cssInjected = false;
  function injectCss() {
    if (cssInjected || typeof document === 'undefined') return;
    if (document.querySelector('style[data-pro-video]')) { cssInjected = true; return; }
    var style = document.createElement('style');
    style.setAttribute('data-pro-video', '1');
    style.textContent = CSS_LINES.join('\n');
    (document.head || document.documentElement).appendChild(style);
    cssInjected = true;
  }

  /* ============================ editor app ============================ */

  function openEditor(args, win) {
    injectCss();
    args = args || {};
    var body = win && win.body ? win.body : document.body;
    body.innerHTML = '';

    function core() {
      return (KOS.pro && isObj(KOS.pro.video)) ? KOS.pro.video : null;
    }
    function coreHas(name) {
      var c = core();
      return !!(c && typeof c[name] === 'function');
    }

    var catalogs = { sources: [], filters: [], transitions: [], corePresent: false };
    function refreshCatalogs() {
      var c = core();
      catalogs.corePresent = !!c;
      catalogs.sources = normalizeCatalog(c && c.SOURCES, FALLBACK_SOURCES);
      catalogs.filters = normalizeCatalog(c && c.FILTERS, FALLBACK_FILTERS);
      catalogs.transitions = normalizeCatalog(c && c.TRANSITIONS, FALLBACK_TRANSITIONS);
      if (!catalogById(catalogs.sources, 'text')) {
        catalogs.sources.push({
          id: 'text', name: '文字片段', category: '文字', duration: 4, icon: '🔤',
          description: '可編輯文字、字幕與標題卡。',
          render: function () {}
        });
      }
      if (!catalogById(catalogs.filters, 'none')) {
        catalogs.filters.unshift({ id: 'none', name: '無濾鏡', css: function () { return 'none'; } });
      }
      if (!catalogById(catalogs.transitions, 'none')) {
        catalogs.transitions.unshift({ id: 'none', name: '無轉場' });
      }
    }
    refreshCatalogs();

    function sourceById(id) { return catalogById(catalogs.sources, id); }
    function filterById(id) { return catalogById(catalogs.filters, id); }
    function transitionById(id) { return catalogById(catalogs.transitions, id); }

    /* ------------------------------ state ------------------------------ */
    var S = {
      project: null,
      playhead: 0,
      playing: false,
      loop: true,
      loopIn: null,
      loopOut: null,
      rate: 1,
      selectedId: null,
      selectedSet: {},
      selectedTrackId: null,
      pxPerSec: 42,
      snap: true,
      guides: true,
      safeArea: false,
      showScopes: true,
      libraryQuery: '',
      libraryCat: '全部',
      inspectorTab: 'clip',
      undoStack: [],
      redoStack: [],
      clipboard: null,
      previewSourceId: null,
      previewTime: 0,
      exporting: false,
      exportCancel: false,
      rafId: 0,
      lastTick: 0,
      renderMs: 0,
      droppedFrames: 0,
      filePath: null,
      dirty: false,
      autoKf: false,
      followPlayhead: true,
      destroyed: false,
      closeConfirmed: false,
      warnedEvaluate: false,
      thumbCache: {},
      statusText: '就緒'
    };

    var R = {}; /* DOM refs */

    /* --------------------------- DOM helpers --------------------------- */
    function el(tag, cls, text) {
      var node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text !== undefined && text !== null) node.textContent = text;
      return node;
    }
    function btn(label, title, onClick, cls) {
      var b = el('button', cls || '', label);
      b.type = 'button';
      if (title) b.title = title;
      if (onClick) b.addEventListener('click', function (ev) { onClick(ev); });
      return b;
    }
    function sep() { return el('div', 'pro-video-sep'); }
    function field(labelText, control) {
      var wrap = el('div', 'pro-video-field');
      if (labelText) wrap.appendChild(el('label', '', labelText));
      wrap.appendChild(control);
      return wrap;
    }
    function textInput(value, placeholder) {
      var input = el('input');
      input.type = 'text';
      input.value = value === undefined || value === null ? '' : String(value);
      if (placeholder) input.placeholder = placeholder;
      return input;
    }
    function numberInput(value, min, max, step) {
      var input = el('input');
      input.type = 'number';
      input.value = String(value);
      if (min !== undefined) input.min = String(min);
      if (max !== undefined) input.max = String(max);
      input.step = String(step || 0.1);
      return input;
    }
    function selectInput(options, value) {
      var sel = el('select');
      options.forEach(function (opt) {
        var o = el('option', '', opt.name);
        o.value = String(opt.id);
        if (String(opt.id) === String(value)) o.selected = true;
        sel.appendChild(o);
      });
      sel.value = String(value);
      return sel;
    }
    function checkRow(labelText, checked, onChange) {
      var label = el('label', 'pro-video-checkrow');
      var box = el('input');
      box.type = 'checkbox';
      box.checked = !!checked;
      box.addEventListener('change', function () { onChange(box.checked); });
      label.appendChild(box);
      label.appendChild(el('span', '', labelText));
      label._box = box;
      return label;
    }

    /* Slider + value readout; undo snapshot taken on first input of a drag,
       pushed on change. setValue(v, phase) phase: 'input' | 'change'. */
    function sliderRow(labelText, min, max, step, value, format, setValue) {
      var row = el('div', 'pro-video-sliderrow');
      row.appendChild(el('label', '', labelText));
      var slider = el('input');
      slider.type = 'range';
      slider.min = String(min);
      slider.max = String(max);
      slider.step = String(step);
      slider.value = String(value);
      var val = el('span', 'pro-video-val', format(value));
      var pendingSnap = null;
      slider.addEventListener('input', function () {
        if (!pendingSnap) pendingSnap = snapshot(labelText);
        var v = parseFloat(slider.value);
        val.textContent = format(v);
        setValue(v, 'input');
      });
      slider.addEventListener('change', function () {
        var v = parseFloat(slider.value);
        setValue(v, 'change');
        if (pendingSnap) { pushUndoSnapshot(pendingSnap); pendingSnap = null; }
        afterChange({ inspector: false });
      });
      row.appendChild(slider);
      row.appendChild(val);
      row._slider = slider;
      row._val = val;
      return row;
    }

    function toast(msg) {
      if (!R.toast) return;
      R.toast.textContent = msg;
      R.toast.classList.add('pro-video-show');
      if (R._toastTimer) clearTimeout(R._toastTimer);
      R._toastTimer = setTimeout(function () {
        R.toast.classList.remove('pro-video-show');
      }, 2600);
    }

    function setStatus(msg) {
      S.statusText = msg;
      if (R.status) R.status.textContent = msg;
    }

    function notify(title, text) {
      toast(text || title);
      setStatus(text || title);
      if (typeof KOS.notify === 'function') {
        try { KOS.notify(title, text || '', '🎬'); } catch (e) { /* ignore */ }
      }
    }

    /* ------------------------- core adapter ------------------------- */
    /* Try a core mutation; validate with predicate; roll back on failure.
       Returns true when the core call took effect. */
    function tryCoreMutation(attempts, predicate) {
      var c = core();
      if (!c) return false;
      for (var i = 0; i < attempts.length; i++) {
        var before = JSON.stringify(S.project);
        try {
          attempts[i](c);
          normalizeProject(S.project);
          if (predicate()) return true;
        } catch (e) { /* fall through to rollback */ }
        restoreProjectJson(before);
      }
      return false;
    }

    function restoreProjectJson(json) {
      var parsed;
      try { parsed = JSON.parse(json); } catch (e) { return; }
      Object.keys(S.project).forEach(function (k) { delete S.project[k]; });
      Object.keys(parsed).forEach(function (k) { S.project[k] = parsed[k]; });
      normalizeProject(S.project);
    }

    function clipCount() { return allClips(S.project).length; }

    function coreCreateProject(opts) {
      var c = core();
      if (!c || typeof c.createProject !== 'function') return null;
      var attempts = [
        function () { return c.createProject(deepClone(opts)); },
        function () { return c.createProject(opts.name); },
        function () { return c.createProject(); }
      ];
      for (var i = 0; i < attempts.length; i++) {
        try {
          var p = attempts[i]();
          if (isObj(p)) {
            if (!p.name) p.name = opts.name;
            if (opts.width) p.width = opts.width;
            if (opts.height) p.height = opts.height;
            if (opts.fps) p.fps = opts.fps;
            return normalizeProject(p);
          }
        } catch (e) { /* try next signature */ }
      }
      return null;
    }

    function coreDemoProject() {
      var c = core();
      if (!c || typeof c.demoProject !== 'function') return null;
      try {
        var p = c.demoProject();
        if (isObj(p)) {
          normalizeProject(p);
          if (allClips(p).length) return p;
        }
      } catch (e) { /* fall back to local demo */ }
      return null;
    }

    function localDemoProject() {
      var p = makeProject({ name: '示範專案：WhiskyBoss 之旅', width: 1280, height: 720, fps: 30 });
      var textTrack = p.tracks[0];
      var v2 = p.tracks[1];
      var v1 = p.tracks[2];
      var has = function (id) { return !!sourceById(id); };
      var pick = function (preferred, fallbackIdx) {
        if (has(preferred)) return preferred;
        var list = catalogs.sources.filter(function (s) { return s.id !== 'text'; });
        return list.length ? list[Math.min(fallbackIdx, list.length - 1)].id : preferred;
      };
      function add(track, clipOpts) {
        var clip = makeClip(clipOpts);
        clip.trackId = track.id;
        track.clips.push(clip);
        return clip;
      }
      add(v1, {
        sourceId: pick('fb-sunset', 0), name: '開場夕陽（示意素材）',
        start: 0, duration: 5, transitionIn: { id: 'fade', duration: 0.8 },
        transitionOut: { id: 'dissolve', duration: 0.7 }
      });
      add(v1, {
        sourceId: pick('fb-ocean', 1), name: '海浪（示意素材）',
        start: 5, duration: 5, transitionIn: { id: 'dissolve', duration: 0.7 },
        transitionOut: { id: 'fade', duration: 0.6 }
      });
      add(v1, {
        sourceId: pick('fb-city', 2), name: '城市夜景（示意素材）',
        start: 10, duration: 6, filterId: 'cinematic', filterAmount: 0.5,
        transitionIn: { id: 'fade', duration: 0.6 },
        transitionOut: { id: 'fade', duration: 1 }
      });
      var overlay = add(v2, {
        sourceId: pick('fb-particles', 3), name: '粒子疊加（示意素材）',
        start: 10.5, duration: 4.5, opacity: 0.55, blend: 'screen',
        transitionIn: { id: 'fade', duration: 1 },
        transitionOut: { id: 'fade', duration: 1 }
      });
      overlay.keyframes = [
        { id: uid('kf'), time: 0, prop: 'scale', property: 'scale', value: 1.12, easing: 'easeOut' },
        { id: uid('kf'), time: 4.5, prop: 'scale', property: 'scale', value: 1, easing: 'linear' }
      ];
      add(textTrack, {
        sourceId: 'text', name: '主標題', start: 0.6, duration: 3.8,
        text: 'WhiskyBoss 之旅',
        textStyle: Object.assign(defaultTextStyle(), {
          fontSize: 96, position: 'center', background: 'transparent'
        }),
        transitionIn: { id: 'fade', duration: 0.6 },
        transitionOut: { id: 'fade', duration: 0.6 }
      });
      add(textTrack, {
        sourceId: 'text', name: '字幕', start: 5.4, duration: 4.2,
        text: '程序化示意素材 · 非真實拍攝畫面',
        textStyle: Object.assign(defaultTextStyle(), { fontSize: 42, position: 'bottom' }),
        transitionIn: { id: 'fade', duration: 0.4 },
        transitionOut: { id: 'fade', duration: 0.4 }
      });
      add(textTrack, {
        sourceId: 'text', name: '片尾', start: 13.2, duration: 2.6,
        text: '教學示意，非專業設計依據',
        textStyle: Object.assign(defaultTextStyle(), {
          fontSize: 46, position: 'center', background: 'transparent', color: '#f5c86b'
        }),
        transitionIn: { id: 'fade', duration: 0.5 },
        transitionOut: { id: 'fade', duration: 0.8 }
      });
      p.markers = [
        { id: uid('marker'), time: 0, label: '開場', color: '#2ee6a8' },
        { id: uid('marker'), time: 5, label: '海浪', color: '#54c8ff' },
        { id: uid('marker'), time: 10, label: '夜景', color: '#f5b942' }
      ];
      return normalizeProject(p);
    }

    function projectDuration() {
      var local = projectDurationLocal(S.project);
      var c = core();
      if (c && typeof c.projectDuration === 'function') {
        try {
          var d = Number(c.projectDuration(S.project));
          if (isFinite(d) && d >= 0) return Math.max(d, local);
        } catch (e) { /* use local */ }
      }
      return local;
    }

    function timelineDuration() {
      return Math.max(10, projectDuration() + 4, S.playhead + 2);
    }

    function evaluateAt(t) {
      var c = core();
      if (c && typeof c.evaluateFrame === 'function') {
        try {
          var layers = c.evaluateFrame(S.project, t);
          if (Array.isArray(layers)) return layers;
        } catch (e) {
          if (!S.warnedEvaluate) {
            S.warnedEvaluate = true;
            setStatus('核心 evaluateFrame 發生錯誤，已改用內建示意評估：' + (e && e.message || e));
          }
        }
      }
      return evaluateLocal(S.project, t);
    }

    function serializeProject() {
      var c = core();
      if (c && typeof c.serialize === 'function') {
        try {
          var out = c.serialize(S.project);
          if (typeof out === 'string' && out) return out;
          if (isObj(out)) return JSON.stringify(out, null, 2);
        } catch (e) { /* fall through */ }
      }
      return JSON.stringify({
        app: 'kavalan-pro-video', version: 1, savedAt: new Date().toISOString(),
        project: S.project
      }, null, 2);
    }

    function deserializeProject(data) {
      var c = core();
      if (c && typeof c.deserialize === 'function') {
        try {
          var p = c.deserialize(data);
          if (isObj(p)) return normalizeProject(p);
        } catch (e) { /* try local parse below */ }
      }
      var parsed = data;
      if (typeof data === 'string') parsed = JSON.parse(data);
      if (isObj(parsed) && isObj(parsed.project)) parsed = parsed.project;
      if (!isObj(parsed) || (!Array.isArray(parsed.tracks) && !Array.isArray(parsed.clips))) {
        throw new Error('檔案內容不是有效的影片專案（缺少 tracks）。');
      }
      return normalizeProject(parsed);
    }

    /* --------------------------- undo / redo --------------------------- */
    function snapshot(label) {
      return {
        label: label || '編輯',
        json: JSON.stringify(S.project),
        selectedId: S.selectedId,
        selectedTrackId: S.selectedTrackId,
        playhead: S.playhead
      };
    }

    function pushUndoSnapshot(snap) {
      if (!snap) return;
      if (snap.json === JSON.stringify(S.project)) return;
      S.undoStack.push(snap);
      if (S.undoStack.length > 80) S.undoStack.shift();
      S.redoStack.length = 0;
      updateUndoButtons();
    }

    function commit(label, mutator, opts) {
      var snap = snapshot(label);
      var result = mutator();
      pushUndoSnapshot(snap);
      afterChange(opts || {});
      return result;
    }

    function applySnapshot(snap) {
      restoreProjectJson(snap.json);
      S.selectedId = snap.selectedId && findClip(S.project, snap.selectedId) ? snap.selectedId : null;
      S.selectedSet = S.selectedId ? makeSet([S.selectedId]) : {};
      S.selectedTrackId = snap.selectedTrackId && findTrack(S.project, snap.selectedTrackId)
        ? snap.selectedTrackId : (S.project.tracks[0] && S.project.tracks[0].id);
      S.playhead = clamp(snap.playhead || 0, 0, Math.max(0, projectDuration()));
      afterChange({});
    }

    function makeSet(ids) {
      var set = {};
      ids.forEach(function (id) { set[id] = true; });
      return set;
    }

    function undo() {
      if (!S.undoStack.length) { toast('沒有可復原的操作'); return; }
      var snap = S.undoStack.pop();
      S.redoStack.push(snapshot('重做'));
      applySnapshot(snap);
      updateUndoButtons();
      setStatus('已復原：' + snap.label);
    }

    function redo() {
      if (!S.redoStack.length) { toast('沒有可重做的操作'); return; }
      var snap = S.redoStack.pop();
      S.undoStack.push(snapshot('復原'));
      applySnapshot(snap);
      updateUndoButtons();
      setStatus('已重做');
    }

    function updateUndoButtons() {
      if (R.undoBtn) {
        R.undoBtn.disabled = !S.undoStack.length;
        R.undoBtn.title = S.undoStack.length
          ? '復原：' + S.undoStack[S.undoStack.length - 1].label + '（Ctrl+Z）' : '復原（Ctrl+Z）';
      }
      if (R.redoBtn) R.redoBtn.disabled = !S.redoStack.length;
    }

    var autosave = debounce(function () {
      if (S.destroyed || !S.project) return;
      try {
        if (KOS.storage && typeof KOS.storage.set === 'function') {
          KOS.storage.set('pro-video-draft', {
            savedAt: Date.now(), filePath: S.filePath, project: S.project
          });
        }
      } catch (e) { /* storage unavailable: draft simply is not kept */ }
    }, 900);

    function afterChange(opts) {
      opts = opts || {};
      if (S.project) S.project.modifiedAt = Date.now();
      if (!opts.keepDirty) S.dirty = true;
      autosave();
      updateTitle();
      if (opts.timeline !== false) renderTimeline();
      if (opts.inspector !== false) renderInspector();
      if (opts.library) renderLibrary();
      updateTransport();
      renderFrame(S.playhead);
      updateStatusBar();
      updateUndoButtons();
    }

    function updateTitle() {
      var name = S.project ? S.project.name : '影片剪輯';
      if (R.projName && document.activeElement !== R.projName) R.projName.value = name;
      if (R.dirty) R.dirty.textContent = S.dirty ? '● 未存檔' : '已存檔';
      if (win && typeof win.setTitle === 'function') {
        try { win.setTitle('🎬 ' + name + (S.dirty ? ' •' : '') + ' — 影片剪輯'); } catch (e) {}
      }
    }

    /* ============================ layout ============================ */
    var root = el('div', 'pro-video-root');
    root.tabIndex = 0;
    root.setAttribute('aria-label', '影片剪輯');
    R.root = root;

    /* toolbar */
    var toolbar = el('div', 'pro-video-toolbar');
    R.projName = el('input', 'pro-video-projname');
    R.projName.type = 'text';
    R.projName.title = '專案名稱（點按編輯）';
    R.projName.addEventListener('change', function () {
      var name = R.projName.value.trim() || '未命名專案';
      commit('重新命名專案', function () { S.project.name = name; });
    });
    toolbar.appendChild(R.projName);
    R.dirty = el('span', 'pro-video-dirty', '');
    toolbar.appendChild(R.dirty);
    toolbar.appendChild(sep());
    toolbar.appendChild(btn('🆕 新專案', '建立空白專案', function () { newProjectFlow(); }));
    toolbar.appendChild(btn('🎞️ 載入示範', '載入示範專案（示意素材）', function () { loadDemoFlow(); }));
    toolbar.appendChild(btn('📂 開啟', '開啟專案 JSON（檔案或虛擬檔案系統）', function () { openProjectFlow(); }));
    toolbar.appendChild(btn('💾 存檔', '儲存到虛擬檔案系統（無 VFS 時下載 JSON）', function () { saveProjectFlow(false); }));
    toolbar.appendChild(btn('⬇️ 下載 JSON', '下載專案 JSON 檔案', function () { downloadProjectJson(); }));
    toolbar.appendChild(sep());
    R.undoBtn = btn('↩️ 復原', '復原（Ctrl+Z）', undo);
    R.redoBtn = btn('↪️ 重做', '重做（Ctrl+Y）', redo);
    toolbar.appendChild(R.undoBtn);
    toolbar.appendChild(R.redoBtn);
    toolbar.appendChild(sep());
    toolbar.appendChild(btn('✂️ 分割', '在播放頭分割選取片段（S）', function () { splitAtPlayhead(); }));
    toolbar.appendChild(btn('🗑️ 刪除', '刪除選取片段（Delete）', function () { deleteSelected(); }));
    toolbar.appendChild(btn('📋 複製片段', '複製選取片段到播放頭後（Ctrl+D）', function () { duplicateSelected(); }));
    toolbar.appendChild(sep());
    R.exportBtn = btn('🎬 匯出 WebM', '匯出 WebM 影片（需瀏覽器支援 MediaRecorder）',
      function () { exportFlow(); }, 'pro-video-primary');
    toolbar.appendChild(R.exportBtn);
    toolbar.appendChild(btn('🖼️ 匯出影格', '將目前影格存成 PNG', function () { exportFramePng(); }));
    var toolbarSpacer = el('div', 'pro-video-spacer');
    toolbar.appendChild(toolbarSpacer);
    toolbar.appendChild(btn('⌨️ 快捷鍵', '鍵盤快捷鍵說明', function () { showShortcuts(); }, 'pro-video-ghost'));
    toolbar.appendChild(btn('❓ 說明', '使用說明', function () { showHelp(); }, 'pro-video-ghost'));
    root.appendChild(toolbar);

    R.coreWarn = el('div', 'pro-video-corewarn');
    root.appendChild(R.coreWarn);

    var main = el('div', 'pro-video-main');
    root.appendChild(main);

    /* library */
    var library = el('aside', 'pro-video-library');
    var libHead = el('div', 'pro-video-libhead');
    libHead.appendChild(el('h4', '', '素材庫（示意素材）'));
    R.libSearch = textInput('', '搜尋素材…');
    R.libSearch.addEventListener('input', function () {
      S.libraryQuery = R.libSearch.value.trim().toLowerCase();
      renderLibrary();
    });
    libHead.appendChild(R.libSearch);
    R.libChips = el('div', 'pro-video-chips');
    libHead.appendChild(R.libChips);
    library.appendChild(libHead);
    R.libBody = el('div', 'pro-video-libbody');
    library.appendChild(R.libBody);
    main.appendChild(library);

    /* center: stage + transport */
    var center = el('section', 'pro-video-center');
    var stage = el('div', 'pro-video-stage');
    R.stage = stage;
    var screenWrap = el('div', 'pro-video-screenwrap');
    R.screenWrap = screenWrap;
    R.canvas = el('canvas', 'pro-video-screen');
    R.canvas.width = 960;
    R.canvas.height = 540;
    screenWrap.appendChild(R.canvas);
    R.screenLabel = el('div', 'pro-video-screenlabel', '預覽 · 示意素材');
    screenWrap.appendChild(R.screenLabel);
    stage.appendChild(screenWrap);
    center.appendChild(stage);

    var transport = el('div', 'pro-video-transport');
    var seekRow = el('div', 'pro-video-seekrow');
    R.timecode = el('div', 'pro-video-timecode');
    R.timecode.title = '點按輸入時間碼跳轉';
    R.timecode.style.cursor = 'pointer';
    R.timecode.addEventListener('click', function () { seekPrompt(); });
    seekRow.appendChild(R.timecode);
    R.seek = el('input', 'pro-video-seek');
    R.seek.type = 'range';
    R.seek.min = '0';
    R.seek.max = '1000';
    R.seek.step = '1';
    R.seek.value = '0';
    R.seek.title = '拖曳搜尋播放位置';
    R.seek.addEventListener('input', function () {
      var dur = Math.max(0.01, projectDuration());
      seekTo((parseFloat(R.seek.value) / 1000) * dur, { fromSeek: true });
    });
    seekRow.appendChild(R.seek);
    R.durationLabel = el('div', 'pro-video-looprange', '00:00:00.000');
    seekRow.appendChild(R.durationLabel);
    transport.appendChild(seekRow);

    var btnRow = el('div', 'pro-video-btnrow');
    btnRow.appendChild(btn('⏮', '回到開頭（Home）', function () { seekTo(0); }));
    btnRow.appendChild(btn('⏪', '倒退 5 秒（J）', function () { shuttle(-1); }));
    btnRow.appendChild(btn('◀︎|', '上一影格（,）', function () { stepFrame(-1); }));
    R.playBtn = btn('▶', '播放／暫停（空白鍵）', function () { togglePlay(); },
      'pro-video-primary pro-video-playbtn');
    btnRow.appendChild(R.playBtn);
    btnRow.appendChild(btn('|▶︎', '下一影格（.）', function () { stepFrame(1); }));
    btnRow.appendChild(btn('⏩', '快轉（L）', function () { shuttle(1); }));
    btnRow.appendChild(btn('⏭', '跳到結尾（End）', function () { seekTo(projectDuration()); }));
    btnRow.appendChild(sep());
    R.loopBtn = btn('🔁 循環', '循環播放開關', function () {
      S.loop = !S.loop;
      updateTransport();
      setStatus(S.loop ? '循環播放：開' : '循環播放：關');
    });
    btnRow.appendChild(R.loopBtn);
    btnRow.appendChild(btn('⟦ 入點', '設定循環入點（I）', function () { setLoopPoint('in'); }));
    btnRow.appendChild(btn('出點 ⟧', '設定循環出點（O）', function () { setLoopPoint('out'); }));
    btnRow.appendChild(btn('清除範圍', '清除循環範圍', function () {
      S.loopIn = null; S.loopOut = null; updateTransport(); renderTimeline();
    }));
    R.loopLabel = el('span', 'pro-video-looprange', '');
    btnRow.appendChild(R.loopLabel);
    btnRow.appendChild(sep());
    var rateLabel = el('label', '', '速度 ');
    rateLabel.style.fontSize = '12px';
    rateLabel.style.color = '#93a0ba';
    R.rateSelect = selectInput([
      { id: '0.25', name: '0.25×' }, { id: '0.5', name: '0.5×' },
      { id: '1', name: '1×' }, { id: '1.5', name: '1.5×' },
      { id: '2', name: '2×' }, { id: '4', name: '4×' }
    ], '1');
    R.rateSelect.addEventListener('change', function () {
      S.rate = parseFloat(R.rateSelect.value) || 1;
      setStatus('播放速度 ' + S.rate + '×');
    });
    rateLabel.appendChild(R.rateSelect);
    btnRow.appendChild(rateLabel);
    R.guidesBtn = btn('▦ 輔助線', '顯示三分法輔助線', function () {
      S.guides = !S.guides; updateTransport(); renderFrame(S.playhead);
    });
    btnRow.appendChild(R.guidesBtn);
    R.safeBtn = btn('⛶ 安全區', '顯示標題安全區', function () {
      S.safeArea = !S.safeArea; updateTransport(); renderFrame(S.playhead);
    });
    btnRow.appendChild(R.safeBtn);
    R.scopesBtn = btn('📊 示波器', '顯示波形／色階示波器（示意）', function () {
      S.showScopes = !S.showScopes; updateTransport(); renderFrame(S.playhead);
    });
    btnRow.appendChild(R.scopesBtn);
    transport.appendChild(btnRow);

    R.scopes = el('div', 'pro-video-scopes');
    var waveScope = el('div', 'pro-video-scope');
    waveScope.appendChild(el('label', '', '亮度波形（示意）'));
    R.waveCanvas = el('canvas');
    R.waveCanvas.width = 320; R.waveCanvas.height = 68;
    waveScope.appendChild(R.waveCanvas);
    R.scopes.appendChild(waveScope);
    var histScope = el('div', 'pro-video-scope');
    histScope.appendChild(el('label', '', 'RGB 色階分布（示意）'));
    R.histCanvas = el('canvas');
    R.histCanvas.width = 320; R.histCanvas.height = 68;
    histScope.appendChild(R.histCanvas);
    R.scopes.appendChild(histScope);
    var meterScope = el('div', 'pro-video-scope pro-video-meter');
    meterScope.appendChild(el('label', '', '音量表（示意，無實際音訊）'));
    R.meterL = el('div', 'pro-video-meterbar'); R.meterL.appendChild(el('i'));
    R.meterR = el('div', 'pro-video-meterbar'); R.meterR.appendChild(el('i'));
    meterScope.appendChild(R.meterL);
    meterScope.appendChild(R.meterR);
    R.meterText = el('div', 'pro-video-looprange', '-∞ dB');
    meterScope.appendChild(R.meterText);
    R.scopes.appendChild(meterScope);
    transport.appendChild(R.scopes);
    center.appendChild(transport);
    main.appendChild(center);

    /* inspector */
    var inspector = el('aside', 'pro-video-inspector');
    var tabs = el('div', 'pro-video-tabs');
    R.tabBtns = {};
    [
      { id: 'clip', name: '片段' },
      { id: 'keyframes', name: '關鍵幀' },
      { id: 'project', name: '專案' },
      { id: 'markers', name: '標記' }
    ].forEach(function (tab) {
      var b = btn(tab.name, '', function () {
        S.inspectorTab = tab.id;
        renderInspector();
      });
      R.tabBtns[tab.id] = b;
      tabs.appendChild(b);
    });
    inspector.appendChild(tabs);
    R.inspectorBody = el('div', 'pro-video-tabbody');
    inspector.appendChild(R.inspectorBody);
    main.appendChild(inspector);

    /* timeline */
    var timeline = el('section', 'pro-video-timeline');
    var tlToolbar = el('div', 'pro-video-tltoolbar');
    tlToolbar.appendChild(btn('➕ 影片軌', '新增影片軌道', function () { addTrackFlow('video'); }));
    tlToolbar.appendChild(btn('➕ 文字軌', '新增文字軌道', function () { addTrackFlow('text'); }));
    tlToolbar.appendChild(btn('✂️ 分割', '在播放頭分割（S）', function () { splitAtPlayhead(); }));
    tlToolbar.appendChild(btn('📍 加標記', '在播放頭新增標記（M）', function () { addMarkerAtPlayhead(); }));
    tlToolbar.appendChild(sep());
    var zoomLabel = el('label', '', '縮放 ');
    R.zoom = el('input', 'pro-video-zoom');
    R.zoom.type = 'range';
    R.zoom.min = '4';
    R.zoom.max = '220';
    R.zoom.step = '1';
    R.zoom.value = String(S.pxPerSec);
    R.zoom.title = '時間軸縮放（像素／秒）';
    R.zoom.addEventListener('input', function () {
      S.pxPerSec = parseFloat(R.zoom.value) || 42;
      renderTimeline();
    });
    zoomLabel.appendChild(R.zoom);
    tlToolbar.appendChild(zoomLabel);
    tlToolbar.appendChild(btn('⤢ 符合寬度', '縮放至符合視窗寬度', function () { zoomFit(); }));
    R.snapBtn = btn('🧲 吸附', '拖曳時吸附播放頭與片段邊緣', function () {
      S.snap = !S.snap; updateTransport(); setStatus(S.snap ? '吸附：開' : '吸附：關');
    });
    tlToolbar.appendChild(R.snapBtn);
    R.followBtn = btn('🎯 跟隨播放頭', '播放時時間軸自動捲動跟隨', function () {
      S.followPlayhead = !S.followPlayhead; updateTransport();
    });
    tlToolbar.appendChild(R.followBtn);
    var tlSpacer = el('div', 'pro-video-spacer');
    tlToolbar.appendChild(tlSpacer);
    R.tlInfo = el('span', 'pro-video-looprange', '');
    tlToolbar.appendChild(R.tlInfo);
    timeline.appendChild(tlToolbar);

    var tlBody = el('div', 'pro-video-tlbody');
    R.trackHeads = el('div', 'pro-video-trackheads');
    tlBody.appendChild(R.trackHeads);
    R.tlScroll = el('div', 'pro-video-tlscroll');
    R.tlCanvas = el('div', 'pro-video-tlcanvas');
    R.tlScroll.appendChild(R.tlCanvas);
    tlBody.appendChild(R.tlScroll);
    timeline.appendChild(tlBody);
    root.appendChild(timeline);

    R.tlScroll.addEventListener('scroll', function () {
      R.trackHeads.scrollTop = R.tlScroll.scrollTop;
      if (R.rulerCanvas) drawRuler();
    });
    R.tlScroll.addEventListener('wheel', function (ev) {
      if (ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
        var factor = ev.deltaY < 0 ? 1.16 : 1 / 1.16;
        setZoom(S.pxPerSec * factor, ev);
      }
    }, { passive: false });

    /* status + footer */
    var statusBar = el('div', 'pro-video-statusbar');
    R.status = el('span', 'pro-video-status', '就緒');
    statusBar.appendChild(R.status);
    R.statClips = el('span', 'pro-video-stat', '');
    R.statRender = el('span', 'pro-video-stat', '');
    R.statCore = el('span', 'pro-video-stat', '');
    statusBar.appendChild(R.statClips);
    statusBar.appendChild(R.statRender);
    statusBar.appendChild(R.statCore);
    root.appendChild(statusBar);
    root.appendChild(el('div', 'pro-video-footer',
      '教學示意，非專業設計依據。所有畫面皆為程序化示意素材，非真實拍攝；匯出結果僅供教學與原型展示。'));
    R.toast = el('div', 'pro-video-toast');
    root.appendChild(R.toast);
    body.appendChild(root);

    function updateCoreWarn() {
      var missing = [];
      if (!catalogs.corePresent) missing.push('核心模組 KOS.pro.video 未載入');
      else {
        ['createProject', 'evaluateFrame', 'exportWebM'].forEach(function (name) {
          if (!coreHas(name)) missing.push(name + ' 不可用');
        });
      }
      if (missing.length) {
        R.coreWarn.textContent = '⚠️ ' + missing.join('；') +
          '。編輯器已切換為內建示意模式，功能仍可使用，畫面為示意素材。';
        R.coreWarn.classList.add('pro-video-show');
      } else {
        R.coreWarn.classList.remove('pro-video-show');
      }
      R.statCore.textContent = catalogs.corePresent ? '核心：KOS.pro.video' : '核心：內建示意模式';
    }

    function updateStatusBar() {
      var clips = S.project ? allClips(S.project).length : 0;
      var tracks = S.project ? S.project.tracks.length : 0;
      R.statClips.textContent = tracks + ' 軌 · ' + clips + ' 片段 · ' +
        formatShort(projectDuration());
      R.statRender.textContent = '影格 ' + S.renderMs.toFixed(1) + ' ms' +
        (S.droppedFrames ? ' · 掉格 ' + S.droppedFrames : '');
    }

    /* ============================ library ============================ */

    function sourceThumb(source, t, width, height) {
      var key = source.id + '@' + Math.round((t || 0) * 2) + 'x' + width;
      if (S.thumbCache[key]) return S.thumbCache[key];
      var canvas = document.createElement('canvas');
      canvas.width = width || 128;
      canvas.height = height || 72;
      var ctx = canvas.getContext('2d');
      if (!ctx) { var bare = { canvas: canvas, url: null }; S.thumbCache[key] = bare; return bare; }
      ctx.fillStyle = '#141a2a';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (source.id === 'text') {
        ctx.fillStyle = '#232a3d';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#f5c86b';
        ctx.font = '700 ' + Math.round(canvas.height * 0.42) + 'px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('Aa', canvas.width / 2, canvas.height / 2);
      } else if (typeof source.render === 'function') {
        try {
          source.render(ctx, canvas.width, canvas.height, t || 1.2, source.params || {});
        } catch (e) {
          ctx.fillStyle = hashColor(source.id);
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = '#fff';
          ctx.font = '700 15px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(source.icon || '🎞️', canvas.width / 2, canvas.height / 2 + 5);
        }
      } else {
        ctx.fillStyle = source.color || hashColor(source.id);
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = 'rgba(255,255,255,.92)';
        ctx.font = '700 17px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(source.icon || '🎞️', canvas.width / 2, canvas.height / 2);
      }
      var url = null;
      try { url = canvas.toDataURL('image/png'); } catch (e) { url = null; }
      var entry = { canvas: canvas, url: url };
      if (Object.keys(S.thumbCache).length > 140) S.thumbCache = {};
      S.thumbCache[key] = entry;
      return entry;
    }

    function libraryCategories() {
      var cats = ['全部'];
      catalogs.sources.forEach(function (s) {
        var cat = s.category || '一般';
        if (cats.indexOf(cat) < 0) cats.push(cat);
      });
      return cats;
    }

    function renderLibrary() {
      R.libChips.innerHTML = '';
      libraryCategories().forEach(function (cat) {
        var chip = btn(cat, '', function () {
          S.libraryCat = cat;
          renderLibrary();
        }, 'pro-video-chip' + (S.libraryCat === cat ? ' pro-video-on' : ''));
        R.libChips.appendChild(chip);
      });

      R.libBody.innerHTML = '';
      var query = S.libraryQuery;
      var shown = catalogs.sources.filter(function (s) {
        if (S.libraryCat !== '全部' && (s.category || '一般') !== S.libraryCat) return false;
        if (!query) return true;
        var hay = (s.name + ' ' + s.id + ' ' + (s.category || '') + ' ' +
          (s.description || '')).toLowerCase();
        return hay.indexOf(query) >= 0;
      });

      R.libBody.appendChild(el('h4', '', '素材（點按加入／拖曳到時間軸）'));
      if (!shown.length) {
        R.libBody.appendChild(el('div', 'pro-video-empty',
          '找不到符合的素材。\n請清除搜尋或切換分類。'));
      }
      shown.forEach(function (source) {
        var card = el('button', 'pro-video-source');
        card.type = 'button';
        card.draggable = true;
        card.title = (source.description || source.name) +
          '\n點按：加入播放頭位置；拖曳：放到時間軸指定位置。';
        var thumb = sourceThumb(source, 1.2, 128, 72);
        var thumbCanvas = document.createElement('canvas');
        thumbCanvas.width = 128;
        thumbCanvas.height = 72;
        try { var tc = thumbCanvas.getContext('2d'); if (tc) tc.drawImage(thumb.canvas, 0, 0); } catch (e) {}
        card.appendChild(thumbCanvas);
        var meta = el('span', 'pro-video-smeta');
        meta.appendChild(el('span', 'pro-video-sname',
          (source.icon ? source.icon + ' ' : '') + source.name));
        meta.appendChild(el('span', 'pro-video-sdesc',
          source.description || '程序化示意素材'));
        card.appendChild(meta);
        card.appendChild(el('span', 'pro-video-sdur',
          formatShort(num(source.duration, 5))));
        card.addEventListener('click', function () {
          if (source.id === 'text') addTextClip(null);
          else addSourceClip(source.id, null, null);
        });
        card.addEventListener('dblclick', function (ev) {
          ev.preventDefault();
          previewSource(source.id);
        });
        card.addEventListener('dragstart', function (ev) {
          try {
            ev.dataTransfer.setData('text/pro-video-source', source.id);
            ev.dataTransfer.setData('text/plain', source.id);
            ev.dataTransfer.effectAllowed = 'copy';
          } catch (e) { /* drag data unavailable */ }
        });
        R.libBody.appendChild(card);
      });

      R.libBody.appendChild(el('h4', '', '文字預設'));
      var presetGrid = el('div', 'pro-video-presetgrid');
      TEXT_PRESETS.forEach(function (preset) {
        presetGrid.appendChild(btn('🔤 ' + preset.name, '加入「' + preset.name + '」文字片段',
          function () { addTextClip(preset); }));
      });
      R.libBody.appendChild(presetGrid);

      R.libBody.appendChild(el('h4', '', '快速加入'));
      var quick = el('div', 'pro-video-presetgrid');
      quick.appendChild(btn('＋ 空白文字', '在播放頭加入空白文字片段', function () { addTextClip(null); }));
      quick.appendChild(btn('＋ 標記', '在播放頭加入標記（M）', function () { addMarkerAtPlayhead(); }));
      quick.appendChild(btn('＋ 影片軌', '新增影片軌道', function () { addTrackFlow('video'); }));
      quick.appendChild(btn('＋ 文字軌', '新增文字軌道', function () { addTrackFlow('text'); }));
      R.libBody.appendChild(quick);

      R.libBody.appendChild(el('div', 'pro-video-libnote',
        '所有素材皆為程序化示意素材（示意），非真實拍攝畫面。' +
        '雙擊素材可在預覽區單獨預覽；點按加入到選取軌道的播放頭位置。'));
    }

    function previewSource(sourceId) {
      S.previewSourceId = sourceId;
      S.previewTime = 0;
      var source = sourceById(sourceId);
      setStatus('素材預覽：' + (source ? source.name : sourceId) + '（示意素材）— 按播放或 Esc 返回時間軸');
      R.screenLabel.textContent = '素材預覽 · ' + (source ? source.name : sourceId);
      renderFrame(S.playhead);
    }

    function exitSourcePreview() {
      if (!S.previewSourceId) return;
      S.previewSourceId = null;
      R.screenLabel.textContent = '預覽 · 示意素材';
      renderFrame(S.playhead);
    }

    /* ========================= clip operations ========================= */

    function selectedEntry() {
      return S.selectedId ? findClip(S.project, S.selectedId) : null;
    }

    function selectClip(clipId, additive) {
      if (!clipId) {
        S.selectedId = null;
        S.selectedSet = {};
      } else if (additive) {
        if (S.selectedSet[clipId]) delete S.selectedSet[clipId];
        else S.selectedSet[clipId] = true;
        S.selectedId = clipId;
      } else {
        S.selectedId = clipId;
        S.selectedSet = makeSet([clipId]);
      }
      var entry = selectedEntry();
      if (entry) S.selectedTrackId = entry.track.id;
      renderTimeline();
      renderInspector();
      updateStatusBar();
    }

    function targetTrack(preferredType) {
      var track = findTrack(S.project, S.selectedTrackId);
      if (track && !track.locked) {
        if (!preferredType || track.type === preferredType) return track;
      }
      for (var i = 0; i < S.project.tracks.length; i++) {
        var t = S.project.tracks[i];
        if (!t.locked && (!preferredType || t.type === preferredType)) return t;
      }
      return S.project.tracks[0] || null;
    }

    /* First gap at/after `start` on track that fits duration (no overlap). */
    function findFreeStart(track, start, duration) {
      var candidate = Math.max(0, start);
      var clips = (track.clips || []).slice().sort(function (a, b) { return a.start - b.start; });
      var guard = 0;
      while (guard++ < 500) {
        var conflict = null;
        for (var i = 0; i < clips.length; i++) {
          var c = clips[i];
          if (candidate < clipEnd(c) - 0.001 && candidate + duration > c.start + 0.001) {
            conflict = c;
            break;
          }
        }
        if (!conflict) return candidate;
        candidate = clipEnd(conflict);
      }
      return candidate;
    }

    function insertClip(track, clip) {
      var beforeCount = clipCount();
      var usedCore = tryCoreMutation([
        function (c) {
          if (typeof c.addClip !== 'function') throw new Error('no addClip');
          c.addClip(S.project, track.id, deepClone(clip));
        },
        function (c) {
          if (typeof c.addClip !== 'function') throw new Error('no addClip');
          c.addClip(S.project, deepClone(clip));
        },
        function (c) {
          if (typeof c.addClip !== 'function') throw new Error('no addClip');
          c.addClip(S.project, track.id, clip.sourceId, clip.start);
        }
      ], function () { return clipCount() === beforeCount + 1; });
      if (usedCore) {
        /* The third signature creates a bare clip: merge our props into it. */
        var entry = findClip(S.project, clip.id);
        if (!entry) {
          var fresh = allClips(S.project).filter(function (e) {
            return e.clip.sourceId === clip.sourceId && Math.abs(e.clip.start - clip.start) < 0.01;
          })[0];
          if (fresh) {
            var keepId = fresh.clip.id;
            Object.assign(fresh.clip, deepClone(clip));
            fresh.clip.id = keepId;
            clip.id = keepId;
            clip.trackId = fresh.track.id;
            normalizeClip(fresh.clip, fresh.track.id);
            return fresh;
          }
        }
        if (entry) return entry;
      }
      clip.trackId = track.id;
      track.clips.push(clip);
      track.clips.sort(function (a, b) { return a.start - b.start; });
      return { track: track, clip: clip };
    }

    function addSourceClip(sourceId, trackId, atTime) {
      var source = sourceById(sourceId);
      if (!source) { toast('找不到素材：' + sourceId); return null; }
      if (source.id === 'text') return addTextClip(null, trackId, atTime);
      var track = (trackId && findTrack(S.project, trackId)) || targetTrack('video');
      if (!track) { toast('沒有可用的軌道，請先新增軌道'); return null; }
      if (track.locked) { toast('軌道已鎖定：' + track.name); return null; }
      var duration = clamp(num(source.duration, 5), 0.5, 60);
      var start = atTime === null || atTime === undefined ? S.playhead : Math.max(0, atTime);
      start = findFreeStart(track, start, Math.min(duration, 6));
      var clipDur = Math.min(duration, 6);
      var result = commit('加入素材 ' + source.name, function () {
        var clip = makeClip({
          sourceId: source.id,
          name: source.name,
          trackId: track.id,
          start: start,
          in: 0,
          out: clipDur,
          color: source.color || null,
          params: isObj(source.params) ? deepClone(source.params) : {}
        });
        return insertClip(track, clip);
      });
      if (result && result.clip) {
        selectClip(result.clip.id, false);
        setStatus('已加入「' + source.name + '」到 ' + track.name + ' @ ' + formatShort(start));
      }
      return result;
    }

    function addTextClip(preset, trackId, atTime) {
      var track = (trackId && findTrack(S.project, trackId)) || targetTrack('text') || targetTrack(null);
      if (!track) { toast('沒有可用的軌道，請先新增軌道'); return null; }
      if (track.locked) { toast('軌道已鎖定：' + track.name); return null; }
      var duration = preset ? preset.duration : 3.5;
      var start = atTime === null || atTime === undefined ? S.playhead : Math.max(0, atTime);
      start = findFreeStart(track, start, duration);
      var result = commit('加入文字片段', function () {
        var clip = makeClip({
          sourceId: 'text',
          name: preset ? preset.name : '文字片段',
          trackId: track.id,
          start: start,
          duration: duration,
          text: preset ? preset.text : '輸入文字',
          textStyle: preset ? Object.assign(defaultTextStyle(), deepClone(preset.style))
            : defaultTextStyle(),
          transitionIn: { id: 'fade', duration: 0.4 },
          transitionOut: { id: 'fade', duration: 0.4 }
        });
        return insertClip(track, clip);
      });
      if (result && result.clip) {
        S.inspectorTab = 'clip';
        selectClip(result.clip.id, false);
        setStatus('已加入文字片段 @ ' + formatShort(start) + '，可在右側檢查器編輯文字');
      }
      return result;
    }

    function removeClipById(clipId) {
      var entry = findClip(S.project, clipId);
      if (!entry) return false;
      var usedCore = tryCoreMutation([
        function (c) {
          if (typeof c.removeClip !== 'function') throw new Error('no removeClip');
          c.removeClip(S.project, clipId);
        },
        function (c) {
          if (typeof c.removeClip !== 'function') throw new Error('no removeClip');
          c.removeClip(S.project, entry.track.id, clipId);
        }
      ], function () { return !findClip(S.project, clipId); });
      if (!usedCore) {
        entry.track.clips = entry.track.clips.filter(function (c) { return c.id !== clipId; });
      }
      return true;
    }

    function deleteSelected() {
      var ids = Object.keys(S.selectedSet);
      if (!ids.length && S.selectedId) ids = [S.selectedId];
      if (!ids.length) { toast('請先選取要刪除的片段'); return; }
      var locked = ids.some(function (id) {
        var e = findClip(S.project, id);
        return e && e.track.locked;
      });
      if (locked) { toast('選取片段位於鎖定軌道，無法刪除'); return; }
      commit('刪除片段', function () {
        ids.forEach(function (id) { removeClipById(id); });
      });
      S.selectedId = null;
      S.selectedSet = {};
      renderTimeline();
      renderInspector();
      setStatus('已刪除 ' + ids.length + ' 個片段');
    }

    function duplicateSelected() {
      var entry = selectedEntry();
      if (!entry) { toast('請先選取要複製的片段'); return; }
      var track = entry.track;
      if (track.locked) { toast('軌道已鎖定，無法複製'); return; }
      var dur = clipDuration(entry.clip);
      var start = findFreeStart(track, clipEnd(entry.clip), dur);
      var result = commit('複製片段', function () {
        var copy = deepClone(entry.clip);
        copy.id = uid('clip');
        copy.name = entry.clip.name + ' 複本';
        copy.start = start;
        copy.keyframes = (copy.keyframes || []).map(function (kf) {
          kf.id = uid('kf');
          return kf;
        });
        return insertClip(track, normalizeClip(copy, track.id));
      });
      if (result && result.clip) {
        selectClip(result.clip.id, false);
        seekTo(start);
        setStatus('已複製片段到 ' + formatShort(start));
      }
    }

    function copySelectedToClipboard() {
      var entry = selectedEntry();
      if (!entry) { toast('請先選取要複製的片段'); return; }
      S.clipboard = deepClone(entry.clip);
      toast('已複製片段「' + entry.clip.name + '」（Ctrl+V 貼上）');
    }

    function pasteClipboard() {
      if (!S.clipboard) { toast('剪貼簿是空的，請先 Ctrl+C 複製片段'); return; }
      var preferred = S.clipboard.sourceId === 'text' ? 'text' : 'video';
      var track = targetTrack(preferred) || targetTrack(null);
      if (!track || track.locked) { toast('沒有可貼上的軌道（或軌道已鎖定）'); return; }
      var dur = clipDuration(S.clipboard);
      var start = findFreeStart(track, S.playhead, dur);
      var result = commit('貼上片段', function () {
        var copy = deepClone(S.clipboard);
        copy.id = uid('clip');
        copy.start = start;
        copy.keyframes = (copy.keyframes || []).map(function (kf) {
          kf.id = uid('kf');
          return kf;
        });
        return insertClip(track, normalizeClip(copy, track.id));
      });
      if (result && result.clip) {
        selectClip(result.clip.id, false);
        setStatus('已貼上片段 @ ' + formatShort(start));
      }
    }

    function splitClipAt(clipId, atTime) {
      var entry = findClip(S.project, clipId);
      if (!entry) return false;
      var clip = entry.clip;
      var dur = clipDuration(clip);
      var rel = atTime - clip.start;
      if (rel <= 0.04 || rel >= dur - 0.04) return false;
      var beforeCount = clipCount();
      var usedCore = tryCoreMutation([
        function (c) {
          if (typeof c.splitClip !== 'function') throw new Error('no splitClip');
          c.splitClip(S.project, clipId, atTime);
        }
      ], function () { return clipCount() === beforeCount + 1; });
      if (usedCore) return true;
      /* local split: left keeps [in, splitSrc), right gets [splitSrc, out) */
      var splitSrc = clip.reverse
        ? clip.out - rel * clip.speed
        : clip.in + rel * clip.speed;
      var right = deepClone(clip);
      right.id = uid('clip');
      right.name = clip.name + '（後段）';
      right.start = atTime;
      if (clip.reverse) {
        right.out = splitSrc;
        clip.in = splitSrc;
      } else {
        right.in = splitSrc;
        clip.out = splitSrc;
      }
      var leftKfs = [];
      var rightKfs = [];
      (clip.keyframes || []).forEach(function (kf) {
        if (kf.time <= rel) leftKfs.push(kf);
        else {
          var moved = deepClone(kf);
          moved.id = uid('kf');
          moved.time = kf.time - rel;
          rightKfs.push(moved);
        }
      });
      clip.keyframes = leftKfs;
      right.keyframes = rightKfs;
      clip.transitionOut = { id: 'none', duration: 0.5 };
      right.transitionIn = { id: 'none', duration: 0.5 };
      entry.track.clips.push(normalizeClip(right, entry.track.id));
      entry.track.clips.sort(function (a, b) { return a.start - b.start; });
      return true;
    }

    function splitAtPlayhead() {
      var candidates = [];
      var entry = selectedEntry();
      if (entry && S.playhead > entry.clip.start && S.playhead < clipEnd(entry.clip)) {
        candidates.push(entry.clip.id);
      } else {
        allClips(S.project).forEach(function (e) {
          if (!e.track.locked && S.playhead > e.clip.start + 0.04 &&
              S.playhead < clipEnd(e.clip) - 0.04) candidates.push(e.clip.id);
        });
      }
      if (!candidates.length) {
        toast('播放頭不在任何片段內，無法分割（請移動播放頭或選取片段）');
        return;
      }
      var at = S.playhead;
      commit('分割片段', function () {
        candidates.forEach(function (id) { splitClipAt(id, at); });
      });
      setStatus('已在 ' + formatTimecode(at) + ' 分割 ' + candidates.length + ' 個片段');
    }

    function moveClipTo(clipId, newStart, newTrackId) {
      var entry = findClip(S.project, clipId);
      if (!entry) return false;
      newStart = Math.max(0, newStart);
      var destTrack = (newTrackId && findTrack(S.project, newTrackId)) || entry.track;
      var usedCore = tryCoreMutation([
        function (c) {
          if (typeof c.moveClip !== 'function') throw new Error('no moveClip');
          c.moveClip(S.project, clipId, newStart, destTrack.id);
        },
        function (c) {
          if (typeof c.moveClip !== 'function') throw new Error('no moveClip');
          c.moveClip(S.project, clipId, { start: newStart, trackId: destTrack.id });
        }
      ], function () {
        var e = findClip(S.project, clipId);
        return e && Math.abs(e.clip.start - newStart) < 0.011 && e.track.id === destTrack.id;
      });
      if (usedCore) return true;
      if (entry.track.id !== destTrack.id) {
        entry.track.clips = entry.track.clips.filter(function (c) { return c.id !== clipId; });
        entry.clip.trackId = destTrack.id;
        destTrack.clips.push(entry.clip);
      }
      entry.clip.start = newStart;
      destTrack.clips.sort(function (a, b) { return a.start - b.start; });
      return true;
    }

    function trimClipTo(clipId, newIn, newOut, newStart) {
      var entry = findClip(S.project, clipId);
      if (!entry) return false;
      newIn = Math.max(0, newIn);
      newOut = Math.max(newIn + 0.05, newOut);
      var usedCore = tryCoreMutation([
        function (c) {
          if (typeof c.trimClip !== 'function') throw new Error('no trimClip');
          c.trimClip(S.project, clipId, newIn, newOut);
        },
        function (c) {
          if (typeof c.trimClip !== 'function') throw new Error('no trimClip');
          c.trimClip(S.project, clipId, { in: newIn, out: newOut });
        }
      ], function () {
        var e = findClip(S.project, clipId);
        return e && Math.abs(e.clip.in - newIn) < 0.011 && Math.abs(e.clip.out - newOut) < 0.011;
      });
      if (!usedCore) {
        entry.clip.in = newIn;
        entry.clip.out = newOut;
      }
      if (newStart !== undefined) {
        var e2 = findClip(S.project, clipId);
        if (e2) e2.clip.start = Math.max(0, newStart);
      }
      return true;
    }

    function addTrackFlow(type) {
      var count = S.project.tracks.filter(function (t) { return t.type === type; }).length;
      var name = type === 'text' ? '文字軌 T' + (count + 1) : '影片軌 V' + (count + 1);
      var beforeIds = makeSet(S.project.tracks.map(function (t) { return t.id; }));
      var created = null;
      commit('新增軌道', function () {
        var usedCore = tryCoreMutation([
          function (c) {
            if (typeof c.addTrack !== 'function') throw new Error('no addTrack');
            c.addTrack(S.project, name, type);
          },
          function (c) {
            if (typeof c.addTrack !== 'function') throw new Error('no addTrack');
            c.addTrack(S.project, { name: name, type: type });
          }
        ], function () {
          return S.project.tracks.some(function (t) { return !beforeIds[t.id]; });
        });
        if (!usedCore) {
          S.project.tracks.unshift(makeTrack({ name: name, type: type }));
        }
        created = S.project.tracks.filter(function (t) { return !beforeIds[t.id]; })[0]
          || S.project.tracks[0];
        if (created && !created.type) created.type = type;
      });
      if (created) {
        S.selectedTrackId = created.id;
        renderTimeline();
        setStatus('已新增軌道：' + created.name);
      }
    }

    function deleteTrack(trackId) {
      var track = findTrack(S.project, trackId);
      if (!track) return;
      if (S.project.tracks.length <= 1) { toast('至少需要保留一條軌道'); return; }
      confirmDialog('刪除軌道',
        '確定要刪除軌道「' + track.name + '」及其 ' + track.clips.length + ' 個片段嗎？此操作可復原。',
        '刪除', true).then(function (ok) {
        if (!ok) return;
        commit('刪除軌道', function () {
          S.project.tracks = S.project.tracks.filter(function (t) { return t.id !== trackId; });
          if (S.selectedId && !findClip(S.project, S.selectedId)) {
            S.selectedId = null;
            S.selectedSet = {};
          }
          if (S.selectedTrackId === trackId) {
            S.selectedTrackId = S.project.tracks[0] && S.project.tracks[0].id;
          }
        });
        setStatus('已刪除軌道：' + track.name);
      });
    }

    function addMarkerAtPlayhead(label) {
      var marker = null;
      commit('新增標記', function () {
        marker = {
          id: uid('marker'), time: S.playhead,
          label: label || ('標記 ' + (S.project.markers.length + 1)),
          color: ['#f5b942', '#2ee6a8', '#54c8ff', '#ff7b9c', '#c792ff'][
            S.project.markers.length % 5]
        };
        S.project.markers.push(marker);
        S.project.markers.sort(function (a, b) { return a.time - b.time; });
      });
      S.inspectorTab = 'markers';
      renderInspector();
      setStatus('已在 ' + formatTimecode(S.playhead) + ' 新增標記');
      return marker;
    }

    /* ========================= preview rendering ========================= */

    function fitStage() {
      if (!S.project) return;
      var stageRect = R.stage.getBoundingClientRect();
      var availW = Math.max(160, stageRect.width - 24);
      var availH = Math.max(90, stageRect.height - 24);
      var aspect = S.project.width / S.project.height;
      var w = availW;
      var h = w / aspect;
      if (h > availH) { h = availH; w = h * aspect; }
      R.screenWrap.style.width = Math.floor(w) + 'px';
      R.screenWrap.style.height = Math.floor(h) + 'px';
      var targetW = clamp(Math.round(S.project.width), 320, 1280);
      var targetH = Math.round(targetW / aspect);
      if (R.canvas.width !== targetW || R.canvas.height !== targetH) {
        R.canvas.width = targetW;
        R.canvas.height = targetH;
      }
    }

    function drawTextLayer(ctx, w, h, layer, clip) {
      var text = layer.text || (clip && clip.text) || '';
      if (!text) return;
      var style = (clip && clip.textStyle) || defaultTextStyle();
      var scale = w / 1280;
      var fontSize = Math.max(10, num(style.fontSize, 56) * scale);
      ctx.save();
      ctx.font = (style.bold ? '700 ' : '400 ') + fontSize + 'px ' +
        (style.fontFamily || 'sans-serif');
      ctx.textAlign = style.align || 'center';
      ctx.textBaseline = 'middle';
      var lines = String(text).split('\n');
      var lineHeight = fontSize * num(style.lineHeight, 1.25);
      var blockH = lineHeight * lines.length;
      var maxLineW = 0;
      lines.forEach(function (line) {
        maxLineW = Math.max(maxLineW, ctx.measureText(line).width);
      });
      var pos = style.position || 'bottom';
      var cx = w / 2;
      var cy = h - blockH / 2 - h * 0.07;
      if (pos === 'center') cy = h / 2;
      else if (pos === 'top') cy = blockH / 2 + h * 0.07;
      else if (pos === 'lower-left') { cx = w * 0.06; cy = h * 0.8; ctx.textAlign = 'left'; }
      else if (pos === 'lower-right') { cx = w * 0.94; cy = h * 0.8; ctx.textAlign = 'right'; }
      if (style.background && style.background !== 'transparent') {
        var padX = fontSize * 0.45;
        var padY = fontSize * 0.28;
        var boxW = Math.min(w * 0.94, maxLineW + padX * 2);
        var boxX = ctx.textAlign === 'left' ? cx - padX
          : ctx.textAlign === 'right' ? cx - boxW + padX
          : cx - boxW / 2;
        ctx.fillStyle = style.background;
        if (ctx.roundRect) {
          ctx.beginPath();
          ctx.roundRect(boxX, cy - blockH / 2 - padY, boxW, blockH + padY * 2, fontSize * 0.18);
          ctx.fill();
        } else {
          ctx.fillRect(boxX, cy - blockH / 2 - padY, boxW, blockH + padY * 2);
        }
      }
      lines.forEach(function (line, i) {
        var ly = cy - blockH / 2 + lineHeight * (i + 0.5);
        if (style.outline) {
          ctx.lineWidth = Math.max(2, fontSize * 0.09);
          ctx.strokeStyle = 'rgba(0,0,0,0.78)';
          ctx.lineJoin = 'round';
          ctx.strokeText(line, cx, ly);
        }
        ctx.fillStyle = style.color || '#ffffff';
        ctx.fillText(line, cx, ly);
      });
      ctx.restore();
    }

    function drawLayer(ctx, w, h, layer) {
      var entry = layer.clipId ? findClip(S.project, layer.clipId) : null;
      var clip = layer.clip || (entry && entry.clip) || null;
      var source = sourceById(layer.sourceId);
      var tr = isObj(layer.transform) ? layer.transform : defaultTransform();
      var scaleRef = w / 1280;
      ctx.save();
      ctx.globalAlpha = clamp(num(layer.opacity, 1), 0, 1);
      if (layer.blend || (clip && clip.blend)) {
        try { ctx.globalCompositeOperation = layer.blend || clip.blend; } catch (e) {}
      }
      var css = filterCss(filterById(layer.filterId), num(layer.filterAmount, 0));
      if (css && css !== 'none' && 'filter' in ctx) {
        try { ctx.filter = css; } catch (e) { /* ctx.filter unsupported */ }
      }
      ctx.translate(w / 2 + num(tr.x, 0) * scaleRef, h / 2 + num(tr.y, 0) * scaleRef);
      ctx.rotate(num(tr.rotation, 0) * Math.PI / 180);
      var sc = clamp(num(tr.scale, 1) || 1, 0.01, 16);
      ctx.scale(sc * (layer.flipX || (clip && clip.flipX) ? -1 : 1),
        sc * (layer.flipY || (clip && clip.flipY) ? -1 : 1));
      ctx.translate(-w / 2, -h / 2);

      var isText = layer.sourceId === 'text' || (!source && layer.text) ||
        (clip && clip.sourceId === 'text');
      if (isText) {
        drawTextLayer(ctx, w, h, layer, clip);
      } else if (source && typeof source.render === 'function') {
        var params = {};
        if (isObj(source.params)) Object.assign(params, source.params);
        if (clip && isObj(clip.params)) Object.assign(params, clip.params);
        if (isObj(layer.params)) Object.assign(params, layer.params);
        try {
          source.render(ctx, w, h, Math.max(0, num(layer.sourceTime, 0)), params);
        } catch (e) {
          ctx.fillStyle = hashColor(layer.sourceId);
          ctx.fillRect(0, 0, w, h);
          ctx.fillStyle = 'rgba(255,255,255,.92)';
          ctx.font = '700 ' + Math.round(h * 0.045) + 'px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('素材繪製失敗（示意）：' + (source.name || layer.sourceId), w / 2, h / 2);
        }
        if (layer.text) drawTextLayer(ctx, w, h, layer, clip);
      } else {
        ctx.fillStyle = hashColor(layer.sourceId || 'unknown');
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = 'rgba(255,255,255,.92)';
        ctx.font = '700 ' + Math.round(h * 0.05) + 'px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('未知素材（示意）：' + (layer.sourceId || '—'), w / 2, h / 2);
        if (layer.text) drawTextLayer(ctx, w, h, layer, clip);
      }
      ctx.restore();
    }

    function drawGuides(ctx, w, h) {
      if (S.guides) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,0.28)';
        ctx.lineWidth = 1;
        ctx.setLineDash([6, 5]);
        [1 / 3, 2 / 3].forEach(function (f) {
          ctx.beginPath(); ctx.moveTo(w * f, 0); ctx.lineTo(w * f, h); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(0, h * f); ctx.lineTo(w, h * f); ctx.stroke();
        });
        ctx.beginPath();
        ctx.moveTo(w / 2 - 14, h / 2); ctx.lineTo(w / 2 + 14, h / 2);
        ctx.moveTo(w / 2, h / 2 - 14); ctx.lineTo(w / 2, h / 2 + 14);
        ctx.stroke();
        ctx.restore();
      }
      if (S.safeArea) {
        ctx.save();
        ctx.strokeStyle = 'rgba(245,185,66,0.8)';
        ctx.lineWidth = 1.4;
        ctx.strokeRect(w * 0.05, h * 0.05, w * 0.9, h * 0.9);
        ctx.strokeStyle = 'rgba(46,230,168,0.8)';
        ctx.strokeRect(w * 0.1, h * 0.1, w * 0.8, h * 0.8);
        ctx.fillStyle = 'rgba(245,185,66,0.95)';
        ctx.font = '11px sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText('動作安全區 90%', w * 0.05 + 5, h * 0.05 + 14);
        ctx.fillStyle = 'rgba(46,230,168,0.95)';
        ctx.fillText('標題安全區 80%', w * 0.1 + 5, h * 0.1 + 14);
        ctx.restore();
      }
    }

    /* Render project frame at time t into any canvas (preview or export). */
    function renderInto(canvas, t, opts) {
      opts = opts || {};
      var ctx = canvas.getContext('2d');
      if (!ctx) return [];
      var w = canvas.width;
      var h = canvas.height;
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      if ('filter' in ctx) { try { ctx.filter = 'none'; } catch (e) {} }
      ctx.fillStyle = (S.project && S.project.background) || '#000000';
      ctx.fillRect(0, 0, w, h);
      ctx.restore();

      if (S.previewSourceId && !opts.ignorePreview) {
        var source = sourceById(S.previewSourceId);
        if (source && source.id !== 'text' && typeof source.render === 'function') {
          try { source.render(ctx, w, h, S.previewTime, source.params || {}); }
          catch (e) { /* leave background */ }
        } else if (source && source.id === 'text') {
          drawTextLayer(ctx, w, h, { text: '文字片段預覽' }, null);
        }
        if (!opts.noGuides) drawGuides(ctx, w, h);
        return [{ sourceId: S.previewSourceId, opacity: 1, volume: 0 }];
      }

      var layers = evaluateAt(t);
      if (!layers.length) {
        ctx.save();
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.font = '600 ' + Math.round(h * 0.038) + 'px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(allClips(S.project).length
          ? '此時間點沒有片段（黑畫面）'
          : '尚無片段 — 從左側素材庫加入示意素材，或載入示範專案', w / 2, h / 2);
        ctx.restore();
      }
      layers.forEach(function (layer) { drawLayer(ctx, w, h, layer); });
      if (!opts.noGuides) drawGuides(ctx, w, h);
      return layers;
    }

    function renderFrame(t) {
      if (!S.project || S.destroyed) return;
      fitStage();
      var started = (typeof performance !== 'undefined' && performance.now)
        ? performance.now() : Date.now();
      var layers = renderInto(R.canvas, t, {});
      var ended = (typeof performance !== 'undefined' && performance.now)
        ? performance.now() : Date.now();
      S.renderMs = S.renderMs * 0.75 + (ended - started) * 0.25;
      if (S.showScopes) drawScopes(layers, t);
      updateStatusBar();
    }

    function drawScopes(layers, t) {
      R.scopes.style.display = S.showScopes ? 'flex' : 'none';
      if (!S.showScopes) return;
      /* waveform + histogram sampled from the preview canvas (示意) */
      try {
        var src = R.canvas;
        var sample = document.createElement('canvas');
        sample.width = 96;
        sample.height = 54;
        var sctx = sample.getContext('2d', { willReadFrequently: true });
        sctx.drawImage(src, 0, 0, 96, 54);
        var data = sctx.getImageData(0, 0, 96, 54).data;
        var wave = R.waveCanvas.getContext('2d');
        var ww = R.waveCanvas.width;
        var wh = R.waveCanvas.height;
        wave.fillStyle = '#0d1019';
        wave.fillRect(0, 0, ww, wh);
        wave.fillStyle = 'rgba(120,220,160,0.75)';
        var hist = { r: new Array(32).fill(0), g: new Array(32).fill(0), b: new Array(32).fill(0) };
        var maxHist = 1;
        for (var x = 0; x < 96; x++) {
          var minL = 255;
          var maxL = 0;
          for (var y = 0; y < 54; y++) {
            var i = (y * 96 + x) * 4;
            var lum = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
            if (lum < minL) minL = lum;
            if (lum > maxL) maxL = lum;
            if (x % 2 === 0 && y % 2 === 0) {
              hist.r[data[i] >> 3]++;
              hist.g[data[i + 1] >> 3]++;
              hist.b[data[i + 2] >> 3]++;
            }
          }
          var px = (x / 96) * ww;
          var top = wh - (maxL / 255) * wh;
          var bottom = wh - (minL / 255) * wh;
          wave.fillRect(px, top, Math.max(1.4, ww / 96 - 0.6), Math.max(1.4, bottom - top));
        }
        ['r', 'g', 'b'].forEach(function (ch) {
          hist[ch].forEach(function (v) { if (v > maxHist) maxHist = v; });
        });
        var hc = R.histCanvas.getContext('2d');
        var hw = R.histCanvas.width;
        var hh = R.histCanvas.height;
        hc.fillStyle = '#0d1019';
        hc.fillRect(0, 0, hw, hh);
        var channelColors = { r: 'rgba(255,90,90,0.72)', g: 'rgba(90,255,150,0.62)', b: 'rgba(100,160,255,0.72)' };
        ['b', 'g', 'r'].forEach(function (ch) {
          hc.fillStyle = channelColors[ch];
          hc.beginPath();
          hc.moveTo(0, hh);
          for (var bin = 0; bin < 32; bin++) {
            var bx = (bin / 31) * hw;
            var by = hh - Math.sqrt(hist[ch][bin] / maxHist) * (hh - 3);
            hc.lineTo(bx, by);
          }
          hc.lineTo(hw, hh);
          hc.closePath();
          hc.fill();
        });
      } catch (e) { /* scopes are best-effort 示意 */ }

      var level = 0;
      (layers || []).forEach(function (layer) {
        var v = layer.volume !== undefined ? num(layer.volume, 0)
          : num(layer.opacity, 0);
        level = Math.max(level, v);
      });
      if (S.playing && level > 0) {
        level *= 0.72 + 0.28 * Math.abs(Math.sin(t * 7.3) * Math.sin(t * 3.1 + 1));
      } else if (!S.playing) {
        level = 0;
      }
      var pct = clamp(level / 1.2, 0, 1) * 100;
      var jitter = S.playing ? Math.sin(t * 23) * 4 : 0;
      if (R.meterL.firstChild) R.meterL.firstChild.style.width = clamp(pct + jitter, 0, 100) + '%';
      if (R.meterR.firstChild) R.meterR.firstChild.style.width = clamp(pct - jitter, 0, 100) + '%';
      R.meterText.textContent = level <= 0.001 ? '-∞ dB（示意）'
        : (20 * Math.log10(level)).toFixed(1) + ' dB（示意）';
    }

    /* ============================ transport ============================ */

    function updateTransport() {
      var dur = projectDuration();
      R.timecode.innerHTML = '';
      R.timecode.appendChild(document.createTextNode(formatTimecode(S.playhead)));
      var small = el('small', '', formatFrames(S.playhead, S.project ? S.project.fps : 30) +
        ' @ ' + (S.project ? S.project.fps : 30) + 'fps');
      R.timecode.appendChild(small);
      R.durationLabel.textContent = '/ ' + formatTimecode(dur);
      if (document.activeElement !== R.seek) {
        R.seek.value = String(dur > 0 ? Math.round((S.playhead / dur) * 1000) : 0);
      }
      R.playBtn.textContent = S.playing ? '⏸' : '▶';
      R.playBtn.title = S.playing ? '暫停（空白鍵）' : '播放（空白鍵）';
      R.loopBtn.classList.toggle('pro-video-on', S.loop);
      R.guidesBtn.classList.toggle('pro-video-on', S.guides);
      R.safeBtn.classList.toggle('pro-video-on', S.safeArea);
      R.scopesBtn.classList.toggle('pro-video-on', S.showScopes);
      if (R.snapBtn) R.snapBtn.classList.toggle('pro-video-on', S.snap);
      if (R.followBtn) R.followBtn.classList.toggle('pro-video-on', S.followPlayhead);
      if (S.loopIn !== null || S.loopOut !== null) {
        R.loopLabel.textContent = '循環範圍 ' +
          formatShort(S.loopIn || 0) + ' → ' +
          (S.loopOut === null ? formatShort(dur) : formatShort(S.loopOut));
      } else {
        R.loopLabel.textContent = '';
      }
      R.scopes.style.display = S.showScopes ? 'flex' : 'none';
    }

    function seekTo(t, opts) {
      opts = opts || {};
      var dur = projectDuration();
      S.playhead = clamp(num(t, 0), 0, Math.max(0, dur));
      if (!opts.keepPreview) exitSourcePreviewSilent();
      updateTransport();
      positionPlayhead();
      renderFrame(S.playhead);
      if (S.inspectorTab === 'keyframes') renderInspector();
    }

    function exitSourcePreviewSilent() {
      if (!S.previewSourceId) return;
      S.previewSourceId = null;
      R.screenLabel.textContent = '預覽 · 示意素材';
    }

    function stepFrame(dir) {
      pause();
      var fps = S.project ? S.project.fps : 30;
      seekTo(S.playhead + dir / fps);
      setStatus('影格 ' + formatFrames(S.playhead, fps));
    }

    function setLoopPoint(which) {
      if (which === 'in') {
        S.loopIn = S.playhead;
        if (S.loopOut !== null && S.loopOut <= S.loopIn) S.loopOut = null;
        setStatus('循環入點：' + formatTimecode(S.loopIn));
      } else {
        S.loopOut = S.playhead;
        if (S.loopIn !== null && S.loopIn >= S.loopOut) S.loopIn = null;
        setStatus('循環出點：' + formatTimecode(S.loopOut));
      }
      S.loop = true;
      updateTransport();
      renderTimeline();
    }

    function seekPrompt() {
      promptDialog('跳轉到時間', '輸入時間碼（秒、MM:SS 或 HH:MM:SS.mmm）：',
        formatTimecode(S.playhead)).then(function (value) {
        if (value === null) return;
        var t = parseTimecode(value, S.project.fps);
        if (t === null) { toast('時間碼格式無法辨識：' + value); return; }
        seekTo(t);
      });
    }

    function shuttle(dir) {
      if (dir < 0) {
        seekTo(S.playhead - 5);
        setStatus('倒退 5 秒 → ' + formatTimecode(S.playhead));
      } else {
        var rates = [1, 2, 4, 8];
        var idx = rates.indexOf(S.rate);
        S.rate = rates[Math.min(rates.length - 1, idx + 1)] || 2;
        R.rateSelect.value = String([0.25, 0.5, 1, 1.5, 2, 4].indexOf(S.rate) >= 0 ? S.rate : 4);
        if (!S.playing) play();
        setStatus('快轉 ' + S.rate + '×（K 暫停、J 倒退）');
      }
    }

    function play() {
      if (S.playing || S.destroyed) return;
      var dur = projectDuration();
      if (S.previewSourceId) {
        /* playing a library source preview */
      } else if (dur <= 0) {
        toast('專案尚無片段，請先加入素材或載入示範專案');
        return;
      } else if (S.playhead >= dur - 0.001 && !S.loop) {
        S.playhead = S.loopIn || 0;
      }
      S.playing = true;
      S.lastTick = 0;
      updateTransport();
      S.rafId = requestAnimationFrame(tick);
    }

    function pause() {
      if (!S.playing) return;
      S.playing = false;
      if (S.rafId) cancelAnimationFrame(S.rafId);
      S.rafId = 0;
      updateTransport();
      renderFrame(S.playhead);
    }

    function togglePlay() {
      if (S.playing) pause();
      else play();
    }

    function tick(now) {
      if (!S.playing || S.destroyed) return;
      if (!S.lastTick) S.lastTick = now;
      var dt = Math.min(0.25, (now - S.lastTick) / 1000);
      if ((now - S.lastTick) / 1000 > 0.05 && S.lastTick) S.droppedFrames++;
      S.lastTick = now;

      if (S.previewSourceId) {
        var source = sourceById(S.previewSourceId);
        var srcDur = Math.max(1, num(source && source.duration, 6));
        S.previewTime += dt * S.rate;
        if (S.previewTime >= srcDur) {
          if (S.loop) S.previewTime = S.previewTime % srcDur;
          else { S.previewTime = srcDur; pause(); return; }
        }
        renderFrame(S.playhead);
        S.rafId = requestAnimationFrame(tick);
        return;
      }

      var dur = projectDuration();
      var rangeIn = S.loopIn !== null ? S.loopIn : 0;
      var rangeOut = S.loopOut !== null ? S.loopOut : dur;
      S.playhead += dt * S.rate;
      if (S.playhead >= rangeOut) {
        if (S.loop && rangeOut > rangeIn + 0.05) {
          S.playhead = rangeIn + ((S.playhead - rangeIn) % (rangeOut - rangeIn));
        } else {
          S.playhead = dur;
          updateTransport();
          positionPlayhead();
          renderFrame(S.playhead);
          pause();
          setStatus('播放結束');
          return;
        }
      }
      updateTransport();
      positionPlayhead();
      if (S.followPlayhead) followPlayheadScroll();
      renderFrame(S.playhead);
      S.rafId = requestAnimationFrame(tick);
    }

    function followPlayheadScroll() {
      var x = S.playhead * S.pxPerSec;
      var viewLeft = R.tlScroll.scrollLeft;
      var viewRight = viewLeft + R.tlScroll.clientWidth;
      if (x < viewLeft + 30 || x > viewRight - 60) {
        R.tlScroll.scrollLeft = Math.max(0, x - 90);
      }
    }

    /* ============================ timeline ============================ */

    function timeToX(t) { return t * S.pxPerSec; }
    function xToTime(x) { return Math.max(0, x / S.pxPerSec); }

    function setZoom(px, mouseEvent) {
      var oldPx = S.pxPerSec;
      S.pxPerSec = clamp(px, 4, 220);
      R.zoom.value = String(Math.round(S.pxPerSec));
      var anchorTime = S.playhead;
      var anchorOffset = null;
      if (mouseEvent && R.tlScroll) {
        var rect = R.tlScroll.getBoundingClientRect();
        anchorOffset = mouseEvent.clientX - rect.left;
        anchorTime = xToTime(R.tlScroll.scrollLeft + anchorOffset);
      }
      renderTimeline();
      if (anchorOffset !== null) {
        R.tlScroll.scrollLeft = Math.max(0, anchorTime * S.pxPerSec - anchorOffset);
      } else if (oldPx !== S.pxPerSec) {
        followPlayheadScroll();
      }
    }

    function zoomFit() {
      var dur = Math.max(6, projectDuration() + 1);
      var width = Math.max(240, R.tlScroll.clientWidth - 24);
      setZoom(width / dur);
      R.tlScroll.scrollLeft = 0;
      setStatus('時間軸已縮放至符合寬度（' + Math.round(S.pxPerSec) + ' px/秒）');
    }

    function rulerStep() {
      var steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
      for (var i = 0; i < steps.length; i++) {
        if (steps[i] * S.pxPerSec >= 64) return steps[i];
      }
      return 600;
    }

    function drawRuler() {
      var canvas = R.rulerCanvas;
      if (!canvas) return;
      var width = Math.ceil(timelineDuration() * S.pxPerSec);
      if (canvas.width !== width) canvas.width = width;
      canvas.height = 26;
      canvas.style.width = width + 'px';
      canvas.style.height = '26px';
      var ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#1a2033';
      ctx.fillRect(0, 0, width, 26);
      var step = rulerStep();
      var minor = step / 5;
      var dur = timelineDuration();
      ctx.font = '10px ui-monospace,monospace';
      ctx.textBaseline = 'top';
      for (var t = 0; t <= dur + minor; t += minor) {
        var x = Math.round(timeToX(t)) + 0.5;
        var isMajor = Math.abs(t / step - Math.round(t / step)) < 0.001;
        ctx.strokeStyle = isMajor ? 'rgba(198,206,222,0.75)' : 'rgba(147,160,186,0.34)';
        ctx.beginPath();
        ctx.moveTo(x, isMajor ? 12 : 19);
        ctx.lineTo(x, 26);
        ctx.stroke();
        if (isMajor) {
          ctx.fillStyle = '#93a0ba';
          ctx.fillText(step < 1 ? t.toFixed(1) + 's' : formatShort(t), x + 4, 3);
        }
      }
      if (S.loopIn !== null || S.loopOut !== null) {
        var lx = timeToX(S.loopIn || 0);
        var rx = timeToX(S.loopOut !== null ? S.loopOut : projectDuration());
        ctx.fillStyle = 'rgba(245,185,66,0.32)';
        ctx.fillRect(lx, 0, Math.max(2, rx - lx), 5);
      }
    }

    function positionPlayhead() {
      if (R.playheadEl) {
        R.playheadEl.style.left = timeToX(S.playhead) + 'px';
      }
    }

    function clipBadges(clip) {
      var badges = '';
      if (clip.filterId && clip.filterId !== 'none') badges += '🎨';
      if ((clip.keyframes || []).length) badges += '◆' + clip.keyframes.length;
      if (clip.speed !== 1) badges += ' ' + clip.speed.toFixed(2).replace(/0+$/, '').replace(/\.$/, '') + '×';
      if (clip.reverse) badges += ' ⏪';
      if (clip.opacity < 0.999) badges += ' ' + Math.round(clip.opacity * 100) + '%';
      if (clip.transitionIn && clip.transitionIn.id !== 'none') badges += ' ◐';
      if (clip.transitionOut && clip.transitionOut.id !== 'none') badges += ' ◑';
      return badges;
    }

    function renderTimeline() {
      if (!S.project) return;
      var scrollLeft = R.tlScroll.scrollLeft;
      var scrollTop = R.tlScroll.scrollTop;
      var width = Math.ceil(timelineDuration() * S.pxPerSec);
      R.tlCanvas.style.width = width + 'px';
      R.tlCanvas.innerHTML = '';

      /* track headers */
      R.trackHeads.innerHTML = '';
      var corner = el('div', 'pro-video-rulercorner', '軌道 · 播放頭 ' + formatShort(S.playhead));
      R.trackHeads.appendChild(corner);
      S.project.tracks.forEach(function (track) {
        var head = el('div', 'pro-video-trackhead' +
          (track.id === S.selectedTrackId ? ' pro-video-selected' : ''));
        head.style.height = track.height + 'px';
        var nameRow = el('div', 'pro-video-thname');
        nameRow.appendChild(el('span', '', track.type === 'text' ? '🔤' : '🎞️'));
        nameRow.appendChild(el('span', '', track.name));
        nameRow.title = track.name + '（雙擊重新命名）';
        head.appendChild(nameRow);
        var btns = el('div', 'pro-video-thbtns');
        var hideBtn = btn(track.hidden ? '🙈' : '👁️', track.hidden ? '顯示軌道' : '隱藏軌道',
          function (ev) {
            ev.stopPropagation();
            commit(track.hidden ? '顯示軌道' : '隱藏軌道', function () {
              track.hidden = !track.hidden;
            });
          });
        hideBtn.classList.toggle('pro-video-on', track.hidden);
        btns.appendChild(hideBtn);
        var muteBtn = btn(track.muted ? '🔇' : '🔊', track.muted ? '取消靜音' : '靜音（示意）',
          function (ev) {
            ev.stopPropagation();
            commit(track.muted ? '取消靜音' : '靜音軌道', function () {
              track.muted = !track.muted;
            });
          });
        muteBtn.classList.toggle('pro-video-on', track.muted);
        btns.appendChild(muteBtn);
        var lockBtn = btn(track.locked ? '🔒' : '🔓', track.locked ? '解鎖軌道' : '鎖定軌道',
          function (ev) {
            ev.stopPropagation();
            commit(track.locked ? '解鎖軌道' : '鎖定軌道', function () {
              track.locked = !track.locked;
            });
          });
        lockBtn.classList.toggle('pro-video-on', track.locked);
        btns.appendChild(lockBtn);
        btns.appendChild(btn('🗑️', '刪除軌道', function (ev) {
          ev.stopPropagation();
          deleteTrack(track.id);
        }));
        head.appendChild(btns);
        head.addEventListener('click', function () {
          S.selectedTrackId = track.id;
          renderTimeline();
          setStatus('選取軌道：' + track.name + '（新素材將加入此軌）');
        });
        head.addEventListener('dblclick', function () {
          promptDialog('重新命名軌道', '軌道名稱：', track.name).then(function (value) {
            if (value === null || !value.trim()) return;
            commit('重新命名軌道', function () { track.name = value.trim(); });
          });
        });
        R.trackHeads.appendChild(head);
      });
      var headSpacer = el('div');
      headSpacer.style.height = '14px';
      R.trackHeads.appendChild(headSpacer);

      /* ruler + markers */
      var ruler = el('div', 'pro-video-ruler');
      ruler.style.width = width + 'px';
      R.rulerCanvas = document.createElement('canvas');
      ruler.appendChild(R.rulerCanvas);
      S.project.markers.forEach(function (marker) {
        var m = el('div', 'pro-video-marker');
        m.style.left = timeToX(marker.time) + 'px';
        m.style.background = marker.color || '#f5b942';
        m.title = marker.label + ' @ ' + formatTimecode(marker.time) + '（點按跳轉）';
        m.addEventListener('pointerdown', function (ev) {
          ev.stopPropagation();
          seekTo(marker.time);
          setStatus('標記：' + marker.label + ' @ ' + formatTimecode(marker.time));
        });
        ruler.appendChild(m);
      });
      ruler.addEventListener('pointerdown', function (ev) { startScrub(ev, ruler); });
      R.tlCanvas.appendChild(ruler);
      drawRuler();

      /* loop region */
      if (S.loopIn !== null || S.loopOut !== null) {
        var region = el('div', 'pro-video-loopregion');
        var lx = timeToX(S.loopIn || 0);
        var rx = timeToX(S.loopOut !== null ? S.loopOut : projectDuration());
        region.style.left = lx + 'px';
        region.style.width = Math.max(2, rx - lx) + 'px';
        R.tlCanvas.appendChild(region);
      }

      /* lanes + clips */
      S.project.tracks.forEach(function (track) {
        var lane = el('div', 'pro-video-lane' +
          (track.id === S.selectedTrackId ? ' pro-video-selected' : '') +
          (track.locked ? ' pro-video-locked' : '') +
          (track.hidden ? ' pro-video-hiddenlane' : ''));
        lane.style.height = track.height + 'px';
        lane.style.width = width + 'px';
        lane.dataset.trackId = track.id;
        lane.addEventListener('pointerdown', function (ev) {
          if (ev.target === lane) {
            S.selectedTrackId = track.id;
            var rect = lane.getBoundingClientRect();
            seekTo(xToTime(ev.clientX - rect.left));
            renderTimeline();
          }
        });
        lane.addEventListener('dragover', function (ev) {
          ev.preventDefault();
          try { ev.dataTransfer.dropEffect = 'copy'; } catch (e) {}
          showDropGhost(lane, ev);
        });
        lane.addEventListener('dragleave', function () { hideDropGhost(); });
        lane.addEventListener('drop', function (ev) {
          ev.preventDefault();
          hideDropGhost();
          var sourceId = '';
          try {
            sourceId = ev.dataTransfer.getData('text/pro-video-source') ||
              ev.dataTransfer.getData('text/plain');
          } catch (e) { /* ignore */ }
          if (!sourceId || !sourceById(sourceId)) return;
          var rect = lane.getBoundingClientRect();
          var at = xToTime(ev.clientX - rect.left);
          if (S.snap) at = snapTime(at, null).time;
          S.selectedTrackId = track.id;
          if (sourceId === 'text') addTextClip(null, track.id, at);
          else addSourceClip(sourceId, track.id, at);
        });

        (track.clips || []).forEach(function (clip) {
          lane.appendChild(buildClipElement(track, clip));
        });
        R.tlCanvas.appendChild(lane);
      });

      if (!allClips(S.project).length) {
        var empty = el('div', 'pro-video-tlempty',
          '時間軸是空的 — 點按左側素材加入，或按上方「🎞️ 載入示範」。');
        empty.style.width = Math.min(width, 720) + 'px';
        R.tlCanvas.appendChild(empty);
      }

      R.dropGhost = el('div', 'pro-video-dropghost');
      R.tlCanvas.appendChild(R.dropGhost);
      R.snapLine = el('div', 'pro-video-snapline');
      R.tlCanvas.appendChild(R.snapLine);
      R.playheadEl = el('div', 'pro-video-playhead');
      R.tlCanvas.appendChild(R.playheadEl);
      positionPlayhead();

      R.tlScroll.scrollLeft = scrollLeft;
      R.tlScroll.scrollTop = scrollTop;
      R.trackHeads.scrollTop = scrollTop;
      var sel = selectedEntry();
      R.tlInfo.textContent = sel
        ? '選取：' + sel.clip.name + ' · ' + formatShort(sel.clip.start) + '–' +
          formatShort(clipEnd(sel.clip)) + '（' + clipDuration(sel.clip).toFixed(2) + 's）'
        : '播放頭 ' + formatTimecode(S.playhead) + ' · 總長 ' + formatShort(projectDuration());
    }

    function buildClipElement(track, clip) {
      var dur = clipDuration(clip);
      var node = el('div', 'pro-video-clip' +
        (S.selectedSet[clip.id] ? ' pro-video-selected' : ''));
      node.dataset.clipId = clip.id;
      node.style.left = timeToX(clip.start) + 'px';
      node.style.width = Math.max(14, timeToX(dur)) + 'px';
      var source = sourceById(clip.sourceId);
      node.style.background = clip.color || (source && source.color) ||
        (clip.sourceId === 'text' ? '#5b4a8a' : hashColor(clip.sourceId));
      node.title = clip.name + '\n' + formatTimecode(clip.start) + ' – ' +
        formatTimecode(clipEnd(clip)) + '（' + dur.toFixed(2) + ' 秒）' +
        '\n拖曳移動 · 拖邊緣修剪 · 雙擊跳轉' +
        (clip.sourceId === 'text' ? ' · 雙擊編輯文字' : '');

      if (clip.sourceId !== 'text' && source && timeToX(dur) > 44) {
        var thumb = sourceThumb(source, clip.in + (clip.out - clip.in) / 2, 160, 90);
        var thumbCanvas = document.createElement('canvas');
        thumbCanvas.className = 'pro-video-thumb';
        thumbCanvas.width = 160;
        thumbCanvas.height = 90;
        try { var tc = thumbCanvas.getContext('2d'); if (tc) tc.drawImage(thumb.canvas, 0, 0); } catch (e) {}
        node.appendChild(thumbCanvas);
      }
      node.appendChild(el('div', 'pro-video-clipshade'));
      if (clip.transitionIn && clip.transitionIn.id !== 'none' && clip.transitionIn.duration > 0) {
        var fadeIn = el('div', 'pro-video-fadein');
        fadeIn.style.width = Math.min(timeToX(dur) / 2, timeToX(clip.transitionIn.duration)) + 'px';
        node.appendChild(fadeIn);
      }
      if (clip.transitionOut && clip.transitionOut.id !== 'none' && clip.transitionOut.duration > 0) {
        var fadeOut = el('div', 'pro-video-fadeout');
        fadeOut.style.width = Math.min(timeToX(dur) / 2, timeToX(clip.transitionOut.duration)) + 'px';
        node.appendChild(fadeOut);
      }
      var label = clip.sourceId === 'text' && clip.text
        ? '🔤 ' + clip.text.split('\n')[0] : clip.name;
      node.appendChild(el('div', 'pro-video-cliplabel', label));
      node.appendChild(el('div', 'pro-video-clipdur',
        formatShort(clip.start) + ' · ' + dur.toFixed(1) + 's'));
      var badges = clipBadges(clip);
      if (badges) node.appendChild(el('div', 'pro-video-clipbadges', badges));
      if ((clip.keyframes || []).length && dur > 0) {
        var dots = el('div', 'pro-video-kfdots');
        clip.keyframes.forEach(function (kf) {
          var dot = el('span', 'pro-video-kfdot');
          dot.style.left = clamp((kf.time / dur) * 100, 0, 100) + '%';
          dot.title = kfPropDef(kf.prop).name + ' @ ' + kf.time.toFixed(2) + 's = ' + kf.value;
          dots.appendChild(dot);
        });
        node.appendChild(dots);
      }
      var edgeL = el('div', 'pro-video-edge pro-video-edge-l');
      edgeL.dataset.edge = 'left';
      var edgeR = el('div', 'pro-video-edge pro-video-edge-r');
      edgeR.dataset.edge = 'right';
      node.appendChild(edgeL);
      node.appendChild(edgeR);

      node.addEventListener('pointerdown', function (ev) {
        startClipDrag(ev, track, clip, node);
      });
      node.addEventListener('dblclick', function (ev) {
        ev.preventDefault();
        seekTo(clip.start);
        if (clip.sourceId === 'text') {
          S.inspectorTab = 'clip';
          selectClip(clip.id, false);
          var textarea = R.inspectorBody.querySelector('textarea');
          if (textarea) { textarea.focus(); textarea.select(); }
        }
      });
      node.addEventListener('contextmenu', function (ev) {
        ev.preventDefault();
        selectClip(clip.id, false);
        showClipMenu(clip, ev.clientX, ev.clientY);
      });
      return node;
    }

    function showDropGhost(lane, ev) {
      if (!R.dropGhost) return;
      var rect = lane.getBoundingClientRect();
      var canvasRect = R.tlCanvas.getBoundingClientRect();
      var at = xToTime(ev.clientX - rect.left);
      if (S.snap) at = snapTime(at, null).time;
      R.dropGhost.style.display = 'block';
      R.dropGhost.style.left = timeToX(at) + 'px';
      R.dropGhost.style.width = timeToX(4) + 'px';
      R.dropGhost.style.top = (rect.top - canvasRect.top + 4) + 'px';
      R.dropGhost.style.height = (trackHeightOf(lane) - 8) + 'px';
      R.dropGhost.style.bottom = 'auto';
    }

    function trackHeightOf(lane) {
      var track = findTrack(S.project, lane.dataset.trackId);
      return track ? track.height : 56;
    }

    function hideDropGhost() {
      if (R.dropGhost) R.dropGhost.style.display = 'none';
    }

    function showSnapLine(t) {
      if (!R.snapLine) return;
      if (t === null || t === undefined) {
        R.snapLine.style.display = 'none';
        return;
      }
      R.snapLine.style.display = 'block';
      R.snapLine.style.left = timeToX(t) + 'px';
    }

    /* Snap candidate times: playhead, markers, clip edges, whole seconds. */
    function snapTime(t, excludeClipId) {
      if (!S.snap) return { time: t, snapped: false };
      var threshold = 9 / S.pxPerSec;
      var candidates = [S.playhead, 0];
      S.project.markers.forEach(function (m) { candidates.push(m.time); });
      allClips(S.project).forEach(function (e) {
        if (e.clip.id === excludeClipId) return;
        candidates.push(e.clip.start);
        candidates.push(clipEnd(e.clip));
      });
      candidates.push(Math.round(t));
      var best = null;
      var bestDist = threshold;
      candidates.forEach(function (c) {
        var dist = Math.abs(c - t);
        if (dist < bestDist) { bestDist = dist; best = c; }
      });
      if (best !== null) return { time: Math.max(0, best), snapped: true };
      return { time: t, snapped: false };
    }

    function startScrub(ev, ruler) {
      ev.preventDefault();
      pause();
      var rect = ruler.getBoundingClientRect();
      var move = function (e2) {
        var t = xToTime(e2.clientX - rect.left);
        if (S.snap && !e2.altKey) {
          var snapped = snapTime(t, null);
          t = snapped.time;
          showSnapLine(snapped.snapped ? t : null);
        }
        seekTo(Math.min(t, Math.max(projectDuration(), t)));
        S.playhead = Math.max(0, t);
        updateTransport();
        positionPlayhead();
        renderFrame(Math.min(S.playhead, projectDuration()));
      };
      move(ev);
      var up = function () {
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', up);
        showSnapLine(null);
        if (S.playhead > projectDuration()) seekTo(projectDuration());
        renderTimeline();
      };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
    }

    function laneAtPoint(clientY) {
      var lanes = R.tlCanvas.querySelectorAll('.pro-video-lane');
      for (var i = 0; i < lanes.length; i++) {
        var rect = lanes[i].getBoundingClientRect();
        if (clientY >= rect.top && clientY <= rect.bottom) {
          return findTrack(S.project, lanes[i].dataset.trackId);
        }
      }
      return null;
    }

    function startClipDrag(ev, track, clip, node) {
      if (ev.button !== undefined && ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      root.focus();
      var additive = ev.shiftKey || ev.metaKey || ev.ctrlKey;
      if (!S.selectedSet[clip.id] || !additive) {
        S.selectedId = clip.id;
        if (!additive) S.selectedSet = makeSet([clip.id]);
        else S.selectedSet[clip.id] = true;
        S.selectedTrackId = track.id;
        renderTimeline();
        renderInspector();
        node = R.tlCanvas.querySelector('[data-clip-id="' + clip.id + '"]') || node;
      }
      if (track.locked) {
        toast('軌道已鎖定：' + track.name + '（點軌道頭 🔒 解鎖）');
        return;
      }
      var edge = ev.target && ev.target.dataset ? ev.target.dataset.edge : null;
      var startX = ev.clientX;
      var startY = ev.clientY;
      var orig = {
        start: clip.start, in: clip.in, out: clip.out, trackId: track.id
      };
      var groupOrig = {};
      Object.keys(S.selectedSet).forEach(function (id) {
        var e = findClip(S.project, id);
        if (e) groupOrig[id] = { start: e.clip.start, trackId: e.track.id };
      });
      var snap = snapshot(edge ? '修剪片段' : '移動片段');
      var moved = false;
      var currentTrack = track;
      node.classList.add('pro-video-dragging');

      var move = function (e2) {
        var dxTime = (e2.clientX - startX) / S.pxPerSec;
        if (Math.abs(e2.clientX - startX) + Math.abs(e2.clientY - startY) > 2) moved = true;
        if (!moved) return;
        if (edge === 'left') {
          var newStart = Math.max(0, orig.start + dxTime);
          var delta = newStart - orig.start;
          var newIn = orig.in + delta * clip.speed * (clip.reverse ? -1 : 1);
          if (clip.reverse) {
            var maxDelta = (orig.out - 0.05 - orig.in) / clip.speed;
            delta = clamp(delta, -orig.start, maxDelta);
            newStart = orig.start + delta;
            trimClipTo(clip.id, orig.in, orig.out - delta * clip.speed, newStart);
          } else {
            newIn = clamp(newIn, 0, orig.out - 0.05);
            delta = (newIn - orig.in) / clip.speed;
            newStart = Math.max(0, orig.start + delta);
            if (S.snap && !e2.altKey) {
              var snappedL = snapTime(newStart, clip.id);
              if (snappedL.snapped) {
                delta = snappedL.time - orig.start;
                newIn = clamp(orig.in + delta * clip.speed, 0, orig.out - 0.05);
                newStart = orig.start + (newIn - orig.in) / clip.speed;
                showSnapLine(newStart);
              } else showSnapLine(null);
            }
            trimClipTo(clip.id, newIn, orig.out, newStart);
          }
        } else if (edge === 'right') {
          var dur = clipDuration(clip);
          var newDur = Math.max(0.05, (orig.out - orig.in) / clip.speed + dxTime);
          var endT = orig.start + newDur;
          if (S.snap && !e2.altKey) {
            var snappedR = snapTime(endT, clip.id);
            if (snappedR.snapped) {
              newDur = Math.max(0.05, snappedR.time - orig.start);
              showSnapLine(snappedR.time);
            } else showSnapLine(null);
          }
          var source = sourceById(clip.sourceId);
          var maxOut = source && source.duration ? num(source.duration, 9999) : 9999;
          if (clip.reverse) {
            var newInR = clamp(orig.out - newDur * clip.speed, 0, orig.out - 0.05);
            trimClipTo(clip.id, newInR, orig.out, orig.start);
          } else {
            var newOut = clamp(orig.in + newDur * clip.speed, orig.in + 0.05, Math.max(orig.in + 0.05, maxOut));
            trimClipTo(clip.id, orig.in, newOut, orig.start);
          }
          void dur;
        } else {
          var target = laneAtPoint(e2.clientY) || currentTrack;
          if (target.locked) target = currentTrack;
          var wanted = Math.max(0, orig.start + dxTime);
          if (S.snap && !e2.altKey) {
            var snapped = snapTime(wanted, clip.id);
            if (!snapped.snapped) {
              var endSnap = snapTime(wanted + clipDuration(clip), clip.id);
              if (endSnap.snapped) {
                wanted = Math.max(0, endSnap.time - clipDuration(clip));
                snapped = { time: wanted, snapped: true };
                showSnapLine(endSnap.time);
              } else showSnapLine(null);
            } else {
              wanted = snapped.time;
              showSnapLine(wanted);
            }
          }
          var deltaT = wanted - orig.start;
          Object.keys(groupOrig).forEach(function (id) {
            var e = findClip(S.project, id);
            if (!e || e.track.locked) return;
            var destId = id === clip.id ? target.id : groupOrig[id].trackId;
            moveClipTo(id, Math.max(0, groupOrig[id].start + deltaT), destId);
          });
          currentTrack = target;
          S.selectedTrackId = target.id;
        }
        renderTimeline();
        var fresh = R.tlCanvas.querySelector('[data-clip-id="' + clip.id + '"]');
        if (fresh) fresh.classList.add('pro-video-dragging');
        updateTransport();
        renderFrame(S.playhead);
        var entryNow = findClip(S.project, clip.id);
        if (entryNow) {
          setStatus((edge ? '修剪：' : '移動：') + entryNow.clip.name + ' @ ' +
            formatTimecode(entryNow.clip.start) + '–' + formatTimecode(clipEnd(entryNow.clip)) +
            '（' + entryNow.track.name + '）');
        }
      };

      var up = function () {
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', up);
        showSnapLine(null);
        if (moved) {
          pushUndoSnapshot(snap);
          afterChange({});
        } else {
          renderTimeline();
        }
      };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
    }

    function showClipMenu(clip, clientX, clientY) {
      closeClipMenu();
      var menu = el('div');
      menu.id = 'pro-video-clipmenu';
      var rootRect = root.getBoundingClientRect();
      menu.style.cssText = 'position:absolute;z-index:60;background:#1c2338;border:1px solid #4d5c85;' +
        'border-radius:9px;box-shadow:0 12px 34px rgba(0,0,0,.6);padding:5px;min-width:188px;' +
        'left:' + clamp(clientX - rootRect.left, 4, Math.max(4, rootRect.width - 200)) + 'px;' +
        'top:' + clamp(clientY - rootRect.top, 4, Math.max(4, rootRect.height - 250)) + 'px';
      var items = [
        { label: '✂️ 在播放頭分割', fn: function () { splitAtPlayhead(); } },
        { label: '📋 複製片段（Ctrl+D）', fn: function () { duplicateSelected(); } },
        { label: '📄 複製到剪貼簿（Ctrl+C）', fn: function () { copySelectedToClipboard(); } },
        { label: '⏮ 跳到片段開頭', fn: function () { seekTo(clip.start); } },
        { label: '⏭ 跳到片段結尾', fn: function () { seekTo(clipEnd(clip)); } },
        {
          label: '◆ 在播放頭加關鍵幀', fn: function () {
            S.inspectorTab = 'keyframes';
            renderInspector();
          }
        },
        { label: '🗑️ 刪除片段（Delete）', fn: function () { deleteSelected(); } }
      ];
      items.forEach(function (item) {
        var b = btn(item.label, '', function () {
          closeClipMenu();
          item.fn();
        }, 'pro-video-ghost');
        b.style.display = 'block';
        b.style.width = '100%';
        b.style.textAlign = 'left';
        menu.appendChild(b);
      });
      root.appendChild(menu);
      R.clipMenu = menu;
      setTimeout(function () {
        document.addEventListener('pointerdown', closeClipMenuOnce);
      }, 0);
    }

    function closeClipMenuOnce(ev) {
      if (R.clipMenu && !R.clipMenu.contains(ev.target)) closeClipMenu();
    }

    function closeClipMenu() {
      document.removeEventListener('pointerdown', closeClipMenuOnce);
      if (R.clipMenu && R.clipMenu.parentNode) R.clipMenu.parentNode.removeChild(R.clipMenu);
      R.clipMenu = null;
    }

    /* ============================ inspector ============================ */

    function renderInspector() {
      if (!S.project) return;
      Object.keys(R.tabBtns).forEach(function (id) {
        R.tabBtns[id].classList.toggle('pro-video-on', S.inspectorTab === id);
      });
      var bodyEl = R.inspectorBody;
      bodyEl.innerHTML = '';
      if (S.inspectorTab === 'clip') renderClipInspector(bodyEl);
      else if (S.inspectorTab === 'keyframes') renderKeyframeInspector(bodyEl);
      else if (S.inspectorTab === 'project') renderProjectInspector(bodyEl);
      else if (S.inspectorTab === 'markers') renderMarkerInspector(bodyEl);
    }

    function percent(v) { return Math.round(v * 100) + '%'; }
    function seconds2(v) { return num(v, 0).toFixed(2) + 's'; }

    function upsertKeyframe(clip, prop, relTime, value, easing) {
      relTime = clamp(relTime, 0, clipDuration(clip));
      var existing = null;
      clip.keyframes.forEach(function (kf) {
        if (kf.prop === prop && Math.abs(kf.time - relTime) < 0.02) existing = kf;
      });
      if (existing) {
        existing.value = value;
        if (easing) existing.easing = easing;
        return existing;
      }
      var kf = {
        id: uid('kf'), time: relTime, prop: prop, property: prop,
        value: value, easing: easing || 'linear'
      };
      clip.keyframes.push(kf);
      clip.keyframes.sort(function (a, b) { return a.time - b.time; });
      return kf;
    }

    /* Apply a property change; with auto-keyframe on and playhead inside the
       clip, also write a keyframe at the playhead. */
    function applyClipProp(clip, prop, value) {
      setClipBaseValue(clip, prop, value);
      if (S.autoKf) {
        var rel = S.playhead - clip.start;
        if (rel >= 0 && rel <= clipDuration(clip)) {
          upsertKeyframe(clip, prop, rel, clipBaseValue(clip, prop));
        }
      }
    }

    function renderClipInspector(bodyEl) {
      var entry = selectedEntry();
      if (!entry) {
        bodyEl.appendChild(el('div', 'pro-video-empty',
          '尚未選取片段。\n點按時間軸上的片段，\n即可在這裡編輯屬性、濾鏡與轉場。'));
        bodyEl.appendChild(el('h4', '', '專案摘要'));
        bodyEl.appendChild(projectStatsTable());
        return;
      }
      var clip = entry.clip;
      var track = entry.track;
      var source = sourceById(clip.sourceId);
      var dur = clipDuration(clip);

      bodyEl.appendChild(el('h4', '', '片段屬性'));
      var nameInput = textInput(clip.name);
      nameInput.addEventListener('change', function () {
        var value = nameInput.value.trim() || clip.name;
        commit('重新命名片段', function () { clip.name = value; });
      });
      bodyEl.appendChild(field('名稱', nameInput));

      var meta = el('table', 'pro-video-kv');
      [
        ['素材', source ? source.name : clip.sourceId],
        ['類型', clip.sourceId === 'text' ? '文字' : '程序化示意素材'],
        ['所在軌道', track.name],
        ['時間範圍', formatShort(clip.start) + ' – ' + formatShort(clipEnd(clip))],
        ['片段長度', dur.toFixed(2) + ' 秒'],
        ['來源範圍', clip.in.toFixed(2) + 's – ' + clip.out.toFixed(2) + 's']
      ].forEach(function (row) {
        var tr = el('tr');
        tr.appendChild(el('td', '', row[0]));
        tr.appendChild(el('td', '', row[1]));
        meta.appendChild(tr);
      });
      bodyEl.appendChild(meta);

      var trackSelect = selectInput(S.project.tracks.map(function (t) {
        return { id: t.id, name: t.name + (t.locked ? '（鎖定）' : '') };
      }), track.id);
      trackSelect.addEventListener('change', function () {
        var dest = findTrack(S.project, trackSelect.value);
        if (!dest) return;
        if (dest.locked) { toast('目標軌道已鎖定'); renderInspector(); return; }
        commit('移動片段到其他軌道', function () {
          moveClipTo(clip.id, clip.start, dest.id);
          S.selectedTrackId = dest.id;
        });
      });
      bodyEl.appendChild(field('移動到軌道', trackSelect));

      bodyEl.appendChild(el('h4', '', '時間'));
      var timeGrid = el('div', 'pro-video-grid3');
      var startInput = numberInput(clip.start.toFixed(2), 0, 36000, 0.1);
      startInput.addEventListener('change', function () {
        var v = Math.max(0, parseFloat(startInput.value) || 0);
        commit('調整片段開始時間', function () { moveClipTo(clip.id, v, track.id); });
      });
      timeGrid.appendChild(field('開始（秒）', startInput));
      var inInput = numberInput(clip.in.toFixed(2), 0, 36000, 0.1);
      inInput.addEventListener('change', function () {
        var v = clamp(parseFloat(inInput.value) || 0, 0, clip.out - 0.05);
        commit('調整入點', function () { trimClipTo(clip.id, v, clip.out, clip.start); });
      });
      timeGrid.appendChild(field('入點 in', inInput));
      var outInput = numberInput(clip.out.toFixed(2), 0, 36000, 0.1);
      outInput.addEventListener('change', function () {
        var v = Math.max(clip.in + 0.05, parseFloat(outInput.value) || clip.out);
        commit('調整出點', function () { trimClipTo(clip.id, clip.in, v, clip.start); });
      });
      timeGrid.appendChild(field('出點 out', outInput));
      bodyEl.appendChild(timeGrid);

      var durInput = numberInput(dur.toFixed(2), 0.05, 3600, 0.1);
      durInput.addEventListener('change', function () {
        var v = Math.max(0.05, parseFloat(durInput.value) || dur);
        commit('調整片段長度', function () {
          if (clip.reverse) {
            trimClipTo(clip.id, Math.max(0, clip.out - v * clip.speed), clip.out, clip.start);
          } else {
            trimClipTo(clip.id, clip.in, clip.in + v * clip.speed, clip.start);
          }
        });
      });
      bodyEl.appendChild(field('時間軸長度（秒）', durInput));

      bodyEl.appendChild(sliderRow('播放速度', 0.1, 4, 0.01, clip.speed,
        function (v) { return v.toFixed(2) + '×'; },
        function (v) {
          clip.speed = clamp(v, 0.05, 16);
          renderTimeline();
          renderFrame(S.playhead);
        }));
      var speedPresets = el('div', 'pro-video-presetgrid');
      [0.25, 0.5, 1, 2].forEach(function (rate) {
        speedPresets.appendChild(btn(rate + '×', '設定速度 ' + rate + '×', function () {
          commit('設定播放速度', function () { clip.speed = rate; });
        }));
      });
      bodyEl.appendChild(speedPresets);
      bodyEl.appendChild(checkRow('倒放（reverse）', clip.reverse, function (checked) {
        commit(checked ? '開啟倒放' : '關閉倒放', function () { clip.reverse = checked; });
      }));

      bodyEl.appendChild(el('h4', '', '外觀'));
      bodyEl.appendChild(sliderRow('不透明度', 0, 1, 0.01, clip.opacity, percent,
        function (v) { applyClipProp(clip, 'opacity', v); renderFrame(S.playhead); }));
      bodyEl.appendChild(sliderRow('音量（示意）', 0, 1.5, 0.01, clip.volume, percent,
        function (v) { applyClipProp(clip, 'volume', v); renderFrame(S.playhead); }));
      var blendSelect = selectInput(BLEND_MODES, clip.blend || 'source-over');
      blendSelect.addEventListener('change', function () {
        commit('變更混合模式', function () { clip.blend = blendSelect.value; });
      });
      bodyEl.appendChild(field('混合模式', blendSelect));
      var flipGrid = el('div', 'pro-video-grid2');
      flipGrid.appendChild(checkRow('水平翻轉', clip.flipX, function (checked) {
        commit('水平翻轉', function () { clip.flipX = checked; });
      }));
      flipGrid.appendChild(checkRow('垂直翻轉', clip.flipY, function (checked) {
        commit('垂直翻轉', function () { clip.flipY = checked; });
      }));
      bodyEl.appendChild(flipGrid);
      var colorRow = el('div', 'pro-video-sliderrow');
      colorRow.appendChild(el('label', '', '片段顏色'));
      var colorInput = el('input');
      colorInput.type = 'color';
      colorInput.value = /^#[0-9a-f]{6}$/i.test(clip.color || '') ? clip.color : '#3a5a8c';
      colorInput.addEventListener('change', function () {
        commit('變更片段顏色', function () { clip.color = colorInput.value; });
      });
      colorRow.appendChild(colorInput);
      colorRow.appendChild(btn('自動', '依素材自動配色', function () {
        commit('片段自動配色', function () { clip.color = null; });
      }));
      bodyEl.appendChild(colorRow);

      bodyEl.appendChild(el('h4', '', '變形 Transform'));
      bodyEl.appendChild(sliderRow('位置 X', -640, 640, 1, clip.transform.x,
        function (v) { return Math.round(v) + 'px'; },
        function (v) { applyClipProp(clip, 'x', v); renderFrame(S.playhead); }));
      bodyEl.appendChild(sliderRow('位置 Y', -360, 360, 1, clip.transform.y,
        function (v) { return Math.round(v) + 'px'; },
        function (v) { applyClipProp(clip, 'y', v); renderFrame(S.playhead); }));
      bodyEl.appendChild(sliderRow('縮放', 0.1, 3, 0.01, clip.transform.scale,
        function (v) { return v.toFixed(2) + '×'; },
        function (v) { applyClipProp(clip, 'scale', v); renderFrame(S.playhead); }));
      bodyEl.appendChild(sliderRow('旋轉', -180, 180, 0.5, clip.transform.rotation,
        function (v) { return v.toFixed(1) + '°'; },
        function (v) { applyClipProp(clip, 'rotation', v); renderFrame(S.playhead); }));
      bodyEl.appendChild(btn('重設變形', '位置歸零、縮放 1×、旋轉 0°', function () {
        commit('重設變形', function () { clip.transform = defaultTransform(); });
      }));

      bodyEl.appendChild(el('h4', '', '濾鏡'));
      var filterSelect = selectInput(catalogs.filters.map(function (f) {
        return { id: f.id, name: f.name };
      }), clip.filterId || 'none');
      filterSelect.addEventListener('change', function () {
        commit('變更濾鏡', function () {
          clip.filterId = filterSelect.value;
          if (clip.filterId !== 'none' && clip.filterAmount <= 0.01) clip.filterAmount = 0.65;
        });
      });
      bodyEl.appendChild(field('濾鏡', filterSelect));
      bodyEl.appendChild(sliderRow('濾鏡強度', 0, 1, 0.01, clip.filterAmount, percent,
        function (v) { applyClipProp(clip, 'filterAmount', v); renderFrame(S.playhead); }));
      var presetLabel = el('div', 'pro-video-note', '效果預設（點按套用）：');
      bodyEl.appendChild(presetLabel);
      var effectGrid = el('div', 'pro-video-presetgrid');
      EFFECT_PRESETS.forEach(function (preset) {
        effectGrid.appendChild(btn(preset.name, '套用效果預設：' + preset.name, function () {
          commit('套用效果預設 ' + preset.name, function () {
            clip.filterId = filterById(preset.filterId) ? preset.filterId : 'none';
            clip.filterAmount = preset.amount;
            clip.opacity = preset.opacity;
          });
        }));
      });
      bodyEl.appendChild(effectGrid);

      bodyEl.appendChild(el('h4', '', '轉場'));
      bodyEl.appendChild(transitionControls(clip, 'transitionIn', '入場轉場'));
      bodyEl.appendChild(transitionControls(clip, 'transitionOut', '出場轉場'));

      if (clip.sourceId === 'text' || clip.text) {
        bodyEl.appendChild(el('h4', '', '文字內容'));
        var textArea = el('textarea');
        textArea.value = clip.text || '';
        textArea.placeholder = '輸入文字（可多行）';
        textArea.addEventListener('input', function () {
          clip.text = textArea.value;
          renderFrame(S.playhead);
          renderTimeline();
        });
        var textSnap = null;
        textArea.addEventListener('focus', function () { textSnap = snapshot('編輯文字'); });
        textArea.addEventListener('change', function () {
          if (textSnap) { pushUndoSnapshot(textSnap); textSnap = null; }
          afterChange({ inspector: false });
        });
        bodyEl.appendChild(field('文字', textArea));
        bodyEl.appendChild(textStyleControls(clip));
      }

      bodyEl.appendChild(el('h4', '', '片段操作'));
      var ops = el('div', 'pro-video-presetgrid');
      ops.appendChild(btn('✂️ 分割', '在播放頭分割（S）', function () { splitAtPlayhead(); }));
      ops.appendChild(btn('📋 複製', '複製片段（Ctrl+D）', function () { duplicateSelected(); }));
      ops.appendChild(btn('⏮ 跳到開頭', '播放頭移到片段開頭', function () { seekTo(clip.start); }));
      ops.appendChild(btn('🗑️ 刪除', '刪除片段（Delete）', function () { deleteSelected(); },
        'pro-video-danger'));
      bodyEl.appendChild(ops);
      bodyEl.appendChild(checkRow('自動關鍵幀（調整滑桿時在播放頭寫入）', S.autoKf,
        function (checked) {
          S.autoKf = checked;
          setStatus(checked ? '自動關鍵幀：開' : '自動關鍵幀：關');
        }));
      bodyEl.appendChild(el('div', 'pro-video-note',
        '提示：Shift／Ctrl 點按可多選片段；方向鍵微移 0.1 秒（Shift 為 1 秒）；' +
        '拖曳片段邊緣可修剪入／出點。'));
    }

    function transitionControls(clip, key, labelText) {
      var wrap = el('div');
      var current = clip[key] || { id: 'none', duration: 0.5 };
      var sel = selectInput(catalogs.transitions.map(function (t) {
        return { id: t.id, name: t.name };
      }), current.id || 'none');
      sel.addEventListener('change', function () {
        commit('變更' + labelText, function () {
          clip[key] = { id: sel.value, duration: current.duration || 0.5 };
        });
      });
      wrap.appendChild(field(labelText, sel));
      wrap.appendChild(sliderRow(labelText + '長度', 0, 3, 0.05,
        num(current.duration, 0.5), seconds2,
        function (v) {
          clip[key] = { id: (clip[key] || {}).id || 'none', duration: v };
          renderTimeline();
          renderFrame(S.playhead);
        }));
      return wrap;
    }

    function textStyleControls(clip) {
      var wrap = el('div');
      var style = clip.textStyle;
      wrap.appendChild(sliderRow('字體大小', 18, 220, 1, num(style.fontSize, 56),
        function (v) { return Math.round(v) + 'px'; },
        function (v) { style.fontSize = v; renderFrame(S.playhead); }));
      var colorRow = el('div', 'pro-video-grid2');
      var textColor = el('input');
      textColor.type = 'color';
      textColor.value = /^#[0-9a-f]{6}$/i.test(style.color || '') ? style.color : '#ffffff';
      textColor.addEventListener('input', function () {
        style.color = textColor.value;
        renderFrame(S.playhead);
      });
      textColor.addEventListener('change', function () {
        commit('變更文字顏色', function () { style.color = textColor.value; });
      });
      colorRow.appendChild(field('文字顏色', textColor));
      var bgSelect = selectInput([
        { id: 'transparent', name: '透明底' },
        { id: 'rgba(0,0,0,0.55)', name: '半透明黑' },
        { id: 'rgba(16,42,86,0.85)', name: '深藍底' },
        { id: 'rgba(160,32,32,0.85)', name: '警示紅底' },
        { id: 'rgba(255,255,255,0.88)', name: '白色底' },
        { id: 'rgba(245,185,66,0.9)', name: '金黃底' }
      ], style.background || 'transparent');
      bgSelect.addEventListener('change', function () {
        commit('變更文字底色', function () { style.background = bgSelect.value; });
      });
      colorRow.appendChild(field('底色', bgSelect));
      wrap.appendChild(colorRow);

      var alignRow = el('div', 'pro-video-grid2');
      var alignSelect = selectInput([
        { id: 'left', name: '靠左' }, { id: 'center', name: '置中' }, { id: 'right', name: '靠右' }
      ], style.align || 'center');
      alignSelect.addEventListener('change', function () {
        commit('變更文字對齊', function () { style.align = alignSelect.value; });
      });
      alignRow.appendChild(field('對齊', alignSelect));
      var posSelect = selectInput([
        { id: 'top', name: '上方' }, { id: 'center', name: '中央' },
        { id: 'bottom', name: '下方字幕' }, { id: 'lower-left', name: '左下人名條' },
        { id: 'lower-right', name: '右下' }
      ], style.position || 'bottom');
      posSelect.addEventListener('change', function () {
        commit('變更文字位置', function () { style.position = posSelect.value; });
      });
      alignRow.appendChild(field('位置', posSelect));
      wrap.appendChild(alignRow);

      var checkGrid = el('div', 'pro-video-grid2');
      checkGrid.appendChild(checkRow('粗體', style.bold, function (checked) {
        commit('文字粗體', function () { style.bold = checked; });
      }));
      checkGrid.appendChild(checkRow('描邊', style.outline, function (checked) {
        commit('文字描邊', function () { style.outline = checked; });
      }));
      wrap.appendChild(checkGrid);

      var swatches = el('div', 'pro-video-swatches');
      ['#ffffff', '#f5c86b', '#ffd166', '#2ee6a8', '#54c8ff', '#ff7b9c', '#10131c'].forEach(
        function (color) {
          var sw = btn('', '文字顏色 ' + color, function () {
            commit('變更文字顏色', function () { style.color = color; });
          }, 'pro-video-swatch');
          sw.style.background = color;
          swatches.appendChild(sw);
        });
      wrap.appendChild(swatches);
      return wrap;
    }

    function renderKeyframeInspector(bodyEl) {
      var entry = selectedEntry();
      if (!entry) {
        bodyEl.appendChild(el('div', 'pro-video-empty',
          '尚未選取片段。\n選取片段後，可在播放頭位置\n為不透明度、位置、縮放等屬性\n新增關鍵幀動畫。'));
        return;
      }
      var clip = entry.clip;
      var dur = clipDuration(clip);
      var rel = S.playhead - clip.start;
      var inside = rel >= 0 && rel <= dur;

      bodyEl.appendChild(el('h4', '', '關鍵幀 — ' + clip.name));
      bodyEl.appendChild(el('div', 'pro-video-note',
        inside
          ? '播放頭位於片段內 ' + rel.toFixed(2) + 's / ' + dur.toFixed(2) +
            's。選擇屬性後按「在播放頭新增」，或開啟自動關鍵幀後調整滑桿。'
          : '播放頭不在此片段內（片段 ' + formatShort(clip.start) + '–' +
            formatShort(clipEnd(clip)) + '）。請先移動播放頭到片段範圍內。'));

      var propSelect = selectInput(KF_PROPS.map(function (p) {
        return { id: p.id, name: p.name };
      }), 'opacity');
      bodyEl.appendChild(field('屬性', propSelect));
      var easingSelect = selectInput(Object.keys(EASINGS).map(function (id) {
        return { id: id, name: EASINGS[id].name };
      }), 'easeInOut');
      bodyEl.appendChild(field('緩動（到此關鍵幀）', easingSelect));

      var addBtn = btn('◆ 在播放頭新增關鍵幀', '以目前屬性值在播放頭新增關鍵幀', function () {
        if (!inside) { toast('播放頭不在片段內，無法新增關鍵幀'); return; }
        var prop = propSelect.value;
        commit('新增關鍵幀', function () {
          upsertKeyframe(clip, prop, rel, clipBaseValue(clip, prop), easingSelect.value);
        });
        setStatus('已新增' + kfPropDef(prop).name + '關鍵幀 @ ' + rel.toFixed(2) + 's');
      }, 'pro-video-primary');
      addBtn.style.width = '100%';
      bodyEl.appendChild(addBtn);

      var quickGrid = el('div', 'pro-video-presetgrid');
      quickGrid.style.marginTop = '6px';
      KF_PROPS.forEach(function (prop) {
        quickGrid.appendChild(btn('◆ ' + prop.name, '在播放頭新增' + prop.name + '關鍵幀',
          function () {
            if (!inside) { toast('播放頭不在片段內，無法新增關鍵幀'); return; }
            commit('新增關鍵幀', function () {
              upsertKeyframe(clip, prop.id, rel, clipBaseValue(clip, prop.id), easingSelect.value);
            });
          }));
      });
      bodyEl.appendChild(quickGrid);
      bodyEl.appendChild(checkRow('自動關鍵幀（調整滑桿時寫入）', S.autoKf, function (checked) {
        S.autoKf = checked;
        setStatus(checked ? '自動關鍵幀：開' : '自動關鍵幀：關');
      }));

      bodyEl.appendChild(el('h4', '', '動畫預設'));
      var animGrid = el('div', 'pro-video-presetgrid');
      [
        { id: 'fade-in', name: '淡入' },
        { id: 'fade-out', name: '淡出' },
        { id: 'zoom-in', name: '緩慢放大' },
        { id: 'zoom-out', name: '緩慢縮小' },
        { id: 'pan-left', name: '向左平移' },
        { id: 'pan-right', name: '向右平移' },
        { id: 'rise', name: '上升進場' },
        { id: 'spin', name: '旋轉一圈' }
      ].forEach(function (preset) {
        animGrid.appendChild(btn(preset.name, '套用動畫預設：' + preset.name, function () {
          applyAnimationPreset(clip, preset.id);
        }));
      });
      bodyEl.appendChild(animGrid);

      bodyEl.appendChild(el('h4', '', '關鍵幀列表（' + (clip.keyframes || []).length + '）'));
      if (!(clip.keyframes || []).length) {
        bodyEl.appendChild(el('div', 'pro-video-empty', '尚無關鍵幀。'));
      }
      var grouped = {};
      (clip.keyframes || []).forEach(function (kf) {
        if (!grouped[kf.prop]) grouped[kf.prop] = [];
        grouped[kf.prop].push(kf);
      });
      KF_PROPS.forEach(function (prop) {
        var list = grouped[prop.id];
        if (!list || !list.length) return;
        bodyEl.appendChild(el('h4', '', prop.name));
        var listEl = el('div', 'pro-video-kflist');
        list.slice().sort(function (a, b) { return a.time - b.time; }).forEach(function (kf) {
          var item = el('div', 'pro-video-kfitem' +
            (inside && Math.abs(kf.time - rel) < 0.03 ? ' pro-video-now' : ''));
          item.appendChild(el('span', 'pro-video-kfdia', '◆'));
          var valueText = prop.id === 'opacity' || prop.id === 'volume' || prop.id === 'filterAmount'
            ? percent(kf.value)
            : kf.value.toFixed(2) + prop.unit;
          item.appendChild(el('span', 'pro-video-kfmeta',
            kf.time.toFixed(2) + 's · ' + valueText + ' · ' +
            ((EASINGS[kf.easing] || EASINGS.linear).name)));
          item.appendChild(btn('跳轉', '播放頭移到此關鍵幀', function () {
            seekTo(clip.start + kf.time);
          }));
          item.appendChild(btn('✕', '刪除此關鍵幀', function () {
            commit('刪除關鍵幀', function () {
              clip.keyframes = clip.keyframes.filter(function (k) { return k.id !== kf.id; });
            });
          }));
          listEl.appendChild(item);
        });
        bodyEl.appendChild(listEl);
      });

      if ((clip.keyframes || []).length) {
        var clearBtn = btn('清除全部關鍵幀', '刪除此片段所有關鍵幀（可復原）', function () {
          confirmDialog('清除關鍵幀', '確定要清除「' + clip.name + '」的全部 ' +
            clip.keyframes.length + ' 個關鍵幀嗎？', '清除', true).then(function (ok) {
            if (!ok) return;
            commit('清除關鍵幀', function () { clip.keyframes = []; });
          });
        }, 'pro-video-danger');
        clearBtn.style.width = '100%';
        bodyEl.appendChild(clearBtn);
      }

      bodyEl.appendChild(el('h4', '', '目前插值（播放頭）'));
      var table = el('table', 'pro-video-kv');
      KF_PROPS.forEach(function (prop) {
        var value = inside ? keyframeValue(clip, prop.id, rel) : clipBaseValue(clip, prop.id);
        var tr = el('tr');
        tr.appendChild(el('td', '', prop.name));
        tr.appendChild(el('td', '', prop.id === 'opacity' || prop.id === 'volume' ||
          prop.id === 'filterAmount' ? percent(value) : value.toFixed(2) + prop.unit));
        table.appendChild(tr);
      });
      bodyEl.appendChild(table);
    }

    function applyAnimationPreset(clip, presetId) {
      var dur = clipDuration(clip);
      commit('套用動畫預設', function () {
        function kf(prop, time, value, easing) {
          upsertKeyframe(clip, prop, time, value, easing || 'easeInOut');
        }
        if (presetId === 'fade-in') {
          kf('opacity', 0, 0); kf('opacity', Math.min(0.8, dur), clip.opacity);
        } else if (presetId === 'fade-out') {
          kf('opacity', Math.max(0, dur - 0.8), clip.opacity); kf('opacity', dur, 0);
        } else if (presetId === 'zoom-in') {
          kf('scale', 0, clip.transform.scale);
          kf('scale', dur, clip.transform.scale * 1.18, 'linear');
        } else if (presetId === 'zoom-out') {
          kf('scale', 0, clip.transform.scale * 1.18);
          kf('scale', dur, clip.transform.scale, 'linear');
        } else if (presetId === 'pan-left') {
          kf('x', 0, clip.transform.x + 70, 'linear');
          kf('x', dur, clip.transform.x - 70, 'linear');
        } else if (presetId === 'pan-right') {
          kf('x', 0, clip.transform.x - 70, 'linear');
          kf('x', dur, clip.transform.x + 70, 'linear');
        } else if (presetId === 'rise') {
          kf('y', 0, clip.transform.y + 90);
          kf('y', Math.min(0.9, dur), clip.transform.y, 'easeOut');
          kf('opacity', 0, 0);
          kf('opacity', Math.min(0.9, dur), clip.opacity, 'easeOut');
        } else if (presetId === 'spin') {
          kf('rotation', 0, clip.transform.rotation, 'linear');
          kf('rotation', dur, clip.transform.rotation + 360, 'linear');
        }
      });
      S.inspectorTab = 'keyframes';
      renderInspector();
      setStatus('已套用動畫預設，播放即可預覽');
    }

    function projectStatsTable() {
      var table = el('table', 'pro-video-kv');
      var clips = allClips(S.project);
      var textClips = clips.filter(function (e) { return e.clip.sourceId === 'text'; }).length;
      var kfCount = clips.reduce(function (sum, e) {
        return sum + (e.clip.keyframes || []).length;
      }, 0);
      [
        ['專案名稱', S.project.name],
        ['解析度', S.project.width + '×' + S.project.height],
        ['影格率', S.project.fps + ' fps'],
        ['總長度', formatTimecode(projectDuration())],
        ['軌道數', String(S.project.tracks.length)],
        ['片段數', clips.length + '（文字 ' + textClips + '）'],
        ['關鍵幀', String(kfCount)],
        ['標記', String(S.project.markers.length)],
        ['存檔路徑', S.filePath || '尚未存檔'],
        ['狀態', S.dirty ? '有未存檔變更' : '已存檔']
      ].forEach(function (row) {
        var tr = el('tr');
        tr.appendChild(el('td', '', row[0]));
        tr.appendChild(el('td', '', row[1]));
        table.appendChild(tr);
      });
      return table;
    }

    function renderProjectInspector(bodyEl) {
      bodyEl.appendChild(el('h4', '', '專案設定'));
      var nameInput = textInput(S.project.name);
      nameInput.addEventListener('change', function () {
        var value = nameInput.value.trim() || S.project.name;
        commit('重新命名專案', function () { S.project.name = value; });
      });
      bodyEl.appendChild(field('專案名稱', nameInput));

      var currentRes = S.project.width + 'x' + S.project.height;
      var resOptions = RESOLUTIONS.map(function (r) { return { id: r.id, name: r.name }; });
      if (!catalogById(RESOLUTIONS, currentRes)) {
        resOptions.unshift({ id: currentRes, name: '自訂（' + currentRes.replace('x', '×') + '）' });
      }
      var resSelect = selectInput(resOptions, currentRes);
      resSelect.addEventListener('change', function () {
        var res = catalogById(RESOLUTIONS, resSelect.value);
        if (!res) return;
        commit('變更解析度', function () {
          S.project.width = res.width;
          S.project.height = res.height;
        });
        setStatus('解析度已變更為 ' + res.width + '×' + res.height);
      });
      bodyEl.appendChild(field('解析度預設', resSelect));

      var sizeGrid = el('div', 'pro-video-grid2');
      var widthInput = numberInput(S.project.width, 16, 7680, 2);
      widthInput.addEventListener('change', function () {
        var v = clamp(Math.round(parseFloat(widthInput.value) || S.project.width), 16, 7680);
        commit('變更寬度', function () { S.project.width = v; });
      });
      sizeGrid.appendChild(field('寬度 px', widthInput));
      var heightInput = numberInput(S.project.height, 16, 4320, 2);
      heightInput.addEventListener('change', function () {
        var v = clamp(Math.round(parseFloat(heightInput.value) || S.project.height), 16, 4320);
        commit('變更高度', function () { S.project.height = v; });
      });
      sizeGrid.appendChild(field('高度 px', heightInput));
      bodyEl.appendChild(sizeGrid);

      var fpsSelect = selectInput([12, 15, 24, 25, 30, 50, 60].map(function (fps) {
        return { id: String(fps), name: fps + ' fps' };
      }), String(S.project.fps));
      fpsSelect.addEventListener('change', function () {
        commit('變更影格率', function () { S.project.fps = parseInt(fpsSelect.value, 10) || 30; });
      });
      bodyEl.appendChild(field('影格率', fpsSelect));

      var bgRow = el('div', 'pro-video-sliderrow');
      bgRow.appendChild(el('label', '', '背景顏色'));
      var bgInput = el('input');
      bgInput.type = 'color';
      bgInput.value = /^#[0-9a-f]{6}$/i.test(S.project.background || '')
        ? S.project.background : '#000000';
      bgInput.addEventListener('input', function () {
        S.project.background = bgInput.value;
        renderFrame(S.playhead);
      });
      bgInput.addEventListener('change', function () {
        commit('變更背景顏色', function () { S.project.background = bgInput.value; });
      });
      bgRow.appendChild(bgInput);
      ['#000000', '#10131c', '#ffffff', '#0a2a4a'].forEach(function (color) {
        var sw = btn('', '背景 ' + color, function () {
          commit('變更背景顏色', function () { S.project.background = color; });
        }, 'pro-video-swatch');
        sw.style.background = color;
        bgRow.appendChild(sw);
      });
      bodyEl.appendChild(bgRow);

      bodyEl.appendChild(el('h4', '', '專案統計'));
      bodyEl.appendChild(projectStatsTable());

      bodyEl.appendChild(el('h4', '', '軌道管理'));
      S.project.tracks.forEach(function (track) {
        var item = el('div', 'pro-video-kfitem');
        item.appendChild(el('span', 'pro-video-kfmeta',
          (track.type === 'text' ? '🔤 ' : '🎞️ ') + track.name +
          ' · ' + track.clips.length + ' 片段'));
        item.appendChild(btn('↑', '軌道上移（圖層更上層）', function () {
          moveTrack(track.id, -1);
        }));
        item.appendChild(btn('↓', '軌道下移', function () { moveTrack(track.id, 1); }));
        item.appendChild(btn('選取', '選取此軌道', function () {
          S.selectedTrackId = track.id;
          renderTimeline();
        }));
        bodyEl.appendChild(item);
      });
      var trackBtns = el('div', 'pro-video-presetgrid');
      trackBtns.appendChild(btn('➕ 影片軌', '', function () { addTrackFlow('video'); }));
      trackBtns.appendChild(btn('➕ 文字軌', '', function () { addTrackFlow('text'); }));
      bodyEl.appendChild(trackBtns);

      bodyEl.appendChild(el('h4', '', '檔案'));
      var fileBtns = el('div', 'pro-video-presetgrid');
      fileBtns.appendChild(btn('💾 存到 VFS', '儲存專案到虛擬檔案系統', function () {
        saveProjectFlow(false);
      }));
      fileBtns.appendChild(btn('⬇️ 下載 JSON', '下載專案 JSON', function () {
        downloadProjectJson();
      }));
      fileBtns.appendChild(btn('📂 開啟專案', '開啟專案 JSON', function () { openProjectFlow(); }));
      fileBtns.appendChild(btn('🎬 匯出 WebM', '匯出 WebM 影片', function () { exportFlow(); }));
      bodyEl.appendChild(fileBtns);
      bodyEl.appendChild(el('div', 'pro-video-note',
        '編輯內容會自動存成草稿（KOS.storage），下次開啟編輯器時可還原。' +
        '正式存檔請使用「存到 VFS」或「下載 JSON」。教學示意，非專業設計依據。'));
    }

    function moveTrack(trackId, dir) {
      var idx = -1;
      S.project.tracks.forEach(function (t, i) { if (t.id === trackId) idx = i; });
      var dest = idx + dir;
      if (idx < 0 || dest < 0 || dest >= S.project.tracks.length) return;
      commit(dir < 0 ? '軌道上移' : '軌道下移', function () {
        var track = S.project.tracks.splice(idx, 1)[0];
        S.project.tracks.splice(dest, 0, track);
      });
    }

    function renderMarkerInspector(bodyEl) {
      bodyEl.appendChild(el('h4', '', '標記（' + S.project.markers.length + '）'));
      var addBtn = btn('📍 在播放頭新增標記（M）', '', function () {
        addMarkerAtPlayhead();
      }, 'pro-video-primary');
      addBtn.style.width = '100%';
      bodyEl.appendChild(addBtn);
      if (!S.project.markers.length) {
        bodyEl.appendChild(el('div', 'pro-video-empty',
          '尚無標記。\n標記可快速跳轉到重要時間點，\n也會成為拖曳吸附的參考。'));
      }
      S.project.markers.forEach(function (marker) {
        var item = el('div', 'pro-video-kfitem');
        var dot = el('span', 'pro-video-kfdia', '📍');
        dot.style.color = marker.color;
        item.appendChild(dot);
        item.appendChild(el('span', 'pro-video-kfmeta',
          marker.label + ' · ' + formatTimecode(marker.time)));
        item.appendChild(btn('跳轉', '播放頭移到此標記', function () { seekTo(marker.time); }));
        item.appendChild(btn('改名', '重新命名標記', function () {
          promptDialog('重新命名標記', '標記名稱：', marker.label).then(function (value) {
            if (value === null || !value.trim()) return;
            commit('重新命名標記', function () { marker.label = value.trim(); });
          });
        }));
        item.appendChild(btn('✕', '刪除標記', function () {
          commit('刪除標記', function () {
            S.project.markers = S.project.markers.filter(function (m) { return m.id !== marker.id; });
          });
        }));
        bodyEl.appendChild(item);
      });
      bodyEl.appendChild(el('h4', '', '章節清單匯出'));
      bodyEl.appendChild(el('div', 'pro-video-note',
        '將標記匯出為章節時間清單（文字），可貼到影片說明欄。'));
      var chapterBtn = btn('⬇️ 下載章節清單', '', function () {
        if (!S.project.markers.length) { toast('尚無標記可匯出'); return; }
        var text = S.project.markers.map(function (m) {
          var total = Math.floor(m.time);
          var mm = pad2(Math.floor(total / 60));
          var ss = pad2(total % 60);
          return mm + ':' + ss + ' ' + m.label;
        }).join('\n');
        downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }),
          safeFilename(S.project.name) + '-chapters.txt');
        toast('章節清單已下載');
      });
      chapterBtn.style.width = '100%';
      bodyEl.appendChild(chapterBtn);
    }

    function safeFilename(name) {
      return String(name || 'project').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'project';
    }

    /* ============================= dialogs ============================= */

    function showDialog(buildFn) {
      return new Promise(function (resolve) {
        var overlay = el('div', 'pro-video-modal');
        var dialog = el('div', 'pro-video-dialog');
        dialog.setAttribute('role', 'dialog');
        overlay.appendChild(dialog);
        var done = false;
        function close(value) {
          if (done) return;
          done = true;
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          root.focus();
          resolve(value);
        }
        overlay.addEventListener('pointerdown', function (ev) {
          if (ev.target === overlay) close(null);
        });
        overlay.addEventListener('keydown', function (ev) {
          if (ev.key === 'Escape') { ev.stopPropagation(); close(null); }
        });
        buildFn(dialog, close);
        root.appendChild(overlay);
        var first = dialog.querySelector('input,textarea,select,button');
        if (first) setTimeout(function () { first.focus(); if (first.select) first.select(); }, 30);
      });
    }

    function promptDialog(title, labelText, initialValue) {
      return showDialog(function (dialog, close) {
        dialog.appendChild(el('h3', '', title));
        var input = textInput(initialValue || '');
        dialog.appendChild(field(labelText, input));
        var btns = el('div', 'pro-video-dbtns');
        btns.appendChild(btn('取消', '', function () { close(null); }));
        btns.appendChild(btn('確定', '', function () { close(input.value); }, 'pro-video-primary'));
        dialog.appendChild(btns);
        input.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter') close(input.value);
        });
      });
    }

    function confirmDialog(title, message, confirmLabel, danger) {
      return showDialog(function (dialog, close) {
        dialog.appendChild(el('h3', '', title));
        dialog.appendChild(el('div', 'pro-video-dbody', message));
        var btns = el('div', 'pro-video-dbtns');
        btns.appendChild(btn('取消', '', function () { close(false); }));
        btns.appendChild(btn(confirmLabel || '確定', '', function () { close(true); },
          danger ? 'pro-video-danger' : 'pro-video-primary'));
        dialog.appendChild(btns);
      });
    }

    function messageDialog(title, message) {
      return showDialog(function (dialog, close) {
        dialog.appendChild(el('h3', '', title));
        var bodyEl = el('div', 'pro-video-dbody');
        String(message).split('\n').forEach(function (line) {
          bodyEl.appendChild(el('div', '', line));
        });
        dialog.appendChild(bodyEl);
        var btns = el('div', 'pro-video-dbtns');
        btns.appendChild(btn('知道了', '', function () { close(true); }, 'pro-video-primary'));
        dialog.appendChild(btns);
      });
    }

    function showHelp() {
      return showDialog(function (dialog, close) {
        dialog.appendChild(el('h3', '', '🎬 影片剪輯 — 使用說明'));
        var help = el('div', 'pro-video-help');
        help.innerHTML =
          '<h4>快速開始</h4>' +
          '1. 按上方「🎞️ 載入示範」看完整範例，或從左側素材庫點按加入示意素材。<br>' +
          '2. 在時間軸拖曳片段移動、拖邊緣修剪；點按片段後在右側調整屬性。<br>' +
          '3. 按空白鍵播放；S 在播放頭分割；M 加標記；Ctrl+Z 復原。<br>' +
          '4. 完成後「💾 存檔」到虛擬檔案系統，或「🎬 匯出 WebM」輸出影片。' +
          '<h4>素材與圖層</h4>' +
          '上方軌道的圖層蓋在下方軌道之上。文字軌適合標題與字幕；' +
          '把粒子等特效素材放在上層並降低不透明度或改混合模式，可做疊加效果。' +
          '所有素材皆為程序化示意素材，非真實拍攝。' +
          '<h4>轉場與關鍵幀</h4>' +
          '選取片段後在檢查器設定入／出場轉場與長度；' +
          '切到「關鍵幀」分頁可在播放頭為不透明度、位置、縮放、旋轉等加動畫，' +
          '或直接套用淡入、緩慢放大等動畫預設。' +
          '<h4>匯出</h4>' +
          'WebM 匯出使用瀏覽器 MediaRecorder 即時錄製，匯出時間約等於影片長度；' +
          '若瀏覽器不支援，會顯示原因，你仍可下載專案 JSON 或匯出單一影格 PNG。' +
          '<h4>免責聲明</h4>' +
          '教學示意，非專業設計依據。示波器與音量表為示意顯示；' +
          '本編輯器不處理真實影音檔案的解碼與混音。';
        dialog.appendChild(help);
        var btns = el('div', 'pro-video-dbtns');
        btns.appendChild(btn('關閉', '', function () { close(true); }, 'pro-video-primary'));
        dialog.appendChild(btns);
      });
    }

    function showShortcuts() {
      return showDialog(function (dialog, close) {
        dialog.appendChild(el('h3', '', '⌨️ 鍵盤快捷鍵'));
        var help = el('div', 'pro-video-help');
        help.innerHTML =
          '<b>空白鍵</b> 播放／暫停　<b>K</b> 暫停<br>' +
          '<b>J</b> 倒退 5 秒　<b>L</b> 快轉（連按加速）<br>' +
          '<b>,</b> / <b>.</b> 上一／下一影格<br>' +
          '<b>←</b> <b>→</b> 微移選取片段 0.1 秒（Shift：1 秒）；無選取時移動播放頭<br>' +
          '<b>Home</b> / <b>End</b> 開頭／結尾<br>' +
          '<b>S</b> 在播放頭分割　<b>Delete</b> 刪除選取片段<br>' +
          '<b>Ctrl+D</b> 複製片段　<b>Ctrl+C</b> / <b>Ctrl+V</b> 複製／貼上<br>' +
          '<b>Ctrl+Z</b> 復原　<b>Ctrl+Y</b> / <b>Ctrl+Shift+Z</b> 重做<br>' +
          '<b>I</b> / <b>O</b> 循環入點／出點　<b>M</b> 新增標記<br>' +
          '<b>Ctrl+S</b> 存檔　<b>Esc</b> 離開素材預覽／關閉選單<br>' +
          '時間軸上 <b>Ctrl+滾輪</b> 縮放；拖曳時按住 <b>Alt</b> 暫停吸附。';
        dialog.appendChild(help);
        var btns = el('div', 'pro-video-dbtns');
        btns.appendChild(btn('關閉', '', function () { close(true); }, 'pro-video-primary'));
        dialog.appendChild(btns);
      });
    }

    /* ========================== project flows ========================== */

    function setProject(project, opts) {
      opts = opts || {};
      pause();
      S.project = normalizeProject(project);
      S.playhead = 0;
      S.selectedId = null;
      S.selectedSet = {};
      S.selectedTrackId = S.project.tracks[0] && S.project.tracks[0].id;
      S.undoStack = [];
      S.redoStack = [];
      S.loopIn = null;
      S.loopOut = null;
      S.filePath = opts.filePath || null;
      S.dirty = !!opts.dirty;
      S.thumbCache = {};
      exitSourcePreviewSilent();
      refreshCatalogs();
      updateCoreWarn();
      renderLibrary();
      afterChange({ keepDirty: true });
      S.dirty = !!opts.dirty;
      updateTitle();
      if (R.tlScroll) R.tlScroll.scrollLeft = 0;
    }

    function confirmDiscardIfDirty(actionLabel) {
      if (!S.dirty) return Promise.resolve(true);
      return confirmDialog('尚未存檔',
        '目前專案有未存檔的變更。確定要' + actionLabel + '嗎？未存檔內容將遺失（草稿仍保留）。',
        '繼續', true);
    }

    function newProjectFlow() {
      confirmDiscardIfDirty('建立新專案').then(function (ok) {
        if (!ok) return;
        return showDialog(function (dialog, close) {
          dialog.appendChild(el('h3', '', '🆕 新專案'));
          var nameInput = textInput('未命名專案');
          dialog.appendChild(field('專案名稱', nameInput));
          var resSelect = selectInput(RESOLUTIONS.map(function (r) {
            return { id: r.id, name: r.name };
          }), '1280x720');
          dialog.appendChild(field('解析度', resSelect));
          var fpsSelect = selectInput([24, 25, 30, 60].map(function (fps) {
            return { id: String(fps), name: fps + ' fps' };
          }), '30');
          dialog.appendChild(field('影格率', fpsSelect));
          var btns = el('div', 'pro-video-dbtns');
          btns.appendChild(btn('取消', '', function () { close(null); }));
          btns.appendChild(btn('建立', '', function () {
            close({
              name: nameInput.value.trim() || '未命名專案',
              res: catalogById(RESOLUTIONS, resSelect.value),
              fps: parseInt(fpsSelect.value, 10) || 30
            });
          }, 'pro-video-primary'));
          dialog.appendChild(btns);
        });
      }).then(function (choice) {
        if (!choice) return;
        var opts = {
          name: choice.name,
          width: choice.res ? choice.res.width : 1280,
          height: choice.res ? choice.res.height : 720,
          fps: choice.fps
        };
        var project = coreCreateProject(opts) || makeProject(opts);
        setProject(project, { dirty: false });
        setStatus('已建立新專案「' + project.name + '」— 從左側素材庫加入示意素材開始剪輯');
        toast('新專案已建立');
      });
    }

    function loadDemoFlow() {
      confirmDiscardIfDirty('載入示範專案').then(function (ok) {
        if (!ok) return;
        var project = coreDemoProject() || localDemoProject();
        setProject(project, { dirty: false });
        var first = allClips(S.project)[0];
        if (first) selectClip(first.clip.id, false);
        setStatus('已載入示範專案（示意素材）— 按空白鍵播放看看');
        toast('示範專案已載入');
      });
    }

    function downloadBlob(blob, filename) {
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      return url;
    }

    function downloadProjectJson() {
      var json = serializeProject();
      downloadBlob(new Blob([json], { type: 'application/json;charset=utf-8' }),
        safeFilename(S.project.name) + '.json');
      setStatus('專案 JSON 已下載（' + formatBytes(json.length) + '）');
      toast('專案 JSON 已下載');
    }

    function vfsAvailable() {
      return !!(KOS.fs && typeof KOS.fs.write === 'function' &&
        typeof KOS.fs.read === 'function');
    }

    function ensureParentDir(path) {
      if (!KOS.fs || typeof KOS.fs.mkdir !== 'function') return;
      var idx = path.lastIndexOf('/');
      if (idx <= 0) return;
      try { KOS.fs.mkdir(path.slice(0, idx), true); } catch (e) { /* exists */ }
    }

    function saveProjectFlow(saveAs) {
      var defaultPath = S.filePath ||
        '/home/user/' + safeFilename(S.project.name) + '.json';
      if (!vfsAvailable() && !coreHas('saveToVFS')) {
        downloadProjectJson();
        S.dirty = false;
        updateTitle();
        messageDialog('已改以下載方式存檔',
          '虛擬檔案系統（KOS.fs）目前不可用，\n專案已改以下載 JSON 檔案方式儲存。');
        return Promise.resolve(true);
      }
      var askPath = (saveAs || !S.filePath)
        ? promptDialog('儲存專案到虛擬檔案系統',
            '檔案路徑（.json）：', defaultPath)
        : Promise.resolve(S.filePath);
      return askPath.then(function (path) {
        if (path === null) return false;
        path = String(path).trim();
        if (!path) { toast('路徑不可為空'); return false; }
        if (path.charAt(0) !== '/') path = '/home/user/' + path;
        if (!/\.json$/i.test(path)) path += '.json';
        return saveProjectToPath(path).then(function (ok) {
          if (ok) {
            S.filePath = path;
            S.dirty = false;
            updateTitle();
            renderInspector();
            notify('專案已儲存', '已儲存到 ' + path);
          }
          return ok;
        });
      });
    }

    function saveProjectToPath(path) {
      var c = core();
      ensureParentDir(path);
      if (c && typeof c.saveToVFS === 'function') {
        try {
          var result = c.saveToVFS(S.project, path);
          if (result && typeof result.then === 'function') {
            return result.then(function () { return true; }, function (err) {
              return saveViaFs(path, err);
            });
          }
          if (vfsAvailable() && KOS.fs.exists && KOS.fs.exists(path)) return Promise.resolve(true);
          if (result !== false) return Promise.resolve(true);
        } catch (e) {
          return saveViaFs(path, e);
        }
      }
      return saveViaFs(path, null);
    }

    function saveViaFs(path, priorError) {
      if (!vfsAvailable()) {
        messageDialog('存檔失敗',
          '核心 saveToVFS 失敗且虛擬檔案系統不可用。\n' +
          (priorError ? '原因：' + (priorError.message || priorError) + '\n' : '') +
          '請改用「下載 JSON」保存專案。');
        return Promise.resolve(false);
      }
      try {
        ensureParentDir(path);
        KOS.fs.write(path, serializeProject());
        return Promise.resolve(true);
      } catch (e) {
        messageDialog('存檔失敗', '無法寫入 ' + path + '：\n' + (e.message || e));
        return Promise.resolve(false);
      }
    }

    function listVfsProjects() {
      var found = [];
      if (!KOS.fs || typeof KOS.fs.list !== 'function') return found;
      function walk(dir, depth) {
        if (depth > 4 || found.length > 120) return;
        var entries;
        try { entries = KOS.fs.list(dir); } catch (e) { return; }
        (entries || []).forEach(function (entry) {
          var path = entry.path || (dir === '/' ? '/' + entry.name : dir + '/' + entry.name);
          if (entry.type === 'dir') walk(path, depth + 1);
          else if (/\.json$/i.test(entry.name)) {
            found.push({ path: path, name: entry.name, size: entry.size || 0 });
          }
        });
      }
      walk('/home/user', 0);
      if (!found.length) walk('/', 0);
      found.sort(function (a, b) { return a.path < b.path ? -1 : 1; });
      return found;
    }

    function openProjectFlow() {
      confirmDiscardIfDirty('開啟其他專案').then(function (ok) {
        if (!ok) return;
        return showDialog(function (dialog, close) {
          dialog.appendChild(el('h3', '', '📂 開啟專案'));
          dialog.appendChild(el('div', 'pro-video-dbody',
            '從虛擬檔案系統選擇專案 JSON，或從電腦上傳檔案。'));
          var files = listVfsProjects();
          var list = el('div', 'pro-video-filelist');
          if (!vfsAvailable()) {
            list.appendChild(el('div', 'pro-video-fempty',
              '虛擬檔案系統（KOS.fs）不可用，請改用下方上傳。'));
          } else if (!files.length) {
            list.appendChild(el('div', 'pro-video-fempty',
              '虛擬檔案系統中尚無 .json 專案檔。先存檔一次就會出現在這裡。'));
          } else {
            files.forEach(function (file) {
              var row = btn('', '', function () { close({ vfsPath: file.path }); });
              row.appendChild(el('span', '', '📄 ' + file.path));
              row.appendChild(el('span', '', formatBytes(file.size)));
              list.appendChild(row);
            });
          }
          dialog.appendChild(list);
          var pathInput = textInput('', '/home/user/專案.json');
          dialog.appendChild(field('或輸入 VFS 路徑', pathInput));
          var fileInput = el('input');
          fileInput.type = 'file';
          fileInput.accept = '.json,application/json';
          dialog.appendChild(field('或上傳 JSON 檔案', fileInput));
          var btns = el('div', 'pro-video-dbtns');
          btns.appendChild(btn('取消', '', function () { close(null); }));
          btns.appendChild(btn('開啟路徑', '', function () {
            var path = pathInput.value.trim();
            if (path) close({ vfsPath: path });
            else toast('請輸入路徑或從清單選擇');
          }));
          btns.appendChild(btn('上傳開啟', '', function () {
            if (fileInput.files && fileInput.files[0]) close({ file: fileInput.files[0] });
            else toast('請先選擇要上傳的 JSON 檔案');
          }, 'pro-video-primary'));
          dialog.appendChild(btns);
        });
      }).then(function (choice) {
        if (!choice) return;
        if (choice.file) return openProjectFile(choice.file);
        if (choice.vfsPath) return openProjectFromVfs(choice.vfsPath);
      });
    }

    function openProjectFile(file) {
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var project = deserializeProject(String(reader.result || ''));
          setProject(project, { dirty: false });
          notify('專案已開啟', '已開啟「' + project.name + '」（' + file.name + '）');
        } catch (e) {
          messageDialog('開啟失敗', '無法解析專案檔案：\n' + (e.message || e));
        }
      };
      reader.onerror = function () {
        messageDialog('開啟失敗', '讀取檔案時發生錯誤。');
      };
      reader.readAsText(file);
    }

    function openProjectFromVfs(path) {
      var c = core();
      function finish(project) {
        setProject(project, { dirty: false, filePath: path });
        notify('專案已開啟', '已開啟 ' + path);
      }
      function fail(err) {
        messageDialog('開啟失敗',
          '無法開啟 ' + path + '：\n' + ((err && err.message) || err || '未知錯誤'));
      }
      if (c && typeof c.loadFromVFS === 'function') {
        try {
          var result = c.loadFromVFS(path);
          if (result && typeof result.then === 'function') {
            result.then(function (project) {
              if (isObj(project)) finish(normalizeProject(project));
              else openViaFs();
            }, function () { openViaFs(); });
            return;
          }
          if (isObj(result)) { finish(normalizeProject(result)); return; }
        } catch (e) { /* fall through to fs read */ }
      }
      openViaFs();

      function openViaFs() {
        if (!vfsAvailable()) {
          fail(new Error('虛擬檔案系統不可用，且核心 loadFromVFS 未回傳專案。'));
          return;
        }
        try {
          var text = KOS.fs.read(path);
          finish(deserializeProject(text));
        } catch (e) {
          fail(e);
        }
      }
    }

    function exportFramePng() {
      var canvas = document.createElement('canvas');
      canvas.width = S.project.width;
      canvas.height = S.project.height;
      renderInto(canvas, S.playhead, { noGuides: true, ignorePreview: false });
      var filename = safeFilename(S.project.name) + '-' +
        formatTimecode(S.playhead).replace(/[:.]/g, '-') + '.png';
      if (typeof canvas.toBlob === 'function') {
        canvas.toBlob(function (blob) {
          if (blob) {
            downloadBlob(blob, filename);
            toast('影格 PNG 已下載（' + formatBytes(blob.size) + '）');
          } else {
            toast('匯出影格失敗：瀏覽器未回傳影像');
          }
        }, 'image/png');
      } else {
        var a = document.createElement('a');
        a.href = canvas.toDataURL('image/png');
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        toast('影格 PNG 已下載');
      }
    }

    /* ============================ WebM export ============================ */

    function webmSupport() {
      var reasons = [];
      if (typeof MediaRecorder === 'undefined') {
        reasons.push('此瀏覽器不支援 MediaRecorder API');
      }
      var probe = document.createElement('canvas');
      if (typeof probe.captureStream !== 'function') {
        reasons.push('此瀏覽器不支援 canvas.captureStream');
      }
      var mime = '';
      if (typeof MediaRecorder !== 'undefined' &&
          typeof MediaRecorder.isTypeSupported === 'function') {
        var candidates = [
          'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'
        ];
        for (var i = 0; i < candidates.length; i++) {
          if (MediaRecorder.isTypeSupported(candidates[i])) { mime = candidates[i]; break; }
        }
        if (!mime) reasons.push('此瀏覽器不支援 WebM 編碼（VP8/VP9）');
      }
      return { ok: !reasons.length, mime: mime, reasons: reasons };
    }

    function exportFlow() {
      if (S.exporting) { toast('正在匯出中，請稍候或取消匯出'); return; }
      var dur = projectDuration();
      if (dur <= 0) {
        messageDialog('無法匯出', '專案尚無片段，請先加入素材或載入示範專案再匯出。');
        return;
      }
      var support = webmSupport();
      var coreCanExport = coreHas('exportWebM');
      if (!support.ok && !coreCanExport) {
        messageDialog('無法匯出 WebM',
          '匯出功能在此環境不可用：\n・' + support.reasons.join('\n・') +
          '\n\n你仍可：\n・下載專案 JSON 保存剪輯\n・匯出目前影格 PNG\n・換用支援 MediaRecorder 的瀏覽器（例如 Chrome／Edge／Firefox）');
        return;
      }
      showDialog(function (dialog, close) {
        dialog.appendChild(el('h3', '', '🎬 匯出 WebM'));
        dialog.appendChild(el('div', 'pro-video-dbody',
          '影片長度 ' + formatTimecode(dur) + '，匯出以即時錄製方式進行，' +
          '約需相同時間。畫面為程序化示意素材。' +
          (support.ok ? '' : '\n注意：' + support.reasons.join('；') +
            '，將嘗試核心 exportWebM。')));
        var resSelect = selectInput(RESOLUTIONS.map(function (r) {
          return { id: r.id, name: r.name };
        }), S.project.width + 'x' + S.project.height);
        if (!catalogById(RESOLUTIONS, resSelect.value)) resSelect.value = '1280x720';
        dialog.appendChild(field('匯出解析度', resSelect));
        var fpsSelect = selectInput([24, 30, 60].map(function (fps) {
          return { id: String(fps), name: fps + ' fps' };
        }), String(S.project.fps === 60 ? 60 : S.project.fps === 24 ? 24 : 30));
        dialog.appendChild(field('影格率', fpsSelect));
        var bitrateSelect = selectInput([
          { id: '2500000', name: '2.5 Mbps（檔案較小）' },
          { id: '5000000', name: '5 Mbps（建議）' },
          { id: '8000000', name: '8 Mbps（高畫質）' },
          { id: '16000000', name: '16 Mbps（最高）' }
        ], '5000000');
        dialog.appendChild(field('位元率', bitrateSelect));
        var nameInput = textInput(safeFilename(S.project.name) + '.webm');
        dialog.appendChild(field('檔名', nameInput));
        var btns = el('div', 'pro-video-dbtns');
        btns.appendChild(btn('取消', '', function () { close(null); }));
        btns.appendChild(btn('開始匯出', '', function () {
          var res = catalogById(RESOLUTIONS, resSelect.value) ||
            { width: S.project.width, height: S.project.height };
          close({
            width: res.width,
            height: res.height,
            fps: parseInt(fpsSelect.value, 10) || 30,
            bitrate: parseInt(bitrateSelect.value, 10) || 5000000,
            filename: /\.webm$/i.test(nameInput.value.trim())
              ? nameInput.value.trim() : nameInput.value.trim() + '.webm'
          });
        }, 'pro-video-primary'));
        dialog.appendChild(btns);
      }).then(function (opts) {
        if (!opts) return;
        runExport(opts, support);
      });
    }

    function runExport(opts, support) {
      pause();
      exitSourcePreviewSilent();
      S.exporting = true;
      S.exportCancel = false;
      R.exportBtn.disabled = true;
      R.exportBtn.textContent = '⏳ 匯出中…';

      var progressState = { close: null, bar: null, label: null };
      var progressPromise = showDialog(function (dialog, close) {
        progressState.close = close;
        dialog.appendChild(el('h3', '', '🎬 匯出 WebM 中…'));
        progressState.label = el('div', 'pro-video-dbody', '準備中…');
        dialog.appendChild(progressState.label);
        var barWrap = el('div', 'pro-video-progress');
        progressState.bar = el('i');
        barWrap.appendChild(progressState.bar);
        dialog.appendChild(barWrap);
        dialog.appendChild(el('div', 'pro-video-note',
          '匯出期間請勿關閉視窗。取消後不會產生檔案。'));
        var btns = el('div', 'pro-video-dbtns');
        btns.appendChild(btn('取消匯出', '', function () {
          S.exportCancel = true;
          progressState.label.textContent = '正在取消…';
        }, 'pro-video-danger'));
        dialog.appendChild(btns);
      });
      void progressPromise;

      function onProgress(fraction, labelText) {
        var pct = clamp(fraction, 0, 1) * 100;
        if (progressState.bar) progressState.bar.style.width = pct.toFixed(1) + '%';
        if (progressState.label) {
          progressState.label.textContent = (labelText || '錄製中') + ' — ' +
            pct.toFixed(0) + '%';
        }
        setStatus('匯出 WebM：' + pct.toFixed(0) + '%');
      }

      function finishExport(blob, error) {
        S.exporting = false;
        R.exportBtn.disabled = false;
        R.exportBtn.textContent = '🎬 匯出 WebM';
        if (progressState.close) progressState.close(true);
        if (S.exportCancel) {
          toast('匯出已取消');
          setStatus('匯出已取消，未產生檔案');
          renderFrame(S.playhead);
          return;
        }
        if (error) {
          messageDialog('匯出失敗',
            'WebM 匯出失敗：\n' + ((error && error.message) || error) +
            '\n\n你仍可下載專案 JSON，或匯出單一影格 PNG。');
          setStatus('匯出失敗');
          return;
        }
        if (blob && blob.size) {
          downloadBlob(blob, opts.filename);
          notify('匯出完成', opts.filename + '（' + formatBytes(blob.size) + '）已下載');
        } else {
          toast('匯出完成（核心已處理下載）');
          setStatus('匯出完成');
        }
        renderFrame(S.playhead);
      }

      var canvas = document.createElement('canvas');
      canvas.width = opts.width;
      canvas.height = opts.height;
      var exportOpts = {
        width: opts.width,
        height: opts.height,
        fps: opts.fps,
        bitrate: opts.bitrate,
        videoBitsPerSecond: opts.bitrate,
        mimeType: support.mime || 'video/webm',
        filename: opts.filename,
        duration: projectDuration(),
        onProgress: function (fraction) { onProgress(fraction, '核心匯出中'); },
        renderFrame: function (t, ctx, w, h) {
          var target = (ctx && ctx.canvas) || canvas;
          if (target.width !== (w || opts.width)) target.width = w || opts.width;
          if (target.height !== (h || opts.height)) target.height = h || opts.height;
          renderInto(target, t, { noGuides: true, ignorePreview: true });
        },
        isCancelled: function () { return S.exportCancel; }
      };

      var c = core();
      if (c && typeof c.exportWebM === 'function') {
        onProgress(0.01, '核心匯出中');
        var coreResult;
        try {
          coreResult = c.exportWebM(S.project, canvas, exportOpts);
        } catch (e) {
          if (support.ok) { localExport(canvas, opts, support, onProgress, finishExport); }
          else finishExport(null, e);
          return;
        }
        if (coreResult && typeof coreResult.then === 'function') {
          coreResult.then(function (blob) {
            finishExport(isObj(blob) && blob.blob ? blob.blob : blob, null);
          }, function (err) {
            if (support.ok && !S.exportCancel) {
              setStatus('核心匯出失敗，改用內建錄製：' + ((err && err.message) || err));
              localExport(canvas, opts, support, onProgress, finishExport);
            } else {
              finishExport(null, err);
            }
          });
          return;
        }
        if (coreResult && typeof Blob !== 'undefined' && coreResult instanceof Blob) {
          finishExport(coreResult, null);
          return;
        }
        if (isObj(coreResult) && coreResult.blob) {
          finishExport(coreResult.blob, null);
          return;
        }
        /* Core returned nothing: it may have handled the download itself,
           or it may be a stub. If MediaRecorder is available, record
           locally to guarantee a file; otherwise report completion. */
        if (support.ok) {
          localExport(canvas, opts, support, onProgress, finishExport);
        } else {
          finishExport(null, null);
        }
        return;
      }
      localExport(canvas, opts, support, onProgress, finishExport);
    }

    /* Built-in realtime recorder: plays the timeline into an offscreen
       canvas captured by MediaRecorder. */
    function localExport(canvas, opts, support, onProgress, finishExport) {
      var dur = projectDuration();
      var stream;
      try {
        stream = canvas.captureStream(opts.fps);
      } catch (e) {
        finishExport(null, e);
        return;
      }
      var recorder;
      try {
        recorder = new MediaRecorder(stream, {
          mimeType: support.mime || undefined,
          videoBitsPerSecond: opts.bitrate
        });
      } catch (e) {
        try {
          recorder = new MediaRecorder(stream);
        } catch (e2) {
          finishExport(null, e2);
          return;
        }
      }
      var chunks = [];
      recorder.ondataavailable = function (ev) {
        if (ev.data && ev.data.size) chunks.push(ev.data);
      };
      recorder.onerror = function (ev) {
        finishExport(null, (ev && ev.error) || new Error('MediaRecorder 錯誤'));
      };
      recorder.onstop = function () {
        var blob = new Blob(chunks, { type: recorder.mimeType || 'video/webm' });
        finishExport(blob, null);
      };
      renderInto(canvas, 0, { noGuides: true, ignorePreview: true });
      try {
        recorder.start(250);
      } catch (e) {
        finishExport(null, e);
        return;
      }
      var startedAt = performance.now();
      var frameCount = 0;
      function step(now) {
        if (S.destroyed) {
          try { recorder.stop(); } catch (e) {}
          return;
        }
        if (S.exportCancel) {
          try { recorder.stop(); } catch (e) { finishExport(null, null); }
          return;
        }
        var elapsed = (now - startedAt) / 1000;
        var t = Math.min(dur, elapsed);
        renderInto(canvas, t, { noGuides: true, ignorePreview: true });
        /* mirror progress into the preview */
        S.playhead = t;
        updateTransport();
        positionPlayhead();
        renderFrame(t);
        frameCount++;
        onProgress(dur > 0 ? t / dur : 1,
          '錄製中 ' + formatTimecode(t) + ' / ' + formatTimecode(dur));
        if (elapsed >= dur + 0.12) {
          onProgress(1, '封裝中');
          try { recorder.stop(); } catch (e) { finishExport(null, e); }
          return;
        }
        requestAnimationFrame(step);
      }
      requestAnimationFrame(step);
      void frameCount;
    }

    /* ============================= keyboard ============================= */

    function isEditableTarget(target) {
      if (!target) return false;
      var tag = (target.tagName || '').toLowerCase();
      return tag === 'input' || tag === 'textarea' || tag === 'select' ||
        target.isContentEditable;
    }

    function nudgeSelected(delta) {
      var ids = Object.keys(S.selectedSet);
      if (!ids.length) {
        seekTo(S.playhead + delta);
        return;
      }
      var locked = ids.some(function (id) {
        var e = findClip(S.project, id);
        return e && e.track.locked;
      });
      if (locked) { toast('選取片段位於鎖定軌道，無法微移'); return; }
      commit('微移片段', function () {
        ids.forEach(function (id) {
          var e = findClip(S.project, id);
          if (e) moveClipTo(id, Math.max(0, e.clip.start + delta), e.track.id);
        });
      });
      var entry = selectedEntry();
      if (entry) {
        setStatus('片段 @ ' + formatTimecode(entry.clip.start));
      }
    }

    function onKeyDown(ev) {
      if (S.destroyed) return;
      var key = ev.key || '';
      var lower = key.toLowerCase();
      var mod = ev.ctrlKey || ev.metaKey;

      if (mod && lower === 'z' && !ev.shiftKey) {
        if (isEditableTarget(ev.target)) return;
        ev.preventDefault(); undo(); return;
      }
      if ((mod && lower === 'y') || (mod && ev.shiftKey && lower === 'z')) {
        if (isEditableTarget(ev.target)) return;
        ev.preventDefault(); redo(); return;
      }
      if (mod && lower === 's') {
        ev.preventDefault(); saveProjectFlow(false); return;
      }
      if (mod && lower === 'd') {
        if (isEditableTarget(ev.target)) return;
        ev.preventDefault(); duplicateSelected(); return;
      }
      if (mod && lower === 'c') {
        if (isEditableTarget(ev.target)) return;
        ev.preventDefault(); copySelectedToClipboard(); return;
      }
      if (mod && lower === 'v') {
        if (isEditableTarget(ev.target)) return;
        ev.preventDefault(); pasteClipboard(); return;
      }
      if (mod && lower === 'a') {
        if (isEditableTarget(ev.target)) return;
        ev.preventDefault();
        S.selectedSet = makeSet(allClips(S.project).map(function (e) { return e.clip.id; }));
        var first = allClips(S.project)[0];
        S.selectedId = first ? first.clip.id : null;
        renderTimeline(); renderInspector();
        setStatus('已選取全部 ' + Object.keys(S.selectedSet).length + ' 個片段');
        return;
      }
      if (isEditableTarget(ev.target)) return;

      if (key === ' ' || key === 'Spacebar') {
        ev.preventDefault(); togglePlay();
      } else if (lower === 'k') {
        pause();
      } else if (lower === 'j') {
        shuttle(-1);
      } else if (lower === 'l') {
        shuttle(1);
      } else if (lower === 's') {
        splitAtPlayhead();
      } else if (lower === 'm') {
        addMarkerAtPlayhead();
      } else if (lower === 'i') {
        setLoopPoint('in');
      } else if (lower === 'o') {
        setLoopPoint('out');
      } else if (key === 'Delete' || key === 'Backspace') {
        ev.preventDefault(); deleteSelected();
      } else if (key === 'ArrowLeft') {
        ev.preventDefault(); nudgeSelected(ev.shiftKey ? -1 : -0.1);
      } else if (key === 'ArrowRight') {
        ev.preventDefault(); nudgeSelected(ev.shiftKey ? 1 : 0.1);
      } else if (key === 'ArrowUp' || key === 'ArrowDown') {
        ev.preventDefault();
        var idx = -1;
        S.project.tracks.forEach(function (t, i) {
          if (t.id === S.selectedTrackId) idx = i;
        });
        var next = clamp(idx + (key === 'ArrowUp' ? -1 : 1), 0, S.project.tracks.length - 1);
        if (S.project.tracks[next]) {
          S.selectedTrackId = S.project.tracks[next].id;
          renderTimeline();
          setStatus('選取軌道：' + S.project.tracks[next].name);
        }
      } else if (key === ',') {
        stepFrame(-1);
      } else if (key === '.') {
        stepFrame(1);
      } else if (key === 'Home') {
        ev.preventDefault(); seekTo(0);
      } else if (key === 'End') {
        ev.preventDefault(); seekTo(projectDuration());
      } else if (key === 'Escape') {
        closeClipMenu();
        exitSourcePreview();
      } else if (key === '+' || key === '=') {
        setZoom(S.pxPerSec * 1.25);
      } else if (key === '-' || key === '_') {
        setZoom(S.pxPerSec / 1.25);
      }
    }
    root.addEventListener('keydown', onKeyDown);

    /* ============================ lifecycle ============================ */

    function onWindowResize() {
      if (S.destroyed) return;
      fitStage();
      renderFrame(S.playhead);
      drawRuler();
    }
    if (win && typeof win.onResize === 'function') {
      try { win.onResize(onWindowResize); } catch (e) { /* optional */ }
    }
    var resizeObserver = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(debounce(onWindowResize, 90));
      resizeObserver.observe(R.stage);
    }

    function destroy() {
      S.destroyed = true;
      pause();
      closeClipMenu();
      if (resizeObserver) resizeObserver.disconnect();
      if (R._toastTimer) clearTimeout(R._toastTimer);
    }

    if (win && typeof win.onClose === 'function') {
      try {
        win.onClose(function () {
          if (S.exporting) {
            toast('正在匯出 WebM，請先取消匯出再關閉');
            return false;
          }
          if (S.dirty && !S.closeConfirmed) {
            showDialog(function (dialog, close) {
              dialog.appendChild(el('h3', '', '尚未存檔'));
              dialog.appendChild(el('div', 'pro-video-dbody',
                '專案「' + S.project.name + '」有未存檔的變更。\n' +
                '草稿已自動保留，下次開啟可還原；正式存檔請儲存到虛擬檔案系統。'));
              var btns = el('div', 'pro-video-dbtns');
              btns.appendChild(btn('取消', '', function () { close('cancel'); }));
              btns.appendChild(btn('不存檔關閉', '', function () { close('discard'); },
                'pro-video-danger'));
              btns.appendChild(btn('存檔後關閉', '', function () { close('save'); },
                'pro-video-primary'));
              dialog.appendChild(btns);
            }).then(function (choice) {
              if (choice === 'discard') {
                S.closeConfirmed = true;
                destroy();
                if (typeof win.close === 'function') win.close();
              } else if (choice === 'save') {
                saveProjectFlow(false).then(function (ok) {
                  if (ok) {
                    S.closeConfirmed = true;
                    destroy();
                    if (typeof win.close === 'function') win.close();
                  }
                });
              }
            });
            return false;
          }
          destroy();
          return true;
        });
      } catch (e) { /* onClose optional */ }
    }

    /* ============================== init ============================== */

    function init() {
      updateCoreWarn();
      var initial = null;
      var initialOpts = { dirty: false };
      if (args.path && vfsAvailable()) {
        try {
          initial = deserializeProject(KOS.fs.read(args.path));
          initialOpts.filePath = args.path;
        } catch (e) {
          setStatus('無法開啟 ' + args.path + '：' + (e.message || e) + '，已載入示範專案');
        }
      }
      if (!initial && args.project && isObj(args.project)) {
        initial = normalizeProject(deepClone(args.project));
      }
      if (!initial && args.demo) {
        initial = coreDemoProject() || localDemoProject();
      }
      if (!initial) {
        var draft = null;
        try {
          if (KOS.storage && typeof KOS.storage.get === 'function') {
            draft = KOS.storage.get('pro-video-draft', null);
          }
        } catch (e) { draft = null; }
        if (draft && isObj(draft.project) && allClips(normalizeProject(deepClone(draft.project))).length) {
          initial = normalizeProject(deepClone(draft.project));
          initialOpts.filePath = draft.filePath || null;
          initialOpts.dirty = true;
          setTimeout(function () {
            if (!S.destroyed) {
              toast('已還原自動草稿（' +
                new Date(draft.savedAt || Date.now()).toLocaleString('zh-TW') + '）');
            }
          }, 350);
        }
      }
      if (!initial) {
        initial = coreDemoProject() || localDemoProject();
      }
      setProject(initial, initialOpts);
      var firstClip = allClips(S.project).filter(function (e) {
        return e.clip.sourceId !== 'text';
      })[0] || allClips(S.project)[0];
      if (firstClip) {
        S.selectedId = firstClip.clip.id;
        S.selectedSet = makeSet([firstClip.clip.id]);
        S.selectedTrackId = firstClip.track.id;
        renderTimeline();
        renderInspector();
      }
      zoomFit();
      seekTo(0);
      setStatus(catalogs.corePresent
        ? '就緒 — 空白鍵播放，S 分割，左側加入示意素材'
        : '就緒（內建示意模式）— 空白鍵播放，S 分割，左側加入示意素材');
      setTimeout(function () {
        if (!S.destroyed) {
          fitStage();
          renderFrame(S.playhead);
          root.focus();
        }
      }, 80);
    }

    init();
    return { state: S, root: root, destroy: destroy };
  }

  /* =========================== registration =========================== */

  KOS.pro.videoUI.open = function (args, win) {
    return openEditor(args || {}, win || {});
  };

  if (typeof document !== 'undefined' && KOS.registerApp) {
    KOS.registerApp({
      id: 'pro-video',
      name: '影片剪輯',
      icon: '🎬',
      category: '專業工具',
      width: 1100,
      height: 720,
      open: function (args, win) { openEditor(args, win); }
    });
  }
})();
