// WhiskyBoss Studio — 合成器引擎 (js/daw-synth.js)
// 七種引擎：類比減法 / FM / 波表 / 加法 / Karplus-Strong 撥弦 /
// 噪音質地 / 模態物理。兩條路徑共用同一份參數定義：
//   1. 純 DSP：renderNote() 直接算出 Float32Array，Node 可無頭測試，
//      載入時不碰 AudioContext、不碰 DOM。
//   2. WebAudio：createVoice(ctx, ...) 用呼叫端傳入的 AudioContext
//      組節點圖即時發聲。
// 參數描述子 PARAMS 讓 UI 自動長出旋鈕；預設音色、隨機化、變異、
// 音色插值、聲部配置器（複音/竊取/單音/延音踏板/滑音輪）都在這裡。
var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.daw = KOS.daw || {};
(function () {
  'use strict';

  var TAU = Math.PI * 2;
  var DEFAULT_SR = 44100;
  var A4_FREQ = 440;
  var A4_MIDI = 69;

  // ------------------------------------------------------------------
  // 基礎數學
  // ------------------------------------------------------------------
  function clamp(v, lo, hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }
  function clamp01(v) {
    return clamp(v, 0, 1);
  }
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }
  function invLerp(a, b, v) {
    if (b === a) return 0;
    return (v - a) / (b - a);
  }
  function mapRange(v, inLo, inHi, outLo, outHi) {
    return lerp(outLo, outHi, clamp01(invLerp(inLo, inHi, v)));
  }
  function smoothstep(edge0, edge1, x) {
    var t = clamp01((x - edge0) / (edge1 - edge0));
    return t * t * (3 - 2 * t);
  }
  function smootherstep(edge0, edge1, x) {
    var t = clamp01((x - edge0) / (edge1 - edge0));
    return t * t * t * (t * (t * 6 - 15) + 10);
  }
  function isFiniteNumber(v) {
    return typeof v === 'number' && isFinite(v);
  }
  function numOr(v, fallback) {
    return isFiniteNumber(v) ? v : fallback;
  }
  function sign(v) {
    if (v > 0) return 1;
    if (v < 0) return -1;
    return 0;
  }
  function frac(v) {
    return v - Math.floor(v);
  }
  function wrapPhase(phase) {
    var p = phase - Math.floor(phase);
    return p < 0 ? p + 1 : p;
  }
  function dbToGain(db) {
    return Math.pow(10, db / 20);
  }
  function gainToDb(gain) {
    if (gain <= 0) return -Infinity;
    return 20 * Math.log10(gain);
  }
  function centsToRatio(cents) {
    return Math.pow(2, cents / 1200);
  }
  function ratioToCents(ratio) {
    return 1200 * Math.log2(ratio);
  }
  function semitonesToRatio(semi) {
    return Math.pow(2, semi / 12);
  }
  function ratioToSemitones(ratio) {
    return 12 * Math.log2(ratio);
  }
  function midiToFreq(midi, a4) {
    var ref = isFiniteNumber(a4) && a4 > 0 ? a4 : A4_FREQ;
    return ref * Math.pow(2, (midi - A4_MIDI) / 12);
  }
  function freqToMidi(freq, a4) {
    var ref = isFiniteNumber(a4) && a4 > 0 ? a4 : A4_FREQ;
    if (freq <= 0) return 0;
    return A4_MIDI + 12 * Math.log2(freq / ref);
  }
  function midiToName(midi) {
    var names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    var m = Math.round(midi);
    var octave = Math.floor(m / 12) - 1;
    return names[((m % 12) + 12) % 12] + octave;
  }
  function nameToMidi(name) {
    if (typeof name !== 'string') return null;
    var match = /^([A-Ga-g])([#b]?)(-?\d+)$/.exec(name.trim());
    if (!match) return null;
    var base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[match[1].toUpperCase()];
    if (match[2] === '#') base += 1;
    if (match[2] === 'b') base -= 1;
    var octave = parseInt(match[3], 10);
    return (octave + 1) * 12 + base;
  }
  function isBlackKey(midi) {
    var pc = ((Math.round(midi) % 12) + 12) % 12;
    return pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;
  }
  // 力度曲線：linear / soft（輕觸也出聲）/ hard（要大力）/ fixed
  function velocityCurve(vel, curveIndex) {
    var v = clamp01(numOr(vel, 0.8));
    if (curveIndex === 1) return Math.sqrt(v);
    if (curveIndex === 2) return v * v;
    if (curveIndex === 3) return 0.85;
    return v;
  }
  // 鍵盤追蹤：cutoff 依音高以 keyTrack 比例跟著移（1 = 完全跟隨八度）
  function keyTrackedCutoff(cutoff, midi, keyTrack, refMidi) {
    var ref = isFiniteNumber(refMidi) ? refMidi : 60;
    var octaves = (midi - ref) / 12;
    return cutoff * Math.pow(2, octaves * clamp01(keyTrack));
  }
  // 單極點平滑係數：timeConstant 秒內趨近目標
  function smoothingCoeff(timeConstant, sampleRate) {
    if (timeConstant <= 0) return 1;
    return 1 - Math.exp(-1 / (timeConstant * sampleRate));
  }
  function expApproach(current, target, coeff) {
    return current + (target - current) * coeff;
  }
  // 等功率聲像定律
  function panGains(pan) {
    var p = clamp(numOr(pan, 0), -1, 1);
    var angle = (p + 1) * Math.PI / 4;
    return { left: Math.cos(angle), right: Math.sin(angle) };
  }
  function equalPowerCrossfade(t) {
    var angle = clamp01(t) * Math.PI / 2;
    return { a: Math.cos(angle), b: Math.sin(angle) };
  }
  // 滑音（portamento）：以固定時間常數在半音空間滑動
  function glideStep(currentMidi, targetMidi, glideSeconds, sampleRate) {
    if (glideSeconds <= 0.0005) return targetMidi;
    var coeff = smoothingCoeff(glideSeconds / 3, sampleRate);
    var next = currentMidi + (targetMidi - currentMidi) * coeff;
    if (Math.abs(targetMidi - next) < 0.001) return targetMidi;
    return next;
  }
  // unison 各聲部的 detune（音分）與聲像位置，對稱展開
  function unisonSpread(count, detuneCents, spread) {
    var voices = [];
    var n = Math.max(1, Math.round(count));
    for (var i = 0; i < n; i++) {
      var pos = n === 1 ? 0 : (i / (n - 1)) * 2 - 1;
      voices.push({
        detuneCents: pos * detuneCents,
        pan: pos * clamp01(numOr(spread, 0.7)),
        gain: 1 / Math.sqrt(n),
        phaseOffset: frac(i * 0.6180339887)
      });
    }
    return voices;
  }

  // ------------------------------------------------------------------
  // 種子亂數（可重現的隨機音色 / 噪音）
  // ------------------------------------------------------------------
  function makeRng(seed) {
    var state = (Math.floor(Math.abs(numOr(seed, 1))) >>> 0) || 1;
    function next() {
      // mulberry32
      state = (state + 0x6D2B79F5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    return {
      next: next,
      range: function (lo, hi) { return lo + next() * (hi - lo); },
      int: function (lo, hi) { return lo + Math.floor(next() * (hi - lo + 1)); },
      pick: function (arr) { return arr[Math.floor(next() * arr.length)]; },
      chance: function (p) { return next() < p; },
      bipolar: function () { return next() * 2 - 1; },
      // 近似常態分佈（Box-Muller）
      gaussian: function (mean, sd) {
        var u = Math.max(next(), 1e-9);
        var v = next();
        var z = Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
        return mean + z * sd;
      }
    };
  }
  function hashString(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  // ------------------------------------------------------------------
  // 調律系統（示意：以 C 為根的音分表，套用到任意根音）
  // ------------------------------------------------------------------
  var TUNINGS = {
    equal: {
      name: '平均律',
      cents: [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100]
    },
    just: {
      name: '純律（五限）',
      cents: [0, 111.73, 203.91, 315.64, 386.31, 498.04, 590.22,
        701.96, 813.69, 884.36, 1017.60, 1088.27]
    },
    pythagorean: {
      name: '畢氏律',
      cents: [0, 113.69, 203.91, 294.14, 407.82, 498.04, 611.73,
        701.96, 815.64, 905.87, 996.09, 1109.78]
    },
    meantone: {
      name: '中庸全音律（1/4 逗點）',
      cents: [0, 76.05, 193.16, 310.26, 386.31, 503.42, 579.47,
        696.58, 772.63, 889.74, 1006.84, 1082.89]
    },
    werckmeister: {
      name: 'Werckmeister III',
      cents: [0, 90.22, 192.18, 294.14, 390.62, 498.04, 588.27,
        696.09, 792.18, 888.27, 996.09, 1092.18]
    }
  };
  function tunedMidi(midi, tuningKey, rootPc) {
    var tuning = TUNINGS[tuningKey] || TUNINGS.equal;
    var root = ((Math.round(numOr(rootPc, 0)) % 12) + 12) % 12;
    var m = Math.round(midi);
    var pc = (((m - root) % 12) + 12) % 12;
    var octaveBase = m - (((m - root) % 12) + 12) % 12;
    return octaveBase + tuning.cents[pc] / 100;
  }
  function tunedFreq(midi, tuningKey, rootPc, a4) {
    return midiToFreq(tunedMidi(midi, tuningKey, rootPc), a4);
  }

  // 音階量化（給琶音/隨機旋律用）
  var SCALES = {
    major: { name: '大調', steps: [0, 2, 4, 5, 7, 9, 11] },
    minor: { name: '自然小調', steps: [0, 2, 3, 5, 7, 8, 10] },
    dorian: { name: 'Dorian', steps: [0, 2, 3, 5, 7, 9, 10] },
    phrygian: { name: 'Phrygian', steps: [0, 1, 3, 5, 7, 8, 10] },
    lydian: { name: 'Lydian', steps: [0, 2, 4, 6, 7, 9, 11] },
    mixolydian: { name: 'Mixolydian', steps: [0, 2, 4, 5, 7, 9, 10] },
    harmonicMinor: { name: '和聲小調', steps: [0, 2, 3, 5, 7, 8, 11] },
    melodicMinor: { name: '旋律小調', steps: [0, 2, 3, 5, 7, 9, 11] },
    pentatonicMajor: { name: '大調五聲', steps: [0, 2, 4, 7, 9] },
    pentatonicMinor: { name: '小調五聲', steps: [0, 3, 5, 7, 10] },
    blues: { name: '藍調', steps: [0, 3, 5, 6, 7, 10] },
    wholeTone: { name: '全音階', steps: [0, 2, 4, 6, 8, 10] },
    diminished: { name: '減音階', steps: [0, 2, 3, 5, 6, 8, 9, 11] },
    chromatic: { name: '半音階', steps: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
    hirajoshi: { name: '平調子', steps: [0, 2, 3, 7, 8] },
    insen: { name: '陰旋法', steps: [0, 1, 5, 7, 10] }
  };
  function quantizeToScale(midi, scaleKey, rootPc) {
    var scale = SCALES[scaleKey] || SCALES.major;
    var root = ((Math.round(numOr(rootPc, 0)) % 12) + 12) % 12;
    var best = Math.round(midi);
    var bestDist = Infinity;
    for (var cand = Math.round(midi) - 6; cand <= Math.round(midi) + 6; cand++) {
      var pc = (((cand - root) % 12) + 12) % 12;
      if (scale.steps.indexOf(pc) === -1) continue;
      var dist = Math.abs(cand - midi);
      if (dist < bestDist) {
        bestDist = dist;
        best = cand;
      }
    }
    return best;
  }
  function scaleDegreeToMidi(degree, scaleKey, rootMidi) {
    var scale = SCALES[scaleKey] || SCALES.major;
    var len = scale.steps.length;
    var octave = Math.floor(degree / len);
    var idx = ((degree % len) + len) % len;
    return rootMidi + octave * 12 + scale.steps[idx];
  }
  function chordTones(rootMidi, quality) {
    var table = {
      maj: [0, 4, 7], min: [0, 3, 7], dim: [0, 3, 6], aug: [0, 4, 8],
      sus2: [0, 2, 7], sus4: [0, 5, 7], maj7: [0, 4, 7, 11],
      dom7: [0, 4, 7, 10], min7: [0, 3, 7, 10], halfDim7: [0, 3, 6, 10],
      dim7: [0, 3, 6, 9], minMaj7: [0, 3, 7, 11], maj9: [0, 4, 7, 11, 14],
      min9: [0, 3, 7, 10, 14], dom9: [0, 4, 7, 10, 14],
      add9: [0, 4, 7, 14], six: [0, 4, 7, 9], min6: [0, 3, 7, 9],
      power: [0, 7, 12], quartal: [0, 5, 10, 15]
    };
    var steps = table[quality] || table.maj;
    return steps.map(function (s) { return rootMidi + s; });
  }

  // ------------------------------------------------------------------
  // 振盪器波形（PolyBLEP 抗鋸齒）
  // phase 與 dt 皆以「週期」為單位：dt = freq / sampleRate
  // ------------------------------------------------------------------
  var WAVE_NAMES = ['鋸齒波', '方波', '三角波', '正弦波', '脈衝波'];
  var WAVE_KEYS = ['saw', 'square', 'triangle', 'sine', 'pulse'];
  function waveIndex(wave) {
    if (typeof wave === 'number') return clamp(Math.round(wave), 0, 4);
    var idx = WAVE_KEYS.indexOf(wave);
    return idx === -1 ? 0 : idx;
  }
  // PolyBLEP 殘差：修正在不連續點附近的一個取樣區間
  function polyBlep(phase, dt) {
    if (dt <= 0) return 0;
    if (phase < dt) {
      var t = phase / dt;
      return t + t - t * t - 1;
    }
    if (phase > 1 - dt) {
      var u = (phase - 1) / dt;
      return u * u + u + u + 1;
    }
    return 0;
  }
  // PolyBLAMP：三角波轉角的修正（積分版 BLEP）
  function polyBlamp(phase, dt) {
    if (dt <= 0) return 0;
    if (phase < dt) {
      var t = phase / dt - 1;
      return -t * t * t * t / 3;
    }
    if (phase > 1 - dt) {
      var u = (phase - 1) / dt + 1;
      return u * u * u * u / 3;
    }
    return 0;
  }
  function oscSaw(phase, dt) {
    var p = wrapPhase(phase);
    var naive = 2 * p - 1;
    return naive - polyBlep(p, dt);
  }
  function oscSquare(phase, dt) {
    var p = wrapPhase(phase);
    var naive = p < 0.5 ? 1 : -1;
    var v = naive + polyBlep(p, dt);
    v -= polyBlep(wrapPhase(p + 0.5), dt);
    return v;
  }
  function oscPulse(phase, dt, pulseWidth) {
    var p = wrapPhase(phase);
    var pw = clamp(numOr(pulseWidth, 0.5), 0.02, 0.98);
    var naive = p < pw ? 1 : -1;
    var v = naive + polyBlep(p, dt);
    v -= polyBlep(wrapPhase(p - pw + 1), dt);
    // 去除脈衝波的直流偏移
    return v - (2 * pw - 1);
  }
  function oscTriangle(phase, dt) {
    var p = wrapPhase(phase);
    var naive = 2 * Math.abs(2 * p - 1) - 1;
    // 轉角在 0 與 0.5，BLAMP 修正量與 dt 成正比
    var corr = polyBlamp(p, dt) - polyBlamp(wrapPhase(p + 0.5), dt);
    return naive + 4 * dt * corr;
  }
  function oscSine(phase) {
    return Math.sin(TAU * wrapPhase(phase));
  }
  function oscSample(wave, phase, dt, pulseWidth) {
    switch (waveIndex(wave)) {
      case 0: return oscSaw(phase, dt);
      case 1: return oscSquare(phase, dt);
      case 2: return oscTriangle(phase, dt);
      case 3: return oscSine(phase);
      case 4: return oscPulse(phase, dt, pulseWidth);
      default: return oscSaw(phase, dt);
    }
  }
  // 無抗鋸齒的樸素波形（波表烘焙 / 低頻 LFO 用）
  function naiveWave(wave, phase, pulseWidth) {
    var p = wrapPhase(phase);
    switch (waveIndex(wave)) {
      case 0: return 2 * p - 1;
      case 1: return p < 0.5 ? 1 : -1;
      case 2: return 2 * Math.abs(2 * p - 1) - 1;
      case 3: return Math.sin(TAU * p);
      case 4: return p < clamp(numOr(pulseWidth, 0.5), 0.02, 0.98) ? 1 : -1;
      default: return 2 * p - 1;
    }
  }
  // 相位扭曲（phase distortion，Casio CZ 風格）：把正弦的相位軸折彎
  function phaseDistortSine(phase, amount) {
    var p = wrapPhase(phase);
    var a = clamp01(amount);
    var breakpoint = 0.5 - a * 0.42;
    var warped;
    if (p < breakpoint) {
      warped = (p / breakpoint) * 0.5;
    } else {
      warped = 0.5 + ((p - breakpoint) / (1 - breakpoint)) * 0.5;
    }
    return Math.sin(TAU * warped);
  }
  // 波形折疊（wavefolding）：超出門檻就鏡射回來，產生奇次諧波
  function waveFold(x, amount) {
    var drive = 1 + clamp01(amount) * 7;
    var v = x * drive;
    // 反覆鏡射到 [-1, 1]
    var guard = 0;
    while ((v > 1 || v < -1) && guard < 16) {
      if (v > 1) v = 2 - v;
      if (v < -1) v = -2 - v;
      guard++;
    }
    return clamp(v, -1, 1);
  }
  function softClip(x, amount) {
    var drive = 1 + clamp01(amount) * 9;
    return Math.tanh(x * drive) / Math.tanh(drive * 0.7);
  }
  function hardClip(x, amount) {
    var drive = 1 + clamp01(amount) * 9;
    return clamp(x * drive, -1, 1);
  }
  function cubicClip(x, amount) {
    var drive = 1 + clamp01(amount) * 4;
    var v = clamp(x * drive, -1.5, 1.5);
    return (v - v * v * v / 3) * 1.2;
  }
  function bitCrush(x, bits) {
    var levels = Math.pow(2, clamp(Math.round(bits), 1, 16));
    return Math.round(x * levels) / levels;
  }
  function rectify(x, amount) {
    var a = clamp01(amount);
    return lerp(x, Math.abs(x) * 2 - 0.6, a);
  }
  function waveshape(x, kind, amount) {
    switch (kind) {
      case 0: return softClip(x, amount);
      case 1: return hardClip(x, amount);
      case 2: return waveFold(x, amount);
      case 3: return cubicClip(x, amount);
      case 4: return bitCrush(x, 16 - clamp01(amount) * 13);
      case 5: return rectify(x, amount);
      default: return softClip(x, amount);
    }
  }
  var SHAPER_NAMES = ['軟削波', '硬削波', '波形折疊', '三次削波', '位元粉碎', '整流'];

  // 有狀態振盪器：給渲染迴圈用，支援硬同步與類比漂移
  function Oscillator(wave, sampleRate, seed) {
    this.wave = waveIndex(wave);
    this.sampleRate = sampleRate || DEFAULT_SR;
    this.phase = 0;
    this.freq = 440;
    this.pulseWidth = 0.5;
    this.driftAmount = 0;
    this.driftPhase = makeRng(seed || 7).next() * TAU;
    this.driftValue = 1;
    this.driftCounter = 0;
    this.driftRate = 0.13 + makeRng((seed || 7) + 3).next() * 0.4;
    this.time = 0;
    this.wrapped = false;
  }
  Oscillator.prototype.reset = function (phase) {
    this.phase = wrapPhase(numOr(phase, 0));
    this.wrapped = false;
  };
  Oscillator.prototype.setFreq = function (freq) {
    this.freq = clamp(freq, 0.01, this.sampleRate * 0.49);
  };
  Oscillator.prototype.next = function () {
    // 漂移是慢變量，每 64 取樣更新一次即可
    if (this.driftAmount > 0 && (this.driftCounter++ & 63) === 0) {
      var cents = Math.sin(this.driftPhase + this.time * this.driftRate * TAU);
      cents += 0.5 * Math.sin(this.driftPhase * 1.7 + this.time * this.driftRate * 2.63 * TAU);
      this.driftValue = centsToRatio(cents * this.driftAmount * 6);
    }
    var drift = this.driftAmount > 0 ? this.driftValue : 1;
    var dt = (this.freq * drift) / this.sampleRate;
    var sample = oscSample(this.wave, this.phase, dt, this.pulseWidth);
    this.phase += dt;
    this.wrapped = false;
    if (this.phase >= 1) {
      this.phase -= Math.floor(this.phase);
      this.wrapped = true;
    }
    this.time += 1 / this.sampleRate;
    return sample;
  };

  // ------------------------------------------------------------------
  // 噪音來源（白 / 粉紅 / 棕 / 藍 / 紫，皆有狀態）
  // ------------------------------------------------------------------
  function NoiseSource(color, seed) {
    this.color = color || 0; // 0 白 1 粉紅 2 棕 3 藍 4 紫
    this.rng = makeRng(seed || 12345);
    // Paul Kellet 粉紅噪音濾波器狀態
    this.b0 = 0; this.b1 = 0; this.b2 = 0;
    this.b3 = 0; this.b4 = 0; this.b5 = 0; this.b6 = 0;
    this.brown = 0;
    this.prevWhite = 0;
    this.prevBlue = 0;
  }
  NoiseSource.prototype.white = function () {
    return this.rng.next() * 2 - 1;
  };
  NoiseSource.prototype.next = function () {
    var white = this.white();
    switch (this.color) {
      case 1: {
        this.b0 = 0.99886 * this.b0 + white * 0.0555179;
        this.b1 = 0.99332 * this.b1 + white * 0.0750759;
        this.b2 = 0.96900 * this.b2 + white * 0.1538520;
        this.b3 = 0.86650 * this.b3 + white * 0.3104856;
        this.b4 = 0.55000 * this.b4 + white * 0.5329522;
        this.b5 = -0.7616 * this.b5 - white * 0.0168980;
        var pink = this.b0 + this.b1 + this.b2 + this.b3 + this.b4 + this.b5;
        pink += this.b6 + white * 0.5362;
        this.b6 = white * 0.115926;
        return pink * 0.11;
      }
      case 2: {
        this.brown = (this.brown + 0.02 * white) / 1.02;
        return this.brown * 3.5;
      }
      case 3: {
        var blue = white - this.prevWhite;
        this.prevWhite = white;
        return blue * 0.5;
      }
      case 4: {
        var diff = white - this.prevWhite;
        this.prevWhite = white;
        var violet = diff - this.prevBlue;
        this.prevBlue = diff;
        return violet * 0.35;
      }
      default:
        return white;
    }
  };
  var NOISE_COLOR_NAMES = ['白噪音', '粉紅噪音', '棕色噪音', '藍色噪音', '紫色噪音'];
  function renderNoiseBuffer(seconds, sampleRate, color, seed) {
    var n = Math.max(1, Math.round(seconds * sampleRate));
    var out = new Float32Array(n);
    var src = new NoiseSource(color, seed);
    for (var i = 0; i < n; i++) out[i] = src.next();
    return out;
  }

  // ------------------------------------------------------------------
  // 濾波器：RBJ biquad / 一極點 / 梯形（Moog 近似）/ 狀態變量
  // ------------------------------------------------------------------
  var FILTER_TYPE_NAMES = ['低通', '高通', '帶通', '陷波', '峰值', '低架', '高架', '全通'];
  var FILTER_TYPE_KEYS = ['lowpass', 'highpass', 'bandpass', 'notch',
    'peaking', 'lowshelf', 'highshelf', 'allpass'];
  function filterTypeIndex(type) {
    if (typeof type === 'number') return clamp(Math.round(type), 0, 7);
    var idx = FILTER_TYPE_KEYS.indexOf(type);
    return idx === -1 ? 0 : idx;
  }
  // RBJ Audio EQ Cookbook 係數；gainDb 只給 peak/shelf 用
  function biquadCoefficients(type, freq, q, sampleRate, gainDb) {
    var sr = sampleRate || DEFAULT_SR;
    var f = clamp(freq, 10, sr * 0.49);
    var qq = clamp(numOr(q, 0.7071), 0.1, 40);
    var w0 = TAU * f / sr;
    var cosW = Math.cos(w0);
    var sinW = Math.sin(w0);
    var alpha = sinW / (2 * qq);
    var a0, a1, a2, b0, b1, b2;
    var bigA = Math.pow(10, numOr(gainDb, 0) / 40);
    switch (filterTypeIndex(type)) {
      case 1: // highpass
        b0 = (1 + cosW) / 2; b1 = -(1 + cosW); b2 = (1 + cosW) / 2;
        a0 = 1 + alpha; a1 = -2 * cosW; a2 = 1 - alpha;
        break;
      case 2: // bandpass（常數 0 dB 峰值增益）
        b0 = alpha; b1 = 0; b2 = -alpha;
        a0 = 1 + alpha; a1 = -2 * cosW; a2 = 1 - alpha;
        break;
      case 3: // notch
        b0 = 1; b1 = -2 * cosW; b2 = 1;
        a0 = 1 + alpha; a1 = -2 * cosW; a2 = 1 - alpha;
        break;
      case 4: { // peaking
        b0 = 1 + alpha * bigA; b1 = -2 * cosW; b2 = 1 - alpha * bigA;
        a0 = 1 + alpha / bigA; a1 = -2 * cosW; a2 = 1 - alpha / bigA;
        break;
      }
      case 5: { // lowshelf
        var shelfAlpha = sinW / 2 * Math.sqrt((bigA + 1 / bigA) * (1 / 0.9 - 1) + 2);
        var twoSqrtA = 2 * Math.sqrt(bigA) * shelfAlpha;
        b0 = bigA * ((bigA + 1) - (bigA - 1) * cosW + twoSqrtA);
        b1 = 2 * bigA * ((bigA - 1) - (bigA + 1) * cosW);
        b2 = bigA * ((bigA + 1) - (bigA - 1) * cosW - twoSqrtA);
        a0 = (bigA + 1) + (bigA - 1) * cosW + twoSqrtA;
        a1 = -2 * ((bigA - 1) + (bigA + 1) * cosW);
        a2 = (bigA + 1) + (bigA - 1) * cosW - twoSqrtA;
        break;
      }
      case 6: { // highshelf
        var hsAlpha = sinW / 2 * Math.sqrt((bigA + 1 / bigA) * (1 / 0.9 - 1) + 2);
        var hsTwo = 2 * Math.sqrt(bigA) * hsAlpha;
        b0 = bigA * ((bigA + 1) + (bigA - 1) * cosW + hsTwo);
        b1 = -2 * bigA * ((bigA - 1) + (bigA + 1) * cosW);
        b2 = bigA * ((bigA + 1) + (bigA - 1) * cosW - hsTwo);
        a0 = (bigA + 1) - (bigA - 1) * cosW + hsTwo;
        a1 = 2 * ((bigA - 1) - (bigA + 1) * cosW);
        a2 = (bigA + 1) - (bigA - 1) * cosW - hsTwo;
        break;
      }
      case 7: // allpass
        b0 = 1 - alpha; b1 = -2 * cosW; b2 = 1 + alpha;
        a0 = 1 + alpha; a1 = -2 * cosW; a2 = 1 - alpha;
        break;
      default: // lowpass
        b0 = (1 - cosW) / 2; b1 = 1 - cosW; b2 = (1 - cosW) / 2;
        a0 = 1 + alpha; a1 = -2 * cosW; a2 = 1 - alpha;
        break;
    }
    return {
      b0: b0 / a0, b1: b1 / a0, b2: b2 / a0,
      a1: a1 / a0, a2: a2 / a0
    };
  }
  function Biquad(type, freq, q, sampleRate) {
    this.sampleRate = sampleRate || DEFAULT_SR;
    this.type = filterTypeIndex(type);
    this.freq = freq || 1000;
    this.q = q || 0.7071;
    this.gainDb = 0;
    this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0;
    this.coeff = biquadCoefficients(this.type, this.freq, this.q, this.sampleRate, 0);
  }
  Biquad.prototype.set = function (type, freq, q, gainDb) {
    this.type = filterTypeIndex(type);
    this.freq = freq;
    this.q = q;
    this.gainDb = numOr(gainDb, 0);
    this.coeff = biquadCoefficients(this.type, freq, q, this.sampleRate, this.gainDb);
  };
  Biquad.prototype.setFreqQ = function (freq, q) {
    this.freq = freq;
    this.q = q;
    this.coeff = biquadCoefficients(this.type, freq, q, this.sampleRate, this.gainDb);
  };
  Biquad.prototype.reset = function () {
    this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0;
  };
  Biquad.prototype.process = function (x) {
    var c = this.coeff;
    var y = c.b0 * x + c.b1 * this.x1 + c.b2 * this.x2
      - c.a1 * this.y1 - c.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x;
    this.y2 = this.y1; this.y1 = y;
    return y;
  };
  Biquad.prototype.processBlock = function (input, output) {
    var out = output || new Float32Array(input.length);
    for (var i = 0; i < input.length; i++) out[i] = this.process(input[i]);
    return out;
  };
  // 頻率響應大小（畫曲線 / 測試用）
  Biquad.prototype.magnitudeAt = function (freq) {
    var w = TAU * freq / this.sampleRate;
    var c = this.coeff;
    var cosW = Math.cos(w), cos2W = Math.cos(2 * w);
    var sinW = Math.sin(w), sin2W = Math.sin(2 * w);
    var numRe = c.b0 + c.b1 * cosW + c.b2 * cos2W;
    var numIm = -(c.b1 * sinW + c.b2 * sin2W);
    var denRe = 1 + c.a1 * cosW + c.a2 * cos2W;
    var denIm = -(c.a1 * sinW + c.a2 * sin2W);
    var num = Math.sqrt(numRe * numRe + numIm * numIm);
    var den = Math.sqrt(denRe * denRe + denIm * denIm);
    return den === 0 ? 0 : num / den;
  };
  function OnePole(sampleRate) {
    this.sampleRate = sampleRate || DEFAULT_SR;
    this.state = 0;
    this.coeff = 0.5;
    this.mode = 0; // 0 低通 1 高通
  }
  OnePole.prototype.setCutoff = function (freq) {
    var f = clamp(freq, 5, this.sampleRate * 0.49);
    this.coeff = 1 - Math.exp(-TAU * f / this.sampleRate);
  };
  OnePole.prototype.process = function (x) {
    this.state += this.coeff * (x - this.state);
    return this.mode === 1 ? x - this.state : this.state;
  };
  OnePole.prototype.reset = function () {
    this.state = 0;
  };
  // 直流阻斷器
  function DcBlocker(sampleRate) {
    this.sampleRate = sampleRate || DEFAULT_SR;
    this.x1 = 0;
    this.y1 = 0;
    this.r = 1 - TAU * 12 / this.sampleRate;
  }
  DcBlocker.prototype.process = function (x) {
    var y = x - this.x1 + this.r * this.y1;
    this.x1 = x;
    this.y1 = y;
    return y;
  };
  // Moog 梯形濾波器近似：四個一極點串聯 + 全域回授 + tanh 飽和
  function LadderFilter(sampleRate) {
    this.sampleRate = sampleRate || DEFAULT_SR;
    this.stage = [0, 0, 0, 0];
    this.cutoff = 4000;
    this.resonance = 0.2; // 0..1，1 接近自激振盪
    this.drive = 1;
  }
  LadderFilter.prototype.set = function (cutoff, resonance) {
    this.cutoff = clamp(cutoff, 20, this.sampleRate * 0.45);
    this.resonance = clamp01(resonance);
  };
  LadderFilter.prototype.reset = function () {
    this.stage = [0, 0, 0, 0];
  };
  LadderFilter.prototype.process = function (x) {
    var g = 1 - Math.exp(-TAU * this.cutoff / this.sampleRate);
    var k = this.resonance * 3.9;
    var input = x * this.drive - k * this.stage[3];
    input = Math.tanh(input);
    var prev = input;
    for (var i = 0; i < 4; i++) {
      this.stage[i] += g * (Math.tanh(prev) - this.stage[i]);
      prev = this.stage[i];
    }
    // 共振補償：高共振時低頻不至於消失太多
    return this.stage[3] * (1 + this.resonance * 0.5);
  };
  // 狀態變量濾波器（Chamberlin）：同時輸出低通/帶通/高通/陷波
  function StateVariable(sampleRate) {
    this.sampleRate = sampleRate || DEFAULT_SR;
    this.low = 0;
    this.band = 0;
    this.freq = 1000;
    this.q = 0.7071;
    this.updateCoeffs();
  }
  StateVariable.prototype.updateCoeffs = function () {
    var f = clamp(this.freq, 20, this.sampleRate * 0.25);
    this.fCoeff = 2 * Math.sin(Math.PI * f / this.sampleRate);
    this.qCoeff = 1 / clamp(this.q, 0.5, 30);
  };
  StateVariable.prototype.set = function (freq, q) {
    this.freq = freq;
    this.q = q;
    this.updateCoeffs();
  };
  StateVariable.prototype.process = function (x) {
    var high = x - this.low - this.qCoeff * this.band;
    this.band += this.fCoeff * high;
    this.low += this.fCoeff * this.band;
    var notch = high + this.low;
    return { low: this.low, band: this.band, high: high, notch: notch };
  };
  StateVariable.prototype.processType = function (x, type) {
    var high = x - this.low - this.qCoeff * this.band;
    this.band += this.fCoeff * high;
    this.low += this.fCoeff * this.band;
    var t = filterTypeIndex(type);
    if (t === 1) return high;
    if (t === 2) return this.band;
    if (t === 3) return high + this.low;
    return this.low;
  };
  // 梳狀濾波器（Karplus-Strong 與共鳴器共用底層）
  function CombFilter(maxDelay) {
    this.buffer = new Float32Array(Math.max(16, maxDelay || 8192));
    this.writeIndex = 0;
    this.delay = 100;
    this.feedback = 0.9;
    this.dampState = 0;
    this.dampCoeff = 0.5;
  }
  CombFilter.prototype.setDelaySamples = function (samples) {
    this.delay = clamp(samples, 2, this.buffer.length - 2);
  };
  CombFilter.prototype.read = function () {
    var readPos = this.writeIndex - this.delay;
    var len = this.buffer.length;
    var idx = ((Math.floor(readPos) % len) + len) % len;
    var fracPart = readPos - Math.floor(readPos);
    var next = (idx + 1) % len;
    return lerp(this.buffer[idx], this.buffer[next], fracPart);
  };
  CombFilter.prototype.process = function (x) {
    var delayed = this.read();
    this.dampState += this.dampCoeff * (delayed - this.dampState);
    var y = x + this.dampState * this.feedback;
    this.buffer[this.writeIndex] = y;
    this.writeIndex = (this.writeIndex + 1) % this.buffer.length;
    return y;
  };
  CombFilter.prototype.reset = function () {
    this.buffer.fill(0);
    this.dampState = 0;
  };
  // 全通濾波器（擴散 / 相位色散）
  function AllpassFilter(delaySamples, coeff) {
    this.buffer = new Float32Array(Math.max(4, Math.round(delaySamples || 128)));
    this.index = 0;
    this.coeff = numOr(coeff, 0.5);
  }
  AllpassFilter.prototype.process = function (x) {
    var delayed = this.buffer[this.index];
    var y = -this.coeff * x + delayed;
    this.buffer[this.index] = x + this.coeff * y;
    this.index = (this.index + 1) % this.buffer.length;
    return y;
  };
  AllpassFilter.prototype.reset = function () {
    this.buffer.fill(0);
  };
  // 共振參數 0..1 對應到 Q（指數）
  function resoToQ(reso) {
    return 0.5 * Math.pow(2, clamp01(reso) * 5.5);
  }
  function qToReso(q) {
    return clamp01(Math.log2(Math.max(q, 0.5) / 0.5) / 5.5);
  }

  // ------------------------------------------------------------------
  // 包絡產生器（取樣精確 ADSR，指數曲線段）
  // 階段：idle -> attack -> decay -> sustain -> release -> idle
  // ------------------------------------------------------------------
  var ENV_STAGE = { IDLE: 0, ATTACK: 1, DECAY: 2, SUSTAIN: 3, RELEASE: 4 };
  function Envelope(sampleRate) {
    this.sampleRate = sampleRate || DEFAULT_SR;
    this.attack = 0.01;
    this.decay = 0.3;
    this.sustain = 0.7;
    this.release = 0.3;
    this.curve = 1; // 1 = 指數感，0 = 線性
    this.stage = ENV_STAGE.IDLE;
    this.value = 0;
    this.stageTime = 0;
    this.releaseStart = 0;
    this.attackStart = 0;
    this.peak = 1;
  }
  Envelope.prototype.setADSR = function (attack, decay, sustain, release) {
    this.attack = Math.max(0.0005, numOr(attack, 0.01));
    this.decay = Math.max(0.001, numOr(decay, 0.3));
    this.sustain = clamp01(numOr(sustain, 0.7));
    this.release = Math.max(0.001, numOr(release, 0.3));
  };
  Envelope.prototype.trigger = function (peak) {
    this.peak = numOr(peak, 1);
    this.attackStart = this.value;
    this.stage = ENV_STAGE.ATTACK;
    this.stageTime = 0;
  };
  Envelope.prototype.releaseNote = function () {
    if (this.stage === ENV_STAGE.IDLE) return;
    this.releaseStart = this.value;
    this.stage = ENV_STAGE.RELEASE;
    this.stageTime = 0;
  };
  Envelope.prototype.isActive = function () {
    return this.stage !== ENV_STAGE.IDLE;
  };
  Envelope.prototype.isReleasing = function () {
    return this.stage === ENV_STAGE.RELEASE;
  };
  // 指數趨近曲線：t 0..1 時從 start 走向 target，前快後慢
  Envelope.prototype.segmentValue = function (start, target, t) {
    if (this.curve <= 0.01) return lerp(start, target, clamp01(t));
    var k = 1 + this.curve * 4;
    var shaped = (1 - Math.exp(-k * clamp01(t))) / (1 - Math.exp(-k));
    return lerp(start, target, shaped);
  };
  Envelope.prototype.process = function () {
    var dt = 1 / this.sampleRate;
    this.stageTime += dt;
    switch (this.stage) {
      case ENV_STAGE.ATTACK: {
        var ta = this.stageTime / this.attack;
        if (ta >= 1) {
          this.value = this.peak;
          this.stage = ENV_STAGE.DECAY;
          this.stageTime = 0;
        } else {
          // attack 用反指數（前慢後快）比較像類比電路充電反轉
          var shaped = Math.pow(ta, 1 + this.curve * 0.7);
          this.value = lerp(this.attackStart, this.peak, shaped);
        }
        break;
      }
      case ENV_STAGE.DECAY: {
        var td = this.stageTime / this.decay;
        if (td >= 1) {
          this.value = this.sustain * this.peak;
          this.stage = ENV_STAGE.SUSTAIN;
          this.stageTime = 0;
        } else {
          this.value = this.segmentValue(this.peak, this.sustain * this.peak, td);
        }
        break;
      }
      case ENV_STAGE.SUSTAIN:
        this.value = this.sustain * this.peak;
        break;
      case ENV_STAGE.RELEASE: {
        var tr = this.stageTime / this.release;
        if (tr >= 1) {
          this.value = 0;
          this.stage = ENV_STAGE.IDLE;
          this.stageTime = 0;
        } else {
          this.value = this.segmentValue(this.releaseStart, 0, tr);
        }
        break;
      }
      default:
        this.value = 0;
        break;
    }
    return this.value;
  };
  // 解析式包絡值（畫圖 / 離線估算音量用），gate 為按住秒數
  function envelopeValueAt(adsr, time, gateSeconds) {
    var attack = Math.max(0.0005, adsr.attack);
    var decay = Math.max(0.001, adsr.decay);
    var sustain = clamp01(adsr.sustain);
    var release = Math.max(0.001, adsr.release);
    var gate = numOr(gateSeconds, Infinity);
    function seg(start, target, t) {
      var k = 5;
      var shaped = (1 - Math.exp(-k * clamp01(t))) / (1 - Math.exp(-k));
      return lerp(start, target, shaped);
    }
    function heldValue(t) {
      if (t < attack) return Math.pow(t / attack, 1.7);
      if (t < attack + decay) return seg(1, sustain, (t - attack) / decay);
      return sustain;
    }
    if (time <= gate) return heldValue(time);
    var atRelease = heldValue(gate);
    var tr = (time - gate) / release;
    if (tr >= 1) return 0;
    return seg(atRelease, 0, tr);
  }
  // 多段包絡 DAHDSR（延遲-起音-保持-衰減-延音-釋放），給 pad 用
  function MultiEnvelope(sampleRate) {
    this.sampleRate = sampleRate || DEFAULT_SR;
    this.delay = 0;
    this.attack = 0.1;
    this.hold = 0;
    this.decay = 0.4;
    this.sustain = 0.6;
    this.release = 0.5;
    this.stage = 0; // 0 idle 1 delay 2 attack 3 hold 4 decay 5 sustain 6 release
    this.value = 0;
    this.stageTime = 0;
    this.releaseStart = 0;
    this._helper = new Envelope(this.sampleRate);
  }
  MultiEnvelope.prototype.trigger = function () {
    this.stage = this.delay > 0 ? 1 : 2;
    this.stageTime = 0;
  };
  MultiEnvelope.prototype.releaseNote = function () {
    if (this.stage === 0) return;
    this.releaseStart = this.value;
    this.stage = 6;
    this.stageTime = 0;
  };
  MultiEnvelope.prototype.process = function () {
    var dt = 1 / this.sampleRate;
    this.stageTime += dt;
    var env = this._helper;
    switch (this.stage) {
      case 1:
        this.value = 0;
        if (this.stageTime >= this.delay) { this.stage = 2; this.stageTime = 0; }
        break;
      case 2: {
        var ta = this.stageTime / Math.max(0.001, this.attack);
        this.value = Math.pow(clamp01(ta), 1.5);
        if (ta >= 1) { this.stage = this.hold > 0 ? 3 : 4; this.stageTime = 0; this.value = 1; }
        break;
      }
      case 3:
        this.value = 1;
        if (this.stageTime >= this.hold) { this.stage = 4; this.stageTime = 0; }
        break;
      case 4: {
        var td = this.stageTime / Math.max(0.001, this.decay);
        this.value = env.segmentValue(1, this.sustain, td);
        if (td >= 1) { this.stage = 5; this.stageTime = 0; }
        break;
      }
      case 5:
        this.value = this.sustain;
        break;
      case 6: {
        var tr = this.stageTime / Math.max(0.001, this.release);
        this.value = env.segmentValue(this.releaseStart, 0, tr);
        if (tr >= 1) { this.stage = 0; this.value = 0; }
        break;
      }
      default:
        this.value = 0;
        break;
    }
    return this.value;
  };
  // 擊打型包絡（percussive）：快速起音、指數衰減到零，忽略 gate
  function percussiveEnvValue(time, attack, decay) {
    if (time < attack) return time / Math.max(attack, 0.0001);
    var t = (time - attack) / Math.max(decay, 0.001);
    return Math.exp(-t * 4.5);
  }

  // ------------------------------------------------------------------
  // LFO（低頻振盪器）
  // ------------------------------------------------------------------
  var LFO_WAVE_NAMES = ['正弦', '三角', '鋸齒上升', '鋸齒下降', '方波', '隨機保持', '平滑隨機'];
  var LFO_DEST_NAMES = ['音高', '濾波器', '音量', '聲像', '脈衝寬度', '波表位置'];
  function Lfo(sampleRate, seed) {
    this.sampleRate = sampleRate || DEFAULT_SR;
    this.rate = 5;
    this.wave = 0;
    this.phase = 0;
    this.depth = 0;
    this.delay = 0;
    this.fadeIn = 0.1;
    this.time = 0;
    this.rng = makeRng(seed || 99);
    this.heldValue = 0;
    this.smoothFrom = 0;
    this.smoothTo = 0;
    this.lastPhase = 0;
    this.retrigger = true;
  }
  Lfo.prototype.reset = function (phase) {
    this.phase = wrapPhase(numOr(phase, 0));
    this.time = 0;
    this.heldValue = this.rng.bipolar();
    this.smoothFrom = this.heldValue;
    this.smoothTo = this.rng.bipolar();
  };
  Lfo.prototype.shapeValue = function (phase) {
    var p = wrapPhase(phase);
    switch (this.wave) {
      case 1: return 2 * Math.abs(2 * p - 1) - 1;
      case 2: return 2 * p - 1;
      case 3: return 1 - 2 * p;
      case 4: return p < 0.5 ? 1 : -1;
      case 5: return this.heldValue;
      case 6: return lerp(this.smoothFrom, this.smoothTo, smootherstep(0, 1, p));
      default: return Math.sin(TAU * p);
    }
  };
  Lfo.prototype.process = function () {
    var dt = 1 / this.sampleRate;
    this.time += dt;
    this.lastPhase = this.phase;
    this.phase += this.rate * dt;
    if (this.phase >= 1) {
      this.phase -= Math.floor(this.phase);
      this.heldValue = this.rng.bipolar();
      this.smoothFrom = this.smoothTo;
      this.smoothTo = this.rng.bipolar();
    }
    var fade = 1;
    if (this.time < this.delay) fade = 0;
    else if (this.fadeIn > 0) fade = clamp01((this.time - this.delay) / this.fadeIn);
    return this.shapeValue(this.phase) * this.depth * fade;
  };
  // 不經狀態、純函數的 LFO 值（離線渲染用）
  function lfoValueAt(wave, rate, time, phaseOffset) {
    var p = wrapPhase(rate * time + numOr(phaseOffset, 0));
    switch (wave) {
      case 1: return 2 * Math.abs(2 * p - 1) - 1;
      case 2: return 2 * p - 1;
      case 3: return 1 - 2 * p;
      case 4: return p < 0.5 ? 1 : -1;
      default: return Math.sin(TAU * p);
    }
  }

  // ------------------------------------------------------------------
  // 參數描述子：UI 依此自動產生旋鈕/滑桿/選單
  // curve: lin 線性 / exp 指數 / int 整數 / enum 選項
  // ------------------------------------------------------------------
  function param(key, label, min, max, def, curve, unit, group, options) {
    return {
      key: key, label: label, min: min, max: max, default: def,
      curve: curve || 'lin', unit: unit || '', group: group || '一般',
      options: options || null
    };
  }
  function enumParam(key, label, options, def, group) {
    return param(key, label, 0, options.length - 1, def || 0, 'enum', '', group, options);
  }
  function adsrParams(prefix, group, defaults) {
    var d = defaults || {};
    return [
      param(prefix + 'Attack', '起音時間', 0.001, 4, numOr(d.attack, 0.01), 'exp', 's', group),
      param(prefix + 'Decay', '衰減時間', 0.005, 6, numOr(d.decay, 0.3), 'exp', 's', group),
      param(prefix + 'Sustain', '延音電平', 0, 1, numOr(d.sustain, 0.7), 'lin', '', group),
      param(prefix + 'Release', '釋放時間', 0.005, 8, numOr(d.release, 0.3), 'exp', 's', group)
    ];
  }
  function lfoParams(prefix, group, defaultDest, defaultDepth) {
    return [
      param(prefix + 'Rate', 'LFO 速率', 0.01, 40, 5, 'exp', 'Hz', group),
      param(prefix + 'Depth', 'LFO 深度', 0, 1, numOr(defaultDepth, 0), 'lin', '', group),
      enumParam(prefix + 'Wave', 'LFO 波形', LFO_WAVE_NAMES, 0, group),
      enumParam(prefix + 'Dest', 'LFO 目的地', LFO_DEST_NAMES, defaultDest || 0, group),
      param(prefix + 'Delay', 'LFO 延遲淡入', 0, 3, 0, 'lin', 's', group)
    ];
  }
  function masterParams(group) {
    return [
      param('masterGain', '主音量', 0, 1, 0.8, 'lin', '', group),
      param('pan', '聲像', -1, 1, 0, 'lin', '', group),
      param('glide', '滑音時間', 0, 1, 0, 'lin', 's', group),
      param('velToAmp', '力度→音量', 0, 1, 0.7, 'lin', '', group),
      enumParam('velCurve', '力度曲線', ['線性', '柔和', '強勁', '固定'], 0, group),
      param('bendRange', '滑音輪範圍', 0, 24, 2, 'int', '半音', group)
    ];
  }

  var SUBTRACTIVE_PARAMS = [
    enumParam('osc1Wave', '振盪器1 波形', WAVE_NAMES, 0, '振盪器'),
    param('osc1Octave', '振盪器1 八度', -3, 3, 0, 'int', '', '振盪器'),
    param('osc1Semi', '振盪器1 半音', -12, 12, 0, 'int', '', '振盪器'),
    param('osc1Fine', '振盪器1 微調', -100, 100, 0, 'lin', '音分', '振盪器'),
    param('osc1Level', '振盪器1 音量', 0, 1, 0.8, 'lin', '', '振盪器'),
    param('osc1Pw', '振盪器1 脈衝寬度', 0.05, 0.95, 0.5, 'lin', '', '振盪器'),
    enumParam('osc2Wave', '振盪器2 波形', WAVE_NAMES, 0, '振盪器'),
    param('osc2Octave', '振盪器2 八度', -3, 3, 0, 'int', '', '振盪器'),
    param('osc2Semi', '振盪器2 半音', -12, 12, 0, 'int', '', '振盪器'),
    param('osc2Fine', '振盪器2 微調', -100, 100, 7, 'lin', '音分', '振盪器'),
    param('osc2Level', '振盪器2 音量', 0, 1, 0.5, 'lin', '', '振盪器'),
    param('osc2Pw', '振盪器2 脈衝寬度', 0.05, 0.95, 0.5, 'lin', '', '振盪器'),
    enumParam('oscSync', '硬同步 2→1', ['關', '開'], 0, '振盪器'),
    enumParam('osc3Wave', '振盪器3 波形', WAVE_NAMES, 2, '振盪器'),
    param('osc3Octave', '振盪器3 八度', -3, 3, 1, 'int', '', '振盪器'),
    param('osc3Semi', '振盪器3 半音', -12, 12, 0, 'int', '', '振盪器'),
    param('osc3Fine', '振盪器3 微調', -100, 100, -5, 'lin', '音分', '振盪器'),
    param('osc3Level', '振盪器3 音量', 0, 1, 0, 'lin', '', '振盪器'),
    param('osc3Pw', '振盪器3 脈衝寬度', 0.05, 0.95, 0.5, 'lin', '', '振盪器'),
    param('ringMod', '環形調變量', 0, 1, 0, 'lin', '', '振盪器'),
    param('subLevel', '副振盪器音量', 0, 1, 0.3, 'lin', '', '副振盪/噪音'),
    param('subOctave', '副振盪器八度', -2, -1, -1, 'int', '', '副振盪/噪音'),
    enumParam('subWave', '副振盪器波形', ['正弦波', '方波', '三角波'], 0, '副振盪/噪音'),
    param('noiseLevel', '噪音音量', 0, 1, 0, 'lin', '', '副振盪/噪音'),
    enumParam('noiseColor', '噪音顏色', NOISE_COLOR_NAMES, 0, '副振盪/噪音'),
    param('mixDrive', '混音驅動', 0, 1, 0, 'lin', '', '副振盪/噪音'),
    param('oscDrift', '類比漂移', 0, 1, 0.15, 'lin', '', '振盪器'),
    enumParam('filterModel', '濾波器模型', ['Biquad', '梯形 Moog', '狀態變量'], 0, '濾波器'),
    enumParam('filterType', '濾波器類型', FILTER_TYPE_NAMES.slice(0, 4), 0, '濾波器'),
    param('filterCutoff', '截止頻率', 20, 18000, 4200, 'exp', 'Hz', '濾波器'),
    param('filterReso', '共振', 0, 1, 0.2, 'lin', '', '濾波器'),
    param('filterEnvAmt', '包絡→截止', -1, 1, 0.35, 'lin', '', '濾波器'),
    param('filterKeyTrack', '鍵盤追蹤', 0, 1, 0.5, 'lin', '', '濾波器'),
    param('filterDrive', '濾波器驅動', 0, 1, 0, 'lin', '', '濾波器'),
    param('velToFilter', '力度→截止', 0, 1, 0.3, 'lin', '', '濾波器')
  ].concat(
    adsrParams('amp', '音量包絡', { attack: 0.008, decay: 0.35, sustain: 0.7, release: 0.3 }),
    adsrParams('filt', '濾波器包絡', { attack: 0.004, decay: 0.4, sustain: 0.35, release: 0.3 }),
    lfoParams('lfo1', 'LFO 1', 0, 0),
    lfoParams('lfo2', 'LFO 2', 1, 0),
    [
      param('unison', '齊奏聲部數', 1, 7, 1, 'int', '', '齊奏'),
      param('unisonDetune', '齊奏失諧', 0, 60, 14, 'lin', '音分', '齊奏'),
      param('unisonSpread', '齊奏立體聲展開', 0, 1, 0.7, 'lin', '', '齊奏')
    ],
    masterParams('主控')
  );

  var FM_PARAMS = [
    param('algorithm', '演算法', 0, 11, 0, 'int', '', 'FM 結構'),
    param('feedback', '回授量', 0, 1, 0.12, 'lin', '', 'FM 結構'),
    param('brightness', '調變指數倍率', 0, 2.5, 1, 'lin', '', 'FM 結構'),
    param('indexEnvAmt', '包絡→調變指數', -1, 1, 0, 'lin', '', 'FM 結構'),
    enumParam('carrierWave', '載波波形修飾', ['正弦', '三角混入', '鋸齒混入'], 0, 'FM 結構')
  ];
  (function buildFmOpParams() {
    var defaultRatios = [1, 1, 2, 3.01];
    var defaultLevels = [1, 0.85, 0.6, 0.4];
    for (var op = 1; op <= 4; op++) {
      var g = '運算子 ' + op;
      FM_PARAMS.push(param('op' + op + 'Ratio', '頻率比', 0.25, 16, defaultRatios[op - 1], 'exp', '', g));
      FM_PARAMS.push(param('op' + op + 'Detune', '微調', -100, 100, 0, 'lin', '音分', g));
      FM_PARAMS.push(param('op' + op + 'Level', '輸出電平', 0, 1, defaultLevels[op - 1], 'lin', '', g));
      FM_PARAMS.push(param('op' + op + 'Attack', '起音時間', 0.001, 4, 0.004, 'exp', 's', g));
      FM_PARAMS.push(param('op' + op + 'Decay', '衰減時間', 0.005, 6, op === 1 ? 0.8 : 0.45, 'exp', 's', g));
      FM_PARAMS.push(param('op' + op + 'Sustain', '延音電平', 0, 1, op === 1 ? 0.65 : 0.25, 'lin', '', g));
      FM_PARAMS.push(param('op' + op + 'Release', '釋放時間', 0.005, 8, 0.35, 'exp', 's', g));
      FM_PARAMS.push(param('op' + op + 'Vel', '力度敏感度', 0, 1, 0.5, 'lin', '', g));
      FM_PARAMS.push(param('op' + op + 'KeyScale', '鍵盤縮放（高音衰減）', 0, 1, 0.3, 'lin', '', g));
    }
  })();
  FM_PARAMS = FM_PARAMS.concat(
    [
      enumParam('filterType', '濾波器類型', FILTER_TYPE_NAMES.slice(0, 4), 0, '濾波器'),
      param('filterCutoff', '截止頻率', 100, 18000, 12000, 'exp', 'Hz', '濾波器'),
      param('filterReso', '共振', 0, 1, 0.08, 'lin', '', '濾波器'),
      param('velToFilter', '力度→截止', 0, 1, 0.2, 'lin', '', '濾波器')
    ],
    adsrParams('amp', '音量包絡', { attack: 0.003, decay: 0.6, sustain: 0.75, release: 0.4 }),
    lfoParams('lfo1', 'LFO 1', 0, 0),
    masterParams('主控')
  );

  var WAVETABLE_NAMES = ['鋸齒變形', '方波掃描', '共振峰', '諧波系列',
    '脈衝寬度掃描', '金屬諧波', '母音 a-e-i-o-u', '鋸齒至正弦'];
  var WAVETABLE_PARAMS = [
    enumParam('table', '波表', WAVETABLE_NAMES, 0, '波表'),
    param('position', '波表位置', 0, 1, 0.3, 'lin', '', '波表'),
    param('posEnvAmt', '包絡→位置', -1, 1, 0.35, 'lin', '', '波表'),
    param('posLfoDepth', 'LFO→位置深度', 0, 1, 0, 'lin', '', '波表'),
    enumParam('interpolation', '插值方式', ['線性', '三次'], 1, '波表'),
    param('startPhase', '起始相位', 0, 1, 0, 'lin', '', '波表'),
    param('phaseRandom', '相位隨機量', 0, 1, 0, 'lin', '', '波表'),
    param('osc2Level', '副波表音量', 0, 1, 0, 'lin', '', '副振盪器'),
    param('osc2Octave', '副波表八度', -2, 2, 0, 'int', '', '副振盪器'),
    param('osc2Semi', '副波表半音', -12, 12, 0, 'int', '', '副振盪器'),
    param('osc2Fine', '副波表微調', -100, 100, 9, 'lin', '音分', '副振盪器'),
    param('osc2PosOffset', '副波表位置偏移', -1, 1, 0.25, 'lin', '', '副振盪器'),
    param('subLevel', '副低音音量', 0, 1, 0.2, 'lin', '', '副振盪器'),
    param('noiseLevel', '噪音音量', 0, 1, 0, 'lin', '', '副振盪器'),
    param('warp', '波形扭曲量', 0, 1, 0, 'lin', '', '波表'),
    enumParam('warpMode', '扭曲模式', ['相位扭曲', '波形折疊', '同步掃描'], 0, '波表'),
    enumParam('filterType', '濾波器類型', FILTER_TYPE_NAMES.slice(0, 4), 0, '濾波器'),
    param('filterCutoff', '截止頻率', 20, 18000, 6500, 'exp', 'Hz', '濾波器'),
    param('filterReso', '共振', 0, 1, 0.25, 'lin', '', '濾波器'),
    param('filterEnvAmt', '包絡→截止', -1, 1, 0.3, 'lin', '', '濾波器'),
    param('filterKeyTrack', '鍵盤追蹤', 0, 1, 0.5, 'lin', '', '濾波器'),
    param('velToFilter', '力度→截止', 0, 1, 0.3, 'lin', '', '濾波器')
  ].concat(
    adsrParams('amp', '音量包絡', { attack: 0.01, decay: 0.5, sustain: 0.75, release: 0.45 }),
    adsrParams('pos', '位置包絡', { attack: 0.05, decay: 0.8, sustain: 0.4, release: 0.5 }),
    lfoParams('lfo1', 'LFO 1', 5, 0),
    [
      param('unison', '齊奏聲部數', 1, 7, 1, 'int', '', '齊奏'),
      param('unisonDetune', '齊奏失諧', 0, 60, 16, 'lin', '音分', '齊奏'),
      param('unisonSpread', '齊奏立體聲展開', 0, 1, 0.8, 'lin', '', '齊奏')
    ],
    masterParams('主控')
  );

  var ADDITIVE_PARAMS = [
    enumParam('mode', '模式', ['諧波加法', '風琴音栓'], 0, '加法'),
    enumParam('phaseMode', '相位模式', ['同相', '隨機相位', '奇偶交錯', '線性相位'], 0, '加法'),
    param('phaseSpread', '相位展開量', 0, 1, 0.4, 'lin', '', '加法'),
    param('tilt', '頻譜傾斜', -1, 1, 0, 'lin', '', '加法'),
    param('oddEven', '奇偶諧波平衡', -1, 1, 0, 'lin', '', '加法'),
    param('inharmonicity', '非諧和度（弦剛性）', 0, 0.002, 0, 'lin', '', '加法'),
    param('harmonicDecay', '高次諧波衰減速度', 0, 1, 0.35, 'lin', '', '加法'),
    param('organClick', '風琴按鍵咔噠聲', 0, 1, 0.25, 'lin', '', '風琴'),
    param('organLeakage', '風琴漏音', 0, 1, 0.08, 'lin', '', '風琴'),
    param('rotaryRate', '旋轉喇叭速率', 0.1, 9, 0.8, 'exp', 'Hz', '風琴'),
    param('rotaryDepth', '旋轉喇叭深度', 0, 1, 0, 'lin', '', '風琴'),
    param('chorusDetune', '合唱失諧', 0, 40, 0, 'lin', '音分', '加法'),
    param('chorusLevel', '合唱電平', 0, 1, 0, 'lin', '', '加法'),
    enumParam('filterType', '濾波器類型', FILTER_TYPE_NAMES.slice(0, 4), 0, '濾波器'),
    param('filterCutoff', '截止頻率', 100, 18000, 14000, 'exp', 'Hz', '濾波器'),
    param('filterReso', '共振', 0, 1, 0.05, 'lin', '', '濾波器')
  ];
  (function buildAdditiveParams() {
    var harmDefaults = [1, 0.5, 0.34, 0.25, 0.2, 0.16, 0.13, 0.11,
      0.09, 0.08, 0.06, 0.05, 0.04, 0.03, 0.025, 0.02];
    for (var h = 1; h <= 16; h++) {
      ADDITIVE_PARAMS.push(param('harm' + h, '第 ' + h + ' 諧波', 0, 1,
        harmDefaults[h - 1], 'lin', '', '諧波電平'));
    }
    var drawbarLabels = ['16′ 次低音', '5⅓′', '8′ 基音', '4′', '2⅔′',
      '2′', '1⅗′', '1⅓′', '1′'];
    var drawbarDefaults = [6, 4, 8, 6, 4, 3, 2, 2, 1];
    for (var d = 1; d <= 9; d++) {
      ADDITIVE_PARAMS.push(param('drawbar' + d, '音栓 ' + drawbarLabels[d - 1],
        0, 8, drawbarDefaults[d - 1], 'int', '', '風琴音栓'));
    }
  })();
  ADDITIVE_PARAMS = ADDITIVE_PARAMS.concat(
    adsrParams('amp', '音量包絡', { attack: 0.008, decay: 0.5, sustain: 0.8, release: 0.35 }),
    lfoParams('lfo1', '顫音 LFO', 0, 0),
    masterParams('主控')
  );

  var PLUCK_PARAMS = [
    param('damping', '弦阻尼（衰減）', 0, 1, 0.45, 'lin', '', '弦'),
    param('brightness', '撥弦亮度', 0, 1, 0.7, 'lin', '', '弦'),
    param('pickPosition', '撥弦位置', 0.03, 0.5, 0.18, 'lin', '', '弦'),
    param('stringCount', '弦組數（合唱弦）', 1, 3, 1, 'int', '', '弦'),
    param('courseDetune', '弦組失諧', 0, 30, 6, 'lin', '音分', '弦'),
    param('dispersion', '色散（剛性弦）', 0, 1, 0.15, 'lin', '', '弦'),
    param('harmonicTouch', '泛音觸弦', 0, 1, 0, 'lin', '', '弦'),
    param('palmMute', '悶音量', 0, 1, 0, 'lin', '', '弦'),
    enumParam('excitation', '激發方式', ['噪音爆發', '撥片咔噠', '正弦爆發', '指腹柔撥'], 0, '激發'),
    param('excitationMs', '激發長度', 0.5, 30, 4, 'exp', 'ms', '激發'),
    param('pickNoise', '撥片噪音', 0, 1, 0.3, 'lin', '', '激發'),
    param('velToBrightness', '力度→亮度', 0, 1, 0.6, 'lin', '', '激發'),
    param('bodySize', '琴身大小', 0, 1, 0.5, 'lin', '', '琴身'),
    param('bodyReso', '琴身共振', 0, 1, 0.45, 'lin', '', '琴身'),
    param('bodyMix', '琴身混合', 0, 1, 0.35, 'lin', '', '琴身'),
    param('sympathetic', '共鳴弦量', 0, 1, 0.12, 'lin', '', '琴身'),
    param('releaseDamping', '放開時阻尼', 0, 1, 0.7, 'lin', '', '弦'),
    enumParam('filterType', '濾波器類型', FILTER_TYPE_NAMES.slice(0, 4), 0, '濾波器'),
    param('filterCutoff', '截止頻率', 200, 18000, 12000, 'exp', 'Hz', '濾波器'),
    param('filterReso', '共振', 0, 1, 0.06, 'lin', '', '濾波器')
  ].concat(
    adsrParams('amp', '音量包絡', { attack: 0.002, decay: 1.2, sustain: 0.55, release: 0.25 }),
    masterParams('主控')
  );

  var NOISE_TEXTURE_NAMES = ['風聲', '海浪', '呼吸', '雨聲', '火焰', '粉紅噪音場', '棕色噪音場', '氣息合唱'];
  var NOISE_PARAMS = [
    enumParam('texture', '質地類型', NOISE_TEXTURE_NAMES, 0, '質地'),
    param('swellRate', '起伏速率', 0.02, 4, 0.18, 'exp', 'Hz', '質地'),
    param('swellDepth', '起伏深度', 0, 1, 0.55, 'lin', '', '質地'),
    param('gustAmount', '陣風量', 0, 1, 0.5, 'lin', '', '質地'),
    param('gustRate', '陣風速率', 0.05, 3, 0.4, 'exp', 'Hz', '質地'),
    enumParam('filterType', '濾波器類型', FILTER_TYPE_NAMES.slice(0, 4), 2, '濾波器'),
    param('filterCutoff', '中心/截止頻率', 40, 16000, 900, 'exp', 'Hz', '濾波器'),
    param('filterReso', '共振', 0, 1, 0.55, 'lin', '', '濾波器'),
    param('filterFollow', '頻率跟隨音高', 0, 1, 0.35, 'lin', '', '濾波器'),
    param('formantFreq', '共振峰頻率', 200, 4000, 900, 'exp', 'Hz', '共振峰'),
    param('formantReso', '共振峰銳度', 0, 1, 0.4, 'lin', '', '共振峰'),
    param('formantMix', '共振峰混合', 0, 1, 0.25, 'lin', '', '共振峰'),
    param('rumbleLevel', '低頻隆隆聲', 0, 1, 0.3, 'lin', '', '層次'),
    param('hissLevel', '高頻嘶聲', 0, 1, 0.25, 'lin', '', '層次'),
    param('crackleLevel', '劈啪聲電平', 0, 1, 0.2, 'lin', '', '層次'),
    param('crackleRate', '劈啪/雨滴密度', 0.1, 60, 8, 'exp', '次/秒', '層次'),
    param('breathRate', '呼吸速率', 0.05, 1.5, 0.22, 'exp', 'Hz', '質地'),
    param('stereoWidth', '立體聲寬度', 0, 1, 0.7, 'lin', '', '質地'),
    param('pitchTrackNoise', '音高追蹤噪音（氣聲）', 0, 1, 0.15, 'lin', '', '層次')
  ].concat(
    adsrParams('amp', '音量包絡', { attack: 0.4, decay: 0.8, sustain: 0.8, release: 0.9 }),
    lfoParams('lfo1', 'LFO 1', 1, 0.3),
    masterParams('主控')
  );

  var MODAL_MATERIAL_NAMES = ['木條', '金屬板', '玻璃', '鐘', '鼓膜', '琴弦', '陶瓷', '冰晶'];
  var MODAL_PARAMS = [
    enumParam('material', '材質', MODAL_MATERIAL_NAMES, 0, '模態'),
    param('modes', '模態數', 4, 32, 16, 'int', '', '模態'),
    param('inharmonicity', '非諧和度', 0, 1, 0.35, 'lin', '', '模態'),
    param('decay', '衰減時間', 0.05, 10, 1.8, 'exp', 's', '模態'),
    param('dampingHigh', '高頻阻尼', 0, 1, 0.55, 'lin', '', '模態'),
    param('strikePosition', '敲擊位置', 0.02, 0.98, 0.3, 'lin', '', '敲擊'),
    param('strikeHardness', '槌頭硬度', 0, 1, 0.6, 'lin', '', '敲擊'),
    enumParam('exciter', '激發器', ['脈衝', '噪音爆發', '正弦爆發', '軟槌'], 1, '敲擊'),
    param('exciterMs', '激發長度', 0.3, 40, 3, 'exp', 'ms', '敲擊'),
    param('velToBrightness', '力度→亮度', 0, 1, 0.65, 'lin', '', '敲擊'),
    param('bodyMix', '共鳴腔混合', 0, 1, 0.3, 'lin', '', '共鳴腔'),
    param('bodyFreq', '共鳴腔頻率', 60, 2000, 320, 'exp', 'Hz', '共鳴腔'),
    param('bodyReso', '共鳴腔共振', 0, 1, 0.5, 'lin', '', '共鳴腔'),
    param('tremoloRate', '顫音速率', 0.1, 12, 4.5, 'exp', 'Hz', '模態'),
    param('tremoloDepth', '顫音深度', 0, 1, 0, 'lin', '', '模態'),
    param('pitchDrop', '敲擊音高下墜', 0, 1, 0.12, 'lin', '', '敲擊'),
    enumParam('filterType', '濾波器類型', FILTER_TYPE_NAMES.slice(0, 4), 0, '濾波器'),
    param('filterCutoff', '截止頻率', 200, 18000, 14000, 'exp', 'Hz', '濾波器'),
    param('filterReso', '共振', 0, 1, 0.05, 'lin', '', '濾波器')
  ].concat(
    adsrParams('amp', '音量包絡', { attack: 0.002, decay: 1.6, sustain: 0.5, release: 0.4 }),
    masterParams('主控')
  );

  var PARAMS_BY_ENGINE = {
    subtractive: SUBTRACTIVE_PARAMS,
    fm: FM_PARAMS,
    wavetable: WAVETABLE_PARAMS,
    additive: ADDITIVE_PARAMS,
    pluck: PLUCK_PARAMS,
    noise: NOISE_PARAMS,
    modal: MODAL_PARAMS
  };
  var ENGINE_KEYS = ['subtractive', 'fm', 'wavetable', 'additive', 'pluck', 'noise', 'modal'];

  function paramDescriptors(engine) {
    return PARAMS_BY_ENGINE[engine] || SUBTRACTIVE_PARAMS;
  }
  function findParam(engine, key) {
    var list = paramDescriptors(engine);
    for (var i = 0; i < list.length; i++) {
      if (list[i].key === key) return list[i];
    }
    return null;
  }
  function defaultParams(engine) {
    var out = {};
    var list = paramDescriptors(engine);
    for (var i = 0; i < list.length; i++) out[list[i].key] = list[i].default;
    return out;
  }
  // 把使用者參數夾到合法範圍、補齊缺漏、丟掉未知鍵
  function normalizeParams(engine, params) {
    var out = defaultParams(engine);
    if (!params || typeof params !== 'object') return out;
    var list = paramDescriptors(engine);
    for (var i = 0; i < list.length; i++) {
      var d = list[i];
      if (isFiniteNumber(params[d.key])) {
        var v = clamp(params[d.key], d.min, d.max);
        if (d.curve === 'int' || d.curve === 'enum') v = Math.round(v);
        out[d.key] = v;
      }
    }
    return out;
  }
  function validateParams(engine, params) {
    var problems = [];
    if (!PARAMS_BY_ENGINE[engine]) {
      problems.push('未知引擎：' + engine);
      return problems;
    }
    if (!params || typeof params !== 'object') {
      problems.push('參數不是物件');
      return problems;
    }
    var list = paramDescriptors(engine);
    var known = {};
    for (var i = 0; i < list.length; i++) {
      known[list[i].key] = list[i];
      var v = params[list[i].key];
      if (v !== undefined && !isFiniteNumber(v)) {
        problems.push(list[i].key + ' 不是數字');
      } else if (isFiniteNumber(v) && (v < list[i].min || v > list[i].max)) {
        problems.push(list[i].key + ' 超出範圍 ' + list[i].min + '..' + list[i].max);
      }
    }
    Object.keys(params).forEach(function (key) {
      if (!known[key]) problems.push('未知參數：' + key);
    });
    return problems;
  }
  // 旋鈕位置 0..1 與參數值互換（依 curve）
  function paramToNormalized(descriptor, value) {
    var v = clamp(value, descriptor.min, descriptor.max);
    if (descriptor.curve === 'exp' && descriptor.min > 0) {
      return Math.log(v / descriptor.min) / Math.log(descriptor.max / descriptor.min);
    }
    return invLerp(descriptor.min, descriptor.max, v);
  }
  function normalizedToParam(descriptor, t) {
    var x = clamp01(t);
    var v;
    if (descriptor.curve === 'exp' && descriptor.min > 0) {
      v = descriptor.min * Math.pow(descriptor.max / descriptor.min, x);
    } else {
      v = lerp(descriptor.min, descriptor.max, x);
    }
    if (descriptor.curve === 'int' || descriptor.curve === 'enum') v = Math.round(v);
    return clamp(v, descriptor.min, descriptor.max);
  }
  function formatParamValue(descriptor, value) {
    if (descriptor.curve === 'enum' && descriptor.options) {
      return descriptor.options[clamp(Math.round(value), 0, descriptor.options.length - 1)];
    }
    var v = value;
    var text;
    if (Math.abs(v) >= 1000) text = String(Math.round(v));
    else if (Math.abs(v) >= 100) text = v.toFixed(0);
    else if (Math.abs(v) >= 10) text = v.toFixed(1);
    else if (Math.abs(v) >= 1) text = v.toFixed(2);
    else text = v.toFixed(3);
    return descriptor.unit ? text + ' ' + descriptor.unit : text;
  }
  function paramGroups(engine) {
    var groups = [];
    var seen = {};
    paramDescriptors(engine).forEach(function (d) {
      if (!seen[d.group]) {
        seen[d.group] = [];
        groups.push({ name: d.group, params: seen[d.group] });
      }
      seen[d.group].push(d);
    });
    return groups;
  }
  // 音色插值（morph）：enum/int 在中點切換，其餘依 curve 插值
  function morphParams(engine, paramsA, paramsB, t) {
    var a = normalizeParams(engine, paramsA);
    var b = normalizeParams(engine, paramsB);
    var out = {};
    var amount = clamp01(t);
    paramDescriptors(engine).forEach(function (d) {
      if (d.curve === 'enum' || d.curve === 'int') {
        out[d.key] = amount < 0.5 ? a[d.key] : b[d.key];
      } else if (d.curve === 'exp' && d.min > 0) {
        out[d.key] = Math.exp(lerp(Math.log(a[d.key]), Math.log(b[d.key]), amount));
      } else {
        out[d.key] = lerp(a[d.key], b[d.key], amount);
      }
    });
    return out;
  }
  function serializePreset(engine, name, params) {
    return JSON.stringify({
      format: 'kavalan-synth-preset', version: 1,
      engine: engine, name: name || '未命名音色',
      params: normalizeParams(engine, params)
    }, null, 2);
  }
  function parsePreset(json) {
    var data = typeof json === 'string' ? JSON.parse(json) : json;
    if (!data || data.format !== 'kavalan-synth-preset') {
      throw new Error('不是 WhiskyBoss 合成器音色檔');
    }
    if (!PARAMS_BY_ENGINE[data.engine]) throw new Error('未知引擎：' + data.engine);
    return {
      engine: data.engine,
      name: data.name || '未命名音色',
      params: normalizeParams(data.engine, data.params)
    };
  }

  // ------------------------------------------------------------------
  // 隨機音色 / 變異：用音樂上合理的範圍，而非全參數亂骰
  // ------------------------------------------------------------------
  function musicalRatio(rng) {
    // FM 頻率比偏好簡單整數比與常見非諧和比
    return rng.pick([0.5, 1, 1, 1, 1.5, 2, 2, 2.01, 3, 3.01, 3.5, 4, 4.16, 5, 5.43, 7, 8, 9.4, 11, 14.1]);
  }
  function randomizeParams(engine, seed) {
    var rng = makeRng(isFiniteNumber(seed) ? seed : Math.floor(Math.random() * 1e9));
    var p = defaultParams(engine);
    function adsr(prefix, style) {
      if (style === 'pad') {
        p[prefix + 'Attack'] = rng.range(0.15, 1.6);
        p[prefix + 'Decay'] = rng.range(0.4, 2);
        p[prefix + 'Sustain'] = rng.range(0.55, 0.95);
        p[prefix + 'Release'] = rng.range(0.6, 3.2);
      } else if (style === 'pluck') {
        p[prefix + 'Attack'] = rng.range(0.001, 0.012);
        p[prefix + 'Decay'] = rng.range(0.15, 1.1);
        p[prefix + 'Sustain'] = rng.range(0.02, 0.35);
        p[prefix + 'Release'] = rng.range(0.08, 0.6);
      } else if (style === 'organ') {
        p[prefix + 'Attack'] = rng.range(0.004, 0.04);
        p[prefix + 'Decay'] = rng.range(0.03, 0.2);
        p[prefix + 'Sustain'] = rng.range(0.85, 1);
        p[prefix + 'Release'] = rng.range(0.04, 0.25);
      } else {
        p[prefix + 'Attack'] = rng.range(0.002, 0.08);
        p[prefix + 'Decay'] = rng.range(0.1, 0.9);
        p[prefix + 'Sustain'] = rng.range(0.35, 0.9);
        p[prefix + 'Release'] = rng.range(0.1, 1.2);
      }
    }
    var style = rng.pick(['lead', 'pad', 'pluck', 'bass', 'keys']);
    if (engine === 'subtractive') {
      p.osc1Wave = rng.int(0, 4);
      p.osc2Wave = rng.int(0, 4);
      p.osc2Level = rng.chance(0.8) ? rng.range(0.15, 0.85) : 0;
      p.osc2Semi = rng.pick([0, 0, 0, 7, 12, -12, 5]);
      p.osc2Fine = rng.range(-14, 14);
      p.osc3Level = rng.chance(0.35) ? rng.range(0.1, 0.5) : 0;
      p.osc1Pw = rng.range(0.15, 0.85);
      p.osc2Pw = rng.range(0.15, 0.85);
      p.subLevel = style === 'bass' ? rng.range(0.4, 0.9) : rng.range(0, 0.45);
      p.noiseLevel = rng.chance(0.25) ? rng.range(0.02, 0.2) : 0;
      p.filterType = rng.chance(0.82) ? 0 : rng.int(1, 3);
      p.filterCutoff = style === 'bass' ? rng.range(180, 1600) : rng.range(700, 9000);
      p.filterReso = rng.range(0.02, 0.72);
      p.filterEnvAmt = rng.range(-0.1, 0.75);
      p.filterKeyTrack = rng.range(0.2, 0.9);
      p.unison = style === 'pad' || style === 'lead' ? rng.pick([1, 1, 3, 3, 5, 7]) : 1;
      p.unisonDetune = rng.range(6, 32);
      p.ringMod = rng.chance(0.12) ? rng.range(0.2, 0.8) : 0;
      p.mixDrive = rng.chance(0.3) ? rng.range(0.05, 0.55) : 0;
      adsr('amp', style === 'pad' ? 'pad' : style === 'pluck' ? 'pluck' : 'lead');
      adsr('filt', 'pluck');
      if (rng.chance(0.55)) {
        p.lfo1Dest = rng.pick([0, 1, 4]);
        p.lfo1Depth = rng.range(0.05, 0.5);
        p.lfo1Rate = rng.range(0.2, 9);
      }
    } else if (engine === 'fm') {
      p.algorithm = rng.int(0, 11);
      p.feedback = rng.range(0, 0.55);
      p.brightness = rng.range(0.45, 1.7);
      for (var op = 1; op <= 4; op++) {
        p['op' + op + 'Ratio'] = musicalRatio(rng);
        p['op' + op + 'Detune'] = rng.range(-9, 9);
        p['op' + op + 'Level'] = op === 1 ? rng.range(0.75, 1) : rng.range(0.25, 0.95);
        p['op' + op + 'Attack'] = rng.range(0.001, 0.05);
        p['op' + op + 'Decay'] = rng.range(0.12, 1.8);
        p['op' + op + 'Sustain'] = rng.range(0.05, 0.8);
        p['op' + op + 'Release'] = rng.range(0.1, 1.1);
        p['op' + op + 'Vel'] = rng.range(0.2, 0.9);
      }
      p.filterCutoff = rng.range(3500, 16000);
      adsr('amp', style === 'pad' ? 'pad' : 'keys');
    } else if (engine === 'wavetable') {
      p.table = rng.int(0, WAVETABLE_NAMES.length - 1);
      p.position = rng.range(0, 0.85);
      p.posEnvAmt = rng.range(-0.4, 0.8);
      p.posLfoDepth = rng.chance(0.5) ? rng.range(0.1, 0.6) : 0;
      p.osc2Level = rng.chance(0.5) ? rng.range(0.15, 0.6) : 0;
      p.subLevel = rng.range(0, 0.5);
      p.warp = rng.chance(0.35) ? rng.range(0.1, 0.7) : 0;
      p.warpMode = rng.int(0, 2);
      p.filterCutoff = rng.range(900, 12000);
      p.filterReso = rng.range(0.02, 0.6);
      p.unison = rng.pick([1, 1, 3, 5]);
      p.unisonDetune = rng.range(8, 30);
      adsr('amp', style === 'pad' ? 'pad' : 'lead');
      adsr('pos', 'lead');
      p.lfo1Rate = rng.range(0.1, 6);
      p.lfo1Depth = p.posLfoDepth;
    } else if (engine === 'additive') {
      p.mode = rng.chance(0.35) ? 1 : 0;
      var rolloff = rng.range(0.45, 1.6);
      for (var h = 1; h <= 16; h++) {
        var amp = Math.pow(1 / h, rolloff) * rng.range(0.55, 1.15);
        if (rng.chance(0.18)) amp = 0;
        p['harm' + h] = clamp01(amp);
      }
      p.harm1 = Math.max(p.harm1, 0.6);
      for (var d = 1; d <= 9; d++) p['drawbar' + d] = rng.int(0, 8);
      p.drawbar3 = rng.int(6, 8);
      p.tilt = rng.range(-0.5, 0.5);
      p.oddEven = rng.range(-0.7, 0.7);
      p.phaseMode = rng.int(0, 3);
      p.rotaryDepth = p.mode === 1 && rng.chance(0.5) ? rng.range(0.15, 0.6) : 0;
      p.chorusLevel = rng.chance(0.4) ? rng.range(0.15, 0.5) : 0;
      p.chorusDetune = rng.range(4, 18);
      adsr('amp', p.mode === 1 ? 'organ' : style === 'pad' ? 'pad' : 'keys');
    } else if (engine === 'pluck') {
      p.damping = rng.range(0.15, 0.8);
      p.brightness = rng.range(0.35, 0.95);
      p.pickPosition = rng.range(0.06, 0.42);
      p.stringCount = rng.pick([1, 1, 2, 3]);
      p.courseDetune = rng.range(2, 16);
      p.dispersion = rng.range(0, 0.55);
      p.excitation = rng.int(0, 3);
      p.bodySize = rng.range(0.1, 0.95);
      p.bodyMix = rng.range(0.1, 0.65);
      p.sympathetic = rng.range(0, 0.4);
      p.palmMute = rng.chance(0.2) ? rng.range(0.2, 0.7) : 0;
      adsr('amp', 'pluck');
      p.ampSustain = rng.range(0.35, 0.8);
    } else if (engine === 'noise') {
      p.texture = rng.int(0, NOISE_TEXTURE_NAMES.length - 1);
      p.swellRate = rng.range(0.04, 1.2);
      p.swellDepth = rng.range(0.15, 0.9);
      p.gustAmount = rng.range(0.1, 0.9);
      p.filterType = rng.pick([0, 2, 2, 1]);
      p.filterCutoff = rng.range(250, 5200);
      p.filterReso = rng.range(0.1, 0.85);
      p.formantMix = rng.range(0, 0.6);
      p.formantFreq = rng.range(350, 2600);
      p.rumbleLevel = rng.range(0, 0.7);
      p.hissLevel = rng.range(0, 0.6);
      p.crackleLevel = rng.range(0, 0.55);
      p.crackleRate = rng.range(1, 40);
      adsr('amp', 'pad');
    } else if (engine === 'modal') {
      p.material = rng.int(0, MODAL_MATERIAL_NAMES.length - 1);
      p.modes = rng.int(8, 28);
      p.inharmonicity = rng.range(0.05, 0.85);
      p.decay = rng.range(0.35, 5.5);
      p.dampingHigh = rng.range(0.2, 0.9);
      p.strikePosition = rng.range(0.08, 0.85);
      p.strikeHardness = rng.range(0.15, 0.95);
      p.exciter = rng.int(0, 3);
      p.bodyMix = rng.range(0.05, 0.6);
      p.bodyFreq = rng.range(120, 900);
      adsr('amp', 'pluck');
      p.ampSustain = rng.range(0.4, 0.85);
    }
    p.masterGain = rng.range(0.65, 0.9);
    p.velToAmp = rng.range(0.4, 0.95);
    return normalizeParams(engine, p);
  }
  // 小幅變異現有音色（amount 0..1）
  function mutateParams(engine, params, amount, seed) {
    var rng = makeRng(isFiniteNumber(seed) ? seed : Math.floor(Math.random() * 1e9));
    var base = normalizeParams(engine, params);
    var out = {};
    var amt = clamp01(numOr(amount, 0.25));
    paramDescriptors(engine).forEach(function (d) {
      var v = base[d.key];
      if (d.curve === 'enum') {
        out[d.key] = rng.chance(amt * 0.25) ? rng.int(d.min, d.max) : v;
      } else if (d.curve === 'int') {
        var step = rng.chance(amt * 0.6) ? rng.int(-2, 2) : 0;
        out[d.key] = clamp(v + step, d.min, d.max);
      } else {
        var norm = paramToNormalized(d, v);
        norm += rng.gaussian(0, amt * 0.22);
        out[d.key] = normalizedToParam(d, clamp01(norm));
      }
    });
    return normalizeParams(engine, out);
  }
  // daw-core 的通用樂器參數 → 減法引擎參數（整合橋接）
  function fromGenericParams(generic) {
    var g = generic || {};
    var p = defaultParams('subtractive');
    var waveMap = { sawtooth: 0, square: 1, triangle: 2, sine: 3, pulse: 4 };
    if (waveMap[g.waveform] !== undefined) p.osc1Wave = waveMap[g.waveform];
    if (isFiniteNumber(g.cutoff)) {
      // 通用 cutoff 是 0..1，映射到 120 Hz..14 kHz 指數
      p.filterCutoff = 120 * Math.pow(14000 / 120, clamp01(g.cutoff));
    }
    if (isFiniteNumber(g.resonance)) p.filterReso = clamp01(g.resonance);
    if (isFiniteNumber(g.attack)) p.ampAttack = Math.max(0.001, g.attack);
    if (isFiniteNumber(g.decay)) p.ampDecay = Math.max(0.005, g.decay);
    if (isFiniteNumber(g.sustain)) p.ampSustain = clamp01(g.sustain);
    if (isFiniteNumber(g.release)) p.ampRelease = Math.max(0.005, g.release);
    if (isFiniteNumber(g.glide)) p.glide = clamp(g.glide, 0, 1);
    if (isFiniteNumber(g.detune)) {
      p.osc2Level = 0.55;
      p.osc2Fine = clamp(g.detune, -100, 100);
      p.unison = 3;
      p.unisonDetune = clamp(Math.abs(g.detune), 0, 60);
    }
    return normalizeParams('subtractive', p);
  }
  function toGenericParams(params) {
    var p = normalizeParams('subtractive', params);
    return {
      waveform: ['sawtooth', 'square', 'triangle', 'sine', 'pulse'][p.osc1Wave],
      cutoff: clamp01(Math.log(p.filterCutoff / 120) / Math.log(14000 / 120)),
      resonance: p.filterReso,
      attack: p.ampAttack, decay: p.ampDecay,
      sustain: p.ampSustain, release: p.ampRelease,
      glide: p.glide, detune: p.osc2Fine
    };
  }

  // ------------------------------------------------------------------
  // 波表產生：每張表 32 幀 × 2048 取樣，程序化烘焙並快取
  // ------------------------------------------------------------------
  var WT_FRAMES = 32;
  var WT_SIZE = 2048;
  var wavetableCache = {};
  function normalizeFrame(frame) {
    var peak = 0;
    var mean = 0;
    for (var i = 0; i < frame.length; i++) {
      mean += frame[i];
      if (Math.abs(frame[i]) > peak) peak = Math.abs(frame[i]);
    }
    mean /= frame.length;
    if (peak <= 0) return frame;
    for (var j = 0; j < frame.length; j++) {
      frame[j] = (frame[j] - mean) / peak;
    }
    return frame;
  }
  // 以諧波振幅表烘一幀（振幅陣列 index 0 = 基頻）
  function bakeHarmonicFrame(harmonics, phases) {
    var frame = new Float32Array(WT_SIZE);
    for (var h = 0; h < harmonics.length; h++) {
      var amp = harmonics[h];
      if (!amp) continue;
      var phase0 = phases && phases[h] ? phases[h] : 0;
      var harm = h + 1;
      // 複數旋轉遞迴取代逐取樣 sin，烘表快一個數量級
      var step = TAU * harm / WT_SIZE;
      var cosStep = Math.cos(step);
      var sinStep = Math.sin(step);
      var re = Math.cos(phase0);
      var im = Math.sin(phase0);
      for (var i = 0; i < WT_SIZE; i++) {
        frame[i] += amp * im;
        var nextRe = re * cosStep - im * sinStep;
        im = re * sinStep + im * cosStep;
        re = nextRe;
        if ((i & 511) === 511) {
          var mag = Math.sqrt(re * re + im * im) || 1;
          re /= mag;
          im /= mag;
        }
      }
    }
    return normalizeFrame(frame);
  }
  function bakeWaveFrame(fn) {
    var frame = new Float32Array(WT_SIZE);
    for (var i = 0; i < WT_SIZE; i++) frame[i] = fn(i / WT_SIZE);
    return normalizeFrame(frame);
  }
  function generateWavetable(tableIndex) {
    var idx = clamp(Math.round(tableIndex), 0, WAVETABLE_NAMES.length - 1);
    if (wavetableCache[idx]) return wavetableCache[idx];
    var frames = [];
    var f, t, h;
    for (f = 0; f < WT_FRAMES; f++) {
      t = f / (WT_FRAMES - 1);
      var harmonics = [];
      if (idx === 0) {
        // 鋸齒變形：諧波截止點隨位置移動（像掃描低通）
        var cutoffHarm = 1 + t * 47;
        for (h = 1; h <= 64; h++) {
          var roll = 1 / (1 + Math.pow(h / cutoffHarm, 2.2));
          harmonics.push((1 / h) * roll);
        }
        frames.push(bakeHarmonicFrame(harmonics));
      } else if (idx === 1) {
        // 方波掃描：奇次諧波逐漸加入偶次，變成鋸齒
        for (h = 1; h <= 48; h++) {
          var odd = h % 2 === 1;
          var amp = odd ? 1 / h : (t * 0.9) / h;
          harmonics.push(amp);
        }
        frames.push(bakeHarmonicFrame(harmonics));
      } else if (idx === 2) {
        // 共振峰：諧波包絡峰值在頻譜上滑動
        var center = 2 + t * 22;
        for (h = 1; h <= 48; h++) {
          var dist = Math.log2(h / center);
          var formant = Math.exp(-dist * dist * 2.4);
          harmonics.push((0.25 / h) + formant * 0.9);
        }
        frames.push(bakeHarmonicFrame(harmonics));
      } else if (idx === 3) {
        // 諧波系列：位置決定「第幾諧波被強調」，像掃描梳狀
        var emphasis = 1 + t * 15;
        for (h = 1; h <= 32; h++) {
          var near = Math.exp(-Math.pow(h - emphasis, 2) / 3.5);
          harmonics.push(0.35 / h + near);
        }
        frames.push(bakeHarmonicFrame(harmonics));
      } else if (idx === 4) {
        // 脈衝寬度掃描：5% → 50% → 95%
        var pw = 0.05 + t * 0.9;
        frames.push(bakeWaveFrame(function (phase) {
          return phase < pw ? 1 : -1;
        }));
      } else if (idx === 5) {
        // 金屬諧波：非整數比 partial（以最接近的整數諧波近似烘焙，
        // 位置改變強調的 partial 組合）
        var ratios = [1, 2.76, 5.4, 8.93, 13.34, 18.64, 24.8, 31.9];
        for (h = 1; h <= 40; h++) harmonics.push(0.06 / h);
        ratios.forEach(function (ratio, ri) {
          var nearest = Math.round(ratio);
          var weight = Math.exp(-Math.pow(ri / (ratios.length - 1) - t, 2) * 4);
          if (nearest >= 1 && nearest <= 40) {
            harmonics[nearest - 1] += weight * (1 / (ri + 1));
          }
        });
        frames.push(bakeHarmonicFrame(harmonics));
      } else if (idx === 6) {
        // 母音 a-e-i-o-u：三個共振峰在母音之間插值（頻率為示意值）
        var vowels = [
          [730, 1090, 2440], [530, 1840, 2480], [270, 2290, 3010],
          [570, 840, 2410], [300, 870, 2240]
        ];
        var vPos = t * (vowels.length - 1);
        var vIdx = Math.min(vowels.length - 2, Math.floor(vPos));
        var vFrac = vPos - vIdx;
        var formants = [0, 1, 2].map(function (k) {
          return lerp(vowels[vIdx][k], vowels[vIdx + 1][k], vFrac);
        });
        // 以 110 Hz 基頻假設把共振峰換成諧波序號
        for (h = 1; h <= 56; h++) {
          var freq = h * 110;
          var gain = 0.3 / h;
          formants.forEach(function (ff, fi) {
            var d = Math.log2(freq / ff);
            gain += Math.exp(-d * d * 7) * (1 - fi * 0.28);
          });
          harmonics.push(gain);
        }
        frames.push(bakeHarmonicFrame(harmonics));
      } else {
        // 鋸齒至正弦：諧波逐層消失
        for (h = 1; h <= 48; h++) {
          var fade = Math.pow(1 - t, Math.max(0, h - 1) * 0.55);
          harmonics.push(h === 1 ? 1 : (1 / h) * fade);
        }
        frames.push(bakeHarmonicFrame(harmonics));
      }
    }
    wavetableCache[idx] = frames;
    return frames;
  }
  function clearWavetableCache() {
    wavetableCache = {};
  }
  // 波表取樣：position 0..1 在幀間 morph，phase 0..1 週期內插值
  function wavetableSample(frames, position, phase, cubic) {
    var pos = clamp01(position) * (frames.length - 1);
    var frameA = Math.floor(pos);
    var frameB = Math.min(frames.length - 1, frameA + 1);
    var frameMix = pos - frameA;
    var a = frameSample(frames[frameA], phase, cubic);
    if (frameMix <= 0.0001 || frameA === frameB) return a;
    var b = frameSample(frames[frameB], phase, cubic);
    return lerp(a, b, frameMix);
  }
  function frameSample(frame, phase, cubic) {
    var size = frame.length;
    var pos = wrapPhase(phase) * size;
    var i0 = Math.floor(pos) % size;
    var fracPart = pos - Math.floor(pos);
    if (!cubic) {
      return lerp(frame[i0], frame[(i0 + 1) % size], fracPart);
    }
    // Catmull-Rom 三次插值
    var im1 = frame[(i0 - 1 + size) % size];
    var i1 = frame[(i0 + 1) % size];
    var i2 = frame[(i0 + 2) % size];
    var i = frame[i0];
    var t2 = fracPart * fracPart;
    var t3 = t2 * fracPart;
    return 0.5 * ((2 * i) + (-im1 + i1) * fracPart
      + (2 * im1 - 5 * i + 4 * i1 - i2) * t2
      + (-im1 + 3 * i - 3 * i1 + i2) * t3);
  }
  // 從任意取樣陣列切一幀波表（給取樣器/使用者波形用）
  function frameFromSamples(samples) {
    var frame = new Float32Array(WT_SIZE);
    if (!samples || samples.length === 0) return frame;
    for (var i = 0; i < WT_SIZE; i++) {
      var pos = i / WT_SIZE * samples.length;
      var idx = Math.floor(pos) % samples.length;
      var fracPart = pos - Math.floor(pos);
      frame[i] = lerp(samples[idx], samples[(idx + 1) % samples.length], fracPart);
    }
    return normalizeFrame(frame);
  }

  // ------------------------------------------------------------------
  // 加法合成頻譜工具
  // ------------------------------------------------------------------
  // 風琴音栓對應的諧波倍率（16′=0.5 倍頻 … 1′=8 倍頻）
  var DRAWBAR_RATIOS = [0.5, 1.5, 1, 2, 3, 4, 5, 6, 8];
  function drawbarPartials(params) {
    var partials = [];
    for (var i = 0; i < 9; i++) {
      var level = clamp(numOr(params['drawbar' + (i + 1)], 0), 0, 8) / 8;
      if (level <= 0) continue;
      partials.push({ ratio: DRAWBAR_RATIOS[i], amp: level, phase: 0 });
    }
    return partials;
  }
  function harmonicPartials(params, seed) {
    var rng = makeRng(seed || 4242);
    var partials = [];
    var tilt = numOr(params.tilt, 0);
    var oddEven = numOr(params.oddEven, 0);
    for (var h = 1; h <= 16; h++) {
      var amp = clamp01(numOr(params['harm' + h], 0));
      if (amp <= 0.0005) continue;
      amp *= Math.pow(h, tilt * 0.7);
      if (h % 2 === 1) amp *= 1 + Math.max(0, oddEven) * 0.8;
      else amp *= 1 + Math.max(0, -oddEven) * 0.8;
      var phase = 0;
      var spread = clamp01(numOr(params.phaseSpread, 0.4));
      if (params.phaseMode === 1) phase = rng.next() * TAU * spread;
      else if (params.phaseMode === 2) phase = (h % 2 === 0 ? Math.PI : 0) * spread;
      else if (params.phaseMode === 3) phase = h * 0.7 * spread;
      partials.push({ ratio: h, amp: amp, phase: phase, harmonic: h });
    }
    return partials;
  }
  // 經典頻譜預設（回傳 16 諧波振幅陣列）
  function spectrumPreset(name) {
    var amps = [];
    var h;
    switch (name) {
      case 'saw':
        for (h = 1; h <= 16; h++) amps.push(1 / h);
        break;
      case 'square':
        for (h = 1; h <= 16; h++) amps.push(h % 2 === 1 ? 1 / h : 0);
        break;
      case 'triangle':
        for (h = 1; h <= 16; h++) amps.push(h % 2 === 1 ? 1 / (h * h) : 0);
        break;
      case 'clarinet':
        for (h = 1; h <= 16; h++) amps.push(h % 2 === 1 ? 1 / Math.pow(h, 1.4) : 0.02 / h);
        break;
      case 'strings':
        for (h = 1; h <= 16; h++) amps.push(1 / Math.pow(h, 0.8));
        break;
      case 'brass':
        for (h = 1; h <= 16; h++) amps.push(h <= 6 ? 0.9 : 5.4 / h);
        break;
      case 'bell':
        amps = [1, 0.12, 0.55, 0.08, 0.32, 0.05, 0.2, 0.04,
          0.13, 0.03, 0.09, 0.02, 0.06, 0.015, 0.04, 0.01];
        break;
      case 'piano':
        for (h = 1; h <= 16; h++) amps.push(Math.exp(-h * 0.28) / Math.sqrt(h));
        break;
      case 'organ':
        amps = [1, 0.6, 0.45, 0.35, 0.22, 0.18, 0.1, 0.14,
          0.06, 0.05, 0.03, 0.04, 0.02, 0.015, 0.01, 0.02];
        break;
      default:
        for (h = 1; h <= 16; h++) amps.push(h === 1 ? 1 : 0);
        break;
    }
    return amps;
  }
  function applySpectrum(params, name) {
    var amps = spectrumPreset(name);
    var out = {};
    Object.keys(params || {}).forEach(function (k) { out[k] = params[k]; });
    for (var h = 1; h <= 16; h++) out['harm' + h] = clamp01(amps[h - 1]);
    return out;
  }

  // ------------------------------------------------------------------
  // FM 演算法：routes 為 [來源運算子, 目標運算子]（0-based），
  // carriers 為直接輸出到混音的運算子。回授固定加在 op4（index 3）
  // 或演算法指定的 feedbackOp。
  // ------------------------------------------------------------------
  var FM_ALGORITHMS = [
    { name: '串聯 4→3→2→1', routes: [[3, 2], [2, 1], [1, 0]], carriers: [0], feedbackOp: 3 },
    { name: '3+4 並聯調變 2→1', routes: [[2, 1], [3, 1], [1, 0]], carriers: [0], feedbackOp: 3 },
    { name: '雙串聯 (4→3)+(2→1)', routes: [[3, 2], [1, 0]], carriers: [2, 0], feedbackOp: 3 },
    { name: '三調變器→單載波', routes: [[1, 0], [2, 0], [3, 0]], carriers: [0], feedbackOp: 3 },
    { name: '4→3→2，1 獨立', routes: [[3, 2], [2, 1]], carriers: [1, 0], feedbackOp: 3 },
    { name: '4 調變 1/2/3', routes: [[3, 0], [3, 1], [3, 2]], carriers: [0, 1, 2], feedbackOp: 3 },
    { name: '串聯 + 載波並聯', routes: [[3, 2], [2, 1]], carriers: [1, 0], feedbackOp: 2 },
    { name: '2→1 與 4→3 交叉', routes: [[1, 0], [3, 2], [2, 0]], carriers: [0], feedbackOp: 3 },
    { name: '四運算子全並聯（加法）', routes: [], carriers: [0, 1, 2, 3], feedbackOp: 3 },
    { name: '4→3→2→1 加 4→1', routes: [[3, 2], [2, 1], [1, 0], [3, 0]], carriers: [0], feedbackOp: 3 },
    { name: '雙載波互調', routes: [[1, 0], [3, 2], [2, 1]], carriers: [0, 2], feedbackOp: 3 },
    { name: '全串聯雙回授感', routes: [[3, 2], [2, 1], [1, 0], [2, 0]], carriers: [0], feedbackOp: 3 }
  ];
  function fmAlgorithm(index) {
    var i = clamp(Math.round(numOr(index, 0)), 0, FM_ALGORITHMS.length - 1);
    return FM_ALGORITHMS[i];
  }
  // 依演算法計算每個運算子的調變輸入來源清單
  function fmModulationSources(algo) {
    var sources = [[], [], [], []];
    algo.routes.forEach(function (route) {
      sources[route[1]].push(route[0]);
    });
    return sources;
  }
  function fmCarrierWeights(algo) {
    var weights = [0, 0, 0, 0];
    var gain = 1 / Math.sqrt(algo.carriers.length);
    algo.carriers.forEach(function (c) { weights[c] = gain; });
    return weights;
  }

  // ------------------------------------------------------------------
  // 模態物理：各材質的模態頻率比與衰減特性（示意模型）
  // ------------------------------------------------------------------
  var MODAL_MATERIALS = [
    { key: 'wood', name: '木條', baseRatios: [1, 3.9, 8.9, 16.5, 26.1, 37.7], decayScale: 0.55, brightness: 0.45 },
    { key: 'metal', name: '金屬板', baseRatios: [1, 2.76, 5.4, 8.93, 13.34, 18.64], decayScale: 1.5, brightness: 0.85 },
    { key: 'glass', name: '玻璃', baseRatios: [1, 2.32, 4.25, 6.63, 9.38, 12.7], decayScale: 1.25, brightness: 0.8 },
    { key: 'bell', name: '鐘', baseRatios: [0.5, 1, 1.19, 1.5, 2, 2.74, 3.36, 4.07], decayScale: 2.1, brightness: 0.7 },
    { key: 'membrane', name: '鼓膜', baseRatios: [1, 1.59, 2.14, 2.3, 2.65, 2.92, 3.16, 3.5], decayScale: 0.4, brightness: 0.5 },
    { key: 'string', name: '琴弦', baseRatios: [1, 2, 3, 4, 5, 6, 7, 8], decayScale: 1.1, brightness: 0.65 },
    { key: 'ceramic', name: '陶瓷', baseRatios: [1, 2.08, 3.42, 4.96, 6.72, 8.65], decayScale: 0.8, brightness: 0.75 },
    { key: 'ice', name: '冰晶', baseRatios: [1, 3.01, 5.89, 9.24, 13.1, 17.5], decayScale: 0.65, brightness: 0.9 }
  ];
  function modalRatios(materialIndex, modeCount, inharmonicity) {
    var mat = MODAL_MATERIALS[clamp(Math.round(materialIndex), 0, MODAL_MATERIALS.length - 1)];
    var ratios = [];
    var inh = clamp01(inharmonicity);
    for (var i = 0; i < modeCount; i++) {
      var ratio;
      if (i < mat.baseRatios.length) {
        ratio = mat.baseRatios[i];
      } else {
        // 超出表外以冪次外推，維持材質的非諧和性格
        var last = mat.baseRatios[mat.baseRatios.length - 1];
        var prev = mat.baseRatios[mat.baseRatios.length - 2] || 1;
        var growth = last / prev;
        ratio = last * Math.pow(growth, i - mat.baseRatios.length + 1);
      }
      // inharmonicity 把諧波列往材質比例拉（0 = 純諧波）
      var harmonic = i + 1;
      if (mat.key === 'bell') harmonic = Math.max(0.5, harmonic * 0.72);
      ratios.push(lerp(harmonic, ratio, 0.25 + inh * 0.75));
    }
    return ratios;
  }
  // 敲擊位置決定各模態被激發的程度（節點處模態幾乎不出聲）
  function strikeModeGain(modeIndex, strikePosition, hardness) {
    var pos = clamp(strikePosition, 0.02, 0.98);
    var nodeFactor = Math.abs(Math.sin(Math.PI * (modeIndex + 1) * pos));
    var hard = clamp01(hardness);
    var rolloff = Math.pow(1 / (modeIndex + 1), 1.6 - hard * 1.15);
    return (0.15 + 0.85 * nodeFactor) * rolloff;
  }

  // ------------------------------------------------------------------
  // 純 DSP 渲染：renderNote(engine, params, pitch, velocity, seconds, sr, opts)
  // opts: { gate（按住秒數，預設 seconds 的 75%）, fromPitch（滑音起點）,
  //         bend（半音）, modWheel 0..1, seed, a4, tuning, rootPc }
  // 回傳 mono Float32Array，長度 = round(seconds * sr)
  // ------------------------------------------------------------------
  function prepareRender(engine, params, pitch, velocity, seconds, sampleRate, opts) {
    var sr = isFiniteNumber(sampleRate) && sampleRate > 0 ? sampleRate : DEFAULT_SR;
    var secs = clamp(numOr(seconds, 1), 0.01, 120);
    var o = opts || {};
    var p = normalizeParams(engine, params);
    var gate = isFiniteNumber(o.gate) ? clamp(o.gate, 0, secs) : secs * 0.75;
    var velRaw = clamp01(numOr(velocity, 0.8));
    var vel = velocityCurve(velRaw, p.velCurve);
    var velAmp = lerp(1, vel, clamp01(numOr(p.velToAmp, 0.7)));
    var baseMidi = clamp(numOr(pitch, 60), 0, 127);
    if (o.tuning) baseMidi = tunedMidi(baseMidi, o.tuning, o.rootPc);
    return {
      engine: engine, p: p, sr: sr, seconds: secs,
      total: Math.max(1, Math.round(secs * sr)),
      gate: gate, gateSample: Math.round(gate * sr),
      velocity: velRaw, vel: vel, velAmp: velAmp,
      midi: baseMidi,
      fromMidi: isFiniteNumber(o.fromPitch) ? o.fromPitch : baseMidi,
      bend: numOr(o.bend, 0),
      modWheel: clamp01(numOr(o.modWheel, 0)),
      seed: isFiniteNumber(o.seed) ? o.seed : 1234,
      a4: o.a4,
      stereo: !!o.stereo
    };
  }
  function makeAmpEnv(ctx) {
    var env = new Envelope(ctx.sr);
    env.setADSR(ctx.p.ampAttack, ctx.p.ampDecay, ctx.p.ampSustain, ctx.p.ampRelease);
    env.trigger(1);
    return env;
  }
  function makeFilterEnv(ctx, prefix) {
    var env = new Envelope(ctx.sr);
    env.setADSR(ctx.p[prefix + 'Attack'], ctx.p[prefix + 'Decay'],
      ctx.p[prefix + 'Sustain'], ctx.p[prefix + 'Release']);
    env.trigger(1);
    return env;
  }
  function makeLfo(ctx, prefix, seedOffset) {
    var lfo = new Lfo(ctx.sr, ctx.seed + (seedOffset || 0));
    lfo.rate = ctx.p[prefix + 'Rate'];
    lfo.depth = ctx.p[prefix + 'Depth'];
    lfo.wave = ctx.p[prefix + 'Wave'];
    lfo.delay = ctx.p[prefix + 'Delay'];
    lfo.fadeIn = 0.08;
    lfo.reset(0);
    return lfo;
  }
  // 把 LFO 值依目的地拆成各調變量（dest 見 LFO_DEST_NAMES）
  function lfoRouting(dest, value, modWheel, reuse) {
    var v = value * (0.35 + 0.65 * clamp01(numOr(modWheel, 0)));
    var out = reuse || { pitchCents: 0, cutoffOctaves: 0, amp: 0, pan: 0, pwm: 0, wtPos: 0 };
    if (reuse) {
      out.pitchCents = 0; out.cutoffOctaves = 0; out.amp = 0;
      out.pan = 0; out.pwm = 0; out.wtPos = 0;
    }
    if (dest === 0) out.pitchCents = v * 55;
    else if (dest === 1) out.cutoffOctaves = v * 2.2;
    else if (dest === 2) out.amp = v;
    else if (dest === 3) out.pan = v;
    else if (dest === 4) out.pwm = v * 0.42;
    else if (dest === 5) out.wtPos = v * 0.5;
    return out;
  }
  function addRouting(a, b) {
    a.pitchCents += b.pitchCents;
    a.cutoffOctaves += b.cutoffOctaves;
    a.amp += b.amp;
    a.pan += b.pan;
    a.pwm += b.pwm;
    a.wtPos += b.wtPos;
    return a;
  }
  function emptyRouting() {
    return { pitchCents: 0, cutoffOctaves: 0, amp: 0, pan: 0, pwm: 0, wtPos: 0 };
  }
  // 截止頻率計算：基底 + 鍵盤追蹤 + 包絡 + 力度 + LFO（以八度相加）
  function computeCutoff(p, midi, envValue, vel, lfoOctaves) {
    var cutoff = keyTrackedCutoff(p.filterCutoff, midi, numOr(p.filterKeyTrack, 0), 60);
    var octaves = numOr(p.filterEnvAmt, 0) * envValue * 4;
    octaves += numOr(p.velToFilter, 0) * (vel - 0.5) * 2.4;
    octaves += numOr(lfoOctaves, 0);
    return clamp(cutoff * Math.pow(2, octaves), 18, 19000);
  }
  function finalizeBuffer(out, ctx) {
    // 尾端 3ms 淡出避免爆音；整體以主音量縮放
    var fade = Math.min(out.length, Math.round(ctx.sr * 0.003));
    for (var i = 0; i < fade; i++) {
      var idx = out.length - 1 - i;
      out[idx] *= i / fade;
    }
    return out;
  }

  // ---- 減法引擎 ----
  function renderSubtractive(ctx) {
    var p = ctx.p;
    var sr = ctx.sr;
    var out = new Float32Array(ctx.total);
    var ampEnv = makeAmpEnv(ctx);
    var filtEnv = makeFilterEnv(ctx, 'filt');
    var lfo1 = makeLfo(ctx, 'lfo1', 11);
    var lfo2 = makeLfo(ctx, 'lfo2', 23);
    var unisonVoices = unisonSpread(p.unison, p.unisonDetune, p.unisonSpread);
    var oscDefs = [
      { wave: p.osc1Wave, octave: p.osc1Octave, semi: p.osc1Semi, fine: p.osc1Fine, level: p.osc1Level, pw: p.osc1Pw },
      { wave: p.osc2Wave, octave: p.osc2Octave, semi: p.osc2Semi, fine: p.osc2Fine, level: p.osc2Level, pw: p.osc2Pw },
      { wave: p.osc3Wave, octave: p.osc3Octave, semi: p.osc3Semi, fine: p.osc3Fine, level: p.osc3Level, pw: p.osc3Pw }
    ];
    // 每個 unison 聲部 × 三個振盪器
    var voices = unisonVoices.map(function (uv, vi) {
      return {
        detune: uv.detuneCents, gain: uv.gain, pan: uv.pan,
        oscs: oscDefs.map(function (def, oi) {
          var osc = new Oscillator(def.wave, sr, ctx.seed + vi * 31 + oi * 7);
          osc.reset(frac(uv.phaseOffset + oi * 0.37));
          osc.driftAmount = p.oscDrift;
          return { osc: osc, def: def };
        }),
        sub: new Oscillator(p.subWave === 0 ? 3 : p.subWave === 1 ? 1 : 2, sr, ctx.seed + 101 + vi),
        noise: new NoiseSource(p.noiseColor, ctx.seed + 211 + vi * 13)
      };
    });
    var biquad = new Biquad(p.filterType, p.filterCutoff, resoToQ(p.filterReso), sr);
    var ladder = new LadderFilter(sr);
    var svf = new StateVariable(sr);
    var dc = new DcBlocker(sr);
    var currentMidi = ctx.fromMidi;
    var smoothCutoff = p.filterCutoff;
    var cutoffCoeff = smoothingCoeff(0.004, sr);
    var released = false;
    var routing = emptyRouting();
    var routingTmp = emptyRouting();
    for (var n = 0; n < ctx.total; n++) {
      if (!released && n >= ctx.gateSample) {
        ampEnv.releaseNote();
        filtEnv.releaseNote();
        released = true;
      }
      var ampVal = ampEnv.process();
      var filtVal = filtEnv.process();
      lfoRouting(p.lfo1Dest, lfo1.process(), ctx.modWheel, routing);
      addRouting(routing, lfoRouting(p.lfo2Dest, lfo2.process(), ctx.modWheel, routingTmp));
      currentMidi = glideStep(currentMidi, ctx.midi, p.glide, sr);
      var noteMidi = currentMidi + ctx.bend + routing.pitchCents / 100;
      var baseFreq = midiToFreq(noteMidi, ctx.a4);
      var mix = 0;
      for (var vi = 0; vi < voices.length; vi++) {
        var voice = voices[vi];
        var voiceMix = 0;
        var osc1Sample = 0;
        var osc2Sample = 0;
        for (var oi = 0; oi < voice.oscs.length; oi++) {
          var entry = voice.oscs[oi];
          if (entry.def.level <= 0.0005) continue;
          var semis = entry.def.octave * 12 + entry.def.semi;
          var freq = baseFreq * semitonesToRatio(semis)
            * centsToRatio(entry.def.fine + voice.detune);
          entry.osc.setFreq(freq);
          entry.osc.pulseWidth = clamp(entry.def.pw + routing.pwm, 0.03, 0.97);
          var sample = entry.osc.next();
          if (oi === 0) osc1Sample = sample;
          if (oi === 1) osc2Sample = sample;
          voiceMix += sample * entry.def.level;
          // 硬同步：osc1 繞回時重置 osc2 相位
          if (oi === 0 && p.oscSync === 1 && entry.osc.wrapped) {
            voice.oscs[1].osc.reset(0);
          }
        }
        if (p.ringMod > 0) {
          var ring = osc1Sample * osc2Sample;
          voiceMix = lerp(voiceMix, ring * 1.4, p.ringMod);
        }
        if (p.subLevel > 0.0005) {
          voice.sub.setFreq(baseFreq * semitonesToRatio(p.subOctave * 12)
            * centsToRatio(voice.detune));
          voiceMix += voice.sub.next() * p.subLevel;
        }
        if (p.noiseLevel > 0.0005) {
          voiceMix += voice.noise.next() * p.noiseLevel;
        }
        mix += voiceMix * voice.gain;
      }
      if (p.mixDrive > 0) mix = softClip(mix, p.mixDrive * 0.8);
      var targetCutoff = computeCutoff(p, noteMidi, filtVal, ctx.vel, routing.cutoffOctaves);
      smoothCutoff = expApproach(smoothCutoff, targetCutoff, cutoffCoeff);
      var filtered;
      if (p.filterModel === 1) {
        ladder.set(smoothCutoff, p.filterReso);
        ladder.drive = 1 + p.filterDrive * 2.5;
        filtered = ladder.process(mix);
      } else if (p.filterModel === 2) {
        if ((n & 31) === 0) svf.set(smoothCutoff, resoToQ(p.filterReso));
        filtered = svf.processType(mix, p.filterType);
      } else {
        if ((n & 31) === 0) biquad.setFreqQ(smoothCutoff, resoToQ(p.filterReso));
        filtered = biquad.process(mix * (1 + p.filterDrive * 1.6));
        if (p.filterDrive > 0) filtered = softClip(filtered, p.filterDrive * 0.5);
      }
      var tremolo = 1 + routing.amp * 0.7;
      var sampleOut = dc.process(filtered) * ampVal * ctx.velAmp
        * p.masterGain * clamp(tremolo, 0, 1.6);
      out[n] = clamp(sampleOut, -1.2, 1.2);
      if (released && !ampEnv.isActive() && n > ctx.gateSample + sr * 0.05) {
        // 包絡結束後剩餘直接填零，省算力
        break;
      }
    }
    return finalizeBuffer(out, ctx);
  }

  // ---- FM 引擎 ----
  function renderFm(ctx) {
    var p = ctx.p;
    var sr = ctx.sr;
    var out = new Float32Array(ctx.total);
    var algo = fmAlgorithm(p.algorithm);
    var sources = fmModulationSources(algo);
    var carrierWeights = fmCarrierWeights(algo);
    var ampEnv = makeAmpEnv(ctx);
    var lfo1 = makeLfo(ctx, 'lfo1', 37);
    var ops = [];
    for (var i = 0; i < 4; i++) {
      var env = new Envelope(sr);
      var n = i + 1;
      env.setADSR(p['op' + n + 'Attack'], p['op' + n + 'Decay'],
        p['op' + n + 'Sustain'], p['op' + n + 'Release']);
      env.trigger(1);
      ops.push({
        env: env, phase: 0, prevOutput: 0,
        ratio: p['op' + n + 'Ratio'],
        detune: p['op' + n + 'Detune'],
        level: p['op' + n + 'Level'],
        velSens: p['op' + n + 'Vel'],
        keyScale: p['op' + n + 'KeyScale']
      });
    }
    var filter = new Biquad(p.filterType, p.filterCutoff, resoToQ(p.filterReso), sr);
    var dc = new DcBlocker(sr);
    var currentMidi = ctx.fromMidi;
    var released = false;
    // 運算子計算順序：調變器先算（依拓撲的簡單近似：由高編號到低）
    var order = [3, 2, 1, 0];
    var outputs = [0, 0, 0, 0];
    var routing = emptyRouting();
    for (var s = 0; s < ctx.total; s++) {
      if (!released && s >= ctx.gateSample) {
        ampEnv.releaseNote();
        ops.forEach(function (op) { op.env.releaseNote(); });
        released = true;
      }
      var ampVal = ampEnv.process();
      lfoRouting(p.lfo1Dest, lfo1.process(), ctx.modWheel, routing);
      currentMidi = glideStep(currentMidi, ctx.midi, p.glide, sr);
      var noteMidi = currentMidi + ctx.bend + routing.pitchCents / 100;
      var baseFreq = midiToFreq(noteMidi, ctx.a4);
      var keyScaleFactor = clamp(1 - Math.max(0, noteMidi - 60) / 48, 0.25, 1);
      for (var oi = 0; oi < order.length; oi++) {
        var idx = order[oi];
        var op = ops[idx];
        var envVal = op.env.process();
        var velFactor = lerp(1, ctx.vel, op.velSens);
        var scaleFactor = lerp(1, keyScaleFactor, op.keyScale);
        var level = op.level * envVal * velFactor * scaleFactor;
        // 調變輸入（相位調變，單位弧度）
        var modInput = 0;
        var srcList = sources[idx];
        for (var k = 0; k < srcList.length; k++) {
          modInput += outputs[srcList[k]];
        }
        var isCarrier = carrierWeights[idx] > 0;
        var indexScale = isCarrier ? 1 : p.brightness;
        var indexEnv = 1 + p.indexEnvAmt * (ampVal - 0.5);
        var phaseMod = modInput * indexScale * indexEnv * 2.6;
        if (idx === algo.feedbackOp && p.feedback > 0) {
          phaseMod += op.prevOutput * p.feedback * 2.2;
        }
        var freq = baseFreq * op.ratio * centsToRatio(op.detune);
        op.phase += freq / sr;
        var phase = op.phase + phaseMod / TAU;
        var sample = Math.sin(TAU * phase);
        if (isCarrier && p.carrierWave === 1) {
          sample = lerp(sample, oscTriangle(phase, freq / sr), 0.35);
        } else if (isCarrier && p.carrierWave === 2) {
          sample = lerp(sample, oscSaw(phase, freq / sr), 0.22);
        }
        outputs[idx] = sample * level;
        op.prevOutput = outputs[idx];
      }
      var mix = 0;
      for (var c = 0; c < 4; c++) mix += outputs[c] * carrierWeights[c];
      if ((s & 31) === 0) {
        var cutoff = computeCutoff(
          { filterCutoff: p.filterCutoff, filterKeyTrack: 0.4, filterEnvAmt: 0, velToFilter: p.velToFilter },
          noteMidi, 0, ctx.vel, routing.cutoffOctaves);
        filter.setFreqQ(cutoff, resoToQ(p.filterReso));
      }
      var tremolo = 1 + routing.amp * 0.7;
      out[s] = clamp(dc.process(filter.process(mix)) * ampVal * ctx.velAmp
        * p.masterGain * clamp(tremolo, 0, 1.6), -1.2, 1.2);
      if (released && !ampEnv.isActive() && s > ctx.gateSample + sr * 0.05) break;
    }
    return finalizeBuffer(out, ctx);
  }

  // ---- 波表引擎 ----
  function renderWavetable(ctx) {
    var p = ctx.p;
    var sr = ctx.sr;
    var out = new Float32Array(ctx.total);
    var frames = generateWavetable(p.table);
    var ampEnv = makeAmpEnv(ctx);
    var posEnv = makeFilterEnv(ctx, 'pos');
    var lfo1 = makeLfo(ctx, 'lfo1', 53);
    var unisonVoices = unisonSpread(p.unison, p.unisonDetune, p.unisonSpread);
    var rng = makeRng(ctx.seed + 71);
    var voices = unisonVoices.map(function (uv) {
      return {
        detune: uv.detuneCents, gain: uv.gain,
        phase: wrapPhase(p.startPhase + uv.phaseOffset
          + (p.phaseRandom > 0 ? rng.next() * p.phaseRandom : 0)),
        phase2: wrapPhase(p.startPhase + uv.phaseOffset * 1.7),
        subPhase: 0,
        noise: new NoiseSource(0, ctx.seed + 97)
      };
    });
    var filter = new Biquad(p.filterType, p.filterCutoff, resoToQ(p.filterReso), sr);
    var dc = new DcBlocker(sr);
    var currentMidi = ctx.fromMidi;
    var smoothCutoff = p.filterCutoff;
    var cutoffCoeff = smoothingCoeff(0.004, sr);
    var released = false;
    var routing = emptyRouting();
    var cubic = p.interpolation === 1;
    for (var n = 0; n < ctx.total; n++) {
      if (!released && n >= ctx.gateSample) {
        ampEnv.releaseNote();
        posEnv.releaseNote();
        released = true;
      }
      var ampVal = ampEnv.process();
      var posVal = posEnv.process();
      lfoRouting(p.lfo1Dest, lfo1.process(), ctx.modWheel, routing);
      currentMidi = glideStep(currentMidi, ctx.midi, p.glide, sr);
      var noteMidi = currentMidi + ctx.bend + routing.pitchCents / 100;
      var baseFreq = midiToFreq(noteMidi, ctx.a4);
      var position = clamp01(p.position + p.posEnvAmt * posVal
        + routing.wtPos + p.posLfoDepth * routing.wtPos);
      var mix = 0;
      for (var vi = 0; vi < voices.length; vi++) {
        var voice = voices[vi];
        var freq = baseFreq * centsToRatio(voice.detune);
        var dt = freq / sr;
        var readPhase = voice.phase;
        if (p.warp > 0) {
          if (p.warpMode === 0) {
            // 相位扭曲：把讀取相位折彎
            var breakpoint = 0.5 - p.warp * 0.42;
            readPhase = readPhase < breakpoint
              ? (readPhase / breakpoint) * 0.5
              : 0.5 + ((readPhase - breakpoint) / (1 - breakpoint)) * 0.5;
          } else if (p.warpMode === 2) {
            // 同步掃描：相位乘上 (1+warp*3) 再取小數，模擬硬同步諧波
            readPhase = frac(readPhase * (1 + p.warp * 3));
          }
        }
        var sample = wavetableSample(frames, position, readPhase, cubic);
        if (p.warp > 0 && p.warpMode === 1) {
          sample = waveFold(sample, p.warp * 0.85);
        }
        voice.phase = wrapPhase(voice.phase + dt);
        var voiceMix = sample;
        if (p.osc2Level > 0.0005) {
          var freq2 = baseFreq * semitonesToRatio(p.osc2Octave * 12 + p.osc2Semi)
            * centsToRatio(p.osc2Fine + voice.detune);
          var pos2 = clamp01(position + p.osc2PosOffset);
          voiceMix += wavetableSample(frames, pos2, voice.phase2, cubic) * p.osc2Level;
          voice.phase2 = wrapPhase(voice.phase2 + freq2 / sr);
        }
        if (p.subLevel > 0.0005) {
          voiceMix += Math.sin(TAU * voice.subPhase) * p.subLevel;
          voice.subPhase = wrapPhase(voice.subPhase + (freq / 2) / sr);
        }
        if (p.noiseLevel > 0.0005) {
          voiceMix += voice.noise.next() * p.noiseLevel;
        }
        mix += voiceMix * voice.gain;
      }
      var targetCutoff = computeCutoff(p, noteMidi, posVal, ctx.vel, routing.cutoffOctaves);
      smoothCutoff = expApproach(smoothCutoff, targetCutoff, cutoffCoeff);
      if ((n & 31) === 0) filter.setFreqQ(smoothCutoff, resoToQ(p.filterReso));
      var tremolo = 1 + routing.amp * 0.7;
      out[n] = clamp(dc.process(filter.process(mix)) * ampVal * ctx.velAmp
        * p.masterGain * clamp(tremolo, 0, 1.6), -1.2, 1.2);
      if (released && !ampEnv.isActive() && n > ctx.gateSample + sr * 0.05) break;
    }
    return finalizeBuffer(out, ctx);
  }

  // ---- 加法引擎 ----
  function renderAdditive(ctx) {
    var p = ctx.p;
    var sr = ctx.sr;
    var out = new Float32Array(ctx.total);
    var ampEnv = makeAmpEnv(ctx);
    var lfo1 = makeLfo(ctx, 'lfo1', 61);
    var partials = p.mode === 1 ? drawbarPartials(p) : harmonicPartials(p, ctx.seed);
    if (partials.length === 0) partials = [{ ratio: 1, amp: 0.8, phase: 0 }];
    var ampSum = 0;
    partials.forEach(function (pt) { ampSum += pt.amp; });
    var norm = 1 / Math.max(1, Math.sqrt(ampSum));
    var states = partials.map(function (pt) {
      return { partial: pt, phase: pt.phase / TAU, decayState: 1 };
    });
    var chorusStates = states.map(function (st) {
      return { partial: st.partial, phase: st.phase + 0.13, decayState: 1 };
    });
    var filter = new Biquad(p.filterType, p.filterCutoff, resoToQ(p.filterReso), sr);
    var dc = new DcBlocker(sr);
    var noise = new NoiseSource(0, ctx.seed + 313);
    var clickEnv = 1;
    var clickDecay = Math.exp(-1 / (0.012 * sr));
    var leakagePhase = 0;
    var currentMidi = ctx.fromMidi;
    var released = false;
    var routing = emptyRouting();
    var time = 0;
    for (var n = 0; n < ctx.total; n++) {
      if (!released && n >= ctx.gateSample) {
        ampEnv.releaseNote();
        released = true;
      }
      var ampVal = ampEnv.process();
      lfoRouting(p.lfo1Dest, lfo1.process(), ctx.modWheel, routing);
      currentMidi = glideStep(currentMidi, ctx.midi, p.glide, sr);
      var noteMidi = currentMidi + ctx.bend + routing.pitchCents / 100;
      var baseFreq = midiToFreq(noteMidi, ctx.a4);
      var mix = 0;
      for (var i = 0; i < states.length; i++) {
        var st = states[i];
        var ratio = st.partial.ratio;
        // 弦剛性非諧和：f_n = n*f0*sqrt(1+B*n^2)
        var stretch = Math.sqrt(1 + p.inharmonicity * ratio * ratio);
        var freq = baseFreq * ratio * stretch;
        if (freq > sr * 0.48) continue;
        // 高次諧波衰減較快（鋼琴式），風琴模式不衰減
        var decayGain = 1;
        if (p.mode === 0 && p.harmonicDecay > 0 && ratio > 1) {
          var tau = 2.2 / (1 + (ratio - 1) * p.harmonicDecay * 2.4);
          decayGain = p.ampSustain + (1 - p.ampSustain) * Math.exp(-time / tau);
        }
        mix += Math.sin(TAU * st.phase) * st.partial.amp * decayGain;
        st.phase = wrapPhase(st.phase + freq / sr);
        if (p.chorusLevel > 0.0005) {
          var cs = chorusStates[i];
          var cfreq = freq * centsToRatio(p.chorusDetune);
          mix += Math.sin(TAU * cs.phase) * cs.partial.amp
            * decayGain * p.chorusLevel;
          cs.phase = wrapPhase(cs.phase + cfreq / sr);
        }
      }
      mix *= norm;
      if (p.mode === 1) {
        // 風琴按鍵咔噠與漏音（齒輪串音的示意）
        if (p.organClick > 0 && clickEnv > 0.001) {
          mix += noise.next() * clickEnv * p.organClick * 0.35;
          clickEnv *= clickDecay;
        }
        if (p.organLeakage > 0) {
          leakagePhase = wrapPhase(leakagePhase + (baseFreq * 2.02) / sr);
          mix += Math.sin(TAU * leakagePhase) * p.organLeakage * 0.12;
        }
        if (p.rotaryDepth > 0) {
          var rotary = Math.sin(TAU * p.rotaryRate * time);
          mix *= 1 + rotary * p.rotaryDepth * 0.45;
        }
      }
      var tremolo = 1 + routing.amp * 0.7;
      out[n] = clamp(dc.process(filter.process(mix)) * ampVal * ctx.velAmp
        * p.masterGain * clamp(tremolo, 0, 1.6), -1.2, 1.2);
      time += 1 / sr;
      if (released && !ampEnv.isActive() && n > ctx.gateSample + sr * 0.05) break;
    }
    return finalizeBuffer(out, ctx);
  }

  // ---- Karplus-Strong 撥弦 ----
  function excitationBurst(kind, lengthSamples, brightness, rng) {
    var burst = new Float32Array(Math.max(1, lengthSamples));
    var lpState = 0;
    var lpCoeff = 0.08 + brightness * 0.92;
    for (var i = 0; i < burst.length; i++) {
      var raw;
      if (kind === 1) {
        // 撥片咔噠：短脈衝 + 噪音
        raw = (i === 0 ? 1 : 0) + (rng.next() * 2 - 1) * Math.exp(-i / 6);
      } else if (kind === 2) {
        raw = Math.sin(TAU * i / burst.length) * (1 - i / burst.length);
      } else if (kind === 3) {
        // 指腹柔撥：低通噪音、包絡較圓
        var envShape = Math.sin(Math.PI * i / burst.length);
        raw = (rng.next() * 2 - 1) * envShape;
      } else {
        raw = rng.next() * 2 - 1;
      }
      lpState += lpCoeff * (raw - lpState);
      burst[i] = lpState;
    }
    // 去直流
    var mean = 0;
    for (var j = 0; j < burst.length; j++) mean += burst[j];
    mean /= burst.length;
    for (var k = 0; k < burst.length; k++) burst[k] -= mean;
    return burst;
  }
  function PluckString(sampleRate, freq, params, seed, detuneCents) {
    this.sr = sampleRate;
    this.params = params;
    this.freq = freq * centsToRatio(numOr(detuneCents, 0));
    this.delayLength = Math.max(4, Math.round(sampleRate / this.freq));
    this.buffer = new Float32Array(this.delayLength);
    this.index = 0;
    this.lpState = 0;
    this.allpassState = 0;
    this.allpassPrevIn = 0;
    var rng = makeRng(seed);
    var bright = clamp01(params.brightness
      + (params._vel - 0.5) * params.velToBrightness);
    var burst = excitationBurst(params.excitation,
      Math.round(params.excitationMs * 0.001 * sampleRate), bright, rng);
    // 把激發填入延遲線（撥弦位置梳狀濾波：y[i] = x[i] - x[i - pick*N]）
    var pickOffset = Math.max(1, Math.round(this.delayLength * params.pickPosition));
    var harmonic = params.harmonicTouch;
    for (var i = 0; i < this.delayLength; i++) {
      var src = burst[i % burst.length];
      var combSrc = burst[((i - pickOffset) % burst.length + burst.length) % burst.length];
      var value = src - combSrc * (1 - harmonic * 0.4);
      if (harmonic > 0) {
        // 泛音觸弦：抑制基頻、強調八度（示意）
        var octaveSrc = burst[(i * 2) % burst.length];
        value = lerp(value, octaveSrc * 0.9, harmonic * 0.7);
      }
      this.buffer[i] = value;
    }
    // 正規化延遲線能量
    var peak = 0;
    for (var j = 0; j < this.delayLength; j++) {
      if (Math.abs(this.buffer[j]) > peak) peak = Math.abs(this.buffer[j]);
    }
    if (peak > 0) {
      for (var k = 0; k < this.delayLength; k++) this.buffer[k] /= peak;
    }
    this.muted = false;
  }
  PluckString.prototype.next = function () {
    var p = this.params;
    var current = this.buffer[this.index];
    var nextIdx = (this.index + 1) % this.delayLength;
    var next = this.buffer[nextIdx];
    // Karplus-Strong 核心：兩點平均低通 + 回授增益決定衰減
    var dampBase = this.muted ? 0.82 : 0.996;
    var dampLoss = p.damping * 0.045 + p.palmMute * 0.09;
    if (this.muted) dampLoss += p.releaseDamping * 0.12;
    var feedbackGain = clamp(dampBase - dampLoss, 0.5, 0.9995);
    var brightCoeff = 0.25 + p.brightness * 0.75;
    var averaged = current * (1 - brightCoeff * 0.5) + next * (brightCoeff * 0.5);
    var filtered = averaged * feedbackGain;
    // 色散：全通串聯讓高次 partial 微微走音（剛性弦）
    if (p.dispersion > 0.001) {
      var apCoeff = p.dispersion * 0.55;
      var apOut = -apCoeff * filtered + this.allpassState;
      this.allpassState = filtered + apCoeff * apOut;
      filtered = apOut;
    }
    this.buffer[this.index] = filtered;
    this.index = nextIdx;
    return current;
  };
  PluckString.prototype.mute = function () {
    this.muted = true;
  };
  PluckString.prototype.energy = function () {
    var sum = 0;
    for (var i = 0; i < this.buffer.length; i++) sum += this.buffer[i] * this.buffer[i];
    return Math.sqrt(sum / this.buffer.length);
  };
  function renderPluck(ctx) {
    var p = ctx.p;
    p._vel = ctx.vel;
    var sr = ctx.sr;
    var out = new Float32Array(ctx.total);
    var ampEnv = makeAmpEnv(ctx);
    var baseFreq = midiToFreq(ctx.midi + ctx.bend, ctx.a4);
    var strings = [];
    var count = Math.round(p.stringCount);
    for (var i = 0; i < count; i++) {
      var detune = count === 1 ? 0 : (i / (count - 1) * 2 - 1) * p.courseDetune;
      strings.push(new PluckString(sr, baseFreq, p, ctx.seed + i * 17, detune));
    }
    // 共鳴弦：五度與八度上的弱延遲線（示意）
    var sympatheticStrings = [];
    if (p.sympathetic > 0.001) {
      sympatheticStrings.push(new PluckString(sr, baseFreq * 2, p, ctx.seed + 401, 3));
      sympatheticStrings.push(new PluckString(sr, baseFreq * 1.5, p, ctx.seed + 409, -2));
    }
    // 琴身共振：兩個峰值濾波器（音孔 + 面板）
    var bodyFreq1 = 90 + (1 - p.bodySize) * 160;
    var bodyFreq2 = 260 + (1 - p.bodySize) * 520;
    var body1 = new Biquad('peaking', bodyFreq1, 1.2 + p.bodyReso * 5, sr);
    body1.gainDb = p.bodyReso * 9;
    body1.set('peaking', bodyFreq1, 1.2 + p.bodyReso * 5, body1.gainDb);
    var body2 = new Biquad('peaking', bodyFreq2, 1 + p.bodyReso * 4, sr);
    body2.set('peaking', bodyFreq2, 1 + p.bodyReso * 4, p.bodyReso * 6);
    var toneFilter = new Biquad(p.filterType, p.filterCutoff, resoToQ(p.filterReso), sr);
    var dc = new DcBlocker(sr);
    var pickNoise = new NoiseSource(0, ctx.seed + 503);
    var pickEnv = 1;
    var pickDecay = Math.exp(-1 / (0.006 * sr));
    var released = false;
    for (var n = 0; n < ctx.total; n++) {
      if (!released && n >= ctx.gateSample) {
        ampEnv.releaseNote();
        strings.forEach(function (s) { s.mute(); });
        released = true;
      }
      var ampVal = ampEnv.process();
      var mix = 0;
      for (var si = 0; si < strings.length; si++) mix += strings[si].next();
      mix /= Math.sqrt(strings.length);
      if (sympatheticStrings.length > 0) {
        var sym = 0;
        for (var sj = 0; sj < sympatheticStrings.length; sj++) {
          sym += sympatheticStrings[sj].next();
        }
        mix += sym * p.sympathetic * 0.35;
      }
      if (p.pickNoise > 0 && pickEnv > 0.001) {
        mix += pickNoise.next() * pickEnv * p.pickNoise * 0.4;
        pickEnv *= pickDecay;
      }
      var body = body2.process(body1.process(mix));
      var blended = lerp(mix, body, p.bodyMix);
      var filtered = toneFilter.process(blended);
      out[n] = clamp(dc.process(filtered) * ampVal * ctx.velAmp
        * p.masterGain * 1.7, -1.2, 1.2);
    }
    delete p._vel;
    return finalizeBuffer(out, ctx);
  }

  // ---- 噪音質地引擎 ----
  // 慢速隨機遊走調變器（陣風/起伏用）：一極點平滑的白噪音
  function RandomWalk(sampleRate, rateHz, seed) {
    this.sr = sampleRate;
    this.coeff = smoothingCoeff(1 / Math.max(0.01, rateHz), sampleRate);
    this.rng = makeRng(seed);
    this.value = 0;
  }
  RandomWalk.prototype.next = function () {
    var target = this.rng.bipolar();
    this.value += this.coeff * (target - this.value);
    return clamp(this.value * 2.4, -1, 1);
  };
  // 劈啪聲產生器：卜瓦松式隨機脈衝 + 短衰減共振（雨滴/火星）
  function Crackle(sampleRate, ratePerSecond, seed) {
    this.sr = sampleRate;
    this.rate = ratePerSecond;
    this.rng = makeRng(seed);
    this.env = 0;
    this.decay = Math.exp(-1 / (0.004 * sampleRate));
    this.polarity = 1;
    this.resonator = new Biquad('bandpass', 2400, 6, sampleRate);
  }
  Crackle.prototype.next = function () {
    var prob = this.rate / this.sr;
    if (this.rng.next() < prob) {
      this.env = 0.4 + this.rng.next() * 0.6;
      this.polarity = this.rng.chance(0.5) ? 1 : -1;
      var freq = 900 + this.rng.next() * 4200;
      this.resonator.set('bandpass', freq, 4 + this.rng.next() * 8, 0);
    }
    var impulse = this.env * this.polarity;
    this.env *= this.decay;
    return this.resonator.process(impulse) * 2.2;
  };
  function renderNoiseTexture(ctx) {
    var p = ctx.p;
    var sr = ctx.sr;
    var out = new Float32Array(ctx.total);
    var ampEnv = makeAmpEnv(ctx);
    var lfo1 = makeLfo(ctx, 'lfo1', 83);
    // 依質地選噪音顏色與預設行為
    var colorByTexture = [1, 1, 1, 0, 2, 1, 2, 1];
    var source = new NoiseSource(colorByTexture[p.texture], ctx.seed + 601);
    var hissSource = new NoiseSource(0, ctx.seed + 607);
    var rumbleSource = new NoiseSource(2, ctx.seed + 613);
    var mainFilter = new Biquad(p.filterType, p.filterCutoff, resoToQ(p.filterReso), sr);
    var formant = new Biquad('bandpass', p.formantFreq, 1 + p.formantReso * 9, sr);
    var rumbleFilter = new Biquad('lowpass', 140, 0.7, sr);
    var hissFilter = new Biquad('highpass', 5200, 0.7, sr);
    var crackle = new Crackle(sr, p.crackleRate, ctx.seed + 619);
    var gust = new RandomWalk(sr, p.gustRate, ctx.seed + 631);
    var swellWalk = new RandomWalk(sr, p.swellRate * 2, ctx.seed + 641);
    var dc = new DcBlocker(sr);
    var noteFreq = midiToFreq(ctx.midi + ctx.bend, ctx.a4);
    var pitchPhase = 0;
    var released = false;
    var routing = emptyRouting();
    var time = 0;
    var smoothCutoff = p.filterCutoff;
    var cutoffCoeff = smoothingCoeff(0.03, sr);
    for (var n = 0; n < ctx.total; n++) {
      if (!released && n >= ctx.gateSample) {
        ampEnv.releaseNote();
        released = true;
      }
      var ampVal = ampEnv.process();
      lfoRouting(p.lfo1Dest, lfo1.process(), ctx.modWheel, routing);
      // 起伏包絡：質地各自的呼吸/海浪節奏
      var swell = 1;
      if (p.texture === 1) {
        // 海浪：慢速升起、較快退去
        var wavePhase = frac(time * p.swellRate);
        var waveShape = wavePhase < 0.62
          ? Math.pow(wavePhase / 0.62, 1.6)
          : Math.pow(1 - (wavePhase - 0.62) / 0.38, 0.8);
        swell = 1 - p.swellDepth + p.swellDepth * waveShape;
      } else if (p.texture === 2 || p.texture === 7) {
        // 呼吸：正弦式吸吐
        var breath = 0.5 + 0.5 * Math.sin(TAU * p.breathRate * time - Math.PI / 2);
        swell = 1 - p.swellDepth * 0.8 + p.swellDepth * 0.8 * breath;
      } else if (p.texture === 0) {
        swell = 1 + gust.next() * p.gustAmount * 0.75
          + swellWalk.next() * p.swellDepth * 0.3;
      } else {
        swell = 1 + swellWalk.next() * p.swellDepth * 0.45;
      }
      swell = clamp(swell, 0.03, 1.9);
      // 中心頻率漂移：陣風與 LFO 推著濾波器走
      var driftOctaves = routing.cutoffOctaves
        + (p.texture === 0 ? gust.value * p.gustAmount * 0.9 : 0)
        + (p.texture === 1 ? (swell - 0.7) * 0.8 : 0);
      var followCutoff = p.filterCutoff * Math.pow(noteFreq / 261.63, p.filterFollow);
      var targetCutoff = clamp(followCutoff * Math.pow(2, driftOctaves), 30, 17000);
      smoothCutoff = expApproach(smoothCutoff, targetCutoff, cutoffCoeff);
      if ((n & 31) === 0) mainFilter.setFreqQ(smoothCutoff, resoToQ(p.filterReso));
      var raw = source.next();
      var main = mainFilter.process(raw);
      var formantOut = formant.process(raw) * 1.8;
      var mix = lerp(main, formantOut, p.formantMix);
      if (p.rumbleLevel > 0.001) {
        mix += rumbleFilter.process(rumbleSource.next()) * p.rumbleLevel * 1.6;
      }
      if (p.hissLevel > 0.001) {
        var hissGain = p.hissLevel * (p.texture === 3 ? 1.3 : 0.8);
        mix += hissFilter.process(hissSource.next()) * hissGain * 0.6;
      }
      if (p.crackleLevel > 0.001) {
        var crackleGain = p.crackleLevel
          * (p.texture === 4 ? 1.5 : p.texture === 3 ? 1.1 : 0.55);
        mix += crackle.next() * crackleGain;
      }
      if (p.pitchTrackNoise > 0.001) {
        // 氣聲：以音高調變噪音，產生若有似無的音高感
        pitchPhase = wrapPhase(pitchPhase + noteFreq / sr);
        var gateShape = 0.5 + 0.5 * Math.sin(TAU * pitchPhase);
        mix += raw * gateShape * p.pitchTrackNoise * 0.5;
      }
      var tremolo = 1 + routing.amp * 0.6;
      out[n] = clamp(dc.process(mix) * swell * ampVal * ctx.velAmp
        * p.masterGain * clamp(tremolo, 0, 1.6) * 1.9, -1.2, 1.2);
      time += 1 / sr;
      if (released && !ampEnv.isActive() && n > ctx.gateSample + sr * 0.05) break;
    }
    return finalizeBuffer(out, ctx);
  }

  // ---- 模態物理引擎 ----
  // 單一模態：衰減正弦（以複數旋轉遞迴計算，比逐取樣 sin 快）
  function ModalResonator(freq, decaySeconds, sampleRate, gain) {
    this.freq = freq;
    this.gain = gain;
    var omega = TAU * freq / sampleRate;
    this.cosStep = Math.cos(omega);
    this.sinStep = Math.sin(omega);
    this.decayCoeff = Math.exp(-1 / Math.max(0.01, decaySeconds) / sampleRate * 3.2);
    this.re = 1;
    this.im = 0;
    this.excited = 0;
  }
  ModalResonator.prototype.excite = function (amount) {
    this.excited = amount;
    this.re = 1;
    this.im = 0;
  };
  ModalResonator.prototype.next = function () {
    var value = this.im * this.excited * this.gain;
    var nextRe = this.re * this.cosStep - this.im * this.sinStep;
    var nextIm = this.re * this.sinStep + this.im * this.cosStep;
    this.re = nextRe * this.decayCoeff;
    this.im = nextIm * this.decayCoeff;
    return value;
  };
  ModalResonator.prototype.energy = function () {
    return Math.abs(this.excited) * Math.sqrt(this.re * this.re + this.im * this.im);
  };
  function renderModal(ctx) {
    var p = ctx.p;
    var sr = ctx.sr;
    var out = new Float32Array(ctx.total);
    var ampEnv = makeAmpEnv(ctx);
    var material = MODAL_MATERIALS[p.material];
    var modeCount = Math.round(p.modes);
    var ratios = modalRatios(p.material, modeCount, p.inharmonicity);
    var baseFreq = midiToFreq(ctx.midi + ctx.bend, ctx.a4);
    var bright = clamp01(p.strikeHardness
      + (ctx.vel - 0.5) * p.velToBrightness);
    var resonators = [];
    var gainSum = 0;
    for (var i = 0; i < modeCount; i++) {
      var freq = baseFreq * ratios[i];
      if (freq > sr * 0.47) continue;
      var gain = strikeModeGain(i, p.strikePosition, bright);
      // 高模態衰減快（dampingHigh 控制）
      var decay = p.decay * material.decayScale
        / (1 + i * p.dampingHigh * 0.85);
      var resonator = new ModalResonator(freq, decay, sr, gain);
      resonator.excite(1);
      resonators.push(resonator);
      gainSum += gain;
    }
    if (resonators.length === 0) {
      var fallback = new ModalResonator(baseFreq, p.decay, sr, 1);
      fallback.excite(1);
      resonators.push(fallback);
      gainSum = 1;
    }
    var norm = 1.6 / Math.max(1, Math.sqrt(gainSum) * 1.6);
    // 激發器：短噪音/正弦爆發直接混入開頭，給敲擊的「咚」感
    var rng = makeRng(ctx.seed + 701);
    var exciterSamples = Math.max(1, Math.round(p.exciterMs * 0.001 * sr));
    var exciter = excitationBurst(
      p.exciter === 0 ? 1 : p.exciter === 2 ? 2 : p.exciter === 3 ? 3 : 0,
      exciterSamples, bright, rng);
    var body = new Biquad('peaking', p.bodyFreq, 1 + p.bodyReso * 6, sr);
    body.set('peaking', p.bodyFreq, 1 + p.bodyReso * 6, p.bodyReso * 8);
    var toneFilter = new Biquad(p.filterType, p.filterCutoff, resoToQ(p.filterReso), sr);
    var dc = new DcBlocker(sr);
    var released = false;
    var releaseGain = 1;
    var time = 0;
    for (var n = 0; n < ctx.total; n++) {
      if (!released && n >= ctx.gateSample) {
        ampEnv.releaseNote();
        released = true;
      }
      var ampVal = ampEnv.process();
      if (released) {
        // 放開後模態額外阻尼（像用手按住）
        releaseGain *= Math.exp(-1 / (0.09 * sr));
      }
      var mix = 0;
      for (var mi = 0; mi < resonators.length; mi++) {
        mix += resonators[mi].next();
      }
      mix *= norm;
      if (n < exciter.length) {
        mix += exciter[n] * (0.25 + bright * 0.5) * Math.exp(-n / (exciter.length * 0.6));
      }
      // 敲擊音高下墜感：以短暫的振幅/亮度變化近似（示意）
      if (p.pitchDrop > 0 && time < 0.05) {
        mix *= 1 + p.pitchDrop * 0.4 * Math.exp(-time / 0.012);
      }
      var bodyOut = body.process(mix);
      var blended = lerp(mix, bodyOut, p.bodyMix);
      var tremolo = 1;
      if (p.tremoloDepth > 0) {
        tremolo = 1 + Math.sin(TAU * p.tremoloRate * time) * p.tremoloDepth * 0.5;
      }
      var filtered = toneFilter.process(blended);
      out[n] = clamp(dc.process(filtered) * ampVal * releaseGain
        * ctx.velAmp * p.masterGain * tremolo, -1.2, 1.2);
      time += 1 / sr;
    }
    return finalizeBuffer(out, ctx);
  }

  var RENDERERS = {
    subtractive: renderSubtractive,
    fm: renderFm,
    wavetable: renderWavetable,
    additive: renderAdditive,
    pluck: renderPluck,
    noise: renderNoiseTexture,
    modal: renderModal
  };
  function renderNote(engine, params, pitch, velocity, seconds, sampleRate, opts) {
    var renderer = RENDERERS[engine];
    if (!renderer) throw new Error('未知合成引擎：' + engine);
    var ctx = prepareRender(engine, params, pitch, velocity, seconds, sampleRate, opts);
    return renderer(ctx);
  }
  // 立體聲渲染：左右各渲一次（不同種子）再以聲像/展開混合
  function renderNoteStereo(engine, params, pitch, velocity, seconds, sampleRate, opts) {
    var o = opts || {};
    var p = normalizeParams(engine, params);
    var leftOpts = Object.assign({}, o, { seed: (o.seed || 1234) + 1 });
    var rightOpts = Object.assign({}, o, { seed: (o.seed || 1234) + 977 });
    var left = renderNote(engine, p, pitch, velocity, seconds, sampleRate, leftOpts);
    var right = renderNote(engine, p, pitch, velocity, seconds, sampleRate, rightOpts);
    var gains = panGains(p.pan);
    var width = engine === 'noise' ? p.stereoWidth
      : (p.unisonSpread !== undefined ? p.unisonSpread : 0.55);
    var mid = new Float32Array(left.length);
    for (var i = 0; i < left.length; i++) mid[i] = (left[i] + right[i]) / 2;
    var outL = new Float32Array(left.length);
    var outR = new Float32Array(left.length);
    for (var j = 0; j < left.length; j++) {
      var sideL = lerp(mid[j], left[j], width);
      var sideR = lerp(mid[j], right[j], width);
      outL[j] = sideL * gains.left * Math.SQRT2;
      outR[j] = sideR * gains.right * Math.SQRT2;
    }
    return { left: outL, right: outR, sampleRate: sampleRate || DEFAULT_SR };
  }
  // 和弦渲染：多音混合，自動避免削波
  function renderChord(engine, params, pitches, velocity, seconds, sampleRate, opts) {
    var sr = sampleRate || DEFAULT_SR;
    var total = Math.max(1, Math.round(seconds * sr));
    var out = new Float32Array(total);
    var list = pitches || [];
    list.forEach(function (pitch, idx) {
      var noteOpts = Object.assign({}, opts || {}, {
        seed: ((opts && opts.seed) || 1234) + idx * 131
      });
      var buf = renderNote(engine, params, pitch, velocity, seconds, sr, noteOpts);
      for (var i = 0; i < total; i++) out[i] += buf[i];
    });
    var gain = 1 / Math.sqrt(Math.max(1, list.length));
    for (var j = 0; j < total; j++) out[j] = clamp(out[j] * gain, -1, 1);
    return out;
  }
  // 序列渲染：events = [{time, pitch, velocity, duration, engine?, params?}]
  function renderSequence(engine, params, events, seconds, sampleRate, opts) {
    var sr = sampleRate || DEFAULT_SR;
    var total = Math.max(1, Math.round(seconds * sr));
    var out = new Float32Array(total);
    var list = (events || []).slice().sort(function (a, b) { return a.time - b.time; });
    var polyLimit = (opts && opts.polyLimit) || 16;
    var activeEnds = [];
    list.forEach(function (event, idx) {
      var startSample = Math.round(event.time * sr);
      if (startSample >= total) return;
      // 複音上限：超過時最舊的音符在新音開始處淡出（簡化竊取）
      activeEnds = activeEnds.filter(function (end) { return end > startSample; });
      if (activeEnds.length >= polyLimit) {
        var fadeStart = startSample;
        var fadeLen = Math.round(0.01 * sr);
        for (var f = 0; f < fadeLen && fadeStart + f < total; f++) {
          out[fadeStart + f] *= 1 - f / fadeLen;
        }
        activeEnds.shift();
      }
      var duration = numOr(event.duration, 0.5);
      var renderSecs = Math.min(seconds - event.time, duration + 1.2);
      if (renderSecs <= 0) return;
      var buf = renderNote(event.engine || engine, event.params || params,
        event.pitch, numOr(event.velocity, 0.8), renderSecs, sr,
        { gate: duration, seed: 1234 + idx * 37, bend: event.bend || 0 });
      var gain = numOr(event.gain, 1);
      for (var i = 0; i < buf.length && startSample + i < total; i++) {
        out[startSample + i] += buf[i] * gain;
      }
      activeEnds.push(startSample + Math.round(duration * sr));
    });
    for (var j = 0; j < total; j++) out[j] = clamp(out[j], -1, 1);
    return out;
  }
  // 緩衝區工具
  function mixBuffers(buffers, gains) {
    var length = 0;
    buffers.forEach(function (b) { length = Math.max(length, b.length); });
    var out = new Float32Array(length);
    buffers.forEach(function (buf, idx) {
      var gain = gains && isFiniteNumber(gains[idx]) ? gains[idx] : 1;
      for (var i = 0; i < buf.length; i++) out[i] += buf[i] * gain;
    });
    return out;
  }
  function normalizeBuffer(buffer, targetPeak) {
    var peak = 0;
    for (var i = 0; i < buffer.length; i++) {
      if (Math.abs(buffer[i]) > peak) peak = Math.abs(buffer[i]);
    }
    if (peak <= 0) return buffer;
    var gain = numOr(targetPeak, 0.95) / peak;
    var out = new Float32Array(buffer.length);
    for (var j = 0; j < buffer.length; j++) out[j] = buffer[j] * gain;
    return out;
  }
  function fadeBuffer(buffer, fadeInSec, fadeOutSec, sampleRate) {
    var sr = sampleRate || DEFAULT_SR;
    var out = new Float32Array(buffer);
    var fadeIn = Math.min(out.length, Math.round(fadeInSec * sr));
    var fadeOut = Math.min(out.length, Math.round(fadeOutSec * sr));
    for (var i = 0; i < fadeIn; i++) out[i] *= i / Math.max(1, fadeIn);
    for (var j = 0; j < fadeOut; j++) {
      out[out.length - 1 - j] *= j / Math.max(1, fadeOut);
    }
    return out;
  }
  function reverseBuffer(buffer) {
    var out = new Float32Array(buffer.length);
    for (var i = 0; i < buffer.length; i++) out[i] = buffer[buffer.length - 1 - i];
    return out;
  }
  function bufferStats(buffer) {
    var peak = 0;
    var sumSquares = 0;
    var zeroCrossings = 0;
    var dcSum = 0;
    for (var i = 0; i < buffer.length; i++) {
      var v = buffer[i];
      if (Math.abs(v) > peak) peak = Math.abs(v);
      sumSquares += v * v;
      dcSum += v;
      if (i > 0 && ((buffer[i - 1] < 0 && v >= 0) || (buffer[i - 1] >= 0 && v < 0))) {
        zeroCrossings++;
      }
    }
    var rms = buffer.length ? Math.sqrt(sumSquares / buffer.length) : 0;
    return {
      peak: peak, rms: rms,
      crestDb: rms > 0 ? gainToDb(peak / rms) : 0,
      dc: buffer.length ? dcSum / buffer.length : 0,
      zeroCrossings: zeroCrossings,
      length: buffer.length
    };
  }

  // ------------------------------------------------------------------
  // 聲部配置器：複音上限、聲部竊取、單音/連奏、延音踏板、滑音輪
  // 純邏輯（不發聲）：noteOn 回傳聲部物件，呼叫端負責接 WebAudio/DSP。
  // onVoiceStart(voice) / onVoiceEnd(voice, reason) 回呼通知外部。
  // ------------------------------------------------------------------
  var STEAL_POLICIES = ['oldest', 'quietest', 'lowest', 'highest'];
  function VoiceAllocator(options) {
    var o = options || {};
    this.maxVoices = clamp(Math.round(numOr(o.maxVoices, 16)), 1, 128);
    this.mode = o.mode || 'poly'; // poly | mono | legato
    this.stealPolicy = STEAL_POLICIES.indexOf(o.stealPolicy) !== -1
      ? o.stealPolicy : 'oldest';
    this.glide = clamp(numOr(o.glide, 0), 0, 2);
    this.bendRange = clamp(numOr(o.bendRange, 2), 0, 24);
    this.voices = [];
    this.heldNotes = []; // 依按下順序的音高（mono/legato 用）
    this.sustainPedal = false;
    this.sostenutoPedal = false;
    this.pitchBend = 0; // -1..1
    this.modWheel = 0; // 0..1
    this.aftertouch = 0;
    this.voiceCounter = 0;
    this.time = 0;
    this.onVoiceStart = typeof o.onVoiceStart === 'function' ? o.onVoiceStart : null;
    this.onVoiceEnd = typeof o.onVoiceEnd === 'function' ? o.onVoiceEnd : null;
    this.onPitchChange = typeof o.onPitchChange === 'function' ? o.onPitchChange : null;
  }
  VoiceAllocator.prototype.setMode = function (mode) {
    if (['poly', 'mono', 'legato'].indexOf(mode) === -1) return;
    this.mode = mode;
    if (mode !== 'poly') {
      // 切到單音時只留最後一個聲部
      while (this.voices.length > 1) {
        this.endVoice(this.voices[0], 'mode-change');
      }
    }
  };
  VoiceAllocator.prototype.activeVoices = function () {
    return this.voices.filter(function (v) { return v.state !== 'released'; });
  };
  VoiceAllocator.prototype.findVoice = function (pitch) {
    for (var i = 0; i < this.voices.length; i++) {
      if (this.voices[i].pitch === pitch && this.voices[i].state !== 'released') {
        return this.voices[i];
      }
    }
    return null;
  };
  VoiceAllocator.prototype.estimateLevel = function (voice) {
    // 以包絡形狀估計目前音量（竊取 quietest 策略用）
    var age = this.time - voice.startTime;
    var adsr = voice.adsr || { attack: 0.01, decay: 0.3, sustain: 0.7, release: 0.3 };
    var gate = voice.state === 'released' || voice.state === 'sustained'
      ? (voice.releaseTime - voice.startTime) : Infinity;
    return envelopeValueAt(adsr, age, gate) * voice.velocity;
  };
  VoiceAllocator.prototype.pickStealCandidate = function () {
    if (this.voices.length === 0) return null;
    var self = this;
    var sorted = this.voices.slice();
    if (this.stealPolicy === 'quietest') {
      sorted.sort(function (a, b) {
        return self.estimateLevel(a) - self.estimateLevel(b);
      });
    } else if (this.stealPolicy === 'lowest') {
      sorted.sort(function (a, b) { return a.pitch - b.pitch; });
    } else if (this.stealPolicy === 'highest') {
      sorted.sort(function (a, b) { return b.pitch - a.pitch; });
    } else {
      sorted.sort(function (a, b) { return a.startTime - b.startTime; });
    }
    // 優先竊取已釋放/延音中的聲部
    var released = sorted.filter(function (v) { return v.state === 'released'; });
    if (released.length > 0) return released[0];
    var sustained = sorted.filter(function (v) { return v.state === 'sustained'; });
    if (sustained.length > 0) return sustained[0];
    return sorted[0];
  };
  VoiceAllocator.prototype.endVoice = function (voice, reason) {
    var idx = this.voices.indexOf(voice);
    if (idx !== -1) this.voices.splice(idx, 1);
    voice.state = 'ended';
    voice.endReason = reason || 'note-off';
    if (this.onVoiceEnd) this.onVoiceEnd(voice, voice.endReason);
  };
  VoiceAllocator.prototype.createVoice = function (pitch, velocity, opts) {
    var o = opts || {};
    var voice = {
      id: ++this.voiceCounter,
      pitch: pitch,
      velocity: clamp01(numOr(velocity, 0.8)),
      startTime: this.time,
      releaseTime: null,
      state: 'held', // held | sustained | released | ended
      fromPitch: isFiniteNumber(o.fromPitch) ? o.fromPitch : pitch,
      glide: numOr(o.glide, this.glide),
      retrigger: o.retrigger !== false,
      adsr: o.adsr || null,
      engine: o.engine || null,
      params: o.params || null,
      bend: this.pitchBend * this.bendRange,
      modWheel: this.modWheel,
      channel: o.channel || 0,
      userData: o.userData || null
    };
    this.voices.push(voice);
    if (this.onVoiceStart) this.onVoiceStart(voice);
    return voice;
  };
  VoiceAllocator.prototype.noteOn = function (pitch, velocity, opts) {
    var o = opts || {};
    if (this.heldNotes.indexOf(pitch) === -1) this.heldNotes.push(pitch);
    if (this.mode === 'mono' || this.mode === 'legato') {
      var existing = this.voices[0];
      if (existing && existing.state !== 'ended') {
        var legato = this.mode === 'legato' && existing.state === 'held';
        var fromPitch = existing.pitch;
        if (legato) {
          // 連奏：不重觸發包絡，只滑音到新音高
          existing.fromPitch = fromPitch;
          existing.pitch = pitch;
          existing.velocity = clamp01(numOr(velocity, existing.velocity));
          existing.glide = numOr(o.glide, this.glide);
          existing.retrigger = false;
          existing.state = 'held';
          if (this.onPitchChange) this.onPitchChange(existing, fromPitch, pitch);
          return existing;
        }
        this.endVoice(existing, 'mono-retrigger');
        return this.createVoice(pitch, velocity,
          Object.assign({}, o, { fromPitch: fromPitch }));
      }
      return this.createVoice(pitch, velocity, o);
    }
    // poly：同音高重按先結束舊聲部
    var same = this.findVoice(pitch);
    if (same) this.endVoice(same, 'retrigger');
    while (this.voices.length >= this.maxVoices) {
      var victim = this.pickStealCandidate();
      if (!victim) break;
      this.endVoice(victim, 'stolen');
    }
    return this.createVoice(pitch, velocity, o);
  };
  VoiceAllocator.prototype.noteOff = function (pitch) {
    var heldIdx = this.heldNotes.indexOf(pitch);
    if (heldIdx !== -1) this.heldNotes.splice(heldIdx, 1);
    if (this.mode === 'mono' || this.mode === 'legato') {
      var voice = this.voices[0];
      if (!voice) return null;
      if (voice.pitch !== pitch) return null;
      if (this.heldNotes.length > 0) {
        // 還有其他鍵按著：滑回最後按下的音
        var fallback = this.heldNotes[this.heldNotes.length - 1];
        var fromPitch = voice.pitch;
        voice.fromPitch = fromPitch;
        voice.pitch = fallback;
        voice.retrigger = this.mode === 'mono';
        if (this.onPitchChange) this.onPitchChange(voice, fromPitch, fallback);
        return voice;
      }
      if (this.sustainPedal) {
        voice.state = 'sustained';
        voice.releaseTime = this.time;
        return voice;
      }
      voice.state = 'released';
      voice.releaseTime = this.time;
      return voice;
    }
    var target = this.findVoice(pitch);
    if (!target) return null;
    if (this.sustainPedal || (this.sostenutoPedal && target.sostenutoHeld)) {
      target.state = 'sustained';
      target.releaseTime = this.time;
      return target;
    }
    target.state = 'released';
    target.releaseTime = this.time;
    return target;
  };
  VoiceAllocator.prototype.setSustainPedal = function (down) {
    this.sustainPedal = !!down;
    if (!down) {
      var self = this;
      this.voices.slice().forEach(function (voice) {
        if (voice.state === 'sustained'
          && self.heldNotes.indexOf(voice.pitch) === -1) {
          voice.state = 'released';
          voice.releaseTime = self.time;
        }
      });
    }
  };
  VoiceAllocator.prototype.setSostenutoPedal = function (down) {
    this.sostenutoPedal = !!down;
    if (down) {
      this.voices.forEach(function (voice) {
        if (voice.state === 'held') voice.sostenutoHeld = true;
      });
    } else {
      var self = this;
      this.voices.forEach(function (voice) {
        if (voice.sostenutoHeld && voice.state === 'sustained'
          && self.heldNotes.indexOf(voice.pitch) === -1) {
          voice.state = 'released';
          voice.releaseTime = self.time;
        }
        voice.sostenutoHeld = false;
      });
    }
  };
  VoiceAllocator.prototype.setPitchBend = function (value) {
    this.pitchBend = clamp(numOr(value, 0), -1, 1);
    var bendSemis = this.pitchBend * this.bendRange;
    this.voices.forEach(function (voice) { voice.bend = bendSemis; });
    return bendSemis;
  };
  VoiceAllocator.prototype.setModWheel = function (value) {
    this.modWheel = clamp01(numOr(value, 0));
    var mw = this.modWheel;
    this.voices.forEach(function (voice) { voice.modWheel = mw; });
    return this.modWheel;
  };
  VoiceAllocator.prototype.setAftertouch = function (value, pitch) {
    this.aftertouch = clamp01(numOr(value, 0));
    var at = this.aftertouch;
    this.voices.forEach(function (voice) {
      if (pitch === undefined || voice.pitch === pitch) voice.aftertouch = at;
    });
  };
  VoiceAllocator.prototype.allNotesOff = function () {
    this.heldNotes = [];
    var self = this;
    this.voices.forEach(function (voice) {
      if (voice.state === 'held' || voice.state === 'sustained') {
        voice.state = 'released';
        voice.releaseTime = self.time;
      }
    });
  };
  VoiceAllocator.prototype.allSoundOff = function () {
    var self = this;
    this.voices.slice().forEach(function (voice) {
      self.endVoice(voice, 'all-sound-off');
    });
    this.heldNotes = [];
  };
  // 推進時間並回收釋放完畢的聲部（releaseTime + release 長度）
  VoiceAllocator.prototype.advance = function (dtSeconds) {
    this.time += Math.max(0, numOr(dtSeconds, 0));
    var self = this;
    var finished = [];
    this.voices.slice().forEach(function (voice) {
      if (voice.state !== 'released') return;
      var release = voice.adsr ? voice.adsr.release : 0.35;
      if (self.time - voice.releaseTime >= release + 0.05) {
        finished.push(voice);
        self.endVoice(voice, 'release-finished');
      }
    });
    return finished;
  };
  VoiceAllocator.prototype.voiceCount = function () {
    return this.voices.length;
  };
  VoiceAllocator.prototype.heldPitches = function () {
    return this.heldNotes.slice();
  };

  // ------------------------------------------------------------------
  // 分析：FFT / 頻譜 / 音高估計（調音器、波形顯示用）
  // ------------------------------------------------------------------
  function fft(real, imag) {
    var n = real.length;
    if (n === 0 || (n & (n - 1)) !== 0) {
      throw new Error('FFT 長度必須是 2 的冪次');
    }
    // 位元反轉
    var j = 0;
    for (var i = 1; i < n; i++) {
      var bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        var tr = real[i]; real[i] = real[j]; real[j] = tr;
        var ti = imag[i]; imag[i] = imag[j]; imag[j] = ti;
      }
    }
    for (var len = 2; len <= n; len <<= 1) {
      var angle = -TAU / len;
      var wRe = Math.cos(angle);
      var wIm = Math.sin(angle);
      for (var base = 0; base < n; base += len) {
        var curRe = 1;
        var curIm = 0;
        for (var k = 0; k < len / 2; k++) {
          var evenIdx = base + k;
          var oddIdx = base + k + len / 2;
          var oddRe = real[oddIdx] * curRe - imag[oddIdx] * curIm;
          var oddIm = real[oddIdx] * curIm + imag[oddIdx] * curRe;
          real[oddIdx] = real[evenIdx] - oddRe;
          imag[oddIdx] = imag[evenIdx] - oddIm;
          real[evenIdx] += oddRe;
          imag[evenIdx] += oddIm;
          var nextRe = curRe * wRe - curIm * wIm;
          curIm = curRe * wIm + curIm * wRe;
          curRe = nextRe;
        }
      }
    }
  }
  function magnitudeSpectrum(buffer, fftSize) {
    var size = fftSize || 2048;
    var real = new Float64Array(size);
    var imag = new Float64Array(size);
    var count = Math.min(buffer.length, size);
    for (var i = 0; i < count; i++) {
      // Hann 窗
      var window = 0.5 - 0.5 * Math.cos(TAU * i / Math.max(1, count - 1));
      real[i] = buffer[i] * window;
    }
    fft(real, imag);
    var magnitudes = new Float32Array(size / 2);
    for (var k = 0; k < size / 2; k++) {
      magnitudes[k] = Math.sqrt(real[k] * real[k] + imag[k] * imag[k]) / size;
    }
    return magnitudes;
  }
  function spectralCentroid(buffer, sampleRate) {
    var mags = magnitudeSpectrum(buffer, 2048);
    var weighted = 0;
    var total = 0;
    for (var k = 0; k < mags.length; k++) {
      var freq = k * sampleRate / 2048;
      weighted += freq * mags[k];
      total += mags[k];
    }
    return total > 0 ? weighted / total : 0;
  }
  function spectralPeaks(buffer, sampleRate, maxPeaks) {
    var mags = magnitudeSpectrum(buffer, 4096);
    var peaks = [];
    for (var k = 2; k < mags.length - 2; k++) {
      if (mags[k] > mags[k - 1] && mags[k] > mags[k + 1]
        && mags[k] > mags[k - 2] && mags[k] > mags[k + 2]) {
        peaks.push({ freq: k * sampleRate / 4096, magnitude: mags[k] });
      }
    }
    peaks.sort(function (a, b) { return b.magnitude - a.magnitude; });
    return peaks.slice(0, maxPeaks || 12)
      .sort(function (a, b) { return a.freq - b.freq; });
  }
  // 自相關音高估計（回傳 Hz，找不到回傳 0）
  function estimatePitch(buffer, sampleRate, minFreq, maxFreq) {
    var sr = sampleRate || DEFAULT_SR;
    var minPeriod = Math.floor(sr / (maxFreq || 1200));
    var maxPeriod = Math.ceil(sr / (minFreq || 50));
    var size = Math.min(buffer.length, maxPeriod * 3);
    if (size < maxPeriod + 1) return 0;
    var bestLag = -1;
    var bestCorr = 0;
    var energy = 0;
    for (var i = 0; i < size; i++) energy += buffer[i] * buffer[i];
    if (energy <= 1e-9) return 0;
    for (var lag = minPeriod; lag <= maxPeriod; lag++) {
      var corr = 0;
      var count = size - lag;
      for (var s = 0; s < count; s++) corr += buffer[s] * buffer[s + lag];
      corr /= count;
      if (corr > bestCorr) {
        bestCorr = corr;
        bestLag = lag;
      }
    }
    if (bestLag <= 0) return 0;
    // 拋物線插值細化
    function corrAt(lag) {
      var sum = 0;
      var count = size - lag;
      for (var s = 0; s < count; s++) sum += buffer[s] * buffer[s + lag];
      return sum / count;
    }
    var alpha = corrAt(bestLag - 1);
    var beta = corrAt(bestLag);
    var gamma = corrAt(bestLag + 1);
    var shift = 0.5 * (alpha - gamma) / (alpha - 2 * beta + gamma || 1);
    return sr / (bestLag + shift);
  }
  function zeroCrossingRate(buffer, sampleRate) {
    var crossings = 0;
    for (var i = 1; i < buffer.length; i++) {
      if ((buffer[i - 1] < 0 && buffer[i] >= 0)
        || (buffer[i - 1] >= 0 && buffer[i] < 0)) crossings++;
    }
    var seconds = buffer.length / (sampleRate || DEFAULT_SR);
    return seconds > 0 ? crossings / seconds : 0;
  }

  // ------------------------------------------------------------------
  // WebAudio 聲部：createVoice(ctx, destination, engine, params,
  //   pitch, velocity, when, opts)
  // 只在呼叫時使用傳入的 AudioContext；載入時完全不碰。
  // 回傳 { output, noteOff(when), stop(when), setPitchBend(semi),
  //        setModWheel(v), setParam(key, value), pitch, engine }
  // ------------------------------------------------------------------
  var WA_OSC_TYPES = ['sawtooth', 'square', 'triangle', 'sine', 'square'];
  function waGain(ctx, value) {
    var node = ctx.createGain();
    node.gain.value = value;
    return node;
  }
  function waFilter(ctx, typeIndex, freq, reso) {
    var node = ctx.createBiquadFilter();
    node.type = FILTER_TYPE_KEYS[clamp(Math.round(typeIndex), 0, 3)];
    node.frequency.value = clamp(freq, 20, 19000);
    node.Q.value = resoToQ(reso);
    return node;
  }
  function waPan(ctx, pan) {
    if (typeof ctx.createStereoPanner === 'function') {
      var node = ctx.createStereoPanner();
      node.pan.value = clamp(pan, -1, 1);
      return node;
    }
    return waGain(ctx, 1);
  }
  // 把 ADSR 排程到 AudioParam（attack 線性、decay/release 指數）
  function scheduleAdsr(param, adsr, peak, when) {
    var attack = Math.max(0.001, adsr.attack);
    var decay = Math.max(0.005, adsr.decay);
    var sustainLevel = Math.max(0.0001, peak * clamp01(adsr.sustain));
    param.cancelScheduledValues(when);
    param.setValueAtTime(0.0001, when);
    param.linearRampToValueAtTime(Math.max(0.0001, peak), when + attack);
    param.exponentialRampToValueAtTime(sustainLevel, when + attack + decay);
    return when + attack + decay;
  }
  function scheduleRelease(param, releaseSeconds, when) {
    var release = Math.max(0.01, releaseSeconds);
    var current = Math.max(0.0001, param.value);
    param.cancelScheduledValues(when);
    param.setValueAtTime(current, when);
    param.exponentialRampToValueAtTime(0.0001, when + release);
    param.setValueAtTime(0, when + release + 0.02);
    return when + release + 0.05;
  }
  function adsrOf(p, prefix) {
    return {
      attack: p[prefix + 'Attack'], decay: p[prefix + 'Decay'],
      sustain: p[prefix + 'Sustain'], release: p[prefix + 'Release']
    };
  }
  // 脈衝波 PeriodicWave（依 pulseWidth 計算傅立葉係數）
  function pulseWave(ctx, pulseWidth) {
    var harmonics = 48;
    var real = new Float32Array(harmonics + 1);
    var imag = new Float32Array(harmonics + 1);
    var pw = clamp(pulseWidth, 0.03, 0.97);
    for (var n = 1; n <= harmonics; n++) {
      // 方波/脈衝波的傅立葉級數
      imag[n] = (2 / (n * Math.PI)) * Math.sin(n * Math.PI * pw) * 2;
      real[n] = (2 / (n * Math.PI)) * (1 - Math.cos(n * Math.PI * pw)) * 0.5;
    }
    return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
  }
  function waOscillator(ctx, waveIndex, freq, pulseWidth) {
    var osc = ctx.createOscillator();
    if (waveIndex === 4) {
      osc.setPeriodicWave(pulseWave(ctx, pulseWidth || 0.5));
    } else {
      osc.type = WA_OSC_TYPES[clamp(Math.round(waveIndex), 0, 4)];
    }
    osc.frequency.value = clamp(freq, 1, 20000);
    return osc;
  }
  var noiseBufferCache = {};
  function waNoiseBuffer(ctx, color, seconds) {
    var key = color + ':' + ctx.sampleRate;
    if (noiseBufferCache[key]) return noiseBufferCache[key];
    var length = Math.round((seconds || 2) * ctx.sampleRate);
    var buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    var data = buffer.getChannelData(0);
    var src = new NoiseSource(color, 987654);
    for (var i = 0; i < length; i++) data[i] = src.next() * 0.8;
    noiseBufferCache[key] = buffer;
    return buffer;
  }
  function waNoiseSource(ctx, color) {
    var source = ctx.createBufferSource();
    source.buffer = waNoiseBuffer(ctx, color, 2);
    source.loop = true;
    return source;
  }
  // LFO 節點組：osc -> depthGain -> 目標參數（呼叫端決定縮放）
  function waLfo(ctx, rate, waveIndex, when) {
    var osc = ctx.createOscillator();
    var types = ['sine', 'triangle', 'sawtooth', 'sawtooth', 'square', 'sine', 'sine'];
    osc.type = types[clamp(Math.round(waveIndex), 0, 6)];
    osc.frequency.value = clamp(rate, 0.01, 60);
    var depth = waGain(ctx, 0);
    osc.connect(depth);
    osc.start(when);
    return { osc: osc, depth: depth };
  }
  function routeWaLfo(ctx, lfoSpec, targets, when) {
    // targets: { pitch: [osc...], filter: node, amp: gainNode, pan: node }
    var lfo = waLfo(ctx, lfoSpec.rate, lfoSpec.wave, when);
    var depthValue = 0;
    if (lfoSpec.dest === 0 && targets.pitch) {
      depthValue = lfoSpec.depth * 55; // 音分
      lfo.depth.gain.value = depthValue;
      targets.pitch.forEach(function (osc) { lfo.depth.connect(osc.detune); });
    } else if (lfoSpec.dest === 1 && targets.filter) {
      depthValue = lfoSpec.depth * targets.filter.frequency.value * 0.9;
      lfo.depth.gain.value = depthValue;
      lfo.depth.connect(targets.filter.frequency);
    } else if (lfoSpec.dest === 2 && targets.amp) {
      depthValue = lfoSpec.depth * 0.45;
      lfo.depth.gain.value = depthValue;
      lfo.depth.connect(targets.amp.gain);
    } else if (lfoSpec.dest === 3 && targets.pan && targets.pan.pan) {
      depthValue = lfoSpec.depth * 0.85;
      lfo.depth.gain.value = depthValue;
      lfo.depth.connect(targets.pan.pan);
    } else if (lfoSpec.dest === 5 && targets.wtCrossfade) {
      depthValue = lfoSpec.depth * 0.5;
      lfo.depth.gain.value = depthValue;
      lfo.depth.connect(targets.wtCrossfade.gain);
    }
    if (lfoSpec.delay > 0 && depthValue !== 0) {
      lfo.depth.gain.setValueAtTime(0, when);
      lfo.depth.gain.linearRampToValueAtTime(depthValue, when + lfoSpec.delay + 0.15);
    }
    return lfo;
  }
  function lfoSpecOf(p, prefix) {
    return {
      rate: p[prefix + 'Rate'], depth: p[prefix + 'Depth'],
      wave: p[prefix + 'Wave'], dest: p[prefix + 'Dest'],
      delay: p[prefix + 'Delay']
    };
  }
  // 通用聲部外殼：output gain + pan + 停止管理
  function makeVoiceShell(ctx, destination, p, pitch, engine) {
    var output = waGain(ctx, 1);
    var panNode = waPan(ctx, p.pan);
    output.connect(panNode);
    panNode.connect(destination);
    var sources = [];
    var stopped = false;
    return {
      output: output, panNode: panNode, pitch: pitch, engine: engine,
      sources: sources,
      track: function (source) { sources.push(source); return source; },
      stopSources: function (when) {
        if (stopped) return;
        stopped = true;
        sources.forEach(function (source) {
          try { source.stop(when); } catch (e) { /* 已停止 */ }
        });
        setTimeout(function () {
          try { output.disconnect(); } catch (e) { /* 忽略 */ }
          try { panNode.disconnect(); } catch (e) { /* 忽略 */ }
        }, Math.max(0, (when - ctx.currentTime) * 1000 + 250));
      }
    };
  }
  function finishVoice(shell, ampGain, p, bendTargets, extra) {
    var voice = {
      output: shell.output,
      pitch: shell.pitch,
      engine: shell.engine,
      noteOff: function (when) {
        var t = isFiniteNumber(when) ? when : shell.ctx.currentTime;
        var end = scheduleRelease(ampGain.gain, p.ampRelease, t);
        shell.stopSources(end);
        return end;
      },
      stop: function (when) {
        var t = isFiniteNumber(when) ? when : shell.ctx.currentTime;
        ampGain.gain.cancelScheduledValues(t);
        ampGain.gain.setTargetAtTime(0, t, 0.008);
        shell.stopSources(t + 0.06);
      },
      setPitchBend: function (semitones) {
        bendTargets.forEach(function (target) {
          var base = target.baseFreq;
          target.node.frequency.setTargetAtTime(
            base * semitonesToRatio(semitones), shell.ctx.currentTime, 0.015);
        });
      },
      setModWheel: function (value) {
        if (extra && extra.onModWheel) extra.onModWheel(clamp01(value));
      },
      setParam: function (key, value) {
        if (extra && extra.onParam) extra.onParam(key, value);
      }
    };
    return voice;
  }

  function createSubtractiveVoice(ctx, destination, p, pitch, velocity, when, opts) {
    var shell = makeVoiceShell(ctx, destination, p, pitch, 'subtractive');
    shell.ctx = ctx;
    var velAmp = lerp(1, velocityCurve(velocity, p.velCurve), p.velToAmp);
    var ampGain = waGain(ctx, 0);
    ampGain.connect(shell.output);
    var cutoff = computeCutoff(p, pitch, 0, velocity, 0);
    var filter = waFilter(ctx, p.filterType, cutoff, p.filterReso);
    filter.connect(ampGain);
    var mixGain = waGain(ctx, 0.55);
    mixGain.connect(filter);
    var baseFreq = midiToFreq(pitch, opts.a4);
    var fromFreq = midiToFreq(numOr(opts.fromPitch, pitch), opts.a4);
    var bendTargets = [];
    var pitchTargets = [];
    var unisonVoices = unisonSpread(p.unison, p.unisonDetune, p.unisonSpread);
    var oscDefs = [
      { wave: p.osc1Wave, octave: p.osc1Octave, semi: p.osc1Semi, fine: p.osc1Fine, level: p.osc1Level, pw: p.osc1Pw },
      { wave: p.osc2Wave, octave: p.osc2Octave, semi: p.osc2Semi, fine: p.osc2Fine, level: p.osc2Level, pw: p.osc2Pw },
      { wave: p.osc3Wave, octave: p.osc3Octave, semi: p.osc3Semi, fine: p.osc3Fine, level: p.osc3Level, pw: p.osc3Pw }
    ];
    unisonVoices.forEach(function (uv) {
      var voiceGain = waGain(ctx, uv.gain);
      var voicePan = waPan(ctx, uv.pan);
      voiceGain.connect(voicePan);
      voicePan.connect(mixGain);
      oscDefs.forEach(function (def) {
        if (def.level <= 0.0005) return;
        var ratio = semitonesToRatio(def.octave * 12 + def.semi);
        var osc = waOscillator(ctx, def.wave, fromFreq * ratio, def.pw);
        osc.detune.value = def.fine + uv.detuneCents;
        if (p.glide > 0.005 && fromFreq !== baseFreq) {
          osc.frequency.setValueAtTime(fromFreq * ratio, when);
          osc.frequency.exponentialRampToValueAtTime(
            baseFreq * ratio, when + p.glide);
        } else {
          osc.frequency.value = baseFreq * ratio;
        }
        var levelGain = waGain(ctx, def.level);
        osc.connect(levelGain);
        levelGain.connect(voiceGain);
        osc.start(when);
        shell.track(osc);
        pitchTargets.push(osc);
        bendTargets.push({ node: osc, baseFreq: baseFreq * ratio });
      });
      if (p.subLevel > 0.0005) {
        var subRatio = semitonesToRatio(p.subOctave * 12);
        var sub = waOscillator(ctx, p.subWave === 0 ? 3 : p.subWave === 1 ? 1 : 2,
          baseFreq * subRatio, 0.5);
        sub.detune.value = uv.detuneCents;
        var subGain = waGain(ctx, p.subLevel);
        sub.connect(subGain);
        subGain.connect(voiceGain);
        sub.start(when);
        shell.track(sub);
        pitchTargets.push(sub);
        bendTargets.push({ node: sub, baseFreq: baseFreq * subRatio });
      }
      if (p.noiseLevel > 0.0005) {
        var noise = waNoiseSource(ctx, p.noiseColor);
        var noiseGain = waGain(ctx, p.noiseLevel * 0.7);
        noise.connect(noiseGain);
        noiseGain.connect(voiceGain);
        noise.start(when);
        shell.track(noise);
      }
    });
    // 濾波器包絡：截止頻率以八度掃描
    var filtAdsr = adsrOf(p, 'filt');
    var envPeakCutoff = clamp(cutoff * Math.pow(2, p.filterEnvAmt * 4), 20, 19000);
    var envSustainCutoff = clamp(
      cutoff * Math.pow(2, p.filterEnvAmt * filtAdsr.sustain * 4), 20, 19000);
    filter.frequency.cancelScheduledValues(when);
    filter.frequency.setValueAtTime(cutoff, when);
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(21, envPeakCutoff), when + Math.max(0.002, filtAdsr.attack));
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(21, envSustainCutoff),
      when + filtAdsr.attack + Math.max(0.01, filtAdsr.decay));
    scheduleAdsr(ampGain.gain, adsrOf(p, 'amp'), velAmp * p.masterGain, when);
    var lfoTargets = { pitch: pitchTargets, filter: filter, amp: ampGain, pan: shell.panNode };
    var lfo1 = routeWaLfo(ctx, lfoSpecOf(p, 'lfo1'), lfoTargets, when);
    var lfo2 = routeWaLfo(ctx, lfoSpecOf(p, 'lfo2'), lfoTargets, when);
    shell.track(lfo1.osc);
    shell.track(lfo2.osc);
    return finishVoice(shell, ampGain, p, bendTargets, {
      onParam: function (key, value) {
        var t = ctx.currentTime;
        if (key === 'filterCutoff') {
          filter.frequency.setTargetAtTime(clamp(value, 20, 19000), t, 0.02);
        } else if (key === 'filterReso') {
          filter.Q.setTargetAtTime(resoToQ(value), t, 0.02);
        } else if (key === 'masterGain') {
          ampGain.gain.setTargetAtTime(value * velAmp, t, 0.02);
        } else if (key === 'pan' && shell.panNode.pan) {
          shell.panNode.pan.setTargetAtTime(clamp(value, -1, 1), t, 0.02);
        }
      },
      onModWheel: function (value) {
        // 調變輪加深 LFO1
        var spec = lfoSpecOf(p, 'lfo1');
        var scale = 0.35 + value * 1.3;
        if (spec.dest === 0) lfo1.depth.gain.setTargetAtTime(spec.depth * 55 * scale, ctx.currentTime, 0.03);
      }
    });
  }

  function createFmVoice(ctx, destination, p, pitch, velocity, when, opts) {
    var shell = makeVoiceShell(ctx, destination, p, pitch, 'fm');
    shell.ctx = ctx;
    var velAmp = lerp(1, velocityCurve(velocity, p.velCurve), p.velToAmp);
    var ampGain = waGain(ctx, 0);
    ampGain.connect(shell.output);
    var filter = waFilter(ctx, p.filterType, p.filterCutoff, p.filterReso);
    filter.connect(ampGain);
    var algo = fmAlgorithm(p.algorithm);
    var carrierWeights = fmCarrierWeights(algo);
    var baseFreq = midiToFreq(pitch, opts.a4);
    var bendTargets = [];
    var pitchTargets = [];
    var opNodes = [];
    for (var i = 0; i < 4; i++) {
      var n = i + 1;
      var freq = baseFreq * p['op' + n + 'Ratio'];
      var osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = clamp(freq, 1, 20000);
      osc.detune.value = p['op' + n + 'Detune'];
      var isCarrier = carrierWeights[i] > 0;
      // 載波輸出是音量；調變器輸出是頻率偏移（Hz）
      var outGain = waGain(ctx, 0);
      osc.connect(outGain);
      var envPeak;
      if (isCarrier) {
        envPeak = p['op' + n + 'Level'] * carrierWeights[i];
        outGain.connect(filter);
      } else {
        envPeak = p['op' + n + 'Level'] * freq * 2.6 * p.brightness;
      }
      var velFactor = lerp(1, velocity, p['op' + n + 'Vel']);
      scheduleAdsr(outGain.gain, {
        attack: p['op' + n + 'Attack'], decay: p['op' + n + 'Decay'],
        sustain: p['op' + n + 'Sustain'], release: p['op' + n + 'Release']
      }, Math.max(0.0001, envPeak * velFactor), when);
      osc.start(when);
      shell.track(osc);
      pitchTargets.push(osc);
      bendTargets.push({ node: osc, baseFreq: freq });
      opNodes.push({ osc: osc, outGain: outGain, freq: freq });
    }
    algo.routes.forEach(function (route) {
      opNodes[route[0]].outGain.connect(opNodes[route[1]].osc.frequency);
    });
    if (p.feedback > 0.001) {
      var fbOp = opNodes[algo.feedbackOp];
      var fbGain = waGain(ctx, p.feedback * 1.8);
      var fbDelay = ctx.createDelay(0.01);
      fbDelay.delayTime.value = 1 / ctx.sampleRate;
      fbOp.outGain.connect(fbGain);
      fbGain.connect(fbDelay);
      fbDelay.connect(fbOp.osc.frequency);
    }
    scheduleAdsr(ampGain.gain, adsrOf(p, 'amp'), velAmp * p.masterGain, when);
    var lfo1 = routeWaLfo(ctx, lfoSpecOf(p, 'lfo1'),
      { pitch: pitchTargets, filter: filter, amp: ampGain, pan: shell.panNode }, when);
    shell.track(lfo1.osc);
    return finishVoice(shell, ampGain, p, bendTargets, {
      onParam: function (key, value) {
        if (key === 'filterCutoff') {
          filter.frequency.setTargetAtTime(clamp(value, 20, 19000), ctx.currentTime, 0.02);
        }
      }
    });
  }

  // 波表幀 → AudioBuffer（循環播放，playbackRate 決定音高）
  function waWavetableBuffer(ctx, frame) {
    var buffer = ctx.createBuffer(1, frame.length, ctx.sampleRate);
    buffer.getChannelData(0).set(frame);
    return buffer;
  }
  function createWavetableVoice(ctx, destination, p, pitch, velocity, when, opts) {
    var shell = makeVoiceShell(ctx, destination, p, pitch, 'wavetable');
    shell.ctx = ctx;
    var velAmp = lerp(1, velocityCurve(velocity, p.velCurve), p.velToAmp);
    var ampGain = waGain(ctx, 0);
    ampGain.connect(shell.output);
    var filter = waFilter(ctx, p.filterType,
      computeCutoff(p, pitch, 0, velocity, 0), p.filterReso);
    filter.connect(ampGain);
    var mixGain = waGain(ctx, 0.7);
    mixGain.connect(filter);
    var frames = generateWavetable(p.table);
    var baseFreq = midiToFreq(pitch, opts.a4);
    var bendTargets = [];
    var unisonVoices = unisonSpread(p.unison, p.unisonDetune, p.unisonSpread);
    var crossfadeGains = [];
    unisonVoices.forEach(function (uv) {
      var voiceGain = waGain(ctx, uv.gain);
      var voicePan = waPan(ctx, uv.pan);
      voiceGain.connect(voicePan);
      voicePan.connect(mixGain);
      // 位置 morph：相鄰兩幀交叉淡化
      var pos = clamp01(p.position + p.posEnvAmt * 0.6) * (frames.length - 1);
      var frameA = Math.floor(pos);
      var frameB = Math.min(frames.length - 1, frameA + 1);
      var mixAmt = pos - frameA;
      var cross = equalPowerCrossfade(mixAmt);
      [[frameA, cross.a], [frameB, cross.b]].forEach(function (pair) {
        if (pair[1] <= 0.001) return;
        var source = ctx.createBufferSource();
        source.buffer = waWavetableBuffer(ctx, frames[pair[0]]);
        source.loop = true;
        // 一幀 2048 取樣循環一次 = 一個週期
        source.playbackRate.value = baseFreq * WT_SIZE / ctx.sampleRate
          * centsToRatio(uv.detuneCents);
        var frameGain = waGain(ctx, pair[1]);
        source.connect(frameGain);
        frameGain.connect(voiceGain);
        source.start(when, uv.phaseOffset * WT_SIZE / ctx.sampleRate);
        shell.track(source);
        crossfadeGains.push(frameGain);
        bendTargets.push({
          node: { frequency: source.playbackRate },
          baseFreq: baseFreq * WT_SIZE / ctx.sampleRate * centsToRatio(uv.detuneCents)
        });
      });
      if (p.subLevel > 0.0005) {
        var sub = waOscillator(ctx, 3, baseFreq / 2, 0.5);
        var subGain = waGain(ctx, p.subLevel);
        sub.connect(subGain);
        subGain.connect(voiceGain);
        sub.start(when);
        shell.track(sub);
        bendTargets.push({ node: sub, baseFreq: baseFreq / 2 });
      }
      if (p.noiseLevel > 0.0005) {
        var noise = waNoiseSource(ctx, 0);
        var noiseGain = waGain(ctx, p.noiseLevel * 0.6);
        noise.connect(noiseGain);
        noiseGain.connect(voiceGain);
        noise.start(when);
        shell.track(noise);
      }
    });
    scheduleAdsr(ampGain.gain, adsrOf(p, 'amp'), velAmp * p.masterGain, when);
    var lfo1 = routeWaLfo(ctx, lfoSpecOf(p, 'lfo1'),
      { pitch: [], filter: filter, amp: ampGain, pan: shell.panNode }, when);
    shell.track(lfo1.osc);
    return finishVoice(shell, ampGain, p, bendTargets, {
      onParam: function (key, value) {
        if (key === 'filterCutoff') {
          filter.frequency.setTargetAtTime(clamp(value, 20, 19000), ctx.currentTime, 0.02);
        } else if (key === 'filterReso') {
          filter.Q.setTargetAtTime(resoToQ(value), ctx.currentTime, 0.02);
        }
      }
    });
  }

  function createAdditiveVoice(ctx, destination, p, pitch, velocity, when, opts) {
    var shell = makeVoiceShell(ctx, destination, p, pitch, 'additive');
    shell.ctx = ctx;
    var velAmp = lerp(1, velocityCurve(velocity, p.velCurve), p.velToAmp);
    var ampGain = waGain(ctx, 0);
    ampGain.connect(shell.output);
    var filter = waFilter(ctx, p.filterType, p.filterCutoff, p.filterReso);
    filter.connect(ampGain);
    var partials = p.mode === 1 ? drawbarPartials(p) : harmonicPartials(p, 4242);
    if (partials.length === 0) partials = [{ ratio: 1, amp: 0.8, phase: 0 }];
    var ampSum = 0;
    partials.forEach(function (pt) { ampSum += pt.amp; });
    var norm = 0.85 / Math.max(1, Math.sqrt(ampSum));
    var baseFreq = midiToFreq(pitch, opts.a4);
    var bendTargets = [];
    var pitchTargets = [];
    partials.forEach(function (pt) {
      var stretch = Math.sqrt(1 + p.inharmonicity * pt.ratio * pt.ratio);
      var freq = baseFreq * pt.ratio * stretch;
      if (freq > ctx.sampleRate * 0.48) return;
      var osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      var gain = waGain(ctx, pt.amp * norm);
      // 高次諧波衰減較快：以 gain 排程近似
      if (p.mode === 0 && p.harmonicDecay > 0 && pt.ratio > 1) {
        var tau = 2.2 / (1 + (pt.ratio - 1) * p.harmonicDecay * 2.4);
        gain.gain.setValueAtTime(pt.amp * norm, when);
        gain.gain.setTargetAtTime(
          pt.amp * norm * Math.max(0.05, p.ampSustain), when, tau / 3);
      }
      osc.connect(gain);
      gain.connect(filter);
      osc.start(when);
      shell.track(osc);
      pitchTargets.push(osc);
      bendTargets.push({ node: osc, baseFreq: freq });
      if (p.chorusLevel > 0.0005) {
        var chorusOsc = ctx.createOscillator();
        chorusOsc.type = 'sine';
        chorusOsc.frequency.value = freq;
        chorusOsc.detune.value = p.chorusDetune;
        var chorusGain = waGain(ctx, pt.amp * norm * p.chorusLevel);
        chorusOsc.connect(chorusGain);
        chorusGain.connect(filter);
        chorusOsc.start(when);
        shell.track(chorusOsc);
        pitchTargets.push(chorusOsc);
        bendTargets.push({ node: chorusOsc, baseFreq: freq });
      }
    });
    if (p.mode === 1 && p.organClick > 0) {
      var click = waNoiseSource(ctx, 0);
      var clickGain = waGain(ctx, p.organClick * 0.22);
      clickGain.gain.setValueAtTime(p.organClick * 0.22, when);
      clickGain.gain.exponentialRampToValueAtTime(0.0001, when + 0.03);
      click.connect(clickGain);
      clickGain.connect(filter);
      click.start(when);
      click.stop(when + 0.05);
    }
    if (p.mode === 1 && p.rotaryDepth > 0) {
      var rotary = waLfo(ctx, p.rotaryRate, 0, when);
      rotary.depth.gain.value = p.rotaryDepth * 0.3;
      rotary.depth.connect(ampGain.gain);
      shell.track(rotary.osc);
    }
    scheduleAdsr(ampGain.gain, adsrOf(p, 'amp'), velAmp * p.masterGain, when);
    var lfo1 = routeWaLfo(ctx, lfoSpecOf(p, 'lfo1'),
      { pitch: pitchTargets, filter: filter, amp: ampGain, pan: shell.panNode }, when);
    shell.track(lfo1.osc);
    return finishVoice(shell, ampGain, p, bendTargets, {
      onParam: function (key, value) {
        if (key === 'filterCutoff') {
          filter.frequency.setTargetAtTime(clamp(value, 20, 19000), ctx.currentTime, 0.02);
        }
      }
    });
  }

  // 撥弦/模態/噪音質地：先以純 DSP 渲染成 buffer 再播放，
  // 確保即時與離線音色一致。duration 決定預渲染長度。
  function createBufferVoice(ctx, destination, engine, p, pitch, velocity, when, opts) {
    var shell = makeVoiceShell(ctx, destination, p, pitch, engine);
    shell.ctx = ctx;
    var duration = clamp(numOr(opts.duration, engine === 'noise' ? 6 : 4), 0.2, 30);
    var gate = numOr(opts.gate, duration * 0.85);
    var rendered = renderNote(engine, p, pitch, velocity, duration,
      ctx.sampleRate, { gate: gate, seed: opts.seed, bend: opts.bend || 0, a4: opts.a4 });
    var buffer = ctx.createBuffer(1, rendered.length, ctx.sampleRate);
    buffer.getChannelData(0).set(rendered);
    var source = ctx.createBufferSource();
    source.buffer = buffer;
    if (engine === 'noise') {
      source.loop = true;
      source.loopStart = duration * 0.25;
      source.loopEnd = duration * 0.9;
    }
    var ampGain = waGain(ctx, 1);
    source.connect(ampGain);
    ampGain.connect(shell.output);
    source.start(when);
    shell.track(source);
    var bendTargets = [{
      node: { frequency: source.playbackRate }, baseFreq: 1
    }];
    var voice = finishVoice(shell, ampGain, p, bendTargets, null);
    var originalNoteOff = voice.noteOff;
    voice.noteOff = function (noteOffWhen) {
      var t = isFiniteNumber(noteOffWhen) ? noteOffWhen : ctx.currentTime;
      // buffer 已含包絡；noteOff 只做釋放淡出（噪音循環需要，撥弦自然衰減）
      if (engine === 'noise') return originalNoteOff(t);
      var end = scheduleRelease(ampGain.gain,
        Math.max(0.08, p.ampRelease), t);
      shell.stopSources(end);
      return end;
    };
    voice.buffer = buffer;
    return voice;
  }

  var WA_VOICE_BUILDERS = {
    subtractive: createSubtractiveVoice,
    fm: createFmVoice,
    wavetable: createWavetableVoice,
    additive: createAdditiveVoice,
    pluck: function (ctx, dest, p, pitch, vel, when, opts) {
      return createBufferVoice(ctx, dest, 'pluck', p, pitch, vel, when, opts);
    },
    noise: function (ctx, dest, p, pitch, vel, when, opts) {
      return createBufferVoice(ctx, dest, 'noise', p, pitch, vel, when, opts);
    },
    modal: function (ctx, dest, p, pitch, vel, when, opts) {
      return createBufferVoice(ctx, dest, 'modal', p, pitch, vel, when, opts);
    }
  };
  function createVoice(ctx, destination, engine, params, pitch, velocity, when, opts) {
    if (!ctx || typeof ctx.createGain !== 'function') {
      throw new Error('createVoice 需要有效的 AudioContext');
    }
    if (!destination) throw new Error('createVoice 需要 destination 節點');
    var builder = WA_VOICE_BUILDERS[engine];
    if (!builder) throw new Error('未知合成引擎：' + engine);
    var p = normalizeParams(engine, params);
    var startWhen = isFiniteNumber(when) ? when : ctx.currentTime;
    return builder(ctx, destination, p, clamp(numOr(pitch, 60), 0, 127),
      clamp01(numOr(velocity, 0.8)), startWhen, opts || {});
  }
  // 即時合成器外殼：把 VoiceAllocator 與 createVoice 接起來，
  // 給 DAW 軌道/鍵盤直接用。ctx 與 destination 由呼叫端提供。
  function LiveSynth(ctx, destination, engine, params, options) {
    var o = options || {};
    this.ctx = ctx;
    this.destination = destination;
    this.engine = engine || 'subtractive';
    this.params = normalizeParams(this.engine, params);
    this.liveVoices = {}; // voiceId -> waVoice
    var self = this;
    this.allocator = new VoiceAllocator({
      maxVoices: o.maxVoices || 16,
      mode: o.mode || 'poly',
      stealPolicy: o.stealPolicy || 'oldest',
      glide: this.params.glide || 0,
      bendRange: this.params.bendRange || 2,
      onVoiceStart: function (voice) {
        var waVoice = createVoice(self.ctx, self.destination, self.engine,
          self.params, voice.pitch, voice.velocity, self.ctx.currentTime,
          { fromPitch: voice.fromPitch, seed: 1000 + voice.id });
        self.liveVoices[voice.id] = waVoice;
      },
      onVoiceEnd: function (voice) {
        var waVoice = self.liveVoices[voice.id];
        if (waVoice) {
          waVoice.stop();
          delete self.liveVoices[voice.id];
        }
      },
      onPitchChange: function (voice, fromPitch, toPitch) {
        // 連奏滑音：以 pitch bend 近似（±bendRange 內），超出則重觸發
        var waVoice = self.liveVoices[voice.id];
        if (!waVoice) return;
        var semis = toPitch - fromPitch;
        if (Math.abs(semis) <= 24) waVoice.setPitchBend(semis);
      }
    });
  }
  LiveSynth.prototype.setEngine = function (engine, params) {
    this.allSoundOff();
    this.engine = engine;
    this.params = normalizeParams(engine, params);
    this.allocator.glide = this.params.glide || 0;
    this.allocator.bendRange = this.params.bendRange || 2;
  };
  LiveSynth.prototype.setParams = function (params) {
    this.params = normalizeParams(this.engine, params);
  };
  LiveSynth.prototype.setParam = function (key, value) {
    this.params[key] = value;
    this.params = normalizeParams(this.engine, this.params);
    var self = this;
    Object.keys(this.liveVoices).forEach(function (id) {
      self.liveVoices[id].setParam(key, self.params[key]);
    });
  };
  LiveSynth.prototype.noteOn = function (pitch, velocity) {
    this.allocator.time = this.ctx.currentTime;
    return this.allocator.noteOn(pitch, velocity, {
      engine: this.engine, params: this.params,
      adsr: adsrOf(this.params, 'amp')
    });
  };
  LiveSynth.prototype.noteOff = function (pitch) {
    this.allocator.time = this.ctx.currentTime;
    var voice = this.allocator.noteOff(pitch);
    if (voice && voice.state === 'released') {
      var waVoice = this.liveVoices[voice.id];
      if (waVoice) {
        waVoice.noteOff();
        delete this.liveVoices[voice.id];
      }
    }
    return voice;
  };
  LiveSynth.prototype.setSustainPedal = function (down) {
    this.allocator.time = this.ctx.currentTime;
    var before = {};
    this.allocator.voices.forEach(function (v) { before[v.id] = v.state; });
    this.allocator.setSustainPedal(down);
    var self = this;
    this.allocator.voices.forEach(function (voice) {
      if (before[voice.id] === 'sustained' && voice.state === 'released') {
        var waVoice = self.liveVoices[voice.id];
        if (waVoice) {
          waVoice.noteOff();
          delete self.liveVoices[voice.id];
        }
      }
    });
  };
  LiveSynth.prototype.setPitchBend = function (value) {
    var semis = this.allocator.setPitchBend(value);
    var self = this;
    Object.keys(this.liveVoices).forEach(function (id) {
      self.liveVoices[id].setPitchBend(semis);
    });
    return semis;
  };
  LiveSynth.prototype.setModWheel = function (value) {
    var mw = this.allocator.setModWheel(value);
    var self = this;
    Object.keys(this.liveVoices).forEach(function (id) {
      self.liveVoices[id].setModWheel(mw);
    });
    return mw;
  };
  LiveSynth.prototype.allNotesOff = function () {
    this.allocator.allNotesOff();
    var self = this;
    Object.keys(this.liveVoices).forEach(function (id) {
      self.liveVoices[id].noteOff();
      delete self.liveVoices[id];
    });
  };
  LiveSynth.prototype.allSoundOff = function () {
    this.allocator.allSoundOff();
    var self = this;
    Object.keys(this.liveVoices).forEach(function (id) {
      self.liveVoices[id].stop();
      delete self.liveVoices[id];
    });
  };

  // ------------------------------------------------------------------
  // 預設音色庫：每引擎 8 組，params 為覆寫值（其餘用預設）
  // ------------------------------------------------------------------
  var PRESETS = { subtractive: [], fm: [], wavetable: [], additive: [],
    pluck: [], noise: [], modal: [] };
  function definePreset(engine, name, description, overrides) {
    PRESETS[engine].push({ name: name, description: description, params: overrides });
  }
  definePreset('subtractive', '類比貝斯', '厚實鋸齒貝斯，濾波器包絡咬合', {
    osc1Wave: 0, osc2Wave: 0, osc2Fine: 6, osc2Level: 0.65,
    subLevel: 0.55, filterCutoff: 1100, filterReso: 0.42,
    filterEnvAmt: 0.55, ampAttack: 0.004, ampDecay: 0.32,
    ampSustain: 0.55, ampRelease: 0.14, filtDecay: 0.22, filtSustain: 0.2
  });
  definePreset('subtractive', '超級鋸齒主奏', '七聲部齊奏的 EDM 主奏', {
    osc1Wave: 0, osc2Level: 0.4, osc2Fine: -9, subLevel: 0.18,
    unison: 7, unisonDetune: 26, unisonSpread: 0.9,
    filterCutoff: 7800, filterReso: 0.18, ampAttack: 0.01,
    ampSustain: 0.85, ampRelease: 0.28, lfo1Dest: 0, lfo1Depth: 0.12,
    lfo1Rate: 5.4, lfo1Delay: 0.35
  });
  definePreset('subtractive', '溫暖鋪底', '緩慢起音的類比 Pad', {
    osc1Wave: 0, osc2Wave: 0, osc2Fine: 11, osc2Level: 0.7,
    osc3Wave: 2, osc3Level: 0.3, osc3Octave: 0, subLevel: 0.22,
    unison: 3, unisonDetune: 13, filterCutoff: 2600, filterReso: 0.22,
    filterEnvAmt: 0.18, ampAttack: 0.7, ampDecay: 1.2, ampSustain: 0.8,
    ampRelease: 1.8, lfo2Dest: 1, lfo2Depth: 0.22, lfo2Rate: 0.24
  });
  definePreset('subtractive', '方波木管', '空心方波，適合旋律線', {
    osc1Wave: 1, osc2Level: 0.25, osc2Wave: 3, osc2Octave: 1,
    subLevel: 0.12, filterCutoff: 3400, filterReso: 0.3,
    ampAttack: 0.03, ampSustain: 0.78, ampRelease: 0.22,
    lfo1Dest: 0, lfo1Depth: 0.18, lfo1Rate: 4.8, lfo1Delay: 0.25
  });
  definePreset('subtractive', '共振掃頻貝斯', 'Acid 風格梯形濾波器掃頻', {
    osc1Wave: 0, osc2Level: 0, subLevel: 0.25, filterModel: 1,
    filterCutoff: 650, filterReso: 0.82, filterEnvAmt: 0.85,
    filterDrive: 0.45, ampDecay: 0.24, ampSustain: 0.4,
    filtAttack: 0.002, filtDecay: 0.18, filtSustain: 0.08, glide: 0.06
  });
  definePreset('subtractive', '脈衝合唱', 'PWM 掃描的八〇年代合唱音色', {
    osc1Wave: 4, osc1Pw: 0.32, osc2Wave: 4, osc2Pw: 0.62,
    osc2Level: 0.6, osc2Fine: 8, subLevel: 0.15,
    filterCutoff: 5200, filterReso: 0.2, ampAttack: 0.06,
    ampSustain: 0.82, ampRelease: 0.7, lfo1Dest: 4, lfo1Depth: 0.55,
    lfo1Rate: 0.42, unison: 3, unisonDetune: 10
  });
  definePreset('subtractive', '同步尖嘯主奏', '硬同步掃頻的尖銳主奏', {
    osc1Wave: 0, osc2Wave: 0, oscSync: 1, osc2Semi: 7, osc2Level: 0.85,
    subLevel: 0.2, filterCutoff: 6200, filterReso: 0.35,
    filterEnvAmt: 0.4, ampSustain: 0.8, glide: 0.045,
    lfo1Dest: 0, lfo1Depth: 0.14, lfo1Rate: 5.8, lfo1Delay: 0.3
  });
  definePreset('subtractive', '柔和電鋼琴感', '三角波加正弦八度，輕柔敲擊', {
    osc1Wave: 2, osc2Wave: 3, osc2Octave: 1, osc2Level: 0.45,
    osc3Wave: 3, osc3Octave: 2, osc3Level: 0.14, subLevel: 0.1,
    filterCutoff: 4600, filterReso: 0.1, ampAttack: 0.003,
    ampDecay: 1.1, ampSustain: 0.28, ampRelease: 0.5,
    velToFilter: 0.55, velToAmp: 0.85
  });
  definePreset('fm', '電鋼琴', '經典 DX 式電鋼琴', {
    algorithm: 2, feedback: 0.08, brightness: 0.85,
    op1Ratio: 1, op2Ratio: 1, op3Ratio: 1, op4Ratio: 14,
    op1Level: 1, op2Level: 0.72, op3Level: 0.85, op4Level: 0.35,
    op2Decay: 0.9, op2Sustain: 0.12, op4Decay: 0.18, op4Sustain: 0.02,
    ampDecay: 1.4, ampSustain: 0.42, ampRelease: 0.6, filterCutoff: 11000
  });
  definePreset('fm', 'FM 貝斯', '緊實有彈性的數位貝斯', {
    algorithm: 0, feedback: 0.22, brightness: 1.05,
    op1Ratio: 1, op2Ratio: 1, op3Ratio: 2, op4Ratio: 1,
    op2Level: 0.8, op3Level: 0.55, op4Level: 0.5,
    op2Decay: 0.28, op2Sustain: 0.18, op3Decay: 0.16, op3Sustain: 0.05,
    ampDecay: 0.5, ampSustain: 0.55, ampRelease: 0.16
  });
  definePreset('fm', '玻璃鐘聲', '非諧和比的清脆鐘聲', {
    algorithm: 3, feedback: 0.05, brightness: 0.7,
    op1Ratio: 1, op2Ratio: 3.01, op3Ratio: 5.43, op4Ratio: 8.93,
    op2Level: 0.55, op3Level: 0.4, op4Level: 0.28,
    op1Decay: 2.8, op1Sustain: 0.08, op2Decay: 1.6, op2Sustain: 0.03,
    ampDecay: 3, ampSustain: 0.12, ampRelease: 1.4
  });
  definePreset('fm', '銅管合奏', '調變指數隨包絡打開的銅管感', {
    algorithm: 1, feedback: 0.14, brightness: 1.15, indexEnvAmt: 0.55,
    op1Ratio: 1, op2Ratio: 1, op3Ratio: 2, op4Ratio: 1,
    op2Level: 0.85, op2Attack: 0.09, op2Decay: 0.7, op2Sustain: 0.55,
    ampAttack: 0.07, ampDecay: 0.8, ampSustain: 0.78, ampRelease: 0.35
  });
  definePreset('fm', '數位鋪底', '緩慢演化的 FM Pad', {
    algorithm: 5, feedback: 0.1, brightness: 0.6,
    op1Ratio: 1, op2Ratio: 2, op3Ratio: 3, op4Ratio: 0.5,
    op1Attack: 0.6, op2Attack: 0.9, op3Attack: 1.3, op4Attack: 0.4,
    op4Level: 0.45, ampAttack: 0.8, ampSustain: 0.85, ampRelease: 2.2,
    lfo1Dest: 0, lfo1Depth: 0.08, lfo1Rate: 4.2, lfo1Delay: 0.8
  });
  definePreset('fm', '馬林巴', '木質敲擊，短衰減', {
    algorithm: 4, feedback: 0.04, brightness: 0.75,
    op1Ratio: 1, op2Ratio: 4, op3Ratio: 10, op4Ratio: 1,
    op2Level: 0.5, op2Decay: 0.14, op2Sustain: 0.01,
    op3Level: 0.3, op3Decay: 0.06, op3Sustain: 0,
    ampDecay: 0.42, ampSustain: 0.04, ampRelease: 0.2
  });
  definePreset('fm', '侵略主奏', '高回授的鋸齒感 FM 主奏', {
    algorithm: 0, feedback: 0.62, brightness: 1.35,
    op1Ratio: 1, op2Ratio: 1, op3Ratio: 1, op4Ratio: 1,
    op2Level: 0.9, op3Level: 0.8, op4Level: 0.7,
    op2Sustain: 0.6, op3Sustain: 0.5, ampSustain: 0.85,
    glide: 0.04, filterCutoff: 9000, filterReso: 0.25
  });
  definePreset('fm', '氛圍風鈴', '高音區閃爍的風鈴', {
    algorithm: 6, feedback: 0.16, brightness: 0.9,
    op1Ratio: 2, op2Ratio: 5.43, op3Ratio: 7.1, op4Ratio: 11,
    op2Level: 0.45, op3Level: 0.35, op4Level: 0.3,
    op1Decay: 2.2, op1Sustain: 0.06, ampDecay: 2.6,
    ampSustain: 0.1, ampRelease: 1.8, velToAmp: 0.9
  });
  definePreset('wavetable', '現代貝斯', '波表掃描的重貝斯', {
    table: 0, position: 0.25, posEnvAmt: 0.55, subLevel: 0.5,
    filterCutoff: 2400, filterReso: 0.4, filterEnvAmt: 0.35,
    ampDecay: 0.6, ampSustain: 0.6, ampRelease: 0.18,
    posAttack: 0.003, posDecay: 0.3, posSustain: 0.25
  });
  definePreset('wavetable', '母音合唱', 'a-e-i-o-u 母音掃描', {
    table: 6, position: 0.1, posEnvAmt: 0.5, posLfoDepth: 0.25,
    osc2Level: 0.35, osc2Fine: 8, subLevel: 0.12,
    filterCutoff: 4200, filterReso: 0.35, ampAttack: 0.18,
    ampSustain: 0.85, ampRelease: 0.9, lfo1Rate: 0.35, lfo1Depth: 0.4,
    lfo1Dest: 5, unison: 3, unisonDetune: 12
  });
  definePreset('wavetable', '共振峰主奏', '說話感的共振峰主奏', {
    table: 2, position: 0.35, posEnvAmt: 0.45, subLevel: 0.25,
    filterCutoff: 5600, filterReso: 0.3, ampSustain: 0.82,
    glide: 0.05, lfo1Dest: 0, lfo1Depth: 0.13, lfo1Rate: 5.6,
    lfo1Delay: 0.3, warp: 0.25, warpMode: 0
  });
  definePreset('wavetable', '閃爍鋪底', '諧波系列緩慢掃描的 Pad', {
    table: 3, position: 0.15, posEnvAmt: 0.65, posAttack: 1.1,
    posDecay: 1.6, posSustain: 0.55, osc2Level: 0.4, osc2PosOffset: 0.4,
    subLevel: 0.18, filterCutoff: 6800, ampAttack: 0.9,
    ampSustain: 0.85, ampRelease: 2.4, unison: 5, unisonDetune: 18
  });
  definePreset('wavetable', '金屬敲擊', '金屬諧波波表的敲擊音', {
    table: 5, position: 0.55, posEnvAmt: -0.3, subLevel: 0.08,
    filterCutoff: 9800, ampAttack: 0.002, ampDecay: 0.85,
    ampSustain: 0.08, ampRelease: 0.7, posDecay: 0.5
  });
  definePreset('wavetable', '脈衝掃描鋪底', 'PWM 波表掃描', {
    table: 4, position: 0.3, posEnvAmt: 0.25, posLfoDepth: 0.4,
    osc2Level: 0.45, osc2Fine: -7, subLevel: 0.2,
    filterCutoff: 4800, ampAttack: 0.35, ampSustain: 0.85,
    ampRelease: 1.4, lfo1Rate: 0.28, lfo1Depth: 0.5, lfo1Dest: 5,
    unison: 3, unisonDetune: 14
  });
  definePreset('wavetable', '折疊撕裂主奏', '波形折疊的粗糙主奏', {
    table: 1, position: 0.6, warp: 0.62, warpMode: 1,
    subLevel: 0.3, filterCutoff: 7200, filterReso: 0.28,
    ampSustain: 0.8, glide: 0.04, unison: 3, unisonDetune: 16
  });
  definePreset('wavetable', '柔和消失', '鋸齒漸變正弦的抒情音色', {
    table: 7, position: 0.2, posEnvAmt: 0.6, posAttack: 0.02,
    posDecay: 1.4, posSustain: 0.7, subLevel: 0.15,
    filterCutoff: 5400, ampAttack: 0.04, ampDecay: 1.2,
    ampSustain: 0.5, ampRelease: 0.9
  });

  definePreset('additive', '教堂風琴', '全音栓的莊嚴風琴', {
    mode: 1, drawbar1: 8, drawbar2: 6, drawbar3: 8, drawbar4: 7,
    drawbar5: 5, drawbar6: 6, drawbar7: 4, drawbar8: 4, drawbar9: 3,
    organClick: 0.18, organLeakage: 0.12, ampAttack: 0.025,
    ampSustain: 0.95, ampRelease: 0.28, filterCutoff: 9000
  });
  definePreset('additive', '爵士風琴', '經典 888000000 設定加旋轉喇叭', {
    mode: 1, drawbar1: 8, drawbar2: 8, drawbar3: 8, drawbar4: 0,
    drawbar5: 0, drawbar6: 0, drawbar7: 0, drawbar8: 0, drawbar9: 0,
    organClick: 0.45, rotaryRate: 6.2, rotaryDepth: 0.4,
    ampAttack: 0.008, ampSustain: 0.92, ampRelease: 0.12
  });
  definePreset('additive', '單簧管感', '奇次諧波為主的木管', {
    mode: 0, harm1: 1, harm2: 0.04, harm3: 0.42, harm4: 0.03,
    harm5: 0.2, harm6: 0.02, harm7: 0.1, harm8: 0.01, harm9: 0.05,
    oddEven: 0.6, ampAttack: 0.045, ampSustain: 0.82, ampRelease: 0.18,
    lfo1Depth: 0.14, lfo1Rate: 4.6, lfo1Delay: 0.3
  });
  definePreset('additive', '弦樂群感', '豐富諧波加合唱失諧', {
    mode: 0, tilt: 0.25, chorusLevel: 0.55, chorusDetune: 11,
    harmonicDecay: 0.12, ampAttack: 0.32, ampDecay: 0.9,
    ampSustain: 0.85, ampRelease: 0.9, filterCutoff: 8200,
    lfo1Depth: 0.1, lfo1Rate: 5.1, lfo1Delay: 0.5
  });
  definePreset('additive', '鋼琴感', '高次諧波快速衰減加弦剛性', {
    mode: 0, inharmonicity: 0.00035, harmonicDecay: 0.72,
    harm1: 1, harm2: 0.62, harm3: 0.42, harm4: 0.3, harm5: 0.21,
    harm6: 0.15, harm7: 0.1, harm8: 0.07, ampAttack: 0.003,
    ampDecay: 1.8, ampSustain: 0.22, ampRelease: 0.45, velToAmp: 0.9
  });
  definePreset('additive', '玻璃諧波', '稀疏高諧波的空靈音色', {
    mode: 0, harm1: 0.85, harm2: 0.08, harm3: 0.5, harm4: 0.05,
    harm5: 0.34, harm6: 0.03, harm7: 0.22, harm9: 0.14, harm11: 0.09,
    phaseMode: 1, phaseSpread: 0.7, harmonicDecay: 0.45,
    ampAttack: 0.01, ampDecay: 2.2, ampSustain: 0.18, ampRelease: 1.6
  });
  definePreset('additive', '銅管感', '強勁中高諧波', {
    mode: 0, harm1: 0.9, harm2: 0.85, harm3: 0.8, harm4: 0.72,
    harm5: 0.62, harm6: 0.52, harm7: 0.42, harm8: 0.34, harm9: 0.26,
    tilt: 0.3, ampAttack: 0.06, ampDecay: 0.5, ampSustain: 0.8,
    ampRelease: 0.25, filterCutoff: 7600
  });
  definePreset('additive', '柔和長笛', '近乎正弦加氣聲諧波', {
    mode: 0, harm1: 1, harm2: 0.16, harm3: 0.05, harm4: 0.02,
    harm5: 0.01, ampAttack: 0.07, ampSustain: 0.85, ampRelease: 0.3,
    lfo1Depth: 0.16, lfo1Rate: 4.9, lfo1Delay: 0.35, velToAmp: 0.6
  });
  definePreset('pluck', '尼龍吉他', '溫暖的指彈尼龍弦', {
    damping: 0.52, brightness: 0.55, pickPosition: 0.22,
    excitation: 3, excitationMs: 7, pickNoise: 0.12,
    bodySize: 0.62, bodyMix: 0.45, sympathetic: 0.18,
    ampDecay: 1.4, ampSustain: 0.6, ampRelease: 0.3
  });
  definePreset('pluck', '鋼弦吉他', '明亮的撥片鋼弦', {
    damping: 0.34, brightness: 0.88, pickPosition: 0.14,
    excitation: 1, excitationMs: 2.5, pickNoise: 0.5,
    bodySize: 0.55, bodyMix: 0.4, sympathetic: 0.15,
    ampDecay: 1.6, ampSustain: 0.65, ampRelease: 0.35
  });
  definePreset('pluck', '十二弦吉他', '三組失諧弦的合唱感', {
    damping: 0.4, brightness: 0.8, pickPosition: 0.16,
    stringCount: 3, courseDetune: 9, excitation: 1,
    bodySize: 0.6, bodyMix: 0.42, sympathetic: 0.22,
    ampDecay: 1.8, ampSustain: 0.68, ampRelease: 0.5
  });
  definePreset('pluck', '豎琴', '清澈的撥弦泛音', {
    damping: 0.24, brightness: 0.72, pickPosition: 0.3,
    excitation: 3, excitationMs: 5, pickNoise: 0.06,
    bodySize: 0.78, bodyMix: 0.3, sympathetic: 0.3,
    dispersion: 0.08, ampDecay: 2.2, ampSustain: 0.72, ampRelease: 0.8
  });
  definePreset('pluck', '大鍵琴', '尖銳撥片與短衰減', {
    damping: 0.62, brightness: 0.95, pickPosition: 0.1,
    excitation: 1, excitationMs: 1.6, pickNoise: 0.65,
    bodySize: 0.45, bodyMix: 0.28, dispersion: 0.2,
    ampDecay: 0.8, ampSustain: 0.4, ampRelease: 0.16
  });
  definePreset('pluck', '電貝斯撥弦', '低沉緊實的指彈貝斯', {
    damping: 0.48, brightness: 0.62, pickPosition: 0.26,
    excitation: 3, excitationMs: 6, pickNoise: 0.18,
    bodySize: 0.3, bodyMix: 0.22, palmMute: 0.18,
    filterCutoff: 5200, ampDecay: 1.1, ampSustain: 0.62, ampRelease: 0.2
  });
  definePreset('pluck', '泛音鐘弦', '觸弦泛音的空靈撥弦', {
    damping: 0.2, brightness: 0.78, pickPosition: 0.2,
    harmonicTouch: 0.85, excitation: 3, bodyMix: 0.25,
    sympathetic: 0.35, ampDecay: 2.4, ampSustain: 0.75, ampRelease: 1.1
  });
  definePreset('pluck', '悶音節奏吉他', '手掌悶音的節奏刷弦', {
    damping: 0.7, brightness: 0.7, pickPosition: 0.18,
    palmMute: 0.72, excitation: 1, pickNoise: 0.55,
    bodyMix: 0.35, ampDecay: 0.35, ampSustain: 0.25, ampRelease: 0.1
  });
  definePreset('noise', '山谷風聲', '陣風吹過山谷（示意）', {
    texture: 0, swellRate: 0.12, swellDepth: 0.5, gustAmount: 0.75,
    gustRate: 0.3, filterType: 2, filterCutoff: 720, filterReso: 0.62,
    rumbleLevel: 0.35, hissLevel: 0.18, crackleLevel: 0.02,
    ampAttack: 1.2, ampSustain: 0.85, ampRelease: 1.8
  });
  definePreset('noise', '海浪拍岸', '規律起伏的浪聲（示意）', {
    texture: 1, swellRate: 0.09, swellDepth: 0.85,
    filterType: 0, filterCutoff: 1400, filterReso: 0.25,
    rumbleLevel: 0.5, hissLevel: 0.4, crackleLevel: 0.05,
    ampAttack: 1.6, ampSustain: 0.9, ampRelease: 2.2
  });
  definePreset('noise', '平穩呼吸', '冥想用的呼吸氣息（示意）', {
    texture: 2, breathRate: 0.14, swellDepth: 0.8,
    filterType: 2, filterCutoff: 950, filterReso: 0.45,
    formantMix: 0.35, formantFreq: 780, rumbleLevel: 0.08,
    hissLevel: 0.22, ampAttack: 0.8, ampSustain: 0.85, ampRelease: 1.4
  });
  definePreset('noise', '窗外雨聲', '細密雨滴與嘶聲（示意）', {
    texture: 3, swellDepth: 0.3, filterType: 0, filterCutoff: 5200,
    filterReso: 0.12, rumbleLevel: 0.22, hissLevel: 0.65,
    crackleLevel: 0.5, crackleRate: 34,
    ampAttack: 1.4, ampSustain: 0.88, ampRelease: 2
  });
  definePreset('noise', '營火劈啪', '火堆的低鳴與火星（示意）', {
    texture: 4, swellDepth: 0.45, filterType: 0, filterCutoff: 900,
    filterReso: 0.2, rumbleLevel: 0.65, hissLevel: 0.14,
    crackleLevel: 0.85, crackleRate: 11,
    ampAttack: 0.9, ampSustain: 0.88, ampRelease: 1.6
  });
  definePreset('noise', '粉紅噪音場', '平坦能量的測試噪音', {
    texture: 5, swellDepth: 0.06, filterType: 0, filterCutoff: 16000,
    filterReso: 0.02, rumbleLevel: 0, hissLevel: 0,
    crackleLevel: 0, pitchTrackNoise: 0,
    ampAttack: 0.05, ampSustain: 0.9, ampRelease: 0.3
  });
  definePreset('noise', '深海低鳴', '棕色噪音的深沉場域（示意）', {
    texture: 6, swellRate: 0.06, swellDepth: 0.55,
    filterType: 0, filterCutoff: 420, filterReso: 0.3,
    rumbleLevel: 0.8, hissLevel: 0.03, crackleLevel: 0.04,
    crackleRate: 2, ampAttack: 2, ampSustain: 0.9, ampRelease: 2.6
  });
  definePreset('noise', '氣息合唱', '帶音高感的氣聲合唱', {
    texture: 7, breathRate: 0.2, swellDepth: 0.55,
    filterType: 2, filterCutoff: 1100, filterReso: 0.5,
    formantMix: 0.5, formantFreq: 920, formantReso: 0.55,
    pitchTrackNoise: 0.55, hissLevel: 0.18,
    ampAttack: 0.6, ampSustain: 0.85, ampRelease: 1.2
  });
  definePreset('modal', '木琴', '溫暖木條敲擊', {
    material: 0, modes: 12, inharmonicity: 0.55, decay: 0.85,
    dampingHigh: 0.72, strikePosition: 0.5, strikeHardness: 0.42,
    exciter: 3, exciterMs: 6, bodyMix: 0.42, bodyFreq: 420,
    ampDecay: 0.9, ampSustain: 0.3, ampRelease: 0.3
  });
  definePreset('modal', '鐵琴', '明亮金屬板的延音', {
    material: 1, modes: 20, inharmonicity: 0.7, decay: 2.6,
    dampingHigh: 0.45, strikePosition: 0.42, strikeHardness: 0.55,
    exciter: 3, exciterMs: 8, bodyMix: 0.25, bodyFreq: 300,
    tremoloRate: 4.8, tremoloDepth: 0.22,
    ampDecay: 2.4, ampSustain: 0.5, ampRelease: 0.9
  });
  definePreset('modal', '玻璃杯', '清脆玻璃共鳴', {
    material: 2, modes: 16, inharmonicity: 0.6, decay: 2.2,
    dampingHigh: 0.4, strikePosition: 0.3, strikeHardness: 0.7,
    exciter: 1, exciterMs: 2, bodyMix: 0.15,
    ampDecay: 2, ampSustain: 0.45, ampRelease: 0.8
  });
  definePreset('modal', '教堂鐘', '沉重悠長的鐘聲', {
    material: 3, modes: 18, inharmonicity: 0.85, decay: 4.5,
    dampingHigh: 0.5, strikePosition: 0.25, strikeHardness: 0.65,
    exciter: 1, exciterMs: 5, bodyMix: 0.35, bodyFreq: 180,
    pitchDrop: 0.3, ampDecay: 4, ampSustain: 0.55, ampRelease: 1.8
  });
  definePreset('modal', '手鼓膜', '鼓膜的低沉敲擊', {
    material: 4, modes: 14, inharmonicity: 0.65, decay: 0.55,
    dampingHigh: 0.65, strikePosition: 0.38, strikeHardness: 0.35,
    exciter: 3, exciterMs: 9, bodyMix: 0.5, bodyFreq: 140,
    pitchDrop: 0.55, ampDecay: 0.6, ampSustain: 0.2, ampRelease: 0.25
  });
  definePreset('modal', '撥奏弦', '模態琴弦的撥奏', {
    material: 5, modes: 22, inharmonicity: 0.18, decay: 1.9,
    dampingHigh: 0.55, strikePosition: 0.18, strikeHardness: 0.6,
    exciter: 1, exciterMs: 3, bodyMix: 0.38, bodyFreq: 260,
    ampDecay: 1.8, ampSustain: 0.5, ampRelease: 0.6
  });
  definePreset('modal', '陶瓷碗', '清亮的陶瓷共鳴', {
    material: 6, modes: 15, inharmonicity: 0.58, decay: 1.6,
    dampingHigh: 0.48, strikePosition: 0.34, strikeHardness: 0.62,
    exciter: 1, exciterMs: 2.5, bodyMix: 0.2, bodyFreq: 520,
    ampDecay: 1.5, ampSustain: 0.42, ampRelease: 0.7
  });
  definePreset('modal', '冰晶風鈴', '高音冰晶的閃爍敲擊', {
    material: 7, modes: 18, inharmonicity: 0.75, decay: 1.25,
    dampingHigh: 0.38, strikePosition: 0.28, strikeHardness: 0.85,
    exciter: 1, exciterMs: 1.5, bodyMix: 0.1,
    ampDecay: 1.2, ampSustain: 0.35, ampRelease: 0.6, velToAmp: 0.9
  });
  function listPresets(engine) {
    return (PRESETS[engine] || []).map(function (preset, index) {
      return { index: index, name: preset.name, description: preset.description };
    });
  }
  function getPreset(engine, indexOrName) {
    var list = PRESETS[engine] || [];
    var preset = null;
    if (typeof indexOrName === 'number') preset = list[indexOrName];
    else {
      for (var i = 0; i < list.length; i++) {
        if (list[i].name === indexOrName) { preset = list[i]; break; }
      }
    }
    if (!preset) return null;
    var merged = defaultParams(engine);
    Object.keys(preset.params).forEach(function (key) {
      merged[key] = preset.params[key];
    });
    return {
      engine: engine, name: preset.name, description: preset.description,
      params: normalizeParams(engine, merged)
    };
  }

  // ------------------------------------------------------------------
  // WAV 匯出：把渲染緩衝區編成 16-bit PCM WAV（Uint8Array）
  // ------------------------------------------------------------------
  function encodeWav(channels, sampleRate) {
    var channelList = Array.isArray(channels) ? channels : [channels];
    var numChannels = channelList.length;
    var length = channelList[0].length;
    var bytesPerSample = 2;
    var blockAlign = numChannels * bytesPerSample;
    var dataSize = length * blockAlign;
    var buffer = new ArrayBuffer(44 + dataSize);
    var view = new DataView(buffer);
    function writeString(offset, str) {
      for (var i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    }
    writeString(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, dataSize, true);
    var offset = 44;
    for (var i = 0; i < length; i++) {
      for (var ch = 0; ch < numChannels; ch++) {
        var sample = clamp(channelList[ch][i], -1, 1);
        var intSample = sample < 0 ? sample * 0x8000 : sample * 0x7FFF;
        view.setInt16(offset, Math.round(intSample), true);
        offset += 2;
      }
    }
    return new Uint8Array(buffer);
  }
  function renderNoteToWav(engine, params, pitch, velocity, seconds, sampleRate, opts) {
    var sr = sampleRate || DEFAULT_SR;
    if (opts && opts.stereo) {
      var stereo = renderNoteStereo(engine, params, pitch, velocity, seconds, sr, opts);
      return encodeWav([stereo.left, stereo.right], sr);
    }
    var mono = renderNote(engine, params, pitch, velocity, seconds, sr, opts);
    return encodeWav([mono], sr);
  }

  // ------------------------------------------------------------------
  // 琶音器：純邏輯步進產生器，輸出音符事件給配置器/排程器
  // ------------------------------------------------------------------
  var ARP_PATTERNS = ['up', 'down', 'upDown', 'downUp', 'random', 'chord', 'asPlayed'];
  var ARP_PATTERN_NAMES = {
    up: '上行', down: '下行', upDown: '上下行', downUp: '下上行',
    random: '隨機', chord: '和弦', asPlayed: '依彈奏順序'
  };
  function Arpeggiator(options) {
    var o = options || {};
    this.pattern = ARP_PATTERNS.indexOf(o.pattern) !== -1 ? o.pattern : 'up';
    this.octaveRange = clamp(Math.round(numOr(o.octaveRange, 1)), 1, 4);
    this.gate = clamp01(numOr(o.gate, 0.8));
    this.swing = clamp(numOr(o.swing, 0), 0, 0.75);
    this.velocity = clamp01(numOr(o.velocity, 0.85));
    this.accentEvery = Math.max(0, Math.round(numOr(o.accentEvery, 0)));
    this.heldNotes = [];
    this.stepIndex = 0;
    this.direction = 1;
    this.rng = makeRng(o.seed || 2024);
    this.lastPitch = null;
  }
  Arpeggiator.prototype.setNotes = function (pitches) {
    this.heldNotes = (pitches || []).slice();
    this.stepIndex = 0;
    this.direction = 1;
  };
  Arpeggiator.prototype.noteOn = function (pitch) {
    if (this.heldNotes.indexOf(pitch) === -1) this.heldNotes.push(pitch);
  };
  Arpeggiator.prototype.noteOff = function (pitch) {
    var idx = this.heldNotes.indexOf(pitch);
    if (idx !== -1) this.heldNotes.splice(idx, 1);
  };
  Arpeggiator.prototype.expandedNotes = function () {
    var base = this.pattern === 'asPlayed'
      ? this.heldNotes.slice()
      : this.heldNotes.slice().sort(function (a, b) { return a - b; });
    var expanded = [];
    for (var octave = 0; octave < this.octaveRange; octave++) {
      for (var i = 0; i < base.length; i++) {
        var pitch = base[i] + octave * 12;
        if (pitch <= 127) expanded.push(pitch);
      }
    }
    return expanded;
  };
  // 取得下一步事件：{ pitches:[...], velocity, gate, swingOffset（步長比例） }
  Arpeggiator.prototype.nextStep = function () {
    var notes = this.expandedNotes();
    if (notes.length === 0) return null;
    var pitches;
    if (this.pattern === 'chord') {
      pitches = notes.slice();
      this.stepIndex++;
    } else if (this.pattern === 'random') {
      var pick = notes[this.rng.int(0, notes.length - 1)];
      if (notes.length > 1 && pick === this.lastPitch) {
        pick = notes[(notes.indexOf(pick) + 1) % notes.length];
      }
      pitches = [pick];
      this.stepIndex++;
    } else if (this.pattern === 'down') {
      var downIdx = notes.length - 1 - (this.stepIndex % notes.length);
      pitches = [notes[downIdx]];
      this.stepIndex++;
    } else if (this.pattern === 'upDown' || this.pattern === 'downUp') {
      if (notes.length === 1) {
        pitches = [notes[0]];
        this.stepIndex++;
      } else {
        var cycle = (notes.length - 1) * 2;
        var pos = this.stepIndex % cycle;
        var idx = pos < notes.length ? pos : cycle - pos;
        if (this.pattern === 'downUp') idx = notes.length - 1 - idx;
        pitches = [notes[idx]];
        this.stepIndex++;
      }
    } else {
      pitches = [notes[this.stepIndex % notes.length]];
      this.stepIndex++;
    }
    this.lastPitch = pitches[0];
    var accent = this.accentEvery > 0
      && (this.stepIndex - 1) % this.accentEvery === 0;
    return {
      pitches: pitches,
      velocity: clamp01(this.velocity * (accent ? 1.18 : 0.92)),
      gate: this.gate,
      swingOffset: (this.stepIndex % 2 === 0) ? this.swing * 0.5 : 0,
      step: this.stepIndex - 1
    };
  };
  Arpeggiator.prototype.reset = function () {
    this.stepIndex = 0;
    this.direction = 1;
    this.lastPitch = null;
  };
  // 產生一段琶音事件（給 renderSequence / MIDI 匯出）
  function arpeggioEvents(arp, startTime, stepSeconds, steps) {
    var events = [];
    for (var i = 0; i < steps; i++) {
      var step = arp.nextStep();
      if (!step) break;
      var time = startTime + i * stepSeconds + step.swingOffset * stepSeconds;
      step.pitches.forEach(function (pitch) {
        events.push({
          time: time, pitch: pitch, velocity: step.velocity,
          duration: stepSeconds * step.gate
        });
      });
    }
    return events;
  }

  // ------------------------------------------------------------------
  // 和弦配置（voicing）：轉位、drop-2、開放配置、聲部進行
  // ------------------------------------------------------------------
  function chordInversion(pitches, inversion) {
    var sorted = pitches.slice().sort(function (a, b) { return a - b; });
    var inv = ((Math.round(inversion) % sorted.length) + sorted.length) % sorted.length;
    var result = sorted.slice();
    for (var i = 0; i < inv; i++) {
      result[i] += 12;
    }
    return result.sort(function (a, b) { return a - b; });
  }
  function dropVoicing(pitches, dropIndex) {
    var sorted = pitches.slice().sort(function (a, b) { return b - a; });
    if (sorted.length < 3) return pitches.slice();
    var idx = clamp(Math.round(dropIndex), 1, sorted.length - 1);
    sorted[idx] -= 12;
    return sorted.sort(function (a, b) { return a - b; });
  }
  function openVoicing(pitches) {
    var sorted = pitches.slice().sort(function (a, b) { return a - b; });
    return sorted.map(function (pitch, i) {
      return i % 2 === 1 ? pitch + 12 : pitch;
    }).sort(function (a, b) { return a - b; });
  }
  function spreadVoicing(rootMidi, quality, style) {
    var tones = chordTones(rootMidi, quality);
    if (style === 'drop2') return dropVoicing(tones, 1);
    if (style === 'drop3') return dropVoicing(tones, 2);
    if (style === 'open') return openVoicing(tones);
    if (style === 'rootless') return tones.slice(1);
    if (style === 'shell') {
      return tones.length >= 4 ? [tones[0], tones[1], tones[3]] : tones;
    }
    return tones;
  }
  // 聲部進行：把目標和弦的每個音移到離前一和弦最近的八度位置
  function voiceLead(previousPitches, targetPitches) {
    if (!previousPitches || previousPitches.length === 0) return targetPitches.slice();
    var used = {};
    return targetPitches.map(function (pitch) {
      var best = pitch;
      var bestDist = Infinity;
      for (var octave = -2; octave <= 2; octave++) {
        var candidate = pitch + octave * 12;
        if (candidate < 21 || candidate > 108) continue;
        var nearest = Math.min.apply(null, previousPitches.map(function (prev) {
          return Math.abs(candidate - prev);
        }));
        if (nearest < bestDist && !used[candidate]) {
          bestDist = nearest;
          best = candidate;
        }
      }
      used[best] = true;
      return best;
    }).sort(function (a, b) { return a - b; });
  }
  // 羅馬數字級數 → 和弦（大調/小調）
  var ROMAN_DEGREES = {
    I: 0, II: 1, III: 2, IV: 3, V: 4, VI: 5, VII: 6,
    i: 0, ii: 1, iii: 2, iv: 3, v: 4, vi: 5, vii: 6
  };
  function romanChord(rootMidi, roman, mode) {
    var match = /^([ivIV]+)(7|9|dim|aug|sus4)?$/.exec(String(roman).trim());
    if (!match) return null;
    var degree = ROMAN_DEGREES[match[1]];
    if (degree === undefined) return null;
    var scaleKey = mode === 'minor' ? 'minor' : 'major';
    var chordRoot = scaleDegreeToMidi(degree, scaleKey, rootMidi);
    var isUpper = match[1] === match[1].toUpperCase();
    var quality;
    if (match[2] === 'dim') quality = 'dim';
    else if (match[2] === 'aug') quality = 'aug';
    else if (match[2] === 'sus4') quality = 'sus4';
    else if (match[2] === '7') quality = isUpper ? 'dom7' : 'min7';
    else if (match[2] === '9') quality = isUpper ? 'dom9' : 'min9';
    else quality = isUpper ? 'maj' : 'min';
    // 大調 vii° 與小調 ii° 的慣例修正
    if (!match[2] && mode !== 'minor' && degree === 6) quality = 'dim';
    if (!match[2] && mode === 'minor' && degree === 1) quality = 'dim';
    return { root: chordRoot, quality: quality, pitches: chordTones(chordRoot, quality) };
  }
  function progressionEvents(rootMidi, romans, mode, startTime, chordSeconds, velocity) {
    var events = [];
    var previous = null;
    romans.forEach(function (roman, idx) {
      var chord = romanChord(rootMidi, roman, mode);
      if (!chord) return;
      var pitches = previous ? voiceLead(previous, chord.pitches) : chord.pitches;
      previous = pitches;
      pitches.forEach(function (pitch) {
        events.push({
          time: startTime + idx * chordSeconds, pitch: pitch,
          velocity: numOr(velocity, 0.75), duration: chordSeconds * 0.95
        });
      });
    });
    return events;
  }
  // MIDI 位元組輔助（給匯出/硬體輸出）
  function midiNoteOnBytes(channel, pitch, velocity) {
    return [0x90 | (channel & 0x0F), clamp(Math.round(pitch), 0, 127),
      clamp(Math.round(clamp01(velocity) * 127), 1, 127)];
  }
  function midiNoteOffBytes(channel, pitch) {
    return [0x80 | (channel & 0x0F), clamp(Math.round(pitch), 0, 127), 64];
  }
  function midiPitchBendBytes(channel, value) {
    var v = clamp(Math.round((clamp(value, -1, 1) + 1) / 2 * 16383), 0, 16383);
    return [0xE0 | (channel & 0x0F), v & 0x7F, (v >> 7) & 0x7F];
  }
  function midiControlChangeBytes(channel, controller, value) {
    return [0xB0 | (channel & 0x0F), clamp(Math.round(controller), 0, 127),
      clamp(Math.round(value), 0, 127)];
  }
  function parseMidiMessage(bytes) {
    if (!bytes || bytes.length === 0) return null;
    var status = bytes[0] & 0xF0;
    var channel = bytes[0] & 0x0F;
    if (status === 0x90 && bytes[2] > 0) {
      return { type: 'noteOn', channel: channel, pitch: bytes[1], velocity: bytes[2] / 127 };
    }
    if (status === 0x80 || (status === 0x90 && bytes[2] === 0)) {
      return { type: 'noteOff', channel: channel, pitch: bytes[1], velocity: 0 };
    }
    if (status === 0xB0) {
      return { type: 'controlChange', channel: channel, controller: bytes[1], value: bytes[2] / 127 };
    }
    if (status === 0xE0) {
      var raw = bytes[1] | (bytes[2] << 7);
      return { type: 'pitchBend', channel: channel, value: raw / 8192 - 1 };
    }
    if (status === 0xD0) {
      return { type: 'aftertouch', channel: channel, value: bytes[1] / 127 };
    }
    if (status === 0xC0) {
      return { type: 'programChange', channel: channel, program: bytes[1] };
    }
    return { type: 'unknown', channel: channel, status: bytes[0] };
  }

  // ------------------------------------------------------------------
  // 引擎註冊表與公開 API
  // ------------------------------------------------------------------
  var SYNTHS = {
    subtractive: {
      key: 'subtractive', name: '類比合成', icon: '🎛️',
      description: '三振盪器減法合成：副振盪、噪音、多模式濾波、雙 LFO、齊奏',
      params: SUBTRACTIVE_PARAMS, presets: PRESETS.subtractive,
      polyphonic: true, pitched: true
    },
    fm: {
      key: 'fm', name: 'FM 合成', icon: '🔔',
      description: '四運算子 FM：十二種演算法、回授、逐運算子包絡',
      params: FM_PARAMS, presets: PRESETS.fm,
      polyphonic: true, pitched: true
    },
    wavetable: {
      key: 'wavetable', name: '波表合成', icon: '🌊',
      description: '程序化波表 morph：共振峰、母音、扭曲、齊奏展開',
      params: WAVETABLE_PARAMS, presets: PRESETS.wavetable,
      polyphonic: true, pitched: true
    },
    additive: {
      key: 'additive', name: '加法合成', icon: '🎚️',
      description: '十六諧波加法與風琴音栓模式、旋轉喇叭',
      params: ADDITIVE_PARAMS, presets: PRESETS.additive,
      polyphonic: true, pitched: true
    },
    pluck: {
      key: 'pluck', name: '撥弦物理', icon: '🎸',
      description: 'Karplus-Strong 撥弦：弦組、琴身共振、共鳴弦',
      params: PLUCK_PARAMS, presets: PRESETS.pluck,
      polyphonic: true, pitched: true
    },
    noise: {
      key: 'noise', name: '噪音質地', icon: '🍃',
      description: '風、海浪、呼吸、雨、火焰等程序化質地（示意）',
      params: NOISE_PARAMS, presets: PRESETS.noise,
      polyphonic: true, pitched: false
    },
    modal: {
      key: 'modal', name: '模態物理', icon: '🛎️',
      description: '模態共振物理：木條、金屬、玻璃、鐘、鼓膜',
      params: MODAL_PARAMS, presets: PRESETS.modal,
      polyphonic: true, pitched: true
    }
  };
  function engineInfo(engine) {
    return SYNTHS[engine] || null;
  }
  function searchPresets(keyword) {
    var results = [];
    var needle = String(keyword || '').toLowerCase();
    ENGINE_KEYS.forEach(function (engine) {
      PRESETS[engine].forEach(function (preset, index) {
        var haystack = (preset.name + ' ' + preset.description
          + ' ' + SYNTHS[engine].name).toLowerCase();
        if (!needle || haystack.indexOf(needle) !== -1) {
          results.push({
            engine: engine, engineName: SYNTHS[engine].name,
            index: index, name: preset.name, description: preset.description
          });
        }
      });
    });
    return results;
  }

  KOS.daw.SYNTHS = SYNTHS;
  KOS.daw.synth = {
    // 註冊表與參數
    SYNTHS: SYNTHS,
    ENGINE_KEYS: ENGINE_KEYS,
    engineInfo: engineInfo,
    paramDescriptors: paramDescriptors,
    paramGroups: paramGroups,
    findParam: findParam,
    defaultParams: defaultParams,
    normalizeParams: normalizeParams,
    validateParams: validateParams,
    paramToNormalized: paramToNormalized,
    normalizedToParam: normalizedToParam,
    formatParamValue: formatParamValue,
    morphParams: morphParams,
    randomizeParams: randomizeParams,
    mutateParams: mutateParams,
    serializePreset: serializePreset,
    parsePreset: parsePreset,
    fromGenericParams: fromGenericParams,
    toGenericParams: toGenericParams,
    // 預設音色
    PRESETS: PRESETS,
    listPresets: listPresets,
    getPreset: getPreset,
    searchPresets: searchPresets,
    // 純 DSP 渲染
    renderNote: renderNote,
    renderNoteStereo: renderNoteStereo,
    renderChord: renderChord,
    renderSequence: renderSequence,
    renderNoiseBuffer: renderNoiseBuffer,
    encodeWav: encodeWav,
    renderNoteToWav: renderNoteToWav,
    mixBuffers: mixBuffers,
    normalizeBuffer: normalizeBuffer,
    fadeBuffer: fadeBuffer,
    reverseBuffer: reverseBuffer,
    bufferStats: bufferStats,
    // WebAudio
    createVoice: createVoice,
    LiveSynth: LiveSynth,
    // 聲部配置與琶音
    VoiceAllocator: VoiceAllocator,
    Arpeggiator: Arpeggiator,
    arpeggioEvents: arpeggioEvents,
    ARP_PATTERNS: ARP_PATTERNS,
    ARP_PATTERN_NAMES: ARP_PATTERN_NAMES,
    // DSP 元件（供其他 DAW 模組重用）
    Oscillator: Oscillator,
    NoiseSource: NoiseSource,
    Biquad: Biquad,
    OnePole: OnePole,
    DcBlocker: DcBlocker,
    LadderFilter: LadderFilter,
    StateVariable: StateVariable,
    CombFilter: CombFilter,
    AllpassFilter: AllpassFilter,
    Envelope: Envelope,
    MultiEnvelope: MultiEnvelope,
    Lfo: Lfo,
    PluckString: PluckString,
    ModalResonator: ModalResonator,
    RandomWalk: RandomWalk,
    Crackle: Crackle,
    biquadCoefficients: biquadCoefficients,
    resoToQ: resoToQ,
    qToReso: qToReso,
    // 波形與塑形
    oscSample: oscSample,
    oscSaw: oscSaw,
    oscSquare: oscSquare,
    oscTriangle: oscTriangle,
    oscSine: oscSine,
    oscPulse: oscPulse,
    naiveWave: naiveWave,
    polyBlep: polyBlep,
    phaseDistortSine: phaseDistortSine,
    waveFold: waveFold,
    softClip: softClip,
    hardClip: hardClip,
    waveshape: waveshape,
    WAVE_NAMES: WAVE_NAMES,
    WAVE_KEYS: WAVE_KEYS,
    NOISE_COLOR_NAMES: NOISE_COLOR_NAMES,
    FILTER_TYPE_NAMES: FILTER_TYPE_NAMES,
    FILTER_TYPE_KEYS: FILTER_TYPE_KEYS,
    LFO_WAVE_NAMES: LFO_WAVE_NAMES,
    LFO_DEST_NAMES: LFO_DEST_NAMES,
    SHAPER_NAMES: SHAPER_NAMES,
    // 包絡 / LFO 純函數
    envelopeValueAt: envelopeValueAt,
    percussiveEnvValue: percussiveEnvValue,
    lfoValueAt: lfoValueAt,
    // 波表 / 加法 / FM / 模態資料
    generateWavetable: generateWavetable,
    clearWavetableCache: clearWavetableCache,
    wavetableSample: wavetableSample,
    frameSample: frameSample,
    frameFromSamples: frameFromSamples,
    WAVETABLE_NAMES: WAVETABLE_NAMES,
    WT_FRAMES: WT_FRAMES,
    WT_SIZE: WT_SIZE,
    drawbarPartials: drawbarPartials,
    harmonicPartials: harmonicPartials,
    spectrumPreset: spectrumPreset,
    applySpectrum: applySpectrum,
    DRAWBAR_RATIOS: DRAWBAR_RATIOS,
    FM_ALGORITHMS: FM_ALGORITHMS,
    fmAlgorithm: fmAlgorithm,
    MODAL_MATERIALS: MODAL_MATERIALS,
    MODAL_MATERIAL_NAMES: MODAL_MATERIAL_NAMES,
    modalRatios: modalRatios,
    strikeModeGain: strikeModeGain,
    NOISE_TEXTURE_NAMES: NOISE_TEXTURE_NAMES,
    // 音樂理論輔助
    midiToFreq: midiToFreq,
    freqToMidi: freqToMidi,
    midiToName: midiToName,
    nameToMidi: nameToMidi,
    isBlackKey: isBlackKey,
    velocityCurve: velocityCurve,
    keyTrackedCutoff: keyTrackedCutoff,
    unisonSpread: unisonSpread,
    panGains: panGains,
    glideStep: glideStep,
    TUNINGS: TUNINGS,
    tunedMidi: tunedMidi,
    tunedFreq: tunedFreq,
    SCALES: SCALES,
    quantizeToScale: quantizeToScale,
    scaleDegreeToMidi: scaleDegreeToMidi,
    chordTones: chordTones,
    chordInversion: chordInversion,
    dropVoicing: dropVoicing,
    openVoicing: openVoicing,
    spreadVoicing: spreadVoicing,
    voiceLead: voiceLead,
    romanChord: romanChord,
    progressionEvents: progressionEvents,
    // 分析
    fft: fft,
    magnitudeSpectrum: magnitudeSpectrum,
    spectralCentroid: spectralCentroid,
    spectralPeaks: spectralPeaks,
    estimatePitch: estimatePitch,
    zeroCrossingRate: zeroCrossingRate,
    // MIDI 輔助
    midiNoteOnBytes: midiNoteOnBytes,
    midiNoteOffBytes: midiNoteOffBytes,
    midiPitchBendBytes: midiPitchBendBytes,
    midiControlChangeBytes: midiControlChangeBytes,
    parseMidiMessage: parseMidiMessage,
    // 工具
    makeRng: makeRng,
    clamp: clamp,
    lerp: lerp,
    dbToGain: dbToGain,
    gainToDb: gainToDb,
    centsToRatio: centsToRatio
  };
})();
