// WhiskyBoss Studio — 效果器庫（純 DSP + WebAudio 雙路徑，零相依）
// 每個效果：{type,name,PARAMS,defaultParams,createDSP,createNode}
// DSP 為逐樣本 process(l,r)->[l,r]；WebAudio 路徑在無 ctx 時回傳 null。
var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.daw = KOS.daw || {};
(function () {
'use strict';

/* ================= 基礎數學 ================= */
var TAU = Math.PI * 2;
function clamp(v, lo, hi) {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}
function clamp01(v) { return clamp(v, 0, 1); }
function lerp(a, b, t) { return a + (b - a) * t; }
function dbToLin(db) { return Math.pow(10, db / 20); }
function linToDb(lin) {
  if (lin <= 0) return -Infinity;
  return 20 * Math.log10(lin);
}
function dbToLinSafe(db) {
  if (!isFinite(db)) return db < 0 ? 0 : 1e9;
  return dbToLin(clamp(db, -120, 60));
}
function midiToFreq(m) { return 440 * Math.pow(2, (m - 69) / 12); }
function freqToMidi(f) {
  if (f <= 0) return 0;
  return 69 + 12 * Math.log2(f / 440);
}
function centsToRatio(c) { return Math.pow(2, c / 1200); }
function semitonesToRatio(s) { return Math.pow(2, s / 12); }
function msToSamples(ms, sr) { return Math.max(1, Math.round(ms * 0.001 * sr)); }
function samplesToMs(n, sr) { return n / sr * 1000; }
function bpmToMs(bpm, division) {
  // division: 1=全音符 0.25=四分音符 0.125=八分音符（以全音符為 1）
  var beatMs = 60000 / Math.max(1, bpm);
  return beatMs * division * 4;
}
var DIVISIONS = [
  { label: '1/1', value: 1 },
  { label: '1/2.', value: 0.75 },
  { label: '1/2', value: 0.5 },
  { label: '1/4.', value: 0.375 },
  { label: '1/4', value: 0.25 },
  { label: '1/4T', value: 1 / 6 },
  { label: '1/8.', value: 0.1875 },
  { label: '1/8', value: 0.125 },
  { label: '1/8T', value: 1 / 12 },
  { label: '1/16', value: 0.0625 },
  { label: '1/16T', value: 1 / 24 },
  { label: '1/32', value: 0.03125 }
];
function divisionMs(bpm, index) {
  var d = DIVISIONS[clamp(Math.round(index), 0, DIVISIONS.length - 1)];
  return bpmToMs(bpm, d.value);
}
function onePoleCoeff(freq, sr) {
  // 一階低通係數：y += a*(x-y)
  var x = Math.exp(-TAU * clamp(freq, 1, sr * 0.49) / sr);
  return 1 - x;
}
function timeCoeff(ms, sr) {
  // 時間常數 ms 的包絡係數（63% 到達）
  if (ms <= 0) return 1;
  return 1 - Math.exp(-1 / (ms * 0.001 * sr));
}
function attackCoeff(ms, sr) { return timeCoeff(ms, sr); }
function releaseCoeff(ms, sr) { return timeCoeff(ms, sr); }
function smoothCoeff(smoothingMs, sr) { return timeCoeff(smoothingMs, sr); }
function isFiniteNum(v) { return typeof v === 'number' && isFinite(v); }
function sanitizeSample(v) {
  if (!isFinite(v)) return 0;
  if (v > 4) return 4;
  if (v < -4) return -4;
  return v;
}
function flushDenormal(v) {
  return (v > -1e-18 && v < 1e-18) ? 0 : v;
}

/* ================= 隨機（可重現） ================= */
function mulberry32(seed) {
  var a = (seed >>> 0) || 1;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function makeNoiseGen(seed) {
  var rand = mulberry32(seed);
  var pink = [0, 0, 0, 0, 0, 0, 0];
  return {
    white: function () { return rand() * 2 - 1; },
    // Paul Kellet 粉紅噪音近似
    pink: function () {
      var w = rand() * 2 - 1;
      pink[0] = 0.99886 * pink[0] + w * 0.0555179;
      pink[1] = 0.99332 * pink[1] + w * 0.0750759;
      pink[2] = 0.96900 * pink[2] + w * 0.1538520;
      pink[3] = 0.86650 * pink[3] + w * 0.3104856;
      pink[4] = 0.55000 * pink[4] + w * 0.5329522;
      pink[5] = -0.7616 * pink[5] - w * 0.0168980;
      var out = pink[0] + pink[1] + pink[2] + pink[3] +
                pink[4] + pink[5] + pink[6] + w * 0.5362;
      pink[6] = w * 0.115926;
      return out * 0.11;
    },
    reset: function (s) {
      rand = mulberry32(s === undefined ? seed : s);
      pink = [0, 0, 0, 0, 0, 0, 0];
    }
  };
}

/* ================= 削波 / 飽和曲線 ================= */
function hardClip(x) { return clamp(x, -1, 1); }
function softClipTanh(x) { return Math.tanh(x); }
function softClipCubic(x) {
  if (x > 1) return 2 / 3;
  if (x < -1) return -2 / 3;
  return x - (x * x * x) / 3;
}
function softClipRational(x) {
  // x/(1+|x|) 類，輸出正規化至約 ±1
  return x / (1 + Math.abs(x)) * 1.0;
}
function softClipArctan(x) { return Math.atan(x) * (2 / Math.PI); }
function softClipExp(x) {
  var s = x < 0 ? -1 : 1;
  return s * (1 - Math.exp(-Math.abs(x)));
}
function foldback(x, threshold) {
  var t = threshold || 1;
  var y = x;
  var guard = 0;
  while ((y > t || y < -t) && guard < 16) {
    if (y > t) y = 2 * t - y;
    if (y < -t) y = -2 * t - y;
    guard++;
  }
  return clamp(y, -t, t);
}
function asymmetricClip(x, posDrive, negDrive) {
  if (x >= 0) return Math.tanh(x * posDrive) / Math.tanh(posDrive);
  return Math.tanh(x * negDrive) / Math.tanh(negDrive);
}
function tubeCurve(x, bias) {
  // 偏壓造成偶次諧波的真空管近似
  var b = bias || 0;
  var y = Math.tanh(x + b) - Math.tanh(b);
  var norm = Math.tanh(1 + b) - Math.tanh(b);
  return norm !== 0 ? y / norm : y;
}
function fuzzCurve(x) {
  var y = x * 4;
  if (y > 1) y = 1 + Math.log10(1 + (y - 1) * 0.5) * 0.3;
  if (y < -1) y = -1 - Math.log10(1 + (-y - 1) * 0.5) * 0.3;
  return clamp(y, -1.2, 1.2);
}
function quantize(x, bits) {
  var levels = Math.pow(2, clamp(bits, 1, 24));
  var step = 2 / levels;
  return Math.round(x / step) * step;
}
function quantizeWithDither(x, bits, rand) {
  var levels = Math.pow(2, clamp(bits, 1, 24));
  var step = 2 / levels;
  var dither = (rand() + rand() - 1) * step;
  return Math.round((x + dither) / step) * step;
}
var CLIP_CURVES = {
  tanh: softClipTanh,
  cubic: softClipCubic,
  rational: softClipRational,
  arctan: softClipArctan,
  exp: softClipExp,
  hard: hardClip,
  fuzz: fuzzCurve
};
function makeWaveShaperCurve(type, drive, length) {
  var n = length || 1024;
  var curve = new Float32Array(n);
  var fn = CLIP_CURVES[type] || softClipTanh;
  var norm = Math.abs(fn(drive)) || 1;
  for (var i = 0; i < n; i++) {
    var x = (i / (n - 1)) * 2 - 1;
    curve[i] = clamp(fn(x * drive) / norm, -1, 1);
  }
  return curve;
}

/* ================= 雙二階濾波器（RBJ） ================= */
function biquadCoeffs(type, freq, q, gainDb, sr) {
  var f = clamp(freq, 10, sr * 0.495);
  var w0 = TAU * f / sr;
  var cosW = Math.cos(w0);
  var sinW = Math.sin(w0);
  var alpha = sinW / (2 * Math.max(0.05, q));
  var A = dbToLin(gainDb || 0) ;
  A = Math.sqrt(A); // RBJ: A = 10^(dBgain/40)
  var b0, b1, b2, a0, a1, a2;
  switch (type) {
    case 'lowpass':
      b0 = (1 - cosW) / 2; b1 = 1 - cosW; b2 = (1 - cosW) / 2;
      a0 = 1 + alpha; a1 = -2 * cosW; a2 = 1 - alpha;
      break;
    case 'highpass':
      b0 = (1 + cosW) / 2; b1 = -(1 + cosW); b2 = (1 + cosW) / 2;
      a0 = 1 + alpha; a1 = -2 * cosW; a2 = 1 - alpha;
      break;
    case 'bandpass': // constant 0 dB peak gain
      b0 = alpha; b1 = 0; b2 = -alpha;
      a0 = 1 + alpha; a1 = -2 * cosW; a2 = 1 - alpha;
      break;
    case 'bandpassSkirt':
      b0 = sinW / 2; b1 = 0; b2 = -sinW / 2;
      a0 = 1 + alpha; a1 = -2 * cosW; a2 = 1 - alpha;
      break;
    case 'notch':
      b0 = 1; b1 = -2 * cosW; b2 = 1;
      a0 = 1 + alpha; a1 = -2 * cosW; a2 = 1 - alpha;
      break;
    case 'allpass':
      b0 = 1 - alpha; b1 = -2 * cosW; b2 = 1 + alpha;
      a0 = 1 + alpha; a1 = -2 * cosW; a2 = 1 - alpha;
      break;
    case 'peaking':
      b0 = 1 + alpha * A; b1 = -2 * cosW; b2 = 1 - alpha * A;
      a0 = 1 + alpha / A; a1 = -2 * cosW; a2 = 1 - alpha / A;
      break;
    case 'lowshelf': {
      var sqA = Math.sqrt(A);
      var t = 2 * sqA * alpha;
      b0 = A * ((A + 1) - (A - 1) * cosW + t);
      b1 = 2 * A * ((A - 1) - (A + 1) * cosW);
      b2 = A * ((A + 1) - (A - 1) * cosW - t);
      a0 = (A + 1) + (A - 1) * cosW + t;
      a1 = -2 * ((A - 1) + (A + 1) * cosW);
      a2 = (A + 1) + (A - 1) * cosW - t;
      break;
    }
    case 'highshelf': {
      var sqA2 = Math.sqrt(A);
      var t2 = 2 * sqA2 * alpha;
      b0 = A * ((A + 1) + (A - 1) * cosW + t2);
      b1 = -2 * A * ((A - 1) + (A + 1) * cosW);
      b2 = A * ((A + 1) + (A - 1) * cosW - t2);
      a0 = (A + 1) - (A - 1) * cosW + t2;
      a1 = 2 * ((A - 1) - (A + 1) * cosW);
      a2 = (A + 1) - (A - 1) * cosW - t2;
      break;
    }
    default:
      b0 = 1; b1 = 0; b2 = 0; a0 = 1; a1 = 0; a2 = 0;
  }
  return {
    b0: b0 / a0, b1: b1 / a0, b2: b2 / a0,
    a1: a1 / a0, a2: a2 / a0
  };
}
function makeBiquad(type, freq, q, gainDb, sr) {
  var c = biquadCoeffs(type, freq, q, gainDb, sr);
  var x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  var self = {
    coeffs: c,
    type: type, freq: freq, q: q, gainDb: gainDb || 0, sr: sr,
    process: function (x) {
      var y = c.b0 * x + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
      x2 = x1; x1 = x;
      y2 = y1; y1 = flushDenormal(y);
      return y;
    },
    set: function (t, f, qq, g) {
      self.type = t; self.freq = f; self.q = qq; self.gainDb = g || 0;
      c = biquadCoeffs(t, f, qq, g, sr);
      self.coeffs = c;
    },
    setFreq: function (f) { self.set(self.type, f, self.q, self.gainDb); },
    setQ: function (qq) { self.set(self.type, self.freq, qq, self.gainDb); },
    setGain: function (g) { self.set(self.type, self.freq, self.q, g); },
    reset: function () { x1 = 0; x2 = 0; y1 = 0; y2 = 0; },
    magnitudeAt: function (f) { return biquadMagnitude(c, f, sr); },
    phaseAt: function (f) { return biquadPhase(c, f, sr); }
  };
  return self;
}
function biquadMagnitude(c, freq, sr) {
  var w = TAU * clamp(freq, 1, sr / 2) / sr;
  var cosW = Math.cos(w), cos2W = Math.cos(2 * w);
  var sinW = Math.sin(w), sin2W = Math.sin(2 * w);
  var numRe = c.b0 + c.b1 * cosW + c.b2 * cos2W;
  var numIm = -(c.b1 * sinW + c.b2 * sin2W);
  var denRe = 1 + c.a1 * cosW + c.a2 * cos2W;
  var denIm = -(c.a1 * sinW + c.a2 * sin2W);
  var num = Math.sqrt(numRe * numRe + numIm * numIm);
  var den = Math.sqrt(denRe * denRe + denIm * denIm);
  return den === 0 ? 0 : num / den;
}
function biquadPhase(c, freq, sr) {
  var w = TAU * clamp(freq, 1, sr / 2) / sr;
  var cosW = Math.cos(w), cos2W = Math.cos(2 * w);
  var sinW = Math.sin(w), sin2W = Math.sin(2 * w);
  var numRe = c.b0 + c.b1 * cosW + c.b2 * cos2W;
  var numIm = -(c.b1 * sinW + c.b2 * sin2W);
  var denRe = 1 + c.a1 * cosW + c.a2 * cos2W;
  var denIm = -(c.a1 * sinW + c.a2 * sin2W);
  return Math.atan2(numIm, numRe) - Math.atan2(denIm, denRe);
}
function makeStereoBiquad(type, freq, q, gainDb, sr) {
  var L = makeBiquad(type, freq, q, gainDb, sr);
  var R = makeBiquad(type, freq, q, gainDb, sr);
  return {
    left: L, right: R,
    process: function (l, r) { return [L.process(l), R.process(r)]; },
    set: function (t, f, qq, g) { L.set(t, f, qq, g); R.set(t, f, qq, g); },
    setFreq: function (f) { L.setFreq(f); R.setFreq(f); },
    setQ: function (qq) { L.setQ(qq); R.setQ(qq); },
    setGain: function (g) { L.setGain(g); R.setGain(g); },
    reset: function () { L.reset(); R.reset(); },
    magnitudeAt: function (f) { return L.magnitudeAt(f); }
  };
}
// Linkwitz-Riley 4 階分頻（兩級 Butterworth 串接）
function makeCrossover(freq, sr) {
  var lpL1 = makeBiquad('lowpass', freq, Math.SQRT1_2, 0, sr);
  var lpL2 = makeBiquad('lowpass', freq, Math.SQRT1_2, 0, sr);
  var hpL1 = makeBiquad('highpass', freq, Math.SQRT1_2, 0, sr);
  var hpL2 = makeBiquad('highpass', freq, Math.SQRT1_2, 0, sr);
  var lpR1 = makeBiquad('lowpass', freq, Math.SQRT1_2, 0, sr);
  var lpR2 = makeBiquad('lowpass', freq, Math.SQRT1_2, 0, sr);
  var hpR1 = makeBiquad('highpass', freq, Math.SQRT1_2, 0, sr);
  var hpR2 = makeBiquad('highpass', freq, Math.SQRT1_2, 0, sr);
  function setAll(f) {
    [lpL1, lpL2, lpR1, lpR2].forEach(function (b) { b.set('lowpass', f, Math.SQRT1_2, 0); });
    [hpL1, hpL2, hpR1, hpR2].forEach(function (b) { b.set('highpass', f, Math.SQRT1_2, 0); });
  }
  return {
    setFreq: setAll,
    process: function (l, r) {
      var lowL = lpL2.process(lpL1.process(l));
      var highL = hpL2.process(hpL1.process(l));
      var lowR = lpR2.process(lpR1.process(r));
      var highR = hpR2.process(hpR1.process(r));
      return { lowL: lowL, lowR: lowR, highL: highL, highR: highR };
    },
    reset: function () {
      [lpL1, lpL2, hpL1, hpL2, lpR1, lpR2, hpR1, hpR2]
        .forEach(function (b) { b.reset(); });
    }
  };
}

/* ================= 一階濾波 / DC 阻隔 / 包絡 ================= */
function makeOnePoleLowpass(freq, sr) {
  var a = onePoleCoeff(freq, sr);
  var y = 0;
  return {
    process: function (x) { y += a * (x - y); return flushDenormal(y); },
    setFreq: function (f) { a = onePoleCoeff(f, sr); },
    reset: function () { y = 0; },
    value: function () { return y; }
  };
}
function makeOnePoleHighpass(freq, sr) {
  var lp = makeOnePoleLowpass(freq, sr);
  return {
    process: function (x) { return x - lp.process(x); },
    setFreq: function (f) { lp.setFreq(f); },
    reset: function () { lp.reset(); }
  };
}
function makeDcBlocker(sr, freq) {
  var R = 1 - TAU * (freq || 10) / sr;
  var x1 = 0, y1 = 0;
  return {
    process: function (x) {
      var y = x - x1 + R * y1;
      x1 = x; y1 = flushDenormal(y);
      return y;
    },
    reset: function () { x1 = 0; y1 = 0; }
  };
}
function makeEnvelopeFollower(attackMs, releaseMs, sr) {
  var aC = attackCoeff(attackMs, sr);
  var rC = releaseCoeff(releaseMs, sr);
  var env = 0;
  return {
    process: function (x) {
      var a = Math.abs(x);
      var c = a > env ? aC : rC;
      env += c * (a - env);
      return flushDenormal(env);
    },
    processDb: function (x) { return linToDb(this.process(x) + 1e-12); },
    setAttack: function (ms) { aC = attackCoeff(ms, sr); },
    setRelease: function (ms) { rC = releaseCoeff(ms, sr); },
    value: function () { return env; },
    reset: function () { env = 0; }
  };
}
function makeRmsDetector(windowMs, sr) {
  var n = Math.max(1, msToSamples(windowMs, sr));
  var buf = new Float32Array(n);
  var idx = 0, sum = 0;
  return {
    process: function (x) {
      var sq = x * x;
      sum += sq - buf[idx];
      buf[idx] = sq;
      idx = (idx + 1) % n;
      if (sum < 0) sum = 0;
      return Math.sqrt(sum / n);
    },
    reset: function () { buf.fill(0); idx = 0; sum = 0; }
  };
}
function makePeakHold(decayDbPerSec, sr) {
  var peak = 0;
  var decay = dbToLin(-Math.abs(decayDbPerSec) / sr);
  return {
    process: function (x) {
      var a = Math.abs(x);
      peak = Math.max(a, peak * decay);
      return peak;
    },
    value: function () { return peak; },
    valueDb: function () { return linToDb(peak + 1e-12); },
    reset: function () { peak = 0; }
  };
}
// 參數平滑器（避免 zipper noise）
function makeSmoother(initial, smoothingMs, sr) {
  var value = initial;
  var target = initial;
  var c = smoothCoeff(smoothingMs || 10, sr);
  return {
    set: function (v) { target = v; },
    setImmediate: function (v) { value = v; target = v; },
    next: function () {
      value += c * (target - value);
      if (Math.abs(target - value) < 1e-9) value = target;
      return value;
    },
    value: function () { return value; },
    target: function () { return target; }
  };
}

/* ================= 延遲線 ================= */
function makeDelayLine(maxSamples) {
  var size = Math.max(16, Math.ceil(maxSamples));
  var buf = new Float32Array(size);
  var writePos = 0;
  return {
    size: size,
    write: function (x) {
      buf[writePos] = x;
      writePos = (writePos + 1) % size;
    },
    read: function (delaySamples) {
      var d = clamp(delaySamples, 0, size - 1);
      var pos = writePos - 1 - d;
      while (pos < 0) pos += size;
      return buf[pos % size];
    },
    readInterp: function (delaySamples) {
      var d = clamp(delaySamples, 0, size - 2);
      var i0 = Math.floor(d);
      var frac = d - i0;
      var a = this.read(i0);
      var b = this.read(i0 + 1);
      return a + (b - a) * frac;
    },
    readCubic: function (delaySamples) {
      var d = clamp(delaySamples, 1, size - 3);
      var i0 = Math.floor(d);
      var t = d - i0;
      var ym1 = this.read(i0 - 1);
      var y0 = this.read(i0);
      var y1 = this.read(i0 + 1);
      var y2 = this.read(i0 + 2);
      var a = -0.5 * ym1 + 1.5 * y0 - 1.5 * y1 + 0.5 * y2;
      var b = ym1 - 2.5 * y0 + 2 * y1 - 0.5 * y2;
      var c = -0.5 * ym1 + 0.5 * y1;
      return ((a * t + b) * t + c) * t + y0;
    },
    tapWriteRead: function (x, delaySamples) {
      this.write(x);
      return this.readInterp(delaySamples);
    },
    clear: function () { buf.fill(0); writePos = 0; },
    reset: function () { this.clear(); }
  };
}
function makeStereoDelayLine(maxSamples) {
  var L = makeDelayLine(maxSamples);
  var R = makeDelayLine(maxSamples);
  return {
    left: L, right: R,
    write: function (l, r) { L.write(l); R.write(r); },
    read: function (dL, dR) { return [L.readInterp(dL), R.readInterp(dR)]; },
    clear: function () { L.clear(); R.clear(); },
    reset: function () { L.clear(); R.clear(); }
  };
}

/* ================= 梳狀 / 全通（Freeverb 元件） ================= */
function makeCombFilter(size, feedback, damp) {
  var buf = new Float32Array(Math.max(1, size));
  var idx = 0;
  var store = 0;
  var fb = feedback;
  var damp1 = damp || 0;
  var damp2 = 1 - damp1;
  return {
    process: function (x) {
      var out = buf[idx];
      store = out * damp2 + store * damp1;
      buf[idx] = x + store * fb;
      idx = (idx + 1) % buf.length;
      return out;
    },
    setFeedback: function (v) { fb = clamp(v, 0, 0.98); },
    setDamp: function (v) { damp1 = clamp01(v); damp2 = 1 - damp1; },
    reset: function () { buf.fill(0); idx = 0; store = 0; }
  };
}
function makeAllpassFilter(size, feedback) {
  var buf = new Float32Array(Math.max(1, size));
  var idx = 0;
  var fb = feedback;
  return {
    process: function (x) {
      var bufOut = buf[idx];
      var out = -x + bufOut;
      buf[idx] = x + bufOut * fb;
      idx = (idx + 1) % buf.length;
      return out;
    },
    setFeedback: function (v) { fb = clamp(v, -0.98, 0.98); },
    reset: function () { buf.fill(0); idx = 0; }
  };
}
// Freeverb 調諧（44.1kHz 基準，依取樣率縮放）
var FREEVEB_COMB_TUNING = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
var FREEVEB_ALLPASS_TUNING = [556, 441, 341, 225];
var FREEVEB_STEREO_SPREAD = 23;
function makeFreeverb(sr) {
  var scale = sr / 44100;
  function scaled(n) { return Math.max(1, Math.round(n * scale)); }
  var combsL = FREEVEB_COMB_TUNING.map(function (n) {
    return makeCombFilter(scaled(n), 0.84, 0.2);
  });
  var combsR = FREEVEB_COMB_TUNING.map(function (n) {
    return makeCombFilter(scaled(n + FREEVEB_STEREO_SPREAD), 0.84, 0.2);
  });
  var apsL = FREEVEB_ALLPASS_TUNING.map(function (n) {
    return makeAllpassFilter(scaled(n), 0.5);
  });
  var apsR = FREEVEB_ALLPASS_TUNING.map(function (n) {
    return makeAllpassFilter(scaled(n + FREEVEB_STEREO_SPREAD), 0.5);
  });
  var roomSize = 0.5, damp = 0.5, width = 1;
  function update() {
    var fb = 0.7 + roomSize * 0.28;
    var d = damp * 0.4;
    combsL.concat(combsR).forEach(function (c) {
      c.setFeedback(fb); c.setDamp(d);
    });
  }
  update();
  return {
    setRoomSize: function (v) { roomSize = clamp01(v); update(); },
    setDamp: function (v) { damp = clamp01(v); update(); },
    setWidth: function (v) { width = clamp01(v); },
    process: function (l, r) {
      var input = (l + r) * 0.015;
      var outL = 0, outR = 0, i;
      for (i = 0; i < combsL.length; i++) outL += combsL[i].process(input);
      for (i = 0; i < combsR.length; i++) outR += combsR[i].process(input);
      for (i = 0; i < apsL.length; i++) outL = apsL[i].process(outL);
      for (i = 0; i < apsR.length; i++) outR = apsR[i].process(outR);
      var wet1 = width / 2 + 0.5;
      var wet2 = (1 - width) / 2;
      return [outL * wet1 + outR * wet2, outR * wet1 + outL * wet2];
    },
    reset: function () {
      combsL.concat(combsR).forEach(function (c) { c.reset(); });
      apsL.concat(apsR).forEach(function (a) { a.reset(); });
    }
  };
}

/* ================= LFO ================= */
var LFO_SHAPES = ['sine', 'triangle', 'saw', 'square', 'random'];
function lfoShapeValue(shape, phase) {
  var p = phase - Math.floor(phase);
  switch (shape) {
    case 'triangle': return p < 0.5 ? (p * 4 - 1) : (3 - p * 4);
    case 'saw': return p * 2 - 1;
    case 'square': return p < 0.5 ? 1 : -1;
    case 'sine': default: return Math.sin(TAU * p);
  }
}
function makeLfo(sr) {
  var phase = 0;
  var rate = 1;
  var shape = 'sine';
  var held = 0;
  var rand = mulberry32(12345);
  var lastCycle = 0;
  return {
    setRate: function (hz) { rate = clamp(hz, 0.001, 100); },
    setShape: function (s) { shape = s; },
    setPhase: function (p) { phase = p; lastCycle = Math.floor(p); },
    next: function () {
      phase += rate / sr;
      if (phase >= 1e6) phase -= Math.floor(phase);
      var cycle = Math.floor(phase);
      if (shape === 'random') {
        if (cycle !== lastCycle) { held = rand() * 2 - 1; lastCycle = cycle; }
        return held;
      }
      lastCycle = cycle;
      return lfoShapeValue(shape, phase);
    },
    valueAt: function (offset) {
      if (shape === 'random') return held;
      return lfoShapeValue(shape, phase + (offset || 0));
    },
    reset: function () { phase = 0; lastCycle = 0; held = 0; }
  };
}

/* ================= FFT（radix-2 迭代） ================= */
function isPowerOfTwo(n) { return n > 0 && (n & (n - 1)) === 0; }
function nextPowerOfTwo(n) {
  var p = 1;
  while (p < n) p <<= 1;
  return p;
}
function bitReversePermute(re, im) {
  var n = re.length;
  var j = 0;
  for (var i = 1; i < n; i++) {
    var bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      var tr = re[i]; re[i] = re[j]; re[j] = tr;
      var ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
}
function fft(re, im, inverse) {
  var n = re.length;
  if (!isPowerOfTwo(n)) throw new Error('FFT 長度必須為 2 的冪');
  bitReversePermute(re, im);
  for (var len = 2; len <= n; len <<= 1) {
    var ang = TAU / len * (inverse ? 1 : -1);
    var wRe = Math.cos(ang), wIm = Math.sin(ang);
    var half = len >> 1;
    for (var i = 0; i < n; i += len) {
      var curRe = 1, curIm = 0;
      for (var k = 0; k < half; k++) {
        var uRe = re[i + k], uIm = im[i + k];
        var vRe = re[i + k + half] * curRe - im[i + k + half] * curIm;
        var vIm = re[i + k + half] * curIm + im[i + k + half] * curRe;
        re[i + k] = uRe + vRe;
        im[i + k] = uIm + vIm;
        re[i + k + half] = uRe - vRe;
        im[i + k + half] = uIm - vIm;
        var nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
  if (inverse) {
    for (var m = 0; m < n; m++) { re[m] /= n; im[m] /= n; }
  }
  return { re: re, im: im };
}
function fftForward(samples) {
  var n = nextPowerOfTwo(samples.length);
  var re = new Float64Array(n);
  var im = new Float64Array(n);
  for (var i = 0; i < samples.length; i++) re[i] = samples[i];
  fft(re, im, false);
  return { re: re, im: im, size: n };
}
function fftInverse(re, im) {
  var r = Float64Array.from(re);
  var i2 = Float64Array.from(im);
  fft(r, i2, true);
  return r;
}
function magnitudeSpectrum(samples, windowName) {
  var n = nextPowerOfTwo(samples.length);
  var re = new Float64Array(n);
  var im = new Float64Array(n);
  var win = makeWindow(windowName || 'hann', samples.length);
  for (var i = 0; i < samples.length; i++) re[i] = samples[i] * win[i];
  fft(re, im, false);
  var mags = new Float32Array(n / 2);
  for (var k = 0; k < n / 2; k++) {
    mags[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]) / (samples.length / 2);
  }
  return mags;
}
function spectrumDb(samples, windowName) {
  var mags = magnitudeSpectrum(samples, windowName);
  var out = new Float32Array(mags.length);
  for (var i = 0; i < mags.length; i++) out[i] = linToDb(mags[i] + 1e-12);
  return out;
}
function convolveFFT(a, b) {
  var n = nextPowerOfTwo(a.length + b.length - 1);
  var reA = new Float64Array(n), imA = new Float64Array(n);
  var reB = new Float64Array(n), imB = new Float64Array(n);
  var i;
  for (i = 0; i < a.length; i++) reA[i] = a[i];
  for (i = 0; i < b.length; i++) reB[i] = b[i];
  fft(reA, imA, false);
  fft(reB, imB, false);
  for (i = 0; i < n; i++) {
    var r = reA[i] * reB[i] - imA[i] * imB[i];
    var im = reA[i] * imB[i] + imA[i] * reB[i];
    reA[i] = r; imA[i] = im;
  }
  fft(reA, imA, true);
  var out = new Float32Array(a.length + b.length - 1);
  for (i = 0; i < out.length; i++) out[i] = reA[i];
  return out;
}

/* ================= 窗函數 ================= */
function makeWindow(name, length) {
  var w = new Float32Array(length);
  var i, x;
  for (i = 0; i < length; i++) {
    x = length > 1 ? i / (length - 1) : 0;
    switch (name) {
      case 'hann':
        w[i] = 0.5 - 0.5 * Math.cos(TAU * x);
        break;
      case 'hamming':
        w[i] = 0.54 - 0.46 * Math.cos(TAU * x);
        break;
      case 'blackman':
        w[i] = 0.42 - 0.5 * Math.cos(TAU * x) + 0.08 * Math.cos(2 * TAU * x);
        break;
      case 'blackmanHarris':
        w[i] = 0.35875 - 0.48829 * Math.cos(TAU * x) +
               0.14128 * Math.cos(2 * TAU * x) - 0.01168 * Math.cos(3 * TAU * x);
        break;
      case 'bartlett':
        w[i] = 1 - Math.abs(2 * x - 1);
        break;
      case 'kaiser': {
        var beta = 8.6;
        var arg = beta * Math.sqrt(Math.max(0, 1 - Math.pow(2 * x - 1, 2)));
        w[i] = besselI0(arg) / besselI0(beta);
        break;
      }
      case 'rect': default:
        w[i] = 1;
    }
  }
  return w;
}
function besselI0(x) {
  var sum = 1, term = 1;
  for (var k = 1; k < 30; k++) {
    term *= (x / 2) * (x / 2) / (k * k);
    sum += term;
    if (term < 1e-12) break;
  }
  return sum;
}

/* ================= 脈衝響應產生（殘響） ================= */
function generateImpulseResponse(opts) {
  opts = opts || {};
  var sr = opts.sampleRate || 48000;
  var decaySec = clamp(opts.decaySec || 2, 0.05, 12);
  var damping = clamp01(opts.damping === undefined ? 0.5 : opts.damping);
  var predelayMs = clamp(opts.predelayMs || 0, 0, 500);
  var stereo = opts.stereo !== false;
  var seed = opts.seed || 20261215;
  var len = Math.floor(decaySec * sr);
  var pre = predelayMs > 0 ? msToSamples(predelayMs, sr) : 0;
  var total = len + pre;
  var left = new Float32Array(total);
  var right = new Float32Array(total);
  var noiseL = makeNoiseGen(seed);
  var noiseR = makeNoiseGen(seed + 7919);
  var lpCoeff = onePoleCoeff(20000 - damping * 17000, sr);
  var lpL = 0, lpR = 0;
  var earlyMs = opts.earlyReflectionsMs || 0;
  for (var i = 0; i < len; i++) {
    var t = i / len;
    // 指數衰減至 -60dB 於 decaySec
    var env = Math.pow(10, -3 * t);
    // 高頻隨時間衰減更快：低通截止隨 t 下降的近似（係數漸小）
    var dynCoeff = lpCoeff * (1 - t * damping * 0.85);
    var wL = noiseL.white();
    var wR = stereo ? noiseR.white() : wL;
    lpL += dynCoeff * (wL - lpL);
    lpR += dynCoeff * (wR - lpR);
    var earlyBoost = 1;
    if (earlyMs > 0 && i < earlyMs * 0.001 * sr) earlyBoost = 1.4;
    left[pre + i] = lpL * env * earlyBoost;
    right[pre + i] = lpR * env * earlyBoost;
  }
  // 正規化能量，避免 convolver 過載
  var energy = 0;
  for (var j = 0; j < total; j++) energy += left[j] * left[j] + right[j] * right[j];
  var norm = energy > 0 ? 1 / Math.sqrt(energy) * Math.sqrt(sr * 0.05) : 1;
  norm = Math.min(norm, 4);
  for (var k = 0; k < total; k++) { left[k] *= norm; right[k] *= norm; }
  return { left: left, right: right, sampleRate: sr, length: total };
}
function impulseResponseEnergy(ir) {
  var e = 0;
  for (var i = 0; i < ir.left.length; i++) {
    e += ir.left[i] * ir.left[i] + ir.right[i] * ir.right[i];
  }
  return e;
}

/* ================= 參數結構輔助 ================= */
function mergeParams(schema, params) {
  var out = {};
  params = params || {};
  for (var i = 0; i < schema.length; i++) {
    var s = schema[i];
    var v = params[s.key];
    if (!isFiniteNum(v)) v = s.default;
    out[s.key] = clamp(v, s.min, s.max);
  }
  return out;
}
function clampParamValue(schema, key, value) {
  for (var i = 0; i < schema.length; i++) {
    if (schema[i].key === key) {
      if (!isFiniteNum(value)) return schema[i].default;
      return clamp(value, schema[i].min, schema[i].max);
    }
  }
  return value;
}
function paramToNormalized(schemaItem, value) {
  var v = clamp(value, schemaItem.min, schemaItem.max);
  if (schemaItem.curve === 'log' && schemaItem.min > 0) {
    return Math.log(v / schemaItem.min) /
           Math.log(schemaItem.max / schemaItem.min);
  }
  if (schemaItem.curve === 'exp') {
    var t = (v - schemaItem.min) / (schemaItem.max - schemaItem.min);
    return Math.sqrt(clamp01(t));
  }
  return (v - schemaItem.min) / (schemaItem.max - schemaItem.min);
}
function normalizedToParam(schemaItem, norm) {
  var t = clamp01(norm);
  if (schemaItem.curve === 'log' && schemaItem.min > 0) {
    return schemaItem.min * Math.pow(schemaItem.max / schemaItem.min, t);
  }
  if (schemaItem.curve === 'exp') {
    return schemaItem.min + (schemaItem.max - schemaItem.min) * t * t;
  }
  return schemaItem.min + (schemaItem.max - schemaItem.min) * t;
}
function formatParamValue(schemaItem, value) {
  var unit = schemaItem.unit || '';
  var v = value;
  var text;
  if (unit === 'Hz' && v >= 1000) text = (v / 1000).toFixed(2) + ' kHz';
  else if (unit === 'ms' && v >= 1000) text = (v / 1000).toFixed(2) + ' s';
  else if (Math.abs(v) >= 100) text = v.toFixed(0) + (unit ? ' ' + unit : '');
  else if (Math.abs(v) >= 10) text = v.toFixed(1) + (unit ? ' ' + unit : '');
  else text = v.toFixed(2) + (unit ? ' ' + unit : '');
  return text;
}

/* ================= WebAudio 節點輔助（全部防護） ================= */
function hasWebAudio(ctx) {
  return !!(ctx && typeof ctx.createGain === 'function');
}
function makeGainNode(ctx, value) {
  var g = ctx.createGain();
  g.gain.value = value === undefined ? 1 : value;
  return g;
}
function makeBiquadNode(ctx, type, freq, q, gainDb) {
  var b = ctx.createBiquadFilter();
  b.type = type;
  b.frequency.value = freq;
  b.Q.value = q;
  if (gainDb !== undefined) b.gain.value = gainDb;
  return b;
}
function connectChainNodes(nodes) {
  for (var i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
  return nodes;
}
function disconnectAll(nodes) {
  nodes.forEach(function (n) {
    try { n.disconnect(); } catch (e) { /* 已斷開 */ }
  });
}
function setAudioParam(param, value, ctx, rampSec) {
  if (!param) return;
  if (ctx && rampSec > 0 && typeof param.setTargetAtTime === 'function') {
    param.setTargetAtTime(value, ctx.currentTime, rampSec / 3);
  } else {
    param.value = value;
  }
}
// 通用乾/濕混合節點骨架：input -> dry -> output；input -> wetIn -> [效果] -> wet -> output
function makeWetDryShell(ctx, mix) {
  var input = makeGainNode(ctx, 1);
  var output = makeGainNode(ctx, 1);
  var dry = makeGainNode(ctx, 1 - mix);
  var wetIn = makeGainNode(ctx, 1);
  var wet = makeGainNode(ctx, mix);
  input.connect(dry); dry.connect(output);
  input.connect(wetIn); wet.connect(output);
  return {
    input: input, output: output, dry: dry, wetIn: wetIn, wet: wet,
    setMix: function (m) {
      dry.gain.value = 1 - clamp01(m);
      wet.gain.value = clamp01(m);
    },
    nodes: [input, output, dry, wetIn, wet]
  };
}
/* ---- 三段等化器：低頻擱架、中頻峰值、高頻擱架的經典三段 EQ ---- */
var FX_eq3 = {
  type: 'eq3',
  name: '三段等化器',
  category: '等化',
  description: '低頻擱架、中頻峰值、高頻擱架的經典三段 EQ',
  PARAMS: [
    {
      key: 'lowGain',
      label: '低頻增益',
      min: -15,
      max: 15,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'lowFreq',
      label: '低頻頻率',
      min: 40,
      max: 500,
      default: 120,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'midGain',
      label: '中頻增益',
      min: -15,
      max: 15,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'midFreq',
      label: '中頻頻率',
      min: 200,
      max: 6000,
      default: 1000,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'midQ',
      label: '中頻 Q 值',
      min: 0.3,
      max: 8,
      default: 0.9,
      curve: 'log',
      unit: ''
    },
    {
      key: 'highGain',
      label: '高頻增益',
      min: -15,
      max: 15,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'highFreq',
      label: '高頻頻率',
      min: 2000,
      max: 16000,
      default: 8000,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'output',
      label: '輸出增益',
      min: -12,
      max: 12,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      lowGain: 0,
      lowFreq: 120,
      midGain: 0,
      midFreq: 1000,
      midQ: 0.9,
      highGain: 0,
      highFreq: 8000,
      output: 0,
      mix: 1,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_eq3.PARAMS, params);
    var low = makeStereoBiquad('lowshelf', 120, 0.707, 0, sr);
    var mid = makeStereoBiquad('peaking', 1000, 0.9, 0, sr);
    var high = makeStereoBiquad('highshelf', 8000, 0.707, 0, sr);
    var outGain = 1;
    function applyParams() {
      low.set('lowshelf', p.lowFreq, 0.707, p.lowGain);
      mid.set('peaking', p.midFreq, p.midQ, p.midGain);
      high.set('highshelf', p.highFreq, 0.707, p.highGain);
      outGain = dbToLin(p.output);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var a = low.process(l, r);
      var b = mid.process(a[0], a[1]);
      var c = high.process(b[0], b[1]);
      var ol = (l * (1 - p.mix) + c[0] * p.mix) * outGain;
      var or = (r * (1 - p.mix) + c[1] * p.mix) * outGain;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      low.reset(); mid.reset(); high.reset();
    }
    return {
      type: 'eq3',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_eq3.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.lowGain = p.lowGain;
        copy.lowFreq = p.lowFreq;
        copy.midGain = p.midGain;
        copy.midFreq = p.midFreq;
        copy.midQ = p.midQ;
        copy.highGain = p.highGain;
        copy.highFreq = p.highFreq;
        copy.output = p.output;
        copy.mix = p.mix;
        return copy;
      },
      magnitudeAt: function (f) {
        return low.magnitudeAt(f) * mid.magnitudeAt(f) * high.magnitudeAt(f) * outGain;
      },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_eq3.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var lowN = makeBiquadNode(ctx, 'lowshelf', p.lowFreq, 0.707, p.lowGain);
    var midN = makeBiquadNode(ctx, 'peaking', p.midFreq, p.midQ, p.midGain);
    var highN = makeBiquadNode(ctx, 'highshelf', p.highFreq, 0.707, p.highGain);
    var outN = makeGainNode(ctx, dbToLin(p.output));
    shell.wetIn.connect(lowN); lowN.connect(midN); midN.connect(highN);
    highN.connect(outN); outN.connect(shell.wet);
    var allNodes = shell.nodes.concat([lowN, midN, highN, outN]);
    function nodeSet(key, v) {
      if (key === 'lowGain') lowN.gain.value = v;
      else if (key === 'lowFreq') lowN.frequency.value = v;
      else if (key === 'midGain') midN.gain.value = v;
      else if (key === 'midFreq') midN.frequency.value = v;
      else if (key === 'midQ') midN.Q.value = v;
      else if (key === 'highGain') highN.gain.value = v;
      else if (key === 'highFreq') highN.frequency.value = v;
      else if (key === 'output') outN.gain.value = dbToLin(v);
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'eq3',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_eq3.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 四段參數等化器：高通 + 兩段峰值 + 低通，附頻率響應查詢 ---- */
var FX_peq = {
  type: 'peq',
  name: '四段參數等化器',
  category: '等化',
  description: '高通 + 兩段峰值 + 低通，附頻率響應查詢',
  PARAMS: [
    {
      key: 'hpFreq',
      label: '高通頻率',
      min: 10,
      max: 500,
      default: 20,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'hpOn',
      label: '高通開關',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'b1Freq',
      label: '頻段一頻率',
      min: 40,
      max: 2000,
      default: 200,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'b1Gain',
      label: '頻段一增益',
      min: -18,
      max: 18,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'b1Q',
      label: '頻段一 Q 值',
      min: 0.3,
      max: 12,
      default: 1,
      curve: 'log',
      unit: ''
    },
    {
      key: 'b2Freq',
      label: '頻段二頻率',
      min: 500,
      max: 12000,
      default: 3000,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'b2Gain',
      label: '頻段二增益',
      min: -18,
      max: 18,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'b2Q',
      label: '頻段二 Q 值',
      min: 0.3,
      max: 12,
      default: 1,
      curve: 'log',
      unit: ''
    },
    {
      key: 'lpFreq',
      label: '低通頻率',
      min: 1000,
      max: 20000,
      default: 18000,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'lpOn',
      label: '低通開關',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'output',
      label: '輸出增益',
      min: -12,
      max: 12,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
  ],
  defaultParams: function () {
    return {
      hpFreq: 20,
      hpOn: 1,
      b1Freq: 200,
      b1Gain: 0,
      b1Q: 1,
      b2Freq: 3000,
      b2Gain: 0,
      b2Q: 1,
      lpFreq: 18000,
      lpOn: 1,
      output: 0,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_peq.PARAMS, params);
    var hp = makeStereoBiquad('highpass', 20, 0.707, 0, sr);
    var b1 = makeStereoBiquad('peaking', 200, 1, 0, sr);
    var b2 = makeStereoBiquad('peaking', 3000, 1, 0, sr);
    var lp = makeStereoBiquad('lowpass', 18000, 0.707, 0, sr);
    var outGain = 1;
    function applyParams() {
      hp.set('highpass', p.hpFreq, 0.707, 0);
      b1.set('peaking', p.b1Freq, p.b1Q, p.b1Gain);
      b2.set('peaking', p.b2Freq, p.b2Q, p.b2Gain);
      lp.set('lowpass', p.lpFreq, 0.707, 0);
      outGain = dbToLin(p.output);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var x = [l, r];
      if (p.hpOn > 0.5) x = hp.process(x[0], x[1]);
      x = b1.process(x[0], x[1]);
      x = b2.process(x[0], x[1]);
      if (p.lpOn > 0.5) x = lp.process(x[0], x[1]);
      var ol = x[0] * outGain;
      var or = x[1] * outGain;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      hp.reset(); b1.reset(); b2.reset(); lp.reset();
    }
    return {
      type: 'peq',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_peq.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.hpFreq = p.hpFreq;
        copy.hpOn = p.hpOn;
        copy.b1Freq = p.b1Freq;
        copy.b1Gain = p.b1Gain;
        copy.b1Q = p.b1Q;
        copy.b2Freq = p.b2Freq;
        copy.b2Gain = p.b2Gain;
        copy.b2Q = p.b2Q;
        copy.lpFreq = p.lpFreq;
        copy.lpOn = p.lpOn;
        copy.output = p.output;
        return copy;
      },
      magnitudeAt: function (f) {
        var m = b1.magnitudeAt(f) * b2.magnitudeAt(f) * outGain;
        if (p.hpOn > 0.5) m *= hp.magnitudeAt(f);
        if (p.lpOn > 0.5) m *= lp.magnitudeAt(f);
        return m;
      },
      responseCurve: function (points) {
        var out = [];
        var n = points || 64;
        for (var i = 0; i < n; i++) {
          var f = 20 * Math.pow(1000, i / (n - 1));
          out.push({ freq: f, db: linToDb(this.magnitudeAt(f) + 1e-12) });
        }
        return out;
      },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_peq.PARAMS, params);
    var input = makeGainNode(ctx, 1);
    var output = makeGainNode(ctx, dbToLin(p.output));
    var hpN = makeBiquadNode(ctx, 'highpass', p.hpFreq, 0.707);
    var b1N = makeBiquadNode(ctx, 'peaking', p.b1Freq, p.b1Q, p.b1Gain);
    var b2N = makeBiquadNode(ctx, 'peaking', p.b2Freq, p.b2Q, p.b2Gain);
    var lpN = makeBiquadNode(ctx, 'lowpass', p.lpFreq, 0.707);
    connectChainNodes([input, hpN, b1N, b2N, lpN, output]);
    var allNodes = [input, hpN, b1N, b2N, lpN, output];
    function nodeSet(key, v) {
      if (key === 'hpFreq') hpN.frequency.value = p.hpOn > 0.5 ? v : 10;
      else if (key === 'hpOn') hpN.frequency.value = v > 0.5 ? p.hpFreq : 10;
      else if (key === 'b1Freq') b1N.frequency.value = v;
      else if (key === 'b1Gain') b1N.gain.value = v;
      else if (key === 'b1Q') b1N.Q.value = v;
      else if (key === 'b2Freq') b2N.frequency.value = v;
      else if (key === 'b2Gain') b2N.gain.value = v;
      else if (key === 'b2Q') b2N.Q.value = v;
      else if (key === 'lpFreq') lpN.frequency.value = p.lpOn > 0.5 ? v : 20000;
      else if (key === 'lpOn') lpN.frequency.value = v > 0.5 ? p.lpFreq : 20000;
      else if (key === 'output') output.gain.value = dbToLin(v);
    }
    return {
      type: 'peq',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_peq.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 十段圖形等化器：31Hz–16kHz 十段倍頻程圖形 EQ ---- */
var FX_geq10 = {
  type: 'geq10',
  name: '十段圖形等化器',
  category: '等化',
  description: '31Hz–16kHz 十段倍頻程圖形 EQ',
  PARAMS: [
    {
      key: 'g0',
      label: '31 Hz 增益',
      min: -15,
      max: 15,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'g1',
      label: '62 Hz 增益',
      min: -15,
      max: 15,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'g2',
      label: '125 Hz 增益',
      min: -15,
      max: 15,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'g3',
      label: '250 Hz 增益',
      min: -15,
      max: 15,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'g4',
      label: '500 Hz 增益',
      min: -15,
      max: 15,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'g5',
      label: '1000 Hz 增益',
      min: -15,
      max: 15,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'g6',
      label: '2000 Hz 增益',
      min: -15,
      max: 15,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'g7',
      label: '4000 Hz 增益',
      min: -15,
      max: 15,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'g8',
      label: '8000 Hz 增益',
      min: -15,
      max: 15,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'g9',
      label: '16000 Hz 增益',
      min: -15,
      max: 15,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'output',
      label: '輸出增益',
      min: -12,
      max: 12,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
  ],
  defaultParams: function () {
    return {
      g0: 0,
      g1: 0,
      g2: 0,
      g3: 0,
      g4: 0,
      g5: 0,
      g6: 0,
      g7: 0,
      g8: 0,
      g9: 0,
      output: 0,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_geq10.PARAMS, params);
    var FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
    var bands = FREQS.map(function (f) {
      return makeStereoBiquad('peaking', f, 1.41, 0, sr);
    });
    var outGain = 1;
    function applyParams() {
      for (var i = 0; i < 10; i++) {
        bands[i].set('peaking', FREQS[i], 1.41, p['g' + i]);
      }
      outGain = dbToLin(p.output);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var x = [l, r];
      for (var i = 0; i < 10; i++) x = bands[i].process(x[0], x[1]);
      var ol = x[0] * outGain;
      var or = x[1] * outGain;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      bands.forEach(function (b) { b.reset(); });
    }
    return {
      type: 'geq10',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_geq10.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.g0 = p.g0;
        copy.g1 = p.g1;
        copy.g2 = p.g2;
        copy.g3 = p.g3;
        copy.g4 = p.g4;
        copy.g5 = p.g5;
        copy.g6 = p.g6;
        copy.g7 = p.g7;
        copy.g8 = p.g8;
        copy.g9 = p.g9;
        copy.output = p.output;
        return copy;
      },
      bandFrequencies: function () { return FREQS.slice(); },
      magnitudeAt: function (f) {
        var m = outGain;
        for (var i = 0; i < 10; i++) m *= bands[i].magnitudeAt(f);
        return m;
      },
      setPreset: function (gains) {
        for (var i = 0; i < Math.min(10, gains.length); i++) {
          p['g' + i] = clamp(gains[i], -15, 15);
        }
        applyParams();
      },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_geq10.PARAMS, params);
    var FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
    var input = makeGainNode(ctx, 1);
    var output = makeGainNode(ctx, dbToLin(p.output));
    var bandNodes = FREQS.map(function (f, i) {
      return makeBiquadNode(ctx, 'peaking', f, 1.41, p['g' + i]);
    });
    connectChainNodes([input].concat(bandNodes).concat([output]));
    var allNodes = [input, output].concat(bandNodes);
    function nodeSet(key, v) {
      if (key === 'output') { output.gain.value = dbToLin(v); return; }
      var idx = parseInt(key.slice(1), 10);
      if (bandNodes[idx]) bandNodes[idx].gain.value = v;
    }
    return {
      type: 'geq10',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_geq10.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 壓縮器：前饋壓縮：門檻/比率/起音/釋放/拐點/補償增益，附增益衰減量表 ---- */
var FX_compressor = {
  type: 'compressor',
  name: '壓縮器',
  category: '動態',
  description: '前饋壓縮：門檻/比率/起音/釋放/拐點/補償增益，附增益衰減量表',
  PARAMS: [
    {
      key: 'threshold',
      label: '門檻',
      min: -60,
      max: 0,
      default: -18,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'ratio',
      label: '壓縮比率',
      min: 1,
      max: 20,
      default: 4,
      curve: 'log',
      unit: ':1'
    },
    {
      key: 'attack',
      label: '起音時間',
      min: 0.1,
      max: 300,
      default: 10,
      curve: 'log',
      unit: 'ms'
    },
    {
      key: 'release',
      label: '釋放時間',
      min: 10,
      max: 2000,
      default: 180,
      curve: 'log',
      unit: 'ms'
    },
    {
      key: 'knee',
      label: '拐點寬度',
      min: 0,
      max: 40,
      default: 6,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'makeup',
      label: '補償增益',
      min: 0,
      max: 24,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'mix',
      label: '平行混合',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'detector',
      label: '偵測模式 0峰值1RMS',
      min: 0,
      max: 1,
      default: 0,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      threshold: -18,
      ratio: 4,
      attack: 10,
      release: 180,
      knee: 6,
      makeup: 0,
      mix: 1,
      detector: 0,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_compressor.PARAMS, params);
    var env = makeEnvelopeFollower(10, 180, sr);
    var rms = makeRmsDetector(50, sr);
    var gainDbState = 0;
    var grDb = 0;
    var makeupLin = 1;
    function staticCurveDb(inputDb) {
      var over = inputDb - p.threshold;
      var halfKnee = p.knee / 2;
      if (p.knee > 0 && over > -halfKnee && over < halfKnee) {
        var x = over + halfKnee;
        return inputDb + (1 / p.ratio - 1) * (x * x) / (2 * p.knee);
      }
      if (over <= 0) return inputDb;
      return p.threshold + over / p.ratio;
    }
    function applyParams() {
      env.setAttack(p.attack);
      env.setRelease(p.release);
      makeupLin = dbToLin(p.makeup);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var mono = Math.max(Math.abs(l), Math.abs(r));
      var level = p.detector > 0.5 ? rms.process(mono) : env.process(mono);
      var levelDb = linToDb(level + 1e-12);
      var targetDb = staticCurveDb(levelDb) - levelDb;
      var coeff = targetDb < gainDbState
        ? attackCoeff(p.attack, sr) : releaseCoeff(p.release, sr);
      gainDbState += coeff * (targetDb - gainDbState);
      grDb = gainDbState;
      var g = dbToLin(gainDbState) * makeupLin;
      var ol = l * (1 - p.mix) + l * g * p.mix;
      var or = r * (1 - p.mix) + r * g * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      env.reset(); rms.reset(); gainDbState = 0; grDb = 0;
    }
    return {
      type: 'compressor',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_compressor.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.threshold = p.threshold;
        copy.ratio = p.ratio;
        copy.attack = p.attack;
        copy.release = p.release;
        copy.knee = p.knee;
        copy.makeup = p.makeup;
        copy.mix = p.mix;
        copy.detector = p.detector;
        return copy;
      },
      gainReductionDb: function () { return grDb; },
      staticCurve: function (inputDb) { return staticCurveDb(inputDb); },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_compressor.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = p.threshold;
    comp.ratio.value = p.ratio;
    comp.attack.value = p.attack / 1000;
    comp.release.value = p.release / 1000;
    comp.knee.value = p.knee;
    var makeupN = makeGainNode(ctx, dbToLin(p.makeup));
    shell.wetIn.connect(comp); comp.connect(makeupN); makeupN.connect(shell.wet);
    var allNodes = shell.nodes.concat([comp, makeupN]);
    function nodeSet(key, v) {
      if (key === 'threshold') comp.threshold.value = v;
      else if (key === 'ratio') comp.ratio.value = v;
      else if (key === 'attack') comp.attack.value = v / 1000;
      else if (key === 'release') comp.release.value = v / 1000;
      else if (key === 'knee') comp.knee.value = v;
      else if (key === 'makeup') makeupN.gain.value = dbToLin(v);
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'compressor',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_compressor.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 限幅器：磚牆限幅：預視延遲緩衝 + 快速增益衰減 ---- */
var FX_limiter = {
  type: 'limiter',
  name: '限幅器',
  category: '動態',
  description: '磚牆限幅：預視延遲緩衝 + 快速增益衰減',
  PARAMS: [
    {
      key: 'ceiling',
      label: '上限',
      min: -12,
      max: 0,
      default: -0.3,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'threshold',
      label: '門檻',
      min: -24,
      max: 0,
      default: -3,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'release',
      label: '釋放時間',
      min: 10,
      max: 1000,
      default: 120,
      curve: 'log',
      unit: 'ms'
    },
    {
      key: 'lookahead',
      label: '預視時間',
      min: 0,
      max: 10,
      default: 2,
      curve: 'linear',
      unit: 'ms'
    },
    {
      key: 'inputGain',
      label: '輸入增益',
      min: 0,
      max: 24,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      ceiling: -0.3,
      threshold: -3,
      release: 120,
      lookahead: 2,
      inputGain: 0,
      mix: 1,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_limiter.PARAMS, params);
    var maxLook = msToSamples(10, sr) + 2;
    var delayL = makeDelayLine(maxLook);
    var delayR = makeDelayLine(maxLook);
    var gainState = 1;
    var grDb = 0;
    function applyParams() {
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var inG = dbToLin(p.inputGain);
      var xl = l * inG, xr = r * inG;
      var peak = Math.max(Math.abs(xl), Math.abs(xr));
      var ceilLin = dbToLin(p.ceiling);
      var threshLin = dbToLin(p.threshold);
      var target = 1;
      if (peak > threshLin) target = Math.min(1, ceilLin / peak);
      if (target < gainState) gainState = target;
      else gainState += releaseCoeff(p.release, sr) * (target - gainState);
      grDb = linToDb(gainState + 1e-12);
      var lookSamples = msToSamples(p.lookahead, sr);
      delayL.write(xl); delayR.write(xr);
      var dl = p.lookahead > 0.01 ? delayL.read(lookSamples) : xl;
      var dr = p.lookahead > 0.01 ? delayR.read(lookSamples) : xr;
      var ol = clamp(l * (1 - p.mix) + dl * gainState * p.mix, -ceilLin, ceilLin);
      var or = clamp(r * (1 - p.mix) + dr * gainState * p.mix, -ceilLin, ceilLin);
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      delayL.clear(); delayR.clear(); gainState = 1; grDb = 0;
    }
    return {
      type: 'limiter',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_limiter.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.ceiling = p.ceiling;
        copy.threshold = p.threshold;
        copy.release = p.release;
        copy.lookahead = p.lookahead;
        copy.inputGain = p.inputGain;
        copy.mix = p.mix;
        return copy;
      },
      gainReductionDb: function () { return grDb; },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_limiter.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var inN = makeGainNode(ctx, dbToLin(p.inputGain));
    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = p.threshold;
    comp.ratio.value = 20;
    comp.attack.value = 0.001;
    comp.release.value = p.release / 1000;
    comp.knee.value = 0;
    var ceilN = makeGainNode(ctx, dbToLin(p.ceiling) / Math.max(0.01, dbToLin(p.threshold)));
    shell.wetIn.connect(inN); inN.connect(comp); comp.connect(ceilN);
    ceilN.connect(shell.wet);
    var allNodes = shell.nodes.concat([inN, comp, ceilN]);
    function nodeSet(key, v) {
      if (key === 'threshold') comp.threshold.value = v;
      else if (key === 'release') comp.release.value = v / 1000;
      else if (key === 'inputGain') inN.gain.value = dbToLin(v);
      else if (key === 'ceiling') {
        ceilN.gain.value = dbToLin(v) / Math.max(0.01, dbToLin(p.threshold));
      }
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'limiter',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_limiter.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 噪聲門：門檻/遲滯/保持時間/衰減深度的噪聲門 ---- */
var FX_gate = {
  type: 'gate',
  name: '噪聲門',
  category: '動態',
  description: '門檻/遲滯/保持時間/衰減深度的噪聲門',
  PARAMS: [
    {
      key: 'threshold',
      label: '門檻',
      min: -80,
      max: 0,
      default: -40,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'hysteresis',
      label: '遲滯',
      min: 0,
      max: 12,
      default: 3,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'attack',
      label: '起音時間',
      min: 0.1,
      max: 100,
      default: 2,
      curve: 'log',
      unit: 'ms'
    },
    {
      key: 'hold',
      label: '保持時間',
      min: 0,
      max: 1000,
      default: 80,
      curve: 'linear',
      unit: 'ms'
    },
    {
      key: 'release',
      label: '釋放時間',
      min: 5,
      max: 2000,
      default: 200,
      curve: 'log',
      unit: 'ms'
    },
    {
      key: 'range',
      label: '衰減深度',
      min: -80,
      max: 0,
      default: -60,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      threshold: -40,
      hysteresis: 3,
      attack: 2,
      hold: 80,
      release: 200,
      range: -60,
      mix: 1,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_gate.PARAMS, params);
    var env = makeEnvelopeFollower(2, 50, sr);
    var gateGain = dbToLin(-60);
    var open = false;
    var holdCounter = 0;
    function applyParams() {
      env.setAttack(p.attack);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var level = env.process(Math.max(Math.abs(l), Math.abs(r)));
      var levelDb = linToDb(level + 1e-12);
      var closeThresh = p.threshold - p.hysteresis;
      if (!open && levelDb > p.threshold) { open = true; holdCounter = 0; }
      else if (open && levelDb < closeThresh) {
        holdCounter++;
        if (holdCounter > msToSamples(p.hold, sr)) open = false;
      } else if (open) holdCounter = 0;
      var target = open ? 1 : dbToLin(p.range);
      var coeff = open ? attackCoeff(p.attack, sr) : releaseCoeff(p.release, sr);
      gateGain += coeff * (target - gateGain);
      var ol = l * (1 - p.mix) + l * gateGain * p.mix;
      var or = r * (1 - p.mix) + r * gateGain * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      env.reset(); gateGain = dbToLin(p.range); open = false; holdCounter = 0;
    }
    return {
      type: 'gate',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_gate.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.threshold = p.threshold;
        copy.hysteresis = p.hysteresis;
        copy.attack = p.attack;
        copy.hold = p.hold;
        copy.release = p.release;
        copy.range = p.range;
        copy.mix = p.mix;
        return copy;
      },
      isOpen: function () { return open; }, gateGainValue: function () { return gateGain; },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_gate.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var pass = makeGainNode(ctx, 1);
    shell.wetIn.connect(pass); pass.connect(shell.wet);
    var allNodes = shell.nodes.concat([pass]);
    function nodeSet(key, v) { if (key === 'mix') shell.setMix(v); }
    return {
      type: 'gate',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_gate.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 擴展器：向下擴展：低於門檻依比率衰減 ---- */
var FX_expander = {
  type: 'expander',
  name: '擴展器',
  category: '動態',
  description: '向下擴展：低於門檻依比率衰減',
  PARAMS: [
    {
      key: 'threshold',
      label: '門檻',
      min: -60,
      max: 0,
      default: -30,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'ratio',
      label: '擴展比率',
      min: 1,
      max: 10,
      default: 2,
      curve: 'log',
      unit: ':1'
    },
    {
      key: 'attack',
      label: '起音時間',
      min: 0.1,
      max: 200,
      default: 5,
      curve: 'log',
      unit: 'ms'
    },
    {
      key: 'release',
      label: '釋放時間',
      min: 10,
      max: 2000,
      default: 200,
      curve: 'log',
      unit: 'ms'
    },
    {
      key: 'range',
      label: '最大衰減',
      min: -60,
      max: 0,
      default: -40,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      threshold: -30,
      ratio: 2,
      attack: 5,
      release: 200,
      range: -40,
      mix: 1,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_expander.PARAMS, params);
    var env = makeEnvelopeFollower(5, 200, sr);
    var gainDbState = 0;
    function applyParams() {
      env.setAttack(p.attack); env.setRelease(p.release);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var level = env.process(Math.max(Math.abs(l), Math.abs(r)));
      var levelDb = linToDb(level + 1e-12);
      var targetDb = 0;
      if (levelDb < p.threshold) {
        targetDb = Math.max(p.range, (levelDb - p.threshold) * (p.ratio - 1));
      }
      var coeff = targetDb < gainDbState
        ? releaseCoeff(p.release, sr) : attackCoeff(p.attack, sr);
      gainDbState += coeff * (targetDb - gainDbState);
      var g = dbToLin(gainDbState);
      var ol = l * (1 - p.mix) + l * g * p.mix;
      var or = r * (1 - p.mix) + r * g * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      env.reset(); gainDbState = 0;
    }
    return {
      type: 'expander',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_expander.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.threshold = p.threshold;
        copy.ratio = p.ratio;
        copy.attack = p.attack;
        copy.release = p.release;
        copy.range = p.range;
        copy.mix = p.mix;
        return copy;
      },
      gainReductionDb: function () { return gainDbState; },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_expander.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var pass = makeGainNode(ctx, 1);
    shell.wetIn.connect(pass); pass.connect(shell.wet);
    var allNodes = shell.nodes.concat([pass]);
    function nodeSet(key, v) { if (key === 'mix') shell.setMix(v); }
    return {
      type: 'expander',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_expander.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 齒音消除器：偵測 4–10kHz 齒音頻段並動態衰減（簡化版） ---- */
var FX_deesser = {
  type: 'deesser',
  name: '齒音消除器',
  category: '動態',
  description: '偵測 4–10kHz 齒音頻段並動態衰減（簡化版）',
  PARAMS: [
    {
      key: 'freq',
      label: '偵測頻率',
      min: 3000,
      max: 12000,
      default: 6500,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'threshold',
      label: '門檻',
      min: -50,
      max: 0,
      default: -24,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'amount',
      label: '衰減量',
      min: 0,
      max: 20,
      default: 8,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'q',
      label: '頻寬 Q 值',
      min: 0.5,
      max: 6,
      default: 1.5,
      curve: 'log',
      unit: ''
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      freq: 6500,
      threshold: -24,
      amount: 8,
      q: 1.5,
      mix: 1,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_deesser.PARAMS, params);
    var detectL = makeBiquad('bandpass', 6500, 1.5, 0, sr);
    var detectR = makeBiquad('bandpass', 6500, 1.5, 0, sr);
    var env = makeEnvelopeFollower(1, 60, sr);
    var grDb = 0;
    function applyParams() {
      detectL.set('bandpass', p.freq, p.q, 0);
      detectR.set('bandpass', p.freq, p.q, 0);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var band = Math.max(Math.abs(detectL.process(l)), Math.abs(detectR.process(r)));
      var level = env.process(band);
      var levelDb = linToDb(level + 1e-12);
      var over = levelDb - p.threshold;
      var target = over > 0 ? -Math.min(p.amount, over * 0.8) : 0;
      var coeff = target < grDb ? attackCoeff(1, sr) : releaseCoeff(60, sr);
      grDb += coeff * (target - grDb);
      var g = dbToLin(grDb);
      var ol = l * (1 - p.mix) + l * g * p.mix;
      var or = r * (1 - p.mix) + r * g * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      detectL.reset(); detectR.reset(); env.reset(); grDb = 0;
    }
    return {
      type: 'deesser',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_deesser.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.freq = p.freq;
        copy.threshold = p.threshold;
        copy.amount = p.amount;
        copy.q = p.q;
        copy.mix = p.mix;
        return copy;
      },
      gainReductionDb: function () { return grDb; },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_deesser.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var bp = makeBiquadNode(ctx, 'peaking', p.freq, p.q, -p.amount * 0.4);
    shell.wetIn.connect(bp); bp.connect(shell.wet);
    var allNodes = shell.nodes.concat([bp]);
    function nodeSet(key, v) {
      if (key === 'freq') bp.frequency.value = v;
      else if (key === 'q') bp.Q.value = v;
      else if (key === 'amount') bp.gain.value = -v * 0.4;
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'deesser',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_deesser.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 殘響：Freeverb 梳狀/全通網路（DSP）+ 卷積節點（WebAudio） ---- */
var FX_reverb = {
  type: 'reverb',
  name: '殘響',
  category: '空間',
  description: 'Freeverb 梳狀/全通網路（DSP）+ 卷積節點（WebAudio）',
  PARAMS: [
    {
      key: 'roomSize',
      label: '空間大小',
      min: 0,
      max: 1,
      default: 0.55,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'decay',
      label: '衰減時間',
      min: 0.2,
      max: 10,
      default: 2.4,
      curve: 'log',
      unit: 's'
    },
    {
      key: 'damping',
      label: '高頻阻尼',
      min: 0,
      max: 1,
      default: 0.45,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'predelay',
      label: '預延遲',
      min: 0,
      max: 200,
      default: 12,
      curve: 'linear',
      unit: 'ms'
    },
    {
      key: 'width',
      label: '立體聲寬度',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'lowCut',
      label: '低切頻率',
      min: 20,
      max: 1000,
      default: 90,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'highCut',
      label: '高切頻率',
      min: 1000,
      max: 20000,
      default: 12000,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 0.28,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      roomSize: 0.55,
      decay: 2.4,
      damping: 0.45,
      predelay: 12,
      width: 1,
      lowCut: 90,
      highCut: 12000,
      mix: 0.28,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_reverb.PARAMS, params);
    var verb = makeFreeverb(sr);
    var preL = makeDelayLine(msToSamples(210, sr));
    var preR = makeDelayLine(msToSamples(210, sr));
    var hpL = makeBiquad('highpass', 90, 0.707, 0, sr);
    var hpR = makeBiquad('highpass', 90, 0.707, 0, sr);
    var lpL = makeBiquad('lowpass', 12000, 0.707, 0, sr);
    var lpR = makeBiquad('lowpass', 12000, 0.707, 0, sr);
    function applyParams() {
      verb.setRoomSize(clamp01(p.roomSize * 0.6 + (p.decay / 10) * 0.4));
      verb.setDamp(p.damping);
      verb.setWidth(p.width);
      hpL.set('highpass', p.lowCut, 0.707, 0);
      hpR.set('highpass', p.lowCut, 0.707, 0);
      lpL.set('lowpass', p.highCut, 0.707, 0);
      lpR.set('lowpass', p.highCut, 0.707, 0);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      preL.write(l); preR.write(r);
      var preSamples = msToSamples(p.predelay, sr);
      var dl = p.predelay > 0.1 ? preL.read(preSamples) : l;
      var dr = p.predelay > 0.1 ? preR.read(preSamples) : r;
      var wet = verb.process(dl, dr);
      var wl = lpL.process(hpL.process(wet[0]));
      var wr = lpR.process(hpR.process(wet[1]));
      var ol = l * (1 - p.mix) + wl * p.mix * 2.2;
      var or = r * (1 - p.mix) + wr * p.mix * 2.2;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      verb.reset(); preL.clear(); preR.clear(); hpL.reset(); hpR.reset(); lpL.reset(); lpR.reset();
    }
    return {
      type: 'reverb',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_reverb.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.roomSize = p.roomSize;
        copy.decay = p.decay;
        copy.damping = p.damping;
        copy.predelay = p.predelay;
        copy.width = p.width;
        copy.lowCut = p.lowCut;
        copy.highCut = p.highCut;
        copy.mix = p.mix;
        return copy;
      },
      impulseResponse: function () {
        return generateImpulseResponse({
          sampleRate: sr, decaySec: p.decay, damping: p.damping,
          predelayMs: p.predelay, stereo: true
        });
      },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_reverb.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var conv = ctx.createConvolver();
    function rebuildIR() {
      var ir = generateImpulseResponse({
        sampleRate: ctx.sampleRate, decaySec: p.decay, damping: p.damping,
        predelayMs: p.predelay, stereo: true
      });
      var buffer = ctx.createBuffer(2, ir.length, ctx.sampleRate);
      buffer.copyToChannel(ir.left, 0);
      buffer.copyToChannel(ir.right, 1);
      conv.buffer = buffer;
    }
    rebuildIR();
    var hpN = makeBiquadNode(ctx, 'highpass', p.lowCut, 0.707);
    var lpN = makeBiquadNode(ctx, 'lowpass', p.highCut, 0.707);
    shell.wetIn.connect(hpN); hpN.connect(conv); conv.connect(lpN);
    lpN.connect(shell.wet);
    var allNodes = shell.nodes.concat([conv, hpN, lpN]);
    function nodeSet(key, v) {
      if (key === 'mix') shell.setMix(v);
      else if (key === 'lowCut') hpN.frequency.value = v;
      else if (key === 'highCut') lpN.frequency.value = v;
      else if (key === 'decay' || key === 'damping' || key === 'predelay') rebuildIR();
    }
    return {
      type: 'reverb',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_reverb.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 延遲：單聲道/立體聲/乒乓延遲，迴授濾波與節拍同步 ---- */
var FX_delay = {
  type: 'delay',
  name: '延遲',
  category: '空間',
  description: '單聲道/立體聲/乒乓延遲，迴授濾波與節拍同步',
  PARAMS: [
    {
      key: 'timeMs',
      label: '延遲時間',
      min: 1,
      max: 2000,
      default: 375,
      curve: 'log',
      unit: 'ms'
    },
    {
      key: 'feedback',
      label: '迴授',
      min: 0,
      max: 0.95,
      default: 0.38,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'mode',
      label: '模式 0單1立2乒乓',
      min: 0,
      max: 2,
      default: 2,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'bpm',
      label: '節拍速度',
      min: 40,
      max: 240,
      default: 120,
      curve: 'linear',
      unit: 'BPM'
    },
    {
      key: 'sync',
      label: '節拍同步開關',
      min: 0,
      max: 1,
      default: 0,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'division',
      label: '同步音符值索引',
      min: 0,
      max: 11,
      default: 4,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'filterFreq',
      label: '迴授濾波頻率',
      min: 200,
      max: 18000,
      default: 6500,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'pingPongSpread',
      label: '乒乓比例',
      min: 0.5,
      max: 1,
      default: 0.75,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 0.3,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      timeMs: 375,
      feedback: 0.38,
      mode: 2,
      bpm: 120,
      sync: 0,
      division: 4,
      filterFreq: 6500,
      pingPongSpread: 0.75,
      mix: 0.3,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_delay.PARAMS, params);
    var maxSamples = msToSamples(2100, sr);
    var lineL = makeDelayLine(maxSamples);
    var lineR = makeDelayLine(maxSamples);
    var fbLpL = makeOnePoleLowpass(6500, sr);
    var fbLpR = makeOnePoleLowpass(6500, sr);
    function delaySamples() {
      var ms = p.sync > 0.5 ? divisionMs(p.bpm, p.division) : p.timeMs;
      return clamp(msToSamples(ms, sr), 1, maxSamples - 2);
    }
    function applyParams() {
      fbLpL.setFreq(p.filterFreq); fbLpR.setFreq(p.filterFreq);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var d = delaySamples();
      var wetL = lineL.readInterp(d);
      var wetR = lineR.readInterp(p.mode > 1.5 ? d * p.pingPongSpread : d);
      var fbL = fbLpL.process(wetL) * p.feedback;
      var fbR = fbLpR.process(wetR) * p.feedback;
      if (p.mode < 0.5) {
        var monoIn = (l + r) / 2;
        lineL.write(monoIn + fbL);
        lineR.write(monoIn + fbL);
        wetR = wetL;
      } else if (p.mode < 1.5) {
        lineL.write(l + fbL);
        lineR.write(r + fbR);
      } else {
        lineL.write(l + fbR);
        lineR.write(r + fbL);
      }
      var ol = l * (1 - p.mix) + wetL * p.mix;
      var or = r * (1 - p.mix) + wetR * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      lineL.clear(); lineR.clear(); fbLpL.reset(); fbLpR.reset();
    }
    return {
      type: 'delay',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_delay.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.timeMs = p.timeMs;
        copy.feedback = p.feedback;
        copy.mode = p.mode;
        copy.bpm = p.bpm;
        copy.sync = p.sync;
        copy.division = p.division;
        copy.filterFreq = p.filterFreq;
        copy.pingPongSpread = p.pingPongSpread;
        copy.mix = p.mix;
        return copy;
      },
      currentDelayMs: function () { return samplesToMs(delaySamples(), sr); },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_delay.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var splitter = ctx.createChannelSplitter(2);
    var merger = ctx.createChannelMerger(2);
    var delayL = ctx.createDelay(2.5);
    var delayR = ctx.createDelay(2.5);
    var fbL = makeGainNode(ctx, p.feedback);
    var fbR = makeGainNode(ctx, p.feedback);
    var lpL = makeBiquadNode(ctx, 'lowpass', p.filterFreq, 0.707);
    var lpR = makeBiquadNode(ctx, 'lowpass', p.filterFreq, 0.707);
    function delaySec() {
      var ms = p.sync > 0.5 ? divisionMs(p.bpm, p.division) : p.timeMs;
      return clamp(ms / 1000, 0.001, 2.4);
    }
    delayL.delayTime.value = delaySec();
    delayR.delayTime.value = delaySec() * (p.mode > 1.5 ? p.pingPongSpread : 1);
    shell.wetIn.connect(splitter);
    splitter.connect(delayL, 0); splitter.connect(delayR, 1);
    delayL.connect(lpL); lpL.connect(fbL);
    delayR.connect(lpR); lpR.connect(fbR);
    if (p.mode > 1.5) { fbL.connect(delayR); fbR.connect(delayL); }
    else { fbL.connect(delayL); fbR.connect(delayR); }
    delayL.connect(merger, 0, 0); delayR.connect(merger, 0, 1);
    merger.connect(shell.wet);
    var allNodes = shell.nodes.concat([splitter, merger, delayL, delayR, fbL, fbR, lpL, lpR]);
    function nodeSet(key, v) {
      if (key === 'mix') shell.setMix(v);
      else if (key === 'feedback') { fbL.gain.value = v; fbR.gain.value = v; }
      else if (key === 'filterFreq') { lpL.frequency.value = v; lpR.frequency.value = v; }
      else {
        delayL.delayTime.value = delaySec();
        delayR.delayTime.value = delaySec() * (p.mode > 1.5 ? p.pingPongSpread : 1);
      }
    }
    return {
      type: 'delay',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_delay.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 合唱：多聲部調變延遲合唱，左右相位偏移 ---- */
var FX_chorus = {
  type: 'chorus',
  name: '合唱',
  category: '調變',
  description: '多聲部調變延遲合唱，左右相位偏移',
  PARAMS: [
    {
      key: 'rate',
      label: '速率',
      min: 0.05,
      max: 10,
      default: 0.6,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'depth',
      label: '深度',
      min: 0,
      max: 1,
      default: 0.5,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'voices',
      label: '聲部數',
      min: 1,
      max: 4,
      default: 2,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'baseDelay',
      label: '基礎延遲',
      min: 5,
      max: 50,
      default: 18,
      curve: 'linear',
      unit: 'ms'
    },
    {
      key: 'feedback',
      label: '迴授',
      min: 0,
      max: 0.7,
      default: 0.1,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 0.45,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      rate: 0.6,
      depth: 0.5,
      voices: 2,
      baseDelay: 18,
      feedback: 0.1,
      mix: 0.45,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_chorus.PARAMS, params);
    var lineL = makeDelayLine(msToSamples(80, sr));
    var lineR = makeDelayLine(msToSamples(80, sr));
    var lfo = makeLfo(sr);
    var fbL = 0, fbR = 0;
    function applyParams() {
      lfo.setRate(p.rate);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var voices = clamp(Math.round(p.voices), 1, 4);
      var base = msToSamples(p.baseDelay, sr);
      var depthSamples = p.depth * msToSamples(7, sr);
      var wetL = 0, wetR = 0;
      for (var v = 0; v < voices; v++) {
        var offset = v / voices;
        var modL = lfo.valueAt(offset);
        var modR = lfo.valueAt(offset + 0.25);
        wetL += lineL.readInterp(base + modL * depthSamples);
        wetR += lineR.readInterp(base + modR * depthSamples);
      }
      wetL /= voices; wetR /= voices;
      lfo.next();
      lineL.write(l + fbL);
      lineR.write(r + fbR);
      fbL = wetL * p.feedback;
      fbR = wetR * p.feedback;
      var ol = l * (1 - p.mix) + wetL * p.mix;
      var or = r * (1 - p.mix) + wetR * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      lineL.clear(); lineR.clear(); lfo.reset(); fbL = 0; fbR = 0;
    }
    return {
      type: 'chorus',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_chorus.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.rate = p.rate;
        copy.depth = p.depth;
        copy.voices = p.voices;
        copy.baseDelay = p.baseDelay;
        copy.feedback = p.feedback;
        copy.mix = p.mix;
        return copy;
      },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_chorus.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var delayN = ctx.createDelay(0.1);
    delayN.delayTime.value = p.baseDelay / 1000;
    var osc = ctx.createOscillator();
    osc.frequency.value = p.rate;
    var oscGain = makeGainNode(ctx, p.depth * 0.007);
    osc.connect(oscGain); oscGain.connect(delayN.delayTime);
    osc.start();
    shell.wetIn.connect(delayN); delayN.connect(shell.wet);
    var allNodes = shell.nodes.concat([delayN, osc, oscGain]);
    function nodeSet(key, v) {
      if (key === 'rate') osc.frequency.value = v;
      else if (key === 'depth') oscGain.gain.value = v * 0.007;
      else if (key === 'baseDelay') delayN.delayTime.value = v / 1000;
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'chorus',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_chorus.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 鑲邊：極短調變延遲 + 高迴授的噴射聲 ---- */
var FX_flanger = {
  type: 'flanger',
  name: '鑲邊',
  category: '調變',
  description: '極短調變延遲 + 高迴授的噴射聲',
  PARAMS: [
    {
      key: 'rate',
      label: '速率',
      min: 0.02,
      max: 10,
      default: 0.25,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'depth',
      label: '深度',
      min: 0,
      max: 1,
      default: 0.7,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'feedback',
      label: '迴授',
      min: -0.9,
      max: 0.9,
      default: 0.65,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'baseDelay',
      label: '基礎延遲',
      min: 0.2,
      max: 10,
      default: 2.5,
      curve: 'log',
      unit: 'ms'
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 0.5,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      rate: 0.25,
      depth: 0.7,
      feedback: 0.65,
      baseDelay: 2.5,
      mix: 0.5,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_flanger.PARAMS, params);
    var lineL = makeDelayLine(msToSamples(25, sr));
    var lineR = makeDelayLine(msToSamples(25, sr));
    var lfo = makeLfo(sr);
    var fbL = 0, fbR = 0;
    function applyParams() {
      lfo.setRate(p.rate);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var base = msToSamples(p.baseDelay, sr);
      var depthSamples = p.depth * base * 0.9;
      var mod = lfo.next();
      var wetL = lineL.readInterp(Math.max(1, base + mod * depthSamples));
      var wetR = lineR.readInterp(Math.max(1, base - mod * depthSamples));
      lineL.write(l + fbL);
      lineR.write(r + fbR);
      fbL = wetL * p.feedback;
      fbR = wetR * p.feedback;
      var ol = l * (1 - p.mix) + wetL * p.mix;
      var or = r * (1 - p.mix) + wetR * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      lineL.clear(); lineR.clear(); lfo.reset(); fbL = 0; fbR = 0;
    }
    return {
      type: 'flanger',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_flanger.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.rate = p.rate;
        copy.depth = p.depth;
        copy.feedback = p.feedback;
        copy.baseDelay = p.baseDelay;
        copy.mix = p.mix;
        return copy;
      },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_flanger.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var delayN = ctx.createDelay(0.05);
    delayN.delayTime.value = p.baseDelay / 1000;
    var osc = ctx.createOscillator();
    osc.frequency.value = p.rate;
    var oscGain = makeGainNode(ctx, p.depth * p.baseDelay / 1000 * 0.9);
    osc.connect(oscGain); oscGain.connect(delayN.delayTime);
    var fbN = makeGainNode(ctx, p.feedback);
    delayN.connect(fbN); fbN.connect(delayN);
    osc.start();
    shell.wetIn.connect(delayN); delayN.connect(shell.wet);
    var allNodes = shell.nodes.concat([delayN, osc, oscGain, fbN]);
    function nodeSet(key, v) {
      if (key === 'rate') osc.frequency.value = v;
      else if (key === 'depth') oscGain.gain.value = v * p.baseDelay / 1000 * 0.9;
      else if (key === 'feedback') fbN.gain.value = v;
      else if (key === 'baseDelay') delayN.delayTime.value = v / 1000;
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'flanger',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_flanger.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 相位偏移：全通濾波鏈掃頻陷波 ---- */
var FX_phaser = {
  type: 'phaser',
  name: '相位偏移',
  category: '調變',
  description: '全通濾波鏈掃頻陷波',
  PARAMS: [
    {
      key: 'rate',
      label: '速率',
      min: 0.02,
      max: 10,
      default: 0.4,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'depth',
      label: '深度',
      min: 0,
      max: 1,
      default: 0.7,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'stages',
      label: '級數',
      min: 2,
      max: 12,
      default: 6,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'baseFreq',
      label: '中心頻率',
      min: 100,
      max: 4000,
      default: 800,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'feedback',
      label: '迴授',
      min: 0,
      max: 0.85,
      default: 0.35,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 0.5,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      rate: 0.4,
      depth: 0.7,
      stages: 6,
      baseFreq: 800,
      feedback: 0.35,
      mix: 0.5,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_phaser.PARAMS, params);
    var MAX_STAGES = 12;
    var apsL = [], apsR = [];
    for (var i = 0; i < MAX_STAGES; i++) {
      apsL.push(makeBiquad('allpass', 800, 0.7, 0, sr));
      apsR.push(makeBiquad('allpass', 800, 0.7, 0, sr));
    }
    var lfo = makeLfo(sr);
    var fbL = 0, fbR = 0;
    var counter = 0;
    function applyParams() {
      lfo.setRate(p.rate);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var stages = clamp(Math.round(p.stages), 2, MAX_STAGES);
      counter++;
      if (counter % 16 === 0) {
        var mod = lfo.valueAt(0);
        var freq = clamp(p.baseFreq * Math.pow(2, mod * p.depth * 1.8), 40, 12000);
        for (var i = 0; i < stages; i++) {
          apsL[i].set('allpass', freq, 0.7, 0);
          apsR[i].set('allpass', freq * 1.07, 0.7, 0);
        }
      }
      lfo.next();
      var xl = l + fbL, xr = r + fbR;
      for (var s = 0; s < stages; s++) {
        xl = apsL[s].process(xl);
        xr = apsR[s].process(xr);
      }
      fbL = xl * p.feedback;
      fbR = xr * p.feedback;
      var ol = l * (1 - p.mix) + xl * p.mix;
      var or = r * (1 - p.mix) + xr * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      apsL.forEach(function (a) { a.reset(); }); apsR.forEach(function (a) { a.reset(); }); lfo.reset(); fbL = 0; fbR = 0;
    }
    return {
      type: 'phaser',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_phaser.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.rate = p.rate;
        copy.depth = p.depth;
        copy.stages = p.stages;
        copy.baseFreq = p.baseFreq;
        copy.feedback = p.feedback;
        copy.mix = p.mix;
        return copy;
      },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_phaser.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var stages = clamp(Math.round(p.stages), 2, 12);
    var aps = [];
    var prev = shell.wetIn;
    for (var i = 0; i < stages; i++) {
      var ap = makeBiquadNode(ctx, 'allpass', p.baseFreq, 0.7);
      prev.connect(ap); prev = ap; aps.push(ap);
    }
    prev.connect(shell.wet);
    var osc = ctx.createOscillator();
    osc.frequency.value = p.rate;
    var oscGain = makeGainNode(ctx, p.depth * p.baseFreq * 1.2);
    osc.connect(oscGain);
    aps.forEach(function (ap) { oscGain.connect(ap.frequency); });
    osc.start();
    var allNodes = shell.nodes.concat(aps).concat([osc, oscGain]);
    function nodeSet(key, v) {
      if (key === 'rate') osc.frequency.value = v;
      else if (key === 'depth') oscGain.gain.value = v * p.baseFreq * 1.2;
      else if (key === 'baseFreq') aps.forEach(function (ap) { ap.frequency.value = v; });
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'phaser',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_phaser.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 顫音：LFO 振幅調變，可同步節拍 ---- */
var FX_tremolo = {
  type: 'tremolo',
  name: '顫音',
  category: '調變',
  description: 'LFO 振幅調變，可同步節拍',
  PARAMS: [
    {
      key: 'rate',
      label: '速率',
      min: 0.1,
      max: 20,
      default: 5,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'depth',
      label: '深度',
      min: 0,
      max: 1,
      default: 0.6,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'shape',
      label: '波形 0正弦1三角2方波',
      min: 0,
      max: 2,
      default: 0,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'bpm',
      label: '節拍速度',
      min: 40,
      max: 240,
      default: 120,
      curve: 'linear',
      unit: 'BPM'
    },
    {
      key: 'sync',
      label: '節拍同步開關',
      min: 0,
      max: 1,
      default: 0,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'division',
      label: '同步音符值索引',
      min: 0,
      max: 11,
      default: 6,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      rate: 5,
      depth: 0.6,
      shape: 0,
      bpm: 120,
      sync: 0,
      division: 6,
      mix: 1,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_tremolo.PARAMS, params);
    var lfo = makeLfo(sr);
    var shapes = ['sine', 'triangle', 'square'];
    function applyParams() {
      var rate = p.sync > 0.5
        ? 1000 / Math.max(10, divisionMs(p.bpm, p.division)) : p.rate;
      lfo.setRate(rate);
      lfo.setShape(shapes[clamp(Math.round(p.shape), 0, 2)]);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var mod = lfo.next() * 0.5 + 0.5;
      var g = 1 - p.depth * (1 - mod);
      var ol = l * (1 - p.mix) + l * g * p.mix;
      var or = r * (1 - p.mix) + r * g * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      lfo.reset();
    }
    return {
      type: 'tremolo',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_tremolo.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.rate = p.rate;
        copy.depth = p.depth;
        copy.shape = p.shape;
        copy.bpm = p.bpm;
        copy.sync = p.sync;
        copy.division = p.division;
        copy.mix = p.mix;
        return copy;
      },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_tremolo.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var amp = makeGainNode(ctx, 1 - p.depth / 2);
    var osc = ctx.createOscillator();
    osc.type = ['sine', 'triangle', 'square'][clamp(Math.round(p.shape), 0, 2)];
    osc.frequency.value = p.sync > 0.5
      ? 1000 / Math.max(10, divisionMs(p.bpm, p.division)) : p.rate;
    var oscGain = makeGainNode(ctx, p.depth / 2);
    osc.connect(oscGain); oscGain.connect(amp.gain);
    osc.start();
    shell.wetIn.connect(amp); amp.connect(shell.wet);
    var allNodes = shell.nodes.concat([amp, osc, oscGain]);
    function nodeSet(key, v) {
      if (key === 'rate' && p.sync < 0.5) osc.frequency.value = v;
      else if (key === 'depth') {
        amp.gain.value = 1 - v / 2; oscGain.gain.value = v / 2;
      }
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'tremolo',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_tremolo.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 自動聲像：LFO 左右聲像擺動（等功率） ---- */
var FX_autopan = {
  type: 'autopan',
  name: '自動聲像',
  category: '調變',
  description: 'LFO 左右聲像擺動（等功率）',
  PARAMS: [
    {
      key: 'rate',
      label: '速率',
      min: 0.05,
      max: 20,
      default: 0.8,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'depth',
      label: '深度',
      min: 0,
      max: 1,
      default: 0.8,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'shape',
      label: '波形 0正弦1三角',
      min: 0,
      max: 1,
      default: 0,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      rate: 0.8,
      depth: 0.8,
      shape: 0,
      mix: 1,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_autopan.PARAMS, params);
    var lfo = makeLfo(sr);
    function applyParams() {
      lfo.setRate(p.rate); lfo.setShape(p.shape > 0.5 ? 'triangle' : 'sine');
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var pan = lfo.next() * p.depth;
      var angle = (pan + 1) * Math.PI / 4;
      var gL = Math.cos(angle) * Math.SQRT2;
      var gR = Math.sin(angle) * Math.SQRT2;
      var mono = (l + r) / 2;
      var ol = l * (1 - p.mix) + mono * gL * p.mix;
      var or = r * (1 - p.mix) + mono * gR * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      lfo.reset();
    }
    return {
      type: 'autopan',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_autopan.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.rate = p.rate;
        copy.depth = p.depth;
        copy.shape = p.shape;
        copy.mix = p.mix;
        return copy;
      },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_autopan.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var panner = ctx.createStereoPanner ? ctx.createStereoPanner() : makeGainNode(ctx, 1);
    var osc = ctx.createOscillator();
    osc.type = p.shape > 0.5 ? 'triangle' : 'sine';
    osc.frequency.value = p.rate;
    var oscGain = makeGainNode(ctx, p.depth);
    if (panner.pan) { osc.connect(oscGain); oscGain.connect(panner.pan); }
    osc.start();
    shell.wetIn.connect(panner); panner.connect(shell.wet);
    var allNodes = shell.nodes.concat([panner, osc, oscGain]);
    function nodeSet(key, v) {
      if (key === 'rate') osc.frequency.value = v;
      else if (key === 'depth') oscGain.gain.value = v;
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'autopan',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_autopan.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 破音：軟削波/硬削波/真空管/法茲，前後 EQ 與音色控制 ---- */
var FX_distortion = {
  type: 'distortion',
  name: '破音',
  category: '失真',
  description: '軟削波/硬削波/真空管/法茲，前後 EQ 與音色控制',
  PARAMS: [
    {
      key: 'drive',
      label: '驅動',
      min: 0,
      max: 60,
      default: 18,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'type',
      label: '類型 0軟1硬2管3法茲4折疊',
      min: 0,
      max: 4,
      default: 0,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'tone',
      label: '音色',
      min: 200,
      max: 16000,
      default: 6500,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'bass',
      label: '低頻',
      min: -12,
      max: 12,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'level',
      label: '輸出電平',
      min: -24,
      max: 12,
      default: -6,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      drive: 18,
      type: 0,
      tone: 6500,
      bass: 0,
      level: -6,
      mix: 1,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_distortion.PARAMS, params);
    var preHpL = makeBiquad('highpass', 90, 0.707, 0, sr);
    var preHpR = makeBiquad('highpass', 90, 0.707, 0, sr);
    var bassL = makeBiquad('lowshelf', 180, 0.707, 0, sr);
    var bassR = makeBiquad('lowshelf', 180, 0.707, 0, sr);
    var toneL = makeBiquad('lowpass', 6500, 0.707, 0, sr);
    var toneR = makeBiquad('lowpass', 6500, 0.707, 0, sr);
    var dcL = makeDcBlocker(sr);
    var dcR = makeDcBlocker(sr);
    function shape(x) {
      var driveLin = dbToLin(p.drive) * 0.35 + 1;
      var t = Math.round(p.type);
      if (t === 1) return hardClip(x * driveLin);
      if (t === 2) return tubeCurve(x * driveLin * 0.7, 0.18);
      if (t === 3) return fuzzCurve(x * driveLin * 0.5);
      if (t === 4) return foldback(x * driveLin * 0.6, 0.85);
      return Math.tanh(x * driveLin) / Math.tanh(Math.min(driveLin, 4));
    }
    function applyParams() {
      bassL.set('lowshelf', 180, 0.707, p.bass);
      bassR.set('lowshelf', 180, 0.707, p.bass);
      toneL.set('lowpass', p.tone, 0.707, 0);
      toneR.set('lowpass', p.tone, 0.707, 0);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var xl = bassL.process(preHpL.process(l));
      var xr = bassR.process(preHpR.process(r));
      // 2 倍超取樣近似：中點插值各削波一次取平均，降低混疊
      var shapedL = (shape(xl) + shape(xl * 0.98)) / 2;
      var shapedR = (shape(xr) + shape(xr * 0.98)) / 2;
      var yl = dcL.process(toneL.process(shapedL));
      var yr = dcR.process(toneR.process(shapedR));
      var g = dbToLin(p.level);
      var ol = l * (1 - p.mix) + yl * g * p.mix;
      var or = r * (1 - p.mix) + yr * g * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      preHpL.reset(); preHpR.reset(); bassL.reset(); bassR.reset(); toneL.reset(); toneR.reset(); dcL.reset(); dcR.reset();
    }
    return {
      type: 'distortion',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_distortion.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.drive = p.drive;
        copy.type = p.type;
        copy.tone = p.tone;
        copy.bass = p.bass;
        copy.level = p.level;
        copy.mix = p.mix;
        return copy;
      },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_distortion.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var pre = makeGainNode(ctx, dbToLin(p.drive) * 0.35 + 1);
    var shaper = ctx.createWaveShaper();
    function rebuildCurve() {
      var types = ['tanh', 'hard', 'tanh', 'fuzz', 'tanh'];
      shaper.curve = makeWaveShaperCurve(
        types[clamp(Math.round(p.type), 0, 4)], 3, 2048);
      shaper.oversample = '2x';
    }
    rebuildCurve();
    var toneN = makeBiquadNode(ctx, 'lowpass', p.tone, 0.707);
    var levelN = makeGainNode(ctx, dbToLin(p.level));
    shell.wetIn.connect(pre); pre.connect(shaper); shaper.connect(toneN);
    toneN.connect(levelN); levelN.connect(shell.wet);
    var allNodes = shell.nodes.concat([pre, shaper, toneN, levelN]);
    function nodeSet(key, v) {
      if (key === 'drive') pre.gain.value = dbToLin(v) * 0.35 + 1;
      else if (key === 'type') rebuildCurve();
      else if (key === 'tone') toneN.frequency.value = v;
      else if (key === 'level') levelN.gain.value = dbToLin(v);
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'distortion',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_distortion.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 位元粉碎：位元深度量化 + 取樣率降低 + 抖動 ---- */
var FX_bitcrusher = {
  type: 'bitcrusher',
  name: '位元粉碎',
  category: '失真',
  description: '位元深度量化 + 取樣率降低 + 抖動',
  PARAMS: [
    {
      key: 'bits',
      label: '位元深度',
      min: 1,
      max: 16,
      default: 8,
      curve: 'linear',
      unit: 'bit'
    },
    {
      key: 'downsample',
      label: '降取樣倍率',
      min: 1,
      max: 64,
      default: 8,
      curve: 'log',
      unit: 'x'
    },
    {
      key: 'dither',
      label: '抖動量',
      min: 0,
      max: 1,
      default: 0.3,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'tone',
      label: '後置低通',
      min: 500,
      max: 20000,
      default: 14000,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 0.8,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      bits: 8,
      downsample: 8,
      dither: 0.3,
      tone: 14000,
      mix: 0.8,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_bitcrusher.PARAMS, params);
    var holdL = 0, holdR = 0;
    var counter = 0;
    var rand = mulberry32(98765);
    var lpL = makeBiquad('lowpass', 14000, 0.707, 0, sr);
    var lpR = makeBiquad('lowpass', 14000, 0.707, 0, sr);
    function applyParams() {
      lpL.set('lowpass', p.tone, 0.707, 0); lpR.set('lowpass', p.tone, 0.707, 0);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var step = Math.max(1, Math.round(p.downsample));
      if (counter % step === 0) {
        var levels = Math.pow(2, p.bits);
        var q = 2 / levels;
        var dith = (rand() + rand() - 1) * q * p.dither;
        holdL = Math.round((l + dith) / q) * q;
        holdR = Math.round((r + dith) / q) * q;
      }
      counter++;
      var yl = lpL.process(holdL);
      var yr = lpR.process(holdR);
      var ol = l * (1 - p.mix) + yl * p.mix;
      var or = r * (1 - p.mix) + yr * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      holdL = 0; holdR = 0; counter = 0; lpL.reset(); lpR.reset();
    }
    return {
      type: 'bitcrusher',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_bitcrusher.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.bits = p.bits;
        copy.downsample = p.downsample;
        copy.dither = p.dither;
        copy.tone = p.tone;
        copy.mix = p.mix;
        return copy;
      },
      effectiveSampleRate: function () { return sr / Math.max(1, Math.round(p.downsample)); },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_bitcrusher.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var shaper = ctx.createWaveShaper();
    function rebuildCurve() {
      var n = 4096;
      var curve = new Float32Array(n);
      for (var i = 0; i < n; i++) {
        var x = (i / (n - 1)) * 2 - 1;
        curve[i] = quantize(x, p.bits);
      }
      shaper.curve = curve;
    }
    rebuildCurve();
    var lpN = makeBiquadNode(ctx, 'lowpass', p.tone, 0.707);
    shell.wetIn.connect(shaper); shaper.connect(lpN); lpN.connect(shell.wet);
    var allNodes = shell.nodes.concat([shaper, lpN]);
    function nodeSet(key, v) {
      if (key === 'bits') rebuildCurve();
      else if (key === 'tone') lpN.frequency.value = v;
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'bitcrusher',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_bitcrusher.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 立體聲擴寬：M/S 矩陣寬度控制 + 低頻單聲道化 ---- */
var FX_widener = {
  type: 'widener',
  name: '立體聲擴寬',
  category: '立體聲',
  description: 'M/S 矩陣寬度控制 + 低頻單聲道化',
  PARAMS: [
    {
      key: 'width',
      label: '寬度',
      min: 0,
      max: 2,
      default: 1.35,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'monoBassFreq',
      label: '低頻單聲道頻率',
      min: 20,
      max: 500,
      default: 120,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'monoBass',
      label: '低頻單聲道量',
      min: 0,
      max: 1,
      default: 0.8,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'balance',
      label: '左右平衡',
      min: -1,
      max: 1,
      default: 0,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      width: 1.35,
      monoBassFreq: 120,
      monoBass: 0.8,
      balance: 0,
      mix: 1,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_widener.PARAMS, params);
    var lpSideL = makeBiquad('lowpass', 120, 0.707, 0, sr);
    var lpSideR = makeBiquad('lowpass', 120, 0.707, 0, sr);
    function applyParams() {
      lpSideL.set('lowpass', p.monoBassFreq, 0.707, 0); lpSideR.set('lowpass', p.monoBassFreq, 0.707, 0);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var mid = (l + r) / 2;
      var side = (l - r) / 2;
      var lowL = lpSideL.process(l);
      var lowR = lpSideR.process(r);
      var lowSide = (lowL - lowR) / 2;
      var adjSide = side * p.width - lowSide * p.monoBass * p.width;
      var yl = mid + adjSide;
      var yr = mid - adjSide;
      var balL = p.balance > 0 ? 1 - p.balance : 1;
      var balR = p.balance < 0 ? 1 + p.balance : 1;
      var ol = l * (1 - p.mix) + yl * balL * p.mix;
      var or = r * (1 - p.mix) + yr * balR * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      lpSideL.reset(); lpSideR.reset();
    }
    return {
      type: 'widener',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_widener.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.width = p.width;
        copy.monoBassFreq = p.monoBassFreq;
        copy.monoBass = p.monoBass;
        copy.balance = p.balance;
        copy.mix = p.mix;
        return copy;
      },
      midSide: function (l, r) { return { mid: (l + r) / 2, side: (l - r) / 2 }; },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_widener.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var splitter = ctx.createChannelSplitter(2);
    var merger = ctx.createChannelMerger(2);
    var gLL = makeGainNode(ctx, (1 + p.width) / 2);
    var gLR = makeGainNode(ctx, (1 - p.width) / 2);
    var gRL = makeGainNode(ctx, (1 - p.width) / 2);
    var gRR = makeGainNode(ctx, (1 + p.width) / 2);
    shell.wetIn.connect(splitter);
    splitter.connect(gLL, 0); splitter.connect(gLR, 1);
    splitter.connect(gRL, 0); splitter.connect(gRR, 1);
    gLL.connect(merger, 0, 0); gLR.connect(merger, 0, 0);
    gRL.connect(merger, 0, 1); gRR.connect(merger, 0, 1);
    merger.connect(shell.wet);
    var allNodes = shell.nodes.concat([splitter, merger, gLL, gLR, gRL, gRR]);
    function nodeSet(key, v) {
      if (key === 'width') {
        gLL.gain.value = (1 + v) / 2; gRR.gain.value = (1 + v) / 2;
        gLR.gain.value = (1 - v) / 2; gRL.gain.value = (1 - v) / 2;
      }
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'widener',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_widener.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 音高偏移：雙讀取頭顆粒式音高偏移（±12 半音） ---- */
var FX_pitchshift = {
  type: 'pitchshift',
  name: '音高偏移',
  category: '音高',
  description: '雙讀取頭顆粒式音高偏移（±12 半音）',
  PARAMS: [
    {
      key: 'semitones',
      label: '半音',
      min: -12,
      max: 12,
      default: 0,
      curve: 'linear',
      unit: 'st'
    },
    {
      key: 'cents',
      label: '微調音分',
      min: -100,
      max: 100,
      default: 0,
      curve: 'linear',
      unit: 'cent'
    },
    {
      key: 'grainMs',
      label: '顆粒長度',
      min: 20,
      max: 250,
      default: 90,
      curve: 'linear',
      unit: 'ms'
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'feedback',
      label: '迴授',
      min: 0,
      max: 0.7,
      default: 0,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      semitones: 0,
      cents: 0,
      grainMs: 90,
      mix: 1,
      feedback: 0,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_pitchshift.PARAMS, params);
    var maxSamples = msToSamples(600, sr);
    var lineL = makeDelayLine(maxSamples);
    var lineR = makeDelayLine(maxSamples);
    var phase = 0;
    var fbL = 0, fbR = 0;
    function applyParams() {
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var ratio = semitonesToRatio(p.semitones) * centsToRatio(p.cents);
      var grain = msToSamples(p.grainMs, sr);
      var rate = 1 - ratio;
      phase += rate / grain;
      if (phase >= 1) phase -= Math.floor(phase);
      if (phase < 0) phase += Math.ceil(-phase);
      var phase2 = phase + 0.5;
      if (phase2 >= 1) phase2 -= 1;
      var win1 = Math.sin(Math.PI * phase);
      var win2 = Math.sin(Math.PI * phase2);
      var d1 = 1 + phase * grain;
      var d2 = 1 + phase2 * grain;
      var yl = (lineL.readInterp(d1) * win1 + lineL.readInterp(d2) * win2);
      var yr = (lineR.readInterp(d1) * win1 + lineR.readInterp(d2) * win2);
      var norm = Math.max(0.35, win1 + win2);
      yl /= norm; yr /= norm;
      lineL.write(l + fbL);
      lineR.write(r + fbR);
      fbL = yl * p.feedback;
      fbR = yr * p.feedback;
      var ol = l * (1 - p.mix) + yl * p.mix;
      var or = r * (1 - p.mix) + yr * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      lineL.clear(); lineR.clear(); phase = 0; fbL = 0; fbR = 0;
    }
    return {
      type: 'pitchshift',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_pitchshift.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.semitones = p.semitones;
        copy.cents = p.cents;
        copy.grainMs = p.grainMs;
        copy.mix = p.mix;
        copy.feedback = p.feedback;
        return copy;
      },
      ratio: function () { return semitonesToRatio(p.semitones) * centsToRatio(p.cents); },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_pitchshift.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var pass = makeGainNode(ctx, 1);
    shell.wetIn.connect(pass); pass.connect(shell.wet);
    var allNodes = shell.nodes.concat([pass]);
    function nodeSet(key, v) { if (key === 'mix') shell.setMix(v); }
    return {
      type: 'pitchshift',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_pitchshift.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 哇音踏板：包絡跟隨或 LFO 掃頻帶通哇音 ---- */
var FX_wah = {
  type: 'wah',
  name: '哇音踏板',
  category: '濾波',
  description: '包絡跟隨或 LFO 掃頻帶通哇音',
  PARAMS: [
    {
      key: 'mode',
      label: '模式 0包絡1LFO2手動',
      min: 0,
      max: 2,
      default: 0,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'rate',
      label: 'LFO 速率',
      min: 0.05,
      max: 12,
      default: 1.2,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'depth',
      label: '掃頻深度',
      min: 0,
      max: 1,
      default: 0.8,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'sensitivity',
      label: '包絡靈敏度',
      min: 0.2,
      max: 5,
      default: 1.6,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'q',
      label: '共振 Q 值',
      min: 0.5,
      max: 12,
      default: 4,
      curve: 'log',
      unit: ''
    },
    {
      key: 'manualFreq',
      label: '手動頻率',
      min: 200,
      max: 4000,
      default: 900,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      mode: 0,
      rate: 1.2,
      depth: 0.8,
      sensitivity: 1.6,
      q: 4,
      manualFreq: 900,
      mix: 1,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_wah.PARAMS, params);
    var bpL = makeBiquad('bandpass', 900, 4, 0, sr);
    var bpR = makeBiquad('bandpass', 900, 4, 0, sr);
    var env = makeEnvelopeFollower(8, 120, sr);
    var lfo = makeLfo(sr);
    var counter = 0;
    var currentFreq = 900;
    function applyParams() {
      lfo.setRate(p.rate);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      counter++;
      if (counter % 16 === 0) {
        var target;
        if (p.mode < 0.5) {
          var e = clamp01(env.value() * p.sensitivity);
          target = 250 * Math.pow(16, e * p.depth);
        } else if (p.mode < 1.5) {
          var m = lfo.valueAt(0) * 0.5 + 0.5;
          target = 250 * Math.pow(16, m * p.depth);
        } else {
          target = p.manualFreq;
        }
        currentFreq += 0.35 * (clamp(target, 120, 6000) - currentFreq);
        bpL.set('bandpass', currentFreq, p.q, 0);
        bpR.set('bandpass', currentFreq, p.q, 0);
      }
      env.process(Math.max(Math.abs(l), Math.abs(r)));
      lfo.next();
      var yl = bpL.process(l) * 2.2;
      var yr = bpR.process(r) * 2.2;
      var ol = l * (1 - p.mix) + yl * p.mix;
      var or = r * (1 - p.mix) + yr * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      bpL.reset(); bpR.reset(); env.reset(); lfo.reset(); currentFreq = 900;
    }
    return {
      type: 'wah',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_wah.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.mode = p.mode;
        copy.rate = p.rate;
        copy.depth = p.depth;
        copy.sensitivity = p.sensitivity;
        copy.q = p.q;
        copy.manualFreq = p.manualFreq;
        copy.mix = p.mix;
        return copy;
      },
      currentFrequency: function () { return currentFreq; },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_wah.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var bp = makeBiquadNode(ctx, 'bandpass', p.manualFreq, p.q);
    var boost = makeGainNode(ctx, 2.2);
    var osc = ctx.createOscillator();
    osc.frequency.value = p.rate;
    var oscGain = makeGainNode(ctx, p.mode > 0.5 && p.mode < 1.5 ? p.depth * 1400 : 0);
    osc.connect(oscGain); oscGain.connect(bp.frequency);
    osc.start();
    shell.wetIn.connect(bp); bp.connect(boost); boost.connect(shell.wet);
    var allNodes = shell.nodes.concat([bp, boost, osc, oscGain]);
    function nodeSet(key, v) {
      if (key === 'manualFreq') bp.frequency.value = v;
      else if (key === 'q') bp.Q.value = v;
      else if (key === 'rate') osc.frequency.value = v;
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'wah',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_wah.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 旋轉喇叭：簡化 Leslie：分頻後高低音轉子振幅/都卜勒調變 ---- */
var FX_rotary = {
  type: 'rotary',
  name: '旋轉喇叭',
  category: '調變',
  description: '簡化 Leslie：分頻後高低音轉子振幅/都卜勒調變',
  PARAMS: [
    {
      key: 'speed',
      label: '轉速',
      min: 0.1,
      max: 8,
      default: 0.8,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'depth',
      label: '深度',
      min: 0,
      max: 1,
      default: 0.7,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'crossover',
      label: '分頻點',
      min: 200,
      max: 2000,
      default: 800,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'drive',
      label: '驅動',
      min: 0,
      max: 24,
      default: 4,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      speed: 0.8,
      depth: 0.7,
      crossover: 800,
      drive: 4,
      mix: 1,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_rotary.PARAMS, params);
    var cross = makeCrossover(800, sr);
    var lineHL = makeDelayLine(msToSamples(12, sr));
    var lineHR = makeDelayLine(msToSamples(12, sr));
    var lfoHorn = makeLfo(sr);
    var lfoDrum = makeLfo(sr);
    function applyParams() {
      cross.setFreq(p.crossover);
      lfoHorn.setRate(p.speed);
      lfoDrum.setRate(p.speed * 0.82);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var parts = cross.process(l, r);
      var hornPhase = lfoHorn.next();
      var drumPhase = lfoDrum.next();
      var driveLin = dbToLin(p.drive) * 0.3 + 1;
      var hornL = Math.tanh(parts.highL * driveLin);
      var hornR = Math.tanh(parts.highR * driveLin);
      var dopplerL = msToSamples(1.2, sr) + hornPhase * p.depth * msToSamples(0.8, sr);
      var dopplerR = msToSamples(1.2, sr) - hornPhase * p.depth * msToSamples(0.8, sr);
      lineHL.write(hornL); lineHR.write(hornR);
      var hL = lineHL.readInterp(Math.max(1, dopplerL)) * (1 - p.depth * 0.35 + hornPhase * p.depth * 0.35);
      var hR = lineHR.readInterp(Math.max(1, dopplerR)) * (1 - p.depth * 0.35 - hornPhase * p.depth * 0.35);
      var dL = parts.lowL * (1 + drumPhase * p.depth * 0.22);
      var dR = parts.lowR * (1 - drumPhase * p.depth * 0.22);
      var ol = l * (1 - p.mix) + (hL + dL) * p.mix;
      var or = r * (1 - p.mix) + (hR + dR) * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      cross.reset(); lineHL.clear(); lineHR.clear(); lfoHorn.reset(); lfoDrum.reset();
    }
    return {
      type: 'rotary',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_rotary.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.speed = p.speed;
        copy.depth = p.depth;
        copy.crossover = p.crossover;
        copy.drive = p.drive;
        copy.mix = p.mix;
        return copy;
      },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_rotary.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var ampL = makeGainNode(ctx, 1);
    var osc = ctx.createOscillator();
    osc.frequency.value = p.speed;
    var oscGain = makeGainNode(ctx, p.depth * 0.35);
    osc.connect(oscGain); oscGain.connect(ampL.gain);
    osc.start();
    shell.wetIn.connect(ampL); ampL.connect(shell.wet);
    var allNodes = shell.nodes.concat([ampL, osc, oscGain]);
    function nodeSet(key, v) {
      if (key === 'speed') osc.frequency.value = v;
      else if (key === 'depth') oscGain.gain.value = v * 0.35;
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'rotary',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_rotary.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 黑膠唱片：爆裂聲、嘶聲、wow 顫動與頻寬限制 ---- */
var FX_vinyl = {
  type: 'vinyl',
  name: '黑膠唱片',
  category: 'Lo-Fi',
  description: '爆裂聲、嘶聲、wow 顫動與頻寬限制',
  PARAMS: [
    {
      key: 'crackle',
      label: '爆裂聲',
      min: 0,
      max: 1,
      default: 0.35,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'hiss',
      label: '嘶聲',
      min: 0,
      max: 1,
      default: 0.2,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'wow',
      label: 'Wow 顫動',
      min: 0,
      max: 1,
      default: 0.3,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'wowRate',
      label: 'Wow 速率',
      min: 0.1,
      max: 4,
      default: 0.55,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'lowCut',
      label: '低切頻率',
      min: 20,
      max: 500,
      default: 70,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'highCut',
      label: '高切頻率',
      min: 1000,
      max: 18000,
      default: 7500,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      crackle: 0.35,
      hiss: 0.2,
      wow: 0.3,
      wowRate: 0.55,
      lowCut: 70,
      highCut: 7500,
      mix: 1,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_vinyl.PARAMS, params);
    var lineL = makeDelayLine(msToSamples(30, sr));
    var lineR = makeDelayLine(msToSamples(30, sr));
    var lfo = makeLfo(sr);
    var noise = makeNoiseGen(424242);
    var rand = mulberry32(13579);
    var crackleEnv = 0;
    var hpL = makeBiquad('highpass', 70, 0.707, 0, sr);
    var hpR = makeBiquad('highpass', 70, 0.707, 0, sr);
    var lpL = makeBiquad('lowpass', 7500, 0.707, 0, sr);
    var lpR = makeBiquad('lowpass', 7500, 0.707, 0, sr);
    var hissLp = makeOnePoleLowpass(6000, sr);
    function applyParams() {
      lfo.setRate(p.wowRate);
      hpL.set('highpass', p.lowCut, 0.707, 0);
      hpR.set('highpass', p.lowCut, 0.707, 0);
      lpL.set('lowpass', p.highCut, 0.707, 0);
      lpR.set('lowpass', p.highCut, 0.707, 0);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      lineL.write(l); lineR.write(r);
      var wowMod = lfo.next() * p.wow * msToSamples(1.6, sr);
      var baseDelay = msToSamples(4, sr);
      var yl = lineL.readInterp(baseDelay + wowMod);
      var yr = lineR.readInterp(baseDelay + wowMod * 0.92);
      yl = lpL.process(hpL.process(yl));
      yr = lpR.process(hpR.process(yr));
      if (rand() < 0.00035 * p.crackle * 4) {
        crackleEnv = (rand() * 2 - 1) * (0.25 + rand() * 0.75);
      }
      crackleEnv *= 0.82;
      var crackle = crackleEnv * p.crackle * 0.6;
      var hiss = hissLp.process(noise.white()) * p.hiss * 0.035;
      var ol = l * (1 - p.mix) + (yl + crackle + hiss) * p.mix;
      var or = r * (1 - p.mix) + (yr + crackle * 0.85 + hiss * 0.9) * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      lineL.clear(); lineR.clear(); lfo.reset(); crackleEnv = 0; hpL.reset(); hpR.reset(); lpL.reset(); lpR.reset(); hissLp.reset();
    }
    return {
      type: 'vinyl',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_vinyl.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.crackle = p.crackle;
        copy.hiss = p.hiss;
        copy.wow = p.wow;
        copy.wowRate = p.wowRate;
        copy.lowCut = p.lowCut;
        copy.highCut = p.highCut;
        copy.mix = p.mix;
        return copy;
      },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_vinyl.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var hpN = makeBiquadNode(ctx, 'highpass', p.lowCut, 0.707);
    var lpN = makeBiquadNode(ctx, 'lowpass', p.highCut, 0.707);
    shell.wetIn.connect(hpN); hpN.connect(lpN); lpN.connect(shell.wet);
    var allNodes = shell.nodes.concat([hpN, lpN]);
    function nodeSet(key, v) {
      if (key === 'lowCut') hpN.frequency.value = v;
      else if (key === 'highCut') lpN.frequency.value = v;
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'vinyl',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_vinyl.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 磁帶飽和：磁帶壓縮飽和、wow/flutter、磁頭凸起 ---- */
var FX_tape = {
  type: 'tape',
  name: '磁帶飽和',
  category: 'Lo-Fi',
  description: '磁帶壓縮飽和、wow/flutter、磁頭凸起',
  PARAMS: [
    {
      key: 'drive',
      label: '驅動',
      min: 0,
      max: 30,
      default: 8,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'wow',
      label: 'Wow 量',
      min: 0,
      max: 1,
      default: 0.25,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'flutter',
      label: 'Flutter 量',
      min: 0,
      max: 1,
      default: 0.2,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'headBump',
      label: '磁頭凸起',
      min: 0,
      max: 8,
      default: 2.5,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'hiss',
      label: '磁帶嘶聲',
      min: 0,
      max: 1,
      default: 0.12,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      drive: 8,
      wow: 0.25,
      flutter: 0.2,
      headBump: 2.5,
      hiss: 0.12,
      mix: 1,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_tape.PARAMS, params);
    var lineL = makeDelayLine(msToSamples(30, sr));
    var lineR = makeDelayLine(msToSamples(30, sr));
    var lfoWow = makeLfo(sr);
    var lfoFlutter = makeLfo(sr);
    var bumpL = makeBiquad('peaking', 90, 0.9, 2.5, sr);
    var bumpR = makeBiquad('peaking', 90, 0.9, 2.5, sr);
    var hfL = makeBiquad('highshelf', 9000, 0.707, -2, sr);
    var hfR = makeBiquad('highshelf', 9000, 0.707, -2, sr);
    var noise = makeNoiseGen(24680);
    var hissLp = makeOnePoleLowpass(8000, sr);
    lfoWow.setRate(0.6);
    lfoFlutter.setRate(7.5);
    function applyParams() {
      bumpL.set('peaking', 90, 0.9, p.headBump);
      bumpR.set('peaking', 90, 0.9, p.headBump);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var driveLin = dbToLin(p.drive) * 0.28 + 1;
      var satL = Math.tanh(l * driveLin) / Math.tanh(Math.min(driveLin, 3.5));
      var satR = Math.tanh(r * driveLin) / Math.tanh(Math.min(driveLin, 3.5));
      lineL.write(satL); lineR.write(satR);
      var mod = lfoWow.next() * p.wow * msToSamples(1.1, sr)
              + lfoFlutter.next() * p.flutter * msToSamples(0.22, sr);
      var baseDelay = msToSamples(3, sr);
      var yl = lineL.readInterp(Math.max(1, baseDelay + mod));
      var yr = lineR.readInterp(Math.max(1, baseDelay + mod * 0.95));
      yl = hfL.process(bumpL.process(yl));
      yr = hfR.process(bumpR.process(yr));
      var hiss = hissLp.process(noise.white()) * p.hiss * 0.02;
      var ol = l * (1 - p.mix) + (yl + hiss) * p.mix;
      var or = r * (1 - p.mix) + (yr + hiss * 0.92) * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      lineL.clear(); lineR.clear(); lfoWow.reset(); lfoFlutter.reset(); bumpL.reset(); bumpR.reset(); hfL.reset(); hfR.reset(); hissLp.reset();
    }
    return {
      type: 'tape',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_tape.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.drive = p.drive;
        copy.wow = p.wow;
        copy.flutter = p.flutter;
        copy.headBump = p.headBump;
        copy.hiss = p.hiss;
        copy.mix = p.mix;
        return copy;
      },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_tape.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var pre = makeGainNode(ctx, dbToLin(p.drive) * 0.28 + 1);
    var shaper = ctx.createWaveShaper();
    shaper.curve = makeWaveShaperCurve('tanh', 2.5, 2048);
    shaper.oversample = '2x';
    var bumpN = makeBiquadNode(ctx, 'peaking', 90, 0.9, p.headBump);
    shell.wetIn.connect(pre); pre.connect(shaper); shaper.connect(bumpN);
    bumpN.connect(shell.wet);
    var allNodes = shell.nodes.concat([pre, shaper, bumpN]);
    function nodeSet(key, v) {
      if (key === 'drive') pre.gain.value = dbToLin(v) * 0.28 + 1;
      else if (key === 'headBump') bumpN.gain.value = v;
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'tape',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_tape.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 環形調變：載波乘法產生金屬邊帶 ---- */
var FX_ringmod = {
  type: 'ringmod',
  name: '環形調變',
  category: '調變',
  description: '載波乘法產生金屬邊帶',
  PARAMS: [
    {
      key: 'carrier',
      label: '載波頻率',
      min: 20,
      max: 4000,
      default: 320,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'shape',
      label: '載波波形 0正弦1方波',
      min: 0,
      max: 1,
      default: 0,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 0.7,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'tone',
      label: '後置低通',
      min: 500,
      max: 20000,
      default: 12000,
      curve: 'log',
      unit: 'Hz'
    },
  ],
  defaultParams: function () {
    return {
      carrier: 320,
      shape: 0,
      mix: 0.7,
      tone: 12000,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_ringmod.PARAMS, params);
    var phase = 0;
    var lpL = makeBiquad('lowpass', 12000, 0.707, 0, sr);
    var lpR = makeBiquad('lowpass', 12000, 0.707, 0, sr);
    function applyParams() {
      lpL.set('lowpass', p.tone, 0.707, 0); lpR.set('lowpass', p.tone, 0.707, 0);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      phase += p.carrier / sr;
      if (phase >= 1) phase -= Math.floor(phase);
      var carrier = p.shape > 0.5
        ? (phase < 0.5 ? 1 : -1) * 0.7
        : Math.sin(TAU * phase);
      var yl = lpL.process(l * carrier * 1.6);
      var yr = lpR.process(r * carrier * 1.6);
      var ol = l * (1 - p.mix) + yl * p.mix;
      var or = r * (1 - p.mix) + yr * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      phase = 0; lpL.reset(); lpR.reset();
    }
    return {
      type: 'ringmod',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_ringmod.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.carrier = p.carrier;
        copy.shape = p.shape;
        copy.mix = p.mix;
        copy.tone = p.tone;
        return copy;
      },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_ringmod.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var modGain = makeGainNode(ctx, 0);
    var osc = ctx.createOscillator();
    osc.type = p.shape > 0.5 ? 'square' : 'sine';
    osc.frequency.value = p.carrier;
    var oscGain = makeGainNode(ctx, 1.6);
    osc.connect(oscGain); oscGain.connect(modGain.gain);
    osc.start();
    var lpN = makeBiquadNode(ctx, 'lowpass', p.tone, 0.707);
    shell.wetIn.connect(modGain); modGain.connect(lpN); lpN.connect(shell.wet);
    var allNodes = shell.nodes.concat([modGain, osc, oscGain, lpN]);
    function nodeSet(key, v) {
      if (key === 'carrier') osc.frequency.value = v;
      else if (key === 'tone') lpN.frequency.value = v;
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'ringmod',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_ringmod.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 聲碼器：八頻段濾波器組：輸入包絡調變鋸齒載波（簡化版） ---- */
var FX_vocoder = {
  type: 'vocoder',
  name: '聲碼器',
  category: '濾波',
  description: '八頻段濾波器組：輸入包絡調變鋸齒載波（簡化版）',
  PARAMS: [
    {
      key: 'carrierFreq',
      label: '載波基頻',
      min: 40,
      max: 600,
      default: 110,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'bands',
      label: '頻段數',
      min: 4,
      max: 8,
      default: 8,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'attack',
      label: '包絡起音',
      min: 0.5,
      max: 100,
      default: 6,
      curve: 'log',
      unit: 'ms'
    },
    {
      key: 'release',
      label: '包絡釋放',
      min: 10,
      max: 500,
      default: 90,
      curve: 'log',
      unit: 'ms'
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 0.85,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      carrierFreq: 110,
      bands: 8,
      attack: 6,
      release: 90,
      mix: 0.85,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_vocoder.PARAMS, params);
    var BAND_FREQS = [120, 240, 480, 900, 1600, 2800, 4500, 7000];
    var analysis = BAND_FREQS.map(function (f) {
      return makeBiquad('bandpass', f, 2.2, 0, sr);
    });
    var synthesisL = BAND_FREQS.map(function (f) {
      return makeBiquad('bandpass', f, 2.2, 0, sr);
    });
    var synthesisR = BAND_FREQS.map(function (f) {
      return makeBiquad('bandpass', f * 1.01, 2.2, 0, sr);
    });
    var envelopes = BAND_FREQS.map(function () {
      return makeEnvelopeFollower(6, 90, sr);
    });
    var carrierPhase = 0;
    var noise = makeNoiseGen(11223);
    function applyParams() {
      envelopes.forEach(function (e) {
        e.setAttack(p.attack); e.setRelease(p.release);
      });
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      carrierPhase += p.carrierFreq / sr;
      if (carrierPhase >= 1) carrierPhase -= Math.floor(carrierPhase);
      var saw = carrierPhase * 2 - 1;
      var carrier = saw * 0.75 + noise.white() * 0.12;
      var mono = (l + r) / 2;
      var bands = clamp(Math.round(p.bands), 4, 8);
      var yl = 0, yr = 0;
      for (var i = 0; i < bands; i++) {
        var level = envelopes[i].process(analysis[i].process(mono));
        var g = clamp(level * 6, 0, 1.6);
        yl += synthesisL[i].process(carrier) * g;
        yr += synthesisR[i].process(carrier) * g;
      }
      yl *= 0.55; yr *= 0.55;
      var ol = l * (1 - p.mix) + yl * p.mix;
      var or = r * (1 - p.mix) + yr * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      analysis.forEach(function (b) { b.reset(); });
      synthesisL.forEach(function (b) { b.reset(); });
      synthesisR.forEach(function (b) { b.reset(); });
      envelopes.forEach(function (e) { e.reset(); });
      carrierPhase = 0;
    }
    return {
      type: 'vocoder',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_vocoder.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.carrierFreq = p.carrierFreq;
        copy.bands = p.bands;
        copy.attack = p.attack;
        copy.release = p.release;
        copy.mix = p.mix;
        return copy;
      },
      bandLevels: function () { return envelopes.map(function (e) { return e.value(); }); },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_vocoder.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var pass = makeGainNode(ctx, 1);
    shell.wetIn.connect(pass); pass.connect(shell.wet);
    var allNodes = shell.nodes.concat([pass]);
    function nodeSet(key, v) { if (key === 'mix') shell.setMix(v); }
    return {
      type: 'vocoder',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_vocoder.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 瞬態塑形：快慢包絡差控制起音衝擊與延音 ---- */
var FX_transient = {
  type: 'transient',
  name: '瞬態塑形',
  category: '動態',
  description: '快慢包絡差控制起音衝擊與延音',
  PARAMS: [
    {
      key: 'attack',
      label: '起音強調',
      min: -1,
      max: 1,
      default: 0.4,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'sustain',
      label: '延音強調',
      min: -1,
      max: 1,
      default: 0,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'sensitivity',
      label: '靈敏度',
      min: 0.2,
      max: 4,
      default: 1.4,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      attack: 0.4,
      sustain: 0,
      sensitivity: 1.4,
      mix: 1,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_transient.PARAMS, params);
    var fast = makeEnvelopeFollower(0.5, 30, sr);
    var slow = makeEnvelopeFollower(25, 220, sr);
    var gainSmooth = makeSmoother(1, 3, sr);
    function applyParams() {
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var level = Math.max(Math.abs(l), Math.abs(r));
      var f = fast.process(level);
      var s = slow.process(level);
      var transientAmount = clamp((f - s) * p.sensitivity * 4, -1, 1);
      var sustainAmount = clamp(s * p.sensitivity * 1.5, 0, 1);
      var targetGain = 1
        + transientAmount * p.attack * 0.9
        + (sustainAmount - 0.35) * p.sustain * 0.7;
      gainSmooth.set(clamp(targetGain, 0.05, 3));
      var g = gainSmooth.next();
      var ol = l * (1 - p.mix) + l * g * p.mix;
      var or = r * (1 - p.mix) + r * g * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      fast.reset(); slow.reset(); gainSmooth.setImmediate(1);
    }
    return {
      type: 'transient',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_transient.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.attack = p.attack;
        copy.sustain = p.sustain;
        copy.sensitivity = p.sensitivity;
        copy.mix = p.mix;
        return copy;
      },
      currentGain: function () { return gainSmooth.value(); },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_transient.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var pass = makeGainNode(ctx, 1);
    shell.wetIn.connect(pass); pass.connect(shell.wet);
    var allNodes = shell.nodes.concat([pass]);
    function nodeSet(key, v) { if (key === 'mix') shell.setMix(v); }
    return {
      type: 'transient',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_transient.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 人聲加倍：左右微延遲 + 音分偏移的加倍效果 ---- */
var FX_doubler = {
  type: 'doubler',
  name: '人聲加倍',
  category: '立體聲',
  description: '左右微延遲 + 音分偏移的加倍效果',
  PARAMS: [
    {
      key: 'delayMs',
      label: '延遲時間',
      min: 4,
      max: 60,
      default: 22,
      curve: 'linear',
      unit: 'ms'
    },
    {
      key: 'detune',
      label: '音分偏移',
      min: 0,
      max: 40,
      default: 9,
      curve: 'linear',
      unit: 'cent'
    },
    {
      key: 'modRate',
      label: '調變速率',
      min: 0.05,
      max: 5,
      default: 0.35,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 0.5,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      delayMs: 22,
      detune: 9,
      modRate: 0.35,
      mix: 0.5,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_doubler.PARAMS, params);
    var lineL = makeDelayLine(msToSamples(90, sr));
    var lineR = makeDelayLine(msToSamples(90, sr));
    var lfo = makeLfo(sr);
    function applyParams() {
      lfo.setRate(p.modRate);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      lineL.write(l); lineR.write(r);
      var mod = lfo.next();
      var base = msToSamples(p.delayMs, sr);
      var detuneSamples = p.detune / 40 * msToSamples(2.5, sr);
      var wetL = lineL.readInterp(base + mod * detuneSamples);
      var wetR = lineR.readInterp(base * 1.13 - mod * detuneSamples);
      var ol = l * (1 - p.mix) + (l * 0.6 + wetL * 0.7) * p.mix;
      var or = r * (1 - p.mix) + (r * 0.6 + wetR * 0.7) * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      lineL.clear(); lineR.clear(); lfo.reset();
    }
    return {
      type: 'doubler',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_doubler.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.delayMs = p.delayMs;
        copy.detune = p.detune;
        copy.modRate = p.modRate;
        copy.mix = p.mix;
        return copy;
      },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_doubler.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var delayN = ctx.createDelay(0.1);
    delayN.delayTime.value = p.delayMs / 1000;
    var osc = ctx.createOscillator();
    osc.frequency.value = p.modRate;
    var oscGain = makeGainNode(ctx, p.detune / 40 * 0.0025);
    osc.connect(oscGain); oscGain.connect(delayN.delayTime);
    osc.start();
    shell.wetIn.connect(delayN); delayN.connect(shell.wet);
    var allNodes = shell.nodes.concat([delayN, osc, oscGain]);
    function nodeSet(key, v) {
      if (key === 'delayMs') delayN.delayTime.value = v / 1000;
      else if (key === 'modRate') osc.frequency.value = v;
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'doubler',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_doubler.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 自動濾波：包絡 + LFO 混合掃頻低通，附共振 ---- */
var FX_autofilter = {
  type: 'autofilter',
  name: '自動濾波',
  category: '濾波',
  description: '包絡 + LFO 混合掃頻低通，附共振',
  PARAMS: [
    {
      key: 'baseFreq',
      label: '基礎頻率',
      min: 60,
      max: 6000,
      default: 500,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'envAmount',
      label: '包絡量',
      min: 0,
      max: 1,
      default: 0.6,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'lfoRate',
      label: 'LFO 速率',
      min: 0.02,
      max: 12,
      default: 0.5,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'lfoAmount',
      label: 'LFO 量',
      min: 0,
      max: 1,
      default: 0.25,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'q',
      label: '共振 Q 值',
      min: 0.5,
      max: 14,
      default: 5,
      curve: 'log',
      unit: ''
    },
    {
      key: 'sensitivity',
      label: '包絡靈敏度',
      min: 0.2,
      max: 5,
      default: 1.8,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      baseFreq: 500,
      envAmount: 0.6,
      lfoRate: 0.5,
      lfoAmount: 0.25,
      q: 5,
      sensitivity: 1.8,
      mix: 1,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_autofilter.PARAMS, params);
    var lpL = makeBiquad('lowpass', 500, 5, 0, sr);
    var lpR = makeBiquad('lowpass', 500, 5, 0, sr);
    var env = makeEnvelopeFollower(6, 140, sr);
    var lfo = makeLfo(sr);
    var counter = 0;
    var currentFreq = 500;
    function applyParams() {
      lfo.setRate(p.lfoRate);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      counter++;
      if (counter % 16 === 0) {
        var e = clamp01(env.value() * p.sensitivity);
        var m = lfo.valueAt(0) * 0.5 + 0.5;
        var octaves = e * p.envAmount * 3.2 + (m - 0.5) * p.lfoAmount * 2.4;
        var target = clamp(p.baseFreq * Math.pow(2, octaves), 50, 16000);
        currentFreq += 0.4 * (target - currentFreq);
        lpL.set('lowpass', currentFreq, p.q, 0);
        lpR.set('lowpass', currentFreq, p.q, 0);
      }
      env.process(Math.max(Math.abs(l), Math.abs(r)));
      lfo.next();
      var yl = lpL.process(l);
      var yr = lpR.process(r);
      var ol = l * (1 - p.mix) + yl * p.mix;
      var or = r * (1 - p.mix) + yr * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      lpL.reset(); lpR.reset(); env.reset(); lfo.reset(); currentFreq = p.baseFreq;
    }
    return {
      type: 'autofilter',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_autofilter.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.baseFreq = p.baseFreq;
        copy.envAmount = p.envAmount;
        copy.lfoRate = p.lfoRate;
        copy.lfoAmount = p.lfoAmount;
        copy.q = p.q;
        copy.sensitivity = p.sensitivity;
        copy.mix = p.mix;
        return copy;
      },
      currentFrequency: function () { return currentFreq; },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_autofilter.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var lpN = makeBiquadNode(ctx, 'lowpass', p.baseFreq, p.q);
    var osc = ctx.createOscillator();
    osc.frequency.value = p.lfoRate;
    var oscGain = makeGainNode(ctx, p.lfoAmount * p.baseFreq * 1.4);
    osc.connect(oscGain); oscGain.connect(lpN.frequency);
    osc.start();
    shell.wetIn.connect(lpN); lpN.connect(shell.wet);
    var allNodes = shell.nodes.concat([lpN, osc, oscGain]);
    function nodeSet(key, v) {
      if (key === 'baseFreq') lpN.frequency.value = v;
      else if (key === 'q') lpN.Q.value = v;
      else if (key === 'lfoRate') osc.frequency.value = v;
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'autofilter',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_autofilter.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 三頻段壓縮：LR4 分頻三頻段各自壓縮後混合 ---- */
var FX_multiband = {
  type: 'multiband',
  name: '三頻段壓縮',
  category: '動態',
  description: 'LR4 分頻三頻段各自壓縮後混合',
  PARAMS: [
    {
      key: 'lowFreq',
      label: '低分頻點',
      min: 60,
      max: 600,
      default: 180,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'highFreq',
      label: '高分頻點',
      min: 1000,
      max: 9000,
      default: 3200,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'lowThreshold',
      label: '低頻門檻',
      min: -50,
      max: 0,
      default: -20,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'midThreshold',
      label: '中頻門檻',
      min: -50,
      max: 0,
      default: -18,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'highThreshold',
      label: '高頻門檻',
      min: -50,
      max: 0,
      default: -22,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'ratio',
      label: '壓縮比率',
      min: 1,
      max: 12,
      default: 3,
      curve: 'log',
      unit: ':1'
    },
    {
      key: 'attack',
      label: '起音時間',
      min: 0.5,
      max: 200,
      default: 12,
      curve: 'log',
      unit: 'ms'
    },
    {
      key: 'release',
      label: '釋放時間',
      min: 20,
      max: 1500,
      default: 180,
      curve: 'log',
      unit: 'ms'
    },
    {
      key: 'lowGain',
      label: '低頻增益',
      min: -12,
      max: 12,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'midGain',
      label: '中頻增益',
      min: -12,
      max: 12,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'highGain',
      label: '高頻增益',
      min: -12,
      max: 12,
      default: 0,
      curve: 'linear',
      unit: 'dB'
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 1,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      lowFreq: 180,
      highFreq: 3200,
      lowThreshold: -20,
      midThreshold: -18,
      highThreshold: -22,
      ratio: 3,
      attack: 12,
      release: 180,
      lowGain: 0,
      midGain: 0,
      highGain: 0,
      mix: 1,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_multiband.PARAMS, params);
    var crossLow = makeCrossover(180, sr);
    var crossHigh = makeCrossover(3200, sr);
    var envs = [makeEnvelopeFollower(12, 180, sr),
                makeEnvelopeFollower(12, 180, sr),
                makeEnvelopeFollower(12, 180, sr)];
    var gainStates = [0, 0, 0];
    function bandGain(index, level, threshold) {
      var levelDb = linToDb(level + 1e-12);
      var over = levelDb - threshold;
      var target = over > 0 ? over * (1 / p.ratio - 1) : 0;
      var coeff = target < gainStates[index]
        ? attackCoeff(p.attack, sr) : releaseCoeff(p.release, sr);
      gainStates[index] += coeff * (target - gainStates[index]);
      return dbToLin(gainStates[index]);
    }
    function applyParams() {
      crossLow.setFreq(p.lowFreq);
      crossHigh.setFreq(p.highFreq);
      envs.forEach(function (e) { e.setAttack(p.attack); e.setRelease(p.release); });
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var a = crossLow.process(l, r);
      var b = crossHigh.process(a.highL, a.highR);
      var lowL = a.lowL, lowR = a.lowR;
      var midL = b.lowL, midR = b.lowR;
      var highL = b.highL, highR = b.highR;
      var gLow = bandGain(0, envs[0].process(Math.max(Math.abs(lowL), Math.abs(lowR))), p.lowThreshold) * dbToLin(p.lowGain);
      var gMid = bandGain(1, envs[1].process(Math.max(Math.abs(midL), Math.abs(midR))), p.midThreshold) * dbToLin(p.midGain);
      var gHigh = bandGain(2, envs[2].process(Math.max(Math.abs(highL), Math.abs(highR))), p.highThreshold) * dbToLin(p.highGain);
      var yl = lowL * gLow + midL * gMid + highL * gHigh;
      var yr = lowR * gLow + midR * gMid + highR * gHigh;
      var ol = l * (1 - p.mix) + yl * p.mix;
      var or = r * (1 - p.mix) + yr * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      crossLow.reset(); crossHigh.reset();
      envs.forEach(function (e) { e.reset(); });
      gainStates = [0, 0, 0];
    }
    return {
      type: 'multiband',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_multiband.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.lowFreq = p.lowFreq;
        copy.highFreq = p.highFreq;
        copy.lowThreshold = p.lowThreshold;
        copy.midThreshold = p.midThreshold;
        copy.highThreshold = p.highThreshold;
        copy.ratio = p.ratio;
        copy.attack = p.attack;
        copy.release = p.release;
        copy.lowGain = p.lowGain;
        copy.midGain = p.midGain;
        copy.highGain = p.highGain;
        copy.mix = p.mix;
        return copy;
      },
      gainReductionDb: function () { return gainStates.slice(); },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_multiband.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = p.midThreshold;
    comp.ratio.value = p.ratio;
    comp.attack.value = p.attack / 1000;
    comp.release.value = p.release / 1000;
    shell.wetIn.connect(comp); comp.connect(shell.wet);
    var allNodes = shell.nodes.concat([comp]);
    function nodeSet(key, v) {
      if (key === 'midThreshold') comp.threshold.value = v;
      else if (key === 'ratio') comp.ratio.value = v;
      else if (key === 'attack') comp.attack.value = v / 1000;
      else if (key === 'release') comp.release.value = v / 1000;
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'multiband',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_multiband.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
/* ---- 凍結殘響：高迴授全通網路凍結尾音（簡化版） ---- */
var FX_freeze = {
  type: 'freeze',
  name: '凍結殘響',
  category: '空間',
  description: '高迴授全通網路凍結尾音（簡化版）',
  PARAMS: [
    {
      key: 'freeze',
      label: '凍結開關',
      min: 0,
      max: 1,
      default: 0,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'decay',
      label: '衰減',
      min: 0,
      max: 1,
      default: 0.82,
      curve: 'linear',
      unit: ''
    },
    {
      key: 'tone',
      label: '音色',
      min: 500,
      max: 16000,
      default: 7000,
      curve: 'log',
      unit: 'Hz'
    },
    {
      key: 'mix',
      label: '混合',
      min: 0,
      max: 1,
      default: 0.5,
      curve: 'linear',
      unit: ''
    },
  ],
  defaultParams: function () {
    return {
      freeze: 0,
      decay: 0.82,
      tone: 7000,
      mix: 0.5,
    };
  },
  createDSP: function (params, sampleRate) {
    var sr = sampleRate || 48000;
    var p = mergeParams(FX_freeze.PARAMS, params);
    var verb = makeFreeverb(sr);
    verb.setRoomSize(0.92);
    var lpL = makeBiquad('lowpass', 7000, 0.707, 0, sr);
    var lpR = makeBiquad('lowpass', 7000, 0.707, 0, sr);
    var heldL = 0, heldR = 0;
    function applyParams() {
      verb.setRoomSize(0.55 + p.decay * 0.43);
      verb.setDamp(1 - p.decay * 0.7);
      lpL.set('lowpass', p.tone, 0.707, 0);
      lpR.set('lowpass', p.tone, 0.707, 0);
    }
    applyParams();
    function process(inputL, inputR) {
      var l = sanitizeSample(inputL);
      var r = sanitizeSample(inputR);
      var inputL = p.freeze > 0.5 ? heldL * 0.35 : l;
      var inputR = p.freeze > 0.5 ? heldR * 0.35 : r;
      var wet = verb.process(inputL, inputR);
      var wl = lpL.process(wet[0]) * 2.0;
      var wr = lpR.process(wet[1]) * 2.0;
      heldL = wl; heldR = wr;
      var ol = l * (1 - p.mix) + wl * p.mix;
      var or = r * (1 - p.mix) + wr * p.mix;
      return [sanitizeSample(ol), sanitizeSample(or)];
    }
    function reset() {
      verb.reset(); lpL.reset(); lpR.reset(); heldL = 0; heldR = 0;
    }
    return {
      type: 'freeze',
      process: process,
      reset: reset,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_freeze.PARAMS, key, value);
        applyParams();
      },
      getParam: function (key) { return p[key]; },
      getParams: function () {
        var copy = {};
        copy.freeze = p.freeze;
        copy.decay = p.decay;
        copy.tone = p.tone;
        copy.mix = p.mix;
        return copy;
      },
      processBlock: function (inL, inR, outL, outR) {
        var n = Math.min(inL.length, inR.length);
        for (var i = 0; i < n; i++) {
          var o = process(inL[i], inR[i]);
          outL[i] = o[0]; outR[i] = o[1];
        }
        return n;
      }
    };
  },
  createNode: function (ctx, params) {
    if (!hasWebAudio(ctx)) return null;
    var p = mergeParams(FX_freeze.PARAMS, params);
    var shell = makeWetDryShell(ctx, p.mix);
    var input = shell.input, output = shell.output;
    var conv = ctx.createConvolver();
    var ir = generateImpulseResponse({
      sampleRate: ctx.sampleRate, decaySec: 6, damping: 0.3, stereo: true
    });
    var buffer = ctx.createBuffer(2, ir.length, ctx.sampleRate);
    buffer.copyToChannel(ir.left, 0);
    buffer.copyToChannel(ir.right, 1);
    conv.buffer = buffer;
    var lpN = makeBiquadNode(ctx, 'lowpass', p.tone, 0.707);
    shell.wetIn.connect(conv); conv.connect(lpN); lpN.connect(shell.wet);
    var allNodes = shell.nodes.concat([conv, lpN]);
    function nodeSet(key, v) {
      if (key === 'tone') lpN.frequency.value = v;
      else if (key === 'mix') shell.setMix(v);
    }
    return {
      type: 'freeze',
      input: input,
      output: output,
      setParam: function (key, value) {
        p[key] = clampParamValue(FX_freeze.PARAMS, key, value);
        nodeSet(key, p[key]);
      },
      getParam: function (key) { return p[key]; },
      dispose: function () { disconnectAll(allNodes); }
    };
  }
};
var EFFECT_LIST = [FX_eq3, FX_peq, FX_geq10, FX_compressor, FX_limiter, FX_gate, FX_expander, FX_deesser, FX_reverb, FX_delay, FX_chorus, FX_flanger, FX_phaser, FX_tremolo, FX_autopan, FX_distortion, FX_bitcrusher, FX_widener, FX_pitchshift, FX_wah, FX_rotary, FX_vinyl, FX_tape, FX_ringmod, FX_vocoder, FX_transient, FX_doubler, FX_autofilter, FX_multiband, FX_freeze];

/* ================= 效果註冊表 ================= */
var EFFECTS = {};
EFFECT_LIST.forEach(function (fx) { EFFECTS[fx.type] = fx; });
function listEffects() {
  return EFFECT_LIST.map(function (fx) {
    return {
      type: fx.type, name: fx.name,
      category: fx.category, description: fx.description,
      paramCount: fx.PARAMS.length
    };
  });
}
function listCategories() {
  var seen = {};
  var out = [];
  EFFECT_LIST.forEach(function (fx) {
    if (!seen[fx.category]) { seen[fx.category] = true; out.push(fx.category); }
  });
  return out;
}
function effectsByCategory(category) {
  return EFFECT_LIST.filter(function (fx) { return fx.category === category; });
}
function getEffect(type) { return EFFECTS[type] || null; }
function hasEffect(type) { return Object.prototype.hasOwnProperty.call(EFFECTS, type); }
function createEffectInstance(type, params) {
  var fx = getEffect(type);
  if (!fx) return null;
  return {
    type: type,
    name: fx.name,
    params: mergeParams(fx.PARAMS, params),
    bypass: false
  };
}
function validateEffectInstance(inst) {
  var errors = [];
  if (!inst || typeof inst !== 'object') return ['效果實例不是物件'];
  var fx = getEffect(inst.type);
  if (!fx) { errors.push('未知效果類型：' + inst.type); return errors; }
  var params = inst.params || {};
  Object.keys(params).forEach(function (key) {
    var known = fx.PARAMS.some(function (s) { return s.key === key; });
    if (!known) errors.push(fx.name + ' 未知參數：' + key);
    else if (!isFiniteNum(params[key])) {
      errors.push(fx.name + ' 參數 ' + key + ' 不是有限數字');
    }
  });
  return errors;
}
function serializeEffectInstance(inst) {
  var fx = getEffect(inst.type);
  return {
    type: inst.type,
    bypass: !!inst.bypass,
    params: fx ? mergeParams(fx.PARAMS, inst.params) : {}
  };
}
function deserializeEffectInstance(data) {
  if (!data || !hasEffect(data.type)) return null;
  var inst = createEffectInstance(data.type, data.params);
  inst.bypass = !!data.bypass;
  return inst;
}

/* ================= 效果鏈（DSP） ================= */
// effectsArray: [{type, params, bypass}]
function createChain(effectsArray, sampleRate) {
  var sr = sampleRate || 48000;
  var units = (effectsArray || []).map(function (inst) {
    var fx = getEffect(inst.type);
    return {
      type: inst.type,
      bypass: !!inst.bypass,
      dsp: fx ? fx.createDSP(inst.params, sr) : null
    };
  }).filter(function (u) { return u.dsp !== null; });
  return {
    units: units,
    process: function (l, r) {
      var x = [l, r];
      for (var i = 0; i < units.length; i++) {
        if (!units[i].bypass) x = units[i].dsp.process(x[0], x[1]);
      }
      return x;
    },
    processBlock: function (inL, inR, outL, outR) {
      var n = Math.min(inL.length, inR.length);
      for (var i = 0; i < n; i++) {
        var o = this.process(inL[i], inR[i]);
        outL[i] = o[0]; outR[i] = o[1];
      }
      return n;
    },
    setBypass: function (index, bypass) {
      if (units[index]) units[index].bypass = !!bypass;
    },
    setParam: function (index, key, value) {
      if (units[index]) units[index].dsp.setParam(key, value);
    },
    add: function (inst) {
      var fx = getEffect(inst.type);
      if (!fx) return false;
      units.push({
        type: inst.type, bypass: !!inst.bypass,
        dsp: fx.createDSP(inst.params, sr)
      });
      return true;
    },
    remove: function (index) {
      if (index < 0 || index >= units.length) return false;
      units.splice(index, 1);
      return true;
    },
    move: function (from, to) {
      if (from < 0 || from >= units.length) return false;
      if (to < 0 || to >= units.length) return false;
      var item = units.splice(from, 1)[0];
      units.splice(to, 0, item);
      return true;
    },
    reset: function () {
      units.forEach(function (u) { u.dsp.reset(); });
    },
    latencySamples: function () {
      var total = 0;
      units.forEach(function (u) {
        if (u.bypass) return;
        if (u.type === 'limiter') {
          total += msToSamples(u.dsp.getParam('lookahead'), sr);
        }
        if (u.type === 'reverb') {
          total += msToSamples(u.dsp.getParam('predelay'), sr);
        }
      });
      return total;
    },
    serialize: function () {
      return units.map(function (u) {
        return {
          type: u.type, bypass: u.bypass,
          params: u.dsp.getParams()
        };
      });
    }
  };
}

/* ================= 效果鏈（WebAudio） ================= */
function createNodeChain(ctx, effectsArray) {
  if (!hasWebAudio(ctx)) return null;
  var input = makeGainNode(ctx, 1);
  var output = makeGainNode(ctx, 1);
  var units = [];
  var prev = input;
  (effectsArray || []).forEach(function (inst) {
    var fx = getEffect(inst.type);
    if (!fx) return;
    var node = fx.createNode(ctx, inst.params);
    if (!node) return;
    var bypassGain = makeGainNode(ctx, inst.bypass ? 0 : 1);
    var dryGain = makeGainNode(ctx, inst.bypass ? 1 : 0);
    var merge = makeGainNode(ctx, 1);
    prev.connect(node.input);
    node.output.connect(bypassGain);
    bypassGain.connect(merge);
    prev.connect(dryGain);
    dryGain.connect(merge);
    units.push({
      type: inst.type, node: node,
      bypassGain: bypassGain, dryGain: dryGain, merge: merge,
      bypass: !!inst.bypass
    });
    prev = merge;
  });
  prev.connect(output);
  return {
    input: input,
    output: output,
    units: units,
    setBypass: function (index, bypass) {
      var u = units[index];
      if (!u) return;
      u.bypass = !!bypass;
      u.bypassGain.gain.value = bypass ? 0 : 1;
      u.dryGain.gain.value = bypass ? 1 : 0;
    },
    setParam: function (index, key, value) {
      if (units[index]) units[index].node.setParam(key, value);
    },
    dispose: function () {
      units.forEach(function (u) {
        u.node.dispose();
        disconnectAll([u.bypassGain, u.dryGain, u.merge]);
      });
      disconnectAll([input, output]);
    }
  };
}

/* ================= 預設 ================= */
var PRESETS = {
  vocalChain: {
    name: '人聲鏈',
    effects: [
      { type: 'peq', params: { hpFreq: 80, b1Freq: 250, b1Gain: -2, b2Freq: 5000, b2Gain: 2 } },
      { type: 'deesser', params: { freq: 6800, threshold: -26, amount: 7 } },
      { type: 'compressor', params: { threshold: -18, ratio: 3.5, attack: 8, release: 160, makeup: 4 } },
      { type: 'delay', params: { timeMs: 340, feedback: 0.32, mode: 2, mix: 0.16 } },
      { type: 'reverb', params: { roomSize: 0.5, decay: 2.1, mix: 0.22 } }
    ]
  },
  drumBus: {
    name: '鼓組匯流排',
    effects: [
      { type: 'transient', params: { attack: 0.55, sustain: -0.2 } },
      { type: 'compressor', params: { threshold: -14, ratio: 4, attack: 18, release: 140, makeup: 3, mix: 0.75 } },
      { type: 'eq3', params: { lowGain: 2, midGain: -1.5, highGain: 2.5 } },
      { type: 'limiter', params: { ceiling: -0.5, threshold: -4 } }
    ]
  },
  guitarAmp: {
    name: '吉他音箱',
    effects: [
      { type: 'distortion', params: { drive: 26, type: 2, tone: 5200, bass: 2, level: -8 } },
      { type: 'chorus', params: { rate: 0.5, depth: 0.35, mix: 0.28 } },
      { type: 'delay', params: { timeMs: 420, feedback: 0.36, mode: 2, mix: 0.24 } },
      { type: 'reverb', params: { roomSize: 0.42, decay: 1.7, mix: 0.2 } }
    ]
  },
  lofi: {
    name: 'Lo-Fi 質感',
    effects: [
      { type: 'vinyl', params: { crackle: 0.5, hiss: 0.3, wow: 0.45, highCut: 6200 } },
      { type: 'tape', params: { drive: 10, wow: 0.3, flutter: 0.25, hiss: 0.18 } },
      { type: 'bitcrusher', params: { bits: 10, downsample: 3, mix: 0.45 } },
      { type: 'eq3', params: { lowGain: 1.5, highGain: -3 } }
    ]
  },
  masterChain: {
    name: '母帶鏈',
    effects: [
      { type: 'peq', params: { hpFreq: 25, b1Freq: 120, b1Gain: 0.8, b2Freq: 9000, b2Gain: 1.2, lpFreq: 19500 } },
      { type: 'multiband', params: { ratio: 2.2, lowThreshold: -20, midThreshold: -18, highThreshold: -22 } },
      { type: 'widener', params: { width: 1.12, monoBass: 0.9 } },
      { type: 'limiter', params: { ceiling: -0.3, threshold: -2.5, lookahead: 2 } }
    ]
  },
  synthSpace: {
    name: '合成器空間',
    effects: [
      { type: 'phaser', params: { rate: 0.22, depth: 0.75, stages: 8, mix: 0.4 } },
      { type: 'delay', params: { sync: 1, bpm: 122, division: 6, feedback: 0.48, mode: 2, mix: 0.34 } },
      { type: 'reverb', params: { roomSize: 0.78, decay: 4.2, damping: 0.35, mix: 0.38 } }
    ]
  }
};
function listPresets() {
  return Object.keys(PRESETS).map(function (key) {
    return { id: key, name: PRESETS[key].name, count: PRESETS[key].effects.length };
  });
}
function getPreset(id) {
  var preset = PRESETS[id];
  if (!preset) return null;
  return preset.effects.map(function (inst) {
    return deserializeEffectInstance(inst);
  }).filter(Boolean);
}

/* ================= 離線渲染輔助 ================= */
function renderEffectOffline(inst, inL, inR, sampleRate) {
  var fx = getEffect(inst.type);
  var outL = new Float32Array(inL.length);
  var outR = new Float32Array(inR.length);
  if (!fx || inst.bypass) {
    outL.set(inL); outR.set(inR);
    return { left: outL, right: outR };
  }
  var dsp = fx.createDSP(inst.params, sampleRate || 48000);
  dsp.processBlock(inL, inR, outL, outR);
  return { left: outL, right: outR };
}
function renderChainOffline(effectsArray, inL, inR, sampleRate, tailSec) {
  var sr = sampleRate || 48000;
  var tail = Math.floor((tailSec || 0) * sr);
  var total = inL.length + tail;
  var chain = createChain(effectsArray, sr);
  var outL = new Float32Array(total);
  var outR = new Float32Array(total);
  for (var i = 0; i < total; i++) {
    var l = i < inL.length ? inL[i] : 0;
    var r = i < inR.length ? inR[i] : 0;
    var o = chain.process(l, r);
    outL[i] = o[0]; outR[i] = o[1];
  }
  return { left: outL, right: outR, latencySamples: chain.latencySamples() };
}
function measurePeak(left, right) {
  var peak = 0;
  for (var i = 0; i < left.length; i++) {
    var a = Math.max(Math.abs(left[i]), Math.abs(right[i]));
    if (a > peak) peak = a;
  }
  return peak;
}
function measureRms(left, right) {
  var sum = 0;
  var n = Math.min(left.length, right.length);
  for (var i = 0; i < n; i++) sum += left[i] * left[i] + right[i] * right[i];
  return n > 0 ? Math.sqrt(sum / (2 * n)) : 0;
}

/* ================= 匯出 ================= */
KOS.daw.EFFECTS = EFFECTS;
KOS.daw.effects = {
  EFFECTS: EFFECTS,
  list: listEffects,
  listCategories: listCategories,
  byCategory: effectsByCategory,
  get: getEffect,
  has: hasEffect,
  createInstance: createEffectInstance,
  validateInstance: validateEffectInstance,
  serializeInstance: serializeEffectInstance,
  deserializeInstance: deserializeEffectInstance,
  createChain: createChain,
  createNodeChain: createNodeChain,
  presets: PRESETS,
  listPresets: listPresets,
  getPreset: getPreset,
  renderOffline: renderEffectOffline,
  renderChainOffline: renderChainOffline,
  measurePeak: measurePeak,
  measureRms: measureRms,
  // DSP 工具
  dsp: {
    clamp: clamp, clamp01: clamp01, lerp: lerp,
    dbToLin: dbToLin, linToDb: linToDb,
    midiToFreq: midiToFreq, freqToMidi: freqToMidi,
    centsToRatio: centsToRatio, semitonesToRatio: semitonesToRatio,
    msToSamples: msToSamples, samplesToMs: samplesToMs,
    divisionMs: divisionMs, DIVISIONS: DIVISIONS,
    onePoleCoeff: onePoleCoeff, timeCoeff: timeCoeff,
    mulberry32: mulberry32, makeNoiseGen: makeNoiseGen,
    hardClip: hardClip, softClipTanh: softClipTanh,
    softClipCubic: softClipCubic, foldback: foldback,
    tubeCurve: tubeCurve, fuzzCurve: fuzzCurve, quantize: quantize,
    makeWaveShaperCurve: makeWaveShaperCurve,
    biquadCoeffs: biquadCoeffs, makeBiquad: makeBiquad,
    makeStereoBiquad: makeStereoBiquad, makeCrossover: makeCrossover,
    biquadMagnitude: biquadMagnitude, biquadPhase: biquadPhase,
    makeOnePoleLowpass: makeOnePoleLowpass,
    makeOnePoleHighpass: makeOnePoleHighpass,
    makeDcBlocker: makeDcBlocker,
    makeEnvelopeFollower: makeEnvelopeFollower,
    makeRmsDetector: makeRmsDetector,
    makePeakHold: makePeakHold,
    makeSmoother: makeSmoother,
    makeDelayLine: makeDelayLine,
    makeStereoDelayLine: makeStereoDelayLine,
    makeCombFilter: makeCombFilter,
    makeAllpassFilter: makeAllpassFilter,
    makeFreeverb: makeFreeverb,
    makeLfo: makeLfo, lfoShapeValue: lfoShapeValue, LFO_SHAPES: LFO_SHAPES,
    fft: fft, fftForward: fftForward, fftInverse: fftInverse,
    magnitudeSpectrum: magnitudeSpectrum, spectrumDb: spectrumDb,
    convolveFFT: convolveFFT,
    makeWindow: makeWindow,
    generateImpulseResponse: generateImpulseResponse,
    mergeParams: mergeParams,
    paramToNormalized: paramToNormalized,
    normalizedToParam: normalizedToParam,
    formatParamValue: formatParamValue
  }
};
})();
