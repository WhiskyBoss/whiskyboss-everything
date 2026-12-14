// WhiskyBoss Studio — 鋼琴捲軸編輯引擎（純邏輯，無 DOM；繪製由 daw-ui.js 負責）
// Note={id,pitch,start,length,velocity}，start/length 以拍（beat）為單位，pitch 為 MIDI 0..127。
var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.daw = KOS.daw || {};
(function () {
  'use strict';

  // ---------- 基礎工具 ----------
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function clampPitch(p) { return clamp(Math.round(p), 0, 127); }
  function clampVel(v) { return clamp(Math.round(v), 1, 127); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, dflt) { return isNum(v) ? v : dflt; }
  function epsEq(a, b, eps) { return Math.abs(a - b) <= (eps == null ? 1e-9 : eps); }
  function mod(n, m) { return ((n % m) + m) % m; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function deepClone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }

  var idCounter = 0;
  function nextId(prefix) {
    idCounter += 1;
    return (prefix || 'n') + '-' + Date.now().toString(36) + '-' + idCounter.toString(36);
  }
  // 可重現的種子亂數（mulberry32），humanize / random 類操作共用。
  function makeRng(seed) {
    var a = (seed == null ? 123456789 : seed) >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function rngRange(rng, lo, hi) { return lo + rng() * (hi - lo); }
  function rngInt(rng, lo, hi) { return lo + Math.floor(rng() * (hi - lo + 1)); }
  function shuffle(arr, rng) {
    var out = arr.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = out[i]; out[i] = out[j]; out[j] = t;
    }
    return out;
  }

  function cloneNote(n) {
    return {
      id: n.id, pitch: n.pitch, start: n.start,
      length: n.length, velocity: n.velocity,
      muted: !!n.muted, channel: n.channel == null ? 0 : n.channel
    };
  }
  function cloneNotes(notes) { return (notes || []).map(cloneNote); }
  function noteEnd(n) { return n.start + n.length; }
  function sortNotes(notes) {
    return notes.slice().sort(function (a, b) {
      if (a.start !== b.start) return a.start - b.start;
      if (a.pitch !== b.pitch) return a.pitch - b.pitch;
      return String(a.id) < String(b.id) ? -1 : 1;
    });
  }
  function makeNote(pitch, start, length, velocity, extra) {
    var n = {
      id: nextId('n'),
      pitch: clampPitch(pitch),
      start: Math.max(0, num(start, 0)),
      length: Math.max(0.01, num(length, 1)),
      velocity: clampVel(num(velocity, 100)),
      muted: false, channel: 0
    };
    if (extra) for (var k in extra) n[k] = extra[k];
    return n;
  }
  // 修復不合法音符：夾範圍、補 id、丟棄長度<=0 者。回傳 {notes, dropped, fixed}
  function sanitizeNotes(notes) {
    var out = [], dropped = 0, fixed = 0, seen = {};
    (notes || []).forEach(function (raw) {
      if (!raw || !isNum(raw.pitch) || !isNum(raw.start)) { dropped++; return; }
      var n = cloneNote(raw);
      if (!n.id || seen[n.id]) { n.id = nextId('n'); fixed++; }
      seen[n.id] = true;
      var p = clampPitch(n.pitch);
      if (p !== n.pitch) { n.pitch = p; fixed++; }
      if (n.start < 0) { n.start = 0; fixed++; }
      if (!isNum(n.length) || n.length <= 0) { n.length = 0.25; fixed++; }
      if (!isNum(n.velocity)) { n.velocity = 100; fixed++; }
      n.velocity = clampVel(n.velocity);
      out.push(n);
    });
    return { notes: sortNotes(out), dropped: dropped, fixed: fixed };
  }

  // ---------- 音名 / 音階 / 和弦資料 ----------
  var PITCH_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var PITCH_NAMES_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  var PITCH_NAMES_ZH = ['Do', '升Do', 'Re', '升Re', 'Mi', 'Fa', '升Fa', 'Sol', '升Sol', 'La', '升La', 'Si'];
  var BLACK_KEYS = { 1: true, 3: true, 6: true, 8: true, 10: true };
  function pitchClass(p) { return mod(Math.round(p), 12); }
  function isBlackKey(p) { return !!BLACK_KEYS[pitchClass(p)]; }
  function pitchName(p, opts) {
    opts = opts || {};
    var names = opts.zh ? PITCH_NAMES_ZH : (opts.flat ? PITCH_NAMES_FLAT : PITCH_NAMES);
    var oct = Math.floor(p / 12) - 1;
    return names[pitchClass(p)] + (opts.noOctave ? '' : oct);
  }
  function pitchToFreq(p, a4) {
    return (a4 || 440) * Math.pow(2, (p - 69) / 12);
  }
  function freqToPitch(f, a4) {
    return 69 + 12 * Math.log2(f / (a4 || 440));
  }
  function centsOff(pitchFloat) {
    return Math.round((pitchFloat - Math.round(pitchFloat)) * 100);
  }

  // 音階表：半音偏移（相對主音）。label 為 zh-TW 顯示名。
  var SCALES = {
    major:          { label: '大調', steps: [0, 2, 4, 5, 7, 9, 11] },
    naturalMinor:   { label: '自然小調', steps: [0, 2, 3, 5, 7, 8, 10] },
    harmonicMinor:  { label: '和聲小調', steps: [0, 2, 3, 5, 7, 8, 11] },
    melodicMinor:   { label: '旋律小調', steps: [0, 2, 3, 5, 7, 9, 11] },
    dorian:         { label: '多利安調式', steps: [0, 2, 3, 5, 7, 9, 10] },
    phrygian:       { label: '弗里吉安調式', steps: [0, 1, 3, 5, 7, 8, 10] },
    lydian:         { label: '利地安調式', steps: [0, 2, 4, 6, 7, 9, 11] },
    mixolydian:     { label: '混合利地安調式', steps: [0, 2, 4, 5, 7, 9, 10] },
    locrian:        { label: '洛克里安調式', steps: [0, 1, 3, 5, 6, 8, 10] },
    majorPent:      { label: '大調五聲音階', steps: [0, 2, 4, 7, 9] },
    minorPent:      { label: '小調五聲音階', steps: [0, 3, 5, 7, 10] },
    blues:          { label: '藍調音階', steps: [0, 3, 5, 6, 7, 10] },
    wholeTone:      { label: '全音音階', steps: [0, 2, 4, 6, 8, 10] },
    diminishedHW:   { label: '減音階（半全）', steps: [0, 1, 3, 4, 6, 7, 9, 10] },
    diminishedWH:   { label: '減音階（全半）', steps: [0, 2, 3, 5, 6, 8, 9, 11] },
    chromatic:      { label: '半音階', steps: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
    hirajoshi:      { label: '平調子（日式）', steps: [0, 2, 3, 7, 8] },
    iwato:          { label: '岩戶調（日式）', steps: [0, 1, 5, 6, 10] },
    hungarianMinor: { label: '匈牙利小調', steps: [0, 2, 3, 6, 7, 8, 11] },
    neapolitanMinor:{ label: '拿坡里小調', steps: [0, 1, 3, 5, 7, 8, 11] },
    doubleHarmonic: { label: '雙和聲大調', steps: [0, 1, 4, 5, 7, 8, 11] },
    bebopDominant:  { label: '咆勃屬音階', steps: [0, 2, 4, 5, 7, 9, 10, 11] },
    bebopMajor:     { label: '咆勃大調音階', steps: [0, 2, 4, 5, 7, 8, 9, 11] },
    altered:        { label: '變音音階', steps: [0, 1, 3, 4, 6, 8, 10] },
    lydianDominant: { label: '利地安屬音階', steps: [0, 2, 4, 6, 7, 9, 10] },
    enigmatic:      { label: '謎樣音階', steps: [0, 1, 4, 6, 8, 10, 11] },
    persian:        { label: '波斯音階', steps: [0, 1, 4, 5, 6, 8, 11] },
    spanish:        { label: '西班牙調式', steps: [0, 1, 4, 5, 7, 8, 10] }
  };
  function scaleList() {
    return Object.keys(SCALES).map(function (k) {
      return { id: k, label: SCALES[k].label, steps: SCALES[k].steps.slice() };
    });
  }
  // 若 theory 模組已載入，優先用它的音階定義（介面相容時）。
  function theoryScaleSteps(scaleId) {
    var th = KOS.daw && KOS.daw.theory;
    if (th && typeof th.scaleSteps === 'function') {
      try {
        var s = th.scaleSteps(scaleId);
        if (Array.isArray(s) && s.length) return s.slice();
      } catch (e) { /* 落回內建表 */ }
    }
    if (th && th.SCALES && th.SCALES[scaleId] && th.SCALES[scaleId].steps) {
      return th.SCALES[scaleId].steps.slice();
    }
    return null;
  }
  function scaleSteps(scaleId) {
    return theoryScaleSteps(scaleId) ||
      (SCALES[scaleId] ? SCALES[scaleId].steps.slice() : SCALES.major.steps.slice());
  }
  function scalePitchClasses(root, scaleId) {
    var r = pitchClass(root == null ? 0 : root);
    return scaleSteps(scaleId).map(function (s) { return mod(r + s, 12); })
      .sort(function (a, b) { return a - b; });
  }
  function isInScale(pitch, root, scaleId) {
    var th = KOS.daw && KOS.daw.theory;
    if (th && typeof th.isInScale === 'function') {
      try { return !!th.isInScale(pitch, root, scaleId); } catch (e) { /* 落回 */ }
    }
    return scalePitchClasses(root, scaleId).indexOf(pitchClass(pitch)) >= 0;
  }
  // 音在音階中的級數（0 起），不在音階內回 -1。
  function scaleDegree(pitch, root, scaleId) {
    var steps = scaleSteps(scaleId);
    var rel = mod(pitchClass(pitch) - pitchClass(root || 0), 12);
    return steps.indexOf(rel);
  }
  // 把 pitch 吸附到最近的音階內音（tie 往上或依 dir）。
  function snapPitchToScale(pitch, root, scaleId, dir) {
    if (isInScale(pitch, root, scaleId)) return clampPitch(pitch);
    for (var d = 1; d <= 6; d++) {
      var up = pitch + d, down = pitch - d;
      if (dir === 'down') {
        if (down >= 0 && isInScale(down, root, scaleId)) return down;
        if (up <= 127 && isInScale(up, root, scaleId)) return up;
      } else {
        if (up <= 127 && isInScale(up, root, scaleId)) return up;
        if (down >= 0 && isInScale(down, root, scaleId)) return down;
      }
    }
    return clampPitch(pitch);
  }
  // 沿音階移動 degrees 級（可跨八度），不在音階內的音先吸附。
  function diatonicShift(pitch, degrees, root, scaleId) {
    var steps = scaleSteps(scaleId);
    var r = pitchClass(root || 0);
    var base = snapPitchToScale(pitch, root, scaleId);
    var deg = scaleDegree(base, root, scaleId);
    var oct = Math.floor((base - r) / 12);
    // 以「絕對級數」表示：oct*len+deg，移動後再還原。
    var abs = oct * steps.length + deg + degrees;
    var newOct = Math.floor(abs / steps.length);
    var newDeg = mod(abs, steps.length);
    return clampPitch(newOct * 12 + r + steps[newDeg]);
  }
  function scaleNotesInRange(root, scaleId, lo, hi) {
    var out = [];
    for (var p = clampPitch(lo); p <= clampPitch(hi); p++) {
      if (isInScale(p, root, scaleId)) out.push(p);
    }
    return out;
  }
  // 每列琴鍵的標示資料（給 UI 畫左側鍵盤與背景列）。
  function keyRows(loPitch, hiPitch, root, scaleId) {
    var rows = [];
    for (var p = clampPitch(hiPitch); p >= clampPitch(loPitch); p--) {
      rows.push({
        pitch: p,
        name: pitchName(p),
        nameZh: pitchName(p, { zh: true }),
        black: isBlackKey(p),
        isC: pitchClass(p) === 0,
        inScale: isInScale(p, root, scaleId),
        isRoot: pitchClass(p) === pitchClass(root || 0),
        degree: scaleDegree(p, root, scaleId)
      });
    }
    return rows;
  }

  // 和弦表：品質 -> 半音結構與 zh-TW 名稱。
  var CHORDS = {
    maj:   { label: '大三和弦', symbol: '', steps: [0, 4, 7] },
    min:   { label: '小三和弦', symbol: 'm', steps: [0, 3, 7] },
    dim:   { label: '減三和弦', symbol: 'dim', steps: [0, 3, 6] },
    aug:   { label: '增三和弦', symbol: 'aug', steps: [0, 4, 8] },
    sus2:  { label: '掛二和弦', symbol: 'sus2', steps: [0, 2, 7] },
    sus4:  { label: '掛四和弦', symbol: 'sus4', steps: [0, 5, 7] },
    maj7:  { label: '大七和弦', symbol: 'maj7', steps: [0, 4, 7, 11] },
    dom7:  { label: '屬七和弦', symbol: '7', steps: [0, 4, 7, 10] },
    min7:  { label: '小七和弦', symbol: 'm7', steps: [0, 3, 7, 10] },
    minMaj7:{ label: '小大七和弦', symbol: 'mMaj7', steps: [0, 3, 7, 11] },
    halfDim7:{ label: '半減七和弦', symbol: 'm7b5', steps: [0, 3, 6, 10] },
    dim7:  { label: '減七和弦', symbol: 'dim7', steps: [0, 3, 6, 9] },
    aug7:  { label: '增屬七和弦', symbol: 'aug7', steps: [0, 4, 8, 10] },
    maj6:  { label: '大六和弦', symbol: '6', steps: [0, 4, 7, 9] },
    min6:  { label: '小六和弦', symbol: 'm6', steps: [0, 3, 7, 9] },
    add9:  { label: '加九和弦', symbol: 'add9', steps: [0, 4, 7, 14] },
    maj9:  { label: '大九和弦', symbol: 'maj9', steps: [0, 4, 7, 11, 14] },
    dom9:  { label: '屬九和弦', symbol: '9', steps: [0, 4, 7, 10, 14] },
    min9:  { label: '小九和弦', symbol: 'm9', steps: [0, 3, 7, 10, 14] },
    dom11: { label: '屬十一和弦', symbol: '11', steps: [0, 4, 7, 10, 14, 17] },
    dom13: { label: '屬十三和弦', symbol: '13', steps: [0, 4, 7, 10, 14, 21] },
    power: { label: '強力和弦', symbol: '5', steps: [0, 7, 12] },
    quartal:{ label: '四度和弦', symbol: 'quartal', steps: [0, 5, 10, 15] }
  };
  function chordList() {
    return Object.keys(CHORDS).map(function (k) {
      return { id: k, label: CHORDS[k].label, symbol: CHORDS[k].symbol, steps: CHORDS[k].steps.slice() };
    });
  }
  function chordPitches(rootPitch, quality, inversion, voicing) {
    var def = CHORDS[quality] || CHORDS.maj;
    var ps = def.steps.map(function (s) { return rootPitch + s; });
    var inv = mod(inversion || 0, ps.length);
    for (var i = 0; i < inv; i++) ps[i] += 12;
    ps.sort(function (a, b) { return a - b; });
    if (voicing === 'open' && ps.length >= 3) ps[1] += 12;
    if (voicing === 'drop2' && ps.length >= 4) ps[ps.length - 2] -= 12;
    if (voicing === 'drop3' && ps.length >= 4) ps[ps.length - 3] -= 12;
    if (voicing === 'wide') ps = ps.map(function (p, idx) { return idx % 2 ? p + 12 : p; });
    ps = ps.map(clampPitch).sort(function (a, b) { return a - b; });
    // 去重（夾範圍後可能撞音）
    return ps.filter(function (p, idx) { return idx === 0 || p !== ps[idx - 1]; });
  }
  // 從一組 pitch 偵測和弦：逐一試根音與品質，回傳最佳匹配（含轉位判斷）。
  function detectChord(pitches) {
    var pcs = [];
    (pitches || []).forEach(function (p) {
      var pc = pitchClass(p);
      if (pcs.indexOf(pc) < 0) pcs.push(pc);
    });
    if (pcs.length < 2) return null;
    var bassPc = pitchClass(Math.min.apply(null, pitches));
    var best = null;
    Object.keys(CHORDS).forEach(function (q) {
      var stepsPc = CHORDS[q].steps.map(function (s) { return mod(s, 12); });
      for (var root = 0; root < 12; root++) {
        var chordPcs = stepsPc.map(function (s) { return mod(root + s, 12); });
        var matched = pcs.filter(function (pc) { return chordPcs.indexOf(pc) >= 0; }).length;
        var extra = pcs.length - matched;
        var missing = chordPcs.filter(function (pc) { return pcs.indexOf(pc) < 0; }).length;
        var score = matched * 3 - extra * 4 - missing * 1;
        if (root === bassPc) score += 2;
        if (!best || score > best.score) {
          var invIdx = chordPcs.indexOf(bassPc);
          best = {
            root: root, rootName: PITCH_NAMES[root], quality: q,
            label: CHORDS[q].label, symbol: PITCH_NAMES[root] + CHORDS[q].symbol,
            inversion: invIdx < 0 ? 0 : invIdx, bass: bassPc,
            matched: matched, extra: extra, missing: missing, score: score,
            exact: extra === 0 && missing === 0
          };
        }
      }
    });
    if (best && best.matched < 2) return null;
    return best;
  }
  function detectChordOfNotes(notes) {
    if (!notes || !notes.length) return null;
    return detectChord(notes.map(function (n) { return n.pitch; }));
  }
  // 依時間窗切分偵測和弦進行（每窗取同時發聲的音）。
  function chordProgression(notes, windowBeats) {
    var win = num(windowBeats, 4);
    if (!notes || !notes.length) return [];
    var maxEnd = Math.max.apply(null, notes.map(noteEnd));
    var out = [];
    for (var t = 0; t < maxEnd; t += win) {
      var active = notes.filter(function (n) { return n.start < t + win && noteEnd(n) > t; });
      out.push({ start: t, end: t + win, chord: detectChordOfNotes(active), noteCount: active.length });
    }
    return out;
  }

  // ---------- 格線（grid）定義 ----------
  // division 以「每拍幾格」或拍長表示；triplet 為三連音。
  var GRIDS = [
    { id: '1/1', label: '全音符', beats: 4 },
    { id: '1/2', label: '二分音符', beats: 2 },
    { id: '1/4', label: '四分音符', beats: 1 },
    { id: '1/8', label: '八分音符', beats: 0.5 },
    { id: '1/16', label: '十六分音符', beats: 0.25 },
    { id: '1/32', label: '三十二分音符', beats: 0.125 },
    { id: '1/64', label: '六十四分音符', beats: 0.0625 },
    { id: '1/4T', label: '四分三連音', beats: 2 / 3 },
    { id: '1/8T', label: '八分三連音', beats: 1 / 3 },
    { id: '1/16T', label: '十六分三連音', beats: 1 / 6 },
    { id: '1/8.', label: '附點八分', beats: 0.75 },
    { id: '1/16.', label: '附點十六分', beats: 0.375 },
    { id: 'bar', label: '一小節', beats: 4 },
    { id: 'off', label: '關閉吸附', beats: 0 }
  ];
  function gridList() { return GRIDS.map(function (g) { return { id: g.id, label: g.label, beats: g.beats }; }); }
  function gridBeats(gridId, beatsPerBar) {
    for (var i = 0; i < GRIDS.length; i++) {
      if (GRIDS[i].id === gridId) {
        return gridId === 'bar' ? num(beatsPerBar, 4) : GRIDS[i].beats;
      }
    }
    return 0.25;
  }
  // 吸附拍點：gridBeats<=0 時不吸附；swing 把奇數格往後推（0..0.75）。
  function snapBeat(beat, grid, swing) {
    if (!grid || grid <= 0) return beat;
    var idx = Math.round(beat / grid);
    var snapped = idx * grid;
    if (swing) {
      var pair = Math.floor(idx / 2);
      if (mod(idx, 2) === 1) snapped = pair * grid * 2 + grid * (1 + clamp(swing, 0, 0.75));
    }
    return Math.max(0, snapped);
  }
  function snapBeatFloor(beat, grid) {
    if (!grid || grid <= 0) return beat;
    return Math.max(0, Math.floor(beat / grid + 1e-9) * grid);
  }
  function snapBeatCeil(beat, grid) {
    if (!grid || grid <= 0) return beat;
    return Math.ceil(beat / grid - 1e-9) * grid;
  }
  function snapLength(len, grid, minLen) {
    var g = grid && grid > 0 ? grid : 0.25;
    return Math.max(minLen == null ? g : minLen, Math.round(len / g) * g);
  }
  function isOnGrid(beat, grid, eps) {
    if (!grid || grid <= 0) return true;
    var r = beat / grid;
    return Math.abs(r - Math.round(r)) <= (eps == null ? 1e-6 : eps);
  }
  // 產生可見範圍內的格線（給 UI 繪製）：回傳 [{beat, kind: bar|beat|sub, bar, beatInBar}]
  function gridLines(startBeat, endBeat, opts) {
    opts = opts || {};
    var bpb = num(opts.beatsPerBar, 4);
    var grid = num(opts.gridBeats, 0.25);
    var lines = [];
    var step = grid > 0 ? grid : 1;
    var first = Math.floor(startBeat / step) * step;
    for (var b = first; b <= endBeat + 1e-9; b += step) {
      if (b < 0) continue;
      var barPos = mod(b, bpb);
      var kind = 'sub';
      if (epsEq(barPos, 0, 1e-6) || epsEq(barPos, bpb, 1e-6)) kind = 'bar';
      else if (epsEq(mod(b, 1), 0, 1e-6)) kind = 'beat';
      lines.push({
        beat: Math.round(b * 1e6) / 1e6, kind: kind,
        bar: Math.floor(b / bpb) + 1,
        beatInBar: Math.floor(barPos) + 1
      });
      if (lines.length > 10000) break;
    }
    return lines;
  }

  // ---------- 編輯器狀態 ----------
  var TOOLS = [
    { id: 'draw', label: '繪製' },
    { id: 'select', label: '選取' },
    { id: 'erase', label: '擦除' },
    { id: 'audition', label: '試聽' },
    { id: 'split', label: '切割' },
    { id: 'mute', label: '靜音切換' }
  ];
  function toolList() { return TOOLS.map(function (t) { return { id: t.id, label: t.label }; }); }

  function createEditor(opts) {
    opts = opts || {};
    return {
      tool: opts.tool || 'draw',
      selection: {},               // id -> true
      gridId: opts.gridId || '1/16',
      snapEnabled: opts.snapEnabled !== false,
      snapToScale: !!opts.snapToScale,
      swing: clamp(num(opts.swing, 0), 0, 0.75),
      root: pitchClass(num(opts.root, 0)),
      scaleId: opts.scaleId || 'major',
      showScaleHighlight: opts.showScaleHighlight !== false,
      foldToScale: !!opts.foldToScale,     // 只顯示音階內列
      velocity: clampVel(num(opts.velocity, 100)),
      noteLength: Math.max(0.01, num(opts.noteLength, 0.25)),
      beatsPerBar: num(opts.beatsPerBar, 4),
      chordMode: !!opts.chordMode,         // 繪製時一次放整個和弦
      chordQuality: opts.chordQuality || 'maj',
      chordInversion: opts.chordInversion || 0,
      auditionPitch: null,
      clipboard: null,
      lastDrawnLength: null,
      ghostEnabled: opts.ghostEnabled !== false
    };
  }
  function setTool(ed, tool) {
    var ok = TOOLS.some(function (t) { return t.id === tool; });
    if (ok) ed.tool = tool;
    return ed.tool;
  }
  function editorGridBeats(ed) {
    return ed.snapEnabled ? gridBeats(ed.gridId, ed.beatsPerBar) : 0;
  }
  function selectOnly(ed, ids) {
    ed.selection = {};
    (ids || []).forEach(function (id) { ed.selection[id] = true; });
    return selectedIds(ed);
  }
  function selectAdd(ed, ids) {
    (ids || []).forEach(function (id) { ed.selection[id] = true; });
    return selectedIds(ed);
  }
  function selectToggle(ed, id) {
    if (ed.selection[id]) delete ed.selection[id]; else ed.selection[id] = true;
    return selectedIds(ed);
  }
  function selectRemove(ed, ids) {
    (ids || []).forEach(function (id) { delete ed.selection[id]; });
    return selectedIds(ed);
  }
  function clearSelection(ed) { ed.selection = {}; return []; }
  function selectedIds(ed) { return Object.keys(ed.selection); }
  function isSelected(ed, id) { return !!ed.selection[id]; }
  function selectionCount(ed) { return Object.keys(ed.selection).length; }
  function selectedNotes(ed, notes) {
    return (notes || []).filter(function (n) { return ed.selection[n.id]; });
  }
  function unselectedNotes(ed, notes) {
    return (notes || []).filter(function (n) { return !ed.selection[n.id]; });
  }
  // 清掉已不存在的選取 id（刪音後呼叫）。
  function pruneSelection(ed, notes) {
    var alive = {};
    (notes || []).forEach(function (n) { alive[n.id] = true; });
    Object.keys(ed.selection).forEach(function (id) {
      if (!alive[id]) delete ed.selection[id];
    });
    return selectedIds(ed);
  }
  function selectAll(ed, notes) {
    return selectOnly(ed, (notes || []).map(function (n) { return n.id; }));
  }
  function invertSelection(ed, notes) {
    var next = {};
    (notes || []).forEach(function (n) { if (!ed.selection[n.id]) next[n.id] = true; });
    ed.selection = next;
    return selectedIds(ed);
  }
  function selectByPitch(ed, notes, pitch) {
    return selectOnly(ed, notes.filter(function (n) { return n.pitch === pitch; })
      .map(function (n) { return n.id; }));
  }
  function selectByPitchClass(ed, notes, pc) {
    return selectOnly(ed, notes.filter(function (n) { return pitchClass(n.pitch) === pc; })
      .map(function (n) { return n.id; }));
  }
  function selectInBeatRange(ed, notes, start, end, mode) {
    var hits = notes.filter(function (n) { return n.start >= start && n.start < end; })
      .map(function (n) { return n.id; });
    return mode === 'add' ? selectAdd(ed, hits) : selectOnly(ed, hits);
  }
  function selectInPitchRange(ed, notes, lo, hi, mode) {
    var hits = notes.filter(function (n) { return n.pitch >= lo && n.pitch <= hi; })
      .map(function (n) { return n.id; });
    return mode === 'add' ? selectAdd(ed, hits) : selectOnly(ed, hits);
  }
  function selectSamePitchAs(ed, notes, noteId) {
    var target = (notes || []).filter(function (n) { return n.id === noteId; })[0];
    if (!target) return selectedIds(ed);
    return selectByPitch(ed, notes, target.pitch);
  }
  function selectMuted(ed, notes, muted) {
    return selectOnly(ed, notes.filter(function (n) { return !!n.muted === !!muted; })
      .map(function (n) { return n.id; }));
  }
  function selectVelocityRange(ed, notes, lo, hi) {
    return selectOnly(ed, notes.filter(function (n) {
      return n.velocity >= lo && n.velocity <= hi;
    }).map(function (n) { return n.id; }));
  }
  function selectEveryNth(ed, notes, n, offset) {
    var sorted = sortNotes(notes || []);
    var hits = [];
    sorted.forEach(function (note, i) {
      if (mod(i - (offset || 0), Math.max(1, n)) === 0) hits.push(note.id);
    });
    return selectOnly(ed, hits);
  }
  function selectChordAt(ed, notes, beat, eps) {
    var tol = eps == null ? 0.01 : eps;
    return selectOnly(ed, notes.filter(function (n) {
      return Math.abs(n.start - beat) <= tol;
    }).map(function (n) { return n.id; }));
  }
  // 選取範圍摘要：起訖拍、音高範圍、數量。
  function selectionBounds(ed, notes) {
    var sel = selectedNotes(ed, notes);
    if (!sel.length) return null;
    return {
      count: sel.length,
      startBeat: Math.min.apply(null, sel.map(function (n) { return n.start; })),
      endBeat: Math.max.apply(null, sel.map(noteEnd)),
      minPitch: Math.min.apply(null, sel.map(function (n) { return n.pitch; })),
      maxPitch: Math.max.apply(null, sel.map(function (n) { return n.pitch; }))
    };
  }
  function serializeEditor(ed) {
    var copy = deepClone(ed);
    copy.selection = selectedIds(ed);
    delete copy.clipboard;
    return copy;
  }
  function deserializeEditor(data) {
    var ed = createEditor(data || {});
    if (data && Array.isArray(data.selection)) selectOnly(ed, data.selection);
    return ed;
  }

  // ---------- 檢視幾何（座標變換） ----------
  // view: {pxPerBeat, rowHeight, scrollBeat, topPitch, width, height, velocityLaneHeight}
  function createView(opts) {
    opts = opts || {};
    return {
      pxPerBeat: clamp(num(opts.pxPerBeat, 48), 2, 960),
      rowHeight: clamp(num(opts.rowHeight, 14), 4, 64),
      scrollBeat: Math.max(0, num(opts.scrollBeat, 0)),
      topPitch: clampPitch(num(opts.topPitch, 84)),
      width: num(opts.width, 960),
      height: num(opts.height, 480),
      velocityLaneHeight: num(opts.velocityLaneHeight, 72),
      keyWidth: num(opts.keyWidth, 56)
    };
  }
  function beatToX(view, beat) { return (beat - view.scrollBeat) * view.pxPerBeat; }
  function xToBeat(view, x) { return view.scrollBeat + x / view.pxPerBeat; }
  function pitchToY(view, pitch) { return (view.topPitch - pitch) * view.rowHeight; }
  function yToPitch(view, y) {
    return clampPitch(view.topPitch - Math.floor(y / view.rowHeight));
  }
  function yToPitchFloat(view, y) { return view.topPitch - y / view.rowHeight; }
  function visibleBeatRange(view) {
    return { start: view.scrollBeat, end: view.scrollBeat + view.width / view.pxPerBeat };
  }
  function visiblePitchRange(view) {
    var rows = Math.ceil(view.height / view.rowHeight);
    return { high: view.topPitch, low: Math.max(0, view.topPitch - rows + 1), rows: rows };
  }
  function noteRect(view, note) {
    return {
      x: beatToX(view, note.start),
      y: pitchToY(view, note.pitch),
      w: Math.max(2, note.length * view.pxPerBeat),
      h: Math.max(3, view.rowHeight - 1)
    };
  }
  function isNoteVisible(view, note) {
    var br = visibleBeatRange(view), pr = visiblePitchRange(view);
    return noteEnd(note) > br.start && note.start < br.end &&
      note.pitch <= pr.high && note.pitch >= pr.low;
  }
  function visibleNotes(view, notes) {
    return (notes || []).filter(function (n) { return isNoteVisible(view, n); });
  }
  // 以錨點 x 為中心縮放（保持錨點下的拍不動）。
  function zoomAt(view, anchorX, factor) {
    var anchorBeat = xToBeat(view, anchorX);
    view.pxPerBeat = clamp(view.pxPerBeat * factor, 2, 960);
    view.scrollBeat = Math.max(0, anchorBeat - anchorX / view.pxPerBeat);
    return view;
  }
  function zoomRows(view, factor, anchorY) {
    var anchorPitch = yToPitchFloat(view, anchorY || 0);
    view.rowHeight = clamp(view.rowHeight * factor, 4, 64);
    view.topPitch = clampPitch(Math.round(anchorPitch + (anchorY || 0) / view.rowHeight));
    return view;
  }
  function scrollBy(view, dBeat, dRows) {
    view.scrollBeat = Math.max(0, view.scrollBeat + dBeat);
    view.topPitch = clampPitch(view.topPitch + Math.round(dRows || 0));
    return view;
  }
  function scrollToBeat(view, beat) {
    view.scrollBeat = Math.max(0, beat);
    return view;
  }
  function centerOnPitch(view, pitch) {
    var rows = Math.floor(view.height / view.rowHeight);
    view.topPitch = clampPitch(pitch + Math.floor(rows / 2));
    return view;
  }
  function centerOnNotes(view, notes) {
    if (!notes || !notes.length) return view;
    var mid = (Math.min.apply(null, notes.map(function (n) { return n.pitch; })) +
      Math.max.apply(null, notes.map(function (n) { return n.pitch; }))) / 2;
    return centerOnPitch(view, Math.round(mid));
  }
  // 縮放到剛好容納一組音符（留邊距）。
  function fitNotes(view, notes, padBeats) {
    if (!notes || !notes.length) return view;
    var start = Math.min.apply(null, notes.map(function (n) { return n.start; }));
    var end = Math.max.apply(null, notes.map(noteEnd));
    var pad = padBeats == null ? 1 : padBeats;
    var span = Math.max(1, end - start + pad * 2);
    view.pxPerBeat = clamp(view.width / span, 2, 960);
    view.scrollBeat = Math.max(0, start - pad);
    var lo = Math.min.apply(null, notes.map(function (n) { return n.pitch; }));
    var hi = Math.max.apply(null, notes.map(function (n) { return n.pitch; }));
    var rowsNeeded = Math.max(12, hi - lo + 5);
    view.rowHeight = clamp(view.height / rowsNeeded, 4, 64);
    view.topPitch = clampPitch(hi + 2);
    return view;
  }
  function fitBeatRange(view, start, end) {
    var span = Math.max(0.25, end - start);
    view.pxPerBeat = clamp(view.width / span, 2, 960);
    view.scrollBeat = Math.max(0, start);
    return view;
  }
  // 力度通道幾何：x 同拍軸，y 為 0..127 反轉。
  function velocityToY(view, velocity) {
    return view.velocityLaneHeight * (1 - clampVel(velocity) / 127);
  }
  function yToVelocity(view, y) {
    return clampVel(Math.round(127 * (1 - clamp(y / view.velocityLaneHeight, 0, 1))));
  }
  function velocityBarRect(view, note, barWidth) {
    var w = barWidth || Math.max(3, Math.min(10, view.pxPerBeat * 0.2));
    var top = velocityToY(view, note.velocity);
    return {
      x: beatToX(view, note.start) - w / 2, y: top,
      w: w, h: view.velocityLaneHeight - top
    };
  }
  // 依縮放決定標尺刻度密度（給 UI 畫上方小節尺）。
  function rulerTicks(view, beatsPerBar) {
    var bpb = num(beatsPerBar, 4);
    var range = visibleBeatRange(view);
    var step = 1;
    if (view.pxPerBeat < 6) step = bpb * 4;
    else if (view.pxPerBeat < 14) step = bpb;
    else if (view.pxPerBeat < 32) step = 1;
    else if (view.pxPerBeat < 80) step = 0.5;
    else step = 0.25;
    var ticks = [];
    var first = Math.floor(range.start / step) * step;
    for (var b = first; b <= range.end; b += step) {
      if (b < 0) continue;
      var isBar = epsEq(mod(b, bpb), 0, 1e-6);
      ticks.push({
        beat: Math.round(b * 1e6) / 1e6,
        x: beatToX(view, b),
        bar: Math.floor(b / bpb) + 1,
        beatInBar: Math.floor(mod(b, bpb)) + 1,
        major: isBar,
        label: isBar ? String(Math.floor(b / bpb) + 1) : ''
      });
      if (ticks.length > 2000) break;
    }
    return ticks;
  }
  // fold-to-scale 時的列映射：只保留音階列，回傳 pitch->rowIndex 與反查。
  function foldedRows(root, scaleId, loPitch, hiPitch) {
    var pitches = scaleNotesInRange(root, scaleId, loPitch, hiPitch).reverse();
    var index = {};
    pitches.forEach(function (p, i) { index[p] = i; });
    return {
      pitches: pitches, index: index,
      rowOf: function (p) { return index[p] == null ? -1 : index[p]; },
      pitchAt: function (row) { return pitches[clamp(row, 0, pitches.length - 1)]; }
    };
  }

  // ---------- 命中測試 ----------
  var EDGE_PX = 6;
  // 回傳 {note, zone: 'body'|'left'|'right'} 或 null；同位置取最上層（最後畫的）。
  function hitTestNote(view, notes, x, y, edgePx) {
    var edge = edgePx == null ? EDGE_PX : edgePx;
    var beat = xToBeat(view, x);
    var pitch = yToPitch(view, y);
    var best = null;
    (notes || []).forEach(function (n) {
      if (n.pitch !== pitch) return;
      if (beat < n.start || beat > noteEnd(n)) return;
      var r = noteRect(view, n);
      var zone = 'body';
      if (r.w > edge * 2 + 2) {
        if (x - r.x <= edge) zone = 'left';
        else if (r.x + r.w - x <= edge) zone = 'right';
      }
      best = { note: n, zone: zone, rect: r };
    });
    return best;
  }
  function noteAtPoint(view, notes, x, y) {
    var hit = hitTestNote(view, notes, x, y);
    return hit ? hit.note : null;
  }
  function notesAtBeat(notes, beat) {
    return (notes || []).filter(function (n) {
      return beat >= n.start && beat < noteEnd(n);
    });
  }
  function notesStartingAt(notes, beat, eps) {
    var tol = eps == null ? 1e-6 : eps;
    return (notes || []).filter(function (n) { return Math.abs(n.start - beat) <= tol; });
  }
  // 力度通道命中：找 x 最近的力度柱（容差內）。
  function hitTestVelocity(view, notes, x, tolerancePx) {
    var tol = tolerancePx == null ? 8 : tolerancePx;
    var best = null, bestDist = Infinity;
    (notes || []).forEach(function (n) {
      var nx = beatToX(view, n.start);
      var d = Math.abs(nx - x);
      if (d < bestDist && d <= tol) { bestDist = d; best = n; }
    });
    return best;
  }
  // 框選矩形（像素）-> 命中音符 id 列表。mode: intersect | contain | startInside
  function marqueeSelect(view, notes, rect, mode) {
    var x0 = Math.min(rect.x0, rect.x1), x1 = Math.max(rect.x0, rect.x1);
    var y0 = Math.min(rect.y0, rect.y1), y1 = Math.max(rect.y0, rect.y1);
    var beat0 = xToBeat(view, x0), beat1 = xToBeat(view, x1);
    var pitchHi = yToPitch(view, y0), pitchLo = yToPitch(view, y1);
    return (notes || []).filter(function (n) {
      if (n.pitch < pitchLo || n.pitch > pitchHi) return false;
      if (mode === 'contain') return n.start >= beat0 && noteEnd(n) <= beat1;
      if (mode === 'startInside') return n.start >= beat0 && n.start <= beat1;
      return noteEnd(n) > beat0 && n.start < beat1;
    }).map(function (n) { return n.id; });
  }
  function rectFromDrag(x0, y0, x1, y1) {
    return {
      x: Math.min(x0, x1), y: Math.min(y0, y1),
      w: Math.abs(x1 - x0), h: Math.abs(y1 - y0),
      x0: x0, y0: y0, x1: x1, y1: y1
    };
  }
  function pointInRect(x, y, r) {
    return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
  }
  // 游標形狀建議（給 UI）：依工具與命中區。
  function cursorFor(ed, hit) {
    if (ed.tool === 'draw') return 'crosshair';
    if (ed.tool === 'erase') return 'not-allowed';
    if (ed.tool === 'audition') return 'pointer';
    if (ed.tool === 'split') return 'col-resize';
    if (!hit) return 'default';
    if (hit.zone === 'left' || hit.zone === 'right') return 'ew-resize';
    return 'move';
  }

  // ---------- 繪製 / 擦除 / 試聽（純變換，回傳新 notes） ----------
  // 在 (beat,pitch) 放音；chordMode 時放整個和弦。回傳 {notes, added:[ids]}
  function drawNote(ed, notes, beat, pitch, opts) {
    opts = opts || {};
    var grid = editorGridBeats(ed);
    var start = grid > 0 ? snapBeatFloor(beat, grid) : Math.max(0, beat);
    var p = clampPitch(pitch);
    if (ed.snapToScale) p = snapPitchToScale(p, ed.root, ed.scaleId);
    var len = num(opts.length, ed.lastDrawnLength || ed.noteLength);
    if (grid > 0) len = snapLength(len, grid);
    var pitches = ed.chordMode
      ? chordPitches(p, ed.chordQuality, ed.chordInversion, opts.voicing)
      : [p];
    var added = pitches.map(function (cp) {
      return makeNote(cp, start, len, opts.velocity || ed.velocity);
    });
    ed.lastDrawnLength = len;
    return {
      notes: sortNotes((notes || []).concat(added)),
      added: added.map(function (n) { return n.id; }),
      addedNotes: added
    };
  }
  // 拖曳繪製：從 startBeat 拉到 endBeat 決定長度。
  function drawNoteDrag(ed, notes, startBeat, endBeat, pitch) {
    var grid = editorGridBeats(ed);
    var s = grid > 0 ? snapBeatFloor(Math.min(startBeat, endBeat), grid)
      : Math.max(0, Math.min(startBeat, endBeat));
    var e = grid > 0 ? snapBeatCeil(Math.max(startBeat, endBeat), grid)
      : Math.max(startBeat, endBeat);
    var len = Math.max(grid > 0 ? grid : 0.05, e - s);
    return drawNote(ed, notes, s, pitch, { length: len });
  }
  function eraseNote(notes, noteId) {
    return (notes || []).filter(function (n) { return n.id !== noteId; });
  }
  function eraseAt(view, notes, x, y) {
    var hit = hitTestNote(view, notes, x, y);
    if (!hit) return { notes: notes.slice(), erased: null };
    return { notes: eraseNote(notes, hit.note.id), erased: hit.note.id };
  }
  // 擦除路徑掃過的音（拖曳擦除）：給一串像素點。
  function eraseAlongPath(view, notes, points) {
    var doomed = {};
    (points || []).forEach(function (pt) {
      var hit = hitTestNote(view, notes, pt.x, pt.y);
      if (hit) doomed[hit.note.id] = true;
    });
    return {
      notes: (notes || []).filter(function (n) { return !doomed[n.id]; }),
      erased: Object.keys(doomed)
    };
  }
  function deleteSelected(ed, notes) {
    var out = (notes || []).filter(function (n) { return !ed.selection[n.id]; });
    var removed = (notes || []).length - out.length;
    clearSelection(ed);
    return { notes: out, removed: removed };
  }
  function toggleMuteNotes(notes, ids) {
    var set = {};
    (ids || []).forEach(function (id) { set[id] = true; });
    return (notes || []).map(function (n) {
      var c = cloneNote(n);
      if (set[n.id]) c.muted = !c.muted;
      return c;
    });
  }
  function setMutedNotes(notes, ids, muted) {
    var set = {};
    (ids || []).forEach(function (id) { set[id] = true; });
    return (notes || []).map(function (n) {
      var c = cloneNote(n);
      if (set[n.id]) c.muted = !!muted;
      return c;
    });
  }
  // 試聽：回傳要發聲的音高資訊（UI/音訊層消費），不改 notes。
  function auditionAt(ed, view, notes, x, y) {
    var hit = hitTestNote(view, notes, x, y);
    var pitch = hit ? hit.note.pitch : yToPitch(view, y);
    ed.auditionPitch = pitch;
    return {
      pitch: pitch, name: pitchName(pitch), nameZh: pitchName(pitch, { zh: true }),
      freq: pitchToFreq(pitch),
      velocity: hit ? hit.note.velocity : ed.velocity,
      noteId: hit ? hit.note.id : null
    };
  }
  function auditionChord(ed, rootPitch) {
    var pitches = ed.chordMode
      ? chordPitches(rootPitch, ed.chordQuality, ed.chordInversion)
      : [clampPitch(rootPitch)];
    return pitches.map(function (p) {
      return { pitch: p, name: pitchName(p), freq: pitchToFreq(p), velocity: ed.velocity };
    });
  }

  // ---------- 拖曳變換（純函數：輸入 notes 與位移，輸出新 notes） ----------
  // 移動選取音：吸附以「錨點音」為準，其餘保持相對位置；夾在 clip 範圍與音高範圍內。
  function dragMoveNotes(notes, ids, dBeat, dPitch, opts) {
    opts = opts || {};
    var set = {};
    (ids || []).forEach(function (id) { set[id] = true; });
    var moving = (notes || []).filter(function (n) { return set[n.id]; });
    if (!moving.length) return { notes: cloneNotes(notes), dBeat: 0, dPitch: 0 };
    var grid = num(opts.gridBeats, 0);
    var anchor = moving.slice().sort(function (a, b) { return a.start - b.start; })[0];
    var appliedBeat = dBeat;
    if (grid > 0 && opts.snap !== false) {
      appliedBeat = snapBeat(anchor.start + dBeat, grid, opts.swing) - anchor.start;
    }
    var minStart = Math.min.apply(null, moving.map(function (n) { return n.start; }));
    var maxEnd = Math.max.apply(null, moving.map(noteEnd));
    var minPitch = Math.min.apply(null, moving.map(function (n) { return n.pitch; }));
    var maxPitch = Math.max.apply(null, moving.map(function (n) { return n.pitch; }));
    appliedBeat = Math.max(-minStart, appliedBeat);
    if (opts.clipLength != null) {
      appliedBeat = Math.min(appliedBeat, Math.max(0, opts.clipLength - maxEnd));
    }
    var appliedPitch = clamp(Math.round(dPitch), -minPitch, 127 - maxPitch);
    if (opts.snapToScale) {
      // 以錨點吸附後反推整體位移，維持和弦形狀。
      var snapped = snapPitchToScale(anchor.pitch + appliedPitch, opts.root, opts.scaleId);
      appliedPitch = clamp(snapped - anchor.pitch, -minPitch, 127 - maxPitch);
    }
    var out = (notes || []).map(function (n) {
      var c = cloneNote(n);
      if (set[n.id]) {
        c.start = Math.max(0, n.start + appliedBeat);
        c.pitch = clampPitch(n.pitch + appliedPitch);
      }
      return c;
    });
    return { notes: sortNotes(out), dBeat: appliedBeat, dPitch: appliedPitch };
  }
  // 縮放音長：edge='right' 改結尾；'left' 改開頭（結尾固定）。multi 時全部同 delta。
  function dragResizeNotes(notes, ids, dBeat, edge, opts) {
    opts = opts || {};
    var set = {};
    (ids || []).forEach(function (id) { set[id] = true; });
    var grid = num(opts.gridBeats, 0);
    var minLen = opts.minLength == null ? (grid > 0 ? grid : 0.05) : opts.minLength;
    var out = (notes || []).map(function (n) {
      var c = cloneNote(n);
      if (!set[n.id]) return c;
      if (edge === 'left') {
        var end = noteEnd(n);
        var newStart = n.start + dBeat;
        if (grid > 0 && opts.snap !== false) newStart = snapBeat(newStart, grid, opts.swing);
        newStart = clamp(newStart, 0, end - minLen);
        c.start = newStart;
        c.length = end - newStart;
      } else {
        var newEnd = noteEnd(n) + dBeat;
        if (grid > 0 && opts.snap !== false) newEnd = snapBeat(newEnd, grid, opts.swing);
        if (opts.clipLength != null) newEnd = Math.min(newEnd, opts.clipLength);
        c.length = Math.max(minLen, newEnd - n.start);
      }
      return c;
    });
    return { notes: sortNotes(out) };
  }
  // 力度拖曳：把 ids 的力度設為 value（或加 delta）。
  function dragVelocity(notes, ids, value, mode) {
    var set = {};
    (ids || []).forEach(function (id) { set[id] = true; });
    return (notes || []).map(function (n) {
      var c = cloneNote(n);
      if (set[n.id]) {
        c.velocity = clampVel(mode === 'delta' ? n.velocity + value : value);
      }
      return c;
    });
  }
  // 力度通道畫線：沿 points（{beat, velocity}）內插，套用到範圍內音符。
  function paintVelocity(notes, points) {
    if (!points || !points.length) return cloneNotes(notes);
    var pts = points.slice().sort(function (a, b) { return a.beat - b.beat; });
    function velAt(beat) {
      if (beat <= pts[0].beat) return pts[0].velocity;
      if (beat >= pts[pts.length - 1].beat) return pts[pts.length - 1].velocity;
      for (var i = 0; i < pts.length - 1; i++) {
        if (beat >= pts[i].beat && beat <= pts[i + 1].beat) {
          var span = pts[i + 1].beat - pts[i].beat;
          var t = span === 0 ? 0 : (beat - pts[i].beat) / span;
          return lerp(pts[i].velocity, pts[i + 1].velocity, t);
        }
      }
      return pts[0].velocity;
    }
    var lo = pts[0].beat, hi = pts[pts.length - 1].beat;
    return (notes || []).map(function (n) {
      var c = cloneNote(n);
      if (n.start >= lo - 1e-9 && n.start <= hi + 1e-9) {
        c.velocity = clampVel(velAt(n.start));
      }
      return c;
    });
  }
  // 複製拖曳（Alt+拖曳）：先複製選取音（新 id），再移動複本。
  function duplicateAndMove(notes, ids, dBeat, dPitch, opts) {
    var set = {};
    (ids || []).forEach(function (id) { set[id] = true; });
    var copies = (notes || []).filter(function (n) { return set[n.id]; })
      .map(function (n) { var c = cloneNote(n); c.id = nextId('n'); return c; });
    var combined = cloneNotes(notes).concat(copies);
    var moved = dragMoveNotes(combined,
      copies.map(function (c) { return c.id; }), dBeat, dPitch, opts);
    return {
      notes: moved.notes,
      newIds: copies.map(function (c) { return c.id; }),
      dBeat: moved.dBeat, dPitch: moved.dPitch
    };
  }
  // 鍵盤微調：方向鍵移動（拍/半音步進）。
  function nudgeNotes(notes, ids, dBeat, dPitch, opts) {
    return dragMoveNotes(notes, ids, dBeat, dPitch,
      Object.assign({ snap: false }, opts || {}));
  }

  // ---------- 音符操作（皆回傳新陣列，不改輸入） ----------
  function mapSelected(notes, ids, fn) {
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    return (notes || []).map(function (n) {
      var c = cloneNote(n);
      if (!set || set[n.id]) fn(c);
      return c;
    });
  }
  // 量化：target=start|end|length|all，strength 0..1（部分量化），可帶 swing。
  function quantize(notes, ids, opts) {
    opts = opts || {};
    var grid = num(opts.gridBeats, 0.25);
    var strength = clamp(num(opts.strength, 1), 0, 1);
    var target = opts.target || 'start';
    var swing = num(opts.swing, 0);
    var out = mapSelected(notes, ids, function (n) {
      if (target === 'start' || target === 'all') {
        var qs = snapBeat(n.start, grid, swing);
        var newStart = lerp(n.start, qs, strength);
        if (opts.keepLength === false) {
          // 結尾不動，長度隨之改變
          n.length = Math.max(0.01, noteEnd(n) - newStart);
        }
        n.start = Math.max(0, newStart);
      }
      if (target === 'end' || target === 'all') {
        var qe = snapBeat(noteEnd(n), grid, swing);
        var newEnd = lerp(noteEnd(n), qe, strength);
        n.length = Math.max(grid / 4, newEnd - n.start);
      }
      if (target === 'length') {
        var ql = Math.max(grid, Math.round(n.length / grid) * grid);
        n.length = Math.max(0.01, lerp(n.length, ql, strength));
      }
    });
    return sortNotes(out);
  }
  // 人性化：種子亂數微擾時間/力度/長度，amount 以拍與力度單位計。
  function humanize(notes, ids, opts) {
    opts = opts || {};
    var rng = makeRng(opts.seed);
    var timeAmt = num(opts.time, 0.02);
    var velAmt = num(opts.velocity, 8);
    var lenAmt = num(opts.length, 0.01);
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var out = (notes || []).map(function (n) {
      var c = cloneNote(n);
      if (!set || set[n.id]) {
        c.start = Math.max(0, n.start + rngRange(rng, -timeAmt, timeAmt));
        c.velocity = clampVel(n.velocity + rngRange(rng, -velAmt, velAmt));
        c.length = Math.max(0.01, n.length + rngRange(rng, -lenAmt, lenAmt));
      }
      return c;
    });
    return sortNotes(out);
  }
  function transpose(notes, ids, semitones) {
    return mapSelected(notes, ids, function (n) {
      n.pitch = clampPitch(n.pitch + semitones);
    });
  }
  function transposeDiatonic(notes, ids, degrees, root, scaleId) {
    return mapSelected(notes, ids, function (n) {
      n.pitch = diatonicShift(n.pitch, degrees, root, scaleId);
    });
  }
  function transposeOctave(notes, ids, octaves) {
    return transpose(notes, ids, octaves * 12);
  }
  // 依音高範圍折疊八度（把音搬進 [lo,hi]）。
  function foldToRange(notes, ids, lo, hi) {
    return mapSelected(notes, ids, function (n) {
      var p = n.pitch;
      while (p < lo && p + 12 <= 127) p += 12;
      while (p > hi && p - 12 >= 0) p -= 12;
      n.pitch = clampPitch(p);
    });
  }
  function snapNotesToScale(notes, ids, root, scaleId, dir) {
    return mapSelected(notes, ids, function (n) {
      n.pitch = snapPitchToScale(n.pitch, root, scaleId, dir);
    });
  }
  // 音程反轉（invert）：以 axis 為軸鏡射音高；axis 省略取選取音平均。
  function invert(notes, ids, axis) {
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var targets = (notes || []).filter(function (n) { return !set || set[n.id]; });
    if (!targets.length) return cloneNotes(notes);
    var ax = axis == null
      ? targets.reduce(function (s, n) { return s + n.pitch; }, 0) / targets.length
      : axis;
    return mapSelected(notes, ids, function (n) {
      n.pitch = clampPitch(Math.round(2 * ax - n.pitch));
    });
  }
  // 逆行（retrograde）：以選取範圍中心鏡射時間，長度保留。
  function retrograde(notes, ids) {
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var targets = (notes || []).filter(function (n) { return !set || set[n.id]; });
    if (!targets.length) return cloneNotes(notes);
    var start = Math.min.apply(null, targets.map(function (n) { return n.start; }));
    var end = Math.max.apply(null, targets.map(noteEnd));
    var out = mapSelected(notes, ids, function (n) {
      n.start = start + (end - noteEnd(n));
    });
    return sortNotes(out);
  }
  function invertRetrograde(notes, ids, axis) {
    return retrograde(invert(notes, ids, axis), ids);
  }
  // 時值縮放：以錨點（預設選取起點）為原點放大/縮小時間軸。
  function scaleDurations(notes, ids, factor, anchorBeat) {
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var targets = (notes || []).filter(function (n) { return !set || set[n.id]; });
    if (!targets.length) return cloneNotes(notes);
    var anchor = anchorBeat == null
      ? Math.min.apply(null, targets.map(function (n) { return n.start; }))
      : anchorBeat;
    var out = mapSelected(notes, ids, function (n) {
      n.start = Math.max(0, anchor + (n.start - anchor) * factor);
      n.length = Math.max(0.01, n.length * factor);
    });
    return sortNotes(out);
  }
  function doubleTime(notes, ids) { return scaleDurations(notes, ids, 0.5); }
  function halfTime(notes, ids) { return scaleDurations(notes, ids, 2); }
  // 連奏：每音延長到下一個音（同聲部以時間排序；gap 留小縫）。
  function legato(notes, ids, opts) {
    opts = opts || {};
    var gap = num(opts.gap, 0.01);
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var sorted = sortNotes(notes || []);
    // 下一個「不同起始」的時間點
    var starts = [];
    sorted.forEach(function (n) {
      if (!starts.length || Math.abs(starts[starts.length - 1] - n.start) > 1e-9) {
        starts.push(n.start);
      }
    });
    var out = sorted.map(function (n) {
      var c = cloneNote(n);
      if (set && !set[n.id]) return c;
      var next = null;
      for (var i = 0; i < starts.length; i++) {
        if (starts[i] > n.start + 1e-9) { next = starts[i]; break; }
      }
      if (next != null) c.length = Math.max(0.01, next - n.start - gap);
      else if (opts.lastLength != null) c.length = opts.lastLength;
      return c;
    });
    return sortNotes(out);
  }
  // 斷奏：長度縮為比例或固定值。
  function staccato(notes, ids, opts) {
    opts = opts || {};
    var ratio = clamp(num(opts.ratio, 0.5), 0.05, 1);
    return mapSelected(notes, ids, function (n) {
      n.length = opts.fixedLength != null
        ? Math.max(0.01, opts.fixedLength)
        : Math.max(0.01, n.length * ratio);
    });
  }
  function setNoteLength(notes, ids, length) {
    return mapSelected(notes, ids, function (n) {
      n.length = Math.max(0.01, length);
    });
  }
  // 在 beat 處切割跨越該點的音（或指定 ids 內的音）。
  function splitAtBeat(notes, beat, ids) {
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var out = [], splitCount = 0;
    (notes || []).forEach(function (n) {
      var crosses = n.start < beat - 1e-9 && noteEnd(n) > beat + 1e-9;
      if (crosses && (!set || set[n.id])) {
        var a = cloneNote(n); a.length = beat - n.start;
        var b = cloneNote(n); b.id = nextId('n');
        b.start = beat; b.length = noteEnd(n) - beat;
        out.push(a, b);
        splitCount++;
      } else {
        out.push(cloneNote(n));
      }
    });
    return { notes: sortNotes(out), splitCount: splitCount };
  }
  // 把每個音依 grid 切成等分（切碎）。
  function chopNotes(notes, ids, gridBeats) {
    var grid = num(gridBeats, 0.25);
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var out = [];
    (notes || []).forEach(function (n) {
      if ((set && !set[n.id]) || n.length <= grid + 1e-9) {
        out.push(cloneNote(n));
        return;
      }
      var t = n.start, first = true;
      while (t < noteEnd(n) - 1e-9) {
        var len = Math.min(grid, noteEnd(n) - t);
        var c = cloneNote(n);
        if (!first) c.id = nextId('n');
        c.start = t; c.length = len;
        out.push(c);
        t += grid; first = false;
      }
    });
    return sortNotes(out);
  }
  // 黏合：同音高、相鄰（間隙<=tolerance）的音合併為一。
  function glueNotes(notes, ids, tolerance) {
    var tol = tolerance == null ? 0.01 : tolerance;
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var targets = sortNotes((notes || []).filter(function (n) { return !set || set[n.id]; }));
    var others = (notes || []).filter(function (n) { return set && !set[n.id]; })
      .map(cloneNote);
    var merged = [], merges = 0;
    targets.forEach(function (n) {
      var c = cloneNote(n);
      var last = null;
      for (var i = merged.length - 1; i >= 0; i--) {
        if (merged[i].pitch === c.pitch) { last = merged[i]; break; }
      }
      if (last && c.start - noteEnd(last) <= tol && c.start >= last.start) {
        last.length = Math.max(noteEnd(last), noteEnd(c)) - last.start;
        last.velocity = Math.max(last.velocity, c.velocity);
        merges++;
      } else {
        merged.push(c);
      }
    });
    return { notes: sortNotes(others.concat(merged)), merges: merges };
  }
  // 移除同音高重疊：mode=trim（前音截短）| remove（刪後音）| shortenBoth。
  function removeOverlaps(notes, ids, mode) {
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var byPitch = {};
    var others = [];
    (notes || []).forEach(function (n) {
      if (set && !set[n.id]) others.push(cloneNote(n));
      else {
        if (!byPitch[n.pitch]) byPitch[n.pitch] = [];
        byPitch[n.pitch].push(cloneNote(n));
      }
    });
    var out = others.slice(), removed = 0, trimmed = 0;
    Object.keys(byPitch).forEach(function (p) {
      var list = sortNotes(byPitch[p]);
      var kept = [];
      list.forEach(function (n) {
        var prev = kept[kept.length - 1];
        if (prev && n.start < noteEnd(prev) - 1e-9) {
          if (mode === 'remove') { removed++; return; }
          if (mode === 'shortenBoth') {
            var mid = (prev.start + noteEnd(n)) / 2;
            prev.length = Math.max(0.01, mid - prev.start);
            n.length = Math.max(0.01, noteEnd(n) - Math.max(n.start, mid));
            n.start = Math.max(n.start, mid);
            trimmed++;
            kept.push(n);
            return;
          }
          // trim 預設
          prev.length = n.start - prev.start;
          trimmed++;
          if (prev.length <= 0.001) { kept.pop(); removed++; }
          kept.push(n);
        } else {
          kept.push(n);
        }
      });
      out = out.concat(kept);
    });
    return { notes: sortNotes(out), removed: removed, trimmed: trimmed };
  }
  function removeDuplicates(notes) {
    var seen = {}, out = [], removed = 0;
    sortNotes(notes || []).forEach(function (n) {
      var key = n.pitch + '@' + n.start.toFixed(6);
      if (seen[key]) { removed++; return; }
      seen[key] = true;
      out.push(cloneNote(n));
    });
    return { notes: out, removed: removed };
  }
  // 刪除短於門檻的音（清雜音）。
  function removeShortNotes(notes, minLength) {
    var min = num(minLength, 0.05);
    var out = (notes || []).filter(function (n) { return n.length >= min; })
      .map(cloneNote);
    return { notes: out, removed: (notes || []).length - out.length };
  }
  function removeNotesInRange(notes, startBeat, endBeat, loPitch, hiPitch) {
    var out = (notes || []).filter(function (n) {
      var inTime = n.start >= startBeat && n.start < endBeat;
      var inPitch = (loPitch == null || n.pitch >= loPitch) &&
        (hiPitch == null || n.pitch <= hiPitch);
      return !(inTime && inPitch);
    }).map(cloneNote);
    return { notes: out, removed: (notes || []).length - out.length };
  }

  // ---------- 力度操作 ----------
  var VELOCITY_CURVES = {
    linear: { label: '線性', fn: function (t) { return t; } },
    easeIn: { label: '漸入（加速）', fn: function (t) { return t * t; } },
    easeOut: { label: '漸出（減速）', fn: function (t) { return 1 - (1 - t) * (1 - t); } },
    easeInOut: { label: '緩入緩出', fn: function (t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; } },
    sine: { label: '正弦', fn: function (t) { return 0.5 - 0.5 * Math.cos(Math.PI * t); } },
    exp: { label: '指數', fn: function (t) { return (Math.pow(2, t) - 1); } },
    log: { label: '對數', fn: function (t) { return Math.log2(1 + t); } },
    step: { label: '階梯', fn: function (t) { return Math.floor(t * 4) / 4; } }
  };
  function velocityCurveList() {
    return Object.keys(VELOCITY_CURVES).map(function (k) {
      return { id: k, label: VELOCITY_CURVES[k].label };
    });
  }
  function applyVelocityCurve(t, curveId) {
    var c = VELOCITY_CURVES[curveId] || VELOCITY_CURVES.linear;
    return clamp(c.fn(clamp(t, 0, 1)), 0, 1);
  }
  function setVelocity(notes, ids, value) {
    return mapSelected(notes, ids, function (n) { n.velocity = clampVel(value); });
  }
  function scaleVelocity(notes, ids, factor, offset) {
    return mapSelected(notes, ids, function (n) {
      n.velocity = clampVel(n.velocity * factor + num(offset, 0));
    });
  }
  // 力度斜坡：依時間在 from..to 之間內插（curve 可選）。
  function velocityRamp(notes, ids, fromVel, toVel, curveId) {
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var targets = (notes || []).filter(function (n) { return !set || set[n.id]; });
    if (!targets.length) return cloneNotes(notes);
    var start = Math.min.apply(null, targets.map(function (n) { return n.start; }));
    var end = Math.max.apply(null, targets.map(function (n) { return n.start; }));
    var span = Math.max(1e-9, end - start);
    return mapSelected(notes, ids, function (n) {
      var t = applyVelocityCurve((n.start - start) / span, curveId);
      n.velocity = clampVel(lerp(fromVel, toVel, t));
    });
  }
  function velocityCrescendo(notes, ids, amount) {
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var targets = sortNotes((notes || []).filter(function (n) { return !set || set[n.id]; }));
    if (!targets.length) return cloneNotes(notes);
    var base = targets[0].velocity;
    return velocityRamp(notes, ids, base, clampVel(base + num(amount, 30)), 'easeInOut');
  }
  function velocityRandom(notes, ids, amount, seed) {
    var rng = makeRng(seed);
    var amt = num(amount, 15);
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    return (notes || []).map(function (n) {
      var c = cloneNote(n);
      if (!set || set[n.id]) c.velocity = clampVel(n.velocity + rngRange(rng, -amt, amt));
      return c;
    });
  }
  // 重音型態：pattern 為倍率陣列，依時間順序循環套用（例 [1, .6, .8, .6]）。
  function velocityAccentPattern(notes, ids, pattern) {
    var pat = (pattern && pattern.length) ? pattern : [1, 0.65, 0.85, 0.65];
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var ordered = sortNotes((notes || []).filter(function (n) { return !set || set[n.id]; }));
    var mult = {};
    ordered.forEach(function (n, i) { mult[n.id] = pat[mod(i, pat.length)]; });
    return (notes || []).map(function (n) {
      var c = cloneNote(n);
      if (mult[n.id] != null) c.velocity = clampVel(n.velocity * mult[n.id]);
      return c;
    });
  }
  // 力度壓縮/擴張：以 threshold 為中心縮放偏差。
  function velocityCompress(notes, ids, threshold, ratio) {
    var th = num(threshold, 90), r = num(ratio, 0.5);
    return mapSelected(notes, ids, function (n) {
      n.velocity = clampVel(th + (n.velocity - th) * r);
    });
  }
  function velocityNormalize(notes, ids, targetPeak) {
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var targets = (notes || []).filter(function (n) { return !set || set[n.id]; });
    if (!targets.length) return cloneNotes(notes);
    var peak = Math.max.apply(null, targets.map(function (n) { return n.velocity; }));
    var factor = num(targetPeak, 127) / Math.max(1, peak);
    return scaleVelocity(notes, ids, factor, 0);
  }
  function velocityByPitch(notes, ids, amountPerOctave, centerPitch) {
    var center = num(centerPitch, 60), amt = num(amountPerOctave, 6);
    return mapSelected(notes, ids, function (n) {
      n.velocity = clampVel(n.velocity + (n.pitch - center) / 12 * amt);
    });
  }
  function velocityStats(notes) {
    if (!notes || !notes.length) return null;
    var vs = notes.map(function (n) { return n.velocity; });
    var sum = vs.reduce(function (a, b) { return a + b; }, 0);
    return {
      min: Math.min.apply(null, vs), max: Math.max.apply(null, vs),
      mean: sum / vs.length, count: vs.length
    };
  }

  // ---------- 刷弦 / 琶音 ----------
  // 刷弦：同時發聲的和弦音依音高順序錯開 delay 拍。
  function strum(notes, ids, opts) {
    opts = opts || {};
    var delay = num(opts.delay, 0.03);
    var direction = opts.direction || 'up';
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    // 依起始時間分組（容差內視為同一和弦）
    var groups = {};
    (notes || []).forEach(function (n) {
      if (set && !set[n.id]) return;
      var key = Math.round(n.start / 0.01);
      if (!groups[key]) groups[key] = [];
      groups[key].push(n.id);
    });
    var offset = {};
    Object.keys(groups).forEach(function (key) {
      var members = groups[key].map(function (id) {
        return notes.filter(function (n) { return n.id === id; })[0];
      }).sort(function (a, b) { return a.pitch - b.pitch; });
      if (direction === 'down') members.reverse();
      members.forEach(function (n, i) { offset[n.id] = i * delay; });
    });
    var out = (notes || []).map(function (n) {
      var c = cloneNote(n);
      if (offset[n.id]) {
        c.start = n.start + offset[n.id];
        if (opts.keepEnd) c.length = Math.max(0.01, noteEnd(n) - c.start);
        if (opts.velocityDecay) {
          c.velocity = clampVel(n.velocity * Math.pow(opts.velocityDecay,
            offset[n.id] / Math.max(1e-9, delay)));
        }
      }
      return c;
    });
    return sortNotes(out);
  }
  var ARP_PATTERNS = [
    { id: 'up', label: '上行' },
    { id: 'down', label: '下行' },
    { id: 'upDown', label: '上下行' },
    { id: 'downUp', label: '下上行' },
    { id: 'order', label: '依選取順序' },
    { id: 'random', label: '隨機（種子）' },
    { id: 'outsideIn', label: '外往內' },
    { id: 'insideOut', label: '內往外' },
    { id: 'upDownSkip', label: '上下跳躍' }
  ];
  function arpPatternList() {
    return ARP_PATTERNS.map(function (p) { return { id: p.id, label: p.label }; });
  }
  function arpSequence(pitches, pattern, rng) {
    var asc = pitches.slice().sort(function (a, b) { return a - b; });
    var desc = asc.slice().reverse();
    switch (pattern) {
      case 'down': return desc;
      case 'upDown': return asc.concat(desc.slice(1, -1));
      case 'downUp': return desc.concat(asc.slice(1, -1));
      case 'random': return shuffle(asc, rng || makeRng(1));
      case 'order': return pitches.slice();
      case 'outsideIn': {
        var out = [], lo = 0, hi = asc.length - 1;
        while (lo <= hi) {
          out.push(asc[hi--]);
          if (lo <= hi) out.push(asc[lo++]);
        }
        return out;
      }
      case 'insideOut': {
        var mid = Math.floor(asc.length / 2), seq = [asc[mid]];
        for (var d = 1; d <= asc.length; d++) {
          if (mid + d < asc.length) seq.push(asc[mid + d]);
          if (mid - d >= 0) seq.push(asc[mid - d]);
        }
        return seq;
      }
      case 'upDownSkip': {
        var evens = asc.filter(function (_, i) { return i % 2 === 0; });
        var odds = asc.filter(function (_, i) { return i % 2 === 1; }).reverse();
        return evens.concat(odds);
      }
      default: return asc;
    }
  }
  // 把選取音（視為和弦）展開成琶音序列，取代原音。
  // opts: {pattern, stepBeats, octaves, repeats, gate(0..1), velocity, seed, keepOriginal}
  function arpeggiate(notes, ids, opts) {
    opts = opts || {};
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var targets = sortNotes((notes || []).filter(function (n) { return !set || set[n.id]; }));
    var others = (notes || []).filter(function (n) { return set && !set[n.id]; })
      .map(cloneNote);
    if (!targets.length) return { notes: cloneNotes(notes), added: [] };
    var start = Math.min.apply(null, targets.map(function (n) { return n.start; }));
    var end = Math.max.apply(null, targets.map(noteEnd));
    var step = num(opts.stepBeats, 0.25);
    var gate = clamp(num(opts.gate, 0.9), 0.05, 1);
    var octaves = Math.max(1, Math.round(num(opts.octaves, 1)));
    var rng = makeRng(opts.seed);
    var basePitches = targets.map(function (n) { return n.pitch; });
    var expanded = [];
    for (var o = 0; o < octaves; o++) {
      basePitches.forEach(function (p) { expanded.push(clampPitch(p + o * 12)); });
    }
    var seq = arpSequence(expanded, opts.pattern || 'up', rng);
    if (!seq.length) seq = basePitches;
    var totalSteps = opts.repeats
      ? seq.length * Math.max(1, Math.round(opts.repeats))
      : Math.max(1, Math.floor((end - start) / step));
    var vel = opts.velocity || Math.round(
      targets.reduce(function (s, n) { return s + n.velocity; }, 0) / targets.length);
    var added = [];
    for (var i = 0; i < totalSteps; i++) {
      var pitch = seq[mod(i, seq.length)];
      if ((opts.pattern || 'up') === 'random' && i > 0 && mod(i, seq.length) === 0) {
        seq = arpSequence(expanded, 'random', rng);
      }
      var accent = opts.accentEvery && mod(i, opts.accentEvery) === 0 ? 1.15 : 1;
      added.push(makeNote(pitch, start + i * step, step * gate, vel * accent));
    }
    var base = opts.keepOriginal ? cloneNotes(notes) : others;
    return {
      notes: sortNotes(base.concat(added)),
      added: added.map(function (n) { return n.id; })
    };
  }
  // 和弦化：每個選取音加上和弦音（品質/轉位/聲位），原音保留為根音。
  function chordify(notes, ids, opts) {
    opts = opts || {};
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var out = cloneNotes(notes), added = [];
    (notes || []).forEach(function (n) {
      if (set && !set[n.id]) return;
      var pitches = chordPitches(n.pitch, opts.quality || 'maj',
        opts.inversion || 0, opts.voicing);
      pitches.forEach(function (p) {
        if (p === n.pitch) return;
        var c = makeNote(p, n.start, n.length,
          clampVel(n.velocity * num(opts.velocityScale, 0.85)));
        out.push(c);
        added.push(c.id);
      });
    });
    return { notes: sortNotes(out), added: added };
  }
  // 音階內和聲：每個音加上「上方/下方 N 級」的和聲音。
  function harmonize(notes, ids, opts) {
    opts = opts || {};
    var degrees = opts.degrees || [2]; // 三度 = +2 級
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var out = cloneNotes(notes), added = [];
    (notes || []).forEach(function (n) {
      if (set && !set[n.id]) return;
      degrees.forEach(function (d) {
        var p = diatonicShift(n.pitch, d, opts.root, opts.scaleId);
        if (p === n.pitch) return;
        var c = makeNote(p, n.start, n.length,
          clampVel(n.velocity * num(opts.velocityScale, 0.8)));
        out.push(c);
        added.push(c.id);
      });
    });
    return { notes: sortNotes(out), added: added };
  }
  // 平行八度/五度（半音位移和聲）。
  function parallelHarmony(notes, ids, semitones, velocityScale) {
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var out = cloneNotes(notes), added = [];
    (notes || []).forEach(function (n) {
      if (set && !set[n.id]) return;
      var c = makeNote(n.pitch + semitones, n.start, n.length,
        clampVel(n.velocity * num(velocityScale, 0.8)));
      out.push(c);
      added.push(c.id);
    });
    return { notes: sortNotes(out), added: added };
  }

  // ---------- 生成工具（貝斯線 / 旋律輪廓 / 裝飾音） ----------
  // 從和弦進行生成貝斯線。chords: [{start, length, root(音高或音級), quality}]
  // style: root | rootFifth | octave | walking | syncopated
  function generateBassline(chords, opts) {
    opts = opts || {};
    var style = opts.style || 'rootFifth';
    var octaveBase = num(opts.octaveBase, 36); // C2 附近
    var step = num(opts.stepBeats, 0.5);
    var velocity = num(opts.velocity, 105);
    var rng = makeRng(opts.seed);
    var notes = [];
    (chords || []).forEach(function (ch, ci) {
      var rootPc = pitchClass(ch.root);
      var root = octaveBase + mod(rootPc - pitchClass(octaveBase), 12);
      var def = CHORDS[ch.quality] || CHORDS.maj;
      var third = root + def.steps[1];
      var fifth = root + (def.steps[2] != null ? def.steps[2] : 7);
      var len = num(ch.length, 4);
      var next = (chords || [])[ci + 1];
      var nextRoot = next
        ? octaveBase + mod(pitchClass(next.root) - pitchClass(octaveBase), 12)
        : root;
      function push(pitch, start, length, vel) {
        notes.push(makeNote(clampPitch(pitch), ch.start + start,
          Math.max(0.05, length), vel || velocity));
      }
      if (style === 'root') {
        push(root, 0, len * 0.95);
      } else if (style === 'octave') {
        for (var t = 0; t < len - 1e-9; t += step) {
          push(mod(Math.round(t / step), 2) === 0 ? root : root + 12, t, step * 0.9);
        }
      } else if (style === 'walking') {
        var walkStep = num(opts.walkStep, 1);
        var beats = Math.floor(len / walkStep);
        for (var i = 0; i < beats; i++) {
          var p;
          if (i === 0) p = root;
          else if (i === beats - 1 && next) {
            // 趨近下一個根音的半音/全音鄰音
            p = nextRoot + (rng() < 0.5 ? -1 : 1);
            if (Math.abs(p - root) > 12) p = fifth;
          } else if (i === 1) p = third;
          else if (i === 2) p = fifth;
          else p = [root, third, fifth, root + 12][rngInt(rng, 0, 3)];
          push(p, i * walkStep, walkStep * 0.92, velocity - (i % 2) * 8);
        }
      } else if (style === 'syncopated') {
        var pattern = [0, 0.75, 1.5, 2.5, 3.25];
        pattern.forEach(function (off, i) {
          if (off < len) {
            push(i % 3 === 2 ? fifth : root, off,
              Math.min(0.7, len - off), velocity - (i % 2) * 10);
          }
        });
      } else { // rootFifth
        for (var t2 = 0; t2 < len - 1e-9; t2 += step * 2) {
          push(root, t2, step * 1.8);
          if (t2 + step * 2 <= len) push(fifth, t2 + step * 2 - step, step * 0.9, velocity - 10);
        }
        if (!notes.length || notes[notes.length - 1].start < ch.start) {
          push(root, 0, len * 0.9);
        }
      }
    });
    return sortNotes(notes);
  }
  // 從現有和弦音符萃取和弦進行（給 generateBassline 用）。
  function chordsFromNotes(notes, windowBeats) {
    return chordProgression(notes, windowBeats || 4)
      .filter(function (seg) { return seg.chord; })
      .map(function (seg) {
        return {
          start: seg.start, length: seg.end - seg.start,
          root: seg.chord.root, quality: seg.chord.quality
        };
      });
  }
  // 旋律輪廓：每個起始點取最高音，輸出 [{start, pitch, intervalFromPrev}]
  function melodyContour(notes) {
    var byStart = {};
    (notes || []).forEach(function (n) {
      var key = n.start.toFixed(6);
      if (!byStart[key] || n.pitch > byStart[key].pitch) byStart[key] = n;
    });
    var points = Object.keys(byStart).map(function (k) {
      return { start: byStart[k].start, pitch: byStart[k].pitch, id: byStart[k].id };
    }).sort(function (a, b) { return a.start - b.start; });
    points.forEach(function (pt, i) {
      pt.intervalFromPrev = i === 0 ? 0 : pt.pitch - points[i - 1].pitch;
      pt.direction = pt.intervalFromPrev > 0 ? '上行'
        : (pt.intervalFromPrev < 0 ? '下行' : '同音');
    });
    return points;
  }
  function contourString(notes) {
    return melodyContour(notes).map(function (pt, i) {
      if (i === 0) return '•';
      return pt.intervalFromPrev > 0 ? '↗' : (pt.intervalFromPrev < 0 ? '↘' : '→');
    }).join('');
  }
  // 平滑旋律：把大跳進（>maxLeap）往前一音方向拉近（音階內）。
  function smoothMelody(notes, ids, opts) {
    opts = opts || {};
    var maxLeap = num(opts.maxLeap, 7);
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var ordered = sortNotes((notes || []).filter(function (n) { return !set || set[n.id]; }));
    var adjusted = {};
    var prev = null;
    ordered.forEach(function (n) {
      var p = n.pitch;
      if (prev != null && Math.abs(p - prev) > maxLeap) {
        // 往 prev 方向移八度或夾到 maxLeap
        while (Math.abs(p - prev) > maxLeap && p - 12 >= 0 && p > prev) p -= 12;
        while (Math.abs(p - prev) > maxLeap && p + 12 <= 127 && p < prev) p += 12;
        if (Math.abs(p - prev) > maxLeap) p = prev + Math.sign(p - prev) * maxLeap;
        if (opts.snapToScale) p = snapPitchToScale(p, opts.root, opts.scaleId);
      }
      adjusted[n.id] = clampPitch(p);
      prev = adjusted[n.id];
    });
    return (notes || []).map(function (n) {
      var c = cloneNote(n);
      if (adjusted[n.id] != null) c.pitch = adjusted[n.id];
      return c;
    });
  }
  // 套用輪廓形狀：把選取音高重排成 arch/valley/ascending/descending/wave 形。
  function applyContourShape(notes, ids, shape) {
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var ordered = sortNotes((notes || []).filter(function (n) { return !set || set[n.id]; }));
    if (ordered.length < 2) return cloneNotes(notes);
    var pitches = ordered.map(function (n) { return n.pitch; })
      .sort(function (a, b) { return a - b; });
    var n = ordered.length, order = [];
    var i;
    if (shape === 'descending') {
      order = pitches.slice().reverse();
    } else if (shape === 'arch') {
      var asc = pitches.filter(function (_, idx) { return idx % 2 === 0; });
      var desc = pitches.filter(function (_, idx) { return idx % 2 === 1; }).reverse();
      order = asc.concat(desc).slice(0, n);
    } else if (shape === 'valley') {
      var d2 = pitches.filter(function (_, idx) { return idx % 2 === 0; }).reverse();
      var a2 = pitches.filter(function (_, idx) { return idx % 2 === 1; });
      order = d2.concat(a2).slice(0, n);
    } else if (shape === 'wave') {
      order = ordered.map(function (_, idx) {
        var t = idx / Math.max(1, n - 1);
        var rank = Math.round((0.5 - 0.5 * Math.cos(t * Math.PI * 4)) * (n - 1));
        return pitches[clamp(rank, 0, n - 1)];
      });
    } else { // ascending
      order = pitches;
    }
    var assign = {};
    ordered.forEach(function (note, idx) { assign[note.id] = order[idx]; });
    return (notes || []).map(function (note) {
      var c = cloneNote(note);
      if (assign[note.id] != null) c.pitch = assign[note.id];
      return c;
    });
  }
  // 模進（sequence）：複製選取片段並依半音/級數逐步移調重複。
  function sequenceRepeat(notes, ids, opts) {
    opts = opts || {};
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var targets = sortNotes((notes || []).filter(function (n) { return !set || set[n.id]; }));
    if (!targets.length) return { notes: cloneNotes(notes), added: [] };
    var start = Math.min.apply(null, targets.map(function (n) { return n.start; }));
    var end = Math.max.apply(null, targets.map(noteEnd));
    var span = num(opts.spanBeats, end - start);
    var repeats = Math.max(1, Math.round(num(opts.repeats, 2)));
    var out = cloneNotes(notes), added = [];
    for (var r = 1; r <= repeats; r++) {
      targets.forEach(function (n) {
        var c = cloneNote(n);
        c.id = nextId('n');
        c.start = n.start + span * r;
        c.pitch = opts.diatonic
          ? diatonicShift(n.pitch, num(opts.degrees, 1) * r, opts.root, opts.scaleId)
          : clampPitch(n.pitch + num(opts.semitones, 2) * r);
        out.push(c);
        added.push(c.id);
      });
    }
    return { notes: sortNotes(out), added: added };
  }
  // 裝飾音：trill（顫音）/ mordent（波音）/ grace（倚音）/ turn（迴音）。
  function ornament(notes, ids, kind, opts) {
    opts = opts || {};
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var out = [], added = [];
    (notes || []).forEach(function (n) {
      if (set && !set[n.id]) { out.push(cloneNote(n)); return; }
      var upper = opts.diatonic
        ? diatonicShift(n.pitch, 1, opts.root, opts.scaleId)
        : clampPitch(n.pitch + 2);
      var lower = opts.diatonic
        ? diatonicShift(n.pitch, -1, opts.root, opts.scaleId)
        : clampPitch(n.pitch - 2);
      function push(pitch, start, length, velScale) {
        var c = makeNote(pitch, start, Math.max(0.01, length),
          clampVel(n.velocity * (velScale || 0.9)));
        out.push(c);
        added.push(c.id);
        return c;
      }
      if (kind === 'trill') {
        var step = num(opts.stepBeats, 0.125);
        var count = Math.max(2, Math.floor(n.length / step));
        for (var i = 0; i < count; i++) {
          push(i % 2 === 0 ? n.pitch : upper, n.start + i * step,
            Math.min(step, noteEnd(n) - (n.start + i * step)), i === 0 ? 1 : 0.85);
        }
      } else if (kind === 'mordent') {
        var third = n.length / 3;
        push(n.pitch, n.start, third, 1);
        push(upper, n.start + third, third, 0.85);
        push(n.pitch, n.start + third * 2, third, 0.95);
      } else if (kind === 'grace') {
        var g = Math.min(0.125, n.length / 4);
        push(lower, Math.max(0, n.start - g), g, 0.7);
        var main = cloneNote(n); out.push(main);
      } else if (kind === 'turn') {
        var q = n.length / 4;
        push(upper, n.start, q, 0.9);
        push(n.pitch, n.start + q, q, 1);
        push(lower, n.start + q * 2, q, 0.85);
        push(n.pitch, n.start + q * 3, q, 0.95);
      } else {
        out.push(cloneNote(n));
      }
    });
    return { notes: sortNotes(out), added: added };
  }
  // 回聲：延遲複製並衰減力度（MIDI delay 效果的音符版）。
  function echoNotes(notes, ids, opts) {
    opts = opts || {};
    var delay = num(opts.delayBeats, 0.75);
    var repeats = Math.max(1, Math.round(num(opts.repeats, 3)));
    var decay = clamp(num(opts.decay, 0.6), 0.05, 0.95);
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var out = cloneNotes(notes), added = [];
    (notes || []).forEach(function (n) {
      if (set && !set[n.id]) return;
      for (var r = 1; r <= repeats; r++) {
        var vel = n.velocity * Math.pow(decay, r);
        if (vel < 5) break;
        var c = makeNote(n.pitch, n.start + delay * r, n.length, vel);
        out.push(c);
        added.push(c.id);
      }
    });
    return { notes: sortNotes(out), added: added };
  }
  // 填補空隙：在長音或休止處依音階插入經過音。
  function fillGaps(notes, ids, opts) {
    opts = opts || {};
    var maxGap = num(opts.maxGapBeats, 1);
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var ordered = sortNotes((notes || []).filter(function (n) { return !set || set[n.id]; }));
    var out = cloneNotes(notes), added = [];
    for (var i = 0; i < ordered.length - 1; i++) {
      var a = ordered[i], b = ordered[i + 1];
      var gapStart = noteEnd(a), gap = b.start - gapStart;
      if (gap <= 0.01 || gap > maxGap) continue;
      var steps = Math.max(1, Math.round(gap / num(opts.stepBeats, 0.25)));
      for (var s = 0; s < steps; s++) {
        var t = (s + 1) / (steps + 1);
        var pitch = Math.round(lerp(a.pitch, b.pitch, t));
        if (opts.snapToScale !== false) {
          pitch = snapPitchToScale(pitch, opts.root, opts.scaleId);
        }
        var c = makeNote(pitch, gapStart + gap * s / steps, gap / steps,
          clampVel(lerp(a.velocity, b.velocity, t) * 0.85));
        out.push(c);
        added.push(c.id);
      }
    }
    return { notes: sortNotes(out), added: added };
  }
  // 隨機旋律生成（音階內隨機漫步，種子可重現）。
  function generateMelody(opts) {
    opts = opts || {};
    var rng = makeRng(opts.seed);
    var startBeat = num(opts.startBeat, 0);
    var totalBeats = num(opts.lengthBeats, 16);
    var step = num(opts.stepBeats, 0.5);
    var density = clamp(num(opts.density, 0.85), 0, 1);
    var root = num(opts.root, 0);
    var center = num(opts.centerPitch, 72);
    var range = num(opts.range, 12);
    var pitch = snapPitchToScale(center, root, opts.scaleId);
    var notes = [];
    for (var t = 0; t < totalBeats - 1e-9; t += step) {
      if (rng() > density) continue;
      var leapRoll = rng();
      var degrees = leapRoll < 0.6 ? rngInt(rng, -2, 2)
        : (leapRoll < 0.9 ? rngInt(rng, -4, 4) : rngInt(rng, -7, 7));
      pitch = diatonicShift(pitch, degrees, root, opts.scaleId);
      // 拉回中心範圍，避免漂移太遠
      if (pitch > center + range) pitch = diatonicShift(pitch, -7, root, opts.scaleId);
      if (pitch < center - range) pitch = diatonicShift(pitch, 7, root, opts.scaleId);
      var lenSteps = rng() < 0.25 ? 2 : 1;
      notes.push(makeNote(pitch, startBeat + t, step * lenSteps * 0.92,
        rngInt(rng, 75, 115)));
      if (lenSteps === 2) t += step;
    }
    return notes;
  }
  // 鼓組型態生成（GM 鼓音高）：style 與小節數。
  var DRUM_MAP = {
    kick: 36, snare: 38, clap: 39, closedHat: 42, openHat: 46,
    lowTom: 45, midTom: 47, highTom: 50, crash: 49, ride: 51,
    rim: 37, shaker: 70
  };
  var DRUM_LABELS = {
    kick: '大鼓', snare: '小鼓', clap: '拍手', closedHat: '閉合踩鈸',
    openHat: '開放踩鈸', lowTom: '低音通鼓', midTom: '中音通鼓',
    highTom: '高音通鼓', crash: '碎音鈸', ride: '叮叮鈸', rim: '鼓邊', shaker: '沙鈴'
  };
  function drumPattern(style, bars, opts) {
    opts = opts || {};
    var bpb = num(opts.beatsPerBar, 4);
    var barCount = Math.max(1, Math.round(num(bars, 1)));
    var notes = [];
    function hit(drum, beat, vel) {
      notes.push(makeNote(DRUM_MAP[drum], beat, 0.1, vel || 100));
    }
    for (var bar = 0; bar < barCount; bar++) {
      var base = bar * bpb;
      if (style === 'fourFloor') {
        for (var b = 0; b < bpb; b++) hit('kick', base + b, 115);
        hit('snare', base + 1, 105); hit('snare', base + 3, 105);
        for (var h = 0; h < bpb * 2; h++) hit(h % 2 ? 'openHat' : 'closedHat', base + h * 0.5, 70);
      } else if (style === 'hiphop') {
        hit('kick', base, 118); hit('kick', base + 2.75, 110);
        hit('snare', base + 1, 108); hit('snare', base + 3, 108);
        for (var h2 = 0; h2 < bpb * 4; h2++) {
          hit('closedHat', base + h2 * 0.25, h2 % 4 === 0 ? 85 : 55);
        }
      } else if (style === 'rock') {
        hit('kick', base, 115); hit('kick', base + 2, 112);
        hit('snare', base + 1, 110); hit('snare', base + 3, 110);
        for (var h3 = 0; h3 < bpb * 2; h3++) hit('closedHat', base + h3 * 0.5, 75);
        if (bar === 0) hit('crash', base, 100);
      } else if (style === 'bossa') {
        hit('kick', base, 100); hit('kick', base + 1.5, 95);
        hit('kick', base + 2.5, 100); hit('rim', base + 0.75, 80);
        hit('rim', base + 2, 80); hit('rim', base + 3.5, 80);
        for (var h4 = 0; h4 < bpb * 2; h4++) hit('closedHat', base + h4 * 0.5, 60);
      } else if (style === 'trap') {
        hit('kick', base, 120); hit('kick', base + 1.75, 112); hit('kick', base + 3, 115);
        hit('clap', base + 2, 108);
        for (var h5 = 0; h5 < bpb * 4; h5++) {
          hit('closedHat', base + h5 * 0.25, 50 + (h5 % 3) * 12);
        }
        hit('openHat', base + 3.5, 80);
      } else { // basic
        hit('kick', base, 112); hit('kick', base + 2, 108);
        hit('snare', base + 1, 105); hit('snare', base + 3, 105);
        for (var h6 = 0; h6 < bpb; h6++) hit('closedHat', base + h6, 70);
      }
    }
    return sortNotes(notes);
  }

  // ---------- 幽靈音符 / 分析 ----------
  // 從其他軌道萃取幽靈音（對位參考）：回傳 [{pitch,start,length,trackId,trackName,color}]
  function ghostNotes(project, activeTrackId, opts) {
    opts = opts || {};
    var out = [];
    if (!project || !Array.isArray(project.tracks)) return out;
    project.tracks.forEach(function (track) {
      if (track.id === activeTrackId && !opts.includeActive) return;
      if (track.mute && !opts.includeMuted) return;
      (track.clips || []).forEach(function (clip) {
        if (clip.muted && !opts.includeMuted) return;
        var loops = Math.max(1, clip.loopCount || 1);
        for (var l = 0; l < loops; l++) {
          var offset = clip.startBeat + l * clip.lengthBeats;
          (clip.notes || []).forEach(function (n) {
            out.push({
              pitch: n.pitch,
              start: offset + n.start,
              length: n.length,
              velocity: n.velocity,
              trackId: track.id,
              trackName: track.name,
              clipId: clip.id,
              ghost: true
            });
          });
        }
      });
    });
    return sortNotes(out.map(function (g) {
      g.id = g.id || nextId('ghost');
      return g;
    }));
  }
  // 把幽靈音轉成相對 clip 內座標（減去 clip 起點）。
  function ghostNotesForClip(project, activeTrackId, clip) {
    return ghostNotes(project, activeTrackId).map(function (g) {
      var c = Object.assign({}, g);
      c.start = g.start - (clip ? clip.startBeat : 0);
      return c;
    }).filter(function (g) {
      return !clip || (g.start + g.length > 0 && g.start < clip.lengthBeats *
        Math.max(1, clip.loopCount || 1));
    });
  }
  function pitchHistogram(notes) {
    var hist = new Array(128).fill(0);
    (notes || []).forEach(function (n) { hist[clampPitch(n.pitch)]++; });
    return hist;
  }
  function pitchClassHistogram(notes) {
    var hist = new Array(12).fill(0);
    (notes || []).forEach(function (n) { hist[pitchClass(n.pitch)]++; });
    return hist.map(function (count, pc) {
      return { pc: pc, name: PITCH_NAMES[pc], count: count };
    });
  }
  function intervalHistogram(notes) {
    var contour = melodyContour(notes);
    var hist = {};
    contour.forEach(function (pt, i) {
      if (i === 0) return;
      var key = String(pt.intervalFromPrev);
      hist[key] = (hist[key] || 0) + 1;
    });
    return hist;
  }
  function noteStats(notes) {
    if (!notes || !notes.length) {
      return { count: 0, startBeat: 0, endBeat: 0, minPitch: null, maxPitch: null };
    }
    var start = Math.min.apply(null, notes.map(function (n) { return n.start; }));
    var end = Math.max.apply(null, notes.map(noteEnd));
    var pitches = notes.map(function (n) { return n.pitch; });
    var lengths = notes.map(function (n) { return n.length; });
    var span = Math.max(1e-9, end - start);
    return {
      count: notes.length,
      startBeat: start, endBeat: end, spanBeats: span,
      minPitch: Math.min.apply(null, pitches),
      maxPitch: Math.max.apply(null, pitches),
      pitchRange: Math.max.apply(null, pitches) - Math.min.apply(null, pitches),
      uniquePitches: Object.keys(pitches.reduce(function (acc, p) {
        acc[p] = true; return acc;
      }, {})).length,
      densityPerBeat: notes.length / span,
      meanLength: lengths.reduce(function (a, b) { return a + b; }, 0) / lengths.length,
      meanVelocity: velocityStats(notes).mean,
      mutedCount: notes.filter(function (n) { return n.muted; }).length,
      polyphony: maxPolyphony(notes)
    };
  }
  function maxPolyphony(notes) {
    var events = [];
    (notes || []).forEach(function (n) {
      events.push({ t: n.start, d: 1 });
      events.push({ t: noteEnd(n), d: -1 });
    });
    events.sort(function (a, b) { return a.t - b.t || a.d - b.d; });
    var cur = 0, max = 0;
    events.forEach(function (e) {
      cur += e.d;
      if (cur > max) max = cur;
    });
    return max;
  }
  // 估計調性：以音級直方圖對各大小調模板做相關，取最高分。
  function estimateKey(notes) {
    if (!notes || !notes.length) return null;
    var hist = pitchClassHistogram(notes).map(function (h) { return h.count; });
    // Krumhansl-Schmuckler 調性剖面
    var majorProfile = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
    var minorProfile = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
    function correlate(profile, root) {
      var sum = 0;
      for (var i = 0; i < 12; i++) sum += hist[mod(root + i, 12)] * profile[i];
      return sum;
    }
    var best = null;
    for (var root = 0; root < 12; root++) {
      [['major', majorProfile, '大調'], ['naturalMinor', minorProfile, '小調']]
        .forEach(function (entry) {
          var score = correlate(entry[1], root);
          if (!best || score > best.score) {
            best = {
              root: root, rootName: PITCH_NAMES[root], scaleId: entry[0],
              label: PITCH_NAMES[root] + ' ' + entry[2], score: score
            };
          }
        });
    }
    return best;
  }
  // 節奏分析：起始點的格線對齊率與切分程度（示意指標）。
  function rhythmAnalysis(notes, beatsPerBar) {
    var bpb = num(beatsPerBar, 4);
    if (!notes || !notes.length) return null;
    var onBeat = 0, onOffbeat = 0, syncopated = 0;
    notes.forEach(function (n) {
      var pos = mod(n.start, bpb);
      if (epsEq(mod(pos, 1), 0, 1e-6)) onBeat++;
      else if (epsEq(mod(pos, 0.5), 0, 1e-6)) onOffbeat++;
      else syncopated++;
    });
    return {
      total: notes.length,
      onBeatRatio: onBeat / notes.length,
      offbeatRatio: onOffbeat / notes.length,
      syncopationRatio: syncopated / notes.length,
      label: '示意分析'
    };
  }
  // 聲部進行檢查：平行五/八度、聲部交叉（簡化版，示意）。
  function voiceLeadingIssues(notes) {
    var issues = [];
    var byStart = {};
    (notes || []).forEach(function (n) {
      var key = n.start.toFixed(6);
      if (!byStart[key]) byStart[key] = [];
      byStart[key].push(n);
    });
    var starts = Object.keys(byStart).map(Number).sort(function (a, b) { return a - b; });
    for (var i = 0; i < starts.length - 1; i++) {
      var cur = byStart[starts[i].toFixed(6)].slice()
        .sort(function (a, b) { return a.pitch - b.pitch; });
      var nxt = byStart[starts[i + 1].toFixed(6)].slice()
        .sort(function (a, b) { return a.pitch - b.pitch; });
      var pairs = Math.min(cur.length, nxt.length);
      for (var a = 0; a < pairs; a++) {
        for (var b = a + 1; b < pairs; b++) {
          var int1 = mod(cur[b].pitch - cur[a].pitch, 12);
          var int2 = mod(nxt[b].pitch - nxt[a].pitch, 12);
          var movedA = nxt[a].pitch - cur[a].pitch;
          var movedB = nxt[b].pitch - cur[b].pitch;
          if (movedA !== 0 && Math.sign(movedA) === Math.sign(movedB)) {
            if (int1 === 7 && int2 === 7) {
              issues.push({ type: '平行五度', beat: starts[i + 1] });
            }
            if (int1 === 0 && int2 === 0 && cur[b].pitch !== cur[a].pitch) {
              issues.push({ type: '平行八度', beat: starts[i + 1] });
            }
          }
        }
      }
    }
    return issues;
  }

  // ---------- 剪貼簿 ----------
  function copyNotes(ed, notes, ids) {
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var targets = sortNotes((notes || []).filter(function (n) {
      return set ? set[n.id] : ed.selection[n.id];
    }));
    if (!targets.length) return null;
    var start = Math.min.apply(null, targets.map(function (n) { return n.start; }));
    var clip = {
      kind: 'pianoroll-notes',
      notes: targets.map(function (n) {
        var c = cloneNote(n);
        c.start = n.start - start; // 相對座標
        return c;
      }),
      lengthBeats: Math.max.apply(null, targets.map(noteEnd)) - start,
      copiedAtBeat: start
    };
    if (ed) ed.clipboard = clip;
    return clip;
  }
  function cutNotes(ed, notes, ids) {
    var clip = copyNotes(ed, notes, ids);
    var set = {};
    (ids || selectedIds(ed)).forEach(function (id) { set[id] = true; });
    var remaining = (notes || []).filter(function (n) { return !set[n.id]; });
    if (ed) clearSelection(ed);
    return { notes: remaining, clipboard: clip, removed: (notes || []).length - remaining.length };
  }
  // 貼上：atBeat 為貼上起點；mode=merge 疊加 / replace 先清掉範圍內音。
  function pasteNotes(ed, notes, clipboard, atBeat, opts) {
    opts = opts || {};
    var clip = clipboard || (ed && ed.clipboard);
    if (!clip || !clip.notes || !clip.notes.length) {
      return { notes: cloneNotes(notes), pasted: [] };
    }
    var base = cloneNotes(notes);
    if (opts.mode === 'replace') {
      var end = atBeat + clip.lengthBeats;
      base = base.filter(function (n) {
        return !(n.start >= atBeat && n.start < end);
      });
    }
    var pitchOffset = num(opts.pitchOffset, 0);
    var pasted = clip.notes.map(function (n) {
      var c = cloneNote(n);
      c.id = nextId('n');
      c.start = Math.max(0, atBeat + n.start);
      c.pitch = clampPitch(n.pitch + pitchOffset);
      return c;
    });
    var out = sortNotes(base.concat(pasted));
    if (ed && opts.selectPasted !== false) {
      selectOnly(ed, pasted.map(function (n) { return n.id; }));
    }
    return { notes: out, pasted: pasted.map(function (n) { return n.id; }) };
  }
  function duplicateSelection(ed, notes, offsetBeats) {
    var clip = copyNotes(ed, notes);
    if (!clip) return { notes: cloneNotes(notes), pasted: [] };
    var bounds = selectionBounds(ed, notes);
    var at = bounds.startBeat + num(offsetBeats, clip.lengthBeats);
    return pasteNotes(ed, notes, clip, at, {});
  }

  // ---------- 操作描述子與歷史（undo/redo） ----------
  // op = {label, before, after, apply(clip), revert(clip)}，以快照實作。
  function makeOp(label, beforeNotes, afterNotes) {
    var before = cloneNotes(beforeNotes);
    var after = cloneNotes(afterNotes);
    return {
      label: label || '編輯音符',
      before: before,
      after: after,
      apply: function (clip) { clip.notes = cloneNotes(after); return clip; },
      revert: function (clip) { clip.notes = cloneNotes(before); return clip; },
      changedCount: diffNotes(before, after).total
    };
  }
  function diffNotes(before, after) {
    var bMap = {}, aMap = {};
    (before || []).forEach(function (n) { bMap[n.id] = n; });
    (after || []).forEach(function (n) { aMap[n.id] = n; });
    var added = [], removed = [], modified = [];
    Object.keys(aMap).forEach(function (id) {
      if (!bMap[id]) added.push(id);
      else if (JSON.stringify(bMap[id]) !== JSON.stringify(aMap[id])) modified.push(id);
    });
    Object.keys(bMap).forEach(function (id) {
      if (!aMap[id]) removed.push(id);
    });
    return {
      added: added, removed: removed, modified: modified,
      total: added.length + removed.length + modified.length
    };
  }
  function createHistory(limit) {
    return { undoStack: [], redoStack: [], limit: limit || 100, transaction: null };
  }
  function historyPush(hist, op) {
    if (hist.transaction) {
      hist.transaction.ops.push(op);
      return op;
    }
    hist.undoStack.push(op);
    if (hist.undoStack.length > hist.limit) hist.undoStack.shift();
    hist.redoStack = [];
    return op;
  }
  function historyUndo(hist, clip) {
    var op = hist.undoStack.pop();
    if (!op) return null;
    op.revert(clip);
    hist.redoStack.push(op);
    return op;
  }
  function historyRedo(hist, clip) {
    var op = hist.redoStack.pop();
    if (!op) return null;
    op.apply(clip);
    hist.undoStack.push(op);
    return op;
  }
  function historyCanUndo(hist) { return hist.undoStack.length > 0; }
  function historyCanRedo(hist) { return hist.redoStack.length > 0; }
  function historyLabels(hist) {
    return {
      undo: hist.undoStack.map(function (op) { return op.label; }),
      redo: hist.redoStack.map(function (op) { return op.label; })
    };
  }
  // 交易：多個 op 合併成一個 undo 單位（例如一次拖曳）。
  function beginTransaction(hist, label, clip) {
    hist.transaction = { label: label || '編輯', ops: [], before: cloneNotes(clip.notes) };
  }
  function commitTransaction(hist, clip) {
    if (!hist.transaction) return null;
    var tx = hist.transaction;
    hist.transaction = null;
    if (!tx.ops.length && JSON.stringify(tx.before) === JSON.stringify(clip.notes)) {
      return null;
    }
    var op = makeOp(tx.label, tx.before, clip.notes);
    hist.undoStack.push(op);
    if (hist.undoStack.length > hist.limit) hist.undoStack.shift();
    hist.redoStack = [];
    return op;
  }
  function cancelTransaction(hist, clip) {
    if (!hist.transaction) return false;
    clip.notes = cloneNotes(hist.transaction.before);
    hist.transaction = null;
    return true;
  }
  // 便利包裝：執行變換函數並記錄 op。fn(notes)->newNotes 或 {notes}
  function performOp(hist, clip, label, fn) {
    var before = cloneNotes(clip.notes);
    var result = fn(cloneNotes(clip.notes));
    var after = Array.isArray(result) ? result : result.notes;
    clip.notes = cloneNotes(after);
    var op = makeOp(label, before, after);
    if (op.changedCount > 0) historyPush(hist, op);
    return { op: op, result: result };
  }

  // ---------- 拖曳工作階段（UI 事件 -> 純變換的狀態機） ----------
  // session.kind: move|resize-left|resize-right|marquee|draw|erase|velocity
  function beginDrag(ed, view, notes, x, y, opts) {
    opts = opts || {};
    var hit = hitTestNote(view, notes, x, y);
    var session = {
      startX: x, startY: y, curX: x, curY: y,
      startBeat: xToBeat(view, x), startPitch: yToPitch(view, y),
      originalNotes: cloneNotes(notes),
      kind: null, ids: [], moved: false, duplicate: !!opts.duplicate
    };
    if (ed.tool === 'draw') {
      session.kind = 'draw';
    } else if (ed.tool === 'erase') {
      session.kind = 'erase';
      session.erased = [];
    } else if (hit && ed.tool === 'select') {
      if (opts.additive) selectToggle(ed, hit.note.id);
      else if (!isSelected(ed, hit.note.id)) selectOnly(ed, [hit.note.id]);
      session.ids = selectedIds(ed);
      session.kind = hit.zone === 'left' ? 'resize-left'
        : (hit.zone === 'right' ? 'resize-right' : 'move');
      if (session.duplicate && session.kind === 'move') {
        var dup = duplicateAndMove(notes, session.ids, 0, 0, {});
        session.originalNotes = dup.notes;
        session.ids = dup.newIds;
        selectOnly(ed, dup.newIds);
      }
    } else {
      session.kind = 'marquee';
      session.additive = !!opts.additive;
      if (!opts.additive) clearSelection(ed);
    }
    return session;
  }
  // 回傳預覽 notes（不寫回 clip）；UI 在 pointerup 時以 endDrag 提交。
  function updateDrag(ed, view, session, x, y) {
    session.curX = x; session.curY = y;
    var dBeat = xToBeat(view, x) - session.startBeat;
    var dPitch = yToPitch(view, y) - session.startPitch;
    if (Math.abs(x - session.startX) > 2 || Math.abs(y - session.startY) > 2) {
      session.moved = true;
    }
    var grid = editorGridBeats(ed);
    switch (session.kind) {
      case 'move': {
        var r = dragMoveNotes(session.originalNotes, session.ids, dBeat, dPitch, {
          gridBeats: grid, swing: ed.swing,
          snapToScale: ed.snapToScale, root: ed.root, scaleId: ed.scaleId,
          clipLength: session.clipLength
        });
        session.preview = r.notes;
        session.appliedBeat = r.dBeat;
        session.appliedPitch = r.dPitch;
        return r.notes;
      }
      case 'resize-left':
      case 'resize-right': {
        var rr = dragResizeNotes(session.originalNotes, session.ids, dBeat,
          session.kind === 'resize-left' ? 'left' : 'right',
          { gridBeats: grid, swing: ed.swing, clipLength: session.clipLength });
        session.preview = rr.notes;
        return rr.notes;
      }
      case 'marquee': {
        var rect = rectFromDrag(session.startX, session.startY, x, y);
        var hits = marqueeSelect(view, session.originalNotes, rect, 'intersect');
        if (session.additive) selectAdd(ed, hits);
        else selectOnly(ed, hits);
        session.preview = session.originalNotes;
        return session.preview;
      }
      case 'draw': {
        var drawn = drawNoteDrag(ed, session.originalNotes,
          session.startBeat, xToBeat(view, x), session.startPitch);
        session.preview = drawn.notes;
        session.drawnIds = drawn.added;
        return drawn.notes;
      }
      case 'erase': {
        var erased = eraseAt(view, session.preview || session.originalNotes, x, y);
        if (erased.erased) session.erased.push(erased.erased);
        session.preview = erased.notes;
        return erased.notes;
      }
      default:
        return session.originalNotes;
    }
  }
  function endDrag(ed, session) {
    var labelMap = {
      move: '移動音符', 'resize-left': '調整音符開頭', 'resize-right': '調整音符長度',
      marquee: '框選音符', draw: '繪製音符', erase: '擦除音符'
    };
    return {
      notes: session.preview || session.originalNotes,
      label: labelMap[session.kind] || '編輯音符',
      changed: !!session.moved || session.kind === 'draw' || session.kind === 'erase',
      kind: session.kind
    };
  }
  function cancelDrag(session) {
    return { notes: session.originalNotes, changed: false };
  }
  // 力度通道拖曳工作階段。
  function beginVelocityDrag(view, notes, x, y) {
    var note = hitTestVelocity(view, notes, x);
    return {
      kind: 'velocity',
      noteId: note ? note.id : null,
      originalNotes: cloneNotes(notes),
      points: [{ beat: xToBeat(view, x), velocity: yToVelocity(view, y) }]
    };
  }
  function updateVelocityDrag(view, session, x, y, notes) {
    session.points.push({ beat: xToBeat(view, x), velocity: yToVelocity(view, y) });
    return paintVelocity(session.originalNotes, session.points);
  }

  // ---------- 步進輸入（step input） ----------
  function createStepInput(opts) {
    opts = opts || {};
    return {
      cursorBeat: num(opts.startBeat, 0),
      stepBeats: num(opts.stepBeats, 0.25),
      velocity: clampVel(num(opts.velocity, 100)),
      enabled: !!opts.enabled
    };
  }
  function stepInputNote(step, notes, pitch, lengthBeats) {
    var note = makeNote(pitch, step.cursorBeat,
      lengthBeats || step.stepBeats, step.velocity);
    step.cursorBeat += step.stepBeats;
    return { notes: sortNotes((notes || []).concat([note])), note: note };
  }
  function stepInputRest(step) {
    step.cursorBeat += step.stepBeats;
    return step.cursorBeat;
  }
  function stepInputBack(step) {
    step.cursorBeat = Math.max(0, step.cursorBeat - step.stepBeats);
    return step.cursorBeat;
  }
  function stepInputChord(step, notes, pitches, lengthBeats) {
    var added = pitches.map(function (p) {
      return makeNote(p, step.cursorBeat, lengthBeats || step.stepBeats, step.velocity);
    });
    step.cursorBeat += step.stepBeats;
    return { notes: sortNotes((notes || []).concat(added)), added: added };
  }

  // ---------- 播放排程輔助 ----------
  // 把 clip 內音符展開到絕對拍（含 loop 重複），供音訊排程器使用。
  function expandClipNotes(clip, fromBeat, toBeat) {
    var out = [];
    if (!clip) return out;
    var loops = Math.max(1, clip.loopCount || 1);
    for (var l = 0; l < loops; l++) {
      var offset = clip.startBeat + l * clip.lengthBeats;
      (clip.notes || []).forEach(function (n) {
        if (n.muted || clip.muted) return;
        var absStart = offset + n.start;
        var absEnd = absStart + n.length;
        if (fromBeat != null && absEnd <= fromBeat) return;
        if (toBeat != null && absStart >= toBeat) return;
        out.push({
          id: n.id, pitch: n.pitch, start: absStart, end: absEnd,
          length: n.length, velocity: n.velocity, loopIndex: l
        });
      });
    }
    return out.sort(function (a, b) { return a.start - b.start || a.pitch - b.pitch; });
  }
  // 某拍點正在發聲的音（給鍵盤高亮）。
  function soundingPitches(notes, beat) {
    var set = {};
    notesAtBeat(notes, beat).forEach(function (n) {
      if (!n.muted) set[n.pitch] = Math.max(set[n.pitch] || 0, n.velocity);
    });
    return Object.keys(set).map(function (p) {
      return { pitch: Number(p), velocity: set[p] };
    });
  }
  // 下一個音符起始（給「跳到下一個音」）。
  function nextNoteBeat(notes, beat) {
    var starts = (notes || []).map(function (n) { return n.start; })
      .filter(function (s) { return s > beat + 1e-9; })
      .sort(function (a, b) { return a - b; });
    return starts.length ? starts[0] : null;
  }
  function prevNoteBeat(notes, beat) {
    var starts = (notes || []).map(function (n) { return n.start; })
      .filter(function (s) { return s < beat - 1e-9; })
      .sort(function (a, b) { return b - a; });
    return starts.length ? starts[0] : null;
  }
  // 拍 -> 小節:拍:tick 字串（tick 以 480 PPQ 計）。
  function formatBeat(beat, beatsPerBar) {
    var bpb = num(beatsPerBar, 4);
    var bar = Math.floor(beat / bpb) + 1;
    var beatInBar = Math.floor(mod(beat, bpb)) + 1;
    var tick = Math.round(mod(beat, 1) * 480);
    return bar + ':' + beatInBar + ':' + String(tick).padStart(3, '0');
  }
  function parseBeat(text, beatsPerBar) {
    var bpb = num(beatsPerBar, 4);
    var parts = String(text || '').split(':').map(Number);
    if (parts.some(isNaN)) return null;
    if (parts.length === 1) return parts[0];
    var bar = parts[0] - 1, beat = (parts[1] || 1) - 1, tick = parts[2] || 0;
    return bar * bpb + beat + tick / 480;
  }
  // 音階級數標籤（1 2 3... 與唱名）。
  var DEGREE_LABELS = ['主音', '上主音', '中音', '下屬音', '屬音', '下中音', '導音'];
  function degreeLabel(pitch, root, scaleId) {
    var deg = scaleDegree(pitch, root, scaleId);
    if (deg < 0) return '音階外音';
    return '第 ' + (deg + 1) + ' 級' +
      (DEGREE_LABELS[deg] ? '（' + DEGREE_LABELS[deg] + '）' : '');
  }
  // 和弦印章：在 beat 處放一整個和弦（給 chord stamp 工具）。
  function chordStamp(notes, beat, rootPitch, opts) {
    opts = opts || {};
    var pitches = chordPitches(rootPitch, opts.quality || 'maj',
      opts.inversion || 0, opts.voicing);
    var added = pitches.map(function (p) {
      return makeNote(p, beat, num(opts.lengthBeats, 1), num(opts.velocity, 100));
    });
    return {
      notes: sortNotes((notes || []).concat(added)),
      added: added.map(function (n) { return n.id; })
    };
  }
  // 依調性產生常用和弦進行模板（I-V-vi-IV 等），回傳和弦陣列。
  var PROGRESSIONS = {
    pop: { label: '流行進行 I–V–vi–IV', degrees: [0, 4, 5, 3] },
    jazz251: { label: '爵士 ii–V–I', degrees: [1, 4, 0] },
    andalusian: { label: '安達魯西亞 i–VII–VI–V', degrees: [0, 6, 5, 4] },
    doowop: { label: '嘟哇 I–vi–IV–V', degrees: [0, 5, 3, 4] },
    minorPop: { label: '小調流行 i–VI–III–VII', degrees: [0, 5, 2, 6] },
    blues12: { label: '十二小節藍調', degrees: [0, 0, 0, 0, 3, 3, 0, 0, 4, 3, 0, 4] }
  };
  function progressionList() {
    return Object.keys(PROGRESSIONS).map(function (k) {
      return { id: k, label: PROGRESSIONS[k].label, degrees: PROGRESSIONS[k].degrees.slice() };
    });
  }
  // 在音階內依級數建三和弦（自動判斷品質）。
  function diatonicChord(root, scaleId, degree, baseOctavePitch) {
    var steps = scaleSteps(scaleId);
    var len = steps.length;
    function pitchAt(d) {
      var oct = Math.floor(d / len);
      return (baseOctavePitch || 60) + pitchClass(root) + oct * 12 + steps[mod(d, len)];
    }
    var pitches = [pitchAt(degree), pitchAt(degree + 2), pitchAt(degree + 4)];
    var detected = detectChord(pitches);
    return {
      degree: degree, pitches: pitches,
      quality: detected ? detected.quality : 'maj',
      symbol: detected ? detected.symbol : pitchName(pitches[0])
    };
  }
  function buildProgression(progressionId, root, scaleId, opts) {
    opts = opts || {};
    var prog = PROGRESSIONS[progressionId] || PROGRESSIONS.pop;
    var barBeats = num(opts.barBeats, 4);
    var notes = [], chords = [];
    prog.degrees.forEach(function (degree, i) {
      var chord = diatonicChord(root, scaleId, degree, opts.basePitch || 60);
      var start = num(opts.startBeat, 0) + i * barBeats;
      chords.push({
        start: start, length: barBeats,
        root: pitchClass(chord.pitches[0]), quality: chord.quality,
        symbol: chord.symbol, degree: degree
      });
      chord.pitches.forEach(function (p) {
        notes.push(makeNote(p, start, barBeats * 0.95, num(opts.velocity, 92)));
      });
    });
    return { notes: sortNotes(notes), chords: chords };
  }

  // ---------- Groove / 律動模板 ----------
  // 從音符萃取律動：每個格位平均時間偏移與力度。
  function extractGroove(notes, gridBeats) {
    var grid = num(gridBeats, 0.25);
    var slots = {};
    (notes || []).forEach(function (n) {
      var slot = mod(Math.round(n.start / grid), Math.round(4 / grid));
      var offset = n.start - Math.round(n.start / grid) * grid;
      if (!slots[slot]) slots[slot] = { offsets: [], velocities: [] };
      slots[slot].offsets.push(offset);
      slots[slot].velocities.push(n.velocity);
    });
    var groove = { gridBeats: grid, slots: {} };
    Object.keys(slots).forEach(function (slot) {
      var s = slots[slot];
      groove.slots[slot] = {
        offset: s.offsets.reduce(function (a, b) { return a + b; }, 0) / s.offsets.length,
        velocity: s.velocities.reduce(function (a, b) { return a + b; }, 0) / s.velocities.length
      };
    });
    return groove;
  }
  function applyGroove(notes, ids, groove, amount) {
    if (!groove) return cloneNotes(notes);
    var amt = clamp(num(amount, 1), 0, 1);
    var grid = groove.gridBeats;
    var slotsPerBar = Math.round(4 / grid);
    var set = ids ? {} : null;
    if (set) ids.forEach(function (id) { set[id] = true; });
    var out = (notes || []).map(function (n) {
      var c = cloneNote(n);
      if (set && !set[n.id]) return c;
      var slot = mod(Math.round(n.start / grid), slotsPerBar);
      var g = groove.slots[slot];
      if (g) {
        var quantized = Math.round(n.start / grid) * grid;
        c.start = Math.max(0, lerp(n.start, quantized + g.offset, amt));
        c.velocity = clampVel(lerp(n.velocity, g.velocity, amt * 0.7));
      }
      return c;
    });
    return sortNotes(out);
  }
  // 內建 swing 模板（百分比）。
  var SWING_PRESETS = [
    { id: 'straight', label: '直拍', swing: 0 },
    { id: 'light', label: '輕搖擺 54%', swing: 0.08 },
    { id: 'medium', label: '中搖擺 60%', swing: 0.2 },
    { id: 'heavy', label: '重搖擺 67%（三連音感）', swing: 0.34 },
    { id: 'shuffle', label: 'Shuffle 75%', swing: 0.5 }
  ];
  function swingPresets() {
    return SWING_PRESETS.map(function (p) {
      return { id: p.id, label: p.label, swing: p.swing };
    });
  }
  function applySwing(notes, ids, gridBeats, swing) {
    return quantize(notes, ids, {
      gridBeats: gridBeats || 0.5, strength: 1, target: 'start', swing: swing
    });
  }

  // ---------- 音符顏色（給 UI 上色建議） ----------
  function velocityColor(velocity) {
    var t = clampVel(velocity) / 127;
    // 冷藍 -> 綠 -> 黃 -> 紅
    var stops = [[64, 120, 255], [60, 200, 120], [245, 200, 60], [240, 80, 60]];
    var scaled = t * (stops.length - 1);
    var i = Math.min(stops.length - 2, Math.floor(scaled));
    var f = scaled - i;
    var rgb = stops[i].map(function (c, ch) {
      return Math.round(lerp(c, stops[i + 1][ch], f));
    });
    return 'rgb(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ')';
  }
  var PITCH_CLASS_COLORS = [
    '#e74c3c', '#e67e22', '#f1c40f', '#a3d653', '#2ecc71', '#1abc9c',
    '#3498db', '#5b6ee1', '#9b59b6', '#c86dd7', '#e91e63', '#ff6b81'
  ];
  function pitchClassColor(pitch) {
    return PITCH_CLASS_COLORS[pitchClass(pitch)];
  }
  function noteColor(note, mode, ed) {
    if (note.muted) return '#666666';
    if (mode === 'pitchClass') return pitchClassColor(note.pitch);
    if (mode === 'scale' && ed) {
      return isInScale(note.pitch, ed.root, ed.scaleId) ? '#4da3ff' : '#e05252';
    }
    return velocityColor(note.velocity);
  }

  // ---------- 尋找 / 取代 ----------
  function findNotes(notes, criteria) {
    criteria = criteria || {};
    return (notes || []).filter(function (n) {
      if (criteria.pitch != null && n.pitch !== criteria.pitch) return false;
      if (criteria.pitchClass != null && pitchClass(n.pitch) !== criteria.pitchClass) return false;
      if (criteria.minVelocity != null && n.velocity < criteria.minVelocity) return false;
      if (criteria.maxVelocity != null && n.velocity > criteria.maxVelocity) return false;
      if (criteria.minLength != null && n.length < criteria.minLength) return false;
      if (criteria.maxLength != null && n.length > criteria.maxLength) return false;
      if (criteria.muted != null && !!n.muted !== !!criteria.muted) return false;
      if (criteria.offGrid != null &&
        isOnGrid(n.start, criteria.offGrid) === true) return false;
      if (criteria.outOfScale &&
        isInScale(n.pitch, criteria.outOfScale.root, criteria.outOfScale.scaleId)) return false;
      return true;
    });
  }
  function replacePitch(notes, fromPitch, toPitch) {
    var count = 0;
    var out = (notes || []).map(function (n) {
      var c = cloneNote(n);
      if (n.pitch === fromPitch) { c.pitch = clampPitch(toPitch); count++; }
      return c;
    });
    return { notes: out, replaced: count };
  }

  // ---------- MIDI 事件清單互轉（tick 單位，供匯出層使用） ----------
  function notesToMidiEvents(notes, ppq) {
    var ticksPerBeat = num(ppq, 480);
    var events = [];
    (notes || []).forEach(function (n) {
      if (n.muted) return;
      events.push({
        tick: Math.round(n.start * ticksPerBeat), type: 'noteOn',
        pitch: n.pitch, velocity: n.velocity, channel: n.channel || 0
      });
      events.push({
        tick: Math.round(noteEnd(n) * ticksPerBeat), type: 'noteOff',
        pitch: n.pitch, velocity: 0, channel: n.channel || 0
      });
    });
    // 同 tick 時 noteOff 先於 noteOn，避免黏音
    return events.sort(function (a, b) {
      return a.tick - b.tick ||
        (a.type === b.type ? a.pitch - b.pitch : (a.type === 'noteOff' ? -1 : 1));
    });
  }
  function midiEventsToNotes(events, ppq) {
    var ticksPerBeat = num(ppq, 480);
    var open = {}; // pitch:channel -> [{tick, velocity}]
    var notes = [];
    (events || []).slice().sort(function (a, b) { return a.tick - b.tick; })
      .forEach(function (ev) {
        var key = ev.pitch + ':' + (ev.channel || 0);
        if (ev.type === 'noteOn' && ev.velocity > 0) {
          if (!open[key]) open[key] = [];
          open[key].push({ tick: ev.tick, velocity: ev.velocity });
        } else if (ev.type === 'noteOff' || (ev.type === 'noteOn' && ev.velocity === 0)) {
          var stack = open[key];
          if (stack && stack.length) {
            var started = stack.shift();
            notes.push(makeNote(ev.pitch, started.tick / ticksPerBeat,
              Math.max(0.01, (ev.tick - started.tick) / ticksPerBeat),
              started.velocity, { channel: ev.channel || 0 }));
          }
        }
      });
    return sortNotes(notes);
  }

  // ---------- 鍵盤快捷鍵對應（純資料 + 解析） ----------
  var SHORTCUTS = [
    { keys: 'b', action: 'tool-draw', label: '繪製工具' },
    { keys: 'v', action: 'tool-select', label: '選取工具' },
    { keys: 'e', action: 'tool-erase', label: '擦除工具' },
    { keys: 'q', action: 'quantize', label: '量化選取音' },
    { keys: 'ctrl+a', action: 'select-all', label: '全選' },
    { keys: 'ctrl+c', action: 'copy', label: '複製' },
    { keys: 'ctrl+x', action: 'cut', label: '剪下' },
    { keys: 'ctrl+v', action: 'paste', label: '貼上' },
    { keys: 'ctrl+d', action: 'duplicate', label: '複製選取片段' },
    { keys: 'ctrl+z', action: 'undo', label: '復原' },
    { keys: 'ctrl+shift+z', action: 'redo', label: '重做' },
    { keys: 'delete', action: 'delete', label: '刪除選取音' },
    { keys: 'arrowup', action: 'nudge-pitch-up', label: '音高 +1 半音' },
    { keys: 'arrowdown', action: 'nudge-pitch-down', label: '音高 -1 半音' },
    { keys: 'shift+arrowup', action: 'nudge-octave-up', label: '音高 +1 八度' },
    { keys: 'shift+arrowdown', action: 'nudge-octave-down', label: '音高 -1 八度' },
    { keys: 'arrowleft', action: 'nudge-left', label: '往左微調' },
    { keys: 'arrowright', action: 'nudge-right', label: '往右微調' },
    { keys: 'm', action: 'toggle-mute', label: '靜音切換' },
    { keys: 'g', action: 'toggle-snap', label: '吸附開關' },
    { keys: 'ctrl+g', action: 'glue', label: '黏合音符' },
    { keys: 'alt+arrowup', action: 'velocity-up', label: '力度 +5' },
    { keys: 'alt+arrowdown', action: 'velocity-down', label: '力度 -5' }
  ];
  function shortcutList() {
    return SHORTCUTS.map(function (s) {
      return { keys: s.keys, action: s.action, label: s.label };
    });
  }
  function resolveShortcut(eventLike) {
    if (!eventLike || !eventLike.key) return null;
    var parts = [];
    if (eventLike.ctrlKey || eventLike.metaKey) parts.push('ctrl');
    if (eventLike.altKey) parts.push('alt');
    if (eventLike.shiftKey && String(eventLike.key).length > 1) parts.push('shift');
    parts.push(String(eventLike.key).toLowerCase());
    var combo = parts.join('+');
    for (var i = 0; i < SHORTCUTS.length; i++) {
      if (SHORTCUTS[i].keys === combo) return SHORTCUTS[i].action;
    }
    return null;
  }
  // 執行快捷鍵動作（回傳 {notes, action, handled}，undo/redo 由呼叫端處理）。
  function applyShortcut(ed, notes, action, ctx) {
    ctx = ctx || {};
    var ids = selectedIds(ed);
    switch (action) {
      case 'tool-draw': setTool(ed, 'draw'); return { notes: notes, handled: true };
      case 'tool-select': setTool(ed, 'select'); return { notes: notes, handled: true };
      case 'tool-erase': setTool(ed, 'erase'); return { notes: notes, handled: true };
      case 'select-all': selectAll(ed, notes); return { notes: notes, handled: true };
      case 'copy': copyNotes(ed, notes); return { notes: notes, handled: true };
      case 'cut': return { notes: cutNotes(ed, notes).notes, handled: true };
      case 'paste':
        return { notes: pasteNotes(ed, notes, null, num(ctx.playheadBeat, 0)).notes, handled: true };
      case 'duplicate': return { notes: duplicateSelection(ed, notes).notes, handled: true };
      case 'delete': return { notes: deleteSelected(ed, notes).notes, handled: true };
      case 'quantize':
        return { notes: quantize(notes, ids, { gridBeats: editorGridBeats(ed) || 0.25 }), handled: true };
      case 'nudge-pitch-up': return { notes: transpose(notes, ids, 1), handled: true };
      case 'nudge-pitch-down': return { notes: transpose(notes, ids, -1), handled: true };
      case 'nudge-octave-up': return { notes: transpose(notes, ids, 12), handled: true };
      case 'nudge-octave-down': return { notes: transpose(notes, ids, -12), handled: true };
      case 'nudge-left':
        return { notes: nudgeNotes(notes, ids, -(editorGridBeats(ed) || 0.25), 0).notes, handled: true };
      case 'nudge-right':
        return { notes: nudgeNotes(notes, ids, editorGridBeats(ed) || 0.25, 0).notes, handled: true };
      case 'toggle-mute': return { notes: toggleMuteNotes(notes, ids), handled: true };
      case 'toggle-snap': ed.snapEnabled = !ed.snapEnabled; return { notes: notes, handled: true };
      case 'glue': return { notes: glueNotes(notes, ids).notes, handled: true };
      case 'velocity-up': return { notes: dragVelocity(notes, ids, 5, 'delta'), handled: true };
      case 'velocity-down': return { notes: dragVelocity(notes, ids, -5, 'delta'), handled: true };
      default: return { notes: notes, handled: false };
    }
  }

  // ---------- 公開 API ----------
  KOS.daw.pianoroll = {
    // 基礎
    clampPitch: clampPitch, clampVel: clampVel, makeRng: makeRng,
    makeNote: makeNote, cloneNote: cloneNote, cloneNotes: cloneNotes,
    noteEnd: noteEnd, sortNotes: sortNotes, sanitizeNotes: sanitizeNotes,
    nextId: nextId,
    // 音名/音階/和弦
    pitchClass: pitchClass, isBlackKey: isBlackKey, pitchName: pitchName,
    pitchToFreq: pitchToFreq, freqToPitch: freqToPitch, centsOff: centsOff,
    SCALES: SCALES, scaleList: scaleList, scaleSteps: scaleSteps,
    scalePitchClasses: scalePitchClasses, isInScale: isInScale,
    scaleDegree: scaleDegree, snapPitchToScale: snapPitchToScale,
    diatonicShift: diatonicShift, scaleNotesInRange: scaleNotesInRange,
    keyRows: keyRows, degreeLabel: degreeLabel,
    CHORDS: CHORDS, chordList: chordList, chordPitches: chordPitches,
    detectChord: detectChord, detectChordOfNotes: detectChordOfNotes,
    chordProgression: chordProgression, chordsFromNotes: chordsFromNotes,
    diatonicChord: diatonicChord, progressionList: progressionList,
    buildProgression: buildProgression,
    // 格線/吸附
    gridList: gridList, gridBeats: gridBeats, snapBeat: snapBeat,
    snapBeatFloor: snapBeatFloor, snapBeatCeil: snapBeatCeil,
    snapLength: snapLength, isOnGrid: isOnGrid, gridLines: gridLines,
    swingPresets: swingPresets, applySwing: applySwing,
    extractGroove: extractGroove, applyGroove: applyGroove,
    // 編輯器狀態/選取
    TOOLS: TOOLS, toolList: toolList, createEditor: createEditor,
    setTool: setTool, editorGridBeats: editorGridBeats,
    selectOnly: selectOnly, selectAdd: selectAdd, selectToggle: selectToggle,
    selectRemove: selectRemove, clearSelection: clearSelection,
    selectedIds: selectedIds, isSelected: isSelected,
    selectionCount: selectionCount, selectedNotes: selectedNotes,
    unselectedNotes: unselectedNotes, pruneSelection: pruneSelection,
    selectAll: selectAll, invertSelection: invertSelection,
    selectByPitch: selectByPitch, selectByPitchClass: selectByPitchClass,
    selectInBeatRange: selectInBeatRange, selectInPitchRange: selectInPitchRange,
    selectSamePitchAs: selectSamePitchAs, selectMuted: selectMuted,
    selectVelocityRange: selectVelocityRange, selectEveryNth: selectEveryNth,
    selectChordAt: selectChordAt, selectionBounds: selectionBounds,
    serializeEditor: serializeEditor, deserializeEditor: deserializeEditor,
    // 幾何
    createView: createView, beatToX: beatToX, xToBeat: xToBeat,
    pitchToY: pitchToY, yToPitch: yToPitch, yToPitchFloat: yToPitchFloat,
    visibleBeatRange: visibleBeatRange, visiblePitchRange: visiblePitchRange,
    noteRect: noteRect, isNoteVisible: isNoteVisible, visibleNotes: visibleNotes,
    zoomAt: zoomAt, zoomRows: zoomRows, scrollBy: scrollBy,
    scrollToBeat: scrollToBeat, centerOnPitch: centerOnPitch,
    centerOnNotes: centerOnNotes, fitNotes: fitNotes, fitBeatRange: fitBeatRange,
    velocityToY: velocityToY, yToVelocity: yToVelocity,
    velocityBarRect: velocityBarRect, rulerTicks: rulerTicks,
    foldedRows: foldedRows,
    // 命中測試
    hitTestNote: hitTestNote, noteAtPoint: noteAtPoint, notesAtBeat: notesAtBeat,
    notesStartingAt: notesStartingAt, hitTestVelocity: hitTestVelocity,
    marqueeSelect: marqueeSelect, rectFromDrag: rectFromDrag,
    pointInRect: pointInRect, cursorFor: cursorFor,
    // 繪製/擦除/試聽
    drawNote: drawNote, drawNoteDrag: drawNoteDrag, eraseNote: eraseNote,
    eraseAt: eraseAt, eraseAlongPath: eraseAlongPath,
    deleteSelected: deleteSelected, toggleMuteNotes: toggleMuteNotes,
    setMutedNotes: setMutedNotes, auditionAt: auditionAt,
    auditionChord: auditionChord, chordStamp: chordStamp,
    // 拖曳
    dragMoveNotes: dragMoveNotes, dragResizeNotes: dragResizeNotes,
    dragVelocity: dragVelocity, paintVelocity: paintVelocity,
    duplicateAndMove: duplicateAndMove, nudgeNotes: nudgeNotes,
    beginDrag: beginDrag, updateDrag: updateDrag, endDrag: endDrag,
    cancelDrag: cancelDrag, beginVelocityDrag: beginVelocityDrag,
    updateVelocityDrag: updateVelocityDrag,
    // 音符操作
    quantize: quantize, humanize: humanize, transpose: transpose,
    transposeDiatonic: transposeDiatonic, transposeOctave: transposeOctave,
    foldToRange: foldToRange, snapNotesToScale: snapNotesToScale,
    invert: invert, retrograde: retrograde, invertRetrograde: invertRetrograde,
    scaleDurations: scaleDurations, doubleTime: doubleTime, halfTime: halfTime,
    legato: legato, staccato: staccato, setNoteLength: setNoteLength,
    splitAtBeat: splitAtBeat, chopNotes: chopNotes, glueNotes: glueNotes,
    removeOverlaps: removeOverlaps, removeDuplicates: removeDuplicates,
    removeShortNotes: removeShortNotes, removeNotesInRange: removeNotesInRange,
    // 力度
    velocityCurveList: velocityCurveList, applyVelocityCurve: applyVelocityCurve,
    setVelocity: setVelocity, scaleVelocity: scaleVelocity,
    velocityRamp: velocityRamp, velocityCrescendo: velocityCrescendo,
    velocityRandom: velocityRandom, velocityAccentPattern: velocityAccentPattern,
    velocityCompress: velocityCompress, velocityNormalize: velocityNormalize,
    velocityByPitch: velocityByPitch, velocityStats: velocityStats,
    // 生成/變換
    strum: strum, arpPatternList: arpPatternList, arpSequence: arpSequence,
    arpeggiate: arpeggiate, chordify: chordify, harmonize: harmonize,
    parallelHarmony: parallelHarmony, generateBassline: generateBassline,
    melodyContour: melodyContour, contourString: contourString,
    smoothMelody: smoothMelody, applyContourShape: applyContourShape,
    sequenceRepeat: sequenceRepeat, ornament: ornament,
    echoNotes: echoNotes, fillGaps: fillGaps, generateMelody: generateMelody,
    DRUM_MAP: DRUM_MAP, DRUM_LABELS: DRUM_LABELS, drumPattern: drumPattern,
    // 分析/幽靈
    ghostNotes: ghostNotes, ghostNotesForClip: ghostNotesForClip,
    pitchHistogram: pitchHistogram, pitchClassHistogram: pitchClassHistogram,
    intervalHistogram: intervalHistogram, noteStats: noteStats,
    maxPolyphony: maxPolyphony, estimateKey: estimateKey,
    rhythmAnalysis: rhythmAnalysis, voiceLeadingIssues: voiceLeadingIssues,
    findNotes: findNotes, replacePitch: replacePitch,
    // 剪貼簿/歷史
    copyNotes: copyNotes, cutNotes: cutNotes, pasteNotes: pasteNotes,
    duplicateSelection: duplicateSelection,
    makeOp: makeOp, diffNotes: diffNotes, createHistory: createHistory,
    historyPush: historyPush, historyUndo: historyUndo, historyRedo: historyRedo,
    historyCanUndo: historyCanUndo, historyCanRedo: historyCanRedo,
    historyLabels: historyLabels, beginTransaction: beginTransaction,
    commitTransaction: commitTransaction, cancelTransaction: cancelTransaction,
    performOp: performOp,
    // 步進/播放/格式
    createStepInput: createStepInput, stepInputNote: stepInputNote,
    stepInputRest: stepInputRest, stepInputBack: stepInputBack,
    stepInputChord: stepInputChord, expandClipNotes: expandClipNotes,
    soundingPitches: soundingPitches, nextNoteBeat: nextNoteBeat,
    prevNoteBeat: prevNoteBeat, formatBeat: formatBeat, parseBeat: parseBeat,
    notesToMidiEvents: notesToMidiEvents, midiEventsToNotes: midiEventsToNotes,
    velocityColor: velocityColor, pitchClassColor: pitchClassColor,
    noteColor: noteColor,
    shortcutList: shortcutList, resolveShortcut: resolveShortcut,
    applyShortcut: applyShortcut
  };
})();
