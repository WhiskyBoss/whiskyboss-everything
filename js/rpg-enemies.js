var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var RPG = KOS.rpg = KOS.rpg || {};

  /* ============================================================
     WhiskyBoss Everything — RPG 敵人系統 (rpg-enemies)
     純邏輯、零外部相依、可在 Node vm 以 stub KOS 載入。
     涵蓋：敵人模板與家族、敵人技能、首領階段、菁英詞綴、
     等級縮放曲線、生成與隊伍編成、AI 決策與移動轉向、
     戰鬥結算（抗性／弱點／狀態）、掉落擲骰、遭遇預算編成、
     圖鑑解鎖、威脅評估與模擬 tick。介面文字為 zh-TW。
     兄弟模組（rpg-items 等）一律在呼叫當下解析並有後備路徑，
     因此本檔可單獨載入、單獨測試，不依賴載入順序。
     ============================================================ */

  /* ---------------- 基礎工具 ---------------- */

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function clamp(v, min, max) {
    if (!isNum(v)) v = min;
    if (min > max) { var t = min; min = max; max = t; }
    if (v < min) return min;
    if (v > max) return max;
    return v;
  }
  function clamp01(v) { return clamp(v, 0, 1); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function round2(v) { return Math.round(v * 100) / 100; }
  function round3(v) { return Math.round(v * 1000) / 1000; }
  function int(v, fallback) {
    v = Math.floor(Number(v));
    return isFinite(v) ? v : (fallback || 0);
  }
  function str(v, fallback) {
    return (typeof v === 'string' && v.length) ? v : (fallback || '');
  }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function obj(v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }
  function keys(o) { return Object.keys(obj(o)); }
  function has(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
  function deepClone(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) {
      var out = [];
      for (var i = 0; i < v.length; i++) out.push(deepClone(v[i]));
      return out;
    }
    var copy = {};
    for (var k in v) if (has(v, k)) copy[k] = deepClone(v[k]);
    return copy;
  }
  function dist2(ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    return dx * dx + dy * dy;
  }
  function dist(ax, ay, bx, by) { return Math.sqrt(dist2(ax, ay, bx, by)); }
  function angleTo(ax, ay, bx, by) { return Math.atan2(by - ay, bx - ax); }
  function angleDiff(a, b) {
    var d = (a - b) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
  }
  function sum(list, fn) {
    var total = 0;
    for (var i = 0; i < list.length; i++) total += fn ? fn(list[i], i) : list[i];
    return total;
  }
  function average(list, fn) {
    return list.length ? sum(list, fn) / list.length : 0;
  }
  function median(list) {
    if (!list.length) return 0;
    var sorted = list.slice().sort(function (a, b) { return a - b; });
    var mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  /* ---------------- 隨機數（自有後備） ----------------
     兄弟模組若提供 RPG.makeRng 則優先使用；否則用本檔的
     mulberry32。所有接受 rng 的函式都容忍三種形狀：
     函式 rng()、物件 {next()}、物件 {random()}，以及省略。 */

  function hashSeed(seed) {
    if (isNum(seed)) return (seed >>> 0) || 0x9e3779b9;
    var s = String(seed == null ? 'kavalan-enemies' : seed);
    var h = 2166136261 >>> 0;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) || 0x9e3779b9;
  }

  function ownMakeRng(seed) {
    var state = hashSeed(seed);
    function next() {
      state = (state + 0x6d2b79f5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    var rng = function () { return next(); };
    rng.next = next;
    rng.random = next;
    rng.range = function (min, max) { return min + next() * (max - min); };
    rng.int = function (min, max) {
      if (max < min) { var t = min; min = max; max = t; }
      return min + Math.floor(next() * (max - min + 1));
    };
    rng.chance = function (p) { return next() < clamp01(p); };
    rng.pick = function (list) {
      return list && list.length ? list[Math.floor(next() * list.length)] : null;
    };
    rng.seed = state;
    return rng;
  }

  // 解析呼叫端傳入的 rng；省略時先問兄弟模組，再用自有後備。
  function resolveRng(rng) {
    if (typeof rng === 'function') return rng;
    if (rng && typeof rng.next === 'function') {
      return function () { return rng.next(); };
    }
    if (rng && typeof rng.random === 'function') {
      return function () { return rng.random(); };
    }
    if (typeof RPG.makeRng === 'function') {
      try {
        var made = RPG.makeRng();
        if (typeof made === 'function') return made;
        if (made && typeof made.next === 'function') {
          return function () { return made.next(); };
        }
      } catch (e) { /* 兄弟模組異常時退回自有 rng，不中斷生成 */ }
    }
    return ownMakeRng((Date.now() % 2147483647) ^ 0x51ab);
  }

  function rngNext(rng) {
    var v = rng();
    if (!isNum(v)) return 0.5;
    return clamp01(v === 1 ? 0.999999 : v);
  }
  function rngRange(rng, min, max) { return min + rngNext(rng) * (max - min); }
  function rngInt(rng, min, max) {
    min = int(min); max = int(max);
    if (max < min) { var t = min; min = max; max = t; }
    return min + Math.floor(rngNext(rng) * (max - min + 1));
  }
  function rngChance(rng, p) { return rngNext(rng) < clamp01(p); }
  function rngPick(rng, list) {
    if (!list || !list.length) return null;
    return list[Math.floor(rngNext(rng) * list.length)];
  }
  function rngShuffle(rng, list) {
    var out = list.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(rngNext(rng) * (i + 1));
      var t = out[i]; out[i] = out[j]; out[j] = t;
    }
    return out;
  }
  // 加權抽選：entries 為 [{weight, ...}]，回傳被抽中的 entry 或 null。
  function rngWeighted(rng, entries, weightFn) {
    var total = 0, i, w;
    var weights = [];
    for (i = 0; i < entries.length; i++) {
      w = weightFn ? weightFn(entries[i], i) : entries[i].weight;
      w = isNum(w) && w > 0 ? w : 0;
      weights.push(w);
      total += w;
    }
    if (total <= 0) return null;
    var roll = rngNext(rng) * total;
    for (i = 0; i < entries.length; i++) {
      roll -= weights[i];
      if (roll < 0) return entries[i];
    }
    return entries[entries.length - 1];
  }
  // 常態近似（Irwin–Hall）：讓個體數值有自然浮動而非全均勻。
  function rngNormal(rng, mean, spread) {
    var s = 0;
    for (var i = 0; i < 4; i++) s += rngNext(rng);
    return mean + (s - 2) * 0.5 * spread;
  }
  RPG.enemyMakeRng = ownMakeRng;

  /* ---------------- 元素與狀態詞彙 ---------------- */

  var ELEMENTS = ['physical', 'fire', 'frost', 'lightning', 'poison',
    'shadow', 'holy', 'arcane', 'nature', 'water', 'earth', 'wind'];
  var ELEMENT_NAMES = {
    physical: '物理', fire: '火焰', frost: '冰霜', lightning: '閃電',
    poison: '毒素', shadow: '暗影', holy: '神聖', arcane: '奧術',
    nature: '自然', water: '水流', earth: '大地', wind: '疾風'
  };
  var ELEMENT_ICONS = {
    physical: '⚔️', fire: '🔥', frost: '❄️', lightning: '⚡',
    poison: '☠️', shadow: '🌑', holy: '✨', arcane: '🔮',
    nature: '🌿', water: '💧', earth: '🪨', wind: '🌪️'
  };
  // 元素相剋：攻擊元素對防禦元素的主場加成（與模板抗性疊加前先查表）。
  var ELEMENT_COUNTERS = {
    fire: ['frost', 'nature', 'plant'],
    frost: ['fire', 'water'],
    lightning: ['water', 'wind'],
    water: ['fire', 'earth'],
    earth: ['lightning', 'fire'],
    wind: ['earth', 'poison'],
    holy: ['shadow'],
    shadow: ['holy', 'arcane'],
    arcane: ['shadow', 'elemental'],
    nature: ['earth', 'water'],
    poison: ['nature'],
    physical: ['arcane']
  };
  RPG.ENEMY_ELEMENTS = ELEMENTS.slice();
  RPG.ENEMY_ELEMENT_NAMES = deepClone(ELEMENT_NAMES);
  RPG.ENEMY_ELEMENT_ICONS = deepClone(ELEMENT_ICONS);
  RPG.elementName = function (element) {
    return ELEMENT_NAMES[element] || String(element || '物理');
  };
  RPG.elementCounters = function (attackElement, defendElement) {
    var list = ELEMENT_COUNTERS[attackElement] || [];
    return list.indexOf(defendElement) >= 0;
  };

  var STATUS_DEFS = {
    burn: { name: '燃燒', icon: '🔥', kind: 'dot', element: 'fire', stackable: true, maxStacks: 5 },
    chill: { name: '冰寒', icon: '❄️', kind: 'slow', element: 'frost', stackable: false, maxStacks: 1 },
    freeze: { name: '凍結', icon: '🧊', kind: 'stun', element: 'frost', stackable: false, maxStacks: 1 },
    shock: { name: '感電', icon: '⚡', kind: 'dot', element: 'lightning', stackable: true, maxStacks: 3 },
    poison: { name: '中毒', icon: '☠️', kind: 'dot', element: 'poison', stackable: true, maxStacks: 8 },
    bleed: { name: '流血', icon: '🩸', kind: 'dot', element: 'physical', stackable: true, maxStacks: 5 },
    stun: { name: '暈眩', icon: '💫', kind: 'stun', element: 'physical', stackable: false, maxStacks: 1 },
    slow: { name: '緩速', icon: '🐌', kind: 'slow', element: 'arcane', stackable: false, maxStacks: 1 },
    root: { name: '定身', icon: '🕸️', kind: 'root', element: 'nature', stackable: false, maxStacks: 1 },
    fear: { name: '恐懼', icon: '😱', kind: 'fear', element: 'shadow', stackable: false, maxStacks: 1 },
    silence: { name: '沉默', icon: '🤐', kind: 'silence', element: 'shadow', stackable: false, maxStacks: 1 },
    weaken: { name: '衰弱', icon: '📉', kind: 'debuff', element: 'shadow', stackable: false, maxStacks: 1 },
    armorBreak: { name: '破甲', icon: '🛡️', kind: 'debuff', element: 'physical', stackable: true, maxStacks: 3 },
    regen: { name: '再生', icon: '💚', kind: 'hot', element: 'nature', stackable: false, maxStacks: 1 },
    shield: { name: '護盾', icon: '🔰', kind: 'shield', element: 'arcane', stackable: false, maxStacks: 1 },
    haste: { name: '加速', icon: '💨', kind: 'buff', element: 'wind', stackable: false, maxStacks: 1 },
    enrage: { name: '狂怒', icon: '😡', kind: 'buff', element: 'physical', stackable: false, maxStacks: 1 },
    curse: { name: '詛咒', icon: '👁️', kind: 'debuff', element: 'shadow', stackable: false, maxStacks: 1 },
    mark: { name: '獵殺標記', icon: '🎯', kind: 'debuff', element: 'physical', stackable: false, maxStacks: 1 },
    drown: { name: '溺水', icon: '🌊', kind: 'dot', element: 'water', stackable: true, maxStacks: 3 }
  };
  RPG.ENEMY_STATUS_DEFS = deepClone(STATUS_DEFS);
  RPG.statusDef = function (status) {
    return STATUS_DEFS[status] ? deepClone(STATUS_DEFS[status]) : null;
  };

  /* ---------------- 家族 metadata ---------------- */

  var FAMILIES = {
    beast: { id: 'beast', name: '野獸', icon: '🐺', color: '#b08968',
      desc: '憑本能狩獵的野性生物，速度快、常成群出沒。',
      traits: ['pack', 'fast'], defaultAi: 'aggressive',
      baseResist: {}, baseWeak: ['fire'] },
    undead: { id: 'undead', name: '不死', icon: '💀', color: '#9aa5b1',
      desc: '被死靈之力驅動的亡者，不知疲倦也不知恐懼。',
      traits: ['fearless', 'poisonImmune'], defaultAi: 'aggressive',
      baseResist: { poison: 0.9, shadow: 0.4, frost: 0.3 }, baseWeak: ['holy', 'fire'] },
    demon: { id: 'demon', name: '惡魔', icon: '😈', color: '#c0392b',
      desc: '來自深淵的邪惡存在，擅長詛咒與火焰。',
      traits: ['cunning', 'fireResist'], defaultAi: 'caster',
      baseResist: { fire: 0.5, shadow: 0.4 }, baseWeak: ['holy'] },
    elemental: { id: 'elemental', name: '元素', icon: '🔥', color: '#e67e22',
      desc: '純粹元素凝聚成的靈體，對同源元素高度免疫。',
      traits: ['elementalBody'], defaultAi: 'aggressive',
      baseResist: { physical: 0.3 }, baseWeak: [] },
    humanoid: { id: 'humanoid', name: '人型', icon: '🧑', color: '#7f8c8d',
      desc: '有組織、有裝備的人型敵人，會互相支援。',
      traits: ['organized', 'usesGear'], defaultAi: 'patrol',
      baseResist: {}, baseWeak: [] },
    dragon: { id: 'dragon', name: '龍族', icon: '🐉', color: '#8e44ad',
      desc: '古老而強大的龍族血脈，吐息足以焚毀村莊。',
      traits: ['flying', 'breath'], defaultAi: 'boss',
      baseResist: { fire: 0.4, physical: 0.2 }, baseWeak: ['frost'] },
    construct: { id: 'construct', name: '構裝', icon: '🤖', color: '#5d6d7e',
      desc: '由魔法或機關驅動的人造守衛，堅硬但遲緩。',
      traits: ['poisonImmune', 'fearless', 'armored'], defaultAi: 'patrol',
      baseResist: { poison: 0.9, physical: 0.35 }, baseWeak: ['lightning'] },
    plant: { id: 'plant', name: '植物', icon: '🌿', color: '#27ae60',
      desc: '扎根大地等待獵物的植物魔物，擅長毒素與定身。',
      traits: ['rooted', 'regen'], defaultAi: 'passive',
      baseResist: { water: 0.4, nature: 0.5 }, baseWeak: ['fire'] },
    insect: { id: 'insect', name: '蟲族', icon: '🪲', color: '#a3b18a',
      desc: '數量龐大的蟲群個體，單體弱小但蜂擁而上。',
      traits: ['swarm', 'fast'], defaultAi: 'aggressive',
      baseResist: { poison: 0.3 }, baseWeak: ['fire', 'frost'] },
    aquatic: { id: 'aquatic', name: '水棲', icon: '🐙', color: '#2471a3',
      desc: '棲息於水域的生物，在水中迅捷、離水遲緩。',
      traits: ['swimmer'], defaultAi: 'aggressive',
      baseResist: { water: 0.6, frost: 0.3 }, baseWeak: ['lightning'] }
  };
  RPG.ENEMY_FAMILIES = deepClone(FAMILIES);
  RPG.enemyFamily = function (familyId) {
    return FAMILIES[familyId] ? deepClone(FAMILIES[familyId]) : null;
  };
  RPG.enemyFamilyIds = function () { return keys(FAMILIES); };

  var AI_PROFILES = {
    passive: { name: '被動', desc: '不主動攻擊，受擊後才反擊，血量低時逃跑。',
      aggroMult: 0, fleeBelow: 0.25, callHelp: false, keepDistance: 0 },
    patrol: { name: '巡邏', desc: '沿巡邏路線移動，發現入侵者後追擊。',
      aggroMult: 1, fleeBelow: 0.12, callHelp: true, keepDistance: 0 },
    aggressive: { name: '主動', desc: '一見目標便衝上前近身纏鬥。',
      aggroMult: 1.25, fleeBelow: 0.08, callHelp: true, keepDistance: 0 },
    ranged: { name: '遠程', desc: '保持距離射擊，被近身時後撤拉開。',
      aggroMult: 1.1, fleeBelow: 0.15, callHelp: true, keepDistance: 220 },
    caster: { name: '施法', desc: '吟唱法術轟擊，優先使用範圍與控制技能。',
      aggroMult: 1.1, fleeBelow: 0.15, callHelp: true, keepDistance: 200 },
    support: { name: '支援', desc: '躲在同伴後方治療與增益，極少直接攻擊。',
      aggroMult: 0.8, fleeBelow: 0.3, callHelp: true, keepDistance: 240 },
    boss: { name: '首領', desc: '擁有階段機制與大範圍技能，不會逃跑。',
      aggroMult: 1.5, fleeBelow: 0, callHelp: true, keepDistance: 0 }
  };
  RPG.ENEMY_AI_PROFILES = deepClone(AI_PROFILES);
  RPG.aiProfile = function (ai) {
    return AI_PROFILES[ai] ? deepClone(AI_PROFILES[ai]) : deepClone(AI_PROFILES.aggressive);
  };

  /* ---------------- 敵人技能 ----------------
     builder 把緊湊寫法展開成完整契約形狀：
     effects 用 [status, chance, duration, potency] 四元組，
     telegraph 用 [shape, duration]，省略時依 type 給預設。 */

  function ability(id, name, icon, type, power, range, radius, cooldown,
      castTime, element, effects, telegraph, desc) {
    var shape = telegraph ? telegraph[0] : null;
    if (!shape) {
      shape = type === 'aoe' || type === 'breath' ? 'cone'
        : type === 'charge' ? 'line' : 'circle';
      if (type === 'aoe') shape = 'circle';
    }
    return {
      id: id, name: name, icon: icon, type: type,
      power: power, range: range, radius: radius,
      cooldown: cooldown, castTime: castTime,
      element: element || 'physical',
      effects: arr(effects).map(function (e) {
        return { status: e[0], chance: e[1], duration: e[2], potency: e[3] };
      }),
      telegraph: {
        shape: shape,
        duration: telegraph && isNum(telegraph[1]) ? telegraph[1]
          : Math.max(0.35, castTime || 0.35)
      },
      desc: desc || ''
    };
  }

  var ABILITY_LIST = [
    ability('bite', '撕咬', '🦷', 'melee', 1.0, 42, 0, 1.6, 0, 'physical',
      [['bleed', 0.15, 4, 3]], null, '張口撕咬目標，偶爾造成流血。'),
    ability('claw_swipe', '利爪橫掃', '🐾', 'melee', 1.1, 48, 36, 3.5, 0.2, 'physical',
      [['bleed', 0.25, 4, 4]], ['cone', 0.4], '揮爪橫掃前方扇形範圍。'),
    ability('pounce', '撲擊', '🐆', 'charge', 1.3, 220, 40, 7, 0.3, 'physical',
      [['stun', 0.2, 1, 0]], ['line', 0.5], '蓄勢後飛撲目標，落地造成衝擊。'),
    ability('tail_sweep', '尾擊橫掃', '🦎', 'aoe', 0.9, 0, 90, 6, 0.4, 'physical',
      [['slow', 0.4, 2, 0.3]], ['circle', 0.5], '甩尾掃擊周圍所有敵人。'),
    ability('venom_spit', '毒液噴吐', '🐍', 'ranged', 0.85, 260, 30, 4, 0.4, 'poison',
      [['poison', 0.8, 6, 5]], null, '噴吐毒液，持續侵蝕目標。'),
    ability('web_shot', '蛛網束縛', '🕸️', 'ranged', 0.3, 240, 34, 8, 0.3, 'nature',
      [['root', 0.85, 2.5, 0]], null, '射出蛛網將目標定在原地。'),
    ability('spine_volley', '棘刺齊射', '🦔', 'ranged', 0.7, 280, 70, 6, 0.5, 'physical',
      [['bleed', 0.3, 3, 3]], ['circle', 0.6], '朝目標區域射出一蓬棘刺。'),
    ability('bone_throw', '擲骨', '🦴', 'ranged', 0.9, 250, 0, 2.8, 0.2, 'physical',
      [], null, '拆下自己的骨頭擲向目標。'),
    ability('grave_chill', '墓穴寒意', '🥶', 'aoe', 0.8, 0, 130, 10, 0.8, 'frost',
      [['chill', 0.9, 4, 0.35]], ['circle', 0.9], '釋放墓穴寒氣，減緩周圍敵人。'),
    ability('soul_drain', '靈魂汲取', '👻', 'ranged', 1.0, 230, 0, 9, 1.0, 'shadow',
      [['weaken', 0.7, 5, 0.2]], null, '汲取目標靈魂並回復自身。'),
    ability('raise_dead', '喚起亡者', '⚰️', 'summon', 0, 0, 120, 18, 1.6, 'shadow',
      [], ['circle', 1.2], '從地底喚起骷髏僕從助戰。'),
    ability('curse_of_weakness', '衰弱詛咒', '👁️', 'debuff', 0.2, 260, 80, 12, 0.8, 'shadow',
      [['curse', 1, 8, 0.25], ['weaken', 1, 8, 0.2]], ['circle', 0.8],
      '詛咒一片區域內的敵人，使其攻擊力下降。'),
    ability('hellfire', '地獄烈焰', '🔥', 'aoe', 1.5, 280, 110, 11, 1.2, 'fire',
      [['burn', 0.7, 4, 7]], ['circle', 1.1], '在目標腳下召喚地獄火柱。'),
    ability('fire_breath', '火焰吐息', '🐲', 'breath', 1.6, 300, 120, 12, 1.0, 'fire',
      [['burn', 0.8, 5, 8]], ['cone', 1.0], '噴吐錐形火焰焚燒前方。'),
    ability('frost_breath', '冰霜吐息', '❄️', 'breath', 1.4, 300, 120, 12, 1.0, 'frost',
      [['chill', 0.9, 5, 0.4], ['freeze', 0.15, 1.5, 0]], ['cone', 1.0],
      '噴吐極寒吐息，凍結前方敵人。'),
    ability('lightning_breath', '閃電吐息', '⚡', 'breath', 1.5, 320, 90, 12, 0.9, 'lightning',
      [['shock', 0.8, 4, 6]], ['line', 0.9], '噴吐直線閃電貫穿目標。'),
    ability('acid_breath', '酸液吐息', '🧪', 'breath', 1.3, 280, 110, 11, 1.0, 'poison',
      [['poison', 0.9, 7, 6], ['armorBreak', 0.6, 6, 0.15]], ['cone', 1.0],
      '噴吐腐蝕酸液，溶解護甲。'),
    ability('wing_buffet', '翼擊風壓', '🪽', 'aoe', 0.8, 0, 150, 9, 0.6, 'wind',
      [['slow', 0.6, 3, 0.3]], ['circle', 0.7], '拍翼掀起風壓擊退周圍敵人。'),
    ability('meteor_call', '隕石召喚', '☄️', 'aoe', 2.0, 340, 130, 16, 1.8, 'fire',
      [['burn', 0.8, 5, 9], ['stun', 0.3, 1, 0]], ['circle', 1.8],
      '召喚隕石墜落，預警圈內無人能倖免。'),
    ability('frost_nova', '冰霜新星', '💠', 'aoe', 1.1, 0, 140, 10, 0.7, 'frost',
      [['freeze', 0.35, 1.8, 0], ['chill', 1, 4, 0.4]], ['circle', 0.8],
      '以自身為中心爆發冰霜衝擊。'),
    ability('chain_lightning', '連鎖閃電', '🌩️', 'ranged', 1.1, 290, 110, 8, 0.8, 'lightning',
      [['shock', 0.7, 4, 5]], null, '閃電在鄰近目標間跳躍傳導。'),
    ability('arcane_missiles', '奧術飛彈', '🔮', 'ranged', 0.55, 300, 0, 5, 0.6, 'arcane',
      [], null, '連續射出三枚追蹤奧術飛彈。'),
    ability('shadow_bolt', '暗影箭', '🌑', 'ranged', 1.05, 280, 0, 3.2, 0.7, 'shadow',
      [['curse', 0.3, 5, 0.15]], null, '凝聚暗影能量射向目標。'),
    ability('holy_smite', '神聖懲擊', '✨', 'ranged', 1.1, 270, 60, 6, 0.8, 'holy',
      [['silence', 0.3, 2, 0]], ['circle', 0.8], '召喚聖光懲擊目標區域。'),
    ability('heal_ally', '治療盟友', '💚', 'heal', 1.6, 280, 0, 6, 1.0, 'nature',
      [['regen', 0.6, 5, 6]], null, '治療血量最低的盟友。'),
    ability('mass_heal', '群體治療', '🌟', 'heal', 1.0, 0, 170, 14, 1.4, 'holy',
      [['regen', 0.8, 6, 5]], ['circle', 1.2], '治療周圍所有盟友。'),
    ability('battle_shout', '戰吼', '📣', 'buff', 0, 0, 180, 16, 0.4, 'physical',
      [['haste', 1, 8, 0.25], ['enrage', 1, 8, 0.2]], ['circle', 0.5],
      '發出戰吼激勵周圍盟友。'),
    ability('stone_skin', '石膚術', '🪨', 'buff', 0, 0, 0, 18, 0.6, 'earth',
      [['shield', 1, 10, 40]], null, '皮膚硬化成石，獲得護盾。'),
    ability('enrage_self', '狂怒', '😡', 'buff', 0, 0, 0, 20, 0.3, 'physical',
      [['enrage', 1, 10, 0.4], ['haste', 1, 10, 0.3]], null,
      '血量低下時陷入狂怒，攻速與攻擊大增。'),
    ability('charge_strike', '衝鋒重擊', '🐗', 'charge', 1.45, 300, 46, 9, 0.5, 'physical',
      [['stun', 0.45, 1.4, 0]], ['line', 0.7], '直線衝鋒撞擊目標。'),
    ability('ground_slam', '大地重擊', '💥', 'aoe', 1.35, 0, 120, 10, 0.9, 'earth',
      [['stun', 0.4, 1.2, 0]], ['circle', 1.0], '重擊地面，震暈周圍敵人。'),
    ability('trap_snare', '陷阱佈置', '🪤', 'trap', 0.7, 160, 55, 12, 0.8, 'physical',
      [['root', 0.9, 3, 0], ['bleed', 0.6, 4, 4]], ['circle', 0.8],
      '在地面佈置捕獸陷阱。'),
    ability('poison_cloud', '毒霧', '🌫️', 'aoe', 0.6, 240, 130, 13, 1.0, 'poison',
      [['poison', 0.95, 8, 6]], ['circle', 1.1], '釋放持續存在的毒霧區域。'),
    ability('spore_burst', '孢子爆發', '🍄', 'aoe', 0.75, 0, 120, 9, 0.7, 'nature',
      [['poison', 0.7, 6, 5], ['slow', 0.5, 4, 0.3]], ['circle', 0.8],
      '爆發孢子雲，毒害並減速周圍敵人。'),
    ability('root_grab', '根鬚纏繞', '🌱', 'ranged', 0.6, 240, 50, 8, 0.6, 'nature',
      [['root', 0.85, 3, 0]], ['circle', 0.7], '根鬚破土而出纏住目標。'),
    ability('tentacle_lash', '觸手鞭擊', '🐙', 'melee', 1.15, 95, 40, 4, 0.3, 'water',
      [['slow', 0.4, 3, 0.3]], ['cone', 0.45], '揮舞觸手鞭擊中距離目標。'),
    ability('tidal_wave', '潮汐巨浪', '🌊', 'aoe', 1.25, 300, 140, 12, 1.1, 'water',
      [['drown', 0.6, 5, 6], ['slow', 0.7, 4, 0.35]], ['cone', 1.1],
      '掀起巨浪沖刷前方區域。'),
    ability('ink_cloud', '墨汁煙幕', '🦑', 'debuff', 0.25, 0, 150, 14, 0.5, 'water',
      [['slow', 0.8, 5, 0.3], ['weaken', 0.8, 5, 0.2]], ['circle', 0.6],
      '噴出墨汁遮蔽視線並削弱敵人。'),
    ability('arrow_shot', '箭矢射擊', '🏹', 'ranged', 0.95, 320, 0, 2.2, 0.4, 'physical',
      [], null, '拉弓射出一箭。'),
    ability('piercing_arrow', '穿透箭', '🎯', 'ranged', 1.2, 340, 34, 7, 0.7, 'physical',
      [['mark', 0.7, 6, 0.15]], ['line', 0.8], '射出貫穿直線上所有目標的箭。'),
    ability('shield_bash', '盾擊', '🛡️', 'melee', 0.8, 46, 0, 7, 0.25, 'physical',
      [['stun', 0.55, 1.5, 0]], null, '以盾牌猛擊目標造成暈眩。'),
    ability('whirlwind', '旋風斬', '🌀', 'aoe', 1.0, 0, 100, 11, 0.5, 'physical',
      [['bleed', 0.4, 4, 5]], ['circle', 0.6], '旋轉武器斬擊周圍所有敵人。'),
    ability('summon_wolves', '召喚狼群', '🐺', 'summon', 0, 0, 140, 22, 1.2, 'nature',
      [], ['circle', 1.0], '嚎叫召喚野狼助戰。'),
    ability('summon_imps', '召喚小鬼', '👹', 'summon', 0, 0, 140, 20, 1.4, 'fire',
      [], ['circle', 1.1], '撕開裂隙召喚小惡魔。'),
    ability('teleport_strike', '瞬移突襲', '🌀', 'charge', 1.35, 320, 44, 10, 0.4, 'arcane',
      [['silence', 0.4, 2, 0]], ['line', 0.5], '瞬移到目標身後突襲。'),
    ability('life_steal_bite', '吸血撕咬', '🧛', 'melee', 1.1, 46, 0, 6, 0.2, 'shadow',
      [['bleed', 0.5, 5, 5]], null, '撕咬並吸取目標生命回復自身。'),
    ability('fear_scream', '恐懼尖嘯', '😱', 'aoe', 0.4, 0, 160, 15, 0.8, 'shadow',
      [['fear', 0.75, 2.5, 0]], ['circle', 0.9], '發出尖嘯使周圍敵人恐懼逃竄。'),
    ability('sunder_armor', '破甲擊', '⛏️', 'melee', 0.95, 48, 0, 8, 0.3, 'physical',
      [['armorBreak', 0.9, 8, 0.2]], null, '重擊護甲使其防禦下降，可疊加。'),
    ability('flame_jet', '火焰噴射', '🔥', 'breath', 1.15, 220, 80, 9, 0.7, 'fire',
      [['burn', 0.75, 4, 6]], ['cone', 0.8], '構裝體的火焰噴射器掃射前方。'),
    ability('overcharge', '過載放電', '🔋', 'aoe', 1.2, 0, 130, 13, 0.9, 'lightning',
      [['shock', 0.85, 4, 7], ['stun', 0.25, 1, 0]], ['circle', 1.0],
      '核心過載，向周圍釋放電弧。')
  ];

  RPG.ENEMY_ABILITIES = {};
  ABILITY_LIST.forEach(function (a) { RPG.ENEMY_ABILITIES[a.id] = a; });
  RPG.enemyAbility = function (abilityId) {
    var a = RPG.ENEMY_ABILITIES[abilityId];
    return a ? deepClone(a) : null;
  };
  RPG.enemyAbilityIds = function () { return keys(RPG.ENEMY_ABILITIES); };
  RPG.abilitiesOfType = function (type) {
    return ABILITY_LIST.filter(function (a) { return a.type === type; })
      .map(function (a) { return deepClone(a); });
  };
  RPG.abilitiesOfElement = function (element) {
    return ABILITY_LIST.filter(function (a) { return a.element === element; })
      .map(function (a) { return deepClone(a); });
  };

  /* ---------------- 敵人模板 builder ----------------
     家族預設（抗性／弱點／顏色／AI）與 AI 預設（攻擊距離／
     冷卻／仇恨範圍）先鋪底，個體 extra 再覆寫，藉此讓資料表
     緊湊但每隻敵人仍是具體、完整的模板。 */

  function loot(itemId, chance, min, max) {
    return { itemId: itemId, chance: chance, qty: [min, max == null ? min : max] };
  }

  var AI_COMBAT_DEFAULTS = {
    passive: { attackRange: 44, attackCooldown: 1.8, aggroRange: 90, leashRange: 320 },
    patrol: { attackRange: 48, attackCooldown: 1.7, aggroRange: 240, leashRange: 520 },
    aggressive: { attackRange: 46, attackCooldown: 1.5, aggroRange: 300, leashRange: 560 },
    ranged: { attackRange: 280, attackCooldown: 2.2, aggroRange: 340, leashRange: 560 },
    caster: { attackRange: 260, attackCooldown: 2.6, aggroRange: 330, leashRange: 540 },
    support: { attackRange: 240, attackCooldown: 2.8, aggroRange: 300, leashRange: 520 },
    boss: { attackRange: 64, attackCooldown: 2.0, aggroRange: 460, leashRange: 900 }
  };

  function enemy(id, name, icon, family, desc, levels, stats, ai, abilities, extra) {
    extra = obj(extra);
    var fam = FAMILIES[family] || FAMILIES.beast;
    var combat = AI_COMBAT_DEFAULTS[ai] || AI_COMBAT_DEFAULTS.aggressive;
    var resistances = deepClone(fam.baseResist);
    var extraResist = obj(extra.resistances);
    keys(extraResist).forEach(function (k) { resistances[k] = extraResist[k]; });
    var weaknesses = (extra.weaknesses || fam.baseWeak).slice();
    // 弱點同時反映在抗性表為負值，結算時只需查一張表。
    weaknesses.forEach(function (el) {
      if (!has(resistances, el)) resistances[el] = -0.35;
    });
    var levelMin = levels[0], levelMax = levels[1];
    var size = extra.size || 1;
    var template = {
      id: id, name: name, icon: icon, family: family, desc: desc,
      levelMin: levelMin, levelMax: levelMax,
      hpBase: stats[0], hpGrowth: stats[1],
      atkBase: stats[2], atkGrowth: stats[3],
      matkBase: isNum(extra.matkBase) ? extra.matkBase
        : Math.round(stats[2] * (ai === 'caster' || ai === 'support' ? 1.25 : 0.55)),
      matkGrowth: isNum(extra.matkGrowth) ? extra.matkGrowth
        : round2(stats[3] * (ai === 'caster' || ai === 'support' ? 1.25 : 0.55)),
      defBase: stats[4], mdefBase: stats[5], speed: stats[6],
      attackRange: isNum(extra.attackRange) ? extra.attackRange : combat.attackRange,
      attackCooldown: isNum(extra.attackCooldown) ? extra.attackCooldown : combat.attackCooldown,
      xpBase: isNum(extra.xpBase) ? extra.xpBase
        : Math.round(14 + levelMin * 6 + stats[0] * 0.12),
      gold: extra.gold ? extra.gold.slice()
        : [Math.max(1, Math.round(levelMin * 1.5)), Math.round(6 + levelMax * 3.2)],
      ai: ai,
      aggroRange: isNum(extra.aggroRange) ? extra.aggroRange : combat.aggroRange,
      leashRange: isNum(extra.leashRange) ? extra.leashRange : combat.leashRange,
      abilities: (abilities || []).slice(),
      resistances: resistances,
      weaknesses: weaknesses,
      lootTable: deepClone(arr(extra.lootTable)),
      lootLevel: isNum(extra.lootLevel) ? extra.lootLevel : levelMin,
      eliteChance: isNum(extra.eliteChance) ? extra.eliteChance
        : (ai === 'boss' ? 0 : 0.04),
      packSize: extra.packSize ? extra.packSize.slice() : [1, 1],
      color: extra.color || fam.color,
      size: size,
      isBoss: !!extra.isBoss,
      flying: !!extra.flying,
      role: extra.role || inferRole(ai, size, stats)
    };
    return template;
  }

  // 依 AI 與體型推斷戰鬥定位，供遭遇編成配比使用。
  function inferRole(ai, size, stats) {
    if (ai === 'boss') return 'boss';
    if (ai === 'support') return 'support';
    if (ai === 'caster') return 'caster';
    if (ai === 'ranged') return 'ranged';
    if (size >= 3 || stats[4] >= 14) return 'tank';
    if (stats[6] >= 130) return 'skirmisher';
    return 'melee';
  }

  var ENEMY_LIST = [
    /* ---- 野獸 beast ---- */
    enemy('forest_wolf', '森林野狼', '🐺', 'beast', '成群在林間狩獵的野狼，嚎叫會引來同伴。',
      [1, 12], [46, 9, 8, 1.6, 2, 1, 132], 'aggressive', ['bite', 'pounce'],
      { packSize: [2, 4], lootTable: [loot('wolf_pelt', 0.55, 1, 2), loot('raw_meat', 0.7, 1, 3), loot('wolf_fang', 0.18, 1)],
        color: '#8d6e63' }),
    enemy('wild_boar', '狂野山豬', '🐗', 'beast', '脾氣暴躁的山豬，被激怒後會直線衝撞。',
      [2, 14], [72, 12, 10, 1.8, 4, 1, 118], 'patrol', ['charge_strike', 'bite'],
      { lootTable: [loot('boar_tusk', 0.4, 1, 2), loot('raw_meat', 0.85, 2, 4)], color: '#6d4c41' }),
    enemy('cave_bear', '洞窟巨熊', '🐻', 'beast', '棲息於洞窟的巨熊，掌擊足以拍碎盾牌。',
      [8, 24], [190, 26, 18, 3.0, 7, 3, 96], 'aggressive', ['claw_swipe', 'ground_slam', 'enrage_self'],
      { size: 2, lootTable: [loot('bear_pelt', 0.6, 1), loot('bear_claw', 0.35, 1, 2), loot('raw_meat', 0.9, 3, 6)],
        color: '#5d4037', xpBase: 120 }),
    enemy('venom_snake', '毒牙蛇', '🐍', 'beast', '潛伏草叢的毒蛇，咬傷會持續中毒。',
      [3, 16], [38, 7, 9, 1.7, 1, 2, 104], 'passive', ['venom_spit', 'bite'],
      { resistances: { poison: 0.7 }, lootTable: [loot('snake_venom', 0.45, 1, 2), loot('snake_skin', 0.5, 1)],
        color: '#558b2f' }),
    enemy('shadow_panther', '暗影黑豹', '🐆', 'beast', '在夜色中無聲移動的掠食者，擅長突襲。',
      [12, 30], [120, 19, 22, 3.4, 5, 6, 152], 'aggressive', ['pounce', 'claw_swipe', 'teleport_strike'],
      { resistances: { shadow: 0.4 }, weaknesses: ['holy', 'fire'],
        lootTable: [loot('panther_pelt', 0.55, 1), loot('shadow_essence', 0.22, 1)], color: '#37474f' }),
    enemy('dire_wolf', '恐狼', '🐺', 'beast', '體型如馬的遠古巨狼，狼群的領袖。',
      [16, 34], [210, 30, 26, 4.0, 8, 5, 138], 'aggressive', ['bite', 'summon_wolves', 'pounce'],
      { size: 2, packSize: [1, 2], eliteChance: 0.1,
        lootTable: [loot('dire_wolf_pelt', 0.6, 1), loot('wolf_fang', 0.7, 2, 4)], color: '#4e342e' }),
    enemy('rabbit', '草原野兔', '🐰', 'beast', '溫馴的小動物，見人就逃，幾乎不反擊。',
      [1, 5], [16, 3, 2, 0.4, 0, 0, 145], 'passive', ['bite'],
      { lootTable: [loot('raw_meat', 0.8, 1, 2), loot('rabbit_foot', 0.06, 1)], color: '#bcaaa4', xpBase: 6 }),

    /* ---- 不死 undead ---- */
    enemy('skeleton', '骷髏兵', '💀', 'undead', '被死靈魔法喚起的骷髏，揮舞著鏽劍。',
      [2, 18], [52, 10, 9, 1.8, 3, 1, 88], 'patrol', ['bone_throw', 'claw_swipe'],
      { packSize: [2, 5], lootTable: [loot('bone', 0.8, 1, 3), loot('rusty_sword', 0.08, 1)], color: '#cfd8dc' }),
    enemy('zombie', '殭屍', '🧟', 'undead', '行動遲緩但不知疼痛的活屍。',
      [3, 20], [95, 16, 11, 2.0, 2, 1, 62], 'aggressive', ['bite', 'claw_swipe'],
      { packSize: [1, 4], lootTable: [loot('rotten_flesh', 0.75, 1, 3), loot('torn_cloth', 0.4, 1, 2)],
        color: '#7cb342' }),
    enemy('ghost', '怨靈', '👻', 'undead', '徘徊不去的怨念聚合體，物理攻擊難以傷及。',
      [9, 28], [80, 15, 14, 2.8, 1, 10, 112], 'caster', ['soul_drain', 'fear_scream', 'shadow_bolt'],
      { resistances: { physical: 0.65, shadow: 0.5 }, flying: true,
        lootTable: [loot('ectoplasm', 0.55, 1, 2), loot('soul_shard', 0.15, 1)], color: '#b0bec5' }),
    enemy('skeleton_archer', '骷髏弓手', '🏹', 'undead', '生前是弓箭手的骷髏，箭無虛發。',
      [6, 24], [58, 11, 13, 2.4, 2, 2, 92], 'ranged', ['arrow_shot', 'piercing_arrow'],
      { packSize: [1, 3], lootTable: [loot('bone', 0.7, 1, 2), loot('arrow_bundle', 0.5, 1, 2)],
        color: '#eceff1' }),
    enemy('necromancer', '死靈法師', '🧙', 'undead', '操弄亡者的禁忌術士，身邊總有僕從。',
      [14, 36], [130, 22, 16, 3.2, 5, 14, 94], 'caster',
      ['raise_dead', 'shadow_bolt', 'curse_of_weakness', 'soul_drain'],
      { eliteChance: 0.08, lootTable: [loot('necro_tome', 0.12, 1), loot('soul_shard', 0.45, 1, 3),
        loot('mana_potion', 0.35, 1)], color: '#4527a0', xpBase: 220 }),
    enemy('vampire', '吸血鬼', '🧛', 'undead', '優雅而致命的夜之貴族，以鮮血為食。',
      [20, 56], [240, 36, 30, 4.6, 9, 16, 128], 'caster',
      ['life_steal_bite', 'teleport_strike', 'fear_scream', 'shadow_bolt'],
      { eliteChance: 0.12, resistances: { shadow: 0.6 }, weaknesses: ['holy', 'fire'],
        lootTable: [loot('vampire_fang', 0.5, 1, 2), loot('blood_vial', 0.6, 1, 2),
          loot('noble_cloak', 0.05, 1)], color: '#6a1b4d', xpBase: 420 }),
    enemy('death_knight', '死亡騎士', '♞', 'undead', '墮落的騎士亡靈，劍上纏繞著寒霜與詛咒。',
      [24, 60], [340, 48, 36, 5.4, 16, 14, 98], 'aggressive',
      ['sunder_armor', 'grave_chill', 'whirlwind', 'curse_of_weakness'],
      { size: 2, eliteChance: 0.1, lootTable: [loot('death_knight_blade', 0.04, 1),
        loot('dark_steel', 0.4, 1, 3), loot('soul_shard', 0.6, 2, 4)], color: '#263238', xpBase: 650 }),

    /* ---- 惡魔 demon ---- */
    enemy('imp', '小惡魔', '👹', 'demon', '狡猾的小鬼，喜歡從遠處丟火球騷擾。',
      [4, 20], [44, 9, 10, 2.0, 1, 5, 124], 'ranged', ['shadow_bolt', 'hellfire'],
      { packSize: [2, 4], flying: true, lootTable: [loot('imp_horn', 0.45, 1, 2),
        loot('ember_shard', 0.35, 1, 2)], color: '#d84315' }),
    enemy('hell_hound', '地獄犬', '🐕', 'demon', '口吐烈焰的魔犬，追蹤獵物不死不休。',
      [10, 30], [130, 21, 20, 3.4, 5, 7, 140], 'aggressive', ['bite', 'flame_jet', 'pounce'],
      { packSize: [1, 3], lootTable: [loot('hell_hound_fang', 0.5, 1, 2),
        loot('ember_shard', 0.5, 1, 3)], color: '#bf360c' }),
    enemy('succubus', '魅魔', '💋', 'demon', '以魅惑與詛咒玩弄獵物的惡魔。',
      [16, 50], [160, 26, 22, 4.0, 6, 15, 118], 'caster',
      ['curse_of_weakness', 'soul_drain', 'teleport_strike', 'fear_scream'],
      { flying: true, eliteChance: 0.08,
        lootTable: [loot('demon_heart', 0.25, 1), loot('silk_thread', 0.5, 1, 3)], color: '#ad1457' }),
    enemy('brute_demon', '蠻力惡魔', '👺', 'demon', '肌肉虬結的深淵蠻兵，一拳能碎岩。',
      [18, 54], [320, 46, 32, 5.0, 11, 8, 92], 'aggressive',
      ['ground_slam', 'charge_strike', 'enrage_self'],
      { size: 2, lootTable: [loot('demon_horn', 0.55, 1, 2), loot('demon_heart', 0.3, 1)],
        color: '#8e24aa', xpBase: 480 }),
    enemy('warlock_cultist', '邪教術士', '🔮', 'demon', '崇拜惡魔的人類術士，會召喚小鬼助戰。',
      [12, 32], [110, 19, 17, 3.4, 4, 13, 96], 'caster',
      ['summon_imps', 'shadow_bolt', 'hellfire'],
      { packSize: [1, 2], lootTable: [loot('cultist_robe', 0.15, 1),
        loot('ember_shard', 0.45, 1, 3), loot('mana_potion', 0.3, 1)], color: '#4a148c' }),

    /* ---- 元素 elemental ---- */
    enemy('fire_elemental', '火焰元素', '🔥', 'elemental', '燃燒的活火焰，靠近就會被灼傷。',
      [8, 28], [105, 19, 19, 3.4, 3, 9, 106], 'aggressive', ['hellfire', 'flame_jet'],
      { resistances: { fire: 0.9 }, weaknesses: ['water', 'frost'],
        lootTable: [loot('fire_essence', 0.6, 1, 2), loot('ember_shard', 0.7, 2, 4)], color: '#ff7043' }),
    enemy('frost_elemental', '冰霜元素', '❄️', 'elemental', '極寒凝聚的靈體，所到之處結霜。',
      [8, 28], [115, 20, 18, 3.2, 5, 10, 94], 'caster', ['frost_nova', 'grave_chill', 'arcane_missiles'],
      { resistances: { frost: 0.9 }, weaknesses: ['fire'],
        lootTable: [loot('frost_essence', 0.6, 1, 2), loot('ice_shard', 0.7, 2, 4)], color: '#4fc3f7' }),
    enemy('storm_elemental', '風暴元素', '🌪️', 'elemental', '雷電交加的旋風靈體，移動極快。',
      [14, 36], [140, 24, 24, 4.2, 4, 11, 148], 'caster',
      ['chain_lightning', 'overcharge', 'teleport_strike'],
      { resistances: { lightning: 0.9, wind: 0.6 }, weaknesses: ['earth'], flying: true,
        lootTable: [loot('storm_essence', 0.6, 1, 2), loot('charged_core', 0.3, 1)], color: '#9575cd' }),
    enemy('earth_elemental', '大地元素', '🪨', 'elemental', '岩石與泥土組成的巨像，堅不可摧。',
      [12, 34], [300, 44, 24, 4.0, 16, 8, 66], 'aggressive',
      ['ground_slam', 'stone_skin', 'charge_strike'],
      { size: 2, resistances: { earth: 0.8, physical: 0.45 }, weaknesses: ['water', 'wind'],
        lootTable: [loot('earth_essence', 0.6, 1, 2), loot('iron_ore', 0.65, 2, 5),
          loot('gem_rough', 0.18, 1)], color: '#795548', xpBase: 380 }),
    enemy('arcane_wisp', '奧術精靈', '✨', 'elemental', '漂浮的奧術能量團，喜怒無常。',
      [6, 24], [55, 11, 15, 2.8, 1, 12, 126], 'caster', ['arcane_missiles', 'teleport_strike'],
      { resistances: { arcane: 0.8, physical: 0.5 }, weaknesses: ['shadow'], flying: true,
        packSize: [1, 3], lootTable: [loot('arcane_dust', 0.65, 1, 3), loot('mana_crystal', 0.2, 1)],
        color: '#ba68c8' }),

    /* ---- 人型 humanoid ---- */
    enemy('bandit', '山賊', '🗡️', 'humanoid', '埋伏商道的亡命之徒，見錢眼開。',
      [2, 16], [58, 11, 10, 1.9, 3, 2, 108], 'patrol', ['claw_swipe', 'trap_snare'],
      { packSize: [2, 4], lootTable: [loot('stolen_goods', 0.35, 1, 2),
        loot('health_potion', 0.25, 1)], color: '#6d4c41' }),
    enemy('bandit_archer', '山賊弓手', '🏹', 'humanoid', '躲在樹上放冷箭的山賊。',
      [4, 18], [50, 10, 12, 2.2, 2, 2, 110], 'ranged', ['arrow_shot', 'trap_snare'],
      { packSize: [1, 3], lootTable: [loot('arrow_bundle', 0.6, 1, 3), loot('stolen_goods', 0.3, 1)],
        color: '#5d4037' }),
    enemy('goblin', '哥布林', '👺', 'humanoid', '膽小但數量眾多的小怪物，擅長偷襲。',
      [1, 12], [34, 7, 7, 1.4, 1, 1, 122], 'aggressive', ['bite', 'spine_volley'],
      { packSize: [3, 6], lootTable: [loot('goblin_ear', 0.6, 1, 2), loot('scrap_metal', 0.4, 1, 2)],
        color: '#689f38' }),
    enemy('orc_warrior', '獸人戰士', '🪓', 'humanoid', '崇尚武力的獸人戰士，戰吼震天。',
      [7, 26], [130, 22, 17, 3.1, 7, 3, 102], 'aggressive',
      ['whirlwind', 'battle_shout', 'charge_strike'],
      { packSize: [1, 3], lootTable: [loot('orc_tusk', 0.5, 1, 2), loot('iron_ore', 0.35, 1, 2)],
        color: '#33691e' }),
    enemy('orc_shaman', '獸人薩滿', '🪶', 'humanoid', '溝通元素之靈的獸人薩滿，會治療同伴。',
      [9, 28], [95, 17, 15, 2.9, 4, 11, 98], 'support',
      ['heal_ally', 'chain_lightning', 'battle_shout'],
      { lootTable: [loot('shaman_totem', 0.2, 1), loot('mana_potion', 0.4, 1),
        loot('herb_bundle', 0.5, 1, 3)], color: '#00695c' }),
    enemy('dark_elf_assassin', '暗精靈刺客', '🥷', 'humanoid', '來無影去無蹤的刺客，刀刀致命。',
      [18, 54], [150, 25, 30, 5.0, 6, 10, 146], 'aggressive',
      ['teleport_strike', 'venom_spit', 'claw_swipe'],
      { eliteChance: 0.1, lootTable: [loot('assassin_dagger', 0.05, 1),
        loot('shadow_essence', 0.4, 1, 2), loot('poison_vial', 0.45, 1, 2)], color: '#311b92' }),
    enemy('knight_deserter', '逃兵騎士', '⚔️', 'humanoid', '叛逃的騎士，鎧甲與劍術仍是一流。',
      [14, 34], [210, 32, 25, 4.2, 14, 8, 96], 'patrol',
      ['shield_bash', 'sunder_armor', 'whirlwind'],
      { size: 1, lootTable: [loot('knight_emblem', 0.3, 1), loot('steel_ingot', 0.4, 1, 2),
        loot('health_potion', 0.45, 1, 2)], color: '#455a64' }),
    enemy('pirate', '海盜', '🏴‍☠️', 'humanoid', '橫行海上的海盜，刀法與酒量一樣好。',
      [6, 24], [90, 16, 15, 2.8, 4, 3, 114], 'aggressive', ['claw_swipe', 'spine_volley'],
      { packSize: [2, 4], lootTable: [loot('pirate_coin', 0.55, 2, 6),
        loot('rum_bottle', 0.25, 1)], color: '#37474f' }),
    enemy('cult_priest', '邪教祭司', '🕯️', 'humanoid', '主持黑暗儀式的祭司，會群體治療信徒。',
      [15, 36], [140, 24, 19, 3.6, 6, 15, 94], 'support',
      ['mass_heal', 'holy_smite', 'curse_of_weakness'],
      { eliteChance: 0.08, lootTable: [loot('ritual_candle', 0.4, 1, 3),
        loot('holy_symbol', 0.18, 1), loot('mana_potion', 0.5, 1, 2)], color: '#880e4f' }),

    /* ---- 龍族 dragon ---- */
    enemy('whelp', '幼龍', '🐲', 'dragon', '剛學會吐息的幼龍，好奇心旺盛。',
      [10, 26], [120, 21, 19, 3.4, 6, 7, 122], 'aggressive', ['fire_breath', 'bite', 'wing_buffet'],
      { flying: true, lootTable: [loot('dragon_scale', 0.5, 1, 2), loot('ember_shard', 0.5, 1, 3)],
        color: '#c62828' }),
    enemy('wyvern', '雙足飛龍', '🦅', 'dragon', '毒尾飛龍，從高空俯衝獵食。',
      [16, 52], [220, 34, 28, 4.8, 9, 9, 144], 'aggressive',
      ['pounce', 'venom_spit', 'wing_buffet', 'acid_breath'],
      { size: 2, flying: true, resistances: { poison: 0.6 },
        lootTable: [loot('wyvern_stinger', 0.45, 1), loot('dragon_scale', 0.6, 2, 4)], color: '#2e7d32' }),
    enemy('frost_drake', '冰霜幼龍', '🐉', 'dragon', '棲息雪山的冰龍，吐息能凍結瀑布。',
      [20, 56], [300, 44, 32, 5.4, 12, 13, 118], 'aggressive',
      ['frost_breath', 'tail_sweep', 'frost_nova', 'wing_buffet'],
      { size: 2, flying: true, resistances: { frost: 0.85 }, weaknesses: ['fire'],
        lootTable: [loot('frost_dragon_scale', 0.55, 2, 3), loot('ice_shard', 0.7, 3, 6)],
        color: '#0277bd', xpBase: 720 }),

    /* ---- 構裝 construct ---- */
    enemy('training_dummy_golem', '機關木人', '🪵', 'construct', '訓練場的機關木人，不知為何自己動了起來。',
      [1, 10], [70, 12, 7, 1.3, 6, 2, 72], 'patrol', ['claw_swipe'],
      { lootTable: [loot('wood_plank', 0.8, 2, 4), loot('gear_part', 0.35, 1)], color: '#a1887f' }),
    enemy('iron_golem', '鋼鐵魔像', '🤖', 'construct', '守護遺跡的鋼鐵巨像，拳頭如攻城錘。',
      [16, 52], [380, 54, 30, 4.8, 18, 10, 70], 'patrol',
      ['ground_slam', 'charge_strike', 'stone_skin'],
      { size: 2, lootTable: [loot('iron_ingot', 0.7, 2, 5), loot('golem_core', 0.22, 1),
        loot('gear_part', 0.6, 1, 3)], color: '#546e7a', xpBase: 560 }),
    enemy('arcane_sentinel', '奧術哨兵', '🗿', 'construct', '漂浮的魔法哨兵，自動攻擊入侵者。',
      [12, 32], [150, 25, 22, 4.0, 8, 14, 100], 'ranged',
      ['arcane_missiles', 'overcharge', 'teleport_strike'],
      { flying: true, resistances: { arcane: 0.6 },
        lootTable: [loot('arcane_dust', 0.6, 2, 4), loot('sentinel_eye', 0.25, 1)], color: '#7e57c2' }),
    enemy('clockwork_spider', '發條蜘蛛', '🕷️', 'construct', '精巧的發條蜘蛛，八足如刀。',
      [8, 26], [95, 17, 17, 3.1, 8, 5, 128], 'aggressive',
      ['claw_swipe', 'web_shot', 'overcharge'],
      { packSize: [1, 3], lootTable: [loot('gear_part', 0.65, 1, 3),
        loot('scrap_metal', 0.6, 1, 3)], color: '#8d6e63' }),

    /* ---- 植物 plant ---- */
    enemy('man_eater_flower', '食人花', '🌺', 'plant', '偽裝成花朵等待獵物靠近的植物魔物。',
      [4, 20], [85, 15, 13, 2.4, 3, 4, 24], 'passive', ['bite', 'root_grab', 'venom_spit'],
      { resistances: { nature: 0.6 }, lootTable: [loot('rare_flower', 0.4, 1, 2),
        loot('herb_bundle', 0.7, 1, 3)], color: '#c2185b' }),
    enemy('treant', '樹人', '🌳', 'plant', '森林的守護者，枝幹如巨錘，根鬚能纏人。',
      [14, 36], [330, 48, 27, 4.4, 13, 11, 58], 'patrol',
      ['ground_slam', 'root_grab', 'spore_burst', 'stone_skin'],
      { size: 2, resistances: { nature: 0.7, water: 0.5 },
        lootTable: [loot('ancient_wood', 0.6, 2, 4), loot('herb_bundle', 0.8, 2, 5),
          loot('treant_heart', 0.15, 1)], color: '#2e7d32', xpBase: 520 }),
    enemy('mushroom_brute', '蕈人蠻兵', '🍄', 'plant', '散發毒孢子的巨大蕈人，力大無窮。',
      [7, 24], [150, 25, 16, 2.9, 6, 6, 76], 'aggressive',
      ['spore_burst', 'poison_cloud', 'ground_slam'],
      { size: 2, resistances: { poison: 0.8 },
        lootTable: [loot('glow_mushroom', 0.65, 1, 3), loot('spore_sac', 0.4, 1, 2)], color: '#6a1b9a' }),
    enemy('vine_stalker', '藤蔓潛獵者', '🌿', 'plant', '與藤蔓融為一體的潛伏者，觸手般的藤條無處不在。',
      [10, 28], [110, 19, 19, 3.4, 4, 7, 88], 'aggressive',
      ['root_grab', 'tentacle_lash', 'venom_spit'],
      { lootTable: [loot('vine_fiber', 0.7, 2, 4), loot('herb_bundle', 0.6, 1, 3)], color: '#43a047' }),

    /* ---- 蟲族 insect ---- */
    enemy('giant_ant', '巨型螞蟻', '🐜', 'insect', '工蟻個體雖弱，但蟻群從不單獨行動。',
      [1, 12], [30, 6, 6, 1.2, 3, 1, 116], 'aggressive', ['bite'],
      { packSize: [3, 7], lootTable: [loot('ant_shell', 0.55, 1, 2)], color: '#4e342e' }),
    enemy('cave_spider', '洞窟蜘蛛', '🕷️', 'insect', '在洞窟織網的巨蛛，毒液能麻痺獵物。',
      [5, 22], [68, 13, 13, 2.5, 3, 4, 124], 'aggressive', ['web_shot', 'venom_spit', 'bite'],
      { packSize: [1, 3], resistances: { poison: 0.6 },
        lootTable: [loot('spider_silk', 0.65, 1, 3), loot('spider_venom', 0.4, 1, 2)], color: '#263238' }),
    enemy('stinger_wasp', '毒針黃蜂', '🐝', 'insect', '領地意識極強的巨蜂，毒針能連續螫刺。',
      [6, 24], [52, 10, 14, 2.7, 2, 4, 152], 'aggressive', ['venom_spit', 'pounce'],
      { flying: true, packSize: [2, 5],
        lootTable: [loot('wasp_stinger', 0.5, 1, 2), loot('honey', 0.35, 1)], color: '#f9a825' }),
    enemy('armored_beetle', '裝甲甲蟲', '🪲', 'insect', '甲殼堅硬如盾的巨型甲蟲，衝撞力驚人。',
      [9, 28], [180, 29, 18, 3.2, 15, 6, 84], 'patrol', ['charge_strike', 'ground_slam', 'stone_skin'],
      { size: 2, resistances: { physical: 0.4 },
        lootTable: [loot('beetle_shell', 0.6, 1, 2), loot('chitin_plate', 0.35, 1)], color: '#33691e' }),
    enemy('mantis_reaper', '螳螂收割者', '🦗', 'insect', '鐮刀前肢快如閃電的頂級掠食者。',
      [15, 50], [145, 24, 29, 5.0, 5, 7, 142], 'aggressive',
      ['claw_swipe', 'teleport_strike', 'pounce'],
      { eliteChance: 0.07, lootTable: [loot('mantis_blade', 0.3, 1, 2),
        loot('chitin_plate', 0.45, 1, 2)], color: '#558b2f' }),

    /* ---- 水棲 aquatic ---- */
    enemy('river_crab', '河蟹巨獸', '🦀', 'aquatic', '螯鉗能剪斷繩索的巨蟹，殼硬肉鮮。',
      [3, 18], [90, 16, 11, 2.1, 9, 3, 78], 'passive', ['claw_swipe', 'stone_skin'],
      { resistances: { physical: 0.3 },
        lootTable: [loot('crab_shell', 0.65, 1, 2), loot('crab_meat', 0.7, 1, 3)], color: '#e64a19' }),
    enemy('kraken_spawn', '海妖幼體', '🦑', 'aquatic', '深海巨妖的幼體，觸手已能拖沉小船。',
      [13, 34], [230, 36, 25, 4.4, 7, 10, 104], 'aggressive',
      ['tentacle_lash', 'ink_cloud', 'tidal_wave'],
      { size: 2, lootTable: [loot('kraken_tentacle', 0.5, 1, 2), loot('ink_sac', 0.55, 1, 2),
        loot('pearl', 0.15, 1)], color: '#6a1b9a', xpBase: 460 }),
    enemy('siren', '海妖歌者', '🧜', 'aquatic', '歌聲能迷惑水手的海妖，礁石上白骨累累。',
      [12, 32], [125, 21, 20, 3.8, 4, 14, 110], 'caster',
      ['fear_scream', 'tidal_wave', 'soul_drain', 'curse_of_weakness'],
      { eliteChance: 0.07, lootTable: [loot('siren_scale', 0.5, 1, 3),
        loot('pearl', 0.3, 1, 2), loot('song_crystal', 0.12, 1)], color: '#00838f' }),
    enemy('deep_angler', '深海燈籠魚', '🐡', 'aquatic', '以發光誘餌引誘獵物的深海怪魚，利齒如針。',
      [10, 30], [140, 24, 23, 4.1, 5, 6, 118], 'aggressive',
      ['bite', 'ink_cloud', 'pounce'],
      { resistances: { shadow: 0.4 }, weaknesses: ['lightning', 'holy'],
        lootTable: [loot('angler_lure', 0.4, 1), loot('deep_fish_meat', 0.65, 1, 3)], color: '#1a237e' }),
    enemy('tide_elemental_fish', '潮汐守衛', '🐙', 'aquatic', '由海水與珊瑚組成的守衛，守護著沉船寶藏。',
      [15, 50], [260, 40, 26, 4.6, 11, 12, 90], 'patrol',
      ['tidal_wave', 'tentacle_lash', 'stone_skin', 'mass_heal'],
      { size: 2, resistances: { water: 0.85 }, weaknesses: ['lightning'],
        lootTable: [loot('coral_shard', 0.6, 2, 4), loot('pearl', 0.35, 1, 3),
          loot('sunken_coin', 0.4, 2, 6)], color: '#00695c', xpBase: 540 })
  ];

  /* ---------------- 首領 ----------------
     首領模板同時存在於 ENEMIES（可被 spawnEnemy 生成），
     BOSSES 另外記錄階段、狂暴計時與保證掉落。 */

  function phase(hpBelow, abilities, speedMult, atkMult, announce, summon) {
    return {
      hpBelow: hpBelow, abilities: (abilities || []).slice(),
      speedMult: speedMult, atkMult: atkMult,
      announce: announce || '', summon: (summon || []).slice()
    };
  }

  var BOSS_DEFS = [
    { template: enemy('boss_gnoll_king', '豺狼人之王・葛羅克', '👑', 'humanoid',
        '統治荒原部落的豺狼人之王，以戰吼與狼群碾壓敵人。',
        [10, 30], [720, 95, 26, 4.4, 10, 7, 112], 'boss',
        ['whirlwind', 'battle_shout', 'charge_strike'],
        { size: 2, isBoss: true, xpBase: 1500, gold: [180, 420],
          lootTable: [loot('gnoll_crown', 0.5, 1), loot('war_banner', 0.6, 1)],
          lootLevel: 12, color: '#bf8f00' }),
      phases: [
        phase(0.7, ['summon_wolves', 'battle_shout'], 1.1, 1.1,
          '葛羅克：「狼群們，撕碎他們！」', ['forest_wolf', 'forest_wolf']),
        phase(0.35, ['enrage_self', 'whirlwind', 'charge_strike'], 1.25, 1.35,
          '葛羅克：「荒原之王不會倒下！」', ['dire_wolf'])
      ],
      enrageTimer: 240, lootGuaranteed: ['gnoll_crown', 'rare_gem'] },
    { template: enemy('boss_lich', '巫妖・莫爾薩恩', '☠️', 'undead',
        '捨棄肉身換取永生的大法師，命匣藏在王座之下。',
        [30, 55], [1500, 190, 40, 6.4, 12, 24, 96], 'boss',
        ['shadow_bolt', 'curse_of_weakness', 'raise_dead', 'frost_nova'],
        { size: 2, isBoss: true, flying: true, xpBase: 6000, gold: [800, 1800],
          resistances: { frost: 0.7, shadow: 0.6 },
          lootTable: [loot('lich_phylactery', 0.4, 1), loot('soul_shard', 1, 4, 8)],
          lootLevel: 34, color: '#4a148c' }),
      phases: [
        phase(0.75, ['raise_dead', 'meteor_call'], 1.05, 1.15,
          '莫爾薩恩：「死亡只是另一種開始。」', ['skeleton', 'skeleton_archer']),
        phase(0.45, ['fear_scream', 'hellfire', 'teleport_strike'], 1.15, 1.3,
          '莫爾薩恩：「你們的靈魂將為我所用！」', ['ghost', 'death_knight']),
        phase(0.2, ['enrage_self', 'meteor_call', 'soul_drain'], 1.3, 1.55,
          '莫爾薩恩：「不——我的命匣！」', [])
      ],
      enrageTimer: 360, lootGuaranteed: ['lich_staff', 'soul_shard'] },
    { template: enemy('boss_inferno_dragon', '煉獄巨龍・伊格尼斯', '🐉', 'dragon',
        '沉睡於火山口的遠古巨龍，醒來時大地為之震顫。',
        [35, 60], [2600, 320, 52, 8.0, 20, 18, 116], 'boss',
        ['fire_breath', 'tail_sweep', 'wing_buffet', 'meteor_call'],
        { size: 3, isBoss: true, flying: true, xpBase: 12000, gold: [2000, 5000],
          resistances: { fire: 0.9, physical: 0.3 }, weaknesses: ['frost'],
          lootTable: [loot('dragon_heart', 0.6, 1), loot('dragon_scale', 1, 6, 12)],
          lootLevel: 40, color: '#b71c1c' }),
      phases: [
        phase(0.7, ['summon_imps', 'hellfire'], 1.1, 1.15,
          '伊格尼斯：「螻蟻也敢覬覦我的寶藏？」', ['whelp']),
        phase(0.4, ['fire_breath', 'meteor_call', 'enrage_self'], 1.2, 1.4,
          '伊格尼斯：「讓火焰淨化一切！」', ['fire_elemental', 'fire_elemental']),
        phase(0.15, ['ground_slam', 'fire_breath'], 1.35, 1.7,
          '伊格尼斯：「即便隕落……也要拉你們陪葬！」', [])
      ],
      enrageTimer: 420, lootGuaranteed: ['dragon_heart', 'inferno_blade'] },
    { template: enemy('boss_spider_queen', '蛛后・阿拉克涅', '🕷️', 'insect',
        '織出整座洞窟蛛網的蛛后，子嗣遍布每個角落。',
        [14, 34], [900, 120, 30, 5.0, 9, 10, 126], 'boss',
        ['web_shot', 'venom_spit', 'poison_cloud', 'claw_swipe'],
        { size: 3, isBoss: true, xpBase: 2400, gold: [300, 750],
          resistances: { poison: 0.8 },
          lootTable: [loot('spider_queen_silk', 0.7, 2, 4), loot('spider_venom', 1, 3, 6)],
          lootLevel: 16, color: '#311b92' }),
      phases: [
        phase(0.65, ['poison_cloud', 'web_shot'], 1.15, 1.2,
          '阿拉克涅發出尖銳的嘶鳴，洞窟深處傳來窸窣聲。',
          ['cave_spider', 'cave_spider', 'cave_spider']),
        phase(0.3, ['enrage_self', 'claw_swipe', 'teleport_strike'], 1.4, 1.45,
          '蛛后捨棄蛛網，親自撲向獵物！', ['mantis_reaper'])
      ],
      enrageTimer: 300, lootGuaranteed: ['spider_queen_silk', 'rare_gem'] },
    { template: enemy('boss_tide_kraken', '潮汐巨妖・克拉肯', '🦑', 'aquatic',
        '傳說中能拖沉整支艦隊的深海巨妖。',
        [26, 50], [2100, 270, 46, 7.2, 14, 15, 92], 'boss',
        ['tentacle_lash', 'tidal_wave', 'ink_cloud', 'ground_slam'],
        { size: 3, isBoss: true, xpBase: 8000, gold: [1200, 3000],
          resistances: { water: 0.8 }, weaknesses: ['lightning'],
          lootTable: [loot('kraken_heart', 0.55, 1), loot('pearl', 1, 4, 9)],
          lootLevel: 30, color: '#1a237e' }),
      phases: [
        phase(0.7, ['tidal_wave', 'ink_cloud'], 1.1, 1.2,
          '海面沸騰，更多觸手破水而出！', ['kraken_spawn', 'kraken_spawn']),
        phase(0.4, ['ground_slam', 'tidal_wave', 'fear_scream'], 1.2, 1.4,
          '克拉肯發出震耳欲聾的咆哮，掀起滔天巨浪！', ['siren']),
        phase(0.18, ['enrage_self', 'tentacle_lash'], 1.35, 1.65,
          '巨妖的觸手瘋狂抽打著海面！', [])
      ],
      enrageTimer: 390, lootGuaranteed: ['kraken_heart', 'tide_pearl'] },
    { template: enemy('boss_iron_colossus', '鋼鐵巨像・守門者', '🤖', 'construct',
        '古代文明留下的最終防衛兵器，核心仍在運轉。',
        [22, 46], [2400, 300, 44, 6.8, 24, 14, 64], 'boss',
        ['ground_slam', 'flame_jet', 'overcharge', 'charge_strike'],
        { size: 3, isBoss: true, xpBase: 7000, gold: [900, 2200],
          resistances: { physical: 0.5, fire: 0.5 }, weaknesses: ['lightning'],
          lootTable: [loot('colossus_core', 0.6, 1), loot('iron_ingot', 1, 8, 16)],
          lootLevel: 26, color: '#37474f' }),
      phases: [
        phase(0.66, ['overcharge', 'flame_jet'], 1.1, 1.2,
          '守門者：「警告：外殼破損，啟動殲滅協議。」',
          ['clockwork_spider', 'arcane_sentinel']),
        phase(0.33, ['enrage_self', 'ground_slam', 'overcharge'], 1.3, 1.5,
          '守門者：「核心過載——同歸於盡模式。」', [])
      ],
      enrageTimer: 360, lootGuaranteed: ['colossus_core', 'rare_gem'] },
    { template: enemy('boss_elder_treant', '古樹長老・森羅', '🌳', 'plant',
        '活了千年的森林長老，根鬚遍布整片林地。',
        [18, 40], [1700, 220, 38, 5.8, 16, 16, 54], 'boss',
        ['root_grab', 'ground_slam', 'spore_burst', 'mass_heal'],
        { size: 3, isBoss: true, xpBase: 4500, gold: [500, 1300],
          resistances: { nature: 0.8, water: 0.6 }, weaknesses: ['fire'],
          lootTable: [loot('elder_heartwood', 0.65, 2, 4), loot('herb_bundle', 1, 6, 12)],
          lootLevel: 22, color: '#1b5e20' }),
      phases: [
        phase(0.7, ['spore_burst', 'root_grab'], 1.05, 1.15,
          '森羅：「森林會記住你們的所作所為。」',
          ['vine_stalker', 'mushroom_brute']),
        phase(0.4, ['mass_heal', 'poison_cloud', 'ground_slam'], 1.15, 1.35,
          '森羅：「根鬚啊，纏住這些入侵者！」', ['treant']),
        phase(0.15, ['enrage_self', 'ground_slam'], 1.25, 1.6,
          '古樹的枝幹燃起怒火，整片森林都在顫抖！', [])
      ],
      enrageTimer: 420, lootGuaranteed: ['elder_heartwood', 'nature_orb'] },
    { template: enemy('boss_demon_lord', '惡魔領主・巴爾澤布', '😈', 'demon',
        '深淵第七層的領主，契約與背叛的化身。',
        [38, 65], [3000, 380, 58, 8.8, 18, 22, 110], 'boss',
        ['hellfire', 'curse_of_weakness', 'summon_imps', 'teleport_strike'],
        { size: 3, isBoss: true, flying: true, xpBase: 16000, gold: [3000, 8000],
          resistances: { fire: 0.7, shadow: 0.6 }, weaknesses: ['holy'],
          lootTable: [loot('demon_lord_horn', 0.6, 1), loot('demon_heart', 1, 2, 4)],
          lootLevel: 44, color: '#4a0000' }),
      phases: [
        phase(0.75, ['summon_imps', 'hellfire'], 1.1, 1.2,
          '巴爾澤布：「凡人，你的靈魂標價多少？」', ['imp', 'imp', 'hell_hound']),
        phase(0.5, ['meteor_call', 'fear_scream', 'soul_drain'], 1.2, 1.4,
          '巴爾澤布：「契約的代價，現在支付！」', ['succubus', 'brute_demon']),
        phase(0.25, ['enrage_self', 'hellfire', 'teleport_strike'], 1.4, 1.75,
          '巴爾澤布：「深淵不會放過你們——任何人！」', [])
      ],
      enrageTimer: 450, lootGuaranteed: ['demon_lord_horn', 'abyss_crown'] },
    { template: enemy('boss_storm_dragon', '風暴巨龍・塞拉菲斯', '🌩️', 'dragon',
        '棲息於雲端之上的風暴巨龍，鱗片閃爍著雷光。',
        [32, 58], [2300, 300, 50, 7.6, 17, 20, 138], 'boss',
        ['lightning_breath', 'chain_lightning', 'wing_buffet', 'teleport_strike'],
        { size: 3, isBoss: true, flying: true, xpBase: 11000, gold: [1800, 4500],
          resistances: { lightning: 0.9, wind: 0.7 }, weaknesses: ['earth'],
          lootTable: [loot('storm_dragon_scale', 0.65, 3, 6), loot('charged_core', 1, 2, 4)],
          lootLevel: 38, color: '#4527a0' }),
      phases: [
        phase(0.7, ['chain_lightning', 'overcharge'], 1.15, 1.2,
          '塞拉菲斯：「天空是我的領域！」', ['storm_elemental']),
        phase(0.4, ['lightning_breath', 'meteor_call', 'enrage_self'], 1.3, 1.45,
          '雷雲匯聚，風暴巨龍的咆哮響徹天際！', ['wyvern', 'storm_elemental']),
        phase(0.15, ['lightning_breath', 'ground_slam'], 1.45, 1.7,
          '塞拉菲斯：「與風暴一同墜落吧！」', [])
      ],
      enrageTimer: 420, lootGuaranteed: ['storm_dragon_scale', 'tempest_orb'] },
    { template: enemy('boss_vampire_lord', '吸血鬼領主・弗拉德', '🧛', 'undead',
        '統治永夜城堡的吸血鬼領主，優雅而殘酷。',
        [28, 52], [1900, 250, 47, 7.0, 15, 20, 132], 'boss',
        ['life_steal_bite', 'teleport_strike', 'fear_scream', 'shadow_bolt'],
        { size: 2, isBoss: true, xpBase: 9000, gold: [1400, 3500],
          resistances: { shadow: 0.7 }, weaknesses: ['holy', 'fire'],
          lootTable: [loot('vampire_lord_fang', 0.6, 1), loot('blood_vial', 1, 4, 8)],
          lootLevel: 34, color: '#311b92' }),
      phases: [
        phase(0.7, ['raise_dead', 'curse_of_weakness'], 1.15, 1.2,
          '弗拉德：「晚宴開始了，諸位。」', ['vampire', 'ghost']),
        phase(0.4, ['life_steal_bite', 'fear_scream', 'hellfire'], 1.3, 1.45,
          '弗拉德：「你的鮮血……令人陶醉。」', ['death_knight']),
        phase(0.18, ['enrage_self', 'teleport_strike', 'soul_drain'], 1.5, 1.7,
          '弗拉德：「永夜……不會結束！」', [])
      ],
      enrageTimer: 390, lootGuaranteed: ['vampire_lord_fang', 'night_cloak'] }
  ];

  BOSS_DEFS.forEach(function (def) { ENEMY_LIST.push(def.template); });

  RPG.ENEMIES = {};
  ENEMY_LIST.forEach(function (t) { RPG.ENEMIES[t.id] = t; });

  RPG.BOSSES = {};
  BOSS_DEFS.forEach(function (def) {
    RPG.BOSSES[def.template.id] = {
      id: def.template.id,
      templateId: def.template.id,
      name: def.template.name,
      icon: def.template.icon,
      phases: deepClone(def.phases),
      enrageTimer: def.enrageTimer,
      lootGuaranteed: def.lootGuaranteed.slice()
    };
  });
  RPG.bossDef = function (bossId) {
    var b = RPG.BOSSES[bossId];
    return b ? deepClone(b) : null;
  };
  RPG.bossIds = function () { return keys(RPG.BOSSES); };
  RPG.isBossTemplate = function (templateId) {
    return has(RPG.BOSSES, templateId) ||
      !!(RPG.ENEMIES[templateId] && RPG.ENEMIES[templateId].isBoss);
  };

  /* ---------------- 菁英詞綴 ---------------- */

  function affix(id, name, icon, desc, hpMult, atkMult, speedMult, extra) {
    var a = {
      id: id, name: name, icon: icon, desc: desc,
      mods: { hpMult: hpMult, atkMult: atkMult, speedMult: speedMult }
    };
    extra = obj(extra);
    if (extra.onHitStatus) a.onHitStatus = deepClone(extra.onHitStatus);
    if (extra.aura) a.aura = deepClone(extra.aura);
    if (extra.resistances) a.resistances = deepClone(extra.resistances);
    if (extra.xpMult) a.xpMult = extra.xpMult;
    if (extra.goldMult) a.goldMult = extra.goldMult;
    if (extra.lootBonus) a.lootBonus = extra.lootBonus;
    if (extra.sizeBonus) a.sizeBonus = extra.sizeBonus;
    return a;
  }

  var AFFIX_LIST = [
    affix('mighty', '強壯', '💪', '生命與攻擊大幅提升，體型變大。', 2.2, 1.35, 0.95,
      { sizeBonus: 1, xpMult: 2.5, goldMult: 2.5, lootBonus: 0.25 }),
    affix('swift', '迅捷', '💨', '移動與攻擊速度極快，難以命中。', 1.4, 1.15, 1.55,
      { xpMult: 2, goldMult: 2, lootBonus: 0.2 }),
    affix('armored', '重甲', '🛡️', '護甲厚重，物理傷害大幅減免。', 1.8, 1.1, 0.85,
      { resistances: { physical: 0.45 }, xpMult: 2.2, goldMult: 2.2, lootBonus: 0.2 }),
    affix('flaming', '烈焰', '🔥', '攻擊附帶燃燒，周圍散發熱浪。', 1.6, 1.25, 1.05,
      { onHitStatus: { status: 'burn', chance: 0.5, duration: 4, potency: 7 },
        aura: { element: 'fire', radius: 90, dps: 4 },
        resistances: { fire: 0.6 }, xpMult: 2.3, goldMult: 2.3, lootBonus: 0.25 }),
    affix('frozen', '極寒', '❄️', '攻擊附帶冰寒，寒氣減速周圍敵人。', 1.6, 1.2, 0.95,
      { onHitStatus: { status: 'chill', chance: 0.6, duration: 4, potency: 0.35 },
        aura: { element: 'frost', radius: 100, dps: 2, slow: 0.25 },
        resistances: { frost: 0.6 }, xpMult: 2.3, goldMult: 2.3, lootBonus: 0.25 }),
    affix('venomous', '劇毒', '☠️', '攻擊附帶劇毒，毒霧環繞自身。', 1.5, 1.2, 1.05,
      { onHitStatus: { status: 'poison', chance: 0.65, duration: 7, potency: 6 },
        aura: { element: 'poison', radius: 85, dps: 3 },
        resistances: { poison: 0.7 }, xpMult: 2.3, goldMult: 2.3, lootBonus: 0.25 }),
    affix('vampiric', '吸血', '🧛', '攻擊回復自身生命。', 1.9, 1.2, 1.05,
      { onHitStatus: { status: 'bleed', chance: 0.4, duration: 5, potency: 5 },
        xpMult: 2.4, goldMult: 2.4, lootBonus: 0.3 }),
    affix('thorns', '荊棘', '🌵', '反彈部分近戰傷害。', 1.7, 1.05, 0.95,
      { aura: { element: 'nature', radius: 60, dps: 0, reflect: 0.25 },
        xpMult: 2.1, goldMult: 2.1, lootBonus: 0.2 }),
    affix('arcane', '奧術', '🔮', '奧術能量環繞，法術攻擊強化。', 1.5, 1.4, 1.1,
      { resistances: { arcane: 0.6, physical: 0.25 },
        xpMult: 2.4, goldMult: 2.6, lootBonus: 0.35 }),
    affix('shadow', '暗影', '🌑', '遁入暗影，攻擊附帶詛咒。', 1.5, 1.3, 1.2,
      { onHitStatus: { status: 'curse', chance: 0.5, duration: 6, potency: 0.2 },
        resistances: { shadow: 0.6 }, xpMult: 2.4, goldMult: 2.4, lootBonus: 0.3 }),
    affix('holy', '神聖', '✨', '聖光加持，持續回復並強化盟友。', 1.8, 1.15, 1.0,
      { aura: { element: 'holy', radius: 160, dps: 0, allyRegen: 5 },
        resistances: { holy: 0.6, shadow: 0.3 }, xpMult: 2.3, goldMult: 2.3, lootBonus: 0.3 }),
    affix('storm', '風暴', '⚡', '電弧跳躍，攻擊附帶感電。', 1.55, 1.3, 1.25,
      { onHitStatus: { status: 'shock', chance: 0.55, duration: 4, potency: 6 },
        aura: { element: 'lightning', radius: 95, dps: 3 },
        resistances: { lightning: 0.6 }, xpMult: 2.4, goldMult: 2.4, lootBonus: 0.3 }),
    affix('regenerating', '再生', '💚', '生命快速回復，必須集火擊殺。', 1.7, 1.1, 1.0,
      { aura: { element: 'nature', radius: 0, dps: 0, selfRegenPct: 0.012 },
        xpMult: 2.2, goldMult: 2.2, lootBonus: 0.25 }),
    affix('berserk', '狂戰', '😡', '血量越低攻擊越強，攻速驚人。', 1.6, 1.45, 1.3,
      { xpMult: 2.5, goldMult: 2.5, lootBonus: 0.3 }),
    affix('gilded', '鍍金', '🪙', '渾身金光，掉落大量金幣與寶物。', 1.8, 1.1, 1.15,
      { xpMult: 2, goldMult: 6, lootBonus: 0.6 }),
    affix('ancient', '遠古', '🏺', '活了無數歲月的古老個體，全屬性強化。', 2.6, 1.5, 1.05,
      { sizeBonus: 1, xpMult: 3.5, goldMult: 3.5, lootBonus: 0.5 }),
    affix('plagued', '瘟疫', '🦠', '死亡時爆發瘟疫毒霧。', 1.6, 1.2, 1.0,
      { onHitStatus: { status: 'poison', chance: 0.5, duration: 8, potency: 7 },
        aura: { element: 'poison', radius: 110, dps: 2, deathBurst: true },
        xpMult: 2.3, goldMult: 2.3, lootBonus: 0.25 }),
    affix('mirror', '鏡像', '🪞', '定期製造鏡像分身混淆敵人。', 1.5, 1.2, 1.15,
      { resistances: { arcane: 0.4 }, xpMult: 2.4, goldMult: 2.4, lootBonus: 0.3 })
  ];

  RPG.ELITE_AFFIXES = {};
  AFFIX_LIST.forEach(function (a) { RPG.ELITE_AFFIXES[a.id] = a; });
  RPG.eliteAffix = function (affixId) {
    var a = RPG.ELITE_AFFIXES[affixId];
    return a ? deepClone(a) : null;
  };
  RPG.eliteAffixIds = function () { return keys(RPG.ELITE_AFFIXES); };
  // 依家族挑選合適詞綴：不死不會神聖、構裝不會吸血等。
  var AFFIX_FAMILY_BANS = {
    undead: ['holy', 'regenerating'],
    construct: ['vampiric', 'venomous', 'plagued', 'regenerating'],
    plant: ['flaming', 'swift'],
    elemental: ['venomous', 'plagued', 'vampiric'],
    aquatic: ['flaming'],
    insect: ['ancient']
  };
  RPG.affixesForFamily = function (family) {
    var banned = AFFIX_FAMILY_BANS[family] || [];
    return AFFIX_LIST.filter(function (a) { return banned.indexOf(a.id) < 0; })
      .map(function (a) { return a.id; });
  };
  RPG.pickEliteAffix = function (family, rng) {
    var pool = RPG.affixesForFamily(family);
    return rngPick(resolveRng(rng), pool);
  };

  /* ---------------- 等級縮放曲線 ----------------
     設計原則：前期線性成長讓新手區可預測，中期加入二次項
     避免高級怪被秒殺，後期以對數收斂防止數值爆炸。
     所有曲線對 level 嚴格單調遞增（測試會驗證）。 */

  var MAX_LEVEL = 100;
  RPG.ENEMY_MAX_LEVEL = MAX_LEVEL;

  function clampLevel(level) {
    return clamp(Math.round(isNum(level) ? level : 1), 1, MAX_LEVEL);
  }
  RPG.clampEnemyLevel = clampLevel;

  // 難度分段：回傳等級所屬階段與該階段的整體倍率。
  RPG.difficultyTier = function (level) {
    level = clampLevel(level);
    if (level <= 10) return { id: 'novice', name: '新手', mult: 1, level: level };
    if (level <= 25) return { id: 'veteran', name: '老練', mult: 1.08, level: level };
    if (level <= 45) return { id: 'elite_zone', name: '菁英區域', mult: 1.18, level: level };
    if (level <= 70) return { id: 'nightmare', name: '夢魘', mult: 1.32, level: level };
    return { id: 'hell', name: '地獄', mult: 1.5, level: level };
  };

  // 通用成長曲線：base + growth*(lv-1) 再乘上曲率因子。
  function growthCurve(base, growth, level, curvature) {
    var lv = clampLevel(level);
    var steps = lv - 1;
    var linear = base + growth * steps;
    var curve = 1 + (curvature || 0) * Math.pow(steps / 50, 2);
    return linear * curve;
  }

  RPG.enemyHpForLevel = function (template, level) {
    template = resolveTemplate(template);
    if (!template) return 1;
    var hp = growthCurve(template.hpBase, template.hpGrowth, level, 0.55);
    hp *= RPG.difficultyTier(level).mult;
    return Math.max(1, Math.round(hp));
  };
  RPG.enemyAtkForLevel = function (template, level) {
    template = resolveTemplate(template);
    if (!template) return 1;
    var atk = growthCurve(template.atkBase, template.atkGrowth, level, 0.35);
    atk *= Math.sqrt(RPG.difficultyTier(level).mult);
    return Math.max(1, round2(atk));
  };
  RPG.enemyMatkForLevel = function (template, level) {
    template = resolveTemplate(template);
    if (!template) return 1;
    var matk = growthCurve(template.matkBase, template.matkGrowth, level, 0.4);
    matk *= Math.sqrt(RPG.difficultyTier(level).mult);
    return Math.max(1, round2(matk));
  };
  // 防禦採遞減曲線：等級越高每級增益越少，避免完全打不動。
  RPG.enemyDefForLevel = function (template, level) {
    template = resolveTemplate(template);
    if (!template) return 0;
    var lv = clampLevel(level);
    var gain = template.defBase * 0.06 * Math.log(1 + lv) * 4;
    return Math.max(0, round2(template.defBase + gain + (lv - 1) * 0.22));
  };
  RPG.enemyMdefForLevel = function (template, level) {
    template = resolveTemplate(template);
    if (!template) return 0;
    var lv = clampLevel(level);
    var gain = template.mdefBase * 0.06 * Math.log(1 + lv) * 4;
    return Math.max(0, round2(template.mdefBase + gain + (lv - 1) * 0.2));
  };
  // 速度只微幅成長並設上限，避免高等怪快到無法風箏。
  RPG.enemySpeedForLevel = function (template, level) {
    template = resolveTemplate(template);
    if (!template) return 80;
    var lv = clampLevel(level);
    var speed = template.speed * (1 + Math.min(0.25, (lv - 1) * 0.004));
    return Math.round(clamp(speed, 20, 220));
  };
  RPG.enemyXpForLevel = function (template, level) {
    template = resolveTemplate(template);
    if (!template) return 0;
    var lv = clampLevel(level);
    var steps = Math.max(0, lv - template.levelMin);
    var xp = template.xpBase * (1 + steps * 0.42 + steps * steps * 0.014);
    // 超出模板建議等級上限後經驗遞減，鼓勵往高級區推進。
    if (lv > template.levelMax) xp *= Math.pow(0.92, lv - template.levelMax);
    return Math.max(1, Math.round(xp));
  };
  RPG.enemyGoldForLevel = function (template, level) {
    template = resolveTemplate(template);
    if (!template) return [0, 0];
    var lv = clampLevel(level);
    var mult = 1 + (lv - 1) * 0.11 + Math.pow(Math.max(0, lv - 30), 2) * 0.004;
    return [
      Math.max(0, Math.round(template.gold[0] * mult)),
      Math.max(1, Math.round(template.gold[1] * mult))
    ];
  };

  function resolveTemplate(templateOrId) {
    if (!templateOrId) return null;
    if (typeof templateOrId === 'string') {
      return RPG.ENEMIES[templateOrId] || null;
    }
    if (typeof templateOrId === 'object' && templateOrId.id) {
      // 傳入實例時以 templateId 回查；傳入模板本身直接使用。
      if (templateOrId.templateId && RPG.ENEMIES[templateOrId.templateId]) {
        return RPG.ENEMIES[templateOrId.templateId];
      }
      return templateOrId;
    }
    return null;
  }
  RPG.enemyTemplate = function (templateId) {
    var t = RPG.ENEMIES[templateId];
    return t ? deepClone(t) : null;
  };
  RPG.enemyIds = function () { return keys(RPG.ENEMIES); };

  // 完整縮放：spawn 與圖鑑、威脅評估共用同一份計算。
  RPG.scaleEnemy = function (templateOrId, level) {
    var template = resolveTemplate(templateOrId);
    if (!template) return null;
    var lv = clampLevel(level == null ? template.levelMin : level);
    var hp = RPG.enemyHpForLevel(template, lv);
    var atk = RPG.enemyAtkForLevel(template, lv);
    var matk = RPG.enemyMatkForLevel(template, lv);
    var def = RPG.enemyDefForLevel(template, lv);
    var mdef = RPG.enemyMdefForLevel(template, lv);
    var gold = RPG.enemyGoldForLevel(template, lv);
    return {
      templateId: template.id,
      level: lv,
      hp: hp, maxHp: hp,
      atk: atk, matk: matk,
      def: def, mdef: mdef,
      speed: RPG.enemySpeedForLevel(template, lv),
      attackRange: template.attackRange,
      attackCooldown: template.attackCooldown,
      xpValue: RPG.enemyXpForLevel(template, lv),
      goldRange: gold,
      goldValue: Math.round((gold[0] + gold[1]) / 2),
      power: RPG.enemyPowerScore({
        hp: hp, atk: atk, matk: matk, def: def, mdef: mdef,
        speed: template.speed, size: template.size,
        abilities: template.abilities, ai: template.ai
      }),
      tier: RPG.difficultyTier(lv).id
    };
  };

  // 戰力分數：把各屬性摺算成單一可比較數值（遭遇預算的基礎）。
  RPG.enemyPowerScore = function (stats) {
    stats = obj(stats);
    var hpPart = Math.sqrt(Math.max(0, stats.hp || 0)) * 2.2;
    var atkPart = Math.max(stats.atk || 0, (stats.matk || 0) * 0.9) * 1.6;
    var defPart = ((stats.def || 0) + (stats.mdef || 0)) * 0.55;
    var speedPart = Math.max(0, ((stats.speed || 90) - 70)) * 0.05;
    var abilityPart = arr(stats.abilities).length * 3.5;
    var sizePart = ((stats.size || 1) - 1) * 8;
    var aiPart = stats.ai === 'boss' ? 60
      : stats.ai === 'caster' || stats.ai === 'support' ? 8
      : stats.ai === 'ranged' ? 5 : 0;
    return round2(hpPart + atkPart + defPart + speedPart +
      abilityPart + sizePart + aiPart);
  };

  // 模板在指定等級的「預算點數」：戰力正規化後取整。
  RPG.enemyBudgetCost = function (templateOrId, level) {
    var scaled = RPG.scaleEnemy(templateOrId, level);
    if (!scaled) return 0;
    var template = resolveTemplate(templateOrId);
    var cost = scaled.power / 10;
    if (template && template.isBoss) cost *= 2.4;
    return Math.max(1, Math.round(cost));
  };

  /* ---------------- 生成實例 ---------------- */

  var uidCounter = 0;
  function nextUid(rng) {
    uidCounter += 1;
    var suffix = Math.floor(rngNext(rng) * 0xffffff).toString(36);
    return 'enemy_' + uidCounter.toString(36) + '_' + suffix;
  }
  RPG.resetEnemyUidCounter = function () { uidCounter = 0; };

  // 個體浮動：同模板同等級的個體有 ±8% 生命、±6% 攻擊差異。
  function individualVariance(rng) {
    return {
      hp: clamp(rngNormal(rng, 1, 0.16), 0.88, 1.14),
      atk: clamp(rngNormal(rng, 1, 0.12), 0.92, 1.1),
      speed: clamp(rngNormal(rng, 1, 0.08), 0.94, 1.08)
    };
  }

  RPG.spawnEnemy = function (templateId, opts) {
    opts = obj(opts);
    var template = resolveTemplate(templateId);
    if (!template) return null;
    var rng = resolveRng(opts.rng);
    var level = opts.level == null
      ? rngInt(rng, template.levelMin, template.levelMax)
      : clampLevel(opts.level);
    var scaled = RPG.scaleEnemy(template, level);
    var variance = opts.noVariance
      ? { hp: 1, atk: 1, speed: 1 } : individualVariance(rng);
    var maxHp = Math.max(1, Math.round(scaled.maxHp * variance.hp));
    var x = isNum(opts.x) ? opts.x : 0;
    var y = isNum(opts.y) ? opts.y : 0;
    var goldRange = scaled.goldRange;
    var instance = {
      uid: opts.uid || nextUid(rng),
      templateId: template.id,
      name: template.name,
      icon: template.icon,
      family: template.family,
      level: level,
      hp: maxHp,
      maxHp: maxHp,
      atk: round2(scaled.atk * variance.atk),
      matk: round2(scaled.matk * variance.atk),
      def: scaled.def,
      mdef: scaled.mdef,
      speed: Math.round(scaled.speed * variance.speed),
      attackRange: template.attackRange,
      attackCooldown: template.attackCooldown,
      x: x, y: y,
      homeX: isNum(opts.homeX) ? opts.homeX : x,
      homeY: isNum(opts.homeY) ? opts.homeY : y,
      vx: 0, vy: 0,
      facing: rngRange(rng, 0, Math.PI * 2),
      state: template.ai === 'patrol' ? 'patrol' : 'idle',
      targetId: null,
      statusEffects: [],
      cooldowns: {},
      elite: null,
      isBoss: !!template.isBoss,
      phase: 0,
      xpValue: scaled.xpValue,
      goldValue: rngInt(rng, goldRange[0], goldRange[1]),
      resistances: deepClone(template.resistances),
      weaknesses: template.weaknesses.slice(),
      abilities: template.abilities.slice(),
      color: template.color,
      size: template.size,
      aggroRange: template.aggroRange,
      leashRange: template.leashRange,
      ai: template.ai,
      role: template.role,
      flying: !!template.flying,
      zone: str(opts.zone, ''),
      threatTable: {},
      patrolTarget: null,
      patrolWait: 0,
      castState: null,
      enrageAt: template.isBoss && RPG.BOSSES[template.id]
        ? RPG.BOSSES[template.id].enrageTimer : null,
      age: 0,
      lastAttackerId: null,
      lootLevel: template.lootLevel + Math.max(0, level - template.levelMin)
    };
    template.abilities.forEach(function (id) {
      instance.cooldowns[id] = 0;
    });
    // 菁英判定：'auto' 依模板機率、true 強制、false 禁止；
    // 字串視為指定詞綴 id。首領預設不套菁英（除非強制指定）。
    var eliteOpt = opts.elite == null ? 'auto' : opts.elite;
    if (typeof eliteOpt === 'string' && eliteOpt !== 'auto' &&
        RPG.ELITE_AFFIXES[eliteOpt]) {
      RPG.applyEliteAffix(instance, eliteOpt);
    } else if (eliteOpt === true && !instance.isBoss) {
      RPG.applyEliteAffix(instance, RPG.pickEliteAffix(template.family, rng));
    } else if (eliteOpt === 'auto' && !instance.isBoss &&
        rngChance(rng, template.eliteChance)) {
      RPG.applyEliteAffix(instance, RPG.pickEliteAffix(template.family, rng));
    }
    if (isNum(opts.hpFraction)) {
      instance.hp = Math.max(1, Math.round(instance.maxHp * clamp01(opts.hpFraction)));
    }
    return instance;
  };

  // 套用菁英詞綴：改名、放大數值、疊加抗性、記錄光環與命中狀態。
  RPG.applyEliteAffix = function (enemy, affixId) {
    if (!enemy || enemy.elite) return enemy;
    var affix = RPG.ELITE_AFFIXES[affixId];
    if (!affix) return enemy;
    var hpFraction = enemy.maxHp > 0 ? enemy.hp / enemy.maxHp : 1;
    enemy.elite = affixId;
    enemy.eliteName = affix.name;
    enemy.name = affix.name + '・' + enemy.name;
    enemy.maxHp = Math.max(1, Math.round(enemy.maxHp * affix.mods.hpMult));
    enemy.hp = Math.max(1, Math.round(enemy.maxHp * hpFraction));
    enemy.atk = round2(enemy.atk * affix.mods.atkMult);
    enemy.matk = round2(enemy.matk * affix.mods.atkMult);
    enemy.speed = Math.round(clamp(enemy.speed * affix.mods.speedMult, 20, 240));
    enemy.def = round2(enemy.def * (1 + (affix.mods.hpMult - 1) * 0.25));
    enemy.mdef = round2(enemy.mdef * (1 + (affix.mods.hpMult - 1) * 0.25));
    enemy.xpValue = Math.round(enemy.xpValue * (affix.xpMult || 2));
    enemy.goldValue = Math.round(enemy.goldValue * (affix.goldMult || 2));
    enemy.lootBonus = affix.lootBonus || 0;
    if (affix.sizeBonus) enemy.size = clamp(enemy.size + affix.sizeBonus, 1, 3);
    if (affix.resistances) {
      keys(affix.resistances).forEach(function (el) {
        var current = enemy.resistances[el] || 0;
        enemy.resistances[el] = clamp(
          current + affix.resistances[el] * (1 - Math.max(0, current)), -1, 0.9);
      });
    }
    if (affix.onHitStatus) enemy.onHitStatus = deepClone(affix.onHitStatus);
    if (affix.aura) enemy.aura = deepClone(affix.aura);
    if (affixId === 'vampiric') enemy.lifeSteal = 0.25;
    if (affixId === 'berserk') enemy.berserk = true;
    if (affixId === 'mirror') enemy.mirrorTimer = 6;
    return enemy;
  };

  // 移除菁英詞綴（用於測試或特殊事件）：以反向倍率還原。
  RPG.removeEliteAffix = function (enemy) {
    if (!enemy || !enemy.elite) return enemy;
    var affix = RPG.ELITE_AFFIXES[enemy.elite];
    if (!affix) { enemy.elite = null; return enemy; }
    var hpFraction = enemy.maxHp > 0 ? enemy.hp / enemy.maxHp : 1;
    enemy.maxHp = Math.max(1, Math.round(enemy.maxHp / affix.mods.hpMult));
    enemy.hp = Math.max(1, Math.round(enemy.maxHp * hpFraction));
    enemy.atk = round2(enemy.atk / affix.mods.atkMult);
    enemy.matk = round2(enemy.matk / affix.mods.atkMult);
    enemy.speed = Math.round(enemy.speed / affix.mods.speedMult);
    enemy.xpValue = Math.round(enemy.xpValue / (affix.xpMult || 2));
    enemy.goldValue = Math.round(enemy.goldValue / (affix.goldMult || 2));
    var template = resolveTemplate(enemy.templateId);
    if (template) {
      enemy.name = template.name;
      enemy.size = template.size;
      enemy.resistances = deepClone(template.resistances);
    }
    enemy.elite = null;
    delete enemy.eliteName;
    delete enemy.onHitStatus;
    delete enemy.aura;
    delete enemy.lifeSteal;
    delete enemy.berserk;
    enemy.lootBonus = 0;
    return enemy;
  };

  // 依等級與家族篩選可用模板（遭遇與生成表共用）。
  RPG.enemiesForLevel = function (level, family) {
    var lv = clampLevel(level);
    return ENEMY_LIST.filter(function (t) {
      if (family && t.family !== family) return false;
      return lv >= t.levelMin - 3 && lv <= t.levelMax + 6;
    }).map(function (t) { return deepClone(t); });
  };
  RPG.enemiesOfFamily = function (family) {
    return ENEMY_LIST.filter(function (t) { return t.family === family; })
      .map(function (t) { return deepClone(t); });
  };
  RPG.searchEnemies = function (query) {
    var q = String(query || '').trim().toLowerCase();
    if (!q) return ENEMY_LIST.map(function (t) { return deepClone(t); });
    return ENEMY_LIST.filter(function (t) {
      return t.id.toLowerCase().indexOf(q) >= 0 ||
        t.name.indexOf(q) >= 0 ||
        t.desc.indexOf(q) >= 0 ||
        (FAMILIES[t.family] && FAMILIES[t.family].name.indexOf(q) >= 0);
    }).map(function (t) { return deepClone(t); });
  };
  RPG.sortEnemies = function (list, key, descending) {
    var sorted = arr(list).slice();
    var valueOf = function (t) {
      if (key === 'hp') return t.hpBase;
      if (key === 'atk') return t.atkBase;
      if (key === 'level') return t.levelMin;
      if (key === 'xp') return t.xpBase;
      if (key === 'speed') return t.speed;
      return t.name;
    };
    sorted.sort(function (a, b) {
      var va = valueOf(a), vb = valueOf(b);
      var cmp = typeof va === 'string' ? va.localeCompare(vb) : va - vb;
      return descending ? -cmp : cmp;
    });
    return sorted;
  };

  /* ---------------- 掉落 ----------------
     rollEnemyLoot 回傳 {gold, items}。
     items 條目形狀：兄弟模組 RPG.makeItem 存在時為物品實例
     （並保證帶 templateId 與 qty 欄位方便顯示層使用）；
     不存在時為 {templateId, qty} 樁條目，headless 也能跑。
     RPG.generateLoot 若存在，會以 (lootLevel, rng, opts) 呼叫
     取得額外隨機裝備，並與模板掉落表合併。 */

  function makeLootEntry(itemId, qty, level, rng) {
    if (typeof RPG.makeItem === 'function') {
      try {
        var made = RPG.makeItem(itemId, { qty: qty, level: level, rng: rng });
        if (made && typeof made === 'object') {
          if (!made.templateId) made.templateId = itemId;
          if (!isNum(made.qty)) made.qty = qty;
          return made;
        }
      } catch (e) { /* 物品模組異常時退回樁條目 */ }
    }
    return { templateId: itemId, qty: qty };
  }

  function mergeLootEntries(entries) {
    var byId = {};
    var order = [];
    entries.forEach(function (entry) {
      var id = entry.templateId || entry.itemId || entry.id;
      if (!id) return;
      // 已是完整實例（有 uid 或稀有度）的不合併，避免吃掉裝備。
      var isInstance = !!(entry.uid || entry.rarity || entry.stats);
      if (isInstance || !byId[id]) {
        if (!byId[id]) { byId[id] = []; order.push(id); }
        byId[id].push(entry);
      } else {
        byId[id][0].qty = (byId[id][0].qty || 1) + (entry.qty || 1);
      }
    });
    var out = [];
    order.forEach(function (id) {
      byId[id].forEach(function (e) { out.push(e); });
    });
    return out;
  }

  RPG.rollEnemyLoot = function (enemy, rng, opts) {
    opts = obj(opts);
    var rand = resolveRng(rng);
    if (!enemy) return { gold: 0, items: [] };
    var template = resolveTemplate(enemy.templateId || enemy);
    var level = clampLevel(enemy.level || (template && template.levelMin) || 1);
    var lootBonus = clamp(
      (enemy.lootBonus || 0) + (opts.lootBonus || 0) +
      (enemy.elite ? 0.15 : 0) + (enemy.isBoss ? 0.3 : 0), 0, 1.5);
    var goldMult = 1 + (opts.goldBonus || 0);
    var gold = Math.round((isNum(enemy.goldValue) ? enemy.goldValue : 0) *
      rngRange(rand, 0.85, 1.2) * goldMult);
    var entries = [];
    if (template) {
      template.lootTable.forEach(function (drop) {
        var chance = clamp01(drop.chance * (1 + lootBonus));
        if (rngChance(rand, chance)) {
          var qty = rngInt(rand, drop.qty[0], drop.qty[1]);
          // 菁英／首領有機會多掉一份材料。
          if ((enemy.elite || enemy.isBoss) && rngChance(rand, 0.3)) qty += 1;
          entries.push(makeLootEntry(drop.itemId, qty, level, rand));
        }
      });
    }
    // 首領保證掉落：不擲骰、必定入袋。
    if (enemy.isBoss && RPG.BOSSES[enemy.templateId]) {
      RPG.BOSSES[enemy.templateId].lootGuaranteed.forEach(function (itemId) {
        entries.push(makeLootEntry(itemId, 1, level, rand));
      });
    }
    if (Array.isArray(opts.guaranteed)) {
      opts.guaranteed.forEach(function (itemId) {
        entries.push(makeLootEntry(itemId, 1, level, rand));
      });
    }
    // 兄弟模組的通用掉落（隨機裝備）：有才呼叫，沒有就跳過。
    if (typeof RPG.generateLoot === 'function' && opts.skipGenerated !== true) {
      try {
        var generated = RPG.generateLoot(enemy.lootLevel || level, rand, {
          enemy: enemy,
          elite: !!enemy.elite,
          boss: !!enemy.isBoss,
          lootBonus: lootBonus,
          family: enemy.family
        });
        arr(generated).forEach(function (g) {
          if (!g) return;
          if (typeof g === 'string') {
            entries.push(makeLootEntry(g, 1, level, rand));
          } else if (g.templateId || g.itemId || g.id) {
            if (!g.templateId) g.templateId = g.itemId || g.id;
            if (!isNum(g.qty)) g.qty = 1;
            entries.push(g);
          }
        });
      } catch (e) { /* 生成掉落失敗不影響模板掉落 */ }
    }
    return { gold: Math.max(0, gold), items: mergeLootEntries(entries) };
  };

  // 掉落期望值分析：圖鑑與平衡調整用，不實際擲骰。
  RPG.lootExpectation = function (templateOrId, level) {
    var template = resolveTemplate(templateOrId);
    if (!template) return null;
    var gold = RPG.enemyGoldForLevel(template, level || template.levelMin);
    var drops = template.lootTable.map(function (drop) {
      return {
        itemId: drop.itemId,
        chance: drop.chance,
        expectedQty: round3(drop.chance * (drop.qty[0] + drop.qty[1]) / 2)
      };
    });
    return {
      templateId: template.id,
      expectedGold: Math.round((gold[0] + gold[1]) / 2),
      expectedItems: round3(sum(drops, function (d) { return d.expectedQty; })),
      drops: drops,
      guaranteed: RPG.BOSSES[template.id]
        ? RPG.BOSSES[template.id].lootGuaranteed.slice() : []
    };
  };

  // 模擬多次擊殺的掉落統計（平衡驗證與圖鑑「掉率」顯示）。
  RPG.simulateLoot = function (templateId, trials, seed) {
    var template = resolveTemplate(templateId);
    if (!template) return null;
    trials = clamp(int(trials, 1000), 1, 100000);
    var rng = ownMakeRng(seed == null ? templateId : seed);
    var goldTotal = 0;
    var itemCounts = {};
    var emptyKills = 0;
    for (var i = 0; i < trials; i++) {
      var enemy = RPG.spawnEnemy(templateId, {
        level: template.levelMin, rng: rng, elite: false, noVariance: true
      });
      var result = RPG.rollEnemyLoot(enemy, rng, { skipGenerated: true });
      goldTotal += result.gold;
      if (!result.items.length) emptyKills += 1;
      result.items.forEach(function (entry) {
        var id = entry.templateId;
        itemCounts[id] = (itemCounts[id] || 0) + (entry.qty || 1);
      });
    }
    var perItem = {};
    keys(itemCounts).forEach(function (id) {
      perItem[id] = {
        totalQty: itemCounts[id],
        perKill: round3(itemCounts[id] / trials)
      };
    });
    return {
      templateId: templateId, trials: trials,
      avgGold: round2(goldTotal / trials),
      emptyRate: round3(emptyKills / trials),
      items: perItem
    };
  };

  /* ---------------- 生成表與隊伍 ----------------
     spawnTable: [{enemyId, weight, minLevel, maxLevel}] */

  function normalizeSpawnTable(spawnTable, level) {
    return arr(spawnTable).filter(function (entry) {
      if (!entry || !RPG.ENEMIES[entry.enemyId]) return false;
      if (level != null) {
        if (isNum(entry.minLevel) && level < entry.minLevel) return false;
        if (isNum(entry.maxLevel) && level > entry.maxLevel) return false;
      }
      return true;
    }).map(function (entry) {
      return {
        enemyId: entry.enemyId,
        weight: isNum(entry.weight) && entry.weight > 0 ? entry.weight : 1,
        minLevel: entry.minLevel, maxLevel: entry.maxLevel
      };
    });
  }

  RPG.pickSpawn = function (spawnTable, rng, level) {
    var entries = normalizeSpawnTable(spawnTable, level);
    if (!entries.length) return null;
    var picked = rngWeighted(resolveRng(rng), entries);
    return picked ? picked.enemyId : null;
  };

  // 生成表機率分佈（UI 顯示區域生態用）。
  RPG.spawnTableOdds = function (spawnTable, level) {
    var entries = normalizeSpawnTable(spawnTable, level);
    var total = sum(entries, function (e) { return e.weight; });
    return entries.map(function (e) {
      var t = RPG.ENEMIES[e.enemyId];
      return {
        enemyId: e.enemyId, name: t.name, icon: t.icon,
        family: t.family, weight: e.weight,
        chance: total > 0 ? round3(e.weight / total) : 0
      };
    }).sort(function (a, b) { return b.chance - a.chance; });
  };

  // 隊伍站位：依陣形把成員散佈在中心點周圍，避免重疊。
  function formationOffsets(count, formation, rng, spacing) {
    spacing = spacing || 56;
    var offsets = [];
    var i, angle, radius;
    if (formation === 'line') {
      for (i = 0; i < count; i++) {
        offsets.push({ x: (i - (count - 1) / 2) * spacing, y: rngRange(rng, -14, 14) });
      }
    } else if (formation === 'wedge') {
      for (i = 0; i < count; i++) {
        var row = Math.floor(Math.sqrt(i * 2));
        var col = i - row * (row + 1) / 2;
        offsets.push({ x: col * spacing - row * spacing / 2, y: row * spacing * 0.8 });
      }
    } else if (formation === 'ring') {
      for (i = 0; i < count; i++) {
        angle = (i / Math.max(1, count)) * Math.PI * 2;
        radius = count === 1 ? 0 : spacing * (0.9 + count * 0.12);
        offsets.push({ x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
      }
    } else { // cluster：隨機散佈但保持最小間距
      var attempts = 0;
      while (offsets.length < count && attempts < count * 40) {
        attempts += 1;
        angle = rngRange(rng, 0, Math.PI * 2);
        radius = Math.sqrt(rngNext(rng)) * spacing * Math.sqrt(count);
        var candidate = { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
        var ok = offsets.every(function (o) {
          return dist(o.x, o.y, candidate.x, candidate.y) >= spacing * 0.7;
        });
        if (ok || attempts > count * 30) offsets.push(candidate);
      }
    }
    return offsets;
  }
  RPG.formationOffsets = function (count, formation, rng) {
    return formationOffsets(clamp(int(count, 1), 0, 64),
      formation || 'cluster', resolveRng(rng));
  };

  RPG.spawnPack = function (zoneSpawnTable, opts) {
    opts = obj(opts);
    var rng = resolveRng(opts.rng);
    var level = opts.level == null ? null : clampLevel(opts.level);
    var enemyId = opts.enemyId || RPG.pickSpawn(zoneSpawnTable, rng, level);
    if (!enemyId || !RPG.ENEMIES[enemyId]) return [];
    var template = RPG.ENEMIES[enemyId];
    var count = isNum(opts.count) ? clamp(int(opts.count), 1, 32)
      : rngInt(rng, template.packSize[0], template.packSize[1]);
    var spawnLevel = level == null
      ? rngInt(rng, template.levelMin, template.levelMax) : level;
    var cx = isNum(opts.x) ? opts.x : 0;
    var cy = isNum(opts.y) ? opts.y : 0;
    var offsets = formationOffsets(count, opts.formation || 'cluster', rng,
      opts.spacing);
    var pack = [];
    // 隊伍中至多一隻菁英（領隊），其餘強制一般個體。
    var leaderIndex = rngChance(rng, template.eliteChance * 2.5)
      ? rngInt(rng, 0, count - 1) : -1;
    for (var i = 0; i < count; i++) {
      var memberLevel = clampLevel(spawnLevel +
        (i === leaderIndex ? 1 : rngInt(rng, -1, 1)));
      pack.push(RPG.spawnEnemy(enemyId, {
        level: memberLevel, rng: rng,
        elite: i === leaderIndex ? true : false,
        x: cx + offsets[i].x, y: cy + offsets[i].y,
        homeX: cx + offsets[i].x, homeY: cy + offsets[i].y,
        zone: opts.zone
      }));
    }
    pack.forEach(function (member) {
      member.packId = pack[0].uid;
      member.packLeader = member === pack[leaderIndex];
    });
    return pack;
  };

  // 區域生態生成：依生成表在區域內撒佈多個隊伍。
  RPG.populateZone = function (spawnTable, opts) {
    opts = obj(opts);
    var rng = resolveRng(opts.rng);
    var packs = clamp(int(opts.packs, 6), 1, 64);
    var width = opts.width || 1600;
    var height = opts.height || 1200;
    var margin = opts.margin == null ? 120 : opts.margin;
    var enemies = [];
    var placed = [];
    for (var p = 0; p < packs; p++) {
      var cx = 0, cy = 0, tries = 0;
      do {
        cx = rngRange(rng, margin, Math.max(margin + 1, width - margin));
        cy = rngRange(rng, margin, Math.max(margin + 1, height - margin));
        tries += 1;
      } while (tries < 24 && placed.some(function (spot) {
        return dist(spot.x, spot.y, cx, cy) < (opts.minPackDistance || 240);
      }));
      placed.push({ x: cx, y: cy });
      var pack = RPG.spawnPack(spawnTable, {
        level: opts.level, rng: rng, x: cx, y: cy, zone: opts.zone
      });
      pack.forEach(function (e) { enemies.push(e); });
    }
    return enemies;
  };

  // 依主題快速組一張生成表（地城樓層／野外區域用）。
  RPG.spawnTableForTheme = function (theme, level) {
    var lv = clampLevel(level || 1);
    var pool = RPG.enemiesForLevel(lv, theme === 'mixed' ? null : theme)
      .filter(function (t) { return !t.isBoss; });
    if (!pool.length) pool = RPG.enemiesForLevel(lv, null)
      .filter(function (t) { return !t.isBoss; });
    return pool.map(function (t) {
      var center = (t.levelMin + t.levelMax) / 2;
      var distance = Math.abs(lv - center);
      var weight = Math.max(1, Math.round(30 - distance * 2.2));
      if (t.packSize[1] >= 4) weight = Math.round(weight * 0.7);
      return {
        enemyId: t.id, weight: weight,
        minLevel: Math.max(1, t.levelMin - 3),
        maxLevel: t.levelMax + 6
      };
    });
  };

  /* ---------------- 戰鬥結算 ---------------- */

  // 抗性查詢：模板表 + 弱點 + 元素相剋，夾在 [-1, 0.9]。
  RPG.enemyResistance = function (enemy, element) {
    if (!enemy || !element) return 0;
    var resist = 0;
    if (enemy.resistances && isNum(enemy.resistances[element])) {
      resist = enemy.resistances[element];
    }
    if (arr(enemy.weaknesses).indexOf(element) >= 0 && resist > -0.35) {
      resist = -0.35;
    }
    // 元素相剋：攻擊元素剋制敵人家族屬性時額外易傷。
    var familyElement = {
      plant: 'nature', aquatic: 'water', elemental: 'arcane',
      undead: 'shadow', demon: 'fire', dragon: 'fire'
    }[enemy.family];
    if (familyElement && RPG.elementCounters(element, familyElement)) {
      resist -= 0.12;
    }
    return clamp(resist, -1, 0.9);
  };

  // 防禦減傷：damage * 100 / (100 + def * k)，永遠至少造成 1 點。
  RPG.mitigateDamage = function (rawDamage, defense, penetration) {
    var def = Math.max(0, (defense || 0) * (1 - clamp01(penetration || 0)));
    var mitigated = rawDamage * 100 / (100 + def * 3.2);
    return Math.max(rawDamage > 0 ? 1 : 0, mitigated);
  };

  /* 計算一次命中敵人的傷害（不實際扣血）。
     hit: {amount, element, kind:'physical'|'magical', crit,
           critMult, penetration, sourceLevel} */
  RPG.computeDamageToEnemy = function (enemy, hit) {
    hit = obj(hit);
    if (!enemy) return { damage: 0, resisted: 0, crit: false, element: 'physical' };
    var element = hit.element || 'physical';
    var kind = hit.kind || (element === 'physical' ? 'physical' : 'magical');
    var amount = Math.max(0, hit.amount || 0);
    var defense = kind === 'physical' ? enemy.def : enemy.mdef;
    // 破甲狀態降低有效防禦。
    var armorBreak = RPG.statusPotency(enemy, 'armorBreak');
    if (armorBreak > 0) defense *= Math.max(0.2, 1 - armorBreak);
    var afterDef = RPG.mitigateDamage(amount, defense, hit.penetration);
    var resistance = RPG.enemyResistance(enemy, element);
    var afterResist = afterDef * (1 - resistance);
    var mark = RPG.statusPotency(enemy, 'mark');
    if (mark > 0) afterResist *= 1 + mark;
    var curse = RPG.statusPotency(enemy, 'curse');
    if (curse > 0) afterResist *= 1 + curse * 0.5;
    var crit = !!hit.crit;
    if (crit) afterResist *= hit.critMult || 1.6;
    // 等級壓制：來源等級遠低於敵人時傷害衰減，反之小幅加成。
    if (isNum(hit.sourceLevel)) {
      var diff = hit.sourceLevel - enemy.level;
      if (diff < -3) afterResist *= Math.max(0.35, 1 + (diff + 3) * 0.07);
      else if (diff > 5) afterResist *= 1 + Math.min(0.25, (diff - 5) * 0.02);
    }
    return {
      damage: Math.max(amount > 0 ? 1 : 0, Math.round(afterResist)),
      rawDamage: Math.round(amount),
      afterDefense: round2(afterDef),
      resistance: round3(resistance),
      resisted: Math.round(afterDef - afterDef * (1 - resistance)),
      weaknessHit: resistance < -0.1,
      crit: crit,
      element: element,
      kind: kind
    };
  };

  /* 對敵人造成傷害並處理死亡／仇恨／狀態觸發。
     回傳 {damage, killed, hp, maxHp, reflected, healed} */
  RPG.damageEnemy = function (enemy, hit, rng) {
    if (!enemy || enemy.state === 'dead' || enemy.hp <= 0) {
      return { damage: 0, killed: false, hp: 0, alreadyDead: true };
    }
    var result = RPG.computeDamageToEnemy(enemy, hit);
    var shield = RPG.findStatus(enemy, 'shield');
    var absorbed = 0;
    if (shield && shield.potency > 0 && result.damage > 0) {
      absorbed = Math.min(shield.potency, result.damage);
      shield.potency -= absorbed;
      result.damage -= absorbed;
      if (shield.potency <= 0) RPG.removeStatus(enemy, 'shield');
    }
    enemy.hp = Math.max(0, enemy.hp - result.damage);
    if (hit && hit.sourceId) {
      enemy.lastAttackerId = hit.sourceId;
      RPG.addThreat(enemy, hit.sourceId, result.damage * 1.0 +
        (result.crit ? result.damage * 0.5 : 0));
      if (enemy.state === 'idle' || enemy.state === 'patrol') {
        enemy.state = 'chase';
        enemy.targetId = hit.sourceId;
      }
    }
    // 荊棘反彈
    var reflected = 0;
    if (enemy.aura && enemy.aura.reflect && hit && hit.kind !== 'magical' &&
        (hit.range == null || hit.range <= 80)) {
      reflected = Math.round(result.damage * enemy.aura.reflect);
    }
    var killed = enemy.hp <= 0;
    if (killed) {
      enemy.state = 'dead';
      enemy.targetId = null;
      enemy.castState = null;
    } else if (enemy.berserk) {
      // 狂戰詞綴：血量越低攻擊越高（即時重算加成倍率）。
      var missing = 1 - enemy.hp / enemy.maxHp;
      enemy.berserkMult = round3(1 + missing * 0.9);
    }
    result.killed = killed;
    result.hp = enemy.hp;
    result.maxHp = enemy.maxHp;
    result.absorbed = absorbed;
    result.reflected = reflected;
    return result;
  };

  RPG.healEnemy = function (enemy, amount) {
    if (!enemy || enemy.state === 'dead') return 0;
    var before = enemy.hp;
    enemy.hp = clamp(enemy.hp + Math.max(0, amount || 0), 0, enemy.maxHp);
    return Math.round(enemy.hp - before);
  };

  /* ---------------- 狀態效果 ---------------- */

  RPG.findStatus = function (enemy, status) {
    if (!enemy) return null;
    var found = null;
    arr(enemy.statusEffects).forEach(function (s) {
      if ((s.status === status || s.id === status) && !found) found = s;
    });
    return found;
  };
  RPG.hasStatus = function (enemy, status) {
    return !!RPG.findStatus(enemy, status);
  };
  RPG.statusPotency = function (enemy, status) {
    var total = 0;
    arr(enemy && enemy.statusEffects).forEach(function (s) {
      if (s.status === status || s.id === status) total += (s.potency || 0) * (s.stacks || 1);
    });
    return total;
  };
  RPG.removeStatus = function (enemy, status) {
    if (!enemy) return false;
    var before = enemy.statusEffects.length;
    enemy.statusEffects = enemy.statusEffects.filter(function (s) {
      return s.status !== status && s.id !== status;
    });
    return enemy.statusEffects.length !== before;
  };
  RPG.clearStatuses = function (enemy, kind) {
    if (!enemy) return 0;
    var before = enemy.statusEffects.length;
    if (!kind) {
      enemy.statusEffects = [];
    } else {
      enemy.statusEffects = enemy.statusEffects.filter(function (s) {
        var def = STATUS_DEFS[s.status || s.id];
        return !def || def.kind !== kind;
      });
    }
    return before - enemy.statusEffects.length;
  };

  /* 施加狀態：處理免疫（抗性 >= 0.85 對應元素）、疊層與刷新。
     effect: {status, chance, duration, potency} */
  RPG.applyStatusToEnemy = function (enemy, effect, rng) {
    if (!enemy || !effect || enemy.state === 'dead') {
      return { applied: false, reason: 'invalid' };
    }
    var def = STATUS_DEFS[effect.status];
    if (!def) return { applied: false, reason: 'unknown_status' };
    var rand = resolveRng(rng);
    var chance = effect.chance == null ? 1 : effect.chance;
    // 對應元素抗性降低狀態命中率；弱點則提高。
    var resistance = RPG.enemyResistance(enemy, def.element);
    var effectiveChance = clamp01(chance * (1 - resistance * 0.8));
    if (resistance >= 0.85 && def.kind !== 'buff' && def.kind !== 'shield') {
      return { applied: false, reason: 'immune', chance: 0 };
    }
    // 家族特性免疫
    var fam = FAMILIES[enemy.family];
    if (fam && fam.traits.indexOf('fearless') >= 0 && effect.status === 'fear') {
      return { applied: false, reason: 'fearless', chance: 0 };
    }
    if (fam && fam.traits.indexOf('poisonImmune') >= 0 &&
        effect.status === 'poison') {
      return { applied: false, reason: 'poison_immune', chance: 0 };
    }
    if (enemy.isBoss && (def.kind === 'stun' || def.kind === 'root' ||
        def.kind === 'fear')) {
      effectiveChance *= 0.35; // 首領控制抗性
    }
    if (!rngChance(rand, effectiveChance)) {
      return { applied: false, reason: 'resisted', chance: round3(effectiveChance) };
    }
    var duration = Math.max(0.1, effect.duration || 3);
    if (enemy.isBoss && (def.kind === 'stun' || def.kind === 'freeze')) {
      duration *= 0.5;
    }
    var existing = RPG.findStatus(enemy, effect.status);
    if (existing) {
      if (def.stackable && (existing.stacks || 1) < def.maxStacks) {
        existing.stacks = (existing.stacks || 1) + 1;
      }
      existing.remaining = Math.max(existing.remaining, duration);
      existing.potency = Math.max(existing.potency || 0, effect.potency || 0);
      return { applied: true, stacked: true, stacks: existing.stacks,
        status: effect.status, duration: duration };
    }
    enemy.statusEffects.push({
      status: effect.status,
      remaining: duration,
      duration: duration,
      potency: effect.potency || 0,
      stacks: 1,
      tickTimer: 0,
      sourceId: effect.sourceId || null
    });
    return { applied: true, stacked: false, stacks: 1,
      status: effect.status, duration: duration };
  };

  /* 狀態 tick：持續傷害／治療每秒結算，過期移除。
     回傳事件陣列供 UI 顯示浮動數字。 */
  RPG.tickStatuses = function (enemy, dt) {
    var events = [];
    if (!enemy || enemy.state === 'dead' || !(dt > 0)) return events;
    var remaining = [];
    enemy.statusEffects.forEach(function (s) {
      var sid = s.status || s.id;
      var def = STATUS_DEFS[sid];
      if (!def && RPG.STATUS_EFFECTS && RPG.STATUS_EFFECTS[sid]) {
        var cdef = RPG.STATUS_EFFECTS[sid];
        def = { kind: cdef.type, icon: cdef.icon, element: cdef.element,
          coreDamagePerTick: cdef.damagePerTick, coreHealPerTick: cdef.healPerTick };
      }
      s.remaining -= dt;
      s.tickTimer = (s.tickTimer || 0) + dt;
      if (def && s.tickTimer >= 1) {
        var ticks = Math.floor(s.tickTimer);
        s.tickTimer -= ticks;
        if (def.kind === 'dot') {
          var perTick = def.coreDamagePerTick != null
            ? def.coreDamagePerTick * (s.potency || 1)
            : (s.potency || 1);
          var dmg = Math.max(1, Math.round(
            perTick * (s.stacks || 1) * ticks *
            (1 - RPG.enemyResistance(enemy, def.element))));
          enemy.hp = Math.max(0, enemy.hp - dmg);
          events.push({ type: 'dot', status: sid, amount: dmg,
            icon: def.icon });
        } else if (def.kind === 'hot') {
          var healed = RPG.healEnemy(enemy,
            (s.potency || 1) * (s.stacks || 1) * ticks);
          if (healed > 0) {
            events.push({ type: 'hot', status: sid, amount: healed,
              icon: def.icon });
          }
        }
      }
      if (s.remaining > 0 && enemy.hp > 0) {
        remaining.push(s);
      } else {
        events.push({ type: 'expire', status: sid,
          icon: def ? def.icon : '' });
      }
    });
    enemy.statusEffects = remaining;
    if (enemy.hp <= 0 && enemy.state !== 'dead') {
      enemy.state = 'dead';
      enemy.targetId = null;
      events.push({ type: 'death', cause: 'status' });
    }
    return events;
  };

  // 狀態對行動能力的影響彙總（AI 與移動共用）。
  RPG.enemyActionModifiers = function (enemy) {
    var mods = {
      speedMult: 1, atkMult: 1, canMove: true, canAttack: true,
      canCast: true, feared: false, silenced: false
    };
    if (!enemy) return mods;
    arr(enemy.statusEffects).forEach(function (s) {
      var def = STATUS_DEFS[s.status];
      if (!def) return;
      if (def.kind === 'stun') { mods.canMove = false; mods.canAttack = false; mods.canCast = false; }
      if (def.kind === 'root') mods.canMove = false;
      if (def.kind === 'slow') mods.speedMult *= Math.max(0.25, 1 - (s.potency || 0.3));
      if (s.status === 'chill') mods.speedMult *= Math.max(0.3, 1 - (s.potency || 0.35));
      if (s.status === 'haste') mods.speedMult *= 1 + (s.potency || 0.25);
      if (s.status === 'enrage') mods.atkMult *= 1 + (s.potency || 0.3);
      if (s.status === 'weaken') mods.atkMult *= Math.max(0.3, 1 - (s.potency || 0.2));
      if (s.status === 'fear') { mods.feared = true; mods.canAttack = false; mods.canCast = false; }
      if (s.status === 'silence') { mods.silenced = true; mods.canCast = false; }
    });
    if (enemy.berserkMult) mods.atkMult *= enemy.berserkMult;
    if (enemy.phaseAtkMult) mods.atkMult *= enemy.phaseAtkMult;
    if (enemy.phaseSpeedMult) mods.speedMult *= enemy.phaseSpeedMult;
    mods.speedMult = round3(clamp(mods.speedMult, 0.1, 2.5));
    mods.atkMult = round3(clamp(mods.atkMult, 0.1, 4));
    return mods;
  };

  RPG.effectiveAtk = function (enemy) {
    if (!enemy) return 0;
    return round2(enemy.atk * RPG.enemyActionModifiers(enemy).atkMult);
  };
  RPG.effectiveSpeed = function (enemy) {
    if (!enemy) return 0;
    var mods = RPG.enemyActionModifiers(enemy);
    if (!mods.canMove) return 0;
    return Math.round(enemy.speed * mods.speedMult);
  };

  /* ---------------- 仇恨表 ---------------- */

  RPG.addThreat = function (enemy, targetId, amount) {
    if (!enemy || !targetId) return 0;
    enemy.threatTable = enemy.threatTable || {};
    enemy.threatTable[targetId] = Math.max(0,
      (enemy.threatTable[targetId] || 0) + (amount || 0));
    return enemy.threatTable[targetId];
  };
  RPG.threatOf = function (enemy, targetId) {
    return enemy && enemy.threatTable ? (enemy.threatTable[targetId] || 0) : 0;
  };
  RPG.topThreatTarget = function (enemy) {
    if (!enemy || !enemy.threatTable) return null;
    var best = null, bestValue = 0;
    keys(enemy.threatTable).forEach(function (id) {
      if (enemy.threatTable[id] > bestValue) {
        bestValue = enemy.threatTable[id];
        best = id;
      }
    });
    return best;
  };
  // 仇恨衰減與目標切換遲滯：避免目標在兩人之間抖動。
  RPG.decayThreat = function (enemy, dt, rate) {
    if (!enemy || !enemy.threatTable) return;
    var factor = Math.pow(1 - clamp01(rate == null ? 0.02 : rate), dt || 1);
    keys(enemy.threatTable).forEach(function (id) {
      enemy.threatTable[id] *= factor;
      if (enemy.threatTable[id] < 0.5) delete enemy.threatTable[id];
    });
  };
  RPG.pickTargetByThreat = function (enemy, candidates) {
    if (!enemy) return null;
    var alive = arr(candidates).filter(function (c) {
      return c && c.hp > 0 && c.state !== 'dead';
    });
    if (!alive.length) return null;
    var scored = alive.map(function (c) {
      var threat = RPG.threatOf(enemy, c.uid || c.id);
      var distance = dist(enemy.x, enemy.y, c.x || 0, c.y || 0);
      var proximity = Math.max(0, 300 - distance) * 0.05;
      var lowHpBonus = c.maxHp ? (1 - c.hp / c.maxHp) * 12 : 0;
      var currentBonus = enemy.targetId === (c.uid || c.id) ? 25 : 0;
      return { candidate: c, score: threat + proximity + lowHpBonus + currentBonus };
    }).sort(function (a, b) { return b.score - a.score; });
    return scored[0].candidate;
  };

  /* ---------------- AI 決策 ----------------
     decideEnemyAction 是純決策函式：輸入敵人與世界快照，
     輸出意圖 {action, targetId, moveTo, abilityId, reason}，
     不直接改座標；tickEnemy 再負責執行。方便測試與重播。 */

  function hpFraction(enemy) {
    return enemy && enemy.maxHp > 0 ? clamp01(enemy.hp / enemy.maxHp) : 0;
  }
  RPG.enemyHpFraction = hpFraction;

  RPG.canAggro = function (enemy, target) {
    if (!enemy || !target || enemy.state === 'dead') return false;
    var profile = AI_PROFILES[enemy.ai] || AI_PROFILES.aggressive;
    if (profile.aggroMult === 0) return false;
    var range = enemy.aggroRange * profile.aggroMult;
    // 潛行目標更難被發現；飛行敵人視野較遠。
    if (target.stealthed) range *= 0.45;
    if (enemy.flying) range *= 1.2;
    return dist(enemy.x, enemy.y, target.x || 0, target.y || 0) <= range;
  };

  RPG.isLeashed = function (enemy) {
    if (!enemy) return false;
    return dist(enemy.x, enemy.y, enemy.homeX, enemy.homeY) > enemy.leashRange;
  };

  RPG.shouldFlee = function (enemy, target) {
    if (!enemy || enemy.isBoss) return false;
    var profile = AI_PROFILES[enemy.ai] || AI_PROFILES.aggressive;
    if (profile.fleeBelow <= 0) return false;
    if (hpFraction(enemy) > profile.fleeBelow) return false;
    // 身邊盟友多時不逃（群體壯膽），由呼叫端傳入 allyCount。
    if (target && target.allyCount >= 3) return false;
    return true;
  };

  /* 技能選擇評分：依距離、冷卻、目標狀態、自身血量與
     盟友狀況給每個可用技能打分，取最高分者。
     context: {distance, targetHpFraction, allyCount,
               lowestAllyHpFraction, enemiesInRadius, rng} */
  RPG.scoreAbility = function (enemy, ability, context) {
    context = obj(context);
    if (!enemy || !ability) return -Infinity;
    var cooldown = enemy.cooldowns ? (enemy.cooldowns[ability.id] || 0) : 0;
    if (cooldown > 0) return -Infinity;
    var mods = RPG.enemyActionModifiers(enemy);
    if (!mods.canAttack) return -Infinity;
    if (mods.silenced && (ability.type === 'aoe' || ability.type === 'summon' ||
        ability.type === 'heal' || ability.type === 'buff' ||
        ability.type === 'debuff' || ability.type === 'breath')) {
      return -Infinity;
    }
    var distance = isNum(context.distance) ? context.distance : 0;
    var score = ability.power * 10;
    // 距離適配：超出射程不可用；剛好在射程內加分。
    var effectiveRange = ability.range > 0 ? ability.range : ability.radius;
    if (effectiveRange > 0 && distance > effectiveRange + 24) return -Infinity;
    if (ability.type === 'melee' && distance > ability.range + 10) {
      return -Infinity;
    }
    if (ability.type === 'charge') {
      if (distance < 90) score -= 18; // 太近不值得衝鋒
      else if (distance > 160) score += 14;
    }
    if (ability.type === 'aoe' || ability.type === 'breath') {
      var clustered = context.enemiesInRadius || 1;
      score += (clustered - 1) * 16;
      if (ability.radius > 0 && distance > ability.radius &&
          ability.range === 0) score -= 22;
    }
    if (ability.type === 'heal') {
      var lowest = isNum(context.lowestAllyHpFraction)
        ? context.lowestAllyHpFraction : hpFraction(enemy);
      if (lowest > 0.82) return -Infinity; // 沒人需要治療
      score += (1 - lowest) * 46;
      if (ability.radius > 0) score += (context.allyCount || 1) * 5;
    }
    if (ability.type === 'buff') {
      if (ability.id === 'enrage_self' && hpFraction(enemy) > 0.45) {
        return -Infinity;
      }
      if (RPG.hasStatus(enemy, 'enrage') && ability.id === 'enrage_self') {
        return -Infinity;
      }
      score += 10 + (context.allyCount || 0) * 4;
    }
    if (ability.type === 'summon') {
      if ((context.allyCount || 0) >= 6) score -= 30;
      else score += 20;
      if (hpFraction(enemy) < 0.5) score += 12;
    }
    if (ability.type === 'debuff') {
      score += 12;
      if (isNum(context.targetHpFraction) && context.targetHpFraction < 0.25) {
        score -= 14; // 目標快死了，不必再上 debuff
      }
    }
    if (ability.type === 'trap') {
      score += distance > 120 ? 10 : -8;
    }
    // 控制效果在目標未受控時更有價值。
    ability.effects.forEach(function (effect) {
      var def = STATUS_DEFS[effect.status];
      if (def && (def.kind === 'stun' || def.kind === 'root' ||
          def.kind === 'fear')) {
        score += 9 * effect.chance;
      } else if (def && def.kind === 'dot') {
        score += 5 * effect.chance;
      }
    });
    // 施法時間越長越容易被打斷，近身時扣分。
    if (ability.castTime > 0.8 && distance < 90) score -= 10;
    // 冷卻長的技能保留給關鍵時刻：血量高時略降優先。
    if (ability.cooldown >= 14 && hpFraction(enemy) > 0.8 &&
        ability.type !== 'summon') {
      score -= 6;
    }
    return round2(score);
  };

  RPG.chooseAbility = function (enemy, context) {
    context = obj(context);
    if (!enemy) return null;
    var rng = resolveRng(context.rng);
    var scored = [];
    arr(enemy.abilities).forEach(function (id) {
      var ability = RPG.ENEMY_ABILITIES[id];
      if (!ability) return;
      var score = RPG.scoreAbility(enemy, ability, context);
      if (score > -Infinity) {
        // 加入小幅隨機抖動，避免行為完全可預測。
        scored.push({ ability: ability, score: score + rngRange(rng, 0, 4) });
      }
    });
    if (!scored.length) return null;
    scored.sort(function (a, b) { return b.score - a.score; });
    return {
      abilityId: scored[0].ability.id,
      ability: deepClone(scored[0].ability),
      score: round2(scored[0].score),
      alternatives: scored.slice(1, 4).map(function (s) {
        return { abilityId: s.ability.id, score: round2(s.score) };
      })
    };
  };

  // 巡邏目標：在家附近環形區域隨機取點。
  RPG.nextPatrolPoint = function (enemy, rng) {
    var rand = resolveRng(rng);
    var radius = rngRange(rand, 60, Math.max(80, enemy.leashRange * 0.35));
    var angle = rngRange(rand, 0, Math.PI * 2);
    return {
      x: enemy.homeX + Math.cos(angle) * radius,
      y: enemy.homeY + Math.sin(angle) * radius
    };
  };

  /* 主決策：world = {targets:[{uid/id,x,y,hp,maxHp,...}],
     allies:[enemy...], rng, dt} */
  RPG.decideEnemyAction = function (enemy, world) {
    world = obj(world);
    if (!enemy || enemy.state === 'dead' || enemy.hp <= 0) {
      return { action: 'dead', reason: '已死亡' };
    }
    var rng = resolveRng(world.rng);
    var mods = RPG.enemyActionModifiers(enemy);
    var targets = arr(world.targets).filter(function (t) {
      return t && t.hp > 0 && t.state !== 'dead';
    });
    var allies = arr(world.allies).filter(function (a) {
      return a && a !== enemy && a.hp > 0 && a.state !== 'dead';
    });
    if (!mods.canMove && !mods.canAttack) {
      return { action: 'stunned', reason: '受控制狀態影響無法行動' };
    }
    if (mods.feared) {
      var threat = targets[0];
      var fleeAngle = threat
        ? angleTo(threat.x || 0, threat.y || 0, enemy.x, enemy.y)
        : rngRange(rng, 0, Math.PI * 2);
      return {
        action: 'flee', reason: '恐懼中四處逃竄',
        moveTo: {
          x: enemy.x + Math.cos(fleeAngle) * 220,
          y: enemy.y + Math.sin(fleeAngle) * 220
        }
      };
    }
    // 牽引範圍：離家太遠就放棄追擊回家（首領不牽引）。
    if (!enemy.isBoss && RPG.isLeashed(enemy) &&
        enemy.state !== 'idle') {
      return {
        action: 'return', reason: '超出牽引範圍，返回巢穴',
        moveTo: { x: enemy.homeX, y: enemy.homeY }
      };
    }
    var target = null;
    if (enemy.targetId) {
      targets.forEach(function (t) {
        if ((t.uid || t.id) === enemy.targetId) target = t;
      });
    }
    if (!target) {
      var aggroCandidates = targets.filter(function (t) {
        return RPG.canAggro(enemy, t) ||
          RPG.threatOf(enemy, t.uid || t.id) > 0;
      });
      if (aggroCandidates.length) {
        target = RPG.pickTargetByThreat(enemy, aggroCandidates);
      }
    }
    if (!target) {
      if (enemy.ai === 'patrol' || enemy.ai === 'boss') {
        return { action: 'patrol', reason: '巡邏中',
          moveTo: enemy.patrolTarget || RPG.nextPatrolPoint(enemy, rng) };
      }
      return { action: 'idle', reason: '待機',
        moveTo: { x: enemy.homeX, y: enemy.homeY } };
    }
    var targetId = target.uid || target.id;
    var distance = dist(enemy.x, enemy.y, target.x || 0, target.y || 0);
    if (RPG.shouldFlee(enemy, { allyCount: allies.length })) {
      var away = angleTo(target.x || 0, target.y || 0, enemy.x, enemy.y);
      return {
        action: 'flee', targetId: targetId, reason: '血量過低，逃跑',
        moveTo: {
          x: enemy.x + Math.cos(away) * 300,
          y: enemy.y + Math.sin(away) * 300
        }
      };
    }
    var lowestAlly = allies.concat([enemy]).reduce(function (min, a) {
      return Math.min(min, hpFraction(a));
    }, 1);
    var choice = RPG.chooseAbility(enemy, {
      distance: distance,
      targetHpFraction: target.maxHp ? target.hp / target.maxHp : 1,
      allyCount: allies.length,
      lowestAllyHpFraction: lowestAlly,
      enemiesInRadius: targets.filter(function (t) {
        return dist(enemy.x, enemy.y, t.x || 0, t.y || 0) <= 150;
      }).length,
      rng: rng
    });
    var profile = AI_PROFILES[enemy.ai] || AI_PROFILES.aggressive;
    var keepDistance = profile.keepDistance || 0;
    if (choice && choice.score > 4) {
      var ability = choice.ability;
      var inRange = ability.range === 0
        ? distance <= Math.max(ability.radius, enemy.attackRange)
        : distance <= ability.range;
      if (inRange && mods.canAttack) {
        return {
          action: ability.castTime > 0.25 ? 'cast' : 'attack',
          targetId: targetId, abilityId: ability.id,
          reason: '施放「' + ability.name + '」',
          score: choice.score
        };
      }
    }
    if (distance <= enemy.attackRange && mods.canAttack) {
      if (keepDistance && distance < keepDistance * 0.55) {
        var back = angleTo(target.x || 0, target.y || 0, enemy.x, enemy.y);
        return {
          action: 'retreat', targetId: targetId,
          reason: '被近身，後撤拉開距離',
          moveTo: {
            x: enemy.x + Math.cos(back) * 160,
            y: enemy.y + Math.sin(back) * 160
          }
        };
      }
      return { action: 'attack', targetId: targetId,
        abilityId: null, reason: '普通攻擊' };
    }
    // 移動意圖：遠程／施法保持距離，近戰貼近目標。
    var desired = keepDistance
      ? Math.min(keepDistance, enemy.attackRange * 0.9)
      : Math.max(24, enemy.attackRange * 0.8);
    if (distance > desired + 12) {
      return { action: 'chase', targetId: targetId, reason: '追擊目標',
        moveTo: { x: target.x || 0, y: target.y || 0 } };
    }
    if (keepDistance && distance < desired - 40) {
      var retreatAngle = angleTo(target.x || 0, target.y || 0, enemy.x, enemy.y);
      return { action: 'retreat', targetId: targetId, reason: '保持射程距離',
        moveTo: {
          x: enemy.x + Math.cos(retreatAngle) * 140,
          y: enemy.y + Math.sin(retreatAngle) * 140
        } };
    }
    return { action: 'attack', targetId: targetId,
      abilityId: null, reason: '在射程內攻擊' };
  };

  /* ---------------- 預警幾何 ----------------
     telegraph 判定：點是否落在圓／錐／直線預警內。
     origin {x,y}, facing 弧度, ability 含 radius/range。 */

  RPG.pointInTelegraph = function (point, origin, facing, ability) {
    if (!point || !origin || !ability) return false;
    var shape = ability.telegraph ? ability.telegraph.shape : 'circle';
    var dx = point.x - origin.x;
    var dy = point.y - origin.y;
    var distance = Math.sqrt(dx * dx + dy * dy);
    if (shape === 'circle') {
      var center = ability.range > 0 && ability.targetPoint
        ? ability.targetPoint : origin;
      return dist(point.x, point.y, center.x, center.y) <=
        (ability.radius || 60);
    }
    if (shape === 'cone') {
      var range = ability.range || ability.radius || 200;
      if (distance > range) return false;
      if (distance < 1) return true;
      var halfAngle = Math.atan2(ability.radius || 80, range);
      return Math.abs(angleDiff(Math.atan2(dy, dx), facing || 0)) <= halfAngle;
    }
    if (shape === 'line') {
      var length = ability.range || 300;
      var width = (ability.radius || 40) / 2;
      var along = dx * Math.cos(facing || 0) + dy * Math.sin(facing || 0);
      var across = -dx * Math.sin(facing || 0) + dy * Math.cos(facing || 0);
      return along >= 0 && along <= length && Math.abs(across) <= width;
    }
    return false;
  };

  RPG.telegraphArea = function (ability) {
    if (!ability) return 0;
    var shape = ability.telegraph ? ability.telegraph.shape : 'circle';
    if (shape === 'circle') {
      var r = ability.radius || 60;
      return Math.round(Math.PI * r * r);
    }
    if (shape === 'cone') {
      var range = ability.range || 200;
      var half = Math.atan2(ability.radius || 80, range);
      return Math.round(half * range * range);
    }
    return Math.round((ability.range || 300) * (ability.radius || 40));
  };

  /* ---------------- 移動轉向 ----------------
     steering：seek / flee / arrive / separation / wander，
     回傳速度向量，tickEnemy 據此積分座標。 */

  RPG.steerSeek = function (enemy, targetPoint, speedScale) {
    var speed = RPG.effectiveSpeed(enemy) * (speedScale || 1);
    var dx = targetPoint.x - enemy.x;
    var dy = targetPoint.y - enemy.y;
    var d = Math.sqrt(dx * dx + dy * dy);
    if (d < 1) return { vx: 0, vy: 0, distance: d, arrived: true };
    return { vx: dx / d * speed, vy: dy / d * speed,
      distance: d, arrived: false };
  };
  RPG.steerArrive = function (enemy, targetPoint, slowRadius) {
    var d = dist(enemy.x, enemy.y, targetPoint.x, targetPoint.y);
    var scale = d < (slowRadius || 60)
      ? Math.max(0.15, d / (slowRadius || 60)) : 1;
    var result = RPG.steerSeek(enemy, targetPoint, scale);
    result.arrived = d < 8;
    return result;
  };
  RPG.steerFlee = function (enemy, threatPoint, panicRadius) {
    var d = dist(enemy.x, enemy.y, threatPoint.x, threatPoint.y);
    if (panicRadius && d > panicRadius) {
      return { vx: 0, vy: 0, distance: d, arrived: false };
    }
    var away = {
      x: enemy.x + (enemy.x - threatPoint.x),
      y: enemy.y + (enemy.y - threatPoint.y)
    };
    return RPG.steerSeek(enemy, away, 1.15);
  };
  // 分離力：避免隊伍成員互相重疊。
  RPG.steerSeparation = function (enemy, neighbors, minDistance) {
    var fx = 0, fy = 0;
    var min = minDistance || 42;
    arr(neighbors).forEach(function (other) {
      if (!other || other === enemy || other.state === 'dead') return;
      var d = dist(enemy.x, enemy.y, other.x, other.y);
      if (d > 0 && d < min) {
        var push = (min - d) / min;
        fx += (enemy.x - other.x) / d * push;
        fy += (enemy.y - other.y) / d * push;
      }
    });
    var speed = RPG.effectiveSpeed(enemy);
    return { vx: fx * speed * 0.7, vy: fy * speed * 0.7 };
  };
  RPG.steerWander = function (enemy, rng, dt) {
    var rand = resolveRng(rng);
    enemy.wanderAngle = (enemy.wanderAngle || enemy.facing || 0) +
      rngRange(rand, -1.4, 1.4) * (dt || 1);
    var speed = RPG.effectiveSpeed(enemy) * 0.45;
    return {
      vx: Math.cos(enemy.wanderAngle) * speed,
      vy: Math.sin(enemy.wanderAngle) * speed
    };
  };
  // 環繞目標走位（遠程敵人邊打邊繞，避免站樁）。
  RPG.steerOrbit = function (enemy, center, desiredRadius, direction) {
    var d = dist(enemy.x, enemy.y, center.x, center.y) || 1;
    var radialX = (enemy.x - center.x) / d;
    var radialY = (enemy.y - center.y) / d;
    var tangentX = -radialY * (direction || 1);
    var tangentY = radialX * (direction || 1);
    var radialCorrection = clamp((d - desiredRadius) / 60, -1, 1);
    var speed = RPG.effectiveSpeed(enemy);
    return {
      vx: (tangentX * 0.8 - radialX * radialCorrection) * speed,
      vy: (tangentY * 0.8 - radialY * radialCorrection) * speed
    };
  };

  /* ---------------- 首領階段 ---------------- */

  // 目前應處階段定義（血量比例低於門檻的最後一個階段）。
  RPG.bossPhaseFor = function (enemy) {
    if (!enemy || !enemy.isBoss) return null;
    var def = RPG.BOSSES[enemy.templateId];
    if (!def) return null;
    var fraction = hpFraction(enemy);
    var current = null;
    var currentIndex = -1;
    def.phases.forEach(function (p, index) {
      if (fraction <= p.hpBelow) { current = p; currentIndex = index; }
    });
    if (!current) return null;
    var result = deepClone(current);
    result.index = currentIndex;
    result.phaseNumber = currentIndex + 1;
    return result;
  };

  /* 檢查並套用階段轉換：回傳事件或 null。
     轉換時更新技能池、速度／攻擊倍率，並回報召喚清單與台詞，
     由呼叫端實際生成召喚物（保持本模組不綁定場景）。 */
  RPG.checkBossPhase = function (enemy) {
    if (!enemy || !enemy.isBoss || enemy.state === 'dead') return null;
    var phaseDef = RPG.bossPhaseFor(enemy);
    var nextPhase = phaseDef ? phaseDef.phaseNumber : 0;
    if (nextPhase <= (enemy.phase || 0)) return null;
    enemy.phase = nextPhase;
    enemy.phaseSpeedMult = phaseDef.speedMult || 1;
    enemy.phaseAtkMult = phaseDef.atkMult || 1;
    var template = RPG.ENEMIES[enemy.templateId];
    var baseAbilities = template ? template.abilities : [];
    var merged = baseAbilities.slice();
    phaseDef.abilities.forEach(function (id) {
      if (merged.indexOf(id) < 0) merged.push(id);
      if (enemy.cooldowns && enemy.cooldowns[id] == null) {
        enemy.cooldowns[id] = 0;
      }
    });
    enemy.abilities = merged;
    // 階段轉換短暫無敵幀由呼叫端決定；這裡只記錄時間。
    enemy.phaseChangedAt = enemy.age || 0;
    return {
      type: 'boss_phase',
      phase: nextPhase,
      announce: phaseDef.announce,
      summon: phaseDef.summon.slice(),
      abilities: phaseDef.abilities.slice(),
      speedMult: enemy.phaseSpeedMult,
      atkMult: enemy.phaseAtkMult
    };
  };

  RPG.bossEnrageRemaining = function (enemy) {
    if (!enemy || !enemy.isBoss || enemy.enrageAt == null) return null;
    return Math.max(0, round2(enemy.enrageAt - (enemy.age || 0)));
  };
  RPG.isBossEnraged = function (enemy) {
    var remaining = RPG.bossEnrageRemaining(enemy);
    return remaining !== null && remaining <= 0 && enemy.state !== 'dead';
  };

  /* ---------------- 模擬 tick ----------------
     單隻敵人的完整更新：狀態、冷卻、仇恨衰減、AI 決策、
     移動積分、施法進度、光環、首領階段與狂暴。
     world: {targets, allies, rng, bounds:{width,height}}
     回傳事件陣列（attack/cast/summon/boss_phase/death 等），
     傷害結算交給呼叫端（玩家系統不在本模組範圍）。 */

  function tickCooldowns(enemy, dt) {
    if (!enemy.cooldowns) enemy.cooldowns = {};
    keys(enemy.cooldowns).forEach(function (id) {
      enemy.cooldowns[id] = Math.max(0, enemy.cooldowns[id] - dt);
    });
    enemy.basicAttackTimer = Math.max(0, (enemy.basicAttackTimer || 0) - dt);
  }

  function auraEvents(enemy, world, dt) {
    var events = [];
    if (!enemy.aura) return events;
    var aura = enemy.aura;
    if (aura.selfRegenPct) {
      var healed = RPG.healEnemy(enemy, enemy.maxHp * aura.selfRegenPct * dt);
      if (healed > 0) events.push({ type: 'aura_regen', amount: healed });
    }
    if (aura.allyRegen) {
      arr(world.allies).forEach(function (ally) {
        if (ally && ally.state !== 'dead' &&
            dist(enemy.x, enemy.y, ally.x, ally.y) <= (aura.radius || 160)) {
          var amount = RPG.healEnemy(ally, aura.allyRegen * dt);
          if (amount > 0) {
            events.push({ type: 'aura_ally_regen', targetId: ally.uid,
              amount: amount });
          }
        }
      });
    }
    if (aura.dps && aura.radius) {
      arr(world.targets).forEach(function (target) {
        if (target && target.hp > 0 &&
            dist(enemy.x, enemy.y, target.x || 0, target.y || 0) <= aura.radius) {
          events.push({
            type: 'aura_damage', targetId: target.uid || target.id,
            amount: round2(aura.dps * dt * (1 + enemy.level * 0.05)),
            element: aura.element, slow: aura.slow || 0
          });
        }
      });
    }
    return events;
  }

  RPG.tickEnemy = function (enemy, dt, world) {
    world = obj(world);
    var events = [];
    if (!enemy || enemy.state === 'dead') return events;
    dt = clamp(isNum(dt) ? dt : 0.016, 0, 1);
    var rng = resolveRng(world.rng);
    enemy.age = (enemy.age || 0) + dt;
    // 狀態與冷卻
    RPG.tickStatuses(enemy, dt).forEach(function (e) { events.push(e); });
    if (enemy.state === 'dead') {
      events.push({ type: 'death', uid: enemy.uid, cause: 'status' });
      return events;
    }
    tickCooldowns(enemy, dt);
    RPG.decayThreat(enemy, dt);
    auraEvents(enemy, world, dt).forEach(function (e) { events.push(e); });
    // 首領階段與狂暴
    var phaseEvent = RPG.checkBossPhase(enemy);
    if (phaseEvent) {
      events.push(phaseEvent);
      phaseEvent.summon.forEach(function (summonId) {
        events.push({ type: 'summon_request', enemyId: summonId,
          x: enemy.x, y: enemy.y, level: enemy.level });
      });
    }
    if (RPG.isBossEnraged(enemy) && !enemy.enraged) {
      enemy.enraged = true;
      enemy.phaseAtkMult = (enemy.phaseAtkMult || 1) * 1.6;
      enemy.phaseSpeedMult = (enemy.phaseSpeedMult || 1) * 1.3;
      events.push({ type: 'boss_enrage', uid: enemy.uid,
        announce: enemy.name + '陷入狂暴！' });
    }
    // 施法中：推進進度，被控則中斷。
    if (enemy.castState) {
      var mods = RPG.enemyActionModifiers(enemy);
      if (!mods.canCast) {
        events.push({ type: 'cast_interrupted',
          abilityId: enemy.castState.abilityId });
        enemy.castState = null;
        enemy.state = 'chase';
      } else {
        enemy.castState.remaining -= dt;
        if (enemy.castState.remaining <= 0) {
          var finished = enemy.castState;
          enemy.castState = null;
          enemy.state = 'attack';
          events.push({
            type: 'ability_cast', abilityId: finished.abilityId,
            targetId: finished.targetId,
            targetPoint: finished.targetPoint,
            power: finished.power
          });
        } else {
          return events; // 施法期間不移動
        }
      }
    }
    var decision = RPG.decideEnemyAction(enemy, {
      targets: world.targets, allies: world.allies, rng: rng
    });
    if (decision.targetId) enemy.targetId = decision.targetId;
    var stateByAction = {
      idle: 'idle', patrol: 'patrol', chase: 'chase', attack: 'attack',
      cast: 'casting', flee: 'flee', retreat: 'chase',
      return: 'patrol', stunned: enemy.state
    };
    if (stateByAction[decision.action]) {
      enemy.state = stateByAction[decision.action];
    }
    // 攻擊執行：普通攻擊與瞬發技能產生事件並進入冷卻。
    if (decision.action === 'attack' || decision.action === 'cast') {
      var target = null;
      arr(world.targets).forEach(function (t) {
        if ((t.uid || t.id) === decision.targetId) target = t;
      });
      if (target) {
        enemy.facing = angleTo(enemy.x, enemy.y, target.x || 0, target.y || 0);
      }
      if (decision.abilityId) {
        var ability = RPG.ENEMY_ABILITIES[decision.abilityId];
        if (ability) {
          enemy.cooldowns[ability.id] = ability.cooldown;
          if (ability.castTime > 0.25 && decision.action === 'cast') {
            enemy.castState = {
              abilityId: ability.id,
              remaining: ability.castTime,
              total: ability.castTime,
              targetId: decision.targetId,
              targetPoint: target
                ? { x: target.x || 0, y: target.y || 0 } : null,
              power: ability.power
            };
            events.push({ type: 'cast_start', abilityId: ability.id,
              castTime: ability.castTime,
              telegraph: deepClone(ability.telegraph) });
          } else {
            events.push({
              type: 'ability_cast', abilityId: ability.id,
              targetId: decision.targetId,
              targetPoint: target
                ? { x: target.x || 0, y: target.y || 0 } : null,
              power: ability.power
            });
            if (ability.type === 'summon') {
              var summonId = ability.id === 'raise_dead' ? 'skeleton'
                : ability.id === 'summon_wolves' ? 'forest_wolf'
                : ability.id === 'summon_imps' ? 'imp' : null;
              if (summonId) {
                events.push({ type: 'summon_request', enemyId: summonId,
                  x: enemy.x, y: enemy.y, level: enemy.level });
              }
            }
            if (ability.type === 'heal') {
              var healTarget = pickHealTarget(enemy, world.allies);
              if (healTarget) {
                var healedAmount = RPG.healEnemy(healTarget,
                  RPG.effectiveAtk(enemy) * ability.power * 2.2);
                events.push({ type: 'heal', targetId: healTarget.uid,
                  amount: healedAmount, abilityId: ability.id });
              }
            }
            if (ability.type === 'buff') {
              ability.effects.forEach(function (effect) {
                RPG.applyStatusToEnemy(enemy, effect, rng);
              });
              events.push({ type: 'buff', abilityId: ability.id });
            }
          }
        }
      } else if (enemy.basicAttackTimer <= 0) {
        enemy.basicAttackTimer = enemy.attackCooldown;
        var damage = RPG.effectiveAtk(enemy) * rngRange(rng, 0.9, 1.1);
        events.push({
          type: 'basic_attack', targetId: decision.targetId,
          damage: round2(damage), element: 'physical'
        });
        if (enemy.onHitStatus && rngChance(rng, enemy.onHitStatus.chance)) {
          events.push({
            type: 'on_hit_status', targetId: decision.targetId,
            status: enemy.onHitStatus.status,
            duration: enemy.onHitStatus.duration,
            potency: enemy.onHitStatus.potency
          });
        }
        if (enemy.lifeSteal) {
          var stolen = RPG.healEnemy(enemy, damage * enemy.lifeSteal);
          if (stolen > 0) {
            events.push({ type: 'life_steal', amount: stolen });
          }
        }
      }
    }
    // 移動積分
    if (decision.moveTo && RPG.enemyActionModifiers(enemy).canMove) {
      var steering = decision.action === 'patrol' || decision.action === 'idle'
        ? RPG.steerArrive(enemy, decision.moveTo, 70)
        : RPG.steerSeek(enemy, decision.moveTo,
            decision.action === 'flee' ? 1.15 : 1);
      var separation = RPG.steerSeparation(enemy, world.allies);
      enemy.vx = steering.vx + separation.vx;
      enemy.vy = steering.vy + separation.vy;
      enemy.x += enemy.vx * dt;
      enemy.y += enemy.vy * dt;
      if (Math.abs(enemy.vx) + Math.abs(enemy.vy) > 1) {
        enemy.facing = Math.atan2(enemy.vy, enemy.vx);
      }
      if (decision.action === 'patrol' && steering.arrived) {
        enemy.patrolTarget = null;
        enemy.patrolWait = rngRange(rng, 1, 3.5);
      }
      if (decision.action === 'return' &&
          dist(enemy.x, enemy.y, enemy.homeX, enemy.homeY) < 24) {
        enemy.state = 'idle';
        enemy.targetId = null;
        enemy.threatTable = {};
        // 回巢後快速回復，避免拉脫打法磨血。
        RPG.healEnemy(enemy, enemy.maxHp * 0.5);
        events.push({ type: 'leash_reset', uid: enemy.uid });
      }
    } else {
      enemy.vx = 0;
      enemy.vy = 0;
      if (enemy.patrolWait > 0) {
        enemy.patrolWait -= dt;
        if (enemy.patrolWait <= 0 && enemy.ai === 'patrol') {
          enemy.patrolTarget = RPG.nextPatrolPoint(enemy, rng);
        }
      }
    }
    // 邊界夾限
    if (world.bounds) {
      enemy.x = clamp(enemy.x, 0, world.bounds.width || enemy.x);
      enemy.y = clamp(enemy.y, 0, world.bounds.height || enemy.y);
    }
    // 鏡像詞綴：定期請求分身
    if (enemy.mirrorTimer != null) {
      enemy.mirrorTimer -= dt;
      if (enemy.mirrorTimer <= 0) {
        enemy.mirrorTimer = 12;
        events.push({ type: 'mirror_request', uid: enemy.uid,
          x: enemy.x, y: enemy.y });
      }
    }
    return events;
  };

  function pickHealTarget(enemy, allies) {
    var candidates = arr(allies).concat([enemy]).filter(function (a) {
      return a && a.state !== 'dead' && a.hp > 0 &&
        dist(enemy.x, enemy.y, a.x, a.y) <= 320;
    });
    if (!candidates.length) return null;
    candidates.sort(function (a, b) {
      return hpFraction(a) - hpFraction(b);
    });
    return candidates[0];
  }
  RPG.pickHealTarget = pickHealTarget;

  // 整批敵人 tick（場景主迴圈用），自動互相視為盟友。
  RPG.tickEnemies = function (enemies, dt, world) {
    world = obj(world);
    var allEvents = [];
    arr(enemies).forEach(function (enemy) {
      var events = RPG.tickEnemy(enemy, dt, {
        targets: world.targets,
        allies: arr(enemies).filter(function (e) { return e !== enemy; }),
        rng: world.rng,
        bounds: world.bounds
      });
      events.forEach(function (e) {
        e.enemyUid = enemy.uid;
        allEvents.push(e);
      });
    });
    return allEvents;
  };

  /* ---------------- 威脅評估與圖鑑 ---------------- */

  /* 威脅評級：相對角色等級的危險程度。
     回傳 {score, grade:'trivial'|'easy'|'normal'|'hard'|
     'deadly'|'impossible', label, levelDiff, powerRatio} */
  RPG.enemyThreat = function (enemy, charLevel) {
    if (!enemy) return null;
    var level = clampLevel(charLevel || enemy.level || 1);
    var power = RPG.enemyPowerScore(enemy);
    // 角色同等級的基準戰力（與縮放曲線對齊的經驗公式）。
    var charPower = 18 + level * 7.5 + Math.pow(level, 1.35) * 0.9;
    var ratio = power / charPower;
    if (enemy.elite) ratio *= 1.5;
    if (enemy.isBoss) ratio *= 2.2;
    var levelDiff = (enemy.level || 1) - level;
    ratio *= 1 + clamp(levelDiff, -10, 15) * 0.045;
    var grade, label;
    if (ratio < 0.35) { grade = 'trivial'; label = '不值一提'; }
    else if (ratio < 0.7) { grade = 'easy'; label = '輕鬆'; }
    else if (ratio < 1.15) { grade = 'normal'; label = '勢均力敵'; }
    else if (ratio < 1.8) { grade = 'hard'; label = '危險'; }
    else if (ratio < 2.8) { grade = 'deadly'; label = '致命'; }
    else { grade = 'impossible'; label = '不可戰勝'; }
    return {
      score: Math.round(ratio * 100),
      grade: grade, label: label,
      levelDiff: levelDiff,
      powerRatio: round3(ratio),
      enemyPower: power,
      charPower: round2(charPower)
    };
  };

  // 預估擊殺時間：給定角色 DPS，考慮敵人防禦與抗性。
  RPG.estimateTimeToKill = function (enemy, charDps, element) {
    if (!enemy || !(charDps > 0)) return null;
    var perHit = RPG.computeDamageToEnemy(enemy, {
      amount: charDps, element: element || 'physical'
    }).damage;
    if (perHit <= 0) return { seconds: Infinity, effectiveDps: 0 };
    return {
      seconds: round2(enemy.maxHp / perHit),
      effectiveDps: perHit,
      hitsNeeded: Math.ceil(enemy.maxHp / perHit)
    };
  };
  // 預估敵人對角色的每秒傷害（普通攻擊 + 技能攤提）。
  RPG.estimateEnemyDps = function (enemy) {
    if (!enemy) return 0;
    var basic = RPG.effectiveAtk(enemy) / Math.max(0.4, enemy.attackCooldown);
    var abilityDps = 0;
    arr(enemy.abilities).forEach(function (id) {
      var ability = RPG.ENEMY_ABILITIES[id];
      if (!ability || ability.power <= 0) return;
      var base = ability.element === 'physical'
        ? RPG.effectiveAtk(enemy) : enemy.matk;
      abilityDps += base * ability.power / Math.max(2, ability.cooldown);
    });
    return round2(basic + abilityDps * 0.6);
  };

  /* 圖鑑條目：依擊殺數解鎖資訊層級。
     0 未遭遇 / 1-4 基本 / 5-19 屬性與弱點 / 20-49 掉落 / 50+ 完整 */
  RPG.bestiaryEntry = function (templateId, kills) {
    var template = RPG.ENEMIES[templateId];
    if (!template) return null;
    kills = Math.max(0, int(kills, 0));
    var tier = kills >= 50 ? 4 : kills >= 20 ? 3 : kills >= 5 ? 2
      : kills >= 1 ? 1 : 0;
    var fam = FAMILIES[template.family];
    var entry = {
      templateId: template.id,
      kills: kills,
      unlockTier: tier,
      maxTier: 4,
      discovered: tier > 0,
      name: tier > 0 ? template.name : '？？？',
      icon: tier > 0 ? template.icon : '❓',
      family: tier > 0 ? template.family : null,
      familyName: tier > 0 && fam ? fam.name : '未知',
      familyIcon: tier > 0 && fam ? fam.icon : '❓',
      color: template.color,
      size: template.size,
      isBoss: !!template.isBoss,
      nextTierAt: tier >= 4 ? null : [1, 5, 20, 50][tier],
      progressToNext: tier >= 4 ? 1
        : round3(kills / [1, 5, 20, 50][tier])
    };
    if (tier >= 1) {
      entry.desc = template.desc;
      entry.levelRange = [template.levelMin, template.levelMax];
      entry.ai = template.ai;
      entry.aiName = (AI_PROFILES[template.ai] || {}).name || template.ai;
      entry.role = template.role;
    }
    if (tier >= 2) {
      var scaled = RPG.scaleEnemy(template, template.levelMin);
      entry.statsAtMinLevel = {
        hp: scaled.maxHp, atk: scaled.atk, matk: scaled.matk,
        def: scaled.def, mdef: scaled.mdef, speed: scaled.speed
      };
      entry.weaknesses = template.weaknesses.map(function (el) {
        return { element: el, name: ELEMENT_NAMES[el] || el,
          icon: ELEMENT_ICONS[el] || '' };
      });
      entry.resistances = keys(template.resistances)
        .filter(function (el) { return template.resistances[el] > 0.05; })
        .map(function (el) {
          return { element: el, name: ELEMENT_NAMES[el] || el,
            value: template.resistances[el] };
        })
        .sort(function (a, b) { return b.value - a.value; });
      entry.abilities = template.abilities.map(function (id) {
        var a = RPG.ENEMY_ABILITIES[id];
        return a ? { id: a.id, name: a.name, icon: a.icon,
          type: a.type, desc: a.desc } : { id: id, name: id };
      });
    }
    if (tier >= 3) {
      entry.loot = template.lootTable.map(function (drop) {
        return { itemId: drop.itemId, chance: drop.chance,
          qty: drop.qty.slice() };
      });
      entry.goldRange = template.gold.slice();
      entry.xpBase = template.xpBase;
      entry.eliteChance = template.eliteChance;
      entry.packSize = template.packSize.slice();
    }
    if (tier >= 4) {
      entry.fullTemplate = deepClone(template);
      if (RPG.BOSSES[template.id]) {
        entry.boss = deepClone(RPG.BOSSES[template.id]);
      }
      entry.lootExpectation = RPG.lootExpectation(template);
      entry.threatAtMinLevel = RPG.enemyThreat(
        RPG.spawnEnemy(template.id, {
          level: template.levelMin, elite: false, noVariance: true,
          rng: ownMakeRng(template.id)
        }), template.levelMin);
    }
    return entry;
  };

  // 圖鑑完成度統計。
  RPG.bestiaryProgress = function (killCounts) {
    killCounts = obj(killCounts);
    var total = ENEMY_LIST.length;
    var discovered = 0, mastered = 0, totalKills = 0;
    var byFamily = {};
    ENEMY_LIST.forEach(function (t) {
      var kills = Math.max(0, int(killCounts[t.id], 0));
      totalKills += kills;
      if (kills >= 1) discovered += 1;
      if (kills >= 50) mastered += 1;
      if (!byFamily[t.family]) {
        byFamily[t.family] = { total: 0, discovered: 0, kills: 0,
          name: FAMILIES[t.family] ? FAMILIES[t.family].name : t.family };
      }
      byFamily[t.family].total += 1;
      byFamily[t.family].kills += kills;
      if (kills >= 1) byFamily[t.family].discovered += 1;
    });
    return {
      total: total, discovered: discovered, mastered: mastered,
      totalKills: totalKills,
      discoveryRate: total ? round3(discovered / total) : 0,
      masteryRate: total ? round3(mastered / total) : 0,
      byFamily: byFamily
    };
  };

  /* ---------------- 遭遇編成 ----------------
     預算點數制：每隻敵人依戰力消耗點數，編成器在預算內
     挑選主題相符、定位互補的組合，避免全是同一種怪。 */

  RPG.encounterBudget = function (level, partySize, difficulty) {
    var lv = clampLevel(level || 1);
    var party = clamp(int(partySize, 1), 1, 8);
    var base = 20 + lv * 4.8 + Math.pow(lv, 1.3) * 0.8;
    var partyMult = 1 + (party - 1) * 0.72;
    var diffMult = { easy: 0.65, normal: 1, hard: 1.45,
      nightmare: 2.0, boss: 2.6 }[difficulty] || 1;
    return Math.max(6, Math.round(base * partyMult * diffMult));
  };

  RPG.encounterXp = function (encounter) {
    return sum(arr(encounter), function (e) { return e.xpValue || 0; });
  };
  RPG.encounterGold = function (encounter) {
    return sum(arr(encounter), function (e) { return e.goldValue || 0; });
  };
  RPG.encounterPower = function (encounter) {
    return round2(sum(arr(encounter), function (e) {
      return RPG.enemyPowerScore(e) * (e.elite ? 1.6 : 1) *
        (e.isBoss ? 1.8 : 1);
    }));
  };
  RPG.encounterSummary = function (encounter, charLevel) {
    var list = arr(encounter);
    var families = {};
    var roles = {};
    list.forEach(function (e) {
      families[e.family] = (families[e.family] || 0) + 1;
      roles[e.role || 'melee'] = (roles[e.role || 'melee'] || 0) + 1;
    });
    var threat = list.length
      ? RPG.enemyThreat({
          level: Math.round(average(list, function (e) { return e.level; })),
          hp: sum(list, function (e) { return e.maxHp; }) / list.length,
          maxHp: sum(list, function (e) { return e.maxHp; }) / list.length,
          atk: sum(list, function (e) { return e.atk; }),
          matk: sum(list, function (e) { return e.matk; }),
          def: average(list, function (e) { return e.def; }),
          mdef: average(list, function (e) { return e.mdef; }),
          speed: average(list, function (e) { return e.speed; }),
          size: Math.max.apply(null, list.map(function (e) { return e.size; })),
          abilities: [], ai: list.some(function (e) { return e.isBoss; })
            ? 'boss' : 'aggressive',
          elite: list.some(function (e) { return !!e.elite; }),
          isBoss: list.some(function (e) { return e.isBoss; })
        }, charLevel || (list[0] && list[0].level) || 1)
      : null;
    return {
      count: list.length,
      totalXp: RPG.encounterXp(list),
      totalGold: RPG.encounterGold(list),
      totalPower: RPG.encounterPower(list),
      totalHp: sum(list, function (e) { return e.maxHp; }),
      families: families,
      roles: roles,
      hasBoss: list.some(function (e) { return e.isBoss; }),
      eliteCount: list.filter(function (e) { return !!e.elite; }).length,
      avgLevel: list.length
        ? round2(average(list, function (e) { return e.level; })) : 0,
      threat: threat
    };
  };

  // 主題別名：讓呼叫端可用場景名而非家族 id。
  var THEME_FAMILIES = {
    beast: ['beast'], undead: ['undead'], demon: ['demon'],
    elemental: ['elemental'], humanoid: ['humanoid'],
    dragon: ['dragon'], construct: ['construct'], plant: ['plant'],
    insect: ['insect'], aquatic: ['aquatic'],
    forest: ['beast', 'plant', 'insect'],
    crypt: ['undead', 'construct'],
    hell: ['demon', 'elemental'],
    cave: ['insect', 'beast', 'construct'],
    ocean: ['aquatic'],
    ruins: ['construct', 'undead', 'humanoid'],
    swamp: ['plant', 'insect', 'aquatic'],
    mountain: ['beast', 'dragon', 'elemental'],
    mixed: null
  };
  RPG.ENCOUNTER_THEMES = keys(THEME_FAMILIES);

  function encounterPool(theme, level, includeBosses) {
    var families = THEME_FAMILIES[theme];
    var pool = ENEMY_LIST.filter(function (t) {
      if (!includeBosses && t.isBoss) return false;
      if (families && families.indexOf(t.family) < 0) return false;
      return level >= t.levelMin - 4 && level <= t.levelMax + 8;
    });
    if (!pool.length) {
      pool = ENEMY_LIST.filter(function (t) {
        return includeBosses ? true : !t.isBoss;
      });
    }
    return pool;
  }

  /* buildEncounter({level, rng, theme, count, boss, partySize,
                      difficulty, x, y, formation, eliteChance})
     - boss: true 時先放入一隻主題首領（無主題首領則任選），
       剩餘預算補小怪。
     - count 指定時以數量為準，預算僅作等級微調參考。 */
  RPG.buildEncounter = function (opts) {
    opts = obj(opts);
    var rng = resolveRng(opts.rng);
    var level = clampLevel(opts.level || 1);
    var theme = opts.theme || 'mixed';
    var partySize = opts.partySize || 1;
    var budget = isNum(opts.budget) ? opts.budget
      : RPG.encounterBudget(level, partySize,
          opts.boss ? 'boss' : (opts.difficulty || 'normal'));
    var cx = isNum(opts.x) ? opts.x : 0;
    var cy = isNum(opts.y) ? opts.y : 0;
    var encounter = [];
    var spent = 0;
    var roleCounts = {};
    function addEnemy(template, enemyLevel, forceElite) {
      var enemy = RPG.spawnEnemy(template.id, {
        level: enemyLevel, rng: rng,
        elite: forceElite ? true : 'auto',
        x: cx, y: cy, zone: opts.zone
      });
      if (!enemy) return null;
      encounter.push(enemy);
      spent += RPG.enemyBudgetCost(template, enemyLevel) *
        (enemy.elite ? 1.7 : 1);
      roleCounts[enemy.role] = (roleCounts[enemy.role] || 0) + 1;
      return enemy;
    }
    if (opts.boss) {
      var bossPool = encounterPool(theme, level, true)
        .filter(function (t) { return t.isBoss; });
      if (!bossPool.length) {
        bossPool = ENEMY_LIST.filter(function (t) { return t.isBoss; });
      }
      // 選等級最接近的兩隻首領隨機挑一，避免低等區出魔王。
      bossPool.sort(function (a, b) {
        return Math.abs(a.levelMin - level) - Math.abs(b.levelMin - level);
      });
      var bossTemplate = rngPick(rng, bossPool.slice(0, 2));
      addEnemy(bossTemplate, Math.max(level, bossTemplate.levelMin), false);
    }
    var pool = encounterPool(theme, level, false);
    var targetCount = isNum(opts.count) ? clamp(int(opts.count), 1, 24) : null;
    var maxCount = targetCount || clamp(
      Math.round(budget / Math.max(6, level * 1.6)), 2, 12);
    var guard = 0;
    while (encounter.length < maxCount && guard < 240) {
      guard += 1;
      var remaining = budget - spent;
      var mustFill = targetCount && encounter.length < targetCount;
      if (!mustFill && remaining <= 2 && encounter.length >= 1) break;
      // 依定位缺口加權：缺支援／遠程時提高其權重。
      var candidates = pool.map(function (t) {
        var cost = RPG.enemyBudgetCost(t, level);
        var weight = 10;
        var center = (t.levelMin + t.levelMax) / 2;
        weight -= Math.abs(level - center) * 0.55;
        if (!mustFill && cost > remaining * 1.15) weight -= 14;
        if (t.role === 'support' && !roleCounts.support) weight += 7;
        if (t.role === 'support' && roleCounts.support >= 1) weight -= 9;
        if (t.role === 'ranged' && !roleCounts.ranged) weight += 4;
        if (t.role === 'tank' && !roleCounts.tank) weight += 4;
        var sameTemplate = encounter.filter(function (e) {
          return e.templateId === t.id;
        }).length;
        weight -= sameTemplate * 3.2; // 避免整隊同一種怪
        if (t.packSize[1] >= 4) weight += 2.5; // 群居怪適合成群
        return { template: t, cost: cost, weight: Math.max(0.4, weight) };
      });
      var picked = rngWeighted(rng, candidates);
      if (!picked) break;
      if (!mustFill && picked.cost > remaining * 1.3 &&
          encounter.length >= 2) {
        break;
      }
      var levelJitter = rngInt(rng, -1, 2);
      var eliteRoll = isNum(opts.eliteChance)
        ? rngChance(rng, opts.eliteChance) : null;
      var added = addEnemy(picked.template,
        clampLevel(level + levelJitter), eliteRoll === true);
      if (!added) break;
    }
    if (!encounter.length) {
      var fallback = rngPick(rng, pool);
      if (fallback) addEnemy(fallback, level, false);
    }
    // 站位：首領居中，小怪環繞。
    var offsets = formationOffsets(encounter.length,
      opts.formation || (opts.boss ? 'ring' : 'cluster'), rng, opts.spacing);
    encounter.forEach(function (enemy, index) {
      var offset = enemy.isBoss ? { x: 0, y: 0 } : offsets[index];
      enemy.x = cx + offset.x;
      enemy.y = cy + offset.y;
      enemy.homeX = enemy.x;
      enemy.homeY = enemy.y;
      enemy.encounterId = encounter[0].uid;
    });
    return encounter;
  };

  // 波次遭遇：地城房間／競技場用，難度逐波上升。
  RPG.buildEncounterWaves = function (opts) {
    opts = obj(opts);
    var rng = resolveRng(opts.rng);
    var waves = clamp(int(opts.waves, 3), 1, 12);
    var level = clampLevel(opts.level || 1);
    var result = [];
    for (var w = 0; w < waves; w++) {
      var isFinal = w === waves - 1;
      var wave = RPG.buildEncounter({
        level: clampLevel(level + Math.floor(w / 2)),
        rng: rng,
        theme: opts.theme,
        partySize: opts.partySize,
        difficulty: w === 0 ? 'easy' : isFinal ? 'hard' : 'normal',
        boss: isFinal && !!opts.finalBoss,
        x: opts.x, y: opts.y, zone: opts.zone
      });
      result.push({
        wave: w + 1,
        enemies: wave,
        summary: RPG.encounterSummary(wave, level)
      });
    }
    return result;
  };

  /* ---------------- 序列化 ---------------- */

  // 存檔快照：只留必要欄位，還原時重建衍生狀態。
  RPG.snapshotEnemy = function (enemy) {
    if (!enemy) return null;
    return {
      uid: enemy.uid,
      templateId: enemy.templateId,
      level: enemy.level,
      hp: enemy.hp,
      maxHp: enemy.maxHp,
      x: Math.round(enemy.x), y: Math.round(enemy.y),
      homeX: Math.round(enemy.homeX), homeY: Math.round(enemy.homeY),
      state: enemy.state === 'dead' ? 'dead' : 'idle',
      elite: enemy.elite,
      phase: enemy.phase || 0,
      zone: enemy.zone || '',
      statusEffects: deepClone(arr(enemy.statusEffects)),
      cooldowns: deepClone(obj(enemy.cooldowns)),
      age: round2(enemy.age || 0)
    };
  };
  RPG.restoreEnemy = function (snapshot, rng) {
    if (!snapshot || !RPG.ENEMIES[snapshot.templateId]) return null;
    var enemy = RPG.spawnEnemy(snapshot.templateId, {
      level: snapshot.level, rng: rng, elite: false,
      x: snapshot.x, y: snapshot.y,
      homeX: snapshot.homeX, homeY: snapshot.homeY,
      zone: snapshot.zone, noVariance: true, uid: snapshot.uid
    });
    if (!enemy) return null;
    if (snapshot.elite && RPG.ELITE_AFFIXES[snapshot.elite]) {
      RPG.applyEliteAffix(enemy, snapshot.elite);
    }
    if (isNum(snapshot.maxHp) && snapshot.maxHp > 0) {
      enemy.maxHp = snapshot.maxHp;
    }
    enemy.hp = clamp(isNum(snapshot.hp) ? snapshot.hp : enemy.maxHp,
      0, enemy.maxHp);
    enemy.phase = snapshot.phase || 0;
    enemy.age = snapshot.age || 0;
    enemy.statusEffects = deepClone(arr(snapshot.statusEffects));
    enemy.cooldowns = deepClone(obj(snapshot.cooldowns));
    if (snapshot.state === 'dead' || enemy.hp <= 0) {
      enemy.hp = 0;
      enemy.state = 'dead';
    }
    // 還原首領階段倍率
    if (enemy.isBoss && enemy.phase > 0) {
      var phaseDef = RPG.bossPhaseFor(enemy);
      if (phaseDef) {
        enemy.phaseSpeedMult = phaseDef.speedMult;
        enemy.phaseAtkMult = phaseDef.atkMult;
      }
    }
    return enemy;
  };
  RPG.cloneEnemy = function (enemy, rng) {
    var snapshot = RPG.snapshotEnemy(enemy);
    if (!snapshot) return null;
    snapshot.uid = nextUid(resolveRng(rng));
    return RPG.restoreEnemy(snapshot, rng);
  };

  /* ---------------- 驗證與統計 ----------------
     啟動自我檢查：模板欄位、技能引用、抗性範圍、掉落表形狀。
     整合測試與開發期除錯用，回傳問題清單（空陣列代表健康）。 */

  RPG.validateEnemyData = function () {
    var problems = [];
    var required = ['id', 'name', 'icon', 'family', 'desc', 'levelMin',
      'levelMax', 'hpBase', 'hpGrowth', 'atkBase', 'atkGrowth', 'defBase',
      'mdefBase', 'speed', 'attackRange', 'attackCooldown', 'xpBase',
      'gold', 'ai', 'aggroRange', 'leashRange', 'abilities',
      'resistances', 'weaknesses', 'lootTable', 'lootLevel',
      'eliteChance', 'packSize', 'color', 'size'];
    ENEMY_LIST.forEach(function (t) {
      required.forEach(function (field) {
        if (t[field] == null) {
          problems.push(t.id + ' 缺少欄位 ' + field);
        }
      });
      if (!FAMILIES[t.family]) {
        problems.push(t.id + ' 家族不存在：' + t.family);
      }
      if (!AI_PROFILES[t.ai]) {
        problems.push(t.id + ' AI 不存在：' + t.ai);
      }
      if (t.levelMin > t.levelMax) {
        problems.push(t.id + ' 等級範圍顛倒');
      }
      if (t.size < 1 || t.size > 3) {
        problems.push(t.id + ' 體型超出 1..3');
      }
      t.abilities.forEach(function (id) {
        if (!RPG.ENEMY_ABILITIES[id]) {
          problems.push(t.id + ' 引用不存在的技能 ' + id);
        }
      });
      keys(t.resistances).forEach(function (el) {
        var v = t.resistances[el];
        if (v < -1 || v > 0.9) {
          problems.push(t.id + ' 抗性 ' + el + ' 超出範圍：' + v);
        }
        if (ELEMENTS.indexOf(el) < 0) {
          problems.push(t.id + ' 未知元素抗性 ' + el);
        }
      });
      t.lootTable.forEach(function (drop) {
        if (!drop.itemId || !(drop.chance >= 0 && drop.chance <= 1) ||
            !Array.isArray(drop.qty) || drop.qty[0] > drop.qty[1]) {
          problems.push(t.id + ' 掉落表條目異常：' + JSON.stringify(drop));
        }
      });
      if (t.eliteChance < 0 || t.eliteChance > 1) {
        problems.push(t.id + ' 菁英機率超出範圍');
      }
    });
    ABILITY_LIST.forEach(function (a) {
      if (a.cooldown < 0 || a.castTime < 0 || a.power < 0) {
        problems.push('技能 ' + a.id + ' 數值異常');
      }
      a.effects.forEach(function (e) {
        if (!STATUS_DEFS[e.status]) {
          problems.push('技能 ' + a.id + ' 引用未知狀態 ' + e.status);
        }
      });
      if (['circle', 'cone', 'line'].indexOf(a.telegraph.shape) < 0) {
        problems.push('技能 ' + a.id + ' 預警形狀異常');
      }
    });
    keys(RPG.BOSSES).forEach(function (id) {
      var boss = RPG.BOSSES[id];
      if (!RPG.ENEMIES[id]) problems.push('首領 ' + id + ' 無對應模板');
      var lastThreshold = 1;
      boss.phases.forEach(function (p) {
        if (p.hpBelow >= lastThreshold) {
          problems.push('首領 ' + id + ' 階段門檻未遞減');
        }
        lastThreshold = p.hpBelow;
        p.abilities.forEach(function (abilityId) {
          if (!RPG.ENEMY_ABILITIES[abilityId]) {
            problems.push('首領 ' + id + ' 階段引用未知技能 ' + abilityId);
          }
        });
        p.summon.forEach(function (summonId) {
          if (!RPG.ENEMIES[summonId]) {
            problems.push('首領 ' + id + ' 召喚未知敵人 ' + summonId);
          }
        });
      });
    });
    // 每個家族至少一種敵人
    keys(FAMILIES).forEach(function (family) {
      var count = ENEMY_LIST.filter(function (t) {
        return t.family === family;
      }).length;
      if (count === 0) problems.push('家族 ' + family + ' 沒有任何敵人');
    });
    return problems;
  };

  RPG.enemyDataStats = function () {
    var byFamily = {};
    var byAi = {};
    var byRole = {};
    ENEMY_LIST.forEach(function (t) {
      byFamily[t.family] = (byFamily[t.family] || 0) + 1;
      byAi[t.ai] = (byAi[t.ai] || 0) + 1;
      byRole[t.role] = (byRole[t.role] || 0) + 1;
    });
    return {
      enemyCount: ENEMY_LIST.length,
      bossCount: keys(RPG.BOSSES).length,
      abilityCount: ABILITY_LIST.length,
      affixCount: AFFIX_LIST.length,
      familyCount: keys(FAMILIES).length,
      byFamily: byFamily,
      byAi: byAi,
      byRole: byRole,
      levelSpan: [
        Math.min.apply(null, ENEMY_LIST.map(function (t) { return t.levelMin; })),
        Math.max.apply(null, ENEMY_LIST.map(function (t) { return t.levelMax; }))
      ],
      avgAbilitiesPerEnemy: round2(average(ENEMY_LIST, function (t) {
        return t.abilities.length;
      })),
      avgLootEntries: round2(average(ENEMY_LIST, function (t) {
        return t.lootTable.length;
      }))
    };
  };

  // 平衡報告：各等級帶的平均戰力／經驗／金幣，供調參。
  RPG.balanceReport = function (levels) {
    var sampleLevels = arr(levels).length ? levels : [1, 5, 10, 20, 30, 45, 60];
    return sampleLevels.map(function (level) {
      var pool = RPG.enemiesForLevel(level).filter(function (t) {
        return !t.isBoss;
      });
      var scaled = pool.map(function (t) {
        return RPG.scaleEnemy(t.id, level);
      });
      return {
        level: level,
        poolSize: pool.length,
        avgHp: Math.round(average(scaled, function (s) { return s.maxHp; })),
        medianHp: Math.round(median(scaled.map(function (s) { return s.maxHp; }))),
        avgAtk: round2(average(scaled, function (s) { return s.atk; })),
        avgPower: round2(average(scaled, function (s) { return s.power; })),
        avgXp: Math.round(average(scaled, function (s) { return s.xpValue; })),
        avgGold: Math.round(average(scaled, function (s) { return s.goldValue; })),
        budget: RPG.encounterBudget(level, 1),
        budgetParty4: RPG.encounterBudget(level, 4)
      };
    });
  };

})();
