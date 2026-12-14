// WhiskyBoss Studio — 混音器模型、DSP 混音與 WebAudio 圖形建構（零相依）
// 軌道模型：{id,name,volume(0-1.5),pan,mute,solo,sends:{busId:amt},effects:[{type,params,bypass}]}
// 匯流排：[{id,name,volume,pan,effects}]；主輸出：{volume,pan,effects}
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
function isFiniteNum(v) { return typeof v === 'number' && isFinite(v); }
function sanitizeSample(v) {
  if (!isFinite(v)) return 0;
  return clamp(v, -4, 4);
}
var MIN_DB = -60;
var MAX_VOLUME = 1.5; // 軌道音量上限（約 +3.5 dB）

// 音量（線性 0–1.5）<-> dB
function volumeToDb(volume) {
  if (volume <= 0) return MIN_DB;
  return Math.max(MIN_DB, linToDb(volume));
}
function dbToVolume(db) {
  if (db <= MIN_DB) return 0;
  return clamp(dbToLin(db), 0, MAX_VOLUME);
}
function formatDb(db, digits) {
  if (!isFinite(db) || db <= MIN_DB) return '-∞ dB';
  var d = digits === undefined ? 1 : digits;
  return (db > 0 ? '+' : '') + db.toFixed(d) + ' dB';
}
function formatVolumeDb(volume) { return formatDb(volumeToDb(volume)); }

// 推桿行程曲線：位置 0–1 對應 -60..+6 dB（下段細、0dB 附近細）
function faderPositionToDb(pos) {
  var p = clamp01(pos);
  if (p <= 0) return MIN_DB;
  // 分段：0–0.75 對應 -60..0，0.75–1 對應 0..+6
  if (p < 0.75) {
    var t = p / 0.75;
    return MIN_DB + (0 - MIN_DB) * Math.pow(t, 1.6);
  }
  return ((p - 0.75) / 0.25) * 6;
}
function dbToFaderPosition(db) {
  if (db <= MIN_DB) return 0;
  if (db >= 6) return 1;
  if (db < 0) {
    var t = Math.pow((db - MIN_DB) / (0 - MIN_DB), 1 / 1.6);
    return t * 0.75;
  }
  return 0.75 + (db / 6) * 0.25;
}
function faderPositionToVolume(pos) {
  var db = faderPositionToDb(pos);
  return db <= MIN_DB ? 0 : dbToLin(db);
}
function volumeToFaderPosition(volume) {
  return dbToFaderPosition(volumeToDb(volume));
}

/* ================= 聲像定律 ================= */
var PAN_LAWS = {
  constantPower: {
    name: '等功率（-3dB 中心）',
    gains: function (pan) {
      var angle = (clamp(pan, -1, 1) + 1) * Math.PI / 4;
      return { left: Math.cos(angle), right: Math.sin(angle) };
    }
  },
  linear: {
    name: '線性（-6dB 中心）',
    gains: function (pan) {
      var p = clamp(pan, -1, 1);
      return {
        left: p <= 0 ? 1 : 1 - p,
        right: p >= 0 ? 1 : 1 + p
      };
    }
  },
  minus45: {
    name: '-4.5dB 中心',
    gains: function (pan) {
      var p = clamp(pan, -1, 1);
      var angle = (p + 1) * Math.PI / 4;
      var cp = { left: Math.cos(angle), right: Math.sin(angle) };
      var lin = PAN_LAWS.linear.gains(p);
      return {
        left: Math.sqrt(cp.left * lin.left) * 1.09,
        right: Math.sqrt(cp.right * lin.right) * 1.09
      };
    }
  },
  balanced: {
    name: '平衡（立體聲平衡）',
    gains: function (pan) {
      var p = clamp(pan, -1, 1);
      return {
        left: p > 0 ? 1 - p : 1,
        right: p < 0 ? 1 + p : 1
      };
    }
  }
};
function panGains(pan, law) {
  var fn = (PAN_LAWS[law] || PAN_LAWS.constantPower).gains;
  return fn(pan);
}
function panToLabel(pan) {
  var p = clamp(pan, -1, 1);
  if (Math.abs(p) < 0.02) return 'C';
  var side = p < 0 ? 'L' : 'R';
  return side + Math.round(Math.abs(p) * 100);
}
function applyPan(left, right, pan, law) {
  var g = panGains(pan, law);
  // 等功率定律中心為 0.707，乘 √2 使中心不衰減（混音慣例）
  var comp = (law === 'linear' || law === 'balanced') ? 1 : Math.SQRT2;
  return [left * g.left * comp, right * g.right * comp];
}

/* ================= 軌道 / 匯流排 / 主輸出模型 ================= */
var idCounter = 1;
function nextId(prefix) {
  return prefix + '-' + (idCounter++);
}
function createTrack(opts) {
  opts = opts || {};
  return {
    id: opts.id || nextId('track'),
    name: opts.name || '未命名軌道',
    volume: clamp(isFiniteNum(opts.volume) ? opts.volume : 0.8, 0, MAX_VOLUME),
    pan: clamp(isFiniteNum(opts.pan) ? opts.pan : 0, -1, 1),
    mute: !!opts.mute,
    solo: !!opts.solo,
    soloSafe: !!opts.soloSafe,
    phaseInvert: !!opts.phaseInvert,
    inputTrimDb: clamp(isFiniteNum(opts.inputTrimDb) ? opts.inputTrimDb : 0, -24, 24),
    panLaw: opts.panLaw || 'constantPower',
    sends: Object.assign({}, opts.sends || {}),
    sendModes: Object.assign({}, opts.sendModes || {}), // busId -> 'pre'|'post'
    effects: (opts.effects || []).map(cloneEffectInstance),
    groupId: opts.groupId || null,
    vcaId: opts.vcaId || null,
    outputBusId: opts.outputBusId || null, // null = 直接到主輸出
    color: opts.color || '#4da3ff',
    armed: !!opts.armed,
    monitor: !!opts.monitor
  };
}
function createBus(opts) {
  opts = opts || {};
  return {
    id: opts.id || nextId('bus'),
    name: opts.name || '未命名匯流排',
    volume: clamp(isFiniteNum(opts.volume) ? opts.volume : 0.85, 0, MAX_VOLUME),
    pan: clamp(isFiniteNum(opts.pan) ? opts.pan : 0, -1, 1),
    mute: !!opts.mute,
    solo: !!opts.solo,
    phaseInvert: !!opts.phaseInvert,
    inputTrimDb: clamp(isFiniteNum(opts.inputTrimDb) ? opts.inputTrimDb : 0, -24, 24),
    panLaw: opts.panLaw || 'constantPower',
    effects: (opts.effects || []).map(cloneEffectInstance),
    outputBusId: opts.outputBusId || null,
    sends: Object.assign({}, opts.sends || {}),
    sendModes: Object.assign({}, opts.sendModes || {}),
    color: opts.color || '#ffb84d'
  };
}
function createMaster(opts) {
  opts = opts || {};
  return {
    volume: clamp(isFiniteNum(opts.volume) ? opts.volume : 0.9, 0, MAX_VOLUME),
    pan: clamp(isFiniteNum(opts.pan) ? opts.pan : 0, -1, 1),
    mute: !!opts.mute,
    phaseInvert: !!opts.phaseInvert,
    panLaw: opts.panLaw || 'constantPower',
    effects: (opts.effects || []).map(cloneEffectInstance)
  };
}
function cloneEffectInstance(inst) {
  return {
    type: inst.type,
    bypass: !!inst.bypass,
    params: Object.assign({}, inst.params || {})
  };
}
function cloneTrack(track) {
  var copy = createTrack(track);
  copy.id = track.id;
  return copy;
}
function cloneBus(bus) {
  var copy = createBus(bus);
  copy.id = bus.id;
  return copy;
}
function createProject(opts) {
  opts = opts || {};
  return {
    name: opts.name || '未命名專案',
    sampleRate: opts.sampleRate || 48000,
    bpm: opts.bpm || 120,
    tracks: (opts.tracks || []).map(function (t) {
      var c = cloneTrack(t); return c;
    }),
    buses: (opts.buses || []).map(function (b) {
      var c = cloneBus(b); return c;
    }),
    master: createMaster(opts.master),
    groups: (opts.groups || []).map(function (g) {
      return {
        id: g.id || nextId('group'),
        name: g.name || '群組',
        volume: clamp(isFiniteNum(g.volume) ? g.volume : 1, 0, MAX_VOLUME),
        mute: !!g.mute,
        solo: !!g.solo,
        memberIds: (g.memberIds || []).slice()
      };
    }),
    vcas: (opts.vcas || []).map(function (v) {
      return {
        id: v.id || nextId('vca'),
        name: v.name || 'VCA',
        volume: clamp(isFiniteNum(v.volume) ? v.volume : 1, 0, MAX_VOLUME),
        memberIds: (v.memberIds || []).slice()
      };
    }),
    muteGroups: (opts.muteGroups || []).map(function (m) {
      return {
        id: m.id || nextId('mutegroup'),
        name: m.name || '靜音群組',
        memberIds: (m.memberIds || []).slice(),
        active: !!m.active
      };
    }),
    scenes: (opts.scenes || []).map(function (s) {
      return {
        id: s.id || nextId('scene'),
        name: s.name || '場景',
        snapshot: s.snapshot || null
      };
    })
  };
}
function findTrack(project, trackId) {
  for (var i = 0; i < project.tracks.length; i++) {
    if (project.tracks[i].id === trackId) return project.tracks[i];
  }
  return null;
}
function findBus(project, busId) {
  for (var i = 0; i < project.buses.length; i++) {
    if (project.buses[i].id === busId) return project.buses[i];
  }
  return null;
}
function findGroup(project, groupId) {
  var groups = project.groups || [];
  for (var i = 0; i < groups.length; i++) {
    if (groups[i].id === groupId) return groups[i];
  }
  return null;
}
function findVca(project, vcaId) {
  var vcas = project.vcas || [];
  for (var i = 0; i < vcas.length; i++) {
    if (vcas[i].id === vcaId) return vcas[i];
  }
  return null;
}
function addTrack(project, opts) {
  var track = createTrack(opts);
  project.tracks.push(track);
  return track;
}
function removeTrack(project, trackId) {
  var idx = project.tracks.findIndex(function (t) { return t.id === trackId; });
  if (idx < 0) return false;
  project.tracks.splice(idx, 1);
  (project.groups || []).forEach(function (g) {
    g.memberIds = g.memberIds.filter(function (id) { return id !== trackId; });
  });
  (project.vcas || []).forEach(function (v) {
    v.memberIds = v.memberIds.filter(function (id) { return id !== trackId; });
  });
  return true;
}
function duplicateTrack(project, trackId) {
  var src = findTrack(project, trackId);
  if (!src) return null;
  var copy = cloneTrack(src);
  copy.id = nextId('track');
  copy.name = src.name + ' 複本';
  var idx = project.tracks.indexOf(src);
  project.tracks.splice(idx + 1, 0, copy);
  return copy;
}
function addBus(project, opts) {
  var bus = createBus(opts);
  project.buses.push(bus);
  return bus;
}
function removeBus(project, busId) {
  var idx = project.buses.findIndex(function (b) { return b.id === busId; });
  if (idx < 0) return false;
  project.buses.splice(idx, 1);
  project.tracks.forEach(function (t) {
    delete t.sends[busId];
    delete t.sendModes[busId];
    if (t.outputBusId === busId) t.outputBusId = null;
  });
  project.buses.forEach(function (b) {
    delete b.sends[busId];
    if (b.outputBusId === busId) b.outputBusId = null;
  });
  return true;
}

/* ================= 通道條操作 ================= */
function setTrackVolume(track, volume) {
  track.volume = clamp(volume, 0, MAX_VOLUME);
  return track.volume;
}
function setTrackVolumeDb(track, db) {
  track.volume = dbToVolume(db);
  return track.volume;
}
function nudgeTrackVolumeDb(track, deltaDb) {
  return setTrackVolumeDb(track, volumeToDb(track.volume) + deltaDb);
}
function setTrackPan(track, pan) {
  track.pan = clamp(pan, -1, 1);
  return track.pan;
}
function setInputTrim(track, db) {
  track.inputTrimDb = clamp(db, -24, 24);
  return track.inputTrimDb;
}
function setSend(track, busId, amount, mode) {
  track.sends[busId] = clamp(amount, 0, 1.5);
  if (mode) track.sendModes[busId] = mode === 'pre' ? 'pre' : 'post';
  return track.sends[busId];
}
function getSend(track, busId) {
  return track.sends[busId] || 0;
}
function getSendMode(track, busId) {
  return track.sendModes[busId] === 'pre' ? 'pre' : 'post';
}
function clearSend(track, busId) {
  delete track.sends[busId];
  delete track.sendModes[busId];
}
function addEffectToStrip(strip, inst) {
  strip.effects.push(cloneEffectInstance(inst));
  return strip.effects.length - 1;
}
function removeEffectFromStrip(strip, index) {
  if (index < 0 || index >= strip.effects.length) return false;
  strip.effects.splice(index, 1);
  return true;
}
function moveEffectInStrip(strip, from, to) {
  if (from < 0 || from >= strip.effects.length) return false;
  if (to < 0 || to >= strip.effects.length) return false;
  var item = strip.effects.splice(from, 1)[0];
  strip.effects.splice(to, 0, item);
  return true;
}
function setEffectBypass(strip, index, bypass) {
  if (!strip.effects[index]) return false;
  strip.effects[index].bypass = !!bypass;
  return true;
}
function setEffectParam(strip, index, key, value) {
  if (!strip.effects[index]) return false;
  strip.effects[index].params[key] = value;
  return true;
}

