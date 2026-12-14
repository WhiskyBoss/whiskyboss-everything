/* WhiskyBoss Studio — DAW 使用者介面（js/daw-ui.js）
   完整數位音樂工作站介面：傳輸列、編曲時間軸、鋼琴捲簾、步進音序、
   混音器、樂器/效果檢查器、自動化、樂理工具、視覺化與專案檔案。
   其他 DAW 模組（KOS.daw.{theory,core,synth,drums,sampler,effects,
   mixer,exporter,presets,sequencer}）皆為可選：逐一 feature-detect，
   缺席時使用內建的最小合成器 / 鼓組 / 樂理 / 匯出實作，應用仍可開啟。
   零外部相依、zh-TW 介面。無 DOM 時僅定義 KOS.daw.ui 輔助函式。 */
var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.daw = KOS.daw || {};

(function () {
  'use strict';

  /* ================================================================ */
  /* 基礎常數與純函式輔助                                              */
  /* ================================================================ */

  var PPQ = 480;                 /* 每四分音符 tick 數 */
  var MUSIC_DIR = '/home/user/Music';
  var TRACK_COLORS = [
    '#14b8a6', '#f59e0b', '#60a5fa', '#a78bfa', '#f472b6',
    '#34d399', '#f87171', '#facc15', '#38bdf8', '#fb923c',
    '#e879f9', '#4ade80', '#fda4af', '#93c5fd', '#fde68a', '#5eead4'
  ];
  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var NOTE_NAMES_TW = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];
  var BLACK_KEYS = { 1: 1, 3: 1, 6: 1, 8: 1, 10: 1 };

  function clamp(v, lo, hi) { v = +v; if (!isFinite(v)) v = lo; return v < lo ? lo : (v > hi ? hi : v); }
  function clamp01(v) { return clamp(v, 0, 1); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function pad2(n) { n = Math.floor(Math.abs(n)); return (n < 10 ? '0' : '') + n; }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  var uidCounter = 0;
  function uid(prefix) {
    uidCounter += 1;
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' +
      uidCounter.toString(36) + '-' + Math.floor(Math.random() * 1679616).toString(36);
  }
  function deepClone(obj) {
    if (obj == null || typeof obj !== 'object') return obj;
    try { return JSON.parse(JSON.stringify(obj)); } catch (e) { return obj; }
  }
  function midiToFreq(midi) { return 440 * Math.pow(2, (midi - 69) / 12); }
  function freqToMidi(freq) { return 69 + 12 * Math.log(freq / 440) / Math.LN2; }
  function noteName(midi) {
    midi = Math.round(midi);
    return NOTE_NAMES[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
  }
  function noteNameTw(midi) {
    midi = Math.round(midi);
    return NOTE_NAMES_TW[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
  }
  function pitchClass(midi) { return ((Math.round(midi) % 12) + 12) % 12; }
  function isBlackKey(midi) { return !!BLACK_KEYS[pitchClass(midi)]; }
  function velToGain(vel) { var v = clamp(vel, 1, 127) / 127; return v * v; }
  function gainToDb(g) { return g <= 0.0001 ? -Infinity : 20 * Math.log(g) / Math.LN10; }
  function dbToGain(db) { return Math.pow(10, db / 20); }
  function fmtDb(g) {
    var db = gainToDb(g);
    if (!isFinite(db)) return '-∞ dB';
    return (db > 0 ? '+' : '') + db.toFixed(1) + ' dB';
  }
  function fmtPan(pan) {
    pan = clamp(pan, -1, 1);
    if (Math.abs(pan) < 0.02) return '中央';
    return (pan < 0 ? 'L' : 'R') + Math.round(Math.abs(pan) * 100);
  }
  function fmtSeconds(sec) {
    sec = Math.max(0, sec || 0);
    var m = Math.floor(sec / 60);
    var s = sec - m * 60;
    return m + ':' + pad2(Math.floor(s)) + '.' + Math.floor((s % 1) * 10);
  }
  function ticksPerBeat(project) {
    var den = (project && project.timeSig && project.timeSig[1]) || 4;
    return PPQ * 4 / den;
  }
  function ticksPerBar(project) {
    var num = (project && project.timeSig && project.timeSig[0]) || 4;
    return ticksPerBeat(project) * num;
  }
  function tickToSeconds(tick, bpm) { return tick / PPQ * 60 / clamp(bpm || 120, 20, 400); }
  function secondsToTick(sec, bpm) { return sec * clamp(bpm || 120, 20, 400) / 60 * PPQ; }
  function formatPosition(tick, project) {
    var tpb = ticksPerBeat(project);
    var beatsPerBar = (project && project.timeSig && project.timeSig[0]) || 4;
    tick = Math.max(0, tick || 0);
    var bar = Math.floor(tick / (tpb * beatsPerBar));
    var beat = Math.floor((tick - bar * tpb * beatsPerBar) / tpb);
    var sub = Math.floor(tick - bar * tpb * beatsPerBar - beat * tpb);
    return (bar + 1) + '.' + (beat + 1) + '.' + String(sub).padStart(3, '0');
  }
  function snapTick(tick, grid) {
    if (!grid || grid <= 0) return Math.round(tick);
    return Math.round(tick / grid) * grid;
  }
  function quantizeTick(tick, grid, strength) {
    var target = snapTick(tick, grid);
    return Math.round(lerp(tick, target, clamp01(strength == null ? 1 : strength)));
  }
  /* swing：奇數十六分音符往後推，amount 0..0.75 */
  function applySwing(tick, swing) {
    if (!swing) return tick;
    var sixteenth = PPQ / 4;
    var idx = Math.round(tick / sixteenth);
    if (Math.abs(tick - idx * sixteenth) > 2) return tick;
    if (idx % 2 === 1) return tick + swing * sixteenth;
    return tick;
  }
  function euclidean(steps, pulses, rotation) {
    steps = Math.max(1, Math.floor(steps || 16));
    pulses = clamp(Math.floor(pulses || 0), 0, steps);
    var out = new Array(steps).fill(0);
    if (pulses === 0) return out;
    var bucket = 0;
    for (var i = 0; i < steps; i++) {
      bucket += pulses;
      if (bucket >= steps) { bucket -= steps; out[i] = 1; }
    }
    var rot = ((Math.floor(rotation || 0) % steps) + steps) % steps;
    if (rot) out = out.slice(steps - rot).concat(out.slice(0, steps - rot));
    return out;
  }
  function seededRandom(seed) {
    var s = (seed >>> 0) || 1;
    return function () {
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
      return s / 4294967296;
    };
  }

  /* ================================================================ */
  /* 內建樂理（KOS.daw.theory 缺席時的後備，亦供 UI 統一介面）          */
  /* ================================================================ */

  var SCALES = [
    { id: 'major', name: '大調（伊奧尼亞）', intervals: [0, 2, 4, 5, 7, 9, 11] },
    { id: 'minor', name: '自然小調（愛奧利亞）', intervals: [0, 2, 3, 5, 7, 8, 10] },
    { id: 'harmonic-minor', name: '和聲小調', intervals: [0, 2, 3, 5, 7, 8, 11] },
    { id: 'melodic-minor', name: '旋律小調', intervals: [0, 2, 3, 5, 7, 9, 11] },
    { id: 'dorian', name: '多利安調式', intervals: [0, 2, 3, 5, 7, 9, 10] },
    { id: 'phrygian', name: '弗里吉安調式', intervals: [0, 1, 3, 5, 7, 8, 10] },
    { id: 'lydian', name: '利地安調式', intervals: [0, 2, 4, 6, 7, 9, 11] },
    { id: 'mixolydian', name: '混合利地安調式', intervals: [0, 2, 4, 5, 7, 9, 10] },
    { id: 'locrian', name: '洛克里安調式', intervals: [0, 1, 3, 5, 6, 8, 10] },
    { id: 'major-pent', name: '大調五聲音階', intervals: [0, 2, 4, 7, 9] },
    { id: 'minor-pent', name: '小調五聲音階', intervals: [0, 3, 5, 7, 10] },
    { id: 'blues', name: '藍調音階', intervals: [0, 3, 5, 6, 7, 10] },
    { id: 'whole-tone', name: '全音音階', intervals: [0, 2, 4, 6, 8, 10] },
    { id: 'diminished', name: '減音階（全-半）', intervals: [0, 2, 3, 5, 6, 8, 9, 11] },
    { id: 'hirajoshi', name: '平調子（日式）', intervals: [0, 2, 3, 7, 8] },
    { id: 'in-sen', name: '陰旋（日式）', intervals: [0, 1, 5, 7, 10] },
    { id: 'chromatic', name: '半音階（全部）', intervals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] }
  ];
  var CHORD_TYPES = [
    { id: 'maj', name: '大三和弦', suffix: '', intervals: [0, 4, 7] },
    { id: 'min', name: '小三和弦', suffix: 'm', intervals: [0, 3, 7] },
    { id: 'dim', name: '減三和弦', suffix: 'dim', intervals: [0, 3, 6] },
    { id: 'aug', name: '增三和弦', suffix: 'aug', intervals: [0, 4, 8] },
    { id: 'sus2', name: '掛二和弦', suffix: 'sus2', intervals: [0, 2, 7] },
    { id: 'sus4', name: '掛四和弦', suffix: 'sus4', intervals: [0, 5, 7] },
    { id: 'maj7', name: '大七和弦', suffix: 'maj7', intervals: [0, 4, 7, 11] },
    { id: 'min7', name: '小七和弦', suffix: 'm7', intervals: [0, 3, 7, 10] },
    { id: 'dom7', name: '屬七和弦', suffix: '7', intervals: [0, 4, 7, 10] },
    { id: 'm7b5', name: '半減七和弦', suffix: 'm7♭5', intervals: [0, 3, 6, 10] },
    { id: 'dim7', name: '減七和弦', suffix: 'dim7', intervals: [0, 3, 6, 9] },
    { id: 'minmaj7', name: '小大七和弦', suffix: 'mMaj7', intervals: [0, 3, 7, 11] },
    { id: 'add9', name: '加九和弦', suffix: 'add9', intervals: [0, 4, 7, 14] },
    { id: 'maj9', name: '大九和弦', suffix: 'maj9', intervals: [0, 4, 7, 11, 14] },
    { id: 'min9', name: '小九和弦', suffix: 'm9', intervals: [0, 3, 7, 10, 14] },
    { id: 'dom9', name: '屬九和弦', suffix: '9', intervals: [0, 4, 7, 10, 14] },
    { id: 'six', name: '六和弦', suffix: '6', intervals: [0, 4, 7, 9] },
    { id: 'min6', name: '小六和弦', suffix: 'm6', intervals: [0, 3, 7, 9] },
    { id: 'power', name: '強力和弦', suffix: '5', intervals: [0, 7, 12] }
  ];
  var PROGRESSIONS = [
    { name: '流行萬用（I–V–vi–IV）', degrees: [0, 4, 5, 3], mode: 'major' },
    { name: '抒情（vi–IV–I–V）', degrees: [5, 3, 0, 4], mode: 'major' },
    { name: '卡農進行（I–V–vi–iii–IV–I–IV–V）', degrees: [0, 4, 5, 2, 3, 0, 3, 4], mode: 'major' },
    { name: '五〇年代（I–vi–IV–V）', degrees: [0, 5, 3, 4], mode: 'major' },
    { name: '爵士 ii–V–I', degrees: [1, 4, 0, 0], mode: 'major' },
    { name: '安達盧西亞（i–VII–VI–V）', degrees: [0, 6, 5, 4], mode: 'minor' },
    { name: '小調流行（i–VI–III–VII）', degrees: [0, 5, 2, 6], mode: 'minor' },
    { name: '史詩（i–iv–VI–V）', degrees: [0, 3, 5, 4], mode: 'minor' },
    { name: '藍調十二小節', degrees: [0, 0, 0, 0, 3, 3, 0, 0, 4, 3, 0, 4], mode: 'major' },
    { name: '夢幻（I–iii–IV–iv）', degrees: [0, 2, 3, 3], mode: 'major' },
    { name: '搖滾（I–♭VII–IV–I）', degrees: [0, 6, 3, 0], mode: 'major' },
    { name: ' lo-fi（ii–V–I–vi）', degrees: [1, 4, 0, 5], mode: 'major' }
  ];
  var CIRCLE_OF_FIFTHS = [0, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10, 5];
  var KEY_SIGNATURES = {
    0: '無升降', 7: '1♯', 2: '2♯', 9: '3♯', 4: '4♯', 11: '5♯', 6: '6♯',
    1: '5♭', 8: '4♭', 3: '3♭', 10: '2♭', 5: '1♭'
  };

  function scaleById(id) {
    for (var i = 0; i < SCALES.length; i++) if (SCALES[i].id === id) return SCALES[i];
    return SCALES[0];
  }
  function chordTypeById(id) {
    for (var i = 0; i < CHORD_TYPES.length; i++) if (CHORD_TYPES[i].id === id) return CHORD_TYPES[i];
    return CHORD_TYPES[0];
  }
  function scalePitchClasses(rootPc, scaleId) {
    var ext = dawModule('theory');
    if (ext && typeof ext.scaleNotes === 'function') {
      try {
        var notes = ext.scaleNotes(rootPc, scaleId);
        if (Array.isArray(notes) && notes.length) {
          return notes.map(function (n) { return pitchClass(isNum(n) ? n : (n && n.midi)); });
        }
      } catch (e) { /* 落回內建 */ }
    }
    return scaleById(scaleId).intervals.map(function (iv) { return (rootPc + iv) % 12; });
  }
  function inScale(midi, rootPc, scaleId) {
    return scalePitchClasses(rootPc, scaleId).indexOf(pitchClass(midi)) >= 0;
  }
  function snapToScale(midi, rootPc, scaleId) {
    if (inScale(midi, rootPc, scaleId)) return midi;
    for (var d = 1; d <= 6; d++) {
      if (inScale(midi + d, rootPc, scaleId)) return midi + d;
      if (inScale(midi - d, rootPc, scaleId)) return midi - d;
    }
    return midi;
  }
  function chordNotes(rootMidi, chordId, inversion, octaveSpread) {
    var ext = dawModule('theory');
    if (ext && typeof ext.chordNotes === 'function') {
      try {
        var got = ext.chordNotes(rootMidi, chordId);
        if (Array.isArray(got) && got.length) {
          return applyInversion(got.map(function (n) { return isNum(n) ? n : n.midi; }), inversion, octaveSpread);
        }
      } catch (e) { /* 落回內建 */ }
    }
    var type = chordTypeById(chordId);
    var notes = type.intervals.map(function (iv) { return rootMidi + iv; });
    return applyInversion(notes, inversion, octaveSpread);
  }
  function applyInversion(notes, inversion, octaveSpread) {
    var out = notes.slice().sort(function (a, b) { return a - b; });
    var inv = clamp(Math.floor(inversion || 0), 0, Math.max(0, out.length - 1));
    for (var i = 0; i < inv; i++) out[i] += 12;
    out.sort(function (a, b) { return a - b; });
    if (octaveSpread && out.length > 2) out[out.length - 1] += 12;
    return out;
  }
  function chordName(rootPc, chordId) {
    return NOTE_NAMES[pitchClass(rootPc)] + chordTypeById(chordId).suffix;
  }
  /* 由音階級數推導順階和弦（三和弦品質依音程判定） */
  function diatonicChords(rootPc, scaleId) {
    var scale = scaleById(scaleId);
    var ivs = scale.intervals;
    var roman = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
    return ivs.map(function (iv, degree) {
      var root = (rootPc + iv) % 12;
      var third = ivs[(degree + 2) % ivs.length] + (degree + 2 >= ivs.length ? 12 : 0) - iv;
      var fifth = ivs[(degree + 4) % ivs.length] + (degree + 4 >= ivs.length ? 12 : 0) - iv;
      var typeId = 'maj';
      if (third === 3 && fifth === 7) typeId = 'min';
      else if (third === 3 && fifth === 6) typeId = 'dim';
      else if (third === 4 && fifth === 8) typeId = 'aug';
      else if (third !== 4) typeId = 'sus4';
      var label = roman[degree] || String(degree + 1);
      if (typeId === 'min') label = label.toLowerCase();
      if (typeId === 'dim') label += '°';
      if (typeId === 'aug') label += '+';
      return {
        degree: degree, rootPc: root, typeId: typeId, roman: label,
        name: chordName(root, typeId)
      };
    });
  }
  function progressionChords(rootPc, prog) {
    var scaleId = prog.mode === 'minor' ? 'minor' : 'major';
    var dia = diatonicChords(rootPc, scaleId);
    return prog.degrees.map(function (deg) {
      var c = dia[deg % dia.length];
      /* 藍調/搖滾的 ♭VII 等級數在自然音階外時以屬七近似 */
      return { rootPc: c.rootPc, typeId: c.typeId, name: c.name, roman: c.roman };
    });
  }

  /* ================================================================ */
  /* 模組偵測與樂器 / 效果目錄（後備）                                  */
  /* ================================================================ */

  function dawModule(name) {
    try { return (KOS.daw && KOS.daw[name]) || null; } catch (e) { return null; }
  }
  function moduleStatus() {
    var names = ['theory', 'core', 'synth', 'drums', 'sampler', 'effects',
      'mixer', 'exporter', 'presets', 'sequencer'];
    var out = {};
    names.forEach(function (n) { out[n] = !!dawModule(n); });
    return out;
  }

  var INSTRUMENTS = [
    { id: 'piano', name: '🎹 平台鋼琴', wave: 'triangle', category: '鍵盤' },
    { id: 'epiano', name: '🎹 電鋼琴', wave: 'sine', category: '鍵盤' },
    { id: 'organ', name: '🎹 風琴', wave: 'square', category: '鍵盤' },
    { id: 'synth-lead', name: '🎛 合成主音', wave: 'sawtooth', category: '合成' },
    { id: 'synth-pad', name: '🎛 合成鋪底', wave: 'sawtooth', category: '合成' },
    { id: 'synth-bass', name: '🎛 合成貝斯', wave: 'sawtooth', category: '合成' },
    { id: 'pluck', name: '🎸 撥弦', wave: 'triangle', category: '弦樂' },
    { id: 'strings', name: '🎻 弦樂群', wave: 'sawtooth', category: '弦樂' },
    { id: 'brass', name: '🎺 銅管', wave: 'sawtooth', category: '管樂' },
    { id: 'flute', name: '🪈 長笛', wave: 'sine', category: '管樂' },
    { id: 'bell', name: '🔔 鐘聲', wave: 'sine', category: '打擊' },
    { id: 'marimba', name: '🎵 馬林巴', wave: 'sine', category: '打擊' },
    { id: 'chip', name: '👾 8-bit 方波', wave: 'square', category: '合成' },
    { id: 'drums', name: '🥁 鼓組', wave: null, category: '鼓組' }
  ];
  function instrumentById(id) {
    for (var i = 0; i < INSTRUMENTS.length; i++) if (INSTRUMENTS[i].id === id) return INSTRUMENTS[i];
    return INSTRUMENTS[0];
  }
  /* 後備參數 schema：外部 synth.PARAMS 存在時優先採用 */
  var FALLBACK_PARAMS = [
    { key: 'attack', label: '起音 Attack', min: 0.001, max: 2, step: 0.001, def: 0.01, unit: 's', log: true },
    { key: 'decay', label: '衰減 Decay', min: 0.01, max: 4, step: 0.01, def: 0.35, unit: 's', log: true },
    { key: 'sustain', label: '延音 Sustain', min: 0, max: 1, step: 0.01, def: 0.55, unit: '' },
    { key: 'release', label: '釋音 Release', min: 0.01, max: 4, step: 0.01, def: 0.3, unit: 's', log: true },
    { key: 'cutoff', label: '濾波截止 Cutoff', min: 80, max: 16000, step: 10, def: 6500, unit: 'Hz', log: true },
    { key: 'resonance', label: '共振 Resonance', min: 0.1, max: 18, step: 0.1, def: 0.9, unit: 'Q', log: true },
    { key: 'detune', label: '失諧 Detune', min: -100, max: 100, step: 1, def: 0, unit: 'cent' },
    { key: 'vibrato', label: '顫音 Vibrato', min: 0, max: 1, step: 0.01, def: 0.12, unit: '' },
    { key: 'glide', label: '滑音 Glide', min: 0, max: 0.5, step: 0.005, def: 0, unit: 's' },
    { key: 'brightness', label: '亮度 Brightness', min: 0, max: 1, step: 0.01, def: 0.6, unit: '' }
  ];
  var EFFECT_TYPES = [
    { id: 'eq', name: '等化器 EQ', params: [
      { key: 'low', label: '低頻', min: -15, max: 15, step: 0.5, def: 0, unit: 'dB' },
      { key: 'mid', label: '中頻', min: -15, max: 15, step: 0.5, def: 0, unit: 'dB' },
      { key: 'high', label: '高頻', min: -15, max: 15, step: 0.5, def: 0, unit: 'dB' },
      { key: 'midFreq', label: '中頻頻率', min: 200, max: 6000, step: 10, def: 1000, unit: 'Hz', log: true }
    ] },
    { id: 'delay', name: '延遲 Delay', params: [
      { key: 'time', label: '時間', min: 0.02, max: 1.2, step: 0.01, def: 0.28, unit: 's' },
      { key: 'feedback', label: '回授', min: 0, max: 0.85, step: 0.01, def: 0.35, unit: '' },
      { key: 'mix', label: '混合', min: 0, max: 1, step: 0.01, def: 0.25, unit: '' }
    ] },
    { id: 'reverb', name: '殘響 Reverb', params: [
      { key: 'size', label: '空間大小', min: 0.2, max: 6, step: 0.1, def: 2.2, unit: 's' },
      { key: 'damping', label: '阻尼', min: 0, max: 1, step: 0.01, def: 0.4, unit: '' },
      { key: 'mix', label: '混合', min: 0, max: 1, step: 0.01, def: 0.3, unit: '' }
    ] },
    { id: 'chorus', name: '合唱 Chorus', params: [
      { key: 'rate', label: '速率', min: 0.1, max: 8, step: 0.1, def: 1.4, unit: 'Hz' },
      { key: 'depth', label: '深度', min: 0, max: 1, step: 0.01, def: 0.45, unit: '' },
      { key: 'mix', label: '混合', min: 0, max: 1, step: 0.01, def: 0.4, unit: '' }
    ] },
    { id: 'distortion', name: '破音 Distortion', params: [
      { key: 'drive', label: '驅動', min: 0, max: 100, step: 1, def: 28, unit: '' },
      { key: 'tone', label: '音色', min: 0, max: 1, step: 0.01, def: 0.55, unit: '' },
      { key: 'mix', label: '混合', min: 0, max: 1, step: 0.01, def: 0.7, unit: '' }
    ] },
    { id: 'compressor', name: '壓縮 Compressor', params: [
      { key: 'threshold', label: '門檻', min: -48, max: 0, step: 1, def: -18, unit: 'dB' },
      { key: 'ratio', label: '比率', min: 1, max: 20, step: 0.5, def: 4, unit: ':1' },
      { key: 'attack', label: '起音', min: 0.001, max: 0.3, step: 0.001, def: 0.01, unit: 's' },
      { key: 'release', label: '釋音', min: 0.02, max: 1, step: 0.01, def: 0.24, unit: 's' }
    ] },
    { id: 'filter', name: '濾波 Filter', params: [
      { key: 'cutoff', label: '截止頻率', min: 60, max: 16000, step: 10, def: 3200, unit: 'Hz', log: true },
      { key: 'resonance', label: '共振', min: 0.1, max: 20, step: 0.1, def: 1.2, unit: 'Q', log: true },
      { key: 'lfoRate', label: 'LFO 速率', min: 0, max: 12, step: 0.1, def: 0, unit: 'Hz' },
      { key: 'lfoDepth', label: 'LFO 深度', min: 0, max: 1, step: 0.01, def: 0.3, unit: '' }
    ] },
    { id: 'tremolo', name: '顫音 Tremolo', params: [
      { key: 'rate', label: '速率', min: 0.5, max: 16, step: 0.1, def: 5, unit: 'Hz' },
      { key: 'depth', label: '深度', min: 0, max: 1, step: 0.01, def: 0.5, unit: '' }
    ] },
    { id: 'bitcrush', name: '位元破壞 Bitcrush', params: [
      { key: 'bits', label: '位元數', min: 2, max: 16, step: 1, def: 8, unit: 'bit' },
      { key: 'mix', label: '混合', min: 0, max: 1, step: 0.01, def: 0.6, unit: '' }
    ] }
  ];
  function effectTypeById(id) {
    for (var i = 0; i < EFFECT_TYPES.length; i++) if (EFFECT_TYPES[i].id === id) return EFFECT_TYPES[i];
    return null;
  }
  function defaultParams(schema) {
    var out = {};
    (schema || []).forEach(function (p) { out[p.key] = p.def; });
    return out;
  }
  function paramSchemaFor(track) {
    var synth = dawModule('synth');
    if (synth && synth.PARAMS) {
      var schema = null;
      if (Array.isArray(synth.PARAMS)) schema = synth.PARAMS;
      else if (track && Array.isArray(synth.PARAMS[track.instrument])) schema = synth.PARAMS[track.instrument];
      else if (Array.isArray(synth.PARAMS.default)) schema = synth.PARAMS.default;
      if (schema && schema.length) return normalizeSchema(schema);
    }
    return FALLBACK_PARAMS;
  }
  function normalizeSchema(schema) {
    return schema.filter(function (p) { return p && (p.key || p.id || p.name); }).map(function (p) {
      return {
        key: p.key || p.id || p.name,
        label: p.label || p.name || p.key || p.id,
        min: isNum(p.min) ? p.min : 0,
        max: isNum(p.max) ? p.max : 1,
        step: isNum(p.step) ? p.step : 0.01,
        def: isNum(p.def) ? p.def : (isNum(p.default) ? p.default : (isNum(p.value) ? p.value : 0)),
        unit: p.unit || '',
        log: !!p.log
      };
    });
  }
  function effectSchemaFor(typeId) {
    var fx = dawModule('effects');
    if (fx && fx.PARAMS && Array.isArray(fx.PARAMS[typeId])) return normalizeSchema(fx.PARAMS[typeId]);
    var t = effectTypeById(typeId);
    return t ? t.params : [];
  }
  function availableEffectTypes() {
    var fx = dawModule('effects');
    if (fx) {
      var list = fx.TYPES || fx.EFFECTS || fx.types;
      if (Array.isArray(list) && list.length) {
        return list.map(function (t) {
          if (typeof t === 'string') {
            var known = effectTypeById(t);
            return { id: t, name: known ? known.name : t };
          }
          return { id: t.id || t.type, name: t.name || t.label || t.id || t.type };
        }).filter(function (t) { return t.id; });
      }
    }
    return EFFECT_TYPES.map(function (t) { return { id: t.id, name: t.name }; });
  }

  /* 後備預設音色（presets 模組缺席時） */
  var FALLBACK_PRESETS = [
    { id: 'fp-grand', name: '音樂廳平台琴', category: '鍵盤', instrument: 'piano', params: { attack: 0.004, decay: 1.4, sustain: 0.25, release: 0.5, cutoff: 7200, resonance: 0.7, brightness: 0.65 } },
    { id: 'fp-felt', name: '毛氈鋼琴', category: '鍵盤', instrument: 'piano', params: { attack: 0.012, decay: 1.1, sustain: 0.2, release: 0.4, cutoff: 2400, resonance: 0.5, brightness: 0.3 } },
    { id: 'fp-rhodes', name: 'Rhodes 電鋼琴', category: '鍵盤', instrument: 'epiano', params: { attack: 0.003, decay: 1.8, sustain: 0.35, release: 0.6, cutoff: 4200, vibrato: 0.18, brightness: 0.5 } },
    { id: 'fp-organ', name: '教堂風琴', category: '鍵盤', instrument: 'organ', params: { attack: 0.03, decay: 0.4, sustain: 0.95, release: 0.35, cutoff: 5200, brightness: 0.55 } },
    { id: 'fp-lead', name: '鋸齒主音', category: '合成', instrument: 'synth-lead', params: { attack: 0.01, decay: 0.3, sustain: 0.7, release: 0.25, cutoff: 5200, resonance: 3.5, vibrato: 0.25, glide: 0.04 } },
    { id: 'fp-pad', name: '暖色鋪底', category: '合成', instrument: 'synth-pad', params: { attack: 0.7, decay: 1.2, sustain: 0.8, release: 1.6, cutoff: 2600, resonance: 0.8, detune: 7 } },
    { id: 'fp-bass', name: '深沉貝斯', category: '合成', instrument: 'synth-bass', params: { attack: 0.006, decay: 0.5, sustain: 0.65, release: 0.2, cutoff: 900, resonance: 4 } },
    { id: 'fp-acid', name: 'Acid 貝斯', category: '合成', instrument: 'synth-bass', params: { attack: 0.004, decay: 0.28, sustain: 0.4, release: 0.15, cutoff: 1400, resonance: 11, glide: 0.06 } },
    { id: 'fp-pluck', name: '尼龍撥弦', category: '弦樂', instrument: 'pluck', params: { attack: 0.002, decay: 0.7, sustain: 0.08, release: 0.3, cutoff: 3800, brightness: 0.45 } },
    { id: 'fp-strings', name: '電影弦樂', category: '弦樂', instrument: 'strings', params: { attack: 0.35, decay: 0.8, sustain: 0.85, release: 0.9, cutoff: 3400, vibrato: 0.3, detune: 5 } },
    { id: 'fp-brass', name: '明亮銅管', category: '管樂', instrument: 'brass', params: { attack: 0.06, decay: 0.4, sustain: 0.8, release: 0.3, cutoff: 3000, resonance: 1.4 } },
    { id: 'fp-flute', name: '氣音長笛', category: '管樂', instrument: 'flute', params: { attack: 0.08, decay: 0.5, sustain: 0.85, release: 0.35, cutoff: 2600, vibrato: 0.4 } },
    { id: 'fp-bell', name: '玻璃鐘', category: '打擊', instrument: 'bell', params: { attack: 0.002, decay: 2.4, sustain: 0.02, release: 1.2, cutoff: 9000, brightness: 0.85 } },
    { id: 'fp-marimba', name: '木琴馬林巴', category: '打擊', instrument: 'marimba', params: { attack: 0.002, decay: 0.55, sustain: 0.03, release: 0.25, cutoff: 3200 } },
    { id: 'fp-chip', name: '紅白機方波', category: '合成', instrument: 'chip', params: { attack: 0.002, decay: 0.25, sustain: 0.6, release: 0.08, cutoff: 8000, vibrato: 0.05 } },
    { id: 'fp-kit', name: '標準鼓組', category: '鼓組', instrument: 'drums', params: {} }
  ];
  function listPresets() {
    var ext = dawModule('presets');
    if (ext) {
      var raw = null;
      try {
        if (typeof ext.list === 'function') raw = ext.list();
        else if (Array.isArray(ext.PRESETS)) raw = ext.PRESETS;
        else if (Array.isArray(ext.all)) raw = ext.all;
      } catch (e) { raw = null; }
      if (Array.isArray(raw) && raw.length) {
        return raw.map(function (p, i) {
          return {
            id: p.id || ('ext-' + i),
            name: p.name || p.label || ('預設 ' + (i + 1)),
            category: p.category || p.cat || '其他',
            instrument: p.instrument || p.synth || p.type || 'piano',
            params: p.params || p.values || {},
            external: p
          };
        });
      }
    }
    return FALLBACK_PRESETS;
  }

  /* 鼓聲部定義：MIDI 音高對應 GM 鼓組 */
  var DRUM_VOICES = [
    { id: 'kick', name: '大鼓 Kick', icon: '🦶', midi: 36, color: '#f87171' },
    { id: 'snare', name: '小鼓 Snare', icon: '🥁', midi: 38, color: '#fbbf24' },
    { id: 'clap', name: '拍手 Clap', icon: '👏', midi: 39, color: '#f472b6' },
    { id: 'hat-closed', name: '閉合踩鈸', icon: '🎩', midi: 42, color: '#38bdf8' },
    { id: 'hat-open', name: '開放踩鈸', icon: '💿', midi: 46, color: '#60a5fa' },
    { id: 'tom-low', name: '低音通鼓', icon: '🪘', midi: 45, color: '#a78bfa' },
    { id: 'tom-mid', name: '中音通鼓', icon: '🪘', midi: 47, color: '#c084fc' },
    { id: 'tom-high', name: '高音通鼓', icon: '🪘', midi: 50, color: '#e879f9' },
    { id: 'crash', name: '碎音鈸 Crash', icon: '💥', midi: 49, color: '#facc15' },
    { id: 'ride', name: '叮叮鈸 Ride', icon:  '🔔', midi: 51, color: '#5eead4' },
    { id: 'shaker', name: '沙鈴 Shaker', icon: '🧂', midi: 70, color: '#4ade80' },
    { id: 'cowbell', name: '牛鈴 Cowbell', icon: '🐄', midi: 56, color: '#fb923c' }
  ];
  function drumVoiceByMidi(midi) {
    for (var i = 0; i < DRUM_VOICES.length; i++) if (DRUM_VOICES[i].midi === midi) return DRUM_VOICES[i];
    return null;
  }
  /* 風格鼓型（16 步，1 = 觸發） */
  var DRUM_PATTERNS = [
    { id: 'pop', name: '流行 Pop', steps: 16, rows: {
      kick: '1000100010001000', snare: '0000100000001000',
      'hat-closed': '1010101010101010', 'hat-open': '0000000000000010' } },
    { id: 'rock', name: '搖滾 Rock', steps: 16, rows: {
      kick: '1000001010000000', snare: '0000100000001000',
      'hat-closed': '1111111111111111', crash: '1000000000000000' } },
    { id: 'funk', name: '放克 Funk', steps: 16, rows: {
      kick: '1001001000100000', snare: '0000100001001000',
      'hat-closed': '1110111011101110', 'hat-open': '0000001000000010' } },
    { id: 'hiphop', name: '嘻哈 Hip-Hop', steps: 16, rows: {
      kick: '1000000010100000', snare: '0000100000001000',
      'hat-closed': '1011101110111011' } },
    { id: 'house', name: '浩室 House', steps: 16, rows: {
      kick: '1000100010001000', clap: '0000100000001000',
      'hat-closed': '0010001000100010', 'hat-open': '0000000000000010' } },
    { id: 'techno', name: '鐵克諾 Techno', steps: 16, rows: {
      kick: '1000100010001000', 'hat-closed': '0010001000100010',
      ride: '1010101010101010', clap: '0000100000001000' } },
    { id: 'dnb', name: '鼓打貝斯 DnB', steps: 16, rows: {
      kick: '1000000000100000', snare: '0000100000001000',
      'hat-closed': '1111111111111111', shaker: '1010101010101010' } },
    { id: 'trap', name: '陷阱 Trap', steps: 16, rows: {
      kick: '1000001000100000', snare: '0000000010000000',
      'hat-closed': '1111111111111111', 'hat-open': '0000000000000010' } },
    { id: 'bossa', name: '巴薩諾瓦', steps: 16, rows: {
      kick: '1000001001000010', snare: '0010001000100010',
      'hat-closed': '1010101010101010', shaker: '1111111111111111' } },
    { id: 'reggae', name: '雷鬼 Reggae', steps: 16, rows: {
      kick: '0000100000001000', snare: '0000100000001000',
      'hat-closed': '0010001000100010' } },
    { id: 'metal', name: '金屬 Metal', steps: 16, rows: {
      kick: '1111111111111111', snare: '0000100000001000',
      'hat-closed': '1010101010101010', crash: '1000000010000000' } },
    { id: 'lofi', name: 'Lo-Fi 慵懶', steps: 16, rows: {
      kick: '1000001001000000', snare: '0000100000001000',
      'hat-closed': '1000100010001000', shaker: '0010001000100010' } }
  ];

  /* ================================================================ */
  /* 專案模型：建立 / 正規化 / 示範歌曲                                 */
  /* ================================================================ */

  function makeNote(pitch, start, dur, vel) {
    return {
      id: uid('note'),
      pitch: clamp(Math.round(pitch), 0, 127),
      start: Math.max(0, Math.round(start)),
      dur: Math.max(30, Math.round(dur)),
      vel: clamp(Math.round(vel == null ? 100 : vel), 1, 127)
    };
  }
  function makeClip(name, start, length, notes) {
    return {
      id: uid('clip'),
      name: name || '片段',
      start: Math.max(0, Math.round(start || 0)),
      length: Math.max(PPQ / 4, Math.round(length || PPQ * 4)),
      loop: 1,
      notes: notes || []
    };
  }
  function makeTrack(name, type, instrument, colorIdx) {
    return {
      id: uid('track'),
      name: name || '音軌',
      type: type === 'drum' ? 'drum' : 'midi',
      instrument: instrument || (type === 'drum' ? 'drums' : 'piano'),
      presetId: null,
      color: TRACK_COLORS[(colorIdx || 0) % TRACK_COLORS.length],
      mute: false, solo: false, arm: false,
      volume: 0.8, pan: 0,
      params: defaultParams(FALLBACK_PARAMS),
      effects: [],
      sends: { reverb: 0.15, delay: 0.05 },
      clips: [],
      automation: {},
      stepLength: 16
    };
  }
  function makeProject(name) {
    var core = dawModule('core');
    if (core && typeof core.createProject === 'function') {
      try {
        var ext = core.createProject(name);
        if (ext && Array.isArray(ext.tracks)) return normalizeProject(ext, name);
      } catch (e) { /* 落回內建 */ }
    }
    return {
      format: 'kavalan-daw', version: 1,
      name: name || '未命名專案',
      bpm: 120, timeSig: [4, 4], swing: 0,
      loop: { on: false, start: 0, end: PPQ * 16 },
      markers: [{ id: uid('marker'), tick: 0, name: '開始', color: '#14b8a6' }],
      master: { volume: 0.85, pan: 0 },
      buses: [
        { id: 'reverb', name: '殘響匯流排', volume: 0.7, pan: 0, mute: false, solo: false },
        { id: 'delay', name: '延遲匯流排', volume: 0.6, pan: 0, mute: false, solo: false }
      ],
      tracks: [],
      createdAt: new Date().toISOString(),
      modifiedAt: new Date().toISOString()
    };
  }
  function normalizeNote(n) {
    if (!n || typeof n !== 'object') return null;
    var pitch = isNum(n.pitch) ? n.pitch : (isNum(n.midi) ? n.midi : (isNum(n.note) ? n.note : 60));
    var start = isNum(n.start) ? n.start : (isNum(n.tick) ? n.tick : (isNum(n.time) ? n.time * PPQ : 0));
    var dur = isNum(n.dur) ? n.dur : (isNum(n.duration) ? n.duration :
      (isNum(n.length) ? n.length : PPQ));
    var vel = isNum(n.vel) ? n.vel : (isNum(n.velocity) ?
      (n.velocity <= 1 ? n.velocity * 127 : n.velocity) : 100);
    var note = makeNote(pitch, start, dur, vel);
    if (n.id) note.id = String(n.id);
    return note;
  }
  function normalizeClip(c) {
    if (!c || typeof c !== 'object') return null;
    var notes = Array.isArray(c.notes) ? c.notes.map(normalizeNote).filter(Boolean) : [];
    var length = isNum(c.length) ? c.length : (isNum(c.dur) ? c.dur : PPQ * 4);
    var clip = makeClip(c.name || '片段', isNum(c.start) ? c.start : 0, length, notes);
    if (c.id) clip.id = String(c.id);
    clip.loop = clamp(Math.floor(c.loop || 1), 1, 64);
    return clip;
  }
  function normalizeTrack(t, idx) {
    if (!t || typeof t !== 'object') return null;
    var type = (t.type === 'drum' || t.instrument === 'drums') ? 'drum' : 'midi';
    var track = makeTrack(t.name || ('音軌 ' + (idx + 1)), type, t.instrument, idx);
    if (t.id) track.id = String(t.id);
    if (t.color) track.color = String(t.color);
    track.mute = !!t.mute; track.solo = !!t.solo; track.arm = !!t.arm;
    track.volume = clamp01(isNum(t.volume) ? t.volume : 0.8);
    track.pan = clamp(isNum(t.pan) ? t.pan : 0, -1, 1);
    track.presetId = t.presetId || null;
    if (t.params && typeof t.params === 'object') {
      Object.keys(t.params).forEach(function (k) {
        if (isNum(t.params[k])) track.params[k] = t.params[k];
      });
    }
    if (Array.isArray(t.effects)) {
      track.effects = t.effects.filter(function (f) { return f && (f.type || f.id); }).map(function (f) {
        var typeId = f.type || f.id;
        var params = defaultParams(effectSchemaFor(typeId));
        if (f.params) Object.keys(f.params).forEach(function (k) {
          if (isNum(f.params[k])) params[k] = f.params[k];
        });
        return { id: f.id && f.type ? String(f.id) : uid('fx'), type: typeId, bypass: !!f.bypass, params: params };
      });
    }
    if (t.sends && typeof t.sends === 'object') {
      track.sends.reverb = clamp01(isNum(t.sends.reverb) ? t.sends.reverb : track.sends.reverb);
      track.sends.delay = clamp01(isNum(t.sends.delay) ? t.sends.delay : track.sends.delay);
    }
    track.clips = Array.isArray(t.clips) ? t.clips.map(normalizeClip).filter(Boolean) : [];
    /* 有些外部格式把 notes 直接放在 track 上 */
    if (!track.clips.length && Array.isArray(t.notes) && t.notes.length) {
      var notes = t.notes.map(normalizeNote).filter(Boolean);
      var end = notes.reduce(function (m, n) { return Math.max(m, n.start + n.dur); }, PPQ * 4);
      track.clips = [makeClip(track.name + ' 片段', 0, Math.ceil(end / (PPQ * 4)) * PPQ * 4, notes)];
    }
    if (t.automation && typeof t.automation === 'object') {
      Object.keys(t.automation).forEach(function (param) {
        if (!Array.isArray(t.automation[param])) return;
        track.automation[param] = t.automation[param]
          .filter(function (p) { return p && isNum(p.tick) && isNum(p.value); })
          .map(function (p) {
            return { tick: Math.max(0, Math.round(p.tick)), value: clamp01(p.value),
              curve: p.curve === 'step' || p.curve === 'smooth' ? p.curve : 'linear' };
          })
          .sort(function (a, b) { return a.tick - b.tick; });
      });
    }
    track.stepLength = [16, 32].indexOf(t.stepLength) >= 0 ? t.stepLength : 16;
    return track;
  }
  function normalizeProject(raw, fallbackName) {
    var project = makeProjectBlank(fallbackName || (raw && raw.name) || '未命名專案');
    if (!raw || typeof raw !== 'object') return project;
    project.name = String(raw.name || project.name);
    project.bpm = clamp(isNum(raw.bpm) ? raw.bpm : (isNum(raw.tempo) ? raw.tempo : 120), 30, 300);
    if (Array.isArray(raw.timeSig) && raw.timeSig.length >= 2) {
      project.timeSig = [clamp(Math.floor(raw.timeSig[0]), 1, 16),
        [2, 4, 8, 16].indexOf(raw.timeSig[1]) >= 0 ? raw.timeSig[1] : 4];
    } else if (isNum(raw.timeSignature)) {
      project.timeSig = [clamp(Math.floor(raw.timeSignature), 1, 16), 4];
    }
    project.swing = clamp(isNum(raw.swing) ? raw.swing : 0, 0, 0.75);
    if (raw.loop && typeof raw.loop === 'object') {
      project.loop = {
        on: !!raw.loop.on,
        start: Math.max(0, Math.round(raw.loop.start || 0)),
        end: Math.max(PPQ, Math.round(raw.loop.end || PPQ * 16))
      };
      if (project.loop.end <= project.loop.start) project.loop.end = project.loop.start + PPQ * 4;
    }
    if (Array.isArray(raw.markers)) {
      project.markers = raw.markers.filter(function (m) { return m && isNum(m.tick); }).map(function (m) {
        return { id: m.id ? String(m.id) : uid('marker'), tick: Math.max(0, Math.round(m.tick)),
          name: String(m.name || '標記'), color: m.color || '#f59e0b' };
      }).sort(function (a, b) { return a.tick - b.tick; });
    }
    if (raw.master && typeof raw.master === 'object') {
      project.master.volume = clamp01(isNum(raw.master.volume) ? raw.master.volume : 0.85);
      project.master.pan = clamp(isNum(raw.master.pan) ? raw.master.pan : 0, -1, 1);
    }
    if (Array.isArray(raw.buses) && raw.buses.length) {
      project.buses = raw.buses.map(function (b, i) {
        return {
          id: b.id ? String(b.id) : 'bus-' + i,
          name: String(b.name || ('匯流排 ' + (i + 1))),
          volume: clamp01(isNum(b.volume) ? b.volume : 0.7),
          pan: clamp(isNum(b.pan) ? b.pan : 0, -1, 1),
          mute: !!b.mute, solo: !!b.solo
        };
      });
    }
    project.tracks = Array.isArray(raw.tracks) ?
      raw.tracks.map(normalizeTrack).filter(Boolean) : [];
    if (raw.createdAt) project.createdAt = String(raw.createdAt);
    project.modifiedAt = new Date().toISOString();
    return project;
  }
  function makeProjectBlank(name) {
    return {
      format: 'kavalan-daw', version: 1,
      name: name || '未命名專案',
      bpm: 120, timeSig: [4, 4], swing: 0,
      loop: { on: false, start: 0, end: PPQ * 16 },
      markers: [{ id: uid('marker'), tick: 0, name: '開始', color: '#14b8a6' }],
      master: { volume: 0.85, pan: 0 },
      buses: [
        { id: 'reverb', name: '殘響匯流排', volume: 0.7, pan: 0, mute: false, solo: false },
        { id: 'delay', name: '延遲匯流排', volume: 0.6, pan: 0, mute: false, solo: false }
      ],
      tracks: [],
      createdAt: new Date().toISOString(),
      modifiedAt: new Date().toISOString()
    };
  }
  function projectEndTick(project) {
    var end = PPQ * 16;
    (project.tracks || []).forEach(function (track) {
      (track.clips || []).forEach(function (clip) {
        end = Math.max(end, clip.start + clip.length * (clip.loop || 1));
      });
    });
    return end;
  }
  function trackAudible(project, track) {
    if (track.mute) return false;
    var anySolo = project.tracks.some(function (t) { return t.solo; });
    return !anySolo || track.solo;
  }
  /* 掃描 [fromTick, toTick) 內的音符事件（外部 core 缺席時的排程來源） */
  function scanEvents(project, fromTick, toTick) {
    var events = [];
    project.tracks.forEach(function (track) {
      if (!trackAudible(project, track)) return;
      track.clips.forEach(function (clip) {
        var loops = clip.loop || 1;
        for (var li = 0; li < loops; li++) {
          var clipStart = clip.start + li * clip.length;
          if (clipStart + clip.length <= fromTick || clipStart >= toTick) continue;
          clip.notes.forEach(function (note) {
            var abs = clipStart + note.start;
            if (abs >= fromTick && abs < toTick) {
              events.push({
                tick: applySwing(abs, project.swing),
                rawTick: abs,
                dur: note.dur, pitch: note.pitch, vel: note.vel,
                track: track, clip: clip, note: note
              });
            }
          });
        }
      });
    });
    events.sort(function (a, b) { return a.tick - b.tick; });
    return events;
  }
  function eventsInRange(project, fromTick, toTick) {
    var core = dawModule('core');
    if (core && typeof core.eventsInRange === 'function') {
      try {
        var raw = core.eventsInRange(project, fromTick, toTick);
        if (Array.isArray(raw)) {
          return raw.map(function (ev) {
            var track = ev.track && typeof ev.track === 'object' ? ev.track :
              project.tracks.find(function (t) { return t.id === (ev.trackId || ev.track); });
            if (!track) return null;
            return {
              tick: applySwing(isNum(ev.tick) ? ev.tick : fromTick, project.swing),
              rawTick: isNum(ev.tick) ? ev.tick : fromTick,
              dur: isNum(ev.dur) ? ev.dur : (isNum(ev.duration) ? ev.duration : PPQ / 2),
              pitch: clamp(Math.round(isNum(ev.pitch) ? ev.pitch : (ev.midi || 60)), 0, 127),
              vel: clamp(Math.round(isNum(ev.vel) ? ev.vel :
                (isNum(ev.velocity) ? (ev.velocity <= 1 ? ev.velocity * 127 : ev.velocity) : 100)), 1, 127),
              track: track, clip: ev.clip || null, note: ev.note || null
            };
          }).filter(Boolean).filter(function (ev) { return trackAudible(project, ev.track); });
        }
      } catch (e) { /* 落回內建掃描 */ }
    }
    return scanEvents(project, fromTick, toTick);
  }
  /* 自動化取值：linear / step / smooth（smoothstep） */
  function automationValue(points, tick, fallback) {
    if (!points || !points.length) return fallback;
    if (tick <= points[0].tick) return points[0].value;
    for (var i = 0; i < points.length - 1; i++) {
      var a = points[i], b = points[i + 1];
      if (tick >= a.tick && tick <= b.tick) {
        if (a.curve === 'step' || b.tick === a.tick) return a.value;
        var t = (tick - a.tick) / (b.tick - a.tick);
        if (a.curve === 'smooth') t = t * t * (3 - 2 * t);
        return lerp(a.value, b.value, t);
      }
    }
    return points[points.length - 1].value;
  }

  /* 示範歌曲：C 大調流行進行 + 主旋律 + 鼓組，4 小節循環 */
  function makeDemoProject() {
    var project = makeProjectBlank('示範歌曲 — WhiskyBoss 之歌');
    project.bpm = 112;
    project.loop = { on: true, start: 0, end: PPQ * 16 };
    project.markers = [
      { id: uid('marker'), tick: 0, name: '主歌', color: '#14b8a6' },
      { id: uid('marker'), tick: PPQ * 8, name: '副歌', color: '#f59e0b' }
    ];
    var bar = PPQ * 4;
    var chords = [
      { root: 48, type: 'maj' }, { root: 55, type: 'maj' },
      { root: 57, type: 'min' }, { root: 53, type: 'maj' }
    ];
    /* 和弦鋪底軌 */
    var pad = makeTrack('和弦鋪底', 'midi', 'synth-pad', 3);
    pad.volume = 0.5; pad.sends.reverb = 0.4;
    pad.params.attack = 0.35; pad.params.release = 0.9; pad.params.cutoff = 2400;
    var padNotes = [];
    chords.forEach(function (ch, i) {
      chordNotes(ch.root + 12, ch.type, 0).forEach(function (p) {
        padNotes.push(makeNote(p, i * bar, bar - 40, 72));
      });
    });
    pad.clips = [makeClip('C–G–Am–F', 0, bar * 4, padNotes)];
    /* 鋼琴分解和弦 */
    var piano = makeTrack('鋼琴', 'midi', 'piano', 0);
    piano.volume = 0.78; piano.sends.reverb = 0.25;
    var pianoNotes = [];
    chords.forEach(function (ch, i) {
      var tones = chordNotes(ch.root + 24, ch.type, 0);
      var pattern = [0, 1, 2, 1, 0, 1, 2, 1];
      pattern.forEach(function (deg, step) {
        pianoNotes.push(makeNote(tones[deg % tones.length] + (step === 6 ? 12 : 0),
          i * bar + step * PPQ / 2, PPQ / 2 - 30, step % 2 ? 82 : 96));
      });
    });
    piano.clips = [makeClip('分解和弦', 0, bar * 4, pianoNotes)];
    /* 貝斯 */
    var bass = makeTrack('貝斯', 'midi', 'synth-bass', 1);
    bass.volume = 0.85;
    var bassNotes = [];
    chords.forEach(function (ch, i) {
      [0, 0, 7, 0, 0, 12, 7, 10].forEach(function (iv, step) {
        bassNotes.push(makeNote(ch.root + iv, i * bar + step * PPQ / 2, PPQ / 2 - 50, 108));
      });
    });
    bass.clips = [makeClip('貝斯線', 0, bar * 4, bassNotes)];
    /* 主旋律 */
    var lead = makeTrack('主旋律', 'midi', 'synth-lead', 4);
    lead.volume = 0.62; lead.sends.delay = 0.3; lead.sends.reverb = 0.2;
    lead.params.glide = 0.03; lead.params.vibrato = 0.22;
    var melody = [
      [76, 0, 1], [79, 1, 1], [81, 2, 1.5], [79, 3.5, 0.5],
      [76, 4, 1], [74, 5, 1], [72, 6, 2],
      [69, 8, 1], [72, 9, 1], [76, 10, 1.5], [74, 11.5, 0.5],
      [72, 12, 1], [74, 13, 1], [76, 14, 2]
    ];
    lead.clips = [makeClip('旋律', 0, bar * 4, melody.map(function (m) {
      return makeNote(m[0], m[1] * PPQ, m[2] * PPQ - 40, 104);
    }))];
    /* 鼓組 */
    var drums = makeTrack('鼓組', 'drum', 'drums', 2);
    drums.volume = 0.9;
    drums.clips = [makeClip('流行鼓型', 0, bar, patternToNotes(DRUM_PATTERNS[0], 16))];
    drums.clips[0].loop = 4;
    project.tracks = [drums, bass, piano, pad, lead];
    return project;
  }
  function patternToNotes(pattern, steps) {
    var notes = [];
    var stepTick = PPQ / 4;
    Object.keys(pattern.rows).forEach(function (voiceId) {
      var voice = DRUM_VOICES.find(function (v) { return v.id === voiceId; });
      if (!voice) return;
      var row = pattern.rows[voiceId];
      for (var i = 0; i < Math.min(steps, row.length); i++) {
        if (row[i] === '1') {
          notes.push(makeNote(voice.midi, i * stepTick, stepTick - 20,
            i % 4 === 0 ? 118 : (i % 2 === 0 ? 100 : 84)));
        }
      }
    });
    return notes;
  }
  function makeStarterProject() {
    var project = makeProjectBlank('未命名專案');
    var drums = makeTrack('鼓組', 'drum', 'drums', 2);
    drums.clips = [makeClip('鼓型 1', 0, PPQ * 4, patternToNotes(DRUM_PATTERNS[0], 16))];
    var piano = makeTrack('鋼琴', 'midi', 'piano', 0);
    var notes = [];
    [60, 64, 67, 72].forEach(function (p, i) {
      notes.push(makeNote(p, i * PPQ, PPQ - 40, 96));
    });
    piano.clips = [makeClip('旋律 1', 0, PPQ * 4, notes)];
    var bass = makeTrack('貝斯', 'midi', 'synth-bass', 1);
    bass.clips = [makeClip('貝斯 1', 0, PPQ * 4,
      [36, 36, 43, 41].map(function (p, i) { return makeNote(p, i * PPQ, PPQ - 60, 110); }))];
    project.tracks = [drums, piano, bass];
    project.loop = { on: true, start: 0, end: PPQ * 4 };
    return project;
  }


  /* ================================================================ */
  /* 音符變換工具（琶音 / 人性化 / 移調 / 量化）                        */
  /* ================================================================ */

  var ARP_PATTERNS = [
    { id: 'up', name: '上行' },
    { id: 'down', name: '下行' },
    { id: 'updown', name: '上下行' },
    { id: 'downup', name: '下上行' },
    { id: 'random', name: '隨機' },
    { id: 'converge', name: '向內收斂' },
    { id: 'diverge', name: '向外擴散' },
    { id: 'chord', name: '和弦齊奏' }
  ];
  function arpeggiate(notes, options) {
    options = options || {};
    var rate = options.rate || PPQ / 4;
    var pattern = options.pattern || 'up';
    var octaves = clamp(Math.floor(options.octaves || 1), 1, 4);
    var gate = clamp01(options.gate == null ? 0.85 : options.gate);
    var rand = seededRandom(options.seed || 12345);
    if (!notes.length) return [];
    var sorted = notes.slice().sort(function (a, b) { return a.pitch - b.pitch; });
    var start = Math.min.apply(null, sorted.map(function (n) { return n.start; }));
    var end = Math.max.apply(null, sorted.map(function (n) { return n.start + n.dur; }));
    var pool = [];
    for (var oct = 0; oct < octaves; oct++) {
      sorted.forEach(function (n) { pool.push(n.pitch + oct * 12); });
    }
    pool = pool.filter(function (p) { return p <= 127; });
    var sequence = [];
    if (pattern === 'down') sequence = pool.slice().reverse();
    else if (pattern === 'updown') {
      sequence = pool.concat(pool.slice(1, -1).reverse());
    } else if (pattern === 'downup') {
      var rev = pool.slice().reverse();
      sequence = rev.concat(rev.slice(1, -1).reverse());
    } else if (pattern === 'converge') {
      var lo = 0, hi = pool.length - 1;
      while (lo <= hi) {
        sequence.push(pool[lo++]);
        if (lo <= hi) sequence.push(pool[hi--]);
      }
    } else if (pattern === 'diverge') {
      var mid = Math.floor(pool.length / 2);
      sequence.push(pool[mid]);
      for (var d = 1; d < pool.length; d++) {
        if (mid + d < pool.length) sequence.push(pool[mid + d]);
        if (mid - d >= 0) sequence.push(pool[mid - d]);
      }
    } else if (pattern === 'chord') {
      sequence = null;
    } else {
      sequence = pool.slice();
    }
    var out = [];
    var avgVel = Math.round(sorted.reduce(function (s, n) { return s + n.vel; }, 0) / sorted.length);
    var step = 0;
    for (var tick = start; tick < end; tick += rate, step++) {
      if (pattern === 'chord') {
        pool.forEach(function (p) {
          out.push(makeNote(p, tick, Math.max(30, rate * gate), avgVel));
        });
      } else {
        var pitch = pattern === 'random' ?
          pool[Math.floor(rand() * pool.length)] :
          sequence[step % sequence.length];
        var accent = step % 4 === 0 ? 12 : (step % 2 === 0 ? 4 : -6);
        out.push(makeNote(pitch, tick, Math.max(30, rate * gate),
          clamp(avgVel + accent, 1, 127)));
      }
    }
    return out;
  }
  function humanizeNotes(notes, timingAmount, velAmount, seed) {
    var rand = seededRandom(seed || (Date.now() % 100000));
    return notes.map(function (n) {
      var copy = deepClone(n);
      copy.start = Math.max(0, Math.round(n.start + (rand() * 2 - 1) * (timingAmount || 18)));
      copy.vel = clamp(Math.round(n.vel + (rand() * 2 - 1) * (velAmount || 14)), 1, 127);
      copy.dur = Math.max(30, Math.round(n.dur * (0.92 + rand() * 0.16)));
      return copy;
    });
  }
  function transposeNotes(notes, semitones, rootPc, scaleId) {
    return notes.map(function (n) {
      var copy = deepClone(n);
      copy.pitch = clamp(n.pitch + semitones, 0, 127);
      if (scaleId) copy.pitch = snapToScale(copy.pitch, rootPc || 0, scaleId);
      return copy;
    });
  }
  function quantizeNotes(notes, grid, strength) {
    return notes.map(function (n) {
      var copy = deepClone(n);
      copy.start = quantizeTick(n.start, grid, strength);
      return copy;
    });
  }
  function strumNotes(notes, spreadTicks, direction) {
    var sorted = notes.slice().sort(function (a, b) {
      return direction === 'down' ? b.pitch - a.pitch : a.pitch - b.pitch;
    });
    return sorted.map(function (n, i) {
      var copy = deepClone(n);
      copy.start = n.start + i * (spreadTicks || 28);
      copy.dur = Math.max(30, n.dur - i * (spreadTicks || 28));
      copy.vel = clamp(n.vel - i * 3, 1, 127);
      return copy;
    });
  }
  function legatoNotes(notes) {
    var sorted = notes.slice().sort(function (a, b) { return a.start - b.start; });
    return sorted.map(function (n, i) {
      var copy = deepClone(n);
      var next = sorted[i + 1];
      if (next && next.start > n.start) copy.dur = Math.max(30, next.start - n.start - 8);
      return copy;
    });
  }
  function staccatoNotes(notes, ratio) {
    return notes.map(function (n) {
      var copy = deepClone(n);
      copy.dur = Math.max(30, Math.round(n.dur * (ratio || 0.45)));
      return copy;
    });
  }
  function velocityRamp(notes, fromVel, toVel) {
    if (!notes.length) return notes;
    var sorted = notes.slice().sort(function (a, b) { return a.start - b.start; });
    var minStart = sorted[0].start;
    var maxStart = sorted[sorted.length - 1].start;
    var span = Math.max(1, maxStart - minStart);
    return notes.map(function (n) {
      var copy = deepClone(n);
      copy.vel = clamp(Math.round(lerp(fromVel, toVel, (n.start - minStart) / span)), 1, 127);
      return copy;
    });
  }
  function invertNotes(notes, axisPitch) {
    var axis = axisPitch;
    if (!isNum(axis)) {
      axis = notes.length ?
        notes.reduce(function (s, n) { return s + n.pitch; }, 0) / notes.length : 60;
    }
    return notes.map(function (n) {
      var copy = deepClone(n);
      copy.pitch = clamp(Math.round(axis * 2 - n.pitch), 0, 127);
      return copy;
    });
  }
  function retrogradeNotes(notes) {
    if (!notes.length) return notes;
    var start = Math.min.apply(null, notes.map(function (n) { return n.start; }));
    var end = Math.max.apply(null, notes.map(function (n) { return n.start + n.dur; }));
    return notes.map(function (n) {
      var copy = deepClone(n);
      copy.start = start + (end - (n.start + n.dur));
      return copy;
    });
  }

  /* ================================================================ */
  /* MIDI 匯出 / 匯入（標準 MIDI 檔案格式 1）                          */
  /* ================================================================ */

  function writeVarLen(value) {
    var bytes = [];
    value = Math.max(0, Math.floor(value));
    var buffer = value & 0x7F;
    while ((value >>= 7) > 0) {
      buffer <<= 8;
      buffer |= ((value & 0x7F) | 0x80);
    }
    while (true) {
      bytes.push(buffer & 0xFF);
      if (buffer & 0x80) buffer >>= 8;
      else break;
    }
    return bytes;
  }
  function readVarLen(bytes, pos) {
    var value = 0;
    var start = pos;
    while (pos < bytes.length) {
      var b = bytes[pos++];
      value = (value << 7) | (b & 0x7F);
      if (!(b & 0x80)) break;
      if (pos - start > 5) break;
    }
    return { value: value, pos: pos };
  }
  function asciiBytes(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) out.push(str.charCodeAt(i) & 0x7F);
    return out;
  }
  function encodeMidi(project) {
    var exporter = dawModule('exporter');
    if (exporter && typeof exporter.exportMidi === 'function') {
      try {
        var got = exporter.exportMidi(project);
        if (got instanceof Uint8Array && got.length > 14) return got;
        if (got instanceof ArrayBuffer) return new Uint8Array(got);
      } catch (e) { /* 落回內建 */ }
    }
    var chunks = [];
    function chunk(id, data) {
      var head = asciiBytes(id);
      head.push((data.length >>> 24) & 0xFF, (data.length >>> 16) & 0xFF,
        (data.length >>> 8) & 0xFF, data.length & 0xFF);
      chunks.push(new Uint8Array(head.concat(data)));
    }
    var trackCount = project.tracks.length + 1;
    chunk('MThd', [0, 1, (trackCount >> 8) & 0xFF, trackCount & 0xFF,
      (PPQ >> 8) & 0xFF, PPQ & 0xFF]);
    /* 指揮軌：速度 + 拍號 + 專案名 */
    var conductor = [];
    function meta(data, type, payload) {
      data.push(0x00, 0xFF, type);
      writeVarLen(payload.length).forEach(function (b) { data.push(b); });
      payload.forEach(function (b) { data.push(b); });
    }
    meta(conductor, 0x03, asciiBytes(project.name || 'WhiskyBoss Studio'));
    var mpqn = Math.round(60000000 / clamp(project.bpm, 30, 300));
    conductor.push(0x00, 0xFF, 0x51, 0x03,
      (mpqn >> 16) & 0xFF, (mpqn >> 8) & 0xFF, mpqn & 0xFF);
    var denPow = Math.round(Math.log(project.timeSig[1]) / Math.LN2);
    conductor.push(0x00, 0xFF, 0x58, 0x04, project.timeSig[0], denPow, 24, 8);
    project.markers.forEach(function (marker) {
      /* 標記簡化掛在 tick 0（名稱保留，位置見專案檔） */
      meta(conductor, 0x06, asciiBytes(marker.name));
    });
    conductor.push(0x00, 0xFF, 0x2F, 0x00);
    chunk('MTrk', conductor);
    project.tracks.forEach(function (track, trackIdx) {
      var channel = track.type === 'drum' ? 9 : (trackIdx % 9 === 9 ? 0 : trackIdx % 16);
      if (channel === 9 && track.type !== 'drum') channel = 8;
      var events = [];
      track.clips.forEach(function (clip) {
        for (var li = 0; li < (clip.loop || 1); li++) {
          var clipStart = clip.start + li * clip.length;
          clip.notes.forEach(function (note) {
            var onTick = Math.round(applySwing(clipStart + note.start, project.swing));
            events.push({ tick: onTick, type: 'on', pitch: note.pitch, vel: note.vel });
            events.push({ tick: onTick + note.dur, type: 'off', pitch: note.pitch, vel: 0 });
          });
        }
      });
      events.sort(function (a, b) {
        if (a.tick !== b.tick) return a.tick - b.tick;
        return a.type === 'off' ? -1 : 1;
      });
      var data = [];
      meta(data, 0x03, asciiBytes(track.name));
      /* 音量 / 相位控制器 */
      data.push(0x00, 0xB0 | channel, 7, Math.round(clamp01(track.volume) * 127));
      data.push(0x00, 0xB0 | channel, 10, Math.round((clamp(track.pan, -1, 1) + 1) / 2 * 127));
      var program = gmProgramFor(track.instrument);
      if (track.type !== 'drum') data.push(0x00, 0xC0 | channel, program);
      var lastTick = 0;
      events.forEach(function (ev) {
        var delta = Math.max(0, ev.tick - lastTick);
        lastTick = ev.tick;
        writeVarLen(delta).forEach(function (b) { data.push(b); });
        if (ev.type === 'on') data.push(0x90 | channel, ev.pitch & 0x7F, ev.vel & 0x7F);
        else data.push(0x80 | channel, ev.pitch & 0x7F, 0);
      });
      data.push(0x00, 0xFF, 0x2F, 0x00);
      chunk('MTrk', data);
    });
    var total = chunks.reduce(function (s, c) { return s + c.length; }, 0);
    var out = new Uint8Array(total);
    var offset = 0;
    chunks.forEach(function (c) { out.set(c, offset); offset += c.length; });
    return out;
  }
  function gmProgramFor(instrument) {
    var map = {
      piano: 0, epiano: 4, organ: 19, 'synth-lead': 80, 'synth-pad': 88,
      'synth-bass': 38, pluck: 24, strings: 48, brass: 61, flute: 73,
      bell: 14, marimba: 12, chip: 80, drums: 0
    };
    return map[instrument] || 0;
  }
  function instrumentForGmProgram(program) {
    if (program <= 7) return program <= 2 ? 'piano' : 'epiano';
    if (program >= 16 && program <= 23) return 'organ';
    if (program >= 24 && program <= 31) return 'pluck';
    if (program >= 32 && program <= 39) return 'synth-bass';
    if (program >= 40 && program <= 55) return 'strings';
    if (program >= 56 && program <= 63) return 'brass';
    if (program >= 64 && program <= 79) return 'flute';
    if (program >= 80 && program <= 87) return 'synth-lead';
    if (program >= 88 && program <= 95) return 'synth-pad';
    if (program >= 8 && program <= 15) return program === 12 ? 'marimba' : 'bell';
    return 'piano';
  }
  function decodeMidi(bytes) {
    var exporter = dawModule('exporter');
    if (exporter && typeof exporter.importMidi === 'function') {
      try {
        var got = exporter.importMidi(bytes);
        if (got && Array.isArray(got.tracks) && got.tracks.length) {
          return normalizeProject(got, got.name || '匯入的 MIDI');
        }
      } catch (e) { /* 落回內建 */ }
    }
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    function readU32(pos) {
      return ((bytes[pos] << 24) | (bytes[pos + 1] << 16) |
        (bytes[pos + 2] << 8) | bytes[pos + 3]) >>> 0;
    }
    function readU16(pos) { return (bytes[pos] << 8) | bytes[pos + 1]; }
    function readId(pos) {
      return String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
    }
    if (bytes.length < 14 || readId(0) !== 'MThd') {
      throw new Error('不是有效的 MIDI 檔案（缺少 MThd）');
    }
    var headerLen = readU32(4);
    var trackCount = readU16(10);
    var division = readU16(12);
    var sourcePpq = (division & 0x8000) ? PPQ : (division || PPQ);
    var scale = PPQ / sourcePpq;
    var pos = 8 + headerLen;
    var project = makeProjectBlank('匯入的 MIDI');
    var parsedTracks = [];
    for (var t = 0; t < trackCount && pos + 8 <= bytes.length; t++) {
      if (readId(pos) !== 'MTrk') break;
      var trackLen = readU32(pos + 4);
      var trackEnd = Math.min(bytes.length, pos + 8 + trackLen);
      var p = pos + 8;
      var tick = 0;
      var runningStatus = 0;
      var notesByChannel = {};
      var active = {};
      var trackName = '';
      var programByChannel = {};
      var volumeByChannel = {};
      var panByChannel = {};
      while (p < trackEnd) {
        var delta = readVarLen(bytes, p);
        tick += delta.value;
        p = delta.pos;
        if (p >= trackEnd) break;
        var status = bytes[p];
        if (status & 0x80) { runningStatus = status; p++; }
        else status = runningStatus;
        var kind = status & 0xF0;
        var channel = status & 0x0F;
        if (status === 0xFF) {
          var metaType = bytes[p++];
          var metaLen = readVarLen(bytes, p);
          p = metaLen.pos;
          var payload = bytes.slice(p, p + metaLen.value);
          if (metaType === 0x03) {
            trackName = String.fromCharCode.apply(null, Array.from(payload));
          } else if (metaType === 0x51 && payload.length >= 3) {
            var mpqn = (payload[0] << 16) | (payload[1] << 8) | payload[2];
            if (mpqn > 0) project.bpm = clamp(Math.round(60000000 / mpqn), 30, 300);
          } else if (metaType === 0x58 && payload.length >= 2) {
            project.timeSig = [clamp(payload[0], 1, 16), Math.pow(2, payload[1])];
          } else if (metaType === 0x06) {
            project.markers.push({
              id: uid('marker'), tick: Math.round(tick * scale),
              name: String.fromCharCode.apply(null, Array.from(payload)) || '標記',
              color: '#f59e0b'
            });
          }
          p += metaLen.value;
        } else if (status === 0xF0 || status === 0xF7) {
          var sysexLen = readVarLen(bytes, p);
          p = sysexLen.pos + sysexLen.value;
        } else if (kind === 0x90 || kind === 0x80) {
          var pitch = bytes[p], vel = bytes[p + 1];
          p += 2;
          var key = channel + ':' + pitch;
          if (kind === 0x90 && vel > 0) {
            if (!active[key]) active[key] = [];
            active[key].push({ tick: tick, vel: vel });
          } else {
            var stack = active[key];
            if (stack && stack.length) {
              var started = stack.shift();
              if (!notesByChannel[channel]) notesByChannel[channel] = [];
              notesByChannel[channel].push(makeNote(pitch,
                Math.round(started.tick * scale),
                Math.max(30, Math.round((tick - started.tick) * scale)),
                started.vel));
            }
          }
        } else if (kind === 0xC0 || kind === 0xD0) {
          if (kind === 0xC0) programByChannel[channel] = bytes[p];
          p += 1;
        } else if (kind === 0xB0) {
          var cc = bytes[p], ccVal = bytes[p + 1];
          if (cc === 7) volumeByChannel[channel] = ccVal / 127;
          if (cc === 10) panByChannel[channel] = ccVal / 63.5 - 1;
          p += 2;
        } else if (kind === 0xA0 || kind === 0xE0) {
          p += 2;
        } else {
          break;
        }
      }
      Object.keys(notesByChannel).forEach(function (chKey) {
        var ch = +chKey;
        var notes = notesByChannel[ch];
        if (!notes.length) return;
        var isDrum = ch === 9;
        var track = makeTrack(
          trackName || (isDrum ? '鼓組（MIDI）' : 'MIDI 音軌 ' + (parsedTracks.length + 1)),
          isDrum ? 'drum' : 'midi',
          isDrum ? 'drums' : instrumentForGmProgram(programByChannel[ch] || 0),
          parsedTracks.length);
        if (isNum(volumeByChannel[ch])) track.volume = clamp01(volumeByChannel[ch]);
        if (isNum(panByChannel[ch])) track.pan = clamp(panByChannel[ch], -1, 1);
        var end = notes.reduce(function (m, n) { return Math.max(m, n.start + n.dur); }, PPQ * 4);
        var barTicks = ticksPerBar(project);
        track.clips = [makeClip(track.name, 0,
          Math.ceil(end / barTicks) * barTicks, notes)];
        parsedTracks.push(track);
      });
      pos = trackEnd;
    }
    if (!parsedTracks.length) throw new Error('MIDI 檔案中沒有音符');
    project.tracks = parsedTracks;
    project.loop = { on: false, start: 0, end: projectEndTick(project) };
    return project;
  }

  /* ================================================================ */
  /* WAV 編碼（16-bit PCM）                                            */
  /* ================================================================ */

  function encodeWav(channelData, sampleRate) {
    var channels = channelData.length;
    var frames = channelData[0].length;
    var bytesPerSample = 2;
    var blockAlign = channels * bytesPerSample;
    var buffer = new ArrayBuffer(44 + frames * blockAlign);
    var view = new DataView(buffer);
    function writeStr(offset, str) {
      for (var i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    }
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + frames * blockAlign, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, frames * blockAlign, true);
    var offset = 44;
    for (var i = 0; i < frames; i++) {
      for (var ch = 0; ch < channels; ch++) {
        var sample = clamp(channelData[ch][i], -1, 1);
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7FFF, true);
        offset += 2;
      }
    }
    return new Uint8Array(buffer);
  }
  function bytesToBase64(bytes) {
    var binary = '';
    var chunkSize = 0x8000;
    for (var i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    if (typeof btoa !== 'undefined') return btoa(binary);
    return Buffer.from(bytes).toString('base64');
  }
  function base64ToBytes(b64) {
    if (typeof atob !== 'undefined') {
      var binary = atob(b64);
      var out = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
      return out;
    }
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }


  /* ================================================================ */
  /* DOM 輔助（僅在瀏覽器 open() 內呼叫）                               */
  /* ================================================================ */

  function h(tag, className, text, parent) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    if (parent) parent.appendChild(el);
    return el;
  }
  function btn(label, parent, onClick, title, className) {
    var b = h('button', className || 'daw-btn', label, parent);
    b.type = 'button';
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function iconBtn(icon, parent, onClick, title, className) {
    return btn(icon, parent, onClick, title,
      className || 'daw-btn daw-icon');
  }
  function labelEl(text, parent) {
    return h('span', 'daw-label', text, parent);
  }
  function sepV(parent) { return h('span', 'daw-sep-v', null, parent); }
  function selectEl(options, value, parent, onChange, className, title) {
    var sel = h('select', className || 'daw-select', null, parent);
    if (title) sel.title = title;
    options.forEach(function (opt) {
      var o = document.createElement('option');
      o.value = String(opt.value);
      o.textContent = opt.label;
      sel.appendChild(o);
    });
    sel.value = String(value);
    if (onChange) sel.addEventListener('change', function () { onChange(sel.value); });
    return sel;
  }
  function rangeEl(min, max, step, value, parent, onInput, className, title) {
    var input = h('input', className || 'daw-range', null, parent);
    input.type = 'range';
    input.min = min; input.max = max; input.step = step; input.value = value;
    if (title) input.title = title;
    if (onInput) input.addEventListener('input', function () { onInput(parseFloat(input.value)); });
    return input;
  }
  function numberEl(value, parent, onChange, className, title) {
    var input = h('input', className || 'daw-input', null, parent);
    input.type = 'number';
    input.value = value;
    if (title) input.title = title;
    if (onChange) {
      input.addEventListener('change', function () { onChange(parseFloat(input.value)); });
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { input.blur(); }
        e.stopPropagation();
      });
    }
    return input;
  }
  function textEl(value, parent, onChange, className, placeholder) {
    var input = h('input', className || 'daw-input', null, parent);
    input.type = 'text';
    input.value = value || '';
    if (placeholder) input.placeholder = placeholder;
    if (onChange) {
      input.addEventListener('change', function () { onChange(input.value); });
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') input.blur();
        e.stopPropagation();
      });
    }
    return input;
  }
  function checkboxEl(checked, parent, onChange, title) {
    var input = h('input', 'daw-checkbox', null, parent);
    input.type = 'checkbox';
    input.checked = !!checked;
    if (title) input.title = title;
    if (onChange) input.addEventListener('change', function () { onChange(input.checked); });
    return input;
  }
  function fmtParamValue(param, value) {
    var v = isNum(value) ? value : param.def;
    var text;
    if (Math.abs(v) >= 1000) text = String(Math.round(v));
    else if (Math.abs(v) >= 100) text = v.toFixed(0);
    else if (Math.abs(v) >= 10) text = v.toFixed(1);
    else if (Math.abs(v) >= 1) text = v.toFixed(2);
    else text = v.toFixed(3);
    return param.unit ? text + ' ' + param.unit : text;
  }
  /* 參數值 <-> 0..1 正規化（支援 log 尺度） */
  function paramToNorm(param, value) {
    var v = clamp(isNum(value) ? value : param.def, param.min, param.max);
    if (param.log && param.min > 0) {
      return (Math.log(v) - Math.log(param.min)) /
        (Math.log(param.max) - Math.log(param.min));
    }
    return (v - param.min) / (param.max - param.min || 1);
  }
  function normToParam(param, norm) {
    norm = clamp01(norm);
    var v;
    if (param.log && param.min > 0) {
      v = Math.exp(lerp(Math.log(param.min), Math.log(param.max), norm));
    } else {
      v = lerp(param.min, param.max, norm);
    }
    if (param.step) v = Math.round(v / param.step) * param.step;
    return clamp(v, param.min, param.max);
  }

  /* 旋鈕：垂直拖曳、滾輪微調、雙擊還原預設、Shift 細調 */
  function knobEl(param, value, parent, onChange, options) {
    options = options || {};
    var wrap = h('div', 'daw-knob-wrap', null, parent);
    var knob = h('div', 'daw-knob' + (options.small ? ' daw-knob-small' : ''), null, wrap);
    knob.title = param.label + '（拖曳調整、雙擊還原）';
    knob.setAttribute('role', 'slider');
    knob.setAttribute('aria-label', param.label);
    knob.tabIndex = 0;
    var pointer = h('div', 'daw-knob-pointer', null, knob);
    var label = h('div', 'daw-knob-label', options.label || param.label, wrap);
    label.title = param.label;
    var valEl = h('div', 'daw-knob-val', '', wrap);
    var current = isNum(value) ? value : param.def;
    function render() {
      var norm = paramToNorm(param, current);
      pointer.style.transform = 'rotate(' + (-135 + norm * 270) + 'deg)';
      valEl.textContent = fmtParamValue(param, current);
      knob.setAttribute('aria-valuenow', String(current));
    }
    function setValue(v, fire) {
      current = clamp(v, param.min, param.max);
      if (param.step) current = Math.round(current / param.step) * param.step;
      render();
      if (fire !== false && onChange) onChange(current);
    }
    render();
    var drag = null;
    knob.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      knob.setPointerCapture(e.pointerId);
      drag = { y: e.clientY, norm: paramToNorm(param, current) };
    });
    knob.addEventListener('pointermove', function (e) {
      if (!drag) return;
      var range = e.shiftKey ? 600 : 160;
      var norm = clamp01(drag.norm + (drag.y - e.clientY) / range);
      setValue(normToParam(param, norm));
    });
    knob.addEventListener('pointerup', function () { drag = null; });
    knob.addEventListener('pointercancel', function () { drag = null; });
    knob.addEventListener('dblclick', function () { setValue(param.def); });
    knob.addEventListener('wheel', function (e) {
      e.preventDefault();
      var delta = (e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 0.01 : 0.04);
      setValue(normToParam(param, paramToNorm(param, current) + delta));
    }, { passive: false });
    knob.addEventListener('keydown', function (e) {
      var stepNorm = e.shiftKey ? 0.01 : 0.05;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
        e.preventDefault();
        setValue(normToParam(param, paramToNorm(param, current) + stepNorm));
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
        e.preventDefault();
        setValue(normToParam(param, paramToNorm(param, current) - stepNorm));
      } else if (e.key === 'Home') {
        e.preventDefault();
        setValue(param.def);
      }
      e.stopPropagation();
    });
    return {
      element: wrap,
      set: function (v) { setValue(v, false); },
      get: function () { return current; }
    };
  }

  /* 垂直推桿：拖曳 + 滾輪 + 雙擊還原 */
  function faderEl(value, parent, onChange, options) {
    options = options || {};
    var track = h('div', 'daw-fader-track', null, parent);
    track.title = options.title || '音量（拖曳調整、雙擊還原）';
    track.setAttribute('role', 'slider');
    track.setAttribute('aria-label', options.title || '音量');
    track.tabIndex = 0;
    var fill = h('div', 'daw-fader-fill', null, track);
    var thumb = h('div', 'daw-fader-thumb', null, track);
    var current = clamp01(value);
    var def = isNum(options.def) ? options.def : 0.8;
    function render() {
      var pct = current * 100;
      thumb.style.bottom = 'calc(' + pct + '% - ' + (current * 20) + 'px)';
      fill.style.height = 'calc(' + pct + '% - 8px)';
      track.setAttribute('aria-valuenow', String(Math.round(current * 100)));
    }
    function setValue(v, fire) {
      current = clamp01(v);
      render();
      if (fire !== false && onChange) onChange(current);
    }
    render();
    function valueFromEvent(e) {
      var rect = track.getBoundingClientRect();
      return clamp01(1 - (e.clientY - rect.top) / Math.max(1, rect.height));
    }
    var dragging = false;
    track.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      track.setPointerCapture(e.pointerId);
      dragging = true;
      setValue(valueFromEvent(e));
    });
    track.addEventListener('pointermove', function (e) {
      if (dragging) setValue(valueFromEvent(e));
    });
    track.addEventListener('pointerup', function () { dragging = false; });
    track.addEventListener('pointercancel', function () { dragging = false; });
    track.addEventListener('dblclick', function () { setValue(def); });
    track.addEventListener('wheel', function (e) {
      e.preventDefault();
      setValue(current + (e.deltaY < 0 ? 0.03 : -0.03));
    }, { passive: false });
    track.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowUp') { e.preventDefault(); setValue(current + 0.04); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); setValue(current - 0.04); }
      else if (e.key === 'Home') { e.preventDefault(); setValue(def); }
      e.stopPropagation();
    });
    return {
      element: track,
      set: function (v) { setValue(v, false); },
      get: function () { return current; }
    };
  }

  /* 參數滑桿列（檢查器用） */
  function paramSliderRow(param, value, parent, onChange) {
    var row = h('div', 'daw-param-slider-row', null, parent);
    var lab = h('span', 'daw-label', param.label, row);
    lab.title = param.label;
    var slider = rangeEl(0, 1000, 1, Math.round(paramToNorm(param, value) * 1000), row,
      function (raw) {
        var v = normToParam(param, raw / 1000);
        valEl.textContent = fmtParamValue(param, v);
        if (onChange) onChange(v);
      }, 'daw-range', param.label);
    var valEl = h('span', 'daw-param-val', fmtParamValue(param, value), row);
    slider.addEventListener('dblclick', function () {
      slider.value = Math.round(paramToNorm(param, param.def) * 1000);
      valEl.textContent = fmtParamValue(param, param.def);
      if (onChange) onChange(param.def);
    });
    return {
      element: row,
      set: function (v) {
        slider.value = Math.round(paramToNorm(param, v) * 1000);
        valEl.textContent = fmtParamValue(param, v);
      }
    };
  }

  function canvasEl(parent, className) {
    var canvas = h('canvas', className || '', null, parent);
    return canvas;
  }
  /* 依 devicePixelRatio 設定畫布尺寸，回傳 2d context */
  function fitCanvas(canvas, width, height) {
    var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    dpr = Math.min(2, dpr);
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }
  function roundRectPath(ctx, x, y, w, hgt, r) {
    r = Math.min(r, w / 2, hgt / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + hgt, r);
    ctx.arcTo(x + w, y + hgt, x, y + hgt, r);
    ctx.arcTo(x, y + hgt, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function downloadBytes(bytes, filename, mime) {
    var blob = new Blob([bytes], { type: mime || 'application/octet-stream' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  function downloadText(text, filename, mime) {
    downloadBytes(new TextEncoder().encode(text), filename, mime || 'text/plain');
  }
  function safeFilename(name, ext) {
    var base = String(name || 'kavalan-studio')
      .replace(/[\\/:*?"<>|]/g, '_').trim() || 'kavalan-studio';
    return base + ext;
  }

  /* ================================================================ */
  /* 音訊引擎：後備合成器 / 鼓組 / 效果鏈                                */
  /* ================================================================ */

  function createNoiseBuffer(ctx, seconds) {
    var length = Math.max(1, Math.floor(ctx.sampleRate * (seconds || 2)));
    var buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    var data = buffer.getChannelData(0);
    var last = 0;
    for (var i = 0; i < length; i++) {
      var white = Math.random() * 2 - 1;
      /* 輕微低通讓噪聲不刺耳（粉紅噪聲近似） */
      last = last * 0.35 + white * 0.65;
      data[i] = last * 1.4;
    }
    return buffer;
  }
  function createImpulseBuffer(ctx, seconds, damping) {
    var rate = ctx.sampleRate;
    var length = Math.max(1, Math.floor(rate * seconds));
    var buffer = ctx.createBuffer(2, length, rate);
    for (var ch = 0; ch < 2; ch++) {
      var data = buffer.getChannelData(ch);
      for (var i = 0; i < length; i++) {
        var t = i / length;
        var decay = Math.pow(1 - t, 2 + damping * 4);
        data[i] = (Math.random() * 2 - 1) * decay;
      }
    }
    return buffer;
  }
  /* 後備合成音：振盪器 + 諧波 + ADSR + 濾波 + 顫音 */
  function fallbackSynthNote(engine, track, pitch, velocity, when, durSec, destination) {
    var ctx = engine.ctx;
    var params = track.params || {};
    var inst = instrumentById(track.instrument);
    var wave = inst.wave || 'triangle';
    var attack = clamp(isNum(params.attack) ? params.attack : 0.01, 0.001, 2);
    var decay = clamp(isNum(params.decay) ? params.decay : 0.35, 0.01, 4);
    var sustain = clamp01(isNum(params.sustain) ? params.sustain : 0.55);
    var release = clamp(isNum(params.release) ? params.release : 0.3, 0.01, 4);
    var cutoff = clamp(isNum(params.cutoff) ? params.cutoff : 6500, 80, 16000);
    var resonance = clamp(isNum(params.resonance) ? params.resonance : 0.9, 0.1, 18);
    var detune = clamp(isNum(params.detune) ? params.detune : 0, -100, 100);
    var vibrato = clamp01(isNum(params.vibrato) ? params.vibrato : 0.1);
    var brightness = clamp01(isNum(params.brightness) ? params.brightness : 0.6);
    var freq = midiToFreq(pitch);
    var peak = velToGain(velocity) * 0.5;
    var noteEnd = when + Math.max(0.05, durSec);
    var stopAt = noteEnd + release + 0.1;

    var gain = ctx.createGain();
    gain.gain.setValueAtTime(0, when);
    gain.gain.linearRampToValueAtTime(peak, when + attack);
    gain.gain.exponentialRampToValueAtTime(
      Math.max(0.0001, peak * sustain), when + attack + decay);
    gain.gain.setValueAtTime(Math.max(0.0001, peak * sustain), noteEnd);
    gain.gain.exponentialRampToValueAtTime(0.0001, noteEnd + release);

    var filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    var filterPeak = clamp(cutoff * (0.4 + brightness * 1.4), 80, 18000);
    filter.frequency.setValueAtTime(filterPeak, when);
    filter.frequency.exponentialRampToValueAtTime(
      clamp(cutoff * (0.35 + sustain * 0.65), 60, 18000), when + attack + decay);
    filter.Q.value = resonance;
    filter.connect(gain);
    gain.connect(destination);

    var oscillators = [];
    function addOsc(type, freqMul, level, detuneCents) {
      var osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(freq * freqMul, when);
      osc.detune.value = detune + (detuneCents || 0);
      var oscGain = ctx.createGain();
      oscGain.gain.value = level;
      osc.connect(oscGain);
      oscGain.connect(filter);
      osc.start(when);
      osc.stop(stopAt);
      oscillators.push(osc);
      return osc;
    }
    if (track.instrument === 'synth-pad' || track.instrument === 'strings') {
      addOsc('sawtooth', 1, 0.42, -7);
      addOsc('sawtooth', 1, 0.42, 7);
      addOsc('triangle', 0.5, 0.3, 0);
    } else if (track.instrument === 'organ') {
      addOsc('sine', 1, 0.55, 0);
      addOsc('sine', 2, 0.32, 0);
      addOsc('sine', 3, 0.18, 0);
      addOsc('sine', 4, 0.1, 0);
    } else if (track.instrument === 'bell') {
      addOsc('sine', 1, 0.6, 0);
      addOsc('sine', 2.76, 0.34, 0);
      addOsc('sine', 5.4, 0.16, 0);
      addOsc('sine', 8.9, 0.06, 0);
    } else if (track.instrument === 'epiano' || track.instrument === 'marimba') {
      addOsc('sine', 1, 0.65, 0);
      addOsc('sine', 3.01, 0.22 * brightness + 0.05, 0);
      addOsc('triangle', 2, 0.18, 0);
    } else if (track.instrument === 'synth-bass') {
      addOsc('sawtooth', 1, 0.55, 0);
      addOsc('sine', 0.5, 0.6, 0);
      addOsc('square', 1, 0.16, 0);
    } else if (track.instrument === 'brass') {
      addOsc('sawtooth', 1, 0.5, 0);
      addOsc('sawtooth', 1, 0.3, 4);
    } else if (track.instrument === 'flute') {
      addOsc('sine', 1, 0.62, 0);
      addOsc('sine', 2, 0.12, 0);
    } else if (track.instrument === 'chip') {
      addOsc('square', 1, 0.4, 0);
    } else {
      addOsc(wave, 1, 0.6, 0);
      if (brightness > 0.25) addOsc('sine', 2, 0.22 * brightness, 0);
      if (track.instrument === 'piano') addOsc('triangle', 3, 0.08, 0);
    }
    if (vibrato > 0.02 && durSec > 0.25) {
      var lfo = ctx.createOscillator();
      lfo.frequency.value = 5.2;
      var lfoGain = ctx.createGain();
      lfoGain.gain.setValueAtTime(0, when);
      lfoGain.gain.linearRampToValueAtTime(vibrato * 14, when + Math.min(0.6, durSec * 0.6));
      lfo.connect(lfoGain);
      oscillators.forEach(function (osc) { lfoGain.connect(osc.detune); });
      lfo.start(when);
      lfo.stop(stopAt);
    }
    return {
      stop: function (atTime) {
        var t = Math.max(ctx.currentTime, atTime || ctx.currentTime);
        try {
          gain.gain.cancelScheduledValues(t);
          gain.gain.setTargetAtTime(0.0001, t, 0.03);
          oscillators.forEach(function (osc) {
            try { osc.stop(t + 0.25); } catch (e) { /* 已停止 */ }
          });
        } catch (e) { /* 節點已釋放 */ }
      }
    };
  }
  /* 後備鼓聲：依 GM 音高合成 */
  function fallbackDrumHit(engine, pitch, velocity, when, destination) {
    var ctx = engine.ctx;
    var level = velToGain(velocity);
    var voice = drumVoiceByMidi(pitch);
    var id = voice ? voice.id : 'kick';
    function noiseSource(dur) {
      var src = ctx.createBufferSource();
      src.buffer = engine.noiseBuffer;
      src.loop = true;
      src.start(when, Math.random() * 1.5);
      src.stop(when + dur + 0.05);
      return src;
    }
    function envGain(peak, decay) {
      var g = ctx.createGain();
      g.gain.setValueAtTime(peak, when);
      g.gain.exponentialRampToValueAtTime(0.0001, when + decay);
      g.connect(destination);
      return g;
    }
    function tone(type, fromFreq, toFreq, peak, decay) {
      var osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(fromFreq, when);
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, toFreq), when + decay * 0.8);
      osc.connect(envGain(peak, decay));
      osc.start(when);
      osc.stop(when + decay + 0.05);
    }
    function noiseHit(filterType, freq, q, peak, decay) {
      var filter = ctx.createBiquadFilter();
      filter.type = filterType;
      filter.frequency.value = freq;
      filter.Q.value = q;
      filter.connect(envGain(peak, decay));
      noiseSource(decay).connect(filter);
    }
    switch (id) {
      case 'kick':
        tone('sine', 150, 42, level * 0.95, 0.42);
        noiseHit('highpass', 1200, 0.7, level * 0.18, 0.03);
        break;
      case 'snare':
        noiseHit('bandpass', 1900, 0.8, level * 0.55, 0.18);
        tone('triangle', 196, 150, level * 0.4, 0.11);
        break;
      case 'clap':
        [0, 0.012, 0.024].forEach(function (offset) {
          var g = ctx.createGain();
          g.gain.setValueAtTime(level * 0.4, when + offset);
          g.gain.exponentialRampToValueAtTime(0.0001, when + offset + 0.09);
          g.connect(destination);
          var filter = ctx.createBiquadFilter();
          filter.type = 'bandpass';
          filter.frequency.value = 1100;
          filter.Q.value = 1.6;
          filter.connect(g);
          var src = ctx.createBufferSource();
          src.buffer = engine.noiseBuffer;
          src.loop = true;
          src.connect(filter);
          src.start(when + offset, Math.random());
          src.stop(when + offset + 0.16);
        });
        noiseHit('bandpass', 1100, 1.4, level * 0.3, 0.32);
        break;
      case 'hat-closed':
        noiseHit('highpass', 7800, 0.7, level * 0.32, 0.055);
        break;
      case 'hat-open':
        noiseHit('highpass', 7600, 0.7, level * 0.3, 0.42);
        break;
      case 'tom-low': tone('sine', 130, 82, level * 0.7, 0.4); break;
      case 'tom-mid': tone('sine', 165, 104, level * 0.7, 0.36); break;
      case 'tom-high': tone('sine', 210, 138, level * 0.68, 0.32); break;
      case 'crash':
        noiseHit('highpass', 5200, 0.6, level * 0.42, 1.5);
        noiseHit('bandpass', 9000, 0.8, level * 0.2, 0.9);
        break;
      case 'ride':
        noiseHit('highpass', 8600, 0.7, level * 0.22, 0.55);
        tone('square', 6200, 6100, level * 0.03, 0.3);
        break;
      case 'shaker':
        noiseHit('bandpass', 6200, 1.1, level * 0.26, 0.09);
        break;
      case 'cowbell':
        tone('square', 587, 580, level * 0.16, 0.32);
        tone('square', 845, 838, level * 0.13, 0.26);
        break;
      default:
        tone('sine', midiToFreq(pitch), midiToFreq(pitch) * 0.6, level * 0.5, 0.25);
    }
  }
  /* 後備效果節點：回傳 {input, output, dispose} */
  function fallbackEffectNode(engine, effect) {
    var ctx = engine.ctx;
    var params = effect.params || {};
    var input = ctx.createGain();
    var output = ctx.createGain();
    var nodes = [input, output];
    var mix = clamp01(isNum(params.mix) ? params.mix : 0.3);
    function wetDry(wetNode) {
      var dry = ctx.createGain();
      var wet = ctx.createGain();
      dry.gain.value = 1 - mix * 0.6;
      wet.gain.value = mix;
      input.connect(dry); dry.connect(output);
      input.connect(wetNode);
      wetNode.connect(wet); wet.connect(output);
      nodes.push(dry, wet);
    }
    switch (effect.type) {
      case 'eq': {
        var low = ctx.createBiquadFilter();
        low.type = 'lowshelf'; low.frequency.value = 220;
        low.gain.value = clamp(params.low || 0, -15, 15);
        var mid = ctx.createBiquadFilter();
        mid.type = 'peaking'; mid.frequency.value = clamp(params.midFreq || 1000, 200, 6000);
        mid.Q.value = 0.9; mid.gain.value = clamp(params.mid || 0, -15, 15);
        var high = ctx.createBiquadFilter();
        high.type = 'highshelf'; high.frequency.value = 5200;
        high.gain.value = clamp(params.high || 0, -15, 15);
        input.connect(low); low.connect(mid); mid.connect(high); high.connect(output);
        nodes.push(low, mid, high);
        break;
      }
      case 'delay': {
        var delay = ctx.createDelay(2);
        delay.delayTime.value = clamp(params.time || 0.28, 0.02, 1.2);
        var feedback = ctx.createGain();
        feedback.gain.value = clamp(params.feedback || 0.35, 0, 0.85);
        var damp = ctx.createBiquadFilter();
        damp.type = 'lowpass'; damp.frequency.value = 4200;
        delay.connect(damp); damp.connect(feedback); feedback.connect(delay);
        wetDry(delay);
        /* wetDry 已接 input->delay 與 delay->wet，補上回授路徑即可 */
        nodes.push(delay, feedback, damp);
        break;
      }
      case 'reverb': {
        var convolver = ctx.createConvolver();
        convolver.buffer = createImpulseBuffer(ctx,
          clamp(params.size || 2.2, 0.2, 6), clamp01(params.damping == null ? 0.4 : params.damping));
        wetDry(convolver);
        nodes.push(convolver);
        break;
      }
      case 'chorus': {
        var chorusDelay = ctx.createDelay(0.1);
        chorusDelay.delayTime.value = 0.018;
        var lfo = ctx.createOscillator();
        lfo.frequency.value = clamp(params.rate || 1.4, 0.1, 8);
        var lfoGain = ctx.createGain();
        lfoGain.gain.value = 0.004 + clamp01(params.depth == null ? 0.45 : params.depth) * 0.008;
        lfo.connect(lfoGain); lfoGain.connect(chorusDelay.delayTime);
        lfo.start();
        wetDry(chorusDelay);
        nodes.push(chorusDelay, lfo, lfoGain);
        break;
      }
      case 'distortion': {
        var shaper = ctx.createWaveShaper();
        var drive = clamp(params.drive || 28, 0, 100);
        var curve = new Float32Array(512);
        var k = drive * 1.6;
        for (var i = 0; i < 512; i++) {
          var x = i / 256 - 1;
          curve[i] = (1 + k) * x / (1 + k * Math.abs(x));
        }
        shaper.curve = curve;
        var toneFilter = ctx.createBiquadFilter();
        toneFilter.type = 'lowpass';
        toneFilter.frequency.value = 900 + clamp01(params.tone == null ? 0.55 : params.tone) * 7000;
        shaper.connect(toneFilter);
        var dry2 = ctx.createGain(); dry2.gain.value = 1 - mix;
        var wet2 = ctx.createGain(); wet2.gain.value = mix;
        input.connect(dry2); dry2.connect(output);
        input.connect(shaper); toneFilter.connect(wet2); wet2.connect(output);
        nodes.push(shaper, toneFilter, dry2, wet2);
        break;
      }
      case 'compressor': {
        var comp = ctx.createDynamicsCompressor();
        comp.threshold.value = clamp(params.threshold == null ? -18 : params.threshold, -48, 0);
        comp.ratio.value = clamp(params.ratio || 4, 1, 20);
        comp.attack.value = clamp(params.attack || 0.01, 0.001, 0.3);
        comp.release.value = clamp(params.release || 0.24, 0.02, 1);
        input.connect(comp); comp.connect(output);
        nodes.push(comp);
        break;
      }
      case 'filter': {
        var filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = clamp(params.cutoff || 3200, 60, 16000);
        filter.Q.value = clamp(params.resonance || 1.2, 0.1, 20);
        if (params.lfoRate > 0.05) {
          var fLfo = ctx.createOscillator();
          fLfo.frequency.value = clamp(params.lfoRate, 0, 12);
          var fGain = ctx.createGain();
          fGain.gain.value = filter.frequency.value *
            clamp01(params.lfoDepth == null ? 0.3 : params.lfoDepth) * 0.7;
          fLfo.connect(fGain); fGain.connect(filter.frequency);
          fLfo.start();
          nodes.push(fLfo, fGain);
        }
        input.connect(filter); filter.connect(output);
        nodes.push(filter);
        break;
      }
      case 'tremolo': {
        var tremGain = ctx.createGain();
        var depth = clamp01(params.depth == null ? 0.5 : params.depth);
        tremGain.gain.value = 1 - depth * 0.5;
        var tLfo = ctx.createOscillator();
        tLfo.frequency.value = clamp(params.rate || 5, 0.5, 16);
        var tGain = ctx.createGain();
        tGain.gain.value = depth * 0.5;
        tLfo.connect(tGain); tGain.connect(tremGain.gain);
        tLfo.start();
        input.connect(tremGain); tremGain.connect(output);
        nodes.push(tremGain, tLfo, tGain);
        break;
      }
      case 'bitcrush': {
        var crush = ctx.createWaveShaper();
        var bits = clamp(Math.round(params.bits || 8), 2, 16);
        var levels = Math.pow(2, bits);
        var crushCurve = new Float32Array(1024);
        for (var j = 0; j < 1024; j++) {
          var cx = j / 512 - 1;
          crushCurve[j] = Math.round(cx * levels / 2) / (levels / 2);
        }
        crush.curve = crushCurve;
        var dry3 = ctx.createGain(); dry3.gain.value = 1 - mix;
        var wet3 = ctx.createGain(); wet3.gain.value = mix;
        input.connect(dry3); dry3.connect(output);
        input.connect(crush); crush.connect(wet3); wet3.connect(output);
        nodes.push(crush, dry3, wet3);
        break;
      }
      default:
        input.connect(output);
    }
    return {
      input: input,
      output: output,
      dispose: function () {
        nodes.forEach(function (node) {
          try { if (node.stop) node.stop(); } catch (e) { /* 已停止 */ }
          try { node.disconnect(); } catch (e) { /* 已斷開 */ }
        });
      }
    };
  }
  function buildEffectNode(engine, effect) {
    var fx = dawModule('effects');
    if (fx && typeof fx.create === 'function') {
      try {
        var node = fx.create(engine.ctx, effect.type, effect.params);
        if (node && node.input && node.output) {
          return {
            input: node.input, output: node.output,
            dispose: function () {
              try { if (node.dispose) node.dispose(); } catch (e) { /* ignore */ }
              try { node.input.disconnect(); } catch (e) { /* ignore */ }
              try { node.output.disconnect(); } catch (e) { /* ignore */ }
            }
          };
        }
        if (node && typeof node.connect === 'function') {
          return {
            input: node, output: node,
            dispose: function () { try { node.disconnect(); } catch (e) { /* ignore */ } }
          };
        }
      } catch (e) { /* 落回內建 */ }
    }
    return fallbackEffectNode(engine, effect);
  }


  /* ================================================================ */
  /* 音訊引擎：AudioContext、音軌鏈、排程器、節拍器                     */
  /* ================================================================ */

  function createEngine(state) {
    var engine = {
      ctx: null,
      master: null,
      masterPan: null,
      analyser: null,
      analyserL: null,
      analyserR: null,
      compressor: null,
      noiseBuffer: null,
      trackNodes: {},      /* trackId -> {input, gain, pan, analyser, fxNodes, sends} */
      busNodes: {},
      playing: false,
      recording: false,
      startCtxTime: 0,     /* 播放起點對應的 ctx 時間 */
      startTick: 0,        /* 播放起點 tick */
      nextTickToSchedule: 0,
      schedulerTimer: null,
      countInBeatsLeft: 0,
      activeVoices: [],    /* {stop, endTime} */
      liveVoices: {},      /* pitch -> voice（鍵盤即時演奏） */
      lastScheduledTick: -1,
      metronomeNextBeat: -1,
      disposed: false
    };

    engine.ensureContext = function () {
      if (engine.ctx) {
        if (engine.ctx.state === 'suspended') engine.ctx.resume();
        return engine.ctx;
      }
      var AC = (typeof window !== 'undefined') &&
        (window.AudioContext || window.webkitAudioContext);
      if (!AC) return null;
      var ctx = new AC({ latencyHint: 'interactive' });
      engine.ctx = ctx;
      engine.noiseBuffer = createNoiseBuffer(ctx, 2);
      engine.analyser = ctx.createAnalyser();
      engine.analyser.fftSize = 2048;
      engine.analyser.smoothingTimeConstant = 0.72;
      engine.compressor = ctx.createDynamicsCompressor();
      engine.compressor.threshold.value = -6;
      engine.compressor.ratio.value = 6;
      engine.compressor.attack.value = 0.004;
      engine.compressor.release.value = 0.18;
      engine.master = ctx.createGain();
      engine.master.gain.value = state.project.master.volume;
      engine.masterPan = ctx.createStereoPanner ?
        ctx.createStereoPanner() : ctx.createGain();
      if (engine.masterPan.pan) engine.masterPan.pan.value = state.project.master.pan;
      engine.master.connect(engine.masterPan);
      engine.masterPan.connect(engine.compressor);
      engine.compressor.connect(engine.analyser);
      engine.analyser.connect(ctx.destination);
      /* 立體聲分離分析（左右聲道電平） */
      try {
        var splitter = ctx.createChannelSplitter(2);
        engine.analyserL = ctx.createAnalyser();
        engine.analyserR = ctx.createAnalyser();
        engine.analyserL.fftSize = 512;
        engine.analyserR.fftSize = 512;
        engine.compressor.connect(splitter);
        splitter.connect(engine.analyserL, 0);
        splitter.connect(engine.analyserR, 1);
      } catch (e) { /* 單聲道環境略過 */ }
      engine.rebuildAllChains();
      return ctx;
    };

    engine.dispose = function () {
      engine.stop(true);
      engine.disposed = true;
      Object.keys(engine.trackNodes).forEach(function (id) {
        engine.disposeTrackChain(id);
      });
      Object.keys(engine.busNodes).forEach(function (id) {
        var bus = engine.busNodes[id];
        bus.fxNodes.forEach(function (n) { n.dispose(); });
        try { bus.input.disconnect(); } catch (e) { /* ignore */ }
        try { bus.gain.disconnect(); } catch (e) { /* ignore */ }
      });
      engine.busNodes = {};
      if (engine.ctx) {
        var ctx = engine.ctx;
        engine.ctx = null;
        try {
          if (ctx.close) ctx.close();
          else if (ctx.suspend) ctx.suspend();
        } catch (e) { /* ignore */ }
      }
    };

    /* ---- 匯流排（殘響 / 延遲 send） ---- */
    engine.ensureBus = function (busId) {
      if (!engine.ctx) return null;
      if (engine.busNodes[busId]) return engine.busNodes[busId];
      var ctx = engine.ctx;
      var busDef = state.project.buses.find(function (b) { return b.id === busId; }) ||
        { id: busId, volume: 0.7, pan: 0, mute: false };
      var input = ctx.createGain();
      var gain = ctx.createGain();
      gain.gain.value = busDef.mute ? 0 : busDef.volume;
      var pan = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain();
      if (pan.pan) pan.pan.value = busDef.pan || 0;
      var fxNodes = [];
      var effect = busId === 'delay' ?
        { type: 'delay', params: { time: 60 / state.project.bpm * 0.75, feedback: 0.38, mix: 1 } } :
        { type: 'reverb', params: { size: 2.4, damping: 0.45, mix: 1 } };
      var fxNode = buildEffectNode(engine, effect);
      fxNodes.push(fxNode);
      input.connect(fxNode.input);
      fxNode.output.connect(gain);
      gain.connect(pan);
      pan.connect(engine.master);
      engine.busNodes[busId] = { input: input, gain: gain, pan: pan, fxNodes: fxNodes };
      return engine.busNodes[busId];
    };
    engine.updateBus = function (busId) {
      var node = engine.busNodes[busId];
      var busDef = state.project.buses.find(function (b) { return b.id === busId; });
      if (!node || !busDef || !engine.ctx) return;
      var t = engine.ctx.currentTime;
      node.gain.gain.setTargetAtTime(busDef.mute ? 0 : busDef.volume, t, 0.03);
      if (node.pan.pan) node.pan.pan.setTargetAtTime(busDef.pan || 0, t, 0.03);
    };

    /* ---- 音軌訊號鏈：input -> fx... -> gain -> pan -> master (+sends) ---- */
    engine.disposeTrackChain = function (trackId) {
      var node = engine.trackNodes[trackId];
      if (!node) return;
      node.fxNodes.forEach(function (n) { n.dispose(); });
      [node.input, node.gain, node.pan, node.analyser,
        node.sendReverb, node.sendDelay].forEach(function (n) {
        try { if (n) n.disconnect(); } catch (e) { /* ignore */ }
      });
      delete engine.trackNodes[trackId];
    };
    engine.buildTrackChain = function (track) {
      if (!engine.ctx) return null;
      engine.disposeTrackChain(track.id);
      var ctx = engine.ctx;
      var input = ctx.createGain();
      var gain = ctx.createGain();
      gain.gain.value = track.volume;
      var pan = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain();
      if (pan.pan) pan.pan.value = track.pan;
      var analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.55;
      var fxNodes = [];
      var head = input;
      track.effects.forEach(function (effect) {
        if (effect.bypass) return;
        var node = buildEffectNode(engine, effect);
        fxNodes.push(node);
        head.connect(node.input);
        head = node.output;
      });
      head.connect(gain);
      gain.connect(analyser);
      analyser.connect(pan);
      pan.connect(engine.master);
      var sendReverb = ctx.createGain();
      sendReverb.gain.value = track.sends.reverb;
      var sendDelay = ctx.createGain();
      sendDelay.gain.value = track.sends.delay;
      gain.connect(sendReverb);
      gain.connect(sendDelay);
      var reverbBus = engine.ensureBus('reverb');
      var delayBus = engine.ensureBus('delay');
      if (reverbBus) sendReverb.connect(reverbBus.input);
      if (delayBus) sendDelay.connect(delayBus.input);
      engine.trackNodes[track.id] = {
        input: input, gain: gain, pan: pan, analyser: analyser,
        fxNodes: fxNodes, sendReverb: sendReverb, sendDelay: sendDelay
      };
      return engine.trackNodes[track.id];
    };
    engine.rebuildAllChains = function () {
      if (!engine.ctx) return;
      var alive = {};
      state.project.tracks.forEach(function (track) {
        alive[track.id] = true;
        engine.buildTrackChain(track);
      });
      Object.keys(engine.trackNodes).forEach(function (id) {
        if (!alive[id]) engine.disposeTrackChain(id);
      });
      state.project.buses.forEach(function (bus) {
        engine.ensureBus(bus.id);
        engine.updateBus(bus.id);
      });
      engine.updateMaster();
    };
    engine.updateTrackMix = function (track) {
      var node = engine.trackNodes[track.id];
      if (!node || !engine.ctx) return;
      var t = engine.ctx.currentTime;
      node.gain.gain.setTargetAtTime(track.volume, t, 0.025);
      if (node.pan.pan) node.pan.pan.setTargetAtTime(track.pan, t, 0.025);
      node.sendReverb.gain.setTargetAtTime(track.sends.reverb, t, 0.025);
      node.sendDelay.gain.setTargetAtTime(track.sends.delay, t, 0.025);
    };
    engine.updateMaster = function () {
      if (!engine.ctx || !engine.master) return;
      var t = engine.ctx.currentTime;
      engine.master.gain.setTargetAtTime(state.project.master.volume, t, 0.025);
      if (engine.masterPan.pan) {
        engine.masterPan.pan.setTargetAtTime(state.project.master.pan, t, 0.025);
      }
    };
    engine.trackInput = function (track) {
      if (!engine.ctx) return null;
      var node = engine.trackNodes[track.id] || engine.buildTrackChain(track);
      return node ? node.input : engine.master;
    };

    /* ---- 單音播放（外部 synth/drums/sampler 優先） ---- */
    engine.playNote = function (track, pitch, velocity, when, durSec) {
      if (!engine.ctx) return null;
      var destination = engine.trackInput(track);
      var voice = null;
      if (track.type === 'drum' || track.instrument === 'drums') {
        var drums = dawModule('drums');
        var played = false;
        if (drums) {
          try {
            if (typeof drums.trigger === 'function') {
              drums.trigger(engine.ctx, destination, pitch, velocity, when);
              played = true;
            } else if (typeof drums.hit === 'function') {
              var voiceDef = drumVoiceByMidi(pitch);
              drums.hit(engine.ctx, destination, voiceDef ? voiceDef.id : pitch, velocity, when);
              played = true;
            } else if (typeof drums.play === 'function') {
              drums.play(engine.ctx, destination, pitch, velocity, when);
              played = true;
            }
          } catch (e) { played = false; }
        }
        if (!played) fallbackDrumHit(engine, pitch, velocity, when, destination);
        return null;
      }
      var sampler = dawModule('sampler');
      if (sampler && typeof sampler.playNote === 'function' &&
          track.instrument && track.instrument.indexOf('sample') === 0) {
        try {
          voice = sampler.playNote(engine.ctx, destination, track, pitch, velocity, when, durSec);
          if (voice) return voice;
        } catch (e) { /* 落回 synth */ }
      }
      var synth = dawModule('synth');
      if (synth) {
        try {
          if (typeof synth.playNote === 'function') {
            voice = synth.playNote(engine.ctx, destination, track, pitch, velocity, when, durSec);
          } else if (typeof synth.noteOn === 'function') {
            voice = synth.noteOn(engine.ctx, destination, track.instrument,
              pitch, velocity, when, track.params);
            if (voice && typeof voice.stop !== 'function' &&
                typeof synth.noteOff === 'function') {
              var captured = voice;
              voice = {
                stop: function (at) { synth.noteOff(captured, at); }
              };
            }
            if (voice && durSec > 0) {
              var stopVoice = voice;
              var stopTimer = setTimeout(function () {
                try { stopVoice.stop(engine.ctx ? engine.ctx.currentTime : 0); }
                catch (e) { /* ignore */ }
              }, Math.max(10, (when - engine.ctx.currentTime + durSec) * 1000));
              voice = {
                stop: function (at) {
                  clearTimeout(stopTimer);
                  stopVoice.stop(at);
                }
              };
            }
          }
        } catch (e) { voice = null; }
      }
      if (!voice) {
        voice = fallbackSynthNote(engine, track, pitch, velocity, when, durSec, destination);
      }
      if (voice && voice.stop) {
        engine.activeVoices.push({ voice: voice, endTime: when + durSec + 2 });
      }
      return voice;
    };
    engine.audition = function (track, pitch, velocity) {
      if (!engine.ensureContext()) return;
      engine.playNote(track, pitch, velocity || 100, engine.ctx.currentTime + 0.01, 0.55);
    };
    engine.liveNoteOn = function (track, pitch, velocity) {
      if (!engine.ensureContext()) return;
      engine.liveNoteOff(pitch);
      var voice = engine.playNote(track, pitch, velocity || 100,
        engine.ctx.currentTime + 0.005, 30);
      if (voice) engine.liveVoices[pitch] = voice;
      if (engine.recording && state.recordTrackId === track.id) {
        state.recordPending[pitch] = {
          startTick: Math.round(engine.currentTick()),
          vel: velocity || 100
        };
      }
    };
    engine.liveNoteOff = function (pitch) {
      var voice = engine.liveVoices[pitch];
      if (voice) {
        try { voice.stop(engine.ctx ? engine.ctx.currentTime : 0); } catch (e) { /* ignore */ }
        delete engine.liveVoices[pitch];
      }
      if (engine.recording && state.recordPending[pitch]) {
        var pending = state.recordPending[pitch];
        delete state.recordPending[pitch];
        var endTick = Math.round(engine.currentTick());
        state.commitRecordedNote(pitch, pending.startTick,
          Math.max(60, endTick - pending.startTick), pending.vel);
      }
    };
    engine.allNotesOff = function () {
      Object.keys(engine.liveVoices).forEach(function (pitch) {
        engine.liveNoteOff(+pitch);
      });
      var now = engine.ctx ? engine.ctx.currentTime : 0;
      engine.activeVoices.forEach(function (entry) {
        try { entry.voice.stop(now); } catch (e) { /* ignore */ }
      });
      engine.activeVoices = [];
    };

    /* ---- 節拍器 ---- */
    engine.metronomeClick = function (when, accent) {
      if (!engine.ctx) return;
      var ctx = engine.ctx;
      var osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = accent ? 1568 : 1046;
      var gain = ctx.createGain();
      gain.gain.setValueAtTime(accent ? 0.22 : 0.13, when);
      gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.07);
      osc.connect(gain);
      gain.connect(engine.master);
      osc.start(when);
      osc.stop(when + 0.09);
    };

    /* ---- 傳輸 / 排程 ---- */
    engine.currentTick = function () {
      if (!engine.playing || !engine.ctx) return state.playheadTick;
      var elapsed = engine.ctx.currentTime - engine.startCtxTime;
      if (elapsed < 0) return engine.startTick;
      var tick = engine.startTick + secondsToTick(elapsed, state.project.bpm);
      var loop = state.project.loop;
      if (loop.on && tick >= loop.end) {
        var span = Math.max(PPQ, loop.end - loop.start);
        tick = loop.start + ((tick - loop.start) % span);
      }
      return tick;
    };
    engine.tickToCtxTime = function (tick) {
      return engine.startCtxTime +
        tickToSeconds(tick - engine.startTick, state.project.bpm);
    };
    engine.play = function (fromTick) {
      if (!engine.ensureContext()) return false;
      engine.stopSchedulerOnly();
      var project = state.project;
      var startTick = isNum(fromTick) ? fromTick : state.playheadTick;
      if (project.loop.on && (startTick < project.loop.start || startTick >= project.loop.end)) {
        startTick = project.loop.start;
      }
      engine.startTick = startTick;
      engine.nextTickToSchedule = startTick;
      engine.metronomeNextBeat = Math.ceil(startTick / ticksPerBeat(project));
      var countIn = state.countInBars || 0;
      var beatSec = 60 / project.bpm;
      var countInBeats = countIn * project.timeSig[0];
      engine.countInBeatsLeft = countInBeats;
      engine.startCtxTime = engine.ctx.currentTime + 0.08 + countInBeats * beatSec;
      if (countInBeats > 0) {
        for (var i = 0; i < countInBeats; i++) {
          var when = engine.ctx.currentTime + 0.08 + i * beatSec;
          engine.metronomeClick(when, i % project.timeSig[0] === 0);
        }
        state.status('預備拍 ' + countIn + ' 小節…');
      }
      engine.playing = true;
      engine.recording = !!state.recordArmed;
      if (engine.recording) state.beginRecording(startTick);
      engine.schedulerTimer = setInterval(engine.scheduleAhead, 25);
      engine.scheduleAhead();
      return true;
    };
    engine.scheduleAhead = function () {
      if (!engine.playing || !engine.ctx) return;
      var project = state.project;
      var horizonTime = engine.ctx.currentTime + 0.12;
      var horizonTick = engine.startTick +
        secondsToTick(horizonTime - engine.startCtxTime, project.bpm);
      if (horizonTick <= engine.nextTickToSchedule) return;
      var loop = project.loop;
      var cursor = engine.nextTickToSchedule;
      var guard = 0;
      while (cursor < horizonTick && guard++ < 64) {
        var segmentEnd = horizonTick;
        if (loop.on && cursor < loop.end && segmentEnd > loop.end) {
          segmentEnd = loop.end;
        }
        if (segmentEnd > cursor) {
          engine.scheduleSegment(cursor, segmentEnd);
          cursor = segmentEnd;
        }
        if (loop.on && cursor >= loop.end) {
          /* 循環跳回：重新錨定 startTick/startCtxTime */
          var loopSpan = Math.max(PPQ, loop.end - loop.start);
          var overshoot = horizonTick - loop.end;
          engine.startTick = loop.start;
          engine.startCtxTime = engine.tickToCtxTime(loop.end);
          horizonTick = loop.start + overshoot;
          if (horizonTick > loop.start + loopSpan) {
            horizonTick = loop.start + loopSpan;
          }
          cursor = loop.start;
          engine.metronomeNextBeat = Math.ceil(cursor / ticksPerBeat(project));
          state.onLoopWrap();
        } else {
          break;
        }
      }
      engine.nextTickToSchedule = cursor;
      /* 清理已結束的 voice 紀錄 */
      var now = engine.ctx.currentTime;
      engine.activeVoices = engine.activeVoices.filter(function (entry) {
        return entry.endTime > now;
      });
      /* 非循環且超過專案結尾：自動停止 */
      if (!project.loop.on && engine.currentTick() > projectEndTick(project) + PPQ * 4) {
        engine.pause();
        state.onPlaybackEnded();
      }
    };
    engine.scheduleSegment = function (fromTick, toTick) {
      var project = state.project;
      var events = eventsInRange(project, fromTick, toTick);
      events.forEach(function (ev) {
        var when = engine.tickToCtxTime(ev.tick);
        if (when < engine.ctx.currentTime - 0.05) when = engine.ctx.currentTime + 0.005;
        var durSec = tickToSeconds(ev.dur, project.bpm);
        engine.playNote(ev.track, ev.pitch, ev.vel, when, durSec);
      });
      if (state.metronomeOn) {
        var tpb = ticksPerBeat(project);
        var beat = Math.max(engine.metronomeNextBeat, Math.ceil(fromTick / tpb));
        while (beat * tpb < toTick) {
          var beatTick = beat * tpb;
          var when2 = engine.tickToCtxTime(beatTick);
          if (when2 >= engine.ctx.currentTime - 0.02) {
            engine.metronomeClick(when2, beat % project.timeSig[0] === 0);
          }
          beat++;
        }
        engine.metronomeNextBeat = beat;
      }
      /* 自動化：以 16 分音符解析度套用 volume/pan/cutoff */
      var autoStep = PPQ / 4;
      var firstStep = Math.ceil(fromTick / autoStep) * autoStep;
      for (var tick = firstStep; tick < toTick; tick += autoStep) {
        engine.applyAutomationAt(tick);
      }
    };
    engine.applyAutomationAt = function (tick) {
      var project = state.project;
      project.tracks.forEach(function (track) {
        var node = engine.trackNodes[track.id];
        if (!node) return;
        var when = engine.tickToCtxTime(tick);
        if (when < engine.ctx.currentTime) when = engine.ctx.currentTime;
        var auto = track.automation || {};
        if (auto.volume && auto.volume.length) {
          node.gain.gain.setValueAtTime(
            automationValue(auto.volume, tick, track.volume), when);
        }
        if (auto.pan && auto.pan.length && node.pan.pan) {
          node.pan.pan.setValueAtTime(
            automationValue(auto.pan, tick, (track.pan + 1) / 2) * 2 - 1, when);
        }
        if (auto.sendReverb && auto.sendReverb.length) {
          node.sendReverb.gain.setValueAtTime(
            automationValue(auto.sendReverb, tick, track.sends.reverb), when);
        }
        if (auto.sendDelay && auto.sendDelay.length) {
          node.sendDelay.gain.setValueAtTime(
            automationValue(auto.sendDelay, tick, track.sends.delay), when);
        }
      });
      var masterAuto = project.masterAutomation;
      if (masterAuto && masterAuto.length && engine.master) {
        var whenM = Math.max(engine.ctx.currentTime, engine.tickToCtxTime(tick));
        engine.master.gain.setValueAtTime(
          automationValue(masterAuto, tick, project.master.volume), whenM);
      }
    };
    engine.stopSchedulerOnly = function () {
      if (engine.schedulerTimer) {
        clearInterval(engine.schedulerTimer);
        engine.schedulerTimer = null;
      }
    };
    engine.pause = function () {
      if (engine.playing) state.playheadTick = Math.round(engine.currentTick());
      engine.playing = false;
      engine.recording = false;
      engine.stopSchedulerOnly();
      engine.allNotesOff();
      engine.countInBeatsLeft = 0;
    };
    engine.stop = function (resetToStart) {
      engine.pause();
      if (resetToStart) {
        state.playheadTick = state.project.loop.on ? state.project.loop.start : 0;
      }
    };
    engine.seek = function (tick) {
      var wasPlaying = engine.playing;
      var wasRecording = engine.recording;
      if (wasPlaying) engine.pause();
      state.playheadTick = Math.max(0, Math.round(tick));
      if (wasPlaying) {
        state.recordArmed = wasRecording;
        engine.play(state.playheadTick);
      }
    };
    engine.setBpm = function (bpm) {
      var project = state.project;
      var clamped = clamp(Math.round(bpm), 30, 300);
      if (engine.playing && engine.ctx) {
        var tickNow = engine.currentTick();
        project.bpm = clamped;
        engine.startTick = tickNow;
        engine.startCtxTime = engine.ctx.currentTime;
        engine.nextTickToSchedule = Math.max(engine.nextTickToSchedule, tickNow);
      } else {
        project.bpm = clamped;
      }
      return clamped;
    };
    engine.levelOf = function (analyser) {
      if (!analyser || !engine.ctx) return 0;
      var data = new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(data);
      var sum = 0;
      for (var i = 0; i < data.length; i++) {
        var v = (data[i] - 128) / 128;
        sum += v * v;
      }
      return Math.sqrt(sum / data.length);
    };
    engine.trackLevel = function (trackId) {
      var node = engine.trackNodes[trackId];
      return node ? engine.levelOf(node.analyser) : 0;
    };
    engine.masterLevel = function () {
      return engine.levelOf(engine.analyser);
    };
    return engine;
  }

  /* 離線渲染 WAV（OfflineAudioContext；exporter 模組優先） */
  function renderProjectWav(state, onProgress) {
    var exporter = dawModule('exporter');
    if (exporter && typeof exporter.exportWav === 'function') {
      try {
        var got = exporter.exportWav(state.project);
        if (got && typeof got.then === 'function') return got;
        if (got instanceof Uint8Array) return Promise.resolve(got);
        if (got instanceof ArrayBuffer) return Promise.resolve(new Uint8Array(got));
      } catch (e) { /* 落回內建 */ }
    }
    var project = state.project;
    var endTick = projectEndTick(project);
    var durationSec = tickToSeconds(endTick, project.bpm) + 1.5;
    if (durationSec > 600) {
      return Promise.reject(new Error('專案太長（超過 10 分鐘），無法離線渲染'));
    }
    var sampleRate = 44100;
    var OfflineAC = (typeof window !== 'undefined') &&
      (window.OfflineAudioContext || window.webkitOfflineAudioContext);
    if (!OfflineAC) {
      return Promise.reject(new Error('此瀏覽器不支援 OfflineAudioContext'));
    }
    var offline = new OfflineAC(2, Math.ceil(durationSec * sampleRate), sampleRate);
    var fakeState = { project: project };
    var engine = createEngine(fakeState);
    engine.ctx = offline;
    engine.noiseBuffer = createNoiseBuffer(offline, 2);
    engine.master = offline.createGain();
    engine.master.gain.value = project.master.volume;
    engine.masterPan = offline.createStereoPanner ?
      offline.createStereoPanner() : offline.createGain();
    if (engine.masterPan.pan) engine.masterPan.pan.value = project.master.pan;
    var comp = offline.createDynamicsCompressor();
    comp.threshold.value = -6;
    comp.ratio.value = 6;
    engine.master.connect(engine.masterPan);
    engine.masterPan.connect(comp);
    comp.connect(offline.destination);
    engine.analyser = offline.createAnalyser();
    engine.rebuildAllChains();
    var events = scanEvents(project, 0, endTick);
    events.forEach(function (ev, idx) {
      var when = tickToSeconds(ev.tick, project.bpm);
      var durSec = tickToSeconds(ev.dur, project.bpm);
      engine.playNote(ev.track, ev.pitch, ev.vel, when, durSec);
      if (onProgress && idx % 200 === 0) onProgress(idx / events.length * 0.5);
    });
    if (onProgress) onProgress(0.55);
    return offline.startRendering().then(function (buffer) {
      if (onProgress) onProgress(0.92);
      var channels = [];
      for (var ch = 0; ch < buffer.numberOfChannels; ch++) {
        channels.push(buffer.getChannelData(ch));
      }
      var wav = encodeWav(channels, buffer.sampleRate);
      if (onProgress) onProgress(1);
      return wav;
    });
  }


  /* ================================================================ */
  /* 主介面：狀態、選單列、傳輸列、分頁、底部鍵盤與視覺化               */
  /* ================================================================ */

  var VIEW_DEFS = [
    { id: 'arrange', name: '🎼 編曲' },
    { id: 'piano', name: '🎹 鋼琴捲簾' },
    { id: 'steps', name: '🥁 步進音序' },
    { id: 'mixer', name: '🎚 混音器' },
    { id: 'theory', name: '🎵 樂理工具' }
  ];
  var GRID_OPTIONS = [
    { value: PPQ * 4, label: '1 小節' },
    { value: PPQ * 2, label: '1/2' },
    { value: PPQ, label: '1/4' },
    { value: PPQ / 2, label: '1/8' },
    { value: PPQ / 4, label: '1/16' },
    { value: PPQ / 8, label: '1/32' },
    { value: PPQ / 3, label: '1/8 三連音' },
    { value: 0, label: '關閉吸附' }
  ];
  /* 電腦鍵盤兩列映射：下排白鍵、上排黑鍵（相對 C） */
  var KEY_MAP = {
    a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11,
    k: 12, o: 13, l: 14, p: 15, ';': 16,
    z: -12, x: -10, c: -8, v: -7, b: -5, n: -3, m: -1, ',': 0
  };
  var KEY_LABELS = {
    0: 'A', 1: 'W', 2: 'S', 3: 'E', 4: 'D', 5: 'F', 6: 'T', 7: 'G',
    8: 'Y', 9: 'H', 10: 'U', 11: 'J', 12: 'K', 13: 'O', 14: 'L', 15: 'P', 16: ';'
  };

  function notify(title, body) {
    try { if (KOS.notify) KOS.notify(title, body, '🎹'); } catch (e) { /* ignore */ }
  }
  function fsAvailable() { return !!(KOS.fs && KOS.fs.read && KOS.fs.write); }
  function ensureMusicDir() {
    if (!fsAvailable()) return false;
    try {
      var parts = MUSIC_DIR.split('/').filter(Boolean);
      var cur = '';
      parts.forEach(function (part) {
        cur += '/' + part;
        if (!KOS.fs.exists(cur)) KOS.fs.mkdir(cur);
      });
      return true;
    } catch (e) { return false; }
  }
  function listDawFiles() {
    if (!fsAvailable()) return [];
    ensureMusicDir();
    try {
      return (KOS.fs.list(MUSIC_DIR) || []).filter(function (entry) {
        var name = typeof entry === 'string' ? entry : entry.name;
        return name && /\.daw$/i.test(name);
      }).map(function (entry) {
        if (typeof entry === 'string') return { name: entry, size: null };
        return { name: entry.name, size: entry.size };
      }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    } catch (e) { return []; }
  }

  function openStudio(args, win) {
    var body = win.body;
    body.innerHTML = '';
    body.style.display = 'flex';
    body.style.flexDirection = 'column';
    body.style.height = '100%';
    body.style.overflow = 'hidden';
    body.style.position = 'relative';
    body.style.padding = '0';

    var state = {
      win: win,
      args: args || {},
      project: makeStarterProject(),
      filePath: null,
      dirty: false,
      view: 'arrange',
      playheadTick: 0,
      selectedTrackId: null,
      selectedClipId: null,
      selectedNoteIds: {},
      metronomeOn: false,
      countInBars: 0,
      recordArmed: false,
      recordTrackId: null,
      recordPending: {},
      recordClipId: null,
      octave: 4,
      velocity: 100,
      sustain: false,
      inspectorOpen: true,
      grid: PPQ / 4,
      scaleRoot: 0,
      scaleId: 'major',
      scaleSnap: false,
      chordStamp: null,
      pianoTool: 'draw',
      undoStack: [],
      redoStack: [],
      clipboard: null,
      zoomX: 0.055,          /* px per tick（編曲） */
      trackHeight: 64,
      rollZoomX: 0.09,
      rollNoteHeight: 15,
      stepTrackId: null,
      autoParam: 'volume',
      autoCurve: 'linear',
      presetSearch: '',
      presetCategory: '全部',
      theoryRoot: 0,
      theoryScale: 'major',
      theoryChord: 'maj',
      destroyed: false,
      rafId: null,
      listeners: [],
      viewCleanup: null,
      tapTimes: [],
      keysDown: {},
      lastStatus: ''
    };
    state.engine = createEngine(state);
    if (state.project.tracks.length) {
      state.selectedTrackId = state.project.tracks[1] ?
        state.project.tracks[1].id : state.project.tracks[0].id;
      var firstClip = state.project.tracks[1] && state.project.tracks[1].clips[0];
      if (firstClip) state.selectedClipId = firstClip.id;
    }

    var root = h('div', 'daw-root', null, body);
    root.tabIndex = 0;
    state.root = root;

    function addListener(target, type, handler, options) {
      target.addEventListener(type, handler, options);
      state.listeners.push({ target: target, type: type, handler: handler, options: options });
    }
    state.addListener = addListener;

    /* ---------- 狀態 / 標題 / 復原 ---------- */
    state.status = function (msg) {
      state.lastStatus = msg;
      if (state.statusMsgEl) state.statusMsgEl.textContent = msg;
    };
    state.updateTitle = function () {
      var title = '🎹 WhiskyBoss Studio — ' + state.project.name +
        (state.dirty ? ' ●' : '');
      try { win.setTitle(title); } catch (e) { /* ignore */ }
      if (state.dirtyDotEl) state.dirtyDotEl.textContent = state.dirty ? '●' : '';
      if (state.filePathEl) {
        state.filePathEl.textContent = state.filePath || '（尚未儲存）';
        state.filePathEl.title = state.filePath || '';
      }
      if (state.projectNameEl && document.activeElement !== state.projectNameEl) {
        state.projectNameEl.value = state.project.name;
      }
    };
    state.markDirty = function () {
      state.dirty = true;
      state.project.modifiedAt = new Date().toISOString();
      state.updateTitle();
    };
    state.pushUndo = function (label) {
      state.undoStack.push({
        label: label || '編輯',
        json: JSON.stringify(state.project),
        selectedTrackId: state.selectedTrackId,
        selectedClipId: state.selectedClipId
      });
      if (state.undoStack.length > 60) state.undoStack.shift();
      state.redoStack = [];
      state.refreshUndoButtons();
    };
    state.applySnapshot = function (snap) {
      state.project = normalizeProject(JSON.parse(snap.json));
      state.selectedTrackId = snap.selectedTrackId;
      state.selectedClipId = snap.selectedClipId;
      state.selectedNoteIds = {};
      if (!state.selectedTrack()) {
        state.selectedTrackId = state.project.tracks[0] ?
          state.project.tracks[0].id : null;
      }
      state.engine.rebuildAllChains();
      state.refreshTransport();
      state.renderView();
      state.markDirty();
    };
    state.undo = function () {
      if (!state.undoStack.length) { state.status('沒有可復原的動作'); return; }
      var snap = state.undoStack.pop();
      state.redoStack.push({
        label: snap.label, json: JSON.stringify(state.project),
        selectedTrackId: state.selectedTrackId, selectedClipId: state.selectedClipId
      });
      state.applySnapshot(snap);
      state.status('已復原：' + snap.label);
      state.refreshUndoButtons();
    };
    state.redo = function () {
      if (!state.redoStack.length) { state.status('沒有可重做的動作'); return; }
      var snap = state.redoStack.pop();
      state.undoStack.push({
        label: snap.label, json: JSON.stringify(state.project),
        selectedTrackId: state.selectedTrackId, selectedClipId: state.selectedClipId
      });
      state.applySnapshot(snap);
      state.status('已重做：' + snap.label);
      state.refreshUndoButtons();
    };
    state.refreshUndoButtons = function () {
      if (state.undoBtn) {
        state.undoBtn.disabled = !state.undoStack.length;
        state.undoBtn.title = state.undoStack.length ?
          '復原：' + state.undoStack[state.undoStack.length - 1].label + '（Ctrl+Z）' :
          '復原（Ctrl+Z）';
      }
      if (state.redoBtn) {
        state.redoBtn.disabled = !state.redoStack.length;
        state.redoBtn.title = state.redoStack.length ?
          '重做：' + state.redoStack[state.redoStack.length - 1].label + '（Ctrl+Shift+Z）' :
          '重做（Ctrl+Shift+Z）';
      }
    };
    state.selectedTrack = function () {
      return state.project.tracks.find(function (t) {
        return t.id === state.selectedTrackId;
      }) || null;
    };
    state.selectedClip = function () {
      var track = state.selectedTrack();
      if (track) {
        var clip = track.clips.find(function (c) { return c.id === state.selectedClipId; });
        if (clip) return { track: track, clip: clip };
      }
      for (var i = 0; i < state.project.tracks.length; i++) {
        var t = state.project.tracks[i];
        var found = t.clips.find(function (c) { return c.id === state.selectedClipId; });
        if (found) return { track: t, clip: found };
      }
      return null;
    };
    state.selectTrack = function (trackId, clipId) {
      state.selectedTrackId = trackId;
      if (clipId !== undefined) state.selectedClipId = clipId;
      state.selectedNoteIds = {};
    };
    state.onLoopWrap = function () { /* 播放頭由 rAF 同步，無需額外處理 */ };
    state.onPlaybackEnded = function () {
      state.refreshTransport();
      state.status('播放結束');
    };

    /* ---------- 錄音 ---------- */
    state.beginRecording = function (startTick) {
      var track = state.project.tracks.find(function (t) { return t.arm; }) ||
        state.selectedTrack();
      if (!track) return;
      state.recordTrackId = track.id;
      state.recordPending = {};
      var barTicks = ticksPerBar(state.project);
      var clipStart = Math.floor(startTick / barTicks) * barTicks;
      var clip = track.clips.find(function (c) {
        return clipStart >= c.start && clipStart < c.start + c.length * (c.loop || 1);
      });
      if (!clip) {
        state.pushUndo('錄音');
        clip = makeClip('錄音 ' + new Date().toLocaleTimeString('zh-TW'),
          clipStart, barTicks * 4, []);
        track.clips.push(clip);
        track.clips.sort(function (a, b) { return a.start - b.start; });
      }
      state.recordClipId = clip.id;
      state.status('🔴 錄音中：' + track.name + '（用電腦鍵盤或下方琴鍵演奏）');
    };
    state.commitRecordedNote = function (pitch, startTick, durTicks, vel) {
      var track = state.project.tracks.find(function (t) {
        return t.id === state.recordTrackId;
      });
      if (!track) return;
      var clip = track.clips.find(function (c) { return c.id === state.recordClipId; });
      if (!clip) return;
      var relStart = startTick - clip.start;
      if (relStart < 0) relStart = 0;
      if (relStart >= clip.length) {
        clip.length = Math.ceil((relStart + durTicks) / ticksPerBar(state.project)) *
          ticksPerBar(state.project);
      }
      var note = makeNote(pitch, state.grid ? snapTick(relStart, state.grid / 2) : relStart,
        durTicks, vel);
      clip.notes.push(note);
      clip.notes.sort(function (a, b) { return a.start - b.start; });
      state.markDirty();
      if (state.view === 'piano' || state.view === 'arrange') state.renderView();
    };

    /* ============================================================ */
    /* 選單列                                                        */
    /* ============================================================ */
    var menubar = h('div', 'daw-menubar', null, root);
    var logo = h('span', 'daw-logo', null, menubar);
    logo.innerHTML = '🎹 WhiskyBoss <span class="daw-logo-accent">Studio</span>';
    var openMenuEl = null;
    function closeMenu() {
      if (openMenuEl) { openMenuEl.remove(); openMenuEl = null; }
      menubar.querySelectorAll('.daw-menu-btn.daw-open').forEach(function (b) {
        b.classList.remove('daw-open');
      });
    }
    state.closeMenu = closeMenu;
    function menuButton(label, itemsFn) {
      var wrap = h('span', 'daw-menu-wrap', null, menubar);
      var button = h('button', 'daw-menu-btn', label, wrap);
      button.type = 'button';
      button.addEventListener('click', function (e) {
        e.stopPropagation();
        if (openMenuEl && openMenuEl.parentNode === wrap) { closeMenu(); return; }
        closeMenu();
        var menu = h('div', 'daw-menu', null, wrap);
        openMenuEl = menu;
        button.classList.add('daw-open');
        itemsFn().forEach(function (item) {
          if (item === '-') { h('div', 'daw-menu-sep', null, menu); return; }
          var mi = h('button', 'daw-menu-item', null, menu);
          mi.type = 'button';
          mi.disabled = !!item.disabled;
          h('span', null, item.label, mi);
          if (item.key) h('span', 'daw-menu-key', item.key, mi);
          mi.addEventListener('click', function () {
            closeMenu();
            if (item.action) item.action();
          });
        });
      });
      return button;
    }
    addListener(document, 'pointerdown', function (e) {
      if (openMenuEl && !openMenuEl.contains(e.target)) closeMenu();
    });

    menuButton('檔案', function () {
      return [
        { label: '🆕 新增專案', key: 'Ctrl+N', action: function () { confirmDiscard(state, newProject); } },
        { label: '📂 開啟專案…', key: 'Ctrl+O', action: function () { showOpenDialog(state); } },
        { label: '💾 儲存', key: 'Ctrl+S', action: function () { saveProject(state, false); } },
        { label: '💾 另存新檔…', action: function () { saveProject(state, true); } },
        '-',
        { label: '🎧 載入示範歌曲', action: function () { confirmDiscard(state, loadDemo); } },
        '-',
        { label: '⬇ 匯出 WAV 音訊', action: function () { exportWav(state); } },
        { label: '⬇ 匯出 MIDI', action: function () { exportMidiFile(state); } },
        { label: '⬆ 匯入 MIDI…', action: function () { importMidiFile(state); } },
        '-',
        { label: '⬇ 下載專案 JSON', action: function () { downloadProjectJson(state); } }
      ];
    });
    menuButton('編輯', function () {
      var sel = state.selectedClip();
      return [
        { label: '↩ 復原', key: 'Ctrl+Z', disabled: !state.undoStack.length,
          action: function () { state.undo(); } },
        { label: '↪ 重做', key: 'Ctrl+Shift+Z', disabled: !state.redoStack.length,
          action: function () { state.redo(); } },
        '-',
        { label: '✂ 在播放頭分割片段', key: 'S', disabled: !sel,
          action: function () { splitClipAtPlayhead(state); } },
        { label: '📋 複製片段', key: 'Ctrl+D', disabled: !sel,
          action: function () { duplicateSelectedClip(state); } },
        { label: '🗑 刪除片段', key: 'Del', disabled: !sel,
          action: function () { deleteSelectedClip(state); } },
        '-',
        { label: '🎯 全選音符', key: 'Ctrl+A',
          action: function () { selectAllNotes(state); } },
        { label: '🎚 量化所選音符', key: 'Q',
          action: function () { quantizeSelectedNotes(state); } }
      ];
    });
    menuButton('音軌', function () {
      return [
        { label: '➕ 新增 MIDI 音軌', action: function () { addTrack(state, 'midi'); } },
        { label: '➕ 新增鼓組音軌', action: function () { addTrack(state, 'drum'); } },
        { label: '🗑 刪除所選音軌', disabled: !state.selectedTrack(),
          action: function () { deleteSelectedTrack(state); } },
        '-',
        { label: '🔇 取消全部靜音/獨奏', action: function () {
          state.pushUndo('取消靜音/獨奏');
          state.project.tracks.forEach(function (t) { t.mute = false; t.solo = false; });
          state.renderView(); state.markDirty();
        } },
        { label: '🏷 在播放頭新增標記', key: 'M',
          action: function () { addMarkerAtPlayhead(state); } }
      ];
    });
    menuButton('檢視', function () {
      return VIEW_DEFS.map(function (view, i) {
        return {
          label: (state.view === view.id ? '✓ ' : '　') + view.name,
          key: 'F' + (i + 1),
          action: function () { state.switchView(view.id); }
        };
      }).concat([
        '-',
        { label: (state.inspectorOpen ? '✓ ' : '　') + '樂器/效果檢查器',
          action: function () {
            state.inspectorOpen = !state.inspectorOpen;
            state.renderView();
          } },
        { label: '⌨ 快捷鍵一覽', action: function () { showShortcutsDialog(state); } },
        { label: 'ℹ 關於 WhiskyBoss Studio', action: function () { showAboutDialog(state); } }
      ]);
    });

    state.projectNameEl = textEl(state.project.name, menubar, function (value) {
      var name = value.trim() || '未命名專案';
      state.project.name = name;
      state.markDirty();
      state.status('專案更名為「' + name + '」');
    }, 'daw-project-name');
    state.projectNameEl.title = '專案名稱（點按編輯）';
    state.dirtyDotEl = h('span', 'daw-dirty-dot', '', menubar);
    state.filePathEl = h('span', 'daw-filepath', '（尚未儲存）', menubar);
    h('span', 'daw-menubar-spacer', null, menubar);
    state.undoBtn = iconBtn('↩', menubar, function () { state.undo(); }, '復原（Ctrl+Z）');
    state.redoBtn = iconBtn('↪', menubar, function () { state.redo(); }, '重做（Ctrl+Shift+Z）');
    iconBtn('💾', menubar, function () { saveProject(state, false); }, '儲存專案（Ctrl+S）');
    iconBtn('🎧', menubar, function () { confirmDiscard(state, loadDemo); }, '載入示範歌曲');

    /* ============================================================ */
    /* 傳輸列                                                        */
    /* ============================================================ */
    var transport = h('div', 'daw-transport', null, root);
    state.stopBtn = btn('⏹', transport, function () {
      state.engine.stop(true);
      state.refreshTransport();
      state.status('已停止，回到起點');
    }, '停止並回到起點', 'daw-btn daw-transport-btn');
    state.playBtn = btn('▶', transport, function () { togglePlay(state); },
      '播放 / 暫停（空白鍵）', 'daw-btn daw-transport-btn');
    state.recordBtn = btn('●', transport, function () {
      state.recordArmed = !state.recordArmed;
      var track = state.selectedTrack();
      if (state.recordArmed && track && !state.project.tracks.some(function (t) { return t.arm; })) {
        track.arm = true;
      }
      state.refreshTransport();
      state.renderView();
      state.status(state.recordArmed ?
        '錄音待命：按播放開始錄音（紅色 ● 音軌）' : '錄音待命已取消');
    }, '錄音待命', 'daw-btn daw-transport-btn');
    btn('⏮', transport, function () { jumpToMarker(state, -1); },
      '上一個標記', 'daw-btn daw-transport-btn');
    btn('⏭', transport, function () { jumpToMarker(state, 1); },
      '下一個標記', 'daw-btn daw-transport-btn');

    var lcd = h('div', 'daw-lcd', null, transport);
    var lcdLeft = h('span', null, null, lcd);
    h('span', 'daw-lcd-label', '小節.拍.TICK ', lcdLeft);
    state.lcdPosEl = h('span', 'daw-lcd-pos', '1.1.000', lcdLeft);
    state.lcdSecEl = h('span', 'daw-lcd-sec', '0:00.0', lcd);
    state.countInEl = h('span', 'daw-countin-badge', '', transport);

    sepV(transport);
    var bpmBox = h('span', 'daw-bpm-box', null, transport);
    labelEl('BPM', bpmBox);
    state.bpmInput = numberEl(state.project.bpm, bpmBox, function (value) {
      if (isNum(value)) setBpm(state, value, true);
    }, 'daw-input daw-bpm-input', '速度（每分鐘拍數）');
    state.bpmInput.min = 30; state.bpmInput.max = 300;
    state.bpmSlider = rangeEl(40, 220, 1, state.project.bpm, bpmBox, function (value) {
      setBpm(state, value, false);
    }, 'daw-range daw-range-amber daw-bpm-slider', '速度滑桿');
    state.tapBtn = btn('TAP', bpmBox, function () { tapTempo(state); },
      '點按測速：連續點擊以測量 BPM', 'daw-btn daw-small daw-tap-btn');

    sepV(transport);
    labelEl('拍號', transport);
    state.sigSelect = selectEl([
      { value: '4/4', label: '4/4' }, { value: '3/4', label: '3/4' },
      { value: '6/8', label: '6/8' }, { value: '2/4', label: '2/4' },
      { value: '5/4', label: '5/4' }, { value: '7/8', label: '7/8' },
      { value: '12/8', label: '12/8' }
    ], '4/4', transport, function (value) {
      var parts = value.split('/');
      state.pushUndo('變更拍號');
      state.project.timeSig = [+parts[0], +parts[1]];
      state.markDirty();
      state.renderView();
      state.status('拍號改為 ' + value);
    }, 'daw-select daw-sig-select', '拍號');

    state.metronomeBtn = btn('🕰 節拍器', transport, function () {
      state.metronomeOn = !state.metronomeOn;
      state.refreshTransport();
      state.status(state.metronomeOn ? '節拍器開啟' : '節拍器關閉');
    }, '節拍器開關', 'daw-btn daw-small');
    labelEl('預備拍', transport);
    state.countInSelect = selectEl([
      { value: 0, label: '關' }, { value: 1, label: '1 小節' },
      { value: 2, label: '2 小節' }, { value: 4, label: '4 小節' }
    ], 0, transport, function (value) {
      state.countInBars = +value;
      state.status(state.countInBars ?
        '播放前預備 ' + state.countInBars + ' 小節' : '預備拍關閉');
    }, 'daw-select', '預備拍（Count-in）');
    state.loopBtn = btn('🔁 循環', transport, function () {
      state.project.loop.on = !state.project.loop.on;
      state.refreshTransport();
      state.renderView();
      state.markDirty();
      state.status(state.project.loop.on ?
        '循環開啟：' + formatPosition(state.project.loop.start, state.project) +
        ' → ' + formatPosition(state.project.loop.end, state.project) : '循環關閉');
    }, '循環播放開關（L）', 'daw-btn daw-small');
    btn('⤴ 設循環=選取片段', transport, function () {
      var sel = state.selectedClip();
      if (!sel) { state.status('請先選取一個片段'); return; }
      state.project.loop = {
        on: true,
        start: sel.clip.start,
        end: sel.clip.start + sel.clip.length * (sel.clip.loop || 1)
      };
      state.refreshTransport();
      state.renderView();
      state.markDirty();
      state.status('循環範圍已設為片段「' + sel.clip.name + '」');
    }, '把循環範圍設為所選片段', 'daw-btn daw-small');

    sepV(transport);
    var swingBox = h('span', 'daw-swing-box', null, transport);
    labelEl('Swing', swingBox);
    state.swingSlider = rangeEl(0, 75, 1, 0, swingBox, function (value) {
      state.project.swing = value / 100;
      state.swingValEl.textContent = value + '%';
      state.markDirty();
    }, 'daw-range daw-swing-slider', '搖擺量（奇數十六分音符延遲）');
    state.swingValEl = h('span', 'daw-swing-val', '0%', swingBox);

    h('span', 'daw-menubar-spacer', null, transport);
    var masterBox = h('span', 'daw-master-vol', null, transport);
    labelEl('🔊 主音量', masterBox);
    state.masterSlider = rangeEl(0, 100, 1,
      Math.round(state.project.master.volume * 100), masterBox, function (value) {
        state.project.master.volume = value / 100;
        state.masterValEl.textContent = fmtDb(state.project.master.volume);
        state.engine.ensureContext();
        state.engine.updateMaster();
        state.markDirty();
      }, 'daw-range daw-master-slider', '主音量');
    state.masterValEl = h('span', 'daw-master-val',
      fmtDb(state.project.master.volume), masterBox);

    state.refreshTransport = function () {
      var playing = state.engine.playing;
      state.playBtn.textContent = playing ? '⏸' : '▶';
      state.playBtn.classList.toggle('daw-playing', playing);
      state.playBtn.title = playing ? '暫停（空白鍵）' : '播放（空白鍵）';
      state.recordBtn.classList.toggle('daw-rec-armed',
        state.recordArmed || state.engine.recording);
      state.metronomeBtn.classList.toggle('daw-on', state.metronomeOn);
      state.loopBtn.classList.toggle('daw-on', state.project.loop.on);
      if (document.activeElement !== state.bpmInput) {
        state.bpmInput.value = state.project.bpm;
      }
      state.bpmSlider.value = clamp(state.project.bpm, 40, 220);
      state.sigSelect.value = state.project.timeSig.join('/');
      state.swingSlider.value = Math.round(state.project.swing * 100);
      state.swingValEl.textContent = Math.round(state.project.swing * 100) + '%';
      state.masterSlider.value = Math.round(state.project.master.volume * 100);
      state.masterValEl.textContent = fmtDb(state.project.master.volume);
      state.updatePositionDisplay();
      state.updateTitle();
    };
    state.updatePositionDisplay = function () {
      var tick = state.engine.playing ? state.engine.currentTick() : state.playheadTick;
      state.lcdPosEl.textContent = formatPosition(tick, state.project);
      state.lcdSecEl.textContent = fmtSeconds(tickToSeconds(tick, state.project.bpm));
      if (state.engine.playing && state.engine.ctx &&
          state.engine.ctx.currentTime < state.engine.startCtxTime) {
        var remain = state.engine.startCtxTime - state.engine.ctx.currentTime;
        var beatSec = 60 / state.project.bpm;
        state.countInEl.textContent = String(Math.ceil(remain / beatSec));
      } else {
        state.countInEl.textContent = '';
      }
    };

    /* ============================================================ */
    /* 分頁列                                                        */
    /* ============================================================ */
    var tabsBar = h('div', 'daw-tabs', null, root);
    state.tabButtons = {};
    VIEW_DEFS.forEach(function (view) {
      var tab = h('button', 'daw-tab', view.name, tabsBar);
      tab.type = 'button';
      tab.addEventListener('click', function () { state.switchView(view.id); });
      state.tabButtons[view.id] = tab;
    });
    h('span', 'daw-tabs-spacer', null, tabsBar);
    var tabsTools = h('span', 'daw-tabs-tools', null, tabsBar);
    labelEl('吸附', tabsTools);
    state.gridSelect = selectEl(GRID_OPTIONS.map(function (g) {
      return { value: g.value, label: g.label };
    }), state.grid, tabsTools, function (value) {
      state.grid = +value;
      state.status(state.grid ? '吸附格線：' +
        GRID_OPTIONS.find(function (g) { return g.value === state.grid; }).label :
        '吸附關閉');
      state.renderView();
    }, 'daw-select', '編輯吸附格線');
    state.inspectorBtn = btn('🎛 檢查器', tabsTools, function () {
      state.inspectorOpen = !state.inspectorOpen;
      state.inspectorBtn.classList.toggle('daw-on', state.inspectorOpen);
      state.renderView();
    }, '顯示/隱藏樂器與效果檢查器', 'daw-btn daw-small daw-on');

    /* 主區域 + 檢查器 */
    var main = h('div', 'daw-main', null, root);
    state.viewContainer = h('div', 'daw-view', null, main);
    state.inspectorEl = h('aside', 'daw-inspector', null, main);

    state.switchView = function (viewId) {
      state.view = viewId;
      Object.keys(state.tabButtons).forEach(function (id) {
        state.tabButtons[id].classList.toggle('daw-active', id === viewId);
      });
      state.renderView();
    };
    state.renderView = function () {
      if (state.destroyed) return;
      if (state.viewCleanup) {
        try { state.viewCleanup(); } catch (e) { /* ignore */ }
        state.viewCleanup = null;
      }
      state.viewContainer.innerHTML = '';
      state.inspectorEl.classList.toggle('daw-hidden', !state.inspectorOpen);
      if (state.view === 'arrange') renderArrangeView(state);
      else if (state.view === 'piano') renderPianoView(state);
      else if (state.view === 'steps') renderStepsView(state);
      else if (state.view === 'mixer') renderMixerView(state);
      else if (state.view === 'theory') renderTheoryView(state);
      renderInspector(state);
      state.refreshUndoButtons();
    };

    /* ============================================================ */
    /* 底部：視覺化 + 螢幕鍵盤 + 狀態列                               */
    /* ============================================================ */
    var bottom = h('div', 'daw-bottom', null, root);
    var bottomRow = h('div', 'daw-bottom-row', null, bottom);
    var vizBox = h('div', 'daw-viz-box', null, bottomRow);
    var vizCanvases = h('div', 'daw-viz-canvases', null, vizBox);
    state.spectrumCanvas = canvasEl(vizCanvases, 'daw-viz-canvas');
    state.scopeCanvas = canvasEl(vizCanvases, 'daw-viz-canvas');
    state.stereoCanvas = canvasEl(vizCanvases, 'daw-viz-canvas');
    var vizLabels = h('div', 'daw-viz-labels', null, vizBox);
    h('span', null, '頻譜', vizLabels);
    h('span', null, '波形', vizLabels);
    h('span', null, '立體聲', vizLabels);

    var keyboardBox = h('div', 'daw-keyboard-box', null, bottomRow);
    var kbTools = h('div', 'daw-keyboard-tools', null, keyboardBox);
    labelEl('🎹 演奏鍵盤', kbTools);
    btn('◀ 八度', kbTools, function () { shiftOctave(state, -1); },
      '降低八度（Z）', 'daw-btn daw-small');
    state.octaveEl = h('span', 'daw-octave-val', 'C4', kbTools);
    btn('八度 ▶', kbTools, function () { shiftOctave(state, 1); },
      '升高八度（X）', 'daw-btn daw-small');
    labelEl('力度', kbTools);
    state.velocitySlider = rangeEl(20, 127, 1, state.velocity, kbTools, function (value) {
      state.velocity = Math.round(value);
      state.velocityValEl.textContent = String(state.velocity);
    }, 'daw-range', '鍵盤演奏力度');
    state.velocitySlider.style.width = '80px';
    state.velocityValEl = h('span', 'daw-swing-val', String(state.velocity), kbTools);
    state.sustainBtn = btn('延音踏板', kbTools, function () {
      state.sustain = !state.sustain;
      state.sustainBtn.classList.toggle('daw-on', state.sustain);
      if (!state.sustain) releaseSustained(state);
    }, '延音踏板開關（也可按住 Shift）', 'daw-btn daw-small');
    h('span', 'daw-hint',
      '電腦鍵盤 A–; 演奏白鍵、W E T Y U O P 黑鍵；空白鍵播放/暫停', kbTools);
    state.pianoEl = h('div', 'daw-piano', null, keyboardBox);
    buildScreenPiano(state);

    var statusbar = h('div', 'daw-statusbar', null, bottom);
    state.statusMsgEl = h('span', 'daw-status-msg', '就緒', statusbar);
    state.statusTracksEl = h('span', 'daw-status-item', '', statusbar);
    state.statusModulesEl = h('span', 'daw-status-item', '', statusbar);
    state.updateStatusBar = function () {
      var noteCount = 0;
      state.project.tracks.forEach(function (track) {
        track.clips.forEach(function (clip) { noteCount += clip.notes.length; });
      });
      state.statusTracksEl.innerHTML = '音軌 <b>' + state.project.tracks.length +
        '</b>・音符 <b>' + noteCount + '</b>・長度 <b>' +
        fmtSeconds(tickToSeconds(projectEndTick(state.project), state.project.bpm)) + '</b>';
      var status = moduleStatus();
      var loaded = Object.keys(status).filter(function (k) { return status[k]; });
      state.statusModulesEl.textContent = loaded.length ?
        '模組：' + loaded.join('、') : '模組：內建後備引擎';
      state.statusModulesEl.title =
        '已載入的 DAW 模組；未載入者使用內建後備實作';
    };

    /* ---------- 全域鍵盤 ---------- */
    addListener(document, 'keydown', function (e) { onGlobalKeyDown(state, e); });
    addListener(document, 'keyup', function (e) { onGlobalKeyUp(state, e); });
    addListener(window, 'resize', function () {
      if (!state.destroyed) state.renderView();
    });

    /* ---------- rAF：播放頭 / 電平 / 視覺化 ---------- */
    var lastFrameTime = 0;
    function frame(now) {
      if (state.destroyed) return;
      state.rafId = requestAnimationFrame(frame);
      if (now - lastFrameTime < 33) return;
      lastFrameTime = now;
      if (!root.isConnected) return;
      state.updatePositionDisplay();
      if (state.onFrame) {
        try { state.onFrame(now); } catch (e) { /* 檢視繪製錯誤不中斷 */ }
      }
      drawVisualizers(state);
    }
    state.rafId = requestAnimationFrame(frame);

    /* ---------- 清理 ---------- */
    win.onClose(function () {
      state.destroyed = true;
      if (state.rafId) cancelAnimationFrame(state.rafId);
      if (state.viewCleanup) {
        try { state.viewCleanup(); } catch (e) { /* ignore */ }
      }
      state.listeners.forEach(function (entry) {
        try {
          entry.target.removeEventListener(entry.type, entry.handler, entry.options);
        } catch (e) { /* ignore */ }
      });
      state.listeners = [];
      state.engine.dispose();
    });
    if (win.onResize) {
      win.onResize(function () {
        if (!state.destroyed) state.renderView();
      });
    }

    /* 開啟參數：args.path 載入專案、args.demo 載入示範 */
    if (args && args.demo) {
      state.project = makeDemoProject();
      state.selectedTrackId = state.project.tracks[4].id;
      state.selectedClipId = state.project.tracks[4].clips[0].id;
    } else if (args && args.path && fsAvailable()) {
      try {
        var raw = KOS.fs.read(args.path);
        state.project = normalizeProject(JSON.parse(raw));
        state.filePath = args.path;
        if (state.project.tracks.length) {
          state.selectedTrackId = state.project.tracks[0].id;
          if (state.project.tracks[0].clips.length) {
            state.selectedClipId = state.project.tracks[0].clips[0].id;
          }
        }
      } catch (err) {
        state.status('無法開啟 ' + args.path + '：' + err.message);
      }
    }

    state.switchView('arrange');
    state.refreshTransport();
    state.updateStatusBar();
    state.status('歡迎使用 WhiskyBoss Studio — 按空白鍵播放，或載入示範歌曲 🎧');
    setTimeout(function () { try { root.focus(); } catch (e) { /* ignore */ } }, 60);
    return state;
  }

  function togglePlay(state) {
    if (state.engine.playing) {
      state.engine.pause();
      state.refreshTransport();
      state.status('已暫停於 ' + formatPosition(state.playheadTick, state.project));
    } else {
      if (!state.engine.ensureContext()) {
        state.status('⚠️ 此瀏覽器不支援 WebAudio，無法播放');
        return;
      }
      state.engine.play(state.playheadTick);
      state.refreshTransport();
      state.status(state.engine.recording ? '🔴 錄音中…' : '▶ 播放中');
    }
  }
  function setBpm(state, bpm, fromInput) {
    var clamped = state.engine.setBpm(bpm);
    if (!fromInput && document.activeElement !== state.bpmInput) {
      state.bpmInput.value = clamped;
    }
    state.bpmSlider.value = clamp(clamped, 40, 220);
    state.markDirty();
    state.updatePositionDisplay();
    state.updateStatusBar();
  }
  function tapTempo(state) {
    var now = performance.now();
    state.tapTimes = state.tapTimes.filter(function (t) { return now - t < 2200; });
    state.tapTimes.push(now);
    state.tapBtn.classList.add('daw-tap-flash');
    setTimeout(function () { state.tapBtn.classList.remove('daw-tap-flash'); }, 110);
    if (state.tapTimes.length >= 2) {
      var intervals = [];
      for (var i = 1; i < state.tapTimes.length; i++) {
        intervals.push(state.tapTimes[i] - state.tapTimes[i - 1]);
      }
      var avg = intervals.reduce(function (s, v) { return s + v; }, 0) / intervals.length;
      var bpm = clamp(Math.round(60000 / avg), 30, 300);
      setBpm(state, bpm, false);
      state.status('Tap Tempo：' + bpm + ' BPM（' + state.tapTimes.length + ' 下）');
    } else {
      state.status('繼續點按 TAP 以測量速度…');
    }
  }
  function jumpToMarker(state, direction) {
    var markers = state.project.markers.slice().sort(function (a, b) { return a.tick - b.tick; });
    if (!markers.length) { state.status('尚無標記（按 M 新增）'); return; }
    var current = state.engine.playing ? state.engine.currentTick() : state.playheadTick;
    var target = null;
    if (direction > 0) {
      target = markers.find(function (m) { return m.tick > current + 10; }) || markers[0];
    } else {
      var before = markers.filter(function (m) { return m.tick < current - 10; });
      target = before.length ? before[before.length - 1] : markers[markers.length - 1];
    }
    state.engine.seek(target.tick);
    state.refreshTransport();
    state.renderView();
    state.status('跳至標記「' + target.name + '」' +
      formatPosition(target.tick, state.project));
  }
  function addMarkerAtPlayhead(state) {
    var tick = Math.round(state.engine.playing ?
      state.engine.currentTick() : state.playheadTick);
    tick = snapTick(tick, ticksPerBar(state.project));
    state.pushUndo('新增標記');
    var marker = {
      id: uid('marker'), tick: tick,
      name: '標記 ' + (state.project.markers.length + 1),
      color: TRACK_COLORS[state.project.markers.length % TRACK_COLORS.length]
    };
    state.project.markers.push(marker);
    state.project.markers.sort(function (a, b) { return a.tick - b.tick; });
    state.markDirty();
    state.renderView();
    state.status('已在 ' + formatPosition(tick, state.project) + ' 新增標記');
  }
  function shiftOctave(state, delta) {
    state.octave = clamp(state.octave + delta, 1, 7);
    state.octaveEl.textContent = 'C' + state.octave;
    buildScreenPiano(state);
    state.status('演奏八度：C' + state.octave);
  }
  function releaseSustained(state) {
    Object.keys(state.keysDown).forEach(function (pitch) {
      if (!state.keysDown[pitch].held) {
        state.engine.liveNoteOff(+pitch);
        delete state.keysDown[pitch];
        highlightPianoKey(state, +pitch, false);
      }
    });
  }
  function highlightPianoKey(state, pitch, down) {
    if (!state.pianoEl) return;
    var key = state.pianoEl.querySelector('[data-pitch="' + pitch + '"]');
    if (key) key.classList.toggle('daw-key-down', !!down);
  }
  function buildScreenPiano(state) {
    var piano = state.pianoEl;
    if (!piano) return;
    piano.innerHTML = '';
    var basePitch = (state.octave + 1) * 12;
    var whiteCount = 15;
    var whiteIndex = 0;
    var blackKeys = [];
    var pitch = basePitch;
    while (whiteIndex < whiteCount) {
      var pc = pitchClass(pitch);
      if (!BLACK_KEYS[pc]) {
        var white = h('button', 'daw-white-key', null, piano);
        white.type = 'button';
        white.dataset.pitch = pitch;
        white.title = noteName(pitch) + '（' + noteNameTw(pitch) + '）';
        var rel = pitch - basePitch;
        if (KEY_LABELS[rel]) {
          h('span', 'daw-key-label', KEY_LABELS[rel], white);
        } else if (pc === 0) {
          h('span', 'daw-key-label', noteName(pitch), white);
        }
        attachPianoKeyHandlers(state, white, pitch);
        whiteIndex++;
      } else {
        blackKeys.push({ pitch: pitch, afterWhite: whiteIndex });
      }
      pitch++;
    }
    blackKeys.forEach(function (bk) {
      var black = h('button', 'daw-black-key', null, piano);
      black.type = 'button';
      black.dataset.pitch = bk.pitch;
      black.title = noteName(bk.pitch);
      var whiteWidthPct = 100 / whiteCount;
      black.style.left = 'calc(' + (bk.afterWhite * whiteWidthPct) + '% - ' +
        (whiteWidthPct * 0.31) + '%)';
      black.style.width = (whiteWidthPct * 0.62) + '%';
      attachPianoKeyHandlers(state, black, bk.pitch);
    });
  }
  function attachPianoKeyHandlers(state, keyEl, pitch) {
    keyEl.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      keyEl.setPointerCapture(e.pointerId);
      noteOnFromUi(state, pitch, state.velocity);
    });
    keyEl.addEventListener('pointerup', function () { noteOffFromUi(state, pitch); });
    keyEl.addEventListener('pointercancel', function () { noteOffFromUi(state, pitch); });
    keyEl.addEventListener('pointerenter', function (e) {
      if (e.buttons & 1) noteOnFromUi(state, pitch, state.velocity);
    });
    keyEl.addEventListener('pointerleave', function (e) {
      if (e.buttons & 1) noteOffFromUi(state, pitch);
    });
  }
  function noteOnFromUi(state, pitch, velocity) {
    var track = state.selectedTrack();
    if (!track) { state.status('請先選取一條音軌'); return; }
    if (state.keysDown[pitch] && state.keysDown[pitch].held) return;
    state.keysDown[pitch] = { held: true };
    highlightPianoKey(state, pitch, true);
    state.engine.liveNoteOn(track, pitch, velocity || state.velocity);
  }
  function noteOffFromUi(state, pitch) {
    if (state.keysDown[pitch]) state.keysDown[pitch].held = false;
    if (state.sustain) return;
    highlightPianoKey(state, pitch, false);
    state.engine.liveNoteOff(pitch);
    delete state.keysDown[pitch];
  }

  /* 視覺化：頻譜 / 波形 / 立體聲電平 */
  function drawVisualizers(state) {
    var engine = state.engine;
    drawSpectrum(state, engine);
    drawScope(state, engine);
    drawStereo(state, engine);
  }
  function vizContext(canvas) {
    if (!canvas || !canvas.isConnected) return null;
    var rect = canvas.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return null;
    var w = Math.round(rect.width), hgt = Math.round(rect.height);
    if (canvas.width !== w * 2 || canvas.height !== hgt * 2) {
      return { ctx: fitCanvas(canvas, w, hgt), w: w, h: hgt };
    }
    var ctx = canvas.getContext('2d');
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    return { ctx: ctx, w: w, h: hgt };
  }
  function drawSpectrum(state, engine) {
    var got = vizContext(state.spectrumCanvas);
    if (!got) return;
    var ctx = got.ctx, w = got.w, hgt = got.h;
    ctx.fillStyle = '#05080d';
    ctx.fillRect(0, 0, w, hgt);
    var bars = 36;
    var barW = w / bars;
    var data = null;
    if (engine.analyser && engine.ctx) {
      data = new Uint8Array(engine.analyser.frequencyBinCount);
      engine.analyser.getByteFrequencyData(data);
    }
    for (var i = 0; i < bars; i++) {
      var value = 0;
      if (data) {
        var idx = Math.floor(Math.pow(i / bars, 1.7) * data.length * 0.72);
        value = data[idx] / 255;
      }
      var barH = Math.max(1.5, value * (hgt - 4));
      var hue = 174 - value * 140;
      ctx.fillStyle = 'hsl(' + hue + ', 85%, ' + (42 + value * 22) + '%)';
      ctx.fillRect(i * barW + 0.5, hgt - barH, barW - 1, barH);
    }
  }
  function drawScope(state, engine) {
    var got = vizContext(state.scopeCanvas);
    if (!got) return;
    var ctx = got.ctx, w = got.w, hgt = got.h;
    ctx.fillStyle = '#05080d';
    ctx.fillRect(0, 0, w, hgt);
    ctx.strokeStyle = 'rgba(255,255,255,.12)';
    ctx.beginPath();
    ctx.moveTo(0, hgt / 2);
    ctx.lineTo(w, hgt / 2);
    ctx.stroke();
    ctx.strokeStyle = '#5eead4';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    if (engine.analyser && engine.ctx) {
      var data = new Uint8Array(engine.analyser.fftSize);
      engine.analyser.getByteTimeDomainData(data);
      var step = Math.max(1, Math.floor(data.length / w));
      for (var x = 0; x < w; x++) {
        var v = (data[x * step] - 128) / 128;
        var y = hgt / 2 - v * (hgt / 2 - 2);
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
    } else {
      ctx.moveTo(0, hgt / 2);
      ctx.lineTo(w, hgt / 2);
    }
    ctx.stroke();
  }
  function drawStereo(state, engine) {
    var got = vizContext(state.stereoCanvas);
    if (!got) return;
    var ctx = got.ctx, w = got.w, hgt = got.h;
    ctx.fillStyle = '#05080d';
    ctx.fillRect(0, 0, w, hgt);
    var levelL = engine.analyserL ? engine.levelOf(engine.analyserL) :
      engine.masterLevel();
    var levelR = engine.analyserR ? engine.levelOf(engine.analyserR) : levelL;
    state.stereoPeak = state.stereoPeak || { l: 0, r: 0 };
    state.stereoPeak.l = Math.max(levelL, state.stereoPeak.l * 0.94);
    state.stereoPeak.r = Math.max(levelR, state.stereoPeak.r * 0.94);
    [['L', levelL, state.stereoPeak.l, 6], ['R', levelR, state.stereoPeak.r, hgt / 2 + 3]]
      .forEach(function (row) {
        var y = row[3];
        var barH = hgt / 2 - 9;
        ctx.fillStyle = 'rgba(255,255,255,.14)';
        ctx.fillRect(16, y, w - 20, barH);
        var frac = clamp01(row[1] * 2.4);
        var grad = ctx.createLinearGradient(16, 0, w - 4, 0);
        grad.addColorStop(0, '#22c55e');
        grad.addColorStop(0.7, '#eab308');
        grad.addColorStop(1, '#dc2626');
        ctx.fillStyle = grad;
        ctx.fillRect(16, y, (w - 20) * frac, barH);
        var peakX = 16 + (w - 20) * clamp01(row[2] * 2.4);
        ctx.fillStyle = '#fff';
        ctx.fillRect(peakX - 1, y, 2, barH);
        ctx.fillStyle = '#a7b4c2';
        ctx.font = '9px sans-serif';
        ctx.fillText(row[0], 4, y + barH - 1);
      });
  }

  /* 全域快捷鍵 */
  function isTypingTarget(e) {
    var t = e.target;
    if (!t) return false;
    var tag = (t.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' ||
      t.isContentEditable;
  }
  function onGlobalKeyDown(state, e) {
    if (state.destroyed || !state.root.isConnected) return;
    var key = e.key;
    var lower = key.length === 1 ? key.toLowerCase() : key;
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      if (lower === 'z' && e.shiftKey) { e.preventDefault(); state.redo(); return; }
      if (lower === 'z') { e.preventDefault(); state.undo(); return; }
      if (lower === 'y') { e.preventDefault(); state.redo(); return; }
      if (lower === 's') { e.preventDefault(); saveProject(state, e.shiftKey); return; }
      if (lower === 'o') { e.preventDefault(); showOpenDialog(state); return; }
      if (lower === 'n') { e.preventDefault(); confirmDiscard(state, newProject); return; }
      if (lower === 'd') { e.preventDefault(); duplicateSelectedClip(state); return; }
      if (lower === 'a' && !isTypingTarget(e)) {
        e.preventDefault(); selectAllNotes(state); return;
      }
      return;
    }
    if (isTypingTarget(e)) return;
    if (key === ' ' || key === 'Spacebar') {
      e.preventDefault();
      if (!e.repeat) togglePlay(state);
      return;
    }
    if (key === 'Escape') {
      state.closeMenu();
      closeDialog(state);
      return;
    }
    if (/^F[1-5]$/.test(key)) {
      e.preventDefault();
      state.switchView(VIEW_DEFS[+key.slice(1) - 1].id);
      return;
    }
    if (key === 'Delete' || key === 'Backspace') {
      if (state.view === 'piano' && Object.keys(state.selectedNoteIds).length) {
        e.preventDefault();
        deleteSelectedNotes(state);
      } else if (state.view === 'arrange' && state.selectedClip()) {
        e.preventDefault();
        deleteSelectedClip(state);
      }
      return;
    }
    if (e.repeat) return;
    if (lower === 'l') { state.loopBtn.click(); return; }
    if (lower === 'm' && !e.shiftKey) { addMarkerAtPlayhead(state); return; }
    if (lower === 's' && state.view === 'arrange') { splitClipAtPlayhead(state); return; }
    if (lower === 'q' && state.view === 'piano') { quantizeSelectedNotes(state); return; }
    if (lower === 'z' && state.view !== 'piano') { shiftOctave(state, -1); return; }
    if (lower === 'x' && state.view !== 'piano') { shiftOctave(state, 1); return; }
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      var step = (e.shiftKey ? ticksPerBar(state.project) : ticksPerBeat(state.project));
      var delta = key === 'ArrowLeft' ? -step : step;
      var current = state.engine.playing ?
        state.engine.currentTick() : state.playheadTick;
      state.engine.seek(Math.max(0, current + delta));
      state.refreshTransport();
      state.renderView();
      e.preventDefault();
      return;
    }
    if (key === 'Home') {
      state.engine.seek(0);
      state.refreshTransport();
      state.renderView();
      return;
    }
    /* 電腦鍵盤演奏（鋼琴捲簾檢視保留 z/x 給八度，仍可演奏） */
    if (Object.prototype.hasOwnProperty.call(KEY_MAP, lower)) {
      if (state.view === 'piano' && (lower === 'z' || lower === 'x')) {
        shiftOctave(state, lower === 'z' ? -1 : 1);
        return;
      }
      var pitch = (state.octave + 1) * 12 + KEY_MAP[lower];
      if (pitch >= 0 && pitch <= 127) noteOnFromUi(state, pitch, state.velocity);
    }
  }
  function onGlobalKeyUp(state, e) {
    if (state.destroyed) return;
    var lower = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (Object.prototype.hasOwnProperty.call(KEY_MAP, lower)) {
      var pitch = (state.octave + 1) * 12 + KEY_MAP[lower];
      noteOffFromUi(state, pitch);
    }
  }


  /* ================================================================ */
  /* 專案檔案操作與對話框                                              */
  /* ================================================================ */

  function replaceProject(state, project, filePath, message) {
    state.engine.stop(true);
    state.project = project;
    state.filePath = filePath || null;
    state.dirty = false;
    state.playheadTick = 0;
    state.undoStack = [];
    state.redoStack = [];
    state.selectedNoteIds = {};
    state.selectedTrackId = project.tracks.length ?
      (project.tracks[1] ? project.tracks[1].id : project.tracks[0].id) : null;
    var track = state.selectedTrack();
    state.selectedClipId = track && track.clips.length ? track.clips[0].id : null;
    state.stepTrackId = null;
    state.engine.rebuildAllChains();
    state.refreshTransport();
    state.renderView();
    state.updateStatusBar();
    state.status(message || ('已載入「' + project.name + '」'));
  }
  function newProject(state) {
    replaceProject(state, makeStarterProject(), null, '已建立新專案');
  }
  function loadDemo(state) {
    var demo = makeDemoProject();
    replaceProject(state, demo, null, '🎧 已載入示範歌曲，按空白鍵播放');
    state.selectedTrackId = demo.tracks[4].id;
    state.selectedClipId = demo.tracks[4].clips[0].id;
    state.renderView();
    notify('WhiskyBoss Studio', '示範歌曲已載入，按空白鍵播放');
  }
  function confirmDiscard(state, action) {
    if (!state.dirty) { action(state); return; }
    showConfirmDialog(state, '捨棄未儲存的變更？',
      '目前專案「' + state.project.name + '」有未儲存的變更，繼續將會遺失。',
      '捨棄並繼續', function () { action(state); });
  }
  function serializeProject(state) {
    state.project.modifiedAt = new Date().toISOString();
    return JSON.stringify(state.project, null, 2);
  }
  function saveProject(state, saveAs) {
    if (!fsAvailable()) {
      downloadProjectJson(state);
      state.status('虛擬檔案系統不可用，已改為下載 JSON');
      return;
    }
    if (!saveAs && state.filePath) {
      writeProjectTo(state, state.filePath);
      return;
    }
    showSaveAsDialog(state);
  }
  function writeProjectTo(state, path) {
    try {
      ensureMusicDir();
      KOS.fs.write(path, serializeProject(state));
      state.filePath = path;
      state.dirty = false;
      state.updateTitle();
      state.status('💾 已儲存至 ' + path);
      notify('WhiskyBoss Studio', '專案已儲存：' + path);
    } catch (err) {
      state.status('⚠️ 儲存失敗：' + err.message);
    }
  }
  function downloadProjectJson(state) {
    downloadText(serializeProject(state),
      safeFilename(state.project.name, '.daw'), 'application/json');
    state.status('已下載專案檔 ' + safeFilename(state.project.name, '.daw'));
  }
  function exportMidiFile(state) {
    try {
      var bytes = encodeMidi(state.project);
      var filename = safeFilename(state.project.name, '.mid');
      downloadBytes(bytes, filename, 'audio/midi');
      if (fsAvailable() && ensureMusicDir()) {
        try {
          KOS.fs.write(MUSIC_DIR + '/' + filename,
            'base64:' + bytesToBase64(bytes));
        } catch (e) { /* VFS 寫入失敗不影響下載 */ }
      }
      state.status('⬇ MIDI 已匯出：' + filename + '（' +
        Math.round(bytes.length / 1024 * 10) / 10 + ' KB）');
      notify('WhiskyBoss Studio', 'MIDI 已匯出：' + filename);
    } catch (err) {
      state.status('⚠️ MIDI 匯出失敗：' + err.message);
    }
  }
  function exportWav(state) {
    var dialog = showProgressDialog(state, '🎧 渲染 WAV 音訊',
      '正在離線渲染「' + state.project.name + '」…');
    renderProjectWav(state, function (frac) {
      dialog.setProgress(frac);
    }).then(function (bytes) {
      dialog.close();
      var filename = safeFilename(state.project.name, '.wav');
      downloadBytes(bytes, filename, 'audio/wav');
      if (fsAvailable() && ensureMusicDir() && bytes.length < 8 * 1024 * 1024) {
        try {
          KOS.fs.write(MUSIC_DIR + '/' + filename,
            'base64:' + bytesToBase64(bytes));
        } catch (e) { /* ignore */ }
      }
      state.status('⬇ WAV 已匯出：' + filename + '（' +
        Math.round(bytes.length / 1024 / 1024 * 10) / 10 + ' MB）');
      notify('WhiskyBoss Studio', 'WAV 已匯出：' + filename);
    }).catch(function (err) {
      dialog.close();
      state.status('⚠️ WAV 匯出失敗：' + err.message);
    });
  }
  function importMidiFile(state) {
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = '.mid,.midi,audio/midi';
    input.style.display = 'none';
    document.body.appendChild(input);
    input.addEventListener('change', function () {
      var file = input.files && input.files[0];
      input.remove();
      if (!file) return;
      file.arrayBuffer().then(function (buffer) {
        try {
          var project = decodeMidi(new Uint8Array(buffer));
          project.name = file.name.replace(/\.midi?$/i, '');
          confirmDiscard(state, function () {
            replaceProject(state, project, null,
              '⬆ 已匯入 MIDI「' + file.name + '」：' +
              project.tracks.length + ' 條音軌、' + project.bpm + ' BPM');
          });
        } catch (err) {
          state.status('⚠️ MIDI 匯入失敗：' + err.message);
        }
      }).catch(function (err) {
        state.status('⚠️ 讀取檔案失敗：' + err.message);
      });
    });
    input.click();
  }

  /* ---------- 對話框基礎 ---------- */
  function closeDialog(state) {
    if (state.dialogEl) {
      state.dialogEl.remove();
      state.dialogEl = null;
    }
  }
  function showDialog(state, title) {
    closeDialog(state);
    var backdrop = h('div', 'daw-dialog-backdrop', null, state.root);
    var dialog = h('div', 'daw-dialog', null, backdrop);
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-label', title);
    h('h3', null, title, dialog);
    backdrop.addEventListener('pointerdown', function (e) {
      if (e.target === backdrop) closeDialog(state);
    });
    state.dialogEl = backdrop;
    return {
      element: dialog,
      close: function () { closeDialog(state); },
      actions: function () {
        return h('div', 'daw-dialog-actions', null, dialog);
      }
    };
  }
  function showConfirmDialog(state, title, message, confirmLabel, onConfirm) {
    var dialog = showDialog(state, title);
    h('p', 'daw-hint', message, dialog.element).style.fontSize = '13px';
    var actions = dialog.actions();
    btn('取消', actions, function () { dialog.close(); });
    btn(confirmLabel || '確定', actions, function () {
      dialog.close();
      if (onConfirm) onConfirm();
    }, null, 'daw-btn daw-danger');
  }
  function showProgressDialog(state, title, message) {
    var dialog = showDialog(state, title);
    h('p', 'daw-hint', message, dialog.element);
    var track = h('div', 'daw-progress-track', null, dialog.element);
    var fill = h('div', 'daw-progress-fill', null, track);
    fill.style.width = '2%';
    var pct = h('div', 'daw-hint', '0%', dialog.element);
    return {
      close: dialog.close,
      setProgress: function (frac) {
        var p = Math.round(clamp01(frac) * 100);
        fill.style.width = p + '%';
        pct.textContent = p + '%';
      }
    };
  }
  function showOpenDialog(state) {
    if (!fsAvailable()) {
      state.status('⚠️ 虛擬檔案系統不可用，無法開啟專案');
      return;
    }
    var dialog = showDialog(state, '📂 開啟專案');
    h('p', 'daw-hint', '位置：' + MUSIC_DIR + '（.daw 專案檔）', dialog.element);
    var files = listDawFiles();
    var selectedPath = null;
    var list = h('div', 'daw-file-list', null, dialog.element);
    if (!files.length) {
      h('div', 'daw-empty', null, list).innerHTML =
        '<div class="daw-empty-icon">📭</div><div>尚無專案檔，先儲存一個吧</div>';
    }
    var itemButtons = [];
    files.forEach(function (file) {
      var item = h('button', 'daw-file-item', null, list);
      item.type = 'button';
      h('span', null, '🎹', item);
      h('span', 'daw-file-name', file.name, item);
      h('span', 'daw-file-meta',
        file.size != null ? Math.round(file.size / 102.4) / 10 + ' KB' : '', item);
      item.addEventListener('click', function () {
        selectedPath = MUSIC_DIR + '/' + file.name;
        itemButtons.forEach(function (b) { b.classList.remove('daw-file-on'); });
        item.classList.add('daw-file-on');
        openBtn.disabled = false;
      });
      item.addEventListener('dblclick', function () {
        selectedPath = MUSIC_DIR + '/' + file.name;
        doOpen();
      });
      itemButtons.push(item);
    });
    function doOpen() {
      if (!selectedPath) return;
      try {
        var raw = KOS.fs.read(selectedPath);
        var project = normalizeProject(JSON.parse(raw));
        dialog.close();
        confirmDiscard(state, function () {
          replaceProject(state, project, selectedPath,
            '📂 已開啟 ' + selectedPath);
        });
      } catch (err) {
        state.status('⚠️ 開啟失敗：' + err.message);
        dialog.close();
      }
    }
    var actions = dialog.actions();
    btn('取消', actions, function () { dialog.close(); });
    var openBtn = btn('開啟', actions, doOpen, null, 'daw-btn daw-primary');
    openBtn.disabled = true;
  }
  function showSaveAsDialog(state) {
    var dialog = showDialog(state, '💾 另存新檔');
    h('p', 'daw-hint', '儲存至 ' + MUSIC_DIR + '，副檔名 .daw', dialog.element);
    var row = h('div', 'daw-form-row', null, dialog.element);
    labelEl('檔名', row);
    var defaultName = state.filePath ?
      state.filePath.split('/').pop().replace(/\.daw$/i, '') : state.project.name;
    var nameInput = textEl(defaultName, row, null, 'daw-input');
    nameInput.style.flex = '1 1 auto';
    h('span', 'daw-label', '.daw', row);
    var existing = listDawFiles();
    if (existing.length) {
      h('p', 'daw-hint', '現有專案（點按覆寫）：', dialog.element);
      var list = h('div', 'daw-file-list', null, dialog.element);
      existing.forEach(function (file) {
        var item = h('button', 'daw-file-item', null, list);
        item.type = 'button';
        h('span', null, '🎹', item);
        h('span', 'daw-file-name', file.name, item);
        item.addEventListener('click', function () {
          nameInput.value = file.name.replace(/\.daw$/i, '');
          nameInput.focus();
        });
      });
    }
    var actions = dialog.actions();
    btn('取消', actions, function () { dialog.close(); });
    btn('儲存', actions, function () {
      var name = nameInput.value.trim().replace(/[\\/:*?"<>|]/g, '_');
      if (!name) { state.status('請輸入檔名'); return; }
      dialog.close();
      writeProjectTo(state, MUSIC_DIR + '/' + name + '.daw');
    }, null, 'daw-btn daw-primary');
    setTimeout(function () { nameInput.focus(); nameInput.select(); }, 40);
  }
  function showShortcutsDialog(state) {
    var dialog = showDialog(state, '⌨ 快捷鍵一覽');
    var rows = [
      ['空白鍵', '播放 / 暫停'],
      ['Ctrl+S / Ctrl+O / Ctrl+N', '儲存 / 開啟 / 新增專案'],
      ['Ctrl+Z / Ctrl+Shift+Z', '復原 / 重做'],
      ['F1 – F5', '切換檢視（編曲/鋼琴/步進/混音/樂理）'],
      ['L', '循環開關'],
      ['M', '在播放頭新增標記'],
      ['S（編曲）', '在播放頭分割片段'],
      ['Q（鋼琴捲簾）', '量化所選音符'],
      ['Ctrl+D', '複製所選片段'],
      ['Delete', '刪除所選片段 / 音符'],
      ['Ctrl+A', '全選目前片段音符'],
      ['← / →（+Shift）', '播放頭移動一拍（一小節）'],
      ['Home', '回到開頭'],
      ['A W S E D F T G Y H U J K', '電腦鍵盤演奏（白鍵/黑鍵）'],
      ['Z / X', '降低 / 升高演奏八度'],
      ['Shift（按住）', '演奏時延音'],
      ['雙擊片段', '在鋼琴捲簾開啟'],
      ['Alt+點按音符', '刪除音符（鋼琴捲簾）'],
      ['旋鈕/推桿雙擊', '還原預設值']
    ];
    var table = h('table', 'daw-shortcut-table', null, dialog.element);
    rows.forEach(function (row) {
      var tr = h('tr', null, null, table);
      var tdKey = h('td', null, null, tr);
      h('span', 'daw-kbd', row[0], tdKey);
      h('td', null, row[1], tr);
    });
    var actions = dialog.actions();
    btn('關閉', actions, function () { dialog.close(); }, null, 'daw-btn daw-primary');
  }
  function showAboutDialog(state) {
    var dialog = showDialog(state, 'ℹ 關於 WhiskyBoss Studio');
    var status = moduleStatus();
    var lines = [
      'WhiskyBoss Studio 是 WhiskyBoss Everything（第 1002 個網站）內建的數位音樂工作站，',
      '完全在瀏覽器以 WebAudio 運行，零外部相依。',
      '',
      '功能：編曲時間軸、鋼琴捲簾、步進音序、混音器、樂器/效果檢查器、',
      '自動化、樂理工具、即時視覺化、WAV/MIDI 匯出與 MIDI 匯入。',
      '',
      '專案以 .daw（JSON）儲存在虛擬檔案系統 ' + MUSIC_DIR + '。',
      '',
      'DAW 模組載入狀態：'
    ];
    h('p', 'daw-hint', lines.join('\n'), dialog.element).style.whiteSpace = 'pre-line';
    var table = h('table', 'daw-shortcut-table', null, dialog.element);
    Object.keys(status).forEach(function (name) {
      var tr = h('tr', null, null, table);
      h('td', null, 'KOS.daw.' + name, tr);
      h('td', null, status[name] ? '✅ 已載入' : '⬜ 未載入（使用內建後備）', tr);
    });
    var actions = dialog.actions();
    btn('🎧 載入示範歌曲', actions, function () {
      dialog.close();
      confirmDiscard(state, loadDemo);
    });
    btn('關閉', actions, function () { dialog.close(); }, null, 'daw-btn daw-primary');
  }

  /* ================================================================ */
  /* 音軌 / 片段操作                                                   */
  /* ================================================================ */

  function addTrack(state, type) {
    state.pushUndo(type === 'drum' ? '新增鼓組音軌' : '新增音軌');
    var count = state.project.tracks.length;
    var names = type === 'drum' ?
      ['鼓組', '打擊樂', '節奏組'] :
      ['鋼琴', '合成器', '貝斯', '弦樂', '主音', '鋪底', '吉他', '人聲'];
    var sameType = state.project.tracks.filter(function (t) { return t.type === type; }).length;
    var name = names[sameType % names.length] +
      (sameType >= names.length ? ' ' + (Math.floor(sameType / names.length) + 1) : '');
    var track = makeTrack(name, type,
      type === 'drum' ? 'drums' : ['piano', 'synth-lead', 'synth-bass', 'strings'][sameType % 4],
      count);
    var barTicks = ticksPerBar(state.project);
    if (type === 'drum') {
      track.clips = [makeClip('鼓型', 0, barTicks, patternToNotes(DRUM_PATTERNS[0], 16))];
    } else {
      track.clips = [makeClip(name + ' 片段', 0, barTicks * 2, [])];
    }
    state.project.tracks.push(track);
    state.selectTrack(track.id, track.clips[0].id);
    state.engine.ensureContext();
    state.engine.buildTrackChain(track);
    state.markDirty();
    state.renderView();
    state.updateStatusBar();
    state.status('已新增音軌「' + name + '」');
    return track;
  }
  function deleteSelectedTrack(state) {
    var track = state.selectedTrack();
    if (!track) return;
    showConfirmDialog(state, '刪除音軌？',
      '確定要刪除音軌「' + track.name + '」及其所有片段？（可用復原救回）',
      '刪除', function () {
        state.pushUndo('刪除音軌');
        state.project.tracks = state.project.tracks.filter(function (t) {
          return t.id !== track.id;
        });
        state.engine.disposeTrackChain(track.id);
        state.selectedTrackId = state.project.tracks.length ?
          state.project.tracks[0].id : null;
        var next = state.selectedTrack();
        state.selectedClipId = next && next.clips.length ? next.clips[0].id : null;
        state.markDirty();
        state.renderView();
        state.updateStatusBar();
        state.status('已刪除音軌「' + track.name + '」');
      });
  }
  function duplicateSelectedClip(state) {
    var sel = state.selectedClip();
    if (!sel) { state.status('請先選取一個片段'); return; }
    state.pushUndo('複製片段');
    var copy = deepClone(sel.clip);
    copy.id = uid('clip');
    copy.name = sel.clip.name + '（複本）';
    copy.start = sel.clip.start + sel.clip.length * (sel.clip.loop || 1);
    copy.notes.forEach(function (n) { n.id = uid('note'); });
    sel.track.clips.push(copy);
    sel.track.clips.sort(function (a, b) { return a.start - b.start; });
    state.selectTrack(sel.track.id, copy.id);
    state.markDirty();
    state.renderView();
    state.status('已複製片段至 ' + formatPosition(copy.start, state.project));
  }
  function deleteSelectedClip(state) {
    var sel = state.selectedClip();
    if (!sel) { state.status('請先選取一個片段'); return; }
    state.pushUndo('刪除片段');
    sel.track.clips = sel.track.clips.filter(function (c) { return c.id !== sel.clip.id; });
    state.selectedClipId = sel.track.clips.length ? sel.track.clips[0].id : null;
    state.markDirty();
    state.renderView();
    state.updateStatusBar();
    state.status('已刪除片段「' + sel.clip.name + '」');
  }
  function splitClipAtPlayhead(state) {
    var sel = state.selectedClip();
    var tick = Math.round(state.engine.playing ?
      state.engine.currentTick() : state.playheadTick);
    var target = sel;
    if (!target || tick <= target.clip.start ||
        tick >= target.clip.start + target.clip.length) {
      /* 找播放頭所在的任一片段 */
      for (var i = 0; i < state.project.tracks.length && !target; i++) {
        var track = state.project.tracks[i];
        for (var j = 0; j < track.clips.length; j++) {
          var clip = track.clips[j];
          if (tick > clip.start && tick < clip.start + clip.length) {
            target = { track: track, clip: clip };
            break;
          }
        }
      }
      if (target && sel && target.clip.id === sel.clip.id &&
          (tick <= target.clip.start || tick >= target.clip.start + target.clip.length)) {
        target = null;
      }
    }
    if (!target) {
      state.status('播放頭不在任何片段內，無法分割');
      return;
    }
    state.pushUndo('分割片段');
    var clip = target.clip;
    var rel = tick - clip.start;
    var leftNotes = [];
    var rightNotes = [];
    clip.notes.forEach(function (note) {
      if (note.start + note.dur <= rel) {
        leftNotes.push(deepClone(note));
      } else if (note.start >= rel) {
        var moved = deepClone(note);
        moved.id = uid('note');
        moved.start -= rel;
        rightNotes.push(moved);
      } else {
        var leftPart = deepClone(note);
        leftPart.dur = rel - note.start;
        leftNotes.push(leftPart);
        var rightPart = deepClone(note);
        rightPart.id = uid('note');
        rightPart.start = 0;
        rightPart.dur = note.start + note.dur - rel;
        rightNotes.push(rightPart);
      }
    });
    var rightClip = makeClip(clip.name + '（後段）', tick, clip.length - rel, rightNotes);
    clip.length = rel;
    clip.notes = leftNotes;
    clip.loop = 1;
    target.track.clips.push(rightClip);
    target.track.clips.sort(function (a, b) { return a.start - b.start; });
    state.selectTrack(target.track.id, rightClip.id);
    state.markDirty();
    state.renderView();
    state.status('已在 ' + formatPosition(tick, state.project) + ' 分割片段');
  }
  function selectAllNotes(state) {
    var sel = state.selectedClip();
    if (!sel) { state.status('請先選取一個片段'); return; }
    state.selectedNoteIds = {};
    sel.clip.notes.forEach(function (n) { state.selectedNoteIds[n.id] = true; });
    if (state.view !== 'piano') state.switchView('piano');
    else state.renderView();
    state.status('已選取 ' + sel.clip.notes.length + ' 個音符');
  }
  function deleteSelectedNotes(state) {
    var sel = state.selectedClip();
    if (!sel) return;
    var ids = state.selectedNoteIds;
    var count = sel.clip.notes.filter(function (n) { return ids[n.id]; }).length;
    if (!count) { state.status('沒有選取的音符'); return; }
    state.pushUndo('刪除音符');
    sel.clip.notes = sel.clip.notes.filter(function (n) { return !ids[n.id]; });
    state.selectedNoteIds = {};
    state.markDirty();
    state.renderView();
    state.updateStatusBar();
    state.status('已刪除 ' + count + ' 個音符');
  }
  function quantizeSelectedNotes(state) {
    var sel = state.selectedClip();
    if (!sel) { state.status('請先選取一個片段'); return; }
    var grid = state.grid || PPQ / 4;
    var ids = state.selectedNoteIds;
    var hasSelection = Object.keys(ids).length > 0;
    state.pushUndo('量化音符');
    sel.clip.notes = sel.clip.notes.map(function (note) {
      if (hasSelection && !ids[note.id]) return note;
      var copy = deepClone(note);
      copy.start = snapTick(note.start, grid);
      return copy;
    });
    sel.clip.notes.sort(function (a, b) { return a.start - b.start; });
    state.markDirty();
    state.renderView();
    state.status('已量化' + (hasSelection ? '所選' : '全部') + '音符至格線');
  }


  /* ================================================================ */
  /* 編曲檢視：音軌表頭 + 時間軸畫布                                    */
  /* ================================================================ */

  var RULER_H = 30;
  var MARKER_H = 18;

  function renderArrangeView(state) {
    var project = state.project;
    var container = state.viewContainer;
    var toolbar = h('div', 'daw-toolbar', null, container);
    btn('➕ MIDI 音軌', toolbar, function () { addTrack(state, 'midi'); },
      '新增 MIDI 音軌', 'daw-btn daw-small');
    btn('➕ 鼓組音軌', toolbar, function () { addTrack(state, 'drum'); },
      '新增鼓組音軌', 'daw-btn daw-small');
    sepV(toolbar);
    btn('✂ 分割', toolbar, function () { splitClipAtPlayhead(state); },
      '在播放頭分割所選片段（S）', 'daw-btn daw-small');
    btn('📋 複製片段', toolbar, function () { duplicateSelectedClip(state); },
      '複製所選片段（Ctrl+D）', 'daw-btn daw-small');
    btn('🗑 刪除片段', toolbar, function () { deleteSelectedClip(state); },
      '刪除所選片段（Delete）', 'daw-btn daw-small daw-danger');
    sepV(toolbar);
    btn('🏷 新增標記', toolbar, function () { addMarkerAtPlayhead(state); },
      '在播放頭新增標記（M）', 'daw-btn daw-small');
    btn('🎹 開啟鋼琴捲簾', toolbar, function () { state.switchView('piano'); },
      '編輯所選片段的音符', 'daw-btn daw-small');
    h('span', 'daw-hint',
      '拖曳片段移動・邊緣修剪・右上角拖曳循環・雙擊開啟鋼琴捲簾・點按尺規移動播放頭・拖曳尺規設循環',
      toolbar);

    var arrange = h('div', 'daw-arrange', null, container);
    var headers = h('div', 'daw-track-headers', null, arrange);
    var corner = h('div', 'daw-headers-corner', null, headers);
    corner.style.height = (RULER_H + MARKER_H) + 'px';
    h('span', 'daw-label', '音軌（' + project.tracks.length + '）', corner);
    h('span', 'daw-menubar-spacer', null, corner);
    iconBtn('➕', corner, function () { addTrack(state, 'midi'); }, '新增音軌',
      'daw-btn daw-small');
    var headersScroll = h('div', 'daw-headers-scroll', null, headers);
    var headersInner = h('div', null, null, headersScroll);
    headersInner.style.position = 'relative';

    var timelineWrap = h('div', 'daw-timeline-wrap', null, arrange);
    var scroll = h('div', 'daw-timeline-scroll', null, timelineWrap);
    var canvas = canvasEl(scroll, 'daw-timeline-canvas');

    var zoomBar = h('div', 'daw-zoom-bar', null, timelineWrap);
    labelEl('水平縮放', zoomBar);
    rangeEl(10, 220, 1, Math.round(state.zoomX * 1000), zoomBar, function (value) {
      state.zoomX = value / 1000;
      layout();
      draw();
    }, 'daw-range daw-zoom-slider', '時間軸水平縮放');
    labelEl('音軌高度', zoomBar);
    rangeEl(44, 110, 2, state.trackHeight, zoomBar, function (value) {
      state.trackHeight = Math.round(value);
      buildHeaders();
      layout();
      draw();
    }, 'daw-range daw-zoom-slider', '音軌高度');
    btn('⛶ 符合寬度', zoomBar, function () {
      var width = scroll.clientWidth || 800;
      state.zoomX = clamp(width / (projectEndTick(project) + PPQ * 8), 0.008, 0.4);
      layout();
      draw();
    }, '縮放至顯示整個專案', 'daw-btn daw-small');
    state.clipInfoEl = h('span', 'daw-clip-info', '', zoomBar);
    updateClipInfo(state);

    function contentWidth() {
      return Math.max(scroll.clientWidth || 600,
        (projectEndTick(project) + PPQ * 16) * state.zoomX);
    }
    function contentHeight() {
      return RULER_H + MARKER_H +
        Math.max(1, project.tracks.length) * state.trackHeight + 8;
    }
    function layout() {
      var w = contentWidth();
      var hgt = Math.max(scroll.clientHeight || 300, contentHeight());
      fitCanvas(canvas, w, hgt);
      headersInner.style.height = (project.tracks.length * state.trackHeight) + 'px';
    }

    function buildHeaders() {
      headersInner.innerHTML = '';
      project.tracks.forEach(function (track, idx) {
        var header = h('div', 'daw-track-header', null, headersInner);
        header.style.top = (idx * state.trackHeight) + 'px';
        header.style.height = state.trackHeight + 'px';
        header.style.setProperty('--daw-track-color', track.color);
        header.classList.toggle('daw-selected', track.id === state.selectedTrackId);
        header.classList.toggle('daw-muted-track', track.mute);
        header.addEventListener('pointerdown', function () {
          if (state.selectedTrackId !== track.id) {
            state.selectTrack(track.id,
              track.clips.length ? track.clips[0].id : null);
            buildHeaders();
            draw();
            renderInspector(state);
            updateClipInfo(state);
          }
        });
        var row1 = h('div', 'daw-track-head-row', null, header);
        h('span', 'daw-track-type-icon', track.type === 'drum' ? '🥁' : '🎹', row1);
        var nameEl = h('span', 'daw-track-name', track.name, row1);
        nameEl.title = track.name + '（雙擊更名）';
        nameEl.addEventListener('dblclick', function (e) {
          e.stopPropagation();
          var input = textEl(track.name, null, null, 'daw-input daw-track-name-input');
          nameEl.replaceWith(input);
          input.focus();
          input.select();
          function commit() {
            var value = input.value.trim();
            if (value && value !== track.name) {
              state.pushUndo('音軌更名');
              track.name = value;
              state.markDirty();
            }
            buildHeaders();
          }
          input.addEventListener('blur', commit);
          input.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter') input.blur();
            if (ev.key === 'Escape') { input.value = track.name; input.blur(); }
            ev.stopPropagation();
          });
        });
        var muteBtn = h('button', 'daw-msa-btn', 'M', row1);
        muteBtn.type = 'button';
        muteBtn.title = '靜音';
        muteBtn.classList.toggle('daw-mute-on', track.mute);
        muteBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          track.mute = !track.mute;
          state.markDirty();
          buildHeaders();
          draw();
        });
        var soloBtn = h('button', 'daw-msa-btn', 'S', row1);
        soloBtn.type = 'button';
        soloBtn.title = '獨奏';
        soloBtn.classList.toggle('daw-solo-on', track.solo);
        soloBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          track.solo = !track.solo;
          state.markDirty();
          buildHeaders();
          draw();
        });
        var armBtn = h('button', 'daw-msa-btn', '●', row1);
        armBtn.type = 'button';
        armBtn.title = '錄音待命';
        armBtn.classList.toggle('daw-arm-on', track.arm);
        armBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          var wasArmed = track.arm;
          project.tracks.forEach(function (t) { t.arm = false; });
          track.arm = !wasArmed;
          if (track.arm) state.recordArmed = true;
          state.refreshTransport();
          buildHeaders();
        });
        var row2 = h('div', 'daw-track-head-sub', null, header);
        var instSelect = selectEl(INSTRUMENTS.map(function (inst) {
          return { value: inst.id, label: inst.name };
        }), track.instrument, row2, function (value) {
          state.pushUndo('變更樂器');
          track.instrument = value;
          track.type = value === 'drums' ? 'drum' : 'midi';
          track.presetId = null;
          state.engine.buildTrackChain(track);
          state.markDirty();
          buildHeaders();
          draw();
          renderInspector(state);
          state.engine.audition(track, track.type === 'drum' ? 36 : 60, 100);
        }, 'daw-select daw-track-inst', '樂器');
        instSelect.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
        var volVal = h('span', 'daw-mini-val', fmtDb(track.volume), row2);
        var volSlider = rangeEl(0, 100, 1, Math.round(track.volume * 100), row2,
          function (value) {
            track.volume = value / 100;
            volVal.textContent = fmtDb(track.volume);
            state.engine.updateTrackMix(track);
            state.markDirty();
          }, 'daw-range daw-mini-slider', '音軌音量');
        volSlider.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
        if (state.trackHeight >= 72) {
          var row3 = h('div', 'daw-track-head-sub', null, header);
          labelEl('相位', row3);
          var panVal = h('span', 'daw-mini-val', fmtPan(track.pan), row3);
          var panSlider = rangeEl(-100, 100, 1, Math.round(track.pan * 100), row3,
            function (value) {
              track.pan = value / 100;
              panVal.textContent = fmtPan(track.pan);
              state.engine.updateTrackMix(track);
              state.markDirty();
            }, 'daw-range daw-mini-pan', '左右相位');
          panSlider.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
          h('span', 'daw-badge daw-badge-dim',
            track.clips.length + ' 片段', row3);
        }
      });
      headersInner.style.height = (project.tracks.length * state.trackHeight) + 'px';
    }

    function tickToX(tick) { return tick * state.zoomX; }
    function xToTick(x) { return x / state.zoomX; }
    function trackIndexAtY(y) {
      var rel = y - RULER_H - MARKER_H;
      if (rel < 0) return -1;
      var idx = Math.floor(rel / state.trackHeight);
      return idx < project.tracks.length ? idx : -1;
    }
    function clipAt(x, y) {
      var idx = trackIndexAtY(y);
      if (idx < 0) return null;
      var track = project.tracks[idx];
      var tick = xToTick(x);
      for (var i = track.clips.length - 1; i >= 0; i--) {
        var clip = track.clips[i];
        var end = clip.start + clip.length * (clip.loop || 1);
        if (tick >= clip.start && tick < end) {
          var clipX = tickToX(clip.start);
          var clipW = tickToX(clip.length * (clip.loop || 1));
          var zone = 'body';
          if (x - clipX < 7) zone = 'trim-left';
          else if (clipX + clipW - x < 7) zone = 'trim-right';
          else if (y - (RULER_H + MARKER_H + idx * state.trackHeight) < 13 &&
                   clipX + clipW - x < 26) zone = 'loop';
          return { track: track, trackIndex: idx, clip: clip, zone: zone };
        }
      }
      return { track: track, trackIndex: idx, clip: null, zone: 'empty' };
    }

    function draw() {
      var ctx = canvas.getContext('2d');
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var w = canvas.width / dpr;
      var hgt = canvas.height / dpr;
      var barTicks = ticksPerBar(project);
      var beatTicks = ticksPerBeat(project);
      ctx.fillStyle = '#0a0e15';
      ctx.fillRect(0, 0, w, hgt);
      /* 音軌列底色 */
      project.tracks.forEach(function (track, idx) {
        var y = RULER_H + MARKER_H + idx * state.trackHeight;
        ctx.fillStyle = idx % 2 ? 'rgba(255,255,255,.018)' : 'rgba(255,255,255,.04)';
        if (track.id === state.selectedTrackId) ctx.fillStyle = 'rgba(20,184,166,.07)';
        ctx.fillRect(0, y, w, state.trackHeight);
        ctx.fillStyle = track.color;
        ctx.globalAlpha = 0.5;
        ctx.fillRect(0, y, 3, state.trackHeight);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = 'rgba(255,255,255,.09)';
        ctx.beginPath();
        ctx.moveTo(0, y + state.trackHeight - 0.5);
        ctx.lineTo(w, y + state.trackHeight - 0.5);
        ctx.stroke();
      });
      /* 格線 */
      var totalTicks = xToTick(w);
      var barPx = barTicks * state.zoomX;
      ctx.font = '10px sans-serif';
      for (var tick = 0; tick <= totalTicks; tick += beatTicks) {
        var x = tickToX(tick);
        var isBar = tick % barTicks === 0;
        ctx.strokeStyle = isBar ? 'rgba(255,255,255,.2)' : 'rgba(255,255,255,.06)';
        ctx.beginPath();
        ctx.moveTo(x + 0.5, RULER_H + MARKER_H);
        ctx.lineTo(x + 0.5, hgt);
        ctx.stroke();
      }
      /* 循環範圍 */
      if (project.loop.on) {
        var loopX = tickToX(project.loop.start);
        var loopW = tickToX(project.loop.end - project.loop.start);
        ctx.fillStyle = 'rgba(245,158,11,.09)';
        ctx.fillRect(loopX, RULER_H, loopW, hgt - RULER_H);
        ctx.fillStyle = 'rgba(245,158,11,.85)';
        ctx.fillRect(loopX, RULER_H, loopW, 3);
      }
      /* 片段 */
      project.tracks.forEach(function (track, idx) {
        var y = RULER_H + MARKER_H + idx * state.trackHeight + 3;
        var clipH = state.trackHeight - 6;
        var audible = trackAudible(project, track);
        track.clips.forEach(function (clip) {
          var loops = clip.loop || 1;
          for (var li = 0; li < loops; li++) {
            var cx = tickToX(clip.start + li * clip.length);
            var cw = Math.max(4, tickToX(clip.length) - 1);
            var selected = clip.id === state.selectedClipId;
            ctx.globalAlpha = audible ? (li === 0 ? 1 : 0.72) : 0.35;
            ctx.fillStyle = hexWithAlpha(track.color, selected ? 0.5 : 0.3);
            roundRectPath(ctx, cx, y, cw, clipH, 5);
            ctx.fill();
            ctx.strokeStyle = selected ? '#ffffff' : track.color;
            ctx.lineWidth = selected ? 2 : 1;
            ctx.stroke();
            /* 迷你音符預覽 */
            if (clip.notes.length && cw > 14) {
              var pitches = clip.notes.map(function (n) { return n.pitch; });
              var minP = Math.min.apply(null, pitches);
              var maxP = Math.max.apply(null, pitches);
              var span = Math.max(12, maxP - minP);
              ctx.fillStyle = 'rgba(255,255,255,.85)';
              clip.notes.forEach(function (note) {
                var nx = cx + (note.start / clip.length) * cw;
                var nw = Math.max(1.5, (note.dur / clip.length) * cw);
                var ny = y + 15 + (1 - (note.pitch - minP) / span) * (clipH - 20);
                ctx.fillRect(nx, ny, nw, 2.4);
              });
            }
            if (li === 0 && cw > 34) {
              ctx.fillStyle = 'rgba(0,0,0,.45)';
              ctx.fillRect(cx + 1, y + 1, Math.min(cw - 2, 150), 13);
              ctx.fillStyle = '#fff';
              ctx.font = 'bold 10px sans-serif';
              ctx.fillText(clip.name + (loops > 1 ? ' ×' + loops : ''),
                cx + 5, y + 11, cw - 10);
            }
            if (li > 0) {
              ctx.fillStyle = 'rgba(255,255,255,.75)';
              ctx.font = '9px sans-serif';
              ctx.fillText('↻', cx + 3, y + 11);
            }
            ctx.globalAlpha = 1;
          }
        });
      });
      /* 尺規 */
      ctx.fillStyle = '#131b29';
      ctx.fillRect(0, 0, w, RULER_H);
      ctx.fillStyle = '#0e1420';
      ctx.fillRect(0, RULER_H, w, MARKER_H);
      ctx.strokeStyle = 'rgba(255,255,255,.16)';
      ctx.beginPath();
      ctx.moveTo(0, RULER_H - 0.5); ctx.lineTo(w, RULER_H - 0.5);
      ctx.moveTo(0, RULER_H + MARKER_H - 0.5); ctx.lineTo(w, RULER_H + MARKER_H - 0.5);
      ctx.stroke();
      ctx.font = '10.5px sans-serif';
      for (var bt = 0; bt <= totalTicks; bt += beatTicks) {
        var bx = tickToX(bt);
        var isBarTick = bt % barTicks === 0;
        ctx.strokeStyle = isBarTick ? 'rgba(255,255,255,.45)' : 'rgba(255,255,255,.16)';
        ctx.beginPath();
        ctx.moveTo(bx + 0.5, isBarTick ? 8 : RULER_H - 8);
        ctx.lineTo(bx + 0.5, RULER_H);
        ctx.stroke();
        if (isBarTick && barPx > 26) {
          ctx.fillStyle = '#a7b4c2';
          ctx.fillText(String(bt / barTicks + 1), bx + 4, 13);
        }
      }
      if (project.loop.on) {
        ctx.fillStyle = 'rgba(245,158,11,.3)';
        ctx.fillRect(tickToX(project.loop.start), 0,
          tickToX(project.loop.end - project.loop.start), RULER_H);
      }
      /* 標記 */
      project.markers.forEach(function (marker) {
        var mx = tickToX(marker.tick);
        ctx.fillStyle = marker.color || '#f59e0b';
        ctx.beginPath();
        ctx.moveTo(mx, RULER_H + 2);
        ctx.lineTo(mx + 9, RULER_H + 2);
        ctx.lineTo(mx, RULER_H + MARKER_H - 2);
        ctx.closePath();
        ctx.fill();
        ctx.font = '10px sans-serif';
        ctx.fillText(marker.name, mx + 11, RULER_H + MARKER_H - 5);
      });
      /* 播放頭 */
      var playTick = state.engine.playing ? state.engine.currentTick() : state.playheadTick;
      var px = tickToX(playTick);
      ctx.strokeStyle = '#f87171';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, hgt);
      ctx.stroke();
      ctx.fillStyle = '#f87171';
      ctx.beginPath();
      ctx.moveTo(px - 6, 0);
      ctx.lineTo(px + 6, 0);
      ctx.lineTo(px, 9);
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = 1;
      /* 跟隨播放頭捲動 */
      if (state.engine.playing && px > scroll.scrollLeft + scroll.clientWidth - 60) {
        scroll.scrollLeft = Math.max(0, px - 80);
      }
    }
    state.onFrame = function () { draw(); };

    /* 捲動同步表頭 */
    scroll.addEventListener('scroll', function () {
      headersScroll.scrollTop = scroll.scrollTop;
      headersInner.style.transform = 'translateY(' + (-scroll.scrollTop) + 'px)';
    });

    /* ---------- 時間軸互動 ---------- */
    var drag = null;
    function eventPos(e) {
      var rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }
    canvas.addEventListener('pointerdown', function (e) {
      canvas.setPointerCapture(e.pointerId);
      var pos = eventPos(e);
      var tick = xToTick(pos.x);
      if (pos.y < RULER_H) {
        var snapped = snapTick(tick, state.grid || ticksPerBeat(project));
        drag = { kind: 'ruler', startTick: snapped, moved: false };
        state.engine.seek(Math.max(0, snapped));
        state.refreshTransport();
        draw();
        return;
      }
      if (pos.y < RULER_H + MARKER_H) {
        var marker = project.markers.find(function (m) {
          return Math.abs(tickToX(m.tick) - pos.x) < 60 && tick >= m.tick &&
            tick < m.tick + ticksPerBar(project);
        });
        if (marker) {
          state.engine.seek(marker.tick);
          state.refreshTransport();
          draw();
          state.status('標記「' + marker.name + '」');
        }
        return;
      }
      var hit = clipAt(pos.x, pos.y);
      if (!hit) return;
      if (hit.clip) {
        state.selectTrack(hit.track.id, hit.clip.id);
        drag = {
          kind: hit.zone,
          track: hit.track,
          clip: hit.clip,
          startX: pos.x,
          startY: pos.y,
          origStart: hit.clip.start,
          origLength: hit.clip.length,
          origLoop: hit.clip.loop || 1,
          origTrackIndex: hit.trackIndex,
          undoPushed: false,
          moved: false
        };
        canvas.classList.add('daw-dragging');
      } else {
        state.selectTrack(hit.track.id, null);
        drag = { kind: 'empty', track: hit.track, startX: pos.x, moved: false };
      }
      buildHeaders();
      draw();
      renderInspector(state);
      updateClipInfo(state);
    });
    canvas.addEventListener('pointermove', function (e) {
      var pos = eventPos(e);
      if (!drag) {
        var hit = pos.y >= RULER_H + MARKER_H ? clipAt(pos.x, pos.y) : null;
        if (hit && hit.clip) {
          canvas.style.cursor = hit.zone === 'body' ? 'grab' :
            (hit.zone === 'loop' ? 'ew-resize' : 'ew-resize');
        } else {
          canvas.style.cursor = pos.y < RULER_H ? 'pointer' : 'crosshair';
        }
        return;
      }
      var tick = xToTick(pos.x);
      if (drag.kind === 'ruler') {
        var snapped = snapTick(tick, state.grid || ticksPerBeat(project));
        if (Math.abs(snapped - drag.startTick) >= ticksPerBeat(project)) {
          drag.moved = true;
          project.loop = {
            on: true,
            start: Math.max(0, Math.min(drag.startTick, snapped)),
            end: Math.max(drag.startTick, snapped)
          };
          state.refreshTransport();
          draw();
        }
        return;
      }
      if (!drag.clip) return;
      var deltaTicks = xToTick(pos.x - drag.startX);
      if (Math.abs(pos.x - drag.startX) < 3 && Math.abs(pos.y - drag.startY) < 3) return;
      if (!drag.undoPushed) {
        state.pushUndo(drag.kind === 'body' ? '移動片段' :
          drag.kind === 'loop' ? '調整循環' : '修剪片段');
        drag.undoPushed = true;
      }
      drag.moved = true;
      var clip = drag.clip;
      if (drag.kind === 'body') {
        var newStart = drag.origStart + deltaTicks;
        if (state.grid) newStart = snapTick(newStart, state.grid);
        clip.start = Math.max(0, Math.round(newStart));
        var targetIdx = trackIndexAtY(pos.y);
        if (targetIdx >= 0 && project.tracks[targetIdx] !== drag.track &&
            project.tracks[targetIdx].type === drag.track.type) {
          drag.track.clips = drag.track.clips.filter(function (c) { return c.id !== clip.id; });
          drag.track = project.tracks[targetIdx];
          drag.track.clips.push(clip);
          state.selectedTrackId = drag.track.id;
          buildHeaders();
        }
      } else if (drag.kind === 'trim-left') {
        var newStart2 = drag.origStart + deltaTicks;
        if (state.grid) newStart2 = snapTick(newStart2, state.grid);
        var maxStart = drag.origStart + drag.origLength - PPQ / 4;
        newStart2 = clamp(Math.round(newStart2), 0, maxStart);
        var shift = newStart2 - drag.origStart;
        clip.start = newStart2;
        clip.length = drag.origLength - shift;
        clip.notes = clip.notes.filter(function (n) {
          return n.start - shift >= 0;
        }).map(function (n) {
          var copy = deepClone(n);
          copy.start = n.start - shift;
          return copy;
        });
        drag.origStart = newStart2;
        drag.origLength = clip.length;
        drag.startX = pos.x;
      } else if (drag.kind === 'trim-right') {
        var newLength = drag.origLength + deltaTicks;
        if (state.grid) newLength = snapTick(newLength, state.grid);
        clip.length = Math.max(PPQ / 4, Math.round(newLength));
      } else if (drag.kind === 'loop') {
        var totalLength = drag.origLength * drag.origLoop + deltaTicks;
        clip.loop = clamp(Math.round(totalLength / drag.origLength), 1, 32);
      }
      layout();
      draw();
      updateClipInfo(state);
    });
    function endDrag() {
      if (!drag) return;
      if (drag.moved) {
        if (drag.clip) {
          drag.track.clips.sort(function (a, b) { return a.start - b.start; });
        }
        state.markDirty();
        state.updateStatusBar();
        layout();
        draw();
      }
      drag = null;
      canvas.classList.remove('daw-dragging');
    }
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('dblclick', function (e) {
      var pos = eventPos(e);
      if (pos.y < RULER_H + MARKER_H) return;
      var hit = clipAt(pos.x, pos.y);
      if (hit && hit.clip) {
        state.selectTrack(hit.track.id, hit.clip.id);
        state.switchView(hit.track.type === 'drum' ? 'steps' : 'piano');
      } else if (hit && hit.track) {
        state.pushUndo('新增片段');
        var barTicks = ticksPerBar(project);
        var start = Math.max(0, snapTick(xToTick(pos.x), barTicks));
        var clip = makeClip(hit.track.name + ' 片段', start, barTicks * 2, []);
        hit.track.clips.push(clip);
        hit.track.clips.sort(function (a, b) { return a.start - b.start; });
        state.selectTrack(hit.track.id, clip.id);
        state.markDirty();
        buildHeaders();
        layout();
        draw();
        renderInspector(state);
        updateClipInfo(state);
        state.status('已新增空白片段（雙擊開啟編輯）');
      }
    });
    canvas.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      var pos = eventPos(e);
      var hit = pos.y >= RULER_H + MARKER_H ? clipAt(pos.x, pos.y) : null;
      if (hit && hit.clip) {
        state.selectTrack(hit.track.id, hit.clip.id);
        buildHeaders();
        draw();
        renderInspector(state);
        state.status('片段「' + hit.clip.name + '」：Ctrl+D 複製、S 分割、Delete 刪除');
      }
    });
    canvas.addEventListener('wheel', function (e) {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        var pos = eventPos(e);
        var tickAtCursor = xToTick(pos.x);
        state.zoomX = clamp(state.zoomX * (e.deltaY < 0 ? 1.18 : 0.85), 0.008, 0.45);
        layout();
        scroll.scrollLeft = Math.max(0, tickToX(tickAtCursor) - (pos.x - scroll.scrollLeft));
        draw();
      }
    }, { passive: false });

    if (!project.tracks.length) {
      var empty = h('div', 'daw-empty', null, timelineWrap);
      empty.innerHTML = '<div class="daw-empty-icon">🎼</div>' +
        '<div>尚無音軌，新增一條開始創作</div>';
      btn('➕ 新增 MIDI 音軌', empty, function () { addTrack(state, 'midi'); },
        null, 'daw-btn daw-primary');
    }
    buildHeaders();
    layout();
    draw();
    state.viewCleanup = function () { state.onFrame = null; };
  }
  function hexWithAlpha(hex, alpha) {
    if (!/^#[0-9a-f]{6}$/i.test(hex || '')) return 'rgba(20,184,166,' + alpha + ')';
    var r = parseInt(hex.slice(1, 3), 16);
    var g = parseInt(hex.slice(3, 5), 16);
    var b = parseInt(hex.slice(5, 7), 16);
    return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
  }
  function updateClipInfo(state) {
    if (!state.clipInfoEl) return;
    var sel = state.selectedClip();
    if (!sel) {
      state.clipInfoEl.textContent = '未選取片段';
      return;
    }
    var clip = sel.clip;
    state.clipInfoEl.textContent = '🎞 ' + sel.track.name + ' / ' + clip.name +
      '・起點 ' + formatPosition(clip.start, state.project) +
      '・長度 ' + (clip.length / PPQ).toFixed(2) + ' 拍' +
      (clip.loop > 1 ? '・循環 ×' + clip.loop : '') +
      '・' + clip.notes.length + ' 音符';
  }


  /* ================================================================ */
  /* 鋼琴捲簾檢視                                                      */
  /* ================================================================ */

  var PIANO_MIN = 21;   /* A0 */
  var PIANO_MAX = 108;  /* C8 */

  function renderPianoView(state) {
    var project = state.project;
    var container = state.viewContainer;
    var sel = state.selectedClip();
    if (!sel) {
      var track = state.selectedTrack() || project.tracks[0];
      if (track && track.clips.length) {
        state.selectTrack(track.id, track.clips[0].id);
        sel = state.selectedClip();
      }
    }
    var toolbar = h('div', 'daw-toolbar', null, container);
    if (!sel) {
      var emptyBox = h('div', 'daw-empty', null, container);
      emptyBox.innerHTML = '<div class="daw-empty-icon">🎹</div>' +
        '<div>尚無可編輯的片段，請先在編曲檢視選取或建立片段</div>';
      btn('🎼 前往編曲', emptyBox, function () { state.switchView('arrange'); },
        null, 'daw-btn daw-primary');
      state.onFrame = null;
      return;
    }
    var track = sel.track;
    var clip = sel.clip;

    /* 片段切換 */
    labelEl('片段', toolbar);
    var clipOptions = [];
    project.tracks.forEach(function (t) {
      t.clips.forEach(function (c) {
        clipOptions.push({ value: t.id + '|' + c.id, label: t.name + ' / ' + c.name });
      });
    });
    selectEl(clipOptions, track.id + '|' + clip.id, toolbar, function (value) {
      var parts = value.split('|');
      state.selectTrack(parts[0], parts[1]);
      state.renderView();
    }, 'daw-select', '選擇要編輯的片段');
    sepV(toolbar);
    /* 工具 */
    var tools = [
      { id: 'draw', label: '✏️ 繪製', title: '點按新增音符，拖曳調整長度' },
      { id: 'select', label: '🖱 選取', title: '拖曳框選音符' },
      { id: 'erase', label: '🧽 橡皮擦', title: '點按刪除音符' }
    ];
    tools.forEach(function (tool) {
      var b = btn(tool.label, toolbar, function () {
        state.pianoTool = tool.id;
        state.renderView();
      }, tool.title, 'daw-btn daw-small daw-tool-btn');
      b.classList.toggle('daw-active-tool', state.pianoTool === tool.id);
    });
    sepV(toolbar);
    btn('🎯 全選', toolbar, function () { selectAllNotes(state); },
      '全選音符（Ctrl+A）', 'daw-btn daw-small');
    btn('🗑 刪除所選', toolbar, function () { deleteSelectedNotes(state); },
      '刪除所選音符（Delete）', 'daw-btn daw-small daw-danger');
    btn('🎚 量化', toolbar, function () { quantizeSelectedNotes(state); },
      '量化至格線（Q）', 'daw-btn daw-small');
    sepV(toolbar);
    labelEl('音階吸附', toolbar);
    selectEl(NOTE_NAMES.map(function (name, i) {
      return { value: i, label: name };
    }), state.scaleRoot, toolbar, function (value) {
      state.scaleRoot = +value;
      draw();
    }, 'daw-select', '音階主音');
    selectEl(SCALES.map(function (s) {
      return { value: s.id, label: s.name };
    }), state.scaleId, toolbar, function (value) {
      state.scaleId = value;
      draw();
    }, 'daw-select', '音階');
    var snapBtn = btn('吸附', toolbar, function () {
      state.scaleSnap = !state.scaleSnap;
      snapBtn.classList.toggle('daw-on', state.scaleSnap);
      state.status(state.scaleSnap ? '音階吸附開啟' : '音階吸附關閉');
    }, '新音符自動吸附至音階', 'daw-btn daw-small');
    snapBtn.classList.toggle('daw-on', state.scaleSnap);

    /* 第二列：變換工具 */
    var toolbar2 = h('div', 'daw-toolbar', null, container);
    labelEl('和弦印章', toolbar2);
    selectEl([{ value: '', label: '關閉（單音）' }].concat(CHORD_TYPES.map(function (c) {
      return { value: c.id, label: c.name + '（' + c.suffix + '）' };
    })), state.chordStamp || '', toolbar2, function (value) {
      state.chordStamp = value || null;
      state.status(state.chordStamp ?
        '和弦印章：' + chordTypeById(state.chordStamp).name : '和弦印章關閉');
    }, 'daw-select', '點按時一次放入整個和弦');
    sepV(toolbar2);
    labelEl('琶音', toolbar2);
    var arpSelect = selectEl(ARP_PATTERNS.map(function (p) {
      return { value: p.id, label: p.name };
    }), 'up', toolbar2, null, 'daw-select', '琶音型態');
    var arpRate = selectEl([
      { value: PPQ / 2, label: '1/8' }, { value: PPQ / 4, label: '1/16' },
      { value: PPQ / 8, label: '1/32' }, { value: PPQ / 3, label: '三連音' }
    ], PPQ / 4, toolbar2, null, 'daw-select', '琶音速率');
    btn('套用琶音', toolbar2, function () {
      applyToSelectedOrAll(state, '琶音', function (notes) {
        return arpeggiate(notes, {
          pattern: arpSelect.value, rate: +arpRate.value, octaves: 2, gate: 0.85
        });
      });
    }, '把所選（或全部）和弦音符轉為琶音', 'daw-btn daw-small');
    sepV(toolbar2);
    btn('🎲 人性化', toolbar2, function () {
      applyToSelectedOrAll(state, '人性化', function (notes) {
        return humanizeNotes(notes, 16, 13);
      });
    }, '隨機微調時機與力度', 'daw-btn daw-small');
    btn('⬆ 移調 +1', toolbar2, function () { transposeSelected(state, 1); },
      '升高半音', 'daw-btn daw-small');
    btn('⬇ 移調 -1', toolbar2, function () { transposeSelected(state, -1); },
      '降低半音', 'daw-btn daw-small');
    btn('⬆ 八度', toolbar2, function () { transposeSelected(state, 12); },
      '升高八度', 'daw-btn daw-small');
    btn('⬇ 八度', toolbar2, function () { transposeSelected(state, -12); },
      '降低八度', 'daw-btn daw-small');
    sepV(toolbar2);
    btn('🎸 刷弦', toolbar2, function () {
      applyToSelectedOrAll(state, '刷弦', function (notes) {
        return strumNotes(notes, 30, 'up');
      });
    }, '和弦音符依序錯開', 'daw-btn daw-small');
    btn('〰 連奏', toolbar2, function () {
      applyToSelectedOrAll(state, '連奏', legatoNotes);
    }, '延長音符至下一個音符', 'daw-btn daw-small');
    btn('✂ 斷奏', toolbar2, function () {
      applyToSelectedOrAll(state, '斷奏', function (notes) {
        return staccatoNotes(notes, 0.45);
      });
    }, '縮短音符長度', 'daw-btn daw-small');
    btn('🔁 逆行', toolbar2, function () {
      applyToSelectedOrAll(state, '逆行', retrogradeNotes);
    }, '時間軸反轉', 'daw-btn daw-small');
    btn('🪞 倒影', toolbar2, function () {
      applyToSelectedOrAll(state, '倒影', function (notes) {
        return invertNotes(notes);
      });
    }, '音高鏡像', 'daw-btn daw-small');
    h('span', 'daw-hint', 'Alt+點按刪除・拖曳音符移動・右緣調整長度・滾輪捲動', toolbar2);

    /* 主捲簾區 */
    var rollWrap = h('div', 'daw-roll-wrap', null, container);
    var keysCanvas = canvasEl(rollWrap, 'daw-roll-keys');
    var rollMain = h('div', 'daw-roll-main', null, rollWrap);
    var scroll = h('div', 'daw-roll-scroll', null, rollMain);
    var canvas = canvasEl(scroll, 'daw-roll-canvas');
    var velocityWrap = h('div', 'daw-velocity-wrap', null, container);
    h('div', 'daw-velocity-label', '力度 VELOCITY', velocityWrap);
    var velocityScroll = h('div', 'daw-velocity-scroll', null, velocityWrap);
    var velocityCanvas = canvasEl(velocityScroll, 'daw-velocity-canvas');

    var zoomBar = h('div', 'daw-zoom-bar', null, container);
    labelEl('水平縮放', zoomBar);
    rangeEl(20, 320, 2, Math.round(state.rollZoomX * 1000), zoomBar, function (value) {
      state.rollZoomX = value / 1000;
      layout();
      draw();
    }, 'daw-range daw-zoom-slider', '鋼琴捲簾水平縮放');
    labelEl('音符高度', zoomBar);
    rangeEl(9, 26, 1, state.rollNoteHeight, zoomBar, function (value) {
      state.rollNoteHeight = Math.round(value);
      layout();
      draw();
    }, 'daw-range daw-zoom-slider', '音符列高度');
    btn('🎯 捲至音符', zoomBar, function () { scrollToNotes(); },
      '捲動至片段音符範圍', 'daw-btn daw-small');
    var ghostBtn = btn('👻 幽靈音符', zoomBar, function () {
      state.showGhost = state.showGhost === false ? true : false;
      ghostBtn.classList.toggle('daw-on', state.showGhost !== false);
      draw();
    }, '顯示其他音軌的音符（幽靈）', 'daw-btn daw-small daw-on');
    ghostBtn.classList.toggle('daw-on', state.showGhost !== false);
    state.clipInfoEl = h('span', 'daw-clip-info', '', zoomBar);
    updateClipInfo(state);

    function noteCount() { return PIANO_MAX - PIANO_MIN + 1; }
    function contentWidth() {
      return Math.max(scroll.clientWidth || 600,
        (clip.length + PPQ * 4) * state.rollZoomX);
    }
    function contentHeight() {
      return RULER_H + noteCount() * state.rollNoteHeight;
    }
    function layout() {
      fitCanvas(canvas, contentWidth(), contentHeight());
      fitCanvas(keysCanvas, 64, Math.max(scroll.clientHeight || 300, contentHeight()));
      fitCanvas(velocityCanvas, contentWidth(), 74);
    }
    function tickToX(tick) { return tick * state.rollZoomX; }
    function xToTick(x) { return x / state.rollZoomX; }
    function pitchToY(pitch) {
      return RULER_H + (PIANO_MAX - pitch) * state.rollNoteHeight;
    }
    function yToPitch(y) {
      return PIANO_MAX - Math.floor((y - RULER_H) / state.rollNoteHeight);
    }
    function scrollToNotes() {
      if (!clip.notes.length) {
        scroll.scrollTop = Math.max(0, pitchToY(72) - 120);
        return;
      }
      var pitches = clip.notes.map(function (n) { return n.pitch; });
      var mid = (Math.min.apply(null, pitches) + Math.max.apply(null, pitches)) / 2;
      scroll.scrollTop = Math.max(0, pitchToY(mid) - scroll.clientHeight / 2);
      scroll.scrollLeft = 0;
    }

    function drawKeys() {
      var ctx = keysCanvas.getContext('2d');
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var hgt = keysCanvas.height / dpr;
      ctx.fillStyle = '#0a0e15';
      ctx.fillRect(0, 0, 64, hgt);
      ctx.fillStyle = '#131b29';
      ctx.fillRect(0, 0, 64, RULER_H);
      var scrollTop = scroll.scrollTop;
      for (var pitch = PIANO_MIN; pitch <= PIANO_MAX; pitch++) {
        var y = pitchToY(pitch) - scrollTop;
        if (y + state.rollNoteHeight < RULER_H || y > hgt) continue;
        var black = isBlackKey(pitch);
        var inScaleNow = inScale(pitch, state.scaleRoot, state.scaleId);
        ctx.fillStyle = black ? '#161d2a' : '#e8edf4';
        ctx.fillRect(0, y, black ? 40 : 64, state.rollNoteHeight - 0.5);
        if (pitchClass(pitch) === state.scaleRoot) {
          ctx.fillStyle = '#f59e0b';
          ctx.fillRect(60, y, 4, state.rollNoteHeight - 0.5);
        } else if (inScaleNow) {
          ctx.fillStyle = 'rgba(20,184,166,.8)';
          ctx.fillRect(61, y, 3, state.rollNoteHeight - 0.5);
        }
        if (pitchClass(pitch) === 0 || state.rollNoteHeight >= 17) {
          ctx.fillStyle = black ? '#a7b4c2' : '#42536a';
          ctx.font = (pitchClass(pitch) === 0 ? 'bold ' : '') + '9.5px sans-serif';
          ctx.fillText(noteName(pitch), black ? 3 : 34, y + state.rollNoteHeight - 3.5);
        }
      }
      ctx.fillStyle = '#a7b4c2';
      ctx.font = '10px sans-serif';
      ctx.fillText(track.name.slice(0, 8), 4, 18);
    }

    function draw() {
      var ctx = canvas.getContext('2d');
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var w = canvas.width / dpr;
      var hgt = canvas.height / dpr;
      var barTicks = ticksPerBar(project);
      var beatTicks = ticksPerBeat(project);
      ctx.fillStyle = '#0a0e15';
      ctx.fillRect(0, 0, w, hgt);
      var scalePcs = scalePitchClasses(state.scaleRoot, state.scaleId);
      for (var pitch = PIANO_MIN; pitch <= PIANO_MAX; pitch++) {
        var y = pitchToY(pitch);
        var pc = pitchClass(pitch);
        if (isBlackKey(pitch)) {
          ctx.fillStyle = 'rgba(0,0,0,.42)';
          ctx.fillRect(0, y, w, state.rollNoteHeight);
        }
        if (pc === state.scaleRoot) {
          ctx.fillStyle = 'rgba(245,158,11,.07)';
          ctx.fillRect(0, y, w, state.rollNoteHeight);
        } else if (scalePcs.indexOf(pc) >= 0) {
          ctx.fillStyle = 'rgba(20,184,166,.045)';
          ctx.fillRect(0, y, w, state.rollNoteHeight);
        }
        if (pc === 0) {
          ctx.strokeStyle = 'rgba(255,255,255,.22)';
          ctx.beginPath();
          ctx.moveTo(0, y + state.rollNoteHeight - 0.5);
          ctx.lineTo(w, y + state.rollNoteHeight - 0.5);
          ctx.stroke();
        }
      }
      var totalTicks = xToTick(w);
      for (var tick = 0; tick <= totalTicks; tick += beatTicks) {
        var x = tickToX(tick);
        var isBar = tick % barTicks === 0;
        ctx.strokeStyle = isBar ? 'rgba(255,255,255,.24)' : 'rgba(255,255,255,.07)';
        ctx.beginPath();
        ctx.moveTo(x + 0.5, RULER_H);
        ctx.lineTo(x + 0.5, hgt);
        ctx.stroke();
      }
      /* 片段範圍外遮罩 */
      var clipW = tickToX(clip.length);
      ctx.fillStyle = 'rgba(0,0,0,.45)';
      ctx.fillRect(clipW, RULER_H, Math.max(0, w - clipW), hgt - RULER_H);
      ctx.strokeStyle = 'rgba(245,158,11,.7)';
      ctx.beginPath();
      ctx.moveTo(clipW, RULER_H);
      ctx.lineTo(clipW, hgt);
      ctx.stroke();
      /* 幽靈音符 */
      if (state.showGhost !== false) {
        project.tracks.forEach(function (other) {
          if (other.id === track.id) return;
          other.clips.forEach(function (otherClip) {
            otherClip.notes.forEach(function (note) {
              var rel = otherClip.start + note.start - clip.start;
              if (rel + note.dur < 0 || rel > clip.length) return;
              ctx.fillStyle = hexWithAlpha(other.color, 0.28);
              roundRectPath(ctx, tickToX(Math.max(0, rel)),
                pitchToY(note.pitch) + 1.5,
                Math.max(3, tickToX(note.dur)), state.rollNoteHeight - 3, 3);
              ctx.fill();
            });
          });
        });
      }
      /* 音符 */
      clip.notes.forEach(function (note) {
        var nx = tickToX(note.start);
        var nw = Math.max(4, tickToX(note.dur) - 1);
        var ny = pitchToY(note.pitch) + 1;
        var nh = state.rollNoteHeight - 2;
        var selected = !!state.selectedNoteIds[note.id];
        var inScaleNow = scalePcs.indexOf(pitchClass(note.pitch)) >= 0;
        ctx.fillStyle = selected ? '#f59e0b' :
          (inScaleNow ? track.color : '#f87171');
        ctx.globalAlpha = 0.45 + (note.vel / 127) * 0.55;
        roundRectPath(ctx, nx, ny, nw, nh, 3);
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = selected ? '#fff' : 'rgba(0,0,0,.55)';
        ctx.lineWidth = selected ? 1.8 : 1;
        ctx.stroke();
        if (nw > 34 && state.rollNoteHeight >= 13) {
          ctx.fillStyle = 'rgba(0,0,0,.75)';
          ctx.font = 'bold 9.5px sans-serif';
          ctx.fillText(noteName(note.pitch), nx + 4, ny + nh - 3.5);
        }
      });
      ctx.lineWidth = 1;
      /* 尺規 */
      ctx.fillStyle = '#131b29';
      ctx.fillRect(0, 0, w, RULER_H);
      ctx.font = '10.5px sans-serif';
      for (var bt = 0; bt <= totalTicks; bt += beatTicks) {
        var bx = tickToX(bt);
        var isBarTick = bt % barTicks === 0;
        ctx.strokeStyle = isBarTick ? 'rgba(255,255,255,.45)' : 'rgba(255,255,255,.16)';
        ctx.beginPath();
        ctx.moveTo(bx + 0.5, isBarTick ? 8 : RULER_H - 8);
        ctx.lineTo(bx + 0.5, RULER_H);
        ctx.stroke();
        if (isBarTick) {
          ctx.fillStyle = '#a7b4c2';
          ctx.fillText(String((clip.start + bt) / barTicks + 1), bx + 4, 13);
        }
      }
      /* 框選矩形 */
      if (drag && drag.kind === 'marquee') {
        ctx.fillStyle = 'rgba(96,165,250,.16)';
        ctx.strokeStyle = '#60a5fa';
        var rx = Math.min(drag.startX, drag.curX);
        var ry = Math.min(drag.startY, drag.curY);
        var rw = Math.abs(drag.curX - drag.startX);
        var rh = Math.abs(drag.curY - drag.startY);
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);
      }
      /* 播放頭 */
      var playTick = state.engine.playing ? state.engine.currentTick() : state.playheadTick;
      var relPlay = playTick - clip.start;
      if (relPlay >= -PPQ && relPlay <= clip.length + PPQ) {
        var px = tickToX(relPlay);
        ctx.strokeStyle = '#f87171';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, hgt);
        ctx.stroke();
        ctx.lineWidth = 1;
      }
      drawKeys();
      drawVelocity();
    }
    function drawVelocity() {
      var ctx = velocityCanvas.getContext('2d');
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var w = velocityCanvas.width / dpr;
      ctx.fillStyle = '#0a0e15';
      ctx.fillRect(0, 0, w, 74);
      ctx.strokeStyle = 'rgba(255,255,255,.1)';
      [0.25, 0.5, 0.75].forEach(function (frac) {
        ctx.beginPath();
        ctx.moveTo(0, 74 - frac * 64 - 4);
        ctx.lineTo(w, 74 - frac * 64 - 4);
        ctx.stroke();
      });
      ctx.fillStyle = '#71808f';
      ctx.font = '9px sans-serif';
      ctx.fillText('127', 3, 12);
      ctx.fillText('64', 3, 42);
      ctx.fillText('1', 3, 70);
      clip.notes.forEach(function (note) {
        var nx = tickToX(note.start);
        var barH = (note.vel / 127) * 64;
        var selected = !!state.selectedNoteIds[note.id];
        ctx.fillStyle = selected ? '#f59e0b' : track.color;
        ctx.fillRect(nx, 74 - 4 - barH, Math.max(3, tickToX(note.dur) * 0.6), barH);
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.arc(nx + 2, 74 - 4 - barH, 3, 0, Math.PI * 2);
        ctx.fill();
      });
      var playTick = state.engine.playing ? state.engine.currentTick() : state.playheadTick;
      var relPlay = playTick - clip.start;
      if (relPlay >= 0 && relPlay <= clip.length) {
        ctx.strokeStyle = '#f87171';
        ctx.beginPath();
        ctx.moveTo(tickToX(relPlay), 0);
        ctx.lineTo(tickToX(relPlay), 74);
        ctx.stroke();
      }
      velocityScroll.scrollLeft = scroll.scrollLeft;
    }
    state.onFrame = function () { draw(); };
    scroll.addEventListener('scroll', function () {
      drawKeys();
      velocityScroll.scrollLeft = scroll.scrollLeft;
    });

    /* ---------- 捲簾互動 ---------- */
    var drag = null;
    function eventPos(e, el) {
      var rect = (el || canvas).getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }
    function noteAt(x, y) {
      var tick = xToTick(x);
      var pitch = yToPitch(y);
      for (var i = clip.notes.length - 1; i >= 0; i--) {
        var note = clip.notes[i];
        if (note.pitch === pitch && tick >= note.start && tick < note.start + note.dur) {
          var noteX = tickToX(note.start);
          var noteW = tickToX(note.dur);
          var zone = (x > noteX + noteW - 8 && noteW > 16) ? 'resize' : 'body';
          return { note: note, zone: zone };
        }
      }
      return null;
    }
    function auditionPitch(pitch) {
      state.engine.audition(track, pitch, state.velocity);
    }
    keysCanvas.addEventListener('pointerdown', function (e) {
      var rect = keysCanvas.getBoundingClientRect();
      var y = e.clientY - rect.top + scroll.scrollTop;
      var pitch = yToPitch(y);
      if (pitch >= PIANO_MIN && pitch <= PIANO_MAX) {
        noteOnFromUi(state, pitch, state.velocity);
        var release = function () {
          noteOffFromUi(state, pitch);
          window.removeEventListener('pointerup', release);
        };
        window.addEventListener('pointerup', release);
      }
    });
    canvas.addEventListener('pointerdown', function (e) {
      canvas.setPointerCapture(e.pointerId);
      var pos = eventPos(e);
      if (pos.y < RULER_H) {
        var absTick = clip.start + Math.max(0, snapTick(xToTick(pos.x), state.grid || PPQ / 4));
        state.engine.seek(absTick);
        state.refreshTransport();
        draw();
        return;
      }
      var pitch = clamp(yToPitch(pos.y), PIANO_MIN, PIANO_MAX);
      var tick = Math.max(0, xToTick(pos.x));
      var hit = noteAt(pos.x, pos.y);
      if (e.altKey || state.pianoTool === 'erase') {
        if (hit) {
          state.pushUndo('刪除音符');
          clip.notes = clip.notes.filter(function (n) { return n.id !== hit.note.id; });
          delete state.selectedNoteIds[hit.note.id];
          state.markDirty();
          state.updateStatusBar();
          draw();
          updateClipInfo(state);
        }
        return;
      }
      if (hit) {
        if (!e.shiftKey && !state.selectedNoteIds[hit.note.id]) {
          state.selectedNoteIds = {};
        }
        state.selectedNoteIds[hit.note.id] = true;
        auditionPitch(hit.note.pitch);
        drag = {
          kind: hit.zone === 'resize' ? 'resize' : 'move',
          note: hit.note,
          startX: pos.x, startY: pos.y,
          orig: {},
          undoPushed: false, moved: false
        };
        clip.notes.forEach(function (n) {
          if (state.selectedNoteIds[n.id]) {
            drag.orig[n.id] = { start: n.start, pitch: n.pitch, dur: n.dur };
          }
        });
        draw();
        return;
      }
      if (state.pianoTool === 'select') {
        drag = { kind: 'marquee', startX: pos.x, startY: pos.y, curX: pos.x, curY: pos.y,
          additive: e.shiftKey };
        if (!e.shiftKey) state.selectedNoteIds = {};
        draw();
        return;
      }
      /* 繪製新音符 / 和弦印章 */
      state.pushUndo(state.chordStamp ? '放入和弦' : '新增音符');
      var startTick = state.grid ? snapTick(tick, state.grid) : Math.round(tick);
      startTick = clamp(startTick, 0, Math.max(0, clip.length - 30));
      var notePitch = pitch;
      if (state.scaleSnap) notePitch = snapToScale(notePitch, state.scaleRoot, state.scaleId);
      var dur = state.grid || PPQ / 2;
      var pitches = state.chordStamp ?
        chordNotes(notePitch, state.chordStamp, 0) : [notePitch];
      var created = pitches.map(function (p) {
        var note = makeNote(clamp(p, PIANO_MIN, PIANO_MAX), startTick, dur, state.velocity);
        clip.notes.push(note);
        return note;
      });
      clip.notes.sort(function (a, b) { return a.start - b.start || a.pitch - b.pitch; });
      state.selectedNoteIds = {};
      created.forEach(function (n) { state.selectedNoteIds[n.id] = true; });
      created.forEach(function (n) { auditionPitch(n.pitch); });
      drag = {
        kind: 'resize', note: created[0],
        startX: pos.x, startY: pos.y, orig: {}, undoPushed: true, moved: false
      };
      created.forEach(function (n) {
        drag.orig[n.id] = { start: n.start, pitch: n.pitch, dur: n.dur };
      });
      state.markDirty();
      state.updateStatusBar();
      draw();
      updateClipInfo(state);
    });
    canvas.addEventListener('pointermove', function (e) {
      var pos = eventPos(e);
      if (!drag) {
        var hit = pos.y >= RULER_H ? noteAt(pos.x, pos.y) : null;
        canvas.style.cursor = hit ?
          (hit.zone === 'resize' ? 'ew-resize' : 'move') : 'crosshair';
        return;
      }
      if (drag.kind === 'marquee') {
        drag.curX = pos.x;
        drag.curY = pos.y;
        draw();
        return;
      }
      var deltaTicks = xToTick(pos.x - drag.startX);
      var deltaPitch = Math.round((drag.startY - pos.y) / state.rollNoteHeight);
      if (Math.abs(pos.x - drag.startX) < 2 && Math.abs(pos.y - drag.startY) < 2) return;
      if (!drag.undoPushed) {
        state.pushUndo(drag.kind === 'resize' ? '調整音符長度' : '移動音符');
        drag.undoPushed = true;
      }
      drag.moved = true;
      clip.notes.forEach(function (note) {
        var orig = drag.orig[note.id];
        if (!orig) return;
        if (drag.kind === 'move') {
          var newStart = orig.start + deltaTicks;
          if (state.grid) newStart = snapTick(newStart, state.grid);
          note.start = clamp(Math.round(newStart), 0, clip.length - 30);
          var newPitch = clamp(orig.pitch + deltaPitch, PIANO_MIN, PIANO_MAX);
          if (state.scaleSnap) newPitch = snapToScale(newPitch, state.scaleRoot, state.scaleId);
          if (newPitch !== note.pitch && note.id === drag.note.id) auditionPitch(newPitch);
          note.pitch = newPitch;
        } else if (drag.kind === 'resize') {
          var newDur = orig.dur + deltaTicks;
          if (state.grid) newDur = snapTick(newDur, state.grid);
          note.dur = clamp(Math.round(newDur), 30, clip.length - note.start);
        }
      });
      draw();
    });
    function endRollDrag() {
      if (!drag) return;
      if (drag.kind === 'marquee') {
        var x1 = Math.min(drag.startX, drag.curX);
        var x2 = Math.max(drag.startX, drag.curX);
        var y1 = Math.min(drag.startY, drag.curY);
        var y2 = Math.max(drag.startY, drag.curY);
        clip.notes.forEach(function (note) {
          var nx = tickToX(note.start);
          var ny = pitchToY(note.pitch);
          if (nx >= x1 && nx <= x2 && ny >= y1 && ny <= y2) {
            state.selectedNoteIds[note.id] = true;
          }
        });
        state.status('已選取 ' + Object.keys(state.selectedNoteIds).length + ' 個音符');
      }
      if (drag.moved || drag.kind === 'resize') {
        clip.notes.sort(function (a, b) { return a.start - b.start || a.pitch - b.pitch; });
        state.markDirty();
      }
      drag = null;
      draw();
      updateClipInfo(state);
    }
    canvas.addEventListener('pointerup', endRollDrag);
    canvas.addEventListener('pointercancel', endRollDrag);
    canvas.addEventListener('dblclick', function (e) {
      var pos = eventPos(e);
      var hit = noteAt(pos.x, pos.y);
      if (hit) {
        state.pushUndo('刪除音符');
        clip.notes = clip.notes.filter(function (n) { return n.id !== hit.note.id; });
        delete state.selectedNoteIds[hit.note.id];
        state.markDirty();
        draw();
        updateClipInfo(state);
      }
    });
    canvas.addEventListener('wheel', function (e) {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        state.rollZoomX = clamp(state.rollZoomX * (e.deltaY < 0 ? 1.18 : 0.85), 0.02, 0.5);
        layout();
        draw();
      }
    }, { passive: false });

    /* 力度車道互動 */
    var velDrag = null;
    velocityCanvas.addEventListener('pointerdown', function (e) {
      velocityCanvas.setPointerCapture(e.pointerId);
      var pos = eventPos(e, velocityCanvas);
      var tick = xToTick(pos.x);
      var nearest = null;
      var bestDist = Infinity;
      clip.notes.forEach(function (note) {
        var dist = Math.abs(note.start - tick);
        if (dist < bestDist) { bestDist = dist; nearest = note; }
      });
      if (nearest && bestDist < PPQ) {
        state.pushUndo('調整力度');
        velDrag = { note: nearest };
        applyVelocity(pos.y);
      }
    });
    function applyVelocity(y) {
      if (!velDrag) return;
      var vel = clamp(Math.round((74 - 4 - y) / 64 * 127), 1, 127);
      velDrag.note.vel = vel;
      if (state.selectedNoteIds[velDrag.note.id]) {
        clip.notes.forEach(function (note) {
          if (state.selectedNoteIds[note.id]) note.vel = vel;
        });
      }
      state.markDirty();
      draw();
      state.status('力度：' + vel);
    }
    velocityCanvas.addEventListener('pointermove', function (e) {
      if (!velDrag) return;
      var pos = eventPos(e, velocityCanvas);
      applyVelocity(pos.y);
    });
    velocityCanvas.addEventListener('pointerup', function () {
      if (velDrag) auditionPitch(velDrag.note.pitch);
      velDrag = null;
    });

    layout();
    draw();
    requestAnimationFrame(function () {
      layout();
      scrollToNotes();
      draw();
    });
    state.viewCleanup = function () { state.onFrame = null; };
  }
  function applyToSelectedOrAll(state, label, transform) {
    var sel = state.selectedClip();
    if (!sel) return;
    var ids = state.selectedNoteIds;
    var hasSelection = Object.keys(ids).length > 0;
    var target = hasSelection ?
      sel.clip.notes.filter(function (n) { return ids[n.id]; }) : sel.clip.notes;
    if (!target.length) { state.status('片段中沒有音符'); return; }
    state.pushUndo(label);
    var transformed = transform(deepClone(target));
    transformed.forEach(function (n) {
      if (!n.id || sel.clip.notes.some(function (old) { return old.id === n.id; })) {
        n.id = uid('note');
      }
      n.start = clamp(Math.round(n.start), 0, sel.clip.length - 30);
      n.dur = clamp(Math.round(n.dur), 30, sel.clip.length - n.start);
      n.pitch = clamp(Math.round(n.pitch), 0, 127);
      n.vel = clamp(Math.round(n.vel), 1, 127);
    });
    if (hasSelection) {
      sel.clip.notes = sel.clip.notes.filter(function (n) { return !ids[n.id]; })
        .concat(transformed);
    } else {
      sel.clip.notes = transformed;
    }
    sel.clip.notes.sort(function (a, b) { return a.start - b.start || a.pitch - b.pitch; });
    state.selectedNoteIds = {};
    transformed.forEach(function (n) { state.selectedNoteIds[n.id] = true; });
    state.markDirty();
    state.renderView();
    state.updateStatusBar();
    state.status('已套用' + label + '（' + transformed.length + ' 個音符）');
  }
  function transposeSelected(state, semitones) {
    applyToSelectedOrAll(state, '移調 ' + (semitones > 0 ? '+' : '') + semitones,
      function (notes) {
        return transposeNotes(notes, semitones,
          state.scaleSnap ? state.scaleRoot : 0,
          state.scaleSnap ? state.scaleId : null);
      });
  }


  /* ================================================================ */
  /* 步進音序檢視（鼓組）                                              */
  /* ================================================================ */

  function stepClipFor(state, track) {
    var sel = state.selectedClip();
    if (sel && sel.track.id === track.id) return sel.clip;
    if (!track.clips.length) {
      var clip = makeClip('鼓型', 0, ticksPerBar(state.project), []);
      track.clips.push(clip);
      return clip;
    }
    return track.clips[0];
  }
  function renderStepsView(state) {
    var project = state.project;
    var container = state.viewContainer;
    var drumTracks = project.tracks.filter(function (t) { return t.type === 'drum'; });
    var track = drumTracks.find(function (t) { return t.id === state.stepTrackId; }) ||
      (state.selectedTrack() && state.selectedTrack().type === 'drum' ?
        state.selectedTrack() : drumTracks[0]);
    var toolbar = h('div', 'daw-toolbar', null, container);
    if (!track) {
      var emptyBox = h('div', 'daw-empty', null, container);
      emptyBox.innerHTML = '<div class="daw-empty-icon">🥁</div>' +
        '<div>尚無鼓組音軌</div>';
      btn('➕ 新增鼓組音軌', emptyBox, function () {
        var created = addTrack(state, 'drum');
        state.stepTrackId = created.id;
        state.switchView('steps');
      }, null, 'daw-btn daw-primary');
      state.onFrame = null;
      return;
    }
    state.stepTrackId = track.id;
    var clip = stepClipFor(state, track);
    var steps = track.stepLength || 16;
    var stepTick = PPQ / 4;

    labelEl('鼓組音軌', toolbar);
    selectEl(drumTracks.map(function (t) {
      return { value: t.id, label: '🥁 ' + t.name };
    }), track.id, toolbar, function (value) {
      state.stepTrackId = value;
      var next = project.tracks.find(function (t) { return t.id === value; });
      if (next) state.selectTrack(next.id, next.clips.length ? next.clips[0].id : null);
      state.renderView();
    }, 'daw-select', '選擇鼓組音軌');
    labelEl('片段', toolbar);
    selectEl(track.clips.map(function (c) {
      return { value: c.id, label: c.name };
    }), clip.id, toolbar, function (value) {
      state.selectTrack(track.id, value);
      state.renderView();
    }, 'daw-select', '選擇鼓型片段');
    sepV(toolbar);
    labelEl('步數', toolbar);
    selectEl([
      { value: 16, label: '16 步（1 小節）' },
      { value: 32, label: '32 步（2 小節）' }
    ], steps, toolbar, function (value) {
      state.pushUndo('變更步數');
      track.stepLength = +value;
      clip.length = ticksPerBar(project) * (track.stepLength / 16);
      state.markDirty();
      state.renderView();
    }, 'daw-select', '鼓型長度');
    labelEl('循環', toolbar);
    selectEl([1, 2, 4, 8].map(function (n) {
      return { value: n, label: '×' + n };
    }), clip.loop || 1, toolbar, function (value) {
      state.pushUndo('片段循環');
      clip.loop = +value;
      state.markDirty();
      state.status('鼓型循環 ×' + value);
    }, 'daw-select', '片段在編曲中的循環次數');
    sepV(toolbar);
    labelEl('風格鼓型', toolbar);
    var patternSelect = selectEl(DRUM_PATTERNS.map(function (p) {
      return { value: p.id, label: p.name };
    }), 'pop', toolbar, null, 'daw-select', '預設鼓型');
    btn('載入鼓型', toolbar, function () {
      var pattern = DRUM_PATTERNS.find(function (p) { return p.id === patternSelect.value; });
      if (!pattern) return;
      state.pushUndo('載入鼓型');
      clip.notes = patternToNotes(pattern, steps);
      if (steps === 32) {
        var second = patternToNotes(pattern, 16).map(function (n) {
          n.start += 16 * stepTick;
          return n;
        });
        clip.notes = clip.notes.concat(second);
      }
      clip.name = pattern.name + ' 鼓型';
      state.markDirty();
      state.renderView();
      state.updateStatusBar();
      state.status('已載入「' + pattern.name + '」鼓型');
    }, '以預設鼓型取代目前內容', 'daw-btn daw-small daw-primary');
    btn('🎲 隨機', toolbar, function () {
      state.pushUndo('隨機鼓型');
      clip.notes = randomDrumNotes(steps);
      state.markDirty();
      state.renderView();
      state.updateStatusBar();
      state.status('已產生隨機鼓型');
    }, '隨機產生鼓型', 'daw-btn daw-small');
    btn('🧹 清除', toolbar, function () {
      state.pushUndo('清除鼓型');
      clip.notes = [];
      state.markDirty();
      state.renderView();
      state.updateStatusBar();
    }, '清除所有步進', 'daw-btn daw-small daw-danger');

    var toolbar2 = h('div', 'daw-toolbar', null, container);
    labelEl('歐幾里得填充', toolbar2);
    var euclidVoice = selectEl(DRUM_VOICES.map(function (v) {
      return { value: v.id, label: v.icon + ' ' + v.name };
    }), 'hat-closed', toolbar2, null, 'daw-select', '目標聲部');
    labelEl('擊數', toolbar2);
    var euclidPulses = numberEl(5, toolbar2, null, 'daw-input', '歐幾里得擊數');
    euclidPulses.style.width = '58px';
    euclidPulses.min = 0; euclidPulses.max = 32;
    labelEl('旋轉', toolbar2);
    var euclidRotation = numberEl(0, toolbar2, null, 'daw-input', '旋轉偏移');
    euclidRotation.style.width = '58px';
    btn('套用歐幾里得', toolbar2, function () {
      var voice = DRUM_VOICES.find(function (v) { return v.id === euclidVoice.value; });
      if (!voice) return;
      state.pushUndo('歐幾里得填充');
      clip.notes = clip.notes.filter(function (n) { return n.pitch !== voice.midi; });
      var pattern = euclidean(steps,
        clamp(Math.round(+euclidPulses.value || 0), 0, steps),
        Math.round(+euclidRotation.value || 0));
      pattern.forEach(function (on, i) {
        if (on) {
          clip.notes.push(makeNote(voice.midi, i * stepTick, stepTick - 20,
            i % 4 === 0 ? 116 : 92));
        }
      });
      clip.notes.sort(function (a, b) { return a.start - b.start; });
      state.markDirty();
      state.renderView();
      state.updateStatusBar();
      state.status(voice.name + '：歐幾里得 E(' +
        euclidPulses.value + ',' + steps + ')');
    }, '以歐幾里得節奏填充所選聲部', 'daw-btn daw-small');
    sepV(toolbar2);
    btn('🎲 人性化力度', toolbar2, function () {
      state.pushUndo('人性化力度');
      clip.notes = humanizeNotes(clip.notes, 6, 16);
      state.markDirty();
      state.renderView();
    }, '隨機微調每步力度與時機', 'daw-btn daw-small');
    btn('⬆ 全部力度 +10', toolbar2, function () {
      state.pushUndo('調整力度');
      clip.notes.forEach(function (n) { n.vel = clamp(n.vel + 10, 1, 127); });
      state.markDirty();
      state.renderView();
    }, null, 'daw-btn daw-small');
    btn('⬇ 全部力度 -10', toolbar2, function () {
      state.pushUndo('調整力度');
      clip.notes.forEach(function (n) { n.vel = clamp(n.vel - 10, 1, 127); });
      state.markDirty();
      state.renderView();
    }, null, 'daw-btn daw-small');
    h('span', 'daw-hint',
      '點按格子開/關・右鍵或 Shift+點按循環力度・點聲部名稱試聽', toolbar2);

    var wrap = h('div', 'daw-steps-wrap', null, container);
    var grid = h('div', 'daw-step-grid', null, wrap);
    var ruler = h('div', 'daw-step-ruler', null, grid);
    for (var s = 0; s < steps; s++) {
      var cell = h('span', s % 4 === 0 ? 'daw-beat-num' : '',
        s % 4 === 0 ? String(s / 4 + 1) : '·', ruler);
      cell.title = '第 ' + (s + 1) + ' 步';
    }
    var cellEls = {};   /* voiceId:step -> button */
    DRUM_VOICES.forEach(function (voice) {
      var row = h('div', 'daw-step-row', null, grid);
      var voiceBtn = h('button', 'daw-step-voice', null, row);
      voiceBtn.type = 'button';
      voiceBtn.title = '試聽 ' + voice.name;
      h('span', 'daw-step-voice-icon', voice.icon, voiceBtn);
      h('span', 'daw-step-voice-name', voice.name, voiceBtn);
      voiceBtn.addEventListener('click', function () {
        state.engine.audition(track, voice.midi, 112);
      });
      for (var step = 0; step < steps; step++) {
        (function (stepIdx) {
          var note = clip.notes.find(function (n) {
            return n.pitch === voice.midi &&
              Math.round(n.start / stepTick) === stepIdx;
          });
          var cellBtn = h('button', 'daw-step-cell', null, row);
          cellBtn.type = 'button';
          cellBtn.style.setProperty('--daw-step-color', voice.color);
          if (stepIdx % 4 === 0) cellBtn.classList.add('daw-beat-start');
          if (note) {
            cellBtn.classList.add('daw-step-on');
            var velBar = h('span', 'daw-step-vel', null, cellBtn);
            var velFill = h('i', null, null, velBar);
            velFill.style.width = Math.round(note.vel / 127 * 100) + '%';
            cellBtn.title = voice.name + ' 第 ' + (stepIdx + 1) +
              ' 步・力度 ' + note.vel;
          } else {
            cellBtn.title = voice.name + ' 第 ' + (stepIdx + 1) + ' 步';
          }
          cellEls[voice.id + ':' + stepIdx] = cellBtn;
          cellBtn.addEventListener('click', function (e) {
            toggleStep(state, track, clip, voice, stepIdx, e.shiftKey);
          });
          cellBtn.addEventListener('contextmenu', function (e) {
            e.preventDefault();
            toggleStep(state, track, clip, voice, stepIdx, true);
          });
        })(step);
      }
    });
    var info = h('p', 'daw-hint',
      '片段「' + clip.name + '」・' + clip.notes.length + ' 個鼓點・' +
      steps + ' 步・循環 ×' + (clip.loop || 1) +
      '。在編曲檢視拖曳片段右上角可調整循環次數。', wrap);
    info.style.marginTop = '12px';

    /* 播放步進指示 */
    var lastStep = -1;
    state.onFrame = function () {
      if (!state.engine.playing) {
        if (lastStep !== -1) {
          Object.keys(cellEls).forEach(function (key) {
            cellEls[key].classList.remove('daw-step-playing');
          });
          lastStep = -1;
        }
        return;
      }
      var tick = state.engine.currentTick();
      var rel = tick - clip.start;
      var totalLength = clip.length * (clip.loop || 1);
      if (rel < 0 || rel >= totalLength) return;
      var stepIdx = Math.floor((rel % clip.length) / stepTick) % steps;
      if (stepIdx === lastStep) return;
      lastStep = stepIdx;
      Object.keys(cellEls).forEach(function (key) {
        var idx = +key.split(':')[1];
        cellEls[key].classList.toggle('daw-step-playing', idx === stepIdx);
      });
    };
    state.viewCleanup = function () { state.onFrame = null; };
  }
  function toggleStep(state, track, clip, voice, stepIdx, cycleVelocity) {
    var stepTick = PPQ / 4;
    var existing = clip.notes.find(function (n) {
      return n.pitch === voice.midi && Math.round(n.start / stepTick) === stepIdx;
    });
    state.pushUndo('編輯鼓型');
    if (existing && cycleVelocity) {
      var levels = [64, 88, 112, 127];
      var next = levels.find(function (v) { return v > existing.vel + 4; });
      if (next) existing.vel = next;
      else clip.notes = clip.notes.filter(function (n) { return n.id !== existing.id; });
    } else if (existing) {
      clip.notes = clip.notes.filter(function (n) { return n.id !== existing.id; });
    } else {
      clip.notes.push(makeNote(voice.midi, stepIdx * stepTick, stepTick - 20,
        stepIdx % 4 === 0 ? 116 : 96));
      clip.notes.sort(function (a, b) { return a.start - b.start; });
      state.engine.audition(track, voice.midi, 108);
    }
    state.markDirty();
    state.renderView();
    state.updateStatusBar();
  }
  function randomDrumNotes(steps) {
    var stepTick = PPQ / 4;
    var notes = [];
    var density = {
      kick: 0.28, snare: 0.14, clap: 0.06, 'hat-closed': 0.55,
      'hat-open': 0.08, 'tom-low': 0.05, 'tom-mid': 0.05, 'tom-high': 0.04,
      crash: 0.03, ride: 0.18, shaker: 0.3, cowbell: 0.05
    };
    DRUM_VOICES.forEach(function (voice) {
      for (var i = 0; i < steps; i++) {
        var chance = density[voice.id] || 0.1;
        if (voice.id === 'kick' && i % 8 === 0) chance = 0.95;
        if (voice.id === 'snare' && i % 8 === 4) chance = 0.95;
        if (Math.random() < chance) {
          notes.push(makeNote(voice.midi, i * stepTick, stepTick - 20,
            Math.round(78 + Math.random() * 44)));
        }
      }
    });
    return notes.sort(function (a, b) { return a.start - b.start; });
  }

  /* ================================================================ */
  /* 混音器檢視                                                        */
  /* ================================================================ */

  function renderMixerView(state) {
    var project = state.project;
    var container = state.viewContainer;
    var toolbar = h('div', 'daw-toolbar', null, container);
    h('span', 'daw-section-title', '🎚 混音器', toolbar).style.margin = '0';
    sepV(toolbar);
    btn('🔇 取消全部靜音', toolbar, function () {
      state.pushUndo('取消靜音');
      project.tracks.forEach(function (t) { t.mute = false; });
      state.markDirty();
      state.renderView();
    }, null, 'daw-btn daw-small');
    btn('🎧 取消全部獨奏', toolbar, function () {
      state.pushUndo('取消獨奏');
      project.tracks.forEach(function (t) { t.solo = false; });
      state.markDirty();
      state.renderView();
    }, null, 'daw-btn daw-small');
    btn('↺ 重置電平', toolbar, function () {
      state.pushUndo('重置電平');
      project.tracks.forEach(function (t) {
        t.volume = 0.8; t.pan = 0;
        state.engine.updateTrackMix(t);
      });
      project.master.volume = 0.85;
      project.master.pan = 0;
      state.engine.updateMaster();
      state.refreshTransport();
      state.markDirty();
      state.renderView();
    }, '所有音軌音量 0.8、相位中央', 'daw-btn daw-small');
    h('span', 'daw-hint', '拖曳推桿調整音量・旋鈕調整相位・Send 送往殘響/延遲匯流排', toolbar);

    var wrap = h('div', 'daw-mixer-wrap', null, container);
    var meterFills = {};   /* key -> {fill, peak, peakValue} */
    function buildStrip(options) {
      var strip = h('div', 'daw-strip' + (options.className ? ' ' + options.className : ''),
        null, wrap);
      if (options.color) strip.style.setProperty('--daw-track-color', options.color);
      if (options.selected) strip.classList.add('daw-strip-selected');
      var nameEl = h('div', 'daw-strip-name', options.name, strip);
      nameEl.title = options.name;
      if (options.onSelect) nameEl.addEventListener('click', options.onSelect);
      h('div', 'daw-strip-inst', options.subtitle || '', strip);
      var panKnob = knobEl(
        { key: 'pan', label: '相位', min: -1, max: 1, step: 0.01, def: 0, unit: '' },
        options.pan, strip, function (value) {
          options.onPan(value);
          panKnob.element.querySelector('.daw-knob-val').textContent = fmtPan(value);
        }, { small: true, label: '相位' });
      panKnob.element.querySelector('.daw-knob-val').textContent = fmtPan(options.pan);
      var faderZone = h('div', 'daw-fader-zone', null, strip);
      var fader = faderEl(options.volume, faderZone, function (value) {
        options.onVolume(value);
        dbEl.textContent = fmtDb(value);
      }, { def: options.defVolume == null ? 0.8 : options.defVolume,
        title: options.name + ' 音量' });
      var meter = h('div', 'daw-meter', null, faderZone);
      var meterFill = h('div', 'daw-meter-fill', null, meter);
      meterFill.style.height = '0%';
      var meterPeak = h('div', 'daw-meter-peak', null, meter);
      meterPeak.style.bottom = '0%';
      meterFills[options.meterKey] = { fill: meterFill, peak: meterPeak, peakValue: 0 };
      var dbEl = h('div', 'daw-strip-db', fmtDb(options.volume), strip);
      if (options.showMuteSolo) {
        var row = h('div', 'daw-strip-row', null, strip);
        var muteBtn = h('button', 'daw-msa-btn', 'M', row);
        muteBtn.type = 'button';
        muteBtn.title = '靜音';
        muteBtn.classList.toggle('daw-mute-on', options.mute);
        muteBtn.addEventListener('click', function () { options.onMute(); });
        var soloBtn = h('button', 'daw-msa-btn', 'S', row);
        soloBtn.type = 'button';
        soloBtn.title = '獨奏';
        soloBtn.classList.toggle('daw-solo-on', options.solo);
        soloBtn.addEventListener('click', function () { options.onSolo(); });
        if (options.onArm) {
          var armBtn = h('button', 'daw-msa-btn', '●', row);
          armBtn.type = 'button';
          armBtn.title = '錄音待命';
          armBtn.classList.toggle('daw-arm-on', options.arm);
          armBtn.addEventListener('click', function () { options.onArm(); });
        }
      }
      if (options.sends) {
        [['reverb', '殘響'], ['delay', '延遲']].forEach(function (pair) {
          var sendRow = h('div', 'daw-send-row', null, strip);
          h('span', 'daw-label', pair[1], sendRow);
          rangeEl(0, 100, 1, Math.round(options.sends[pair[0]] * 100), sendRow,
            function (value) { options.onSend(pair[0], value / 100); },
            'daw-range daw-send-slider', pair[1] + ' Send');
        });
      }
      return strip;
    }

    project.tracks.forEach(function (track) {
      buildStrip({
        name: (track.type === 'drum' ? '🥁 ' : '🎹 ') + track.name,
        subtitle: instrumentById(track.instrument).name,
        color: track.color,
        selected: track.id === state.selectedTrackId,
        volume: track.volume,
        pan: track.pan,
        mute: track.mute, solo: track.solo, arm: track.arm,
        showMuteSolo: true,
        sends: track.sends,
        meterKey: track.id,
        onSelect: function () {
          state.selectTrack(track.id, track.clips.length ? track.clips[0].id : null);
          state.renderView();
        },
        onVolume: function (value) {
          track.volume = value;
          state.engine.ensureContext();
          state.engine.updateTrackMix(track);
          state.markDirty();
        },
        onPan: function (value) {
          track.pan = value;
          state.engine.ensureContext();
          state.engine.updateTrackMix(track);
          state.markDirty();
        },
        onMute: function () {
          track.mute = !track.mute;
          state.markDirty();
          state.renderView();
        },
        onSolo: function () {
          track.solo = !track.solo;
          state.markDirty();
          state.renderView();
        },
        onArm: function () {
          var was = track.arm;
          project.tracks.forEach(function (t) { t.arm = false; });
          track.arm = !was;
          if (track.arm) state.recordArmed = true;
          state.refreshTransport();
          state.renderView();
        },
        onSend: function (busId, value) {
          track.sends[busId] = value;
          state.engine.ensureContext();
          state.engine.updateTrackMix(track);
          state.markDirty();
        }
      });
    });
    project.buses.forEach(function (bus) {
      buildStrip({
        name: '🚌 ' + bus.name,
        subtitle: bus.id === 'reverb' ? 'Send 殘響' : 'Send 延遲',
        className: 'daw-strip-bus',
        volume: bus.volume,
        pan: bus.pan,
        mute: bus.mute, solo: bus.solo,
        showMuteSolo: true,
        meterKey: 'bus:' + bus.id,
        onVolume: function (value) {
          bus.volume = value;
          state.engine.ensureContext();
          state.engine.updateBus(bus.id);
          state.markDirty();
        },
        onPan: function (value) {
          bus.pan = value;
          state.engine.ensureContext();
          state.engine.updateBus(bus.id);
          state.markDirty();
        },
        onMute: function () {
          bus.mute = !bus.mute;
          state.engine.updateBus(bus.id);
          state.markDirty();
          state.renderView();
        },
        onSolo: function () {
          bus.solo = !bus.solo;
          state.markDirty();
          state.renderView();
        }
      });
    });
    buildStrip({
      name: '🔊 主輸出',
      subtitle: 'Master',
      className: 'daw-strip-master',
      volume: project.master.volume,
      pan: project.master.pan,
      defVolume: 0.85,
      showMuteSolo: false,
      meterKey: 'master',
      onVolume: function (value) {
        project.master.volume = value;
        state.engine.ensureContext();
        state.engine.updateMaster();
        state.refreshTransport();
        state.markDirty();
      },
      onPan: function (value) {
        project.master.pan = value;
        state.engine.ensureContext();
        state.engine.updateMaster();
        state.markDirty();
      }
    });
    if (!project.tracks.length) {
      var emptyBox = h('div', 'daw-empty', null, wrap);
      emptyBox.innerHTML = '<div class="daw-empty-icon">🎚</div><div>尚無音軌</div>';
    }

    state.onFrame = function () {
      Object.keys(meterFills).forEach(function (key) {
        var meter = meterFills[key];
        var level = 0;
        if (key === 'master') level = state.engine.masterLevel();
        else if (key.indexOf('bus:') === 0) level = state.engine.masterLevel() * 0.5;
        else level = state.engine.trackLevel(key);
        var frac = clamp01(level * 2.6);
        meter.fill.style.height = Math.round(frac * 100) + '%';
        meter.peakValue = Math.max(frac, meter.peakValue * 0.96);
        meter.peak.style.bottom = Math.round(meter.peakValue * 100) + '%';
      });
    };
    state.viewCleanup = function () { state.onFrame = null; };
  }


  /* ================================================================ */
  /* 檢查器：預設瀏覽、樂器參數、效果鏈、自動化                          */
  /* ================================================================ */

  function renderInspector(state) {
    var box = state.inspectorEl;
    if (!box || !state.inspectorOpen) return;
    box.innerHTML = '';
    var track = state.selectedTrack();
    h('div', 'daw-section-title', '🎛 檢查器', box);
    if (!track) {
      h('p', 'daw-hint', '選取一條音軌以編輯樂器、效果與自動化。', box);
      renderModuleStatusBox(state, box);
      return;
    }
    var head = h('div', 'daw-panel-box', null, box);
    var titleRow = h('div', 'daw-form-row', null, head);
    var colorDot = h('span', null, '●', titleRow);
    colorDot.style.color = track.color;
    colorDot.style.fontSize = '16px';
    var nameInput = textEl(track.name, titleRow, function (value) {
      var name = value.trim();
      if (name && name !== track.name) {
        state.pushUndo('音軌更名');
        track.name = name;
        state.markDirty();
        state.renderView();
      }
    }, 'daw-input');
    nameInput.style.flex = '1 1 auto';
    nameInput.title = '音軌名稱';
    var colorInput = h('input', null, titleRow);
    colorInput.type = 'color';
    colorInput.value = /^#[0-9a-f]{6}$/i.test(track.color) ? track.color : '#14b8a6';
    colorInput.title = '音軌顏色';
    colorInput.style.width = '34px';
    colorInput.style.height = '28px';
    colorInput.style.border = '0';
    colorInput.style.background = 'transparent';
    colorInput.style.cursor = 'pointer';
    colorInput.addEventListener('change', function () {
      track.color = colorInput.value;
      state.markDirty();
      state.renderView();
    });
    var instRow = h('div', 'daw-form-row', null, head);
    labelEl('樂器', instRow);
    var instSelect = selectEl(INSTRUMENTS.map(function (inst) {
      return { value: inst.id, label: inst.name };
    }), track.instrument, instRow, function (value) {
      state.pushUndo('變更樂器');
      track.instrument = value;
      track.type = value === 'drums' ? 'drum' : 'midi';
      track.presetId = null;
      state.engine.buildTrackChain(track);
      state.markDirty();
      state.renderView();
      state.engine.audition(track, track.type === 'drum' ? 36 : 60, 100);
    }, 'daw-select');
    instSelect.style.flex = '1 1 auto';
    btn('🔊 試聽', instRow, function () {
      if (track.type === 'drum') {
        [36, 38, 42, 46].forEach(function (pitch, i) {
          setTimeout(function () { state.engine.audition(track, pitch, 110); }, i * 160);
        });
      } else {
        [60, 64, 67, 72].forEach(function (pitch, i) {
          setTimeout(function () { state.engine.audition(track, pitch, 100); }, i * 170);
        });
      }
    }, '試聽目前音色', 'daw-btn daw-small');
    var mixRow = h('div', 'daw-form-row', null, head);
    labelEl('音量', mixRow);
    var volSlider = rangeEl(0, 100, 1, Math.round(track.volume * 100), mixRow,
      function (value) {
        track.volume = value / 100;
        volVal.textContent = fmtDb(track.volume);
        state.engine.updateTrackMix(track);
        state.markDirty();
      }, 'daw-range');
    volSlider.style.flex = '1 1 auto';
    var volVal = h('span', 'daw-mini-val', fmtDb(track.volume), mixRow);
    var panRow = h('div', 'daw-form-row', null, head);
    labelEl('相位', panRow);
    var panSlider = rangeEl(-100, 100, 1, Math.round(track.pan * 100), panRow,
      function (value) {
        track.pan = value / 100;
        panVal.textContent = fmtPan(track.pan);
        state.engine.updateTrackMix(track);
        state.markDirty();
      }, 'daw-range');
    panSlider.style.flex = '1 1 auto';
    var panVal = h('span', 'daw-mini-val', fmtPan(track.pan), panRow);

    renderPresetBrowser(state, box, track);
    if (track.type !== 'drum') renderInstrumentParams(state, box, track);
    else renderDrumParams(state, box, track);
    renderEffectChain(state, box, track);
    renderAutomationEditor(state, box, track);
    renderModuleStatusBox(state, box);
  }
  function renderModuleStatusBox(state, box) {
    var panel = h('div', 'daw-panel-box', null, box);
    h('div', 'daw-section-title', '🧩 DAW 模組', panel);
    var status = moduleStatus();
    var loaded = Object.keys(status).filter(function (k) { return status[k]; });
    h('p', 'daw-hint', loaded.length ?
      '已載入：' + loaded.join('、') + '。其餘功能使用內建後備引擎。' :
      '外部 DAW 模組尚未載入，目前使用內建合成器、鼓組、樂理與匯出引擎，功能完整可用。',
      panel);
  }
  function renderPresetBrowser(state, box, track) {
    var panel = h('div', 'daw-panel-box', null, box);
    h('div', 'daw-section-title', '🎨 預設音色', panel);
    var search = textEl(state.presetSearch, panel, null,
      'daw-input daw-preset-search', '🔍 搜尋預設…');
    var presets = listPresets();
    var categories = ['全部'];
    presets.forEach(function (p) {
      if (categories.indexOf(p.category) < 0) categories.push(p.category);
    });
    var catsRow = h('div', 'daw-preset-cats', null, panel);
    categories.forEach(function (cat) {
      var chip = h('button', 'daw-chip', cat, catsRow);
      chip.type = 'button';
      chip.classList.toggle('daw-chip-on', state.presetCategory === cat);
      chip.addEventListener('click', function () {
        state.presetCategory = cat;
        renderInspector(state);
      });
    });
    var list = h('div', 'daw-preset-list', null, panel);
    function renderList() {
      list.innerHTML = '';
      var query = (search.value || '').trim().toLowerCase();
      var filtered = presets.filter(function (p) {
        if (state.presetCategory !== '全部' && p.category !== state.presetCategory) {
          return false;
        }
        if (query && p.name.toLowerCase().indexOf(query) < 0 &&
            p.category.toLowerCase().indexOf(query) < 0) return false;
        return true;
      });
      if (!filtered.length) {
        h('p', 'daw-hint', '沒有符合的預設', list);
        return;
      }
      filtered.forEach(function (preset) {
        var item = h('button', 'daw-preset-item', null, list);
        item.type = 'button';
        item.classList.toggle('daw-preset-on', track.presetId === preset.id);
        h('span', null, instrumentById(preset.instrument).name.split(' ')[0], item);
        h('span', 'daw-preset-name', preset.name, item);
        h('span', 'daw-preset-cat', preset.category, item);
        item.addEventListener('click', function () {
          applyPreset(state, track, preset);
        });
      });
    }
    search.addEventListener('input', function () {
      state.presetSearch = search.value;
      renderList();
    });
    search.addEventListener('keydown', function (e) { e.stopPropagation(); });
    renderList();
  }
  function applyPreset(state, track, preset) {
    state.pushUndo('套用預設');
    var ext = dawModule('presets');
    var applied = false;
    if (ext && typeof ext.apply === 'function' && preset.external) {
      try {
        ext.apply(track, preset.external);
        applied = true;
      } catch (e) { applied = false; }
    }
    if (!applied) {
      track.instrument = preset.instrument;
      track.type = preset.instrument === 'drums' ? 'drum' : 'midi';
      var schema = paramSchemaFor(track);
      track.params = defaultParams(schema);
      Object.keys(preset.params || {}).forEach(function (key) {
        if (isNum(preset.params[key])) track.params[key] = preset.params[key];
      });
    }
    track.presetId = preset.id;
    state.engine.buildTrackChain(track);
    state.markDirty();
    state.renderView();
    state.status('已套用預設「' + preset.name + '」至 ' + track.name);
    if (track.type === 'drum') state.engine.audition(track, 36, 112);
    else {
      [60, 64, 67].forEach(function (pitch, i) {
        setTimeout(function () { state.engine.audition(track, pitch, 100); }, i * 150);
      });
    }
  }
  function renderInstrumentParams(state, box, track) {
    var panel = h('div', 'daw-panel-box', null, box);
    h('div', 'daw-section-title', '🎛 樂器參數', panel);
    var schema = paramSchemaFor(track);
    var grid = h('div', 'daw-param-grid', null, panel);
    schema.forEach(function (param) {
      if (!isNum(track.params[param.key])) track.params[param.key] = param.def;
      knobEl(param, track.params[param.key], grid, function (value) {
        track.params[param.key] = value;
        state.markDirty();
      }, { label: param.label.split(' ')[0] });
    });
    var actions = h('div', 'daw-form-row', null, panel);
    btn('↺ 重置參數', actions, function () {
      state.pushUndo('重置樂器參數');
      track.params = defaultParams(schema);
      track.presetId = null;
      state.markDirty();
      renderInspector(state);
    }, null, 'daw-btn daw-small');
    btn('🎲 隨機音色', actions, function () {
      state.pushUndo('隨機音色');
      schema.forEach(function (param) {
        var norm = 0.15 + Math.random() * 0.7;
        track.params[param.key] = normToParam(param, norm);
      });
      track.presetId = null;
      state.markDirty();
      renderInspector(state);
      state.engine.audition(track, 60, 100);
    }, '隨機產生一組參數', 'daw-btn daw-small');
  }
  function renderDrumParams(state, box, track) {
    var panel = h('div', 'daw-panel-box', null, box);
    h('div', 'daw-section-title', '🥁 鼓組聲部', panel);
    h('p', 'daw-hint', '點按聲部試聽；在步進音序檢視編輯鼓型。', panel);
    var grid = h('div', 'daw-chord-pads', null, panel);
    grid.style.gridTemplateColumns = 'repeat(auto-fill, minmax(72px, 1fr))';
    DRUM_VOICES.forEach(function (voice) {
      var pad = h('button', 'daw-chord-pad', null, grid);
      pad.type = 'button';
      h('span', 'daw-pad-name', voice.icon, pad);
      h('span', 'daw-pad-sub', voice.name, pad);
      pad.addEventListener('click', function () {
        pad.classList.add('daw-pad-hit');
        setTimeout(function () { pad.classList.remove('daw-pad-hit'); }, 140);
        state.engine.audition(track, voice.midi, 112);
      });
    });
  }
  function renderEffectChain(state, box, track) {
    var panel = h('div', 'daw-panel-box', null, box);
    h('div', 'daw-section-title', '✨ 效果鏈（' + track.effects.length + '）', panel);
    if (!track.effects.length) {
      h('p', 'daw-hint', '尚無效果，從下方加入 EQ、延遲、殘響等。', panel);
    }
    track.effects.forEach(function (effect, idx) {
      var item = h('div', 'daw-fx-item', null, panel);
      item.classList.toggle('daw-fx-bypassed', effect.bypass);
      var head = h('div', 'daw-fx-head', null, item);
      var typeDef = availableEffectTypes().find(function (t) { return t.id === effect.type; });
      h('span', 'daw-fx-name', (idx + 1) + '. ' +
        (typeDef ? typeDef.name : effect.type), head);
      var bypassBtn = iconBtn(effect.bypass ? '▶' : '⏸', head, function () {
        effect.bypass = !effect.bypass;
        state.engine.buildTrackChain(track);
        state.markDirty();
        renderInspector(state);
      }, effect.bypass ? '啟用效果' : '旁通（Bypass）', 'daw-btn daw-small');
      bypassBtn.classList.toggle('daw-on-amber', effect.bypass);
      iconBtn('⬆', head, function () {
        if (idx === 0) return;
        state.pushUndo('效果排序');
        var tmp = track.effects[idx - 1];
        track.effects[idx - 1] = effect;
        track.effects[idx] = tmp;
        state.engine.buildTrackChain(track);
        state.markDirty();
        renderInspector(state);
      }, '上移', 'daw-btn daw-small');
      iconBtn('⬇', head, function () {
        if (idx >= track.effects.length - 1) return;
        state.pushUndo('效果排序');
        var tmp = track.effects[idx + 1];
        track.effects[idx + 1] = effect;
        track.effects[idx] = tmp;
        state.engine.buildTrackChain(track);
        state.markDirty();
        renderInspector(state);
      }, '下移', 'daw-btn daw-small');
      iconBtn('🗑', head, function () {
        state.pushUndo('移除效果');
        track.effects = track.effects.filter(function (f) { return f.id !== effect.id; });
        state.engine.buildTrackChain(track);
        state.markDirty();
        renderInspector(state);
        state.status('已移除效果');
      }, '移除效果', 'daw-btn daw-small daw-danger');
      var bodyEl = h('div', 'daw-fx-body', null, item);
      effectSchemaFor(effect.type).forEach(function (param) {
        if (!isNum(effect.params[param.key])) effect.params[param.key] = param.def;
        paramSliderRow(param, effect.params[param.key], bodyEl, function (value) {
          effect.params[param.key] = value;
          state.markDirty();
          /* 參數變更需重建節點；節流避免拖曳時頻繁重建 */
          clearTimeout(state.fxRebuildTimer);
          state.fxRebuildTimer = setTimeout(function () {
            state.engine.buildTrackChain(track);
          }, 220);
        });
      });
    });
    var addRow = h('div', 'daw-fx-add-row', null, panel);
    var fxSelect = selectEl(availableEffectTypes().map(function (t) {
      return { value: t.id, label: t.name };
    }), 'reverb', addRow, null, 'daw-select', '選擇效果');
    btn('➕ 加入', addRow, function () {
      state.pushUndo('加入效果');
      var typeId = fxSelect.value;
      track.effects.push({
        id: uid('fx'), type: typeId, bypass: false,
        params: defaultParams(effectSchemaFor(typeId))
      });
      state.engine.ensureContext();
      state.engine.buildTrackChain(track);
      state.markDirty();
      renderInspector(state);
      state.status('已加入效果至 ' + track.name);
    }, '加入效果至鏈尾', 'daw-btn daw-small daw-primary');
  }
  var AUTOMATION_PARAMS = [
    { id: 'volume', label: '音量 Volume' },
    { id: 'pan', label: '相位 Pan' },
    { id: 'sendReverb', label: '殘響 Send' },
    { id: 'sendDelay', label: '延遲 Send' }
  ];
  function renderAutomationEditor(state, box, track) {
    var panel = h('div', 'daw-panel-box', null, box);
    h('div', 'daw-section-title', '📈 自動化', panel);
    var row = h('div', 'daw-form-row', null, panel);
    labelEl('參數', row);
    var paramSelect = selectEl(AUTOMATION_PARAMS.map(function (p) {
      return { value: p.id, label: p.label };
    }), state.autoParam, row, function (value) {
      state.autoParam = value;
      drawAuto();
    }, 'daw-select', '自動化參數');
    paramSelect.style.flex = '1 1 auto';
    labelEl('曲線', row);
    selectEl([
      { value: 'linear', label: '線性' },
      { value: 'smooth', label: '平滑' },
      { value: 'step', label: '階梯' }
    ], state.autoCurve, row, function (value) { state.autoCurve = value; },
    'daw-select', '新控制點的曲線型態');
    var canvas = canvasEl(panel, 'daw-auto-canvas');
    canvas.style.width = '100%';
    canvas.style.border = '1px solid var(--daw-line)';
    canvas.style.borderRadius = '8px';
    h('p', 'daw-hint',
      '點按新增控制點・拖曳移動・Alt+點按刪除。橫軸為專案時間，縱軸為參數值。', panel);
    var clearBtn = btn('🧹 清除此參數自動化', panel, function () {
      if (!track.automation[state.autoParam] ||
          !track.automation[state.autoParam].length) {
        state.status('此參數尚無自動化');
        return;
      }
      state.pushUndo('清除自動化');
      delete track.automation[state.autoParam];
      state.markDirty();
      drawAuto();
    }, null, 'daw-btn daw-small daw-danger');
    clearBtn.style.marginTop = '6px';

    function autoWidth() {
      return Math.max(180, panel.clientWidth - 22);
    }
    function endTick() { return projectEndTick(state.project); }
    function xToTick(x) { return x / autoWidth() * endTick(); }
    function tickToX(tick) { return tick / endTick() * autoWidth(); }
    function yToValue(y) { return clamp01(1 - (y - 8) / 104); }
    function valueToY(value) { return 8 + (1 - clamp01(value)) * 104; }
    function points() {
      return track.automation[state.autoParam] || [];
    }
    function fallbackValue() {
      if (state.autoParam === 'volume') return track.volume;
      if (state.autoParam === 'pan') return (track.pan + 1) / 2;
      if (state.autoParam === 'sendReverb') return track.sends.reverb;
      return track.sends.delay;
    }
    function drawAuto() {
      var w = autoWidth();
      var ctx = fitCanvas(canvas, w, 120);
      ctx.fillStyle = '#0a0e15';
      ctx.fillRect(0, 0, w, 120);
      var barTicks = ticksPerBar(state.project);
      ctx.strokeStyle = 'rgba(255,255,255,.09)';
      for (var tick = 0; tick <= endTick(); tick += barTicks) {
        ctx.beginPath();
        ctx.moveTo(tickToX(tick) + 0.5, 0);
        ctx.lineTo(tickToX(tick) + 0.5, 120);
        ctx.stroke();
      }
      [0, 0.25, 0.5, 0.75, 1].forEach(function (frac) {
        ctx.strokeStyle = frac === 0.5 ?
          'rgba(255,255,255,.2)' : 'rgba(255,255,255,.07)';
        ctx.beginPath();
        ctx.moveTo(0, valueToY(frac));
        ctx.lineTo(w, valueToY(frac));
        ctx.stroke();
      });
      var pts = points();
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 2;
      ctx.beginPath();
      if (!pts.length) {
        ctx.moveTo(0, valueToY(fallbackValue()));
        ctx.lineTo(w, valueToY(fallbackValue()));
      } else {
        ctx.moveTo(0, valueToY(automationValue(pts, 0, fallbackValue())));
        var samples = Math.max(24, Math.floor(w / 4));
        for (var i = 1; i <= samples; i++) {
          var tick2 = endTick() * i / samples;
          ctx.lineTo(tickToX(tick2),
            valueToY(automationValue(pts, tick2, fallbackValue())));
        }
      }
      ctx.stroke();
      ctx.lineWidth = 1;
      pts.forEach(function (point) {
        ctx.fillStyle = '#f59e0b';
        ctx.strokeStyle = '#fff';
        ctx.beginPath();
        ctx.arc(tickToX(point.tick), valueToY(point.value), 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });
      var playTick = state.engine.playing ?
        state.engine.currentTick() : state.playheadTick;
      ctx.strokeStyle = '#f87171';
      ctx.beginPath();
      ctx.moveTo(tickToX(playTick), 0);
      ctx.lineTo(tickToX(playTick), 120);
      ctx.stroke();
    }
    var dragPoint = null;
    function eventPos(e) {
      var rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }
    canvas.addEventListener('pointerdown', function (e) {
      canvas.setPointerCapture(e.pointerId);
      var pos = eventPos(e);
      var pts = points().slice();
      var hitIndex = -1;
      pts.forEach(function (point, i) {
        var dx = tickToX(point.tick) - pos.x;
        var dy = valueToY(point.value) - pos.y;
        if (dx * dx + dy * dy < 100) hitIndex = i;
      });
      state.pushUndo('編輯自動化');
      if (e.altKey && hitIndex >= 0) {
        pts.splice(hitIndex, 1);
        track.automation[state.autoParam] = pts;
        state.markDirty();
        drawAuto();
        return;
      }
      if (hitIndex >= 0) {
        dragPoint = pts[hitIndex];
      } else {
        var tick = snapTick(xToTick(pos.x), state.grid || PPQ / 4);
        dragPoint = {
          tick: clamp(Math.round(tick), 0, endTick()),
          value: yToValue(pos.y),
          curve: state.autoCurve
        };
        pts.push(dragPoint);
        pts.sort(function (a, b) { return a.tick - b.tick; });
        track.automation[state.autoParam] = pts;
      }
      state.markDirty();
      drawAuto();
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!dragPoint) return;
      var pos = eventPos(e);
      dragPoint.tick = clamp(Math.round(
        snapTick(xToTick(pos.x), state.grid || PPQ / 4)), 0, endTick());
      dragPoint.value = yToValue(pos.y);
      var pts = points().slice().sort(function (a, b) { return a.tick - b.tick; });
      track.automation[state.autoParam] = pts;
      drawAuto();
    });
    canvas.addEventListener('pointerup', function () { dragPoint = null; });
    canvas.addEventListener('pointercancel', function () { dragPoint = null; });
    requestAnimationFrame(drawAuto);
    state.autoDraw = drawAuto;
  }

  /* ================================================================ */
  /* 樂理工具檢視                                                      */
  /* ================================================================ */

  function renderTheoryView(state) {
    var container = state.viewContainer;
    var wrap = h('div', 'daw-theory-wrap', null, container);
    var grid = h('div', 'daw-theory-grid', null, wrap);
    var track = state.selectedTrack();

    function auditionChord(rootPc, typeId, velocity) {
      var target = track && track.type !== 'drum' ? track :
        state.project.tracks.find(function (t) { return t.type !== 'drum'; });
      if (!target) { state.status('請先建立一條 MIDI 音軌'); return; }
      var notes = chordNotes(60 + rootPc, typeId, 0);
      notes.forEach(function (pitch) {
        state.engine.audition(target, pitch, velocity || 96);
      });
    }
    function insertChords(chords, label) {
      var target = track && track.type !== 'drum' ? track :
        state.project.tracks.find(function (t) { return t.type !== 'drum'; });
      if (!target) { state.status('請先建立一條 MIDI 音軌'); return; }
      state.pushUndo('插入和弦進行');
      var barTicks = ticksPerBar(state.project);
      var startTick = Math.floor(state.playheadTick / barTicks) * barTicks;
      var notes = [];
      chords.forEach(function (chord, i) {
        chordNotes(60 + chord.rootPc, chord.typeId, 0).forEach(function (pitch) {
          notes.push(makeNote(pitch, i * barTicks, barTicks - 40, 92));
        });
        chordNotes(48 + chord.rootPc, 'power', 0).slice(0, 1).forEach(function (pitch) {
          notes.push(makeNote(pitch, i * barTicks, barTicks - 40, 100));
        });
      });
      var clip = makeClip(label, startTick, barTicks * chords.length, notes);
      target.clips.push(clip);
      target.clips.sort(function (a, b) { return a.start - b.start; });
      state.selectTrack(target.id, clip.id);
      state.markDirty();
      state.updateStatusBar();
      state.status('已插入「' + label + '」至 ' + target.name +
        '（' + formatPosition(startTick, state.project) + '）');
      notify('WhiskyBoss Studio', '和弦進行已插入：' + label);
    }

    /* ---- 音階 / 和弦探索 ---- */
    var explorer = h('div', 'daw-card', null, grid);
    h('h3', null, '🎼 音階與和弦探索', explorer);
    var row1 = h('div', 'daw-form-row', null, explorer);
    labelEl('主音', row1);
    selectEl(NOTE_NAMES.map(function (name, i) {
      return { value: i, label: name + '（' + NOTE_NAMES_TW[i] + '）' };
    }), state.theoryRoot, row1, function (value) {
      state.theoryRoot = +value;
      state.scaleRoot = state.theoryRoot;
      state.renderView();
    }, 'daw-select', '主音');
    labelEl('音階', row1);
    var scaleSelect = selectEl(SCALES.map(function (s) {
      return { value: s.id, label: s.name };
    }), state.theoryScale, row1, function (value) {
      state.theoryScale = value;
      state.scaleId = value;
      state.renderView();
    }, 'daw-select', '音階');
    scaleSelect.style.flex = '1 1 auto';
    var scalePcs = scalePitchClasses(state.theoryRoot, state.theoryScale);
    var chips = h('div', 'daw-note-chips', null, explorer);
    scalePcs.forEach(function (pc, i) {
      var chip = h('button', 'daw-note-chip', NOTE_NAMES[pc], chips);
      chip.type = 'button';
      chip.classList.add(i === 0 ? 'daw-note-root' : 'daw-note-in');
      chip.title = NOTE_NAMES[pc] + '（第 ' + (i + 1) + ' 音）點按試聽';
      chip.addEventListener('click', function () {
        var target = track && track.type !== 'drum' ? track :
          state.project.tracks.find(function (t) { return t.type !== 'drum'; });
        if (target) state.engine.audition(target, 60 + pc, 100);
      });
    });
    btn('▶ 播放音階', explorer, function () {
      var target = track && track.type !== 'drum' ? track :
        state.project.tracks.find(function (t) { return t.type !== 'drum'; });
      if (!target) { state.status('請先建立一條 MIDI 音軌'); return; }
      var ascending = scalePcs.map(function (pc) {
        return 60 + ((pc - state.theoryRoot + 12) % 12) + state.theoryRoot -
          (state.theoryRoot > pc ? 0 : 0);
      });
      /* 以主音為起點的正確上行音高 */
      ascending = scaleById(state.theoryScale).intervals.map(function (iv) {
        return 60 + state.theoryRoot + iv;
      });
      var sequence = ascending.concat([60 + state.theoryRoot + 12])
        .concat(ascending.slice().reverse());
      sequence.forEach(function (pitch, i) {
        setTimeout(function () { state.engine.audition(target, pitch, 98); }, i * 210);
      });
    }, '上行再下行播放音階', 'daw-btn daw-small');
    var dia = diatonicChords(state.theoryRoot, state.theoryScale);
    h('div', 'daw-section-title', '順階和弦（點按試聽）', explorer)
      .style.marginTop = '12px';
    var diaPads = h('div', 'daw-chord-pads', null, explorer);
    dia.forEach(function (chord) {
      var pad = h('button', 'daw-chord-pad', null, diaPads);
      pad.type = 'button';
      h('span', 'daw-pad-name', chord.name, pad);
      h('span', 'daw-pad-sub', chord.roman + '・' +
        chordTypeById(chord.typeId).name, pad);
      pad.addEventListener('click', function () {
        pad.classList.add('daw-pad-hit');
        setTimeout(function () { pad.classList.remove('daw-pad-hit'); }, 180);
        auditionChord(chord.rootPc, chord.typeId);
      });
    });
    var insertDiaRow = h('div', 'daw-form-row', null, explorer);
    btn('⬇ 插入順階和弦至音軌', insertDiaRow, function () {
      insertChords(dia.map(function (c) {
        return { rootPc: c.rootPc, typeId: c.typeId };
      }), NOTE_NAMES[state.theoryRoot] + ' ' +
        scaleById(state.theoryScale).name + ' 順階');
    }, '每個順階和弦一小節，插入播放頭位置', 'daw-btn daw-small daw-primary');

    /* ---- 和弦墊 ---- */
    var padCard = h('div', 'daw-card', null, grid);
    h('h3', null, '🎹 和弦墊', padCard);
    var padRow = h('div', 'daw-form-row', null, padCard);
    labelEl('和弦型態', padRow);
    var chordTypeSelect = selectEl(CHORD_TYPES.map(function (c) {
      return { value: c.id, label: c.name + '（' + c.suffix + '）' };
    }), state.theoryChord, padRow, function (value) {
      state.theoryChord = value;
      state.renderView();
    }, 'daw-select', '和弦型態');
    chordTypeSelect.style.flex = '1 1 auto';
    h('p', 'daw-hint', '點按播放和弦；「插入」把單一和弦放入所選音軌播放頭處。', padCard);
    var pads = h('div', 'daw-chord-pads', null, padCard);
    NOTE_NAMES.forEach(function (name, pc) {
      var padWrap = h('div', null, null, pads);
      var pad = h('button', 'daw-chord-pad', null, padWrap);
      pad.type = 'button';
      pad.style.width = '100%';
      var inScaleNow = scalePcs.indexOf(pc) >= 0;
      if (inScaleNow) pad.style.borderColor = 'var(--daw-accent)';
      h('span', 'daw-pad-name', chordName(pc, state.theoryChord), pad);
      h('span', 'daw-pad-sub', chordNotes(60 + pc, state.theoryChord, 0)
        .map(function (p) { return NOTE_NAMES[pitchClass(p)]; }).join(' '), pad);
      pad.addEventListener('click', function () {
        pad.classList.add('daw-pad-hit');
        setTimeout(function () { pad.classList.remove('daw-pad-hit'); }, 180);
        auditionChord(pc, state.theoryChord);
      });
      var insertBtn = btn('⬇ 插入', padWrap, function () {
        insertChords([{ rootPc: pc, typeId: state.theoryChord }],
          chordName(pc, state.theoryChord));
      }, '插入此和弦至音軌', 'daw-btn daw-small');
      insertBtn.style.width = '100%';
      insertBtn.style.marginTop = '4px';
    });

    /* ---- 和弦進行產生器 ---- */
    var progCard = h('div', 'daw-card', null, grid);
    h('h3', null, '🎵 和弦進行產生器', progCard);
    var progRow = h('div', 'daw-form-row', null, progCard);
    labelEl('調性', progRow);
    selectEl(NOTE_NAMES.map(function (name, i) {
      return { value: i, label: name };
    }), state.theoryRoot, progRow, function (value) {
      state.theoryRoot = +value;
      state.renderView();
    }, 'daw-select', '進行主音');
    btn('🎲 隨機進行', progRow, function () {
      var diaChords = diatonicChords(state.theoryRoot, 'major');
      var chords = [];
      var length = 4;
      for (var i = 0; i < length; i++) {
        var chord = diaChords[Math.floor(Math.random() * diaChords.length)];
        chords.push({ rootPc: chord.rootPc, typeId: chord.typeId, name: chord.name });
      }
      insertChords(chords, '隨機進行 ' +
        chords.map(function (c) { return c.name; }).join('–'));
    }, '隨機挑選四個順階和弦並插入', 'daw-btn daw-small');
    var progList = h('div', 'daw-prog-list', null, progCard);
    PROGRESSIONS.forEach(function (prog) {
      var chords = progressionChords(state.theoryRoot, prog);
      var item = h('div', 'daw-prog-item', null, progList);
      var textBox = h('div', null, null, item);
      textBox.style.flex = '1 1 auto';
      h('div', 'daw-prog-chords',
        chords.map(function (c) { return c.name; }).join(' → '), textBox);
      h('div', 'daw-prog-name', prog.name, textBox);
      btn('▶ 試聽', item, function () {
        chords.forEach(function (chord, i) {
          setTimeout(function () {
            auditionChord(chord.rootPc, chord.typeId, 92);
          }, i * 620);
        });
      }, '依序播放進行', 'daw-btn daw-small');
      btn('⬇ 插入', item, function () {
        insertChords(chords, prog.name);
      }, '插入至所選音軌', 'daw-btn daw-small daw-primary');
    });

    /* ---- 五度圈 ---- */
    var circleCard = h('div', 'daw-card', null, grid);
    h('h3', null, '⭕ 五度圈', circleCard);
    h('p', 'daw-hint', '點按外圈大調或內圈關係小調切換主音；相鄰調性關係最接近。', circleCard);
    var circleWrap = h('div', 'daw-circle-wrap', null, circleCard);
    var circleCanvas = canvasEl(circleWrap, 'daw-circle-canvas');
    var circleSize = 300;
    function drawCircle() {
      var ctx = fitCanvas(circleCanvas, circleSize, circleSize);
      var cx = circleSize / 2, cy = circleSize / 2;
      ctx.clearRect(0, 0, circleSize, circleSize);
      CIRCLE_OF_FIFTHS.forEach(function (pc, i) {
        var angle = -Math.PI / 2 + i * Math.PI / 6;
        var outerR = 118, innerR = 76;
        var ox = cx + Math.cos(angle) * outerR;
        var oy = cy + Math.sin(angle) * outerR;
        var ix = cx + Math.cos(angle) * innerR;
        var iy = cy + Math.sin(angle) * innerR;
        var isCurrent = pc === state.theoryRoot;
        ctx.fillStyle = isCurrent ? '#f59e0b' : 'rgba(255,255,255,.08)';
        ctx.strokeStyle = isCurrent ? '#f59e0b' : 'rgba(255,255,255,.22)';
        ctx.beginPath();
        ctx.arc(ox, oy, 25, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = isCurrent ? '#2a1800' : '#e8eef4';
        ctx.font = 'bold 14px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(NOTE_NAMES[pc], ox, oy + 1);
        ctx.font = '9px sans-serif';
        ctx.fillStyle = isCurrent ? '#2a1800' : '#71808f';
        ctx.fillText(KEY_SIGNATURES[pc] || '', ox, oy + 13);
        var minorPc = (pc + 9) % 12;
        var isCurrentMinor = minorPc === state.theoryRoot &&
          state.theoryScale === 'minor';
        ctx.fillStyle = isCurrentMinor ? '#14b8a6' : 'rgba(255,255,255,.05)';
        ctx.strokeStyle = 'rgba(255,255,255,.16)';
        ctx.beginPath();
        ctx.arc(ix, iy, 19, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = isCurrentMinor ? '#04211c' : '#a7b4c2';
        ctx.font = 'bold 11px sans-serif';
        ctx.fillText(NOTE_NAMES[minorPc] + 'm', ix, iy + 4);
      });
      ctx.fillStyle = '#e8eef4';
      ctx.font = 'bold 17px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(NOTE_NAMES[state.theoryRoot], cx, cy - 2);
      ctx.font = '11px sans-serif';
      ctx.fillStyle = '#a7b4c2';
      ctx.fillText(scaleById(state.theoryScale).name, cx, cy + 16);
      ctx.textAlign = 'left';
    }
    circleCanvas.addEventListener('click', function (e) {
      var rect = circleCanvas.getBoundingClientRect();
      var x = e.clientX - rect.left - circleSize / 2;
      var y = e.clientY - rect.top - circleSize / 2;
      var dist = Math.sqrt(x * x + y * y);
      var angle = Math.atan2(y, x) + Math.PI / 2;
      if (angle < 0) angle += Math.PI * 2;
      var index = Math.round(angle / (Math.PI / 6)) % 12;
      var pc = CIRCLE_OF_FIFTHS[index];
      if (dist > 92) {
        state.theoryRoot = pc;
        state.theoryScale = 'major';
      } else if (dist > 52) {
        state.theoryRoot = (pc + 9) % 12;
        state.theoryScale = 'minor';
      } else {
        return;
      }
      state.scaleRoot = state.theoryRoot;
      state.scaleId = state.theoryScale;
      state.renderView();
      auditionChord(state.theoryRoot,
        state.theoryScale === 'minor' ? 'min' : 'maj');
    });
    requestAnimationFrame(drawCircle);

    /* ---- 音階速查表 ---- */
    var tableCard = h('div', 'daw-card', null, grid);
    h('h3', null, '📖 音階速查', tableCard);
    var table = h('table', 'daw-scale-table', null, tableCard);
    var thead = h('thead', null, null, table);
    var headRow = h('tr', null, null, thead);
    ['音階', '音程', '音符（' + NOTE_NAMES[state.theoryRoot] + '）'].forEach(function (label) {
      h('th', null, label, headRow);
    });
    var tbody = h('tbody', null, null, table);
    SCALES.forEach(function (scale) {
      var tr = h('tr', null, null, tbody);
      tr.classList.toggle('daw-row-on', scale.id === state.theoryScale);
      h('td', null, scale.name, tr);
      h('td', null, scale.intervals.join(' '), tr);
      h('td', null, scale.intervals.map(function (iv) {
        return NOTE_NAMES[(state.theoryRoot + iv) % 12];
      }).join(' '), tr);
      tr.addEventListener('click', function () {
        state.theoryScale = scale.id;
        state.scaleId = scale.id;
        state.renderView();
      });
    });
    h('p', 'daw-hint', '點按列切換音階；鋼琴捲簾會以青色標示音階內音高、琥珀色標示主音。',
      tableCard).style.marginTop = '8px';

    state.onFrame = null;
    state.viewCleanup = function () { state.onFrame = null; };
  }


  /* ================================================================ */
  /* 對外 API 與應用註冊                                               */
  /* ================================================================ */

  KOS.daw.ui = {
    PPQ: PPQ,
    MUSIC_DIR: MUSIC_DIR,
    SCALES: SCALES,
    CHORD_TYPES: CHORD_TYPES,
    PROGRESSIONS: PROGRESSIONS,
    INSTRUMENTS: INSTRUMENTS,
    EFFECT_TYPES: EFFECT_TYPES,
    DRUM_VOICES: DRUM_VOICES,
    DRUM_PATTERNS: DRUM_PATTERNS,
    FALLBACK_PRESETS: FALLBACK_PRESETS,
    moduleStatus: moduleStatus,
    makeProject: makeProject,
    makeStarterProject: makeStarterProject,
    makeDemoProject: makeDemoProject,
    makeTrack: makeTrack,
    makeClip: makeClip,
    makeNote: makeNote,
    normalizeProject: normalizeProject,
    projectEndTick: projectEndTick,
    scanEvents: scanEvents,
    eventsInRange: eventsInRange,
    automationValue: automationValue,
    noteName: noteName,
    midiToFreq: midiToFreq,
    formatPosition: formatPosition,
    tickToSeconds: tickToSeconds,
    secondsToTick: secondsToTick,
    snapTick: snapTick,
    applySwing: applySwing,
    euclidean: euclidean,
    scalePitchClasses: scalePitchClasses,
    inScale: inScale,
    snapToScale: snapToScale,
    chordNotes: chordNotes,
    chordName: chordName,
    diatonicChords: diatonicChords,
    progressionChords: progressionChords,
    arpeggiate: arpeggiate,
    humanizeNotes: humanizeNotes,
    transposeNotes: transposeNotes,
    quantizeNotes: quantizeNotes,
    strumNotes: strumNotes,
    legatoNotes: legatoNotes,
    staccatoNotes: staccatoNotes,
    velocityRamp: velocityRamp,
    invertNotes: invertNotes,
    retrogradeNotes: retrogradeNotes,
    encodeMidi: encodeMidi,
    decodeMidi: decodeMidi,
    encodeWav: encodeWav,
    patternToNotes: patternToNotes,
    listPresets: listPresets,
    paramSchemaFor: paramSchemaFor,
    effectSchemaFor: effectSchemaFor,
    openStudio: openStudio
  };

  if (typeof document === 'undefined' || !KOS.registerApp) return;
  KOS.registerApp({
    id: 'daw',
    name: 'WhiskyBoss Studio',
    icon: '🎹',
    category: '音樂',
    width: 1180,
    height: 720,
    single: true,
    open: function (args, win) {
      return openStudio(args || {}, win);
    }
  });
})();
