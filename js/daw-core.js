/* WhiskyBoss Studio — DAW 專案引擎 (daw-core)
 * 純邏輯核心：專案/軌道/片段/音符模型、編輯操作、速度圖、自動化、
 * 復原/重做、序列化、播放排程事件模型。零相依，可在 Node vm headless 執行。
 * 時間單位一律為浮點拍 (beats)；音高為 MIDI note number (0..127)。
 * Clip.loopCount 為總播放次數 (1 = 只播一次，2 = 播兩次，依此類推)。
 * Note.start 為相對所屬片段起點的拍數。
 */
var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.daw = KOS.daw || {};
(function () {
  'use strict';

  /* ================= 基礎工具 ================= */

  var EPS = 1e-9;
  var idCounter = 0;

  function genId(prefix) {
    idCounter = (idCounter + 1) % 0xffffff;
    var rand = Math.floor(Math.random() * 0xffffff).toString(36);
    var time = Date.now().toString(36);
    return (prefix || 'id') + '_' + time + '_' + idCounter.toString(36) + rand;
  }

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, fallback) { return isNum(v) ? v : fallback; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function clamp01(v) { return clamp(num(v, 0), 0, 1); }
  function roundTo(v, places) {
    var f = Math.pow(10, places || 0);
    return Math.round(v * f) / f;
  }
  function nearlyEqual(a, b, eps) { return Math.abs(a - b) <= (eps || EPS); }
  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }
  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  function deepClone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      var arr = new Array(value.length);
      for (var i = 0; i < value.length; i++) arr[i] = deepClone(value[i]);
      return arr;
    }
    var out = {};
    for (var k in value) {
      if (hasOwn(value, k)) out[k] = deepClone(value[k]);
    }
    return out;
  }

  function deepEqual(a, b) {
    if (a === b) return true;
    if (typeof a === 'number' && typeof b === 'number') return nearlyEqual(a, b, 1e-9);
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    var ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (var i = 0; i < ka.length; i++) {
      if (!hasOwn(b, ka[i])) return false;
      if (!deepEqual(a[ka[i]], b[ka[i]])) return false;
    }
    return true;
  }

  function mergeDefaults(target, defaults) {
    var out = deepClone(defaults || {});
    if (!isPlainObject(target)) return out;
    for (var k in target) {
      if (!hasOwn(target, k)) continue;
      if (isPlainObject(target[k]) && isPlainObject(out[k])) {
        out[k] = mergeDefaults(target[k], out[k]);
      } else if (target[k] !== undefined) {
        out[k] = deepClone(target[k]);
      }
    }
    return out;
  }

  function sortBy(arr, keyFn) {
    return arr.slice().sort(function (a, b) {
      var ka = keyFn(a), kb = keyFn(b);
      if (ka < kb) return -1;
      if (ka > kb) return 1;
      return 0;
    });
  }

  function findIndex(arr, pred) {
    for (var i = 0; i < arr.length; i++) if (pred(arr[i], i)) return i;
    return -1;
  }
  function findById(arr, id) {
    var i = findIndex(arr || [], function (x) { return x && x.id === id; });
    return i >= 0 ? arr[i] : null;
  }
  function removeById(arr, id) {
    var i = findIndex(arr || [], function (x) { return x && x.id === id; });
    if (i < 0) return null;
    return arr.splice(i, 1)[0];
  }
  function uniqueIds(items) {
    var seen = {}, out = [];
    (items || []).forEach(function (it) {
      var id = typeof it === 'string' ? it : (it && it.id);
      if (id && !seen[id]) { seen[id] = true; out.push(id); }
    });
    return out;
  }
  function overlap(aStart, aEnd, bStart, bEnd) {
    return aStart < bEnd - EPS && bStart < aEnd - EPS;
  }
  function rangeContains(start, end, beat) {
    return beat >= start - EPS && beat < end - EPS;
  }
  function nowIso() { return new Date().toISOString(); }
  function touch(project) {
    if (project) project.modifiedAt = nowIso();
  }
  function fail(message) { throw new Error('[daw-core] ' + message); }
  function requireProject(project) {
    if (!isPlainObject(project) || !Array.isArray(project.tracks)) {
      fail('專案物件無效');
    }
    return project;
  }
  function requireTrack(project, trackId) {
    var t = findById(requireProject(project).tracks, trackId);
    if (!t) fail('找不到軌道：' + trackId);
    return t;
  }
  function requireClip(track, clipId) {
    var c = findById(track.clips || [], clipId);
    if (!c) fail('找不到片段：' + clipId);
    return c;
  }
  /* 惰性取得同儕模組（theory / synth 等），呼叫時才解析，避免載入順序問題 */
  function sibling(name) {
    return (KOS.daw && KOS.daw[name]) || null;
  }

  /* ================= 常數與預設 ================= */

  var PROJECT_APP = 'kavalan-daw';
  var PROJECT_VERSION = 1;
  var TICKS_PER_BEAT = 480;
  var TRACK_TYPES = ['midi', 'drum', 'audio'];
  var TRACK_COLORS = [
    '#e74c3c', '#e67e22', '#f1c40f', '#2ecc71', '#1abc9c',
    '#3498db', '#9b59b6', '#e91e63', '#00bcd4', '#8bc34a',
    '#ff9800', '#795548', '#607d8b', '#cddc39', '#ff5722', '#673ab7'
  ];
  var NOTE_NAMES_ZH = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var AUTOMATION_CURVES = ['linear', 'step', 'exponential', 's-curve'];
  var GRID_NAMES = [
    '1/1', '1/2', '1/4', '1/8', '1/16', '1/32', '1/64',
    '1/2.', '1/4.', '1/8.', '1/16.', '1/32.',
    '1/2T', '1/4T', '1/8T', '1/16T', '1/32T'
  ];

  /* 樂器預設：kind 供 synth 模組對應，params 為通用合成參數 */
  var INSTRUMENT_PRESETS = {
    'drum-kit': { kind: 'drum', preset: '鼓組', params: { tune: 0, decay: 0.5, punch: 0.7 } },
    'synth-bass': { kind: 'synth', preset: '合成貝斯', params: { waveform: 'sawtooth', cutoff: 0.45, resonance: 0.4, attack: 0.005, decay: 0.18, sustain: 0.6, release: 0.12 } },
    'electric-piano': { kind: 'synth', preset: '電鋼琴', params: { waveform: 'triangle', cutoff: 0.8, resonance: 0.1, attack: 0.003, decay: 0.4, sustain: 0.35, release: 0.3 } },
    'lead-synth': { kind: 'synth', preset: '主奏合成器', params: { waveform: 'square', cutoff: 0.7, resonance: 0.3, attack: 0.01, decay: 0.15, sustain: 0.8, release: 0.2, glide: 0.03 } },
    'pad': { kind: 'synth', preset: '鋪底音色', params: { waveform: 'sawtooth', cutoff: 0.5, resonance: 0.15, attack: 0.4, decay: 0.6, sustain: 0.7, release: 0.8, detune: 8 } },
    'pluck': { kind: 'synth', preset: '撥弦', params: { waveform: 'triangle', cutoff: 0.9, resonance: 0.2, attack: 0.002, decay: 0.25, sustain: 0.05, release: 0.15 } },
    'organ': { kind: 'synth', preset: '風琴', params: { waveform: 'sine', cutoff: 0.85, resonance: 0.05, attack: 0.02, decay: 0.05, sustain: 0.95, release: 0.08 } },
    'strings': { kind: 'synth', preset: '弦樂群', params: { waveform: 'sawtooth', cutoff: 0.6, resonance: 0.1, attack: 0.25, decay: 0.3, sustain: 0.85, release: 0.5, detune: 6 } },
    'sampler': { kind: 'sampler', preset: '取樣器', params: { rootNote: 60, gain: 1, loop: false } },
    'audio': { kind: 'audio', preset: '音訊軌', params: { gain: 1 } }
  };

  /* 效果器預設參數（供 effects / mixer 模組使用） */
  var EFFECT_DEFAULTS = {
    'eq': { lowGain: 0, midGain: 0, highGain: 0, lowFreq: 120, midFreq: 1000, highFreq: 6000 },
    'compressor': { threshold: -18, ratio: 3, attack: 0.01, release: 0.18, knee: 12, makeup: 0 },
    'reverb': { mix: 0.25, decay: 2.2, preDelay: 0.02, damping: 0.5 },
    'delay': { mix: 0.2, timeBeats: 0.75, feedback: 0.35, pingPong: false },
    'chorus': { mix: 0.3, rate: 0.6, depth: 0.4 },
    'distortion': { drive: 0.4, mix: 0.7, tone: 0.5 },
    'filter': { type: 'lowpass', cutoff: 0.75, resonance: 0.3 },
    'gate': { threshold: -42, attack: 0.002, release: 0.12 },
    'limiter': { ceiling: -0.3, release: 0.08 },
    'phaser': { mix: 0.35, rate: 0.4, depth: 0.6 },
    'tremolo': { mix: 0.5, rate: 5, depth: 0.5 },
    'bitcrusher': { bits: 8, rateReduction: 4, mix: 0.6 }
  };

  function defaultInstrument(key) {
    var p = INSTRUMENT_PRESETS[key] || INSTRUMENT_PRESETS['electric-piano'];
    return deepClone(p);
  }
  function createEffect(type, params) {
    var base = EFFECT_DEFAULTS[type] || {};
    return {
      type: type || 'eq',
      params: mergeDefaults(params || {}, base),
      bypass: false
    };
  }
  function listInstrumentPresets() {
    return Object.keys(INSTRUMENT_PRESETS).map(function (key) {
      var p = INSTRUMENT_PRESETS[key];
      return { key: key, kind: p.kind, preset: p.preset, params: deepClone(p.params) };
    });
  }
  function listEffectTypes() {
    return Object.keys(EFFECT_DEFAULTS).map(function (type) {
      return { type: type, params: deepClone(EFFECT_DEFAULTS[type]) };
    });
  }

  /* ================= 工廠函式 ================= */

  function createNote(opts) {
    opts = opts || {};
    var note = {
      id: opts.id || genId('note'),
      pitch: clamp(Math.round(num(opts.pitch, 60)), 0, 127),
      start: Math.max(0, num(opts.start, 0)),
      length: Math.max(1 / 64, num(opts.length, 1)),
      velocity: clamp(Math.round(num(opts.velocity, 100)), 1, 127)
    };
    if (opts.muted) note.muted = true;
    return note;
  }

  function createClip(opts) {
    opts = opts || {};
    var clip = {
      id: opts.id || genId('clip'),
      name: opts.name || '未命名片段',
      startBeat: Math.max(0, num(opts.startBeat, 0)),
      lengthBeats: Math.max(1 / 64, num(opts.lengthBeats, 4)),
      notes: [],
      loopCount: Math.max(1, Math.round(num(opts.loopCount, 1))),
      muted: !!opts.muted,
      color: opts.color || TRACK_COLORS[5]
    };
    if (Array.isArray(opts.notes)) {
      clip.notes = opts.notes.map(function (n) { return createNote(n); });
      sortNotes(clip.notes);
    }
    return clip;
  }

  function createTrack(opts) {
    opts = opts || {};
    var type = TRACK_TYPES.indexOf(opts.type) >= 0 ? opts.type : 'midi';
    var presetKey = opts.preset ||
      (type === 'drum' ? 'drum-kit' : (type === 'audio' ? 'audio' : 'electric-piano'));
    var track = {
      id: opts.id || genId('track'),
      name: opts.name || '未命名軌道',
      type: type,
      instrument: opts.instrument ? mergeDefaults(opts.instrument, defaultInstrument(presetKey))
        : defaultInstrument(presetKey),
      clips: [],
      volume: clamp01(num(opts.volume, 0.8)),
      pan: clamp(num(opts.pan, 0), -1, 1),
      mute: !!opts.mute,
      solo: !!opts.solo,
      sends: isPlainObject(opts.sends) ? deepClone(opts.sends) : {},
      effects: Array.isArray(opts.effects)
        ? opts.effects.map(function (e) { return createEffect(e.type, e.params); })
        : [],
      automation: isPlainObject(opts.automation) ? deepClone(opts.automation) : {},
      color: opts.color || TRACK_COLORS[0],
      armed: !!opts.armed
    };
    if (Array.isArray(opts.clips)) {
      track.clips = opts.clips.map(function (c) {
        var clip = createClip(c);
        if (!c.color) clip.color = track.color;
        return clip;
      });
      sortClips(track.clips);
    }
    return track;
  }

  function createBus(opts) {
    opts = opts || {};
    return {
      id: opts.id || genId('bus'),
      name: opts.name || '匯流排',
      volume: clamp01(num(opts.volume, 0.8)),
      pan: clamp(num(opts.pan, 0), -1, 1),
      effects: Array.isArray(opts.effects)
        ? opts.effects.map(function (e) { return createEffect(e.type, e.params); })
        : []
    };
  }

  function createMarker(beat, name, color) {
    return {
      beat: Math.max(0, num(beat, 0)),
      name: name || '標記',
      color: color || '#f1c40f'
    };
  }

  function defaultTracks() {
    return [
      createTrack({ name: '鼓組', type: 'drum', preset: 'drum-kit', color: TRACK_COLORS[0], volume: 0.85 }),
      createTrack({ name: '貝斯', type: 'midi', preset: 'synth-bass', color: TRACK_COLORS[5], volume: 0.8 }),
      createTrack({ name: '鍵盤', type: 'midi', preset: 'electric-piano', color: TRACK_COLORS[3], volume: 0.75 }),
      createTrack({ name: '主奏', type: 'midi', preset: 'lead-synth', color: TRACK_COLORS[6], volume: 0.7 })
    ];
  }

  function createProject(opts) {
    opts = opts || {};
    var bpm = clamp(num(opts.bpm, 120), 20, 400);
    var timeSig = normalizeTimeSig(opts.timeSig);
    var project = {
      app: PROJECT_APP,
      version: PROJECT_VERSION,
      name: opts.name || '未命名專案',
      bpm: bpm,
      tempoMap: normalizeTempoMap(opts.tempoMap, bpm),
      timeSig: timeSig,
      swing: clamp01(num(opts.swing, 0)),
      metronome: {
        enabled: !!(opts.metronome && opts.metronome.enabled),
        accent: !opts.metronome || opts.metronome.accent !== false
      },
      countInBars: clamp(Math.round(num(opts.countInBars, 1)), 0, 8),
      tracks: [],
      buses: [],
      markers: [],
      loop: { start: 0, end: beatsPerBar(timeSig) * 4, enabled: false },
      master: { volume: 0.9, pan: 0, effects: [] },
      createdAt: opts.createdAt || nowIso(),
      modifiedAt: opts.modifiedAt || nowIso()
    };
    if (isPlainObject(opts.loop)) {
      project.loop.start = Math.max(0, num(opts.loop.start, 0));
      project.loop.end = Math.max(project.loop.start + EPS, num(opts.loop.end, project.loop.end));
      project.loop.enabled = !!opts.loop.enabled;
    }
    if (isPlainObject(opts.master)) {
      project.master.volume = clamp01(num(opts.master.volume, 0.9));
      project.master.pan = clamp(num(opts.master.pan, 0), -1, 1);
      if (Array.isArray(opts.master.effects)) {
        project.master.effects = opts.master.effects.map(function (e) {
          return createEffect(e.type, e.params);
        });
      }
    }
    if (Array.isArray(opts.tracks)) {
      project.tracks = opts.tracks.map(function (t) { return createTrack(t); });
    } else if (opts.empty !== true) {
      project.tracks = defaultTracks();
    }
    if (Array.isArray(opts.buses)) {
      project.buses = opts.buses.map(function (b) { return createBus(b); });
    } else {
      project.buses = [
        createBus({ name: '殘響', effects: [{ type: 'reverb' }] }),
        createBus({ name: '延遲', effects: [{ type: 'delay' }] })
      ];
    }
    if (Array.isArray(opts.markers)) {
      project.markers = opts.markers.map(function (m) {
        return createMarker(m.beat, m.name, m.color);
      });
      sortMarkers(project.markers);
    }
    return project;
  }

  function normalizeTimeSig(sig) {
    if (Array.isArray(sig) && sig.length >= 2) {
      var numBeats = clamp(Math.round(num(sig[0], 4)), 1, 32);
      var den = Math.round(num(sig[1], 4));
      if ([1, 2, 4, 8, 16, 32].indexOf(den) < 0) den = 4;
      return [numBeats, den];
    }
    return [4, 4];
  }
  function beatsPerBar(timeSig) {
    var sig = normalizeTimeSig(timeSig);
    return sig[0] * (4 / sig[1]);
  }
  function normalizeTempoMap(map, fallbackBpm) {
    var points = [];
    if (Array.isArray(map)) {
      map.forEach(function (p) {
        if (p && isNum(p.beat) && isNum(p.bpm)) {
          points.push({ beat: Math.max(0, p.beat), bpm: clamp(p.bpm, 20, 400) });
        }
      });
    }
    points.sort(function (a, b) { return a.beat - b.beat; });
    /* 同拍重複點保留最後一個 */
    var dedup = [];
    points.forEach(function (p) {
      if (dedup.length && nearlyEqual(dedup[dedup.length - 1].beat, p.beat)) {
        dedup[dedup.length - 1] = p;
      } else dedup.push(p);
    });
    if (!dedup.length || dedup[0].beat > EPS) {
      dedup.unshift({ beat: 0, bpm: clamp(num(fallbackBpm, 120), 20, 400) });
    }
    return dedup;
  }
  function sortNotes(notes) {
    notes.sort(function (a, b) {
      if (!nearlyEqual(a.start, b.start)) return a.start - b.start;
      return a.pitch - b.pitch;
    });
    return notes;
  }
  function sortClips(clips) {
    clips.sort(function (a, b) { return a.startBeat - b.startBeat; });
    return clips;
  }
  function sortMarkers(markers) {
    markers.sort(function (a, b) { return a.beat - b.beat; });
    return markers;
  }
  function clipEndBeat(clip) {
    return clip.startBeat + clip.lengthBeats * Math.max(1, clip.loopCount || 1);
  }
  function clipPlayLength(clip) {
    return clip.lengthBeats * Math.max(1, clip.loopCount || 1);
  }

  /* ================= 復原 / 重做（快照式指令堆疊） =================
   * 每個 mutating 操作在變更前呼叫 recordBefore() 存入深拷貝快照。
   * 交易 (transaction) 期間只在開始時存一份，整組操作一次復原。
   * 歷史狀態存在 WeakMap，不污染專案 JSON。 */

  var historyStore = (typeof WeakMap !== 'undefined') ? new WeakMap() : null;
  var DEFAULT_HISTORY_LIMIT = 100;

  function historyState(project) {
    if (!historyStore) fail('此環境不支援 WeakMap，無法使用復原功能');
    var st = historyStore.get(project);
    if (!st) {
      st = {
        undoStack: [], redoStack: [],
        limit: DEFAULT_HISTORY_LIMIT,
        txnDepth: 0, txnLabel: null, txnSnapshot: null,
        suppress: 0
      };
      historyStore.set(project, st);
    }
    return st;
  }
  function snapshotProject(project) { return deepClone(project); }
  /* 就地還原並盡量保留物件參照（依 id 對應陣列元素），
   * 讓 UI 持有的 track/clip 參照在 undo/redo 後仍然有效。 */
  function reconcileValue(current, snap) {
    if (Array.isArray(snap)) {
      if (!Array.isArray(current)) return deepClone(snap);
      var byId = {};
      current.forEach(function (item) {
        if (isPlainObject(item) && item.id) byId[item.id] = item;
      });
      var next = snap.map(function (item, i) {
        if (isPlainObject(item) && item.id && byId[item.id]) {
          return reconcileValue(byId[item.id], item);
        }
        if (isPlainObject(item) && isPlainObject(current[i]) && !current[i].id) {
          return reconcileValue(current[i], item);
        }
        return deepClone(item);
      });
      current.length = 0;
      next.forEach(function (item) { current.push(item); });
      return current;
    }
    if (isPlainObject(snap)) {
      if (!isPlainObject(current)) return deepClone(snap);
      Object.keys(current).forEach(function (k) {
        if (!hasOwn(snap, k)) delete current[k];
      });
      Object.keys(snap).forEach(function (k) {
        current[k] = reconcileValue(current[k], snap[k]);
      });
      return current;
    }
    return snap;
  }
  function restoreProject(project, snap) {
    return reconcileValue(project, snap);
  }
  function recordBefore(project, label) {
    if (!project || !Array.isArray(project.tracks)) return;
    var st = historyState(project);
    if (st.suppress > 0 || st.txnDepth > 0) return;
    st.undoStack.push({ label: label || '編輯', snapshot: snapshotProject(project), at: Date.now() });
    if (st.undoStack.length > st.limit) {
      st.undoStack.splice(0, st.undoStack.length - st.limit);
    }
    st.redoStack.length = 0;
  }
  function canUndo(project) { return historyState(project).undoStack.length > 0; }
  function canRedo(project) { return historyState(project).redoStack.length > 0; }
  function undoLabel(project) {
    var s = historyState(project).undoStack;
    return s.length ? s[s.length - 1].label : null;
  }
  function redoLabel(project) {
    var s = historyState(project).redoStack;
    return s.length ? s[s.length - 1].label : null;
  }
  function undo(project) {
    requireProject(project);
    var st = historyState(project);
    if (!st.undoStack.length) return null;
    var entry = st.undoStack.pop();
    st.redoStack.push({ label: entry.label, snapshot: snapshotProject(project), at: Date.now() });
    st.suppress++;
    try { restoreProject(project, entry.snapshot); } finally { st.suppress--; }
    return entry.label;
  }
  function redo(project) {
    requireProject(project);
    var st = historyState(project);
    if (!st.redoStack.length) return null;
    var entry = st.redoStack.pop();
    st.undoStack.push({ label: entry.label, snapshot: snapshotProject(project), at: Date.now() });
    st.suppress++;
    try { restoreProject(project, entry.snapshot); } finally { st.suppress--; }
    return entry.label;
  }
  function setHistoryLimit(project, limit) {
    var st = historyState(project);
    st.limit = clamp(Math.round(num(limit, DEFAULT_HISTORY_LIMIT)), 1, 1000);
    if (st.undoStack.length > st.limit) {
      st.undoStack.splice(0, st.undoStack.length - st.limit);
    }
    return st.limit;
  }
  function clearHistory(project) {
    var st = historyState(project);
    st.undoStack.length = 0;
    st.redoStack.length = 0;
    st.txnDepth = 0;
    st.txnSnapshot = null;
    st.txnLabel = null;
  }
  function historyInfo(project) {
    var st = historyState(project);
    return {
      undoCount: st.undoStack.length,
      redoCount: st.redoStack.length,
      undoLabel: undoLabel(project),
      redoLabel: redoLabel(project),
      limit: st.limit,
      inTransaction: st.txnDepth > 0,
      undoLabels: st.undoStack.map(function (e) { return e.label; }),
      redoLabels: st.redoStack.map(function (e) { return e.label; })
    };
  }
  function beginTransaction(project, label) {
    requireProject(project);
    var st = historyState(project);
    if (st.txnDepth === 0) {
      st.txnSnapshot = snapshotProject(project);
      st.txnLabel = label || '批次編輯';
    }
    st.txnDepth++;
    return st.txnDepth;
  }
  function commitTransaction(project) {
    var st = historyState(project);
    if (st.txnDepth === 0) return false;
    st.txnDepth--;
    if (st.txnDepth > 0) return false;
    var before = st.txnSnapshot, label = st.txnLabel;
    st.txnSnapshot = null;
    st.txnLabel = null;
    if (before && !deepEqual(before, project)) {
      st.undoStack.push({ label: label, snapshot: before, at: Date.now() });
      if (st.undoStack.length > st.limit) {
        st.undoStack.splice(0, st.undoStack.length - st.limit);
      }
      st.redoStack.length = 0;
      touch(project);
      return true;
    }
    return false;
  }
  function rollbackTransaction(project) {
    var st = historyState(project);
    if (st.txnDepth === 0 || !st.txnSnapshot) return false;
    var snap = st.txnSnapshot;
    st.txnDepth = 0;
    st.txnSnapshot = null;
    st.txnLabel = null;
    st.suppress++;
    try { restoreProject(project, snap); } finally { st.suppress--; }
    return true;
  }
  /* 執行一組變更並記為單一復原步驟；fn 拋錯時自動回滾 */
  function execute(project, label, fn) {
    beginTransaction(project, label);
    try {
      var result = fn(project);
      commitTransaction(project);
      return result;
    } catch (err) {
      rollbackTransaction(project);
      throw err;
    }
  }
  /* 暫停記錄（載入專案、程式化重建時使用） */
  function withoutHistory(project, fn) {
    var st = historyState(project);
    st.suppress++;
    try { return fn(project); } finally { st.suppress--; }
  }

  /* ================= 查詢 ================= */

  function getTrack(project, trackId) {
    return findById(requireProject(project).tracks, trackId);
  }
  function getTrackIndex(project, trackId) {
    return findIndex(requireProject(project).tracks, function (t) { return t.id === trackId; });
  }
  function getClip(project, trackId, clipId) {
    var t = getTrack(project, trackId);
    return t ? findById(t.clips, clipId) : null;
  }
  /* 跨軌道以 clipId 尋找，回傳 {track, clip, trackIndex, clipIndex} */
  function locateClip(project, clipId) {
    requireProject(project);
    for (var i = 0; i < project.tracks.length; i++) {
      var clips = project.tracks[i].clips || [];
      for (var j = 0; j < clips.length; j++) {
        if (clips[j].id === clipId) {
          return { track: project.tracks[i], clip: clips[j], trackIndex: i, clipIndex: j };
        }
      }
    }
    return null;
  }
  function locateNote(project, noteId) {
    requireProject(project);
    for (var i = 0; i < project.tracks.length; i++) {
      var clips = project.tracks[i].clips || [];
      for (var j = 0; j < clips.length; j++) {
        var notes = clips[j].notes || [];
        for (var k = 0; k < notes.length; k++) {
          if (notes[k].id === noteId) {
            return {
              track: project.tracks[i], clip: clips[j], note: notes[k],
              trackIndex: i, clipIndex: j, noteIndex: k
            };
          }
        }
      }
    }
    return null;
  }
  function allClips(project) {
    var out = [];
    requireProject(project).tracks.forEach(function (t) {
      (t.clips || []).forEach(function (c) { out.push({ track: t, clip: c }); });
    });
    return out;
  }
  function clipsAtBeat(project, beat, trackId) {
    return allClips(project).filter(function (e) {
      if (trackId && e.track.id !== trackId) return false;
      return rangeContains(e.clip.startBeat, clipEndBeat(e.clip), beat);
    });
  }
  function clipsInRange(project, startBeat, endBeat, trackId) {
    return allClips(project).filter(function (e) {
      if (trackId && e.track.id !== trackId) return false;
      return overlap(e.clip.startBeat, clipEndBeat(e.clip), startBeat, endBeat);
    });
  }
  function projectEndBeat(project) {
    var end = 0;
    allClips(project).forEach(function (e) {
      end = Math.max(end, clipEndBeat(e.clip));
    });
    (project.markers || []).forEach(function (m) { end = Math.max(end, m.beat); });
    return end;
  }
  function isTrackAudible(project, track) {
    if (!track || track.mute) return false;
    var anySolo = project.tracks.some(function (t) { return t.solo; });
    return !anySolo || !!track.solo;
  }
  function audibleTracks(project) {
    requireProject(project);
    return project.tracks.filter(function (t) { return isTrackAudible(project, t); });
  }
  function armedTracks(project) {
    return requireProject(project).tracks.filter(function (t) { return t.armed; });
  }
  function nextTrackColor(project) {
    var used = {};
    requireProject(project).tracks.forEach(function (t) { used[t.color] = true; });
    for (var i = 0; i < TRACK_COLORS.length; i++) {
      if (!used[TRACK_COLORS[i]]) return TRACK_COLORS[i];
    }
    return TRACK_COLORS[project.tracks.length % TRACK_COLORS.length];
  }
  function uniqueTrackName(project, base) {
    var names = {};
    project.tracks.forEach(function (t) { names[t.name] = true; });
    if (!names[base]) return base;
    var n = 2;
    while (names[base + ' ' + n]) n++;
    return base + ' ' + n;
  }

  /* ================= 軌道 CRUD ================= */

  function addTrack(project, opts, index) {
    requireProject(project);
    recordBefore(project, '新增軌道');
    opts = opts || {};
    if (!opts.color) opts.color = nextTrackColor(project);
    if (!opts.name) {
      var label = opts.type === 'drum' ? '鼓組' : (opts.type === 'audio' ? '音訊軌' : 'MIDI 軌');
      opts.name = uniqueTrackName(project, label);
    }
    var track = createTrack(opts);
    if (isNum(index)) {
      var i = clamp(Math.round(index), 0, project.tracks.length);
      project.tracks.splice(i, 0, track);
    } else {
      project.tracks.push(track);
    }
    touch(project);
    return track;
  }
  function removeTrack(project, trackId) {
    requireProject(project);
    var i = getTrackIndex(project, trackId);
    if (i < 0) return null;
    recordBefore(project, '刪除軌道');
    var removed = project.tracks.splice(i, 1)[0];
    touch(project);
    return removed;
  }
  function duplicateTrack(project, trackId, opts) {
    requireProject(project);
    var src = requireTrack(project, trackId);
    recordBefore(project, '複製軌道');
    opts = opts || {};
    var copy = deepClone(src);
    copy.id = genId('track');
    copy.name = opts.name || uniqueTrackName(project, src.name + ' 複本');
    copy.armed = false;
    copy.clips = src.clips.map(function (c) { return cloneClipFresh(c); });
    var at = getTrackIndex(project, trackId) + 1;
    project.tracks.splice(at, 0, copy);
    touch(project);
    return copy;
  }
  function reorderTrack(project, trackId, newIndex) {
    requireProject(project);
    var from = getTrackIndex(project, trackId);
    if (from < 0) return false;
    var to = clamp(Math.round(num(newIndex, from)), 0, project.tracks.length - 1);
    if (from === to) return false;
    recordBefore(project, '移動軌道');
    var track = project.tracks.splice(from, 1)[0];
    project.tracks.splice(to, 0, track);
    touch(project);
    return true;
  }
  function moveTrackBy(project, trackId, delta) {
    var from = getTrackIndex(project, trackId);
    if (from < 0) return false;
    return reorderTrack(project, trackId, from + Math.round(num(delta, 0)));
  }
  function renameTrack(project, trackId, name) {
    var t = requireTrack(project, trackId);
    recordBefore(project, '重新命名軌道');
    t.name = String(name || '').trim() || t.name;
    touch(project);
    return t;
  }
  function setTrackProps(project, trackId, props) {
    var t = requireTrack(project, trackId);
    recordBefore(project, '調整軌道');
    props = props || {};
    if (props.name !== undefined) t.name = String(props.name);
    if (props.volume !== undefined) t.volume = clamp01(props.volume);
    if (props.pan !== undefined) t.pan = clamp(num(props.pan, 0), -1, 1);
    if (props.mute !== undefined) t.mute = !!props.mute;
    if (props.solo !== undefined) t.solo = !!props.solo;
    if (props.armed !== undefined) t.armed = !!props.armed;
    if (props.color !== undefined) t.color = props.color;
    if (props.type !== undefined && TRACK_TYPES.indexOf(props.type) >= 0) t.type = props.type;
    if (props.instrument !== undefined) {
      t.instrument = mergeDefaults(props.instrument, t.instrument);
    }
    touch(project);
    return t;
  }
  function setTrackInstrument(project, trackId, presetKey, params) {
    var t = requireTrack(project, trackId);
    recordBefore(project, '更換樂器');
    t.instrument = defaultInstrument(presetKey);
    if (isPlainObject(params)) {
      t.instrument.params = mergeDefaults(params, t.instrument.params);
    }
    touch(project);
    return t.instrument;
  }
  function setTrackSend(project, trackId, busId, amount) {
    var t = requireTrack(project, trackId);
    recordBefore(project, '調整傳送');
    if (!isPlainObject(t.sends)) t.sends = {};
    var v = clamp01(num(amount, 0));
    if (v <= EPS) delete t.sends[busId];
    else t.sends[busId] = v;
    touch(project);
    return t.sends;
  }
  function addTrackEffect(project, trackId, type, params, index) {
    var t = requireTrack(project, trackId);
    recordBefore(project, '新增效果器');
    var fx = createEffect(type, params);
    if (isNum(index)) t.effects.splice(clamp(Math.round(index), 0, t.effects.length), 0, fx);
    else t.effects.push(fx);
    touch(project);
    return fx;
  }
  function removeTrackEffect(project, trackId, index) {
    var t = requireTrack(project, trackId);
    if (index < 0 || index >= t.effects.length) return null;
    recordBefore(project, '移除效果器');
    var removed = t.effects.splice(index, 1)[0];
    touch(project);
    return removed;
  }
  function moveTrackEffect(project, trackId, fromIndex, toIndex) {
    var t = requireTrack(project, trackId);
    if (fromIndex < 0 || fromIndex >= t.effects.length) return false;
    var to = clamp(Math.round(toIndex), 0, t.effects.length - 1);
    if (fromIndex === to) return false;
    recordBefore(project, '移動效果器');
    var fx = t.effects.splice(fromIndex, 1)[0];
    t.effects.splice(to, 0, fx);
    touch(project);
    return true;
  }
  function setEffectBypass(project, trackId, index, bypass) {
    var t = requireTrack(project, trackId);
    if (!t.effects[index]) return false;
    recordBefore(project, bypass ? '旁通效果器' : '啟用效果器');
    t.effects[index].bypass = !!bypass;
    touch(project);
    return true;
  }
  function setEffectParam(project, trackId, index, param, value) {
    var t = requireTrack(project, trackId);
    if (!t.effects[index]) return false;
    recordBefore(project, '調整效果器參數');
    if (!isPlainObject(t.effects[index].params)) t.effects[index].params = {};
    t.effects[index].params[param] = value;
    touch(project);
    return true;
  }
  function clearSolo(project) {
    requireProject(project);
    if (!project.tracks.some(function (t) { return t.solo; })) return false;
    recordBefore(project, '清除獨奏');
    project.tracks.forEach(function (t) { t.solo = false; });
    touch(project);
    return true;
  }
  function soloExclusive(project, trackId) {
    requireProject(project);
    requireTrack(project, trackId);
    recordBefore(project, '獨奏軌道');
    project.tracks.forEach(function (t) { t.solo = (t.id === trackId); });
    touch(project);
    return true;
  }
  function armExclusive(project, trackId) {
    requireProject(project);
    requireTrack(project, trackId);
    recordBefore(project, '錄音待命');
    project.tracks.forEach(function (t) { t.armed = (t.id === trackId); });
    touch(project);
    return true;
  }

  /* ================= 匯流排 CRUD ================= */

  function addBus(project, opts) {
    requireProject(project);
    recordBefore(project, '新增匯流排');
    var bus = createBus(opts || {});
    project.buses.push(bus);
    touch(project);
    return bus;
  }
  function removeBus(project, busId) {
    requireProject(project);
    var i = findIndex(project.buses, function (b) { return b.id === busId; });
    if (i < 0) return null;
    recordBefore(project, '刪除匯流排');
    var removed = project.buses.splice(i, 1)[0];
    project.tracks.forEach(function (t) {
      if (t.sends) delete t.sends[busId];
    });
    touch(project);
    return removed;
  }
  function setBusProps(project, busId, props) {
    requireProject(project);
    var bus = findById(project.buses, busId);
    if (!bus) fail('找不到匯流排：' + busId);
    recordBefore(project, '調整匯流排');
    props = props || {};
    if (props.name !== undefined) bus.name = String(props.name);
    if (props.volume !== undefined) bus.volume = clamp01(props.volume);
    if (props.pan !== undefined) bus.pan = clamp(num(props.pan, 0), -1, 1);
    touch(project);
    return bus;
  }
  function setMasterProps(project, props) {
    requireProject(project);
    recordBefore(project, '調整主輸出');
    props = props || {};
    if (props.volume !== undefined) project.master.volume = clamp01(props.volume);
    if (props.pan !== undefined) project.master.pan = clamp(num(props.pan, 0), -1, 1);
    touch(project);
    return project.master;
  }

  /* ================= 片段 CRUD ================= */

  function cloneClipFresh(clip) {
    var copy = deepClone(clip);
    copy.id = genId('clip');
    copy.notes = (copy.notes || []).map(function (n) {
      n.id = genId('note');
      return n;
    });
    return copy;
  }
  function clipCollisions(track, clip, ignoreId) {
    var start = clip.startBeat, end = clipEndBeat(clip);
    return (track.clips || []).filter(function (c) {
      if (ignoreId && c.id === ignoreId) return false;
      return overlap(start, end, c.startBeat, clipEndBeat(c));
    });
  }
  /* 找軌道上從 fromBeat 起第一個能放下 lengthBeats 的空位 */
  function findFreeSlot(track, fromBeat, lengthBeats) {
    var sorted = sortClips((track.clips || []).slice());
    var cursor = Math.max(0, num(fromBeat, 0));
    for (var i = 0; i < sorted.length; i++) {
      var c = sorted[i];
      if (clipEndBeat(c) <= cursor + EPS) continue;
      if (c.startBeat >= cursor + lengthBeats - EPS) return cursor;
      cursor = Math.max(cursor, clipEndBeat(c));
    }
    return cursor;
  }
  function addClip(project, trackId, opts) {
    var t = requireTrack(project, trackId);
    recordBefore(project, '新增片段');
    opts = opts || {};
    if (!opts.color) opts.color = t.color;
    if (!opts.name) opts.name = t.name + ' 片段';
    var clip = createClip(opts);
    t.clips.push(clip);
    sortClips(t.clips);
    touch(project);
    return clip;
  }
  function removeClip(project, trackId, clipId) {
    var t = requireTrack(project, trackId);
    var i = findIndex(t.clips, function (c) { return c.id === clipId; });
    if (i < 0) return null;
    recordBefore(project, '刪除片段');
    var removed = t.clips.splice(i, 1)[0];
    touch(project);
    return removed;
  }
  function duplicateClip(project, trackId, clipId, opts) {
    var t = requireTrack(project, trackId);
    var src = requireClip(t, clipId);
    recordBefore(project, '複製片段');
    opts = opts || {};
    var copy = cloneClipFresh(src);
    copy.name = opts.name || (src.name + ' 複本');
    if (isNum(opts.startBeat)) {
      copy.startBeat = Math.max(0, opts.startBeat);
    } else {
      copy.startBeat = findFreeSlot(t, clipEndBeat(src), clipPlayLength(src));
    }
    t.clips.push(copy);
    sortClips(t.clips);
    touch(project);
    return copy;
  }
  function renameClip(project, trackId, clipId, name) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    recordBefore(project, '重新命名片段');
    c.name = String(name || '').trim() || c.name;
    touch(project);
    return c;
  }
  function setClipProps(project, trackId, clipId, props) {
    var t = requireTrack(project, trackId);
    var c = requireClip(t, clipId);
    recordBefore(project, '調整片段');
    props = props || {};
    if (props.name !== undefined) c.name = String(props.name);
    if (props.muted !== undefined) c.muted = !!props.muted;
    if (props.color !== undefined) c.color = props.color;
    if (props.loopCount !== undefined) {
      c.loopCount = clamp(Math.round(num(props.loopCount, 1)), 1, 999);
    }
    if (props.startBeat !== undefined) c.startBeat = Math.max(0, num(props.startBeat, c.startBeat));
    if (props.lengthBeats !== undefined) {
      c.lengthBeats = Math.max(1 / 64, num(props.lengthBeats, c.lengthBeats));
    }
    sortClips(t.clips);
    touch(project);
    return c;
  }
  /* 移動片段：opts.mode = 'overlap'|'push'|'reject'|'nearest'
   * push：把被撞到的片段往右推；reject：有碰撞就不移動回傳 false；
   * nearest：移到最近的空位。opts.toTrackId 可跨軌移動。 */
  function moveClip(project, trackId, clipId, newStartBeat, opts) {
    opts = opts || {};
    var fromTrack = requireTrack(project, trackId);
    var clip = requireClip(fromTrack, clipId);
    var toTrack = opts.toTrackId ? requireTrack(project, opts.toTrackId) : fromTrack;
    var target = Math.max(0, num(newStartBeat, clip.startBeat));
    var mode = opts.mode || 'overlap';
    var probe = deepClone(clip);
    probe.startBeat = target;
    var hits = clipCollisions(toTrack, probe, clipId);
    if (hits.length && mode === 'reject') return false;
    recordBefore(project, '移動片段');
    if (hits.length && mode === 'nearest') {
      target = findFreeSlot(toTrack, target, clipPlayLength(clip));
      /* 若往右找的空位太遠，試試往左貼齊前一個片段尾端 */
      var leftCandidate = null;
      sortClips(toTrack.clips.slice()).forEach(function (c) {
        if (c.id === clipId) return;
        var end = clipEndBeat(c);
        if (end <= target + EPS) leftCandidate = end;
      });
      if (leftCandidate !== null &&
          Math.abs(leftCandidate - Math.max(0, num(newStartBeat, 0))) <
          Math.abs(target - Math.max(0, num(newStartBeat, 0)))) {
        var probe2 = deepClone(clip);
        probe2.startBeat = leftCandidate;
        if (!clipCollisions(toTrack, probe2, clipId).length) target = leftCandidate;
      }
    }
    if (toTrack !== fromTrack) {
      removeById(fromTrack.clips, clipId);
      toTrack.clips.push(clip);
    }
    clip.startBeat = target;
    if (hits.length && mode === 'push') {
      var cursor = clipEndBeat(clip);
      sortClips(toTrack.clips.slice()).forEach(function (c) {
        if (c.id === clipId) return;
        if (c.startBeat < cursor - EPS && clipEndBeat(c) > clip.startBeat + EPS) {
          c.startBeat = cursor;
          cursor = clipEndBeat(c);
        }
      });
    }
    sortClips(fromTrack.clips);
    sortClips(toTrack.clips);
    touch(project);
    return clip;
  }
  function nudgeClip(project, trackId, clipId, deltaBeats, opts) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    return moveClip(project, trackId, clipId, c.startBeat + num(deltaBeats, 0), opts);
  }
  /* 修剪片段左右緣；音符相對位置同步調整，超出範圍的音符裁切或移除 */
  function trimClip(project, trackId, clipId, opts) {
    var t = requireTrack(project, trackId);
    var c = requireClip(t, clipId);
    opts = opts || {};
    recordBefore(project, '修剪片段');
    var oldStart = c.startBeat;
    var oldLength = c.lengthBeats;
    var newStart = isNum(opts.startBeat) ? Math.max(0, opts.startBeat) : oldStart;
    var newLength = isNum(opts.lengthBeats)
      ? Math.max(1 / 64, opts.lengthBeats)
      : Math.max(1 / 64, oldLength - (newStart - oldStart));
    var shift = newStart - oldStart; /* 左緣移動量（拍） */
    c.notes = (c.notes || []).filter(function (n) {
      n.start -= shift;
      if (n.start + n.length <= EPS) return false;
      if (n.start < 0) {
        n.length += n.start;
        n.start = 0;
      }
      if (n.start >= newLength - EPS) return false;
      if (n.start + n.length > newLength) n.length = newLength - n.start;
      return n.length > EPS;
    });
    c.startBeat = newStart;
    c.lengthBeats = newLength;
    sortNotes(c.notes);
    sortClips(t.clips);
    touch(project);
    return c;
  }
  /* 在 beat 處切開片段：左半保留原 id，右半為新片段。
   * 跨越切點的音符被切成兩顆；loopCount>1 時先展開再切。 */
  function splitClip(project, trackId, clipId, atBeat) {
    var t = requireTrack(project, trackId);
    var c = requireClip(t, clipId);
    var beat = num(atBeat, NaN);
    if (!isNum(beat) || beat <= c.startBeat + EPS || beat >= clipEndBeat(c) - EPS) {
      return null;
    }
    recordBefore(project, '分割片段');
    if ((c.loopCount || 1) > 1) expandClipLoopsInPlace(c);
    var offset = beat - c.startBeat;
    var leftNotes = [], rightNotes = [];
    (c.notes || []).forEach(function (n) {
      var nEnd = n.start + n.length;
      if (nEnd <= offset + EPS) {
        leftNotes.push(n);
      } else if (n.start >= offset - EPS) {
        var rn = deepClone(n);
        rn.id = genId('note');
        rn.start = n.start - offset;
        rightNotes.push(rn);
      } else {
        var leftPart = deepClone(n);
        leftPart.length = offset - n.start;
        leftNotes.push(leftPart);
        var rightPart = deepClone(n);
        rightPart.id = genId('note');
        rightPart.start = 0;
        rightPart.length = nEnd - offset;
        rightNotes.push(rightPart);
      }
    });
    var right = createClip({
      name: c.name,
      startBeat: beat,
      lengthBeats: c.lengthBeats - offset,
      notes: rightNotes,
      color: c.color,
      muted: c.muted
    });
    c.lengthBeats = offset;
    c.notes = sortNotes(leftNotes);
    t.clips.push(right);
    sortClips(t.clips);
    touch(project);
    return { left: c, right: right };
  }
  function expandClipLoopsInPlace(clip) {
    var count = Math.max(1, clip.loopCount || 1);
    if (count === 1) return clip;
    var base = clip.notes || [];
    var expanded = [];
    for (var i = 0; i < count; i++) {
      base.forEach(function (n) {
        var copy = deepClone(n);
        if (i > 0) copy.id = genId('note');
        copy.start = n.start + i * clip.lengthBeats;
        expanded.push(copy);
      });
    }
    clip.notes = sortNotes(expanded);
    clip.lengthBeats = clip.lengthBeats * count;
    clip.loopCount = 1;
    return clip;
  }
  function expandClipLoops(project, trackId, clipId) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    if ((c.loopCount || 1) <= 1) return c;
    recordBefore(project, '展開循環片段');
    expandClipLoopsInPlace(c);
    touch(project);
    return c;
  }
  /* 合併同軌多個片段為一（涵蓋最左到最右，空隙保留為空白） */
  function mergeClips(project, trackId, clipIds, opts) {
    var t = requireTrack(project, trackId);
    var ids = uniqueIds(clipIds || []);
    var clips = ids.map(function (id) { return findById(t.clips, id); }).filter(Boolean);
    if (clips.length < 2) return null;
    recordBefore(project, '合併片段');
    opts = opts || {};
    clips.sort(function (a, b) { return a.startBeat - b.startBeat; });
    var start = clips[0].startBeat;
    var end = Math.max.apply(null, clips.map(clipEndBeat));
    var notes = [];
    clips.forEach(function (c) {
      var repeats = Math.max(1, c.loopCount || 1);
      for (var r = 0; r < repeats; r++) {
        (c.notes || []).forEach(function (n) {
          var copy = deepClone(n);
          copy.id = genId('note');
          copy.start = (c.startBeat - start) + r * c.lengthBeats + n.start;
          notes.push(copy);
        });
      }
    });
    var merged = createClip({
      name: opts.name || clips[0].name,
      startBeat: start,
      lengthBeats: end - start,
      notes: notes,
      color: clips[0].color,
      muted: clips.every(function (c) { return c.muted; })
    });
    clips.forEach(function (c) { removeById(t.clips, c.id); });
    t.clips.push(merged);
    sortClips(t.clips);
    touch(project);
    return merged;
  }
  /* 循環延伸：把 loopCount 調到涵蓋 toBeat（或直接給次數） */
  function loopExtendClip(project, trackId, clipId, toBeatOrCount, opts) {
    var t = requireTrack(project, trackId);
    var c = requireClip(t, clipId);
    opts = opts || {};
    recordBefore(project, '循環延伸片段');
    if (opts.byCount) {
      c.loopCount = clamp(Math.round(num(toBeatOrCount, 1)), 1, 999);
    } else {
      var span = Math.max(c.lengthBeats, num(toBeatOrCount, c.startBeat) - c.startBeat);
      c.loopCount = clamp(Math.ceil(span / c.lengthBeats - EPS), 1, 999);
    }
    sortClips(t.clips);
    touch(project);
    return c;
  }
  /* 把片段內容複製填滿到 toBeat（產生實體音符，非 loopCount） */
  function fillClipTo(project, trackId, clipId, toBeat) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    var targetLength = num(toBeat, 0) - c.startBeat;
    if (targetLength <= clipPlayLength(c) + EPS) return c;
    recordBefore(project, '填滿片段');
    expandClipLoopsInPlace(c);
    var baseLength = c.lengthBeats;
    var baseNotes = deepClone(c.notes);
    var repeats = Math.ceil(targetLength / baseLength - EPS);
    var notes = [];
    for (var r = 0; r < repeats; r++) {
      baseNotes.forEach(function (n) {
        var copy = deepClone(n);
        if (r > 0) copy.id = genId('note');
        copy.start = n.start + r * baseLength;
        if (copy.start < targetLength - EPS) {
          copy.length = Math.min(copy.length, targetLength - copy.start);
          notes.push(copy);
        }
      });
    }
    c.notes = sortNotes(notes);
    c.lengthBeats = targetLength;
    touch(project);
    return c;
  }
  /* 依格線量化片段起點與長度 */
  function quantizeClip(project, trackId, clipId, grid) {
    var t = requireTrack(project, trackId);
    var c = requireClip(t, clipId);
    recordBefore(project, '量化片段');
    c.startBeat = snapBeat(c.startBeat, grid);
    c.lengthBeats = Math.max(gridBeats(grid), snapBeat(c.lengthBeats, grid));
    sortClips(t.clips);
    touch(project);
    return c;
  }
  function transposeClip(project, trackId, clipId, semitones) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    recordBefore(project, '移調片段');
    var st = Math.round(num(semitones, 0));
    (c.notes || []).forEach(function (n) {
      n.pitch = clamp(n.pitch + st, 0, 127);
    });
    touch(project);
    return c;
  }
  function reverseClip(project, trackId, clipId) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    recordBefore(project, '倒轉片段');
    expandClipLoopsInPlace(c);
    (c.notes || []).forEach(function (n) {
      n.start = c.lengthBeats - (n.start + n.length);
    });
    sortNotes(c.notes);
    touch(project);
    return c;
  }
  function clearClipNotes(project, trackId, clipId) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    recordBefore(project, '清空片段音符');
    c.notes = [];
    touch(project);
    return c;
  }
  /* 刪除軌道上某範圍內的片段（overlap 者依 mode 處理） */
  function deleteClipsInRange(project, trackId, startBeat, endBeat, mode) {
    var t = requireTrack(project, trackId);
    recordBefore(project, '刪除範圍內片段');
    var removed = [];
    t.clips = t.clips.filter(function (c) {
      var inside = c.startBeat >= startBeat - EPS && clipEndBeat(c) <= endBeat + EPS;
      var hits = overlap(c.startBeat, clipEndBeat(c), startBeat, endBeat);
      if (inside || (mode === 'overlap' && hits)) {
        removed.push(c);
        return false;
      }
      return true;
    });
    touch(project);
    return removed;
  }
  /* 插入空白：atBeat 之後的片段（與標記/自動化）整體右移 */
  function insertTime(project, atBeat, lengthBeats, opts) {
    requireProject(project);
    opts = opts || {};
    var at = Math.max(0, num(atBeat, 0));
    var len = Math.max(0, num(lengthBeats, 0));
    if (len <= EPS) return false;
    recordBefore(project, '插入空白');
    project.tracks.forEach(function (t) {
      if (opts.trackId && t.id !== opts.trackId) return;
      (t.clips || []).forEach(function (c) {
        if (c.startBeat >= at - EPS) c.startBeat += len;
      });
      sortClips(t.clips);
      if (opts.shiftAutomation !== false) shiftAutomation(t, at, len);
    });
    if (!opts.trackId) {
      (project.markers || []).forEach(function (m) {
        if (m.beat >= at - EPS) m.beat += len;
      });
      if (project.loop && project.loop.start >= at - EPS) {
        project.loop.start += len;
        project.loop.end += len;
      }
      project.tempoMap.forEach(function (p) {
        if (p.beat >= at - EPS && p.beat > EPS) p.beat += len;
      });
    }
    touch(project);
    return true;
  }
  /* 刪除一段時間並把後面的內容左移合攏（ripple delete） */
  function deleteTime(project, startBeat, endBeat, opts) {
    requireProject(project);
    opts = opts || {};
    var start = Math.max(0, num(startBeat, 0));
    var end = Math.max(start, num(endBeat, start));
    var len = end - start;
    if (len <= EPS) return false;
    recordBefore(project, '刪除時間區段');
    project.tracks.forEach(function (t) {
      if (opts.trackId && t.id !== opts.trackId) return;
      t.clips = (t.clips || []).filter(function (c) {
        if (c.startBeat >= start - EPS && clipEndBeat(c) <= end + EPS) return false;
        if (c.startBeat >= end - EPS) c.startBeat -= len;
        else if (overlap(c.startBeat, clipEndBeat(c), start, end)) {
          /* 跨界片段：修剪掉落在刪除區間的部分 */
          var keepLeft = start - c.startBeat;
          if (keepLeft > EPS && c.startBeat < start) {
            c.lengthBeats = Math.max(1 / 64, keepLeft / Math.max(1, c.loopCount || 1));
            c.loopCount = 1;
            c.notes = (c.notes || []).filter(function (n) {
              return n.start < keepLeft - EPS;
            });
          } else {
            return false;
          }
        }
        return true;
      });
      sortClips(t.clips);
      if (opts.shiftAutomation !== false) deleteAutomationRange(t, start, end);
    });
    if (!opts.trackId) {
      project.markers = (project.markers || []).filter(function (m) {
        if (m.beat >= start - EPS && m.beat < end - EPS) return false;
        if (m.beat >= end - EPS) m.beat -= len;
        return true;
      });
      project.tempoMap = normalizeTempoMap(project.tempoMap.filter(function (p) {
        if (p.beat >= start - EPS && p.beat < end - EPS && p.beat > EPS) return false;
        if (p.beat >= end - EPS) p.beat -= len;
        return true;
      }), project.bpm);
    }
    touch(project);
    return true;
  }

  /* ================= 音符編輯 ================= */

  function addNote(project, trackId, clipId, opts) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    recordBefore(project, '新增音符');
    var note = createNote(opts || {});
    if (note.start + note.length > c.lengthBeats && !(opts && opts.allowOverflow)) {
      note.length = Math.max(1 / 64, c.lengthBeats - note.start);
    }
    c.notes.push(note);
    sortNotes(c.notes);
    touch(project);
    return note;
  }
  function addNotes(project, trackId, clipId, notes) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    recordBefore(project, '新增音符');
    var added = (notes || []).map(function (n) {
      var note = createNote(n);
      c.notes.push(note);
      return note;
    });
    sortNotes(c.notes);
    touch(project);
    return added;
  }
  function removeNote(project, trackId, clipId, noteId) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    var i = findIndex(c.notes, function (n) { return n.id === noteId; });
    if (i < 0) return null;
    recordBefore(project, '刪除音符');
    var removed = c.notes.splice(i, 1)[0];
    touch(project);
    return removed;
  }
  function removeNotes(project, trackId, clipId, noteIds) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    var set = {};
    uniqueIds(noteIds || []).forEach(function (id) { set[id] = true; });
    recordBefore(project, '刪除音符');
    var removed = [];
    c.notes = c.notes.filter(function (n) {
      if (set[n.id]) { removed.push(n); return false; }
      return true;
    });
    touch(project);
    return removed;
  }
  function getNote(project, trackId, clipId, noteId) {
    var c = getClip(project, trackId, clipId);
    return c ? findById(c.notes, noteId) : null;
  }
  /* 依條件選取音符：{startBeat,endBeat（片段相對）,minPitch,maxPitch,pitches,velocityMin,velocityMax} */
  function selectNotes(clip, criteria) {
    criteria = criteria || {};
    return (clip.notes || []).filter(function (n) {
      if (isNum(criteria.startBeat) && n.start < criteria.startBeat - EPS) return false;
      if (isNum(criteria.endBeat) && n.start >= criteria.endBeat - EPS) return false;
      if (criteria.overlapRange && isNum(criteria.startBeat) && isNum(criteria.endBeat)) {
        if (!overlap(n.start, n.start + n.length, criteria.startBeat, criteria.endBeat)) return false;
      }
      if (isNum(criteria.minPitch) && n.pitch < criteria.minPitch) return false;
      if (isNum(criteria.maxPitch) && n.pitch > criteria.maxPitch) return false;
      if (Array.isArray(criteria.pitches) && criteria.pitches.indexOf(n.pitch) < 0) return false;
      if (Array.isArray(criteria.pitchClasses) &&
          criteria.pitchClasses.indexOf(((n.pitch % 12) + 12) % 12) < 0) return false;
      if (isNum(criteria.velocityMin) && n.velocity < criteria.velocityMin) return false;
      if (isNum(criteria.velocityMax) && n.velocity > criteria.velocityMax) return false;
      return true;
    });
  }
  function resolveNotes(clip, noteIds) {
    if (!noteIds || noteIds === 'all') return (clip.notes || []).slice();
    var set = {};
    uniqueIds(noteIds).forEach(function (id) { set[id] = true; });
    return (clip.notes || []).filter(function (n) { return set[n.id]; });
  }
  function moveNotes(project, trackId, clipId, noteIds, deltaBeats, deltaPitch, opts) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    opts = opts || {};
    var notes = resolveNotes(c, noteIds);
    if (!notes.length) return [];
    recordBefore(project, '移動音符');
    var dBeat = num(deltaBeats, 0);
    var dPitch = Math.round(num(deltaPitch, 0));
    /* 夾住位移，避免任何音符被推出片段左緣或音高範圍 */
    var minStart = Math.min.apply(null, notes.map(function (n) { return n.start; }));
    if (minStart + dBeat < 0) dBeat = -minStart;
    var minPitch = Math.min.apply(null, notes.map(function (n) { return n.pitch; }));
    var maxPitch = Math.max.apply(null, notes.map(function (n) { return n.pitch; }));
    if (minPitch + dPitch < 0) dPitch = -minPitch;
    if (maxPitch + dPitch > 127) dPitch = 127 - maxPitch;
    notes.forEach(function (n) {
      n.start = Math.max(0, n.start + dBeat);
      n.pitch = clamp(n.pitch + dPitch, 0, 127);
      if (opts.clampToClip && n.start + n.length > c.lengthBeats) {
        n.start = Math.max(0, c.lengthBeats - n.length);
      }
    });
    sortNotes(c.notes);
    touch(project);
    return notes;
  }
  function setNoteProps(project, trackId, clipId, noteId, props) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    var n = findById(c.notes, noteId);
    if (!n) return null;
    recordBefore(project, '調整音符');
    props = props || {};
    if (props.pitch !== undefined) n.pitch = clamp(Math.round(num(props.pitch, n.pitch)), 0, 127);
    if (props.start !== undefined) n.start = Math.max(0, num(props.start, n.start));
    if (props.length !== undefined) n.length = Math.max(1 / 64, num(props.length, n.length));
    if (props.velocity !== undefined) {
      n.velocity = clamp(Math.round(num(props.velocity, n.velocity)), 1, 127);
    }
    if (props.muted !== undefined) {
      if (props.muted) n.muted = true; else delete n.muted;
    }
    sortNotes(c.notes);
    touch(project);
    return n;
  }
  function resizeNotes(project, trackId, clipId, noteIds, deltaLength, opts) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    opts = opts || {};
    var notes = resolveNotes(c, noteIds);
    if (!notes.length) return [];
    recordBefore(project, '調整音符長度');
    notes.forEach(function (n) {
      if (isNum(opts.setLength)) n.length = Math.max(1 / 64, opts.setLength);
      else if (isNum(opts.scale)) n.length = Math.max(1 / 64, n.length * opts.scale);
      else n.length = Math.max(1 / 64, n.length + num(deltaLength, 0));
      if (opts.snapGrid) n.length = Math.max(gridBeats(opts.snapGrid), snapBeat(n.length, opts.snapGrid));
      if (opts.clampToClip && n.start + n.length > c.lengthBeats) {
        n.length = Math.max(1 / 64, c.lengthBeats - n.start);
      }
    });
    touch(project);
    return notes;
  }
  function transposeNotes(project, trackId, clipId, noteIds, semitones, opts) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    opts = opts || {};
    var notes = resolveNotes(c, noteIds);
    if (!notes.length) return [];
    recordBefore(project, '移調音符');
    var st = Math.round(num(semitones, 0));
    notes.forEach(function (n) {
      var p = n.pitch + st;
      if (opts.wrapOctave) {
        while (p > 127) p -= 12;
        while (p < 0) p += 12;
      }
      n.pitch = clamp(p, 0, 127);
    });
    sortNotes(c.notes);
    touch(project);
    return notes;
  }
  /* 量化：strength 0..1 部分量化；quantizeEnd 同時量化尾端 */
  function quantizeNotes(project, trackId, clipId, noteIds, grid, opts) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    opts = opts || {};
    var notes = resolveNotes(c, noteIds);
    if (!notes.length) return [];
    recordBefore(project, '量化音符');
    var strength = clamp01(num(opts.strength, 1));
    var swingAmt = clamp01(num(opts.swing, 0));
    var g = gridBeats(grid);
    notes.forEach(function (n) {
      var target = snapBeat(n.start, grid);
      if (swingAmt > 0) target += swingOffset(target, g, swingAmt);
      n.start = Math.max(0, n.start + (target - n.start) * strength);
      if (opts.quantizeEnd) {
        var end = n.start + n.length;
        var endTarget = snapBeat(end, grid);
        var newEnd = end + (endTarget - end) * strength;
        n.length = Math.max(1 / 64, newEnd - n.start);
      }
      if (opts.quantizeLength) {
        n.length = Math.max(g, snapBeat(n.length, grid));
      }
    });
    sortNotes(c.notes);
    touch(project);
    return notes;
  }
  /* swing 延遲：落在奇數格線位置的音符往後推（格線為 1/16 時即經典 swing） */
  function swingOffset(beat, gridSize, swing) {
    if (!swing || gridSize <= 0) return 0;
    var step = Math.round(beat / gridSize);
    if (Math.abs(step * gridSize - beat) > gridSize * 0.26) return 0;
    return (step % 2 === 1) ? gridSize * swing * 0.5 : 0;
  }
  function scaleVelocity(project, trackId, clipId, noteIds, factor, opts) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    opts = opts || {};
    var notes = resolveNotes(c, noteIds);
    if (!notes.length) return [];
    recordBefore(project, '縮放力度');
    notes.forEach(function (n) {
      var v = isNum(opts.set) ? opts.set
        : (isNum(opts.add) ? n.velocity + opts.add : n.velocity * num(factor, 1));
      n.velocity = clamp(Math.round(v), 1, 127);
    });
    touch(project);
    return notes;
  }
  /* 力度漸變：依音符起點在選取範圍內的位置，from 線性漸變到 to */
  function velocityRamp(project, trackId, clipId, noteIds, fromVel, toVel, opts) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    opts = opts || {};
    var notes = resolveNotes(c, noteIds).slice().sort(function (a, b) { return a.start - b.start; });
    if (!notes.length) return [];
    recordBefore(project, '力度漸變');
    var start = isNum(opts.startBeat) ? opts.startBeat : notes[0].start;
    var end = isNum(opts.endBeat) ? opts.endBeat : notes[notes.length - 1].start;
    var span = Math.max(EPS, end - start);
    notes.forEach(function (n) {
      var t = clamp01((n.start - start) / span);
      if (opts.curve === 'exponential') t = t * t;
      else if (opts.curve === 's-curve') t = t * t * (3 - 2 * t);
      n.velocity = clamp(Math.round(fromVel + (toVel - fromVel) * t), 1, 127);
    });
    touch(project);
    return notes;
  }
  function humanizeNotes(project, trackId, clipId, noteIds, opts) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    opts = opts || {};
    var notes = resolveNotes(c, noteIds);
    if (!notes.length) return [];
    recordBefore(project, '人性化音符');
    var timing = Math.abs(num(opts.timing, 0.02));
    var velAmt = Math.abs(num(opts.velocity, 8));
    var rng = seededRandom(Math.round(num(opts.seed, Date.now() % 100000)));
    notes.forEach(function (n) {
      n.start = Math.max(0, n.start + (rng() * 2 - 1) * timing);
      n.velocity = clamp(Math.round(n.velocity + (rng() * 2 - 1) * velAmt), 1, 127);
      if (opts.length) {
        n.length = Math.max(1 / 64, n.length * (1 + (rng() * 2 - 1) * Math.abs(opts.length)));
      }
    });
    sortNotes(c.notes);
    touch(project);
    return notes;
  }
  function seededRandom(seed) {
    var s = (seed >>> 0) || 1;
    return function () {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }
  /* 連奏：每顆音符延伸到同音高下一顆（或任意下一顆）的起點 */
  function legatoNotes(project, trackId, clipId, noteIds, opts) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    opts = opts || {};
    var notes = resolveNotes(c, noteIds);
    if (!notes.length) return [];
    recordBefore(project, '連奏');
    var all = sortNotes((c.notes || []).slice());
    var gap = Math.max(0, num(opts.gap, 0));
    notes.forEach(function (n) {
      var nextStart = null;
      for (var i = 0; i < all.length; i++) {
        var m = all[i];
        if (m === n || m.start <= n.start + EPS) continue;
        if (opts.samePitchOnly && m.pitch !== n.pitch) continue;
        nextStart = m.start;
        break;
      }
      var targetEnd = nextStart !== null ? nextStart - gap : c.lengthBeats;
      if (targetEnd > n.start + EPS) n.length = targetEnd - n.start;
    });
    touch(project);
    return notes;
  }
  function staccatoNotes(project, trackId, clipId, noteIds, ratio) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    var notes = resolveNotes(c, noteIds);
    if (!notes.length) return [];
    recordBefore(project, '斷奏');
    var r = clamp(num(ratio, 0.5), 0.05, 1);
    notes.forEach(function (n) { n.length = Math.max(1 / 64, n.length * r); });
    touch(project);
    return notes;
  }
  /* 在 atBeat（片段相對）切開跨越該點的音符 */
  function splitNotesAt(project, trackId, clipId, atBeat, noteIds) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    var at = num(atBeat, NaN);
    if (!isNum(at)) return [];
    var targets = resolveNotes(c, noteIds || 'all');
    var created = [];
    recordBefore(project, '分割音符');
    targets.forEach(function (n) {
      if (n.start < at - EPS && n.start + n.length > at + EPS) {
        var tail = deepClone(n);
        tail.id = genId('note');
        tail.start = at;
        tail.length = n.start + n.length - at;
        n.length = at - n.start;
        c.notes.push(tail);
        created.push(tail);
      }
    });
    sortNotes(c.notes);
    touch(project);
    return created;
  }
  /* 依格線把長音符切成等分小音符 */
  function chopNotes(project, trackId, clipId, noteIds, grid) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    var notes = resolveNotes(c, noteIds);
    if (!notes.length) return [];
    recordBefore(project, '切碎音符');
    var g = gridBeats(grid);
    var created = [];
    notes.forEach(function (n) {
      var pieces = Math.floor(n.length / g + EPS);
      if (pieces < 2) return;
      var origLength = n.length;
      n.length = g;
      for (var i = 1; i < pieces; i++) {
        var piece = deepClone(n);
        piece.id = genId('note');
        piece.start = n.start + i * g;
        piece.length = (i === pieces - 1) ? origLength - g * (pieces - 1) : g;
        c.notes.push(piece);
        created.push(piece);
      }
    });
    sortNotes(c.notes);
    touch(project);
    return created;
  }
  /* 黏合同音高、相鄰或重疊的音符 */
  function glueNotes(project, trackId, clipId, noteIds, opts) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    opts = opts || {};
    var notes = resolveNotes(c, noteIds).slice().sort(function (a, b) {
      return a.pitch - b.pitch || a.start - b.start;
    });
    if (notes.length < 2) return notes;
    recordBefore(project, '黏合音符');
    var tolerance = Math.max(0, num(opts.tolerance, 0.001));
    var removeSet = {};
    var current = null;
    notes.forEach(function (n) {
      if (current && n.pitch === current.pitch &&
          n.start <= current.start + current.length + tolerance) {
        var newEnd = Math.max(current.start + current.length, n.start + n.length);
        current.length = newEnd - current.start;
        current.velocity = Math.max(current.velocity, n.velocity);
        removeSet[n.id] = true;
      } else {
        current = n;
      }
    });
    c.notes = c.notes.filter(function (n) { return !removeSet[n.id]; });
    sortNotes(c.notes);
    touch(project);
    return c.notes.filter(function (n) {
      return notes.some(function (m) { return m.id === n.id; });
    });
  }
  /* 音高倒影：以 axisPitch 為軸翻轉 */
  function invertNotes(project, trackId, clipId, noteIds, axisPitch) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    var notes = resolveNotes(c, noteIds);
    if (!notes.length) return [];
    recordBefore(project, '倒影音符');
    var axis = isNum(axisPitch) ? axisPitch
      : notes.reduce(function (s, n) { return s + n.pitch; }, 0) / notes.length;
    notes.forEach(function (n) {
      n.pitch = clamp(Math.round(2 * axis - n.pitch), 0, 127);
    });
    sortNotes(c.notes);
    touch(project);
    return notes;
  }
  /* 逆行：時間鏡射（選取範圍內） */
  function retrogradeNotes(project, trackId, clipId, noteIds) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    var notes = resolveNotes(c, noteIds);
    if (!notes.length) return [];
    recordBefore(project, '逆行音符');
    var start = Math.min.apply(null, notes.map(function (n) { return n.start; }));
    var end = Math.max.apply(null, notes.map(function (n) { return n.start + n.length; }));
    notes.forEach(function (n) {
      n.start = start + (end - (n.start + n.length));
    });
    sortNotes(c.notes);
    touch(project);
    return notes;
  }
  /* 增時 / 減時：起點與長度同乘 factor（以選取起點為錨） */
  function scaleNoteTime(project, trackId, clipId, noteIds, factor, opts) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    opts = opts || {};
    var notes = resolveNotes(c, noteIds);
    if (!notes.length) return [];
    recordBefore(project, factor >= 1 ? '增時音符' : '減時音符');
    var f = Math.max(0.05, num(factor, 1));
    var anchor = isNum(opts.anchorBeat) ? opts.anchorBeat
      : Math.min.apply(null, notes.map(function (n) { return n.start; }));
    notes.forEach(function (n) {
      n.start = anchor + (n.start - anchor) * f;
      n.length = Math.max(1 / 64, n.length * f);
    });
    sortNotes(c.notes);
    touch(project);
    return notes;
  }
  function augmentNotes(project, trackId, clipId, noteIds) {
    return scaleNoteTime(project, trackId, clipId, noteIds, 2);
  }
  function diminishNotes(project, trackId, clipId, noteIds) {
    return scaleNoteTime(project, trackId, clipId, noteIds, 0.5);
  }
  /* 重複音符：每顆在 grid 間隔上重打 repeats 次（鼓點常用） */
  function repeatNotes(project, trackId, clipId, noteIds, grid, repeats) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    var notes = resolveNotes(c, noteIds);
    if (!notes.length) return [];
    recordBefore(project, '重複音符');
    var g = gridBeats(grid);
    var count = clamp(Math.round(num(repeats, 3)), 1, 64);
    var created = [];
    notes.forEach(function (n) {
      n.length = Math.min(n.length, g);
      for (var i = 1; i <= count; i++) {
        var copy = deepClone(n);
        copy.id = genId('note');
        copy.start = n.start + i * g;
        if (copy.start < c.lengthBeats - EPS) {
          c.notes.push(copy);
          created.push(copy);
        }
      }
    });
    sortNotes(c.notes);
    touch(project);
    return created;
  }
  /* 刪除重疊的同音高音符（保留先開始者，後者修剪或移除） */
  function removeOverlaps(project, trackId, clipId, opts) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    opts = opts || {};
    recordBefore(project, '移除重疊音符');
    var sorted = sortNotes((c.notes || []).slice());
    var lastByPitch = {};
    var removeSet = {};
    sorted.forEach(function (n) {
      var last = lastByPitch[n.pitch];
      if (last && n.start < last.start + last.length - EPS) {
        if (opts.mode === 'trim-previous') {
          last.length = Math.max(1 / 64, n.start - last.start);
        } else if (n.start + n.length <= last.start + last.length + EPS) {
          removeSet[n.id] = true;
          return;
        } else {
          n.length = n.start + n.length - (last.start + last.length);
          n.start = last.start + last.length;
        }
      }
      if (!removeSet[n.id]) lastByPitch[n.pitch] = n;
    });
    c.notes = c.notes.filter(function (n) { return !removeSet[n.id]; });
    sortNotes(c.notes);
    touch(project);
    return Object.keys(removeSet).length;
  }
  function muteNotes(project, trackId, clipId, noteIds, muted) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    var notes = resolveNotes(c, noteIds);
    recordBefore(project, muted ? '靜音音符' : '取消靜音音符');
    notes.forEach(function (n) {
      if (muted) n.muted = true; else delete n.muted;
    });
    touch(project);
    return notes;
  }
  /* 把音符吸附到調式（優先用 theory 模組，否則內建大調/小調音階） */
  var SCALE_INTERVALS = {
    major: [0, 2, 4, 5, 7, 9, 11],
    minor: [0, 2, 3, 5, 7, 8, 10],
    dorian: [0, 2, 3, 5, 7, 9, 10],
    mixolydian: [0, 2, 4, 5, 7, 9, 10],
    pentatonic: [0, 2, 4, 7, 9],
    minorPentatonic: [0, 3, 5, 7, 10],
    blues: [0, 3, 5, 6, 7, 10],
    chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
  };
  function scalePitchClasses(rootPc, scaleName) {
    var theory = sibling('theory');
    if (theory && typeof theory.scalePitchClasses === 'function') {
      try {
        var pcs = theory.scalePitchClasses(rootPc, scaleName);
        if (Array.isArray(pcs) && pcs.length) return pcs;
      } catch (e) { /* 落回內建音階 */ }
    }
    var intervals = SCALE_INTERVALS[scaleName] || SCALE_INTERVALS.major;
    var root = ((Math.round(num(rootPc, 0)) % 12) + 12) % 12;
    return intervals.map(function (i) { return (root + i) % 12; });
  }
  function snapPitchToScale(pitch, rootPc, scaleName) {
    var pcs = scalePitchClasses(rootPc, scaleName);
    var pc = ((pitch % 12) + 12) % 12;
    if (pcs.indexOf(pc) >= 0) return pitch;
    for (var d = 1; d <= 6; d++) {
      if (pcs.indexOf(((pc - d) % 12 + 12) % 12) >= 0) return clamp(pitch - d, 0, 127);
      if (pcs.indexOf((pc + d) % 12) >= 0) return clamp(pitch + d, 0, 127);
    }
    return pitch;
  }
  function quantizeNotesToScale(project, trackId, clipId, noteIds, rootPc, scaleName) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    var notes = resolveNotes(c, noteIds);
    if (!notes.length) return [];
    recordBefore(project, '吸附調式');
    notes.forEach(function (n) { n.pitch = snapPitchToScale(n.pitch, rootPc, scaleName); });
    sortNotes(c.notes);
    touch(project);
    return notes;
  }

  /* ================= 速度圖 / 時間換算 ================= */

  function tempoAt(project, beat) {
    requireProject(project);
    var map = normalizeTempoMap(project.tempoMap, project.bpm);
    var bpm = map[0].bpm;
    for (var i = 0; i < map.length; i++) {
      if (map[i].beat <= beat + EPS) bpm = map[i].bpm;
      else break;
    }
    return bpm;
  }
  /* 分段積分：每段秒數 = 拍數 * 60 / bpm */
  function beatToSeconds(project, beat) {
    requireProject(project);
    var target = Math.max(0, num(beat, 0));
    var map = normalizeTempoMap(project.tempoMap, project.bpm);
    var seconds = 0;
    for (var i = 0; i < map.length; i++) {
      var segStart = map[i].beat;
      if (target <= segStart + EPS) break;
      var segEnd = (i + 1 < map.length) ? map[i + 1].beat : target;
      var upto = Math.min(target, segEnd);
      if (upto > segStart) seconds += (upto - segStart) * 60 / map[i].bpm;
      if (target <= segEnd + EPS) break;
    }
    return seconds;
  }
  function secondsToBeat(project, seconds) {
    requireProject(project);
    var target = Math.max(0, num(seconds, 0));
    var map = normalizeTempoMap(project.tempoMap, project.bpm);
    var elapsed = 0;
    for (var i = 0; i < map.length; i++) {
      var segStart = map[i].beat;
      var segEnd = (i + 1 < map.length) ? map[i + 1].beat : Infinity;
      var segBeats = segEnd - segStart;
      var segSeconds = segBeats === Infinity ? Infinity : segBeats * 60 / map[i].bpm;
      if (target <= elapsed + segSeconds + EPS) {
        return segStart + (target - elapsed) * map[i].bpm / 60;
      }
      elapsed += segSeconds;
    }
    return map[map.length - 1].beat;
  }
  function durationSeconds(project, startBeat, endBeat) {
    return beatToSeconds(project, endBeat) - beatToSeconds(project, startBeat);
  }
  function setBpm(project, bpm, atBeat) {
    requireProject(project);
    recordBefore(project, '調整速度');
    var value = clamp(num(bpm, project.bpm), 20, 400);
    var beat = Math.max(0, num(atBeat, 0));
    if (beat <= EPS) project.bpm = value;
    var map = normalizeTempoMap(project.tempoMap, project.bpm);
    var existing = null;
    map.forEach(function (p) { if (nearlyEqual(p.beat, beat)) existing = p; });
    if (existing) existing.bpm = value;
    else map.push({ beat: beat, bpm: value });
    project.tempoMap = normalizeTempoMap(map, project.bpm);
    touch(project);
    return value;
  }
  function addTempoPoint(project, beat, bpm) {
    return setBpm(project, bpm, beat);
  }
  function removeTempoPoint(project, beat) {
    requireProject(project);
    if (beat <= EPS) return false; /* 起點速度不可刪 */
    var map = normalizeTempoMap(project.tempoMap, project.bpm);
    var filtered = map.filter(function (p) { return !nearlyEqual(p.beat, beat); });
    if (filtered.length === map.length) return false;
    recordBefore(project, '刪除速度點');
    project.tempoMap = normalizeTempoMap(filtered, project.bpm);
    touch(project);
    return true;
  }
  function moveTempoPoint(project, fromBeat, toBeat) {
    requireProject(project);
    if (fromBeat <= EPS) return false;
    var map = normalizeTempoMap(project.tempoMap, project.bpm);
    var point = null;
    map.forEach(function (p) { if (nearlyEqual(p.beat, fromBeat)) point = p; });
    if (!point) return false;
    recordBefore(project, '移動速度點');
    point.beat = Math.max(0.0001, num(toBeat, fromBeat));
    project.tempoMap = normalizeTempoMap(map, project.bpm);
    touch(project);
    return true;
  }
  /* 在兩拍之間插入線性漸變的速度點序列（rit. / accel.） */
  function rampTempo(project, startBeat, endBeat, fromBpm, toBpm, steps) {
    requireProject(project);
    recordBefore(project, '速度漸變');
    var count = clamp(Math.round(num(steps, 8)), 1, 64);
    var start = Math.max(0, num(startBeat, 0));
    var end = Math.max(start + EPS, num(endBeat, start + 4));
    for (var i = 0; i <= count; i++) {
      var t = i / count;
      var beat = start + (end - start) * t;
      var bpm = clamp(fromBpm + (toBpm - fromBpm) * t, 20, 400);
      var map = normalizeTempoMap(project.tempoMap, project.bpm);
      var existing = null;
      map.forEach(function (p) { if (nearlyEqual(p.beat, beat)) existing = p; });
      if (existing) existing.bpm = bpm;
      else map.push({ beat: beat, bpm: bpm });
      project.tempoMap = normalizeTempoMap(map, project.bpm);
      if (beat <= EPS) project.bpm = bpm;
    }
    touch(project);
    return project.tempoMap;
  }
  function setTimeSignature(project, numerator, denominator) {
    requireProject(project);
    recordBefore(project, '調整拍號');
    project.timeSig = normalizeTimeSig([numerator, denominator]);
    touch(project);
    return project.timeSig;
  }
  /* 拍號變更清單：專案以單一 timeSig 為主，變更點存於 timeSigMap（選用） */
  function timeSigChanges(project) {
    requireProject(project);
    var list = [{ beat: 0, timeSig: normalizeTimeSig(project.timeSig) }];
    if (Array.isArray(project.timeSigMap)) {
      project.timeSigMap.forEach(function (entry) {
        if (entry && isNum(entry.beat) && entry.beat > EPS) {
          list.push({ beat: entry.beat, timeSig: normalizeTimeSig(entry.timeSig) });
        }
      });
    }
    list.sort(function (a, b) { return a.beat - b.beat; });
    return list;
  }
  function addTimeSigChange(project, beat, numerator, denominator) {
    requireProject(project);
    recordBefore(project, '新增拍號變更');
    if (!Array.isArray(project.timeSigMap)) project.timeSigMap = [];
    var at = Math.max(0, num(beat, 0));
    if (at <= EPS) {
      project.timeSig = normalizeTimeSig([numerator, denominator]);
    } else {
      project.timeSigMap = project.timeSigMap.filter(function (e) {
        return !nearlyEqual(e.beat, at);
      });
      project.timeSigMap.push({ beat: at, timeSig: normalizeTimeSig([numerator, denominator]) });
      project.timeSigMap.sort(function (a, b) { return a.beat - b.beat; });
    }
    touch(project);
    return timeSigChanges(project);
  }
  function removeTimeSigChange(project, beat) {
    requireProject(project);
    if (!Array.isArray(project.timeSigMap)) return false;
    var before = project.timeSigMap.length;
    recordBefore(project, '刪除拍號變更');
    project.timeSigMap = project.timeSigMap.filter(function (e) {
      return !nearlyEqual(e.beat, beat);
    });
    if (project.timeSigMap.length === before) return false;
    touch(project);
    return true;
  }
  function timeSigAt(project, beat) {
    var changes = timeSigChanges(project);
    var current = changes[0].timeSig;
    changes.forEach(function (c) {
      if (c.beat <= beat + EPS) current = c.timeSig;
    });
    return current;
  }
  /* 拍 → 小節位置（考慮拍號變更）：{bar（1起）, beatInBar（1起）, tick, barStartBeat} */
  function beatToBar(project, beat) {
    requireProject(project);
    var target = Math.max(0, num(beat, 0));
    var changes = timeSigChanges(project);
    var bar = 1;
    var cursor = 0;
    for (var i = 0; i < changes.length; i++) {
      var segStart = changes[i].beat;
      var segEnd = (i + 1 < changes.length) ? changes[i + 1].beat : Infinity;
      var bpb = beatsPerBar(changes[i].timeSig);
      if (target < segEnd - EPS || segEnd === Infinity) {
        var offset = target - Math.max(cursor, segStart);
        var barsIn = Math.floor(offset / bpb + EPS);
        var barStart = Math.max(cursor, segStart) + barsIn * bpb;
        var beatInBarFloat = target - barStart;
        var beatUnit = 4 / changes[i].timeSig[1];
        var beatInBar = Math.floor(beatInBarFloat / beatUnit + EPS) + 1;
        var tickFloat = (beatInBarFloat - (beatInBar - 1) * beatUnit) / beatUnit;
        return {
          bar: bar + barsIn,
          beat: beatInBar,
          tick: Math.round(tickFloat * TICKS_PER_BEAT),
          barStartBeat: barStart,
          beatsPerBar: bpb,
          timeSig: changes[i].timeSig
        };
      }
      var segLength = segEnd - Math.max(cursor, segStart);
      var segBars = Math.ceil(segLength / bpb - EPS);
      bar += segBars;
      cursor = Math.max(cursor, segStart) + segBars * bpb;
    }
    return { bar: bar, beat: 1, tick: 0, barStartBeat: cursor, beatsPerBar: 4, timeSig: [4, 4] };
  }
  function barToBeat(project, bar, beatInBar, tick) {
    requireProject(project);
    var targetBar = Math.max(1, Math.round(num(bar, 1)));
    var changes = timeSigChanges(project);
    var currentBar = 1;
    var cursor = 0;
    for (var i = 0; i < changes.length; i++) {
      var segStart = changes[i].beat;
      var segEnd = (i + 1 < changes.length) ? changes[i + 1].beat : Infinity;
      var bpb = beatsPerBar(changes[i].timeSig);
      var segBars = segEnd === Infinity ? Infinity
        : Math.ceil((segEnd - Math.max(cursor, segStart)) / bpb - EPS);
      if (targetBar < currentBar + segBars) {
        var barStart = Math.max(cursor, segStart) + (targetBar - currentBar) * bpb;
        var beatUnit = 4 / changes[i].timeSig[1];
        return barStart +
          (Math.max(1, Math.round(num(beatInBar, 1))) - 1) * beatUnit +
          (num(tick, 0) / TICKS_PER_BEAT) * beatUnit;
      }
      currentBar += segBars;
      cursor = Math.max(cursor, segStart) + segBars * bpb;
    }
    return cursor;
  }
  function formatBarBeat(project, beat) {
    var pos = beatToBar(project, beat);
    return pos.bar + '.' + pos.beat + '.' + String(pos.tick).padStart(3, '0');
  }
  function parseBarBeat(project, text) {
    var parts = String(text || '').trim().split('.');
    if (!parts.length || parts[0] === '') return null;
    var bar = parseInt(parts[0], 10);
    if (isNaN(bar)) return null;
    var beat = parts.length > 1 ? parseInt(parts[1], 10) : 1;
    var tick = parts.length > 2 ? parseInt(parts[2], 10) : 0;
    if (isNaN(beat)) beat = 1;
    if (isNaN(tick)) tick = 0;
    return barToBeat(project, bar, beat, tick);
  }
  function formatTime(seconds) {
    var s = Math.max(0, num(seconds, 0));
    var minutes = Math.floor(s / 60);
    var secs = s - minutes * 60;
    var secText = secs < 10 ? '0' + secs.toFixed(2) : secs.toFixed(2);
    return minutes + ':' + secText;
  }
  function formatBeatTime(project, beat) {
    return formatTime(beatToSeconds(project, beat));
  }

  /* ================= 格線吸附 ================= */

  /* 格線名稱 → 拍數。'1/4'=1拍、'1/8.'附點、'1/8T'三連音；
   * 也接受數字（直接拍數）與 'bar'（一小節，需 project 參數時用 beatsPerBar）。 */
  function gridBeats(grid, project) {
    if (isNum(grid)) return Math.max(1 / 256, grid);
    var name = String(grid || '1/16').trim();
    if (name === 'bar' || name === '1bar') {
      return project ? beatsPerBar(project.timeSig) : 4;
    }
    var dotted = false, triplet = false;
    if (name.slice(-1) === '.') { dotted = true; name = name.slice(0, -1); }
    if (name.slice(-1) === 'T' || name.slice(-1) === 't') {
      triplet = true;
      name = name.slice(0, -1);
    }
    var m = name.match(/^1\/(\d+)$/);
    if (!m) return 0.25;
    var denom = parseInt(m[1], 10);
    if (!denom) return 0.25;
    var beats = 4 / denom;
    if (dotted) beats *= 1.5;
    if (triplet) beats *= 2 / 3;
    return beats;
  }
  function snapBeat(beat, grid, mode, project) {
    var g = gridBeats(grid, project);
    var value = num(beat, 0);
    var snapped;
    if (mode === 'floor') snapped = Math.floor(value / g + EPS) * g;
    else if (mode === 'ceil') snapped = Math.ceil(value / g - EPS) * g;
    else snapped = Math.round(value / g) * g;
    return Math.max(0, roundTo(snapped, 9));
  }
  function snapRange(startBeat, endBeat, grid, project) {
    return {
      start: snapBeat(startBeat, grid, 'floor', project),
      end: snapBeat(endBeat, grid, 'ceil', project)
    };
  }
  function isOnGrid(beat, grid, tolerance) {
    var g = gridBeats(grid);
    var rem = Math.abs(beat / g - Math.round(beat / g)) * g;
    return rem <= (isNum(tolerance) ? tolerance : 1e-6);
  }
  function gridLinesInRange(startBeat, endBeat, grid, project) {
    var g = gridBeats(grid, project);
    var lines = [];
    var first = Math.ceil(startBeat / g - EPS);
    var last = Math.floor(endBeat / g + EPS);
    for (var i = first; i <= last; i++) {
      lines.push({ beat: roundTo(i * g, 9), index: i });
    }
    return lines;
  }
  function setSwing(project, swing) {
    requireProject(project);
    recordBefore(project, '調整搖擺');
    project.swing = clamp01(num(swing, 0));
    touch(project);
    return project.swing;
  }
  function setMetronome(project, opts) {
    requireProject(project);
    recordBefore(project, '調整節拍器');
    opts = opts || {};
    if (opts.enabled !== undefined) project.metronome.enabled = !!opts.enabled;
    if (opts.accent !== undefined) project.metronome.accent = !!opts.accent;
    if (opts.countInBars !== undefined) {
      project.countInBars = clamp(Math.round(num(opts.countInBars, 1)), 0, 8);
    }
    touch(project);
    return project.metronome;
  }

  /* ================= 自動化 ================= */

  function automationLane(track, param, create) {
    if (!isPlainObject(track.automation)) track.automation = {};
    if (!Array.isArray(track.automation[param])) {
      if (!create) return [];
      track.automation[param] = [];
    }
    return track.automation[param];
  }
  function sortAutomationPoints(points) {
    points.sort(function (a, b) { return a.beat - b.beat; });
    return points;
  }
  function addAutomationPoint(project, trackId, param, beat, value, curve) {
    var t = requireTrack(project, trackId);
    recordBefore(project, '新增自動化點');
    var lane = automationLane(t, param, true);
    var at = Math.max(0, num(beat, 0));
    var existing = null;
    lane.forEach(function (p) { if (nearlyEqual(p.beat, at)) existing = p; });
    var point;
    if (existing) {
      existing.value = num(value, 0);
      if (curve) existing.curve = normalizeCurve(curve);
      point = existing;
    } else {
      point = { beat: at, value: num(value, 0), curve: normalizeCurve(curve) };
      lane.push(point);
      sortAutomationPoints(lane);
    }
    touch(project);
    return point;
  }
  function normalizeCurve(curve) {
    return AUTOMATION_CURVES.indexOf(curve) >= 0 ? curve : 'linear';
  }
  function removeAutomationPoint(project, trackId, param, beat) {
    var t = requireTrack(project, trackId);
    var lane = automationLane(t, param, false);
    var i = findIndex(lane, function (p) { return nearlyEqual(p.beat, beat); });
    if (i < 0) return false;
    recordBefore(project, '刪除自動化點');
    lane.splice(i, 1);
    if (!lane.length) delete t.automation[param];
    touch(project);
    return true;
  }
  function moveAutomationPoint(project, trackId, param, fromBeat, toBeat, newValue) {
    var t = requireTrack(project, trackId);
    var lane = automationLane(t, param, false);
    var point = null;
    lane.forEach(function (p) { if (nearlyEqual(p.beat, fromBeat)) point = p; });
    if (!point) return null;
    recordBefore(project, '移動自動化點');
    point.beat = Math.max(0, num(toBeat, fromBeat));
    if (isNum(newValue)) point.value = newValue;
    /* 與其他點同拍時合併，保留移動後的點 */
    t.automation[param] = sortAutomationPoints(lane.filter(function (p) {
      return p === point || !nearlyEqual(p.beat, point.beat);
    }));
    touch(project);
    return point;
  }
  function setAutomationCurve(project, trackId, param, beat, curve) {
    var t = requireTrack(project, trackId);
    var lane = automationLane(t, param, false);
    var point = null;
    lane.forEach(function (p) { if (nearlyEqual(p.beat, beat)) point = p; });
    if (!point) return false;
    recordBefore(project, '調整自動化曲線');
    point.curve = normalizeCurve(curve);
    touch(project);
    return true;
  }
  function interpolateCurve(t, curve) {
    t = clamp01(t);
    switch (curve) {
      case 'step': return 0;
      case 'exponential': return t * t * t;
      case 's-curve': return t * t * (3 - 2 * t);
      default: return t;
    }
  }
  /* 任意拍的自動化值；無 lane 時回傳 fallback（預設 null） */
  function automationValueAt(track, param, beat, fallback) {
    var lane = automationLane(track, param, false);
    if (!lane.length) return fallback === undefined ? null : fallback;
    var sorted = sortAutomationPoints(lane.slice());
    if (beat <= sorted[0].beat + EPS) return sorted[0].value;
    var last = sorted[sorted.length - 1];
    if (beat >= last.beat - EPS) return last.value;
    for (var i = 0; i < sorted.length - 1; i++) {
      var a = sorted[i], b = sorted[i + 1];
      if (beat >= a.beat - EPS && beat < b.beat - EPS) {
        var span = b.beat - a.beat;
        var t = span <= EPS ? 1 : (beat - a.beat) / span;
        return a.value + (b.value - a.value) * interpolateCurve(t, a.curve);
      }
    }
    return last.value;
  }
  function automationPointsInRange(track, param, startBeat, endBeat) {
    return automationLane(track, param, false).filter(function (p) {
      return p.beat >= startBeat - EPS && p.beat < endBeat - EPS;
    });
  }
  /* 簡化：移除共線/近似共線的中間點（Ramer–Douglas 近似，epsilon 為值容差） */
  function simplifyAutomation(project, trackId, param, epsilon) {
    var t = requireTrack(project, trackId);
    var lane = sortAutomationPoints(automationLane(t, param, false).slice());
    if (lane.length <= 2) return lane;
    recordBefore(project, '簡化自動化');
    var eps = Math.abs(num(epsilon, 0.01));
    var keep = [lane[0]];
    for (var i = 1; i < lane.length - 1; i++) {
      var prev = keep[keep.length - 1];
      var next = lane[i + 1];
      var p = lane[i];
      if (p.curve !== 'linear' || prev.curve !== 'linear') {
        keep.push(p);
        continue;
      }
      var span = next.beat - prev.beat;
      var expected = span <= EPS ? prev.value
        : prev.value + (next.value - prev.value) * ((p.beat - prev.beat) / span);
      if (Math.abs(p.value - expected) > eps) keep.push(p);
    }
    keep.push(lane[lane.length - 1]);
    t.automation[param] = keep;
    touch(project);
    return keep;
  }
  function clearAutomation(project, trackId, param) {
    var t = requireTrack(project, trackId);
    recordBefore(project, '清除自動化');
    if (param) delete t.automation[param];
    else t.automation = {};
    touch(project);
    return true;
  }
  function copyAutomationLane(project, fromTrackId, toTrackId, param, opts) {
    var from = requireTrack(project, fromTrackId);
    var to = requireTrack(project, toTrackId);
    opts = opts || {};
    recordBefore(project, '複製自動化');
    var offset = num(opts.offsetBeats, 0);
    var lane = automationLane(from, param, false).map(function (p) {
      return { beat: Math.max(0, p.beat + offset), value: p.value, curve: p.curve };
    });
    if (opts.merge) {
      var existing = automationLane(to, param, true);
      lane.forEach(function (p) {
        var dup = null;
        existing.forEach(function (q) { if (nearlyEqual(q.beat, p.beat)) dup = q; });
        if (dup) { dup.value = p.value; dup.curve = p.curve; }
        else existing.push(p);
      });
      sortAutomationPoints(existing);
    } else {
      if (!isPlainObject(to.automation)) to.automation = {};
      to.automation[param] = sortAutomationPoints(lane);
    }
    touch(project);
    return to.automation[param];
  }
  function scaleAutomation(project, trackId, param, factor, offsetValue) {
    var t = requireTrack(project, trackId);
    var lane = automationLane(t, param, false);
    if (!lane.length) return lane;
    recordBefore(project, '縮放自動化');
    lane.forEach(function (p) {
      p.value = p.value * num(factor, 1) + num(offsetValue, 0);
    });
    touch(project);
    return lane;
  }
  function shiftAutomation(track, atBeat, deltaBeats) {
    if (!isPlainObject(track.automation)) return;
    Object.keys(track.automation).forEach(function (param) {
      track.automation[param].forEach(function (p) {
        if (p.beat >= atBeat - EPS) p.beat = Math.max(0, p.beat + deltaBeats);
      });
      sortAutomationPoints(track.automation[param]);
    });
  }
  function deleteAutomationRange(track, startBeat, endBeat) {
    if (!isPlainObject(track.automation)) return;
    var len = endBeat - startBeat;
    Object.keys(track.automation).forEach(function (param) {
      track.automation[param] = track.automation[param].filter(function (p) {
        if (p.beat >= startBeat - EPS && p.beat < endBeat - EPS) return false;
        if (p.beat >= endBeat - EPS) p.beat -= len;
        return true;
      });
      sortAutomationPoints(track.automation[param]);
      if (!track.automation[param].length) delete track.automation[param];
    });
  }
  function automationParams(track) {
    return isPlainObject(track.automation) ? Object.keys(track.automation) : [];
  }
  /* 產生 lane 在範圍內的取樣點（繪圖/排程用），含起點內插值 */
  function sampleAutomation(track, param, startBeat, endBeat, stepBeats) {
    var step = Math.max(1 / 64, num(stepBeats, 0.25));
    var samples = [];
    for (var beat = startBeat; beat <= endBeat + EPS; beat += step) {
      samples.push({
        beat: roundTo(beat, 9),
        value: automationValueAt(track, param, beat, null)
      });
    }
    return samples;
  }

  /* ================= 標記 / 循環 / 段落 ================= */

  function addMarker(project, beat, name, color) {
    requireProject(project);
    recordBefore(project, '新增標記');
    var marker = createMarker(beat, name, color);
    project.markers = (project.markers || []).filter(function (m) {
      return !nearlyEqual(m.beat, marker.beat);
    });
    project.markers.push(marker);
    sortMarkers(project.markers);
    touch(project);
    return marker;
  }
  function removeMarker(project, beat) {
    requireProject(project);
    var before = (project.markers || []).length;
    recordBefore(project, '刪除標記');
    project.markers = (project.markers || []).filter(function (m) {
      return !nearlyEqual(m.beat, beat);
    });
    if (project.markers.length === before) return false;
    touch(project);
    return true;
  }
  function renameMarker(project, beat, name) {
    requireProject(project);
    var marker = null;
    (project.markers || []).forEach(function (m) {
      if (nearlyEqual(m.beat, beat)) marker = m;
    });
    if (!marker) return null;
    recordBefore(project, '重新命名標記');
    marker.name = String(name || '').trim() || marker.name;
    touch(project);
    return marker;
  }
  function moveMarker(project, fromBeat, toBeat) {
    requireProject(project);
    var marker = null;
    (project.markers || []).forEach(function (m) {
      if (nearlyEqual(m.beat, fromBeat)) marker = m;
    });
    if (!marker) return null;
    recordBefore(project, '移動標記');
    marker.beat = Math.max(0, num(toBeat, fromBeat));
    project.markers = project.markers.filter(function (m) {
      return m === marker || !nearlyEqual(m.beat, marker.beat);
    });
    sortMarkers(project.markers);
    touch(project);
    return marker;
  }
  function markerAt(project, beat, tolerance) {
    var tol = isNum(tolerance) ? tolerance : 1e-6;
    var found = null;
    (project.markers || []).forEach(function (m) {
      if (Math.abs(m.beat - beat) <= tol) found = m;
    });
    return found;
  }
  function nextMarker(project, beat) {
    var sorted = sortMarkers((project.markers || []).slice());
    for (var i = 0; i < sorted.length; i++) {
      if (sorted[i].beat > beat + EPS) return sorted[i];
    }
    return null;
  }
  function prevMarker(project, beat) {
    var sorted = sortMarkers((project.markers || []).slice());
    var found = null;
    sorted.forEach(function (m) {
      if (m.beat < beat - EPS) found = m;
    });
    return found;
  }
  function setLoop(project, startBeat, endBeat, enabled) {
    requireProject(project);
    recordBefore(project, '設定循環範圍');
    var start = Math.max(0, num(startBeat, 0));
    var end = Math.max(start + EPS, num(endBeat, start + beatsPerBar(project.timeSig)));
    project.loop = {
      start: start,
      end: end,
      enabled: enabled === undefined ? true : !!enabled
    };
    touch(project);
    return project.loop;
  }
  function setLoopEnabled(project, enabled) {
    requireProject(project);
    recordBefore(project, enabled ? '開啟循環' : '關閉循環');
    if (!isPlainObject(project.loop)) {
      project.loop = { start: 0, end: beatsPerBar(project.timeSig) * 4, enabled: false };
    }
    project.loop.enabled = !!enabled;
    touch(project);
    return project.loop;
  }
  function loopLengthBeats(project) {
    if (!project.loop) return 0;
    return Math.max(0, project.loop.end - project.loop.start);
  }
  /* 播放頭在循環模式下折回範圍內 */
  function wrapBeatInLoop(project, beat) {
    if (!project.loop || !project.loop.enabled) return beat;
    var len = loopLengthBeats(project);
    if (len <= EPS || beat < project.loop.end) return beat;
    return project.loop.start + ((beat - project.loop.start) % len);
  }
  /* 段落：相鄰標記之間的區間（最後一段到專案結尾） */
  function arrangementSections(project) {
    requireProject(project);
    var markers = sortMarkers((project.markers || []).slice());
    var end = Math.max(projectEndBeat(project), markers.length ? markers[markers.length - 1].beat : 0);
    if (!markers.length) {
      return [{ name: '全曲', startBeat: 0, endBeat: end, color: '#607d8b' }];
    }
    var sections = [];
    if (markers[0].beat > EPS) {
      sections.push({ name: '前奏', startBeat: 0, endBeat: markers[0].beat, color: '#607d8b' });
    }
    markers.forEach(function (m, i) {
      sections.push({
        name: m.name,
        startBeat: m.beat,
        endBeat: (i + 1 < markers.length) ? markers[i + 1].beat : end,
        color: m.color
      });
    });
    return sections;
  }
  function sectionAtBeat(project, beat) {
    var sections = arrangementSections(project);
    for (var i = 0; i < sections.length; i++) {
      if (beat >= sections[i].startBeat - EPS && beat < sections[i].endBeat - EPS) {
        return sections[i];
      }
    }
    return sections[sections.length - 1] || null;
  }
  /* 複製一個段落到目標拍（片段+標記），回傳新片段清單 */
  function duplicateSection(project, sectionName, toBeat) {
    requireProject(project);
    var section = null;
    arrangementSections(project).forEach(function (s) {
      if (s.name === sectionName) section = s;
    });
    if (!section) return null;
    return copyRegion(project, section.startBeat, section.endBeat, toBeat, {
      includeMarkers: true
    });
  }

  /* ================= 剪貼簿 / 選取模型 ================= */

  var clipboard = { kind: null, data: null, copiedAt: null };

  function copyClipsToClipboard(project, entries) {
    /* entries: [{trackId, clipId}] 或 clipId 陣列 */
    var items = [];
    (entries || []).forEach(function (entry) {
      var located = null;
      if (typeof entry === 'string') located = locateClip(project, entry);
      else if (entry && entry.clipId) {
        var track = getTrack(project, entry.trackId);
        var clip = track ? findById(track.clips, entry.clipId) : null;
        if (track && clip) located = { track: track, clip: clip };
      }
      if (located) {
        items.push({
          trackId: located.track.id,
          trackName: located.track.name,
          trackType: located.track.type,
          clip: deepClone(located.clip)
        });
      }
    });
    if (!items.length) return null;
    var minStart = Math.min.apply(null, items.map(function (i) { return i.clip.startBeat; }));
    items.forEach(function (i) { i.offsetBeat = i.clip.startBeat - minStart; });
    clipboard = { kind: 'clips', data: items, copiedAt: Date.now() };
    return clipboard;
  }
  function copyNotesToClipboard(clip, noteIds) {
    var notes = resolveNotes(clip, noteIds);
    if (!notes.length) return null;
    var minStart = Math.min.apply(null, notes.map(function (n) { return n.start; }));
    clipboard = {
      kind: 'notes',
      data: notes.map(function (n) {
        var copy = deepClone(n);
        copy.offsetBeat = n.start - minStart;
        return copy;
      }),
      copiedAt: Date.now()
    };
    return clipboard;
  }
  function getClipboard() {
    return clipboard.kind ? deepClone(clipboard) : null;
  }
  function clearClipboard() {
    clipboard = { kind: null, data: null, copiedAt: null };
  }
  function clipboardInfo() {
    if (!clipboard.kind) return { kind: null, count: 0 };
    return {
      kind: clipboard.kind,
      count: Array.isArray(clipboard.data) ? clipboard.data.length : 0,
      copiedAt: clipboard.copiedAt
    };
  }
  /* 貼上片段：atBeat 為錨點；opts.trackId 指定目標軌（否則原軌，找不到則第一軌） */
  function pasteClips(project, atBeat, opts) {
    requireProject(project);
    if (clipboard.kind !== 'clips' || !clipboard.data) return [];
    opts = opts || {};
    recordBefore(project, '貼上片段');
    var anchor = Math.max(0, num(atBeat, 0));
    var pasted = [];
    clipboard.data.forEach(function (item) {
      var track = opts.trackId ? getTrack(project, opts.trackId)
        : (getTrack(project, item.trackId) || project.tracks[0]);
      if (!track) return;
      var clip = cloneClipFresh(item.clip);
      clip.startBeat = anchor + (item.offsetBeat || 0);
      if (opts.mode === 'nearest') {
        clip.startBeat = findFreeSlot(track, clip.startBeat, clipPlayLength(clip));
      }
      track.clips.push(clip);
      sortClips(track.clips);
      pasted.push({ track: track, clip: clip });
    });
    touch(project);
    return pasted;
  }
  function pasteNotes(project, trackId, clipId, atBeat) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    if (clipboard.kind !== 'notes' || !clipboard.data) return [];
    recordBefore(project, '貼上音符');
    var anchor = Math.max(0, num(atBeat, 0));
    var pasted = clipboard.data.map(function (item) {
      var note = createNote(item);
      note.id = genId('note');
      note.start = anchor + (item.offsetBeat || 0);
      c.notes.push(note);
      return note;
    });
    sortNotes(c.notes);
    touch(project);
    return pasted;
  }
  /* 選取模型：UI 共用的選取狀態（片段/音符/時間範圍） */
  function createSelection() {
    return {
      clipIds: [],
      noteIds: [],
      trackId: null,
      clipId: null,
      range: null, /* {startBeat, endBeat} */
      anchorBeat: null
    };
  }
  function selectionSelectClips(sel, clipIds, additive) {
    var ids = uniqueIds(clipIds || []);
    sel.clipIds = additive ? uniqueIds(sel.clipIds.concat(ids)) : ids;
    return sel;
  }
  function selectionToggleClip(sel, clipId) {
    var i = sel.clipIds.indexOf(clipId);
    if (i >= 0) sel.clipIds.splice(i, 1);
    else sel.clipIds.push(clipId);
    return sel;
  }
  function selectionSelectNotes(sel, noteIds, additive) {
    var ids = uniqueIds(noteIds || []);
    sel.noteIds = additive ? uniqueIds(sel.noteIds.concat(ids)) : ids;
    return sel;
  }
  function selectionToggleNote(sel, noteId) {
    var i = sel.noteIds.indexOf(noteId);
    if (i >= 0) sel.noteIds.splice(i, 1);
    else sel.noteIds.push(noteId);
    return sel;
  }
  function selectionSetRange(sel, startBeat, endBeat) {
    if (startBeat === null || startBeat === undefined) {
      sel.range = null;
    } else {
      sel.range = {
        startBeat: Math.min(startBeat, endBeat),
        endBeat: Math.max(startBeat, endBeat)
      };
    }
    return sel;
  }
  function selectionClear(sel) {
    sel.clipIds = [];
    sel.noteIds = [];
    sel.range = null;
    sel.anchorBeat = null;
    return sel;
  }
  function selectionIsEmpty(sel) {
    return !sel.clipIds.length && !sel.noteIds.length && !sel.range;
  }
  /* 依範圍選取片段（寫入選取模型） */
  function selectClipsInRange(project, sel, startBeat, endBeat, trackId) {
    var hits = clipsInRange(project, startBeat, endBeat, trackId);
    sel.clipIds = hits.map(function (e) { return e.clip.id; });
    selectionSetRange(sel, startBeat, endBeat);
    return hits;
  }

  /* ================= 區域複製 / 貼上 ================= */

  /* 複製時間區域內的片段（跨界者裁切）到 toBeat；回傳新片段清單。
   * opts: {trackIds, includeMarkers, includeAutomation, mode:'overlap'|'nearest'} */
  function copyRegion(project, startBeat, endBeat, toBeat, opts) {
    requireProject(project);
    opts = opts || {};
    var start = Math.max(0, num(startBeat, 0));
    var end = Math.max(start + EPS, num(endBeat, start));
    var dest = Math.max(0, num(toBeat, end));
    recordBefore(project, '複製區域');
    var created = [];
    project.tracks.forEach(function (track) {
      if (opts.trackIds && opts.trackIds.indexOf(track.id) < 0) return;
      var sources = (track.clips || []).filter(function (c) {
        return overlap(c.startBeat, clipEndBeat(c), start, end);
      });
      sources.forEach(function (src) {
        var repeats = Math.max(1, src.loopCount || 1);
        var notes = [];
        for (var r = 0; r < repeats; r++) {
          var repStart = src.startBeat + r * src.lengthBeats;
          (src.notes || []).forEach(function (n) {
            var absStart = repStart + n.start;
            var absEnd = absStart + n.length;
            if (!overlap(absStart, absEnd, start, end)) return;
            var copy = deepClone(n);
            copy.id = genId('note');
            copy.start = Math.max(absStart, start) - start;
            copy.length = Math.min(absEnd, end) - Math.max(absStart, start);
            if (copy.length > EPS) notes.push(copy);
          });
        }
        var clipStart = Math.max(src.startBeat, start);
        var clipEnd = Math.min(clipEndBeat(src), end);
        var clip = createClip({
          name: src.name,
          startBeat: dest + (clipStart - start),
          lengthBeats: Math.max(1 / 64, clipEnd - clipStart),
          notes: notes.map(function (n) {
            n.start -= (clipStart - start);
            return n;
          }),
          color: src.color,
          muted: src.muted
        });
        if (opts.mode === 'nearest') {
          clip.startBeat = findFreeSlot(track, clip.startBeat, clip.lengthBeats);
        }
        track.clips.push(clip);
        created.push({ track: track, clip: clip });
      });
      sortClips(track.clips);
      if (opts.includeAutomation) {
        automationParams(track).forEach(function (param) {
          var points = automationPointsInRange(track, param, start, end);
          points.forEach(function (p) {
            var lane = automationLane(track, param, true);
            var at = dest + (p.beat - start);
            var dup = null;
            lane.forEach(function (q) { if (nearlyEqual(q.beat, at)) dup = q; });
            if (dup) { dup.value = p.value; dup.curve = p.curve; }
            else lane.push({ beat: at, value: p.value, curve: p.curve });
          });
          sortAutomationPoints(automationLane(track, param, false));
        });
      }
    });
    if (opts.includeMarkers) {
      (project.markers || []).slice().forEach(function (m) {
        if (m.beat >= start - EPS && m.beat < end - EPS) {
          var at = dest + (m.beat - start);
          if (!markerAt(project, at)) {
            project.markers.push(createMarker(at, m.name, m.color));
          }
        }
      });
      sortMarkers(project.markers);
    }
    touch(project);
    return created;
  }
  /* 把區域內容擷取成可攜帶的資料（不修改專案），供跨專案貼上 */
  function extractRegion(project, startBeat, endBeat, opts) {
    requireProject(project);
    opts = opts || {};
    var start = Math.max(0, num(startBeat, 0));
    var end = Math.max(start + EPS, num(endBeat, start));
    var data = { startBeat: start, endBeat: end, lengthBeats: end - start, tracks: [] };
    project.tracks.forEach(function (track, trackIndex) {
      if (opts.trackIds && opts.trackIds.indexOf(track.id) < 0) return;
      var clips = [];
      (track.clips || []).forEach(function (src) {
        if (!overlap(src.startBeat, clipEndBeat(src), start, end)) return;
        var repeats = Math.max(1, src.loopCount || 1);
        var notes = [];
        for (var r = 0; r < repeats; r++) {
          var repStart = src.startBeat + r * src.lengthBeats;
          (src.notes || []).forEach(function (n) {
            var absStart = repStart + n.start;
            var absEnd = absStart + n.length;
            if (!overlap(absStart, absEnd, start, end)) return;
            var copy = deepClone(n);
            copy.start = Math.max(absStart, start) - start;
            copy.length = Math.min(absEnd, end) - Math.max(absStart, start);
            if (copy.length > EPS) notes.push(copy);
          });
        }
        clips.push({
          name: src.name,
          offsetBeat: Math.max(src.startBeat, start) - start,
          lengthBeats: Math.min(clipEndBeat(src), end) - Math.max(src.startBeat, start),
          notes: notes,
          color: src.color,
          muted: src.muted
        });
      });
      data.tracks.push({
        trackIndex: trackIndex, trackName: track.name, trackType: track.type, clips: clips
      });
    });
    return data;
  }
  function pasteRegion(project, regionData, atBeat, opts) {
    requireProject(project);
    if (!regionData || !Array.isArray(regionData.tracks)) return [];
    opts = opts || {};
    recordBefore(project, '貼上區域');
    var dest = Math.max(0, num(atBeat, 0));
    var created = [];
    regionData.tracks.forEach(function (entry) {
      var track = project.tracks[entry.trackIndex] || null;
      if (opts.matchByName) {
        track = null;
        project.tracks.forEach(function (t) {
          if (t.name === entry.trackName) track = t;
        });
      }
      if (!track && opts.createMissingTracks) {
        track = createTrack({ name: entry.trackName, type: entry.trackType });
        project.tracks.push(track);
      }
      if (!track) return;
      entry.clips.forEach(function (src) {
        var clip = createClip({
          name: src.name,
          startBeat: dest + src.offsetBeat,
          lengthBeats: src.lengthBeats,
          notes: src.notes.map(function (n) {
            var copy = deepClone(n);
            copy.id = genId('note');
            copy.start = n.start - src.offsetBeat;
            return copy;
          }),
          color: src.color,
          muted: src.muted
        });
        track.clips.push(clip);
        created.push({ track: track, clip: clip });
      });
      sortClips(track.clips);
    });
    touch(project);
    return created;
  }

  /* ================= 驗證 / 序列化 / 遷移 ================= */

  function validateNote(note, path, errors) {
    if (!isPlainObject(note)) { errors.push(path + '：音符必須是物件'); return; }
    if (!isNum(note.pitch) || note.pitch < 0 || note.pitch > 127) {
      errors.push(path + '：pitch 必須在 0..127');
    }
    if (!isNum(note.start) || note.start < 0) errors.push(path + '：start 不可為負');
    if (!isNum(note.length) || note.length <= 0) errors.push(path + '：length 必須大於 0');
    if (note.velocity !== undefined &&
        (!isNum(note.velocity) || note.velocity < 1 || note.velocity > 127)) {
      errors.push(path + '：velocity 必須在 1..127');
    }
  }
  function validateClip(clip, path, errors) {
    if (!isPlainObject(clip)) { errors.push(path + '：片段必須是物件'); return; }
    if (!isNum(clip.startBeat) || clip.startBeat < 0) {
      errors.push(path + '：startBeat 不可為負');
    }
    if (!isNum(clip.lengthBeats) || clip.lengthBeats <= 0) {
      errors.push(path + '：lengthBeats 必須大於 0');
    }
    if (clip.loopCount !== undefined &&
        (!isNum(clip.loopCount) || clip.loopCount < 1)) {
      errors.push(path + '：loopCount 必須 ≥ 1');
    }
    if (!Array.isArray(clip.notes)) {
      errors.push(path + '：notes 必須是陣列');
      return;
    }
    clip.notes.forEach(function (n, i) {
      validateNote(n, path + '.notes[' + i + ']', errors);
    });
  }
  function validateTrack(track, path, errors) {
    if (!isPlainObject(track)) { errors.push(path + '：軌道必須是物件'); return; }
    if (TRACK_TYPES.indexOf(track.type) < 0) {
      errors.push(path + '：type 必須是 midi/drum/audio');
    }
    if (!isPlainObject(track.instrument) || !track.instrument.kind) {
      errors.push(path + '：instrument.kind 缺失');
    }
    if (track.volume !== undefined && (!isNum(track.volume) || track.volume < 0 || track.volume > 1)) {
      errors.push(path + '：volume 必須在 0..1');
    }
    if (track.pan !== undefined && (!isNum(track.pan) || track.pan < -1 || track.pan > 1)) {
      errors.push(path + '：pan 必須在 -1..1');
    }
    if (!Array.isArray(track.clips)) {
      errors.push(path + '：clips 必須是陣列');
      return;
    }
    track.clips.forEach(function (c, i) {
      validateClip(c, path + '.clips[' + i + ']', errors);
    });
    if (isPlainObject(track.automation)) {
      Object.keys(track.automation).forEach(function (param) {
        var lane = track.automation[param];
        if (!Array.isArray(lane)) {
          errors.push(path + '.automation.' + param + '：必須是陣列');
          return;
        }
        lane.forEach(function (p, i) {
          if (!isPlainObject(p) || !isNum(p.beat) || !isNum(p.value)) {
            errors.push(path + '.automation.' + param + '[' + i + ']：需要 beat 與 value');
          } else if (p.curve !== undefined && AUTOMATION_CURVES.indexOf(p.curve) < 0) {
            errors.push(path + '.automation.' + param + '[' + i + ']：curve 無效');
          }
        });
      });
    }
  }
  function validateProject(project) {
    var errors = [];
    var warnings = [];
    if (!isPlainObject(project)) {
      return { valid: false, errors: ['專案必須是物件'], warnings: [] };
    }
    if (project.app !== PROJECT_APP) warnings.push('app 不是 ' + PROJECT_APP);
    if (!isNum(project.bpm) || project.bpm < 20 || project.bpm > 400) {
      errors.push('bpm 必須在 20..400');
    }
    if (!Array.isArray(project.tempoMap) || !project.tempoMap.length) {
      errors.push('tempoMap 不可為空');
    } else {
      project.tempoMap.forEach(function (p, i) {
        if (!isPlainObject(p) || !isNum(p.beat) || !isNum(p.bpm)) {
          errors.push('tempoMap[' + i + ']：需要 beat 與 bpm');
        }
      });
    }
    var sig = project.timeSig;
    if (!Array.isArray(sig) || sig.length < 2 || !isNum(sig[0]) || !isNum(sig[1])) {
      errors.push('timeSig 必須是 [分子, 分母]');
    }
    if (!Array.isArray(project.tracks)) {
      errors.push('tracks 必須是陣列');
    } else {
      var trackIds = {};
      project.tracks.forEach(function (t, i) {
        validateTrack(t, 'tracks[' + i + ']', errors);
        if (t && t.id) {
          if (trackIds[t.id]) errors.push('軌道 id 重複：' + t.id);
          trackIds[t.id] = true;
        }
      });
    }
    if (project.buses !== undefined && !Array.isArray(project.buses)) {
      errors.push('buses 必須是陣列');
    }
    if (project.markers !== undefined && !Array.isArray(project.markers)) {
      errors.push('markers 必須是陣列');
    }
    if (isPlainObject(project.loop) &&
        isNum(project.loop.start) && isNum(project.loop.end) &&
        project.loop.end <= project.loop.start) {
      errors.push('loop.end 必須大於 loop.start');
    }
    /* 警告：片段重疊、音符超出片段 */
    if (Array.isArray(project.tracks)) {
      project.tracks.forEach(function (t) {
        var sorted = sortClips((t.clips || []).slice());
        for (var i = 1; i < sorted.length; i++) {
          if (sorted[i].startBeat < clipEndBeat(sorted[i - 1]) - EPS) {
            warnings.push('軌道「' + t.name + '」有重疊片段');
            break;
          }
        }
        (t.clips || []).forEach(function (c) {
          (c.notes || []).forEach(function (n) {
            if (n.start + n.length > c.lengthBeats + 0.001) {
              warnings.push('片段「' + c.name + '」有音符超出片段長度');
            }
          });
        });
      });
    }
    return { valid: errors.length === 0, errors: errors, warnings: warnings };
  }
  /* 修復常見問題：補 id、夾值、排序、補預設欄位（就地修改並回傳） */
  function repairProject(project) {
    if (!isPlainObject(project)) fail('無法修復：專案不是物件');
    project.app = PROJECT_APP;
    project.version = PROJECT_VERSION;
    project.name = project.name || '未命名專案';
    project.bpm = clamp(num(project.bpm, 120), 20, 400);
    project.tempoMap = normalizeTempoMap(project.tempoMap, project.bpm);
    project.timeSig = normalizeTimeSig(project.timeSig);
    project.swing = clamp01(num(project.swing, 0));
    if (!isPlainObject(project.metronome)) {
      project.metronome = { enabled: false, accent: true };
    }
    project.countInBars = clamp(Math.round(num(project.countInBars, 1)), 0, 8);
    if (!Array.isArray(project.tracks)) project.tracks = [];
    var seenIds = {};
    function ensureId(obj, prefix) {
      if (!obj.id || seenIds[obj.id]) obj.id = genId(prefix);
      seenIds[obj.id] = true;
    }
    project.tracks = project.tracks.map(function (t, ti) {
      var track = createTrack(t);
      track.id = t.id || track.id;
      ensureId(track, 'track');
      if (!track.color) track.color = TRACK_COLORS[ti % TRACK_COLORS.length];
      track.clips = (t.clips || []).map(function (c) {
        var clip = createClip(c);
        clip.id = c.id || clip.id;
        ensureId(clip, 'clip');
        if (!c.color) clip.color = track.color;
        clip.notes = (c.notes || []).map(function (n) {
          var note = createNote(n);
          note.id = n.id || note.id;
          ensureId(note, 'note');
          return note;
        });
        sortNotes(clip.notes);
        return clip;
      });
      sortClips(track.clips);
      /* 自動化點正規化 */
      var automation = {};
      if (isPlainObject(t.automation)) {
        Object.keys(t.automation).forEach(function (param) {
          if (!Array.isArray(t.automation[param])) return;
          automation[param] = sortAutomationPoints(t.automation[param]
            .filter(function (p) { return isPlainObject(p) && isNum(p.beat) && isNum(p.value); })
            .map(function (p) {
              return {
                beat: Math.max(0, p.beat),
                value: p.value,
                curve: normalizeCurve(p.curve)
              };
            }));
          if (!automation[param].length) delete automation[param];
        });
      }
      track.automation = automation;
      track.sends = isPlainObject(t.sends) ? deepClone(t.sends) : {};
      return track;
    });
    project.buses = (Array.isArray(project.buses) ? project.buses : []).map(function (b) {
      var bus = createBus(b);
      bus.id = b.id || bus.id;
      ensureId(bus, 'bus');
      return bus;
    });
    project.markers = sortMarkers((Array.isArray(project.markers) ? project.markers : [])
      .map(function (m) { return createMarker(m.beat, m.name, m.color); }));
    if (!isPlainObject(project.loop)) {
      project.loop = { start: 0, end: beatsPerBar(project.timeSig) * 4, enabled: false };
    }
    project.loop.start = Math.max(0, num(project.loop.start, 0));
    project.loop.end = Math.max(project.loop.start + EPS,
      num(project.loop.end, project.loop.start + 4));
    project.loop.enabled = !!project.loop.enabled;
    if (!isPlainObject(project.master)) {
      project.master = { volume: 0.9, pan: 0, effects: [] };
    }
    project.master.volume = clamp01(num(project.master.volume, 0.9));
    project.master.pan = clamp(num(project.master.pan, 0), -1, 1);
    if (!Array.isArray(project.master.effects)) project.master.effects = [];
    project.createdAt = project.createdAt || nowIso();
    project.modifiedAt = project.modifiedAt || nowIso();
    return project;
  }
  /* 版本遷移：v0（無 version / 舊欄位名）→ v1 */
  function migrateProject(raw) {
    if (!isPlainObject(raw)) fail('無法遷移：資料不是物件');
    var project = deepClone(raw);
    var version = isNum(project.version) ? project.version : 0;
    if (version === 0) {
      /* v0：tempo 代替 bpm、patterns 代替 clips、note.dur 代替 length */
      if (project.bpm === undefined && isNum(project.tempo)) project.bpm = project.tempo;
      delete project.tempo;
      (project.tracks || []).forEach(function (t) {
        if (!Array.isArray(t.clips) && Array.isArray(t.patterns)) {
          t.clips = t.patterns;
          delete t.patterns;
        }
        (t.clips || []).forEach(function (c) {
          if (c.startBeat === undefined && isNum(c.start)) c.startBeat = c.start;
          if (c.lengthBeats === undefined && isNum(c.length)) c.lengthBeats = c.length;
          (c.notes || []).forEach(function (n) {
            if (n.length === undefined && isNum(n.dur)) n.length = n.dur;
            if (n.velocity === undefined && isNum(n.vel)) n.velocity = n.vel;
            delete n.dur;
            delete n.vel;
          });
        });
        if (t.volume === undefined && isNum(t.gain)) t.volume = t.gain;
        delete t.gain;
      });
      project.version = 1;
    }
    if (project.version > PROJECT_VERSION) {
      fail('專案版本 ' + project.version + ' 比支援的 ' + PROJECT_VERSION + ' 新');
    }
    return repairProject(project);
  }
  function serialize(project, opts) {
    requireProject(project);
    opts = opts || {};
    var copy = deepClone(project);
    copy.app = PROJECT_APP;
    copy.version = PROJECT_VERSION;
    if (opts.updateModified !== false) copy.modifiedAt = nowIso();
    return JSON.stringify(copy, null, opts.pretty ? 2 : 0);
  }
  function deserialize(data) {
    var raw = data;
    if (typeof data === 'string') {
      try {
        raw = JSON.parse(data);
      } catch (e) {
        fail('專案 JSON 解析失敗：' + e.message);
      }
    }
    if (!isPlainObject(raw)) fail('專案資料無效');
    if (raw.app && raw.app !== PROJECT_APP) {
      fail('這不是 WhiskyBoss Studio 專案（app=' + raw.app + '）');
    }
    var project = migrateProject(raw);
    var check = validateProject(project);
    if (!check.valid) {
      fail('專案驗證失敗：' + check.errors.join('；'));
    }
    return project;
  }
  function cloneProject(project, newName) {
    requireProject(project);
    var copy = deepClone(project);
    copy.name = newName || (project.name + ' 複本');
    copy.createdAt = nowIso();
    copy.modifiedAt = nowIso();
    /* 重新配發所有 id，避免與原專案混淆 */
    copy.tracks.forEach(function (t) {
      t.id = genId('track');
      (t.clips || []).forEach(function (c) {
        c.id = genId('clip');
        (c.notes || []).forEach(function (n) { n.id = genId('note'); });
      });
    });
    (copy.buses || []).forEach(function (b) { b.id = genId('bus'); });
    return copy;
  }
  function projectStats(project) {
    requireProject(project);
    var noteCount = 0, clipCount = 0, playedNotes = 0;
    var minPitch = null, maxPitch = null;
    var velocitySum = 0;
    var perTrack = project.tracks.map(function (t) {
      var notes = 0, played = 0;
      (t.clips || []).forEach(function (c) {
        clipCount++;
        var repeats = Math.max(1, c.loopCount || 1);
        (c.notes || []).forEach(function (n) {
          notes++;
          played += repeats;
          velocitySum += n.velocity;
          if (minPitch === null || n.pitch < minPitch) minPitch = n.pitch;
          if (maxPitch === null || n.pitch > maxPitch) maxPitch = n.pitch;
        });
      });
      noteCount += notes;
      playedNotes += played;
      return {
        trackId: t.id, name: t.name, type: t.type,
        clipCount: (t.clips || []).length, noteCount: notes, playedNotes: played
      };
    });
    var endBeat = projectEndBeat(project);
    var pos = beatToBar(project, Math.max(0, endBeat - EPS));
    return {
      name: project.name,
      bpm: project.bpm,
      timeSig: project.timeSig.slice(),
      trackCount: project.tracks.length,
      busCount: (project.buses || []).length,
      clipCount: clipCount,
      noteCount: noteCount,
      playedNoteCount: playedNotes,
      markerCount: (project.markers || []).length,
      durationBeats: endBeat,
      durationSeconds: beatToSeconds(project, endBeat),
      durationText: formatTime(beatToSeconds(project, endBeat)),
      barCount: endBeat > EPS ? pos.bar : 0,
      minPitch: minPitch,
      maxPitch: maxPitch,
      averageVelocity: noteCount ? roundTo(velocitySum / noteCount, 1) : 0,
      tempoPointCount: (project.tempoMap || []).length,
      perTrack: perTrack
    };
  }
  function renameProject(project, name) {
    requireProject(project);
    recordBefore(project, '重新命名專案');
    project.name = String(name || '').trim() || project.name;
    touch(project);
    return project.name;
  }
  function newProjectFromTemplate(templateName) {
    var templates = {
      '空白': function () { return createProject({ name: '空白專案', empty: true }); },
      '流行': function () {
        var p = createProject({ name: '流行範本', bpm: 112 });
        addMarker(p, 0, '主歌');
        addMarker(p, 16, '副歌');
        return p;
      },
      '電子舞曲': function () {
        var p = createProject({ name: '電子舞曲範本', bpm: 128 });
        addMarker(p, 0, 'Intro');
        addMarker(p, 32, 'Drop');
        addMarker(p, 64, 'Break');
        addMarker(p, 96, 'Drop 2');
        return p;
      },
      '抒情': function () {
        var p = createProject({ name: '抒情範本', bpm: 72 });
        p.swing = 0.08;
        addMarker(p, 0, '前奏');
        addMarker(p, 16, '主歌');
        addMarker(p, 48, '副歌');
        return p;
      },
      '爵士': function () {
        var p = createProject({ name: '爵士範本', bpm: 140 });
        p.swing = 0.55;
        p.timeSig = [4, 4];
        addMarker(p, 0, '主題');
        addMarker(p, 32, '即興');
        return p;
      }
    };
    var make = templates[templateName] || templates['流行'];
    var project = make();
    clearHistory(project);
    return project;
  }
  function listTemplates() {
    return ['空白', '流行', '電子舞曲', '抒情', '爵士'];
  }

  /* ================= 播放排程模型（純邏輯） =================
   * eventsInRange 產生 [startBeat, endBeat) 內的事件：
   * noteOn / noteOff / automation / metronome，依 beat 排序
   * （同拍 noteOff 在 noteOn 之前）。尊重 mute/solo/片段靜音/
   * 音符靜音/loopCount 重複/swing。 */

  function applySwingToBeat(project, beat) {
    var swing = clamp01(num(project.swing, 0));
    if (!swing) return beat;
    return beat + swingOffset(beat, 0.25, swing);
  }
  function metronomeEvents(project, startBeat, endBeat, opts) {
    opts = opts || {};
    var events = [];
    var changes = timeSigChanges(project);
    changes.forEach(function (change, ci) {
      var segStart = change.beat;
      var segEnd = (ci + 1 < changes.length) ? changes[ci + 1].beat : endBeat;
      var from = Math.max(startBeat, segStart);
      var to = Math.min(endBeat, segEnd);
      if (to <= from + EPS) return;
      var beatUnit = 4 / change.timeSig[1];
      var bpb = beatsPerBar(change.timeSig);
      var firstIndex = Math.ceil((from - segStart) / beatUnit - EPS);
      for (var i = firstIndex; ; i++) {
        var beat = segStart + i * beatUnit;
        if (beat >= to - EPS) break;
        var posInBar = ((beat - segStart) % bpb + bpb) % bpb;
        var isBarStart = posInBar < EPS;
        events.push({
          type: 'metronome',
          beat: roundTo(beat, 9),
          time: beatToSeconds(project, beat),
          accent: !!(project.metronome && project.metronome.accent && isBarStart),
          barStart: isBarStart,
          countIn: !!opts.countIn
        });
      }
    });
    return events;
  }
  function countInEvents(project) {
    requireProject(project);
    var bars = clamp(Math.round(num(project.countInBars, 0)), 0, 8);
    if (!bars) return [];
    var bpb = beatsPerBar(project.timeSig);
    var events = metronomeEvents(project, 0, bars * bpb, { countIn: true });
    /* 預備拍以負拍表示（播放起點之前） */
    return events.map(function (e) {
      e.beat = roundTo(e.beat - bars * bpb, 9);
      e.time = -durationSeconds(project, 0, bars * bpb) +
        beatToSeconds(project, e.beat + bars * bpb);
      return e;
    });
  }
  function eventsInRange(project, startBeat, endBeat, opts) {
    requireProject(project);
    opts = opts || {};
    var start = Math.max(0, num(startBeat, 0));
    var end = Math.max(start, num(endBeat, start));
    var events = [];
    if (end <= start + EPS) return events;
    var includeAutomation = opts.automation !== false;
    var includeMetronome = opts.metronome !== undefined
      ? !!opts.metronome
      : !!(project.metronome && project.metronome.enabled);
    project.tracks.forEach(function (track, trackIndex) {
      if (!opts.ignoreMuteSolo && !isTrackAudible(project, track)) return;
      (track.clips || []).forEach(function (clip) {
        if (clip.muted && !opts.includeMutedClips) return;
        var repeats = Math.max(1, clip.loopCount || 1);
        for (var r = 0; r < repeats; r++) {
          var repStart = clip.startBeat + r * clip.lengthBeats;
          if (repStart >= end - EPS) break;
          if (repStart + clip.lengthBeats <= start + EPS) continue;
          (clip.notes || []).forEach(function (note) {
            if (note.muted && !opts.includeMutedNotes) return;
            var onBeatRaw = repStart + note.start;
            var offBeatRaw = onBeatRaw + note.length;
            var onBeat = applySwingToBeat(project, onBeatRaw);
            var offBeat = onBeat + note.length;
            if (onBeat >= start - EPS && onBeat < end - EPS) {
              events.push({
                type: 'noteOn',
                beat: roundTo(onBeat, 9),
                time: beatToSeconds(project, onBeat),
                trackId: track.id,
                trackIndex: trackIndex,
                clipId: clip.id,
                noteId: note.id,
                pitch: note.pitch,
                velocity: note.velocity,
                durationBeats: note.length,
                durationSeconds: durationSeconds(project, onBeat, offBeat),
                repeatIndex: r
              });
            }
            if (offBeat >= start - EPS && offBeat < end - EPS &&
                onBeat < end - EPS) {
              events.push({
                type: 'noteOff',
                beat: roundTo(offBeat, 9),
                time: beatToSeconds(project, offBeat),
                trackId: track.id,
                trackIndex: trackIndex,
                clipId: clip.id,
                noteId: note.id,
                pitch: note.pitch,
                velocity: 0,
                repeatIndex: r
              });
            }
          });
        }
      });
      if (includeAutomation && isPlainObject(track.automation)) {
        Object.keys(track.automation).forEach(function (param) {
          var lane = track.automation[param];
          if (!Array.isArray(lane) || !lane.length) return;
          /* 範圍起點的內插值，讓播放引擎能設定初始狀態 */
          if (opts.automationStartValue !== false) {
            events.push({
              type: 'automation',
              beat: start,
              time: beatToSeconds(project, start),
              trackId: track.id,
              trackIndex: trackIndex,
              param: param,
              value: automationValueAt(track, param, start, null),
              initial: true
            });
          }
          lane.forEach(function (p) {
            if (p.beat > start + EPS && p.beat < end - EPS) {
              events.push({
                type: 'automation',
                beat: p.beat,
                time: beatToSeconds(project, p.beat),
                trackId: track.id,
                trackIndex: trackIndex,
                param: param,
                value: p.value,
                curve: p.curve
              });
            }
          });
        });
      }
    });
    if (includeMetronome) {
      metronomeEvents(project, start, end).forEach(function (e) { events.push(e); });
    }
    var typeOrder = { noteOff: 0, automation: 1, metronome: 2, noteOn: 3 };
    events.sort(function (a, b) {
      if (!nearlyEqual(a.beat, b.beat)) return a.beat - b.beat;
      var oa = typeOrder[a.type] || 9, ob = typeOrder[b.type] || 9;
      if (oa !== ob) return oa - ob;
      return (a.pitch || 0) - (b.pitch || 0);
    });
    return events;
  }
  /* lookahead 排程器：給定目前拍與預看秒數，回傳事件與下一游標 */
  function nextEvents(project, cursorBeat, lookaheadSeconds, opts) {
    requireProject(project);
    opts = opts || {};
    var from = Math.max(0, num(cursorBeat, 0));
    var lookahead = Math.max(0.01, num(lookaheadSeconds, 0.12));
    var fromSeconds = beatToSeconds(project, from);
    var toBeat = secondsToBeat(project, fromSeconds + lookahead);
    if (opts.loop !== false && project.loop && project.loop.enabled) {
      var loopEnd = project.loop.end;
      if (from < loopEnd && toBeat >= loopEnd) {
        var first = eventsInRange(project, from, loopEnd, opts);
        var overflow = toBeat - loopEnd;
        var wrapped = eventsInRange(project, project.loop.start,
          project.loop.start + overflow, opts);
        return {
          events: first.concat(wrapped),
          nextCursorBeat: project.loop.start + overflow,
          wrapped: true
        };
      }
    }
    return {
      events: eventsInRange(project, from, toBeat, opts),
      nextCursorBeat: toBeat,
      wrapped: false
    };
  }
  /* 在 beat 處所有正在發聲的音符（給鋼琴捲簾高亮/鍵盤顯示） */
  function activeNotesAt(project, beat, opts) {
    requireProject(project);
    opts = opts || {};
    var active = [];
    project.tracks.forEach(function (track) {
      if (!opts.ignoreMuteSolo && !isTrackAudible(project, track)) return;
      (track.clips || []).forEach(function (clip) {
        if (clip.muted) return;
        var repeats = Math.max(1, clip.loopCount || 1);
        for (var r = 0; r < repeats; r++) {
          var repStart = clip.startBeat + r * clip.lengthBeats;
          if (beat < repStart - EPS || beat >= repStart + clip.lengthBeats - EPS) continue;
          (clip.notes || []).forEach(function (note) {
            if (note.muted) return;
            var on = repStart + note.start;
            if (beat >= on - EPS && beat < on + note.length - EPS) {
              active.push({
                trackId: track.id, clipId: clip.id, noteId: note.id,
                pitch: note.pitch, velocity: note.velocity,
                startBeat: on, endBeat: on + note.length
              });
            }
          });
        }
      });
    });
    return active;
  }
  /* 匯出扁平音符清單（絕對拍），供 MIDI/WAV 匯出模組使用 */
  function flattenNotes(project, opts) {
    requireProject(project);
    opts = opts || {};
    var out = [];
    project.tracks.forEach(function (track, trackIndex) {
      if (!opts.includeMuted && !isTrackAudible(project, track)) return;
      (track.clips || []).forEach(function (clip) {
        if (clip.muted && !opts.includeMuted) return;
        var repeats = Math.max(1, clip.loopCount || 1);
        for (var r = 0; r < repeats; r++) {
          var repStart = clip.startBeat + r * clip.lengthBeats;
          (clip.notes || []).forEach(function (note) {
            if (note.muted && !opts.includeMuted) return;
            var start = applySwingToBeat(project, repStart + note.start);
            out.push({
              trackId: track.id,
              trackIndex: trackIndex,
              trackName: track.name,
              trackType: track.type,
              clipId: clip.id,
              noteId: note.id,
              pitch: note.pitch,
              velocity: note.velocity,
              startBeat: roundTo(start, 9),
              endBeat: roundTo(start + note.length, 9),
              lengthBeats: note.length,
              startSeconds: beatToSeconds(project, start),
              endSeconds: beatToSeconds(project, start + note.length)
            });
          });
        }
      });
    });
    out.sort(function (a, b) {
      return a.startBeat - b.startBeat || a.pitch - b.pitch;
    });
    return out;
  }

  /* ================= 檔案存取（KOS.fs，guarded） ================= */

  var PROJECT_EXTENSION = '.daw';
  var DEFAULT_PROJECT_DIR = '/home/user/music';

  function fsAvailable() {
    return !!(KOS.fs && typeof KOS.fs.read === 'function' &&
      typeof KOS.fs.write === 'function');
  }
  function ensureDawExtension(path) {
    var p = String(path || '').trim();
    if (!p) fail('檔案路徑不可為空');
    if (p.slice(-PROJECT_EXTENSION.length).toLowerCase() !== PROJECT_EXTENSION) {
      p += PROJECT_EXTENSION;
    }
    return p;
  }
  function projectFileName(project) {
    var safe = String(project.name || '未命名專案')
      .replace(/[\\/:*?"<>|]/g, '_')
      .trim() || '未命名專案';
    return safe + PROJECT_EXTENSION;
  }
  function ensureDirectory(dir) {
    if (!fsAvailable() || !dir) return false;
    try {
      if (KOS.fs.exists && KOS.fs.exists(dir)) return true;
      if (typeof KOS.fs.mkdir === 'function') {
        try { KOS.fs.mkdir(dir, true); } catch (e) { KOS.fs.mkdir(dir); }
        return true;
      }
    } catch (e) { /* 目錄可能已存在 */ }
    return false;
  }
  function saveProject(project, path) {
    requireProject(project);
    if (!fsAvailable()) {
      return { ok: false, error: '檔案系統不可用（headless 環境）' };
    }
    var target = ensureDawExtension(path ||
      (DEFAULT_PROJECT_DIR + '/' + projectFileName(project)));
    var slash = target.lastIndexOf('/');
    if (slash > 0) ensureDirectory(target.slice(0, slash));
    try {
      var text = serialize(project, { pretty: true });
      KOS.fs.write(target, text);
      project.modifiedAt = nowIso();
      return { ok: true, path: target, bytes: text.length };
    } catch (e) {
      return { ok: false, path: target, error: String(e && e.message || e) };
    }
  }
  function loadProject(path) {
    if (!fsAvailable()) {
      return { ok: false, error: '檔案系統不可用（headless 環境）' };
    }
    var target = ensureDawExtension(path);
    try {
      if (KOS.fs.exists && !KOS.fs.exists(target)) {
        return { ok: false, path: target, error: '檔案不存在：' + target };
      }
      var text = KOS.fs.read(target);
      var project = deserialize(text);
      return { ok: true, path: target, project: project };
    } catch (e) {
      return { ok: false, path: target, error: String(e && e.message || e) };
    }
  }
  function listProjects(dir) {
    if (!fsAvailable() || typeof KOS.fs.list !== 'function') {
      return { ok: false, error: '檔案系統不可用（headless 環境）', projects: [] };
    }
    var directory = dir || DEFAULT_PROJECT_DIR;
    try {
      if (KOS.fs.exists && !KOS.fs.exists(directory)) {
        return { ok: true, dir: directory, projects: [] };
      }
      var entries = KOS.fs.list(directory);
      var projects = entries
        .filter(function (e) {
          return e.type !== 'dir' &&
            String(e.name).slice(-PROJECT_EXTENSION.length).toLowerCase() === PROJECT_EXTENSION;
        })
        .map(function (e) {
          return {
            name: e.name,
            path: e.path || (directory.replace(/\/$/, '') + '/' + e.name),
            size: e.size || 0,
            mtime: e.mtime || null
          };
        })
        .sort(function (a, b) { return (b.mtime || 0) - (a.mtime || 0); });
      return { ok: true, dir: directory, projects: projects };
    } catch (e) {
      return { ok: false, dir: directory, error: String(e && e.message || e), projects: [] };
    }
  }
  function deleteProjectFile(path) {
    if (!fsAvailable()) return { ok: false, error: '檔案系統不可用（headless 環境）' };
    var target = ensureDawExtension(path);
    try {
      if (typeof KOS.fs.remove === 'function') KOS.fs.remove(target);
      else if (typeof KOS.fs.unlink === 'function') KOS.fs.unlink(target);
      else if (typeof KOS.fs.delete === 'function') KOS.fs.delete(target);
      else return { ok: false, path: target, error: '檔案系統不支援刪除' };
      return { ok: true, path: target };
    } catch (e) {
      return { ok: false, path: target, error: String(e && e.message || e) };
    }
  }
  /* 讀取專案檔的摘要（不完整載入失敗時回傳錯誤） */
  function projectFileInfo(path) {
    var loaded = loadProject(path);
    if (!loaded.ok) return loaded;
    return {
      ok: true,
      path: loaded.path,
      name: loaded.project.name,
      stats: projectStats(loaded.project),
      modifiedAt: loaded.project.modifiedAt,
      createdAt: loaded.project.createdAt
    };
  }

  /* ================= 分析 ================= */

  function pitchName(pitch) {
    var p = clamp(Math.round(num(pitch, 60)), 0, 127);
    var theory = sibling('theory');
    if (theory && typeof theory.pitchName === 'function') {
      try { return theory.pitchName(p); } catch (e) { /* 用內建 */ }
    }
    return NOTE_NAMES_ZH[p % 12] + (Math.floor(p / 12) - 1);
  }
  function pitchClassHistogram(project, opts) {
    var hist = new Array(12).fill(0);
    flattenNotes(project, opts).forEach(function (n) {
      hist[((n.pitch % 12) + 12) % 12] += n.lengthBeats;
    });
    return hist;
  }
  function noteDensity(project, windowBeats) {
    requireProject(project);
    var windowSize = Math.max(0.25, num(windowBeats, beatsPerBar(project.timeSig)));
    var end = projectEndBeat(project);
    var notes = flattenNotes(project, { includeMuted: true });
    var buckets = [];
    for (var start = 0; start < end - EPS; start += windowSize) {
      var count = notes.filter(function (n) {
        return n.startBeat >= start - EPS && n.startBeat < start + windowSize - EPS;
      }).length;
      buckets.push({
        startBeat: roundTo(start, 9),
        endBeat: roundTo(Math.min(end, start + windowSize), 9),
        noteCount: count,
        density: roundTo(count / windowSize, 3)
      });
    }
    return buckets;
  }
  function pitchRangeOfClip(clip) {
    if (!clip.notes || !clip.notes.length) return null;
    var pitches = clip.notes.map(function (n) { return n.pitch; });
    return {
      min: Math.min.apply(null, pitches),
      max: Math.max.apply(null, pitches),
      minName: pitchName(Math.min.apply(null, pitches)),
      maxName: pitchName(Math.max.apply(null, pitches))
    };
  }
  function clipNoteStats(clip) {
    var notes = clip.notes || [];
    if (!notes.length) {
      return { count: 0, averageVelocity: 0, averageLength: 0, range: null };
    }
    var velSum = 0, lenSum = 0;
    notes.forEach(function (n) { velSum += n.velocity; lenSum += n.length; });
    return {
      count: notes.length,
      averageVelocity: roundTo(velSum / notes.length, 1),
      averageLength: roundTo(lenSum / notes.length, 3),
      range: pitchRangeOfClip(clip),
      density: roundTo(notes.length / Math.max(EPS, clip.lengthBeats), 3)
    };
  }
  /* 某拍同時發聲的音高集合 → 簡易和弦辨識（根音+性質） */
  var CHORD_QUALITIES = [
    { name: '大三和弦', suffix: '', intervals: [0, 4, 7] },
    { name: '小三和弦', suffix: 'm', intervals: [0, 3, 7] },
    { name: '減三和弦', suffix: 'dim', intervals: [0, 3, 6] },
    { name: '增三和弦', suffix: 'aug', intervals: [0, 4, 8] },
    { name: '屬七和弦', suffix: '7', intervals: [0, 4, 7, 10] },
    { name: '大七和弦', suffix: 'maj7', intervals: [0, 4, 7, 11] },
    { name: '小七和弦', suffix: 'm7', intervals: [0, 3, 7, 10] },
    { name: '半減七和弦', suffix: 'm7b5', intervals: [0, 3, 6, 10] },
    { name: '減七和弦', suffix: 'dim7', intervals: [0, 3, 6, 9] },
    { name: '掛四和弦', suffix: 'sus4', intervals: [0, 5, 7] },
    { name: '掛二和弦', suffix: 'sus2', intervals: [0, 2, 7] },
    { name: '強力和弦', suffix: '5', intervals: [0, 7] }
  ];
  function identifyChord(pitches) {
    var pcs = [];
    (pitches || []).forEach(function (p) {
      var pc = ((Math.round(p) % 12) + 12) % 12;
      if (pcs.indexOf(pc) < 0) pcs.push(pc);
    });
    if (pcs.length < 2) return null;
    var theory = sibling('theory');
    if (theory && typeof theory.identifyChord === 'function') {
      try {
        var found = theory.identifyChord(pitches);
        if (found) return found;
      } catch (e) { /* 用內建 */ }
    }
    var best = null;
    pcs.forEach(function (root) {
      var intervals = pcs.map(function (pc) { return ((pc - root) % 12 + 12) % 12; })
        .sort(function (a, b) { return a - b; });
      CHORD_QUALITIES.forEach(function (q) {
        var match = q.intervals.every(function (i) { return intervals.indexOf(i) >= 0; });
        var exact = match && intervals.length === q.intervals.length;
        var score = (exact ? 100 : 0) + (match ? q.intervals.length : 0);
        if (match && (!best || score > best.score)) {
          best = {
            root: root,
            rootName: NOTE_NAMES_ZH[root],
            quality: q.name,
            symbol: NOTE_NAMES_ZH[root] + q.suffix,
            pitchClasses: pcs.slice(),
            score: score
          };
        }
      });
    });
    if (best) delete best.score;
    return best;
  }
  function chordAtBeat(project, beat) {
    var active = activeNotesAt(project, beat);
    var pitches = active.map(function (n) { return n.pitch; });
    return { beat: beat, pitches: pitches, chord: identifyChord(pitches) };
  }
  /* 以 Krumhansl 調性輪廓估計調性（示意分析） */
  var KEY_PROFILE_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  var KEY_PROFILE_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  function estimateKey(project) {
    var hist = pitchClassHistogram(project, { includeMuted: true });
    var total = hist.reduce(function (s, v) { return s + v; }, 0);
    if (total <= EPS) return null;
    var best = null;
    for (var root = 0; root < 12; root++) {
      [['major', KEY_PROFILE_MAJOR, '大調'], ['minor', KEY_PROFILE_MINOR, '小調']]
        .forEach(function (entry) {
          var profile = entry[1];
          var score = 0;
          for (var i = 0; i < 12; i++) {
            score += hist[(root + i) % 12] * profile[i];
          }
          score /= total;
          if (!best || score > best.score) {
            best = {
              root: root,
              rootName: NOTE_NAMES_ZH[root],
              mode: entry[0],
              label: NOTE_NAMES_ZH[root] + ' ' + entry[2] + '（估計）',
              score: roundTo(score, 3)
            };
          }
        });
    }
    return best;
  }
  function searchNotes(project, criteria) {
    requireProject(project);
    criteria = criteria || {};
    var results = [];
    project.tracks.forEach(function (track) {
      (track.clips || []).forEach(function (clip) {
        selectNotes(clip, criteria).forEach(function (note) {
          results.push({ track: track, clip: clip, note: note });
        });
      });
    });
    return results;
  }
  /* 兩專案差異摘要（給版本比較 UI） */
  function diffProjects(a, b) {
    var statsA = projectStats(a), statsB = projectStats(b);
    function trackMap(p) {
      var map = {};
      p.tracks.forEach(function (t) { map[t.name] = t; });
      return map;
    }
    var mapA = trackMap(a), mapB = trackMap(b);
    var addedTracks = Object.keys(mapB).filter(function (n) { return !mapA[n]; });
    var removedTracks = Object.keys(mapA).filter(function (n) { return !mapB[n]; });
    var changedTracks = Object.keys(mapA).filter(function (n) {
      return mapB[n] && !deepEqual(mapA[n], mapB[n]);
    });
    return {
      nameChanged: a.name !== b.name,
      bpmChanged: a.bpm !== b.bpm,
      trackCountDelta: statsB.trackCount - statsA.trackCount,
      clipCountDelta: statsB.clipCount - statsA.clipCount,
      noteCountDelta: statsB.noteCount - statsA.noteCount,
      durationBeatsDelta: roundTo(statsB.durationBeats - statsA.durationBeats, 3),
      addedTracks: addedTracks,
      removedTracks: removedTracks,
      changedTracks: changedTracks
    };
  }

  /* ================= 全專案變換 ================= */

  function transposeProject(project, semitones, opts) {
    requireProject(project);
    opts = opts || {};
    recordBefore(project, '全曲移調');
    var st = Math.round(num(semitones, 0));
    project.tracks.forEach(function (t) {
      if (opts.skipDrums !== false && t.type === 'drum') return;
      (t.clips || []).forEach(function (c) {
        (c.notes || []).forEach(function (n) {
          n.pitch = clamp(n.pitch + st, 0, 127);
        });
      });
    });
    touch(project);
    return project;
  }
  function quantizeProject(project, grid, opts) {
    requireProject(project);
    recordBefore(project, '全曲量化');
    var strength = clamp01(num(opts && opts.strength, 1));
    project.tracks.forEach(function (t) {
      (t.clips || []).forEach(function (c) {
        (c.notes || []).forEach(function (n) {
          var target = snapBeat(n.start, grid);
          n.start = Math.max(0, n.start + (target - n.start) * strength);
        });
        sortNotes(c.notes);
      });
    });
    touch(project);
    return project;
  }
  /* 全曲時間縮放：片段位置/長度/音符/標記/自動化/循環同乘 factor */
  function scaleProjectTime(project, factor) {
    requireProject(project);
    var f = Math.max(0.05, num(factor, 1));
    if (nearlyEqual(f, 1)) return project;
    recordBefore(project, '全曲時間縮放');
    project.tracks.forEach(function (t) {
      (t.clips || []).forEach(function (c) {
        c.startBeat *= f;
        c.lengthBeats *= f;
        (c.notes || []).forEach(function (n) {
          n.start *= f;
          n.length *= f;
        });
      });
      sortClips(t.clips);
      if (isPlainObject(t.automation)) {
        Object.keys(t.automation).forEach(function (param) {
          t.automation[param].forEach(function (p) { p.beat *= f; });
        });
      }
    });
    (project.markers || []).forEach(function (m) { m.beat *= f; });
    project.tempoMap.forEach(function (p) { p.beat *= f; });
    project.tempoMap = normalizeTempoMap(project.tempoMap, project.bpm);
    if (project.loop) {
      project.loop.start *= f;
      project.loop.end *= f;
    }
    touch(project);
    return project;
  }
  /* 把軌道所有片段合併成單一片段（bounce / consolidate） */
  function consolidateTrack(project, trackId) {
    var t = requireTrack(project, trackId);
    if (!t.clips.length) return null;
    var ids = t.clips.map(function (c) { return c.id; });
    if (ids.length === 1) {
      return expandClipLoops(project, trackId, ids[0]);
    }
    return mergeClips(project, trackId, ids, { name: t.name + '（合併）' });
  }
  function removeEmptyClips(project, trackId) {
    requireProject(project);
    recordBefore(project, '移除空片段');
    var removed = 0;
    project.tracks.forEach(function (t) {
      if (trackId && t.id !== trackId) return;
      var before = t.clips.length;
      t.clips = t.clips.filter(function (c) { return (c.notes || []).length > 0; });
      removed += before - t.clips.length;
    });
    touch(project);
    return removed;
  }
  function removeEmptyTracks(project) {
    requireProject(project);
    recordBefore(project, '移除空軌道');
    var before = project.tracks.length;
    project.tracks = project.tracks.filter(function (t) {
      return (t.clips || []).length > 0;
    });
    touch(project);
    return before - project.tracks.length;
  }

  /* ================= 圖案產生器（鼓機 / 琶音 / 和弦） ================= */

  var DRUM_PITCHES = {
    kick: 36, snare: 38, clap: 39, closedHat: 42, openHat: 46,
    lowTom: 41, midTom: 45, highTom: 50, crash: 49, ride: 51,
    rimshot: 37, shaker: 70, cowbell: 56
  };
  /* steps: {kick:'x...x...', snare:'....x...'} 每字元一步（預設 1/16）。
   * 字元：x=一般、X=重音、o=弱音、.=休止、-=延續（加長前一顆） */
  function drumPatternNotes(steps, opts) {
    opts = opts || {};
    var stepBeats = gridBeats(opts.grid || '1/16');
    var notes = [];
    Object.keys(steps || {}).forEach(function (voice) {
      var pitch = isNum(steps[voice]) ? steps[voice]
        : (DRUM_PITCHES[voice] !== undefined ? DRUM_PITCHES[voice] : null);
      var pattern = steps[voice];
      if (typeof pattern !== 'string' || pitch === null) {
        if (isPlainObject(pattern) && typeof pattern.pattern === 'string') {
          pitch = isNum(pattern.pitch) ? pattern.pitch : DRUM_PITCHES[voice];
          pattern = pattern.pattern;
        } else return;
      }
      var lastNote = null;
      for (var i = 0; i < pattern.length; i++) {
        var ch = pattern[i];
        if (ch === '-') {
          if (lastNote) lastNote.length += stepBeats;
          continue;
        }
        if (ch === '.' || ch === ' ') { lastNote = null; continue; }
        var velocity = ch === 'X' ? 120 : (ch === 'o' ? 55 : 96);
        lastNote = createNote({
          pitch: pitch,
          start: i * stepBeats,
          length: stepBeats * 0.9,
          velocity: velocity
        });
        notes.push(lastNote);
      }
    });
    return sortNotes(notes);
  }
  function createDrumPatternClip(project, trackId, steps, opts) {
    opts = opts || {};
    var notes = drumPatternNotes(steps, opts);
    var maxSteps = 0;
    Object.keys(steps || {}).forEach(function (voice) {
      var pattern = typeof steps[voice] === 'string' ? steps[voice]
        : (steps[voice] && steps[voice].pattern) || '';
      maxSteps = Math.max(maxSteps, pattern.length);
    });
    var lengthBeats = opts.lengthBeats ||
      Math.max(gridBeats(opts.grid || '1/16') * maxSteps, beatsPerBar(project.timeSig));
    return addClip(project, trackId, {
      name: opts.name || '鼓點圖案',
      startBeat: opts.startBeat || 0,
      lengthBeats: lengthBeats,
      notes: notes,
      loopCount: opts.loopCount || 1
    });
  }
  var BUILTIN_DRUM_PATTERNS = {
    '基本搖滾': {
      kick: 'x.......x.......',
      snare: '....x.......x...',
      closedHat: 'x.x.x.x.x.x.x.x.'
    },
    '四拍底鼓': {
      kick: 'x...x...x...x...',
      clap: '....x.......x...',
      closedHat: '..x...x...x...x.',
      openHat: '..............x.'
    },
    '放克': {
      kick: 'x..x..x...x.....',
      snare: '....x..o....x.o.',
      closedHat: 'xxxxxxxxxxxxxxxx'
    },
    '半拍律動': {
      kick: 'x......x..x.....',
      snare: '........x.......',
      closedHat: 'x.x.x.x.x.x.x.x.'
    },
    '森巴': {
      kick: 'x..x..x.x..x..x.',
      rimshot: '..x...x...x...x.',
      shaker: 'xxxxxxxxxxxxxxxx'
    }
  };
  function listDrumPatterns() { return Object.keys(BUILTIN_DRUM_PATTERNS); }
  function builtinDrumPattern(name) {
    return deepClone(BUILTIN_DRUM_PATTERNS[name] || BUILTIN_DRUM_PATTERNS['基本搖滾']);
  }
  /* 琶音：pitches 依 mode 排列，grid 間隔產生音符 */
  function arpeggioNotes(pitches, opts) {
    opts = opts || {};
    var base = (pitches || []).slice().sort(function (a, b) { return a - b; });
    if (!base.length) return [];
    var octaves = clamp(Math.round(num(opts.octaves, 1)), 1, 4);
    var pool = [];
    for (var o = 0; o < octaves; o++) {
      base.forEach(function (p) {
        var pitch = p + o * 12;
        if (pitch <= 127) pool.push(pitch);
      });
    }
    var sequence;
    switch (opts.mode) {
      case 'down':
        sequence = pool.slice().reverse();
        break;
      case 'upDown':
        sequence = pool.concat(pool.slice(1, -1).reverse());
        break;
      case 'downUp':
        sequence = pool.slice().reverse()
          .concat(pool.slice(1, -1));
        break;
      case 'random': {
        var rng = seededRandom(Math.round(num(opts.seed, 42)));
        sequence = pool.slice();
        for (var i = sequence.length - 1; i > 0; i--) {
          var j = Math.floor(rng() * (i + 1));
          var tmp = sequence[i]; sequence[i] = sequence[j]; sequence[j] = tmp;
        }
        break;
      }
      default:
        sequence = pool;
    }
    var stepBeats = gridBeats(opts.grid || '1/16');
    var count = clamp(Math.round(num(opts.count, sequence.length)), 1, 512);
    var gate = clamp(num(opts.gate, 0.9), 0.05, 1);
    var notes = [];
    for (var k = 0; k < count; k++) {
      notes.push(createNote({
        pitch: sequence[k % sequence.length],
        start: k * stepBeats,
        length: stepBeats * gate,
        velocity: clamp(Math.round(num(opts.velocity, 96)), 1, 127)
      }));
    }
    return notes;
  }
  /* 和弦進行 → 鋪底音符：chords=[{root:60, quality:'major', beats:4}, ...] */
  function chordProgressionNotes(chords, opts) {
    opts = opts || {};
    var notes = [];
    var cursor = 0;
    (chords || []).forEach(function (chord) {
      var quality = null;
      CHORD_QUALITIES.forEach(function (q) {
        if (q.suffix === chord.quality || q.name === chord.quality) quality = q;
      });
      if (!quality) quality = CHORD_QUALITIES[0];
      var beats = Math.max(0.25, num(chord.beats, 4));
      var root = clamp(Math.round(num(chord.root, 60)), 0, 115);
      var intervals = quality.intervals.slice();
      if (opts.inversion) {
        var inv = clamp(Math.round(opts.inversion), 0, intervals.length - 1);
        for (var i = 0; i < inv; i++) intervals[i] += 12;
        intervals.sort(function (a, b) { return a - b; });
      }
      intervals.forEach(function (interval) {
        notes.push(createNote({
          pitch: clamp(root + interval, 0, 127),
          start: cursor,
          length: beats * clamp(num(opts.gate, 0.95), 0.1, 1),
          velocity: clamp(Math.round(num(chord.velocity, opts.velocity || 80)), 1, 127)
        }));
      });
      if (opts.addBass) {
        notes.push(createNote({
          pitch: clamp(root - 12, 0, 127),
          start: cursor,
          length: beats * 0.95,
          velocity: 92
        }));
      }
      cursor += beats;
    });
    return sortNotes(notes);
  }
  /* 歐幾里得節奏：把 pulses 均勻分布在 steps 步中 */
  function euclideanPattern(pulses, steps, rotation) {
    var p = clamp(Math.round(num(pulses, 0)), 0, Math.max(1, Math.round(num(steps, 16))));
    var s = Math.max(1, Math.round(num(steps, 16)));
    var pattern = [];
    var bucket = 0;
    for (var i = 0; i < s; i++) {
      bucket += p;
      if (bucket >= s) {
        bucket -= s;
        pattern.push(1);
      } else {
        pattern.push(0);
      }
    }
    var rot = ((Math.round(num(rotation, 0)) % s) + s) % s;
    return pattern.slice(rot).concat(pattern.slice(0, rot));
  }
  function euclideanNotes(pitch, pulses, steps, opts) {
    opts = opts || {};
    var pattern = euclideanPattern(pulses, steps, opts.rotation);
    var stepBeats = gridBeats(opts.grid || '1/16');
    var notes = [];
    pattern.forEach(function (hit, i) {
      if (!hit) return;
      notes.push(createNote({
        pitch: pitch,
        start: i * stepBeats,
        length: stepBeats * 0.9,
        velocity: clamp(Math.round(num(opts.velocity, 100)), 1, 127)
      }));
    });
    return notes;
  }

  /* ================= 錄音模型（punch / overdub） ================= */

  /* 把即時輸入的音符事件寫入片段：events=[{pitch,beat（絕對）,length,velocity}]
   * opts: {mode:'overdub'|'replace', punchIn, punchOut, quantizeGrid} */
  function recordNotes(project, trackId, clipId, events, opts) {
    var c = requireClip(requireTrack(project, trackId), clipId);
    opts = opts || {};
    recordBefore(project, '錄製音符');
    var punchIn = isNum(opts.punchIn) ? opts.punchIn : -Infinity;
    var punchOut = isNum(opts.punchOut) ? opts.punchOut : Infinity;
    if (opts.mode === 'replace') {
      c.notes = (c.notes || []).filter(function (n) {
        var abs = c.startBeat + n.start;
        return abs < punchIn - EPS || abs >= punchOut - EPS;
      });
    }
    var added = [];
    (events || []).forEach(function (ev) {
      var absBeat = num(ev.beat, NaN);
      if (!isNum(absBeat)) return;
      if (absBeat < punchIn - EPS || absBeat >= punchOut - EPS) return;
      var rel = absBeat - c.startBeat;
      if (rel < -EPS || rel >= c.lengthBeats - EPS) return;
      var note = createNote({
        pitch: ev.pitch,
        start: Math.max(0, rel),
        length: Math.max(1 / 64, num(ev.length, 0.25)),
        velocity: ev.velocity
      });
      if (opts.quantizeGrid) {
        note.start = snapBeat(note.start, opts.quantizeGrid);
      }
      if (note.start + note.length > c.lengthBeats) {
        note.length = Math.max(1 / 64, c.lengthBeats - note.start);
      }
      c.notes.push(note);
      added.push(note);
    });
    sortNotes(c.notes);
    touch(project);
    return added;
  }
  /* 從 noteOn/noteOff 事件流配對成音符（給 MIDI 輸入用） */
  function pairNoteEvents(events) {
    var open = {};
    var notes = [];
    var sorted = (events || []).slice().sort(function (a, b) {
      return a.beat - b.beat;
    });
    sorted.forEach(function (ev) {
      var key = ev.pitch + ':' + (ev.channel || 0);
      if (ev.type === 'noteOn' && ev.velocity > 0) {
        if (open[key]) {
          notes.push(finishPairedNote(open[key], ev.beat));
        }
        open[key] = ev;
      } else if (ev.type === 'noteOff' || (ev.type === 'noteOn' && ev.velocity === 0)) {
        if (open[key]) {
          notes.push(finishPairedNote(open[key], ev.beat));
          delete open[key];
        }
      }
    });
    Object.keys(open).forEach(function (key) {
      var ev = open[key];
      notes.push(finishPairedNote(ev, ev.beat + 1));
    });
    return sortNotes(notes.map(function (n) { return createNote(n); }));
  }
  function finishPairedNote(onEvent, offBeat) {
    return {
      pitch: onEvent.pitch,
      start: onEvent.beat,
      length: Math.max(1 / 64, offBeat - onEvent.beat),
      velocity: onEvent.velocity || 100
    };
  }

  /* ================= 匯入 / 匯出音符清單 ================= */

  /* 匯出為通用音符陣列（tick 單位），供 MIDI 模組轉檔 */
  function exportNoteList(project, opts) {
    opts = opts || {};
    var ppq = Math.max(24, Math.round(num(opts.ppq, TICKS_PER_BEAT)));
    return flattenNotes(project, opts).map(function (n) {
      return {
        trackIndex: n.trackIndex,
        trackName: n.trackName,
        channel: n.trackType === 'drum' ? 9 : (n.trackIndex % 16),
        pitch: n.pitch,
        velocity: n.velocity,
        startTick: Math.round(n.startBeat * ppq),
        durationTicks: Math.max(1, Math.round(n.lengthBeats * ppq)),
        startBeat: n.startBeat,
        lengthBeats: n.lengthBeats
      };
    });
  }
  /* 從通用音符陣列匯入：依 trackIndex 分軌、依小節切片段 */
  function importNoteList(project, noteList, opts) {
    requireProject(project);
    opts = opts || {};
    recordBefore(project, '匯入音符');
    var ppq = Math.max(24, Math.round(num(opts.ppq, TICKS_PER_BEAT)));
    var bpb = beatsPerBar(project.timeSig);
    var byTrack = {};
    (noteList || []).forEach(function (n) {
      var trackIndex = Math.max(0, Math.round(num(n.trackIndex, 0)));
      if (!byTrack[trackIndex]) byTrack[trackIndex] = [];
      var startBeat = isNum(n.startBeat) ? n.startBeat : num(n.startTick, 0) / ppq;
      var lengthBeats = isNum(n.lengthBeats) ? n.lengthBeats
        : Math.max(1 / 64, num(n.durationTicks, ppq) / ppq);
      byTrack[trackIndex].push({
        pitch: n.pitch, startBeat: startBeat, lengthBeats: lengthBeats,
        velocity: n.velocity, channel: n.channel, trackName: n.trackName
      });
    });
    var createdClips = [];
    Object.keys(byTrack).forEach(function (key) {
      var trackIndex = parseInt(key, 10);
      var notes = byTrack[key];
      var isDrum = notes.some(function (n) { return n.channel === 9; });
      var track = project.tracks[trackIndex];
      if (!track) {
        track = createTrack({
          name: notes[0].trackName || ('匯入軌道 ' + (trackIndex + 1)),
          type: isDrum ? 'drum' : 'midi',
          color: TRACK_COLORS[trackIndex % TRACK_COLORS.length]
        });
        project.tracks.push(track);
      }
      var maxEnd = Math.max.apply(null, notes.map(function (n) {
        return n.startBeat + n.lengthBeats;
      }).concat([bpb]));
      var clipLength = Math.ceil(maxEnd / bpb - EPS) * bpb;
      var clip = createClip({
        name: (notes[0].trackName || track.name) + '（匯入）',
        startBeat: 0,
        lengthBeats: clipLength,
        notes: notes.map(function (n) {
          return createNote({
            pitch: n.pitch, start: n.startBeat,
            length: n.lengthBeats, velocity: n.velocity
          });
        }),
        color: track.color
      });
      track.clips.push(clip);
      sortClips(track.clips);
      createdClips.push({ track: track, clip: clip });
    });
    touch(project);
    return createdClips;
  }

  /* ================= 專案摘要文字 ================= */

  function projectSummaryText(project) {
    var stats = projectStats(project);
    var lines = [];
    lines.push('專案：' + stats.name);
    lines.push('速度：' + stats.bpm + ' BPM　拍號：' +
      stats.timeSig[0] + '/' + stats.timeSig[1] +
      '　搖擺：' + Math.round(clamp01(project.swing) * 100) + '%');
    lines.push('長度：' + stats.barCount + ' 小節（' +
      roundTo(stats.durationBeats, 2) + ' 拍，約 ' + stats.durationText + '）');
    lines.push('軌道：' + stats.trackCount + '　片段：' + stats.clipCount +
      '　音符：' + stats.noteCount + '（含循環播放 ' + stats.playedNoteCount + '）');
    if (stats.minPitch !== null) {
      lines.push('音域：' + pitchName(stats.minPitch) + ' – ' + pitchName(stats.maxPitch));
    }
    var key = estimateKey(project);
    if (key) lines.push('估計調性：' + key.label);
    stats.perTrack.forEach(function (t) {
      lines.push('・' + t.name + '（' +
        (t.type === 'drum' ? '鼓組' : (t.type === 'audio' ? '音訊' : 'MIDI')) +
        '）：' + t.clipCount + ' 片段、' + t.noteCount + ' 音符');
    });
    var sections = arrangementSections(project);
    if (sections.length > 1 || (project.markers || []).length) {
      lines.push('段落：' + sections.map(function (s) {
        return s.name + '（' + formatBarBeat(project, s.startBeat) + '）';
      }).join('、'));
    }
    return lines.join('\n');
  }
  function trackSummaryText(project, trackId) {
    var t = requireTrack(project, trackId);
    var noteCount = 0;
    (t.clips || []).forEach(function (c) { noteCount += (c.notes || []).length; });
    var lines = [
      '軌道：' + t.name + '（' + t.type + '）',
      '樂器：' + (t.instrument.preset || t.instrument.kind),
      '音量：' + Math.round(t.volume * 100) + '%　聲像：' +
        (t.pan === 0 ? '中央' : (t.pan < 0 ? '左 ' : '右 ') + Math.round(Math.abs(t.pan) * 100) + '%'),
      '片段：' + t.clips.length + '　音符：' + noteCount,
      '效果器：' + (t.effects.length
        ? t.effects.map(function (e) { return e.type + (e.bypass ? '（旁通）' : ''); }).join('、')
        : '無'),
      '自動化：' + (automationParams(t).join('、') || '無')
    ];
    if (t.mute) lines.push('狀態：靜音');
    if (t.solo) lines.push('狀態：獨奏');
    if (t.armed) lines.push('狀態：錄音待命');
    return lines.join('\n');
  }

  /* ================= 對外 API ================= */

  var core = {
    /* 常數 */
    PROJECT_APP: PROJECT_APP,
    PROJECT_VERSION: PROJECT_VERSION,
    PROJECT_EXTENSION: PROJECT_EXTENSION,
    DEFAULT_PROJECT_DIR: DEFAULT_PROJECT_DIR,
    TICKS_PER_BEAT: TICKS_PER_BEAT,
    TRACK_TYPES: TRACK_TYPES.slice(),
    TRACK_COLORS: TRACK_COLORS.slice(),
    AUTOMATION_CURVES: AUTOMATION_CURVES.slice(),
    GRID_NAMES: GRID_NAMES.slice(),
    DRUM_PITCHES: deepClone(DRUM_PITCHES),
    SCALE_INTERVALS: deepClone(SCALE_INTERVALS),
    /* 工具 */
    genId: genId,
    deepClone: deepClone,
    deepEqual: deepEqual,
    clamp: clamp,
    seededRandom: seededRandom,
    /* 工廠 */
    createProject: createProject,
    createTrack: createTrack,
    createClip: createClip,
    createNote: createNote,
    createBus: createBus,
    createMarker: createMarker,
    createEffect: createEffect,
    defaultInstrument: defaultInstrument,
    listInstrumentPresets: listInstrumentPresets,
    listEffectTypes: listEffectTypes,
    newProjectFromTemplate: newProjectFromTemplate,
    listTemplates: listTemplates,
    /* 查詢 */
    getTrack: getTrack,
    getTrackIndex: getTrackIndex,
    getClip: getClip,
    getNote: getNote,
    locateClip: locateClip,
    locateNote: locateNote,
    allClips: allClips,
    clipsAtBeat: clipsAtBeat,
    clipsInRange: clipsInRange,
    projectEndBeat: projectEndBeat,
    clipEndBeat: clipEndBeat,
    clipPlayLength: clipPlayLength,
    isTrackAudible: isTrackAudible,
    audibleTracks: audibleTracks,
    armedTracks: armedTracks,
    findFreeSlot: findFreeSlot,
    clipCollisions: clipCollisions,
    /* 軌道 */
    addTrack: addTrack,
    removeTrack: removeTrack,
    duplicateTrack: duplicateTrack,
    reorderTrack: reorderTrack,
    moveTrackBy: moveTrackBy,
    renameTrack: renameTrack,
    setTrackProps: setTrackProps,
    setTrackInstrument: setTrackInstrument,
    setTrackSend: setTrackSend,
    addTrackEffect: addTrackEffect,
    removeTrackEffect: removeTrackEffect,
    moveTrackEffect: moveTrackEffect,
    setEffectBypass: setEffectBypass,
    setEffectParam: setEffectParam,
    clearSolo: clearSolo,
    soloExclusive: soloExclusive,
    armExclusive: armExclusive,
    addBus: addBus,
    removeBus: removeBus,
    setBusProps: setBusProps,
    setMasterProps: setMasterProps,
    /* 片段 */
    addClip: addClip,
    removeClip: removeClip,
    duplicateClip: duplicateClip,
    renameClip: renameClip,
    setClipProps: setClipProps,
    moveClip: moveClip,
    nudgeClip: nudgeClip,
    trimClip: trimClip,
    splitClip: splitClip,
    mergeClips: mergeClips,
    loopExtendClip: loopExtendClip,
    expandClipLoops: expandClipLoops,
    fillClipTo: fillClipTo,
    quantizeClip: quantizeClip,
    transposeClip: transposeClip,
    reverseClip: reverseClip,
    clearClipNotes: clearClipNotes,
    deleteClipsInRange: deleteClipsInRange,
    insertTime: insertTime,
    deleteTime: deleteTime,
    consolidateTrack: consolidateTrack,
    /* 音符 */
    addNote: addNote,
    addNotes: addNotes,
    removeNote: removeNote,
    removeNotes: removeNotes,
    selectNotes: selectNotes,
    moveNotes: moveNotes,
    setNoteProps: setNoteProps,
    resizeNotes: resizeNotes,
    transposeNotes: transposeNotes,
    quantizeNotes: quantizeNotes,
    scaleVelocity: scaleVelocity,
    velocityRamp: velocityRamp,
    humanizeNotes: humanizeNotes,
    legatoNotes: legatoNotes,
    staccatoNotes: staccatoNotes,
    splitNotesAt: splitNotesAt,
    chopNotes: chopNotes,
    glueNotes: glueNotes,
    invertNotes: invertNotes,
    retrogradeNotes: retrogradeNotes,
    scaleNoteTime: scaleNoteTime,
    augmentNotes: augmentNotes,
    diminishNotes: diminishNotes,
    repeatNotes: repeatNotes,
    removeOverlaps: removeOverlaps,
    muteNotes: muteNotes,
    snapPitchToScale: snapPitchToScale,
    scalePitchClasses: scalePitchClasses,
    quantizeNotesToScale: quantizeNotesToScale,
    /* 速度 / 時間 / 格線 */
    tempoAt: tempoAt,
    beatToSeconds: beatToSeconds,
    secondsToBeat: secondsToBeat,
    durationSeconds: durationSeconds,
    setBpm: setBpm,
    addTempoPoint: addTempoPoint,
    removeTempoPoint: removeTempoPoint,
    moveTempoPoint: moveTempoPoint,
    rampTempo: rampTempo,
    setTimeSignature: setTimeSignature,
    timeSigChanges: timeSigChanges,
    addTimeSigChange: addTimeSigChange,
    removeTimeSigChange: removeTimeSigChange,
    timeSigAt: timeSigAt,
    beatsPerBar: beatsPerBar,
    beatToBar: beatToBar,
    barToBeat: barToBeat,
    formatBarBeat: formatBarBeat,
    parseBarBeat: parseBarBeat,
    formatTime: formatTime,
    formatBeatTime: formatBeatTime,
    gridBeats: gridBeats,
    snapBeat: snapBeat,
    snapRange: snapRange,
    isOnGrid: isOnGrid,
    gridLinesInRange: gridLinesInRange,
    swingOffset: swingOffset,
    setSwing: setSwing,
    setMetronome: setMetronome,
    /* 自動化 */
    addAutomationPoint: addAutomationPoint,
    removeAutomationPoint: removeAutomationPoint,
    moveAutomationPoint: moveAutomationPoint,
    setAutomationCurve: setAutomationCurve,
    automationValueAt: automationValueAt,
    automationPointsInRange: automationPointsInRange,
    simplifyAutomation: simplifyAutomation,
    clearAutomation: clearAutomation,
    copyAutomationLane: copyAutomationLane,
    scaleAutomation: scaleAutomation,
    clearAutomationLane: clearAutomation,
    automationParams: automationParams,
    sampleAutomation: sampleAutomation,
    /* 標記 / 循環 / 段落 */
    addMarker: addMarker,
    removeMarker: removeMarker,
    renameMarker: renameMarker,
    moveMarker: moveMarker,
    markerAt: markerAt,
    nextMarker: nextMarker,
    prevMarker: prevMarker,
    setLoop: setLoop,
    setLoopEnabled: setLoopEnabled,
    loopLengthBeats: loopLengthBeats,
    wrapBeatInLoop: wrapBeatInLoop,
    arrangementSections: arrangementSections,
    sectionAtBeat: sectionAtBeat,
    duplicateSection: duplicateSection,
    /* 剪貼簿 / 選取 / 區域 */
    copyClipsToClipboard: copyClipsToClipboard,
    copyNotesToClipboard: copyNotesToClipboard,
    getClipboard: getClipboard,
    clearClipboard: clearClipboard,
    clipboardInfo: clipboardInfo,
    pasteClips: pasteClips,
    pasteNotes: pasteNotes,
    createSelection: createSelection,
    selectionSelectClips: selectionSelectClips,
    selectionToggleClip: selectionToggleClip,
    selectionSelectNotes: selectionSelectNotes,
    selectionToggleNote: selectionToggleNote,
    selectionSetRange: selectionSetRange,
    selectionClear: selectionClear,
    selectionIsEmpty: selectionIsEmpty,
    selectClipsInRange: selectClipsInRange,
    copyRegion: copyRegion,
    extractRegion: extractRegion,
    pasteRegion: pasteRegion,
    /* 復原 / 重做 */
    execute: execute,
    beginTransaction: beginTransaction,
    commitTransaction: commitTransaction,
    rollbackTransaction: rollbackTransaction,
    withoutHistory: withoutHistory,
    undo: undo,
    redo: redo,
    canUndo: canUndo,
    canRedo: canRedo,
    undoLabel: undoLabel,
    redoLabel: redoLabel,
    setHistoryLimit: setHistoryLimit,
    clearHistory: clearHistory,
    historyInfo: historyInfo,
    /* 序列化 */
    validateProject: validateProject,
    repairProject: repairProject,
    migrateProject: migrateProject,
    serialize: serialize,
    deserialize: deserialize,
    cloneProject: cloneProject,
    projectStats: projectStats,
    renameProject: renameProject,
    /* 排程 */
    eventsInRange: eventsInRange,
    nextEvents: nextEvents,
    metronomeEvents: metronomeEvents,
    countInEvents: countInEvents,
    activeNotesAt: activeNotesAt,
    flattenNotes: flattenNotes,
    /* 檔案 */
    fsAvailable: fsAvailable,
    ensureDawExtension: ensureDawExtension,
    projectFileName: projectFileName,
    saveProject: saveProject,
    loadProject: loadProject,
    listProjects: listProjects,
    deleteProjectFile: deleteProjectFile,
    projectFileInfo: projectFileInfo,
    /* 分析 */
    pitchName: pitchName,
    pitchClassHistogram: pitchClassHistogram,
    noteDensity: noteDensity,
    pitchRangeOfClip: pitchRangeOfClip,
    clipNoteStats: clipNoteStats,
    identifyChord: identifyChord,
    chordAtBeat: chordAtBeat,
    estimateKey: estimateKey,
    searchNotes: searchNotes,
    diffProjects: diffProjects,
    /* 全專案變換 */
    transposeProject: transposeProject,
    quantizeProject: quantizeProject,
    scaleProjectTime: scaleProjectTime,
    removeEmptyClips: removeEmptyClips,
    removeEmptyTracks: removeEmptyTracks,
    /* 圖案產生 */
    drumPatternNotes: drumPatternNotes,
    createDrumPatternClip: createDrumPatternClip,
    listDrumPatterns: listDrumPatterns,
    builtinDrumPattern: builtinDrumPattern,
    arpeggioNotes: arpeggioNotes,
    chordProgressionNotes: chordProgressionNotes,
    euclideanPattern: euclideanPattern,
    euclideanNotes: euclideanNotes,
    /* 錄音 / 匯入匯出 */
    recordNotes: recordNotes,
    pairNoteEvents: pairNoteEvents,
    exportNoteList: exportNoteList,
    importNoteList: importNoteList,
    projectSummaryText: projectSummaryText,
    trackSummaryText: trackSummaryText
  };

  KOS.daw.core = core;
  /* 便利入口（不覆蓋其他模組已定義者） */
  if (!KOS.daw.createProject) KOS.daw.createProject = createProject;
  if (!KOS.daw.serialize) KOS.daw.serialize = serialize;
  if (!KOS.daw.deserialize) KOS.daw.deserialize = deserialize;
})();
