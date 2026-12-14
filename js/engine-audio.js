// WhiskyBoss Everything — 遊戲引擎音訊系統
// 樂理（音名/音階/和弦/進行）、合成音效、音樂音序器、程序生成音樂、空間音訊。
// 純邏輯不依賴 AudioContext，可在 Node vm 測試；無 WebAudio 時引擎為靜音 no-op，
// 但音量/播放狀態仍完整追蹤，方便遊戲邏輯與測試。
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.engine = KOS.engine || {};
  var E = KOS.engine;

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function nowMs() {
    if (typeof performance !== 'undefined' && performance && performance.now) {
      return performance.now();
    }
    return Date.now();
  }
  // 種子隨機（mulberry32）：程序生成音樂可重現
  function makeRng(seed) {
    var s = (seed >>> 0) || 1;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      var t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---------- 音名 / MIDI / 頻率 ----------
  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var NOTE_NAMES_ZH = ['Do', '升 Do', 'Re', '升 Re', 'Mi', 'Fa', '升 Fa',
    'Sol', '升 Sol', 'La', '升 La', 'Si'];
  var LETTER_SEMITONES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  var A4_MIDI = 69;
  var A4_FREQ = 440;
  function midiToFreq(midi, a4) {
    return (a4 || A4_FREQ) * Math.pow(2, (midi - A4_MIDI) / 12);
  }
  function freqToMidi(freq, a4) {
    if (!isNum(freq) || freq <= 0) return NaN;
    return A4_MIDI + 12 * Math.log2(freq / (a4 || A4_FREQ));
  }
  function midiToNoteName(midi, withOctave) {
    var m = Math.round(midi);
    var name = NOTE_NAMES[((m % 12) + 12) % 12];
    if (withOctave === false) return name;
    return name + (Math.floor(m / 12) - 1);
  }
  // 'C4'、'F#3'、'Bb5'、'C-1' → MIDI；無法解析回 null
  function noteNameToMidi(name) {
    if (isNum(name)) return Math.round(name);
    var m = /^([A-Ga-g])([#b♯♭]?)(-?\d+)?$/.exec(String(name || '').trim());
    if (!m) return null;
    var semi = LETTER_SEMITONES[m[1].toUpperCase()];
    if (m[2] === '#' || m[2] === '♯') semi += 1;
    if (m[2] === 'b' || m[2] === '♭') semi -= 1;
    var octave = m[3] === undefined ? 4 : parseInt(m[3], 10);
    return (octave + 1) * 12 + semi;
  }
  function noteToFreq(name, a4) {
    var midi = noteNameToMidi(name);
    return midi === null ? NaN : midiToFreq(midi, a4);
  }
  function centsBetween(freqA, freqB) {
    return 1200 * Math.log2(freqB / freqA);
  }
  function transpose(midi, semitones) { return midi + semitones; }
  var INTERVAL_NAMES = ['完全一度', '小二度', '大二度', '小三度', '大三度',
    '完全四度', '增四度/減五度', '完全五度', '小六度', '大六度',
    '小七度', '大七度', '完全八度'];
  function intervalName(semitones) {
    var s = Math.abs(Math.round(semitones));
    if (s <= 12) return INTERVAL_NAMES[s];
    var oct = Math.floor(s / 12);
    return oct + ' 個八度又 ' + INTERVAL_NAMES[s % 12];
  }

  // ---------- 音階 ----------
  var SCALES = {
    major: { label: '大調', steps: [0, 2, 4, 5, 7, 9, 11] },
    naturalMinor: { label: '自然小調', steps: [0, 2, 3, 5, 7, 8, 10] },
    harmonicMinor: { label: '和聲小調', steps: [0, 2, 3, 5, 7, 8, 11] },
    melodicMinor: { label: '旋律小調', steps: [0, 2, 3, 5, 7, 9, 11] },
    dorian: { label: '多利安', steps: [0, 2, 3, 5, 7, 9, 10] },
    phrygian: { label: '弗里吉安', steps: [0, 1, 3, 5, 7, 8, 10] },
    lydian: { label: '利地安', steps: [0, 2, 4, 6, 7, 9, 11] },
    mixolydian: { label: '混合利地安', steps: [0, 2, 4, 5, 7, 9, 10] },
    locrian: { label: '洛克里安', steps: [0, 1, 3, 5, 6, 8, 10] },
    majorPentatonic: { label: '大調五聲音階', steps: [0, 2, 4, 7, 9] },
    minorPentatonic: { label: '小調五聲音階', steps: [0, 3, 5, 7, 10] },
    blues: { label: '藍調音階', steps: [0, 3, 5, 6, 7, 10] },
    wholeTone: { label: '全音音階', steps: [0, 2, 4, 6, 8, 10] },
    chromatic: { label: '半音階', steps: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
    hirajoshi: { label: '平調子（日式）', steps: [0, 2, 3, 7, 8] },
    inScale: { label: '陰音階（日式）', steps: [0, 1, 5, 7, 8] },
    hungarianMinor: { label: '匈牙利小調', steps: [0, 2, 3, 6, 7, 8, 11] },
    doubleHarmonic: { label: '雙和聲（拜占庭）', steps: [0, 1, 4, 5, 7, 8, 11] }
  };
  function scaleSteps(name) {
    return (SCALES[name] || SCALES.major).steps;
  }
  // root 可為 MIDI 或音名；回傳跨 octaves 個八度的 MIDI 陣列（含頂端主音）
  function scaleNotes(root, scaleName, octaves) {
    var rootMidi = noteNameToMidi(root);
    if (rootMidi === null) rootMidi = 60;
    var steps = scaleSteps(scaleName);
    var out = [];
    var oct = Math.max(1, octaves || 1);
    for (var o = 0; o < oct; o++) {
      for (var i = 0; i < steps.length; i++) out.push(rootMidi + o * 12 + steps[i]);
    }
    out.push(rootMidi + oct * 12);
    return out;
  }
  function isInScale(midi, root, scaleName) {
    var rootMidi = noteNameToMidi(root);
    if (rootMidi === null) rootMidi = 60;
    var pc = ((Math.round(midi) - rootMidi) % 12 + 12) % 12;
    return scaleSteps(scaleName).indexOf(pc) >= 0;
  }
  // 把任意音高吸附到最近的音階音（平手取較低，聽感較穩）
  function quantizeToScale(midi, root, scaleName) {
    if (isInScale(midi, root, scaleName)) return Math.round(midi);
    for (var d = 1; d <= 6; d++) {
      if (isInScale(midi - d, root, scaleName)) return Math.round(midi) - d;
      if (isInScale(midi + d, root, scaleName)) return Math.round(midi) + d;
    }
    return Math.round(midi);
  }
  // 音階級數（1 起算，可超出一個八度）→ MIDI
  function scaleDegree(root, scaleName, degree) {
    var rootMidi = noteNameToMidi(root);
    if (rootMidi === null) rootMidi = 60;
    var steps = scaleSteps(scaleName);
    var idx = degree - 1;
    var oct = Math.floor(idx / steps.length);
    var within = ((idx % steps.length) + steps.length) % steps.length;
    return rootMidi + oct * 12 + steps[within];
  }

  // ---------- 和弦 ----------
  var CHORDS = {
    major: { label: '大三和弦', suffix: '', steps: [0, 4, 7] },
    minor: { label: '小三和弦', suffix: 'm', steps: [0, 3, 7] },
    dim: { label: '減三和弦', suffix: 'dim', steps: [0, 3, 6] },
    aug: { label: '增三和弦', suffix: 'aug', steps: [0, 4, 8] },
    sus2: { label: '掛二和弦', suffix: 'sus2', steps: [0, 2, 7] },
    sus4: { label: '掛四和弦', suffix: 'sus4', steps: [0, 5, 7] },
    maj7: { label: '大七和弦', suffix: 'maj7', steps: [0, 4, 7, 11] },
    dom7: { label: '屬七和弦', suffix: '7', steps: [0, 4, 7, 10] },
    min7: { label: '小七和弦', suffix: 'm7', steps: [0, 3, 7, 10] },
    minMaj7: { label: '小大七和弦', suffix: 'mMaj7', steps: [0, 3, 7, 11] },
    halfDim7: { label: '半減七和弦', suffix: 'm7b5', steps: [0, 3, 6, 10] },
    dim7: { label: '減七和弦', suffix: 'dim7', steps: [0, 3, 6, 9] },
    add9: { label: '加九和弦', suffix: 'add9', steps: [0, 4, 7, 14] },
    major6: { label: '大六和弦', suffix: '6', steps: [0, 4, 7, 9] },
    minor6: { label: '小六和弦', suffix: 'm6', steps: [0, 3, 7, 9] },
    power: { label: '強力和弦', suffix: '5', steps: [0, 7, 12] }
  };
  function chordNotes(root, type, inversion) {
    var rootMidi = noteNameToMidi(root);
    if (rootMidi === null) rootMidi = 60;
    var steps = (CHORDS[type] || CHORDS.major).steps.slice();
    var notes = steps.map(function (s) { return rootMidi + s; });
    var inv = inversion || 0;
    for (var i = 0; i < inv; i++) {
      var n = notes.shift();
      notes.push(n + 12);
    }
    return notes;
  }
  function chordName(root, type) {
    var rootMidi = noteNameToMidi(root);
    var base = rootMidi === null ? String(root) : midiToNoteName(rootMidi, false);
    return base + (CHORDS[type] || CHORDS.major).suffix;
  }
  // 解析和弦符號 'Am7'、'F#maj7'、'Bb'、'G7'、'Dsus4' → {root, type, notes}
  function parseChordSymbol(symbol) {
    var m = /^([A-Ga-g][#b]?)(.*)$/.exec(String(symbol || '').trim());
    if (!m) return null;
    var suffix = m[2] || '';
    var type = null;
    for (var k in CHORDS) {
      if (CHORDS[k].suffix === suffix) { type = k; break; }
    }
    if (!type) {
      var aliases = { min: 'minor', m: 'minor', maj: 'major', M7: 'maj7', '': 'major' };
      type = aliases[suffix] || null;
    }
    if (!type) return null;
    var rootMidi = noteNameToMidi(m[1] + '4');
    return {
      root: m[1], rootMidi: rootMidi, type: type,
      name: chordName(m[1], type),
      notes: chordNotes(rootMidi, type)
    };
  }
  // 羅馬數字級數 → 和弦（依調性音階取三度疊置）：'I','vi','IV','V7','ii'…
  function romanToChord(roman, keyRoot, scaleName) {
    var m = /^([b#]?)([ivIV]+)(7|maj7|dim|aug|sus4|sus2)?$/.exec(String(roman || '').trim());
    if (!m) return null;
    var numerals = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7 };
    var degree = numerals[m[2].toLowerCase()];
    if (!degree) return null;
    var isUpper = m[2] === m[2].toUpperCase();
    var rootMidi = scaleDegree(keyRoot, scaleName || 'major', degree);
    if (m[1] === 'b') rootMidi -= 1;
    if (m[1] === '#') rootMidi += 1;
    var type;
    if (m[3] === '7') type = isUpper ? 'dom7' : 'min7';
    else if (m[3]) type = m[3] === 'dim' ? 'dim' : (m[3] === 'aug' ? 'aug' : m[3]);
    else type = isUpper ? 'major' : 'minor';
    return {
      roman: roman, degree: degree, rootMidi: rootMidi, type: type,
      name: chordName(rootMidi, type), notes: chordNotes(rootMidi, type)
    };
  }
  var PROGRESSIONS = {
    pop: { label: '流行進行 I–V–vi–IV', chords: ['I', 'V', 'vi', 'IV'] },
    royalRoad: { label: '王道進行 IV–V–iii–vi', chords: ['IV', 'V', 'iii', 'vi'] },
    canon: { label: '卡農進行', chords: ['I', 'V', 'vi', 'iii', 'IV', 'I', 'IV', 'V'] },
    dooWop: { label: '50 年代進行 I–vi–IV–V', chords: ['I', 'vi', 'IV', 'V'] },
    minorEpic: { label: '史詩小調 i–VI–III–VII', chords: ['i', 'VI', 'III', 'VII'] },
    andalusian: { label: '安達盧西亞 i–VII–VI–V', chords: ['i', 'VII', 'VI', 'V'] },
    jazz251: { label: '爵士 ii–V–I', chords: ['ii7', 'V7', 'Imaj7'] },
    blues12: {
      label: '十二小節藍調',
      chords: ['I7', 'I7', 'I7', 'I7', 'IV7', 'IV7', 'I7', 'I7', 'V7', 'IV7', 'I7', 'V7']
    },
    adventure: { label: '冒險進行 I–IV–V–I', chords: ['I', 'IV', 'V', 'I'] },
    mystery: { label: '神秘進行 i–iv–VI–V', chords: ['i', 'iv', 'VI', 'V'] },
    dreamy: { label: '夢幻進行 Imaj7–iii7–IVmaj7–V7', chords: ['Imaj7', 'iii7', 'IVmaj7', 'V7'] }
  };
  function progressionChords(name, keyRoot, scaleName) {
    var p = PROGRESSIONS[name];
    if (!p) return [];
    return p.chords.map(function (r) {
      return romanToChord(r, keyRoot || 'C4', scaleName);
    }).filter(Boolean);
  }
  // 五度圈：由 C 起順時針
  var CIRCLE_OF_FIFTHS = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'Db', 'Ab', 'Eb', 'Bb', 'F'];
  function keySignature(root) {
    var idx = CIRCLE_OF_FIFTHS.indexOf(String(root).replace(/\d+$/, ''));
    if (idx < 0) return null;
    var sharps = idx <= 6 ? idx : 0;
    var flats = idx > 6 ? 12 - idx : 0;
    return {
      root: CIRCLE_OF_FIFTHS[idx], sharps: sharps, flats: flats,
      relativeMinor: midiToNoteName(noteNameToMidi(CIRCLE_OF_FIFTHS[idx] + '4') + 9, false) + 'm'
    };
  }

  // ---------- 包絡與空間音訊（純數學） ----------
  // ADSR 在時間 t（秒）的增益值；供合成與測試共用。
  function adsrGain(t, env) {
    env = env || {};
    var a = env.attack || 0.005, d = env.decay || 0.08;
    var s = env.sustain !== undefined ? env.sustain : 0.6;
    var r = env.release || 0.12;
    var hold = env.hold || 0;
    if (t < 0) return 0;
    if (t < a) return t / a;
    t -= a;
    if (t < d) return 1 - (1 - s) * (t / d);
    t -= d;
    if (t < hold) return s;
    t -= hold;
    if (t < r) return s * (1 - t / r);
    return 0;
  }
  function adsrDuration(env) {
    env = env || {};
    return (env.attack || 0.005) + (env.decay || 0.08) +
      (env.hold || 0) + (env.release || 0.12);
  }
  // 空間音訊：聽者位置/朝向 + 音源位置 → 音量與左右聲道平衡。
  // 等功率平移（equal-power panning），距離衰減可選 inverse/linear/exponential。
  function spatialize(listener, source, opts) {
    opts = opts || {};
    var dx = source.x - listener.x;
    var dy = source.y - listener.y;
    var dist = Math.hypot(dx, dy);
    var refDist = opts.refDistance || 1;
    var maxDist = opts.maxDistance || 32;
    var rolloff = opts.rolloff || 1;
    var model = opts.model || 'inverse';
    var volume;
    if (model === 'linear') {
      volume = clamp(1 - rolloff * (dist - refDist) / Math.max(1, maxDist - refDist), 0, 1);
    } else if (model === 'exponential') {
      volume = Math.pow(clamp(refDist / Math.max(refDist, dist), 0, 1), rolloff);
    } else {
      volume = refDist / (refDist + rolloff * Math.max(0, dist - refDist));
    }
    if (dist > maxDist && opts.hardCutoff) volume = 0;
    // 相對方位：listener.angle 為朝向（弧度，0=右、逆時針為正的數學座標；
    // 遊戲螢幕座標 y 向下時傳入 opts.screenCoords 會翻轉）
    var worldAngle = Math.atan2(opts.screenCoords ? -dy : dy, dx);
    var facing = listener.angle || 0;
    var rel = worldAngle - facing;
    while (rel > Math.PI) rel -= Math.PI * 2;
    while (rel < -Math.PI) rel += Math.PI * 2;
    var pan = clamp(Math.sin(rel), -1, 1);
    if (opts.panStrength !== undefined) pan *= clamp(opts.panStrength, 0, 1);
    var panAngle = (pan + 1) * Math.PI / 4;
    return {
      distance: dist, volume: clamp(volume, 0, 1), pan: pan,
      leftGain: Math.cos(panAngle) * volume,
      rightGain: Math.sin(panAngle) * volume,
      relativeAngle: rel,
      // 都卜勒近似：需音源/聽者速度（單位/秒），音速預設 343
      doppler: dopplerFactor(listener, source, opts.speedOfSound || 343)
    };
  }
  function dopplerFactor(listener, source, speedOfSound) {
    if (!source.vx && !source.vy && !listener.vx && !listener.vy) return 1;
    var dx = source.x - listener.x, dy = source.y - listener.y;
    var dist = Math.hypot(dx, dy);
    if (dist === 0) return 1;
    var ux = dx / dist, uy = dy / dist;
    var srcToward = -((source.vx || 0) * ux + (source.vy || 0) * uy);
    var lisToward = (listener.vx || 0) * ux + (listener.vy || 0) * uy;
    var c = speedOfSound || 343;
    return clamp((c + lisToward) / Math.max(1, c - srcToward), 0.5, 2);
  }
  // 分貝 ↔ 線性增益
  function dbToGain(db) { return Math.pow(10, db / 20); }
  function gainToDb(gain) { return gain <= 0 ? -Infinity : 20 * Math.log10(gain); }

  // ---------- 合成音效預設 ----------
  // 每個音效是一串「聲音事件」配方：osc（波形+頻率滑音）或 noise（噪聲+濾波），
  // 含延遲、時長、包絡、增益。playSfx 依 pitch/volume 參數變化渲染。
  function osc(wave, f0, f1, dur, opts) {
    opts = opts || {};
    return {
      kind: 'osc', wave: wave, freq: f0, freqEnd: f1 === undefined ? f0 : f1,
      dur: dur, delay: opts.delay || 0, gain: opts.gain || 0.5,
      env: opts.env || null, curve: opts.curve || 'exp'
    };
  }
  function noise(dur, opts) {
    opts = opts || {};
    return {
      kind: 'noise', dur: dur, delay: opts.delay || 0,
      gain: opts.gain || 0.5, env: opts.env || null,
      filter: opts.filter || 'lowpass',
      filterFreq: opts.filterFreq || 1200,
      filterFreqEnd: opts.filterFreqEnd || opts.filterFreq || 1200,
      q: opts.q || 0.8
    };
  }
  function arpNotes(wave, notes, stepDur, noteDur, gain) {
    return notes.map(function (n, i) {
      return osc(wave, noteToFreq(n), noteToFreq(n), noteDur,
        { delay: i * stepDur, gain: gain || 0.4 });
    });
  }
  var SFX_PRESETS = {
    jump: { label: '跳躍', events: [osc('square', 300, 720, 0.16, { gain: 0.32 })] },
    doubleJump: {
      label: '二段跳',
      events: [osc('square', 420, 980, 0.14, { gain: 0.3 }),
        osc('triangle', 840, 1400, 0.12, { delay: 0.05, gain: 0.2 })]
    },
    coin: {
      label: '金幣',
      events: [osc('square', noteToFreq('B5'), noteToFreq('B5'), 0.07, { gain: 0.3 }),
        osc('square', noteToFreq('E6'), noteToFreq('E6'), 0.32, { delay: 0.07, gain: 0.3 })]
    },
    gem: {
      label: '寶石',
      events: arpNotes('sine', ['E6', 'G#6', 'B6', 'E7'], 0.05, 0.22, 0.28)
    },
    powerup: {
      label: '強化',
      events: arpNotes('square', ['C5', 'E5', 'G5', 'C6', 'E6', 'G6'], 0.06, 0.16, 0.3)
    },
    explosion: {
      label: '爆炸',
      events: [noise(0.7, { gain: 0.9, filterFreq: 900, filterFreqEnd: 60 }),
        osc('sine', 140, 32, 0.6, { gain: 0.8 })]
    },
    laser: {
      label: '雷射',
      events: [osc('sawtooth', 1500, 180, 0.18, { gain: 0.28 })]
    },
    shoot: {
      label: '射擊',
      events: [noise(0.12, { gain: 0.55, filter: 'highpass', filterFreq: 700 }),
        osc('square', 880, 220, 0.09, { gain: 0.25 })]
    },
    hit: {
      label: '命中',
      events: [noise(0.09, { gain: 0.6, filterFreq: 2400, filterFreqEnd: 500 }),
        osc('triangle', 220, 90, 0.1, { gain: 0.5 })]
    },
    hurt: {
      label: '受傷',
      events: [osc('sawtooth', 380, 140, 0.22, { gain: 0.36 }),
        osc('square', 190, 90, 0.22, { gain: 0.2 })]
    },
    select: { label: '選擇', events: [osc('square', 880, 880, 0.05, { gain: 0.2 })] },
    confirm: {
      label: '確認',
      events: arpNotes('square', ['E5', 'A5'], 0.06, 0.12, 0.26)
    },
    cancel: {
      label: '取消',
      events: arpNotes('square', ['A4', 'E4'], 0.06, 0.12, 0.24)
    },
    error: {
      label: '錯誤',
      events: [osc('square', 160, 140, 0.14, { gain: 0.3 }),
        osc('square', 160, 130, 0.16, { delay: 0.16, gain: 0.3 })]
    },
    footstep: {
      label: '腳步',
      events: [noise(0.07, { gain: 0.22, filterFreq: 500, filterFreqEnd: 180 })]
    },
    splash: {
      label: '水花',
      events: [noise(0.4, { gain: 0.5, filterFreq: 2600, filterFreqEnd: 500, q: 1.4 }),
        osc('sine', 500, 180, 0.25, { gain: 0.14 })]
    },
    swordSwing: {
      label: '揮劍',
      events: [noise(0.16, {
        gain: 0.42, filter: 'bandpass', filterFreq: 900, filterFreqEnd: 3400, q: 2.2
      })]
    },
    swordHit: {
      label: '劍擊',
      events: [noise(0.1, { gain: 0.5, filter: 'highpass', filterFreq: 2500 }),
        osc('square', 2400, 1900, 0.14, { gain: 0.14 }),
        osc('triangle', 300, 120, 0.12, { gain: 0.4 })]
    },
    magic: {
      label: '魔法',
      events: arpNotes('sine', ['C6', 'Eb6', 'G6', 'Bb6', 'C7'], 0.05, 0.3, 0.26)
        .concat([noise(0.35, {
          gain: 0.1, filter: 'bandpass', filterFreq: 1800, filterFreqEnd: 4200, q: 3
        })])
    },
    heal: {
      label: '治療',
      events: arpNotes('sine', ['C5', 'G5', 'C6'], 0.09, 0.4, 0.3)
    },
    levelup: {
      label: '升級',
      events: arpNotes('square', ['C5', 'E5', 'G5', 'C6'], 0.09, 0.22, 0.32)
        .concat(arpNotes('triangle', ['E6', 'G6'], 0.09, 0.4, 0.24)
          .map(function (e) { e.delay += 0.36; return e; }))
    },
    gameover: {
      label: '遊戲結束',
      events: arpNotes('triangle', ['C5', 'B4', 'Bb4', 'A4'], 0.24, 0.3, 0.36)
        .concat([osc('triangle', noteToFreq('G4'), noteToFreq('G4'), 0.8,
          { delay: 0.96, gain: 0.36 })])
    },
    victory: {
      label: '勝利',
      events: arpNotes('square', ['C5', 'C5', 'C5', 'C5', 'G#4', 'Bb4', 'C5'], 0.13, 0.16, 0.3)
    },
    door: {
      label: '開門',
      events: [osc('sawtooth', 90, 65, 0.35, { gain: 0.22 }),
        noise(0.3, { gain: 0.14, filterFreq: 700, filterFreqEnd: 300 })]
    },
    chest: {
      label: '寶箱',
      events: [osc('triangle', 180, 120, 0.12, { gain: 0.4 })]
        .concat(arpNotes('square', ['G5', 'C6', 'E6', 'G6'], 0.07, 0.26, 0.28)
          .map(function (e) { e.delay += 0.14; return e; }))
    },
    potion: {
      label: '藥水',
      events: [osc('sine', 600, 1100, 0.12, { gain: 0.26 }),
        osc('sine', 900, 1500, 0.12, { delay: 0.1, gain: 0.22 }),
        noise(0.2, { delay: 0.05, gain: 0.08, filter: 'highpass', filterFreq: 4000 })]
    },
    bow: {
      label: '弓箭',
      events: [noise(0.08, {
        gain: 0.4, filter: 'bandpass', filterFreq: 1600, filterFreqEnd: 500, q: 1.6
      }), osc('triangle', 700, 260, 0.1, { gain: 0.2 })]
    },
    thunder: {
      label: '雷聲',
      events: [noise(0.18, { gain: 0.85, filter: 'highpass', filterFreq: 900 }),
        noise(1.6, { delay: 0.08, gain: 0.7, filterFreq: 420, filterFreqEnd: 55 })]
    },
    bounce: {
      label: '彈跳',
      events: [osc('sine', 240, 520, 0.12, { gain: 0.4, curve: 'lin' })]
    },
    breakBlock: {
      label: '破壞方塊',
      events: [noise(0.16, { gain: 0.55, filterFreq: 1600, filterFreqEnd: 300 })]
    },
    dash: {
      label: '衝刺',
      events: [noise(0.2, {
        gain: 0.34, filter: 'bandpass', filterFreq: 500, filterFreqEnd: 2600, q: 1.8
      })]
    },
    teleport: {
      label: '傳送',
      events: [osc('sine', 300, 1800, 0.3, { gain: 0.28 }),
        osc('sine', 1800, 400, 0.28, { delay: 0.26, gain: 0.22 })]
    },
    alarm: {
      label: '警報',
      events: [osc('square', 980, 980, 0.12, { gain: 0.24 }),
        osc('square', 740, 740, 0.12, { delay: 0.14, gain: 0.24 }),
        osc('square', 980, 980, 0.12, { delay: 0.28, gain: 0.24 })]
    }
  };
  function sfxNames() { return Object.keys(SFX_PRESETS); }
  // 依參數變化產生實際事件清單（純函數）：pitch 為半音偏移、volume 增益倍率、
  // variation 0..1 隨機音高抖動幅度（需 rng 以保持可測）。
  function renderSfxEvents(name, opts) {
    var preset = SFX_PRESETS[name];
    if (!preset) return null;
    opts = opts || {};
    var semis = (opts.pitch || 0);
    if (opts.variation) {
      var rng = opts.rng || Math.random;
      semis += (rng() * 2 - 1) * opts.variation * 2;
    }
    var freqMul = Math.pow(2, semis / 12);
    var vol = opts.volume !== undefined ? opts.volume : 1;
    var rate = opts.rate || 1;
    return preset.events.map(function (ev) {
      var copy = {};
      for (var k in ev) copy[k] = ev[k];
      copy.delay = ev.delay / rate;
      copy.dur = ev.dur / rate;
      copy.gain = clamp(ev.gain * vol, 0, 1.5);
      if (ev.kind === 'osc') {
        copy.freq = ev.freq * freqMul;
        copy.freqEnd = ev.freqEnd * freqMul;
      } else {
        copy.filterFreq = ev.filterFreq * freqMul;
        copy.filterFreqEnd = ev.filterFreqEnd * freqMul;
      }
      return copy;
    });
  }
  function sfxDuration(name) {
    var preset = SFX_PRESETS[name];
    if (!preset) return 0;
    return Math.max.apply(null, preset.events.map(function (e) {
      return e.delay + e.dur;
    }));
  }

  // ---------- 音序器：Pattern 格式 ----------
  // Pattern = { bpm, stepsPerBar, tracks:[{name,instrument,gain,steps:[cell]}] }
  // cell = null（休止）| {midi, len（步數）, vel} | [cells]（和弦/多音）
  // 也可用字串記法撰寫（見 parseTrackString），歌曲預設皆以此編寫。
  var INSTRUMENTS = {
    square: { label: '方波主奏', kind: 'osc', wave: 'square', gain: 0.24,
      env: { attack: 0.004, decay: 0.06, sustain: 0.55, release: 0.05 } },
    pulse: { label: '脈衝波', kind: 'osc', wave: 'square', gain: 0.2,
      env: { attack: 0.003, decay: 0.04, sustain: 0.35, release: 0.04 } },
    triangle: { label: '三角波貝斯', kind: 'osc', wave: 'triangle', gain: 0.42,
      env: { attack: 0.005, decay: 0.08, sustain: 0.7, release: 0.06 } },
    saw: { label: '鋸齒波', kind: 'osc', wave: 'sawtooth', gain: 0.16,
      env: { attack: 0.008, decay: 0.1, sustain: 0.5, release: 0.08 } },
    sine: { label: '正弦柔音', kind: 'osc', wave: 'sine', gain: 0.34,
      env: { attack: 0.01, decay: 0.12, sustain: 0.6, release: 0.14 } },
    pluck: { label: '撥弦', kind: 'osc', wave: 'triangle', gain: 0.36,
      env: { attack: 0.002, decay: 0.22, sustain: 0.05, release: 0.1 } },
    pad: { label: '鋪底和弦', kind: 'osc', wave: 'sawtooth', gain: 0.1,
      env: { attack: 0.25, decay: 0.3, sustain: 0.7, release: 0.4 } },
    kick: { label: '大鼓', kind: 'drum', drum: 'kick', gain: 0.9 },
    snare: { label: '小鼓', kind: 'drum', drum: 'snare', gain: 0.55 },
    hat: { label: '踩鈸', kind: 'drum', drum: 'hat', gain: 0.3 },
    openHat: { label: '開鈸', kind: 'drum', drum: 'openHat', gain: 0.3 },
    tom: { label: '中鼓', kind: 'drum', drum: 'tom', gain: 0.6 },
    clap: { label: '拍手', kind: 'drum', drum: 'clap', gain: 0.45 },
    crash: { label: '碎音鈸', kind: 'drum', drum: 'crash', gain: 0.4 }
  };
  // 鼓組合成配方：回傳與 SFX 相同格式的事件清單（velocity 縮放增益）
  function drumEvents(drum, velocity) {
    var v = velocity === undefined ? 1 : velocity;
    switch (drum) {
      case 'kick':
        return [osc('sine', 150, 42, 0.16, { gain: 0.95 * v }),
          noise(0.03, { gain: 0.25 * v, filter: 'highpass', filterFreq: 1200 })];
      case 'snare':
        return [noise(0.14, { gain: 0.55 * v, filterFreq: 5200, filterFreqEnd: 1800 }),
          osc('triangle', 195, 150, 0.09, { gain: 0.4 * v })];
      case 'hat':
        return [noise(0.045, { gain: 0.3 * v, filter: 'highpass', filterFreq: 7500 })];
      case 'openHat':
        return [noise(0.32, { gain: 0.28 * v, filter: 'highpass', filterFreq: 7500 })];
      case 'tom':
        return [osc('sine', 165, 82, 0.24, { gain: 0.65 * v })];
      case 'clap':
        return [0, 0.018, 0.036].map(function (d) {
          return noise(0.05, {
            delay: d, gain: 0.4 * v, filter: 'bandpass',
            filterFreq: 1500, q: 1.6
          });
        }).concat([noise(0.16, {
          delay: 0.05, gain: 0.32 * v, filter: 'bandpass', filterFreq: 1400, q: 1.4
        })]);
      case 'crash':
        return [noise(1.1, { gain: 0.42 * v, filter: 'highpass', filterFreq: 5200 })];
      default:
        return [noise(0.08, { gain: 0.4 * v })];
    }
  }
  // 字串記法：以空白分隔每步；'.' 休止、'-' 延音、'C4' 音符、'C4:2' 音長 2 步、
  // 'C4+E4+G4' 和弦、'x' 鼓點、'X' 重音鼓點、'|' 小節線（忽略）。
  function parseTrackString(str) {
    var tokens = String(str || '').split(/\s+/).filter(function (t) {
      return t && t !== '|';
    });
    var cells = [];
    tokens.forEach(function (tok) {
      if (tok === '.') { cells.push(null); return; }
      if (tok === '-') {
        // 延音：加長前一個音符
        for (var i = cells.length - 1; i >= 0; i--) {
          if (cells[i]) {
            var prev = Array.isArray(cells[i]) ? cells[i] : [cells[i]];
            prev.forEach(function (c) { c.len = (c.len || 1) + 1; });
            break;
          }
        }
        cells.push(null);
        return;
      }
      if (tok === 'x' || tok === 'X') {
        cells.push({ drum: true, len: 1, vel: tok === 'X' ? 1 : 0.65 });
        return;
      }
      var parts = tok.split('+');
      var notes = parts.map(function (part) {
        var m = /^([A-Ga-g][#b]?-?\d+)(?::(\d+(?:\.\d+)?))?(?:@([\d.]+))?$/.exec(part);
        if (!m) return null;
        return {
          midi: noteNameToMidi(m[1]),
          len: m[2] ? parseFloat(m[2]) : 1,
          vel: m[3] ? parseFloat(m[3]) : 1
        };
      }).filter(function (n) { return n && n.midi !== null; });
      if (!notes.length) cells.push(null);
      else cells.push(notes.length === 1 ? notes[0] : notes);
    });
    return cells;
  }
  function createPattern(opts) {
    opts = opts || {};
    var tracks = (opts.tracks || []).map(function (t) {
      return {
        name: t.name || '軌道',
        instrument: t.instrument || 'square',
        gain: t.gain !== undefined ? t.gain : 1,
        steps: typeof t.steps === 'string' ? parseTrackString(t.steps) : (t.steps || [])
      };
    });
    var length = opts.length || Math.max.apply(null,
      tracks.map(function (t) { return t.steps.length; }).concat([16]));
    return {
      name: opts.name || '未命名',
      label: opts.label || opts.name || '未命名',
      bpm: opts.bpm || 120,
      stepsPerBar: opts.stepsPerBar || 16,
      swing: opts.swing || 0,
      length: length,
      loop: opts.loop !== false,
      tracks: tracks,
      sections: opts.sections || null // [{name, from, to, repeat}]
    };
  }
  function stepDurationSec(bpm, stepsPerBar) {
    // 以 4/4 為基準：每小節 4 拍
    return (60 / bpm) * (4 / (stepsPerBar || 16));
  }
  // 純函數：取出 [fromStep, toStep) 區間（含跨 loop 展開）的所有事件，
  // 時間以 pattern 起點為 0 秒，swing 延遲奇數步。
  function patternEvents(pattern, fromStep, toStep, opts) {
    opts = opts || {};
    var bpm = opts.bpm || pattern.bpm;
    var swing = opts.swing !== undefined ? opts.swing : (pattern.swing || 0);
    var stepDur = stepDurationSec(bpm, pattern.stepsPerBar);
    var len = pattern.length;
    var events = [];
    var start = Math.floor(fromStep);
    var end = Math.ceil(toStep);
    for (var s = start; s < end; s++) {
      var loopIndex = Math.floor(s / len);
      var stepInLoop = ((s % len) + len) % len;
      if (!pattern.loop && (s < 0 || s >= len)) continue;
      var swingDelay = (stepInLoop % 2 === 1) ? swing * stepDur : 0;
      var time = s * stepDur + swingDelay;
      pattern.tracks.forEach(function (track) {
        var cell = track.steps[stepInLoop];
        if (!cell) return;
        var cells = Array.isArray(cell) ? cell : [cell];
        cells.forEach(function (c) {
          events.push({
            step: s, stepInLoop: stepInLoop, loop: loopIndex,
            time: time, track: track.name, instrument: track.instrument,
            midi: c.midi !== undefined ? c.midi : null,
            drum: !!c.drum,
            lenSteps: c.len || 1,
            duration: (c.len || 1) * stepDur,
            velocity: (c.vel !== undefined ? c.vel : 1) * track.gain
          });
        });
      });
    }
    events.sort(function (a, b) { return a.time - b.time; });
    return events;
  }
  // 區段播放順序展開：sections 定義 intro/loop 等，展開為步進序列
  function expandSections(pattern) {
    if (!pattern.sections || !pattern.sections.length) {
      return [{ name: 'main', from: 0, to: pattern.length, repeat: pattern.loop ? Infinity : 1 }];
    }
    return pattern.sections.map(function (s) {
      return {
        name: s.name, from: s.from || 0,
        to: s.to !== undefined ? s.to : pattern.length,
        repeat: s.repeat !== undefined ? s.repeat : 1
      };
    });
  }

  // ---------- 排程器（lookahead 純邏輯） ----------
  // 遊戲/引擎每幀呼叫 advance(nowSec)，回傳「現在到 now+lookahead 之間
  // 尚未排程」的事件（含絕對時間），呼叫端據此建立 WebAudio 節點。
  function Sequencer(pattern, opts) {
    opts = opts || {};
    this.pattern = pattern;
    this.bpm = opts.bpm || pattern.bpm;
    this.swing = opts.swing !== undefined ? opts.swing : (pattern.swing || 0);
    this.lookahead = opts.lookahead || 0.12;
    this.playing = false;
    this.startTime = 0;      // 絕對時間軸上 step 0 的時刻
    this.nextStep = 0;       // 下一個尚未排程的步
    this.pausedAt = null;
    this.sectionQueue = expandSections(pattern);
    this.sectionIndex = 0;
    this.sectionRepeat = 0;
    this.finished = false;
  }
  Sequencer.prototype.stepDur = function () {
    return stepDurationSec(this.bpm, this.pattern.stepsPerBar);
  };
  Sequencer.prototype.start = function (nowSec, fromStep) {
    this.playing = true;
    this.finished = false;
    this.nextStep = fromStep || 0;
    this.startTime = nowSec - this.nextStep * this.stepDur();
    this.pausedAt = null;
    this.sectionIndex = 0;
    this.sectionRepeat = 0;
    return this;
  };
  Sequencer.prototype.pause = function (nowSec) {
    if (this.playing) { this.playing = false; this.pausedAt = nowSec; }
    return this;
  };
  Sequencer.prototype.resume = function (nowSec) {
    if (!this.playing && this.pausedAt !== null) {
      this.startTime += nowSec - this.pausedAt;
      this.pausedAt = null;
      this.playing = true;
    }
    return this;
  };
  Sequencer.prototype.stop = function () {
    this.playing = false; this.nextStep = 0; this.pausedAt = null;
    return this;
  };
  Sequencer.prototype.setBpm = function (bpm, nowSec) {
    if (!this.playing) { this.bpm = bpm; return this; }
    // 保持目前步進位置不跳動：以目前進度重算 startTime
    var pos = this.positionSteps(nowSec);
    this.bpm = bpm;
    this.startTime = nowSec - pos * this.stepDur();
    return this;
  };
  Sequencer.prototype.positionSteps = function (nowSec) {
    if (this.pausedAt !== null) nowSec = this.pausedAt;
    return Math.max(0, (nowSec - this.startTime) / this.stepDur());
  };
  Sequencer.prototype.currentStep = function (nowSec) {
    return Math.floor(this.positionSteps(nowSec));
  };
  // 取得需要排程的事件；每個事件只回傳一次。
  Sequencer.prototype.advance = function (nowSec) {
    if (!this.playing || this.finished) return [];
    var horizon = nowSec + this.lookahead;
    var horizonStep = Math.ceil((horizon - this.startTime) / this.stepDur());
    if (horizonStep <= this.nextStep) return [];
    var from = this.nextStep;
    var to = horizonStep;
    if (!this.pattern.loop) to = Math.min(to, this.pattern.length);
    var raw = patternEvents(this.pattern, from, to,
      { bpm: this.bpm, swing: this.swing });
    var self = this;
    var events = raw.map(function (ev) {
      var copy = {};
      for (var k in ev) copy[k] = ev[k];
      copy.atTime = self.startTime + ev.time;
      return copy;
    }).filter(function (ev) { return ev.atTime >= nowSec - 0.05; });
    this.nextStep = horizonStep;
    if (!this.pattern.loop && this.nextStep >= this.pattern.length) {
      this.finished = true;
      this.playing = false;
    }
    return events;
  };

  // ---------- 歌曲預設（實際編曲） ----------
  // 每首以 16 步/小節撰寫；主旋律、貝斯、琶音/和弦、鼓組分軌。
  function song(name, label, bpm, tracks, opts) {
    opts = opts || {};
    var pattern = createPattern({
      name: name, label: label, bpm: bpm, stepsPerBar: 16,
      swing: opts.swing || 0, loop: opts.loop !== false,
      tracks: tracks
    });
    // 對齊到整小節：各軌截斷/補休止至相同長度，loop 不漂移
    var target = Math.max(16, Math.round(pattern.length / 16) * 16);
    pattern.tracks.forEach(function (track) {
      if (track.steps.length > target) track.steps.length = target;
      while (track.steps.length < target) track.steps.push(null);
    });
    pattern.length = target;
    return pattern;
  }
  function drumTrack(name, instrument, str, gain) {
    return { name: name, instrument: instrument, steps: str, gain: gain || 1 };
  }
  var SONG_PRESETS = {
    title: song('title', '標題主題', 112, [
      { name: '主旋律', instrument: 'square', steps:
        'E5:2 . G5:2 . C6:4 . . . B5:2 . G5:2 . A5:4 . . . ' +
        'E5:2 . G5:2 . A5:2 . G5:2 . E5:2 . D5:2 . E5:4 . . . ' +
        'F5:2 . A5:2 . D6:4 . . . C6:2 . A5:2 . B5:4 . . . ' +
        'G5:2 . E5:2 . D5:2 . B4:2 . C5:8 . . . . . . . .' },
      { name: '貝斯', instrument: 'triangle', steps:
        'C3 . . . G2 . . . C3 . . . G2 . . . ' +
        'A2 . . . E2 . . . A2 . . . E2 . . . ' +
        'F2 . . . C3 . . . F2 . . . G2 . . . ' +
        'C3 . . . G2 . . . C3:8 . . . . . . .' },
      { name: '琶音', instrument: 'pluck', gain: 0.7, steps:
        'C5 E5 G5 E5 C5 E5 G5 E5 C5 E5 G5 E5 C5 E5 G5 E5 ' +
        'A4 C5 E5 C5 A4 C5 E5 C5 A4 C5 E5 C5 A4 C5 E5 C5 ' +
        'F4 A4 C5 A4 F4 A4 C5 A4 F4 A4 C5 A4 G4 B4 D5 B4 ' +
        'C5 E5 G5 E5 G4 B4 D5 B4 C5:4 . . . . . . .' },
      drumTrack('大鼓', 'kick',
        'X . . . . . . . X . . . . . . . X . . . . . . . X . . . . . . . ' +
        'X . . . . . . . X . . . . . . . X . . . . . . . X . x . . . . .'),
      drumTrack('踩鈸', 'hat',
        '. . x . . . x . . . x . . . x . . . x . . . x . . . x . . . x . ' +
        '. . x . . . x . . . x . . . x . . . x . . . x . . . x . x x x x', 0.7)
    ]),
    town: song('town', '城鎮日常', 96, [
      { name: '主旋律', instrument: 'sine', steps:
        'G4:2 . B4:2 . D5:2 . B4:2 . G4:2 . A4:2 . B4:4 . . . ' +
        'C5:2 . B4:2 . A4:2 . G4:2 . E4:2 . G4:2 . A4:4 . . . ' +
        'G4:2 . B4:2 . D5:2 . G5:2 . F#5:2 . D5:2 . B4:4 . . . ' +
        'A4:2 . B4:2 . C5:2 . A4:2 . G4:8 . . . . . . . .' },
      { name: '貝斯', instrument: 'triangle', steps:
        'G2 . . . D3 . . . G2 . . . D3 . . . ' +
        'C3 . . . G2 . . . A2 . . . D3 . . . ' +
        'G2 . . . D3 . . . E3 . . . B2 . . . ' +
        'C3 . . . D3 . . . G2:8 . . . . . . .' },
      { name: '和弦', instrument: 'pluck', gain: 0.65, steps:
        'B3+D4+G4:4 . . . B3+D4+G4:4 . . . B3+D4+G4:4 . . . B3+D4+G4:4 . . . ' +
        'C4+E4+G4:4 . . . C4+E4+G4:4 . . . A3+C4+E4:4 . . . A3+C4+D4:4 . . . ' +
        'B3+D4+G4:4 . . . B3+D4+G4:4 . . . B3+E4+G4:4 . . . B3+D4+F#4:4 . . . ' +
        'C4+E4+G4:4 . . . A3+C4+D4:4 . . . B3+D4+G4:8 . . . . . . .' },
      drumTrack('大鼓', 'kick',
        'X . . . . . . . . . X . . . . . X . . . . . . . . . X . . . . . ' +
        'X . . . . . . . . . X . . . . . X . . . . . . . . . X . . . x .', 0.8),
      drumTrack('踩鈸', 'hat',
        'x . x . x . x . x . x . x . x . x . x . x . x . x . x . x . x . ' +
        'x . x . x . x . x . x . x . x . x . x . x . x . x . x . x x x x', 0.55)
    ], { swing: 0.08 }),
    dungeon: song('dungeon', '地城探索', 84, [
      { name: '主旋律', instrument: 'triangle', steps:
        'A4:4 . . . C5:2 . B4:2 . A4:4 . . . E4:4 . . . ' +
        'F4:4 . . . A4:2 . G4:2 . E4:4 . . . . . . . ' +
        'A4:4 . . . C5:2 . D5:2 . E5:4 . . . D5:2 . C5:2 . ' +
        'B4:2 . G#4:2 . A4:8 . . . . . . . . . . .' },
      { name: '貝斯', instrument: 'saw', gain: 0.8, steps:
        'A2:4 . . . A2:4 . . . F2:4 . . . E2:4 . . . ' +
        'F2:4 . . . F2:4 . . . E2:4 . . . E2:4 . . . ' +
        'A2:4 . . . A2:4 . . . C3:4 . . . B2:4 . . . ' +
        'E2:4 . . . E2:4 . . . A2:8 . . . . . . .' },
      { name: '氛圍', instrument: 'pad', gain: 0.9, steps:
        'A3+C4+E4:16 . . . . . . . . . . . . . . . ' +
        'F3+A3+C4:16 . . . . . . . . . . . . . . . ' +
        'A3+C4+E4:16 . . . . . . . . . . . . . . . ' +
        'E3+G#3+B3:8 . . . . . . . A3+C4+E4:8 . . . . . . .' },
      drumTrack('大鼓', 'kick',
        'X . . . . . . . . . . . X . . . X . . . . . . . . . . . . X . . . ' +
        'X . . . . . . . . . . . X . . . X . . . . . x . . . . . X . . .', 0.85),
      drumTrack('中鼓', 'tom',
        '. . . . . . . . . . . . . . x . . . . . . . . . . . . . . . . x x ' +
        '. . . . . . . . . . . . . . x . . . . . x . x . x . x x x x x x', 0.6)
    ]),
    battle: song('battle', '戰鬥', 152, [
      { name: '主旋律', instrument: 'square', steps:
        'D5 . D5 . F5 . D5 . A5:2 . G5 . F5 . E5 . ' +
        'D5 . D5 . F5 . D5 . C#5:2 . D5:2 . . . ' +
        'D5 . D5 . F5 . A5 . Bb5:2 . A5 . G5 . F5 . ' +
        'E5 . F5 . G5 . A5 . D6:4 . . . . . . .' },
      { name: '貝斯', instrument: 'saw', gain: 0.85, steps:
        'D3 D3 . D3 D3 . D3 D3 F3 F3 . F3 G3 . A3 . ' +
        'D3 D3 . D3 D3 . D3 D3 A2 A2 . A2 A2 . C#3 . ' +
        'D3 D3 . D3 D3 . D3 D3 Bb2 Bb2 . Bb2 C3 . D3 . ' +
        'E3 E3 . F3 G3 . A3 . D3:4 . . . . . . .' },
      { name: '琶音', instrument: 'pulse', gain: 0.6, steps:
        'D4 F4 A4 F4 D4 F4 A4 F4 D4 F4 A4 F4 C4 E4 G4 E4 ' +
        'D4 F4 A4 F4 D4 F4 A4 F4 C#4 E4 A4 E4 C#4 E4 A4 E4 ' +
        'D4 F4 A4 F4 D4 F4 A4 F4 Bb3 D4 F4 D4 Bb3 D4 F4 D4 ' +
        'C4 E4 G4 E4 D4 F4 A4 F4 D4:4 . . . . . . .' },
      drumTrack('大鼓', 'kick',
        'X . . X . . X . X . . X . . X . X . . X . . X . X . . X . . X X ' +
        'X . . X . . X . X . . X . . X . X . . X . . X . X X X X X X X X'),
      drumTrack('小鼓', 'snare',
        '. . . . X . . . . . . . X . . . . . . . X . . . . . . . X . x . ' +
        '. . . . X . . . . . . . X . . . . . . . X . . . X X X X X X X X'),
      drumTrack('踩鈸', 'hat',
        'x x x x x x x x x x x x x x x x x x x x x x x x x x x x x x x x ' +
        'x x x x x x x x x x x x x x x x x x x x x x x x x x x x x x x x', 0.6)
    ]),
    boss: song('boss', '頭目戰', 168, [
      { name: '主旋律', instrument: 'saw', steps:
        'E5 . Eb5 . E5 . G5 . Bb5:2 . A5 . G5 . F#5 . ' +
        'E5 . Eb5 . E5 . B4 . C5:2 . D5:2 . . . ' +
        'E5 . Eb5 . E5 . G5 . C6:2 . B5 . Bb5 . A5 . ' +
        'G#5 . A5 . B5 . D6 . E6:4 . . . . . . .' },
      { name: '貝斯', instrument: 'saw', gain: 0.9, steps:
        'E2 E2 E2 . E2 E2 . G2 E2 E2 E2 . Bb2 . A2 . ' +
        'E2 E2 E2 . E2 E2 . B1 C2 C2 . D2 . E2 . ' +
        'E2 E2 E2 . E2 E2 . G2 C3 C3 . B2 . Bb2 . ' +
        'A2 A2 . B2 B2 . D3 . E2:4 . . . . . . .' },
      { name: '和弦刺擊', instrument: 'pulse', gain: 0.7, steps:
        'E4+G4+B4:2 . . . . . E4+G4+B4:2 . . . . . . . ' +
        'E4+G4+B4:2 . . . . . C4+E4+G4:2 . . D4+F#4+A4:2 . . ' +
        'E4+G4+B4:2 . . . . . E4+G4+B4:2 . . . . . . . ' +
        'A3+C#4+E4:2 . . B3+D#4+F#4:2 . . E4+G4+B4:4 . . . . . . .' },
      drumTrack('大鼓', 'kick',
        'X . X . X . X X X . X . X . X . X . X . X . X X X . X . X X X X ' +
        'X . X . X . X X X . X . X . X . X X X X X X X X X X X X X X X X'),
      drumTrack('小鼓', 'snare',
        '. . . . X . . . . . . . X . . X . . . . X . . . . . . . X . . . ' +
        '. . . . X . . . . . . . X . . X . . . . X X X X X X X X X X X X'),
      drumTrack('開鈸', 'openHat',
        '. . x . . . x . . . x . . . x . . . x . . . x . . . x . . . x . ' +
        '. . x . . . x . . . x . . . x . x x x x x x x x x x x x x x x x', 0.7)
    ]),
    victory: song('victory', '勝利短曲', 132, [
      { name: '主旋律', instrument: 'square', steps:
        'C5 . C5 . C5 . C5:2 . G#4:2 . Bb4:2 . C5:2 . . . ' +
        'Bb4 . C5:6 . . . . . . . . . . . . . . .' },
      { name: '貝斯', instrument: 'triangle', steps:
        'C3 . C3 . C3 . C3:2 . G#2:2 . Bb2:2 . C3:2 . . . ' +
        'Bb2 . C3:6 . . . . . . . . . . . . . . .' },
      { name: '和弦', instrument: 'pluck', gain: 0.7, steps:
        'E4+G4 . E4+G4 . E4+G4 . E4+G4:2 . D#4+G#4:2 . D4+G4:2 . E4+G4:2 . . . ' +
        'D4+G4 . E4+G4:6 . . . . . . . . . . . . . . .' },
      drumTrack('碎音鈸', 'crash',
        'X . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .', 0.8)
    ], { loop: false })
  };
  function songNames() { return Object.keys(SONG_PRESETS); }

  // ---------- 程序生成音樂 ----------
  // 種子化旋律生成：在和弦進行上以節奏型態走音階級數，強拍偏向和弦音，
  // 弱拍可走經過音；intensity 0..1 控制音符密度、鼓組與琶音層是否加入。
  var RHYTHM_PATTERNS = {
    sparse: [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0],
    gentle: [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0],
    walking: [1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0],
    syncopated: [1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0],
    driving: [1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0],
    gallop: [1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1]
  };
  function generateSong(opts) {
    opts = opts || {};
    var rng = makeRng(opts.seed !== undefined ? opts.seed : 1);
    var keyRoot = opts.key || 'C4';
    var scaleName = opts.scale || 'major';
    var progressionName = opts.progression || 'pop';
    var bars = opts.bars || 4;
    var intensity = clamp(opts.intensity !== undefined ? opts.intensity : 0.5, 0, 1);
    var chords = progressionChords(progressionName, keyRoot, scaleName);
    if (!chords.length) chords = progressionChords('pop', keyRoot, scaleName);
    var rhythmNames = Object.keys(RHYTHM_PATTERNS);
    var rhythmName = opts.rhythm || rhythmNames[Math.floor(rng() * rhythmNames.length)];
    var rhythm = RHYTHM_PATTERNS[rhythmName] || RHYTHM_PATTERNS.gentle;
    var rootMidi = noteNameToMidi(keyRoot) || 60;
    var steps = scaleSteps(scaleName);
    var totalSteps = bars * 16;
    var melody = new Array(totalSteps).fill(null);
    var bass = new Array(totalSteps).fill(null);
    var arp = new Array(totalSteps).fill(null);
    var kick = new Array(totalSteps).fill(null);
    var snare = new Array(totalSteps).fill(null);
    var hat = new Array(totalSteps).fill(null);
    var degree = 5; // 由屬音附近起步
    var density = 0.35 + intensity * 0.6;
    for (var bar = 0; bar < bars; bar++) {
      var chord = chords[bar % chords.length];
      var chordPcs = chord.notes.map(function (n) { return ((n % 12) + 12) % 12; });
      for (var s = 0; s < 16; s++) {
        var idx = bar * 16 + s;
        var strong = s % 4 === 0;
        if (rhythm[s] && rng() < density + (strong ? 0.25 : 0)) {
          // 級數隨機漫步：多走 1-2 級，偶爾跳 3-4 級，邊界反彈
          var jump = rng();
          var delta = jump < 0.55 ? (rng() < 0.5 ? -1 : 1)
            : jump < 0.85 ? (rng() < 0.5 ? -2 : 2)
            : (rng() < 0.5 ? -4 : 3);
          degree += delta;
          if (degree < 1) degree = 1 + Math.floor(rng() * 3);
          if (degree > steps.length + 5) degree = steps.length + 2;
          var midi = scaleDegree(rootMidi + 12, scaleName, degree);
          if (strong && chordPcs.indexOf(((midi % 12) + 12) % 12) < 0) {
            // 強拍吸附到最近和弦音
            var best = midi, bestDist = 99;
            chord.notes.forEach(function (cn) {
              [cn, cn + 12, cn + 24].forEach(function (cand) {
                var d = Math.abs(cand - midi);
                if (d < bestDist) { bestDist = d; best = cand; }
              });
            });
            midi = best;
          }
          var len = rng() < 0.3 ? 2 : 1;
          if (s + len > 16) len = 16 - s;
          melody[idx] = { midi: midi, len: len, vel: strong ? 1 : 0.8 };
        }
        // 貝斯：根音為主，強度高時加入五音與八度跳
        if (s === 0 || s === 8 || (intensity > 0.55 && (s === 4 || s === 12)) ||
            (intensity > 0.8 && s % 2 === 0)) {
          var bassNote = chord.rootMidi - 12;
          if (s === 12 && rng() < 0.5) bassNote += 7;
          if (intensity > 0.8 && s % 4 === 2) bassNote += 12;
          bass[idx] = { midi: bassNote, len: s % 8 === 0 ? 4 : 2, vel: 0.95 };
        }
        // 琶音層（強度中高才加入）
        if (intensity > 0.35 && s % 2 === 0) {
          var arpNotes = chord.notes.concat(chord.notes.map(function (n) { return n + 12; }));
          var pick = arpNotes[(s / 2 + bar) % arpNotes.length];
          arp[idx] = { midi: pick + 12, len: 1, vel: 0.5 };
        }
        // 鼓組層
        if (intensity > 0.2) {
          if (s === 0 || s === 8 || (intensity > 0.65 && s === 10)) {
            kick[idx] = { drum: true, len: 1, vel: 1 };
          }
          if (intensity > 0.4 && (s === 4 || s === 12)) {
            snare[idx] = { drum: true, len: 1, vel: 0.9 };
          }
          if (s % (intensity > 0.7 ? 2 : 4) === 2) {
            hat[idx] = { drum: true, len: 1, vel: 0.55 };
          }
        }
      }
    }
    // 結尾落在主音，聽感收束
    melody[totalSteps - 4] = { midi: rootMidi + 12, len: 4, vel: 1 };
    var tracks = [
      { name: '生成旋律', instrument: opts.melodyInstrument || 'square', steps: melody },
      { name: '生成貝斯', instrument: 'triangle', steps: bass }
    ];
    if (intensity > 0.35) {
      tracks.push({ name: '生成琶音', instrument: 'pluck', gain: 0.65, steps: arp });
    }
    if (intensity > 0.2) {
      tracks.push({ name: '大鼓', instrument: 'kick', steps: kick });
      if (intensity > 0.4) tracks.push({ name: '小鼓', instrument: 'snare', steps: snare });
      tracks.push({ name: '踩鈸', instrument: 'hat', gain: 0.7, steps: hat });
    }
    var pattern = createPattern({
      name: opts.name || ('generated-' + (opts.seed || 1)),
      label: opts.label || '程序生成音樂',
      bpm: opts.bpm || (84 + Math.round(intensity * 64)),
      stepsPerBar: 16, loop: opts.loop !== false,
      swing: opts.swing || 0, tracks: tracks, length: totalSteps
    });
    pattern.meta = {
      seed: opts.seed, key: keyRoot, scale: scaleName,
      progression: progressionName, rhythm: rhythmName, intensity: intensity,
      chordNames: chords.map(function (c) { return c.name; })
    };
    return pattern;
  }
  // 依強度分層的互動音樂：同一種子產生 calm/tense/battle 三層，
  // 遊戲依狀態 crossfade 或直接切換（同調同速，切換不突兀）。
  function generateIntensityLayers(opts) {
    opts = opts || {};
    var base = {
      seed: opts.seed !== undefined ? opts.seed : 7,
      key: opts.key || 'A3', scale: opts.scale || 'naturalMinor',
      progression: opts.progression || 'minorEpic',
      bpm: opts.bpm || 128, bars: opts.bars || 4
    };
    return {
      calm: generateSong(Object.assign({}, base, { intensity: 0.15, name: 'layer-calm', label: '平靜層' })),
      tense: generateSong(Object.assign({}, base, { intensity: 0.55, name: 'layer-tense', label: '緊張層' })),
      battle: generateSong(Object.assign({}, base, { intensity: 0.95, name: 'layer-battle', label: '戰鬥層' }))
    };
  }

  // ---------- AudioEngine（守衛 WebAudio） ----------
  function AudioEngine(opts) {
    opts = opts || {};
    this.ctx = null;
    this.masterGain = null;
    this.musicGain = null;
    this.sfxGain = null;
    this._noiseBuffer = null;
    this.volumes = {
      master: opts.masterVolume !== undefined ? opts.masterVolume : 0.9,
      music: opts.musicVolume !== undefined ? opts.musicVolume : 0.7,
      sfx: opts.sfxVolume !== undefined ? opts.sfxVolume : 0.9
    };
    this.muted = !!opts.muted;
    this.currentMusic = null;   // {name, pattern, sequencer}
    this._musicTimer = null;
    this._fade = null;          // {from,to,startMs,durationMs}
    this.playedSfx = [];        // 最近播放紀錄（測試/除錯）
    this.maxSfxLog = 64;
    this.onMusicEnd = opts.onMusicEnd || null;
  }
  AudioEngine.prototype.isSupported = function () {
    return typeof window !== 'undefined' &&
      !!(window.AudioContext || window.webkitAudioContext);
  };
  // 需在使用者手勢中呼叫（瀏覽器自動播放政策）；無支援時回 false 靜音運作。
  AudioEngine.prototype.ensureContext = function () {
    if (this.ctx) {
      if (this.ctx.state === 'suspended' && this.ctx.resume) {
        try { this.ctx.resume(); } catch (e) { /* 忽略 */ }
      }
      return true;
    }
    if (!this.isSupported()) return false;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.musicGain = this.ctx.createGain();
      this.sfxGain = this.ctx.createGain();
      this.musicGain.connect(this.masterGain);
      this.sfxGain.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
      this._applyVolumes();
      // 共用噪聲緩衝（2 秒白噪聲）
      var len = this.ctx.sampleRate * 2;
      this._noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      var data = this._noiseBuffer.getChannelData(0);
      for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      return true;
    } catch (e) {
      this.ctx = null;
      return false;
    }
  };
  AudioEngine.prototype.resume = function () { return this.ensureContext(); };
  AudioEngine.prototype._applyVolumes = function () {
    if (!this.ctx) return;
    var t = this.ctx.currentTime;
    var master = this.muted ? 0 : clamp(this.volumes.master, 0, 1);
    this.masterGain.gain.setTargetAtTime(master, t, 0.02);
    this.musicGain.gain.setTargetAtTime(clamp(this.volumes.music, 0, 1), t, 0.02);
    this.sfxGain.gain.setTargetAtTime(clamp(this.volumes.sfx, 0, 1), t, 0.02);
  };
  AudioEngine.prototype.setVolume = function (channel, value) {
    if (!(channel in this.volumes)) return false;
    this.volumes[channel] = clamp(value, 0, 1);
    this._applyVolumes();
    return true;
  };
  AudioEngine.prototype.getVolume = function (channel) {
    return this.volumes[channel];
  };
  AudioEngine.prototype.setMuted = function (muted) {
    this.muted = !!muted;
    this._applyVolumes();
    return this.muted;
  };
  AudioEngine.prototype.toggleMute = function () {
    return this.setMuted(!this.muted);
  };
  AudioEngine.prototype.now = function () {
    return this.ctx ? this.ctx.currentTime : nowMs() / 1000;
  };
  AudioEngine.prototype.state = function () {
    return {
      supported: this.isSupported(),
      contextState: this.ctx ? this.ctx.state : 'unavailable',
      muted: this.muted,
      volumes: {
        master: this.volumes.master, music: this.volumes.music, sfx: this.volumes.sfx
      },
      currentMusic: this.currentMusic ? this.currentMusic.name : null,
      musicPlaying: !!(this.currentMusic && this.currentMusic.sequencer.playing)
    };
  };

  // ----- 底層發聲（事件清單 → WebAudio 節點；無 ctx 時只記錄） -----
  AudioEngine.prototype._playEvents = function (events, whenSec, channel, pan) {
    if (!this.ctx) return false;
    var ctx = this.ctx;
    var dest = channel === 'music' ? this.musicGain : this.sfxGain;
    var out = dest;
    if (pan && ctx.createStereoPanner) {
      var panner = ctx.createStereoPanner();
      panner.pan.value = clamp(pan, -1, 1);
      panner.connect(dest);
      out = panner;
    }
    events.forEach(function (ev) {
      var t0 = whenSec + (ev.delay || 0);
      var gainNode = ctx.createGain();
      gainNode.connect(out);
      var env = ev.env || { attack: 0.004, decay: Math.min(0.1, ev.dur * 0.6),
        sustain: 0.35, release: Math.min(0.09, ev.dur * 0.5) };
      var peak = clamp(ev.gain, 0, 1.2);
      var g = gainNode.gain;
      var a = env.attack, d = env.decay, s = env.sustain, r = env.release;
      var sustainEnd = Math.max(t0 + a + d, t0 + ev.dur - r);
      g.setValueAtTime(0.0001, t0);
      g.linearRampToValueAtTime(peak, t0 + a);
      g.linearRampToValueAtTime(Math.max(0.0001, peak * s), t0 + a + d);
      g.setValueAtTime(Math.max(0.0001, peak * s), sustainEnd);
      g.exponentialRampToValueAtTime(0.0001, sustainEnd + r);
      var stopAt = sustainEnd + r + 0.05;
      if (ev.kind === 'noise') {
        var src = ctx.createBufferSource();
        src.buffer = this._noiseBuffer;
        src.loop = true;
        var filter = ctx.createBiquadFilter();
        filter.type = ev.filter || 'lowpass';
        filter.Q.value = ev.q || 0.8;
        filter.frequency.setValueAtTime(
          clamp(ev.filterFreq || 1200, 30, 16000), t0);
        filter.frequency.exponentialRampToValueAtTime(
          clamp(ev.filterFreqEnd || ev.filterFreq || 1200, 30, 16000),
          t0 + ev.dur);
        src.connect(filter);
        filter.connect(gainNode);
        src.start(t0, Math.random() * 1.5);
        src.stop(stopAt);
      } else {
        var oscNode = ctx.createOscillator();
        oscNode.type = ev.wave || 'square';
        oscNode.frequency.setValueAtTime(clamp(ev.freq, 20, 16000), t0);
        if (ev.freqEnd && ev.freqEnd !== ev.freq) {
          if (ev.curve === 'lin') {
            oscNode.frequency.linearRampToValueAtTime(
              clamp(ev.freqEnd, 20, 16000), t0 + ev.dur);
          } else {
            oscNode.frequency.exponentialRampToValueAtTime(
              clamp(ev.freqEnd, 20, 16000), t0 + ev.dur);
          }
        }
        oscNode.connect(gainNode);
        oscNode.start(t0);
        oscNode.stop(stopAt);
      }
    }, this);
    return true;
  };
  // ----- 音效 API -----
  AudioEngine.prototype.playSfx = function (name, opts) {
    opts = opts || {};
    var events = renderSfxEvents(name, opts);
    if (!events) return false;
    this.playedSfx.push({ name: name, t: nowMs(), opts: opts });
    if (this.playedSfx.length > this.maxSfxLog) this.playedSfx.shift();
    if (!this.ensureContext()) return true; // 無音訊裝置：記錄後靜默成功
    var volume = opts.volume !== undefined ? opts.volume : 1;
    var pan = opts.pan || 0;
    if (opts.spatial) {
      var sp = spatialize(opts.spatial.listener, opts.spatial.source, opts.spatial);
      volume *= sp.volume;
      pan = sp.pan;
      if (volume < 0.005) return true; // 太遠聽不到，省節點
      events = renderSfxEvents(name, Object.assign({}, opts, { volume: volume }));
    }
    return this._playEvents(events, this.ctx.currentTime + (opts.delay || 0), 'sfx', pan);
  };
  // 直接播放單音（UI/鋼琴/除錯用）
  AudioEngine.prototype.playNote = function (note, opts) {
    opts = opts || {};
    var midi = noteNameToMidi(note);
    if (midi === null) return false;
    var inst = INSTRUMENTS[opts.instrument || 'square'] || INSTRUMENTS.square;
    var dur = opts.duration || 0.35;
    var events = inst.kind === 'drum'
      ? drumEvents(inst.drum, opts.velocity || 1)
      : [osc(inst.wave, midiToFreq(midi), midiToFreq(midi), dur,
          { gain: inst.gain * (opts.velocity || 1), env: inst.env })];
    if (!this.ensureContext()) return true;
    return this._playEvents(events, this.ctx.currentTime, opts.channel || 'sfx', opts.pan || 0);
  };
  AudioEngine.prototype.playChord = function (symbolOrNotes, opts) {
    opts = opts || {};
    var notes;
    if (typeof symbolOrNotes === 'string') {
      var parsed = parseChordSymbol(symbolOrNotes);
      if (!parsed) return false;
      notes = parsed.notes;
    } else {
      notes = symbolOrNotes.map(noteNameToMidi).filter(function (n) { return n !== null; });
    }
    var self = this;
    notes.forEach(function (midi, i) {
      self.playNote(midi, Object.assign({}, opts, {
        velocity: (opts.velocity || 0.85) * (i === 0 ? 1 : 0.8)
      }));
    });
    return notes.length > 0;
  };
  // ----- 音樂 API -----
  AudioEngine.prototype._scheduleMusicTick = function () {
    if (!this.currentMusic) return;
    var seq = this.currentMusic.sequencer;
    var events = seq.advance(this.now());
    var self = this;
    events.forEach(function (ev) { self._playMusicEvent(ev); });
    if (seq.finished && this.onMusicEnd) {
      var name = this.currentMusic.name;
      this.stopMusic();
      this.onMusicEnd(name);
    }
  };
  AudioEngine.prototype._playMusicEvent = function (ev) {
    if (!this.ctx) return;
    var inst = INSTRUMENTS[ev.instrument] || INSTRUMENTS.square;
    var events;
    if (ev.drum || inst.kind === 'drum') {
      events = drumEvents(inst.drum || 'kick', ev.velocity);
    } else {
      var dur = Math.max(0.06, ev.duration * 0.92);
      events = [osc(inst.wave, midiToFreq(ev.midi), midiToFreq(ev.midi), dur,
        { gain: inst.gain * ev.velocity, env: inst.env })];
    }
    this._playEvents(events, Math.max(ev.atTime, this.ctx.currentTime), 'music', 0);
  };
  // playMusic(nameOrPattern, opts)：預設歌曲名、生成 pattern 物件皆可。
  // crossfadeMs>0 時舊曲淡出、新曲淡入（以音樂聲道增益包絡實作並記錄狀態）。
  AudioEngine.prototype.playMusic = function (nameOrPattern, opts) {
    opts = opts || {};
    var pattern = typeof nameOrPattern === 'string'
      ? SONG_PRESETS[nameOrPattern] : nameOrPattern;
    if (!pattern || !pattern.tracks) return false;
    var name = typeof nameOrPattern === 'string' ? nameOrPattern : pattern.name;
    if (this.currentMusic && this.currentMusic.name === name && !opts.restart) {
      return true; // 同曲已在播，不重啟
    }
    var hadMusic = !!this.currentMusic;
    this.stopMusic(true);
    this.ensureContext();
    var seq = new Sequencer(pattern, {
      bpm: opts.bpm || pattern.bpm,
      swing: opts.swing !== undefined ? opts.swing : pattern.swing,
      lookahead: 0.14
    });
    if (opts.loop !== undefined) pattern.loop = opts.loop;
    this.currentMusic = { name: name, pattern: pattern, sequencer: seq };
    seq.start(this.now() + 0.03);
    if (opts.crossfadeMs && hadMusic) {
      this._fade = {
        from: 0, to: this.volumes.music,
        startMs: nowMs(), durationMs: opts.crossfadeMs
      };
      if (this.ctx && this.musicGain) {
        var t = this.ctx.currentTime;
        this.musicGain.gain.cancelScheduledValues(t);
        this.musicGain.gain.setValueAtTime(0.0001, t);
        this.musicGain.gain.linearRampToValueAtTime(
          clamp(this.volumes.music, 0, 1), t + opts.crossfadeMs / 1000);
      }
    }
    var self = this;
    this._scheduleMusicTick();
    if (typeof setInterval !== 'undefined' && this.ctx) {
      this._musicTimer = setInterval(function () { self._scheduleMusicTick(); }, 40);
    }
    return true;
  };
  AudioEngine.prototype.stopMusic = function (keepFade) {
    if (this._musicTimer) {
      clearInterval(this._musicTimer);
      this._musicTimer = null;
    }
    if (this.currentMusic) this.currentMusic.sequencer.stop();
    this.currentMusic = null;
    if (!keepFade) this._fade = null;
    if (this.ctx && this.musicGain) this._applyVolumes();
    return true;
  };
  AudioEngine.prototype.pauseMusic = function () {
    if (!this.currentMusic) return false;
    this.currentMusic.sequencer.pause(this.now());
    return true;
  };
  AudioEngine.prototype.resumeMusic = function () {
    if (!this.currentMusic) return false;
    this.ensureContext();
    this.currentMusic.sequencer.resume(this.now());
    return true;
  };
  AudioEngine.prototype.setMusicBpm = function (bpm) {
    if (!this.currentMusic) return false;
    this.currentMusic.sequencer.setBpm(bpm, this.now());
    return true;
  };
  // 交叉淡化進度（0..1），供 UI 顯示或測試斷言
  AudioEngine.prototype.fadeProgress = function (t) {
    if (!this._fade) return 1;
    var p = ((isNum(t) ? t : nowMs()) - this._fade.startMs) / this._fade.durationMs;
    return clamp(p, 0, 1);
  };
  // 淡出後停止（場景切換用）；無 ctx 時立即停止並記錄。
  AudioEngine.prototype.fadeOutMusic = function (durationMs) {
    if (!this.currentMusic) return false;
    this._fade = {
      from: this.volumes.music, to: 0,
      startMs: nowMs(), durationMs: durationMs || 800
    };
    if (this.ctx && this.musicGain) {
      var t = this.ctx.currentTime;
      this.musicGain.gain.cancelScheduledValues(t);
      this.musicGain.gain.setValueAtTime(clamp(this.volumes.music, 0, 1), t);
      this.musicGain.gain.linearRampToValueAtTime(0.0001, t + (durationMs || 800) / 1000);
      var self = this;
      setTimeout(function () { self.stopMusic(); }, durationMs || 800);
    } else {
      this.stopMusic();
    }
    return true;
  };
  // 設定持久化（音量/靜音）
  AudioEngine.prototype.saveSettings = function (key) {
    key = key || 'engine-audio-settings';
    if (KOS.storage && KOS.storage.set) {
      try {
        return KOS.storage.set(key,
          { volumes: this.volumes, muted: this.muted }) !== false;
      } catch (e) { return false; }
    }
    return false;
  };
  AudioEngine.prototype.loadSettings = function (key) {
    key = key || 'engine-audio-settings';
    if (KOS.storage && KOS.storage.get) {
      try {
        var data = KOS.storage.get(key, null);
        if (data) {
          if (data.volumes) {
            for (var ch in this.volumes) {
              if (isNum(data.volumes[ch])) this.volumes[ch] = clamp(data.volumes[ch], 0, 1);
            }
          }
          this.muted = !!data.muted;
          this._applyVolumes();
          return true;
        }
      } catch (e) { /* 損壞則用預設 */ }
    }
    return false;
  };

  // ---------- 節奏判定（音遊用純邏輯） ----------
  // 依命中時間差給判定等級與分數；供節奏小遊戲與音樂同步玩法使用。
  var JUDGE_WINDOWS = [
    { grade: 'perfect', label: '完美', maxMs: 45, score: 300 },
    { grade: 'great', label: '很棒', maxMs: 90, score: 200 },
    { grade: 'good', label: '不錯', maxMs: 140, score: 100 },
    { grade: 'miss', label: '錯過', maxMs: Infinity, score: 0 }
  ];
  function judgeTiming(offsetMs, windows) {
    var list = windows || JUDGE_WINDOWS;
    var abs = Math.abs(offsetMs);
    for (var i = 0; i < list.length; i++) {
      if (abs <= list[i].maxMs) {
        return {
          grade: list[i].grade, label: list[i].label, score: list[i].score,
          offsetMs: offsetMs,
          early: offsetMs < 0, late: offsetMs > 0
        };
      }
    }
    return { grade: 'miss', label: '錯過', score: 0, offsetMs: offsetMs };
  }
  // 拍點時間表：由 BPM 產生第 n 拍的絕對時間（秒），含 swing 與偏移校正。
  function beatTime(beatIndex, bpm, startSec, swing) {
    var beatDur = 60 / bpm;
    var t = (startSec || 0) + beatIndex * beatDur;
    if (swing && beatIndex % 2 === 1) t += swing * beatDur;
    return t;
  }
  function nearestBeat(timeSec, bpm, startSec) {
    var beatDur = 60 / bpm;
    var pos = (timeSec - (startSec || 0)) / beatDur;
    var index = Math.round(pos);
    return {
      index: index,
      offsetMs: (pos - index) * beatDur * 1000,
      time: beatTime(index, bpm, startSec)
    };
  }

  // ---------- 琶音器與和聲進行工具 ----------
  var ARP_MODES = ['up', 'down', 'upDown', 'downUp', 'random', 'order'];
  // 把和弦音依模式排成琶音序列（steps 步），random 需 rng 保證可測。
  function arpeggiate(notes, mode, steps, rng) {
    if (!notes || !notes.length) return [];
    var sorted = notes.slice().sort(function (a, b) { return a - b; });
    var seq;
    if (mode === 'down') seq = sorted.slice().reverse();
    else if (mode === 'upDown') {
      seq = sorted.concat(sorted.slice(1, -1).reverse());
    } else if (mode === 'downUp') {
      var rev = sorted.slice().reverse();
      seq = rev.concat(rev.slice(1, -1).reverse());
    } else if (mode === 'order') seq = notes.slice();
    else seq = sorted;
    var out = [];
    var rand = rng || makeRng(42);
    for (var i = 0; i < (steps || seq.length); i++) {
      if (mode === 'random') out.push(seq[Math.floor(rand() * seq.length)]);
      else out.push(seq[i % seq.length]);
    }
    return out;
  }
  // 最近轉位（voice leading）：把下一個和弦的每個音移到離前和弦最近的八度，
  // 減少聲部跳躍，程序配樂換和弦時更順。
  function voiceLead(prevNotes, nextNotes) {
    if (!prevNotes || !prevNotes.length) return nextNotes.slice();
    return nextNotes.map(function (n, i) {
      var target = prevNotes[Math.min(i, prevNotes.length - 1)];
      var best = n, bestDist = Math.abs(n - target);
      [-24, -12, 12, 24].forEach(function (shift) {
        var cand = n + shift;
        var d = Math.abs(cand - target);
        if (d < bestDist) { bestDist = d; best = cand; }
      });
      return best;
    }).sort(function (a, b) { return a - b; });
  }
  // 和弦張力評分（示意）：依與主音關係、七音/減和弦等給 0..1，供生成器選和弦。
  function chordTension(chord, keyRoot) {
    if (!chord) return 0;
    var rootMidi = noteNameToMidi(keyRoot || 'C4') || 60;
    var pc = ((chord.rootMidi - rootMidi) % 12 + 12) % 12;
    var base = { 0: 0.05, 2: 0.35, 4: 0.3, 5: 0.25, 7: 0.55, 9: 0.2, 11: 0.7 };
    var t = base[pc] !== undefined ? base[pc] : 0.6;
    if (chord.type === 'dom7') t += 0.25;
    if (chord.type === 'dim' || chord.type === 'dim7') t += 0.3;
    if (chord.type === 'maj7' || chord.type === 'min7') t += 0.1;
    return clamp(t, 0, 1);
  }

  // ---------- 離線 PCM 渲染（純 JS 合成，可匯出 WAV） ----------
  // 把事件清單渲染成 Float32 樣本：振盪器波形近似 + 噪聲 + 包絡，
  // 供匯出音效/歌曲、或無 WebAudio 環境產生音檔。
  function waveSample(wave, phase) {
    var p = phase - Math.floor(phase);
    switch (wave) {
      case 'square': return p < 0.5 ? 1 : -1;
      case 'sawtooth': return p * 2 - 1;
      case 'triangle': return p < 0.5 ? p * 4 - 1 : 3 - p * 4;
      default: return Math.sin(p * Math.PI * 2);
    }
  }
  function renderEventsToPcm(events, durationSec, sampleRate, rng) {
    sampleRate = sampleRate || 22050;
    var total = Math.ceil(durationSec * sampleRate);
    var out = new Float32Array(total);
    var rand = rng || makeRng(1234);
    events.forEach(function (ev) {
      var start = Math.floor((ev.delay || 0) * sampleRate);
      var durSamples = Math.floor(ev.dur * sampleRate);
      var env = ev.env || { attack: 0.004, decay: Math.min(0.1, ev.dur * 0.6),
        sustain: 0.35, release: Math.min(0.09, ev.dur * 0.5) };
      var phase = 0;
      var lpState = 0;
      for (var i = 0; i < durSamples; i++) {
        var idx = start + i;
        if (idx < 0 || idx >= total) continue;
        var t = i / sampleRate;
        var gain = adsrGain(t, {
          attack: env.attack, decay: env.decay, sustain: env.sustain,
          hold: Math.max(0, ev.dur - env.attack - env.decay - env.release),
          release: env.release
        }) * ev.gain;
        var sample;
        if (ev.kind === 'noise') {
          var white = rand() * 2 - 1;
          // 一階低通近似濾波器掃頻
          var cutoff = ev.filterFreq + (ev.filterFreqEnd - ev.filterFreq) *
            (ev.dur > 0 ? t / ev.dur : 0);
          var alpha = clamp(cutoff / sampleRate, 0.01, 1);
          lpState += alpha * (white - lpState);
          sample = ev.filter === 'highpass' ? white - lpState : lpState * 2.2;
        } else {
          var freq = ev.freqEnd && ev.freqEnd !== ev.freq
            ? ev.freq * Math.pow(ev.freqEnd / ev.freq, ev.dur > 0 ? t / ev.dur : 0)
            : ev.freq;
          phase += freq / sampleRate;
          sample = waveSample(ev.wave, phase);
        }
        out[idx] += sample * gain;
      }
    });
    // 軟限幅，避免削波
    for (var j = 0; j < total; j++) {
      out[j] = Math.tanh(out[j]);
    }
    return out;
  }
  function renderSfxToPcm(name, opts) {
    opts = opts || {};
    var events = renderSfxEvents(name, opts);
    if (!events) return null;
    var dur = sfxDuration(name) + 0.15;
    return renderEventsToPcm(events, dur, opts.sampleRate, opts.rng);
  }
  function renderPatternToPcm(pattern, opts) {
    opts = opts || {};
    var loops = opts.loops || 1;
    var stepDur = stepDurationSec(pattern.bpm, pattern.stepsPerBar);
    var totalSteps = pattern.length * loops;
    var raw = patternEvents(pattern, 0, totalSteps);
    var events = [];
    raw.forEach(function (ev) {
      var inst = INSTRUMENTS[ev.instrument] || INSTRUMENTS.square;
      var evs;
      if (ev.drum || inst.kind === 'drum') {
        evs = drumEvents(inst.drum || 'kick', ev.velocity);
      } else {
        evs = [osc(inst.wave, midiToFreq(ev.midi), midiToFreq(ev.midi),
          Math.max(0.06, ev.duration * 0.92),
          { gain: inst.gain * ev.velocity, env: inst.env })];
      }
      evs.forEach(function (e) {
        var copy = {};
        for (var k in e) copy[k] = e[k];
        copy.delay = ev.time + (e.delay || 0);
        events.push(copy);
      });
    });
    var duration = totalSteps * stepDur + 0.4;
    return renderEventsToPcm(events, duration, opts.sampleRate, opts.rng);
  }
  // PCM → 16-bit WAV 位元組（Uint8Array），可直接存檔/下載。
  function pcmToWav(pcm, sampleRate) {
    sampleRate = sampleRate || 22050;
    var bytes = 44 + pcm.length * 2;
    var buffer = new ArrayBuffer(bytes);
    var view = new DataView(buffer);
    function writeStr(offset, str) {
      for (var i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    }
    writeStr(0, 'RIFF');
    view.setUint32(4, bytes - 8, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);            // PCM
    view.setUint16(22, 1, true);            // 單聲道
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, pcm.length * 2, true);
    for (var i = 0; i < pcm.length; i++) {
      view.setInt16(44 + i * 2, clamp(pcm[i], -1, 1) * 32767, true);
    }
    return new Uint8Array(buffer);
  }

  // ---------- MIDI 匯出（SMF format 0） ----------
  function vlq(value) {
    var bytes = [value & 0x7F];
    value >>= 7;
    while (value > 0) {
      bytes.unshift((value & 0x7F) | 0x80);
      value >>= 7;
    }
    return bytes;
  }
  // pattern → Standard MIDI File 位元組；鼓軌走 channel 10。
  function patternToMidi(pattern, opts) {
    opts = opts || {};
    var ticksPerBeat = opts.ticksPerBeat || 480;
    var stepsPerBeat = (pattern.stepsPerBar || 16) / 4;
    var ticksPerStep = ticksPerBeat / stepsPerBeat;
    var raw = patternEvents(pattern, 0, pattern.length);
    var notes = []; // {tick, type, channel, midi, velocity}
    raw.forEach(function (ev, i) {
      var inst = INSTRUMENTS[ev.instrument] || {};
      var isDrum = ev.drum || inst.kind === 'drum';
      var channel = isDrum ? 9 : (i % 8);
      var midi = isDrum
        ? ({ kick: 36, snare: 38, hat: 42, openHat: 46, tom: 45, clap: 39, crash: 49 }[inst.drum] || 36)
        : ev.midi;
      var startTick = Math.round(ev.step * ticksPerStep);
      var lenTicks = Math.max(30, Math.round(ev.lenSteps * ticksPerStep * 0.9));
      var vel = clamp(Math.round(ev.velocity * 100), 1, 127);
      notes.push({ tick: startTick, on: true, channel: channel, midi: midi, vel: vel });
      notes.push({ tick: startTick + lenTicks, on: false, channel: channel, midi: midi, vel: 0 });
    });
    notes.sort(function (a, b) {
      return a.tick - b.tick || (a.on === b.on ? 0 : (a.on ? 1 : -1));
    });
    var track = [];
    var usPerBeat = Math.round(60000000 / pattern.bpm);
    track.push.apply(track, vlq(0));
    track.push(0xFF, 0x51, 0x03,
      (usPerBeat >> 16) & 0xFF, (usPerBeat >> 8) & 0xFF, usPerBeat & 0xFF);
    var lastTick = 0;
    notes.forEach(function (n) {
      track.push.apply(track, vlq(Math.max(0, n.tick - lastTick)));
      lastTick = n.tick;
      track.push((n.on ? 0x90 : 0x80) | n.channel, n.midi & 0x7F, n.vel & 0x7F);
    });
    track.push.apply(track, vlq(0));
    track.push(0xFF, 0x2F, 0x00);
    var header = [
      0x4D, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1,
      (ticksPerBeat >> 8) & 0xFF, ticksPerBeat & 0xFF,
      0x4D, 0x54, 0x72, 0x6B,
      (track.length >> 24) & 0xFF, (track.length >> 16) & 0xFF,
      (track.length >> 8) & 0xFF, track.length & 0xFF
    ];
    return new Uint8Array(header.concat(track));
  }

  // ---------- Pattern 轉換與統計 ----------
  function clonePattern(pattern) {
    return createPattern({
      name: pattern.name, label: pattern.label, bpm: pattern.bpm,
      stepsPerBar: pattern.stepsPerBar, swing: pattern.swing,
      loop: pattern.loop, length: pattern.length,
      tracks: pattern.tracks.map(function (t) {
        return {
          name: t.name, instrument: t.instrument, gain: t.gain,
          steps: t.steps.map(function (cell) {
            if (!cell) return null;
            var cells = Array.isArray(cell) ? cell : [cell];
            var copies = cells.map(function (c) {
              var copy = {};
              for (var k in c) copy[k] = c[k];
              return copy;
            });
            return Array.isArray(cell) ? copies : copies[0];
          })
        };
      })
    });
  }
  // 移調整個 pattern（鼓軌不動），可選吸附回音階
  function transposePattern(pattern, semitones, quantize) {
    var out = clonePattern(pattern);
    out.tracks.forEach(function (track) {
      var inst = INSTRUMENTS[track.instrument] || {};
      if (inst.kind === 'drum') return;
      track.steps.forEach(function (cell) {
        if (!cell) return;
        (Array.isArray(cell) ? cell : [cell]).forEach(function (c) {
          if (c.midi !== undefined) {
            c.midi += semitones;
            if (quantize) {
              c.midi = quantizeToScale(c.midi, quantize.root, quantize.scale);
            }
          }
        });
      });
    });
    return out;
  }
  function patternStats(pattern) {
    var events = patternEvents(pattern, 0, pattern.length);
    var notes = events.filter(function (e) { return !e.drum; });
    var drums = events.filter(function (e) { return e.drum; });
    var midis = notes.map(function (e) { return e.midi; });
    var stepDur = stepDurationSec(pattern.bpm, pattern.stepsPerBar);
    return {
      name: pattern.name, bpm: pattern.bpm,
      lengthSteps: pattern.length,
      bars: pattern.length / (pattern.stepsPerBar || 16),
      durationSec: pattern.length * stepDur,
      trackCount: pattern.tracks.length,
      noteCount: notes.length, drumHits: drums.length,
      lowestMidi: midis.length ? Math.min.apply(null, midis) : null,
      highestMidi: midis.length ? Math.max.apply(null, midis) : null,
      density: events.length / Math.max(1, pattern.length)
    };
  }
  // 節拍器 pattern（錄音預備拍 / 練習用）：每拍一聲、第一拍重音
  function metronomePattern(bpm, beatsPerBar, bars) {
    beatsPerBar = beatsPerBar || 4;
    bars = bars || 1;
    var stepsPerBar = beatsPerBar * 4;
    var accent = [], tick = [];
    for (var i = 0; i < stepsPerBar * bars; i++) {
      var beat = i % 4 === 0;
      var first = i % stepsPerBar === 0;
      accent.push(first ? { midi: 88, len: 1, vel: 1 } : null);
      tick.push(beat && !first ? { midi: 76, len: 1, vel: 0.7 } : null);
    }
    return createPattern({
      name: 'metronome', label: '節拍器', bpm: bpm || 120,
      stepsPerBar: stepsPerBar, length: stepsPerBar * bars,
      tracks: [
        { name: '重音', instrument: 'sine', steps: accent },
        { name: '拍點', instrument: 'sine', gain: 0.7, steps: tick }
      ]
    });
  }

  // ---------- 預設引擎與模組函數 ----------
  var defaultEngine = new AudioEngine();
  function playSfx(name, opts) { return defaultEngine.playSfx(name, opts); }
  function playMusic(name, opts) { return defaultEngine.playMusic(name, opts); }
  function stopMusic() { return defaultEngine.stopMusic(); }

  // ---------- 匯出 ----------
  E.audio = {
    AudioEngine: AudioEngine,
    Sequencer: Sequencer,
    engine: defaultEngine,
    playSfx: playSfx,
    playMusic: playMusic,
    stopMusic: stopMusic,
    // 樂理
    midiToFreq: midiToFreq,
    freqToMidi: freqToMidi,
    midiToNoteName: midiToNoteName,
    noteNameToMidi: noteNameToMidi,
    noteToFreq: noteToFreq,
    centsBetween: centsBetween,
    transpose: transpose,
    intervalName: intervalName,
    scaleNotes: scaleNotes,
    scaleDegree: scaleDegree,
    isInScale: isInScale,
    quantizeToScale: quantizeToScale,
    chordNotes: chordNotes,
    chordName: chordName,
    parseChordSymbol: parseChordSymbol,
    romanToChord: romanToChord,
    progressionChords: progressionChords,
    keySignature: keySignature,
    SCALES: SCALES,
    CHORDS: CHORDS,
    PROGRESSIONS: PROGRESSIONS,
    NOTE_NAMES: NOTE_NAMES,
    NOTE_NAMES_ZH: NOTE_NAMES_ZH,
    CIRCLE_OF_FIFTHS: CIRCLE_OF_FIFTHS,
    // 音效
    SFX_PRESETS: SFX_PRESETS,
    sfxNames: sfxNames,
    renderSfxEvents: renderSfxEvents,
    sfxDuration: sfxDuration,
    drumEvents: drumEvents,
    INSTRUMENTS: INSTRUMENTS,
    // 音序
    createPattern: createPattern,
    parseTrackString: parseTrackString,
    patternEvents: patternEvents,
    expandSections: expandSections,
    stepDurationSec: stepDurationSec,
    SONG_PRESETS: SONG_PRESETS,
    songNames: songNames,
    // 生成
    generateSong: generateSong,
    generateIntensityLayers: generateIntensityLayers,
    RHYTHM_PATTERNS: RHYTHM_PATTERNS,
    makeRng: makeRng,
    // 空間與包絡
    spatialize: spatialize,
    dopplerFactor: dopplerFactor,
    adsrGain: adsrGain,
    adsrDuration: adsrDuration,
    dbToGain: dbToGain,
    gainToDb: gainToDb,
    // 節奏
    judgeTiming: judgeTiming,
    JUDGE_WINDOWS: JUDGE_WINDOWS,
    beatTime: beatTime,
    nearestBeat: nearestBeat,
    arpeggiate: arpeggiate,
    ARP_MODES: ARP_MODES,
    voiceLead: voiceLead,
    chordTension: chordTension,
    waveSample: waveSample,
    renderEventsToPcm: renderEventsToPcm,
    renderSfxToPcm: renderSfxToPcm,
    renderPatternToPcm: renderPatternToPcm,
    pcmToWav: pcmToWav,
    patternToMidi: patternToMidi,
    clonePattern: clonePattern,
    transposePattern: transposePattern,
    patternStats: patternStats,
    metronomePattern: metronomePattern,
    create: function (opts) { return new AudioEngine(opts); }
  };
  E.AudioEngine = AudioEngine;
})();
