// WhiskyBoss Everything — RPG 音訊系統 (site #1002)
// 樂理、種子作曲 (Markov 旋律/低音/琶音/鼓組)、WebAudio 播放引擎、合成音效。
// 純邏輯部分可在 Node vm 無 AudioContext 載入;音訊圖只在第一次使用者手勢
// 呼叫 (resume/startMusic/playSfx) 時才惰性建立,全程 try/catch 防護。
// 所有音高以 MIDI 編號表示 (69 = A4 = 440Hz),時間以秒為單位 (另附拍數)。
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var RPG = KOS.rpg = KOS.rpg || {};

  // ============================================================
  // 基礎工具
  // ============================================================
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function clampInt(v, lo, hi) { return Math.round(clamp(isNum(v) ? v : lo, lo, hi)); }
  function round3(v) { return Math.round(v * 1000) / 1000; }
  function round4(v) { return Math.round(v * 10000) / 10000; }
  function str(v, dflt) { return (typeof v === 'string' && v.length) ? v : (dflt || ''); }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function hasOwn(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
  function deepClone(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(deepClone);
    var out = {};
    for (var k in v) if (hasOwn(v, k)) out[k] = deepClone(v[k]);
    return out;
  }

  // ============================================================
  // 種子隨機:字串/數字種子 -> mulberry32,保證作曲可重現
  // ============================================================
  function hashSeed(seed) {
    var s = String(seed === undefined || seed === null ? 1 : seed);
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193);
      h2 = Math.imul(h2 + c, 0x85ebca6b) ^ (h2 >>> 13);
    }
    var h = (h1 ^ Math.imul(h2, 0xc2b2ae35)) >>> 0;
    return h === 0 ? 0x9e3779b9 : h;
  }
  function makeRng(seed) {
    var state = hashSeed(seed);
    function next() {
      state = (state + 0x6d2b79f5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    next.range = function (lo, hi) { return lo + next() * (hi - lo); };
    next.int = function (lo, hi) { return lo + Math.floor(next() * (hi - lo + 1)); };
    next.pick = function (list) { return list[Math.floor(next() * list.length)]; };
    next.chance = function (p) { return next() < p; };
    next.shuffle = function (list) {
      var out = list.slice();
      for (var i = out.length - 1; i > 0; i--) {
        var j = Math.floor(next() * (i + 1));
        var tmp = out[i]; out[i] = out[j]; out[j] = tmp;
      }
      return out;
    };
    // weights 與 items 等長;回傳抽中的 item
    next.weighted = function (items, weights) {
      var total = 0, i;
      for (i = 0; i < weights.length; i++) total += Math.max(0, weights[i]);
      if (total <= 0) return items[0];
      var r = next() * total;
      for (i = 0; i < items.length; i++) {
        r -= Math.max(0, weights[i]);
        if (r <= 0) return items[i];
      }
      return items[items.length - 1];
    };
    return next;
  }

  // ============================================================
  // 樂理基礎:音名、頻率、音程
  // ============================================================
  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var NOTE_NAMES_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  var NOTE_SOLFEGE = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];
  var NOTE_ZH = ['C 調', '升 C', 'D 調', '升 D', 'E 調', 'F 調', '升 F', 'G 調', '升 G', 'A 調', '升 A', 'B 調'];
  var INTERVAL_NAMES = ['完全一度', '小二度', '大二度', '小三度', '大三度', '完全四度',
    '增四度/減五度', '完全五度', '小六度', '大六度', '小七度', '大七度', '完全八度'];

  function pitchClass(midi) { return ((Math.round(midi) % 12) + 12) % 12; }
  function octaveOf(midi) { return Math.floor(Math.round(midi) / 12) - 1; }

  function noteToFreq(midi) {
    var m = clamp(isNum(midi) ? midi : 69, 0, 127);
    return 440 * Math.pow(2, (m - 69) / 12);
  }
  // 回傳 {midi,name,octave,cents,freq}:最接近的半音與偏差音分
  function freqToNote(freq) {
    var f = isNum(freq) && freq > 0 ? freq : 440;
    var exact = 69 + 12 * Math.log2(f / 440);
    var midi = clamp(Math.round(exact), 0, 127);
    return {
      midi: midi,
      name: NOTE_NAMES[pitchClass(midi)],
      octave: octaveOf(midi),
      cents: Math.round((exact - midi) * 100),
      freq: round3(noteToFreq(midi))
    };
  }
  function midiToName(midi, withOctave) {
    var m = clampInt(midi, 0, 127);
    var name = NOTE_NAMES[pitchClass(m)];
    return withOctave === false ? name : name + octaveOf(m);
  }
  function midiToSolfege(midi) {
    var m = clampInt(midi, 0, 127);
    return NOTE_SOLFEGE[pitchClass(m)] + octaveOf(m);
  }
  // 解析 "C#4" / "Db3" / "A" (預設八度 4);失敗回傳 null
  function nameToMidi(name) {
    if (typeof name !== 'string') return null;
    var match = /^\s*([A-Ga-g])([#b]?)(-?\d+)?\s*$/.exec(name);
    if (!match) return null;
    var base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[match[1].toUpperCase()];
    if (match[2] === '#') base += 1;
    if (match[2] === 'b') base -= 1;
    var octave = match[3] === undefined ? 4 : parseInt(match[3], 10);
    var midi = (octave + 1) * 12 + base;
    return (midi >= 0 && midi <= 127) ? midi : null;
  }
  function intervalName(semitones) {
    var s = Math.abs(Math.round(isNum(semitones) ? semitones : 0));
    if (s <= 12) return INTERVAL_NAMES[s];
    var oct = Math.floor(s / 12), rem = s % 12;
    return oct + ' 個八度又' + INTERVAL_NAMES[rem];
  }
  function transposeMidi(midi, semitones) {
    return clampInt((isNum(midi) ? midi : 60) + (isNum(semitones) ? semitones : 0), 0, 127);
  }

  // ============================================================
  // 音階
  // ============================================================
  var SCALES = {
    major:           [0, 2, 4, 5, 7, 9, 11],
    minor:           [0, 2, 3, 5, 7, 8, 10],
    dorian:          [0, 2, 3, 5, 7, 9, 10],
    phrygian:        [0, 1, 3, 5, 7, 8, 10],
    lydian:          [0, 2, 4, 6, 7, 9, 11],
    mixolydian:      [0, 2, 4, 5, 7, 9, 10],
    pentatonicMajor: [0, 2, 4, 7, 9],
    pentatonicMinor: [0, 3, 5, 7, 10],
    blues:           [0, 3, 5, 6, 7, 10],
    harmonicMinor:   [0, 2, 3, 5, 7, 8, 11],
    wholeTone:       [0, 2, 4, 6, 8, 10]
  };
  var SCALE_LABELS = {
    major: '大調', minor: '自然小調', dorian: '多利安調式', phrygian: '弗里吉安調式',
    lydian: '利地安調式', mixolydian: '混合利地安調式', pentatonicMajor: '大調五聲音階',
    pentatonicMinor: '小調五聲音階', blues: '藍調音階', harmonicMinor: '和聲小調',
    wholeTone: '全音音階'
  };
  function scaleOrDefault(scaleName) {
    return hasOwn(SCALES, scaleName) ? scaleName : 'major';
  }
  function scaleIntervals(scaleName) {
    return SCALES[scaleOrDefault(scaleName)].slice();
  }
  // rootMidi 起 octaves 個八度的音階音 (含最高主音);octaves 預設 1
  function scaleNotes(rootMidi, scaleName, octaves) {
    var root = clampInt(rootMidi, 0, 127);
    var intervals = SCALES[scaleOrDefault(scaleName)];
    var oct = clampInt(octaves === undefined ? 1 : octaves, 1, 6);
    var out = [];
    for (var o = 0; o < oct; o++) {
      for (var i = 0; i < intervals.length; i++) {
        var m = root + o * 12 + intervals[i];
        if (m <= 127) out.push(m);
      }
    }
    if (root + oct * 12 <= 127) out.push(root + oct * 12);
    return out;
  }
  // 音階索引 (0 = 主音,可負、可跨八度) -> MIDI
  function scaleIndexToMidi(rootMidi, scaleName, index) {
    var root = clampInt(rootMidi, 0, 127);
    var intervals = SCALES[scaleOrDefault(scaleName)];
    var len = intervals.length;
    var idx = Math.round(isNum(index) ? index : 0);
    var oct = Math.floor(idx / len);
    var deg = idx - oct * len;
    return clamp(root + oct * 12 + intervals[deg], 0, 127);
  }
  // 級數 (1 = 主音) -> MIDI;octaveShift 額外移八度
  function degreeToMidi(rootMidi, scaleName, degree, octaveShift) {
    var d = clampInt(degree, -35, 35);
    return scaleIndexToMidi(rootMidi, scaleName, d - 1) +
      12 * clampInt(octaveShift || 0, -3, 3);
  }
  function isInScale(midi, rootMidi, scaleName) {
    var intervals = SCALES[scaleOrDefault(scaleName)];
    var rel = pitchClass(Math.round(midi) - Math.round(rootMidi));
    return intervals.indexOf(rel) !== -1;
  }
  // 把任意音高吸附到最近的音階音;dir: 1 向上、-1 向下、0 最近
  function snapToScale(midi, rootMidi, scaleName, dir) {
    var m = clampInt(midi, 0, 127);
    if (isInScale(m, rootMidi, scaleName)) return m;
    var up = m, down = m, guard = 0;
    while (up < 127 && !isInScale(up, rootMidi, scaleName) && guard++ < 12) up++;
    guard = 0;
    while (down > 0 && !isInScale(down, rootMidi, scaleName) && guard++ < 12) down--;
    if (dir > 0) return up;
    if (dir < 0) return down;
    return (up - m) <= (m - down) ? up : down;
  }
  // 音高在音階中的索引 (相對 root 的最近索引);不在音階內回傳 null
  function scaleIndexOf(midi, rootMidi, scaleName) {
    var intervals = SCALES[scaleOrDefault(scaleName)];
    var rel = Math.round(midi) - Math.round(rootMidi);
    var oct = Math.floor(rel / 12);
    var pc = rel - oct * 12;
    var deg = intervals.indexOf(pc);
    if (deg === -1) return null;
    return oct * intervals.length + deg;
  }

  // ============================================================
  // 和弦
  // ============================================================
  var CHORD_TYPES = {
    major: [0, 4, 7],
    minor: [0, 3, 7],
    dim:   [0, 3, 6],
    aug:   [0, 4, 8],
    maj7:  [0, 4, 7, 11],
    min7:  [0, 3, 7, 10],
    dom7:  [0, 4, 7, 10],
    sus4:  [0, 5, 7],
    add9:  [0, 4, 7, 14]
  };
  var CHORD_LABELS = {
    major: '大三和弦', minor: '小三和弦', dim: '減三和弦', aug: '增三和弦',
    maj7: '大七和弦', min7: '小七和弦', dom7: '屬七和弦', sus4: '掛四和弦',
    add9: '加九和弦'
  };
  var CHORD_SUFFIX = {
    major: '', minor: 'm', dim: 'dim', aug: 'aug', maj7: 'maj7',
    min7: 'm7', dom7: '7', sus4: 'sus4', add9: 'add9'
  };
  function chordTypeOrDefault(type) {
    return hasOwn(CHORD_TYPES, type) ? type : 'major';
  }
  // rootMidi + type -> MIDI 陣列;inversion 轉位 (最低音依序移高八度)
  function chordNotes(rootMidi, type, inversion) {
    var root = clampInt(rootMidi, 0, 127);
    var intervals = CHORD_TYPES[chordTypeOrDefault(type)];
    var notes = intervals.map(function (iv) { return clamp(root + iv, 0, 127); });
    var inv = clampInt(inversion || 0, 0, notes.length - 1);
    for (var i = 0; i < inv; i++) {
      notes.push(clamp(notes.shift() + 12, 0, 127));
    }
    return notes;
  }
  function chordName(rootMidi, type) {
    var t = chordTypeOrDefault(type);
    return NOTE_NAMES[pitchClass(rootMidi)] + CHORD_SUFFIX[t];
  }
  function chordLabel(rootMidi, type) {
    var t = chordTypeOrDefault(type);
    return NOTE_NAMES[pitchClass(rootMidi)] + ' ' + CHORD_LABELS[t];
  }
  // 由音高集合反推和弦 (比對音高級集合);找不到回傳 null
  function identifyChord(midis) {
    var pcs = [];
    arr(midis).forEach(function (m) {
      var pc = pitchClass(m);
      if (pcs.indexOf(pc) === -1) pcs.push(pc);
    });
    if (pcs.length < 3) return null;
    var types = Object.keys(CHORD_TYPES);
    for (var r = 0; r < pcs.length; r++) {
      var rootPc = pcs[r];
      var rel = pcs.map(function (pc) { return pitchClass(pc - rootPc); })
        .sort(function (a, b) { return a - b; });
      for (var t = 0; t < types.length; t++) {
        var iv = CHORD_TYPES[types[t]].map(function (v) { return v % 12; })
          .sort(function (a, b) { return a - b; });
        if (iv.length !== rel.length) continue;
        var same = true;
        for (var i = 0; i < iv.length; i++) if (iv[i] !== rel[i]) same = false;
        if (same) {
          return { root: rootPc, type: types[t], name: chordName(rootPc, types[t]),
            label: chordLabel(rootPc, types[t]) };
        }
      }
    }
    return null;
  }
  // 依三度堆疊判斷音階某級數的自然和弦品質
  function degreeChordQuality(rootMidi, scaleName, degree) {
    var idx = clampInt(degree, 1, 35) - 1;
    var n0 = scaleIndexToMidi(rootMidi, scaleName, idx);
    var n1 = scaleIndexToMidi(rootMidi, scaleName, idx + 2);
    var n2 = scaleIndexToMidi(rootMidi, scaleName, idx + 4);
    var third = n1 - n0, fifth = n2 - n0;
    if (third === 4 && fifth === 7) return 'major';
    if (third === 3 && fifth === 7) return 'minor';
    if (third === 3 && fifth === 6) return 'dim';
    if (third === 4 && fifth === 8) return 'aug';
    // 五聲/藍調等非三度堆疊:依最接近的三度/五度分類
    if (third >= 4 && fifth >= 7) return 'major';
    if (third <= 3 && fifth <= 6) return 'dim';
    return 'minor';
  }
  var ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
  function romanForDegree(degree, quality) {
    var d = ((clampInt(degree, 1, 35) - 1) % 7);
    var base = ROMAN[d];
    if (quality === 'minor' || quality === 'dim' || quality === 'min7') {
      base = base.toLowerCase();
    }
    if (quality === 'dim') base += '°';
    if (quality === 'aug') base += '+';
    return base;
  }

  // ============================================================
  // 和弦進行:每種情緒一組代表進行 (1 起算的音階級數)
  // ============================================================
  var PROGRESSIONS = {
    town:    [1, 5, 6, 4],
    field:   [1, 6, 4, 5],
    dungeon: [1, 1, 6, 5],
    boss:    [1, 1, 6, 7],
    victory: [1, 4, 5, 1],
    sad:     [6, 4, 1, 5],
    menu:    [1, 6, 2, 5]
  };
  // 作曲時依種子抽選的變化進行 (第一組即代表進行)
  var PROGRESSION_VARIANTS = {
    town:    [[1, 5, 6, 4], [1, 4, 5, 1], [1, 6, 2, 5], [1, 4, 6, 5]],
    field:   [[1, 6, 4, 5], [1, 5, 6, 3], [6, 4, 1, 5], [1, 3, 4, 5]],
    dungeon: [[1, 1, 6, 5], [1, 2, 1, 7], [1, 6, 1, 5], [1, 1, 4, 3]],
    boss:    [[1, 1, 6, 7], [1, 7, 6, 7], [1, 1, 4, 5], [1, 6, 3, 7]],
    victory: [[1, 4, 5, 1], [1, 5, 4, 1], [4, 5, 1, 1], [1, 6, 4, 5]],
    sad:     [[6, 4, 1, 5], [1, 6, 4, 5], [2, 5, 1, 6], [6, 3, 4, 1]],
    menu:    [[1, 6, 2, 5], [1, 4, 6, 5], [6, 2, 5, 1], [1, 5, 4, 5]]
  };
  var PROGRESSION_LABELS = {
    town: '城鎮進行', field: '原野進行', dungeon: '地城進行', boss: '頭目進行',
    victory: '勝利進行', sad: '哀傷進行', menu: '選單進行'
  };
  // 級數陣列 (或情緒名稱) -> [{degree,root,type,notes,roman,name}]
  function progressionChords(rootMidi, scaleName, progression) {
    var root = clampInt(rootMidi, 0, 127);
    var scale = scaleOrDefault(scaleName);
    var degrees = progression;
    if (typeof progression === 'string') {
      degrees = PROGRESSIONS[progression] || PROGRESSIONS.town;
    }
    degrees = arr(degrees).length ? arr(degrees) : PROGRESSIONS.town;
    return degrees.map(function (degree) {
      var d = clampInt(degree, 1, 35);
      var chordRoot = degreeToMidi(root, scale, d);
      var type = degreeChordQuality(root, scale, d);
      // 三度堆疊的實際音 (保證落在音階內),而非固定音程套用
      var idx = d - 1;
      var notes = [0, 2, 4].map(function (step) {
        return scaleIndexToMidi(root, scale, idx + step);
      });
      return {
        degree: d,
        root: chordRoot,
        type: type,
        notes: notes,
        roman: romanForDegree(d, type),
        name: chordName(chordRoot, type)
      };
    });
  }

  // ============================================================
  // 情緒 (mood) 定義與場景對應
  // ============================================================
  var MOODS = {
    town: {
      label: '城鎮', tempo: 96, scales: ['major', 'lydian', 'pentatonicMajor'],
      rootBase: 60, rootOffsets: [0, -3, 2, 5, -5, 7],
      melodyDensity: 0.78, restProb: 0.16, leapProb: 0.18, arpDensity: 0.55,
      arpSteps: 8, drumIntensity: 0.35, melodyWave: 'triangle', bassWave: 'sine',
      padVel: 0.10, brightness: 3200, bassPatterns: ['rootFifth', 'rootHalf', 'walking'],
      arpPatterns: ['up', 'upDown', 'alberti']
    },
    field: {
      label: '原野', tempo: 112, scales: ['major', 'mixolydian', 'pentatonicMajor', 'dorian'],
      rootBase: 59, rootOffsets: [0, 2, -3, 4, 7, -5],
      melodyDensity: 0.85, restProb: 0.10, leapProb: 0.24, arpDensity: 0.65,
      arpSteps: 8, drumIntensity: 0.6, melodyWave: 'triangle', bassWave: 'triangle',
      padVel: 0.08, brightness: 3800, bassPatterns: ['walking', 'rootFifth', 'octaveBounce'],
      arpPatterns: ['upDown', 'up', 'randomWalk']
    },
    dungeon: {
      label: '地城', tempo: 72, scales: ['phrygian', 'harmonicMinor', 'minor'],
      rootBase: 55, rootOffsets: [0, -2, 3, 5, -4],
      melodyDensity: 0.5, restProb: 0.34, leapProb: 0.32, arpDensity: 0.35,
      arpSteps: 8, drumIntensity: 0.4, melodyWave: 'sine', bassWave: 'sine',
      padVel: 0.13, brightness: 1600, bassPatterns: ['pedal', 'rootHalf'],
      arpPatterns: ['down', 'randomWalk']
    },
    boss: {
      label: '頭目戰', tempo: 152, scales: ['harmonicMinor', 'minor', 'phrygian'],
      rootBase: 57, rootOffsets: [0, -2, 3, -4, 5],
      melodyDensity: 0.95, restProb: 0.04, leapProb: 0.3, arpDensity: 0.9,
      arpSteps: 16, drumIntensity: 1.0, melodyWave: 'sawtooth', bassWave: 'sawtooth',
      padVel: 0.07, brightness: 4600, bassPatterns: ['pedalFast', 'octaveBounce'],
      arpPatterns: ['up', 'down', 'upDown']
    },
    victory: {
      label: '勝利', tempo: 120, scales: ['major', 'pentatonicMajor'],
      rootBase: 60, rootOffsets: [0, 5, 7, -5],
      melodyDensity: 0.88, restProb: 0.06, leapProb: 0.38, arpDensity: 0.7,
      arpSteps: 8, drumIntensity: 0.75, melodyWave: 'square', bassWave: 'triangle',
      padVel: 0.1, brightness: 4200, bassPatterns: ['march', 'rootFifth'],
      arpPatterns: ['up', 'alberti']
    },
    sad: {
      label: '哀傷', tempo: 66, scales: ['minor', 'dorian', 'pentatonicMinor'],
      rootBase: 57, rootOffsets: [0, -3, 2, -5, 4],
      melodyDensity: 0.55, restProb: 0.28, leapProb: 0.14, arpDensity: 0.4,
      arpSteps: 8, drumIntensity: 0.15, melodyWave: 'sine', bassWave: 'sine',
      padVel: 0.12, brightness: 2000, bassPatterns: ['rootHalf', 'pedal'],
      arpPatterns: ['down', 'upDown']
    },
    menu: {
      label: '選單', tempo: 84, scales: ['major', 'pentatonicMajor', 'lydian'],
      rootBase: 60, rootOffsets: [0, -5, 2, 7, -3],
      melodyDensity: 0.62, restProb: 0.22, leapProb: 0.16, arpDensity: 0.5,
      arpSteps: 8, drumIntensity: 0.1, melodyWave: 'sine', bassWave: 'sine',
      padVel: 0.11, brightness: 2600, bassPatterns: ['rootHalf', 'rootFifth'],
      arpPatterns: ['alberti', 'upDown']
    }
  };
  var MOOD_LIST = Object.keys(MOODS);
  function moodOrDefault(mood) { return hasOwn(MOODS, mood) ? mood : 'town'; }
  function moodLabel(mood) { return MOODS[moodOrDefault(mood)].label; }
  function tempoForMood(mood) { return MOODS[moodOrDefault(mood)].tempo; }

  var ZONE_MOODS = {
    town: 'town', city: 'town', village: 'town', shop: 'town', inn: 'town',
    castle: 'town', harbor: 'town', market: 'town',
    field: 'field', forest: 'field', plain: 'field', desert: 'field',
    snow: 'field', beach: 'field', mountain: 'field', grassland: 'field',
    dungeon: 'dungeon', cave: 'dungeon', crypt: 'dungeon', ruins: 'dungeon',
    tower: 'dungeon', sewer: 'dungeon', mine: 'dungeon', temple: 'dungeon',
    menu: 'menu', title: 'menu', victory: 'victory', sad: 'sad',
    boss: 'boss', arena: 'boss'
  };
  // 場景 -> 情緒:頭目戰優先,其次戰鬥/夜晚修正,最後場景本身
  function moodForZone(zoneType, isNight, inCombat, isBoss) {
    if (isBoss) return 'boss';
    var zone = str(zoneType, 'field').toLowerCase();
    var base = ZONE_MOODS[zone] || 'field';
    if (inCombat) {
      if (base === 'dungeon') return 'dungeon';
      if (base === 'town' || base === 'menu') return 'field';
      return base === 'sad' ? 'field' : base;
    }
    if (isNight) {
      if (base === 'town') return 'menu';
      if (base === 'field') return 'sad';
    }
    return base;
  }

  // ============================================================
  // 種子作曲
  // 節奏模板:[起始步, 長度步],以每小節 8 步 (八分音符) 為格
  // ============================================================
  var RHYTHM_TEMPLATES = {
    calm: [
      [[0, 2], [2, 2], [4, 2], [6, 2]],
      [[0, 3], [3, 1], [4, 2], [6, 2]],
      [[0, 2], [2, 1], [3, 1], [4, 4]],
      [[0, 4], [4, 2], [6, 1], [7, 1]],
      [[0, 1], [1, 1], [2, 2], [4, 2], [6, 2]]
    ],
    lively: [
      [[0, 1], [1, 1], [2, 1], [3, 1], [4, 2], [6, 2]],
      [[0, 2], [2, 1], [3, 1], [4, 1], [5, 1], [6, 2]],
      [[0, 1], [1, 1], [2, 2], [4, 1], [5, 1], [6, 1], [7, 1]],
      [[0, 3], [3, 1], [4, 1], [5, 1], [6, 2]],
      [[0, 1], [2, 1], [3, 1], [4, 2], [6, 1], [7, 1]]
    ],
    sparse: [
      [[0, 4], [4, 4]],
      [[0, 3], [4, 2], [6, 2]],
      [[0, 2], [4, 3], [7, 1]],
      [[0, 6], [6, 2]],
      [[2, 2], [4, 4]]
    ],
    driving: [
      [[0, 1], [1, 1], [2, 1], [3, 1], [4, 1], [5, 1], [6, 1], [7, 1]],
      [[0, 2], [2, 1], [3, 1], [4, 2], [6, 1], [7, 1]],
      [[0, 1], [1, 1], [2, 2], [4, 1], [5, 1], [6, 2]],
      [[0, 1], [2, 1], [4, 1], [5, 1], [6, 1], [7, 1]]
    ]
  };
  function rhythmGroupForMood(mood) {
    if (mood === 'boss' || mood === 'victory') return 'driving';
    if (mood === 'dungeon' || mood === 'sad') return 'sparse';
    if (mood === 'field') return 'lively';
    return 'calm';
  }

  // Markov 式音高移動:以音階索引差為狀態,權重偏好級進
  var MELODY_DELTAS = [-4, -3, -2, -1, 0, 1, 2, 3, 4];
  function melodyDeltaWeights(cfg, directionBias) {
    return MELODY_DELTAS.map(function (d) {
      var ad = Math.abs(d);
      var w = ad === 0 ? 1.2 : ad === 1 ? 5 : ad === 2 ? 3.2 :
        ad === 3 ? 1.4 + cfg.leapProb * 4 : 0.5 + cfg.leapProb * 3;
      if (directionBias && d !== 0) {
        w *= (Math.sign(d) === directionBias) ? 1.9 : 0.55;
      }
      return w;
    });
  }
  // 在音階索引範圍內挑下一個旋律音,強拍偏好和弦音
  function nextMelodyIndex(rng, cfg, prevIndex, chordPcs, root, scale, strongBeat, loIdx, hiIdx, directionBias) {
    var weights = melodyDeltaWeights(cfg, directionBias || 0);
    for (var attempt = 0; attempt < 8; attempt++) {
      var delta = rng.weighted(MELODY_DELTAS, weights);
      var idx = prevIndex + delta;
      // 反射邊界,避免旋律黏在音域邊緣
      if (idx < loIdx) idx = loIdx + (loIdx - idx);
      if (idx > hiIdx) idx = hiIdx - (idx - hiIdx);
      idx = clamp(idx, loIdx, hiIdx);
      if (strongBeat && chordPcs.length) {
        var midi = scaleIndexToMidi(root, scale, idx);
        if (chordPcs.indexOf(pitchClass(midi)) === -1 && rng.chance(0.65)) {
          continue; // 強拍非和弦音多半重抽
        }
      }
      return idx;
    }
    return clamp(prevIndex, loIdx, hiIdx);
  }

  function makeNote(timeBeats, durBeats, midi, vel, secPerBeat) {
    return {
      time: round4(timeBeats * secPerBeat),
      dur: round4(durBeats * secPerBeat),
      beat: round4(timeBeats),
      durBeats: round4(durBeats),
      midi: clampInt(midi, 0, 127),
      vel: round3(clamp(vel, 0.05, 1))
    };
  }
  function normalizeToRange(midi, lo, hi) {
    var m = midi;
    while (m < lo) m += 12;
    while (m > hi) m -= 12;
    return clamp(m, lo, hi);
  }

  // 主作曲入口:同 seed+mood 必得完全相同曲目
  function composeTrack(opts) {
    opts = isObj(opts) ? opts : {};
    var mood = moodOrDefault(opts.mood);
    var cfg = MOODS[mood];
    var seed = opts.seed === undefined ? 1 : opts.seed;
    var bars = clampInt(opts.bars === undefined ? 8 : opts.bars, 1, 64);
    var tempo = clampInt(opts.tempo === undefined ? cfg.tempo : opts.tempo, 40, 220);
    var rng = makeRng(String(seed) + '|' + mood);
    var secPerBeat = 60 / tempo;
    var beatsPerBar = 4;

    var scale = rng.pick(cfg.scales);
    var root = cfg.rootBase + rng.pick(cfg.rootOffsets);
    var scaleLen = SCALES[scale].length;
    var progression = rng.pick(PROGRESSION_VARIANTS[mood]).slice();
    var chords = progressionChords(root, scale, progression);

    // 旋律音域:主音上方約一個八度為中心
    var centerIdx = scaleLen;
    var loIdx = centerIdx - 3;
    var hiIdx = centerIdx + scaleLen - 1;
    if (mood === 'dungeon' || mood === 'sad') { loIdx -= 2; hiIdx -= 2; centerIdx -= 2; }
    if (mood === 'victory') { hiIdx += 2; }
    // 硬性音域上限/下限,避免高音刺耳或低音糊成一團
    while (hiIdx > centerIdx && scaleIndexToMidi(root, scale, hiIdx) > 88) hiIdx--;
    while (loIdx < centerIdx && scaleIndexToMidi(root, scale, loIdx) < 53) loIdx++;

    var rhythmGroup = RHYTHM_TEMPLATES[rhythmGroupForMood(mood)];
    var bassPattern = rng.pick(cfg.bassPatterns);
    var arpPattern = rng.pick(cfg.arpPatterns);

    // ---- 動機 (motif):第一小節的節奏 + 音高輪廓,後續重複/變奏 ----
    var motifRhythm = rng.pick(rhythmGroup);
    var motifContour = [];
    (function buildMotif() {
      var idx = centerIdx + rng.int(-1, 2);
      var chordPcs = chords[0].notes.map(pitchClass);
      motifRhythm.forEach(function (slot, i) {
        if (i > 0) {
          idx = nextMelodyIndex(rng, cfg, idx, chordPcs, root, scale,
            slot[0] % 4 === 0, loIdx, hiIdx, mood === 'victory' ? 1 : 0);
        }
        motifContour.push(idx - centerIdx);
      });
    })();

    var melody = [], bass = [], arp = [], drums = [], pads = [];
    var prevMelodyIdx = centerIdx + (motifContour[0] || 0);

    for (var bar = 0; bar < bars; bar++) {
      var chord = chords[bar % chords.length];
      var chordPcs = chord.notes.map(pitchClass);
      var barBeat = bar * beatsPerBar;
      var isLastBar = bar === bars - 1;
      var phrasePos = bar % 4; // 0 起句 1 重複 2 變奏 3 答句

      // ---------- 旋律 ----------
      var rhythm, contourMode;
      if (bar === 0 || phrasePos === 1) {
        rhythm = motifRhythm; contourMode = 'motif';
      } else if (phrasePos === 2) {
        rhythm = rng.chance(0.5) ? motifRhythm : rng.pick(rhythmGroup);
        contourMode = 'variation';
      } else {
        rhythm = rng.pick(rhythmGroup); contourMode = 'answer';
      }
      if (isLastBar && bars > 1) contourMode = 'ending';

      var variationShift = contourMode === 'variation' ? rng.pick([-2, -1, 1, 2]) : 0;
      var directionBias = 0;
      if (mood === 'victory') directionBias = 1;
      if (mood === 'sad' || contourMode === 'answer') directionBias = -1;

      rhythm.forEach(function (slot, i) {
        var step = slot[0], lenSteps = slot[1];
        var beatInBar = step / 2;
        var strong = step % 4 === 0;
        // 動機原樣重複時不隨機休止,讓聽者能辨認主題
        if (contourMode !== 'motif') {
          if (i > 0 && rng.chance(cfg.restProb * (strong ? 0.35 : 1))) return;
          if (rng.chance(1 - cfg.melodyDensity) && !strong && i > 0) return;
        }
        var idx;
        if ((contourMode === 'motif' || contourMode === 'variation') &&
            i < motifContour.length) {
          idx = centerIdx + motifContour[i] + variationShift;
          // 變奏:偶爾把某音改成鄰音裝飾
          if (contourMode === 'variation' && rng.chance(0.25)) {
            idx += rng.pick([-1, 1]);
          }
          idx = clamp(idx, loIdx, hiIdx);
          // 強拍吸附到和弦音 (移最近的音階步)
          if (strong && chordPcs.indexOf(pitchClass(scaleIndexToMidi(root, scale, idx))) === -1) {
            var up = idx, down = idx, guard = 0;
            while (guard++ < 4 &&
                chordPcs.indexOf(pitchClass(scaleIndexToMidi(root, scale, up))) === -1) up++;
            guard = 0;
            while (guard++ < 4 &&
                chordPcs.indexOf(pitchClass(scaleIndexToMidi(root, scale, down))) === -1) down--;
            idx = (up - idx) <= (idx - down) ? clamp(up, loIdx, hiIdx) : clamp(down, loIdx, hiIdx);
          }
        } else {
          idx = nextMelodyIndex(rng, cfg, prevMelodyIdx, chordPcs, root, scale,
            strong, loIdx, hiIdx, directionBias);
        }
        var durBeats = lenSteps / 2;
        if (contourMode === 'ending' && i === rhythm.length - 1) {
          idx = centerIdx; // 結尾落在主音
          durBeats = Math.max(durBeats, beatsPerBar - beatInBar);
        }
        var vel = (strong ? 0.88 : 0.72) + rng.range(-0.06, 0.08);
        if (mood === 'boss') vel += 0.08;
        if (mood === 'dungeon' || mood === 'sad') vel -= 0.12;
        melody.push(makeNote(barBeat + beatInBar, durBeats * 0.92,
          scaleIndexToMidi(root, scale, idx), vel, secPerBeat));
        prevMelodyIdx = idx;
      });

      // ---------- 低音 ----------
      var bassRoot = normalizeToRange(chord.root - 12, 36, 50);
      var bassFifth = normalizeToRange(chord.root + 7 - 12, 36, 52);
      var nextChord = chords[(bar + 1) % chords.length];
      var bassSlots = bassPatternSlots(bassPattern, rng, mood);
      bassSlots.forEach(function (slot) {
        var midi;
        switch (slot.kind) {
          case 'fifth': midi = bassFifth; break;
          case 'octave': midi = normalizeToRange(bassRoot + 12, 38, 55); break;
          case 'third': midi = normalizeToRange(chord.notes[1] - 12, 36, 52); break;
          case 'approach':
            midi = normalizeToRange(nextChord.root - 12 - 1, 36, 50);
            midi = snapToScale(midi, root, scale, 1);
            break;
          case 'walk':
            midi = normalizeToRange(
              scaleIndexToMidi(root, scale, (chord.degree - 1) + slot.step) - 12, 36, 52);
            break;
          default: midi = bassRoot;
        }
        bass.push(makeNote(barBeat + slot.beat, slot.dur * 0.9, midi,
          slot.vel + rng.range(-0.04, 0.04), secPerBeat));
      });

      // ---------- 琶音 ----------
      var arpNotes = chord.notes.map(function (m) {
        return normalizeToRange(m + 12, root + 7, root + 24);
      });
      arpNotes.push(normalizeToRange(chord.root + 24, root + 12, root + 26));
      var arpSequence = arpPatternSequence(arpPattern, arpNotes.length, cfg.arpSteps, rng);
      var arpStepBeats = beatsPerBar / cfg.arpSteps;
      for (var a = 0; a < cfg.arpSteps; a++) {
        if (rng.chance(1 - cfg.arpDensity) && a % 4 !== 0) continue;
        var arpMidi = arpNotes[arpSequence[a % arpSequence.length] % arpNotes.length];
        arp.push(makeNote(barBeat + a * arpStepBeats, arpStepBeats * 0.85, arpMidi,
          (a % 4 === 0 ? 0.5 : 0.38) + rng.range(-0.04, 0.05), secPerBeat));
      }

      // ---------- 和聲墊 (pad) ----------
      pads.push({
        time: round4(barBeat * secPerBeat),
        dur: round4(beatsPerBar * secPerBeat),
        beat: barBeat,
        durBeats: beatsPerBar,
        midis: chord.notes.map(function (m) { return normalizeToRange(m, root - 5, root + 12); }),
        vel: round3(cfg.padVel)
      });

      // ---------- 鼓組 ----------
      composeBarDrums(rng, mood, cfg, bar, bars, barBeat, secPerBeat, drums);
    }

    var byTime = function (x, y) { return x.time - y.time; };
    melody.sort(byTime); bass.sort(byTime); arp.sort(byTime); drums.sort(byTime);

    return {
      seed: seed,
      mood: mood,
      moodLabel: cfg.label,
      tempo: tempo,
      root: root,
      rootName: midiToName(root, false),
      scale: scale,
      scaleLabel: SCALE_LABELS[scale],
      progression: progression,
      progressionRoman: chords.map(function (c) { return c.roman; }),
      bars: bars,
      beatsPerBar: beatsPerBar,
      melody: melody,
      bass: bass,
      arp: arp,
      pads: pads,
      drums: drums,
      melodyWave: cfg.melodyWave,
      bassWave: cfg.bassWave,
      brightness: cfg.brightness,
      durationSec: round4(bars * beatsPerBar * secPerBeat)
    };
  }

  // 低音型態:[{beat,dur,kind,vel}] kind 決定音高來源
  function bassPatternSlots(pattern, rng, mood) {
    var slots = [];
    function add(beat, dur, kind, vel) {
      slots.push({ beat: beat, dur: dur, kind: kind, vel: vel });
    }
    switch (pattern) {
      case 'rootHalf':
        add(0, 1.8, 'root', 0.85); add(2, 1.8, 'root', 0.78);
        break;
      case 'rootFifth':
        add(0, 0.9, 'root', 0.88); add(1, 0.9, 'fifth', 0.72);
        add(2, 0.9, 'root', 0.84); add(3, 0.9, rng.chance(0.4) ? 'approach' : 'fifth', 0.74);
        break;
      case 'octaveBounce':
        for (var i = 0; i < 8; i++) {
          add(i * 0.5, 0.45, i % 2 === 0 ? 'root' : 'octave', i % 2 === 0 ? 0.86 : 0.66);
        }
        break;
      case 'walking':
        add(0, 0.95, 'root', 0.88);
        slots.push({ beat: 1, dur: 0.95, kind: 'walk', step: 2, vel: 0.74 });
        slots.push({ beat: 2, dur: 0.95, kind: 'walk', step: 4, vel: 0.8 });
        add(3, 0.95, rng.chance(0.6) ? 'approach' : 'fifth', 0.76);
        break;
      case 'pedal':
        add(0, 3.6, 'root', 0.82);
        if (rng.chance(0.5)) add(2.5, 0.5, 'fifth', 0.55);
        break;
      case 'pedalFast':
        for (var j = 0; j < 16; j++) {
          add(j * 0.25, 0.22, j % 8 === 6 ? 'fifth' : 'root', j % 4 === 0 ? 0.92 : 0.7);
        }
        break;
      case 'march':
        add(0, 0.9, 'root', 0.9); add(1, 0.9, 'root', 0.78);
        add(2, 0.9, 'fifth', 0.84); add(3, 0.9, 'fifth', 0.78);
        break;
      default:
        add(0, 1.8, 'root', 0.85); add(2, 1.8, 'fifth', 0.78);
    }
    if (mood === 'dungeon' || mood === 'sad') {
      slots.forEach(function (s) { s.vel *= 0.85; });
    }
    return slots;
  }

  // 琶音音序:回傳和弦音索引序列
  function arpPatternSequence(pattern, noteCount, steps, rng) {
    var seq = [], i;
    var up = [];
    for (i = 0; i < noteCount; i++) up.push(i);
    switch (pattern) {
      case 'down':
        seq = up.slice().reverse();
        break;
      case 'upDown':
        seq = up.concat(up.slice(1, -1).reverse());
        break;
      case 'alberti':
        seq = noteCount >= 3 ? [0, 2, 1, 2] : up.slice();
        break;
      case 'randomWalk': {
        var pos = rng.int(0, noteCount - 1);
        for (i = 0; i < steps; i++) {
          seq.push(pos);
          pos = clamp(pos + rng.pick([-2, -1, -1, 1, 1, 2]), 0, noteCount - 1);
        }
        break;
      }
      default:
        seq = up;
    }
    return seq.length ? seq : [0];
  }

  // 鼓組型態 (16 步格):每種情緒數種變化,最後一小節加過門
  var DRUM_PATTERNS = {
    town: [
      { kick: [0, 8], snare: [], hat: [4, 12], tom: [] },
      { kick: [0], snare: [], hat: [2, 6, 10, 14], tom: [] }
    ],
    field: [
      { kick: [0, 8, 10], snare: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14], tom: [] },
      { kick: [0, 6, 8], snare: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14], tom: [] },
      { kick: [0, 8], snare: [4, 12, 15], hat: [2, 6, 10, 14], tom: [] }
    ],
    dungeon: [
      { kick: [0, 10], snare: [], hat: [], tom: [14] },
      { kick: [0], snare: [], hat: [8], tom: [6, 14] }
    ],
    boss: [
      { kick: [0, 3, 6, 8, 11, 14], snare: [4, 12],
        hat: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], tom: [] },
      { kick: [0, 6, 8, 14], snare: [4, 12, 15],
        hat: [0, 2, 4, 6, 8, 10, 12, 14], tom: [10] },
      { kick: [0, 2, 8, 10], snare: [4, 12],
        hat: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], tom: [] }
    ],
    victory: [
      { kick: [0, 8], snare: [4, 12, 14], hat: [0, 2, 4, 6, 8, 10, 12, 14], tom: [] },
      { kick: [0, 4, 8, 12], snare: [2, 6, 10, 14], hat: [0, 4, 8, 12], tom: [] }
    ],
    sad: [
      { kick: [0], snare: [], hat: [], tom: [] },
      { kick: [], snare: [], hat: [8], tom: [] }
    ],
    menu: [
      { kick: [], snare: [], hat: [4, 12], tom: [] },
      { kick: [0], snare: [], hat: [], tom: [] }
    ]
  };
  function composeBarDrums(rng, mood, cfg, bar, totalBars, barBeat, secPerBeat, out) {
    var patterns = DRUM_PATTERNS[mood] || DRUM_PATTERNS.field;
    // 型態以 2 小節為單位切換,避免每小節亂跳
    var pattern = patterns[Math.floor(bar / 2) % patterns.length];
    var isLastBar = bar === totalBars - 1;
    var types = ['kick', 'snare', 'hat', 'tom'];
    types.forEach(function (type) {
      arr(pattern[type]).forEach(function (step) {
        var accent = step % 4 === 0;
        var baseVel = type === 'hat' ? (accent ? 0.42 : 0.3) :
          type === 'kick' ? 0.95 : type === 'snare' ? 0.85 : 0.7;
        out.push({
          time: round4((barBeat + step / 4) * secPerBeat),
          beat: round4(barBeat + step / 4),
          type: type,
          vel: round3(clamp(baseVel * (0.55 + cfg.drumIntensity * 0.55) +
            rng.range(-0.04, 0.04), 0.05, 1))
        });
      });
    });
    // 過門:每 4 小節末或最後一小節,通鼓下行
    if ((bar % 4 === 3 || isLastBar) && cfg.drumIntensity >= 0.4 && totalBars > 1) {
      [12, 13, 14, 15].forEach(function (step, i) {
        out.push({
          time: round4((barBeat + step / 4) * secPerBeat),
          beat: round4(barBeat + step / 4),
          type: 'tom',
          vel: round3(0.55 + i * 0.12)
        });
      });
    }
    if (isLastBar && mood === 'victory') {
      out.push({ time: round4(barBeat * secPerBeat), beat: barBeat, type: 'kick', vel: 1 });
      out.push({ time: round4(barBeat * secPerBeat), beat: barBeat, type: 'snare', vel: 0.95 });
    }
  }

  // 曲目分析與移調 (純函數,供 UI 顯示與測試)
  function analyzeTrack(track) {
    if (!isObj(track)) return null;
    function laneStats(notes) {
      var list = arr(notes);
      if (!list.length) return { count: 0, minMidi: null, maxMidi: null, avgVel: 0 };
      var min = 127, max = 0, velSum = 0;
      list.forEach(function (n) {
        if (isNum(n.midi)) { min = Math.min(min, n.midi); max = Math.max(max, n.midi); }
        velSum += isNum(n.vel) ? n.vel : 0;
      });
      return { count: list.length, minMidi: min, maxMidi: max,
        avgVel: round3(velSum / list.length) };
    }
    var drumCounts = { kick: 0, snare: 0, hat: 0, tom: 0 };
    arr(track.drums).forEach(function (d) {
      if (hasOwn(drumCounts, d.type)) drumCounts[d.type]++;
    });
    var melodyInScale = arr(track.melody).every(function (n) {
      return isInScale(n.midi, track.root, track.scale);
    });
    return {
      mood: track.mood, moodLabel: moodLabel(track.mood),
      tempo: track.tempo, rootName: track.rootName,
      scaleLabel: SCALE_LABELS[scaleOrDefault(track.scale)],
      bars: track.bars, durationSec: track.durationSec,
      melody: laneStats(track.melody), bass: laneStats(track.bass),
      arp: laneStats(track.arp), drums: drumCounts,
      drumTotal: arr(track.drums).length, melodyInScale: melodyInScale
    };
  }
  function transposeTrack(track, semitones) {
    if (!isObj(track)) return null;
    var shift = clampInt(semitones, -24, 24);
    var copy = deepClone(track);
    ['melody', 'bass', 'arp'].forEach(function (lane) {
      copy[lane] = arr(copy[lane]).map(function (n) {
        n.midi = clampInt(n.midi + shift, 0, 127);
        return n;
      });
    });
    copy.pads = arr(copy.pads).map(function (p) {
      p.midis = arr(p.midis).map(function (m) { return clampInt(m + shift, 0, 127); });
      return p;
    });
    copy.root = clampInt(copy.root + shift, 0, 127);
    copy.rootName = midiToName(copy.root, false);
    return copy;
  }
  function trackSummary(track) {
    var a = analyzeTrack(track);
    if (!a) return '無曲目';
    return a.moodLabel + ' · ' + a.rootName + ' ' + a.scaleLabel + ' · ' +
      a.tempo + ' BPM · ' + a.bars + ' 小節 · 約 ' + a.durationSec + ' 秒';
  }

  // ============================================================
  // 音效合成配方 (SFX recipes)
  // 每個配方是純資料描述:播放引擎依 layers 建立振盪器/噪聲與包絡,
  // 無 AudioContext 時也能以 sfxRecipe() 取得並驗證參數。
  // ============================================================
  function toneLayer(wave, freqStart, freqEnd, dur, gain, extra) {
    var layer = {
      kind: 'osc', wave: wave, freqStart: freqStart, freqEnd: freqEnd,
      dur: dur, delay: 0, gain: gain, attack: 0.005,
      filterType: null, filterFreqStart: null, filterFreqEnd: null, filterQ: 0.7
    };
    if (isObj(extra)) for (var k in extra) if (hasOwn(extra, k)) layer[k] = extra[k];
    return layer;
  }
  function noiseLayer(filterType, freqStart, freqEnd, dur, gain, extra) {
    var layer = {
      kind: 'noise', wave: 'noise', freqStart: freqStart, freqEnd: freqEnd,
      dur: dur, delay: 0, gain: gain, attack: 0.003,
      filterType: filterType, filterFreqStart: freqStart,
      filterFreqEnd: freqEnd, filterQ: 1
    };
    if (isObj(extra)) for (var k in extra) if (hasOwn(extra, k)) layer[k] = extra[k];
    return layer;
  }
  function makeRecipe(name, label, category, layers, opts) {
    opts = isObj(opts) ? opts : {};
    var dur = 0, main = layers[0];
    layers.forEach(function (layer) {
      dur = Math.max(dur, (layer.delay || 0) + layer.dur);
      if (layer.gain > main.gain) main = layer;
    });
    var kinds = {};
    layers.forEach(function (layer) { kinds[layer.kind] = true; });
    var type = layers.length === 1 ? (main.kind === 'noise' ? 'noise' : 'osc') : 'multi';
    return {
      name: name, label: label, category: category, type: type,
      freqStart: main.freqStart, freqEnd: main.freqEnd,
      dur: round3(dur), wave: main.wave, gain: main.gain,
      layers: layers,
      reverbSend: isNum(opts.reverbSend) ? opts.reverbSend : 0.12,
      delaySend: isNum(opts.delaySend) ? opts.delaySend : 0
    };
  }

  var SFX_RECIPES = {};
  function defineSfx(recipe) { SFX_RECIPES[recipe.name] = recipe; }

  // ---- 戰鬥 ----
  defineSfx(makeRecipe('swing', '揮砍', '戰鬥', [
    noiseLayer('bandpass', 2600, 500, 0.16, 0.5, { filterQ: 2.2, attack: 0.02 }),
    toneLayer('sine', 900, 240, 0.14, 0.12)
  ]));
  defineSfx(makeRecipe('hit', '命中', '戰鬥', [
    noiseLayer('lowpass', 2400, 500, 0.1, 0.55),
    toneLayer('sine', 170, 52, 0.16, 0.75)
  ]));
  defineSfx(makeRecipe('crit', '暴擊', '戰鬥', [
    noiseLayer('highpass', 1800, 4200, 0.12, 0.45),
    toneLayer('sine', 220, 48, 0.22, 0.85),
    toneLayer('square', 1560, 2090, 0.14, 0.2, { delay: 0.02 }),
    toneLayer('sine', 3130, 3130, 0.2, 0.14, { delay: 0.03 })
  ], { reverbSend: 0.2 }));
  defineSfx(makeRecipe('block', '格擋', '戰鬥', [
    toneLayer('square', 840, 620, 0.11, 0.32,
      { filterType: 'bandpass', filterFreqStart: 1800, filterFreqEnd: 1200, filterQ: 4 }),
    toneLayer('sine', 1240, 980, 0.16, 0.2),
    noiseLayer('highpass', 3000, 3000, 0.04, 0.3)
  ]));
  defineSfx(makeRecipe('dodge', '閃避', '戰鬥', [
    noiseLayer('bandpass', 500, 2400, 0.14, 0.32, { filterQ: 2.6, attack: 0.03 }),
    toneLayer('sine', 420, 880, 0.12, 0.07)
  ]));
  defineSfx(makeRecipe('death', '死亡', '戰鬥', [
    toneLayer('sawtooth', 392, 65, 0.7, 0.4,
      { filterType: 'lowpass', filterFreqStart: 2200, filterFreqEnd: 300 }),
    noiseLayer('lowpass', 1200, 160, 0.6, 0.3, { attack: 0.05 }),
    toneLayer('sine', 98, 41, 0.8, 0.5, { delay: 0.05 })
  ], { reverbSend: 0.35 }));
  defineSfx(makeRecipe('bossRoar', '頭目咆哮', '戰鬥', [
    toneLayer('sawtooth', 82, 55, 1.1, 0.65,
      { filterType: 'lowpass', filterFreqStart: 700, filterFreqEnd: 320, attack: 0.12 }),
    toneLayer('sawtooth', 87, 58, 1.1, 0.5,
      { filterType: 'lowpass', filterFreqStart: 900, filterFreqEnd: 380, attack: 0.12 }),
    toneLayer('square', 164, 110, 0.9, 0.28,
      { filterType: 'bandpass', filterFreqStart: 500, filterFreqEnd: 260, filterQ: 3, attack: 0.1 }),
    noiseLayer('lowpass', 900, 240, 1.0, 0.42, { attack: 0.14 })
  ], { reverbSend: 0.45, delaySend: 0.12 }));

  // ---- 魔法 ----
  defineSfx(makeRecipe('fireball', '火球', '魔法', [
    noiseLayer('lowpass', 3200, 260, 0.55, 0.6, { attack: 0.04 }),
    toneLayer('sawtooth', 320, 58, 0.5, 0.34,
      { filterType: 'lowpass', filterFreqStart: 1600, filterFreqEnd: 220 }),
    toneLayer('sine', 110, 42, 0.45, 0.5, { delay: 0.06 })
  ], { reverbSend: 0.25, delaySend: 0.15 }));
  defineSfx(makeRecipe('ice', '冰霜', '魔法', [
    toneLayer('triangle', 2093, 1568, 0.28, 0.3),
    toneLayer('sine', 2637, 1976, 0.24, 0.24, { delay: 0.05 }),
    toneLayer('sine', 3520, 2637, 0.3, 0.18, { delay: 0.11 }),
    noiseLayer('highpass', 5200, 7600, 0.32, 0.16, { attack: 0.02 })
  ], { reverbSend: 0.4, delaySend: 0.22 }));
  defineSfx(makeRecipe('lightning', '閃電', '魔法', [
    noiseLayer('highpass', 2400, 5200, 0.07, 0.65),
    toneLayer('sawtooth', 2200, 120, 0.24, 0.36,
      { filterType: 'highpass', filterFreqStart: 900, filterFreqEnd: 300 }),
    noiseLayer('bandpass', 3600, 1400, 0.3, 0.4, { delay: 0.04, filterQ: 1.4 }),
    toneLayer('sine', 140, 44, 0.3, 0.55, { delay: 0.05 })
  ], { reverbSend: 0.3, delaySend: 0.18 }));
  defineSfx(makeRecipe('heal', '治療', '魔法', [
    toneLayer('sine', 523, 523, 0.34, 0.3, { attack: 0.03 }),
    toneLayer('sine', 659, 659, 0.34, 0.3, { delay: 0.09, attack: 0.03 }),
    toneLayer('sine', 784, 784, 0.46, 0.34, { delay: 0.18, attack: 0.03 }),
    toneLayer('triangle', 1047, 1047, 0.5, 0.16, { delay: 0.27, attack: 0.04 })
  ], { reverbSend: 0.45, delaySend: 0.2 }));
  defineSfx(makeRecipe('buff', '增益', '魔法', [
    toneLayer('square', 392, 392, 0.16, 0.16),
    toneLayer('square', 523, 523, 0.16, 0.16, { delay: 0.07 }),
    toneLayer('square', 659, 659, 0.16, 0.16, { delay: 0.14 }),
    toneLayer('triangle', 784, 784, 0.32, 0.26, { delay: 0.21 })
  ], { reverbSend: 0.3, delaySend: 0.14 }));
  defineSfx(makeRecipe('debuff', '減益', '魔法', [
    toneLayer('sawtooth', 466, 466, 0.18, 0.2,
      { filterType: 'lowpass', filterFreqStart: 1800, filterFreqEnd: 900 }),
    toneLayer('sawtooth', 415, 415, 0.18, 0.2, { delay: 0.1,
      filterType: 'lowpass', filterFreqStart: 1500, filterFreqEnd: 700 }),
    toneLayer('sawtooth', 311, 233, 0.34, 0.24, { delay: 0.2,
      filterType: 'lowpass', filterFreqStart: 1200, filterFreqEnd: 420 })
  ], { reverbSend: 0.3, delaySend: 0.16 }));
  defineSfx(makeRecipe('teleport', '傳送', '魔法', [
    toneLayer('sine', 220, 1760, 0.42, 0.3, { attack: 0.05 }),
    toneLayer('sine', 1760, 330, 0.4, 0.24, { delay: 0.4, attack: 0.03 }),
    toneLayer('triangle', 1319, 2637, 0.3, 0.14, { delay: 0.16 }),
    noiseLayer('bandpass', 800, 3600, 0.7, 0.14, { filterQ: 3, attack: 0.08 })
  ], { reverbSend: 0.5, delaySend: 0.3 }));

  // ---- 成就與物品 ----
  defineSfx(makeRecipe('levelup', '升級', '成就', [
    toneLayer('square', 523, 523, 0.14, 0.2),
    toneLayer('square', 659, 659, 0.14, 0.2, { delay: 0.1 }),
    toneLayer('square', 784, 784, 0.14, 0.2, { delay: 0.2 }),
    toneLayer('square', 1047, 1047, 0.42, 0.24, { delay: 0.3 }),
    toneLayer('triangle', 1319, 1319, 0.42, 0.16, { delay: 0.3 }),
    toneLayer('sine', 2093, 2093, 0.5, 0.1, { delay: 0.38 })
  ], { reverbSend: 0.35, delaySend: 0.12 }));
  defineSfx(makeRecipe('loot', '拾取戰利品', '物品', [
    toneLayer('triangle', 1047, 1047, 0.12, 0.26),
    toneLayer('triangle', 1568, 1568, 0.22, 0.26, { delay: 0.07 }),
    noiseLayer('highpass', 6000, 6000, 0.08, 0.08, { delay: 0.07 })
  ], { reverbSend: 0.25 }));
  defineSfx(makeRecipe('coin', '金幣', '物品', [
    toneLayer('square', 988, 988, 0.07, 0.2),
    toneLayer('square', 1319, 1319, 0.3, 0.2, { delay: 0.07 })
  ], { reverbSend: 0.15 }));
  defineSfx(makeRecipe('potion', '藥水', '物品', [
    toneLayer('sine', 420, 720, 0.12, 0.3, { attack: 0.02 }),
    toneLayer('sine', 560, 940, 0.12, 0.28, { delay: 0.1, attack: 0.02 }),
    toneLayer('sine', 720, 1240, 0.18, 0.3, { delay: 0.2, attack: 0.02 }),
    noiseLayer('bandpass', 1400, 2400, 0.3, 0.1, { filterQ: 2 })
  ], { reverbSend: 0.2 }));
  defineSfx(makeRecipe('questAccept', '接受任務', '任務', [
    toneLayer('triangle', 659, 659, 0.2, 0.28),
    toneLayer('triangle', 988, 988, 0.36, 0.28, { delay: 0.12 })
  ], { reverbSend: 0.3 }));
  defineSfx(makeRecipe('questComplete', '完成任務', '任務', [
    toneLayer('triangle', 784, 784, 0.16, 0.28),
    toneLayer('triangle', 988, 988, 0.16, 0.28, { delay: 0.11 }),
    toneLayer('triangle', 1175, 1175, 0.16, 0.28, { delay: 0.22 }),
    toneLayer('sine', 1568, 1568, 0.5, 0.3, { delay: 0.33 })
  ], { reverbSend: 0.4, delaySend: 0.14 }));
  defineSfx(makeRecipe('craft', '製作', '物品', [
    toneLayer('square', 1180, 940, 0.09, 0.24,
      { filterType: 'bandpass', filterFreqStart: 2400, filterFreqEnd: 1800, filterQ: 5 }),
    toneLayer('square', 1320, 1040, 0.09, 0.24, { delay: 0.16,
      filterType: 'bandpass', filterFreqStart: 2600, filterFreqEnd: 1900, filterQ: 5 }),
    toneLayer('square', 1560, 1240, 0.14, 0.26, { delay: 0.32,
      filterType: 'bandpass', filterFreqStart: 3000, filterFreqEnd: 2100, filterQ: 5 }),
    noiseLayer('highpass', 4000, 4000, 0.05, 0.18),
    noiseLayer('highpass', 4000, 4000, 0.05, 0.18, { delay: 0.16 })
  ], { reverbSend: 0.18 }));
  defineSfx(makeRecipe('enhance', '強化', '物品', [
    toneLayer('sine', 659, 659, 0.3, 0.24, { attack: 0.04 }),
    toneLayer('sine', 988, 988, 0.3, 0.24, { delay: 0.08, attack: 0.04 }),
    toneLayer('sine', 1319, 1319, 0.36, 0.24, { delay: 0.16, attack: 0.04 }),
    toneLayer('triangle', 1976, 2637, 0.44, 0.2, { delay: 0.26, attack: 0.05 }),
    noiseLayer('bandpass', 1200, 5200, 0.6, 0.12, { filterQ: 2.4, attack: 0.06 })
  ], { reverbSend: 0.45, delaySend: 0.24 }));

  // ---- 介面 ----
  defineSfx(makeRecipe('uiClick', '介面點擊', '介面', [
    toneLayer('square', 1250, 1050, 0.045, 0.16,
      { filterType: 'lowpass', filterFreqStart: 4200, filterFreqEnd: 3200 })
  ], { reverbSend: 0.03 }));
  defineSfx(makeRecipe('uiOpen', '開啟介面', '介面', [
    toneLayer('sine', 520, 880, 0.13, 0.22, { attack: 0.015 }),
    toneLayer('triangle', 1040, 1320, 0.12, 0.1, { delay: 0.04 })
  ], { reverbSend: 0.1 }));
  defineSfx(makeRecipe('uiClose', '關閉介面', '介面', [
    toneLayer('sine', 880, 460, 0.13, 0.2, { attack: 0.01 }),
    toneLayer('triangle', 660, 392, 0.11, 0.09, { delay: 0.03 })
  ], { reverbSend: 0.1 }));
  defineSfx(makeRecipe('error', '錯誤提示', '介面', [
    toneLayer('sawtooth', 185, 165, 0.13, 0.26,
      { filterType: 'lowpass', filterFreqStart: 1100, filterFreqEnd: 800 }),
    toneLayer('sawtooth', 165, 147, 0.18, 0.26, { delay: 0.15,
      filterType: 'lowpass', filterFreqStart: 1000, filterFreqEnd: 700 })
  ], { reverbSend: 0.05 }));

  // ---- 世界互動 ----
  defineSfx(makeRecipe('door', '開門', '世界', [
    toneLayer('sawtooth', 118, 92, 0.42, 0.2,
      { filterType: 'bandpass', filterFreqStart: 480, filterFreqEnd: 340, filterQ: 4, attack: 0.06 }),
    toneLayer('sawtooth', 96, 128, 0.3, 0.14, { delay: 0.18,
      filterType: 'bandpass', filterFreqStart: 380, filterFreqEnd: 520, filterQ: 4, attack: 0.05 }),
    toneLayer('sine', 82, 49, 0.2, 0.4, { delay: 0.44 }),
    noiseLayer('lowpass', 700, 300, 0.4, 0.12, { attack: 0.08 })
  ], { reverbSend: 0.3 }));
  defineSfx(makeRecipe('chest', '開啟寶箱', '世界', [
    toneLayer('sawtooth', 140, 196, 0.3, 0.16,
      { filterType: 'bandpass', filterFreqStart: 560, filterFreqEnd: 760, filterQ: 4, attack: 0.05 }),
    toneLayer('triangle', 1319, 1319, 0.24, 0.22, { delay: 0.3 }),
    toneLayer('triangle', 1760, 1760, 0.34, 0.22, { delay: 0.4 }),
    toneLayer('sine', 98, 55, 0.22, 0.38, { delay: 0.28 })
  ], { reverbSend: 0.35 }));
  defineSfx(makeRecipe('trap', '陷阱觸發', '世界', [
    noiseLayer('highpass', 2600, 2600, 0.05, 0.55),
    toneLayer('square', 1560, 780, 0.16, 0.26,
      { filterType: 'bandpass', filterFreqStart: 2800, filterFreqEnd: 1600, filterQ: 3 }),
    toneLayer('sine', 130, 44, 0.26, 0.6, { delay: 0.03 }),
    noiseLayer('lowpass', 1800, 400, 0.2, 0.35, { delay: 0.02 })
  ], { reverbSend: 0.22 }));
  defineSfx(makeRecipe('footstep', '腳步', '世界', [
    noiseLayer('lowpass', 620, 240, 0.09, 0.3, { attack: 0.008 }),
    toneLayer('sine', 92, 58, 0.08, 0.18)
  ], { reverbSend: 0.06 }));

  var SFX_LIST = Object.keys(SFX_RECIPES);
  var SFX_LABELS = {};
  SFX_LIST.forEach(function (name) { SFX_LABELS[name] = SFX_RECIPES[name].label; });

  // 取得配方副本 (未知名稱回傳 null);呼叫端可安全修改
  function sfxRecipe(name) {
    if (!hasOwn(SFX_RECIPES, name)) return null;
    return deepClone(SFX_RECIPES[name]);
  }
  function listSfx() {
    return SFX_LIST.map(function (name) {
      var r = SFX_RECIPES[name];
      return { name: name, label: r.label, category: r.category,
        type: r.type, dur: r.dur };
    });
  }
  // 配方參數健全性檢查 (供測試與除錯)
  function validateSfxRecipe(recipe) {
    var problems = [];
    if (!isObj(recipe)) return ['配方不是物件'];
    if (!str(recipe.name)) problems.push('缺少名稱');
    if (['osc', 'noise', 'multi'].indexOf(recipe.type) === -1) problems.push('type 不合法');
    if (!isNum(recipe.freqStart) || recipe.freqStart <= 0) problems.push('freqStart 不合法');
    if (!isNum(recipe.freqEnd) || recipe.freqEnd <= 0) problems.push('freqEnd 不合法');
    if (!isNum(recipe.dur) || recipe.dur <= 0 || recipe.dur > 4) problems.push('dur 不合法');
    if (!str(recipe.wave)) problems.push('缺少 wave');
    if (!isNum(recipe.gain) || recipe.gain <= 0 || recipe.gain > 1) problems.push('gain 不合法');
    if (!Array.isArray(recipe.layers) || !recipe.layers.length) {
      problems.push('缺少 layers');
    } else {
      recipe.layers.forEach(function (layer, i) {
        if (layer.kind !== 'osc' && layer.kind !== 'noise') {
          problems.push('layer ' + i + ' kind 不合法');
        }
        if (layer.kind === 'osc' &&
            ['sine', 'square', 'sawtooth', 'triangle'].indexOf(layer.wave) === -1) {
          problems.push('layer ' + i + ' wave 不合法');
        }
        if (!isNum(layer.dur) || layer.dur <= 0) problems.push('layer ' + i + ' dur 不合法');
        if (!isNum(layer.gain) || layer.gain <= 0 || layer.gain > 1) {
          problems.push('layer ' + i + ' gain 不合法');
        }
        if (!isNum(layer.freqStart) || layer.freqStart <= 0) {
          problems.push('layer ' + i + ' freqStart 不合法');
        }
      });
    }
    return problems;
  }

  // ============================================================
  // 播放引擎 (WebAudio)
  // 圖形:musicGain -> fadeGain -+-> master -> compressor -> destination
  //                              +-> musicReverbSend -> convolver -> master
  //       sfxGain ----------------> master / delay / reverb
  // 無 AudioContext (headless) 時回傳停用播放器,所有方法皆 no-op。
  // ============================================================
  function audioContextCtor() {
    try {
      var g = globalThis;
      return g.AudioContext || g.webkitAudioContext || null;
    } catch (e) {
      return null;
    }
  }
  function hasAudioSupport() { return !!audioContextCtor(); }

  function createPlayer(opts) {
    opts = isObj(opts) ? opts : {};
    var player = {
      ctx: null, master: null, musicGain: null, sfxGain: null,
      playing: false, currentMood: null, currentSeed: null,
      enabled: hasAudioSupport(), disposed: false,
      volumes: {
        music: clamp(isNum(opts.musicVolume) ? opts.musicVolume : 0.7, 0, 1),
        sfx: clamp(isNum(opts.sfxVolume) ? opts.sfxVolume : 0.85, 0, 1),
        muted: !!opts.muted
      }
    };
    var nodes = {};        // 內部節點 (fade/reverb/delay/compressor)
    var noiseBuffer = null;
    var schedulerTimer = null;
    var fadeTimer = null;
    var activeVoices = [];
    var MAX_VOICES = 72;
    var LOOKAHEAD_SEC = 0.14;
    var TICK_MS = 27;
    // 排程狀態:每條 lane 各自的索引與迴圈數
    var sched = null;

    function trackVoice(source) {
      activeVoices.push(source);
      if (activeVoices.length > MAX_VOICES) {
        var oldest = activeVoices.shift();
        try { oldest.stop(); } catch (e) { /* 已停止 */ }
      }
      source.onended = function () {
        var i = activeVoices.indexOf(source);
        if (i !== -1) activeVoices.splice(i, 1);
        try { source.disconnect(); } catch (e) { /* 忽略 */ }
      };
    }
    function stopAllVoices() {
      var voices = activeVoices.slice();
      activeVoices = [];
      voices.forEach(function (v) {
        try { v.stop(); } catch (e) { /* 忽略 */ }
        try { v.disconnect(); } catch (e) { /* 忽略 */ }
      });
    }

    function makeNoiseBuffer(ctx) {
      var len = Math.floor(ctx.sampleRate * 2);
      var buffer = ctx.createBuffer(1, len, ctx.sampleRate);
      var data = buffer.getChannelData(0);
      var rng = makeRng('kavalan-noise');
      var last = 0;
      for (var i = 0; i < len; i++) {
        // 混入一點粉紅噪聲成分,鼓聲與風聲較不刺耳
        var white = rng() * 2 - 1;
        last = last * 0.72 + white * 0.28;
        data[i] = white * 0.72 + last * 0.55;
      }
      return buffer;
    }
    function makeImpulse(ctx, durationSec, decay) {
      var rate = ctx.sampleRate;
      var len = Math.max(1, Math.floor(rate * durationSec));
      var buffer = ctx.createBuffer(2, len, rate);
      var rng = makeRng('kavalan-reverb');
      for (var ch = 0; ch < 2; ch++) {
        var data = buffer.getChannelData(ch);
        for (var i = 0; i < len; i++) {
          data[i] = (rng() * 2 - 1) * Math.pow(1 - i / len, decay);
        }
      }
      return buffer;
    }

    // 第一次使用者手勢呼叫時才建立 AudioContext 與節點圖
    function ensureContext() {
      if (player.disposed) return false;
      if (player.ctx) return true;
      var Ctor = audioContextCtor();
      if (!Ctor) { player.enabled = false; return false; }
      try {
        var ctx = new Ctor();
        player.ctx = ctx;

        var compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -16;
        compressor.knee.value = 24;
        compressor.ratio.value = 5;
        compressor.attack.value = 0.004;
        compressor.release.value = 0.18;
        compressor.connect(ctx.destination);
        nodes.compressor = compressor;

        var master = ctx.createGain();
        master.gain.value = player.volumes.muted ? 0 : 0.9;
        master.connect(compressor);
        player.master = master;

        // 殘響:產生的指數衰減脈衝響應
        var convolver = ctx.createConvolver();
        convolver.buffer = makeImpulse(ctx, 2.4, 2.6);
        var reverbGain = ctx.createGain();
        reverbGain.gain.value = 0.9;
        convolver.connect(reverbGain);
        reverbGain.connect(master);
        nodes.convolver = convolver;
        nodes.reverbGain = reverbGain;

        var musicGain = ctx.createGain();
        musicGain.gain.value = player.volumes.music;
        var fadeGain = ctx.createGain();
        fadeGain.gain.value = 1;
        musicGain.connect(fadeGain);
        fadeGain.connect(master);
        var musicReverbSend = ctx.createGain();
        musicReverbSend.gain.value = 0.16;
        fadeGain.connect(musicReverbSend);
        musicReverbSend.connect(convolver);
        player.musicGain = musicGain;
        nodes.fadeGain = fadeGain;
        nodes.musicReverbSend = musicReverbSend;

        var sfxGain = ctx.createGain();
        sfxGain.gain.value = player.volumes.sfx;
        sfxGain.connect(master);
        player.sfxGain = sfxGain;

        var sfxReverbSend = ctx.createGain();
        sfxReverbSend.gain.value = 0.5;
        sfxReverbSend.connect(convolver);
        nodes.sfxReverbSend = sfxReverbSend;

        // 延遲回授 (魔法音效用):delay -> feedbackGain -> filter -> delay
        var delay = ctx.createDelay(1.5);
        delay.delayTime.value = 0.28;
        var feedback = ctx.createGain();
        feedback.gain.value = 0.36;
        var delayFilter = ctx.createBiquadFilter();
        delayFilter.type = 'lowpass';
        delayFilter.frequency.value = 2600;
        var delayWet = ctx.createGain();
        delayWet.gain.value = 0.5;
        delay.connect(feedback);
        feedback.connect(delayFilter);
        delayFilter.connect(delay);
        delay.connect(delayWet);
        delayWet.connect(master);
        delayWet.connect(convolver);
        nodes.delay = delay;
        nodes.delayFeedback = feedback;
        nodes.delayWet = delayWet;

        noiseBuffer = makeNoiseBuffer(ctx);
        player.enabled = true;
        return true;
      } catch (e) {
        player.ctx = null;
        player.enabled = false;
        return false;
      }
    }

    function applyVolumes(instant) {
      if (!player.ctx) return;
      try {
        var t = player.ctx.currentTime;
        var ramp = instant ? 0.001 : 0.05;
        player.musicGain.gain.setTargetAtTime(player.volumes.music, t, ramp);
        player.sfxGain.gain.setTargetAtTime(player.volumes.sfx, t, ramp);
        player.master.gain.setTargetAtTime(player.volumes.muted ? 0 : 0.9, t, ramp);
      } catch (e) { /* 忽略 */ }
    }
    player.setVolumes = function (music, sfx, muted) {
      if (isNum(music)) player.volumes.music = clamp(music, 0, 1);
      if (isNum(sfx)) player.volumes.sfx = clamp(sfx, 0, 1);
      if (typeof muted === 'boolean') player.volumes.muted = muted;
      applyVolumes(false);
      return { music: player.volumes.music, sfx: player.volumes.sfx,
        muted: player.volumes.muted };
    };
    player.getVolumes = function () {
      return { music: player.volumes.music, sfx: player.volumes.sfx,
        muted: player.volumes.muted };
    };
    player.resume = function () {
      if (!ensureContext()) return false;
      try {
        if (player.ctx.state === 'suspended' && player.ctx.resume) {
          var p = player.ctx.resume();
          if (p && p.catch) p.catch(function () { /* 忽略 */ });
        }
        return true;
      } catch (e) {
        return false;
      }
    };

    // ---------- 聲音合成 ----------
    function envelopeGain(ctx, when, dur, peak, attack) {
      var gain = ctx.createGain();
      var atk = clamp(isNum(attack) ? attack : 0.008, 0.001, Math.max(0.002, dur * 0.6));
      gain.gain.setValueAtTime(0.0001, when);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), when + atk);
      gain.gain.exponentialRampToValueAtTime(0.0001, when + Math.max(atk + 0.01, dur));
      return gain;
    }
    // 單一振盪器音:dest 為目標節點,opts 見呼叫端
    function scheduleTone(dest, when, o) {
      var ctx = player.ctx;
      var osc = ctx.createOscillator();
      osc.type = o.wave || 'sine';
      var f0 = clamp(o.freqStart || 440, 20, 16000);
      var f1 = clamp(o.freqEnd || f0, 20, 16000);
      osc.frequency.setValueAtTime(f0, when);
      if (f1 !== f0) {
        osc.frequency.exponentialRampToValueAtTime(f1, when + o.dur);
      }
      if (isNum(o.detune)) osc.detune.value = o.detune;
      var gain = envelopeGain(ctx, when, o.dur, o.gain, o.attack);
      var head = osc;
      if (o.filterType) {
        var filter = ctx.createBiquadFilter();
        filter.type = o.filterType;
        filter.frequency.setValueAtTime(
          clamp(o.filterFreqStart || 4000, 40, 16000), when);
        if (o.filterFreqEnd && o.filterFreqEnd !== o.filterFreqStart) {
          filter.frequency.exponentialRampToValueAtTime(
            clamp(o.filterFreqEnd, 40, 16000), when + o.dur);
        }
        filter.Q.value = isNum(o.filterQ) ? o.filterQ : 0.7;
        osc.connect(filter);
        head = filter;
      }
      // 輕微顫音 (旋律長音)
      if (o.vibrato && o.dur > 0.35) {
        var lfo = ctx.createOscillator();
        lfo.frequency.value = 5.2;
        var lfoGain = ctx.createGain();
        lfoGain.gain.setValueAtTime(0, when);
        lfoGain.gain.linearRampToValueAtTime(f0 * 0.006, when + Math.min(0.4, o.dur));
        lfo.connect(lfoGain);
        lfoGain.connect(osc.frequency);
        lfo.start(when);
        lfo.stop(when + o.dur + 0.05);
      }
      head.connect(gain);
      gain.connect(dest);
      if (o.reverbSend > 0 && nodes.sfxReverbSend) {
        var send = ctx.createGain();
        send.gain.value = o.reverbSend;
        gain.connect(send);
        send.connect(nodes.sfxReverbSend);
      }
      if (o.delaySend > 0 && nodes.delay) {
        var dsend = ctx.createGain();
        dsend.gain.value = o.delaySend;
        gain.connect(dsend);
        dsend.connect(nodes.delay);
      }
      osc.start(when);
      osc.stop(when + o.dur + 0.05);
      trackVoice(osc);
      return osc;
    }
    function scheduleNoise(dest, when, o) {
      var ctx = player.ctx;
      var source = ctx.createBufferSource();
      source.buffer = noiseBuffer;
      source.loop = true;
      var filter = ctx.createBiquadFilter();
      filter.type = o.filterType || 'lowpass';
      filter.frequency.setValueAtTime(clamp(o.freqStart || 1200, 40, 16000), when);
      if (o.freqEnd && o.freqEnd !== o.freqStart) {
        filter.frequency.exponentialRampToValueAtTime(
          clamp(o.freqEnd, 40, 16000), when + o.dur);
      }
      filter.Q.value = isNum(o.filterQ) ? o.filterQ : 0.8;
      var gain = envelopeGain(ctx, when, o.dur, o.gain, o.attack);
      source.connect(filter);
      filter.connect(gain);
      gain.connect(dest);
      if (o.reverbSend > 0 && nodes.sfxReverbSend) {
        var send = ctx.createGain();
        send.gain.value = o.reverbSend;
        gain.connect(send);
        send.connect(nodes.sfxReverbSend);
      }
      if (o.delaySend > 0 && nodes.delay) {
        var dsend = ctx.createGain();
        dsend.gain.value = o.delaySend;
        gain.connect(dsend);
        dsend.connect(nodes.delay);
      }
      // 隨機起始點避免每次噪聲完全相同
      var offset = (when * 7.13) % 1.5;
      source.start(when, offset);
      source.stop(when + o.dur + 0.05);
      trackVoice(source);
      return source;
    }
    function scheduleDrum(type, when, vel) {
      var dest = player.musicGain;
      var v = clamp(isNum(vel) ? vel : 0.8, 0.05, 1);
      if (type === 'kick') {
        scheduleTone(dest, when, { wave: 'sine', freqStart: 150, freqEnd: 44,
          dur: 0.24, gain: 0.95 * v, attack: 0.002 });
        scheduleNoise(dest, when, { filterType: 'highpass', freqStart: 1200,
          freqEnd: 1200, dur: 0.03, gain: 0.18 * v, attack: 0.001 });
      } else if (type === 'snare') {
        scheduleNoise(dest, when, { filterType: 'bandpass', freqStart: 1900,
          freqEnd: 1500, dur: 0.16, gain: 0.55 * v, filterQ: 0.9, attack: 0.001 });
        scheduleTone(dest, when, { wave: 'triangle', freqStart: 196, freqEnd: 150,
          dur: 0.1, gain: 0.34 * v, attack: 0.001 });
      } else if (type === 'hat') {
        scheduleNoise(dest, when, { filterType: 'highpass', freqStart: 7600,
          freqEnd: 7600, dur: 0.05, gain: 0.3 * v, attack: 0.001 });
      } else if (type === 'tom') {
        scheduleTone(dest, when, { wave: 'sine', freqStart: 168, freqEnd: 84,
          dur: 0.3, gain: 0.66 * v, attack: 0.002 });
        scheduleNoise(dest, when, { filterType: 'lowpass', freqStart: 900,
          freqEnd: 400, dur: 0.08, gain: 0.16 * v, attack: 0.001 });
      }
    }
    function scheduleMusicNote(lane, ev, when, track) {
      var dest = player.musicGain;
      if (lane === 'drums') { scheduleDrum(ev.type, when, ev.vel); return; }
      if (lane === 'pads') {
        arr(ev.midis).forEach(function (midi, i) {
          scheduleTone(dest, when, {
            wave: 'sawtooth', freqStart: noteToFreq(midi), freqEnd: noteToFreq(midi),
            dur: ev.dur, gain: ev.vel * 0.55, attack: Math.min(0.6, ev.dur * 0.3),
            detune: i % 2 === 0 ? -6 : 6,
            filterType: 'lowpass', filterFreqStart: 1100, filterFreqEnd: 700
          });
        });
        return;
      }
      var wave = lane === 'melody' ? track.melodyWave :
        lane === 'bass' ? track.bassWave : 'square';
      var gainScale = lane === 'melody' ? 0.34 : lane === 'bass' ? 0.42 : 0.13;
      scheduleTone(dest, when, {
        wave: wave, freqStart: noteToFreq(ev.midi), freqEnd: noteToFreq(ev.midi),
        dur: Math.max(0.06, ev.dur), gain: ev.vel * gainScale,
        attack: lane === 'bass' ? 0.006 : 0.012,
        vibrato: lane === 'melody',
        filterType: 'lowpass',
        filterFreqStart: track.brightness || 3200,
        filterFreqEnd: (track.brightness || 3200) * 0.6
      });
    }

    // ---------- 排程器:lookahead 逐 lane 推進,整曲循環 ----------
    var LANES = ['melody', 'bass', 'arp', 'pads', 'drums'];
    function resetScheduler(track, startAtCtxTime) {
      sched = { track: track, startAt: startAtCtxTime, lanes: {} };
      LANES.forEach(function (lane) {
        sched.lanes[lane] = { index: 0, loop: 0 };
      });
    }
    function schedulerTick() {
      if (!player.ctx || !sched || !player.playing) return;
      try {
        var horizon = player.ctx.currentTime + LOOKAHEAD_SEC;
        var track = sched.track;
        var duration = Math.max(0.5, track.durationSec);
        LANES.forEach(function (lane) {
          var events = arr(track[lane]);
          if (!events.length) return;
          var state = sched.lanes[lane];
          var guard = 0;
          while (guard++ < 512) {
            var ev = events[state.index];
            var when = sched.startAt + state.loop * duration + ev.time;
            if (when > horizon) break;
            if (when >= player.ctx.currentTime - 0.05) {
              scheduleMusicNote(lane, ev, Math.max(when, player.ctx.currentTime), track);
            }
            state.index++;
            if (state.index >= events.length) {
              state.index = 0;
              state.loop++;
            }
          }
        });
      } catch (e) { /* 排程錯誤不中斷遊戲 */ }
    }
    function startSchedulerTimer() {
      stopSchedulerTimer();
      if (typeof setInterval !== 'function') return;
      schedulerTimer = setInterval(schedulerTick, TICK_MS);
      if (schedulerTimer && typeof schedulerTimer.unref === 'function') {
        schedulerTimer.unref();
      }
    }
    function stopSchedulerTimer() {
      if (schedulerTimer !== null && typeof clearInterval === 'function') {
        clearInterval(schedulerTimer);
      }
      schedulerTimer = null;
    }
    function clearFadeTimer() {
      if (fadeTimer !== null && typeof clearTimeout === 'function') {
        clearTimeout(fadeTimer);
      }
      fadeTimer = null;
    }
    function rampFade(target, seconds) {
      if (!player.ctx || !nodes.fadeGain) return;
      try {
        var t = player.ctx.currentTime;
        var param = nodes.fadeGain.gain;
        param.cancelScheduledValues(t);
        param.setValueAtTime(param.value, t);
        param.linearRampToValueAtTime(target, t + Math.max(0.02, seconds));
      } catch (e) { /* 忽略 */ }
    }

    player.startMusic = function (mood, seed, opts) {
      if (player.disposed) return false;
      if (!player.resume()) return false;
      opts = isObj(opts) ? opts : {};
      var track;
      try {
        track = composeTrack({
          seed: seed === undefined ? 1 : seed,
          mood: moodOrDefault(mood),
          bars: opts.bars === undefined ? 8 : opts.bars,
          tempo: opts.tempo
        });
      } catch (e) {
        return false;
      }
      clearFadeTimer();
      stopAllVoices();
      player.currentMood = track.mood;
      player.currentSeed = track.seed;
      player.currentTrack = track;
      player.playing = true;
      rampFade(1, 0.25);
      resetScheduler(track, player.ctx.currentTime + 0.07);
      startSchedulerTimer();
      schedulerTick();
      return true;
    };
    player.stopMusic = function (fadeSec) {
      clearFadeTimer();
      if (!player.playing) return false;
      var fade = isNum(fadeSec) ? clamp(fadeSec, 0, 4) : 0.4;
      player.playing = false;
      player.currentMood = null;
      stopSchedulerTimer();
      sched = null;
      rampFade(0, fade);
      if (typeof setTimeout === 'function' && fade > 0) {
        fadeTimer = setTimeout(function () {
          stopAllVoices();
          fadeTimer = null;
        }, Math.ceil(fade * 1000) + 60);
        if (fadeTimer && typeof fadeTimer.unref === 'function') fadeTimer.unref();
      } else {
        stopAllVoices();
      }
      return true;
    };
    // 淡出舊曲 -> 換曲 -> 淡入;未播放時等同 startMusic
    player.crossfadeTo = function (mood, seed, fadeSec) {
      if (player.disposed) return false;
      if (!player.playing || !player.ctx) {
        return player.startMusic(mood, seed);
      }
      if (moodOrDefault(mood) === player.currentMood && seed === undefined) {
        return true;
      }
      var fade = isNum(fadeSec) ? clamp(fadeSec, 0.1, 6) : 1.2;
      clearFadeTimer();
      rampFade(0, fade / 2);
      if (typeof setTimeout !== 'function') {
        return player.startMusic(mood, seed);
      }
      fadeTimer = setTimeout(function () {
        fadeTimer = null;
        if (player.disposed) return;
        var wasPlaying = player.playing;
        player.playing = false;
        stopSchedulerTimer();
        stopAllVoices();
        if (wasPlaying) player.startMusic(mood, seed);
      }, Math.ceil(fade * 500));
      if (fadeTimer && typeof fadeTimer.unref === 'function') fadeTimer.unref();
      return true;
    };

    // 依配方播放音效;opts: {volume, pitch (倍率), pan (-1..1)}
    player.playSfx = function (name, opts) {
      if (player.disposed) return false;
      var recipe = sfxRecipe(name);
      if (!recipe) return false;
      if (!player.resume()) return false;
      opts = isObj(opts) ? opts : {};
      var volume = clamp(isNum(opts.volume) ? opts.volume : 1, 0, 1.5);
      var pitch = clamp(isNum(opts.pitch) ? opts.pitch : 1, 0.25, 4);
      try {
        var dest = player.sfxGain;
        if (isNum(opts.pan) && player.ctx.createStereoPanner) {
          var panner = player.ctx.createStereoPanner();
          panner.pan.value = clamp(opts.pan, -1, 1);
          panner.connect(player.sfxGain);
          dest = panner;
        }
        var startAt = player.ctx.currentTime + 0.01;
        recipe.layers.forEach(function (layer) {
          var when = startAt + (layer.delay || 0);
          var common = {
            dur: layer.dur, gain: layer.gain * volume * 0.9,
            attack: layer.attack,
            reverbSend: recipe.reverbSend, delaySend: recipe.delaySend
          };
          if (layer.kind === 'noise') {
            scheduleNoise(dest, when, {
              filterType: layer.filterType || 'lowpass',
              freqStart: (layer.filterFreqStart || layer.freqStart) * pitch,
              freqEnd: (layer.filterFreqEnd || layer.freqEnd) * pitch,
              filterQ: layer.filterQ,
              dur: common.dur, gain: common.gain, attack: common.attack,
              reverbSend: common.reverbSend, delaySend: common.delaySend
            });
          } else {
            scheduleTone(dest, when, {
              wave: layer.wave,
              freqStart: layer.freqStart * pitch,
              freqEnd: layer.freqEnd * pitch,
              dur: common.dur, gain: common.gain, attack: common.attack,
              filterType: layer.filterType,
              filterFreqStart: layer.filterFreqStart,
              filterFreqEnd: layer.filterFreqEnd,
              filterQ: layer.filterQ,
              reverbSend: common.reverbSend, delaySend: common.delaySend
            });
          }
        });
        return true;
      } catch (e) {
        return false;
      }
    };

    player.getState = function () {
      return {
        enabled: player.enabled,
        disposed: player.disposed,
        playing: player.playing,
        currentMood: player.currentMood,
        currentMoodLabel: player.currentMood ? moodLabel(player.currentMood) : null,
        currentSeed: player.currentSeed,
        ctxState: player.ctx ? player.ctx.state : null,
        activeVoices: activeVoices.length,
        volumes: player.getVolumes(),
        trackSummary: player.currentTrack ? trackSummary(player.currentTrack) : null
      };
    };
    player.dispose = function () {
      if (player.disposed) return false;
      player.disposed = true;
      player.playing = false;
      player.currentMood = null;
      clearFadeTimer();
      stopSchedulerTimer();
      sched = null;
      stopAllVoices();
      try {
        [player.musicGain, player.sfxGain, player.master, nodes.fadeGain,
          nodes.convolver, nodes.delay, nodes.compressor].forEach(function (node) {
          if (node && node.disconnect) node.disconnect();
        });
      } catch (e) { /* 忽略 */ }
      try {
        if (player.ctx && player.ctx.close) {
          var p = player.ctx.close();
          if (p && p.catch) p.catch(function () { /* 忽略 */ });
        }
      } catch (e) { /* 忽略 */ }
      player.ctx = null;
      player.master = null;
      player.musicGain = null;
      player.sfxGain = null;
      return true;
    };
    player.currentTrack = null;
    return player;
  }

  // ============================================================
  // 全域單例與設定整合
  // ============================================================
  var singletonPlayer = null;
  function getPlayer() {
    if (!singletonPlayer || singletonPlayer.disposed) {
      singletonPlayer = createPlayer();
    }
    RPG.audio.player = singletonPlayer;
    return singletonPlayer;
  }
  // 設定值可為 0..1 或 0..100;只更新音量,不建立 AudioContext
  function normalizeVolume(v, fallback) {
    if (!isNum(v)) return fallback;
    return clamp(v > 1 ? v / 100 : v, 0, 1);
  }
  function applySettings(settings) {
    try {
      var s = isObj(settings) ? settings : {};
      var player = getPlayer();
      var current = player.getVolumes();
      var music = normalizeVolume(
        s.musicVolume !== undefined ? s.musicVolume : s.music, current.music);
      var sfx = normalizeVolume(
        s.sfxVolume !== undefined ? s.sfxVolume : s.sfx, current.sfx);
      if (isNum(s.volume)) {
        var masterScale = normalizeVolume(s.volume, 1);
        music = clamp(music * masterScale, 0, 1);
        sfx = clamp(sfx * masterScale, 0, 1);
      }
      var muted = typeof s.muted === 'boolean' ? s.muted :
        typeof s.mute === 'boolean' ? s.mute : current.muted;
      player.setVolumes(music, sfx, muted);
      return player;
    } catch (e) {
      return singletonPlayer;
    }
  }

  // ============================================================
  // 公開 API
  // ============================================================
  RPG.audio = {
    // 樂理
    NOTE_NAMES: NOTE_NAMES,
    NOTE_NAMES_FLAT: NOTE_NAMES_FLAT,
    NOTE_SOLFEGE: NOTE_SOLFEGE,
    NOTE_ZH: NOTE_ZH,
    INTERVAL_NAMES: INTERVAL_NAMES,
    noteToFreq: noteToFreq,
    freqToNote: freqToNote,
    midiToName: midiToName,
    midiToSolfege: midiToSolfege,
    nameToMidi: nameToMidi,
    pitchClass: pitchClass,
    octaveOf: octaveOf,
    intervalName: intervalName,
    transposeMidi: transposeMidi,
    SCALES: SCALES,
    SCALE_LABELS: SCALE_LABELS,
    scaleIntervals: scaleIntervals,
    scaleNotes: scaleNotes,
    scaleIndexToMidi: scaleIndexToMidi,
    scaleIndexOf: scaleIndexOf,
    degreeToMidi: degreeToMidi,
    isInScale: isInScale,
    snapToScale: snapToScale,
    CHORD_TYPES: CHORD_TYPES,
    CHORD_LABELS: CHORD_LABELS,
    chordNotes: chordNotes,
    chordName: chordName,
    chordLabel: chordLabel,
    identifyChord: identifyChord,
    degreeChordQuality: degreeChordQuality,
    romanForDegree: romanForDegree,
    PROGRESSIONS: PROGRESSIONS,
    PROGRESSION_VARIANTS: PROGRESSION_VARIANTS,
    PROGRESSION_LABELS: PROGRESSION_LABELS,
    progressionChords: progressionChords,
    // 情緒與作曲
    MOODS: MOODS,
    MOOD_LIST: MOOD_LIST,
    moodLabel: moodLabel,
    moodForZone: moodForZone,
    tempoForMood: tempoForMood,
    composeTrack: composeTrack,
    analyzeTrack: analyzeTrack,
    transposeTrack: transposeTrack,
    trackSummary: trackSummary,
    makeRng: makeRng,
    hashSeed: hashSeed,
    // 音效配方
    SFX: SFX_LIST,
    SFX_LABELS: SFX_LABELS,
    sfxRecipe: sfxRecipe,
    listSfx: listSfx,
    validateSfxRecipe: validateSfxRecipe,
    // 播放
    hasAudioSupport: hasAudioSupport,
    createPlayer: createPlayer,
    getPlayer: getPlayer,
    player: null,
    applySettings: applySettings,
    startMusic: function (mood, seed, opts) {
      return getPlayer().startMusic(mood, seed, opts);
    },
    stopMusic: function (fadeSec) { return getPlayer().stopMusic(fadeSec); },
    crossfadeTo: function (mood, seed, fadeSec) {
      return getPlayer().crossfadeTo(mood, seed, fadeSec);
    },
    playSfx: function (name, opts) { return getPlayer().playSfx(name, opts); },
    resume: function () { return getPlayer().resume(); }
  };
})();
