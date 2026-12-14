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
  function deepCopy(value) {
    if (value == null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(deepCopy);
    var out = {};
    var k;
    for (k in value) {
      if (Object.prototype.hasOwnProperty.call(value, k)) out[k] = deepCopy(value[k]);
    }
    return out;
  }
  function hashSeed(seed) {
    var s = String(seed == null ? 'sequencer' : seed);
    var h = 2166136261;
    var i;
    for (i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function makeRng(seed) {
    var state = hashSeed(seed) || 2246822519;
    function next() {
      state = (state + 1831565813) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    next.range = function (lo, hi) { return lo + next() * (hi - lo); };
    next.int = function (lo, hi) { return lo + Math.floor(next() * (hi - lo + 1)); };
    next.pick = function (arr) {
      if (!arr || !arr.length) return null;
      return arr[Math.floor(next() * arr.length)];
    };
    next.chance = function (p) { return next() < clamp(p, 0, 1); };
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
    return (prefix || 'seq') + '-' + idCounter;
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
  function theory() {
    return KOS.daw && KOS.daw.theory ? KOS.daw.theory : null;
  }

  var DRUM_VOICES = [
    { id: 'kick', name: '大鼓', en: 'Kick', pitch: 36, group: '低頻', defaultDensity: 0.25, color: '#e74c3c' },
    { id: 'kick2', name: '大鼓 2', en: 'Kick 2', pitch: 35, group: '低頻', defaultDensity: 0.12, color: '#c0392b' },
    { id: 'snare', name: '小鼓', en: 'Snare', pitch: 38, group: '中頻', defaultDensity: 0.13, color: '#f39c12' },
    { id: 'clap', name: '拍手', en: 'Clap', pitch: 39, group: '中頻', defaultDensity: 0.1, color: '#e67e22' },
    { id: 'rim', name: '邊擊', en: 'Rimshot', pitch: 37, group: '中頻', defaultDensity: 0.12, color: '#d35400' },
    { id: 'closed-hat', name: '閉合踩鑔', en: 'Closed Hat', pitch: 42, group: '高頻', defaultDensity: 0.5, color: '#f1c40f' },
    { id: 'open-hat', name: '開放踩鑔', en: 'Open Hat', pitch: 46, group: '高頻', defaultDensity: 0.1, color: '#f7dc6f' },
    { id: 'pedal-hat', name: '腳踏踩鑔', en: 'Pedal Hat', pitch: 44, group: '高頻', defaultDensity: 0.15, color: '#f9e79f' },
    { id: 'tom-low', name: '低音筒鼓', en: 'Low Tom', pitch: 41, group: '筒鼓', defaultDensity: 0.08, color: '#2980b9' },
    { id: 'tom-mid', name: '中音筒鼓', en: 'Mid Tom', pitch: 47, group: '筒鼓', defaultDensity: 0.08, color: '#3498db' },
    { id: 'tom-high', name: '高音筒鼓', en: 'High Tom', pitch: 50, group: '筒鼓', defaultDensity: 0.08, color: '#5dade2' },
    { id: 'crash', name: '碎音鈸', en: 'Crash', pitch: 49, group: '鈸', defaultDensity: 0.04, color: '#aed6f1' },
    { id: 'ride', name: '叮叮鈸', en: 'Ride', pitch: 51, group: '鈸', defaultDensity: 0.3, color: '#85c1e9' },
    { id: 'ride-bell', name: '鈸鈴', en: 'Ride Bell', pitch: 53, group: '鈸', defaultDensity: 0.12, color: '#7fb3d5' },
    { id: 'china', name: '中國鈸', en: 'China', pitch: 52, group: '鈸', defaultDensity: 0.04, color: '#a9cce3' },
    { id: 'shaker', name: '沙鈴', en: 'Shaker', pitch: 70, group: '打擊樂', defaultDensity: 0.5, color: '#82e0aa' },
    { id: 'tambourine', name: '鈴鼓', en: 'Tambourine', pitch: 54, group: '打擊樂', defaultDensity: 0.25, color: '#58d68d' },
    { id: 'cowbell', name: '牛鈴', en: 'Cowbell', pitch: 56, group: '打擊樂', defaultDensity: 0.12, color: '#2ecc71' },
    { id: 'conga-low', name: '低音康加鼓', en: 'Low Conga', pitch: 64, group: '打擊樂', defaultDensity: 0.18, color: '#27ae60' },
    { id: 'conga-high', name: '高音康加鼓', en: 'High Conga', pitch: 63, group: '打擊樂', defaultDensity: 0.18, color: '#229954' },
    { id: 'bongo-low', name: '低音邦哥鼓', en: 'Low Bongo', pitch: 61, group: '打擊樂', defaultDensity: 0.15, color: '#1abc9c' },
    { id: 'bongo-high', name: '高音邦哥鼓', en: 'High Bongo', pitch: 60, group: '打擊樂', defaultDensity: 0.15, color: '#16a085' },
    { id: 'clave', name: '響棒', en: 'Clave', pitch: 75, group: '打擊樂', defaultDensity: 0.2, color: '#9b59b6' },
    { id: 'woodblock', name: '木魚', en: 'Woodblock', pitch: 76, group: '打擊樂', defaultDensity: 0.15, color: '#8e44ad' },
    { id: 'triangle', name: '三角鐵', en: 'Triangle', pitch: 81, group: '打擊樂', defaultDensity: 0.12, color: '#bb8fce' },
    { id: 'snap', name: '彈指', en: 'Snap', pitch: 55, group: '中頻', defaultDensity: 0.12, color: '#ec7063' },
    { id: 'sub', name: 'Sub 低音', en: 'Sub', pitch: 31, group: '低頻', defaultDensity: 0.15, color: '#922b21' },
    { id: 'perc', name: '打擊樂', en: 'Percussion', pitch: 67, group: '打擊樂', defaultDensity: 0.2, color: '#45b39d' }
  ];
  var VOICE_BY_ID = {};
  (function indexVoices() {
    var i;
    for (i = 0; i < DRUM_VOICES.length; i++) VOICE_BY_ID[DRUM_VOICES[i].id] = DRUM_VOICES[i];
  })();
  function getVoice(voiceId) {
    return VOICE_BY_ID[voiceId] || DRUM_VOICES[0];
  }
  function listVoices(group) {
    return DRUM_VOICES.filter(function (voice) {
      return !group || voice.group === group;
    }).map(function (voice) { return deepCopy(voice); });
  }
  function voiceForPitch(pitch) {
    var i;
    for (i = 0; i < DRUM_VOICES.length; i++) {
      if (DRUM_VOICES[i].pitch === pitch) return deepCopy(DRUM_VOICES[i]);
    }
    return null;
  }

  var CONDITIONS = [
    { id: 'always', name: '永遠觸發' },
    { id: 'first', name: '僅第一次循環' },
    { id: 'not-first', name: '非第一次循環' },
    { id: 'fill', name: '僅過門時' },
    { id: 'not-fill', name: '非過門時' },
    { id: 'every-2', name: '每 2 次循環' },
    { id: 'every-3', name: '每 3 次循環' },
    { id: 'every-4', name: '每 4 次循環' },
    { id: 'prev', name: '前一步有觸發時' },
    { id: 'not-prev', name: '前一步未觸發時' }
  ];
  function createStep(options) {
    var opts = options || {};
    return {
      on: !!opts.on,
      velocity: clampInt(numOr(opts.velocity, 100), 1, 127),
      probability: clamp(numOr(opts.probability, 1), 0, 1),
      ratchet: clampInt(numOr(opts.ratchet, 1), 1, 8),
      flam: clamp(numOr(opts.flam, 0), 0, 0.2),
      microtiming: clamp(numOr(opts.microtiming, 0), -0.5, 0.5),
      pitch: opts.pitch == null ? null : clampInt(opts.pitch, 0, 127),
      pitchOffset: clampInt(numOr(opts.pitchOffset, 0), -36, 36),
      length: opts.length == null ? null : Math.max(0.01, opts.length),
      gate: clamp(numOr(opts.gate, 0.9), 0.02, 2),
      accent: !!opts.accent,
      tie: !!opts.tie,
      condition: opts.condition || 'always',
      nudge: clamp(numOr(opts.nudge, 0), -0.5, 0.5)
    };
  }
  function normalizeStep(step) {
    if (!step || typeof step !== 'object') return createStep();
    return createStep(step);
  }
  function cloneStep(step) {
    return createStep(normalizeStep(step));
  }
  function stepsFromString(text, options) {
    var opts = options || {};
    var steps = [];
    var i;
    var ch;
    var velocityMap = { x: 100, X: 127, o: 72, '.': 0, '-': 0, ' ': 0, g: 48, a: 118, f: 64 };
    for (i = 0; i < String(text).length; i++) {
      ch = String(text)[i];
      if (ch === '|') continue;
      var vel = velocityMap[ch];
      if (vel == null) vel = ch >= '1' && ch <= '9' ? 30 + Number(ch) * 10 : 0;
      steps.push(createStep({
        on: vel > 0,
        velocity: vel > 0 ? vel : numOr(opts.velocity, 100),
        accent: ch === 'X' || ch === 'a',
        probability: numOr(opts.probability, 1)
      }));
    }
    return steps;
  }
  function stepsToString(steps) {
    return steps.map(function (step) {
      if (!step.on) return '.';
      if (step.accent || step.velocity >= 118) return 'X';
      if (step.velocity <= 56) return 'g';
      if (step.velocity <= 84) return 'o';
      return 'x';
    }).join('');
  }
  function createLane(options) {
    var opts = options || {};
    var voice = opts.voice ? getVoice(opts.voice) : null;
    var length = clampInt(numOr(opts.length, opts.steps ? opts.steps.length : 16), 1, 256);
    var steps = [];
    var i;
    if (typeof opts.pattern === 'string') {
      steps = stepsFromString(opts.pattern, opts);
      length = steps.length;
    } else if (Array.isArray(opts.steps)) {
      steps = opts.steps.map(normalizeStep);
      length = steps.length;
    } else {
      for (i = 0; i < length; i++) steps.push(createStep());
    }
    return {
      id: opts.id || nextId('lane'),
      name: opts.name || (voice ? voice.name : '音軌列'),
      voice: opts.voice || null,
      pitch: clampInt(numOr(opts.pitch, voice ? voice.pitch : 60), 0, 127),
      length: length,
      steps: steps,
      mute: !!opts.mute,
      solo: !!opts.solo,
      volume: clamp(numOr(opts.volume, 1), 0, 1.5),
      pan: clamp(numOr(opts.pan, 0), -1, 1),
      swingOffset: clamp(numOr(opts.swingOffset, 0), -0.5, 0.5),
      humanize: clamp(numOr(opts.humanize, 0), 0, 1),
      color: opts.color || (voice ? voice.color : '#4a90d9'),
      chokeGroup: opts.chokeGroup || null
    };
  }
  function cloneLane(lane) {
    var copy = deepCopy(lane);
    copy.steps = lane.steps.map(cloneStep);
    return copy;
  }
  function createPattern(options) {
    var opts = options || {};
    var stepsPerBeat = clampInt(numOr(opts.stepsPerBeat, 4), 1, 16);
    var lanes = (opts.lanes || []).map(function (lane) {
      return lane && lane.steps ? cloneLane(lane) : createLane(lane);
    });
    var lengthSteps = clampInt(numOr(opts.lengthSteps,
      lanes.length ? Math.max.apply(null, lanes.map(function (l) { return l.length; })) : 16), 1, 1024);
    return {
      id: opts.id || nextId('pattern'),
      name: opts.name || '未命名樣式',
      lengthSteps: lengthSteps,
      stepsPerBeat: stepsPerBeat,
      lengthBeats: lengthSteps / stepsPerBeat,
      lanes: lanes,
      swing: clamp(numOr(opts.swing, 0), -0.9, 0.9),
      grooveId: opts.grooveId || null,
      bpm: opts.bpm == null ? null : clamp(opts.bpm, 20, 400),
      timeSig: opts.timeSig || [4, 4],
      color: opts.color || '#4a90d9'
    };
  }
  function clonePattern(pattern) {
    var copy = createPattern(pattern);
    copy.id = pattern.id;
    copy.lanes = pattern.lanes.map(cloneLane);
    return copy;
  }
  function emptyDrumPattern(name, lengthSteps) {
    var voices = ['kick', 'snare', 'closed-hat', 'open-hat', 'clap', 'tom-low', 'tom-mid', 'crash'];
    return createPattern({
      name: name || '鼓組樣式',
      lengthSteps: lengthSteps || 16,
      lanes: voices.map(function (voice) {
        return createLane({ voice: voice, length: lengthSteps || 16 });
      })
    });
  }
  function getLane(pattern, laneRef) {
    var i;
    if (typeof laneRef === 'number') return pattern.lanes[laneRef] || null;
    for (i = 0; i < pattern.lanes.length; i++) {
      if (pattern.lanes[i].id === laneRef || pattern.lanes[i].voice === laneRef ||
          pattern.lanes[i].name === laneRef) return pattern.lanes[i];
    }
    return null;
  }
  function addLane(pattern, laneOptions) {
    var lane = createLane(laneOptions || {});
    pattern.lanes.push(lane);
    return lane;
  }
  function removeLane(pattern, laneRef) {
    var lane = getLane(pattern, laneRef);
    if (!lane) return false;
    pattern.lanes = pattern.lanes.filter(function (l) { return l !== lane; });
    return true;
  }
  function setStep(pattern, laneRef, stepIndex, stepOptions) {
    var lane = getLane(pattern, laneRef);
    if (!lane) return null;
    var idx = mod(Math.round(stepIndex), lane.length);
    var current = lane.steps[idx];
    var merged = {};
    var k;
    for (k in current) merged[k] = current[k];
    for (k in (stepOptions || {})) merged[k] = stepOptions[k];
    lane.steps[idx] = createStep(merged);
    return lane.steps[idx];
  }
  function toggleStep(pattern, laneRef, stepIndex, velocity) {
    var lane = getLane(pattern, laneRef);
    if (!lane) return null;
    var idx = mod(Math.round(stepIndex), lane.length);
    lane.steps[idx].on = !lane.steps[idx].on;
    if (lane.steps[idx].on && velocity != null) {
      lane.steps[idx].velocity = clampInt(velocity, 1, 127);
    }
    return lane.steps[idx];
  }
  function clearLane(pattern, laneRef) {
    var lane = getLane(pattern, laneRef);
    if (!lane) return false;
    lane.steps = lane.steps.map(function () { return createStep(); });
    return true;
  }
  function clearPattern(pattern) {
    pattern.lanes.forEach(function (lane) {
      lane.steps = lane.steps.map(function () { return createStep(); });
    });
    return pattern;
  }
  function resizeLane(lane, newLength, mode) {
    var length = clampInt(newLength, 1, 256);
    var old = lane.steps;
    var steps = [];
    var i;
    for (i = 0; i < length; i++) {
      if (mode === 'repeat') steps.push(cloneStep(old[i % old.length]));
      else if (i < old.length) steps.push(cloneStep(old[i]));
      else steps.push(createStep());
    }
    lane.steps = steps;
    lane.length = length;
    return lane;
  }
  function resizePattern(pattern, lengthSteps, mode) {
    pattern.lengthSteps = clampInt(lengthSteps, 1, 1024);
    pattern.lengthBeats = pattern.lengthSteps / pattern.stepsPerBeat;
    pattern.lanes.forEach(function (lane) {
      resizeLane(lane, pattern.lengthSteps, mode);
    });
    return pattern;
  }
  function setLaneLength(pattern, laneRef, length) {
    var lane = getLane(pattern, laneRef);
    if (!lane) return null;
    return resizeLane(lane, length, 'repeat');
  }
  function patternCycleSteps(pattern) {
    var result = pattern.lengthSteps;
    var i;
    for (i = 0; i < pattern.lanes.length; i++) {
      result = lcm(result, pattern.lanes[i].length);
      if (result > 100000) break;
    }
    return result;
  }
  function laneDensity(lane) {
    if (!lane.steps.length) return 0;
    var on = lane.steps.filter(function (s) { return s.on; }).length;
    return Math.round(on / lane.steps.length * 1000) / 1000;
  }
  function patternDensity(pattern) {
    var total = 0;
    var on = 0;
    pattern.lanes.forEach(function (lane) {
      total += lane.steps.length;
      on += lane.steps.filter(function (s) { return s.on; }).length;
    });
    return total ? Math.round(on / total * 1000) / 1000 : 0;
  }
  function activeStepCount(pattern) {
    var count = 0;
    pattern.lanes.forEach(function (lane) {
      count += lane.steps.filter(function (s) { return s.on; }).length;
    });
    return count;
  }

  var PATTERN_PRESETS = [
    { id: 'house', name: 'House', genre: '電子', bpm: 124, swing: 0, lanes: {
      kick: 'x...x...x...x...', snare: '....x.......x...', 'closed-hat': '..x...x...x...x.',
      'open-hat': '..x...x...x...x.', clap: '....x.......x...', shaker: 'x.x.x.x.x.x.x.x.' } },
    { id: 'techno', name: 'Techno', genre: '電子', bpm: 130, swing: 0, lanes: {
      kick: 'x...x...x...x...', 'closed-hat': '..x...x...x...x.', 'open-hat': '..............x.',
      clap: '....x.......x...', ride: 'x.x.x.x.x.x.x.x.', perc: '..x...x...x...x.' } },
    { id: 'hiphop', name: 'Hip-Hop Boom Bap', genre: '嘻哈', bpm: 90, swing: 0.35, lanes: {
      kick: 'x.....x...x.....', snare: '....x.......x...', 'closed-hat': 'x.x.x.x.x.x.x.x.',
      'open-hat': '..............x.', shaker: '..x...x...x...x.' } },
    { id: 'trap', name: 'Trap', genre: '嘻哈', bpm: 140, swing: 0, lanes: {
      kick: 'x.....x...x.....', snare: '........x.......', 'closed-hat': 'x.xxx.x.x.xxx.x.',
      'open-hat': '..............x.', clap: '........x.......' } },
    { id: 'drill', name: 'UK Drill', genre: '嘻哈', bpm: 142, swing: 0.1, lanes: {
      kick: 'x.....x....x....', snare: '......x.....x...', 'closed-hat': 'x.x.x.xxx.x.x.x.',
      'open-hat': '..............x.' } },
    { id: 'dnb', name: 'Drum & Bass', genre: '電子', bpm: 174, swing: 0, lanes: {
      kick: 'x.....x...x.....', snare: '....x.......x...', 'closed-hat': 'x.x.x.x.x.x.x.x.',
      'open-hat': '..x.......x.....', ride: '..x...x...x...x.' } },
    { id: 'breakbeat', name: 'Breakbeat', genre: '電子', bpm: 130, swing: 0.15, lanes: {
      kick: 'x.....x..x......', snare: '....x..x....x...', 'closed-hat': 'x.x.x.x.x.x.x.x.',
      'open-hat': '..............x.', perc: '..x...x...x...x.' } },
    { id: 'funk', name: 'Funk', genre: '放克', bpm: 105, swing: 0.2, lanes: {
      kick: 'x..x..x...x.....', snare: '....x..g....x.g.', 'closed-hat': 'x.xxx.xxx.xxx.xx',
      'open-hat': '..............x.', perc: '..x...x...x...x.' } },
    { id: 'rock', name: '搖滾 Rock', genre: '搖滾', bpm: 120, swing: 0, lanes: {
      kick: 'x.....x.x.......', snare: '....x.......x...', 'closed-hat': 'x.x.x.x.x.x.x.x.',
      crash: 'x...............', 'tom-mid': '..............xx' } },
    { id: 'metal', name: '金屬 Metal', genre: '搖滾', bpm: 160, swing: 0, lanes: {
      kick: 'x.xxx.x.x.xxx.x.', snare: '....x.......x...', 'closed-hat': 'x.x.x.x.x.x.x.x.',
      crash: 'x.......x.......', 'tom-low': '..............xx' } },
    { id: 'pop', name: '流行 Pop', genre: '流行', bpm: 118, swing: 0, lanes: {
      kick: 'x...x...x...x...', snare: '....x.......x...', 'closed-hat': 'x.x.x.x.x.x.x.x.',
      clap: '....x.......x...', shaker: '..x...x...x...x.' } },
    { id: 'reggae', name: '雷鬼 One Drop', genre: '雷鬼', bpm: 75, swing: 0.1, lanes: {
      kick: '........x.......', snare: '........x.......', 'closed-hat': 'x.x.x.x.x.x.x.x.',
      rim: '....x.......x...', shaker: '..x...x...x...x.' } },
    { id: 'bossa', name: 'Bossa Nova', genre: '拉丁', bpm: 130, swing: 0.08, lanes: {
      kick: 'x.....x...x.....', rim: 'x..x..x...x..x..', 'closed-hat': 'x.x.x.x.x.x.x.x.',
      shaker: 'x.xxx.xxx.xxx.xx', 'conga-low': '..x...x...x...x.' } },
    { id: 'samba', name: 'Samba', genre: '拉丁', bpm: 100, swing: 0.12, lanes: {
      kick: 'x..x..x.x..x..x.', snare: '..x...x...x...x.', 'closed-hat': 'x.xxx.xxx.xxx.xx',
      shaker: 'xxxxxxxxxxxxxxxx', tambourine: '..x...x...x...x.' } },
    { id: 'afrobeat', name: 'Afrobeat', genre: '世界', bpm: 112, swing: 0.15, lanes: {
      kick: 'x..x....x..x....', snare: '....x..x....x...', 'closed-hat': 'x.xx.xx.xx.xx.xx',
      shaker: 'x.x.x.x.x.x.x.x.', 'conga-high': '..x...x...x...x.', cowbell: 'x..x..x...x..x..' } },
    { id: 'disco', name: 'Disco', genre: '放克', bpm: 118, swing: 0, lanes: {
      kick: 'x...x...x...x...', snare: '....x.......x...', 'closed-hat': 'x.x.x.x.x.x.x.x.',
      'open-hat': '..x...x...x...x.', tambourine: '..x...x...x...x.' } },
    { id: 'electro', name: 'Electro', genre: '電子', bpm: 122, swing: 0, lanes: {
      kick: 'x.....x...x.....', snare: '....x.......x...', 'closed-hat': '..x...x...x...x.',
      cowbell: 'x.....x...x.....', perc: '....x.......x...' } },
    { id: 'jazz-swing', name: '爵士 Swing', genre: '爵士', bpm: 160, swing: 0.55, lanes: {
      kick: 'x.......x.......', snare: '..g...g...g...g.', ride: 'x..x.x..x..x.x..',
      'pedal-hat': '....x.......x...', 'tom-mid': '..............g.' } },
    { id: 'lofi', name: 'Lo-fi', genre: '嘻哈', bpm: 82, swing: 0.45, lanes: {
      kick: 'x.....x...x.....', snare: '....x.......x...', 'closed-hat': 'x.x.x.x.x.x.x.x.',
      perc: '..x...x...x...x.', shaker: 'x...x...x...x...' } },
    { id: 'garage', name: 'UK Garage', genre: '電子', bpm: 132, swing: 0.3, lanes: {
      kick: 'x.....x...x.....', snare: '....x.......x...', 'closed-hat': '..x...x...x...x.',
      'open-hat': '......x.......x.', shaker: 'x.x.x.x.x.x.x.x.' } },
    { id: 'dubstep', name: 'Dubstep 半拍', genre: '電子', bpm: 140, swing: 0, lanes: {
      kick: 'x.....x.........', snare: '........x.......', 'closed-hat': 'x.x.x.x.x.x.x.x.',
      perc: '..x...x...x...x.' } },
    { id: 'country', name: '鄉村 Country', genre: '鄉村', bpm: 110, swing: 0.05, lanes: {
      kick: 'x...x...x...x...', snare: '....x.......x...', 'closed-hat': 'x.x.x.x.x.x.x.x.',
      tambourine: '..x...x...x...x.' } },
    { id: 'waltz', name: '華爾滋 3/4', genre: '古典', bpm: 140, swing: 0, lanes: {
      kick: 'x...........', snare: '....x...x...', 'closed-hat': 'x...x...x...',
      shaker: '..x...x...x.' } },
    { id: 'tresillo', name: 'Tresillo 節奏', genre: '拉丁', bpm: 100, swing: 0, lanes: {
      kick: 'x..x..x.........', snare: '....x.......x...', clave: 'x..x..x.........',
      'closed-hat': 'x.x.x.x.x.x.x.x.' } }
  ];
  function listPatternPresets(genre) {
    return PATTERN_PRESETS.filter(function (preset) {
      return !genre || preset.genre === genre;
    }).map(function (preset) {
      return {
        id: preset.id,
        name: preset.name,
        genre: preset.genre,
        bpm: preset.bpm,
        swing: preset.swing,
        voices: Object.keys(preset.lanes)
      };
    });
  }
  function patternFromPreset(presetId) {
    var preset = null;
    var i;
    for (i = 0; i < PATTERN_PRESETS.length; i++) {
      if (PATTERN_PRESETS[i].id === presetId) preset = PATTERN_PRESETS[i];
    }
    if (!preset) preset = PATTERN_PRESETS[0];
    var lanes = Object.keys(preset.lanes).map(function (voice) {
      return createLane({ voice: voice, pattern: preset.lanes[voice] });
    });
    return createPattern({
      name: preset.name,
      lanes: lanes,
      bpm: preset.bpm,
      swing: preset.swing,
      lengthSteps: lanes[0] ? lanes[0].length : 16
    });
  }
  function euclidean(pulses, steps, rotation) {
    var t = theory();
    if (t && t.euclideanRhythm) return t.euclideanRhythm(pulses, steps, rotation);
    var p = clampInt(pulses, 0, 1024);
    var s = clampInt(steps, 1, 1024);
    var pattern = [];
    var i;
    var bucket = 0;
    for (i = 0; i < s; i++) {
      bucket += p;
      if (bucket >= s) {
        bucket -= s;
        pattern.push(1);
      } else {
        pattern.push(0);
      }
    }
    var shift = mod(Math.round(rotation || 0), s);
    return pattern.slice(shift).concat(pattern.slice(0, shift));
  }
  function euclideanFillLane(pattern, laneRef, pulses, options) {
    var opts = options || {};
    var lane = getLane(pattern, laneRef);
    if (!lane) return null;
    var rhythm = euclidean(pulses, lane.length, opts.rotation || 0);
    var i;
    for (i = 0; i < lane.length; i++) {
      lane.steps[i] = createStep({
        on: !!rhythm[i],
        velocity: clampInt(numOr(opts.velocity, 100) + (i % 4 === 0 ? 12 : 0), 1, 127),
        probability: numOr(opts.probability, 1),
        accent: i % 4 === 0 && !!rhythm[i]
      });
    }
    return lane;
  }
  function euclideanPattern(voicePulses, lengthSteps, options) {
    var opts = options || {};
    var pattern = createPattern({
      name: opts.name || '歐幾里得樣式',
      lengthSteps: lengthSteps || 16,
      stepsPerBeat: opts.stepsPerBeat || 4
    });
    Object.keys(voicePulses).forEach(function (voice, index) {
      var lane = addLane(pattern, { voice: voice, length: lengthSteps || 16 });
      euclideanFillLane(pattern, lane.id, voicePulses[voice], {
        rotation: opts.rotations && opts.rotations[voice] ? opts.rotations[voice] : index
      });
    });
    return pattern;
  }
  function rotateLane(pattern, laneRef, amount) {
    var lane = getLane(pattern, laneRef);
    if (!lane) return null;
    var shift = mod(Math.round(amount || 0), lane.length);
    lane.steps = lane.steps.slice(lane.length - shift).concat(lane.steps.slice(0, lane.length - shift));
    return lane;
  }
  function rotatePattern(pattern, amount) {
    pattern.lanes.forEach(function (lane) {
      rotateLane(pattern, lane.id, amount);
    });
    return pattern;
  }
  function reverseLane(pattern, laneRef) {
    var lane = getLane(pattern, laneRef);
    if (!lane) return null;
    lane.steps = lane.steps.slice().reverse().map(cloneStep);
    return lane;
  }
  function reversePattern(pattern) {
    pattern.lanes.forEach(function (lane) { reverseLane(pattern, lane.id); });
    return pattern;
  }
  function invertLane(pattern, laneRef) {
    var lane = getLane(pattern, laneRef);
    if (!lane) return null;
    lane.steps.forEach(function (step) { step.on = !step.on; });
    return lane;
  }
  function invertPattern(pattern) {
    pattern.lanes.forEach(function (lane) { invertLane(pattern, lane.id); });
    return pattern;
  }
  function mirrorLane(pattern, laneRef) {
    var lane = getLane(pattern, laneRef);
    if (!lane) return null;
    var half = Math.floor(lane.length / 2);
    var i;
    for (i = 0; i < half; i++) {
      lane.steps[lane.length - 1 - i] = cloneStep(lane.steps[i]);
    }
    return lane;
  }
  function shiftLaneVelocity(pattern, laneRef, amount) {
    var lane = getLane(pattern, laneRef);
    if (!lane) return null;
    lane.steps.forEach(function (step) {
      step.velocity = clampInt(step.velocity + amount, 1, 127);
    });
    return lane;
  }
  function setLaneDensity(pattern, laneRef, density, options) {
    var opts = options || {};
    var lane = getLane(pattern, laneRef);
    if (!lane) return null;
    var rng = makeRng(opts.seed == null ? 'density-' + lane.id : opts.seed);
    var target = clampInt(clamp(density, 0, 1) * lane.length, 0, lane.length);
    var current = lane.steps.filter(function (s) { return s.on; }).length;
    var indices = rng.shuffle(lane.steps.map(function (_, i) { return i; }));
    var i;
    var idx;
    if (current < target) {
      for (i = 0; i < indices.length && current < target; i++) {
        idx = indices[i];
        if (!lane.steps[idx].on) {
          lane.steps[idx].on = true;
          lane.steps[idx].velocity = clampInt(numOr(opts.velocity, 96) + rng.range(-12, 12), 1, 127);
          current += 1;
        }
      }
    } else if (current > target) {
      var removable = indices.filter(function (index) {
        return lane.steps[index].on && index % 4 !== 0;
      }).concat(indices.filter(function (index) {
        return lane.steps[index].on && index % 4 === 0;
      }));
      for (i = 0; i < removable.length && current > target; i++) {
        lane.steps[removable[i]].on = false;
        current -= 1;
      }
    }
    return lane;
  }
  function thinPattern(pattern, amount, seed) {
    var rng = makeRng(seed == null ? 'thin' : seed);
    pattern.lanes.forEach(function (lane) {
      lane.steps.forEach(function (step, index) {
        if (step.on && index % 4 !== 0 && rng.chance(clamp(amount, 0, 1))) step.on = false;
      });
    });
    return pattern;
  }
  function densifyPattern(pattern, amount, seed) {
    var rng = makeRng(seed == null ? 'dense' : seed);
    pattern.lanes.forEach(function (lane) {
      var voice = lane.voice ? getVoice(lane.voice) : null;
      var base = voice ? voice.defaultDensity : 0.25;
      lane.steps.forEach(function (step) {
        if (!step.on && rng.chance(clamp(amount, 0, 1) * base)) {
          step.on = true;
          step.velocity = clampInt(rng.range(56, 104), 1, 127);
        }
      });
    });
    return pattern;
  }
  function complementLane(pattern, sourceRef, targetRef) {
    var source = getLane(pattern, sourceRef);
    var target = getLane(pattern, targetRef);
    if (!source || !target) return null;
    var i;
    for (i = 0; i < target.length; i++) {
      target.steps[i].on = !source.steps[i % source.length].on;
    }
    return target;
  }
  function interleaveLanes(pattern, laneRefs, targetRef) {
    var target = getLane(pattern, targetRef);
    if (!target) return null;
    var lanes = laneRefs.map(function (ref) { return getLane(pattern, ref); }).filter(Boolean);
    var i;
    for (i = 0; i < target.length; i++) {
      var lane = lanes[i % lanes.length];
      target.steps[i] = cloneStep(lane.steps[i % lane.length]);
    }
    return target;
  }
  function copyLaneRange(pattern, laneRef, start, length) {
    var lane = getLane(pattern, laneRef);
    if (!lane) return [];
    var out = [];
    var i;
    for (i = 0; i < length; i++) {
      out.push(cloneStep(lane.steps[mod(start + i, lane.length)]));
    }
    return out;
  }
  function pasteLaneRange(pattern, laneRef, start, steps) {
    var lane = getLane(pattern, laneRef);
    if (!lane) return null;
    var i;
    for (i = 0; i < steps.length; i++) {
      lane.steps[mod(start + i, lane.length)] = cloneStep(steps[i]);
    }
    return lane;
  }
  function duplicatePatternHalf(pattern) {
    pattern.lanes.forEach(function (lane) {
      var half = Math.floor(lane.length / 2);
      var i;
      for (i = 0; i < half; i++) {
        if (i + half < lane.length) lane.steps[i + half] = cloneStep(lane.steps[i]);
      }
    });
    return pattern;
  }
  function callAndResponse(pattern, laneRef) {
    var lane = getLane(pattern, laneRef);
    if (!lane) return null;
    var half = Math.floor(lane.length / 2);
    var i;
    for (i = 0; i < half; i++) {
      var source = lane.steps[i];
      var targetIndex = lane.length - 1 - i;
      lane.steps[targetIndex] = createStep({
        on: source.on,
        velocity: clampInt(source.velocity * 0.9, 1, 127),
        probability: source.probability
      });
    }
    return lane;
  }
  function transformPattern(pattern, transformId, options) {
    var opts = options || {};
    var copy = clonePattern(pattern);
    switch (transformId) {
      case 'rotate':
        return rotatePattern(copy, opts.amount || 1);
      case 'reverse':
        return reversePattern(copy);
      case 'invert':
        return invertPattern(copy);
      case 'thin':
        return thinPattern(copy, opts.amount || 0.3, opts.seed);
      case 'densify':
        return densifyPattern(copy, opts.amount || 0.3, opts.seed);
      case 'mirror':
        copy.lanes.forEach(function (lane) { mirrorLane(copy, lane.id); });
        return copy;
      case 'duplicate-half':
        return duplicatePatternHalf(copy);
      case 'humanize':
        return humanizePattern(copy, opts);
      case 'mutate':
        return mutatePattern(copy, opts);
      default:
        return copy;
    }
  }
  var TRANSFORMS = [
    { id: 'rotate', name: '旋轉（位移）' },
    { id: 'reverse', name: '逆行' },
    { id: 'invert', name: '反轉開關' },
    { id: 'thin', name: '變稀疏' },
    { id: 'densify', name: '變密集' },
    { id: 'mirror', name: '鏡像' },
    { id: 'duplicate-half', name: '前半複製到後半' },
    { id: 'humanize', name: '人性化' },
    { id: 'mutate', name: '突變' }
  ];

  var MPC_SWING = [
    { percent: 50, name: '直（無 Swing）', amount: 0 },
    { percent: 54, name: 'MPC 54%', amount: 0.08 },
    { percent: 58, name: 'MPC 58%', amount: 0.16 },
    { percent: 60, name: 'MPC 60%', amount: 0.2 },
    { percent: 62, name: 'MPC 62%', amount: 0.24 },
    { percent: 66, name: 'MPC 66%（三連音感）', amount: 0.32 },
    { percent: 70, name: 'MPC 70%', amount: 0.4 },
    { percent: 75, name: 'MPC 75%（附點感）', amount: 0.5 }
  ];
  function swingAmountFromPercent(percent) {
    return clamp((numOr(percent, 50) - 50) / 50, -0.9, 0.9);
  }
  function swingPercentFromAmount(amount) {
    return Math.round(50 + clamp(amount, -0.9, 0.9) * 50);
  }
  function grooveOffsets(stepsPerBeat, swing) {
    var offsets = [];
    var i;
    for (i = 0; i < stepsPerBeat * 4; i++) {
      offsets.push(i % 2 === 1 ? clamp(swing, -0.9, 0.9) / stepsPerBeat * 0.5 : 0);
    }
    return offsets;
  }
  var GROOVE_TEMPLATES = [
    { id: 'straight', name: '直拍', offsets: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], velocityCurve: [1, 0.85, 0.95, 0.85] },
    { id: 'mpc-54', name: 'MPC 54%', offsets: grooveOffsets(4, 0.08), velocityCurve: [1, 0.85, 0.95, 0.85] },
    { id: 'mpc-58', name: 'MPC 58%', offsets: grooveOffsets(4, 0.16), velocityCurve: [1, 0.85, 0.95, 0.85] },
    { id: 'mpc-62', name: 'MPC 62%', offsets: grooveOffsets(4, 0.24), velocityCurve: [1, 0.82, 0.95, 0.82] },
    { id: 'mpc-66', name: 'MPC 66% 三連音', offsets: grooveOffsets(4, 0.32), velocityCurve: [1, 0.8, 0.95, 0.8] },
    { id: 'shuffle', name: 'Shuffle 洗牌', offsets: grooveOffsets(4, 0.38), velocityCurve: [1, 0.75, 0.9, 0.75] },
    { id: 'laid-back', name: 'Laid-back 後拖', offsets: [0.015, 0.03, 0.015, 0.03, 0.02, 0.035, 0.02, 0.035, 0.015, 0.03, 0.015, 0.03, 0.02, 0.035, 0.02, 0.04], velocityCurve: [0.95, 0.85, 0.95, 0.85] },
    { id: 'pushed', name: 'Pushed 前推', offsets: [-0.015, -0.01, -0.015, -0.01, -0.02, -0.01, -0.02, -0.01, -0.015, -0.01, -0.015, -0.01, -0.02, -0.01, -0.02, -0.01], velocityCurve: [1.05, 0.9, 1, 0.9] },
    { id: 'funk-groove', name: '放克律動', offsets: [0, 0.012, -0.008, 0.02, 0, 0.012, -0.008, 0.024, 0, 0.012, -0.008, 0.02, 0, 0.016, -0.004, 0.028], velocityCurve: [1.1, 0.7, 0.9, 0.75] },
    { id: 'hiphop-dilla', name: 'Dilla 式拖拍（示意）', offsets: [0, 0.035, 0.01, 0.045, 0.005, 0.04, 0.015, 0.05, 0, 0.035, 0.01, 0.045, 0.005, 0.04, 0.02, 0.055], velocityCurve: [1, 0.8, 0.9, 0.75] },
    { id: 'house-groove', name: 'House 律動', offsets: [0, 0.008, 0.004, 0.012, 0, 0.008, 0.004, 0.012, 0, 0.008, 0.004, 0.012, 0, 0.008, 0.004, 0.016], velocityCurve: [1, 0.85, 0.95, 0.85] },
    { id: 'garage-shuffle', name: 'Garage Shuffle', offsets: grooveOffsets(4, 0.28), velocityCurve: [1, 0.8, 0.92, 0.8] },
    { id: 'bossa-groove', name: 'Bossa 律動', offsets: [0, 0.01, 0, 0.014, 0, 0.01, 0, 0.014, 0, 0.01, 0, 0.014, 0, 0.01, 0, 0.018], velocityCurve: [1, 0.85, 0.9, 0.85] },
    { id: 'samba-groove', name: 'Samba 律動', offsets: [0, -0.012, 0.008, 0.02, 0, -0.012, 0.008, 0.02, 0, -0.012, 0.008, 0.02, 0, -0.008, 0.012, 0.024], velocityCurve: [1, 0.8, 0.9, 0.85] },
    { id: 'reggae-groove', name: '雷鬼律動', offsets: [0, 0.02, 0.01, 0.03, 0, 0.02, 0.01, 0.03, 0, 0.02, 0.01, 0.03, 0, 0.02, 0.01, 0.035], velocityCurve: [0.9, 0.85, 1, 0.85] },
    { id: 'jazz-ride', name: '爵士 Ride 律動', offsets: grooveOffsets(4, 0.42), velocityCurve: [1, 0.7, 0.85, 0.7] },
    { id: 'drunk', name: '微醺不穩（示意）', offsets: [0, 0.03, -0.015, 0.04, 0.01, -0.02, 0.035, 0.005, -0.01, 0.045, 0.02, -0.025, 0.015, 0.05, -0.005, 0.03], velocityCurve: [1, 0.75, 0.95, 0.8] }
  ];
  function getGroove(grooveId) {
    var i;
    for (i = 0; i < GROOVE_TEMPLATES.length; i++) {
      if (GROOVE_TEMPLATES[i].id === grooveId) return GROOVE_TEMPLATES[i];
    }
    return GROOVE_TEMPLATES[0];
  }
  function listGrooves() {
    return GROOVE_TEMPLATES.map(function (groove) {
      return { id: groove.id, name: groove.name, offsets: groove.offsets.slice() };
    });
  }
  function extractGroove(notes, stepsPerBeat) {
    var spb = clampInt(numOr(stepsPerBeat, 4), 1, 16);
    var stepBeats = 1 / spb;
    var sums = [];
    var counts = [];
    var i;
    for (i = 0; i < spb * 4; i++) {
      sums.push(0);
      counts.push(0);
    }
    (notes || []).forEach(function (note) {
      var index = Math.round(note.start / stepBeats);
      var offset = note.start - index * stepBeats;
      var slot = mod(index, spb * 4);
      sums[slot] += offset;
      counts[slot] += 1;
    });
    return {
      id: 'extracted',
      name: '擷取的律動',
      offsets: sums.map(function (sum, idx) {
        return counts[idx] ? Math.round(sum / counts[idx] * 10000) / 10000 : 0;
      }),
      counts: counts
    };
  }
  function applyGrooveToNotes(notes, grooveId, amount) {
    var groove = typeof grooveId === 'string' ? getGroove(grooveId) : grooveId;
    var amt = clamp(numOr(amount, 1), 0, 2);
    return (notes || []).map(function (note) {
      var copy = deepCopy(note);
      var stepIndex = Math.round(note.start * 4);
      copy.start = Math.max(0, note.start + groove.offsets[mod(stepIndex, groove.offsets.length)] * amt);
      if (groove.velocityCurve) {
        copy.velocity = clampInt(note.velocity * groove.velocityCurve[mod(stepIndex, groove.velocityCurve.length)], 1, 127);
      }
      return copy;
    }).sort(function (a, b) { return a.start - b.start; });
  }
  function conditionPasses(condition, context) {
    var ctx = context || {};
    var cycle = ctx.cycle || 0;
    switch (condition) {
      case 'first':
        return cycle === 0;
      case 'not-first':
        return cycle > 0;
      case 'fill':
        return !!ctx.fill;
      case 'not-fill':
        return !ctx.fill;
      case 'every-2':
        return cycle % 2 === 1;
      case 'every-3':
        return cycle % 3 === 2;
      case 'every-4':
        return cycle % 4 === 3;
      case 'prev':
        return !!ctx.prevTriggered;
      case 'not-prev':
        return !ctx.prevTriggered;
      default:
        return true;
    }
  }
  function renderPattern(pattern, options) {
    var opts = options || {};
    var rng = makeRng(opts.seed == null ? 'render-' + pattern.id : opts.seed);
    var cycles = clampInt(numOr(opts.cycles, 1), 1, 512);
    var startBeat = numOr(opts.startBeat, 0);
    var stepBeats = 1 / pattern.stepsPerBeat;
    var groove = opts.grooveId ? getGroove(opts.grooveId)
      : (pattern.grooveId ? getGroove(pattern.grooveId) : null);
    var swing = opts.swing == null ? pattern.swing : opts.swing;
    var anySolo = pattern.lanes.some(function (lane) { return lane.solo; });
    var notes = [];
    var cycle;
    var laneIndex;
    var stepIndex;
    for (cycle = 0; cycle < cycles; cycle++) {
      var cycleStart = startBeat + cycle * pattern.lengthBeats;
      for (laneIndex = 0; laneIndex < pattern.lanes.length; laneIndex++) {
        var lane = pattern.lanes[laneIndex];
        if (lane.mute) continue;
        if (anySolo && !lane.solo) continue;
        var prevTriggered = false;
        var totalSteps = Math.round(pattern.lengthBeats / stepBeats);
        for (stepIndex = 0; stepIndex < totalSteps; stepIndex++) {
          var step = lane.steps[stepIndex % lane.length];
          if (!step.on) {
            prevTriggered = false;
            continue;
          }
          var context = {
            cycle: cycle,
            fill: !!opts.fill || (opts.fillLastCycle && cycle === cycles - 1),
            prevTriggered: prevTriggered
          };
          if (!conditionPasses(step.condition, context)) {
            prevTriggered = false;
            continue;
          }
          if (!rng.chance(step.probability)) {
            prevTriggered = false;
            continue;
          }
          prevTriggered = true;
          var baseBeat = cycleStart + stepIndex * stepBeats;
          var timingOffset = step.microtiming + step.nudge + lane.swingOffset;
          if (stepIndex % 2 === 1) timingOffset += clamp(swing, -0.9, 0.9) * stepBeats * 0.5;
          if (groove) {
            timingOffset += groove.offsets[mod(stepIndex, groove.offsets.length)] *
              clamp(numOr(opts.grooveAmount, 1), 0, 2);
          }
          if (lane.humanize > 0) {
            timingOffset += rng.gaussian() * 0.012 * lane.humanize;
          }
          var velocity = step.velocity * lane.volume;
          if (step.accent) velocity *= 1.18;
          if (groove && groove.velocityCurve) {
            velocity *= groove.velocityCurve[mod(stepIndex, groove.velocityCurve.length)];
          }
          if (lane.humanize > 0) velocity += rng.gaussian() * 6 * lane.humanize;
          velocity = clampInt(velocity, 1, 127);
          var pitch = step.pitch != null ? step.pitch : lane.pitch + step.pitchOffset;
          var noteLength = step.length != null ? step.length : stepBeats * step.gate;
          if (step.tie) noteLength = stepBeats * 1.95;
          var ratchets = clampInt(step.ratchet, 1, 8);
          var r;
          for (r = 0; r < ratchets; r++) {
            var ratchetBeat = baseBeat + timingOffset + r * stepBeats / ratchets;
            var ratchetVelocity = clampInt(velocity * (r === 0 ? 1 : 0.82 - r * 0.05), 1, 127);
            if (step.flam > 0 && r === 0) {
              notes.push({
                id: nextId('note'),
                pitch: clampInt(pitch, 0, 127),
                start: Math.max(0, ratchetBeat - step.flam),
                length: Math.max(0.01, noteLength / ratchets),
                velocity: clampInt(ratchetVelocity * 0.55, 1, 127),
                voice: lane.voice,
                laneId: lane.id,
                flamGrace: true
              });
            }
            notes.push({
              id: nextId('note'),
              pitch: clampInt(pitch, 0, 127),
              start: Math.max(0, ratchetBeat),
              length: Math.max(0.01, noteLength / ratchets),
              velocity: ratchetVelocity,
              voice: lane.voice,
              laneId: lane.id,
              pan: lane.pan
            });
          }
        }
      }
    }
    notes.sort(function (a, b) {
      if (a.start !== b.start) return a.start - b.start;
      return a.pitch - b.pitch;
    });
    return notes;
  }
  function patternToClip(pattern, options) {
    var opts = options || {};
    var notes = renderPattern(pattern, {
      seed: opts.seed,
      cycles: 1,
      startBeat: 0,
      fill: opts.fill
    });
    return {
      id: opts.id || nextId('clip'),
      name: opts.name || pattern.name,
      startBeat: numOr(opts.startBeat, 0),
      lengthBeats: pattern.lengthBeats,
      notes: notes,
      loopCount: clampInt(numOr(opts.loopCount, 1), 1, 999),
      muted: !!opts.muted
    };
  }
  function laneToClip(pattern, laneRef, options) {
    var lane = getLane(pattern, laneRef);
    if (!lane) return null;
    var single = createPattern({
      name: lane.name,
      lengthSteps: pattern.lengthSteps,
      stepsPerBeat: pattern.stepsPerBeat,
      swing: pattern.swing,
      lanes: [cloneLane(lane)]
    });
    return patternToClip(single, options);
  }
  function notesToPattern(notes, options) {
    var opts = options || {};
    var stepsPerBeat = clampInt(numOr(opts.stepsPerBeat, 4), 1, 16);
    var lengthBeats = numOr(opts.lengthBeats, 4);
    var lengthSteps = Math.round(lengthBeats * stepsPerBeat);
    var byPitch = {};
    var sorted = (notes || []).slice().sort(function (a, b) { return a.start - b.start; });
    sorted.forEach(function (note) {
      if (!byPitch[note.pitch]) byPitch[note.pitch] = [];
      byPitch[note.pitch].push(note);
    });
    var lanes = Object.keys(byPitch).map(Number).sort(function (a, b) { return a - b; }).map(function (pitch) {
      var voice = voiceForPitch(pitch);
      var lane = createLane({
        voice: voice ? voice.id : null,
        name: voice ? voice.name : ('音高 ' + pitch),
        pitch: pitch,
        length: lengthSteps
      });
      byPitch[pitch].forEach(function (note) {
        var idx = mod(Math.round(note.start * stepsPerBeat), lengthSteps);
        lane.steps[idx] = createStep({
          on: true,
          velocity: note.velocity,
          microtiming: note.start - Math.round(note.start * stepsPerBeat) / stepsPerBeat,
          length: note.length
        });
      });
      return lane;
    });
    return createPattern({
      name: opts.name || '由音符轉換',
      lengthSteps: lengthSteps,
      stepsPerBeat: stepsPerBeat,
      lanes: lanes
    });
  }
  function humanizePattern(pattern, options) {
    var opts = options || {};
    var rng = makeRng(opts.seed == null ? 'humanize-pattern' : opts.seed);
    var timing = clamp(numOr(opts.timing, 0.012), 0, 0.1);
    var velocityAmount = clamp(numOr(opts.velocity, 8), 0, 40);
    var probabilitySpread = clamp(numOr(opts.probabilitySpread, 0), 0, 0.5);
    pattern.lanes.forEach(function (lane) {
      var laneScale = lane.voice === 'kick' || lane.voice === 'snare' ? 0.4 : 1;
      lane.steps.forEach(function (step) {
        if (!step.on) return;
        step.microtiming = clamp(step.microtiming + rng.gaussian() * timing * laneScale, -0.5, 0.5);
        step.velocity = clampInt(step.velocity + rng.gaussian() * velocityAmount, 1, 127);
        if (probabilitySpread > 0) {
          step.probability = clamp(step.probability - rng.range(0, probabilitySpread), 0.05, 1);
        }
      });
    });
    return pattern;
  }
  function mutatePattern(pattern, options) {
    var opts = options || {};
    var rng = makeRng(opts.seed == null ? 'mutate' : opts.seed);
    var amount = clamp(numOr(opts.amount, 0.15), 0, 1);
    pattern.lanes.forEach(function (lane) {
      var voice = lane.voice ? getVoice(lane.voice) : null;
      var targetDensity = opts.densities && lane.voice && opts.densities[lane.voice] != null
        ? opts.densities[lane.voice]
        : (voice ? voice.defaultDensity : 0.25);
      lane.steps.forEach(function (step, index) {
        if (index % 4 === 0 && (lane.voice === 'kick' || lane.voice === 'snare') && rng.chance(0.85)) {
          return;
        }
        if (rng.chance(amount)) {
          step.on = rng.chance(targetDensity * 1.6);
          if (step.on) {
            step.velocity = clampInt(rng.range(64, 122), 1, 127);
            step.ratchet = rng.chance(0.08) ? rng.int(2, 3) : 1;
            step.probability = rng.chance(0.2) ? Math.round(rng.range(0.5, 0.95) * 100) / 100 : 1;
          }
        }
      });
    });
    return pattern;
  }
  function randomizePattern(options) {
    var opts = options || {};
    var rng = makeRng(opts.seed == null ? 'random-pattern' : opts.seed);
    var voices = opts.voices || ['kick', 'snare', 'closed-hat', 'open-hat', 'clap', 'perc'];
    var lengthSteps = clampInt(numOr(opts.lengthSteps, 16), 4, 64);
    var pattern = createPattern({
      name: opts.name || '隨機樣式',
      lengthSteps: lengthSteps,
      stepsPerBeat: opts.stepsPerBeat || 4,
      swing: numOr(opts.swing, 0)
    });
    voices.forEach(function (voiceId) {
      var voice = getVoice(voiceId);
      var density = opts.densities && opts.densities[voiceId] != null
        ? opts.densities[voiceId]
        : voice.defaultDensity * numOr(opts.densityScale, 1);
      var lane = addLane(pattern, { voice: voiceId, length: lengthSteps });
      var i;
      for (i = 0; i < lengthSteps; i++) {
        var probability = density;
        if (voiceId === 'kick' && i % 4 === 0) probability = Math.max(probability, 0.9);
        if ((voiceId === 'snare' || voiceId === 'clap') && i % 8 === 4) probability = Math.max(probability, 0.95);
        if (voiceId === 'closed-hat' && i % 2 === 0) probability = Math.max(probability, 0.75);
        if (rng.chance(clamp(probability, 0, 1))) {
          lane.steps[i] = createStep({
            on: true,
            velocity: clampInt(rng.range(72, 124), 1, 127),
            accent: i % 4 === 0,
            ratchet: voiceId === 'closed-hat' && rng.chance(0.1) ? rng.int(2, 4) : 1,
            probability: rng.chance(0.15) ? 0.8 : 1
          });
        }
      }
    });
    return pattern;
  }
  var ACCENT_PATTERNS = [
    { id: 'downbeat', name: '正拍重音', pattern: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] },
    { id: 'backbeat', name: '反拍重音', pattern: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0] },
    { id: 'offbeat', name: 'Offbeat 重音', pattern: [0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0] },
    { id: 'tresillo-accent', name: 'Tresillo 重音', pattern: [1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0] },
    { id: 'crescendo', name: '漸強', pattern: [0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.92, 0.95, 0.97, 1, 1] },
    { id: 'diminuendo', name: '漸弱', pattern: [1, 0.97, 0.95, 0.92, 0.9, 0.85, 0.8, 0.75, 0.7, 0.65, 0.6, 0.55, 0.5, 0.45, 0.4, 0.35] },
    { id: 'every-three', name: '每三步重音', pattern: [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1] },
    { id: 'ghost', name: '幽靈音對比', pattern: [1, 0.35, 0.5, 0.35, 1, 0.35, 0.5, 0.35, 1, 0.35, 0.5, 0.35, 1, 0.35, 0.5, 0.6] }
  ];
  function applyAccentPattern(pattern, laneRef, accentId, baseVelocity) {
    var accent = ACCENT_PATTERNS.filter(function (a) { return a.id === accentId; })[0] || ACCENT_PATTERNS[0];
    var lanes = laneRef ? [getLane(pattern, laneRef)] : pattern.lanes;
    lanes.filter(Boolean).forEach(function (lane) {
      lane.steps.forEach(function (step, index) {
        if (!step.on) return;
        var value = accent.pattern[index % accent.pattern.length];
        if (value >= 1) {
          step.accent = true;
          step.velocity = clampInt(numOr(baseVelocity, 112), 1, 127);
        } else if (value > 0) {
          step.velocity = clampInt(numOr(baseVelocity, 112) * value, 1, 127);
          step.accent = false;
        } else {
          step.velocity = clampInt(numOr(baseVelocity, 112) * 0.72, 1, 127);
          step.accent = false;
        }
      });
    });
    return pattern;
  }
  function generateFill(pattern, options) {
    var opts = options || {};
    var rng = makeRng(opts.seed == null ? 'fill' : opts.seed);
    var fill = clonePattern(pattern);
    var fillSteps = clampInt(numOr(opts.fillSteps, Math.floor(pattern.lengthSteps / 4)), 1, pattern.lengthSteps);
    var startStep = pattern.lengthSteps - fillSteps;
    var style = opts.style || 'tom-run';
    var i;
    fill.lanes.forEach(function (lane) {
      if (lane.voice === 'kick') return;
      for (i = startStep; i < pattern.lengthSteps; i++) {
        if (i < lane.length) lane.steps[i].on = false;
      }
    });
    function ensureLane(voice) {
      var lane = getLane(fill, voice);
      if (!lane) lane = addLane(fill, { voice: voice, length: pattern.lengthSteps });
      return lane;
    }
    if (style === 'tom-run') {
      var toms = ['tom-high', 'tom-mid', 'tom-low', 'tom-low'];
      for (i = 0; i < fillSteps; i++) {
        var lane = ensureLane(toms[Math.floor(i / Math.max(1, fillSteps) * toms.length)]);
        lane.steps[startStep + i] = createStep({
          on: true,
          velocity: clampInt(84 + i / Math.max(1, fillSteps - 1) * 40, 1, 127)
        });
      }
    } else if (style === 'snare-roll') {
      var snare = ensureLane('snare');
      for (i = 0; i < fillSteps; i++) {
        snare.steps[startStep + i] = createStep({
          on: true,
          velocity: clampInt(56 + i / Math.max(1, fillSteps - 1) * 68, 1, 127),
          ratchet: i >= fillSteps - 2 ? 2 : 1
        });
      }
    } else if (style === 'kick-burst') {
      var kick = ensureLane('kick');
      for (i = 0; i < fillSteps; i++) {
        if (i % 2 === 0 || rng.chance(0.6)) {
          kick.steps[startStep + i] = createStep({ on: true, velocity: 112 });
        }
      }
    } else if (style === 'silence') {
      fill.lanes.forEach(function (lane) {
        for (i = startStep; i < pattern.lengthSteps; i++) {
          if (i < lane.length) lane.steps[i].on = false;
        }
      });
    } else if (style === 'crash') {
      var crash = ensureLane('crash');
      crash.steps[startStep] = createStep({ on: true, velocity: 124, accent: true });
      var snare2 = ensureLane('snare');
      for (i = 1; i < fillSteps; i++) {
        if (rng.chance(0.7)) {
          snare2.steps[startStep + i] = createStep({ on: true, velocity: clampInt(rng.range(70, 116), 1, 127) });
        }
      }
    } else {
      var voices = ['snare', 'tom-high', 'tom-mid', 'tom-low', 'clap'];
      for (i = 0; i < fillSteps; i++) {
        var randomLane = ensureLane(rng.pick(voices));
        randomLane.steps[startStep + i] = createStep({
          on: true,
          velocity: clampInt(rng.range(76, 124), 1, 127)
        });
      }
    }
    fill.name = pattern.name + '（過門）';
    return fill;
  }
  var FILL_STYLES = [
    { id: 'tom-run', name: '筒鼓下行' },
    { id: 'snare-roll', name: '小鼓滾奏' },
    { id: 'kick-burst', name: '大鼓連打' },
    { id: 'silence', name: '留白停頓' },
    { id: 'crash', name: '碎音鈸開場' },
    { id: 'random', name: '隨機過門' }
  ];

  var FOLLOW_ACTIONS = [
    { id: 'none', name: '無' },
    { id: 'next', name: '播放下一個片段' },
    { id: 'previous', name: '播放上一個片段' },
    { id: 'first', name: '回到第一個片段' },
    { id: 'last', name: '跳到最後一個片段' },
    { id: 'random', name: '隨機片段' },
    { id: 'any', name: '任意其他片段' },
    { id: 'stop', name: '停止' },
    { id: 'again', name: '再次播放' },
    { id: 'next-scene', name: '下一場景' },
    { id: 'previous-scene', name: '上一場景' }
  ];
  function createFollowAction(options) {
    var opts = options || {};
    return {
      action: opts.action || 'none',
      afterBars: Math.max(0.25, numOr(opts.afterBars, 1)),
      chance: clamp(numOr(opts.chance, 1), 0, 1),
      targetId: opts.targetId || null
    };
  }
  function createLauncherTrack(options) {
    var opts = options || {};
    return {
      id: opts.id || nextId('track'),
      name: opts.name || '音軌',
      type: opts.type || 'drum',
      color: opts.color || '#4a90d9',
      volume: clamp(numOr(opts.volume, 1), 0, 1.5),
      pan: clamp(numOr(opts.pan, 0), -1, 1),
      mute: !!opts.mute,
      solo: !!opts.solo,
      playingClipId: null,
      queuedClipId: null,
      stopQueued: false
    };
  }
  function createScene(options) {
    var opts = options || {};
    return {
      id: opts.id || nextId('scene'),
      name: opts.name || '場景',
      color: opts.color || '#888888',
      bpm: opts.bpm == null ? null : clamp(opts.bpm, 20, 400),
      clips: opts.clips || {},
      followAction: createFollowAction(opts.followAction || {})
    };
  }
  function createLauncher(options) {
    var opts = options || {};
    var tracks = (opts.tracks || []).map(createLauncherTrack);
    var scenes = (opts.scenes || []).map(createScene);
    if (!scenes.length) scenes.push(createScene({ name: '場景 1' }));
    return {
      id: opts.id || nextId('launcher'),
      name: opts.name || '片段啟動器',
      tracks: tracks,
      scenes: scenes,
      clips: opts.clips || {},
      currentSceneIndex: -1,
      queuedSceneIndex: null,
      launchQuantizeBeats: Math.max(0.25, numOr(opts.launchQuantizeBeats, 4)),
      tempo: clamp(numOr(opts.tempo, 120), 20, 400),
      playing: false,
      currentBeat: 0
    };
  }
  function launcherAddTrack(launcher, options) {
    var track = createLauncherTrack(options || {});
    launcher.tracks.push(track);
    return track;
  }
  function launcherAddScene(launcher, options) {
    var scene = createScene(options || {});
    if (!options || !options.name) scene.name = '場景 ' + (launcher.scenes.length + 1);
    launcher.scenes.push(scene);
    return scene;
  }
  function launcherGetTrack(launcher, trackRef) {
    var i;
    if (typeof trackRef === 'number') return launcher.tracks[trackRef] || null;
    for (i = 0; i < launcher.tracks.length; i++) {
      if (launcher.tracks[i].id === trackRef || launcher.tracks[i].name === trackRef) {
        return launcher.tracks[i];
      }
    }
    return null;
  }
  function launcherSetClip(launcher, sceneIndex, trackRef, clip) {
    var scene = launcher.scenes[sceneIndex];
    var track = launcherGetTrack(launcher, trackRef);
    if (!scene || !track) return null;
    if (!clip) {
      delete scene.clips[track.id];
      return null;
    }
    var stored = deepCopy(clip);
    if (!stored.id) stored.id = nextId('clip');
    launcher.clips[stored.id] = stored;
    scene.clips[track.id] = stored.id;
    return stored;
  }
  function launcherGetClip(launcher, sceneIndex, trackRef) {
    var scene = launcher.scenes[sceneIndex];
    var track = launcherGetTrack(launcher, trackRef);
    if (!scene || !track) return null;
    var clipId = scene.clips[track.id];
    return clipId ? launcher.clips[clipId] || null : null;
  }
  function launcherQueueClip(launcher, sceneIndex, trackRef) {
    var track = launcherGetTrack(launcher, trackRef);
    var clip = launcherGetClip(launcher, sceneIndex, trackRef);
    if (!track) return null;
    track.queuedClipId = clip ? clip.id : null;
    track.stopQueued = !clip;
    return track;
  }
  function launcherQueueScene(launcher, sceneIndex) {
    if (!launcher.scenes[sceneIndex]) return null;
    launcher.queuedSceneIndex = sceneIndex;
    launcher.tracks.forEach(function (track) {
      var clip = launcherGetClip(launcher, sceneIndex, track.id);
      track.queuedClipId = clip ? clip.id : null;
      track.stopQueued = !clip;
    });
    return launcher.scenes[sceneIndex];
  }
  function launcherApplyQueue(launcher) {
    var applied = [];
    launcher.tracks.forEach(function (track) {
      if (track.queuedClipId) {
        track.playingClipId = track.queuedClipId;
        applied.push({ trackId: track.id, clipId: track.playingClipId, action: 'play' });
      } else if (track.stopQueued) {
        track.playingClipId = null;
        applied.push({ trackId: track.id, clipId: null, action: 'stop' });
      }
      track.queuedClipId = null;
      track.stopQueued = false;
    });
    if (launcher.queuedSceneIndex != null) {
      launcher.currentSceneIndex = launcher.queuedSceneIndex;
      launcher.queuedSceneIndex = null;
      var scene = launcher.scenes[launcher.currentSceneIndex];
      if (scene && scene.bpm) launcher.tempo = scene.bpm;
    }
    launcher.playing = launcher.tracks.some(function (track) { return !!track.playingClipId; });
    return applied;
  }
  function launcherStopAll(launcher, immediate) {
    launcher.tracks.forEach(function (track) {
      track.queuedClipId = null;
      track.stopQueued = true;
      if (immediate) {
        track.playingClipId = null;
        track.stopQueued = false;
      }
    });
    if (immediate) {
      launcher.playing = false;
      launcher.currentSceneIndex = -1;
    }
    return launcher;
  }
  function launcherStopTrack(launcher, trackRef, immediate) {
    var track = launcherGetTrack(launcher, trackRef);
    if (!track) return null;
    track.queuedClipId = null;
    track.stopQueued = true;
    if (immediate) {
      track.playingClipId = null;
      track.stopQueued = false;
    }
    return track;
  }
  function nextQuantizeBeat(currentBeat, quantizeBeats) {
    var q = Math.max(0.01, numOr(quantizeBeats, 4));
    return Math.ceil((currentBeat + 0.0001) / q) * q;
  }
  function evaluateFollowAction(launcher, sceneIndex, options) {
    var opts = options || {};
    var scene = launcher.scenes[sceneIndex];
    if (!scene) return { action: 'none' };
    var follow = scene.followAction || createFollowAction();
    var rng = makeRng(opts.seed == null ? 'follow-' + scene.id + '-' + (opts.cycle || 0) : opts.seed);
    if (follow.action === 'none' || !rng.chance(follow.chance)) {
      return { action: 'none', sceneIndex: sceneIndex };
    }
    var target = sceneIndex;
    switch (follow.action) {
      case 'next':
      case 'next-scene':
        target = mod(sceneIndex + 1, launcher.scenes.length);
        break;
      case 'previous':
      case 'previous-scene':
        target = mod(sceneIndex - 1, launcher.scenes.length);
        break;
      case 'first':
        target = 0;
        break;
      case 'last':
        target = launcher.scenes.length - 1;
        break;
      case 'random':
        target = rng.int(0, launcher.scenes.length - 1);
        break;
      case 'any': {
        var others = launcher.scenes.map(function (_, i) { return i; })
          .filter(function (i) { return i !== sceneIndex; });
        target = others.length ? rng.pick(others) : sceneIndex;
        break;
      }
      case 'stop':
        return { action: 'stop', sceneIndex: null };
      case 'again':
        target = sceneIndex;
        break;
      default:
        target = sceneIndex;
    }
    return {
      action: follow.action,
      sceneIndex: target,
      afterBars: follow.afterBars,
      label: '跟隨動作：' + follow.action + ' → 場景 ' + (target + 1)
    };
  }
  function launcherState(launcher) {
    return {
      playing: launcher.playing,
      currentSceneIndex: launcher.currentSceneIndex,
      queuedSceneIndex: launcher.queuedSceneIndex,
      tempo: launcher.tempo,
      tracks: launcher.tracks.map(function (track) {
        var playing = track.playingClipId ? launcher.clips[track.playingClipId] : null;
        var queued = track.queuedClipId ? launcher.clips[track.queuedClipId] : null;
        return {
          id: track.id,
          name: track.name,
          playingClip: playing ? playing.name : null,
          queuedClip: queued ? queued.name : null,
          stopQueued: track.stopQueued,
          mute: track.mute,
          solo: track.solo
        };
      })
    };
  }
  function launcherFromPatterns(patterns, trackNames) {
    var launcher = createLauncher({ name: '樣式啟動器' });
    var track = launcherAddTrack(launcher, { name: (trackNames && trackNames[0]) || '鼓組', type: 'drum' });
    patterns.forEach(function (pattern, index) {
      var scene = index === 0 ? launcher.scenes[0] : launcherAddScene(launcher, {});
      scene.name = pattern.name;
      launcherSetClip(launcher, index, track.id, patternToClip(pattern));
    });
    return launcher;
  }

  function createChainItem(options) {
    var opts = options || {};
    return {
      id: opts.id || nextId('chain'),
      patternId: opts.patternId || null,
      pattern: opts.pattern ? clonePattern(opts.pattern) : null,
      name: opts.name || (opts.pattern ? opts.pattern.name : '段落'),
      repeats: clampInt(numOr(opts.repeats, 1), 1, 256),
      fillOnLast: !!opts.fillOnLast,
      fillStyle: opts.fillStyle || 'tom-run',
      transpose: clampInt(numOr(opts.transpose, 0), -24, 24),
      velocityScale: clamp(numOr(opts.velocityScale, 1), 0, 2)
    };
  }
  function createArrangement(options) {
    var opts = options || {};
    return {
      id: opts.id || nextId('arrangement'),
      name: opts.name || '歌曲編排',
      bpm: clamp(numOr(opts.bpm, 120), 20, 400),
      timeSig: opts.timeSig || [4, 4],
      sections: (opts.sections || []).map(createChainItem),
      loop: !!opts.loop
    };
  }
  function arrangementAddSection(arrangement, options, index) {
    var item = createChainItem(options || {});
    if (index == null || index >= arrangement.sections.length) {
      arrangement.sections.push(item);
    } else {
      arrangement.sections.splice(Math.max(0, index), 0, item);
    }
    return item;
  }
  function arrangementRemoveSection(arrangement, index) {
    if (index < 0 || index >= arrangement.sections.length) return false;
    arrangement.sections.splice(index, 1);
    return true;
  }
  function arrangementMoveSection(arrangement, fromIndex, toIndex) {
    if (fromIndex < 0 || fromIndex >= arrangement.sections.length) return false;
    var item = arrangement.sections.splice(fromIndex, 1)[0];
    arrangement.sections.splice(clampInt(toIndex, 0, arrangement.sections.length), 0, item);
    return true;
  }
  function resolveChainPattern(item, patternLibrary) {
    if (item.pattern) return item.pattern;
    if (patternLibrary && item.patternId) {
      if (Array.isArray(patternLibrary)) {
        var i;
        for (i = 0; i < patternLibrary.length; i++) {
          if (patternLibrary[i].id === item.patternId) return patternLibrary[i];
        }
      } else if (patternLibrary[item.patternId]) {
        return patternLibrary[item.patternId];
      }
    }
    return null;
  }
  function arrangementTimeline(arrangement, patternLibrary) {
    var timeline = [];
    var beat = 0;
    arrangement.sections.forEach(function (item, sectionIndex) {
      var pattern = resolveChainPattern(item, patternLibrary);
      if (!pattern) return;
      var repeat;
      for (repeat = 0; repeat < item.repeats; repeat++) {
        var isFill = item.fillOnLast && repeat === item.repeats - 1;
        timeline.push({
          sectionIndex: sectionIndex,
          sectionName: item.name,
          repeat: repeat,
          startBeat: beat,
          lengthBeats: pattern.lengthBeats,
          endBeat: beat + pattern.lengthBeats,
          patternId: pattern.id,
          patternName: pattern.name,
          fill: isFill,
          transpose: item.transpose,
          velocityScale: item.velocityScale
        });
        beat += pattern.lengthBeats;
      }
    });
    return {
      sections: timeline,
      totalBeats: beat,
      totalBars: beat / ((arrangement.timeSig[0] * 4) / arrangement.timeSig[1]),
      durationSeconds: beat * 60 / arrangement.bpm
    };
  }
  function renderArrangement(arrangement, patternLibrary, options) {
    var opts = options || {};
    var notes = [];
    var beat = 0;
    arrangement.sections.forEach(function (item, sectionIndex) {
      var pattern = resolveChainPattern(item, patternLibrary);
      if (!pattern) return;
      var repeat;
      for (repeat = 0; repeat < item.repeats; repeat++) {
        var usePattern = pattern;
        if (item.fillOnLast && repeat === item.repeats - 1) {
          usePattern = generateFill(pattern, {
            style: item.fillStyle,
            seed: (opts.seed || 'arr') + '-' + sectionIndex + '-' + repeat
          });
        }
        var rendered = renderPattern(usePattern, {
          seed: (opts.seed || 'arr') + '-' + sectionIndex + '-' + repeat,
          startBeat: beat,
          fill: item.fillOnLast && repeat === item.repeats - 1
        });
        rendered.forEach(function (note) {
          note.pitch = clampInt(note.pitch + item.transpose, 0, 127);
          note.velocity = clampInt(note.velocity * item.velocityScale, 1, 127);
          note.section = item.name;
          notes.push(note);
        });
        beat += pattern.lengthBeats;
      }
    });
    notes.sort(function (a, b) { return a.start - b.start; });
    return { notes: notes, totalBeats: beat, durationSeconds: beat * 60 / arrangement.bpm };
  }
  function arrangementToClips(arrangement, patternLibrary, options) {
    var opts = options || {};
    var clips = [];
    var beat = 0;
    arrangement.sections.forEach(function (item, sectionIndex) {
      var pattern = resolveChainPattern(item, patternLibrary);
      if (!pattern) return;
      var repeat;
      for (repeat = 0; repeat < item.repeats; repeat++) {
        var usePattern = item.fillOnLast && repeat === item.repeats - 1
          ? generateFill(pattern, { style: item.fillStyle, seed: (opts.seed || 'clip') + sectionIndex })
          : pattern;
        var clip = patternToClip(usePattern, {
          name: item.name + (item.repeats > 1 ? ' ' + (repeat + 1) : ''),
          startBeat: beat,
          seed: (opts.seed || 'clip') + '-' + sectionIndex + '-' + repeat
        });
        clips.push(clip);
        beat += pattern.lengthBeats;
      }
    });
    return clips;
  }
  function chainPatterns(patterns, options) {
    var opts = options || {};
    var arrangement = createArrangement({ name: opts.name || '樣式鏈', bpm: opts.bpm || 120 });
    patterns.forEach(function (pattern, index) {
      arrangementAddSection(arrangement, {
        pattern: pattern,
        name: pattern.name,
        repeats: opts.repeats && opts.repeats[index] ? opts.repeats[index] : 1,
        fillOnLast: !!opts.fillOnLast
      });
    });
    return arrangement;
  }
  function songStructurePreset(structureId, patternsByRole) {
    var structures = {
      'pop': [
        { role: 'intro', name: '前奏', repeats: 2 },
        { role: 'verse', name: '主歌', repeats: 4 },
        { role: 'chorus', name: '副歌', repeats: 4 },
        { role: 'verse', name: '主歌 2', repeats: 4 },
        { role: 'chorus', name: '副歌 2', repeats: 4 },
        { role: 'bridge', name: '橋段', repeats: 2 },
        { role: 'chorus', name: '最終副歌', repeats: 4 },
        { role: 'outro', name: '尾奏', repeats: 2 }
      ],
      'edm': [
        { role: 'intro', name: 'Intro', repeats: 4 },
        { role: 'build', name: 'Build', repeats: 4 },
        { role: 'drop', name: 'Drop', repeats: 8 },
        { role: 'break', name: 'Break', repeats: 4 },
        { role: 'build', name: 'Build 2', repeats: 4 },
        { role: 'drop', name: 'Drop 2', repeats: 8 },
        { role: 'outro', name: 'Outro', repeats: 4 }
      ],
      'hiphop': [
        { role: 'intro', name: '前奏', repeats: 2 },
        { role: 'verse', name: 'Verse', repeats: 8 },
        { role: 'hook', name: 'Hook', repeats: 4 },
        { role: 'verse', name: 'Verse 2', repeats: 8 },
        { role: 'hook', name: 'Hook 2', repeats: 4 },
        { role: 'outro', name: '尾奏', repeats: 2 }
      ],
      'jazz': [
        { role: 'head', name: '主題 Head', repeats: 2 },
        { role: 'solo', name: '即興 Solo', repeats: 4 },
        { role: 'solo', name: '即興 Solo 2', repeats: 4 },
        { role: 'head', name: '主題再現', repeats: 2 }
      ]
    };
    var structure = structures[structureId] || structures.pop;
    var arrangement = createArrangement({ name: '歌曲結構：' + structureId });
    structure.forEach(function (section) {
      var pattern = patternsByRole[section.role] || patternsByRole.verse ||
        patternsByRole[Object.keys(patternsByRole)[0]];
      if (pattern) {
        arrangementAddSection(arrangement, {
          pattern: pattern,
          name: section.name,
          repeats: section.repeats,
          fillOnLast: true
        });
      }
    });
    return arrangement;
  }

  function createMelodicStep(options) {
    var opts = options || {};
    var step = createStep(opts);
    step.degree = opts.degree == null ? null : Math.round(opts.degree);
    step.slide = !!opts.slide;
    step.octave = clampInt(numOr(opts.octave, 0), -3, 3);
    return step;
  }
  function createMelodicPattern(options) {
    var opts = options || {};
    var length = clampInt(numOr(opts.lengthSteps, 16), 1, 256);
    var steps = [];
    var i;
    if (Array.isArray(opts.degrees)) {
      length = opts.degrees.length;
      for (i = 0; i < length; i++) {
        steps.push(createMelodicStep({
          on: opts.degrees[i] != null,
          degree: opts.degrees[i],
          velocity: opts.velocity || 96
        }));
      }
    } else if (Array.isArray(opts.steps)) {
      steps = opts.steps.map(createMelodicStep);
      length = steps.length;
    } else {
      for (i = 0; i < length; i++) steps.push(createMelodicStep());
    }
    return {
      id: opts.id || nextId('melodic'),
      name: opts.name || '旋律序列',
      lengthSteps: length,
      stepsPerBeat: clampInt(numOr(opts.stepsPerBeat, 4), 1, 16),
      lengthBeats: length / clampInt(numOr(opts.stepsPerBeat, 4), 1, 16),
      rootPc: clampInt(numOr(opts.rootPc, 0), 0, 11),
      scaleId: opts.scaleId || 'minor-pentatonic',
      baseMidi: clampInt(numOr(opts.baseMidi, 60), 0, 127),
      steps: steps,
      swing: clamp(numOr(opts.swing, 0), -0.9, 0.9),
      gate: clamp(numOr(opts.gate, 0.85), 0.05, 2)
    };
  }
  function renderMelodicPattern(pattern, options) {
    var opts = options || {};
    var rng = makeRng(opts.seed == null ? 'melodic-' + pattern.id : opts.seed);
    var t = theory();
    var cycles = clampInt(numOr(opts.cycles, 1), 1, 256);
    var stepBeats = 1 / pattern.stepsPerBeat;
    var rootMidi = pattern.baseMidi + mod(pattern.rootPc - mod(pattern.baseMidi, 12), 12);
    var notes = [];
    var cycle;
    var i;
    for (cycle = 0; cycle < cycles; cycle++) {
      for (i = 0; i < pattern.steps.length; i++) {
        var step = pattern.steps[i];
        if (!step.on || step.degree == null) continue;
        if (!rng.chance(step.probability)) continue;
        var pitch;
        if (t && t.degreeToPitch) {
          pitch = t.degreeToPitch(step.degree, rootMidi, pattern.scaleId);
        } else {
          pitch = rootMidi + (step.degree - 1) * 2;
        }
        pitch = clampInt(pitch + step.octave * 12 + step.pitchOffset, 0, 127);
        var start = numOr(opts.startBeat, 0) + cycle * pattern.lengthBeats + i * stepBeats;
        if (i % 2 === 1) start += clamp(pattern.swing, -0.9, 0.9) * stepBeats * 0.5;
        start += step.microtiming;
        var length = stepBeats * pattern.gate * step.gate;
        if (step.tie) length = stepBeats * 1.95;
        var ratchets = clampInt(step.ratchet, 1, 8);
        var r;
        for (r = 0; r < ratchets; r++) {
          notes.push({
            id: nextId('note'),
            pitch: pitch,
            start: Math.max(0, start + r * stepBeats / ratchets),
            length: Math.max(0.01, length / ratchets),
            velocity: clampInt(step.velocity * (step.accent ? 1.18 : 1), 1, 127),
            slide: step.slide && r === 0,
            degree: step.degree
          });
        }
      }
    }
    notes.sort(function (a, b) { return a.start - b.start; });
    return notes;
  }
  function melodicPatternToClip(pattern, options) {
    var opts = options || {};
    return {
      id: opts.id || nextId('clip'),
      name: opts.name || pattern.name,
      startBeat: numOr(opts.startBeat, 0),
      lengthBeats: pattern.lengthBeats,
      notes: renderMelodicPattern(pattern, { seed: opts.seed }),
      loopCount: clampInt(numOr(opts.loopCount, 1), 1, 999),
      muted: !!opts.muted
    };
  }
  var MELODIC_PRESETS = [
    { id: 'acid', name: 'Acid Bassline', scaleId: 'minor-pentatonic', degrees: [1, null, 1, 8, null, 1, null, 6, 1, null, 1, 8, 10, null, 6, 5] },
    { id: 'trance-arp', name: 'Trance 琶音', scaleId: 'natural-minor', degrees: [1, 3, 5, 8, 5, 3, 1, 3, 1, 3, 5, 8, 10, 8, 5, 3] },
    { id: 'house-bass', name: 'House 低音', scaleId: 'natural-minor', degrees: [null, 1, null, 1, null, 1, null, 8, null, 1, null, 1, null, 6, null, 5] },
    { id: 'techno-rumble', name: 'Techno 低鳴', scaleId: 'natural-minor', degrees: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 6, 5] },
    { id: 'synthwave', name: 'Synthwave', scaleId: 'natural-minor', degrees: [1, null, 5, null, 8, null, 5, null, 6, null, 5, null, 3, null, 5, null] },
    { id: 'berlin', name: 'Berlin School', scaleId: 'dorian', degrees: [1, 5, 8, 5, 1, 5, 10, 8, 1, 5, 8, 5, 6, 5, 3, 5] },
    { id: 'chiptune', name: 'Chiptune', scaleId: 'major-pentatonic', degrees: [8, 5, 6, 5, 3, 5, 6, 8, 10, 8, 6, 5, 3, 2, 3, 5] },
    { id: 'minimal', name: '極簡主義', scaleId: 'major', degrees: [1, null, null, 5, null, null, 3, null, 1, null, null, 5, null, 6, null, null] }
  ];
  function melodicPreset(presetId, options) {
    var opts = options || {};
    var preset = MELODIC_PRESETS.filter(function (p) { return p.id === presetId; })[0] || MELODIC_PRESETS[0];
    return createMelodicPattern({
      name: preset.name,
      scaleId: opts.scaleId || preset.scaleId,
      rootPc: opts.rootPc || 0,
      baseMidi: opts.baseMidi || 48,
      degrees: preset.degrees,
      swing: opts.swing || 0
    });
  }
  function randomMelodicPattern(options) {
    var opts = options || {};
    var rng = makeRng(opts.seed == null ? 'random-melodic' : opts.seed);
    var length = clampInt(numOr(opts.lengthSteps, 16), 4, 64);
    var density = clamp(numOr(opts.density, 0.65), 0, 1);
    var degreeRange = clampInt(numOr(opts.degreeRange, 10), 3, 21);
    var degrees = [];
    var degree = rng.int(1, degreeRange);
    var i;
    for (i = 0; i < length; i++) {
      if (!rng.chance(density)) {
        degrees.push(null);
        continue;
      }
      degree += rng.weighted([-4, -2, -1, 0, 1, 2, 4], [1, 2, 4, 2, 4, 2, 1]);
      degree = clamp(degree, 1, degreeRange);
      degrees.push(degree);
    }
    var pattern = createMelodicPattern({
      name: opts.name || '隨機旋律序列',
      lengthSteps: length,
      degrees: degrees,
      rootPc: opts.rootPc || 0,
      scaleId: opts.scaleId || 'minor-pentatonic',
      baseMidi: opts.baseMidi || 60,
      swing: opts.swing || 0
    });
    pattern.steps.forEach(function (step, index) {
      if (step.on) {
        step.velocity = clampInt(rng.range(72, 122), 1, 127);
        step.accent = index % 4 === 0;
        step.slide = rng.chance(0.12);
        step.ratchet = rng.chance(0.08) ? 2 : 1;
      }
    });
    return pattern;
  }
  function transposeMelodicPattern(pattern, degreeSteps) {
    var copy = createMelodicPattern(pattern);
    copy.id = pattern.id;
    copy.steps = pattern.steps.map(function (step) {
      var out = createMelodicStep(step);
      if (out.degree != null) out.degree += Math.round(degreeSteps);
      return out;
    });
    return copy;
  }
  function analyzePattern(pattern) {
    var laneStats = pattern.lanes.map(function (lane) {
      var onSteps = [];
      lane.steps.forEach(function (step, index) {
        if (step.on) onSteps.push(index);
      });
      var syncopation = 0;
      onSteps.forEach(function (index) {
        if (index % 4 === 2) syncopation += 0.5;
        if (index % 2 === 1) syncopation += 1;
        if (index % 4 === 3) syncopation += 0.5;
      });
      return {
        laneId: lane.id,
        name: lane.name,
        voice: lane.voice,
        density: laneDensity(lane),
        activeSteps: onSteps.length,
        onSteps: onSteps,
        syncopation: onSteps.length ? Math.round(syncopation / onSteps.length * 100) / 100 : 0,
        averageVelocity: onSteps.length
          ? Math.round(onSteps.reduce(function (sum, idx) { return sum + lane.steps[idx].velocity; }, 0) / onSteps.length)
          : 0
      };
    });
    var downbeatHits = 0;
    var totalHits = 0;
    pattern.lanes.forEach(function (lane) {
      lane.steps.forEach(function (step, index) {
        if (step.on) {
          totalHits += 1;
          if (index % pattern.stepsPerBeat === 0) downbeatHits += 1;
        }
      });
    });
    return {
      name: pattern.name,
      lengthSteps: pattern.lengthSteps,
      lengthBeats: pattern.lengthBeats,
      laneCount: pattern.lanes.length,
      density: patternDensity(pattern),
      activeSteps: totalHits,
      downbeatRatio: totalHits ? Math.round(downbeatHits / totalHits * 100) / 100 : 0,
      cycleSteps: patternCycleSteps(pattern),
      lanes: laneStats,
      label: pattern.name + '：密度 ' + Math.round(patternDensity(pattern) * 100) + '%，' +
        totalHits + ' 個觸發點'
    };
  }
  function patternSimilarity(patternA, patternB) {
    var voices = {};
    patternA.lanes.forEach(function (lane) { voices[lane.voice || lane.name] = true; });
    patternB.lanes.forEach(function (lane) { voices[lane.voice || lane.name] = true; });
    var compared = 0;
    var matching = 0;
    Object.keys(voices).forEach(function (voice) {
      var laneA = getLane(patternA, voice);
      var laneB = getLane(patternB, voice);
      var length = Math.max(laneA ? laneA.length : 0, laneB ? laneB.length : 0);
      var i;
      for (i = 0; i < length; i++) {
        var onA = laneA ? laneA.steps[i % laneA.length].on : false;
        var onB = laneB ? laneB.steps[i % laneB.length].on : false;
        compared += 1;
        if (onA === onB) matching += 1;
      }
    });
    return compared ? Math.round(matching / compared * 1000) / 1000 : 0;
  }
  function diffPatterns(patternA, patternB) {
    var changes = [];
    var voices = {};
    patternA.lanes.forEach(function (lane) { voices[lane.voice || lane.name] = true; });
    patternB.lanes.forEach(function (lane) { voices[lane.voice || lane.name] = true; });
    Object.keys(voices).forEach(function (voice) {
      var laneA = getLane(patternA, voice);
      var laneB = getLane(patternB, voice);
      var length = Math.max(laneA ? laneA.length : 0, laneB ? laneB.length : 0);
      var i;
      for (i = 0; i < length; i++) {
        var onA = laneA ? laneA.steps[i % laneA.length].on : false;
        var onB = laneB ? laneB.steps[i % laneB.length].on : false;
        if (onA !== onB) {
          changes.push({
            voice: voice,
            step: i,
            from: onA,
            to: onB,
            label: voice + ' 第 ' + (i + 1) + ' 步：' + (onA ? '開→關' : '關→開')
          });
        }
      }
    });
    return changes;
  }
  function mergePatterns(patternA, patternB, mode) {
    var result = clonePattern(patternA);
    patternB.lanes.forEach(function (laneB) {
      var lane = getLane(result, laneB.voice || laneB.name);
      if (!lane) {
        result.lanes.push(cloneLane(laneB));
        return;
      }
      var i;
      for (i = 0; i < lane.length; i++) {
        var stepB = laneB.steps[i % laneB.length];
        if (mode === 'and') lane.steps[i].on = lane.steps[i].on && stepB.on;
        else if (mode === 'xor') lane.steps[i].on = lane.steps[i].on !== stepB.on;
        else if (mode === 'subtract') lane.steps[i].on = lane.steps[i].on && !stepB.on;
        else lane.steps[i].on = lane.steps[i].on || stepB.on;
        if (stepB.on && lane.steps[i].on) {
          lane.steps[i].velocity = Math.max(lane.steps[i].velocity, stepB.velocity);
        }
      }
    });
    result.name = patternA.name + ' + ' + patternB.name;
    return result;
  }
  function validatePattern(pattern) {
    var errors = [];
    if (!pattern || typeof pattern !== 'object') return ['樣式不是物件'];
    if (!Array.isArray(pattern.lanes)) errors.push('缺少 lanes 陣列');
    if (!isNum(pattern.lengthSteps) || pattern.lengthSteps < 1) errors.push('lengthSteps 不正確');
    if (!isNum(pattern.stepsPerBeat) || pattern.stepsPerBeat < 1) errors.push('stepsPerBeat 不正確');
    (pattern.lanes || []).forEach(function (lane, laneIndex) {
      if (!Array.isArray(lane.steps)) {
        errors.push('第 ' + (laneIndex + 1) + ' 列缺少 steps');
        return;
      }
      if (lane.steps.length !== lane.length) {
        errors.push('第 ' + (laneIndex + 1) + ' 列 steps 長度與 length 不一致');
      }
      lane.steps.forEach(function (step, stepIndex) {
        if (step.probability < 0 || step.probability > 1) {
          errors.push('第 ' + (laneIndex + 1) + ' 列第 ' + (stepIndex + 1) + ' 步機率超出範圍');
        }
        if (step.velocity < 1 || step.velocity > 127) {
          errors.push('第 ' + (laneIndex + 1) + ' 列第 ' + (stepIndex + 1) + ' 步力度超出範圍');
        }
      });
    });
    return errors;
  }
  function sanitizePattern(data) {
    if (!data || typeof data !== 'object') return emptyDrumPattern();
    return createPattern({
      id: data.id,
      name: typeof data.name === 'string' ? data.name : '匯入樣式',
      lengthSteps: data.lengthSteps,
      stepsPerBeat: data.stepsPerBeat,
      swing: data.swing,
      grooveId: data.grooveId,
      bpm: data.bpm,
      timeSig: data.timeSig,
      lanes: Array.isArray(data.lanes) ? data.lanes.map(function (lane) {
        return createLane(lane);
      }) : []
    });
  }
  function serializePattern(pattern) {
    return JSON.stringify({
      app: 'kavalan-daw-pattern',
      version: 1,
      pattern: clonePattern(pattern)
    });
  }
  function deserializePattern(json) {
    var data = typeof json === 'string' ? JSON.parse(json) : json;
    if (data && data.pattern) return sanitizePattern(data.pattern);
    return sanitizePattern(data);
  }
  function patternToText(pattern) {
    var lines = [];
    lines.push(pattern.name + '（' + pattern.lengthSteps + ' 步，Swing ' +
      swingPercentFromAmount(pattern.swing) + '%）');
    pattern.lanes.forEach(function (lane) {
      var label = lane.name;
      while (label.length < 8) label += ' ';
      lines.push(label + ' |' + stepsToString(lane.steps) + '|');
    });
    return lines.join('\n');
  }
  function patternFromText(text, options) {
    var opts = options || {};
    var pattern = createPattern({ name: opts.name || '文字匯入樣式', lengthSteps: 16 });
    String(text).split('\n').forEach(function (line) {
      var match = /^\s*([^|:]+)[:|]\s*([xXo.g\-\s]+)\|?\s*$/.exec(line);
      if (!match) return;
      var voiceName = match[1].trim().toLowerCase().replace(/\s+/g, '-');
      var voice = VOICE_BY_ID[voiceName] ? voiceName : null;
      var lane = addLane(pattern, {
        voice: voice,
        name: match[1].trim(),
        pattern: match[2].replace(/\s/g, '')
      });
      pattern.lengthSteps = Math.max(pattern.lengthSteps, lane.length);
    });
    pattern.lengthBeats = pattern.lengthSteps / pattern.stepsPerBeat;
    return pattern;
  }

  function paintSteps(pattern, laneRef, startStep, endStep, stepOptions) {
    var lane = getLane(pattern, laneRef);
    if (!lane) return [];
    var from = Math.min(startStep, endStep);
    var to = Math.max(startStep, endStep);
    var changed = [];
    var i;
    for (i = from; i <= to; i++) {
      changed.push(setStep(pattern, lane.id, i, stepOptions || { on: true }));
    }
    return changed;
  }
  function paintEvery(pattern, laneRef, interval, offset, stepOptions) {
    var lane = getLane(pattern, laneRef);
    if (!lane) return [];
    var changed = [];
    var i;
    for (i = 0; i < lane.length; i++) {
      if (mod(i - (offset || 0), Math.max(1, interval)) === 0) {
        changed.push(setStep(pattern, lane.id, i, stepOptions || { on: true }));
      }
    }
    return changed;
  }
  function setStepProbability(pattern, laneRef, probability, onlyActive) {
    var lane = getLane(pattern, laneRef);
    if (!lane) return null;
    lane.steps.forEach(function (step) {
      if (!onlyActive || step.on) step.probability = clamp(probability, 0, 1);
    });
    return lane;
  }
  function setStepRatchet(pattern, laneRef, stepIndex, ratchet) {
    return setStep(pattern, laneRef, stepIndex, { ratchet: clampInt(ratchet, 1, 8), on: true });
  }
  function setStepFlam(pattern, laneRef, stepIndex, flamBeats) {
    return setStep(pattern, laneRef, stepIndex, { flam: clamp(flamBeats, 0, 0.2), on: true });
  }
  function setStepMicrotiming(pattern, laneRef, stepIndex, beats) {
    return setStep(pattern, laneRef, stepIndex, { microtiming: clamp(beats, -0.5, 0.5) });
  }
  function nudgeLane(pattern, laneRef, beats) {
    var lane = getLane(pattern, laneRef);
    if (!lane) return null;
    lane.steps.forEach(function (step) {
      step.microtiming = clamp(step.microtiming + beats, -0.5, 0.5);
    });
    return lane;
  }
  function applyChokeGroups(notes, pattern) {
    var chokeByLane = {};
    pattern.lanes.forEach(function (lane) {
      if (lane.chokeGroup) chokeByLane[lane.id] = lane.chokeGroup;
    });
    var sorted = notes.slice().sort(function (a, b) { return a.start - b.start; });
    var i;
    var j;
    for (i = 0; i < sorted.length; i++) {
      var group = chokeByLane[sorted[i].laneId];
      if (!group) continue;
      for (j = i + 1; j < sorted.length; j++) {
        if (chokeByLane[sorted[j].laneId] === group && sorted[j].laneId !== sorted[i].laneId) {
          if (sorted[j].start < sorted[i].start + sorted[i].length) {
            sorted[i].length = Math.max(0.01, sorted[j].start - sorted[i].start);
          }
          break;
        }
      }
    }
    return sorted;
  }
  function defaultChokeSetup(pattern) {
    var closed = getLane(pattern, 'closed-hat');
    var open = getLane(pattern, 'open-hat');
    var pedal = getLane(pattern, 'pedal-hat');
    if (closed) closed.chokeGroup = 'hat';
    if (open) open.chokeGroup = 'hat';
    if (pedal) pedal.chokeGroup = 'hat';
    return pattern;
  }
  function createSequencerState(options) {
    var opts = options || {};
    return {
      pattern: opts.pattern || patternFromPreset('house'),
      playing: false,
      currentStep: 0,
      currentBeat: 0,
      cycle: 0,
      bpm: clamp(numOr(opts.bpm, 120), 20, 400),
      fillActive: false,
      metronome: !!opts.metronome,
      countInBars: clampInt(numOr(opts.countInBars, 0), 0, 4),
      recording: false,
      recordQuantize: opts.recordQuantize !== false,
      selectedLaneId: null,
      selectedStep: 0
    };
  }
  function sequencerAdvance(state, beats) {
    var stepBeats = 1 / state.pattern.stepsPerBeat;
    var previousStep = Math.floor(state.currentBeat / stepBeats);
    state.currentBeat += Math.max(0, beats);
    var currentStep = Math.floor(state.currentBeat / stepBeats);
    var triggered = [];
    var step;
    for (step = previousStep + 1; step <= currentStep; step++) {
      var cycle = Math.floor(step / state.pattern.lengthSteps);
      var stepInPattern = mod(step, state.pattern.lengthSteps);
      state.pattern.lanes.forEach(function (lane) {
        var laneStep = lane.steps[stepInPattern % lane.length];
        if (laneStep.on && !lane.mute) {
          triggered.push({
            laneId: lane.id,
            voice: lane.voice,
            pitch: laneStep.pitch != null ? laneStep.pitch : lane.pitch,
            velocity: laneStep.velocity,
            step: stepInPattern,
            cycle: cycle,
            beat: step * stepBeats
          });
        }
      });
      if (stepInPattern === 0 && step > 0) state.cycle = cycle;
    }
    state.currentStep = mod(currentStep, state.pattern.lengthSteps);
    return triggered;
  }
  function sequencerReset(state) {
    state.currentStep = 0;
    state.currentBeat = 0;
    state.cycle = 0;
    state.playing = false;
    return state;
  }
  function recordStepInput(state, laneRef, velocity, atBeat) {
    var lane = getLane(state.pattern, laneRef);
    if (!lane) return null;
    var stepBeats = 1 / state.pattern.stepsPerBeat;
    var beat = atBeat == null ? state.currentBeat : atBeat;
    var stepIndex = state.recordQuantize
      ? mod(Math.round(beat / stepBeats), lane.length)
      : mod(Math.floor(beat / stepBeats), lane.length);
    var microtiming = state.recordQuantize ? 0 : beat - Math.floor(beat / stepBeats) * stepBeats;
    return setStep(state.pattern, lane.id, stepIndex, {
      on: true,
      velocity: clampInt(numOr(velocity, 100), 1, 127),
      microtiming: microtiming
    });
  }
  function overdubPattern(basePattern, inputPattern, mode) {
    if (mode === 'replace') return clonePattern(inputPattern);
    return mergePatterns(basePattern, inputPattern, mode === 'erase' ? 'subtract' : 'or');
  }
  function quantizePatternSteps(pattern, strength) {
    var s = clamp(numOr(strength, 1), 0, 1);
    pattern.lanes.forEach(function (lane) {
      lane.steps.forEach(function (step) {
        step.microtiming = step.microtiming * (1 - s);
        step.nudge = step.nudge * (1 - s);
      });
    });
    return pattern;
  }
  function extractPatternGroove(pattern) {
    var offsets = [];
    var counts = [];
    var i;
    for (i = 0; i < pattern.lengthSteps; i++) {
      offsets.push(0);
      counts.push(0);
    }
    pattern.lanes.forEach(function (lane) {
      lane.steps.forEach(function (step, index) {
        if (step.on) {
          offsets[index % pattern.lengthSteps] += step.microtiming;
          counts[index % pattern.lengthSteps] += 1;
        }
      });
    });
    return {
      id: 'pattern-groove',
      name: pattern.name + ' 律動',
      offsets: offsets.map(function (sum, idx) {
        return counts[idx] ? Math.round(sum / counts[idx] * 10000) / 10000 : 0;
      })
    };
  }
  function applyGrooveToPattern(pattern, grooveId, amount) {
    var groove = typeof grooveId === 'string' ? getGroove(grooveId) : grooveId;
    var amt = clamp(numOr(amount, 1), 0, 2);
    pattern.lanes.forEach(function (lane) {
      lane.steps.forEach(function (step, index) {
        step.microtiming = clamp(
          groove.offsets[mod(index, groove.offsets.length)] * amt, -0.5, 0.5);
      });
    });
    pattern.grooveId = groove.id;
    return pattern;
  }
  function swingPattern(pattern, swingAmount) {
    pattern.swing = clamp(swingAmount, -0.9, 0.9);
    return pattern;
  }
  function generateVariation(pattern, options) {
    var opts = options || {};
    var rng = makeRng(opts.seed == null ? 'variation' : opts.seed);
    var copy = clonePattern(pattern);
    var amount = clamp(numOr(opts.amount, 0.2), 0, 1);
    copy.name = pattern.name + '（變化）';
    copy.lanes.forEach(function (lane) {
      lane.steps.forEach(function (step, index) {
        var isAnchor = index % 8 === 4 && (lane.voice === 'snare' || lane.voice === 'clap');
        var isKickAnchor = index % 4 === 0 && lane.voice === 'kick';
        if ((isAnchor || isKickAnchor) && rng.chance(0.9)) return;
        if (rng.chance(amount * 0.5)) {
          step.on = !step.on;
          if (step.on) step.velocity = clampInt(rng.range(60, 118), 1, 127);
        } else if (step.on && rng.chance(amount)) {
          step.velocity = clampInt(step.velocity + rng.range(-18, 18), 1, 127);
          if (rng.chance(0.15)) step.ratchet = rng.int(2, 3);
          if (rng.chance(0.1)) step.probability = 0.75;
        }
      });
    });
    return copy;
  }
  function generatePatternFamily(basePattern, count, options) {
    var opts = options || {};
    var family = [clonePattern(basePattern)];
    var i;
    for (i = 1; i < clampInt(count, 1, 64); i++) {
      var variation = generateVariation(basePattern, {
        seed: (opts.seed || 'family') + '-' + i,
        amount: numOr(opts.amount, 0.12) * (1 + i * 0.25)
      });
      variation.name = basePattern.name + ' ' + String.fromCharCode(64 + i + 1);
      family.push(variation);
    }
    return family;
  }
  function interpolatePatterns(patternA, patternB, amount, seed) {
    var rng = makeRng(seed == null ? 'interpolate' : seed);
    var t = clamp(numOr(amount, 0.5), 0, 1);
    var result = clonePattern(patternA);
    result.name = patternA.name + ' → ' + patternB.name;
    result.lanes.forEach(function (lane) {
      var laneB = getLane(patternB, lane.voice || lane.name);
      if (!laneB) return;
      lane.steps.forEach(function (step, index) {
        var stepB = laneB.steps[index % laneB.length];
        if (step.on !== stepB.on && rng.chance(t)) {
          step.on = stepB.on;
          step.velocity = stepB.velocity;
        } else if (step.on && stepB.on) {
          step.velocity = clampInt(step.velocity * (1 - t) + stepB.velocity * t, 1, 127);
        }
      });
    });
    patternB.lanes.forEach(function (laneB) {
      if (!getLane(result, laneB.voice || laneB.name) && rng.chance(t)) {
        result.lanes.push(cloneLane(laneB));
      }
    });
    return result;
  }
  function morphSequence(patternA, patternB, steps, seed) {
    var out = [];
    var count = clampInt(steps, 2, 64);
    var i;
    for (i = 0; i < count; i++) {
      out.push(interpolatePatterns(patternA, patternB, i / (count - 1),
        (seed || 'morph') + '-' + i));
    }
    return out;
  }
  function doubleTimePattern(pattern) {
    var copy = clonePattern(pattern);
    copy.name = pattern.name + '（雙倍速）';
    copy.stepsPerBeat = clampInt(pattern.stepsPerBeat * 2, 1, 16);
    copy.lengthBeats = copy.lengthSteps / copy.stepsPerBeat;
    return copy;
  }
  function halfTimePattern(pattern) {
    var copy = clonePattern(pattern);
    copy.name = pattern.name + '（半速）';
    copy.stepsPerBeat = Math.max(1, Math.floor(pattern.stepsPerBeat / 2));
    copy.lengthBeats = copy.lengthSteps / copy.stepsPerBeat;
    return copy;
  }
  function stretchPattern(pattern, factor) {
    var f = Math.max(0.25, numOr(factor, 2));
    var newLength = clampInt(Math.round(pattern.lengthSteps * f), 1, 256);
    var result = createPattern({
      name: pattern.name + '（伸展 ×' + f + '）',
      lengthSteps: newLength,
      stepsPerBeat: pattern.stepsPerBeat,
      swing: pattern.swing
    });
    pattern.lanes.forEach(function (lane) {
      var newLane = addLane(result, {
        voice: lane.voice,
        name: lane.name,
        pitch: lane.pitch,
        length: newLength
      });
      lane.steps.forEach(function (step, index) {
        var target = Math.round(index * f);
        if (target < newLength && step.on) {
          newLane.steps[target] = cloneStep(step);
        }
      });
    });
    return result;
  }
  function compressPattern(pattern, factor) {
    return stretchPattern(pattern, 1 / Math.max(1.01, numOr(factor, 2)));
  }
  function layerPatterns(patterns, name) {
    if (!patterns.length) return emptyDrumPattern(name);
    var result = clonePattern(patterns[0]);
    var i;
    for (i = 1; i < patterns.length; i++) {
      result = mergePatterns(result, patterns[i], 'or');
    }
    result.name = name || '疊加樣式';
    return result;
  }
  function splitPatternByVoice(pattern) {
    return pattern.lanes.map(function (lane) {
      return createPattern({
        name: lane.name,
        lengthSteps: pattern.lengthSteps,
        stepsPerBeat: pattern.stepsPerBeat,
        swing: pattern.swing,
        lanes: [cloneLane(lane)]
      });
    });
  }
  function patternToTrackClips(pattern, options) {
    var opts = options || {};
    return pattern.lanes.map(function (lane) {
      return {
        trackName: lane.name,
        voice: lane.voice,
        clip: laneToClip(pattern, lane.id, opts)
      };
    });
  }
  function buildDrumTrack(pattern, options) {
    var opts = options || {};
    return {
      id: opts.id || nextId('track'),
      name: opts.name || '鼓組',
      type: 'drum',
      instrument: { kind: 'drum-machine', preset: opts.preset || '808', params: {} },
      clips: [patternToClip(pattern, { startBeat: opts.startBeat || 0 })],
      volume: clamp(numOr(opts.volume, 1), 0, 1.5),
      pan: clamp(numOr(opts.pan, 0), -1, 1),
      mute: false,
      solo: false,
      sends: {},
      effects: [],
      automation: {},
      color: opts.color || '#e74c3c'
    };
  }
  function buildMelodicTrack(pattern, options) {
    var opts = options || {};
    return {
      id: opts.id || nextId('track'),
      name: opts.name || '旋律序列',
      type: 'midi',
      instrument: { kind: 'synth', preset: opts.preset || 'lead', params: {} },
      clips: [melodicPatternToClip(pattern, { startBeat: opts.startBeat || 0 })],
      volume: clamp(numOr(opts.volume, 1), 0, 1.5),
      pan: clamp(numOr(opts.pan, 0), -1, 1),
      mute: false,
      solo: false,
      sends: {},
      effects: [],
      automation: {},
      color: opts.color || '#3498db'
    };
  }

  KOS.daw.sequencer = {
    DRUM_VOICES: DRUM_VOICES,
    CONDITIONS: CONDITIONS,
    PATTERN_PRESETS: PATTERN_PRESETS,
    TRANSFORMS: TRANSFORMS,
    MPC_SWING: MPC_SWING,
    GROOVE_TEMPLATES: GROOVE_TEMPLATES,
    ACCENT_PATTERNS: ACCENT_PATTERNS,
    FILL_STYLES: FILL_STYLES,
    FOLLOW_ACTIONS: FOLLOW_ACTIONS,
    MELODIC_PRESETS: MELODIC_PRESETS,
    clamp: clamp,
    clampInt: clampInt,
    mod: mod,
    isNum: isNum,
    numOr: numOr,
    deepCopy: deepCopy,
    hashSeed: hashSeed,
    makeRng: makeRng,
    nextId: nextId,
    gcd: gcd,
    lcm: lcm,
    theory: theory,
    getVoice: getVoice,
    listVoices: listVoices,
    voiceForPitch: voiceForPitch,
    createStep: createStep,
    normalizeStep: normalizeStep,
    cloneStep: cloneStep,
    stepsFromString: stepsFromString,
    stepsToString: stepsToString,
    createLane: createLane,
    cloneLane: cloneLane,
    createPattern: createPattern,
    clonePattern: clonePattern,
    emptyDrumPattern: emptyDrumPattern,
    getLane: getLane,
    addLane: addLane,
    removeLane: removeLane,
    setStep: setStep,
    toggleStep: toggleStep,
    clearLane: clearLane,
    clearPattern: clearPattern,
    resizeLane: resizeLane,
    resizePattern: resizePattern,
    setLaneLength: setLaneLength,
    patternCycleSteps: patternCycleSteps,
    laneDensity: laneDensity,
    patternDensity: patternDensity,
    activeStepCount: activeStepCount,
    listPatternPresets: listPatternPresets,
    patternFromPreset: patternFromPreset,
    euclidean: euclidean,
    euclideanFillLane: euclideanFillLane,
    euclideanPattern: euclideanPattern,
    rotateLane: rotateLane,
    rotatePattern: rotatePattern,
    reverseLane: reverseLane,
    reversePattern: reversePattern,
    invertLane: invertLane,
    invertPattern: invertPattern,
    mirrorLane: mirrorLane,
    shiftLaneVelocity: shiftLaneVelocity,
    setLaneDensity: setLaneDensity,
    thinPattern: thinPattern,
    densifyPattern: densifyPattern,
    complementLane: complementLane,
    interleaveLanes: interleaveLanes,
    copyLaneRange: copyLaneRange,
    pasteLaneRange: pasteLaneRange,
    duplicatePatternHalf: duplicatePatternHalf,
    callAndResponse: callAndResponse,
    transformPattern: transformPattern,
    swingAmountFromPercent: swingAmountFromPercent,
    swingPercentFromAmount: swingPercentFromAmount,
    grooveOffsets: grooveOffsets,
    getGroove: getGroove,
    listGrooves: listGrooves,
    extractGroove: extractGroove,
    applyGrooveToNotes: applyGrooveToNotes,
    conditionPasses: conditionPasses,
    renderPattern: renderPattern,
    patternToClip: patternToClip,
    laneToClip: laneToClip,
    notesToPattern: notesToPattern,
    humanizePattern: humanizePattern,
    mutatePattern: mutatePattern,
    randomizePattern: randomizePattern,
    applyAccentPattern: applyAccentPattern,
    generateFill: generateFill,
    createFollowAction: createFollowAction,
    createLauncherTrack: createLauncherTrack,
    createScene: createScene,
    createLauncher: createLauncher,
    launcherAddTrack: launcherAddTrack,
    launcherAddScene: launcherAddScene,
    launcherGetTrack: launcherGetTrack,
    launcherSetClip: launcherSetClip,
    launcherGetClip: launcherGetClip,
    launcherQueueClip: launcherQueueClip,
    launcherQueueScene: launcherQueueScene,
    launcherApplyQueue: launcherApplyQueue,
    launcherStopAll: launcherStopAll,
    launcherStopTrack: launcherStopTrack,
    nextQuantizeBeat: nextQuantizeBeat,
    evaluateFollowAction: evaluateFollowAction,
    launcherState: launcherState,
    launcherFromPatterns: launcherFromPatterns,
    createChainItem: createChainItem,
    createArrangement: createArrangement,
    arrangementAddSection: arrangementAddSection,
    arrangementRemoveSection: arrangementRemoveSection,
    arrangementMoveSection: arrangementMoveSection,
    resolveChainPattern: resolveChainPattern,
    arrangementTimeline: arrangementTimeline,
    renderArrangement: renderArrangement,
    arrangementToClips: arrangementToClips,
    chainPatterns: chainPatterns,
    songStructurePreset: songStructurePreset,
    createMelodicStep: createMelodicStep,
    createMelodicPattern: createMelodicPattern,
    renderMelodicPattern: renderMelodicPattern,
    melodicPatternToClip: melodicPatternToClip,
    melodicPreset: melodicPreset,
    randomMelodicPattern: randomMelodicPattern,
    transposeMelodicPattern: transposeMelodicPattern,
    analyzePattern: analyzePattern,
    patternSimilarity: patternSimilarity,
    diffPatterns: diffPatterns,
    mergePatterns: mergePatterns,
    validatePattern: validatePattern,
    sanitizePattern: sanitizePattern,
    serializePattern: serializePattern,
    deserializePattern: deserializePattern,
    patternToText: patternToText,
    patternFromText: patternFromText,
    paintSteps: paintSteps,
    paintEvery: paintEvery,
    setStepProbability: setStepProbability,
    setStepRatchet: setStepRatchet,
    setStepFlam: setStepFlam,
    setStepMicrotiming: setStepMicrotiming,
    nudgeLane: nudgeLane,
    applyChokeGroups: applyChokeGroups,
    defaultChokeSetup: defaultChokeSetup,
    createSequencerState: createSequencerState,
    sequencerAdvance: sequencerAdvance,
    sequencerReset: sequencerReset,
    recordStepInput: recordStepInput,
    overdubPattern: overdubPattern,
    quantizePatternSteps: quantizePatternSteps,
    extractPatternGroove: extractPatternGroove,
    applyGrooveToPattern: applyGrooveToPattern,
    swingPattern: swingPattern,
    generateVariation: generateVariation,
    generatePatternFamily: generatePatternFamily,
    interpolatePatterns: interpolatePatterns,
    morphSequence: morphSequence,
    doubleTimePattern: doubleTimePattern,
    halfTimePattern: halfTimePattern,
    stretchPattern: stretchPattern,
    compressPattern: compressPattern,
    layerPatterns: layerPatterns,
    splitPatternByVoice: splitPatternByVoice,
    patternToTrackClips: patternToTrackClips,
    buildDrumTrack: buildDrumTrack,
    buildMelodicTrack: buildMelodicTrack,
    version: 1
  };
})();
