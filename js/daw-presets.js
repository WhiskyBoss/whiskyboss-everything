// WhiskyBoss Studio (DAW) — 預設庫：樂器 / 效果 / 示範歌曲 / 模板 / 和弦與律動
// 純邏輯、零相依、可在 Node vm 無 DOM 環境載入。所有旋律皆為原創。
var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.daw = KOS.daw || {};
(function () {
  'use strict';

  // ---------------------------------------------------------------- utils
  function clamp(v, lo, hi) { v = +v; if (!isFinite(v)) v = lo; return v < lo ? lo : (v > hi ? hi : v); }
  function clamp01(v) { return clamp(v, 0, 1); }
  function round(v, places) { var m = Math.pow(10, places == null ? 3 : places); return Math.round(v * m) / m; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function deepCopy(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) { var a = []; for (var i = 0; i < v.length; i++) a.push(deepCopy(v[i])); return a; }
    var o = {}; for (var k in v) if (Object.prototype.hasOwnProperty.call(v, k)) o[k] = deepCopy(v[k]);
    return o;
  }
  function merge(base, over) {
    var out = deepCopy(base || {});
    if (!isObj(over)) return out;
    for (var k in over) {
      if (!Object.prototype.hasOwnProperty.call(over, k)) continue;
      if (isObj(out[k]) && isObj(over[k])) out[k] = merge(out[k], over[k]);
      else out[k] = deepCopy(over[k]);
    }
    return out;
  }
  // Deterministic seeded RNG (mulberry32) so random presets / humanize are reproducible.
  function makeRng(seed) {
    var s = (seed == null ? 123456789 : (seed >>> 0)) || 987654321;
    if (typeof seed === 'string') { s = 2166136261; for (var i = 0; i < seed.length; i++) { s ^= seed.charCodeAt(i); s = Math.imul(s, 16777619); } s = s >>> 0; }
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      var t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function rngRange(rng, lo, hi) { return lo + rng() * (hi - lo); }
  function rngPick(rng, arr) { return arr[Math.floor(rng() * arr.length) % arr.length]; }
  function shuffleSeeded(arr, seed) {
    var rng = makeRng(seed), out = arr.slice();
    for (var i = out.length - 1; i > 0; i--) { var j = Math.floor(rng() * (i + 1)); var t = out[i]; out[i] = out[j]; out[j] = t; }
    return out;
  }
  var idCounter = 0;
  function nextId(prefix) { idCounter++; return (prefix || 'id') + '-' + idCounter.toString(36); }
  function resetIds() { idCounter = 0; }
  function slugify(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-+|-+$/g, '') || 'preset';
  }
  function storageGet(key) {
    try { if (KOS.storage && typeof KOS.storage.get === 'function') return KOS.storage.get(key); } catch (e) { /* guarded */ }
    try { if (typeof localStorage !== 'undefined') { var v = localStorage.getItem('kos:' + key); return v == null ? null : JSON.parse(v); } } catch (e2) { /* guarded */ }
    return null;
  }
  function storageSet(key, value) {
    try { if (KOS.storage && typeof KOS.storage.set === 'function') { KOS.storage.set(key, value); return true; } } catch (e) { /* guarded */ }
    try { if (typeof localStorage !== 'undefined') { localStorage.setItem('kos:' + key, JSON.stringify(value)); return true; } } catch (e2) { /* guarded */ }
    return false;
  }

  // ---------------------------------------------------------- music theory
  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var NOTE_NAMES_ZH = ['Do', '升Do', 'Re', '升Re', 'Mi', 'Fa', '升Fa', 'Sol', '升Sol', 'La', '升La', 'Si'];
  var FLAT_ALIASES = { Db: 1, Eb: 3, Gb: 6, Ab: 8, Bb: 10, 'B#': 0, 'E#': 5, Fb: 4, Cb: 11 };
  function midiToName(midi) {
    midi = Math.round(clamp(midi, 0, 127));
    return NOTE_NAMES[midi % 12] + (Math.floor(midi / 12) - 1);
  }
  function midiToNameZh(midi) {
    midi = Math.round(clamp(midi, 0, 127));
    return NOTE_NAMES_ZH[midi % 12] + (Math.floor(midi / 12) - 1);
  }
  function nameToMidi(name) {
    if (typeof name === 'number') return Math.round(clamp(name, 0, 127));
    var m = /^([A-Ga-g])([#b]?)(-?\d+)$/.exec(String(name || '').trim());
    if (!m) return null;
    var letter = m[1].toUpperCase() + m[2];
    var pc;
    if (Object.prototype.hasOwnProperty.call(FLAT_ALIASES, letter)) pc = FLAT_ALIASES[letter];
    else { pc = NOTE_NAMES.indexOf(letter); if (pc < 0) return null; }
    return clamp(pc + (parseInt(m[3], 10) + 1) * 12, 0, 127);
  }
  function pitchClass(midi) { return ((Math.round(midi) % 12) + 12) % 12; }
  function midiToFreq(midi, a4) { return (a4 || 440) * Math.pow(2, (midi - 69) / 12); }
  function freqToMidi(freq, a4) { return 69 + 12 * Math.log2(Math.max(1, freq) / (a4 || 440)); }
  function intervalName(semitones) {
    var names = ['完全一度', '小二度', '大二度', '小三度', '大三度', '完全四度', '增四度', '完全五度',
      '小六度', '大六度', '小七度', '大七度', '完全八度', '小九度', '大九度', '小十度', '大十度'];
    var s = Math.abs(Math.round(semitones));
    if (s < names.length) return names[s];
    return s + ' 個半音';
  }

  // Scale definitions: semitone offsets from root. zh-TW display names.
  var SCALE_DEFS = [
    ['major', '大調（伊奧尼亞）', [0, 2, 4, 5, 7, 9, 11], '明亮、穩定，流行與古典基礎'],
    ['natural-minor', '自然小調（愛奧尼亞）', [0, 2, 3, 5, 7, 8, 10], '憂鬱、內斂'],
    ['harmonic-minor', '和聲小調', [0, 2, 3, 5, 7, 8, 11], '帶異國張力的導音'],
    ['melodic-minor', '旋律小調（上行）', [0, 2, 3, 5, 7, 9, 11], '爵士即興常用'],
    ['dorian', '多利安調式', [0, 2, 3, 5, 7, 9, 10], '小調但明亮，Funk / 爵士'],
    ['phrygian', '弗里吉亞調式', [0, 1, 3, 5, 7, 8, 10], '陰暗、西班牙風味'],
    ['lydian', '利地安調式', [0, 2, 4, 6, 7, 9, 11], '漂浮、夢幻'],
    ['mixolydian', '混合利地安調式', [0, 2, 4, 5, 7, 9, 10], '藍調搖滾、民謠'],
    ['locrian', '洛克里亞調式', [0, 1, 3, 5, 6, 8, 10], '不穩定，半減和弦'],
    ['major-pentatonic', '大調五聲音階', [0, 2, 4, 7, 9], '怎麼彈都好聽，民謠與流行'],
    ['minor-pentatonic', '小調五聲音階', [0, 3, 5, 7, 10], '搖滾與藍調骨幹'],
    ['blues', '藍調音階', [0, 3, 5, 6, 7, 10], '加入藍音的五聲'],
    ['whole-tone', '全音音階', [0, 2, 4, 6, 8, 10], '印象派、夢境感'],
    ['diminished', '減音階（半全）', [0, 1, 3, 4, 6, 7, 9, 10], '爵士張力、屬和弦'],
    ['augmented', '增音階', [0, 3, 4, 7, 8, 11], '對稱、懸浮'],
    ['chromatic', '半音階', [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], '全部十二音'],
    ['gong', '宮調式（五聲）', [0, 2, 4, 7, 9], '東方五聲，宮為主音'],
    ['shang', '商調式（五聲）', [0, 2, 5, 7, 10], '東方五聲，商為主音'],
    ['jue', '角調式（五聲）', [0, 3, 5, 8, 10], '東方五聲，角為主音'],
    ['zhi', '徵調式（五聲）', [0, 2, 5, 7, 9], '東方五聲，徵為主音'],
    ['yu', '羽調式（五聲）', [0, 3, 5, 7, 10], '東方五聲，羽為主音'],
    ['hirajoshi', '平調子（日式）', [0, 2, 3, 7, 8], '日式傳統氛圍'],
    ['in-sen', '陰旋（日式）', [0, 1, 5, 7, 10], '陰翳的日式色彩'],
    ['hungarian-minor', '匈牙利小調', [0, 2, 3, 6, 7, 8, 11], '吉普賽風情'],
    ['neapolitan-minor', '那不勒斯小調', [0, 1, 3, 5, 7, 8, 11], '古典戲劇張力'],
    ['bebop-dominant', 'Bebop 屬音階', [0, 2, 4, 5, 7, 9, 10, 11], '爵士八音經過音'],
    ['altered', '變化音階', [0, 1, 3, 4, 6, 8, 10], '屬和弦的全部變化音'],
    ['lydian-dominant', '利地安屬音階', [0, 2, 4, 6, 7, 9, 10], '融合爵士常用'],
    ['prometheus', '普羅米修斯音階', [0, 2, 4, 6, 9, 10], '史克里亞賓神秘和弦來源']
  ];
  var SCALES = {};
  SCALE_DEFS.forEach(function (d) {
    SCALES[d[0]] = { id: d[0], name: d[1], intervals: d[2].slice(), description: d[3] };
  });
  function getScale(id) { return SCALES[id] || SCALES.major; }
  function scaleNotes(rootMidi, scaleId, octaves) {
    var iv = getScale(scaleId).intervals, out = [], oct = octaves || 1;
    for (var o = 0; o < oct; o++) for (var i = 0; i < iv.length; i++) out.push(rootMidi + o * 12 + iv[i]);
    out.push(rootMidi + oct * 12);
    return out.filter(function (n) { return n >= 0 && n <= 127; });
  }
  // Degree is 1-based and may exceed one octave or be <=0 (wraps below root).
  function scaleDegreeToMidi(rootMidi, scaleId, degree) {
    var iv = getScale(scaleId).intervals, n = iv.length;
    var idx = Math.round(degree) - 1;
    var oct = Math.floor(idx / n);
    return rootMidi + oct * 12 + iv[((idx % n) + n) % n];
  }
  function nearestScaleNote(midi, rootMidi, scaleId) {
    var iv = getScale(scaleId).intervals, best = midi, bestDist = 99;
    for (var d = -12; d <= 12; d++) {
      var cand = midi + d;
      if (iv.indexOf(pitchClass(cand - rootMidi)) >= 0 && Math.abs(d) < bestDist) { best = cand; bestDist = Math.abs(d); }
    }
    return best;
  }
  function isInScale(midi, rootMidi, scaleId) {
    return getScale(scaleId).intervals.indexOf(pitchClass(midi - rootMidi)) >= 0;
  }

  // Chord qualities: intervals from chord root.
  var CHORD_QUALITIES = {
    '': { name: '大三和弦', intervals: [0, 4, 7], symbol: '' },
    maj: { name: '大三和弦', intervals: [0, 4, 7], symbol: '' },
    m: { name: '小三和弦', intervals: [0, 3, 7], symbol: 'm' },
    min: { name: '小三和弦', intervals: [0, 3, 7], symbol: 'm' },
    dim: { name: '減三和弦', intervals: [0, 3, 6], symbol: 'dim' },
    aug: { name: '增三和弦', intervals: [0, 4, 8], symbol: 'aug' },
    sus2: { name: '掛二和弦', intervals: [0, 2, 7], symbol: 'sus2' },
    sus4: { name: '掛四和弦', intervals: [0, 5, 7], symbol: 'sus4' },
    '5': { name: '強力和弦', intervals: [0, 7, 12], symbol: '5' },
    '6': { name: '大六和弦', intervals: [0, 4, 7, 9], symbol: '6' },
    m6: { name: '小六和弦', intervals: [0, 3, 7, 9], symbol: 'm6' },
    '7': { name: '屬七和弦', intervals: [0, 4, 7, 10], symbol: '7' },
    maj7: { name: '大七和弦', intervals: [0, 4, 7, 11], symbol: 'maj7' },
    m7: { name: '小七和弦', intervals: [0, 3, 7, 10], symbol: 'm7' },
    mMaj7: { name: '小大七和弦', intervals: [0, 3, 7, 11], symbol: 'mMaj7' },
    dim7: { name: '減七和弦', intervals: [0, 3, 6, 9], symbol: 'dim7' },
    m7b5: { name: '半減七和弦', intervals: [0, 3, 6, 10], symbol: 'm7b5' },
    aug7: { name: '增屬七和弦', intervals: [0, 4, 8, 10], symbol: 'aug7' },
    add9: { name: '加九和弦', intervals: [0, 4, 7, 14], symbol: 'add9' },
    madd9: { name: '小加九和弦', intervals: [0, 3, 7, 14], symbol: 'madd9' },
    '9': { name: '屬九和弦', intervals: [0, 4, 7, 10, 14], symbol: '9' },
    maj9: { name: '大九和弦', intervals: [0, 4, 7, 11, 14], symbol: 'maj9' },
    m9: { name: '小九和弦', intervals: [0, 3, 7, 10, 14], symbol: 'm9' },
    '11': { name: '屬十一和弦', intervals: [0, 4, 7, 10, 14, 17], symbol: '11' },
    m11: { name: '小十一和弦', intervals: [0, 3, 7, 10, 14, 17], symbol: 'm11' },
    '13': { name: '屬十三和弦', intervals: [0, 4, 7, 10, 14, 21], symbol: '13' },
    maj13: { name: '大十三和弦', intervals: [0, 4, 7, 11, 14, 21], symbol: 'maj13' },
    '7sus4': { name: '屬七掛四', intervals: [0, 5, 7, 10], symbol: '7sus4' },
    '7b9': { name: '屬七降九', intervals: [0, 4, 7, 10, 13], symbol: '7b9' },
    '7s9': { name: '屬七升九', intervals: [0, 4, 7, 10, 15], symbol: '7#9' },
    '7b5': { name: '屬七降五', intervals: [0, 4, 6, 10], symbol: '7b5' }
  };
  function chordNotes(rootMidi, quality, inversion, octaveSpread) {
    var q = CHORD_QUALITIES[quality || ''] || CHORD_QUALITIES[''];
    var notes = q.intervals.map(function (iv) { return rootMidi + iv; });
    var inv = ((inversion || 0) % notes.length + notes.length) % notes.length;
    for (var i = 0; i < inv; i++) notes[i] += 12;
    notes.sort(function (a, b) { return a - b; });
    if (octaveSpread) {
      // Open voicing: lift every second note an octave for a wider pad sound.
      notes = notes.map(function (n, idx) { return idx % 2 === 1 ? n + 12 : n; }).sort(function (a, b) { return a - b; });
    }
    return notes.filter(function (n) { return n >= 0 && n <= 127; });
  }
  function chordName(rootMidi, quality) {
    var q = CHORD_QUALITIES[quality || ''] || CHORD_QUALITIES[''];
    return NOTE_NAMES[pitchClass(rootMidi)] + q.symbol;
  }
  // Parse a roman numeral token like "vi", "IVmaj7", "bVII", "ii7", "V7/ii" (secondary ignored -> base).
  function parseRoman(token) {
    var t = String(token || '').trim();
    var slash = t.split('/'); t = slash[0];
    var m = /^([b#]?)(VII|VI|IV|V|III|II|I|vii|vi|iv|v|iii|ii|i)(.*)$/.exec(t);
    if (!m) return null;
    var numerals = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7 };
    var upper = m[2].toUpperCase();
    var degree = numerals[upper];
    var isMinor = m[2] === m[2].toLowerCase();
    var suffix = m[3] || '';
    var quality = suffix;
    if (!quality) quality = isMinor ? 'm' : '';
    else if (isMinor && /^(7|9|11|13|6)$/.test(suffix)) quality = 'm' + suffix;
    else if (isMinor && suffix === 'maj7') quality = 'mMaj7';
    if (suffix === 'o' || suffix === 'dim') quality = 'dim';
    if (suffix === 'ø' || suffix === 'm7b5') quality = 'm7b5';
    if (!CHORD_QUALITIES[quality]) quality = isMinor ? 'm' : '';
    return {
      degree: degree, minor: isMinor, quality: quality,
      accidental: m[1] === 'b' ? -1 : (m[1] === '#' ? 1 : 0),
      secondaryOf: slash[1] || null, token: token
    };
  }
  // Realize a progression (array of roman tokens) in a key. Returns chord objects.
  function progressionChords(tokens, keyRootMidi, scaleId) {
    var scale = scaleId || 'major';
    return (tokens || []).map(function (token, i) {
      var r = parseRoman(token);
      if (!r) return { token: token, root: keyRootMidi, quality: '', name: chordName(keyRootMidi, ''), notes: chordNotes(keyRootMidi, ''), degree: 1, index: i };
      var root = scaleDegreeToMidi(keyRootMidi, scale, r.degree) + r.accidental;
      return {
        token: token, root: root, quality: r.quality, degree: r.degree, minor: r.minor,
        name: chordName(root, r.quality), notes: chordNotes(root, r.quality), index: i
      };
    });
  }
  // Voice-lead a sequence of chords: choose inversions minimizing total movement.
  function voiceLead(chords, centerMidi) {
    var center = centerMidi || 60, prev = null, out = [];
    (chords || []).forEach(function (ch) {
      var best = null, bestCost = Infinity;
      for (var inv = 0; inv < 4; inv++) {
        for (var oct = -1; oct <= 1; oct++) {
          var notes = chordNotes(ch.root + oct * 12, ch.quality, inv);
          if (!notes.length) continue;
          var avg = notes.reduce(function (s, n) { return s + n; }, 0) / notes.length;
          var cost = Math.abs(avg - center) * 1.5;
          if (prev) {
            notes.forEach(function (n) {
              var nearest = Math.min.apply(null, prev.map(function (p) { return Math.abs(p - n); }));
              cost += nearest;
            });
          }
          if (cost < bestCost) { bestCost = cost; best = notes; }
        }
      }
      prev = best;
      out.push(merge(ch, { notes: best }));
    });
    return out;
  }
  function transposeNotes(notes, semitones) {
    return (notes || []).map(function (n) { return merge(n, { pitch: clamp(n.pitch + semitones, 0, 127) }); });
  }
  function quantizeBeat(beat, grid, strength) {
    var g = grid || 0.25, s = strength == null ? 1 : clamp01(strength);
    var snapped = Math.round(beat / g) * g;
    return round(beat + (snapped - beat) * s, 4);
  }
  function humanizeNotes(notes, amount, seed) {
    var rng = makeRng(seed), amt = amount == null ? 0.02 : amount;
    return (notes || []).map(function (n) {
      return merge(n, {
        start: Math.max(0, round(n.start + rngRange(rng, -amt, amt), 4)),
        velocity: clamp(Math.round((n.velocity || 100) + rngRange(rng, -8, 8) * (amt / 0.02 || 1)), 1, 127)
      });
    });
  }

  // ------------------------------------------------- instrument param schemas
  var KINDS = ['subtractive', 'fm', 'wavetable', 'additive', 'pluck', 'noise', 'modal', 'drums', 'sampler'];
  var KIND_NAMES = {
    subtractive: '減法合成', fm: 'FM 合成', wavetable: '波表合成', additive: '加法合成',
    pluck: '撥弦物理模型', noise: '噪聲合成', modal: '模態共振', drums: '鼓機', sampler: '取樣器'
  };
  var CATEGORIES = ['貝斯', '主音', 'Pad', '鍵盤', '弦樂', '銅管', '鐘琴', '音效', '鼓組', '取樣'];
  // Numeric ranges used by normalizeParams / mutate / morph. [min, max, default]
  var COMMON_RANGES = {
    cutoff: [40, 18000, 6000], resonance: [0, 1, 0.2], detune: [-100, 100, 0],
    attack: [0.001, 4, 0.01], decay: [0.01, 6, 0.3], sustain: [0, 1, 0.7], release: [0.01, 8, 0.3],
    filterAttack: [0.001, 4, 0.01], filterDecay: [0.01, 6, 0.4], filterSustain: [0, 1, 0.4],
    filterRelease: [0.01, 8, 0.3], filterEnvAmount: [-1, 1, 0.4],
    lfoRate: [0.01, 30, 5], lfoDepth: [0, 1, 0], vibratoRate: [0.1, 12, 5.5], vibratoDepth: [0, 1, 0],
    glide: [0, 1, 0], drive: [0, 1, 0], volume: [0, 1, 0.8], pan: [-1, 1, 0],
    velocitySensitivity: [0, 1, 0.7], keyTracking: [0, 1, 0.5]
  };
  var KIND_RANGES = {
    subtractive: {
      oscMix: [0, 1, 0.5], subLevel: [0, 1, 0], osc2Detune: [-50, 50, 7],
      osc2Interval: [-24, 24, 0], noiseLevel: [0, 1, 0], pulseWidth: [0.05, 0.95, 0.5],
      pwmDepth: [0, 1, 0], ringMod: [0, 1, 0], unisonVoices: [1, 8, 1], unisonDetune: [0, 50, 12],
      filterDrive: [0, 1, 0], highpass: [20, 4000, 20]
    },
    fm: {
      algorithm: [1, 8, 1], ratio1: [0.25, 16, 1], ratio2: [0.25, 16, 2],
      ratio3: [0.25, 16, 3], ratio4: [0.25, 16, 4], modIndex1: [0, 12, 3],
      modIndex2: [0, 12, 2], modIndex3: [0, 12, 1], feedback: [0, 1, 0.1],
      modDecay: [0.01, 8, 1.2], modSustain: [0, 1, 0.3], brightness: [0, 1, 0.6]
    },
    wavetable: {
      position: [0, 1, 0.3], morphRate: [0, 4, 0], warp: [0, 1, 0],
      warpAmount: [0, 1, 0], tableMix: [0, 1, 0.5], unisonVoices: [1, 8, 3],
      unisonDetune: [0, 50, 15], subLevel: [0, 1, 0], noiseLevel: [0, 1, 0]
    },
    additive: {
      harmonicDecay: [0, 1, 0.55], inharmonicity: [0, 1, 0], oddEvenMix: [-1, 1, 0],
      spectralTilt: [-1, 1, 0], partialCount: [1, 32, 16], shimmer: [0, 1, 0],
      formant: [0, 1, 0.5], formantAmount: [0, 1, 0]
    },
    pluck: {
      damping: [0, 1, 0.4], brightness: [0, 1, 0.6], pickPosition: [0.02, 0.5, 0.18],
      bodyResonance: [0, 1, 0.4], bodySize: [0, 1, 0.5], stringCount: [1, 6, 1],
      chorusDetune: [0, 30, 0], pickNoise: [0, 1, 0.3], sympathetic: [0, 1, 0]
    },
    noise: {
      bandpassFreq: [40, 14000, 1200], bandwidth: [0.1, 8, 1.2], sweepRate: [0, 8, 0],
      sweepDepth: [0, 1, 0], grainDensity: [0, 1, 0.5], formant: [0, 1, 0.5],
      formantAmount: [0, 1, 0], lowpass: [40, 18000, 8000]
    },
    modal: {
      material: [0, 1, 0.5], exciterHardness: [0, 1, 0.6], exciterPosition: [0, 1, 0.3],
      modeCount: [2, 24, 10], inharmonicity: [0, 1, 0.3], damping: [0, 1, 0.35],
      bodySize: [0, 1, 0.5], strikeNoise: [0, 1, 0.25]
    },
    drums: {
      kickPitch: [30, 220, 72], kickDecay: [0.05, 2, 0.42], kickClick: [0, 1, 0.5],
      snareTone: [120, 400, 196], snareNoise: [0, 1, 0.65], snareDecay: [0.03, 1, 0.18],
      hatDecay: [0.01, 0.6, 0.06], openHatDecay: [0.05, 2, 0.45], hatBrightness: [0, 1, 0.7],
      tomPitch: [60, 320, 130], clapDecay: [0.05, 1.2, 0.32], cymbalDecay: [0.2, 4, 1.6],
      percPitch: [200, 2400, 820], swing: [0, 0.75, 0], tune: [-12, 12, 0], drive: [0, 1, 0.1]
    },
    sampler: {
      rootNote: [0, 127, 60], loopStart: [0, 1, 0], loopEnd: [0, 1, 1],
      playbackRate: [0.25, 4, 1], grainSize: [0.01, 1, 0.12], grainDensity: [0, 1, 0.5],
      startOffset: [0, 1, 0], timeStretch: [0.25, 4, 1], formantShift: [-12, 12, 0]
    }
  };
  var KIND_ENUMS = {
    subtractive: { waveform: ['sawtooth', 'square', 'triangle', 'sine', 'pulse'], osc2Waveform: ['sawtooth', 'square', 'triangle', 'sine', 'pulse'], filterType: ['lowpass', 'highpass', 'bandpass', 'notch', 'ladder'], lfoTarget: ['filter', 'pitch', 'amp', 'pan', 'pulseWidth'] },
    fm: { filterType: ['lowpass', 'highpass', 'bandpass'], lfoTarget: ['pitch', 'modIndex', 'amp', 'filter'] },
    wavetable: { table: ['basic', 'vocal', 'metallic', 'digital', 'organic', 'harmonic', 'spectral', 'formant'], table2: ['basic', 'vocal', 'metallic', 'digital', 'organic', 'harmonic', 'spectral', 'formant'], warpMode: ['none', 'bend', 'sync', 'fold', 'quantize'], filterType: ['lowpass', 'highpass', 'bandpass', 'comb'], lfoTarget: ['position', 'filter', 'pitch', 'amp'] },
    additive: { filterType: ['lowpass', 'highpass'], lfoTarget: ['amp', 'spectralTilt', 'pitch'] },
    pluck: { excitation: ['pick', 'finger', 'nail', 'bow', 'hammer'], filterType: ['lowpass', 'bandpass'] },
    noise: { noiseType: ['white', 'pink', 'brown', 'blue', 'violet'], filterType: ['bandpass', 'lowpass', 'highpass', 'formant'], lfoTarget: ['bandpassFreq', 'amp', 'pan'] },
    modal: { materialName: ['wood', 'metal', 'glass', 'membrane', 'string', 'ceramic', 'ice', 'stone'], exciter: ['mallet', 'hammer', 'bow', 'finger', 'brush'] },
    drums: { kitStyle: ['electronic', 'acoustic', 'lofi', 'industrial', 'chip', 'jazz', 'trap', 'house'] },
    sampler: { sampleName: ['piano', 'strings', 'choir', 'guitar', 'flute', 'brass', 'vinyl-loop', 'field-rain', 'taipei-street', 'temple-bell', 'ocean', 'synth-stab'], loopMode: ['off', 'forward', 'pingpong', 'grain'] }
  };
  function rangesFor(kind) { return merge(COMMON_RANGES, KIND_RANGES[kind] || {}); }
  function defaultParams(kind) {
    var ranges = rangesFor(kind), out = {};
    for (var k in ranges) out[k] = ranges[k][2];
    var enums = KIND_ENUMS[kind] || {};
    for (var e in enums) out[e] = enums[e][0];
    if (kind === 'additive') out.partials = buildPartials(0.55, 0, 16);
    if (kind === 'modal') out.modes = buildModes(0.5, 0.3, 10, 0.35);
    if (kind === 'sampler') { out.reverse = false; out.loopEnabled = false; }
    if (kind === 'drums') out.pieceLevels = { kick: 1, snare: 0.9, hat: 0.7, openHat: 0.6, tom: 0.8, clap: 0.8, cymbal: 0.6, perc: 0.6 };
    return out;
  }
  function buildPartials(harmonicDecay, oddEvenMix, count) {
    var out = [], n = Math.round(clamp(count || 16, 1, 32));
    for (var i = 1; i <= n; i++) {
      var amp = Math.pow(1 - clamp01(harmonicDecay) * 0.92, i - 1) / i;
      if (i % 2 === 0) amp *= 1 + (oddEvenMix || 0) * 0.8;
      else amp *= 1 - (oddEvenMix || 0) * 0.5;
      out.push(round(clamp01(amp), 4));
    }
    return out;
  }
  function buildModes(material, inharmonicity, count, damping) {
    // Modal frequencies: stiff-string / bar ratios stretched by inharmonicity.
    var out = [], n = Math.round(clamp(count || 10, 2, 24));
    var stretch = 1 + clamp01(inharmonicity) * 0.9 + clamp01(material) * 0.35;
    for (var i = 1; i <= n; i++) {
      var ratio = i * Math.sqrt(1 + (stretch - 1) * (i - 1) * (i - 1) * 0.06);
      out.push({
        freqRatio: round(ratio, 4),
        gain: round(clamp01(Math.pow(0.82 - clamp01(material) * 0.25, i - 1)), 4),
        decay: round(clamp(2.4 * Math.pow(1 - clamp01(damping) * 0.75, i - 1), 0.02, 6), 3)
      });
    }
    return out;
  }
  function normalizeParams(kind, params) {
    var out = defaultParams(kind), ranges = rangesFor(kind), enums = KIND_ENUMS[kind] || {};
    if (!isObj(params)) return out;
    for (var k in params) {
      if (!Object.prototype.hasOwnProperty.call(params, k)) continue;
      var v = params[k];
      if (ranges[k] && typeof v === 'number') out[k] = round(clamp(v, ranges[k][0], ranges[k][1]), 5);
      else if (enums[k]) out[k] = enums[k].indexOf(v) >= 0 ? v : enums[k][0];
      else if (k === 'partials' && Array.isArray(v)) out.partials = v.slice(0, 32).map(function (x) { return round(clamp01(+x || 0), 4); });
      else if (k === 'modes' && Array.isArray(v)) {
        out.modes = v.slice(0, 24).map(function (m) {
          return { freqRatio: round(clamp(+m.freqRatio || 1, 0.25, 64), 4), gain: round(clamp01(+m.gain || 0), 4), decay: round(clamp(+m.decay || 0.5, 0.01, 8), 3) };
        });
      } else if (k === 'pieceLevels' && isObj(v)) {
        for (var p in out.pieceLevels) if (typeof v[p] === 'number') out.pieceLevels[p] = round(clamp01(v[p]), 3);
      } else if (typeof v === 'boolean' || typeof v === 'string') out[k] = v;
      else if (typeof v === 'number' && isFinite(v)) out[k] = v; // tolerant: keep unknown numeric keys
    }
    if (kind === 'sampler' && out.loopEnd <= out.loopStart) out.loopEnd = clamp01(out.loopStart + 0.05);
    return out;
  }
  function describeParams(kind, params) {
    var p = normalizeParams(kind, params), bits = [];
    bits.push(KIND_NAMES[kind] || kind);
    if (p.waveform) bits.push('波形 ' + p.waveform);
    if (p.table) bits.push('波表 ' + p.table);
    if (p.materialName) bits.push('材質 ' + p.materialName);
    if (p.kitStyle) bits.push('鼓組 ' + p.kitStyle);
    if (p.sampleName) bits.push('取樣 ' + p.sampleName + '（程序合成示意）');
    bits.push('截止 ' + Math.round(p.cutoff) + 'Hz');
    bits.push('起音 ' + p.attack + 's / 釋放 ' + p.release + 's');
    if (p.lfoDepth > 0.02) bits.push('LFO ' + p.lfoRate + 'Hz');
    return bits.join(' · ');
  }
  // Morph between two presets of (ideally) the same kind; numeric params interpolate.
  function morphPresets(a, b, t) {
    if (!a || !b) return null;
    var amt = clamp01(t == null ? 0.5 : t), kind = a.kind;
    var pa = normalizeParams(kind, a.params), pb = normalizeParams(b.kind, b.params), out = {};
    for (var k in pa) {
      if (typeof pa[k] === 'number' && typeof pb[k] === 'number') out[k] = round(lerp(pa[k], pb[k], amt), 5);
      else if (Array.isArray(pa[k]) && Array.isArray(pb[k]) && typeof pa[k][0] === 'number') {
        var len = Math.max(pa[k].length, pb[k].length); out[k] = [];
        for (var i = 0; i < len; i++) out[k].push(round(lerp(pa[k][i] || 0, pb[k][i] || 0, amt), 4));
      } else out[k] = amt < 0.5 ? deepCopy(pa[k]) : deepCopy(pb[k]);
    }
    return {
      id: 'morph-' + slugify(a.id) + '-' + slugify(b.id) + '-' + Math.round(amt * 100),
      name: a.name + ' × ' + b.name + ' ' + Math.round(amt * 100) + '%',
      kind: kind, category: a.category, params: normalizeParams(kind, out),
      tags: ['morph', '混合'].concat(a.tags || []), description: '由兩個預設交叉混合產生'
    };
  }
  function mutatePreset(preset, amount, seed) {
    if (!preset) return null;
    var rng = makeRng(seed), amt = clamp01(amount == null ? 0.25 : amount);
    var ranges = rangesFor(preset.kind), p = normalizeParams(preset.kind, preset.params);
    for (var k in ranges) {
      if (typeof p[k] !== 'number') continue;
      var span = ranges[k][1] - ranges[k][0];
      // Log-ish jitter for frequency-like params keeps mutations musical.
      if (span > 1000) p[k] = clamp(p[k] * Math.exp(rngRange(rng, -1, 1) * amt * 1.4), ranges[k][0], ranges[k][1]);
      else p[k] = clamp(p[k] + rngRange(rng, -1, 1) * span * amt * 0.35, ranges[k][0], ranges[k][1]);
      p[k] = round(p[k], 5);
    }
    var enums = KIND_ENUMS[preset.kind] || {};
    for (var e in enums) if (rng() < amt * 0.35) p[e] = rngPick(rng, enums[e]);
    if (preset.kind === 'additive') p.partials = buildPartials(p.harmonicDecay, p.oddEvenMix, p.partialCount);
    if (preset.kind === 'modal') p.modes = buildModes(p.material, p.inharmonicity, p.modeCount, p.damping);
    return {
      id: preset.id + '-mut-' + Math.floor(rng() * 1e6).toString(36),
      name: preset.name + '（變異）', kind: preset.kind, category: preset.category,
      params: normalizeParams(preset.kind, p), tags: (preset.tags || []).concat(['變異']),
      description: '由「' + preset.name + '」隨機變異產生（種子可重現）'
    };
  }
  function randomParams(kind, seed, category) {
    var rng = makeRng(seed), ranges = rangesFor(kind), out = defaultParams(kind);
    // Category biases keep random presets usable instead of pure noise.
    var bias = { '貝斯': { cutoff: 900, sustain: 0.75 }, 'Pad': { attack: 0.9, release: 2.4, cutoff: 3200 },
      '主音': { cutoff: 7000, sustain: 0.8, glide: 0.12 }, '鐘琴': { decay: 2.2, sustain: 0.05 },
      '弦樂': { attack: 0.35, release: 1.1 }, '銅管': { attack: 0.09, cutoff: 4200 } }[category] || {};
    for (var k in ranges) {
      var lo = ranges[k][0], hi = ranges[k][1];
      if (bias[k] != null) out[k] = round(clamp(bias[k] * rngRange(rng, 0.6, 1.6), lo, hi), 5);
      else if (hi - lo > 1000) out[k] = round(Math.exp(rngRange(rng, Math.log(Math.max(lo, 1)), Math.log(hi))), 2);
      else out[k] = round(rngRange(rng, lo, hi), 5);
    }
    var enums = KIND_ENUMS[kind] || {};
    for (var e in enums) out[e] = rngPick(rng, enums[e]);
    if (kind === 'additive') out.partials = buildPartials(out.harmonicDecay, out.oddEvenMix, out.partialCount);
    if (kind === 'modal') out.modes = buildModes(out.material, out.inharmonicity, out.modeCount, out.damping);
    return normalizeParams(kind, out);
  }

  // ------------------------------------------- instrument preset generators
  // Curated tables below give each preset a character vector
  // [brightness, warmth, attack, decay, sustain, release, movement] (0..1-ish,
  // attack/decay/release in seconds) plus kind-specific overrides. The
  // generators turn that character into a full, distinct parameter set so
  // presets stay musically coherent instead of being copy-pasted blobs.
  function baseFromCharacter(c) {
    var bright = clamp01(c[0]), warm = clamp01(c[1]);
    return {
      cutoff: round(220 * Math.pow(72, bright) * (1 - warm * 0.35), 1), // 220Hz .. ~16kHz log sweep
      resonance: round(0.08 + bright * 0.42, 3),
      attack: round(clamp(c[2], 0.001, 4), 4), decay: round(clamp(c[3], 0.01, 6), 3),
      sustain: round(clamp01(c[4]), 3), release: round(clamp(c[5], 0.01, 8), 3),
      filterAttack: round(clamp(c[2] * 0.8 + 0.002, 0.001, 4), 4),
      filterDecay: round(clamp(c[3] * 0.85, 0.01, 6), 3),
      filterSustain: round(clamp01(c[4] * 0.65), 3),
      filterRelease: round(clamp(c[5] * 0.8, 0.01, 8), 3),
      filterEnvAmount: round(clamp(0.15 + bright * 0.7 - warm * 0.2, -1, 1), 3),
      lfoRate: round(0.4 + clamp01(c[6]) * 7.5, 3),
      lfoDepth: round(clamp01(c[6]) * 0.55, 3),
      vibratoRate: round(4.6 + clamp01(c[6]) * 1.8, 2),
      vibratoDepth: round(clamp01(c[6]) * 0.35, 3),
      velocitySensitivity: round(clamp01(0.45 + bright * 0.45), 3),
      keyTracking: round(clamp01(0.25 + bright * 0.6), 3),
      volume: 0.8, pan: 0, detune: 0, glide: 0, drive: round((1 - warm) * 0.18, 3)
    };
  }
  var KIND_GENERATORS = {
    subtractive: function (c, extra) {
      var p = baseFromCharacter(c);
      p.waveform = c[0] > 0.72 ? 'sawtooth' : (c[1] > 0.72 ? 'triangle' : (c[0] < 0.3 ? 'sine' : 'square'));
      p.osc2Waveform = c[1] > 0.55 ? 'triangle' : 'sawtooth';
      p.oscMix = round(clamp01(0.3 + c[6] * 0.45), 3);
      p.subLevel = round(clamp01(c[1] * 0.65 - c[0] * 0.2), 3);
      p.osc2Detune = round(3 + c[6] * 22, 1);
      p.osc2Interval = c[4] > 0.75 && c[2] > 0.25 ? 12 : 0; // slow pads get an octave layer
      p.noiseLevel = round(clamp01((1 - c[1]) * 0.12 + (c[2] < 0.01 ? 0.05 : 0)), 3);
      p.pulseWidth = round(clamp(0.5 - c[1] * 0.28 + c[0] * 0.18, 0.05, 0.95), 3);
      p.pwmDepth = round(clamp01(c[6] * 0.6), 3);
      p.ringMod = round(clamp01((c[0] - 0.8) * 1.6), 3);
      p.unisonVoices = c[2] > 0.2 ? 5 : (c[6] > 0.55 ? 3 : 1);
      p.unisonDetune = round(6 + c[6] * 26, 1);
      p.filterType = c[0] < 0.22 && c[4] < 0.4 ? 'bandpass' : 'lowpass';
      p.filterDrive = round(clamp01((1 - c[1]) * 0.4), 3);
      p.highpass = round(20 + (1 - c[1]) * 160, 1);
      p.lfoTarget = c[2] > 0.2 ? 'filter' : (c[6] > 0.5 ? 'pulseWidth' : 'pitch');
      return merge(p, extra);
    },
    fm: function (c, extra) {
      var p = baseFromCharacter(c);
      // Bright + short = bell-like ratios; warm + long = electric piano / bass.
      var bellish = c[0] > 0.65 && c[4] < 0.35;
      p.algorithm = bellish ? 4 : (c[1] > 0.65 ? 2 : (c[6] > 0.55 ? 6 : 1));
      p.ratio1 = 1;
      p.ratio2 = bellish ? 3.98 : round(1 + c[0] * 2.2, 3);
      p.ratio3 = bellish ? 5.43 : round(2 + c[0] * 3.5, 3);
      p.ratio4 = bellish ? 8.21 : round(3 + c[6] * 6, 3);
      p.modIndex1 = round(0.6 + c[0] * 5.2, 3);
      p.modIndex2 = round(0.4 + c[0] * 3.6 - c[1] * 0.8, 3);
      p.modIndex3 = round(0.2 + c[6] * 2.8, 3);
      p.feedback = round(clamp01((1 - c[1]) * 0.55), 3);
      p.modDecay = round(clamp(c[3] * 1.15, 0.02, 8), 3);
      p.modSustain = round(clamp01(c[4] * 0.55), 3);
      p.brightness = round(clamp01(c[0]), 3);
      p.filterType = 'lowpass';
      p.lfoTarget = c[6] > 0.45 ? 'modIndex' : 'pitch';
      return merge(p, extra);
    },
    wavetable: function (c, extra) {
      var p = baseFromCharacter(c);
      p.table = c[1] > 0.7 ? 'organic' : (c[0] > 0.78 ? 'metallic' : (c[6] > 0.65 ? 'vocal' : (c[0] < 0.35 ? 'basic' : 'harmonic')));
      p.table2 = c[6] > 0.5 ? 'spectral' : 'formant';
      p.position = round(clamp01(0.12 + c[0] * 0.72), 3);
      p.morphRate = round(clamp01(c[6]) * (c[2] > 0.2 ? 0.5 : 2.4), 3);
      p.tableMix = round(clamp01(0.25 + c[6] * 0.55), 3);
      p.warpMode = c[0] > 0.82 ? 'fold' : (c[6] > 0.72 ? 'sync' : (c[1] < 0.3 ? 'bend' : 'none'));
      p.warpAmount = round(clamp01((c[0] - 0.45) * 1.1), 3);
      p.warp = p.warpAmount;
      p.unisonVoices = c[2] > 0.15 ? 5 : 3;
      p.unisonDetune = round(8 + c[6] * 30, 1);
      p.subLevel = round(clamp01(c[1] * 0.5 - 0.12), 3);
      p.noiseLevel = round(clamp01((1 - c[1]) * 0.1), 3);
      p.filterType = c[6] > 0.8 ? 'comb' : 'lowpass';
      p.lfoTarget = 'position';
      return merge(p, extra);
    },
    additive: function (c, extra) {
      var p = baseFromCharacter(c);
      p.harmonicDecay = round(clamp01(0.85 - c[0] * 0.62 + c[1] * 0.18), 3);
      p.inharmonicity = round(clamp01((c[0] - 0.55) * 1.3 + c[6] * 0.22), 3);
      p.oddEvenMix = round(clamp((c[1] - 0.5) * 1.5, -1, 1), 3); // warm -> even harmonics
      p.spectralTilt = round(clamp((c[0] - 0.5) * 1.6, -1, 1), 3);
      p.partialCount = Math.round(clamp(6 + c[0] * 22, 4, 32));
      p.shimmer = round(clamp01(c[6] * 0.7 + (c[2] > 0.3 ? 0.25 : 0)), 3);
      p.formant = round(clamp01(0.25 + c[1] * 0.55), 3);
      p.formantAmount = round(clamp01(c[6] * 0.65), 3);
      p.partials = buildPartials(p.harmonicDecay, p.oddEvenMix, p.partialCount);
      p.filterType = 'lowpass';
      p.lfoTarget = c[6] > 0.5 ? 'spectralTilt' : 'amp';
      return merge(p, extra);
    },
    pluck: function (c, extra) {
      var p = baseFromCharacter(c);
      p.damping = round(clamp01(0.82 - c[3] * 0.16 - c[0] * 0.22), 3);
      p.brightness = round(clamp01(c[0]), 3);
      p.pickPosition = round(clamp(0.32 - c[0] * 0.24, 0.02, 0.5), 3); // near bridge = brighter
      p.bodyResonance = round(clamp01(0.25 + c[1] * 0.62), 3);
      p.bodySize = round(clamp01(0.25 + c[1] * 0.6 - c[0] * 0.15), 3);
      p.stringCount = c[6] > 0.72 ? 6 : (c[6] > 0.45 ? 3 : (c[6] > 0.25 ? 2 : 1));
      p.chorusDetune = round(c[6] * 18, 1);
      p.pickNoise = round(clamp01(0.12 + (1 - c[1]) * 0.5), 3);
      p.sympathetic = round(clamp01(c[5] * 0.14 + c[6] * 0.3), 3);
      p.excitation = c[2] > 0.12 ? 'bow' : (c[1] > 0.72 ? 'finger' : (c[0] > 0.8 ? 'nail' : 'pick'));
      p.filterType = 'lowpass';
      p.sustain = round(clamp01(c[4] * 0.35), 3); // plucks naturally decay
      return merge(p, extra);
    },
    noise: function (c, extra) {
      var p = baseFromCharacter(c);
      p.noiseType = c[1] > 0.78 ? 'brown' : (c[1] > 0.55 ? 'pink' : (c[0] > 0.82 ? 'blue' : 'white'));
      p.bandpassFreq = round(160 * Math.pow(58, clamp01(c[0])), 1);
      p.bandwidth = round(clamp(0.35 + c[1] * 3.4 - c[6] * 0.8, 0.1, 8), 3);
      p.sweepRate = round(clamp01(c[6]) * 3.2, 3);
      p.sweepDepth = round(clamp01(c[6] * 0.85), 3);
      p.grainDensity = round(clamp01(0.3 + c[6] * 0.6), 3);
      p.formant = round(clamp01(0.2 + c[1] * 0.6), 3);
      p.formantAmount = round(clamp01(c[6] * 0.75), 3);
      p.lowpass = p.cutoff;
      p.filterType = c[6] > 0.68 ? 'formant' : 'bandpass';
      p.lfoTarget = 'bandpassFreq';
      p.lfoRate = round(0.15 + c[6] * 2.6, 3);
      return merge(p, extra);
    },
    modal: function (c, extra) {
      var p = baseFromCharacter(c);
      p.material = round(clamp01(c[0] * 0.75 + (1 - c[1]) * 0.25), 3);
      p.materialName = c[1] > 0.78 ? 'wood' : (c[0] > 0.85 ? 'glass' : (c[0] > 0.65 ? 'metal' : (c[1] > 0.55 ? 'ceramic' : 'membrane')));
      p.exciterHardness = round(clamp01(0.25 + c[0] * 0.7), 3);
      p.exciterPosition = round(clamp01(0.18 + c[6] * 0.55), 3);
      p.modeCount = Math.round(clamp(5 + c[0] * 15 + c[3] * 1.2, 3, 24));
      p.inharmonicity = round(clamp01(0.12 + c[0] * 0.55 - c[1] * 0.2), 3);
      p.damping = round(clamp01(0.88 - c[3] * 0.2 - c[5] * 0.06), 3);
      p.bodySize = round(clamp01(0.3 + c[1] * 0.55), 3);
      p.strikeNoise = round(clamp01(0.1 + (1 - c[1]) * 0.45), 3);
      p.exciter = c[2] > 0.15 ? 'bow' : (c[1] > 0.7 ? 'finger' : (c[0] > 0.8 ? 'hammer' : 'mallet'));
      p.modes = buildModes(p.material, p.inharmonicity, p.modeCount, p.damping);
      p.sustain = round(clamp01(c[4] * 0.3), 3);
      return merge(p, extra);
    },
    drums: function (c, extra) {
      var p = baseFromCharacter(c);
      p.kitStyle = c[1] > 0.78 ? 'lofi' : (c[0] > 0.85 ? 'chip' : (c[6] > 0.72 ? 'trap' : (c[1] > 0.55 ? 'acoustic' : 'electronic')));
      p.kickPitch = round(clamp(52 + c[1] * 46 + c[0] * 22, 30, 220), 1);
      p.kickDecay = round(clamp(0.16 + c[3] * 0.42 + c[1] * 0.25, 0.05, 2), 3);
      p.kickClick = round(clamp01(0.2 + c[0] * 0.7), 3);
      p.snareTone = round(clamp(150 + c[0] * 130, 120, 400), 1);
      p.snareNoise = round(clamp01(0.35 + c[0] * 0.55), 3);
      p.snareDecay = round(clamp(0.07 + c[3] * 0.14, 0.03, 1), 3);
      p.hatDecay = round(clamp(0.025 + c[5] * 0.05, 0.01, 0.6), 3);
      p.openHatDecay = round(clamp(0.18 + c[5] * 0.5, 0.05, 2), 3);
      p.hatBrightness = round(clamp01(c[0]), 3);
      p.tomPitch = round(clamp(84 + c[1] * 110, 60, 320), 1);
      p.clapDecay = round(clamp(0.14 + c[3] * 0.2, 0.05, 1.2), 3);
      p.cymbalDecay = round(clamp(0.6 + c[5] * 1.5, 0.2, 4), 3);
      p.percPitch = round(clamp(320 + c[0] * 1500, 200, 2400), 1);
      p.swing = round(clamp01(c[6]) * 0.42, 3);
      p.tune = round((c[0] - 0.5) * 6, 2);
      p.drive = round(clamp01((1 - c[1]) * 0.55), 3);
      p.pieceLevels = {
        kick: 1, snare: round(clamp01(0.72 + c[0] * 0.26), 3), hat: round(clamp01(0.45 + c[0] * 0.4), 3),
        openHat: round(clamp01(0.4 + c[5] * 0.3), 3), tom: round(clamp01(0.55 + c[1] * 0.35), 3),
        clap: round(clamp01(0.5 + c[6] * 0.4), 3), cymbal: round(clamp01(0.35 + c[0] * 0.4), 3),
        perc: round(clamp01(0.4 + c[6] * 0.45), 3)
      };
      return merge(p, extra);
    },
    sampler: function (c, extra) {
      var p = baseFromCharacter(c);
      p.rootNote = 60;
      p.loopStart = round(clamp01(c[6] * 0.25), 3);
      p.loopEnd = round(clamp01(0.72 + c[5] * 0.05), 3);
      p.loopEnabled = c[4] > 0.55;
      p.loopMode = c[6] > 0.72 ? 'grain' : (c[4] > 0.55 ? 'pingpong' : 'off');
      p.playbackRate = round(clamp(0.75 + c[0] * 0.6, 0.25, 4), 3);
      p.grainSize = round(clamp(0.03 + c[6] * 0.32, 0.01, 1), 3);
      p.grainDensity = round(clamp01(0.35 + c[6] * 0.55), 3);
      p.startOffset = round(clamp01((1 - c[2] * 4) * 0.08), 3);
      p.timeStretch = round(clamp(0.8 + c[1] * 0.5, 0.25, 4), 3);
      p.formantShift = round((c[0] - 0.5) * 10, 2);
      p.reverse = false;
      return merge(p, extra);
    }
  };
  function buildInstrumentPreset(row) {
    var gen = KIND_GENERATORS[row.kind] || KIND_GENERATORS.subtractive;
    var params = normalizeParams(row.kind, gen(row.character, row.extra || {}));
    return {
      id: row.id, name: row.name, kind: row.kind, category: row.category,
      params: params, tags: (row.tags || []).slice(),
      description: row.description || describeParams(row.kind, params)
    };
  }
  // Compact row helper: R(id, name, kind, category, character, extra, tags)
  function R(id, name, kind, category, character, extra, tags) {
    return { id: id, name: name, kind: kind, category: category, character: character, extra: extra || {}, tags: tags || [] };
  }

  var INSTRUMENT_ROWS = [
    // ---- 貝斯 ----
    R('bass-sub-deep', '深沉次低音', 'subtractive', '貝斯', [0.14, 0.95, 0.008, 0.5, 0.85, 0.22, 0.08], { waveform: 'sine', subLevel: 0.95, cutoff: 420 }, ['電子', '低頻', 'House']),
    R('bass-reese', 'Reese 滾動貝斯', 'subtractive', '貝斯', [0.55, 0.45, 0.01, 0.6, 0.8, 0.25, 0.62], { waveform: 'sawtooth', osc2Detune: 18, unisonVoices: 4 }, ['DnB', '滾動', '失諧']),
    R('bass-acid-303', '酸性 303 貝斯', 'subtractive', '貝斯', [0.78, 0.25, 0.004, 0.28, 0.45, 0.12, 0.3], { waveform: 'square', resonance: 0.88, glide: 0.22, filterType: 'ladder' }, ['Acid', '滑音', '共振']),
    R('bass-fm-growl', 'FM 咆哮貝斯', 'fm', '貝斯', [0.82, 0.2, 0.005, 0.45, 0.6, 0.2, 0.7], { algorithm: 3, feedback: 0.62 }, ['Dubstep', '兇猛']),
    R('bass-fm-woody', 'FM 木質貝斯', 'fm', '貝斯', [0.42, 0.82, 0.006, 0.55, 0.35, 0.3, 0.15], { ratio2: 1.0, modIndex1: 2.1 }, ['爵士', '溫暖']),
    R('bass-pluck-finger', '指彈電貝斯', 'pluck', '貝斯', [0.48, 0.78, 0.004, 0.7, 0.4, 0.35, 0.1], { excitation: 'finger', bodySize: 0.72 }, ['Funk', '真實感']),
    R('bass-pluck-slap', 'Slap 擊弦貝斯', 'pluck', '貝斯', [0.86, 0.35, 0.002, 0.4, 0.3, 0.18, 0.2], { excitation: 'nail', pickNoise: 0.85 }, ['Funk', '明亮', '打擊']),
    R('bass-wt-wobble', '波表搖晃貝斯', 'wavetable', '貝斯', [0.68, 0.4, 0.01, 0.5, 0.75, 0.3, 0.9], { morphRate: 1.8, lfoTarget: 'position' }, ['Dubstep', 'LFO']),
    R('bass-wt-dark', '暗黑波表貝斯', 'wavetable', '貝斯', [0.3, 0.7, 0.02, 0.8, 0.85, 0.5, 0.45], { table: 'metallic', cutoff: 1100 }, ['電影', '陰暗']),
    R('bass-additive-organ', '加法風琴貝斯', 'additive', '貝斯', [0.38, 0.85, 0.012, 0.3, 0.9, 0.25, 0.12], { partialCount: 8, oddEvenMix: 0.6 }, ['風琴', '圓潤']),
    R('bass-modal-upright', '模態低音提琴', 'modal', '貝斯', [0.35, 0.9, 0.02, 1.1, 0.3, 0.6, 0.18], { materialName: 'wood', bodySize: 0.92 }, ['爵士', '原聲']),
    R('bass-sampler-vinyl', '黑膠取樣貝斯', 'sampler', '貝斯', [0.4, 0.88, 0.006, 0.6, 0.5, 0.3, 0.2], { sampleName: 'vinyl-loop', playbackRate: 0.92 }, ['LoFi', '取樣示意']),
    R('bass-noise-subhit', '噪聲重擊低音', 'noise', '貝斯', [0.2, 0.6, 0.003, 0.35, 0.15, 0.4, 0.25], { noiseType: 'brown', bandpassFreq: 120 }, ['電影', '衝擊']),
    R('bass-square-chip', '8-bit 方波貝斯', 'subtractive', '貝斯', [0.62, 0.3, 0.002, 0.25, 0.7, 0.08, 0.05], { waveform: 'square', pulseWidth: 0.5, cutoff: 5200 }, ['Chiptune', '復古']),
    R('bass-saw-drive', '驅動鋸齒貝斯', 'subtractive', '貝斯', [0.72, 0.28, 0.006, 0.4, 0.72, 0.18, 0.35], { drive: 0.68, filterDrive: 0.6 }, ['搖滾', '電子']),
    R('bass-soft-round', '柔和圓潤貝斯', 'subtractive', '貝斯', [0.28, 0.92, 0.015, 0.45, 0.8, 0.3, 0.1], { waveform: 'triangle', subLevel: 0.55 }, ['流行', 'LoFi']),
    R('bass-fm-slap-synth', 'FM 合成擊弦', 'fm', '貝斯', [0.75, 0.4, 0.003, 0.32, 0.4, 0.15, 0.25], { algorithm: 2, modDecay: 0.22 }, ['80年代', '流行']),
    R('bass-wt-growl2', '撕裂波表貝斯', 'wavetable', '貝斯', [0.88, 0.18, 0.008, 0.5, 0.65, 0.22, 0.8], { warpMode: 'fold', warpAmount: 0.72 }, ['Bass Music', '兇猛']),
    R('bass-pluck-palm', '悶音撥弦貝斯', 'pluck', '貝斯', [0.4, 0.7, 0.003, 0.22, 0.15, 0.12, 0.08], { damping: 0.86, pickNoise: 0.5 }, ['雷鬼', '短促']),
    R('bass-modal-tuba-low', '低音銅管模態', 'modal', '貝斯', [0.45, 0.75, 0.06, 0.8, 0.75, 0.5, 0.22], { materialName: 'metal', bodySize: 0.95 }, ['管弦', '厚重']),
    R('bass-additive-hollow', '空心加法貝斯', 'additive', '貝斯', [0.33, 0.66, 0.01, 0.6, 0.7, 0.4, 0.3], { oddEvenMix: -0.75, partialCount: 12 }, ['空心', '合成']),
    R('bass-sampler-stab', '取樣短擊貝斯', 'sampler', '貝斯', [0.58, 0.5, 0.004, 0.3, 0.35, 0.2, 0.3], { sampleName: 'synth-stab', rootNote: 48 }, ['House', '取樣示意']),
    // ---- 主音 ----
    R('lead-supersaw', '超級鋸齒主音', 'subtractive', '主音', [0.85, 0.35, 0.008, 0.4, 0.85, 0.35, 0.55], { unisonVoices: 7, unisonDetune: 32, waveform: 'sawtooth' }, ['EDM', '寬廣']),
    R('lead-saw-classic', '經典鋸齒主音', 'subtractive', '主音', [0.72, 0.45, 0.01, 0.35, 0.8, 0.28, 0.4], { glide: 0.08, vibratoDepth: 0.22 }, ['合成浪潮', '獨奏']),
    R('lead-square-chiptune', '晶片方波主音', 'subtractive', '主音', [0.66, 0.3, 0.002, 0.2, 0.75, 0.07, 0.18], { waveform: 'square', pulseWidth: 0.32, vibratoRate: 6.2 }, ['Chiptune', '復古']),
    R('lead-fm-brass', 'FM 銅管主音', 'fm', '主音', [0.7, 0.5, 0.045, 0.5, 0.8, 0.3, 0.35], { algorithm: 2, modDecay: 0.6 }, ['80年代', '銅管']),
    R('lead-fm-glass', 'FM 玻璃主音', 'fm', '主音', [0.92, 0.25, 0.004, 0.9, 0.35, 0.8, 0.3], { ratio2: 3.01, ratio3: 5.02 }, ['清脆', '透明']),
    R('lead-wt-vocal', '波表人聲主音', 'wavetable', '主音', [0.6, 0.6, 0.03, 0.5, 0.85, 0.45, 0.85], { table: 'vocal', morphRate: 0.7 }, ['人聲感', '表情']),
    R('lead-wt-scream', '尖嘯波表主音', 'wavetable', '主音', [0.95, 0.15, 0.006, 0.35, 0.8, 0.3, 0.65], { warpMode: 'sync', warpAmount: 0.66 }, ['EDM', '侵略性']),
    R('lead-pluck-guitar', '電吉他撥弦主音', 'pluck', '主音', [0.7, 0.5, 0.003, 0.9, 0.45, 0.5, 0.42], { excitation: 'pick', stringCount: 1, sympathetic: 0.3 }, ['搖滾', '獨奏']),
    R('lead-pluck-nylon', '尼龍弦主音', 'pluck', '主音', [0.45, 0.85, 0.006, 0.8, 0.35, 0.55, 0.2], { excitation: 'finger', bodyResonance: 0.85 }, ['民謠', '溫暖']),
    R('lead-additive-flute', '加法長笛主音', 'additive', '主音', [0.52, 0.72, 0.07, 0.4, 0.85, 0.35, 0.5], { partialCount: 7, harmonicDecay: 0.78, vibratoDepth: 0.3 }, ['木管', '氣息']),
    R('lead-modal-violin', '模態小提琴', 'modal', '主音', [0.62, 0.68, 0.09, 0.6, 0.88, 0.5, 0.55], { materialName: 'string', exciter: 'bow', vibratoDepth: 0.38 }, ['弦樂', '獨奏']),
    R('lead-noise-whistle', '噪聲哨音主音', 'noise', '主音', [0.88, 0.3, 0.02, 0.4, 0.8, 0.3, 0.45], { bandwidth: 0.35, bandpassFreq: 2600 }, ['哨音', '實驗']),
    R('lead-sampler-flute', '取樣長笛主音', 'sampler', '主音', [0.55, 0.7, 0.05, 0.5, 0.85, 0.4, 0.4], { sampleName: 'flute', loopEnabled: true }, ['木管', '取樣示意']),
    R('lead-sine-pure', '純淨正弦主音', 'subtractive', '主音', [0.35, 0.9, 0.012, 0.4, 0.85, 0.3, 0.35], { waveform: 'sine', subLevel: 0.2, glide: 0.14 }, ['LoFi', '柔和', '滑音']),
    R('lead-pulse-narrow', '窄脈衝主音', 'subtractive', '主音', [0.8, 0.32, 0.005, 0.3, 0.78, 0.22, 0.6], { waveform: 'pulse', pulseWidth: 0.14, pwmDepth: 0.5 }, ['復古', '鼻音']),
    R('lead-fm-reed', 'FM 簧片主音', 'fm', '主音', [0.64, 0.55, 0.035, 0.45, 0.82, 0.32, 0.48], { ratio2: 2.0, modIndex1: 3.4 }, ['薩克斯風感']),
    R('lead-wt-soft', '柔和波表主音', 'wavetable', '主音', [0.48, 0.8, 0.025, 0.5, 0.85, 0.5, 0.5], { table: 'organic', cutoff: 3800 }, ['流行', '溫暖']),
    R('lead-additive-voice', '加法人聲主音', 'additive', '主音', [0.58, 0.65, 0.06, 0.5, 0.88, 0.45, 0.7], { formantAmount: 0.72, formant: 0.62 }, ['合唱感', '表情']),
    R('lead-modal-erhu-ish', '模態弓弦主音', 'modal', '主音', [0.58, 0.72, 0.05, 0.7, 0.9, 0.55, 0.62], { materialName: 'string', exciter: 'bow', glide: 0.1 }, ['東方', '弓弦', '原創音色']),
    R('lead-sampler-brass', '取樣銅管主音', 'sampler', '主音', [0.74, 0.48, 0.04, 0.5, 0.85, 0.35, 0.3], { sampleName: 'brass', loopEnabled: true }, ['銅管', '取樣示意']),
    R('lead-dirty-square', '髒方波主音', 'subtractive', '主音', [0.76, 0.22, 0.004, 0.3, 0.8, 0.2, 0.28], { waveform: 'square', drive: 0.72, filterDrive: 0.55 }, ['搖滾', '失真']),
    R('lead-theremin', '特雷門琴主音', 'additive', '主音', [0.44, 0.82, 0.09, 0.5, 0.92, 0.6, 0.58], { partialCount: 5, glide: 0.35, vibratoDepth: 0.42 }, ['滑音', '科幻']),
    // ---- Pad ----
    R('pad-warm-analog', '溫暖類比 Pad', 'subtractive', 'Pad', [0.45, 0.88, 0.65, 1.2, 0.8, 1.8, 0.45], { unisonVoices: 5, osc2Interval: 12 }, ['氛圍', '溫暖']),
    R('pad-bright-shimmer', '閃耀高空 Pad', 'wavetable', 'Pad', [0.86, 0.4, 0.9, 1.6, 0.75, 2.6, 0.7], { table: 'spectral', position: 0.78 }, ['氛圍', '閃亮']),
    R('pad-dark-cinema', '電影暗色 Pad', 'subtractive', 'Pad', [0.26, 0.8, 1.1, 1.8, 0.85, 2.8, 0.35], { cutoff: 1500, waveform: 'sawtooth' }, ['電影', '陰暗']),
    R('pad-fm-glass-cloud', 'FM 玻璃雲 Pad', 'fm', 'Pad', [0.78, 0.45, 0.8, 2.0, 0.6, 3.0, 0.55], { algorithm: 5, modSustain: 0.42 }, ['玻璃', '夢幻']),
    R('pad-additive-choir', '加法合唱 Pad', 'additive', 'Pad', [0.52, 0.78, 0.75, 1.4, 0.85, 2.2, 0.68], { formantAmount: 0.8, shimmer: 0.5 }, ['合唱', '人聲感']),
    R('pad-wt-vocal-air', '波表人聲空氣 Pad', 'wavetable', 'Pad', [0.58, 0.7, 1.0, 1.5, 0.8, 2.4, 0.88], { table: 'vocal', morphRate: 0.22 }, ['人聲', '流動']),
    R('pad-noise-wind', '風聲噪聲 Pad', 'noise', 'Pad', [0.5, 0.65, 1.4, 2.2, 0.8, 3.2, 0.8], { noiseType: 'pink', sweepDepth: 0.7 }, ['自然', '風']),
    R('pad-sampler-strings', '取樣弦樂 Pad', 'sampler', 'Pad', [0.55, 0.75, 0.55, 1.1, 0.85, 1.9, 0.4], { sampleName: 'strings', loopMode: 'pingpong', loopEnabled: true }, ['弦樂', '取樣示意']),
    R('pad-sampler-choir', '取樣合唱 Pad', 'sampler', 'Pad', [0.5, 0.8, 0.85, 1.3, 0.88, 2.5, 0.5], { sampleName: 'choir', loopEnabled: true }, ['合唱', '取樣示意']),
    R('pad-modal-bowl', '頌缽模態 Pad', 'modal', 'Pad', [0.6, 0.72, 0.25, 2.6, 0.4, 3.6, 0.3], { materialName: 'metal', damping: 0.18 }, ['冥想', '共振']),
    R('pad-pluck-harp-wash', '豎琴泛音 Pad', 'pluck', 'Pad', [0.68, 0.68, 0.02, 2.2, 0.3, 2.8, 0.45], { stringCount: 6, sympathetic: 0.85 }, ['豎琴', '泛音']),
    R('pad-lofi-dusty', 'LoFi 灰塵 Pad', 'subtractive', 'Pad', [0.34, 0.92, 0.4, 1.0, 0.78, 1.5, 0.55], { cutoff: 2100, noiseLevel: 0.14, detune: -6 }, ['LoFi', '復古']),
    R('pad-space-ice', '太空冰晶 Pad', 'additive', 'Pad', [0.9, 0.3, 1.2, 2.4, 0.65, 3.4, 0.62], { inharmonicity: 0.55, shimmer: 0.85 }, ['太空', '冰冷']),
    R('pad-sunrise', '日出暖陽 Pad', 'wavetable', 'Pad', [0.66, 0.82, 0.8, 1.3, 0.82, 2.1, 0.5], { table: 'organic', position: 0.55 }, ['明亮', '希望']),
    R('pad-underwater', '水下悶響 Pad', 'subtractive', 'Pad', [0.2, 0.85, 0.9, 1.6, 0.85, 2.6, 0.65], { cutoff: 720, lfoTarget: 'filter', lfoDepth: 0.5 }, ['水下', '悶']),
    R('pad-fm-ep-cloud', 'FM 電鋼雲 Pad', 'fm', 'Pad', [0.56, 0.8, 0.35, 1.5, 0.62, 2.0, 0.42], { algorithm: 2, ratio2: 1.0 }, ['電鋼琴', '柔和']),
    R('pad-string-machine', '弦樂機 Pad', 'subtractive', 'Pad', [0.62, 0.6, 0.45, 0.9, 0.88, 1.4, 0.75], { unisonVoices: 6, pwmDepth: 0.65, waveform: 'sawtooth' }, ['70年代', '弦樂機']),
    R('pad-granular-rain', '顆粒雨聲 Pad', 'sampler', 'Pad', [0.48, 0.7, 1.1, 1.8, 0.8, 2.9, 0.92], { sampleName: 'field-rain', loopMode: 'grain', grainSize: 0.28 }, ['雨', '顆粒', '取樣示意']),
    R('pad-modal-glass-drift', '玻璃漂流 Pad', 'modal', 'Pad', [0.84, 0.38, 0.6, 2.8, 0.45, 3.8, 0.4], { materialName: 'glass', exciter: 'bow' }, ['玻璃', '漂浮']),
    R('pad-noise-ocean', '海洋噪聲 Pad', 'noise', 'Pad', [0.38, 0.82, 1.6, 2.4, 0.85, 3.5, 0.7], { noiseType: 'brown', bandpassFreq: 520, sweepRate: 0.12 }, ['海洋', '自然']),
    R('pad-digital-choir2', '數位合唱 Pad', 'wavetable', 'Pad', [0.64, 0.58, 0.7, 1.2, 0.84, 2.0, 0.8], { table: 'digital', table2: 'vocal' }, ['數位', '合唱']),
    R('pad-deep-space-drone', '深空持續音', 'additive', 'Pad', [0.3, 0.75, 1.8, 2.6, 0.9, 4.2, 0.5], { partialCount: 20, inharmonicity: 0.3 }, ['Drone', '太空']),
    // ---- 鍵盤 ----
    R('keys-grand-piano', '平台鋼琴（模態）', 'modal', '鍵盤', [0.66, 0.7, 0.004, 1.9, 0.22, 1.1, 0.12], { materialName: 'string', exciter: 'hammer', bodySize: 0.88 }, ['鋼琴', '古典']),
    R('keys-upright', '直立鋼琴（模態）', 'modal', '鍵盤', [0.56, 0.8, 0.005, 1.4, 0.2, 0.85, 0.1], { materialName: 'string', bodySize: 0.62, damping: 0.42 }, ['鋼琴', '溫暖']),
    R('keys-fm-epiano', 'FM 電鋼琴', 'fm', '鍵盤', [0.58, 0.78, 0.005, 1.5, 0.3, 0.9, 0.22], { algorithm: 2, ratio2: 1.0, modIndex1: 2.6 }, ['電鋼琴', '爵士', 'LoFi']),
    R('keys-fm-tine', 'FM 齒音電鋼', 'fm', '鍵盤', [0.8, 0.5, 0.003, 1.2, 0.24, 0.75, 0.18], { ratio3: 7.01, modIndex2: 3.2 }, ['明亮', '打擊']),
    R('keys-wurli', 'Wurlitzer 風電鋼', 'subtractive', '鍵盤', [0.52, 0.82, 0.006, 1.1, 0.32, 0.7, 0.3], { waveform: 'triangle', drive: 0.28, tremoloHint: 1 }, ['復古', '搖滾']),
    R('keys-clav', 'Clavinet 風鍵盤', 'pluck', '鍵盤', [0.82, 0.4, 0.002, 0.45, 0.18, 0.25, 0.15], { excitation: 'pick', damping: 0.68 }, ['Funk', '敲擊']),
    R('keys-harpsichord', '大鍵琴撥弦', 'pluck', '鍵盤', [0.84, 0.45, 0.002, 1.0, 0.2, 0.55, 0.08], { excitation: 'nail', stringCount: 2, chorusDetune: 4 }, ['巴洛克', '古典']),
    R('keys-organ-hammond', 'Hammond 風風琴', 'additive', '鍵盤', [0.6, 0.72, 0.012, 0.25, 0.95, 0.18, 0.45], { partialCount: 9, oddEvenMix: 0.35 }, ['風琴', '藍調']),
    R('keys-organ-church', '教堂管風琴', 'additive', '鍵盤', [0.68, 0.66, 0.06, 0.5, 0.96, 0.9, 0.2], { partialCount: 16, formantAmount: 0.3 }, ['教堂', '莊嚴']),
    R('keys-organ-farfisa', 'Farfisa 風琴', 'subtractive', '鍵盤', [0.74, 0.42, 0.008, 0.3, 0.9, 0.22, 0.5], { waveform: 'square', pulseWidth: 0.42 }, ['60年代', '車庫搖滾']),
    R('keys-sampler-piano', '取樣鋼琴', 'sampler', '鍵盤', [0.64, 0.72, 0.004, 1.8, 0.24, 1.0, 0.1], { sampleName: 'piano', rootNote: 60 }, ['鋼琴', '取樣示意']),
    R('keys-lofi-piano', 'LoFi 鋼琴', 'sampler', '鍵盤', [0.4, 0.9, 0.006, 1.3, 0.28, 0.9, 0.35], { sampleName: 'piano', playbackRate: 0.97, cutoff: 2600 }, ['LoFi', '取樣示意']),
    R('keys-toy-piano', '玩具鋼琴', 'modal', '鍵盤', [0.88, 0.35, 0.003, 0.7, 0.12, 0.5, 0.06], { materialName: 'metal', bodySize: 0.25, modeCount: 8 }, ['玩具', '可愛']),
    R('keys-celesta', '鋼片琴', 'modal', '鍵盤', [0.86, 0.5, 0.004, 1.6, 0.15, 1.2, 0.1], { materialName: 'metal', exciter: 'mallet', damping: 0.22 }, ['夢幻', '管弦']),
    R('keys-mellotron-flute', 'Mellotron 風長笛鍵', 'sampler', '鍵盤', [0.52, 0.76, 0.05, 0.7, 0.8, 0.6, 0.55], { sampleName: 'flute', loopEnabled: true, cutoff: 3400 }, ['復古', '取樣示意']),
    R('keys-synth-piano-80s', '80 年代合成鋼琴', 'fm', '鍵盤', [0.72, 0.45, 0.004, 1.3, 0.35, 0.85, 0.28], { algorithm: 4, ratio2: 2.0 }, ['80年代', '流行']),
    R('keys-rhodes-bark', 'Rhodes 吠音電鋼', 'fm', '鍵盤', [0.66, 0.62, 0.004, 1.35, 0.3, 0.8, 0.2], { modIndex1: 4.4, velocitySensitivity: 0.95 }, ['爵士', '力度']),
    R('keys-prepared-piano', '預置鋼琴（實驗）', 'modal', '鍵盤', [0.78, 0.38, 0.003, 0.9, 0.14, 0.7, 0.3], { inharmonicity: 0.82, strikeNoise: 0.7 }, ['實驗', '打擊']),
    R('keys-music-box', '音樂盒鍵盤', 'modal', '鍵盤', [0.9, 0.42, 0.002, 1.8, 0.1, 1.4, 0.08], { materialName: 'metal', modeCount: 12, damping: 0.16 }, ['音樂盒', '懷舊']),
    R('keys-digital-piano', '數位鋼琴波表', 'wavetable', '鍵盤', [0.62, 0.68, 0.005, 1.6, 0.26, 0.95, 0.15], { table: 'harmonic', position: 0.42 }, ['數位', '流行']),
    // ---- 弦樂 ----
    R('str-ensemble-warm', '溫暖弦樂團', 'subtractive', '弦樂', [0.56, 0.8, 0.32, 0.8, 0.9, 0.9, 0.5], { unisonVoices: 6, waveform: 'sawtooth' }, ['管弦', '電影']),
    R('str-pizzicato', '弦樂撥奏', 'pluck', '弦樂', [0.6, 0.72, 0.004, 0.55, 0.15, 0.4, 0.1], { excitation: 'finger', bodyResonance: 0.7 }, ['撥奏', '古典']),
    R('str-solo-cello', '大提琴獨奏', 'modal', '弦樂', [0.5, 0.85, 0.11, 0.7, 0.9, 0.65, 0.5], { materialName: 'string', exciter: 'bow', bodySize: 0.9 }, ['大提琴', '獨奏']),
    R('str-viola-section', '中提琴聲部', 'subtractive', '弦樂', [0.48, 0.82, 0.28, 0.75, 0.9, 0.85, 0.45], { unisonVoices: 4, cutoff: 3600 }, ['管弦', '中音']),
    R('str-tremolo', '弦樂顫弓', 'subtractive', '弦樂', [0.64, 0.62, 0.15, 0.6, 0.88, 0.7, 0.9], { lfoTarget: 'amp', lfoRate: 9.5, lfoDepth: 0.55 }, ['緊張', '電影']),
    R('str-harmonic', '弦樂泛音', 'additive', '弦樂', [0.82, 0.45, 0.2, 1.2, 0.6, 1.4, 0.35], { partialCount: 6, harmonicDecay: 0.4 }, ['泛音', '空靈']),
    R('str-sampler-section', '取樣弦樂聲部', 'sampler', '弦樂', [0.58, 0.76, 0.3, 0.8, 0.9, 0.95, 0.42], { sampleName: 'strings', loopEnabled: true }, ['管弦', '取樣示意']),
    R('str-fiddle-folk', '民謠提琴', 'modal', '弦樂', [0.68, 0.6, 0.05, 0.5, 0.88, 0.45, 0.6], { materialName: 'string', exciter: 'bow', vibratoDepth: 0.45 }, ['民謠', '活潑']),
    R('str-bass-bowed', '低音提琴拉弓', 'modal', '弦樂', [0.36, 0.9, 0.16, 0.9, 0.9, 0.8, 0.3], { materialName: 'string', bodySize: 0.98 }, ['低音', '管弦']),
    R('str-guitar-acoustic', '木吉他刷弦', 'pluck', '弦樂', [0.64, 0.74, 0.003, 1.0, 0.3, 0.7, 0.25], { stringCount: 6, chorusDetune: 6, bodyResonance: 0.88 }, ['木吉他', '民謠']),
    R('str-guitar-12string', '十二弦吉他', 'pluck', '弦樂', [0.76, 0.62, 0.003, 1.2, 0.32, 0.85, 0.4], { stringCount: 6, chorusDetune: 14, sympathetic: 0.6 }, ['明亮', '民謠']),
    R('str-ukulele', '烏克麗麗', 'pluck', '弦樂', [0.7, 0.66, 0.003, 0.6, 0.22, 0.45, 0.15], { bodySize: 0.3, excitation: 'finger' }, ['可愛', '夏日']),
    R('str-harp-gliss', '豎琴滑奏音色', 'pluck', '弦樂', [0.74, 0.68, 0.002, 1.7, 0.25, 1.3, 0.3], { stringCount: 6, sympathetic: 0.9 }, ['豎琴', '夢幻']),
    R('str-koto-ish', '箏類撥弦（原創）', 'pluck', '弦樂', [0.72, 0.6, 0.002, 1.1, 0.2, 0.9, 0.35], { pickPosition: 0.1, sympathetic: 0.75 }, ['東方', '撥弦']),
    R('str-mandolin', '曼陀林', 'pluck', '弦樂', [0.78, 0.55, 0.002, 0.7, 0.25, 0.5, 0.55], { stringCount: 4, chorusDetune: 9 }, ['民謠', '顫音']),
    R('str-banjo', '班鳩琴', 'pluck', '弦樂', [0.84, 0.42, 0.002, 0.5, 0.18, 0.35, 0.2], { bodyResonance: 0.95, damping: 0.62 }, ['鄉村', '明亮']),
    // ---- 銅管 ----
    R('brass-section', '銅管聲部', 'subtractive', '銅管', [0.72, 0.55, 0.07, 0.5, 0.88, 0.4, 0.35], { unisonVoices: 4, waveform: 'sawtooth', filterEnvAmount: 0.7 }, ['管弦', 'Funk']),
    R('brass-trumpet-solo', '小號獨奏', 'fm', '銅管', [0.8, 0.45, 0.035, 0.45, 0.86, 0.35, 0.5], { algorithm: 2, vibratoDepth: 0.3 }, ['小號', '爵士']),
    R('brass-trombone', '長號', 'subtractive', '銅管', [0.58, 0.68, 0.06, 0.5, 0.88, 0.42, 0.32], { glide: 0.06, cutoff: 4200 }, ['長號', '爵士']),
    R('brass-french-horn', '法國號', 'subtractive', '銅管', [0.48, 0.82, 0.09, 0.6, 0.9, 0.55, 0.28], { cutoff: 2800, waveform: 'triangle' }, ['法國號', '電影']),
    R('brass-tuba', '低音號', 'subtractive', '銅管', [0.38, 0.85, 0.08, 0.6, 0.9, 0.5, 0.2], { subLevel: 0.5, cutoff: 1900 }, ['低音', '管弦']),
    R('brass-synth-stab', '合成銅管短擊', 'subtractive', '銅管', [0.84, 0.38, 0.008, 0.32, 0.55, 0.2, 0.25], { unisonVoices: 5, resonance: 0.5 }, ['House', '短擊']),
    R('brass-fm-fanfare', 'FM 號角齊鳴', 'fm', '銅管', [0.78, 0.5, 0.05, 0.55, 0.9, 0.5, 0.3], { algorithm: 3, modIndex1: 4.2 }, ['號角', '莊嚴']),
    R('brass-muted', '弱音器小號', 'fm', '銅管', [0.55, 0.6, 0.03, 0.4, 0.8, 0.3, 0.45], { cutoff: 2400, ratio2: 1.5 }, ['爵士', '弱音']),
    R('brass-sampler-section', '取樣銅管聲部', 'sampler', '銅管', [0.7, 0.55, 0.06, 0.5, 0.88, 0.42, 0.3], { sampleName: 'brass', loopEnabled: true }, ['管弦', '取樣示意']),
    R('brass-wt-growl', '波表咆哮銅管', 'wavetable', '銅管', [0.82, 0.35, 0.04, 0.5, 0.85, 0.38, 0.7], { table: 'metallic', warpMode: 'bend' }, ['電影', '兇猛']),
    R('brass-additive-horn', '加法號角', 'additive', '銅管', [0.62, 0.7, 0.07, 0.55, 0.9, 0.5, 0.3], { partialCount: 14, spectralTilt: 0.3 }, ['號角', '圓潤']),
    R('brass-modal-bugle', '模態軍號', 'modal', '銅管', [0.76, 0.5, 0.03, 0.7, 0.8, 0.5, 0.25], { materialName: 'metal', exciter: 'hammer' }, ['軍號', '明亮']),
    R('brass-soft-flugel', '柔音號', 'fm', '銅管', [0.5, 0.8, 0.055, 0.55, 0.88, 0.45, 0.4], { cutoff: 3000, modIndex1: 2.2 }, ['爵士', '柔和']),
    R('brass-epic-hits', '史詩銅管重擊', 'subtractive', '銅管', [0.8, 0.42, 0.015, 0.7, 0.7, 0.8, 0.2], { unisonVoices: 6, drive: 0.35, subLevel: 0.4 }, ['電影', '史詩']),
    // ---- 鐘琴 ----
    R('bell-fm-church', 'FM 教堂鐘', 'fm', '鐘琴', [0.82, 0.4, 0.003, 2.8, 0.08, 2.4, 0.1], { ratio2: 2.76, ratio3: 5.4, ratio4: 8.93 }, ['教堂', '莊嚴']),
    R('bell-modal-temple', '寺廟大鐘（模態）', 'modal', '鐘琴', [0.55, 0.7, 0.005, 3.6, 0.06, 3.2, 0.08], { materialName: 'metal', bodySize: 0.98, damping: 0.12 }, ['寺廟', '低沉']),
    R('bell-glockenspiel', '鐘琴高音', 'modal', '鐘琴', [0.94, 0.3, 0.002, 1.1, 0.08, 0.9, 0.05], { materialName: 'metal', modeCount: 9, bodySize: 0.2 }, ['清脆', '管弦']),
    R('bell-vibraphone', '顫音琴', 'modal', '鐘琴', [0.72, 0.6, 0.004, 2.0, 0.18, 1.6, 0.65], { materialName: 'metal', lfoTarget: 'amp', lfoRate: 5.2, lfoDepth: 0.4 }, ['爵士', '顫音']),
    R('bell-marimba', '馬林巴琴', 'modal', '鐘琴', [0.58, 0.82, 0.003, 0.85, 0.12, 0.6, 0.08], { materialName: 'wood', bodyResonanceHint: 1 }, ['木質', '溫暖']),
    R('bell-xylophone', '木琴', 'modal', '鐘琴', [0.8, 0.5, 0.002, 0.45, 0.08, 0.32, 0.05], { materialName: 'wood', modeCount: 7, damping: 0.55 }, ['木琴', '活潑']),
    R('bell-tubular', '管鐘', 'modal', '鐘琴', [0.85, 0.42, 0.004, 3.0, 0.07, 2.6, 0.06], { materialName: 'metal', inharmonicity: 0.68 }, ['管弦', '莊嚴']),
    R('bell-fm-crystal', 'FM 水晶鈴', 'fm', '鐘琴', [0.96, 0.25, 0.002, 1.8, 0.1, 1.5, 0.2], { ratio2: 4.16, ratio3: 6.79 }, ['水晶', '閃亮']),
    R('bell-additive-chime', '加法風鈴', 'additive', '鐘琴', [0.9, 0.35, 0.002, 2.2, 0.09, 1.9, 0.3], { inharmonicity: 0.72, partialCount: 18 }, ['風鈴', '空靈']),
    R('bell-sampler-temple', '取樣廟鐘', 'sampler', '鐘琴', [0.6, 0.68, 0.004, 3.2, 0.08, 2.8, 0.1], { sampleName: 'temple-bell', rootNote: 48 }, ['廟宇', '取樣示意']),
    R('bell-ice', '冰晶鈴', 'modal', '鐘琴', [0.93, 0.28, 0.002, 1.5, 0.08, 1.3, 0.25], { materialName: 'ice', inharmonicity: 0.8 }, ['冰', '清冷']),
    R('bell-ceramic', '陶鈴', 'modal', '鐘琴', [0.68, 0.66, 0.003, 1.0, 0.1, 0.8, 0.12], { materialName: 'ceramic', bodySize: 0.35 }, ['陶器', '樸素']),
    R('bell-steel-drum', '鋼鼓', 'modal', '鐘琴', [0.74, 0.58, 0.003, 1.3, 0.14, 1.0, 0.15], { materialName: 'metal', exciter: 'mallet', bodySize: 0.55 }, ['加勒比', '夏日']),
    R('bell-handpan', '手碟鼓', 'modal', '鐘琴', [0.62, 0.74, 0.004, 2.1, 0.16, 1.7, 0.18], { materialName: 'metal', damping: 0.28, exciter: 'finger' }, ['冥想', '溫暖']),
    R('bell-kalimba', '卡林巴拇指琴', 'modal', '鐘琴', [0.7, 0.72, 0.002, 1.15, 0.12, 0.85, 0.1], { materialName: 'metal', bodySize: 0.3, exciter: 'finger' }, ['拇指琴', '療癒']),
    R('bell-singing-bowl', '頌缽鈴音', 'additive', '鐘琴', [0.66, 0.7, 0.02, 3.4, 0.2, 3.0, 0.35], { partialCount: 10, shimmer: 0.6 }, ['冥想', '共振']),
    // ---- 音效 ----
    R('fx-riser-noise', '噪聲上升器', 'noise', '音效', [0.75, 0.35, 1.6, 1.2, 0.85, 0.6, 0.9], { sweepRate: 0.5, sweepDepth: 0.95, bandpassFreq: 400 }, ['EDM', '上升']),
    R('fx-downlifter', '下降衝擊音效', 'noise', '音效', [0.6, 0.5, 0.01, 1.8, 0.2, 1.6, 0.8], { sweepDepth: 0.9, bandpassFreq: 5200 }, ['EDM', '下降']),
    R('fx-impact-boom', '電影重擊 Boom', 'noise', '音效', [0.25, 0.7, 0.002, 1.6, 0.1, 1.8, 0.3], { noiseType: 'brown', bandpassFreq: 90, bandwidth: 0.6 }, ['電影', '衝擊']),
    R('fx-whoosh', '呼嘯過場', 'noise', '音效', [0.65, 0.45, 0.35, 0.7, 0.4, 0.7, 0.85], { sweepRate: 1.4, bandwidth: 1.1 }, ['過場', '呼嘯']),
    R('fx-laser', '雷射槍音效', 'subtractive', '音效', [0.88, 0.25, 0.001, 0.28, 0.05, 0.15, 0.7], { waveform: 'square', glide: 0.3, resonance: 0.8 }, ['科幻', '遊戲']),
    R('fx-coin', '金幣拾取音', 'subtractive', '音效', [0.9, 0.35, 0.001, 0.35, 0.1, 0.25, 0.1], { waveform: 'square', pulseWidth: 0.5 }, ['遊戲', '復古']),
    R('fx-powerup', '升級音效', 'subtractive', '音效', [0.85, 0.4, 0.002, 0.5, 0.3, 0.35, 0.6], { waveform: 'square', glide: 0.45 }, ['遊戲', '上升']),
    R('fx-alarm', '警報音效', 'subtractive', '音效', [0.82, 0.3, 0.005, 0.4, 0.85, 0.2, 0.95], { waveform: 'square', lfoTarget: 'pitch', lfoRate: 3.2, lfoDepth: 0.7 }, ['警報', '緊張']),
    R('fx-glitch', '故障 Glitch 音效', 'wavetable', '音效', [0.92, 0.2, 0.001, 0.18, 0.15, 0.12, 0.95], { warpMode: 'quantize', warpAmount: 0.9, morphRate: 3.6 }, ['故障', '實驗']),
    R('fx-robot-voice', '機器人語音感', 'additive', '音效', [0.7, 0.4, 0.01, 0.4, 0.8, 0.3, 0.85], { formantAmount: 0.95, partialCount: 20 }, ['機器人', '人聲']),
    R('fx-underwater-blip', '水下泡泡音', 'fm', '音效', [0.55, 0.65, 0.004, 0.3, 0.1, 0.35, 0.5], { ratio2: 0.5, modDecay: 0.18, cutoff: 1400 }, ['水下', '可愛']),
    R('fx-thunder', '雷聲噪聲', 'noise', '音效', [0.18, 0.85, 0.05, 2.6, 0.25, 2.8, 0.45], { noiseType: 'brown', bandpassFreq: 140, bandwidth: 2.8 }, ['自然', '雷']),
    R('fx-rain-texture', '雨聲紋理', 'noise', '音效', [0.58, 0.6, 0.8, 1.6, 0.85, 1.8, 0.55], { noiseType: 'pink', bandpassFreq: 3200, grainDensity: 0.9 }, ['自然', '雨']),
    R('fx-vinyl-crackle', '黑膠爆裂聲', 'noise', '音效', [0.62, 0.7, 0.01, 0.8, 0.7, 0.8, 0.4], { grainDensity: 0.25, bandpassFreq: 4200 }, ['LoFi', '黑膠']),
    R('fx-siren-sweep', '警笛掃頻', 'subtractive', '音效', [0.8, 0.3, 0.02, 0.8, 0.9, 0.4, 0.9], { waveform: 'triangle', lfoTarget: 'pitch', lfoRate: 0.45, lfoDepth: 0.9 }, ['警笛', '掃頻']),
    R('fx-metal-scrape', '金屬刮擦', 'modal', '音效', [0.9, 0.2, 0.01, 1.2, 0.2, 1.0, 0.7], { materialName: 'metal', exciter: 'brush', inharmonicity: 0.9 }, ['金屬', '恐怖']),
    R('fx-reverse-cymbal', '逆向銅鈸感', 'noise', '音效', [0.88, 0.3, 1.8, 0.6, 0.7, 0.25, 0.4], { bandpassFreq: 6800, bandwidth: 2.2 }, ['逆向', '過場']),
    R('fx-sub-drop', '次低音墜落', 'subtractive', '音效', [0.16, 0.9, 0.01, 1.4, 0.3, 1.5, 0.5], { waveform: 'sine', glide: 0.8, subLevel: 1 }, ['電影', '低頻']),
    // ---- 鼓組 ----
    R('drums-house', 'House 鼓組', 'drums', '鼓組', [0.72, 0.5, 0.002, 0.5, 0.6, 0.5, 0.35], { kitStyle: 'house', kickDecay: 0.38 }, ['House', '四四拍']),
    R('drums-techno', 'Techno 鼓組', 'drums', '鼓組', [0.66, 0.42, 0.002, 0.55, 0.6, 0.45, 0.25], { kitStyle: 'electronic', drive: 0.42 }, ['Techno', '工業']),
    R('drums-trap', 'Trap 鼓組', 'drums', '鼓組', [0.7, 0.55, 0.002, 0.8, 0.55, 0.7, 0.85], { kitStyle: 'trap', kickDecay: 0.85, hatDecay: 0.035 }, ['Trap', '808']),
    R('drums-boombap', 'Boom Bap 鼓組', 'drums', '鼓組', [0.52, 0.82, 0.003, 0.45, 0.55, 0.4, 0.55], { kitStyle: 'lofi', swing: 0.32 }, ['嘻哈', 'LoFi']),
    R('drums-rock', '搖滾原聲鼓組', 'drums', '鼓組', [0.68, 0.62, 0.002, 0.6, 0.6, 0.8, 0.15], { kitStyle: 'acoustic', cymbalDecay: 2.2 }, ['搖滾', '原聲']),
    R('drums-jazz', '爵士鼓組', 'drums', '鼓組', [0.6, 0.72, 0.002, 0.5, 0.55, 0.9, 0.65], { kitStyle: 'jazz', swing: 0.45, snareNoise: 0.45 }, ['爵士', '搖擺']),
    R('drums-lofi', 'LoFi 臥室鼓組', 'drums', '鼓組', [0.4, 0.92, 0.004, 0.4, 0.5, 0.35, 0.5], { kitStyle: 'lofi', hatBrightness: 0.35, drive: 0.3 }, ['LoFi', '溫暖']),
    R('drums-chip', '8-bit 晶片鼓組', 'drums', '鼓組', [0.92, 0.25, 0.001, 0.3, 0.5, 0.25, 0.1], { kitStyle: 'chip', snareNoise: 0.9 }, ['Chiptune', '復古']),
    R('drums-industrial', '工業噪聲鼓組', 'drums', '鼓組', [0.78, 0.25, 0.002, 0.5, 0.55, 0.6, 0.3], { kitStyle: 'industrial', drive: 0.78 }, ['工業', '兇猛']),
    R('drums-funk', 'Funk 鼓組', 'drums', '鼓組', [0.74, 0.58, 0.002, 0.42, 0.58, 0.45, 0.48], { kitStyle: 'acoustic', snareTone: 210 }, ['Funk', '律動']),
    R('drums-dnb', 'Drum & Bass 鼓組', 'drums', '鼓組', [0.76, 0.45, 0.002, 0.4, 0.58, 0.4, 0.4], { kitStyle: 'electronic', snareDecay: 0.14 }, ['DnB', '快速']),
    R('drums-cinematic', '電影打擊鼓組', 'drums', '鼓組', [0.45, 0.78, 0.003, 1.0, 0.6, 1.4, 0.2], { kitStyle: 'acoustic', tomPitch: 82, kickDecay: 0.9 }, ['電影', '史詩']),
    R('drums-808', '經典 808 鼓組', 'drums', '鼓組', [0.64, 0.6, 0.002, 0.9, 0.55, 0.8, 0.3], { kitStyle: 'electronic', kickPitch: 58, kickDecay: 1.05 }, ['808', '嘻哈']),
    R('drums-909', '經典 909 鼓組', 'drums', '鼓組', [0.78, 0.42, 0.002, 0.45, 0.58, 0.5, 0.28], { kitStyle: 'house', kickClick: 0.85 }, ['909', 'House']),
    R('drums-ambient-perc', '氛圍打擊組', 'drums', '鼓組', [0.55, 0.75, 0.005, 0.9, 0.5, 1.6, 0.6], { kitStyle: 'lofi', percPitch: 1320, cymbalDecay: 3.2 }, ['氛圍', '打擊']),
    R('drums-latin', '拉丁打擊組', 'drums', '鼓組', [0.72, 0.6, 0.002, 0.45, 0.55, 0.5, 0.7], { kitStyle: 'acoustic', percPitch: 980, tomPitch: 165 }, ['拉丁', '打擊']),
    // ---- 取樣 ----
    R('samp-piano-chop', '鋼琴切片取樣', 'sampler', '取樣', [0.6, 0.72, 0.004, 0.9, 0.4, 0.6, 0.45], { sampleName: 'piano', startOffset: 0.12 }, ['切片', '取樣示意']),
    R('samp-choir-vox', '合唱人聲取樣', 'sampler', '取樣', [0.56, 0.76, 0.08, 0.9, 0.85, 1.1, 0.5], { sampleName: 'choir', loopEnabled: true }, ['人聲', '取樣示意']),
    R('samp-guitar-loop', '吉他 Loop 取樣', 'sampler', '取樣', [0.62, 0.7, 0.003, 0.8, 0.55, 0.6, 0.35], { sampleName: 'guitar', loopMode: 'forward', loopEnabled: true }, ['Loop', '取樣示意']),
    R('samp-vinyl-dust', '黑膠灰塵取樣', 'sampler', '取樣', [0.42, 0.9, 0.01, 1.0, 0.75, 1.0, 0.55], { sampleName: 'vinyl-loop', loopEnabled: true, cutoff: 3200 }, ['LoFi', '取樣示意']),
    R('samp-rain-field', '雨聲田野取樣', 'sampler', '取樣', [0.5, 0.68, 0.6, 1.6, 0.85, 2.0, 0.7], { sampleName: 'field-rain', loopMode: 'grain' }, ['自然', '取樣示意']),
    R('samp-taipei-street', '台北街道取樣', 'sampler', '取樣', [0.58, 0.62, 0.2, 1.2, 0.8, 1.4, 0.6], { sampleName: 'taipei-street', loopEnabled: true }, ['城市', '田野', '取樣示意']),
    R('samp-ocean-waves', '海浪取樣', 'sampler', '取樣', [0.44, 0.8, 0.9, 2.0, 0.85, 2.6, 0.65], { sampleName: 'ocean', loopMode: 'pingpong', loopEnabled: true }, ['海洋', '取樣示意']),
    R('samp-temple-bell-s', '廟鐘取樣音色', 'sampler', '取樣', [0.58, 0.7, 0.004, 2.8, 0.12, 2.4, 0.15], { sampleName: 'temple-bell', rootNote: 52 }, ['廟宇', '取樣示意']),
    R('samp-strings-stab', '弦樂短擊取樣', 'sampler', '取樣', [0.7, 0.55, 0.008, 0.5, 0.4, 0.45, 0.25], { sampleName: 'strings', startOffset: 0.05 }, ['短擊', '取樣示意']),
    R('samp-brass-hit', '銅管重擊取樣', 'sampler', '取樣', [0.76, 0.48, 0.01, 0.6, 0.45, 0.55, 0.2], { sampleName: 'brass' }, ['重擊', '取樣示意']),
    R('samp-flute-phrase', '長笛樂句取樣', 'sampler', '取樣', [0.58, 0.72, 0.04, 0.9, 0.75, 0.8, 0.45], { sampleName: 'flute', loopEnabled: true }, ['木管', '取樣示意']),
    R('samp-reverse-piano', '逆向鋼琴取樣', 'sampler', '取樣', [0.52, 0.78, 0.7, 1.2, 0.6, 1.1, 0.5], { sampleName: 'piano', reverse: true }, ['逆向', '氛圍', '取樣示意']),
    R('samp-granular-choir', '顆粒合唱取樣', 'sampler', '取樣', [0.6, 0.7, 0.9, 1.8, 0.85, 2.4, 0.92], { sampleName: 'choir', loopMode: 'grain', grainSize: 0.34 }, ['顆粒', '取樣示意']),
    R('samp-pitched-vox', '變調人聲取樣', 'sampler', '取樣', [0.66, 0.58, 0.02, 0.6, 0.65, 0.5, 0.55], { sampleName: 'choir', formantShift: 5, playbackRate: 1.26 }, ['人聲', '變調', '取樣示意']),
    R('samp-synth-stab-s', '合成短擊取樣', 'sampler', '取樣', [0.8, 0.4, 0.003, 0.35, 0.3, 0.3, 0.3], { sampleName: 'synth-stab' }, ['House', '取樣示意']),
    R('samp-stretched-guitar', '拉伸吉他取樣', 'sampler', '取樣', [0.48, 0.82, 0.5, 1.8, 0.8, 2.2, 0.75], { sampleName: 'guitar', timeStretch: 2.2, loopMode: 'grain' }, ['拉伸', '氛圍', '取樣示意'])
  ];
  var INSTRUMENT_PRESETS = INSTRUMENT_ROWS.map(buildInstrumentPreset);
  var presetById = {};
  INSTRUMENT_PRESETS.forEach(function (p) { presetById[p.id] = p; });
  function getPreset(id) { return presetById[id] ? deepCopy(presetById[id]) : null; }
  function instrumentForTrack(presetId) {
    var p = presetById[presetId] || INSTRUMENT_PRESETS[0];
    return { kind: p.kind, preset: p.id, params: deepCopy(p.params) };
  }

  // ---------------------------------------------------------- effect presets
  var EFFECT_TYPES = ['eq', 'compressor', 'reverb', 'delay', 'chorus', 'distortion', 'limiter',
    'phaser', 'flanger', 'tremolo', 'bitcrush', 'widener', 'gate', 'wah', 'vinyl', 'tape'];
  var EFFECT_NAMES = {
    eq: '等化器', compressor: '壓縮器', reverb: '殘響', delay: '延遲', chorus: '合唱',
    distortion: '破音', limiter: '限制器', phaser: '移相器', flanger: '鑲邊', tremolo: '顫音',
    bitcrush: '位元粉碎', widener: '立體聲拓寬', gate: '噪聲門', wah: '哇音踏板',
    vinyl: '黑膠質感', tape: '磁帶飽和'
  };
  // [min, max, default] per numeric param; enums listed separately.
  var EFFECT_RANGES = {
    eq: { lowGain: [-15, 15, 0], lowFreq: [20, 600, 100], midGain: [-15, 15, 0], midFreq: [200, 8000, 1000], midQ: [0.3, 10, 1], highGain: [-15, 15, 0], highFreq: [2000, 18000, 8000], highpass: [10, 1000, 20], lowpass: [1000, 20000, 20000] },
    compressor: { threshold: [-60, 0, -18], ratio: [1, 20, 3], attack: [0.0001, 0.5, 0.01], release: [0.01, 2, 0.18], knee: [0, 40, 12], makeup: [0, 24, 0], mix: [0, 1, 1] },
    reverb: { decay: [0.1, 12, 2.2], preDelay: [0, 0.5, 0.02], mix: [0, 1, 0.28], damping: [0, 1, 0.45], size: [0, 1, 0.6], width: [0, 1, 0.8], highCut: [1000, 20000, 9000], lowCut: [10, 1000, 120] },
    delay: { time: [0.01, 4, 0.375], feedback: [0, 0.95, 0.35], mix: [0, 1, 0.3], pingPong: [0, 1, 0], filterFreq: [200, 18000, 6000], wow: [0, 1, 0], syncBeats: [0, 4, 0] },
    chorus: { rate: [0.05, 8, 0.8], depth: [0, 1, 0.45], mix: [0, 1, 0.4], feedback: [0, 0.8, 0.1], delayMs: [1, 60, 18], voices: [1, 6, 2] },
    distortion: { drive: [0, 1, 0.45], tone: [0, 1, 0.55], mix: [0, 1, 0.85], output: [0, 1.5, 0.8], bias: [-1, 1, 0] },
    limiter: { ceiling: [-12, 0, -0.3], threshold: [-24, 0, -3], release: [0.01, 1, 0.12], lookahead: [0, 0.02, 0.005] },
    phaser: { rate: [0.02, 8, 0.5], depth: [0, 1, 0.6], feedback: [0, 0.9, 0.4], mix: [0, 1, 0.5], stages: [2, 12, 6], centerFreq: [100, 6000, 900] },
    flanger: { rate: [0.02, 8, 0.35], depth: [0, 1, 0.55], feedback: [0, 0.95, 0.55], mix: [0, 1, 0.5], delayMs: [0.1, 20, 3] },
    tremolo: { rate: [0.1, 20, 5], depth: [0, 1, 0.6], mix: [0, 1, 1], phase: [0, 1, 0], syncBeats: [0, 4, 0] },
    bitcrush: { bits: [1, 16, 8], sampleRate: [500, 44100, 11025], mix: [0, 1, 0.7], jitter: [0, 1, 0] },
    widener: { width: [0, 2, 1.25], monoBelow: [20, 1000, 120], mix: [0, 1, 1] },
    gate: { threshold: [-80, 0, -42], attack: [0.0001, 0.2, 0.002], hold: [0, 1, 0.05], release: [0.01, 2, 0.16], range: [0, 80, 60] },
    wah: { freq: [120, 6000, 900], resonance: [0, 1, 0.65], rate: [0, 8, 0], depth: [0, 1, 0.5], mix: [0, 1, 0.9], sensitivity: [0, 1, 0.5] },
    vinyl: { crackle: [0, 1, 0.35], hiss: [0, 1, 0.18], wow: [0, 1, 0.25], flutter: [0, 1, 0.15], lowCut: [10, 800, 90], highCut: [2000, 20000, 11000], mix: [0, 1, 0.8] },
    tape: { saturation: [0, 1, 0.4], wow: [0, 1, 0.2], flutter: [0, 1, 0.12], hiss: [0, 1, 0.1], bumpFreq: [40, 400, 110], bumpGain: [0, 8, 2], highRoll: [0, 1, 0.35], mix: [0, 1, 0.85] }
  };
  var EFFECT_ENUMS = {
    reverb: { roomType: ['hall', 'room', 'plate', 'spring', 'cathedral', 'chamber', 'ambient'] },
    delay: { mode: ['digital', 'analog', 'tape', 'dub'] },
    distortion: { curve: ['soft', 'hard', 'fuzz', 'tube', 'foldback'] },
    tremolo: { shape: ['sine', 'triangle', 'square', 'ramp'] },
    compressor: { mode: ['vca', 'opto', 'fet', 'vari-mu'] }
  };
  function effectDefaults(type) {
    var ranges = EFFECT_RANGES[type] || {}, out = {};
    for (var k in ranges) out[k] = ranges[k][2];
    var enums = EFFECT_ENUMS[type] || {};
    for (var e in enums) out[e] = enums[e][0];
    return out;
  }
  function normalizeEffect(effect) {
    if (!isObj(effect) || EFFECT_TYPES.indexOf(effect.type) < 0) return null;
    var ranges = EFFECT_RANGES[effect.type], params = effectDefaults(effect.type);
    var src = isObj(effect.params) ? effect.params : {};
    for (var k in src) {
      if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
      if (ranges[k] && typeof src[k] === 'number') params[k] = round(clamp(src[k], ranges[k][0], ranges[k][1]), 5);
      else if (EFFECT_ENUMS[effect.type] && EFFECT_ENUMS[effect.type][k]) {
        params[k] = EFFECT_ENUMS[effect.type][k].indexOf(src[k]) >= 0 ? src[k] : EFFECT_ENUMS[effect.type][k][0];
      } else if (typeof src[k] === 'number' && isFinite(src[k])) params[k] = src[k];
    }
    return { type: effect.type, params: params, bypass: !!effect.bypass };
  }
  function fx(type, params) { return normalizeEffect({ type: type, params: params || {} }); }
  function normalizeChain(chain) {
    return (chain || []).map(normalizeEffect).filter(Boolean);
  }
  function chainSummary(chain) {
    return normalizeChain(chain).map(function (e) { return EFFECT_NAMES[e.type] || e.type; }).join(' → ') || '（無效果）';
  }
  // Compact effect-preset rows: [id, name, category, [[type, params], ...], tags]
  var EFFECT_ROWS = [
    ['fx-vocal-pop', '流行人聲鏈', '人聲', [['eq', { highpass: 80, midGain: -2, highGain: 3 }], ['compressor', { threshold: -20, ratio: 3.5, makeup: 4, mode: 'opto' }], ['delay', { time: 0.28, feedback: 0.28, mix: 0.16 }], ['reverb', { roomType: 'plate', decay: 1.8, mix: 0.22 }]], ['人聲', '流行']],
    ['fx-vocal-intimate', '貼耳親密人聲', '人聲', [['eq', { highpass: 60, lowGain: 2, highGain: 1.5 }], ['compressor', { threshold: -24, ratio: 2.5, makeup: 5, mode: 'vari-mu' }], ['reverb', { roomType: 'room', decay: 0.9, mix: 0.14 }]], ['人聲', '民謠']],
    ['fx-vocal-rap', '饒舌人聲鏈', '人聲', [['eq', { highpass: 90, midGain: 2.5, midFreq: 3200 }], ['compressor', { threshold: -16, ratio: 6, attack: 0.003, makeup: 6, mode: 'fet' }], ['gate', { threshold: -48 }], ['delay', { time: 0.19, feedback: 0.22, mix: 0.12 }]], ['人聲', '嘻哈']],
    ['fx-vocal-choir-space', '合唱空間', '人聲', [['chorus', { rate: 0.6, depth: 0.5, mix: 0.45, voices: 4 }], ['reverb', { roomType: 'cathedral', decay: 4.5, mix: 0.42 }], ['widener', { width: 1.45 }]], ['合唱', '空間']],
    ['fx-vocal-telephone', '電話人聲', '人聲', [['eq', { highpass: 420, lowpass: 3400, midGain: 4, midFreq: 1400 }], ['distortion', { drive: 0.35, curve: 'hard', mix: 0.7 }], ['bitcrush', { bits: 10, sampleRate: 8000, mix: 0.5 }]], ['復古', '電話']],
    ['fx-vocal-robot', '機器人人聲', '人聲', [['wah', { freq: 1100, resonance: 0.8, rate: 2.4, depth: 0.75 }], ['bitcrush', { bits: 7, sampleRate: 11025, mix: 0.65 }], ['flanger', { rate: 0.4, feedback: 0.7, mix: 0.45 }]], ['機器人', '實驗']],
    ['fx-drum-bus-punch', '鼓組 Punch 總線', '鼓組', [['compressor', { threshold: -18, ratio: 4, attack: 0.02, release: 0.12, makeup: 3 }], ['eq', { lowGain: 2.5, highGain: 2 }], ['limiter', { ceiling: -0.5, threshold: -4 }]], ['鼓組', '力度']],
    ['fx-drum-room', '鼓組房間感', '鼓組', [['reverb', { roomType: 'room', decay: 1.1, mix: 0.24, preDelay: 0.012 }], ['compressor', { threshold: -22, ratio: 3, makeup: 2 }]], ['鼓組', '空間']],
    ['fx-drum-lofi', 'LoFi 鼓組', '鼓組', [['vinyl', { crackle: 0.3, highCut: 7500 }], ['tape', { saturation: 0.55, highRoll: 0.6 }], ['compressor', { threshold: -20, ratio: 5, makeup: 3 }]], ['LoFi', '鼓組']],
    ['fx-drum-gated-80s', '80 年代門限殘響鼓', '鼓組', [['reverb', { roomType: 'plate', decay: 2.4, mix: 0.5 }], ['gate', { threshold: -30, hold: 0.18, release: 0.06, range: 70 }], ['eq', { highGain: 3.5 }]], ['80年代', '鼓組']],
    ['fx-drum-parallel', '平行壓縮鼓組', '鼓組', [['compressor', { threshold: -30, ratio: 10, attack: 0.001, makeup: 8, mix: 0.45 }], ['distortion', { drive: 0.22, curve: 'tube', mix: 0.35 }]], ['鼓組', '平行']],
    ['fx-bass-tight', '緊實貝斯鏈', '貝斯', [['eq', { highpass: 32, midGain: -3, midFreq: 320 }], ['compressor', { threshold: -18, ratio: 4.5, attack: 0.015, makeup: 3 }], ['widener', { width: 0.4, monoBelow: 160 }]], ['貝斯', '緊實']],
    ['fx-bass-dirty', '髒貝斯鏈', '貝斯', [['distortion', { drive: 0.62, curve: 'tube', mix: 0.6, tone: 0.45 }], ['eq', { lowGain: 3, midGain: 2, midFreq: 900 }], ['compressor', { threshold: -16, ratio: 4, makeup: 2 }]], ['貝斯', '失真']],
    ['fx-bass-sub-clean', '乾淨次低音鏈', '貝斯', [['eq', { highpass: 24, lowpass: 9000 }], ['limiter', { ceiling: -0.4, threshold: -5 }]], ['貝斯', '電子']],
    ['fx-guitar-clean-chorus', '清音合唱吉他', '吉他', [['chorus', { rate: 0.9, depth: 0.5, mix: 0.5, voices: 3 }], ['delay', { time: 0.32, feedback: 0.3, mix: 0.22 }], ['reverb', { roomType: 'room', decay: 1.4, mix: 0.2 }]], ['吉他', '清音']],
    ['fx-guitar-crunch', 'Crunch 搖滾吉他', '吉他', [['distortion', { drive: 0.55, curve: 'tube', tone: 0.6 }], ['eq', { midGain: 2.5, midFreq: 800, highpass: 90 }], ['reverb', { roomType: 'room', decay: 1.0, mix: 0.16 }]], ['吉他', '搖滾']],
    ['fx-guitar-metal', '金屬高增益吉他', '吉他', [['gate', { threshold: -44, attack: 0.001 }], ['distortion', { drive: 0.9, curve: 'hard', tone: 0.68, mix: 0.95 }], ['eq', { midGain: -4, midFreq: 600, lowGain: 2, highGain: 3 }]], ['吉他', '金屬']],
    ['fx-guitar-ambient', '氛圍吉他', '吉他', [['delay', { time: 0.56, feedback: 0.58, mix: 0.42, pingPong: 0.8, mode: 'analog' }], ['reverb', { roomType: 'hall', decay: 5.5, mix: 0.48 }], ['chorus', { rate: 0.35, depth: 0.4, mix: 0.35 }]], ['吉他', '氛圍']],
    ['fx-guitar-wah-funk', 'Funk 哇音吉他', '吉他', [['wah', { freq: 850, resonance: 0.78, sensitivity: 0.85, mix: 0.95 }], ['compressor', { threshold: -20, ratio: 4, makeup: 3 }]], ['吉他', 'Funk']],
    ['fx-guitar-surf', '衝浪彈簧殘響吉他', '吉他', [['reverb', { roomType: 'spring', decay: 2.8, mix: 0.45, damping: 0.3 }], ['tremolo', { rate: 4.8, depth: 0.35 }], ['eq', { highGain: 2.5, lowGain: -1 }]], ['吉他', '衝浪', '復古']],
    ['fx-keys-lofi', 'LoFi 鍵盤鏈', '鍵盤', [['vinyl', { crackle: 0.42, wow: 0.38, highCut: 8200 }], ['tape', { saturation: 0.45, flutter: 0.22 }], ['eq', { lowGain: 1.5, highGain: -3 }]], ['LoFi', '鍵盤']],
    ['fx-keys-dreamy', '夢幻鍵盤鏈', '鍵盤', [['chorus', { rate: 0.5, depth: 0.55, mix: 0.42 }], ['delay', { time: 0.44, feedback: 0.45, mix: 0.3, pingPong: 0.6 }], ['reverb', { roomType: 'hall', decay: 3.8, mix: 0.36 }]], ['鍵盤', '夢幻']],
    ['fx-pad-wide', '寬廣 Pad 鏈', 'Pad', [['chorus', { rate: 0.28, depth: 0.6, mix: 0.5, voices: 4 }], ['widener', { width: 1.6, monoBelow: 140 }], ['reverb', { roomType: 'ambient', decay: 6.5, mix: 0.4 }]], ['Pad', '寬廣']],
    ['fx-pad-dark', '暗色 Pad 鏈', 'Pad', [['eq', { lowpass: 4200, lowGain: 2 }], ['phaser', { rate: 0.18, depth: 0.7, mix: 0.45 }], ['reverb', { roomType: 'chamber', decay: 3.2, mix: 0.35, highCut: 4200 }]], ['Pad', '電影']],
    ['fx-space-echo', '太空回聲', '空間', [['delay', { time: 0.42, feedback: 0.62, mix: 0.45, mode: 'tape', wow: 0.45, filterFreq: 3200 }], ['reverb', { roomType: 'hall', decay: 3.4, mix: 0.3 }]], ['回聲', '復古']],
    ['fx-dub-echo', 'Dub 回聲', '空間', [['delay', { time: 0.375, feedback: 0.72, mix: 0.5, mode: 'dub', filterFreq: 2400, pingPong: 0.5 }], ['eq', { lowpass: 5200 }]], ['Dub', '回聲']],
    ['fx-cathedral', '大教堂空間', '空間', [['reverb', { roomType: 'cathedral', decay: 7.5, mix: 0.55, preDelay: 0.06, width: 1 }], ['eq', { highpass: 90, highGain: -2 }]], ['空間', '莊嚴']],
    ['fx-small-room', '小房間空間', '空間', [['reverb', { roomType: 'room', decay: 0.7, mix: 0.22, size: 0.25 }]], ['空間', '自然']],
    ['fx-plate-shine', '亮片殘響', '空間', [['reverb', { roomType: 'plate', decay: 2.6, mix: 0.34, highCut: 14000 }], ['eq', { highGain: 2 }]], ['空間', '明亮']],
    ['fx-infinite-ambient', '無限氛圍空間', '空間', [['reverb', { roomType: 'ambient', decay: 11, mix: 0.62, damping: 0.25 }], ['delay', { time: 0.9, feedback: 0.68, mix: 0.35, pingPong: 1 }], ['widener', { width: 1.7 }]], ['氛圍', '空間']],
    ['fx-lofi-master-ish', 'LoFi 質感鏈', '質感', [['vinyl', { crackle: 0.5, hiss: 0.28, wow: 0.4 }], ['tape', { saturation: 0.5, highRoll: 0.65 }], ['eq', { lowpass: 9800, highpass: 55 }], ['compressor', { threshold: -20, ratio: 3, makeup: 2 }]], ['LoFi', '質感']],
    ['fx-vinyl-old-record', '老唱片質感', '質感', [['vinyl', { crackle: 0.72, hiss: 0.4, wow: 0.55, flutter: 0.3, highCut: 6200, lowCut: 160 }], ['eq', { midGain: 2, midFreq: 900, lowpass: 6800 }]], ['復古', '黑膠']],
    ['fx-tape-warm', '磁帶溫暖鏈', '質感', [['tape', { saturation: 0.58, bumpGain: 3.2, highRoll: 0.45 }], ['compressor', { threshold: -22, ratio: 2.5, mode: 'vari-mu', makeup: 2 }]], ['磁帶', '溫暖']],
    ['fx-bitcrush-chiptune', '晶片粉碎鏈', '質感', [['bitcrush', { bits: 6, sampleRate: 9000, mix: 0.8 }], ['eq', { highpass: 120, lowpass: 12000 }]], ['Chiptune', '復古']],
    ['fx-phaser-funk', 'Funk 移相器', '調變', [['phaser', { rate: 0.7, depth: 0.75, feedback: 0.55, mix: 0.6, stages: 6 }]], ['Funk', '調變']],
    ['fx-flanger-jet', '噴射鑲邊', '調變', [['flanger', { rate: 0.22, depth: 0.85, feedback: 0.82, mix: 0.65 }]], ['調變', '戲劇']],
    ['fx-tremolo-vintage', '復古顫音', '調變', [['tremolo', { rate: 5.6, depth: 0.72, shape: 'sine', phase: 0.5 }], ['tape', { saturation: 0.35 }]], ['復古', '調變']],
    ['fx-chorus-80s', '80 年代合唱', '調變', [['chorus', { rate: 1.1, depth: 0.62, mix: 0.55, voices: 3, delayMs: 24 }], ['eq', { highGain: 2.5 }]], ['80年代', '調變']],
    ['fx-lead-delay', '主音延遲鏈', '主音', [['delay', { time: 0.34, feedback: 0.38, mix: 0.3, pingPong: 0.7 }], ['reverb', { roomType: 'plate', decay: 2.0, mix: 0.24 }], ['eq', { midGain: 1.5, midFreq: 1800 }]], ['主音', '空間']],
    ['fx-lead-aggressive', '侵略主音鏈', '主音', [['distortion', { drive: 0.58, curve: 'foldback', mix: 0.55 }], ['compressor', { threshold: -18, ratio: 5, makeup: 4 }], ['delay', { time: 0.22, feedback: 0.3, mix: 0.2 }]], ['主音', 'EDM']],
    ['fx-strings-hall', '弦樂音樂廳', '管弦', [['reverb', { roomType: 'hall', decay: 3.6, mix: 0.38, preDelay: 0.04 }], ['eq', { highpass: 70, highGain: 1.5 }], ['widener', { width: 1.3 }]], ['弦樂', '管弦']],
    ['fx-brass-bright', '明亮銅管鏈', '管弦', [['eq', { highGain: 3, midGain: 1.5, midFreq: 2400 }], ['compressor', { threshold: -20, ratio: 3, makeup: 2 }], ['reverb', { roomType: 'hall', decay: 2.2, mix: 0.26 }]], ['銅管', '管弦']],
    ['fx-piano-concert', '演奏會鋼琴鏈', '鍵盤', [['eq', { highpass: 45, lowGain: 1, highGain: 1.5 }], ['reverb', { roomType: 'hall', decay: 3.0, mix: 0.3, preDelay: 0.035 }], ['compressor', { threshold: -24, ratio: 2, makeup: 1.5, mode: 'opto' }]], ['鋼琴', '古典']],
    ['fx-master-pop', '流行母帶鏈', '母帶', [['eq', { lowGain: 1.2, highGain: 1.8, midGain: -0.8, midFreq: 350 }], ['compressor', { threshold: -16, ratio: 2.5, makeup: 3, mode: 'vca' }], ['widener', { width: 1.18, monoBelow: 110 }], ['limiter', { ceiling: -0.3, threshold: -3.5 }]], ['母帶', '流行']],
    ['fx-master-edm', 'EDM 母帶鏈', '母帶', [['eq', { lowGain: 2.2, highGain: 2.4, midGain: -1.2, midFreq: 420 }], ['compressor', { threshold: -14, ratio: 4, attack: 0.02, makeup: 4 }], ['widener', { width: 1.32, monoBelow: 130 }], ['limiter', { ceiling: -0.2, threshold: -2.5 }]], ['母帶', 'EDM']],
    ['fx-master-lofi', 'LoFi 母帶鏈', '母帶', [['tape', { saturation: 0.48, highRoll: 0.55 }], ['vinyl', { crackle: 0.28, hiss: 0.16 }], ['compressor', { threshold: -20, ratio: 2.8, makeup: 2 }], ['limiter', { ceiling: -0.8, threshold: -4.5 }]], ['母帶', 'LoFi']],
    ['fx-master-classical', '古典母帶鏈', '母帶', [['eq', { highpass: 28, highGain: 0.8 }], ['compressor', { threshold: -26, ratio: 1.8, makeup: 1, mode: 'opto' }], ['limiter', { ceiling: -0.5, threshold: -6 }]], ['母帶', '古典']],
    ['fx-master-loud', '大聲壓母帶鏈', '母帶', [['compressor', { threshold: -12, ratio: 6, makeup: 6 }], ['distortion', { drive: 0.18, curve: 'soft', mix: 0.4 }], ['limiter', { ceiling: -0.1, threshold: -1.8 }]], ['母帶', '響度']],
    ['fx-sidechain-feel', 'Sidechain 感壓縮', '鼓組', [['compressor', { threshold: -26, ratio: 8, attack: 0.001, release: 0.22, makeup: 5, mix: 0.85 }]], ['EDM', '律動']],
    ['fx-underwater', '水下悶響鏈', '質感', [['eq', { lowpass: 900, highpass: 60 }], ['chorus', { rate: 0.4, depth: 0.7, mix: 0.5 }], ['reverb', { roomType: 'chamber', decay: 2.8, mix: 0.4, highCut: 1400 }]], ['水下', '實驗']],
    ['fx-radio-old', '老收音機鏈', '質感', [['eq', { highpass: 380, lowpass: 4200, midGain: 3.5, midFreq: 1200 }], ['distortion', { drive: 0.3, curve: 'tube', mix: 0.6 }], ['vinyl', { hiss: 0.35, crackle: 0.2 }]], ['復古', '收音機']]
  ];
  var EFFECT_PRESETS = EFFECT_ROWS.map(function (row) {
    var chain = normalizeChain(row[3].map(function (e) { return { type: e[0], params: e[1] }; }));
    return { id: row[0], name: row[1], category: row[2], chain: chain, tags: row[4].slice(), description: chainSummary(chain) };
  });
  var effectPresetById = {};
  EFFECT_PRESETS.forEach(function (p) { effectPresetById[p.id] = p; });
  function getEffectPreset(id) { return effectPresetById[id] ? deepCopy(effectPresetById[id]) : null; }
  function effectChainFor(id) { var p = effectPresetById[id]; return p ? deepCopy(p.chain) : []; }

  // Channel-strip presets combine an effect chain with mixer defaults.
  var CHANNEL_STRIP_ROWS = [
    ['strip-vocal-lead', '主唱通道', 'fx-vocal-pop', 0.82, 0, { reverb: 0.25, delay: 0.18 }],
    ['strip-vocal-backing', '和聲通道', 'fx-vocal-choir-space', 0.62, -0.25, { reverb: 0.4 }],
    ['strip-drums', '鼓組通道', 'fx-drum-bus-punch', 0.88, 0, { reverb: 0.15 }],
    ['strip-bass', '貝斯通道', 'fx-bass-tight', 0.85, 0, {}],
    ['strip-guitar-l', '吉他左通道', 'fx-guitar-crunch', 0.72, -0.55, { reverb: 0.18 }],
    ['strip-guitar-r', '吉他右通道', 'fx-guitar-clean-chorus', 0.72, 0.55, { reverb: 0.18, delay: 0.15 }],
    ['strip-keys', '鍵盤通道', 'fx-keys-dreamy', 0.74, 0.1, { reverb: 0.3, delay: 0.2 }],
    ['strip-pad', 'Pad 通道', 'fx-pad-wide', 0.66, 0, { reverb: 0.45 }],
    ['strip-strings', '弦樂通道', 'fx-strings-hall', 0.76, -0.12, { reverb: 0.35 }],
    ['strip-brass', '銅管通道', 'fx-brass-bright', 0.78, 0.12, { reverb: 0.28 }],
    ['strip-lead-synth', '合成主音通道', 'fx-lead-delay', 0.8, 0, { delay: 0.3, reverb: 0.25 }],
    ['strip-lofi', 'LoFi 通道', 'fx-lofi-master-ish', 0.7, 0, { reverb: 0.2 }]
  ];
  var CHANNEL_STRIP_PRESETS = CHANNEL_STRIP_ROWS.map(function (row) {
    return {
      id: row[0], name: row[1], effectPreset: row[2], effects: effectChainFor(row[2]),
      volume: row[3], pan: row[4], sends: deepCopy(row[5]),
      description: row[1] + '：' + chainSummary(effectChainFor(row[2]))
    };
  });
  var MASTER_CHAIN_PRESETS = EFFECT_PRESETS.filter(function (p) { return p.category === '母帶'; })
    .map(function (p) {
      return { id: 'master-' + p.id.replace(/^fx-/, ''), name: p.name, chain: deepCopy(p.chain), tags: p.tags.slice(), description: p.description };
    });
  function applyChannelStrip(track, stripId) {
    var strip = null;
    CHANNEL_STRIP_PRESETS.forEach(function (s) { if (s.id === stripId) strip = s; });
    if (!strip || !track) return track;
    track.effects = deepCopy(strip.effects);
    track.volume = strip.volume; track.pan = strip.pan; track.sends = deepCopy(strip.sends);
    return track;
  }
  function randomEffectChain(seed, length) {
    var rng = makeRng(seed), n = Math.round(clamp(length || 3, 1, 6)), chain = [];
    var pool = shuffleSeeded(EFFECT_TYPES.filter(function (t) { return t !== 'limiter' && t !== 'gate'; }), seed);
    for (var i = 0; i < n; i++) {
      var type = pool[i % pool.length], params = effectDefaults(type), ranges = EFFECT_RANGES[type];
      for (var k in ranges) {
        var lo = ranges[k][0], hi = ranges[k][1], mid = ranges[k][2];
        params[k] = round(clamp(mid + rngRange(rng, -1, 1) * (hi - lo) * 0.18, lo, hi), 5);
      }
      chain.push(fx(type, params));
    }
    if (rng() < 0.6) chain.push(fx('limiter', { ceiling: -0.4, threshold: -4 }));
    return chain;
  }

  // ------------------------------------- chord progressions / grooves / drums
  var PROGRESSION_ROWS = [
    ['prog-pop-1645', '流行萬用 1-6-4-5', ['I', 'vi', 'IV', 'V'], 'major', '流行', '最經典的流行進行'],
    ['prog-pop-6415', '流行 6-4-1-5', ['vi', 'IV', 'I', 'V'], 'major', '流行', '抒情流行常用'],
    ['prog-pop-1564', '流行 1-5-6-4', ['I', 'V', 'vi', 'IV'], 'major', '流行', '昂揚的副歌進行'],
    ['prog-canon', '卡農式下行', ['I', 'V', 'vi', 'iii', 'IV', 'I', 'IV', 'V'], 'major', '古典', '八小節下行進行（原創編排）'],
    ['prog-jazz-251', '爵士 2-5-1', ['ii7', 'V7', 'Imaj7'], 'major', '爵士', '爵士核心進行'],
    ['prog-jazz-1625', '爵士 1-6-2-5', ['Imaj7', 'vi7', 'ii7', 'V7'], 'major', '爵士', '循環進行'],
    ['prog-jazz-minor-251', '小調爵士 2-5-1', ['iiø', 'V7', 'im7'], 'natural-minor', '爵士', '小調 ii-V-i'],
    ['prog-blues-12', '十二小節藍調', ['I7', 'I7', 'I7', 'I7', 'IV7', 'IV7', 'I7', 'I7', 'V7', 'IV7', 'I7', 'V7'], 'major', '藍調', '標準十二小節'],
    ['prog-rock-145', '搖滾 1-4-5', ['I', 'IV', 'V', 'IV'], 'major', '搖滾', '直截了當的搖滾'],
    ['prog-rock-minor', '小調搖滾', ['i', 'bVII', 'bVI', 'bVII'], 'natural-minor', '搖滾', '安達盧西亞色彩'],
    ['prog-andalusian', '安達盧西亞終止', ['i', 'bVII', 'bVI', 'V'], 'natural-minor', '佛朗明哥', '下行四和弦'],
    ['prog-lofi-2516', 'LoFi 2-5-1-6', ['ii9', 'V9', 'Imaj9', 'vi9'], 'major', 'LoFi', '柔和的九和弦'],
    ['prog-lofi-minor', 'LoFi 小調漂流', ['im9', 'iv9', 'bVImaj9', 'V9'], 'natural-minor', 'LoFi', '雨天氛圍'],
    ['prog-house-minor', 'House 小調循環', ['i', 'bVI', 'bIII', 'bVII'], 'natural-minor', 'EDM', '舞曲循環'],
    ['prog-trance-uplift', 'Trance 昂揚進行', ['vi', 'IV', 'I', 'V'], 'major', 'EDM', '情緒推升'],
    ['prog-ambient-drift', '氛圍漂流', ['Imaj9', 'IVmaj9', 'vi9', 'IVmaj9'], 'major', '氛圍', '緩慢呼吸'],
    ['prog-ambient-lydian', '利地安漂浮', ['Imaj7', 'II7', 'Imaj7', 'II7'], 'lydian', '氛圍', '夢幻漂浮'],
    ['prog-folk-1451', '民謠 1-4-5-1', ['I', 'IV', 'V', 'I'], 'major', '民謠', '樸素民謠'],
    ['prog-folk-pentatonic', '五聲民謠進行', ['I', 'vi', 'IV', 'I'], 'major-pentatonic', '民謠', '東方五聲色彩（原創）'],
    ['prog-hiphop-minor', '嘻哈小調循環', ['im7', 'im7', 'bVImaj7', 'V7'], 'natural-minor', '嘻哈', '陰暗循環'],
    ['prog-hiphop-soul', '靈魂嘻哈進行', ['Imaj7', 'iii7', 'vi7', 'ii7'], 'major', '嘻哈', '溫暖靈魂樂'],
    ['prog-classical-cadence', '古典終止式', ['I', 'IV', 'I', 'V', 'I'], 'major', '古典', '正格終止'],
    ['prog-romantic', '浪漫派進行', ['i', 'iv', 'bVI', 'V', 'i'], 'natural-minor', '古典', '戲劇張力'],
    ['prog-dorian-groove', '多利安律動', ['im7', 'IV7', 'im7', 'IV7'], 'dorian', 'Funk', 'Funk / 融合'],
    ['prog-mixolydian-rock', '混合利地安搖滾', ['I', 'bVII', 'IV', 'I'], 'mixolydian', '搖滾', '南方搖滾色彩'],
    ['prog-phrygian-dark', '弗里吉亞暗黑', ['i', 'bII', 'i', 'bVII'], 'phrygian', '金屬', '陰暗推進'],
    ['prog-chiptune-hero', '晶片英雄進行', ['I', 'V', 'vi', 'IV', 'I', 'V', 'IV', 'V'], 'major', 'Chiptune', '冒險感進行'],
    ['prog-citypop', 'City Pop 進行', ['IVmaj7', 'iii7', 'vi7', 'ii7', 'V7'], 'major', '流行', '都會夜晚'],
    ['prog-bossa', 'Bossa Nova 進行', ['Imaj7', 'ii7', 'iii7', 'vi7'], 'major', '爵士', '輕柔搖曳'],
    ['prog-gospel', '福音進行', ['I', 'iii', 'IV', 'iv', 'I', 'V', 'I'], 'major', '福音', '小調四級借用']
  ];
  var CHORD_PROGRESSIONS = PROGRESSION_ROWS.map(function (row) {
    return { id: row[0], name: row[1], tokens: row[2].slice(), scale: row[3], genre: row[4], description: row[5] };
  });
  function getProgression(id) {
    var found = null;
    CHORD_PROGRESSIONS.forEach(function (p) { if (p.id === id) found = p; });
    return found ? deepCopy(found) : null;
  }
  function realizeProgression(idOrTokens, keyRootMidi, opts) {
    var prog = Array.isArray(idOrTokens) ? { tokens: idOrTokens, scale: (opts && opts.scale) || 'major' } : getProgression(idOrTokens);
    if (!prog) return [];
    var chords = progressionChords(prog.tokens, keyRootMidi == null ? 60 : keyRootMidi, prog.scale);
    if (opts && opts.voiceLead) chords = voiceLead(chords, opts.center || 62);
    if (opts && opts.extensions) {
      chords = chords.map(function (ch) {
        var ext = ch.minor ? 'm9' : (ch.quality === '7' ? '9' : 'maj9');
        return merge(ch, { quality: ext, name: chordName(ch.root, ext), notes: chordNotes(ch.root, ext) });
      });
    }
    return chords;
  }
  function randomProgression(seed, bars, minor) {
    var rng = makeRng(seed), n = Math.round(clamp(bars || 4, 2, 16));
    var poolMajor = [['I', 3], ['vi', 3], ['IV', 3], ['V', 3], ['ii', 2], ['iii', 1], ['Imaj7', 1], ['vi7', 1]];
    var poolMinor = [['i', 3], ['bVI', 3], ['bVII', 3], ['iv', 2], ['V', 2], ['bIII', 2], ['im7', 1]];
    var pool = minor ? poolMinor : poolMajor, tokens = [], last = null;
    function weightedPick() {
      var total = pool.reduce(function (s, e) { return s + e[1]; }, 0), r = rng() * total;
      for (var i = 0; i < pool.length; i++) { r -= pool[i][1]; if (r <= 0) return pool[i][0]; }
      return pool[0][0];
    }
    for (var i = 0; i < n; i++) {
      var t = weightedPick(), guard = 0;
      while (t === last && guard++ < 6) t = weightedPick();
      tokens.push(t); last = t;
    }
    tokens[0] = minor ? 'i' : 'I';
    if (n >= 4) tokens[n - 1] = minor ? 'V' : 'V';
    return { id: 'prog-random-' + Math.floor(rng() * 1e6).toString(36), name: '隨機進行（種子可重現）', tokens: tokens, scale: minor ? 'natural-minor' : 'major', genre: '隨機', description: tokens.join(' – ') };
  }

  // Grooves: 16-step velocity/accent + timing offsets (in beats) for one bar.
  function grooveFromSpec(spec) {
    var vel = [], off = [];
    for (var i = 0; i < 16; i++) {
      var accent = spec.accents.indexOf(i) >= 0, ghost = spec.ghosts.indexOf(i) >= 0;
      vel.push(accent ? 1 : (ghost ? 0.42 : 0.74));
      var swingDelay = i % 2 === 1 ? spec.swing * 0.25 : 0;
      off.push(round(swingDelay + (spec.push || 0) * (i % 4 === 2 ? 1 : 0), 4));
    }
    return { swing: spec.swing, velocity: vel, offsets: off };
  }
  var GROOVE_ROWS = [
    ['groove-straight', '筆直十六分', 0, [0, 4, 8, 12], [2, 6, 10, 14], 0, '流行 / EDM'],
    ['groove-swing-light', '輕搖擺', 0.18, [0, 4, 8, 12], [3, 7, 11, 15], 0, '流行 / 爵士'],
    ['groove-swing-jazz', '爵士搖擺', 0.42, [0, 8], [4, 12], 0, '爵士'],
    ['groove-shuffle', 'Shuffle 洗牌', 0.5, [0, 4, 8, 12], [2, 6, 10, 14], 0, '藍調'],
    ['groove-lofi-drag', 'LoFi 拖拍', 0.3, [0, 8], [4, 12, 15], -0.012, 'LoFi'],
    ['groove-hiphop-bounce', '嘻哈彈跳', 0.24, [0, 7, 8], [4, 12], 0.01, '嘻哈'],
    ['groove-funk-tight', 'Funk 緊實', 0.1, [0, 3, 6, 8, 11, 14], [2, 5, 10, 13], 0, 'Funk'],
    ['groove-house-drive', 'House 推進', 0.06, [0, 4, 8, 12], [2, 6, 10, 14], 0.008, 'House'],
    ['groove-techno-machine', 'Techno 機械', 0, [0, 4, 8, 12], [], 0, 'Techno'],
    ['groove-trap-hats', 'Trap 碎帽', 0.08, [0, 8], [4, 12], 0, 'Trap'],
    ['groove-dnb-roll', 'DnB 滾動', 0.12, [0, 10], [4, 12, 14], 0, 'DnB'],
    ['groove-bossa', 'Bossa 輕搖', 0.14, [0, 6, 8, 14], [4, 12], 0, 'Bossa Nova'],
    ['groove-reggae-one-drop', '雷鬼 One Drop', 0.16, [8], [4, 12], 0.015, '雷鬼'],
    ['groove-rock-straight8', '搖滾八分音符', 0.02, [0, 4, 8, 12], [2, 6, 10, 14], 0, '搖滾'],
    ['groove-half-time', '半拍律動', 0.2, [0], [8], -0.01, '嘻哈 / 搖滾'],
    ['groove-human', '人性化微偏', 0.12, [0, 4, 8, 12], [3, 7, 11, 15], 0.006, '通用']
  ];
  var GROOVE_PRESETS = GROOVE_ROWS.map(function (row) {
    var g = grooveFromSpec({ swing: row[2], accents: row[3], ghosts: row[4], push: row[5] });
    return { id: row[0], name: row[1], genre: row[6], swing: g.swing, velocity: g.velocity, offsets: g.offsets, stepsPerBar: 16 };
  });
  function getGroove(id) {
    var found = null;
    GROOVE_PRESETS.forEach(function (g) { if (g.id === id) found = g; });
    return found ? deepCopy(found) : null;
  }
  function applyGroove(notes, grooveId, strength) {
    var groove = getGroove(grooveId);
    if (!groove) return deepCopy(notes || []);
    var s = strength == null ? 1 : clamp01(strength);
    return (notes || []).map(function (n) {
      var step = ((Math.round(n.start * 4) % 16) + 16) % 16;
      return merge(n, {
        start: Math.max(0, round(n.start + groove.offsets[step] * s, 4)),
        velocity: clamp(Math.round((n.velocity || 100) * lerp(1, groove.velocity[step], s)), 1, 127)
      });
    });
  }

  // Drum patterns: 16 steps per bar, x = hit, X = accent, o = ghost, . = rest.
  var DRUM_PITCHES = { kick: 36, snare: 38, clap: 39, hat: 42, openHat: 46, tomLow: 45, tomMid: 47, tomHigh: 50, crash: 49, ride: 51, perc: 56, shaker: 70 };
  var DRUM_PATTERN_ROWS = [
    ['drumpat-pop', '流行基本盤', '流行', { kick: 'x.......x.......', snare: '....x.......x...', hat: 'x.x.x.x.x.x.x.x.', openHat: '..............x.' }],
    ['drumpat-house', 'House 四四拍', 'House', { kick: 'x...x...x...x...', clap: '....x.......x...', hat: '..x...x...x...x.', openHat: '..x...x...x...x.' }],
    ['drumpat-techno', 'Techno 推進', 'Techno', { kick: 'x...x...x...x...', hat: '..x...x...x...x.', perc: 'x..x..x.x..x..x.', clap: '....x.......x...' }],
    ['drumpat-hiphop', '嘻哈 Boom Bap', '嘻哈', { kick: 'x......x..x.....', snare: '....x.......x...', hat: 'x.x.x.x.x.x.x.xx' }],
    ['drumpat-trap', 'Trap 碎拍', 'Trap', { kick: 'x......x....x...', snare: '........x.......', hat: 'xxxxxxxxxxxxxxxx', openHat: '..............x.' }],
    ['drumpat-rock', '搖滾基本盤', '搖滾', { kick: 'x.......x.x.....', snare: '....x.......x...', hat: 'x.x.x.x.x.x.x.x.', crash: 'x...............' }],
    ['drumpat-rock-drive', '搖滾推進盤', '搖滾', { kick: 'x...x...x...x...', snare: '....x.......x...', hat: 'xxxxxxxxxxxxxxxx', crash: 'x.......x.......' }],
    ['drumpat-jazz-ride', '爵士 Ride 盤', '爵士', { ride: 'x..x.x..x..x.x..', kick: 'x.......x.......', snare: '..o...o...o...o.', hat: '....x.......x...' }],
    ['drumpat-funk', 'Funk 切分盤', 'Funk', { kick: 'x..x..x...x.....', snare: '....x..o....x.o.', hat: 'x.xxx.xxx.xxx.xx' }],
    ['drumpat-dnb', 'DnB 兩步盤', 'DnB', { kick: 'x.........x.....', snare: '....x.......x...', hat: 'x.x.x.x.x.x.x.x.' }],
    ['drumpat-lofi', 'LoFi 慵懶盤', 'LoFi', { kick: 'x......x........', snare: '....x.......x...', hat: 'x..x..x.x..x..x.' }],
    ['drumpat-bossa', 'Bossa Nova 盤', 'Bossa Nova', { kick: 'x......x..x.....', perc: 'x..x..x..x..x...', hat: 'x.x.x.x.x.x.x.x.', snare: '..o...o...o...o.' }],
    ['drumpat-reggae', '雷鬼 One Drop 盤', '雷鬼', { kick: '........x.......', snare: '........x.......', hat: 'x.x.x.x.x.x.x.x.', perc: '..x...x...x...x.' }],
    ['drumpat-chiptune', '晶片遊戲盤', 'Chiptune', { kick: 'x...x...x...x...', snare: '....x.......x...', hat: 'xxxxxxxxxxxxxxxx' }],
    ['drumpat-ambient', '氛圍稀疏盤', '氛圍', { kick: 'x...............', perc: '......x.........', shaker: 'x...x...x...x...', openHat: '............x...' }],
    ['drumpat-half-time', '半拍重盤', '嘻哈', { kick: 'x.....x.........', snare: '........x.......', hat: 'x.x.x.x.x.x.x.x.' }],
    ['drumpat-latin', '拉丁 Clave 盤', '拉丁', { perc: 'x..x..x...x.x...', kick: 'x......x..x.....', hat: 'x.x.x.x.x.x.x.x.', tomMid: '....x.......x...' }],
    ['drumpat-fill-toms', '過門 Tom 盤', '通用', { tomHigh: 'x...x...x...x...', tomMid: '..x...x...x...x.', tomLow: '....x...x...xxxx', snare: 'x...x...x...xxxx' }]
  ];
  var DRUM_PATTERNS = DRUM_PATTERN_ROWS.map(function (row) {
    return { id: row[0], name: row[1], genre: row[2], steps: deepCopy(row[3]), stepsPerBar: 16 };
  });
  function getDrumPattern(id) {
    var found = null;
    DRUM_PATTERNS.forEach(function (p) { if (p.id === id) found = p; });
    return found ? deepCopy(found) : null;
  }
  function drumPatternNotes(patternId, bars, opts) {
    var pattern = getDrumPattern(patternId);
    if (!pattern) return [];
    var o = opts || {}, notes = [], barCount = Math.max(1, Math.round(bars || 1));
    var velocityScale = o.velocityScale == null ? 1 : o.velocityScale;
    for (var bar = 0; bar < barCount; bar++) {
      var isLast = bar === barCount - 1;
      for (var piece in pattern.steps) {
        var row = pattern.steps[piece];
        for (var step = 0; step < 16; step++) {
          var ch = row[step];
          if (ch === '.' || ch == null) continue;
          var vel = ch === 'X' ? 122 : (ch === 'o' ? 52 : 102);
          notes.push({
            id: nextId('n'), pitch: DRUM_PITCHES[piece] || 36,
            start: round(bar * 4 + step * 0.25, 4),
            length: piece === 'openHat' || piece === 'crash' ? 0.9 : 0.22,
            velocity: clamp(Math.round(vel * velocityScale), 1, 127)
          });
        }
      }
      if (o.fill && isLast && barCount > 1) {
        // Simple tom/snare fill over the last beat of the final bar.
        [50, 47, 45, 38].forEach(function (pitch, i) {
          notes.push({ id: nextId('n'), pitch: pitch, start: round(bar * 4 + 3 + i * 0.25, 4), length: 0.22, velocity: 96 + i * 6 });
        });
      }
      if (o.crashOnFirst && bar === 0) {
        notes.push({ id: nextId('n'), pitch: DRUM_PITCHES.crash, start: 0, length: 1.6, velocity: 108 });
      }
    }
    notes.sort(function (a, b) { return a.start - b.start || a.pitch - b.pitch; });
    return o.groove ? applyGroove(notes, o.groove, o.grooveStrength) : notes;
  }
  var SCALE_PRESETS = SCALE_DEFS.map(function (d) {
    return { id: d[0], name: d[1], intervals: d[2].slice(), description: d[3], noteCount: d[2].length };
  });

  // ------------------------------------------------------ project builders
  var TRACK_COLORS = ['#e74c3c', '#e67e22', '#f1c40f', '#2ecc71', '#1abc9c', '#3498db', '#9b59b6', '#e91e63', '#00bcd4', '#8bc34a'];
  function makeNote(pitch, start, length, velocity) {
    return { id: nextId('n'), pitch: clamp(Math.round(pitch), 0, 127), start: round(Math.max(0, start), 4), length: round(Math.max(0.05, length), 4), velocity: clamp(Math.round(velocity == null ? 100 : velocity), 1, 127) };
  }
  function makeClip(name, startBeat, lengthBeats, notes, opts) {
    var o = opts || {};
    return {
      id: nextId('clip'), name: name, startBeat: round(startBeat, 4), lengthBeats: round(lengthBeats, 4),
      notes: notes || [], loopCount: o.loopCount || 1, muted: !!o.muted, color: o.color || null
    };
  }
  function makeTrack(name, type, presetId, opts) {
    var o = opts || {};
    return {
      id: nextId('track'), name: name, type: type || 'midi',
      instrument: presetId ? instrumentForTrack(presetId) : { kind: 'subtractive', preset: null, params: defaultParams('subtractive') },
      clips: o.clips || [], volume: o.volume == null ? 0.8 : o.volume, pan: o.pan || 0,
      mute: !!o.mute, solo: !!o.solo, sends: o.sends || {},
      effects: o.effects ? normalizeChain(o.effects) : (o.effectPreset ? effectChainFor(o.effectPreset) : []),
      automation: o.automation || {}, color: o.color || TRACK_COLORS[Math.abs(name.length) % TRACK_COLORS.length],
      armed: !!o.armed
    };
  }
  function makeProject(name, opts) {
    var o = opts || {};
    return {
      app: 'kavalan-daw', version: 1, name: name,
      bpm: o.bpm || 120, tempoMap: o.tempoMap || [{ beat: 0, bpm: o.bpm || 120 }],
      timeSig: o.timeSig || [4, 4], swing: o.swing || 0,
      metronome: o.metronome || { enabled: false, accent: true },
      countInBars: o.countInBars == null ? 1 : o.countInBars,
      tracks: o.tracks || [], buses: o.buses || [
        { id: 'bus-reverb', name: '殘響匯流排', volume: 0.7, pan: 0, effects: [fx('reverb', { roomType: 'hall', decay: 2.6, mix: 0.9 })] },
        { id: 'bus-delay', name: '延遲匯流排', volume: 0.6, pan: 0, effects: [fx('delay', { time: 0.375, feedback: 0.4, mix: 0.9, pingPong: 0.6 })] }
      ],
      markers: o.markers || [], loop: o.loop || { start: 0, end: 16, enabled: false },
      master: o.master || { volume: 0.85, pan: 0, effects: effectChainFor('fx-master-pop') }
    };
  }
  function automationCurve(param, points) {
    var out = {};
    out[param] = points.map(function (p) { return { beat: p[0], value: round(clamp01(p[1]), 3), curve: p[2] || 'linear' }; });
    return out;
  }
  function mergeAutomation() {
    var out = {};
    for (var i = 0; i < arguments.length; i++) {
      var src = arguments[i] || {};
      for (var k in src) out[k] = (out[k] || []).concat(src[k]);
    }
    for (var key in out) out[key].sort(function (a, b) { return a.beat - b.beat; });
    return out;
  }
  // Chord pad / stab clip: one chord per bar (or per `beatsPerChord`).
  function chordClipNotes(chords, opts) {
    var o = opts || {}, beatsPerChord = o.beatsPerChord || 4, notes = [];
    var style = o.style || 'pad'; // pad | stab | pulse | broken
    chords.forEach(function (ch, i) {
      var start = i * beatsPerChord;
      var voicing = o.voiceLead ? ch.notes : chordNotes(ch.root + (o.octave || 0) * 12, ch.quality, o.inversion || 0, o.openVoicing);
      if (style === 'pad') {
        voicing.forEach(function (p) { notes.push(makeNote(p, start, beatsPerChord * 0.98, o.velocity || 72)); });
      } else if (style === 'stab') {
        (o.hits || [0, 1.5, 2.5]).forEach(function (hit) {
          voicing.forEach(function (p) { notes.push(makeNote(p, start + hit, 0.42, (o.velocity || 96) - hit * 4)); });
        });
      } else if (style === 'pulse') {
        for (var s = 0; s < beatsPerChord * 2; s++) {
          voicing.forEach(function (p) { notes.push(makeNote(p, start + s * 0.5, 0.44, (o.velocity || 80) + (s % 2 ? -10 : 8))); });
        }
      } else if (style === 'broken') {
        var seq = voicing.concat(voicing.slice().reverse());
        for (var b = 0; b < beatsPerChord * 2; b++) {
          notes.push(makeNote(seq[b % seq.length] + (b >= seq.length ? 12 : 0), start + b * 0.5, 0.9, o.velocity || 78));
        }
      }
    });
    return notes;
  }
  function bassClipNotes(chords, opts) {
    var o = opts || {}, beatsPerChord = o.beatsPerChord || 4, notes = [], style = o.style || 'root';
    chords.forEach(function (ch, i) {
      var start = i * beatsPerChord;
      var root = ch.root - 24 + (o.octave || 0) * 12;
      var fifth = root + 7, octave = root + 12;
      var third = root + (ch.minor ? 3 : 4);
      if (style === 'root') {
        notes.push(makeNote(root, start, beatsPerChord * 0.92, 104));
      } else if (style === 'octave') {
        for (var s = 0; s < beatsPerChord * 2; s++) notes.push(makeNote(s % 2 ? octave : root, start + s * 0.5, 0.44, s % 2 ? 88 : 108));
      } else if (style === 'driving') {
        for (var d = 0; d < beatsPerChord * 4; d++) notes.push(makeNote(root, start + d * 0.25, 0.22, d % 4 === 0 ? 112 : 92));
      } else if (style === 'walking') {
        var next = chords[(i + 1) % chords.length];
        var approach = (next.root - 24) - 1;
        var line = [root, third, fifth, approach];
        for (var w = 0; w < beatsPerChord; w++) notes.push(makeNote(line[w % 4], start + w, 0.92, 96 + (w === 0 ? 10 : 0)));
      } else if (style === 'syncopated') {
        [[0, root, 0.9], [1.5, root, 0.4], [2, octave, 0.4], [3, fifth, 0.4], [3.5, root, 0.4]].forEach(function (hit) {
          notes.push(makeNote(hit[1], start + hit[0], hit[2], 102));
        });
      } else if (style === 'sparse') {
        notes.push(makeNote(root, start, 1.8, 110));
        notes.push(makeNote(fifth, start + 2.5, 1.2, 92));
      } else if (style === 'power') {
        for (var p = 0; p < beatsPerChord * 2; p++) {
          notes.push(makeNote(root, start + p * 0.5, 0.46, 112));
          notes.push(makeNote(fifth, start + p * 0.5, 0.46, 100));
        }
      }
    });
    return notes;
  }
  function arpClipNotes(chords, opts) {
    var o = opts || {}, beatsPerChord = o.beatsPerChord || 4, notes = [];
    var pattern = o.pattern || 'up', step = o.step || 0.25, rng = makeRng(o.seed || 42);
    chords.forEach(function (ch, i) {
      var start = i * beatsPerChord;
      var base = chordNotes(ch.root + (o.octave == null ? 12 : o.octave * 12), ch.quality);
      var pool = base.concat(base.map(function (n) { return n + 12; }));
      var seq;
      if (pattern === 'up') seq = pool;
      else if (pattern === 'down') seq = pool.slice().reverse();
      else if (pattern === 'updown') seq = pool.concat(pool.slice(1, -1).reverse());
      else if (pattern === 'random') seq = shuffleSeeded(pool, (o.seed || 42) + i * 97);
      else if (pattern === 'octave-hop') seq = base.reduce(function (acc, n) { return acc.concat([n, n + 12]); }, []);
      else seq = pool;
      var count = Math.round(beatsPerChord / step);
      for (var s = 0; s < count; s++) {
        if (o.density != null && rng() > o.density) continue;
        var vel = (o.velocity || 84) + (s % 4 === 0 ? 14 : (s % 2 ? -8 : 0));
        notes.push(makeNote(seq[s % seq.length], start + s * step, step * (o.legato || 0.9), vel));
      }
    });
    return notes;
  }
  // Melody from scale degrees. `phrase` = [[degree, beats], ...]; degree 0 = rest.
  function melodyNotes(phrase, rootMidi, scaleId, opts) {
    var o = opts || {}, notes = [], cursor = o.startBeat || 0;
    var repeats = o.repeats || 1;
    for (var r = 0; r < repeats; r++) {
      var transpose = (o.transposePerRepeat || [])[r] || 0;
      phrase.forEach(function (item) {
        var degree = item[0], beats = item[1];
        if (degree !== 0) {
          var pitch = scaleDegreeToMidi(rootMidi + transpose, scaleId, degree) + (o.octave || 0) * 12;
          notes.push(makeNote(pitch, cursor, beats * (o.legato || 0.92), (o.velocity || 102) + (beats >= 1 ? 6 : 0)));
        }
        cursor += beats;
      });
    }
    return notes;
  }
  function counterMelodyNotes(chords, rootMidi, scaleId, opts) {
    // Gentle answering line: chord tones on off-beats, snapped into the scale.
    var o = opts || {}, notes = [], rng = makeRng(o.seed || 7);
    chords.forEach(function (ch, i) {
      var start = i * (o.beatsPerChord || 4);
      [1, 2.5, 3.5].forEach(function (offset, j) {
        var tone = ch.notes[Math.floor(rng() * ch.notes.length)] + 12;
        tone = nearestScaleNote(tone, rootMidi, scaleId);
        notes.push(makeNote(tone, start + offset, j === 2 ? 0.45 : 0.8, 78));
      });
    });
    return notes;
  }
  function strumNotes(chords, opts) {
    var o = opts || {}, notes = [], beatsPerChord = o.beatsPerChord || 4;
    chords.forEach(function (ch, i) {
      var start = i * beatsPerChord;
      var voicing = chordNotes(ch.root, ch.quality);
      for (var beat = 0; beat < beatsPerChord; beat++) {
        var down = beat % 2 === 0;
        var order = down ? voicing : voicing.slice().reverse();
        order.forEach(function (p, idx) {
          notes.push(makeNote(p, start + beat + idx * 0.03, 0.85, (down ? 92 : 78) - idx * 3));
        });
      }
    });
    return notes;
  }
  function countProjectNotes(project) {
    var total = 0;
    (project.tracks || []).forEach(function (t) {
      (t.clips || []).forEach(function (c) { total += (c.notes || []).length * (c.loopCount || 1); });
    });
    return total;
  }
  function projectLengthBeats(project) {
    var end = 0;
    (project.tracks || []).forEach(function (t) {
      (t.clips || []).forEach(function (c) { end = Math.max(end, c.startBeat + c.lengthBeats * (c.loopCount || 1)); });
    });
    return end;
  }
  function projectStats(project) {
    var notes = 0, clips = 0, pitches = [];
    (project.tracks || []).forEach(function (t) {
      clips += (t.clips || []).length;
      (t.clips || []).forEach(function (c) {
        (c.notes || []).forEach(function (n) { notes++; pitches.push(n.pitch); });
      });
    });
    var beats = projectLengthBeats(project);
    return {
      name: project.name, bpm: project.bpm, tracks: (project.tracks || []).length,
      clips: clips, notes: notes, lengthBeats: beats,
      lengthBars: beats / ((project.timeSig || [4, 4])[0] || 4),
      durationSec: round(beats * 60 / (project.bpm || 120), 2),
      pitchRange: pitches.length ? [Math.min.apply(null, pitches), Math.max.apply(null, pitches)] : null,
      markers: (project.markers || []).length
    };
  }
  function validateProject(project) {
    var errors = [], warnings = [];
    if (!isObj(project)) return { ok: false, errors: ['專案不是物件'], warnings: warnings };
    if (project.app !== 'kavalan-daw') warnings.push('app 欄位不是 kavalan-daw');
    if (!(project.bpm >= 20 && project.bpm <= 300)) errors.push('bpm 超出 20–300');
    if (!Array.isArray(project.tracks)) errors.push('tracks 不是陣列');
    var ids = {};
    (project.tracks || []).forEach(function (t, ti) {
      if (!t.id || ids[t.id]) errors.push('第 ' + ti + ' 軌 id 缺失或重複');
      ids[t.id] = true;
      if (['midi', 'drum', 'audio'].indexOf(t.type) < 0) warnings.push('軌道「' + t.name + '」type 不明：' + t.type);
      if (t.instrument && KINDS.indexOf(t.instrument.kind) < 0) warnings.push('軌道「' + t.name + '」instrument.kind 不明');
      (t.clips || []).forEach(function (c) {
        if (c.lengthBeats <= 0) errors.push('片段「' + c.name + '」長度不為正');
        (c.notes || []).forEach(function (n) {
          if (n.pitch < 0 || n.pitch > 127) errors.push('音高超出 MIDI 範圍：' + n.pitch);
          if (n.start < 0 || n.length <= 0) errors.push('音符時間不合法');
          if (n.velocity < 1 || n.velocity > 127) warnings.push('力度超出 1–127');
        });
      });
      (t.effects || []).forEach(function (e) {
        if (EFFECT_TYPES.indexOf(e.type) < 0) warnings.push('效果類型不明：' + e.type);
      });
    });
    try { JSON.stringify(project); } catch (e) { errors.push('專案無法 JSON 序列化'); }
    return { ok: errors.length === 0, errors: errors, warnings: warnings };
  }
  function transposeProject(project, semitones) {
    var copy = deepCopy(project);
    copy.tracks.forEach(function (t) {
      if (t.type === 'drum') return; // drum pitches are piece ids, not notes
      t.clips.forEach(function (c) { c.notes = transposeNotes(c.notes, semitones); });
    });
    copy.name = copy.name + '（移調 ' + (semitones > 0 ? '+' : '') + semitones + '）';
    return copy;
  }

  // ------------------------------------------------------------ demo songs
  // All melodies below are original phrases written for this preset library.
  var SECTION_PLAN = [
    { name: '前奏', drums: 0.65, lead: false, arp: true, extra: false, bass: true },
    { name: '主歌', drums: 0.9, lead: true, arp: false, extra: false, bass: true },
    { name: '副歌', drums: 1, lead: true, arp: true, extra: true, bass: true },
    { name: '尾奏', drums: 0.55, lead: true, arp: true, extra: false, bass: true }
  ];
  function sectionChords(cfg, sectionIndex) {
    var prog = getProgression(cfg.progression) || { tokens: cfg.tokens || ['I', 'vi', 'IV', 'V'], scale: cfg.scale };
    var tokens = [];
    for (var i = 0; i < 4; i++) tokens.push(prog.tokens[(sectionIndex * 4 + i) % prog.tokens.length]);
    var chords = progressionChords(tokens, cfg.keyRoot, cfg.chordScale || prog.scale);
    return voiceLead(chords, cfg.padCenter || 62);
  }
  function buildDemoSong(cfg) {
    resetIds();
    var sectionBeats = 16, totalBeats = sectionBeats * SECTION_PLAN.length;
    var tracks = {};
    function addTrack(key, name, type, presetId, opts) {
      tracks[key] = makeTrack(name, type, presetId, opts);
      return tracks[key];
    }
    if (cfg.drumPattern) {
      addTrack('drums', '鼓組', 'drum', cfg.drumPreset, {
        volume: 0.88, color: '#e74c3c', effectPreset: cfg.drumFx || 'fx-drum-bus-punch', sends: { reverb: 0.12 }
      });
    }
    addTrack('bass', '貝斯', 'midi', cfg.bassPreset, {
      volume: 0.84, color: '#e67e22', effectPreset: cfg.bassFx || 'fx-bass-tight'
    });
    addTrack('pad', cfg.padName || '和弦 Pad', 'midi', cfg.padPreset, {
      volume: 0.68, color: '#3498db', effectPreset: cfg.padFx || 'fx-pad-wide', sends: { reverb: 0.35 },
      automation: automationCurve('filterCutoff', [[0, 0.35], [16, 0.55], [32, 0.85], [48, 0.6], [64, 0.4]])
    });
    addTrack('lead', cfg.leadName || '主旋律', 'midi', cfg.leadPreset, {
      volume: 0.82, color: '#f1c40f', effectPreset: cfg.leadFx || 'fx-lead-delay', sends: { delay: 0.25, reverb: 0.2 },
      automation: automationCurve('volume', [[0, 0.7], [16, 0.82], [32, 0.92], [48, 0.78], [64, 0.65]])
    });
    if (cfg.arpPreset) {
      addTrack('arp', cfg.arpName || '琶音', 'midi', cfg.arpPreset, {
        volume: 0.62, pan: 0.18, color: '#2ecc71', effectPreset: cfg.arpFx || 'fx-keys-dreamy', sends: { delay: 0.3 }
      });
    }
    if (cfg.extraPreset) {
      addTrack('extra', cfg.extraName || '副旋律', 'midi', cfg.extraPreset, {
        volume: 0.66, pan: -0.2, color: '#9b59b6', effectPreset: cfg.extraFx || 'fx-strings-hall', sends: { reverb: 0.3 }
      });
    }
    var markers = [];
    SECTION_PLAN.forEach(function (section, si) {
      var startBeat = si * sectionBeats;
      var chords = sectionChords(cfg, si);
      markers.push({ id: nextId('marker'), name: section.name, beat: startBeat, color: TRACK_COLORS[si % TRACK_COLORS.length] });
      if (tracks.drums) {
        var drumNotes = drumPatternNotes(cfg.drumPattern, 4, {
          velocityScale: section.drums, fill: si === 2, crashOnFirst: si === 2,
          groove: cfg.groove, grooveStrength: cfg.grooveStrength == null ? 0.7 : cfg.grooveStrength
        });
        tracks.drums.clips.push(makeClip('鼓組 · ' + section.name, startBeat, sectionBeats, drumNotes, { color: '#e74c3c' }));
      }
      if (section.bass) {
        var bassNotes = bassClipNotes(chords, { style: cfg.bassStyle || 'root', octave: cfg.bassOctave || 0 });
        if (cfg.groove) bassNotes = applyGroove(bassNotes, cfg.groove, 0.5);
        tracks.bass.clips.push(makeClip('貝斯 · ' + section.name, startBeat, sectionBeats, bassNotes, { color: '#e67e22' }));
      }
      var padNotes = chordClipNotes(chords, {
        style: cfg.padStyle || 'pad', voiceLead: true, velocity: cfg.padVelocity || 70,
        hits: cfg.padHits, openVoicing: cfg.openVoicing
      });
      tracks.pad.clips.push(makeClip((cfg.padName || '和弦') + ' · ' + section.name, startBeat, sectionBeats, padNotes, { color: '#3498db' }));
      if (section.lead) {
        var phrase = si === 2 && cfg.chorusMelody ? cfg.chorusMelody : cfg.melody;
        var phraseBeats = phrase.reduce(function (s, item) { return s + item[1]; }, 0);
        var repeats = Math.max(1, Math.round(sectionBeats / phraseBeats));
        var leadNotes = melodyNotes(phrase, cfg.keyRoot + 12, cfg.scale, {
          repeats: repeats, velocity: si === 2 ? 112 : 102, legato: cfg.leadLegato || 0.92,
          transposePerRepeat: si === 2 ? [0, 0, 12, 0] : [0, 0, 0, 0]
        });
        if (cfg.humanize) leadNotes = humanizeNotes(leadNotes, cfg.humanize, (cfg.seed || 1) + si);
        tracks.lead.clips.push(makeClip('主旋律 · ' + section.name, startBeat, sectionBeats, leadNotes, { color: '#f1c40f' }));
      }
      if (tracks.arp && section.arp) {
        var arpNotes = arpClipNotes(chords, {
          pattern: cfg.arpPattern || 'updown', step: cfg.arpStep || 0.25,
          seed: (cfg.seed || 42) + si * 13, density: cfg.arpDensity, velocity: cfg.arpVelocity || 80
        });
        tracks.arp.clips.push(makeClip('琶音 · ' + section.name, startBeat, sectionBeats, arpNotes, { color: '#2ecc71' }));
      }
      if (tracks.extra && section.extra) {
        var extraNotes;
        if (cfg.extraStyle === 'strum') extraNotes = strumNotes(chords, {});
        else if (cfg.extraStyle === 'stab') extraNotes = chordClipNotes(chords, { style: 'stab', voiceLead: true, velocity: 94 });
        else extraNotes = counterMelodyNotes(chords, cfg.keyRoot + 12, cfg.scale, { seed: (cfg.seed || 7) + si });
        tracks.extra.clips.push(makeClip((cfg.extraName || '副旋律') + ' · ' + section.name, startBeat, sectionBeats, extraNotes, { color: '#9b59b6' }));
      }
    });
    var trackList = Object.keys(tracks).map(function (k) { return tracks[k]; });
    var project = makeProject(cfg.name, {
      bpm: cfg.bpm, swing: cfg.swing || 0, tracks: trackList, markers: markers,
      loop: { start: 32, end: 48, enabled: true },
      master: { volume: 0.85, pan: 0, effects: effectChainFor(cfg.masterFx || 'fx-master-pop') },
      metronome: { enabled: false, accent: true }, countInBars: cfg.countInBars == null ? 1 : cfg.countInBars
    });
    project.genre = cfg.genre;
    project.description = cfg.description;
    project.keyRoot = cfg.keyRoot;
    project.scale = cfg.scale;
    return project;
  }
  var DEMO_CONFIGS = [
    {
      id: 'demo-pop', name: '示範 · 夏日流行 Pop', genre: '流行 Pop', bpm: 116, keyRoot: 60, scale: 'major',
      progression: 'prog-pop-1564', drumPattern: 'drumpat-pop', drumPreset: 'drums-house', groove: 'groove-straight',
      bassPreset: 'bass-soft-round', bassStyle: 'octave', padPreset: 'pad-warm-analog', padStyle: 'pulse', padVelocity: 66,
      leadPreset: 'lead-saw-classic', arpPreset: 'keys-fm-epiano', arpPattern: 'updown', arpDensity: 0.85,
      extraPreset: 'str-ensemble-warm', extraName: '弦樂副旋律', masterFx: 'fx-master-pop', seed: 11,
      melody: [[5, 1], [5, 0.5], [6, 0.5], [8, 1.5], [6, 0.5], [5, 1], [3, 1], [2, 1], [3, 2], [0, 1], [5, 1], [6, 1], [8, 2], [6, 1], [5, 1]],
      chorusMelody: [[8, 1], [8, 0.5], [10, 0.5], [12, 1.5], [10, 0.5], [8, 1], [6, 1], [5, 1], [6, 2], [0, 1], [8, 1], [10, 1], [8, 2], [6, 1], [5, 1]],
      description: '明亮流行編曲：八分貝斯、脈衝和弦、鋸齒主音與弦樂副旋律（原創旋律）'
    },
    {
      id: 'demo-lofi', name: '示範 · 雨天 LoFi', genre: 'LoFi', bpm: 76, keyRoot: 57, scale: 'natural-minor', chordScale: 'natural-minor',
      progression: 'prog-lofi-minor', drumPattern: 'drumpat-lofi', drumPreset: 'drums-lofi', drumFx: 'fx-drum-lofi',
      groove: 'groove-lofi-drag', swing: 0.3, bassPreset: 'bass-fm-woody', bassStyle: 'sparse', bassFx: 'fx-bass-tight',
      padPreset: 'keys-lofi-piano', padName: 'LoFi 鋼琴和弦', padStyle: 'broken', padVelocity: 74, padFx: 'fx-keys-lofi',
      leadPreset: 'lead-sine-pure', leadFx: 'fx-keys-lofi', arpPreset: 'samp-vinyl-dust', arpName: '黑膠紋理琶音',
      arpPattern: 'random', arpStep: 0.5, arpDensity: 0.55, masterFx: 'fx-master-lofi', seed: 23, humanize: 0.018,
      melody: [[5, 1.5], [0, 0.5], [4, 1], [3, 2], [0, 1], [3, 1], [4, 1], [5, 2.5], [0, 0.5], [7, 1], [5, 1], [4, 2]],
      description: '慵懶拖拍、九和弦、黑膠質感與柔和正弦主音（原創旋律）'
    },
    {
      id: 'demo-edm', name: '示範 · 夜店 EDM / House', genre: 'EDM/House', bpm: 126, keyRoot: 57, scale: 'natural-minor', chordScale: 'natural-minor',
      progression: 'prog-house-minor', drumPattern: 'drumpat-house', drumPreset: 'drums-house', groove: 'groove-house-drive',
      bassPreset: 'bass-sub-deep', bassStyle: 'driving', padPreset: 'pad-string-machine', padStyle: 'stab', padVelocity: 88,
      padHits: [0.5, 1.5, 2.5, 3.5], leadPreset: 'lead-supersaw', leadFx: 'fx-lead-aggressive',
      arpPreset: 'lead-pulse-narrow', arpPattern: 'up', arpStep: 0.25, extraPreset: 'brass-synth-stab',
      extraName: '合成銅管短擊', extraStyle: 'stab', masterFx: 'fx-master-edm', seed: 37,
      melody: [[8, 0.5], [8, 0.5], [7, 0.5], [5, 0.5], [8, 1], [10, 1], [8, 0.5], [7, 0.5], [5, 0.5], [4, 0.5], [5, 2], [0, 2], [8, 0.5], [10, 0.5], [12, 1], [10, 2]],
      description: '四四拍大鼓、驅動次低音、反拍和弦短擊與超級鋸齒主音（原創旋律）'
    },
    {
      id: 'demo-rock', name: '示範 · 車庫搖滾 Rock', genre: '搖滾 Rock', bpm: 142, keyRoot: 52, scale: 'minor-pentatonic', chordScale: 'natural-minor',
      progression: 'prog-rock-minor', drumPattern: 'drumpat-rock-drive', drumPreset: 'drums-rock', drumFx: 'fx-drum-room',
      groove: 'groove-rock-straight8', bassPreset: 'bass-pluck-finger', bassStyle: 'power', bassFx: 'fx-bass-dirty',
      padPreset: 'str-guitar-acoustic', padName: '節奏吉他', padStyle: 'pulse', padVelocity: 84, padFx: 'fx-guitar-crunch',
      leadPreset: 'lead-pluck-guitar', leadName: '電吉他主音', leadFx: 'fx-guitar-crunch',
      extraPreset: 'brass-section', extraName: '銅管副旋律', masterFx: 'fx-master-pop', seed: 41,
      melody: [[8, 0.5], [6, 0.5], [5, 0.5], [3, 0.5], [5, 1], [0, 1], [8, 0.5], [10, 0.5], [8, 1], [6, 1], [5, 1.5], [3, 0.5], [5, 2], [0, 2]],
      description: '強力和弦貝斯、推進鼓組與電吉他主音（原創旋律）'
    },
    {
      id: 'demo-jazz', name: '示範 · 深夜爵士 Jazz', genre: '爵士 Jazz', bpm: 132, keyRoot: 58, scale: 'major',
      progression: 'prog-jazz-1625', drumPattern: 'drumpat-jazz-ride', drumPreset: 'drums-jazz', drumFx: 'fx-drum-room',
      groove: 'groove-swing-jazz', swing: 0.42, bassPreset: 'bass-modal-upright', bassStyle: 'walking',
      padPreset: 'keys-rhodes-bark', padName: '電鋼琴和弦', padStyle: 'stab', padHits: [0, 2.5], padVelocity: 76,
      padFx: 'fx-piano-concert', leadPreset: 'brass-muted', leadName: '弱音小號', leadFx: 'fx-lead-delay',
      extraPreset: 'bell-vibraphone', extraName: '顫音琴副旋律', masterFx: 'fx-master-classical', seed: 53, humanize: 0.012,
      melody: [[5, 0.5], [6, 0.5], [8, 1], [7, 0.5], [6, 0.5], [5, 1], [3, 0.5], [4, 0.5], [5, 1.5], [0, 0.5], [10, 0.5], [8, 0.5], [6, 1], [5, 2], [0, 2]],
      description: '搖擺 Ride、Walking Bass、電鋼琴 Comping 與弱音小號（原創旋律）'
    },
    {
      id: 'demo-classical', name: '示範 · 鋼琴獨奏 Classical', genre: '古典/鋼琴 Classical', bpm: 92, keyRoot: 60, scale: 'major',
      progression: 'prog-canon', drumPattern: null, bassPreset: 'keys-grand-piano', bassStyle: 'root', bassOctave: 1,
      bassFx: 'fx-piano-concert', padPreset: 'keys-grand-piano', padName: '鋼琴分解和弦', padStyle: 'broken',
      padVelocity: 72, padFx: 'fx-piano-concert', leadPreset: 'keys-grand-piano', leadName: '鋼琴主旋律',
      leadFx: 'fx-piano-concert', arpPreset: 'keys-celesta', arpName: '鋼片琴琶音', arpPattern: 'updown', arpStep: 0.5,
      arpDensity: 0.7, extraPreset: 'str-ensemble-warm', extraName: '弦樂副旋律', extraFx: 'fx-strings-hall',
      masterFx: 'fx-master-classical', seed: 67, countInBars: 0,
      melody: [[8, 1], [7, 1], [6, 1], [5, 1], [6, 1], [5, 1], [4, 1], [3, 1], [4, 1], [3, 1], [2, 1], [3, 1], [5, 2], [0, 2]],
      description: '無鼓組的鋼琴編曲：分解和弦、低音與歌唱性主旋律（原創旋律）'
    },
    {
      id: 'demo-hiphop', name: '示範 · 街頭嘻哈 HipHop', genre: '嘻哈 HipHop', bpm: 90, keyRoot: 55, scale: 'natural-minor', chordScale: 'natural-minor',
      progression: 'prog-hiphop-minor', drumPattern: 'drumpat-hiphop', drumPreset: 'drums-boombap',
      groove: 'groove-hiphop-bounce', swing: 0.18, bassPreset: 'bass-sub-deep', bassStyle: 'syncopated',
      padPreset: 'samp-piano-chop', padName: '鋼琴切片和弦', padStyle: 'stab', padHits: [0, 1.5, 3], padVelocity: 82,
      padFx: 'fx-keys-lofi', leadPreset: 'lead-fm-glass', leadName: '玻璃鈴主音', leadFx: 'fx-lead-delay',
      extraPreset: 'brass-synth-stab', extraName: '短擊副旋律', extraStyle: 'stab', masterFx: 'fx-master-pop', seed: 71,
      melody: [[8, 0.5], [0, 0.5], [8, 0.5], [7, 0.5], [5, 1], [0, 1], [5, 0.5], [4, 0.5], [3, 1], [0, 1], [8, 0.5], [10, 0.5], [8, 1], [7, 2], [0, 2]],
      description: 'Boom Bap 鼓組、切分次低音與鋼琴切片（原創旋律）'
    },
    {
      id: 'demo-ambient', name: '示範 · 星空氛圍 Ambient', genre: '氛圍 Ambient', bpm: 64, keyRoot: 62, scale: 'lydian', chordScale: 'lydian',
      progression: 'prog-ambient-lydian', drumPattern: 'drumpat-ambient', drumPreset: 'drums-ambient-perc',
      drumFx: 'fx-infinite-ambient', groove: 'groove-human', bassPreset: 'bass-soft-round', bassStyle: 'sparse',
      padPreset: 'pad-bright-shimmer', padStyle: 'pad', padVelocity: 58, padFx: 'fx-infinite-ambient', openVoicing: true,
      leadPreset: 'lead-theremin', leadName: '漂浮主音', leadFx: 'fx-infinite-ambient', leadLegato: 0.98,
      arpPreset: 'bell-additive-chime', arpName: '風鈴琶音', arpPattern: 'random', arpStep: 0.5, arpDensity: 0.42,
      arpVelocity: 62, extraPreset: 'pad-noise-ocean', extraName: '海洋紋理', extraStyle: 'stab', extraFx: 'fx-infinite-ambient',
      masterFx: 'fx-master-classical', seed: 83,
      melody: [[8, 3], [0, 1], [10, 3], [0, 1], [12, 4], [10, 2], [8, 2]],
      description: '利地安漂浮和弦、稀疏打擊與長音主旋律（原創旋律）'
    },
    {
      id: 'demo-folk-tw', name: '示範 · 山海民謠風（原創）', genre: '台灣民謠風 Folk', bpm: 104, keyRoot: 62, scale: 'gong', chordScale: 'major',
      progression: 'prog-folk-pentatonic', drumPattern: 'drumpat-pop', drumPreset: 'drums-lofi', drumFx: 'fx-drum-room',
      groove: 'groove-swing-light', swing: 0.1, bassPreset: 'bass-pluck-finger', bassStyle: 'syncopated',
      padPreset: 'str-guitar-acoustic', padName: '木吉他刷弦', padStyle: 'pulse', padVelocity: 76, padFx: 'fx-guitar-clean-chorus',
      leadPreset: 'lead-modal-erhu-ish', leadName: '弓弦主旋律', leadFx: 'fx-lead-delay',
      arpPreset: 'str-koto-ish', arpName: '箏類琶音', arpPattern: 'updown', arpStep: 0.5, arpDensity: 0.8,
      extraPreset: 'samp-flute-phrase', extraName: '長笛副旋律', masterFx: 'fx-master-pop', seed: 97,
      melody: [[5, 1], [6, 1], [8, 1.5], [6, 0.5], [5, 1], [3, 1], [5, 1], [2, 1], [3, 2], [0, 1], [5, 1], [6, 1], [8, 2], [6, 1], [5, 1]],
      description: '五聲宮調式原創旋律、木吉他刷弦與弓弦主音，山海意象（非傳統曲目改編）'
    },
    {
      id: 'demo-chiptune', name: '示範 · 8-bit 冒險 Chiptune', genre: '8-bit Chiptune', bpm: 156, keyRoot: 60, scale: 'major',
      progression: 'prog-chiptune-hero', drumPattern: 'drumpat-chiptune', drumPreset: 'drums-chip',
      drumFx: 'fx-bitcrush-chiptune', groove: 'groove-straight', bassPreset: 'bass-square-chip', bassStyle: 'octave',
      bassFx: 'fx-bitcrush-chiptune', padPreset: 'lead-square-chiptune', padName: '方波和弦', padStyle: 'pulse',
      padVelocity: 70, padFx: 'fx-bitcrush-chiptune', leadPreset: 'lead-square-chiptune', leadName: '方波主旋律',
      leadFx: 'fx-bitcrush-chiptune', arpPreset: 'lead-pulse-narrow', arpName: '高速琶音', arpPattern: 'up',
      arpStep: 0.25, arpVelocity: 76, extraPreset: 'fx-coin', extraName: '金幣音效副旋律', masterFx: 'fx-master-pop', seed: 103,
      melody: [[8, 0.5], [10, 0.5], [12, 0.5], [10, 0.5], [8, 0.5], [6, 0.5], [8, 1], [5, 0.5], [6, 0.5], [8, 1], [10, 1], [12, 1.5], [10, 0.5], [8, 2], [0, 1]],
      description: '方波主音、高速琶音與晶片鼓組的冒險感編曲（原創旋律）'
    }
  ];
  var DEMO_SONGS = DEMO_CONFIGS.map(function (cfg) {
    return {
      id: cfg.id, name: cfg.name, genre: cfg.genre, bpm: cfg.bpm, scale: cfg.scale,
      keyRoot: cfg.keyRoot, keyName: midiToName(cfg.keyRoot), description: cfg.description
    };
  });
  var demoConfigById = {};
  DEMO_CONFIGS.forEach(function (cfg) { demoConfigById[cfg.id] = cfg; });
  function getDemoSong(id) {
    var cfg = demoConfigById[id];
    return cfg ? deepCopy(buildDemoSong(cfg)) : null;
  }
  function demoSongs() {
    return DEMO_CONFIGS.map(function (cfg) { return deepCopy(buildDemoSong(cfg)); });
  }

  // -------------------------------------------------------------- templates
  function templateTrack(name, type, presetId, opts, starterNotes) {
    var track = makeTrack(name, type, presetId, opts || {});
    if (starterNotes && starterNotes.length) {
      track.clips.push(makeClip(name + ' · 起始片段', 0, 16, starterNotes, { color: track.color }));
    }
    return track;
  }
  function starterChords(progressionId, keyRoot, scale) {
    return realizeProgression(progressionId, keyRoot, { voiceLead: true, center: 62 });
  }
  var TEMPLATE_BUILDERS = {
    'tpl-blank': function () {
      resetIds();
      return makeProject('空白專案', { bpm: 120, tracks: [], markers: [{ id: nextId('marker'), name: '開始', beat: 0, color: '#3498db' }] });
    },
    'tpl-band': function () {
      resetIds();
      var chords = starterChords('prog-pop-1645', 60, 'major');
      return makeProject('四軌樂團模板', {
        bpm: 118,
        tracks: [
          templateTrack('鼓組', 'drum', 'drums-rock', { effectPreset: 'fx-drum-bus-punch', color: '#e74c3c' }, drumPatternNotes('drumpat-rock', 4, { fill: true })),
          templateTrack('貝斯', 'midi', 'bass-pluck-finger', { effectPreset: 'fx-bass-tight', color: '#e67e22' }, bassClipNotes(chords, { style: 'syncopated' })),
          templateTrack('節奏吉他', 'midi', 'str-guitar-acoustic', { effectPreset: 'fx-guitar-crunch', pan: -0.3, color: '#2ecc71' }, strumNotes(chords, {})),
          templateTrack('主旋律', 'midi', 'lead-pluck-guitar', { effectPreset: 'fx-lead-delay', color: '#f1c40f' },
            melodyNotes([[5, 1], [6, 1], [8, 2], [6, 1], [5, 1], [3, 2], [5, 2], [0, 2], [8, 1], [6, 1], [5, 2]], 72, 'major', {}))
        ],
        markers: [{ id: nextId('marker'), name: '主歌', beat: 0, color: '#2ecc71' }, { id: nextId('marker'), name: '副歌', beat: 16, color: '#e74c3c' }],
        loop: { start: 0, end: 16, enabled: true }
      });
    },
    'tpl-edm': function () {
      resetIds();
      var chords = starterChords('prog-house-minor', 57, 'natural-minor');
      return makeProject('電子舞曲模板', {
        bpm: 126,
        tracks: [
          templateTrack('鼓組', 'drum', 'drums-house', { effectPreset: 'fx-drum-bus-punch', color: '#e74c3c' }, drumPatternNotes('drumpat-house', 4, {})),
          templateTrack('次低音', 'midi', 'bass-sub-deep', { effectPreset: 'fx-bass-sub-clean', color: '#e67e22' }, bassClipNotes(chords, { style: 'driving' })),
          templateTrack('和弦短擊', 'midi', 'pad-string-machine', { effectPreset: 'fx-pad-wide', color: '#3498db' },
            chordClipNotes(chords, { style: 'stab', voiceLead: true, hits: [0.5, 1.5, 2.5, 3.5] })),
          templateTrack('主音', 'midi', 'lead-supersaw', { effectPreset: 'fx-lead-aggressive', color: '#f1c40f' },
            melodyNotes([[8, 0.5], [8, 0.5], [7, 0.5], [5, 0.5], [8, 2], [10, 1], [8, 1], [7, 2], [5, 2], [0, 4]], 69, 'natural-minor', {})),
          templateTrack('琶音', 'midi', 'lead-pulse-narrow', { effectPreset: 'fx-keys-dreamy', pan: 0.2, color: '#2ecc71' },
            arpClipNotes(chords, { pattern: 'up', step: 0.25 }))
        ],
        markers: [{ id: nextId('marker'), name: 'Build', beat: 0, color: '#f1c40f' }, { id: nextId('marker'), name: 'Drop', beat: 16, color: '#e74c3c' }],
        loop: { start: 0, end: 16, enabled: true },
        master: { volume: 0.85, pan: 0, effects: effectChainFor('fx-master-edm') }
      });
    },
    'tpl-piano-solo': function () {
      resetIds();
      var chords = starterChords('prog-canon', 60, 'major');
      return makeProject('鋼琴獨奏模板', {
        bpm: 88, countInBars: 0,
        tracks: [
          templateTrack('鋼琴右手', 'midi', 'keys-grand-piano', { effectPreset: 'fx-piano-concert', color: '#f1c40f' },
            melodyNotes([[8, 1], [7, 1], [6, 1], [5, 1], [6, 2], [5, 2], [4, 1], [3, 1], [4, 2], [5, 2], [0, 2]], 72, 'major', {})),
          templateTrack('鋼琴左手', 'midi', 'keys-grand-piano', { effectPreset: 'fx-piano-concert', color: '#3498db' },
            chordClipNotes(chords.slice(0, 4), { style: 'broken', voiceLead: true, velocity: 70 }))
        ],
        markers: [{ id: nextId('marker'), name: '主題', beat: 0, color: '#f1c40f' }],
        master: { volume: 0.85, pan: 0, effects: effectChainFor('fx-master-classical') }
      });
    },
    'tpl-lofi': function () {
      resetIds();
      var chords = starterChords('prog-lofi-minor', 57, 'natural-minor');
      return makeProject('LoFi 臥室模板', {
        bpm: 74, swing: 0.3,
        tracks: [
          templateTrack('鼓組', 'drum', 'drums-lofi', { effectPreset: 'fx-drum-lofi', color: '#e74c3c' }, drumPatternNotes('drumpat-lofi', 4, { groove: 'groove-lofi-drag' })),
          templateTrack('貝斯', 'midi', 'bass-fm-woody', { color: '#e67e22' }, bassClipNotes(chords, { style: 'sparse' })),
          templateTrack('LoFi 鋼琴', 'midi', 'keys-lofi-piano', { effectPreset: 'fx-keys-lofi', color: '#3498db' },
            chordClipNotes(chords, { style: 'broken', voiceLead: true, velocity: 74 })),
          templateTrack('主旋律', 'midi', 'lead-sine-pure', { effectPreset: 'fx-keys-lofi', color: '#f1c40f' },
            melodyNotes([[5, 2], [4, 1], [3, 2], [0, 1], [5, 2], [7, 1], [5, 3], [0, 4]], 69, 'natural-minor', {}))
        ],
        loop: { start: 0, end: 16, enabled: true },
        master: { volume: 0.85, pan: 0, effects: effectChainFor('fx-master-lofi') }
      });
    },
    'tpl-orchestra': function () {
      resetIds();
      var chords = starterChords('prog-romantic', 57, 'natural-minor');
      return makeProject('管弦樂模板', {
        bpm: 84, countInBars: 0,
        tracks: [
          templateTrack('弦樂', 'midi', 'str-ensemble-warm', { effectPreset: 'fx-strings-hall', pan: -0.15, color: '#2ecc71' },
            chordClipNotes(chords.slice(0, 4), { style: 'pad', voiceLead: true, velocity: 72 })),
          templateTrack('銅管', 'midi', 'brass-section', { effectPreset: 'fx-brass-bright', pan: 0.15, color: '#e67e22' },
            chordClipNotes(chords.slice(0, 4), { style: 'stab', voiceLead: true, hits: [0, 2], velocity: 88 })),
          templateTrack('木管主音', 'midi', 'lead-additive-flute', { effectPreset: 'fx-strings-hall', color: '#f1c40f' },
            melodyNotes([[8, 2], [7, 1], [5, 1], [6, 2], [5, 2], [4, 2], [3, 2], [5, 4]], 69, 'natural-minor', {})),
          templateTrack('打擊', 'drum', 'drums-cinematic', { effectPreset: 'fx-drum-room', color: '#e74c3c' },
            drumPatternNotes('drumpat-ambient', 4, {}))
        ],
        master: { volume: 0.85, pan: 0, effects: effectChainFor('fx-master-classical') }
      });
    },
    'tpl-chiptune': function () {
      resetIds();
      var chords = starterChords('prog-chiptune-hero', 60, 'major');
      return makeProject('8-bit 晶片模板', {
        bpm: 152,
        tracks: [
          templateTrack('鼓組', 'drum', 'drums-chip', { effectPreset: 'fx-bitcrush-chiptune', color: '#e74c3c' }, drumPatternNotes('drumpat-chiptune', 4, {})),
          templateTrack('方波貝斯', 'midi', 'bass-square-chip', { effectPreset: 'fx-bitcrush-chiptune', color: '#e67e22' }, bassClipNotes(chords.slice(0, 4), { style: 'octave' })),
          templateTrack('方波主音', 'midi', 'lead-square-chiptune', { effectPreset: 'fx-bitcrush-chiptune', color: '#f1c40f' },
            melodyNotes([[8, 0.5], [10, 0.5], [12, 1], [10, 0.5], [8, 0.5], [6, 1], [8, 2], [5, 1], [6, 1], [8, 2], [0, 4]], 72, 'major', {})),
          templateTrack('琶音', 'midi', 'lead-pulse-narrow', { effectPreset: 'fx-bitcrush-chiptune', pan: 0.2, color: '#2ecc71' },
            arpClipNotes(chords.slice(0, 4), { pattern: 'up', step: 0.25, velocity: 72 }))
        ],
        loop: { start: 0, end: 16, enabled: true }
      });
    },
    'tpl-jazz-combo': function () {
      resetIds();
      var chords = starterChords('prog-jazz-1625', 58, 'major');
      return makeProject('爵士小團模板', {
        bpm: 128, swing: 0.42,
        tracks: [
          templateTrack('鼓組', 'drum', 'drums-jazz', { effectPreset: 'fx-drum-room', color: '#e74c3c' }, drumPatternNotes('drumpat-jazz-ride', 4, { groove: 'groove-swing-jazz' })),
          templateTrack('Walking Bass', 'midi', 'bass-modal-upright', { color: '#e67e22' }, bassClipNotes(chords, { style: 'walking' })),
          templateTrack('電鋼琴', 'midi', 'keys-rhodes-bark', { effectPreset: 'fx-piano-concert', color: '#3498db' },
            chordClipNotes(chords, { style: 'stab', voiceLead: true, hits: [0, 2.5], velocity: 76 })),
          templateTrack('小號', 'midi', 'brass-trumpet-solo', { effectPreset: 'fx-lead-delay', color: '#f1c40f' },
            melodyNotes([[5, 0.5], [6, 0.5], [8, 1], [7, 0.5], [6, 0.5], [5, 2], [3, 1], [5, 1], [6, 2], [0, 6]], 70, 'major', {}))
        ],
        loop: { start: 0, end: 16, enabled: true },
        master: { volume: 0.85, pan: 0, effects: effectChainFor('fx-master-classical') }
      });
    }
  };
  var TEMPLATES = [
    { id: 'tpl-blank', name: '空白專案', genre: '通用', bpm: 120, description: '從零開始，沒有任何軌道' },
    { id: 'tpl-band', name: '四軌樂團', genre: '流行 / 搖滾', bpm: 118, description: '鼓組、貝斯、節奏吉他與主旋律，附起始片段' },
    { id: 'tpl-edm', name: '電子舞曲', genre: 'EDM', bpm: 126, description: 'House 鼓組、驅動次低音、反拍短擊與超級鋸齒主音' },
    { id: 'tpl-piano-solo', name: '鋼琴獨奏', genre: '古典', bpm: 88, description: '左右手兩軌鋼琴，分解和弦伴奏' },
    { id: 'tpl-lofi', name: 'LoFi 臥室', genre: 'LoFi', bpm: 74, description: '拖拍鼓組、LoFi 鋼琴與柔和主音' },
    { id: 'tpl-orchestra', name: '管弦樂', genre: '古典 / 電影', bpm: 84, description: '弦樂、銅管、木管主音與電影打擊' },
    { id: 'tpl-chiptune', name: '8-bit 晶片', genre: 'Chiptune', bpm: 152, description: '方波主音、高速琶音與晶片鼓組' },
    { id: 'tpl-jazz-combo', name: '爵士小團', genre: '爵士', bpm: 128, description: '搖擺鼓組、Walking Bass、電鋼琴與小號' }
  ];
  function getTemplate(id) {
    var found = null;
    TEMPLATES.forEach(function (t) { if (t.id === id) found = t; });
    return found ? deepCopy(found) : null;
  }
  function templateProject(id) {
    var builder = TEMPLATE_BUILDERS[id];
    return builder ? deepCopy(builder()) : null;
  }

  // -------------------------------------------------------- preset browser
  function presetSearchText(p) {
    return [p.id, p.name, p.kind, KIND_NAMES[p.kind] || '', p.category, (p.tags || []).join(' '), p.description || '']
      .join(' ').toLowerCase();
  }
  function fuzzyScore(query, text) {
    var q = String(query || '').trim().toLowerCase();
    if (!q) return 1;
    if (text.indexOf(q) >= 0) return 100 - text.indexOf(q);
    // Subsequence match for tolerant searching (e.g. initials / partial zh).
    var ti = 0, score = 0;
    for (var qi = 0; qi < q.length; qi++) {
      var found = text.indexOf(q[qi], ti);
      if (found < 0) return 0;
      score += found === ti ? 3 : 1;
      ti = found + 1;
    }
    return score;
  }
  function searchPresets(query, opts) {
    var o = opts || {};
    var pool = INSTRUMENT_PRESETS.filter(function (p) {
      if (o.category && p.category !== o.category) return false;
      if (o.kind && p.kind !== o.kind) return false;
      if (o.tag && (p.tags || []).indexOf(o.tag) < 0) return false;
      return true;
    });
    var scored = pool.map(function (p) { return { preset: p, score: fuzzyScore(query, presetSearchText(p)) }; })
      .filter(function (entry) { return entry.score > 0; })
      .sort(function (a, b) { return b.score - a.score || a.preset.name.localeCompare(b.preset.name); });
    var limit = o.limit == null ? scored.length : Math.max(0, o.limit);
    return scored.slice(o.offset || 0, (o.offset || 0) + limit).map(function (entry) { return deepCopy(entry.preset); });
  }
  function byCategory(category) { return searchPresets('', { category: category }); }
  function byKind(kind) { return searchPresets('', { kind: kind }); }
  function byTag(tag) { return searchPresets('', { tag: tag }); }
  function allTags() {
    var seen = {}, out = [];
    INSTRUMENT_PRESETS.concat(EFFECT_PRESETS).forEach(function (p) {
      (p.tags || []).forEach(function (t) { if (!seen[t]) { seen[t] = true; out.push(t); } });
    });
    return out.sort();
  }
  function categoryCounts() {
    var out = {};
    CATEGORIES.forEach(function (c) { out[c] = 0; });
    INSTRUMENT_PRESETS.forEach(function (p) { out[p.category] = (out[p.category] || 0) + 1; });
    return out;
  }
  function kindCounts() {
    var out = {};
    KINDS.forEach(function (k) { out[k] = 0; });
    INSTRUMENT_PRESETS.forEach(function (p) { out[p.kind] = (out[p.kind] || 0) + 1; });
    return out;
  }
  function similarPresets(id, limit) {
    var base = presetById[id];
    if (!base) return [];
    function distance(p) {
      var d = 0;
      if (p.category !== base.category) d += 4;
      if (p.kind !== base.kind) d += 3;
      var shared = (p.tags || []).filter(function (t) { return (base.tags || []).indexOf(t) >= 0; }).length;
      d -= shared * 1.5;
      ['cutoff', 'attack', 'decay', 'sustain', 'release'].forEach(function (k) {
        var a = base.params[k] || 0, b = p.params[k] || 0;
        d += Math.abs(Math.log1p(a) - Math.log1p(b));
      });
      return d;
    }
    return INSTRUMENT_PRESETS.filter(function (p) { return p.id !== id; })
      .map(function (p) { return { preset: p, d: distance(p) }; })
      .sort(function (a, b) { return a.d - b.d; })
      .slice(0, limit || 6)
      .map(function (entry) { return deepCopy(entry.preset); });
  }
  function randomPreset(kind, seed, category) {
    var rng = makeRng(seed);
    var pool = INSTRUMENT_PRESETS.filter(function (p) {
      return (!kind || p.kind === kind) && (!category || p.category === category);
    });
    if (!pool.length) return null;
    // Half the time return a factory preset, half a seeded mutation of one,
    // so "random" stays musical but rarely repeats exactly.
    var base = rngPick(rng, pool);
    if (rng() < 0.5) return deepCopy(base);
    return mutatePreset(base, rngRange(rng, 0.12, 0.45), Math.floor(rng() * 1e9));
  }
  function searchEffectPresets(query, opts) {
    var o = opts || {};
    return EFFECT_PRESETS.filter(function (p) {
      if (o.category && p.category !== o.category) return false;
      var text = [p.id, p.name, p.category, (p.tags || []).join(' '), p.description].join(' ').toLowerCase();
      return fuzzyScore(query, text) > 0;
    }).map(function (p) { return deepCopy(p); });
  }
  function validatePreset(preset) {
    var errors = [], warnings = [];
    if (!isObj(preset)) return { ok: false, errors: ['預設不是物件'], warnings: warnings };
    if (!preset.id) errors.push('缺少 id');
    if (!preset.name) errors.push('缺少 name');
    if (KINDS.indexOf(preset.kind) < 0) errors.push('kind 不明：' + preset.kind);
    if (preset.category && CATEGORIES.indexOf(preset.category) < 0) warnings.push('category 不在標準清單：' + preset.category);
    if (!isObj(preset.params)) errors.push('params 不是物件');
    else {
      var ranges = rangesFor(preset.kind || 'subtractive');
      for (var k in preset.params) {
        if (ranges[k] && typeof preset.params[k] === 'number' &&
            (preset.params[k] < ranges[k][0] || preset.params[k] > ranges[k][1])) {
          warnings.push('參數 ' + k + ' 超出建議範圍（會被夾限）');
        }
      }
    }
    return { ok: errors.length === 0, errors: errors, warnings: warnings };
  }
  function sanitizePreset(preset) {
    if (!isObj(preset)) return null;
    var kind = KINDS.indexOf(preset.kind) >= 0 ? preset.kind : 'subtractive';
    return {
      id: slugify(preset.id || preset.name || 'user-preset'),
      name: String(preset.name || '未命名預設'),
      kind: kind,
      category: CATEGORIES.indexOf(preset.category) >= 0 ? preset.category : '主音',
      params: normalizeParams(kind, preset.params),
      tags: Array.isArray(preset.tags) ? preset.tags.map(String).slice(0, 12) : [],
      description: String(preset.description || describeParams(kind, preset.params))
    };
  }

  // Favorites + user presets (guarded storage / VFS).
  var FAVORITES_KEY = 'daw-preset-favorites';
  var USER_PRESET_DIR = '/home/user/daw-presets';
  var memoryFavorites = null;
  var memoryUserPresets = {};
  function getFavorites() {
    if (memoryFavorites) return memoryFavorites.slice();
    var stored = storageGet(FAVORITES_KEY);
    memoryFavorites = Array.isArray(stored) ? stored.filter(function (id) { return !!presetById[id]; }) : [];
    return memoryFavorites.slice();
  }
  function isFavorite(id) { return getFavorites().indexOf(id) >= 0; }
  function toggleFavorite(id) {
    var favs = getFavorites(), idx = favs.indexOf(id);
    if (idx >= 0) favs.splice(idx, 1); else if (presetById[id]) favs.push(id);
    memoryFavorites = favs;
    storageSet(FAVORITES_KEY, favs);
    return favs.slice();
  }
  function favoritePresets() {
    return getFavorites().map(function (id) { return getPreset(id); }).filter(Boolean);
  }
  function fsAvailable() {
    return !!(KOS.fs && typeof KOS.fs.writeFile === 'function' && typeof KOS.fs.readFile === 'function');
  }
  function saveUserPreset(preset) {
    var clean = sanitizePreset(preset);
    if (!clean) return { ok: false, error: '預設格式不合法' };
    clean.id = clean.id.indexOf('user-') === 0 ? clean.id : 'user-' + clean.id;
    memoryUserPresets[clean.id] = deepCopy(clean);
    var path = USER_PRESET_DIR + '/' + clean.id + '.preset';
    if (fsAvailable()) {
      try {
        if (typeof KOS.fs.mkdir === 'function') { try { KOS.fs.mkdir(USER_PRESET_DIR); } catch (e) { /* exists */ } }
        KOS.fs.writeFile(path, JSON.stringify(clean, null, 2));
        return { ok: true, preset: deepCopy(clean), path: path, persisted: true };
      } catch (e2) {
        return { ok: true, preset: deepCopy(clean), path: path, persisted: false, error: String(e2 && e2.message || e2) };
      }
    }
    storageSet('daw-user-preset:' + clean.id, clean);
    return { ok: true, preset: deepCopy(clean), path: path, persisted: false };
  }
  function loadUserPresets() {
    var out = {}, id;
    for (id in memoryUserPresets) out[id] = deepCopy(memoryUserPresets[id]);
    if (fsAvailable() && typeof KOS.fs.readdir === 'function') {
      try {
        var entries = KOS.fs.readdir(USER_PRESET_DIR) || [];
        entries.forEach(function (entry) {
          var name = typeof entry === 'string' ? entry : entry.name;
          if (!name || !/\.preset$/.test(name)) return;
          try {
            var parsed = JSON.parse(KOS.fs.readFile(USER_PRESET_DIR + '/' + name));
            var clean = sanitizePreset(parsed);
            if (clean) out[clean.id] = clean;
          } catch (e) { /* skip unreadable preset files */ }
        });
      } catch (e2) { /* directory may not exist yet */ }
    }
    return Object.keys(out).sort().map(function (key) { return out[key]; });
  }
  function deleteUserPreset(id) {
    var existed = !!memoryUserPresets[id];
    delete memoryUserPresets[id];
    if (fsAvailable() && typeof KOS.fs.unlink === 'function') {
      try { KOS.fs.unlink(USER_PRESET_DIR + '/' + id + '.preset'); existed = true; } catch (e) { /* already gone */ }
    }
    return { ok: true, existed: existed };
  }
  function exportPresetJSON(preset) {
    var clean = sanitizePreset(preset);
    return clean ? JSON.stringify(clean, null, 2) : null;
  }
  function importPresetJSON(text) {
    try {
      var parsed = JSON.parse(text);
      var check = validatePreset(parsed);
      if (!check.ok) return { ok: false, errors: check.errors, warnings: check.warnings };
      return { ok: true, preset: sanitizePreset(parsed), warnings: check.warnings };
    } catch (e) {
      return { ok: false, errors: ['JSON 解析失敗：' + (e && e.message)], warnings: [] };
    }
  }
  function exportProjectJSON(project) {
    var check = validateProject(project);
    return { ok: check.ok, json: JSON.stringify(project, null, 2), errors: check.errors, warnings: check.warnings };
  }
  function importProjectJSON(text) {
    try {
      var parsed = JSON.parse(text);
      var check = validateProject(parsed);
      return { ok: check.ok, project: check.ok ? parsed : null, errors: check.errors, warnings: check.warnings };
    } catch (e) {
      return { ok: false, project: null, errors: ['JSON 解析失敗：' + (e && e.message)], warnings: [] };
    }
  }

  // ------------------------------------------------- note / clip transforms
  function sortNotes(notes) {
    return (notes || []).slice().sort(function (a, b) { return a.start - b.start || a.pitch - b.pitch; });
  }
  function cloneNotesWithNewIds(notes) {
    return (notes || []).map(function (n) { return merge(n, { id: nextId('n') }); });
  }
  function shiftNotes(notes, beats) {
    return (notes || []).map(function (n) { return merge(n, { start: round(Math.max(0, n.start + beats), 4) }); });
  }
  function scaleNotesTime(notes, factor, anchor) {
    var a = anchor || 0, f = clamp(factor || 1, 0.05, 16);
    return (notes || []).map(function (n) {
      return merge(n, { start: round(a + (n.start - a) * f, 4), length: round(Math.max(0.05, n.length * f), 4) });
    });
  }
  function stretchClip(clip, factor) {
    var copy = deepCopy(clip);
    copy.lengthBeats = round(copy.lengthBeats * clamp(factor || 1, 0.05, 16), 4);
    copy.notes = scaleNotesTime(copy.notes, factor, 0);
    copy.name = copy.name + '（伸縮 ' + round(factor, 2) + 'x）';
    return copy;
  }
  function reverseNotes(notes, lengthBeats) {
    var len = lengthBeats || Math.max.apply(null, (notes || []).map(function (n) { return n.start + n.length; }).concat([0]));
    return sortNotes((notes || []).map(function (n) {
      return merge(n, { start: round(Math.max(0, len - n.start - n.length), 4) });
    }));
  }
  function invertNotes(notes, axisPitch) {
    var axis = axisPitch == null ? 60 : axisPitch;
    return (notes || []).map(function (n) { return merge(n, { pitch: clamp(2 * axis - n.pitch, 0, 127) }); });
  }
  function retrogradeInversion(notes, lengthBeats, axisPitch) {
    return invertNotes(reverseNotes(notes, lengthBeats), axisPitch);
  }
  function quantizeNotes(notes, grid, strength) {
    return (notes || []).map(function (n) {
      return merge(n, { start: quantizeBeat(n.start, grid || 0.25, strength), length: quantizeBeat(n.length, grid || 0.25, strength) || grid || 0.25 });
    });
  }
  function legatoNotes(notes, overlap) {
    var sorted = sortNotes(notes), out = [];
    for (var i = 0; i < sorted.length; i++) {
      var n = deepCopy(sorted[i]);
      var nextSame = null;
      for (var j = i + 1; j < sorted.length; j++) {
        if (sorted[j].start > n.start) { nextSame = sorted[j]; break; }
      }
      if (nextSame) n.length = round(Math.max(0.05, nextSame.start - n.start + (overlap || 0)), 4);
      out.push(n);
    }
    return out;
  }
  function staccatoNotes(notes, factor) {
    var f = clamp(factor == null ? 0.45 : factor, 0.05, 1);
    return (notes || []).map(function (n) { return merge(n, { length: round(Math.max(0.05, n.length * f), 4) }); });
  }
  function velocityCurveNotes(notes, curve, amount) {
    var amt = amount == null ? 1 : amount;
    if (!notes || !notes.length) return [];
    var maxStart = Math.max.apply(null, notes.map(function (n) { return n.start; }).concat([1]));
    return notes.map(function (n) {
      var t = n.start / maxStart, factor = 1;
      if (curve === 'crescendo') factor = lerp(1 - 0.45 * amt, 1 + 0.25 * amt, t);
      else if (curve === 'diminuendo') factor = lerp(1 + 0.25 * amt, 1 - 0.45 * amt, t);
      else if (curve === 'accent-downbeat') factor = n.start % 4 === 0 ? 1 + 0.22 * amt : (n.start % 1 === 0 ? 1 : 1 - 0.18 * amt);
      else if (curve === 'ghost-offbeat') factor = n.start % 0.5 === 0 ? 1 : 1 - 0.4 * amt;
      else if (curve === 'arch') factor = 1 + Math.sin(t * Math.PI) * 0.3 * amt;
      return merge(n, { velocity: clamp(Math.round((n.velocity || 100) * factor), 1, 127) });
    });
  }
  function humanizeClip(clip, amount, seed) {
    var copy = deepCopy(clip);
    copy.notes = humanizeNotes(copy.notes, amount, seed);
    return copy;
  }
  function transposeClip(clip, semitones) {
    var copy = deepCopy(clip);
    copy.notes = transposeNotes(copy.notes, semitones);
    copy.name = copy.name + '（' + (semitones > 0 ? '+' : '') + semitones + ' 半音）';
    return copy;
  }
  function arpeggiateClip(clip, opts) {
    // Turn sustained chords in a clip into an arpeggio at the given step.
    var o = opts || {}, step = o.step || 0.25, pattern = o.pattern || 'up';
    var groups = {};
    (clip.notes || []).forEach(function (n) {
      var key = String(n.start);
      groups[key] = groups[key] || [];
      groups[key].push(n);
    });
    var out = [];
    Object.keys(groups).sort(function (a, b) { return +a - +b; }).forEach(function (key) {
      var group = groups[key].sort(function (a, b) { return a.pitch - b.pitch; });
      var span = Math.max.apply(null, group.map(function (n) { return n.length; }));
      var seq = group.map(function (n) { return n.pitch; });
      if (pattern === 'down') seq = seq.slice().reverse();
      if (pattern === 'updown') seq = seq.concat(seq.slice(1, -1).reverse());
      if (pattern === 'octave') seq = seq.reduce(function (acc, p) { return acc.concat([p, p + 12]); }, []);
      var count = Math.max(1, Math.round(span / step));
      for (var i = 0; i < count; i++) {
        out.push(makeNote(seq[i % seq.length], +key + i * step, step * 0.92, group[0].velocity || 92));
      }
    });
    var copy = deepCopy(clip);
    copy.notes = sortNotes(out);
    copy.name = copy.name + '（琶音化）';
    return copy;
  }
  function chordifyClip(clip, rootMidi, scaleId, opts) {
    // Add diatonic third/fifth harmony below each melody note.
    var o = opts || {}, out = [];
    (clip.notes || []).forEach(function (n) {
      out.push(deepCopy(n));
      [-4, -7].forEach(function (interval, idx) {
        if (idx === 1 && o.thirdsOnly) return;
        var harmony = nearestScaleNote(n.pitch + interval, rootMidi, scaleId);
        out.push(makeNote(harmony, n.start, n.length, Math.round((n.velocity || 100) * (idx ? 0.62 : 0.78))));
      });
    });
    var copy = deepCopy(clip);
    copy.notes = sortNotes(out);
    copy.name = copy.name + '（和聲化）';
    return copy;
  }
  function splitClip(clip, atBeat) {
    var left = [], right = [];
    (clip.notes || []).forEach(function (n) {
      if (n.start + n.length <= atBeat) left.push(deepCopy(n));
      else if (n.start >= atBeat) right.push(merge(n, { start: round(n.start - atBeat, 4) }));
      else {
        left.push(merge(n, { length: round(atBeat - n.start, 4) }));
        right.push(merge(n, { id: nextId('n'), start: 0, length: round(n.start + n.length - atBeat, 4) }));
      }
    });
    var a = deepCopy(clip); a.notes = left; a.lengthBeats = atBeat; a.name = clip.name + ' A';
    var b = deepCopy(clip); b.id = nextId('clip'); b.notes = right;
    b.startBeat = round(clip.startBeat + atBeat, 4);
    b.lengthBeats = round(Math.max(0.25, clip.lengthBeats - atBeat), 4);
    b.name = clip.name + ' B';
    return [a, b];
  }
  function mergeClips(a, b) {
    var start = Math.min(a.startBeat, b.startBeat);
    var end = Math.max(a.startBeat + a.lengthBeats, b.startBeat + b.lengthBeats);
    var notes = (a.notes || []).map(function (n) { return merge(n, { start: round(n.start + a.startBeat - start, 4) }); })
      .concat((b.notes || []).map(function (n) { return merge(n, { start: round(n.start + b.startBeat - start, 4) }); }));
    return makeClip(a.name + ' + ' + b.name, start, end - start, sortNotes(notes), { color: a.color });
  }
  function expandLoopedClip(clip) {
    var copies = Math.max(1, clip.loopCount || 1), notes = [];
    for (var i = 0; i < copies; i++) {
      (clip.notes || []).forEach(function (n) {
        notes.push(merge(n, { id: nextId('n'), start: round(n.start + i * clip.lengthBeats, 4) }));
      });
    }
    var copy = deepCopy(clip);
    copy.notes = sortNotes(notes);
    copy.lengthBeats = round(clip.lengthBeats * copies, 4);
    copy.loopCount = 1;
    return copy;
  }
  function thinNotes(notes, density, seed) {
    var rng = makeRng(seed), d = clamp01(density == null ? 0.6 : density);
    return (notes || []).filter(function (n) {
      return n.start % 4 === 0 || rng() < d; // always keep bar downbeats
    });
  }
  function ornamentNotes(notes, style, rootMidi, scaleId) {
    // Add grace notes / trill-ish ornaments before long melody notes.
    var out = [];
    sortNotes(notes).forEach(function (n) {
      if (n.length >= 1.5 && style !== 'none') {
        var upper = nearestScaleNote(n.pitch + 2, rootMidi, scaleId);
        var lower = nearestScaleNote(n.pitch - 2, rootMidi, scaleId);
        if (style === 'grace') out.push(makeNote(lower, Math.max(0, n.start - 0.12), 0.12, 72));
        if (style === 'mordent') {
          out.push(makeNote(upper, n.start, 0.14, 84));
          out.push(makeNote(n.pitch, n.start + 0.14, 0.14, 88));
        }
        if (style === 'turn') {
          [upper, n.pitch, lower, n.pitch].forEach(function (p, i) {
            out.push(makeNote(p, n.start + i * 0.14, 0.14, 82));
          });
          out.push(merge(n, { start: round(n.start + 0.56, 4), length: round(Math.max(0.1, n.length - 0.56), 4) }));
          return;
        }
      }
      out.push(deepCopy(n));
    });
    return sortNotes(out);
  }
  function octaveDoubleNotes(notes, direction, velocityScale) {
    var dir = direction === 'down' ? -12 : 12;
    var extra = (notes || []).map(function (n) {
      return makeNote(n.pitch + dir, n.start, n.length, Math.round((n.velocity || 100) * (velocityScale || 0.65)));
    });
    return sortNotes((notes || []).map(deepCopy).concat(extra));
  }
  function echoNotes(notes, delayBeats, repeats, decay) {
    var out = (notes || []).map(deepCopy);
    for (var r = 1; r <= (repeats || 3); r++) {
      (notes || []).forEach(function (n) {
        out.push(makeNote(n.pitch, n.start + delayBeats * r, n.length,
          Math.round((n.velocity || 100) * Math.pow(decay || 0.55, r))));
      });
    }
    return sortNotes(out);
  }
  function clipStats(clip) {
    var notes = clip.notes || [];
    if (!notes.length) return { notes: 0, densityPerBeat: 0, pitchRange: null, avgVelocity: 0 };
    var pitches = notes.map(function (n) { return n.pitch; });
    return {
      notes: notes.length,
      densityPerBeat: round(notes.length / Math.max(0.25, clip.lengthBeats), 3),
      pitchRange: [Math.min.apply(null, pitches), Math.max.apply(null, pitches)],
      avgVelocity: round(notes.reduce(function (s, n) { return s + (n.velocity || 100); }, 0) / notes.length, 1),
      polyphony: maxPolyphony(notes)
    };
  }
  function maxPolyphony(notes) {
    var events = [];
    (notes || []).forEach(function (n) {
      events.push({ t: n.start, d: 1 });
      events.push({ t: n.start + n.length, d: -1 });
    });
    events.sort(function (a, b) { return a.t - b.t || a.d - b.d; });
    var current = 0, max = 0;
    events.forEach(function (e) { current += e.d; if (current > max) max = current; });
    return max;
  }
  function notesInRange(notes, startBeat, endBeat) {
    return (notes || []).filter(function (n) { return n.start >= startBeat && n.start < endBeat; });
  }
  function pitchHistogram(notes) {
    var hist = {};
    (notes || []).forEach(function (n) {
      var name = NOTE_NAMES[pitchClass(n.pitch)];
      hist[name] = (hist[name] || 0) + (n.length || 1);
    });
    return hist;
  }

  // ------------------------------------------- analysis & melody generation
  function detectChord(pitches) {
    var pcs = [];
    (pitches || []).forEach(function (p) { var pc = pitchClass(p); if (pcs.indexOf(pc) < 0) pcs.push(pc); });
    if (pcs.length < 2) return null;
    var best = null;
    for (var rootPc = 0; rootPc < 12; rootPc++) {
      for (var quality in CHORD_QUALITIES) {
        var chordPcs = CHORD_QUALITIES[quality].intervals.map(function (iv) { return (rootPc + iv) % 12; });
        var matched = pcs.filter(function (pc) { return chordPcs.indexOf(pc) >= 0; }).length;
        var extra = chordPcs.filter(function (pc) { return pcs.indexOf(pc) < 0; }).length;
        var score = matched * 3 - extra - (pcs.length - matched) * 4;
        if (pcs.indexOf(rootPc) >= 0) score += 2;
        if (!best || score > best.score) {
          best = { rootPc: rootPc, quality: quality, score: score, name: NOTE_NAMES[rootPc] + CHORD_QUALITIES[quality].symbol };
        }
      }
    }
    if (best) {
      var bassPc = pitchClass(Math.min.apply(null, pitches));
      best.bassName = NOTE_NAMES[bassPc];
      best.inversion = best.rootPc === bassPc ? 0 : 1;
      if (best.inversion) best.name += '/' + best.bassName;
      best.confidence = round(clamp01(best.score / (pcs.length * 3 + 2)), 3);
    }
    return best;
  }
  function detectKey(notes) {
    // Krumhansl-Schmuckler style profile correlation (simplified, 示意).
    var majorProfile = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
    var minorProfile = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
    var hist = new Array(12).fill(0);
    (notes || []).forEach(function (n) { hist[pitchClass(n.pitch)] += n.length || 1; });
    function correlate(profile, rootPc) {
      var meanH = hist.reduce(function (s, v) { return s + v; }, 0) / 12;
      var meanP = profile.reduce(function (s, v) { return s + v; }, 0) / 12;
      var num = 0, denH = 0, denP = 0;
      for (var i = 0; i < 12; i++) {
        var h = hist[(rootPc + i) % 12] - meanH, p = profile[i] - meanP;
        num += h * p; denH += h * h; denP += p * p;
      }
      return denH && denP ? num / Math.sqrt(denH * denP) : 0;
    }
    var candidates = [];
    for (var root = 0; root < 12; root++) {
      candidates.push({ rootPc: root, rootName: NOTE_NAMES[root], mode: 'major', scale: 'major', score: round(correlate(majorProfile, root), 4) });
      candidates.push({ rootPc: root, rootName: NOTE_NAMES[root], mode: 'minor', scale: 'natural-minor', score: round(correlate(minorProfile, root), 4) });
    }
    candidates.sort(function (a, b) { return b.score - a.score; });
    candidates.forEach(function (c) { c.name = c.rootName + (c.mode === 'major' ? ' 大調' : ' 小調'); });
    return candidates.slice(0, 5);
  }
  function analyzeProjectKey(project) {
    var notes = [];
    (project.tracks || []).forEach(function (t) {
      if (t.type === 'drum') return;
      (t.clips || []).forEach(function (c) { notes = notes.concat(c.notes || []); });
    });
    return detectKey(notes);
  }
  function suggestScalesForChord(rootMidi, quality) {
    var suggestions = {
      '': ['major', 'lydian', 'major-pentatonic'], maj7: ['major', 'lydian'], maj9: ['lydian', 'major'],
      m: ['dorian', 'natural-minor', 'minor-pentatonic'], m7: ['dorian', 'natural-minor'],
      m9: ['dorian', 'melodic-minor'], '7': ['mixolydian', 'lydian-dominant', 'bebop-dominant'],
      '9': ['mixolydian', 'lydian-dominant'], dim7: ['diminished'], m7b5: ['locrian', 'melodic-minor'],
      aug: ['augmented', 'whole-tone'], sus4: ['mixolydian', 'major'], '7b9': ['diminished', 'harmonic-minor'],
      '7s9': ['altered', 'blues']
    };
    var ids = suggestions[quality || ''] || ['major', 'minor-pentatonic'];
    return ids.map(function (id) {
      return { scale: id, name: getScale(id).name, rootName: NOTE_NAMES[pitchClass(rootMidi)], notes: scaleNotes(rootMidi, id, 1) };
    });
  }
  function reharmonize(chords, style) {
    return (chords || []).map(function (ch, i) {
      var next = chords[(i + 1) % chords.length];
      if (style === 'jazz-extensions') {
        var ext = ch.minor ? 'm9' : (ch.quality === '7' ? '13' : 'maj9');
        return merge(ch, { quality: ext, name: chordName(ch.root, ext), notes: chordNotes(ch.root, ext), reharmonized: '爵士延伸音' });
      }
      if (style === 'tritone-sub' && ch.quality === '7') {
        var subRoot = ch.root + 6;
        return merge(ch, { root: subRoot, name: chordName(subRoot, '7'), notes: chordNotes(subRoot, '7'), reharmonized: '三全音代理' });
      }
      if (style === 'modal-interchange' && !ch.minor && ch.degree === 4) {
        return merge(ch, { quality: 'm', minor: true, name: chordName(ch.root, 'm'), notes: chordNotes(ch.root, 'm'), reharmonized: '借用小調四級' });
      }
      if (style === 'secondary-dominant' && next && next.degree !== 1) {
        var domRoot = next.root + 7;
        return merge(ch, { root: domRoot, quality: '7', name: chordName(domRoot, '7'), notes: chordNotes(domRoot, '7'), reharmonized: '副屬和弦' });
      }
      return deepCopy(ch);
    });
  }
  function harmonizeMelody(notes, keyRootMidi, scaleId) {
    // Pick a diatonic triad per bar that best covers the melody notes in it.
    var bars = {};
    (notes || []).forEach(function (n) {
      var bar = Math.floor(n.start / 4);
      bars[bar] = bars[bar] || [];
      bars[bar].push(n);
    });
    return Object.keys(bars).sort(function (a, b) { return +a - +b; }).map(function (barKey) {
      var barNotes = bars[barKey], best = null;
      for (var degree = 1; degree <= 7; degree++) {
        var root = scaleDegreeToMidi(keyRootMidi, scaleId, degree);
        var isMinorDegree = [2, 3, 6].indexOf(degree) >= 0 && scaleId === 'major';
        var quality = isMinorDegree ? 'm' : (degree === 7 && scaleId === 'major' ? 'dim' : '');
        var chordPcs = chordNotes(root, quality).map(pitchClass);
        var score = barNotes.reduce(function (s, n) {
          return s + (chordPcs.indexOf(pitchClass(n.pitch)) >= 0 ? (n.length || 1) : -(n.length || 1) * 0.6);
        }, 0);
        if (!best || score > best.score) best = { bar: +barKey, degree: degree, root: root, quality: quality, name: chordName(root, quality), score: round(score, 3) };
      }
      return best;
    });
  }
  var RHYTHM_PATTERNS = [
    { id: 'rhythm-quarter', name: '四分音符穩步', steps: [1, 1, 1, 1] },
    { id: 'rhythm-eighths', name: '八分音符流動', steps: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5] },
    { id: 'rhythm-syncopated', name: '切分節奏', steps: [0.5, 1, 0.5, 1, 0.5, 0.5] },
    { id: 'rhythm-dotted', name: '附點節奏', steps: [1.5, 0.5, 1.5, 0.5] },
    { id: 'rhythm-triplet-feel', name: '三連音感', steps: [0.67, 0.67, 0.67, 1, 1] },
    { id: 'rhythm-long-short', name: '長短呼吸', steps: [2, 1, 1] },
    { id: 'rhythm-rest-answer', name: '休止應答', steps: [1, -1, 0.5, 0.5, 1] },
    { id: 'rhythm-sixteenth-run', name: '十六分奔跑', steps: [0.25, 0.25, 0.25, 0.25, 0.5, 0.5, 1, 1] },
    { id: 'rhythm-tresillo', name: 'Tresillo 三拍型', steps: [1.5, 1.5, 1] },
    { id: 'rhythm-ambient-long', name: '氛圍長音', steps: [3, -1] }
  ];
  function generateMelody(opts) {
    var o = opts || {};
    var rng = makeRng(o.seed == null ? 1 : o.seed);
    var root = o.rootMidi == null ? 72 : o.rootMidi;
    var scaleId = o.scale || 'major';
    var bars = Math.round(clamp(o.bars || 4, 1, 32));
    var rhythm = null;
    RHYTHM_PATTERNS.forEach(function (r) { if (r.id === o.rhythm) rhythm = r; });
    if (!rhythm) rhythm = rngPick(rng, RHYTHM_PATTERNS);
    var contour = o.contour || rngPick(rng, ['arch', 'ascending', 'descending', 'wave', 'plateau']);
    var degree = o.startDegree || 5;
    var notes = [], cursor = 0, totalBeats = bars * 4;
    var scaleLen = getScale(scaleId).intervals.length;
    function contourTarget(t) {
      if (contour === 'arch') return 5 + Math.sin(t * Math.PI) * 4;
      if (contour === 'ascending') return 3 + t * 7;
      if (contour === 'descending') return 10 - t * 6;
      if (contour === 'wave') return 6 + Math.sin(t * Math.PI * 4) * 2.5;
      return 6;
    }
    var phraseIndex = 0;
    while (cursor < totalBeats - 0.01) {
      for (var i = 0; i < rhythm.steps.length && cursor < totalBeats - 0.01; i++) {
        var step = rhythm.steps[i];
        if (step < 0) { cursor += -step; continue; }
        var t = cursor / totalBeats;
        var target = contourTarget(t);
        // Random walk biased toward the contour target and stepwise motion.
        var moves = [-2, -1, -1, 0, 1, 1, 2, 3, -3];
        var move = rngPick(rng, moves);
        if (degree < target - 1.5 && rng() < 0.65) move = Math.abs(move) || 1;
        if (degree > target + 1.5 && rng() < 0.65) move = -(Math.abs(move) || 1);
        degree = clamp(degree + move, 1, scaleLen + 7);
        // Land on chord tones at bar starts when chords are supplied.
        var pitch = scaleDegreeToMidi(root, scaleId, degree);
        if (o.chords && cursor % 4 === 0) {
          var chord = o.chords[Math.floor(cursor / 4) % o.chords.length];
          var tones = chordNotes(chord.root + 12, chord.quality);
          pitch = tones.reduce(function (best, tone) {
            return Math.abs(tone - pitch) < Math.abs(best - pitch) ? tone : best;
          }, tones[0]);
        }
        var length = Math.min(step, totalBeats - cursor);
        notes.push(makeNote(pitch, cursor, length * 0.92, 92 + Math.round(rng() * 24) + (cursor % 4 === 0 ? 8 : 0)));
        cursor += step;
      }
      phraseIndex++;
      if (o.callResponse && phraseIndex % 2 === 1) degree = clamp(degree - 2, 1, scaleLen + 7);
    }
    return { notes: notes, rhythm: rhythm.id, contour: contour, scale: scaleId, bars: bars };
  }
  function generateBassline(chords, style, seed) {
    var known = ['root', 'octave', 'driving', 'walking', 'syncopated', 'sparse', 'power'];
    if (known.indexOf(style) >= 0) return bassClipNotes(chords, { style: style });
    var rng = makeRng(seed);
    var notes = [];
    (chords || []).forEach(function (ch, i) {
      var start = i * 4, root = ch.root - 24;
      var pool = [root, root, root + 7, root + 12, root + (ch.minor ? 3 : 4), root + 10];
      for (var step = 0; step < 8; step++) {
        if (step % 2 === 1 && rng() < 0.35) continue;
        notes.push(makeNote(rngPick(rng, pool), start + step * 0.5, 0.44, step === 0 ? 112 : 94));
      }
    });
    return notes;
  }
  function generateDrumFill(bars, style, seed) {
    var rng = makeRng(seed), notes = [], totalBeats = (bars || 1) * 4;
    var pieces = style === 'electronic' ? [38, 38, 39, 42] : [50, 47, 45, 38];
    var subdivisions = style === 'build' ? [0.5, 0.5, 0.25, 0.25, 0.125, 0.125, 0.125, 0.125] : null;
    if (subdivisions) {
      var cursor = totalBeats - 2;
      subdivisions.forEach(function (step, i) {
        notes.push(makeNote(38, cursor, step * 0.9, 70 + i * 7));
        cursor += step;
      });
      notes.push(makeNote(49, totalBeats, 1.4, 112));
      return notes;
    }
    for (var beat = 0; beat < totalBeats; beat += 0.25) {
      if (beat < totalBeats - 2 && rng() < 0.55) continue;
      var piece = pieces[Math.floor((beat / totalBeats) * pieces.length) % pieces.length];
      notes.push(makeNote(piece, beat, 0.22, 84 + Math.round((beat / totalBeats) * 36)));
    }
    notes.push(makeNote(49, totalBeats, 1.4, 112));
    return notes;
  }
  function transitionNotes(kind, startBeat, lengthBeats) {
    var notes = [], len = lengthBeats || 4;
    if (kind === 'riser') {
      for (var i = 0; i < len * 4; i++) {
        notes.push(makeNote(60 + Math.round(i * 1.5), startBeat + i * 0.25, 0.24, 60 + i * 3));
      }
    } else if (kind === 'downlifter') {
      for (var d = 0; d < len * 2; d++) {
        notes.push(makeNote(84 - d * 3, startBeat + d * 0.5, 0.48, 104 - d * 4));
      }
    } else if (kind === 'impact') {
      notes.push(makeNote(36, startBeat, 1.8, 124));
      notes.push(makeNote(49, startBeat, 2.2, 116));
      notes.push(makeNote(24, startBeat, 2.4, 120));
    } else if (kind === 'reverse-cymbal') {
      for (var r = 0; r < len * 2; r++) {
        notes.push(makeNote(46, startBeat + r * 0.5, 0.48, 42 + r * 9));
      }
    } else if (kind === 'snare-build') {
      notes = shiftNotes(generateDrumFill(1, 'build', 5), startBeat);
    }
    return notes;
  }

  // ------------------------------------------ genre profiles & song generator
  var GENRE_PROFILES = [
    { id: 'genre-pop', name: '流行 Pop', bpm: [100, 128], scale: 'major', progressions: ['prog-pop-1564', 'prog-pop-6415', 'prog-pop-1645'], drumPatterns: ['drumpat-pop'], drumPreset: 'drums-house', bassPreset: 'bass-soft-round', bassStyles: ['octave', 'syncopated'], padPreset: 'pad-warm-analog', padStyles: ['pulse', 'pad'], leadPreset: 'lead-saw-classic', arpPreset: 'keys-fm-epiano', groove: 'groove-straight', masterFx: 'fx-master-pop', swing: 0 },
    { id: 'genre-lofi', name: 'LoFi', bpm: [68, 86], scale: 'natural-minor', progressions: ['prog-lofi-minor', 'prog-lofi-2516'], drumPatterns: ['drumpat-lofi'], drumPreset: 'drums-lofi', bassPreset: 'bass-fm-woody', bassStyles: ['sparse', 'syncopated'], padPreset: 'keys-lofi-piano', padStyles: ['broken', 'stab'], leadPreset: 'lead-sine-pure', arpPreset: 'samp-vinyl-dust', groove: 'groove-lofi-drag', masterFx: 'fx-master-lofi', swing: 0.3 },
    { id: 'genre-house', name: 'House', bpm: [120, 130], scale: 'natural-minor', progressions: ['prog-house-minor', 'prog-trance-uplift'], drumPatterns: ['drumpat-house'], drumPreset: 'drums-house', bassPreset: 'bass-sub-deep', bassStyles: ['driving', 'octave'], padPreset: 'pad-string-machine', padStyles: ['stab'], leadPreset: 'lead-supersaw', arpPreset: 'lead-pulse-narrow', groove: 'groove-house-drive', masterFx: 'fx-master-edm', swing: 0.04 },
    { id: 'genre-techno', name: 'Techno', bpm: [128, 140], scale: 'natural-minor', progressions: ['prog-house-minor', 'prog-phrygian-dark'], drumPatterns: ['drumpat-techno'], drumPreset: 'drums-techno', bassPreset: 'bass-reese', bassStyles: ['driving'], padPreset: 'pad-dark-cinema', padStyles: ['pad', 'pulse'], leadPreset: 'lead-wt-scream', arpPreset: 'fx-glitch', groove: 'groove-techno-machine', masterFx: 'fx-master-edm', swing: 0 },
    { id: 'genre-rock', name: '搖滾 Rock', bpm: [120, 155], scale: 'minor-pentatonic', progressions: ['prog-rock-minor', 'prog-rock-145'], drumPatterns: ['drumpat-rock', 'drumpat-rock-drive'], drumPreset: 'drums-rock', bassPreset: 'bass-pluck-finger', bassStyles: ['power', 'driving'], padPreset: 'str-guitar-acoustic', padStyles: ['pulse'], leadPreset: 'lead-pluck-guitar', arpPreset: null, groove: 'groove-rock-straight8', masterFx: 'fx-master-pop', swing: 0.02 },
    { id: 'genre-jazz', name: '爵士 Jazz', bpm: [110, 160], scale: 'major', progressions: ['prog-jazz-1625', 'prog-jazz-251', 'prog-bossa'], drumPatterns: ['drumpat-jazz-ride'], drumPreset: 'drums-jazz', bassPreset: 'bass-modal-upright', bassStyles: ['walking'], padPreset: 'keys-rhodes-bark', padStyles: ['stab'], leadPreset: 'brass-muted', arpPreset: 'bell-vibraphone', groove: 'groove-swing-jazz', masterFx: 'fx-master-classical', swing: 0.42 },
    { id: 'genre-blues', name: '藍調 Blues', bpm: [84, 118], scale: 'blues', progressions: ['prog-blues-12'], drumPatterns: ['drumpat-jazz-ride', 'drumpat-rock'], drumPreset: 'drums-jazz', bassPreset: 'bass-pluck-finger', bassStyles: ['walking', 'syncopated'], padPreset: 'keys-organ-hammond', padStyles: ['stab', 'pulse'], leadPreset: 'lead-pluck-guitar', arpPreset: null, groove: 'groove-shuffle', masterFx: 'fx-master-classical', swing: 0.38 },
    { id: 'genre-hiphop', name: '嘻哈 HipHop', bpm: [82, 98], scale: 'natural-minor', progressions: ['prog-hiphop-minor', 'prog-hiphop-soul'], drumPatterns: ['drumpat-hiphop', 'drumpat-half-time'], drumPreset: 'drums-boombap', bassPreset: 'bass-sub-deep', bassStyles: ['syncopated', 'sparse'], padPreset: 'samp-piano-chop', padStyles: ['stab'], leadPreset: 'lead-fm-glass', arpPreset: null, groove: 'groove-hiphop-bounce', masterFx: 'fx-master-pop', swing: 0.16 },
    { id: 'genre-trap', name: 'Trap', bpm: [130, 155], scale: 'natural-minor', progressions: ['prog-hiphop-minor', 'prog-phrygian-dark'], drumPatterns: ['drumpat-trap'], drumPreset: 'drums-trap', bassPreset: 'bass-sub-deep', bassStyles: ['sparse', 'syncopated'], padPreset: 'pad-dark-cinema', padStyles: ['pad'], leadPreset: 'bell-fm-crystal', arpPreset: 'lead-pulse-narrow', groove: 'groove-trap-hats', masterFx: 'fx-master-edm', swing: 0.06 },
    { id: 'genre-ambient', name: '氛圍 Ambient', bpm: [56, 78], scale: 'lydian', progressions: ['prog-ambient-lydian', 'prog-ambient-drift'], drumPatterns: ['drumpat-ambient'], drumPreset: 'drums-ambient-perc', bassPreset: 'bass-soft-round', bassStyles: ['sparse'], padPreset: 'pad-bright-shimmer', padStyles: ['pad'], leadPreset: 'lead-theremin', arpPreset: 'bell-additive-chime', groove: 'groove-human', masterFx: 'fx-master-classical', swing: 0 },
    { id: 'genre-classical', name: '古典 Classical', bpm: [72, 112], scale: 'major', progressions: ['prog-canon', 'prog-classical-cadence', 'prog-romantic'], drumPatterns: [], drumPreset: null, bassPreset: 'keys-grand-piano', bassStyles: ['root'], padPreset: 'keys-grand-piano', padStyles: ['broken'], leadPreset: 'keys-grand-piano', arpPreset: 'keys-celesta', groove: 'groove-human', masterFx: 'fx-master-classical', swing: 0 },
    { id: 'genre-folk', name: '民謠 Folk', bpm: [92, 118], scale: 'gong', progressions: ['prog-folk-pentatonic', 'prog-folk-1451'], drumPatterns: ['drumpat-pop', 'drumpat-lofi'], drumPreset: 'drums-lofi', bassPreset: 'bass-pluck-finger', bassStyles: ['syncopated', 'root'], padPreset: 'str-guitar-acoustic', padStyles: ['pulse'], leadPreset: 'lead-modal-erhu-ish', arpPreset: 'str-koto-ish', groove: 'groove-swing-light', masterFx: 'fx-master-pop', swing: 0.1 },
    { id: 'genre-chiptune', name: '8-bit Chiptune', bpm: [140, 170], scale: 'major', progressions: ['prog-chiptune-hero', 'prog-pop-1564'], drumPatterns: ['drumpat-chiptune'], drumPreset: 'drums-chip', bassPreset: 'bass-square-chip', bassStyles: ['octave', 'driving'], padPreset: 'lead-square-chiptune', padStyles: ['pulse'], leadPreset: 'lead-square-chiptune', arpPreset: 'lead-pulse-narrow', groove: 'groove-straight', masterFx: 'fx-master-pop', swing: 0 },
    { id: 'genre-funk', name: 'Funk', bpm: [96, 118], scale: 'dorian', progressions: ['prog-dorian-groove'], drumPatterns: ['drumpat-funk'], drumPreset: 'drums-funk', bassPreset: 'bass-pluck-slap', bassStyles: ['syncopated'], padPreset: 'keys-clav', padStyles: ['stab', 'pulse'], leadPreset: 'brass-section', arpPreset: null, groove: 'groove-funk-tight', masterFx: 'fx-master-pop', swing: 0.1 },
    { id: 'genre-dnb', name: 'Drum & Bass', bpm: [168, 178], scale: 'natural-minor', progressions: ['prog-house-minor', 'prog-rock-minor'], drumPatterns: ['drumpat-dnb'], drumPreset: 'drums-dnb', bassPreset: 'bass-reese', bassStyles: ['driving', 'syncopated'], padPreset: 'pad-dark-cinema', padStyles: ['pad'], leadPreset: 'lead-wt-vocal', arpPreset: 'lead-pulse-narrow', groove: 'groove-dnb-roll', masterFx: 'fx-master-edm', swing: 0.08 },
    { id: 'genre-citypop', name: 'City Pop', bpm: [104, 122], scale: 'major', progressions: ['prog-citypop', 'prog-pop-6415'], drumPatterns: ['drumpat-pop', 'drumpat-funk'], drumPreset: 'drums-funk', bassPreset: 'bass-fm-slap-synth', bassStyles: ['syncopated', 'octave'], padPreset: 'keys-fm-epiano', padStyles: ['stab', 'broken'], leadPreset: 'lead-fm-brass', arpPreset: 'keys-synth-piano-80s', groove: 'groove-swing-light', masterFx: 'fx-master-pop', swing: 0.08 }
  ];
  function getGenreProfile(id) {
    var found = null;
    GENRE_PROFILES.forEach(function (g) { if (g.id === id || g.name === id) found = g; });
    return found ? deepCopy(found) : null;
  }
  function generateSong(opts) {
    var o = opts || {};
    var rng = makeRng(o.seed == null ? 20261215 : o.seed);
    var profile = getGenreProfile(o.genre) || rngPick(rng, GENRE_PROFILES);
    var keyRoot = o.keyRoot == null ? 55 + Math.floor(rng() * 8) : o.keyRoot;
    var progressionId = rngPick(rng, profile.progressions);
    var prog = getProgression(progressionId);
    var melody = generateMelody({
      seed: Math.floor(rng() * 1e9), rootMidi: keyRoot + 12, scale: profile.scale,
      bars: 4, chords: realizeProgression(progressionId, keyRoot, {})
    });
    var chorusMelody = generateMelody({
      seed: Math.floor(rng() * 1e9), rootMidi: keyRoot + 12, scale: profile.scale,
      bars: 4, contour: 'arch', chords: realizeProgression(progressionId, keyRoot, {})
    });
    // Convert generated notes back into degree phrases is lossy; instead the
    // demo builder accepts phrases, so quantize pitches to scale degrees.
    function notesToPhrase(notes) {
      var phrase = [], cursor = 0;
      sortNotes(notes).forEach(function (n) {
        if (n.start > cursor + 0.01) phrase.push([0, round(n.start - cursor, 3)]);
        var bestDegree = 5, bestDist = 999;
        for (var d = 1; d <= 15; d++) {
          var dist = Math.abs(scaleDegreeToMidi(keyRoot + 12, profile.scale, d) - n.pitch);
          if (dist < bestDist) { bestDist = dist; bestDegree = d; }
        }
        phrase.push([bestDegree, round(Math.max(0.25, n.length / 0.92), 3)]);
        cursor = n.start + Math.max(0.25, n.length / 0.92);
      });
      if (cursor < 16) phrase.push([0, round(16 - cursor, 3)]);
      return phrase;
    }
    var cfg = {
      id: 'generated-' + profile.id, name: o.name || ('生成歌曲 · ' + profile.name),
      genre: profile.name, bpm: o.bpm || Math.round(rngRange(rng, profile.bpm[0], profile.bpm[1])),
      keyRoot: keyRoot, scale: profile.scale, chordScale: prog ? prog.scale : profile.scale,
      progression: progressionId,
      drumPattern: profile.drumPatterns.length ? rngPick(rng, profile.drumPatterns) : null,
      drumPreset: profile.drumPreset, groove: profile.groove, swing: profile.swing,
      bassPreset: profile.bassPreset, bassStyle: rngPick(rng, profile.bassStyles),
      padPreset: profile.padPreset, padStyle: rngPick(rng, profile.padStyles),
      leadPreset: profile.leadPreset, arpPreset: profile.arpPreset,
      arpPattern: rngPick(rng, ['up', 'updown', 'random', 'down']),
      arpStep: profile.id === 'genre-ambient' ? 0.5 : 0.25,
      arpDensity: profile.id === 'genre-ambient' ? 0.45 : 0.85,
      masterFx: profile.masterFx, seed: Math.floor(rng() * 100000),
      melody: notesToPhrase(melody.notes), chorusMelody: notesToPhrase(chorusMelody.notes),
      description: '由曲風設定檔「' + profile.name + '」以種子生成（原創旋律，可重現）'
    };
    var project = buildDemoSong(cfg);
    project.generatedFrom = { genre: profile.id, seed: o.seed == null ? 20261215 : o.seed, progression: progressionId };
    return project;
  }
  function arrangementPlan(genreId, totalBars) {
    var bars = Math.round(clamp(totalBars || 32, 8, 128));
    var profile = getGenreProfile(genreId);
    var isEdm = profile && ['genre-house', 'genre-techno', 'genre-dnb', 'genre-trap'].indexOf(profile.id) >= 0;
    var names = isEdm ? ['Intro', 'Build', 'Drop', 'Breakdown', 'Build 2', 'Drop 2', 'Outro']
      : ['前奏', '主歌', '副歌', '主歌 2', '副歌 2', '橋段', '最終副歌', '尾奏'];
    var weights = isEdm ? [2, 2, 4, 2, 2, 4, 2] : [1, 2, 2, 2, 2, 1, 2, 1];
    var totalWeight = weights.reduce(function (s, w) { return s + w; }, 0);
    var cursor = 0, plan = [];
    names.forEach(function (name, i) {
      var sectionBars = i === names.length - 1 ? bars - cursor : Math.max(2, Math.round(bars * weights[i] / totalWeight / 2) * 2);
      sectionBars = Math.min(sectionBars, bars - cursor);
      if (sectionBars <= 0) return;
      plan.push({
        name: name, startBar: cursor, bars: sectionBars, startBeat: cursor * 4,
        energy: /Drop|副歌/.test(name) ? 1 : (/Build|橋段/.test(name) ? 0.75 : (/Breakdown|主歌/.test(name) ? 0.55 : 0.35))
      });
      cursor += sectionBars;
    });
    return plan;
  }
  function applyArrangementEnergy(project, plan) {
    var copy = deepCopy(project);
    copy.markers = plan.map(function (section, i) {
      return { id: 'marker-arr-' + i, name: section.name, beat: section.startBeat, color: TRACK_COLORS[i % TRACK_COLORS.length] };
    });
    copy.tracks.forEach(function (track) {
      var points = plan.map(function (section) {
        var base = track.volume || 0.8;
        var factor = track.type === 'drum' ? lerp(0.55, 1, section.energy) : lerp(0.75, 1, section.energy);
        return [section.startBeat, clamp01(base * factor)];
      });
      track.automation = mergeAutomation(track.automation, automationCurve('volume', points));
    });
    return copy;
  }
  function addTransitionTrack(project, kind, atBeat, presetId) {
    var copy = deepCopy(project);
    var track = makeTrack('過場音效', 'midi', presetId || 'fx-riser-noise', {
      volume: 0.6, color: '#00bcd4', effectPreset: 'fx-space-echo'
    });
    track.clips.push(makeClip('過場 · ' + kind, Math.max(0, atBeat - 4), 4, transitionNotes(kind, 0, 4), { color: '#00bcd4' }));
    copy.tracks.push(track);
    return copy;
  }
  function recommendPresetsForRole(role, genreId, limit) {
    var roleCategories = {
      bass: ['貝斯'], lead: ['主音'], pad: ['Pad'], keys: ['鍵盤'], strings: ['弦樂'],
      brass: ['銅管'], bells: ['鐘琴'], fx: ['音效'], drums: ['鼓組'], sampler: ['取樣']
    };
    var categories = roleCategories[role] || CATEGORIES;
    var profile = getGenreProfile(genreId);
    var genreTags = profile ? profile.name.split(/[\s/]+/) : [];
    var scored = INSTRUMENT_PRESETS.filter(function (p) { return categories.indexOf(p.category) >= 0; })
      .map(function (p) {
        var score = 0;
        (p.tags || []).forEach(function (tag) {
          genreTags.forEach(function (gt) { if (tag.toLowerCase().indexOf(gt.toLowerCase()) >= 0) score += 3; });
        });
        if (profile) {
          [profile.bassPreset, profile.padPreset, profile.leadPreset, profile.drumPreset].forEach(function (id) {
            if (p.id === id) score += 10;
          });
        }
        return { preset: p, score: score };
      })
      .sort(function (a, b) { return b.score - a.score || a.preset.name.localeCompare(b.preset.name); });
    return scored.slice(0, limit || 8).map(function (entry) { return deepCopy(entry.preset); });
  }

  // ------------------------------------ effect-chain & preset-pack utilities
  function analyzeEffectChain(chain) {
    var normalized = normalizeChain(chain);
    var issues = [], suggestions = [];
    var types = normalized.map(function (e) { return e.type; });
    if (types.indexOf('limiter') >= 0 && types[types.length - 1] !== 'limiter') {
      issues.push('限制器不在鏈尾，後續效果可能再次推高峰值');
      suggestions.push('把 limiter 移到最後');
    }
    if (types.indexOf('reverb') >= 0 && types.indexOf('distortion') > types.indexOf('reverb')) {
      suggestions.push('破音在殘響之後會弄髒尾音，通常先破音再殘響');
    }
    if (types.filter(function (t) { return t === 'compressor'; }).length > 2) {
      issues.push('壓縮器超過兩台，可能壓扁動態');
    }
    var wetness = 0;
    normalized.forEach(function (e) {
      if (e.params.mix != null && ['reverb', 'delay', 'chorus'].indexOf(e.type) >= 0) wetness += e.params.mix;
    });
    if (wetness > 1.4) suggestions.push('濕訊號比例偏高（' + round(wetness, 2) + '），可能糊掉主體');
    var gainDb = 0;
    normalized.forEach(function (e) {
      if (e.type === 'compressor') gainDb += e.params.makeup || 0;
      if (e.type === 'eq') gainDb += ((e.params.lowGain || 0) + (e.params.midGain || 0) + (e.params.highGain || 0)) / 3;
      if (e.type === 'limiter') gainDb += Math.max(0, (e.params.ceiling || 0) - (e.params.threshold || 0)) * 0.4;
    });
    return {
      length: normalized.length, types: types, summary: chainSummary(normalized),
      wetness: round(wetness, 3), estimatedGainDb: round(gainDb, 2),
      issues: issues, suggestions: suggestions, ok: issues.length === 0
    };
  }
  function reorderChainSensibly(chain) {
    var order = { gate: 0, eq: 1, wah: 2, distortion: 3, bitcrush: 3, compressor: 4, chorus: 5, phaser: 5, flanger: 5, tremolo: 6, delay: 7, reverb: 8, vinyl: 9, tape: 9, widener: 10, limiter: 11 };
    return normalizeChain(chain).sort(function (a, b) { return (order[a.type] || 5) - (order[b.type] || 5); });
  }
  function morphEffectChains(a, b, t) {
    var amt = clamp01(t == null ? 0.5 : t);
    var chainA = normalizeChain(a), chainB = normalizeChain(b);
    var byTypeB = {};
    chainB.forEach(function (e) { byTypeB[e.type] = e; });
    var out = chainA.map(function (e) {
      var other = byTypeB[e.type];
      if (!other) return deepCopy(e);
      var params = {};
      for (var k in e.params) {
        params[k] = typeof e.params[k] === 'number' && typeof other.params[k] === 'number'
          ? round(lerp(e.params[k], other.params[k], amt), 5)
          : (amt < 0.5 ? e.params[k] : other.params[k]);
      }
      return { type: e.type, params: params, bypass: false };
    });
    chainB.forEach(function (e) {
      var exists = chainA.some(function (x) { return x.type === e.type; });
      if (!exists && amt > 0.5) out.push(deepCopy(e));
    });
    return normalizeChain(out);
  }
  function diffPresets(a, b) {
    if (!a || !b) return null;
    var diffs = [];
    if (a.kind !== b.kind) diffs.push({ param: 'kind', a: a.kind, b: b.kind });
    if (a.category !== b.category) diffs.push({ param: 'category', a: a.category, b: b.category });
    var pa = a.params || {}, pb = b.params || {};
    var keys = {};
    Object.keys(pa).concat(Object.keys(pb)).forEach(function (k) { keys[k] = true; });
    Object.keys(keys).sort().forEach(function (k) {
      if (JSON.stringify(pa[k]) !== JSON.stringify(pb[k])) {
        diffs.push({ param: k, a: deepCopy(pa[k]), b: deepCopy(pb[k]) });
      }
    });
    return { a: a.id, b: b.id, differences: diffs, count: diffs.length };
  }
  function presetPackExport(presets, packName) {
    var clean = (presets || []).map(sanitizePreset).filter(Boolean);
    return JSON.stringify({
      app: 'kavalan-daw-preset-pack', version: 1, name: packName || '我的預設包',
      exportedAt: 'generated-in-browser', count: clean.length, presets: clean
    }, null, 2);
  }
  function presetPackImport(text) {
    try {
      var parsed = JSON.parse(text);
      var list = Array.isArray(parsed) ? parsed : parsed.presets;
      if (!Array.isArray(list)) return { ok: false, presets: [], errors: ['找不到 presets 陣列'] };
      var presets = [], errors = [];
      list.forEach(function (item, i) {
        var check = validatePreset(item);
        if (check.ok) presets.push(sanitizePreset(item));
        else errors.push('第 ' + (i + 1) + ' 個預設：' + check.errors.join('、'));
      });
      return { ok: presets.length > 0, name: parsed.name || '匯入預設包', presets: presets, errors: errors };
    } catch (e) {
      return { ok: false, presets: [], errors: ['JSON 解析失敗：' + (e && e.message)] };
    }
  }
  function batchMutate(preset, count, amount, seed) {
    var rng = makeRng(seed), out = [];
    for (var i = 0; i < Math.round(clamp(count || 4, 1, 32)); i++) {
      out.push(mutatePreset(preset, amount, Math.floor(rng() * 1e9)));
    }
    return out;
  }
  function presetFamily(baseId, count, seed) {
    var base = getPreset(baseId);
    if (!base) return [];
    var family = [base];
    batchMutate(base, (count || 5) - 1, 0.22, seed).forEach(function (p, i) {
      p.name = base.name + ' · 家族 ' + (i + 2);
      family.push(p);
    });
    return family;
  }
  function repairProject(project) {
    var copy = isObj(project) ? deepCopy(project) : makeProject('修復的專案', {});
    var fixes = [];
    if (copy.app !== 'kavalan-daw') { copy.app = 'kavalan-daw'; fixes.push('補上 app 欄位'); }
    if (!(copy.bpm >= 20 && copy.bpm <= 300)) { copy.bpm = clamp(copy.bpm || 120, 20, 300); fixes.push('夾限 bpm'); }
    if (!Array.isArray(copy.tracks)) { copy.tracks = []; fixes.push('重建 tracks 陣列'); }
    if (!Array.isArray(copy.tempoMap) || !copy.tempoMap.length) {
      copy.tempoMap = [{ beat: 0, bpm: copy.bpm }]; fixes.push('補上 tempoMap');
    }
    if (!copy.master) { copy.master = { volume: 0.85, pan: 0, effects: [] }; fixes.push('補上 master'); }
    if (!copy.loop) { copy.loop = { start: 0, end: 16, enabled: false }; fixes.push('補上 loop'); }
    var seenIds = {};
    copy.tracks.forEach(function (track, ti) {
      if (!track.id || seenIds[track.id]) { track.id = 'track-repaired-' + ti; fixes.push('修復軌道 id'); }
      seenIds[track.id] = true;
      if (['midi', 'drum', 'audio'].indexOf(track.type) < 0) track.type = 'midi';
      if (!track.instrument || KINDS.indexOf(track.instrument.kind) < 0) {
        track.instrument = { kind: 'subtractive', preset: null, params: defaultParams('subtractive') };
        fixes.push('修復軌道「' + track.name + '」樂器');
      } else {
        track.instrument.params = normalizeParams(track.instrument.kind, track.instrument.params);
      }
      track.volume = clamp01(track.volume == null ? 0.8 : track.volume);
      track.pan = clamp(track.pan || 0, -1, 1);
      track.effects = normalizeChain(track.effects || []);
      track.clips = (track.clips || []).map(function (clip) {
        clip.lengthBeats = Math.max(0.25, clip.lengthBeats || 4);
        clip.startBeat = Math.max(0, clip.startBeat || 0);
        clip.notes = (clip.notes || []).map(function (n) {
          return {
            id: n.id || nextId('n'), pitch: clamp(Math.round(n.pitch || 60), 0, 127),
            start: round(Math.max(0, n.start || 0), 4), length: round(Math.max(0.05, n.length || 0.25), 4),
            velocity: clamp(Math.round(n.velocity || 100), 1, 127)
          };
        });
        return clip;
      });
    });
    return { project: copy, fixes: fixes, validation: validateProject(copy) };
  }
  function duplicateTrack(project, trackId, semitones) {
    var copy = deepCopy(project);
    var source = null;
    copy.tracks.forEach(function (t) { if (t.id === trackId) source = t; });
    if (!source) return copy;
    var dup = deepCopy(source);
    dup.id = nextId('track');
    dup.name = source.name + '（複製）';
    dup.clips = dup.clips.map(function (clip) {
      clip.id = nextId('clip');
      clip.notes = cloneNotesWithNewIds(clip.notes);
      if (semitones && dup.type !== 'drum') clip.notes = transposeNotes(clip.notes, semitones);
      return clip;
    });
    copy.tracks.push(dup);
    return copy;
  }
  function applyGrooveToProject(project, grooveId, strength) {
    var copy = deepCopy(project);
    var groove = getGroove(grooveId);
    if (groove) copy.swing = groove.swing;
    copy.tracks.forEach(function (track) {
      track.clips.forEach(function (clip) { clip.notes = applyGroove(clip.notes, grooveId, strength); });
    });
    return copy;
  }
  function quantizeProject(project, grid, strength) {
    var copy = deepCopy(project);
    copy.tracks.forEach(function (track) {
      track.clips.forEach(function (clip) { clip.notes = quantizeNotes(clip.notes, grid, strength); });
    });
    return copy;
  }
  function extractProgressionFromProject(project) {
    // Estimate one chord per bar from all non-drum notes sounding in that bar.
    var length = projectLengthBeats(project), bars = Math.ceil(length / 4), out = [];
    for (var bar = 0; bar < bars; bar++) {
      var pitches = [];
      (project.tracks || []).forEach(function (track) {
        if (track.type === 'drum') return;
        (track.clips || []).forEach(function (clip) {
          (clip.notes || []).forEach(function (n) {
            var abs = clip.startBeat + n.start;
            if (abs >= bar * 4 && abs < (bar + 1) * 4 && n.pitch >= 36 && n.pitch <= 84) pitches.push(n.pitch);
          });
        });
      });
      var chord = pitches.length >= 3 ? detectChord(pitches) : null;
      out.push({ bar: bar, chord: chord ? chord.name : null, confidence: chord ? chord.confidence : 0 });
    }
    return out;
  }
  function searchDemoSongs(query) {
    return DEMO_SONGS.filter(function (d) {
      var text = [d.id, d.name, d.genre, d.description].join(' ').toLowerCase();
      return fuzzyScore(query, text) > 0;
    }).map(deepCopy);
  }
  function searchTemplates(query) {
    return TEMPLATES.filter(function (t) {
      var text = [t.id, t.name, t.genre, t.description].join(' ').toLowerCase();
      return fuzzyScore(query, text) > 0;
    }).map(deepCopy);
  }
  function presetLibraryStats() {
    return {
      instrumentPresets: INSTRUMENT_PRESETS.length,
      effectPresets: EFFECT_PRESETS.length,
      channelStrips: CHANNEL_STRIP_PRESETS.length,
      masterChains: MASTER_CHAIN_PRESETS.length,
      demoSongs: DEMO_SONGS.length,
      templates: TEMPLATES.length,
      progressions: CHORD_PROGRESSIONS.length,
      scales: SCALE_PRESETS.length,
      grooves: GROOVE_PRESETS.length,
      drumPatterns: DRUM_PATTERNS.length,
      genreProfiles: GENRE_PROFILES.length,
      categories: categoryCounts(),
      kinds: kindCounts(),
      tags: allTags().length
    };
  }

  // ------------------------------------------- extra instrument preset pack
  // A second curated pack registered into the same library, leaning into
  // Taiwan-flavoured / cinematic / experimental corners the first pack missed.
  var EXTRA_INSTRUMENT_ROWS = [
    R('bass-taiko-sub', '太鼓次低音', 'modal', '貝斯', [0.3, 0.88, 0.004, 0.9, 0.25, 0.9, 0.15], { materialName: 'membrane', bodySize: 0.97 }, ['太鼓', '電影']),
    R('bass-synthwave', '合成浪潮貝斯', 'subtractive', '貝斯', [0.66, 0.42, 0.006, 0.42, 0.78, 0.2, 0.5], { waveform: 'sawtooth', chorusHint: 1, glide: 0.05 }, ['Synthwave', '復古']),
    R('bass-dub-sine', 'Dub 正弦貝斯', 'subtractive', '貝斯', [0.22, 0.94, 0.01, 0.7, 0.88, 0.4, 0.2], { waveform: 'sine', subLevel: 0.8 }, ['Dub', '雷鬼']),
    R('lead-shakuhachi-ish', '尺八感氣息主音', 'noise', '主音', [0.58, 0.68, 0.08, 0.6, 0.85, 0.5, 0.6], { bandwidth: 0.5, formantAmount: 0.6 }, ['東方', '氣息', '原創音色']),
    R('lead-synthwave', '合成浪潮主音', 'subtractive', '主音', [0.78, 0.4, 0.01, 0.4, 0.85, 0.4, 0.55], { unisonVoices: 4, glide: 0.07 }, ['Synthwave', '80年代']),
    R('lead-chiptune-arp-lead', '晶片琶音主音', 'subtractive', '主音', [0.7, 0.32, 0.002, 0.22, 0.7, 0.1, 0.3], { waveform: 'pulse', pulseWidth: 0.25 }, ['Chiptune']),
    R('lead-vocal-chop', '人聲切片主音', 'sampler', '主音', [0.68, 0.55, 0.01, 0.4, 0.6, 0.35, 0.65], { sampleName: 'choir', formantShift: 4 }, ['人聲', '取樣示意']),
    R('pad-night-market', '夜市霓虹 Pad', 'wavetable', 'Pad', [0.72, 0.55, 0.7, 1.3, 0.8, 2.0, 0.75], { table: 'digital', position: 0.62 }, ['夜市', '霓虹', '原創']),
    R('pad-mountain-mist', '山嵐霧氣 Pad', 'additive', 'Pad', [0.42, 0.82, 1.3, 2.0, 0.85, 3.0, 0.55], { shimmer: 0.45, partialCount: 14 }, ['山', '霧', '氛圍']),
    R('pad-typhoon-drone', '颱風低鳴 Pad', 'noise', 'Pad', [0.28, 0.8, 1.5, 2.4, 0.88, 3.4, 0.7], { noiseType: 'brown', bandpassFreq: 380 }, ['颱風', '自然', '示意']),
    R('pad-synthwave', '合成浪潮 Pad', 'subtractive', 'Pad', [0.68, 0.5, 0.55, 1.0, 0.85, 1.6, 0.7], { unisonVoices: 6, pwmDepth: 0.7 }, ['Synthwave']),
    R('keys-night-piano', '夜晚鋼琴', 'modal', '鍵盤', [0.5, 0.85, 0.005, 1.7, 0.24, 1.2, 0.12], { materialName: 'string', cutoff: 3600 }, ['鋼琴', '夜晚']),
    R('keys-accordion-ish', '手風琴感鍵盤', 'additive', '鍵盤', [0.64, 0.62, 0.05, 0.5, 0.9, 0.35, 0.5], { partialCount: 11, formantAmount: 0.45 }, ['手風琴', '民謠']),
    R('keys-harmonium', '簧風琴', 'additive', '鍵盤', [0.55, 0.78, 0.09, 0.6, 0.92, 0.5, 0.35], { partialCount: 9, oddEvenMix: 0.4 }, ['簧風琴', '冥想']),
    R('str-pipa-ish', '琵琶感撥弦', 'pluck', '弦樂', [0.76, 0.55, 0.002, 0.65, 0.2, 0.5, 0.45], { pickPosition: 0.08, sympathetic: 0.5 }, ['東方', '撥弦', '原創音色']),
    R('str-guzheng-ish', '古箏感滑弦', 'pluck', '弦樂', [0.72, 0.64, 0.002, 1.3, 0.24, 1.0, 0.5], { stringCount: 6, sympathetic: 0.95, glide: 0.06 }, ['東方', '撥弦', '原創音色']),
    R('str-cinematic-spiccato', '電影跳弓弦樂', 'pluck', '弦樂', [0.7, 0.58, 0.003, 0.35, 0.18, 0.3, 0.2], { excitation: 'bow', damping: 0.7 }, ['電影', '弦樂']),
    R('brass-suona-ish', '嗩吶感高亢主音', 'additive', '銅管', [0.88, 0.35, 0.02, 0.4, 0.9, 0.3, 0.55], { partialCount: 18, formantAmount: 0.7, vibratoDepth: 0.4 }, ['東方', '高亢', '原創音色']),
    R('brass-cinematic-swells', '電影銅管漸強', 'subtractive', '銅管', [0.66, 0.6, 0.45, 0.9, 0.9, 0.9, 0.3], { unisonVoices: 5, filterEnvAmount: 0.8 }, ['電影', '銅管']),
    R('bell-wind-chime-tw', '廟宇風鈴', 'modal', '鐘琴', [0.86, 0.45, 0.002, 1.9, 0.1, 1.6, 0.35], { materialName: 'metal', modeCount: 11 }, ['廟宇', '風鈴']),
    R('bell-gamelan-ish', '甘美朗感金屬琴', 'modal', '鐘琴', [0.7, 0.62, 0.003, 1.6, 0.14, 1.3, 0.2], { materialName: 'metal', inharmonicity: 0.6 }, ['東南亞', '金屬', '原創音色']),
    R('bell-crystal-bowl', '水晶缽', 'additive', '鐘琴', [0.78, 0.55, 0.03, 3.2, 0.25, 2.9, 0.3], { partialCount: 8, shimmer: 0.7 }, ['冥想', '水晶']),
    R('fx-mrt-chime-ish', '捷運提示音感', 'fm', '音效', [0.8, 0.5, 0.003, 0.8, 0.2, 0.7, 0.1], { ratio2: 2.0, modIndex1: 1.8 }, ['城市', '提示音', '原創']),
    R('fx-rain-on-tin', '鐵皮屋雨聲', 'noise', '音效', [0.66, 0.55, 0.4, 1.2, 0.8, 1.4, 0.6], { grainDensity: 0.95, bandpassFreq: 3800 }, ['雨', '自然']),
    R('fx-cicada', '夏日蟬鳴', 'noise', '音效', [0.9, 0.35, 0.3, 1.0, 0.85, 1.0, 0.85], { bandpassFreq: 6200, bandwidth: 0.4, sweepRate: 6.5 }, ['夏日', '自然', '示意']),
    R('fx-night-market-amb', '夜市環境紋理', 'sampler', '音效', [0.56, 0.65, 0.5, 1.4, 0.85, 1.8, 0.7], { sampleName: 'taipei-street', loopEnabled: true }, ['夜市', '城市', '取樣示意']),
    R('drums-taiko', '太鼓打擊組', 'drums', '鼓組', [0.42, 0.85, 0.003, 0.9, 0.6, 1.2, 0.2], { kitStyle: 'acoustic', tomPitch: 72, kickDecay: 0.8 }, ['太鼓', '打擊']),
    R('drums-synthwave', '合成浪潮鼓組', 'drums', '鼓組', [0.74, 0.45, 0.002, 0.6, 0.58, 0.7, 0.3], { kitStyle: 'electronic', snareDecay: 0.34, cymbalDecay: 2.4 }, ['Synthwave', '80年代']),
    R('drums-breakbeat', 'Breakbeat 鼓組', 'drums', '鼓組', [0.68, 0.6, 0.002, 0.45, 0.58, 0.5, 0.55], { kitStyle: 'lofi', swing: 0.18 }, ['Breakbeat', '嘻哈']),
    R('samp-night-market', '夜市取樣紋理', 'sampler', '取樣', [0.6, 0.62, 0.3, 1.3, 0.82, 1.6, 0.75], { sampleName: 'taipei-street', loopMode: 'grain', grainSize: 0.22 }, ['夜市', '取樣示意']),
    R('samp-mountain-stream', '山澗溪流取樣', 'sampler', '取樣', [0.54, 0.72, 0.7, 1.8, 0.86, 2.4, 0.8], { sampleName: 'ocean', loopMode: 'grain', grainSize: 0.3 }, ['自然', '取樣示意']),
    R('samp-temple-amb', '廟宇環境取樣', 'sampler', '取樣', [0.52, 0.74, 0.6, 2.0, 0.85, 2.6, 0.6], { sampleName: 'temple-bell', loopMode: 'grain', rootNote: 55 }, ['廟宇', '取樣示意'])
  ];
  EXTRA_INSTRUMENT_ROWS.forEach(function (row) {
    if (presetById[row.id]) return;
    var preset = buildInstrumentPreset(row);
    INSTRUMENT_PRESETS.push(preset);
    presetById[preset.id] = preset;
  });

  // ------------------------------------------------ voicings & comping styles
  function voicingNotes(chord, style, centerMidi) {
    var center = centerMidi || 62;
    var root = chord.root;
    var quality = chord.quality || '';
    var third = root + (chord.minor || /^m/.test(quality) ? 3 : 4);
    var fifth = root + (quality === 'dim' || quality === 'm7b5' ? 6 : 7);
    var seventh = root + (quality.indexOf('maj7') >= 0 || quality === 'maj9' ? 11 : 10);
    var ninth = root + 14, eleventh = root + 17, thirteenth = root + 21;
    var notes;
    switch (style) {
      case 'root-position': notes = chordNotes(root, quality); break;
      case 'shell': notes = [root, third, seventh]; break;
      case 'rootless-a': notes = [third, seventh, ninth]; break;
      case 'rootless-b': notes = [seventh, third + 12, ninth]; break;
      case 'drop2': {
        var close = chordNotes(root, quality);
        if (close.length >= 4) close[close.length - 2] -= 12;
        notes = close; break;
      }
      case 'drop24': {
        var c2 = chordNotes(root, quality);
        if (c2.length >= 4) { c2[c2.length - 2] -= 12; c2[c2.length - 4] -= 12; }
        notes = c2; break;
      }
      case 'quartal': notes = [root, root + 5, root + 10, root + 15]; break;
      case 'cluster': notes = [root, root + 2, third, fifth]; break;
      case 'power': notes = [root - 12, root - 5, root, root + 7]; break;
      case 'open': notes = [root - 12, fifth - 12, third, ninth]; break;
      case 'upper-structure': notes = [third, seventh, eleventh, thirteenth]; break;
      case 'gospel': notes = [root - 12, third, fifth, ninth, thirteenth]; break;
      default: notes = chordNotes(root, quality);
    }
    notes = notes.slice().sort(function (a, b) { return a - b; });
    // Shift the whole voicing toward the requested register.
    var avg = notes.reduce(function (s, n) { return s + n; }, 0) / notes.length;
    var shift = Math.round((center - avg) / 12) * 12;
    return notes.map(function (n) { return clamp(n + shift, 0, 127); });
  }
  var VOICING_STYLES = [
    { id: 'root-position', name: '原位和弦' }, { id: 'shell', name: 'Shell Voicing（根三七）' },
    { id: 'rootless-a', name: '無根 A 型（三七九）' }, { id: 'rootless-b', name: '無根 B 型' },
    { id: 'drop2', name: 'Drop 2' }, { id: 'drop24', name: 'Drop 2&4' },
    { id: 'quartal', name: '四度堆疊' }, { id: 'cluster', name: '音簇' },
    { id: 'power', name: '強力和弦' }, { id: 'open', name: '開放和弦' },
    { id: 'upper-structure', name: '上層結構' }, { id: 'gospel', name: '福音和弦' }
  ];
  function compingNotes(chords, style, opts) {
    var o = opts || {}, notes = [], beatsPerChord = o.beatsPerChord || 4;
    var hitPatterns = {
      'charleston': [0, 2.5], 'reverse-charleston': [1.5, 3], 'four-on-floor': [0, 1, 2, 3],
      'offbeat': [0.5, 1.5, 2.5, 3.5], 'sparse': [0], 'syncopated': [0, 1.5, 2, 3.5],
      'bossa': [0, 1.5, 2.5], 'whole-note': [0]
    };
    var hits = hitPatterns[style] || hitPatterns.charleston;
    chords.forEach(function (ch, i) {
      var voicing = voicingNotes(ch, o.voicing || 'rootless-a', o.center || 62);
      hits.forEach(function (hit, hi) {
        if (hit >= beatsPerChord) return;
        var length = style === 'whole-note' ? beatsPerChord * 0.96 : (o.length || 0.7);
        voicing.forEach(function (p) {
          notes.push(makeNote(p, i * beatsPerChord + hit, length, (o.velocity || 80) + (hi === 0 ? 8 : 0)));
        });
      });
    });
    return notes;
  }
  function arrangeForEnsemble(chords, ensemble) {
    // Split chord tones across named sections with sensible registers.
    var sections = {
      orchestra: [
        { name: '低音提琴 / 大提琴', role: 'bass', octave: -24 },
        { name: '中提琴', role: 'inner-low', octave: -5 },
        { name: '第二小提琴', role: 'inner-high', octave: 0 },
        { name: '第一小提琴', role: 'top', octave: 7 },
        { name: '銅管', role: 'stab', octave: 0 }
      ],
      bigband: [
        { name: '貝斯', role: 'bass', octave: -24 },
        { name: '鋼琴', role: 'comp', octave: 0 },
        { name: '薩克斯風聲部', role: 'inner-high', octave: 0 },
        { name: '小號聲部', role: 'top', octave: 12 },
        { name: '長號聲部', role: 'inner-low', octave: -5 }
      ],
      stringQuartet: [
        { name: '大提琴', role: 'bass', octave: -24 },
        { name: '中提琴', role: 'inner-low', octave: -5 },
        { name: '第二小提琴', role: 'inner-high', octave: 2 },
        { name: '第一小提琴', role: 'top', octave: 12 }
      ]
    }[ensemble] || [];
    return sections.map(function (section) {
      var notes = [];
      chords.forEach(function (ch, i) {
        var voicing = voicingNotes(ch, 'open', 62);
        var picked;
        if (section.role === 'bass') picked = [ch.root - 24];
        else if (section.role === 'top') picked = [voicing[voicing.length - 1] + section.octave - 7];
        else if (section.role === 'inner-low') picked = [voicing[1] + section.octave + 5];
        else if (section.role === 'inner-high') picked = [voicing[voicing.length - 2] + section.octave];
        else if (section.role === 'comp') picked = voicingNotes(ch, 'rootless-a', 62);
        else picked = voicing;
        picked.forEach(function (p) {
          var length = section.role === 'stab' ? 0.8 : 3.9;
          var start = i * 4 + (section.role === 'stab' ? 0 : 0);
          notes.push(makeNote(p, start, length, section.role === 'top' ? 92 : 78));
          if (section.role === 'stab') notes.push(makeNote(p, start + 2, 0.8, 84));
        });
      });
      return { name: section.name, role: section.role, notes: sortNotes(notes) };
    });
  }
  function motifDevelop(phrase, technique, rootMidi, scaleId) {
    var notes = melodyNotes(phrase, rootMidi, scaleId, {});
    var total = phrase.reduce(function (s, item) { return s + item[1]; }, 0);
    switch (technique) {
      case 'sequence-up': return notes.concat(transposeNotes(shiftNotes(cloneNotesWithNewIds(notes), total), 2));
      case 'sequence-down': return notes.concat(transposeNotes(shiftNotes(cloneNotesWithNewIds(notes), total), -2));
      case 'augmentation': return scaleNotesTime(notes, 2, 0);
      case 'diminution': return scaleNotesTime(notes, 0.5, 0);
      case 'fragmentation': {
        var half = notesInRange(notes, 0, total / 2);
        return half.concat(shiftNotes(cloneNotesWithNewIds(half), total / 2),
          transposeNotes(shiftNotes(cloneNotesWithNewIds(half), total), 5));
      }
      case 'inversion': return invertNotes(notes, rootMidi + 7);
      case 'retrograde': return reverseNotes(notes, total);
      case 'call-response': {
        var answer = transposeNotes(shiftNotes(cloneNotesWithNewIds(notes), total), -5);
        return notes.concat(answer);
      }
      default: return notes;
    }
  }
  function euclideanRhythm(pulses, steps, rotation) {
    // Bjorklund algorithm: distribute pulses as evenly as possible.
    var n = Math.round(clamp(steps || 16, 1, 64));
    var k = Math.round(clamp(pulses || 4, 0, n));
    if (k === 0) return new Array(n).fill(0);
    if (k === n) return new Array(n).fill(1);
    var pattern = [], counts = [], remainders = [k];
    var divisor = n - k, level = 0;
    while (true) {
      counts.push(Math.floor(divisor / remainders[level]));
      remainders.push(divisor % remainders[level]);
      divisor = remainders[level];
      level++;
      if (remainders[level] <= 1) break;
    }
    counts.push(divisor);
    function build(lvl) {
      if (lvl === -1) { pattern.push(0); return; }
      if (lvl === -2) { pattern.push(1); return; }
      for (var i = 0; i < counts[lvl]; i++) build(lvl - 1);
      if (remainders[lvl] !== 0) build(lvl - 2);
    }
    build(level);
    var firstOne = pattern.indexOf(1);
    if (firstOne > 0) pattern = pattern.slice(firstOne).concat(pattern.slice(0, firstOne));
    var rot = ((rotation || 0) % n + n) % n;
    return pattern.slice(rot).concat(pattern.slice(0, rot));
  }
  function euclideanDrumNotes(layers, bars) {
    // layers: [{piece:'kick', pulses:4, steps:16, rotation:0, velocity:110}]
    var notes = [], barCount = Math.max(1, bars || 1);
    (layers || []).forEach(function (layer) {
      var rhythm = euclideanRhythm(layer.pulses, layer.steps || 16, layer.rotation || 0);
      var stepBeats = 4 / (layer.steps || 16);
      for (var bar = 0; bar < barCount; bar++) {
        rhythm.forEach(function (hit, i) {
          if (!hit) return;
          notes.push(makeNote(DRUM_PITCHES[layer.piece] || 36, bar * 4 + i * stepBeats, 0.22, layer.velocity || 104));
        });
      }
    });
    return sortNotes(notes);
  }
  function mutateDrumPattern(patternId, amount, seed) {
    var pattern = getDrumPattern(patternId);
    if (!pattern) return null;
    var rng = makeRng(seed), amt = clamp01(amount == null ? 0.2 : amount);
    for (var piece in pattern.steps) {
      var row = pattern.steps[piece].split('');
      for (var i = 0; i < row.length; i++) {
        if (rng() < amt * 0.5) row[i] = row[i] === '.' ? (rng() < 0.25 ? 'o' : 'x') : '.';
      }
      // Keep the backbeat anchors for snare/clap so mutations stay grooveable.
      if (piece === 'snare' || piece === 'clap') { row[4] = 'x'; row[12] = 'x'; }
      if (piece === 'kick') row[0] = 'x';
      pattern.steps[piece] = row.join('');
    }
    pattern.id = pattern.id + '-mut-' + Math.floor(rng() * 1e6).toString(36);
    pattern.name = pattern.name + '（變異）';
    return pattern;
  }
  function combineDrumPatterns(idA, idB, mode) {
    var a = getDrumPattern(idA), b = getDrumPattern(idB);
    if (!a || !b) return null;
    var steps = {};
    var pieces = {};
    Object.keys(a.steps).concat(Object.keys(b.steps)).forEach(function (p) { pieces[p] = true; });
    Object.keys(pieces).forEach(function (piece) {
      var rowA = a.steps[piece] || '................';
      var rowB = b.steps[piece] || '................';
      var out = '';
      for (var i = 0; i < 16; i++) {
        if (mode === 'intersection') out += rowA[i] !== '.' && rowB[i] !== '.' ? 'x' : '.';
        else if (mode === 'xor') out += (rowA[i] !== '.') !== (rowB[i] !== '.') ? 'x' : '.';
        else if (mode === 'alternate-bars') out += rowA[i];
        else out += rowA[i] !== '.' ? rowA[i] : rowB[i];
      }
      steps[piece] = out;
    });
    return { id: 'drumpat-combined', name: a.name + ' + ' + b.name, genre: '混合', steps: steps, stepsPerBar: 16 };
  }

  // ------------------------------------- automation, tempo & mixer utilities
  function lfoAutomationPoints(shape, rateHz, bpm, lengthBeats, depth, center) {
    var points = [], beatsPerCycle = bpm / 60 / Math.max(0.01, rateHz);
    var stepsPerCycle = 16, totalSteps = Math.ceil(lengthBeats / beatsPerCycle * stepsPerCycle);
    for (var i = 0; i <= totalSteps; i++) {
      var beat = i / stepsPerCycle * beatsPerCycle;
      if (beat > lengthBeats) break;
      var phase = (beat / beatsPerCycle) % 1, value;
      if (shape === 'triangle') value = phase < 0.5 ? phase * 2 : 2 - phase * 2;
      else if (shape === 'square') value = phase < 0.5 ? 1 : 0;
      else if (shape === 'saw-up') value = phase;
      else if (shape === 'saw-down') value = 1 - phase;
      else value = 0.5 + 0.5 * Math.sin(phase * Math.PI * 2 - Math.PI / 2);
      points.push([round(beat, 4), round(clamp01((center == null ? 0.5 : center) + (value - 0.5) * (depth == null ? 0.8 : depth)), 4)]);
    }
    return points;
  }
  function filterSweepAutomation(startBeat, lengthBeats, direction, peak) {
    var p = peak == null ? 0.95 : peak;
    if (direction === 'down') {
      return automationCurve('filterCutoff', [[startBeat, p], [startBeat + lengthBeats * 0.7, 0.35], [startBeat + lengthBeats, 0.18]]);
    }
    if (direction === 'up-down') {
      return automationCurve('filterCutoff', [[startBeat, 0.2], [startBeat + lengthBeats / 2, p], [startBeat + lengthBeats, 0.25]]);
    }
    return automationCurve('filterCutoff', [[startBeat, 0.15], [startBeat + lengthBeats * 0.8, p], [startBeat + lengthBeats, p]]);
  }
  function sidechainAutomation(bars, depth, releaseBeats) {
    var points = [], d = depth == null ? 0.55 : depth, rel = releaseBeats || 0.7;
    for (var bar = 0; bar < (bars || 4); bar++) {
      for (var beat = 0; beat < 4; beat++) {
        var t = bar * 4 + beat;
        points.push([t, round(1 - d, 3)]);
        points.push([round(t + rel, 3), 1]);
      }
    }
    return automationCurve('volume', points);
  }
  function fadeAutomation(startBeat, lengthBeats, direction) {
    if (direction === 'out') {
      return automationCurve('volume', [[startBeat, 0.85], [startBeat + lengthBeats * 0.6, 0.5], [startBeat + lengthBeats, 0]]);
    }
    return automationCurve('volume', [[startBeat, 0], [startBeat + lengthBeats * 0.4, 0.55], [startBeat + lengthBeats, 0.85]]);
  }
  function panAutomation(lengthBeats, style) {
    if (style === 'pingpong') {
      var points = [];
      for (var beat = 0; beat <= lengthBeats; beat += 2) points.push([beat, (beat / 2) % 2 === 0 ? 0.15 : 0.85]);
      return automationCurve('pan', points);
    }
    if (style === 'drift') return automationCurve('pan', [[0, 0.35], [lengthBeats / 2, 0.65], [lengthBeats, 0.4]]);
    return automationCurve('pan', [[0, 0.5], [lengthBeats, 0.5]]);
  }
  function beatsToSeconds(beats, bpm) { return round(beats * 60 / (bpm || 120), 4); }
  function secondsToBeats(seconds, bpm) { return round(seconds * (bpm || 120) / 60, 4); }
  function barsToSeconds(bars, bpm, timeSig) {
    return beatsToSeconds(bars * ((timeSig || [4, 4])[0] || 4), bpm);
  }
  function delayTimesForBpm(bpm) {
    var quarterMs = 60000 / (bpm || 120);
    var divisions = [
      ['全音符', 4], ['二分音符', 2], ['附點四分', 1.5], ['四分音符', 1],
      ['附點八分', 0.75], ['八分音符', 0.5], ['八分三連音', 1 / 3],
      ['十六分音符', 0.25], ['三十二分音符', 0.125]
    ];
    return divisions.map(function (d) {
      return { name: d[0], beats: d[1], ms: round(quarterMs * d[1], 2), seconds: round(quarterMs * d[1] / 1000, 4) };
    });
  }
  function tapTempo(timestampsMs) {
    if (!timestampsMs || timestampsMs.length < 2) return null;
    var intervals = [];
    for (var i = 1; i < timestampsMs.length; i++) intervals.push(timestampsMs[i] - timestampsMs[i - 1]);
    intervals.sort(function (a, b) { return a - b; });
    var median = intervals[Math.floor(intervals.length / 2)];
    if (!median || median <= 0) return null;
    return { bpm: round(clamp(60000 / median, 20, 300), 2), taps: timestampsMs.length, medianIntervalMs: median };
  }
  function tempoMapAtBeat(tempoMap, beat) {
    var sorted = (tempoMap || []).slice().sort(function (a, b) { return a.beat - b.beat; });
    var bpm = sorted.length ? sorted[0].bpm : 120;
    sorted.forEach(function (point) { if (beat >= point.beat) bpm = point.bpm; });
    return bpm;
  }
  function beatToTimeWithTempoMap(tempoMap, beat) {
    var sorted = (tempoMap || [{ beat: 0, bpm: 120 }]).slice().sort(function (a, b) { return a.beat - b.beat; });
    var seconds = 0;
    for (var i = 0; i < sorted.length; i++) {
      var segStart = sorted[i].beat;
      var segEnd = i + 1 < sorted.length ? sorted[i + 1].beat : beat;
      var upto = Math.min(beat, segEnd);
      if (upto > segStart) seconds += (upto - segStart) * 60 / sorted[i].bpm;
      if (beat <= segEnd) break;
    }
    return round(seconds, 4);
  }
  function noteFrequencyTable(octave) {
    var base = 12 * ((octave == null ? 4 : octave) + 1);
    return NOTE_NAMES.map(function (name, i) {
      return { name: name + (octave == null ? 4 : octave), midi: base + i, freq: round(midiToFreq(base + i), 2) };
    });
  }
  function suggestGainStaging(project) {
    var roleTargets = { drum: -8, bass: -10, lead: -12, pad: -18, keys: -14, other: -14 };
    function roleOf(track) {
      var name = track.name || '';
      if (track.type === 'drum' || /鼓/.test(name)) return 'drum';
      if (/貝斯|低音/.test(name)) return 'bass';
      if (/主旋律|主音|小號|吉他主/.test(name)) return 'lead';
      if (/Pad|和弦|弦樂/.test(name)) return 'pad';
      if (/鋼琴|鍵盤|電鋼/.test(name)) return 'keys';
      return 'other';
    }
    var suggestions = (project.tracks || []).map(function (track) {
      var role = roleOf(track);
      var targetDb = roleTargets[role];
      var currentDb = round(20 * Math.log10(Math.max(0.001, track.volume || 0.8)), 2);
      return {
        track: track.name, role: role, currentDb: currentDb, targetDb: targetDb,
        suggestedVolume: round(clamp01(Math.pow(10, targetDb / 20)), 3),
        adjustmentDb: round(targetDb - currentDb, 2)
      };
    });
    return { suggestions: suggestions, note: '目標電平為混音起始建議（示意），請依實際聽感調整' };
  }
  function estimateProjectLoudness(project) {
    // Very rough 示意 estimate from note density / velocity / track volumes.
    var energy = 0, notes = 0;
    (project.tracks || []).forEach(function (track) {
      if (track.mute) return;
      (track.clips || []).forEach(function (clip) {
        (clip.notes || []).forEach(function (n) {
          energy += Math.pow((n.velocity || 100) / 127, 2) * (track.volume || 0.8) * Math.min(2, n.length);
          notes++;
        });
      });
    });
    var beats = Math.max(1, projectLengthBeats(project));
    var density = energy / beats;
    var lufs = round(clamp(-32 + Math.log10(density + 0.01) * 14, -40, -6), 2);
    return { estimatedLufs: lufs, notes: notes, density: round(density, 3), note: '粗略示意估計，非實測響度' };
  }
  function panLawGains(pan, law) {
    var p = clamp(pan || 0, -1, 1);
    var angle = (p + 1) * Math.PI / 4;
    if (law === 'linear') return { left: round((1 - p) / 2, 4), right: round((1 + p) / 2, 4) };
    return { left: round(Math.cos(angle), 4), right: round(Math.sin(angle), 4) }; // constant power
  }
  function frequencyToEqBand(freq) {
    var bands = [
      [60, '次低頻（Sub）'], [150, '低頻（Bass）'], [400, '低中頻（溫暖/混濁）'],
      [1000, '中頻（主體）'], [3000, '高中頻（清晰/鼻音）'], [7000, '高頻（存在感）'],
      [14000, '空氣感（Air）'], [20001, '超高頻']
    ];
    for (var i = 0; i < bands.length; i++) if (freq < bands[i][0]) return bands[i][1];
    return '超高頻';
  }

  // -------------------------------------- collections, recents & ratings
  var CURATED_PACKS = [
    { id: 'pack-lofi-bedroom', name: 'LoFi 臥室包', genre: 'LoFi', instruments: ['keys-lofi-piano', 'bass-fm-woody', 'drums-lofi', 'lead-sine-pure', 'samp-vinyl-dust', 'pad-lofi-dusty'], effects: ['fx-keys-lofi', 'fx-drum-lofi', 'fx-master-lofi'], demo: 'demo-lofi', template: 'tpl-lofi', description: '雨天、黑膠與柔和電鋼的一站式組合' },
    { id: 'pack-edm-festival', name: 'EDM 音樂祭包', genre: 'EDM', instruments: ['lead-supersaw', 'bass-sub-deep', 'drums-house', 'pad-string-machine', 'fx-riser-noise', 'brass-synth-stab'], effects: ['fx-lead-aggressive', 'fx-drum-bus-punch', 'fx-master-edm'], demo: 'demo-edm', template: 'tpl-edm', description: 'Drop 前後需要的全部聲音' },
    { id: 'pack-jazz-club', name: '爵士俱樂部包', genre: '爵士', instruments: ['keys-rhodes-bark', 'bass-modal-upright', 'drums-jazz', 'brass-muted', 'bell-vibraphone', 'lead-fm-reed'], effects: ['fx-piano-concert', 'fx-drum-room', 'fx-master-classical'], demo: 'demo-jazz', template: 'tpl-jazz-combo', description: '搖擺、Walking Bass 與弱音小號' },
    { id: 'pack-cinematic', name: '電影配樂包', genre: '電影', instruments: ['str-ensemble-warm', 'brass-epic-hits', 'drums-cinematic', 'pad-dark-cinema', 'bell-tubular', 'fx-impact-boom'], effects: ['fx-strings-hall', 'fx-cathedral', 'fx-master-classical'], demo: 'demo-ambient', template: 'tpl-orchestra', description: '弦樂、銅管重擊與大空間' },
    { id: 'pack-taiwan-folk', name: '山海民謠包（原創）', genre: '民謠', instruments: ['str-guitar-acoustic', 'lead-modal-erhu-ish', 'str-koto-ish', 'samp-flute-phrase', 'bell-wind-chime-tw', 'samp-temple-amb'], effects: ['fx-guitar-clean-chorus', 'fx-lead-delay', 'fx-master-pop'], demo: 'demo-folk-tw', template: 'tpl-band', description: '五聲旋律、木吉他與廟宇風鈴的原創組合' },
    { id: 'pack-chiptune-arcade', name: '街機晶片包', genre: 'Chiptune', instruments: ['lead-square-chiptune', 'bass-square-chip', 'drums-chip', 'fx-coin', 'fx-powerup', 'fx-laser'], effects: ['fx-bitcrush-chiptune', 'fx-master-pop'], demo: 'demo-chiptune', template: 'tpl-chiptune', description: '方波、晶片鼓與遊戲音效' },
    { id: 'pack-ambient-space', name: '星空氛圍包', genre: '氛圍', instruments: ['pad-bright-shimmer', 'pad-deep-space-drone', 'bell-additive-chime', 'lead-theremin', 'samp-ocean-waves', 'pad-noise-ocean'], effects: ['fx-infinite-ambient', 'fx-cathedral', 'fx-master-classical'], demo: 'demo-ambient', template: 'tpl-piano-solo', description: '長殘響、風鈴與海洋紋理' },
    { id: 'pack-rock-garage', name: '車庫搖滾包', genre: '搖滾', instruments: ['lead-pluck-guitar', 'bass-pluck-finger', 'drums-rock', 'keys-organ-farfisa', 'str-guitar-acoustic'], effects: ['fx-guitar-crunch', 'fx-drum-room', 'fx-master-pop'], demo: 'demo-rock', template: 'tpl-band', description: 'Crunch 吉他與原聲鼓組' }
  ];
  function getCuratedPack(id) {
    var found = null;
    CURATED_PACKS.forEach(function (p) { if (p.id === id) found = p; });
    if (!found) return null;
    var copy = deepCopy(found);
    copy.instrumentPresets = found.instruments.map(getPreset).filter(Boolean);
    copy.effectPresets = found.effects.map(getEffectPreset).filter(Boolean);
    copy.demoSong = DEMO_SONGS.filter(function (d) { return d.id === found.demo; })[0] || null;
    copy.template = getTemplate(found.template);
    return copy;
  }
  var RECENTS_KEY = 'daw-preset-recents';
  var RATINGS_KEY = 'daw-preset-ratings';
  var memoryRecents = null;
  var memoryRatings = null;
  function getRecents() {
    if (memoryRecents) return memoryRecents.slice();
    var stored = storageGet(RECENTS_KEY);
    memoryRecents = Array.isArray(stored) ? stored.filter(function (id) { return !!presetById[id]; }) : [];
    return memoryRecents.slice();
  }
  function recordRecent(id) {
    if (!presetById[id]) return getRecents();
    var recents = getRecents().filter(function (x) { return x !== id; });
    recents.unshift(id);
    memoryRecents = recents.slice(0, 24);
    storageSet(RECENTS_KEY, memoryRecents);
    return memoryRecents.slice();
  }
  function recentPresets() { return getRecents().map(getPreset).filter(Boolean); }
  function getRatings() {
    if (memoryRatings) return deepCopy(memoryRatings);
    var stored = storageGet(RATINGS_KEY);
    memoryRatings = isObj(stored) ? stored : {};
    return deepCopy(memoryRatings);
  }
  function ratePreset(id, stars) {
    if (!presetById[id]) return { ok: false, error: '找不到預設' };
    var ratings = getRatings();
    ratings[id] = Math.round(clamp(stars || 0, 0, 5));
    if (ratings[id] === 0) delete ratings[id];
    memoryRatings = ratings;
    storageSet(RATINGS_KEY, ratings);
    return { ok: true, id: id, stars: ratings[id] || 0 };
  }
  function topRatedPresets(limit) {
    var ratings = getRatings();
    return Object.keys(ratings)
      .sort(function (a, b) { return ratings[b] - ratings[a]; })
      .slice(0, limit || 10)
      .map(function (id) { var p = getPreset(id); if (p) p.rating = ratings[id]; return p; })
      .filter(Boolean);
  }
  function browsePresets(opts) {
    var o = opts || {};
    var list = searchPresets(o.query || '', { category: o.category, kind: o.kind, tag: o.tag });
    if (o.favoritesOnly) list = list.filter(function (p) { return isFavorite(p.id); });
    if (o.sort === 'name') list.sort(function (a, b) { return a.name.localeCompare(b.name); });
    if (o.sort === 'category') list.sort(function (a, b) { return a.category.localeCompare(b.category) || a.name.localeCompare(b.name); });
    if (o.sort === 'kind') list.sort(function (a, b) { return a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name); });
    if (o.sort === 'rating') {
      var ratings = getRatings();
      list.sort(function (a, b) { return (ratings[b.id] || 0) - (ratings[a.id] || 0); });
    }
    var pageSize = Math.round(clamp(o.pageSize || 24, 1, 200));
    var page = Math.round(clamp(o.page || 1, 1, 9999));
    var total = list.length;
    var pages = Math.max(1, Math.ceil(total / pageSize));
    page = Math.min(page, pages);
    return {
      items: list.slice((page - 1) * pageSize, page * pageSize),
      total: total, page: page, pages: pages, pageSize: pageSize,
      categories: categoryCounts(), kinds: kindCounts()
    };
  }
  function groupPresetsByCategory() {
    var groups = {};
    CATEGORIES.forEach(function (c) { groups[c] = []; });
    INSTRUMENT_PRESETS.forEach(function (p) { (groups[p.category] = groups[p.category] || []).push(deepCopy(p)); });
    return groups;
  }

  // -------------------------------- audition phrases, lead sheets & practice
  function auditionPhrase(preset) {
    // A short category-appropriate test riff so the preset browser can
    // preview any preset without a full project.
    if (!preset) return [];
    var category = preset.category;
    if (category === '鼓組') return drumPatternNotes('drumpat-pop', 2, { fill: true });
    if (category === '貝斯') {
      return bassClipNotes(realizeProgression('prog-pop-1645', 48, {}), { style: 'syncopated', octave: 1 });
    }
    if (category === 'Pad' || category === '弦樂' || category === '銅管') {
      return chordClipNotes(realizeProgression('prog-pop-6415', 60, {}), {
        style: category === '銅管' ? 'stab' : 'pad', voiceLead: true, velocity: 84
      });
    }
    if (category === '鐘琴' || category === '音效') {
      return melodyNotes([[8, 0.5], [10, 0.5], [12, 1], [10, 0.5], [8, 0.5], [6, 1], [8, 2], [0, 2]], 72, 'major', {});
    }
    if (category === '鍵盤' || category === '取樣') {
      var chords = realizeProgression('prog-lofi-2516', 60, {});
      return chordClipNotes(chords, { style: 'broken', voiceLead: true, velocity: 86 })
        .concat(melodyNotes([[8, 1], [7, 1], [8, 2], [10, 1], [8, 1], [6, 2], [0, 8]], 72, 'major', {}));
    }
    return melodyNotes([[5, 0.5], [6, 0.5], [8, 1], [10, 1], [8, 0.5], [6, 0.5], [5, 1], [3, 1], [5, 2], [0, 4]], 72, 'major', {});
  }
  function auditionProject(presetId) {
    var preset = getPreset(presetId);
    if (!preset) return null;
    resetIds();
    var track = makeTrack(preset.name, preset.category === '鼓組' ? 'drum' : 'midi', preset.id, {
      volume: 0.85, color: '#f1c40f', armed: true
    });
    track.clips.push(makeClip('試聽樂句', 0, 16, auditionPhrase(preset), { color: '#f1c40f' }));
    var project = makeProject('試聽 · ' + preset.name, { bpm: 112, tracks: [track], loop: { start: 0, end: 16, enabled: true } });
    project.auditionPreset = preset.id;
    return project;
  }
  function chordChartText(project) {
    var progression = extractProgressionFromProject(project);
    var lines = ['《' + project.name + '》和弦譜（自動分析，示意）', '速度 ' + project.bpm + ' BPM · 拍號 ' + (project.timeSig || [4, 4]).join('/')];
    for (var i = 0; i < progression.length; i += 4) {
      var row = progression.slice(i, i + 4).map(function (entry) {
        return '| ' + (entry.chord || '—') + ' ';
      }).join('');
      lines.push(row + '|');
    }
    return lines.join('\n');
  }
  function leadSheet(project) {
    var keyCandidates = analyzeProjectKey(project);
    return {
      title: project.name, bpm: project.bpm, timeSig: project.timeSig,
      estimatedKey: keyCandidates[0] || null, keyCandidates: keyCandidates,
      chords: extractProgressionFromProject(project),
      chart: chordChartText(project),
      stats: projectStats(project),
      note: '調性與和弦為自動分析示意，請以聽感確認'
    };
  }
  function flattenProjectEvents(project) {
    // Sorted absolute note events for exporters / renderers in other teams.
    var events = [];
    (project.tracks || []).forEach(function (track, trackIndex) {
      (track.clips || []).forEach(function (clip) {
        var copies = Math.max(1, clip.loopCount || 1);
        for (var copy = 0; copy < copies; copy++) {
          (clip.notes || []).forEach(function (n) {
            if (clip.muted || track.mute) return;
            var startBeat = clip.startBeat + copy * clip.lengthBeats + n.start;
            events.push({
              trackIndex: trackIndex, trackName: track.name, trackType: track.type,
              pitch: n.pitch, startBeat: round(startBeat, 4), lengthBeats: n.length,
              endBeat: round(startBeat + n.length, 4), velocity: n.velocity,
              startSec: round(beatToTimeWithTempoMap(project.tempoMap, startBeat), 4),
              channel: track.type === 'drum' ? 9 : trackIndex % 16
            });
          });
        }
      });
    });
    events.sort(function (a, b) { return a.startBeat - b.startBeat || a.trackIndex - b.trackIndex || a.pitch - b.pitch; });
    return events;
  }
  function metronomeNotes(bars, timeSig, accent) {
    var beatsPerBar = (timeSig || [4, 4])[0] || 4, notes = [];
    for (var bar = 0; bar < (bars || 4); bar++) {
      for (var beat = 0; beat < beatsPerBar; beat++) {
        notes.push(makeNote(beat === 0 && accent !== false ? 88 : 76, bar * beatsPerBar + beat, 0.12, beat === 0 ? 118 : 92));
      }
    }
    return notes;
  }
  function countInProject(bpm, timeSig, presetId) {
    resetIds();
    var beatsPerBar = (timeSig || [4, 4])[0] || 4;
    var track = makeTrack('節拍器', 'drum', presetId || 'drums-chip', { volume: 0.7, color: '#95a5a6' });
    track.clips.push(makeClip('預備拍', 0, beatsPerBar, metronomeNotes(1, timeSig, true)));
    return makeProject('預備拍', { bpm: bpm || 120, timeSig: timeSig || [4, 4], tracks: [track], metronome: { enabled: true, accent: true } });
  }
  function practiceLoop(project, startBar, bars, tempoScale) {
    var copy = deepCopy(project);
    var startBeat = (startBar || 0) * 4, lengthBeats = (bars || 4) * 4;
    copy.name = project.name + '（練習循環）';
    copy.bpm = Math.round(clamp(project.bpm * (tempoScale || 0.75), 20, 300));
    copy.tempoMap = [{ beat: 0, bpm: copy.bpm }];
    copy.loop = { start: 0, end: lengthBeats, enabled: true };
    copy.tracks.forEach(function (track) {
      track.clips = track.clips.filter(function (clip) {
        return clip.startBeat + clip.lengthBeats > startBeat && clip.startBeat < startBeat + lengthBeats;
      }).map(function (clip) {
        clip.startBeat = Math.max(0, clip.startBeat - startBeat);
        return clip;
      });
    });
    copy.markers = [{ id: 'marker-practice', name: '練習起點', beat: 0, color: '#2ecc71' }];
    return copy;
  }
  function earTrainingQuiz(seed, count, level) {
    var rng = makeRng(seed), questions = [];
    var intervals = level === 'advanced' ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
      : level === 'intermediate' ? [2, 3, 4, 5, 7, 9, 12] : [2, 4, 5, 7, 12];
    var qualities = level === 'advanced' ? ['', 'm', 'dim', 'aug', 'maj7', 'm7', '7', 'm7b5']
      : level === 'intermediate' ? ['', 'm', 'maj7', 'm7', '7'] : ['', 'm'];
    for (var i = 0; i < Math.round(clamp(count || 10, 1, 50)); i++) {
      var root = 55 + Math.floor(rng() * 12);
      if (i % 2 === 0) {
        var interval = rngPick(rng, intervals) * (rng() < 0.3 ? -1 : 1);
        questions.push({
          id: 'quiz-' + i, type: 'interval', rootMidi: root, targetMidi: root + interval,
          answer: intervalName(interval), choices: shuffleSeeded(
            [intervalName(interval)].concat(intervals.filter(function (x) { return x !== Math.abs(interval); })
              .slice(0, 3).map(intervalName)), Math.floor(rng() * 1e9)),
          notes: [makeNote(root, 0, 0.9, 104), makeNote(root + interval, 1, 0.9, 104)]
        });
      } else {
        var quality = rngPick(rng, qualities);
        var chord = chordNotes(root, quality);
        questions.push({
          id: 'quiz-' + i, type: 'chord', rootMidi: root, quality: quality,
          answer: CHORD_QUALITIES[quality].name,
          choices: shuffleSeeded([CHORD_QUALITIES[quality].name].concat(
            qualities.filter(function (q) { return q !== quality; }).slice(0, 3)
              .map(function (q) { return CHORD_QUALITIES[q].name; })), Math.floor(rng() * 1e9)),
          notes: chord.map(function (p) { return makeNote(p, 0, 1.8, 96); })
        });
      }
    }
    return { level: level || 'beginner', seed: seed, questions: questions };
  }
  function scalePracticeNotes(rootMidi, scaleId, octaves, pattern) {
    var notes = [], scale = scaleNotes(rootMidi, scaleId, octaves || 2);
    var sequence;
    if (pattern === 'thirds') {
      sequence = [];
      for (var i = 0; i + 2 < scale.length; i++) sequence.push(scale[i], scale[i + 2]);
    } else if (pattern === 'down') sequence = scale.slice().reverse();
    else if (pattern === 'up-down') sequence = scale.concat(scale.slice(1, -1).reverse());
    else sequence = scale;
    sequence.forEach(function (pitch, idx) {
      notes.push(makeNote(pitch, idx * 0.5, 0.46, idx % (getScale(scaleId).intervals.length) === 0 ? 112 : 96));
    });
    return notes;
  }
  function arpeggioPracticeNotes(rootMidi, quality, pattern) {
    var base = chordNotes(rootMidi, quality || '');
    var pool = base.concat(base.map(function (n) { return n + 12; }), [rootMidi + 24]);
    var sequence = pattern === 'down' ? pool.slice().reverse()
      : pattern === 'up-down' ? pool.concat(pool.slice(1, -1).reverse()) : pool;
    return sequence.map(function (pitch, i) { return makeNote(pitch, i * 0.25, 0.23, i % 4 === 0 ? 110 : 94); });
  }

  // -------------------------------------- circle of fifths & song summaries
  var CIRCLE_OF_FIFTHS = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'Db', 'Ab', 'Eb', 'Bb', 'F'];
  function circleOfFifths(keyName) {
    var idx = CIRCLE_OF_FIFTHS.indexOf(keyName);
    if (idx < 0) return null;
    function at(offset) { return CIRCLE_OF_FIFTHS[((idx + offset) % 12 + 12) % 12]; }
    return {
      key: keyName, dominant: at(1), subdominant: at(-1),
      relativeMinor: NOTE_NAMES[(pitchClass(nameToMidi(keyName + '4')) + 9) % 12] + 'm',
      parallelMinor: keyName + 'm', neighbours: [at(-2), at(-1), at(1), at(2)]
    };
  }
  function keySignature(keyRootMidi, mode) {
    // Sharps/flats count for major keys; minor uses relative major.
    var pc = pitchClass(keyRootMidi + (mode === 'minor' ? 3 : 0));
    var table = { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6, 5: -1, 10: -2, 3: -3, 8: -4, 1: -5 };
    var count = table[pc] || 0;
    return {
      sharps: Math.max(0, count), flats: Math.max(0, -count),
      description: count === 0 ? '無升降記號' : (count > 0 ? count + ' 個升記號' : (-count) + ' 個降記號')
    };
  }
  function transposeKeySuggestions(project) {
    var candidates = analyzeProjectKey(project);
    var current = candidates[0];
    if (!current) return [];
    return [-5, -2, 2, 5, 7].map(function (semitones) {
      var newRoot = NOTE_NAMES[(current.rootPc + semitones + 12) % 12];
      return {
        semitones: semitones,
        newKey: newRoot + (current.mode === 'major' ? ' 大調' : ' 小調'),
        reason: semitones > 0 ? '升高讓副歌更有能量' : '降低讓主音更放鬆'
      };
    });
  }
  function songStructureSummary(project) {
    var stats = projectStats(project);
    var markers = (project.markers || []).slice().sort(function (a, b) { return a.beat - b.beat; });
    var sections = markers.map(function (marker, i) {
      var end = i + 1 < markers.length ? markers[i + 1].beat : stats.lengthBeats;
      return {
        name: marker.name, startBeat: marker.beat, bars: (end - marker.beat) / 4,
        durationSec: round(beatsToSeconds(end - marker.beat, project.bpm), 2)
      };
    });
    return {
      name: project.name, genre: project.genre || null, bpm: project.bpm,
      durationSec: stats.durationSec, bars: stats.lengthBars,
      tracks: stats.tracks, notes: stats.notes, sections: sections,
      trackNames: (project.tracks || []).map(function (t) { return t.name; })
    };
  }
  function compareDemoSongs(idA, idB) {
    var a = getDemoSong(idA), b = getDemoSong(idB);
    if (!a || !b) return null;
    var sa = projectStats(a), sb = projectStats(b);
    return {
      a: songStructureSummary(a), b: songStructureSummary(b),
      bpmDiff: sb.bpm - sa.bpm, noteDiff: sb.notes - sa.notes,
      denser: sa.notes / sa.lengthBeats > sb.notes / sb.lengthBeats ? a.name : b.name
    };
  }
  function effectAuditionChain(effectPresetId) {
    var preset = getEffectPreset(effectPresetId);
    if (!preset) return null;
    resetIds();
    var track = makeTrack('效果試聽', 'midi', 'keys-grand-piano', {
      volume: 0.85, color: '#9b59b6', effects: preset.chain
    });
    track.clips.push(makeClip('試聽樂句', 0, 16,
      melodyNotes([[5, 1], [6, 1], [8, 2], [6, 1], [5, 1], [3, 2], [5, 2], [0, 2], [8, 1], [6, 1], [5, 2]], 72, 'major', {})));
    var project = makeProject('效果試聽 · ' + preset.name, { bpm: 108, tracks: [track], loop: { start: 0, end: 16, enabled: true } });
    project.auditionEffect = preset.id;
    return project;
  }

  // ------------------------------------------------------ library self-check
  function selfCheck() {
    var problems = [];
    var seen = {};
    INSTRUMENT_PRESETS.forEach(function (p) {
      if (seen[p.id]) problems.push('樂器預設 id 重複：' + p.id);
      seen[p.id] = true;
      var check = validatePreset(p);
      if (!check.ok) problems.push('樂器預設 ' + p.id + '：' + check.errors.join('、'));
      try { JSON.stringify(p); } catch (e) { problems.push('樂器預設 ' + p.id + ' 無法序列化'); }
    });
    var fxSeen = {};
    EFFECT_PRESETS.forEach(function (p) {
      if (fxSeen[p.id]) problems.push('效果預設 id 重複：' + p.id);
      fxSeen[p.id] = true;
      if (!p.chain.length) problems.push('效果預設 ' + p.id + ' 沒有效果鏈');
      p.chain.forEach(function (e) {
        if (EFFECT_TYPES.indexOf(e.type) < 0) problems.push('效果預設 ' + p.id + ' 含不明類型 ' + e.type);
      });
    });
    DEMO_SONGS.forEach(function (meta) {
      var song = getDemoSong(meta.id);
      var stats = projectStats(song);
      var validation = validateProject(song);
      if (stats.tracks < 3) problems.push('示範歌曲 ' + meta.id + ' 軌道少於 3');
      if (stats.notes <= 50) problems.push('示範歌曲 ' + meta.id + ' 音符不多於 50');
      if (!validation.ok) problems.push('示範歌曲 ' + meta.id + ' 驗證失敗：' + validation.errors.join('、'));
    });
    TEMPLATES.forEach(function (meta) {
      var project = templateProject(meta.id);
      if (!project) problems.push('模板 ' + meta.id + ' 無法建立');
      else if (!validateProject(project).ok) problems.push('模板 ' + meta.id + ' 驗證失敗');
    });
    CURATED_PACKS.forEach(function (pack) {
      pack.instruments.forEach(function (id) {
        if (!presetById[id]) problems.push('精選包 ' + pack.id + ' 引用不存在的樂器 ' + id);
      });
      pack.effects.forEach(function (id) {
        if (!effectPresetById[id]) problems.push('精選包 ' + pack.id + ' 引用不存在的效果 ' + id);
      });
    });
    GENRE_PROFILES.forEach(function (profile) {
      profile.progressions.forEach(function (id) {
        if (!getProgression(id)) problems.push('曲風 ' + profile.id + ' 引用不存在的進行 ' + id);
      });
      [profile.bassPreset, profile.padPreset, profile.leadPreset].forEach(function (id) {
        if (id && !presetById[id]) problems.push('曲風 ' + profile.id + ' 引用不存在的預設 ' + id);
      });
    });
    return {
      ok: problems.length === 0, problems: problems, stats: presetLibraryStats(),
      checkedAt: 'runtime'
    };
  }

  // ---------------------------------------------------------------- exports
  KOS.daw.presets = {
    // Data
    INSTRUMENT_PRESETS: INSTRUMENT_PRESETS,
    EFFECT_PRESETS: EFFECT_PRESETS,
    CHANNEL_STRIP_PRESETS: CHANNEL_STRIP_PRESETS,
    MASTER_CHAIN_PRESETS: MASTER_CHAIN_PRESETS,
    DEMO_SONGS: DEMO_SONGS,
    TEMPLATES: TEMPLATES,
    CHORD_PROGRESSIONS: CHORD_PROGRESSIONS,
    SCALE_PRESETS: SCALE_PRESETS,
    SCALES: SCALES,
    GROOVE_PRESETS: GROOVE_PRESETS,
    DRUM_PATTERNS: DRUM_PATTERNS,
    DRUM_PITCHES: DRUM_PITCHES,
    CATEGORIES: CATEGORIES,
    KINDS: KINDS,
    KIND_NAMES: KIND_NAMES,
    EFFECT_TYPES: EFFECT_TYPES,
    EFFECT_NAMES: EFFECT_NAMES,
    CHORD_QUALITIES: CHORD_QUALITIES,
    // Demo songs / templates
    demoSongs: demoSongs,
    getDemoSong: getDemoSong,
    getTemplate: getTemplate,
    templateProject: templateProject,
    buildDemoSong: function (cfg) { return deepCopy(buildDemoSong(cfg)); },
    // Preset browser
    getPreset: getPreset,
    searchPresets: searchPresets,
    byCategory: byCategory,
    byKind: byKind,
    byTag: byTag,
    allTags: allTags,
    categoryCounts: categoryCounts,
    kindCounts: kindCounts,
    similarPresets: similarPresets,
    randomPreset: randomPreset,
    getEffectPreset: getEffectPreset,
    searchEffectPresets: searchEffectPresets,
    effectChainFor: effectChainFor,
    applyChannelStrip: applyChannelStrip,
    randomEffectChain: randomEffectChain,
    // Favorites / user presets
    getFavorites: getFavorites,
    isFavorite: isFavorite,
    toggleFavorite: toggleFavorite,
    favoritePresets: favoritePresets,
    saveUserPreset: saveUserPreset,
    loadUserPresets: loadUserPresets,
    deleteUserPreset: deleteUserPreset,
    exportPresetJSON: exportPresetJSON,
    importPresetJSON: importPresetJSON,
    exportProjectJSON: exportProjectJSON,
    importProjectJSON: importProjectJSON,
    // Params / effects
    defaultParams: defaultParams,
    normalizeParams: normalizeParams,
    describeParams: describeParams,
    morphPresets: morphPresets,
    mutatePreset: mutatePreset,
    randomParams: randomParams,
    effectDefaults: effectDefaults,
    normalizeEffect: normalizeEffect,
    normalizeChain: normalizeChain,
    chainSummary: chainSummary,
    validatePreset: validatePreset,
    sanitizePreset: sanitizePreset,
    instrumentForTrack: instrumentForTrack,
    // Theory / generation helpers for other DAW teams
    midiToName: midiToName,
    midiToNameZh: midiToNameZh,
    nameToMidi: nameToMidi,
    midiToFreq: midiToFreq,
    freqToMidi: freqToMidi,
    intervalName: intervalName,
    getScale: getScale,
    scaleNotes: scaleNotes,
    scaleDegreeToMidi: scaleDegreeToMidi,
    nearestScaleNote: nearestScaleNote,
    isInScale: isInScale,
    chordNotes: chordNotes,
    chordName: chordName,
    parseRoman: parseRoman,
    progressionChords: progressionChords,
    getProgression: getProgression,
    realizeProgression: realizeProgression,
    randomProgression: randomProgression,
    voiceLead: voiceLead,
    getGroove: getGroove,
    applyGroove: applyGroove,
    getDrumPattern: getDrumPattern,
    drumPatternNotes: drumPatternNotes,
    transposeNotes: transposeNotes,
    quantizeBeat: quantizeBeat,
    humanizeNotes: humanizeNotes,
    // Project builders / analysis
    makeProject: makeProject,
    makeTrack: makeTrack,
    makeClip: makeClip,
    makeNote: makeNote,
    chordClipNotes: chordClipNotes,
    bassClipNotes: bassClipNotes,
    arpClipNotes: arpClipNotes,
    melodyNotes: melodyNotes,
    counterMelodyNotes: counterMelodyNotes,
    strumNotes: strumNotes,
    automationCurve: automationCurve,
    countProjectNotes: countProjectNotes,
    projectLengthBeats: projectLengthBeats,
    projectStats: projectStats,
    validateProject: validateProject,
    transposeProject: transposeProject,
    makeRng: makeRng,
    deepCopy: deepCopy,
    // Note / clip transforms
    sortNotes: sortNotes,
    shiftNotes: shiftNotes,
    scaleNotesTime: scaleNotesTime,
    stretchClip: stretchClip,
    reverseNotes: reverseNotes,
    invertNotes: invertNotes,
    retrogradeInversion: retrogradeInversion,
    quantizeNotes: quantizeNotes,
    legatoNotes: legatoNotes,
    staccatoNotes: staccatoNotes,
    velocityCurveNotes: velocityCurveNotes,
    humanizeClip: humanizeClip,
    transposeClip: transposeClip,
    arpeggiateClip: arpeggiateClip,
    chordifyClip: chordifyClip,
    splitClip: splitClip,
    mergeClips: mergeClips,
    expandLoopedClip: expandLoopedClip,
    thinNotes: thinNotes,
    ornamentNotes: ornamentNotes,
    octaveDoubleNotes: octaveDoubleNotes,
    echoNotes: echoNotes,
    clipStats: clipStats,
    maxPolyphony: maxPolyphony,
    pitchHistogram: pitchHistogram,
    // Analysis & generation
    detectChord: detectChord,
    detectKey: detectKey,
    analyzeProjectKey: analyzeProjectKey,
    suggestScalesForChord: suggestScalesForChord,
    reharmonize: reharmonize,
    harmonizeMelody: harmonizeMelody,
    RHYTHM_PATTERNS: RHYTHM_PATTERNS,
    generateMelody: generateMelody,
    generateBassline: generateBassline,
    generateDrumFill: generateDrumFill,
    transitionNotes: transitionNotes,
    GENRE_PROFILES: GENRE_PROFILES,
    getGenreProfile: getGenreProfile,
    generateSong: generateSong,
    arrangementPlan: arrangementPlan,
    applyArrangementEnergy: applyArrangementEnergy,
    addTransitionTrack: addTransitionTrack,
    recommendPresetsForRole: recommendPresetsForRole,
    // Voicings / comping / ensemble / rhythm
    voicingNotes: voicingNotes,
    VOICING_STYLES: VOICING_STYLES,
    compingNotes: compingNotes,
    arrangeForEnsemble: arrangeForEnsemble,
    motifDevelop: motifDevelop,
    euclideanRhythm: euclideanRhythm,
    euclideanDrumNotes: euclideanDrumNotes,
    mutateDrumPattern: mutateDrumPattern,
    combineDrumPatterns: combineDrumPatterns,
    // Effect-chain & preset-pack utilities
    analyzeEffectChain: analyzeEffectChain,
    reorderChainSensibly: reorderChainSensibly,
    morphEffectChains: morphEffectChains,
    diffPresets: diffPresets,
    presetPackExport: presetPackExport,
    presetPackImport: presetPackImport,
    batchMutate: batchMutate,
    presetFamily: presetFamily,
    repairProject: repairProject,
    duplicateTrack: duplicateTrack,
    applyGrooveToProject: applyGrooveToProject,
    quantizeProject: quantizeProject,
    extractProgressionFromProject: extractProgressionFromProject,
    searchDemoSongs: searchDemoSongs,
    searchTemplates: searchTemplates,
    presetLibraryStats: presetLibraryStats,
    // Automation / tempo / mixer
    lfoAutomationPoints: lfoAutomationPoints,
    filterSweepAutomation: filterSweepAutomation,
    sidechainAutomation: sidechainAutomation,
    fadeAutomation: fadeAutomation,
    panAutomation: panAutomation,
    beatsToSeconds: beatsToSeconds,
    secondsToBeats: secondsToBeats,
    barsToSeconds: barsToSeconds,
    delayTimesForBpm: delayTimesForBpm,
    tapTempo: tapTempo,
    tempoMapAtBeat: tempoMapAtBeat,
    beatToTimeWithTempoMap: beatToTimeWithTempoMap,
    noteFrequencyTable: noteFrequencyTable,
    suggestGainStaging: suggestGainStaging,
    estimateProjectLoudness: estimateProjectLoudness,
    panLawGains: panLawGains,
    frequencyToEqBand: frequencyToEqBand,
    // Collections / recents / ratings / browsing
    CURATED_PACKS: CURATED_PACKS,
    getCuratedPack: getCuratedPack,
    getRecents: getRecents,
    recordRecent: recordRecent,
    recentPresets: recentPresets,
    getRatings: getRatings,
    ratePreset: ratePreset,
    topRatedPresets: topRatedPresets,
    browsePresets: browsePresets,
    groupPresetsByCategory: groupPresetsByCategory,
    // Audition / lead sheet / practice
    auditionPhrase: auditionPhrase,
    auditionProject: auditionProject,
    chordChartText: chordChartText,
    leadSheet: leadSheet,
    flattenProjectEvents: flattenProjectEvents,
    metronomeNotes: metronomeNotes,
    countInProject: countInProject,
    practiceLoop: practiceLoop,
    earTrainingQuiz: earTrainingQuiz,
    scalePracticeNotes: scalePracticeNotes,
    arpeggioPracticeNotes: arpeggioPracticeNotes,
    CIRCLE_OF_FIFTHS: CIRCLE_OF_FIFTHS,
    circleOfFifths: circleOfFifths,
    keySignature: keySignature,
    transposeKeySuggestions: transposeKeySuggestions,
    songStructureSummary: songStructureSummary,
    compareDemoSongs: compareDemoSongs,
    effectAuditionChain: effectAuditionChain,
    selfCheck: selfCheck
  };
})();
