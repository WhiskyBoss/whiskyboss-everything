// WhiskyBoss Studio 鼓機：合成鼓聲部（純 DSP 渲染 + WebAudio 建構器）
// 所有 render* 函式皆為純函式：輸入參數與取樣率，輸出 Float32Array（單聲道）。
// 載入時不建立 AudioContext，可在 Node vm 中 headless 執行。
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
  function num(v, fallback) { return isFiniteNumber(v) ? v : fallback; }
  function midiToFreq(midi) { return 440 * Math.pow(2, (midi - 69) / 12); }
  function freqToMidi(freq) { return 69 + 12 * Math.log2(Math.max(1, freq) / 440); }
  function dbToGain(db) { return Math.pow(10, db / 20); }
  function gainToDb(g) { return 20 * Math.log10(Math.max(1e-9, g)); }
  function semitoneRatio(semi) { return Math.pow(2, semi / 12); }
  function centsRatio(cents) { return Math.pow(2, cents / 1200); }

  // 可重現的種子亂數（mulberry32），讓 humanize / 噪聲結果穩定可測。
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
  function pick(rng, arr) { return arr[Math.floor(rng() * arr.length) % arr.length]; }

  var noteIdCounter = 1;
  function nextId(prefix) {
    noteIdCounter += 1;
    return (prefix || 'id') + '-' + noteIdCounter.toString(36) + '-' + Date.now().toString(36);
  }

  // ---------------------------------------------------------------
  // DSP 小工具：包絡、濾波、失真、噪聲
  // ---------------------------------------------------------------
  function alloc(seconds, sampleRate) {
    var n = Math.max(1, Math.round(seconds * sampleRate));
    return new Float32Array(n);
  }
  // 指數衰減包絡：t=0 時為 1，decay 秒後約 -60dB。
  function expEnv(t, decay) {
    if (t < 0) return 0;
    var d = Math.max(0.001, decay);
    return Math.exp(-6.907755 * t / d);
  }
  function attackEnv(t, attack) {
    if (attack <= 0) return 1;
    return clamp01(t / attack);
  }
  function adsrEnv(t, a, d, s, r, total) {
    if (t < a) return a > 0 ? t / a : 1;
    if (t < a + d) return 1 - (1 - s) * ((t - a) / Math.max(1e-6, d));
    if (t < total - r) return s;
    var rt = (t - (total - r)) / Math.max(1e-6, r);
    return s * Math.max(0, 1 - rt);
  }
  function softClip(x, drive) {
    var k = 1 + Math.max(0, drive) * 8;
    return Math.tanh(k * x) / Math.tanh(k * 0.8 + 0.2);
  }
  function hardClip(x) { return clamp(x, -1, 1); }
  function foldback(x, threshold) {
    var th = Math.max(0.05, threshold);
    var y = x;
    var guard = 0;
    while ((y > th || y < -th) && guard < 8) {
      if (y > th) y = 2 * th - y;
      if (y < -th) y = -2 * th - y;
      guard += 1;
    }
    return y;
  }
  function bitCrushSample(x, bits) {
    var levels = Math.pow(2, clamp(Math.round(bits), 1, 16));
    return Math.round(x * levels) / levels;
  }
  // 一階低通（原地處理）
  function onePoleLowpass(buf, sampleRate, cutoff) {
    var fc = clamp(cutoff, 20, sampleRate * 0.49);
    var a = 1 - Math.exp(-2 * Math.PI * fc / sampleRate);
    var y = 0;
    for (var i = 0; i < buf.length; i++) {
      y += a * (buf[i] - y);
      buf[i] = y;
    }
    return buf;
  }
  function onePoleHighpass(buf, sampleRate, cutoff) {
    var fc = clamp(cutoff, 10, sampleRate * 0.49);
    var a = Math.exp(-2 * Math.PI * fc / sampleRate);
    var y = 0;
    var xPrev = 0;
    for (var i = 0; i < buf.length; i++) {
      var x = buf[i];
      y = a * (y + x - xPrev);
      xPrev = x;
      buf[i] = y;
    }
    return buf;
  }
  // RBJ biquad 係數
  function biquadCoeffs(type, sampleRate, freq, q, gainDb) {
    var f = clamp(freq, 20, sampleRate * 0.49);
    var w0 = 2 * Math.PI * f / sampleRate;
    var alpha = Math.sin(w0) / (2 * Math.max(0.1, q));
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
    } else { // highshelf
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
  function applyBiquad(buf, coeffs) {
    var x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (var i = 0; i < buf.length; i++) {
      var x = buf[i];
      var y = coeffs.b0 * x + coeffs.b1 * x1 + coeffs.b2 * x2
        - coeffs.a1 * y1 - coeffs.a2 * y2;
      x2 = x1; x1 = x;
      y2 = y1; y1 = y;
      buf[i] = y;
    }
    return buf;
  }
  function filterBuf(buf, sampleRate, type, freq, q, gainDb) {
    return applyBiquad(buf, biquadCoeffs(type, sampleRate, freq, q || 0.707, gainDb || 0));
  }
  // 狀態變量濾波（可做時變截止，適合鼓的掃頻）
  function stateVariable(buf, sampleRate, cutoffFn, resonance, mode) {
    var low = 0, band = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var fc = clamp(cutoffFn(t, i), 30, sampleRate * 0.45);
      var f = 2 * Math.sin(Math.PI * fc / sampleRate);
      var q = clamp(1 - resonance, 0.05, 1);
      var high = buf[i] - low - q * band;
      band += f * high;
      low += f * band;
      if (mode === 'low') buf[i] = low;
      else if (mode === 'band') buf[i] = band;
      else if (mode === 'notch') buf[i] = high + low;
      else buf[i] = high;
    }
    return buf;
  }
  function whiteNoise(rng) { return rng() * 2 - 1; }
  function makeNoiseBuffer(seconds, sampleRate, seed) {
    var buf = alloc(seconds, sampleRate);
    var rng = makeRng(seed || 12345);
    for (var i = 0; i < buf.length; i++) buf[i] = whiteNoise(rng);
    return buf;
  }
  // 粉紅噪聲（Paul Kellet 近似）
  function makePinkBuffer(seconds, sampleRate, seed) {
    var buf = alloc(seconds, sampleRate);
    var rng = makeRng(seed || 777);
    var b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (var i = 0; i < buf.length; i++) {
      var w = whiteNoise(rng);
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      buf[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
    return buf;
  }
  function mixInto(dst, src, gain, offsetSamples) {
    var off = offsetSamples || 0;
    var g = gain === undefined ? 1 : gain;
    for (var i = 0; i < src.length; i++) {
      var j = i + off;
      if (j >= 0 && j < dst.length) dst[j] += src[i] * g;
    }
    return dst;
  }
  function scaleBuf(buf, gain) {
    for (var i = 0; i < buf.length; i++) buf[i] *= gain;
    return buf;
  }
  function peakOf(buf) {
    var p = 0;
    for (var i = 0; i < buf.length; i++) {
      var a = Math.abs(buf[i]);
      if (a > p) p = a;
    }
    return p;
  }
  function rmsOf(buf) {
    if (!buf.length) return 0;
    var s = 0;
    for (var i = 0; i < buf.length; i++) s += buf[i] * buf[i];
    return Math.sqrt(s / buf.length);
  }
  function normalizeBuf(buf, targetPeak) {
    var p = peakOf(buf);
    if (p > 1e-9) scaleBuf(buf, (targetPeak || 0.95) / p);
    return buf;
  }
  function fadeOutTail(buf, sampleRate, fadeSeconds) {
    var n = Math.min(buf.length, Math.round(fadeSeconds * sampleRate));
    for (var i = 0; i < n; i++) {
      var idx = buf.length - n + i;
      buf[idx] *= 1 - i / n;
    }
    return buf;
  }
  function dcBlock(buf) {
    var xPrev = 0, yPrev = 0;
    for (var i = 0; i < buf.length; i++) {
      var x = buf[i];
      var y = x - xPrev + 0.995 * yPrev;
      xPrev = x; yPrev = y;
      buf[i] = y;
    }
    return buf;
  }
  // LoFi 處理：降位元 + 降取樣率保持 + 低通
  function applyLofi(buf, sampleRate, amount) {
    var amt = clamp01(amount);
    if (amt <= 0) return buf;
    var bits = Math.round(lerp(16, 6, amt));
    var hold = Math.max(1, Math.round(lerp(1, 6, amt)));
    var held = 0;
    for (var i = 0; i < buf.length; i++) {
      if (i % hold === 0) held = bitCrushSample(buf[i], bits);
      buf[i] = held;
    }
    onePoleLowpass(buf, sampleRate, lerp(16000, 3800, amt));
    return buf;
  }
  function applyDrive(buf, drive) {
    if (!drive || drive <= 0) return buf;
    var pre = 1 + drive * 3;
    for (var i = 0; i < buf.length; i++) buf[i] = softClip(buf[i] * pre, drive) * 0.9;
    return buf;
  }
  // 簡單梳狀混響尾（房間感），供原聲鼓組使用
  function addRoomTail(buf, sampleRate, amount, decaySeconds) {
    var amt = clamp01(amount);
    if (amt <= 0) return buf;
    var delays = [0.0113, 0.0147, 0.0191, 0.0239, 0.0293, 0.0341];
    var out = new Float32Array(buf.length);
    var fb = clamp(1 - 0.12 / Math.max(0.05, decaySeconds || 0.4), 0.2, 0.92);
    var lines = delays.map(function (d) {
      return { buf: new Float32Array(Math.max(1, Math.round(d * sampleRate))), idx: 0 };
    });
    for (var i = 0; i < buf.length; i++) {
      var wet = 0;
      for (var k = 0; k < lines.length; k++) {
        var line = lines[k];
        var delayed = line.buf[line.idx];
        line.buf[line.idx] = buf[i] * 0.5 + delayed * fb;
        line.idx = (line.idx + 1) % line.buf.length;
        wet += delayed;
      }
      out[i] = buf[i] + wet / lines.length * amt * 0.8;
    }
    buf.set(out);
    return buf;
  }

  // ---------------------------------------------------------------
  // 鼓聲部定義：MIDI 對照（GM 鼓組慣例）與參數 schema
  // ---------------------------------------------------------------
  var DRUM_MAP = {
    kick: 36, kick808: 35, kick909: 36, kickLofi: 36,
    rim: 37, snare: 38, snare808: 40, clap: 39,
    lowTom: 41, closedHat: 42, floorTom: 43, pedalHat: 44,
    midTom: 45, openHat: 46, hiTom: 47, crash: 49, ride: 51,
    china: 52, rideBell: 53, tambourine: 54, splash: 55,
    cowbell: 56, cowbell808: 56, shaker: 70, cabasa: 69,
    congaLow: 64, congaHigh: 63, bongoLow: 61, bongoHigh: 60,
    clave: 75, woodblock: 76, agogoHigh: 67, agogoLow: 68,
    triangle: 81, snap: 39, vinylCrackle: 82, brush: 38
  };
  var PITCH_TO_VOICE = {};
  Object.keys(DRUM_MAP).forEach(function (name) {
    var p = DRUM_MAP[name];
    if (!PITCH_TO_VOICE[p]) PITCH_TO_VOICE[p] = name;
  });
  // 標準 GM 音高優先對照（避免別名覆蓋）
  PITCH_TO_VOICE[35] = 'kick808';
  PITCH_TO_VOICE[36] = 'kick';
  PITCH_TO_VOICE[37] = 'rim';
  PITCH_TO_VOICE[38] = 'snare';
  PITCH_TO_VOICE[39] = 'clap';
  PITCH_TO_VOICE[40] = 'snare808';
  PITCH_TO_VOICE[41] = 'lowTom';
  PITCH_TO_VOICE[42] = 'closedHat';
  PITCH_TO_VOICE[43] = 'floorTom';
  PITCH_TO_VOICE[44] = 'pedalHat';
  PITCH_TO_VOICE[45] = 'midTom';
  PITCH_TO_VOICE[46] = 'openHat';
  PITCH_TO_VOICE[47] = 'hiTom';
  PITCH_TO_VOICE[49] = 'crash';
  PITCH_TO_VOICE[51] = 'ride';
  PITCH_TO_VOICE[52] = 'china';
  PITCH_TO_VOICE[53] = 'rideBell';
  PITCH_TO_VOICE[54] = 'tambourine';
  PITCH_TO_VOICE[55] = 'splash';
  PITCH_TO_VOICE[56] = 'cowbell';
  PITCH_TO_VOICE[60] = 'bongoHigh';
  PITCH_TO_VOICE[61] = 'bongoLow';
  PITCH_TO_VOICE[63] = 'congaHigh';
  PITCH_TO_VOICE[64] = 'congaLow';
  PITCH_TO_VOICE[67] = 'agogoHigh';
  PITCH_TO_VOICE[68] = 'agogoLow';
  PITCH_TO_VOICE[69] = 'cabasa';
  PITCH_TO_VOICE[70] = 'shaker';
  PITCH_TO_VOICE[75] = 'clave';
  PITCH_TO_VOICE[76] = 'woodblock';
  PITCH_TO_VOICE[81] = 'triangle';

  // 每個聲部共用的參數 schema（UI 可直接依此產生滑桿）
  function paramSchema(extra) {
    var base = {
      tune: { label: '音高', min: -24, max: 24, step: 0.1, unit: '半音', def: 0 },
      decay: { label: '衰減', min: 0.05, max: 4, step: 0.01, unit: '倍率', def: 1 },
      tone: { label: '音色', min: 0, max: 1, step: 0.01, unit: '', def: 0.5 },
      snap: { label: '攻擊感', min: 0, max: 1, step: 0.01, unit: '', def: 0.5 },
      drive: { label: '破音', min: 0, max: 1, step: 0.01, unit: '', def: 0 },
      level: { label: '音量', min: 0, max: 1.5, step: 0.01, unit: '', def: 1 },
      lofi: { label: 'LoFi', min: 0, max: 1, step: 0.01, unit: '', def: 0 },
      room: { label: '房間感', min: 0, max: 1, step: 0.01, unit: '', def: 0 }
    };
    if (extra) {
      Object.keys(extra).forEach(function (k) { base[k] = extra[k]; });
    }
    return base;
  }
  function resolveParams(voiceDef, params) {
    var out = {};
    var schema = voiceDef.params;
    Object.keys(schema).forEach(function (k) {
      var s = schema[k];
      var v = params && isFiniteNumber(params[k]) ? params[k] : s.def;
      out[k] = clamp(v, s.min, s.max);
    });
    // 保留 schema 外但已知的通用欄位
    if (params && isFiniteNumber(params.velocity)) out.velocity = clamp01(params.velocity);
    else out.velocity = 1;
    if (params && isFiniteNumber(params.seed)) out.seed = params.seed >>> 0;
    else out.seed = 1234567;
    return out;
  }
  function finishVoice(buf, sampleRate, p) {
    if (p.drive > 0) applyDrive(buf, p.drive);
    if (p.lofi > 0) applyLofi(buf, sampleRate, p.lofi);
    if (p.room > 0) addRoomTail(buf, sampleRate, p.room, 0.35);
    dcBlock(buf);
    fadeOutTail(buf, sampleRate, 0.004);
    var velGain = Math.pow(clamp01(p.velocity), 1.4);
    scaleBuf(buf, p.level * (0.25 + 0.75 * velGain));
    // 安全限幅，避免參數極端時爆音
    for (var i = 0; i < buf.length; i++) {
      if (!isFinite(buf[i])) buf[i] = 0;
      else if (buf[i] > 1) buf[i] = 1;
      else if (buf[i] < -1) buf[i] = -1;
    }
    return buf;
  }

  // ---------------------------------------------------------------
  // 聲部渲染器（純 DSP）
  // ---------------------------------------------------------------
  // 大鼓：音高包絡正弦 + 敲擊瞬態 + 殼體共鳴
  function renderKick(p, sampleRate) {
    var dur = 0.55 * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0x11);
    var baseFreq = 52 * semitoneRatio(p.tune);
    var startFreq = baseFreq * (5.5 + p.snap * 4);
    var phase = 0;
    var shellPhase = 0;
    var clickState = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var pitchEnv = Math.exp(-t * (28 - p.tone * 10));
      var freq = baseFreq + (startFreq - baseFreq) * pitchEnv;
      phase += 2 * Math.PI * freq / sampleRate;
      var ampEnv = expEnv(t, dur * 0.92);
      var body = Math.sin(phase) * ampEnv;
      // 第二諧波讓小喇叭也聽得到
      body += Math.sin(phase * 2) * ampEnv * 0.18 * p.tone;
      // 鼓殼共鳴（約 180Hz 快速衰減）
      shellPhase += 2 * Math.PI * (170 * semitoneRatio(p.tune)) / sampleRate;
      var shell = Math.sin(shellPhase) * expEnv(t, 0.09) * 0.22;
      // 敲擊聲：短噪聲高通
      var noise = whiteNoise(rng);
      clickState += 0.55 * (noise - clickState);
      var click = (noise - clickState) * expEnv(t, 0.012 + p.snap * 0.02) * (0.25 + p.snap * 0.75);
      buf[i] = body * 0.95 + shell + click * 0.5;
    }
    onePoleLowpass(buf, sampleRate, 900 + p.tone * 5200);
    return finishVoice(buf, sampleRate, p);
  }
  // 808 長大鼓：近乎純正弦、長衰減、音高可演奏
  function renderKick808(p, sampleRate) {
    var dur = (0.9 + p.decay * 1.6);
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0x22);
    var baseFreq = 48 * semitoneRatio(p.tune);
    var phase = 0;
    var subPhase = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var pitchEnv = Math.exp(-t * 42);
      var freq = baseFreq * (1 + 2.6 * pitchEnv * (0.5 + p.snap));
      phase += 2 * Math.PI * freq / sampleRate;
      subPhase += 2 * Math.PI * (baseFreq * 0.5) / sampleRate;
      var ampEnv = Math.pow(expEnv(t, dur * 0.98), 0.8);
      var body = Math.sin(phase) * ampEnv;
      body += Math.sin(subPhase) * ampEnv * 0.25 * p.tone;
      // 輕微飽和讓低音更厚
      body = Math.tanh(body * (1.2 + p.drive * 2)) * 0.92;
      var click = whiteNoise(rng) * expEnv(t, 0.006) * p.snap * 0.35;
      buf[i] = body + click;
    }
    onePoleLowpass(buf, sampleRate, 500 + p.tone * 2400);
    return finishVoice(buf, sampleRate, p);
  }
  // 909 大鼓：更硬的攻擊、更明顯的敲擊與中頻
  function renderKick909(p, sampleRate) {
    var dur = 0.42 * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0x33);
    var baseFreq = 56 * semitoneRatio(p.tune);
    var phase = 0;
    var clickLp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var pitchEnv = Math.exp(-t * 55);
      var freq = baseFreq + baseFreq * 7 * pitchEnv;
      phase += 2 * Math.PI * freq / sampleRate;
      var ampEnv = expEnv(t, dur * 0.9);
      var body = Math.sin(phase);
      body += Math.sin(phase * 3) * 0.12 * expEnv(t, 0.05);
      body *= ampEnv;
      var noise = whiteNoise(rng);
      clickLp += 0.25 * (noise - clickLp);
      var click = (noise - clickLp * 0.6) * expEnv(t, 0.02) * (0.4 + p.snap * 0.8);
      buf[i] = body * 0.9 + click * 0.45;
    }
    filterBuf(buf, sampleRate, 'peaking', 3200, 0.9, 2 + p.tone * 5);
    return finishVoice(buf, sampleRate, p);
  }
  function renderKickLofi(p, sampleRate) {
    var q = Object.assign({}, p, { lofi: Math.max(p.lofi, 0.65), tone: p.tone * 0.6 });
    var buf = renderKick(q, sampleRate);
    // 額外膠帶飽和與低頻隆隆
    var rng = makeRng(p.seed ^ 0x44);
    var lp = 0;
    for (var i = 0; i < buf.length; i++) {
      lp += 0.02 * (whiteNoise(rng) - lp);
      buf[i] = Math.tanh(buf[i] * 1.6) * 0.85 + lp * 0.12 * expEnv(i / sampleRate, 0.3);
    }
    return buf;
  }
  // 小鼓：鼓身（雙模式）+ 響線噪聲
  function renderSnare(p, sampleRate) {
    var dur = 0.38 * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0x55);
    var f1 = 186 * semitoneRatio(p.tune);
    var f2 = 332 * semitoneRatio(p.tune);
    var ph1 = 0, ph2 = 0;
    var noiseLp = 0;
    var noiseHpPrev = 0, noiseHp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var pitchDrop = 1 - 0.18 * (1 - Math.exp(-t * 90));
      ph1 += 2 * Math.PI * f1 * pitchDrop / sampleRate;
      ph2 += 2 * Math.PI * f2 * pitchDrop / sampleRate;
      var bodyEnv = expEnv(t, 0.11 * p.decay);
      var body = (Math.sin(ph1) * 0.75 + Math.sin(ph2) * 0.35 * p.tone) * bodyEnv;
      var noise = whiteNoise(rng);
      noiseLp += (0.12 + p.tone * 0.5) * (noise - noiseLp);
      noiseHp = 0.96 * (noiseHp + noiseLp - noiseHpPrev);
      noiseHpPrev = noiseLp;
      var wireEnv = expEnv(t, dur * 0.85);
      var wires = noiseHp * wireEnv * (0.55 + p.snap * 0.7);
      // 響線的二次彈跳感
      wires += noiseHp * expEnv(Math.max(0, t - 0.035), dur * 0.5) * 0.25 * (t > 0.035 ? 1 : 0);
      buf[i] = body * 0.8 + wires * 0.75;
    }
    filterBuf(buf, sampleRate, 'highpass', 140, 0.707, 0);
    filterBuf(buf, sampleRate, 'peaking', 5200, 0.8, p.tone * 6 - 1);
    return finishVoice(buf, sampleRate, p);
  }
  // 808 小鼓：較薄的鼓身 + 明亮噪聲
  function renderSnare808(p, sampleRate) {
    var dur = 0.3 * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0x66);
    var f1 = 210 * semitoneRatio(p.tune);
    var f2 = 330 * semitoneRatio(p.tune);
    var ph1 = 0, ph2 = 0;
    var hpPrev = 0, hp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      ph1 += 2 * Math.PI * f1 / sampleRate;
      ph2 += 2 * Math.PI * f2 / sampleRate;
      var body = (Math.sin(ph1) * 0.5 + Math.sin(ph2) * 0.3) * expEnv(t, 0.07 * p.decay);
      var noise = whiteNoise(rng);
      hp = 0.92 * (hp + noise - hpPrev);
      hpPrev = noise;
      var wires = hp * expEnv(t, dur * 0.8) * (0.5 + p.snap * 0.6);
      buf[i] = body + wires * 0.8;
    }
    filterBuf(buf, sampleRate, 'highpass', 900, 0.707, 0);
    return finishVoice(buf, sampleRate, p);
  }
  // 拍手：多次爆發串 + 尾巴混響感
  function renderClap(p, sampleRate) {
    var dur = 0.5 * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0x77);
    var bursts = [0, 0.011, 0.023, 0.036];
    var bpState1 = 0, bpState2 = 0;
    var center = 1100 * semitoneRatio(p.tune * 0.5) * (0.8 + p.tone * 0.6);
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var env = 0;
      for (var b = 0; b < bursts.length; b++) {
        var bt = t - bursts[b];
        if (bt >= 0) env += expEnv(bt, 0.018) * (b === bursts.length - 1 ? 1.15 : 0.8);
      }
      env += expEnv(Math.max(0, t - 0.036), dur * 0.75) * 0.45 * (t > 0.036 ? 1 : 0);
      var noise = whiteNoise(rng);
      // 兩級帶通近似（差分低通）
      bpState1 += 0.28 * (noise - bpState1);
      bpState2 += 0.06 * (bpState1 - bpState2);
      var band = (bpState1 - bpState2) * 3.2;
      buf[i] = band * env * (0.6 + p.snap * 0.6);
    }
    filterBuf(buf, sampleRate, 'bandpass', center, 1.1, 0);
    filterBuf(buf, sampleRate, 'highpass', 500, 0.707, 0);
    var q = Object.assign({}, p, { room: Math.max(p.room, 0.18) });
    return finishVoice(buf, sampleRate, q);
  }
  // 彈指
  function renderSnap(p, sampleRate) {
    var dur = 0.16 * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0x88);
    var lp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var noise = whiteNoise(rng);
      lp += 0.35 * (noise - lp);
      var env = expEnv(t, 0.03) * 0.9 + expEnv(t, dur * 0.8) * 0.35;
      buf[i] = (noise - lp * 0.5) * env * (0.5 + p.snap * 0.7);
    }
    filterBuf(buf, sampleRate, 'bandpass', 1800 * semitoneRatio(p.tune * 0.4), 0.9, 0);
    return finishVoice(buf, sampleRate, p);
  }
  // 刷鼓（爵士）：長噪聲掃刷 + 輕敲
  function renderBrush(p, sampleRate) {
    var dur = 0.65 * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0x99);
    var lp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var noise = whiteNoise(rng);
      lp += (0.05 + p.tone * 0.12) * (noise - lp);
      var sweep = Math.sin(Math.PI * clamp01(t / dur));
      var tap = expEnv(t, 0.04) * 0.5;
      buf[i] = lp * (sweep * 1.5 + tap) * (0.5 + p.snap * 0.5);
    }
    filterBuf(buf, sampleRate, 'highpass', 1200, 0.707, 0);
    return finishVoice(buf, sampleRate, p);
  }

  // 金屬方波簇（808/909 銅鈸核心）：六個非諧方波
  var METAL_RATIOS = [1, 1.342, 1.667, 1.897, 2.329, 2.741];
  function metalCluster(t, baseFreq, phases, sampleRate, squareAmount) {
    var sum = 0;
    for (var k = 0; k < METAL_RATIOS.length; k++) {
      phases[k] += 2 * Math.PI * baseFreq * METAL_RATIOS[k] / sampleRate;
      var s = Math.sin(phases[k]);
      var sq = s >= 0 ? 1 : -1;
      sum += lerp(s, sq, squareAmount) / METAL_RATIOS.length;
    }
    return sum;
  }
  function renderHat(p, sampleRate, openAmount, style) {
    var baseDur = lerp(0.06, 0.85, openAmount);
    var dur = baseDur * p.decay + 0.02;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ (openAmount > 0.5 ? 0xaa : 0xab));
    var baseFreq = (style === '909' ? 320 : 395) * semitoneRatio(p.tune);
    var phases = [0, 0.7, 1.3, 2.1, 0.4, 2.8];
    var hpPrev = 0, hp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var metal = metalCluster(t, baseFreq, phases, sampleRate, style === '909' ? 0.85 : 0.55);
      var noise = whiteNoise(rng);
      hp = 0.94 * (hp + noise - hpPrev);
      hpPrev = noise;
      var env = expEnv(t, dur * 0.92);
      // 開鈸的「嘶」尾巴衰減較慢
      var noiseEnv = expEnv(t, dur * (0.55 + openAmount * 0.45));
      buf[i] = metal * env * (0.35 + p.tone * 0.4)
        + hp * noiseEnv * (0.3 + p.snap * 0.45);
    }
    filterBuf(buf, sampleRate, 'highpass', 6500 + p.tone * 2500, 0.707, 0);
    filterBuf(buf, sampleRate, 'highshelf', 10000, 0.707, p.tone * 4 - 1);
    return finishVoice(buf, sampleRate, p);
  }
  function renderClosedHat(p, sampleRate) { return renderHat(p, sampleRate, 0.04, '808'); }
  function renderOpenHat(p, sampleRate) { return renderHat(p, sampleRate, 1, '808'); }
  function renderPedalHat(p, sampleRate) {
    var q = Object.assign({}, p, { decay: p.decay * 0.7, snap: p.snap * 0.6 });
    return renderHat(q, sampleRate, 0.02, '808');
  }
  function renderHat909Closed(p, sampleRate) { return renderHat(p, sampleRate, 0.08, '909'); }
  function renderHat909Open(p, sampleRate) { return renderHat(p, sampleRate, 0.9, '909'); }
  // 崩鈸 / 水鈸 / 中國鈸：非諧泛音列 + 噪聲爆發
  function renderCrashLike(p, sampleRate, kind) {
    var baseDur = kind === 'splash' ? 0.7 : kind === 'china' ? 1.5 : 2.2;
    var dur = baseDur * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ (kind === 'china' ? 0xbb : 0xbc));
    var partials = [];
    var base = (kind === 'china' ? 290 : 340) * semitoneRatio(p.tune);
    var ratios = [1, 1.19, 1.43, 1.71, 2.05, 2.44, 2.93, 3.51, 4.22, 5.07, 6.13, 7.4, 8.9, 10.7];
    for (var k = 0; k < ratios.length; k++) {
      partials.push({
        freq: base * ratios[k] * (1 + (rng() - 0.5) * 0.01),
        phase: rng() * Math.PI * 2,
        gain: 1 / (1 + k * 0.55),
        decay: dur * (0.95 - k * 0.045)
      });
    }
    var hpPrev = 0, hp = 0;
    var lp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var sum = 0;
      for (var j = 0; j < partials.length; j++) {
        var pt = partials[j];
        pt.phase += 2 * Math.PI * pt.freq / sampleRate;
        sum += Math.sin(pt.phase) * pt.gain * expEnv(t, Math.max(0.05, pt.decay));
      }
      var noise = whiteNoise(rng);
      hp = 0.95 * (hp + noise - hpPrev);
      hpPrev = noise;
      lp += (0.25 + p.tone * 0.5) * (hp - lp);
      var attack = attackEnv(t, kind === 'china' ? 0.002 : 0.006);
      var noisePart = lp * expEnv(t, dur * 0.8) * (0.5 + p.snap * 0.6);
      buf[i] = (sum * 0.32 + noisePart) * attack;
    }
    filterBuf(buf, sampleRate, 'highpass', kind === 'china' ? 3800 : 4200, 0.707, 0);
    if (kind === 'china') filterBuf(buf, sampleRate, 'peaking', 2600, 1.2, 4);
    return finishVoice(buf, sampleRate, p);
  }
  function renderCrash(p, sampleRate) { return renderCrashLike(p, sampleRate, 'crash'); }
  function renderSplash(p, sampleRate) { return renderCrashLike(p, sampleRate, 'splash'); }
  function renderChina(p, sampleRate) { return renderCrashLike(p, sampleRate, 'china'); }
  // 叮叮鈸：敲擊「叮」+ 嘶聲，鈴部更集中
  function renderRide(p, sampleRate, bellAmount) {
    var dur = (1.1 + bellAmount * 0.5) * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0xcc);
    var base = 420 * semitoneRatio(p.tune);
    var ratios = [1, 1.34, 1.67, 2.0, 2.74, 3.36, 4.07, 5.43];
    var phases = ratios.map(function (_, idx) { return idx * 0.9; });
    var hpPrev = 0, hp = 0;
    var bellPhase = 0;
    var bellFreq = 840 * semitoneRatio(p.tune);
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var sum = 0;
      for (var k = 0; k < ratios.length; k++) {
        phases[k] += 2 * Math.PI * base * ratios[k] / sampleRate;
        sum += Math.sin(phases[k]) * expEnv(t, dur * (0.9 - k * 0.07)) / (1 + k * 0.6);
      }
      bellPhase += 2 * Math.PI * bellFreq / sampleRate;
      var bell = Math.sin(bellPhase) * expEnv(t, dur * 0.85) * bellAmount;
      bell += Math.sin(bellPhase * 2.76) * expEnv(t, dur * 0.4) * bellAmount * 0.4;
      var noise = whiteNoise(rng);
      hp = 0.96 * (hp + noise - hpPrev);
      hpPrev = noise;
      var ping = hp * expEnv(t, 0.035) * p.snap * 0.8;
      var wash = hp * expEnv(t, dur * 0.75) * 0.22 * (1 - bellAmount * 0.5);
      buf[i] = sum * 0.3 + bell * 0.55 + ping + wash;
    }
    filterBuf(buf, sampleRate, 'highpass', 5000, 0.707, 0);
    return finishVoice(buf, sampleRate, p);
  }
  function renderRideMain(p, sampleRate) { return renderRide(p, sampleRate, 0.25); }
  function renderRideBell(p, sampleRate) { return renderRide(p, sampleRate, 1); }
  // 通通鼓：音高下滑的膜振動 + 敲擊
  function renderTom(p, sampleRate, baseMidiFreq, durBase) {
    var dur = durBase * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ Math.round(baseMidiFreq));
    var f0 = baseMidiFreq * semitoneRatio(p.tune);
    var ph = 0, ph2 = 0, ph3 = 0;
    var clickLp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var drop = 1 - 0.22 * (1 - Math.exp(-t * 35));
      var freq = f0 * drop;
      ph += 2 * Math.PI * freq / sampleRate;
      ph2 += 2 * Math.PI * freq * 1.5 / sampleRate;
      ph3 += 2 * Math.PI * freq * 2.01 / sampleRate;
      var env = expEnv(t, dur * 0.92);
      var body = Math.sin(ph) * 0.85
        + Math.sin(ph2) * 0.28 * p.tone * expEnv(t, dur * 0.5)
        + Math.sin(ph3) * 0.14 * expEnv(t, dur * 0.3);
      var noise = whiteNoise(rng);
      clickLp += 0.3 * (noise - clickLp);
      var click = (noise - clickLp) * expEnv(t, 0.015) * p.snap * 0.5;
      buf[i] = body * env + click;
    }
    onePoleLowpass(buf, sampleRate, 1200 + p.tone * 3800);
    return finishVoice(buf, sampleRate, p);
  }
  function renderHiTom(p, sr) { return renderTom(p, sr, 196, 0.42); }
  function renderMidTom(p, sr) { return renderTom(p, sr, 147, 0.5); }
  function renderLowTom(p, sr) { return renderTom(p, sr, 110, 0.58); }
  function renderFloorTom(p, sr) { return renderTom(p, sr, 82, 0.72); }
  // 邊擊（rimshot / sidestick）：短促木質敲擊
  function renderRim(p, sampleRate) {
    var dur = 0.14 * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0xdd);
    var f = 820 * semitoneRatio(p.tune);
    var ph = 0, ph2 = 0;
    var lp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      ph += 2 * Math.PI * f / sampleRate;
      ph2 += 2 * Math.PI * f * 1.83 / sampleRate;
      var noise = whiteNoise(rng);
      lp += 0.4 * (noise - lp);
      buf[i] = (Math.sin(ph) * 0.6 + Math.sin(ph2) * 0.3) * expEnv(t, 0.045 * p.decay)
        + (noise - lp) * expEnv(t, 0.008) * p.snap * 0.7;
    }
    filterBuf(buf, sampleRate, 'bandpass', 1600, 0.8, 0);
    filterBuf(buf, sampleRate, 'highpass', 500, 0.707, 0);
    return finishVoice(buf, sampleRate, p);
  }
  // 牛鈴：雙方波（540/800Hz 經典 808 配比）帶通
  function renderCowbell(p, sampleRate, long808) {
    var dur = (long808 ? 0.85 : 0.32) * p.decay;
    var buf = alloc(dur, sampleRate);
    var f1 = 540 * semitoneRatio(p.tune);
    var f2 = 800 * semitoneRatio(p.tune);
    var ph1 = 0, ph2 = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      ph1 += 2 * Math.PI * f1 / sampleRate;
      ph2 += 2 * Math.PI * f2 / sampleRate;
      var sq1 = Math.sin(ph1) >= 0 ? 1 : -1;
      var sq2 = Math.sin(ph2) >= 0 ? 1 : -1;
      var env = expEnv(t, dur * 0.92);
      // 808 牛鈴有雙段衰減
      if (long808) env = 0.65 * expEnv(t, 0.09) + 0.55 * expEnv(t, dur);
      buf[i] = (sq1 * 0.5 + sq2 * 0.42) * env;
    }
    filterBuf(buf, sampleRate, 'bandpass', 800 + p.tone * 900, 1.4, 0);
    filterBuf(buf, sampleRate, 'highpass', 420, 0.707, 0);
    return finishVoice(buf, sampleRate, p);
  }
  function renderCowbellMain(p, sr) { return renderCowbell(p, sr, false); }
  function renderCowbell808(p, sr) { return renderCowbell(p, sr, true); }

  // 沙鈴 / 卡巴薩：噪聲顆粒包絡
  function renderShaker(p, sampleRate, cabasa) {
    var dur = (cabasa ? 0.22 : 0.16) * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ (cabasa ? 0xe1 : 0xe2));
    var hpPrev = 0, hp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var noise = whiteNoise(rng);
      hp = 0.93 * (hp + noise - hpPrev);
      hpPrev = noise;
      // 顆粒感：包絡被隨機調制
      var grain = 0.7 + 0.3 * Math.sin(t * 340 + rng() * 2);
      var env = attackEnv(t, cabasa ? 0.012 : 0.006) * expEnv(t, dur * 0.9);
      buf[i] = hp * env * grain * (0.5 + p.snap * 0.6);
    }
    filterBuf(buf, sampleRate, 'highpass', cabasa ? 5200 : 6800, 0.707, 0);
    filterBuf(buf, sampleRate, 'peaking', 9000, 0.8, p.tone * 5 - 1);
    return finishVoice(buf, sampleRate, p);
  }
  function renderShakerMain(p, sr) { return renderShaker(p, sr, false); }
  function renderCabasa(p, sr) { return renderShaker(p, sr, true); }
  // 鈴鼓：金屬鈴片簇 + 鼓皮輕拍
  function renderTambourine(p, sampleRate) {
    var dur = 0.42 * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0xe3);
    var jingles = [];
    for (var k = 0; k < 8; k++) {
      jingles.push({
        freq: (6200 + rng() * 3600) * semitoneRatio(p.tune * 0.5),
        phase: rng() * 6.28,
        delay: rng() * 0.018,
        gain: 0.5 + rng() * 0.5
      });
    }
    var hpPrev = 0, hp = 0;
    var skinPhase = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var sum = 0;
      for (var j = 0; j < jingles.length; j++) {
        var jg = jingles[j];
        if (t < jg.delay) continue;
        jg.phase += 2 * Math.PI * jg.freq / sampleRate;
        sum += Math.sin(jg.phase) * jg.gain * expEnv(t - jg.delay, dur * 0.75) / jingles.length;
      }
      var noise = whiteNoise(rng);
      hp = 0.95 * (hp + noise - hpPrev);
      hpPrev = noise;
      skinPhase += 2 * Math.PI * 210 / sampleRate;
      var skin = Math.sin(skinPhase) * expEnv(t, 0.06) * 0.25 * p.tone;
      buf[i] = sum * 1.4 + hp * expEnv(t, dur * 0.7) * 0.35 * p.snap + skin;
    }
    filterBuf(buf, sampleRate, 'highpass', 4500, 0.707, 0);
    return finishVoice(buf, sampleRate, p);
  }
  // 康加 / 邦哥：膜振動 + 手掌拍擊共鳴
  function renderHandDrum(p, sampleRate, baseFreq, durBase, slapAmount) {
    var dur = durBase * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ Math.round(baseFreq * 3));
    var f0 = baseFreq * semitoneRatio(p.tune);
    var modes = [1, 1.59, 2.14, 2.65, 3.36];
    var phases = modes.map(function () { return 0; });
    var lp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var drop = 1 - 0.1 * (1 - Math.exp(-t * 60));
      var sum = 0;
      for (var k = 0; k < modes.length; k++) {
        phases[k] += 2 * Math.PI * f0 * modes[k] * drop / sampleRate;
        sum += Math.sin(phases[k]) * expEnv(t, dur * (0.92 - k * 0.14)) / (1 + k * 0.9);
      }
      var noise = whiteNoise(rng);
      lp += 0.22 * (noise - lp);
      var slap = lp * expEnv(t, 0.025) * slapAmount * (0.4 + p.snap * 0.8);
      buf[i] = sum * 0.85 + slap;
    }
    onePoleLowpass(buf, sampleRate, 900 + p.tone * 3400);
    filterBuf(buf, sampleRate, 'highpass', 90, 0.707, 0);
    return finishVoice(buf, sampleRate, p);
  }
  function renderCongaLow(p, sr) { return renderHandDrum(p, sr, 165, 0.5, 0.5); }
  function renderCongaHigh(p, sr) { return renderHandDrum(p, sr, 220, 0.42, 0.7); }
  function renderBongoLow(p, sr) { return renderHandDrum(p, sr, 330, 0.32, 0.6); }
  function renderBongoHigh(p, sr) { return renderHandDrum(p, sr, 440, 0.26, 0.8); }
  //  claves 木棒 / 木魚：極短共鳴敲擊
  function renderClave(p, sampleRate) {
    var dur = 0.12 * p.decay;
    var buf = alloc(dur, sampleRate);
    var f = 2500 * semitoneRatio(p.tune);
    var ph = 0, ph2 = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      ph += 2 * Math.PI * f / sampleRate;
      ph2 += 2 * Math.PI * f * 1.51 / sampleRate;
      buf[i] = (Math.sin(ph) * 0.8 + Math.sin(ph2) * 0.25 * p.tone) * expEnv(t, dur * 0.85);
    }
    filterBuf(buf, sampleRate, 'bandpass', f, 2.2, 0);
    return finishVoice(buf, sampleRate, p);
  }
  function renderWoodblock(p, sampleRate) {
    var dur = 0.16 * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0xf1);
    var f = 880 * semitoneRatio(p.tune);
    var ph = 0, ph2 = 0;
    var lp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      ph += 2 * Math.PI * f / sampleRate;
      ph2 += 2 * Math.PI * f * 2.76 / sampleRate;
      var noise = whiteNoise(rng);
      lp += 0.3 * (noise - lp);
      buf[i] = (Math.sin(ph) * 0.75 + Math.sin(ph2) * 0.3) * expEnv(t, dur * 0.8)
        + lp * expEnv(t, 0.01) * p.snap * 0.4;
    }
    filterBuf(buf, sampleRate, 'bandpass', 1200, 1.1, 0);
    return finishVoice(buf, sampleRate, p);
  }
  // 阿哥哥鈴：雙音金屬鈴
  function renderAgogo(p, sampleRate, high) {
    var dur = 0.55 * p.decay;
    var buf = alloc(dur, sampleRate);
    var f1 = (high ? 980 : 740) * semitoneRatio(p.tune);
    var partials = [1, 1.48, 2.09, 2.94, 4.2];
    var phases = partials.map(function () { return 0; });
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var sum = 0;
      for (var k = 0; k < partials.length; k++) {
        phases[k] += 2 * Math.PI * f1 * partials[k] / sampleRate;
        sum += Math.sin(phases[k]) * expEnv(t, dur * (0.92 - k * 0.13)) / (1 + k * 0.8);
      }
      buf[i] = sum * (0.7 + p.tone * 0.4);
    }
    filterBuf(buf, sampleRate, 'bandpass', f1 * 1.6, 0.9, 0);
    filterBuf(buf, sampleRate, 'highpass', 500, 0.707, 0);
    return finishVoice(buf, sampleRate, p);
  }
  function renderAgogoHigh(p, sr) { return renderAgogo(p, sr, true); }
  function renderAgogoLow(p, sr) { return renderAgogo(p, sr, false); }
  // 三角鐵：高頻非諧長鳴
  function renderTriangle(p, sampleRate) {
    var dur = 1.4 * p.decay;
    var buf = alloc(dur, sampleRate);
    var base = 5200 * semitoneRatio(p.tune * 0.5);
    var ratios = [1, 1.34, 1.79, 2.41, 3.12];
    var phases = ratios.map(function (_, idx) { return idx * 1.7; });
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var sum = 0;
      for (var k = 0; k < ratios.length; k++) {
        phases[k] += 2 * Math.PI * base * ratios[k] / sampleRate;
        sum += Math.sin(phases[k]) * expEnv(t, dur * (0.95 - k * 0.1)) / (1 + k * 0.7);
      }
      buf[i] = sum * 0.6;
    }
    filterBuf(buf, sampleRate, 'highpass', 3800, 0.707, 0);
    return finishVoice(buf, sampleRate, p);
  }
  // 黑膠爆裂聲：隨機脈衝 + 底噪（可當 texture 聲部）
  function renderVinylCrackle(p, sampleRate) {
    var dur = 1.2 * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0xf2);
    var lp = 0;
    var popEnv = 0;
    var popSign = 1;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var noise = whiteNoise(rng);
      lp += 0.015 * (noise - lp);
      if (rng() < 0.00045 * (0.5 + p.snap)) {
        popEnv = 0.4 + rng() * 0.9;
        popSign = rng() > 0.5 ? 1 : -1;
      }
      popEnv *= Math.exp(-1 / (0.0018 * sampleRate));
      var hiss = noise * 0.012 * (0.5 + p.tone);
      buf[i] = (lp * 0.9 + popEnv * popSign * 0.75 + hiss) * attackEnv(t, 0.01);
    }
    filterBuf(buf, sampleRate, 'lowpass', 6500, 0.707, 0);
    filterBuf(buf, sampleRate, 'highpass', 120, 0.707, 0);
    var q = Object.assign({}, p, { lofi: Math.max(p.lofi, 0.3) });
    return finishVoice(buf, sampleRate, q);
  }
  // 逆向鈸（riser 用）：噪聲漸強後切斷
  function renderReverseCymbal(p, sampleRate) {
    var dur = 1.1 * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0xf3);
    var hpPrev = 0, hp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var noise = whiteNoise(rng);
      hp = 0.95 * (hp + noise - hpPrev);
      hpPrev = noise;
      var swell = Math.pow(clamp01(t / dur), 2.4);
      buf[i] = hp * swell * (0.5 + p.snap * 0.6);
    }
    filterBuf(buf, sampleRate, 'highpass', 4800, 0.707, 0);
    // 結尾硬切斷前留 3ms 防爆音
    fadeOutTail(buf, sampleRate, 0.003);
    return finishVoice(buf, sampleRate, p);
  }
  // 電子打擊（zap / blip，合成器風格點綴）
  function renderZap(p, sampleRate) {
    var dur = 0.22 * p.decay;
    var buf = alloc(dur, sampleRate);
    var f0 = 1400 * semitoneRatio(p.tune);
    var ph = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var freq = f0 * Math.exp(-t * 26) + 90;
      ph += 2 * Math.PI * freq / sampleRate;
      var sq = Math.sin(ph) >= 0 ? 1 : -1;
      buf[i] = lerp(Math.sin(ph), sq, p.tone * 0.6) * expEnv(t, dur * 0.9) * 0.7;
    }
    onePoleLowpass(buf, sampleRate, 2600 + p.tone * 5000);
    return finishVoice(buf, sampleRate, p);
  }

  // ---------------------------------------------------------------
  // 聲部註冊表
  // ---------------------------------------------------------------
  function voice(id, name, category, render, extraParams) {
    return {
      id: id,
      name: name,
      category: category,
      pitch: DRUM_MAP[id] !== undefined ? DRUM_MAP[id] : 60,
      params: paramSchema(extraParams),
      render: render
    };
  }
  var VOICES = {};
  [
    voice('kick', '大鼓', '大鼓', renderKick),
    voice('kick808', '808 長大鼓', '大鼓', renderKick808, {
      glide: { label: '滑音', min: 0, max: 1, step: 0.01, unit: '', def: 0 }
    }),
    voice('kick909', '909 大鼓', '大鼓', renderKick909),
    voice('kickLofi', 'LoFi 大鼓', '大鼓', renderKickLofi),
    voice('snare', '小鼓', '小鼓', renderSnare),
    voice('snare808', '808 小鼓', '小鼓', renderSnare808),
    voice('clap', '拍手', '小鼓', renderClap),
    voice('snap', '彈指', '小鼓', renderSnap),
    voice('brush', '刷鼓', '小鼓', renderBrush),
    voice('rim', '邊擊', '小鼓', renderRim),
    voice('closedHat', '閉合踩鈸', '銅鈸', renderClosedHat),
    voice('openHat', '開放踩鈸', '銅鈸', renderOpenHat),
    voice('pedalHat', '腳踩鈸', '銅鈸', renderPedalHat),
    voice('hat909Closed', '909 閉合鈸', '銅鈸', renderHat909Closed),
    voice('hat909Open', '909 開放鈸', '銅鈸', renderHat909Open),
    voice('crash', '崩鈸', '銅鈸', renderCrash),
    voice('splash', '水鈸', '銅鈸', renderSplash),
    voice('china', '中國鈸', '銅鈸', renderChina),
    voice('ride', '叮叮鈸', '銅鈸', renderRideMain),
    voice('rideBell', '叮叮鈴部', '銅鈸', renderRideBell),
    voice('hiTom', '高音通通鼓', '通通鼓', renderHiTom),
    voice('midTom', '中音通通鼓', '通通鼓', renderMidTom),
    voice('lowTom', '低音通通鼓', '通通鼓', renderLowTom),
    voice('floorTom', '落地鼓', '通通鼓', renderFloorTom),
    voice('cowbell', '牛鈴', '打擊樂', renderCowbellMain),
    voice('cowbell808', '808 牛鈴', '打擊樂', renderCowbell808),
    voice('shaker', '沙鈴', '打擊樂', renderShakerMain),
    voice('cabasa', '卡巴薩', '打擊樂', renderCabasa),
    voice('tambourine', '鈴鼓', '打擊樂', renderTambourine),
    voice('congaLow', '低音康加', '打擊樂', renderCongaLow),
    voice('congaHigh', '高音康加', '打擊樂', renderCongaHigh),
    voice('bongoLow', '低音邦哥', '打擊樂', renderBongoLow),
    voice('bongoHigh', '高音邦哥', '打擊樂', renderBongoHigh),
    voice('clave', '木棒', '打擊樂', renderClave),
    voice('woodblock', '木魚', '打擊樂', renderWoodblock),
    voice('agogoHigh', '阿哥哥高音', '打擊樂', renderAgogoHigh),
    voice('agogoLow', '阿哥哥低音', '打擊樂', renderAgogoLow),
    voice('triangle', '三角鐵', '打擊樂', renderTriangle),
    voice('vinylCrackle', '黑膠爆裂', '質感', renderVinylCrackle),
    voice('reverseCymbal', '逆向鈸', '質感', renderReverseCymbal),
    voice('zap', '電子 Zap', '質感', renderZap)
  ].forEach(function (v) { VOICES[v.id] = v; });
  // 補上 DRUM_MAP 中未直接註冊的別名音高
  DRUM_MAP.hat909Closed = 42;
  DRUM_MAP.hat909Open = 46;
  DRUM_MAP.reverseCymbal = 49;
  DRUM_MAP.zap = 83;
  DRUM_MAP.brush = 38;
  DRUM_MAP.snap = 39;

  function listVoices(category) {
    return Object.keys(VOICES)
      .map(function (id) { return VOICES[id]; })
      .filter(function (v) { return !category || v.category === category; });
  }
  function voiceForPitch(pitch) {
    return PITCH_TO_VOICE[pitch] || null;
  }
  // 渲染單一聲部：renderDrum('kick', {tune:2}, 44100) -> Float32Array
  function renderDrum(voiceId, params, sampleRate) {
    var def = VOICES[voiceId];
    if (!def) throw new Error('未知鼓聲部：' + voiceId);
    var sr = sampleRate || 44100;
    var p = resolveParams(def, params || {});
    return def.render(p, sr);
  }
  function renderDrumByPitch(pitch, params, sampleRate) {
    var id = voiceForPitch(pitch);
    if (!id) return null;
    return renderDrum(id, params, sampleRate);
  }
  // 依力度分層：弱擊更悶、強擊更亮（回傳調整後參數）
  function velocityLayerParams(baseParams, velocity) {
    var v = clamp01(velocity);
    var out = Object.assign({}, baseParams || {});
    out.velocity = v;
    var tone = isFiniteNumber(out.tone) ? out.tone : 0.5;
    var snap = isFiniteNumber(out.snap) ? out.snap : 0.5;
    out.tone = clamp01(tone * (0.55 + v * 0.65));
    out.snap = clamp01(snap * (0.4 + v * 0.85));
    out.decay = (isFiniteNumber(out.decay) ? out.decay : 1) * (0.8 + v * 0.35);
    return out;
  }
  function velocityLayerName(velocity) {
    var v = clamp01(velocity);
    if (v < 0.25) return 'pp 極弱';
    if (v < 0.45) return 'p 弱';
    if (v < 0.65) return 'mp 中弱';
    if (v < 0.82) return 'mf 中強';
    if (v < 0.94) return 'f 強';
    return 'ff 極強';
  }

  // ---------------------------------------------------------------
  // 鼓組（Kits）：聲部對照 + 參數微調
  // ---------------------------------------------------------------
  function kit(id, name, desc, map, tweaks) {
    return { id: id, name: name, description: desc, map: map || {}, tweaks: tweaks || {} };
  }
  // 預設對照：每個邏輯槽位對應同名聲部
  var KIT_SLOTS = ['kick', 'snare', 'clap', 'closedHat', 'openHat', 'pedalHat',
    'crash', 'ride', 'rideBell', 'hiTom', 'midTom', 'lowTom', 'floorTom',
    'rim', 'cowbell', 'shaker', 'tambourine', 'congaLow', 'congaHigh',
    'bongoLow', 'bongoHigh', 'clave', 'woodblock', 'splash', 'china'];
  var KITS = {};
  [
    kit('acoustic', '原聲鼓組', '自然房間感的原聲套鼓', {}, {
      kick: { tone: 0.55, snap: 0.5, room: 0.25 },
      snare: { tone: 0.6, snap: 0.55, room: 0.3 },
      closedHat: { tone: 0.55, room: 0.15 },
      crash: { room: 0.35, decay: 1.1 },
      ride: { room: 0.3 },
      hiTom: { room: 0.25 }, midTom: { room: 0.25 },
      lowTom: { room: 0.25 }, floorTom: { room: 0.3 }
    }),
    kit('kit808', '808 經典', '長大鼓、牛鈴與金屬鈸', {
      kick: 'kick808', snare: 'snare808', cowbell: 'cowbell808'
    }, {
      kick: { decay: 1.4, tone: 0.45, snap: 0.6 },
      snare: { tone: 0.7, snap: 0.7 },
      closedHat: { decay: 0.8, tone: 0.65 },
      openHat: { decay: 1.2 },
      clap: { tone: 0.65 },
      cowbell: { decay: 1.2 }
    }),
    kit('kit909', '909 舞曲', '硬派大鼓與嘶嘶鈸聲', {
      kick: 'kick909', closedHat: 'hat909Closed', openHat: 'hat909Open'
    }, {
      kick: { snap: 0.8, tone: 0.65 },
      snare: { snap: 0.75, tone: 0.7 },
      closedHat: { tone: 0.75 },
      openHat: { decay: 1.1, tone: 0.75 },
      clap: { snap: 0.8 }
    }),
    kit('lofi', 'LoFi 臥室', '降位元、悶悶的黑膠質感', {
      kick: 'kickLofi'
    }, {
      kick: { lofi: 0.7, tone: 0.35 },
      snare: { lofi: 0.6, tone: 0.4, decay: 0.85 },
      closedHat: { lofi: 0.55, tone: 0.35, decay: 0.8 },
      openHat: { lofi: 0.5, tone: 0.4 },
      clap: { lofi: 0.6 },
      rim: { lofi: 0.5 }
    }),
    kit('edm', 'EDM 主舞台', '大顆大鼓、亮鈸、強拍手', {
      kick: 'kick909', closedHat: 'hat909Closed', openHat: 'hat909Open'
    }, {
      kick: { snap: 0.9, tone: 0.75, decay: 0.9, drive: 0.15 },
      clap: { snap: 0.9, level: 1.1 },
      snare: { snap: 0.85, tone: 0.8 },
      crash: { tone: 0.8, decay: 1.2 },
      openHat: { tone: 0.85 }
    }),
    kit('rock', '搖滾現場', '厚實小鼓與房間尾巴', {}, {
      kick: { tone: 0.6, snap: 0.65, room: 0.35, drive: 0.1 },
      snare: { tone: 0.7, snap: 0.8, room: 0.45, level: 1.05 },
      crash: { room: 0.4, decay: 1.25 },
      floorTom: { room: 0.4 },
      ride: { room: 0.35, tone: 0.65 }
    }),
    kit('jazz', '爵士刷鼓', '刷鼓、叮叮鈸與輕踩鈸', {
      snare: 'brush'
    }, {
      kick: { tone: 0.35, snap: 0.3, level: 0.75, room: 0.3 },
      snare: { tone: 0.5, snap: 0.4, room: 0.35 },
      ride: { tone: 0.6, room: 0.4, decay: 1.2 },
      pedalHat: { level: 0.9 },
      closedHat: { level: 0.7 }
    }),
    kit('latin', '拉丁打擊', '康加、邦哥、木棒與牛鈴', {}, {
      kick: { level: 0.8, tone: 0.5 },
      congaLow: { tone: 0.65 }, congaHigh: { tone: 0.65 },
      bongoLow: { tone: 0.7 }, bongoHigh: { tone: 0.7 },
      clave: { level: 1.1 }, cowbell: { level: 0.9 },
      shaker: { level: 0.9 }, cabasa: { level: 0.9 }
    }),
    kit('trap', 'Trap', '808 滑音大鼓與碎鈸', {
      kick: 'kick808', snare: 'snare808', closedHat: 'hat909Closed'
    }, {
      kick: { decay: 1.7, tone: 0.5, snap: 0.55, drive: 0.12 },
      snare: { snap: 0.85, tone: 0.75 },
      clap: { snap: 0.85, decay: 0.9 },
      closedHat: { decay: 0.65, tone: 0.8 },
      openHat: { decay: 0.9, tone: 0.8 }
    }),
    kit('dnb', 'Drum & Bass', '緊湊快速、切分小鼓', {}, {
      kick: { decay: 0.75, snap: 0.85, tone: 0.65 },
      snare: { decay: 0.8, snap: 0.9, tone: 0.8 },
      closedHat: { decay: 0.7, tone: 0.8 },
      openHat: { decay: 0.8 },
      ride: { tone: 0.75, decay: 0.9 }
    }),
    kit('funk', '放克', '乾脆小鼓、鬼音與開鈸', {}, {
      kick: { tone: 0.55, snap: 0.7, decay: 0.85 },
      snare: { tone: 0.75, snap: 0.85, decay: 0.85 },
      closedHat: { tone: 0.7, decay: 0.85 },
      openHat: { tone: 0.7 },
      rim: { level: 1.05 }
    }),
    kit('metal', '金屬', '雙踏感大鼓、爆裂小鼓、中國鈸', {}, {
      kick: { snap: 0.95, tone: 0.8, decay: 0.8, drive: 0.2 },
      snare: { snap: 0.95, tone: 0.85, room: 0.3 },
      china: { level: 1.05, decay: 1.1 },
      crash: { tone: 0.85 },
      floorTom: { snap: 0.8 }
    }),
    kit('vintage', '復古鼓機', '溫暖飽和的老機器味', {
      kick: 'kick808', snare: 'snare808', cowbell: 'cowbell808'
    }, {
      kick: { decay: 1.1, lofi: 0.25, tone: 0.45 },
      snare: { lofi: 0.3, tone: 0.55 },
      closedHat: { lofi: 0.3, tone: 0.5 },
      clap: { lofi: 0.3 }
    }),
    kit('percussion', '純打擊樂', '以手鼓與小打擊為主', {
      kick: 'congaLow', snare: 'bongoHigh'
    }, {
      shaker: { level: 1.1 }, tambourine: { level: 1.05 },
      congaLow: { level: 1.05 }, congaHigh: { level: 1.05 },
      clave: { level: 1.05 }, woodblock: { level: 1.0 }
    })
  ].forEach(function (k) { KITS[k.id] = k; });

  function listKits() {
    return Object.keys(KITS).map(function (id) { return KITS[id]; });
  }
  // 解析鼓組中某槽位實際使用的聲部與參數
  function resolveKitVoice(kitId, slot, userParams) {
    var k = KITS[kitId] || KITS.acoustic;
    var voiceId = (k.map && k.map[slot]) || slot;
    if (!VOICES[voiceId]) voiceId = slot;
    var params = {};
    var tweaks = (k.tweaks && k.tweaks[slot]) || {};
    Object.keys(tweaks).forEach(function (key) { params[key] = tweaks[key]; });
    if (userParams) {
      Object.keys(userParams).forEach(function (key) { params[key] = userParams[key]; });
    }
    return { voiceId: voiceId, params: params, kit: k };
  }
  function renderKitDrum(kitId, slot, userParams, sampleRate) {
    var resolved = resolveKitVoice(kitId, slot, userParams);
    return renderDrum(resolved.voiceId, resolved.params, sampleRate);
  }
  // 依音高 + 鼓組渲染（DAW 播放路徑）
  function renderKitByPitch(kitId, pitch, userParams, sampleRate) {
    var slot = voiceForPitch(pitch);
    if (!slot) return null;
    return renderKitDrum(kitId, slot, userParams, sampleRate);
  }

  // ---------------------------------------------------------------
  // 節奏型態庫：16 分音符步進字串
  // X=重音(1.0) x=正常(0.8) o=鬼音(0.42) .=休止，長度 16 = 一小節
  // ---------------------------------------------------------------
  function pattern(id, name, genre, bpm, swing, steps) {
    return { id: id, name: name, genre: genre, bpm: bpm, swing: swing || 0, steps: steps };
  }
  var PATTERNS = {};
  [
    pattern('rock-basic', '搖滾基本', '搖滾', 120, 0, {
      kick: 'X.......X.......',
      snare: '....X.......X...',
      closedHat: 'x.x.x.x.x.x.x.x.',
      crash: 'X...............'
    }),
    pattern('rock-drive', '搖滾驅動', '搖滾', 140, 0, {
      kick: 'X.....x.X.......',
      snare: '....X.......X...',
      closedHat: 'xxxxxxxxxxxxxxxx',
      openHat: '..............x.'
    }),
    pattern('rock-half', '半拍搖滾', '搖滾', 82, 0, {
      kick: 'X...............',
      snare: '........X.......',
      closedHat: 'x...x...x...x...',
      floorTom: '..............x.'
    }),
    pattern('punk-fast', '龐克疾走', '搖滾', 180, 0, {
      kick: 'X...X...X...X...',
      snare: '....X.......X...',
      closedHat: 'xxxxxxxxxxxxxxxx'
    }),
    pattern('funk-pocket', '放克口袋', '放克', 98, 0.08, {
      kick: 'X.....x...x.....',
      snare: '....X..o....X.o.',
      closedHat: 'x.xxx.xxx.xxx.xx',
      openHat: '..............x.'
    }),
    pattern('funk-ghost', '放克鬼音', '放克', 102, 0.1, {
      kick: 'X..x....X.......',
      snare: '..o.X..o..o.X.o.',
      closedHat: 'xxxxxxxxxxxxxxxx',
      rim: '......x.........'
    }),
    pattern('hiphop-boom', 'Boom Bap', '嘻哈', 90, 0.14, {
      kick: 'X......x..X.....',
      snare: '....X.......X...',
      closedHat: 'x.x.x.x.x.x.x.xx',
      openHat: '..............x.'
    }),
    pattern('hiphop-dusty', '灰塵嘻哈', '嘻哈', 84, 0.18, {
      kick: 'X.....x....x....',
      snare: '....X.......X..o',
      closedHat: 'x..xx..xx..xx..x',
      vinylCrackle: 'X...............'
    }),
    pattern('trap-basic', 'Trap 基本', 'Trap', 140, 0, {
      kick: 'X.....x...x.....',
      snare: '........X.......',
      closedHat: 'xxxxxxxxxxxxxxxx',
      openHat: '..............x.'
    }),
    pattern('trap-rolls', 'Trap 碎鈸', 'Trap', 145, 0, {
      kick: 'X....x....x.....',
      clap: '........X.......',
      closedHat: 'xxx.xxx.xxxxxxxx',
      kick808: 'X...............'
    }),
    pattern('house-four', 'House 四拍', 'House', 124, 0, {
      kick: 'X...X...X...X...',
      clap: '....X.......X...',
      closedHat: '..x...x...x...x.',
      openHat: 'x...x...x...x...'
    }),
    pattern('house-deep', '深邃 House', 'House', 122, 0.06, {
      kick: 'X...X...X...X...',
      rim: '....x.......x...',
      closedHat: '..x...x...x...x.',
      shaker: 'x.x.x.x.x.x.x.x.'
    }),
    pattern('techno-drive', 'Techno 驅動', 'Techno', 132, 0, {
      kick: 'X...X...X...X...',
      closedHat: '..x...x...x...x.',
      openHat: 'x.......x.......',
      clap: '....x.......x...'
    }),
    pattern('techno-rumble', 'Techno 隆隆', 'Techno', 135, 0, {
      kick: 'X...X...X...X...',
      floorTom: '..x...x...x...x.',
      closedHat: 'x.x.x.x.x.x.x.x.',
      ride: '..x...x...x...x.'
    }),
    pattern('dnb-two', 'DnB 兩步', 'DnB', 174, 0, {
      kick: 'X.........x.....',
      snare: '....X.......X...',
      closedHat: 'x.x.x.x.x.x.x.x.',
      openHat: '..............x.'
    }),
    pattern('dnb-amen', 'Amen 風格', 'DnB', 176, 0.04, {
      kick: 'X......x..x.....',
      snare: '....X..o....X.o.',
      closedHat: 'xxxxxxxxxxxxxxxx',
      ride: 'x...x...x...x...'
    }),
    pattern('jungle-chop', '叢林切分', 'DnB', 170, 0.06, {
      kick: 'X..x......x.....',
      snare: '....X.....x.X...',
      closedHat: 'x.xx.x.xxx.xx.x.',
      crash: 'X...............'
    }),
    pattern('reggae-one', '雷鬼 One Drop', '雷鬼', 76, 0.05, {
      kick: '........X.......',
      rim: '........X.......',
      closedHat: 'x.x.x.x.x.x.x.x.',
      pedalHat: 'x...x...x...x...'
    }),
    pattern('reggae-steppers', '雷鬼 Steppers', '雷鬼', 78, 0.03, {
      kick: 'X...X...X...X...',
      rim: '....X.......X...',
      closedHat: '..x...x...x...x.',
      shaker: 'xxxxxxxxxxxxxxxx'
    }),
    pattern('dub-space', 'Dub 空間', '雷鬼', 72, 0.08, {
      kick: 'X......x........',
      rim: '....X.......X...',
      closedHat: 'x.....x.x.....x.',
      cowbell: '..............x.'
    }),
    pattern('bossa-nova', '巴薩諾瓦', '拉丁', 132, 0.04, {
      kick: 'X.....x...x.....',
      rim: '..x...x...x..x..',
      closedHat: 'x.x.x.x.x.x.x.x.',
      shaker: 'xxxxxxxxxxxxxxxx'
    }),
    pattern('samba-drive', '森巴驅動', '拉丁', 104, 0.05, {
      kick: 'X..x..x.X..x..x.',
      snare: '..o...o...o...o.',
      closedHat: 'xxxxxxxxxxxxxxxx',
      tambourine: 'x.x.x.x.x.x.x.x.'
    }),
    pattern('salsa-clave', '騷莎 Clave', '拉丁', 96, 0.03, {
      clave: 'x..x..x...x.x...',
      congaLow: 'x...x...x...x...',
      congaHigh: '..x...x...x...x.',
      cowbell: 'x.x.x.x.x.x.x.x.'
    }),
    pattern('afrobeat-groove', 'Afrobeat 律動', '世界', 112, 0.06, {
      kick: 'X.....x...x.....',
      snare: '..o.X..o....X.o.',
      closedHat: 'x.xxx.xxx.xxx.xx',
      shaker: 'xxxxxxxxxxxxxxxx',
      congaHigh: '....x.......x...'
    }),
    pattern('swing-ride', '搖擺叮叮鈸', '爵士', 160, 0.32, {
      ride: 'x..x.x..x..x.x..',
      pedalHat: '....x.......x...',
      kick: 'x...x...x...x...',
      brush: '..o...o...o...o.'
    }),
    pattern('swing-brush', '刷鼓慢搖擺', '爵士', 96, 0.3, {
      brush: 'x...x...x...x...',
      ride: 'x..x.x..x..x.x..',
      pedalHat: '....x.......x...',
      kick: 'o...o...o...o...'
    }),
    pattern('bebop-fast', '咆勃快板', '爵士', 220, 0.28, {
      ride: 'x..x.x..x..x.x..',
      pedalHat: '....x.......x...',
      snare: '..o.....o.......',
      kick: '......o.......o.'
    }),
    pattern('metal-double', '金屬雙踏', '金屬', 160, 0, {
      kick: 'xxxxxxxxxxxxxxxx',
      snare: '....X.......X...',
      closedHat: 'x...x...x...x...',
      china: 'X...............'
    }),
    pattern('metal-blast', '金屬 Blast', '金屬', 200, 0, {
      kick: 'x.x.x.x.x.x.x.x.',
      snare: '.x.x.x.x.x.x.x.x',
      ride: 'x.x.x.x.x.x.x.x.',
      crash: 'X...............'
    }),
    pattern('metal-gallop', '金屬奔馳', '金屬', 150, 0, {
      kick: 'x.xx.xx.xx.xx.xx',
      snare: '....X.......X...',
      closedHat: 'x.x.x.x.x.x.x.x.'
    }),
    pattern('pop-groove', '流行律動', '流行', 108, 0, {
      kick: 'X.....x.X.......',
      snare: '....X.......X...',
      closedHat: 'x.x.x.x.x.x.x.x.',
      tambourine: '....x.......x...'
    }),
    pattern('pop-ballad', '流行抒情', '流行', 72, 0, {
      kick: 'X.......x.......',
      snare: '....X.......X...',
      closedHat: 'x...x...x...x...',
      shaker: 'x.x.x.x.x.x.x.x.'
    }),
    pattern('disco-four', '迪斯可四拍', '迪斯可', 118, 0, {
      kick: 'X...X...X...X...',
      snare: '....X.......X...',
      openHat: '..x...x...x...x.',
      closedHat: 'x...x...x...x...'
    }),
    pattern('disco-funk', '迪斯可放克', '迪斯可', 116, 0.05, {
      kick: 'X.....x...x.....',
      snare: '....X.......X...',
      closedHat: 'x.xxx.xxx.xxx.xx',
      openHat: '..............x.',
      cowbell: '....x.......x...'
    }),
    pattern('motown', '摩城', '靈魂', 112, 0.04, {
      kick: 'X...X...X...X...',
      snare: '....X.......X...',
      tambourine: 'x.x.x.x.x.x.x.x.',
      closedHat: 'x.x.x.x.x.x.x.x.'
    }),
    pattern('soul-slow', '靈魂慢板', '靈魂', 68, 0.1, {
      kick: 'X......x........',
      snare: '....X.......X...',
      closedHat: 'x..xx..xx..xx..x',
      rim: '..............x.'
    }),
    pattern('rnb-smooth', 'R&B 滑順', 'R&B', 88, 0.12, {
      kick: 'X.....x....x....',
      snare: '....X.......X...',
      closedHat: 'x.x.x.x.x.x.x.xx',
      snap: '....x.......x...'
    }),
    pattern('lofi-chill', 'LoFi 放鬆', 'LoFi', 78, 0.16, {
      kickLofi: 'X.....x...x.....',
      snare: '....X.......X...',
      closedHat: 'x..xx..xx..xx..x',
      vinylCrackle: 'X...............'
    }),
    pattern('breakbeat', '碎拍', '電子', 130, 0.05, {
      kick: 'X......x..x.....',
      snare: '....X..o....X...',
      closedHat: 'x.xxx.xxx.xxx.xx',
      openHat: '..............x.'
    }),
    pattern('garage-2step', 'Garage 兩步', '電子', 132, 0.1, {
      kick: 'X......x........',
      snare: '....X.......X...',
      closedHat: '..x...x...x...x.',
      shaker: 'x.x.x.x.x.x.x.x.'
    }),
    pattern('dubstep-half', 'Dubstep 半拍', '電子', 140, 0, {
      kick: 'X......x........',
      snare: '........X.......',
      closedHat: 'x.x.x.x.x.x.x.x.',
      openHat: '....x...........'
    }),
    pattern('trance-drive', 'Trance 驅動', '電子', 138, 0, {
      kick: 'X...X...X...X...',
      closedHat: '..x...x...x...x.',
      clap: '....X.......X...',
      ride: 'x.x.x.x.x.x.x.x.'
    }),
    pattern('country-train', '鄉村火車', '鄉村', 132, 0.04, {
      kick: 'X...x...X...x...',
      snare: '..x...x...x...x.',
      closedHat: 'x.x.x.x.x.x.x.x.',
      rim: '....x.......x...'
    }),
    pattern('blues-shuffle', '藍調 Shuffle', '藍調', 104, 0.3, {
      kick: 'X.....x...x.....',
      snare: '....X.......X...',
      closedHat: 'x..x.x..x..x.x..',
      ride: 'x..x.x..x..x.x..'
    }),
    pattern('waltz-34', '華爾滋 3/4', '古典', 150, 0, {
      kick: 'X...........',
      snare: '....x...x...',
      closedHat: 'x...x...x...',
      crash: 'X...........'
    }),
    pattern('march', '進行曲', '古典', 120, 0, {
      kick: 'X.......X.......',
      snare: 'x.x.x.x.x.x.x.x.',
      crash: 'X...............',
      floorTom: '....x.......x...'
    }),
    pattern('salsa-mambo', '曼波', '拉丁', 100, 0.03, {
      cowbell: 'x.x.x.x.x.x.x.x.',
      congaLow: 'x..x....x..x....',
      congaHigh: '....x.......x...',
      clave: 'x..x..x...x.x...',
      timbale: 'x.x.x.x.x.x.x.x.'
    }),
    pattern('reggaeton', '雷鬼動 Dembow', '拉丁', 92, 0.02, {
      kick: 'X......x..x.....',
      snare: '...x..x....x..x.',
      closedHat: 'x.x.x.x.x.x.x.x.',
      shaker: 'xxxxxxxxxxxxxxxx'
    }),
    pattern('kpop-drive', 'K-Pop 驅動', '流行', 128, 0, {
      kick: 'X.....x.X.......',
      clap: '....X.......X...',
      closedHat: 'xxxxxxxxxxxxxxxx',
      snap: '..x...x...x...x.'
    }),
    pattern('citypop', 'City Pop', '流行', 104, 0.05, {
      kick: 'X.....x...x.....',
      snare: '....X.......X...',
      closedHat: 'x.xxx.xxx.xxx.xx',
      openHat: '..............x.',
      cowbell: '..............x.'
    }),
    pattern('ambient-pulse', '氛圍脈動', '氛圍', 70, 0, {
      kick: 'X...............',
      shaker: 'x...x...x...x...',
      triangle: '........x.......',
      reverseCymbal: '............x...'
    }),
    pattern('industrial', '工業', '電子', 128, 0, {
      kick: 'X...X...X...X...',
      snare: '....X.......X...',
      zap: '..x...x...x...x.',
      china: '..............X.'
    })
  ].forEach(function (pt) { PATTERNS[pt.id] = pt; });
  // timbale 槽位以 woodblock 代替（型態中出現時對照）
  var SLOT_ALIASES = { timbale: 'woodblock' };

  function listPatterns(genre) {
    return Object.keys(PATTERNS)
      .map(function (id) { return PATTERNS[id]; })
      .filter(function (pt) { return !genre || pt.genre === genre; });
  }
  function patternGenres() {
    var seen = {};
    listPatterns().forEach(function (pt) { seen[pt.genre] = true; });
    return Object.keys(seen);
  }
  function stepVelocity(ch) {
    if (ch === 'X') return 1;
    if (ch === 'x') return 0.8;
    if (ch === 'o') return 0.42;
    if (ch === 'g') return 0.3;
    return 0;
  }
  function patternLengthSteps(pt) {
    var max = 0;
    Object.keys(pt.steps).forEach(function (slot) {
      max = Math.max(max, pt.steps[slot].length);
    });
    return max || 16;
  }

  // ---------------------------------------------------------------
  // 型態 -> Clip、律動、人性化、過門生成
  // ---------------------------------------------------------------
  // Note = {id, pitch, start, length, velocity}；start/length 以拍（beat）計
  function makeNote(pitch, start, length, velocity) {
    return {
      id: nextId('note'),
      pitch: pitch,
      start: start,
      length: length,
      velocity: clamp01(velocity)
    };
  }
  function slotPitch(slot) {
    var real = SLOT_ALIASES[slot] || slot;
    if (DRUM_MAP[real] !== undefined) return DRUM_MAP[real];
    if (VOICES[real]) return VOICES[real].pitch;
    return 60;
  }
  // 將型態轉為 Clip；bars 小節、options: {swing, humanize, seed, velocityScale, startBeat}
  function patternToClip(patternOrId, bars, options) {
    var pt = typeof patternOrId === 'string' ? PATTERNS[patternOrId] : patternOrId;
    if (!pt) throw new Error('未知節奏型態：' + patternOrId);
    var opts = options || {};
    var barCount = Math.max(1, Math.round(bars || 1));
    var stepsPerBar = patternLengthSteps(pt);
    var beatsPerBar = stepsPerBar / 4; // 16 步 = 4 拍；12 步 = 3 拍
    var stepBeats = beatsPerBar / stepsPerBar;
    var swing = opts.swing !== undefined ? opts.swing : (pt.swing || 0);
    var notes = [];
    var rng = makeRng(opts.seed || hashString(pt.id));
    for (var bar = 0; bar < barCount; bar++) {
      Object.keys(pt.steps).forEach(function (slot) {
        var row = pt.steps[slot];
        for (var s = 0; s < row.length; s++) {
          var vel = stepVelocity(row[s]);
          if (vel <= 0) continue;
          var start = bar * beatsPerBar + s * stepBeats;
          // Swing：奇數 16 分音符延後
          if (s % 2 === 1) start += swing * stepBeats * 0.66;
          if (opts.humanize) {
            start += (rng() - 0.5) * 0.03 * opts.humanize;
            vel *= 1 + (rng() - 0.5) * 0.24 * opts.humanize;
          }
          vel *= opts.velocityScale || 1;
          notes.push(makeNote(slotPitch(slot), start, stepBeats * 0.9, vel));
        }
      });
    }
    notes.sort(function (a, b) { return a.start - b.start || a.pitch - b.pitch; });
    return {
      id: nextId('clip'),
      name: pt.name,
      startBeat: opts.startBeat || 0,
      lengthBeats: beatsPerBar * barCount,
      notes: notes,
      loopCount: 1,
      muted: false,
      patternId: pt.id,
      bpm: pt.bpm
    };
  }
  // 對既有音符套用 swing（以 16 分音符格為準）
  function applySwing(notes, swingAmount, gridBeats) {
    var grid = gridBeats || 0.25;
    return notes.map(function (n) {
      var idx = Math.round(n.start / grid);
      var copy = Object.assign({}, n);
      if (idx % 2 === 1) copy.start = n.start + swingAmount * grid * 0.66;
      return copy;
    });
  }
  // Groove 範本：每 16 分位置的時間/力度偏移
  var GROOVES = {
    straight: { name: '直拍', timing: [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
      velocity: [1,0.9,0.95,0.9,1,0.9,0.95,0.9,1,0.9,0.95,0.9,1,0.9,0.95,0.9] },
    swingLight: { name: '輕搖擺', timing: [0,0.02,0,0.02,0,0.02,0,0.02,0,0.02,0,0.02,0,0.02,0,0.02],
      velocity: [1,0.85,0.95,0.85,1,0.85,0.95,0.85,1,0.85,0.95,0.85,1,0.85,0.95,0.85] },
    swingHeavy: { name: '重搖擺', timing: [0,0.055,0,0.055,0,0.055,0,0.055,0,0.055,0,0.055,0,0.055,0,0.055],
      velocity: [1,0.8,0.92,0.8,1,0.8,0.92,0.8,1,0.8,0.92,0.8,1,0.8,0.92,0.8] },
    laidBack: { name: '慵懶拖拍', timing: [0.012,0.018,0.012,0.02,0.012,0.018,0.012,0.02,0.012,0.018,0.012,0.02,0.012,0.018,0.012,0.02],
      velocity: [0.95,0.85,0.9,0.85,0.95,0.85,0.9,0.85,0.95,0.85,0.9,0.85,0.95,0.85,0.9,0.85] },
    pushing: { name: '往前推', timing: [-0.01,-0.006,-0.01,-0.006,-0.01,-0.006,-0.01,-0.006,-0.01,-0.006,-0.01,-0.006,-0.01,-0.006,-0.01,-0.006],
      velocity: [1.02,0.92,0.97,0.92,1.02,0.92,0.97,0.92,1.02,0.92,0.97,0.92,1.02,0.92,0.97,0.92] },
    funky: { name: '放克律動', timing: [0,0.015,-0.005,0.025,0,0.015,-0.005,0.03,0,0.015,-0.005,0.025,0,0.015,-0.005,0.035],
      velocity: [1,0.7,0.9,0.65,1,0.7,0.9,0.6,1,0.7,0.9,0.65,1,0.7,0.9,0.55] },
    halftime: { name: '半拍感', timing: [0,0.01,0,0.01,0,0.01,0,0.01,0,0.01,0,0.01,0,0.01,0,0.01],
      velocity: [1,0.8,0.85,0.8,0.9,0.8,0.85,0.8,1,0.8,0.85,0.8,0.9,0.8,0.85,0.8] }
  };
  function applyGroove(notes, grooveId, amount) {
    var groove = GROOVES[grooveId] || GROOVES.straight;
    var amt = amount === undefined ? 1 : clamp(amount, 0, 2);
    return notes.map(function (n) {
      var idx = ((Math.round(n.start / 0.25) % 16) + 16) % 16;
      var copy = Object.assign({}, n);
      copy.start = Math.max(0, n.start + groove.timing[idx] * amt);
      copy.velocity = clamp01(n.velocity * lerp(1, groove.velocity[idx], clamp01(amt)));
      return copy;
    });
  }
  // 人性化：種子亂數微調時間/力度，可重現
  function humanizeNotes(notes, amount, seed) {
    var amt = amount === undefined ? 0.5 : clamp(amount, 0, 1);
    var rng = makeRng(seed || 424242);
    return notes.map(function (n) {
      var copy = Object.assign({}, n);
      // 強拍少動、弱拍多動，比較像真人
      var beatPhase = Math.abs(n.start - Math.round(n.start));
      var looseness = 0.4 + beatPhase * 1.6;
      copy.start = Math.max(0, n.start + (rng() - 0.5) * 0.045 * amt * looseness);
      copy.velocity = clamp01(n.velocity * (1 + (rng() - 0.5) * 0.3 * amt));
      copy.length = Math.max(0.05, n.length * (1 + (rng() - 0.5) * 0.2 * amt));
      return copy;
    });
  }
  // 量化到格線（可部分量化）
  function quantizeNotes(notes, gridBeats, strength) {
    var grid = gridBeats || 0.25;
    var str = strength === undefined ? 1 : clamp01(strength);
    return notes.map(function (n) {
      var copy = Object.assign({}, n);
      var snapped = Math.round(n.start / grid) * grid;
      copy.start = lerp(n.start, snapped, str);
      return copy;
    });
  }
  // 歐幾里得節奏：將 pulses 均勻分布在 steps 中
  function euclidean(pulses, steps, rotation) {
    var result = new Array(steps).fill(0);
    if (pulses <= 0) return result;
    if (pulses >= steps) return result.fill(1);
    var bucket = 0;
    for (var i = 0; i < steps; i++) {
      bucket += pulses;
      if (bucket >= steps) {
        bucket -= steps;
        result[i] = 1;
      }
    }
    var rot = ((rotation || 0) % steps + steps) % steps;
    return result.slice(rot).concat(result.slice(0, rot));
  }
  function euclideanClip(slot, pulses, steps, bars, options) {
    var opts = options || {};
    var hits = euclidean(pulses, steps, opts.rotation || 0);
    var stepBeats = 4 / steps;
    var notes = [];
    for (var bar = 0; bar < (bars || 1); bar++) {
      hits.forEach(function (hit, s) {
        if (!hit) return;
        var vel = s % 4 === 0 ? 1 : 0.78;
        notes.push(makeNote(slotPitch(slot), bar * 4 + s * stepBeats, stepBeats * 0.9, vel));
      });
    }
    return {
      id: nextId('clip'), name: '歐幾里得 ' + pulses + '/' + steps,
      startBeat: 0, lengthBeats: 4 * (bars || 1), notes: notes,
      loopCount: 1, muted: false
    };
  }
  // 過門生成器：通通鼓下行 / 小鼓漸強 / 崩鈸收尾等
  function generateFill(style, bars, options) {
    var opts = options || {};
    var rng = makeRng(opts.seed || 98765);
    var barCount = Math.max(1, bars || 1);
    var totalBeats = barCount * 4;
    var notes = [];
    var intensity = opts.intensity === undefined ? 0.8 : clamp01(opts.intensity);
    function add(slot, start, vel) {
      notes.push(makeNote(slotPitch(slot), start, 0.22, vel));
    }
    if (style === 'tomRun') {
      var toms = ['hiTom', 'midTom', 'lowTom', 'floorTom'];
      var count = Math.round(8 + intensity * 8) * barCount;
      for (var i = 0; i < count; i++) {
        var pos = i / count;
        var tomIdx = Math.min(toms.length - 1, Math.floor(pos * toms.length));
        add(toms[tomIdx], pos * totalBeats, 0.55 + pos * 0.45);
      }
      add('crash', totalBeats - 0.001, 0.9);
    } else if (style === 'snareBuild') {
      var steps = 16 * barCount;
      for (var s = 0; s < steps; s++) {
        var p = s / steps;
        // 前半 8 分、後半 16 分的感覺用密度表現
        if (p < 0.5 && s % 2 === 1) continue;
        add('snare', s * (totalBeats / steps), 0.3 + p * 0.7);
      }
      add('kick', totalBeats - 0.001, 1);
    } else if (style === 'kickDouble') {
      for (var b = 0; b < barCount * 4; b++) {
        add('kick', b, 0.9);
        add('kick', b + 0.5, 0.75);
        if (rng() > 0.5) add('kick', b + 0.75, 0.6);
      }
      add('snare', 1, 0.95);
      if (barCount > 1) add('snare', 5, 0.95);
      add('crash', totalBeats - 0.001, 0.85);
    } else if (style === 'hatOpen') {
      for (var h = 0; h < 16 * barCount; h++) {
        var hp = h / (16 * barCount);
        add(hp > 0.6 ? 'openHat' : 'closedHat', h * 0.25, 0.5 + hp * 0.5);
      }
      add('kick', 0, 1);
      add('snare', totalBeats - 1, 0.95);
    } else if (style === 'latinBreak') {
      var seq = ['congaHigh', 'congaLow', 'bongoHigh', 'bongoLow',
        'cowbell', 'clave', 'woodblock', 'tambourine'];
      for (var q = 0; q < 16 * barCount; q++) {
        if (rng() < 0.25) continue;
        add(seq[q % seq.length], q * 0.25, 0.55 + rng() * 0.4);
      }
    } else { // random：依密度隨機撒點，尾巴收束
      var slots = ['kick', 'snare', 'hiTom', 'midTom', 'floorTom', 'rim'];
      for (var r = 0; r < 16 * barCount; r++) {
        var rp = r / (16 * barCount);
        if (rng() > 0.35 + rp * 0.6 * intensity) continue;
        add(pick(rng, slots), r * 0.25, 0.5 + rp * 0.5);
      }
      add('crash', totalBeats - 0.001, 0.9);
    }
    notes.sort(function (a, b2) { return a.start - b2.start; });
    return {
      id: nextId('clip'), name: '過門 ' + style, startBeat: 0,
      lengthBeats: totalBeats, notes: notes, loopCount: 1, muted: false
    };
  }
  // 型態變異：增刪音符、換聲部，種子可重現
  function mutatePattern(patternOrId, amount, seed) {
    var pt = typeof patternOrId === 'string' ? PATTERNS[patternOrId] : patternOrId;
    if (!pt) throw new Error('未知節奏型態：' + patternOrId);
    var rng = makeRng(seed || 13579);
    var amt = clamp01(amount === undefined ? 0.3 : amount);
    var steps = {};
    Object.keys(pt.steps).forEach(function (slot) {
      var row = pt.steps[slot].split('');
      for (var i = 0; i < row.length; i++) {
        var r = rng();
        if (row[i] !== '.' && r < amt * 0.35) row[i] = '.';
        else if (row[i] === '.' && r < amt * 0.22) row[i] = rng() > 0.4 ? 'x' : 'o';
        else if (row[i] === 'x' && r < amt * 0.2) row[i] = 'X';
        else if (row[i] === 'X' && r < amt * 0.15) row[i] = 'o';
      }
      steps[slot] = row.join('');
    });
    return {
      id: pt.id + '-mut', name: pt.name + '（變異）', genre: pt.genre,
      bpm: pt.bpm, swing: pt.swing, steps: steps
    };
  }
  // 合併兩個 Clip（例如基本型態 + 過門覆蓋最後一小節）
  function mergeClips(base, overlay, overlayStartBeat) {
    var start = overlayStartBeat || 0;
    var kept = base.notes.filter(function (n) { return n.start < start; });
    var added = overlay.notes.map(function (n) {
      var copy = Object.assign({}, n);
      copy.start = n.start + start;
      copy.id = nextId('note');
      return copy;
    });
    var notes = kept.concat(added).sort(function (a, b) { return a.start - b.start; });
    return {
      id: nextId('clip'), name: base.name + ' + ' + overlay.name,
      startBeat: base.startBeat || 0,
      lengthBeats: Math.max(base.lengthBeats, start + overlay.lengthBeats),
      notes: notes, loopCount: base.loopCount || 1, muted: false
    };
  }
  function clipStats(clip) {
    var byPitch = {};
    var velSum = 0;
    clip.notes.forEach(function (n) {
      byPitch[n.pitch] = (byPitch[n.pitch] || 0) + 1;
      velSum += n.velocity;
    });
    return {
      noteCount: clip.notes.length,
      lengthBeats: clip.lengthBeats,
      density: clip.lengthBeats ? clip.notes.length / clip.lengthBeats : 0,
      averageVelocity: clip.notes.length ? velSum / clip.notes.length : 0,
      byPitch: byPitch,
      voicesUsed: Object.keys(byPitch).map(function (p) {
        return voiceForPitch(Number(p)) || ('pitch' + p);
      })
    };
  }
  // 將 Clip 展開 loopCount 次（播放排程用）
  function expandClipLoops(clip) {
    var loops = Math.max(1, clip.loopCount || 1);
    var out = [];
    for (var i = 0; i < loops; i++) {
      clip.notes.forEach(function (n) {
        out.push({
          pitch: n.pitch,
          start: (clip.startBeat || 0) + i * clip.lengthBeats + n.start,
          length: n.length,
          velocity: n.velocity
        });
      });
    }
    return out.sort(function (a, b) { return a.start - b.start; });
  }

  // ---------------------------------------------------------------
  // 額外世界打擊聲部
  // ---------------------------------------------------------------
  function renderTaiko(p, sampleRate) {
    var dur = 0.9 * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0x101);
    var f0 = 72 * semitoneRatio(p.tune);
    var ph = 0, ph2 = 0;
    var lp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var drop = 1 - 0.16 * (1 - Math.exp(-t * 22));
      ph += 2 * Math.PI * f0 * drop / sampleRate;
      ph2 += 2 * Math.PI * f0 * 1.5 * drop / sampleRate;
      var env = expEnv(t, dur * 0.92);
      var noise = whiteNoise(rng);
      lp += 0.08 * (noise - lp);
      buf[i] = (Math.sin(ph) * 0.95 + Math.sin(ph2) * 0.3 * p.tone) * env
        + lp * expEnv(t, 0.05) * p.snap * 0.8;
    }
    onePoleLowpass(buf, sampleRate, 700 + p.tone * 2200);
    var q = Object.assign({}, p, { room: Math.max(p.room, 0.3) });
    return finishVoice(buf, sampleRate, q);
  }
  function renderCajon(p, sampleRate, bassHit) {
    var dur = (bassHit ? 0.34 : 0.2) * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ (bassHit ? 0x102 : 0x103));
    var f0 = (bassHit ? 96 : 210) * semitoneRatio(p.tune);
    var ph = 0;
    var lp = 0, hpPrev = 0, hp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      ph += 2 * Math.PI * f0 / sampleRate;
      var noise = whiteNoise(rng);
      lp += 0.16 * (noise - lp);
      hp = 0.9 * (hp + noise - hpPrev);
      hpPrev = noise;
      var body = Math.sin(ph) * expEnv(t, dur * 0.85) * (bassHit ? 0.9 : 0.45);
      var slap = (bassHit ? lp : hp) * expEnv(t, bassHit ? 0.05 : 0.035) * p.snap;
      buf[i] = body + slap * 0.8;
    }
    filterBuf(buf, sampleRate, 'highpass', 70, 0.707, 0);
    return finishVoice(buf, sampleRate, p);
  }
  function renderCajonBass(p, sr) { return renderCajon(p, sr, true); }
  function renderCajonSlap(p, sr) { return renderCajon(p, sr, false); }
  function renderDjembe(p, sampleRate, toneHit) {
    var dur = (toneHit ? 0.45 : 0.6) * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ (toneHit ? 0x104 : 0x105));
    var f0 = (toneHit ? 210 : 92) * semitoneRatio(p.tune);
    var modes = [1, 1.59, 2.14, 2.92];
    var phases = modes.map(function () { return 0; });
    var lp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var sum = 0;
      for (var k = 0; k < modes.length; k++) {
        phases[k] += 2 * Math.PI * f0 * modes[k] / sampleRate;
        sum += Math.sin(phases[k]) * expEnv(t, dur * (0.92 - k * 0.16)) / (1 + k);
      }
      var noise = whiteNoise(rng);
      lp += 0.12 * (noise - lp);
      buf[i] = sum * 0.9 + lp * expEnv(t, 0.03) * p.snap * 0.6;
    }
    onePoleLowpass(buf, sampleRate, 1000 + p.tone * 3000);
    return finishVoice(buf, sampleRate, p);
  }
  function renderDjembeBass(p, sr) { return renderDjembe(p, sr, false); }
  function renderDjembeTone(p, sr) { return renderDjembe(p, sr, true); }
  function renderTabla(p, sampleRate, high) {
    var dur = (high ? 0.5 : 0.65) * p.decay;
    var buf = alloc(dur, sampleRate);
    var f0 = (high ? 320 : 140) * semitoneRatio(p.tune);
    // 塔布拉諧波列（接近諧和是其特色）
    var ratios = [1, 2, 3, 4.01, 5.02, 6.1];
    var phases = ratios.map(function () { return 0; });
    var bend = high ? 0 : 0.35; // 低音鼓有音高彎曲
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var bendFactor = 1 + bend * Math.sin(Math.PI * clamp01(t / 0.18)) * expEnv(t, 0.3);
      var sum = 0;
      for (var k = 0; k < ratios.length; k++) {
        phases[k] += 2 * Math.PI * f0 * ratios[k] * bendFactor / sampleRate;
        sum += Math.sin(phases[k]) * expEnv(t, dur * (0.92 - k * 0.1)) / (1 + k * 0.75);
      }
      buf[i] = sum * (0.65 + p.tone * 0.45);
    }
    filterBuf(buf, sampleRate, 'bandpass', f0 * 2.2, 0.7, 0);
    return finishVoice(buf, sampleRate, p);
  }
  function renderTablaHigh(p, sr) { return renderTabla(p, sr, true); }
  function renderTablaLow(p, sr) { return renderTabla(p, sr, false); }
  function renderSleighBells(p, sampleRate) {
    var dur = 0.5 * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0x106);
    var bells = [];
    for (var k = 0; k < 14; k++) {
      bells.push({
        freq: 4800 + rng() * 5200,
        phase: rng() * 6.28,
        delay: rng() * 0.05,
        gain: 0.4 + rng() * 0.6
      });
    }
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var sum = 0;
      for (var j = 0; j < bells.length; j++) {
        var b = bells[j];
        if (t < b.delay) continue;
        b.phase += 2 * Math.PI * b.freq / sampleRate;
        sum += Math.sin(b.phase) * b.gain * expEnv(t - b.delay, dur * 0.8) / bells.length;
      }
      buf[i] = sum * 1.6;
    }
    filterBuf(buf, sampleRate, 'highpass', 4200, 0.707, 0);
    return finishVoice(buf, sampleRate, p);
  }
  function renderGuiro(p, sampleRate) {
    var dur = 0.42 * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0x107);
    var lp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var noise = whiteNoise(rng);
      lp += 0.3 * (noise - lp);
      // 刮擦的齒紋調制
      var teeth = 0.55 + 0.45 * Math.sign(Math.sin(t * 2 * Math.PI * 46));
      var env = Math.sin(Math.PI * clamp01(t / dur));
      buf[i] = (noise - lp * 0.4) * teeth * env * (0.45 + p.snap * 0.55);
    }
    filterBuf(buf, sampleRate, 'bandpass', 2400 * semitoneRatio(p.tune * 0.4), 0.9, 0);
    return finishVoice(buf, sampleRate, p);
  }
  function renderVibraslap(p, sampleRate) {
    var dur = 0.8 * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0x108);
    var lp = 0;
    var rattleEnv = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var noise = whiteNoise(rng);
      lp += 0.2 * (noise - lp);
      if (rng() < 0.012 * expEnv(t, dur * 0.9)) rattleEnv = 0.5 + rng() * 0.8;
      rattleEnv *= Math.exp(-1 / (0.006 * sampleRate));
      var knock = Math.sin(2 * Math.PI * 180 * t) * expEnv(t, 0.08) * 0.5;
      buf[i] = lp * rattleEnv * 1.4 + knock;
    }
    filterBuf(buf, sampleRate, 'bandpass', 1500, 0.8, 0);
    return finishVoice(buf, sampleRate, p);
  }
  function renderStickClick(p, sampleRate) {
    var dur = 0.07 * p.decay;
    var buf = alloc(dur, sampleRate);
    var rng = makeRng(p.seed ^ 0x109);
    var lp = 0;
    for (var i = 0; i < buf.length; i++) {
      var t = i / sampleRate;
      var noise = whiteNoise(rng);
      lp += 0.45 * (noise - lp);
      buf[i] = (noise - lp * 0.3) * expEnv(t, 0.012) * (0.5 + p.snap * 0.7);
    }
    filterBuf(buf, sampleRate, 'bandpass', 3200 * semitoneRatio(p.tune * 0.4), 1.2, 0);
    return finishVoice(buf, sampleRate, p);
  }
  [
    voice('taiko', '太鼓', '世界打擊', renderTaiko),
    voice('cajonBass', '木箱鼓低音', '世界打擊', renderCajonBass),
    voice('cajonSlap', '木箱鼓拍擊', '世界打擊', renderCajonSlap),
    voice('djembeBass', '金杯鼓低音', '世界打擊', renderDjembeBass),
    voice('djembeTone', '金杯鼓音色', '世界打擊', renderDjembeTone),
    voice('tablaHigh', '塔布拉高音', '世界打擊', renderTablaHigh),
    voice('tablaLow', '塔布拉低音', '世界打擊', renderTablaLow),
    voice('sleighBells', '雪橇鈴', '打擊樂', renderSleighBells),
    voice('guiro', '刮瓜', '打擊樂', renderGuiro),
    voice('vibraslap', '顫音器', '打擊樂', renderVibraslap),
    voice('stickClick', '鼓棒互擊', '打擊樂', renderStickClick)
  ].forEach(function (v) { VOICES[v.id] = v; });
  DRUM_MAP.taiko = 84;
  DRUM_MAP.cajonBass = 85;
  DRUM_MAP.cajonSlap = 86;
  DRUM_MAP.djembeBass = 87;
  DRUM_MAP.djembeTone = 88;
  DRUM_MAP.tablaHigh = 89;
  DRUM_MAP.tablaLow = 90;
  DRUM_MAP.sleighBells = 91;
  DRUM_MAP.guiro = 92;
  DRUM_MAP.vibraslap = 93;
  DRUM_MAP.stickClick = 94;
  Object.keys(DRUM_MAP).forEach(function (id) {
    if (VOICES[id]) VOICES[id].pitch = DRUM_MAP[id];
  });
  PITCH_TO_VOICE[84] = 'taiko';
  PITCH_TO_VOICE[85] = 'cajonBass';
  PITCH_TO_VOICE[86] = 'cajonSlap';
  PITCH_TO_VOICE[87] = 'djembeBass';
  PITCH_TO_VOICE[88] = 'djembeTone';
  PITCH_TO_VOICE[89] = 'tablaHigh';
  PITCH_TO_VOICE[90] = 'tablaLow';
  PITCH_TO_VOICE[91] = 'sleighBells';
  PITCH_TO_VOICE[92] = 'guiro';
  PITCH_TO_VOICE[93] = 'vibraslap';
  PITCH_TO_VOICE[94] = 'stickClick';

  // ---------------------------------------------------------------
  // 步進音序器模型（供 UI 編輯；與 Clip 互轉）
  // ---------------------------------------------------------------
  var DEFAULT_SEQ_SLOTS = ['kick', 'snare', 'clap', 'closedHat', 'openHat',
    'crash', 'ride', 'hiTom', 'midTom', 'floorTom', 'rim', 'shaker'];
  function createSequencer(slots, steps) {
    var seqSlots = slots && slots.length ? slots.slice() : DEFAULT_SEQ_SLOTS.slice();
    var stepCount = steps || 16;
    var grid = {};
    seqSlots.forEach(function (slot) {
      grid[slot] = new Array(stepCount).fill(0);
    });
    return {
      slots: seqSlots,
      steps: stepCount,
      grid: grid,
      swing: 0,
      bpm: 120,
      kitId: 'acoustic'
    };
  }
  function seqSet(seq, slot, step, velocity) {
    if (!seq.grid[slot]) seq.grid[slot] = new Array(seq.steps).fill(0);
    if (step < 0 || step >= seq.steps) return seq;
    seq.grid[slot][step] = clamp01(velocity);
    return seq;
  }
  function seqToggle(seq, slot, step) {
    var cur = seq.grid[slot] ? seq.grid[slot][step] : 0;
    // 循環：關 -> 正常 -> 重音 -> 鬼音 -> 關
    var next = cur === 0 ? 0.8 : cur === 0.8 ? 1 : cur === 1 ? 0.42 : 0;
    return seqSet(seq, slot, step, next);
  }
  function seqClear(seq, slot) {
    if (slot) {
      if (seq.grid[slot]) seq.grid[slot].fill(0);
    } else {
      Object.keys(seq.grid).forEach(function (s) { seq.grid[s].fill(0); });
    }
    return seq;
  }
  function seqFromPattern(patternId) {
    var pt = PATTERNS[patternId];
    if (!pt) throw new Error('未知節奏型態：' + patternId);
    var slots = Object.keys(pt.steps);
    var seq = createSequencer(slots, patternLengthSteps(pt));
    seq.bpm = pt.bpm;
    seq.swing = pt.swing || 0;
    slots.forEach(function (slot) {
      var row = pt.steps[slot];
      for (var i = 0; i < row.length; i++) {
        seq.grid[slot][i] = stepVelocity(row[i]);
      }
    });
    return seq;
  }
  function seqToClip(seq, bars, name) {
    var barCount = Math.max(1, bars || 1);
    var beatsPerBar = seq.steps / 4;
    var stepBeats = beatsPerBar / seq.steps;
    var notes = [];
    for (var bar = 0; bar < barCount; bar++) {
      seq.slots.forEach(function (slot) {
        var row = seq.grid[slot] || [];
        for (var s = 0; s < seq.steps; s++) {
          var vel = row[s] || 0;
          if (vel <= 0) continue;
          var start = bar * beatsPerBar + s * stepBeats;
          if (s % 2 === 1) start += (seq.swing || 0) * stepBeats * 0.66;
          notes.push(makeNote(slotPitch(slot), start, stepBeats * 0.9, vel));
        }
      });
    }
    notes.sort(function (a, b) { return a.start - b.start; });
    return {
      id: nextId('clip'), name: name || '步進型態', startBeat: 0,
      lengthBeats: beatsPerBar * barCount, notes: notes,
      loopCount: 1, muted: false, bpm: seq.bpm
    };
  }
  function clipToSequencer(clip, slots, steps) {
    var stepCount = steps || 16;
    var seq = createSequencer(slots, stepCount);
    var stepBeats = 4 / stepCount;
    clip.notes.forEach(function (n) {
      var slot = voiceForPitch(n.pitch);
      if (!slot) return;
      if (!seq.grid[slot]) {
        seq.slots.push(slot);
        seq.grid[slot] = new Array(stepCount).fill(0);
      }
      var step = Math.round(n.start / stepBeats) % stepCount;
      if (step < 0) step += stepCount;
      seq.grid[slot][step] = Math.max(seq.grid[slot][step], n.velocity);
    });
    return seq;
  }
  function seqShift(seq, slot, amount) {
    var row = seq.grid[slot];
    if (!row) return seq;
    var n = row.length;
    var shift = ((amount % n) + n) % n;
    seq.grid[slot] = row.slice(n - shift).concat(row.slice(0, n - shift));
    return seq;
  }
  function seqInvert(seq, slot) {
    var row = seq.grid[slot];
    if (!row) return seq;
    seq.grid[slot] = row.map(function (v) { return v > 0 ? 0 : 0.7; });
    return seq;
  }
  function seqRandomize(seq, density, seed, slots) {
    var rng = makeRng(seed || 24680);
    var target = slots && slots.length ? slots : seq.slots;
    target.forEach(function (slot) {
      if (!seq.grid[slot]) seq.grid[slot] = new Array(seq.steps).fill(0);
      for (var i = 0; i < seq.steps; i++) {
        var downbeatBias = i % 4 === 0 ? 1.6 : i % 2 === 0 ? 1 : 0.65;
        seq.grid[slot][i] = rng() < density * downbeatBias
          ? 0.5 + rng() * 0.5 : 0;
      }
    });
    return seq;
  }
  function seqCopyBar(seq) {
    // 將前半複製到後半（32 步時常用）
    var half = Math.floor(seq.steps / 2);
    Object.keys(seq.grid).forEach(function (slot) {
      for (var i = 0; i < half; i++) seq.grid[slot][half + i] = seq.grid[slot][i];
    });
    return seq;
  }

  // ---------------------------------------------------------------
  // Choke 群組：閉合鈸切斷開放鈸等
  // ---------------------------------------------------------------
  var CHOKE_GROUPS = [
    ['closedHat', 'openHat', 'pedalHat', 'hat909Closed', 'hat909Open'],
    ['crash', 'reverseCymbal'],
    ['ride', 'rideBell'],
    ['congaLow', 'congaHigh'],
    ['bongoLow', 'bongoHigh'],
    ['agogoHigh', 'agogoLow'],
    ['tablaHigh', 'tablaLow'],
    ['cajonBass', 'cajonSlap']
  ];
  function chokeGroupFor(voiceId) {
    for (var i = 0; i < CHOKE_GROUPS.length; i++) {
      if (CHOKE_GROUPS[i].indexOf(voiceId) >= 0) return CHOKE_GROUPS[i];
    }
    return null;
  }
  // 離線渲染時套用 choke：後觸發的同群聲部截斷先前尾巴（5ms 淡出）
  function applyChokeToEvents(events) {
    // events: [{voiceId, startSec, buffer}]，就地修改 buffer 長度語意（淡出尾巴）
    var sorted = events.slice().sort(function (a, b) { return a.startSec - b.startSec; });
    var active = {}; // groupKey -> event
    sorted.forEach(function (ev) {
      var group = chokeGroupFor(ev.voiceId);
      if (!group) return;
      var key = group[0];
      var prev = active[key];
      if (prev && prev !== ev) {
        var prevDur = prev.buffer.length / prev.sampleRate;
        var cutAt = ev.startSec - prev.startSec;
        if (cutAt >= 0 && cutAt < prevDur) {
          var cutSample = Math.floor(cutAt * prev.sampleRate);
          var fadeSamples = Math.min(256, prev.buffer.length - cutSample);
          for (var i = 0; i < fadeSamples; i++) {
            prev.buffer[cutSample + i] *= 1 - i / fadeSamples;
          }
          for (var j = cutSample + fadeSamples; j < prev.buffer.length; j++) {
            prev.buffer[j] = 0;
          }
        }
      }
      active[key] = ev;
    });
    return events;
  }

  // ---------------------------------------------------------------
  // 離線混音：Clip -> 立體聲 Float32Array（供匯出 / 預覽）
  // ---------------------------------------------------------------
  var DEFAULT_PAN = {
    kick: 0, kick808: 0, snare: 0, clap: -0.1, closedHat: 0.25,
    openHat: 0.3, crash: -0.45, ride: 0.45, hiTom: -0.3, midTom: 0,
    lowTom: 0.3, floorTom: 0.45, shaker: -0.35, tambourine: 0.35,
    cowbell: 0.2, rim: -0.2, congaLow: -0.25, congaHigh: 0.25
  };
  function panGains(pan) {
    var p = clamp(pan || 0, -1, 1);
    var angle = (p + 1) * Math.PI / 4;
    return { left: Math.cos(angle), right: Math.sin(angle) };
  }
  function renderClipToBuffer(clip, options) {
    var opts = options || {};
    var sampleRate = opts.sampleRate || 44100;
    var bpm = opts.bpm || clip.bpm || 120;
    var kitId = opts.kitId || 'acoustic';
    var secondsPerBeat = 60 / bpm;
    var tailSeconds = opts.tailSeconds === undefined ? 1.5 : opts.tailSeconds;
    var totalBeats = (clip.lengthBeats || 4) * Math.max(1, clip.loopCount || 1);
    var totalSeconds = totalBeats * secondsPerBeat + tailSeconds;
    var frames = Math.ceil(totalSeconds * sampleRate);
    var left = new Float32Array(frames);
    var right = new Float32Array(frames);
    var events = expandClipLoops(clip).map(function (n) {
      var slot = voiceForPitch(n.pitch) || 'kick';
      var params = velocityLayerParams(opts.voiceParams && opts.voiceParams[slot], n.velocity);
      var buffer = renderKitDrum(kitId, slot, params, sampleRate);
      return {
        voiceId: resolveKitVoice(kitId, slot, params).voiceId,
        slot: slot,
        startSec: n.start * secondsPerBeat,
        buffer: buffer,
        sampleRate: sampleRate,
        velocity: n.velocity
      };
    });
    if (opts.choke !== false) applyChokeToEvents(events);
    events.forEach(function (ev) {
      var pan = opts.pan && opts.pan[ev.slot] !== undefined
        ? opts.pan[ev.slot] : (DEFAULT_PAN[ev.slot] || 0);
      var gains = panGains(pan);
      var startSample = Math.round(ev.startSec * sampleRate);
      for (var i = 0; i < ev.buffer.length; i++) {
        var idx = startSample + i;
        if (idx < 0 || idx >= frames) continue;
        left[idx] += ev.buffer[i] * gains.left;
        right[idx] += ev.buffer[i] * gains.right;
      }
    });
    var master = opts.masterGain === undefined ? 0.9 : opts.masterGain;
    for (var f = 0; f < frames; f++) {
      left[f] = clamp(softClip(left[f] * master, 0.25), -1, 1);
      right[f] = clamp(softClip(right[f] * master, 0.25), -1, 1);
    }
    return { left: left, right: right, sampleRate: sampleRate, duration: totalSeconds };
  }
  // 簡單 sidechain 閃避：大鼓觸發時壓低其他訊號
  function applySidechain(target, trigger, sampleRate, amount, releaseMs) {
    var amt = clamp01(amount === undefined ? 0.6 : amount);
    var releaseCoef = Math.exp(-1 / ((releaseMs || 180) / 1000 * sampleRate));
    var env = 0;
    for (var i = 0; i < target.length; i++) {
      var trig = i < trigger.length ? Math.abs(trigger[i]) : 0;
      env = Math.max(trig, env * releaseCoef);
      target[i] *= 1 - amt * clamp01(env * 1.4);
    }
    return target;
  }
  // 平行壓縮近似：乾訊號 + 壓縮訊號混合
  function parallelCompress(buf, threshold, ratio, mixAmount) {
    var th = threshold === undefined ? 0.4 : threshold;
    var r = ratio === undefined ? 6 : ratio;
    var mixAmt = mixAmount === undefined ? 0.4 : clamp01(mixAmount);
    for (var i = 0; i < buf.length; i++) {
      var x = buf[i];
      var ax = Math.abs(x);
      var comp = ax > th ? Math.sign(x) * (th + (ax - th) / r) : x;
      buf[i] = x * (1 - mixAmt) + comp * mixAmt * 1.6;
    }
    return buf;
  }

  // ---------------------------------------------------------------
  // 單聲部音色預設
  // ---------------------------------------------------------------
  var VOICE_PRESETS = {
    kick: [
      { name: '深沉', params: { tune: -3, decay: 1.3, tone: 0.35, snap: 0.4 } },
      { name: '拳擊感', params: { tune: 1, decay: 0.85, tone: 0.65, snap: 0.85 } },
      { name: '圓潤', params: { tune: -1, decay: 1.1, tone: 0.45, snap: 0.3, drive: 0.1 } },
      { name: '硬派', params: { tune: 2, decay: 0.7, tone: 0.8, snap: 0.95, drive: 0.25 } }
    ],
    kick808: [
      { name: '超長尾', params: { decay: 2.2, tone: 0.4, snap: 0.45 } },
      { name: '短促', params: { decay: 0.55, tone: 0.55, snap: 0.7 } },
      { name: '破音 808', params: { decay: 1.5, drive: 0.55, tone: 0.6 } },
      { name: '低音砲', params: { tune: -5, decay: 1.8, tone: 0.35 } }
    ],
    snare: [
      { name: '乾脆', params: { decay: 0.8, tone: 0.75, snap: 0.9 } },
      { name: '肥厚', params: { tune: -2, decay: 1.2, tone: 0.5, snap: 0.55, room: 0.3 } },
      { name: '高調', params: { tune: 4, decay: 0.85, tone: 0.8, snap: 0.8 } },
      { name: '體育場', params: { decay: 1.4, room: 0.7, snap: 0.7 } }
    ],
    clap: [
      { name: '明亮', params: { tone: 0.8, snap: 0.85 } },
      { name: '寬廣', params: { decay: 1.5, room: 0.5, tone: 0.6 } },
      { name: '緊湊', params: { decay: 0.6, snap: 0.9 } }
    ],
    closedHat: [
      { name: '細碎', params: { decay: 0.55, tone: 0.8 } },
      { name: '悶鈸', params: { decay: 0.8, tone: 0.35 } },
      { name: '亮鈸', params: { tone: 0.95, snap: 0.8 } }
    ],
    openHat: [
      { name: '長嘶', params: { decay: 1.5, tone: 0.7 } },
      { name: '短開', params: { decay: 0.55, tone: 0.75 } }
    ],
    crash: [
      { name: '大崩鈸', params: { decay: 1.5, tone: 0.7, room: 0.4 } },
      { name: '暗崩鈸', params: { tune: -3, tone: 0.4, decay: 1.2 } }
    ],
    ride: [
      { name: '清晰叮', params: { tone: 0.8, snap: 0.85 } },
      { name: '洗鈸感', params: { decay: 1.4, tone: 0.55, room: 0.35 } }
    ],
    floorTom: [
      { name: '雷鳴', params: { tune: -3, decay: 1.4, room: 0.4 } },
      { name: '緊湊', params: { decay: 0.7, snap: 0.8 } }
    ]
  };
  function listVoicePresets(voiceId) {
    return (VOICE_PRESETS[voiceId] || []).map(function (p) {
      return { name: p.name, params: Object.assign({}, p.params) };
    });
  }
  function applyVoicePreset(voiceId, presetName, baseParams) {
    var list = VOICE_PRESETS[voiceId] || [];
    var found = null;
    list.forEach(function (p) { if (p.name === presetName) found = p; });
    if (!found) return Object.assign({}, baseParams || {});
    return Object.assign({}, baseParams || {}, found.params);
  }

  // ---------------------------------------------------------------
  // 音訊分析（供 UI 顯示與自動調音）
  // ---------------------------------------------------------------
  function analyzeBuffer(buf, sampleRate) {
    var peak = peakOf(buf);
    var rms = rmsOf(buf);
    var zeroCrossings = 0;
    for (var i = 1; i < buf.length; i++) {
      if ((buf[i - 1] >= 0 && buf[i] < 0) || (buf[i - 1] < 0 && buf[i] >= 0)) {
        zeroCrossings += 1;
      }
    }
    var duration = buf.length / sampleRate;
    // 能量衰減到 -40dB 的時間
    var decayTime = duration;
    var threshold = peak * 0.01;
    var windowSize = Math.max(1, Math.round(sampleRate * 0.005));
    for (var start = buf.length - windowSize; start > 0; start -= windowSize) {
      var localPeak = 0;
      for (var j = start; j < Math.min(buf.length, start + windowSize); j++) {
        localPeak = Math.max(localPeak, Math.abs(buf[j]));
      }
      if (localPeak > threshold) {
        decayTime = (start + windowSize) / sampleRate;
        break;
      }
    }
    // 粗略頻譜重心：以一階差分能量比估計
    var diffEnergy = 0;
    var energy = 0;
    for (var k = 1; k < buf.length; k++) {
      var d = buf[k] - buf[k - 1];
      diffEnergy += d * d;
      energy += buf[k] * buf[k];
    }
    var brightness = energy > 0 ? clamp01(Math.sqrt(diffEnergy / energy) * 2.2) : 0;
    return {
      peak: peak,
      peakDb: gainToDb(peak),
      rms: rms,
      rmsDb: gainToDb(rms),
      crestDb: gainToDb(peak) - gainToDb(rms),
      duration: duration,
      decayTime: decayTime,
      zeroCrossingRate: duration > 0 ? zeroCrossings / duration : 0,
      brightness: brightness,
      isSilent: peak < 0.001
    };
  }
  // 包絡跟隨（供波形顯示抽樣）
  function envelopePeaks(buf, points) {
    var count = points || 128;
    var out = new Array(count).fill(0);
    var per = Math.max(1, Math.floor(buf.length / count));
    for (var i = 0; i < count; i++) {
      var peak = 0;
      var start = i * per;
      var end = Math.min(buf.length, start + per);
      for (var j = start; j < end; j++) {
        peak = Math.max(peak, Math.abs(buf[j]));
      }
      out[i] = peak;
    }
    return out;
  }
  // 起音偵測（能量差分）— 用於分析渲染結果
  function detectOnsets(buf, sampleRate, sensitivity) {
    var hop = Math.round(sampleRate * 0.005);
    var energies = [];
    for (var start = 0; start + hop <= buf.length; start += hop) {
      var sum = 0;
      for (var i = start; i < start + hop; i++) sum += buf[i] * buf[i];
      energies.push(Math.sqrt(sum / hop));
    }
    var onsets = [];
    var thresh = (sensitivity || 0.35);
    for (var k = 2; k < energies.length; k++) {
      var rise = energies[k] - energies[k - 1];
      var prevAvg = (energies[k - 1] + energies[k - 2]) / 2;
      if (rise > thresh * Math.max(0.05, prevAvg) && energies[k] > 0.04) {
        var time = k * hop / sampleRate;
        if (!onsets.length || time - onsets[onsets.length - 1] > 0.05) {
          onsets.push(time);
        }
      }
    }
    return onsets;
  }

  // ---------------------------------------------------------------
  // 型態搜尋與推薦
  // ---------------------------------------------------------------
  function searchPatterns(query) {
    var q = String(query || '').trim().toLowerCase();
    if (!q) return listPatterns();
    return listPatterns().filter(function (pt) {
      return pt.id.toLowerCase().indexOf(q) >= 0
        || pt.name.toLowerCase().indexOf(q) >= 0
        || pt.genre.toLowerCase().indexOf(q) >= 0;
    });
  }
  function recommendPatterns(bpm, genre, limit) {
    var scored = listPatterns().map(function (pt) {
      var score = Math.abs(pt.bpm - bpm);
      // 半拍/倍拍也算接近
      score = Math.min(score, Math.abs(pt.bpm * 2 - bpm) + 4);
      score = Math.min(score, Math.abs(pt.bpm / 2 - bpm) + 4);
      if (genre && pt.genre === genre) score -= 18;
      return { pattern: pt, score: score };
    });
    scored.sort(function (a, b) { return a.score - b.score; });
    return scored.slice(0, limit || 8).map(function (s) { return s.pattern; });
  }
  function patternDensity(pt) {
    var hits = 0;
    var cells = 0;
    Object.keys(pt.steps).forEach(function (slot) {
      var row = pt.steps[slot];
      cells += row.length;
      for (var i = 0; i < row.length; i++) if (row[i] !== '.') hits += 1;
    });
    return cells ? hits / cells : 0;
  }
  function patternSummary(pt) {
    return {
      id: pt.id,
      name: pt.name,
      genre: pt.genre,
      bpm: pt.bpm,
      swing: pt.swing || 0,
      slots: Object.keys(pt.steps),
      density: patternDensity(pt),
      stepsPerBar: patternLengthSteps(pt)
    };
  }

  // ---------------------------------------------------------------
  // MIDI 匯出（SMF Type 0，鼓軌 channel 10）
  // ---------------------------------------------------------------
  function vlq(value) {
    var bytes = [];
    var v = Math.max(0, Math.round(value));
    bytes.push(v & 0x7f);
    v >>= 7;
    while (v > 0) {
      bytes.unshift((v & 0x7f) | 0x80);
      v >>= 7;
    }
    return bytes;
  }
  function clipToMidiBytes(clip, options) {
    var opts = options || {};
    var bpm = opts.bpm || clip.bpm || 120;
    var ppq = opts.ppq || 480;
    var channel = 9; // GM 鼓組
    var events = [];
    expandClipLoops(clip).forEach(function (n) {
      var onTick = Math.round(n.start * ppq);
      var offTick = onTick + Math.max(10, Math.round(n.length * ppq));
      events.push({ tick: onTick, type: 'on', pitch: n.pitch, velocity: Math.round(clamp01(n.velocity) * 127) });
      events.push({ tick: offTick, type: 'off', pitch: n.pitch, velocity: 0 });
    });
    events.sort(function (a, b) {
      return a.tick - b.tick || (a.type === 'off' ? -1 : 1);
    });
    var track = [];
    // Tempo meta event
    var micros = Math.round(60000000 / bpm);
    track.push.apply(track, vlq(0));
    track.push(0xff, 0x51, 0x03,
      (micros >> 16) & 0xff, (micros >> 8) & 0xff, micros & 0xff);
    // Track name
    var nameBytes = [];
    var name = clip.name || 'WhiskyBoss Drums';
    for (var i = 0; i < name.length; i++) {
      var code = name.charCodeAt(i);
      nameBytes.push(code < 128 ? code : 63);
    }
    track.push.apply(track, vlq(0));
    track.push(0xff, 0x03);
    track.push.apply(track, vlq(nameBytes.length));
    track.push.apply(track, nameBytes);
    var lastTick = 0;
    events.forEach(function (ev) {
      track.push.apply(track, vlq(ev.tick - lastTick));
      lastTick = ev.tick;
      track.push((ev.type === 'on' ? 0x90 : 0x80) | channel);
      track.push(clamp(ev.pitch, 0, 127));
      track.push(clamp(ev.velocity, 0, 127));
    });
    track.push.apply(track, vlq(0));
    track.push(0xff, 0x2f, 0x00);
    function u32(v) {
      return [(v >> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
    }
    function u16(v) { return [(v >> 8) & 0xff, v & 0xff]; }
    var header = [0x4d, 0x54, 0x68, 0x64].concat(u32(6), u16(0), u16(1), u16(ppq));
    var trackHeader = [0x4d, 0x54, 0x72, 0x6b].concat(u32(track.length));
    return new Uint8Array(header.concat(trackHeader, track));
  }
  // 從 MIDI 音符陣列匯入（{pitch, startBeat, lengthBeats, velocity}）
  function notesToDrumClip(midiNotes, name) {
    var notes = (midiNotes || [])
      .filter(function (n) { return voiceForPitch(n.pitch); })
      .map(function (n) {
        return makeNote(n.pitch, n.startBeat || n.start || 0,
          n.lengthBeats || n.length || 0.25,
          n.velocity > 1 ? n.velocity / 127 : n.velocity);
      })
      .sort(function (a, b) { return a.start - b.start; });
    var end = notes.reduce(function (m, n) {
      return Math.max(m, n.start + n.length);
    }, 4);
    return {
      id: nextId('clip'), name: name || '匯入鼓軌', startBeat: 0,
      lengthBeats: Math.ceil(end / 4) * 4, notes: notes,
      loopCount: 1, muted: false
    };
  }

  // ---------------------------------------------------------------
  // 鼓手技巧：裝飾音（flam / drag / ruff / roll）
  // ---------------------------------------------------------------
  function addFlam(notes, pitch, start, velocity, gapBeats) {
    var gap = gapBeats || 0.045;
    var out = notes.slice();
    out.push(makeNote(pitch, Math.max(0, start - gap), 0.2, velocity * 0.45));
    out.push(makeNote(pitch, start, 0.25, velocity));
    return out.sort(function (a, b) { return a.start - b.start; });
  }
  function addDrag(notes, pitch, start, velocity) {
    var out = notes.slice();
    out.push(makeNote(pitch, Math.max(0, start - 0.09), 0.15, velocity * 0.35));
    out.push(makeNote(pitch, Math.max(0, start - 0.045), 0.15, velocity * 0.45));
    out.push(makeNote(pitch, start, 0.25, velocity));
    return out.sort(function (a, b) { return a.start - b.start; });
  }
  function makeRoll(slot, startBeat, lengthBeats, options) {
    var opts = options || {};
    var notes = [];
    var subdiv = opts.subdivision || 32; // 每小節等分
    var step = 4 / subdiv;
    var count = Math.max(1, Math.round(lengthBeats / step));
    var fromVel = opts.fromVelocity === undefined ? 0.3 : opts.fromVelocity;
    var toVel = opts.toVelocity === undefined ? 1 : opts.toVelocity;
    var curve = opts.curve || 'exp';
    for (var i = 0; i < count; i++) {
      var pos = count === 1 ? 1 : i / (count - 1);
      var shaped = curve === 'exp' ? pos * pos : curve === 'log' ? Math.sqrt(pos) : pos;
      notes.push(makeNote(slotPitch(slot), startBeat + i * step, step * 0.9,
        lerp(fromVel, toVel, shaped)));
    }
    if (opts.accentEnd) {
      notes.push(makeNote(slotPitch(slot), startBeat + lengthBeats, 0.25, 1));
    }
    return notes;
  }
  function makeBuzzRoll(slot, startBeat, lengthBeats, options) {
    // 壓奏滾奏：極密且力度起伏
    var opts = options || {};
    var rng = makeRng(opts.seed || 555);
    var notes = [];
    var step = 4 / 64;
    var count = Math.round(lengthBeats / step);
    for (var i = 0; i < count; i++) {
      var pos = i / Math.max(1, count - 1);
      var vel = lerp(opts.fromVelocity || 0.4, opts.toVelocity || 0.9, pos)
        * (0.85 + rng() * 0.3);
      notes.push(makeNote(slotPitch(slot), startBeat + i * step, step, vel));
    }
    return notes;
  }
  // 重音型態套用到一串等距音符
  var ACCENT_PATTERNS = {
    downbeat: { name: '正拍重音', accents: [1, 0.6, 0.75, 0.6] },
    backbeat: { name: '反拍重音', accents: [0.65, 1, 0.65, 1] },
    tresillo: { name: '3+3+2', accents: [1, 0.55, 0.55, 1, 0.55, 0.55, 1, 0.55] },
    cinquillo: { name: 'Cinquillo', accents: [1, 0.5, 0.8, 0.5, 1, 0.5, 0.8, 0.5] },
    paradiddle: { name: 'Paradiddle', accents: [1, 0.55, 0.7, 0.55, 0.9, 0.55, 0.7, 0.55] },
    crescendo: { name: '漸強', accents: [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1] },
    decrescendo: { name: '漸弱', accents: [1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3] }
  };
  function applyAccentPattern(notes, accentId) {
    var patternDef = ACCENT_PATTERNS[accentId];
    if (!patternDef) return notes.slice();
    var sorted = notes.slice().sort(function (a, b) { return a.start - b.start; });
    return sorted.map(function (n, idx) {
      var copy = Object.assign({}, n);
      copy.velocity = clamp01(n.velocity * patternDef.accents[idx % patternDef.accents.length] / 0.85);
      return copy;
    });
  }
  // 節拍器 Clip（練習用，可加預備拍與重音）
  function metronomeClip(bars, options) {
    var opts = options || {};
    var beatsPerBar = opts.beatsPerBar || 4;
    var notes = [];
    for (var bar = 0; bar < (bars || 4); bar++) {
      for (var beat = 0; beat < beatsPerBar; beat++) {
        var slot = beat === 0 ? 'clave' : 'woodblock';
        notes.push(makeNote(slotPitch(slot), bar * beatsPerBar + beat, 0.2,
          beat === 0 ? 1 : 0.65));
        if (opts.subdivision) {
          for (var s = 1; s < opts.subdivision; s++) {
            notes.push(makeNote(slotPitch('stickClick'),
              bar * beatsPerBar + beat + s / opts.subdivision, 0.1, 0.35));
          }
        }
      }
    }
    return {
      id: nextId('clip'), name: '節拍器', startBeat: 0,
      lengthBeats: beatsPerBar * (bars || 4), notes: notes,
      loopCount: 1, muted: false
    };
  }
  // 速度爬坡計畫（練習加速）
  function tempoRampPlan(startBpm, endBpm, bars, steps) {
    var plan = [];
    var stepCount = Math.max(1, steps || 8);
    for (var i = 0; i < stepCount; i++) {
      var pos = stepCount === 1 ? 1 : i / (stepCount - 1);
      plan.push({
        bar: Math.round(pos * bars),
        bpm: Math.round(lerp(startBpm, endBpm, pos))
      });
    }
    return plan;
  }

  // ---------------------------------------------------------------
  // 歌曲編排：段落鏈（前奏/主歌/副歌…）-> Clip 序列
  // ---------------------------------------------------------------
  var SECTION_PRESETS = {
    intro: { name: '前奏', densityScale: 0.55, fillAtEnd: false },
    verse: { name: '主歌', densityScale: 0.8, fillAtEnd: true },
    preChorus: { name: '導歌', densityScale: 0.9, fillAtEnd: true },
    chorus: { name: '副歌', densityScale: 1, fillAtEnd: true },
    bridge: { name: '橋段', densityScale: 0.65, fillAtEnd: true },
    breakdown: { name: 'Breakdown', densityScale: 0.45, fillAtEnd: false },
    outro: { name: '尾奏', densityScale: 0.6, fillAtEnd: false }
  };
  function arrangeSong(sections, options) {
    // sections: [{patternId, bars, section}] 回傳 {clips, totalBeats, markers}
    var opts = options || {};
    var clips = [];
    var markers = [];
    var cursor = 0;
    (sections || []).forEach(function (sec, idx) {
      var preset = SECTION_PRESETS[sec.section] || SECTION_PRESETS.verse;
      var bars = Math.max(1, sec.bars || 4);
      markers.push({
        beat: cursor,
        name: preset.name,
        section: sec.section || 'verse'
      });
      var clip = patternToClip(sec.patternId, bars, {
        swing: sec.swing,
        humanize: opts.humanize || 0,
        seed: (opts.seed || 1000) + idx * 77,
        velocityScale: preset.densityScale
      });
      if (preset.fillAtEnd && bars >= 2 && sec.fill !== false) {
        var fill = generateFill(sec.fillStyle || 'tomRun', 1, {
          seed: (opts.seed || 1000) + idx * 131,
          intensity: preset.densityScale
        });
        clip = mergeClips(clip, fill, (bars - 1) * 4);
      }
      clip.startBeat = cursor;
      clip.name = preset.name + ' · ' + clip.name;
      clips.push(clip);
      cursor += bars * 4;
    });
    return { clips: clips, totalBeats: cursor, markers: markers };
  }
  function defaultSongArrangement(genrePatternId) {
    var main = genrePatternId || 'pop-groove';
    return arrangeSong([
      { patternId: main, bars: 4, section: 'intro' },
      { patternId: main, bars: 8, section: 'verse' },
      { patternId: main, bars: 4, section: 'preChorus' },
      { patternId: main, bars: 8, section: 'chorus' },
      { patternId: main, bars: 8, section: 'verse' },
      { patternId: main, bars: 8, section: 'chorus' },
      { patternId: main, bars: 4, section: 'bridge' },
      { patternId: main, bars: 8, section: 'chorus' },
      { patternId: main, bars: 4, section: 'outro' }
    ]);
  }

  // ---------------------------------------------------------------
  // WebAudio 建構器（ctx 由外部傳入；無 ctx 時安全回傳 null）
  // ---------------------------------------------------------------
  var bufferCache = {};
  var bufferCacheOrder = [];
  var BUFFER_CACHE_LIMIT = 96;
  function cacheKey(voiceId, params, sampleRate) {
    var keys = Object.keys(params || {}).sort();
    var parts = [voiceId, sampleRate];
    keys.forEach(function (k) {
      var v = params[k];
      parts.push(k + '=' + (typeof v === 'number' ? v.toFixed(3) : String(v)));
    });
    return parts.join('|');
  }
  function getCachedBuffer(ctx, voiceId, params) {
    if (!ctx || typeof ctx.createBuffer !== 'function') return null;
    var key = cacheKey(voiceId, params, ctx.sampleRate);
    if (bufferCache[key]) return bufferCache[key];
    var rendered = renderDrum(voiceId, params, ctx.sampleRate);
    var buffer = ctx.createBuffer(1, rendered.length, ctx.sampleRate);
    if (buffer.copyToChannel) buffer.copyToChannel(rendered, 0);
    else buffer.getChannelData(0).set(rendered);
    bufferCache[key] = buffer;
    bufferCacheOrder.push(key);
    if (bufferCacheOrder.length > BUFFER_CACHE_LIMIT) {
      var evicted = bufferCacheOrder.shift();
      delete bufferCache[evicted];
    }
    return buffer;
  }
  function clearBufferCache() {
    bufferCache = {};
    bufferCacheOrder = [];
  }
  // 建立可播放的鼓聲部節點：{source, gain, start(when), stop()}
  function createDrumVoice(ctx, voiceId, params, destination) {
    if (!ctx || typeof ctx.createBufferSource !== 'function') return null;
    var def = VOICES[voiceId];
    if (!def) return null;
    var p = resolveParams(def, params || {});
    var buffer = getCachedBuffer(ctx, voiceId, p);
    if (!buffer) return null;
    var source = ctx.createBufferSource();
    source.buffer = buffer;
    var gain = ctx.createGain();
    gain.gain.value = 1;
    var panNode = null;
    var tail = gain;
    if (typeof ctx.createStereoPanner === 'function'
      && params && isFiniteNumber(params.pan)) {
      panNode = ctx.createStereoPanner();
      panNode.pan.value = clamp(params.pan, -1, 1);
      gain.connect(panNode);
      tail = panNode;
    }
    source.connect(gain);
    tail.connect(destination || ctx.destination);
    var started = false;
    return {
      voiceId: voiceId,
      source: source,
      gain: gain,
      pan: panNode,
      buffer: buffer,
      start: function (when) {
        if (started) return;
        started = true;
        source.start(when || ctx.currentTime);
      },
      stop: function (when) {
        var t = when || ctx.currentTime;
        try {
          gain.gain.cancelScheduledValues(t);
          gain.gain.setValueAtTime(gain.gain.value, t);
          gain.gain.linearRampToValueAtTime(0, t + 0.005);
          source.stop(t + 0.01);
        } catch (err) { /* 已停止的節點忽略 */ }
      }
    };
  }
  // 鼓機播放器：管理 choke 與同時發聲數
  function createDrumPlayer(ctx, options) {
    var opts = options || {};
    var destination = opts.destination || (ctx ? ctx.destination : null);
    var kitId = opts.kitId || 'acoustic';
    var voiceParams = opts.voiceParams || {};
    var activeByGroup = {};
    var activeVoices = [];
    var maxVoices = opts.maxVoices || 32;
    function trigger(slot, velocity, when, extraParams) {
      if (!ctx) return null;
      var resolved = resolveKitVoice(kitId, slot, Object.assign(
        {}, voiceParams[slot] || {}, extraParams || {}));
      var params = velocityLayerParams(resolved.params, velocity === undefined ? 0.85 : velocity);
      if (extraParams && isFiniteNumber(extraParams.pan)) params.pan = extraParams.pan;
      else if (DEFAULT_PAN[slot] !== undefined) params.pan = DEFAULT_PAN[slot];
      var node = createDrumVoice(ctx, resolved.voiceId, params, destination);
      if (!node) return null;
      var group = chokeGroupFor(resolved.voiceId);
      if (group) {
        var key = group[0];
        if (activeByGroup[key]) activeByGroup[key].stop(when || ctx.currentTime);
        activeByGroup[key] = node;
      }
      activeVoices.push(node);
      if (activeVoices.length > maxVoices) {
        var oldest = activeVoices.shift();
        if (oldest && oldest !== node) oldest.stop(ctx.currentTime);
      }
      node.start(when);
      if (node.source && 'onended' in node.source) {
        node.source.onended = function () {
          var idx = activeVoices.indexOf(node);
          if (idx >= 0) activeVoices.splice(idx, 1);
        };
      }
      return node;
    }
    return {
      trigger: trigger,
      triggerPitch: function (pitch, velocity, when) {
        var slot = voiceForPitch(pitch);
        if (!slot) return null;
        return trigger(slot, velocity, when);
      },
      setKit: function (id) { if (KITS[id]) kitId = id; },
      getKit: function () { return kitId; },
      setVoiceParams: function (slot, params) { voiceParams[slot] = params; },
      stopAll: function () {
        activeVoices.slice().forEach(function (node) { node.stop(); });
        activeVoices = [];
        activeByGroup = {};
      },
      activeCount: function () { return activeVoices.length; }
    };
  }
  // 排程器（lookahead）：以注入的時鐘函式驅動，可 headless 測試
  function createScheduler(options) {
    var opts = options || {};
    var bpm = opts.bpm || 120;
    var swing = opts.swing || 0;
    var onStep = opts.onStep || function () {};
    var nowFn = opts.now || function () { return Date.now() / 1000; };
    var playing = false;
    var currentStep = 0;
    var nextStepTime = 0;
    var lookahead = opts.lookahead || 0.12;
    var stepsPerBar = opts.stepsPerBar || 16;
    function secondsPerStep() { return 60 / bpm / 4; }
    return {
      start: function (atTime) {
        playing = true;
        currentStep = 0;
        nextStepTime = atTime !== undefined ? atTime : nowFn() + 0.06;
      },
      stop: function () { playing = false; },
      isPlaying: function () { return playing; },
      setBpm: function (v) { bpm = clamp(v, 30, 300); },
      getBpm: function () { return bpm; },
      setSwing: function (v) { swing = clamp(v, 0, 0.75); },
      // 由外部計時器定期呼叫；回傳本次排程的步數
      tick: function () {
        if (!playing) return 0;
        var scheduled = 0;
        while (nextStepTime < nowFn() + lookahead) {
          var stepInBar = currentStep % stepsPerBar;
          var swingOffset = stepInBar % 2 === 1
            ? swing * secondsPerStep() * 0.66 : 0;
          onStep(stepInBar, nextStepTime + swingOffset, currentStep);
          nextStepTime += secondsPerStep();
          currentStep += 1;
          scheduled += 1;
          if (scheduled > 256) break; // 防止時鐘跳躍時無限迴圈
        }
        return scheduled;
      },
      currentStep: function () { return currentStep; }
    };
  }

  // ---------------------------------------------------------------
  // Track 工廠與序列化（與 DAW 共用模型）
  // ---------------------------------------------------------------
  function createDrumTrack(options) {
    var opts = options || {};
    return {
      id: nextId('track'),
      name: opts.name || '鼓軌',
      type: 'drum',
      kitId: opts.kitId || 'acoustic',
      volume: opts.volume === undefined ? 0.85 : opts.volume,
      pan: opts.pan || 0,
      muted: false,
      solo: false,
      clips: opts.clips || [],
      voiceParams: opts.voiceParams || {},
      sends: opts.sends || { reverb: 0.15, delay: 0 }
    };
  }
  function serializeClip(clip) {
    return {
      id: clip.id,
      name: clip.name,
      startBeat: clip.startBeat || 0,
      lengthBeats: clip.lengthBeats,
      loopCount: clip.loopCount || 1,
      muted: !!clip.muted,
      patternId: clip.patternId || null,
      bpm: clip.bpm || null,
      notes: clip.notes.map(function (n) {
        return {
          id: n.id, pitch: n.pitch, start: n.start,
          length: n.length, velocity: n.velocity
        };
      })
    };
  }
  function deserializeClip(data) {
    if (!data || !Array.isArray(data.notes)) return null;
    return {
      id: data.id || nextId('clip'),
      name: data.name || '鼓片段',
      startBeat: data.startBeat || 0,
      lengthBeats: data.lengthBeats || 4,
      loopCount: data.loopCount || 1,
      muted: !!data.muted,
      patternId: data.patternId || undefined,
      bpm: data.bpm || undefined,
      notes: data.notes.map(function (n) {
        return makeNote(n.pitch, n.start, n.length || 0.25, n.velocity);
      })
    };
  }
  function validateClip(clip) {
    var errors = [];
    if (!clip) return ['片段不存在'];
    if (!Array.isArray(clip.notes)) errors.push('notes 不是陣列');
    if (!(clip.lengthBeats > 0)) errors.push('lengthBeats 必須大於 0');
    (clip.notes || []).forEach(function (n, idx) {
      if (!isFiniteNumber(n.pitch) || n.pitch < 0 || n.pitch > 127) {
        errors.push('第 ' + idx + ' 個音符 pitch 超出範圍');
      }
      if (!isFiniteNumber(n.start) || n.start < 0) {
        errors.push('第 ' + idx + ' 個音符 start 不合法');
      }
      if (!isFiniteNumber(n.velocity) || n.velocity < 0 || n.velocity > 1) {
        errors.push('第 ' + idx + ' 個音符 velocity 超出範圍');
      }
    });
    return errors;
  }
  // 將 Clip 轉回步進字串（除錯 / 分享用）
  function clipToStepStrings(clip, stepsPerBar) {
    var steps = stepsPerBar || 16;
    var stepBeats = 4 / steps;
    var rows = {};
    clip.notes.forEach(function (n) {
      var slot = voiceForPitch(n.pitch) || ('pitch' + n.pitch);
      if (!rows[slot]) rows[slot] = new Array(steps).fill('.');
      var step = Math.round(n.start / stepBeats) % steps;
      if (step < 0) step += steps;
      rows[slot][step] = n.velocity >= 0.92 ? 'X' : n.velocity >= 0.6 ? 'x' : 'o';
    });
    Object.keys(rows).forEach(function (slot) {
      rows[slot] = rows[slot].join('');
    });
    return rows;
  }
  // 依曲風快速建立完整鼓軌（含段落編排）
  function buildGenreTrack(genreKey) {
    var genreMap = {
      rock: { pattern: 'rock-drive', kit: 'rock', name: '搖滾鼓軌' },
      funk: { pattern: 'funk-pocket', kit: 'funk', name: '放克鼓軌' },
      hiphop: { pattern: 'hiphop-boom', kit: 'lofi', name: '嘻哈鼓軌' },
      trap: { pattern: 'trap-basic', kit: 'trap', name: 'Trap 鼓軌' },
      house: { pattern: 'house-four', kit: 'kit909', name: 'House 鼓軌' },
      techno: { pattern: 'techno-drive', kit: 'kit909', name: 'Techno 鼓軌' },
      dnb: { pattern: 'dnb-two', kit: 'dnb', name: 'DnB 鼓軌' },
      jazz: { pattern: 'swing-ride', kit: 'jazz', name: '爵士鼓軌' },
      latin: { pattern: 'bossa-nova', kit: 'latin', name: '拉丁鼓軌' },
      pop: { pattern: 'pop-groove', kit: 'acoustic', name: '流行鼓軌' },
      metal: { pattern: 'metal-double', kit: 'metal', name: '金屬鼓軌' },
      edm: { pattern: 'trance-drive', kit: 'edm', name: 'EDM 鼓軌' }
    };
    var conf = genreMap[genreKey] || genreMap.pop;
    var arrangement = defaultSongArrangement(conf.pattern);
    return createDrumTrack({
      name: conf.name,
      kitId: conf.kit,
      clips: arrangement.clips
    });
  }
  function listGenreKeys() {
    return ['rock', 'funk', 'hiphop', 'trap', 'house', 'techno',
      'dnb', 'jazz', 'latin', 'pop', 'metal', 'edm'];
  }


  // ---------------------------------------------------------------
  // Clip 變形：半拍/倍拍、反轉、旋轉、力度曲線
  // ---------------------------------------------------------------
  function scaleClipTime(clip, factor) {
    var notes = clip.notes.map(function (n) {
      var copy = Object.assign({}, n);
      copy.start = n.start * factor;
      copy.length = n.length * factor;
      copy.id = nextId('note');
      return copy;
    });
    return {
      id: nextId('clip'), name: clip.name + (factor < 1 ? '（倍速）' : '（半速）'),
      startBeat: clip.startBeat || 0,
      lengthBeats: clip.lengthBeats * factor,
      notes: notes, loopCount: clip.loopCount || 1, muted: !!clip.muted
    };
  }
  function reverseClip(clip) {
    var notes = clip.notes.map(function (n) {
      var copy = Object.assign({}, n);
      copy.start = Math.max(0, clip.lengthBeats - n.start - n.length);
      copy.id = nextId('note');
      return copy;
    }).sort(function (a, b) { return a.start - b.start; });
    return {
      id: nextId('clip'), name: clip.name + '（反轉）',
      startBeat: clip.startBeat || 0, lengthBeats: clip.lengthBeats,
      notes: notes, loopCount: clip.loopCount || 1, muted: !!clip.muted
    };
  }
  function rotateClip(clip, beats) {
    var len = clip.lengthBeats;
    var notes = clip.notes.map(function (n) {
      var copy = Object.assign({}, n);
      copy.start = ((n.start + beats) % len + len) % len;
      copy.id = nextId('note');
      return copy;
    }).sort(function (a, b) { return a.start - b.start; });
    return {
      id: nextId('clip'), name: clip.name + '（旋轉）',
      startBeat: clip.startBeat || 0, lengthBeats: len,
      notes: notes, loopCount: clip.loopCount || 1, muted: !!clip.muted
    };
  }
  function velocityCurve(clip, curveId) {
    var curves = {
      linear: function (v) { return v; },
      soft: function (v) { return Math.sqrt(v); },
      hard: function (v) { return v * v; },
      compressed: function (v) { return 0.45 + v * 0.55; },
      expanded: function (v) { return clamp01((v - 0.3) / 0.7); }
    };
    var fn = curves[curveId] || curves.linear;
    var notes = clip.notes.map(function (n) {
      var copy = Object.assign({}, n);
      copy.velocity = clamp01(fn(n.velocity));
      return copy;
    });
    return Object.assign({}, clip, { id: nextId('clip'), notes: notes });
  }
  function thinClip(clip, keepRatio, seed) {
    // 依力度優先保留：弱音先被移除
    var rng = makeRng(seed || 777);
    var scored = clip.notes.map(function (n) {
      return { note: n, score: n.velocity * 0.75 + rng() * 0.25 };
    });
    scored.sort(function (a, b) { return b.score - a.score; });
    var keep = Math.max(1, Math.round(clip.notes.length * clamp01(keepRatio)));
    var notes = scored.slice(0, keep).map(function (s) { return s.note; })
      .sort(function (a, b) { return a.start - b.start; });
    return Object.assign({}, clip, { id: nextId('clip'), notes: notes });
  }
  function densifyClip(clip, amount, seed) {
    // 在空隙補鬼音（主要補小鼓與踩鈸）
    var rng = makeRng(seed || 888);
    var notes = clip.notes.slice();
    var occupied = {};
    clip.notes.forEach(function (n) {
      occupied[n.pitch + '@' + Math.round(n.start / 0.25)] = true;
    });
    var steps = Math.round(clip.lengthBeats / 0.25);
    for (var s = 0; s < steps; s++) {
      if (rng() > amount * 0.5) continue;
      var slot = rng() > 0.5 ? 'closedHat' : 'snare';
      var pitch = slotPitch(slot);
      if (occupied[pitch + '@' + s]) continue;
      notes.push(makeNote(pitch, s * 0.25, 0.2, 0.28 + rng() * 0.25));
    }
    notes.sort(function (a, b) { return a.start - b.start; });
    return Object.assign({}, clip, { id: nextId('clip'), notes: notes });
  }
  // 兩個型態的相似度（0~1），供推薦「類似型態」
  function patternSimilarity(a, b) {
    var pa = typeof a === 'string' ? PATTERNS[a] : a;
    var pb = typeof b === 'string' ? PATTERNS[b] : b;
    if (!pa || !pb) return 0;
    var slots = {};
    Object.keys(pa.steps).forEach(function (s) { slots[s] = true; });
    Object.keys(pb.steps).forEach(function (s) { slots[s] = true; });
    var match = 0;
    var total = 0;
    Object.keys(slots).forEach(function (slot) {
      var ra = pa.steps[slot] || '................';
      var rb = pb.steps[slot] || '................';
      var len = Math.max(ra.length, rb.length);
      for (var i = 0; i < len; i++) {
        var va = stepVelocity(ra[i] || '.');
        var vb = stepVelocity(rb[i] || '.');
        match += 1 - Math.abs(va - vb);
        total += 1;
      }
    });
    return total ? match / total : 0;
  }
  function similarPatterns(patternId, limit) {
    return listPatterns()
      .filter(function (pt) { return pt.id !== patternId; })
      .map(function (pt) {
        return { pattern: pt, similarity: patternSimilarity(patternId, pt.id) };
      })
      .sort(function (a, b) { return b.similarity - a.similarity; })
      .slice(0, limit || 6);
  }
  // 鼓組預覽：依序敲每個槽位，輸出單聲道緩衝
  function renderKitPreview(kitId, options) {
    var opts = options || {};
    var sampleRate = opts.sampleRate || 44100;
    var slots = opts.slots || KIT_SLOTS.slice(0, 16);
    var gapSeconds = opts.gapSeconds || 0.45;
    var frames = Math.ceil((slots.length * gapSeconds + 1) * sampleRate);
    var out = new Float32Array(frames);
    var markers = [];
    slots.forEach(function (slot, idx) {
      var buffer = renderKitDrum(kitId, slot, { velocity: 0.9 }, sampleRate);
      var offset = Math.round(idx * gapSeconds * sampleRate);
      markers.push({ slot: slot, time: idx * gapSeconds });
      mixInto(out, buffer, 0.9, offset);
    });
    for (var i = 0; i < out.length; i++) out[i] = softClip(out[i], 0.2);
    return { buffer: out, sampleRate: sampleRate, markers: markers };
  }
  // 依 BPM 計算延遲/殘響建議（混音小幫手）
  function tempoSyncTimes(bpm) {
    var beat = 60 / bpm;
    return {
      beat: beat,
      halfNote: beat * 2,
      quarter: beat,
      eighth: beat / 2,
      sixteenth: beat / 4,
      dottedEighth: beat * 0.75,
      tripletEighth: beat / 3,
      bar: beat * 4
    };
  }


  function moduleStats() {
    return {
      voiceCount: Object.keys(VOICES).length,
      kitCount: Object.keys(KITS).length,
      patternCount: Object.keys(PATTERNS).length,
      grooveCount: Object.keys(GROOVES).length,
      genres: patternGenres(),
      categories: listVoices().reduce(function (acc, v) {
        acc[v.category] = (acc[v.category] || 0) + 1;
        return acc;
      }, {})
    };
  }


  function isDrumPitch(pitch) {
    return !!PITCH_TO_VOICE[pitch];
  }
  function drumPitchName(pitch) {
    var id = voiceForPitch(pitch);
    if (!id) return '未知音高 ' + pitch;
    return VOICES[id] ? VOICES[id].name : id;
  }
  function drumPitchRange() {
    var pitches = Object.keys(PITCH_TO_VOICE).map(Number);
    return {
      min: Math.min.apply(null, pitches),
      max: Math.max.apply(null, pitches),
      count: pitches.length
    };
  }

  // ---------------------------------------------------------------
  // 匯出
  // ---------------------------------------------------------------
  KOS.daw.drums = {
    VOICES: VOICES,
    KITS: KITS,
    PATTERNS: PATTERNS,
    GROOVES: GROOVES,
    DRUM_MAP: DRUM_MAP,
    PITCH_TO_VOICE: PITCH_TO_VOICE,
    KIT_SLOTS: KIT_SLOTS,
    CHOKE_GROUPS: CHOKE_GROUPS,
    ACCENT_PATTERNS: ACCENT_PATTERNS,
    SECTION_PRESETS: SECTION_PRESETS,
    VOICE_PRESETS: VOICE_PRESETS,
    DEFAULT_PAN: DEFAULT_PAN,
    listVoices: listVoices,
    listKits: listKits,
    listPatterns: listPatterns,
    patternGenres: patternGenres,
    voiceForPitch: voiceForPitch,
    slotPitch: slotPitch,
    renderDrum: renderDrum,
    renderDrumByPitch: renderDrumByPitch,
    renderKitDrum: renderKitDrum,
    renderKitByPitch: renderKitByPitch,
    resolveKitVoice: resolveKitVoice,
    resolveParams: function (voiceId, params) {
      var def = VOICES[voiceId];
      return def ? resolveParams(def, params || {}) : null;
    },
    velocityLayerParams: velocityLayerParams,
    velocityLayerName: velocityLayerName,
    makeNote: makeNote,
    patternToClip: patternToClip,
    patternLengthSteps: patternLengthSteps,
    patternDensity: patternDensity,
    patternSummary: patternSummary,
    searchPatterns: searchPatterns,
    recommendPatterns: recommendPatterns,
    mutatePattern: mutatePattern,
    applySwing: applySwing,
    applyGroove: applyGroove,
    humanizeNotes: humanizeNotes,
    quantizeNotes: quantizeNotes,
    euclidean: euclidean,
    euclideanClip: euclideanClip,
    generateFill: generateFill,
    mergeClips: mergeClips,
    clipStats: clipStats,
    expandClipLoops: expandClipLoops,
    createSequencer: createSequencer,
    seqSet: seqSet,
    seqToggle: seqToggle,
    seqClear: seqClear,
    seqFromPattern: seqFromPattern,
    seqToClip: seqToClip,
    clipToSequencer: clipToSequencer,
    seqShift: seqShift,
    seqInvert: seqInvert,
    seqRandomize: seqRandomize,
    seqCopyBar: seqCopyBar,
    chokeGroupFor: chokeGroupFor,
    applyChokeToEvents: applyChokeToEvents,
    renderClipToBuffer: renderClipToBuffer,
    applySidechain: applySidechain,
    parallelCompress: parallelCompress,
    listVoicePresets: listVoicePresets,
    applyVoicePreset: applyVoicePreset,
    analyzeBuffer: analyzeBuffer,
    envelopePeaks: envelopePeaks,
    detectOnsets: detectOnsets,
    clipToMidiBytes: clipToMidiBytes,
    notesToDrumClip: notesToDrumClip,
    addFlam: addFlam,
    addDrag: addDrag,
    makeRoll: makeRoll,
    makeBuzzRoll: makeBuzzRoll,
    applyAccentPattern: applyAccentPattern,
    metronomeClip: metronomeClip,
    tempoRampPlan: tempoRampPlan,
    arrangeSong: arrangeSong,
    defaultSongArrangement: defaultSongArrangement,
    createDrumVoice: createDrumVoice,
    createDrumPlayer: createDrumPlayer,
    createScheduler: createScheduler,
    clearBufferCache: clearBufferCache,
    createDrumTrack: createDrumTrack,
    serializeClip: serializeClip,
    deserializeClip: deserializeClip,
    validateClip: validateClip,
    clipToStepStrings: clipToStepStrings,
    buildGenreTrack: buildGenreTrack,
    listGenreKeys: listGenreKeys,
    scaleClipTime: scaleClipTime,
    reverseClip: reverseClip,
    rotateClip: rotateClip,
    velocityCurve: velocityCurve,
    thinClip: thinClip,
    densifyClip: densifyClip,
    patternSimilarity: patternSimilarity,
    similarPatterns: similarPatterns,
    renderKitPreview: renderKitPreview,
    tempoSyncTimes: tempoSyncTimes,
    moduleStats: moduleStats,
    isDrumPitch: isDrumPitch,
    drumPitchName: drumPitchName,
    drumPitchRange: drumPitchRange,
    // DSP 工具（供其他 DAW 模組共用）
    dsp: {
      clamp: clamp,
      lerp: lerp,
      makeRng: makeRng,
      hashString: hashString,
      midiToFreq: midiToFreq,
      expEnv: expEnv,
      softClip: softClip,
      biquadCoeffs: biquadCoeffs,
      applyBiquad: applyBiquad,
      filterBuf: filterBuf,
      onePoleLowpass: onePoleLowpass,
      onePoleHighpass: onePoleHighpass,
      peakOf: peakOf,
      rmsOf: rmsOf,
      normalizeBuf: normalizeBuf,
      applyLofi: applyLofi,
      applyDrive: applyDrive,
      addRoomTail: addRoomTail,
      panGains: panGains
    }
  };
})();
