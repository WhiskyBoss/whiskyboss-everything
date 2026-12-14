var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.daw = KOS.daw || {};
(function () {
  'use strict';

  function clamp(v, lo, hi) {
    if (typeof v !== 'number' || !isFinite(v)) return lo;
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }
  function clampInt(v, lo, hi) {
    return Math.round(clamp(v, lo, hi));
  }
  function mod(n, m) {
    var r = n % m;
    return r < 0 ? r + m : r;
  }
  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }
  function numOr(v, fallback) {
    return isNum(v) ? v : fallback;
  }
  function copyNote(note) {
    var out = {};
    var k;
    for (k in note) {
      if (Object.prototype.hasOwnProperty.call(note, k)) out[k] = note[k];
    }
    return out;
  }
  function copyNotes(notes) {
    var out = [];
    var i;
    if (!Array.isArray(notes)) return out;
    for (i = 0; i < notes.length; i++) out.push(copyNote(notes[i]));
    return out;
  }
  function sortNotes(notes) {
    return copyNotes(notes).sort(function (a, b) {
      if (a.start !== b.start) return a.start - b.start;
      return a.pitch - b.pitch;
    });
  }
  function uniqueSorted(values) {
    var seen = {};
    var out = [];
    var i;
    for (i = 0; i < values.length; i++) {
      if (!seen[values[i]]) {
        seen[values[i]] = true;
        out.push(values[i]);
      }
    }
    out.sort(function (a, b) { return a - b; });
    return out;
  }
  function hashSeed(seed) {
    var s = String(seed == null ? 'kavalan' : seed);
    var h = 2166136261;
    var i;
    for (i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function makeRng(seed) {
    var state = hashSeed(seed) || 2654435769;
    function next() {
      state = (state + 1831565813) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    next.range = function (lo, hi) {
      return lo + next() * (hi - lo);
    };
    next.int = function (lo, hi) {
      return lo + Math.floor(next() * (hi - lo + 1));
    };
    next.pick = function (arr) {
      if (!arr || !arr.length) return null;
      return arr[Math.floor(next() * arr.length)];
    };
    next.chance = function (p) {
      return next() < clamp(p, 0, 1);
    };
    next.gaussian = function () {
      var u = 0;
      var v = 0;
      while (u === 0) u = next();
      while (v === 0) v = next();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    };
    next.shuffle = function (arr) {
      var out = arr.slice();
      var i;
      var j;
      var tmp;
      for (i = out.length - 1; i > 0; i--) {
        j = Math.floor(next() * (i + 1));
        tmp = out[i];
        out[i] = out[j];
        out[j] = tmp;
      }
      return out;
    };
    next.weighted = function (items, weights) {
      var total = 0;
      var i;
      var r;
      for (i = 0; i < items.length; i++) total += Math.max(0, weights[i] || 0);
      if (total <= 0) return next.pick(items);
      r = next() * total;
      for (i = 0; i < items.length; i++) {
        r -= Math.max(0, weights[i] || 0);
        if (r <= 0) return items[i];
      }
      return items[items.length - 1];
    };
    return next;
  }
  var idCounter = 1;
  function nextId(prefix) {
    idCounter += 1;
    return (prefix || 'note') + '-' + idCounter;
  }
  function makeNote(pitch, start, length, velocity, extra) {
    var note = {
      id: nextId('note'),
      pitch: clampInt(pitch, 0, 127),
      start: Math.max(0, numOr(start, 0)),
      length: Math.max(0.01, numOr(length, 0.25)),
      velocity: clampInt(numOr(velocity, 96), 1, 127)
    };
    var k;
    if (extra) {
      for (k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k)) note[k] = extra[k];
      }
    }
    return note;
  }

  var NOTE_NAMES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var NOTE_NAMES_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  var NOTE_NAMES_ZH = ['Do', '升Do', 'Re', '升Re', 'Mi', 'Fa', '升Fa', 'Sol', '升Sol', 'La', '升La', 'Si'];
  var SOLFEGE = ['Do', 'Di', 'Re', 'Ri', 'Mi', 'Fa', 'Fi', 'Sol', 'Si', 'La', 'Li', 'Ti'];
  var SOLFEGE_FLAT = ['Do', 'Ra', 'Re', 'Me', 'Mi', 'Fa', 'Se', 'Sol', 'Le', 'La', 'Te', 'Ti'];
  var LETTER_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  var LETTER_INDEX = { C: 0, D: 1, E: 2, F: 3, G: 4, A: 5, B: 6 };
  var INDEX_LETTER = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];

  function pitchClass(pitch) {
    return mod(Math.round(pitch), 12);
  }
  function octaveOf(pitch) {
    return Math.floor(Math.round(pitch) / 12) - 1;
  }
  function midiToName(pitch, options) {
    var opts = options || {};
    var p = clampInt(pitch, 0, 127);
    var names = opts.flats ? NOTE_NAMES_FLAT : NOTE_NAMES_SHARP;
    var name = names[pitchClass(p)];
    if (opts.zh) name = NOTE_NAMES_ZH[pitchClass(p)];
    if (opts.solfege) name = (opts.flats ? SOLFEGE_FLAT : SOLFEGE)[pitchClass(p)];
    if (opts.noOctave) return name;
    return name + octaveOf(p);
  }
  function nameToMidi(name) {
    if (typeof name !== 'string') return null;
    var text = name.trim();
    var match = /^([A-Ga-g])(#{1,2}|b{1,2}|x)?(-?\d+)?$/.exec(text);
    var pc;
    var octave;
    var acc;
    var i;
    if (!match) return null;
    pc = LETTER_PC[match[1].toUpperCase()];
    acc = match[2] || '';
    if (acc === 'x') pc += 2;
    for (i = 0; i < acc.length; i++) {
      if (acc[i] === '#') pc += 1;
      if (acc[i] === 'b') pc -= 1;
    }
    octave = match[3] == null ? 4 : parseInt(match[3], 10);
    return clampInt((octave + 1) * 12 + pc, 0, 127);
  }
  function parsePitchClass(value) {
    var midi;
    if (isNum(value)) return pitchClass(value);
    midi = nameToMidi(String(value));
    if (midi == null) return 0;
    return pitchClass(midi);
  }
  function midiToFrequency(pitch, referenceA) {
    var ref = isNum(referenceA) && referenceA > 0 ? referenceA : 440;
    return ref * Math.pow(2, (numOr(pitch, 69) - 69) / 12);
  }
  function frequencyToMidi(freq, referenceA) {
    var ref = isNum(referenceA) && referenceA > 0 ? referenceA : 440;
    if (!isNum(freq) || freq <= 0) return null;
    return 69 + 12 * Math.log(freq / ref) / Math.LN2;
  }
  function frequencyToNote(freq, referenceA) {
    var exact = frequencyToMidi(freq, referenceA);
    var nearest;
    if (exact == null) return null;
    nearest = Math.round(exact);
    return {
      midi: nearest,
      name: midiToName(nearest),
      cents: Math.round((exact - nearest) * 100),
      exactMidi: exact,
      frequency: freq
    };
  }
  function centsBetween(freqA, freqB) {
    if (!isNum(freqA) || !isNum(freqB) || freqA <= 0 || freqB <= 0) return null;
    return 1200 * Math.log(freqB / freqA) / Math.LN2;
  }
  function centsToRatio(cents) {
    return Math.pow(2, numOr(cents, 0) / 1200);
  }
  function ratioToCents(num, den) {
    if (!isNum(num) || !isNum(den) || num <= 0 || den <= 0) return null;
    return 1200 * Math.log(num / den) / Math.LN2;
  }
  function detuneFrequency(freq, cents) {
    return freq * centsToRatio(cents);
  }
  var JUST_RATIOS = [
    { semitones: 0, num: 1, den: 1, name: '完全一度', en: 'Unison' },
    { semitones: 1, num: 16, den: 15, name: '小二度（純律）', en: 'Just minor second' },
    { semitones: 2, num: 9, den: 8, name: '大二度（純律）', en: 'Just major second' },
    { semitones: 3, num: 6, den: 5, name: '小三度（純律）', en: 'Just minor third' },
    { semitones: 4, num: 5, den: 4, name: '大三度（純律）', en: 'Just major third' },
    { semitones: 5, num: 4, den: 3, name: '完全四度（純律）', en: 'Just perfect fourth' },
    { semitones: 6, num: 45, den: 32, name: '增四度（純律）', en: 'Just tritone' },
    { semitones: 7, num: 3, den: 2, name: '完全五度（純律）', en: 'Just perfect fifth' },
    { semitones: 8, num: 8, den: 5, name: '小六度（純律）', en: 'Just minor sixth' },
    { semitones: 9, num: 5, den: 3, name: '大六度（純律）', en: 'Just major sixth' },
    { semitones: 10, num: 9, den: 5, name: '小七度（純律）', en: 'Just minor seventh' },
    { semitones: 11, num: 15, den: 8, name: '大七度（純律）', en: 'Just major seventh' },
    { semitones: 12, num: 2, den: 1, name: '完全八度', en: 'Octave' }
  ];
  function justIntonationFrequency(rootPitch, pitch, referenceA) {
    var rootFreq = midiToFrequency(rootPitch, referenceA);
    var diff = Math.round(pitch) - Math.round(rootPitch);
    var octaves = Math.floor(diff / 12);
    var within = mod(diff, 12);
    var ratio = JUST_RATIOS[within];
    return rootFreq * Math.pow(2, octaves) * ratio.num / ratio.den;
  }
  function tuningTable(rootPitch, system, referenceA) {
    var out = [];
    var i;
    var pitch;
    for (i = 0; i <= 12; i++) {
      pitch = Math.round(rootPitch) + i;
      out.push({
        semitones: i,
        pitch: pitch,
        name: midiToName(pitch),
        equalFrequency: midiToFrequency(pitch, referenceA),
        justFrequency: justIntonationFrequency(rootPitch, pitch, referenceA),
        ratio: JUST_RATIOS[i].num + '/' + JUST_RATIOS[i].den,
        centsDeviation: ratioToCents(JUST_RATIOS[i].num, JUST_RATIOS[i].den) - i * 100,
        system: system || 'equal'
      });
    }
    return out;
  }
  function pythagoreanFrequency(rootPitch, pitch, referenceA) {
    var rootFreq = midiToFrequency(rootPitch, referenceA);
    var diff = Math.round(pitch) - Math.round(rootPitch);
    var fifths = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];
    var octaves = Math.floor(diff / 12);
    var within = mod(diff, 12);
    var freq = rootFreq * Math.pow(3 / 2, fifths[within]);
    while (freq >= rootFreq * 2) freq /= 2;
    while (freq < rootFreq) freq *= 2;
    return freq * Math.pow(2, octaves);
  }
  function pitchBendSemitones(value, rangeSemitones) {
    var range = isNum(rangeSemitones) ? rangeSemitones : 2;
    return clamp(value, -1, 1) * range;
  }
  function frequencyWithBend(pitch, bend, rangeSemitones, referenceA) {
    return midiToFrequency(pitch + pitchBendSemitones(bend, rangeSemitones), referenceA);
  }

  var INTERVALS = [
    { semitones: 0, name: '完全一度', short: 'P1', en: 'Perfect unison', consonance: 1 },
    { semitones: 1, name: '小二度', short: 'm2', en: 'Minor second', consonance: 0.1 },
    { semitones: 2, name: '大二度', short: 'M2', en: 'Major second', consonance: 0.35 },
    { semitones: 3, name: '小三度', short: 'm3', en: 'Minor third', consonance: 0.8 },
    { semitones: 4, name: '大三度', short: 'M3', en: 'Major third', consonance: 0.85 },
    { semitones: 5, name: '完全四度', short: 'P4', en: 'Perfect fourth', consonance: 0.7 },
    { semitones: 6, name: '增四度／減五度（三全音）', short: 'TT', en: 'Tritone', consonance: 0.15 },
    { semitones: 7, name: '完全五度', short: 'P5', en: 'Perfect fifth', consonance: 0.95 },
    { semitones: 8, name: '小六度', short: 'm6', en: 'Minor sixth', consonance: 0.8 },
    { semitones: 9, name: '大六度', short: 'M6', en: 'Major sixth', consonance: 0.85 },
    { semitones: 10, name: '小七度', short: 'm7', en: 'Minor seventh', consonance: 0.4 },
    { semitones: 11, name: '大七度', short: 'M7', en: 'Major seventh', consonance: 0.3 },
    { semitones: 12, name: '完全八度', short: 'P8', en: 'Perfect octave', consonance: 1 },
    { semitones: 13, name: '小九度', short: 'm9', en: 'Minor ninth', consonance: 0.2 },
    { semitones: 14, name: '大九度', short: 'M9', en: 'Major ninth', consonance: 0.45 },
    { semitones: 15, name: '小十度', short: 'm10', en: 'Minor tenth', consonance: 0.8 },
    { semitones: 16, name: '大十度', short: 'M10', en: 'Major tenth', consonance: 0.85 },
    { semitones: 17, name: '完全十一度', short: 'P11', en: 'Perfect eleventh', consonance: 0.65 },
    { semitones: 18, name: '增十一度', short: '#11', en: 'Augmented eleventh', consonance: 0.5 },
    { semitones: 19, name: '完全十二度', short: 'P12', en: 'Perfect twelfth', consonance: 0.95 },
    { semitones: 21, name: '大十三度', short: 'M13', en: 'Major thirteenth', consonance: 0.8 },
    { semitones: 24, name: '雙八度', short: 'P15', en: 'Double octave', consonance: 1 }
  ];
  function intervalInfo(semitones) {
    var abs = Math.abs(Math.round(semitones));
    var i;
    var base;
    for (i = 0; i < INTERVALS.length; i++) {
      if (INTERVALS[i].semitones === abs) {
        base = INTERVALS[i];
        return {
          semitones: semitones,
          absSemitones: abs,
          name: base.name,
          short: base.short,
          en: base.en,
          consonance: base.consonance,
          direction: semitones > 0 ? '上行' : (semitones < 0 ? '下行' : '同音'),
          simple: abs <= 12,
          compound: abs > 12,
          reduced: mod(abs, 12)
        };
      }
    }
    base = INTERVALS[mod(abs, 12)];
    return {
      semitones: semitones,
      absSemitones: abs,
      name: '複合音程（' + base.name + '）',
      short: base.short,
      en: 'Compound ' + base.en,
      consonance: base.consonance,
      direction: semitones > 0 ? '上行' : '下行',
      simple: false,
      compound: true,
      reduced: mod(abs, 12)
    };
  }
  function intervalBetween(pitchA, pitchB) {
    var info = intervalInfo(Math.round(pitchB) - Math.round(pitchA));
    info.from = midiToName(pitchA);
    info.to = midiToName(pitchB);
    info.cents = info.semitones * 100;
    info.ratio = Math.pow(2, info.semitones / 12);
    return info;
  }
  function invertInterval(semitones) {
    return 12 - mod(Math.abs(Math.round(semitones)), 12);
  }
  function transposePitch(pitch, semitones, options) {
    var opts = options || {};
    var out = Math.round(pitch) + Math.round(semitones);
    if (opts.wrapOctave) {
      while (out > 127) out -= 12;
      while (out < 0) out += 12;
    }
    return clampInt(out, 0, 127);
  }
  function diatonicTransposePitch(pitch, steps, rootPc, scaleId) {
    var scale = getScale(scaleId || 'major');
    var degrees = scalePitchesInRange(rootPc, scaleId || 'major', 0, 127);
    var idx = degrees.indexOf(clampInt(pitch, 0, 127));
    var snapped;
    if (idx < 0) {
      snapped = snapToScale(pitch, rootPc, scaleId || 'major');
      idx = degrees.indexOf(snapped);
    }
    if (idx < 0) return pitch;
    idx = clamp(idx + Math.round(steps), 0, degrees.length - 1);
    return degrees[idx];
  }

  var SCALES = [
    { id: 'major', name: '大調', en: 'Major (Ionian)', family: '教會調式', intervals: [0, 2, 4, 5, 7, 9, 11], mood: '明亮、穩定' },
    { id: 'natural-minor', name: '自然小調', en: 'Natural Minor (Aeolian)', family: '小調', intervals: [0, 2, 3, 5, 7, 8, 10], mood: '憂鬱、柔和' },
    { id: 'harmonic-minor', name: '和聲小調', en: 'Harmonic Minor', family: '小調', intervals: [0, 2, 3, 5, 7, 8, 11], mood: '異國、緊張' },
    { id: 'melodic-minor', name: '旋律小調', en: 'Melodic Minor', family: '小調', intervals: [0, 2, 3, 5, 7, 9, 11], mood: '爵士、流動' },
    { id: 'dorian', name: '多利安調式', en: 'Dorian', family: '教會調式', intervals: [0, 2, 3, 5, 7, 9, 10], mood: '小調但明亮' },
    { id: 'phrygian', name: '弗里吉安調式', en: 'Phrygian', family: '教會調式', intervals: [0, 1, 3, 5, 7, 8, 10], mood: '西班牙、黑暗' },
    { id: 'lydian', name: '利地安調式', en: 'Lydian', family: '教會調式', intervals: [0, 2, 4, 6, 7, 9, 11], mood: '夢幻、漂浮' },
    { id: 'mixolydian', name: '混合利地安調式', en: 'Mixolydian', family: '教會調式', intervals: [0, 2, 4, 5, 7, 9, 10], mood: '藍調搖滾、屬和弦' },
    { id: 'locrian', name: '洛克里安調式', en: 'Locrian', family: '教會調式', intervals: [0, 1, 3, 5, 6, 8, 10], mood: '不穩定、半減' },
    { id: 'major-pentatonic', name: '大調五聲音階', en: 'Major Pentatonic', family: '五聲', intervals: [0, 2, 4, 7, 9], mood: '開朗、民謠' },
    { id: 'minor-pentatonic', name: '小調五聲音階', en: 'Minor Pentatonic', family: '五聲', intervals: [0, 3, 5, 7, 10], mood: '搖滾、藍調基礎' },
    { id: 'blues', name: '藍調音階', en: 'Blues', family: '藍調', intervals: [0, 3, 5, 6, 7, 10], mood: '藍調、粗獷' },
    { id: 'major-blues', name: '大調藍調音階', en: 'Major Blues', family: '藍調', intervals: [0, 2, 3, 4, 7, 9], mood: '鄉村、甜美藍調' },
    { id: 'whole-tone', name: '全音音階', en: 'Whole Tone', family: '對稱', intervals: [0, 2, 4, 6, 8, 10], mood: '朦朧、印象派' },
    { id: 'diminished-whole-half', name: '減音階（全半）', en: 'Diminished W-H', family: '對稱', intervals: [0, 2, 3, 5, 6, 8, 9, 11], mood: '爵士、緊張' },
    { id: 'diminished-half-whole', name: '減音階（半全）', en: 'Diminished H-W', family: '對稱', intervals: [0, 1, 3, 4, 6, 7, 9, 10], mood: '屬和弦、爵士' },
    { id: 'augmented', name: '增音階', en: 'Augmented', family: '對稱', intervals: [0, 3, 4, 7, 8, 11], mood: '奇幻、對稱' },
    { id: 'bebop-dominant', name: 'Bebop 屬音階', en: 'Bebop Dominant', family: '爵士', intervals: [0, 2, 4, 5, 7, 9, 10, 11], mood: 'Bebop 即興' },
    { id: 'bebop-major', name: 'Bebop 大調音階', en: 'Bebop Major', family: '爵士', intervals: [0, 2, 4, 5, 7, 8, 9, 11], mood: 'Bebop 即興' },
    { id: 'bebop-minor', name: 'Bebop 小調音階', en: 'Bebop Minor', family: '爵士', intervals: [0, 2, 3, 5, 7, 9, 10, 11], mood: 'Bebop 即興' },
    { id: 'hungarian-minor', name: '匈牙利小調', en: 'Hungarian Minor', family: '世界', intervals: [0, 2, 3, 6, 7, 8, 11], mood: '吉普賽、戲劇' },
    { id: 'hungarian-major', name: '匈牙利大調', en: 'Hungarian Major', family: '世界', intervals: [0, 3, 4, 6, 7, 9, 10], mood: '吉普賽、明亮' },
    { id: 'persian', name: '波斯音階', en: 'Persian', family: '世界', intervals: [0, 1, 4, 5, 6, 8, 11], mood: '中東、神秘' },
    { id: 'arabic', name: '阿拉伯音階（Hijaz）', en: 'Hijaz', family: '世界', intervals: [0, 1, 4, 5, 7, 8, 10], mood: '中東、佛朗明哥' },
    { id: 'double-harmonic', name: '雙和聲大調', en: 'Double Harmonic', family: '世界', intervals: [0, 1, 4, 5, 7, 8, 11], mood: '拜占庭、異國' },
    { id: 'japanese-in', name: '日本陰音階（都節）', en: 'Japanese In / Miyako-bushi', family: '世界', intervals: [0, 1, 5, 7, 8], mood: '日本傳統、哀愁' },
    { id: 'japanese-sen', name: '日本陽音階（律）', en: 'Japanese Sen / Ritsu', family: '世界', intervals: [0, 2, 5, 7, 9], mood: '日本傳統、平靜' },
    { id: 'hirajoshi', name: '平調子', en: 'Hirajoshi', family: '世界', intervals: [0, 2, 3, 7, 8], mood: '日本、禪意' },
    { id: 'iwato', name: '岩戶音階', en: 'Iwato', family: '世界', intervals: [0, 1, 5, 6, 10], mood: '日本、空靈' },
    { id: 'chinese-gong', name: '中國宮調五聲', en: 'Chinese Gong Pentatonic', family: '五聲', intervals: [0, 2, 4, 7, 9], mood: '華人傳統、宮調' },
    { id: 'chinese-yu', name: '中國羽調五聲', en: 'Chinese Yu Pentatonic', family: '五聲', intervals: [0, 3, 5, 7, 10], mood: '華人傳統、羽調' },
    { id: 'egyptian', name: '埃及五聲音階', en: 'Egyptian Pentatonic', family: '五聲', intervals: [0, 2, 5, 7, 10], mood: '懸置、古文明' },
    { id: 'neapolitan-major', name: '拿坡里大調', en: 'Neapolitan Major', family: '古典', intervals: [0, 1, 3, 5, 7, 9, 11], mood: '古典、戲劇' },
    { id: 'neapolitan-minor', name: '拿坡里小調', en: 'Neapolitan Minor', family: '古典', intervals: [0, 1, 3, 5, 7, 8, 11], mood: '古典、陰暗' },
    { id: 'enigmatic', name: '謎樣音階', en: 'Enigmatic', family: '古典', intervals: [0, 1, 4, 6, 8, 10, 11], mood: '威爾第、奇異' },
    { id: 'prometheus', name: '普羅米修斯音階', en: 'Prometheus', family: '古典', intervals: [0, 2, 4, 6, 9, 10], mood: '史克里亞賓、神秘' },
    { id: 'tritone-scale', name: '三全音音階', en: 'Tritone Scale', family: '對稱', intervals: [0, 1, 4, 6, 7, 10], mood: '爵士、對稱' },
    { id: 'altered', name: '變化音階（Altered）', en: 'Altered / Super Locrian', family: '爵士', intervals: [0, 1, 3, 4, 6, 8, 10], mood: '爵士屬和弦' },
    { id: 'lydian-dominant', name: '利地安屬音階', en: 'Lydian Dominant', family: '爵士', intervals: [0, 2, 4, 6, 7, 9, 10], mood: '爵士、融合' },
    { id: 'lydian-augmented', name: '利地安增音階', en: 'Lydian Augmented', family: '爵士', intervals: [0, 2, 4, 6, 8, 9, 11], mood: '爵士、漂浮' },
    { id: 'phrygian-dominant', name: '弗里吉安屬音階', en: 'Phrygian Dominant', family: '世界', intervals: [0, 1, 4, 5, 7, 8, 10], mood: '佛朗明哥、金屬' },
    { id: 'ukrainian-dorian', name: '烏克蘭多利安', en: 'Ukrainian Dorian', family: '世界', intervals: [0, 2, 3, 6, 7, 9, 10], mood: '東歐民謠' },
    { id: 'spanish-eight', name: '西班牙八音音階', en: 'Spanish Eight-Tone', family: '世界', intervals: [0, 1, 3, 4, 5, 6, 8, 10], mood: '佛朗明哥' },
    { id: 'chromatic', name: '半音音階', en: 'Chromatic', family: '基礎', intervals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], mood: '全部半音' },
    { id: 'kumoi', name: '雲井音階', en: 'Kumoi', family: '世界', intervals: [0, 2, 3, 7, 9], mood: '日本、柔和' },
    { id: 'pelog', name: 'Pelog 音階（近似）', en: 'Pelog (approx.)', family: '世界', intervals: [0, 1, 3, 7, 8], mood: '峇里島甘美朗（示意）' },
    { id: 'balinese', name: '峇里島音階', en: 'Balinese', family: '世界', intervals: [0, 1, 3, 7, 8], mood: '甘美朗（示意）' },
    { id: 'insen', name: '陰旋音階', en: 'Insen', family: '世界', intervals: [0, 1, 5, 7, 10], mood: '日本、冥想' }
  ];
  var SCALE_BY_ID = {};
  (function indexScales() {
    var i;
    for (i = 0; i < SCALES.length; i++) SCALE_BY_ID[SCALES[i].id] = SCALES[i];
  })();
  function getScale(scaleId) {
    return SCALE_BY_ID[scaleId] || SCALES[0];
  }
  function listScales(family) {
    var out = [];
    var i;
    for (i = 0; i < SCALES.length; i++) {
      if (!family || SCALES[i].family === family) {
        out.push({
          id: SCALES[i].id,
          name: SCALES[i].name,
          en: SCALES[i].en,
          family: SCALES[i].family,
          mood: SCALES[i].mood,
          noteCount: SCALES[i].intervals.length,
          intervals: SCALES[i].intervals.slice()
        });
      }
    }
    return out;
  }
  function scalePitchClasses(root, scaleId) {
    var scale = getScale(scaleId);
    var rootPc = parsePitchClass(root);
    var out = [];
    var i;
    for (i = 0; i < scale.intervals.length; i++) {
      out.push(mod(rootPc + scale.intervals[i], 12));
    }
    return out;
  }
  function scaleNotes(rootMidi, scaleId, octaves) {
    var scale = getScale(scaleId);
    var root = clampInt(rootMidi, 0, 127);
    var count = clampInt(numOr(octaves, 1), 1, 8);
    var out = [];
    var o;
    var i;
    var pitch;
    for (o = 0; o < count; o++) {
      for (i = 0; i < scale.intervals.length; i++) {
        pitch = root + o * 12 + scale.intervals[i];
        if (pitch <= 127) out.push(pitch);
      }
    }
    pitch = root + count * 12;
    if (pitch <= 127) out.push(pitch);
    return out;
  }
  function scalePitchesInRange(root, scaleId, low, high) {
    var pcs = scalePitchClasses(root, scaleId);
    var set = {};
    var out = [];
    var i;
    var p;
    for (i = 0; i < pcs.length; i++) set[pcs[i]] = true;
    for (p = clampInt(low, 0, 127); p <= clampInt(high, 0, 127); p++) {
      if (set[pitchClass(p)]) out.push(p);
    }
    return out;
  }
  function isInScale(pitch, root, scaleId) {
    var pcs = scalePitchClasses(root, scaleId);
    return pcs.indexOf(pitchClass(pitch)) >= 0;
  }
  function scaleDegree(pitch, root, scaleId) {
    var pcs = scalePitchClasses(root, scaleId);
    var idx = pcs.indexOf(pitchClass(pitch));
    if (idx < 0) return null;
    return idx + 1;
  }
  function degreeToPitch(degree, rootMidi, scaleId) {
    var scale = getScale(scaleId);
    var n = scale.intervals.length;
    var d = Math.round(degree) - 1;
    var octave = Math.floor(d / n);
    var idx = mod(d, n);
    return clampInt(rootMidi + octave * 12 + scale.intervals[idx], 0, 127);
  }
  function snapToScale(pitch, root, scaleId, direction) {
    var p = clampInt(pitch, 0, 127);
    var candidates = scalePitchesInRange(root, scaleId, 0, 127);
    var best = candidates[0];
    var bestDist = 999;
    var i;
    var dist;
    if (direction === 'up') {
      for (i = 0; i < candidates.length; i++) {
        if (candidates[i] >= p) return candidates[i];
      }
      return candidates[candidates.length - 1];
    }
    if (direction === 'down') {
      for (i = candidates.length - 1; i >= 0; i--) {
        if (candidates[i] <= p) return candidates[i];
      }
      return candidates[0];
    }
    for (i = 0; i < candidates.length; i++) {
      dist = Math.abs(candidates[i] - p);
      if (dist < bestDist) {
        bestDist = dist;
        best = candidates[i];
      }
    }
    return best;
  }
  function snapNotesToScale(notes, root, scaleId, direction) {
    var out = sortNotes(notes);
    var i;
    for (i = 0; i < out.length; i++) {
      out[i].pitch = snapToScale(out[i].pitch, root, scaleId, direction);
    }
    return out;
  }
  function scaleStepPattern(scaleId) {
    var scale = getScale(scaleId);
    var out = [];
    var i;
    var cur;
    var next;
    for (i = 0; i < scale.intervals.length; i++) {
      cur = scale.intervals[i];
      next = i + 1 < scale.intervals.length ? scale.intervals[i + 1] : 12;
      out.push(next - cur);
    }
    return out;
  }
  function modesOfScale(scaleId) {
    var scale = getScale(scaleId);
    var out = [];
    var start;
    var i;
    var intervals;
    var base;
    for (start = 0; start < scale.intervals.length; start++) {
      intervals = [];
      base = scale.intervals[start];
      for (i = 0; i < scale.intervals.length; i++) {
        intervals.push(mod(scale.intervals[(start + i) % scale.intervals.length] - base, 12));
      }
      intervals.sort(function (a, b) { return a - b; });
      out.push({
        degree: start + 1,
        intervals: intervals,
        matchingScale: findScaleByIntervals(intervals)
      });
    }
    return out;
  }
  function findScaleByIntervals(intervals) {
    var key = intervals.slice().sort(function (a, b) { return a - b; }).join(',');
    var i;
    for (i = 0; i < SCALES.length; i++) {
      if (SCALES[i].intervals.join(',') === key) return SCALES[i].id;
    }
    return null;
  }
  function relativeMajor(rootPc) {
    return mod(parsePitchClass(rootPc) + 3, 12);
  }
  function relativeMinor(rootPc) {
    return mod(parsePitchClass(rootPc) + 9, 12);
  }
  function parallelScale(rootPc, scaleId) {
    if (scaleId === 'major') return { root: parsePitchClass(rootPc), scaleId: 'natural-minor' };
    if (scaleId === 'natural-minor') return { root: parsePitchClass(rootPc), scaleId: 'major' };
    return { root: parsePitchClass(rootPc), scaleId: scaleId };
  }

  var CHORD_TYPES = [
    { id: 'maj', symbol: '', name: '大三和弦', en: 'Major triad', intervals: [0, 4, 7], family: '三和弦' },
    { id: 'min', symbol: 'm', name: '小三和弦', en: 'Minor triad', intervals: [0, 3, 7], family: '三和弦' },
    { id: 'dim', symbol: 'dim', name: '減三和弦', en: 'Diminished triad', intervals: [0, 3, 6], family: '三和弦' },
    { id: 'aug', symbol: 'aug', name: '增三和弦', en: 'Augmented triad', intervals: [0, 4, 8], family: '三和弦' },
    { id: 'sus2', symbol: 'sus2', name: '掛留二和弦', en: 'Suspended 2nd', intervals: [0, 2, 7], family: '掛留' },
    { id: 'sus4', symbol: 'sus4', name: '掛留四和弦', en: 'Suspended 4th', intervals: [0, 5, 7], family: '掛留' },
    { id: 'power', symbol: '5', name: '強力和弦', en: 'Power chord', intervals: [0, 7], family: '三和弦' },
    { id: 'maj7', symbol: 'maj7', name: '大七和弦', en: 'Major 7th', intervals: [0, 4, 7, 11], family: '七和弦' },
    { id: 'min7', symbol: 'm7', name: '小七和弦', en: 'Minor 7th', intervals: [0, 3, 7, 10], family: '七和弦' },
    { id: 'dom7', symbol: '7', name: '屬七和弦', en: 'Dominant 7th', intervals: [0, 4, 7, 10], family: '七和弦' },
    { id: 'minmaj7', symbol: 'mMaj7', name: '小大七和弦', en: 'Minor-major 7th', intervals: [0, 3, 7, 11], family: '七和弦' },
    { id: 'halfdim7', symbol: 'm7b5', name: '半減七和弦', en: 'Half-diminished 7th', intervals: [0, 3, 6, 10], family: '七和弦' },
    { id: 'dim7', symbol: 'dim7', name: '減七和弦', en: 'Diminished 7th', intervals: [0, 3, 6, 9], family: '七和弦' },
    { id: 'aug7', symbol: 'aug7', name: '增七和弦', en: 'Augmented 7th', intervals: [0, 4, 8, 10], family: '七和弦' },
    { id: 'augmaj7', symbol: 'augMaj7', name: '增大七和弦', en: 'Augmented major 7th', intervals: [0, 4, 8, 11], family: '七和弦' },
    { id: 'maj6', symbol: '6', name: '大六和弦', en: 'Major 6th', intervals: [0, 4, 7, 9], family: '六和弦' },
    { id: 'min6', symbol: 'm6', name: '小六和弦', en: 'Minor 6th', intervals: [0, 3, 7, 9], family: '六和弦' },
    { id: 'add9', symbol: 'add9', name: '加九和弦', en: 'Add 9', intervals: [0, 4, 7, 14], family: '加音' },
    { id: 'minadd9', symbol: 'madd9', name: '小加九和弦', en: 'Minor add 9', intervals: [0, 3, 7, 14], family: '加音' },
    { id: 'add11', symbol: 'add11', name: '加十一和弦', en: 'Add 11', intervals: [0, 4, 7, 17], family: '加音' },
    { id: 'maj9', symbol: 'maj9', name: '大九和弦', en: 'Major 9th', intervals: [0, 4, 7, 11, 14], family: '延伸' },
    { id: 'min9', symbol: 'm9', name: '小九和弦', en: 'Minor 9th', intervals: [0, 3, 7, 10, 14], family: '延伸' },
    { id: 'dom9', symbol: '9', name: '屬九和弦', en: 'Dominant 9th', intervals: [0, 4, 7, 10, 14], family: '延伸' },
    { id: 'dom7b9', symbol: '7b9', name: '屬七降九和弦', en: 'Dominant 7b9', intervals: [0, 4, 7, 10, 13], family: '變化' },
    { id: 'dom7s9', symbol: '7#9', name: '屬七升九和弦', en: 'Dominant 7#9', intervals: [0, 4, 7, 10, 15], family: '變化' },
    { id: 'maj11', symbol: 'maj11', name: '大十一和弦', en: 'Major 11th', intervals: [0, 4, 7, 11, 14, 17], family: '延伸' },
    { id: 'min11', symbol: 'm11', name: '小十一和弦', en: 'Minor 11th', intervals: [0, 3, 7, 10, 14, 17], family: '延伸' },
    { id: 'dom11', symbol: '11', name: '屬十一和弦', en: 'Dominant 11th', intervals: [0, 4, 7, 10, 14, 17], family: '延伸' },
    { id: 'maj13', symbol: 'maj13', name: '大十三和弦', en: 'Major 13th', intervals: [0, 4, 7, 11, 14, 21], family: '延伸' },
    { id: 'min13', symbol: 'm13', name: '小十三和弦', en: 'Minor 13th', intervals: [0, 3, 7, 10, 14, 21], family: '延伸' },
    { id: 'dom13', symbol: '13', name: '屬十三和弦', en: 'Dominant 13th', intervals: [0, 4, 7, 10, 14, 21], family: '延伸' },
    { id: 'dom7s11', symbol: '7#11', name: '屬七升十一和弦', en: 'Dominant 7#11', intervals: [0, 4, 7, 10, 18], family: '變化' },
    { id: 'maj7s11', symbol: 'maj7#11', name: '大七升十一和弦', en: 'Major 7#11', intervals: [0, 4, 7, 11, 18], family: '變化' },
    { id: 'dom7b13', symbol: '7b13', name: '屬七降十三和弦', en: 'Dominant 7b13', intervals: [0, 4, 7, 10, 20], family: '變化' },
    { id: 'sus4add9', symbol: 'sus4add9', name: '掛四加九和弦', en: 'Sus4 add9', intervals: [0, 5, 7, 14], family: '掛留' },
    { id: 'quartal', symbol: 'quartal', name: '四度和弦', en: 'Quartal chord', intervals: [0, 5, 10, 15], family: '現代' },
    { id: 'quintal', symbol: 'quintal', name: '五度和弦', en: 'Quintal chord', intervals: [0, 7, 14, 21], family: '現代' },
    { id: 'cluster', symbol: 'cluster', name: '音簇和弦', en: 'Cluster', intervals: [0, 1, 2, 3], family: '現代' },
    { id: 'lydian-chord', symbol: 'maj7#11add9', name: '利地安和弦', en: 'Lydian chord', intervals: [0, 4, 11, 14, 18], family: '現代' },
    { id: 'so-what', symbol: 'm11quartal', name: 'So What 和弦', en: 'So What chord', intervals: [0, 5, 10, 15, 19], family: '現代' },
    { id: 'hendrix', symbol: '7#9', name: 'Hendrix 和弦', en: 'Hendrix chord', intervals: [0, 4, 10, 15], family: '變化' },
    { id: 'mu', symbol: 'mu', name: 'Mu 和弦', en: 'Mu chord', intervals: [0, 2, 4, 7], family: '現代' },
    { id: 'dream', symbol: 'maj7sus2', name: '夢幻和弦', en: 'Dream chord', intervals: [0, 2, 6, 11], family: '現代' },
    { id: 'petrushka', symbol: 'petrushka', name: 'Petrushka 和弦', en: 'Petrushka chord', intervals: [0, 1, 4, 6, 7, 10], family: '現代' },
    { id: 'mystic', symbol: 'mystic', name: '神秘和弦', en: 'Mystic chord', intervals: [0, 6, 10, 16, 21, 26], family: '現代' },
    { id: 'viennese', symbol: 'viennese', name: '維也納三和弦', en: 'Viennese trichord', intervals: [0, 1, 6], family: '現代' },
    { id: 'italian6', symbol: 'It+6', name: '義大利增六和弦', en: 'Italian augmented sixth', intervals: [0, 4, 10], family: '古典' },
    { id: 'french6', symbol: 'Fr+6', name: '法國增六和弦', en: 'French augmented sixth', intervals: [0, 4, 6, 10], family: '古典' },
    { id: 'german6', symbol: 'Ger+6', name: '德國增六和弦', en: 'German augmented sixth', intervals: [0, 4, 7, 10], family: '古典' },
    { id: 'neapolitan', symbol: 'N6', name: '拿坡里六和弦', en: 'Neapolitan sixth', intervals: [0, 4, 7], family: '古典' },
    { id: 'minmaj9', symbol: 'mMaj9', name: '小大九和弦', en: 'Minor-major 9th', intervals: [0, 3, 7, 11, 14], family: '延伸' },
    { id: 'halfdim9', symbol: 'm9b5', name: '半減九和弦', en: 'Half-diminished 9th', intervals: [0, 3, 6, 10, 14], family: '延伸' },
    { id: 'dimMaj7', symbol: 'dimMaj7', name: '減大七和弦', en: 'Diminished major 7th', intervals: [0, 3, 6, 11], family: '七和弦' },
    { id: 'maj7b5', symbol: 'maj7b5', name: '大七降五和弦', en: 'Major 7b5', intervals: [0, 4, 6, 11], family: '變化' },
    { id: 'dom7b5', symbol: '7b5', name: '屬七降五和弦', en: 'Dominant 7b5', intervals: [0, 4, 6, 10], family: '變化' },
    { id: 'dom7s5', symbol: '7#5', name: '屬七升五和弦', en: 'Dominant 7#5', intervals: [0, 4, 8, 10], family: '變化' }
  ];
  var CHORD_BY_ID = {};
  (function indexChords() {
    var i;
    for (i = 0; i < CHORD_TYPES.length; i++) CHORD_BY_ID[CHORD_TYPES[i].id] = CHORD_TYPES[i];
  })();
  function getChordType(chordId) {
    return CHORD_BY_ID[chordId] || CHORD_TYPES[0];
  }
  function listChordTypes(family) {
    var out = [];
    var i;
    for (i = 0; i < CHORD_TYPES.length; i++) {
      if (!family || CHORD_TYPES[i].family === family) {
        out.push({
          id: CHORD_TYPES[i].id,
          symbol: CHORD_TYPES[i].symbol,
          name: CHORD_TYPES[i].name,
          en: CHORD_TYPES[i].en,
          family: CHORD_TYPES[i].family,
          intervals: CHORD_TYPES[i].intervals.slice()
        });
      }
    }
    return out;
  }
  function chordPitches(rootMidi, chordId, options) {
    var opts = options || {};
    var type = getChordType(chordId);
    var root = clampInt(rootMidi, 0, 127);
    var out = [];
    var i;
    var pitch;
    for (i = 0; i < type.intervals.length; i++) {
      pitch = root + type.intervals[i];
      if (opts.foldExtensions && pitch > root + 11 && i >= 3) pitch -= 12;
      if (pitch >= 0 && pitch <= 127) out.push(pitch);
    }
    out = uniqueSorted(out);
    if (opts.inversion) out = invertChord(out, opts.inversion);
    if (opts.octaveDoubleRoot && root + 12 <= 127) out.push(root + 12);
    if (opts.bassPitch != null) {
      out = out.filter(function (p) { return pitchClass(p) !== pitchClass(opts.bassPitch) || p >= opts.bassPitch; });
      out.unshift(clampInt(opts.bassPitch, 0, 127));
      out = uniqueSorted(out);
    }
    return out;
  }
  function chordSymbol(rootPc, chordId, bassPc) {
    var type = getChordType(chordId);
    var symbol = NOTE_NAMES_SHARP[parsePitchClass(rootPc)] + type.symbol;
    if (bassPc != null && pitchClass(bassPc) !== parsePitchClass(rootPc)) {
      symbol += '/' + NOTE_NAMES_SHARP[pitchClass(bassPc)];
    }
    return symbol;
  }
  function chordName(rootPc, chordId, bassPc) {
    var type = getChordType(chordId);
    var name = NOTE_NAMES_SHARP[parsePitchClass(rootPc)] + ' ' + type.name;
    if (bassPc != null && pitchClass(bassPc) !== parsePitchClass(rootPc)) {
      name += '（低音 ' + NOTE_NAMES_SHARP[pitchClass(bassPc)] + '）';
    }
    return name;
  }
  function parseChordSymbol(symbol) {
    if (typeof symbol !== 'string') return null;
    var text = symbol.trim();
    var slash = text.split('/');
    var main = slash[0];
    var match = /^([A-G])(#|b)?(.*)$/.exec(main);
    var rootPc;
    var suffix;
    var i;
    var best = null;
    if (!match) return null;
    rootPc = LETTER_PC[match[1]];
    if (match[2] === '#') rootPc += 1;
    if (match[2] === 'b') rootPc -= 1;
    rootPc = mod(rootPc, 12);
    suffix = match[3] || '';
    if (suffix === 'M7') suffix = 'maj7';
    if (suffix === '△7') suffix = 'maj7';
    if (suffix === 'ø7') suffix = 'm7b5';
    if (suffix === '°7') suffix = 'dim7';
    if (suffix === '°') suffix = 'dim';
    if (suffix === '+') suffix = 'aug';
    if (suffix === '-') suffix = 'm';
    for (i = 0; i < CHORD_TYPES.length; i++) {
      if (CHORD_TYPES[i].symbol === suffix) {
        best = CHORD_TYPES[i];
        break;
      }
    }
    if (!best) return null;
    return {
      rootPc: rootPc,
      rootName: NOTE_NAMES_SHARP[rootPc],
      chordId: best.id,
      symbol: chordSymbol(rootPc, best.id, slash[1] ? parsePitchClass(slash[1]) : null),
      name: chordName(rootPc, best.id, slash[1] ? parsePitchClass(slash[1]) : null),
      bassPc: slash[1] ? parsePitchClass(slash[1]) : rootPc,
      intervals: best.intervals.slice()
    };
  }
  function invertChord(pitches, inversion) {
    var out = uniqueSorted(pitches.slice());
    var steps = Math.round(numOr(inversion, 0));
    var i;
    var moved;
    if (!out.length) return out;
    steps = mod(steps, out.length);
    for (i = 0; i < steps; i++) {
      moved = out.shift() + 12;
      if (moved <= 127) out.push(moved);
      out.sort(function (a, b) { return a - b; });
    }
    return out;
  }
  function chordInversionName(inversion, noteCount) {
    var names = ['原位', '第一轉位', '第二轉位', '第三轉位', '第四轉位', '第五轉位'];
    var idx = mod(Math.round(inversion || 0), Math.max(1, noteCount || 3));
    return names[idx] || ('第' + idx + '轉位');
  }
  function dropVoicing(pitches, drop) {
    var sorted = uniqueSorted(pitches.slice()).sort(function (a, b) { return b - a; });
    var idx = clampInt(numOr(drop, 2), 2, Math.max(2, sorted.length));
    var out;
    if (sorted.length < idx) return uniqueSorted(pitches.slice());
    sorted[idx - 1] -= 12;
    out = sorted.filter(function (p) { return p >= 0 && p <= 127; });
    return uniqueSorted(out);
  }
  function drop2Voicing(pitches) {
    return dropVoicing(pitches, 2);
  }
  function drop3Voicing(pitches) {
    return dropVoicing(pitches, 3);
  }
  function openVoicing(pitches) {
    var sorted = uniqueSorted(pitches.slice());
    var out = [];
    var i;
    for (i = 0; i < sorted.length; i++) {
      out.push(i % 2 === 1 ? sorted[i] + 12 : sorted[i]);
    }
    return uniqueSorted(out.filter(function (p) { return p <= 127; }));
  }
  function closedVoicing(pitches) {
    var pcs = uniqueSorted(pitches.map(pitchClass));
    var root = Math.min.apply(null, pitches);
    var out = [];
    var i;
    var p;
    for (i = 0; i < pcs.length; i++) {
      p = root + mod(pcs[i] - pitchClass(root), 12);
      out.push(p);
    }
    return uniqueSorted(out);
  }
  function spreadVoicing(pitches, low, high) {
    var sorted = uniqueSorted(pitches.slice());
    var lo = clampInt(numOr(low, 36), 0, 127);
    var hi = clampInt(numOr(high, 84), lo, 127);
    var out = [];
    var i;
    var target;
    var pc;
    var p;
    var best;
    var bestDist;
    for (i = 0; i < sorted.length; i++) {
      target = sorted.length === 1 ? (lo + hi) / 2 : lo + (hi - lo) * i / (sorted.length - 1);
      pc = pitchClass(sorted[i]);
      best = null;
      bestDist = 999;
      for (p = lo; p <= hi; p++) {
        if (pitchClass(p) === pc && Math.abs(p - target) < bestDist) {
          bestDist = Math.abs(p - target);
          best = p;
        }
      }
      if (best != null && out.indexOf(best) < 0) out.push(best);
    }
    return uniqueSorted(out);
  }
  function shellVoicing(rootMidi, chordId) {
    var type = getChordType(chordId);
    var root = clampInt(rootMidi, 0, 127);
    var wanted = [];
    var i;
    var iv;
    wanted.push(root);
    for (i = 0; i < type.intervals.length; i++) {
      iv = mod(type.intervals[i], 12);
      if (iv === 3 || iv === 4 || iv === 10 || iv === 11) wanted.push(root + type.intervals[i]);
    }
    return uniqueSorted(wanted.filter(function (p) { return p <= 127; }));
  }
  function rootlessVoicing(rootMidi, chordId) {
    return chordPitches(rootMidi, chordId).filter(function (p) {
      return pitchClass(p) !== pitchClass(rootMidi);
    });
  }
  function upperStructure(rootMidi, chordId, upperRootOffset, upperChordId) {
    var lower = shellVoicing(rootMidi, chordId);
    var upper = chordPitches(rootMidi + 12 + numOr(upperRootOffset, 0), upperChordId || 'maj');
    return uniqueSorted(lower.concat(upper));
  }
  function identifyChord(pitches) {
    var clean = uniqueSorted((pitches || []).map(function (p) { return clampInt(p, 0, 127); }));
    var pcs = uniqueSorted(clean.map(pitchClass));
    var bassPc = clean.length ? pitchClass(clean[0]) : null;
    var results = [];
    var rootPc;
    var i;
    var j;
    var type;
    var typePcs;
    var score;
    var missing;
    var extra;
    if (!pcs.length) return [];
    for (rootPc = 0; rootPc < 12; rootPc++) {
      for (i = 0; i < CHORD_TYPES.length; i++) {
        type = CHORD_TYPES[i];
        typePcs = uniqueSorted(type.intervals.map(function (iv) { return mod(rootPc + iv, 12); }));
        missing = 0;
        extra = 0;
        for (j = 0; j < typePcs.length; j++) {
          if (pcs.indexOf(typePcs[j]) < 0) missing += 1;
        }
        for (j = 0; j < pcs.length; j++) {
          if (typePcs.indexOf(pcs[j]) < 0) extra += 1;
        }
        if (extra > 0) continue;
        if (missing > 1) continue;
        if (pcs.indexOf(rootPc) < 0 && missing > 0) continue;
        score = 100 - missing * 18 - Math.abs(typePcs.length - pcs.length) * 4;
        if (bassPc === rootPc) score += 8;
        if (type.family === '三和弦' || type.family === '七和弦') score += 3;
        results.push({
          rootPc: rootPc,
          rootName: NOTE_NAMES_SHARP[rootPc],
          chordId: type.id,
          symbol: chordSymbol(rootPc, type.id, bassPc),
          name: chordName(rootPc, type.id, bassPc),
          bassPc: bassPc,
          inversion: typePcs.indexOf(bassPc),
          inversionName: chordInversionName(typePcs.indexOf(bassPc), typePcs.length),
          missingTones: missing,
          score: score,
          pitchClasses: pcs.slice()
        });
      }
    }
    results.sort(function (a, b) { return b.score - a.score; });
    return results.slice(0, 8);
  }
  function bestChordName(pitches) {
    var found = identifyChord(pitches);
    return found.length ? found[0].symbol : '未知和弦';
  }
  function chordTension(pitches) {
    var pcs = uniqueSorted((pitches || []).map(pitchClass));
    var tension = 0;
    var i;
    var j;
    var diff;
    for (i = 0; i < pcs.length; i++) {
      for (j = i + 1; j < pcs.length; j++) {
        diff = mod(pcs[j] - pcs[i], 12);
        if (diff === 1 || diff === 11) tension += 3;
        else if (diff === 6) tension += 2.5;
        else if (diff === 2 || diff === 10) tension += 1.2;
        else if (diff === 5) tension += 0.5;
      }
    }
    return Math.round(tension * 100) / 100;
  }
  function chordFromScaleDegree(rootMidi, scaleId, degree, chordSize) {
    var scale = getScale(scaleId);
    var size = clampInt(numOr(chordSize, 3), 2, 7);
    var out = [];
    var i;
    var deg;
    for (i = 0; i < size; i++) {
      deg = Math.round(degree) + i * 2;
      out.push(degreeToPitch(deg, rootMidi, scaleId));
    }
    return {
      degree: Math.round(degree),
      pitches: out,
      identified: identifyChord(out),
      scaleId: scale.id
    };
  }
  function diatonicChords(rootMidi, scaleId, chordSize) {
    var scale = getScale(scaleId);
    var out = [];
    var degree;
    var built;
    var best;
    for (degree = 1; degree <= scale.intervals.length; degree++) {
      built = chordFromScaleDegree(rootMidi, scaleId, degree, chordSize || 3);
      best = built.identified[0] || null;
      out.push({
        degree: degree,
        roman: romanForDegree(degree, best ? best.chordId : 'maj', scaleId),
        pitches: built.pitches,
        symbol: best ? best.symbol : '?',
        name: best ? best.name : '未知和弦',
        chordId: best ? best.chordId : null,
        rootPc: pitchClass(built.pitches[0]),
        function: harmonicFunction(degree, scaleId)
      });
    }
    return out;
  }
  var ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
  function romanForDegree(degree, chordId, scaleId) {
    var base = ROMAN[clampInt(degree, 1, 8) - 1] || 'I';
    var type = getChordType(chordId || 'maj');
    var minorLike = ['min', 'min7', 'min9', 'min11', 'min13', 'min6', 'minmaj7', 'dim', 'dim7', 'halfdim7'].indexOf(type.id) >= 0;
    var suffix = '';
    if (minorLike) base = base.toLowerCase();
    if (type.id === 'dim' || type.id === 'dim7') suffix = '°';
    if (type.id === 'halfdim7') suffix = 'ø';
    if (type.id === 'aug' || type.id === 'aug7') suffix = '+';
    if (type.id === 'dom7' || type.id === 'min7' || type.id === 'maj7') suffix += '7';
    if (type.id === 'maj7') suffix = 'maj7';
    if (type.id === 'minmaj7') suffix = 'maj7';
    return base + suffix;
  }
  function harmonicFunction(degree, scaleId) {
    var d = Math.round(degree);
    if (scaleId === 'natural-minor' || scaleId === 'harmonic-minor' || scaleId === 'melodic-minor') {
      if (d === 1) return '主功能（Tonic）';
      if (d === 4 || d === 2 || d === 6) return '下屬功能（Subdominant）';
      if (d === 5 || d === 7) return '屬功能（Dominant）';
      return '中介功能';
    }
    if (d === 1 || d === 3 || d === 6) return '主功能（Tonic）';
    if (d === 2 || d === 4) return '下屬功能（Subdominant）';
    if (d === 5 || d === 7) return '屬功能（Dominant）';
    return '中介功能';
  }
  function analyzeChordInKey(pitches, keyRootPc, scaleId) {
    var found = identifyChord(pitches);
    var best = found[0] || null;
    var scalePcs;
    var degree;
    if (!best) return null;
    scalePcs = scalePitchClasses(keyRootPc, scaleId || 'major');
    degree = scalePcs.indexOf(best.rootPc);
    return {
      chord: best,
      degree: degree >= 0 ? degree + 1 : null,
      roman: degree >= 0 ? romanForDegree(degree + 1, best.chordId, scaleId) : '借用／調外和弦',
      function: degree >= 0 ? harmonicFunction(degree + 1, scaleId) : '調外色彩',
      diatonic: degree >= 0 && best.pitchClasses.every(function (pc) { return scalePcs.indexOf(pc) >= 0; }),
      keyName: NOTE_NAMES_SHARP[parsePitchClass(keyRootPc)] + ' ' + getScale(scaleId || 'major').name
    };
  }
  function borrowedChords(keyRootPc) {
    var root = parsePitchClass(keyRootPc);
    var defs = [
      { offset: 3, chordId: 'maj', roman: 'bIII', label: '借用 bIII' },
      { offset: 5, chordId: 'min', roman: 'iv', label: '借用 iv' },
      { offset: 8, chordId: 'maj', roman: 'bVI', label: '借用 bVI' },
      { offset: 10, chordId: 'maj', roman: 'bVII', label: '借用 bVII' },
      { offset: 1, chordId: 'maj', roman: 'bII', label: '拿坡里 bII' },
      { offset: 2, chordId: 'halfdim7', roman: 'iiø7', label: '借用 iiø7' }
    ];
    return defs.map(function (d) {
      var pc = mod(root + d.offset, 12);
      return {
        roman: d.roman,
        label: d.label,
        rootPc: pc,
        chordId: d.chordId,
        symbol: chordSymbol(pc, d.chordId),
        name: chordName(pc, d.chordId)
      };
    });
  }
  function secondaryDominant(targetDegree, keyRootPc, scaleId) {
    var scale = getScale(scaleId || 'major');
    var degree = clampInt(targetDegree, 1, scale.intervals.length);
    var targetPc = mod(parsePitchClass(keyRootPc) + scale.intervals[degree - 1], 12);
    var domPc = mod(targetPc + 7, 12);
    return {
      roman: 'V/' + ROMAN[degree - 1],
      rootPc: domPc,
      chordId: 'dom7',
      symbol: chordSymbol(domPc, 'dom7'),
      name: chordName(domPc, 'dom7'),
      resolvesToPc: targetPc,
      label: '副屬和弦，解決至 ' + ROMAN[degree - 1] + ' 級'
    };
  }
  function tritoneSubstitution(chordRootPc) {
    var subPc = mod(parsePitchClass(chordRootPc) + 6, 12);
    return {
      rootPc: subPc,
      chordId: 'dom7',
      symbol: chordSymbol(subPc, 'dom7'),
      name: chordName(subPc, 'dom7'),
      label: '三全音替代（Tritone Substitution）'
    };
  }

  var CIRCLE_OF_FIFTHS = [
    { pc: 0, major: 'C', minor: 'Am', sharps: 0, flats: 0, signature: '無升降記號' },
    { pc: 7, major: 'G', minor: 'Em', sharps: 1, flats: 0, signature: '1 個升記號' },
    { pc: 2, major: 'D', minor: 'Bm', sharps: 2, flats: 0, signature: '2 個升記號' },
    { pc: 9, major: 'A', minor: 'F#m', sharps: 3, flats: 0, signature: '3 個升記號' },
    { pc: 4, major: 'E', minor: 'C#m', sharps: 4, flats: 0, signature: '4 個升記號' },
    { pc: 11, major: 'B', minor: 'G#m', sharps: 5, flats: 0, signature: '5 個升記號' },
    { pc: 6, major: 'F#', minor: 'D#m', sharps: 6, flats: 0, signature: '6 個升記號' },
    { pc: 1, major: 'Db', minor: 'Bbm', sharps: 0, flats: 5, signature: '5 個降記號' },
    { pc: 8, major: 'Ab', minor: 'Fm', sharps: 0, flats: 4, signature: '4 個降記號' },
    { pc: 3, major: 'Eb', minor: 'Cm', sharps: 0, flats: 3, signature: '3 個降記號' },
    { pc: 10, major: 'Bb', minor: 'Gm', sharps: 0, flats: 2, signature: '2 個降記號' },
    { pc: 5, major: 'F', minor: 'Dm', sharps: 0, flats: 1, signature: '1 個降記號' }
  ];
  function circleOfFifths() {
    return CIRCLE_OF_FIFTHS.map(function (entry, i) {
      return {
        position: i,
        pc: entry.pc,
        major: entry.major,
        minor: entry.minor,
        sharps: entry.sharps,
        flats: entry.flats,
        signature: entry.signature,
        dominant: CIRCLE_OF_FIFTHS[mod(i + 1, 12)].major,
        subdominant: CIRCLE_OF_FIFTHS[mod(i - 1, 12)].major
      };
    });
  }
  function keySignature(rootPc, mode) {
    var pc = parsePitchClass(rootPc);
    var i;
    var entry;
    if (mode === 'minor' || mode === 'natural-minor') pc = relativeMajor(pc);
    for (i = 0; i < CIRCLE_OF_FIFTHS.length; i++) {
      if (CIRCLE_OF_FIFTHS[i].pc === pc) {
        entry = CIRCLE_OF_FIFTHS[i];
        return {
          rootPc: parsePitchClass(rootPc),
          majorPc: pc,
          major: entry.major,
          minor: entry.minor,
          sharps: entry.sharps,
          flats: entry.flats,
          signature: entry.signature,
          preferFlats: entry.flats > 0
        };
      }
    }
    return null;
  }
  function fifthsDistance(pcA, pcB) {
    var posA = -1;
    var posB = -1;
    var i;
    for (i = 0; i < CIRCLE_OF_FIFTHS.length; i++) {
      if (CIRCLE_OF_FIFTHS[i].pc === parsePitchClass(pcA)) posA = i;
      if (CIRCLE_OF_FIFTHS[i].pc === parsePitchClass(pcB)) posB = i;
    }
    if (posA < 0 || posB < 0) return null;
    return Math.min(mod(posB - posA, 12), mod(posA - posB, 12));
  }
  function neighboringKeys(rootPc, mode) {
    var sig = keySignature(rootPc, mode);
    var idx = 0;
    var i;
    for (i = 0; i < CIRCLE_OF_FIFTHS.length; i++) {
      if (CIRCLE_OF_FIFTHS[i].pc === sig.majorPc) idx = i;
    }
    return {
      tonicMajor: CIRCLE_OF_FIFTHS[idx].major,
      relativeMinor: CIRCLE_OF_FIFTHS[idx].minor,
      dominantMajor: CIRCLE_OF_FIFTHS[mod(idx + 1, 12)].major,
      subdominantMajor: CIRCLE_OF_FIFTHS[mod(idx - 1, 12)].major,
      dominantMinor: CIRCLE_OF_FIFTHS[mod(idx + 1, 12)].minor,
      subdominantMinor: CIRCLE_OF_FIFTHS[mod(idx - 1, 12)].minor
    };
  }
  function modulationSuggestions(rootPc, scaleId) {
    var root = parsePitchClass(rootPc);
    var isMinor = /minor/.test(scaleId || '');
    var suggestions = [];
    function add(targetPc, targetScale, label, method) {
      suggestions.push({
        rootPc: mod(targetPc, 12),
        rootName: NOTE_NAMES_SHARP[mod(targetPc, 12)],
        scaleId: targetScale,
        scaleName: getScale(targetScale).name,
        label: label,
        method: method,
        fifthsDistance: fifthsDistance(root, targetPc)
      });
    }
    if (isMinor) {
      add(relativeMajor(root), 'major', '關係大調', '共用調號，最自然');
      add(root, 'major', '同主音大調', '皮卡第終止／色彩轉換');
      add(root + 7, 'natural-minor', '屬調小調', '經 V 級或副屬和弦');
      add(root + 5, 'natural-minor', '下屬調小調', '經 iv 級');
      add(root + 3, 'major', 'bIII 大調', '小調常見段落轉調');
    } else {
      add(relativeMinor(root), 'natural-minor', '關係小調', '共用調號，最自然');
      add(root, 'natural-minor', '同主音小調', '借用和弦銜接');
      add(root + 7, 'major', '屬調', '把 V 級當新主和弦');
      add(root + 5, 'major', '下屬調', '經 IV 級');
      add(root + 2, 'major', '上行全音轉調', '流行歌最後副歌升調');
      add(root + 1, 'major', '上行半音轉調', '戲劇性升調');
      add(root + 9, 'dorian', 'VI 級多利安', '調式互換');
    }
    return suggestions;
  }
  function pivotChords(fromRootPc, fromScaleId, toRootPc, toScaleId) {
    var from = diatonicChords(60 + parsePitchClass(fromRootPc), fromScaleId || 'major', 3);
    var to = diatonicChords(60 + parsePitchClass(toRootPc), toScaleId || 'major', 3);
    var out = [];
    var i;
    var j;
    for (i = 0; i < from.length; i++) {
      for (j = 0; j < to.length; j++) {
        if (from[i].symbol === to[j].symbol) {
          out.push({
            symbol: from[i].symbol,
            fromRoman: from[i].roman,
            toRoman: to[j].roman,
            label: '共同和弦：舊調 ' + from[i].roman + ' = 新調 ' + to[j].roman
          });
        }
      }
    }
    return out;
  }

  var KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  var KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  function pitchClassHistogram(notes, options) {
    var opts = options || {};
    var hist = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    var i;
    var note;
    var weight;
    if (!Array.isArray(notes)) return hist;
    for (i = 0; i < notes.length; i++) {
      note = notes[i];
      if (isNum(note)) {
        hist[pitchClass(note)] += 1;
      } else if (note && isNum(note.pitch)) {
        weight = 1;
        if (opts.weightByLength) weight *= Math.max(0.05, numOr(note.length, 0.25));
        if (opts.weightByVelocity) weight *= clamp(numOr(note.velocity, 96), 1, 127) / 96;
        hist[pitchClass(note.pitch)] += weight;
      }
    }
    return hist;
  }
  function correlation(a, b) {
    var n = a.length;
    var meanA = 0;
    var meanB = 0;
    var i;
    var num = 0;
    var denA = 0;
    var denB = 0;
    for (i = 0; i < n; i++) {
      meanA += a[i];
      meanB += b[i];
    }
    meanA /= n;
    meanB /= n;
    for (i = 0; i < n; i++) {
      num += (a[i] - meanA) * (b[i] - meanB);
      denA += (a[i] - meanA) * (a[i] - meanA);
      denB += (b[i] - meanB) * (b[i] - meanB);
    }
    if (denA === 0 || denB === 0) return 0;
    return num / Math.sqrt(denA * denB);
  }
  function rotateProfile(profile, rootPc) {
    var out = [];
    var i;
    for (i = 0; i < 12; i++) out.push(profile[mod(i - rootPc, 12)]);
    return out;
  }
  function detectKey(notes, options) {
    var opts = options || {};
    var hist = pitchClassHistogram(notes, {
      weightByLength: opts.weightByLength !== false,
      weightByVelocity: !!opts.weightByVelocity
    });
    var results = [];
    var rootPc;
    var scoreMajor;
    var scoreMinor;
    var total = hist.reduce(function (a, b) { return a + b; }, 0);
    if (total === 0) return [];
    for (rootPc = 0; rootPc < 12; rootPc++) {
      scoreMajor = correlation(hist, rotateProfile(KS_MAJOR, rootPc));
      scoreMinor = correlation(hist, rotateProfile(KS_MINOR, rootPc));
      results.push({
        rootPc: rootPc,
        rootName: NOTE_NAMES_SHARP[rootPc],
        mode: 'major',
        scaleId: 'major',
        name: NOTE_NAMES_SHARP[rootPc] + ' 大調',
        score: Math.round(scoreMajor * 1000) / 1000,
        confidence: Math.round(clamp((scoreMajor + 1) / 2, 0, 1) * 100)
      });
      results.push({
        rootPc: rootPc,
        rootName: NOTE_NAMES_SHARP[rootPc],
        mode: 'minor',
        scaleId: 'natural-minor',
        name: NOTE_NAMES_SHARP[rootPc] + ' 小調',
        score: Math.round(scoreMinor * 1000) / 1000,
        confidence: Math.round(clamp((scoreMinor + 1) / 2, 0, 1) * 100)
      });
    }
    results.sort(function (a, b) { return b.score - a.score; });
    return results.slice(0, clampInt(numOr(opts.limit, 5), 1, 24));
  }
  function detectScale(notes, options) {
    var opts = options || {};
    var hist = pitchClassHistogram(notes, { weightByLength: true });
    var total = hist.reduce(function (a, b) { return a + b; }, 0);
    var results = [];
    var s;
    var rootPc;
    var pcs;
    var inside;
    var i;
    if (total === 0) return [];
    for (s = 0; s < SCALES.length; s++) {
      if (SCALES[s].id === 'chromatic') continue;
      for (rootPc = 0; rootPc < 12; rootPc++) {
        pcs = scalePitchClasses(rootPc, SCALES[s].id);
        inside = 0;
        for (i = 0; i < pcs.length; i++) inside += hist[pcs[i]];
        results.push({
          rootPc: rootPc,
          rootName: NOTE_NAMES_SHARP[rootPc],
          scaleId: SCALES[s].id,
          scaleName: SCALES[s].name,
          name: NOTE_NAMES_SHARP[rootPc] + ' ' + SCALES[s].name,
          coverage: Math.round(inside / total * 1000) / 1000,
          outsideWeight: Math.round((total - inside) * 100) / 100,
          noteCount: SCALES[s].intervals.length,
          score: inside / total - SCALES[s].intervals.length * 0.004
        });
      }
    }
    results.sort(function (a, b) { return b.score - a.score; });
    return results.slice(0, clampInt(numOr(opts.limit, 8), 1, 50));
  }
  function notesOutsideScale(notes, rootPc, scaleId) {
    return sortNotes(notes).filter(function (note) {
      return !isInScale(note.pitch, rootPc, scaleId);
    });
  }
  function scaleFitReport(notes, rootPc, scaleId) {
    var sorted = sortNotes(notes);
    var outside = notesOutsideScale(sorted, rootPc, scaleId);
    var insideCount = sorted.length - outside.length;
    return {
      total: sorted.length,
      inside: insideCount,
      outside: outside.length,
      coverage: sorted.length ? Math.round(insideCount / sorted.length * 1000) / 1000 : 0,
      outsideNotes: outside,
      label: NOTE_NAMES_SHARP[parsePitchClass(rootPc)] + ' ' + getScale(scaleId).name +
        ' 覆蓋率 ' + (sorted.length ? Math.round(insideCount / sorted.length * 100) : 0) + '%'
    };
  }

  var PROGRESSIONS = [
    { id: 'pop-1564', name: '流行四和弦 I–V–vi–IV', genre: '流行', mode: 'major', degrees: [1, 5, 6, 4], chords: ['maj', 'maj', 'min', 'maj'] },
    { id: 'pop-6415', name: 'vi–IV–I–V 循環', genre: '流行', mode: 'major', degrees: [6, 4, 1, 5], chords: ['min', 'maj', 'maj', 'maj'] },
    { id: 'pop-1645', name: 'I–vi–IV–V 五十年代', genre: '流行', mode: 'major', degrees: [1, 6, 4, 5], chords: ['maj', 'min', 'maj', 'maj'] },
    { id: 'canon', name: '卡農進行 I–V–vi–iii–IV–I–IV–V', genre: '古典／流行', mode: 'major', degrees: [1, 5, 6, 3, 4, 1, 4, 5], chords: ['maj', 'maj', 'min', 'min', 'maj', 'maj', 'maj', 'maj'] },
    { id: 'jazz-251', name: '爵士 ii–V–I', genre: '爵士', mode: 'major', degrees: [2, 5, 1], chords: ['min7', 'dom7', 'maj7'] },
    { id: 'jazz-1625', name: '爵士 I–vi–ii–V', genre: '爵士', mode: 'major', degrees: [1, 6, 2, 5], chords: ['maj7', 'min7', 'min7', 'dom7'] },
    { id: 'jazz-36251', name: '爵士 iii–vi–ii–V–I', genre: '爵士', mode: 'major', degrees: [3, 6, 2, 5, 1], chords: ['min7', 'min7', 'min7', 'dom7', 'maj7'] },
    { id: 'minor-251', name: '小調 iiø–V–i', genre: '爵士', mode: 'minor', degrees: [2, 5, 1], chords: ['halfdim7', 'dom7', 'min7'] },
    { id: 'andalusian', name: '安達盧西亞 i–bVII–bVI–V', genre: '佛朗明哥', mode: 'minor', degrees: [1, 7, 6, 5], chords: ['min', 'maj', 'maj', 'maj'], offsets: [0, 10, 8, 7] },
    { id: 'minor-epic', name: '史詩小調 i–bVI–bIII–bVII', genre: '電影', mode: 'minor', degrees: [1, 6, 3, 7], chords: ['min', 'maj', 'maj', 'maj'], offsets: [0, 8, 3, 10] },
    { id: 'rock-145', name: '搖滾 I–IV–V', genre: '搖滾', mode: 'major', degrees: [1, 4, 5], chords: ['power', 'power', 'power'] },
    { id: 'blues-12', name: '十二小節藍調', genre: '藍調', mode: 'major', degrees: [1, 1, 1, 1, 4, 4, 1, 1, 5, 4, 1, 5], chords: ['dom7', 'dom7', 'dom7', 'dom7', 'dom7', 'dom7', 'dom7', 'dom7', 'dom7', 'dom7', 'dom7', 'dom7'] },
    { id: 'blues-quick', name: '快速變換藍調', genre: '藍調', mode: 'major', degrees: [1, 4, 1, 1, 4, 4, 1, 6, 2, 5, 1, 5], chords: ['dom7', 'dom7', 'dom7', 'dom7', 'dom7', 'dom7', 'dom7', 'min7', 'min7', 'dom7', 'dom7', 'dom7'] },
    { id: 'doo-wop', name: 'Doo-wop I–vi–ii–V', genre: '復古流行', mode: 'major', degrees: [1, 6, 2, 5], chords: ['maj', 'min', 'min', 'maj'] },
    { id: 'royal-road', name: '王道進行 IV–V–iii–vi', genre: '日本流行', mode: 'major', degrees: [4, 5, 3, 6], chords: ['maj', 'maj', 'min', 'min'] },
    { id: 'komuro', name: '小室進行 vi–IV–V–I', genre: '日本流行', mode: 'major', degrees: [6, 4, 5, 1], chords: ['min', 'maj', 'maj', 'maj'] },
    { id: 'marusa', name: '丸サ進行 IVmaj7–III7–vi–V', genre: '日本流行／爵士', mode: 'major', degrees: [4, 3, 6, 5], chords: ['maj7', 'dom7', 'min7', 'dom7'] },
    { id: 'just-two', name: 'Just the Two of Us IVmaj7–III7–vi', genre: '城市流行', mode: 'major', degrees: [4, 3, 6], chords: ['maj7', 'dom7', 'min7'] },
    { id: 'plagal', name: '變格終止 IV–I（阿們終止）', genre: '聖樂', mode: 'major', degrees: [4, 1], chords: ['maj', 'maj'] },
    { id: 'authentic', name: '正格終止 V–I', genre: '古典', mode: 'major', degrees: [5, 1], chords: ['maj', 'maj'] },
    { id: 'deceptive', name: '欺騙終止 V–vi', genre: '古典', mode: 'major', degrees: [5, 6], chords: ['maj', 'min'] },
    { id: 'half-cadence', name: '半終止 I–IV–V', genre: '古典', mode: 'major', degrees: [1, 4, 5], chords: ['maj', 'maj', 'maj'] },
    { id: 'phrygian-cadence', name: '弗里吉安半終止 iv6–V', genre: '古典', mode: 'minor', degrees: [4, 5], chords: ['min', 'maj'] },
    { id: 'dorian-vamp', name: '多利安 i–IV 循環', genre: '放克／爵士', mode: 'dorian', degrees: [1, 4], chords: ['min7', 'dom7'] },
    { id: 'mixolydian-vamp', name: '混合利地安 I–bVII 循環', genre: '搖滾', mode: 'major', degrees: [1, 7], chords: ['maj', 'maj'], offsets: [0, 10] },
    { id: 'lydian-vamp', name: '利地安 I–II 循環', genre: '電影', mode: 'major', degrees: [1, 2], chords: ['maj7', 'maj'] },
    { id: 'creep', name: 'Creep 進行 I–III–IV–iv', genre: '另類搖滾', mode: 'major', degrees: [1, 3, 4, 4], chords: ['maj', 'maj', 'maj', 'min'] },
    { id: 'sensitive-female', name: 'vi–IV–I–V 敏感型', genre: '流行', mode: 'major', degrees: [6, 4, 1, 5], chords: ['min', 'maj', 'maj', 'maj'] },
    { id: 'pachelbel-short', name: '卡農簡化 I–V–vi–IV', genre: '流行', mode: 'major', degrees: [1, 5, 6, 4], chords: ['maj', 'maj', 'min', 'maj'] },
    { id: 'minor-145', name: '小調 i–iv–V', genre: '民謠', mode: 'minor', degrees: [1, 4, 5], chords: ['min', 'min', 'maj'] },
    { id: 'minor-iv-v-i', name: '小調 iv–V–i', genre: '古典', mode: 'minor', degrees: [4, 5, 1], chords: ['min', 'maj', 'min'] },
    { id: 'neapolitan', name: '拿坡里 bII–V–i', genre: '古典', mode: 'minor', degrees: [2, 5, 1], chords: ['maj', 'maj', 'min'], offsets: [1, 7, 0] },
    { id: 'aug6-cadence', name: '增六和弦終止 Ger+6–V–i', genre: '古典', mode: 'minor', degrees: [6, 5, 1], chords: ['german6', 'maj', 'min'], offsets: [8, 7, 0] },
    { id: 'rhythm-changes', name: 'Rhythm Changes A 段', genre: '爵士', mode: 'major', degrees: [1, 6, 2, 5, 1, 6, 2, 5], chords: ['maj7', 'min7', 'min7', 'dom7', 'maj7', 'min7', 'min7', 'dom7'] },
    { id: 'coltrane', name: 'Coltrane Changes（簡化）', genre: '爵士', mode: 'major', degrees: [1, 3, 6, 2, 5, 1], chords: ['maj7', 'dom7', 'maj7', 'dom7', 'maj7', 'maj7'], offsets: [0, 4, 8, 2, 7, 0] },
    { id: 'backdoor', name: '後門進行 iv–bVII–I', genre: '爵士', mode: 'major', degrees: [4, 7, 1], chords: ['min7', 'dom7', 'maj7'], offsets: [5, 10, 0] },
    { id: 'tritone-sub-251', name: '三全音替代 ii–bII7–I', genre: '爵士', mode: 'major', degrees: [2, 2, 1], chords: ['min7', 'dom7', 'maj7'], offsets: [2, 1, 0] },
    { id: 'lofi', name: 'Lo-fi ii–V–I–vi', genre: 'Lo-fi', mode: 'major', degrees: [2, 5, 1, 6], chords: ['min9', 'dom9', 'maj9', 'min9'] },
    { id: 'citypop', name: 'City Pop IVmaj7–V7–iii7–vi7', genre: '城市流行', mode: 'major', degrees: [4, 5, 3, 6], chords: ['maj7', 'dom7', 'min7', 'min7'] },
    { id: 'edm-minor', name: 'EDM 小調 i–bVI–bVII', genre: '電子', mode: 'minor', degrees: [1, 6, 7], chords: ['min', 'maj', 'maj'], offsets: [0, 8, 10] },
    { id: 'trap-minor', name: 'Trap 小調 i–iv–bVI–V', genre: '嘻哈', mode: 'minor', degrees: [1, 4, 6, 5], chords: ['min', 'min', 'maj', 'maj'], offsets: [0, 5, 8, 7] },
    { id: 'folk-154', name: '民謠 I–V–IV', genre: '民謠', mode: 'major', degrees: [1, 5, 4], chords: ['maj', 'maj', 'maj'] },
    { id: 'country-1451', name: '鄉村 I–IV–V–I', genre: '鄉村', mode: 'major', degrees: [1, 4, 5, 1], chords: ['maj', 'maj', 'maj', 'maj'] }
  ];
  function listProgressions(genre) {
    return PROGRESSIONS.filter(function (p) {
      return !genre || p.genre.indexOf(genre) >= 0;
    }).map(function (p) {
      return {
        id: p.id,
        name: p.name,
        genre: p.genre,
        mode: p.mode,
        degrees: p.degrees.slice(),
        chords: p.chords.slice()
      };
    });
  }
  function getProgression(id) {
    var i;
    for (i = 0; i < PROGRESSIONS.length; i++) {
      if (PROGRESSIONS[i].id === id) return PROGRESSIONS[i];
    }
    return PROGRESSIONS[0];
  }
  function realizeProgression(progressionId, rootPc, options) {
    var opts = options || {};
    var prog = typeof progressionId === 'string' ? getProgression(progressionId) : progressionId;
    var root = parsePitchClass(rootPc);
    var scaleId = opts.scaleId || (prog.mode === 'minor' ? 'natural-minor' : (prog.mode === 'dorian' ? 'dorian' : 'major'));
    var scale = getScale(scaleId);
    var beatsPerChord = numOr(opts.beatsPerChord, 4);
    var baseOctave = clampInt(numOr(opts.baseMidi, 48), 0, 96);
    var out = [];
    var i;
    var offset;
    var chordRootPc;
    var chordRootMidi;
    for (i = 0; i < prog.degrees.length; i++) {
      if (prog.offsets && prog.offsets[i] != null) {
        offset = prog.offsets[i];
      } else {
        offset = scale.intervals[clampInt(prog.degrees[i], 1, scale.intervals.length) - 1];
      }
      chordRootPc = mod(root + offset, 12);
      chordRootMidi = baseOctave + mod(chordRootPc - pitchClass(baseOctave), 12);
      if (chordRootMidi < baseOctave - 5) chordRootMidi += 12;
      out.push({
        index: i,
        degree: prog.degrees[i],
        roman: romanForDegree(prog.degrees[i], prog.chords[i], scaleId),
        rootPc: chordRootPc,
        chordId: prog.chords[i],
        symbol: chordSymbol(chordRootPc, prog.chords[i]),
        name: chordName(chordRootPc, prog.chords[i]),
        pitches: chordPitches(chordRootMidi, prog.chords[i]),
        startBeat: i * beatsPerChord,
        lengthBeats: beatsPerChord,
        function: harmonicFunction(prog.degrees[i], scaleId)
      });
    }
    return {
      id: prog.id,
      name: prog.name,
      genre: prog.genre,
      rootPc: root,
      scaleId: scaleId,
      chords: out,
      totalBeats: out.length * beatsPerChord
    };
  }
  function progressionToNotes(progressionId, rootPc, options) {
    var opts = options || {};
    var realized = realizeProgression(progressionId, rootPc, opts);
    var notes = [];
    var style = opts.style || 'block';
    var i;
    var j;
    var chord;
    for (i = 0; i < realized.chords.length; i++) {
      chord = realized.chords[i];
      if (style === 'arpeggio') {
        notes = notes.concat(arpeggiate(chord.pitches, {
          start: chord.startBeat,
          pattern: opts.arpPattern || 'up',
          rate: opts.arpRate || 0.5,
          lengthBeats: chord.lengthBeats,
          velocity: opts.velocity || 88
        }));
      } else if (style === 'bass-chord') {
        notes.push(makeNote(chord.pitches[0] - 12, chord.startBeat, chord.lengthBeats, 100));
        for (j = 0; j < chord.pitches.length; j++) {
          notes.push(makeNote(chord.pitches[j], chord.startBeat, chord.lengthBeats * 0.95, opts.velocity || 82));
        }
      } else {
        for (j = 0; j < chord.pitches.length; j++) {
          notes.push(makeNote(chord.pitches[j], chord.startBeat, chord.lengthBeats * 0.95, opts.velocity || 88));
        }
      }
    }
    return sortNotes(notes);
  }
  var CADENCES = [
    { id: 'perfect-authentic', name: '完全正格終止', degrees: [5, 1], chords: ['maj', 'maj'], strength: 1, description: 'V–I，兩者和弦原位、旋律結束於主音' },
    { id: 'imperfect-authentic', name: '不完全正格終止', degrees: [5, 1], chords: ['maj', 'maj'], strength: 0.8, description: 'V–I 但轉位或旋律不結束於主音' },
    { id: 'plagal', name: '變格終止', degrees: [4, 1], chords: ['maj', 'maj'], strength: 0.7, description: 'IV–I，阿們終止' },
    { id: 'half', name: '半終止', degrees: [1, 5], chords: ['maj', 'maj'], strength: 0.4, description: '結束於 V，懸而未決' },
    { id: 'deceptive', name: '欺騙終止', degrees: [5, 6], chords: ['maj', 'min'], strength: 0.5, description: 'V–vi，避免預期的主和弦' },
    { id: 'phrygian-half', name: '弗里吉安半終止', degrees: [4, 5], chords: ['min', 'maj'], strength: 0.55, description: '小調 iv6–V' },
    { id: 'picardy', name: '皮卡第終止', degrees: [5, 1], chords: ['maj', 'maj'], strength: 0.9, description: '小調作品以大三和弦結束' },
    { id: 'backdoor', name: '後門終止', degrees: [4, 1], chords: ['min7', 'maj7'], strength: 0.65, description: 'iv7–I，爵士色彩' }
  ];
  function listCadences() {
    return CADENCES.map(function (c) {
      return {
        id: c.id,
        name: c.name,
        degrees: c.degrees.slice(),
        chords: c.chords.slice(),
        strength: c.strength,
        description: c.description
      };
    });
  }
  function generateProgression(options) {
    var opts = options || {};
    var rng = makeRng(opts.seed == null ? 'progression' : opts.seed);
    var mode = opts.mode || 'major';
    var scaleId = mode === 'minor' ? 'natural-minor' : 'major';
    var length = clampInt(numOr(opts.length, 4), 2, 32);
    var jazz = !!opts.jazz;
    var transitions = mode === 'minor' ? {
      1: [4, 6, 7, 3, 2],
      2: [5, 7],
      3: [6, 4, 1],
      4: [5, 1, 7, 2],
      5: [1, 6],
      6: [4, 7, 3, 2],
      7: [1, 3, 6]
    } : {
      1: [4, 5, 6, 2, 3],
      2: [5, 7, 4],
      3: [6, 4, 1],
      4: [5, 1, 2, 7],
      5: [1, 6, 4],
      6: [2, 4, 5, 3],
      7: [1, 3, 6]
    };
    var weights = mode === 'minor' ? {
      1: [4, 3, 3, 2, 1],
      2: [5, 2],
      3: [3, 2, 2],
      4: [5, 3, 2, 1],
      5: [6, 2],
      6: [3, 3, 2, 2],
      7: [5, 2, 2]
    } : {
      1: [4, 4, 3, 2, 1],
      2: [6, 2, 1],
      3: [4, 3, 2],
      4: [5, 3, 2, 1],
      5: [6, 2, 1],
      6: [4, 3, 2, 1],
      7: [6, 2, 2]
    };
    var degrees = [1];
    var current = 1;
    var i;
    var nextDegree;
    for (i = 1; i < length; i++) {
      if (i === length - 1 && opts.endOnTonic !== false) {
        nextDegree = 1;
      } else if (i === length - 2 && opts.endOnTonic !== false) {
        nextDegree = 5;
      } else {
        nextDegree = rng.weighted(transitions[current], weights[current]);
        if (nextDegree === current && rng.chance(0.8)) {
          nextDegree = rng.weighted(transitions[current], weights[current]);
        }
      }
      degrees.push(nextDegree);
      current = nextDegree;
    }
    var diatonic = diatonicChords(60 + parsePitchClass(opts.rootPc || 0), scaleId, jazz ? 4 : 3);
    var chords = degrees.map(function (degree) {
      var info = diatonic[degree - 1];
      var chordId = info.chordId || 'maj';
      if (mode === 'minor' && degree === 5) chordId = jazz ? 'dom7' : 'maj';
      if (jazz && chordId === 'maj') chordId = 'maj7';
      if (jazz && chordId === 'min') chordId = 'min7';
      return chordId;
    });
    var prog = {
      id: 'generated-' + hashSeed(opts.seed || 'progression'),
      name: '生成進行（' + (mode === 'minor' ? '小調' : '大調') + '）',
      genre: '生成',
      mode: mode,
      degrees: degrees,
      chords: chords
    };
    return realizeProgression(prog, opts.rootPc || 0, opts);
  }
  function nextChordSuggestions(currentDegree, mode) {
    var table = mode === 'minor' ? {
      1: [4, 6, 7, 3], 2: [5], 3: [6, 4], 4: [5, 1], 5: [1, 6], 6: [4, 7], 7: [1]
    } : {
      1: [4, 5, 6, 2], 2: [5, 7], 3: [6, 4], 4: [5, 1, 2], 5: [1, 6], 6: [2, 4, 5], 7: [1, 3]
    };
    var list = table[clampInt(currentDegree, 1, 7)] || [1];
    return list.map(function (degree, i) {
      return {
        degree: degree,
        roman: ROMAN[degree - 1],
        function: harmonicFunction(degree, mode === 'minor' ? 'natural-minor' : 'major'),
        strength: Math.round((1 - i / (list.length + 1)) * 100) / 100
      };
    });
  }

  function voiceLeadingCost(fromPitches, toPitches) {
    var from = uniqueSorted(fromPitches.slice());
    var to = uniqueSorted(toPitches.slice());
    var cost = 0;
    var i;
    var j;
    var best;
    var used = {};
    var sortedPairs = [];
    for (i = 0; i < from.length; i++) {
      for (j = 0; j < to.length; j++) {
        sortedPairs.push({ i: i, j: j, dist: Math.abs(from[i] - to[j]) });
      }
    }
    sortedPairs.sort(function (a, b) { return a.dist - b.dist; });
    var matchedFrom = {};
    var matchedTo = {};
    for (i = 0; i < sortedPairs.length; i++) {
      best = sortedPairs[i];
      if (!matchedFrom[best.i] && !matchedTo[best.j]) {
        matchedFrom[best.i] = true;
        matchedTo[best.j] = true;
        cost += best.dist;
        if (best.dist === 0) cost -= 0.5;
        if (best.dist > 7) cost += (best.dist - 7) * 0.5;
      }
    }
    cost += Math.abs(from.length - to.length) * 3;
    for (i = 0; i < to.length - 1; i++) {
      if (to[i + 1] - to[i] === 1) cost += 2;
    }
    return Math.round(cost * 100) / 100;
  }
  function allVoicingsInRange(pitchClasses, low, high) {
    var pcs = uniqueSorted(pitchClasses.map(pitchClass));
    var optionsPerPc = pcs.map(function (pc) {
      var list = [];
      var p;
      for (p = low; p <= high; p++) {
        if (pitchClass(p) === pc) list.push(p);
      }
      return list;
    });
    var results = [[]];
    var i;
    var j;
    var k;
    var next;
    for (i = 0; i < optionsPerPc.length; i++) {
      next = [];
      for (j = 0; j < results.length; j++) {
        for (k = 0; k < optionsPerPc[i].length; k++) {
          if (results[j].indexOf(optionsPerPc[i][k]) < 0) {
            next.push(results[j].concat([optionsPerPc[i][k]]));
          }
        }
      }
      results = next.slice(0, 4000);
    }
    return results.map(function (v) { return uniqueSorted(v); });
  }
  function nearestVoicing(previousPitches, targetPitchClasses, options) {
    var opts = options || {};
    var low = clampInt(numOr(opts.low, 48), 0, 127);
    var high = clampInt(numOr(opts.high, 84), low, 127);
    var candidates = allVoicingsInRange(targetPitchClasses, low, high);
    var best = null;
    var bestCost = Infinity;
    var i;
    var cost;
    var span;
    for (i = 0; i < candidates.length; i++) {
      if (candidates[i].length !== uniqueSorted(targetPitchClasses.map(pitchClass)).length) continue;
      span = candidates[i][candidates[i].length - 1] - candidates[i][0];
      if (span > numOr(opts.maxSpan, 24)) continue;
      cost = voiceLeadingCost(previousPitches, candidates[i]);
      if (opts.preferRootPosition && pitchClass(candidates[i][0]) === pitchClass(targetPitchClasses[0])) cost -= 1;
      if (cost < bestCost) {
        bestCost = cost;
        best = candidates[i];
      }
    }
    return { pitches: best || [], cost: bestCost === Infinity ? null : bestCost };
  }
  function smoothProgressionVoicings(chords, options) {
    var opts = options || {};
    var out = [];
    var previous = null;
    var i;
    var chord;
    var pcs;
    var result;
    for (i = 0; i < chords.length; i++) {
      chord = chords[i];
      pcs = chord.pitches ? chord.pitches.map(pitchClass) : chordPitchClasses(chord.rootPc, chord.chordId);
      if (!previous) {
        result = { pitches: spreadVoicing(chord.pitches || chordPitches(60 + chord.rootPc, chord.chordId), opts.low || 48, opts.high || 76), cost: 0 };
      } else {
        result = nearestVoicing(previous, pcs, opts);
      }
      out.push({
        symbol: chord.symbol || chordSymbol(chord.rootPc, chord.chordId),
        pitches: result.pitches,
        costFromPrevious: result.cost,
        startBeat: chord.startBeat,
        lengthBeats: chord.lengthBeats
      });
      previous = result.pitches;
    }
    return out;
  }
  function chordPitchClasses(rootPc, chordId) {
    var type = getChordType(chordId);
    return uniqueSorted(type.intervals.map(function (iv) {
      return mod(parsePitchClass(rootPc) + iv, 12);
    }));
  }
  function commonTones(pitchesA, pitchesB) {
    var pcsA = uniqueSorted(pitchesA.map(pitchClass));
    var pcsB = uniqueSorted(pitchesB.map(pitchClass));
    return pcsA.filter(function (pc) { return pcsB.indexOf(pc) >= 0; })
      .map(function (pc) { return { pc: pc, name: NOTE_NAMES_SHARP[pc] }; });
  }
  function checkParallelFifths(voicingA, voicingB) {
    var a = uniqueSorted(voicingA.slice());
    var b = uniqueSorted(voicingB.slice());
    var issues = [];
    var i;
    var j;
    if (a.length !== b.length) return issues;
    for (i = 0; i < a.length; i++) {
      for (j = i + 1; j < a.length; j++) {
        var before = mod(a[j] - a[i], 12);
        var after = mod(b[j] - b[i], 12);
        var movedI = b[i] - a[i];
        var movedJ = b[j] - a[j];
        if (before === 7 && after === 7 && movedI !== 0 && Math.sign(movedI) === Math.sign(movedJ)) {
          issues.push({ type: '平行五度', voices: [i, j], label: '聲部 ' + (i + 1) + ' 與 ' + (j + 1) + ' 出現平行五度' });
        }
        if (before === 0 && after === 0 && movedI !== 0 && Math.sign(movedI) === Math.sign(movedJ)) {
          issues.push({ type: '平行八度', voices: [i, j], label: '聲部 ' + (i + 1) + ' 與 ' + (j + 1) + ' 出現平行八度' });
        }
      }
    }
    return issues;
  }
  function resolveLeadingTone(pitch, keyRootPc) {
    var pc = pitchClass(pitch);
    var tonicPc = parsePitchClass(keyRootPc);
    if (pc === mod(tonicPc + 11, 12)) return pitch + 1;
    if (pc === mod(tonicPc + 5, 12)) return pitch - 1;
    return pitch;
  }
  function fourPartHarmony(melodyPitches, keyRootPc, scaleId) {
    var out = [];
    var i;
    var melody;
    var degree;
    var chordDegree;
    var built;
    for (i = 0; i < melodyPitches.length; i++) {
      melody = melodyPitches[i];
      degree = scaleDegree(melody, keyRootPc, scaleId || 'major') || 1;
      chordDegree = degree;
      if (degree === 2 || degree === 4 || degree === 7) chordDegree = 5;
      if (degree === 3 || degree === 6) chordDegree = 1;
      built = chordFromScaleDegree(48 + parsePitchClass(keyRootPc), scaleId || 'major', chordDegree, 3);
      out.push({
        melody: melody,
        chordDegree: chordDegree,
        roman: romanForDegree(chordDegree, (built.identified[0] || {}).chordId, scaleId),
        voices: {
          soprano: melody,
          alto: built.pitches[2] != null ? built.pitches[2] + 12 : melody - 4,
          tenor: built.pitches[1] != null ? built.pitches[1] + 12 : melody - 7,
          bass: built.pitches[0]
        }
      });
    }
    return out;
  }

  var ARP_PATTERNS = [
    { id: 'up', name: '上行' },
    { id: 'down', name: '下行' },
    { id: 'updown', name: '上行後下行' },
    { id: 'downup', name: '下行後上行' },
    { id: 'updown-inclusive', name: '上行下行（含端點）' },
    { id: 'random', name: '隨機' },
    { id: 'order', name: '依輸入順序' },
    { id: 'chord', name: '和弦齊奏' },
    { id: 'converge', name: '向中央匯聚' },
    { id: 'diverge', name: '由中央發散' },
    { id: 'skip', name: '跳躍（隔一音）' },
    { id: 'thumb', name: '拇指低音交替' }
  ];
  function arpSequence(pitches, pattern, octaves, rng) {
    var base = uniqueSorted(pitches.slice());
    var oct = clampInt(numOr(octaves, 1), 1, 4);
    var expanded = [];
    var o;
    var i;
    var seq;
    for (o = 0; o < oct; o++) {
      for (i = 0; i < base.length; i++) {
        if (base[i] + o * 12 <= 127) expanded.push(base[i] + o * 12);
      }
    }
    expanded = uniqueSorted(expanded);
    if (!expanded.length) return [];
    switch (pattern) {
      case 'down':
        seq = expanded.slice().reverse();
        break;
      case 'updown':
        seq = expanded.concat(expanded.slice(1, -1).reverse());
        break;
      case 'downup':
        seq = expanded.slice().reverse().concat(expanded.slice(1, -1));
        break;
      case 'updown-inclusive':
        seq = expanded.concat(expanded.slice().reverse());
        break;
      case 'random':
        seq = (rng || makeRng('arp')).shuffle(expanded);
        break;
      case 'order':
        seq = pitches.slice();
        break;
      case 'chord':
        seq = expanded.slice();
        break;
      case 'converge': {
        seq = [];
        var lo = 0;
        var hi = expanded.length - 1;
        while (lo <= hi) {
          seq.push(expanded[lo]);
          if (lo !== hi) seq.push(expanded[hi]);
          lo += 1;
          hi -= 1;
        }
        break;
      }
      case 'diverge': {
        seq = [];
        var mid = Math.floor(expanded.length / 2);
        var step;
        seq.push(expanded[mid]);
        for (step = 1; step < expanded.length; step++) {
          if (mid + step < expanded.length) seq.push(expanded[mid + step]);
          if (mid - step >= 0) seq.push(expanded[mid - step]);
        }
        break;
      }
      case 'skip': {
        seq = [];
        for (i = 0; i < expanded.length; i += 2) seq.push(expanded[i]);
        for (i = 1; i < expanded.length; i += 2) seq.push(expanded[i]);
        break;
      }
      case 'thumb': {
        seq = [];
        for (i = 1; i < expanded.length; i++) {
          seq.push(expanded[0]);
          seq.push(expanded[i]);
        }
        if (seq.length === 0) seq.push(expanded[0]);
        break;
      }
      default:
        seq = expanded.slice();
    }
    return seq;
  }
  function arpeggiate(pitches, options) {
    var opts = options || {};
    var rng = makeRng(opts.seed == null ? 'arp' : opts.seed);
    var pattern = opts.pattern || 'up';
    var rate = Math.max(0.01, numOr(opts.rate, 0.25));
    var start = numOr(opts.start, 0);
    var gate = clamp(numOr(opts.gate, 0.9), 0.05, 2);
    var velocity = clampInt(numOr(opts.velocity, 96), 1, 127);
    var accentEvery = clampInt(numOr(opts.accentEvery, 0), 0, 64);
    var seq = arpSequence(pitches, pattern, opts.octaves || 1, rng);
    var notes = [];
    var totalSteps;
    var i;
    var vel;
    if (!seq.length) return notes;
    if (opts.lengthBeats != null) {
      totalSteps = Math.max(1, Math.floor(opts.lengthBeats / rate));
    } else if (opts.steps != null) {
      totalSteps = clampInt(opts.steps, 1, 4096);
    } else {
      totalSteps = seq.length;
    }
    if (pattern === 'chord') {
      var repeats = Math.max(1, Math.floor(totalSteps / Math.max(1, seq.length)) || 1);
      var r;
      var j;
      for (r = 0; r < repeats; r++) {
        for (j = 0; j < seq.length; j++) {
          notes.push(makeNote(seq[j], start + r * rate * seq.length, rate * gate, velocity));
        }
      }
      return sortNotes(notes);
    }
    for (i = 0; i < totalSteps; i++) {
      vel = velocity;
      if (accentEvery > 0 && i % accentEvery === 0) vel = clampInt(velocity * 1.18, 1, 127);
      if (opts.velocityRamp) {
        vel = clampInt(velocity * (0.7 + 0.6 * i / Math.max(1, totalSteps - 1)), 1, 127);
      }
      if (opts.probability != null && !rng.chance(opts.probability)) continue;
      notes.push(makeNote(seq[i % seq.length], start + i * rate, rate * gate, vel));
    }
    return sortNotes(notes);
  }
  function strumNotes(pitches, options) {
    var opts = options || {};
    var sorted = uniqueSorted(pitches.slice());
    var direction = opts.direction || 'down';
    var spread = Math.max(0, numOr(opts.spread, 0.06));
    var start = numOr(opts.start, 0);
    var length = numOr(opts.length, 1);
    var velocity = clampInt(numOr(opts.velocity, 96), 1, 127);
    var order = direction === 'up' ? sorted.slice().reverse() : sorted;
    var notes = [];
    var i;
    var vel;
    for (i = 0; i < order.length; i++) {
      vel = clampInt(velocity * (1 - i * 0.04), 1, 127);
      notes.push(makeNote(order[i], start + i * spread, Math.max(0.05, length - i * spread), vel));
    }
    return sortNotes(notes);
  }
  function glissandoNotes(fromPitch, toPitch, options) {
    var opts = options || {};
    var start = numOr(opts.start, 0);
    var duration = Math.max(0.05, numOr(opts.duration, 1));
    var steps = clampInt(numOr(opts.steps, Math.abs(toPitch - fromPitch) + 1), 2, 128);
    var notes = [];
    var i;
    var pitch;
    var useScale = opts.scaleId && opts.rootPc != null;
    var scalePitches = useScale ? scalePitchesInRange(opts.rootPc, opts.scaleId, Math.min(fromPitch, toPitch), Math.max(fromPitch, toPitch)) : null;
    if (useScale && scalePitches.length) {
      if (toPitch < fromPitch) scalePitches.reverse();
      steps = scalePitches.length;
      for (i = 0; i < steps; i++) {
        notes.push(makeNote(scalePitches[i], start + duration * i / steps, duration / steps * 1.2, opts.velocity || 90));
      }
      return notes;
    }
    for (i = 0; i < steps; i++) {
      pitch = Math.round(fromPitch + (toPitch - fromPitch) * i / (steps - 1));
      notes.push(makeNote(pitch, start + duration * i / steps, duration / steps * 1.2, opts.velocity || 90));
    }
    return notes;
  }
  function graceNotes(mainPitch, options) {
    var opts = options || {};
    var start = numOr(opts.start, 0);
    var kind = opts.kind || 'acciaccatura';
    var offset = kind === 'mordent' ? [0, 2, 0] : (kind === 'turn' ? [2, 0, -1, 0] : [-1, 0]);
    if (opts.rootPc != null && opts.scaleId) {
      offset = offset.map(function (step) {
        return diatonicTransposePitch(mainPitch, step, opts.rootPc, opts.scaleId) - mainPitch;
      });
    }
    var stepDur = numOr(opts.stepDuration, 0.08);
    return offset.map(function (iv, i) {
      return makeNote(mainPitch + iv, start + i * stepDur, stepDur * 0.95, (opts.velocity || 80) + i * 4);
    });
  }
  function trillNotes(pitch, options) {
    var opts = options || {};
    var start = numOr(opts.start, 0);
    var duration = numOr(opts.duration, 1);
    var rate = Math.max(0.02, numOr(opts.rate, 0.125));
    var upper = opts.rootPc != null && opts.scaleId
      ? diatonicTransposePitch(pitch, 1, opts.rootPc, opts.scaleId)
      : pitch + numOr(opts.interval, 2);
    var notes = [];
    var t = 0;
    var i = 0;
    while (t < duration) {
      notes.push(makeNote(i % 2 === 0 ? pitch : upper, start + t, rate * 0.95, opts.velocity || 88));
      t += rate;
      i += 1;
    }
    return notes;
  }

  function quantizeValue(value, grid, strength, swing) {
    var g = Math.max(0.001, numOr(grid, 0.25));
    var s = clamp(numOr(strength, 1), 0, 1);
    var index = Math.round(value / g);
    var target = index * g;
    var swingAmount = clamp(numOr(swing, 0), -0.9, 0.9);
    if (swingAmount !== 0 && mod(index, 2) === 1) {
      target += swingAmount * g * 0.5;
    }
    return value + (target - value) * s;
  }
  function quantizeNotes(notes, options) {
    var opts = options || {};
    var grid = numOr(opts.grid, 0.25);
    var strength = clamp(numOr(opts.strength, 1), 0, 1);
    var swing = clamp(numOr(opts.swing, 0), -0.9, 0.9);
    var quantizeEnds = !!opts.quantizeEnds;
    return sortNotes(notes).map(function (note) {
      var out = copyNote(note);
      var newStart = quantizeValue(note.start, grid, strength, swing);
      var end = note.start + note.length;
      out.start = Math.max(0, newStart);
      if (quantizeEnds) {
        var newEnd = quantizeValue(end, grid, strength, swing);
        out.length = Math.max(0.01, newEnd - out.start);
      } else if (opts.preserveEnd) {
        out.length = Math.max(0.01, end - out.start);
      }
      return out;
    });
  }
  function swingOffset(stepIndex, grid, swing) {
    if (mod(stepIndex, 2) === 0) return 0;
    return clamp(numOr(swing, 0), -0.9, 0.9) * numOr(grid, 0.25) * 0.5;
  }
  function applySwing(notes, grid, swing) {
    var g = Math.max(0.001, numOr(grid, 0.25));
    return sortNotes(notes).map(function (note) {
      var out = copyNote(note);
      var index = Math.round(note.start / g);
      out.start = Math.max(0, note.start + swingOffset(index, g, swing));
      return out;
    });
  }
  function humanizeNotes(notes, options) {
    var opts = options || {};
    var rng = makeRng(opts.seed == null ? 'humanize' : opts.seed);
    var timing = Math.max(0, numOr(opts.timing, 0.02));
    var velocityAmount = Math.max(0, numOr(opts.velocity, 8));
    var lengthAmount = Math.max(0, numOr(opts.length, 0.05));
    var useGaussian = opts.distribution !== 'uniform';
    function jitter(amount) {
      if (amount === 0) return 0;
      return useGaussian ? rng.gaussian() * amount * 0.5 : rng.range(-amount, amount);
    }
    return sortNotes(notes).map(function (note) {
      var out = copyNote(note);
      out.start = Math.max(0, note.start + jitter(timing));
      out.velocity = clampInt(note.velocity + jitter(velocityAmount), 1, 127);
      out.length = Math.max(0.01, note.length * (1 + jitter(lengthAmount)));
      return out;
    });
  }
  function transposeNotes(notes, semitones, options) {
    var opts = options || {};
    return sortNotes(notes).map(function (note) {
      var out = copyNote(note);
      out.pitch = transposePitch(note.pitch, semitones, opts);
      return out;
    }).filter(function (note) {
      return !opts.dropOutOfRange || (note.pitch >= (opts.low || 0) && note.pitch <= (opts.high || 127));
    });
  }
  function diatonicTransposeNotes(notes, steps, rootPc, scaleId) {
    return sortNotes(notes).map(function (note) {
      var out = copyNote(note);
      out.pitch = diatonicTransposePitch(note.pitch, steps, rootPc, scaleId);
      return out;
    });
  }
  function invertNotes(notes, axisPitch) {
    var axis = isNum(axisPitch) ? axisPitch : 60;
    return sortNotes(notes).map(function (note) {
      var out = copyNote(note);
      out.pitch = clampInt(axis * 2 - note.pitch, 0, 127);
      return out;
    });
  }
  function retrogradeNotes(notes, totalBeats) {
    var sorted = sortNotes(notes);
    var end = isNum(totalBeats) ? totalBeats : sorted.reduce(function (m, n) {
      return Math.max(m, n.start + n.length);
    }, 0);
    return sorted.map(function (note) {
      var out = copyNote(note);
      out.start = Math.max(0, end - (note.start + note.length));
      return out;
    }).sort(function (a, b) { return a.start - b.start; });
  }
  function reversePitchOrder(notes) {
    var sorted = sortNotes(notes);
    var pitches = sorted.map(function (n) { return n.pitch; }).reverse();
    return sorted.map(function (note, i) {
      var out = copyNote(note);
      out.pitch = pitches[i];
      return out;
    });
  }
  function stretchNotes(notes, factor, anchorBeat) {
    var f = Math.max(0.01, numOr(factor, 1));
    var anchor = numOr(anchorBeat, 0);
    return sortNotes(notes).map(function (note) {
      var out = copyNote(note);
      out.start = anchor + (note.start - anchor) * f;
      out.length = Math.max(0.01, note.length * f);
      return out;
    });
  }
  function shiftNotes(notes, beats) {
    return sortNotes(notes).map(function (note) {
      var out = copyNote(note);
      out.start = Math.max(0, note.start + numOr(beats, 0));
      return out;
    });
  }
  function rotateNotes(notes, totalBeats, shiftBeats) {
    var total = Math.max(0.01, numOr(totalBeats, 4));
    var shift = numOr(shiftBeats, 0);
    return sortNotes(notes).map(function (note) {
      var out = copyNote(note);
      out.start = mod(note.start + shift, total);
      return out;
    }).sort(function (a, b) { return a.start - b.start; });
  }
  function legatoNotes(notes, overlap) {
    var sorted = sortNotes(notes);
    var ov = numOr(overlap, 0);
    var i;
    for (i = 0; i < sorted.length - 1; i++) {
      var nextStart = sorted[i + 1].start;
      if (nextStart > sorted[i].start) {
        sorted[i].length = Math.max(0.01, nextStart - sorted[i].start + ov);
      }
    }
    return sorted;
  }
  function staccatoNotes(notes, gateRatio) {
    var ratio = clamp(numOr(gateRatio, 0.5), 0.02, 1);
    return sortNotes(notes).map(function (note) {
      var out = copyNote(note);
      out.length = Math.max(0.01, note.length * ratio);
      return out;
    });
  }
  function setGateLength(notes, gateBeats) {
    var gate = Math.max(0.01, numOr(gateBeats, 0.25));
    return sortNotes(notes).map(function (note) {
      var out = copyNote(note);
      out.length = gate;
      return out;
    });
  }
  function fixedLengthNotes(notes, lengthBeats) {
    return setGateLength(notes, lengthBeats);
  }
  function velocityCurve(notes, curve, options) {
    var opts = options || {};
    var sorted = sortNotes(notes);
    var minVel = clampInt(numOr(opts.min, 40), 1, 127);
    var maxVel = clampInt(numOr(opts.max, 120), minVel, 127);
    var total = sorted.reduce(function (m, n) { return Math.max(m, n.start + n.length); }, 0) || 1;
    return sorted.map(function (note, i) {
      var out = copyNote(note);
      var t = sorted.length <= 1 ? 0 : i / (sorted.length - 1);
      var byTime = clamp(note.start / total, 0, 1);
      var amount;
      switch (curve) {
        case 'crescendo':
          amount = byTime;
          break;
        case 'diminuendo':
          amount = 1 - byTime;
          break;
        case 'arch':
          amount = Math.sin(byTime * Math.PI);
          break;
        case 'valley':
          amount = 1 - Math.sin(byTime * Math.PI);
          break;
        case 'accent-downbeat': {
          var beatPos = mod(note.start, numOr(opts.beatsPerBar, 4));
          amount = beatPos < 0.01 ? 1 : (mod(note.start, 1) < 0.01 ? 0.75 : 0.5);
          break;
        }
        case 'exponential':
          amount = Math.pow(t, 2);
          break;
        case 'logarithmic':
          amount = Math.sqrt(t);
          break;
        case 'random': {
          var rng = makeRng((opts.seed || 'vel') + '-' + i);
          amount = rng();
          break;
        }
        default:
          amount = t;
      }
      out.velocity = clampInt(minVel + (maxVel - minVel) * clamp(amount, 0, 1), 1, 127);
      return out;
    });
  }
  function scaleVelocities(notes, factor, offset) {
    return sortNotes(notes).map(function (note) {
      var out = copyNote(note);
      out.velocity = clampInt(note.velocity * numOr(factor, 1) + numOr(offset, 0), 1, 127);
      return out;
    });
  }
  function compressVelocities(notes, center, ratio) {
    var c = numOr(center, 96);
    var r = clamp(numOr(ratio, 0.5), 0, 2);
    return sortNotes(notes).map(function (note) {
      var out = copyNote(note);
      out.velocity = clampInt(c + (note.velocity - c) * r, 1, 127);
      return out;
    });
  }
  function removeDuplicateNotes(notes) {
    var seen = {};
    var out = [];
    var sorted = sortNotes(notes);
    var i;
    var key;
    for (i = 0; i < sorted.length; i++) {
      key = sorted[i].pitch + '@' + Math.round(sorted[i].start * 1000);
      if (!seen[key]) {
        seen[key] = true;
        out.push(sorted[i]);
      }
    }
    return out;
  }
  function mergeOverlappingNotes(notes) {
    var sorted = sortNotes(notes);
    var byPitch = {};
    var out = [];
    var i;
    var note;
    var last;
    for (i = 0; i < sorted.length; i++) {
      note = sorted[i];
      last = byPitch[note.pitch];
      if (last && note.start <= last.start + last.length + 0.001) {
        last.length = Math.max(last.length, note.start + note.length - last.start);
        last.velocity = Math.max(last.velocity, note.velocity);
      } else {
        last = copyNote(note);
        byPitch[note.pitch] = last;
        out.push(last);
      }
    }
    return sortNotes(out);
  }
  function splitNote(note, atBeat) {
    if (atBeat <= note.start || atBeat >= note.start + note.length) return [copyNote(note)];
    var first = copyNote(note);
    var second = copyNote(note);
    first.length = atBeat - note.start;
    second.id = nextId('note');
    second.start = atBeat;
    second.length = note.start + note.length - atBeat;
    return [first, second];
  }
  function sliceNotes(notes, startBeat, endBeat) {
    var out = [];
    var sorted = sortNotes(notes);
    var i;
    var note;
    var s;
    var e;
    for (i = 0; i < sorted.length; i++) {
      note = sorted[i];
      s = Math.max(note.start, startBeat);
      e = Math.min(note.start + note.length, endBeat);
      if (e > s) {
        var copy = copyNote(note);
        copy.start = s - startBeat;
        copy.length = e - s;
        out.push(copy);
      }
    }
    return out;
  }
  function repeatNotes(notes, times, periodBeats, options) {
    var opts = options || {};
    var out = [];
    var sorted = sortNotes(notes);
    var period = isNum(periodBeats) ? periodBeats : sorted.reduce(function (m, n) {
      return Math.max(m, n.start + n.length);
    }, 0);
    var t;
    var i;
    var copy;
    for (t = 0; t < clampInt(times, 1, 256); t++) {
      for (i = 0; i < sorted.length; i++) {
        copy = copyNote(sorted[i]);
        copy.id = nextId('note');
        copy.start = sorted[i].start + t * period;
        if (opts.transposePerRepeat) copy.pitch = transposePitch(copy.pitch, opts.transposePerRepeat * t);
        if (opts.velocityDecay) copy.velocity = clampInt(copy.velocity * Math.pow(opts.velocityDecay, t), 1, 127);
        out.push(copy);
      }
    }
    return sortNotes(out);
  }

  function euclideanRhythm(pulses, steps, rotation) {
    var p = clampInt(pulses, 0, 1024);
    var s = clampInt(steps, 1, 1024);
    var pattern = [];
    var counts = [];
    var remainders = [];
    var divisor;
    var level = 0;
    var i;
    if (p >= s) {
      for (i = 0; i < s; i++) pattern.push(1);
      return rotateArray(pattern, rotation || 0);
    }
    if (p === 0) {
      for (i = 0; i < s; i++) pattern.push(0);
      return pattern;
    }
    divisor = s - p;
    remainders.push(p);
    while (true) {
      counts.push(Math.floor(divisor / remainders[level]));
      remainders.push(divisor % remainders[level]);
      divisor = remainders[level];
      level += 1;
      if (remainders[level] <= 1) break;
    }
    counts.push(divisor);
    function build(lvl) {
      var k;
      if (lvl === -1) {
        pattern.push(0);
      } else if (lvl === -2) {
        pattern.push(1);
      } else {
        for (k = 0; k < counts[lvl]; k++) build(lvl - 1);
        if (remainders[lvl] !== 0) build(lvl - 2);
      }
    }
    build(level);
    var firstOne = pattern.indexOf(1);
    if (firstOne > 0) pattern = pattern.slice(firstOne).concat(pattern.slice(0, firstOne));
    pattern = pattern.slice(0, s);
    while (pattern.length < s) pattern.push(0);
    return rotateArray(pattern, rotation || 0);
  }
  function rotateArray(arr, amount) {
    if (!arr.length) return arr.slice();
    var shift = mod(Math.round(amount || 0), arr.length);
    return arr.slice(shift).concat(arr.slice(0, shift));
  }
  var EUCLIDEAN_PRESETS = [
    { id: 'tresillo', name: 'Tresillo（三連切分）', pulses: 3, steps: 8, genre: '拉丁' },
    { id: 'cinquillo', name: 'Cinquillo', pulses: 5, steps: 8, genre: '拉丁' },
    { id: 'bossa', name: 'Bossa Nova 基礎', pulses: 5, steps: 16, genre: '巴西' },
    { id: 'clave-son', name: 'Son Clave 3-2', pulses: 5, steps: 16, genre: '古巴' },
    { id: 'four-floor', name: 'Four on the Floor', pulses: 4, steps: 16, genre: '電子舞曲' },
    { id: 'aksak', name: 'Aksak 不對稱節奏', pulses: 4, steps: 9, genre: '巴爾幹' },
    { id: 'turkish', name: '土耳其節奏', pulses: 4, steps: 9, genre: '中東' },
    { id: 'rumba', name: 'Rumba Clave', pulses: 5, steps: 16, genre: '古巴' },
    { id: 'shiko', name: 'Shiko 節奏', pulses: 4, steps: 16, genre: '西非' },
    { id: 'soukous', name: 'Soukous 節奏', pulses: 3, steps: 12, genre: '非洲' },
    { id: 'gahu', name: 'Gahu 節奏', pulses: 7, steps: 16, genre: '西非' },
    { id: 'bembe', name: 'Bembé 12/8', pulses: 7, steps: 12, genre: '西非' }
  ];
  function euclideanPreset(id) {
    var i;
    for (i = 0; i < EUCLIDEAN_PRESETS.length; i++) {
      if (EUCLIDEAN_PRESETS[i].id === id) {
        var preset = EUCLIDEAN_PRESETS[i];
        return {
          id: preset.id,
          name: preset.name,
          genre: preset.genre,
          pulses: preset.pulses,
          steps: preset.steps,
          pattern: euclideanRhythm(preset.pulses, preset.steps)
        };
      }
    }
    return null;
  }
  function rhythmToNotes(pattern, options) {
    var opts = options || {};
    var stepBeats = Math.max(0.01, numOr(opts.stepBeats, 0.25));
    var start = numOr(opts.start, 0);
    var pitch = clampInt(numOr(opts.pitch, 60), 0, 127);
    var notes = [];
    var repeats = clampInt(numOr(opts.repeats, 1), 1, 256);
    var r;
    var i;
    for (r = 0; r < repeats; r++) {
      for (i = 0; i < pattern.length; i++) {
        if (pattern[i]) {
          var vel = opts.accentPattern && opts.accentPattern[i % opts.accentPattern.length]
            ? 120 : clampInt(numOr(opts.velocity, 96), 1, 127);
          notes.push(makeNote(
            Array.isArray(pitch) ? pitch[i % pitch.length] : pitch,
            start + (r * pattern.length + i) * stepBeats,
            stepBeats * clamp(numOr(opts.gate, 0.9), 0.05, 2),
            vel
          ));
        }
      }
    }
    return notes;
  }
  function polyrhythm(layers, options) {
    var opts = options || {};
    var totalBeats = numOr(opts.totalBeats, 4);
    var notes = [];
    var i;
    var j;
    var layer;
    var stepBeats;
    for (i = 0; i < layers.length; i++) {
      layer = layers[i];
      stepBeats = totalBeats / Math.max(1, layer.divisions);
      for (j = 0; j < layer.divisions; j++) {
        if (layer.pattern && !layer.pattern[j % layer.pattern.length]) continue;
        notes.push(makeNote(
          clampInt(numOr(layer.pitch, 60), 0, 127),
          numOr(opts.start, 0) + j * stepBeats,
          stepBeats * 0.9,
          clampInt(numOr(layer.velocity, 96), 1, 127),
          { layer: layer.name || ('聲部 ' + (i + 1)) }
        ));
      }
    }
    return sortNotes(notes);
  }
  function polymeterLengths(lengths) {
    var result = 1;
    var i;
    for (i = 0; i < lengths.length; i++) {
      result = lcm(result, Math.max(1, Math.round(lengths[i])));
      if (result > 100000) break;
    }
    return result;
  }
  function gcd(a, b) {
    a = Math.abs(Math.round(a));
    b = Math.abs(Math.round(b));
    while (b) {
      var t = b;
      b = a % b;
      a = t;
    }
    return a || 1;
  }
  function lcm(a, b) {
    return Math.abs(a * b) / gcd(a, b);
  }
  function tupletBeats(count, inSpaceOf, beatUnit) {
    var unit = numOr(beatUnit, 1);
    return unit * numOr(inSpaceOf, 2) / Math.max(1, count);
  }
  function noteValueBeats(value, dots, timeSigDenominator) {
    var base = 4 / Math.max(1, numOr(value, 4));
    var total = base;
    var addition = base;
    var i;
    if (timeSigDenominator) base = base * 4 / timeSigDenominator * (timeSigDenominator / 4);
    for (i = 0; i < clampInt(numOr(dots, 0), 0, 4); i++) {
      addition /= 2;
      total += addition;
    }
    return total;
  }
  var NOTE_VALUES = [
    { id: 'whole', name: '全音符', beats: 4, symbol: '𝅝' },
    { id: 'dotted-half', name: '附點二分音符', beats: 3, symbol: '𝅗𝅥.' },
    { id: 'half', name: '二分音符', beats: 2, symbol: '𝅗𝅥' },
    { id: 'dotted-quarter', name: '附點四分音符', beats: 1.5, symbol: '♩.' },
    { id: 'quarter', name: '四分音符', beats: 1, symbol: '♩' },
    { id: 'dotted-eighth', name: '附點八分音符', beats: 0.75, symbol: '♪.' },
    { id: 'eighth', name: '八分音符', beats: 0.5, symbol: '♪' },
    { id: 'sixteenth', name: '十六分音符', beats: 0.25, symbol: '𝅘𝅥𝅯' },
    { id: 'thirty-second', name: '三十二分音符', beats: 0.125, symbol: '𝅘𝅥𝅰' },
    { id: 'sixty-fourth', name: '六十四分音符', beats: 0.0625, symbol: '𝅘𝅥𝅱' },
    { id: 'triplet-quarter', name: '四分三連音', beats: 2 / 3, symbol: '♩³' },
    { id: 'triplet-eighth', name: '八分三連音', beats: 1 / 3, symbol: '♪³' },
    { id: 'triplet-sixteenth', name: '十六分三連音', beats: 1 / 6, symbol: '𝅘𝅥𝅯³' },
    { id: 'quintuplet-eighth', name: '八分五連音', beats: 0.4, symbol: '♪⁵' },
    { id: 'septuplet-eighth', name: '八分七連音', beats: 2 / 7, symbol: '♪⁷' }
  ];
  function nearestNoteValue(beats) {
    var best = NOTE_VALUES[0];
    var bestDiff = Infinity;
    var i;
    for (i = 0; i < NOTE_VALUES.length; i++) {
      var diff = Math.abs(Math.log(beats / NOTE_VALUES[i].beats));
      if (diff < bestDiff) {
        bestDiff = diff;
        best = NOTE_VALUES[i];
      }
    }
    return {
      id: best.id,
      name: best.name,
      beats: best.beats,
      symbol: best.symbol,
      errorBeats: beats - best.beats
    };
  }
  function timeSignatureInfo(timeSig) {
    var num = clampInt(timeSig && timeSig[0], 1, 32) || 4;
    var den = clampInt(timeSig && timeSig[1], 1, 32) || 4;
    var beatsPerBar = num * 4 / den;
    var compound = num % 3 === 0 && num > 3 && den === 8;
    var groups = [];
    var remaining = num;
    if (compound) {
      while (remaining > 0) {
        groups.push(3);
        remaining -= 3;
      }
    } else if (num === 5) {
      groups = [3, 2];
    } else if (num === 7) {
      groups = [2, 2, 3];
    } else if (num === 9 && den !== 8) {
      groups = [2, 2, 2, 3];
    } else {
      groups = [num];
    }
    return {
      numerator: num,
      denominator: den,
      beatsPerBar: beatsPerBar,
      label: num + '/' + den,
      compound: compound,
      simple: !compound,
      groups: groups,
      beatUnitBeats: 4 / den,
      name: compound ? '複拍子' : (num === 2 || num === 3 || num === 4 ? '單拍子' : '混合拍子')
    };
  }
  function barBeatToBeats(bar, beat, timeSig) {
    var info = timeSignatureInfo(timeSig || [4, 4]);
    return (Math.max(1, bar) - 1) * info.beatsPerBar + Math.max(0, beat - 1) * info.beatUnitBeats;
  }
  function beatsToBarBeat(beats, timeSig) {
    var info = timeSignatureInfo(timeSig || [4, 4]);
    var bar = Math.floor(beats / info.beatsPerBar) + 1;
    var within = beats - (bar - 1) * info.beatsPerBar;
    var beat = Math.floor(within / info.beatUnitBeats) + 1;
    var tick = within - (beat - 1) * info.beatUnitBeats;
    return {
      bar: bar,
      beat: beat,
      tickBeats: Math.round(tick * 1000) / 1000,
      label: '第 ' + bar + ' 小節第 ' + beat + ' 拍'
    };
  }
  function formatBeatPosition(beats, timeSig, ppq) {
    var pos = beatsToBarBeat(beats, timeSig);
    var ticks = Math.round(pos.tickBeats * (ppq || 480));
    return pos.bar + '.' + pos.beat + '.' + ticks;
  }
  function normalizeTempoMap(tempoMap, defaultBpm) {
    var map = Array.isArray(tempoMap) && tempoMap.length
      ? tempoMap.slice()
      : [{ beat: 0, bpm: numOr(defaultBpm, 120) }];
    map = map.filter(function (entry) {
      return entry && isNum(entry.beat) && isNum(entry.bpm) && entry.bpm > 0;
    }).sort(function (a, b) { return a.beat - b.beat; });
    if (!map.length || map[0].beat > 0) {
      map.unshift({ beat: 0, bpm: numOr(defaultBpm, 120) });
    }
    return map.map(function (entry) {
      return { beat: Math.max(0, entry.beat), bpm: clamp(entry.bpm, 10, 400) };
    });
  }
  function bpmAtBeat(beat, tempoMap, defaultBpm) {
    var map = normalizeTempoMap(tempoMap, defaultBpm);
    var current = map[0].bpm;
    var i;
    for (i = 0; i < map.length; i++) {
      if (map[i].beat <= beat) current = map[i].bpm;
      else break;
    }
    return current;
  }
  function beatsToSeconds(beats, tempoMap, defaultBpm) {
    var map = normalizeTempoMap(tempoMap, defaultBpm);
    var seconds = 0;
    var i;
    var segStart;
    var segEnd;
    var bpm;
    for (i = 0; i < map.length; i++) {
      segStart = map[i].beat;
      segEnd = i + 1 < map.length ? map[i + 1].beat : Infinity;
      bpm = map[i].bpm;
      if (beats <= segStart) break;
      seconds += (Math.min(beats, segEnd) - segStart) * 60 / bpm;
      if (beats <= segEnd) break;
    }
    return seconds;
  }
  function secondsToBeats(seconds, tempoMap, defaultBpm) {
    var map = normalizeTempoMap(tempoMap, defaultBpm);
    var remaining = Math.max(0, seconds);
    var i;
    var segBeats;
    var segSeconds;
    for (i = 0; i < map.length; i++) {
      segBeats = i + 1 < map.length ? map[i + 1].beat - map[i].beat : Infinity;
      segSeconds = segBeats === Infinity ? Infinity : segBeats * 60 / map[i].bpm;
      if (remaining <= segSeconds) {
        return map[i].beat + remaining * map[i].bpm / 60;
      }
      remaining -= segSeconds;
    }
    return map[map.length - 1].beat;
  }
  function tempoRampBeatsToSeconds(beats, startBpm, endBpm, rampBeats) {
    var ramp = Math.max(0.01, numOr(rampBeats, beats));
    var steps = 200;
    var seconds = 0;
    var i;
    var beatPos;
    var bpm;
    var stepBeats = beats / steps;
    for (i = 0; i < steps; i++) {
      beatPos = (i + 0.5) * stepBeats;
      var t = clamp(beatPos / ramp, 0, 1);
      bpm = startBpm + (endBpm - startBpm) * t;
      seconds += stepBeats * 60 / bpm;
    }
    return seconds;
  }
  function bpmFromTapTimes(tapTimesMs) {
    if (!Array.isArray(tapTimesMs) || tapTimesMs.length < 2) return null;
    var intervals = [];
    var i;
    for (i = 1; i < tapTimesMs.length; i++) intervals.push(tapTimesMs[i] - tapTimesMs[i - 1]);
    intervals.sort(function (a, b) { return a - b; });
    var median = intervals[Math.floor(intervals.length / 2)];
    if (median <= 0) return null;
    return Math.round(60000 / median * 10) / 10;
  }
  function delayTimeMs(bpm, noteBeats) {
    return 60000 / clamp(numOr(bpm, 120), 10, 400) * numOr(noteBeats, 1);
  }
  function delayTimesTable(bpm) {
    return NOTE_VALUES.map(function (value) {
      return {
        id: value.id,
        name: value.name,
        beats: value.beats,
        ms: Math.round(delayTimeMs(bpm, value.beats) * 10) / 10,
        hz: Math.round(1000 / delayTimeMs(bpm, value.beats) * 100) / 100
      };
    });
  }
  function lfoRateForBeats(bpm, beats) {
    return clamp(numOr(bpm, 120), 10, 400) / 60 / Math.max(0.01, beats);
  }
  function samplesPerBeat(bpm, sampleRate) {
    return Math.round((sampleRate || 48000) * 60 / clamp(numOr(bpm, 120), 10, 400));
  }
  function beatsToSamples(beats, bpm, sampleRate) {
    return Math.round(beats * samplesPerBeat(bpm, sampleRate));
  }
  function metronomePattern(timeSig, subdivision) {
    var info = timeSignatureInfo(timeSig || [4, 4]);
    var sub = clampInt(numOr(subdivision, 1), 1, 8);
    var out = [];
    var beat;
    var s;
    for (beat = 0; beat < info.numerator; beat++) {
      for (s = 0; s < sub; s++) {
        out.push({
          beat: beat * info.beatUnitBeats + s * info.beatUnitBeats / sub,
          accent: beat === 0 && s === 0 ? '強拍' : (s === 0 ? '拍' : '細分'),
          velocity: beat === 0 && s === 0 ? 127 : (s === 0 ? 100 : 70),
          pitch: beat === 0 && s === 0 ? 88 : 76
        });
      }
    }
    return out;
  }
  function countInNotes(bars, timeSig, startBeat) {
    var info = timeSignatureInfo(timeSig || [4, 4]);
    var notes = [];
    var bar;
    var pattern;
    var i;
    for (bar = 0; bar < clampInt(bars, 1, 8); bar++) {
      pattern = metronomePattern(timeSig, 1);
      for (i = 0; i < pattern.length; i++) {
        notes.push(makeNote(pattern[i].pitch,
          numOr(startBeat, 0) + bar * info.beatsPerBar + pattern[i].beat,
          0.1, pattern[i].velocity));
      }
    }
    return notes;
  }

  var MELODY_STYLES = [
    { id: 'stepwise', name: '級進為主', leapChance: 0.15, restChance: 0.1, rhythm: [0.5, 0.5, 1, 0.5, 0.25] },
    { id: 'leaping', name: '跳進活潑', leapChance: 0.55, restChance: 0.08, rhythm: [0.25, 0.5, 0.5, 0.75, 1] },
    { id: 'sparse', name: '稀疏抒情', leapChance: 0.3, restChance: 0.35, rhythm: [1, 1.5, 2, 0.5] },
    { id: 'busy', name: '密集快速', leapChance: 0.35, restChance: 0.03, rhythm: [0.25, 0.25, 0.5, 0.25] },
    { id: 'syncopated', name: '切分節奏', leapChance: 0.3, restChance: 0.15, rhythm: [0.75, 0.25, 0.5, 1.5, 0.5] },
    { id: 'call-response', name: '呼應式', leapChance: 0.35, restChance: 0.25, rhythm: [0.5, 0.5, 1, 1, 0.5] }
  ];
  function generateMelody(options) {
    var opts = options || {};
    var rng = makeRng(opts.seed == null ? 'melody' : opts.seed);
    var rootPc = parsePitchClass(opts.rootPc || 0);
    var scaleId = opts.scaleId || 'major';
    var baseMidi = clampInt(numOr(opts.baseMidi, 60), 24, 96);
    var rootMidi = baseMidi + mod(rootPc - pitchClass(baseMidi), 12);
    var lengthBeats = Math.max(1, numOr(opts.lengthBeats, 16));
    var style = MELODY_STYLES.filter(function (s) { return s.id === opts.style; })[0] || MELODY_STYLES[0];
    var rangeDegrees = clampInt(numOr(opts.rangeDegrees, 10), 3, 24);
    var chordTonesOnlyOnBeat = opts.chordTonesOnBeat !== false;
    var progression = opts.progression || null;
    var notes = [];
    var degree = clampInt(numOr(opts.startDegree, 5), 1, rangeDegrees);
    var beat = 0;
    var prevDirection = 1;
    var phraseLength = numOr(opts.phraseBeats, 4);
    var motif = [];
    var motifIndex = 0;
    var guard = 0;
    while (beat < lengthBeats && guard < 10000) {
      guard += 1;
      var rhythm = rng.pick(style.rhythm);
      if (beat + rhythm > lengthBeats) rhythm = lengthBeats - beat;
      var phrasePos = mod(beat, phraseLength);
      var isPhraseEnd = phrasePos + rhythm >= phraseLength - 0.001;
      if (rng.chance(style.restChance) && !isPhraseEnd && beat > 0) {
        beat += rhythm;
        continue;
      }
      if (opts.motifRepeat && motif.length >= 4 && beat >= phraseLength && rng.chance(0.55)) {
        var motifNote = motif[motifIndex % motif.length];
        motifIndex += 1;
        degree = clamp(motifNote.degree + (rng.chance(0.3) ? rng.pick([-2, 2]) : 0), 1, rangeDegrees);
        rhythm = Math.min(motifNote.rhythm, lengthBeats - beat);
      } else {
        var step;
        if (isPhraseEnd && rng.chance(0.75)) {
          degree = rng.pick([1, 3, 5, 8]);
          if (degree > rangeDegrees) degree = 5;
        } else if (rng.chance(style.leapChance)) {
          step = rng.pick([-5, -4, -3, 3, 4, 5]);
          degree += step;
          prevDirection = Math.sign(step);
        } else {
          step = rng.weighted([-2, -1, 0, 1, 2], [1, 4, 1, 4, 1]);
          if (degree > rangeDegrees * 0.75 && step > 0) step = -step;
          if (degree < rangeDegrees * 0.25 && step < 0) step = -step;
          degree += step;
          if (step !== 0) prevDirection = Math.sign(step);
        }
        degree = clamp(degree, 1, rangeDegrees);
        if (beat < phraseLength) motif.push({ degree: degree, rhythm: rhythm });
      }
      var pitch = degreeToPitch(degree, rootMidi, scaleId);
      if (chordTonesOnlyOnBeat && progression && mod(beat, 1) < 0.001) {
        var chordIndex = Math.floor(beat / numOr(opts.beatsPerChord, 4)) % progression.length;
        var chord = progression[chordIndex];
        var chordPcs = chord && chord.pitches
          ? chord.pitches.map(pitchClass)
          : chordPitchClasses(chord ? chord.rootPc : rootPc, chord ? chord.chordId : 'maj');
        if (chordPcs.indexOf(pitchClass(pitch)) < 0 && rng.chance(0.8)) {
          var candidates = [];
          var p;
          for (p = pitch - 6; p <= pitch + 6; p++) {
            if (chordPcs.indexOf(pitchClass(p)) >= 0 && isInScale(p, rootPc, scaleId)) candidates.push(p);
          }
          if (candidates.length) {
            candidates.sort(function (a, b) { return Math.abs(a - pitch) - Math.abs(b - pitch); });
            pitch = candidates[0];
          }
        }
      }
      var velocity = 88 + Math.round(rng.range(-10, 14));
      if (mod(beat, 4) < 0.001) velocity += 10;
      if (isPhraseEnd) velocity -= 6;
      notes.push(makeNote(pitch, beat, Math.max(0.05, rhythm * clamp(numOr(opts.gate, 0.92), 0.1, 1.5)),
        clampInt(velocity, 30, 127), { degree: degree }));
      beat += rhythm;
    }
    return sortNotes(notes);
  }
  function markovTrain(notes) {
    var sorted = sortNotes(notes);
    var transitions = {};
    var starts = [];
    var i;
    var from;
    var to;
    for (i = 0; i < sorted.length; i++) {
      if (i === 0 || sorted[i].start - (sorted[i - 1].start + sorted[i - 1].length) > 1) {
        starts.push(sorted[i].pitch);
      }
      if (i + 1 < sorted.length) {
        from = sorted[i].pitch;
        to = sorted[i + 1].pitch;
        if (!transitions[from]) transitions[from] = {};
        transitions[from][to] = (transitions[from][to] || 0) + 1;
      }
    }
    return { transitions: transitions, starts: starts, noteCount: sorted.length };
  }
  function markovGenerate(model, options) {
    var opts = options || {};
    var rng = makeRng(opts.seed == null ? 'markov' : opts.seed);
    var lengthBeats = numOr(opts.lengthBeats, 16);
    var rhythmChoices = opts.rhythm || [0.5, 0.5, 1, 0.25];
    var current = opts.startPitch || rng.pick(model.starts) || 60;
    var notes = [];
    var beat = 0;
    var guard = 0;
    while (beat < lengthBeats && guard < 10000) {
      guard += 1;
      var rhythm = rng.pick(rhythmChoices);
      if (beat + rhythm > lengthBeats) rhythm = lengthBeats - beat;
      var pitch = current;
      if (opts.rootPc != null && opts.scaleId) pitch = snapToScale(pitch, opts.rootPc, opts.scaleId);
      notes.push(makeNote(pitch, beat, rhythm * 0.92, clampInt(90 + rng.range(-12, 12), 30, 127)));
      beat += rhythm;
      var optionsMap = model.transitions[current];
      if (!optionsMap) {
        current = rng.pick(model.starts) || current;
      } else {
        var keys = Object.keys(optionsMap).map(Number);
        var weights = keys.map(function (k) { return optionsMap[k]; });
        current = rng.weighted(keys, weights);
      }
      if (opts.temperature && rng.chance(clamp(opts.temperature, 0, 1) * 0.3)) {
        current += rng.pick([-12, -5, -2, 2, 5, 12]);
        current = clampInt(current, 24, 108);
      }
    }
    return notes;
  }
  var BASS_PATTERNS = [
    { id: 'root-eighths', name: '根音八分', steps: [0, null, 0, null, 0, null, 0, null], stepBeats: 0.5 },
    { id: 'root-fifth', name: '根音—五度', steps: [0, null, 7, null, 0, null, 7, null], stepBeats: 0.5 },
    { id: 'walking', name: 'Walking Bass（四分）', steps: ['root', 'third', 'fifth', 'approach'], stepBeats: 1 },
    { id: 'octave', name: '八度跳躍', steps: [0, 12, 0, 12, 0, 12, 0, 12], stepBeats: 0.5 },
    { id: 'funk', name: '放克切分', steps: [0, null, null, 0, null, 10, null, 0, null, null, 0, null, 3, null, 5, null], stepBeats: 0.25 },
    { id: 'disco', name: 'Disco 八度', steps: [0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 10, 12], stepBeats: 0.25 },
    { id: 'reggae', name: '雷鬼 One Drop', steps: [null, null, 0, null, null, null, 7, null], stepBeats: 0.5 },
    { id: 'metal-gallop', name: '金屬 Gallop', steps: [0, 0, 0, null, 0, 0, 0, null], stepBeats: 0.25 },
    { id: 'house-offbeat', name: 'House 反拍低音', steps: [null, 0, null, 0, null, 0, null, 0], stepBeats: 0.5 },
    { id: 'trance', name: 'Trance 十六分', steps: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], stepBeats: 0.25 },
    { id: 'bossa-bass', name: 'Bossa 低音', steps: [0, null, null, 7, null, null, 0, null], stepBeats: 0.5 },
    { id: 'tumbao', name: 'Tumbao 低音', steps: [null, null, null, 0, null, null, 7, null], stepBeats: 0.5 },
    { id: 'whole', name: '全音符根音', steps: [0], stepBeats: 4 },
    { id: 'half', name: '二分根音—五度', steps: [0, 7], stepBeats: 2 },
    { id: 'arpeggio-bass', name: '琶音低音', steps: [0, 4, 7, 12, 7, 4, 0, 4], stepBeats: 0.5 },
    { id: 'minor-arp', name: '小調琶音低音', steps: [0, 3, 7, 12, 10, 7, 3, 0], stepBeats: 0.5 }
  ];
  function generateBassline(chords, options) {
    var opts = options || {};
    var pattern = BASS_PATTERNS.filter(function (p) { return p.id === opts.pattern; })[0] || BASS_PATTERNS[0];
    var rng = makeRng(opts.seed == null ? 'bass' : opts.seed);
    var baseMidi = clampInt(numOr(opts.baseMidi, 36), 12, 72);
    var notes = [];
    var i;
    var chord;
    var nextChord;
    var rootMidi;
    var stepCount;
    var s;
    var step;
    var pitch;
    for (i = 0; i < chords.length; i++) {
      chord = chords[i];
      nextChord = chords[(i + 1) % chords.length];
      rootMidi = baseMidi + mod(chord.rootPc - pitchClass(baseMidi), 12);
      if (rootMidi > baseMidi + 7) rootMidi -= 12;
      var chordPitches = chord.pitches || chordPitches(rootMidi + 12, chord.chordId);
      var third = chordPitches.length > 1 ? pitchClass(chordPitches[1]) : mod(chord.rootPc + 4, 12);
      var fifth = chordPitches.length > 2 ? pitchClass(chordPitches[2]) : mod(chord.rootPc + 7, 12);
      stepCount = Math.max(1, Math.round(chord.lengthBeats / pattern.stepBeats));
      for (s = 0; s < stepCount; s++) {
        step = pattern.steps[s % pattern.steps.length];
        if (step == null) continue;
        if (step === 'root') pitch = rootMidi;
        else if (step === 'third') pitch = rootMidi + mod(third - chord.rootPc, 12);
        else if (step === 'fifth') pitch = rootMidi + mod(fifth - chord.rootPc, 12);
        else if (step === 'approach') {
          var nextRoot = baseMidi + mod(nextChord.rootPc - pitchClass(baseMidi), 12);
          pitch = nextRoot + rng.pick([-1, 1, -2, 2]);
        } else {
          pitch = rootMidi + step;
          if (/min|dim/.test(chord.chordId) && step === 4) pitch = rootMidi + 3;
        }
        notes.push(makeNote(pitch,
          chord.startBeat + s * pattern.stepBeats,
          pattern.stepBeats * clamp(numOr(opts.gate, 0.9), 0.1, 1.5),
          clampInt(numOr(opts.velocity, 104) + (s % 4 === 0 ? 8 : 0) + rng.range(-5, 5), 30, 127)));
      }
    }
    return sortNotes(notes);
  }
  function walkingBass(chords, options) {
    var opts = options || {};
    opts.pattern = 'walking';
    return generateBassline(chords, opts);
  }
  function generateChordPad(chords, options) {
    var opts = options || {};
    var notes = [];
    var voiced = smoothProgressionVoicings(chords, opts);
    var i;
    var j;
    for (i = 0; i < voiced.length; i++) {
      for (j = 0; j < voiced[i].pitches.length; j++) {
        notes.push(makeNote(voiced[i].pitches[j], chords[i].startBeat,
          chords[i].lengthBeats * clamp(numOr(opts.gate, 0.98), 0.1, 1.2),
          clampInt(numOr(opts.velocity, 72), 1, 127)));
      }
    }
    return sortNotes(notes);
  }
  function generateComping(chords, options) {
    var opts = options || {};
    var rng = makeRng(opts.seed == null ? 'comping' : opts.seed);
    var rhythmPattern = opts.rhythmPattern || [1, 0, 0, 1, 0, 0, 1, 0];
    var stepBeats = numOr(opts.stepBeats, 0.5);
    var notes = [];
    var i;
    var s;
    var pitches;
    var j;
    for (i = 0; i < chords.length; i++) {
      pitches = shellVoicing(60 + mod(chords[i].rootPc - 0, 12), chords[i].chordId);
      var steps = Math.round(chords[i].lengthBeats / stepBeats);
      for (s = 0; s < steps; s++) {
        if (!rhythmPattern[s % rhythmPattern.length]) continue;
        if (opts.probability != null && !rng.chance(opts.probability)) continue;
        for (j = 0; j < pitches.length; j++) {
          notes.push(makeNote(pitches[j], chords[i].startBeat + s * stepBeats,
            stepBeats * 0.8, clampInt(78 + rng.range(-8, 10), 30, 127)));
        }
      }
    }
    return sortNotes(notes);
  }
  function melodyContour(notes) {
    var sorted = sortNotes(notes);
    var contour = [];
    var i;
    for (i = 1; i < sorted.length; i++) {
      var diff = sorted[i].pitch - sorted[i - 1].pitch;
      contour.push(diff > 0 ? '上' : (diff < 0 ? '下' : '平'));
    }
    return contour.join('');
  }
  function analyzeMelody(notes, rootPc, scaleId) {
    var sorted = sortNotes(notes);
    if (!sorted.length) return null;
    var pitches = sorted.map(function (n) { return n.pitch; });
    var intervals = [];
    var i;
    for (i = 1; i < pitches.length; i++) intervals.push(pitches[i] - pitches[i - 1]);
    var leaps = intervals.filter(function (iv) { return Math.abs(iv) > 4; }).length;
    var steps = intervals.filter(function (iv) { return Math.abs(iv) > 0 && Math.abs(iv) <= 2; }).length;
    var repeats = intervals.filter(function (iv) { return iv === 0; }).length;
    var totalBeats = sorted.reduce(function (m, n) { return Math.max(m, n.start + n.length); }, 0);
    var fit = rootPc != null ? scaleFitReport(sorted, rootPc, scaleId || 'major') : null;
    return {
      noteCount: sorted.length,
      range: { low: Math.min.apply(null, pitches), high: Math.max.apply(null, pitches),
        semitones: Math.max.apply(null, pitches) - Math.min.apply(null, pitches) },
      contour: melodyContour(sorted),
      leapRatio: intervals.length ? Math.round(leaps / intervals.length * 100) / 100 : 0,
      stepRatio: intervals.length ? Math.round(steps / intervals.length * 100) / 100 : 0,
      repeatRatio: intervals.length ? Math.round(repeats / intervals.length * 100) / 100 : 0,
      densityPerBeat: totalBeats ? Math.round(sorted.length / totalBeats * 100) / 100 : 0,
      averageVelocity: Math.round(sorted.reduce(function (a, n) { return a + n.velocity; }, 0) / sorted.length),
      scaleFit: fit,
      detectedKeys: detectKey(sorted, { limit: 3 })
    };
  }
  function findMotifs(notes, motifLength) {
    var sorted = sortNotes(notes);
    var len = clampInt(numOr(motifLength, 4), 2, 16);
    var groups = {};
    var i;
    var j;
    var key;
    for (i = 0; i + len <= sorted.length; i++) {
      var intervals = [];
      for (j = 1; j < len; j++) intervals.push(sorted[i + j].pitch - sorted[i + j - 1].pitch);
      key = intervals.join(',');
      if (!groups[key]) groups[key] = [];
      groups[key].push({ startIndex: i, startBeat: sorted[i].start, firstPitch: sorted[i].pitch });
    }
    return Object.keys(groups)
      .filter(function (k) { return groups[k].length > 1; })
      .map(function (k) {
        return { intervals: k.split(',').map(Number), occurrences: groups[k], count: groups[k].length };
      })
      .sort(function (a, b) { return b.count - a.count; });
  }
  function harmonizeMelody(notes, options) {
    var opts = options || {};
    var rootPc = parsePitchClass(opts.rootPc || 0);
    var scaleId = opts.scaleId || 'major';
    var intervalDegrees = opts.intervalDegrees || [3];
    var out = copyNotes(notes);
    var sorted = sortNotes(notes);
    var i;
    var j;
    for (i = 0; i < sorted.length; i++) {
      for (j = 0; j < intervalDegrees.length; j++) {
        var harmonyPitch = diatonicTransposePitch(sorted[i].pitch, intervalDegrees[j] - 1, rootPc, scaleId);
        if (opts.below) harmonyPitch = diatonicTransposePitch(sorted[i].pitch, -(intervalDegrees[j] - 1), rootPc, scaleId);
        out.push(makeNote(harmonyPitch, sorted[i].start, sorted[i].length,
          clampInt(sorted[i].velocity * 0.85, 1, 127), { harmony: true }));
      }
    }
    return sortNotes(out);
  }
  function counterMelody(notes, options) {
    var opts = options || {};
    var rng = makeRng(opts.seed == null ? 'counter' : opts.seed);
    var rootPc = parsePitchClass(opts.rootPc || 0);
    var scaleId = opts.scaleId || 'major';
    var sorted = sortNotes(notes);
    var out = [];
    var i;
    for (i = 0; i < sorted.length; i++) {
      if (rng.chance(numOr(opts.density, 0.6))) {
        var offset = rng.pick([-5, -4, -3, 3, 4, 5]);
        var pitch = diatonicTransposePitch(sorted[i].pitch, offset, rootPc, scaleId);
        out.push(makeNote(pitch, sorted[i].start + sorted[i].length / 2,
          sorted[i].length / 2, clampInt(sorted[i].velocity * 0.8, 1, 127)));
      }
    }
    return sortNotes(out);
  }

  function spellPitch(pitch, keyRootPc, scaleId) {
    var pc = pitchClass(pitch);
    var sig = keySignature(keyRootPc || 0, /minor/.test(scaleId || '') ? 'minor' : 'major');
    var preferFlats = sig && sig.preferFlats;
    var name = preferFlats ? NOTE_NAMES_FLAT[pc] : NOTE_NAMES_SHARP[pc];
    return {
      pitch: pitch,
      name: name + octaveOf(pitch),
      letter: name[0],
      accidental: name.slice(1),
      octave: octaveOf(pitch),
      staffStep: LETTER_INDEX[name[0]] + octaveOf(pitch) * 7
    };
  }
  function enharmonicNames(pitch) {
    var pc = pitchClass(pitch);
    var out = [];
    var letter;
    var acc;
    var i;
    for (i = 0; i < INDEX_LETTER.length; i++) {
      letter = INDEX_LETTER[i];
      acc = mod(pc - LETTER_PC[letter] + 6, 12) - 6;
      if (acc >= -2 && acc <= 2) {
        var suffix = acc === 0 ? '' : (acc > 0 ? new Array(acc + 1).join('#') : new Array(-acc + 1).join('b'));
        out.push(letter + suffix + octaveOf(pitch));
      }
    }
    return out;
  }
  function nashvilleNumber(degree, chordId) {
    var type = getChordType(chordId || 'maj');
    var suffix = type.symbol;
    if (suffix === '') suffix = '';
    return String(clampInt(degree, 1, 7)) + suffix;
  }
  function figuredBass(inversion, chordSize) {
    var size = clampInt(numOr(chordSize, 3), 3, 4);
    if (size === 3) {
      return ['5/3', '6/3', '6/4'][mod(inversion || 0, 3)];
    }
    return ['7', '6/5', '4/3', '4/2'][mod(inversion || 0, 4)];
  }
  function solfegeForPitch(pitch, rootPc, movableDo) {
    if (movableDo === false) return SOLFEGE[pitchClass(pitch)];
    return SOLFEGE[mod(pitchClass(pitch) - parsePitchClass(rootPc), 12)];
  }
  function degreeName(degree, scaleId) {
    var names = ['主音', '上主音', '中音', '下屬音', '屬音', '下中音', '導音／下主音'];
    var d = clampInt(degree, 1, 7);
    return {
      degree: d,
      name: names[d - 1],
      roman: ROMAN[d - 1],
      function: harmonicFunction(d, scaleId || 'major')
    };
  }
  function chordScaleSuggestions(rootPc, chordId) {
    var type = getChordType(chordId);
    var suggestions = [];
    var map = {
      maj7: ['major', 'lydian'],
      maj: ['major', 'lydian', 'major-pentatonic'],
      min7: ['dorian', 'natural-minor', 'minor-pentatonic'],
      min: ['natural-minor', 'dorian', 'harmonic-minor'],
      dom7: ['mixolydian', 'lydian-dominant', 'altered', 'bebop-dominant'],
      halfdim7: ['locrian', 'dorian'],
      dim7: ['diminished-whole-half'],
      minmaj7: ['melodic-minor'],
      aug7: ['whole-tone'],
      sus4: ['mixolydian', 'major']
    };
    var ids = map[type.id] || ['major'];
    var i;
    for (i = 0; i < ids.length; i++) {
      suggestions.push({
        rootPc: parsePitchClass(rootPc),
        scaleId: ids[i],
        name: NOTE_NAMES_SHARP[parsePitchClass(rootPc)] + ' ' + getScale(ids[i]).name,
        mood: getScale(ids[i]).mood,
        avoidNotes: avoidNotes(rootPc, ids[i], chordId)
      });
    }
    return suggestions;
  }
  function avoidNotes(rootPc, scaleId, chordId) {
    var scalePcs = scalePitchClasses(rootPc, scaleId);
    var chordPcs = chordPitchClasses(rootPc, chordId || 'maj');
    var out = [];
    var i;
    var j;
    for (i = 0; i < scalePcs.length; i++) {
      if (chordPcs.indexOf(scalePcs[i]) >= 0) continue;
      for (j = 0; j < chordPcs.length; j++) {
        if (mod(scalePcs[i] - chordPcs[j], 12) === 1) {
          out.push({
            pc: scalePcs[i],
            name: NOTE_NAMES_SHARP[scalePcs[i]],
            reason: '位於和弦音上方半音，長音易衝突'
          });
          break;
        }
      }
    }
    return out;
  }
  function tensionCurve(chords) {
    return chords.map(function (chord, i) {
      var pitches = chord.pitches || chordPitches(60 + chord.rootPc, chord.chordId);
      var tension = chordTension(pitches);
      if (/dom|dim|aug|halfdim/.test(chord.chordId)) tension += 1.5;
      return {
        index: i,
        symbol: chord.symbol || chordSymbol(chord.rootPc, chord.chordId),
        tension: Math.round(tension * 100) / 100,
        normalized: Math.round(clamp(tension / 8, 0, 1) * 100) / 100,
        label: tension < 1 ? '穩定' : (tension < 3 ? '中等張力' : '高張力')
      };
    });
  }
  function segmentNotesByChord(notes, beatsPerSegment) {
    var segment = Math.max(0.25, numOr(beatsPerSegment, 4));
    var sorted = sortNotes(notes);
    var groups = {};
    var i;
    var index;
    for (i = 0; i < sorted.length; i++) {
      index = Math.floor(sorted[i].start / segment);
      if (!groups[index]) groups[index] = [];
      groups[index].push(sorted[i]);
    }
    return Object.keys(groups).map(Number).sort(function (a, b) { return a - b; }).map(function (idx) {
      var group = groups[idx];
      var pitches = uniqueSorted(group.map(function (n) { return n.pitch; }));
      var identified = identifyChord(pitches);
      return {
        index: idx,
        startBeat: idx * segment,
        lengthBeats: segment,
        notes: group,
        pitches: pitches,
        chord: identified[0] || null,
        symbol: identified.length ? identified[0].symbol : '—'
      };
    });
  }
  function analyzeProgressionFromNotes(notes, options) {
    var opts = options || {};
    var segments = segmentNotesByChord(notes, opts.beatsPerChord || 4);
    var keys = detectKey(notes, { limit: 3 });
    var key = keys[0] || { rootPc: 0, scaleId: 'major', name: 'C 大調' };
    return {
      key: key,
      segments: segments.map(function (segment) {
        var analysis = segment.chord
          ? analyzeChordInKey(segment.pitches, key.rootPc, key.scaleId)
          : null;
        return {
          startBeat: segment.startBeat,
          symbol: segment.symbol,
          roman: analysis ? analysis.roman : '—',
          function: analysis ? analysis.function : '—',
          diatonic: analysis ? analysis.diatonic : false
        };
      })
    };
  }
  function transposeProgression(chords, semitones) {
    return chords.map(function (chord) {
      var rootPc = mod(chord.rootPc + Math.round(semitones), 12);
      var out = {};
      var k;
      for (k in chord) {
        if (Object.prototype.hasOwnProperty.call(chord, k)) out[k] = chord[k];
      }
      out.rootPc = rootPc;
      out.symbol = chordSymbol(rootPc, chord.chordId);
      out.name = chordName(rootPc, chord.chordId);
      if (chord.pitches) out.pitches = chord.pitches.map(function (p) { return transposePitch(p, semitones); });
      return out;
    });
  }
  function reharmonize(chords, options) {
    var opts = options || {};
    var style = opts.style || 'jazz';
    return chords.map(function (chord, i) {
      var out = {};
      var k;
      for (k in chord) {
        if (Object.prototype.hasOwnProperty.call(chord, k)) out[k] = chord[k];
      }
      if (style === 'jazz') {
        if (chord.chordId === 'maj') out.chordId = 'maj7';
        if (chord.chordId === 'min') out.chordId = 'min7';
        if (chord.chordId === 'dom7' && i % 2 === 1) out.chordId = 'dom9';
      } else if (style === 'modal') {
        if (chord.chordId === 'maj') out.chordId = 'maj7s11';
        if (chord.chordId === 'min') out.chordId = 'min11';
      } else if (style === 'dark') {
        if (chord.chordId === 'maj') out.chordId = 'min';
        if (chord.chordId === 'maj7') out.chordId = 'minmaj7';
      } else if (style === 'bright') {
        if (chord.chordId === 'min') out.chordId = 'maj';
        if (chord.chordId === 'min7') out.chordId = 'maj7';
      } else if (style === 'tritone' && chord.chordId === 'dom7') {
        var sub = tritoneSubstitution(chord.rootPc);
        out.rootPc = sub.rootPc;
        out.chordId = 'dom7';
      }
      out.symbol = chordSymbol(out.rootPc, out.chordId);
      out.name = chordName(out.rootPc, out.chordId);
      out.pitches = chordPitches(48 + mod(out.rootPc, 12), out.chordId);
      return out;
    });
  }
  function insertPassingChords(chords, options) {
    var opts = options || {};
    var out = [];
    var i;
    var current;
    var next;
    for (i = 0; i < chords.length; i++) {
      current = chords[i];
      next = chords[(i + 1) % chords.length];
      var half = current.lengthBeats / 2;
      out.push({
        rootPc: current.rootPc,
        chordId: current.chordId,
        symbol: current.symbol || chordSymbol(current.rootPc, current.chordId),
        startBeat: current.startBeat,
        lengthBeats: half,
        pitches: current.pitches
      });
      var passingRoot = mod(next.rootPc + 7, 12);
      out.push({
        rootPc: passingRoot,
        chordId: opts.passingChordId || 'dom7',
        symbol: chordSymbol(passingRoot, opts.passingChordId || 'dom7'),
        name: chordName(passingRoot, opts.passingChordId || 'dom7'),
        startBeat: current.startBeat + half,
        lengthBeats: half,
        pitches: chordPitches(48 + passingRoot, opts.passingChordId || 'dom7'),
        passing: true,
        label: '經過屬和弦，導向下一和弦'
      });
    }
    return out;
  }
  function pedalPointNotes(rootMidi, totalBeats, options) {
    var opts = options || {};
    var rhythm = numOr(opts.rhythm, 1);
    var notes = [];
    var beat = 0;
    while (beat < totalBeats) {
      notes.push(makeNote(rootMidi, beat, Math.min(rhythm * 0.95, totalBeats - beat),
        clampInt(numOr(opts.velocity, 96), 1, 127)));
      beat += rhythm;
    }
    return notes;
  }
  function ostinatoNotes(pitches, options) {
    var opts = options || {};
    var pattern = opts.pattern || pitches.map(function (_, i) { return i; });
    var stepBeats = numOr(opts.stepBeats, 0.5);
    var totalBeats = numOr(opts.totalBeats, 16);
    var notes = [];
    var step = 0;
    var beat = 0;
    while (beat < totalBeats) {
      var idx = pattern[step % pattern.length];
      if (idx != null && pitches[idx] != null) {
        notes.push(makeNote(pitches[idx], beat, stepBeats * 0.9,
          clampInt(numOr(opts.velocity, 90) + (step % 4 === 0 ? 10 : 0), 1, 127)));
      }
      beat += stepBeats;
      step += 1;
    }
    return notes;
  }
  function droneNotes(rootMidi, totalBeats, options) {
    var opts = options || {};
    var intervals = opts.intervals || [0, 7, 12];
    return intervals.map(function (iv) {
      return makeNote(rootMidi + iv, 0, totalBeats, clampInt(numOr(opts.velocity, 64), 1, 127));
    });
  }
  function generateSongSketch(options) {
    var opts = options || {};
    var rootPc = parsePitchClass(opts.rootPc || 0);
    var mode = opts.mode || 'major';
    var scaleId = mode === 'minor' ? 'natural-minor' : 'major';
    var progressionId = opts.progressionId || (mode === 'minor' ? 'minor-epic' : 'pop-1564');
    var realized = realizeProgression(progressionId, rootPc, {
      beatsPerChord: opts.beatsPerChord || 4,
      baseMidi: 48
    });
    var repeats = clampInt(numOr(opts.repeats, 2), 1, 16);
    var allChords = [];
    var r;
    var i;
    for (r = 0; r < repeats; r++) {
      for (i = 0; i < realized.chords.length; i++) {
        var copy = {};
        var k;
        for (k in realized.chords[i]) {
          if (Object.prototype.hasOwnProperty.call(realized.chords[i], k)) copy[k] = realized.chords[i][k];
        }
        copy.startBeat += r * realized.totalBeats;
        allChords.push(copy);
      }
    }
    var totalBeats = realized.totalBeats * repeats;
    var melody = generateMelody({
      seed: opts.seed || 'song',
      rootPc: rootPc,
      scaleId: scaleId,
      lengthBeats: totalBeats,
      style: opts.melodyStyle || 'stepwise',
      progression: allChords,
      beatsPerChord: opts.beatsPerChord || 4,
      baseMidi: 65
    });
    var bass = generateBassline(allChords, {
      pattern: opts.bassPattern || 'root-fifth',
      seed: opts.seed || 'song'
    });
    var pad = generateChordPad(allChords, { velocity: 66 });
    var arp = [];
    for (i = 0; i < allChords.length; i++) {
      arp = arp.concat(arpeggiate(allChords[i].pitches.map(function (p) { return p + 12; }), {
        start: allChords[i].startBeat,
        pattern: opts.arpPattern || 'updown',
        rate: 0.25,
        lengthBeats: allChords[i].lengthBeats,
        velocity: 70,
        seed: (opts.seed || 'song') + '-arp-' + i
      }));
    }
    return {
      name: opts.name || '未命名草圖',
      rootPc: rootPc,
      mode: mode,
      scaleId: scaleId,
      bpm: numOr(opts.bpm, 120),
      totalBeats: totalBeats,
      chords: allChords,
      tracks: [
        { name: '旋律', type: 'midi', notes: melody },
        { name: '低音', type: 'midi', notes: bass },
        { name: '和弦墊', type: 'midi', notes: pad },
        { name: '琶音', type: 'midi', notes: sortNotes(arp) }
      ]
    };
  }
  function notesToClip(notes, options) {
    var opts = options || {};
    var sorted = sortNotes(notes);
    var length = opts.lengthBeats || sorted.reduce(function (m, n) {
      return Math.max(m, n.start + n.length);
    }, 0);
    return {
      id: opts.id || nextId('clip'),
      name: opts.name || '片段',
      startBeat: numOr(opts.startBeat, 0),
      lengthBeats: Math.max(0.25, length),
      notes: sorted,
      loopCount: clampInt(numOr(opts.loopCount, 1), 1, 999),
      muted: !!opts.muted
    };
  }
  function clipToNotes(clip, options) {
    var opts = options || {};
    var notes = [];
    var loops = opts.expandLoops ? clampInt(numOr(clip.loopCount, 1), 1, 999) : 1;
    var loop;
    var i;
    var copy;
    for (loop = 0; loop < loops; loop++) {
      for (i = 0; i < (clip.notes || []).length; i++) {
        copy = copyNote(clip.notes[i]);
        copy.start = numOr(clip.startBeat, 0) + loop * clip.lengthBeats + clip.notes[i].start;
        notes.push(copy);
      }
    }
    return sortNotes(notes);
  }
  function validateNote(note) {
    var errors = [];
    if (!note || typeof note !== 'object') return ['音符不是物件'];
    if (!isNum(note.pitch) || note.pitch < 0 || note.pitch > 127) errors.push('音高超出 0–127');
    if (!isNum(note.start) || note.start < 0) errors.push('起始拍點不正確');
    if (!isNum(note.length) || note.length <= 0) errors.push('長度必須大於 0');
    if (!isNum(note.velocity) || note.velocity < 1 || note.velocity > 127) errors.push('力度超出 1–127');
    return errors;
  }
  function sanitizeNotes(notes) {
    if (!Array.isArray(notes)) return [];
    return notes.filter(function (note) {
      return note && isNum(note.pitch);
    }).map(function (note) {
      return makeNote(note.pitch, Math.max(0, numOr(note.start, 0)),
        Math.max(0.01, numOr(note.length, 0.25)),
        clampInt(numOr(note.velocity, 96), 1, 127),
        note.id ? { id: note.id } : null);
    });
  }
  function noteRange(notes) {
    var sorted = sortNotes(notes);
    if (!sorted.length) return null;
    var pitches = sorted.map(function (n) { return n.pitch; });
    return {
      low: Math.min.apply(null, pitches),
      high: Math.max.apply(null, pitches),
      lowName: midiToName(Math.min.apply(null, pitches)),
      highName: midiToName(Math.max.apply(null, pitches)),
      spanSemitones: Math.max.apply(null, pitches) - Math.min.apply(null, pitches),
      startBeat: Math.min.apply(null, sorted.map(function (n) { return n.start; })),
      endBeat: sorted.reduce(function (m, n) { return Math.max(m, n.start + n.length); }, 0)
    };
  }
  function pitchHistogram(notes) {
    var hist = {};
    var sorted = sortNotes(notes);
    var i;
    for (i = 0; i < sorted.length; i++) {
      var name = midiToName(sorted[i].pitch);
      hist[name] = (hist[name] || 0) + 1;
    }
    return Object.keys(hist).map(function (name) {
      return { name: name, count: hist[name] };
    }).sort(function (a, b) { return b.count - a.count; });
  }
  function rhythmHistogram(notes) {
    var hist = {};
    var sorted = sortNotes(notes);
    var i;
    for (i = 0; i < sorted.length; i++) {
      var key = String(Math.round(sorted[i].length * 1000) / 1000);
      hist[key] = (hist[key] || 0) + 1;
    }
    return Object.keys(hist).map(function (key) {
      return {
        beats: Number(key),
        count: hist[key],
        noteValue: nearestNoteValue(Number(key)).name
      };
    }).sort(function (a, b) { return b.count - a.count; });
  }
  function microtonalFrequency(rootPitch, centsOffset, referenceA) {
    return midiToFrequency(rootPitch + numOr(centsOffset, 0) / 100, referenceA);
  }
  function edoFrequency(rootPitch, step, divisions, referenceA) {
    var div = Math.max(1, Math.round(numOr(divisions, 12)));
    return midiToFrequency(rootPitch, referenceA) * Math.pow(2, step / div);
  }
  function edoTable(rootPitch, divisions) {
    var div = clampInt(numOr(divisions, 19), 2, 72);
    var out = [];
    var i;
    for (i = 0; i <= div; i++) {
      out.push({
        step: i,
        cents: Math.round(i * 1200 / div),
        frequency: edoFrequency(rootPitch, i, div),
        nearestMidi: Math.round(rootPitch + i * 12 / div)
      });
    }
    return out;
  }
  function harmonicSeries(rootPitch, count, referenceA) {
    var rootFreq = midiToFrequency(rootPitch, referenceA);
    var out = [];
    var i;
    for (i = 1; i <= clampInt(numOr(count, 16), 1, 64); i++) {
      var freq = rootFreq * i;
      var nearest = frequencyToNote(freq, referenceA);
      out.push({
        harmonic: i,
        frequency: freq,
        nearestMidi: nearest ? nearest.midi : null,
        nearestName: nearest ? nearest.name : null,
        centsDeviation: nearest ? nearest.cents : null
      });
    }
    return out;
  }
  function subharmonicSeries(rootPitch, count, referenceA) {
    var rootFreq = midiToFrequency(rootPitch, referenceA);
    var out = [];
    var i;
    for (i = 1; i <= clampInt(numOr(count, 8), 1, 32); i++) {
      out.push({
        divisor: i,
        frequency: rootFreq / i,
        nearestName: frequencyToNote(rootFreq / i, referenceA).name
      });
    }
    return out;
  }

  KOS.daw.theory = {
    NOTE_NAMES_SHARP: NOTE_NAMES_SHARP,
    NOTE_NAMES_FLAT: NOTE_NAMES_FLAT,
    NOTE_NAMES_ZH: NOTE_NAMES_ZH,
    SOLFEGE: SOLFEGE,
    JUST_RATIOS: JUST_RATIOS,
    INTERVALS: INTERVALS,
    SCALES: SCALES,
    CHORD_TYPES: CHORD_TYPES,
    CIRCLE_OF_FIFTHS: CIRCLE_OF_FIFTHS,
    PROGRESSIONS: PROGRESSIONS,
    CADENCES: CADENCES,
    ARP_PATTERNS: ARP_PATTERNS,
    EUCLIDEAN_PRESETS: EUCLIDEAN_PRESETS,
    NOTE_VALUES: NOTE_VALUES,
    MELODY_STYLES: MELODY_STYLES,
    BASS_PATTERNS: BASS_PATTERNS,
    KS_MAJOR: KS_MAJOR,
    KS_MINOR: KS_MINOR,
    clamp: clamp,
    clampInt: clampInt,
    mod: mod,
    isNum: isNum,
    numOr: numOr,
    copyNote: copyNote,
    copyNotes: copyNotes,
    sortNotes: sortNotes,
    uniqueSorted: uniqueSorted,
    hashSeed: hashSeed,
    makeRng: makeRng,
    nextId: nextId,
    makeNote: makeNote,
    pitchClass: pitchClass,
    octaveOf: octaveOf,
    midiToName: midiToName,
    nameToMidi: nameToMidi,
    parsePitchClass: parsePitchClass,
    midiToFrequency: midiToFrequency,
    frequencyToMidi: frequencyToMidi,
    frequencyToNote: frequencyToNote,
    centsBetween: centsBetween,
    centsToRatio: centsToRatio,
    ratioToCents: ratioToCents,
    detuneFrequency: detuneFrequency,
    justIntonationFrequency: justIntonationFrequency,
    tuningTable: tuningTable,
    pythagoreanFrequency: pythagoreanFrequency,
    pitchBendSemitones: pitchBendSemitones,
    frequencyWithBend: frequencyWithBend,
    intervalInfo: intervalInfo,
    intervalBetween: intervalBetween,
    invertInterval: invertInterval,
    transposePitch: transposePitch,
    diatonicTransposePitch: diatonicTransposePitch,
    getScale: getScale,
    listScales: listScales,
    scalePitchClasses: scalePitchClasses,
    scaleNotes: scaleNotes,
    scalePitchesInRange: scalePitchesInRange,
    isInScale: isInScale,
    scaleDegree: scaleDegree,
    degreeToPitch: degreeToPitch,
    snapToScale: snapToScale,
    snapNotesToScale: snapNotesToScale,
    scaleStepPattern: scaleStepPattern,
    modesOfScale: modesOfScale,
    findScaleByIntervals: findScaleByIntervals,
    relativeMajor: relativeMajor,
    relativeMinor: relativeMinor,
    parallelScale: parallelScale,
    getChordType: getChordType,
    listChordTypes: listChordTypes,
    chordPitches: chordPitches,
    chordSymbol: chordSymbol,
    chordName: chordName,
    parseChordSymbol: parseChordSymbol,
    invertChord: invertChord,
    chordInversionName: chordInversionName,
    dropVoicing: dropVoicing,
    drop2Voicing: drop2Voicing,
    drop3Voicing: drop3Voicing,
    openVoicing: openVoicing,
    closedVoicing: closedVoicing,
    spreadVoicing: spreadVoicing,
    shellVoicing: shellVoicing,
    rootlessVoicing: rootlessVoicing,
    upperStructure: upperStructure,
    identifyChord: identifyChord,
    bestChordName: bestChordName,
    chordTension: chordTension,
    chordFromScaleDegree: chordFromScaleDegree,
    diatonicChords: diatonicChords,
    romanForDegree: romanForDegree,
    harmonicFunction: harmonicFunction,
    analyzeChordInKey: analyzeChordInKey,
    borrowedChords: borrowedChords,
    secondaryDominant: secondaryDominant,
    tritoneSubstitution: tritoneSubstitution,
    circleOfFifths: circleOfFifths,
    keySignature: keySignature,
    fifthsDistance: fifthsDistance,
    neighboringKeys: neighboringKeys,
    modulationSuggestions: modulationSuggestions,
    pivotChords: pivotChords,
    pitchClassHistogram: pitchClassHistogram,
    correlation: correlation,
    rotateProfile: rotateProfile,
    detectKey: detectKey,
    detectScale: detectScale,
    notesOutsideScale: notesOutsideScale,
    scaleFitReport: scaleFitReport,
    listProgressions: listProgressions,
    getProgression: getProgression,
    realizeProgression: realizeProgression,
    progressionToNotes: progressionToNotes,
    listCadences: listCadences,
    generateProgression: generateProgression,
    nextChordSuggestions: nextChordSuggestions,
    voiceLeadingCost: voiceLeadingCost,
    allVoicingsInRange: allVoicingsInRange,
    nearestVoicing: nearestVoicing,
    smoothProgressionVoicings: smoothProgressionVoicings,
    chordPitchClasses: chordPitchClasses,
    commonTones: commonTones,
    checkParallelFifths: checkParallelFifths,
    resolveLeadingTone: resolveLeadingTone,
    fourPartHarmony: fourPartHarmony,
    arpSequence: arpSequence,
    arpeggiate: arpeggiate,
    strumNotes: strumNotes,
    glissandoNotes: glissandoNotes,
    graceNotes: graceNotes,
    trillNotes: trillNotes,
    quantizeValue: quantizeValue,
    quantizeNotes: quantizeNotes,
    swingOffset: swingOffset,
    applySwing: applySwing,
    humanizeNotes: humanizeNotes,
    transposeNotes: transposeNotes,
    diatonicTransposeNotes: diatonicTransposeNotes,
    invertNotes: invertNotes,
    retrogradeNotes: retrogradeNotes,
    reversePitchOrder: reversePitchOrder,
    stretchNotes: stretchNotes,
    shiftNotes: shiftNotes,
    rotateNotes: rotateNotes,
    legatoNotes: legatoNotes,
    staccatoNotes: staccatoNotes,
    setGateLength: setGateLength,
    fixedLengthNotes: fixedLengthNotes,
    velocityCurve: velocityCurve,
    scaleVelocities: scaleVelocities,
    compressVelocities: compressVelocities,
    removeDuplicateNotes: removeDuplicateNotes,
    mergeOverlappingNotes: mergeOverlappingNotes,
    splitNote: splitNote,
    sliceNotes: sliceNotes,
    repeatNotes: repeatNotes,
    euclideanRhythm: euclideanRhythm,
    rotateArray: rotateArray,
    euclideanPreset: euclideanPreset,
    rhythmToNotes: rhythmToNotes,
    polyrhythm: polyrhythm,
    polymeterLengths: polymeterLengths,
    gcd: gcd,
    lcm: lcm,
    tupletBeats: tupletBeats,
    noteValueBeats: noteValueBeats,
    nearestNoteValue: nearestNoteValue,
    timeSignatureInfo: timeSignatureInfo,
    barBeatToBeats: barBeatToBeats,
    beatsToBarBeat: beatsToBarBeat,
    formatBeatPosition: formatBeatPosition,
    normalizeTempoMap: normalizeTempoMap,
    bpmAtBeat: bpmAtBeat,
    beatsToSeconds: beatsToSeconds,
    secondsToBeats: secondsToBeats,
    tempoRampBeatsToSeconds: tempoRampBeatsToSeconds,
    bpmFromTapTimes: bpmFromTapTimes,
    delayTimeMs: delayTimeMs,
    delayTimesTable: delayTimesTable,
    lfoRateForBeats: lfoRateForBeats,
    samplesPerBeat: samplesPerBeat,
    beatsToSamples: beatsToSamples,
    metronomePattern: metronomePattern,
    countInNotes: countInNotes,
    generateMelody: generateMelody,
    markovTrain: markovTrain,
    markovGenerate: markovGenerate,
    generateBassline: generateBassline,
    walkingBass: walkingBass,
    generateChordPad: generateChordPad,
    generateComping: generateComping,
    melodyContour: melodyContour,
    analyzeMelody: analyzeMelody,
    findMotifs: findMotifs,
    harmonizeMelody: harmonizeMelody,
    counterMelody: counterMelody,
    spellPitch: spellPitch,
    enharmonicNames: enharmonicNames,
    nashvilleNumber: nashvilleNumber,
    figuredBass: figuredBass,
    solfegeForPitch: solfegeForPitch,
    degreeName: degreeName,
    chordScaleSuggestions: chordScaleSuggestions,
    avoidNotes: avoidNotes,
    tensionCurve: tensionCurve,
    segmentNotesByChord: segmentNotesByChord,
    analyzeProgressionFromNotes: analyzeProgressionFromNotes,
    transposeProgression: transposeProgression,
    reharmonize: reharmonize,
    insertPassingChords: insertPassingChords,
    pedalPointNotes: pedalPointNotes,
    ostinatoNotes: ostinatoNotes,
    droneNotes: droneNotes,
    generateSongSketch: generateSongSketch,
    notesToClip: notesToClip,
    clipToNotes: clipToNotes,
    validateNote: validateNote,
    sanitizeNotes: sanitizeNotes,
    noteRange: noteRange,
    pitchHistogram: pitchHistogram,
    rhythmHistogram: rhythmHistogram,
    microtonalFrequency: microtonalFrequency,
    edoFrequency: edoFrequency,
    edoTable: edoTable,
    harmonicSeries: harmonicSeries,
    subharmonicSeries: subharmonicSeries,
    version: 1
  };
})();
