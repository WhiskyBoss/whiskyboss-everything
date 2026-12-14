// WhiskyBoss Studio（DAW）匯出／匯入／離線渲染模組
// MIDI（SMF 0/1 讀寫）、WAV（PCM/float 讀寫）、純 DSP 離線渲染、
// 分軌（stems）、循環區間、ABC / MusicXML-lite / 和弦譜 / 專案報告。
// 零外部相依；可在瀏覽器與 Node vm（headless）載入。
// 注意：MP3 編碼需要專利／授權編碼器且無內建實作，本模組只提供 WAV 與原始 PCM，
// 不假裝能輸出 MP3（見 exporter.MP3_NOTE）。
var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.daw = KOS.daw || {};
(function () {
  'use strict';

  var PPQ = 480;
  var MP3_NOTE = '不支援 MP3 編碼：本模組只輸出 WAV（16/24-bit PCM、32-bit float）與原始 PCM；' +
    '如需 MP3，請將 WAV 交給外部轉檔工具。';

  // ---------------------------------------------------------------- 小工具
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, dflt) { return isNum(v) ? v : (dflt === undefined ? 0 : dflt); }
  function clamp(v, lo, hi) { v = num(v, lo); return v < lo ? lo : (v > hi ? hi : v); }
  function clamp01(v) { return clamp(v, 0, 1); }
  function isArr(v) { return Array.isArray(v); }
  function asArr(v) { return isArr(v) ? v : []; }
  function str(v, dflt) { return (typeof v === 'string' && v.length) ? v : (dflt || ''); }
  function round(v, places) {
    var m = Math.pow(10, places === undefined ? 3 : places);
    return Math.round(num(v) * m) / m;
  }
  function dbToGain(db) { return Math.pow(10, num(db) / 20); }
  function gainToDb(g) { g = Math.abs(num(g)); return g <= 0 ? -Infinity : 20 * Math.log10(g); }
  function deepClone(o) {
    if (o === null || typeof o !== 'object') return o;
    if (o instanceof Uint8Array) return new Uint8Array(o);
    if (typeof Float32Array !== 'undefined' && o instanceof Float32Array) return new Float32Array(o);
    if (isArr(o)) return o.map(deepClone);
    var out = {};
    for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) out[k] = deepClone(o[k]);
    return out;
  }
  // 確定性偽隨機（讓離線渲染可重現；種子來自音高與起始位置）
  function makeRng(seed) {
    var s = (Math.floor(Math.abs(num(seed, 1)) * 2654435761) >>> 0) || 0x9e3779b9;
    return function () {
      s ^= s << 13; s >>>= 0;
      s ^= s >> 17;
      s ^= s << 5; s >>>= 0;
      return s / 4294967296;
    };
  }
  function sanitizeFileName(name, fallback) {
    var s = str(name, fallback || 'kavalan-daw');
    s = s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim();
    s = s.replace(/^\.+/, '').replace(/\.+$/, '');
    if (!s) s = fallback || 'kavalan-daw';
    return s.slice(0, 120);
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function formatTime(seconds) {
    seconds = Math.max(0, num(seconds));
    var m = Math.floor(seconds / 60);
    var s = seconds - m * 60;
    return m + ':' + pad2(Math.floor(s)) + '.' + Math.floor((s % 1) * 10);
  }

  // ---------------------------------------------------------------- 音高
  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var NOTE_NAMES_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  var NOTE_NAMES_ZH = ['Do', '升Do', 'Re', '升Re', 'Mi', 'Fa', '升Fa', 'Sol', '升Sol', 'La', '升La', 'Si'];
  var LETTER_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

  function midiNoteName(pitch, opts) {
    opts = opts || {};
    pitch = Math.round(clamp(pitch, 0, 127));
    var names = opts.flats ? NOTE_NAMES_FLAT : NOTE_NAMES;
    var pc = ((pitch % 12) + 12) % 12;
    var octave = Math.floor(pitch / 12) - 1;
    if (opts.zh) return NOTE_NAMES_ZH[pc] + octave;
    return names[pc] + octave;
  }
  function noteNameToMidi(name) {
    if (isNum(name)) return Math.round(clamp(name, 0, 127));
    var m = /^\s*([A-Ga-g])([#b♯♭x]*)(-?\d+)?\s*$/.exec(String(name || ''));
    if (!m) return null;
    var pc = LETTER_PC[m[1].toUpperCase()];
    var acc = m[2] || '';
    for (var i = 0; i < acc.length; i++) {
      if (acc[i] === '#' || acc[i] === '♯') pc += 1;
      else if (acc[i] === 'b' || acc[i] === '♭') pc -= 1;
      else if (acc[i] === 'x') pc += 2;
    }
    var octave = m[3] === undefined ? 4 : parseInt(m[3], 10);
    var pitch = (octave + 1) * 12 + pc;
    return (pitch < 0 || pitch > 127) ? null : pitch;
  }
  function frequencyOfPitch(pitch, a4) {
    return num(a4, 440) * Math.pow(2, (num(pitch, 69) - 69) / 12);
  }
  function pitchOfFrequency(freq, a4) {
    freq = Math.max(1, num(freq, 440));
    return 69 + 12 * Math.log2(freq / num(a4, 440));
  }
  function centsBetween(freqA, freqB) {
    if (!(freqA > 0) || !(freqB > 0)) return 0;
    return 1200 * Math.log2(freqB / freqA);
  }

  // ------------------------------------------------- 樂器種類 → GM 音色編號
  // General MIDI program（0-based）。未知種類退回鋼琴（0）或合成主音（80）。
  var GM_PROGRAMS = {
    piano: 0, grandpiano: 0, acousticpiano: 0, upright: 1, brightpiano: 1,
    epiano: 4, electricpiano: 4, rhodes: 4, wurli: 5, harpsichord: 6, clavinet: 7,
    celesta: 8, glockenspiel: 9, musicbox: 10, vibraphone: 11, marimba: 12,
    xylophone: 13, tubularbells: 14, dulcimer: 15,
    organ: 19, churchorgan: 19, drawbarorgan: 16, percussiveorgan: 17, rockorgan: 18,
    reedorgan: 20, accordion: 21, harmonica: 22, tangoaccordion: 23,
    guitar: 24, acousticguitar: 24, nylon: 24, steelguitar: 25, jazzguitar: 26,
    cleanguitar: 27, mutedguitar: 28, overdriveguitar: 29, distortionguitar: 30,
    harmonicsguitar: 31, pluck: 45, pizzicato: 45, harp: 46,
    bass: 33, electricbass: 33, fingerbass: 33, pickbass: 34, fretlessbass: 35,
    slapbass: 36, synthbass: 38, acousticbass: 32, contrabass: 43,
    violin: 40, viola: 41, cello: 42, strings: 48, stringensemble: 48,
    slowstrings: 49, synthstrings: 50, choir: 52, voice: 53, vocal: 53,
    orchestrahit: 55, trumpet: 56, trombone: 57, tuba: 58, mutedtrumpet: 59,
    horn: 60, frenchhorn: 60, brass: 61, synthbrass: 62,
    sax: 65, altosax: 65, tenorsax: 66, barisax: 67, sopranosax: 64,
    oboe: 68, englishhorn: 69, bassoon: 70, clarinet: 71,
    piccolo: 72, flute: 73, recorder: 74, panflute: 75, blownbottle: 76,
    shakuhachi: 77, whistle: 78, ocarina: 79, woodwind: 73,
    lead: 80, squarelead: 80, sawlead: 81, synthlead: 81, calliope: 82,
    chifflead: 83, charang: 84, solovox: 85, fifthslead: 86, basslead: 87,
    pad: 88, newagepad: 88, warmmpad: 89, warmpad: 89, polysynth: 90, choirpad: 91,
    bowedpad: 92, metallicpad: 93, halopad: 94, sweeppad: 95,
    fx: 96, rainfx: 96, soundtrack: 97, crystal: 98, atmosphere: 99,
    brightness: 100, goblins: 101, echoes: 102, scifi: 103,
    sitar: 104, banjo: 105, shamisen: 106, koto: 107, kalimba: 108,
    bagpipe: 109, fiddle: 110, shanai: 111,
    bell: 14, bells: 14, tinklebell: 112, agogo: 113, steeldrums: 114,
    woodblock: 115, taiko: 116, melodictom: 117, synthdrum: 118,
    reversecymbal: 119, guitarfretnoise: 120, breathnoise: 121,
    seashore: 122, birdtweet: 123, telephonering: 124, helicopter: 125,
    applause: 126, gunshot: 127,
    synth: 81, sampler: 0, sample: 0, audio: 0, wavetable: 81,
    fm: 5, subtractive: 81, additive: 16, karplus: 24, physical: 24
  };
  var GM_PROGRAM_NAMES = [
    '平台鋼琴', '明亮鋼琴', '電平台鋼琴', '酒吧鋼琴', '電鋼琴 1', '電鋼琴 2', '大鍵琴', 'Clavinet',
    '鋼片琴', '鐘琴', '音樂盒', '顫音琴', '馬林巴', '木琴', '管鐘', '揚琴',
    '拉桿風琴', '打擊風琴', '搖滾風琴', '教堂管風琴', '簧風琴', '手風琴', '口琴', '探戈手風琴',
    '尼龍弦吉他', '鋼弦吉他', '爵士吉他', '清音吉他', '悶音吉他', '破音吉他', '失真吉他', '泛音吉他',
    '原聲貝斯', '指彈電貝斯', '撥片電貝斯', '無琴格貝斯', 'Slap 貝斯 1', 'Slap 貝斯 2', '合成貝斯 1', '合成貝斯 2',
    '小提琴', '中提琴', '大提琴', '低音提琴', '顫弓弦樂', '撥弦', '豎琴', '定音鼓',
    '弦樂合奏 1', '弦樂合奏 2', '合成弦樂 1', '合成弦樂 2', '合唱 Aahs', '人聲 Oohs', '合成人聲', '管弦重擊',
    '小號', '長號', '低音號', '弱音小號', '法國號', '銅管合奏', '合成銅管 1', '合成銅管 2',
    '高音薩克斯', '中音薩克斯', '次中音薩克斯', '上低音薩克斯', '雙簧管', '英國管', '巴松管', '單簧管',
    '短笛', '長笛', '直笛', '排簫', '吹瓶', '尺八', '哨音', '陶笛',
    '方波主音', '鋸齒主音', '笛管主音', '氣音主音', 'Charang', '人聲主音', '五度主音', '貝斯主音',
    '新世紀音墊', '溫暖音墊', '複音合成音墊', '合唱音墊', '弓弦音墊', '金屬音墊', '光暈音墊', '掃頻音墊',
    '雨聲特效', '配樂特效', '水晶特效', '氛圍特效', '明亮特效', '哥布林特效', '回聲特效', '科幻特效',
    '西塔琴', '班鳩琴', '三味線', '十三弦箏', '卡林巴', '風笛', '民謠提琴', '嗩吶',
    '鈴鐺', 'Agogo', '鋼鼓', '木魚', '太鼓', '旋律通通鼓', '合成鼓', '反轉鈸',
    '吉他滑弦噪音', '呼吸噪音', '海浪', '鳥鳴', '電話鈴', '直升機', '掌聲', '槍聲'
  ];
  function normalizeKind(kind) {
    return String(kind || '').toLowerCase().replace(/[\s_\-]/g, '');
  }
  function gmProgramForKind(kind, preset) {
    if (isNum(preset)) return Math.round(clamp(preset, 0, 127));
    if (isNum(kind)) return Math.round(clamp(kind, 0, 127));
    var key = normalizeKind(kind);
    if (Object.prototype.hasOwnProperty.call(GM_PROGRAMS, key)) return GM_PROGRAMS[key];
    // 部分比對：例如 "warm-pad-2"、"electric-piano"
    var best = null, bestLen = 0;
    for (var k in GM_PROGRAMS) {
      if (key.indexOf(k) >= 0 && k.length > bestLen) { best = GM_PROGRAMS[k]; bestLen = k.length; }
    }
    return best === null ? 0 : best;
  }
  function kindForGmProgram(program) {
    program = Math.round(clamp(program, 0, 127));
    var table = [
      [0, 'piano'], [4, 'epiano'], [6, 'harpsichord'], [8, 'celesta'], [11, 'vibraphone'],
      [12, 'marimba'], [14, 'bell'], [16, 'organ'], [24, 'guitar'], [32, 'bass'],
      [40, 'violin'], [42, 'cello'], [45, 'pluck'], [46, 'harp'], [48, 'strings'],
      [52, 'choir'], [56, 'trumpet'], [60, 'horn'], [61, 'brass'], [64, 'sax'],
      [68, 'oboe'], [71, 'clarinet'], [73, 'flute'], [80, 'lead'], [88, 'pad'],
      [96, 'fx'], [104, 'sitar'], [112, 'bell'], [116, 'taiko']
    ];
    var kind = 'piano';
    for (var i = 0; i < table.length; i++) if (program >= table[i][0]) kind = table[i][1];
    return kind;
  }
  function isDrumTrack(track) {
    if (!track) return false;
    var t = normalizeKind(track.type);
    var k = normalizeKind(track.instrument && track.instrument.kind);
    return t === 'drum' || t === 'drums' || t === 'percussion' ||
      k === 'drum' || k === 'drums' || k === 'drumkit' || k === 'percussion' ||
      track.channel === 9 || track.midiChannel === 10;
  }

  // ------------------------------------------------- GM 鼓組音高對照（ch 10）
  var DRUM_NAMES = {
    35: '大鼓（原聲）', 36: '大鼓', 37: '邊擊', 38: '小鼓（原聲）', 39: '拍手',
    40: '小鼓（電）', 41: '低通通鼓', 42: '閉合踩鈸', 43: '高地通通鼓', 44: '腳踩鈸',
    45: '低通通鼓 2', 46: '開放踩鈸', 47: '低中通通鼓', 48: '高中通通鼓', 49: '碎音鈸 1',
    50: '高通通鼓', 51: '叮叮鈸 1', 52: '中國鈸', 53: '叮叮鈸鈴', 54: '鈴鼓',
    55: '飛濺鈸', 56: '牛鈴', 57: '碎音鈸 2', 58: '顫音器', 59: '叮叮鈸 2',
    60: '高邦哥鼓', 61: '低邦哥鼓', 62: '悶音康加', 63: '開放康加', 64: '低康加',
    65: '高音巴鼓', 66: '低音巴鼓', 67: '高阿哥哥', 68: '低阿哥哥', 69: '沙鈴',
    70: '沙槌', 71: '短哨', 72: '長哨', 73: '短刮瓜', 74: '長刮瓜', 75: '響棒',
    76: '高木魚', 77: '低木魚', 78: '悶音庫卡', 79: '開放庫卡', 80: '悶音三角鐵',
    81: '開放三角鐵'
  };
  var DRUM_NAME_TO_PITCH = {
    kick: 36, bassdrum: 36, bd: 36, kickdrum: 36, acoustickick: 35,
    snare: 38, sd: 38, electricsnare: 40, rim: 37, rimshot: 37, sidestick: 37,
    clap: 39, handclap: 39, closedhat: 42, hat: 42, hihat: 42, closedhihat: 42,
    pedalhat: 44, openhat: 46, openhihat: 46,
    tom: 45, lowtom: 41, floortom: 43, midtom: 47, hitom: 50, hightom: 50,
    crash: 49, crash2: 57, ride: 51, ridebell: 53, china: 52, splash: 55,
    tambourine: 54, cowbell: 56, vibraslap: 58, bongo: 60, hibongo: 60, lobongo: 61,
    conga: 63, muteconga: 62, loconga: 64, timbale: 65, hitimbale: 65, lotimbale: 66,
    agogo: 67, hiagogo: 67, loagogo: 68, cabasa: 69, maracas: 70, shaker: 70,
    whistle: 71, guiro: 73, claves: 75, woodblock: 76, hiwoodblock: 76, lowoodblock: 77,
    cuica: 78, triangle: 81, mutetriangle: 80
  };
  // 小索引（0..15 的鼓機 pad 順序）→ GM 音高
  var DRUM_PAD_ORDER = [36, 38, 42, 46, 39, 41, 45, 50, 49, 51, 37, 56, 54, 70, 75, 53];
  function drumPitchForNote(note) {
    if (!note) return 36;
    var nameKey = normalizeKind(note.drum || note.name || note.pad || '');
    if (nameKey && DRUM_NAME_TO_PITCH[nameKey] !== undefined) return DRUM_NAME_TO_PITCH[nameKey];
    var p = Math.round(num(note.pitch, 36));
    if (p >= 35 && p <= 81) return p;
    if (p >= 0 && p < DRUM_PAD_ORDER.length) return DRUM_PAD_ORDER[p];
    return clamp(p, 35, 81);
  }
  function drumNameForPitch(pitch) {
    return DRUM_NAMES[Math.round(num(pitch))] || ('鼓音 ' + Math.round(num(pitch)));
  }

  // ---------------------------------------------------------------- 速度圖
  function normalizeTempoMap(project) {
    var raw = [];
    if (project && isArr(project.tempoMap)) raw = project.tempoMap.slice();
    if (!raw.length) raw = [{ beat: 0, bpm: num(project && project.bpm, 120) || 120 }];
    var map = raw.map(function (e) {
      return { beat: Math.max(0, num(e && e.beat, 0)), bpm: clamp(num(e && e.bpm, 120) || 120, 20, 400) };
    }).sort(function (a, b) { return a.beat - b.beat; });
    // 同一拍多筆取最後一筆；確保 beat 0 有值
    var dedup = [];
    map.forEach(function (e) {
      if (dedup.length && Math.abs(dedup[dedup.length - 1].beat - e.beat) < 1e-9) dedup[dedup.length - 1] = e;
      else dedup.push(e);
    });
    if (!dedup.length || dedup[0].beat > 0) dedup.unshift({ beat: 0, bpm: dedup.length ? dedup[0].bpm : 120 });
    return dedup;
  }
  function bpmAtBeat(tempoMap, beat) {
    var bpm = tempoMap[0].bpm;
    for (var i = 0; i < tempoMap.length; i++) {
      if (tempoMap[i].beat <= beat + 1e-9) bpm = tempoMap[i].bpm; else break;
    }
    return bpm;
  }
  // 分段積分：拍 → 秒（tempoMap 每段 bpm 恆定）
  function beatToSecondsWithMap(tempoMap, beat) {
    beat = Math.max(0, num(beat));
    var sec = 0;
    for (var i = 0; i < tempoMap.length; i++) {
      var segStart = tempoMap[i].beat;
      var segEnd = (i + 1 < tempoMap.length) ? tempoMap[i + 1].beat : Infinity;
      if (beat <= segStart) break;
      var covered = Math.min(beat, segEnd) - segStart;
      if (covered > 0) sec += covered * 60 / tempoMap[i].bpm;
      if (beat <= segEnd) break;
    }
    return sec;
  }
  function secondsToBeatWithMap(tempoMap, seconds) {
    seconds = Math.max(0, num(seconds));
    var sec = 0;
    for (var i = 0; i < tempoMap.length; i++) {
      var segStart = tempoMap[i].beat;
      var segEnd = (i + 1 < tempoMap.length) ? tempoMap[i + 1].beat : Infinity;
      var segBeats = segEnd - segStart;
      var segSec = isFinite(segBeats) ? segBeats * 60 / tempoMap[i].bpm : Infinity;
      if (seconds <= sec + segSec) return segStart + (seconds - sec) * tempoMap[i].bpm / 60;
      sec += segSec;
    }
    return tempoMap[tempoMap.length - 1].beat;
  }
  function beatToSeconds(project, beat) {
    return beatToSecondsWithMap(normalizeTempoMap(project || {}), beat);
  }
  function secondsToBeat(project, seconds) {
    return secondsToBeatWithMap(normalizeTempoMap(project || {}), seconds);
  }
  function timeSignatureOf(project) {
    var ts = (project && isArr(project.timeSig)) ? project.timeSig : [4, 4];
    var numBeats = Math.round(clamp(num(ts[0], 4) || 4, 1, 32));
    var den = Math.round(num(ts[1], 4) || 4);
    if ([1, 2, 4, 8, 16, 32].indexOf(den) < 0) den = 4;
    return [numBeats, den];
  }
  function beatsPerBar(project) {
    var ts = timeSignatureOf(project);
    return ts[0] * 4 / ts[1]; // 以四分音符為一拍
  }

  // ------------------------------------------------------------- 自動化曲線
  // 支援格式：{volume:[{beat,value}], pan:{points:[...]}}
  //           [{param:'volume', points:[...]}]、{volume:{0:0.8, 4:0.5}}
  function automationPoints(track, param) {
    if (!track || !track.automation) return [];
    var auto = track.automation;
    var raw = null;
    if (isArr(auto)) {
      for (var i = 0; i < auto.length; i++) {
        var lane = auto[i];
        if (lane && (lane.param === param || lane.name === param || lane.type === param)) {
          raw = lane.points || lane.events || lane.values;
          break;
        }
      }
    } else if (typeof auto === 'object') {
      raw = auto[param];
      if (raw && !isArr(raw) && typeof raw === 'object') {
        if (isArr(raw.points)) raw = raw.points;
        else {
          var pts = [];
          for (var k in raw) if (isNum(parseFloat(k))) pts.push({ beat: parseFloat(k), value: raw[k] });
          raw = pts;
        }
      }
    }
    if (!isArr(raw)) return [];
    return raw.map(function (p) {
      if (isArr(p)) return { beat: num(p[0]), value: num(p[1]), curve: 'linear' };
      return {
        beat: num(p && (p.beat !== undefined ? p.beat : p.time)),
        value: num(p && p.value),
        curve: str(p && p.curve, 'linear')
      };
    }).sort(function (a, b) { return a.beat - b.beat; });
  }
  function automationParamsOf(track) {
    var names = {};
    if (!track || !track.automation) return [];
    if (isArr(track.automation)) {
      track.automation.forEach(function (lane) {
        if (lane) names[lane.param || lane.name || lane.type || ''] = true;
      });
    } else {
      for (var k in track.automation) names[k] = true;
    }
    delete names[''];
    return Object.keys(names);
  }
  function sampleAutomation(points, beat, fallback) {
    if (!points || !points.length) return fallback;
    if (beat <= points[0].beat) return points[0].value;
    for (var i = 1; i < points.length; i++) {
      if (beat <= points[i].beat) {
        var a = points[i - 1], b = points[i];
        if (a.curve === 'step' || a.curve === 'hold') return a.value;
        var span = b.beat - a.beat;
        var t = span <= 0 ? 1 : (beat - a.beat) / span;
        if (a.curve === 'smooth' || a.curve === 'sCurve') t = t * t * (3 - 2 * t);
        else if (a.curve === 'exp' || a.curve === 'exponential') t = t * t;
        else if (a.curve === 'log') t = Math.sqrt(t);
        return a.value + (b.value - a.value) * t;
      }
    }
    return points[points.length - 1].value;
  }

  // ------------------------------------------------------------ 專案正規化
  var idCounter = 1;
  function genId(prefix) { return (prefix || 'id') + '-' + (idCounter++).toString(36) + '-' + Date.now().toString(36); }

  function normalizeVelocity(v) {
    if (!isNum(v)) return 0.8;
    if (v > 1) return clamp01(v / 127); // 1..127 形式
    return clamp01(v);
  }
  function clipLengthBeats(clip) {
    if (isNum(clip.lengthBeats) && clip.lengthBeats > 0) return clip.lengthBeats;
    if (isNum(clip.length) && clip.length > 0) return clip.length;
    var end = 0;
    asArr(clip.notes).forEach(function (n) {
      end = Math.max(end, num(n && n.start) + Math.max(0.05, num(n && n.length, 0.25)));
    });
    return end > 0 ? end : 4;
  }
  // loopCount 語意：總播放次數（1 = 播一次，預設）。也接受 repeats / loop / loops。
  function clipLoopCount(clip) {
    var n = clip.loopCount;
    if (!isNum(n)) n = clip.repeats;
    if (!isNum(n)) n = clip.loops;
    if (!isNum(n)) n = clip.loop;
    if (!isNum(n) || n < 1) return 1;
    return Math.min(1024, Math.floor(n));
  }
  function normalizeProject(project) {
    project = (project && typeof project === 'object') ? project : {};
    var tempoMap = normalizeTempoMap(project);
    var out = {
      app: 'kavalan-daw',
      version: 1,
      name: str(project.name, '未命名專案'),
      bpm: tempoMap[0].bpm,
      tempoMap: tempoMap,
      timeSig: timeSignatureOf(project),
      tracks: [],
      buses: deepClone(asArr(project.buses)),
      master: {
        volume: isNum(project.master && project.master.volume) ? clamp(project.master.volume, 0, 2) : 0.9,
        pan: clamp(num(project.master && project.master.pan), -1, 1),
        effects: deepClone(asArr(project.master && project.master.effects))
      }
    };
    if (project.key) out.key = deepClone(project.key);
    if (isArr(project.markers)) out.markers = deepClone(project.markers);
    if (project.loop) out.loop = deepClone(project.loop);
    asArr(project.tracks).forEach(function (track, ti) {
      track = track || {};
      var inst = track.instrument || {};
      var t = {
        id: str(track.id, 'track-' + (ti + 1)),
        name: str(track.name, '軌道 ' + (ti + 1)),
        type: str(track.type, isDrumTrack(track) ? 'drum' : 'midi'),
        instrument: {
          kind: str(inst.kind, isDrumTrack(track) ? 'drums' : 'piano'),
          preset: inst.preset,
          params: deepClone(inst.params || {})
        },
        clips: [],
        volume: isNum(track.volume) ? clamp(track.volume, 0, 2) : 0.8,
        pan: clamp(num(track.pan), -1, 1),
        mute: !!track.mute,
        solo: !!track.solo,
        effects: deepClone(asArr(track.effects)),
        automation: deepClone(track.automation || {})
      };
      if (isNum(track.channel)) t.channel = Math.round(clamp(track.channel, 0, 15));
      asArr(track.clips).forEach(function (clip, ci) {
        clip = clip || {};
        var c = {
          id: str(clip.id, t.id + '-clip-' + (ci + 1)),
          name: str(clip.name, ''),
          startBeat: Math.max(0, num(clip.startBeat !== undefined ? clip.startBeat : clip.start)),
          lengthBeats: clipLengthBeats(clip),
          loopCount: clipLoopCount(clip),
          muted: !!clip.muted,
          notes: []
        };
        asArr(clip.notes).forEach(function (note) {
          if (!note) return;
          var pitch = isNum(note.pitch) ? Math.round(clamp(note.pitch, 0, 127)) : noteNameToMidi(note.pitch);
          if (pitch === null || pitch === undefined) return;
          var n = {
            pitch: pitch,
            start: Math.max(0, num(note.start)),
            length: Math.max(0.01, num(note.length, num(note.duration, 0.25))),
            velocity: normalizeVelocity(note.velocity)
          };
          if (note.drum || note.name) n.drum = note.drum || note.name;
          c.notes.push(n);
        });
        c.notes.sort(function (a, b) { return a.start - b.start || a.pitch - b.pitch; });
        t.clips.push(c);
      });
      out.tracks.push(t);
    });
    return out;
  }
  function validateProject(project) {
    var errors = [], warnings = [];
    if (!project || typeof project !== 'object') {
      return { ok: false, errors: ['專案不是物件'], warnings: warnings };
    }
    if (project.app && project.app !== 'kavalan-daw') warnings.push('app 欄位不是 kavalan-daw：' + project.app);
    if (!isArr(project.tracks)) errors.push('tracks 不是陣列');
    var p = normalizeProject(project);
    if (!p.tracks.length) warnings.push('專案沒有任何軌道');
    p.tracks.forEach(function (t) {
      if (!t.clips.length) warnings.push('軌道「' + t.name + '」沒有片段');
      t.clips.forEach(function (c) {
        c.notes.forEach(function (n) {
          if (n.start >= c.lengthBeats) {
            warnings.push('軌道「' + t.name + '」有音符起點超出片段長度（將被略過）');
          }
        });
      });
    });
    if (p.bpm < 40 || p.bpm > 240) warnings.push('BPM ' + p.bpm + ' 超出常見範圍 40–240');
    return { ok: errors.length === 0, errors: errors, warnings: warnings, project: p };
  }
  // 軌道是否可聽：有任何 solo 時只有 solo 軌可聽；mute 永遠靜音（除非 includeMuted）
  function trackAudible(project, track, opts) {
    opts = opts || {};
    if (track.mute && !opts.includeMuted) return false;
    if (opts.ignoreSolo) return true;
    var anySolo = project.tracks.some(function (t) { return t.solo; });
    if (anySolo && !track.solo && !opts.includeMuted) return false;
    return true;
  }
  // 展開所有片段（含循環）成絕對拍位置的音符清單
  function expandTrackNotes(track, opts) {
    opts = opts || {};
    var out = [];
    asArr(track.clips).forEach(function (clip) {
      if (clip.muted && !opts.includeMutedClips) return;
      var len = clipLengthBeats(clip);
      var loops = clipLoopCount(clip);
      for (var iter = 0; iter < loops; iter++) {
        var base = clip.startBeat + iter * len;
        asArr(clip.notes).forEach(function (note) {
          if (note.start >= len) return; // 超出片段的音符不播
          var startBeat = base + note.start;
          var lengthBeats = Math.min(note.length, len - note.start);
          if (opts.startBeat !== undefined && startBeat + lengthBeats <= opts.startBeat && !opts.includeOverlapping) return;
          if (opts.endBeat !== undefined && startBeat >= opts.endBeat) return;
          out.push({
            pitch: note.pitch,
            drum: note.drum,
            startBeat: startBeat,
            lengthBeats: Math.max(0.01, lengthBeats),
            velocity: normalizeVelocity(note.velocity),
            clipId: clip.id,
            loopIteration: iter
          });
        });
      }
    });
    out.sort(function (a, b) { return a.startBeat - b.startBeat || a.pitch - b.pitch; });
    return out;
  }
  function expandProjectNotes(project, opts) {
    opts = opts || {};
    var p = project && project.__normalized ? project : normalizeProject(project);
    var out = [];
    p.tracks.forEach(function (track, ti) {
      if (!opts.includeInaudible && !trackAudible(p, track, opts)) return;
      expandTrackNotes(track, opts).forEach(function (n) {
        n.trackIndex = ti;
        n.trackId = track.id;
        n.trackName = track.name;
        out.push(n);
      });
    });
    out.sort(function (a, b) { return a.startBeat - b.startBeat || a.trackIndex - b.trackIndex || a.pitch - b.pitch; });
    return out;
  }
  function projectEndBeat(project, opts) {
    opts = opts || {};
    var p = normalizeProject(project);
    var end = 0;
    p.tracks.forEach(function (track) {
      if (!opts.includeInaudible && !trackAudible(p, track, opts)) return;
      asArr(track.clips).forEach(function (clip) {
        if (clip.muted && !opts.includeMutedClips) return;
        end = Math.max(end, clip.startBeat + clipLengthBeats(clip) * clipLoopCount(clip));
      });
    });
    return end;
  }
  function projectDurationSeconds(project, opts) {
    var p = normalizeProject(project);
    return beatToSecondsWithMap(p.tempoMap, projectEndBeat(p, opts));
  }

  // ------------------------------------------------------------ 和弦／調性偵測
  var CHORD_TEMPLATES = [
    { suffix: '', zh: '大三和弦', intervals: [0, 4, 7] },
    { suffix: 'm', zh: '小三和弦', intervals: [0, 3, 7] },
    { suffix: 'dim', zh: '減三和弦', intervals: [0, 3, 6] },
    { suffix: 'aug', zh: '增三和弦', intervals: [0, 4, 8] },
    { suffix: 'sus2', zh: '掛二和弦', intervals: [0, 2, 7] },
    { suffix: 'sus4', zh: '掛四和弦', intervals: [0, 5, 7] },
    { suffix: '5', zh: '強力和弦', intervals: [0, 7] },
    { suffix: '6', zh: '大六和弦', intervals: [0, 4, 7, 9] },
    { suffix: 'm6', zh: '小六和弦', intervals: [0, 3, 7, 9] },
    { suffix: '7', zh: '屬七和弦', intervals: [0, 4, 7, 10] },
    { suffix: 'maj7', zh: '大七和弦', intervals: [0, 4, 7, 11] },
    { suffix: 'm7', zh: '小七和弦', intervals: [0, 3, 7, 10] },
    { suffix: 'mMaj7', zh: '小大七和弦', intervals: [0, 3, 7, 11] },
    { suffix: 'dim7', zh: '減七和弦', intervals: [0, 3, 6, 9] },
    { suffix: 'm7b5', zh: '半減七和弦', intervals: [0, 3, 6, 10] },
    { suffix: 'add9', zh: '加九和弦', intervals: [0, 4, 7, 14] },
    { suffix: 'madd9', zh: '小加九和弦', intervals: [0, 3, 7, 14] },
    { suffix: '9', zh: '屬九和弦', intervals: [0, 4, 7, 10, 14] },
    { suffix: 'maj9', zh: '大九和弦', intervals: [0, 4, 7, 11, 14] },
    { suffix: 'm9', zh: '小九和弦', intervals: [0, 3, 7, 10, 14] },
    { suffix: '11', zh: '屬十一和弦', intervals: [0, 4, 7, 10, 14, 17] },
    { suffix: '13', zh: '屬十三和弦', intervals: [0, 4, 7, 10, 14, 21] }
  ];
  // pitchClasses: {pc: weight} 或音高陣列；bassPc 可選
  function detectChord(pitchClasses, bassPc) {
    var weights = new Array(12).fill(0);
    if (isArr(pitchClasses)) {
      pitchClasses.forEach(function (p) { weights[((Math.round(p) % 12) + 12) % 12] += 1; });
    } else if (pitchClasses && typeof pitchClasses === 'object') {
      for (var k in pitchClasses) weights[((parseInt(k, 10) % 12) + 12) % 12] += num(pitchClasses[k]);
    }
    var present = [];
    var total = 0;
    for (var pc = 0; pc < 12; pc++) { if (weights[pc] > 0) present.push(pc); total += weights[pc]; }
    if (!present.length || total <= 0) return null;
    if (present.length === 1) {
      return {
        root: present[0], rootName: NOTE_NAMES[present[0]], suffix: '',
        name: NOTE_NAMES[present[0]], zh: '單音', score: 1, bass: bassPc
      };
    }
    var best = null;
    for (var root = 0; root < 12; root++) {
      for (var ti = 0; ti < CHORD_TEMPLATES.length; ti++) {
        var tpl = CHORD_TEMPLATES[ti];
        var chordPcs = {};
        tpl.intervals.forEach(function (iv) { chordPcs[(root + iv) % 12] = true; });
        var hit = 0, miss = 0, extra = 0;
        for (var p2 = 0; p2 < 12; p2++) {
          if (chordPcs[p2]) { hit += weights[p2]; if (weights[p2] === 0) miss += 0.35; }
          else extra += weights[p2];
        }
        var score = (hit - extra * 1.4 - miss * total * 0.12) / total;
        if (bassPc !== undefined && bassPc !== null && ((bassPc % 12) + 12) % 12 === root) score += 0.08;
        if (!best || score > best.score) {
          best = {
            root: root, rootName: NOTE_NAMES[root], suffix: tpl.suffix,
            name: NOTE_NAMES[root] + tpl.suffix, zh: tpl.zh, score: score, bass: bassPc
          };
        }
      }
    }
    if (best && bassPc !== undefined && bassPc !== null) {
      var bpc = ((Math.round(bassPc) % 12) + 12) % 12;
      if (bpc !== best.root) best.name += '/' + NOTE_NAMES[bpc];
    }
    return best;
  }
  // Krumhansl-Schmuckler 調性偵測
  var KEY_PROFILE_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  var KEY_PROFILE_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  function correlate(a, b) {
    var n = a.length, ma = 0, mb = 0, i;
    for (i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
    ma /= n; mb /= n;
    var numSum = 0, da = 0, db = 0;
    for (i = 0; i < n; i++) {
      numSum += (a[i] - ma) * (b[i] - mb);
      da += (a[i] - ma) * (a[i] - ma);
      db += (b[i] - mb) * (b[i] - mb);
    }
    return (da > 0 && db > 0) ? numSum / Math.sqrt(da * db) : 0;
  }
  function detectKey(project) {
    var p = normalizeProject(project);
    if (p.key && isNum(p.key.tonic)) {
      return {
        tonic: ((Math.round(p.key.tonic) % 12) + 12) % 12,
        mode: p.key.mode === 'minor' ? 'minor' : 'major',
        name: NOTE_NAMES[((Math.round(p.key.tonic) % 12) + 12) % 12] +
          (p.key.mode === 'minor' ? ' 小調' : ' 大調'),
        confidence: 1, source: 'project'
      };
    }
    var hist = new Array(12).fill(0);
    expandProjectNotes(p, { includeInaudible: true }).forEach(function (n) {
      var track = p.tracks[n.trackIndex];
      if (track && isDrumTrack(track)) return;
      hist[((n.pitch % 12) + 12) % 12] += n.lengthBeats * (0.4 + n.velocity);
    });
    if (hist.every(function (v) { return v === 0; })) {
      return { tonic: 0, mode: 'major', name: 'C 大調', confidence: 0, source: 'default' };
    }
    var best = null;
    for (var tonic = 0; tonic < 12; tonic++) {
      ['major', 'minor'].forEach(function (mode) {
        var profile = mode === 'major' ? KEY_PROFILE_MAJOR : KEY_PROFILE_MINOR;
        var rotated = [];
        for (var i = 0; i < 12; i++) rotated.push(profile[(i - tonic + 12) % 12]);
        var score = correlate(hist, rotated);
        if (!best || score > best.confidence) {
          best = {
            tonic: tonic, mode: mode,
            name: NOTE_NAMES[tonic] + (mode === 'minor' ? ' 小調' : ' 大調'),
            confidence: score, source: 'detected'
          };
        }
      });
    }
    return best;
  }
  // 調號升降記號數（正=升號、負=降號）
  function keyFifths(key) {
    var majorFifths = { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6, 1: -5, 8: -4, 3: -3, 10: -2, 5: -1 };
    var tonic = key.mode === 'minor' ? (key.tonic + 3) % 12 : key.tonic;
    return majorFifths[tonic] || 0;
  }

  // ------------------------------------------------------------ 位元組讀寫
  function ByteWriter() { this.bytes = []; }
  ByteWriter.prototype.u8 = function (v) { this.bytes.push(v & 0xff); return this; };
  ByteWriter.prototype.bytesArr = function (arr) {
    for (var i = 0; i < arr.length; i++) this.bytes.push(arr[i] & 0xff);
    return this;
  };
  ByteWriter.prototype.ascii = function (s) {
    for (var i = 0; i < s.length; i++) this.bytes.push(s.charCodeAt(i) & 0x7f);
    return this;
  };
  ByteWriter.prototype.u16be = function (v) {
    return this.u8((v >> 8) & 0xff).u8(v & 0xff);
  };
  ByteWriter.prototype.u32be = function (v) {
    return this.u8((v >>> 24) & 0xff).u8((v >>> 16) & 0xff)
      .u8((v >>> 8) & 0xff).u8(v & 0xff);
  };
  ByteWriter.prototype.u16le = function (v) {
    return this.u8(v & 0xff).u8((v >> 8) & 0xff);
  };
  ByteWriter.prototype.u32le = function (v) {
    return this.u8(v & 0xff).u8((v >>> 8) & 0xff)
      .u8((v >>> 16) & 0xff).u8((v >>> 24) & 0xff);
  };
  ByteWriter.prototype.i16le = function (v) { return this.u16le(v & 0xffff); };
  ByteWriter.prototype.i32le = function (v) { return this.u32le(v >>> 0); };
  ByteWriter.prototype.f32le = function (v) {
    var buf = new DataView(new ArrayBuffer(4));
    buf.setFloat32(0, v, true);
    return this.bytesArr(new Uint8Array(buf.buffer));
  };
  ByteWriter.prototype.f64le = function (v) {
    var buf = new DataView(new ArrayBuffer(8));
    buf.setFloat64(0, v, true);
    return this.bytesArr(new Uint8Array(buf.buffer));
  };
  ByteWriter.prototype.vlq = function (v) { return this.bytesArr(encodeVLQ(v)); };
  ByteWriter.prototype.length = function () { return this.bytes.length; };
  ByteWriter.prototype.toUint8Array = function () { return new Uint8Array(this.bytes); };

  function ByteReader(bytes, offset, length) {
    this.bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    this.pos = offset || 0;
    this.end = length === undefined ? this.bytes.length : Math.min(this.bytes.length, this.pos + length);
  }
  ByteReader.prototype.remaining = function () { return Math.max(0, this.end - this.pos); };
  ByteReader.prototype.eof = function () { return this.pos >= this.end; };
  ByteReader.prototype.u8 = function () {
    if (this.pos >= this.end) throw new Error('資料提前結束（unexpected end of data）');
    return this.bytes[this.pos++];
  };
  ByteReader.prototype.peek = function () {
    return this.pos < this.end ? this.bytes[this.pos] : -1;
  };
  ByteReader.prototype.skip = function (n) { this.pos = Math.min(this.end, this.pos + Math.max(0, n)); };
  ByteReader.prototype.take = function (n) {
    n = Math.max(0, Math.min(n, this.remaining()));
    var out = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  };
  ByteReader.prototype.ascii = function (n) {
    var s = '';
    var chunk = this.take(n);
    for (var i = 0; i < chunk.length; i++) s += String.fromCharCode(chunk[i]);
    return s;
  };
  ByteReader.prototype.u16be = function () { return (this.u8() << 8) | this.u8(); };
  ByteReader.prototype.u32be = function () {
    return ((this.u8() << 24) | (this.u8() << 16) | (this.u8() << 8) | this.u8()) >>> 0;
  };
  ByteReader.prototype.u16le = function () { return this.u8() | (this.u8() << 8); };
  ByteReader.prototype.u32le = function () {
    return (this.u8() | (this.u8() << 8) | (this.u8() << 16) | (this.u8() << 24)) >>> 0;
  };
  ByteReader.prototype.vlq = function () {
    var value = 0, count = 0, b;
    do {
      b = this.u8();
      value = (value << 7) | (b & 0x7f);
      count++;
      if (count > 5) throw new Error('VLQ 過長（超過 5 位元組）');
    } while (b & 0x80);
    return value >>> 0;
  };

  // 可變長度量（Variable-Length Quantity）：每位元組 7 bits，最高位為續接旗標
  function encodeVLQ(value) {
    value = Math.max(0, Math.floor(num(value))) >>> 0;
    if (value === 0) return [0];
    var stack = [];
    while (value > 0) {
      stack.push(value & 0x7f);
      value >>>= 7;
    }
    stack.reverse();
    for (var i = 0; i < stack.length - 1; i++) stack[i] |= 0x80;
    return stack;
  }
  function decodeVLQ(bytes, offset) {
    var reader = new ByteReader(bytes, offset || 0);
    var value = reader.vlq();
    return { value: value, bytesRead: reader.pos - (offset || 0) };
  }

  // UTF-8 編解碼（TextEncoder 不存在時的後備實作）
  function utf8Encode(text) {
    text = String(text === undefined || text === null ? '' : text);
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text);
    var out = [];
    for (var i = 0; i < text.length; i++) {
      var cp = text.codePointAt(i);
      if (cp > 0xffff) i++;
      if (cp < 0x80) out.push(cp);
      else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
      else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    }
    return new Uint8Array(out);
  }
  function utf8Decode(bytes) {
    var arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (typeof TextDecoder !== 'undefined') {
      try { return new TextDecoder('utf-8').decode(arr); } catch (e) { /* 落入後備 */ }
    }
    var out = '', i = 0;
    while (i < arr.length) {
      var b = arr[i++];
      var cp;
      if (b < 0x80) cp = b;
      else if ((b & 0xe0) === 0xc0) cp = ((b & 0x1f) << 6) | ((arr[i++] || 0) & 0x3f);
      else if ((b & 0xf0) === 0xe0) {
        cp = ((b & 0x0f) << 12) | (((arr[i++] || 0) & 0x3f) << 6) | ((arr[i++] || 0) & 0x3f);
      } else if ((b & 0xf8) === 0xf0) {
        cp = ((b & 0x07) << 18) | (((arr[i++] || 0) & 0x3f) << 12) |
          (((arr[i++] || 0) & 0x3f) << 6) | ((arr[i++] || 0) & 0x3f);
      } else cp = 0xfffd;
      out += String.fromCodePoint(cp);
    }
    return out;
  }

  // ================================================================ MIDI 寫出
  // 事件排序優先序：同 tick 時，設定類事件先於 note-on，note-off 先於 note-on
  var EVENT_PRIORITY = {
    meta: 0, program: 1, control: 2, pitchbend: 3, channelpressure: 4,
    noteoff: 5, noteon: 6, polypressure: 7, sysex: 8
  };
  function beatToTick(beat, ppq) { return Math.max(0, Math.round(num(beat) * (ppq || PPQ))); }

  function metaEvent(tick, type, dataBytes) {
    return { tick: tick, kind: 'meta', metaType: type, data: dataBytes };
  }
  function textMeta(tick, type, text) {
    return metaEvent(tick, type, Array.prototype.slice.call(utf8Encode(text)));
  }
  function assignChannels(project) {
    var next = 0;
    return project.tracks.map(function (track) {
      if (isDrumTrack(track)) return 9; // 第 10 頻道（0-based 9）
      if (isNum(track.channel) && track.channel !== 9) return Math.round(clamp(track.channel, 0, 15));
      var ch = next;
      next++;
      if (next === 9) next++;
      if (next > 15) next = 0; // 超過 15 軌旋律軌時重用頻道
      return ch;
    });
  }
  function automationToMidiEvents(track, channel, ppq, opts) {
    var events = [];
    var mapping = [
      { param: 'volume', cc: 7, scale: function (v) { return clamp01(v) * 127; } },
      { param: 'pan', cc: 10, scale: function (v) { return (clamp(v, -1, 1) + 1) / 2 * 127; } },
      { param: 'modulation', cc: 1, scale: function (v) { return clamp01(v) * 127; } },
      { param: 'modWheel', cc: 1, scale: function (v) { return clamp01(v) * 127; } },
      { param: 'expression', cc: 11, scale: function (v) { return clamp01(v) * 127; } },
      { param: 'sustain', cc: 64, scale: function (v) { return v >= 0.5 ? 127 : 0; } },
      { param: 'reverb', cc: 91, scale: function (v) { return clamp01(v) * 127; } },
      { param: 'chorus', cc: 93, scale: function (v) { return clamp01(v) * 127; } },
      { param: 'brightness', cc: 74, scale: function (v) { return clamp01(v) * 127; } },
      { param: 'cutoff', cc: 74, scale: function (v) { return clamp01(v) * 127; } },
      { param: 'resonance', cc: 71, scale: function (v) { return clamp01(v) * 127; } }
    ];
    mapping.forEach(function (m) {
      automationPoints(track, m.param).forEach(function (p) {
        events.push({
          tick: beatToTick(p.beat, ppq), kind: 'control', channel: channel,
          controller: m.cc, value: Math.round(clamp(m.scale(p.value), 0, 127))
        });
      });
    });
    // 滑音（pitch bend）：值可為 -1..1 或 -8192..8191
    ['pitchBend', 'pitchbend', 'bend'].forEach(function (param) {
      automationPoints(track, param).forEach(function (p) {
        var v = p.value;
        var bend = Math.abs(v) <= 1 ? Math.round(v * 8191) : Math.round(clamp(v, -8192, 8191));
        events.push({
          tick: beatToTick(p.beat, ppq), kind: 'pitchbend', channel: channel,
          value: clamp(bend + 8192, 0, 16383)
        });
      });
    });
    if (opts && opts.pitchBendRange) {
      // RPN 0：設定滑音範圍（半音）
      var semis = Math.round(clamp(opts.pitchBendRange, 1, 24));
      [[101, 0], [100, 0], [6, semis], [38, 0], [101, 127], [100, 127]].forEach(function (pair) {
        events.push({ tick: 0, kind: 'control', channel: channel, controller: pair[0], value: pair[1] });
      });
    }
    return events;
  }
  function buildConductorEvents(project, ppq, opts) {
    var events = [];
    events.push(textMeta(0, 0x03, str(project.name, 'WhiskyBoss Studio')));
    events.push(textMeta(0, 0x01, '由 WhiskyBoss Studio 匯出（WhiskyBoss Everything #1002）'));
    var ts = timeSignatureOf(project);
    var denPow = Math.round(Math.log2(ts[1]));
    events.push(metaEvent(0, 0x58, [ts[0], denPow, 24, 8])); // 拍號
    var key = detectKey(project);
    var fifths = keyFifths(key);
    events.push(metaEvent(0, 0x59, [fifths & 0xff, key.mode === 'minor' ? 1 : 0])); // 調號
    project.tempoMap.forEach(function (entry) {
      var mpqn = Math.round(60000000 / entry.bpm); // 每四分音符微秒數
      events.push(metaEvent(beatToTick(entry.beat, ppq), 0x51,
        [(mpqn >> 16) & 0xff, (mpqn >> 8) & 0xff, mpqn & 0xff]));
    });
    asArr(project.markers).forEach(function (marker) {
      if (!marker) return;
      events.push(textMeta(beatToTick(marker.beat, ppq), 0x06,
        str(marker.name || marker.text, '標記')));
    });
    if (opts.includeClipMarkers) {
      project.tracks.forEach(function (track) {
        asArr(track.clips).forEach(function (clip) {
          if (clip.name) {
            events.push(textMeta(beatToTick(clip.startBeat, ppq), 0x06,
              track.name + '：' + clip.name));
          }
        });
      });
    }
    return events;
  }
  function buildTrackEvents(project, track, channel, ppq, opts) {
    var events = [];
    var drum = isDrumTrack(track);
    events.push(textMeta(0, 0x03, track.name));
    var instName = drum ? '鼓組（頻道 10）' :
      (GM_PROGRAM_NAMES[gmProgramForKind(track.instrument.kind, track.instrument.preset)] || track.instrument.kind);
    events.push(textMeta(0, 0x04, instName));
    if (!drum) {
      events.push({
        tick: 0, kind: 'program', channel: channel,
        program: gmProgramForKind(track.instrument.kind, track.instrument.preset)
      });
    }
    // 初始音量／聲像／表情
    events.push({ tick: 0, kind: 'control', channel: channel, controller: 7,
      value: Math.round(clamp01(track.volume) * 127) });
    events.push({ tick: 0, kind: 'control', channel: channel, controller: 10,
      value: Math.round((clamp(track.pan, -1, 1) + 1) / 2 * 127) });
    events.push({ tick: 0, kind: 'control', channel: channel, controller: 11, value: 127 });
    events.push({ tick: 0, kind: 'pitchbend', channel: channel, value: 8192 });
    if (opts.includeAutomation !== false) {
      events = events.concat(automationToMidiEvents(track, channel, ppq, opts));
    }
    var notes = expandTrackNotes(track, {
      includeMutedClips: !!opts.includeMuted,
      startBeat: opts.startBeat, endBeat: opts.endBeat,
      includeOverlapping: true
    });
    var offset = num(opts.startBeat, 0);
    notes.forEach(function (note) {
      var pitch = drum ? drumPitchForNote(note) : Math.round(clamp(note.pitch, 0, 127));
      var startTick = beatToTick(Math.max(0, note.startBeat - offset), ppq);
      var endTick = beatToTick(Math.max(note.startBeat - offset + 0.01,
        note.startBeat - offset + note.lengthBeats), ppq);
      if (endTick <= startTick) endTick = startTick + 1;
      var velocity = Math.round(clamp(normalizeVelocity(note.velocity), 0.01, 1) * 127);
      events.push({ tick: startTick, kind: 'noteon', channel: channel, pitch: pitch, velocity: velocity });
      events.push({
        tick: endTick, kind: 'noteoff', channel: channel, pitch: pitch,
        velocity: opts.noteOffVelocity === undefined ? 64 : Math.round(clamp(opts.noteOffVelocity, 0, 127))
      });
    });
    return events;
  }
  function sortMidiEvents(events) {
    return events.slice().sort(function (a, b) {
      if (a.tick !== b.tick) return a.tick - b.tick;
      var pa = EVENT_PRIORITY[a.kind] === undefined ? 9 : EVENT_PRIORITY[a.kind];
      var pb = EVENT_PRIORITY[b.kind] === undefined ? 9 : EVENT_PRIORITY[b.kind];
      if (pa !== pb) return pa - pb;
      return (a.pitch || 0) - (b.pitch || 0);
    });
  }
  function writeMidiTrack(events, opts) {
    opts = opts || {};
    var sorted = sortMidiEvents(events);
    var body = new ByteWriter();
    var lastTick = 0;
    var runningStatus = -1;
    var useRunning = !!opts.runningStatus;
    sorted.forEach(function (ev) {
      var delta = Math.max(0, ev.tick - lastTick);
      lastTick = ev.tick;
      body.vlq(delta);
      if (ev.kind === 'meta') {
        body.u8(0xff).u8(ev.metaType & 0x7f).vlq(ev.data.length).bytesArr(ev.data);
        runningStatus = -1; // meta 事件清除 running status
        return;
      }
      if (ev.kind === 'sysex') {
        body.u8(0xf0).vlq(ev.data.length).bytesArr(ev.data);
        runningStatus = -1;
        return;
      }
      var status;
      var data;
      switch (ev.kind) {
        case 'noteoff': status = 0x80 | ev.channel; data = [ev.pitch, ev.velocity]; break;
        case 'noteon': status = 0x90 | ev.channel; data = [ev.pitch, ev.velocity]; break;
        case 'polypressure': status = 0xa0 | ev.channel; data = [ev.pitch, ev.value]; break;
        case 'control': status = 0xb0 | ev.channel; data = [ev.controller, ev.value]; break;
        case 'program': status = 0xc0 | ev.channel; data = [ev.program]; break;
        case 'channelpressure': status = 0xd0 | ev.channel; data = [ev.value]; break;
        case 'pitchbend':
          status = 0xe0 | ev.channel;
          data = [ev.value & 0x7f, (ev.value >> 7) & 0x7f];
          break;
        default: return;
      }
      if (!useRunning || status !== runningStatus) body.u8(status);
      runningStatus = status;
      data.forEach(function (d) { body.u8(clamp(Math.round(d), 0, 127)); });
    });
    // End of Track
    body.vlq(0).u8(0xff).u8(0x2f).vlq(0);
    var out = new ByteWriter();
    out.ascii('MTrk').u32be(body.length()).bytesArr(body.toUint8Array());
    return out.toUint8Array();
  }
  // exportMIDI(project, opts) -> Uint8Array（SMF format 1，PPQ 480）
  // opts: {ppq, runningStatus, includeMuted, includeAutomation, startBeat, endBeat,
  //        pitchBendRange, noteOffVelocity, includeClipMarkers, format}
  function exportMIDI(project, opts) {
    opts = opts || {};
    var p = normalizeProject(project);
    var ppq = Math.round(clamp(num(opts.ppq, PPQ) || PPQ, 24, 9600));
    var channels = assignChannels(p);
    var trackChunks = [];
    var conductor = buildConductorEvents(p, ppq, opts);
    if (opts.format === 0) {
      var all = conductor.slice();
      p.tracks.forEach(function (track, ti) {
        if (!opts.includeMuted && !trackAudible(p, track, opts)) return;
        all = all.concat(buildTrackEvents(p, track, channels[ti], ppq, opts));
      });
      trackChunks.push(writeMidiTrack(all, opts));
    } else {
      trackChunks.push(writeMidiTrack(conductor, opts));
      p.tracks.forEach(function (track, ti) {
        if (!opts.includeMuted && !trackAudible(p, track, opts)) return;
        trackChunks.push(writeMidiTrack(buildTrackEvents(p, track, channels[ti], ppq, opts), opts));
      });
    }
    var out = new ByteWriter();
    out.ascii('MThd').u32be(6)
      .u16be(opts.format === 0 ? 0 : 1)
      .u16be(trackChunks.length)
      .u16be(ppq);
    trackChunks.forEach(function (chunk) { out.bytesArr(chunk); });
    return out.toUint8Array();
  }

  // ================================================================ MIDI 讀入
  function parseMidiHeader(reader) {
    var magic = reader.ascii(4);
    if (magic !== 'MThd') throw new Error('不是 MIDI 檔：缺少 MThd 標頭（實際為「' + magic + '」）');
    var headerLen = reader.u32be();
    if (headerLen < 6) throw new Error('MIDI 標頭長度異常：' + headerLen);
    var format = reader.u16be();
    var trackCount = reader.u16be();
    var division = reader.u16be();
    if (headerLen > 6) reader.skip(headerLen - 6);
    var ppq, smpte = null;
    if (division & 0x8000) {
      // SMPTE：高位元組為負幀率，低位元組為每幀 tick 數
      var fps = 256 - ((division >> 8) & 0xff);
      var ticksPerFrame = division & 0xff;
      smpte = { fps: fps, ticksPerFrame: ticksPerFrame };
      ppq = Math.max(1, Math.round(fps * ticksPerFrame / 2)); // 以 120 BPM 近似換算
    } else {
      ppq = division || PPQ;
    }
    return { format: format, trackCount: trackCount, division: division, ppq: ppq, smpte: smpte };
  }
  function parseMidiTrackChunk(reader, trackIndex) {
    var events = [];
    var tick = 0;
    var runningStatus = -1;
    while (!reader.eof()) {
      var delta = reader.vlq();
      tick += delta;
      var status = reader.peek();
      if (status < 0) break;
      if (status < 0x80) {
        if (runningStatus < 0) throw new Error('MIDI 軌道 ' + trackIndex + ' 出現無 running status 的資料位元組');
        status = runningStatus;
      } else {
        reader.u8();
        if (status < 0xf0) runningStatus = status;
        else runningStatus = -1;
      }
      if (status === 0xff) { // meta
        var metaType = reader.u8();
        var metaLen = reader.vlq();
        var data = reader.take(metaLen);
        events.push({ tick: tick, kind: 'meta', metaType: metaType, data: data, trackIndex: trackIndex });
        if (metaType === 0x2f) break; // End of Track
        continue;
      }
      if (status === 0xf0 || status === 0xf7) { // sysex：跳過內容
        var sysexLen = reader.vlq();
        var sysexData = reader.take(sysexLen);
        events.push({ tick: tick, kind: 'sysex', data: sysexData, trackIndex: trackIndex });
        continue;
      }
      if (status >= 0xf0) { // 其他系統即時／共通訊息，檔案中罕見
        if (status === 0xf1 || status === 0xf3) reader.skip(1);
        else if (status === 0xf2) reader.skip(2);
        continue;
      }
      var channel = status & 0x0f;
      var hi = status & 0xf0;
      var d1 = reader.u8() & 0x7f;
      var d2 = (hi === 0xc0 || hi === 0xd0) ? 0 : (reader.u8() & 0x7f);
      var ev = { tick: tick, channel: channel, trackIndex: trackIndex };
      switch (hi) {
        case 0x80: ev.kind = 'noteoff'; ev.pitch = d1; ev.velocity = d2; break;
        case 0x90:
          if (d2 === 0) { ev.kind = 'noteoff'; ev.pitch = d1; ev.velocity = 0; }
          else { ev.kind = 'noteon'; ev.pitch = d1; ev.velocity = d2; }
          break;
        case 0xa0: ev.kind = 'polypressure'; ev.pitch = d1; ev.value = d2; break;
        case 0xb0: ev.kind = 'control'; ev.controller = d1; ev.value = d2; break;
        case 0xc0: ev.kind = 'program'; ev.program = d1; break;
        case 0xd0: ev.kind = 'channelpressure'; ev.value = d1; break;
        case 0xe0: ev.kind = 'pitchbend'; ev.value = d1 | (d2 << 7); break;
        default: ev.kind = 'unknown'; break;
      }
      events.push(ev);
    }
    return events;
  }
  // 解析 SMF 並回傳原始事件（進階用途／除錯）
  function parseMIDI(bytes) {
    var arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    var reader = new ByteReader(arr);
    var header = parseMidiHeader(reader);
    var tracks = [];
    var guard = 0;
    while (!reader.eof() && guard++ < 10000) {
      if (reader.remaining() < 8) break;
      var chunkType = reader.ascii(4);
      var chunkLen = reader.u32be();
      var chunkStart = reader.pos;
      if (chunkType === 'MTrk') {
        var sub = new ByteReader(arr, chunkStart, chunkLen);
        tracks.push(parseMidiTrackChunk(sub, tracks.length));
      }
      // 未知 chunk 直接跳過（規格允許）
      reader.pos = Math.min(arr.length, chunkStart + chunkLen);
    }
    return { header: header, tracks: tracks };
  }
  function metaText(data) { return utf8Decode(data).replace(/\0+$/, ''); }
  // importMIDI(bytes, opts) -> project
  // opts: {name, splitGapBeats（大於此間隔就切新片段，預設不切）, quantizeBeats}
  function importMIDI(bytes, opts) {
    opts = opts || {};
    var parsed = parseMIDI(bytes);
    var ppq = parsed.header.ppq;
    var tempoMap = [];
    var timeSig = [4, 4];
    var key = null;
    var markers = [];
    var projectName = str(opts.name, '');
    var groups = {}; // key: trackIndex:channel
    var groupOrder = [];
    function groupFor(trackIndex, channel) {
      var key2 = trackIndex + ':' + channel;
      if (!groups[key2]) {
        groups[key2] = {
          trackIndex: trackIndex, channel: channel, name: '', instrumentName: '',
          program: 0, volume: 0.8, pan: 0, notes: [], open: {},
          automation: { volume: [], pan: [], pitchBend: [], modulation: [], sustain: [] },
          sawVolume: false, sawPan: false
        };
        groupOrder.push(groups[key2]);
      }
      return groups[key2];
    }
    var trackNames = {};
    parsed.tracks.forEach(function (events, ti) {
      events.forEach(function (ev) {
        var beat = ev.tick / ppq;
        if (ev.kind === 'meta') {
          var d = ev.data;
          switch (ev.metaType) {
            case 0x51: // tempo
              if (d.length >= 3) {
                var mpqn = (d[0] << 16) | (d[1] << 8) | d[2];
                if (mpqn > 0) tempoMap.push({ beat: beat, bpm: round(60000000 / mpqn, 3) });
              }
              break;
            case 0x58: // 拍號
              if (d.length >= 2) timeSig = [d[0] || 4, Math.pow(2, d[1])];
              break;
            case 0x59: // 調號
              if (d.length >= 2) {
                var fifths = d[0] > 127 ? d[0] - 256 : d[0];
                var majorTonic = ((fifths * 7) % 12 + 12) % 12;
                var minor = d[1] === 1;
                key = { tonic: minor ? (majorTonic + 9) % 12 : majorTonic,
                  mode: minor ? 'minor' : 'major', fifths: fifths };
              }
              break;
            case 0x03:
              if (ti === 0 && parsed.header.format === 1 && !projectName) projectName = metaText(d);
              trackNames[ti] = metaText(d);
              break;
            case 0x04:
              trackNames[ti + ':inst'] = metaText(d);
              break;
            case 0x06:
              markers.push({ beat: beat, name: metaText(d) });
              break;
            default: break;
          }
          return;
        }
        if (ev.kind === 'sysex' || ev.channel === undefined) return;
        var g = groupFor(ti, ev.channel);
        switch (ev.kind) {
          case 'program':
            g.program = ev.program;
            break;
          case 'control':
            if (ev.controller === 7) {
              if (!g.sawVolume) { g.volume = ev.value / 127; g.sawVolume = true; }
              g.automation.volume.push({ beat: beat, value: round(ev.value / 127, 4) });
            } else if (ev.controller === 10) {
              if (!g.sawPan) { g.pan = ev.value / 63.5 - 1; g.sawPan = true; }
              g.automation.pan.push({ beat: beat, value: round(ev.value / 63.5 - 1, 4) });
            } else if (ev.controller === 1) {
              g.automation.modulation.push({ beat: beat, value: round(ev.value / 127, 4) });
            } else if (ev.controller === 64) {
              g.automation.sustain.push({ beat: beat, value: ev.value >= 64 ? 1 : 0 });
            } else if (ev.controller === 121) {
              g.automation.pitchBend.push({ beat: beat, value: 0 });
            }
            break;
          case 'pitchbend':
            g.automation.pitchBend.push({ beat: beat, value: round((ev.value - 8192) / 8191, 4) });
            break;
          case 'noteon': {
            var openKey = ev.pitch;
            if (!g.open[openKey]) g.open[openKey] = [];
            g.open[openKey].push({ startBeat: beat, velocity: ev.velocity / 127 });
            break;
          }
          case 'noteoff': {
            var stack = g.open[ev.pitch];
            if (stack && stack.length) {
              var started = stack.shift(); // FIFO 配對同音高重疊音符
              g.notes.push({
                pitch: ev.pitch,
                startBeat: started.startBeat,
                lengthBeats: Math.max(0.01, beat - started.startBeat),
                velocity: started.velocity
              });
            }
            break;
          }
          default: break;
        }
      });
    });
    // 未關閉的音符：以最後事件時間收尾
    var maxBeat = 0;
    parsed.tracks.forEach(function (events) {
      events.forEach(function (ev) { maxBeat = Math.max(maxBeat, ev.tick / ppq); });
    });
    groupOrder.forEach(function (g) {
      for (var pitchKey in g.open) {
        g.open[pitchKey].forEach(function (started) {
          g.notes.push({
            pitch: parseInt(pitchKey, 10),
            startBeat: started.startBeat,
            lengthBeats: Math.max(0.05, maxBeat - started.startBeat),
            velocity: started.velocity
          });
        });
      }
      g.notes.sort(function (a, b) { return a.startBeat - b.startBeat || a.pitch - b.pitch; });
    });
    if (!tempoMap.length) tempoMap = [{ beat: 0, bpm: 120 }];
    tempoMap.sort(function (a, b) { return a.beat - b.beat; });
    // 移除重複且 bpm 相同的連續 tempo 點
    tempoMap = tempoMap.filter(function (e, i) {
      return i === 0 || Math.abs(e.bpm - tempoMap[i - 1].bpm) > 0.001 || e.beat === 0;
    });
    var project = {
      app: 'kavalan-daw', version: 1,
      name: projectName || '匯入的 MIDI',
      bpm: tempoMap[0].bpm,
      tempoMap: tempoMap,
      timeSig: timeSig,
      tracks: [], buses: [],
      master: { volume: 0.9, pan: 0, effects: [] }
    };
    if (key) project.key = key;
    if (markers.length) project.markers = markers;
    var quantize = num(opts.quantizeBeats, 0);
    function q(v) { return quantize > 0 ? Math.round(v / quantize) * quantize : round(v, 6); }
    groupOrder.forEach(function (g, gi) {
      if (!g.notes.length && !opts.keepEmptyTracks) return;
      var drum = g.channel === 9;
      var name = trackNames[g.trackIndex] || '';
      // format 1 的第 0 軌是指揮軌；若它同時有音符，名稱可能是曲名
      if (g.trackIndex === 0 && parsed.header.format === 1 && name === projectName && groupOrder.length > 1) {
        name = '';
      }
      if (!name) name = drum ? '鼓組' : (GM_PROGRAM_NAMES[g.program] || ('軌道 ' + (gi + 1)));
      var automation = {};
      Object.keys(g.automation).forEach(function (param) {
        var pts = g.automation[param];
        // 只有初始值一點時不算自動化（已存入 volume/pan）
        if (pts.length > 1) automation[param] = pts;
        else if (pts.length === 1 && param !== 'volume' && param !== 'pan' && pts[0].value !== 0) {
          automation[param] = pts;
        }
      });
      var track = {
        id: 'track-' + (project.tracks.length + 1),
        name: name,
        type: drum ? 'drum' : 'midi',
        instrument: {
          kind: drum ? 'drums' : kindForGmProgram(g.program),
          preset: drum ? undefined : g.program,
          params: {}
        },
        clips: [],
        volume: round(clamp01(g.volume), 4),
        pan: round(clamp(g.pan, -1, 1), 4),
        mute: false, solo: false, effects: [], automation: automation
      };
      // 切片段：預設單一片段保留絕對時間；splitGapBeats 可依大間隔切分
      var splitGap = isNum(opts.splitGapBeats) ? opts.splitGapBeats : Infinity;
      var current = null;
      var currentEnd = -Infinity;
      g.notes.forEach(function (n) {
        if (!current || n.startBeat - currentEnd > splitGap) {
          current = {
            id: track.id + '-clip-' + (track.clips.length + 1),
            startBeat: splitGap === Infinity ? 0 : q(n.startBeat),
            lengthBeats: 0, loopCount: 1, muted: false, notes: []
          };
          track.clips.push(current);
          currentEnd = -Infinity;
        }
        var relStart = q(n.startBeat - current.startBeat);
        var len = Math.max(0.01, q(n.lengthBeats));
        current.notes.push({
          pitch: n.pitch, start: relStart, length: len,
          velocity: round(clamp01(n.velocity), 4)
        });
        current.lengthBeats = Math.max(current.lengthBeats, relStart + len);
        currentEnd = Math.max(currentEnd, n.startBeat + n.lengthBeats);
      });
      if (!track.clips.length) {
        track.clips.push({ id: track.id + '-clip-1', startBeat: 0, lengthBeats: 4,
          loopCount: 1, muted: false, notes: [] });
      }
      project.tracks.push(track);
    });
    return project;
  }

  // ================================================================ WAV 寫出
  // encodeWAV({left, right, sampleRate, bitDepth, format, mono, dither, metadata, loop})
  // bitDepth: 8/16/24/32（PCM 整數）或 format:'float' + bitDepth 32/64
  function encodeWAV(input) {
    input = input || {};
    var left = input.left || input.samples || input.data;
    if (!left || !left.length) throw new Error('encodeWAV 需要 left 聲道資料');
    var mono = !!input.mono || !input.right;
    var right = mono ? null : input.right;
    var sampleRate = Math.round(clamp(num(input.sampleRate, 44100) || 44100, 8000, 384000));
    var isFloat = input.format === 'float' || input.float === true;
    var bitDepth = Math.round(num(input.bitDepth, isFloat ? 32 : 16));
    if (isFloat) { if (bitDepth !== 32 && bitDepth !== 64) bitDepth = 32; }
    else if ([8, 16, 24, 32].indexOf(bitDepth) < 0) bitDepth = 16;
    var channels = mono ? 1 : 2;
    var frames = mono ? left.length : Math.min(left.length, right.length);
    var bytesPerSample = bitDepth / 8;
    var blockAlign = channels * bytesPerSample;
    var dataBytes = frames * blockAlign;
    var dither = input.dither !== false && !isFloat && bitDepth <= 24;
    var rng = makeRng(1234567 + frames);
    var writer = new ByteWriter();
    // 先寫 data chunk 內容到暫存，方便計算 RIFF 大小（含 LIST/smpl）
    var data = new ByteWriter();
    function writeSample(v) {
      v = clamp(num(v), -1, 1);
      if (isFloat) {
        if (bitDepth === 32) data.f32le(v); else data.f64le(v);
        return;
      }
      var scale = Math.pow(2, bitDepth - 1);
      var q = v * (scale - 1);
      if (dither) q += (rng() - rng()); // TPDF 抖動，±1 LSB
      var iv = Math.round(clamp(q, -scale, scale - 1));
      if (bitDepth === 8) data.u8(iv + 128); // 8-bit 為無號
      else if (bitDepth === 16) data.i16le(iv);
      else if (bitDepth === 24) {
        var u = iv & 0xffffff;
        data.u8(u & 0xff).u8((u >> 8) & 0xff).u8((u >> 16) & 0xff);
      } else data.i32le(iv);
    }
    for (var i = 0; i < frames; i++) {
      writeSample(left[i]);
      if (!mono) writeSample(right[i]);
    }
    var extraChunks = [];
    if (input.metadata && typeof input.metadata === 'object') {
      var infoMap = { title: 'INAM', artist: 'IART', album: 'IPRD', comment: 'ICMT',
        genre: 'IGNR', year: 'ICRD', software: 'ISFT', copyright: 'ICOP' };
      var info = new ByteWriter();
      info.ascii('INFO');
      var anyInfo = false;
      Object.keys(infoMap).forEach(function (field) {
        var value = input.metadata[field];
        if (value === undefined || value === null || value === '') return;
        var encoded = utf8Encode(String(value));
        info.ascii(infoMap[field]).u32le(encoded.length + 1).bytesArr(encoded).u8(0);
        if ((encoded.length + 1) % 2) info.u8(0); // chunk 對齊偶數
        anyInfo = true;
      });
      if (anyInfo) {
        var list = new ByteWriter();
        list.ascii('LIST').u32le(info.length()).bytesArr(info.toUint8Array());
        extraChunks.push(list.toUint8Array());
      }
    }
    if (input.loop && isNum(input.loop.start) && isNum(input.loop.end)) {
      var smpl = new ByteWriter();
      smpl.ascii('smpl').u32le(60);
      smpl.u32le(0).u32le(0); // manufacturer, product
      smpl.u32le(Math.round(1e9 / sampleRate)); // sample period (ns)
      smpl.u32le(Math.round(clamp(num(input.loop.rootPitch, 60), 0, 127)));
      smpl.u32le(0).u32le(0).u32le(0).u32le(1).u32le(0); // pitch fraction..num loops, sampler data
      smpl.u32le(0).u32le(0); // cue point id, type（forward loop）
      smpl.u32le(Math.max(0, Math.round(input.loop.start)));
      smpl.u32le(Math.max(0, Math.round(input.loop.end)));
      smpl.u32le(0).u32le(0); // fraction, play count（0 = 無限）
      extraChunks.push(smpl.toUint8Array());
    }
    var fmtBytes = 16;
    var riffSize = 4 + (8 + fmtBytes) + (8 + dataBytes + (dataBytes % 2));
    extraChunks.forEach(function (c) { riffSize += c.length; });
    writer.ascii('RIFF').u32le(riffSize).ascii('WAVE');
    writer.ascii('fmt ').u32le(fmtBytes)
      .u16le(isFloat ? 3 : 1)
      .u16le(channels)
      .u32le(sampleRate)
      .u32le(sampleRate * blockAlign) // byte rate
      .u16le(blockAlign)
      .u16le(bitDepth);
    extraChunks.forEach(function (c) { writer.bytesArr(c); });
    writer.ascii('data').u32le(dataBytes).bytesArr(data.toUint8Array());
    if (dataBytes % 2) writer.u8(0);
    return writer.toUint8Array();
  }

  // ================================================================ WAV 讀入
  // decodeWAV(bytes) -> {left, right, channels, sampleRate, bitDepth, format,
  //                      frames, durationSeconds, metadata, loop}
  function decodeWAV(bytes) {
    var arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (arr.length < 44) throw new Error('WAV 檔太小（少於 44 位元組）');
    var reader = new ByteReader(arr);
    var riffId = reader.ascii(4);
    var bigEndian = false;
    if (riffId === 'RIFX') bigEndian = true;
    else if (riffId !== 'RIFF') throw new Error('不是 WAV 檔：缺少 RIFF 標頭（實際為「' + riffId + '」）');
    function u16() { return bigEndian ? reader.u16be() : reader.u16le(); }
    function u32() { return bigEndian ? reader.u32be() : reader.u32le(); }
    reader.skip(4); // RIFF size
    var waveId = reader.ascii(4);
    if (waveId !== 'WAVE') throw new Error('不是 WAV 檔：缺少 WAVE 標識');
    var fmt = null, dataRange = null, metadata = {}, loop = null, cuePoints = [];
    while (reader.remaining() >= 8) {
      var chunkId = reader.ascii(4);
      var chunkSize = u32();
      var chunkStart = reader.pos;
      var chunkEnd = Math.min(arr.length, chunkStart + chunkSize);
      if (chunkId === 'fmt ') {
        var audioFormat = u16();
        var channels = u16();
        var sampleRate = u32();
        reader.skip(4); // byte rate
        var blockAlign = u16();
        var bitDepth = u16();
        var validBits = bitDepth;
        if (audioFormat === 0xfffe && chunkSize >= 40) { // WAVE_FORMAT_EXTENSIBLE
          reader.skip(2); // cbSize
          validBits = u16();
          reader.skip(4); // channel mask
          audioFormat = u16(); // SubFormat GUID 前兩位元組
        }
        fmt = { audioFormat: audioFormat, channels: channels, sampleRate: sampleRate,
          blockAlign: blockAlign, bitDepth: bitDepth, validBits: validBits || bitDepth };
      } else if (chunkId === 'data') {
        dataRange = { start: chunkStart, size: Math.min(chunkSize, arr.length - chunkStart) };
      } else if (chunkId === 'LIST' && chunkSize >= 4) {
        var listType = reader.ascii(4);
        if (listType === 'INFO') {
          var infoNames = { INAM: 'title', IART: 'artist', IPRD: 'album', ICMT: 'comment',
            IGNR: 'genre', ICRD: 'year', ISFT: 'software', ICOP: 'copyright' };
          while (reader.pos + 8 <= chunkEnd) {
            var subId = reader.ascii(4);
            var subSize = u32();
            var subData = reader.take(Math.min(subSize, chunkEnd - reader.pos));
            if (infoNames[subId]) metadata[infoNames[subId]] = utf8Decode(subData).replace(/\0.*$/, '');
            if (subSize % 2) reader.skip(1);
          }
        }
      } else if (chunkId === 'smpl' && chunkSize >= 36) {
        reader.skip(12);
        var rootPitch = u32();
        reader.skip(16);
        var numLoops = u32();
        reader.skip(4);
        if (numLoops > 0 && reader.pos + 24 <= chunkEnd) {
          reader.skip(8);
          var loopStart = u32();
          var loopEnd = u32();
          loop = { start: loopStart, end: loopEnd, rootPitch: rootPitch };
        } else {
          loop = { rootPitch: rootPitch };
        }
      } else if (chunkId === 'cue ' && chunkSize >= 4) {
        var cueCount = u32();
        for (var ci = 0; ci < cueCount && reader.pos + 24 <= chunkEnd; ci++) {
          var cueId = u32();
          reader.skip(16);
          var cueOffset = u32();
          cuePoints.push({ id: cueId, sampleOffset: cueOffset });
        }
      }
      reader.pos = chunkEnd + (chunkSize % 2);
    }
    if (!fmt) throw new Error('WAV 缺少 fmt chunk');
    if (!dataRange) throw new Error('WAV 缺少 data chunk');
    if (fmt.audioFormat !== 1 && fmt.audioFormat !== 3) {
      throw new Error('不支援的 WAV 編碼格式：' + fmt.audioFormat + '（僅支援 PCM 與 IEEE float）');
    }
    var channelsCount = Math.max(1, fmt.channels);
    var bytesPerSample = Math.ceil(fmt.bitDepth / 8);
    var blockAlign = fmt.blockAlign || channelsCount * bytesPerSample;
    var frames = Math.floor(dataRange.size / blockAlign);
    var channelData = [];
    for (var c = 0; c < channelsCount; c++) channelData.push(new Float32Array(frames));
    var view = new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
    var isFloat = fmt.audioFormat === 3;
    for (var f = 0; f < frames; f++) {
      for (var ch = 0; ch < channelsCount; ch++) {
        var offset = dataRange.start + f * blockAlign + ch * bytesPerSample;
        var value;
        if (isFloat) {
          value = fmt.bitDepth === 64
            ? view.getFloat64(offset, !bigEndian)
            : view.getFloat32(offset, !bigEndian);
        } else if (fmt.bitDepth === 8) {
          value = (arr[offset] - 128) / 128;
        } else if (fmt.bitDepth === 16) {
          value = view.getInt16(offset, !bigEndian) / 32768;
        } else if (fmt.bitDepth === 24) {
          var v24 = bigEndian
            ? (arr[offset] << 16) | (arr[offset + 1] << 8) | arr[offset + 2]
            : arr[offset] | (arr[offset + 1] << 8) | (arr[offset + 2] << 16);
          if (v24 & 0x800000) v24 -= 0x1000000;
          value = v24 / 8388608;
        } else if (fmt.bitDepth === 32) {
          value = view.getInt32(offset, !bigEndian) / 2147483648;
        } else {
          throw new Error('不支援的 WAV 位元深度：' + fmt.bitDepth);
        }
        channelData[ch][f] = clamp(value, -1.5, 1.5);
      }
    }
    return {
      left: channelData[0],
      right: channelsCount > 1 ? channelData[1] : channelData[0],
      channels: channelData,
      channelCount: channelsCount,
      sampleRate: fmt.sampleRate,
      bitDepth: fmt.bitDepth,
      format: isFloat ? 'float' : 'pcm',
      frames: frames,
      durationSeconds: frames / fmt.sampleRate,
      metadata: metadata,
      loop: loop,
      cuePoints: cuePoints
    };
  }
  // 將 WAV 解碼結果整理成取樣器可用的樣本物件
  function wavToSample(bytes, opts) {
    opts = opts || {};
    var decoded = decodeWAV(bytes);
    var sample = {
      name: str(opts.name, decoded.metadata.title || '匯入樣本'),
      sampleRate: decoded.sampleRate,
      left: decoded.left,
      right: decoded.right,
      rootPitch: opts.rootPitch !== undefined ? opts.rootPitch
        : (decoded.loop && decoded.loop.rootPitch !== undefined ? decoded.loop.rootPitch : 60),
      loopStart: decoded.loop ? decoded.loop.start : undefined,
      loopEnd: decoded.loop ? decoded.loop.end : undefined,
      durationSeconds: decoded.durationSeconds,
      metadata: decoded.metadata
    };
    if (opts.trimSilence) {
      var trimmed = trimSilence(sample.left, sample.right, opts.threshold);
      sample.left = trimmed.left;
      sample.right = trimmed.right;
      sample.durationSeconds = sample.left.length / sample.sampleRate;
    }
    if (opts.normalize) {
      var norm = normalizeBuffer(sample.left, sample.right, opts.targetDb);
      sample.left = norm.left;
      sample.right = norm.right;
    }
    return sample;
  }

  // ------------------------------------------------------------ Base64 與檔案
  var B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var B64_LOOKUP = (function () {
    var table = {};
    for (var i = 0; i < B64_CHARS.length; i++) table[B64_CHARS[i]] = i;
    return table;
  })();
  function bytesToBase64(bytes) {
    var arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      try { return Buffer.from(arr).toString('base64'); } catch (e) { /* 後備 */ }
    }
    var out = '';
    var chunk = 0x8000;
    for (var start = 0; start < arr.length; start += chunk) {
      var end = Math.min(arr.length, start + chunk);
      var part = '';
      for (var i = start; i < end; i += 3) {
        var a = arr[i];
        var hasB = i + 1 < arr.length, hasC = i + 2 < arr.length;
        var b = hasB ? arr[i + 1] : 0;
        var c = hasC ? arr[i + 2] : 0;
        part += B64_CHARS[a >> 2];
        part += B64_CHARS[((a & 3) << 4) | (b >> 4)];
        part += hasB ? B64_CHARS[((b & 15) << 2) | (c >> 6)] : '=';
        part += hasC ? B64_CHARS[c & 63] : '=';
      }
      out += part;
    }
    return out;
  }
  function base64ToBytes(text) {
    var clean = String(text || '').replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      try { return new Uint8Array(Buffer.from(clean, 'base64')); } catch (e) { /* 後備 */ }
    }
    var out = [];
    var buffer = 0, bits = 0;
    for (var i = 0; i < clean.length; i++) {
      var ch = clean[i];
      if (ch === '=') break;
      var value = B64_LOOKUP[ch];
      if (value === undefined) continue;
      buffer = (buffer << 6) | value;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out.push((buffer >> bits) & 0xff);
      }
    }
    return new Uint8Array(out);
  }
  function textToBase64(text) { return bytesToBase64(utf8Encode(text)); }
  function base64ToText(b64) { return utf8Decode(base64ToBytes(b64)); }
  function bytesToDataURL(bytes, mime) {
    return 'data:' + (mime || 'application/octet-stream') + ';base64,' + bytesToBase64(bytes);
  }
  var MIME_BY_EXT = {
    mid: 'audio/midi', midi: 'audio/midi', wav: 'audio/wav', wave: 'audio/wav',
    json: 'application/json', txt: 'text/plain;charset=utf-8',
    abc: 'text/vnd.abc', musicxml: 'application/vnd.recordare.musicxml+xml',
    xml: 'application/xml', mp3: 'audio/mpeg'
  };
  function mimeForFileName(fileName) {
    var m = /\.([a-z0-9]+)$/i.exec(String(fileName || ''));
    return (m && MIME_BY_EXT[m[1].toLowerCase()]) || 'application/octet-stream';
  }
  // 瀏覽器下載（headless 環境回傳 false，不丟錯）
  function downloadBytes(bytes, fileName, mime) {
    if (typeof document === 'undefined' || typeof Blob === 'undefined' ||
        typeof URL === 'undefined' || !URL.createObjectURL) {
      return false;
    }
    var arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    var blob = new Blob([arr], { type: mime || mimeForFileName(fileName) });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = sanitizeFileName(fileName, 'kavalan-daw-export');
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    if (typeof setTimeout !== 'undefined') {
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    }
    return true;
  }
  function downloadText(text, fileName, mime) {
    return downloadBytes(utf8Encode(text), fileName, mime || mimeForFileName(fileName));
  }
  // 寫入 WhiskyBoss OS 虛擬檔案系統（KOS.fs 介面可能有數種命名，逐一嘗試）
  function saveToVFS(path, bytes) {
    var fs = KOS.fs;
    if (!fs) throw new Error('KOS.fs 不存在，無法寫入虛擬檔案系統');
    var arr = bytes instanceof Uint8Array ? bytes : utf8Encode(String(bytes));
    var attempts = [
      ['writeFile', function () { return fs.writeFile(path, arr); }],
      ['write', function () { return fs.write(path, arr); }],
      ['createFile', function () { return fs.createFile(path, arr); }],
      ['put', function () { return fs.put(path, arr); }],
      ['saveFile', function () { return fs.saveFile(path, arr); }]
    ];
    var lastError = null;
    for (var i = 0; i < attempts.length; i++) {
      if (typeof fs[attempts[i][0]] === 'function') {
        try {
          var result = attempts[i][1]();
          return result === undefined ? true : result;
        } catch (e) { lastError = e; }
      }
    }
    // 最後手段：以 base64 文字存入 KOS.storage
    if (KOS.storage && typeof KOS.storage.set === 'function') {
      KOS.storage.set('daw-export:' + path, bytesToBase64(arr));
      return true;
    }
    throw lastError || new Error('KOS.fs 沒有可用的寫入方法（writeFile/write/createFile）');
  }
  function readFromVFS(path) {
    var fs = KOS.fs;
    if (fs) {
      var names = ['readFile', 'read', 'getFile', 'loadFile'];
      for (var i = 0; i < names.length; i++) {
        if (typeof fs[names[i]] === 'function') {
          var result = fs[names[i]](path);
          if (result instanceof Uint8Array) return result;
          if (typeof result === 'string') return utf8Encode(result);
          if (result && result.data) return result.data;
          if (result) return result;
        }
      }
    }
    if (KOS.storage && typeof KOS.storage.get === 'function') {
      var stored = KOS.storage.get('daw-export:' + path);
      if (stored) return base64ToBytes(stored);
    }
    throw new Error('找不到檔案：' + path);
  }

  // ============================================================ DSP 基礎元件
  // RBJ Audio EQ Cookbook 雙二階濾波器係數
  function biquadCoefficients(type, freq, q, gainDb, sampleRate) {
    freq = clamp(num(freq, 1000), 10, sampleRate * 0.49);
    q = clamp(num(q, 0.7071) || 0.7071, 0.1, 24);
    var w0 = 2 * Math.PI * freq / sampleRate;
    var cosW = Math.cos(w0), sinW = Math.sin(w0);
    var alpha = sinW / (2 * q);
    var A = Math.pow(10, num(gainDb) / 40);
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
      case 'bandpass':
        b0 = alpha; b1 = 0; b2 = -alpha;
        a0 = 1 + alpha; a1 = -2 * cosW; a2 = 1 - alpha;
        break;
      case 'notch':
        b0 = 1; b1 = -2 * cosW; b2 = 1;
        a0 = 1 + alpha; a1 = -2 * cosW; a2 = 1 - alpha;
        break;
      case 'peaking':
        b0 = 1 + alpha * A; b1 = -2 * cosW; b2 = 1 - alpha * A;
        a0 = 1 + alpha / A; a1 = -2 * cosW; a2 = 1 - alpha / A;
        break;
      case 'lowshelf': {
        var sqrtA = Math.sqrt(A);
        b0 = A * ((A + 1) - (A - 1) * cosW + 2 * sqrtA * alpha);
        b1 = 2 * A * ((A - 1) - (A + 1) * cosW);
        b2 = A * ((A + 1) - (A - 1) * cosW - 2 * sqrtA * alpha);
        a0 = (A + 1) + (A - 1) * cosW + 2 * sqrtA * alpha;
        a1 = -2 * ((A - 1) + (A + 1) * cosW);
        a2 = (A + 1) + (A - 1) * cosW - 2 * sqrtA * alpha;
        break;
      }
      case 'highshelf': {
        var sqrtA2 = Math.sqrt(A);
        b0 = A * ((A + 1) + (A - 1) * cosW + 2 * sqrtA2 * alpha);
        b1 = -2 * A * ((A - 1) + (A + 1) * cosW);
        b2 = A * ((A + 1) + (A - 1) * cosW - 2 * sqrtA2 * alpha);
        a0 = (A + 1) - (A - 1) * cosW + 2 * sqrtA2 * alpha;
        a1 = 2 * ((A - 1) - (A + 1) * cosW);
        a2 = (A + 1) - (A - 1) * cosW - 2 * sqrtA2 * alpha;
        break;
      }
      case 'allpass':
        b0 = 1 - alpha; b1 = -2 * cosW; b2 = 1 + alpha;
        a0 = 1 + alpha; a1 = -2 * cosW; a2 = 1 - alpha;
        break;
      default:
        b0 = 1; b1 = 0; b2 = 0; a0 = 1; a1 = 0; a2 = 0;
        break;
    }
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
  }
  function makeBiquadState(coeffs) {
    return { c: coeffs, x1: 0, x2: 0, y1: 0, y2: 0 };
  }
  function biquadProcess(state, x) {
    var c = state.c;
    var y = c.b0 * x + c.b1 * state.x1 + c.b2 * state.x2 -
      c.a1 * state.y1 - c.a2 * state.y2;
    state.x2 = state.x1; state.x1 = x;
    state.y2 = state.y1; state.y1 = y;
    if (!isFinite(y)) { state.x1 = state.x2 = state.y1 = state.y2 = 0; return 0; }
    return y;
  }
  function applyBiquadStereo(left, right, coeffs) {
    var sl = makeBiquadState(coeffs);
    var sr = makeBiquadState(coeffs);
    for (var i = 0; i < left.length; i++) {
      left[i] = biquadProcess(sl, left[i]);
      right[i] = biquadProcess(sr, right[i]);
    }
  }
  function onePoleCoefficient(freq, sampleRate) {
    return 1 - Math.exp(-2 * Math.PI * clamp(freq, 5, sampleRate * 0.49) / sampleRate);
  }
  function softClipSample(x, threshold) {
    threshold = clamp(num(threshold, 0.85), 0.1, 0.999);
    var ax = Math.abs(x);
    if (ax <= threshold) return x;
    var over = (ax - threshold) / (1 - threshold);
    var shaped = threshold + (1 - threshold) * Math.tanh(over);
    return x < 0 ? -shaped : shaped;
  }
  function panGains(pan, law) {
    pan = clamp(num(pan), -1, 1);
    if (law === 'linear') {
      return { left: pan <= 0 ? 1 : 1 - pan, right: pan >= 0 ? 1 : 1 + pan };
    }
    // 等功率（equal-power）聲像律：中央 -3dB
    var angle = (pan + 1) * Math.PI / 4;
    return { left: Math.cos(angle), right: Math.sin(angle) };
  }

  // ------------------------------------------------- 後備合成器（無兄弟模組時）
  // 每種樂器的預設：波形、ADSR、濾波、泛音／FM 參數。
  // instrument.params 可覆寫任何欄位（attack/decay/sustain/release/cutoff/...）。
  var SYNTH_PRESETS = {
    piano: { wave: 'additive', attack: 0.003, decay: 1.4, sustain: 0.18, release: 0.35,
      cutoff: 6500, resonance: 0.5, harmonics: [1, 0.55, 0.32, 0.18, 0.1, 0.05, 0.025], gain: 0.75 },
    epiano: { wave: 'fm', attack: 0.004, decay: 1.1, sustain: 0.25, release: 0.4,
      cutoff: 5200, resonance: 0.5, fmRatio: 1, fmIndex: 2.6, gain: 0.7 },
    harpsichord: { wave: 'additive', attack: 0.002, decay: 0.9, sustain: 0.08, release: 0.12,
      cutoff: 7500, resonance: 0.6, harmonics: [1, 0.7, 0.45, 0.3, 0.18, 0.1], gain: 0.6 },
    organ: { wave: 'additive', attack: 0.015, decay: 0.08, sustain: 0.92, release: 0.08,
      cutoff: 5200, resonance: 0.4, harmonics: [1, 0.6, 0.35, 0.2, 0.12, 0.06, 0.03, 0.015], gain: 0.62 },
    strings: { wave: 'sawtooth', attack: 0.14, decay: 0.25, sustain: 0.82, release: 0.3,
      cutoff: 3400, resonance: 0.7, vibratoRate: 5.2, vibratoDepth: 0.12, gain: 0.5, detuneCents: 6 },
    pad: { wave: 'sawtooth', attack: 0.45, decay: 0.6, sustain: 0.75, release: 0.9,
      cutoff: 2200, resonance: 0.8, vibratoRate: 0.4, vibratoDepth: 0.08, gain: 0.42, detuneCents: 11 },
    choir: { wave: 'sawtooth', attack: 0.28, decay: 0.4, sustain: 0.8, release: 0.6,
      cutoff: 2600, resonance: 1.6, vibratoRate: 4.6, vibratoDepth: 0.14, gain: 0.48, detuneCents: 8 },
    lead: { wave: 'sawtooth', attack: 0.01, decay: 0.12, sustain: 0.8, release: 0.16,
      cutoff: 5200, resonance: 1.1, vibratoRate: 5.6, vibratoDepth: 0.1, gain: 0.55 },
    synth: { wave: 'sawtooth', attack: 0.008, decay: 0.18, sustain: 0.65, release: 0.22,
      cutoff: 4600, resonance: 1.3, gain: 0.58 },
    bass: { wave: 'square', attack: 0.005, decay: 0.22, sustain: 0.72, release: 0.12,
      cutoff: 1100, resonance: 1.4, gain: 0.8, subOsc: 0.55 },
    guitar: { wave: 'karplus', attack: 0.002, decay: 1.6, sustain: 0.05, release: 0.25,
      cutoff: 6000, resonance: 0.5, gain: 0.85 },
    pluck: { wave: 'karplus', attack: 0.002, decay: 1.1, sustain: 0.04, release: 0.2,
      cutoff: 5600, resonance: 0.5, gain: 0.8 },
    harp: { wave: 'karplus', attack: 0.003, decay: 2.2, sustain: 0.04, release: 0.5,
      cutoff: 6400, resonance: 0.4, gain: 0.72 },
    bell: { wave: 'fm', attack: 0.002, decay: 2.4, sustain: 0.02, release: 0.8,
      cutoff: 9000, resonance: 0.4, fmRatio: 3.01, fmIndex: 4.2, gain: 0.6 },
    marimba: { wave: 'fm', attack: 0.003, decay: 0.55, sustain: 0.02, release: 0.18,
      cutoff: 4200, resonance: 0.5, fmRatio: 3.9, fmIndex: 1.6, gain: 0.78 },
    vibraphone: { wave: 'fm', attack: 0.004, decay: 1.8, sustain: 0.1, release: 0.6,
      cutoff: 5200, resonance: 0.4, fmRatio: 4, fmIndex: 1.1, gain: 0.66,
      vibratoRate: 4.2, vibratoDepth: 0.05 },
    celesta: { wave: 'fm', attack: 0.003, decay: 1.3, sustain: 0.03, release: 0.45,
      cutoff: 7600, resonance: 0.4, fmRatio: 4.2, fmIndex: 1.4, gain: 0.62 },
    brass: { wave: 'sawtooth', attack: 0.06, decay: 0.18, sustain: 0.85, release: 0.14,
      cutoff: 3000, resonance: 0.9, vibratoRate: 4.8, vibratoDepth: 0.06, gain: 0.58 },
    trumpet: { wave: 'sawtooth', attack: 0.035, decay: 0.12, sustain: 0.88, release: 0.1,
      cutoff: 4200, resonance: 0.8, vibratoRate: 5, vibratoDepth: 0.07, gain: 0.55 },
    flute: { wave: 'sine', attack: 0.045, decay: 0.1, sustain: 0.88, release: 0.12,
      cutoff: 6000, resonance: 0.4, vibratoRate: 5.4, vibratoDepth: 0.09, gain: 0.62, breath: 0.05 },
    clarinet: { wave: 'square', attack: 0.03, decay: 0.1, sustain: 0.85, release: 0.1,
      cutoff: 2400, resonance: 0.6, vibratoRate: 4.4, vibratoDepth: 0.04, gain: 0.55 },
    sax: { wave: 'sawtooth', attack: 0.04, decay: 0.14, sustain: 0.84, release: 0.12,
      cutoff: 3400, resonance: 1.0, vibratoRate: 4.9, vibratoDepth: 0.11, gain: 0.56 },
    violin: { wave: 'sawtooth', attack: 0.07, decay: 0.16, sustain: 0.86, release: 0.18,
      cutoff: 4600, resonance: 0.7, vibratoRate: 5.8, vibratoDepth: 0.16, gain: 0.5 },
    cello: { wave: 'sawtooth', attack: 0.09, decay: 0.2, sustain: 0.85, release: 0.22,
      cutoff: 2800, resonance: 0.7, vibratoRate: 5.2, vibratoDepth: 0.13, gain: 0.58 },
    fx: { wave: 'fm', attack: 0.2, decay: 0.8, sustain: 0.4, release: 1.0,
      cutoff: 3800, resonance: 2.2, fmRatio: 1.41, fmIndex: 5.5, gain: 0.45 }
  };
  function synthPresetFor(instrument) {
    var kind = normalizeKind(instrument && instrument.kind);
    var base = SYNTH_PRESETS[kind];
    if (!base) {
      // 依 GM 音色家族挑近似預設
      var program = gmProgramForKind(kind, instrument && instrument.preset);
      var family = kindForGmProgram(program);
      base = SYNTH_PRESETS[family] || SYNTH_PRESETS.synth;
    }
    var preset = {};
    for (var k in base) preset[k] = base[k];
    var params = (instrument && instrument.params) || {};
    var aliases = {
      waveform: 'wave', oscType: 'wave', filterCutoff: 'cutoff', filterResonance: 'resonance',
      ampAttack: 'attack', ampDecay: 'decay', ampSustain: 'sustain', ampRelease: 'release',
      volume: 'gain', level: 'gain'
    };
    Object.keys(params).forEach(function (key) {
      var target = aliases[key] || key;
      if (params[key] !== undefined) preset[target] = params[key];
    });
    preset.attack = clamp(num(preset.attack, 0.01), 0.0005, 4);
    preset.decay = clamp(num(preset.decay, 0.2), 0.005, 8);
    preset.sustain = clamp01(num(preset.sustain, 0.7));
    preset.release = clamp(num(preset.release, 0.2), 0.005, 6);
    preset.cutoff = clamp(num(preset.cutoff, 6000), 60, 18000);
    preset.resonance = clamp(num(preset.resonance, 0.7), 0.1, 18);
    preset.gain = clamp(num(preset.gain, 0.7), 0, 2);
    return preset;
  }
  function adsrValue(t, noteDuration, preset) {
    if (t < 0) return 0;
    if (t < preset.attack) return t / preset.attack;
    var sustainLevel = preset.sustain;
    if (t < noteDuration) {
      var decayT = t - preset.attack;
      if (decayT < preset.decay) {
        var k = decayT / preset.decay;
        return 1 - (1 - sustainLevel) * (1 - Math.exp(-3.2 * k)) / (1 - Math.exp(-3.2));
      }
      return sustainLevel;
    }
    // 放開階段：從放開瞬間的電平衰減
    var levelAtRelease;
    var decayAtOff = noteDuration - preset.attack;
    if (decayAtOff < 0) levelAtRelease = noteDuration / preset.attack;
    else if (decayAtOff < preset.decay) {
      var k2 = decayAtOff / preset.decay;
      levelAtRelease = 1 - (1 - sustainLevel) * (1 - Math.exp(-3.2 * k2)) / (1 - Math.exp(-3.2));
    } else levelAtRelease = sustainLevel;
    var relT = (t - noteDuration) / preset.release;
    if (relT >= 1) return 0;
    return levelAtRelease * Math.exp(-3.5 * relT);
  }
  function oscillatorSample(wave, phase, pulseWidth) {
    var p = phase - Math.floor(phase);
    switch (wave) {
      case 'sine': return Math.sin(2 * Math.PI * p);
      case 'triangle': return p < 0.5 ? (4 * p - 1) : (3 - 4 * p);
      case 'square': return p < 0.5 ? 0.72 : -0.72;
      case 'pulse': return p < clamp(num(pulseWidth, 0.25), 0.03, 0.97) ? 0.72 : -0.72;
      case 'sawtooth':
      case 'saw': return 2 * p - 1;
      default: return Math.sin(2 * Math.PI * p);
    }
  }
  // PolyBLEP 抗鋸齒修正（鋸齒／方波）
  function polyBlep(p, dt) {
    if (p < dt) {
      var t = p / dt;
      return t + t - t * t - 1;
    }
    if (p > 1 - dt) {
      var t2 = (p - 1) / dt;
      return t2 * t2 + t2 + t2 + 1;
    }
    return 0;
  }
  function renderKarplus(freq, durationSeconds, sampleRate, velocity, damping) {
    var length = Math.max(2, Math.round(sampleRate / Math.max(20, freq)));
    var total = Math.max(1, Math.round(durationSeconds * sampleRate));
    var out = new Float32Array(total);
    var buffer = new Float32Array(length);
    var rng = makeRng(freq * 100 + velocity * 997);
    for (var i = 0; i < length; i++) buffer[i] = rng() * 2 - 1;
    var idx = 0;
    var blend = clamp(num(damping, 0.5), 0.05, 0.95);
    var decayPerSample = Math.exp(-1.6 / (sampleRate * Math.max(0.2, durationSeconds)));
    var level = 1;
    for (var n = 0; n < total; n++) {
      var current = buffer[idx];
      var next = buffer[(idx + 1) % length];
      out[n] = current * level;
      buffer[idx] = (current * (1 - blend) + next * blend) * 0.996;
      idx = (idx + 1) % length;
      level *= decayPerSample;
    }
    return out;
  }
  // 後備單音合成：回傳 mono Float32Array（含 release 尾音）
  function renderFallbackNote(options) {
    options = options || {};
    var sampleRate = Math.round(num(options.sampleRate, 44100));
    var pitch = clamp(num(options.pitch, 60), 0, 127);
    var velocity = clamp01(num(options.velocity, 0.8));
    var noteDuration = Math.max(0.02, num(options.durationSeconds, 0.5));
    var preset = synthPresetFor(options.instrument || { kind: options.kind });
    var totalDuration = noteDuration + preset.release;
    var total = Math.max(1, Math.round(totalDuration * sampleRate));
    var out = new Float32Array(total);
    var baseFreq = frequencyOfPitch(pitch) *
      Math.pow(2, num(preset.detune, 0) / 1200) *
      Math.pow(2, num(options.detuneSemitones, 0) / 12);
    if (preset.wave === 'karplus') {
      var plucked = renderKarplus(baseFreq, totalDuration, sampleRate, velocity, preset.damping);
      for (var pi = 0; pi < total; pi++) {
        var pt = pi / sampleRate;
        var gate = pt <= noteDuration ? 1 : Math.max(0, 1 - (pt - noteDuration) / preset.release);
        out[pi] = plucked[pi] * gate * velocity * preset.gain;
      }
      return out;
    }
    var filter = makeBiquadState(biquadCoefficients(
      'lowpass', Math.min(preset.cutoff * (0.55 + velocity * 0.75), sampleRate * 0.48),
      preset.resonance, 0, sampleRate));
    var rng = makeRng(pitch * 131 + noteDuration * 1000);
    var phase = 0, modPhase = 0, subPhase = 0, detunePhase = 0;
    var detuneRatio = Math.pow(2, num(preset.detuneCents, 0) / 1200);
    var harmonics = isArr(preset.harmonics) ? preset.harmonics : null;
    var harmonicNorm = 1;
    if (harmonics) {
      harmonicNorm = harmonics.reduce(function (s, h) { return s + Math.abs(h); }, 0) || 1;
    }
    var vibratoRate = num(preset.vibratoRate, 0);
    var vibratoDepth = num(preset.vibratoDepth, 0); // 半音
    for (var i = 0; i < total; i++) {
      var t = i / sampleRate;
      var bendSemis = typeof options.bendAt === 'function' ? num(options.bendAt(t)) : 0;
      var vib = 0;
      if (vibratoRate > 0 && vibratoDepth > 0) {
        var vibAmount = clamp01((t - 0.12) / 0.35); // 顫音漸入
        vib = Math.sin(2 * Math.PI * vibratoRate * t) * vibratoDepth * vibAmount;
      }
      var freq = baseFreq * Math.pow(2, (bendSemis + vib) / 12);
      var dt = freq / sampleRate;
      var sample = 0;
      if (preset.wave === 'additive' && harmonics) {
        for (var h = 0; h < harmonics.length; h++) {
          sample += harmonics[h] * Math.sin(2 * Math.PI * phase * (h + 1));
        }
        sample /= harmonicNorm;
        sample *= 1.7;
      } else if (preset.wave === 'fm') {
        var fmIndex = num(preset.fmIndex, 2) * Math.exp(-2.2 * t / Math.max(0.1, preset.decay));
        var modulator = Math.sin(2 * Math.PI * modPhase) * fmIndex;
        sample = Math.sin(2 * Math.PI * phase + modulator);
        modPhase += dt * num(preset.fmRatio, 1);
        if (modPhase > 1e6) modPhase %= 1;
      } else if (preset.wave === 'noise') {
        sample = rng() * 2 - 1;
      } else {
        sample = oscillatorSample(preset.wave, phase, preset.pulseWidth);
        var p = phase - Math.floor(phase);
        if (preset.wave === 'sawtooth' || preset.wave === 'saw') sample -= polyBlep(p, dt);
        if (preset.wave === 'square' || preset.wave === 'pulse') {
          sample += polyBlep(p, dt);
          var pw = preset.wave === 'pulse' ? clamp(num(preset.pulseWidth, 0.25), 0.03, 0.97) : 0.5;
          sample -= polyBlep((p + 1 - pw) % 1, dt);
        }
        if (detuneRatio !== 1) {
          sample = sample * 0.62 + oscillatorSample(preset.wave, detunePhase, preset.pulseWidth) * 0.5;
          detunePhase += dt * detuneRatio;
          if (detunePhase > 1e6) detunePhase %= 1;
        }
      }
      if (preset.subOsc) {
        sample += Math.sin(2 * Math.PI * subPhase) * num(preset.subOsc);
        subPhase += dt / 2;
        if (subPhase > 1e6) subPhase %= 1;
      }
      if (preset.breath) sample += (rng() * 2 - 1) * num(preset.breath);
      phase += dt;
      if (phase > 1e6) phase %= 1;
      var env = adsrValue(t, noteDuration, preset);
      var velocityGain = 0.25 + velocity * 0.85;
      out[i] = biquadProcess(filter, sample) * env * velocityGain * preset.gain;
    }
    return out;
  }
  // 取樣音符：instrument.params.sample = {left, right, sampleRate, rootPitch, loopStart, loopEnd}
  function renderSampleNote(options) {
    var params = (options.instrument && options.instrument.params) || {};
    var sample = params.sample || options.sample;
    if (!sample || !sample.left || !sample.left.length) return null;
    var sampleRate = Math.round(num(options.sampleRate, 44100));
    var rootPitch = num(sample.rootPitch, num(params.rootPitch, 60));
    var rate = Math.pow(2, (num(options.pitch, 60) - rootPitch) / 12) *
      (num(sample.sampleRate, sampleRate) / sampleRate);
    var noteDuration = Math.max(0.02, num(options.durationSeconds, 0.5));
    var preset = synthPresetFor(options.instrument || {});
    var total = Math.max(1, Math.round((noteDuration + preset.release) * sampleRate));
    var out = new Float32Array(total);
    var loopStart = isNum(sample.loopStart) ? sample.loopStart : -1;
    var loopEnd = isNum(sample.loopEnd) ? sample.loopEnd : -1;
    var pos = 0;
    for (var i = 0; i < total; i++) {
      var idx = Math.floor(pos);
      if (idx >= sample.left.length) {
        if (loopStart >= 0 && loopEnd > loopStart) {
          pos = loopStart + (pos - loopEnd) % (loopEnd - loopStart);
          idx = Math.floor(pos);
        } else break;
      }
      var frac = pos - idx;
      var a = sample.left[idx];
      var b = sample.left[Math.min(sample.left.length - 1, idx + 1)];
      var t = i / sampleRate;
      out[i] = (a + (b - a) * frac) * adsrValue(t, noteDuration, preset) *
        clamp01(num(options.velocity, 0.8)) * 1.1;
      pos += rate;
    }
    return out;
  }

  // ------------------------------------------------------------ 後備鼓組合
  function drumCategory(pitch, drumName) {
    var p = drumPitchForNote({ pitch: pitch, drum: drumName });
    if (p === 35 || p === 36) return 'kick';
    if (p === 37) return 'rim';
    if (p === 38 || p === 40) return 'snare';
    if (p === 39) return 'clap';
    if (p === 42 || p === 44) return 'hatClosed';
    if (p === 46) return 'hatOpen';
    if (p === 41 || p === 43 || p === 45) return 'tomLow';
    if (p === 47 || p === 48) return 'tomMid';
    if (p === 50) return 'tomHigh';
    if (p === 49 || p === 52 || p === 55 || p === 57) return 'crash';
    if (p === 51 || p === 53 || p === 59) return 'ride';
    if (p === 56) return 'cowbell';
    if (p === 54 || p === 69 || p === 70) return 'shaker';
    if (p === 75 || p === 76 || p === 77) return 'woodblock';
    if (p === 80 || p === 81) return 'triangle';
    return 'perc';
  }
  var DRUM_RECIPES = {
    kick: { duration: 0.42, bodyFreq: 150, bodyEndFreq: 42, bodyDecay: 0.11, noise: 0.12, gain: 1.0 },
    snare: { duration: 0.28, bodyFreq: 196, bodyEndFreq: 150, bodyDecay: 0.055, noise: 0.85, noiseDecay: 0.11, gain: 0.8 },
    rim: { duration: 0.09, bodyFreq: 840, bodyEndFreq: 620, bodyDecay: 0.018, noise: 0.25, noiseDecay: 0.02, gain: 0.55 },
    clap: { duration: 0.32, bodyFreq: 0, noise: 0.9, noiseDecay: 0.16, gain: 0.75, bursts: 3 },
    hatClosed: { duration: 0.07, bodyFreq: 0, noise: 0.65, noiseDecay: 0.028, gain: 0.5, highpass: 7200 },
    hatOpen: { duration: 0.55, bodyFreq: 0, noise: 0.6, noiseDecay: 0.28, gain: 0.5, highpass: 7200 },
    tomLow: { duration: 0.5, bodyFreq: 118, bodyEndFreq: 72, bodyDecay: 0.24, noise: 0.06, gain: 0.85 },
    tomMid: { duration: 0.45, bodyFreq: 156, bodyEndFreq: 98, bodyDecay: 0.2, noise: 0.06, gain: 0.82 },
    tomHigh: { duration: 0.4, bodyFreq: 208, bodyEndFreq: 132, bodyDecay: 0.16, noise: 0.06, gain: 0.8 },
    crash: { duration: 1.8, bodyFreq: 0, noise: 0.85, noiseDecay: 0.85, gain: 0.62, highpass: 5200 },
    ride: { duration: 1.1, bodyFreq: 6200, bodyEndFreq: 5900, bodyDecay: 0.5, noise: 0.4, noiseDecay: 0.4, gain: 0.42, highpass: 6000 },
    cowbell: { duration: 0.32, bodyFreq: 587, bodyEndFreq: 587, bodyDecay: 0.14, noise: 0.05, gain: 0.55, square: true },
    shaker: { duration: 0.16, bodyFreq: 0, noise: 0.55, noiseDecay: 0.06, gain: 0.45, highpass: 6000 },
    woodblock: { duration: 0.12, bodyFreq: 880, bodyEndFreq: 760, bodyDecay: 0.03, noise: 0.1, gain: 0.6 },
    triangle: { duration: 0.9, bodyFreq: 6800, bodyEndFreq: 6600, bodyDecay: 0.45, noise: 0.12, gain: 0.4 },
    perc: { duration: 0.25, bodyFreq: 320, bodyEndFreq: 240, bodyDecay: 0.09, noise: 0.3, noiseDecay: 0.07, gain: 0.6 }
  };
  function renderFallbackDrum(options) {
    options = options || {};
    var sampleRate = Math.round(num(options.sampleRate, 44100));
    var velocity = clamp01(num(options.velocity, 0.85));
    var category = options.category || drumCategory(options.pitch, options.drum);
    var recipe = DRUM_RECIPES[category] || DRUM_RECIPES.perc;
    var params = (options.instrument && options.instrument.params) || {};
    var tune = Math.pow(2, num(params.tune, 0) / 12);
    var duration = Math.max(0.03, num(options.durationSeconds, recipe.duration));
    // 鼓聲長度由配方決定，但不短於音符長度的一半（讓長音符的 open hat 能延續）
    duration = Math.max(recipe.duration * num(params.decayScale, 1), Math.min(duration, recipe.duration * 1.6));
    var total = Math.max(1, Math.round(duration * sampleRate));
    var out = new Float32Array(total);
    var rng = makeRng(drumPitchForNote(options) * 977 + velocity * 31337);
    var phase = 0;
    var hpCoeff = recipe.highpass ? onePoleCoefficient(recipe.highpass, sampleRate) : 0;
    var hpState = 0;
    var lpState = 0;
    var lpCoeff = onePoleCoefficient(category === 'kick' ? 900 : 9000, sampleRate);
    for (var i = 0; i < total; i++) {
      var t = i / sampleRate;
      var sample = 0;
      if (recipe.bodyFreq > 0) {
        var pitchEnv = Math.exp(-t / Math.max(0.01, recipe.bodyDecay * 0.55));
        var freq = (recipe.bodyEndFreq + (recipe.bodyFreq - recipe.bodyEndFreq) * pitchEnv) * tune;
        phase += freq / sampleRate;
        var body = recipe.square
          ? (Math.sin(2 * Math.PI * phase) >= 0 ? 0.6 : -0.6) +
            0.4 * (Math.sin(2 * Math.PI * phase * 1.48) >= 0 ? 0.6 : -0.6)
          : Math.sin(2 * Math.PI * phase);
        sample += body * Math.exp(-t / Math.max(0.008, recipe.bodyDecay));
      }
      if (recipe.noise > 0) {
        var noise = rng() * 2 - 1;
        if (hpCoeff) {
          hpState += hpCoeff * (noise - hpState);
          noise = noise - hpState;
        }
        lpState += lpCoeff * (noise - lpState);
        var noiseEnv = Math.exp(-t / Math.max(0.008, recipe.noiseDecay || recipe.bodyDecay || 0.08));
        if (recipe.bursts) {
          // 拍手：三個短促噪音脈衝 + 尾音
          var burstEnv = 0;
          for (var bIdx = 0; bIdx < recipe.bursts; bIdx++) {
            var bt = t - bIdx * 0.012;
            if (bt >= 0) burstEnv = Math.max(burstEnv, Math.exp(-bt / 0.008));
          }
          noiseEnv = Math.max(burstEnv * 0.9, noiseEnv * 0.55);
        }
        sample += lpState * 1.8 * recipe.noise * noiseEnv;
      }
      var click = i < sampleRate * 0.002 ? (1 - i / (sampleRate * 0.002)) * 0.35 : 0;
      out[i] = (sample + click * (category === 'kick' || category === 'snare' ? 1 : 0.3)) *
        velocity * recipe.gain;
    }
    return out;
  }

  // ============================================================ 效果器 DSP
  // 內建後備效果鏈；若 KOS.daw.effects 存在且能處理，優先委派給它（見 renderOffline）。
  function effectParam(params, names, dflt) {
    for (var i = 0; i < names.length; i++) {
      if (params && isNum(params[names[i]])) return params[names[i]];
    }
    return dflt;
  }
  function normalizeEffectType(type) {
    var t = normalizeKind(type);
    var aliases = {
      eq: 'eq', equalizer: 'eq', parametriceq: 'eq', graphiceq: 'eq',
      lowpass: 'lowpass', lpf: 'lowpass', filter: 'lowpass',
      highpass: 'highpass', hpf: 'highpass',
      delay: 'delay', echo: 'delay', pingpong: 'delay', pingpongdelay: 'delay',
      reverb: 'reverb', hall: 'reverb', room: 'reverb', plate: 'reverb', convolution: 'reverb',
      chorus: 'chorus', flanger: 'flanger', phaser: 'phaser',
      distortion: 'distortion', overdrive: 'distortion', drive: 'distortion',
      fuzz: 'distortion', saturation: 'distortion', waveshaper: 'distortion',
      compressor: 'compressor', comp: 'compressor', dynamics: 'compressor',
      limiter: 'limiter', gate: 'gate', noisegate: 'gate',
      tremolo: 'tremolo', autopan: 'autopan', bitcrusher: 'bitcrusher',
      crush: 'bitcrusher', gain: 'gain', volume: 'gain', utility: 'gain'
    };
    return aliases[t] || t;
  }
  function fxGain(left, right, params) {
    var gain = isNum(params.gainDb) ? dbToGain(params.gainDb)
      : effectParam(params, ['gain', 'amount', 'level'], 1);
    for (var i = 0; i < left.length; i++) { left[i] *= gain; right[i] *= gain; }
  }
  function fxEq(left, right, params, sampleRate) {
    var bands = [
      { type: 'lowshelf', freq: effectParam(params, ['lowFreq', 'bassFreq'], 120),
        gain: effectParam(params, ['low', 'bass', 'lowGain', 'lowDb'], 0) },
      { type: 'peaking', freq: effectParam(params, ['midFreq'], 1000),
        gain: effectParam(params, ['mid', 'midGain', 'midDb'], 0),
        q: effectParam(params, ['midQ'], 0.9) },
      { type: 'highshelf', freq: effectParam(params, ['highFreq', 'trebleFreq'], 8000),
        gain: effectParam(params, ['high', 'treble', 'highGain', 'highDb'], 0) }
    ];
    if (isArr(params.bands)) {
      params.bands.forEach(function (band) {
        if (band) bands.push({ type: band.type || 'peaking', freq: num(band.freq, 1000),
          gain: num(band.gain !== undefined ? band.gain : band.gainDb), q: num(band.q, 1) });
      });
    }
    bands.forEach(function (band) {
      if (Math.abs(band.gain) < 0.01) return;
      applyBiquadStereo(left, right,
        biquadCoefficients(band.type, band.freq, band.q || 0.7071, band.gain, sampleRate));
    });
  }
  function fxFilter(left, right, params, sampleRate, type) {
    var freq = effectParam(params, ['freq', 'cutoff', 'frequency'], type === 'lowpass' ? 8000 : 80);
    var q = effectParam(params, ['q', 'resonance'], 0.7071);
    if (q > 24) q = 0.5 + q / 8; // 容忍 0..100 形式的 resonance
    applyBiquadStereo(left, right, biquadCoefficients(type, freq, q, 0, sampleRate));
  }
  function fxDelay(left, right, params, sampleRate, bpm) {
    var mix = clamp01(effectParam(params, ['mix', 'wet', 'amount'], 0.28));
    if (mix <= 0) return;
    var timeSec = effectParam(params, ['time', 'delayTime', 'timeSeconds'], NaN);
    if (!isNum(timeSec)) {
      var beats = effectParam(params, ['beats', 'delayBeats', 'syncBeats'], 0.75);
      timeSec = beats * 60 / clamp(num(bpm, 120) || 120, 20, 400);
    }
    timeSec = clamp(timeSec, 0.01, 4);
    var feedback = clamp(effectParam(params, ['feedback'], 0.38), 0, 0.92);
    var pingPong = params.pingPong === true || normalizeKind(params.type) === 'pingpong';
    var delaySamples = Math.max(1, Math.round(timeSec * sampleRate));
    var bufferL = new Float32Array(delaySamples);
    var bufferR = new Float32Array(delaySamples);
    var idx = 0;
    var dampCoeff = onePoleCoefficient(effectParam(params, ['dampingFreq'], 5200), sampleRate);
    var dampL = 0, dampR = 0;
    for (var i = 0; i < left.length; i++) {
      var wetL = bufferL[idx];
      var wetR = bufferR[idx];
      dampL += dampCoeff * (wetL - dampL);
      dampR += dampCoeff * (wetR - dampR);
      var inL = left[i], inR = right[i];
      bufferL[idx] = inL + (pingPong ? dampR : dampL) * feedback;
      bufferR[idx] = inR + (pingPong ? dampL : dampR) * feedback;
      left[i] = inL * (1 - mix * 0.5) + wetL * mix;
      right[i] = inR * (1 - mix * 0.5) + wetR * mix;
      idx = (idx + 1) % delaySamples;
    }
  }
  function fxReverb(left, right, params, sampleRate) {
    var mix = clamp01(effectParam(params, ['mix', 'wet', 'amount'], 0.26));
    if (mix <= 0) return;
    var decay = clamp(effectParam(params, ['decay', 'size', 'roomSize'], 0.72), 0.05, 0.96);
    if (decay > 1) decay = 0.96;
    if (isNum(params.decaySeconds)) decay = clamp(1 - 0.55 / Math.max(0.2, params.decaySeconds), 0.3, 0.96);
    var damping = clamp(effectParam(params, ['damping'], 0.32), 0, 0.95);
    var preDelay = Math.round(clamp(effectParam(params, ['preDelay'], 0.012), 0, 0.25) * sampleRate);
    // Schroeder 殘響：並聯梳狀濾波器 + 串聯全通濾波器（左右略錯開製造寬度）
    var combBase = [1557, 1617, 1491, 1422, 1277, 1356];
    var allpassBase = [225, 341, 441, 556];
    var scale = sampleRate / 44100;
    function makeChannel(spread) {
      var combs = combBase.map(function (len) {
        var size = Math.max(8, Math.round((len + spread) * scale));
        return { buffer: new Float32Array(size), idx: 0, store: 0 };
      });
      var allpasses = allpassBase.map(function (len) {
        var size = Math.max(4, Math.round((len + spread) * scale));
        return { buffer: new Float32Array(size), idx: 0 };
      });
      return { combs: combs, allpasses: allpasses };
    }
    var chanL = makeChannel(0);
    var chanR = makeChannel(23);
    var preBuffer = new Float32Array(Math.max(1, preDelay));
    var preIdx = 0;
    function processChannel(chan, input) {
      var sum = 0;
      for (var c = 0; c < chan.combs.length; c++) {
        var comb = chan.combs[c];
        var out = comb.buffer[comb.idx];
        comb.store = out * (1 - damping) + comb.store * damping;
        comb.buffer[comb.idx] = input + comb.store * decay;
        comb.idx = (comb.idx + 1) % comb.buffer.length;
        sum += out;
      }
      var value = sum / chan.combs.length;
      for (var a = 0; a < chan.allpasses.length; a++) {
        var ap = chan.allpasses[a];
        var buffered = ap.buffer[ap.idx];
        var apOut = -value + buffered;
        ap.buffer[ap.idx] = value + buffered * 0.5;
        ap.idx = (ap.idx + 1) % ap.buffer.length;
        value = apOut;
      }
      return value;
    }
    for (var i = 0; i < left.length; i++) {
      var dryL = left[i], dryR = right[i];
      var monoIn = (dryL + dryR) * 0.5;
      var delayed = monoIn;
      if (preDelay > 0) {
        delayed = preBuffer[preIdx];
        preBuffer[preIdx] = monoIn;
        preIdx = (preIdx + 1) % preBuffer.length;
      }
      var wetL = processChannel(chanL, delayed);
      var wetR = processChannel(chanR, delayed);
      left[i] = dryL * (1 - mix * 0.55) + wetL * mix * 1.35;
      right[i] = dryR * (1 - mix * 0.55) + wetR * mix * 1.35;
    }
  }
  function fxModulatedDelay(left, right, params, sampleRate, kind) {
    var mix = clamp01(effectParam(params, ['mix', 'wet', 'amount'], kind === 'flanger' ? 0.42 : 0.36));
    if (mix <= 0) return;
    var rate = clamp(effectParam(params, ['rate', 'lfoRate', 'speed'], kind === 'flanger' ? 0.28 : 0.65), 0.01, 12);
    var depthMs = clamp(effectParam(params, ['depth', 'depthMs'],
      kind === 'flanger' ? 1.6 : 5.5), 0.05, 30);
    var baseMs = kind === 'flanger' ? 2.4 : 16;
    var feedback = clamp(effectParam(params, ['feedback'], kind === 'flanger' ? 0.42 : 0.08), -0.85, 0.85);
    var maxDelay = Math.ceil((baseMs + depthMs + 2) / 1000 * sampleRate) + 2;
    var bufferL = new Float32Array(maxDelay);
    var bufferR = new Float32Array(maxDelay);
    var writeIdx = 0;
    function read(buffer, delaySamples) {
      var pos = writeIdx - delaySamples;
      while (pos < 0) pos += maxDelay;
      var idx0 = Math.floor(pos) % maxDelay;
      var idx1 = (idx0 + 1) % maxDelay;
      var frac = pos - Math.floor(pos);
      return buffer[idx0] + (buffer[idx1] - buffer[idx0]) * frac;
    }
    for (var i = 0; i < left.length; i++) {
      var t = i / sampleRate;
      var lfoL = Math.sin(2 * Math.PI * rate * t);
      var lfoR = Math.sin(2 * Math.PI * rate * t + Math.PI / 2);
      var delayL = (baseMs + lfoL * depthMs) / 1000 * sampleRate;
      var delayR = (baseMs + lfoR * depthMs) / 1000 * sampleRate;
      var wetL = read(bufferL, delayL);
      var wetR = read(bufferR, delayR);
      bufferL[writeIdx] = left[i] + wetL * feedback;
      bufferR[writeIdx] = right[i] + wetR * feedback;
      left[i] = left[i] * (1 - mix * 0.6) + wetL * mix;
      right[i] = right[i] * (1 - mix * 0.6) + wetR * mix;
      writeIdx = (writeIdx + 1) % maxDelay;
    }
  }
  function fxPhaser(left, right, params, sampleRate) {
    var mix = clamp01(effectParam(params, ['mix', 'wet', 'amount'], 0.5));
    var rate = clamp(effectParam(params, ['rate', 'lfoRate'], 0.45), 0.01, 10);
    var depth = clamp01(effectParam(params, ['depth'], 0.75));
    var stages = Math.round(clamp(effectParam(params, ['stages'], 4), 1, 8));
    var feedback = clamp(effectParam(params, ['feedback'], 0.35), -0.85, 0.85);
    var statesL = [], statesR = [], s;
    for (s = 0; s < stages; s++) {
      statesL.push({ x1: 0, y1: 0 });
      statesR.push({ x1: 0, y1: 0 });
    }
    var lastL = 0, lastR = 0;
    function allpassChain(states, input, coeff) {
      var value = input;
      for (var i = 0; i < states.length; i++) {
        var st = states[i];
        var out = -coeff * value + st.x1 + coeff * st.y1;
        st.x1 = value;
        st.y1 = out;
        value = out;
      }
      return value;
    }
    for (var i = 0; i < left.length; i++) {
      var t = i / sampleRate;
      var lfo = 0.5 + 0.5 * Math.sin(2 * Math.PI * rate * t);
      var freq = 180 * Math.pow(2, lfo * depth * 3.2);
      var tan = Math.tan(Math.PI * clamp(freq, 40, sampleRate * 0.45) / sampleRate);
      var coeff = (tan - 1) / (tan + 1);
      var inL = left[i] + lastL * feedback;
      var inR = right[i] + lastR * feedback;
      lastL = allpassChain(statesL, inL, coeff);
      lastR = allpassChain(statesR, inR, coeff);
      left[i] = left[i] * (1 - mix) + lastL * mix;
      right[i] = right[i] * (1 - mix) + lastR * mix;
    }
  }
  function fxDistortion(left, right, params, sampleRate) {
    var drive = clamp(effectParam(params, ['drive', 'amount', 'gain'], 0.45), 0, 1);
    if (drive > 1) drive = clamp(drive / 100, 0, 1);
    var mix = clamp01(effectParam(params, ['mix', 'wet'], 1));
    var tone = effectParam(params, ['tone', 'toneFreq'], 5200);
    var k = 1 + drive * 38;
    var norm = 1 / Math.tanh(k * 0.55);
    var dryL = Float32Array.from(left);
    var dryR = Float32Array.from(right);
    for (var i = 0; i < left.length; i++) {
      left[i] = Math.tanh(left[i] * k) * norm * 0.72;
      right[i] = Math.tanh(right[i] * k) * norm * 0.72;
    }
    applyBiquadStereo(left, right, biquadCoefficients('lowpass', tone, 0.7071, 0, sampleRate));
    if (mix < 1) {
      for (var j = 0; j < left.length; j++) {
        left[j] = dryL[j] * (1 - mix) + left[j] * mix;
        right[j] = dryR[j] * (1 - mix) + right[j] * mix;
      }
    }
  }
  function fxBitcrusher(left, right, params) {
    var bits = Math.round(clamp(effectParam(params, ['bits', 'bitDepth'], 7), 1, 16));
    var downsample = Math.round(clamp(effectParam(params, ['downsample', 'rateReduction'], 4), 1, 64));
    var mix = clamp01(effectParam(params, ['mix', 'wet'], 0.85));
    var steps = Math.pow(2, bits - 1);
    var holdL = 0, holdR = 0;
    for (var i = 0; i < left.length; i++) {
      if (i % downsample === 0) {
        holdL = Math.round(clamp(left[i], -1, 1) * steps) / steps;
        holdR = Math.round(clamp(right[i], -1, 1) * steps) / steps;
      }
      left[i] = left[i] * (1 - mix) + holdL * mix;
      right[i] = right[i] * (1 - mix) + holdR * mix;
    }
  }
  function fxCompressor(left, right, params, sampleRate) {
    var thresholdDb = effectParam(params, ['threshold', 'thresholdDb'], -18);
    var ratio = clamp(effectParam(params, ['ratio'], 3.2), 1, 30);
    var attack = clamp(effectParam(params, ['attack'], 0.008), 0.0001, 0.5);
    var release = clamp(effectParam(params, ['release'], 0.16), 0.01, 2);
    var makeupDb = effectParam(params, ['makeup', 'makeupGain', 'makeupDb'], 2.5);
    var kneeDb = clamp(effectParam(params, ['knee', 'kneeDb'], 8), 0, 30);
    var attackCoeff = Math.exp(-1 / (attack * sampleRate));
    var releaseCoeff = Math.exp(-1 / (release * sampleRate));
    var envelope = 0;
    var makeup = dbToGain(makeupDb);
    for (var i = 0; i < left.length; i++) {
      var level = Math.max(Math.abs(left[i]), Math.abs(right[i]));
      var coeff = level > envelope ? attackCoeff : releaseCoeff;
      envelope = coeff * envelope + (1 - coeff) * level;
      var envDb = gainToDb(Math.max(envelope, 1e-9));
      var overDb = envDb - thresholdDb;
      var gainDb = 0;
      if (overDb > kneeDb / 2) gainDb = -(overDb - overDb / ratio);
      else if (overDb > -kneeDb / 2 && kneeDb > 0) {
        var x = overDb + kneeDb / 2;
        gainDb = -(1 - 1 / ratio) * x * x / (2 * kneeDb);
      }
      var gain = dbToGain(gainDb) * makeup;
      left[i] *= gain;
      right[i] *= gain;
    }
  }
  function fxGate(left, right, params, sampleRate) {
    var thresholdDb = effectParam(params, ['threshold', 'thresholdDb'], -42);
    var attack = clamp(effectParam(params, ['attack'], 0.002), 0.0001, 0.2);
    var release = clamp(effectParam(params, ['release'], 0.12), 0.01, 2);
    var attackCoeff = Math.exp(-1 / (attack * sampleRate));
    var releaseCoeff = Math.exp(-1 / (release * sampleRate));
    var envelope = 0, gain = 0;
    var threshold = dbToGain(thresholdDb);
    for (var i = 0; i < left.length; i++) {
      var level = Math.max(Math.abs(left[i]), Math.abs(right[i]));
      var coeff = level > envelope ? attackCoeff : releaseCoeff;
      envelope = coeff * envelope + (1 - coeff) * level;
      var target = envelope >= threshold ? 1 : 0;
      var gainCoeff = target > gain ? attackCoeff : releaseCoeff;
      gain = gainCoeff * gain + (1 - gainCoeff) * target;
      left[i] *= gain;
      right[i] *= gain;
    }
  }
  function fxTremolo(left, right, params, sampleRate, autopan) {
    var rate = clamp(effectParam(params, ['rate', 'lfoRate', 'speed'], 4.5), 0.05, 24);
    var depth = clamp01(effectParam(params, ['depth', 'amount', 'mix'], 0.55));
    for (var i = 0; i < left.length; i++) {
      var phase = 2 * Math.PI * rate * i / sampleRate;
      if (autopan) {
        var pan = Math.sin(phase) * depth;
        var gains = panGains(pan);
        left[i] *= gains.left * 1.25;
        right[i] *= gains.right * 1.25;
      } else {
        var mod = 1 - depth * (0.5 - 0.5 * Math.cos(phase));
        left[i] *= mod;
        right[i] *= mod;
      }
    }
  }
  function fxLimiter(left, right, params) {
    var ceiling = dbToGain(effectParam(params, ['ceiling', 'ceilingDb'], -0.6));
    var threshold = clamp(effectParam(params, ['threshold'], 0.72), 0.1, 0.99);
    for (var i = 0; i < left.length; i++) {
      left[i] = softClipSample(left[i], threshold) * ceiling / Math.max(threshold, ceiling);
      right[i] = softClipSample(right[i], threshold) * ceiling / Math.max(threshold, ceiling);
      left[i] = clamp(left[i], -ceiling, ceiling);
      right[i] = clamp(right[i], -ceiling, ceiling);
    }
  }
  // 內建效果鏈（原地處理立體聲緩衝）
  function applyEffectChainInternal(left, right, effects, sampleRate, bpm) {
    var applied = [];
    asArr(effects).forEach(function (effect) {
      if (!effect || effect.bypass) return;
      var type = normalizeEffectType(effect.type);
      var params = effect.params || {};
      switch (type) {
        case 'gain': fxGain(left, right, params); break;
        case 'eq': fxEq(left, right, params, sampleRate); break;
        case 'lowpass': fxFilter(left, right, params, sampleRate, 'lowpass'); break;
        case 'highpass': fxFilter(left, right, params, sampleRate, 'highpass'); break;
        case 'delay': fxDelay(left, right, params, sampleRate, bpm); break;
        case 'reverb': fxReverb(left, right, params, sampleRate); break;
        case 'chorus': fxModulatedDelay(left, right, params, sampleRate, 'chorus'); break;
        case 'flanger': fxModulatedDelay(left, right, params, sampleRate, 'flanger'); break;
        case 'phaser': fxPhaser(left, right, params, sampleRate); break;
        case 'distortion': fxDistortion(left, right, params, sampleRate); break;
        case 'bitcrusher': fxBitcrusher(left, right, params); break;
        case 'compressor': fxCompressor(left, right, params, sampleRate); break;
        case 'gate': fxGate(left, right, params, sampleRate); break;
        case 'tremolo': fxTremolo(left, right, params, sampleRate, false); break;
        case 'autopan': fxTremolo(left, right, params, sampleRate, true); break;
        case 'limiter': fxLimiter(left, right, params); break;
        default: return; // 未知效果：略過而非中斷渲染
      }
      applied.push(type);
    });
    return applied;
  }
  function bufferChecksum(left, right) {
    var sum = 0;
    var step = Math.max(1, Math.floor(left.length / 4096));
    for (var i = 0; i < left.length; i += step) sum += Math.abs(left[i]) + Math.abs(right[i]);
    return sum;
  }
  // 嘗試委派 KOS.daw.effects；失敗或無變化時回傳 false，改用內建 DSP
  function tryExternalEffects(left, right, effects, sampleRate, bpm, track) {
    var ext = KOS.daw && KOS.daw.effects;
    if (!ext || !effects || !effects.length) return false;
    var before = bufferChecksum(left, right);
    var candidates = ['processChain', 'applyChain', 'renderChain', 'processBuffer', 'applyEffects', 'process'];
    for (var i = 0; i < candidates.length; i++) {
      var fn = ext[candidates[i]];
      if (typeof fn !== 'function') continue;
      try {
        var result = fn.call(ext, left, right, sampleRate, effects, track);
        if (result && result.left && result.right &&
            result.left.length === left.length && result.right.length === right.length) {
          left.set(result.left);
          right.set(result.right);
          return true;
        }
        if (result === true) return true;
        if (Math.abs(bufferChecksum(left, right) - before) > 1e-9) return true;
        // 呼叫成功但毫無變化：視為不支援此簽名，繼續嘗試下一個
      } catch (e) { /* 嘗試下一個候選簽名 */ }
    }
    // 逐一效果委派：applyEffect(left, right, sampleRate, effect)
    if (typeof ext.applyEffect === 'function') {
      var anyApplied = false;
      var snapshotL = Float32Array.from(left);
      var snapshotR = Float32Array.from(right);
      try {
        effects.forEach(function (effect) {
          if (effect && !effect.bypass) {
            var r = ext.applyEffect(left, right, sampleRate, effect, track);
            if (r && r.left && r.right) { left.set(r.left); right.set(r.right); }
            anyApplied = true;
          }
        });
        if (anyApplied && Math.abs(bufferChecksum(left, right) - before) > 1e-9) return true;
      } catch (e2) { /* 還原後改用內建 */ }
      left.set(snapshotL);
      right.set(snapshotR);
    }
    return false;
  }
  function applyEffectChain(left, right, effects, sampleRate, bpm, track, opts) {
    opts = opts || {};
    if (!effects || !effects.length) return { source: 'none', applied: [] };
    if (opts.useExternalEffects !== false &&
        tryExternalEffects(left, right, effects, sampleRate, bpm, track)) {
      return { source: 'external', applied: effects.map(function (e) { return e && e.type; }) };
    }
    return { source: 'internal', applied: applyEffectChainInternal(left, right, effects, sampleRate, bpm) };
  }

  // ============================================================ 離線渲染
  function voiceFromExternalResult(result, destLeft, destRight) {
    function toFloat32(arr) {
      if (!arr || typeof arr.length !== 'number' || arr.length === 0) return null;
      var out = arr instanceof Float32Array ? arr : Float32Array.from(arr);
      var peak = 0;
      for (var i = 0; i < out.length; i++) {
        if (!isFinite(out[i])) return null;
        peak = Math.max(peak, Math.abs(out[i]));
      }
      return peak > 0 ? out : null; // 全靜音視為未實作，改用後備合成
    }
    if (result && typeof result === 'object') {
      if (result.left) {
        var l = toFloat32(result.left);
        var r = result.right ? toFloat32(result.right) : l;
        if (l) return { left: l, right: r || l };
      }
      // 注意：Float32Array 本身也有 .buffer 屬性，必須先檢查是否為陣列／typed array
      var monoSource = (isArr(result) || (typeof ArrayBuffer !== 'undefined' &&
        ArrayBuffer.isView(result)))
        ? result
        : (result.samples || result.data ||
          (result.buffer && typeof result.buffer.length === 'number' ? result.buffer : null));
      var mono = toFloat32(monoSource);
      if (mono) return { left: mono, right: mono };
    }
    if (destLeft) {
      var dl = toFloat32(destLeft);
      if (dl) {
        var dr = destRight ? toFloat32(destRight) : null;
        return { left: dl, right: dr || dl };
      }
    }
    return null;
  }
  // 嘗試兄弟模組合成單音：sampler / drums / synth（介面容錯，失敗回傳 null）
  function tryExternalVoice(note, track, durationSeconds, sampleRate, opts) {
    if (opts.useExternalSynth === false) return null;
    var daw = KOS.daw || {};
    var drum = isDrumTrack(track);
    var kind = normalizeKind(track.instrument && track.instrument.kind);
    var candidates = [];
    if (kind === 'sampler' || kind === 'sample' || (track.instrument.params && track.instrument.params.sample)) {
      if (daw.sampler) candidates.push([daw.sampler, ['renderNote', 'renderSample', 'renderVoice', 'playNote']]);
    }
    if (drum && daw.drums) {
      candidates.push([daw.drums, ['renderDrum', 'renderNote', 'renderHit', 'renderVoice']]);
    }
    if (daw.synth) {
      candidates.push([daw.synth, drum ? ['renderDrum', 'renderNote'] : ['renderNote', 'renderVoice', 'renderTone']]);
    }
    if (!candidates.length) return null;
    var destLength = Math.max(1, Math.round((durationSeconds + 1.5) * sampleRate));
    for (var c = 0; c < candidates.length; c++) {
      var owner = candidates[c][0];
      var methods = candidates[c][1];
      for (var m = 0; m < methods.length; m++) {
        var fn = owner[methods[m]];
        if (typeof fn !== 'function') continue;
        var destLeft = new Float32Array(destLength);
        var destRight = new Float32Array(destLength);
        var argObject = {
          pitch: drum ? drumPitchForNote(note) : note.pitch,
          drum: note.drum,
          name: note.drum,
          velocity: note.velocity,
          durationSeconds: durationSeconds,
          duration: durationSeconds,
          sampleRate: sampleRate,
          instrument: track.instrument,
          params: track.instrument.params || {},
          track: track,
          note: note,
          destLeft: destLeft,
          destRight: destRight,
          outputLeft: destLeft,
          outputRight: destRight
        };
        try {
          var voice = voiceFromExternalResult(fn.call(owner, argObject), destLeft, destRight);
          if (voice) { voice.source = methods[m]; return voice; }
        } catch (e) { /* 改試位置參數簽名 */ }
        try {
          var dest2L = new Float32Array(destLength);
          var dest2R = new Float32Array(destLength);
          var result2 = fn.call(owner, argObject.pitch, note.velocity,
            durationSeconds, sampleRate, track.instrument, dest2L, dest2R);
          var voice2 = voiceFromExternalResult(result2, dest2L, dest2R);
          if (voice2) { voice2.source = methods[m]; return voice2; }
        } catch (e2) { /* 繼續下一個候選 */ }
      }
    }
    return null;
  }
  function mixVoiceInto(trackLeft, trackRight, voice, startSample, gain) {
    var len = Math.min(voice.left.length, voice.right.length);
    for (var i = 0; i < len; i++) {
      var idx = startSample + i;
      if (idx < 0) continue;
      if (idx >= trackLeft.length) break;
      trackLeft[idx] += voice.left[i] * gain;
      trackRight[idx] += voice.right[i] * gain;
    }
  }
  function applyVolumePanAutomation(left, right, owner, tempoMap, startBeat, sampleRate, startSeconds) {
    var volumePoints = automationPoints(owner, 'volume');
    var panPoints = automationPoints(owner, 'pan');
    var baseVolume = isNum(owner.volume) ? clamp(owner.volume, 0, 2) : 0.8;
    var basePan = clamp(num(owner.pan), -1, 1);
    if (!volumePoints.length && !panPoints.length) {
      var gains = panGains(basePan);
      var gl = baseVolume * gains.left * Math.SQRT2; // 補償等功率中央衰減
      var gr = baseVolume * gains.right * Math.SQRT2;
      for (var i = 0; i < left.length; i++) { left[i] *= gl; right[i] *= gr; }
      return;
    }
    // 有自動化點時，值視為絕對音量（0..2）／絕對聲像（-1..1）
    var block = 256;
    for (var start = 0; start < left.length; start += block) {
      var centerSample = start + Math.min(block, left.length - start) / 2;
      var beat = secondsToBeatWithMap(tempoMap, startSeconds + centerSample / sampleRate);
      var volume = volumePoints.length
        ? clamp(sampleAutomation(volumePoints, beat, baseVolume), 0, 2) : baseVolume;
      var pan = panPoints.length
        ? clamp(sampleAutomation(panPoints, beat, basePan), -1, 1) : basePan;
      var blockGains = panGains(pan);
      var bgl = volume * blockGains.left * Math.SQRT2;
      var bgr = volume * blockGains.right * Math.SQRT2;
      var end = Math.min(left.length, start + block);
      for (var j = start; j < end; j++) { left[j] *= bgl; right[j] *= bgr; }
    }
    void startBeat;
  }
  function prepareRender(project, opts) {
    opts = opts || {};
    var p = normalizeProject(project);
    var sampleRate = Math.round(clamp(num(opts.sampleRate, 44100) || 44100, 8000, 192000));
    var startBeat = Math.max(0, num(opts.startBeat, 0));
    var endBeat = opts.endBeat;
    if (!isNum(endBeat) && isNum(opts.durationBeats)) endBeat = startBeat + opts.durationBeats;
    if (!isNum(endBeat)) endBeat = projectEndBeat(p, opts);
    if (!(endBeat > startBeat)) endBeat = startBeat + beatsPerBar(p);
    var tailSeconds = opts.tailSeconds === undefined ? 1.0 : Math.max(0, num(opts.tailSeconds));
    var startSeconds = beatToSecondsWithMap(p.tempoMap, startBeat);
    var contentSeconds = beatToSecondsWithMap(p.tempoMap, endBeat) - startSeconds;
    var durationSeconds = contentSeconds + tailSeconds;
    var maxSeconds = clamp(num(opts.maxSeconds, 900) || 900, 1, 7200);
    if (durationSeconds > maxSeconds) {
      throw new Error('渲染長度 ' + round(durationSeconds, 1) + ' 秒超過上限 ' +
        maxSeconds + ' 秒（可用 opts.maxSeconds 調高）');
    }
    var frames = Math.max(1, Math.round(durationSeconds * sampleRate));
    return {
      project: p, opts: opts, sampleRate: sampleRate,
      startBeat: startBeat, endBeat: endBeat,
      startSeconds: startSeconds, contentSeconds: contentSeconds,
      tailSeconds: tailSeconds, durationSeconds: durationSeconds,
      frames: frames, bpm: bpmAtBeat(p.tempoMap, startBeat)
    };
  }
  function renderTrackBuffer(ctx, track) {
    var opts = ctx.opts;
    var left = new Float32Array(ctx.frames);
    var right = new Float32Array(ctx.frames);
    var drum = isDrumTrack(track);
    var notes = expandTrackNotes(track, {
      includeMutedClips: !!opts.includeMuted,
      startBeat: ctx.startBeat, endBeat: ctx.endBeat,
      includeOverlapping: true
    });
    var bendPoints = automationPoints(track, 'pitchBend')
      .concat(automationPoints(track, 'bend'));
    var bendRange = clamp(num(opts.pitchBendRange, 2) || 2, 0.5, 24);
    var stats = { notes: 0, externalVoices: 0, fallbackVoices: 0 };
    notes.forEach(function (note) {
      var noteStartSeconds = beatToSecondsWithMap(ctx.project.tempoMap, note.startBeat);
      var noteEndSeconds = beatToSecondsWithMap(ctx.project.tempoMap,
        note.startBeat + note.lengthBeats);
      var durationSeconds = Math.max(0.02, noteEndSeconds - noteStartSeconds);
      var startSample = Math.round((noteStartSeconds - ctx.startSeconds) * ctx.sampleRate);
      var voice = tryExternalVoice(note, track, durationSeconds, ctx.sampleRate, opts);
      if (voice) {
        stats.externalVoices++;
      } else {
        var mono = null;
        var params = track.instrument.params || {};
        if (params.sample) {
          mono = renderSampleNote({
            pitch: note.pitch, velocity: note.velocity,
            durationSeconds: durationSeconds, sampleRate: ctx.sampleRate,
            instrument: track.instrument
          });
        }
        if (!mono && drum) {
          mono = renderFallbackDrum({
            pitch: note.pitch, drum: note.drum, velocity: note.velocity,
            durationSeconds: durationSeconds, sampleRate: ctx.sampleRate,
            instrument: track.instrument
          });
        }
        if (!mono) {
          var bendAt = null;
          if (bendPoints.length) {
            bendAt = function (t) {
              var beat = secondsToBeatWithMap(ctx.project.tempoMap, noteStartSeconds + t);
              var v = sampleAutomation(bendPoints, beat, 0);
              var normalized = Math.abs(v) <= 1 ? v : v / 8191;
              return clamp(normalized, -1, 1) * bendRange;
            };
          }
          mono = renderFallbackNote({
            pitch: note.pitch, velocity: note.velocity,
            durationSeconds: durationSeconds, sampleRate: ctx.sampleRate,
            instrument: track.instrument, bendAt: bendAt
          });
        }
        voice = { left: mono, right: mono };
        stats.fallbackVoices++;
      }
      mixVoiceInto(left, right, voice, startSample, 1);
      stats.notes++;
    });
    // 插入效果（推桿前）→ 音量／聲像自動化
    var fxResult = applyEffectChain(left, right, track.effects,
      ctx.sampleRate, ctx.bpm, track, opts);
    applyVolumePanAutomation(left, right, track, ctx.project.tempoMap,
      ctx.startBeat, ctx.sampleRate, ctx.startSeconds);
    return { left: left, right: right, stats: stats, effectsSource: fxResult.source };
  }
  function finalizeMix(ctx, left, right) {
    var opts = ctx.opts;
    var p = ctx.project;
    if (!opts.skipMasterEffects && p.master.effects && p.master.effects.length) {
      applyEffectChain(left, right, p.master.effects, ctx.sampleRate, ctx.bpm, null, opts);
    }
    if (!opts.skipMasterGain) {
      var masterOwner = {
        volume: p.master.volume, pan: p.master.pan,
        automation: p.master.automation || {}
      };
      applyVolumePanAutomation(left, right, masterOwner, p.tempoMap,
        ctx.startBeat, ctx.sampleRate, ctx.startSeconds);
    }
    var peakBefore = 0;
    var i;
    for (i = 0; i < left.length; i++) {
      peakBefore = Math.max(peakBefore, Math.abs(left[i]), Math.abs(right[i]));
    }
    if (opts.softClip !== false) {
      var threshold = clamp(num(opts.softClipThreshold, 0.88), 0.3, 0.999);
      for (i = 0; i < left.length; i++) {
        left[i] = softClipSample(left[i], threshold);
        right[i] = softClipSample(right[i], threshold);
      }
    }
    var normalized = false;
    if (opts.normalize) {
      var peak = 0;
      for (i = 0; i < left.length; i++) {
        peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
      }
      if (peak > 0) {
        var target = dbToGain(num(opts.normalizeTargetDb, -0.3));
        var gain = target / peak;
        for (i = 0; i < left.length; i++) { left[i] *= gain; right[i] *= gain; }
        normalized = true;
      }
    }
    var finalPeak = 0;
    for (i = 0; i < left.length; i++) {
      if (!isFinite(left[i])) left[i] = 0;
      if (!isFinite(right[i])) right[i] = 0;
      finalPeak = Math.max(finalPeak, Math.abs(left[i]), Math.abs(right[i]));
    }
    return { peakBeforeNormalize: peakBefore, peak: finalPeak, normalized: normalized };
  }
  function audibleTrackIndices(ctx) {
    var opts = ctx.opts;
    var indices = [];
    ctx.project.tracks.forEach(function (track, ti) {
      if (isNum(opts.onlyTrackIndex) && ti !== opts.onlyTrackIndex) return;
      if (opts.onlyTrackId && track.id !== opts.onlyTrackId) return;
      if (!trackAudible(ctx.project, track, opts)) return;
      indices.push(ti);
    });
    return indices;
  }
  function reportProgress(opts, phase, progress, extra) {
    if (opts && typeof opts.onProgress === 'function') {
      var info = { phase: phase, progress: clamp01(progress) };
      if (extra) for (var k in extra) info[k] = extra[k];
      try { opts.onProgress(info); } catch (e) { /* 回呼錯誤不中斷渲染 */ }
    }
  }
  // renderOffline(project, opts) -> {left, right, sampleRate, durationSeconds, ...}
  // opts: {sampleRate, tailSeconds, startBeat, endBeat, durationBeats, normalize,
  //        normalizeTargetDb, softClip, includeMuted, ignoreSolo, onlyTrackIndex,
  //        useExternalSynth, useExternalEffects, onProgress, maxSeconds}
  function renderOffline(project, opts) {
    opts = opts || {};
    var ctx = prepareRender(project, opts);
    var left = new Float32Array(ctx.frames);
    var right = new Float32Array(ctx.frames);
    var indices = audibleTrackIndices(ctx);
    var totalNotes = 0, externalVoices = 0, fallbackVoices = 0;
    reportProgress(opts, '開始渲染', 0, { tracks: indices.length });
    indices.forEach(function (ti, order) {
      var track = ctx.project.tracks[ti];
      reportProgress(opts, '渲染軌道', indices.length ? order / indices.length : 1,
        { trackIndex: ti, trackName: track.name });
      var rendered = renderTrackBuffer(ctx, track);
      for (var i = 0; i < ctx.frames; i++) {
        left[i] += rendered.left[i];
        right[i] += rendered.right[i];
      }
      totalNotes += rendered.stats.notes;
      externalVoices += rendered.stats.externalVoices;
      fallbackVoices += rendered.stats.fallbackVoices;
    });
    reportProgress(opts, '母帶處理', 0.92);
    var fin = finalizeMix(ctx, left, right);
    reportProgress(opts, '完成', 1);
    return {
      left: left, right: right, sampleRate: ctx.sampleRate,
      frames: ctx.frames, durationSeconds: ctx.durationSeconds,
      contentSeconds: ctx.contentSeconds, tailSeconds: ctx.tailSeconds,
      startBeat: ctx.startBeat, endBeat: ctx.endBeat,
      tracksRendered: indices.length, notesRendered: totalNotes,
      externalVoices: externalVoices, fallbackVoices: fallbackVoices,
      peak: fin.peak, peakBeforeNormalize: fin.peakBeforeNormalize,
      normalized: fin.normalized
    };
  }
  // 非同步分段渲染：每軌之間讓出主執行緒，避免 UI 卡住
  function renderOfflineAsync(project, opts) {
    opts = opts || {};
    var ctx;
    try { ctx = prepareRender(project, opts); } catch (e) { return Promise.reject(e); }
    var left = new Float32Array(ctx.frames);
    var right = new Float32Array(ctx.frames);
    var indices = audibleTrackIndices(ctx);
    var totalNotes = 0, externalVoices = 0, fallbackVoices = 0;
    var order = 0;
    function yieldToUi() {
      return new Promise(function (resolve) {
        if (typeof setTimeout !== 'undefined') setTimeout(resolve, 0);
        else resolve();
      });
    }
    function step() {
      if (order >= indices.length) {
        reportProgress(opts, '母帶處理', 0.92);
        var fin = finalizeMix(ctx, left, right);
        reportProgress(opts, '完成', 1);
        return {
          left: left, right: right, sampleRate: ctx.sampleRate,
          frames: ctx.frames, durationSeconds: ctx.durationSeconds,
          contentSeconds: ctx.contentSeconds, tailSeconds: ctx.tailSeconds,
          startBeat: ctx.startBeat, endBeat: ctx.endBeat,
          tracksRendered: indices.length, notesRendered: totalNotes,
          externalVoices: externalVoices, fallbackVoices: fallbackVoices,
          peak: fin.peak, peakBeforeNormalize: fin.peakBeforeNormalize,
          normalized: fin.normalized
        };
      }
      var ti = indices[order];
      var track = ctx.project.tracks[ti];
      reportProgress(opts, '渲染軌道', indices.length ? order / indices.length : 1,
        { trackIndex: ti, trackName: track.name });
      var rendered = renderTrackBuffer(ctx, track);
      for (var i = 0; i < ctx.frames; i++) {
        left[i] += rendered.left[i];
        right[i] += rendered.right[i];
      }
      totalNotes += rendered.stats.notes;
      externalVoices += rendered.stats.externalVoices;
      fallbackVoices += rendered.stats.fallbackVoices;
      order++;
      return yieldToUi().then(step);
    }
    reportProgress(opts, '開始渲染', 0, { tracks: indices.length });
    return Promise.resolve().then(step);
  }
  // 分軌匯出：每軌一份 WAV（預設不含母帶效果／母帶音量）
  function renderStems(project, opts) {
    opts = opts || {};
    var p = normalizeProject(project);
    var stems = [];
    p.tracks.forEach(function (track, ti) {
      if (!opts.allTracks && !trackAudible(p, track, opts)) return;
      var stemOpts = {};
      for (var k in opts) stemOpts[k] = opts[k];
      stemOpts.onlyTrackIndex = ti;
      stemOpts.ignoreSolo = true;
      if (opts.includeMaster !== true) {
        stemOpts.skipMasterEffects = true;
        stemOpts.skipMasterGain = true;
      }
      var rendered = renderOffline(p, stemOpts);
      var stem = {
        trackIndex: ti, trackId: track.id, name: track.name,
        fileName: sanitizeFileName((ti + 1) + '-' + track.name, 'stem-' + (ti + 1)) + '.wav',
        left: rendered.left, right: rendered.right,
        sampleRate: rendered.sampleRate, durationSeconds: rendered.durationSeconds,
        peak: rendered.peak
      };
      if (opts.encodeWav !== false) {
        stem.bytes = encodeWAV({
          left: rendered.left, right: rendered.right, sampleRate: rendered.sampleRate,
          bitDepth: opts.bitDepth, format: opts.format, mono: opts.mono,
          metadata: { title: p.name + ' - ' + track.name, software: 'WhiskyBoss Studio' }
        });
      }
      stems.push(stem);
    });
    return stems;
  }
  function loopRegionOf(project, opts) {
    opts = opts || {};
    if (isNum(opts.startBeat) && isNum(opts.endBeat)) {
      return { startBeat: opts.startBeat, endBeat: opts.endBeat };
    }
    var loop = (project && project.loop) || {};
    var start = isNum(loop.startBeat) ? loop.startBeat : loop.start;
    var end = isNum(loop.endBeat) ? loop.endBeat : loop.end;
    if (isNum(start) && isNum(end) && end > start) return { startBeat: start, endBeat: end };
    if (isNum(project && project.loopStart) && isNum(project && project.loopEnd)) {
      return { startBeat: project.loopStart, endBeat: project.loopEnd };
    }
    return null;
  }
  function renderLoopRegion(project, opts) {
    opts = opts || {};
    var region = loopRegionOf(project, opts);
    if (!region) throw new Error('沒有指定循環區間（opts.startBeat/endBeat 或 project.loop）');
    var loopOpts = {};
    for (var k in opts) loopOpts[k] = opts[k];
    loopOpts.startBeat = region.startBeat;
    loopOpts.endBeat = region.endBeat;
    if (loopOpts.tailSeconds === undefined) loopOpts.tailSeconds = 0;
    var rendered = renderOffline(project, loopOpts);
    rendered.loopStartBeat = region.startBeat;
    rendered.loopEndBeat = region.endBeat;
    return rendered;
  }
  function exportLoopRegionWAV(project, opts) {
    opts = opts || {};
    var rendered = renderLoopRegion(project, opts);
    return encodeWAV({
      left: rendered.left, right: rendered.right, sampleRate: rendered.sampleRate,
      bitDepth: opts.bitDepth, format: opts.format, mono: opts.mono,
      loop: { start: 0, end: rendered.frames - 1 },
      metadata: { title: str(project && project.name, 'WhiskyBoss Studio') + '（循環區間）',
        software: 'WhiskyBoss Studio' }
    });
  }
  // exportWAV(projectOrBuffer, opts)：給專案就先渲染，給緩衝就直接編碼
  function exportWAV(projectOrBuffer, opts) {
    opts = opts || {};
    if (projectOrBuffer && (projectOrBuffer.left || projectOrBuffer.samples)) {
      return encodeWAV({
        left: projectOrBuffer.left || projectOrBuffer.samples,
        right: projectOrBuffer.right,
        sampleRate: opts.sampleRate || projectOrBuffer.sampleRate,
        bitDepth: opts.bitDepth, format: opts.format, mono: opts.mono,
        dither: opts.dither, metadata: opts.metadata, loop: opts.loop
      });
    }
    var rendered = renderOffline(projectOrBuffer, opts);
    return encodeWAV({
      left: rendered.left, right: rendered.right, sampleRate: rendered.sampleRate,
      bitDepth: opts.bitDepth, format: opts.format, mono: opts.mono, dither: opts.dither,
      metadata: opts.metadata || {
        title: str(projectOrBuffer && projectOrBuffer.name, 'WhiskyBoss Studio'),
        software: 'WhiskyBoss Studio（WhiskyBoss Everything #1002）'
      }
    });
  }
  function exportMP3() {
    throw new Error(MP3_NOTE);
  }

  // ------------------------------------------------------------ 緩衝工具與分析
  function bufferPeak(left, right) {
    var peak = 0;
    for (var i = 0; i < left.length; i++) {
      peak = Math.max(peak, Math.abs(left[i]), right ? Math.abs(right[i]) : 0);
    }
    return peak;
  }
  function analyzeBuffer(left, right, sampleRate) {
    right = right || left;
    sampleRate = num(sampleRate, 44100);
    var peak = 0, sumSq = 0, dcL = 0, dcR = 0, clipped = 0, silent = 0;
    for (var i = 0; i < left.length; i++) {
      var l = left[i], r = right[i];
      peak = Math.max(peak, Math.abs(l), Math.abs(r));
      sumSq += (l * l + r * r) / 2;
      dcL += l; dcR += r;
      if (Math.abs(l) >= 0.999 || Math.abs(r) >= 0.999) clipped++;
      if (Math.abs(l) < 0.0001 && Math.abs(r) < 0.0001) silent++;
    }
    var frames = Math.max(1, left.length);
    var rms = Math.sqrt(sumSq / frames);
    return {
      frames: left.length,
      durationSeconds: left.length / sampleRate,
      peak: peak,
      peakDb: round(gainToDb(peak), 2),
      rms: rms,
      rmsDb: round(gainToDb(rms), 2),
      crestFactorDb: round(gainToDb(peak) - gainToDb(rms), 2),
      dcOffset: { left: dcL / frames, right: dcR / frames },
      clippedSamples: clipped,
      silenceRatio: round(silent / frames, 4),
      isSilent: peak < 0.0001
    };
  }
  function normalizeBuffer(left, right, targetDb) {
    var peak = bufferPeak(left, right);
    var outL = Float32Array.from(left);
    var outR = right ? Float32Array.from(right) : null;
    if (peak <= 0) return { left: outL, right: outR, gain: 1, peak: 0 };
    var gain = dbToGain(num(targetDb, -0.3)) / peak;
    for (var i = 0; i < outL.length; i++) {
      outL[i] *= gain;
      if (outR) outR[i] *= gain;
    }
    return { left: outL, right: outR, gain: gain, peak: peak };
  }
  function trimSilence(left, right, thresholdDb) {
    var threshold = dbToGain(num(thresholdDb, -60));
    var start = 0, end = left.length;
    while (start < end &&
        Math.abs(left[start]) < threshold && (!right || Math.abs(right[start]) < threshold)) start++;
    while (end > start &&
        Math.abs(left[end - 1]) < threshold && (!right || Math.abs(right[end - 1]) < threshold)) end--;
    return {
      left: left.slice(start, end),
      right: right ? right.slice(start, end) : null,
      startSample: start, endSample: end
    };
  }
  function applyFades(left, right, fadeInSeconds, fadeOutSeconds, sampleRate) {
    var outL = Float32Array.from(left);
    var outR = right ? Float32Array.from(right) : null;
    var fadeIn = Math.min(outL.length, Math.round(num(fadeInSeconds) * sampleRate));
    var fadeOut = Math.min(outL.length, Math.round(num(fadeOutSeconds) * sampleRate));
    var i, g;
    for (i = 0; i < fadeIn; i++) {
      g = 0.5 - 0.5 * Math.cos(Math.PI * i / Math.max(1, fadeIn));
      outL[i] *= g;
      if (outR) outR[i] *= g;
    }
    for (i = 0; i < fadeOut; i++) {
      g = 0.5 - 0.5 * Math.cos(Math.PI * i / Math.max(1, fadeOut));
      var idx = outL.length - 1 - i;
      outL[idx] *= g;
      if (outR) outR[idx] *= g;
    }
    return { left: outL, right: outR };
  }
  function mixToMono(left, right) {
    var out = new Float32Array(left.length);
    for (var i = 0; i < left.length; i++) out[i] = (left[i] + (right ? right[i] : left[i])) / 2;
    return out;
  }
  function gainBuffer(left, right, gainDb) {
    var gain = dbToGain(num(gainDb));
    var outL = new Float32Array(left.length);
    var outR = right ? new Float32Array(right.length) : null;
    for (var i = 0; i < left.length; i++) {
      outL[i] = left[i] * gain;
      if (outR) outR[i] = right[i] * gain;
    }
    return { left: outL, right: outR };
  }
  function reverseBuffer(left, right) {
    var outL = Float32Array.from(left).reverse();
    var outR = right ? Float32Array.from(right).reverse() : null;
    return { left: outL, right: outR };
  }
  // 視窗化 sinc 重取樣（品質優於線性插值，適合匯出轉換取樣率）
  function resampleBuffer(left, right, fromRate, toRate) {
    fromRate = num(fromRate, 44100);
    toRate = num(toRate, 44100);
    if (fromRate === toRate) {
      return { left: Float32Array.from(left), right: right ? Float32Array.from(right) : null,
        sampleRate: toRate };
    }
    var ratio = toRate / fromRate;
    var outLength = Math.max(1, Math.round(left.length * ratio));
    var outL = new Float32Array(outLength);
    var outR = right ? new Float32Array(outLength) : null;
    var cutoff = Math.min(1, ratio) * 0.92;
    var radius = 16;
    function sampleAt(channel, pos) {
      var center = Math.floor(pos);
      var sum = 0, weightSum = 0;
      for (var k = center - radius; k <= center + radius; k++) {
        if (k < 0 || k >= channel.length) continue;
        var x = (pos - k) * cutoff;
        var sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
        var window = 0.5 + 0.5 * Math.cos(Math.PI * (pos - k) / radius);
        var w = sinc * window;
        sum += channel[k] * w;
        weightSum += w;
      }
      return weightSum !== 0 ? sum / weightSum * cutoff / Math.min(1, cutoff) * Math.min(1, cutoff) : 0;
    }
    for (var i = 0; i < outLength; i++) {
      var pos = i / ratio;
      outL[i] = sampleAt(left, pos);
      if (outR) outR[i] = sampleAt(right, pos);
    }
    return { left: outL, right: outR, sampleRate: toRate };
  }
  function waveformPeaks(left, right, buckets) {
    buckets = Math.max(1, Math.round(num(buckets, 512)));
    var peaks = [];
    var perBucket = Math.max(1, Math.floor(left.length / buckets));
    for (var b = 0; b < buckets; b++) {
      var start = b * perBucket;
      if (start >= left.length) break;
      var end = Math.min(left.length, start + perBucket);
      var min = Infinity, max = -Infinity, sumSq = 0;
      for (var i = start; i < end; i++) {
        var v = right ? (left[i] + right[i]) / 2 : left[i];
        if (v < min) min = v;
        if (v > max) max = v;
        sumSq += v * v;
      }
      peaks.push({
        min: round(min, 4), max: round(max, 4),
        rms: round(Math.sqrt(sumSq / Math.max(1, end - start)), 4)
      });
    }
    return peaks;
  }
  // 迭代式 Cooley-Tukey FFT 幅度譜（長度取 2 的冪）
  function fftMagnitudes(samples, fftSize) {
    var size = 1;
    var target = Math.round(num(fftSize, 2048));
    while (size < target) size *= 2;
    size = Math.min(size, 65536);
    var real = new Float64Array(size);
    var imag = new Float64Array(size);
    var count = Math.min(samples.length, size);
    for (var i = 0; i < count; i++) {
      var window = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / Math.max(1, count - 1));
      real[i] = samples[i] * window;
    }
    // 位元反轉
    for (var a = 1, j = 0; a < size; a++) {
      var bit = size >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (a < j) {
        var tmpR = real[a]; real[a] = real[j]; real[j] = tmpR;
        var tmpI = imag[a]; imag[a] = imag[j]; imag[j] = tmpI;
      }
    }
    for (var len = 2; len <= size; len *= 2) {
      var angle = -2 * Math.PI / len;
      var wLenR = Math.cos(angle), wLenI = Math.sin(angle);
      for (var base = 0; base < size; base += len) {
        var wR = 1, wI = 0;
        for (var k = 0; k < len / 2; k++) {
          var uR = real[base + k], uI = imag[base + k];
          var vR = real[base + k + len / 2] * wR - imag[base + k + len / 2] * wI;
          var vI = real[base + k + len / 2] * wI + imag[base + k + len / 2] * wR;
          real[base + k] = uR + vR;
          imag[base + k] = uI + vI;
          real[base + k + len / 2] = uR - vR;
          imag[base + k + len / 2] = uI - vI;
          var nextWR = wR * wLenR - wI * wLenI;
          wI = wR * wLenI + wI * wLenR;
          wR = nextWR;
        }
      }
    }
    var magnitudes = new Float32Array(size / 2);
    for (var m = 0; m < size / 2; m++) {
      magnitudes[m] = Math.sqrt(real[m] * real[m] + imag[m] * imag[m]) / (size / 4);
    }
    return magnitudes;
  }
  function spectrumBands(left, right, sampleRate, bandCount) {
    bandCount = Math.max(4, Math.round(num(bandCount, 24)));
    var mono = mixToMono(left, right);
    var offset = Math.max(0, Math.floor(mono.length / 2) - 1024);
    var magnitudes = fftMagnitudes(mono.subarray(offset, offset + 4096), 4096);
    var bands = [];
    var minFreq = 30, maxFreq = Math.min(18000, sampleRate / 2);
    for (var b = 0; b < bandCount; b++) {
      var f0 = minFreq * Math.pow(maxFreq / minFreq, b / bandCount);
      var f1 = minFreq * Math.pow(maxFreq / minFreq, (b + 1) / bandCount);
      var bin0 = Math.max(1, Math.floor(f0 / sampleRate * 4096));
      var bin1 = Math.max(bin0 + 1, Math.floor(f1 / sampleRate * 4096));
      var peak = 0;
      for (var i = bin0; i < Math.min(bin1, magnitudes.length); i++) {
        peak = Math.max(peak, magnitudes[i]);
      }
      bands.push({ freqLow: round(f0), freqHigh: round(f1),
        magnitude: round(peak, 4), db: round(gainToDb(peak), 1) });
    }
    return bands;
  }

