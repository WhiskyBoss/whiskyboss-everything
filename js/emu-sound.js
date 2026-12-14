// WhiskyBoss 主機 KC-8 — 音效晶片（APU）與音樂追蹤器（Tracker）
// ============================================================
// 4 聲道：方波 x2（duty 12.5/25/50/75%）、三角波（32 步階）、
// 噪音（15-bit LFSR，長/短模式）。包絡、長度計數器、掃頻、
// 線性計數器、主音量、通道遮罩、一階濾波器。
//
// 本檔可在 Node vm 中 headless 載入（先載 emu-core.js）：
// 純取樣渲染 renderSamples() 不依賴 WebAudio，具決定性。
// WebAudio 輸出經 createAudioOutput()，無 AudioContext 時回 null。
//
// ------------------------------------------------------------
// 暫存器表 0xF010-0xF02F（本檔定義，遊戲/UI/組譯程式共用）
// ------------------------------------------------------------
// SQ1 方波1
//   F010 SQ1_FREQ_LO   W  週期 timer 低 8 位元
//   F011 SQ1_FREQ_HI   W  bit7 致能、bit6 重觸發（相位/包絡重啟）、
//                         bits2-0 週期高 3 位元（週期共 11 位元）
//   F012 SQ1_DUTY_VOL  W  bits7-6 duty、bit5 定音量(1)/包絡(0)、
//                         bit4 長度暫停+包絡循環、bits3-0 音量/包絡速率
//   F013 SQ1_SWEEP     W  bit7 掃頻致能、bits6-4 掃頻分頻、
//                         bit3 方向(1=週期變小/音高上升)、bits2-0 位移量
// SQ2 方波2：F014-F017 同上（SQ2_FREQ_LO/HI/DUTY_VOL/SWEEP）
// TRI 三角波
//   F018 TRI_FREQ_LO   W  週期低 8 位元
//   F019 TRI_FREQ_HI   W  bit7 致能、bit6 重觸發、bits2-0 週期高 3 位元
//   F01A TRI_LINEAR    W  bit7 控制旗標（同時暫停長度）、bits6-0 線性計數器重載值
// NOISE 噪音
//   F01B NOISE_PERIOD  W  bit7 短模式、bit6 重觸發、bits3-0 週期索引(0-15)
//   F01C NOISE_VOL     W  bit7 致能、bit5 定音量、bit4 長度暫停+包絡循環、
//                         bits3-0 音量/包絡速率
//   F01D NOISE_SWEEP   W  bit7 週期掃描致能、bit6 方向(1=索引變小/變尖)、
//                         bits5-3 速率（每 N 個半幀一步）、bits2-0 每步索引變化
// 全域
//   F01E MASTER_VOL    W  bit7 靜音、bits3-0 主音量(0-15)
//   F01F CHAN_ENABLE   W  bits3-0 通道遮罩（bit0 SQ1、bit1 SQ2、bit2 TRI、bit3 NOISE）
//                      R  狀態：bits3-0 各通道是否發聲中（長度/線性計數器未歸零）
// 長度計數器（寫入即載入，單位=半幀 tick；0=無限長）
//   F020 SQ1_LENGTH    W  全位元組計數
//   F021 SQ2_LENGTH    W
//   F022 TRI_LENGTH    W
//   F023 NOISE_LENGTH  W
// 包絡延伸（起始音量與起音速率；衰減速率在 DUTY_VOL/NOISE_VOL 低 4 位元）
//   F024 SQ1_ENV       W  bits7-4 起始音量、bits3-0 起音速率(0=立即)
//   F025 SQ2_ENV       W
//   F026 TRI_VOL       W  bits3-0 三角波音量縮放(0-15，預設 15)
//   F027 NOISE_ENV     W  bits7-4 起始音量、bits3-0 起音速率
// 幀計數器 / 微調 / 雜項
//   F028 FRAME_CTRL    W  bit7 五步模式(1)/四步模式(0)、bit6 中斷抑制（保留）；
//                         寫入重置幀序列
//   F029 SQ1_DETUNE    W  有號微調，單位 cent（-128..127）
//   F02A SQ2_DETUNE    W
//   F02B TRI_DETUNE    W
//   F02C NOISE_SEED_LO W  LFSR 種子低 8 位元（寫入重新播種）
//   F02D NOISE_SEED_HI W  bits6-0 種子高 7 位元；R 回傳 LFSR 高位元組
//   F02E FILTER        W  bit7 低通致能、bits6-4 低通截止檔位、
//                         bit3 高通致能、bits2-0 高通截止檔位
//   F02F CHIP_ID       R  固定回傳 0x4B（'K'）；W bit0 測試音（SQ1 440Hz）
//
// 頻率公式：方波 Hz = CPU_CLOCK / (16 * (period+1))
//           三角 Hz = CPU_CLOCK / (32 * (period+1))（同週期低八度，經典作法）
//           噪音 LFSR 時脈 = CPU_CLOCK / NOISE_PERIODS[index]
// CPU_CLOCK = 1789773。
//
// 時序分工（重要，避免重複推進）：
//   apu.step(cycles)      控制速率：幀計數器 -> 包絡/線性(四分之一幀)、
//                         長度/掃頻(半幀)。主機模擬迴圈每幀呼叫一次即可。
//   apu.renderSamples()   音訊速率：推進相位與 LFSR 並混音，不推進幀計數器。
//   apu.stepFrame()       便利函式：updateSfx() + step(29780)，獨立使用時用。
//   Tracker player.stepFrame() 預設 driveApu:true，會自行 step 一幀並更新 SFX；
//                         若由主機迴圈驅動，傳 {driveApu:false}。
//   createAudioOutput()   預設不推進幀計數器；獨立播放傳 {driveTiming:true}。
//
// 友善偏差（與經典晶片不同，方便直接戳暫存器）：
//   重觸發時若長度計數器為 0，自動視為無限長；三角波線性計數器為 0 時
//   自動重載 127。也就是只寫頻率+duty/音量+致能就能出聲。
// ============================================================
(function (global) {
  'use strict';
  var KOS = global.KOS = global.KOS || {};
  var emu = KOS.emu = KOS.emu || {};

  /* ============================================================
   * 常數與音高工具
   * ============================================================ */
  var CPU_CLOCK = 1789773;
  var CYCLES_PER_FRAME = emu.CYCLES_PER_FRAME || 29780;
  var SOUND_START = (emu.IO && emu.IO.SOUND_START) || 0xF010;
  var SOUND_END = (emu.IO && emu.IO.SOUND_END) || 0xF02F;

  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var NOTE_NAMES_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  var DUTY_CYCLES = [0.125, 0.25, 0.5, 0.75];
  var DUTY_NAMES = ['12.5%', '25%', '50%', '75%'];
  // 噪音週期表（CPU 週期數），索引越大聲音越低沉
  var NOISE_PERIODS = [4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068];
  // 三角波 32 步階序列（15..0,0..15）
  var TRIANGLE_STEPS = [
    15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0,
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15
  ];
  // 經典長度計數器索引表（供組譯遊戲換算；本晶片長度暫存器直接吃 tick 數）
  var LENGTH_TABLE = [
    10, 254, 20, 2, 40, 4, 80, 6, 160, 8, 60, 10, 14, 12, 26, 14,
    12, 16, 24, 18, 48, 20, 96, 22, 192, 24, 72, 26, 16, 28, 32, 30
  ];
  var CHANNEL_NAMES = ['sq1', 'sq2', 'tri', 'noise'];
  var CHANNEL_LABELS = ['方波 1', '方波 2', '三角波', '噪音'];
  var CHANNEL_TYPES = ['square', 'square', 'triangle', 'noise'];

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function clampInt(v, lo, hi) { return clamp(Math.round(v) || 0, lo, hi); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  function midiToFreq(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }
  function freqToMidi(freq) {
    if (!(freq > 0)) return -1;
    return 69 + 12 * (Math.log(freq / 440) / Math.LN2);
  }
  function midiToName(midi, flat) {
    if (!isNum(midi) || midi < 0 || midi > 127) return '---';
    var m = Math.round(midi);
    var names = flat ? NOTE_NAMES_FLAT : NOTE_NAMES;
    return names[m % 12] + (Math.floor(m / 12) - 1);
  }
  // 解析 "C#5" / "Db4" / "a-1" / "C"（預設八度 4）-> MIDI，失敗回 -1
  function nameToMidi(name) {
    if (isNum(name)) return clampInt(name, 0, 127);
    if (typeof name !== 'string') return -1;
    var s = name.trim();
    if (!s) return -1;
    var m = /^([A-Ga-g])([#b]?)(-?\d+)?$/.exec(s);
    if (!m) return -1;
    var base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1].toUpperCase()];
    if (m[2] === '#') base += 1;
    if (m[2] === 'b') base -= 1;
    var octave = m[3] !== undefined ? parseInt(m[3], 10) : 4;
    var midi = (octave + 1) * 12 + base;
    return (midi >= 0 && midi <= 127) ? midi : -1;
  }
  function isBlackKey(midi) {
    var pc = ((Math.round(midi) % 12) + 12) % 12;
    return pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;
  }
  function centsBetween(freqA, freqB) {
    if (!(freqA > 0) || !(freqB > 0)) return 0;
    return 1200 * (Math.log(freqB / freqA) / Math.LN2);
  }

  // type: 'square'（預設）或 'triangle'（除數 32）或通道索引 0-3
  function dividerFor(type) {
    if (type === 'triangle' || type === 2) return 32;
    return 16;
  }
  function freqToPeriod(freq, type) {
    if (!(freq > 0)) return 0x7FF;
    var p = Math.round(CPU_CLOCK / (dividerFor(type) * freq) - 1);
    return clamp(p, 0, 0x7FF);
  }
  function periodToFreq(period, type) {
    period = clamp(Math.round(period) || 0, 0, 0x7FF);
    return CPU_CLOCK / (dividerFor(type) * (period + 1));
  }
  function noteToPeriod(midi, type) {
    return freqToPeriod(midiToFreq(clamp(midi, 0, 127)), type);
  }
  function periodToNote(period, type) {
    return freqToMidi(periodToFreq(period, type));
  }
  // 噪音通道：音高映射到週期索引（高音=小索引=尖銳，低音=大索引=低沉）
  function noteToNoiseIndex(midi) {
    return clampInt(Math.round((96 - clamp(midi, 0, 127)) / 4), 0, 15);
  }
  function noiseIndexToFreq(index) {
    return CPU_CLOCK / NOISE_PERIODS[clampInt(index, 0, 15)];
  }
  function resolveChannel(channel) {
    if (isNum(channel)) {
      var n = Math.round(channel);
      return (n >= 0 && n <= 3) ? n : -1;
    }
    if (typeof channel === 'string') {
      var s = channel.toLowerCase();
      var aliases = {
        sq1: 0, square1: 0, pulse1: 0, sq2: 1, square2: 1, pulse2: 1,
        tri: 2, triangle: 2, noise: 3, drum: 3
      };
      if (s in aliases) return aliases[s];
    }
    return -1;
  }

  // 預算音高表（UI 與 tracker 快速查表）
  var PERIOD_TABLE_SQUARE = [];
  var PERIOD_TABLE_TRIANGLE = [];
  var FREQ_TABLE = [];
  for (var ni = 0; ni < 128; ni++) {
    FREQ_TABLE.push(midiToFreq(ni));
    PERIOD_TABLE_SQUARE.push(noteToPeriod(ni, 'square'));
    PERIOD_TABLE_TRIANGLE.push(noteToPeriod(ni, 'triangle'));
  }

  /* ============================================================
   * 暫存器定義表（除錯器/UI 顯示用）
   * ============================================================ */
  var REG_DEFS = [
    ['SQ1_FREQ_LO', '方波1 週期低位元組', 'W'],
    ['SQ1_FREQ_HI', '方波1 致能/重觸發/週期高3位元', 'W'],
    ['SQ1_DUTY_VOL', '方波1 duty/定音量/暫停/音量', 'W'],
    ['SQ1_SWEEP', '方波1 掃頻', 'W'],
    ['SQ2_FREQ_LO', '方波2 週期低位元組', 'W'],
    ['SQ2_FREQ_HI', '方波2 致能/重觸發/週期高3位元', 'W'],
    ['SQ2_DUTY_VOL', '方波2 duty/定音量/暫停/音量', 'W'],
    ['SQ2_SWEEP', '方波2 掃頻', 'W'],
    ['TRI_FREQ_LO', '三角波 週期低位元組', 'W'],
    ['TRI_FREQ_HI', '三角波 致能/重觸發/週期高3位元', 'W'],
    ['TRI_LINEAR', '三角波 線性計數器', 'W'],
    ['NOISE_PERIOD', '噪音 模式/重觸發/週期索引', 'W'],
    ['NOISE_VOL', '噪音 致能/定音量/暫停/音量', 'W'],
    ['NOISE_SWEEP', '噪音 週期掃描', 'W'],
    ['MASTER_VOL', '主音量/靜音', 'W'],
    ['CHAN_ENABLE', '通道遮罩(W)/發聲狀態(R)', 'RW'],
    ['SQ1_LENGTH', '方波1 長度計數器（半幀 tick，0=無限）', 'W'],
    ['SQ2_LENGTH', '方波2 長度計數器', 'W'],
    ['TRI_LENGTH', '三角波 長度計數器', 'W'],
    ['NOISE_LENGTH', '噪音 長度計數器', 'W'],
    ['SQ1_ENV', '方波1 包絡起始音量/起音速率', 'W'],
    ['SQ2_ENV', '方波2 包絡起始音量/起音速率', 'W'],
    ['TRI_VOL', '三角波 音量縮放', 'W'],
    ['NOISE_ENV', '噪音 包絡起始音量/起音速率', 'W'],
    ['FRAME_CTRL', '幀計數器模式', 'W'],
    ['SQ1_DETUNE', '方波1 微調（cent，有號）', 'W'],
    ['SQ2_DETUNE', '方波2 微調（cent，有號）', 'W'],
    ['TRI_DETUNE', '三角波 微調（cent，有號）', 'W'],
    ['NOISE_SEED_LO', '噪音 LFSR 種子低位元組', 'W'],
    ['NOISE_SEED_HI', '噪音 LFSR 種子高位元(R 讀 LFSR)', 'RW'],
    ['FILTER', '低通/高通濾波器', 'W'],
    ['CHIP_ID', '晶片 ID（R=0x4B）/測試音(W)', 'RW']
  ];
  var REGISTERS = REG_DEFS.map(function (d, i) {
    return { addr: SOUND_START + i, index: i, name: d[0], desc: d[1], access: d[2] };
  });
  var REG_BY_NAME = {};
  REGISTERS.forEach(function (r) { REG_BY_NAME[r.name] = r.addr; });

  function describeReg(addr) {
    var idx = regIndex(addr);
    if (idx < 0) return null;
    var r = REGISTERS[idx];
    return {
      addr: r.addr, index: idx, name: r.name, desc: r.desc, access: r.access,
      hex: '$' + r.addr.toString(16).toUpperCase()
    };
  }
  function regIndex(addr) {
    if (!isNum(addr)) return -1;
    addr = Math.round(addr);
    if (addr >= SOUND_START && addr <= SOUND_END) return addr - SOUND_START;
    if (addr >= 0 && addr <= 0x1F) return addr;
    return -1;
  }

  /* ============================================================
   * 通道狀態建構
   * ============================================================ */
  function makeEnvelopeFields(ch) {
    ch.constantVolume = true;
    ch.haltLength = false;      // 同時是包絡循環旗標
    ch.volume = 0;              // 定音量值 / 包絡衰減速率
    ch.envStart = 15;
    ch.envAttack = 0;           // 0=立即到起始音量
    ch.envLevel = 0;
    ch.envDivider = 0;
    ch.envAttacking = false;
    ch.length = 0;
    ch.lengthInfinite = true;
    ch.lengthLoaded = false;
    return ch;
  }
  function makeSquare(id) {
    return makeEnvelopeFields({
      type: 'square', id: id, enabled: false, period: 0x7FF, duty: 2,
      phase: 0, detune: 0, baseNote: -1, level: 0,
      sweepEnabled: false, sweepPeriod: 0, sweepNegate: false, sweepShift: 0,
      sweepDivider: 0, sweepReload: false, sweepMuted: false
    });
  }
  function makeTriangle() {
    return makeEnvelopeFields({
      type: 'triangle', id: 2, enabled: false, period: 0x7FF,
      phase: 0, detune: 0, baseNote: -1, level: 0, volScale: 15,
      linearCounter: 0, linearReloadValue: 127, linearControl: true,
      linearReloadFlag: false
    });
  }
  function makeNoise() {
    return makeEnvelopeFields({
      type: 'noise', id: 3, enabled: false, periodIndex: 8, shortMode: false,
      lfsr: 1, clockAcc: 0, outputBit: 0, baseNote: -1, level: 0,
      sweepEnabled: false, sweepDirection: 0, sweepRate: 0, sweepStep: 0,
      sweepCounter: 0
    });
  }
  function makeChannels() {
    return [makeSquare(0), makeSquare(1), makeTriangle(), makeNoise()];
  }

  function restartEnvelope(ch) {
    ch.envDivider = ch.volume; // 衰減/起音分頻以 volume 欄位為速率
    if (ch.envAttack > 0 && !ch.constantVolume) {
      ch.envLevel = 0;
      ch.envAttacking = true;
    } else {
      ch.envLevel = ch.envStart;
      ch.envAttacking = false;
    }
  }
  function clockEnvelope(ch) {
    if (ch.envDivider > 0) { ch.envDivider--; return; }
    ch.envDivider = ch.volume;
    if (ch.envAttacking) {
      var stepUp = Math.max(1, Math.round(ch.envStart / Math.max(1, ch.envAttack)));
      ch.envLevel += stepUp;
      if (ch.envLevel >= ch.envStart) {
        ch.envLevel = ch.envStart;
        ch.envAttacking = false;
      }
      return;
    }
    if (ch.envLevel > 0) {
      ch.envLevel--;
    } else if (ch.haltLength) {
      ch.envLevel = ch.envStart; // 循環包絡
    }
  }
  function clockLength(ch) {
    if (!ch.haltLength && !ch.lengthInfinite && ch.length > 0) ch.length--;
  }
  function lengthActive(ch) {
    return ch.lengthInfinite || ch.length > 0;
  }
  function effectiveVolume(ch) {
    if (!lengthActive(ch)) return 0;
    return ch.constantVolume ? ch.volume : ch.envLevel;
  }
  function sweepTarget(ch) {
    var delta = ch.period >> ch.sweepShift;
    if (ch.sweepNegate) {
      // SQ1 用一補數、SQ2 用二補數（經典差異）
      delta = (ch.id === 0) ? -(delta + 1) : -delta;
    }
    return ch.period + delta;
  }
  function clockSweep(ch) {
    if (ch.sweepReload) {
      ch.sweepDivider = ch.sweepPeriod;
      ch.sweepReload = false;
    } else if (ch.sweepDivider > 0) {
      ch.sweepDivider--;
    } else {
      ch.sweepDivider = ch.sweepPeriod;
      if (ch.sweepEnabled && ch.sweepShift > 0) {
        var target = sweepTarget(ch);
        if (target >= 0 && target <= 0x7FF && ch.period >= 8) {
          ch.period = target;
        }
      }
    }
    ch.sweepMuted = ch.sweepEnabled && ch.sweepShift > 0 &&
      (ch.period < 8 || sweepTarget(ch) > 0x7FF);
  }
  function clockLinear(tri) {
    if (tri.linearReloadFlag) {
      tri.linearCounter = tri.linearReloadValue;
    } else if (tri.linearCounter > 0) {
      tri.linearCounter--;
    }
    if (!tri.linearControl) tri.linearReloadFlag = false;
  }
  function clockNoiseSweep(noise) {
    if (!noise.sweepEnabled || noise.sweepStep === 0) return;
    noise.sweepCounter++;
    if (noise.sweepCounter <= noise.sweepRate) return;
    noise.sweepCounter = 0;
    var delta = noise.sweepStep * (noise.sweepDirection ? -1 : 1);
    noise.periodIndex = clamp(noise.periodIndex + delta, 0, 15);
  }
  function clockLfsr(noise) {
    var tap = noise.shortMode ? 6 : 1;
    var feedback = ((noise.lfsr & 1) ^ ((noise.lfsr >> tap) & 1)) & 1;
    noise.lfsr = (noise.lfsr >> 1) | (feedback << 14);
    noise.outputBit = noise.lfsr & 1;
  }

  /* ============================================================
   * APU 本體
   * ============================================================ */
  var FRAME_STEPS_4 = [
    { at: 7457, quarter: true, half: false },
    { at: 14913, quarter: true, half: true },
    { at: 22371, quarter: true, half: false },
    { at: 29829, quarter: true, half: true }
  ];
  var FRAME_STEPS_5 = [
    { at: 7457, quarter: true, half: false },
    { at: 14913, quarter: true, half: true },
    { at: 22371, quarter: true, half: false },
    { at: 29829, quarter: false, half: false },
    { at: 37281, quarter: true, half: true }
  ];

  function createApu(opts) {
    opts = opts || {};
    var channels = makeChannels();
    var regs = new Uint8Array(32);
    var masterVolume = 15;
    var muted = false;
    var chanMask = 0x0F;
    var frameMode5 = false;
    var frameCycle = 0;       // 目前幀序列內已走週期
    var frameStepIdx = 0;
    var totalCycles = 0;
    var totalSamples = 0;
    var filter = { lpOn: false, lpStep: 0, hpOn: false, hpStep: 0, lpState: 0, hpState: 0, hpPrev: 0 };
    var scope = new Float32Array(2048);
    var scopePos = 0;
    var sfxActive = [];
    var sfxNextId = 1;
    var testTone = false;

    function chanAudible(i) {
      var ch = channels[i];
      if (!ch.enabled) return false;
      if (!(chanMask & (1 << i))) return false;
      if (!lengthActive(ch)) return false;
      if (ch.type === 'square' && ch.sweepMuted) return false;
      if (ch.type === 'triangle' && ch.linearCounter <= 0) return false;
      return true;
    }
    function chanFreq(i) {
      var ch = channels[i];
      if (ch.type === 'noise') return noiseIndexToFreq(ch.periodIndex);
      var f = periodToFreq(ch.period, ch.type);
      if (ch.detune) f *= Math.pow(2, ch.detune / 1200);
      return f;
    }

    function retrigger(i) {
      var ch = channels[i];
      if (ch.type === 'square' || ch.type === 'triangle') ch.phase = 0;
      if (ch.type === 'triangle') {
        ch.linearReloadFlag = true;
        if (ch.linearCounter <= 0 && ch.linearReloadValue <= 0) {
          ch.linearReloadValue = 127;
          ch.linearControl = true;
        }
        ch.linearCounter = ch.linearReloadValue;
      }
      if (ch.type === 'square') {
        ch.sweepDivider = ch.sweepPeriod;
        ch.sweepReload = false;
        ch.sweepMuted = ch.sweepEnabled && ch.sweepShift > 0 &&
          (ch.period < 8 || sweepTarget(ch) > 0x7FF);
      }
      if (ch.length <= 0) ch.lengthInfinite = true; // 友善偏差，見檔頭
      restartEnvelope(ch);
    }

    function writeDutyVol(ch, val) {
      if (ch.type === 'square') ch.duty = (val >> 6) & 3;
      ch.constantVolume = !!(val & 0x20);
      ch.haltLength = !!(val & 0x10);
      ch.volume = val & 0x0F;
      if (ch.type === 'triangle') ch.linearControl = ch.haltLength;
    }
    function writeEnvReg(ch, val) {
      ch.envStart = (val >> 4) & 0x0F;
      ch.envAttack = val & 0x0F;
    }
    function writeLength(ch, val) {
      ch.length = val & 0xFF;
      ch.lengthInfinite = (ch.length === 0);
      ch.lengthLoaded = true;
    }

    function writeReg(addr, val) {
      var idx = regIndex(addr);
      if (idx < 0) return false;
      val = (Math.round(val) || 0) & 0xFF;
      regs[idx] = val;
      var sq1 = channels[0], sq2 = channels[1], tri = channels[2], noise = channels[3];
      switch (idx) {
        case 0x00: sq1.period = (sq1.period & 0x700) | val; break;
        case 0x01:
          sq1.period = (sq1.period & 0xFF) | ((val & 7) << 8);
          sq1.enabled = !!(val & 0x80);
          if (val & 0x40) retrigger(0);
          break;
        case 0x02: writeDutyVol(sq1, val); break;
        case 0x03:
          sq1.sweepEnabled = !!(val & 0x80);
          sq1.sweepPeriod = (val >> 4) & 7;
          sq1.sweepNegate = !!(val & 0x08);
          sq1.sweepShift = val & 7;
          sq1.sweepReload = true;
          break;
        case 0x04: sq2.period = (sq2.period & 0x700) | val; break;
        case 0x05:
          sq2.period = (sq2.period & 0xFF) | ((val & 7) << 8);
          sq2.enabled = !!(val & 0x80);
          if (val & 0x40) retrigger(1);
          break;
        case 0x06: writeDutyVol(sq2, val); break;
        case 0x07:
          sq2.sweepEnabled = !!(val & 0x80);
          sq2.sweepPeriod = (val >> 4) & 7;
          sq2.sweepNegate = !!(val & 0x08);
          sq2.sweepShift = val & 7;
          sq2.sweepReload = true;
          break;
        case 0x08: tri.period = (tri.period & 0x700) | val; break;
        case 0x09:
          tri.period = (tri.period & 0xFF) | ((val & 7) << 8);
          tri.enabled = !!(val & 0x80);
          if (val & 0x40) retrigger(2);
          break;
        case 0x0A:
          tri.linearControl = !!(val & 0x80);
          tri.haltLength = tri.linearControl;
          tri.linearReloadValue = val & 0x7F;
          break;
        case 0x0B:
          noise.shortMode = !!(val & 0x80);
          noise.periodIndex = val & 0x0F;
          if (val & 0x40) retrigger(3);
          break;
        case 0x0C:
          noise.enabled = !!(val & 0x80);
          writeDutyVol(noise, val & 0x3F);
          break;
        case 0x0D:
          noise.sweepEnabled = !!(val & 0x80);
          noise.sweepDirection = (val >> 6) & 1;
          noise.sweepRate = (val >> 3) & 7;
          noise.sweepStep = val & 7;
          noise.sweepCounter = 0;
          break;
        case 0x0E:
          muted = !!(val & 0x80);
          masterVolume = val & 0x0F;
          break;
        case 0x0F: chanMask = val & 0x0F; break;
        case 0x10: writeLength(sq1, val); break;
        case 0x11: writeLength(sq2, val); break;
        case 0x12: writeLength(tri, val); break;
        case 0x13: writeLength(noise, val); break;
        case 0x14: writeEnvReg(sq1, val); break;
        case 0x15: writeEnvReg(sq2, val); break;
        case 0x16: tri.volScale = val & 0x0F; break;
        case 0x17: writeEnvReg(noise, val); break;
        case 0x18:
          frameMode5 = !!(val & 0x80);
          frameCycle = 0;
          frameStepIdx = 0;
          break;
        case 0x19: sq1.detune = val >= 128 ? val - 256 : val; break;
        case 0x1A: sq2.detune = val >= 128 ? val - 256 : val; break;
        case 0x1B: tri.detune = val >= 128 ? val - 256 : val; break;
        case 0x1C:
          noise.lfsr = ((noise.lfsr & 0x7F00) | val) & 0x7FFF;
          if (noise.lfsr === 0) noise.lfsr = 1;
          break;
        case 0x1D:
          noise.lfsr = ((noise.lfsr & 0x00FF) | ((val & 0x7F) << 8)) & 0x7FFF;
          if (noise.lfsr === 0) noise.lfsr = 1;
          break;
        case 0x1E:
          filter.lpOn = !!(val & 0x80);
          filter.lpStep = (val >> 4) & 7;
          filter.hpOn = !!(val & 0x08);
          filter.hpStep = val & 7;
          break;
        case 0x1F:
          testTone = !!(val & 1);
          if (testTone) noteOn(0, 69, 10, { duty: 2 });
          else noteOff(0);
          break;
      }
      return true;
    }

    function getStatus() {
      var s = 0;
      for (var i = 0; i < 4; i++) if (chanAudible(i)) s |= (1 << i);
      if (frameMode5) s |= 0x80;
      return s;
    }
    function readReg(addr) {
      var idx = regIndex(addr);
      if (idx < 0) return 0xFF;
      if (idx === 0x0F) return getStatus();
      if (idx === 0x1F) return 0x4B;
      if (idx === 0x1D) return (channels[3].lfsr >> 8) & 0x7F;
      return regs[idx];
    }

    function clockQuarter() {
      clockEnvelope(channels[0]);
      clockEnvelope(channels[1]);
      clockEnvelope(channels[3]);
      clockLinear(channels[2]);
    }
    function clockHalf() {
      for (var i = 0; i < 4; i++) clockLength(channels[i]);
      clockSweep(channels[0]);
      clockSweep(channels[1]);
      clockNoiseSweep(channels[3]);
    }
    // 推進幀計數器；回傳本次觸發的 {quarter, half} 次數
    function step(cycles) {
      cycles = Math.max(0, Math.round(cycles) || 0);
      var result = { quarter: 0, half: 0 };
      var steps = frameMode5 ? FRAME_STEPS_5 : FRAME_STEPS_4;
      var frameLen = steps[steps.length - 1].at;
      var remaining = cycles;
      totalCycles += cycles;
      while (remaining > 0) {
        var nextAt = steps[frameStepIdx].at;
        var until = nextAt - frameCycle;
        if (remaining < until) {
          frameCycle += remaining;
          remaining = 0;
        } else {
          remaining -= until;
          frameCycle = nextAt;
          var ev = steps[frameStepIdx];
          if (ev.quarter) { clockQuarter(); result.quarter++; }
          if (ev.half) { clockHalf(); result.half++; }
          frameStepIdx++;
          if (frameStepIdx >= steps.length) {
            frameStepIdx = 0;
            frameCycle = 0;
          }
          if (remaining === 0 && frameCycle >= frameLen) frameCycle = 0;
        }
      }
      return result;
    }

    /* ---------- 取樣渲染 ---------- */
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
    function squareSample(ch, sampleRate) {
      var freq = chanFreq(ch.id);
      var dt = freq / sampleRate;
      var duty = DUTY_CYCLES[ch.duty];
      var v = ch.phase < duty ? 1 : -1;
      // polyBLEP 抗鋸齒：修正 0 與 duty 兩個邊緣
      v += polyBlep(ch.phase, dt);
      var shifted = ch.phase - duty;
      if (shifted < 0) shifted += 1;
      v -= polyBlep(shifted, dt);
      ch.phase += dt;
      if (ch.phase >= 1) ch.phase -= Math.floor(ch.phase);
      return v;
    }
    function triangleSample(ch, sampleRate) {
      var freq = chanFreq(2);
      var idx = Math.floor(ch.phase * 32) & 31;
      var v = (TRIANGLE_STEPS[idx] / 15) * 2 - 1;
      ch.phase += freq / sampleRate;
      if (ch.phase >= 1) ch.phase -= Math.floor(ch.phase);
      return v;
    }
    function noiseSample(ch, sampleRate) {
      var rate = noiseIndexToFreq(ch.periodIndex);
      ch.clockAcc += rate / sampleRate;
      var guard = 0;
      while (ch.clockAcc >= 1 && guard < 64) {
        ch.clockAcc -= 1;
        clockLfsr(ch);
        guard++;
      }
      if (ch.clockAcc >= 1) ch.clockAcc = 0;
      return ch.outputBit ? -1 : 1;
    }
    function applyFilter(x, sampleRate) {
      var y = x;
      if (filter.hpOn) {
        // 一階高通，檔位越高截止頻率越高
        var hpCut = 40 * Math.pow(2, filter.hpStep);
        var rc = 1 / (2 * Math.PI * hpCut);
        var alpha = rc / (rc + 1 / sampleRate);
        var out = alpha * (filter.hpState + y - filter.hpPrev);
        filter.hpPrev = y;
        filter.hpState = out;
        y = out;
      }
      if (filter.lpOn) {
        var lpCut = 16000 / Math.pow(2, filter.lpStep);
        var a = 1 - Math.exp(-2 * Math.PI * lpCut / sampleRate);
        filter.lpState += a * (y - filter.lpState);
        y = filter.lpState;
      }
      return y;
    }
    function softClip(x) {
      // 單調軟削波，保留零交越位置
      return Math.tanh(x * 1.15) / Math.tanh(1.15);
    }

    var CHAN_GAIN = [0.24, 0.24, 0.30, 0.20];
    function renderSamples(count, sampleRate) {
      count = Math.max(0, Math.round(count) || 0);
      sampleRate = isNum(sampleRate) && sampleRate > 0 ? sampleRate : 44100;
      var out = new Float32Array(count);
      var master = muted ? 0 : (masterVolume / 15);
      var audible = [chanAudible(0), chanAudible(1), chanAudible(2), chanAudible(3)];
      var vols = [
        effectiveVolume(channels[0]) / 15,
        effectiveVolume(channels[1]) / 15,
        channels[2].volScale / 15,
        effectiveVolume(channels[3]) / 15
      ];
      for (var n = 0; n < count; n++) {
        var mix = 0;
        for (var i = 0; i < 4; i++) {
          var ch = channels[i];
          var s = 0;
          if (audible[i] && vols[i] > 0) {
            if (i < 2) s = squareSample(ch, sampleRate);
            else if (i === 2) s = triangleSample(ch, sampleRate);
            else s = noiseSample(ch, sampleRate);
            s *= vols[i] * CHAN_GAIN[i];
            mix += s;
          } else if (i < 2 && ch.enabled) {
            // 靜音但致能時仍推進相位，避免重新出聲時相位跳變
            ch.phase += chanFreq(i) / sampleRate;
            if (ch.phase >= 1) ch.phase -= Math.floor(ch.phase);
          }
          var a = Math.abs(s);
          ch.level = a > ch.level ? a : ch.level * 0.9995;
        }
        var y = softClip(applyFilter(mix, sampleRate)) * master;
        out[n] = clamp(y, -1, 1);
        scope[scopePos] = out[n];
        scopePos = (scopePos + 1) & 2047;
      }
      totalSamples += count;
      return out;
    }
    function renderSeconds(seconds, sampleRate) {
      sampleRate = sampleRate || 44100;
      return renderSamples(Math.round(seconds * sampleRate), sampleRate);
    }
    // 交錯立體聲；pan 為 [sq1,sq2,tri,noise] 各 -1..1，預設微分離
    function renderStereo(count, sampleRate, pan) {
      pan = pan || [-0.25, 0.25, 0, 0.1];
      var mono = renderSamples(count, sampleRate);
      var out = new Float32Array(count * 2);
      // 注意：此簡化版以單聲道混音加寬，精確分軌請用 renderChannel
      for (var i = 0; i < count; i++) {
        out[i * 2] = mono[i] * 0.95;
        out[i * 2 + 1] = mono[i] * 0.95;
      }
      return out;
    }
    // 只渲染單一通道（分軌匯出/分析用），會推進該通道相位
    function renderChannel(channel, count, sampleRate) {
      var idx = resolveChannel(channel);
      var savedMask = chanMask;
      if (idx >= 0) chanMask = (1 << idx);
      var out = renderSamples(count, sampleRate);
      chanMask = savedMask;
      return out;
    }

    /* ---------- 高階音符 API ---------- */
    function noteOn(channel, midi, volume, opts) {
      var idx = resolveChannel(channel);
      if (idx < 0) return -1;
      if (volume && typeof volume === 'object') { opts = volume; volume = undefined; }
      opts = opts || {};
      if (typeof midi === 'string') midi = nameToMidi(midi);
      midi = clampInt(isNum(midi) ? midi : 69, 0, 127);
      volume = volume === undefined ? 12 : clampInt(volume, 0, 15);
      var ch = channels[idx];
      ch.baseNote = midi;
      var useEnv = !!opts.envelope;
      var halt = opts.loop || opts.halt ? 0x10 : 0;
      if (opts.length !== undefined) {
        writeReg(SOUND_START + 0x10 + idx, clampInt(opts.length, 0, 255));
      }
      if (opts.startVolume !== undefined || opts.attack !== undefined) {
        var envRegIdx = idx === 2 ? -1 : (idx === 3 ? 0x17 : 0x14 + idx);
        if (envRegIdx >= 0) {
          writeReg(SOUND_START + envRegIdx,
            ((clampInt(opts.startVolume === undefined ? 15 : opts.startVolume, 0, 15)) << 4) |
            clampInt(opts.attack || 0, 0, 15));
        }
      }
      if (opts.detune !== undefined && idx < 3) {
        writeReg(SOUND_START + 0x19 + idx, clampInt(opts.detune, -128, 127) & 0xFF);
      }
      if (idx < 2) {
        var duty = opts.duty === undefined ? ch.duty : clampInt(opts.duty, 0, 3);
        var volField = useEnv ? clampInt(opts.decay === undefined ? 3 : opts.decay, 0, 15) : volume;
        writeReg(SOUND_START + idx * 4 + 2,
          (duty << 6) | (useEnv ? 0 : 0x20) | halt | volField);
        if (opts.sweep) writeSweep(idx, opts.sweep);
        var period = opts.period !== undefined
          ? clampInt(opts.period, 0, 0x7FF) : noteToPeriod(midi, 'square');
        writeReg(SOUND_START + idx * 4, period & 0xFF);
        writeReg(SOUND_START + idx * 4 + 1, 0xC0 | ((period >> 8) & 7));
        return period;
      }
      if (idx === 2) {
        writeReg(SOUND_START + 0x16, volume);
        var linear = opts.linear === undefined ? 127 : clampInt(opts.linear, 0, 127);
        writeReg(SOUND_START + 0x0A, 0x80 | linear);
        var tPeriod = opts.period !== undefined
          ? clampInt(opts.period, 0, 0x7FF) : noteToPeriod(midi, 'triangle');
        writeReg(SOUND_START + 0x08, tPeriod & 0xFF);
        writeReg(SOUND_START + 0x09, 0xC0 | ((tPeriod >> 8) & 7));
        return tPeriod;
      }
      // noise
      var nIndex = opts.periodIndex !== undefined
        ? clampInt(opts.periodIndex, 0, 15) : noteToNoiseIndex(midi);
      var nVolField = useEnv ? clampInt(opts.decay === undefined ? 3 : opts.decay, 0, 15) : volume;
      writeReg(SOUND_START + 0x0C, 0x80 | (useEnv ? 0 : 0x20) | halt | nVolField);
      writeReg(SOUND_START + 0x0B,
        (opts.shortMode ? 0x80 : 0) | 0x40 | nIndex);
      return nIndex;
    }
    function writeSweep(idx, sweep) {
      if (idx > 1) return false;
      var val = (sweep.enabled === false ? 0 : 0x80) |
        (clampInt(sweep.period || 0, 0, 7) << 4) |
        (sweep.negate ? 0x08 : 0) |
        clampInt(sweep.shift || 0, 0, 7);
      return writeReg(SOUND_START + idx * 4 + 3, val);
    }
    function noteOff(channel) {
      var idx = resolveChannel(channel);
      if (idx < 0) return false;
      var ch = channels[idx];
      ch.enabled = false;
      ch.baseNote = -1;
      ch.length = 0;
      ch.lengthInfinite = false;
      if (idx < 2) regs[idx * 4 + 1] &= 0x7F;
      else if (idx === 2) regs[0x09] &= 0x7F;
      else regs[0x0C] &= 0x7F;
      return true;
    }
    function allNotesOff() {
      for (var i = 0; i < 4; i++) noteOff(i);
    }
    function setPeriod(channel, period, restart) {
      var idx = resolveChannel(channel);
      if (idx < 0 || idx === 3) return false;
      period = clampInt(period, 0, 0x7FF);
      var base = idx < 2 ? idx * 4 : 0x08;
      writeReg(SOUND_START + base, period & 0xFF);
      writeReg(SOUND_START + base + 1,
        0x80 | (restart ? 0x40 : 0) | ((period >> 8) & 7));
      return true;
    }
    function setFrequency(channel, freq) {
      var idx = resolveChannel(channel);
      if (idx < 0) return false;
      if (idx === 3) {
        var best = 0, bestErr = Infinity;
        for (var i = 0; i < 16; i++) {
          var err = Math.abs(Math.log(noiseIndexToFreq(i) / freq));
          if (err < bestErr) { bestErr = err; best = i; }
        }
        return setNoisePeriod(best, channels[3].shortMode);
      }
      return setPeriod(idx, freqToPeriod(freq, CHANNEL_TYPES[idx]), false);
    }
    function setVolume(channel, volume) {
      var idx = resolveChannel(channel);
      if (idx < 0) return false;
      volume = clampInt(volume, 0, 15);
      var ch = channels[idx];
      if (idx < 2) {
        writeReg(SOUND_START + idx * 4 + 2,
          (ch.duty << 6) | 0x20 | (ch.haltLength ? 0x10 : 0) | volume);
      } else if (idx === 2) {
        writeReg(SOUND_START + 0x16, volume);
      } else {
        writeReg(SOUND_START + 0x0C,
          (ch.enabled ? 0x80 : 0) | 0x20 | (ch.haltLength ? 0x10 : 0) | volume);
      }
      return true;
    }
    function setDuty(channel, duty) {
      var idx = resolveChannel(channel);
      if (idx < 0 || idx > 1) return false;
      var ch = channels[idx];
      writeReg(SOUND_START + idx * 4 + 2,
        (clampInt(duty, 0, 3) << 6) | (ch.constantVolume ? 0x20 : 0) |
        (ch.haltLength ? 0x10 : 0) | ch.volume);
      return true;
    }
    function setNoisePeriod(index, shortMode) {
      var ch = channels[3];
      writeReg(SOUND_START + 0x0B,
        ((shortMode === undefined ? ch.shortMode : shortMode) ? 0x80 : 0) |
        clampInt(index, 0, 15));
      return true;
    }
    function setMasterVolume(v) {
      // 接受 0-15 或 0.0-1.0（<=1 且非整數視為比例；1 視為滿格的特例由呼叫端避免）
      var vol;
      if (isNum(v) && v > 0 && v < 1) vol = Math.round(v * 15);
      else vol = clampInt(v, 0, 15);
      writeReg(SOUND_START + 0x0E, (muted ? 0x80 : 0) | vol);
      return vol;
    }
    function setMuted(m) {
      writeReg(SOUND_START + 0x0E, (m ? 0x80 : 0) | masterVolume);
    }
    function setChannelMask(mask) {
      writeReg(SOUND_START + 0x0F, mask & 0x0F);
    }

    function getChannelState(channel) {
      var idx = resolveChannel(channel);
      if (idx < 0) return null;
      var ch = channels[idx];
      var freq = chanFreq(idx);
      return {
        index: idx, name: CHANNEL_NAMES[idx], label: CHANNEL_LABELS[idx],
        type: ch.type, enabled: ch.enabled, audible: chanAudible(idx),
        masked: !(chanMask & (1 << idx)),
        period: ch.type === 'noise' ? ch.periodIndex : ch.period,
        freq: freq,
        note: ch.baseNote,
        noteName: ch.baseNote >= 0 ? midiToName(ch.baseNote) : '---',
        nearestNote: freqToMidi(freq),
        duty: ch.type === 'square' ? ch.duty : null,
        volume: ch.type === 'triangle' ? ch.volScale : effectiveVolume(ch),
        constantVolume: ch.constantVolume,
        envLevel: ch.envLevel,
        length: ch.length, lengthInfinite: ch.lengthInfinite,
        linearCounter: ch.type === 'triangle' ? ch.linearCounter : null,
        shortMode: ch.type === 'noise' ? ch.shortMode : null,
        detune: ch.detune || 0,
        level: ch.level
      };
    }
    function getLevels() {
      return channels.map(function (ch) { return ch.level; });
    }
    function getScopeData(count) {
      count = clampInt(count || 512, 1, 2048);
      var out = new Float32Array(count);
      var start = (scopePos - count + 2048) & 2047;
      for (var i = 0; i < count; i++) out[i] = scope[(start + i) & 2047];
      return out;
    }

    function reset() {
      channels = makeChannels();
      for (var i = 0; i < 32; i++) regs[i] = 0;
      masterVolume = 15;
      muted = false;
      chanMask = 0x0F;
      frameMode5 = false;
      frameCycle = 0;
      frameStepIdx = 0;
      filter = { lpOn: false, lpStep: 0, hpOn: false, hpStep: 0, lpState: 0, hpState: 0, hpPrev: 0 };
      sfxActive = [];
      testTone = false;
      regs[0x0E] = 15;
      regs[0x0F] = 0x0F;
      regs[0x16] = 15;
      regs[0x14] = 0xF0;
      regs[0x15] = 0xF0;
      regs[0x17] = 0xF0;
      channels[0].envStart = 15;
      channels[1].envStart = 15;
      channels[3].envStart = 15;
    }
    reset();
    if (opts.masterVolume !== undefined) setMasterVolume(opts.masterVolume);
    if (opts.muted) setMuted(true);

    function serializeChannel(ch) {
      var out = {};
      Object.keys(ch).forEach(function (k) { out[k] = ch[k]; });
      return out;
    }
    function getState() {
      return {
        version: 1,
        regs: Array.prototype.slice.call(regs),
        channels: channels.map(serializeChannel),
        masterVolume: masterVolume, muted: muted, chanMask: chanMask,
        frameMode5: frameMode5, frameCycle: frameCycle, frameStepIdx: frameStepIdx,
        totalCycles: totalCycles, totalSamples: totalSamples,
        filter: {
          lpOn: filter.lpOn, lpStep: filter.lpStep, hpOn: filter.hpOn,
          hpStep: filter.hpStep, lpState: filter.lpState,
          hpState: filter.hpState, hpPrev: filter.hpPrev
        }
      };
    }
    function setState(state) {
      if (!state || !Array.isArray(state.channels)) return false;
      reset();
      state.channels.forEach(function (saved, i) {
        if (!saved || i > 3) return;
        Object.keys(saved).forEach(function (k) { channels[i][k] = saved[k]; });
      });
      if (Array.isArray(state.regs)) {
        for (var i = 0; i < 32 && i < state.regs.length; i++) regs[i] = state.regs[i] & 0xFF;
      }
      masterVolume = clampInt(state.masterVolume === undefined ? 15 : state.masterVolume, 0, 15);
      muted = !!state.muted;
      chanMask = (state.chanMask === undefined ? 0x0F : state.chanMask) & 0x0F;
      frameMode5 = !!state.frameMode5;
      frameCycle = state.frameCycle || 0;
      frameStepIdx = state.frameStepIdx || 0;
      totalCycles = state.totalCycles || 0;
      totalSamples = state.totalSamples || 0;
      if (state.filter) {
        Object.keys(state.filter).forEach(function (k) { filter[k] = state.filter[k]; });
      }
      return true;
    }

    var apu = {
      writeReg: writeReg,
      readReg: readReg,
      getStatus: getStatus,
      step: step,
      stepFrame: function () {
        var n = updateSfx();
        var r = step(CYCLES_PER_FRAME);
        return { sfxActive: n, quarter: r.quarter, half: r.half };
      },
      renderSamples: renderSamples,
      renderSeconds: renderSeconds,
      renderStereo: renderStereo,
      renderChannel: renderChannel,
      noteOn: noteOn,
      noteOff: noteOff,
      allNotesOff: allNotesOff,
      setPeriod: setPeriod,
      setFrequency: setFrequency,
      setVolume: setVolume,
      setDuty: setDuty,
      setNoisePeriod: setNoisePeriod,
      writeSweep: writeSweep,
      setMasterVolume: setMasterVolume,
      getMasterVolume: function () { return masterVolume; },
      setMuted: setMuted,
      isMuted: function () { return muted; },
      setChannelMask: setChannelMask,
      getChannelMask: function () { return chanMask; },
      getChannelState: getChannelState,
      getLevels: getLevels,
      getScopeData: getScopeData,
      reset: reset,
      getState: getState,
      setState: setState,
      playSfx: playSfx,
      stopSfx: stopSfx,
      updateSfx: updateSfx,
      isSfxPlaying: isSfxPlaying,
      getActiveSfx: function () {
        return sfxActive.map(function (s) {
          return { id: s.id, name: s.name, frame: s.frame, totalFrames: s.frames.length };
        });
      },
      describeReg: describeReg,
      dumpRegs: function () {
        return REGISTERS.map(function (r) {
          return {
            addr: r.addr, name: r.name, desc: r.desc,
            value: readReg(r.addr), shadow: regs[r.index]
          };
        });
      },
      get totalCycles() { return totalCycles; },
      get totalSamples() { return totalSamples; }
    };
    return apu;

    /* ---------- SFX 播放器（定義在下方 SFX 函式庫） ---------- */
    function applySfxFrame(inst, frameCmds) {
      frameCmds.forEach(function (cmd) {
        var chIdx = clampInt(cmd.ch + (inst.channelOffset || 0), 0, 3);
        if (cmd.off) { noteOff(chIdx); return; }
        var vol = clampInt(Math.round((cmd.vol === undefined ? 12 : cmd.vol) * inst.volumeScale), 0, 15);
        if (chIdx === 3) {
          noteOn(3, cmd.note === undefined ? 60 : cmd.note, vol, {
            periodIndex: cmd.noiseIndex,
            shortMode: !!cmd.shortMode,
            envelope: !!cmd.envelope,
            decay: cmd.decay,
            loop: !!cmd.loop
          });
        } else if (cmd.period !== undefined) {
          noteOn(chIdx, cmd.note === undefined ? 69 : cmd.note, vol, {
            duty: cmd.duty, period: cmd.period,
            envelope: !!cmd.envelope, decay: cmd.decay, loop: !!cmd.loop
          });
        } else {
          noteOn(chIdx, cmd.note, vol, {
            duty: cmd.duty,
            envelope: !!cmd.envelope, decay: cmd.decay, loop: !!cmd.loop,
            linear: cmd.linear
          });
        }
        inst.channelsUsed[chIdx] = true;
      });
    }
    function playSfx(name, sfxOpts) {
      sfxOpts = sfxOpts || {};
      var def = SFX_LIBRARY[name];
      if (!def) return false;
      if (sfxOpts.exclusive) {
        var used = {};
        def.frames.forEach(function (f) {
          f.forEach(function (c) { used[c.ch] = true; });
        });
        sfxActive = sfxActive.filter(function (s) {
          return !Object.keys(s.channelsUsed).some(function (c) { return used[c]; });
        });
      }
      if (sfxActive.length >= 8) sfxActive.shift();
      var inst = {
        id: sfxNextId++, name: name, frame: 0, frames: def.frames,
        priority: sfxOpts.priority === undefined ? def.priority : sfxOpts.priority,
        volumeScale: sfxOpts.volumeScale === undefined ? 1 : clamp(sfxOpts.volumeScale, 0, 2),
        channelOffset: sfxOpts.channelOffset || 0,
        channelsUsed: {}, onDone: sfxOpts.onDone || null,
        loop: !!sfxOpts.loop
      };
      sfxActive.push(inst);
      if (def.frames.length) applySfxFrame(inst, def.frames[0]);
      inst.frame = 1;
      return inst.id;
    }
    function stopSfx(idOrName) {
      var before = sfxActive.length;
      sfxActive = sfxActive.filter(function (s) {
        var match = idOrName === undefined || s.id === idOrName || s.name === idOrName;
        if (match) {
          Object.keys(s.channelsUsed).forEach(function (c) { noteOff(Number(c)); });
        }
        return !match;
      });
      return before - sfxActive.length;
    }
    function isSfxPlaying(name) {
      return sfxActive.some(function (s) { return name === undefined || s.name === name; });
    }
    function updateSfx() {
      if (!sfxActive.length) return 0;
      var still = [];
      // 低優先權先套用，高優先權後套用（同幀同通道後者勝）
      var ordered = sfxActive.slice().sort(function (a, b) { return a.priority - b.priority; });
      var finished = {};
      ordered.forEach(function (inst) {
        if (inst.frame >= inst.frames.length) {
          if (inst.loop) inst.frame = 0;
          else { finished[inst.id] = inst; return; }
        }
        applySfxFrame(inst, inst.frames[inst.frame]);
        inst.frame++;
      });
      sfxActive.forEach(function (inst) {
        if (finished[inst.id]) {
          Object.keys(inst.channelsUsed).forEach(function (c) { noteOff(Number(c)); });
          if (inst.onDone) {
            try { inst.onDone(inst.name); } catch (e) { /* 回呼錯誤不中斷音訊 */ }
          }
        } else {
          still.push(inst);
        }
      });
      sfxActive = still;
      return sfxActive.length;
    }
  }

  /* ============================================================
   * SFX 函式庫：以產生器函式建構逐幀暫存器寫入序列
   * 每個 frame 是一組指令 {ch, note, vol, duty, noiseIndex,
   * shortMode, envelope, decay, off}，60fps 逐幀套用。
   * ============================================================ */
  function blankFrames(n) {
    var frames = [];
    for (var i = 0; i < n; i++) frames.push([]);
    return frames;
  }
  function putCmd(frames, frame, cmd) {
    if (frame < 0) return;
    while (frames.length <= frame) frames.push([]);
    frames[frame].push(cmd);
  }
  // 音高滑動：startNote -> endNote，frames 幀，線性（半音）內插
  function addSweep(frames, ch, startFrame, len, startNote, endNote, vol, duty) {
    for (var i = 0; i < len; i++) {
      var t = len === 1 ? 1 : i / (len - 1);
      var note = Math.round(startNote + (endNote - startNote) * t);
      var v = Math.round(vol * (1 - 0.35 * t));
      putCmd(frames, startFrame + i, { ch: ch, note: note, vol: Math.max(1, v), duty: duty });
    }
    putCmd(frames, startFrame + len, { ch: ch, off: true });
  }
  // 依序音符：seq = [[note, frames, vol?], ...]
  function addToneSeq(frames, ch, startFrame, seq, vol, duty) {
    var at = startFrame;
    seq.forEach(function (item) {
      var note = typeof item[0] === 'string' ? nameToMidi(item[0]) : item[0];
      var len = item[1] || 4;
      var v = item[2] === undefined ? vol : item[2];
      if (note >= 0) putCmd(frames, at, { ch: ch, note: note, vol: v, duty: duty });
      else putCmd(frames, at, { ch: ch, off: true });
      at += len;
    });
    putCmd(frames, at, { ch: ch, off: true });
    return at;
  }
  // 琶音快速輪替
  function addArpeggio(frames, ch, startFrame, notes, len, vol, duty, stepFrames) {
    stepFrames = stepFrames || 2;
    for (var i = 0; i < len; i += stepFrames) {
      var note = notes[Math.floor(i / stepFrames) % notes.length];
      if (typeof note === 'string') note = nameToMidi(note);
      putCmd(frames, startFrame + i, { ch: ch, note: note, vol: vol, duty: duty });
    }
    putCmd(frames, startFrame + len, { ch: ch, off: true });
  }
  // 噪音爆發：index 由 start 滑到 end，音量衰減
  function addNoiseBurst(frames, startFrame, len, startIndex, endIndex, vol, shortMode) {
    for (var i = 0; i < len; i++) {
      var t = len === 1 ? 1 : i / (len - 1);
      var idx = Math.round(startIndex + (endIndex - startIndex) * t);
      var v = Math.max(0, Math.round(vol * (1 - t * 0.9)));
      if (i % 2 === 0 || v !== Math.round(vol * (1 - ((i - 1) / (len - 1)) * 0.9))) {
        putCmd(frames, startFrame + i, {
          ch: 3, note: 60, vol: v, noiseIndex: clamp(idx, 0, 15),
          shortMode: !!shortMode
        });
      }
    }
    putCmd(frames, startFrame + len, { ch: 3, off: true });
  }
  // 三角波低音滑動（爆炸/落地的身體感）
  function addTriSweep(frames, startFrame, len, startNote, endNote, vol) {
    for (var i = 0; i < len; i += 2) {
      var t = i / Math.max(1, len - 1);
      var note = Math.round(startNote + (endNote - startNote) * t);
      putCmd(frames, startFrame + i, {
        ch: 2, note: note, vol: Math.max(1, Math.round(vol * (1 - t * 0.6)))
      });
    }
    putCmd(frames, startFrame + len, { ch: 2, off: true });
  }
  function trimFrames(frames) {
    while (frames.length && frames[frames.length - 1].length === 0) frames.pop();
    return frames;
  }

  function buildSfxLibrary() {
    var lib = {};
    function define(name, desc, priority, builder) {
      var frames = [];
      builder(frames);
      lib[name] = { name: name, desc: desc, priority: priority, frames: trimFrames(frames) };
    }

    define('jump', '跳躍', 5, function (f) {
      addSweep(f, 0, 0, 14, nameToMidi('C4'), nameToMidi('C6'), 11, 2);
    });
    define('coin', '金幣', 6, function (f) {
      addToneSeq(f, 0, 0, [['B5', 4, 12], ['E6', 18, 12]], 12, 2);
    });
    define('explosion', '爆炸', 9, function (f) {
      addNoiseBurst(f, 0, 42, 6, 15, 15, false);
      addTriSweep(f, 0, 36, nameToMidi('C3'), nameToMidi('C1'), 14);
      addSweep(f, 1, 0, 20, nameToMidi('G3'), nameToMidi('C2'), 7, 0);
    });
    define('laser', '雷射', 6, function (f) {
      addSweep(f, 0, 0, 12, nameToMidi('C7'), nameToMidi('C5'), 10, 0);
    });
    define('shoot', '射擊', 6, function (f) {
      addSweep(f, 0, 0, 7, nameToMidi('A5'), nameToMidi('A3'), 11, 1);
      addNoiseBurst(f, 0, 6, 3, 8, 9, true);
    });
    define('powerup', '強化道具', 7, function (f) {
      addArpeggio(f, 0, 0,
        ['C5', 'E5', 'G5', 'C6', 'E6', 'G6'], 30, 11, 2, 3);
      addToneSeq(f, 1, 0, [['C4', 8, 6], ['G4', 8, 6], ['C5', 14, 7]], 6, 1);
    });
    define('oneup', '加一命', 8, function (f) {
      addToneSeq(f, 0, 0, [
        ['E5', 6], ['G5', 6], ['E6', 6], ['C6', 6], ['D6', 6], ['G6', 16]
      ], 11, 2);
      addToneSeq(f, 1, 0, [
        ['C5', 6, 6], ['E5', 6, 6], ['G5', 6, 6], ['E5', 6, 6],
        ['F5', 6, 6], ['B5', 16, 6]
      ], 6, 1);
    });
    define('hurt', '受傷', 8, function (f) {
      addSweep(f, 0, 0, 16, nameToMidi('A4'), nameToMidi('A2'), 12, 0);
      addNoiseBurst(f, 0, 10, 5, 10, 10, false);
    });
    define('select', '選單移動', 3, function (f) {
      addToneSeq(f, 0, 0, [['E6', 3, 8]], 8, 2);
    });
    define('confirm', '確認', 4, function (f) {
      addToneSeq(f, 0, 0, [['C6', 4, 10], ['G6', 8, 10]], 10, 2);
    });
    define('cancel', '取消', 4, function (f) {
      addToneSeq(f, 0, 0, [['G5', 4, 10], ['C5', 8, 9]], 10, 2);
    });
    define('error', '錯誤提示', 5, function (f) {
      addToneSeq(f, 0, 0, [['A3', 7, 11], [-1, 3], ['A3', 10, 11]], 11, 0);
    });
    define('bump', '撞牆', 5, function (f) {
      addTriSweep(f, 0, 8, nameToMidi('C3'), nameToMidi('G2'), 13);
      addNoiseBurst(f, 0, 5, 10, 13, 8, false);
    });
    define('bounce', '彈跳', 5, function (f) {
      addSweep(f, 0, 0, 8, nameToMidi('G4'), nameToMidi('G5'), 10, 2);
      addSweep(f, 0, 8, 8, nameToMidi('G5'), nameToMidi('C5'), 9, 2);
    });
    define('splash', '落水', 6, function (f) {
      addNoiseBurst(f, 0, 26, 4, 11, 11, false);
      addSweep(f, 1, 2, 16, nameToMidi('E5'), nameToMidi('E3'), 6, 1);
    });
    define('alarm', '警報', 8, function (f) {
      for (var i = 0; i < 4; i++) {
        addToneSeq(f, 0, i * 16, [['A5', 8, 11], ['E5', 8, 11]], 11, 2);
      }
    });
    define('checkpoint', '存檔點', 7, function (f) {
      addToneSeq(f, 0, 0, [['C5', 6], ['E5', 6], ['G5', 6], ['C6', 18]], 11, 2);
      addToneSeq(f, 2, 0, [['C3', 36, 10]], 10, 2);
    });
    define('gameover', '遊戲結束', 9, function (f) {
      addToneSeq(f, 0, 0, [
        ['C5', 14], ['G4', 14], ['E4', 14], ['C4', 34]
      ], 11, 1);
      addToneSeq(f, 1, 0, [
        ['E4', 14, 7], ['E4', 14, 7], ['C4', 14, 7], ['G3', 34, 7]
      ], 7, 1);
      addToneSeq(f, 2, 0, [['C3', 28, 11], ['G2', 14, 11], ['C3', 34, 11]], 11, 2);
    });
    define('warp', '傳送', 7, function (f) {
      addSweep(f, 0, 0, 20, nameToMidi('C4'), nameToMidi('C7'), 9, 0);
      addSweep(f, 1, 4, 20, nameToMidi('C5'), nameToMidi('C3'), 7, 0);
      addNoiseBurst(f, 8, 16, 2, 12, 7, true);
    });
    define('door', '開門', 5, function (f) {
      addNoiseBurst(f, 0, 18, 12, 9, 8, false);
      addTriSweep(f, 0, 18, nameToMidi('G2'), nameToMidi('C3'), 10);
      addToneSeq(f, 0, 16, [['E5', 5, 8], ['A5', 10, 8]], 8, 2);
    });
    define('pickup', '拾取', 6, function (f) {
      addToneSeq(f, 0, 0, [['G5', 3, 11], ['C6', 3, 11], ['E6', 10, 11]], 11, 2);
    });
    define('hit', '擊中敵人', 6, function (f) {
      addNoiseBurst(f, 0, 8, 4, 10, 12, true);
      addSweep(f, 1, 0, 8, nameToMidi('E5'), nameToMidi('E3'), 9, 0);
    });
    define('typing', '打字機', 2, function (f) {
      addNoiseBurst(f, 0, 3, 1, 3, 9, true);
    });
    define('engine', '引擎聲（循環用）', 4, function (f) {
      // 低頻方波 + 噪音的短循環，playSfx({loop:true}) 使用
      addToneSeq(f, 2, 0, [['C2', 6, 12], ['D2', 6, 12]], 12, 2);
      addNoiseBurst(f, 0, 12, 13, 12, 6, false);
    });
    define('levelup', '升級', 8, function (f) {
      addArpeggio(f, 0, 0, ['C5', 'E5', 'G5', 'C6'], 24, 11, 2, 4);
      addToneSeq(f, 0, 24, [['E6', 20, 12]], 12, 2);
      addToneSeq(f, 2, 0, [['C3', 24, 10], ['C3', 20, 10]], 10, 2);
    });
    define('pause', '暫停', 4, function (f) {
      addToneSeq(f, 0, 0, [['E6', 5, 9], ['B5', 9, 9]], 9, 2);
    });
    return lib;
  }
  var SFX_LIBRARY = buildSfxLibrary();
  var SFX_NAMES = Object.keys(SFX_LIBRARY);

  function getSfxDefinition(name) {
    var def = SFX_LIBRARY[name];
    if (!def) return null;
    return {
      name: def.name, desc: def.desc, priority: def.priority,
      frames: def.frames.map(function (frame) {
        return frame.map(function (cmd) {
          var copy = {};
          Object.keys(cmd).forEach(function (k) { copy[k] = cmd[k]; });
          return copy;
        });
      }),
      durationFrames: def.frames.length,
      durationSeconds: def.frames.length / 60
    };
  }
  function listSfx() {
    return SFX_NAMES.map(function (name) {
      var def = SFX_LIBRARY[name];
      return {
        name: name, desc: def.desc, priority: def.priority,
        durationFrames: def.frames.length
      };
    });
  }

  /* ============================================================
   * 取樣分析工具（UI 示波器/測試共用）
   * ============================================================ */
  function analyzeSamples(samples, sampleRate) {
    sampleRate = sampleRate || 44100;
    var peak = 0, sumSq = 0, crossings = 0, dc = 0;
    for (var i = 0; i < samples.length; i++) {
      var v = samples[i];
      var a = Math.abs(v);
      if (a > peak) peak = a;
      sumSq += v * v;
      dc += v;
      if (i > 0 && ((samples[i - 1] < 0 && v >= 0) || (samples[i - 1] >= 0 && v < 0))) {
        crossings++;
      }
    }
    var n = Math.max(1, samples.length);
    var seconds = samples.length / sampleRate;
    return {
      peak: peak,
      rms: Math.sqrt(sumSq / n),
      dcOffset: dc / n,
      zeroCrossings: crossings,
      estimatedFreq: seconds > 0 ? crossings / 2 / seconds : 0,
      silent: peak < 0.0001
    };
  }
  // 以自相關估計基頻（比零交越更穩，適合三角波/混音）
  function estimatePitch(samples, sampleRate, minFreq, maxFreq) {
    sampleRate = sampleRate || 44100;
    minFreq = minFreq || 40;
    maxFreq = maxFreq || 4000;
    var minLag = Math.floor(sampleRate / maxFreq);
    var maxLag = Math.min(samples.length - 1, Math.ceil(sampleRate / minFreq));
    var bestLag = -1, bestCorr = -Infinity;
    var energy = 0;
    for (var i = 0; i < samples.length; i++) energy += samples[i] * samples[i];
    if (energy < 1e-8) return 0;
    for (var lag = minLag; lag <= maxLag; lag++) {
      var corr = 0;
      var limit = samples.length - lag;
      for (var j = 0; j < limit; j++) corr += samples[j] * samples[j + lag];
      corr /= limit;
      if (corr > bestCorr) { bestCorr = corr; bestLag = lag; }
    }
    return bestLag > 0 ? sampleRate / bestLag : 0;
  }

  /* ============================================================
   * Tracker：歌曲模型
   * cell = {note, vol, fx, param, inst}
   *   note: MIDI 0-127，-1 無音符，-2 note-off
   *   vol:  0-15，-1 不變更
   *   fx:   效果碼（見 FX），param: 效果參數位元組
   *   inst: 樂器索引，-1 沿用通道預設
   * ============================================================ */
  var FX = {
    NONE: 0x0, ARPEGGIO: 0x1, SLIDE_UP: 0x2, SLIDE_DOWN: 0x3,
    VIBRATO: 0x4, VOLUME_SLIDE: 0x5, SET_TEMPO: 0x6, JUMP_ORDER: 0x7,
    BREAK_PATTERN: 0x8, DUTY: 0x9, PORTAMENTO: 0xA, RETRIGGER: 0xB,
    NOTE_CUT: 0xC, SET_VOLUME: 0xD, FINE_SLIDE_UP: 0xE, FINE_SLIDE_DOWN: 0xF
  };
  var FX_NAMES = [
    '無', '琶音', '滑音上', '滑音下', '顫音', '音量滑動', '設速度',
    '跳至段落', '中斷段落', 'duty 變更', '滑音至音符', '重觸發',
    '音符切斷', '設音量', '微滑上', '微滑下'
  ];
  var FX_DESCRIPTIONS = [
    '無效果',
    'param=XY：每幀在原音、+X 半音、+Y 半音間輪替',
    'param：每幀週期減少 param（音高上升）',
    'param：每幀週期增加 param（音高下降）',
    'param=XY：X=速度、Y=深度',
    'param=XY：每幀音量 +X -Y',
    'param：BPM（40-255）',
    'param：跳到 order[param] 段落開頭',
    'param：結束本段落，下一段落從第 param 列開始',
    'param：duty 0-3（方波通道）',
    'param：以每幀 param 週期速度滑向本格音符（不重觸發）',
    'param：每 param 幀重觸發一次',
    'param：param 幀後切斷音符',
    'param：音量 0-15',
    'param：只在列首週期減少 param',
    'param：只在列首週期增加 param'
  ];
  var NOTE_NONE = -1;
  var NOTE_OFF = -2;

  function emptyCell() {
    return { note: NOTE_NONE, vol: -1, fx: 0, param: 0, inst: -1 };
  }
  function normalizeCell(cell) {
    var out = emptyCell();
    if (!cell) return out;
    if (Array.isArray(cell)) {
      // 緊湊格式 [note, vol, fx, param, inst?]
      out.note = cell[0] === undefined ? NOTE_NONE : cell[0];
      out.vol = cell[1] === undefined ? -1 : cell[1];
      out.fx = cell[2] || 0;
      out.param = cell[3] || 0;
      out.inst = cell[4] === undefined ? -1 : cell[4];
    } else {
      out.note = cell.note === undefined ? NOTE_NONE : cell.note;
      out.vol = cell.vol === undefined ? -1 : cell.vol;
      out.fx = cell.fx || 0;
      out.param = cell.param || 0;
      out.inst = cell.inst === undefined ? -1 : cell.inst;
    }
    if (typeof out.note === 'string') out.note = nameToMidi(out.note);
    out.note = out.note === NOTE_OFF ? NOTE_OFF
      : (out.note < 0 ? NOTE_NONE : clampInt(out.note, 0, 127));
    out.vol = out.vol < 0 ? -1 : clampInt(out.vol, 0, 15);
    out.fx = clampInt(out.fx, 0, 15);
    out.param = clampInt(out.param, 0, 255);
    out.inst = out.inst < 0 ? -1 : clampInt(out.inst, 0, 63);
    return out;
  }
  function isEmptyCell(cell) {
    return cell.note === NOTE_NONE && cell.vol < 0 && cell.fx === 0;
  }
  function emptyRows(rows, channels) {
    var out = [];
    for (var r = 0; r < rows; r++) {
      var row = [];
      for (var c = 0; c < channels; c++) row.push(emptyCell());
      out.push(row);
    }
    return out;
  }
  function defaultInstruments() {
    return [
      { name: '主旋律方波', duty: 2, volume: 12, envelope: false, decay: 3, loop: false },
      { name: '和聲方波', duty: 1, volume: 9, envelope: false, decay: 3, loop: false },
      { name: '三角低音', duty: 2, volume: 13, envelope: false, decay: 3, loop: false },
      { name: '噪音鼓組', duty: 2, volume: 11, envelope: false, decay: 2, loop: false }
    ];
  }
  function createSong(opts) {
    opts = opts || {};
    var rows = clampInt(opts.rowsPerPattern || 64, 4, 256);
    var channels = 4;
    var patternCount = clampInt(opts.patterns || 1, 1, 128);
    var patterns = [];
    for (var i = 0; i < patternCount; i++) {
      patterns.push({ name: '段落 ' + (i + 1), rows: emptyRows(rows, channels) });
    }
    var order = [];
    for (var j = 0; j < patternCount; j++) order.push(j);
    return {
      magic: 'KCSONG1',
      title: opts.title || '未命名歌曲',
      author: opts.author || 'WhiskyBoss',
      bpm: clampInt(opts.bpm || 140, 40, 255),
      rowsPerPattern: rows,
      rowsPerBeat: clampInt(opts.rowsPerBeat || 4, 1, 16),
      channels: channels,
      patterns: patterns,
      order: opts.order ? opts.order.slice() : order,
      instruments: opts.instruments || defaultInstruments(),
      loop: opts.loop === undefined ? true : !!opts.loop,
      loopOrder: opts.loopOrder || 0
    };
  }
  function normalizeSong(song) {
    if (!song || typeof song !== 'object') throw new Error('歌曲格式錯誤');
    var out = createSong({
      title: song.title, author: song.author, bpm: song.bpm,
      rowsPerPattern: song.rowsPerPattern, rowsPerBeat: song.rowsPerBeat,
      patterns: 1, loop: song.loop, loopOrder: song.loopOrder,
      instruments: song.instruments
    });
    var srcPatterns = Array.isArray(song.patterns) && song.patterns.length
      ? song.patterns : [{ rows: [] }];
    out.patterns = srcPatterns.map(function (pat, pi) {
      var srcRows = pat && Array.isArray(pat.rows) ? pat.rows : [];
      var rowCount = srcRows.length || out.rowsPerPattern;
      var rows = [];
      for (var r = 0; r < rowCount; r++) {
        var srcRow = srcRows[r] || [];
        var row = [];
        for (var c = 0; c < 4; c++) row.push(normalizeCell(srcRow[c]));
        rows.push(row);
      }
      return { name: (pat && pat.name) || ('段落 ' + (pi + 1)), rows: rows };
    });
    out.order = (Array.isArray(song.order) && song.order.length ? song.order : [0])
      .map(function (idx) {
        return clampInt(idx, 0, out.patterns.length - 1);
      });
    if (!Array.isArray(out.instruments) || !out.instruments.length) {
      out.instruments = defaultInstruments();
    }
    out.instruments = out.instruments.map(function (inst, i) {
      var d = defaultInstruments()[Math.min(i, 3)];
      inst = inst || {};
      return {
        name: inst.name || d.name,
        duty: clampInt(inst.duty === undefined ? d.duty : inst.duty, 0, 3),
        volume: clampInt(inst.volume === undefined ? d.volume : inst.volume, 0, 15),
        envelope: !!inst.envelope,
        decay: clampInt(inst.decay === undefined ? d.decay : inst.decay, 0, 15),
        loop: !!inst.loop
      };
    });
    return out;
  }
  function cloneSong(song) {
    return parseSong(serializeSong(song));
  }
  function validateSong(song) {
    var errors = [], warnings = [];
    if (!song || typeof song !== 'object') {
      return { ok: false, errors: ['不是歌曲物件'], warnings: [] };
    }
    if (!Array.isArray(song.patterns) || !song.patterns.length) {
      errors.push('缺少段落（patterns）');
    }
    if (!Array.isArray(song.order) || !song.order.length) {
      errors.push('缺少播放順序（order）');
    } else if (Array.isArray(song.patterns)) {
      song.order.forEach(function (idx, i) {
        if (idx < 0 || idx >= song.patterns.length) {
          errors.push('order[' + i + '] 指向不存在的段落 ' + idx);
        }
      });
    }
    if (!(song.bpm >= 40 && song.bpm <= 255)) warnings.push('BPM 超出 40-255');
    var used = {};
    if (Array.isArray(song.order)) song.order.forEach(function (i) { used[i] = true; });
    if (Array.isArray(song.patterns)) {
      song.patterns.forEach(function (pat, pi) {
        if (!used[pi]) warnings.push('段落 ' + pi + ' 未被 order 使用');
        (pat.rows || []).forEach(function (row, ri) {
          if (!Array.isArray(row) || row.length !== 4) {
            warnings.push('段落 ' + pi + ' 第 ' + ri + ' 列通道數不是 4');
          }
        });
      });
    }
    return { ok: errors.length === 0, errors: errors, warnings: warnings };
  }
  function framesPerRow(song) {
    return 3600 / (song.bpm * (song.rowsPerBeat || 4));
  }
  function songDurationSeconds(song, loops) {
    var s = normalizeSong(song);
    var rows = 0;
    s.order.forEach(function (pi) { rows += s.patterns[pi].rows.length; });
    var secondsPerRow = 60 / (s.bpm * s.rowsPerBeat);
    return rows * secondsPerRow * (loops || 1);
  }
  function songStats(song) {
    var s = normalizeSong(song);
    var notes = 0, offs = 0, effects = 0, minNote = 128, maxNote = -1;
    var perChannel = [0, 0, 0, 0];
    s.patterns.forEach(function (pat) {
      pat.rows.forEach(function (row) {
        row.forEach(function (cell, c) {
          if (cell.note >= 0) {
            notes++;
            perChannel[c]++;
            if (cell.note < minNote) minNote = cell.note;
            if (cell.note > maxNote) maxNote = cell.note;
          } else if (cell.note === NOTE_OFF) offs++;
          if (cell.fx) effects++;
        });
      });
    });
    return {
      title: s.title, bpm: s.bpm,
      patterns: s.patterns.length, orderLength: s.order.length,
      totalRows: s.order.reduce(function (sum, pi) {
        return sum + s.patterns[pi].rows.length;
      }, 0),
      notes: notes, noteOffs: offs, effects: effects,
      perChannelNotes: perChannel,
      pitchRange: maxNote >= 0
        ? { min: minNote, max: maxNote, minName: midiToName(minNote), maxName: midiToName(maxNote) }
        : null,
      durationSeconds: songDurationSeconds(s),
      framesPerRow: framesPerRow(s)
    };
  }
  function setCell(song, patternIdx, row, channel, cell) {
    var pat = song.patterns[patternIdx];
    if (!pat || !pat.rows[row] || channel < 0 || channel > 3) return false;
    pat.rows[row][channel] = normalizeCell(cell);
    return true;
  }
  function getCell(song, patternIdx, row, channel) {
    var pat = song.patterns[patternIdx];
    if (!pat || !pat.rows[row]) return null;
    return pat.rows[row][channel] || null;
  }
  function addPattern(song, name) {
    song.patterns.push({
      name: name || ('段落 ' + (song.patterns.length + 1)),
      rows: emptyRows(song.rowsPerPattern, 4)
    });
    return song.patterns.length - 1;
  }
  function duplicatePattern(song, patternIdx) {
    var src = song.patterns[patternIdx];
    if (!src) return -1;
    var copy = {
      name: src.name + ' 複本',
      rows: src.rows.map(function (row) {
        return row.map(function (cell) { return normalizeCell(cell); });
      })
    };
    song.patterns.push(copy);
    return song.patterns.length - 1;
  }
  function clearPattern(song, patternIdx) {
    var pat = song.patterns[patternIdx];
    if (!pat) return false;
    pat.rows = emptyRows(pat.rows.length, 4);
    return true;
  }
  function transposeSong(song, semitones, channels) {
    var s = normalizeSong(song);
    var targets = channels || [0, 1, 2];
    s.patterns.forEach(function (pat) {
      pat.rows.forEach(function (row) {
        targets.forEach(function (c) {
          if (row[c].note >= 0) {
            row[c].note = clamp(row[c].note + semitones, 0, 127);
          }
        });
      });
    });
    return s;
  }
  // 把一串音符寫進段落：notes = [[note, rowLen, vol?],...]，note 可為名稱/-1
  function writeSequence(song, patternIdx, channel, startRow, notes, opts) {
    opts = opts || {};
    var pat = song.patterns[patternIdx];
    if (!pat) return -1;
    var row = startRow || 0;
    notes.forEach(function (item) {
      if (row >= pat.rows.length) return;
      var note = item[0];
      var len = item[1] || 4;
      var vol = item[2] === undefined ? (opts.vol === undefined ? -1 : opts.vol) : item[2];
      if (note === 'off') note = NOTE_OFF;
      else if (typeof note === 'string') note = nameToMidi(note);
      if (note !== null && note !== undefined && note >= 0 || note === NOTE_OFF) {
        pat.rows[row][channel] = normalizeCell({
          note: note, vol: vol, fx: opts.fx || 0, param: opts.param || 0
        });
      }
      row += len;
    });
    return row;
  }

  /* ---------- 序列化 ---------- */
  function cellToCompact(cell) {
    if (isEmptyCell(cell) && cell.inst < 0) return null;
    var arr = [cell.note, cell.vol, cell.fx, cell.param];
    while (arr.length > 1 && (arr[arr.length - 1] === 0 || arr[arr.length - 1] === -1)) {
      // 保留 note，其餘尾端預設值可省略（vol -1 / fx 0 / param 0）
      if (arr.length === 2 && arr[1] !== -1) break;
      arr.pop();
    }
    if (cell.inst >= 0) {
      while (arr.length < 4) arr.push(arr.length === 1 ? -1 : 0);
      arr.push(cell.inst);
    }
    return arr;
  }
  function serializeSong(song) {
    var s = normalizeSong(song);
    var compact = {
      magic: 'KCSONG1',
      title: s.title, author: s.author, bpm: s.bpm,
      rowsPerPattern: s.rowsPerPattern, rowsPerBeat: s.rowsPerBeat,
      channels: 4, loop: s.loop, loopOrder: s.loopOrder,
      order: s.order, instruments: s.instruments,
      patterns: s.patterns.map(function (pat) {
        return {
          name: pat.name,
          rows: pat.rows.map(function (row) {
            return row.map(cellToCompact);
          })
        };
      })
    };
    return JSON.stringify(compact);
  }
  function parseSong(text) {
    var obj = typeof text === 'string' ? JSON.parse(text) : text;
    if (!obj || (obj.magic && obj.magic !== 'KCSONG1')) {
      throw new Error('不是有效的 KCSONG1 歌曲');
    }
    return normalizeSong(obj);
  }
  function formatCell(cell) {
    if (!cell) return '... .. . ..';
    var note = cell.note === NOTE_NONE ? '...'
      : cell.note === NOTE_OFF ? '===' : midiToName(cell.note).padEnd(3, ' ');
    var vol = cell.vol < 0 ? '..' : cell.vol.toString(16).toUpperCase().padStart(2, '0');
    var fx = cell.fx.toString(16).toUpperCase();
    var param = cell.param.toString(16).toUpperCase().padStart(2, '0');
    return note + ' ' + vol + ' ' + fx + param;
  }
  function formatPattern(song, patternIdx) {
    var s = normalizeSong(song);
    var pat = s.patterns[patternIdx];
    if (!pat) return '';
    var lines = ['; ' + pat.name + '（' + s.title + '）'];
    pat.rows.forEach(function (row, ri) {
      lines.push(
        ri.toString(16).toUpperCase().padStart(2, '0') + ' | ' +
        row.map(formatCell).join(' | '));
    });
    return lines.join('\n');
  }

  /* ---------- 匯出：組譯 .byte 資料 ---------- */
  function sanitizeLabel(text, fallback) {
    var s = String(text || fallback || 'song')
      .toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
    if (!s || /^[0-9]/.test(s)) s = 'song_' + s;
    return s;
  }
  function hexByte(v) {
    return '$' + (v & 0xFF).toString(16).toUpperCase().padStart(2, '0');
  }
  function songToAsm(song, label) {
    var s = normalizeSong(song);
    var base = sanitizeLabel(label || s.title, 'song');
    var lines = [];
    lines.push('; ============================================================');
    lines.push('; ' + s.title + ' — ' + s.author + '（WhiskyBoss KC-8 Tracker 匯出）');
    lines.push('; BPM ' + s.bpm + '，每拍 ' + s.rowsPerBeat + ' 列，段落 ' +
      s.patterns.length + ' 個，播放順序 ' + s.order.length + ' 段');
    lines.push('; 資料格式：');
    lines.push(';   header: .byte bpm, rowsPerBeat, orderCount, patternCount, loopOrder');
    lines.push(';   order:  .byte 段落索引 x orderCount');
    lines.push(';   每段落: .byte 列數，接著每列 16 bytes（4 通道 x 4 bytes）');
    lines.push(';   每格:   .byte note, vol, fx, param');
    lines.push(';           note: $FF=無、$FE=note-off、其餘=MIDI 音高');
    lines.push(';           vol:  $FF=不變更、其餘 0-15');
    lines.push(';           fx:   0無 1琶音 2滑上 3滑下 4顫音 5音量滑 6速度');
    lines.push(';                 7跳段 8斷段 9duty A滑至 B重觸發 C切斷 D音量');
    lines.push('; 播放建議：每列間隔 framesPerRow = 3600/(bpm*rowsPerBeat) 幀，');
    lines.push('; 音高轉週期 period = 1789773/(16*freq)-1（三角波除數 32），');
    lines.push('; 寫入 $F010 起的 APU 暫存器（見 emu-sound.js 檔頭暫存器表）。');
    lines.push('; ============================================================');
    lines.push(base + ':');
    lines.push('  .byte ' + [s.bpm, s.rowsPerBeat, s.order.length,
      s.patterns.length, s.loopOrder].map(hexByte).join(', ') + '  ; header');
    lines.push(base + '_order:');
    lines.push('  .byte ' + s.order.map(hexByte).join(', '));
    s.patterns.forEach(function (pat, pi) {
      lines.push(base + '_pat' + pi + ':  ; ' + pat.name);
      lines.push('  .byte ' + hexByte(pat.rows.length) + '  ; 列數');
      pat.rows.forEach(function (row, ri) {
        var bytes = [];
        row.forEach(function (cell) {
          bytes.push(cell.note === NOTE_NONE ? 0xFF
            : cell.note === NOTE_OFF ? 0xFE : cell.note);
          bytes.push(cell.vol < 0 ? 0xFF : cell.vol);
          bytes.push(cell.fx);
          bytes.push(cell.param);
        });
        var comment = row.map(function (cell) {
          return cell.note >= 0 ? midiToName(cell.note)
            : cell.note === NOTE_OFF ? '===' : '...';
        }).join(' ');
        lines.push('  .byte ' + bytes.map(hexByte).join(', ') +
          '  ; ' + ri.toString(16).toUpperCase().padStart(2, '0') + ' ' + comment);
      });
    });
    lines.push('; 結尾：' + base + ' 共 ' + s.patterns.length + ' 段落');
    return lines.join('\n') + '\n';
  }
  // 反向：解析 songToAsm 產生的 .byte 串流（供工具驗證匯出）
  function asmBytesToSong(bytes, meta) {
    meta = meta || {};
    var pos = 0;
    function next() {
      if (pos >= bytes.length) throw new Error('組譯資料不完整');
      return bytes[pos++] & 0xFF;
    }
    var bpm = next(), rowsPerBeat = next(), orderCount = next();
    var patternCount = next(), loopOrder = next();
    var order = [];
    for (var i = 0; i < orderCount; i++) order.push(next());
    var patterns = [];
    for (var p = 0; p < patternCount; p++) {
      var rowCount = next();
      var rows = [];
      for (var r = 0; r < rowCount; r++) {
        var row = [];
        for (var c = 0; c < 4; c++) {
          var note = next(), vol = next(), fx = next(), param = next();
          row.push(normalizeCell({
            note: note === 0xFF ? NOTE_NONE : note === 0xFE ? NOTE_OFF : note,
            vol: vol === 0xFF ? -1 : vol, fx: fx, param: param
          }));
        }
        rows.push(row);
      }
      patterns.push({ name: '段落 ' + (p + 1), rows: rows });
    }
    return normalizeSong({
      title: meta.title || '匯入歌曲', author: meta.author || 'WhiskyBoss',
      bpm: bpm, rowsPerBeat: rowsPerBeat, rowsPerPattern: patterns[0].rows.length,
      patterns: patterns, order: order, loopOrder: loopOrder
    });
  }

  /* ---------- 匯出：MIDI（SMF format 1） ---------- */
  function vlq(value) {
    var bytes = [value & 0x7F];
    value >>= 7;
    while (value > 0) {
      bytes.unshift((value & 0x7F) | 0x80);
      value >>= 7;
    }
    return bytes;
  }
  function songToMidiBytes(song) {
    var s = normalizeSong(song);
    var ticksPerQuarter = 96;
    var ticksPerRow = Math.max(1, Math.round(ticksPerQuarter / s.rowsPerBeat));
    var tracks = [];
    // 軌道 0：速度與拍號
    var microsPerQuarter = Math.round(60000000 / s.bpm);
    var conductor = [];
    conductor.push.apply(conductor, vlq(0));
    conductor.push(0xFF, 0x03, s.title.length);
    for (var ti = 0; ti < s.title.length; ti++) {
      conductor.push(s.title.charCodeAt(ti) & 0x7F);
    }
    conductor.push.apply(conductor, vlq(0));
    conductor.push(0xFF, 0x51, 0x03,
      (microsPerQuarter >> 16) & 0xFF,
      (microsPerQuarter >> 8) & 0xFF, microsPerQuarter & 0xFF);
    conductor.push.apply(conductor, vlq(0));
    conductor.push(0xFF, 0x58, 0x04, 4, 2, 24, 8);
    conductor.push.apply(conductor, vlq(0));
    conductor.push(0xFF, 0x2F, 0x00);
    tracks.push(conductor);
    var programs = [80, 81, 38, 0]; // lead / lead2 / synth bass / drums
    for (var ch = 0; ch < 4; ch++) {
      var midiCh = ch === 3 ? 9 : ch;
      var events = []; // [tick, bytes...]
      events.push([0, 0xC0 | midiCh, programs[ch]]);
      var tick = 0;
      var activeNote = -1;
      var activeVol = 12;
      s.order.forEach(function (pi) {
        s.patterns[pi].rows.forEach(function (row) {
          var cell = row[ch];
          if (cell.vol >= 0) activeVol = cell.vol;
          if (cell.note === NOTE_OFF && activeNote >= 0) {
            events.push([tick, 0x80 | midiCh, activeNote, 0]);
            activeNote = -1;
          } else if (cell.note >= 0) {
            if (activeNote >= 0) {
              events.push([tick, 0x80 | midiCh, activeNote, 0]);
            }
            var note = cell.note;
            if (ch === 3) {
              // 噪音映射到鼓組：低=大鼓、中=小鼓、高=踩鑔
              note = note < 48 ? 36 : note < 72 ? 38 : 42;
            }
            activeNote = note;
            var velocity = clampInt(Math.round(activeVol / 15 * 110) + 10, 1, 127);
            events.push([tick, 0x90 | midiCh, note, velocity]);
            if (ch === 3) {
              events.push([tick + ticksPerRow, 0x80 | midiCh, note, 0]);
              activeNote = -1;
            }
          }
          tick += ticksPerRow;
        });
      });
      if (activeNote >= 0) events.push([tick, 0x80 | midiCh, activeNote, 0]);
      events.sort(function (a, b) { return a[0] - b[0]; });
      var track = [];
      var lastTick = 0;
      events.forEach(function (ev) {
        track.push.apply(track, vlq(ev[0] - lastTick));
        lastTick = ev[0];
        for (var bi = 1; bi < ev.length; bi++) track.push(ev[bi]);
      });
      track.push.apply(track, vlq(0));
      track.push(0xFF, 0x2F, 0x00);
      tracks.push(track);
    }
    var out = [];
    function pushStr(str) {
      for (var i = 0; i < str.length; i++) out.push(str.charCodeAt(i));
    }
    function push32(v) {
      out.push((v >> 24) & 0xFF, (v >> 16) & 0xFF, (v >> 8) & 0xFF, v & 0xFF);
    }
    function push16(v) { out.push((v >> 8) & 0xFF, v & 0xFF); }
    pushStr('MThd');
    push32(6);
    push16(1);
    push16(tracks.length);
    push16(ticksPerQuarter);
    tracks.forEach(function (track) {
      pushStr('MTrk');
      push32(track.length);
      track.forEach(function (b) { out.push(b); });
    });
    return new Uint8Array(out);
  }

  /* ---------- 匯出：WAV ---------- */
  function encodeWav(samples, sampleRate, channels) {
    sampleRate = sampleRate || 44100;
    channels = channels || 1;
    var bytesPerSample = 2;
    var dataLen = samples.length * bytesPerSample;
    var buffer = new ArrayBuffer(44 + dataLen);
    var view = new DataView(buffer);
    function writeStr(offset, str) {
      for (var i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    }
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataLen, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channels * bytesPerSample, true);
    view.setUint16(32, channels * bytesPerSample, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataLen, true);
    for (var i = 0; i < samples.length; i++) {
      var v = clamp(samples[i], -1, 1);
      view.setInt16(44 + i * 2, Math.round(v * 32767), true);
    }
    return new Uint8Array(buffer);
  }
  function parseWavHeader(bytes) {
    if (!bytes || bytes.length < 44) return null;
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    function readStr(offset, len) {
      var s = '';
      for (var i = 0; i < len; i++) s += String.fromCharCode(view.getUint8(offset + i));
      return s;
    }
    if (readStr(0, 4) !== 'RIFF' || readStr(8, 4) !== 'WAVE') return null;
    return {
      channels: view.getUint16(22, true),
      sampleRate: view.getUint32(24, true),
      bitsPerSample: view.getUint16(34, true),
      dataBytes: view.getUint32(40, true)
    };
  }
  // 離線渲染整首歌（用獨立 APU+player，不影響正在播放的實例）
  function renderSong(song, opts) {
    opts = opts || {};
    var s = normalizeSong(song);
    var sampleRate = opts.sampleRate || 44100;
    var loops = opts.loops || 1;
    var seconds = opts.seconds || songDurationSeconds(s, loops);
    seconds = Math.min(seconds, opts.maxSeconds || 600);
    var apu = createApu();
    if (opts.masterVolume !== undefined) apu.setMasterVolume(opts.masterVolume);
    var player = createPlayer(apu, s, { loop: loops > 1, driveApu: true });
    var totalSamples = Math.round(seconds * sampleRate);
    var out = new Float32Array(totalSamples);
    var samplesPerFrame = sampleRate / 60;
    var written = 0;
    var frameAcc = 0;
    player.play();
    while (written < totalSamples) {
      frameAcc += samplesPerFrame;
      var chunk = Math.min(Math.floor(frameAcc), totalSamples - written);
      frameAcc -= chunk;
      if (chunk > 0) {
        out.set(apu.renderSamples(chunk, sampleRate), written);
        written += chunk;
      }
      if (!player.stepFrame() && written < totalSamples) {
        // 歌曲結束且不循環：其餘填靜音
        if (!player.playing) break;
      }
    }
    player.stop();
    return out;
  }
  function songToWavBytes(song, opts) {
    opts = opts || {};
    var samples = renderSong(song, opts);
    return encodeWav(samples, opts.sampleRate || 44100, 1);
  }

  /* ============================================================
   * 樂理小工具（tracker UI / 產生器共用）
   * ============================================================ */
  var SCALES = {
    major: [0, 2, 4, 5, 7, 9, 11],
    minor: [0, 2, 3, 5, 7, 8, 10],
    harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
    dorian: [0, 2, 3, 5, 7, 9, 10],
    phrygian: [0, 1, 3, 5, 7, 8, 10],
    lydian: [0, 2, 4, 6, 7, 9, 11],
    mixolydian: [0, 2, 4, 5, 7, 9, 10],
    pentatonicMajor: [0, 2, 4, 7, 9],
    pentatonicMinor: [0, 3, 5, 7, 10],
    blues: [0, 3, 5, 6, 7, 10],
    chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
  };
  var CHORD_TYPES = {
    major: [0, 4, 7], minor: [0, 3, 7], dim: [0, 3, 6], aug: [0, 4, 8],
    major7: [0, 4, 7, 11], minor7: [0, 3, 7, 10], dom7: [0, 4, 7, 10],
    sus2: [0, 2, 7], sus4: [0, 5, 7], add9: [0, 4, 7, 14], power: [0, 7, 12]
  };
  function scaleNotes(rootMidi, scaleName, octaves) {
    var scale = SCALES[scaleName] || SCALES.major;
    var out = [];
    octaves = octaves || 1;
    for (var o = 0; o < octaves; o++) {
      scale.forEach(function (step) { out.push(rootMidi + o * 12 + step); });
    }
    out.push(rootMidi + octaves * 12);
    return out.filter(function (n) { return n >= 0 && n <= 127; });
  }
  function chordNotes(rootMidi, chordName, inversion) {
    var chord = (CHORD_TYPES[chordName] || CHORD_TYPES.major).slice();
    var notes = chord.map(function (step) { return rootMidi + step; });
    inversion = inversion || 0;
    for (var i = 0; i < inversion && notes.length; i++) {
      notes.push(notes.shift() + 12);
    }
    return notes.filter(function (n) { return n >= 0 && n <= 127; });
  }
  function quantizeToScale(midi, rootMidi, scaleName) {
    var scale = SCALES[scaleName] || SCALES.major;
    var pc = ((midi - rootMidi) % 12 + 12) % 12;
    var best = scale[0], bestDist = 99;
    scale.forEach(function (step) {
      var dist = Math.min(Math.abs(step - pc), 12 - Math.abs(step - pc));
      if (dist < bestDist) { bestDist = dist; best = step; }
    });
    var octaveBase = midi - pc;
    var candidate = octaveBase + best;
    if (candidate - midi > 6) candidate -= 12;
    if (midi - candidate > 6) candidate += 12;
    return clamp(candidate, 0, 127);
  }

  /* ============================================================
   * Tracker 播放器：60fps stepFrame 驅動列與效果
   * ============================================================ */
  function createPlayer(apu, song, opts) {
    opts = opts || {};
    var currentSong = song ? normalizeSong(song) : createSong({});
    var playing = false;
    var paused = false;
    var orderPos = 0;
    var rowPos = 0;
    var tickInRow = 0;
    var frameAcc = 0;
    var bpm = currentSong.bpm;
    var loop = opts.loop === undefined ? currentSong.loop : !!opts.loop;
    var driveApu = opts.driveApu !== false;
    var mutedChannels = [false, false, false, false];
    var soloChannel = -1;
    var pendingJump = -1;
    var pendingBreak = -1;
    var rowsPlayed = 0;
    var onRow = opts.onRow || null;
    var onOrder = opts.onOrder || null;
    var onEnd = opts.onEnd || null;

    function freshChanState() {
      return {
        note: -1, period: 0, basePeriod: 0, targetPeriod: 0,
        vol: 12, duty: 2, fx: 0, param: 0, fxMemory: {},
        vibratoPhase: 0, retriggerCounter: 0, cutCounter: -1,
        inst: -1, active: false
      };
    }
    var chanState = [freshChanState(), freshChanState(), freshChanState(), freshChanState()];
    currentSong.instruments.forEach(function (inst, i) {
      if (i < 4) {
        chanState[i].vol = inst.volume;
        chanState[i].duty = inst.duty;
      }
    });

    function currentPattern() {
      return currentSong.patterns[currentSong.order[orderPos]];
    }
    function channelAudibleByMixer(c) {
      if (mutedChannels[c]) return false;
      if (soloChannel >= 0 && soloChannel !== c) return false;
      return true;
    }
    function instrumentFor(c, cell) {
      var idx = cell && cell.inst >= 0 ? cell.inst : c;
      return currentSong.instruments[idx] ||
        currentSong.instruments[c] || defaultInstruments()[c];
    }
    function periodForNote(c, note) {
      return noteToPeriod(note, c === 2 ? 'triangle' : 'square');
    }
    function applyPeriod(c, period) {
      var st = chanState[c];
      st.period = clampInt(period, 8, 0x7FF);
      if (c < 3) apu.setPeriod(c, st.period, false);
    }
    function triggerNote(c, cell) {
      var st = chanState[c];
      var inst = instrumentFor(c, cell);
      st.note = cell.note;
      st.inst = cell.inst;
      st.active = true;
      if (cell.vol >= 0) st.vol = cell.vol;
      else if (cell.inst >= 0) st.vol = inst.volume;
      st.duty = inst.duty;
      st.basePeriod = c === 3 ? noteToNoiseIndex(cell.note) : periodForNote(c, cell.note);
      st.period = st.basePeriod;
      st.targetPeriod = st.basePeriod;
      st.vibratoPhase = 0;
      st.retriggerCounter = 0;
      if (!channelAudibleByMixer(c)) {
        apu.noteOff(c);
        return;
      }
      apu.noteOn(c, cell.note, st.vol, {
        duty: st.duty,
        envelope: inst.envelope, decay: inst.decay, loop: inst.loop
      });
    }
    function triggerRow() {
      var pat = currentPattern();
      if (!pat) return;
      var row = pat.rows[rowPos] || [];
      for (var c = 0; c < 4; c++) {
        var cell = row[c] || emptyCell();
        var st = chanState[c];
        var fx = cell.fx;
        var param = cell.param;
        // 效果參數記憶：param=0 時沿用上次同效果參數（顫音/滑音慣例）
        if (param === 0 && st.fxMemory[fx]) param = st.fxMemory[fx];
        if (param !== 0) st.fxMemory[fx] = param;
        st.fx = fx;
        st.param = param;
        st.cutCounter = fx === FX.NOTE_CUT ? param : -1;

        if (cell.note === NOTE_OFF) {
          st.active = false;
          st.note = -1;
          apu.noteOff(c);
        } else if (cell.note >= 0) {
          if (fx === FX.PORTAMENTO && st.active && c < 3) {
            st.targetPeriod = periodForNote(c, cell.note);
            st.note = cell.note;
          } else {
            triggerNote(c, cell);
          }
        } else if (cell.vol >= 0) {
          st.vol = cell.vol;
          if (st.active && channelAudibleByMixer(c)) apu.setVolume(c, st.vol);
        }
        // 列首即時效果
        switch (fx) {
          case FX.SET_TEMPO:
            if (param >= 40) bpm = param;
            break;
          case FX.JUMP_ORDER:
            pendingJump = clampInt(param, 0, currentSong.order.length - 1);
            break;
          case FX.BREAK_PATTERN:
            pendingBreak = clampInt(param, 0, 255);
            break;
          case FX.DUTY:
            st.duty = param & 3;
            if (c < 2) apu.setDuty(c, st.duty);
            break;
          case FX.SET_VOLUME:
            st.vol = clampInt(param, 0, 15);
            if (st.active && channelAudibleByMixer(c)) apu.setVolume(c, st.vol);
            break;
          case FX.FINE_SLIDE_UP:
            if (st.active && c < 3) {
              st.basePeriod = clamp(st.basePeriod - param, 8, 0x7FF);
              applyPeriod(c, st.basePeriod);
            }
            break;
          case FX.FINE_SLIDE_DOWN:
            if (st.active && c < 3) {
              st.basePeriod = clamp(st.basePeriod + param, 8, 0x7FF);
              applyPeriod(c, st.basePeriod);
            }
            break;
        }
      }
      rowsPlayed++;
      if (onRow) {
        try {
          onRow({ order: orderPos, row: rowPos, pattern: currentSong.order[orderPos] });
        } catch (e) { /* 回呼錯誤不中斷播放 */ }
      }
    }
    function tickEffects() {
      for (var c = 0; c < 4; c++) {
        var st = chanState[c];
        if (!st.active) continue;
        if (st.cutCounter > 0) {
          st.cutCounter--;
          if (st.cutCounter === 0) {
            st.active = false;
            apu.noteOff(c);
            continue;
          }
        }
        var param = st.param;
        switch (st.fx) {
          case FX.ARPEGGIO: {
            if (c === 3 || st.note < 0) break;
            var offsets = [0, (param >> 4) & 0xF, param & 0xF];
            var off = offsets[tickInRow % 3];
            applyPeriod(c, periodForNote(c, clamp(st.note + off, 0, 127)));
            break;
          }
          case FX.SLIDE_UP:
            if (c < 3) {
              st.basePeriod = clamp(st.basePeriod - param, 8, 0x7FF);
              applyPeriod(c, st.basePeriod);
            }
            break;
          case FX.SLIDE_DOWN:
            if (c < 3) {
              st.basePeriod = clamp(st.basePeriod + param, 8, 0x7FF);
              applyPeriod(c, st.basePeriod);
            }
            break;
          case FX.VIBRATO: {
            if (c >= 3) break;
            var speed = (param >> 4) & 0xF;
            var depth = param & 0xF;
            st.vibratoPhase += speed * 0.35;
            var bend = Math.sin(st.vibratoPhase) * depth * st.basePeriod / 512;
            applyPeriod(c, st.basePeriod + bend);
            break;
          }
          case FX.VOLUME_SLIDE: {
            var up = (param >> 4) & 0xF;
            var down = param & 0xF;
            st.vol = clamp(st.vol + up - down, 0, 15);
            if (channelAudibleByMixer(c)) apu.setVolume(c, st.vol);
            break;
          }
          case FX.PORTAMENTO: {
            if (c >= 3) break;
            var rate = Math.max(1, param);
            if (st.basePeriod < st.targetPeriod) {
              st.basePeriod = Math.min(st.targetPeriod, st.basePeriod + rate);
            } else if (st.basePeriod > st.targetPeriod) {
              st.basePeriod = Math.max(st.targetPeriod, st.basePeriod - rate);
            }
            applyPeriod(c, st.basePeriod);
            break;
          }
          case FX.RETRIGGER: {
            if (param <= 0) break;
            st.retriggerCounter++;
            if (st.retriggerCounter >= param) {
              st.retriggerCounter = 0;
              if (st.note >= 0 && channelAudibleByMixer(c)) {
                var inst = instrumentFor(c, { inst: st.inst });
                apu.noteOn(c, st.note, st.vol, {
                  duty: st.duty, envelope: inst.envelope,
                  decay: inst.decay, loop: inst.loop
                });
              }
            }
            break;
          }
        }
      }
    }
    function advanceRow() {
      var pat = currentPattern();
      if (pendingJump >= 0) {
        orderPos = pendingJump;
        rowPos = pendingBreak >= 0 ? pendingBreak : 0;
        pendingJump = -1;
        pendingBreak = -1;
        clampRowToPattern();
        notifyOrder();
        return true;
      }
      if (pendingBreak >= 0) {
        var breakRow = pendingBreak;
        pendingBreak = -1;
        if (!advanceOrder()) return false;
        rowPos = breakRow;
        clampRowToPattern();
        return true;
      }
      rowPos++;
      if (pat && rowPos >= pat.rows.length) {
        rowPos = 0;
        return advanceOrder();
      }
      return true;
    }
    function clampRowToPattern() {
      var pat = currentPattern();
      if (pat && rowPos >= pat.rows.length) rowPos = pat.rows.length - 1;
      if (rowPos < 0) rowPos = 0;
    }
    function advanceOrder() {
      orderPos++;
      if (orderPos >= currentSong.order.length) {
        if (loop) {
          orderPos = clampInt(currentSong.loopOrder || 0, 0, currentSong.order.length - 1);
        } else {
          orderPos = currentSong.order.length - 1;
          stopInternal(true);
          return false;
        }
      }
      notifyOrder();
      return true;
    }
    function notifyOrder() {
      if (onOrder) {
        try { onOrder({ order: orderPos, pattern: currentSong.order[orderPos] }); }
        catch (e) { /* 忽略回呼錯誤 */ }
      }
    }
    function stopInternal(ended) {
      playing = false;
      paused = false;
      for (var c = 0; c < 4; c++) {
        chanState[c].active = false;
        apu.noteOff(c);
      }
      if (ended && onEnd) {
        try { onEnd(); } catch (e) { /* 忽略回呼錯誤 */ }
      }
    }

    var player = {
      play: function (fromOrder, fromRow) {
        orderPos = clampInt(fromOrder || 0, 0, currentSong.order.length - 1);
        rowPos = fromRow || 0;
        clampRowToPattern();
        bpm = currentSong.bpm;
        frameAcc = 0;
        tickInRow = 0;
        pendingJump = -1;
        pendingBreak = -1;
        rowsPlayed = 0;
        playing = true;
        paused = false;
        triggerRow();
        return true;
      },
      stop: function () {
        stopInternal(false);
        orderPos = 0;
        rowPos = 0;
        tickInRow = 0;
        frameAcc = 0;
      },
      pause: function () {
        if (playing) {
          paused = true;
          for (var c = 0; c < 4; c++) apu.noteOff(c);
        }
      },
      resume: function () {
        if (playing && paused) {
          paused = false;
          triggerRow();
        }
      },
      // 每幀（60fps）呼叫一次；回傳是否仍在播放
      stepFrame: function () {
        if (!playing || paused) return false;
        tickInRow++;
        tickEffects();
        frameAcc += 1;
        var fpr = 3600 / (bpm * (currentSong.rowsPerBeat || 4));
        while (frameAcc >= fpr) {
          frameAcc -= fpr;
          tickInRow = 0;
          if (!advanceRow()) {
            if (driveApu) { apu.updateSfx(); apu.step(CYCLES_PER_FRAME); }
            return false;
          }
          triggerRow();
        }
        if (driveApu) {
          apu.updateSfx();
          apu.step(CYCLES_PER_FRAME);
        }
        return playing;
      },
      setSong: function (newSong, keepPlaying) {
        var wasPlaying = playing && keepPlaying;
        currentSong = normalizeSong(newSong);
        bpm = currentSong.bpm;
        orderPos = 0;
        rowPos = 0;
        chanState = [freshChanState(), freshChanState(), freshChanState(), freshChanState()];
        if (wasPlaying) player.play();
        else stopInternal(false);
      },
      getSong: function () { return currentSong; },
      seek: function (order, row) {
        orderPos = clampInt(order || 0, 0, currentSong.order.length - 1);
        rowPos = row || 0;
        clampRowToPattern();
        frameAcc = 0;
        tickInRow = 0;
        if (playing && !paused) triggerRow();
      },
      setBpm: function (value) {
        bpm = clampInt(value, 40, 255);
        return bpm;
      },
      getBpm: function () { return bpm; },
      setLoop: function (value) { loop = !!value; },
      setChannelMuted: function (channel, mutedFlag) {
        var idx = resolveChannel(channel);
        if (idx < 0) return false;
        mutedChannels[idx] = !!mutedFlag;
        if (mutedFlag) apu.noteOff(idx);
        return true;
      },
      setSoloChannel: function (channel) {
        soloChannel = channel === null || channel === undefined
          ? -1 : resolveChannel(channel);
        for (var c = 0; c < 4; c++) {
          if (!channelAudibleByMixer(c)) apu.noteOff(c);
        }
        return soloChannel;
      },
      getChannelState: function (channel) {
        var idx = resolveChannel(channel);
        if (idx < 0) return null;
        var st = chanState[idx];
        return {
          index: idx, note: st.note,
          noteName: st.note >= 0 ? midiToName(st.note) : '---',
          active: st.active, vol: st.vol, duty: st.duty,
          period: st.period, fx: st.fx, param: st.param,
          muted: mutedChannels[idx]
        };
      },
      get playing() { return playing && !paused; },
      get paused() { return paused; },
      get position() {
        return {
          order: orderPos, row: rowPos,
          pattern: currentSong.order[orderPos],
          tick: tickInRow, bpm: bpm, rowsPlayed: rowsPlayed
        };
      },
      get song() { return currentSong; },
      get apu() { return apu; }
    };
    return player;
  }

  /* ============================================================
   * 內建示範歌曲（原創旋律，以產生器組裝）
   * plan.patterns[] = {chords:[[根音名,和弦型] x 小節數],
   *                    lead:[每小節一個 [[音名,列數],...] 樂句],
   *                    drum:'16 字元鼓型', bass:'drive|bounce|half'}
   * ============================================================ */
  function chordRootPc(rootName) {
    var midi = nameToMidi(rootName + '4');
    return midi % 12;
  }
  function addDrumBar(song, patternIdx, startRow, drumPattern, volScale) {
    var pat = song.patterns[patternIdx];
    volScale = volScale === undefined ? 1 : volScale;
    for (var i = 0; i < drumPattern.length && startRow + i < pat.rows.length; i++) {
      var ch = drumPattern[i];
      if (ch === '.' || ch === ' ') continue;
      var note, vol, gate;
      if (ch === 'k') { note = 36; vol = 13; gate = 3; }
      else if (ch === 's') { note = 62; vol = 12; gate = 3; }
      else if (ch === 'h') { note = 96; vol = 7; gate = 1; }
      else if (ch === 'H') { note = 86; vol = 9; gate = 4; }
      else if (ch === 't') { note = 50; vol = 11; gate = 2; }
      else continue;
      pat.rows[startRow + i][3] = normalizeCell({
        note: note, vol: clampInt(Math.round(vol * volScale), 0, 15)
      });
      var offRow = startRow + i + gate;
      if (offRow < pat.rows.length && offRow < startRow + 16 &&
          pat.rows[offRow][3].note === NOTE_NONE) {
        pat.rows[offRow][3] = normalizeCell({ note: NOTE_OFF });
      }
    }
  }
  function addBassBar(song, patternIdx, startRow, rootPc, style, vol) {
    var root = 36 + rootPc;
    if (root > 47) root -= 12;
    var seq = [];
    var i;
    if (style === 'drive') {
      for (i = 0; i < 8; i++) {
        seq.push([root + (i % 4 === 3 ? 12 : 0), 2, vol]);
      }
    } else if (style === 'half') {
      seq = [[root, 8, vol], [root + 7, 8, vol]];
    } else { // bounce
      seq = [
        [root, 4, vol], [root, 2, vol - 2], [root + 12, 2, vol],
        [root, 4, vol], [root + 7, 2, vol - 1], [root + 12, 2, vol]
      ];
    }
    writeSequence(song, patternIdx, 2, startRow, seq, {});
  }
  function addChordArpBar(song, patternIdx, startRow, rootPc, chordType, vol, stepRows) {
    var root = 60 + rootPc;
    if (root > 67) root -= 12;
    var notes = chordNotes(root, chordType);
    var seq = [];
    var count = Math.floor(16 / stepRows);
    for (var i = 0; i < count; i++) {
      var note = notes[i % notes.length] + (Math.floor(i / notes.length) % 2) * 12;
      seq.push([note, stepRows, vol]);
    }
    writeSequence(song, patternIdx, 1, startRow, seq, {});
  }
  function addLeadPhrase(song, patternIdx, startRow, phrase, vol) {
    var pat = song.patterns[patternIdx];
    var row = startRow;
    phrase.forEach(function (item) {
      var note = item[0];
      var len = item[1] || 4;
      var v = item[2] === undefined ? vol : item[2];
      if (row < pat.rows.length && note !== null) {
        var cell = { note: note === 'off' ? NOTE_OFF : nameToMidi(note), vol: v };
        if (len >= 8 && cell.note >= 0) {
          cell.fx = FX.VIBRATO;
          cell.param = 0x43; // 速度 4、深度 3
        }
        pat.rows[row][0] = normalizeCell(cell);
      }
      row += len;
    });
    return row;
  }
  function buildSongFromPlan(plan) {
    var song = createSong({
      title: plan.title, author: plan.author || 'WhiskyBoss',
      bpm: plan.bpm, rowsPerPattern: plan.rows,
      patterns: plan.patterns.length, order: plan.order,
      loop: plan.loop, loopOrder: plan.loopOrder || 0
    });
    if (plan.instruments) song.instruments = plan.instruments;
    plan.patterns.forEach(function (patPlan, pi) {
      song.patterns[pi].name = patPlan.name || ('段落 ' + (pi + 1));
      var bars = Math.floor(plan.rows / 16);
      for (var bar = 0; bar < bars; bar++) {
        var startRow = bar * 16;
        var chord = patPlan.chords[bar % patPlan.chords.length];
        var rootPc = chordRootPc(chord[0]);
        if (patPlan.lead && patPlan.lead[bar]) {
          addLeadPhrase(song, pi, startRow, patPlan.lead[bar],
            plan.leadVol || 12);
        }
        if (patPlan.arp !== false) {
          addChordArpBar(song, pi, startRow, rootPc, chord[1],
            plan.arpVol || 7, patPlan.arpStep || plan.arpStep || 2);
        }
        addBassBar(song, pi, startRow, rootPc,
          patPlan.bass || plan.bass || 'bounce', plan.bassVol || 13);
        var drum = patPlan.drum || plan.drum || 'k.h.s.h.k.h.s.h.';
        if (patPlan.drumFill && bar === bars - 1) drum = patPlan.drumFill;
        addDrumBar(song, pi, startRow, drum, plan.drumVolScale);
      }
    });
    return normalizeSong(song);
  }

  function buildTitleTheme() {
    return buildSongFromPlan({
      title: 'WhiskyBoss 主題曲', bpm: 132, rows: 64,
      order: [0, 1, 2, 3, 1, 2, 3], loop: true, loopOrder: 1,
      drum: 'k.h.s.h.k.h.s.hh', bass: 'bounce',
      patterns: [
        {
          name: '主旋律 A', chords: [['C', 'major'], ['A', 'minor'], ['F', 'major'], ['G', 'major']],
          lead: [
            [['E5', 4], ['G5', 4], ['C6', 8]],
            [['B5', 4], ['A5', 4], ['G5', 4], ['E5', 4]],
            [['F5', 4], ['A5', 4], ['G5', 8]],
            [['D5', 4], ['G5', 4], ['B5', 8]]
          ],
          drumFill: 'k.h.s.h.k.k.s.tt'
        },
        {
          name: '主旋律 B', chords: [['C', 'major'], ['A', 'minor'], ['D', 'minor'], ['G', 'major']],
          lead: [
            [['C6', 4], ['B5', 2], ['A5', 2], ['G5', 4], ['E5', 4]],
            [['A5', 8], ['G5', 4], ['E5', 4]],
            [['F5', 4], ['E5', 4], ['D5', 8]],
            [['G5', 12], ['B5', 4]]
          ]
        },
        {
          name: '橋段', chords: [['F', 'major'], ['G', 'major'], ['E', 'minor'], ['A', 'minor']],
          lead: [
            [['A5', 4], ['C6', 4], ['A5', 4], ['F5', 4]],
            [['G5', 4], ['B5', 4], ['D6', 8]],
            [['E6', 4], ['D6', 4], ['B5', 4], ['G5', 4]],
            [['A5', 16]]
          ],
          drumFill: 'k.h.s.h.s.s.k.tt'
        },
        {
          name: '結尾', chords: [['F', 'major'], ['G', 'major'], ['C', 'major'], ['C', 'major']],
          lead: [
            [['F5', 4], ['E5', 4], ['D5', 4], ['E5', 4]],
            [['D5', 4], ['B4', 4], ['G4', 8]],
            [['C5', 4], ['E5', 4], ['G5', 4], ['C6', 4]],
            [['E6', 16]]
          ],
          drumFill: 'k.h.s.h.k...k...'
        }
      ]
    });
  }
  function buildLevelLoop() {
    return buildSongFromPlan({
      title: '像素地牢', bpm: 152, rows: 64,
      order: [0, 1, 0, 2, 3, 2], loop: true,
      drum: 'k.hhs.h.k.hhs.h.', bass: 'drive', arpStep: 1, arpVol: 6,
      patterns: [
        {
          name: '地牢 A', chords: [['A', 'minor'], ['A', 'minor'], ['F', 'major'], ['E', 'major']],
          lead: [
            [['A4', 2], ['C5', 2], ['E5', 4], ['D5', 2], ['C5', 2], ['B4', 4]],
            [['A4', 2], ['C5', 2], ['E5', 4], ['A5', 8]],
            [['F5', 4], ['E5', 4], ['D5', 4], ['C5', 4]],
            [['B4', 4], ['G#4', 4], ['E4', 8]]
          ],
          drumFill: 'k.hhs.h.s.s.t.tt'
        },
        {
          name: '地牢 B', chords: [['A', 'minor'], ['A', 'minor'], ['D', 'minor'], ['E', 'major']],
          lead: [
            [['E5', 2], ['E5', 2], ['F5', 4], ['E5', 2], ['D5', 2], ['C5', 4]],
            [['D5', 2], ['D5', 2], ['E5', 4], ['C5', 8]],
            [['D5', 4], ['F5', 4], ['A5', 4], ['F5', 4]],
            [['G#5', 8], ['E5', 8]]
          ]
        },
        {
          name: '地牢 C', chords: [['F', 'major'], ['G', 'major'], ['A', 'minor'], ['A', 'minor']],
          lead: [
            [['F5', 2], ['A5', 2], ['C6', 4], ['A5', 4], ['F5', 4]],
            [['G5', 2], ['B5', 2], ['D6', 4], ['B5', 4], ['G5', 4]],
            [['A5', 4], ['G5', 2], ['F5', 2], ['E5', 4], ['D5', 4]],
            [['C5', 4], ['B4', 4], ['A4', 8]]
          ],
          drumFill: 'k.hhs.h.k.k.s.tt'
        },
        {
          name: '地牢 D', chords: [['D', 'minor'], ['E', 'major'], ['A', 'minor'], ['E', 'major']],
          lead: [
            [['D5', 4], ['F5', 4], ['E5', 4], ['D5', 4]],
            [['E5', 4], ['G#5', 4], ['B5', 8]],
            [['A5', 2], ['G5', 2], ['F5', 2], ['E5', 2], ['D5', 2], ['C5', 2], ['B4', 4]],
            [['A4', 16]]
          ]
        }
      ]
    });
  }
  function buildVictoryJingle() {
    return buildSongFromPlan({
      title: '勝利小號', bpm: 144, rows: 32,
      order: [0, 1, 2, 3], loop: false,
      drum: 'k...s...k...s...', bass: 'half', arpStep: 4, arpVol: 8,
      patterns: [
        {
          name: '號角 A', chords: [['C', 'major'], ['F', 'major']],
          lead: [
            [['C5', 4], ['E5', 4], ['G5', 8]],
            [['A5', 4], ['F5', 4], ['C6', 8]]
          ]
        },
        {
          name: '號角 B', chords: [['C', 'major'], ['G', 'major']],
          lead: [
            [['G5', 4], ['E5', 4], ['C5', 8]],
            [['D5', 4], ['G5', 4], ['B5', 8]]
          ]
        },
        {
          name: '號角 C', chords: [['A', 'minor'], ['F', 'major']],
          lead: [
            [['A5', 4], ['G5', 4], ['E5', 4], ['C5', 4]],
            [['F5', 4], ['A5', 4], ['C6', 8]]
          ]
        },
        {
          name: '結尾', chords: [['G', 'major'], ['C', 'major']],
          lead: [
            [['B5', 4], ['D6', 4], ['G5', 8]],
            [['E6', 8], ['C6', 8]]
          ],
          drumFill: 'k...s...k.......'
        }
      ]
    });
  }
  var DEMO_SONGS = [buildTitleTheme(), buildLevelLoop(), buildVictoryJingle()];

  // 依種子產生一段原創旋律（tracker「隨機作曲」用，決定性）
  function generateMelody(opts) {
    opts = opts || {};
    var seed = opts.seed || 1;
    var rngState = (seed >>> 0) || 0x9E3779B9;
    function rand() {
      rngState ^= (rngState << 13) >>> 0; rngState >>>= 0;
      rngState ^= rngState >> 17;
      rngState ^= (rngState << 5) >>> 0; rngState >>>= 0;
      return rngState / 4294967296;
    }
    var root = opts.root === undefined ? nameToMidi('C5') : opts.root;
    var scale = SCALES[opts.scale] || SCALES.major;
    var bars = clampInt(opts.bars || 4, 1, 16);
    var degree = 0;
    var phrases = [];
    for (var bar = 0; bar < bars; bar++) {
      var phrase = [];
      var rowsLeft = 16;
      while (rowsLeft > 0) {
        var choices = [2, 2, 4, 4, 4, 8].filter(function (d) { return d <= rowsLeft; });
        var dur = choices[Math.floor(rand() * choices.length)];
        if (rand() < 0.12) {
          phrase.push([null, dur]);
        } else {
          var step = Math.floor(rand() * 5) - 2;
          degree = clamp(degree + step, -scale.length, scale.length * 2 - 1);
          var octave = Math.floor(degree / scale.length);
          var idx = ((degree % scale.length) + scale.length) % scale.length;
          phrase.push([root + octave * 12 + scale[idx], dur]);
        }
        rowsLeft -= dur;
      }
      phrases.push(phrase);
    }
    return phrases;
  }
  function generateSong(opts) {
    opts = opts || {};
    var phrases = generateMelody(opts);
    var chords = opts.chords || [['C', 'major'], ['A', 'minor'], ['F', 'major'], ['G', 'major']];
    var patterns = [];
    for (var p = 0; p < 4; p++) {
      var lead = [];
      for (var bar = 0; bar < 4; bar++) {
        var phrase = phrases[(p * 4 + bar) % phrases.length];
        lead.push(phrase.map(function (item) {
          return [item[0] === null ? null : midiToName(item[0]), item[1]];
        }));
      }
      patterns.push({
        name: '產生段落 ' + (p + 1),
        chords: [0, 1, 2, 3].map(function (i) { return chords[(p + i) % chords.length]; }),
        lead: lead
      });
    }
    return buildSongFromPlan({
      title: opts.title || '隨機旋律', bpm: opts.bpm || 140, rows: 64,
      order: [0, 1, 2, 3], loop: true,
      drum: opts.drum || 'k.h.s.h.k.h.s.h.', bass: opts.bass || 'bounce',
      patterns: patterns
    });
  }

  /* ============================================================
   * WebAudio 橋接：lookahead 排程 buffer source 串流
   * headless（無 window/AudioContext）回傳 null。
   * opts: {volume, driveTiming, bufferSeconds, destination}
   * driveTiming:true 時依渲染秒數推進 apu 幀計數器與 SFX
   * （獨立播放用；主機迴圈已 step 時不要開）。
   * ============================================================ */
  function createAudioOutput(apu, opts) {
    opts = opts || {};
    var AC = null;
    if (typeof window !== 'undefined') {
      AC = window.AudioContext || window.webkitAudioContext || null;
    }
    if (!AC) return null;
    var ctx = opts.context || null;
    var gainNode = null;
    var analyser = null;
    var timer = null;
    var nextTime = 0;
    var playing = false;
    var volume = opts.volume === undefined ? 0.9 : clamp(opts.volume, 0, 1);
    var bufferSeconds = opts.bufferSeconds || 0.12;
    var driveTiming = !!opts.driveTiming;
    var framesRendered = 0;

    function ensureContext() {
      if (!ctx) {
        ctx = new AC();
        gainNode = ctx.createGain();
        gainNode.gain.value = volume;
        analyser = ctx.createAnalyser();
        analyser.fftSize = 2048;
        gainNode.connect(analyser);
        analyser.connect(opts.destination || ctx.destination);
      }
      return ctx;
    }
    function scheduleChunk() {
      if (!playing || !ctx) return;
      while (nextTime < ctx.currentTime + bufferSeconds * 2) {
        var count = Math.round(bufferSeconds * ctx.sampleRate);
        if (driveTiming) {
          var frames = Math.round(bufferSeconds * 60);
          for (var f = 0; f < frames; f++) {
            apu.updateSfx();
            apu.step(CYCLES_PER_FRAME);
          }
        }
        var samples = apu.renderSamples(count, ctx.sampleRate);
        var buffer = ctx.createBuffer(1, count, ctx.sampleRate);
        buffer.getChannelData(0).set(samples);
        var source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(gainNode);
        source.start(Math.max(nextTime, ctx.currentTime));
        nextTime = Math.max(nextTime, ctx.currentTime) + bufferSeconds;
        framesRendered += count;
      }
    }
    return {
      start: function () {
        ensureContext();
        if (ctx.state === 'suspended' && ctx.resume) ctx.resume();
        if (playing) return true;
        playing = true;
        nextTime = ctx.currentTime + 0.05;
        scheduleChunk();
        timer = setInterval(scheduleChunk, 40);
        return true;
      },
      stop: function () {
        playing = false;
        if (timer) { clearInterval(timer); timer = null; }
        // 已排程的 buffer 會自然播完（最長約 2 個 chunk）
      },
      setVolume: function (v) {
        volume = clamp(v, 0, 1);
        if (gainNode) gainNode.gain.value = volume;
        return volume;
      },
      getVolume: function () { return volume; },
      isPlaying: function () { return playing; },
      getContext: function () { return ctx; },
      getAnalyser: function () { ensureContext(); return analyser; },
      getSampleRate: function () { ensureContext(); return ctx.sampleRate; },
      getState: function () {
        return {
          playing: playing, volume: volume,
          sampleRate: ctx ? ctx.sampleRate : null,
          contextState: ctx ? ctx.state : 'none',
          framesRendered: framesRendered
        };
      },
      close: function () {
        this.stop();
        if (ctx && ctx.close) ctx.close();
        ctx = null;
        gainNode = null;
        analyser = null;
      }
    };
  }

  // 一鍵播放歌曲（瀏覽器）：建立 APU+player+輸出+60fps 計時器
  // headless 回傳 null。回傳 handle {apu, player, output, stop()}
  function playSong(song, opts) {
    opts = opts || {};
    if (typeof window === 'undefined') return null;
    var apu = createApu();
    var output = createAudioOutput(apu, { volume: opts.volume });
    if (!output) return null;
    var player = createPlayer(apu, song, {
      loop: opts.loop, driveApu: true,
      onRow: opts.onRow, onOrder: opts.onOrder, onEnd: opts.onEnd
    });
    var timer = null;
    var handle = {
      apu: apu, player: player, output: output,
      start: function () {
        output.start();
        player.play();
        if (!timer) {
          timer = setInterval(function () {
            if (!player.stepFrame() && !player.playing) handle.stop();
          }, 1000 / 60);
        }
      },
      stop: function () {
        if (timer) { clearInterval(timer); timer = null; }
        player.stop();
        output.stop();
      },
      setVolume: function (v) { return output.setVolume(v); }
    };
    if (opts.autoplay !== false) handle.start();
    return handle;
  }

  /* ============================================================
   * 匯出
   * ============================================================ */
  emu.APU = {
    CPU_CLOCK: CPU_CLOCK,
    CYCLES_PER_FRAME: CYCLES_PER_FRAME,
    SOUND_START: SOUND_START,
    SOUND_END: SOUND_END,
    CHANNEL_NAMES: CHANNEL_NAMES,
    CHANNEL_LABELS: CHANNEL_LABELS,
    CHANNEL_TYPES: CHANNEL_TYPES,
    DUTY_CYCLES: DUTY_CYCLES,
    DUTY_NAMES: DUTY_NAMES,
    NOISE_PERIODS: NOISE_PERIODS,
    TRIANGLE_STEPS: TRIANGLE_STEPS,
    LENGTH_TABLE: LENGTH_TABLE,
    REGISTERS: REGISTERS,
    REG_BY_NAME: REG_BY_NAME,
    NOTE_NAMES: NOTE_NAMES,
    FREQ_TABLE: FREQ_TABLE,
    PERIOD_TABLE_SQUARE: PERIOD_TABLE_SQUARE,
    PERIOD_TABLE_TRIANGLE: PERIOD_TABLE_TRIANGLE,
    create: createApu,
    createAudioOutput: createAudioOutput,
    noteToPeriod: noteToPeriod,
    periodToFreq: periodToFreq,
    freqToPeriod: freqToPeriod,
    periodToNote: periodToNote,
    noteToFreq: midiToFreq,
    freqToNote: freqToMidi,
    midiToName: midiToName,
    nameToMidi: nameToMidi,
    noteToNoiseIndex: noteToNoiseIndex,
    noiseIndexToFreq: noiseIndexToFreq,
    resolveChannel: resolveChannel,
    describeReg: describeReg,
    listSfx: listSfx,
    getSfxDefinition: getSfxDefinition,
    SFX_NAMES: SFX_NAMES,
    analyzeSamples: analyzeSamples,
    estimatePitch: estimatePitch
  };

  emu.Tracker = {
    FX: FX,
    FX_NAMES: FX_NAMES,
    FX_DESCRIPTIONS: FX_DESCRIPTIONS,
    NOTE_NONE: NOTE_NONE,
    NOTE_OFF: NOTE_OFF,
    SCALES: SCALES,
    CHORD_TYPES: CHORD_TYPES,
    createSong: createSong,
    normalizeSong: normalizeSong,
    cloneSong: cloneSong,
    validateSong: validateSong,
    emptyCell: emptyCell,
    normalizeCell: normalizeCell,
    isEmptyCell: isEmptyCell,
    setCell: setCell,
    getCell: getCell,
    addPattern: addPattern,
    duplicatePattern: duplicatePattern,
    clearPattern: clearPattern,
    transposeSong: transposeSong,
    writeSequence: writeSequence,
    createPlayer: createPlayer,
    serializeSong: serializeSong,
    parseSong: parseSong,
    songToAsm: songToAsm,
    asmBytesToSong: asmBytesToSong,
    songToMidiBytes: songToMidiBytes,
    songToWavBytes: songToWavBytes,
    renderSong: renderSong,
    encodeWav: encodeWav,
    parseWavHeader: parseWavHeader,
    songStats: songStats,
    songDurationSeconds: songDurationSeconds,
    framesPerRow: framesPerRow,
    formatCell: formatCell,
    formatPattern: formatPattern,
    scaleNotes: scaleNotes,
    chordNotes: chordNotes,
    quantizeToScale: quantizeToScale,
    generateMelody: generateMelody,
    generateSong: generateSong,
    playSong: playSong,
    DEMO_SONGS: DEMO_SONGS
  };

  // 便利別名（其他模組可能用到的名字）
  emu.noteToPeriod = noteToPeriod;
  emu.periodToFreq = periodToFreq;
  emu.midiToName = midiToName;
  emu.nameToMidi = nameToMidi;
  emu.SOUND_REGISTERS = REGISTERS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