/* ================= 靜音 / 獨奏邏輯 ================= */
// 任一軌道（或群組/匯流排）獨奏時，非獨奏且非 solo-safe 者靜音。
// solo-in-place：被獨奏軌道送往的匯流排與其 send 目標仍可聽見。
function anySolo(project) {
  if (project.tracks.some(function (t) { return t.solo; })) return true;
  if (project.buses.some(function (b) { return b.solo; })) return true;
  if ((project.groups || []).some(function (g) { return g.solo; })) return true;
  return false;
}
function trackInSoloGroup(project, track) {
  return (project.groups || []).some(function (g) {
    return g.solo && g.memberIds.indexOf(track.id) >= 0;
  });
}
function trackInMutedGroup(project, track) {
  return (project.groups || []).some(function (g) {
    return g.mute && g.memberIds.indexOf(track.id) >= 0;
  });
}
function trackInActiveMuteGroup(project, track) {
  return (project.muteGroups || []).some(function (m) {
    return m.active && m.memberIds.indexOf(track.id) >= 0;
  });
}
function isTrackAudible(project, track) {
  if (track.mute) return false;
  if (trackInMutedGroup(project, track)) return false;
  if (trackInActiveMuteGroup(project, track)) return false;
  if (!anySolo(project)) return true;
  if (track.solo) return true;
  if (track.soloSafe) return true;
  if (trackInSoloGroup(project, track)) return true;
  return false;
}
function isBusAudible(project, bus) {
  if (bus.mute) return false;
  if (!anySolo(project)) return true;
  if (bus.solo) return true;
  // solo-in-place：有獨奏軌道輸出或 send 到此匯流排時保持可聽
  var fedBySolo = project.tracks.some(function (t) {
    if (!isTrackAudible(project, t)) return false;
    if (t.outputBusId === bus.id) return true;
    return (t.sends[bus.id] || 0) > 0;
  });
  if (fedBySolo) return true;
  var fedByBus = project.buses.some(function (b) {
    return b.id !== bus.id && b.outputBusId === bus.id &&
           isBusAudible(project, b);
  });
  return fedByBus;
}
function audibleTrackIds(project) {
  return project.tracks
    .filter(function (t) { return isTrackAudible(project, t); })
    .map(function (t) { return t.id; });
}
function toggleSolo(project, trackId, exclusive) {
  var track = findTrack(project, trackId);
  if (!track) return false;
  if (exclusive && !track.solo) {
    project.tracks.forEach(function (t) { t.solo = false; });
    project.buses.forEach(function (b) { b.solo = false; });
  }
  track.solo = !track.solo;
  return track.solo;
}
function clearAllSolos(project) {
  project.tracks.forEach(function (t) { t.solo = false; });
  project.buses.forEach(function (b) { b.solo = false; });
  (project.groups || []).forEach(function (g) { g.solo = false; });
}
function clearAllMutes(project) {
  project.tracks.forEach(function (t) { t.mute = false; });
  project.buses.forEach(function (b) { b.mute = false; });
  (project.groups || []).forEach(function (g) { g.mute = false; });
}
function setMuteGroupActive(project, muteGroupId, active) {
  var mg = (project.muteGroups || []).find(function (m) {
    return m.id === muteGroupId;
  });
  if (!mg) return false;
  mg.active = !!active;
  return true;
}
// 有效增益：音量 × 群組 × VCA（靜音/獨奏另行判斷）
function effectiveTrackGain(project, track) {
  var gain = track.volume;
  var group = track.groupId ? findGroup(project, track.groupId) : null;
  if (group) gain *= group.volume;
  (project.groups || []).forEach(function (g) {
    if (g.id !== track.groupId && g.memberIds.indexOf(track.id) >= 0) {
      gain *= g.volume;
    }
  });
  var vca = track.vcaId ? findVca(project, track.vcaId) : null;
  if (vca) gain *= vca.volume;
  (project.vcas || []).forEach(function (v) {
    if (v.id !== track.vcaId && v.memberIds.indexOf(track.id) >= 0) {
      gain *= v.volume;
    }
  });
  return gain;
}
function effectiveTrackGainDb(project, track) {
  return volumeToDb(effectiveTrackGain(project, track));
}

