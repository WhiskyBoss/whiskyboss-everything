var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var RPG = KOS.rpg = KOS.rpg || {};

  /* ============================================================
     WhiskyBoss Everything — RPG 即時戰鬥引擎 (rpg-combat)
     純邏輯、零外部相依、可在 Node vm 以 stub KOS 載入。
     座標單位為「格」(tile)，時間單位為秒。所有隨機皆走
     battle state 的 rng，確保 simulateCombat 同種子可重現。
     兄弟模組 (derivedStats / SKILLS / applyStatus / tickStatuses /
     ENEMY_ABILITIES / rollEnemyLoot / gainXp / makeRng) 皆於
     呼叫當下解析並有完整 fallback，單獨載入亦可運作。
     ============================================================ */

  /* ---------------- 基礎工具 ---------------- */

  function clamp(v, min, max) {
    if (min > max) { var t = min; min = max; max = t; }
    if (v < min) return min;
    if (v > max) return max;
    return v;
  }

  function clamp01(v) { return clamp(v, 0, 1); }

  function lerp(a, b, t) { return a + (b - a) * t; }

  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  // 從物件多個候選欄位取第一個有限數值，皆無則回傳預設。
  function firstNum(obj, keys, dflt) {
    if (!obj) return dflt;
    for (var i = 0; i < keys.length; i++) {
      var v = obj[keys[i]];
      if (isNum(v)) return v;
    }
    return dflt;
  }

  function firstStr(obj, keys, dflt) {
    if (!obj) return dflt;
    for (var i = 0; i < keys.length; i++) {
      var v = obj[keys[i]];
      if (typeof v === 'string' && v.length) return v;
    }
    return dflt;
  }

  function dist(x0, y0, x1, y1) {
    var dx = x1 - x0, dy = y1 - y0;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function distC(a, b) { return dist(a.x, a.y, b.x, b.y); }

  function angleTo(x0, y0, x1, y1) { return Math.atan2(y1 - y0, x1 - x0); }

  // 兩角度差，結果落在 [-PI, PI]。
  function angleDiff(a, b) {
    var d = a - b;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  function round1(v) { return Math.round(v * 10) / 10; }

  // 機率欄位正規化：0~1.5 視為比例，>1.5 視為百分比 (例如 95 -> 0.95)。
  function normChance(v, dflt) {
    if (!isNum(v)) return dflt;
    if (v > 1.5) return clamp01(v / 100);
    return clamp01(v);
  }

  // 爆擊傷害正規化：1.5 / 150 / 0.5(加成) 三種寫法皆接受，統一為倍率。
  function normCritDmg(v, dflt) {
    if (!isNum(v)) return dflt;
    if (v > 10) return clamp(v / 100, 1, 6);
    if (v < 1) return clamp(1 + v, 1, 6);
    return clamp(v, 1, 6);
  }

  // 抗性正規化：-1~1 視為減傷比例；1~3 視為承受倍率；>3 視為百分比減傷。
  // 回傳承受倍率 (1 = 無抗性，0.5 = 減半，1.5 = 弱點)。
  function normResist(v) {
    if (!isNum(v)) return 1;
    if (v > 3) return clamp(1 - v / 100, 0, 3);
    if (v > 1) return clamp(v, 0, 3);
    return clamp(1 - v, 0, 3);
  }

  function hashStr(s) {
    var h = 2166136261;
    s = String(s);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function idHash(id) { return hashStr(id || 'x') % 1000 / 1000; }

  /* ---------------- 隨機 (可重現) ---------------- */

  function hashSeed(seed) {
    if (isNum(seed)) return (Math.floor(Math.abs(seed)) >>> 0) || 1;
    if (typeof seed === 'string' && seed.length) return hashStr(seed) || 1;
    return 1;
  }

  // mulberry32：小而快的種子 PRNG，回傳 [0,1) 浮點。
  function mulberry32(seed) {
    var a = hashSeed(seed);
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // 把各種 rng 形狀 (函式 / {next} / {random} / {float}) 統一成函式。
  function wrapRng(r) {
    if (typeof r === 'function') {
      return function () {
        var v = r();
        return isNum(v) ? clamp01(v) : 0.5;
      };
    }
    if (r && typeof r === 'object') {
      var fn = r.next || r.random || r.float || r.rand;
      if (typeof fn === 'function') {
        return function () {
          var v = fn.call(r);
          if (v && typeof v === 'object' && isNum(v.value)) v = v.value;
          return isNum(v) ? clamp01(v) : 0.5;
        };
      }
    }
    return null;
  }

  // 優先用兄弟模組 RPG.makeRng，否則用內建 mulberry32。
  function makeRng(seed) {
    if (typeof RPG.makeRng === 'function') {
      try {
        var wrapped = wrapRng(RPG.makeRng(seed));
        if (wrapped) return wrapped;
      } catch (e) { /* 落入 fallback */ }
    }
    return mulberry32(seed);
  }

  function rngRange(rng, a, b) { return a + rng() * (b - a); }
  function rngInt(rng, a, b) { return a + Math.floor(rng() * (b - a + 1)); }
  function rngChance(rng, p) { return rng() < p; }

  function rngPick(rng, arr) {
    if (!arr || !arr.length) return null;
    return arr[Math.floor(rng() * arr.length) % arr.length];
  }

  function rngShuffle(rng, arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  // 加權挑選：items 為 [{item, weight}]，weight<=0 者忽略。
  function rngWeighted(rng, items) {
    var total = 0, i;
    for (i = 0; i < items.length; i++) {
      if (items[i].weight > 0) total += items[i].weight;
    }
    if (total <= 0) return null;
    var roll = rng() * total;
    for (i = 0; i < items.length; i++) {
      if (items[i].weight <= 0) continue;
      roll -= items[i].weight;
      if (roll <= 0) return items[i].item;
    }
    return items[items.length - 1].item;
  }

  /* ---------------- 元素系統 ---------------- */

  var ELEMENTS = {
    physical: { name: '物理', icon: '⚔️', color: '#e8e8e8' },
    fire:     { name: '火焰', icon: '🔥', color: '#ff7043' },
    ice:      { name: '寒冰', icon: '❄️', color: '#4fc3f7' },
    lightning:{ name: '雷電', icon: '⚡', color: '#ffee58' },
    earth:    { name: '大地', icon: '🪨', color: '#a1887f' },
    wind:     { name: '疾風', icon: '🌪️', color: '#a5d6a7' },
    water:    { name: '流水', icon: '💧', color: '#42a5f5' },
    holy:     { name: '神聖', icon: '✨', color: '#fff9c4' },
    dark:     { name: '暗影', icon: '🌑', color: '#9575cd' },
    poison:   { name: '劇毒', icon: '☠️', color: '#9ccc65' },
    arcane:   { name: '奧術', icon: '🔮', color: '#ba68c8' },
    nature:   { name: '自然', icon: '🌿', color: '#66bb6a' }
  };

  // 相剋表：key 元素對 value 元素造成 +25% 傷害。
  var ELEMENT_BEATS = {
    fire: ['ice', 'nature'],
    ice: ['wind', 'earth'],
    lightning: ['water'],
    water: ['fire'],
    earth: ['lightning'],
    wind: ['earth'],
    holy: ['dark'],
    dark: ['holy'],
    poison: ['nature'],
    nature: ['earth', 'water']
  };

  // 中文/別名元素名對照，讓兄弟模組的寫法也能通。
  var ELEMENT_ALIAS = {
    '火': 'fire', '冰': 'ice', '雷': 'lightning', '電': 'lightning',
    '土': 'earth', '地': 'earth', '風': 'wind', '水': 'water',
    '光': 'holy', '聖': 'holy', '暗': 'dark', '毒': 'poison',
    '奧': 'arcane', '自然': 'nature', '物': 'physical',
    'flame': 'fire', 'frost': 'ice', 'cold': 'ice', 'thunder': 'lightning',
    'electric': 'lightning', 'light': 'holy', 'shadow': 'dark',
    'none': 'physical', 'normal': 'physical'
  };

  function normElement(el) {
    if (!el || typeof el !== 'string') return 'physical';
    var key = el.toLowerCase();
    if (ELEMENTS[key]) return key;
    if (ELEMENT_ALIAS[key]) return ELEMENT_ALIAS[key];
    if (ELEMENT_ALIAS[el]) return ELEMENT_ALIAS[el];
    return 'physical';
  }

  function elementInfo(el) { return ELEMENTS[normElement(el)]; }

  // 元素承受倍率：抗性表優先，其次相剋表，其次同元素減傷。
  function elementMultiplier(element, defender) {
    var el = normElement(element);
    if (el === 'physical') return 1;
    var ref = defender && defender.ref ? defender.ref : defender;
    var res = null;
    if (defender && defender.resistances) res = defender.resistances;
    else if (ref && ref.resistances) res = ref.resistances;
    else if (ref && ref.resist) res = ref.resist;
    if (res && isNum(res[el])) return normResist(res[el]);
    var defEl = normElement(
      (defender && defender.element) || (ref && ref.element) || 'physical');
    if (defEl === el) return 0.6;
    var beats = ELEMENT_BEATS[el];
    if (beats && beats.indexOf(defEl) >= 0) return 1.25;
    var beatenBy = ELEMENT_BEATS[defEl];
    if (beatenBy && beatenBy.indexOf(el) >= 0) return 0.85;
    return 1;
  }

  /* ---------------- 狀態效果定義 ----------------
     mods 欄位語意：
       atkMult/matkMult/defMult/mdefMult/speedMult 乘數
       critAdd/dodgeAdd/accAdd 機率加成 (比例)
       regenHp/regenMp 每秒回復 (可為 maxHp 比例 regenHpPct)
       lifesteal 吸血比例、thorns 固定反傷、reflect 反傷比例
       damageTakenMult 承受傷害乘數、damageDealtMult 造成傷害乘數
       healMult 治療乘數、shieldPerSec 每秒護盾
     flags：stun/root/silence/fear/stealth/taunt/invulnerable/superArmor
     dot：每 tick 傷害 = dotFlat + dotPct*maxHp (以 potency 縮放)
  --------------------------------------------------- */

  var STATUS_DEFS = {
    poison:    { name: '中毒', icon: '☠️', kind: 'debuff', duration: 6, tick: 1, dotFlat: 3, dotPct: 0.012, element: 'poison', stackable: true, maxStacks: 5 },
    burn:      { name: '燃燒', icon: '🔥', kind: 'debuff', duration: 5, tick: 1, dotFlat: 4, dotPct: 0.01, element: 'fire', stackable: true, maxStacks: 3 },
    bleed:     { name: '流血', icon: '🩸', kind: 'debuff', duration: 6, tick: 1, dotFlat: 3, dotPct: 0.014, element: 'physical', stackable: true, maxStacks: 5 },
    freeze:    { name: '凍結', icon: '🧊', kind: 'debuff', duration: 2.5, flags: { stun: true }, mods: { damageTakenMult: 1.15 } },
    stun:      { name: '暈眩', icon: '💫', kind: 'debuff', duration: 2, flags: { stun: true } },
    slow:      { name: '緩速', icon: '🐌', kind: 'debuff', duration: 4, mods: { speedMult: 0.55 } },
    chill:     { name: '冰冷', icon: '❄️', kind: 'debuff', duration: 4, mods: { speedMult: 0.7, accAdd: -0.05 } },
    root:      { name: '定身', icon: '🌿', kind: 'debuff', duration: 3, flags: { root: true } },
    silence:   { name: '沉默', icon: '🤐', kind: 'debuff', duration: 4, flags: { silence: true } },
    blind:     { name: '致盲', icon: '🙈', kind: 'debuff', duration: 4, mods: { accAdd: -0.35, critAdd: -0.1 } },
    fear:      { name: '恐懼', icon: '😱', kind: 'debuff', duration: 3, flags: { fear: true } },
    charm:     { name: '魅惑', icon: '💗', kind: 'debuff', duration: 4, flags: { charm: true } },
    vulnerable:{ name: '易傷', icon: '🎯', kind: 'debuff', duration: 6, mods: { damageTakenMult: 1.25 } },
    atk_down:  { name: '攻擊下降', icon: '⬇️', kind: 'debuff', duration: 8, mods: { atkMult: 0.8, matkMult: 0.8 } },
    def_down:  { name: '防禦下降', icon: '🛡️', kind: 'debuff', duration: 8, mods: { defMult: 0.7, mdefMult: 0.7 } },
    curse:     { name: '詛咒', icon: '👁️', kind: 'debuff', duration: 10, mods: { atkMult: 0.85, defMult: 0.85, healMult: 0.5 } },
    taunt:     { name: '嘲諷', icon: '📢', kind: 'debuff', duration: 4, flags: { taunt: true } },
    regen:     { name: '再生', icon: '💚', kind: 'buff', duration: 8, tick: 1, hotFlat: 4, hotPct: 0.015 },
    haste:     { name: '加速', icon: '💨', kind: 'buff', duration: 6, mods: { speedMult: 1.35 } },
    atk_up:    { name: '攻擊提升', icon: '⬆️', kind: 'buff', duration: 10, mods: { atkMult: 1.25, matkMult: 1.25 } },
    def_up:    { name: '防禦提升', icon: '🛡️', kind: 'buff', duration: 10, mods: { defMult: 1.4, mdefMult: 1.4 } },
    crit_up:   { name: '銳利', icon: '🎯', kind: 'buff', duration: 10, mods: { critAdd: 0.2, critDmgAdd: 0.3 } },
    dodge_up:  { name: '靈巧', icon: '🍃', kind: 'buff', duration: 8, mods: { dodgeAdd: 0.2, speedMult: 1.1 } },
    shield_aura:{ name: '護盾光環', icon: '🔰', kind: 'buff', duration: 8, mods: { shieldPerSec: 6 } },
    thorns:    { name: '荊棘', icon: '🌵', kind: 'buff', duration: 10, mods: { thorns: 5, reflect: 0.1 } },
    lifesteal: { name: '吸血', icon: '🧛', kind: 'buff', duration: 8, mods: { lifesteal: 0.2 } },
    stealth:   { name: '隱形', icon: '👻', kind: 'buff', duration: 6, flags: { stealth: true }, mods: { critAdd: 0.5 } },
    invulnerable:{ name: '無敵', icon: '⭐', kind: 'buff', duration: 2, flags: { invulnerable: true } },
    super_armor:{ name: '霸體', icon: '🦾', kind: 'buff', duration: 6, flags: { superArmor: true }, mods: { damageTakenMult: 0.9 } },
    berserk:   { name: '狂暴', icon: '😡', kind: 'buff', duration: 8, mods: { atkMult: 1.4, speedMult: 1.2, damageTakenMult: 1.15 } },
    enrage:    { name: '激怒', icon: '🔥', kind: 'buff', duration: 9999, mods: { atkMult: 1.5, speedMult: 1.25 } },
    focus:     { name: '專注', icon: '🧘', kind: 'buff', duration: 10, mods: { accAdd: 0.15, critAdd: 0.1, regenMp: 2 } },
    mana_flow: { name: '魔力湧流', icon: '💙', kind: 'buff', duration: 10, mods: { regenMp: 4, matkMult: 1.15 } },
    guard:     { name: '守護', icon: '🛡️', kind: 'buff', duration: 6, mods: { damageTakenMult: 0.7 } },
    weakened:  { name: '虛弱', icon: '🥀', kind: 'debuff', duration: 6, mods: { damageDealtMult: 0.75, speedMult: 0.85 } },
    marked:    { name: '標記', icon: '🏹', kind: 'debuff', duration: 10, mods: { damageTakenMult: 1.2, dodgeAdd: -0.15 } },
    wet:       { name: '潮濕', icon: '💧', kind: 'debuff', duration: 6, mods: {}, wet: true },
    shocked:   { name: '感電', icon: '⚡', kind: 'debuff', duration: 4, tick: 1, dotFlat: 2, dotPct: 0.006, element: 'lightning', mods: { speedMult: 0.85 } }
  };

  var STATUS_ALIAS = {
    '中毒': 'poison', '燃燒': 'burn', '流血': 'bleed', '凍結': 'freeze',
    '暈眩': 'stun', '緩速': 'slow', '定身': 'root', '沉默': 'silence',
    '恐懼': 'fear', '再生': 'regen', '加速': 'haste', '嘲諷': 'taunt',
    'burning': 'burn', 'poisoned': 'poison', 'bleeding': 'bleed',
    'frozen': 'freeze', 'stunned': 'stun', 'slowed': 'slow',
    'rooted': 'root', 'silenced': 'silence', 'feared': 'fear',
    'attack_up': 'atk_up', 'defense_up': 'def_up',
    'attack_down': 'atk_down', 'defense_down': 'def_down'
  };

  function normStatusId(id) {
    if (!id || typeof id !== 'string') return null;
    if (STATUS_DEFS[id]) return id;
    if (STATUS_ALIAS[id]) return STATUS_ALIAS[id];
    return id; // 未知 id 仍保留，交給兄弟模組或通用處理
  }

  function statusDef(id) {
    return STATUS_DEFS[normStatusId(id)] || null;
  }

  /* ---------------- 連擊系統 ---------------- */

  var COMBO_TIERS = [
    { at: 80, mult: 1.6, name: '神話連擊！' },
    { at: 50, mult: 1.45, name: '無雙連擊！' },
    { at: 35, mult: 1.35, name: '狂暴連擊！' },
    { at: 20, mult: 1.25, name: '疾風連擊！' },
    { at: 10, mult: 1.15, name: '連擊！' },
    { at: 5, mult: 1.07, name: '小試身手' },
    { at: 0, mult: 1, name: '' }
  ];

  function comboTier(combo) {
    combo = Math.max(0, Math.floor(combo || 0));
    for (var i = 0; i < COMBO_TIERS.length; i++) {
      if (combo >= COMBO_TIERS[i].at) {
        var next = i > 0 ? COMBO_TIERS[i - 1] : null;
        return {
          combo: combo,
          mult: COMBO_TIERS[i].mult,
          name: COMBO_TIERS[i].name,
          nextAt: next ? next.at : null,
          nextName: next ? next.name : null
        };
      }
    }
    return { combo: combo, mult: 1, name: '', nextAt: 5, nextName: '小試身手' };
  }

  function comboMultiplier(combo) { return comboTier(combo).mult; }

  /* ---------------- 內建技能表 (fallback) ----------------
     兄弟模組 RPG.SKILLS / RPG.ENEMY_ABILITIES 有同 id 時以其為準；
     此表保證單獨載入、或角色未配技能時，戰鬥仍完整可玩。
     kind: damage/heal/buff/debuff/aoe/projectile/summon/drain/
           shield/taunt/dash/multi/channel/execute/revive/cleanse
  ------------------------------------------------------- */

  var BUILTIN_SKILLS = {
    power_strike: { name: '強力打擊', icon: '💥', kind: 'damage', power: 1.6, mpCost: 6, cooldown: 5, range: 1.7, element: 'physical' },
    double_slash: { name: '二連斬', icon: '⚔️', kind: 'multi', power: 0.85, hits: 2, mpCost: 8, cooldown: 7, range: 1.7, element: 'physical' },
    whirlwind: { name: '旋風斬', icon: '🌪️', kind: 'aoe', power: 1.3, mpCost: 14, cooldown: 12, range: 0, radius: 2.2, selfCentered: true, element: 'physical', telegraph: 0.35 },
    shield_bash: { name: '盾擊', icon: '🛡️', kind: 'damage', power: 1.1, mpCost: 8, cooldown: 9, range: 1.7, element: 'physical', status: 'stun', statusChance: 0.65, statusDuration: 1.6 },
    taunt: { name: '嘲諷怒吼', icon: '📢', kind: 'taunt', power: 0, mpCost: 8, cooldown: 12, range: 5, radius: 5, element: 'physical' },
    guard_stance: { name: '守護姿態', icon: '🔰', kind: 'buff', power: 0, mpCost: 10, cooldown: 18, range: 0, target: 'self', status: 'guard', statusDuration: 6, shield: 40 },
    backstab: { name: '背刺', icon: '🗡️', kind: 'damage', power: 2.1, mpCost: 10, cooldown: 8, range: 1.7, element: 'physical', critBonus: 0.25, behindBonus: 1.4 },
    poison_blade: { name: '淬毒刃', icon: '☠️', kind: 'damage', power: 1.15, mpCost: 8, cooldown: 9, range: 1.7, element: 'poison', status: 'poison', statusChance: 0.9, statusDuration: 6 },
    shadow_step: { name: '影步', icon: '👻', kind: 'dash', power: 1.5, mpCost: 12, cooldown: 11, range: 6, element: 'dark', status: 'stealth', statusTarget: 'self', statusChance: 1, statusDuration: 3 },
    execute: { name: '處決', icon: '☠️', kind: 'execute', power: 1.8, mpCost: 12, cooldown: 14, range: 1.8, element: 'physical', executeThreshold: 0.35, executeBonus: 2.2 },
    fireball: { name: '火球術', icon: '🔥', kind: 'projectile', power: 1.9, mpCost: 12, cooldown: 6, range: 8, element: 'fire', magic: true, projectileSpeed: 9, splash: 1.4, status: 'burn', statusChance: 0.5, statusDuration: 5 },
    frost_bolt: { name: '寒冰箭', icon: '❄️', kind: 'projectile', power: 1.5, mpCost: 9, cooldown: 5, range: 8, element: 'ice', magic: true, projectileSpeed: 11, status: 'chill', statusChance: 0.85, statusDuration: 4 },
    lightning_strike: { name: '落雷', icon: '⚡', kind: 'aoe', power: 2.0, mpCost: 16, cooldown: 11, range: 8, radius: 2.0, element: 'lightning', magic: true, telegraph: 0.7, status: 'shocked', statusChance: 0.6, statusDuration: 4 },
    meteor: { name: '隕石術', icon: '☄️', kind: 'aoe', power: 3.0, mpCost: 30, cooldown: 24, range: 9, radius: 3.0, element: 'fire', magic: true, telegraph: 1.4, castTime: 1.2, status: 'burn', statusChance: 0.8, statusDuration: 6 },
    blizzard: { name: '暴風雪', icon: '🌨️', kind: 'channel', power: 0.7, mpCost: 22, cooldown: 20, range: 8, radius: 3.2, element: 'ice', magic: true, channelTime: 3, channelTick: 0.75, status: 'chill', statusChance: 0.7, statusDuration: 3 },
    arcane_missiles: { name: '奧術飛彈', icon: '🔮', kind: 'multi', power: 0.65, hits: 4, mpCost: 14, cooldown: 10, range: 8, element: 'arcane', magic: true, projectile: true, projectileSpeed: 10 },
    heal: { name: '治療術', icon: '💚', kind: 'heal', power: 0, healPower: 2.2, mpCost: 12, cooldown: 5, range: 8, target: 'ally', element: 'holy', magic: true },
    greater_heal: { name: '強效治療', icon: '💖', kind: 'heal', power: 0, healPower: 3.6, mpCost: 24, cooldown: 12, range: 8, target: 'ally', element: 'holy', magic: true, castTime: 1.0 },
    mass_heal: { name: '群體治療', icon: '🌟', kind: 'heal', power: 0, healPower: 1.7, mpCost: 28, cooldown: 20, range: 0, target: 'allAllies', element: 'holy', magic: true },
    renew: { name: '回春術', icon: '🌿', kind: 'buff', power: 0, mpCost: 10, cooldown: 8, range: 8, target: 'ally', element: 'nature', magic: true, status: 'regen', statusDuration: 8 },
    holy_shield: { name: '聖光護盾', icon: '🔰', kind: 'shield', power: 0, mpCost: 14, cooldown: 16, range: 8, target: 'ally', element: 'holy', magic: true, shield: 70 },
    cleanse: { name: '淨化', icon: '🕊️', kind: 'cleanse', power: 0, mpCost: 10, cooldown: 10, range: 8, target: 'ally', element: 'holy', magic: true },
    revive: { name: '復活術', icon: '🪽', kind: 'revive', power: 0, mpCost: 40, cooldown: 60, range: 6, target: 'deadAlly', element: 'holy', magic: true, revivePct: 0.4, castTime: 2.0 },
    smite: { name: '懲擊', icon: '✨', kind: 'damage', power: 1.6, mpCost: 10, cooldown: 6, range: 8, element: 'holy', magic: true },
    drain_life: { name: '生命汲取', icon: '🧛', kind: 'drain', power: 1.5, mpCost: 14, cooldown: 10, range: 7, element: 'dark', magic: true, drainRatio: 0.6 },
    curse: { name: '詛咒', icon: '👁️', kind: 'debuff', power: 0, mpCost: 10, cooldown: 12, range: 8, element: 'dark', magic: true, status: 'curse', statusDuration: 10 },
    fear: { name: '恐懼術', icon: '😱', kind: 'debuff', power: 0, mpCost: 14, cooldown: 18, range: 7, element: 'dark', magic: true, status: 'fear', statusDuration: 3 },
    aimed_shot: { name: '瞄準射擊', icon: '🏹', kind: 'damage', power: 2.0, mpCost: 10, cooldown: 8, range: 9, element: 'physical', projectile: true, projectileSpeed: 16, critBonus: 0.2 },
    multishot: { name: '多重射擊', icon: '🎯', kind: 'aoe', power: 1.25, mpCost: 14, cooldown: 12, range: 8, radius: 2.4, element: 'physical', telegraph: 0.4 },
    poison_arrow: { name: '毒箭', icon: '☠️', kind: 'projectile', power: 1.2, mpCost: 8, cooldown: 7, range: 9, element: 'poison', projectileSpeed: 14, status: 'poison', statusChance: 0.9, statusDuration: 6 },
    mark_target: { name: '獵人標記', icon: '🏹', kind: 'debuff', power: 0, mpCost: 6, cooldown: 14, range: 9, element: 'physical', status: 'marked', statusDuration: 10 },
    battle_shout: { name: '戰鬥怒吼', icon: '📣', kind: 'buff', power: 0, mpCost: 12, cooldown: 24, range: 0, target: 'allAllies', status: 'atk_up', statusDuration: 10 },
    war_drums: { name: '戰鼓', icon: '🥁', kind: 'buff', power: 0, mpCost: 14, cooldown: 26, range: 0, target: 'allAllies', status: 'haste', statusDuration: 8 },
    iron_wall: { name: '鐵壁', icon: '🧱', kind: 'buff', power: 0, mpCost: 14, cooldown: 26, range: 0, target: 'allAllies', status: 'def_up', statusDuration: 10 },
    second_wind: { name: '回氣', icon: '🌬️', kind: 'heal', power: 0, healPower: 0, healPct: 0.22, mpCost: 0, cooldown: 40, range: 0, target: 'self', element: 'nature' },
    summon_spirit: { name: '召喚精靈', icon: '🧚', kind: 'summon', power: 0, mpCost: 26, cooldown: 45, range: 3, element: 'arcane', magic: true,
      summon: { name: '奧術精靈', icon: '🧚', hpRatio: 0.45, atkRatio: 0.55, matkRatio: 0.8, range: 6, duration: 30, aiType: 'caster' } },
    summon_wolf: { name: '召喚戰狼', icon: '🐺', kind: 'summon', power: 0, mpCost: 22, cooldown: 40, range: 2, element: 'nature',
      summon: { name: '戰狼', icon: '🐺', hpRatio: 0.6, atkRatio: 0.7, matkRatio: 0.2, range: 1.4, duration: 30, aiType: 'melee' } },
    earth_spike: { name: '地刺', icon: '🪨', kind: 'aoe', power: 1.7, mpCost: 14, cooldown: 10, range: 7, radius: 1.8, element: 'earth', magic: true, telegraph: 0.6, status: 'root', statusChance: 0.5, statusDuration: 2 },
    wind_blade: { name: '風刃', icon: '🌪️', kind: 'projectile', power: 1.45, mpCost: 9, cooldown: 5, range: 8, element: 'wind', magic: true, projectileSpeed: 13, pierce: true },
    tidal_wave: { name: '海嘯', icon: '🌊', kind: 'aoe', power: 1.8, mpCost: 20, cooldown: 16, range: 7, radius: 2.8, element: 'water', magic: true, telegraph: 0.9, knockback: 3, status: 'wet', statusChance: 1, statusDuration: 6 },
    life_bloom: { name: '生命綻放', icon: '🌸', kind: 'heal', power: 0, healPower: 1.2, mpCost: 16, cooldown: 14, range: 8, target: 'ally', element: 'nature', magic: true, status: 'regen', statusDuration: 8 }
  };

  var BUILTIN_ENEMY_ABILITIES = {
    slam: { name: '重擊', icon: '💥', kind: 'damage', power: 1.7, mpCost: 0, cooldown: 7, range: 1.9, element: 'physical' },
    bite: { name: '撕咬', icon: '🦷', kind: 'damage', power: 1.4, mpCost: 0, cooldown: 5, range: 1.6, element: 'physical', status: 'bleed', statusChance: 0.5, statusDuration: 5 },
    spit: { name: '毒液噴吐', icon: '☠️', kind: 'projectile', power: 1.3, mpCost: 0, cooldown: 6, range: 7, element: 'poison', projectileSpeed: 9, status: 'poison', statusChance: 0.8, statusDuration: 6 },
    fire_breath: { name: '火焰吐息', icon: '🔥', kind: 'aoe', power: 1.9, mpCost: 0, cooldown: 13, range: 5, radius: 2.4, element: 'fire', telegraph: 1.0, status: 'burn', statusChance: 0.7, statusDuration: 5 },
    frost_nova: { name: '冰霜新星', icon: '❄️', kind: 'aoe', power: 1.4, mpCost: 0, cooldown: 12, range: 0, radius: 2.6, selfCentered: true, element: 'ice', magic: true, telegraph: 0.6, status: 'chill', statusChance: 0.9, statusDuration: 4 },
    dark_bolt: { name: '暗影箭', icon: '🌑', kind: 'projectile', power: 1.6, mpCost: 0, cooldown: 5, range: 8, element: 'dark', magic: true, projectileSpeed: 10 },
    heal_ally: { name: '治療同伴', icon: '💚', kind: 'heal', power: 0, healPower: 2.0, mpCost: 0, cooldown: 8, range: 8, target: 'ally', element: 'nature', magic: true },
    roar: { name: '咆哮', icon: '🦁', kind: 'debuff', power: 0, mpCost: 0, cooldown: 16, range: 0, radius: 4.5, target: 'allEnemies', element: 'physical', status: 'atk_down', statusDuration: 7 },
    summon_minions: { name: '召喚爪牙', icon: '👹', kind: 'summon', power: 0, mpCost: 0, cooldown: 25, range: 3, element: 'dark', magic: true,
      summon: { name: '爪牙', icon: '👹', hpRatio: 0.28, atkRatio: 0.45, matkRatio: 0.3, range: 1.4, duration: 45, aiType: 'melee' } },
    enrage_self: { name: '狂怒', icon: '😡', kind: 'buff', power: 0, mpCost: 0, cooldown: 30, range: 0, target: 'self', status: 'berserk', statusDuration: 9 },
    web: { name: '蛛網', icon: '🕸️', kind: 'projectile', power: 0.7, mpCost: 0, cooldown: 9, range: 7, element: 'nature', projectileSpeed: 10, status: 'root', statusChance: 0.85, statusDuration: 2.5 },
    charge: { name: '衝鋒', icon: '🐗', kind: 'dash', power: 1.6, mpCost: 0, cooldown: 10, range: 7, element: 'physical', knockback: 2, status: 'stun', statusChance: 0.4, statusDuration: 1.2 },
    venom_cloud: { name: '毒霧', icon: '☁️', kind: 'aoe', power: 0.55, mpCost: 0, cooldown: 15, range: 7, radius: 2.6, element: 'poison', magic: true, telegraph: 0.8, lingering: 6, status: 'poison', statusChance: 0.8, statusDuration: 5 },
    bone_throw: { name: '擲骨', icon: '🦴', kind: 'projectile', power: 1.25, mpCost: 0, cooldown: 4.5, range: 8, element: 'physical', projectileSpeed: 12 },
    curse_hex: { name: '邪咒', icon: '👁️', kind: 'debuff', power: 0, mpCost: 0, cooldown: 12, range: 8, element: 'dark', magic: true, status: 'curse', statusDuration: 9 },
    ground_slam: { name: '震地', icon: '🌋', kind: 'aoe', power: 2.1, mpCost: 0, cooldown: 15, range: 0, radius: 3.2, selfCentered: true, element: 'earth', telegraph: 1.2, status: 'stun', statusChance: 0.55, statusDuration: 1.4 },
    tail_sweep: { name: '掃尾', icon: '🦎', kind: 'aoe', power: 1.5, mpCost: 0, cooldown: 9, range: 0, radius: 2.4, selfCentered: true, element: 'physical', telegraph: 0.6, knockback: 3 }
  };

  // 依職業/定位關鍵字給未配技能的角色一組合理預設技能。
  var ROLE_DEFAULT_SKILLS = [
    { match: ['tank', 'warrior', 'knight', 'paladin', 'guardian', '戰士', '騎士', '坦克', '聖騎'], skills: ['taunt', 'shield_bash', 'guard_stance'] },
    { match: ['healer', 'priest', 'cleric', 'druid', 'shaman', '治療', '牧師', '祭司', '德魯伊', '薩滿'], skills: ['heal', 'holy_shield', 'smite'] },
    { match: ['mage', 'wizard', 'sorcerer', 'warlock', '法師', '術士', '巫師'], skills: ['fireball', 'frost_bolt', 'lightning_strike'] },
    { match: ['rogue', 'assassin', 'thief', '盜賊', '刺客'], skills: ['backstab', 'poison_blade', 'shadow_step'] },
    { match: ['archer', 'hunter', 'ranger', '弓箭', '獵人', '遊俠'], skills: ['aimed_shot', 'multishot', 'mark_target'] },
    { match: ['bard', 'support', '吟遊', '輔助'], skills: ['battle_shout', 'heal', 'war_drums'] },
    { match: ['summoner', '召喚'], skills: ['summon_spirit', 'drain_life', 'curse'] }
  ];

  var ENEMY_DEFAULT_ABILITIES = [
    { match: ['caster', 'mage', 'shaman', 'witch', '法師', '薩滿', '女巫'], abilities: ['dark_bolt', 'curse_hex'] },
    { match: ['healer', 'priest', '治療', '祭司'], abilities: ['heal_ally', 'dark_bolt'] },
    { match: ['ranged', 'archer', 'sniper', '弓', '射手'], abilities: ['bone_throw', 'web'] },
    { match: ['brute', 'ogre', 'giant', 'boss', '巨', '首領'], abilities: ['slam', 'ground_slam', 'roar'] },
    { match: ['beast', 'wolf', 'spider', '野獸', '狼', '蜘蛛'], abilities: ['bite', 'charge'] },
    { match: ['dragon', '龍'], abilities: ['fire_breath', 'tail_sweep', 'roar'] }
  ];

  /* ---------------- 技能正規化與查詢 ---------------- */

  var KIND_ALIAS = {
    attack: 'damage', strike: 'damage', single: 'damage',
    area: 'aoe', nova: 'aoe', zone: 'aoe',
    bolt: 'projectile', shot: 'projectile', missile: 'projectile',
    healing: 'heal', restore: 'heal',
    buffs: 'buff', debuffs: 'debuff', dot: 'debuff',
    call: 'summon', minion: 'summon',
    leech: 'drain', siphon: 'drain',
    barrier: 'shield', ward: 'shield',
    provoke: 'taunt', leap: 'dash', charge: 'dash', blink: 'dash',
    multihit: 'multi', combo: 'multi',
    channeled: 'channel', beam: 'channel',
    finisher: 'execute', resurrect: 'revive', dispel: 'cleanse'
  };

  function normKind(raw, skill) {
    var k = firstStr(skill, ['kind', 'type', 'category', 'effectType'], '');
    k = k.toLowerCase();
    if (KIND_ALIAS[k]) k = KIND_ALIAS[k];
    var known = ['damage', 'heal', 'buff', 'debuff', 'aoe', 'projectile',
      'summon', 'drain', 'shield', 'taunt', 'dash', 'multi', 'channel',
      'execute', 'revive', 'cleanse'];
    if (known.indexOf(k) >= 0) return k;
    // 由欄位推測
    if (skill.summon || skill.summonId) return 'summon';
    if (isNum(skill.healPower) || isNum(skill.heal) || isNum(skill.healPct)) return 'heal';
    if (isNum(skill.radius) && skill.radius > 0) return 'aoe';
    if (skill.projectile || isNum(skill.projectileSpeed)) return 'projectile';
    if (isNum(skill.hits) && skill.hits > 1) return 'multi';
    if ((skill.status || skill.statusId) &&
        !(isNum(skill.power) && skill.power > 0) &&
        !(isNum(skill.multiplier) && skill.multiplier > 0)) {
      var def = statusDef(skill.status || skill.statusId);
      return def && def.kind === 'buff' ? 'buff' : 'debuff';
    }
    return 'damage';
  }

  function normTarget(raw, kind) {
    var t = (raw || '').toString().toLowerCase();
    if (['self', 'ally', 'allallies', 'allenemies', 'enemy', 'deadenemy',
         'deadally', 'any', 'ground', 'point'].indexOf(t) >= 0) {
      var map = { allallies: 'allAllies', allenemies: 'allEnemies',
                  deadally: 'deadAlly', deadenemy: 'deadEnemy' };
      return map[t] || t;
    }
    if (t === 'all_allies' || t === 'party' || t === 'allies') return 'allAllies';
    if (t === 'all_enemies' || t === 'enemies') return 'allEnemies';
    if (t === 'dead_ally') return 'deadAlly';
    if (kind === 'heal' || kind === 'shield' || kind === 'cleanse' ||
        kind === 'revive') return kind === 'revive' ? 'deadAlly' : 'ally';
    if (kind === 'buff') return 'self';
    if (kind === 'summon') return 'ground';
    return 'enemy';
  }

  // 把任意形狀的技能物件正規化成引擎內部格式 (不改原物件)。
  function normalizeSkill(raw, idHint) {
    if (!raw || typeof raw !== 'object') return null;
    var id = firstStr(raw, ['id', 'skillId', 'key'], idHint || 'skill');
    var kind = normKind(raw, raw);
    var power = firstNum(raw, ['power', 'multiplier', 'damageMult', 'dmgMult',
      'coef', 'coefficient', 'scaling'], NaN);
    if (!isNum(power)) {
      // power 可能是絕對傷害值：若有 flatDamage 類欄位則 power=0
      power = isNum(raw.flatDamage) || isNum(raw.damage) ? 0 : 1;
    }
    var statusRaw = raw.status || raw.statusId || raw.applyStatus ||
      raw.debuff || raw.buff || null;
    var statusId = null, statusDuration = NaN, statusChance = NaN;
    if (typeof statusRaw === 'string') statusId = normStatusId(statusRaw);
    else if (statusRaw && typeof statusRaw === 'object') {
      statusId = normStatusId(statusRaw.id || statusRaw.statusId);
      statusDuration = firstNum(statusRaw, ['duration', 'time'], NaN);
      statusChance = firstNum(statusRaw, ['chance', 'procChance'], NaN);
    }
    if (Array.isArray(raw.statuses) && raw.statuses.length && !statusId) {
      var s0 = raw.statuses[0];
      statusId = normStatusId(typeof s0 === 'string' ? s0 : s0.id);
    }
    var s = {
      id: id,
      name: firstStr(raw, ['name', 'title'], id),
      icon: firstStr(raw, ['icon', 'emoji'], '✨'),
      kind: kind,
      power: power,
      flatDamage: firstNum(raw, ['flatDamage', 'damage', 'baseDamage'], 0),
      healPower: firstNum(raw, ['healPower', 'healMult', 'healCoef'], 0),
      healFlat: firstNum(raw, ['healFlat', 'healAmount'], 0),
      healPct: firstNum(raw, ['healPct', 'healPercent'], 0),
      mpCost: firstNum(raw, ['mpCost', 'manaCost', 'cost', 'mp', 'mana'], 0),
      hpCostPct: firstNum(raw, ['hpCostPct'], 0),
      cooldown: Math.max(0, firstNum(raw, ['cooldown', 'cd', 'coolDown'], 0)),
      range: firstNum(raw, ['range', 'reach', 'castRange'], kind === 'buff' ? 0 : 6),
      radius: firstNum(raw, ['radius', 'aoeRadius', 'area', 'splashRadius'], 0),
      element: normElement(raw.element || raw.elementType),
      magic: !!(raw.magic || raw.isMagic ||
        (raw.damageType && String(raw.damageType).toLowerCase() === 'magic')),
      target: normTarget(raw.target || raw.targetType || raw.affects, kind),
      castTime: Math.max(0, firstNum(raw, ['castTime', 'cast', 'castingTime'], 0)),
      channelTime: Math.max(0, firstNum(raw, ['channelTime', 'channel'], 0)),
      channelTick: Math.max(0.2, firstNum(raw, ['channelTick', 'tickInterval'], 0.75)),
      hits: Math.max(1, Math.floor(firstNum(raw, ['hits', 'hitCount', 'strikes'], 1))),
      projectile: !!(raw.projectile || kind === 'projectile' ||
        isNum(raw.projectileSpeed)),
      projectileSpeed: firstNum(raw, ['projectileSpeed', 'speed'], 10),
      pierce: !!raw.pierce,
      splash: firstNum(raw, ['splash'], 0),
      telegraph: firstNum(raw, ['telegraph', 'delay', 'warningTime'],
        kind === 'aoe' ? 0.6 : 0),
      lingering: firstNum(raw, ['lingering', 'zoneDuration', 'duration2'], 0),
      status: statusId,
      statusChance: isNum(statusChance) ? normChance(statusChance, 1)
        : normChance(firstNum(raw, ['statusChance', 'procChance'], NaN), 1),
      statusDuration: isNum(statusDuration) ? statusDuration
        : firstNum(raw, ['statusDuration'], NaN),
      statusTarget: raw.statusTarget || null,
      shield: firstNum(raw, ['shield', 'shieldAmount'], 0),
      shieldPct: firstNum(raw, ['shieldPct'], 0),
      drainRatio: firstNum(raw, ['drainRatio', 'lifesteal'], 0.5),
      knockback: firstNum(raw, ['knockback', 'knock'], 0),
      critBonus: normChance(firstNum(raw, ['critBonus', 'critChanceBonus'], NaN), 0),
      behindBonus: firstNum(raw, ['behindBonus'], 1),
      executeThreshold: firstNum(raw, ['executeThreshold'], 0.35),
      executeBonus: firstNum(raw, ['executeBonus'], 2),
      revivePct: firstNum(raw, ['revivePct'], 0.35),
      selfCentered: !!raw.selfCentered,
      summon: raw.summon || null,
      summonId: raw.summonId || null,
      minPhase: firstNum(raw, ['minPhase', 'phase'], 0),
      hpBelow: firstNum(raw, ['hpBelow', 'hpThreshold'], NaN),
      hpAbove: firstNum(raw, ['hpAbove'], NaN),
      requiresStealth: !!raw.requiresStealth,
      breaksStealth: raw.breaksStealth !== false,
      description: firstStr(raw, ['description', 'desc'], ''),
      raw: raw
    };
    if (s.kind === 'aoe' && s.radius <= 0) s.radius = 2.2;
    if (s.kind === 'taunt' && s.radius <= 0) s.radius = Math.max(3, s.range);
    if (s.kind === 'channel' && s.channelTime <= 0) s.channelTime = 3;
    if (s.kind === 'drain' && s.power <= 0) s.power = 1.4;
    if (s.kind === 'heal' && s.healPower <= 0 && s.healFlat <= 0 &&
        s.healPct <= 0) s.healPower = 1.8;
    return s;
  }

  // 從 map 或 array 形狀的技能表查詢。
  function lookupInTable(table, id) {
    if (!table || !id) return null;
    if (Array.isArray(table)) {
      for (var i = 0; i < table.length; i++) {
        var it = table[i];
        if (it && (it.id === id || it.skillId === id || it.key === id)) return it;
      }
      return null;
    }
    if (typeof table === 'object') return table[id] || null;
    return null;
  }

  function lookupSkill(id) {
    if (!id) return null;
    if (typeof id === 'object') return normalizeSkill(id, id.id);
    var raw = lookupInTable(RPG.SKILLS, id) || BUILTIN_SKILLS[id] ||
      lookupInTable(RPG.ENEMY_ABILITIES, id) || BUILTIN_ENEMY_ABILITIES[id];
    return raw ? normalizeSkill(raw, id) : null;
  }

  function lookupEnemyAbility(id) {
    if (!id) return null;
    if (typeof id === 'object') return normalizeSkill(id, id.id);
    var raw = lookupInTable(RPG.ENEMY_ABILITIES, id) ||
      BUILTIN_ENEMY_ABILITIES[id] || lookupInTable(RPG.SKILLS, id) ||
      BUILTIN_SKILLS[id];
    return raw ? normalizeSkill(raw, id) : null;
  }

  function roleKeyOf(entity) {
    if (!entity) return '';
    return String(entity.role || entity.classId || entity.class ||
      entity.job || entity.aiType || entity.ai || entity.type || '')
      .toLowerCase();
  }

  function defaultSkillsFor(entity, team) {
    var key = roleKeyOf(entity);
    var i, j;
    if (team === 'enemy') {
      for (i = 0; i < ENEMY_DEFAULT_ABILITIES.length; i++) {
        var row = ENEMY_DEFAULT_ABILITIES[i];
        for (j = 0; j < row.match.length; j++) {
          if (key.indexOf(row.match[j]) >= 0) return row.abilities.slice();
        }
      }
      // 遠程/法系敵人給投射技能，近戰給重擊，避免全員同招。
      var range = firstNum(entity, ['attackRange', 'range'], 1.4);
      var matk = firstNum(entity, ['matk', 'magicAtk', 'int'], 0);
      var atk = firstNum(entity, ['atk', 'attack'], 0);
      if (range > 3 && matk > atk) return ['dark_bolt', 'curse_hex'];
      if (range > 3) return ['bone_throw'];
      return ['slam'];
    }
    for (i = 0; i < ROLE_DEFAULT_SKILLS.length; i++) {
      var prow = ROLE_DEFAULT_SKILLS[i];
      for (j = 0; j < prow.match.length; j++) {
        if (key.indexOf(prow.match[j]) >= 0) return prow.skills.slice();
      }
    }
    return ['power_strike', 'second_wind'];
  }

  // 取得戰鬥員可用技能 (正規化後)；角色自帶優先，否則依定位預設。
  function skillListFor(c) {
    if (c._skillCache) return c._skillCache;
    var ref = c.ref || {};
    var ids = ref.skills || ref.skillIds || ref.abilities ||
      ref.abilityIds || c.skills || null;
    var list = [];
    var seen = {};
    function add(idOrObj) {
      var sk = c.team === 'enemy' ? lookupEnemyAbility(idOrObj)
        : lookupSkill(idOrObj);
      if (sk && !seen[sk.id]) { seen[sk.id] = true; list.push(sk); }
    }
    if (Array.isArray(ids) && ids.length) {
      for (var i = 0; i < ids.length; i++) add(ids[i]);
    }
    if (!list.length) {
      var defaults = defaultSkillsFor(ref, c.team);
      for (var d = 0; d < defaults.length; d++) add(defaults[d]);
    }
    // 玩家隊伍保底回氣，避免無治療編成在長戰必死 (冷卻很長)。
    if (c.team === 'party' && !seen.second_wind &&
        !list.some(function (s) { return s.kind === 'heal'; })) {
      add('second_wind');
    }
    c._skillCache = list;
    return list;
  }

  function findSkill(c, skillId) {
    var list = skillListFor(c);
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === skillId) return list[i];
    }
    return c.team === 'enemy' ? lookupEnemyAbility(skillId)
      : lookupSkill(skillId);
  }

  /* ---------------- 戰鬥員 (combatant) 轉接 ---------------- */

  var combatantCounter = 0;

  // 無 derivedStats 時由基礎屬性粗算衍生值。
  function roughDerived(entity, team) {
    var st = entity.stats || entity.attributes || {};
    var level = Math.max(1, firstNum(entity, ['level', 'lv'], 1));
    var str = firstNum(st, ['str', 'strength'], firstNum(entity, ['str'], 10));
    var dex = firstNum(st, ['dex', 'dexterity'], firstNum(entity, ['dex'], 10));
    var intel = firstNum(st, ['int', 'intellect', 'intelligence'],
      firstNum(entity, ['int'], 10));
    var vit = firstNum(st, ['vit', 'vitality', 'con', 'constitution'],
      firstNum(entity, ['vit'], 10));
    var agi = firstNum(st, ['agi', 'agility', 'spd'],
      firstNum(entity, ['agi'], 10));
    var luk = firstNum(st, ['luk', 'luck'], firstNum(entity, ['luk'], 10));
    var wis = firstNum(st, ['wis', 'wisdom', 'spr', 'spirit'],
      firstNum(entity, ['wis'], 10));
    var isEnemy = team === 'enemy';
    return {
      level: level,
      maxHp: Math.round(90 + vit * 11 + level * 14),
      maxMp: Math.round(35 + intel * 3.5 + wis * 2 + level * 4),
      atk: Math.round(7 + str * 1.55 + dex * 0.35 + level * 1.8),
      matk: Math.round(7 + intel * 1.65 + wis * 0.3 + level * 1.8),
      def: Math.round(4 + vit * 0.75 + str * 0.25 + level * 1.1),
      mdef: Math.round(4 + wis * 0.75 + intel * 0.25 + level * 1.1),
      critChance: clamp(0.05 + dex * 0.0018 + luk * 0.0022, 0.01, 0.6),
      critDmg: 1.5 + luk * 0.004,
      dodge: clamp(0.03 + agi * 0.0022 + luk * 0.001, 0, 0.45),
      accuracy: clamp(0.92 + dex * 0.0012, 0.7, 0.995),
      speed: isEnemy ? 2.55 : 3.15,
      attackRange: 1.45,
      attackCooldown: 1.15
    };
  }

  // 優先兄弟模組 derivedStats，欄位別名全收，缺漏以粗算補齊。
  function derivedFor(entity, team) {
    var rough = roughDerived(entity, team);
    var d = null;
    if (team === 'party' && typeof RPG.derivedStats === 'function') {
      try { d = RPG.derivedStats(entity); } catch (e) { d = null; }
    }
    if (!d || typeof d !== 'object') d = {};
    function pick(keys, fallback) {
      var v = firstNum(d, keys, NaN);
      if (isNum(v)) return v;
      v = firstNum(entity, keys, NaN);
      return isNum(v) ? v : fallback;
    }
    var out = {
      level: Math.max(1, pick(['level', 'lv'], rough.level)),
      maxHp: Math.max(1, pick(['maxHp', 'hpMax', 'maxHealth', 'healthMax'], rough.maxHp)),
      maxMp: Math.max(0, pick(['maxMp', 'mpMax', 'maxMana', 'manaMax'], rough.maxMp)),
      atk: pick(['atk', 'attack', 'patk', 'physicalAtk'], rough.atk),
      matk: pick(['matk', 'magicAtk', 'matk_', 'magic', 'spellPower'], rough.matk),
      def: pick(['def', 'defense', 'pdef', 'armor'], rough.def),
      mdef: pick(['mdef', 'magicDef', 'magicDefense', 'resistance'], rough.mdef),
      critChance: normChance(pick(['critChance', 'crit', 'criticalChance', 'critRate'], rough.critChance), rough.critChance),
      critDmg: normCritDmg(pick(['critDmg', 'critDamage', 'criticalDamage', 'critMultiplier'], rough.critDmg), rough.critDmg),
      dodge: normChance(pick(['dodge', 'evasion', 'dodgeChance', 'eva'], rough.dodge), rough.dodge),
      accuracy: normChance(pick(['accuracy', 'hitRate', 'acc', 'hit'], rough.accuracy), rough.accuracy),
      speed: pick(['speed', 'moveSpeed', 'spd'], rough.speed),
      attackRange: pick(['attackRange', 'range', 'reach'], rough.attackRange),
      attackCooldown: pick(['attackCooldown', 'attackSpeed', 'atkCooldown', 'interval'], rough.attackCooldown),
      hpRegen: pick(['hpRegen', 'regenHp', 'healthRegen'], 0),
      mpRegen: pick(['mpRegen', 'regenMp', 'manaRegen'], team === 'party' ? 1.6 : 0.8),
      lifesteal: normChance(pick(['lifesteal', 'lifeSteal'], 0), 0),
      thorns: pick(['thorns'], 0),
      reflect: normChance(pick(['reflect', 'damageReflect'], 0), 0)
    };
    // attackSpeed 若以「每秒次數」表示 (<=3 且欄位名為 attackSpeed) 需換算。
    if (isNum(d.attackSpeed) && !isNum(d.attackCooldown) &&
        d.attackSpeed > 0 && d.attackSpeed <= 3) {
      out.attackCooldown = 1 / d.attackSpeed;
    } else if (isNum(entity.attackSpeed) && !isNum(entity.attackCooldown) &&
        entity.attackSpeed > 0 && entity.attackSpeed <= 3) {
      out.attackCooldown = 1 / entity.attackSpeed;
    }
    out.attackCooldown = clamp(out.attackCooldown, 0.35, 4);
    out.speed = clamp(out.speed, 0.4, 8);
    out.attackRange = clamp(out.attackRange, 0.8, 14);
    // 敵人速度若以格/秒以外尺度給值 (例如 120) 夾回合理範圍。
    if (team === 'enemy' && out.speed > 8) out.speed = 2.6;
    return out;
  }

  function inferAiType(entity, team, derived) {
    var raw = String(entity.aiType || entity.ai || entity.behavior ||
      entity.role || entity.classId || entity.class || '').toLowerCase();
    var table = [
      ['boss', ['boss', '首領', '魔王']],
      ['healer', ['healer', 'priest', 'cleric', '治療', '牧師', '祭司']],
      ['caster', ['caster', 'mage', 'wizard', 'warlock', 'shaman', '法師', '術士', '薩滿']],
      ['ranged', ['ranged', 'archer', 'hunter', 'sniper', '弓', '獵人', '射手']],
      ['assassin', ['assassin', 'rogue', '刺客', '盜賊']],
      ['tank', ['tank', 'guardian', 'knight', 'warrior', 'paladin', '坦克', '騎士', '戰士', '聖騎']],
      ['coward', ['coward', 'flee', '膽小', '逃跑']],
      ['support', ['support', 'bard', '輔助', '吟遊']],
      ['brute', ['brute', 'ogre', 'giant', '狂戰', '巨']],
      ['swarm', ['swarm', '蟲群', '群聚']]
    ];
    for (var i = 0; i < table.length; i++) {
      for (var j = 0; j < table[i][1].length; j++) {
        if (raw.indexOf(table[i][1][j]) >= 0) return table[i][0];
      }
    }
    if (entity.isBoss || entity.boss) return 'boss';
    if (team === 'party') return 'dps';
    if (derived.attackRange > 3.2) {
      return derived.matk > derived.atk ? 'caster' : 'ranged';
    }
    return 'melee';
  }

  // entity -> combatant。statusEffects 與 entity 共用同一陣列參照。
  function makeCombatant(entity, opts) {
    opts = opts || {};
    entity = entity || {};
    var team = opts.team === 'enemy' ? 'enemy' : 'party';
    var d = derivedFor(entity, team);
    var maxHp = d.maxHp;
    var hp = firstNum(entity, ['hp', 'health', 'currentHp'], maxHp);
    hp = clamp(hp, 0, maxHp);
    var maxMp = d.maxMp;
    var mp = firstNum(entity, ['mp', 'mana', 'currentMp'], maxMp);
    mp = clamp(mp, 0, Math.max(maxMp, mp));
    if (!Array.isArray(entity.statusEffects)) entity.statusEffects = [];
    var isBoss = !!(entity.isBoss || entity.boss ||
      inferAiType(entity, team, d) === 'boss');
    var c = {
      id: opts.id || entity.id || ('c' + (++combatantCounter)),
      ref: entity,
      team: team,
      name: firstStr(entity, ['name', 'title'], team === 'enemy' ? '敵人' : '夥伴'),
      icon: firstStr(entity, ['icon', 'emoji', 'sprite'], team === 'enemy' ? '👹' : '🧑'),
      level: d.level,
      x: isNum(opts.x) ? opts.x : firstNum(entity, ['x'], 0),
      y: isNum(opts.y) ? opts.y : firstNum(entity, ['y'], 0),
      spawnX: 0, spawnY: 0,
      hp: hp, maxHp: maxHp,
      mp: mp, maxMp: maxMp,
      atk: d.atk, matk: d.matk, def: d.def, mdef: d.mdef,
      critChance: d.critChance, critDmg: d.critDmg,
      dodge: d.dodge, accuracy: d.accuracy,
      speed: d.speed,
      attackRange: d.attackRange,
      attackCooldown: d.attackCooldown,
      hpRegen: d.hpRegen, mpRegen: d.mpRegen,
      lifesteal: d.lifesteal, thorns: d.thorns, reflect: d.reflect,
      element: normElement(entity.element),
      resistances: entity.resistances || entity.resist || null,
      cooldowns: {},
      statusEffects: entity.statusEffects,
      alive: hp > 0,
      escaped: false,
      combo: 0, comboTimer: 0, bestCombo: 0,
      shield: Math.max(0, firstNum(entity, ['shield'], 0)),
      threat: {},
      casting: null,
      dodging: 0, dodgeCooldown: 0,
      blocking: false,
      stamina: 100, maxStamina: 100,
      facing: team === 'enemy' ? Math.PI : 0,
      radius: isBoss ? 0.62 : 0.36,
      aiType: inferAiType(entity, team, d),
      role: roleKeyOf(entity),
      isBoss: isBoss,
      isSummon: !!opts.isSummon,
      ownerId: opts.ownerId || null,
      summonTimeLeft: isNum(opts.duration) ? opts.duration : Infinity,
      aggroRange: firstNum(entity, ['aggroRange', 'aggro'], 999),
      fleeAt: firstNum(entity, ['fleeAt', 'fleeThreshold'],
        inferAiType(entity, team, d) === 'coward' ? 0.35 : 0),
      phase: 1,
      phaseThresholds: null,
      enraged: false,
      intent: null,
      thinkTimer: idHash(String(opts.id || entity.id || entity.name || 'x')) * 0.2,
      attackTimer: 0.25 + idHash(String(entity.name || 'x')) * 0.4,
      statusTickAcc: 0,
      knock: null,
      patrolTarget: null, patrolTimer: 0,
      lastAttackerId: null,
      damageDealt: 0, damageTaken: 0, healingDone: 0, kills: 0,
      _skillCache: null,
      _effCache: null, _effTick: -1
    };
    c.spawnX = c.x; c.spawnY = c.y;
    if (isBoss) {
      var phases = entity.phases || entity.bossPhases;
      if (Array.isArray(phases) && phases.length) {
        c.phaseThresholds = phases.map(function (p) {
          return isNum(p) ? p : firstNum(p, ['hpPct', 'threshold', 'at'], 0.5);
        }).filter(function (v) { return v > 0 && v < 1; })
          .sort(function (a, b) { return b - a; });
      } else {
        c.phaseThresholds = [0.75, 0.5, 0.25];
      }
    }
    return c;
  }

  function syncRef(c) {
    if (!c || !c.ref) return;
    c.ref.hp = Math.max(0, Math.round(c.hp));
    if (isNum(c.ref.maxHp)) c.ref.maxHp = c.maxHp;
    c.ref.mp = Math.max(0, Math.round(c.mp));
    if (isNum(c.ref.maxMp)) c.ref.maxMp = c.maxMp;
  }

  /* ---------------- 狀態彙總與有效屬性 ---------------- */

  function statusEntryId(entry) {
    if (!entry) return null;
    if (typeof entry === 'string') return normStatusId(entry);
    return normStatusId(entry.id || entry.statusId || entry.type || entry.name);
  }

  function findStatus(c, id) {
    id = normStatusId(id);
    var list = c.statusEffects || [];
    for (var i = 0; i < list.length; i++) {
      if (statusEntryId(list[i]) === id) return list[i];
    }
    return null;
  }

  function hasStatus(c, id) { return !!findStatus(c, id); }

  // 彙總所有狀態的 mods / flags (含兄弟模組塞入的未知格式盡力解析)。
  function aggregateStatus(c) {
    var agg = {
      atkMult: 1, matkMult: 1, defMult: 1, mdefMult: 1, speedMult: 1,
      critAdd: 0, critDmgAdd: 0, dodgeAdd: 0, accAdd: 0,
      regenHp: 0, regenMp: 0, lifesteal: 0, thorns: 0, reflect: 0,
      damageTakenMult: 1, damageDealtMult: 1, healMult: 1,
      shieldPerSec: 0,
      flags: {}
    };
    var list = c.statusEffects || [];
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      var id = statusEntryId(entry);
      var def = STATUS_DEFS[id] || null;
      var stacks = (entry && isNum(entry.stacks)) ? entry.stacks : 1;
      var mods = (entry && entry.mods) || (def && def.mods) || null;
      if (mods) {
        var keys = Object.keys(mods);
        for (var k = 0; k < keys.length; k++) {
          var key = keys[k], v = mods[key];
          if (!isNum(v)) continue;
          if (key.slice(-4) === 'Mult') {
            // 乘數類以 (v-1)*stacks 疊加，避免指數爆炸
            agg[key] = (agg[key] || 1) * (1 + (v - 1) * stacks);
          } else if (agg.hasOwnProperty(key)) {
            agg[key] += v * stacks;
          }
        }
      }
      var flags = (entry && entry.flags) || (def && def.flags) || null;
      if (flags) {
        var fkeys = Object.keys(flags);
        for (var f = 0; f < fkeys.length; f++) {
          if (flags[fkeys[f]]) agg.flags[fkeys[f]] = entry;
        }
      }
      // 直接掛在 entry 上的旗標 (兄弟模組格式)
      if (entry && typeof entry === 'object') {
        ['stun', 'root', 'silence', 'fear', 'charm', 'stealth',
         'invulnerable', 'superArmor', 'taunt'].forEach(function (flag) {
          if (entry[flag]) agg.flags[flag] = entry;
        });
      }
    }
    return agg;
  }

  function hasFlag(c, flag) {
    return !!aggregateStatus(c).flags[flag];
  }

  // 有效屬性 = 基礎值套用狀態修正。state.time 做快取鍵避免重算。
  function effStats(c, state) {
    var tickKey = state ? Math.floor(state.time * 20) : -1;
    if (c._effCache && c._effTick === tickKey && tickKey >= 0) {
      return c._effCache;
    }
    var agg = aggregateStatus(c);
    var eff = {
      atk: Math.max(0, c.atk * agg.atkMult),
      matk: Math.max(0, c.matk * agg.matkMult),
      def: Math.max(0, c.def * agg.defMult),
      mdef: Math.max(0, c.mdef * agg.mdefMult),
      speed: Math.max(0.2, c.speed * agg.speedMult),
      critChance: clamp01(c.critChance + agg.critAdd),
      critDmg: Math.max(1, c.critDmg + agg.critDmgAdd),
      dodge: clamp01(c.dodge + agg.dodgeAdd),
      accuracy: clamp01(c.accuracy + agg.accAdd),
      regenHp: c.hpRegen + agg.regenHp,
      regenMp: c.mpRegen + agg.regenMp,
      lifesteal: clamp01(c.lifesteal + agg.lifesteal),
      thorns: c.thorns + agg.thorns,
      reflect: clamp01(c.reflect + agg.reflect),
      damageTakenMult: Math.max(0.1, agg.damageTakenMult),
      damageDealtMult: Math.max(0.1, agg.damageDealtMult),
      healMult: Math.max(0, agg.healMult),
      shieldPerSec: agg.shieldPerSec,
      flags: agg.flags
    };
    // 狂暴/低血天賦：血量越低攻擊越高 (ref 標記 berserker 時)
    if (c.ref && c.ref.berserker && c.maxHp > 0) {
      eff.atk *= 1 + (1 - c.hp / c.maxHp) * 0.6;
    }
    c._effCache = eff;
    c._effTick = tickKey;
    return eff;
  }

  function invalidateEff(c) { c._effCache = null; c._effTick = -1; }

  function hpPct(c) { return c.maxHp > 0 ? clamp01(c.hp / c.maxHp) : 0; }
  function mpPct(c) { return c.maxMp > 0 ? clamp01(c.mp / c.maxMp) : 0; }

  /* ---------------- 仇恨與連擊 ---------------- */

  function addThreat(enemy, source, amount) {
    if (!enemy || !source || !(amount > 0)) return 0;
    var id = typeof source === 'string' ? source : source.id;
    if (!id || id === enemy.id) return 0;
    enemy.threat[id] = (enemy.threat[id] || 0) + amount;
    return enemy.threat[id];
  }

  // 回傳仇恨最高者：給 state 回傳 combatant，否則回傳 id (或 null)。
  function topThreat(enemy, state) {
    if (!enemy || !enemy.threat) return null;
    var bestId = null, bestVal = 0;
    var ids = Object.keys(enemy.threat);
    for (var i = 0; i < ids.length; i++) {
      if (enemy.threat[ids[i]] > bestVal) {
        bestVal = enemy.threat[ids[i]];
        bestId = ids[i];
      }
    }
    if (!bestId) return null;
    if (state) {
      // 仇恨最高者已倒下時，退而取次高且存活者
      var sorted = ids.slice().sort(function (a, b) {
        return enemy.threat[b] - enemy.threat[a];
      });
      for (var s = 0; s < sorted.length; s++) {
        var c = combatantById(state, sorted[s]);
        if (c && c.alive && !c.escaped) return c;
      }
      return null;
    }
    return bestId;
  }

  function decayThreat(c, dt) {
    var ids = Object.keys(c.threat);
    for (var i = 0; i < ids.length; i++) {
      c.threat[ids[i]] *= Math.pow(0.97, dt);
      if (c.threat[ids[i]] < 0.5) delete c.threat[ids[i]];
    }
  }

  function clearThreatOn(state, deadId) {
    state.combatants.forEach(function (c) {
      if (c.threat[deadId]) delete c.threat[deadId];
    });
  }

  // 增加連擊，回傳是否跨入新階級 (供 log)。
  function addCombo(state, c, amount, ev) {
    if (!c || !c.alive) return null;
    var before = comboTier(c.combo);
    c.combo += (amount || 1);
    c.comboTimer = 3;
    if (c.combo > c.bestCombo) c.bestCombo = c.combo;
    var after = comboTier(c.combo);
    if (after.name && after.name !== before.name) {
      log(state, c.icon + ' ' + c.name + ' ' + c.combo + ' 連擊 — ' +
        after.name + ' (傷害 ×' + after.mult.toFixed(2) + ')', 'combo');
      floatText(state, c.x, c.y - 0.8, c.combo + ' ' + after.name, 'combo');
      if (ev) ev.push({ type: 'combo', combatantId: c.id, combo: c.combo,
        tier: after.name, mult: after.mult });
      return after;
    }
    return null;
  }

  function breakCombo(state, c, reason) {
    if (c.combo >= 10) {
      log(state, c.icon + ' ' + c.name + ' 的 ' + c.combo +
        ' 連擊中斷了' + (reason ? '（' + reason + '）' : ''), 'combo');
    }
    c.combo = 0;
    c.comboTimer = 0;
  }

  /* ---------------- 戰鬥紀錄與浮動文字 ---------------- */

  var FLOAT_COLORS = {
    damage: '#ffffff', crit: '#ffd54f', heal: '#81c784', miss: '#b0bec5',
    dodge: '#80deea', block: '#90caf9', shield: '#b39ddb', poison: '#9ccc65',
    burn: '#ff8a65', combo: '#ffeb3b', status: '#ce93d8', death: '#ef5350',
    info: '#e0e0e0', boss: '#ff5252', loot: '#ffd54f'
  };

  function log(state, text, kind) {
    if (!state) return;
    if (!Array.isArray(state.log)) state.log = [];
    state.log.push(text);
    if (state.log.length > 4000) state.log.splice(0, state.log.length - 4000);
    if (Array.isArray(state.logEntries)) {
      state.logEntries.push({ time: state.time || 0, text: text,
        kind: kind || 'info' });
      if (state.logEntries.length > 4000) {
        state.logEntries.splice(0, state.logEntries.length - 4000);
      }
    }
  }

  function floatText(state, x, y, text, kind, color) {
    if (!state) return;
    if (!Array.isArray(state.floatingTexts)) state.floatingTexts = [];
    if (state.floatingTexts.length > 90) state.floatingTexts.shift();
    state.floatingTexts.push({
      x: x, y: y, text: String(text), kind: kind || 'info',
      color: color || FLOAT_COLORS[kind] || '#ffffff',
      t: 0, life: kind === 'combo' || kind === 'boss' ? 1.6 : 1.0,
      vy: -1.1, alpha: 1
    });
  }

  function tickFloatingTexts(state, dt) {
    var list = state.floatingTexts || [];
    for (var i = list.length - 1; i >= 0; i--) {
      var f = list[i];
      f.t += dt;
      f.y += f.vy * dt;
      f.vy *= Math.pow(0.4, dt);
      f.alpha = clamp01(1 - f.t / f.life);
      if (f.t >= f.life) list.splice(i, 1);
    }
  }

  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  /* ---------------- 狀態施加 / 驅散 /  tick ---------------- */

  // 抗性檢查：目標對特定狀態的免疫 (ref.immunities / statusResist)。
  function statusResistChance(target, statusId) {
    var ref = target.ref || {};
    var imm = ref.immunities || ref.immune || [];
    if (Array.isArray(imm) && imm.indexOf(statusId) >= 0) return 1;
    if (target.isBoss) {
      // 首領對硬控有高抗性，避免被無限暈眩鎖死。
      if (statusId === 'stun' || statusId === 'freeze') return 0.75;
      if (statusId === 'fear' || statusId === 'charm') return 0.9;
      if (statusId === 'root') return 0.5;
    }
    var table = ref.statusResist || ref.statusResistance || {};
    if (isNum(table[statusId])) return normChance(table[statusId], 0);
    if (isNum(table.all)) return normChance(table.all, 0);
    return 0;
  }

  function normalizeStatusEntry(spec, source) {
    var id = normStatusId(typeof spec === 'string' ? spec
      : (spec.id || spec.statusId || spec.type));
    var def = STATUS_DEFS[id] || {};
    var obj = (spec && typeof spec === 'object') ? spec : {};
    return {
      id: id,
      name: obj.name || def.name || id,
      icon: obj.icon || def.icon || '✨',
      kind: obj.kind || def.kind || 'debuff',
      duration: isNum(obj.duration) ? obj.duration
        : (isNum(def.duration) ? def.duration : 5),
      remaining: isNum(obj.duration) ? obj.duration
        : (isNum(def.duration) ? def.duration : 5),
      stacks: Math.max(1, Math.floor(firstNum(obj, ['stacks'], 1))),
      potency: firstNum(obj, ['potency', 'power', 'value'], 1),
      sourceId: source ? source.id : (obj.sourceId || null),
      tickTimer: 0,
      tickInterval: firstNum(obj, ['tick', 'tickInterval'],
        firstNum(def, ['tick'], 1)),
      dotFlat: firstNum(obj, ['dotFlat'], firstNum(def, ['dotFlat'], 0)),
      dotPct: firstNum(obj, ['dotPct'], firstNum(def, ['dotPct'], 0)),
      hotFlat: firstNum(obj, ['hotFlat'], firstNum(def, ['hotFlat'], 0)),
      hotPct: firstNum(obj, ['hotPct'], firstNum(def, ['hotPct'], 0)),
      element: normElement(obj.element || def.element),
      mods: obj.mods || def.mods || null,
      flags: obj.flags || def.flags || null,
      _own: true
    };
  }

  // 施加狀態：先試兄弟模組 applyStatus，驗證真的生效才採用，
  // 否則走內建實作。回傳是否成功施加。
  function applyStatusEffect(state, target, spec, source, ev) {
    if (!target || !target.alive) return false;
    var id = normStatusId(typeof spec === 'string' ? spec
      : (spec && (spec.id || spec.statusId || spec.type)));
    if (!id) return false;
    var rng = state ? state.rng : mulberry32(7);
    var resist = statusResistChance(target, id);
    if (resist > 0 && rng() < resist) {
      floatText(state, target.x, target.y - 0.7, '抵抗！', 'miss');
      log(state, target.icon + ' ' + target.name + ' 抵抗了「' +
        ((STATUS_DEFS[id] || {}).name || id) + '」', 'status');
      if (ev) ev.push({ type: 'statusResisted', targetId: target.id,
        statusId: id });
      return false;
    }
    var entry = normalizeStatusEntry(
      typeof spec === 'object' ? spec : { id: id }, source);
    if (spec && typeof spec === 'object' && isNum(spec.duration)) {
      entry.duration = spec.duration;
      entry.remaining = spec.duration;
    }
    var applied = false;
    if (typeof RPG.applyStatus === 'function') {
      var before = target.statusEffects.length;
      try {
        var ret = RPG.applyStatus(target.ref || target, entry, source);
        if (target.statusEffects.length > before) {
          // 正規化兄弟模組塞入的 entry，確保本引擎讀得懂。
          var added = target.statusEffects[target.statusEffects.length - 1];
          if (added && typeof added === 'object') {
            if (!added.id) added.id = id;
            if (!isNum(added.remaining) && !isNum(added.duration)) {
              added.duration = entry.duration;
              added.remaining = entry.remaining;
            }
            if (!added.sourceId && source) added.sourceId = source.id;
          }
          applied = true;
        } else if (ret === true) {
          applied = true; // 兄弟模組自行管理 (例如刷新既有狀態)
        }
      } catch (e) { applied = false; }
    }
    if (!applied) {
      var def = STATUS_DEFS[id] || {};
      var existing = findStatus(target, id);
      if (existing && typeof existing === 'object') {
        if (def.stackable) {
          existing.stacks = Math.min(def.maxStacks || 5,
            (existing.stacks || 1) + 1);
        }
        existing.remaining = Math.max(existing.remaining || 0,
          entry.remaining);
        existing.duration = Math.max(existing.duration || 0, entry.duration);
        if (source) existing.sourceId = source.id;
      } else {
        target.statusEffects.push(entry);
      }
      applied = true;
    }
    invalidateEff(target);
    var defName = (STATUS_DEFS[id] || {}).name || id;
    var defIcon = (STATUS_DEFS[id] || {}).icon || '✨';
    floatText(state, target.x, target.y - 0.7, defIcon + defName, 'status');
    log(state, target.icon + ' ' + target.name + ' 獲得狀態「' +
      defName + '」', 'status');
    if (ev) ev.push({ type: 'statusApplied', targetId: target.id,
      statusId: id, sourceId: source ? source.id : null });
    // 硬控打斷施法
    var flags = (STATUS_DEFS[id] || {}).flags || {};
    if ((flags.stun || flags.fear) && target.casting) {
      interruptCast(state, target, '被「' + defName + '」打斷', ev);
    }
    if (id === 'stealth') target.threat = target.threat; // 隱形不清除既有仇恨
    return true;
  }

  function removeStatus(state, target, statusId, ev, silent) {
    var id = normStatusId(statusId);
    var list = target.statusEffects || [];
    for (var i = list.length - 1; i >= 0; i--) {
      if (statusEntryId(list[i]) === id) {
        list.splice(i, 1);
        invalidateEff(target);
        if (!silent) {
          log(state, target.icon + ' ' + target.name + ' 的「' +
            ((STATUS_DEFS[id] || {}).name || id) + '」消失了', 'status');
        }
        if (ev) ev.push({ type: 'statusRemoved', targetId: target.id,
          statusId: id });
        return true;
      }
    }
    return false;
  }

  // 驅散：kind='debuff' 淨化負面，'buff' 移除敵方增益。
  function dispel(state, target, kind, ev) {
    var removed = [];
    var list = target.statusEffects || [];
    for (var i = list.length - 1; i >= 0; i--) {
      var entry = list[i];
      var id = statusEntryId(entry);
      var def = STATUS_DEFS[id] || {};
      var entryKind = (entry && entry.kind) || def.kind || 'debuff';
      if (entryKind === kind && id !== 'enrage') {
        removed.push(id);
        list.splice(i, 1);
      }
    }
    if (removed.length) {
      invalidateEff(target);
      log(state, target.icon + ' ' + target.name + ' 被驅散了 ' +
        removed.length + ' 個狀態', 'status');
      floatText(state, target.x, target.y - 0.7, '淨化！', 'heal');
      if (ev) ev.push({ type: 'dispel', targetId: target.id,
        removed: removed });
    }
    return removed;
  }

  function interruptCast(state, c, reason, ev) {
    if (!c.casting) return false;
    var eff = effStats(c, state);
    if (eff.flags.superArmor || c.isBoss) {
      log(state, c.icon + ' ' + c.name + ' 以霸體抵抗了打斷', 'info');
      return false;
    }
    var skill = c.casting.skill;
    log(state, c.icon + ' ' + c.name + ' 的「' + skill.name + '」' +
      (reason || '被打斷') + '！', 'info');
    floatText(state, c.x, c.y - 0.8, '打斷！', 'miss');
    // 退還一半魔力，冷卻減半
    c.mp = Math.min(c.maxMp, c.mp + Math.floor(skill.mpCost / 2));
    if (c.cooldowns[skill.id]) c.cooldowns[skill.id] *= 0.5;
    c.casting = null;
    if (ev) ev.push({ type: 'castInterrupted', combatantId: c.id,
      skillId: skill.id });
    return true;
  }

  // 狀態 tick：DoT/HoT/到期。兄弟模組 tickStatuses 優先，
  // 但若它沒有推進 duration，本引擎補上，避免狀態永不過期。
  function tickStatusesFor(state, c, dt, ev) {
    if (!c.alive || !c.statusEffects.length) return;
    if (typeof RPG.tickStatuses === 'function') {
      var snapshot = c.statusEffects.map(function (e) {
        return e && typeof e === 'object'
          ? (isNum(e.remaining) ? e.remaining : e.duration) : null;
      });
      var hpBefore = c.hp;
      try {
        RPG.tickStatuses(c.ref || c, dt);
      } catch (e) { /* 落入內建 tick */ }
      // 兄弟模組可能改 ref.hp，同步回 combatant
      if (c.ref && isNum(c.ref.hp) && Math.abs(c.ref.hp - c.hp) > 0.01 &&
          c.ref.hp < hpBefore) {
        c.hp = Math.max(0, c.ref.hp);
        floatText(state, c.x, c.y - 0.6,
          '-' + Math.round(hpBefore - c.hp), 'poison');
        if (c.hp <= 0 && c.alive) {
          killCombatant(state, c, null, ev, '狀態傷害');
          return;
        }
      }
      var advanced = false;
      for (var i = 0; i < c.statusEffects.length; i++) {
        var cur = c.statusEffects[i];
        var curVal = cur && typeof cur === 'object'
          ? (isNum(cur.remaining) ? cur.remaining : cur.duration) : null;
        if (isNum(curVal) && isNum(snapshot[i]) && curVal < snapshot[i]) {
          advanced = true;
          break;
        }
      }
      if (advanced) { invalidateEff(c); return; }
      // 兄弟模組沒推進時間 -> 用內建邏輯 (但不重複 DoT 由 _own 標記控制)
    }
    tickStatusesOwn(state, c, dt, ev);
  }

  function tickStatusesOwn(state, c, dt, ev) {
    var list = c.statusEffects;
    for (var i = list.length - 1; i >= 0; i--) {
      var entry = list[i];
      if (!entry || typeof entry !== 'object') {
        list.splice(i, 1);
        continue;
      }
      var id = statusEntryId(entry);
      var def = STATUS_DEFS[id] || {};
      if (!isNum(entry.remaining)) {
        entry.remaining = isNum(entry.duration) ? entry.duration
          : (def.duration || 5);
      }
      entry.remaining -= dt;
      entry.tickTimer = (entry.tickTimer || 0) + dt;
      var interval = entry.tickInterval || def.tick || 1;
      var dotFlat = isNum(entry.dotFlat) ? entry.dotFlat : (def.dotFlat || 0);
      var dotPct = isNum(entry.dotPct) ? entry.dotPct : (def.dotPct || 0);
      var hotFlat = isNum(entry.hotFlat) ? entry.hotFlat : (def.hotFlat || 0);
      var hotPct = isNum(entry.hotPct) ? entry.hotPct : (def.hotPct || 0);
      while (entry.tickTimer >= interval && c.alive) {
        entry.tickTimer -= interval;
        var stacks = entry.stacks || 1;
        var potency = entry.potency || 1;
        if (dotFlat > 0 || dotPct > 0) {
          var dot = (dotFlat + dotPct * c.maxHp) * stacks * potency;
          var src = entry.sourceId
            ? combatantById(state, entry.sourceId) : null;
          applyDamageInternal(state, c, {
            amount: dot, rawAmount: dot, crit: false, miss: false,
            dodged: false, blocked: false, isDot: true,
            element: entry.element || def.element || 'physical',
            mitigated: 0
          }, src, ev);
          if (!c.alive) return;
        }
        if ((hotFlat > 0 || hotPct > 0) && c.alive) {
          var hot = (hotFlat + hotPct * c.maxHp) * stacks * potency;
          var healer = entry.sourceId
            ? combatantById(state, entry.sourceId) : null;
          applyHealInternal(state, c, hot, healer, ev, true);
        }
      }
      if (entry.remaining <= 0) {
        list.splice(i, 1);
        invalidateEff(c);
        log(state, c.icon + ' ' + c.name + ' 的「' +
          (def.name || entry.name || id) + '」結束了', 'status');
        if (ev) ev.push({ type: 'statusExpired', targetId: c.id,
          statusId: id });
      }
    }
  }

  /* ---------------- 傷害計算 ----------------
     公式：基礎 = (atk 或 matk) × power + flat
           命中 = 0.88 + 命中率 - 閃避率 (夾 0.25~0.99)
           減傷 = def / (def + 70 + 目標等級×9) 曲線
           元素倍率、連擊倍率、狀態攻防倍率、浮動 ±10%
           爆擊倍率、格擋 -60%、背後攻擊加成
     護盾吸收在 applyDamage 處理，不在此扣除。
  --------------------------------------------- */

  function calcDamage(attacker, defender, opts) {
    opts = opts || {};
    var rng = wrapRng(opts.rng) || mulberry32(12345);
    var skill = opts.skill
      ? (opts.skill.kind ? opts.skill : normalizeSkill(opts.skill))
      : null;
    var element = normElement(opts.element ||
      (skill && skill.element) || 'physical');
    var magic = !!(opts.magic || (skill && skill.magic) ||
      (element !== 'physical' && element !== 'poison' && !opts.isBasic &&
       skill && skill.kind !== 'damage'));
    if (opts.isBasic && attacker && attacker.attackRange > 3 &&
        attacker.matk > attacker.atk) magic = true;
    var power = isNum(opts.power) ? opts.power
      : (skill ? skill.power : 1);
    var flat = isNum(opts.flat) ? opts.flat
      : (skill ? skill.flatDamage : 0);
    var aEff = attacker ? effStats(attacker, opts.state) : null;
    var dEff = defender ? effStats(defender, opts.state) : null;
    var baseAtk = attacker
      ? (magic ? aEff.matk : aEff.atk) : 10;
    var rawAmount = baseAtk * power + flat;
    if (skill && skill.kind === 'execute' && defender &&
        hpPct(defender) <= skill.executeThreshold) {
      rawAmount *= skill.executeBonus;
    }
    var result = {
      amount: 0, rawAmount: rawAmount, crit: false, miss: false,
      dodged: false, blocked: false, element: element,
      mitigated: 0, magic: magic, power: power,
      hitChance: 1, critChance: 0, elementMult: 1,
      comboMult: 1, isBasic: !!opts.isBasic,
      skillId: skill ? skill.id : null
    };
    if (!defender) { result.amount = Math.max(0, rawAmount); return result; }
    // 無敵 / 翻滾無敵幀
    if (dEff.flags.invulnerable || defender.dodging > 0) {
      result.dodged = true;
      result.miss = true;
      return result;
    }
    // 命中判定 (DoT 與必中技能跳過)
    var accuracy = aEff ? aEff.accuracy : 0.95;
    var dodge = dEff.dodge;
    if (opts.guaranteedHit || opts.isDot) {
      result.hitChance = 1;
    } else {
      // accuracy=0.95 / dodge=0.05 時命中約 88%
      result.hitChance = clamp(0.88 + (accuracy - 0.9) - dodge, 0.25, 0.99);
      if (rng() >= result.hitChance) {
        result.miss = true;
        // 一半的未命中呈現為對方閃避
        if (rng() < 0.5) result.dodged = true;
        return result;
      }
    }
    // 背後攻擊：攻擊者位於防禦者背後半圓
    var behind = false;
    if (attacker && defender) {
      var ang = angleTo(defender.x, defender.y, attacker.x, attacker.y);
      behind = Math.abs(angleDiff(ang, defender.facing)) > Math.PI * 0.6;
    }
    result.behind = behind;
    // 爆擊判定
    var critChance = aEff ? aEff.critChance : 0.05;
    if (skill) critChance += skill.critBonus || 0;
    if (behind) critChance += 0.15;
    if (aEff && aEff.flags.stealth) critChance += 0.4;
    result.critChance = clamp01(critChance);
    result.crit = !opts.noCrit && rng() < result.critChance;
    // 防禦減傷曲線
    var defense = magic ? dEff.mdef : dEff.def;
    var k = 70 + (defender.level || 1) * 9;
    var reduction = defense / (defense + k);
    result.mitigated = rawAmount * reduction;
    var amount = rawAmount * (1 - reduction);
    // 元素
    result.elementMult = elementMultiplier(element, defender);
    amount *= result.elementMult;
    // 狀態攻防倍率
    if (aEff) amount *= aEff.damageDealtMult;
    amount *= dEff.damageTakenMult;
    // 連擊
    if (attacker && attacker.combo > 0) {
      result.comboMult = comboMultiplier(attacker.combo);
      amount *= result.comboMult;
    }
    // 背刺類技能背後加成
    if (behind && skill && skill.behindBonus > 1) {
      amount *= skill.behindBonus;
    }
    // 潮濕 + 雷電 = 導電加成
    if (element === 'lightning' && hasStatus(defender, 'wet')) {
      amount *= 1.35;
      result.conductive = true;
    }
    // 浮動
    var variance = isNum(opts.variance) ? opts.variance : 0.1;
    amount *= 1 + (rng() * 2 - 1) * variance;
    // 爆擊
    if (result.crit) amount *= (aEff ? aEff.critDmg : 1.5);
    // 格擋：需面向攻擊者且有體力
    if (defender.blocking && defender.stamina > 0 && !opts.isDot) {
      var facingOk = true;
      if (attacker) {
        var bang = angleTo(defender.x, defender.y, attacker.x, attacker.y);
        facingOk = Math.abs(angleDiff(bang, defender.facing)) < Math.PI * 0.55;
      }
      if (facingOk) {
        result.blocked = true;
        amount *= 0.4;
      }
    }
    // 疲勞增傷 (長戰收尾，避免無限拖延)
    if (opts.state && opts.state.fatigueMult) {
      amount *= opts.state.fatigueMult;
    }
    result.amount = Math.max(1, amount);
    return result;
  }

  /* ---------------- 傷害套用 / 治療 / 死亡 ---------------- */

  function applyDamageInternal(state, target, dmg, source, ev) {
    ev = ev || [];
    if (!target || !dmg) return ev;
    if (!target.alive) return ev;
    var amount = Math.max(0, dmg.amount || 0);
    if (dmg.miss || dmg.dodged) {
      floatText(state, target.x, target.y - 0.6,
        dmg.dodged ? '閃避！' : '未命中', 'miss');
      if (source && dmg.dodged) {
        log(state, target.icon + ' ' + target.name + ' 閃開了 ' +
          source.icon + ' ' + source.name + ' 的攻擊', 'info');
      }
      ev.push({ type: dmg.dodged ? 'dodged' : 'miss',
        targetId: target.id, sourceId: source ? source.id : null });
      return ev;
    }
    // 護盾吸收
    var absorbed = 0;
    if (target.shield > 0 && amount > 0 && !dmg.ignoreShield) {
      absorbed = Math.min(target.shield, amount);
      target.shield -= absorbed;
      amount -= absorbed;
      floatText(state, target.x, target.y - 0.9,
        '🛡️-' + Math.round(absorbed), 'shield');
      if (target.shield <= 0) {
        log(state, target.icon + ' ' + target.name + ' 的護盾被擊破！', 'info');
        ev.push({ type: 'shieldBroken', targetId: target.id });
      }
    }
    var dealt = Math.min(amount, target.hp + (dmg.overkill ? amount : 0));
    target.hp = Math.max(0, target.hp - amount);
    target.damageTaken += amount + absorbed;
    target.lastAttackerId = source ? source.id : target.lastAttackerId;
    if (source) {
      source.damageDealt += amount + absorbed;
      if (state && state.stats) {
        if (source.team === 'party') state.stats.damageDealt += amount + absorbed;
        if (target.team === 'party') state.stats.damageTaken += amount + absorbed;
      }
    }
    // 浮動傷害數字
    if (amount > 0 || absorbed > 0) {
      var label = (dmg.crit ? '💥' : '') + Math.round(amount);
      if (dmg.blocked) label += ' 格擋';
      floatText(state, target.x, target.y - 0.6, label,
        dmg.crit ? 'crit' : (dmg.isDot ? 'poison' : 'damage'),
        dmg.element && dmg.element !== 'physical'
          ? elementInfo(dmg.element).color : null);
    }
    ev.push({
      type: 'damage', targetId: target.id,
      sourceId: source ? source.id : null,
      amount: Math.round(amount), absorbed: Math.round(absorbed),
      crit: !!dmg.crit, blocked: !!dmg.blocked,
      element: dmg.element || 'physical',
      skillId: dmg.skillId || null, isDot: !!dmg.isDot,
      targetHp: Math.round(target.hp), targetMaxHp: target.maxHp
    });
    // 格擋消耗體力
    if (dmg.blocked) {
      target.stamina = Math.max(0, target.stamina - 18);
      if (target.stamina <= 0) {
        target.blocking = false;
        log(state, target.icon + ' ' + target.name +
          ' 體力耗盡，格擋姿勢崩潰！', 'info');
        floatText(state, target.x, target.y - 0.8, '破防！', 'crit');
      }
    }
    // 仇恨：受擊者對攻擊者累積 (治療仇恨在 applyHeal)
    if (source && source.team !== target.team && amount + absorbed > 0) {
      var threatMult = source.aiType === 'tank' ? 2.2 : 1;
      addThreat(target, source, (amount + absorbed) * threatMult);
    }
    // 連擊累積與中斷
    if (source && amount > 0 && !dmg.isDot && !dmg.reflected) {
      addCombo(state, source, 1, ev);
    }
    if (amount > target.maxHp * 0.18 && target.combo >= 10) {
      breakCombo(state, target, '受到重擊');
    }
    // 吸血
    if (source && source.alive && amount > 0 && !dmg.reflected) {
      var sEff = effStats(source, state);
      var steal = sEff.lifesteal +
        (dmg.lifestealRatio || 0);
      if (steal > 0) {
        applyHealInternal(state, source, amount * steal, source, ev, true);
      }
    }
    // 反傷 (荊棘/反射)，reflected 旗標防無限遞迴
    if (source && source.alive && amount > 0 && !dmg.reflected &&
        !dmg.isDot) {
      var tEff = effStats(target, state);
      var reflectAmt = tEff.thorns + amount * tEff.reflect;
      if (reflectAmt > 0) {
        log(state, target.icon + ' ' + target.name + ' 的荊棘反彈了 ' +
          Math.round(reflectAmt) + ' 點傷害', 'info');
        applyDamageInternal(state, source, {
          amount: reflectAmt, rawAmount: reflectAmt, crit: false,
          miss: false, dodged: false, blocked: false,
          element: 'physical', mitigated: 0, reflected: true
        }, target, ev);
      }
    }
    // 施法打斷判定
    if (target.casting && amount > 0 && target.alive) {
      var interruptChance = clamp(0.12 + (amount / target.maxHp) * 1.6,
        0.12, 0.85);
      var rng = state ? state.rng : mulberry32(9);
      if (rng() < interruptChance) {
        interruptCast(state, target, '施法被打斷', ev);
      }
    }
    // 隱形被攻擊揭露
    if (amount > 0 && hasStatus(target, 'stealth')) {
      removeStatus(state, target, 'stealth', ev, true);
      log(state, target.icon + ' ' + target.name + ' 的隱形被揭露了', 'info');
    }
    syncRef(target);
    if (target.hp <= 0 && target.alive) {
      killCombatant(state, target, source, ev, null);
    }
    return ev;
  }

  // 公開 API：回傳 events 陣列。
  function applyDamage(state, target, dmgResult, source) {
    var ev = [];
    applyDamageInternal(state, target, dmgResult, source, ev);
    return ev;
  }

  function applyHealInternal(state, target, amount, source, ev, quiet) {
    ev = ev || [];
    if (!target || !target.alive || !(amount > 0)) return 0;
    var sEff = source ? effStats(source, state) : null;
    var mult = sEff ? sEff.healMult : 1;
    var tEff = effStats(target, state);
    // 詛咒等狀態降低受治療 (healMult 在目標身上代表受療修正)
    if (hasStatus(target, 'curse')) mult *= 0.5;
    var healed = Math.min(amount * mult, target.maxHp - target.hp);
    if (healed <= 0) {
      if (!quiet) floatText(state, target.x, target.y - 0.6, '已滿血', 'heal');
      return 0;
    }
    target.hp += healed;
    if (source) source.healingDone += healed;
    if (state && state.stats && source && source.team === 'party') {
      state.stats.healingDone += healed;
    }
    floatText(state, target.x, target.y - 0.6,
      '+' + Math.round(healed), 'heal');
    if (!quiet && source) {
      log(state, source.icon + ' ' + source.name + ' 治療 ' +
        target.icon + ' ' + target.name + '，回復 ' +
        Math.round(healed) + ' 點生命', 'heal');
    }
    ev.push({ type: 'heal', targetId: target.id,
      sourceId: source ? source.id : null,
      amount: Math.round(healed),
      targetHp: Math.round(target.hp), targetMaxHp: target.maxHp });
    // 治療產生仇恨 (敵人會轉向治療者)
    if (state && source && source.team === 'party') {
      state.enemies.forEach(function (e) {
        if (e.alive) addThreat(e, source, healed * 0.55);
      });
    }
    syncRef(target);
    return healed;
  }

  function applyHeal(state, target, amount, source) {
    var ev = [];
    var healed = applyHealInternal(state, target, amount, source, ev, false);
    return { healed: healed, events: ev };
  }

  function killCombatant(state, c, killer, ev, cause) {
    if (!c.alive) return;
    c.alive = false;
    c.hp = 0;
    c.casting = null;
    c.blocking = false;
    c.intent = null;
    syncRef(c);
    floatText(state, c.x, c.y - 0.9, '💀 倒下', 'death');
    log(state, '💀 ' + c.icon + ' ' + c.name + ' 倒下了' +
      (killer ? '（被 ' + killer.icon + ' ' + killer.name + ' 擊倒）' : '') +
      (cause ? '（' + cause + '）' : ''), 'death');
    if (killer) {
      killer.kills++;
      addCombo(state, killer, 3, ev);
      // 擊殺回復少量魔力，鼓勵積極進攻
      killer.mp = Math.min(killer.maxMp, killer.mp + 4);
    }
    if (ev) ev.push({ type: 'death', combatantId: c.id,
      killerId: killer ? killer.id : null, team: c.team });
    if (state) {
      clearThreatOn(state, c.id);
      if (state.stats) {
        if (c.team === 'enemy' && !c.isSummon) state.stats.enemiesKilled++;
        if (c.team === 'party' && !c.isSummon) state.stats.partyDeaths++;
      }
      // 死亡特效：爆炸 / 分裂
      var ref = c.ref || {};
      if (ref.explode || ref.explodesOnDeath) {
        var boom = firstNum(ref, ['explodeDamage'], c.atk * 1.2);
        log(state, '💥 ' + c.name + ' 死亡時爆炸了！', 'death');
        state.combatants.forEach(function (other) {
          if (other.alive && other.team !== c.team &&
              distC(c, other) <= 2.2) {
            applyDamageInternal(state, other, {
              amount: boom, rawAmount: boom, crit: false, miss: false,
              dodged: false, blocked: false, element: c.element,
              mitigated: 0
            }, c, ev);
          }
        });
      }
      if (ref.splitsInto && !c.isSummon) {
        var n = Math.min(3, Math.floor(ref.splitsInto) || 2);
        log(state, '🫧 ' + c.name + ' 分裂成 ' + n + ' 個小個體！', 'death');
        for (var i = 0; i < n; i++) {
          spawnSummon(state, c, {
            name: '小' + c.name, icon: c.icon,
            hpRatio: 0.35, atkRatio: 0.55, duration: 60,
            aiType: c.aiType
          }, ev);
        }
      }
      if (c.isBoss) {
        log(state, '🏆 首領 ' + c.icon + ' ' + c.name + ' 被擊敗了！', 'boss');
        floatText(state, c.x, c.y - 1.2, '🏆 首領擊敗！', 'boss');
        if (ev) ev.push({ type: 'bossDefeated', combatantId: c.id });
      }
    }
  }

  function reviveCombatant(state, c, pct, source, ev) {
    if (c.alive) return false;
    c.alive = true;
    c.hp = Math.max(1, Math.round(c.maxHp * clamp01(pct || 0.35)));
    c.combo = 0;
    c.shield = 0;
    // 復活清除負面狀態，給短暫無敵
    dispel(state, c, 'debuff', ev);
    applyStatusEffect(state, c,
      { id: 'invulnerable', duration: 2 }, source, ev);
    syncRef(c);
    log(state, '🪽 ' + c.icon + ' ' + c.name + ' 被復活了（生命 ' +
      Math.round(c.hp) + '）', 'heal');
    floatText(state, c.x, c.y - 0.9, '🪽 復活！', 'heal');
    if (ev) ev.push({ type: 'revive', combatantId: c.id,
      sourceId: source ? source.id : null });
    return true;
  }

  function knockback(state, c, fromX, fromY, power, ev) {
    if (!c.alive || c.isBoss) return;
    var ang = angleTo(fromX, fromY, c.x, c.y);
    c.knock = {
      vx: Math.cos(ang) * power * 2.2,
      vy: Math.sin(ang) * power * 2.2,
      t: 0.35
    };
    if (ev) ev.push({ type: 'knockback', combatantId: c.id, power: power });
  }

  /* ---------------- 場地 / 視線 / 移動碰撞 ---------------- */

  function normalizeArena(arena) {
    arena = arena || {};
    var obstacles = [];
    if (Array.isArray(arena.obstacles)) {
      arena.obstacles.forEach(function (o) {
        if (o && isNum(o.x) && isNum(o.y)) {
          obstacles.push({ x: o.x, y: o.y,
            w: firstNum(o, ['w', 'width'], 1),
            h: firstNum(o, ['h', 'height'], 1) });
        }
      });
    }
    return {
      w: Math.max(8, firstNum(arena, ['w', 'width'], 24)),
      h: Math.max(6, firstNum(arena, ['h', 'height'], 16)),
      obstacles: obstacles
    };
  }

  // 障礙物以中心點 + 寬高定義 AABB。
  function pointInObstacle(arena, x, y, shrink) {
    shrink = shrink || 0;
    for (var i = 0; i < arena.obstacles.length; i++) {
      var o = arena.obstacles[i];
      if (Math.abs(x - o.x) < o.w / 2 - shrink &&
          Math.abs(y - o.y) < o.h / 2 - shrink) return o;
    }
    return null;
  }

  function circleBlocked(arena, x, y, radius) {
    for (var i = 0; i < arena.obstacles.length; i++) {
      var o = arena.obstacles[i];
      var cx = clamp(x, o.x - o.w / 2, o.x + o.w / 2);
      var cy = clamp(y, o.y - o.h / 2, o.y + o.h / 2);
      if (dist(x, y, cx, cy) < radius) return true;
    }
    return false;
  }

  // 網格射線取樣視線判定：沿線段每 0.12 格檢查一點。
  function lineOfSight(arena, x0, y0, x1, y1) {
    arena = normalizeArena(arena);
    var d = dist(x0, y0, x1, y1);
    if (d < 0.001) return true;
    var steps = Math.max(1, Math.ceil(d / 0.12));
    for (var i = 1; i < steps; i++) {
      var t = i / steps;
      var x = lerp(x0, x1, t), y = lerp(y0, y1, t);
      if (pointInObstacle(arena, x, y, 0.05)) return false;
    }
    return true;
  }

  function clampToArena(state, c) {
    var a = state.arena;
    c.x = clamp(c.x, 0.45, a.w - 0.45);
    c.y = clamp(c.y, 0.45, a.h - 0.45);
  }

  // 嘗試移動到 (nx,ny)：全方向不行就試 X / Y 分軸滑動。
  function tryMove(state, c, nx, ny) {
    var a = state.arena;
    nx = clamp(nx, 0.45, a.w - 0.45);
    ny = clamp(ny, 0.45, a.h - 0.45);
    if (!circleBlocked(a, nx, ny, c.radius)) {
      c.x = nx; c.y = ny; return true;
    }
    if (!circleBlocked(a, nx, c.y, c.radius)) { c.x = nx; return true; }
    if (!circleBlocked(a, c.x, ny, c.radius)) { c.y = ny; return true; }
    return false;
  }

  // 朝目標點移動 speed*dt，停在 stopDist 之外；障礙物前繞行。
  function moveToward(state, c, tx, ty, speed, dt, stopDist) {
    var d = dist(c.x, c.y, tx, ty);
    stopDist = stopDist || 0;
    if (d <= stopDist + 0.02 || speed <= 0) return d;
    var step = Math.min(speed * dt, d - stopDist);
    var ang = angleTo(c.x, c.y, tx, ty);
    c.facing = ang;
    var nx = c.x + Math.cos(ang) * step;
    var ny = c.y + Math.sin(ang) * step;
    if (tryMove(state, c, nx, ny)) return dist(c.x, c.y, tx, ty);
    // 被擋住：依 id 決定繞行方向，垂直切線移動
    var side = idHash(c.id) > 0.5 ? 1 : -1;
    for (var s = 0; s < 2; s++) {
      var tang = ang + side * Math.PI / 2;
      if (tryMove(state, c, c.x + Math.cos(tang) * step,
          c.y + Math.sin(tang) * step)) break;
      side = -side;
    }
    return dist(c.x, c.y, tx, ty);
  }

  function moveAwayFrom(state, c, fx, fy, speed, dt) {
    var ang = angleTo(fx, fy, c.x, c.y);
    if (dist(c.x, c.y, fx, fy) < 0.01) ang = c.facing + Math.PI;
    c.facing = ang;
    tryMove(state, c, c.x + Math.cos(ang) * speed * dt,
      c.y + Math.sin(ang) * speed * dt);
  }

  // 分離轉向：避免單位完全重疊 (召喚物與群聚敵人尤其需要)。
  function applySeparation(state, dt) {
    var list = state.combatants;
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      if (!a.alive) continue;
      for (var j = i + 1; j < list.length; j++) {
        var b = list[j];
        if (!b.alive) continue;
        var minD = a.radius + b.radius + 0.08;
        var d = distC(a, b);
        if (d >= minD) continue;
        if (d < 0.001) {
          // 完全重疊：依 id 雜湊決定推開方向，保證決定性
          var ang0 = idHash(a.id + b.id) * Math.PI * 2;
          tryMove(state, a, a.x + Math.cos(ang0) * 0.1,
            a.y + Math.sin(ang0) * 0.1);
          tryMove(state, b, b.x - Math.cos(ang0) * 0.1,
            b.y - Math.sin(ang0) * 0.1);
          continue;
        }
        var push = (minD - d) * 0.5 * Math.min(1, dt * 8);
        var ang = angleTo(b.x, b.y, a.x, a.y);
        if (!a.isBoss) {
          tryMove(state, a, a.x + Math.cos(ang) * push,
            a.y + Math.sin(ang) * push);
        }
        if (!b.isBoss) {
          tryMove(state, b, b.x - Math.cos(ang) * push,
            b.y - Math.sin(ang) * push);
        }
      }
    }
  }

  function tickKnockback(state, c, dt) {
    if (!c.knock) return;
    c.knock.t -= dt;
    tryMove(state, c, c.x + c.knock.vx * dt, c.y + c.knock.vy * dt);
    c.knock.vx *= Math.pow(0.02, dt);
    c.knock.vy *= Math.pow(0.02, dt);
    if (c.knock.t <= 0) c.knock = null;
  }

  /* ---------------- 戰鬥建立 ---------------- */

  function combatantById(state, id) {
    if (!state || !id) return null;
    for (var i = 0; i < state.combatants.length; i++) {
      if (state.combatants[i].id === id) return state.combatants[i];
    }
    return null;
  }

  function aliveList(list) {
    return list.filter(function (c) { return c.alive && !c.escaped; });
  }

  function alliesOf(state, c) {
    return state.combatants.filter(function (o) {
      return o.team === c.team && o.alive && !o.escaped;
    });
  }

  function enemiesOf(state, c) {
    // 魅惑中：把隊友視為敵人
    var charmed = hasFlag(c, 'charm');
    return state.combatants.filter(function (o) {
      if (!o.alive || o.escaped || o.id === c.id) return false;
      return charmed ? o.team === c.team : o.team !== c.team;
    });
  }

  function createBattle(opts) {
    opts = opts || {};
    var arena = normalizeArena(opts.arena);
    var rng = wrapRng(opts.rng) || makeRng(
      opts.seed !== undefined ? opts.seed : 1);
    var partyChars = opts.party || [];
    var enemyInsts = opts.enemies || [];
    var state = {
      combatants: [],
      party: [],
      enemies: [],
      time: 0,
      log: [],
      logEntries: [],
      projectiles: [],
      aoes: [],
      floatingTexts: [],
      over: false,
      winner: null,
      round: 0,
      arena: arena,
      rng: rng,
      seed: opts.seed,
      autoAll: !!opts.autoAll,
      fatigueMult: 1,
      enrageAt: isNum(opts.enrageAt) ? opts.enrageAt : 150,
      rewards: null,
      focusTargetId: null,
      stats: {
        damageDealt: 0, damageTaken: 0, healingDone: 0,
        enemiesKilled: 0, partyDeaths: 0, skillsUsed: 0,
        basicAttacks: 0, dodges: 0, blocks: 0, crits: 0
      },
      _events: []
    };
    // 隊伍在左、敵人在右，依人數垂直展開
    partyChars.forEach(function (ch, i) {
      var y = arena.h / 2 + (i - (partyChars.length - 1) / 2) * 1.7;
      var c = makeCombatant(ch, { team: 'party', id: 'p' + i,
        x: isNum(ch && ch.x) ? ch.x : 3.2,
        y: isNum(ch && ch.y) ? ch.y : clamp(y, 1, arena.h - 1) });
      c.spawnX = c.x; c.spawnY = c.y;
      state.party.push(c);
      state.combatants.push(c);
    });
    enemyInsts.forEach(function (en, i) {
      var y = arena.h / 2 + (i - (enemyInsts.length - 1) / 2) * 1.7;
      var c = makeCombatant(en, { team: 'enemy', id: 'e' + i,
        x: isNum(en && en.x) ? en.x : arena.w - 3.6,
        y: isNum(en && en.y) ? en.y : clamp(y, 1, arena.h - 1) });
      c.spawnX = c.x; c.spawnY = c.y;
      // 敵人技能冷卻錯開，避免開場同秒齊放
      skillListFor(c).forEach(function (sk) {
        c.cooldowns[sk.id] = rngRange(rng, 1.2, 3.2);
      });
      state.enemies.push(c);
      state.combatants.push(c);
    });
    var enemyNames = state.enemies.map(function (c) {
      return c.icon + c.name;
    }).join('、');
    log(state, '⚔️ 戰鬥開始！遭遇 ' + (enemyNames || '敵人') + '！', 'info');
    if (state.enemies.some(function (c) { return c.isBoss; })) {
      var boss = state.enemies.filter(function (c) { return c.isBoss; })[0];
      log(state, '👑 首領 ' + boss.icon + ' ' + boss.name +
        ' 出現了！（生命 ' + Math.round(boss.maxHp) + '）', 'boss');
      floatText(state, boss.x, boss.y - 1.2,
        '👑 ' + boss.name, 'boss');
    }
    return state;
  }

  /* ---------------- 目標選擇 ---------------- */

  function visibleEnemies(state, c) {
    return enemiesOf(state, c).filter(function (o) {
      return !hasFlag(o, 'stealth');
    });
  }

  // policy: nearest / lowestHp / lowestPct / highestThreat / threat /
  //         healer / caster / random / focus / bossFirst / weakest
  function findTarget(state, c, policy) {
    var foes = visibleEnemies(state, c);
    if (!foes.length) return null;
    policy = policy || 'nearest';
    var i, best = null, bestVal = Infinity;
    if (policy === 'threat' || policy === 'highestThreat') {
      var top = topThreat(c, state);
      if (top && top.team !== c.team) return top;
      policy = 'nearest';
    }
    if (policy === 'focus' && state.focusTargetId) {
      var f = combatantById(state, state.focusTargetId);
      if (f && f.alive && f.team !== c.team) return f;
      policy = 'lowestPct';
    }
    if (policy === 'random') {
      return rngPick(state.rng, foes);
    }
    for (i = 0; i < foes.length; i++) {
      var o = foes[i];
      var v;
      switch (policy) {
        case 'lowestHp': v = o.hp; break;
        case 'lowestPct': case 'weakest': v = hpPct(o); break;
        case 'healer':
          v = (o.aiType === 'healer' ? 0 : 100) + distC(c, o);
          break;
        case 'caster':
          v = ((o.aiType === 'caster' || o.aiType === 'healer') ? 0 : 100) +
            distC(c, o);
          break;
        case 'bossFirst':
          v = (o.isBoss ? 0 : 100) + distC(c, o);
          break;
        case 'highestHp': v = -o.hp; break;
        case 'nearest': default: v = distC(c, o); break;
      }
      // 隱形/召喚物降優先 (除非 policy 明確要打)
      if (o.isSummon) v += 2;
      if (v < bestVal) { bestVal = v; best = o; }
    }
    return best;
  }

  function lowestAlly(state, c, includeSelf) {
    var allies = alliesOf(state, c).filter(function (o) {
      return includeSelf || o.id !== c.id;
    });
    var best = null, bestPct = Infinity;
    allies.forEach(function (o) {
      if (hpPct(o) < bestPct) { bestPct = hpPct(o); best = o; }
    });
    return best;
  }

  function deadAlly(state, c) {
    var dead = state.combatants.filter(function (o) {
      return o.team === c.team && !o.alive && !o.isSummon && !o.escaped;
    });
    return dead.length ? dead[0] : null;
  }

  function countInRadius(state, x, y, radius, team) {
    var n = 0;
    state.combatants.forEach(function (c) {
      if (c.alive && (!team || c.team === team) &&
          dist(x, y, c.x, c.y) <= radius) n++;
    });
    return n;
  }

  /* ---------------- 戰利品與獎勵 ---------------- */

  function rollOwnLoot(enemyRef, rng) {
    var loot = [];
    var table = enemyRef.lootTable || enemyRef.loot || enemyRef.drops;
    if (Array.isArray(table)) {
      table.forEach(function (entry) {
        if (!entry) return;
        var chance = normChance(firstNum(entry,
          ['chance', 'rate', 'probability'], NaN), 0.3);
        if (rng() < chance) {
          loot.push({
            itemId: entry.itemId || entry.id || entry.name || 'item',
            name: entry.name || entry.itemId || entry.id || '物品',
            icon: entry.icon || '🎁',
            qty: Math.max(1, Math.floor(firstNum(entry,
              ['qty', 'count', 'amount'], 1)))
          });
        }
      });
    }
    return loot;
  }

  function normalizeLoot(raw) {
    var out = [];
    if (!raw) return out;
    var list = Array.isArray(raw) ? raw
      : (Array.isArray(raw.loot) ? raw.loot
        : (Array.isArray(raw.items) ? raw.items : []));
    list.forEach(function (entry) {
      if (!entry) return;
      if (typeof entry === 'string') {
        out.push({ itemId: entry, name: entry, icon: '🎁', qty: 1 });
      } else {
        out.push({
          itemId: entry.itemId || entry.id || entry.name || 'item',
          name: entry.name || entry.itemId || entry.id || '物品',
          icon: entry.icon || '🎁',
          qty: Math.max(1, Math.floor(firstNum(entry,
            ['qty', 'count', 'amount'], 1)))
        });
      }
    });
    return out;
  }

  function rewardsFor(state) {
    var xp = 0, gold = 0, loot = [];
    var rng = state.rng;
    state.enemies.forEach(function (c) {
      if (c.isSummon) return;
      if (c.alive && !c.escaped) return; // 未擊敗不給獎勵
      var ref = c.ref || {};
      var factor = c.escaped ? 0.4 : 1;
      xp += Math.round(firstNum(ref,
        ['xp', 'exp', 'xpValue', 'experience'], 10 + c.level * 6) * factor);
      var goldField = firstNum(ref, ['gold', 'goldValue', 'coins'], NaN);
      if (isNum(goldField)) {
        gold += Math.round(goldField * factor);
      } else if (Array.isArray(ref.goldRange) && ref.goldRange.length >= 2) {
        gold += Math.round(rngInt(rng, ref.goldRange[0],
          ref.goldRange[1]) * factor);
      } else {
        gold += Math.round(rngInt(rng, 3, 8 + c.level * 3) * factor);
      }
      if (!c.escaped) {
        var rolled = null;
        if (typeof RPG.rollEnemyLoot === 'function') {
          try { rolled = RPG.rollEnemyLoot(ref, rng); }
          catch (e) { rolled = null; }
        }
        if (rolled) {
          loot = loot.concat(normalizeLoot(rolled));
          if (isNum(rolled.gold)) gold += Math.round(rolled.gold);
          if (isNum(rolled.xp)) xp += Math.round(rolled.xp);
        } else {
          loot = loot.concat(rollOwnLoot(ref, rng));
        }
      }
    });
    // 合併同物品
    var merged = {};
    var mergedList = [];
    loot.forEach(function (item) {
      if (merged[item.itemId]) {
        merged[item.itemId].qty += item.qty;
      } else {
        merged[item.itemId] = item;
        mergedList.push(item);
      }
    });
    return { xp: xp, gold: gold, loot: mergedList };
  }

  // 把獎勵套用到隊伍 (gainXp 兄弟模組優先)，只套用一次。
  function applyRewards(state) {
    if (!state.rewards) state.rewards = rewardsFor(state);
    if (state._rewardsApplied) return state.rewards;
    state._rewardsApplied = true;
    var survivors = state.party.filter(function (c) {
      return !c.isSummon;
    });
    if (survivors.length && typeof RPG.gainXp === 'function') {
      var share = Math.floor(state.rewards.xp / survivors.length);
      survivors.forEach(function (c) {
        try { RPG.gainXp(c.ref, share); } catch (e) { /* 忽略 */ }
      });
    }
    log(state, '🎁 獲得經驗值 ' + state.rewards.xp + '、金幣 ' +
      state.rewards.gold +
      (state.rewards.loot.length
        ? '、戰利品：' + state.rewards.loot.map(function (i) {
            return i.icon + i.name + '×' + i.qty;
          }).join('、')
        : ''), 'loot');
    return state.rewards;
  }

  /* ---------------- 召喚 ---------------- */

  function spawnSummon(state, owner, template, ev) {
    template = template || {};
    var aliveSummons = state.combatants.filter(function (c) {
      return c.isSummon && c.alive && c.ownerId === owner.id;
    }).length;
    if (aliveSummons >= 4) return null;
    var ang = state.rng() * Math.PI * 2;
    var sx = clamp(owner.x + Math.cos(ang) * 1.2, 0.6, state.arena.w - 0.6);
    var sy = clamp(owner.y + Math.sin(ang) * 1.2, 0.6, state.arena.h - 0.6);
    var maxHp = Math.round(owner.maxHp *
      firstNum(template, ['hpRatio'], 0.4)) +
      Math.floor(firstNum(template, ['hpFlat', 'hp'], 0));
    var entity = {
      name: template.name || '召喚物',
      icon: template.icon || '🧚',
      level: owner.level,
      hp: Math.max(10, maxHp), maxHp: Math.max(10, maxHp),
      mp: 40, maxMp: 40,
      atk: Math.round(owner.atk * firstNum(template, ['atkRatio'], 0.55)),
      matk: Math.round(owner.matk * firstNum(template, ['matkRatio'], 0.55)),
      def: Math.round(owner.def * 0.7),
      mdef: Math.round(owner.mdef * 0.7),
      attackRange: firstNum(template, ['range', 'attackRange'], 1.4),
      attackCooldown: firstNum(template, ['attackCooldown'], 1.2),
      speed: firstNum(template, ['speed'], 3.0),
      element: template.element || owner.element,
      aiType: template.aiType || 'melee',
      skills: template.skills || [],
      statusEffects: []
    };
    var id = 's' + state.combatants.length + '_' +
      Math.floor(state.time * 10);
    var c = makeCombatant(entity, {
      team: owner.team, id: id, x: sx, y: sy,
      isSummon: true, ownerId: owner.id,
      duration: firstNum(template, ['duration'], 30)
    });
    c.spawnX = sx; c.spawnY = sy;
    state.combatants.push(c);
    if (owner.team === 'party') state.party.push(c);
    else state.enemies.push(c);
    floatText(state, sx, sy - 0.7, c.icon + ' ' + c.name, 'status');
    log(state, owner.icon + ' ' + owner.name + ' 召喚了 ' +
      c.icon + ' ' + c.name + '！', 'info');
    if (ev) ev.push({ type: 'summon', combatantId: c.id,
      ownerId: owner.id, team: owner.team });
    return c;
  }

  function tickSummons(state, dt, ev) {
    for (var i = state.combatants.length - 1; i >= 0; i--) {
      var c = state.combatants[i];
      if (!c.isSummon) continue;
      if (isFinite(c.summonTimeLeft)) {
        c.summonTimeLeft -= dt;
        if (c.summonTimeLeft <= 0 && c.alive) {
          c.alive = false;
          c.hp = 0;
          log(state, c.icon + ' ' + c.name + ' 的召喚時間結束，消失了', 'info');
          floatText(state, c.x, c.y - 0.7, '消失', 'miss');
          if (ev) ev.push({ type: 'summonExpired', combatantId: c.id });
        }
      }
    }
  }

  /* ---------------- 技能驗證與施放 ---------------- */

  function skillTargetValid(state, caster, skill, target) {
    if (!target) {
      return ['self', 'allAllies', 'allEnemies', 'ground']
        .indexOf(skill.target) >= 0 || skill.selfCentered;
    }
    switch (skill.target) {
      case 'self': return target.id === caster.id;
      case 'ally': return target.team === caster.team && target.alive;
      case 'deadAlly': return target.team === caster.team && !target.alive;
      case 'enemy': return target.team !== caster.team && target.alive;
      case 'allAllies': case 'allEnemies': case 'ground': case 'any':
        return true;
      default: return target.alive;
    }
  }

  function validateSkillUse(state, caster, skill, target) {
    if (!caster || !caster.alive) return '施放者已倒下';
    if (!skill) return '技能不存在';
    var eff = effStats(caster, state);
    if (eff.flags.stun) return '暈眩中無法行動';
    if (eff.flags.silence && skill.magic) return '沉默中無法施放法術';
    if (caster.casting) return '正在施法';
    if ((caster.cooldowns[skill.id] || 0) > 0) return '技能冷卻中';
    if (caster.mp < skill.mpCost) return '魔力不足';
    if (skill.hpCostPct > 0 &&
        caster.hp <= caster.maxHp * skill.hpCostPct) return '生命不足';
    if (skill.minPhase > 0 && caster.phase < skill.minPhase) {
      return '尚未進入該階段';
    }
    if (isNum(skill.hpBelow) && hpPct(caster) > skill.hpBelow) {
      return '生命條件未達成';
    }
    if (isNum(skill.hpAbove) && hpPct(caster) < skill.hpAbove) {
      return '生命條件未達成';
    }
    if (skill.requiresStealth && !hasFlag(caster, 'stealth')) {
      return '需要隱形狀態';
    }
    if (target && !skillTargetValid(state, caster, skill, target)) {
      return '目標無效';
    }
    if (target && skill.range > 0 && !skill.selfCentered &&
        skill.target !== 'allAllies' && skill.target !== 'allEnemies') {
      var d = distC(caster, target);
      if (d > skill.range + 0.6) return '距離太遠';
      // 遠程/投射技能需要視線
      if ((skill.projectile || skill.range > 2.5) &&
          !lineOfSight(state.arena, caster.x, caster.y,
            target.x, target.y)) {
        return '視線被阻擋';
      }
    }
    return null;
  }

  function resolveSkillTarget(state, caster, skill, targetId) {
    if (skill.target === 'self') return caster;
    if (targetId) {
      var t = combatantById(state, targetId);
      if (t) return t;
    }
    if (skill.target === 'ally') return lowestAlly(state, caster, true);
    if (skill.target === 'deadAlly') return deadAlly(state, caster);
    if (skill.target === 'allAllies' || skill.target === 'allEnemies' ||
        skill.selfCentered) return caster;
    return findTarget(state, caster, 'nearest');
  }

  function useSkill(state, casterId, skillId, targetId) {
    var ev = [];
    var caster = typeof casterId === 'string'
      ? combatantById(state, casterId) : casterId;
    if (!caster) return { ok: false, reason: '施放者不存在', events: ev };
    var skill = typeof skillId === 'object'
      ? normalizeSkill(skillId, skillId.id)
      : findSkill(caster, skillId);
    if (!skill) return { ok: false, reason: '技能不存在', events: ev };
    var target = resolveSkillTarget(state, caster, skill, targetId);
    var reason = validateSkillUse(state, caster, skill, target);
    if (reason) return { ok: false, reason: reason, events: ev };
    // 扣資源、上冷卻
    caster.mp = Math.max(0, caster.mp - skill.mpCost);
    if (skill.hpCostPct > 0) {
      caster.hp = Math.max(1,
        caster.hp - caster.maxHp * skill.hpCostPct);
    }
    caster.cooldowns[skill.id] = skill.cooldown;
    if (state.stats) state.stats.skillsUsed++;
    if (target && target.id !== caster.id) {
      caster.facing = angleTo(caster.x, caster.y, target.x, target.y);
    }
    log(state, caster.icon + ' ' + caster.name + ' 施放「' +
      skill.icon + skill.name + '」' +
      (target && target.id !== caster.id &&
       skill.target !== 'allAllies' && skill.target !== 'allEnemies'
        ? ' → ' + target.icon + target.name : ''), 'skill');
    floatText(state, caster.x, caster.y - 1.0,
      skill.icon + skill.name, 'status');
    ev.push({ type: 'skillUsed', casterId: caster.id,
      skillId: skill.id, skillName: skill.name,
      targetId: target ? target.id : null });
    // 增益/治療產生仇恨
    if (caster.team === 'party' &&
        (skill.kind === 'buff' || skill.kind === 'heal')) {
      state.enemies.forEach(function (e) {
        if (e.alive) addThreat(e, caster, 6);
      });
    }
    if (skill.castTime > 0 || skill.channelTime > 0) {
      caster.casting = {
        skill: skill,
        targetId: target ? target.id : null,
        timer: skill.castTime > 0 ? skill.castTime : skill.channelTime,
        total: skill.castTime > 0 ? skill.castTime : skill.channelTime,
        channel: skill.channelTime > 0,
        tickTimer: 0,
        tx: target ? target.x : caster.x,
        ty: target ? target.y : caster.y
      };
      ev.push({ type: 'castStarted', casterId: caster.id,
        skillId: skill.id, castTime: caster.casting.total,
        channel: caster.casting.channel });
      return { ok: true, reason: null, events: ev, casting: true };
    }
    executeSkillEffect(state, caster, skill, target, ev);
    if (skill.breaksStealth && hasStatus(caster, 'stealth') &&
        skill.kind !== 'buff') {
      removeStatus(state, caster, 'stealth', ev, true);
    }
    syncRef(caster);
    return { ok: true, reason: null, events: ev };
  }

  // 施法/引導進度推進；引導技能每 tick 觸發一次效果。
  function tickCasting(state, c, dt, ev) {
    if (!c.casting || !c.alive) return;
    var cast = c.casting;
    var eff = effStats(c, state);
    if (eff.flags.stun || eff.flags.fear) {
      interruptCast(state, c, '施法被打斷', ev);
      return;
    }
    cast.timer -= dt;
    if (cast.channel) {
      cast.tickTimer += dt;
      if (cast.tickTimer >= cast.skill.channelTick) {
        cast.tickTimer -= cast.skill.channelTick;
        var target = cast.targetId
          ? combatantById(state, cast.targetId) : c;
        executeSkillEffect(state, c, cast.skill, target, ev, true);
      }
    }
    if (cast.timer <= 0) {
      var skill = cast.skill;
      var finalTarget = cast.targetId
        ? combatantById(state, cast.targetId) : c;
      c.casting = null;
      if (!cast.channel) {
        // 目標在施法期間死亡/消失：改打最近敵人或取消
        if (finalTarget && !finalTarget.alive &&
            skill.target === 'enemy') {
          finalTarget = findTarget(state, c, 'nearest');
        }
        if (finalTarget || skill.target === 'allAllies' ||
            skill.target === 'allEnemies' || skill.selfCentered) {
          executeSkillEffect(state, c, skill, finalTarget, ev);
        } else {
          log(state, c.icon + ' ' + c.name + ' 的「' + skill.name +
            '」因目標消失而取消', 'info');
        }
      }
      ev.push({ type: 'castFinished', casterId: c.id,
        skillId: skill.id });
    }
  }

  /* ---------------- 技能效果執行 ---------------- */

  function skillDamage(state, caster, target, skill, ev, opts) {
    opts = opts || {};
    var dmg = calcDamage(caster, target, {
      skill: skill, power: opts.power || skill.power,
      element: skill.element, rng: state.rng, state: state,
      guaranteedHit: opts.guaranteedHit
    });
    applyDamageInternal(state, target, dmg, caster, ev);
    if (dmg.crit && state.stats) state.stats.crits++;
    if (!dmg.miss && target.alive) {
      maybeApplySkillStatus(state, caster, target, skill, ev);
      if (skill.knockback > 0) {
        knockback(state, target, caster.x, caster.y, skill.knockback, ev);
      }
    }
    return dmg;
  }

  function maybeApplySkillStatus(state, caster, target, skill, ev) {
    if (!skill.status) return false;
    if (skill.statusTarget === 'self') {
      if (state.rng() < skill.statusChance) {
        return applyStatusEffect(state, caster, {
          id: skill.status,
          duration: isNum(skill.statusDuration)
            ? skill.statusDuration : undefined
        }, caster, ev);
      }
      return false;
    }
    if (state.rng() >= skill.statusChance) return false;
    return applyStatusEffect(state, target, {
      id: skill.status,
      duration: isNum(skill.statusDuration)
        ? skill.statusDuration : undefined,
      potency: 1 + caster.level * 0.04
    }, caster, ev);
  }

  function skillHealAmount(caster, skill) {
    var eff = effStats(caster, null);
    var base = skill.magic ? eff.matk : eff.atk;
    return base * skill.healPower + skill.healFlat +
      caster.maxHp * skill.healPct;
  }

  function executeSkillEffect(state, caster, skill, target, ev, isChannelTick) {
    ev = ev || [];
    var i, list;
    switch (skill.kind) {
      case 'heal': {
        var amount = skillHealAmount(caster, skill);
        if (skill.target === 'allAllies') {
          alliesOf(state, caster).forEach(function (ally) {
            applyHealInternal(state, ally, amount, caster, ev, false);
            if (skill.status) {
              applyStatusEffect(state, ally, { id: skill.status,
                duration: skill.statusDuration }, caster, ev);
            }
          });
        } else {
          var ht = target || lowestAlly(state, caster, true) || caster;
          applyHealInternal(state, ht, amount, caster, ev, false);
          if (skill.status && ht.alive) {
            applyStatusEffect(state, ht, { id: skill.status,
              duration: skill.statusDuration }, caster, ev);
          }
        }
        break;
      }
      case 'shield': {
        var st = skill.target === 'self' ? caster
          : (target || lowestAlly(state, caster, true) || caster);
        var shieldAmt = skill.shield +
          st.maxHp * skill.shieldPct +
          effStats(caster, state).matk * 0.8;
        st.shield += shieldAmt;
        floatText(state, st.x, st.y - 0.8,
          '🛡️+' + Math.round(shieldAmt), 'shield');
        log(state, st.icon + ' ' + st.name + ' 獲得 ' +
          Math.round(shieldAmt) + ' 點護盾', 'info');
        ev.push({ type: 'shield', targetId: st.id,
          amount: Math.round(shieldAmt), shield: Math.round(st.shield) });
        if (skill.status) {
          applyStatusEffect(state, st, { id: skill.status,
            duration: skill.statusDuration }, caster, ev);
        }
        break;
      }
      case 'buff': case 'debuff': {
        if (skill.target === 'allAllies') {
          list = alliesOf(state, caster);
        } else if (skill.target === 'allEnemies') {
          list = enemiesOf(state, caster);
        } else if (skill.target === 'self') {
          list = [caster];
        } else {
          list = target ? [target] : [];
        }
        list.forEach(function (t) {
          if (skill.status) {
            applyStatusEffect(state, t, { id: skill.status,
              duration: skill.statusDuration }, caster, ev);
          }
          if (skill.shield > 0) t.shield += skill.shield;
          if (skill.power > 0 && t.team !== caster.team) {
            skillDamage(state, caster, t, skill, ev);
          }
        });
        break;
      }
      case 'cleanse': {
        var ct = target || caster;
        dispel(state, ct, 'debuff', ev);
        applyHealInternal(state, ct,
          effStats(caster, state).matk * 0.6, caster, ev, true);
        break;
      }
      case 'revive': {
        var rt = target || deadAlly(state, caster);
        if (rt) reviveCombatant(state, rt, skill.revivePct, caster, ev);
        break;
      }
      case 'taunt': {
        var radius = skill.radius || 5;
        enemiesOf(state, caster).forEach(function (foe) {
          if (distC(caster, foe) <= radius) {
            addThreat(foe, caster, 400);
            applyStatusEffect(state, foe,
              { id: 'taunt', duration: 4 }, caster, ev);
          }
        });
        floatText(state, caster.x, caster.y - 0.9, '📢 嘲諷！', 'status');
        ev.push({ type: 'taunt', casterId: caster.id, radius: radius });
        break;
      }
      case 'summon': {
        var template = skill.summon || {
          name: '召喚物', icon: '🧚', hpRatio: 0.4, atkRatio: 0.55,
          duration: 30
        };
        if (skill.summonId && RPG.ENEMY_ABILITIES) {
          var found = lookupInTable(RPG.ENEMY_ABILITIES, skill.summonId);
          if (found) template = found;
        }
        spawnSummon(state, caster, template, ev);
        break;
      }
      case 'dash': {
        if (target && target.alive) {
          var ang = angleTo(target.x, target.y, caster.x, caster.y);
          var behindX = target.x + Math.cos(ang) * 0.9;
          var behindY = target.y + Math.sin(ang) * 0.9;
          tryMove(state, caster, behindX, behindY);
          caster.facing = angleTo(caster.x, caster.y, target.x, target.y);
          ev.push({ type: 'dash', casterId: caster.id,
            x: caster.x, y: caster.y });
          if (skill.power > 0) skillDamage(state, caster, target, skill, ev);
          else maybeApplySkillStatus(state, caster, target, skill, ev);
          if (skill.statusTarget === 'self' && skill.status) {
            applyStatusEffect(state, caster, { id: skill.status,
              duration: skill.statusDuration }, caster, ev);
          }
        }
        break;
      }
      case 'multi': {
        if (target && target.alive) {
          for (i = 0; i < skill.hits && target.alive; i++) {
            if (skill.projectile) {
              spawnProjectile(state, caster, target, skill, ev, i * 0.12);
            } else {
              skillDamage(state, caster, target, skill, ev);
            }
          }
        }
        break;
      }
      case 'projectile': {
        if (target && target.alive) {
          spawnProjectile(state, caster, target, skill, ev, 0);
        }
        break;
      }
      case 'aoe': case 'channel': {
        var cx = skill.selfCentered ? caster.x
          : (target ? target.x : caster.x);
        var cy = skill.selfCentered ? caster.y
          : (target ? target.y : caster.y);
        if (isChannelTick) {
          // 引導每 tick 直接結算範圍傷害 (無預警圈)
          enemiesOf(state, caster).forEach(function (foe) {
            if (dist(cx, cy, foe.x, foe.y) <= skill.radius) {
              skillDamage(state, caster, foe, skill, ev);
            }
          });
        } else {
          spawnAoe(state, caster, skill, cx, cy, ev);
        }
        break;
      }
      case 'drain': {
        if (target && target.alive) {
          var before = target.hp;
          var dmg = skillDamage(state, caster, target, skill, ev);
          var drained = Math.max(0, before - target.hp);
          if (drained > 0) {
            applyHealInternal(state, caster,
              drained * skill.drainRatio, caster, ev, true);
            log(state, caster.icon + ' ' + caster.name + ' 汲取了 ' +
              Math.round(drained * skill.drainRatio) + ' 點生命', 'heal');
          }
          void dmg;
        }
        break;
      }
      case 'execute': case 'damage': default: {
        if (target && target.alive) {
          if (skill.projectile && distC(caster, target) > 2) {
            spawnProjectile(state, caster, target, skill, ev, 0);
          } else {
            skillDamage(state, caster, target, skill, ev);
          }
        }
        break;
      }
    }
    return ev;
  }

  /* ---------------- 普通攻擊 ---------------- */

  function basicAttack(state, attackerId, targetId) {
    var ev = [];
    var attacker = typeof attackerId === 'string'
      ? combatantById(state, attackerId) : attackerId;
    if (!attacker || !attacker.alive) {
      return { ok: false, reason: '攻擊者已倒下', events: ev };
    }
    var eff = effStats(attacker, state);
    if (eff.flags.stun) return { ok: false, reason: '暈眩中', events: ev };
    if (attacker.casting) return { ok: false, reason: '正在施法', events: ev };
    var target = targetId
      ? (typeof targetId === 'string'
          ? combatantById(state, targetId) : targetId)
      : findTarget(state, attacker, 'nearest');
    if (!target || !target.alive) {
      return { ok: false, reason: '沒有目標', events: ev };
    }
    var d = distC(attacker, target);
    if (d > attacker.attackRange + 0.45) {
      return { ok: false, reason: '距離太遠', events: ev };
    }
    if (attacker.attackRange > 2.5 &&
        !lineOfSight(state.arena, attacker.x, attacker.y,
          target.x, target.y)) {
      return { ok: false, reason: '視線被阻擋', events: ev };
    }
    attacker.attackTimer = attacker.attackCooldown;
    attacker.facing = angleTo(attacker.x, attacker.y, target.x, target.y);
    if (state.stats) state.stats.basicAttacks++;
    ev.push({ type: 'basicAttack', attackerId: attacker.id,
      targetId: target.id });
    // 遠程普通攻擊走投射物，近戰立即結算
    if (attacker.attackRange > 2.5) {
      var fakeSkill = normalizeSkill({
        id: 'basic_ranged', name: '普通攻擊', icon: '🏹',
        kind: 'projectile', power: 1, range: attacker.attackRange,
        element: attacker.element === 'physical' ? 'physical'
          : attacker.element,
        magic: attacker.matk > attacker.atk,
        projectileSpeed: 13
      }, 'basic_ranged');
      spawnProjectile(state, attacker, target, fakeSkill, ev, 0, true);
      return { ok: true, reason: null, events: ev };
    }
    var dmg = calcDamage(attacker, target, {
      power: 1, isBasic: true, rng: state.rng, state: state,
      element: 'physical'
    });
    if (dmg.crit) {
      log(state, '💥 ' + attacker.icon + ' ' + attacker.name +
        ' 爆擊 ' + target.icon + ' ' + target.name + '，造成 ' +
        Math.round(dmg.amount) + ' 點傷害！', 'crit');
      if (state.stats) state.stats.crits++;
    } else if (!dmg.miss) {
      log(state, attacker.icon + ' ' + attacker.name + ' 攻擊 ' +
        target.icon + ' ' + target.name + '，造成 ' +
        Math.round(dmg.amount) + ' 點傷害' +
        (dmg.blocked ? '（被格擋）' : '') + '。', 'damage');
    }
    applyDamageInternal(state, target, dmg, attacker, ev);
    if (hasStatus(attacker, 'stealth')) {
      removeStatus(state, attacker, 'stealth', ev, true);
    }
    return { ok: true, reason: null, events: ev, damage: dmg };
  }

  /* ---------------- 投射物 ---------------- */

  function spawnProjectile(state, source, target, skill, ev, delay, isBasic) {
    var ang = angleTo(source.x, source.y, target.x, target.y);
    var speed = Math.max(3, skill.projectileSpeed || 10);
    var p = {
      id: 'proj' + Math.floor(state.time * 100) + '_' +
        state.projectiles.length,
      x: source.x + Math.cos(ang) * 0.4,
      y: source.y + Math.sin(ang) * 0.4,
      vx: Math.cos(ang) * speed,
      vy: Math.sin(ang) * speed,
      speed: speed,
      sourceId: source.id,
      team: source.team,
      targetId: target.id,
      tx: target.x, ty: target.y,
      skill: skill,
      element: skill.element,
      icon: skill.icon || '✨',
      radius: 0.28,
      pierce: !!skill.pierce,
      splash: skill.splash || 0,
      delay: delay || 0,
      life: 3.5,
      isBasic: !!isBasic,
      hitIds: {},
      homing: 3.2 // 轉向速率 (rad/s)，讓閃避仍有可能
    };
    state.projectiles.push(p);
    if (ev) ev.push({ type: 'projectileSpawned', projectileId: p.id,
      sourceId: source.id, targetId: target.id, skillId: skill.id });
    return p;
  }

  function projectileHit(state, p, target, ev) {
    var source = combatantById(state, p.sourceId);
    if (!source) return;
    if (p.splash > 0) {
      log(state, p.icon + ' ' + p.skill.name + ' 在 ' + target.name +
        ' 身邊爆炸！', 'info');
      enemiesOf(state, source).forEach(function (foe) {
        var d = dist(p.x, p.y, foe.x, foe.y);
        if (d <= p.splash + foe.radius) {
          var falloff = foe.id === target.id ? 1
            : clamp(1 - d / (p.splash + 1), 0.35, 0.8);
          skillDamage(state, source, foe, p.skill, ev,
            { power: p.skill.power * falloff });
        }
      });
    } else {
      skillDamage(state, source, target, p.skill, ev);
    }
    if (ev) ev.push({ type: 'projectileHit', projectileId: p.id,
      targetId: target.id, skillId: p.skill.id });
  }

  function tickProjectiles(state, dt, ev) {
    for (var i = state.projectiles.length - 1; i >= 0; i--) {
      var p = state.projectiles[i];
      if (p.delay > 0) { p.delay -= dt; continue; }
      p.life -= dt;
      var target = p.targetId ? combatantById(state, p.targetId) : null;
      // 追蹤目標 (有限轉向)
      if (target && target.alive && !p.pierce) {
        var desired = angleTo(p.x, p.y, target.x, target.y);
        var current = Math.atan2(p.vy, p.vx);
        var diff = angleDiff(desired, current);
        var turn = clamp(diff, -p.homing * dt, p.homing * dt);
        var na = current + turn;
        p.vx = Math.cos(na) * p.speed;
        p.vy = Math.sin(na) * p.speed;
        p.tx = target.x; p.ty = target.y;
      }
      // 分段移動避免高速穿透
      var steps = Math.max(1, Math.ceil(p.speed * dt / 0.2));
      var dead = false;
      for (var s = 0; s < steps && !dead; s++) {
        p.x += p.vx * dt / steps;
        p.y += p.vy * dt / steps;
        // 撞牆
        if (pointInObstacle(state.arena, p.x, p.y, 0) ||
            p.x < 0.2 || p.y < 0.2 ||
            p.x > state.arena.w - 0.2 || p.y > state.arena.h - 0.2) {
          floatText(state, p.x, p.y, '💨', 'miss');
          dead = true;
          break;
        }
        // 命中判定：目標優先，穿透型檢查所有敵人
        var source = combatantById(state, p.sourceId);
        var candidates = [];
        if (p.pierce && source) candidates = enemiesOf(state, source);
        else if (target && target.alive) candidates = [target];
        for (var ci = 0; ci < candidates.length; ci++) {
          var cand = candidates[ci];
          if (!cand.alive || p.hitIds[cand.id]) continue;
          if (dist(p.x, p.y, cand.x, cand.y) <= p.radius + cand.radius) {
            p.hitIds[cand.id] = true;
            projectileHit(state, p, cand, ev);
            if (!p.pierce) { dead = true; }
            break;
          }
        }
        // 目標已死且飛抵其最後位置：消散 (濺射仍結算)
        if (!dead && target && !target.alive &&
            dist(p.x, p.y, p.tx, p.ty) < 0.35) {
          if (p.splash > 0 && source) {
            enemiesOf(state, source).forEach(function (foe) {
              if (dist(p.x, p.y, foe.x, foe.y) <= p.splash) {
                skillDamage(state, source, foe, p.skill, ev,
                  { power: p.skill.power * 0.6 });
              }
            });
          }
          dead = true;
        }
      }
      if (dead || p.life <= 0) state.projectiles.splice(i, 1);
    }
  }

  /* ---------------- 範圍技能 / 預警圈 / 持續區域 ---------------- */

  function spawnAoe(state, caster, skill, x, y, ev) {
    var aoe = {
      id: 'aoe' + Math.floor(state.time * 100) + '_' + state.aoes.length,
      x: clamp(x, 0.5, state.arena.w - 0.5),
      y: clamp(y, 0.5, state.arena.h - 0.5),
      radius: skill.radius || 2.2,
      timer: Math.max(0, skill.telegraph || 0),
      total: Math.max(0.01, skill.telegraph || 0),
      sourceId: caster.id,
      team: caster.team,
      skill: skill,
      element: skill.element,
      icon: skill.icon,
      lingering: skill.lingering || 0,
      phase: 'telegraph', // telegraph -> detonate -> lingering
      tickTimer: 0,
      hostile: skill.kind !== 'heal'
    };
    state.aoes.push(aoe);
    if (skill.telegraph > 0.25) {
      log(state, '⚠️ ' + caster.icon + ' ' + caster.name + ' 的「' +
        skill.name + '」即將落下，快閃開！', 'info');
    }
    if (ev) ev.push({ type: 'aoeTelegraph', aoeId: aoe.id,
      x: aoe.x, y: aoe.y, radius: aoe.radius,
      delay: aoe.timer, team: caster.team, skillId: skill.id });
    if (aoe.timer <= 0) detonateAoe(state, aoe, ev);
    return aoe;
  }

  function detonateAoe(state, aoe, ev) {
    var source = combatantById(state, aoe.sourceId);
    if (!source) { aoe.phase = 'done'; return; }
    var skill = aoe.skill;
    var hitCount = 0;
    enemiesOf(state, source).forEach(function (foe) {
      var d = dist(aoe.x, aoe.y, foe.x, foe.y);
      if (d <= aoe.radius + foe.radius * 0.5) {
        // 中心全傷、邊緣衰減，鼓勵走位
        var falloff = clamp(1.1 - (d / aoe.radius) * 0.45, 0.55, 1.1);
        skillDamage(state, source, foe, skill, ev,
          { power: skill.power * falloff });
        if (skill.knockback > 0 && foe.alive) {
          knockback(state, foe, aoe.x, aoe.y, skill.knockback, ev);
        }
        hitCount++;
      }
    });
    floatText(state, aoe.x, aoe.y - 0.5,
      skill.icon + (hitCount ? ' 命中 ' + hitCount : ' 落空'), 'crit');
    if (hitCount > 1) {
      log(state, skill.icon + '「' + skill.name + '」同時命中 ' +
        hitCount + ' 個目標！', 'crit');
    }
    if (ev) ev.push({ type: 'aoeDetonated', aoeId: aoe.id,
      hitCount: hitCount, skillId: skill.id });
    if (aoe.lingering > 0) {
      aoe.phase = 'lingering';
      aoe.timer = aoe.lingering;
      aoe.total = aoe.lingering;
      aoe.tickTimer = 0;
      log(state, skill.icon + '「' + skill.name +
        '」的殘留區域持續存在，勿踏入！', 'info');
    } else {
      aoe.phase = 'done';
    }
  }

  function tickAoes(state, dt, ev) {
    for (var i = state.aoes.length - 1; i >= 0; i--) {
      var aoe = state.aoes[i];
      if (aoe.phase === 'telegraph') {
        aoe.timer -= dt;
        if (aoe.timer <= 0) detonateAoe(state, aoe, ev);
      } else if (aoe.phase === 'lingering') {
        aoe.timer -= dt;
        aoe.tickTimer += dt;
        if (aoe.tickTimer >= 1) {
          aoe.tickTimer -= 1;
          var source = combatantById(state, aoe.sourceId);
          if (source) {
            enemiesOf(state, source).forEach(function (foe) {
              if (dist(aoe.x, aoe.y, foe.x, foe.y) <= aoe.radius) {
                skillDamage(state, source, foe, aoe.skill, ev,
                  { power: aoe.skill.power * 0.55,
                    guaranteedHit: true });
              }
            });
          }
        }
        if (aoe.timer <= 0) aoe.phase = 'done';
      }
      if (aoe.phase === 'done') state.aoes.splice(i, 1);
    }
  }

  // 某點是否落在即將引爆的敵方預警圈內 (AI 躲圈用)。
  function dangerAt(state, c, x, y) {
    var danger = null;
    for (var i = 0; i < state.aoes.length; i++) {
      var aoe = state.aoes[i];
      if (aoe.team === c.team) continue;
      if (aoe.phase === 'telegraph' && aoe.timer < 1.1 &&
          dist(x, y, aoe.x, aoe.y) <= aoe.radius + 0.3) {
        danger = aoe;
        break;
      }
      if (aoe.phase === 'lingering' &&
          dist(x, y, aoe.x, aoe.y) <= aoe.radius) {
        danger = aoe;
        break;
      }
    }
    return danger;
  }

  // 找一個離開預警圈的安全點 (8 方向取樣)。
  function safePointFrom(state, c, aoe) {
    var best = null, bestScore = -Infinity;
    for (var i = 0; i < 8; i++) {
      var ang = i * Math.PI / 4;
      var r = aoe.radius + 0.9;
      var x = clamp(aoe.x + Math.cos(ang) * r, 0.6, state.arena.w - 0.6);
      var y = clamp(aoe.y + Math.sin(ang) * r, 0.6, state.arena.h - 0.6);
      if (circleBlocked(state.arena, x, y, c.radius)) continue;
      if (dangerAt(state, c, x, y)) continue;
      var score = -dist(c.x, c.y, x, y);
      if (score > bestScore) { bestScore = score; best = { x: x, y: y }; }
    }
    return best;
  }

  /* ---------------- AI：技能評分與選擇 ---------------- */

  // 回傳 {skill, target, score} 或 null。分數越高越值得放。
  function scoreAbility(state, c, skill) {
    if ((c.cooldowns[skill.id] || 0) > 0) return null;
    if (c.mp < skill.mpCost) return null;
    var eff = effStats(c, state);
    if (eff.flags.silence && skill.magic) return null;
    if (skill.minPhase > 0 && c.phase < skill.minPhase) return null;
    if (isNum(skill.hpBelow) && hpPct(c) > skill.hpBelow) return null;
    if (isNum(skill.hpAbove) && hpPct(c) < skill.hpAbove) return null;
    var foes = visibleEnemies(state, c);
    var allies = alliesOf(state, c);
    var target = null;
    var score = 0;
    switch (skill.kind) {
      case 'heal': {
        var hurt = lowestAlly(state, c, true);
        if (!hurt) return null;
        var pct = hpPct(hurt);
        if (skill.target === 'allAllies') {
          var hurtCount = allies.filter(function (a) {
            return hpPct(a) < 0.8;
          }).length;
          if (hurtCount < 2 && pct > 0.45) return null;
          score = 60 + hurtCount * 18 + (1 - pct) * 40;
          target = c;
        } else if (skill.target === 'self') {
          if (hpPct(c) > 0.55) return null;
          score = 55 + (1 - hpPct(c)) * 60;
          target = c;
        } else {
          if (pct > 0.72) return null;
          score = 50 + (1 - pct) * 70;
          if (pct < 0.3) score += 45; // 救命治療最高優先
          target = hurt;
        }
        break;
      }
      case 'revive': {
        var dead = deadAlly(state, c);
        if (!dead) return null;
        score = 130;
        target = dead;
        break;
      }
      case 'cleanse': {
        var afflicted = allies.filter(function (a) {
          return a.statusEffects.some(function (e) {
            var def = STATUS_DEFS[statusEntryId(e)];
            return def && def.kind === 'debuff';
          });
        });
        if (!afflicted.length) return null;
        score = 42;
        target = afflicted[0];
        break;
      }
      case 'shield': {
        var shieldTarget = lowestAlly(state, c, true);
        if (!shieldTarget || shieldTarget.shield > shieldTarget.maxHp * 0.25) {
          return null;
        }
        if (hpPct(shieldTarget) > 0.85 && state.time > 3) return null;
        score = 38 + (1 - hpPct(shieldTarget)) * 35;
        target = shieldTarget;
        break;
      }
      case 'buff': {
        if (skill.status) {
          var holders = skill.target === 'allAllies' ? allies : [c];
          var missing = holders.filter(function (a) {
            return !hasStatus(a, skill.status);
          }).length;
          if (!missing) return null;
          score = 30 + missing * 9;
        } else {
          score = 30;
        }
        target = skill.target === 'allAllies' ? c : c;
        break;
      }
      case 'debuff': {
        if (!foes.length) return null;
        target = findTarget(state, c,
          c.team === 'enemy' ? 'highestHp' : 'bossFirst');
        if (skill.status && target && hasStatus(target, skill.status)) {
          return null;
        }
        score = 34 + (target && target.isBoss ? 16 : 0);
        break;
      }
      case 'taunt': {
        var near = foes.filter(function (f) {
          return distC(c, f) <= (skill.radius || 5);
        }).length;
        if (!near) return null;
        // 有敵人正在打治療者時嘲諷價值暴增
        var healerThreatened = allies.some(function (a) {
          return a.aiType === 'healer' &&
            foes.some(function (f) {
              var t = topThreat(f, state);
              return t && t.id === a.id;
            });
        });
        score = 40 + near * 10 + (healerThreatened ? 55 : 0);
        target = c;
        break;
      }
      case 'summon': {
        var mine = state.combatants.filter(function (o) {
          return o.isSummon && o.alive && o.ownerId === c.id;
        }).length;
        if (mine >= 2) return null;
        if (!foes.length) return null;
        score = 46 - mine * 14;
        target = c;
        break;
      }
      case 'aoe': case 'channel': {
        if (!foes.length) return null;
        // 找敵人最密集的落點
        var bestCluster = 0, bestFoe = null;
        foes.forEach(function (f) {
          var n = countInRadius(state, f.x, f.y, skill.radius,
            f.team);
          if (n > bestCluster) { bestCluster = n; bestFoe = f; }
        });
        if (skill.selfCentered) {
          var around = foes.filter(function (f) {
            return distC(c, f) <= skill.radius;
          }).length;
          if (!around) return null;
          score = 32 + around * 22 + skill.power * 8;
          target = c;
        } else {
          if (!bestFoe) return null;
          if (bestCluster < 2 && skill.cooldown >= 14 &&
              foes.length > 1) return null; // 大招留給群聚
          score = 30 + bestCluster * 24 + skill.power * 7;
          target = bestFoe;
        }
        break;
      }
      case 'execute': {
        var low = foes.filter(function (f) {
          return hpPct(f) <= skill.executeThreshold + 0.1;
        }).sort(function (a, b) { return hpPct(a) - hpPct(b); })[0];
        if (!low) return null;
        score = 85;
        target = low;
        break;
      }
      case 'drain': {
        if (!foes.length) return null;
        target = findTarget(state, c, 'nearest');
        score = 36 + (1 - hpPct(c)) * 38;
        break;
      }
      case 'dash': {
        if (!foes.length) return null;
        target = c.aiType === 'assassin'
          ? findTarget(state, c, 'healer')
          : findTarget(state, c, 'lowestPct');
        score = 40;
        break;
      }
      default: { // damage / projectile / multi
        if (!foes.length) return null;
        target = c.team === 'party'
          ? (findTarget(state, c, 'focus') ||
             findTarget(state, c, 'lowestPct'))
          : findTarget(state, c, 'threat');
        if (!target) target = foes[0];
        score = 28 + skill.power * 13;
        if (hpPct(target) < 0.25) score += 22; // 收頭
        break;
      }
    }
    if (!target) return null;
    // 距離修正：太遠的技能等走近再放 (dash 例外)
    if (skill.range > 0 && skill.kind !== 'dash' &&
        skill.target !== 'allAllies' && skill.target !== 'allEnemies' &&
        !skill.selfCentered && target.id !== c.id) {
      var d = distC(c, target);
      if (d > skill.range + 1.5) score -= 26;
      else if (d > skill.range) score -= 8;
    }
    // 魔力保留：低魔時只放救命技能
    if (c.maxMp > 0 && c.mp / c.maxMp < 0.18 && score < 70) score -= 18;
    return { skill: skill, target: target, score: score };
  }

  function chooseAbility(state, c, threshold) {
    var skills = skillListFor(c);
    var scored = [];
    for (var i = 0; i < skills.length; i++) {
      var s = scoreAbility(state, c, skills[i]);
      if (s && s.score >= (threshold || 30)) scored.push(s);
    }
    if (!scored.length) return null;
    scored.sort(function (a, b) { return b.score - a.score; });
    // 在前三名中加權隨機，避免 AI 行為完全可預測 (仍由種子決定)
    var top = scored.slice(0, 3);
    var pick = rngWeighted(state.rng, top.map(function (s) {
      return { item: s, weight: Math.max(1, s.score - 20) };
    }));
    return pick || top[0];
  }

  /* ---------------- AI：共用意圖 ---------------- */

  function baseIntent(c) {
    return {
      moveTo: null, moveDir: null, stopDist: 0,
      action: null, skillId: null, targetId: null,
      attack: false, dodge: false, block: false,
      desiredRange: c.attackRange * 0.92
    };
  }

  function preferredRange(c) {
    switch (c.aiType) {
      case 'ranged': case 'caster': case 'healer': case 'support':
        return Math.max(4.2, c.attackRange * 0.8);
      case 'assassin': case 'melee': case 'brute': case 'tank':
      case 'boss': case 'swarm': case 'dps':
        return Math.max(0.9, c.attackRange * 0.92);
      default:
        return c.attackRange * 0.92;
    }
  }

  function isRangedType(c) {
    return c.aiType === 'ranged' || c.aiType === 'caster' ||
      c.aiType === 'healer' || c.aiType === 'support' ||
      c.attackRange > 3.2;
  }

  // 躲預警圈：回傳移動意圖或 null。聰明單位 (玩家隊伍/首領) 躲得勤。
  function dodgeAoeIntent(state, c) {
    var danger = dangerAt(state, c, c.x, c.y);
    if (!danger) return null;
    var smart = c.team === 'party' || c.isBoss ||
      c.aiType === 'assassin' || c.aiType === 'caster';
    var reactChance = smart ? 0.92 : 0.45;
    if (state.rng() > reactChance && danger.phase === 'telegraph' &&
        danger.timer > 0.45) {
      return null; // 反應慢的敵人晚點才躲
    }
    var safe = safePointFrom(state, c, danger);
    if (!safe) return null;
    var intent = baseIntent(c);
    intent.moveTo = safe;
    intent.stopDist = 0.1;
    intent.action = 'dodgeAoe';
    // 近在咫尺引爆時用翻滾
    if (danger.phase === 'telegraph' && danger.timer < 0.4 &&
        c.dodgeCooldown <= 0 && c.stamina >= 25) {
      intent.dodge = true;
      intent.moveDir = { x: safe.x - c.x, y: safe.y - c.y };
    }
    return intent;
  }

  /* ---------------- 敵人 AI ---------------- */

  function enemyAI(state, c, dt) {
    var intent = baseIntent(c);
    if (!c.alive) return intent;
    var eff = effStats(c, state);
    if (eff.flags.stun) { intent.action = 'stunned'; return intent; }
    var foes = visibleEnemies(state, c);
    // 恐懼：遠離恐懼來源
    if (eff.flags.fear) {
      var fearSrc = eff.flags.fear.sourceId
        ? combatantById(state, eff.flags.fear.sourceId) : null;
      intent.action = 'flee';
      intent.moveTo = fearSrc
        ? { x: clamp(c.x + (c.x - fearSrc.x) * 2, 0.6, state.arena.w - 0.6),
            y: clamp(c.y + (c.y - fearSrc.y) * 2, 0.6, state.arena.h - 0.6) }
        : { x: c.spawnX, y: c.spawnY };
      return intent;
    }
    // 躲圈優先 (首領/法師)
    var dodge = dodgeAoeIntent(state, c);
    if (dodge) return dodge;
    if (!foes.length) {
      intent.action = 'idle';
      return intent;
    }
    // 仇恨範圍外：巡邏
    var nearest = findTarget(state, c, 'nearest');
    if (nearest && distC(c, nearest) > c.aggroRange &&
        !topThreat(c, state)) {
      c.patrolTimer -= dt;
      if (!c.patrolTarget || c.patrolTimer <= 0 ||
          dist(c.x, c.y, c.patrolTarget.x, c.patrolTarget.y) < 0.4) {
        var ang = state.rng() * Math.PI * 2;
        var r = rngRange(state.rng, 1, 3);
        c.patrolTarget = {
          x: clamp(c.spawnX + Math.cos(ang) * r, 0.6, state.arena.w - 0.6),
          y: clamp(c.spawnY + Math.sin(ang) * r, 0.6, state.arena.h - 0.6)
        };
        c.patrolTimer = rngRange(state.rng, 2.5, 5);
      }
      intent.action = 'patrol';
      intent.moveTo = c.patrolTarget;
      intent.stopDist = 0.3;
      return intent;
    }
    // 逃跑：膽小型或設定 fleeAt 的敵人低血逃向場邊
    var fleeThreshold = c.fleeAt ||
      (c.aiType === 'coward' ? 0.35 : 0);
    if (fleeThreshold > 0 && hpPct(c) <= fleeThreshold && !c.isBoss) {
      intent.action = 'flee';
      // 往離最近敵人最遠的場邊跑
      var corners = [
        { x: 0.6, y: 0.6 }, { x: state.arena.w - 0.6, y: 0.6 },
        { x: 0.6, y: state.arena.h - 0.6 },
        { x: state.arena.w - 0.6, y: state.arena.h - 0.6 }
      ];
      var bestCorner = corners[0], bestScore = -Infinity;
      corners.forEach(function (corner) {
        var score = nearest ? dist(corner.x, corner.y,
          nearest.x, nearest.y) : 0;
        if (score > bestScore) { bestScore = score; bestCorner = corner; }
      });
      intent.moveTo = bestCorner;
      intent.stopDist = 0.1;
      return intent;
    }
    // 目標選擇：嘲諷強制 > 依 AI 類型
    var target = null;
    if (eff.flags.taunt && eff.flags.taunt.sourceId) {
      target = combatantById(state, eff.flags.taunt.sourceId);
      if (target && !target.alive) target = null;
    }
    if (!target) {
      switch (c.aiType) {
        case 'assassin':
          target = findTarget(state, c, 'healer') ||
            findTarget(state, c, 'lowestPct');
          break;
        case 'caster': case 'boss':
          // 聰明 AI：偶爾轉火治療者，其餘依仇恨
          target = topThreat(c, state);
          if (!target || state.rng() < 0.18) {
            var healer = findTarget(state, c, 'healer');
            if (healer && healer.aiType === 'healer') target = healer;
          }
          if (!target) target = nearest;
          break;
        case 'healer': case 'support':
          target = nearest;
          break;
        case 'swarm':
          target = findTarget(state, c, 'lowestPct') || nearest;
          break;
        default:
          target = topThreat(c, state) || nearest;
          break;
      }
    }
    if (!target) { intent.action = 'idle'; return intent; }
    intent.targetId = target.id;
    // 技能選擇
    var choice = chooseAbility(state, c, 32);
    if (choice) {
      var sk = choice.skill;
      var dToTarget = distC(c, choice.target);
      var inSkillRange = sk.selfCentered || sk.range <= 0 ||
        dToTarget <= sk.range + 0.4 ||
        sk.target === 'allAllies' || sk.target === 'allEnemies' ||
        sk.target === 'self';
      if (inSkillRange) {
        intent.action = 'skill';
        intent.skillId = sk.id;
        intent.targetId = choice.target.id;
        // 施放時站定 (引導/詠唱)，瞬發則邊打邊走
        if (sk.castTime > 0 || sk.channelTime > 0) return intent;
      } else {
        // 往技能目標靠近
        intent.moveTo = { x: choice.target.x, y: choice.target.y };
        intent.stopDist = Math.max(0.8, sk.range * 0.9);
        intent.action = 'chase';
        return intent;
      }
    }
    // 走位：遠程風箏、近戰貼身
    var d = distC(c, target);
    var want = preferredRange(c);
    if (isRangedType(c)) {
      if (d < want * 0.62) {
        // 被貼身：後撤拉開 (kite)
        intent.action = 'kite';
        intent.moveTo = {
          x: clamp(c.x + (c.x - target.x), 0.6, state.arena.w - 0.6),
          y: clamp(c.y + (c.y - target.y), 0.6, state.arena.h - 0.6)
        };
        intent.stopDist = 0.1;
      } else if (d > want) {
        intent.action = 'chase';
        intent.moveTo = { x: target.x, y: target.y };
        intent.stopDist = want;
      } else {
        intent.action = 'attack';
        // 遠程單位小幅橫移，避免站樁
        if (state.rng() < 0.3) {
          var strafeAng = angleTo(c.x, c.y, target.x, target.y) +
            (state.rng() < 0.5 ? Math.PI / 2 : -Math.PI / 2);
          intent.moveTo = {
            x: clamp(c.x + Math.cos(strafeAng) * 1.2, 0.6,
              state.arena.w - 0.6),
            y: clamp(c.y + Math.sin(strafeAng) * 1.2, 0.6,
              state.arena.h - 0.6)
          };
          intent.stopDist = 0.2;
        }
      }
    } else {
      if (d > want) {
        intent.action = 'chase';
        intent.moveTo = { x: target.x, y: target.y };
        intent.stopDist = want;
      } else {
        intent.action = 'attack';
      }
    }
    intent.attack = d <= c.attackRange + 0.4;
    // 坦克型敵人保護隊友：站到治療者與敵人之間
    if (c.aiType === 'tank') {
      var allyHealer = alliesOf(state, c).filter(function (a) {
        return a.aiType === 'healer' && a.id !== c.id;
      })[0];
      if (allyHealer && nearest) {
        intent.moveTo = {
          x: (allyHealer.x + nearest.x) / 2,
          y: (allyHealer.y + nearest.y) / 2
        };
        intent.stopDist = 0.5;
        intent.action = 'guard';
      }
    }
    return intent;
  }

  /* ---------------- 隊友 AI ---------------- */

  function partyAI(state, c, dt) {
    var intent = baseIntent(c);
    if (!c.alive) return intent;
    var eff = effStats(c, state);
    if (eff.flags.stun) { intent.action = 'stunned'; return intent; }
    if (eff.flags.fear) {
      var fearSrc = eff.flags.fear.sourceId
        ? combatantById(state, eff.flags.fear.sourceId) : null;
      intent.action = 'flee';
      intent.moveTo = fearSrc
        ? { x: clamp(c.x + (c.x - fearSrc.x) * 2, 0.6, state.arena.w - 0.6),
            y: clamp(c.y + (c.y - fearSrc.y) * 2, 0.6, state.arena.h - 0.6) }
        : { x: c.spawnX, y: c.spawnY };
      return intent;
    }
    var dodge = dodgeAoeIntent(state, c);
    if (dodge) return dodge;
    var foes = visibleEnemies(state, c);
    if (!foes.length) { intent.action = 'idle'; return intent; }
    // 集火目標：全隊共用 focus (殘血優先、首領次之)
    if (!state.focusTargetId ||
        !(combatantById(state, state.focusTargetId) || {}).alive) {
      var focus = foes.slice().sort(function (a, b) {
        var scoreA = hpPct(a) - (a.isBoss ? 0.15 : 0) +
          (a.isSummon ? 0.3 : 0);
        var scoreB = hpPct(b) - (b.isBoss ? 0.15 : 0) +
          (b.isSummon ? 0.3 : 0);
        return scoreA - scoreB;
      })[0];
      state.focusTargetId = focus ? focus.id : null;
    }
    var target = combatantById(state, state.focusTargetId) ||
      findTarget(state, c, 'nearest');
    intent.targetId = target ? target.id : null;
    // 技能 (治療/增益/傷害由評分決定)
    var choice = chooseAbility(state, c, 30);
    if (choice) {
      var sk = choice.skill;
      var dToTarget = distC(c, choice.target);
      var inRange = sk.selfCentered || sk.range <= 0 ||
        dToTarget <= sk.range + 0.4 ||
        sk.target === 'allAllies' || sk.target === 'allEnemies' ||
        sk.target === 'self';
      if (inRange) {
        intent.action = 'skill';
        intent.skillId = sk.id;
        intent.targetId = choice.target.id;
        if (sk.castTime > 0 || sk.channelTime > 0) return intent;
      } else if (sk.kind === 'heal' || sk.kind === 'revive') {
        intent.moveTo = { x: choice.target.x, y: choice.target.y };
        intent.stopDist = Math.max(1, sk.range * 0.85);
        intent.action = 'chase';
        return intent;
      }
    }
    if (!target) { intent.action = 'idle'; return intent; }
    var d = distC(c, target);
    var want = preferredRange(c);
    // 治療者站位：跟在隊伍後方、保持治療距離
    if (c.aiType === 'healer' || c.aiType === 'support') {
      var hurt = lowestAlly(state, c, true);
      var anchor = hurt || target;
      var dAnchor = distC(c, anchor);
      var nearestFoe = findTarget(state, c, 'nearest');
      if (nearestFoe && distC(c, nearestFoe) < 2.2) {
        intent.action = 'kite';
        intent.moveTo = {
          x: clamp(c.x + (c.x - nearestFoe.x), 0.6, state.arena.w - 0.6),
          y: clamp(c.y + (c.y - nearestFoe.y), 0.6, state.arena.h - 0.6)
        };
        intent.stopDist = 0.1;
      } else if (dAnchor > 6.5) {
        intent.action = 'follow';
        intent.moveTo = { x: anchor.x, y: anchor.y };
        intent.stopDist = 4.5;
      } else {
        intent.action = 'attack';
      }
      intent.attack = d <= c.attackRange + 0.4;
      return intent;
    }
    // 坦克：貼住目標並攔截衝向後排的敵人
    if (c.aiType === 'tank') {
      var backline = alliesOf(state, c).filter(function (a) {
        return (a.aiType === 'healer' || a.aiType === 'caster') &&
          a.id !== c.id;
      })[0];
      var diver = backline ? foes.filter(function (f) {
        return distC(f, backline) < 2.4 && f.id !== target.id;
      })[0] : null;
      var tankTarget = diver || target;
      intent.targetId = tankTarget.id;
      var dTank = distC(c, tankTarget);
      if (dTank > want) {
        intent.action = 'chase';
        intent.moveTo = { x: tankTarget.x, y: tankTarget.y };
        intent.stopDist = want;
      } else {
        intent.action = 'attack';
      }
      intent.attack = dTank <= c.attackRange + 0.4;
      // 血量低時舉盾
      if (hpPct(c) < 0.3 && c.stamina > 30) intent.block = true;
      return intent;
    }
    // 一般輸出：集火、保持距離、殘血時後撤等治療
    if (hpPct(c) < 0.22 && alliesOf(state, c).some(function (a) {
          return a.aiType === 'healer' && a.alive;
        })) {
      var healerAlly = alliesOf(state, c).filter(function (a) {
        return a.aiType === 'healer';
      })[0];
      intent.action = 'retreat';
      intent.moveTo = { x: healerAlly.x, y: healerAlly.y };
      intent.stopDist = 2.5;
      intent.attack = d <= c.attackRange + 0.4;
      return intent;
    }
    if (isRangedType(c) && d < want * 0.6) {
      intent.action = 'kite';
      intent.moveTo = {
        x: clamp(c.x + (c.x - target.x), 0.6, state.arena.w - 0.6),
        y: clamp(c.y + (c.y - target.y), 0.6, state.arena.h - 0.6)
      };
      intent.stopDist = 0.1;
    } else if (d > want) {
      intent.action = 'chase';
      intent.moveTo = { x: target.x, y: target.y };
      intent.stopDist = want;
    } else {
      intent.action = 'attack';
      // 近戰繞背：小幅切向移動爭取背後加成
      if (!isRangedType(c) && state.rng() < 0.35) {
        var tang = angleTo(target.x, target.y, c.x, c.y) +
          (idHash(c.id) > 0.5 ? 0.7 : -0.7);
        intent.moveTo = {
          x: target.x + Math.cos(tang) * want,
          y: target.y + Math.sin(tang) * want
        };
        intent.stopDist = 0.25;
      }
    }
    intent.attack = d <= c.attackRange + 0.4;
    return intent;
  }

  /* ---------------- 首領階段與激怒 ---------------- */

  function checkBossPhases(state, c, ev) {
    if (!c.isBoss || !c.alive || !c.phaseThresholds) return;
    var pct = hpPct(c);
    var nextPhase = 1;
    c.phaseThresholds.forEach(function (th) {
      if (pct <= th) nextPhase++;
    });
    if (nextPhase > c.phase) {
      c.phase = nextPhase;
      log(state, '👑 ' + c.icon + ' ' + c.name + ' 進入第 ' +
        c.phase + ' 階段！', 'boss');
      floatText(state, c.x, c.y - 1.3,
        '👑 第 ' + c.phase + ' 階段', 'boss');
      ev.push({ type: 'bossPhase', combatantId: c.id, phase: c.phase });
      // 階段轉換：咆哮擊退 + 短暫霸體 + 增益
      applyStatusEffect(state, c,
        { id: 'super_armor', duration: 4 }, c, ev);
      applyStatusEffect(state, c,
        { id: 'atk_up', duration: 12 }, c, ev);
      state.combatants.forEach(function (other) {
        if (other.alive && other.team !== c.team &&
            distC(c, other) <= 4) {
          knockback(state, other, c.x, c.y, 3, ev);
          if (other.casting) {
            interruptCast(state, other, '被首領咆哮打斷', ev);
          }
        }
      });
      // 後期階段召喚增援
      if (c.phase >= 3) {
        log(state, '👹 ' + c.name + ' 召喚了增援！', 'boss');
        spawnSummon(state, c, {
          name: c.name + '的爪牙', icon: '👹',
          hpRatio: 0.22, atkRatio: 0.4, duration: 45, aiType: 'melee'
        }, ev);
        spawnSummon(state, c, {
          name: c.name + '的爪牙', icon: '👹',
          hpRatio: 0.22, atkRatio: 0.4, duration: 45, aiType: 'melee'
        }, ev);
      }
      // 清除冷卻，讓新階段技能立刻可用
      Object.keys(c.cooldowns).forEach(function (k) {
        c.cooldowns[k] = Math.min(c.cooldowns[k], 1);
      });
    }
  }

  function checkEnrage(state, ev) {
    if (state.time < state.enrageAt) return;
    state.enemies.forEach(function (c) {
      if (c.isBoss && c.alive && !c.enraged) {
        c.enraged = true;
        applyStatusEffect(state, c,
          { id: 'enrage', duration: 9999 }, c, ev);
        log(state, '🔥 ' + c.icon + ' ' + c.name +
          ' 激怒了！攻擊大幅提升！', 'boss');
        floatText(state, c.x, c.y - 1.3, '🔥 激怒！', 'boss');
        ev.push({ type: 'enrage', combatantId: c.id });
      }
    });
  }

  /* ---------------- 玩家輸入 ---------------- */

  function playerIntent(state, c, inputs) {
    var intent = baseIntent(c);
    if (!inputs) return intent;
    if (inputs.targetId) intent.targetId = inputs.targetId;
    if (inputs.move && (inputs.move.x || inputs.move.y)) {
      var len = Math.sqrt(inputs.move.x * inputs.move.x +
        inputs.move.y * inputs.move.y) || 1;
      intent.moveDir = {
        x: inputs.move.x / len, y: inputs.move.y / len
      };
      intent.action = 'move';
    }
    if (inputs.dodge) intent.dodge = true;
    if (inputs.block) intent.block = true;
    if (inputs.skillId) {
      intent.action = 'skill';
      intent.skillId = inputs.skillId;
    } else if (inputs.attack) {
      intent.attack = true;
      intent.action = 'attack';
      // 攻擊但目標太遠：自動靠近
      var target = intent.targetId
        ? combatantById(state, intent.targetId)
        : findTarget(state, c, 'nearest');
      if (target) {
        intent.targetId = target.id;
        if (!intent.moveDir && distC(c, target) > c.attackRange) {
          intent.moveTo = { x: target.x, y: target.y };
          intent.stopDist = c.attackRange * 0.92;
        }
      }
    }
    return intent;
  }

  /* ---------------- 意圖執行 ---------------- */

  function executeIntent(state, c, intent, dt, ev) {
    if (!c.alive || !intent) return;
    var eff = effStats(c, state);
    if (eff.flags.stun) return;
    c.intent = intent;
    // 翻滾閃避：無敵幀 + 位移
    if (intent.dodge && c.dodgeCooldown <= 0 && c.stamina >= 25 &&
        !c.casting) {
      c.stamina -= 25;
      c.dodging = 0.38;
      c.dodgeCooldown = 1.1;
      if (state.stats) state.stats.dodges++;
      var dir = intent.moveDir;
      if (!dir && intent.moveTo) {
        dir = { x: intent.moveTo.x - c.x, y: intent.moveTo.y - c.y };
      }
      if (!dir) dir = { x: Math.cos(c.facing), y: Math.sin(c.facing) };
      var dl = Math.sqrt(dir.x * dir.x + dir.y * dir.y) || 1;
      c.knock = { vx: dir.x / dl * 9, vy: dir.y / dl * 9, t: 0.3 };
      c.facing = Math.atan2(dir.y, dir.x);
      floatText(state, c.x, c.y - 0.6, '💨 翻滾', 'dodge');
      ev.push({ type: 'dodgeRoll', combatantId: c.id });
      return;
    }
    // 格擋
    c.blocking = !!intent.block && c.stamina > 0 && !c.casting;
    if (c.blocking && state.stats) state.stats.blocks++;
    // 技能
    if (intent.action === 'skill' && intent.skillId && !c.casting) {
      useSkill(state, c.id, intent.skillId, intent.targetId);
      // useSkill 的 events 已寫入 log；此處補事件轉發
      ev.push({ type: 'aiSkill', combatantId: c.id,
        skillId: intent.skillId });
    }
    // 移動 (施法中站定，引導可緩慢移動)
    var speedMult = 1;
    if (c.casting) speedMult = c.casting.channel ? 0.35 : 0;
    if (c.blocking) speedMult *= 0.45;
    if (eff.flags.root) speedMult = 0;
    var speed = eff.speed * speedMult;
    if (speed > 0 && c.dodging <= 0) {
      if (intent.moveDir) {
        c.facing = Math.atan2(intent.moveDir.y, intent.moveDir.x);
        tryMove(state, c,
          c.x + intent.moveDir.x * speed * dt,
          c.y + intent.moveDir.y * speed * dt);
      } else if (intent.moveTo) {
        moveToward(state, c, intent.moveTo.x, intent.moveTo.y,
          speed, dt, intent.stopDist || 0);
      }
    }
    // 面向目標
    if (intent.targetId && !intent.moveDir) {
      var t = combatantById(state, intent.targetId);
      if (t && t.alive) {
        c.facing = angleTo(c.x, c.y, t.x, t.y);
      }
    }
    // 普通攻擊
    if (intent.attack && c.attackTimer <= 0 && !c.casting) {
      var target = intent.targetId
        ? combatantById(state, intent.targetId) : null;
      if (!target || !target.alive || target.team === c.team) {
        target = findTarget(state, c, 'nearest');
      }
      if (target && distC(c, target) <= c.attackRange + 0.45) {
        var res = basicAttack(state, c.id, target.id);
        if (res.events) {
          res.events.forEach(function (e) { ev.push(e); });
        }
      }
    }
    // 逃跑抵達場邊 = 成功脫離
    if (intent.action === 'flee' && c.team === 'enemy' &&
        c.fleeAt > 0) {
      var nearEdge = c.x < 0.9 || c.y < 0.9 ||
        c.x > state.arena.w - 0.9 || c.y > state.arena.h - 0.9;
      if (nearEdge) {
        c.escaped = true;
        c.alive = false;
        log(state, '🏃 ' + c.icon + ' ' + c.name + ' 逃離了戰場！', 'info');
        floatText(state, c.x, c.y - 0.8, '🏃 逃跑', 'miss');
        ev.push({ type: 'escaped', combatantId: c.id });
        syncRef(c);
      }
    }
  }

  /* ---------------- 每幀計時器 ---------------- */

  function tickTimers(state, c, dt, ev) {
    if (!c.alive) return;
    var eff = effStats(c, state);
    // 技能冷卻
    Object.keys(c.cooldowns).forEach(function (k) {
      if (c.cooldowns[k] > 0) {
        c.cooldowns[k] = Math.max(0, c.cooldowns[k] - dt);
      }
    });
    c.attackTimer = Math.max(0, c.attackTimer - dt);
    c.dodgeCooldown = Math.max(0, c.dodgeCooldown - dt);
    c.dodging = Math.max(0, c.dodging - dt);
    // 體力回復 (格擋中緩慢消耗)
    if (c.blocking) {
      c.stamina = Math.max(0, c.stamina - 7 * dt);
      if (c.stamina <= 0) c.blocking = false;
    } else {
      c.stamina = Math.min(c.maxStamina, c.stamina + 16 * dt);
    }
    // 連擊衰減
    if (c.combo > 0) {
      c.comboTimer -= dt;
      if (c.comboTimer <= 0) breakCombo(state, c, null);
    }
    // 回復
    if (eff.regenHp > 0 && c.hp < c.maxHp) {
      c.hp = Math.min(c.maxHp, c.hp + eff.regenHp * dt);
    }
    if (eff.regenMp > 0 && c.mp < c.maxMp) {
      c.mp = Math.min(c.maxMp, c.mp + eff.regenMp * dt);
    }
    if (eff.shieldPerSec > 0) {
      c.shield = Math.min(c.maxHp * 0.5,
        c.shield + eff.shieldPerSec * dt);
    }
    decayThreat(c, dt);
    tickKnockback(state, c, dt);
    clampToArena(state, c);
  }

  /* ---------------- 勝負判定 ---------------- */

  function checkBattleEnd(state, ev) {
    if (state.over) return;
    var partyAlive = state.party.some(function (c) {
      return c.alive && !c.isSummon;
    });
    var enemiesAlive = state.enemies.some(function (c) {
      return c.alive && !c.isSummon && !c.escaped;
    });
    if (!enemiesAlive && !partyAlive &&
        !state.party.some(function (c) { return !c.isSummon; }) &&
        !state.enemies.some(function (c) { return !c.isSummon; })) {
      state.over = true;
      state.winner = 'draw';
      ev.push({ type: 'draw', time: state.time });
    } else if (!enemiesAlive && partyAlive) {
      state.over = true;
      state.winner = 'party';
      log(state, '🎉 勝利！戰鬥耗時 ' + fmtTime(state.time) + '。', 'info');
      state.rewards = rewardsFor(state);
      // 召喚物在勝利後消散
      state.combatants.forEach(function (c) {
        if (c.isSummon && c.alive) c.alive = false;
      });
      ev.push({ type: 'victory', time: state.time,
        rewards: state.rewards });
    } else if (!partyAlive) {
      state.over = true;
      state.winner = 'enemy';
      log(state, '💀 隊伍全滅……戰鬥耗時 ' + fmtTime(state.time) + '。',
        'death');
      ev.push({ type: 'defeat', time: state.time });
    }
  }

  /* ---------------- 主 tick ---------------- */

  function tickStep(state, dt, inputs, ev) {
    state.time += dt;
    state.round = Math.floor(state.time);
    // 疲勞：60 秒後每 15 秒全體增傷 12%，保證戰鬥收尾
    state.fatigueMult = state.time > 60
      ? 1 + Math.floor((state.time - 60) / 15) * 0.12 : 1;
    if (state.time > 60 && !state._fatigueAnnounced) {
      state._fatigueAnnounced = true;
      log(state, '⏳ 戰鬥拖得太久，雙方都愈戰愈勇（傷害提升）！', 'info');
    }
    // 1) 狀態與計時器
    state.combatants.forEach(function (c) {
      invalidateEff(c);
    });
    state.combatants.slice().forEach(function (c) {
      if (c.alive) tickStatusesFor(state, c, dt, ev);
    });
    state.combatants.forEach(function (c) {
      tickTimers(state, c, dt, ev);
    });
    tickSummons(state, dt, ev);
    // 2) 施法進度
    state.combatants.slice().forEach(function (c) {
      if (c.alive && c.casting) tickCasting(state, c, dt, ev);
    });
    // 3) AI 決策 (錯開啟始時間，每 0.18 秒思考一次)
    var player = state.party.filter(function (c) {
      return !c.isSummon;
    })[0];
    state.combatants.forEach(function (c) {
      if (!c.alive) return;
      c.thinkTimer -= dt;
      var isPlayer = player && c.id === player.id && !state.autoAll &&
        !(inputs && inputs.autoAll);
      if (isPlayer) {
        c.intent = playerIntent(state, c, inputs || {});
      } else if (c.thinkTimer <= 0) {
        c.thinkTimer = 0.18;
        c.intent = c.team === 'enemy'
          ? enemyAI(state, c, 0.18)
          : partyAI(state, c, 0.18);
      }
    });
    // 4) 執行意圖 (移動/攻擊/技能)
    state.combatants.slice().forEach(function (c) {
      if (c.alive && c.intent) executeIntent(state, c, c.intent, dt, ev);
    });
    // 5) 分離與投射物/範圍結算
    applySeparation(state, dt);
    tickProjectiles(state, dt, ev);
    tickAoes(state, dt, ev);
    tickFloatingTexts(state, dt);
    // 6) 首領階段 / 激怒 / 勝負
    state.enemies.forEach(function (c) {
      checkBossPhases(state, c, ev);
    });
    checkEnrage(state, ev);
    state.combatants.forEach(syncRef);
    checkBattleEnd(state, ev);
  }

  function tickBattle(state, dt, inputs) {
    var ev = [];
    if (!state || state.over) return ev;
    dt = isNum(dt) ? clamp(dt, 0, 0.5) : 0.016;
    if (dt <= 0) return ev;
    // 大步長拆成小步，避免穿牆/跳過預警圈
    var steps = Math.max(1, Math.ceil(dt / 0.05));
    var sub = dt / steps;
    for (var i = 0; i < steps && !state.over; i++) {
      tickStep(state, sub, inputs || {}, ev);
    }
    return ev;
  }

  /* ---------------- 無頭自動戰鬥模擬 ---------------- */

  function cloneEntity(e) {
    if (!e || typeof e !== 'object') return {};
    var copy = {};
    Object.keys(e).forEach(function (k) { copy[k] = e[k]; });
    if (e.stats) copy.stats = Object.assign({}, e.stats);
    if (e.attributes) copy.attributes = Object.assign({}, e.attributes);
    copy.statusEffects = [];
    if (Array.isArray(e.skills)) copy.skills = e.skills.slice();
    if (Array.isArray(e.abilities)) copy.abilities = e.abilities.slice();
    if (e.resistances) copy.resistances = Object.assign({}, e.resistances);
    // 模擬從滿血開始 (除非明確給了 hp 且 >0 則尊重之)
    if (!isNum(copy.hp) || copy.hp <= 0) delete copy.hp;
    if (!isNum(copy.mp) || copy.mp < 0) delete copy.mp;
    delete copy.x;
    delete copy.y;
    return copy;
  }

  function simulateCombat(partyChars, enemyInstances, opts) {
    opts = opts || {};
    var seed = opts.seed !== undefined ? opts.seed : 1;
    var maxTime = isNum(opts.maxTime) ? opts.maxTime : 120;
    var party = (partyChars || []).map(cloneEntity);
    var enemies = (enemyInstances || []).map(cloneEntity);
    var state = createBattle({
      party: party, enemies: enemies, seed: seed,
      arena: opts.arena, autoAll: true,
      enrageAt: isNum(opts.enrageAt) ? opts.enrageAt : 90
    });
    var dt = 0.1;
    while (!state.over && state.time < maxTime) {
      tickBattle(state, dt, { autoAll: true });
    }
    var winner;
    if (state.over) {
      winner = state.winner;
    } else {
      // 超時：以剩餘生命比例判定，接近則平手
      var partyPct = state.party.filter(function (c) {
        return !c.isSummon;
      }).reduce(function (sum, c) { return sum + hpPct(c); }, 0) /
        Math.max(1, state.party.filter(function (c) {
          return !c.isSummon;
        }).length);
      var enemyPct = state.enemies.filter(function (c) {
        return !c.isSummon;
      }).reduce(function (sum, c) { return sum + hpPct(c); }, 0) /
        Math.max(1, state.enemies.filter(function (c) {
          return !c.isSummon;
        }).length);
      if (Math.abs(partyPct - enemyPct) < 0.08) winner = 'draw';
      else winner = partyPct > enemyPct ? 'party' : 'enemy';
      log(state, '⏱️ 戰鬥超時，判定為' +
        (winner === 'draw' ? '平手' :
          winner === 'party' ? '隊伍優勢勝利' : '敵方優勢勝利') + '。',
        'info');
    }
    var rewards = winner === 'party'
      ? (state.rewards || rewardsFor(state))
      : { xp: 0, gold: 0, loot: [] };
    if (winner === 'party' && typeof RPG.gainXp === 'function') {
      // 只套用到 clone，不污染呼叫端的原始角色物件
      var share = Math.floor(rewards.xp / Math.max(1, party.length));
      party.forEach(function (ch) {
        try { RPG.gainXp(ch, share); } catch (e) { /* 忽略 */ }
      });
    }
    var bestCombo = 0;
    state.party.forEach(function (c) {
      if (c.bestCombo > bestCombo) bestCombo = c.bestCombo;
    });
    log(state, '📊 結算：' +
      (winner === 'party' ? '🎉 勝利' :
        winner === 'enemy' ? '💀 敗北' : '🤝 平手') +
      '，耗時 ' + fmtTime(state.time) +
      '，造成傷害 ' + Math.round(state.stats.damageDealt) +
      '，承受傷害 ' + Math.round(state.stats.damageTaken) +
      '，最高連擊 ' + bestCombo + '。', 'info');
    return {
      winner: winner,
      durationSec: round1(state.time),
      log: state.log.slice(),
      xp: rewards.xp,
      gold: rewards.gold,
      loot: rewards.loot,
      party: state.party.filter(function (c) {
        return !c.isSummon;
      }).map(function (c) {
        return {
          name: c.name, icon: c.icon,
          hp: Math.max(0, Math.round(c.hp)),
          maxHp: Math.round(c.maxHp), alive: c.alive,
          damageDealt: Math.round(c.damageDealt),
          healingDone: Math.round(c.healingDone),
          bestCombo: c.bestCombo
        };
      }),
      enemies: state.enemies.filter(function (c) {
        return !c.isSummon;
      }).map(function (c) {
        return {
          name: c.name, icon: c.icon,
          hp: Math.max(0, Math.round(c.hp)),
          maxHp: Math.round(c.maxHp), alive: c.alive && !c.escaped,
          escaped: !!c.escaped
        };
      }),
      enemiesKilled: state.stats.enemiesKilled,
      damageDealt: Math.round(state.stats.damageDealt),
      damageTaken: Math.round(state.stats.damageTaken),
      healingDone: Math.round(state.stats.healingDone),
      bestCombo: bestCombo,
      seed: seed
    };
  }

  /* ---------------- 摘要與描述 (UI 輔助) ---------------- */

  function describeCombatant(c) {
    var eff = effStats(c, null);
    var statuses = (c.statusEffects || []).map(function (e) {
      var def = STATUS_DEFS[statusEntryId(e)] || {};
      return (def.icon || '✨') + (def.name || statusEntryId(e));
    });
    return {
      id: c.id, name: c.name, icon: c.icon, team: c.team,
      level: c.level, aiType: c.aiType, isBoss: c.isBoss,
      hp: Math.round(c.hp), maxHp: Math.round(c.maxHp),
      hpPct: round1(hpPct(c) * 100),
      mp: Math.round(c.mp), maxMp: Math.round(c.maxMp),
      shield: Math.round(c.shield),
      atk: Math.round(eff.atk), matk: Math.round(eff.matk),
      def: Math.round(eff.def), mdef: Math.round(eff.mdef),
      critChance: round1(eff.critChance * 100),
      dodge: round1(eff.dodge * 100),
      speed: round1(eff.speed),
      combo: c.combo, comboName: comboTier(c.combo).name,
      alive: c.alive, escaped: !!c.escaped,
      x: round1(c.x), y: round1(c.y),
      statuses: statuses,
      casting: c.casting ? c.casting.skill.name : null,
      phase: c.phase
    };
  }

  function battleSummary(state) {
    return {
      time: round1(state.time),
      timeText: fmtTime(state.time),
      over: state.over,
      winner: state.winner,
      party: state.party.map(describeCombatant),
      enemies: state.enemies.map(describeCombatant),
      projectiles: state.projectiles.length,
      aoes: state.aoes.length,
      stats: Object.assign({}, state.stats),
      rewards: state.rewards
    };
  }

  /* ---------------- 匯出 ---------------- */

  RPG.combat = {
    makeCombatant: makeCombatant,
    calcDamage: calcDamage,
    applyDamage: applyDamage,
    applyHeal: applyHeal,
    createBattle: createBattle,
    tickBattle: tickBattle,
    enemyAI: enemyAI,
    partyAI: partyAI,
    useSkill: useSkill,
    basicAttack: basicAttack,
    rewardsFor: rewardsFor,
    applyRewards: applyRewards,
    addThreat: addThreat,
    topThreat: topThreat,
    comboMultiplier: comboMultiplier,
    comboTier: comboTier,
    lineOfSight: lineOfSight,
    findTarget: findTarget,
    // 輔助 API
    effStats: effStats,
    applyStatusEffect: applyStatusEffect,
    removeStatus: removeStatus,
    dispel: dispel,
    interruptCast: interruptCast,
    knockback: knockback,
    reviveCombatant: reviveCombatant,
    spawnSummon: spawnSummon,
    combatantById: combatantById,
    describeCombatant: describeCombatant,
    battleSummary: battleSummary,
    lookupSkill: lookupSkill,
    lookupEnemyAbility: lookupEnemyAbility,
    normalizeSkill: normalizeSkill,
    skillListFor: skillListFor,
    elementMultiplier: elementMultiplier,
    hpPct: hpPct,
    makeRng: makeRng,
    ELEMENTS: ELEMENTS,
    STATUS_DEFS: STATUS_DEFS,
    BUILTIN_SKILLS: BUILTIN_SKILLS,
    BUILTIN_ENEMY_ABILITIES: BUILTIN_ENEMY_ABILITIES,
    COMBO_TIERS: COMBO_TIERS
  };

  RPG.simulateCombat = simulateCombat;
})();
