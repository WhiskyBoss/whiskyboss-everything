// WhiskyBoss Studio 取樣器：程序化音色生成 + 取樣編輯 / 播放引擎
// 所有 render* / 編輯函式皆為純函式（Float32Array 進出），載入時不建立 AudioContext。
var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.daw = KOS.daw || {};
(function () {
  'use strict';

  // ---------------------------------------------------------------
  // 基礎工具
  // ---------------------------------------------------------------
  function clamp(v, lo, hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }
  function clamp01(v) { return clamp(v, 0, 1); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function isFiniteNumber(v) { return typeof v === 'number' && isFinite(v); }
  function midiToFreq(midi) { return 440 * Math.pow(2, (midi - 69) / 12); }
  function freqToMidi(freq) { return 69 + 12 * Math.log2(Math.max(1, freq) / 440); }
  function dbToGain(db) { return Math.pow(10, db / 20); }
  function gainToDb(g) { return 20 * Math.log10(Math.max(1e-9, g)); }
  function semitoneRatio(semi) { return Math.pow(2, semi / 12); }
  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var NOTE_NAMES_ZH = ['Do', '升Do', 'Re', '升Re', 'Mi', 'Fa', '升Fa', 'Sol', '升Sol', 'La', '升La', 'Si'];
  function midiNoteName(midi) {
    var m = Math.round(midi);
    return NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
  }
  function parseNoteName(name) {
    var match = /^([A-Ga-g])([#b]?)(-?\d+)$/.exec(String(name).trim());
    if (!match) return null;
    var base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[match[1].toUpperCase()];
    if (match[2] === '#') base += 1;
    if (match[2] === 'b') base -= 1;
    return base + (parseInt(match[3], 10) + 1) * 12;
  }
  function makeRng(seed) {
    var state = (seed >>> 0) || 0x9e3779b9;
    return function () {
      state = (state + 0x6d2b79f5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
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
  var idCounter = 1;
  function nextId(prefix) {
    idCounter += 1;
    return (prefix || 'id') + '-' + idCounter.toString(36) + '-' + Date.now().toString(36);
  }
  function alloc(seconds, sampleRate) {
    return new Float32Array(Math.max(1, Math.round(seconds * sampleRate)));
  }
  function expEnv(t, decay) {
    if (t < 0) return 0;
    return Math.exp(-6.907755 * t / Math.max(0.001, decay));
  }
  function peakOf(buf) {
    var p = 0;
    for (var i = 0; i < buf.length; i++) p = Math.max(p, Math.abs(buf[i]));
    return p;
  }
  function rmsOf(buf) {
    if (!buf.length) return 0;
    var s = 0;
    for (var i = 0; i < buf.length; i++) s += buf[i] * buf[i];
    return Math.sqrt(s / buf.length);
  }
  function scaleBuf(buf, gain) {
    for (var i = 0; i < buf.length; i++) buf[i] *= gain;
    return buf;
  }
  function sanitize(buf) {
    for (var i = 0; i < buf.length; i++) {
      if (!isFinite(buf[i])) buf[i] = 0;
      else buf[i] = clamp(buf[i], -1, 1);
    }
    return buf;
  }
  // RBJ biquad（與鼓機相同的係數公式，獨立實作以便單獨載入）
  function biquadCoeffs(type, sampleRate, freq, q, gainDb) {
    var f = clamp(freq, 20, sampleRate * 0.49);
    var w0 = 2 * Math.PI * f / sampleRate;
    var alpha = Math.sin(w0) / (2 * Math.max(0.1, q || 0.707));
    var cos = Math.cos(w0);
    var A = Math.pow(10, (gainDb || 0) / 40);
    var b0, b1, b2, a0, a1, a2;
    if (type === 'lowpass') {
      b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
    } else if (type === 'highpass') {
      b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
    } else if (type === 'bandpass') {
      b0 = alpha; b1 = 0; b2 = -alpha;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
    } else if (type === 'notch') {
      b0 = 1; b1 = -2 * cos; b2 = 1;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
    } else if (type === 'peaking') {
      b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A;
      a0 = 1 + alpha / A; a1 = -2 * cos; a2 = 1 - alpha / A;
    } else if (type === 'lowshelf') {
      var sq = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) - (A - 1) * cos + sq);
      b1 = 2 * A * ((A - 1) - (A + 1) * cos);
      b2 = A * ((A + 1) - (A - 1) * cos - sq);
      a0 = (A + 1) + (A - 1) * cos + sq;
      a1 = -2 * ((A - 1) + (A + 1) * cos);
      a2 = (A + 1) + (A - 1) * cos - sq;
    } else {
      var sq2 = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) + (A - 1) * cos + sq2);
      b1 = -2 * A * ((A - 1) + (A + 1) * cos);
      b2 = A * ((A + 1) + (A - 1) * cos - sq2);
      a0 = (A + 1) - (A - 1) * cos + sq2;
      a1 = 2 * ((A - 1) - (A + 1) * cos);
      a2 = (A + 1) - (A - 1) * cos - sq2;
    }
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
  }
  function applyBiquadInPlace(buf, coeffs) {
    var x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (var i = 0; i < buf.length; i++) {
      var x = buf[i];
      var y = coeffs.b0 * x + coeffs.b1 * x1 + coeffs.b2 * x2
        - coeffs.a1 * y1 - coeffs.a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      buf[i] = y;
    }
    return buf;
  }
  function filterInPlace(buf, sampleRate, type, freq, q, gainDb) {
    return applyBiquadInPlace(buf, biquadCoeffs(type, sampleRate, freq, q, gainDb));
  }
  function onePoleLowpass(buf, sampleRate, cutoff) {
    var a = 1 - Math.exp(-2 * Math.PI * clamp(cutoff, 20, sampleRate * 0.49) / sampleRate);
    var y = 0;
    for (var i = 0; i < buf.length; i++) {
      y += a * (buf[i] - y);
      buf[i] = y;
    }
    return buf;
  }
  // ADSR 包絡值（t 秒、總長 total 秒）
  function adsrValue(t, adsr, total) {
    var a = adsr.attack || 0.005;
    var d = adsr.decay || 0.1;
    var s = adsr.sustain === undefined ? 0.7 : adsr.sustain;
    var r = adsr.release || 0.15;
    if (t < a) return a > 0 ? t / a : 1;
    if (t < a + d) return 1 - (1 - s) * ((t - a) / Math.max(1e-6, d));
    if (t < total - r) return s;
    var rt = (t - (total - r)) / Math.max(1e-6, r);
    // 指數釋放比較自然
    return s * Math.exp(-4.5 * clamp01(rt));
  }
  function applyAdsr(buf, sampleRate, adsr) {
    var total = buf.length / sampleRate;
    for (var i = 0; i < buf.length; i++) {
      buf[i] *= adsrValue(i / sampleRate, adsr, total);
    }
    return buf;
  }
  // Karplus-Strong 撥弦（吉他/豎琴/大鍵琴共用核心）
  function karplusStrong(freq, seconds, sampleRate, options) {
    var opts = options || {};
    var buf = alloc(seconds, sampleRate);
    var period = Math.max(2, Math.round(sampleRate / freq));
    var line = new Float32Array(period);
    var rng = makeRng(opts.seed || 31415);
    var brightness = opts.brightness === undefined ? 0.5 : opts.brightness;
    var lpState = 0;
    for (var i = 0; i < period; i++) {
      var noise = rng() * 2 - 1;
      lpState += (0.15 + brightness * 0.75) * (noise - lpState);
      line[i] = lpState;
    }
    var idx = 0;
    var damping = opts.damping === undefined ? 0.996 : opts.damping;
    // 依頻率修正衰減，讓高低音衰減時間接近
    var freqFactor = clamp(Math.pow(220 / freq, 0.12), 0.9, 1.02);
    var stretch = opts.stretch === undefined ? 0.5 : opts.stretch;
    for (var n = 0; n < buf.length; n++) {
      var current = line[idx];
      var next = line[(idx + 1) % period];
      var averaged = current * (1 - stretch) + next * stretch;
      line[idx] = averaged * damping * freqFactor;
      buf[n] = current;
      idx = (idx + 1) % period;
    }
    return buf;
  }
  // 加法合成：partials = [{ratio, gain, decay}]
  function additiveTone(freq, seconds, sampleRate, partials, options) {
    var opts = options || {};
    var buf = alloc(seconds, sampleRate);
    var phases = partials.map(function (_, i) { return (opts.phaseSeed || 0) * (i + 1); });
    var vibratoRate = opts.vibratoRate || 0;
    var vibratoDepth = opts.vibratoDepth || 0;
    var detuneCents = opts.detuneCents || 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var vib = vibratoRate
        ? Math.pow(2, Math.sin(2 * Math.PI * vibratoRate * t) * vibratoDepth / 1200)
        : 1;
      var sum = 0;
      for (var k = 0; k < partials.length; k++) {
        var pt = partials[k];
        var f = freq * pt.ratio * vib * Math.pow(2, detuneCents / 1200);
        if (f > sampleRate * 0.48) continue;
        phases[k] += 2 * Math.PI * f / sampleRate;
        var env = pt.decay ? expEnv(t, pt.decay) : 1;
        sum += Math.sin(phases[k]) * pt.gain * env;
      }
      buf[i] = sum;
    }
    return buf;
  }
  function finishInstrument(buf, sampleRate, velocity, adsr) {
    if (adsr) applyAdsr(buf, sampleRate, adsr);
    var velGain = Math.pow(clamp01(velocity === undefined ? 0.85 : velocity), 1.3);
    scaleBuf(buf, 0.25 + 0.75 * velGain);
    // 尾巴 4ms 淡出防爆音
    var fade = Math.min(buf.length, Math.round(sampleRate * 0.004));
    for (var i = 0; i < fade; i++) {
      buf[buf.length - fade + i] *= 1 - i / fade;
    }
    return sanitize(buf);
  }

  // ---------------------------------------------------------------
  // 程序化樂器音色（純 DSP；note=MIDI 音高）
  // ---------------------------------------------------------------
  // 鋼琴：非諧泛音（弦剛性）+ 雙段衰減 + 敲擊噪聲
  function renderPiano(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var freq = midiToFreq(note);
    var dur = seconds || 2.5;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(hashString('piano' + note));
    var inharmonicity = 0.0002 + Math.pow(440 / freq, 1.5) * 0.00012;
    var partialCount = clamp(Math.round(9000 / freq), 4, 24);
    var phases = [];
    var gains = [];
    var decays = [];
    var freqs = [];
    for (var k = 1; k <= partialCount; k++) {
      var fk = freq * k * Math.sqrt(1 + inharmonicity * k * k);
      if (fk > sampleRate * 0.47) break;
      freqs.push(fk);
      phases.push(rng() * 0.4);
      var brightness = 0.35 + clamp01(velocity) * 0.65;
      gains.push(Math.pow(1 / k, 1.15 - brightness * 0.35) * (k === 1 ? 1 : 0.72));
      decays.push(dur * (0.95 / (1 + (k - 1) * 0.55)));
    }
    var hammerLp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var sum = 0;
      for (var j = 0; j < freqs.length; j++) {
        phases[j] += 2 * Math.PI * freqs[j] / sampleRate;
        // 雙段衰減：快速初期 + 緩慢尾巴
        var env = 0.72 * expEnv(t, decays[j] * 0.45)
          + 0.28 * expEnv(t, decays[j] * 1.6);
        sum += Math.sin(phases[j]) * gains[j] * env;
      }
      var noise = rng() * 2 - 1;
      hammerLp += 0.2 * (noise - hammerLp);
      var hammer = hammerLp * expEnv(t, 0.018) * (0.1 + velocity * 0.22);
      buf[i] = sum * 0.55 + hammer;
    }
    filterInPlace(buf, sampleRate, 'lowpass', 6500 + velocity * 5000, 0.5, 0);
    if (p.pedal) {
      // 踏板共鳴：加入五度與八度微弱泛音
      var pedal = additiveTone(freq * 1.5, dur, sampleRate, [
        { ratio: 1, gain: 0.06, decay: dur * 0.8 },
        { ratio: 2, gain: 0.03, decay: dur * 0.5 }
      ]);
      for (var m = 0; m < buf.length; m++) buf[m] += pedal[m];
    }
    return finishInstrument(buf, sampleRate, velocity, null);
  }
  // 電鋼琴（Rhodes 風）：正弦基音 + 敲擊「叮」+ 顫音
  function renderEPiano(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var freq = midiToFreq(note);
    var dur = seconds || 2.2;
    var buf = alloc(dur, sampleRate);
    var tremoloRate = p.tremoloRate || 4.5;
    var tremoloDepth = p.tremoloDepth === undefined ? 0.18 : p.tremoloDepth;
    var phases = [0, 0, 0, 0];
    var ratios = [1, 2, 3.01, 4.16];
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var tremolo = 1 - tremoloDepth * (0.5 + 0.5 * Math.sin(2 * Math.PI * tremoloRate * t));
      var sum = 0;
      for (var k = 0; k < ratios.length; k++) {
        phases[k] += 2 * Math.PI * freq * ratios[k] / sampleRate;
        var decay = dur * (0.9 - k * 0.18);
        var gain = [1, 0.42, 0.16, 0.07][k] * (k > 1 ? 0.5 + velocity : 1);
        sum += Math.sin(phases[k]) * gain * expEnv(t, Math.max(0.08, decay));
      }
      // 金屬敲擊瞬態
      var tine = Math.sin(2 * Math.PI * freq * 7.3 * t) * expEnv(t, 0.05)
        * velocity * 0.28;
      buf[i] = (sum * 0.6 + tine) * tremolo;
    }
    filterInPlace(buf, sampleRate, 'lowpass', 5200, 0.5, 0);
    return finishInstrument(buf, sampleRate, velocity, null);
  }
  // 弦樂襯底：多把鋸齒波微失諧 + 慢起音 + 合唱感
  function renderStrings(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var freq = midiToFreq(note);
    var dur = seconds || 3;
    var buf = alloc(dur, sampleRate);
    var voices = p.voices || 6;
    var detunes = [];
    var phases = [];
    var rng = makeRng(hashString('strings' + note));
    for (var v = 0; v < voices; v++) {
      detunes.push((rng() - 0.5) * 14); // cents
      phases.push(rng());
    }
    var lpState = [0, 0];
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var sum = 0;
      for (var k = 0; k < voices; k++) {
        var f = freq * Math.pow(2, detunes[k] / 1200)
          * (1 + Math.sin(2 * Math.PI * (4.6 + k * 0.13) * t + k) * 0.0018);
        phases[k] += f / sampleRate;
        var saw = 2 * (phases[k] - Math.floor(phases[k] + 0.5));
        sum += saw / voices;
      }
      // 兩級低通模擬琴身
      lpState[0] += 0.16 * (sum - lpState[0]);
      lpState[1] += 0.16 * (lpState[0] - lpState[1]);
      buf[i] = lpState[1] * 1.5;
    }
    filterInPlace(buf, sampleRate, 'lowpass', 3200 + velocity * 2600, 0.6, 0);
    return finishInstrument(buf, sampleRate, velocity, {
      attack: p.attack || 0.35, decay: 0.4,
      sustain: 0.85, release: p.release || 0.6
    });
  }
  // 銅管刺擊：鋸齒波 + 濾波包絡（哇音）
  function renderBrass(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var freq = midiToFreq(note);
    var dur = seconds || 1.2;
    var buf = alloc(dur, sampleRate);
    var phase = 0;
    var lp1 = 0, lp2 = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var vib = t > 0.18
        ? 1 + Math.sin(2 * Math.PI * 5.2 * t) * 0.004 * clamp01((t - 0.18) / 0.3)
        : 1;
      phase += freq * vib / sampleRate;
      var saw = 2 * (phase - Math.floor(phase + 0.5));
      // 濾波截止跟隨包絡打開
      var envOpen = clamp01(t / 0.07) * (0.45 + velocity * 0.55);
      var cutoff = 500 + envOpen * (2400 + velocity * 3200);
      var a = 1 - Math.exp(-2 * Math.PI * cutoff / sampleRate);
      lp1 += a * (saw - lp1);
      lp2 += a * (lp1 - lp2);
      buf[i] = lp2 * 1.35;
    }
    return finishInstrument(buf, sampleRate, velocity, {
      attack: 0.035, decay: 0.18, sustain: 0.8, release: p.release || 0.18
    });
  }
  // 吉他撥弦（Karplus-Strong + 琴身共鳴）
  function renderGuitar(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var freq = midiToFreq(note);
    var dur = seconds || 2;
    var buf = karplusStrong(freq, dur, sampleRate, {
      seed: hashString('guitar' + note),
      brightness: 0.35 + velocity * 0.55,
      damping: p.damping || 0.9965,
      stretch: 0.5
    });
    // 琴身共鳴峰
    filterInPlace(buf, sampleRate, 'peaking', 110, 1.1, 3.5);
    filterInPlace(buf, sampleRate, 'peaking', 420, 1.4, 2);
    filterInPlace(buf, sampleRate, 'lowpass', 5600 + velocity * 3200, 0.5, 0);
    // 撥弦位置梳狀感：短延遲混合
    var delaySamples = Math.max(1, Math.round(sampleRate / freq * 0.22));
    var copy = Float32Array.from(buf);
    for (var i = delaySamples; i < buf.length; i++) {
      buf[i] = copy[i] * 0.82 + copy[i - delaySamples] * 0.28;
    }
    return finishInstrument(buf, sampleRate, velocity, null);
  }
  // 電貝斯：三角/正弦基音 + 撥弦瞬態 + 輕破音
  function renderBass(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var freq = midiToFreq(note);
    var dur = seconds || 1.6;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(hashString('bass' + note));
    var phases = [0, 0, 0];
    var lp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      phases[0] += 2 * Math.PI * freq / sampleRate;
      phases[1] += 2 * Math.PI * freq * 2 / sampleRate;
      phases[2] += 2 * Math.PI * freq * 3 / sampleRate;
      var env = 0.75 * expEnv(t, dur * 0.55) + 0.25 * expEnv(t, dur * 1.3);
      var body = Math.sin(phases[0]) * env
        + Math.sin(phases[1]) * 0.38 * expEnv(t, dur * 0.4)
        + Math.sin(phases[2]) * 0.14 * velocity * expEnv(t, dur * 0.22);
      var noise = rng() * 2 - 1;
      lp += 0.25 * (noise - lp);
      var pluck = lp * expEnv(t, 0.02) * velocity * 0.4;
      var driven = Math.tanh((body + pluck) * (1.1 + (p.drive || 0.15) * 2.2));
      buf[i] = driven * 0.85;
    }
    filterInPlace(buf, sampleRate, 'lowpass', 1400 + velocity * 1600, 0.6, 0);
    return finishInstrument(buf, sampleRate, velocity, null);
  }
  // 合成貝斯（鋸齒 + 共振低通包絡，Acid 風）
  function renderSynthBass(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var freq = midiToFreq(note);
    var dur = seconds || 1;
    var buf = alloc(dur, sampleRate);
    var phase = 0;
    var lp1 = 0, lp2 = 0, lp3 = 0;
    var resonance = p.resonance === undefined ? 0.55 : p.resonance;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      phase += freq / sampleRate;
      var saw = 2 * (phase - Math.floor(phase + 0.5));
      var square = saw >= 0 ? 0.6 : -0.6;
      var osc = lerp(saw, square, p.squareMix || 0.25);
      var cutoff = 180 + expEnv(t, 0.22) * (900 + velocity * 2600)
        + (p.cutoff || 0) * 1200;
      var a = 1 - Math.exp(-2 * Math.PI * clamp(cutoff, 60, 9000) / sampleRate);
      var feedback = lp3 * resonance * 0.85;
      lp1 += a * (osc - feedback - lp1);
      lp2 += a * (lp1 - lp2);
      lp3 += a * (lp2 - lp3);
      buf[i] = lp3 * 1.5;
    }
    return finishInstrument(buf, sampleRate, velocity, {
      attack: 0.004, decay: 0.25, sustain: 0.55, release: 0.12
    });
  }
  // 合唱：共振峰濾波的鋸齒群（母音 a/o 可調）
  function renderChoir(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var freq = midiToFreq(note);
    var dur = seconds || 3;
    var buf = alloc(dur, sampleRate);
    var vowel = p.vowel === undefined ? 0.3 : clamp01(p.vowel);
    // 母音共振峰（F1/F2）：a=(730,1090) o=(570,840) u=(300,870)
    var formants = [
      { freq: lerp(730, 320, vowel), gain: 1, q: 6 },
      { freq: lerp(1090, 860, vowel), gain: 0.6, q: 8 },
      { freq: lerp(2440, 2240, vowel), gain: 0.28, q: 10 }
    ];
    var voices = 5;
    var rng = makeRng(hashString('choir' + note));
    var detunes = [];
    var phases = [];
    for (var v = 0; v < voices; v++) {
      detunes.push((rng() - 0.5) * 16);
      phases.push(rng());
    }
    var raw = alloc(dur, sampleRate);
    for (var i = 0; i < raw.length; i++) {
      var t = i / sampleRate;
      var sum = 0;
      for (var k = 0; k < voices; k++) {
        var f = freq * Math.pow(2, detunes[k] / 1200)
          * (1 + Math.sin(2 * Math.PI * (4.8 + k * 0.17) * t + k * 1.3) * 0.0022);
        phases[k] += f / sampleRate;
        sum += (2 * (phases[k] - Math.floor(phases[k] + 0.5))) / voices;
      }
      raw[i] = sum;
    }
    // 平行共振峰帶通混合
    var wet = new Float32Array(raw.length);
    formants.forEach(function (fm) {
      var band = Float32Array.from(raw);
      filterInPlace(band, sampleRate, 'bandpass', fm.freq, fm.q, 0);
      for (var j = 0; j < wet.length; j++) wet[j] += band[j] * fm.gain * 2.4;
    });
    for (var m = 0; m < buf.length; m++) buf[m] = wet[m] * 0.8 + raw[m] * 0.12;
    return finishInstrument(buf, sampleRate, velocity, {
      attack: p.attack || 0.45, decay: 0.5, sustain: 0.85, release: p.release || 0.7
    });
  }

  // 鐘聲（FM 合成，非諧側頻）
  function renderBell(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var freq = midiToFreq(note);
    var dur = seconds || 3;
    var buf = alloc(dur, sampleRate);
    var ratio = p.ratio || 3.51;
    var index0 = 2.5 + velocity * 4.5;
    var carrierPhase = 0;
    var modPhase = 0;
    var carrier2Phase = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var index = index0 * expEnv(t, dur * 0.45);
      modPhase += 2 * Math.PI * freq * ratio / sampleRate;
      carrierPhase += 2 * Math.PI * freq / sampleRate;
      carrier2Phase += 2 * Math.PI * freq * 2.76 / sampleRate;
      var fm = Math.sin(carrierPhase + index * Math.sin(modPhase));
      var partial = Math.sin(carrier2Phase) * 0.35 * expEnv(t, dur * 0.5);
      buf[i] = (fm * 0.75 + partial) * expEnv(t, dur * 0.95);
    }
    filterInPlace(buf, sampleRate, 'highpass', 240, 0.5, 0);
    return finishInstrument(buf, sampleRate, velocity, null);
  }
  // 馬林巴：基音 + 四倍頻短敲擊
  function renderMarimba(note, velocity, seconds, sampleRate, params) {
    var freq = midiToFreq(note);
    var dur = seconds || 1.1;
    var buf = additiveTone(freq, dur, sampleRate, [
      { ratio: 1, gain: 1, decay: dur * 0.9 },
      { ratio: 3.92, gain: 0.42 * (0.5 + velocity * 0.5), decay: dur * 0.22 },
      { ratio: 9.24, gain: 0.14 * velocity, decay: dur * 0.08 }
    ]);
    // 敲擊噪聲
    var rng = makeRng(hashString('marimba' + note));
    var lp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var noise = rng() * 2 - 1;
      lp += 0.3 * (noise - lp);
      buf[i] = buf[i] * 0.72 + lp * expEnv(t, 0.012) * velocity * 0.3;
    }
    filterInPlace(buf, sampleRate, 'lowpass', 4200 + velocity * 3000, 0.5, 0);
    return finishInstrument(buf, sampleRate, velocity, null);
  }
  // 顫音琴：正弦 + 馬達顫音 + 泛音
  function renderVibraphone(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var freq = midiToFreq(note);
    var dur = seconds || 2.4;
    var buf = alloc(dur, sampleRate);
    var phases = [0, 0, 0];
    var ratios = [1, 3.99, 9.96];
    var gains = [1, 0.24, 0.06];
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var tremolo = 1 - 0.32 * (0.5 + 0.5 * Math.sin(2 * Math.PI * (p.tremoloRate || 5.5) * t));
      var sum = 0;
      for (var k = 0; k < ratios.length; k++) {
        phases[k] += 2 * Math.PI * freq * ratios[k] / sampleRate;
        sum += Math.sin(phases[k]) * gains[k] * expEnv(t, dur * (0.95 - k * 0.3));
      }
      buf[i] = sum * 0.7 * tremolo;
    }
    return finishInstrument(buf, sampleRate, velocity, null);
  }
  // 管風琴：拉桿音栓加法合成 + 按鍵咔嗒
  function renderOrgan(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var freq = midiToFreq(note);
    var dur = seconds || 2;
    var drawbars = p.drawbars || [0.8, 0.5, 0.9, 0.45, 0.3, 0.18, 0.1, 0.06, 0.04];
    var ratios = [0.5, 1.5, 1, 2, 3, 4, 5, 6, 8];
    var partials = ratios.map(function (ratio, idx) {
      return { ratio: ratio, gain: (drawbars[idx] || 0) * 0.5, decay: 0 };
    });
    var buf = additiveTone(freq, dur, sampleRate, partials, {
      vibratoRate: p.leslie ? 6.2 : 0,
      vibratoDepth: p.leslie ? 6 : 0
    });
    // Leslie 振幅調制
    if (p.leslie) {
      for (var i = 0; i < buf.length; i++) {
        var t = i / sampleRate;
        buf[i] *= 1 - 0.22 * (0.5 + 0.5 * Math.sin(2 * Math.PI * 6.2 * t));
      }
    }
    var rng = makeRng(hashString('organ' + note));
    var lp = 0;
    for (var j = 0; j < buf.length; j++) {
      var tj = j / sampleRate;
      var noise = rng() * 2 - 1;
      lp += 0.18 * (noise - lp);
      buf[j] += lp * expEnv(tj, 0.02) * 0.12;
    }
    return finishInstrument(buf, sampleRate, velocity, {
      attack: 0.012, decay: 0.08, sustain: 0.92, release: 0.09
    });
  }
  // 長笛：正弦為主 + 氣息噪聲 + 顫音
  function renderFlute(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var freq = midiToFreq(note);
    var dur = seconds || 2;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(hashString('flute' + note));
    var phases = [0, 0, 0];
    var breathLp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var vibDepth = clamp01((t - 0.25) / 0.5) * 7;
      var vib = Math.pow(2, Math.sin(2 * Math.PI * 5.4 * t) * vibDepth / 1200);
      phases[0] += 2 * Math.PI * freq * vib / sampleRate;
      phases[1] += 2 * Math.PI * freq * 2 * vib / sampleRate;
      phases[2] += 2 * Math.PI * freq * 3 * vib / sampleRate;
      var tone = Math.sin(phases[0]) * 0.85
        + Math.sin(phases[1]) * (0.12 + velocity * 0.14)
        + Math.sin(phases[2]) * 0.04 * velocity;
      var noise = rng() * 2 - 1;
      breathLp += 0.08 * (noise - breathLp);
      var breath = breathLp * (0.05 + velocity * 0.1)
        * (1 + 0.6 * expEnv(t, 0.12));
      buf[i] = tone * 0.7 + breath;
    }
    return finishInstrument(buf, sampleRate, velocity, {
      attack: p.attack || 0.07, decay: 0.15, sustain: 0.9, release: 0.16
    });
  }
  // 豎琴：亮撥弦 + 滑奏友善的長衰減
  function renderHarp(note, velocity, seconds, sampleRate, params) {
    var freq = midiToFreq(note);
    var dur = seconds || 2.4;
    var buf = karplusStrong(freq, dur, sampleRate, {
      seed: hashString('harp' + note),
      brightness: 0.55 + velocity * 0.4,
      damping: 0.998,
      stretch: 0.42
    });
    filterInPlace(buf, sampleRate, 'highpass', 90, 0.5, 0);
    filterInPlace(buf, sampleRate, 'peaking', 2400, 0.8, 2.5);
    return finishInstrument(buf, sampleRate, velocity, null);
  }
  // 合成襯底（Pad）：失諧鋸齒 + 緩慢濾波掃動
  function renderSynthPad(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var freq = midiToFreq(note);
    var dur = seconds || 3.5;
    var buf = alloc(dur, sampleRate);
    var detunes = [-11, -5, 0, 6, 12];
    var phases = detunes.map(function (_, i) { return i * 0.37; });
    var lp1 = 0, lp2 = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var sum = 0;
      for (var k = 0; k < detunes.length; k++) {
        var f = freq * Math.pow(2, detunes[k] / 1200);
        phases[k] += f / sampleRate;
        sum += (2 * (phases[k] - Math.floor(phases[k] + 0.5))) / detunes.length;
      }
      var lfo = 0.5 + 0.5 * Math.sin(2 * Math.PI * (p.lfoRate || 0.14) * t);
      var cutoff = 650 + lfo * (1400 + velocity * 1800);
      var a = 1 - Math.exp(-2 * Math.PI * cutoff / sampleRate);
      lp1 += a * (sum - lp1);
      lp2 += a * (lp1 - lp2);
      buf[i] = lp2 * 1.6;
    }
    return finishInstrument(buf, sampleRate, velocity, {
      attack: p.attack || 0.7, decay: 0.6, sustain: 0.85, release: p.release || 0.9
    });
  }
  // 合成主音（Lead）：方波/鋸齒 + 滑音與顫音
  function renderSynthLead(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var freq = midiToFreq(note);
    var dur = seconds || 1.4;
    var buf = alloc(dur, sampleRate);
    var phase = 0;
    var lp = 0;
    var glideFrom = p.glideFrom ? midiToFreq(p.glideFrom) : freq;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var glide = Math.exp(-t * 14);
      var f = freq * Math.pow(glideFrom / freq, glide);
      var vib = t > 0.3
        ? Math.pow(2, Math.sin(2 * Math.PI * 5.6 * t) * 9 * clamp01((t - 0.3) / 0.4) / 1200)
        : 1;
      phase += f * vib / sampleRate;
      var saw = 2 * (phase - Math.floor(phase + 0.5));
      var square = saw >= 0 ? 0.7 : -0.7;
      var osc = lerp(saw, square, p.squareMix === undefined ? 0.45 : p.squareMix);
      var cutoff = 1800 + velocity * 4200;
      var a = 1 - Math.exp(-2 * Math.PI * cutoff / sampleRate);
      lp += a * (osc - lp);
      buf[i] = lp * 1.25;
    }
    return finishInstrument(buf, sampleRate, velocity, {
      attack: 0.008, decay: 0.12, sustain: 0.85, release: 0.14
    });
  }
  // 撥弦合成（Pluck）：短包絡方波 + 濾波衰減
  function renderPluckSynth(note, velocity, seconds, sampleRate, params) {
    var freq = midiToFreq(note);
    var dur = seconds || 0.9;
    var buf = alloc(dur, sampleRate);
    var phase = 0;
    var lp1 = 0, lp2 = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      phase += freq / sampleRate;
      var saw = 2 * (phase - Math.floor(phase + 0.5));
      var cutoff = 320 + expEnv(t, 0.16) * (2200 + velocity * 3800);
      var a = 1 - Math.exp(-2 * Math.PI * cutoff / sampleRate);
      lp1 += a * (saw - lp1);
      lp2 += a * (lp1 - lp2);
      buf[i] = lp2 * expEnv(t, dur * 0.9) * 1.5;
    }
    return finishInstrument(buf, sampleRate, velocity, null);
  }
  // 木吉他指彈（較暖的撥弦 + 指甲噪聲較少）
  function renderAcousticGuitar(note, velocity, seconds, sampleRate, params) {
    var freq = midiToFreq(note);
    var dur = seconds || 2.2;
    var buf = karplusStrong(freq, dur, sampleRate, {
      seed: hashString('acoustic' + note),
      brightness: 0.28 + velocity * 0.42,
      damping: 0.996,
      stretch: 0.55
    });
    filterInPlace(buf, sampleRate, 'peaking', 95, 1.2, 4);
    filterInPlace(buf, sampleRate, 'peaking', 380, 1.5, 2.5);
    filterInPlace(buf, sampleRate, 'lowpass', 3800 + velocity * 2400, 0.5, 0);
    return finishInstrument(buf, sampleRate, velocity, null);
  }
  // 大鍵琴：明亮撥弦 + 快速衰減
  function renderHarpsichord(note, velocity, seconds, sampleRate, params) {
    var freq = midiToFreq(note);
    var dur = seconds || 1.6;
    var buf = karplusStrong(freq, dur, sampleRate, {
      seed: hashString('harpsi' + note),
      brightness: 0.85,
      damping: 0.994,
      stretch: 0.35
    });
    // 雙弦八度耦合
    var octave = karplusStrong(freq * 2, dur, sampleRate, {
      seed: hashString('harpsi8' + note),
      brightness: 0.8, damping: 0.993, stretch: 0.35
    });
    for (var i = 0; i < buf.length; i++) buf[i] = buf[i] * 0.8 + octave[i] * 0.3;
    filterInPlace(buf, sampleRate, 'highpass', 160, 0.5, 0);
    return finishInstrument(buf, sampleRate, velocity, null);
  }

  // ---------------------------------------------------------------
  // 質感 / 環境取樣（音高參數多半只影響明暗）
  // ---------------------------------------------------------------
  function renderVinylLoop(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var dur = seconds || 4;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed || 20241215);
    var lp = 0;
    var popEnv = 0;
    var popSign = 1;
    var wowPhase = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var noise = rng() * 2 - 1;
      lp += 0.012 * (noise - lp);
      if (rng() < 0.00035) {
        popEnv = 0.35 + rng() * 0.85;
        popSign = rng() > 0.5 ? 1 : -1;
      }
      popEnv *= Math.exp(-1 / (0.0016 * sampleRate));
      wowPhase += 2 * Math.PI * 0.55 / sampleRate;
      var rumble = Math.sin(wowPhase) * 0.03 + lp * 0.85;
      var hiss = noise * 0.014;
      buf[i] = rumble + popEnv * popSign * 0.65 + hiss;
    }
    filterInPlace(buf, sampleRate, 'lowpass', 5800, 0.5, 0);
    filterInPlace(buf, sampleRate, 'highpass', 90, 0.5, 0);
    // 循環友善：頭尾交叉淡化
    crossfadeLoopInPlace(buf, sampleRate, 0.25);
    return finishInstrument(buf, sampleRate, velocity, null);
  }
  function renderRain(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var dur = seconds || 4;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed || 112233);
    var lp1 = 0, lp2 = 0;
    var dropEnv = 0;
    var dropFreq = 1800;
    var dropPhase = 0;
    for (var i = 0; i < buf.length; i++) {
      var noise = rng() * 2 - 1;
      lp1 += 0.24 * (noise - lp1);
      lp2 += 0.05 * (noise - lp2);
      // 隨機水滴「滴」聲
      if (rng() < 0.00022) {
        dropEnv = 0.25 + rng() * 0.5;
        dropFreq = 1200 + rng() * 2600;
        dropPhase = 0;
      }
      dropEnv *= Math.exp(-1 / (0.012 * sampleRate));
      dropPhase += 2 * Math.PI * dropFreq / sampleRate;
      var drop = Math.sin(dropPhase) * dropEnv * 0.35;
      buf[i] = lp1 * 0.55 + lp2 * 0.7 + drop;
    }
    filterInPlace(buf, sampleRate, 'highpass', 380, 0.5, 0);
    filterInPlace(buf, sampleRate, 'lowpass', 7600, 0.5, 0);
    crossfadeLoopInPlace(buf, sampleRate, 0.4);
    return finishInstrument(buf, sampleRate, velocity, null);
  }
  function renderOcean(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var dur = seconds || 6;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed || 445566);
    var lp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var noise = rng() * 2 - 1;
      // 海浪週期約 7 秒的明暗與音量起伏
      var swell = 0.5 + 0.5 * Math.sin(2 * Math.PI * t / 7 - Math.PI / 2);
      var cutoffCoef = 0.015 + swell * 0.14;
      lp += cutoffCoef * (noise - lp);
      buf[i] = lp * (0.35 + swell * 1.15);
    }
    filterInPlace(buf, sampleRate, 'highpass', 120, 0.5, 0);
    crossfadeLoopInPlace(buf, sampleRate, 0.6);
    return finishInstrument(buf, sampleRate, velocity, null);
  }
  function renderWind(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var dur = seconds || 5;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed || 778899);
    var bp1 = 0, bp2 = 0, lp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var noise = rng() * 2 - 1;
      var gust = 0.5 + 0.5 * Math.sin(2 * Math.PI * 0.11 * t)
        * Math.sin(2 * Math.PI * 0.043 * t + 1.7);
      lp += (0.02 + gust * 0.09) * (noise - lp);
      bp1 += 0.06 * (noise - bp1);
      bp2 += 0.012 * (bp1 - bp2);
      buf[i] = lp * (0.5 + gust) + (bp1 - bp2) * gust * 1.4;
    }
    filterInPlace(buf, sampleRate, 'highpass', 160, 0.5, 0);
    crossfadeLoopInPlace(buf, sampleRate, 0.5);
    return finishInstrument(buf, sampleRate, velocity, null);
  }
  function renderFireplace(note, velocity, seconds, sampleRate, params) {
    var p = params || {};
    var dur = seconds || 5;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed || 990011);
    var lp = 0;
    var crackleEnv = 0;
    for (var i = 0; i < buf.length; i++) {
      var noise = rng() * 2 - 1;
      lp += 0.008 * (noise - lp);
      if (rng() < 0.0009) crackleEnv = 0.3 + rng() * 0.9;
      crackleEnv *= Math.exp(-1 / (0.0028 * sampleRate));
      buf[i] = lp * 1.5 + noise * crackleEnv * 0.5;
    }
    filterInPlace(buf, sampleRate, 'lowpass', 4200, 0.5, 0);
    crossfadeLoopInPlace(buf, sampleRate, 0.4);
    return finishInstrument(buf, sampleRate, velocity, null);
  }
  // 循環交叉淡化：讓頭尾銜接無爆音（就地處理）
  function crossfadeLoopInPlace(buf, sampleRate, fadeSeconds) {
    var fade = Math.min(Math.floor(buf.length / 2),
      Math.round((fadeSeconds || 0.1) * sampleRate));
    if (fade <= 1) return buf;
    var head = buf.slice(0, fade);
    for (var i = 0; i < fade; i++) {
      var t = i / fade;
      var tailIdx = buf.length - fade + i;
      buf[tailIdx] = buf[tailIdx] * (1 - t) + head[i] * t;
    }
    return buf;
  }

  // ---------------------------------------------------------------
  // 樂器註冊表
  // ---------------------------------------------------------------
  function instrument(id, name, category, render, defaults) {
    return {
      id: id, name: name, category: category, render: render,
      defaults: defaults || { rootNote: 60, seconds: 2 }
    };
  }
  var INSTRUMENTS = {};
  [
    instrument('piano', '平台鋼琴', '鍵盤', renderPiano, { rootNote: 60, seconds: 2.5 }),
    instrument('epiano', '電鋼琴', '鍵盤', renderEPiano, { rootNote: 60, seconds: 2.2 }),
    instrument('organ', '管風琴', '鍵盤', renderOrgan, { rootNote: 60, seconds: 2 }),
    instrument('harpsichord', '大鍵琴', '鍵盤', renderHarpsichord, { rootNote: 60, seconds: 1.6 }),
    instrument('strings', '弦樂襯底', '管弦', renderStrings, { rootNote: 60, seconds: 3 }),
    instrument('brass', '銅管刺擊', '管弦', renderBrass, { rootNote: 60, seconds: 1.2 }),
    instrument('flute', '長笛', '管弦', renderFlute, { rootNote: 72, seconds: 2 }),
    instrument('choir', '合唱', '人聲', renderChoir, { rootNote: 60, seconds: 3 }),
    instrument('guitar', '電吉他撥弦', '吉他貝斯', renderGuitar, { rootNote: 52, seconds: 2 }),
    instrument('acousticGuitar', '木吉他', '吉他貝斯', renderAcousticGuitar, { rootNote: 52, seconds: 2.2 }),
    instrument('harp', '豎琴', '吉他貝斯', renderHarp, { rootNote: 60, seconds: 2.4 }),
    instrument('bass', '電貝斯', '吉他貝斯', renderBass, { rootNote: 40, seconds: 1.6 }),
    instrument('synthBass', '合成貝斯', '合成器', renderSynthBass, { rootNote: 40, seconds: 1 }),
    instrument('synthPad', '合成襯底', '合成器', renderSynthPad, { rootNote: 60, seconds: 3.5 }),
    instrument('synthLead', '合成主音', '合成器', renderSynthLead, { rootNote: 69, seconds: 1.4 }),
    instrument('pluckSynth', '撥弦合成', '合成器', renderPluckSynth, { rootNote: 60, seconds: 0.9 }),
    instrument('bell', '鐘聲', '打擊旋律', renderBell, { rootNote: 72, seconds: 3 }),
    instrument('marimba', '馬林巴', '打擊旋律', renderMarimba, { rootNote: 60, seconds: 1.1 }),
    instrument('vibraphone', '顫音琴', '打擊旋律', renderVibraphone, { rootNote: 65, seconds: 2.4 }),
    instrument('vinylLoop', '黑膠循環', '質感', renderVinylLoop, { rootNote: 60, seconds: 4 }),
    instrument('rain', '雨聲', '質感', renderRain, { rootNote: 60, seconds: 4 }),
    instrument('ocean', '海浪', '質感', renderOcean, { rootNote: 60, seconds: 6 }),
    instrument('wind', '風聲', '質感', renderWind, { rootNote: 60, seconds: 5 }),
    instrument('fireplace', '壁爐', '質感', renderFireplace, { rootNote: 60, seconds: 5 })
  ].forEach(function (inst) { INSTRUMENTS[inst.id] = inst; });

  function listInstruments(category) {
    return Object.keys(INSTRUMENTS)
      .map(function (id) { return INSTRUMENTS[id]; })
      .filter(function (inst) { return !category || inst.category === category; });
  }
  function renderInstrument(instrumentId, note, velocity, seconds, sampleRate, params) {
    var inst = INSTRUMENTS[instrumentId];
    if (!inst) throw new Error('未知樂器音色：' + instrumentId);
    var sr = sampleRate || 44100;
    var dur = seconds || inst.defaults.seconds;
    var vel = velocity === undefined ? 0.85 : clamp01(velocity);
    return inst.render(note, vel, dur, sr, params || {});
  }

  // ---------------------------------------------------------------
  // 取樣編輯：插值、音高位移、時間伸縮
  // ---------------------------------------------------------------
  function sampleLinear(buf, position) {
    if (position < 0 || position > buf.length - 1) return 0;
    var idx = Math.floor(position);
    var frac = position - idx;
    var a = buf[idx];
    var b = idx + 1 < buf.length ? buf[idx + 1] : a;
    return a + (b - a) * frac;
  }
  function sampleCubic(buf, position) {
    // Catmull-Rom 三次插值
    var idx = Math.floor(position);
    var frac = position - idx;
    function at(i) {
      return i < 0 || i >= buf.length ? 0 : buf[i];
    }
    var p0 = at(idx - 1);
    var p1 = at(idx);
    var p2 = at(idx + 1);
    var p3 = at(idx + 2);
    var f2 = frac * frac;
    var f3 = f2 * frac;
    return 0.5 * ((2 * p1)
      + (-p0 + p2) * frac
      + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f2
      + (-p0 + 3 * p1 - 3 * p2 + p3) * f3);
  }
  function sampleSinc(buf, position, radius) {
    // 窗化 sinc（Lanczos 風格），品質最佳但較慢
    var r = radius || 8;
    var center = Math.floor(position);
    var sum = 0;
    var weightSum = 0;
    for (var i = center - r + 1; i <= center + r; i++) {
      if (i < 0 || i >= buf.length) continue;
      var x = position - i;
      if (Math.abs(x) < 1e-9) {
        sum += buf[i];
        weightSum += 1;
        continue;
      }
      var sinc = Math.sin(Math.PI * x) / (Math.PI * x);
      var window = 0.5 + 0.5 * Math.cos(Math.PI * x / r);
      var w = sinc * window;
      sum += buf[i] * w;
      weightSum += w;
    }
    return weightSum !== 0 ? sum / weightSum * (weightSum > 0 ? 1 : 1) : 0;
  }
  function sampleAt(buf, position, method) {
    if (method === 'cubic') return sampleCubic(buf, position);
    if (method === 'sinc') return sampleSinc(buf, position, 8);
    if (method === 'nearest') {
      var idx = Math.round(position);
      return idx < 0 || idx >= buf.length ? 0 : buf[idx];
    }
    return sampleLinear(buf, position);
  }
  // 以重取樣改變音高：semitones 正值升高（長度變短）
  function pitchShift(buf, semitones, method) {
    var ratio = semitoneRatio(semitones);
    var outLength = Math.max(1, Math.floor(buf.length / ratio));
    var out = new Float32Array(outLength);
    // 升音高時先低通防混疊
    var source = buf;
    if (ratio > 1.4) {
      source = Float32Array.from(buf);
      onePoleLowpass(source, 44100, 16000 / ratio);
    }
    for (var i = 0; i < outLength; i++) {
      out[i] = sampleAt(source, i * ratio, method || 'cubic');
    }
    return sanitize(out);
  }
  function pitchShiftByRatio(buf, ratio, method) {
    return pitchShift(buf, 12 * Math.log2(Math.max(0.01, ratio)), method);
  }
  // 任意取樣率轉換
  function resampleRate(buf, fromRate, toRate, method) {
    if (fromRate === toRate) return Float32Array.from(buf);
    var ratio = fromRate / toRate;
    var outLength = Math.max(1, Math.floor(buf.length / ratio));
    var out = new Float32Array(outLength);
    for (var i = 0; i < outLength; i++) {
      out[i] = sampleAt(buf, i * ratio, method || 'cubic');
    }
    return sanitize(out);
  }
  // OLA 顆粒時間伸縮：factor > 1 變長（不改音高）
  function timeStretch(buf, factor, options) {
    var opts = options || {};
    var grainSize = opts.grainSize || 2048;
    var synthesisHop = Math.round(grainSize / 4);
    var analysisHop = synthesisHop / Math.max(0.1, factor);
    var outLength = Math.max(1, Math.round(buf.length * factor));
    var out = new Float32Array(outLength + grainSize);
    var windowSum = new Float32Array(out.length);
    var window = new Float32Array(grainSize);
    for (var w = 0; w < grainSize; w++) {
      window[w] = 0.5 - 0.5 * Math.cos(2 * Math.PI * w / (grainSize - 1));
    }
    var analysisPos = 0;
    var synthesisPos = 0;
    while (analysisPos + grainSize <= buf.length
      && synthesisPos + grainSize <= out.length) {
      var start = Math.round(analysisPos);
      for (var i = 0; i < grainSize; i++) {
        out[synthesisPos + i] += buf[start + i] * window[i];
        windowSum[synthesisPos + i] += window[i];
      }
      analysisPos += analysisHop;
      synthesisPos += synthesisHop;
    }
    for (var j = 0; j < out.length; j++) {
      if (windowSum[j] > 1e-6) out[j] /= windowSum[j];
    }
    return sanitize(out.slice(0, outLength));
  }
  // WSOLA：以波形相似度對齊顆粒，減少相位抵消
  function timeStretchWsola(buf, factor, options) {
    var opts = options || {};
    var grainSize = opts.grainSize || 1024;
    var synthesisHop = Math.round(grainSize / 2);
    var analysisHop = synthesisHop / Math.max(0.1, factor);
    var tolerance = Math.round(grainSize / 2);
    var outLength = Math.max(1, Math.round(buf.length * factor));
    var out = new Float32Array(outLength + grainSize);
    var window = new Float32Array(grainSize);
    for (var w = 0; w < grainSize; w++) {
      window[w] = 0.5 - 0.5 * Math.cos(2 * Math.PI * w / (grainSize - 1));
    }
    var analysisPos = 0;
    var synthesisPos = 0;
    var overlap = grainSize - synthesisHop;
    while (synthesisPos + grainSize <= out.length) {
      var nominal = Math.round(analysisPos);
      var bestOffset = 0;
      if (synthesisPos > 0 && nominal + overlap < buf.length) {
        var bestScore = -Infinity;
        for (var off = -tolerance; off <= tolerance; off += 4) {
          var candidate = nominal + off;
          if (candidate < 0 || candidate + overlap >= buf.length) continue;
          var score = 0;
          for (var k = 0; k < overlap; k += 4) {
            score += buf[candidate + k] * out[synthesisPos + k];
          }
          if (score > bestScore) {
            bestScore = score;
            bestOffset = off;
          }
        }
      }
      var start = clamp(nominal + bestOffset, 0, Math.max(0, buf.length - grainSize));
      for (var i = 0; i < grainSize; i++) {
        var srcIdx = start + i;
        var sample = srcIdx < buf.length ? buf[srcIdx] : 0;
        out[synthesisPos + i] += sample * window[i];
      }
      analysisPos += analysisHop;
      synthesisPos += synthesisHop;
      if (analysisPos > buf.length) break;
    }
    // OLA 正規化近似：除以窗重疊增益
    scaleBuf(out, 1 / 1.0);
    return sanitize(out.slice(0, outLength));
  }
  // 音高位移但保持長度（伸縮 + 重取樣組合）
  function pitchShiftPreserveLength(buf, semitones, method) {
    var ratio = semitoneRatio(semitones);
    if (Math.abs(semitones) < 0.01) return Float32Array.from(buf);
    var stretched = timeStretch(buf, ratio, { grainSize: 1024 });
    var shifted = pitchShift(stretched, semitones, method || 'cubic');
    if (shifted.length === buf.length) return shifted;
    var out = new Float32Array(buf.length);
    out.set(shifted.subarray(0, Math.min(buf.length, shifted.length)));
    return out;
  }

  // ---------------------------------------------------------------
  // 取樣編輯：基本操作（皆回傳新緩衝，不改原稿）
  // ---------------------------------------------------------------
  function reverseBuffer(buf) {
    var out = new Float32Array(buf.length);
    for (var i = 0; i < buf.length; i++) out[i] = buf[buf.length - 1 - i];
    return out;
  }
  function normalizeBuffer(buf, targetPeak) {
    var out = Float32Array.from(buf);
    var peak = peakOf(out);
    if (peak > 1e-9) scaleBuf(out, (targetPeak || 0.95) / peak);
    return out;
  }
  function normalizeRms(buf, targetRms) {
    var out = Float32Array.from(buf);
    var rms = rmsOf(out);
    if (rms > 1e-9) scaleBuf(out, (targetRms || 0.18) / rms);
    return sanitize(out);
  }
  function applyGainDb(buf, gainDb) {
    return scaleBuf(Float32Array.from(buf), dbToGain(gainDb));
  }
  function trimSilence(buf, sampleRate, thresholdDb, padMs) {
    var threshold = dbToGain(thresholdDb === undefined ? -50 : thresholdDb);
    var pad = Math.round((padMs || 5) / 1000 * sampleRate);
    var start = 0;
    while (start < buf.length && Math.abs(buf[start]) < threshold) start += 1;
    var end = buf.length - 1;
    while (end > start && Math.abs(buf[end]) < threshold) end -= 1;
    start = Math.max(0, start - pad);
    end = Math.min(buf.length - 1, end + pad);
    if (end <= start) return Float32Array.from(buf);
    return buf.slice(start, end + 1);
  }
  function cropBuffer(buf, startSample, endSample) {
    var start = clamp(Math.round(startSample), 0, buf.length);
    var end = clamp(Math.round(endSample), start, buf.length);
    return buf.slice(start, end);
  }
  function fadeIn(buf, sampleRate, seconds, curve) {
    var out = Float32Array.from(buf);
    var n = Math.min(out.length, Math.round(seconds * sampleRate));
    for (var i = 0; i < n; i++) {
      var t = i / Math.max(1, n);
      var gain = curve === 'exp' ? t * t : curve === 'cos' ? 0.5 - 0.5 * Math.cos(Math.PI * t) : t;
      out[i] *= gain;
    }
    return out;
  }
  function fadeOut(buf, sampleRate, seconds, curve) {
    var out = Float32Array.from(buf);
    var n = Math.min(out.length, Math.round(seconds * sampleRate));
    for (var i = 0; i < n; i++) {
      var t = i / Math.max(1, n);
      var gain = curve === 'exp' ? (1 - t) * (1 - t)
        : curve === 'cos' ? 0.5 + 0.5 * Math.cos(Math.PI * t) : 1 - t;
      out[out.length - n + i] *= gain;
    }
    return out;
  }
  function removeDcOffset(buf) {
    var out = Float32Array.from(buf);
    var mean = 0;
    for (var i = 0; i < out.length; i++) mean += out[i];
    mean /= Math.max(1, out.length);
    for (var j = 0; j < out.length; j++) out[j] -= mean;
    return out;
  }
  function invertPhase(buf) {
    return scaleBuf(Float32Array.from(buf), -1);
  }
  function mixBuffers(buffers, gains) {
    var length = buffers.reduce(function (m, b) { return Math.max(m, b.length); }, 0);
    var out = new Float32Array(length);
    buffers.forEach(function (buf, idx) {
      var gain = gains && gains[idx] !== undefined ? gains[idx] : 1;
      for (var i = 0; i < buf.length; i++) out[i] += buf[i] * gain;
    });
    return sanitize(out);
  }
  function concatBuffers(buffers, crossfadeSamples) {
    var fade = crossfadeSamples || 0;
    var total = buffers.reduce(function (s, b) { return s + b.length; }, 0)
      - fade * Math.max(0, buffers.length - 1);
    var out = new Float32Array(Math.max(0, total));
    var cursor = 0;
    buffers.forEach(function (buf, idx) {
      var start = idx === 0 ? 0 : cursor - fade;
      for (var i = 0; i < buf.length; i++) {
        var pos = start + i;
        if (pos < 0 || pos >= out.length) continue;
        if (idx > 0 && i < fade) {
          var t = i / fade;
          out[pos] = out[pos] * (1 - t) + buf[i] * t;
        } else {
          out[pos] += buf[i];
        }
      }
      cursor = start + buf.length;
    });
    return sanitize(out);
  }
  function applyFilter(buf, sampleRate, type, freq, q, gainDb) {
    var out = Float32Array.from(buf);
    filterInPlace(out, sampleRate, type, freq, q || 0.707, gainDb || 0);
    return sanitize(out);
  }
  // 時變濾波掃動（cutoff 從 from 到 to 指數變化）
  function filterSweep(buf, sampleRate, type, fromFreq, toFreq, q) {
    var out = Float32Array.from(buf);
    var blockSize = 256;
    var state = { x1: 0, x2: 0, y1: 0, y2: 0 };
    for (var start = 0; start < out.length; start += blockSize) {
      var pos = start / Math.max(1, out.length);
      var freq = fromFreq * Math.pow(toFreq / fromFreq, pos);
      var coeffs = biquadCoeffs(type, sampleRate, freq, q || 0.9, 0);
      var end = Math.min(out.length, start + blockSize);
      for (var i = start; i < end; i++) {
        var x = out[i];
        var y = coeffs.b0 * x + coeffs.b1 * state.x1 + coeffs.b2 * state.x2
          - coeffs.a1 * state.y1 - coeffs.a2 * state.y2;
        state.x2 = state.x1; state.x1 = x;
        state.y2 = state.y1; state.y1 = y;
        out[i] = y;
      }
    }
    return sanitize(out);
  }
  function bitCrush(buf, bits, downsampleFactor) {
    var out = new Float32Array(buf.length);
    var levels = Math.pow(2, clamp(Math.round(bits || 8), 1, 16));
    var hold = Math.max(1, Math.round(downsampleFactor || 1));
    var held = 0;
    for (var i = 0; i < buf.length; i++) {
      if (i % hold === 0) held = Math.round(buf[i] * levels) / levels;
      out[i] = held;
    }
    return out;
  }
  function applyDrive(buf, drive, tone) {
    var out = new Float32Array(buf.length);
    var k = 1 + clamp01(drive) * 9;
    for (var i = 0; i < buf.length; i++) {
      out[i] = Math.tanh(buf[i] * k) / Math.tanh(k * 0.75);
    }
    if (tone !== undefined) {
      onePoleLowpass(out, 44100, 900 + clamp01(tone) * 9000);
    }
    return sanitize(out);
  }
  // 零交越吸附：將位置移到最近的零交越點（避免剪輯爆音）
  function snapToZeroCrossing(buf, position, searchRadius) {
    var radius = searchRadius || 512;
    var center = clamp(Math.round(position), 0, buf.length - 1);
    var best = center;
    var bestDist = Infinity;
    for (var i = Math.max(1, center - radius);
      i < Math.min(buf.length, center + radius); i++) {
      var crossed = (buf[i - 1] >= 0 && buf[i] < 0)
        || (buf[i - 1] < 0 && buf[i] >= 0);
      if (crossed && Math.abs(i - center) < bestDist) {
        bestDist = Math.abs(i - center);
        best = i;
      }
    }
    return best;
  }
  // 波形峰值（供顯示）：回傳 [{min, max}] 或單純峰值陣列
  function waveformPeaks(buf, points, detailed) {
    var count = points || 256;
    var per = Math.max(1, Math.floor(buf.length / count));
    var out = [];
    for (var i = 0; i < count; i++) {
      var start = i * per;
      var end = Math.min(buf.length, start + per);
      var min = 0;
      var max = 0;
      var sumSquares = 0;
      for (var j = start; j < end; j++) {
        if (buf[j] < min) min = buf[j];
        if (buf[j] > max) max = buf[j];
        sumSquares += buf[j] * buf[j];
      }
      if (detailed) {
        out.push({
          min: min, max: max,
          rms: end > start ? Math.sqrt(sumSquares / (end - start)) : 0
        });
      } else {
        out.push(Math.max(Math.abs(min), Math.abs(max)));
      }
    }
    return out;
  }
  function bufferStats(buf, sampleRate) {
    var peak = peakOf(buf);
    var rms = rmsOf(buf);
    var mean = 0;
    for (var i = 0; i < buf.length; i++) mean += buf[i];
    mean /= Math.max(1, buf.length);
    return {
      samples: buf.length,
      duration: buf.length / sampleRate,
      peak: peak,
      peakDb: gainToDb(peak),
      rms: rms,
      rmsDb: gainToDb(rms),
      dcOffset: mean,
      isSilent: peak < 0.0005
    };
  }

  // ---------------------------------------------------------------
  // 切片：等分與瞬態偵測
  // ---------------------------------------------------------------
  function sliceEqual(buf, sliceCount, options) {
    var opts = options || {};
    var count = Math.max(1, Math.round(sliceCount));
    var slices = [];
    var per = Math.floor(buf.length / count);
    for (var i = 0; i < count; i++) {
      var start = i * per;
      var end = i === count - 1 ? buf.length : (i + 1) * per;
      if (opts.snapZeroCrossing && i > 0) {
        start = snapToZeroCrossing(buf, start, 256);
      }
      slices.push({
        index: i,
        startSample: start,
        endSample: end,
        buffer: buf.slice(start, end)
      });
    }
    return slices;
  }
  function sliceByBeats(buf, sampleRate, bpm, beatsPerSlice) {
    var sliceSeconds = (60 / bpm) * (beatsPerSlice || 1);
    var sliceSamples = Math.round(sliceSeconds * sampleRate);
    var count = Math.max(1, Math.ceil(buf.length / sliceSamples));
    var slices = [];
    for (var i = 0; i < count; i++) {
      var start = i * sliceSamples;
      var end = Math.min(buf.length, start + sliceSamples);
      slices.push({
        index: i, startSample: start, endSample: end,
        startBeat: i * (beatsPerSlice || 1),
        buffer: buf.slice(start, end)
      });
    }
    return slices;
  }
  // 瞬態偵測：短窗能量躍升 + 高頻含量變化
  function detectTransients(buf, sampleRate, options) {
    var opts = options || {};
    var hop = Math.round(sampleRate * (opts.hopMs || 5) / 1000);
    var windowSize = Math.round(sampleRate * (opts.windowMs || 12) / 1000);
    var sensitivity = opts.sensitivity === undefined ? 0.5 : opts.sensitivity;
    var minGapSamples = Math.round(sampleRate * (opts.minGapMs || 60) / 1000);
    var energies = [];
    var hfEnergies = [];
    for (var start = 0; start + windowSize <= buf.length; start += hop) {
      var sum = 0;
      var hfSum = 0;
      var prev = buf[start];
      for (var i = start; i < start + windowSize; i++) {
        sum += buf[i] * buf[i];
        var diff = buf[i] - prev;
        hfSum += diff * diff;
        prev = buf[i];
      }
      energies.push(Math.sqrt(sum / windowSize));
      hfEnergies.push(Math.sqrt(hfSum / windowSize));
    }
    var onsets = [0];
    var lastOnsetSample = 0;
    var thresholdScale = lerp(2.4, 1.25, clamp01(sensitivity));
    for (var k = 2; k < energies.length; k++) {
      var prevAvg = (energies[k - 1] + energies[k - 2]) / 2;
      var hfPrevAvg = (hfEnergies[k - 1] + hfEnergies[k - 2]) / 2;
      var energyJump = energies[k] > prevAvg * thresholdScale
        && energies[k] > 0.03;
      var hfJump = hfEnergies[k] > hfPrevAvg * (thresholdScale + 0.4)
        && hfEnergies[k] > 0.02;
      if (energyJump || hfJump) {
        var samplePos = k * hop;
        if (samplePos - lastOnsetSample >= minGapSamples) {
          // 回溯到能量最低點附近，貼近真實起點
          var refined = samplePos;
          var searchBack = Math.min(samplePos, Math.round(sampleRate * 0.02));
          var minVal = Infinity;
          for (var s = samplePos - searchBack; s < samplePos; s += 16) {
            var local = Math.abs(buf[s]);
            if (local < minVal) {
              minVal = local;
              refined = s;
            }
          }
          onsets.push(snapToZeroCrossing(buf, refined, 128));
          lastOnsetSample = samplePos;
        }
      }
    }
    return onsets;
  }
  function sliceByTransients(buf, sampleRate, options) {
    var onsets = detectTransients(buf, sampleRate, options);
    var slices = [];
    for (var i = 0; i < onsets.length; i++) {
      var start = onsets[i];
      var end = i + 1 < onsets.length ? onsets[i + 1] : buf.length;
      if (end - start < 64) continue;
      slices.push({
        index: slices.length,
        startSample: start,
        endSample: end,
        startSeconds: start / sampleRate,
        buffer: buf.slice(start, end)
      });
    }
    return slices;
  }
  // 將切片排成 Clip 音符（每片對應一個 MIDI 音高，方便鍵盤觸發）
  function slicesToClip(slices, options) {
    var opts = options || {};
    var basePitch = opts.basePitch || 60;
    var stepBeats = opts.stepBeats || 0.5;
    var notes = slices.map(function (slice, idx) {
      return {
        id: nextId('note'),
        pitch: basePitch + idx,
        start: idx * stepBeats,
        length: stepBeats * 0.95,
        velocity: 0.9,
        sliceIndex: idx
      };
    });
    return {
      id: nextId('clip'),
      name: opts.name || '切片片段',
      startBeat: 0,
      lengthBeats: Math.max(4, Math.ceil(notes.length * stepBeats / 4) * 4),
      notes: notes,
      loopCount: 1,
      muted: false
    };
  }
  // 重新排列切片（種子洗牌 / 反轉 / 旋轉）
  function rearrangeSlices(slices, mode, seed) {
    var order = slices.map(function (_, i) { return i; });
    if (mode === 'reverse') {
      order.reverse();
    } else if (mode === 'shuffle') {
      var rng = makeRng(seed || 13579);
      for (var i = order.length - 1; i > 0; i--) {
        var j = Math.floor(rng() * (i + 1));
        var tmp = order[i];
        order[i] = order[j];
        order[j] = tmp;
      }
    } else if (mode === 'rotate') {
      order.push(order.shift());
    } else if (mode === 'evenOdd') {
      var evens = order.filter(function (n) { return n % 2 === 0; });
      var odds = order.filter(function (n) { return n % 2 === 1; });
      order = evens.concat(odds);
    }
    return order.map(function (idx) { return slices[idx]; });
  }
  function joinSlices(slices, crossfadeSamples) {
    return concatBuffers(slices.map(function (s) { return s.buffer; }),
      crossfadeSamples || 0);
  }

  // ---------------------------------------------------------------
  // 循環點與交叉淡化循環
  // ---------------------------------------------------------------
  function findLoopPoints(buf, sampleRate, options) {
    // 在後半段找與起點波形最相似的位置作為循環終點
    var opts = options || {};
    var searchStart = Math.floor(buf.length * (opts.searchFrom || 0.5));
    var compareLength = Math.min(2048, Math.floor(buf.length * 0.1));
    var bestPos = buf.length;
    var bestScore = Infinity;
    var step = Math.max(1, Math.round(sampleRate * 0.002));
    for (var pos = searchStart; pos + compareLength < buf.length; pos += step) {
      var error = 0;
      for (var i = 0; i < compareLength; i += 4) {
        var diff = buf[pos + i] - buf[i];
        error += diff * diff;
      }
      // 偏好較長的循環
      var score = error * (1 - (pos / buf.length) * 0.15);
      if (score < bestScore) {
        bestScore = score;
        bestPos = pos;
      }
    }
    return {
      loopStart: 0,
      loopEnd: snapToZeroCrossing(buf, bestPos, 256),
      score: bestScore
    };
  }
  // 產生可無縫循環的緩衝：尾巴與頭部交叉淡化
  function makeSeamlessLoop(buf, sampleRate, fadeSeconds) {
    var out = Float32Array.from(buf);
    crossfadeLoopInPlace(out, sampleRate, fadeSeconds || 0.15);
    return out;
  }
  // 依循環點展開播放長度（離線渲染用）
  function renderLooped(buf, loopStart, loopEnd, totalSamples, crossfadeSamples) {
    var out = new Float32Array(totalSamples);
    var fade = crossfadeSamples || 0;
    var loopLength = Math.max(1, loopEnd - loopStart);
    for (var i = 0; i < totalSamples; i++) {
      if (i < loopEnd) {
        out[i] = buf[i] || 0;
      } else {
        var posInLoop = (i - loopEnd) % loopLength;
        var sample = buf[loopStart + posInLoop] || 0;
        if (fade > 0 && posInLoop < fade) {
          // 與循環尾巴交叉淡化
          var tailSample = buf[loopEnd - fade + posInLoop] || 0;
          var t = posInLoop / fade;
          sample = tailSample * (1 - t) + sample * t;
        }
        out[i] = sample;
      }
    }
    return sanitize(out);
  }

  // ---------------------------------------------------------------
  // 音高偵測（自相關）與速度估計
  // ---------------------------------------------------------------
  function detectPitch(buf, sampleRate, options) {
    var opts = options || {};
    var minFreq = opts.minFreq || 50;
    var maxFreq = opts.maxFreq || 1200;
    var minPeriod = Math.floor(sampleRate / maxFreq);
    var maxPeriod = Math.min(Math.floor(sampleRate / minFreq),
      Math.floor(buf.length / 2));
    if (maxPeriod <= minPeriod) return null;
    // 取能量最高的一段分析
    var segmentLength = Math.min(buf.length, sampleRate);
    var segment = buf.subarray(0, segmentLength);
    var correlations = new Float32Array(maxPeriod + 1);
    var bestPeriod = -1;
    var bestCorr = 0;
    for (var period = minPeriod; period <= maxPeriod; period++) {
      var sum = 0;
      var normA = 0;
      var normB = 0;
      var limit = segment.length - period;
      for (var i = 0; i < limit; i += 2) {
        sum += segment[i] * segment[i + period];
        normA += segment[i] * segment[i];
        normB += segment[i + period] * segment[i + period];
      }
      var corr = sum / Math.max(1e-12, Math.sqrt(normA * normB));
      correlations[period] = corr;
      if (corr > bestCorr) {
        bestCorr = corr;
        bestPeriod = period;
      }
    }
    if (bestPeriod < 0 || bestCorr < 0.35) return null;
    // 拋物線插值精修週期
    var refined = bestPeriod;
    if (bestPeriod > minPeriod && bestPeriod < maxPeriod) {
      var alpha = correlations[bestPeriod - 1];
      var beta = correlations[bestPeriod];
      var gamma = correlations[bestPeriod + 1];
      var denom = alpha - 2 * beta + gamma;
      if (denom !== 0) refined = bestPeriod + 0.5 * (alpha - gamma) / denom;
    }
    var freq = sampleRate / refined;
    var midi = freqToMidi(freq);
    return {
      frequency: freq,
      midi: midi,
      nearestNote: Math.round(midi),
      noteName: midiNoteName(Math.round(midi)),
      centsOff: Math.round((midi - Math.round(midi)) * 100),
      confidence: bestCorr
    };
  }
  function estimateTempo(buf, sampleRate) {
    var onsets = detectTransients(buf, sampleRate, { sensitivity: 0.45 });
    if (onsets.length < 3) return null;
    var intervals = [];
    for (var i = 1; i < onsets.length; i++) {
      intervals.push((onsets[i] - onsets[i - 1]) / sampleRate);
    }
    intervals.sort(function (a, b) { return a - b; });
    var median = intervals[Math.floor(intervals.length / 2)];
    if (median <= 0) return null;
    var bpm = 60 / median;
    while (bpm < 70) bpm *= 2;
    while (bpm > 180) bpm /= 2;
    return { bpm: Math.round(bpm * 10) / 10, onsetCount: onsets.length };
  }

  // ---------------------------------------------------------------
  // 取樣區域（Zone / Keygroup）與取樣器引擎
  // ---------------------------------------------------------------
  var zoneIdCounter = 1;
  function createZone(options) {
    var opts = options || {};
    zoneIdCounter += 1;
    return {
      id: opts.id || ('zone-' + zoneIdCounter),
      name: opts.name || ('區域 ' + zoneIdCounter),
      buffer: opts.buffer || null,          // Float32Array（單聲道）
      sampleRate: opts.sampleRate || 44100,
      rootNote: opts.rootNote === undefined ? 60 : opts.rootNote,
      keyLow: opts.keyLow === undefined ? 0 : opts.keyLow,
      keyHigh: opts.keyHigh === undefined ? 127 : opts.keyHigh,
      velLow: opts.velLow === undefined ? 0 : opts.velLow,
      velHigh: opts.velHigh === undefined ? 1 : opts.velHigh,
      roundRobinGroup: opts.roundRobinGroup || null,
      tuneCents: opts.tuneCents || 0,
      gainDb: opts.gainDb || 0,
      pan: opts.pan || 0,
      reverse: !!opts.reverse,
      loopEnabled: !!opts.loopEnabled,
      loopStart: opts.loopStart || 0,
      loopEnd: opts.loopEnd || 0,
      loopCrossfade: opts.loopCrossfade || 0,
      startOffset: opts.startOffset || 0,
      endOffset: opts.endOffset || 0,
      adsr: opts.adsr || { attack: 0.003, decay: 0.25, sustain: 0.75, release: 0.25 },
      filter: opts.filter || { type: 'lowpass', freq: 16000, q: 0.707, velocityToFreq: 0 },
      chokeGroup: opts.chokeGroup || null,
      oneShot: !!opts.oneShot,
      instrumentId: opts.instrumentId || null
    };
  }
  function zoneMatches(zone, note, velocity) {
    return note >= zone.keyLow && note <= zone.keyHigh
      && velocity >= zone.velLow && velocity <= zone.velHigh;
  }
  function createSampler(options) {
    var opts = options || {};
    var sampler = {
      id: nextId('sampler'),
      name: opts.name || '取樣器',
      zones: [],
      masterGainDb: opts.masterGainDb || 0,
      polyphony: opts.polyphony || 32,
      pitchBendRange: opts.pitchBendRange || 2,
      roundRobinCounters: {},
      activeVoices: []
    };
    sampler.addZone = function (zone) {
      sampler.zones.push(zone);
      return zone;
    };
    sampler.removeZone = function (zoneId) {
      sampler.zones = sampler.zones.filter(function (z) { return z.id !== zoneId; });
    };
    sampler.clearZones = function () { sampler.zones = []; };
    // 找出符合音高/力度的區域；round robin 群組輪流挑一個
    sampler.findZones = function (note, velocity) {
      var matched = sampler.zones.filter(function (z) {
        return zoneMatches(z, note, velocity);
      });
      var groups = {};
      var result = [];
      matched.forEach(function (zone) {
        if (!zone.roundRobinGroup) {
          result.push(zone);
          return;
        }
        if (!groups[zone.roundRobinGroup]) groups[zone.roundRobinGroup] = [];
        groups[zone.roundRobinGroup].push(zone);
      });
      Object.keys(groups).forEach(function (groupName) {
        var list = groups[groupName];
        var counter = sampler.roundRobinCounters[groupName] || 0;
        result.push(list[counter % list.length]);
        sampler.roundRobinCounters[groupName] = counter + 1;
      });
      return result;
    };
    // 離線渲染單音：回傳立體聲 {left, right}
    sampler.renderNote = function (note, velocity, seconds, sampleRate, renderOpts) {
      return renderSamplerNote(sampler, note, velocity, seconds, sampleRate, renderOpts);
    };
    sampler.keyRangeSummary = function () {
      return sampler.zones.map(function (z) {
        return {
          id: z.id, name: z.name,
          keys: midiNoteName(z.keyLow) + '–' + midiNoteName(z.keyHigh),
          root: midiNoteName(z.rootNote),
          velocity: Math.round(z.velLow * 127) + '–' + Math.round(z.velHigh * 127)
        };
      });
    };
    return sampler;
  }
  // 渲染單一區域到目標長度（音高位移、反轉、循環、包絡、濾波）
  function renderZone(zone, note, velocity, seconds, sampleRate, options) {
    var opts = options || {};
    if (!zone.buffer || !zone.buffer.length) return alloc(seconds, sampleRate);
    var source = zone.buffer;
    var start = clamp(zone.startOffset || 0, 0, source.length);
    var end = zone.endOffset > 0
      ? clamp(zone.endOffset, start, source.length) : source.length;
    var segment = source.slice(start, end);
    if (zone.reverse) segment = reverseBuffer(segment);
    if (zone.sampleRate !== sampleRate) {
      segment = resampleRate(segment, zone.sampleRate, sampleRate, 'cubic');
    }
    var semitones = (note - zone.rootNote) + (zone.tuneCents || 0) / 100
      + (opts.pitchBend || 0);
    var pitched = Math.abs(semitones) < 0.01
      ? segment : pitchShift(segment, semitones, opts.interpolation || 'cubic');
    var totalSamples = Math.max(1, Math.round(seconds * sampleRate));
    var out;
    if (zone.loopEnabled && zone.loopEnd > zone.loopStart) {
      var loopStart = Math.round(zone.loopStart
        * (pitched.length / Math.max(1, segment.length)));
      var loopEnd = Math.round(zone.loopEnd
        * (pitched.length / Math.max(1, segment.length)));
      loopEnd = clamp(loopEnd, loopStart + 1, pitched.length);
      out = renderLooped(pitched, loopStart, loopEnd, totalSamples,
        zone.loopCrossfade || 0);
    } else {
      out = new Float32Array(totalSamples);
      out.set(pitched.subarray(0, Math.min(totalSamples, pitched.length)));
    }
    // 區域濾波（力度可調截止）
    if (zone.filter && zone.filter.freq < 18000) {
      var freq = zone.filter.freq
        * (1 + (zone.filter.velocityToFreq || 0) * (velocity - 0.5) * 2);
      filterInPlace(out, sampleRate, zone.filter.type || 'lowpass',
        clamp(freq, 40, 18000), zone.filter.q || 0.707, 0);
    }
    if (!zone.oneShot && zone.adsr) {
      applyAdsr(out, sampleRate, zone.adsr);
    }
    var gain = dbToGain(zone.gainDb || 0)
      * (0.3 + 0.7 * Math.pow(clamp01(velocity), 1.25));
    scaleBuf(out, gain);
    return sanitize(out);
  }
  function renderSamplerNote(sampler, note, velocity, seconds, sampleRate, options) {
    var opts = options || {};
    var sr = sampleRate || 44100;
    var dur = seconds || 2;
    var totalSamples = Math.max(1, Math.round(dur * sr));
    var left = new Float32Array(totalSamples);
    var right = new Float32Array(totalSamples);
    var zones = sampler.findZones(note, velocity);
    zones.forEach(function (zone) {
      var mono = renderZone(zone, note, velocity, dur, sr, opts);
      var pan = clamp(zone.pan || 0, -1, 1);
      var angle = (pan + 1) * Math.PI / 4;
      var gainL = Math.cos(angle);
      var gainR = Math.sin(angle);
      for (var i = 0; i < totalSamples; i++) {
        left[i] += mono[i] * gainL;
        right[i] += mono[i] * gainR;
      }
    });
    var master = dbToGain(sampler.masterGainDb || 0);
    scaleBuf(left, master);
    scaleBuf(right, master);
    return { left: sanitize(left), right: sanitize(right), zonesUsed: zones.length };
  }
  // 離線渲染整個 Clip（音符排程 + choke + 複音上限）
  function renderSamplerClip(sampler, clip, options) {
    var opts = options || {};
    var sampleRate = opts.sampleRate || 44100;
    var bpm = opts.bpm || clip.bpm || 120;
    var secondsPerBeat = 60 / bpm;
    var loops = Math.max(1, clip.loopCount || 1);
    var totalBeats = (clip.lengthBeats || 4) * loops;
    var tail = opts.tailSeconds === undefined ? 1.2 : opts.tailSeconds;
    var totalSeconds = totalBeats * secondsPerBeat + tail;
    var frames = Math.ceil(totalSeconds * sampleRate);
    var left = new Float32Array(frames);
    var right = new Float32Array(frames);
    var events = [];
    for (var loop = 0; loop < loops; loop++) {
      clip.notes.forEach(function (n) {
        events.push({
          note: n.pitch,
          velocity: n.velocity,
          startSec: ((clip.startBeat || 0) + loop * clip.lengthBeats + n.start)
            * secondsPerBeat,
          durationSec: Math.max(0.08, n.length * secondsPerBeat)
        });
      });
    }
    events.sort(function (a, b) { return a.startSec - b.startSec; });
    // choke：同群組新音符截斷舊音符（以縮短渲染長度近似）
    var lastByChoke = {};
    events.forEach(function (ev) {
      var zones = sampler.zones.filter(function (z) {
        return zoneMatches(z, ev.note, ev.velocity) && z.chokeGroup;
      });
      zones.forEach(function (zone) {
        var prev = lastByChoke[zone.chokeGroup];
        if (prev && prev !== ev) {
          prev.renderSeconds = Math.min(
            prev.renderSeconds || prev.durationSec + 0.6,
            Math.max(0.02, ev.startSec - prev.startSec));
        }
        lastByChoke[zone.chokeGroup] = ev;
      });
    });
    events.forEach(function (ev) {
      var renderSeconds = ev.renderSeconds
        || (ev.durationSec + (opts.releaseTail === undefined ? 0.6 : opts.releaseTail));
      var rendered = renderSamplerNote(sampler, ev.note, ev.velocity,
        renderSeconds, sampleRate, opts);
      var offset = Math.round(ev.startSec * sampleRate);
      for (var i = 0; i < rendered.left.length; i++) {
        var idx = offset + i;
        if (idx < 0 || idx >= frames) continue;
        left[idx] += rendered.left[i];
        right[idx] += rendered.right[i];
      }
    });
    var master = opts.masterGain === undefined ? 0.9 : opts.masterGain;
    for (var f = 0; f < frames; f++) {
      left[f] = Math.tanh(left[f] * master * 1.15);
      right[f] = Math.tanh(right[f] * master * 1.15);
    }
    return { left: left, right: right, sampleRate: sampleRate, duration: totalSeconds };
  }

  // ---------------------------------------------------------------
  // 多重取樣建構：由程序化樂器產生跨音域/力度層的區域
  // ---------------------------------------------------------------
  function buildMultisample(instrumentId, options) {
    var opts = options || {};
    var inst = INSTRUMENTS[instrumentId];
    if (!inst) throw new Error('未知樂器音色：' + instrumentId);
    var sampleRate = opts.sampleRate || 44100;
    var keyLow = opts.keyLow === undefined ? 36 : opts.keyLow;
    var keyHigh = opts.keyHigh === undefined ? 96 : opts.keyHigh;
    var rootStep = opts.rootStep || 6; // 每 6 半音一個根音
    var velocityLayers = opts.velocityLayers || [0.45, 0.75, 1];
    var seconds = opts.seconds || inst.defaults.seconds;
    var sampler = createSampler({ name: opts.name || inst.name });
    var roots = [];
    for (var root = keyLow; root <= keyHigh; root += rootStep) roots.push(root);
    if (roots[roots.length - 1] !== keyHigh) roots.push(keyHigh);
    roots.forEach(function (rootNote, rootIdx) {
      var zoneKeyLow = rootIdx === 0 ? keyLow
        : Math.floor((roots[rootIdx - 1] + rootNote) / 2) + 1;
      var zoneKeyHigh = rootIdx === roots.length - 1 ? keyHigh
        : Math.floor((rootNote + roots[rootIdx + 1]) / 2);
      velocityLayers.forEach(function (vel, velIdx) {
        var velLow = velIdx === 0 ? 0
          : (velocityLayers[velIdx - 1] + vel) / 2;
        var velHigh = velIdx === velocityLayers.length - 1 ? 1
          : (vel + velocityLayers[velIdx + 1]) / 2;
        var buffer = renderInstrument(instrumentId, rootNote, vel,
          seconds, sampleRate, opts.params || {});
        sampler.addZone(createZone({
          name: inst.name + ' ' + midiNoteName(rootNote)
            + ' 力度' + Math.round(vel * 127),
          buffer: buffer,
          sampleRate: sampleRate,
          rootNote: rootNote,
          keyLow: zoneKeyLow,
          keyHigh: zoneKeyHigh,
          velLow: velLow,
          velHigh: velHigh,
          instrumentId: instrumentId,
          adsr: opts.adsr || defaultAdsrFor(instrumentId),
          loopEnabled: !!opts.loopEnabled,
          loopStart: Math.round(buffer.length * 0.35),
          loopEnd: Math.round(buffer.length * 0.92),
          loopCrossfade: Math.round(sampleRate * 0.08)
        }));
      });
    });
    sampler.instrumentId = instrumentId;
    return sampler;
  }
  function defaultAdsrFor(instrumentId) {
    var sustained = ['strings', 'choir', 'synthPad', 'organ', 'flute', 'brass'];
    if (sustained.indexOf(instrumentId) >= 0) {
      return { attack: 0.08, decay: 0.3, sustain: 0.85, release: 0.4 };
    }
    return { attack: 0.003, decay: 0.4, sustain: 0.55, release: 0.35 };
  }
  // 切片取樣器：每片對應一個琴鍵（MPC 風格）
  function buildSliceSampler(buf, sampleRate, options) {
    var opts = options || {};
    var slices = opts.mode === 'equal'
      ? sliceEqual(buf, opts.sliceCount || 16, { snapZeroCrossing: true })
      : sliceByTransients(buf, sampleRate, opts);
    var basePitch = opts.basePitch || 60;
    var sampler = createSampler({ name: opts.name || '切片取樣器' });
    slices.forEach(function (slice, idx) {
      sampler.addZone(createZone({
        name: '切片 ' + (idx + 1),
        buffer: fadeOut(slice.buffer, sampleRate, 0.004),
        sampleRate: sampleRate,
        rootNote: basePitch + idx,
        keyLow: basePitch + idx,
        keyHigh: basePitch + idx,
        oneShot: opts.oneShot !== false,
        chokeGroup: opts.choke ? 'slices' : null
      }));
    });
    sampler.slices = slices;
    return sampler;
  }
  // Round robin 建構：同音高多個變化版本
  function buildRoundRobin(instrumentId, note, variations, options) {
    var opts = options || {};
    var sampleRate = opts.sampleRate || 44100;
    var sampler = createSampler({ name: opts.name || 'Round Robin' });
    for (var i = 0; i < (variations || 4); i++) {
      var params = Object.assign({}, opts.params || {}, {
        seed: (opts.seed || 1000) + i * 7919
      });
      var buffer = renderInstrument(instrumentId, note, 0.85,
        opts.seconds, sampleRate, params);
      // 微小音高/音色差異讓輪替更自然
      buffer = pitchShift(buffer, (i - variations / 2) * 0.04, 'cubic');
      sampler.addZone(createZone({
        name: '變化 ' + (i + 1),
        buffer: buffer,
        sampleRate: sampleRate,
        rootNote: note,
        keyLow: note - 6,
        keyHigh: note + 6,
        roundRobinGroup: 'main',
        instrumentId: instrumentId
      }));
    }
    return sampler;
  }

  // ---------------------------------------------------------------
  // 取樣庫註冊表（依需求生成、快取緩衝）
  // ---------------------------------------------------------------
  var library = {};
  var libraryCache = {};
  function registerLibraryItem(id, definition) {
    library[id] = Object.assign({ id: id }, definition);
    return library[id];
  }
  function listLibrary(category) {
    return Object.keys(library)
      .map(function (id) { return library[id]; })
      .filter(function (item) { return !category || item.category === category; });
  }
  // 取得取樣緩衝；首次呼叫時才生成（generated-on-demand）
  function getLibraryBuffer(id, sampleRate) {
    var item = library[id];
    if (!item) return null;
    var sr = sampleRate || 44100;
    var key = id + '@' + sr;
    if (libraryCache[key]) return libraryCache[key];
    var buffer;
    if (item.instrumentId) {
      buffer = renderInstrument(item.instrumentId, item.rootNote || 60,
        item.velocity || 0.85, item.seconds, sr, item.params || {});
    } else if (typeof item.generate === 'function') {
      buffer = item.generate(sr);
    } else {
      return null;
    }
    libraryCache[key] = buffer;
    return buffer;
  }
  function clearLibraryCache() { libraryCache = {}; }
  function libraryStats() {
    return {
      itemCount: Object.keys(library).length,
      cachedCount: Object.keys(libraryCache).length,
      categories: listLibrary().reduce(function (acc, item) {
        acc[item.category] = (acc[item.category] || 0) + 1;
        return acc;
      }, {})
    };
  }
  // 內建取樣庫項目
  [
    { id: 'piano-c4', name: '鋼琴 C4', category: '鍵盤', instrumentId: 'piano', rootNote: 60 },
    { id: 'piano-c3', name: '鋼琴 C3', category: '鍵盤', instrumentId: 'piano', rootNote: 48 },
    { id: 'piano-c5', name: '鋼琴 C5', category: '鍵盤', instrumentId: 'piano', rootNote: 72 },
    { id: 'epiano-c4', name: '電鋼琴 C4', category: '鍵盤', instrumentId: 'epiano', rootNote: 60 },
    { id: 'strings-c4', name: '弦樂 C4', category: '管弦', instrumentId: 'strings', rootNote: 60, seconds: 3.5 },
    { id: 'choir-a3', name: '合唱 A3', category: '人聲', instrumentId: 'choir', rootNote: 57, seconds: 3.5 },
    { id: 'brass-c4', name: '銅管 C4', category: '管弦', instrumentId: 'brass', rootNote: 60 },
    { id: 'guitar-e3', name: '吉他 E3', category: '吉他貝斯', instrumentId: 'guitar', rootNote: 52 },
    { id: 'bass-e2', name: '貝斯 E2', category: '吉他貝斯', instrumentId: 'bass', rootNote: 40 },
    { id: 'synthbass-c2', name: '合成貝斯 C2', category: '合成器', instrumentId: 'synthBass', rootNote: 36 },
    { id: 'pad-c4', name: '襯底 C4', category: '合成器', instrumentId: 'synthPad', rootNote: 60, seconds: 4 },
    { id: 'lead-a4', name: '主音 A4', category: '合成器', instrumentId: 'synthLead', rootNote: 69 },
    { id: 'bell-c6', name: '鐘聲 C6', category: '打擊旋律', instrumentId: 'bell', rootNote: 84 },
    { id: 'marimba-c5', name: '馬林巴 C5', category: '打擊旋律', instrumentId: 'marimba', rootNote: 72 },
    { id: 'vinyl-4s', name: '黑膠底噪 4 秒', category: '質感', instrumentId: 'vinylLoop', rootNote: 60, seconds: 4 },
    { id: 'rain-4s', name: '雨聲 4 秒', category: '質感', instrumentId: 'rain', rootNote: 60, seconds: 4 },
    { id: 'ocean-6s', name: '海浪 6 秒', category: '質感', instrumentId: 'ocean', rootNote: 60, seconds: 6 },
    { id: 'wind-5s', name: '風聲 5 秒', category: '質感', instrumentId: 'wind', rootNote: 60, seconds: 5 },
    { id: 'fire-5s', name: '壁爐 5 秒', category: '質感', instrumentId: 'fireplace', rootNote: 60, seconds: 5 }
  ].forEach(function (item) { registerLibraryItem(item.id, item); });
  // 產生式取樣：和弦、琶音、鼓循環等複合素材
  registerLibraryItem('chord-cmaj7', {
    name: 'C 大七和弦', category: '和弦', rootNote: 60,
    generate: function (sr) {
      var notes = [48, 55, 59, 64];
      var buffers = notes.map(function (n) {
        return renderInstrument('epiano', n, 0.7, 2.8, sr, {});
      });
      return mixBuffers(buffers, [0.8, 0.7, 0.7, 0.75]);
    }
  });
  registerLibraryItem('chord-amin9', {
    name: 'A 小九和弦', category: '和弦', rootNote: 57,
    generate: function (sr) {
      var notes = [45, 52, 55, 59, 64];
      var buffers = notes.map(function (n) {
        return renderInstrument('synthPad', n, 0.65, 4, sr, {});
      });
      return mixBuffers(buffers, [0.7, 0.6, 0.6, 0.55, 0.5]);
    }
  });
  registerLibraryItem('arp-cmaj', {
    name: 'C 大調琶音', category: '旋律', rootNote: 60,
    generate: function (sr) {
      var notes = [60, 64, 67, 72, 67, 64];
      var stepSamples = Math.round(sr * 0.22);
      var out = new Float32Array(stepSamples * notes.length + sr);
      notes.forEach(function (n, idx) {
        var buf = renderInstrument('pluckSynth', n, 0.8, 0.9, sr, {});
        for (var i = 0; i < buf.length && idx * stepSamples + i < out.length; i++) {
          out[idx * stepSamples + i] += buf[i] * 0.85;
        }
      });
      return sanitize(out);
    }
  });

  // ---------------------------------------------------------------
  // WAV 編解碼（16-bit PCM）
  // ---------------------------------------------------------------
  function encodeWav(channels, sampleRate) {
    var channelCount = channels.length;
    var frames = channels[0].length;
    var bytesPerSample = 2;
    var blockAlign = channelCount * bytesPerSample;
    var dataSize = frames * blockAlign;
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
    view.setUint16(22, channelCount, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, dataSize, true);
    var offset = 44;
    for (var f = 0; f < frames; f++) {
      for (var ch = 0; ch < channelCount; ch++) {
        var sample = clamp(channels[ch][f], -1, 1);
        view.setInt16(offset, Math.round(sample * 32767), true);
        offset += 2;
      }
    }
    return new Uint8Array(buffer);
  }
  function decodeWav(bytes) {
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    function readString(offset, length) {
      var str = '';
      for (var i = 0; i < length; i++) str += String.fromCharCode(view.getUint8(offset + i));
      return str;
    }
    if (readString(0, 4) !== 'RIFF' || readString(8, 4) !== 'WAVE') {
      throw new Error('不是有效的 WAV 檔案');
    }
    var channelCount = view.getUint16(22, true);
    var sampleRate = view.getUint32(24, true);
    var bitsPerSample = view.getUint16(34, true);
    // 尋找 data chunk
    var offset = 12;
    var dataOffset = -1;
    var dataSize = 0;
    while (offset + 8 <= bytes.length) {
      var chunkId = readString(offset, 4);
      var chunkSize = view.getUint32(offset + 4, true);
      if (chunkId === 'data') {
        dataOffset = offset + 8;
        dataSize = chunkSize;
        break;
      }
      offset += 8 + chunkSize + (chunkSize % 2);
    }
    if (dataOffset < 0) throw new Error('WAV 缺少 data 區塊');
    var bytesPerSample = bitsPerSample / 8;
    var frames = Math.floor(dataSize / (channelCount * bytesPerSample));
    var channels = [];
    for (var ch = 0; ch < channelCount; ch++) channels.push(new Float32Array(frames));
    for (var f = 0; f < frames; f++) {
      for (var c = 0; c < channelCount; c++) {
        var pos = dataOffset + (f * channelCount + c) * bytesPerSample;
        var value;
        if (bitsPerSample === 16) value = view.getInt16(pos, true) / 32768;
        else if (bitsPerSample === 8) value = (view.getUint8(pos) - 128) / 128;
        else if (bitsPerSample === 24) {
          var v = view.getUint8(pos) | (view.getUint8(pos + 1) << 8)
            | (view.getUint8(pos + 2) << 16);
          if (v & 0x800000) v -= 0x1000000;
          value = v / 8388608;
        } else if (bitsPerSample === 32) value = view.getFloat32(pos, true);
        else value = 0;
        channels[c][f] = value;
      }
    }
    return { channels: channels, sampleRate: sampleRate, frames: frames };
  }
  function monoToStereo(buf, pan) {
    var angle = (clamp(pan || 0, -1, 1) + 1) * Math.PI / 4;
    return {
      left: scaleBuf(Float32Array.from(buf), Math.cos(angle)),
      right: scaleBuf(Float32Array.from(buf), Math.sin(angle))
    };
  }
  function stereoToMono(left, right) {
    var out = new Float32Array(Math.min(left.length, right.length));
    for (var i = 0; i < out.length; i++) out[i] = (left[i] + right[i]) * 0.5;
    return out;
  }
  // 立體聲加寬：中側處理
  function stereoWiden(left, right, width) {
    var w = width === undefined ? 1.4 : width;
    var outL = new Float32Array(left.length);
    var outR = new Float32Array(right.length);
    for (var i = 0; i < left.length; i++) {
      var mid = (left[i] + right[i]) * 0.5;
      var side = (left[i] - right[i]) * 0.5;
      outL[i] = mid + side * w;
      outR[i] = mid - side * w;
    }
    return { left: sanitize(outL), right: sanitize(outR) };
  }
  // 偽立體聲：短延遲 + 梳狀，單聲道變寬
  function pseudoStereo(buf, sampleRate, delayMs) {
    var delaySamples = Math.round((delayMs || 9) / 1000 * sampleRate);
    var left = Float32Array.from(buf);
    var right = new Float32Array(buf.length);
    for (var i = 0; i < buf.length; i++) {
      right[i] = i >= delaySamples ? buf[i - delaySamples] * 0.92 : 0;
    }
    filterInPlace(right, sampleRate, 'lowpass', 9000, 0.5, 0);
    return { left: left, right: right };
  }

  // ---------------------------------------------------------------
  // 顆粒合成 / 凍結
  // ---------------------------------------------------------------
  function granularFreeze(buf, sampleRate, options) {
    var opts = options || {};
    var duration = opts.duration || 4;
    var grainMs = opts.grainMs || 90;
    var density = opts.density || 18; // 每秒顆粒數
    var position = clamp01(opts.position === undefined ? 0.4 : opts.position);
    var spread = opts.spread === undefined ? 0.08 : opts.spread;
    var rng = makeRng(opts.seed || 60606);
    var out = alloc(duration, sampleRate);
    var grainSamples = Math.round(grainMs / 1000 * sampleRate);
    var grainCount = Math.round(duration * density);
    var centerSample = Math.floor(position * Math.max(1, buf.length - grainSamples));
    for (var g = 0; g < grainCount; g++) {
      var outStart = Math.floor(rng() * Math.max(1, out.length - grainSamples));
      var srcOffset = Math.round((rng() - 0.5) * spread * buf.length);
      var srcStart = clamp(centerSample + srcOffset, 0,
        Math.max(0, buf.length - grainSamples));
      var pitchRatio = semitoneRatio((rng() - 0.5) * (opts.pitchSpread || 0.6));
      for (var i = 0; i < grainSamples; i++) {
        var windowGain = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / grainSamples);
        var sample = sampleLinear(buf, srcStart + i * pitchRatio);
        out[outStart + i] += sample * windowGain * 0.5;
      }
    }
    // 頭尾淡化
    fadeIn(out, sampleRate, 0.3, 'cos');
    var faded = fadeOut(out, sampleRate, 0.5, 'cos');
    return normalizeBuffer(faded, 0.85);
  }
  function granularScatter(buf, sampleRate, options) {
    // 將取樣打散重組（glitch 風格）
    var opts = options || {};
    var sliceMs = opts.sliceMs || 60;
    var sliceSamples = Math.round(sliceMs / 1000 * sampleRate);
    var slices = sliceEqual(buf, Math.max(2, Math.floor(buf.length / sliceSamples)));
    var rearranged = rearrangeSlices(slices, opts.mode || 'shuffle', opts.seed);
    var joined = joinSlices(rearranged, Math.round(sampleRate * 0.004));
    if (opts.reverseSome) {
      var rng = makeRng(opts.seed || 70707);
      var chunks = sliceEqual(joined, rearranged.length);
      chunks.forEach(function (chunk) {
        if (rng() > 0.6) chunk.buffer = reverseBuffer(chunk.buffer);
      });
      joined = joinSlices(chunks, Math.round(sampleRate * 0.003));
    }
    return joined;
  }

  // ---------------------------------------------------------------
  // 取樣效果：延遲、殘響（簡易）
  // ---------------------------------------------------------------
  function applyDelay(buf, sampleRate, options) {
    var opts = options || {};
    var delaySamples = Math.round((opts.delaySeconds || 0.375) * sampleRate);
    var feedback = clamp(opts.feedback === undefined ? 0.38 : opts.feedback, 0, 0.92);
    var mixAmt = clamp01(opts.mix === undefined ? 0.3 : opts.mix);
    var tailSamples = Math.round(sampleRate * (opts.tailSeconds || 1.5));
    var out = new Float32Array(buf.length + tailSamples);
    var delayLine = new Float32Array(Math.max(1, delaySamples));
    var idx = 0;
    var lpState = 0;
    for (var i = 0; i < out.length; i++) {
      var input = i < buf.length ? buf[i] : 0;
      var delayed = delayLine[idx];
      lpState += 0.35 * (delayed - lpState);
      delayLine[idx] = input + lpState * feedback;
      idx = (idx + 1) % delayLine.length;
      out[i] = input * (1 - mixAmt * 0.5) + delayed * mixAmt;
    }
    return sanitize(out);
  }
  function applyReverb(buf, sampleRate, options) {
    // Schroeder 殘響：平行梳狀 + 串聯全通
    var opts = options || {};
    var roomSize = clamp01(opts.roomSize === undefined ? 0.6 : opts.roomSize);
    var mixAmt = clamp01(opts.mix === undefined ? 0.28 : opts.mix);
    var tailSamples = Math.round(sampleRate * (opts.tailSeconds || 2));
    var out = new Float32Array(buf.length + tailSamples);
    var combDelays = [0.0297, 0.0371, 0.0411, 0.0437].map(function (d) {
      return Math.max(1, Math.round(d * sampleRate * (0.6 + roomSize)));
    });
    var feedback = 0.62 + roomSize * 0.3;
    var combs = combDelays.map(function (len) {
      return { buf: new Float32Array(len), idx: 0, lp: 0 };
    });
    var allpassDelays = [0.005, 0.0017].map(function (d) {
      return Math.max(1, Math.round(d * sampleRate));
    });
    var allpasses = allpassDelays.map(function (len) {
      return { buf: new Float32Array(len), idx: 0 };
    });
    for (var i = 0; i < out.length; i++) {
      var input = i < buf.length ? buf[i] : 0;
      var wet = 0;
      combs.forEach(function (comb) {
        var delayed = comb.buf[comb.idx];
        comb.lp += 0.28 * (delayed - comb.lp);
        comb.buf[comb.idx] = input * 0.5 + comb.lp * feedback;
        comb.idx = (comb.idx + 1) % comb.buf.length;
        wet += delayed;
      });
      wet /= combs.length;
      allpasses.forEach(function (ap) {
        var delayed = ap.buf[ap.idx];
        var value = wet + delayed * 0.5;
        ap.buf[ap.idx] = value;
        ap.idx = (ap.idx + 1) % ap.buf.length;
        wet = delayed - value * 0.5;
      });
      out[i] = input * (1 - mixAmt * 0.6) + wet * mixAmt * 1.3;
    }
    return sanitize(out);
  }
  function applyChorus(buf, sampleRate, options) {
    var opts = options || {};
    var rate = opts.rate || 0.8;
    var depthMs = opts.depthMs || 3.5;
    var mixAmt = clamp01(opts.mix === undefined ? 0.4 : opts.mix);
    var baseDelay = Math.round(0.012 * sampleRate);
    var depthSamples = depthMs / 1000 * sampleRate;
    var out = new Float32Array(buf.length);
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var mod = Math.sin(2 * Math.PI * rate * t) * depthSamples;
      var delayed = sampleLinear(buf, i - baseDelay - mod);
      out[i] = buf[i] * (1 - mixAmt * 0.5) + delayed * mixAmt;
    }
    return sanitize(out);
  }

  // ---------------------------------------------------------------
  // WebAudio 播放建構器（ctx 外部傳入，無 ctx 安全回傳 null）
  // ---------------------------------------------------------------
  function bufferToAudioBuffer(ctx, mono, sampleRate) {
    if (!ctx || typeof ctx.createBuffer !== 'function') return null;
    var buffer = ctx.createBuffer(1, mono.length, sampleRate || ctx.sampleRate);
    if (buffer.copyToChannel) buffer.copyToChannel(mono, 0);
    else buffer.getChannelData(0).set(mono);
    return buffer;
  }
  function stereoToAudioBuffer(ctx, left, right, sampleRate) {
    if (!ctx || typeof ctx.createBuffer !== 'function') return null;
    var buffer = ctx.createBuffer(2, left.length, sampleRate || ctx.sampleRate);
    if (buffer.copyToChannel) {
      buffer.copyToChannel(left, 0);
      buffer.copyToChannel(right, 1);
    } else {
      buffer.getChannelData(0).set(left);
      buffer.getChannelData(1).set(right);
    }
    return buffer;
  }
  // 播放單一取樣緩衝，支援音高/循環/包絡釋放
  function createSampleVoice(ctx, mono, sampleRate, options) {
    if (!ctx || typeof ctx.createBufferSource !== 'function') return null;
    var opts = options || {};
    var audioBuffer = bufferToAudioBuffer(ctx, mono, sampleRate);
    if (!audioBuffer) return null;
    var source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    if (opts.playbackRate) source.playbackRate.value = opts.playbackRate;
    if (opts.loop) {
      source.loop = true;
      if (opts.loopStart !== undefined) source.loopStart = opts.loopStart;
      if (opts.loopEnd !== undefined) source.loopEnd = opts.loopEnd;
    }
    var gain = ctx.createGain();
    gain.gain.value = opts.gain === undefined ? 1 : opts.gain;
    var tail = gain;
    if (typeof ctx.createStereoPanner === 'function' && opts.pan !== undefined) {
      var panner = ctx.createStereoPanner();
      panner.pan.value = clamp(opts.pan, -1, 1);
      gain.connect(panner);
      tail = panner;
    }
    source.connect(gain);
    tail.connect(opts.destination || ctx.destination);
    var started = false;
    return {
      source: source,
      gain: gain,
      start: function (when, offset) {
        if (started) return;
        started = true;
        source.start(when || ctx.currentTime, offset || 0);
      },
      release: function (when, releaseSeconds) {
        var t = when || ctx.currentTime;
        var rel = releaseSeconds || 0.25;
        try {
          gain.gain.cancelScheduledValues(t);
          gain.gain.setValueAtTime(gain.gain.value, t);
          gain.gain.exponentialRampToValueAtTime(0.0001, t + rel);
          source.stop(t + rel + 0.05);
        } catch (err) { /* 已停止忽略 */ }
      },
      stop: function (when) {
        try { source.stop(when || ctx.currentTime); } catch (err) { /* 忽略 */ }
      }
    };
  }
  // 取樣器即時播放器：noteOn/noteOff、複音管理、choke
  function createSamplerPlayer(ctx, sampler, options) {
    var opts = options || {};
    var destination = opts.destination || (ctx ? ctx.destination : null);
    var active = {}; // note -> [voice]
    var chokeActive = {};
    var audioBufferCache = {};
    function zoneAudioBuffer(zone) {
      if (audioBufferCache[zone.id]) return audioBufferCache[zone.id];
      var buffer = bufferToAudioBuffer(ctx, zone.buffer, zone.sampleRate);
      audioBufferCache[zone.id] = buffer;
      return buffer;
    }
    function noteOn(note, velocity, when) {
      if (!ctx) return [];
      var vel = velocity === undefined ? 0.85 : clamp01(velocity);
      var zones = sampler.findZones(note, vel);
      var voices = [];
      zones.forEach(function (zone) {
        if (!zone.buffer) return;
        var semitones = note - zone.rootNote + (zone.tuneCents || 0) / 100;
        var voice = createSampleVoice(ctx, zone.buffer, zone.sampleRate, {
          playbackRate: semitoneRatio(semitones),
          loop: zone.loopEnabled,
          loopStart: zone.loopStart / zone.sampleRate,
          loopEnd: zone.loopEnd > 0 ? zone.loopEnd / zone.sampleRate : undefined,
          gain: dbToGain(zone.gainDb || 0) * (0.3 + 0.7 * vel),
          pan: zone.pan || 0,
          destination: destination
        });
        if (!voice) return;
        if (zone.chokeGroup) {
          var prev = chokeActive[zone.chokeGroup];
          if (prev) prev.release(when || ctx.currentTime, 0.01);
          chokeActive[zone.chokeGroup] = voice;
        }
        voice.start(when, (zone.startOffset || 0) / zone.sampleRate);
        voices.push(voice);
      });
      if (!active[note]) active[note] = [];
      active[note] = active[note].concat(voices);
      // 複音上限：偷最舊的音
      var allNotes = Object.keys(active);
      var total = allNotes.reduce(function (s, n) { return s + active[n].length; }, 0);
      if (total > (sampler.polyphony || 32)) {
        var oldestNote = allNotes[0];
        (active[oldestNote] || []).forEach(function (v) { v.release(); });
        delete active[oldestNote];
      }
      return voices;
    }
    function noteOff(note, when) {
      var voices = active[note] || [];
      voices.forEach(function (voice) {
        voice.release(when || (ctx ? ctx.currentTime : 0), 0.3);
      });
      delete active[note];
    }
    return {
      noteOn: noteOn,
      noteOff: noteOff,
      allNotesOff: function () {
        Object.keys(active).forEach(function (note) { noteOff(Number(note)); });
      },
      activeNoteCount: function () { return Object.keys(active).length; },
      clearCache: function () { audioBufferCache = {}; },
      _zoneAudioBuffer: zoneAudioBuffer
    };
  }

  // ---------------------------------------------------------------
  // 和弦與旋律輔助
  // ---------------------------------------------------------------
  var CHORD_TYPES = {
    major: { name: '大三和弦', intervals: [0, 4, 7] },
    minor: { name: '小三和弦', intervals: [0, 3, 7] },
    dim: { name: '減三和弦', intervals: [0, 3, 6] },
    aug: { name: '增三和弦', intervals: [0, 4, 8] },
    maj7: { name: '大七和弦', intervals: [0, 4, 7, 11] },
    min7: { name: '小七和弦', intervals: [0, 3, 7, 10] },
    dom7: { name: '屬七和弦', intervals: [0, 4, 7, 10] },
    min9: { name: '小九和弦', intervals: [0, 3, 7, 10, 14] },
    maj9: { name: '大九和弦', intervals: [0, 4, 7, 11, 14] },
    sus4: { name: '掛四和弦', intervals: [0, 5, 7] },
    add9: { name: '加九和弦', intervals: [0, 4, 7, 14] }
  };
  function chordNotes(rootNote, chordType, inversion) {
    var def = CHORD_TYPES[chordType] || CHORD_TYPES.major;
    var notes = def.intervals.map(function (interval) {
      return rootNote + interval;
    });
    var inv = inversion || 0;
    for (var i = 0; i < inv && notes.length; i++) {
      notes.push(notes.shift() + 12);
    }
    return notes;
  }
  function renderChord(sampler, rootNote, chordType, options) {
    var opts = options || {};
    var sampleRate = opts.sampleRate || 44100;
    var seconds = opts.seconds || 2.5;
    var notes = chordNotes(rootNote, chordType, opts.inversion);
    var frames = Math.round(seconds * sampleRate);
    var left = new Float32Array(frames);
    var right = new Float32Array(frames);
    var strumSeconds = opts.strumSeconds || 0;
    notes.forEach(function (note, idx) {
      var rendered = renderSamplerNote(sampler, note,
        opts.velocity || 0.75, seconds, sampleRate, opts);
      var offset = Math.round(idx * strumSeconds * sampleRate);
      for (var i = 0; i < rendered.left.length; i++) {
        var pos = offset + i;
        if (pos >= frames) break;
        left[pos] += rendered.left[i] * 0.8;
        right[pos] += rendered.right[i] * 0.8;
      }
    });
    return { left: sanitize(left), right: sanitize(right), notes: notes };
  }
  var SCALES = {
    major: { name: '大調', intervals: [0, 2, 4, 5, 7, 9, 11] },
    minor: { name: '自然小調', intervals: [0, 2, 3, 5, 7, 8, 10] },
    pentatonicMajor: { name: '大調五聲', intervals: [0, 2, 4, 7, 9] },
    pentatonicMinor: { name: '小調五聲', intervals: [0, 3, 5, 7, 10] },
    blues: { name: '藍調', intervals: [0, 3, 5, 6, 7, 10] },
    dorian: { name: '多利安', intervals: [0, 2, 3, 5, 7, 9, 10] },
    mixolydian: { name: '混合利底亞', intervals: [0, 2, 4, 5, 7, 9, 10] },
    wholeTone: { name: '全音階', intervals: [0, 2, 4, 6, 8, 10] }
  };
  function scaleNotes(rootNote, scaleId, octaves) {
    var def = SCALES[scaleId] || SCALES.major;
    var notes = [];
    for (var oct = 0; oct < (octaves || 2); oct++) {
      def.intervals.forEach(function (interval) {
        notes.push(rootNote + oct * 12 + interval);
      });
    }
    notes.push(rootNote + (octaves || 2) * 12);
    return notes;
  }
  function snapNoteToScale(note, rootNote, scaleId) {
    var def = SCALES[scaleId] || SCALES.major;
    var pitchClass = ((note - rootNote) % 12 + 12) % 12;
    var best = def.intervals[0];
    var bestDist = Infinity;
    def.intervals.concat([12]).forEach(function (interval) {
      var dist = Math.abs(interval - pitchClass);
      if (dist < bestDist) {
        bestDist = dist;
        best = interval;
      }
    });
    return note - pitchClass + best;
  }

  // ---------------------------------------------------------------
  // 預設取樣器（快速上手）
  // ---------------------------------------------------------------
  var SAMPLER_PRESETS = [
    { id: 'grand-piano', name: '平台鋼琴', instrumentId: 'piano',
      options: { keyLow: 36, keyHigh: 96, rootStep: 6 } },
    { id: 'rhodes', name: '電鋼琴', instrumentId: 'epiano',
      options: { keyLow: 41, keyHigh: 89, rootStep: 6 } },
    { id: 'string-ensemble', name: '弦樂團', instrumentId: 'strings',
      options: { keyLow: 41, keyHigh: 89, rootStep: 8, loopEnabled: true } },
    { id: 'choir-pad', name: '合唱襯底', instrumentId: 'choir',
      options: { keyLow: 43, keyHigh: 84, rootStep: 8, loopEnabled: true } },
    { id: 'synth-pad', name: '合成襯底', instrumentId: 'synthPad',
      options: { keyLow: 36, keyHigh: 96, rootStep: 12, loopEnabled: true } },
    { id: 'finger-bass', name: '指彈貝斯', instrumentId: 'bass',
      options: { keyLow: 28, keyHigh: 60, rootStep: 4 } },
    { id: 'acid-bass', name: 'Acid 貝斯', instrumentId: 'synthBass',
      options: { keyLow: 28, keyHigh: 64, rootStep: 6 } },
    { id: 'nylon-guitar', name: '尼龍吉他', instrumentId: 'acousticGuitar',
      options: { keyLow: 40, keyHigh: 84, rootStep: 6 } },
    { id: 'music-box', name: '音樂盒', instrumentId: 'bell',
      options: { keyLow: 60, keyHigh: 96, rootStep: 6 } },
    { id: 'marimba', name: '馬林巴', instrumentId: 'marimba',
      options: { keyLow: 48, keyHigh: 96, rootStep: 6 } }
  ];
  function listSamplerPresets() {
    return SAMPLER_PRESETS.map(function (p) {
      return { id: p.id, name: p.name, instrumentId: p.instrumentId };
    });
  }
  function buildSamplerPreset(presetId, options) {
    var preset = null;
    SAMPLER_PRESETS.forEach(function (p) { if (p.id === presetId) preset = p; });
    if (!preset) throw new Error('未知取樣器預設：' + presetId);
    var merged = Object.assign({}, preset.options, options || {},
      { name: preset.name });
    return buildMultisample(preset.instrumentId, merged);
  }

  // ---------------------------------------------------------------
  // Track 工廠與序列化
  // ---------------------------------------------------------------
  function createSamplerTrack(options) {
    var opts = options || {};
    return {
      id: nextId('track'),
      name: opts.name || '取樣軌',
      type: 'sampler',
      instrumentId: opts.instrumentId || 'piano',
      presetId: opts.presetId || null,
      volume: opts.volume === undefined ? 0.85 : opts.volume,
      pan: opts.pan || 0,
      muted: false,
      solo: false,
      clips: opts.clips || [],
      adsr: opts.adsr || { attack: 0.005, decay: 0.3, sustain: 0.7, release: 0.3 },
      filter: opts.filter || { type: 'lowpass', freq: 14000, q: 0.707 },
      sends: opts.sends || { reverb: 0.2, delay: 0.08 }
    };
  }
  // 區域序列化：只存中繼資料與來源描述，緩衝可由 instrumentId 重新生成
  function serializeZone(zone) {
    return {
      id: zone.id,
      name: zone.name,
      sampleRate: zone.sampleRate,
      rootNote: zone.rootNote,
      keyLow: zone.keyLow,
      keyHigh: zone.keyHigh,
      velLow: zone.velLow,
      velHigh: zone.velHigh,
      roundRobinGroup: zone.roundRobinGroup,
      tuneCents: zone.tuneCents,
      gainDb: zone.gainDb,
      pan: zone.pan,
      reverse: zone.reverse,
      loopEnabled: zone.loopEnabled,
      loopStart: zone.loopStart,
      loopEnd: zone.loopEnd,
      adsr: zone.adsr,
      filter: zone.filter,
      chokeGroup: zone.chokeGroup,
      oneShot: zone.oneShot,
      instrumentId: zone.instrumentId,
      bufferSamples: zone.buffer ? zone.buffer.length : 0
    };
  }
  function deserializeZone(data, regenerate) {
    var zone = createZone(data);
    if (regenerate !== false && data.instrumentId && INSTRUMENTS[data.instrumentId]) {
      var seconds = data.bufferSamples
        ? data.bufferSamples / (data.sampleRate || 44100)
        : undefined;
      zone.buffer = renderInstrument(data.instrumentId, data.rootNote,
        (data.velLow + data.velHigh) / 2, seconds, data.sampleRate || 44100, {});
    }
    return zone;
  }
  function serializeSampler(sampler) {
    return {
      id: sampler.id,
      name: sampler.name,
      instrumentId: sampler.instrumentId || null,
      masterGainDb: sampler.masterGainDb,
      polyphony: sampler.polyphony,
      zones: sampler.zones.map(serializeZone)
    };
  }
  function deserializeSampler(data) {
    var sampler = createSampler({
      name: data.name,
      masterGainDb: data.masterGainDb,
      polyphony: data.polyphony
    });
    sampler.instrumentId = data.instrumentId || null;
    (data.zones || []).forEach(function (zoneData) {
      sampler.addZone(deserializeZone(zoneData, true));
    });
    return sampler;
  }
  function validateSampler(sampler) {
    var errors = [];
    if (!sampler || !Array.isArray(sampler.zones)) return ['取樣器結構不正確'];
    if (!sampler.zones.length) errors.push('取樣器沒有任何區域');
    sampler.zones.forEach(function (zone, idx) {
      if (zone.keyLow > zone.keyHigh) {
        errors.push('第 ' + idx + ' 個區域鍵盤範圍倒置');
      }
      if (zone.velLow > zone.velHigh) {
        errors.push('第 ' + idx + ' 個區域力度範圍倒置');
      }
      if (!zone.buffer || !zone.buffer.length) {
        errors.push('第 ' + idx + ' 個區域缺少取樣緩衝');
      }
      if (zone.loopEnabled && zone.loopEnd <= zone.loopStart) {
        errors.push('第 ' + idx + ' 個區域循環點不合法');
      }
    });
    return errors;
  }
  // 檢查鍵盤覆蓋是否有缺口
  function keyboardCoverage(sampler, keyLow, keyHigh) {
    var low = keyLow === undefined ? 21 : keyLow;
    var high = keyHigh === undefined ? 108 : keyHigh;
    var gaps = [];
    for (var note = low; note <= high; note++) {
      var covered = sampler.zones.some(function (z) {
        return note >= z.keyLow && note <= z.keyHigh;
      });
      if (!covered) gaps.push(note);
    }
    return {
      coveredCount: (high - low + 1) - gaps.length,
      totalCount: high - low + 1,
      gaps: gaps,
      gapNames: gaps.map(midiNoteName)
    };
  }
  function moduleStats() {
    return {
      instrumentCount: Object.keys(INSTRUMENTS).length,
      libraryCount: Object.keys(library).length,
      presetCount: SAMPLER_PRESETS.length,
      chordTypeCount: Object.keys(CHORD_TYPES).length,
      scaleCount: Object.keys(SCALES).length,
      categories: listInstruments().reduce(function (acc, inst) {
        acc[inst.category] = (acc[inst.category] || 0) + 1;
        return acc;
      }, {})
    };
  }


  // ---------------------------------------------------------------
  // 頻譜分析（FFT）與卷積殘響
  // ---------------------------------------------------------------
  function fftMagnitude(buf, fftSize) {
    var size = fftSize || 2048;
    // 取 2 的冪次
    var n = 1;
    while (n < size) n *= 2;
    var real = new Float64Array(n);
    var imag = new Float64Array(n);
    var copyLength = Math.min(buf.length, n);
    for (var i = 0; i < copyLength; i++) {
      var windowGain = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (copyLength - 1));
      real[i] = buf[i] * windowGain;
    }
    // 位元反轉
    var j = 0;
    for (var a = 1; a < n; a++) {
      var bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (a < j) {
        var tmpR = real[a]; real[a] = real[j]; real[j] = tmpR;
        var tmpI = imag[a]; imag[a] = imag[j]; imag[j] = tmpI;
      }
    }
    // 蝶形運算
    for (var len = 2; len <= n; len *= 2) {
      var angle = -2 * Math.PI / len;
      var wReal = Math.cos(angle);
      var wImag = Math.sin(angle);
      for (var start = 0; start < n; start += len) {
        var curReal = 1;
        var curImag = 0;
        var half = len / 2;
        for (var k = 0; k < half; k++) {
          var evenIdx = start + k;
          var oddIdx = start + k + half;
          var oddReal = real[oddIdx] * curReal - imag[oddIdx] * curImag;
          var oddImag = real[oddIdx] * curImag + imag[oddIdx] * curReal;
          real[oddIdx] = real[evenIdx] - oddReal;
          imag[oddIdx] = imag[evenIdx] - oddImag;
          real[evenIdx] += oddReal;
          imag[evenIdx] += oddImag;
          var nextReal = curReal * wReal - curImag * wImag;
          curImag = curReal * wImag + curImag * wReal;
          curReal = nextReal;
        }
      }
    }
    var magnitudes = new Float32Array(n / 2);
    for (var m = 0; m < n / 2; m++) {
      magnitudes[m] = Math.sqrt(real[m] * real[m] + imag[m] * imag[m]) / n;
    }
    return magnitudes;
  }
  function spectralCentroid(buf, sampleRate, fftSize) {
    var mags = fftMagnitude(buf, fftSize || 2048);
    var weighted = 0;
    var total = 0;
    var binHz = sampleRate / (mags.length * 2);
    for (var i = 0; i < mags.length; i++) {
      weighted += mags[i] * i * binHz;
      total += mags[i];
    }
    return total > 0 ? weighted / total : 0;
  }
  function dominantFrequency(buf, sampleRate, fftSize) {
    var mags = fftMagnitude(buf, fftSize || 4096);
    var bestBin = 1;
    for (var i = 2; i < mags.length; i++) {
      if (mags[i] > mags[bestBin]) bestBin = i;
    }
    return bestBin * sampleRate / (mags.length * 2);
  }
  // 產生指數衰減噪聲脈衝響應（大廳/房間/板式）
  function generateImpulseResponse(sampleRate, options) {
    var opts = options || {};
    var seconds = opts.seconds || 1.8;
    var decay = opts.decay || 3.2;
    var buf = alloc(seconds, sampleRate);
    var rng = makeRng(opts.seed || 112358);
    var lp = 0;
    var damping = opts.damping === undefined ? 0.32 : opts.damping;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var noise = rng() * 2 - 1;
      var coef = clamp(0.55 - damping * clamp01(t / seconds) * 0.45, 0.04, 0.9);
      lp += coef * (noise - lp);
      buf[i] = lp * Math.exp(-decay * t) * 1.6;
    }
    return sanitize(buf);
  }
  // 直接卷積（短 IR 適用；長 IR 建議用頻域，此處以區塊截斷保護效能）
  function convolve(buf, impulse, options) {
    var opts = options || {};
    var mixAmt = clamp01(opts.mix === undefined ? 0.3 : opts.mix);
    var maxImpulse = opts.maxImpulseSamples || 16384;
    var ir = impulse.length > maxImpulse
      ? impulse.subarray(0, maxImpulse) : impulse;
    var outLength = buf.length + ir.length;
    var out = new Float32Array(outLength);
    for (var i = 0; i < buf.length; i++) {
      if (Math.abs(buf[i]) < 0.0004) continue;
      for (var j = 0; j < ir.length; j++) {
        out[i + j] += buf[i] * ir[j];
      }
    }
    var result = new Float32Array(outLength);
    for (var k = 0; k < outLength; k++) {
      var dry = k < buf.length ? buf[k] : 0;
      result[k] = dry * (1 - mixAmt * 0.5) + out[k] * mixAmt * 0.55;
    }
    return sanitize(result);
  }
  function applyConvolutionReverb(buf, sampleRate, options) {
    var opts = options || {};
    var ir = generateImpulseResponse(sampleRate, {
      seconds: opts.seconds || 1.6,
      decay: opts.decay || 3.4,
      damping: opts.damping,
      seed: opts.seed
    });
    return convolve(buf, ir, { mix: opts.mix });
  }


  function estimateBrightness(buf, sampleRate) {
    var centroid = spectralCentroid(buf, sampleRate, 2048);
    return {
      centroidHz: Math.round(centroid),
      brightness: clamp01(centroid / 8000),
      label: centroid < 900 ? '溫暖' : centroid < 2400 ? '均衡' : '明亮'
    };
  }

  // ---------------------------------------------------------------
  // 匯出
  // ---------------------------------------------------------------
  KOS.daw.sampler = {
    INSTRUMENTS: INSTRUMENTS,
    CHORD_TYPES: CHORD_TYPES,
    SCALES: SCALES,
    SAMPLER_PRESETS: SAMPLER_PRESETS,
    listInstruments: listInstruments,
    renderInstrument: renderInstrument,
    // 個別樂器渲染器
    renderPiano: renderPiano,
    renderEPiano: renderEPiano,
    renderStrings: renderStrings,
    renderBrass: renderBrass,
    renderGuitar: renderGuitar,
    renderAcousticGuitar: renderAcousticGuitar,
    renderBass: renderBass,
    renderSynthBass: renderSynthBass,
    renderChoir: renderChoir,
    renderBell: renderBell,
    renderMarimba: renderMarimba,
    renderVibraphone: renderVibraphone,
    renderOrgan: renderOrgan,
    renderFlute: renderFlute,
    renderHarp: renderHarp,
    renderSynthPad: renderSynthPad,
    renderSynthLead: renderSynthLead,
    renderPluckSynth: renderPluckSynth,
    renderHarpsichord: renderHarpsichord,
    renderVinylLoop: renderVinylLoop,
    renderRain: renderRain,
    renderOcean: renderOcean,
    renderWind: renderWind,
    renderFireplace: renderFireplace,
    // 編輯
    sampleAt: sampleAt,
    sampleLinear: sampleLinear,
    sampleCubic: sampleCubic,
    sampleSinc: sampleSinc,
    pitchShift: pitchShift,
    pitchShiftByRatio: pitchShiftByRatio,
    pitchShiftPreserveLength: pitchShiftPreserveLength,
    resampleRate: resampleRate,
    timeStretch: timeStretch,
    timeStretchWsola: timeStretchWsola,
    reverseBuffer: reverseBuffer,
    normalizeBuffer: normalizeBuffer,
    normalizeRms: normalizeRms,
    applyGainDb: applyGainDb,
    trimSilence: trimSilence,
    cropBuffer: cropBuffer,
    fadeIn: fadeIn,
    fadeOut: fadeOut,
    removeDcOffset: removeDcOffset,
    invertPhase: invertPhase,
    mixBuffers: mixBuffers,
    concatBuffers: concatBuffers,
    applyFilter: applyFilter,
    filterSweep: filterSweep,
    bitCrush: bitCrush,
    applyDrive: applyDrive,
    applyAdsr: applyAdsr,
    adsrValue: adsrValue,
    snapToZeroCrossing: snapToZeroCrossing,
    waveformPeaks: waveformPeaks,
    bufferStats: bufferStats,
    // 切片與循環
    sliceEqual: sliceEqual,
    sliceByBeats: sliceByBeats,
    detectTransients: detectTransients,
    sliceByTransients: sliceByTransients,
    slicesToClip: slicesToClip,
    rearrangeSlices: rearrangeSlices,
    joinSlices: joinSlices,
    findLoopPoints: findLoopPoints,
    makeSeamlessLoop: makeSeamlessLoop,
    renderLooped: renderLooped,
    crossfadeLoopInPlace: crossfadeLoopInPlace,
    detectPitch: detectPitch,
    estimateTempo: estimateTempo,
    // 區域與引擎
    createZone: createZone,
    zoneMatches: zoneMatches,
    createSampler: createSampler,
    renderZone: renderZone,
    renderSamplerNote: renderSamplerNote,
    renderSamplerClip: renderSamplerClip,
    buildMultisample: buildMultisample,
    buildSliceSampler: buildSliceSampler,
    buildRoundRobin: buildRoundRobin,
    defaultAdsrFor: defaultAdsrFor,
    // 取樣庫
    registerLibraryItem: registerLibraryItem,
    listLibrary: listLibrary,
    getLibraryBuffer: getLibraryBuffer,
    clearLibraryCache: clearLibraryCache,
    libraryStats: libraryStats,
    // WAV 與立體聲
    encodeWav: encodeWav,
    decodeWav: decodeWav,
    monoToStereo: monoToStereo,
    stereoToMono: stereoToMono,
    stereoWiden: stereoWiden,
    pseudoStereo: pseudoStereo,
    // 顆粒與效果
    granularFreeze: granularFreeze,
    granularScatter: granularScatter,
    applyDelay: applyDelay,
    applyReverb: applyReverb,
    applyChorus: applyChorus,
    // WebAudio
    bufferToAudioBuffer: bufferToAudioBuffer,
    stereoToAudioBuffer: stereoToAudioBuffer,
    createSampleVoice: createSampleVoice,
    createSamplerPlayer: createSamplerPlayer,
    // 音樂輔助
    chordNotes: chordNotes,
    renderChord: renderChord,
    scaleNotes: scaleNotes,
    snapNoteToScale: snapNoteToScale,
    midiNoteName: midiNoteName,
    parseNoteName: parseNoteName,
    midiToFreq: midiToFreq,
    freqToMidi: freqToMidi,
    // 預設與序列化
    listSamplerPresets: listSamplerPresets,
    buildSamplerPreset: buildSamplerPreset,
    createSamplerTrack: createSamplerTrack,
    serializeZone: serializeZone,
    deserializeZone: deserializeZone,
    serializeSampler: serializeSampler,
    deserializeSampler: deserializeSampler,
    validateSampler: validateSampler,
    keyboardCoverage: keyboardCoverage,
    moduleStats: moduleStats,
    fftMagnitude: fftMagnitude,
    spectralCentroid: spectralCentroid,
    dominantFrequency: dominantFrequency,
    generateImpulseResponse: generateImpulseResponse,
    convolve: convolve,
    applyConvolutionReverb: applyConvolutionReverb,
    estimateBrightness: estimateBrightness
  };
})();