/* ================= 量表數學 ================= */
function peakOf(samples) {
  var peak = 0;
  for (var i = 0; i < samples.length; i++) {
    var a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  return peak;
}
function peakDbOf(samples) { return linToDb(peakOf(samples) + 1e-12); }
function rmsOf(samples) {
  if (samples.length === 0) return 0;
  var sum = 0;
  for (var i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}
function rmsDbOf(samples) { return linToDb(rmsOf(samples) + 1e-12); }
function crestFactorDb(samples) {
  return peakDbOf(samples) - rmsDbOf(samples);
}
function dcOffsetOf(samples) {
  if (samples.length === 0) return 0;
  var sum = 0;
  for (var i = 0; i < samples.length; i++) sum += samples[i];
  return sum / samples.length;
}
function zeroCrossingRate(samples) {
  if (samples.length < 2) return 0;
  var crossings = 0;
  for (var i = 1; i < samples.length; i++) {
    if ((samples[i - 1] >= 0 && samples[i] < 0) ||
        (samples[i - 1] < 0 && samples[i] >= 0)) crossings++;
  }
  return crossings / (samples.length - 1);
}
// 真峰值近似（4 倍線性插值超取樣，示意）
function truePeakApprox(samples) {
  var peak = peakOf(samples);
  for (var i = 0; i < samples.length - 1; i++) {
    for (var k = 1; k < 4; k++) {
      var v = Math.abs(samples[i] + (samples[i + 1] - samples[i]) * k / 4);
      if (v > peak) peak = v;
    }
  }
  return peak;
}
// 量表彈道：快速上升、緩慢下降 + 峰值保持
function makeMeterBallistics(opts) {
  opts = opts || {};
  var sr = opts.sampleRate || 48000;
  var attackMs = opts.attackMs || 1;
  var releaseDbPerSec = opts.releaseDbPerSec || 20;
  var holdMs = opts.holdMs === undefined ? 1200 : opts.holdMs;
  var level = 0;
  var peakHold = 0;
  var holdCounter = 0;
  var clipped = false;
  var attackCoeff = 1 - Math.exp(-1 / (attackMs * 0.001 * sr));
  var releaseCoeffLin = dbToLin(-releaseDbPerSec / sr);
  return {
    process: function (sample) {
      var a = Math.abs(sample);
      if (a > level) level += attackCoeff * (a - level);
      else level *= releaseCoeffLin;
      if (a >= peakHold) {
        peakHold = a;
        holdCounter = Math.floor(holdMs * 0.001 * sr);
      } else if (holdCounter > 0) {
        holdCounter--;
      } else {
        peakHold *= dbToLin(-6 / sr);
      }
      if (a >= 1) clipped = true;
      return level;
    },
    processBlock: function (samples) {
      for (var i = 0; i < samples.length; i++) this.process(samples[i]);
      return level;
    },
    level: function () { return level; },
    levelDb: function () { return linToDb(level + 1e-12); },
    peakHold: function () { return peakHold; },
    peakHoldDb: function () { return linToDb(peakHold + 1e-12); },
    clipped: function () { return clipped; },
    clearClip: function () { clipped = false; },
    reset: function () {
      level = 0; peakHold = 0; holdCounter = 0; clipped = false;
    }
  };
}
function makeStereoMeter(opts) {
  var left = makeMeterBallistics(opts);
  var right = makeMeterBallistics(opts);
  return {
    left: left, right: right,
    process: function (l, r) { left.process(l); right.process(r); },
    processBlock: function (inL, inR) {
      left.processBlock(inL);
      right.processBlock(inR);
    },
    reset: function () { left.reset(); right.reset(); }
  };
}
// 量表刻度：dB -> 0–1 顯示位置（分段刻度）
var METER_SCALE = [
  { db: 3, pos: 1.0 }, { db: 0, pos: 0.92 }, { db: -3, pos: 0.82 },
  { db: -6, pos: 0.72 }, { db: -9, pos: 0.63 }, { db: -12, pos: 0.55 },
  { db: -18, pos: 0.42 }, { db: -24, pos: 0.32 }, { db: -36, pos: 0.18 },
  { db: -48, pos: 0.08 }, { db: -60, pos: 0.0 }
];
function dbToMeterPosition(db) {
  if (db <= -60) return 0;
  if (db >= 3) return 1;
  for (var i = 0; i < METER_SCALE.length - 1; i++) {
    var a = METER_SCALE[i], b = METER_SCALE[i + 1];
    if (db <= a.db && db >= b.db) {
      var t = (db - b.db) / (a.db - b.db);
      return b.pos + t * (a.pos - b.pos);
    }
  }
  return 0;
}
function meterZone(db) {
  if (db >= 0) return 'clip';
  if (db >= -6) return 'hot';
  if (db >= -18) return 'normal';
  return 'low';
}

/* ================= K 加權與 LUFS 近似（示意） ================= */
// BS.1770 K 加權兩級濾波係數（48kHz 基準，其他取樣率以雙二階近似重算）
function kWeightingFilters(sampleRate) {
  var sr = sampleRate || 48000;
  // 第一級：高頻擱架 +4dB @1681Hz；第二級：高通 @38Hz（近似，示意）
  function biquad(type, freq, q, gainDb) {
    var w0 = TAU * freq / sr;
    var cosW = Math.cos(w0), sinW = Math.sin(w0);
    var alpha = sinW / (2 * q);
    var A = Math.pow(10, (gainDb || 0) / 40);
    var b0, b1, b2, a0, a1, a2;
    if (type === 'highshelf') {
      var t = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) + (A - 1) * cosW + t);
      b1 = -2 * A * ((A - 1) + (A + 1) * cosW);
      b2 = A * ((A + 1) + (A - 1) * cosW - t);
      a0 = (A + 1) - (A - 1) * cosW + t;
      a1 = 2 * ((A - 1) - (A + 1) * cosW);
      a2 = (A + 1) - (A - 1) * cosW - t;
    } else {
      b0 = (1 + cosW) / 2; b1 = -(1 + cosW); b2 = (1 + cosW) / 2;
      a0 = 1 + alpha; a1 = -2 * cosW; a2 = 1 - alpha;
    }
    var x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    var c = { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
    return {
      process: function (x) {
        var y = c.b0 * x + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
        x2 = x1; x1 = x; y2 = y1; y1 = y;
        return y;
      },
      reset: function () { x1 = 0; x2 = 0; y1 = 0; y2 = 0; }
    };
  }
  var shelfL = biquad('highshelf', 1681, 0.707, 4);
  var shelfR = biquad('highshelf', 1681, 0.707, 4);
  var hpL = biquad('highpass', 38, 0.5, 0);
  var hpR = biquad('highpass', 38, 0.5, 0);
  return {
    process: function (l, r) {
      return [hpL.process(shelfL.process(l)), hpR.process(shelfR.process(r))];
    },
    reset: function () {
      shelfL.reset(); shelfR.reset(); hpL.reset(); hpR.reset();
    }
  };
}
// LUFS momentary 近似（400ms 窗，示意，非認證量測）
function makeLufsMeter(sampleRate) {
  var sr = sampleRate || 48000;
  var windowSamples = Math.floor(0.4 * sr);
  var filters = kWeightingFilters(sr);
  var bufL = new Float32Array(windowSamples);
  var bufR = new Float32Array(windowSamples);
  var idx = 0, filled = 0;
  var sumL = 0, sumR = 0;
  var integratedSum = 0, integratedCount = 0;
  var maxMomentary = -Infinity;
  return {
    label: 'LUFS（示意）',
    process: function (l, r) {
      var w = filters.process(l, r);
      var sqL = w[0] * w[0], sqR = w[1] * w[1];
      sumL += sqL - bufL[idx];
      sumR += sqR - bufR[idx];
      bufL[idx] = sqL; bufR[idx] = sqR;
      idx = (idx + 1) % windowSamples;
      if (filled < windowSamples) filled++;
      integratedSum += sqL + sqR;
      integratedCount++;
    },
    processBlock: function (inL, inR) {
      var n = Math.min(inL.length, inR.length);
      for (var i = 0; i < n; i++) this.process(inL[i], inR[i]);
    },
    momentary: function () {
      if (filled === 0) return -Infinity;
      var mean = (Math.max(0, sumL) + Math.max(0, sumR)) / filled;
      var lufs = -0.691 + 10 * Math.log10(mean + 1e-12);
      if (lufs > maxMomentary) maxMomentary = lufs;
      return lufs;
    },
    integrated: function () {
      if (integratedCount === 0) return -Infinity;
      var mean = integratedSum / integratedCount;
      return -0.691 + 10 * Math.log10(mean + 1e-12);
    },
    maxMomentary: function () {
      this.momentary();
      return maxMomentary;
    },
    reset: function () {
      filters.reset();
      bufL.fill(0); bufR.fill(0);
      idx = 0; filled = 0; sumL = 0; sumR = 0;
      integratedSum = 0; integratedCount = 0;
      maxMomentary = -Infinity;
    }
  };
}
function measureLufsApprox(left, right, sampleRate) {
  var meter = makeLufsMeter(sampleRate);
  meter.processBlock(left, right);
  return {
    integrated: meter.integrated(),
    momentary: meter.momentary(),
    label: 'LUFS（示意）'
  };
}

/* ================= 立體聲相關 / 向量示波器 ================= */
function stereoCorrelation(left, right) {
  var n = Math.min(left.length, right.length);
  if (n === 0) return 0;
  var sumLR = 0, sumLL = 0, sumRR = 0;
  for (var i = 0; i < n; i++) {
    sumLR += left[i] * right[i];
    sumLL += left[i] * left[i];
    sumRR += right[i] * right[i];
  }
  var denom = Math.sqrt(sumLL * sumRR);
  if (denom === 0) return 0;
  return clamp(sumLR / denom, -1, 1);
}
function makeCorrelationMeter(windowMs, sampleRate) {
  var sr = sampleRate || 48000;
  var n = Math.max(16, Math.floor((windowMs || 300) * 0.001 * sr));
  var bufL = new Float32Array(n);
  var bufR = new Float32Array(n);
  var idx = 0;
  var sumLR = 0, sumLL = 0, sumRR = 0;
  return {
    process: function (l, r) {
      sumLR += l * r - bufL[idx] * bufR[idx];
      sumLL += l * l - bufL[idx] * bufL[idx];
      sumRR += r * r - bufR[idx] * bufR[idx];
      bufL[idx] = l; bufR[idx] = r;
      idx = (idx + 1) % n;
    },
    value: function () {
      var denom = Math.sqrt(Math.max(0, sumLL) * Math.max(0, sumRR));
      if (denom === 0) return 0;
      return clamp(sumLR / denom, -1, 1);
    },
    reset: function () {
      bufL.fill(0); bufR.fill(0);
      idx = 0; sumLR = 0; sumLL = 0; sumRR = 0;
    }
  };
}
// 向量示波器（goniometer）座標：M/S 旋轉 45 度
function goniometerPoints(left, right, maxPoints) {
  var n = Math.min(left.length, right.length);
  var limit = maxPoints || 512;
  var step = Math.max(1, Math.floor(n / limit));
  var points = [];
  for (var i = 0; i < n; i += step) {
    var mid = (left[i] + right[i]) / 2;
    var side = (left[i] - right[i]) / 2;
    points.push({ x: side * Math.SQRT2, y: mid * Math.SQRT2 });
  }
  return points;
}
function stereoWidthMeasure(left, right) {
  var n = Math.min(left.length, right.length);
  if (n === 0) return 0;
  var midEnergy = 0, sideEnergy = 0;
  for (var i = 0; i < n; i++) {
    var mid = (left[i] + right[i]) / 2;
    var side = (left[i] - right[i]) / 2;
    midEnergy += mid * mid;
    sideEnergy += side * side;
  }
  if (midEnergy === 0) return sideEnergy > 0 ? Infinity : 0;
  return Math.sqrt(sideEnergy / midEnergy);
}
function monoCompatibility(left, right) {
  var n = Math.min(left.length, right.length);
  var mono = new Float32Array(n);
  for (var i = 0; i < n; i++) mono[i] = (left[i] + right[i]) / 2;
  var stereoRms = Math.sqrt(
    (Math.pow(rmsOf(left), 2) + Math.pow(rmsOf(right), 2)) / 2);
  var monoRms = rmsOf(mono);
  return {
    correlation: stereoCorrelation(left, right),
    monoLossDb: linToDb((monoRms + 1e-12) / (stereoRms + 1e-12)),
    width: stereoWidthMeasure(left, right)
  };
}

/* ================= 增益結構 ================= */
// 估計多軌疊加峰值（不相關訊號以功率疊加，相關訊號以振幅疊加）
function estimateSummedPeakDb(trackPeaksDb, correlated) {
  if (trackPeaksDb.length === 0) return MIN_DB;
  if (correlated) {
    var sum = 0;
    trackPeaksDb.forEach(function (db) { sum += dbToLin(db); });
    return linToDb(sum + 1e-12);
  }
  var power = 0;
  trackPeaksDb.forEach(function (db) {
    var lin = dbToLin(db);
    power += lin * lin;
  });
  return linToDb(Math.sqrt(power) + 1e-12);
}
function headroomReport(project, trackPeaksDbById) {
  var peaks = [];
  var perTrack = [];
  project.tracks.forEach(function (track) {
    var srcDb = trackPeaksDbById[track.id];
    if (!isFiniteNum(srcDb)) srcDb = -12;
    var audible = isTrackAudible(project, track);
    var gainDb = volumeToDb(effectiveTrackGain(project, track)) +
                 track.inputTrimDb;
    var outDb = audible ? srcDb + gainDb : MIN_DB;
    if (audible) peaks.push(outDb);
    perTrack.push({
      trackId: track.id, name: track.name,
      sourceDb: srcDb, gainDb: gainDb,
      outputDb: outDb, audible: audible,
      headroomDb: 0 - outDb
    });
  });
  var summedDb = estimateSummedPeakDb(peaks, false);
  var masterDb = volumeToDb(project.master.volume);
  var finalDb = summedDb + masterDb;
  return {
    perTrack: perTrack,
    summedPeakDb: summedDb,
    masterGainDb: masterDb,
    finalPeakDb: finalDb,
    headroomDb: -finalDb,
    clippingRisk: finalDb > -0.3,
    suggestion: finalDb > -1
      ? '建議降低主輸出或各軌音量，保留至少 1 dB 餘裕'
      : (finalDb < -14
        ? '整體電平偏低，可適度提高主輸出'
        : '增益結構合理')
  };
}
function suggestTrackGainDb(currentPeakDb, targetPeakDb) {
  return clamp(targetPeakDb - currentPeakDb, -24, 24);
}
function normalizeGainDb(peakDb, targetDb) {
  if (!isFinite(peakDb)) return 0;
  return clamp((targetDb === undefined ? -0.3 : targetDb) - peakDb, -24, 24);
}

/* ================= 側鏈閃避 ================= */
// 觸發訊號包絡控制目標增益（ducking），含門檻/比率/起音/釋放/保持
function makeSidechainDucker(opts) {
  opts = opts || {};
  var sr = opts.sampleRate || 48000;
  var thresholdDb = opts.thresholdDb === undefined ? -24 : opts.thresholdDb;
  var ratio = opts.ratio || 4;
  var attackMs = opts.attackMs || 2;
  var releaseMs = opts.releaseMs || 180;
  var holdMs = opts.holdMs || 0;
  var maxReductionDb = opts.maxReductionDb || 24;
  var env = 0;
  var gainDbState = 0;
  var holdCounter = 0;
  function coeff(ms) { return 1 - Math.exp(-1 / (ms * 0.001 * sr)); }
  return {
    setThreshold: function (db) { thresholdDb = db; },
    setRatio: function (r) { ratio = clamp(r, 1, 20); },
    setAttack: function (ms) { attackMs = ms; },
    setRelease: function (ms) { releaseMs = ms; },
    // 回傳應套用的線性增益
    processTrigger: function (triggerSample) {
      var a = Math.abs(triggerSample);
      var c = a > env ? coeff(attackMs) : coeff(releaseMs);
      env += c * (a - env);
      var envDb = linToDb(env + 1e-12);
      var over = envDb - thresholdDb;
      var target = over > 0
        ? -Math.min(maxReductionDb, over * (1 - 1 / ratio))
        : 0;
      if (target < gainDbState) {
        gainDbState += coeff(attackMs) * (target - gainDbState);
        holdCounter = Math.floor(holdMs * 0.001 * sr);
      } else if (holdCounter > 0) {
        holdCounter--;
      } else {
        gainDbState += coeff(releaseMs) * (target - gainDbState);
      }
      return dbToLin(gainDbState);
    },
    process: function (targetL, targetR, triggerSample) {
      var g = this.processTrigger(triggerSample);
      return [targetL * g, targetR * g];
    },
    gainReductionDb: function () { return gainDbState; },
    reset: function () { env = 0; gainDbState = 0; holdCounter = 0; }
  };
}
function applyDuckingOffline(targetL, targetR, trigger, opts) {
  var ducker = makeSidechainDucker(opts);
  var outL = new Float32Array(targetL.length);
  var outR = new Float32Array(targetR.length);
  var n = Math.min(targetL.length, targetR.length, trigger.length);
  for (var i = 0; i < n; i++) {
    var o = ducker.process(targetL[i], targetR[i], trigger[i]);
    outL[i] = o[0]; outR[i] = o[1];
  }
  return { left: outL, right: outR };
}

/* ================= 路由驗證（迴授偵測） ================= */
// 節點：軌道、匯流排、主輸出；邊：outputBusId 與 sends
function routingGraph(project) {
  var nodes = {};
  var edges = [];
  project.tracks.forEach(function (t) {
    nodes[t.id] = { id: t.id, name: t.name, kind: 'track' };
  });
  project.buses.forEach(function (b) {
    nodes[b.id] = { id: b.id, name: b.name, kind: 'bus' };
  });
  nodes.master = { id: 'master', name: '主輸出', kind: 'master' };
  function addEdges(strip) {
    var target = strip.outputBusId || 'master';
    edges.push({ from: strip.id, to: target, kind: 'output' });
    Object.keys(strip.sends || {}).forEach(function (busId) {
      if ((strip.sends[busId] || 0) > 0) {
        edges.push({ from: strip.id, to: busId, kind: 'send' });
      }
    });
  }
  project.tracks.forEach(addEdges);
  project.buses.forEach(addEdges);
  return { nodes: nodes, edges: edges };
}
function findRoutingCycles(project) {
  var graph = routingGraph(project);
  var adjacency = {};
  Object.keys(graph.nodes).forEach(function (id) { adjacency[id] = []; });
  graph.edges.forEach(function (e) {
    if (adjacency[e.from] && graph.nodes[e.to]) {
      adjacency[e.from].push(e.to);
    }
  });
  var cycles = [];
  var state = {}; // 0未訪 1進行中 2完成
  var stack = [];
  function dfs(node) {
    state[node] = 1;
    stack.push(node);
    var neighbors = adjacency[node] || [];
    for (var i = 0; i < neighbors.length; i++) {
      var next = neighbors[i];
      if (state[next] === 1) {
        var start = stack.indexOf(next);
        cycles.push(stack.slice(start).concat([next]));
      } else if (!state[next]) {
        dfs(next);
      }
    }
    stack.pop();
    state[node] = 2;
  }
  Object.keys(graph.nodes).forEach(function (id) {
    if (!state[id]) dfs(id);
  });
  return cycles;
}
function validateRouting(project) {
  var errors = [];
  var warnings = [];
  var busIds = {};
  project.buses.forEach(function (b) {
    if (busIds[b.id]) errors.push('匯流排 id 重複：' + b.id);
    busIds[b.id] = true;
  });
  var trackIds = {};
  project.tracks.forEach(function (t) {
    if (trackIds[t.id]) errors.push('軌道 id 重複：' + t.id);
    trackIds[t.id] = true;
    if (t.outputBusId && !busIds[t.outputBusId]) {
      errors.push('軌道「' + t.name + '」輸出到不存在的匯流排 ' + t.outputBusId);
    }
    Object.keys(t.sends || {}).forEach(function (busId) {
      if (!busIds[busId]) {
        errors.push('軌道「' + t.name + '」send 到不存在的匯流排 ' + busId);
      }
      if (busId === t.outputBusId && (t.sends[busId] || 0) > 0) {
        warnings.push('軌道「' + t.name + '」同時輸出與 send 到同一匯流排，可能重複加倍');
      }
    });
  });
  project.buses.forEach(function (b) {
    if (b.outputBusId === b.id) {
      errors.push('匯流排「' + b.name + '」輸出到自己（迴授）');
    }
    if (b.outputBusId && !busIds[b.outputBusId]) {
      errors.push('匯流排「' + b.name + '」輸出到不存在的匯流排 ' + b.outputBusId);
    }
    Object.keys(b.sends || {}).forEach(function (busId) {
      if (busId === b.id && (b.sends[busId] || 0) > 0) {
        errors.push('匯流排「' + b.name + '」send 到自己（迴授）');
      }
      if (!busIds[busId]) {
        errors.push('匯流排「' + b.name + '」send 到不存在的匯流排 ' + busId);
      }
    });
  });
  var cycles = findRoutingCycles(project);
  cycles.forEach(function (cycle) {
    var names = cycle.map(function (id) {
      var bus = findBus(project, id);
      var track = findTrack(project, id);
      return bus ? bus.name : (track ? track.name : id);
    });
    errors.push('路由迴授迴圈：' + names.join(' → '));
  });
  return { ok: errors.length === 0, errors: errors, warnings: warnings, cycles: cycles };
}
// 匯流排處理順序（拓撲排序，被依賴者先處理）
function busProcessingOrder(project) {
  var order = [];
  var visited = {};
  var visiting = {};
  function visit(bus) {
    if (visited[bus.id] || visiting[bus.id]) return;
    visiting[bus.id] = true;
    // 先處理送入此匯流排的來源匯流排
    project.buses.forEach(function (other) {
      if (other.outputBusId === bus.id) visit(other);
      if ((other.sends[bus.id] || 0) > 0) visit(other);
    });
    visiting[bus.id] = false;
    visited[bus.id] = true;
    order.push(bus.id);
  }
  project.buses.forEach(visit);
  return order;
}
function wouldCreateCycle(project, fromBusId, toBusId) {
  var probe = createProject(project);
  var bus = findBus(probe, fromBusId);
  if (!bus) return false;
  bus.outputBusId = toBusId;
  return findRoutingCycles(probe).length > 0;
}

/* ================= 快照 / 場景 ================= */
function captureSnapshot(project) {
  function stripState(strip) {
    return {
      volume: strip.volume,
      pan: strip.pan,
      mute: !!strip.mute,
      solo: !!strip.solo,
      inputTrimDb: strip.inputTrimDb || 0,
      sends: Object.assign({}, strip.sends || {}),
      effects: (strip.effects || []).map(cloneEffectInstance)
    };
  }
  var snapshot = {
    capturedAt: Date.now(),
    tracks: {},
    buses: {},
    master: {
      volume: project.master.volume,
      pan: project.master.pan,
      mute: !!project.master.mute,
      effects: (project.master.effects || []).map(cloneEffectInstance)
    },
    groups: {},
    vcas: {}
  };
  project.tracks.forEach(function (t) { snapshot.tracks[t.id] = stripState(t); });
  project.buses.forEach(function (b) { snapshot.buses[b.id] = stripState(b); });
  (project.groups || []).forEach(function (g) {
    snapshot.groups[g.id] = { volume: g.volume, mute: g.mute, solo: g.solo };
  });
  (project.vcas || []).forEach(function (v) {
    snapshot.vcas[v.id] = { volume: v.volume };
  });
  return snapshot;
}
function applySnapshot(project, snapshot, opts) {
  opts = opts || {};
  if (!snapshot) return false;
  function applyStrip(strip, state) {
    if (!state) return;
    if (!opts.keepVolume) strip.volume = clamp(state.volume, 0, MAX_VOLUME);
    if (!opts.keepPan) strip.pan = clamp(state.pan, -1, 1);
    strip.mute = !!state.mute;
    strip.solo = !!state.solo;
    strip.inputTrimDb = state.inputTrimDb || 0;
    if (!opts.keepSends) strip.sends = Object.assign({}, state.sends || {});
    if (!opts.keepEffects && state.effects) {
      strip.effects = state.effects.map(cloneEffectInstance);
    }
  }
  project.tracks.forEach(function (t) {
    applyStrip(t, snapshot.tracks[t.id]);
  });
  project.buses.forEach(function (b) {
    applyStrip(b, snapshot.buses[b.id]);
  });
  if (snapshot.master) {
    if (!opts.keepVolume) {
      project.master.volume = clamp(snapshot.master.volume, 0, MAX_VOLUME);
    }
    project.master.pan = clamp(snapshot.master.pan, -1, 1);
    project.master.mute = !!snapshot.master.mute;
    if (!opts.keepEffects && snapshot.master.effects) {
      project.master.effects = snapshot.master.effects.map(cloneEffectInstance);
    }
  }
  (project.groups || []).forEach(function (g) {
    var state = snapshot.groups && snapshot.groups[g.id];
    if (state) {
      g.volume = clamp(state.volume, 0, MAX_VOLUME);
      g.mute = !!state.mute;
      g.solo = !!state.solo;
    }
  });
  (project.vcas || []).forEach(function (v) {
    var state = snapshot.vcas && snapshot.vcas[v.id];
    if (state) v.volume = clamp(state.volume, 0, MAX_VOLUME);
  });
  return true;
}
// 兩快照間插值（morph）：音量以 dB 域插值、聲像線性、send 線性
function morphSnapshots(a, b, t) {
  var mix = clamp01(t);
  function morphStrip(sa, sb) {
    if (!sa) return sb;
    if (!sb) return sa;
    var volDb = lerp(volumeToDb(sa.volume), volumeToDb(sb.volume), mix);
    var sends = {};
    var keys = {};
    Object.keys(sa.sends || {}).forEach(function (k) { keys[k] = true; });
    Object.keys(sb.sends || {}).forEach(function (k) { keys[k] = true; });
    Object.keys(keys).forEach(function (k) {
      sends[k] = lerp(sa.sends[k] || 0, sb.sends[k] || 0, mix);
    });
    return {
      volume: dbToVolume(volDb),
      pan: lerp(sa.pan, sb.pan, mix),
      mute: mix < 0.5 ? sa.mute : sb.mute,
      solo: mix < 0.5 ? sa.solo : sb.solo,
      inputTrimDb: lerp(sa.inputTrimDb || 0, sb.inputTrimDb || 0, mix),
      sends: sends,
      effects: (mix < 0.5 ? sa.effects : sb.effects) || []
    };
  }
  var out = {
    capturedAt: Date.now(),
    tracks: {}, buses: {}, groups: {}, vcas: {},
    master: null
  };
  var trackIds = {};
  Object.keys(a.tracks).forEach(function (k) { trackIds[k] = true; });
  Object.keys(b.tracks).forEach(function (k) { trackIds[k] = true; });
  Object.keys(trackIds).forEach(function (id) {
    out.tracks[id] = morphStrip(a.tracks[id], b.tracks[id]);
  });
  var busIds = {};
  Object.keys(a.buses).forEach(function (k) { busIds[k] = true; });
  Object.keys(b.buses).forEach(function (k) { busIds[k] = true; });
  Object.keys(busIds).forEach(function (id) {
    out.buses[id] = morphStrip(a.buses[id], b.buses[id]);
  });
  if (a.master && b.master) {
    out.master = {
      volume: dbToVolume(lerp(
        volumeToDb(a.master.volume), volumeToDb(b.master.volume), mix)),
      pan: lerp(a.master.pan, b.master.pan, mix),
      mute: mix < 0.5 ? a.master.mute : b.master.mute,
      effects: (mix < 0.5 ? a.master.effects : b.master.effects) || []
    };
  }
  return out;
}
function storeScene(project, name) {
  var scene = {
    id: nextId('scene'),
    name: name || ('場景 ' + ((project.scenes || []).length + 1)),
    snapshot: captureSnapshot(project)
  };
  project.scenes = project.scenes || [];
  project.scenes.push(scene);
  return scene;
}
function recallScene(project, sceneId, opts) {
  var scene = (project.scenes || []).find(function (s) {
    return s.id === sceneId;
  });
  if (!scene) return false;
  return applySnapshot(project, scene.snapshot, opts);
}
function morphScenes(project, sceneIdA, sceneIdB, t) {
  var a = (project.scenes || []).find(function (s) { return s.id === sceneIdA; });
  var b = (project.scenes || []).find(function (s) { return s.id === sceneIdB; });
  if (!a || !b) return false;
  return applySnapshot(project, morphSnapshots(a.snapshot, b.snapshot, t));
}
function deleteScene(project, sceneId) {
  var idx = (project.scenes || []).findIndex(function (s) {
    return s.id === sceneId;
  });
  if (idx < 0) return false;
  project.scenes.splice(idx, 1);
  return true;
}
function diffSnapshots(a, b) {
  var changes = [];
  function compare(kind, id, sa, sb) {
    if (!sa || !sb) {
      changes.push({ kind: kind, id: id, field: 'exists' });
      return;
    }
    ['volume', 'pan', 'mute', 'solo'].forEach(function (field) {
      if (sa[field] !== sb[field]) {
        changes.push({
          kind: kind, id: id, field: field,
          from: sa[field], to: sb[field]
        });
      }
    });
  }
  Object.keys(a.tracks).forEach(function (id) {
    compare('track', id, a.tracks[id], b.tracks[id]);
  });
  Object.keys(a.buses).forEach(function (id) {
    compare('bus', id, a.buses[id], b.buses[id]);
  });
  return changes;
}

/* ================= 自動化 ================= */
// 自動化點：[{time（秒）, value, curve:'linear'|'hold'|'smooth'}]
function createAutomationLane(param, points) {
  return {
    param: param || 'volume',
    points: (points || []).slice().sort(function (a, b) {
      return a.time - b.time;
    })
  };
}
function automationValueAt(lane, time) {
  var pts = lane.points;
  if (pts.length === 0) return null;
  if (time <= pts[0].time) return pts[0].value;
  if (time >= pts[pts.length - 1].time) return pts[pts.length - 1].value;
  for (var i = 0; i < pts.length - 1; i++) {
    var a = pts[i], b = pts[i + 1];
    if (time >= a.time && time <= b.time) {
      if (a.curve === 'hold') return a.value;
      var t = (time - a.time) / Math.max(1e-9, b.time - a.time);
      if (a.curve === 'smooth') t = t * t * (3 - 2 * t);
      return lerp(a.value, b.value, t);
    }
  }
  return pts[pts.length - 1].value;
}
function addAutomationPoint(lane, time, value, curve) {
  lane.points.push({ time: time, value: value, curve: curve || 'linear' });
  lane.points.sort(function (a, b) { return a.time - b.time; });
  return lane;
}
function removeAutomationPointsInRange(lane, start, end) {
  lane.points = lane.points.filter(function (p) {
    return p.time < start || p.time > end;
  });
  return lane;
}
function thinAutomation(lane, epsilon) {
  var eps = epsilon || 0.001;
  var out = [];
  lane.points.forEach(function (p) {
    if (out.length === 0 ||
        Math.abs(p.value - out[out.length - 1].value) > eps) {
      out.push(p);
    }
  });
  lane.points = out;
  return lane;
}

/* ================= DSP 離線混音 ================= */
function effectsChainFor(strip, sampleRate) {
  var fx = KOS.daw.effects;
  if (!fx || typeof fx.createChain !== 'function') return null;
  if (!strip.effects || strip.effects.length === 0) return null;
  return fx.createChain(strip.effects, sampleRate);
}
function applyStripChain(chain, inL, inR, length) {
  var outL = new Float32Array(length);
  var outR = new Float32Array(length);
  if (!chain) {
    outL.set(inL.subarray(0, length));
    outR.set(inR.subarray(0, length));
    return { left: outL, right: outR };
  }
  for (var i = 0; i < length; i++) {
    var o = chain.process(inL[i] || 0, inR[i] || 0);
    outL[i] = o[0];
    outR[i] = o[1];
  }
  return { left: outL, right: outR };
}
function addIntoBuffer(dstL, dstR, srcL, srcR, gainL, gainR, length) {
  for (var i = 0; i < length; i++) {
    dstL[i] += (srcL[i] || 0) * gainL;
    dstR[i] += (srcR[i] || 0) * gainR;
  }
}
function applyFade(left, right, fadeInSamples, fadeOutSamples) {
  var n = left.length;
  var i, g;
  for (i = 0; i < Math.min(fadeInSamples, n); i++) {
    g = fadeInSamples > 0 ? i / fadeInSamples : 1;
    left[i] *= g; right[i] *= g;
  }
  for (i = 0; i < Math.min(fadeOutSamples, n); i++) {
    g = fadeOutSamples > 0 ? i / fadeOutSamples : 1;
    left[n - 1 - i] *= g;
    right[n - 1 - i] *= g;
  }
}
function normalizeBuffers(left, right, targetDb) {
  var peak = Math.max(peakOf(left), peakOf(right));
  if (peak <= 0) return 1;
  var gain = dbToLin(targetDb === undefined ? -0.3 : targetDb) / peak;
  for (var i = 0; i < left.length; i++) {
    left[i] *= gain;
    right[i] *= gain;
  }
  return gain;
}
// renderMixDSP(project, renderTrackFn, opts)
// renderTrackFn(track) -> {left:Float32Array, right:Float32Array} 或 null
// opts: {sampleRate, lengthSamples, tailSec, normalizeDb(或 null),
//        fadeInSec, fadeOutSec, automation:{trackId:{volume:lane,pan:lane}},
//        sidechain:{targetTrackId, triggerTrackId, thresholdDb, ratio,...},
//        softClip:bool, onProgress:function(0..1)}
function renderMixDSP(project, renderTrackFn, opts) {
  opts = opts || {};
  var sr = opts.sampleRate || project.sampleRate || 48000;
  var routing = validateRouting(project);
  // 取得各軌素材
  var stems = {};
  var maxLength = opts.lengthSamples || 0;
  project.tracks.forEach(function (track) {
    var stem = renderTrackFn ? renderTrackFn(track) : null;
    if (stem && stem.left) {
      stems[track.id] = {
        left: stem.left,
        right: stem.right || stem.left
      };
      maxLength = Math.max(maxLength, stem.left.length);
    }
  });
  var tailSamples = Math.floor((opts.tailSec || 0) * sr);
  var length = maxLength + tailSamples;
  if (length === 0) {
    return {
      left: new Float32Array(0), right: new Float32Array(0),
      sampleRate: sr, lengthSamples: 0, peakDb: MIN_DB,
      rmsDb: MIN_DB, routing: routing
    };
  }
  var masterInL = new Float32Array(length);
  var masterInR = new Float32Array(length);
  var busInputs = {};
  project.buses.forEach(function (bus) {
    busInputs[bus.id] = {
      left: new Float32Array(length),
      right: new Float32Array(length)
    };
  });
  var automation = opts.automation || {};
  var trackMeters = {};

  // 側鏈觸發素材（觸發軌原始單聲道）
  var sidechainTrigger = null;
  if (opts.sidechain && stems[opts.sidechain.triggerTrackId]) {
    var trigStem = stems[opts.sidechain.triggerTrackId];
    sidechainTrigger = new Float32Array(length);
    for (var ti = 0; ti < Math.min(length, trigStem.left.length); ti++) {
      sidechainTrigger[ti] = (trigStem.left[ti] + trigStem.right[ti]) / 2;
    }
  }

  // ---- 軌道處理 ----
  project.tracks.forEach(function (track, trackIndex) {
    var stem = stems[track.id];
    if (!stem) return;
    var audible = isTrackAudible(project, track);
    var trimGain = dbToLin(track.inputTrimDb || 0) *
                   (track.phaseInvert ? -1 : 1);
    // 輸入級：trim/相位
    var inL = new Float32Array(length);
    var inR = new Float32Array(length);
    var srcLen = Math.min(length, stem.left.length);
    for (var i = 0; i < srcLen; i++) {
      inL[i] = sanitizeSample(stem.left[i]) * trimGain;
      inR[i] = sanitizeSample(stem.right[i]) * trimGain;
    }
    // 插入效果鏈
    var chain = effectsChainFor(track, sr);
    var processed = applyStripChain(chain, inL, inR, length);
    // 側鏈閃避
    if (sidechainTrigger && opts.sidechain &&
        opts.sidechain.targetTrackId === track.id) {
      var ducked = applyDuckingOffline(
        processed.left, processed.right, sidechainTrigger,
        Object.assign({ sampleRate: sr }, opts.sidechain));
      processed = ducked;
    }
    // 推桿前 send（不受音量/聲像/靜音影響，但受獨奏邏輯約束）
    Object.keys(track.sends || {}).forEach(function (busId) {
      var amount = track.sends[busId] || 0;
      if (amount <= 0 || !busInputs[busId]) return;
      if (getSendMode(track, busId) !== 'pre') return;
      if (!audible) return;
      addIntoBuffer(busInputs[busId].left, busInputs[busId].right,
        processed.left, processed.right, amount, amount, length);
    });
    if (!audible) {
      trackMeters[track.id] = { peakDb: MIN_DB, rmsDb: MIN_DB, audible: false };
      return;
    }
    // 推桿 + 聲像（含自動化）
    var baseGain = effectiveTrackGain(project, track);
    var lanes = automation[track.id] || {};
    var postL = new Float32Array(length);
    var postR = new Float32Array(length);
    for (var s = 0; s < length; s++) {
      var volume = baseGain;
      var pan = track.pan;
      if (lanes.volume) {
        var av = automationValueAt(lanes.volume, s / sr);
        if (av !== null) volume = clamp(av, 0, MAX_VOLUME);
      }
      if (lanes.pan) {
        var ap = automationValueAt(lanes.pan, s / sr);
        if (ap !== null) pan = clamp(ap, -1, 1);
      }
      var gains = panGains(pan, track.panLaw);
      var comp = (track.panLaw === 'linear' || track.panLaw === 'balanced')
        ? 1 : Math.SQRT2;
      postL[s] = processed.left[s] * volume * gains.left * comp;
      postR[s] = processed.right[s] * volume * gains.right * comp;
    }
    trackMeters[track.id] = {
      peakDb: Math.max(peakDbOf(postL), peakDbOf(postR)),
      rmsDb: rmsDbOf(postL),
      audible: true
    };
    // 主輸出路徑
    if (track.outputBusId && busInputs[track.outputBusId]) {
      addIntoBuffer(busInputs[track.outputBusId].left,
        busInputs[track.outputBusId].right, postL, postR, 1, 1, length);
    } else {
      addIntoBuffer(masterInL, masterInR, postL, postR, 1, 1, length);
    }
    // 推桿後 send
    Object.keys(track.sends || {}).forEach(function (busId) {
      var amount = track.sends[busId] || 0;
      if (amount <= 0 || !busInputs[busId]) return;
      if (getSendMode(track, busId) !== 'post') return;
      addIntoBuffer(busInputs[busId].left, busInputs[busId].right,
        postL, postR, amount, amount, length);
    });
    if (opts.onProgress) {
      opts.onProgress((trackIndex + 1) / Math.max(1, project.tracks.length) * 0.7);
    }
  });

  // ---- 匯流排處理（拓撲順序） ----
  var order = busProcessingOrder(project);
  var busMeters = {};
  order.forEach(function (busId) {
    var bus = findBus(project, busId);
    var input = busInputs[busId];
    if (!bus || !input) return;
    if (!isBusAudible(project, bus)) {
      busMeters[busId] = { peakDb: MIN_DB, audible: false };
      return;
    }
    var trimGain = dbToLin(bus.inputTrimDb || 0) *
                   (bus.phaseInvert ? -1 : 1);
    var inL = new Float32Array(length);
    var inR = new Float32Array(length);
    for (var i = 0; i < length; i++) {
      inL[i] = input.left[i] * trimGain;
      inR[i] = input.right[i] * trimGain;
    }
    var chain = effectsChainFor(bus, sr);
    var processed = applyStripChain(chain, inL, inR, length);
    var gains = panGains(bus.pan, bus.panLaw);
    var comp = (bus.panLaw === 'linear' || bus.panLaw === 'balanced')
      ? 1 : Math.SQRT2;
    var postL = new Float32Array(length);
    var postR = new Float32Array(length);
    for (var s = 0; s < length; s++) {
      postL[s] = processed.left[s] * bus.volume * gains.left * comp;
      postR[s] = processed.right[s] * bus.volume * gains.right * comp;
    }
    busMeters[busId] = {
      peakDb: Math.max(peakDbOf(postL), peakDbOf(postR)),
      audible: true
    };
    if (bus.outputBusId && busInputs[bus.outputBusId] &&
        bus.outputBusId !== bus.id) {
      addIntoBuffer(busInputs[bus.outputBusId].left,
        busInputs[bus.outputBusId].right, postL, postR, 1, 1, length);
    } else {
      addIntoBuffer(masterInL, masterInR, postL, postR, 1, 1, length);
    }
    Object.keys(bus.sends || {}).forEach(function (targetId) {
      var amount = bus.sends[targetId] || 0;
      if (amount <= 0 || !busInputs[targetId] || targetId === bus.id) return;
      var src = getSendMode(bus, targetId) === 'pre' ? processed : null;
      addIntoBuffer(busInputs[targetId].left, busInputs[targetId].right,
        src ? src.left : postL, src ? src.right : postR,
        amount, amount, length);
    });
  });

  // ---- 主輸出 ----
  var master = project.master;
  var masterChain = effectsChainFor(master, sr);
  var masterProcessed = applyStripChain(
    masterChain, masterInL, masterInR, length);
  var outL = new Float32Array(length);
  var outR = new Float32Array(length);
  var mGains = panGains(master.pan, master.panLaw);
  var mComp = (master.panLaw === 'linear' || master.panLaw === 'balanced')
    ? 1 : Math.SQRT2;
  var masterGain = master.mute ? 0 : master.volume *
                   (master.phaseInvert ? -1 : 1);
  for (var m = 0; m < length; m++) {
    var l = masterProcessed.left[m] * masterGain * mGains.left * mComp;
    var r = masterProcessed.right[m] * masterGain * mGains.right * mComp;
    if (opts.softClip) {
      l = Math.tanh(l);
      r = Math.tanh(r);
    }
    outL[m] = sanitizeSample(l);
    outR[m] = sanitizeSample(r);
  }
  if (opts.fadeInSec || opts.fadeOutSec) {
    applyFade(outL, outR,
      Math.floor((opts.fadeInSec || 0) * sr),
      Math.floor((opts.fadeOutSec || 0) * sr));
  }
  var normalizeGain = 1;
  if (opts.normalizeDb !== undefined && opts.normalizeDb !== null) {
    normalizeGain = normalizeBuffers(outL, outR, opts.normalizeDb);
  }
  if (opts.onProgress) opts.onProgress(1);
  var lufs = measureLufsApprox(outL, outR, sr);
  return {
    left: outL,
    right: outR,
    sampleRate: sr,
    lengthSamples: length,
    durationSec: length / sr,
    peakDb: Math.max(peakDbOf(outL), peakDbOf(outR)),
    rmsDb: (rmsDbOf(outL) + rmsDbOf(outR)) / 2,
    truePeakDb: linToDb(Math.max(
      truePeakApprox(outL), truePeakApprox(outR)) + 1e-12),
    lufsIntegrated: lufs.integrated,
    lufsLabel: lufs.label,
    correlation: stereoCorrelation(outL, outR),
    normalizeGainDb: linToDb(normalizeGain + 1e-12),
    trackMeters: trackMeters,
    busMeters: busMeters,
    routing: routing
  };
}
// 單軌獨奏渲染（stem 匯出）
function renderTrackStem(project, trackId, renderTrackFn, opts) {
  var probe = createProject(project);
  probe.tracks.forEach(function (t) { t.solo = t.id === trackId; });
  probe.buses.forEach(function (b) { b.solo = false; });
  return renderMixDSP(probe, renderTrackFn, opts);
}

/* ================= WebAudio 混音圖形 ================= */
function hasWebAudio(ctx) {
  return !!(ctx && typeof ctx.createGain === 'function');
}
function gainNode(ctx, value) {
  var g = ctx.createGain();
  g.gain.value = value === undefined ? 1 : value;
  return g;
}
function pannerNode(ctx, pan) {
  if (typeof ctx.createStereoPanner === 'function') {
    var p = ctx.createStereoPanner();
    p.pan.value = clamp(pan, -1, 1);
    return p;
  }
  return gainNode(ctx, 1);
}
function setPanValue(node, pan) {
  if (node && node.pan) node.pan.value = clamp(pan, -1, 1);
}
function analyserNode(ctx) {
  if (typeof ctx.createAnalyser !== 'function') return gainNode(ctx, 1);
  var a = ctx.createAnalyser();
  a.fftSize = 2048;
  a.smoothingTimeConstant = 0.55;
  return a;
}
// 建立完整混音圖形：trackInputs -> [trim -> 效果鏈 -> fader -> pan] -> bus/master
// sends 以獨立增益節點 tap 自 pre/post 位置。
function buildMixerGraph(ctx, project) {
  if (!hasWebAudio(ctx)) return null;
  var fx = KOS.daw.effects;
  var masterInput = gainNode(ctx, 1);
  var masterChainNode = null;
  var masterFader = gainNode(ctx, project.master.mute ? 0 : project.master.volume);
  var masterPan = pannerNode(ctx, project.master.pan);
  var masterAnalyser = analyserNode(ctx);
  var masterOutput = gainNode(ctx, 1);

  if (fx && project.master.effects.length > 0) {
    masterChainNode = fx.createNodeChain(ctx, project.master.effects);
  }
  if (masterChainNode) {
    masterInput.connect(masterChainNode.input);
    masterChainNode.output.connect(masterFader);
  } else {
    masterInput.connect(masterFader);
  }
  masterFader.connect(masterPan);
  masterPan.connect(masterAnalyser);
  masterAnalyser.connect(masterOutput);

  var busNodes = {};
  // 先建立匯流排節點（send 目標需存在）
  project.buses.forEach(function (bus) {
    var input = gainNode(ctx, 1);
    var trim = gainNode(ctx,
      dbToLin(bus.inputTrimDb || 0) * (bus.phaseInvert ? -1 : 1));
    var chainNode = null;
    if (fx && bus.effects.length > 0) {
      chainNode = fx.createNodeChain(ctx, bus.effects);
    }
    var fader = gainNode(ctx, bus.volume);
    var pan = pannerNode(ctx, bus.pan);
    var analyser = analyserNode(ctx);
    var output = gainNode(ctx, 1);
    input.connect(trim);
    if (chainNode) {
      trim.connect(chainNode.input);
      chainNode.output.connect(fader);
    } else {
      trim.connect(fader);
    }
    fader.connect(pan);
    pan.connect(analyser);
    analyser.connect(output);
    busNodes[bus.id] = {
      bus: bus, input: input, trim: trim, chain: chainNode,
      fader: fader, pan: pan, analyser: analyser, output: output,
      sendGains: {}, preTap: trim, postTap: output
    };
  });
  // 匯流排輸出與 send 路由
  project.buses.forEach(function (bus) {
    var node = busNodes[bus.id];
    var dest = bus.outputBusId && busNodes[bus.outputBusId]
      ? busNodes[bus.outputBusId].input : masterInput;
    node.output.connect(dest);
    Object.keys(bus.sends || {}).forEach(function (targetId) {
      if (!busNodes[targetId] || targetId === bus.id) return;
      var sendGain = gainNode(ctx, bus.sends[targetId] || 0);
      var tap = getSendMode(bus, targetId) === 'pre'
        ? node.preTap : node.postTap;
      tap.connect(sendGain);
      sendGain.connect(busNodes[targetId].input);
      node.sendGains[targetId] = sendGain;
    });
  });

  var trackNodes = {};
  project.tracks.forEach(function (track) {
    var input = gainNode(ctx, 1);
    var trim = gainNode(ctx,
      dbToLin(track.inputTrimDb || 0) * (track.phaseInvert ? -1 : 1));
    var chainNode = null;
    if (fx && track.effects.length > 0) {
      chainNode = fx.createNodeChain(ctx, track.effects);
    }
    var muteGain = gainNode(ctx, 1);
    var fader = gainNode(ctx, effectiveTrackGain(project, track));
    var pan = pannerNode(ctx, track.pan);
    var analyser = analyserNode(ctx);
    var output = gainNode(ctx, 1);
    input.connect(trim);
    if (chainNode) {
      trim.connect(chainNode.input);
      chainNode.output.connect(muteGain);
    } else {
      trim.connect(muteGain);
    }
    muteGain.connect(fader);
    fader.connect(pan);
    pan.connect(analyser);
    analyser.connect(output);
    var dest = track.outputBusId && busNodes[track.outputBusId]
      ? busNodes[track.outputBusId].input : masterInput;
    output.connect(dest);
    var node = {
      track: track, input: input, trim: trim, chain: chainNode,
      muteGain: muteGain, fader: fader, pan: pan,
      analyser: analyser, output: output,
      sendGains: {},
      preTap: chainNode ? chainNode.output : trim,
      postTap: output
    };
    Object.keys(track.sends || {}).forEach(function (busId) {
      if (!busNodes[busId]) return;
      var sendGain = gainNode(ctx, track.sends[busId] || 0);
      var tap = getSendMode(track, busId) === 'pre'
        ? node.preTap : node.postTap;
      tap.connect(sendGain);
      sendGain.connect(busNodes[busId].input);
      node.sendGains[busId] = sendGain;
    });
    trackNodes[track.id] = node;
  });

  function refreshAudibility() {
    project.tracks.forEach(function (track) {
      var node = trackNodes[track.id];
      if (node) node.muteGain.gain.value = isTrackAudible(project, track) ? 1 : 0;
    });
    project.buses.forEach(function (bus) {
      var node = busNodes[bus.id];
      if (node) {
        node.fader.gain.value = isBusAudible(project, bus) ? bus.volume : 0;
      }
    });
    masterFader.gain.value = project.master.mute ? 0 : project.master.volume;
  }
  refreshAudibility();

  var graph = {
    ctx: ctx,
    project: project,
    trackInputs: {},
    busInputs: {},
    trackNodes: trackNodes,
    busNodes: busNodes,
    master: masterOutput,
    masterInput: masterInput,
    masterFader: masterFader,
    masterPan: masterPan,
    analyser: masterAnalyser,
    refreshAudibility: refreshAudibility,
    setTrackParam: function (trackId, key, value) {
      var track = findTrack(project, trackId);
      var node = trackNodes[trackId];
      if (!track || !node) return false;
      if (key === 'volume') {
        track.volume = clamp(value, 0, MAX_VOLUME);
        node.fader.gain.value = effectiveTrackGain(project, track);
      } else if (key === 'volumeDb') {
        track.volume = dbToVolume(value);
        node.fader.gain.value = effectiveTrackGain(project, track);
      } else if (key === 'pan') {
        track.pan = clamp(value, -1, 1);
        setPanValue(node.pan, track.pan);
      } else if (key === 'mute') {
        track.mute = !!value;
        refreshAudibility();
      } else if (key === 'solo') {
        track.solo = !!value;
        refreshAudibility();
      } else if (key === 'inputTrimDb') {
        track.inputTrimDb = clamp(value, -24, 24);
        node.trim.gain.value = dbToLin(track.inputTrimDb) *
          (track.phaseInvert ? -1 : 1);
      } else if (key === 'phaseInvert') {
        track.phaseInvert = !!value;
        node.trim.gain.value = dbToLin(track.inputTrimDb || 0) *
          (track.phaseInvert ? -1 : 1);
      } else {
        return false;
      }
      return true;
    },
    setBusParam: function (busId, key, value) {
      var bus = findBus(project, busId);
      var node = busNodes[busId];
      if (!bus || !node) return false;
      if (key === 'volume') {
        bus.volume = clamp(value, 0, MAX_VOLUME);
        refreshAudibility();
      } else if (key === 'pan') {
        bus.pan = clamp(value, -1, 1);
        setPanValue(node.pan, bus.pan);
      } else if (key === 'mute') {
        bus.mute = !!value;
        refreshAudibility();
      } else if (key === 'solo') {
        bus.solo = !!value;
        refreshAudibility();
      } else {
        return false;
      }
      return true;
    },
    setMasterParam: function (key, value) {
      if (key === 'volume') {
        project.master.volume = clamp(value, 0, MAX_VOLUME);
        refreshAudibility();
      } else if (key === 'pan') {
        project.master.pan = clamp(value, -1, 1);
        setPanValue(masterPan, project.master.pan);
      } else if (key === 'mute') {
        project.master.mute = !!value;
        refreshAudibility();
      } else {
        return false;
      }
      return true;
    },
    setSend: function (trackId, busId, amount) {
      var track = findTrack(project, trackId);
      var node = trackNodes[trackId];
      if (!track || !node) return false;
      setSend(track, busId, amount);
      if (node.sendGains[busId]) {
        node.sendGains[busId].gain.value = track.sends[busId];
        return true;
      }
      if (!busNodes[busId]) return false;
      var sendGain = gainNode(ctx, track.sends[busId]);
      var tap = getSendMode(track, busId) === 'pre'
        ? node.preTap : node.postTap;
      tap.connect(sendGain);
      sendGain.connect(busNodes[busId].input);
      node.sendGains[busId] = sendGain;
      return true;
    },
    setEffectParam: function (stripId, effectIndex, key, value) {
      var node = trackNodes[stripId] || busNodes[stripId];
      if (node && node.chain) {
        node.chain.setParam(effectIndex, key, value);
        return true;
      }
      if (stripId === 'master' && masterChainNode) {
        masterChainNode.setParam(effectIndex, key, value);
        return true;
      }
      return false;
    },
    setEffectBypass: function (stripId, effectIndex, bypass) {
      var node = trackNodes[stripId] || busNodes[stripId];
      if (node && node.chain) {
        node.chain.setBypass(effectIndex, bypass);
        return true;
      }
      if (stripId === 'master' && masterChainNode) {
        masterChainNode.setBypass(effectIndex, bypass);
        return true;
      }
      return false;
    },
    applySnapshotToGraph: function (snapshot) {
      if (!applySnapshot(project, snapshot)) return false;
      project.tracks.forEach(function (track) {
        var node = trackNodes[track.id];
        if (!node) return;
        node.fader.gain.value = effectiveTrackGain(project, track);
        setPanValue(node.pan, track.pan);
        Object.keys(node.sendGains).forEach(function (busId) {
          node.sendGains[busId].gain.value = track.sends[busId] || 0;
        });
      });
      project.buses.forEach(function (bus) {
        var node = busNodes[bus.id];
        if (node) setPanValue(node.pan, bus.pan);
      });
      setPanValue(masterPan, project.master.pan);
      refreshAudibility();
      return true;
    },
    readMeter: function (stripId) {
      var node = stripId === 'master'
        ? { analyser: masterAnalyser }
        : (trackNodes[stripId] || busNodes[stripId]);
      if (!node || !node.analyser ||
          typeof node.analyser.getFloatTimeDomainData !== 'function') {
        return { peakDb: MIN_DB, rmsDb: MIN_DB };
      }
      var buf = new Float32Array(node.analyser.fftSize);
      node.analyser.getFloatTimeDomainData(buf);
      return { peakDb: peakDbOf(buf), rmsDb: rmsDbOf(buf) };
    },
    connectToDestination: function () {
      masterOutput.connect(ctx.destination);
      return graph;
    },
    dispose: function () {
      var nodes = [masterInput, masterFader, masterPan,
                   masterAnalyser, masterOutput];
      if (masterChainNode) masterChainNode.dispose();
      Object.keys(trackNodes).forEach(function (id) {
        var n = trackNodes[id];
        if (n.chain) n.chain.dispose();
        nodes.push(n.input, n.trim, n.muteGain, n.fader, n.pan,
                   n.analyser, n.output);
        Object.keys(n.sendGains).forEach(function (busId) {
          nodes.push(n.sendGains[busId]);
        });
      });
      Object.keys(busNodes).forEach(function (id) {
        var n = busNodes[id];
        if (n.chain) n.chain.dispose();
        nodes.push(n.input, n.trim, n.fader, n.pan, n.analyser, n.output);
        Object.keys(n.sendGains).forEach(function (busId) {
          nodes.push(n.sendGains[busId]);
        });
      });
      nodes.forEach(function (n) {
        try { n.disconnect(); } catch (e) { /* 已斷開 */ }
      });
    }
  };
  project.tracks.forEach(function (track) {
    graph.trackInputs[track.id] = trackNodes[track.id].input;
  });
  project.buses.forEach(function (bus) {
    graph.busInputs[bus.id] = busNodes[bus.id].input;
  });
  return graph;
}

/* ================= 專案序列化 / 驗證 ================= */
function serializeProject(project) {
  return JSON.stringify({
    version: 1,
    name: project.name,
    sampleRate: project.sampleRate,
    bpm: project.bpm,
    tracks: project.tracks,
    buses: project.buses,
    master: project.master,
    groups: project.groups || [],
    vcas: project.vcas || [],
    muteGroups: project.muteGroups || [],
    scenes: project.scenes || []
  });
}
function deserializeProject(json) {
  var data = typeof json === 'string' ? JSON.parse(json) : json;
  if (!data || typeof data !== 'object') {
    throw new Error('專案資料格式錯誤');
  }
  return createProject(data);
}
function validateProject(project) {
  var errors = [];
  var warnings = [];
  if (!project || typeof project !== 'object') {
    return { ok: false, errors: ['專案不是物件'], warnings: [] };
  }
  if (!Array.isArray(project.tracks)) errors.push('tracks 不是陣列');
  if (!Array.isArray(project.buses)) errors.push('buses 不是陣列');
  if (!project.master) errors.push('缺少 master');
  var fx = KOS.daw.effects;
  function checkStrip(strip, kind) {
    if (!strip.id) errors.push(kind + ' 缺少 id');
    if (!isFiniteNum(strip.volume)) {
      errors.push(kind + '「' + strip.name + '」volume 不是數字');
    } else if (strip.volume < 0 || strip.volume > MAX_VOLUME) {
      warnings.push(kind + '「' + strip.name + '」volume 超出 0–' + MAX_VOLUME);
    }
    if (isFiniteNum(strip.pan) && Math.abs(strip.pan) > 1) {
      warnings.push(kind + '「' + strip.name + '」pan 超出 -1..1');
    }
    (strip.effects || []).forEach(function (inst, i) {
      if (fx && !fx.has(inst.type)) {
        errors.push(kind + '「' + strip.name + '」效果 ' + i +
                    ' 未知類型 ' + inst.type);
      }
    });
  }
  (project.tracks || []).forEach(function (t) { checkStrip(t, '軌道'); });
  (project.buses || []).forEach(function (b) { checkStrip(b, '匯流排'); });
  if (project.master) checkStrip(
    Object.assign({ id: 'master', name: '主輸出' }, project.master), '主輸出');
  var routing = validateRouting(project);
  errors = errors.concat(routing.errors);
  warnings = warnings.concat(routing.warnings);
  if ((project.tracks || []).length === 0) warnings.push('專案沒有任何軌道');
  return { ok: errors.length === 0, errors: errors, warnings: warnings };
}
function stripSummary(project, strip, kind) {
  return {
    id: strip.id || 'master',
    name: strip.name || '主輸出',
    kind: kind,
    volumeDb: formatVolumeDb(strip.volume),
    panLabel: panToLabel(strip.pan || 0),
    mute: !!strip.mute,
    solo: !!strip.solo,
    effectCount: (strip.effects || []).length,
    activeEffectCount: (strip.effects || []).filter(function (e) {
      return !e.bypass;
    }).length,
    sendCount: Object.keys(strip.sends || {}).filter(function (k) {
      return strip.sends[k] > 0;
    }).length,
    audible: kind === 'track' ? isTrackAudible(project, strip)
      : kind === 'bus' ? isBusAudible(project, strip)
      : !strip.mute
  };
}
function projectReport(project) {
  return {
    name: project.name,
    trackCount: project.tracks.length,
    busCount: project.buses.length,
    tracks: project.tracks.map(function (t) {
      return stripSummary(project, t, 'track');
    }),
    buses: project.buses.map(function (b) {
      return stripSummary(project, b, 'bus');
    }),
    master: stripSummary(project, project.master, 'master'),
    anySolo: anySolo(project),
    validation: validateProject(project)
  };
}

/* ================= 混音歷史（復原/重做） ================= */
function makeMixerHistory(limit) {
  var maxEntries = limit || 50;
  var undoStack = [];
  var redoStack = [];
  return {
    push: function (project, label) {
      undoStack.push({
        label: label || '變更',
        snapshot: captureSnapshot(project),
        at: Date.now()
      });
      if (undoStack.length > maxEntries) undoStack.shift();
      redoStack = [];
    },
    undo: function (project) {
      if (undoStack.length === 0) return null;
      var entry = undoStack.pop();
      redoStack.push({
        label: entry.label,
        snapshot: captureSnapshot(project),
        at: Date.now()
      });
      applySnapshot(project, entry.snapshot);
      return entry.label;
    },
    redo: function (project) {
      if (redoStack.length === 0) return null;
      var entry = redoStack.pop();
      undoStack.push({
        label: entry.label,
        snapshot: captureSnapshot(project),
        at: Date.now()
      });
      applySnapshot(project, entry.snapshot);
      return entry.label;
    },
    canUndo: function () { return undoStack.length > 0; },
    canRedo: function () { return redoStack.length > 0; },
    labels: function () {
      return undoStack.map(function (e) { return e.label; });
    },
    clear: function () { undoStack = []; redoStack = []; }
  };
}

/* ================= 專案範本 ================= */
function bandTemplate() {
  var reverbBus = createBus({
    name: '殘響', volume: 0.8,
    effects: [{ type: 'reverb', params: { roomSize: 0.55, decay: 2.2, mix: 1 } }]
  });
  var delayBus = createBus({
    name: '延遲', volume: 0.7,
    effects: [{ type: 'delay', params: { timeMs: 375, feedback: 0.35, mode: 2, mix: 1 } }]
  });
  var drumBus = createBus({
    name: '鼓組', volume: 0.85,
    effects: [
      { type: 'compressor', params: { threshold: -14, ratio: 4, makeup: 3, mix: 0.8 } },
      { type: 'eq3', params: { lowGain: 2, highGain: 2 } }
    ]
  });
  var vocal = createTrack({
    name: '主唱', volume: 0.85,
    effects: [
      { type: 'peq', params: { hpFreq: 80 } },
      { type: 'compressor', params: { threshold: -18, ratio: 3.5, makeup: 4 } }
    ]
  });
  vocal.sends[reverbBus.id] = 0.28;
  vocal.sends[delayBus.id] = 0.16;
  var guitarL = createTrack({ name: '吉他 L', volume: 0.7, pan: -0.55 });
  var guitarR = createTrack({ name: '吉他 R', volume: 0.7, pan: 0.55 });
  guitarL.sends[reverbBus.id] = 0.14;
  guitarR.sends[reverbBus.id] = 0.14;
  var bass = createTrack({
    name: '貝斯', volume: 0.8,
    effects: [{ type: 'compressor', params: { threshold: -16, ratio: 4, makeup: 2 } }]
  });
  var kick = createTrack({ name: '大鼓', volume: 0.85, outputBusId: drumBus.id });
  var snare = createTrack({ name: '小鼓', volume: 0.8, outputBusId: drumBus.id });
  snare.sends[reverbBus.id] = 0.2;
  var hats = createTrack({ name: '踩鑔', volume: 0.6, pan: 0.2, outputBusId: drumBus.id });
  return createProject({
    name: '樂團範本',
    tracks: [vocal, guitarL, guitarR, bass, kick, snare, hats],
    buses: [reverbBus, delayBus, drumBus],
    master: createMaster({
      volume: 0.9,
      effects: [{ type: 'limiter', params: { ceiling: -0.3, threshold: -3 } }]
    })
  });
}
function podcastTemplate() {
  var host = createTrack({
    name: '主持人', volume: 0.85,
    effects: [
      { type: 'gate', params: { threshold: -42, range: -50 } },
      { type: 'deesser', params: { freq: 6500, amount: 6 } },
      { type: 'compressor', params: { threshold: -18, ratio: 3, makeup: 5 } },
      { type: 'eq3', params: { lowGain: -2, midGain: 1, highGain: 2 } }
    ]
  });
  var guest = createTrack({
    name: '來賓', volume: 0.82,
    effects: [
      { type: 'gate', params: { threshold: -44, range: -50 } },
      { type: 'compressor', params: { threshold: -18, ratio: 3, makeup: 5 } }
    ]
  });
  var music = createTrack({
    name: '背景音樂', volume: 0.35,
    effects: [{ type: 'eq3', params: { midGain: -3 } }]
  });
  return createProject({
    name: 'Podcast 範本',
    tracks: [host, guest, music],
    buses: [],
    master: createMaster({
      volume: 0.9,
      effects: [
        { type: 'compressor', params: { threshold: -14, ratio: 2.5, makeup: 2 } },
        { type: 'limiter', params: { ceiling: -1, threshold: -4 } }
      ]
    })
  });
}
function edmTemplate() {
  var reverbBus = createBus({
    name: '殘響', volume: 0.75,
    effects: [{ type: 'reverb', params: { roomSize: 0.7, decay: 3.4, mix: 1 } }]
  });
  var sidechainBus = createBus({ name: '側鏈群組', volume: 0.85 });
  var kick = createTrack({ name: 'Kick', volume: 0.9 });
  var bass = createTrack({
    name: 'Bass', volume: 0.8, outputBusId: sidechainBus.id,
    effects: [{ type: 'widener', params: { width: 0.4, monoBass: 1 } }]
  });
  var chords = createTrack({
    name: 'Chords', volume: 0.65, outputBusId: sidechainBus.id
  });
  chords.sends[reverbBus.id] = 0.3;
  var lead = createTrack({ name: 'Lead', volume: 0.75 });
  lead.sends[reverbBus.id] = 0.24;
  var hats = createTrack({ name: 'Hats', volume: 0.55, pan: 0.15 });
  return createProject({
    name: 'EDM 範本', bpm: 128,
    tracks: [kick, bass, chords, lead, hats],
    buses: [reverbBus, sidechainBus],
    master: createMaster({
      volume: 0.9,
      effects: [
        { type: 'multiband', params: { ratio: 2.4 } },
        { type: 'limiter', params: { ceiling: -0.3, threshold: -2.5 } }
      ]
    })
  });
}
var TEMPLATES = {
  band: { name: '樂團', create: bandTemplate },
  podcast: { name: 'Podcast', create: podcastTemplate },
  edm: { name: 'EDM', create: edmTemplate }
};
function listTemplates() {
  return Object.keys(TEMPLATES).map(function (key) {
    return { id: key, name: TEMPLATES[key].name };
  });
}
function createFromTemplate(id) {
  var template = TEMPLATES[id];
  return template ? template.create() : null;
}

/* ================= WAV 編碼（混音匯出） ================= */
function encodeWav(left, right, sampleRate, opts) {
  opts = opts || {};
  var bitDepth = opts.bitDepth || 16;
  var channels = right ? 2 : 1;
  var frames = left.length;
  var bytesPerSample = bitDepth === 32 ? 4 : bitDepth / 8;
  var blockAlign = channels * bytesPerSample;
  var dataSize = frames * blockAlign;
  var buffer = new ArrayBuffer(44 + dataSize);
  var view = new DataView(buffer);
  function writeString(offset, str) {
    for (var i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  }
  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, bitDepth === 32 ? 3 : 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);
  var dither = opts.dither !== false && bitDepth < 32;
  var seed = 987654321;
  function rand() {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  }
  var offset = 44;
  for (var i = 0; i < frames; i++) {
    for (var ch = 0; ch < channels; ch++) {
      var sample = clamp(ch === 0 ? left[i] : right[i], -1, 1);
      if (bitDepth === 16) {
        var d = dither ? (rand() + rand() - 1) / 32768 : 0;
        view.setInt16(offset, Math.round(clamp(sample + d, -1, 1) * 32767), true);
        offset += 2;
      } else if (bitDepth === 24) {
        var d24 = dither ? (rand() + rand() - 1) / 8388608 : 0;
        var v24 = Math.round(clamp(sample + d24, -1, 1) * 8388607);
        view.setUint8(offset, v24 & 0xff);
        view.setUint8(offset + 1, (v24 >> 8) & 0xff);
        view.setUint8(offset + 2, (v24 >> 16) & 0xff);
        offset += 3;
      } else {
        view.setFloat32(offset, sample, true);
        offset += 4;
      }
    }
  }
  return buffer;
}
function decodeWavHeader(buffer) {
  var view = new DataView(buffer);
  function readString(offset, length) {
    var str = '';
    for (var i = 0; i < length; i++) {
      str += String.fromCharCode(view.getUint8(offset + i));
    }
    return str;
  }
  if (readString(0, 4) !== 'RIFF' || readString(8, 4) !== 'WAVE') {
    throw new Error('不是有效的 WAV 檔案');
  }
  return {
    audioFormat: view.getUint16(20, true),
    channels: view.getUint16(22, true),
    sampleRate: view.getUint32(24, true),
    byteRate: view.getUint32(28, true),
    blockAlign: view.getUint16(32, true),
    bitDepth: view.getUint16(34, true),
    dataSize: view.getUint32(40, true)
  };
}


/* ================= 頻譜分析（Goertzel 頻段） ================= */
function goertzelPower(samples, freq, sampleRate) {
  var n = samples.length;
  if (n === 0) return 0;
  var k = Math.round(n * freq / sampleRate);
  var w = TAU * k / n;
  var coeff = 2 * Math.cos(w);
  var s0 = 0, s1 = 0, s2 = 0;
  for (var i = 0; i < n; i++) {
    // Hann 窗降低頻譜洩漏
    var windowed = samples[i] * (0.5 - 0.5 * Math.cos(TAU * i / (n - 1)));
    s0 = windowed + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  var power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
  return Math.max(0, power) / (n * n / 4);
}
var SPECTRUM_BANDS = [
  31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 12000, 16000
];
function spectrumBands(left, right, sampleRate) {
  var sr = sampleRate || 48000;
  var mono = new Float32Array(Math.min(left.length, right.length));
  for (var i = 0; i < mono.length; i++) {
    mono[i] = (left[i] + right[i]) / 2;
  }
  return SPECTRUM_BANDS.map(function (freq) {
    var power = goertzelPower(mono, freq, sr);
    return {
      freq: freq,
      db: 10 * Math.log10(power + 1e-12),
      magnitude: Math.sqrt(power)
    };
  });
}
function spectralCentroid(left, right, sampleRate) {
  var bands = spectrumBands(left, right, sampleRate);
  var weighted = 0, total = 0;
  bands.forEach(function (b) {
    weighted += b.freq * b.magnitude;
    total += b.magnitude;
  });
  return total > 0 ? weighted / total : 0;
}
function spectralBalanceReport(left, right, sampleRate) {
  var bands = spectrumBands(left, right, sampleRate);
  function bandEnergy(minF, maxF) {
    var sum = 0;
    bands.forEach(function (b) {
      if (b.freq >= minF && b.freq <= maxF) sum += b.magnitude * b.magnitude;
    });
    return 10 * Math.log10(sum + 1e-12);
  }
  var low = bandEnergy(20, 250);
  var mid = bandEnergy(250, 4000);
  var high = bandEnergy(4000, 20000);
  var notes = [];
  if (low > mid + 6) notes.push('低頻偏重，檢查貝斯/大鼓平衡');
  if (high > mid + 4) notes.push('高頻偏亮，檢查鑔與齒音');
  if (mid < low - 8 && mid < high - 8) notes.push('中頻凹陷，人聲可能被埋沒');
  if (notes.length === 0) notes.push('頻譜平衡大致合理（示意）');
  return {
    bands: bands,
    lowDb: low, midDb: mid, highDb: high,
    centroidHz: spectralCentroid(left, right, sampleRate),
    notes: notes
  };
}

/* ================= 響度範圍與動態分析（示意） ================= */
function loudnessRangeApprox(left, right, sampleRate) {
  var sr = sampleRate || 48000;
  var blockSamples = Math.floor(0.4 * sr);
  var blocks = [];
  for (var start = 0; start + blockSamples <= left.length;
       start += blockSamples) {
    var l = left.subarray(start, start + blockSamples);
    var r = right.subarray(start, start + blockSamples);
    var result = measureLufsApprox(l, r, sr);
    if (isFinite(result.integrated) && result.integrated > -70) {
      blocks.push(result.integrated);
    }
  }
  if (blocks.length === 0) {
    return { lra: 0, low: -Infinity, high: -Infinity, label: 'LRA（示意）' };
  }
  blocks.sort(function (a, b) { return a - b; });
  var low = blocks[Math.floor(blocks.length * 0.1)];
  var high = blocks[Math.min(blocks.length - 1,
    Math.floor(blocks.length * 0.95))];
  return { lra: high - low, low: low, high: high, label: 'LRA（示意）' };
}
function dynamicRangeReport(left, right, sampleRate) {
  var peakDb = Math.max(peakDbOf(left), peakDbOf(right));
  var rmsDb = (rmsDbOf(left) + rmsDbOf(right)) / 2;
  var lufs = measureLufsApprox(left, right, sampleRate);
  var lra = loudnessRangeApprox(left, right, sampleRate);
  return {
    peakDb: peakDb,
    truePeakDb: linToDb(Math.max(
      truePeakApprox(left), truePeakApprox(right)) + 1e-12),
    rmsDb: rmsDb,
    crestDb: peakDb - rmsDb,
    lufsIntegrated: lufs.integrated,
    lra: lra.lra,
    correlation: stereoCorrelation(left, right),
    width: stereoWidthMeasure(left, right),
    dcOffset: (dcOffsetOf(left) + dcOffsetOf(right)) / 2,
    label: '響度數據為示意近似，非認證量測'
  };
}

/* ================= 通道連結 / 複製設定 ================= */
function copyStripSettings(source, target, opts) {
  opts = opts || {};
  if (!opts.keepVolume) target.volume = source.volume;
  if (!opts.keepPan) target.pan = source.pan;
  target.inputTrimDb = source.inputTrimDb || 0;
  target.phaseInvert = !!source.phaseInvert;
  target.panLaw = source.panLaw || 'constantPower';
  if (!opts.keepEffects) {
    target.effects = (source.effects || []).map(cloneEffectInstance);
  }
  if (!opts.keepSends && source.sends && target.sends) {
    target.sends = Object.assign({}, source.sends);
    target.sendModes = Object.assign({}, source.sendModes || {});
  }
  return target;
}
function makeChannelLink(project, trackIds) {
  var members = trackIds.slice();
  var offsets = {};
  members.forEach(function (id) {
    var track = findTrack(project, id);
    offsets[id] = track ? volumeToDb(track.volume) : 0;
  });
  return {
    memberIds: members,
    setVolumeDb: function (db) {
      var first = findTrack(project, members[0]);
      if (!first) return;
      var delta = db - offsets[members[0]];
      members.forEach(function (id) {
        var track = findTrack(project, id);
        if (track) track.volume = dbToVolume(offsets[id] + delta);
      });
    },
    setMute: function (mute) {
      members.forEach(function (id) {
        var track = findTrack(project, id);
        if (track) track.mute = !!mute;
      });
    },
    setSolo: function (solo) {
      members.forEach(function (id) {
        var track = findTrack(project, id);
        if (track) track.solo = !!solo;
      });
    }
  };
}
function resetStrip(strip) {
  strip.volume = 0.8;
  strip.pan = 0;
  strip.mute = false;
  strip.solo = false;
  strip.inputTrimDb = 0;
  strip.phaseInvert = false;
  strip.effects = [];
  if (strip.sends) strip.sends = {};
  return strip;
}
function resetAllStrips(project) {
  project.tracks.forEach(resetStrip);
  project.buses.forEach(function (bus) {
    bus.volume = 0.85;
    bus.pan = 0;
    bus.mute = false;
    bus.solo = false;
    bus.effects = [];
  });
  project.master.volume = 0.9;
  project.master.pan = 0;
  project.master.mute = false;
  project.master.effects = [];
  return project;
}

/* ================= A/B 比較與參考匹配 ================= */
function makeABCompare(project) {
  var stateA = captureSnapshot(project);
  var stateB = null;
  var current = 'A';
  return {
    storeA: function () { stateA = captureSnapshot(project); },
    storeB: function () { stateB = captureSnapshot(project); },
    switchTo: function (which) {
      if (which === 'A' && stateA) {
        if (current === 'B') stateB = captureSnapshot(project);
        applySnapshot(project, stateA);
        current = 'A';
        return true;
      }
      if (which === 'B') {
        if (current === 'A') stateA = captureSnapshot(project);
        if (stateB) applySnapshot(project, stateB);
        current = 'B';
        return true;
      }
      return false;
    },
    current: function () { return current; },
    hasB: function () { return stateB !== null; }
  };
}
function referenceMatchReport(mixL, mixR, refL, refR, sampleRate) {
  var mix = dynamicRangeReport(mixL, mixR, sampleRate);
  var ref = dynamicRangeReport(refL, refR, sampleRate);
  var mixBands = spectrumBands(mixL, mixR, sampleRate);
  var refBands = spectrumBands(refL, refR, sampleRate);
  // 先以響度差正規化再比較頻譜形狀
  var loudnessDelta = ref.lufsIntegrated - mix.lufsIntegrated;
  var bandDeltas = mixBands.map(function (band, i) {
    return {
      freq: band.freq,
      deltaDb: (refBands[i].db - band.db) - loudnessDelta
    };
  });
  return {
    loudnessDeltaDb: loudnessDelta,
    peakDeltaDb: ref.peakDb - mix.peakDb,
    crestDeltaDb: ref.crestDb - mix.crestDb,
    widthDelta: ref.width - mix.width,
    bandDeltas: bandDeltas,
    suggestion: Math.abs(loudnessDelta) > 3
      ? '響度差異明顯，先以音量對齊再比較音色'
      : '響度接近，可直接比較頻譜差異（示意）'
  };
}

/* ================= 匯出規劃 ================= */
function planStemExport(project) {
  return project.tracks.map(function (track) {
    return {
      trackId: track.id,
      fileName: sanitizeFileName(track.name) + '.wav',
      audible: isTrackAudible(project, track),
      hasEffects: track.effects.length > 0,
      sendBuses: Object.keys(track.sends || {}).filter(function (id) {
        return track.sends[id] > 0;
      })
    };
  });
}
function sanitizeFileName(name) {
  var cleaned = String(name || 'track')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 60);
  return cleaned || 'track';
}
function estimateExportSize(durationSec, sampleRate, bitDepth, channels) {
  var bytes = durationSec * sampleRate * channels * (bitDepth / 8) + 44;
  return {
    bytes: Math.round(bytes),
    megabytes: bytes / (1024 * 1024),
    label: (bytes / (1024 * 1024)).toFixed(2) + ' MB（示意）'
  };
}
function mixdownAndEncode(project, renderTrackFn, opts) {
  opts = opts || {};
  var result = renderMixDSP(project, renderTrackFn, opts);
  var wav = encodeWav(result.left, result.right, result.sampleRate, {
    bitDepth: opts.bitDepth || 16,
    dither: opts.dither
  });
  return {
    wav: wav,
    peakDb: result.peakDb,
    lufsIntegrated: result.lufsIntegrated,
    durationSec: result.durationSec,
    fileName: sanitizeFileName(project.name) + '.wav'
  };
}


/* ================= 監聽混音（Cue Mix） ================= */
// 每位演出者獨立監聽混音：各軌監聽電平/聲像，與主混音分離
function createCueMix(name) {
  return {
    id: nextId('cue'),
    name: name || '監聽混音',
    volume: 0.85,
    levels: {}, // trackId -> {level, pan, mute}
    effects: []
  };
}
function setCueLevel(cue, trackId, level, pan) {
  var entry = cue.levels[trackId] || { level: 0, pan: 0, mute: false };
  entry.level = clamp(level, 0, MAX_VOLUME);
  if (pan !== undefined) entry.pan = clamp(pan, -1, 1);
  cue.levels[trackId] = entry;
  return entry;
}
function cueFromMainMix(project, name) {
  var cue = createCueMix(name);
  project.tracks.forEach(function (track) {
    cue.levels[track.id] = {
      level: track.volume,
      pan: track.pan,
      mute: track.mute
    };
  });
  return cue;
}
function renderCueMixDSP(project, cue, renderTrackFn, opts) {
  opts = opts || {};
  var sr = opts.sampleRate || project.sampleRate || 48000;
  var stems = {};
  var length = opts.lengthSamples || 0;
  project.tracks.forEach(function (track) {
    var stem = renderTrackFn ? renderTrackFn(track) : null;
    if (stem && stem.left) {
      stems[track.id] = stem;
      length = Math.max(length, stem.left.length);
    }
  });
  var outL = new Float32Array(length);
  var outR = new Float32Array(length);
  project.tracks.forEach(function (track) {
    var entry = cue.levels[track.id];
    var stem = stems[track.id];
    if (!entry || !stem || entry.mute || entry.level <= 0) return;
    var gains = panGains(entry.pan, 'constantPower');
    var gainL = entry.level * gains.left * Math.SQRT2 * cue.volume;
    var gainR = entry.level * gains.right * Math.SQRT2 * cue.volume;
    var n = Math.min(length, stem.left.length);
    for (var i = 0; i < n; i++) {
      outL[i] += sanitizeSample(stem.left[i]) * gainL;
      outR[i] += sanitizeSample((stem.right || stem.left)[i]) * gainR;
    }
  });
  return {
    left: outL, right: outR, sampleRate: sr,
    peakDb: Math.max(peakDbOf(outL), peakDbOf(outR))
  };
}

/* ================= 量表橋（多通道聚合） ================= */
function makeMeterBridge(project, opts) {
  var meters = {};
  function ensure(id) {
    if (!meters[id]) meters[id] = makeStereoMeter(opts);
    return meters[id];
  }
  project.tracks.forEach(function (t) { ensure(t.id); });
  project.buses.forEach(function (b) { ensure(b.id); });
  ensure('master');
  return {
    feed: function (stripId, left, right) {
      var meter = ensure(stripId);
      if (left && typeof left !== 'number') {
        meter.processBlock(left, right || left);
      } else {
        meter.process(left || 0, right || 0);
      }
    },
    read: function (stripId) {
      var meter = meters[stripId];
      if (!meter) return null;
      return {
        leftDb: meter.left.levelDb(),
        rightDb: meter.right.levelDb(),
        peakHoldDb: Math.max(
          meter.left.peakHoldDb(), meter.right.peakHoldDb()),
        clipped: meter.left.clipped() || meter.right.clipped()
      };
    },
    readAll: function () {
      var out = {};
      Object.keys(meters).forEach(function (id) {
        out[id] = this.read(id);
      }, this);
      return out;
    },
    anyClipped: function () {
      return Object.keys(meters).some(function (id) {
        return meters[id].left.clipped() || meters[id].right.clipped();
      });
    },
    clearClips: function () {
      Object.keys(meters).forEach(function (id) {
        meters[id].left.clearClip();
        meters[id].right.clearClip();
      });
    },
    reset: function () {
      Object.keys(meters).forEach(function (id) { meters[id].reset(); });
    }
  };
}

/* ================= 增益衰減歷史 ================= */
function makeGainReductionHistory(capacity) {
  var max = capacity || 512;
  var entries = [];
  return {
    push: function (timeSec, grDb) {
      entries.push({ time: timeSec, grDb: grDb });
      if (entries.length > max) entries.shift();
    },
    maxReductionDb: function () {
      var min = 0;
      entries.forEach(function (e) { if (e.grDb < min) min = e.grDb; });
      return min;
    },
    averageDb: function () {
      if (entries.length === 0) return 0;
      var sum = 0;
      entries.forEach(function (e) { sum += e.grDb; });
      return sum / entries.length;
    },
    entries: function () { return entries.slice(); },
    clear: function () { entries = []; }
  };
}


/* ================= 監聽控制區 ================= */
// 主監聽：dim（降低）、mono（單聲道檢查）、mute、參考電平
function makeMonitorSection(opts) {
  opts = opts || {};
  var state = {
    volume: clamp(isFiniteNum(opts.volume) ? opts.volume : 0.9, 0, MAX_VOLUME),
    dim: false,
    dimAmountDb: opts.dimAmountDb === undefined ? -18 : opts.dimAmountDb,
    mono: false,
    mute: false,
    swapChannels: false,
    invertPolarity: false
  };
  return {
    state: state,
    setVolume: function (v) { state.volume = clamp(v, 0, MAX_VOLUME); },
    toggleDim: function () { state.dim = !state.dim; return state.dim; },
    toggleMono: function () { state.mono = !state.mono; return state.mono; },
    toggleMute: function () { state.mute = !state.mute; return state.mute; },
    effectiveGain: function () {
      if (state.mute) return 0;
      var gain = state.volume;
      if (state.dim) gain *= dbToLin(state.dimAmountDb);
      if (state.invertPolarity) gain *= -1;
      return gain;
    },
    process: function (l, r) {
      var gain = this.effectiveGain();
      var outL = l, outR = r;
      if (state.swapChannels) { outL = r; outR = l; }
      if (state.mono) {
        var mono = (outL + outR) / 2;
        outL = mono; outR = mono;
      }
      return [outL * gain, outR * gain];
    },
    processBlock: function (inL, inR, outL, outR) {
      var n = Math.min(inL.length, inR.length);
      for (var i = 0; i < n; i++) {
        var o = this.process(inL[i], inR[i]);
        outL[i] = o[0]; outR[i] = o[1];
      }
      return n;
    },
    buildNode: function (ctx) {
      if (!hasWebAudio(ctx)) return null;
      var input = gainNode(ctx, 1);
      var gain = gainNode(ctx, this.effectiveGain());
      var output = gainNode(ctx, 1);
      input.connect(gain);
      gain.connect(output);
      var self = this;
      return {
        input: input, output: output,
        refresh: function () { gain.gain.value = self.effectiveGain(); },
        dispose: function () {
          [input, gain, output].forEach(function (n) {
            try { n.disconnect(); } catch (e) { /* 已斷開 */ }
          });
        }
      };
    }
  };
}
// 相位/極性檢查：兩訊號相關性與最佳對齊延遲（示意）
function polarityCheck(reference, target, maxLagSamples) {
  var maxLag = maxLagSamples || 64;
  var bestLag = 0;
  var bestCorr = -Infinity;
  var n = Math.min(reference.length, target.length);
  for (var lag = -maxLag; lag <= maxLag; lag++) {
    var sum = 0, sumRef = 0, sumTgt = 0, count = 0;
    for (var i = Math.max(0, -lag); i < n - Math.max(0, lag); i++) {
      var a = reference[i];
      var b = target[i + lag];
      sum += a * b;
      sumRef += a * a;
      sumTgt += b * b;
      count++;
    }
    if (count === 0) continue;
    var denom = Math.sqrt(sumRef * sumTgt);
    var corr = denom > 0 ? sum / denom : 0;
    if (Math.abs(corr) > Math.abs(bestCorr)) {
      bestCorr = corr;
      bestLag = lag;
    }
  }
  return {
    correlation: bestCorr,
    bestLagSamples: bestLag,
    inverted: bestCorr < -0.5,
    aligned: Math.abs(bestLag) <= 1,
    suggestion: bestCorr < -0.5
      ? '疑似極性反轉，建議啟用相位反轉'
      : (Math.abs(bestLag) > 1
        ? '偵測到時間偏移 ' + bestLag + ' 樣本，建議對齊'
        : '相位關係正常（示意）')
  };
}

/* ================= 匯出 ================= */
KOS.daw.mixer = {
  // 模型
  createTrack: createTrack,
  createBus: createBus,
  createMaster: createMaster,
  createProject: createProject,
  cloneTrack: cloneTrack,
  cloneBus: cloneBus,
  findTrack: findTrack,
  findBus: findBus,
  findGroup: findGroup,
  findVca: findVca,
  addTrack: addTrack,
  removeTrack: removeTrack,
  duplicateTrack: duplicateTrack,
  addBus: addBus,
  removeBus: removeBus,
  // 通道條
  setTrackVolume: setTrackVolume,
  setTrackVolumeDb: setTrackVolumeDb,
  nudgeTrackVolumeDb: nudgeTrackVolumeDb,
  setTrackPan: setTrackPan,
  setInputTrim: setInputTrim,
  setSend: setSend,
  getSend: getSend,
  getSendMode: getSendMode,
  clearSend: clearSend,
  addEffectToStrip: addEffectToStrip,
  removeEffectFromStrip: removeEffectFromStrip,
  moveEffectInStrip: moveEffectInStrip,
  setEffectBypass: setEffectBypass,
  setEffectParam: setEffectParam,
  // 靜音/獨奏
  anySolo: anySolo,
  isTrackAudible: isTrackAudible,
  isBusAudible: isBusAudible,
  audibleTrackIds: audibleTrackIds,
  toggleSolo: toggleSolo,
  clearAllSolos: clearAllSolos,
  clearAllMutes: clearAllMutes,
  setMuteGroupActive: setMuteGroupActive,
  effectiveTrackGain: effectiveTrackGain,
  effectiveTrackGainDb: effectiveTrackGainDb,
  // 數學
  dbToLin: dbToLin,
  linToDb: linToDb,
  volumeToDb: volumeToDb,
  dbToVolume: dbToVolume,
  formatDb: formatDb,
  formatVolumeDb: formatVolumeDb,
  faderPositionToDb: faderPositionToDb,
  dbToFaderPosition: dbToFaderPosition,
  faderPositionToVolume: faderPositionToVolume,
  volumeToFaderPosition: volumeToFaderPosition,
  PAN_LAWS: PAN_LAWS,
  panGains: panGains,
  panToLabel: panToLabel,
  applyPan: applyPan,
  MAX_VOLUME: MAX_VOLUME,
  MIN_DB: MIN_DB,
  // 量表
  peakOf: peakOf,
  peakDbOf: peakDbOf,
  rmsOf: rmsOf,
  rmsDbOf: rmsDbOf,
  crestFactorDb: crestFactorDb,
  dcOffsetOf: dcOffsetOf,
  zeroCrossingRate: zeroCrossingRate,
  truePeakApprox: truePeakApprox,
  makeMeterBallistics: makeMeterBallistics,
  makeStereoMeter: makeStereoMeter,
  dbToMeterPosition: dbToMeterPosition,
  meterZone: meterZone,
  METER_SCALE: METER_SCALE,
  kWeightingFilters: kWeightingFilters,
  makeLufsMeter: makeLufsMeter,
  measureLufsApprox: measureLufsApprox,
  stereoCorrelation: stereoCorrelation,
  makeCorrelationMeter: makeCorrelationMeter,
  goniometerPoints: goniometerPoints,
  stereoWidthMeasure: stereoWidthMeasure,
  monoCompatibility: monoCompatibility,
  // 增益結構 / 側鏈
  estimateSummedPeakDb: estimateSummedPeakDb,
  headroomReport: headroomReport,
  suggestTrackGainDb: suggestTrackGainDb,
  normalizeGainDb: normalizeGainDb,
  makeSidechainDucker: makeSidechainDucker,
  applyDuckingOffline: applyDuckingOffline,
  // 路由
  routingGraph: routingGraph,
  findRoutingCycles: findRoutingCycles,
  validateRouting: validateRouting,
  busProcessingOrder: busProcessingOrder,
  wouldCreateCycle: wouldCreateCycle,
  // 快照/場景
  captureSnapshot: captureSnapshot,
  applySnapshot: applySnapshot,
  morphSnapshots: morphSnapshots,
  storeScene: storeScene,
  recallScene: recallScene,
  morphScenes: morphScenes,
  deleteScene: deleteScene,
  diffSnapshots: diffSnapshots,
  // 自動化
  createAutomationLane: createAutomationLane,
  automationValueAt: automationValueAt,
  addAutomationPoint: addAutomationPoint,
  removeAutomationPointsInRange: removeAutomationPointsInRange,
  thinAutomation: thinAutomation,
  // 渲染 / 圖形
  renderMixDSP: renderMixDSP,
  renderTrackStem: renderTrackStem,
  buildMixerGraph: buildMixerGraph,
  applyFade: applyFade,
  normalizeBuffers: normalizeBuffers,
  // 序列化 / 範本 / 歷史 / WAV
  serializeProject: serializeProject,
  deserializeProject: deserializeProject,
  validateProject: validateProject,
  stripSummary: stripSummary,
  projectReport: projectReport,
  makeMixerHistory: makeMixerHistory,
  TEMPLATES: TEMPLATES,
  listTemplates: listTemplates,
  createFromTemplate: createFromTemplate,
  encodeWav: encodeWav,
  decodeWavHeader: decodeWavHeader,
  goertzelPower: goertzelPower,
  spectrumBands: spectrumBands,
  SPECTRUM_BANDS: SPECTRUM_BANDS,
  spectralCentroid: spectralCentroid,
  spectralBalanceReport: spectralBalanceReport,
  loudnessRangeApprox: loudnessRangeApprox,
  dynamicRangeReport: dynamicRangeReport,
  copyStripSettings: copyStripSettings,
  makeChannelLink: makeChannelLink,
  resetStrip: resetStrip,
  resetAllStrips: resetAllStrips,
  makeABCompare: makeABCompare,
  referenceMatchReport: referenceMatchReport,
  planStemExport: planStemExport,
  sanitizeFileName: sanitizeFileName,
  estimateExportSize: estimateExportSize,
  mixdownAndEncode: mixdownAndEncode,
  createCueMix: createCueMix,
  setCueLevel: setCueLevel,
  cueFromMainMix: cueFromMainMix,
  renderCueMixDSP: renderCueMixDSP,
  makeMeterBridge: makeMeterBridge,
  makeGainReductionHistory: makeGainReductionHistory,
  makeMonitorSection: makeMonitorSection,
  polarityCheck: polarityCheck
};
})();