// ============================================================ 樂譜／文字匯出
function xmlEscape(text) {
return String(text === undefined || text === null? '': text)
.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
.replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
function gcd(a, b) { return b === 0? a: gcd(b, a % b);}
function fractionString(value, maxDenominator) {
maxDenominator = maxDenominator || 16;
var bestNum = Math.round(value), bestDen = 1, bestErr = Math.abs(value - bestNum);
for (var den = 1; den <= maxDenominator; den++) {
var n = Math.round(value * den);
var err = Math.abs(value - n / den);
if (err < bestErr - 1e-9) { bestErr = err; bestNum = n; bestDen = den;}
}
var d = gcd(Math.abs(bestNum), bestDen) || 1;
bestNum /= d; bestDen /= d;
if (bestDen === 1) return String(bestNum);
return bestNum + '/' + bestDen;
}
// 將音符切成「同時發聲集合」片段（在小節線與音符起訖處切割），供 ABC/MusicXML 共用
function noteSegments(notes, barBeats, endBeat) {
var boundaries = { 0: true};
boundaries[endBeat] = true;
notes.forEach(function (n) {
boundaries[round(n.startBeat, 6)] = true;
boundaries[round(n.startBeat + n.lengthBeats, 6)] = true;
});
for (var bar = 0; bar <= endBeat; bar += barBeats) boundaries[round(bar, 6)] = true;
var points = Object.keys(boundaries).map(parseFloat)
.filter(function (v) { return v >= 0 && v <= endBeat + 1e-9;})
.sort(function (a, b) { return a - b;});
var segments = [];
for (var i = 0; i < points.length - 1; i++) {
var start = points[i], end = points[i + 1];
if (end - start < 1e-9) continue;
var mid = (start + end) / 2;
var pitches = [];
notes.forEach(function (n) {
if (n.startBeat <= mid && mid < n.startBeat + n.lengthBeats &&
pitches.indexOf(n.pitch) < 0) pitches.push(n.pitch);
});
pitches.sort(function (a, b) { return a - b;});
var barIndex = Math.floor(start / barBeats + 1e-9);
var last = segments[segments.length - 1];
var sameSet = last && last.barIndex === barIndex &&
last.pitches.length === pitches.length &&
last.pitches.every(function (p, idx) { return p === pitches[idx];});
if (sameSet) last.endBeat = end;
else segments.push({ startBeat: start, endBeat: end, pitches: pitches, barIndex: barIndex});
}
// 標記跨小節延音（tie）
segments.forEach(function (seg, idx) {
var next = segments[idx + 1];
seg.tieToNext =!!(next && seg.pitches.length && next.barIndex!== seg.barIndex &&
next.pitches.length === seg.pitches.length &&
next.pitches.every(function (p, i2) { return p === seg.pitches[i2];}) &&
Math.abs(next.startBeat - seg.endBeat) < 1e-9);
var prev = segments[idx - 1];
seg.tieFromPrev =!!(prev && prev.tieToNext);
});
return segments;
}
var SHARP_SPELLING = [
['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0], ['F', 0],
['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0]
];
var FLAT_SPELLING = [
['C', 0], ['D', -1], ['D', 0], ['E', -1], ['E', 0], ['F', 0],
['G', -1], ['G', 0], ['A', -1], ['A', 0], ['B', -1], ['B', 0]
];
function spellPitch(pitch, fifths) {
var pc = ((Math.round(pitch) % 12) + 12) % 12;
var spelling = (fifths < 0? FLAT_SPELLING: SHARP_SPELLING)[pc];
var letter = spelling[0], alter = spelling[1];
// 八度以字母為準：例如 Db4 的 pitch 是 61，字母 D 屬第 4 八度
var naturalPitch = (Math.floor(pitch / 12)) * 12 + LETTER_PC[letter];
var octave = Math.round((pitch - alter - LETTER_PC[letter]) / 12) - 1;
void naturalPitch;
return { step: letter, alter: alter, octave: octave};
}
function keyAccidentals(fifths) {
var map = {};
var sharpOrder = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
var flatOrder = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];
var i;
if (fifths > 0) for (i = 0; i < Math.min(7, fifths); i++) map[sharpOrder[i]] = 1;
if (fifths < 0) for (i = 0; i < Math.min(7, -fifths); i++) map[flatOrder[i]] = -1;
return map;
}
function abcPitch(pitch, fifths, measureState) {
var spelled = spellPitch(pitch, fifths);
var keyAcc = keyAccidentals(fifths);
var stateKey = spelled.step + spelled.octave;
var current = measureState[stateKey]!== undefined
? measureState[stateKey]: (keyAcc[spelled.step] || 0);
var prefix = '';
if (spelled.alter!== current) {
if (spelled.alter === 1) prefix = '^';
else if (spelled.alter === -1) prefix = '_';
else if (spelled.alter === 0) prefix = '=';
else if (spelled.alter === 2) prefix = '^^';
else if (spelled.alter === -2) prefix = '__';
measureState[stateKey] = spelled.alter;
}
var letter = spelled.step;
var suffix = '';
if (spelled.octave >= 5) {
letter = letter.toLowerCase();
for (var i = 5; i < spelled.octave; i++) suffix += "'";
} else if (spelled.octave <= 3) {
for (var j = spelled.octave; j < 4; j++) suffix += ',';
}
return prefix + letter + suffix;
}
function abcDuration(beats) {
var units = beats * 2; // L:1/8，一單位 = 半拍
if (Math.abs(units - 1) < 1e-9) return '';
return fractionString(units, 16);
}
function medianPitch(notes) {
if (!notes.length) return 60;
var pitches = notes.map(function (n) { return n.pitch;}).sort(function (a, b) { return a - b;});
return pitches[Math.floor(pitches.length / 2)];
}
// ABC 記譜法匯出（多聲部；鼓軌以註解標示）
function exportABC(project, opts) {
opts = opts || {};
var p = normalizeProject(project);
var key = detectKey(p);
var fifths = keyFifths(key);
var ts = timeSignatureOf(p);
var barBeats = beatsPerBar(p);
var endBeat = Math.max(barBeats, Math.ceil(projectEndBeat(p, { includeInaudible: true}) / barBeats) * barBeats);
var keyName = NOTE_NAMES[key.tonic] + (key.mode === 'minor'? 'min': 'maj');
var lines = [
'X:1',
'T:' + p.name,
'C:WhiskyBoss Studio',
'M:' + ts[0] + '/' + ts[1],
'L:1/8',
'Q:1/4=' + Math.round(p.bpm),
'K:' + keyName
];
var voiceNumber = 0;
p.tracks.forEach(function (track) {
if (isDrumTrack(track)) {
lines.push('% 鼓軌「' + track.name + '」未寫入 ABC（請改用 MIDI 匯出鼓組）');
return;
}
voiceNumber++;
var notes = expandTrackNotes(track, { includeMutedClips:!!opts.includeMuted});
var clef = medianPitch(notes) < 57? 'bass': 'treble';
lines.push('V:' + voiceNumber + ' name="' + track.name.replace(/"/g, "'") + '" clef=' + clef);
var segments = noteSegments(notes, barBeats, endBeat);
var bars = [];
var currentBar = -1;
var barTokens = [];
var measureState = {};
segments.forEach(function (seg) {
if (seg.barIndex!== currentBar) {
if (currentBar >= 0) bars.push(barTokens.join(' '));
currentBar = seg.barIndex;
barTokens = [];
measureState = {};
}
var duration = abcDuration(seg.endBeat - seg.startBeat);
var token;
if (!seg.pitches.length) {
token = 'z' + duration;
} else if (seg.pitches.length === 1) {
token = abcPitch(seg.pitches[0], fifths, measureState) + duration;
} else {
token = '[' + seg.pitches.map(function (pitch) {
return abcPitch(pitch, fifths, measureState);
}).join('') + ']' + duration;
}
if (seg.tieToNext) token += '-';
barTokens.push(token);
});
if (barTokens.length) bars.push(barTokens.join(' '));
for (var i = 0; i < bars.length; i += 4) {
var chunk = bars.slice(i, i + 4);
lines.push('| ' + chunk.join(' | ') + (i + 4 >= bars.length? ' |]': ' |'));
}
});
if (!voiceNumber) lines.push('% 專案沒有旋律軌道');
return lines.join('\n') + '\n';
}
function musicXmlNoteType(durationTicks) {
var table = [
[1920, 'whole', 0], [1440, 'half', 1], [960, 'half', 0], [720, 'quarter', 1],
[480, 'quarter', 0], [360, 'eighth', 1], [240, 'eighth', 0],
[180, '16th', 1], [120, '16th', 0], [60, '32nd', 0]
];
for (var i = 0; i < table.length; i++) {
if (durationTicks === table[i][0]) return { type: table[i][1], dots: table[i][2]};
}
// 非標準長度：挑最接近的型別，實際長度以 <duration> 為準（lite）
var best = table[4], bestDiff = Infinity;
table.forEach(function (row) {
var diff = Math.abs(row[0] - durationTicks);
if (diff < bestDiff) { bestDiff = diff; best = row;}
});
return { type: best[1], dots: best[2]};
}
// MusicXML-lite 匯出（score-partwise，可被 MuseScore / Finale 等開啟）
function exportMusicXML(project, opts) {
opts = opts || {};
var p = normalizeProject(project);
var key = detectKey(p);
var fifths = keyFifths(key);
var ts = timeSignatureOf(p);
var barBeats = beatsPerBar(p);
var divisions = PPQ;
var endBeat = Math.max(barBeats,
Math.ceil(projectEndBeat(p, { includeInaudible: true}) / barBeats) * barBeats);
var barCount = Math.round(endBeat / barBeats);
var out = [];
out.push('<?xml version="1.0" encoding="UTF-8"?>');
out.push('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" ' +
'"http://www.musicxml.org/dtds/partwise.dtd">');
out.push('<score-partwise version="3.1">');
out.push(' <work><work-title>' + xmlEscape(p.name) + '</work-title></work>');
out.push(' <identification><encoding><software>WhiskyBoss Studio</software>' +
'<encoding-description>MusicXML-lite 匯出（WhiskyBoss Everything #1002）</encoding-description>' +
'</encoding></identification>');
out.push(' <part-list>');
p.tracks.forEach(function (track, ti) {
out.push(' <score-part id="P' + (ti + 1) + '"><part-name>' +
xmlEscape(track.name) + '</part-name></score-part>');
});
out.push(' </part-list>');
p.tracks.forEach(function (track, ti) {
var drum = isDrumTrack(track);
var notes = expandTrackNotes(track, { includeMutedClips:!!opts.includeMuted});
var segments = noteSegments(notes, barBeats, endBeat);
var clefSign = drum? 'percussion': (medianPitch(notes) < 57? 'F': 'G');
var clefLine = clefSign === 'F'? 4: 2;
out.push(' <part id="P' + (ti + 1) + '">');
for (var bar = 0; bar < barCount; bar++) {
out.push(' <measure number="' + (bar + 1) + '">');
if (bar === 0) {
out.push(' <attributes>');
out.push(' <divisions>' + divisions + '</divisions>');
out.push(' <key><fifths>' + fifths + '</fifths><mode>' + key.mode + '</mode></key>');
out.push(' <time><beats>' + ts[0] + '</beats><beat-type>' + ts[1] + '</beat-type></time>');
if (drum) out.push(' <clef><sign>percussion</sign></clef>');
else out.push(' <clef><sign>' + clefSign + '</sign><line>' + clefLine + '</line></clef>');
out.push(' </attributes>');
if (ti === 0) {
out.push(' <direction placement="above"><direction-type>' +
'<metronome><beat-unit>quarter</beat-unit><per-minute>' + Math.round(p.bpm) +
'</per-minute></metronome></direction-type><sound tempo="' + Math.round(p.bpm) +
'"/></direction>');
}
}
var barSegments = segments.filter(function (seg) { return seg.barIndex === bar;});
if (!barSegments.length) {
barSegments = [{ startBeat: bar * barBeats, endBeat: (bar + 1) * barBeats, pitches: []}];
}
barSegments.forEach(function (seg) {
var durationTicks = Math.max(1, Math.round((seg.endBeat - seg.startBeat) * divisions));
var noteType = musicXmlNoteType(durationTicks);
if (!seg.pitches.length) {
out.push(' <note><rest/><duration>' + durationTicks + '</duration><type>' +
noteType.type + '</type>' + (noteType.dots? '<dot/>': '') + '</note>');
return;
}
seg.pitches.forEach(function (pitch, pitchIdx) {
var spelled = spellPitch(pitch, fifths);
out.push(' <note>');
if (pitchIdx > 0) out.push(' <chord/>');
if (drum) {
out.push(' <unpitched><display-step>' + spelled.step +
'</display-step><display-octave>' + spelled.octave + '</display-octave></unpitched>');
} else {
out.push(' <pitch><step>' + spelled.step + '</step>' +
(spelled.alter? '<alter>' + spelled.alter + '</alter>': '') +
'<octave>' + spelled.octave + '</octave></pitch>');
}
out.push(' <duration>' + durationTicks + '</duration>');
if (seg.tieFromPrev) out.push(' <tie type="stop"/>');
if (seg.tieToNext) out.push(' <tie type="start"/>');
out.push(' <type>' + noteType.type + '</type>');
if (noteType.dots) out.push(' <dot/>');
if (seg.tieFromPrev || seg.tieToNext) {
out.push(' <notations>' +
(seg.tieFromPrev? '<tied type="stop"/>': '') +
(seg.tieToNext? '<tied type="start"/>': '') + '</notations>');
}
out.push(' </note>');
});
});
if (bar === barCount - 1) {
out.push(' <barline location="right"><bar-style>light-heavy</bar-style></barline>');
}
out.push(' </measure>');
}
out.push(' </part>');
});
out.push('</score-partwise>');
return out.join('\n') + '\n';
}
function romanForChord(chord, key) {
if (!chord) return '';
var degrees = ['I', 'bII', 'II', 'bIII', 'III', 'IV', 'bV', 'V', 'bVI', 'VI', 'bVII', 'VII'];
var relative = ((chord.root - key.tonic) % 12 + 12) % 12;
var roman = degrees[relative];
if (/^m(?!aj)/.test(chord.suffix) || chord.suffix === 'dim' || chord.suffix === 'dim7') {
roman = roman.toLowerCase();
}
if (chord.suffix === 'dim' || chord.suffix === 'dim7') roman += '°';
if (chord.suffix === 'm7b5') roman += 'ø7';
else if (/7|9|11|13/.test(chord.suffix)) roman += '7';
return roman;
}
// 和弦譜（每小節一個和弦，含羅馬數字級數）
function exportChordChart(project, opts) {
opts = opts || {};
var p = normalizeProject(project);
var key = detectKey(p);
var ts = timeSignatureOf(p);
var barBeats = beatsPerBar(p);
var endBeat = projectEndBeat(p, { includeInaudible: true});
var barCount = Math.max(1, Math.ceil(endBeat / barBeats));
var melodicNotes = expandProjectNotes(p, { includeInaudible: true}).filter(function (n) {
var track = p.tracks[n.trackIndex];
return track &&!isDrumTrack(track);
});
var bars = [];
var previousChord = null;
for (var bar = 0; bar < barCount; bar++) {
var barStart = bar * barBeats;
var barEnd = barStart + barBeats;
var weights = {};
var bassPitch = null;
melodicNotes.forEach(function (n) {
var overlapStart = Math.max(n.startBeat, barStart);
var overlapEnd = Math.min(n.startBeat + n.lengthBeats, barEnd);
if (overlapEnd <= overlapStart) return;
var pc = ((n.pitch % 12) + 12) % 12;
weights[pc] = (weights[pc] || 0) + (overlapEnd - overlapStart) * (0.4 + n.velocity);
if (bassPitch === null || n.pitch < bassPitch) bassPitch = n.pitch;
});
var chord = detectChord(weights, bassPitch === null? null: ((bassPitch % 12) + 12) % 12);
if (!chord) {
bars.push(previousChord? '%': '—');
} else {
var label = chord.name;
if (opts.roman!== false) label += ' (' + romanForChord(chord, key) + ')';
bars.push(label);
previousChord = chord;
}
}
var lines = [
'《' + p.name + '》和弦譜',
'調性：' + key.name + '　速度：' + Math.round(p.bpm) + ' BPM　拍號：' + ts[0] + '/' + ts[1] +
'　共 ' + barCount + ' 小節',
'（% = 延續上一小節和弦；和弦由音符自動偵測，僅供參考）',
''
];
var markersByBar = {};
asArr(p.markers).forEach(function (marker) {
var markerBar = Math.floor(num(marker.beat) / barBeats);
markersByBar[markerBar] = str(marker.name || marker.text, '段落');
});
for (var i = 0; i < bars.length; i += 4) {
if (markersByBar[i]) lines.push('');
var cells = bars.slice(i, i + 4).map(function (label) {
var padded = label;
while (padded.length < 14) padded += ' ';
return '| ' + padded;
});
lines.push(cells.join('') + '|');
lines.push(' 小節 ' + (i + 1) + '–' + Math.min(bars.length, i + 4));
}
return lines.join('\n') + '\n';
}
// 專案摘要報告（中文）
function projectSummary(project, opts) {
opts = opts || {};
var p = normalizeProject(project);
var validation = validateProject(project);
var key = detectKey(p);
var ts = timeSignatureOf(p);
var endBeat = projectEndBeat(p, { includeInaudible: true});
var duration = beatToSecondsWithMap(p.tempoMap, endBeat);
var barCount = Math.max(0, Math.ceil(endBeat / beatsPerBar(p)));
var lines = [];
lines.push('《' + p.name + '》專案摘要');
lines.push('='.repeat(36));
lines.push('速度：' + round(p.bpm, 1) + ' BPM' +
(p.tempoMap.length > 1
? '（速度變化 ' + p.tempoMap.length + ' 處：' + p.tempoMap.map(function (e) {
return '第 ' + round(e.beat, 2) + ' 拍 ' + round(e.bpm, 1) + ' BPM';
}).join('、') + '）'
: ''));
lines.push('拍號：' + ts[0] + '/' + ts[1] + '　調性：' + key.name +
(key.source === 'detected'? '（自動偵測，信心 ' + round(key.confidence * 100) + '%）': ''));
lines.push('長度：' + round(endBeat, 2) + ' 拍／' + barCount + ' 小節／約 ' +
formatTime(duration) + '（' + round(duration, 2) + ' 秒）');
lines.push('軌道：' + p.tracks.length + ' 軌　母帶音量：' + round(p.master.volume * 100) +
'%　母帶效果：' + (p.master.effects.length
? p.master.effects.map(function (e) { return e.type;}).join('、'): '無'));
lines.push('');
var totalNotes = 0;
p.tracks.forEach(function (track, ti) {
var notes = expandTrackNotes(track, { includeMutedClips: true});
totalNotes += notes.length;
var drum = isDrumTrack(track);
var pitchRange = '—';
if (notes.length) {
var pitches = notes.map(function (n) { return n.pitch;});
var lo = Math.min.apply(null, pitches);
var hi = Math.max.apply(null, pitches);
pitchRange = drum
? drumNameForPitch(drumPitchForNote({ pitch: lo})) + ' ～ ' +
drumNameForPitch(drumPitchForNote({ pitch: hi}))
: midiNoteName(lo) + ' ～ ' + midiNoteName(hi);
}
var clipCount = track.clips.length;
var loopedClips = track.clips.filter(function (c) { return clipLoopCount(c) > 1;}).length;
var automationNames = automationParamsOf(track);
lines.push((ti + 1) + '. ' + track.name +
'（' + (drum? '鼓組': (GM_PROGRAM_NAMES[gmProgramForKind(track.instrument.kind, track.instrument.preset)] || track.instrument.kind)) + '）' +
(track.mute? '［靜音］': '') + (track.solo? '［獨奏］': ''));
lines.push(' 片段 ' + clipCount + ' 個' + (loopedClips? '（' + loopedClips + ' 個有循環）': '') +
'，展開音符 ' + notes.length + ' 個，音域 ' + pitchRange);
lines.push(' 音量 ' + round(track.volume * 100) + '%，聲像 ' +
(track.pan === 0? '中央': (track.pan < 0? '左 ' + round(-track.pan * 100) + '%': '右 ' + round(track.pan * 100) + '%')) +
'，效果 ' + (track.effects.length
? track.effects.map(function (e) { return e.type + (e.bypass? '（旁通）': '');}).join('、')
: '無') +
(automationNames.length? '，自動化：' + automationNames.join('、'): ''));
});
lines.push('');
lines.push('展開音符總數：' + totalNotes);
if (validation.warnings.length) {
lines.push('');
lines.push('提醒：');
validation.warnings.forEach(function (w) { lines.push(' - ' + w);});
}
lines.push('');
lines.push('可匯出格式：MIDI（.mid）、WAV（16/24-bit PCM、32-bit float）、分軌 WAV、' +
'循環區間 WAV、ABC 樂譜、MusicXML、和弦譜、專案 JSON。');
lines.push(MP3_NOTE);
void opts;
return lines.join('\n') + '\n';
}
// ------------------------------------------------------------ 專案 JSON／打包
function exportProjectJSON(project, opts) {
opts = opts || {};
var p = normalizeProject(project);
return JSON.stringify(p, null, opts.pretty === false? 0: 2);
}
function importProjectJSON(text) {
var parsed;
try {
parsed = typeof text === 'string'? JSON.parse(text): text;
} catch (e) {
throw new Error('專案 JSON 解析失敗：' + e.message);
}
var validation = validateProject(parsed);
if (!validation.ok) throw new Error('專案格式錯誤：' + validation.errors.join('；'));
return validation.project;
}
var EXPORT_FORMATS = [
{ id: 'midi', label: 'MIDI 檔', extension: 'mid', mime: 'audio/midi',
description: 'SMF format 1，PPQ 480，含速度／拍號／音色／自動化'},
{ id: 'wav', label: 'WAV 混音', extension: 'wav', mime: 'audio/wav',
description: '離線渲染整首混音（16/24-bit PCM 或 32-bit float）'},
{ id: 'stems', label: '分軌 WAV', extension: 'wav', mime: 'audio/wav',
description: '每軌一份 WAV，方便外部混音'},
{ id: 'loop', label: '循環區間 WAV', extension: 'wav', mime: 'audio/wav',
description: '只渲染循環區間，含 smpl loop 標記'},
{ id: 'abc', label: 'ABC 樂譜', extension: 'abc', mime: 'text/vnd.abc',
description: '多聲部 ABC 記譜法文字譜'},
{ id: 'musicxml', label: 'MusicXML 樂譜', extension: 'musicxml',
mime: 'application/vnd.recordare.musicxml+xml',
description: 'MusicXML-lite，可用 MuseScore 等開啟'},
{ id: 'chords', label: '和弦譜', extension: 'txt', mime: 'text/plain;charset=utf-8',
description: '每小節自動偵測和弦與級數'},
{ id: 'summary', label: '專案摘要', extension: 'txt', mime: 'text/plain;charset=utf-8',
description: '中文專案統計報告'},
{ id: 'json', label: '專案 JSON', extension: 'json', mime: 'application/json',
description: '完整專案資料，可重新匯入'}
];
function produceExport(project, format, opts) {
opts = opts || {};
var p = normalizeProject(project);
var baseName = sanitizeFileName(p.name, 'kavalan-daw');
switch (format) {
case 'midi':
return { fileName: baseName + '.mid', bytes: exportMIDI(p, opts), mime: 'audio/midi'};
case 'wav':
return { fileName: baseName + '.wav', bytes: exportWAV(p, opts), mime: 'audio/wav'};
case 'loop':
return { fileName: baseName + '-loop.wav', bytes: exportLoopRegionWAV(p, opts), mime: 'audio/wav'};
case 'abc':
return { fileName: baseName + '.abc', text: exportABC(p, opts), mime: 'text/vnd.abc'};
case 'musicxml':
return { fileName: baseName + '.musicxml', text: exportMusicXML(p, opts),
mime: 'application/vnd.recordare.musicxml+xml'};
case 'chords':
return { fileName: baseName + '-和弦譜.txt', text: exportChordChart(p, opts),
mime: 'text/plain;charset=utf-8'};
case 'summary':
return { fileName: baseName + '-摘要.txt', text: projectSummary(p, opts),
mime: 'text/plain;charset=utf-8'};
case 'json':
return { fileName: baseName + '.json', text: exportProjectJSON(p, opts),
mime: 'application/json'};
case 'mp3':
throw new Error(MP3_NOTE);
default:
throw new Error('未知的匯出格式：' + format + '（可用：' +
EXPORT_FORMATS.map(function (f) { return f.id;}).join('、') + '）');
}
}
function downloadExport(project, format, opts) {
if (format === 'stems') {
var stems = renderStems(project, opts);
var downloaded = 0;
stems.forEach(function (stem) {
if (downloadBytes(stem.bytes, stem.fileName, 'audio/wav')) downloaded++;
});
return { format: 'stems', files: stems.map(function (s) { return s.fileName;}),
downloaded: downloaded};
}
var produced = produceExport(project, format, opts);
var bytes = produced.bytes || utf8Encode(produced.text || '');
var ok = downloadBytes(bytes, produced.fileName, produced.mime);
return { format: format, fileName: produced.fileName, bytes: bytes,
text: produced.text, downloaded: ok};
}
function saveExportToVFS(project, format, directory, opts) {
var dir = str(directory, '/home/user/music').replace(/\/+$/, '');
if (format === 'stems') {
var stems = renderStems(project, opts);
return stems.map(function (stem) {
var path = dir + '/' + stem.fileName;
saveToVFS(path, stem.bytes);
return path;
});
}
var produced = produceExport(project, format, opts);
var path = dir + '/' + produced.fileName;
saveToVFS(path, produced.bytes || utf8Encode(produced.text || ''));
return [path];
}
function exportBundle(project, opts) {
opts = opts || {};
var p = normalizeProject(project);
var bundle = {
name: p.name,
exportedAt: new Date().toISOString(),
midi: exportMIDI(p, opts),
abc: exportABC(p, opts),
musicxml: exportMusicXML(p, opts),
chordChart: exportChordChart(p, opts),
summary: projectSummary(p, opts),
json: exportProjectJSON(p, opts),
mp3Note: MP3_NOTE
};
if (opts.includeWav) bundle.wav = exportWAV(p, opts);
if (opts.includeStems) bundle.stems = renderStems(p, opts);
return bundle;
}
// ------------------------------------------------------------ 自我測試
function selfTest() {
var results = [];
function check(name, condition) {
results.push({ name: name, ok:!!condition});
return!!condition;
}
var project = {
app: 'kavalan-daw', version: 1, name: '自我測試', bpm: 120,
tempoMap: [{ beat: 0, bpm: 120}, { beat: 8, bpm: 90}],
timeSig: [4, 4],
tracks: [
{ id: 't1', name: '主旋律', type: 'midi',
instrument: { kind: 'piano', preset: 0, params: {}},
clips: [{ id: 'c1', startBeat: 0, lengthBeats: 4, loopCount: 2, muted: false,
notes: [
{ pitch: 60, start: 0, length: 1, velocity: 0.9},
{ pitch: 64, start: 1, length: 1, velocity: 0.8},
{ pitch: 67, start: 2, length: 2, velocity: 0.85}
]}],
volume: 0.8, pan: 0, mute: false, solo: false, effects: [], automation: {}},
{ id: 't2', name: '鼓組', type: 'drum',
instrument: { kind: 'drums', params: {}},
clips: [{ id: 'c2', startBeat: 0, lengthBeats: 4, loopCount: 1, muted: false,
notes: [
{ pitch: 36, start: 0, length: 0.25, velocity: 1},
{ pitch: 38, start: 1, length: 0.25, velocity: 0.9},
{ pitch: 42, start: 0.5, length: 0.25, velocity: 0.6}
]}],
volume: 0.9, pan: 0, mute: false, solo: false, effects: [], automation: {}}
],
buses: [], master: { volume: 0.9, pan: 0, effects: []}
};
var midi = exportMIDI(project);
check('MIDI 以 MThd 開頭', utf8Decode(midi.subarray(0, 4)) === 'MThd');
var imported = importMIDI(midi);
var importedNotes = expandProjectNotes(imported, { includeInaudible: true});
check('MIDI 往返音符數（6 旋律含循環 + 3 鼓）', importedNotes.length === 9);
check('MIDI 往返速度圖', imported.tempoMap.length === 2 &&
Math.abs(imported.tempoMap[1].bpm - 90) < 0.5);
var wav = encodeWAV({ left: new Float32Array([0, 0.5, -0.5, 0]),
right: new Float32Array([0, 0.25, -0.25, 0]), sampleRate: 44100, bitDepth: 16});
check('WAV 以 RIFF 開頭', utf8Decode(wav.subarray(0, 4)) === 'RIFF');
check('WAV 長度 = 44 + 4 幀 × 4 位元組', wav.length === 44 + 16);
var decoded = decodeWAV(wav);
check('WAV 解碼幀數', decoded.frames === 4 && decoded.sampleRate === 44100);
var rendered = renderOffline(project, { sampleRate: 22050, tailSeconds: 0.3});
check('離線渲染非靜音', rendered.peak > 0.01);
check('離線渲染有限值', rendered.left.every(function (v) { return isFinite(v);}));
check('ABC 含調號列', exportABC(project).indexOf('K:') >= 0);
check('MusicXML 含 score-partwise', exportMusicXML(project).indexOf('score-partwise') >= 0);
check('和弦譜含小節', exportChordChart(project).indexOf('小節') >= 0);
check('Base64 往返', base64ToText(textToBase64('WhiskyBoss 測試')) === 'WhiskyBoss 測試');
var passed = results.filter(function (r) { return r.ok;}).length;
return { passed: passed, total: results.length, ok: passed === results.length, results: results};
}

// ============================================================ 對外 API
KOS.daw.exporter = {
version: 1,
PPQ: PPQ,
MP3_NOTE: MP3_NOTE,
EXPORT_FORMATS: EXPORT_FORMATS,
// 專案工具
normalizeProject: normalizeProject,
validateProject: validateProject,
expandTrackNotes: expandTrackNotes,
expandProjectNotes: expandProjectNotes,
projectEndBeat: projectEndBeat,
projectDurationSeconds: projectDurationSeconds,
beatToSeconds: beatToSeconds,
secondsToBeat: secondsToBeat,
normalizeTempoMap: normalizeTempoMap,
bpmAtBeat: bpmAtBeat,
timeSignatureOf: timeSignatureOf,
beatsPerBar: beatsPerBar,
trackAudible: trackAudible,
automationPoints: automationPoints,
sampleAutomation: sampleAutomation,
// 音高／樂器對照
midiNoteName: midiNoteName,
noteNameToMidi: noteNameToMidi,
frequencyOfPitch: frequencyOfPitch,
pitchOfFrequency: pitchOfFrequency,
gmProgramForKind: gmProgramForKind,
kindForGmProgram: kindForGmProgram,
GM_PROGRAM_NAMES: GM_PROGRAM_NAMES,
isDrumTrack: isDrumTrack,
drumPitchForNote: drumPitchForNote,
drumNameForPitch: drumNameForPitch,
detectChord: detectChord,
detectKey: detectKey,
// MIDI
exportMIDI: exportMIDI,
importMIDI: importMIDI,
parseMIDI: parseMIDI,
encodeVLQ: encodeVLQ,
decodeVLQ: decodeVLQ,
// WAV
encodeWAV: encodeWAV,
decodeWAV: decodeWAV,
importWAV: decodeWAV,
wavToSample: wavToSample,
exportWAV: exportWAV,
exportMP3: exportMP3,
// 離線渲染
renderOffline: renderOffline,
renderOfflineAsync: renderOfflineAsync,
renderStems: renderStems,
exportStems: renderStems,
renderLoopRegion: renderLoopRegion,
exportLoopRegionWAV: exportLoopRegionWAV,
renderFallbackNote: renderFallbackNote,
renderFallbackDrum: renderFallbackDrum,
applyEffectChain: applyEffectChain,
// 緩衝分析
analyzeBuffer: analyzeBuffer,
normalizeBuffer: normalizeBuffer,
trimSilence: trimSilence,
applyFades: applyFades,
mixToMono: mixToMono,
gainBuffer: gainBuffer,
reverseBuffer: reverseBuffer,
resampleBuffer: resampleBuffer,
waveformPeaks: waveformPeaks,
fftMagnitudes: fftMagnitudes,
spectrumBands: spectrumBands,
// 樂譜／文字
exportABC: exportABC,
exportMusicXML: exportMusicXML,
exportChordChart: exportChordChart,
projectSummary: projectSummary,
summarizeProject: projectSummary,
exportProjectJSON: exportProjectJSON,
importProjectJSON: importProjectJSON,
exportBundle: exportBundle,
produceExport: produceExport,
// 檔案
bytesToBase64: bytesToBase64,
base64ToBytes: base64ToBytes,
textToBase64: textToBase64,
base64ToText: base64ToText,
bytesToDataURL: bytesToDataURL,
downloadBytes: downloadBytes,
downloadText: downloadText,
downloadExport: downloadExport,
saveToVFS: saveToVFS,
readFromVFS: readFromVFS,
saveExportToVFS: saveExportToVFS,
sanitizeFileName: sanitizeFileName,
mimeForFileName: mimeForFileName,
selfTest: selfTest
};
// 便利別名（其他 DAW 模組可直接呼叫）
KOS.daw.exportMIDI = exportMIDI;
KOS.daw.importMIDI = importMIDI;
KOS.daw.exportWAV = exportWAV;
KOS.daw.encodeWAV = encodeWAV;
KOS.daw.decodeWAV = decodeWAV;
KOS.daw.renderOffline = renderOffline;
KOS.daw.renderOfflineAsync = renderOfflineAsync;
KOS.daw.renderStems = renderStems;
KOS.daw.exportABC = exportABC;
KOS.daw.exportMusicXML = exportMusicXML;
})();
