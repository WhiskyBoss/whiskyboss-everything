// WhiskyBoss Everything — RPG 物品系統 (site #1002)
// 物品資料庫、詞綴、套裝、掉落、背包、裝備、強化、鑲嵌、修理、分解。
// 純邏輯模組:可在 Node vm 中以 KOS stub 載入,不依賴 DOM。
// 兄弟模組 (rpg-core 等) 一律在呼叫時解析,載入順序不拘。
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var RPG = KOS.rpg = KOS.rpg || {};

  // ============================================================
  // 基礎工具
  // ============================================================
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function clampInt(v, lo, hi) { return Math.round(clamp(isNum(v) ? v : lo, lo, hi)); }
  function round2(v) { return Math.round(v * 100) / 100; }
  function round1(v) { return Math.round(v * 10) / 10; }
  function str(v, dflt) { return (typeof v === 'string' && v.length) ? v : (dflt || ''); }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function hasOwn(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
  function keys(o) { return isObj(o) ? Object.keys(o) : []; }
  function deepClone(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(deepClone);
    var out = {};
    for (var k in v) if (hasOwn(v, k)) out[k] = deepClone(v[k]);
    return out;
  }
  function sum(list, fn) {
    var t = 0;
    for (var i = 0; i < list.length; i++) t += fn(list[i], i) || 0;
    return t;
  }
  function unique(list) {
    var seen = {}, out = [];
    for (var i = 0; i < list.length; i++) {
      var k = String(list[i]);
      if (!seen[k]) { seen[k] = 1; out.push(list[i]); }
    }
    return out;
  }
  function shuffle(list, rng) {
    var a = list.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function pick(list, rng) {
    if (!list.length) return null;
    return list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
  }
  function weightedPick(entries, rng) {
    // entries: [{value, weight}] ; weight <= 0 的項目永遠不會被選中
    var total = 0, i;
    for (i = 0; i < entries.length; i++) {
      if (entries[i] && entries[i].weight > 0) total += entries[i].weight;
    }
    if (total <= 0) return null;
    var roll = rng() * total;
    for (i = 0; i < entries.length; i++) {
      if (!entries[i] || entries[i].weight <= 0) continue;
      roll -= entries[i].weight;
      if (roll < 0) return entries[i].value;
    }
    for (i = entries.length - 1; i >= 0; i--) {
      if (entries[i] && entries[i].weight > 0) return entries[i].value;
    }
    return null;
  }
  function formatGold(n) {
    n = Math.round(isNum(n) ? n : 0);
    var neg = n < 0;
    var s = String(Math.abs(n));
    var out = '';
    while (s.length > 3) { out = ',' + s.slice(-3) + out; s = s.slice(0, -3); }
    return (neg ? '-' : '') + s + out;
  }
  function formatNumber(n) {
    if (!isNum(n)) return '0';
    if (Math.abs(n - Math.round(n)) < 0.005) return formatGold(n);
    return String(round2(n));
  }
  function signed(n) {
    if (!isNum(n) || n === 0) return '0';
    return (n > 0 ? '+' : '') + formatNumber(n);
  }

  // ============================================================
  // RNG:優先使用 rpg-core 的 RPG.makeRng,否則自備 mulberry32
  // ============================================================
  var fallbackSeed = 987654321;
  function ownRng(seed) {
    var a = (isNum(seed) ? Math.floor(seed) : fallbackSeed) >>> 0;
    if (a === 0) a = 2463534242;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // 把各種 rng 輸入正規化成 () => [0,1) 函式:
  //   函式直接用;數字當種子;物件若有 next/random 則包一層;其餘用 Math.random
  function resolveRng(rng) {
    if (typeof rng === 'function') {
      return function () {
        var v = rng();
        if (!isNum(v)) return Math.random();
        if (v < 0) return 0;
        if (v >= 1) return 0.999999;
        return v;
      };
    }
    if (isNum(rng)) {
      if (typeof RPG.makeRng === 'function') {
        try {
          var made = RPG.makeRng(rng);
          if (typeof made === 'function') return resolveRng(made);
          if (made && typeof made.next === 'function') return resolveRng(made);
        } catch (e) { /* 落回自備 rng */ }
      }
      return ownRng(rng);
    }
    if (rng && typeof rng.next === 'function') {
      return resolveRng(function () { return rng.next(); });
    }
    if (rng && typeof rng.random === 'function') {
      return resolveRng(function () { return rng.random(); });
    }
    if (typeof RPG.makeRng === 'function') {
      try {
        var seeded = RPG.makeRng((Math.random() * 4294967296) >>> 0);
        if (typeof seeded === 'function') return resolveRng(seeded);
      } catch (e2) { /* 落回 Math.random */ }
    }
    return Math.random;
  }
  function rngInt(rng, lo, hi) {
    lo = Math.ceil(lo); hi = Math.floor(hi);
    if (hi < lo) { var t = lo; lo = hi; hi = t; }
    return lo + Math.floor(rng() * (hi - lo + 1));
  }
  function rngRange(rng, lo, hi) { return lo + rng() * (hi - lo); }
  function rngChance(rng, p) { return rng() < clamp(p, 0, 1); }

  var uidCounter = 0;
  function makeUid(rng) {
    uidCounter = (uidCounter + 1) % 1000000007;
    var rand = Math.floor((rng ? rng() : Math.random()) * 0xffffffff).toString(36);
    var time = Date.now().toString(36);
    return 'itm_' + time + '_' + uidCounter.toString(36) + '_' + rand;
  }

  // ============================================================
  // 稀有度
  // ============================================================
  var RARITY_ORDER = ['common', 'uncommon', 'rare', 'epic', 'legendary'];
  var RARITY_INFO = {
    common:    { name: '普通', color: '#b8b8b8', affixes: 0, priceMult: 1,    statMult: 1,    sellRate: 0.25 },
    uncommon:  { name: '優秀', color: '#4ade80', affixes: 1, priceMult: 1.8,  statMult: 1.12, sellRate: 0.28 },
    rare:      { name: '稀有', color: '#38bdf8', affixes: 2, priceMult: 3.4,  statMult: 1.28, sellRate: 0.32 },
    epic:      { name: '史詩', color: '#c084fc', affixes: 3, priceMult: 7,    statMult: 1.5,  sellRate: 0.38 },
    legendary: { name: '傳說', color: '#fbbf24', affixes: 4, priceMult: 16,   statMult: 1.85, sellRate: 0.45 }
  };
  // 若 rpg-core 已提供 RPG.RARITIES,呼叫時採用其順序/名稱/顏色 (容忍陣列或物件兩種形狀)
  function rarityOrder() {
    var ext = RPG.RARITIES;
    if (Array.isArray(ext) && ext.length) {
      var ids = [];
      ext.forEach(function (r) {
        if (typeof r === 'string') ids.push(r);
        else if (r && typeof r.id === 'string') ids.push(r.id);
      });
      if (ids.length) return ids;
    }
    if (isObj(ext) && keys(ext).length) {
      var known = RARITY_ORDER.filter(function (id) { return hasOwn(ext, id); });
      var extra = keys(ext).filter(function (id) { return RARITY_ORDER.indexOf(id) < 0; });
      if (known.length) return known.concat(extra);
    }
    return RARITY_ORDER.slice();
  }
  function rarityInfo(rarity) {
    var base = RARITY_INFO[rarity] || RARITY_INFO.common;
    var ext = RPG.RARITIES;
    var extInfo = null;
    if (isObj(ext) && isObj(ext[rarity])) extInfo = ext[rarity];
    if (Array.isArray(ext)) {
      for (var i = 0; i < ext.length; i++) {
        if (ext[i] && ext[i].id === rarity) { extInfo = ext[i]; break; }
      }
    }
    if (!extInfo) return base;
    return {
      name: str(extInfo.name, base.name),
      color: str(extInfo.color, base.color),
      affixes: isNum(extInfo.affixes) ? extInfo.affixes : base.affixes,
      priceMult: isNum(extInfo.priceMult) ? extInfo.priceMult : base.priceMult,
      statMult: isNum(extInfo.statMult) ? extInfo.statMult : base.statMult,
      sellRate: isNum(extInfo.sellRate) ? extInfo.sellRate : base.sellRate
    };
  }
  function rarityRank(rarity) {
    var order = rarityOrder();
    var idx = order.indexOf(rarity);
    if (idx >= 0) return idx;
    idx = RARITY_ORDER.indexOf(rarity);
    return idx >= 0 ? idx : 0;
  }
  function normalizeRarity(rarity, fallback) {
    if (typeof rarity === 'string' && rarityOrder().indexOf(rarity) >= 0) return rarity;
    if (typeof rarity === 'string' && RARITY_INFO[rarity]) return rarity;
    return fallback || 'common';
  }
  function rarityAtLeast(rarity, minRarity) {
    return rarityRank(rarity) >= rarityRank(minRarity);
  }
  function bumpRarity(rarity, steps) {
    var order = rarityOrder();
    var idx = clamp(rarityRank(rarity) + (steps || 0), 0, order.length - 1);
    return order[idx];
  }
  RPG.rarityColor = function (rarity) { return rarityInfo(normalizeRarity(rarity)).color; };
  RPG.rarityName = function (rarity) { return rarityInfo(normalizeRarity(rarity)).name; };
  RPG.rarityRank = rarityRank;
  RPG.RARITY_ORDER = RARITY_ORDER.slice();
  // 僅在兄弟模組未提供時才補上,避免覆寫 rpg-core 的定義
  if (!RPG.RARITIES) {
    RPG.RARITIES = deepClone(RARITY_INFO);
  }

  // ============================================================
  // 屬性 / 部位 / 類型標籤
  // ============================================================
  var STAT_KEYS = [
    'str', 'dex', 'int', 'vit', 'wis', 'luk',
    'hp', 'mp', 'critChance', 'critDamage', 'attackSpeed', 'moveSpeed',
    'dodge', 'blockChance', 'lifesteal', 'spellPower', 'healingPower',
    'armorPen', 'magicPen', 'hpRegen', 'mpRegen',
    'fireRes', 'coldRes', 'lightningRes', 'poisonRes', 'shadowRes', 'holyRes',
    'expBonus', 'goldBonus', 'luck'
  ];
  var STAT_LABELS = {
    str: '力量', dex: '敏捷', int: '智力', vit: '體力', wis: '智慧', luk: '幸運',
    hp: '生命上限', mp: '魔力上限', critChance: '爆擊率', critDamage: '爆擊傷害',
    attackSpeed: '攻擊速度', moveSpeed: '移動速度', dodge: '閃避率',
    blockChance: '格擋率', lifesteal: '生命竊取', spellPower: '法術強度',
    healingPower: '治療強度', armorPen: '護甲穿透', magicPen: '法術穿透',
    hpRegen: '生命回復', mpRegen: '魔力回復', fireRes: '火焰抗性',
    coldRes: '冰霜抗性', lightningRes: '閃電抗性', poisonRes: '毒素抗性',
    shadowRes: '暗影抗性', holyRes: '神聖抗性', expBonus: '經驗加成',
    goldBonus: '金幣加成', luck: '掉寶幸運'
  };
  // 百分比類屬性:tooltip 加 %,詞綴取整到小數一位
  var PERCENT_STATS = {
    critChance: 1, critDamage: 1, attackSpeed: 1, moveSpeed: 1, dodge: 1,
    blockChance: 1, lifesteal: 1, expBonus: 1, goldBonus: 1
  };
  var SLOT_LABELS = {
    weapon: '主手武器', offhand: '副手', head: '頭部', chest: '胸甲',
    legs: '腿部', feet: '腳部', hands: '手部', amulet: '項鍊',
    ring: '戒指', ring1: '戒指一', ring2: '戒指二'
  };
  var TYPE_LABELS = {
    weapon: '武器', armor: '防具', jewelry: '飾品', consumable: '消耗品',
    material: '材料', quest: '任務物品', gem: '寶石', misc: '雜項'
  };
  var WEAPON_LABELS = {
    sword: '劍', axe: '斧', mace: '錘', dagger: '匕首',
    bow: '弓', staff: '法杖', wand: '魔杖', spear: '長槍'
  };
  var ARMOR_LABELS = { cloth: '布甲', leather: '皮甲', mail: '鎖甲', plate: '板甲' };
  var EQUIP_SLOTS = ['weapon', 'offhand', 'head', 'chest', 'legs', 'feet', 'hands', 'amulet', 'ring1', 'ring2'];
  RPG.STAT_KEYS = STAT_KEYS.slice();
  RPG.STAT_LABELS = deepClone(STAT_LABELS);
  RPG.SLOT_LABELS = deepClone(SLOT_LABELS);
  RPG.TYPE_LABELS = deepClone(TYPE_LABELS);
  RPG.WEAPON_LABELS = deepClone(WEAPON_LABELS);
  RPG.ARMOR_LABELS = deepClone(ARMOR_LABELS);
  RPG.EQUIP_SLOTS = EQUIP_SLOTS.slice();
  RPG.INVENTORY_CAPACITY = 60;
  RPG.MAX_ENHANCE = 15;

  function emptyStats() {
    var out = {};
    STAT_KEYS.forEach(function (k) { out[k] = 0; });
    out.damageMin = 0;
    out.damageMax = 0;
    out.defense = 0;
    return out;
  }
  function addStatsInto(target, source, scale) {
    if (!isObj(source)) return target;
    var s = isNum(scale) ? scale : 1;
    STAT_KEYS.forEach(function (k) {
      if (isNum(source[k])) target[k] = (target[k] || 0) + source[k] * s;
    });
    if (isNum(source.damageMin)) target.damageMin = (target.damageMin || 0) + source.damageMin * s;
    if (isNum(source.damageMax)) target.damageMax = (target.damageMax || 0) + source.damageMax * s;
    if (isNum(source.defense)) target.defense = (target.defense || 0) + source.defense * s;
    return target;
  }
  function roundStats(stats) {
    STAT_KEYS.forEach(function (k) {
      if (!isNum(stats[k])) { stats[k] = 0; return; }
      stats[k] = PERCENT_STATS[k] ? round1(stats[k]) : Math.round(stats[k]);
    });
    stats.damageMin = Math.round(stats.damageMin || 0);
    stats.damageMax = Math.round(stats.damageMax || 0);
    if (stats.damageMax < stats.damageMin) stats.damageMax = stats.damageMin;
    stats.defense = Math.round(stats.defense || 0);
    return stats;
  }

  // ============================================================
  // 職業相容:別名對照 + 內建熟練度 (僅在 rpg-core 未定義 CLASSES 時使用)
  // ============================================================
  var CLASS_ALIASES = {
    fighter: 'warrior', knight: 'paladin', crusader: 'paladin',
    wizard: 'mage', sorcerer: 'mage', warlock: 'mage', necromancer: 'mage',
    priest: 'cleric', healer: 'cleric', druid: 'cleric',
    thief: 'rogue', assassin: 'rogue', ninja: 'rogue',
    archer: 'ranger', hunter: 'ranger', marksman: 'ranger',
    barbarian: 'warrior', berserker: 'warrior', monk: 'cleric', bard: 'rogue'
  };
  function canonicalClass(classId) {
    if (typeof classId !== 'string' || !classId) return null;
    var id = classId.toLowerCase();
    return CLASS_ALIASES[id] || id;
  }
  var BUILTIN_CLASS_PROFILES = {
    warrior: { weapons: ['sword', 'axe', 'mace', 'spear'], armors: ['mail', 'plate', 'leather'] },
    paladin: { weapons: ['sword', 'mace', 'spear'], armors: ['mail', 'plate'] },
    mage:    { weapons: ['staff', 'wand', 'dagger'], armors: ['cloth'] },
    cleric:  { weapons: ['mace', 'staff', 'wand'], armors: ['cloth', 'leather', 'mail'] },
    rogue:   { weapons: ['dagger', 'sword', 'bow'], armors: ['leather', 'cloth'] },
    ranger:  { weapons: ['bow', 'dagger', 'spear', 'sword'], armors: ['leather', 'mail', 'cloth'] }
  };
  // 從 RPG.CLASSES (陣列或物件,欄位名容忍多種寫法) 取出職業定義
  function classDef(classId) {
    var classes = RPG.CLASSES;
    if (!classes || !classId) return null;
    if (Array.isArray(classes)) {
      for (var i = 0; i < classes.length; i++) {
        if (classes[i] && (classes[i].id === classId || classes[i].id === canonicalClass(classId))) {
          return classes[i];
        }
      }
      return null;
    }
    if (isObj(classes)) {
      return classes[classId] || classes[canonicalClass(classId)] || null;
    }
    return null;
  }
  function proficiencyOf(classId) {
    var def = classDef(classId);
    if (def) {
      var weapons = def.weaponTypes || def.weapons || def.weaponProficiency ||
        (def.proficiencies && def.proficiencies.weapons) || null;
      var armors = def.armorTypes || def.armors || def.armorProficiency ||
        (def.proficiencies && def.proficiencies.armors) || null;
      if (Array.isArray(weapons) || Array.isArray(armors)) {
        return {
          weapons: Array.isArray(weapons) ? weapons : null,
          armors: Array.isArray(armors) ? armors : null
        };
      }
      return null; // core 有定義職業但沒給熟練度 -> 不額外限制
    }
    if (RPG.CLASSES) return null; // core 在場但查無此職業 -> 不用內建表擋人
    return BUILTIN_CLASS_PROFILES[canonicalClass(classId)] || null;
  }
  function classAllowed(classReq, classId) {
    if (!Array.isArray(classReq) || !classReq.length) return true;
    if (!classId) return false;
    var canon = canonicalClass(classId);
    for (var i = 0; i < classReq.length; i++) {
      if (classReq[i] === classId || canonicalClass(classReq[i]) === canon) return true;
    }
    return false;
  }

  // ============================================================
  // 物品模板建構器
  // ============================================================
  var ITEMS = {};
  function estimatePrice(t) {
    var lvl = Math.max(1, t.levelReq || 1);
    var base = 8 + lvl * lvl * 1.6 + lvl * 6;
    if (t.damage) base += (t.damage[0] + t.damage[1]) * 2.2;
    if (t.defense) base += t.defense * 3.1;
    var statSum = 0;
    keys(t.stats).forEach(function (k) {
      var v = Math.abs(t.stats[k] || 0);
      statSum += PERCENT_STATS[k] ? v * 6 : v * 4;
    });
    base += statSum;
    if (t.type === 'consumable' && t.useEffect) {
      base = 6 + (t.useEffect.amount || 0) * 0.55 + lvl * 2;
      if (t.useEffect.kind === 'revive') base *= 6;
      if (t.useEffect.kind === 'teleport') base *= 2.4;
      if (t.useEffect.kind === 'buff') base *= 1.7;
    }
    if (t.type === 'material') base = 4 + lvl * lvl * 0.35;
    if (t.type === 'gem') base = 40 + lvl * lvl * 1.1 + statSum * 1.2;
    if (t.type === 'quest') base = 1;
    base *= rarityInfo(t.rarity).priceMult;
    if (t.sockets) base *= 1 + t.sockets * 0.35;
    return Math.max(1, Math.round(base));
  }
  function defItem(id, name, icon, type, slot, opts) {
    opts = opts || {};
    var t = {
      id: id,
      name: name,
      icon: icon || '📦',
      type: type,
      slot: slot || null,
      weaponType: opts.weaponType || null,
      armorType: opts.armorType || null,
      rarity: normalizeRarity(opts.rarity),
      levelReq: clampInt(isNum(opts.levelReq) ? opts.levelReq : 1, 1, 100),
      classReq: Array.isArray(opts.classReq) && opts.classReq.length ? opts.classReq.slice() : null,
      damage: Array.isArray(opts.damage) ? [opts.damage[0], opts.damage[1]] : null,
      defense: isNum(opts.defense) ? opts.defense : 0,
      stats: isObj(opts.stats) ? deepClone(opts.stats) : {},
      price: 0,
      desc: str(opts.desc),
      stackable: !!opts.stackable,
      maxStack: opts.stackable ? clampInt(opts.maxStack || 99, 1, 999) : 1,
      useEffect: isObj(opts.useEffect) ? deepClone(opts.useEffect) : null,
      sockets: clampInt(opts.sockets || 0, 0, 3),
      setId: opts.setId || null,
      bindOnEquip: !!opts.bindOnEquip,
      tags: Array.isArray(opts.tags) ? opts.tags.slice() : []
    };
    t.price = isNum(opts.price) ? Math.max(0, Math.round(opts.price)) : estimatePrice(t);
    if (ITEMS[id]) throw new Error('重複的物品 id: ' + id);
    ITEMS[id] = t;
    return t;
  }
  // 依等級縮放一組基礎屬性,讓同家族不同階級有真實差異
  function scaledStats(base, level, rarity) {
    var out = {};
    var mult = (0.55 + level * 0.11) * rarityInfo(rarity).statMult;
    keys(base).forEach(function (k) {
      var v = base[k] * mult;
      out[k] = PERCENT_STATS[k] ? round1(v) : Math.max(1, Math.round(v));
    });
    return out;
  }

  // ---- 武器:8 種武器類型 x 6 階,各有攻速/爆擊/主屬性定位 ----
  var WEAPON_PROFILES = {
    sword:  { icon: '🗡️', dmg: [7, 12],  primary: 'str', crit: 2,  classes: ['warrior', 'paladin', 'rogue', 'ranger'], desc: '攻守兼備的標準近戰武器。' },
    axe:    { icon: '🪓', dmg: [9, 16],  primary: 'str', crit: 3,  classes: ['warrior'], desc: '沉重而致命,每一斧都帶著破甲的氣勢。' },
    mace:   { icon: '🔨', dmg: [6, 13],  primary: 'str', crit: 1,  classes: ['warrior', 'paladin', 'cleric'], desc: '鈍擊專精,對亡靈與重甲敵人尤其有效。' },
    dagger: { icon: '🔪', dmg: [4, 9],   primary: 'dex', crit: 6,  classes: ['rogue', 'ranger', 'mage'], desc: '輕巧迅速,適合尋找敵人破綻一擊斃命。' },
    bow:    { icon: '🏹', dmg: [6, 14],  primary: 'dex', crit: 4,  classes: ['ranger', 'rogue'], desc: '在敵人靠近之前就結束戰鬥。' },
    staff:  { icon: '🪄', dmg: [5, 11],  primary: 'int', crit: 2,  classes: ['mage', 'cleric'], desc: '蘊含魔力的長杖,施法者的第二生命。' },
    wand:   { icon: '✨', dmg: [3, 8],   primary: 'int', crit: 3,  classes: ['mage', 'cleric'], desc: '小巧的魔杖,施法速度快但威力稍遜。' },
    spear:  { icon: '🔱', dmg: [8, 15],  primary: 'dex', crit: 2,  classes: ['warrior', 'paladin', 'ranger'], desc: '攻擊距離長,衝鋒時威力驚人。' }
  };
  var WEAPON_TIER_NAMES = {
    sword:  ['訓練木劍', '鐵製長劍', '騎士鋼劍', '秘銀細劍', '龍鱗大劍', '星隕神劍'],
    axe:    ['伐木斧', '戰斧', '雙刃巨斧', '黑曜石戰斧', '熔火巨斧', '裂天斧'],
    mace:   ['木槌', '鐵頭錘', '晨星錘', '聖光戰錘', '雷霆之錘', '審判之錘'],
    dagger: ['小刀', '匕首', '刺客短刃', '影襲匕首', '毒牙', '虛空之刺'],
    bow:    ['短弓', '獵弓', '長弓', '精靈之弓', '風語者', '射日弓'],
    staff:  ['學徒法杖', '橡木法杖', '水晶法杖', '奧術法杖', '龍骨法杖', '世界樹之杖'],
    wand:   ['樹枝魔杖', '學徒魔杖', '紫檀魔杖', '星塵魔杖', '鳳凰羽魔杖', '命運魔杖'],
    spear:  ['竹槍', '鐵槍', '騎兵長槍', '龍騎槍', '破軍槍', '天穹之槍']
  };
  var TIER_LEVELS = [1, 5, 12, 22, 35, 50];
  var TIER_RARITIES = ['common', 'uncommon', 'rare', 'rare', 'epic', 'legendary'];
  keys(WEAPON_PROFILES).forEach(function (wtype) {
    var prof = WEAPON_PROFILES[wtype];
    for (var tier = 0; tier < 6; tier++) {
      var lvl = TIER_LEVELS[tier];
      var rarity = TIER_RARITIES[tier];
      var dmgMult = (0.7 + lvl * 0.16) * rarityInfo(rarity).statMult;
      var dMin = Math.max(1, Math.round(prof.dmg[0] * dmgMult));
      var dMax = Math.max(dMin + 1, Math.round(prof.dmg[1] * dmgMult));
      var stats = {};
      stats[prof.primary] = Math.max(1, Math.round((2 + lvl * 0.55) * rarityInfo(rarity).statMult));
      if (prof.crit) stats.critChance = round1(prof.crit * (0.6 + tier * 0.28));
      if (wtype === 'staff' || wtype === 'wand') {
        stats.spellPower = Math.round((3 + lvl * 0.9) * rarityInfo(rarity).statMult);
        stats.mp = Math.round(10 + lvl * 2.4);
      }
      if (wtype === 'dagger') stats.attackSpeed = round1(4 + tier * 2.2);
      if (wtype === 'bow') stats.dex = (stats.dex || 0) + Math.round(lvl * 0.3);
      if (wtype === 'mace') stats.vit = Math.round(1 + lvl * 0.3);
      if (tier >= 4) stats.luk = Math.round(2 + tier * 2);
      defItem('w_' + wtype + '_' + (tier + 1), WEAPON_TIER_NAMES[wtype][tier], prof.icon,
        'weapon', 'weapon', {
          weaponType: wtype, rarity: rarity, levelReq: lvl, classReq: prof.classes,
          damage: [dMin, dMax], stats: stats,
          sockets: tier >= 5 ? 2 : (tier >= 3 ? 1 : 0),
          desc: prof.desc, tags: ['weapon', wtype]
        });
    }
  });

  // ---- 防具:4 種甲 x 5 部位 x 3 階 + 盾牌 6 階 ----
  var ARMOR_PROFILES = {
    cloth:   { icon: '👘', defMult: 0.45, stats: { int: 3, wis: 2, mp: 14 }, classes: ['mage', 'cleric', 'rogue', 'ranger'], label: '布甲' },
    leather: { icon: '🧥', defMult: 0.75, stats: { dex: 3, luk: 1, dodge: 1.2 }, classes: ['rogue', 'ranger', 'warrior', 'cleric'], label: '皮甲' },
    mail:    { icon: '⛓️', defMult: 1.1,  stats: { str: 2, vit: 3, hp: 16 }, classes: ['warrior', 'paladin', 'cleric', 'ranger'], label: '鎖甲' },
    plate:   { icon: '🛡️', defMult: 1.55, stats: { str: 3, vit: 4, hp: 24 }, classes: ['warrior', 'paladin'], label: '板甲' }
  };
  var ARMOR_SLOT_INFO = {
    head:  { label: '頭盔', defShare: 0.55, statShare: 0.7 },
    chest: { label: '胸甲', defShare: 1.0,  statShare: 1.0 },
    legs:  { label: '腿甲', defShare: 0.8,  statShare: 0.85 },
    feet:  { label: '靴子', defShare: 0.45, statShare: 0.6 },
    hands: { label: '手套', defShare: 0.45, statShare: 0.6 }
  };
  var ARMOR_TIER_PREFIX = {
    cloth:   ['粗布', '絲綢', '星紋'],
    leather: ['獸皮', '硬化皮', '影鱗皮'],
    mail:    ['鐵環', '鋼環', '秘銀環'],
    plate:   ['鐵製', '精鋼', '龍鱗']
  };
  var ARMOR_TIER_LEVELS = [1, 12, 26];
  var ARMOR_TIER_RARITIES = ['common', 'rare', 'epic'];
  keys(ARMOR_PROFILES).forEach(function (atype) {
    var prof = ARMOR_PROFILES[atype];
    keys(ARMOR_SLOT_INFO).forEach(function (slot) {
      var slotInfo = ARMOR_SLOT_INFO[slot];
      for (var tier = 0; tier < 3; tier++) {
        var lvl = ARMOR_TIER_LEVELS[tier];
        var rarity = ARMOR_TIER_RARITIES[tier];
        var defense = Math.max(1, Math.round(
          (3 + lvl * 0.85) * prof.defMult * slotInfo.defShare * rarityInfo(rarity).statMult));
        var baseStats = {};
        keys(prof.stats).forEach(function (k) { baseStats[k] = prof.stats[k] * slotInfo.statShare; });
        var stats = scaledStats(baseStats, lvl, rarity);
        if (slot === 'feet') stats.moveSpeed = round1(2 + tier * 3);
        if (slot === 'hands' && atype !== 'cloth') stats.critChance = round1(1 + tier * 1.5);
        if (slot === 'head' && atype === 'cloth') stats.wis = (stats.wis || 0) + 2 + tier * 3;
        defItem('a_' + atype + '_' + slot + '_' + (tier + 1),
          ARMOR_TIER_PREFIX[atype][tier] + prof.label + slotInfo.label, prof.icon,
          'armor', slot, {
            armorType: atype, rarity: rarity, levelReq: lvl, classReq: prof.classes,
            defense: defense, stats: stats,
            sockets: (tier === 2 && slot === 'chest') ? 1 : 0,
            desc: ARMOR_LABELS[atype] + '防具,' + slotInfo.label + '部位。',
            tags: ['armor', atype, slot]
          });
      }
    });
  });
  var SHIELD_NAMES = ['木盾', '鐵盾', '騎士盾', '塔盾', '龍鱗盾', '不落之盾'];
  for (var shTier = 0; shTier < 6; shTier++) {
    var shLvl = TIER_LEVELS[shTier];
    var shRarity = TIER_RARITIES[shTier];
    defItem('shield_' + (shTier + 1), SHIELD_NAMES[shTier], '🛡️', 'armor', 'offhand', {
      armorType: shTier >= 2 ? 'plate' : 'mail', rarity: shRarity, levelReq: shLvl,
      classReq: ['warrior', 'paladin', 'cleric'],
      defense: Math.round((4 + shLvl * 0.95) * rarityInfo(shRarity).statMult),
      stats: {
        vit: Math.round((2 + shLvl * 0.4) * rarityInfo(shRarity).statMult),
        blockChance: round1(5 + shTier * 3.4),
        hp: Math.round(12 + shLvl * 2.2)
      },
      sockets: shTier >= 4 ? 1 : 0,
      desc: '副手盾牌,提高格擋與生存能力。', tags: ['armor', 'shield', 'offhand']
    });
  }

  // ---- 飾品:項鍊 8 + 戒指 10 ----
  var AMULETS = [
    ['amulet_1', '木製護符', 1, 'common', { vit: 2, hp: 15 }, '刻著簡單符文的木頭護符。'],
    ['amulet_2', '幸運四葉草墜', 4, 'uncommon', { luk: 5, critChance: 1.5 }, '據說能帶來好運。'],
    ['amulet_3', '藍寶石項鍊', 10, 'uncommon', { int: 6, mp: 40, spellPower: 5 }, '藍寶石在光線下閃著深邃的光。'],
    ['amulet_4', '獵人獠牙墜', 14, 'rare', { dex: 9, critChance: 3, attackSpeed: 3 }, '取自荒野巨獸的獠牙。'],
    ['amulet_5', '聖光十字架', 18, 'rare', { wis: 10, healingPower: 14, holyRes: 12 }, '散發著溫暖的微光。'],
    ['amulet_6', '龍心護符', 28, 'epic', { str: 14, vit: 12, hp: 160, fireRes: 18 }, '以龍的心臟碎片製成,仍微微搏動。'],
    ['amulet_7', '虛空之眼', 40, 'epic', { int: 18, spellPower: 34, magicPen: 10, shadowRes: 20 }, '凝視它太久,會聽見低語。'],
    ['amulet_8', '命運之輪', 50, 'legendary', { str: 12, dex: 12, int: 12, vit: 12, wis: 12, luk: 12, expBonus: 8 }, '傳說中能扭轉命運的圓環。']
  ];
  AMULETS.forEach(function (row) {
    defItem(row[0], row[1], '📿', 'jewelry', 'amulet', {
      levelReq: row[2], rarity: row[3], stats: row[4], desc: row[5],
      sockets: row[3] === 'legendary' ? 1 : 0, tags: ['jewelry', 'amulet']
    });
  });
  var RINGS = [
    ['ring_1', '銅戒指', 1, 'common', { str: 1 }, '最普通的銅戒。'],
    ['ring_2', '敏捷之戒', 3, 'uncommon', { dex: 4, moveSpeed: 2 }, '戴上後腳步輕盈。'],
    ['ring_3', '智慧之戒', 6, 'uncommon', { int: 4, mp: 25 }, '思緒變得清晰。'],
    ['ring_4', '生命之戒', 9, 'uncommon', { vit: 4, hp: 45, hpRegen: 1 }, '緩緩回復佩戴者的生命。'],
    ['ring_5', '爆擊之戒', 13, 'rare', { critChance: 4, critDamage: 10 }, '專為致命一擊而生。'],
    ['ring_6', '吸血鬼之戒', 17, 'rare', { lifesteal: 3.5, str: 6 }, '汲取敵人的生命為己用。'],
    ['ring_7', '元素抗性戒', 21, 'rare', { fireRes: 12, coldRes: 12, lightningRes: 12 }, '三種元素在戒面上流轉。'],
    ['ring_8', '財富之戒', 25, 'epic', { luk: 10, goldBonus: 12, expBonus: 4 }, '商人們夢寐以求的戒指。'],
    ['ring_9', '影舞者之戒', 36, 'epic', { dex: 16, dodge: 5, critChance: 5, attackSpeed: 6 }, '身影如影,舞步如風。'],
    ['ring_10', '諸神黃昏之戒', 50, 'legendary', { str: 15, int: 15, critDamage: 25, spellPower: 25, hp: 200 }, '戴上它的人,聽見了諸神的輓歌。']
  ];
  RINGS.forEach(function (row) {
    defItem(row[0], row[1], '💍', 'jewelry', 'ring', {
      levelReq: row[2], rarity: row[3], stats: row[4], desc: row[5],
      tags: ['jewelry', 'ring']
    });
  });

  // ---- 消耗品:藥水 / 食物 / 卷軸 / 炸彈 ----
  function consumable(id, name, icon, levelReq, rarity, useEffect, desc, price) {
    return defItem(id, name, icon, 'consumable', null, {
      levelReq: levelReq, rarity: rarity, useEffect: useEffect, desc: desc,
      stackable: true, maxStack: 99, price: price, tags: ['consumable', useEffect.kind]
    });
  }
  consumable('pot_hp_s', '小型生命藥水', '🧪', 1, 'common', { kind: 'heal', amount: 60 }, '回復 60 點生命。', 25);
  consumable('pot_hp_m', '中型生命藥水', '🧪', 8, 'uncommon', { kind: 'heal', amount: 180 }, '回復 180 點生命。', 70);
  consumable('pot_hp_l', '大型生命藥水', '🧪', 18, 'rare', { kind: 'heal', amount: 450 }, '回復 450 點生命。', 180);
  consumable('pot_hp_xl', '極效生命藥水', '⚗️', 32, 'epic', { kind: 'heal', amount: 1000 }, '回復 1000 點生命。', 450);
  consumable('pot_mp_s', '小型魔力藥水', '🔮', 1, 'common', { kind: 'mana', amount: 40 }, '回復 40 點魔力。', 25);
  consumable('pot_mp_m', '中型魔力藥水', '🔮', 8, 'uncommon', { kind: 'mana', amount: 120 }, '回復 120 點魔力。', 70);
  consumable('pot_mp_l', '大型魔力藥水', '🔮', 18, 'rare', { kind: 'mana', amount: 300 }, '回復 300 點魔力。', 180);
  consumable('pot_mp_xl', '極效魔力藥水', '⚗️', 32, 'epic', { kind: 'mana', amount: 650 }, '回復 650 點魔力。', 450);
  consumable('pot_elixir', '萬能靈藥', '🍶', 25, 'epic', { kind: 'heal', amount: 700, status: 'elixir', duration: 60 }, '回復 700 生命,並在 60 秒內持續回復。', 800);
  consumable('pot_antidote', '解毒劑', '💊', 3, 'common', { kind: 'buff', amount: 0, status: 'antidote', duration: 1 }, '解除中毒狀態。', 40);
  consumable('pot_strength', '力量藥劑', '💪', 6, 'uncommon', { kind: 'buff', amount: 15, status: 'strength_up', duration: 180 }, '180 秒內力量 +15。', 120);
  consumable('pot_agility', '敏捷藥劑', '🌪️', 6, 'uncommon', { kind: 'buff', amount: 15, status: 'agility_up', duration: 180 }, '180 秒內敏捷 +15。', 120);
  consumable('pot_intellect', '智慧藥劑', '🧠', 6, 'uncommon', { kind: 'buff', amount: 15, status: 'intellect_up', duration: 180 }, '180 秒內智力 +15。', 120);
  consumable('pot_ironskin', '鐵皮藥劑', '🛡️', 10, 'rare', { kind: 'buff', amount: 30, status: 'ironskin', duration: 180 }, '180 秒內防禦 +30。', 220);
  consumable('pot_haste', '加速藥劑', '⚡', 12, 'rare', { kind: 'buff', amount: 20, status: 'haste', duration: 120 }, '120 秒內攻擊與移動速度 +20%。', 260);
  consumable('pot_luck', '幸運藥劑', '🍀', 15, 'rare', { kind: 'buff', amount: 25, status: 'luck_up', duration: 600 }, '600 秒內掉寶幸運 +25。', 500);
  consumable('food_bread', '麵包', '🍞', 1, 'common', { kind: 'heal', amount: 35, status: 'well_fed', duration: 300 }, '回復 35 生命,吃飽喝足。', 10);
  consumable('food_meat', '烤肉', '🍖', 4, 'common', { kind: 'heal', amount: 110, status: 'well_fed', duration: 600 }, '回復 110 生命,香氣四溢。', 35);
  consumable('food_soup', '蔬菜濃湯', '🍲', 7, 'uncommon', { kind: 'heal', amount: 200, status: 'well_fed', duration: 900 }, '回復 200 生命,暖心暖胃。', 80);
  consumable('food_feast', '英雄盛宴', '🍗', 20, 'rare', { kind: 'buff', amount: 20, status: 'feast', duration: 1800 }, '全屬性 +20,持續 30 分鐘。', 600);
  consumable('scroll_teleport', '回城卷軸', '📜', 1, 'common', { kind: 'teleport', amount: 0, status: 'town' }, '傳送回最近的城鎮。', 60);
  consumable('scroll_escape', '逃脫卷軸', '📜', 5, 'uncommon', { kind: 'teleport', amount: 0, status: 'dungeon_entrance' }, '傳送回地城入口。', 150);
  consumable('scroll_fireball', '火球術卷軸', '🔥', 8, 'uncommon', { kind: 'damage', amount: 160, status: 'fire' }, '對目標造成 160 點火焰傷害。', 130);
  consumable('scroll_frost', '冰霜新星卷軸', '❄️', 14, 'rare', { kind: 'damage', amount: 280, status: 'frost' }, '對目標造成 280 點冰霜傷害並減速。', 300);
  consumable('scroll_lightning', '連鎖閃電卷軸', '🌩️', 22, 'rare', { kind: 'damage', amount: 450, status: 'lightning' }, '對目標造成 450 點閃電傷害。', 520);
  consumable('scroll_revive', '復活卷軸', '🕊️', 15, 'epic', { kind: 'revive', amount: 50 }, '復活一名倒下的同伴,回復 50% 生命。', 1500);
  consumable('bomb_small', '土製炸彈', '💣', 5, 'common', { kind: 'damage', amount: 90, status: 'physical' }, '對目標造成 90 點爆炸傷害。', 55);
  consumable('bomb_fire', '燃燒瓶', '🧨', 11, 'uncommon', { kind: 'damage', amount: 210, status: 'fire' }, '對目標造成 210 點火焰傷害。', 160);
  consumable('bomb_frost', '冰凍炸彈', '🧊', 19, 'rare', { kind: 'damage', amount: 360, status: 'frost' }, '對目標造成 360 點冰霜傷害。', 380);
  consumable('bomb_void', '虛空炸彈', '🌌', 34, 'epic', { kind: 'damage', amount: 800, status: 'shadow' }, '對目標造成 800 點暗影傷害。', 950);

  // ---- 材料:礦石 / 草藥 / 皮革 / 寶石原料 / 精華 ----
  function material(id, name, icon, levelReq, rarity, desc, tags) {
    return defItem(id, name, icon, 'material', null, {
      levelReq: levelReq, rarity: rarity, desc: desc,
      stackable: true, maxStack: 999, tags: ['material'].concat(tags || [])
    });
  }
  material('mat_iron_ore', '鐵礦石', '⛏️', 1, 'common', '鍛造的基本材料。', ['ore']);
  material('mat_copper_ore', '銅礦石', '⛏️', 1, 'common', '柔軟易加工的金屬礦。', ['ore']);
  material('mat_silver_ore', '銀礦石', '⛏️', 8, 'uncommon', '對亡靈有特殊效果的貴金屬。', ['ore']);
  material('mat_gold_ore', '金礦石', '⛏️', 14, 'rare', '閃閃發亮,價值不菲。', ['ore']);
  material('mat_mithril_ore', '秘銀礦石', '⛏️', 24, 'rare', '輕如羽毛,堅如鋼鐵。', ['ore']);
  material('mat_adamantite', '精金礦石', '⛏️', 36, 'epic', '傳說中無堅不摧的金屬。', ['ore']);
  material('mat_herb', '藥草', '🌿', 1, 'common', '製作藥水的基礎草藥。', ['herb']);
  material('mat_moonflower', '月光花', '🌸', 9, 'uncommon', '只在月夜綻放的花。', ['herb']);
  material('mat_dragonherb', '龍息草', '🌶️', 20, 'rare', '葉片帶著灼熱的氣息。', ['herb']);
  material('mat_starpetal', '星瓣花', '🌟', 33, 'epic', '花瓣如星辰般閃爍。', ['herb']);
  material('mat_leather', '粗糙皮革', '🐄', 1, 'common', '製皮的基本材料。', ['leather']);
  material('mat_thick_leather', '厚皮革', '🦬', 10, 'uncommon', '堅韌耐用的皮革。', ['leather']);
  material('mat_shadow_leather', '影皮', '🦇', 22, 'rare', '能吸收光線的奇異皮革。', ['leather']);
  material('mat_dragon_scale', '龍鱗', '🐉', 35, 'epic', '龍的鱗片,刀槍不入。', ['leather', 'dragon']);
  material('mat_gem_shard', '寶石碎片', '💎', 5, 'uncommon', '打磨寶石剩下的碎片。', ['gem']);
  material('mat_essence_magic', '魔法精華', '✨', 7, 'uncommon', '分解魔法物品得到的精華。', ['essence']);
  material('mat_essence_rare', '稀有精華', '💠', 16, 'rare', '蘊含強大魔力的精華。', ['essence']);
  material('mat_essence_epic', '史詩精華', '🔷', 28, 'epic', '極為珍貴的魔法精華。', ['essence']);
  material('mat_essence_legend', '傳說精華', '🌠', 42, 'legendary', '只存在於傳說中的精華。', ['essence']);
  material('mat_bone', '獸骨', '🦴', 2, 'common', '可以製作成武器或飾品。', ['bone']);
  material('mat_silk', '絲綢', '🧵', 6, 'uncommon', '細緻柔滑的布料。', ['cloth']);
  material('mat_wood', '橡木', '🪵', 1, 'common', '堅硬的木材。', ['wood']);
  material('mat_enchant_dust', '附魔粉塵', '🌫️', 12, 'rare', '強化與附魔所需的粉塵。', ['essence']);

  // ---- 鑲嵌寶石 ----
  function gem(id, name, icon, levelReq, rarity, stats, desc) {
    return defItem(id, name, icon, 'gem', null, {
      levelReq: levelReq, rarity: rarity, stats: stats, desc: desc,
      stackable: true, maxStack: 99, tags: ['gem', 'socket']
    });
  }
  gem('gem_ruby_s', '小紅寶石', '🔴', 5, 'uncommon', { str: 4 }, '鑲嵌後力量 +4。');
  gem('gem_ruby_l', '大紅寶石', '🔴', 22, 'rare', { str: 11, critDamage: 5 }, '鑲嵌後力量 +11、爆擊傷害 +5%。');
  gem('gem_emerald_s', '小翡翠', '🟢', 5, 'uncommon', { dex: 4 }, '鑲嵌後敏捷 +4。');
  gem('gem_emerald_l', '大翡翠', '🟢', 22, 'rare', { dex: 11, critChance: 2.5 }, '鑲嵌後敏捷 +11、爆擊率 +2.5%。');
  gem('gem_sapphire_s', '小藍寶石', '🔵', 5, 'uncommon', { int: 4, mp: 20 }, '鑲嵌後智力 +4、魔力 +20。');
  gem('gem_sapphire_l', '大藍寶石', '🔵', 22, 'rare', { int: 11, spellPower: 12 }, '鑲嵌後智力 +11、法術強度 +12。');
  gem('gem_topaz_s', '小黃玉', '🟡', 5, 'uncommon', { luk: 4 }, '鑲嵌後幸運 +4。');
  gem('gem_topaz_l', '大黃玉', '🟡', 22, 'rare', { luk: 11, goldBonus: 4 }, '鑲嵌後幸運 +11、金幣加成 +4%。');
  gem('gem_diamond', '鑽石', '💎', 30, 'epic', { vit: 12, hp: 140, defense: 8 }, '鑲嵌後體力 +12、生命 +140、防禦 +8。');
  gem('gem_onyx', '黑瑪瑙', '⚫', 30, 'epic', { shadowRes: 18, lifesteal: 2 }, '鑲嵌後暗影抗性 +18、生命竊取 +2%。');
  gem('gem_pearl', '深海珍珠', '⚪', 18, 'rare', { wis: 9, healingPower: 12, mpRegen: 2 }, '鑲嵌後智慧 +9、治療強度 +12。');
  gem('gem_star', '星辰石', '⭐', 45, 'legendary', { str: 8, dex: 8, int: 8, vit: 8, wis: 8, luk: 8 }, '鑲嵌後全屬性 +8。');

  // ---- 任務物品與雜項 ----
  function questItem(id, name, icon, desc) {
    return defItem(id, name, icon, 'quest', null, {
      levelReq: 1, rarity: 'rare', desc: desc, price: 0,
      bindOnEquip: true, tags: ['quest']
    });
  }
  questItem('quest_letter', '密封的信件', '✉️', '要交給村長的信,不可拆閱。');
  questItem('quest_key_bronze', '青銅鑰匙', '🗝️', '開啟地城第一層大門的鑰匙。');
  questItem('quest_key_silver', '白銀鑰匙', '🗝️', '開啟地城第二層大門的鑰匙。');
  questItem('quest_key_gold', '黃金鑰匙', '🔑', '開啟寶庫大門的鑰匙。');
  questItem('quest_amulet_broken', '破損的護身符', '🧿', '某位冒險者遺留的護身符。');
  questItem('quest_dragon_egg', '龍蛋', '🥚', '溫熱的龍蛋,似乎快要孵化了。');
  questItem('quest_ancient_tablet', '古代石板', '🪨', '刻著失傳文字的石板。');
  questItem('quest_royal_seal', '王室印璽', '👑', '王國權力的象徵,務必妥善保管。');
  questItem('quest_crystal_heart', '水晶之心', '💖', '地城核心的水晶,脈動著魔力。');
  questItem('quest_map_fragment', '藏寶圖碎片', '🗺️', '集齊四片就能拼出完整藏寶圖。');
  defItem('misc_rope', '繩索', '🪢', 'misc', null, {
    levelReq: 1, rarity: 'common', stackable: true, maxStack: 20, price: 15,
    desc: '探險必備的繩索。', tags: ['misc', 'tool']
  });
  defItem('misc_torch', '火把', '🔦', 'misc', null, {
    levelReq: 1, rarity: 'common', stackable: true, maxStack: 20, price: 8,
    desc: '照亮黑暗的地城。', tags: ['misc', 'tool']
  });
  defItem('misc_lockpick', '開鎖工具', '🧷', 'misc', null, {
    levelReq: 3, rarity: 'uncommon', stackable: true, maxStack: 50, price: 45,
    desc: '開啟上鎖寶箱的工具。', tags: ['misc', 'tool']
  });
  defItem('misc_compass', '魔法羅盤', '🧭', 'misc', null, {
    levelReq: 8, rarity: 'rare', price: 400,
    desc: '永遠指向最近的寶藏。', tags: ['misc', 'tool']
  });
  defItem('misc_bag', '旅行背包', '🎒', 'misc', null, {
    levelReq: 5, rarity: 'uncommon', price: 300,
    desc: '結實耐用的旅行背包。', tags: ['misc']
  });
  defItem('misc_lucky_coin', '幸運金幣', '🪙', 'misc', null, {
    levelReq: 1, rarity: 'rare', price: 999, stats: { luk: 3 },
    desc: '正面永遠朝上的金幣。', tags: ['misc', 'luck']
  });

  RPG.ITEMS = ITEMS;
  RPG.itemTemplate = function (templateId) { return ITEMS[templateId] || null; };
  RPG.allItemTemplates = function () {
    return keys(ITEMS).map(function (id) { return ITEMS[id]; });
  };
  RPG.itemCount = function () { return keys(ITEMS).length; };

  // ============================================================
  // 詞綴:前綴/後綴,依稀有度與部位適用性滾動
  // slots 可填部位 (weapon/head/...) 或大類 (armor/jewelry/any)
  // ============================================================
  var AFFIX_ROWS = [
    // id, 前綴, 後綴, 屬性, min, max, 最低稀有度, 適用部位, 等級縮放
    ['af_str', '強壯的', '之力量', 'str', 2, 6, 'uncommon', ['weapon', 'hands', 'ring', 'amulet'], 0.22],
    ['af_str_big', '巨人的', '之巨力', 'str', 6, 14, 'epic', ['weapon', 'chest', 'hands'], 0.3],
    ['af_dex', '靈巧的', '之敏捷', 'dex', 2, 6, 'uncommon', ['weapon', 'feet', 'hands', 'ring'], 0.22],
    ['af_dex_big', '疾風的', '之疾風', 'dex', 6, 14, 'epic', ['weapon', 'feet', 'legs'], 0.3],
    ['af_int', '聰慧的', '之智慧', 'int', 2, 6, 'uncommon', ['weapon', 'head', 'amulet', 'ring'], 0.22],
    ['af_int_big', '奧術的', '之奧術', 'int', 6, 14, 'epic', ['weapon', 'head', 'chest'], 0.3],
    ['af_vit', '堅韌的', '之堅韌', 'vit', 2, 6, 'uncommon', ['armor', 'offhand', 'amulet'], 0.22],
    ['af_vit_big', '不朽的', '之不朽', 'vit', 6, 14, 'epic', ['armor', 'offhand'], 0.3],
    ['af_wis', '睿智的', '之睿智', 'wis', 2, 6, 'uncommon', ['head', 'amulet', 'weapon'], 0.22],
    ['af_luk', '幸運的', '之幸運', 'luk', 2, 7, 'uncommon', ['any'], 0.2],
    ['af_hp', '生命的', '之生命', 'hp', 15, 45, 'uncommon', ['armor', 'amulet', 'ring'], 1.6],
    ['af_hp_big', '巨龍的', '之龍血', 'hp', 60, 160, 'epic', ['chest', 'legs', 'amulet'], 2.4],
    ['af_mp', '魔力的', '之魔力', 'mp', 12, 36, 'uncommon', ['head', 'chest', 'amulet', 'ring'], 1.3],
    ['af_crit', '銳利的', '之銳利', 'critChance', 1, 3, 'rare', ['weapon', 'hands', 'ring'], 0.05],
    ['af_crit_big', '致命的', '之致命', 'critChance', 3, 6, 'epic', ['weapon', 'amulet'], 0.07],
    ['af_critdmg', '殘暴的', '之殘暴', 'critDamage', 4, 10, 'rare', ['weapon', 'hands', 'amulet'], 0.16],
    ['af_speed', '迅捷的', '之迅捷', 'attackSpeed', 2, 6, 'rare', ['weapon', 'hands', 'feet'], 0.09],
    ['af_move', '輕盈的', '之輕盈', 'moveSpeed', 2, 6, 'uncommon', ['feet', 'legs'], 0.08],
    ['af_dodge', '閃爍的', '之閃爍', 'dodge', 1, 3.5, 'rare', ['feet', 'legs', 'amulet'], 0.05],
    ['af_block', '守護的', '之守護', 'blockChance', 2, 6, 'rare', ['offhand'], 0.09],
    ['af_lifesteal', '嗜血的', '之嗜血', 'lifesteal', 1, 3, 'epic', ['weapon', 'ring'], 0.04],
    ['af_spell', '秘法的', '之秘法', 'spellPower', 4, 12, 'rare', ['weapon', 'head', 'amulet'], 0.42],
    ['af_heal', '慈悲的', '之慈悲', 'healingPower', 4, 12, 'rare', ['weapon', 'amulet', 'hands'], 0.42],
    ['af_armorpen', '破甲的', '之破甲', 'armorPen', 3, 9, 'rare', ['weapon'], 0.3],
    ['af_magicpen', '穿魔的', '之穿魔', 'magicPen', 3, 9, 'rare', ['weapon'], 0.3],
    ['af_hpregen', '再生的', '之再生', 'hpRegen', 1, 4, 'rare', ['armor', 'ring', 'amulet'], 0.09],
    ['af_mpregen', '冥想的', '之冥想', 'mpRegen', 1, 3, 'rare', ['head', 'amulet', 'ring'], 0.07],
    ['af_fire_res', '抗火的', '之抗火', 'fireRes', 5, 14, 'uncommon', ['armor', 'ring', 'amulet'], 0.3],
    ['af_cold_res', '抗寒的', '之抗寒', 'coldRes', 5, 14, 'uncommon', ['armor', 'ring', 'amulet'], 0.3],
    ['af_lightning_res', '絕緣的', '之絕緣', 'lightningRes', 5, 14, 'uncommon', ['armor', 'ring', 'amulet'], 0.3],
    ['af_poison_res', '抗毒的', '之抗毒', 'poisonRes', 5, 14, 'uncommon', ['armor', 'ring', 'amulet'], 0.3],
    ['af_shadow_res', '破暗的', '之破暗', 'shadowRes', 5, 14, 'rare', ['armor', 'amulet'], 0.3],
    ['af_holy_res', '褻瀆的', '之褻瀆', 'holyRes', 5, 14, 'rare', ['armor', 'amulet'], 0.3],
    ['af_exp', '博學的', '之博學', 'expBonus', 2, 6, 'epic', ['head', 'amulet', 'ring'], 0.06],
    ['af_gold', '貪婪的', '之貪婪', 'goldBonus', 3, 9, 'rare', ['ring', 'amulet', 'hands'], 0.1],
    ['af_luck', '尋寶的', '之尋寶', 'luck', 3, 10, 'rare', ['head', 'amulet', 'ring'], 0.14],
    ['af_allstat', '完美的', '之完美', 'str', 3, 7, 'legendary', ['any'], 0.2],
    ['af_defense', '堅固的', '之堅固', 'defense', 3, 10, 'uncommon', ['armor', 'offhand'], 0.34],
    ['af_defense_big', '堡壘的', '之堡壘', 'defense', 10, 26, 'epic', ['chest', 'offhand', 'legs'], 0.5],
    ['af_damage', '鋒利的', '之鋒利', 'damageMax', 2, 7, 'uncommon', ['weapon'], 0.3],
    ['af_damage_big', '毀滅的', '之毀滅', 'damageMax', 7, 18, 'epic', ['weapon'], 0.45],
    ['af_bear', '熊之', '之熊力', 'str', 3, 8, 'rare', ['chest', 'hands', 'amulet'], 0.26],
    ['af_eagle', '鷹之', '之鷹眼', 'dex', 3, 8, 'rare', ['head', 'weapon', 'amulet'], 0.26],
    ['af_owl', '梟之', '之梟智', 'int', 3, 8, 'rare', ['head', 'weapon', 'amulet'], 0.26],
    ['af_turtle', '龜之', '之龜甲', 'vit', 3, 8, 'rare', ['armor', 'offhand'], 0.26],
    ['af_fox', '狐之', '之狐巧', 'luk', 3, 9, 'rare', ['any'], 0.24],
    ['af_dragon', '龍之', '之龍威', 'str', 5, 12, 'legendary', ['weapon', 'chest'], 0.34],
    ['af_phoenix', '鳳凰的', '之鳳凰', 'hpRegen', 2, 6, 'legendary', ['chest', 'amulet'], 0.12]
  ];
  var AFFIXES = AFFIX_ROWS.map(function (row) {
    return {
      id: row[0], namePrefix: row[1], nameSuffix: row[2], stat: row[3],
      min: row[4], max: row[5], rarityMin: row[6], slots: row[7].slice(),
      levelScaling: row[8]
    };
  });
  var AFFIX_BY_ID = {};
  AFFIXES.forEach(function (a) { AFFIX_BY_ID[a.id] = a; });
  RPG.AFFIXES = AFFIXES;
  RPG.affixDef = function (affixId) { return AFFIX_BY_ID[affixId] || null; };

  function affixAppliesTo(affix, template) {
    if (!affix || !template) return false;
    for (var i = 0; i < affix.slots.length; i++) {
      var s = affix.slots[i];
      if (s === 'any') return !!template.slot;
      if (s === template.slot) return true;
      if (s === template.type) return true;
      if (s === 'armor' && template.type === 'armor') return true;
      if (s === 'jewelry' && template.type === 'jewelry') return true;
      if (s === 'ring' && template.slot === 'ring') return true;
    }
    return false;
  }
  // 某模板在指定稀有度下可滾的詞綴池;裝備以外類型回傳空陣列
  RPG.affixesFor = function (template, rarity) {
    if (!template || !template.slot) return [];
    var r = normalizeRarity(rarity || template.rarity);
    return AFFIXES.filter(function (a) {
      return affixAppliesTo(a, template) && rarityAtLeast(r, a.rarityMin);
    });
  };
  function rollAffixValue(affix, level, rarity, rng) {
    var lvl = clampInt(level || 1, 1, 100);
    var scale = 1 + (lvl - 1) * (affix.levelScaling || 0) * 0.07;
    var rarityScale = 0.75 + rarityRank(rarity) * 0.1;
    var raw = rngRange(rng, affix.min, affix.max) * scale * rarityScale;
    if (PERCENT_STATS[affix.stat]) return Math.max(0.1, round1(raw));
    return Math.max(1, Math.round(raw));
  }
  // 滾一組詞綴:同屬性盡量不重複 (池子不足時才允許),高稀有度偏好高階詞綴
  RPG.rollAffixes = function (template, rarity, level, count, rng) {
    var rand = resolveRng(rng);
    var pool = RPG.affixesFor(template, rarity);
    var want = clampInt(count || 0, 0, 8);
    var chosen = [];
    var usedStats = {};
    var usedIds = {};
    var guard = 0;
    while (chosen.length < want && pool.length && guard < 200) {
      guard++;
      var entries = pool.map(function (a) {
        var w = 10;
        // 稀有度越高,越容易滾到 rarityMin 高的強力詞綴
        w += rarityRank(a.rarityMin) * (2 + rarityRank(rarity) * 2.2);
        if (usedIds[a.id]) w = 0;
        else if (usedStats[a.stat]) w *= 0.12;
        return { value: a, weight: w };
      });
      var pickedAffix = weightedPick(entries, rand);
      if (!pickedAffix) break;
      usedIds[pickedAffix.id] = 1;
      usedStats[pickedAffix.stat] = 1;
      chosen.push({
        id: pickedAffix.id,
        stat: pickedAffix.stat,
        value: rollAffixValue(pickedAffix, level, rarity, rand)
      });
    }
    return chosen;
  };

  // ============================================================
  // 套裝:收集件數達門檻啟動額外加成
  // ============================================================
  var SETS = {};
  function defSet(id, name, pieces, bonuses) {
    pieces.forEach(function (pid) {
      if (!ITEMS[pid]) throw new Error('套裝 ' + id + ' 引用不存在的物品: ' + pid);
      ITEMS[pid].setId = id;
    });
    SETS[id] = { id: id, name: name, pieces: pieces.slice(), bonuses: bonuses };
    return SETS[id];
  }
  defSet('set_dawn_plate', '黎明騎士套裝',
    ['a_plate_head_2', 'a_plate_chest_2', 'a_plate_legs_2', 'a_plate_feet_2', 'a_plate_hands_2', 'shield_3'],
    {
      2: { stats: { vit: 8, hp: 80 }, desc: '體力 +8、生命 +80' },
      4: { stats: { defense: 25, blockChance: 6, holyRes: 15 }, desc: '防禦 +25、格擋率 +6%、神聖抗性 +15' },
      6: { stats: { str: 15, hpRegen: 4, critChance: 4 }, desc: '力量 +15、生命回復 +4、爆擊率 +4%' }
    });
  defSet('set_shadow_leather', '影襲者套裝',
    ['a_leather_head_3', 'a_leather_chest_3', 'a_leather_legs_3', 'a_leather_feet_3', 'a_leather_hands_3'],
    {
      2: { stats: { dex: 10, critChance: 3 }, desc: '敏捷 +10、爆擊率 +3%' },
      4: { stats: { dodge: 6, attackSpeed: 8, moveSpeed: 8 }, desc: '閃避率 +6%、攻速 +8%、移速 +8%' },
      5: { stats: { critDamage: 30, lifesteal: 3 }, desc: '爆擊傷害 +30%、生命竊取 +3%' }
    });
  defSet('set_archmage', '大法師套裝',
    ['a_cloth_head_3', 'a_cloth_chest_3', 'a_cloth_legs_3', 'a_cloth_feet_3', 'a_cloth_hands_3'],
    {
      2: { stats: { int: 12, mp: 120 }, desc: '智力 +12、魔力 +120' },
      4: { stats: { spellPower: 45, magicPen: 12 }, desc: '法術強度 +45、法術穿透 +12' },
      5: { stats: { critChance: 6, mpRegen: 5, expBonus: 6 }, desc: '爆擊率 +6%、魔力回復 +5、經驗 +6%' }
    });
  defSet('set_storm_mail', '風暴戰士套裝',
    ['a_mail_head_3', 'a_mail_chest_3', 'a_mail_legs_3', 'a_mail_feet_3', 'a_mail_hands_3'],
    {
      2: { stats: { str: 10, lightningRes: 20 }, desc: '力量 +10、閃電抗性 +20' },
      4: { stats: { attackSpeed: 10, critChance: 5 }, desc: '攻速 +10%、爆擊率 +5%' },
      5: { stats: { str: 14, dex: 14, moveSpeed: 10 }, desc: '力量 +14、敏捷 +14、移速 +10%' }
    });
  defSet('set_dragon_slayer', '屠龍者套裝',
    ['w_sword_5', 'shield_5', 'a_plate_chest_3', 'a_plate_head_3'],
    {
      2: { stats: { fireRes: 25, hp: 150 }, desc: '火焰抗性 +25、生命 +150' },
      4: { stats: { str: 20, critDamage: 25, armorPen: 15 }, desc: '力量 +20、爆擊傷害 +25%、護甲穿透 +15' }
    });
  defSet('set_forest_ranger', '森林遊俠套裝',
    ['a_leather_head_2', 'a_leather_chest_2', 'a_leather_legs_2', 'a_leather_feet_2', 'w_bow_4'],
    {
      2: { stats: { dex: 8, moveSpeed: 6 }, desc: '敏捷 +8、移速 +6%' },
      4: { stats: { critChance: 6, dodge: 5 }, desc: '爆擊率 +6%、閃避率 +5%' },
      5: { stats: { dex: 16, critDamage: 20, luck: 12 }, desc: '敏捷 +16、爆擊傷害 +20%、掉寶幸運 +12' }
    });
  defSet('set_holy_light', '聖光祭司套裝',
    ['a_mail_head_2', 'a_mail_chest_2', 'a_mail_legs_2', 'w_mace_4', 'amulet_5'],
    {
      2: { stats: { wis: 10, healingPower: 20 }, desc: '智慧 +10、治療強度 +20' },
      4: { stats: { hp: 180, holyRes: 20, mpRegen: 3 }, desc: '生命 +180、神聖抗性 +20、魔力回復 +3' },
      5: { stats: { healingPower: 40, vit: 12, hpRegen: 3 }, desc: '治療強度 +40、體力 +12、生命回復 +3' }
    });
  defSet('set_void_warlock', '虛空術士套裝',
    ['a_cloth_head_2', 'a_cloth_chest_2', 'a_cloth_legs_2', 'w_wand_5', 'ring_6'],
    {
      2: { stats: { int: 10, shadowRes: 18 }, desc: '智力 +10、暗影抗性 +18' },
      4: { stats: { spellPower: 38, lifesteal: 2.5 }, desc: '法術強度 +38、生命竊取 +2.5%' },
      5: { stats: { int: 16, critChance: 5, magicPen: 10 }, desc: '智力 +16、爆擊率 +5%、法術穿透 +10' }
    });
  RPG.SETS = SETS;
  RPG.setDef = function (setId) { return SETS[setId] || null; };

  // ============================================================
  // 物品實例建立
  // ============================================================
  function baseDurability(template, rarity) {
    if (!template.slot) return 0; // 消耗品/材料不計耐久
    var base = 60 + (template.levelReq || 1) * 2;
    if (template.type === 'weapon') base += 25;
    if (template.armorType === 'plate') base += 40;
    if (template.armorType === 'cloth') base -= 15;
    base *= 1 + rarityRank(rarity) * 0.18;
    return Math.max(20, Math.round(base));
  }
  function defaultAffixCount(rarity) {
    var info = rarityInfo(rarity);
    if (isNum(info.affixes)) return clampInt(info.affixes, 0, 8);
    return { common: 0, uncommon: 1, rare: 2, epic: 3, legendary: 4 }[rarity] || 0;
  }
  function defaultSockets(template, rarity) {
    var n = clampInt(template.sockets || 0, 0, 3);
    if (template.slot && rarityRank(rarity) >= 3 && n === 0) n = 1;
    if (template.slot && rarity === 'legendary' && n < 2) n = 2;
    return clampInt(n, 0, 3);
  }
  // RPG.makeItem(templateId, {qty, rarity, level, rng, affixCount}) -> 實例 | null
  RPG.makeItem = function (templateId, opts) {
    var template = ITEMS[templateId];
    if (!template) return null;
    opts = isObj(opts) ? opts : {};
    var rng = resolveRng(opts.rng);
    var rarity = normalizeRarity(opts.rarity, template.rarity);
    var level = clampInt(isNum(opts.level) ? opts.level : template.levelReq, 1, 100);
    var qty = clampInt(isNum(opts.qty) ? opts.qty : 1, 1, template.stackable ? template.maxStack : 1);
    var affixCount = isNum(opts.affixCount)
      ? clampInt(opts.affixCount, 0, 8)
      : defaultAffixCount(rarity);
    if (!template.slot) affixCount = 0;
    var socketCount = isNum(opts.sockets)
      ? clampInt(opts.sockets, 0, 3)
      : defaultSockets(template, rarity);
    var maxDur = baseDurability(template, rarity);
    var sockets = [];
    for (var i = 0; i < socketCount; i++) sockets.push(null);
    return {
      uid: makeUid(rng),
      templateId: template.id,
      rarity: rarity,
      level: level,
      affixes: RPG.rollAffixes(template, rarity, level, affixCount, rng),
      sockets: sockets,
      durability: maxDur,
      maxDurability: maxDur,
      qty: qty,
      enhance: clampInt(opts.enhance || 0, 0, RPG.MAX_ENHANCE),
      bound: !!opts.bound || template.type === 'quest'
    };
  };
  RPG.cloneItem = function (instance) {
    if (!isObj(instance)) return null;
    var copy = deepClone(instance);
    copy.uid = makeUid(null);
    return copy;
  };
  // 把外部來源 (存檔/其他模組) 的實例補齊欄位,避免後續邏輯炸掉
  RPG.normalizeInstance = function (instance) {
    if (!isObj(instance) || !ITEMS[instance.templateId]) return null;
    var template = ITEMS[instance.templateId];
    instance.uid = str(instance.uid) || makeUid(null);
    instance.rarity = normalizeRarity(instance.rarity, template.rarity);
    instance.level = clampInt(isNum(instance.level) ? instance.level : template.levelReq, 1, 100);
    instance.affixes = arr(instance.affixes).filter(function (a) {
      return isObj(a) && typeof a.stat === 'string' && isNum(a.value);
    }).map(function (a) {
      return { id: str(a.id, 'af_unknown'), stat: a.stat, value: a.value };
    });
    instance.sockets = arr(instance.sockets).slice(0, 3).map(function (g) {
      return (typeof g === 'string' && ITEMS[g] && ITEMS[g].type === 'gem') ? g : null;
    });
    var maxDur = isNum(instance.maxDurability) && instance.maxDurability > 0
      ? Math.round(instance.maxDurability)
      : baseDurability(template, instance.rarity);
    instance.maxDurability = maxDur;
    instance.durability = isNum(instance.durability)
      ? clamp(Math.round(instance.durability), 0, maxDur)
      : maxDur;
    instance.qty = clampInt(isNum(instance.qty) ? instance.qty : 1, 1,
      template.stackable ? template.maxStack : 1);
    instance.enhance = clampInt(instance.enhance || 0, 0, RPG.MAX_ENHANCE);
    instance.bound = !!instance.bound;
    return instance;
  };
  RPG.validateInstance = function (instance) {
    var problems = [];
    if (!isObj(instance)) return { ok: false, problems: ['實例不是物件'] };
    var template = ITEMS[instance.templateId];
    if (!template) problems.push('未知的 templateId: ' + instance.templateId);
    if (!str(instance.uid)) problems.push('缺少 uid');
    if (rarityOrder().indexOf(instance.rarity) < 0 && !RARITY_INFO[instance.rarity]) {
      problems.push('未知的稀有度: ' + instance.rarity);
    }
    if (!isNum(instance.qty) || instance.qty < 1) problems.push('qty 不合法');
    if (template && !template.stackable && instance.qty > 1) problems.push('不可堆疊物品 qty > 1');
    if (template && template.stackable && instance.qty > template.maxStack) {
      problems.push('qty 超過堆疊上限 ' + template.maxStack);
    }
    if (isNum(instance.enhance) && (instance.enhance < 0 || instance.enhance > RPG.MAX_ENHANCE)) {
      problems.push('enhance 超出 0-' + RPG.MAX_ENHANCE);
    }
    if (Array.isArray(instance.sockets) && instance.sockets.length > 3) {
      problems.push('鑲嵌孔超過 3 個');
    }
    arr(instance.sockets).forEach(function (g, idx) {
      if (g !== null && (!ITEMS[g] || ITEMS[g].type !== 'gem')) {
        problems.push('第 ' + (idx + 1) + ' 個鑲嵌孔不是寶石: ' + g);
      }
    });
    arr(instance.affixes).forEach(function (a) {
      if (!isObj(a) || !isNum(a.value)) problems.push('詞綴格式不合法');
    });
    if (isNum(instance.durability) && isNum(instance.maxDurability) &&
        instance.durability > instance.maxDurability) {
      problems.push('耐久超過上限');
    }
    return { ok: problems.length === 0, problems: problems };
  };
  RPG.serializeItem = function (instance) {
    if (!isObj(instance)) return null;
    return {
      uid: instance.uid, templateId: instance.templateId, rarity: instance.rarity,
      level: instance.level, affixes: deepClone(arr(instance.affixes)),
      sockets: arr(instance.sockets).slice(), durability: instance.durability,
      maxDurability: instance.maxDurability, qty: instance.qty,
      enhance: instance.enhance, bound: !!instance.bound
    };
  };
  RPG.deserializeItem = function (data) {
    if (!isObj(data)) return null;
    return RPG.normalizeInstance(deepClone(data));
  };

  // ============================================================
  // 稀有度滾動與掉落
  // ============================================================
  var SOURCE_RARITY_WEIGHTS = {
    enemy: { common: 58, uncommon: 27, rare: 10.5, epic: 3.6, legendary: 0.9 },
    chest: { common: 34, uncommon: 34, rare: 21, epic: 8.5, legendary: 2.5 },
    boss:  { common: 6,  uncommon: 24, rare: 38,  epic: 24,  legendary: 8 },
    shop:  { common: 46, uncommon: 33, rare: 15,  epic: 5,   legendary: 1 },
    quest: { common: 18, uncommon: 36, rare: 30,  epic: 12.5, legendary: 3.5 }
  };
  function rarityWeights(source, luckBonus) {
    var table = SOURCE_RARITY_WEIGHTS[source] || SOURCE_RARITY_WEIGHTS.enemy;
    var luck = clamp(isNum(luckBonus) ? luckBonus : 0, -50, 300);
    var order = rarityOrder();
    return order.map(function (rarity, idx) {
      var base = isNum(table[rarity]) ? table[rarity] : Math.max(0.4, 30 / Math.pow(3, idx));
      // 幸運把權重從低稀有度往高稀有度搬:每點幸運約 +0.6% 高階權重
      var luckFactor = 1 + (luck / 100) * (idx - 1) * 0.55;
      return { value: rarity, weight: Math.max(0.02, base * Math.max(0.05, luckFactor)) };
    });
  }
  RPG.rollRarity = function (rng, luckBonus, source) {
    var rand = resolveRng(rng);
    // 容忍參數順序 (rng, source) 的呼叫方式
    if (typeof luckBonus === 'string' && !source) { source = luckBonus; luckBonus = 0; }
    return weightedPick(rarityWeights(source, luckBonus), rand) || 'common';
  };
  RPG.rarityOdds = function (source, luckBonus) {
    var entries = rarityWeights(source, luckBonus);
    var total = sum(entries, function (e) { return e.weight; });
    var out = {};
    entries.forEach(function (e) { out[e.value] = round2(e.weight / total * 100); });
    return out;
  };

  // 依來源決定掉落類型偏好
  var SOURCE_TYPE_WEIGHTS = {
    enemy: { weapon: 26, armor: 30, jewelry: 8, consumable: 16, material: 12, gem: 3, misc: 2, quest: 0 },
    chest: { weapon: 20, armor: 24, jewelry: 12, consumable: 16, material: 12, gem: 10, misc: 6, quest: 0 },
    boss:  { weapon: 28, armor: 34, jewelry: 12, consumable: 6, material: 8, gem: 10, misc: 0, quest: 0 },
    shop:  { weapon: 18, armor: 22, jewelry: 10, consumable: 34, material: 10, gem: 5, misc: 1, quest: 0 },
    quest: { weapon: 24, armor: 26, jewelry: 14, consumable: 22, material: 6, gem: 8, misc: 0, quest: 0 }
  };
  function levelBand(level) {
    var lvl = clampInt(level || 1, 1, 100);
    return {
      min: Math.max(1, lvl - 14),
      ideal: lvl,
      max: lvl + 6
    };
  }
  function templateLootWeight(template, level, source, rarity, classId, prof) {
    var band = levelBand(level);
    if (template.levelReq > band.max) return 0;
    if (template.type === 'quest') return 0;
    var typeWeights = SOURCE_TYPE_WEIGHTS[source] || SOURCE_TYPE_WEIGHTS.enemy;
    var w = typeWeights[template.type] || 0;
    if (w <= 0) return 0;
    // 等級接近度:太低階的裝備在高級區域幾乎不掉,消耗品/材料則放寬
    var diff = template.levelReq - band.ideal;
    if (template.slot) {
      if (diff < -12) w *= 0.04;
      else if (diff < -8) w *= 0.18;
      else if (diff < -4) w *= 0.55;
      else if (diff <= 2) w *= 1.5;
      else w *= 0.7;
    } else {
      if (diff < -16) w *= 0.25;
      else if (diff <= 2) w *= 1.25;
    }
    // 模板自身稀有度與目標稀有度越接近權重越高
    var rankDiff = Math.abs(rarityRank(template.rarity) - rarityRank(rarity));
    w *= [3.4, 1.05, 0.3, 0.09, 0.03][Math.min(4, rankDiff)];
    // 指定職業時,能用的裝備大幅加權
    if (classId && template.slot) {
      var usable = classAllowed(template.classReq, classId);
      if (prof === undefined) prof = proficiencyOf(classId);
      if (prof && template.weaponType && prof.weapons) {
        usable = usable && prof.weapons.indexOf(template.weaponType) >= 0;
      }
      if (prof && template.armorType && prof.armors) {
        usable = usable && prof.armors.indexOf(template.armorType) >= 0;
      }
      w *= usable ? 3.2 : 0.22;
    }
    if (source === 'boss' && template.slot) w *= 1.6;
    if (source === 'shop' && template.rarity === 'legendary') w *= 0.25;
    return w;
  }
  // 掉落表:回傳 [{templateId, weight, type, rarity, levelReq}] 依權重排序
  var lootTableCache = {};
  RPG.lootTableFor = function (level, source, opts) {
    opts = isObj(opts) ? opts : {};
    var src = SOURCE_TYPE_WEIGHTS[source] ? source : 'enemy';
    var rarity = normalizeRarity(opts.rarity, 'uncommon');
    var cacheKey = [level, src, rarity, opts.classId || '', RPG.CLASSES ? 'core' : ''].join('|');
    if (lootTableCache[cacheKey]) return lootTableCache[cacheKey];
    var prof = opts.classId ? proficiencyOf(opts.classId) : null;
    var entries = [];
    var typeCounts = {};
    keys(ITEMS).forEach(function (id) {
      var t = ITEMS[id];
      var w = templateLootWeight(t, level, src, rarity, opts.classId, prof);
      if (w > 0) {
        entries.push({
          templateId: id, weight: w, type: t.type,
          rarity: t.rarity, levelReq: t.levelReq, source: src
        });
        typeCounts[t.type] = (typeCounts[t.type] || 0) + 1;
      }
    });
    // 以類型模板數正規化,避免模板多的類型 (如消耗品) 淹沒掉落池
    entries.forEach(function (e) {
      e.weight = round2(e.weight / Math.sqrt(typeCounts[e.type] || 1));
    });
    entries.sort(function (a, b) { return b.weight - a.weight; });
    lootTableCache[cacheKey] = entries;
    return entries;
  };
  function lootQty(template, source, rng) {
    if (!template.stackable) return 1;
    if (template.type === 'material') {
      return rngInt(rng, 1, source === 'boss' ? 6 : 4);
    }
    if (template.type === 'consumable') {
      return rngInt(rng, 1, source === 'shop' ? 5 : 3);
    }
    if (template.type === 'gem') return rngInt(rng, 1, 2);
    return 1;
  }
  // RPG.generateLoot({level, rarity?, source, rng, classId?, luck?}) -> 實例
  RPG.generateLoot = function (opts) {
    opts = isObj(opts) ? opts : {};
    var rng = resolveRng(opts.rng);
    var level = clampInt(isNum(opts.level) ? opts.level : 1, 1, 100);
    var source = SOURCE_TYPE_WEIGHTS[opts.source] ? opts.source : 'enemy';
    var luck = isNum(opts.luck) ? opts.luck : (isNum(opts.luckBonus) ? opts.luckBonus : 0);
    var rarity = opts.rarity
      ? normalizeRarity(opts.rarity)
      : RPG.rollRarity(rng, luck, source);
    var table = RPG.lootTableFor(level, source, { rarity: rarity, classId: opts.classId });
    if (!table.length) {
      // 保底:等級太低/條件太嚴時給一瓶小藥水,永遠不回傳 null
      return RPG.makeItem('pot_hp_s', { rng: rng, qty: 1 });
    }
    var pickedId = weightedPick(table.map(function (e) {
      return { value: e.templateId, weight: e.weight };
    }), rng);
    var template = ITEMS[pickedId];
    // 消耗品/材料/寶石維持模板稀有度;裝備採用滾出的稀有度
    var finalRarity = template.slot ? rarity : template.rarity;
    // 裝備等級在需求等級與掉落等級之間浮動,影響詞綴強度
    var itemLevel = template.slot
      ? clampInt(Math.max(template.levelReq, level + rngInt(rng, -2, 2)), 1, 100)
      : template.levelReq;
    return RPG.makeItem(pickedId, {
      rng: rng,
      rarity: finalRarity,
      level: itemLevel,
      qty: lootQty(template, source, rng)
    });
  };
  // 一次掉多件 (寶箱/Boss):保證至少一件裝備類掉落
  RPG.generateLootBundle = function (opts) {
    opts = isObj(opts) ? opts : {};
    var rng = resolveRng(opts.rng);
    var source = opts.source || 'chest';
    var count = clampInt(isNum(opts.count) ? opts.count : (source === 'boss' ? 4 : 3), 1, 20);
    var out = [];
    var hasGear = false;
    for (var i = 0; i < count; i++) {
      var item = RPG.generateLoot({
        level: opts.level, source: source, rng: rng,
        classId: opts.classId, luck: opts.luck
      });
      if (item && ITEMS[item.templateId].slot) hasGear = true;
      if (item) out.push(item);
    }
    if (!hasGear && out.length) {
      var gear = null;
      for (var tries = 0; tries < 12 && !gear; tries++) {
        var cand = RPG.generateLoot({
          level: opts.level, source: 'boss', rng: rng,
          classId: opts.classId, luck: opts.luck
        });
        if (cand && ITEMS[cand.templateId].slot) gear = cand;
      }
      if (gear) out[out.length - 1] = gear;
    }
    return out;
  };
  // 商店貨架:消耗品必備 + 依等級的裝備
  RPG.generateShopStock = function (level, count, rng, classId) {
    var rand = resolveRng(rng);
    var n = clampInt(count || 12, 1, 60);
    var stock = [];
    var staples = ['pot_hp_s', 'pot_mp_s', 'pot_hp_m', 'pot_mp_m', 'food_bread', 'scroll_teleport'];
    staples.forEach(function (id) {
      if (stock.length < n && ITEMS[id].levelReq <= (level || 1) + 4) {
        stock.push(RPG.makeItem(id, { rng: rand, qty: rngInt(rand, 3, 10) }));
      }
    });
    var guard = 0;
    while (stock.length < n && guard < n * 30) {
      guard++;
      var item = RPG.generateLoot({ level: level, source: 'shop', rng: rand, classId: classId });
      if (!item) continue;
      var dup = stock.some(function (s) {
        return s.templateId === item.templateId && !ITEMS[s.templateId].stackable;
      });
      if (!dup) stock.push(item);
    }
    return stock;
  };

  // ============================================================
  // 屬性彙總 / 名稱 / 價格 / 戰力 / 比較
  // ============================================================
  function templateOf(instance) {
    return isObj(instance) ? (ITEMS[instance.templateId] || null) : null;
  }
  RPG.templateOf = templateOf;
  function enhanceFactor(instance) {
    return 1 + clampInt(instance && instance.enhance || 0, 0, RPG.MAX_ENHANCE) * 0.08;
  }
  RPG.enhanceFactor = enhanceFactor;
  function durabilityFactor(instance) {
    if (!isObj(instance) || !isNum(instance.maxDurability) || instance.maxDurability <= 0) return 1;
    if (instance.durability <= 0) return 0.5; // 損壞:屬性減半,修理後恢復
    var ratio = instance.durability / instance.maxDurability;
    if (ratio < 0.15) return 0.85;
    return 1;
  }
  // 彙總單件物品的全部屬性:模板 + 詞綴 + 寶石,再套稀有度/強化/耐久倍率
  RPG.itemStats = function (instance) {
    var out = emptyStats();
    var template = templateOf(instance);
    if (!template) return out;
    var rarity = normalizeRarity(instance.rarity, template.rarity);
    // 模板屬性:實例稀有度高於模板時按比例放大 (掉落升級),低於則縮小
    var rarityScale = rarityInfo(rarity).statMult / rarityInfo(template.rarity).statMult;
    rarityScale = clamp(rarityScale, 0.55, 2.1);
    addStatsInto(out, template.stats, rarityScale);
    if (template.damage) {
      out.damageMin += template.damage[0] * rarityScale;
      out.damageMax += template.damage[1] * rarityScale;
    }
    out.defense += (template.defense || 0) * rarityScale;
    arr(instance.affixes).forEach(function (a) {
      if (!isObj(a) || !isNum(a.value)) return;
      if (a.stat === 'damageMin') out.damageMin += a.value;
      else if (a.stat === 'damageMax') { out.damageMax += a.value; out.damageMin += a.value * 0.55; }
      else if (a.stat === 'defense') out.defense += a.value;
      else if (STAT_KEYS.indexOf(a.stat) >= 0) out[a.stat] += a.value;
    });
    arr(instance.sockets).forEach(function (gemId) {
      if (gemId && ITEMS[gemId]) addStatsInto(out, ITEMS[gemId].stats, 1);
    });
    var factor = enhanceFactor(instance) * durabilityFactor(instance);
    if (factor !== 1) {
      STAT_KEYS.forEach(function (k) { out[k] *= factor; });
      out.damageMin *= factor;
      out.damageMax *= factor;
      out.defense *= factor;
    }
    return roundStats(out);
  };
  // 不含強化/耐久修正的原始屬性 (UI 顯示強化收益用)
  RPG.itemBaseStats = function (instance) {
    if (!isObj(instance)) return emptyStats();
    var copy = deepClone(instance);
    copy.enhance = 0;
    copy.durability = copy.maxDurability;
    return RPG.itemStats(copy);
  };
  function affixNameParts(instance) {
    var prefix = null, suffix = null;
    arr(instance && instance.affixes).forEach(function (a) {
      var def = AFFIX_BY_ID[a.id];
      if (!def) return;
      if (!prefix && def.namePrefix) prefix = def.namePrefix;
      else if (!suffix && def.nameSuffix) suffix = def.nameSuffix;
    });
    return { prefix: prefix, suffix: suffix };
  }
  RPG.itemName = function (instance) {
    var template = templateOf(instance);
    if (!template) return '未知物品';
    var name = template.name;
    if (template.slot && arr(instance.affixes).length) {
      var parts = affixNameParts(instance);
      if (parts.prefix) name = parts.prefix + name;
      if (parts.suffix) name = name + parts.suffix;
    }
    if (instance.enhance > 0) name += ' +' + instance.enhance;
    return name;
  };
  RPG.itemDisplayName = function (instance) {
    var template = templateOf(instance);
    if (!template) return '未知物品';
    var qty = instance.qty > 1 ? ' x' + instance.qty : '';
    return template.icon + ' ' + RPG.itemName(instance) + qty;
  };
  function affixValueScore(instance) {
    return sum(arr(instance && instance.affixes), function (a) {
      if (!isObj(a) || !isNum(a.value)) return 0;
      return PERCENT_STATS[a.stat] ? a.value * 9 : a.value * 2.6;
    });
  }
  function gemValue(instance) {
    return sum(arr(instance && instance.sockets), function (gemId) {
      return gemId && ITEMS[gemId] ? ITEMS[gemId].price * 0.7 : 0;
    });
  }
  // 買入價:模板價 x 稀有度倍率 (相對模板) x 等級差 x 詞綴/寶石/強化加成 x 數量
  RPG.itemPrice = function (instance) {
    var template = templateOf(instance);
    if (!template) return 0;
    if (template.type === 'quest') return 0;
    var rarity = normalizeRarity(instance.rarity, template.rarity);
    var rarityScale = rarityInfo(rarity).priceMult / rarityInfo(template.rarity).priceMult;
    var levelScale = 1 + Math.max(0, (instance.level || template.levelReq) - template.levelReq) * 0.045;
    var price = template.price * rarityScale * levelScale;
    price += affixValueScore(instance) * (2 + (instance.level || 1) * 0.18);
    price += gemValue(instance);
    price *= 1 + clampInt(instance.enhance || 0, 0, RPG.MAX_ENHANCE) * 0.22;
    if (isNum(instance.maxDurability) && instance.maxDurability > 0) {
      var ratio = clamp(instance.durability / instance.maxDurability, 0, 1);
      price *= 0.45 + ratio * 0.55;
    }
    return Math.max(1, Math.round(price)) * clampInt(instance.qty || 1, 1, 999);
  };
  RPG.sellPrice = function (instance) {
    var template = templateOf(instance);
    if (!template || template.type === 'quest') return 0;
    if (instance.bound) return 0;
    var rate = rarityInfo(normalizeRarity(instance.rarity, template.rarity)).sellRate;
    return Math.max(1, Math.floor(RPG.itemPrice(instance) * rate));
  };
  var POWER_WEIGHTS = {
    str: 2.2, dex: 2.2, int: 2.2, vit: 2.0, wis: 2.0, luk: 1.4,
    hp: 0.16, mp: 0.12, critChance: 7, critDamage: 2.4,
    attackSpeed: 3.2, moveSpeed: 1.6, dodge: 6, blockChance: 4.5,
    lifesteal: 9, spellPower: 1.9, healingPower: 1.7,
    armorPen: 1.5, magicPen: 1.5, hpRegen: 5, mpRegen: 4,
    fireRes: 0.8, coldRes: 0.8, lightningRes: 0.8, poisonRes: 0.8,
    shadowRes: 0.8, holyRes: 0.8, expBonus: 3, goldBonus: 2, luck: 1.8
  };
  RPG.itemPower = function (instance) {
    var template = templateOf(instance);
    if (!template) return 0;
    if (!template.slot) {
      // 消耗品/材料以價格與效果估算戰力
      var base = Math.round(Math.sqrt(RPG.itemPrice(instance)) * 1.5);
      if (template.useEffect && template.useEffect.amount) {
        base += Math.round(template.useEffect.amount / 18);
      }
      return base;
    }
    var stats = RPG.itemStats(instance);
    var power = (stats.damageMin + stats.damageMax) / 2 * 2.6;
    power += stats.defense * 1.9;
    STAT_KEYS.forEach(function (k) { power += (stats[k] || 0) * (POWER_WEIGHTS[k] || 1); });
    power *= 1 + rarityRank(instance.rarity) * 0.06;
    return Math.max(0, Math.round(power));
  };
  // 比較兩件物品:a 相對 b 的逐屬性差異 (正值代表 a 較好)
  RPG.compareItems = function (a, b) {
    var statsA = RPG.itemStats(a);
    var statsB = RPG.itemStats(b);
    var deltas = {};
    STAT_KEYS.concat(['damageMin', 'damageMax', 'defense']).forEach(function (k) {
      var d = round1((statsA[k] || 0) - (statsB[k] || 0));
      if (d !== 0) deltas[k] = d;
    });
    var powerA = RPG.itemPower(a);
    var powerB = RPG.itemPower(b);
    return {
      deltas: deltas,
      powerA: powerA,
      powerB: powerB,
      powerDelta: powerA - powerB,
      priceDelta: RPG.itemPrice(a) - RPG.itemPrice(b),
      verdict: powerA > powerB ? 'a' : (powerB > powerA ? 'b' : 'equal'),
      summary: powerA === powerB
        ? '兩件裝備戰力相當'
        : (powerA > powerB ? '左側裝備較強' : '右側裝備較強') +
          ' (戰力差 ' + signed(powerA - powerB) + ')'
    };
  };
  RPG.isEquippable = function (instance) {
    var t = templateOf(instance);
    return !!(t && t.slot);
  };
  RPG.isBroken = function (instance) {
    return isObj(instance) && isNum(instance.maxDurability) &&
      instance.maxDurability > 0 && instance.durability <= 0;
  };
  RPG.durabilityRatio = function (instance) {
    if (!isObj(instance) || !instance.maxDurability) return 1;
    return clamp(instance.durability / instance.maxDurability, 0, 1);
  };

  // ============================================================
  // 角色容器輔助 (inventory / equipment 形狀容忍)
  // ============================================================
  function ensureChar(char) {
    if (!isObj(char)) return null;
    if (!Array.isArray(char.inventory)) char.inventory = [];
    if (!isObj(char.equipment)) char.equipment = {};
    EQUIP_SLOTS.forEach(function (slot) {
      if (!hasOwn(char.equipment, slot)) char.equipment[slot] = null;
    });
    if (!isNum(char.gold)) char.gold = 0;
    if (!isNum(char.level)) char.level = 1;
    return char;
  }
  RPG.ensureCharContainers = ensureChar;
  function inventoryOf(char) {
    return isObj(char) && Array.isArray(char.inventory) ? char.inventory : [];
  }
  function equippedList(char) {
    if (!isObj(char) || !isObj(char.equipment)) return [];
    var out = [];
    EQUIP_SLOTS.forEach(function (slot) {
      var item = char.equipment[slot];
      if (isObj(item)) out.push({ slot: slot, item: item });
    });
    // 相容舊形狀:equipment.ring (未分 ring1/ring2)
    if (isObj(char.equipment.ring) && !char.equipment.ring1 && !char.equipment.ring2) {
      out.push({ slot: 'ring1', item: char.equipment.ring });
    }
    return out;
  }
  RPG.equippedItems = function (char) {
    return equippedList(char).map(function (e) { return e.item; });
  };
  RPG.findItem = function (char, uid) {
    if (!isObj(char) || !uid) return null;
    var inv = inventoryOf(char);
    for (var i = 0; i < inv.length; i++) {
      if (inv[i] && inv[i].uid === uid) return inv[i];
    }
    var eq = equippedList(char);
    for (var j = 0; j < eq.length; j++) {
      if (eq[j].item.uid === uid) return eq[j].item;
    }
    return null;
  };
  function findInInventory(char, uid) {
    var inv = inventoryOf(char);
    for (var i = 0; i < inv.length; i++) {
      if (inv[i] && inv[i].uid === uid) return { item: inv[i], index: i };
    }
    return null;
  }
  function findEquipped(char, uid) {
    var eq = equippedList(char);
    for (var i = 0; i < eq.length; i++) {
      if (eq[i].item.uid === uid) return eq[i];
    }
    return null;
  }
  RPG.itemLocation = function (char, uid) {
    if (findInInventory(char, uid)) return 'inventory';
    var eq = findEquipped(char, uid);
    if (eq) return 'equipment:' + eq.slot;
    return null;
  };

  // ============================================================
  // 裝備判定與穿脫
  // ============================================================
  RPG.canEquip = function (char, instance) {
    var template = templateOf(instance);
    if (!isObj(char)) return { ok: false, reason: '角色資料不存在' };
    if (!template) return { ok: false, reason: '未知物品' };
    if (!template.slot) return { ok: false, reason: template.name + ' 不是可裝備的物品' };
    var level = isNum(char.level) ? char.level : 1;
    if (level < template.levelReq) {
      return { ok: false, reason: '需要等級 ' + template.levelReq + ' (目前 ' + level + ')' };
    }
    if (!classAllowed(template.classReq, char.classId)) {
      var names = template.classReq.map(function (c) {
        var def = classDef(c);
        return def && def.name ? def.name : c;
      }).join('、');
      return { ok: false, reason: '職業不符,僅限:' + names };
    }
    var prof = proficiencyOf(char.classId);
    if (prof && template.weaponType && Array.isArray(prof.weapons) &&
        prof.weapons.indexOf(template.weaponType) < 0) {
      return { ok: false, reason: '你的職業無法使用' + (WEAPON_LABELS[template.weaponType] || template.weaponType) + '類武器' };
    }
    if (prof && template.armorType && Array.isArray(prof.armors) &&
        prof.armors.indexOf(template.armorType) < 0 && template.slot !== 'offhand') {
      return { ok: false, reason: '你的職業無法穿戴' + (ARMOR_LABELS[template.armorType] || template.armorType) };
    }
    return { ok: true, reason: '' };
  };
  function resolveEquipSlot(char, template) {
    if (template.slot !== 'ring') return template.slot;
    if (!char.equipment.ring1) return 'ring1';
    if (!char.equipment.ring2) return 'ring2';
    return 'ring1'; // 兩格都滿時替換第一格
  }
  RPG.equipItem = function (char, uid) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在', unequipped: null };
    var found = findInInventory(char, uid);
    if (!found) {
      if (findEquipped(char, uid)) {
        return { ok: false, reason: '這件物品已經裝備在身上', unequipped: null };
      }
      return { ok: false, reason: '背包中找不到這件物品', unequipped: null };
    }
    var instance = found.item;
    var template = templateOf(instance);
    var check = RPG.canEquip(char, instance);
    if (!check.ok) return { ok: false, reason: check.reason, unequipped: null };
    var slot = resolveEquipSlot(char, template);
    var previous = char.equipment[slot] || null;
    char.inventory.splice(found.index, 1);
    char.equipment[slot] = instance;
    if (template.bindOnEquip) instance.bound = true;
    if (previous) char.inventory.push(previous);
    return { ok: true, reason: '', unequipped: previous, slot: slot, item: instance };
  };
  RPG.unequipItem = function (char, slot) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在', item: null };
    var actualSlot = slot;
    if (slot === 'ring') actualSlot = char.equipment.ring1 ? 'ring1' : 'ring2';
    if (EQUIP_SLOTS.indexOf(actualSlot) < 0) {
      return { ok: false, reason: '未知的裝備部位:' + slot, item: null };
    }
    var instance = char.equipment[actualSlot];
    if (!isObj(instance)) return { ok: false, reason: '該部位沒有裝備', item: null };
    if (char.inventory.length >= RPG.INVENTORY_CAPACITY) {
      return { ok: false, reason: '背包已滿,無法卸下裝備', item: null };
    }
    char.equipment[actualSlot] = null;
    char.inventory.push(instance);
    return { ok: true, reason: '', item: instance, slot: actualSlot };
  };
  // 直接把實例裝到指定部位 (給掉落自動裝備/測試用),不經背包
  RPG.equipDirect = function (char, instance) {
    if (!ensureChar(char) || !isObj(instance)) {
      return { ok: false, reason: '參數不合法', unequipped: null };
    }
    var check = RPG.canEquip(char, instance);
    if (!check.ok) return { ok: false, reason: check.reason, unequipped: null };
    var slot = resolveEquipSlot(char, templateOf(instance));
    var previous = char.equipment[slot] || null;
    char.equipment[slot] = instance;
    return { ok: true, reason: '', unequipped: previous, slot: slot, item: instance };
  };

  // ============================================================
  // 套裝加成與全身裝備屬性
  // ============================================================
  RPG.setBonusesFor = function (char) {
    var counts = {};
    equippedList(char).forEach(function (e) {
      var t = templateOf(e.item);
      if (t && t.setId && SETS[t.setId]) {
        counts[t.setId] = (counts[t.setId] || 0) + 1;
      }
    });
    var totalStats = emptyStats();
    var details = [];
    keys(counts).forEach(function (setId) {
      var set = SETS[setId];
      var count = counts[setId];
      var active = [];
      keys(set.bonuses).map(Number).sort(function (a, b) { return a - b; })
        .forEach(function (threshold) {
          var bonus = set.bonuses[threshold];
          var unlocked = count >= threshold;
          if (unlocked) addStatsInto(totalStats, bonus.stats, 1);
          active.push({
            pieces: threshold, desc: bonus.desc,
            stats: deepClone(bonus.stats), active: unlocked
          });
        });
      details.push({
        setId: setId, name: set.name, count: count,
        totalPieces: set.pieces.length, bonuses: active
      });
    });
    details.sort(function (a, b) { return b.count - a.count; });
    return { sets: details, stats: roundStats(totalStats) };
  };
  RPG.setBonusStats = function (char) { return RPG.setBonusesFor(char).stats; };
  // 全身裝備屬性總和 (含套裝加成),武器傷害取主手
  RPG.equipmentStats = function (char) {
    var total = emptyStats();
    var weaponDamage = null;
    equippedList(char).forEach(function (e) {
      var stats = RPG.itemStats(e.item);
      if (e.slot === 'weapon') {
        weaponDamage = { min: stats.damageMin, max: stats.damageMax };
        stats.damageMin = 0;
        stats.damageMax = 0;
      }
      addStatsInto(total, stats, 1);
    });
    addStatsInto(total, RPG.setBonusesFor(char).stats, 1);
    if (weaponDamage) {
      total.damageMin = weaponDamage.min;
      total.damageMax = weaponDamage.max;
    }
    return roundStats(total);
  };
  RPG.equipmentPower = function (char) {
    var gear = sum(equippedList(char), function (e) { return RPG.itemPower(e.item); });
    var setStats = RPG.setBonusesFor(char).stats;
    var setPower = 0;
    STAT_KEYS.forEach(function (k) { setPower += (setStats[k] || 0) * (POWER_WEIGHTS[k] || 1); });
    setPower += (setStats.defense || 0) * 1.9;
    return Math.round(gear + setPower);
  };
  // 檢查某件裝備換上後套裝件數變化 (UI 提示用)
  RPG.setProgressIfEquipped = function (char, instance) {
    var template = templateOf(instance);
    if (!template || !template.setId) return null;
    var current = 0;
    equippedList(char).forEach(function (e) {
      var t = templateOf(e.item);
      if (t && t.setId === template.setId) current++;
    });
    var alreadyWearing = equippedList(char).some(function (e) {
      return e.item.templateId === instance.templateId;
    });
    return {
      setId: template.setId,
      name: SETS[template.setId].name,
      current: current,
      after: alreadyWearing ? current : current + 1,
      totalPieces: SETS[template.setId].pieces.length
    };
  };

  // ============================================================
  // 背包:加入 (堆疊) / 移除 / 材料 / 排序 / 估值
  // ============================================================
  function canStackWith(existing, incoming) {
    var t = templateOf(incoming);
    if (!t || !t.stackable) return false;
    if (!existing || existing.templateId !== incoming.templateId) return false;
    if (existing.rarity !== incoming.rarity) return false;
    if ((existing.enhance || 0) !== (incoming.enhance || 0)) return false;
    if (arr(existing.affixes).length || arr(incoming.affixes).length) return false;
    if (arr(existing.sockets).some(Boolean) || arr(incoming.sockets).some(Boolean)) return false;
    return existing.qty < t.maxStack;
  }
  // 計算加入一件物品需要幾個新格子 (考慮堆疊),不實際修改
  function slotsNeeded(char, instance) {
    var template = templateOf(instance);
    if (!template) return Infinity;
    if (!template.stackable) return 1;
    var remaining = instance.qty || 1;
    inventoryOf(char).forEach(function (existing) {
      if (remaining <= 0) return;
      if (canStackWith(existing, instance)) {
        remaining -= Math.min(template.maxStack - existing.qty, remaining);
      }
    });
    if (remaining <= 0) return 0;
    return Math.ceil(remaining / template.maxStack);
  }
  RPG.slotsNeededFor = function (char, instance) {
    if (!isObj(char)) return Infinity;
    return slotsNeeded(char, instance);
  };
  RPG.freeSlots = function (char) {
    if (!isObj(char)) return 0;
    return Math.max(0, RPG.INVENTORY_CAPACITY - inventoryOf(char).length);
  };
  RPG.addItem = function (char, instance) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在' };
    if (!isObj(instance) || !templateOf(instance)) {
      return { ok: false, reason: '未知物品,無法加入背包' };
    }
    RPG.normalizeInstance(instance);
    var template = templateOf(instance);
    var needed = slotsNeeded(char, instance);
    if (char.inventory.length + needed > RPG.INVENTORY_CAPACITY) {
      return { ok: false, reason: '背包空間不足 (需要 ' + needed + ' 格,剩餘 ' + RPG.freeSlots(char) + ' 格)' };
    }
    if (!template.stackable) {
      char.inventory.push(instance);
      return { ok: true, reason: '', item: instance, stacked: false };
    }
    var remaining = instance.qty;
    var mergedInto = null;
    for (var i = 0; i < char.inventory.length && remaining > 0; i++) {
      var existing = char.inventory[i];
      if (canStackWith(existing, instance)) {
        var move = Math.min(template.maxStack - existing.qty, remaining);
        existing.qty += move;
        remaining -= move;
        mergedInto = existing;
      }
    }
    var firstNew = null;
    while (remaining > 0) {
      var chunkQty = Math.min(template.maxStack, remaining);
      var chunk = remaining === instance.qty && chunkQty === instance.qty
        ? instance
        : RPG.makeItem(instance.templateId, {
            qty: chunkQty, rarity: instance.rarity, level: instance.level
          });
      if (chunk !== instance) chunk.qty = chunkQty;
      char.inventory.push(chunk);
      if (!firstNew) firstNew = chunk;
      remaining -= chunkQty;
    }
    return {
      ok: true, reason: '',
      item: firstNew || mergedInto || instance,
      stacked: !!mergedInto
    };
  };
  // 批次加入:全部成功才生效 (原子),回傳失敗的物品清單
  RPG.addItems = function (char, instances) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在', added: [] };
    var list = arr(instances).filter(Boolean);
    var snapshot = deepClone(char.inventory);
    var added = [];
    for (var i = 0; i < list.length; i++) {
      var result = RPG.addItem(char, list[i]);
      if (!result.ok) {
        char.inventory = snapshot;
        return { ok: false, reason: result.reason, added: [], failed: list[i] };
      }
      added.push(result.item);
    }
    return { ok: true, reason: '', added: added };
  };
  RPG.removeItem = function (char, uid, qty) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在', removed: 0 };
    var found = findInInventory(char, uid);
    if (!found) return { ok: false, reason: '背包中找不到這件物品', removed: 0 };
    var want = isNum(qty) ? clampInt(qty, 1, 9999) : found.item.qty;
    var removed = Math.min(want, found.item.qty);
    found.item.qty -= removed;
    if (found.item.qty <= 0) char.inventory.splice(found.index, 1);
    return { ok: true, reason: '', removed: removed, item: found.item };
  };
  RPG.countItem = function (char, templateId) {
    return sum(inventoryOf(char), function (item) {
      return item && item.templateId === templateId ? (item.qty || 1) : 0;
    });
  };
  RPG.hasMaterials = function (char, materials) {
    if (!isObj(char)) return false;
    return arr(materials).every(function (m) {
      if (!isObj(m)) return false;
      var id = m.itemId || m.templateId || m.id;
      var qty = isNum(m.qty) ? m.qty : 1;
      return !!id && RPG.countItem(char, id) >= qty;
    });
  };
  RPG.missingMaterials = function (char, materials) {
    var missing = [];
    arr(materials).forEach(function (m) {
      if (!isObj(m)) return;
      var id = m.itemId || m.templateId || m.id;
      var qty = isNum(m.qty) ? m.qty : 1;
      var have = id ? RPG.countItem(char, id) : 0;
      if (have < qty) {
        missing.push({
          itemId: id, need: qty, have: have, short: qty - have,
          name: ITEMS[id] ? ITEMS[id].name : id
        });
      }
    });
    return missing;
  };
  // 原子消耗材料:不足時完全不扣,回傳 false
  RPG.consumeMaterials = function (char, materials) {
    if (!ensureChar(char)) return false;
    var list = arr(materials);
    if (!RPG.hasMaterials(char, list)) return false;
    list.forEach(function (m) {
      var id = m.itemId || m.templateId || m.id;
      var remaining = isNum(m.qty) ? m.qty : 1;
      for (var i = char.inventory.length - 1; i >= 0 && remaining > 0; i--) {
        var item = char.inventory[i];
        if (!item || item.templateId !== id) continue;
        var take = Math.min(item.qty, remaining);
        item.qty -= take;
        remaining -= take;
        if (item.qty <= 0) char.inventory.splice(i, 1);
      }
    });
    return true;
  };
  var SORT_COMPARATORS = {
    rarity: function (a, b) {
      return rarityRank(b.rarity) - rarityRank(a.rarity) ||
        RPG.itemPower(b) - RPG.itemPower(a);
    },
    level: function (a, b) {
      return (b.level || 0) - (a.level || 0) || rarityRank(b.rarity) - rarityRank(a.rarity);
    },
    price: function (a, b) { return RPG.itemPrice(b) - RPG.itemPrice(a); },
    sellPrice: function (a, b) { return RPG.sellPrice(b) - RPG.sellPrice(a); },
    power: function (a, b) { return RPG.itemPower(b) - RPG.itemPower(a); },
    name: function (a, b) { return RPG.itemName(a).localeCompare(RPG.itemName(b), 'zh-Hant'); },
    qty: function (a, b) { return (b.qty || 1) - (a.qty || 1); },
    type: function (a, b) {
      var ta = templateOf(a), tb = templateOf(b);
      var order = { weapon: 0, armor: 1, jewelry: 2, gem: 3, consumable: 4, material: 5, quest: 6, misc: 7 };
      var oa = ta ? (order[ta.type] != null ? order[ta.type] : 9) : 9;
      var ob = tb ? (order[tb.type] != null ? order[tb.type] : 9) : 9;
      return oa - ob || rarityRank(b.rarity) - rarityRank(a.rarity) ||
        RPG.itemName(a).localeCompare(RPG.itemName(b), 'zh-Hant');
    },
    slot: function (a, b) {
      var ta = templateOf(a), tb = templateOf(b);
      var sa = ta && ta.slot ? EQUIP_SLOTS.indexOf(ta.slot === 'ring' ? 'ring1' : ta.slot) : 99;
      var sb = tb && tb.slot ? EQUIP_SLOTS.indexOf(tb.slot === 'ring' ? 'ring1' : tb.slot) : 99;
      return sa - sb || RPG.itemPower(b) - RPG.itemPower(a);
    }
  };
  RPG.sortInventory = function (char, by) {
    if (!ensureChar(char)) return [];
    var comparator = SORT_COMPARATORS[by] || SORT_COMPARATORS.type;
    // 先合併可堆疊的同類物品,再排序,整理效果更明顯
    mergeStacks(char);
    char.inventory.sort(comparator);
    return char.inventory;
  };
  function mergeStacks(char) {
    var merged = [];
    char.inventory.forEach(function (item) {
      if (!item) return;
      var template = templateOf(item);
      var placed = false;
      if (template && template.stackable) {
        for (var i = 0; i < merged.length; i++) {
          if (canStackWith(merged[i], item)) {
            var move = Math.min(template.maxStack - merged[i].qty, item.qty);
            merged[i].qty += move;
            item.qty -= move;
            if (item.qty <= 0) { placed = true; break; }
          }
        }
      }
      if (!placed && item.qty > 0) merged.push(item);
    });
    char.inventory = merged;
    return char.inventory;
  }
  RPG.mergeStacks = function (char) {
    if (!ensureChar(char)) return [];
    return mergeStacks(char);
  };
  RPG.inventoryValue = function (char) {
    return sum(inventoryOf(char), function (item) { return RPG.itemPrice(item); });
  };
  RPG.inventorySellValue = function (char) {
    return sum(inventoryOf(char), function (item) { return RPG.sellPrice(item); });
  };
  RPG.inventorySummary = function (char) {
    var inv = inventoryOf(char);
    var byType = {}, byRarity = {};
    inv.forEach(function (item) {
      var t = templateOf(item);
      if (!t) return;
      byType[t.type] = (byType[t.type] || 0) + (item.qty || 1);
      byRarity[item.rarity] = (byRarity[item.rarity] || 0) + 1;
    });
    return {
      slotsUsed: inv.length,
      capacity: RPG.INVENTORY_CAPACITY,
      freeSlots: RPG.freeSlots(char),
      totalItems: sum(inv, function (i) { return i.qty || 1; }),
      byType: byType,
      byRarity: byRarity,
      value: RPG.inventoryValue(char),
      sellValue: RPG.inventorySellValue(char)
    };
  };
  // 賣出背包物品:綁定/任務物品不可賣
  RPG.sellItem = function (char, uid, qty) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在', gold: 0 };
    var found = findInInventory(char, uid);
    if (!found) return { ok: false, reason: '背包中找不到這件物品', gold: 0 };
    var template = templateOf(found.item);
    if (template.type === 'quest') return { ok: false, reason: '任務物品無法出售', gold: 0 };
    if (found.item.bound) return { ok: false, reason: '綁定物品無法出售', gold: 0 };
    var want = isNum(qty) ? clampInt(qty, 1, found.item.qty) : found.item.qty;
    var unit = RPG.sellPrice(RPG.cloneItem(found.item));
    // clone 的 qty 與原物品相同,先正規化成單件價
    var single = deepClone(found.item); single.qty = 1;
    unit = RPG.sellPrice(single);
    var gold = unit * want;
    RPG.removeItem(char, uid, want);
    char.gold += gold;
    return { ok: true, reason: '', gold: gold, sold: want };
  };
  RPG.buyItem = function (char, instance) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在' };
    if (!isObj(instance) || !templateOf(instance)) return { ok: false, reason: '未知物品' };
    var price = RPG.itemPrice(instance);
    if (char.gold < price) {
      return { ok: false, reason: '金幣不足 (需要 ' + formatGold(price) + ',持有 ' + formatGold(char.gold) + ')' };
    }
    if (slotsNeeded(char, instance) > RPG.freeSlots(char)) {
      return { ok: false, reason: '背包空間不足' };
    }
    char.gold -= price;
    var result = RPG.addItem(char, instance);
    if (!result.ok) {
      char.gold += price;
      return result;
    }
    return { ok: true, reason: '', price: price, item: result.item };
  };

  // ============================================================
  // 使用消耗品
  // ============================================================
  function derivedMax(char, kind) {
    // 優先問 rpg-core 的 derivedStats,容忍多種欄位名;沒有就回傳 null
    if (typeof RPG.derivedStats === 'function') {
      try {
        var d = RPG.derivedStats(char);
        if (isObj(d)) {
          if (kind === 'hp') {
            if (isNum(d.maxHp)) return d.maxHp;
            if (isNum(d.hpMax)) return d.hpMax;
            if (isNum(d.maxHP)) return d.maxHP;
          } else {
            if (isNum(d.maxMp)) return d.maxMp;
            if (isNum(d.mpMax)) return d.mpMax;
            if (isNum(d.maxMP)) return d.maxMP;
          }
        }
      } catch (e) { /* core 尚未就緒時忽略 */ }
    }
    if (kind === 'hp' && isNum(char.maxHp)) return char.maxHp;
    if (kind === 'mp' && isNum(char.maxMp)) return char.maxMp;
    return null;
  }
  function applyStatusGuarded(target, statusId, duration, amount, sourceName) {
    if (!statusId) return null;
    if (typeof RPG.applyStatus === 'function') {
      try {
        var result = RPG.applyStatus(target, statusId, duration, amount);
        return { kind: 'buff', status: statusId, duration: duration, amount: amount, applied: result !== false };
      } catch (e) {
        // core 的 applyStatus 簽名不同時,退回自備的狀態列表
      }
    }
    if (!Array.isArray(target.statuses)) target.statuses = [];
    var existing = null;
    target.statuses.forEach(function (s) { if (s && s.id === statusId) existing = s; });
    if (existing) {
      existing.duration = Math.max(existing.duration || 0, duration || 0);
      existing.amount = amount;
    } else {
      target.statuses.push({
        id: statusId, duration: duration || 0, amount: amount || 0,
        source: sourceName || ''
      });
    }
    return { kind: 'buff', status: statusId, duration: duration, amount: amount, applied: true };
  }
  function isDead(entity) {
    return isObj(entity) && isNum(entity.hp) && entity.hp <= 0;
  }
  RPG.useItem = function (char, uid, opts) {
    opts = isObj(opts) ? opts : {};
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在', effects: [] };
    var found = findInInventory(char, uid);
    if (!found) return { ok: false, reason: '背包中找不到這件物品', effects: [] };
    var instance = found.item;
    var template = templateOf(instance);
    if (!template) return { ok: false, reason: '未知物品', effects: [] };
    if (template.type !== 'consumable' || !template.useEffect) {
      return { ok: false, reason: template.name + ' 無法直接使用', effects: [] };
    }
    var level = isNum(char.level) ? char.level : 1;
    if (level < template.levelReq) {
      return { ok: false, reason: '需要等級 ' + template.levelReq + ' 才能使用', effects: [] };
    }
    var fx = template.useEffect;
    var target = isObj(opts.target) ? opts.target : char;
    var effects = [];
    if (fx.kind === 'heal') {
      if (isDead(target)) return { ok: false, reason: '目標已經倒下,無法治療', effects: [] };
      var maxHp = derivedMax(target, 'hp');
      var before = isNum(target.hp) ? target.hp : 0;
      if (maxHp !== null && before >= maxHp) {
        return { ok: false, reason: '生命已滿,不需要治療', effects: [] };
      }
      var healed = fx.amount || 0;
      target.hp = maxHp !== null ? Math.min(maxHp, before + healed) : before + healed;
      effects.push({ kind: 'heal', amount: target.hp - before, hp: target.hp, maxHp: maxHp });
      if (fx.status) {
        var buffFx = applyStatusGuarded(target, fx.status, fx.duration || 60, fx.amount, template.name);
        if (buffFx) effects.push(buffFx);
      }
    } else if (fx.kind === 'mana') {
      var maxMp = derivedMax(target, 'mp');
      var beforeMp = isNum(target.mp) ? target.mp : 0;
      if (maxMp !== null && beforeMp >= maxMp) {
        return { ok: false, reason: '魔力已滿,不需要回復', effects: [] };
      }
      target.mp = maxMp !== null
        ? Math.min(maxMp, beforeMp + (fx.amount || 0))
        : beforeMp + (fx.amount || 0);
      effects.push({ kind: 'mana', amount: target.mp - beforeMp, mp: target.mp, maxMp: maxMp });
    } else if (fx.kind === 'buff') {
      if (isDead(target)) return { ok: false, reason: '目標已經倒下', effects: [] };
      var applied = applyStatusGuarded(target, fx.status, fx.duration || 0, fx.amount || 0, template.name);
      if (applied) effects.push(applied);
      else effects.push({ kind: 'buff', status: fx.status, duration: fx.duration, amount: fx.amount });
    } else if (fx.kind === 'damage') {
      if (!isObj(opts.target)) {
        return { ok: false, reason: '需要指定攻擊目標', effects: [] };
      }
      if (isDead(target)) return { ok: false, reason: '目標已經倒下', effects: [] };
      var dmg = fx.amount || 0;
      // 目標抗性減傷 (若 core 提供 resistances 物件)
      var resKey = fx.status ? fx.status + 'Res' : null;
      if (resKey && isObj(target.resistances) && isNum(target.resistances[resKey])) {
        dmg = Math.round(dmg * (1 - clamp(target.resistances[resKey], 0, 85) / 100));
      }
      if (typeof RPG.dealDamage === 'function') {
        try {
          var dealt = RPG.dealDamage(char, target, dmg, fx.status || 'physical');
          if (isNum(dealt)) dmg = dealt;
          else if (isObj(dealt) && isNum(dealt.amount)) dmg = dealt.amount;
        } catch (e) {
          if (isNum(target.hp)) target.hp = Math.max(0, target.hp - dmg);
        }
      } else if (isNum(target.hp)) {
        target.hp = Math.max(0, target.hp - dmg);
      }
      effects.push({
        kind: 'damage', amount: dmg, element: fx.status || 'physical',
        targetHp: isNum(target.hp) ? target.hp : null,
        killed: isDead(target)
      });
    } else if (fx.kind === 'teleport') {
      var destination = fx.status || 'town';
      effects.push({ kind: 'teleport', destination: destination });
      if (typeof RPG.teleport === 'function') {
        try { RPG.teleport(char, destination); } catch (e) { /* 由上層處理傳送 */ }
      }
      char.pendingTeleport = destination;
    } else if (fx.kind === 'revive') {
      if (!isDead(target)) {
        return { ok: false, reason: '目標尚未倒下,不需要復活', effects: [] };
      }
      var reviveMax = derivedMax(target, 'hp');
      var pct = clamp(isNum(fx.amount) ? fx.amount : 50, 1, 100);
      target.hp = reviveMax !== null
        ? Math.max(1, Math.round(reviveMax * pct / 100))
        : Math.max(1, Math.round(pct * 4));
      if (target.dead) target.dead = false;
      effects.push({ kind: 'revive', amount: target.hp, percent: pct, hp: target.hp });
    } else {
      return { ok: false, reason: '未知的使用效果:' + fx.kind, effects: [] };
    }
    RPG.removeItem(char, uid, 1);
    return { ok: true, reason: '', effects: effects, item: template.name };
  };
  // 快速使用:依種類找背包中第一件可用消耗品 (快捷鍵用)
  RPG.quickUse = function (char, kind, opts) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在', effects: [] };
    var candidates = char.inventory.filter(function (item) {
      var t = templateOf(item);
      return t && t.type === 'consumable' && t.useEffect && t.useEffect.kind === kind;
    });
    if (!candidates.length) {
      return { ok: false, reason: '背包中沒有可用的' + (kind === 'heal' ? '治療' : kind) + '物品', effects: [] };
    }
    // 優先用最小劑量,避免浪費大藥水
    candidates.sort(function (a, b) {
      return (templateOf(a).useEffect.amount || 0) - (templateOf(b).useEffect.amount || 0);
    });
    return RPG.useItem(char, candidates[0].uid, opts);
  };

  // ============================================================
  // 耐久與修理
  // ============================================================
  RPG.damageDurability = function (char, amount, rng) {
    if (!ensureChar(char)) return [];
    var rand = resolveRng(rng);
    var base = isNum(amount) ? amount : 1;
    var report = [];
    equippedList(char).forEach(function (e) {
      var item = e.item;
      if (!isNum(item.maxDurability) || item.maxDurability <= 0) return;
      var slotFactor = e.slot === 'weapon' ? 1.4
        : (e.slot === 'chest' ? 1.2 : (e.slot === 'offhand' ? 1.1 : 0.8));
      var loss = Math.max(0, Math.round(base * slotFactor * rngRange(rand, 0.5, 1.5)));
      if (loss === 0) return;
      var before = item.durability;
      item.durability = Math.max(0, before - loss);
      report.push({
        slot: e.slot, uid: item.uid, name: RPG.itemName(item),
        lost: before - item.durability,
        durability: item.durability, maxDurability: item.maxDurability,
        broken: item.durability <= 0
      });
    });
    return report;
  };
  RPG.repairCost = function (instance) {
    var template = templateOf(instance);
    if (!template || !isNum(instance.maxDurability) || instance.maxDurability <= 0) return 0;
    var missing = instance.maxDurability - clamp(instance.durability, 0, instance.maxDurability);
    if (missing <= 0) return 0;
    var unitPrice = template.price * (rarityInfo(instance.rarity).priceMult /
      rarityInfo(template.rarity).priceMult);
    var costPerPoint = Math.max(0.6, unitPrice / instance.maxDurability * 0.55);
    costPerPoint *= 1 + clampInt(instance.enhance || 0, 0, RPG.MAX_ENHANCE) * 0.12;
    return Math.max(1, Math.round(missing * costPerPoint));
  };
  RPG.repairItem = function (char, uid) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在', cost: 0 };
    var item = RPG.findItem(char, uid);
    if (!item) return { ok: false, reason: '找不到這件物品', cost: 0 };
    var cost = RPG.repairCost(item);
    if (cost <= 0) return { ok: true, reason: '耐久完好,不需要修理', cost: 0, item: item };
    if (char.gold < cost) {
      return { ok: false, reason: '金幣不足 (需要 ' + formatGold(cost) + ')', cost: cost };
    }
    char.gold -= cost;
    item.durability = item.maxDurability;
    return { ok: true, reason: '', cost: cost, item: item };
  };
  RPG.repairAllCost = function (char) {
    if (!isObj(char)) return 0;
    var total = 0;
    equippedList(char).forEach(function (e) { total += RPG.repairCost(e.item); });
    inventoryOf(char).forEach(function (item) { total += RPG.repairCost(item); });
    return total;
  };
  RPG.repairAll = function (char) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在', cost: 0, repaired: 0 };
    var targets = equippedList(char).map(function (e) { return e.item; })
      .concat(char.inventory.slice());
    targets = targets.filter(function (item) { return RPG.repairCost(item) > 0; });
    if (!targets.length) return { ok: true, reason: '全部裝備耐久完好', cost: 0, repaired: 0 };
    // 金幣不足時先修最便宜的,盡量恢復可用裝備
    targets.sort(function (a, b) { return RPG.repairCost(a) - RPG.repairCost(b); });
    var spent = 0, repaired = 0;
    targets.forEach(function (item) {
      var cost = RPG.repairCost(item);
      if (char.gold >= cost) {
        char.gold -= cost;
        spent += cost;
        item.durability = item.maxDurability;
        repaired++;
      }
    });
    if (repaired === 0) {
      return { ok: false, reason: '金幣不足以修理任何裝備', cost: 0, repaired: 0 };
    }
    return {
      ok: true,
      reason: repaired < targets.length ? '金幣不足,僅修理了部分裝備' : '',
      cost: spent, repaired: repaired, remaining: targets.length - repaired
    };
  };

  // ============================================================
  // 鑲嵌寶石
  // ============================================================
  RPG.socketGem = function (char, itemUid, gemUid) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在' };
    var item = RPG.findItem(char, itemUid);
    if (!item) return { ok: false, reason: '找不到要鑲嵌的裝備' };
    var template = templateOf(item);
    if (!template || !template.slot) return { ok: false, reason: '這件物品無法鑲嵌寶石' };
    if (!Array.isArray(item.sockets) || !item.sockets.length) {
      return { ok: false, reason: template.name + ' 沒有鑲嵌孔' };
    }
    var emptyIndex = item.sockets.indexOf(null);
    if (emptyIndex < 0) return { ok: false, reason: '鑲嵌孔已滿' };
    var gemFound = findInInventory(char, gemUid);
    if (!gemFound) return { ok: false, reason: '背包中找不到這顆寶石' };
    var gemTemplate = templateOf(gemFound.item);
    if (!gemTemplate || gemTemplate.type !== 'gem') {
      return { ok: false, reason: gemTemplate ? gemTemplate.name + ' 不是寶石' : '未知物品' };
    }
    if ((char.level || 1) < gemTemplate.levelReq) {
      return { ok: false, reason: '需要等級 ' + gemTemplate.levelReq + ' 才能鑲嵌' + gemTemplate.name };
    }
    item.sockets[emptyIndex] = gemTemplate.id;
    RPG.removeItem(char, gemUid, 1);
    return { ok: true, reason: '', index: emptyIndex, gem: gemTemplate.id, item: item };
  };
  RPG.unsocketCost = function (instance, index) {
    if (!isObj(instance) || !Array.isArray(instance.sockets)) return 0;
    var gemId = instance.sockets[index];
    if (!gemId || !ITEMS[gemId]) return 0;
    return Math.max(10, Math.round(ITEMS[gemId].price * 0.3));
  };
  // 取出寶石需付工錢;金幣不足時不動任何東西
  RPG.unsocketGem = function (char, itemUid, index) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在' };
    var item = RPG.findItem(char, itemUid);
    if (!item) return { ok: false, reason: '找不到這件裝備' };
    if (!Array.isArray(item.sockets) || !isNum(index) ||
        index < 0 || index >= item.sockets.length) {
      return { ok: false, reason: '鑲嵌孔位置不合法' };
    }
    var gemId = item.sockets[index];
    if (!gemId) return { ok: false, reason: '這個鑲嵌孔是空的' };
    var cost = RPG.unsocketCost(item, index);
    if (char.gold < cost) {
      return { ok: false, reason: '金幣不足,取出寶石需要 ' + formatGold(cost) + ' 金幣', cost: cost };
    }
    var gemInstance = RPG.makeItem(gemId, { qty: 1 });
    if (slotsNeeded(char, gemInstance) > RPG.freeSlots(char)) {
      return { ok: false, reason: '背包空間不足,無法取出寶石', cost: cost };
    }
    char.gold -= cost;
    item.sockets[index] = null;
    RPG.addItem(char, gemInstance);
    return { ok: true, reason: '', gem: gemInstance, cost: cost, item: item };
  };
  // 打孔:花費金幣與材料為裝備新增鑲嵌孔 (上限 3)
  RPG.addSocketCost = function (instance) {
    if (!isObj(instance)) return null;
    var current = arr(instance.sockets).length;
    if (current >= 3) return null;
    var gold = [800, 2500, 7000][current] || 7000;
    gold = Math.round(gold * (1 + rarityRank(instance.rarity) * 0.5));
    return { gold: gold, materials: [{ itemId: 'mat_gem_shard', qty: 3 + current * 3 }] };
  };
  RPG.addSocket = function (char, itemUid) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在' };
    var item = RPG.findItem(char, itemUid);
    if (!item) return { ok: false, reason: '找不到這件裝備' };
    var template = templateOf(item);
    if (!template || !template.slot) return { ok: false, reason: '這件物品無法打孔' };
    if (!Array.isArray(item.sockets)) item.sockets = [];
    var cost = RPG.addSocketCost(item);
    if (!cost) return { ok: false, reason: '鑲嵌孔已達上限 (3)' };
    if (char.gold < cost.gold) {
      return { ok: false, reason: '金幣不足 (需要 ' + formatGold(cost.gold) + ')', cost: cost };
    }
    if (!RPG.hasMaterials(char, cost.materials)) {
      return { ok: false, reason: '材料不足', cost: cost, missing: RPG.missingMaterials(char, cost.materials) };
    }
    char.gold -= cost.gold;
    RPG.consumeMaterials(char, cost.materials);
    item.sockets.push(null);
    return { ok: true, reason: '', sockets: item.sockets.length, cost: cost, item: item };
  };

  // ============================================================
  // 強化 (+0 ~ +15):成功率遞減,高階失敗降級甚至損毀
  // ============================================================
  var ENHANCE_CHANCES = [
    1.00, 0.95, 0.90, 0.85, 0.78,   // +0->+1 ... +4->+5
    0.70, 0.62, 0.55, 0.48, 0.42,   // +5->+6 ... +9->+10
    0.36, 0.30, 0.25, 0.20, 0.15    // +10->+11 ... +14->+15
  ];
  RPG.enhanceChance = function (instance) {
    if (!isObj(instance)) return 0;
    var current = clampInt(instance.enhance || 0, 0, RPG.MAX_ENHANCE);
    if (current >= RPG.MAX_ENHANCE) return 0;
    return ENHANCE_CHANCES[current];
  };
  RPG.enhanceCost = function (instance) {
    var template = templateOf(instance);
    if (!template || !template.slot) return 0;
    var current = clampInt(instance.enhance || 0, 0, RPG.MAX_ENHANCE);
    if (current >= RPG.MAX_ENHANCE) return 0;
    var base = 30 + template.levelReq * 8;
    base *= Math.pow(1.32, current);
    base *= 1 + rarityRank(instance.rarity) * 0.35;
    return Math.max(10, Math.round(base));
  };
  RPG.enhanceMaterials = function (instance) {
    var template = templateOf(instance);
    if (!template || !template.slot) return [];
    var current = clampInt(instance.enhance || 0, 0, RPG.MAX_ENHANCE);
    if (current >= RPG.MAX_ENHANCE) return [];
    var materials = [{ itemId: 'mat_enchant_dust', qty: 1 + Math.floor(current / 3) }];
    if (current >= 4) materials.push({ itemId: 'mat_essence_magic', qty: 1 + Math.floor((current - 4) / 4) });
    if (current >= 8) materials.push({ itemId: 'mat_essence_rare', qty: 1 + Math.floor((current - 8) / 4) });
    if (current >= 12) materials.push({ itemId: 'mat_essence_epic', qty: 1 });
    if (current >= 14) materials.push({ itemId: 'mat_essence_legend', qty: 1 });
    return materials;
  };
  function destroyInstance(char, instance) {
    var found = findInInventory(char, instance.uid);
    if (found) { char.inventory.splice(found.index, 1); return true; }
    var eq = findEquipped(char, instance.uid);
    if (eq) { char.equipment[eq.slot] = null; return true; }
    return false;
  }
  RPG.enhanceItem = function (char, uid, rng) {
    if (!ensureChar(char)) return { ok: false, success: false, reason: '角色資料不存在' };
    var item = RPG.findItem(char, uid);
    if (!item) return { ok: false, success: false, reason: '找不到這件裝備' };
    var template = templateOf(item);
    if (!template || !template.slot) {
      return { ok: false, success: false, reason: '這件物品無法強化' };
    }
    var current = clampInt(item.enhance || 0, 0, RPG.MAX_ENHANCE);
    if (current >= RPG.MAX_ENHANCE) {
      return { ok: false, success: false, reason: '已達強化上限 +' + RPG.MAX_ENHANCE };
    }
    var goldCost = RPG.enhanceCost(item);
    var materials = RPG.enhanceMaterials(item);
    if (char.gold < goldCost) {
      return { ok: false, success: false, reason: '金幣不足 (需要 ' + formatGold(goldCost) + ')', cost: goldCost, materials: materials };
    }
    if (!RPG.hasMaterials(char, materials)) {
      return {
        ok: false, success: false, reason: '強化材料不足',
        cost: goldCost, materials: materials,
        missing: RPG.missingMaterials(char, materials)
      };
    }
    char.gold -= goldCost;
    RPG.consumeMaterials(char, materials);
    var rand = resolveRng(rng);
    var chance = RPG.enhanceChance(item);
    if (rngChance(rand, chance)) {
      item.enhance = current + 1;
      return {
        ok: true, success: true, destroyed: false, reason: '',
        enhance: item.enhance, cost: goldCost, chance: chance, item: item
      };
    }
    // 失敗懲罰:+10 起降 1 級,+13 起降 2 級且有機率損毀
    var destroyed = false;
    var dropped = 0;
    if (current >= 13 && rngChance(rand, 0.12)) {
      destroyed = destroyInstance(char, item);
    } else if (current >= 10) {
      dropped = current >= 13 ? 2 : 1;
      item.enhance = Math.max(0, current - dropped);
    }
    return {
      ok: true, success: false, destroyed: destroyed,
      reason: destroyed ? '強化失敗,裝備損毀了!' : '強化失敗',
      enhance: destroyed ? null : item.enhance,
      dropped: dropped, cost: goldCost, chance: chance,
      item: destroyed ? null : item
    };
  };
  // 強化到目標等級的期望花費 (示意估算,含失敗重試)
  RPG.enhanceExpectedCost = function (instance, targetLevel) {
    if (!isObj(instance) || !templateOf(instance)) return null;
    var target = clampInt(isNum(targetLevel) ? targetLevel : RPG.MAX_ENHANCE, 0, RPG.MAX_ENHANCE);
    var current = clampInt(instance.enhance || 0, 0, RPG.MAX_ENHANCE);
    if (target <= current) return { gold: 0, attempts: 0, note: '已達目標等級' };
    var probe = deepClone(instance);
    var gold = 0, attempts = 0;
    for (var lvl = current; lvl < target; lvl++) {
      probe.enhance = lvl;
      var chance = Math.max(0.01, RPG.enhanceChance(probe));
      var expectedTries = 1 / chance;
      // 高階失敗降級會增加實際嘗試次數,以係數粗估
      if (lvl >= 10) expectedTries *= 1.6;
      if (lvl >= 13) expectedTries *= 1.8;
      gold += RPG.enhanceCost(probe) * expectedTries;
      attempts += expectedTries;
    }
    return {
      gold: Math.round(gold), attempts: round1(attempts),
      note: '示意估算,實際結果依運氣而定'
    };
  };

  // ============================================================
  // 分解:裝備 -> 材料 (依類型/稀有度/強化等級)
  // ============================================================
  function disassembleYield(instance, rng) {
    var template = templateOf(instance);
    var rank = rarityRank(instance.rarity);
    var yields = [];
    function add(itemId, qty) {
      if (qty > 0 && ITEMS[itemId]) yields.push({ itemId: itemId, qty: qty });
    }
    if (template.type === 'weapon') {
      if (template.weaponType === 'staff' || template.weaponType === 'wand') {
        add('mat_wood', rngInt(rng, 1, 3) + rank);
      } else if (template.weaponType === 'bow') {
        add('mat_wood', rngInt(rng, 2, 4) + rank);
        add('mat_silk', rngInt(rng, 0, 2));
      } else {
        add(rank >= 3 ? 'mat_mithril_ore' : (rank >= 1 ? 'mat_silver_ore' : 'mat_iron_ore'),
          rngInt(rng, 1, 3) + rank);
      }
    } else if (template.type === 'armor') {
      if (template.armorType === 'cloth') add('mat_silk', rngInt(rng, 1, 3) + rank);
      else if (template.armorType === 'leather') {
        add(rank >= 2 ? 'mat_shadow_leather' : 'mat_leather', rngInt(rng, 1, 3) + rank);
      } else if (template.armorType === 'mail') add('mat_iron_ore', rngInt(rng, 2, 4) + rank);
      else if (template.armorType === 'plate') {
        add(rank >= 3 ? 'mat_adamantite' : 'mat_iron_ore', rngInt(rng, 2, 4) + rank);
        if (rank >= 2) add('mat_dragon_scale', rngInt(rng, 0, 1));
      }
    } else if (template.type === 'jewelry') {
      add('mat_gold_ore', rngInt(rng, 1, 2) + Math.floor(rank / 2));
      add('mat_gem_shard', rngInt(rng, 1, 3));
    } else if (template.type === 'gem') {
      add('mat_gem_shard', rngInt(rng, 2, 5));
    }
    // 稀有度精華
    if (rank >= 1) add('mat_essence_magic', rngInt(rng, 1, 2));
    if (rank >= 2) add('mat_essence_rare', rngInt(rng, 1, 2));
    if (rank >= 3) add('mat_essence_epic', rngInt(rng, 1, 2));
    if (rank >= 4) add('mat_essence_legend', 1);
    if ((instance.enhance || 0) >= 5) {
      add('mat_enchant_dust', Math.floor(instance.enhance / 2));
    }
    // 合併同材料
    var merged = {};
    yields.forEach(function (y) { merged[y.itemId] = (merged[y.itemId] || 0) + y.qty; });
    return keys(merged).map(function (id) { return { itemId: id, qty: merged[id] }; });
  }
  RPG.disassembleYieldPreview = function (instance) {
    // 用固定種子預覽,結果僅供參考 (示意)
    if (!isObj(instance) || !templateOf(instance)) return [];
    return disassembleYield(instance, ownRng(424242));
  };
  RPG.disassemble = function (char, uid, rng) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在', materials: [] };
    var found = findInInventory(char, uid);
    if (!found) {
      if (findEquipped(char, uid)) {
        return { ok: false, reason: '請先卸下裝備再分解', materials: [] };
      }
      return { ok: false, reason: '背包中找不到這件物品', materials: [] };
    }
    var instance = found.item;
    var template = templateOf(instance);
    if (template.type === 'quest') {
      return { ok: false, reason: '任務物品無法分解', materials: [] };
    }
    if (template.type === 'consumable' || template.type === 'material') {
      return { ok: false, reason: template.name + ' 無法分解', materials: [] };
    }
    var rand = resolveRng(rng);
    var yields = disassembleYield(instance, rand);
    // 鑲嵌的寶石有 50% 機率完整回收
    var recoveredGems = [];
    arr(instance.sockets).forEach(function (gemId) {
      if (gemId && rngChance(rand, 0.5)) recoveredGems.push(gemId);
    });
    // 先確認背包放得下產出 (分解本身會空出一格)
    var neededSlots = 0;
    yields.forEach(function (y) {
      neededSlots += slotsNeeded(char, RPG.makeItem(y.itemId, { qty: y.qty }));
    });
    recoveredGems.forEach(function (gemId) {
      neededSlots += slotsNeeded(char, RPG.makeItem(gemId, { qty: 1 }));
    });
    if (char.inventory.length - 1 + neededSlots > RPG.INVENTORY_CAPACITY) {
      return { ok: false, reason: '背包空間不足,無法分解', materials: [] };
    }
    char.inventory.splice(found.index, 1);
    var gained = [];
    yields.forEach(function (y) {
      var matInstance = RPG.makeItem(y.itemId, { qty: y.qty, rng: rand });
      RPG.addItem(char, matInstance);
      gained.push({ itemId: y.itemId, qty: y.qty, name: ITEMS[y.itemId].name });
    });
    recoveredGems.forEach(function (gemId) {
      RPG.addItem(char, RPG.makeItem(gemId, { qty: 1, rng: rand }));
      gained.push({ itemId: gemId, qty: 1, name: ITEMS[gemId].name });
    });
    return { ok: true, reason: '', materials: gained, item: template.name };
  };

  // ============================================================
  // Tooltip 與屬性文字化
  // ============================================================
  function statLine(key, value) {
    var label = STAT_LABELS[key] || key;
    var suffix = PERCENT_STATS[key] ? '%' : '';
    return label + ' ' + signed(value) + suffix;
  }
  RPG.statLabel = function (key) { return STAT_LABELS[key] || key; };
  RPG.formatStat = statLine;
  function useEffectText(template) {
    var fx = template.useEffect;
    if (!fx) return null;
    switch (fx.kind) {
      case 'heal': return '使用:回復 ' + fx.amount + ' 點生命';
      case 'mana': return '使用:回復 ' + fx.amount + ' 點魔力';
      case 'buff': return '使用:獲得「' + (fx.status || '增益') + '」效果 ' +
        (fx.duration || 0) + ' 秒' + (fx.amount ? ' (強度 ' + fx.amount + ')' : '');
      case 'damage': return '使用:對目標造成 ' + fx.amount + ' 點' +
        ({ fire: '火焰', frost: '冰霜', lightning: '閃電', shadow: '暗影', physical: '物理' }[fx.status] || '') + '傷害';
      case 'teleport': return '使用:傳送至' + (fx.status === 'town' ? '城鎮' : '地城入口');
      case 'revive': return '使用:復活倒下的同伴並回復 ' + fx.amount + '% 生命';
      default: return '使用:未知效果';
    }
  }
  RPG.itemTooltipLines = function (instance, char) {
    var template = templateOf(instance);
    if (!template) return ['未知物品'];
    var lines = [];
    var rarity = normalizeRarity(instance.rarity, template.rarity);
    lines.push(template.icon + ' ' + RPG.itemName(instance));
    var typeText = TYPE_LABELS[template.type] || template.type;
    if (template.weaponType) typeText += ' · ' + (WEAPON_LABELS[template.weaponType] || template.weaponType);
    if (template.armorType) typeText += ' · ' + (ARMOR_LABELS[template.armorType] || template.armorType);
    if (template.slot) typeText += ' · ' + (SLOT_LABELS[template.slot] || template.slot);
    lines.push(rarityInfo(rarity).name + ' ' + typeText +
      (instance.qty > 1 ? ' · 數量 ' + instance.qty : ''));
    if (template.levelReq > 1 || template.slot) {
      var reqLine = '需要等級 ' + template.levelReq;
      if (char && (char.level || 1) < template.levelReq) reqLine += ' (等級不足)';
      lines.push(reqLine);
    }
    if (template.classReq) {
      var classNames = template.classReq.map(function (c) {
        var def = classDef(c);
        return def && def.name ? def.name : c;
      }).join('、');
      var classLine = '職業限制:' + classNames;
      if (char && !classAllowed(template.classReq, char.classId)) classLine += ' (職業不符)';
      lines.push(classLine);
    }
    var stats = RPG.itemStats(instance);
    if (template.damage) {
      lines.push('攻擊力 ' + stats.damageMin + ' - ' + stats.damageMax +
        ' (平均 ' + round1((stats.damageMin + stats.damageMax) / 2) + ')');
    }
    if (stats.defense) lines.push('防禦力 +' + stats.defense);
    STAT_KEYS.forEach(function (k) {
      if (stats[k]) lines.push(statLine(k, stats[k]));
    });
    arr(instance.affixes).forEach(function (a) {
      var def = AFFIX_BY_ID[a.id];
      var label = a.stat === 'damageMax' ? '最大攻擊力'
        : (a.stat === 'defense' ? '防禦力' : (STAT_LABELS[a.stat] || a.stat));
      var suffix = PERCENT_STATS[a.stat] ? '%' : '';
      lines.push('✦ ' + (def ? (def.namePrefix || def.nameSuffix) : a.id) +
        ':' + label + ' ' + signed(a.value) + suffix);
    });
    if (arr(instance.sockets).length) {
      instance.sockets.forEach(function (gemId, idx) {
        if (gemId && ITEMS[gemId]) {
          var gemStats = keys(ITEMS[gemId].stats).map(function (k) {
            return statLine(k, ITEMS[gemId].stats[k]);
          }).join('、');
          lines.push('◆ 鑲嵌孔 ' + (idx + 1) + ':' + ITEMS[gemId].icon + ' ' +
            ITEMS[gemId].name + ' (' + gemStats + ')');
        } else {
          lines.push('◇ 鑲嵌孔 ' + (idx + 1) + ':(空)');
        }
      });
    }
    if (template.setId && SETS[template.setId]) {
      var set = SETS[template.setId];
      var progress = char ? RPG.setProgressIfEquipped(char, instance) : null;
      lines.push('套裝:' + set.name +
        (progress ? ' (' + progress.current + '/' + progress.totalPieces + ')' : ''));
      keys(set.bonuses).map(Number).sort(function (a, b) { return a - b; })
        .forEach(function (threshold) {
          var active = progress && progress.current >= threshold;
          lines.push('  ' + (active ? '●' : '○') + ' ' + threshold + ' 件:' +
            set.bonuses[threshold].desc);
        });
    }
    var fxText = useEffectText(template);
    if (fxText) lines.push(fxText);
    if (template.desc) lines.push(template.desc);
    if (instance.enhance > 0) {
      lines.push('強化 +' + instance.enhance + ' (屬性 +' +
        Math.round((enhanceFactor(instance) - 1) * 100) + '%)');
    }
    if (isNum(instance.maxDurability) && instance.maxDurability > 0) {
      var durLine = '耐久 ' + instance.durability + ' / ' + instance.maxDurability;
      if (RPG.isBroken(instance)) durLine += ' (已損壞,屬性減半)';
      else if (RPG.durabilityRatio(instance) < 0.2) durLine += ' (即將損壞)';
      lines.push(durLine);
    }
    if (template.slot) lines.push('戰力 ' + RPG.itemPower(instance));
    if (instance.bound) lines.push('已綁定 (無法出售)');
    else if (template.type === 'quest') lines.push('任務物品 (無法出售)');
    else {
      lines.push('買入 ' + formatGold(RPG.itemPrice(instance)) + ' 金幣 · 出售 ' +
        formatGold(RPG.sellPrice(instance)) + ' 金幣');
    }
    if (char && template.slot) {
      var check = RPG.canEquip(char, instance);
      if (!check.ok) lines.push('⚠ ' + check.reason);
    }
    return lines;
  };
  // 與身上裝備比較的 tooltip 附加行
  RPG.compareTooltipLines = function (char, instance) {
    var template = templateOf(instance);
    if (!template || !template.slot || !isObj(char)) return [];
    ensureChar(char);
    var slot = template.slot === 'ring'
      ? (char.equipment.ring1 ? 'ring1' : 'ring2')
      : template.slot;
    var current = char.equipment[slot];
    if (!current) return ['目前該部位未裝備任何物品'];
    if (current.uid === instance.uid) return ['已裝備中'];
    var cmp = RPG.compareItems(instance, current);
    var lines = ['與目前裝備「' + RPG.itemName(current) + '」比較:'];
    keys(cmp.deltas).forEach(function (k) {
      var label = k === 'damageMin' ? '最小攻擊力'
        : k === 'damageMax' ? '最大攻擊力'
        : k === 'defense' ? '防禦力'
        : (STAT_LABELS[k] || k);
      var suffix = PERCENT_STATS[k] ? '%' : '';
      lines.push('  ' + (cmp.deltas[k] > 0 ? '▲' : '▼') + ' ' + label + ' ' +
        signed(cmp.deltas[k]) + suffix);
    });
    lines.push('  戰力 ' + signed(cmp.powerDelta) +
      ' (' + cmp.powerB + ' → ' + cmp.powerA + ')');
    return lines;
  };

  // ============================================================
  // 篩選與搜尋
  // ============================================================
  RPG.filterItems = function (templates, criteria) {
    criteria = isObj(criteria) ? criteria : {};
    var list;
    if (Array.isArray(templates)) list = templates.slice();
    else if (isObj(templates)) list = keys(templates).map(function (id) { return templates[id]; });
    else list = RPG.allItemTemplates();
    return list.filter(function (t) {
      if (!t) return false;
      if (criteria.type && t.type !== criteria.type) return false;
      if (Array.isArray(criteria.types) && criteria.types.indexOf(t.type) < 0) return false;
      if (criteria.slot && t.slot !== criteria.slot) return false;
      if (criteria.weaponType && t.weaponType !== criteria.weaponType) return false;
      if (criteria.armorType && t.armorType !== criteria.armorType) return false;
      if (criteria.rarity && t.rarity !== criteria.rarity) return false;
      if (criteria.minRarity && !rarityAtLeast(t.rarity, criteria.minRarity)) return false;
      if (criteria.maxRarity && rarityRank(t.rarity) > rarityRank(criteria.maxRarity)) return false;
      if (isNum(criteria.minLevel) && t.levelReq < criteria.minLevel) return false;
      if (isNum(criteria.maxLevel) && t.levelReq > criteria.maxLevel) return false;
      if (criteria.classId && t.slot && !classAllowed(t.classReq, criteria.classId)) return false;
      if (criteria.setId && t.setId !== criteria.setId) return false;
      if (criteria.stackable != null && !!t.stackable !== !!criteria.stackable) return false;
      if (criteria.hasSockets && !t.sockets) return false;
      if (criteria.tag && arr(t.tags).indexOf(criteria.tag) < 0) return false;
      if (criteria.search) {
        var q = String(criteria.search).toLowerCase();
        var hay = (t.name + ' ' + t.id + ' ' + t.desc).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
  };
  function searchScore(template, query) {
    var q = query.toLowerCase();
    var name = template.name.toLowerCase();
    var score = 0;
    if (name === q) score += 100;
    else if (name.indexOf(q) === 0) score += 60;
    else if (name.indexOf(q) >= 0) score += 40;
    if (template.id.toLowerCase().indexOf(q) >= 0) score += 25;
    if ((template.desc || '').toLowerCase().indexOf(q) >= 0) score += 12;
    var typeLabel = TYPE_LABELS[template.type] || '';
    if (typeLabel.indexOf(query) >= 0) score += 10;
    if (template.weaponType && (WEAPON_LABELS[template.weaponType] || '').indexOf(query) >= 0) score += 10;
    if (template.armorType && (ARMOR_LABELS[template.armorType] || '').indexOf(query) >= 0) score += 10;
    if (template.slot && (SLOT_LABELS[template.slot] || '').indexOf(query) >= 0) score += 8;
    if (rarityInfo(template.rarity).name.indexOf(query) >= 0) score += 8;
    if (template.setId && SETS[template.setId] &&
        SETS[template.setId].name.indexOf(query) >= 0) score += 15;
    arr(template.tags).forEach(function (tag) {
      if (tag.toLowerCase().indexOf(q) >= 0) score += 5;
    });
    return score;
  }
  RPG.searchItems = function (query, limit) {
    var q = str(query).trim();
    if (!q) return [];
    var scored = RPG.allItemTemplates()
      .map(function (t) { return { template: t, score: searchScore(t, q) }; })
      .filter(function (e) { return e.score > 0; })
      .sort(function (a, b) {
        return b.score - a.score || rarityRank(b.template.rarity) - rarityRank(a.template.rarity);
      });
    var n = clampInt(isNum(limit) ? limit : 30, 1, 500);
    return scored.slice(0, n).map(function (e) { return e.template; });
  };
  // 在角色背包中搜尋實例
  RPG.searchInventory = function (char, query) {
    var q = str(query).trim();
    if (!q || !isObj(char)) return [];
    return inventoryOf(char).filter(function (item) {
      var t = templateOf(item);
      if (!t) return false;
      return searchScore(t, q) > 0 ||
        RPG.itemName(item).indexOf(q) >= 0 ||
        rarityInfo(item.rarity).name.indexOf(q) >= 0;
    });
  };

  // ============================================================
  // 重鑄詞綴 / 升階稀有度
  // ============================================================
  RPG.reforgeCost = function (instance) {
    var template = templateOf(instance);
    if (!template || !template.slot) return null;
    var rank = rarityRank(instance.rarity);
    if (rank === 0) return null; // 普通裝備沒有詞綴可重鑄
    return {
      gold: Math.round((120 + template.levelReq * 22) * (1 + rank * 0.7)),
      materials: [{ itemId: 'mat_enchant_dust', qty: rank + 1 }]
    };
  };
  RPG.reforgeItem = function (char, uid, rng) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在' };
    var item = RPG.findItem(char, uid);
    if (!item) return { ok: false, reason: '找不到這件裝備' };
    var template = templateOf(item);
    var cost = RPG.reforgeCost(item);
    if (!cost) return { ok: false, reason: '這件裝備無法重鑄 (普通裝備無詞綴)' };
    if (char.gold < cost.gold) {
      return { ok: false, reason: '金幣不足 (需要 ' + formatGold(cost.gold) + ')', cost: cost };
    }
    if (!RPG.hasMaterials(char, cost.materials)) {
      return { ok: false, reason: '材料不足', cost: cost, missing: RPG.missingMaterials(char, cost.materials) };
    }
    char.gold -= cost.gold;
    RPG.consumeMaterials(char, cost.materials);
    var oldAffixes = deepClone(item.affixes);
    var count = Math.max(arr(item.affixes).length, defaultAffixCount(item.rarity));
    item.affixes = RPG.rollAffixes(template, item.rarity, item.level, count, resolveRng(rng));
    return { ok: true, reason: '', cost: cost, oldAffixes: oldAffixes, affixes: item.affixes, item: item };
  };
  RPG.upgradeRarityCost = function (instance) {
    var template = templateOf(instance);
    if (!template || !template.slot) return null;
    var rank = rarityRank(instance.rarity);
    if (rank >= rarityOrder().length - 1) return null;
    var essenceByRank = ['mat_essence_magic', 'mat_essence_rare', 'mat_essence_epic', 'mat_essence_legend'];
    return {
      gold: Math.round((300 + template.levelReq * 60) * Math.pow(2.1, rank)),
      materials: [
        { itemId: essenceByRank[rank], qty: 2 + rank },
        { itemId: 'mat_enchant_dust', qty: 3 + rank * 2 }
      ],
      toRarity: bumpRarity(instance.rarity, 1)
    };
  };
  RPG.upgradeRarity = function (char, uid, rng) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在' };
    var item = RPG.findItem(char, uid);
    if (!item) return { ok: false, reason: '找不到這件裝備' };
    var template = templateOf(item);
    var cost = RPG.upgradeRarityCost(item);
    if (!cost) return { ok: false, reason: '已是最高稀有度,無法升階' };
    if (char.gold < cost.gold) {
      return { ok: false, reason: '金幣不足 (需要 ' + formatGold(cost.gold) + ')', cost: cost };
    }
    if (!RPG.hasMaterials(char, cost.materials)) {
      return { ok: false, reason: '材料不足', cost: cost, missing: RPG.missingMaterials(char, cost.materials) };
    }
    char.gold -= cost.gold;
    RPG.consumeMaterials(char, cost.materials);
    var fromRarity = item.rarity;
    item.rarity = cost.toRarity;
    // 補齊新稀有度應有的詞綴數,並可能多一個鑲嵌孔
    var wantAffixes = defaultAffixCount(item.rarity);
    if (arr(item.affixes).length < wantAffixes) {
      var extra = RPG.rollAffixes(template, item.rarity, item.level,
        wantAffixes - item.affixes.length, resolveRng(rng));
      item.affixes = item.affixes.concat(extra);
    }
    var wantSockets = defaultSockets(template, item.rarity);
    while (arr(item.sockets).length < wantSockets) item.sockets.push(null);
    var newMaxDur = baseDurability(template, item.rarity);
    if (newMaxDur > item.maxDurability) {
      item.durability += newMaxDur - item.maxDurability;
      item.maxDurability = newMaxDur;
    }
    return {
      ok: true, reason: '', fromRarity: fromRarity, toRarity: item.rarity,
      cost: cost, item: item
    };
  };

  // ============================================================
  // 製作與材料轉換
  // ============================================================
  var RECIPES = [
    { id: 'craft_hp_m', name: '製作中型生命藥水', result: { itemId: 'pot_hp_m', qty: 1 },
      materials: [{ itemId: 'mat_herb', qty: 3 }], gold: 10, levelReq: 1 },
    { id: 'craft_hp_l', name: '製作大型生命藥水', result: { itemId: 'pot_hp_l', qty: 1 },
      materials: [{ itemId: 'mat_herb', qty: 4 }, { itemId: 'mat_moonflower', qty: 1 }], gold: 30, levelReq: 8 },
    { id: 'craft_mp_m', name: '製作中型魔力藥水', result: { itemId: 'pot_mp_m', qty: 1 },
      materials: [{ itemId: 'mat_herb', qty: 2 }, { itemId: 'mat_essence_magic', qty: 1 }], gold: 10, levelReq: 1 },
    { id: 'craft_mp_l', name: '製作大型魔力藥水', result: { itemId: 'pot_mp_l', qty: 1 },
      materials: [{ itemId: 'mat_moonflower', qty: 2 }, { itemId: 'mat_essence_magic', qty: 1 }], gold: 30, levelReq: 8 },
    { id: 'craft_elixir', name: '製作萬能靈藥', result: { itemId: 'pot_elixir', qty: 1 },
      materials: [{ itemId: 'mat_starpetal', qty: 1 }, { itemId: 'mat_dragonherb', qty: 2 },
        { itemId: 'mat_essence_rare', qty: 1 }], gold: 150, levelReq: 20 },
    { id: 'craft_antidote', name: '製作解毒劑', result: { itemId: 'pot_antidote', qty: 2 },
      materials: [{ itemId: 'mat_herb', qty: 2 }], gold: 5, levelReq: 1 },
    { id: 'craft_bomb', name: '製作燃燒瓶', result: { itemId: 'bomb_fire', qty: 1 },
      materials: [{ itemId: 'mat_dragonherb', qty: 1 }, { itemId: 'mat_wood', qty: 1 }], gold: 20, levelReq: 8 },
    { id: 'craft_scroll_tp', name: '製作回城卷軸', result: { itemId: 'scroll_teleport', qty: 1 },
      materials: [{ itemId: 'mat_silk', qty: 1 }, { itemId: 'mat_essence_magic', qty: 1 }], gold: 15, levelReq: 3 },
    { id: 'craft_gem_ruby', name: '打磨大紅寶石', result: { itemId: 'gem_ruby_l', qty: 1 },
      materials: [{ itemId: 'gem_ruby_s', qty: 3 }, { itemId: 'mat_gem_shard', qty: 2 }], gold: 200, levelReq: 15 },
    { id: 'craft_gem_emerald', name: '打磨大翡翠', result: { itemId: 'gem_emerald_l', qty: 1 },
      materials: [{ itemId: 'gem_emerald_s', qty: 3 }, { itemId: 'mat_gem_shard', qty: 2 }], gold: 200, levelReq: 15 },
    { id: 'craft_gem_sapphire', name: '打磨大藍寶石', result: { itemId: 'gem_sapphire_l', qty: 1 },
      materials: [{ itemId: 'gem_sapphire_s', qty: 3 }, { itemId: 'mat_gem_shard', qty: 2 }], gold: 200, levelReq: 15 },
    { id: 'craft_essence_rare', name: '凝聚稀有精華', result: { itemId: 'mat_essence_rare', qty: 1 },
      materials: [{ itemId: 'mat_essence_magic', qty: 4 }], gold: 50, levelReq: 10 },
    { id: 'craft_essence_epic', name: '凝聚史詩精華', result: { itemId: 'mat_essence_epic', qty: 1 },
      materials: [{ itemId: 'mat_essence_rare', qty: 4 }], gold: 200, levelReq: 20 },
    { id: 'craft_essence_legend', name: '凝聚傳說精華', result: { itemId: 'mat_essence_legend', qty: 1 },
      materials: [{ itemId: 'mat_essence_epic', qty: 4 }], gold: 800, levelReq: 35 },
    { id: 'craft_enchant_dust', name: '研磨附魔粉塵', result: { itemId: 'mat_enchant_dust', qty: 2 },
      materials: [{ itemId: 'mat_gem_shard', qty: 2 }, { itemId: 'mat_essence_magic', qty: 1 }], gold: 20, levelReq: 8 },
    { id: 'craft_lockpick', name: '製作開鎖工具', result: { itemId: 'misc_lockpick', qty: 3 },
      materials: [{ itemId: 'mat_iron_ore', qty: 1 }], gold: 5, levelReq: 3 }
  ];
  RPG.ITEM_RECIPES = RECIPES;
  if (!RPG.RECIPES) RPG.RECIPES = RECIPES;
  RPG.recipeDef = function (recipeId) {
    for (var i = 0; i < RECIPES.length; i++) {
      if (RECIPES[i].id === recipeId) return RECIPES[i];
    }
    return null;
  };
  RPG.craftableRecipes = function (char) {
    return RECIPES.map(function (recipe) {
      var missing = isObj(char) ? RPG.missingMaterials(char, recipe.materials) : [];
      return {
        recipe: recipe,
        canCraft: isObj(char) && !missing.length &&
          (char.gold || 0) >= recipe.gold &&
          (char.level || 1) >= recipe.levelReq,
        missing: missing,
        goldShort: isObj(char) ? Math.max(0, recipe.gold - (char.gold || 0)) : recipe.gold
      };
    });
  };
  RPG.craft = function (char, recipeId, times) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在' };
    var recipe = RPG.recipeDef(recipeId);
    if (!recipe) return { ok: false, reason: '未知的製作配方' };
    var n = clampInt(isNum(times) ? times : 1, 1, 99);
    if ((char.level || 1) < recipe.levelReq) {
      return { ok: false, reason: '需要等級 ' + recipe.levelReq + ' 才能製作' };
    }
    var materials = recipe.materials.map(function (m) {
      return { itemId: m.itemId, qty: m.qty * n };
    });
    if (!RPG.hasMaterials(char, materials)) {
      return { ok: false, reason: '材料不足', missing: RPG.missingMaterials(char, materials) };
    }
    var goldCost = recipe.gold * n;
    if (char.gold < goldCost) {
      return { ok: false, reason: '金幣不足 (需要 ' + formatGold(goldCost) + ')' };
    }
    var resultItem = RPG.makeItem(recipe.result.itemId, { qty: recipe.result.qty * n });
    if (slotsNeeded(char, resultItem) > RPG.freeSlots(char) + 0 &&
        RPG.countItem(char, recipe.result.itemId) === 0) {
      // 材料消耗後可能空出格子,這裡只做保守檢查:完全沒空間且無法堆疊才擋
      if (RPG.freeSlots(char) === 0) return { ok: false, reason: '背包空間不足' };
    }
    char.gold -= goldCost;
    RPG.consumeMaterials(char, materials);
    var added = RPG.addItem(char, resultItem);
    if (!added.ok) {
      // 退還材料與金幣,維持原子性
      char.gold += goldCost;
      materials.forEach(function (m) {
        RPG.addItem(char, RPG.makeItem(m.itemId, { qty: m.qty }));
      });
      return { ok: false, reason: added.reason };
    }
    return {
      ok: true, reason: '', recipe: recipe, times: n,
      item: added.item, gold: goldCost,
      resultName: ITEMS[recipe.result.itemId].name,
      resultQty: recipe.result.qty * n
    };
  };
  // 材料上繳/兌換估值:把一批材料換算成等值金幣 (公會任務用)
  RPG.materialsValue = function (materials) {
    return sum(arr(materials), function (m) {
      var id = m && (m.itemId || m.templateId || m.id);
      var t = id && ITEMS[id];
      return t ? t.price * (isNum(m.qty) ? m.qty : 1) : 0;
    });
  };

  // ============================================================
  // 自動裝備 / 批次分解 / 新手裝備包
  // ============================================================
  // 從背包挑出每個部位戰力最高的可用裝備 (不實際穿上)
  RPG.bestInBag = function (char) {
    if (!ensureChar(char)) return {};
    var best = {};
    char.inventory.forEach(function (item) {
      var t = templateOf(item);
      if (!t || !t.slot) return;
      if (!RPG.canEquip(char, item).ok) return;
      var slot = t.slot;
      if (!best[slot] || RPG.itemPower(item) > RPG.itemPower(best[slot])) {
        best[slot] = item;
      }
    });
    return best;
  };
  RPG.autoEquipBest = function (char) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在', changes: [] };
    var changes = [];
    var best = RPG.bestInBag(char);
    keys(best).forEach(function (slot) {
      var candidate = best[slot];
      var slotsToCheck = slot === 'ring' ? ['ring1', 'ring2'] : [slot];
      var weakestSlot = null, weakestPower = Infinity;
      slotsToCheck.forEach(function (s) {
        var current = char.equipment[s];
        var power = current ? RPG.itemPower(current) : -1;
        if (power < weakestPower) { weakestPower = power; weakestSlot = s; }
      });
      if (RPG.itemPower(candidate) > weakestPower) {
        // 戒指需要先確認 equipItem 會選到較弱的那格:若 ring1 較強,先暫時交換
        if (slot === 'ring' && weakestSlot === 'ring2' &&
            char.equipment.ring1 && char.equipment.ring2) {
          var tmp = char.equipment.ring1;
          char.equipment.ring1 = char.equipment.ring2;
          char.equipment.ring2 = tmp;
        }
        var before = char.equipment[weakestSlot];
        var result = RPG.equipItem(char, candidate.uid);
        if (result.ok) {
          changes.push({
            slot: result.slot,
            equipped: RPG.itemName(candidate),
            unequipped: before ? RPG.itemName(before) : null,
            powerGain: RPG.itemPower(candidate) - Math.max(0, weakestPower)
          });
        }
      }
    });
    return { ok: true, reason: '', changes: changes };
  };
  // 批次分解指定稀有度以下的裝備 (清背包用),跳過綁定/套裝件
  RPG.disassembleAll = function (char, maxRarity, rng) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在', count: 0, materials: [] };
    var limit = rarityRank(normalizeRarity(maxRarity, 'uncommon'));
    var rand = resolveRng(rng);
    var targets = char.inventory.filter(function (item) {
      var t = templateOf(item);
      return t && t.slot && !t.setId && !item.bound &&
        rarityRank(item.rarity) <= limit && !(item.enhance > 0);
    });
    var gainedMap = {};
    var count = 0;
    targets.forEach(function (item) {
      var result = RPG.disassemble(char, item.uid, rand);
      if (result.ok) {
        count++;
        result.materials.forEach(function (m) {
          gainedMap[m.itemId] = (gainedMap[m.itemId] || 0) + m.qty;
        });
      }
    });
    return {
      ok: true, reason: '', count: count,
      materials: keys(gainedMap).map(function (id) {
        return { itemId: id, qty: gainedMap[id], name: ITEMS[id].name };
      })
    };
  };
  // 出售背包中指定稀有度以下的非綁定裝備
  RPG.sellAllBelow = function (char, maxRarity) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在', count: 0, gold: 0 };
    var limit = rarityRank(normalizeRarity(maxRarity, 'common'));
    var targets = char.inventory.filter(function (item) {
      var t = templateOf(item);
      return t && t.type !== 'quest' && !item.bound && !t.setId &&
        rarityRank(item.rarity) <= limit;
    });
    var gold = 0, count = 0;
    targets.forEach(function (item) {
      var result = RPG.sellItem(char, item.uid);
      if (result.ok) { gold += result.gold; count++; }
    });
    return { ok: true, reason: '', count: count, gold: gold };
  };
  // 依職業給新手裝備包 (建立角色時呼叫)
  RPG.starterKit = function (classId, rng) {
    var rand = resolveRng(rng);
    var canon = canonicalClass(classId) || 'warrior';
    var weaponByClass = {
      warrior: 'w_sword_1', paladin: 'w_mace_1', mage: 'w_staff_1',
      cleric: 'w_mace_1', rogue: 'w_dagger_1', ranger: 'w_bow_1'
    };
    var armorByClass = {
      warrior: 'mail', paladin: 'plate', mage: 'cloth',
      cleric: 'mail', rogue: 'leather', ranger: 'leather'
    };
    var armorType = armorByClass[canon] || 'leather';
    var ids = [
      weaponByClass[canon] || 'w_sword_1',
      'a_' + armorType + '_chest_1',
      'a_' + armorType + '_legs_1',
      'a_' + armorType + '_feet_1'
    ];
    var kit = ids.map(function (id) { return RPG.makeItem(id, { rng: rand }); });
    kit.push(RPG.makeItem('pot_hp_s', { rng: rand, qty: 5 }));
    kit.push(RPG.makeItem('pot_mp_s', { rng: rand, qty: 3 }));
    kit.push(RPG.makeItem('food_bread', { rng: rand, qty: 3 }));
    kit.push(RPG.makeItem('scroll_teleport', { rng: rand, qty: 1 }));
    return kit;
  };
  RPG.giveStarterKit = function (char, rng) {
    if (!ensureChar(char)) return { ok: false, reason: '角色資料不存在' };
    var kit = RPG.starterKit(char.classId, rng);
    var result = RPG.addItems(char, kit);
    if (!result.ok) return result;
    RPG.autoEquipBest(char);
    return { ok: true, reason: '', items: kit };
  };

  // ============================================================
  // 掉落模擬與圖鑑統計 (平衡調整/成就系統用)
  // ============================================================
  RPG.simulateLoot = function (level, source, trials, rng, classId) {
    var rand = resolveRng(rng);
    var n = clampInt(isNum(trials) ? trials : 1000, 1, 100000);
    var byRarity = {}, byType = {};
    var totalValue = 0, totalPower = 0, gearCount = 0;
    for (var i = 0; i < n; i++) {
      var item = RPG.generateLoot({
        level: level, source: source, rng: rand, classId: classId
      });
      if (!item) continue;
      var t = templateOf(item);
      byRarity[item.rarity] = (byRarity[item.rarity] || 0) + 1;
      byType[t.type] = (byType[t.type] || 0) + 1;
      totalValue += RPG.sellPrice(item);
      if (t.slot) { gearCount++; totalPower += RPG.itemPower(item); }
    }
    function pct(map, allKeys) {
      var out = {};
      (allKeys || keys(map)).forEach(function (k) {
        out[k] = round1((map[k] || 0) / n * 100);
      });
      return out;
    }
    return {
      trials: n, level: level, source: source || 'enemy',
      rarityPct: pct(byRarity, rarityOrder()), typePct: pct(byType),
      avgSellValue: Math.round(totalValue / n),
      gearRate: round1(gearCount / n * 100),
      avgGearPower: gearCount ? Math.round(totalPower / gearCount) : 0
    };
  };
  RPG.collectionStats = function (ownedTemplateIds) {
    var owned = {};
    arr(ownedTemplateIds).forEach(function (id) { owned[id] = 1; });
    var byType = {}, byRarity = {};
    var total = 0, have = 0;
    RPG.allItemTemplates().forEach(function (t) {
      total++;
      if (owned[t.id]) have++;
      if (!byType[t.type]) byType[t.type] = { total: 0, have: 0 };
      byType[t.type].total++;
      if (owned[t.id]) byType[t.type].have++;
      if (!byRarity[t.rarity]) byRarity[t.rarity] = { total: 0, have: 0 };
      byRarity[t.rarity].total++;
      if (owned[t.id]) byRarity[t.rarity].have++;
    });
    return {
      total: total, have: have,
      percent: total ? round1(have / total * 100) : 0,
      byType: byType, byRarity: byRarity
    };
  };
  RPG.catalogByType = function () {
    var catalog = {};
    RPG.allItemTemplates().forEach(function (t) {
      if (!catalog[t.type]) catalog[t.type] = [];
      catalog[t.type].push(t);
    });
    keys(catalog).forEach(function (type) {
      catalog[type].sort(function (a, b) {
        return a.levelReq - b.levelReq || rarityRank(a.rarity) - rarityRank(b.rarity);
      });
    });
    return catalog;
  };
  // 價格曲線:某等級帶裝備的平均買入價 (商店定價參考)
  RPG.priceCurve = function (maxLevel) {
    var cap = clampInt(isNum(maxLevel) ? maxLevel : 50, 5, 100);
    var curve = [];
    for (var lvl = 5; lvl <= cap; lvl += 5) {
      var gear = RPG.filterItems(null, {
        minLevel: lvl - 4, maxLevel: lvl
      }).filter(function (t) { return !!t.slot; });
      var avg = gear.length
        ? Math.round(sum(gear, function (t) { return t.price; }) / gear.length)
        : 0;
      curve.push({ level: lvl, gearCount: gear.length, avgPrice: avg });
    }
    return curve;
  };

  // ============================================================
  // 重量與負重
  // ============================================================
  RPG.itemWeight = function (instance) {
    var template = templateOf(instance);
    if (!template) return 0;
    var weight;
    if (template.type === 'weapon') {
      weight = { sword: 3.2, axe: 4.5, mace: 3.8, dagger: 0.9, bow: 1.6, staff: 2.4, wand: 0.6, spear: 3.6 }[template.weaponType] || 2;
    } else if (template.type === 'armor') {
      var slotWeight = { head: 1.2, chest: 4.2, legs: 2.8, feet: 1.1, hands: 0.8, offhand: 3.4 }[template.slot] || 1.5;
      var armorFactor = { cloth: 0.35, leather: 0.7, mail: 1.25, plate: 1.8 }[template.armorType] || 1;
      weight = slotWeight * armorFactor;
    } else if (template.type === 'jewelry') weight = 0.15;
    else if (template.type === 'consumable') weight = 0.4;
    else if (template.type === 'material') weight = 0.8;
    else if (template.type === 'gem') weight = 0.1;
    else weight = 0.5;
    weight *= 1 + rarityRank(instance.rarity) * 0.04;
    return round1(weight * clampInt(instance.qty || 1, 1, 999));
  };
  RPG.totalWeight = function (char) {
    if (!isObj(char)) return 0;
    var inv = sum(inventoryOf(char), function (item) { return RPG.itemWeight(item); });
    var eq = sum(equippedList(char), function (e) { return RPG.itemWeight(e.item); });
    return round1(inv + eq);
  };
  RPG.carryCapacity = function (char) {
    if (!isObj(char)) return 50;
    var str = 10;
    if (isObj(char.stats) && isNum(char.stats.str)) str = char.stats.str;
    str += RPG.equipmentStats(char).str || 0;
    return Math.round(40 + str * 2.2 + (char.level || 1) * 1.5);
  };
  RPG.encumbrance = function (char) {
    var weight = RPG.totalWeight(char);
    var capacity = RPG.carryCapacity(char);
    var ratio = capacity > 0 ? weight / capacity : 0;
    return {
      weight: weight, capacity: capacity, ratio: round2(ratio),
      level: ratio > 1 ? 'overloaded' : (ratio > 0.85 ? 'heavy' : (ratio > 0.6 ? 'medium' : 'light')),
      moveSpeedPenalty: ratio > 1 ? 40 : (ratio > 0.85 ? 20 : (ratio > 0.6 ? 8 : 0)),
      label: ratio > 1 ? '超載' : (ratio > 0.85 ? '沉重' : (ratio > 0.6 ? '適中' : '輕便'))
    };
  };

  // ============================================================
  // 詞綴品質鑑定:這件裝備的詞綴滾得好不好 (0-100 分)
  // ============================================================
  RPG.affixQuality = function (instance) {
    var template = templateOf(instance);
    if (!template || !arr(instance.affixes).length) {
      return { score: 0, grade: '無詞綴', details: [] };
    }
    var details = [];
    var totalPct = 0;
    instance.affixes.forEach(function (a) {
      var def = AFFIX_BY_ID[a.id];
      if (!def) return;
      var scale = 1 + (clampInt(instance.level || 1, 1, 100) - 1) *
        (def.levelScaling || 0) * 0.07;
      scale *= 0.75 + rarityRank(instance.rarity) * 0.1;
      var lo = def.min * scale, hi = def.max * scale;
      var pct = hi > lo ? clamp((a.value - lo) / (hi - lo), 0, 1) : 0.5;
      totalPct += pct;
      details.push({
        affixId: a.id, stat: a.stat, value: a.value,
        minPossible: round1(lo), maxPossible: round1(hi),
        percentile: Math.round(pct * 100)
      });
    });
    var score = details.length ? Math.round(totalPct / details.length * 100) : 0;
    var grade = score >= 90 ? '極品' : score >= 75 ? '優秀' : score >= 55 ? '良好'
      : score >= 35 ? '普通' : '低劣';
    return { score: score, grade: grade, details: details };
  };
  RPG.appraiseItem = function (instance) {
    var template = templateOf(instance);
    if (!template) return null;
    var quality = RPG.affixQuality(instance);
    var power = RPG.itemPower(instance);
    var price = RPG.itemPrice(instance);
    var valueRatio = price > 0 ? round2(power / price * 100) : 0;
    return {
      name: RPG.itemName(instance),
      rarity: instance.rarity,
      power: power,
      price: price,
      sellPrice: RPG.sellPrice(instance),
      affixQuality: quality,
      powerPerGold: valueRatio,
      verdict: quality.score >= 80 && template.slot
        ? '詞綴極佳,值得保留或強化'
        : (rarityRank(instance.rarity) <= 1 && template.slot
          ? '低階裝備,建議出售或分解'
          : '中規中矩的裝備')
    };
  };

  // ============================================================
  // 套裝收集顧問與掉落來源查詢
  // ============================================================
  RPG.setCollection = function (char) {
    var owned = {};
    if (isObj(char)) {
      inventoryOf(char).concat(RPG.equippedItems(char)).forEach(function (item) {
        if (item) owned[item.templateId] = 1;
      });
    }
    return keys(SETS).map(function (setId) {
      var set = SETS[setId];
      var have = set.pieces.filter(function (pid) { return owned[pid]; });
      var missing = set.pieces.filter(function (pid) { return !owned[pid]; });
      return {
        setId: setId, name: set.name,
        haveCount: have.length, totalPieces: set.pieces.length,
        have: have, missing: missing,
        missingNames: missing.map(function (pid) { return ITEMS[pid].name; }),
        complete: missing.length === 0
      };
    }).sort(function (a, b) { return b.haveCount - a.haveCount; });
  };
  // 某模板最適合從哪種來源/等級刷:比較各來源掉落表權重占比
  RPG.farmGuide = function (templateId) {
    var template = ITEMS[templateId];
    if (!template) return null;
    var sources = ['enemy', 'chest', 'boss', 'shop', 'quest'];
    var guide = sources.map(function (source) {
      var best = null;
      [1, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50].forEach(function (lvl) {
        var table = RPG.lootTableFor(lvl, source, { rarity: template.rarity });
        var totalWeight = sum(table, function (e) { return e.weight; });
        var entry = null;
        table.forEach(function (e) { if (e.templateId === templateId) entry = e; });
        if (entry && totalWeight > 0) {
          var chance = entry.weight / totalWeight * 100;
          if (!best || chance > best.chancePct) {
            best = { source: source, level: lvl, chancePct: round2(chance) };
          }
        }
      });
      return best || { source: source, level: null, chancePct: 0 };
    }).sort(function (a, b) { return b.chancePct - a.chancePct; });
    return {
      templateId: templateId, name: template.name,
      bestSource: guide[0], allSources: guide,
      note: '機率為該來源單次掉落的估計占比 (示意)'
    };
  };
  // 保底計數器:連續未出高稀有度時逐步提高幸運
  RPG.createPityTracker = function (opts) {
    opts = isObj(opts) ? opts : {};
    var targetRank = rarityRank(normalizeRarity(opts.targetRarity, 'epic'));
    var softPityAt = clampInt(opts.softPityAt || 40, 1, 10000);
    var hardPityAt = clampInt(opts.hardPityAt || 90, softPityAt, 100000);
    var misses = clampInt(opts.misses || 0, 0, 100000);
    return {
      record: function (rarity) {
        if (rarityRank(rarity) >= targetRank) misses = 0;
        else misses++;
        return misses;
      },
      luckBonus: function () {
        if (misses < softPityAt) return 0;
        return Math.min(220, (misses - softPityAt + 1) * 6);
      },
      isHardPity: function () { return misses >= hardPityAt; },
      misses: function () { return misses; },
      reset: function () { misses = 0; },
      serialize: function () {
        return { targetRarity: rarityOrder()[targetRank], softPityAt: softPityAt, hardPityAt: hardPityAt, misses: misses };
      }
    };
  };
  RPG.generateLootWithPity = function (opts, tracker) {
    opts = isObj(opts) ? opts : {};
    var lootOpts = deepClone(opts);
    if (tracker && typeof tracker.luckBonus === 'function') {
      lootOpts.luck = (isNum(lootOpts.luck) ? lootOpts.luck : 0) + tracker.luckBonus();
      if (tracker.isHardPity && tracker.isHardPity() && !lootOpts.rarity) {
        lootOpts.rarity = 'epic';
      }
    }
    var item = RPG.generateLoot(lootOpts);
    if (tracker && item && typeof tracker.record === 'function') tracker.record(item.rarity);
    return item;
  };

  // ============================================================
  // 商人議價與交易估值
  // ============================================================
  RPG.vendorPrice = function (instance, char, mode) {
    var base = mode === 'sell' ? RPG.sellPrice(instance) : RPG.itemPrice(instance);
    if (!isObj(char)) return base;
    var luk = 0;
    if (isObj(char.stats) && isNum(char.stats.luk)) luk = char.stats.luk;
    luk += RPG.equipmentStats(char).luk || 0;
    var reputation = clamp(isNum(char.reputation) ? char.reputation : 0, -100, 100);
    var discount = clamp(luk * 0.06 + reputation * 0.08, -12, 22);
    if (mode === 'sell') {
      return Math.max(0, Math.round(base * (1 + discount / 100)));
    }
    return Math.max(1, Math.round(base * (1 - discount / 100)));
  };
  RPG.tradeValue = function (instances) {
    var list = arr(instances).filter(Boolean);
    return {
      count: list.length,
      buyValue: sum(list, function (i) { return RPG.itemPrice(i); }),
      sellValue: sum(list, function (i) { return RPG.sellPrice(i); }),
      totalPower: sum(list, function (i) { return RPG.itemPower(i); }),
      totalWeight: round1(sum(list, function (i) { return RPG.itemWeight(i); })),
      byRarity: list.reduce(function (acc, i) {
        acc[i.rarity] = (acc[i.rarity] || 0) + 1;
        return acc;
      }, {})
    };
  };
  // 背包中戰力排行 (裝備類)
  RPG.rankInventoryGear = function (char, limit) {
    if (!isObj(char)) return [];
    var gear = inventoryOf(char).filter(function (item) {
      var t = templateOf(item);
      return t && t.slot;
    });
    gear.sort(function (a, b) { return RPG.itemPower(b) - RPG.itemPower(a); });
    var n = clampInt(isNum(limit) ? limit : 10, 1, 200);
    return gear.slice(0, n).map(function (item) {
      return {
        uid: item.uid, name: RPG.itemName(item), rarity: item.rarity,
        power: RPG.itemPower(item), price: RPG.itemPrice(item),
        canEquip: RPG.canEquip(char, item).ok
      };
    });
  };
  // 耐久預警清單:身上即將損壞的裝備
  RPG.durabilityWarnings = function (char, threshold) {
    var limit = isNum(threshold) ? threshold : 0.25;
    return equippedList(char)
      .filter(function (e) { return RPG.durabilityRatio(e.item) <= limit; })
      .map(function (e) {
        return {
          slot: e.slot, uid: e.item.uid, name: RPG.itemName(e.item),
          durability: e.item.durability, maxDurability: e.item.maxDurability,
          ratio: round2(RPG.durabilityRatio(e.item)),
          broken: RPG.isBroken(e.item),
          repairCost: RPG.repairCost(e.item)
        };
      })
      .sort(function (a, b) { return a.ratio - b.ratio; });
  };

  // ============================================================
  // 升級路線顧問:同部位/同武器類型的下一階裝備
  // ============================================================
  RPG.upgradePath = function (instance) {
    var template = templateOf(instance);
    if (!template || !template.slot) return [];
    return RPG.allItemTemplates()
      .filter(function (t) {
        if (!t.slot || t.id === template.id) return false;
        if (template.weaponType) return t.weaponType === template.weaponType;
        if (template.slot === 'offhand') return t.slot === 'offhand';
        return t.slot === template.slot && t.armorType === template.armorType;
      })
      .sort(function (a, b) { return a.levelReq - b.levelReq; })
      .map(function (t) {
        var probe = RPG.makeItem(t.id, { rarity: t.rarity });
        return {
          templateId: t.id, name: t.name, levelReq: t.levelReq,
          rarity: t.rarity, power: RPG.itemPower(probe),
          powerDelta: RPG.itemPower(probe) - RPG.itemPower(instance),
          price: t.price,
          isUpgrade: t.levelReq > template.levelReq
        };
      });
  };
  RPG.nextUpgrade = function (char, instance) {
    var path = RPG.upgradePath(instance);
    for (var i = 0; i < path.length; i++) {
      if (path[i].isUpgrade && path[i].powerDelta > 0) {
        var entry = path[i];
        entry.levelsAway = isObj(char)
          ? Math.max(0, entry.levelReq - (char.level || 1))
          : entry.levelReq;
        entry.farm = RPG.farmGuide(entry.templateId).bestSource;
        return entry;
      }
    }
    return null;
  };
  // 背包實例篩選 (UI 分頁用)
  RPG.filterInventory = function (char, criteria) {
    criteria = isObj(criteria) ? criteria : {};
    if (!isObj(char)) return [];
    return inventoryOf(char).filter(function (item) {
      var t = templateOf(item);
      if (!t) return false;
      if (criteria.type && t.type !== criteria.type) return false;
      if (Array.isArray(criteria.types) && criteria.types.indexOf(t.type) < 0) return false;
      if (criteria.slot && t.slot !== criteria.slot) return false;
      if (criteria.rarity && item.rarity !== criteria.rarity) return false;
      if (criteria.minRarity && !rarityAtLeast(item.rarity, criteria.minRarity)) return false;
      if (criteria.equippable && !t.slot) return false;
      if (criteria.usable && t.type !== 'consumable') return false;
      if (criteria.sellable && (item.bound || t.type === 'quest')) return false;
      if (criteria.setOnly && !t.setId) return false;
      if (criteria.brokenOnly && !RPG.isBroken(item)) return false;
      if (criteria.classId && t.slot && !RPG.canEquip(
          { classId: criteria.classId, level: criteria.level || 100 }, item).ok) return false;
      return true;
    });
  };
  // 各等級帶掉落概覽:給 UI 圖鑑/平衡面板
  RPG.lootOverview = function () {
    var sources = ['enemy', 'chest', 'boss', 'shop', 'quest'];
    return [1, 10, 20, 30, 40, 50].map(function (lvl) {
      var row = { level: lvl, sources: {} };
      sources.forEach(function (source) {
        var table = RPG.lootTableFor(lvl, source, {});
        row.sources[source] = {
          entries: table.length,
          topDrop: table.length ? ITEMS[table[0].templateId].name : null,
          rarityOdds: RPG.rarityOdds(source, 0)
        };
      });
      return row;
    });
  };
  // 隨機一件指定條件的裝備 (任務獎勵/商店特賣用)
  RPG.randomGear = function (opts) {
    opts = isObj(opts) ? opts : {};
    var rng = resolveRng(opts.rng);
    var level = clampInt(isNum(opts.level) ? opts.level : 1, 1, 100);
    var rarity = opts.rarity ? normalizeRarity(opts.rarity)
      : RPG.rollRarity(rng, opts.luck || 0, opts.source || 'quest');
    var candidates = RPG.allItemTemplates().filter(function (t) {
      if (!t.slot) return false;
      if (t.levelReq > level + 3) return false;
      if (opts.slot && t.slot !== opts.slot) return false;
      if (opts.weaponType && t.weaponType !== opts.weaponType) return false;
      if (opts.armorType && t.armorType !== opts.armorType) return false;
      if (opts.classId && !classAllowed(t.classReq, opts.classId)) return false;
      return true;
    });
    if (!candidates.length) return null;
    var picked = weightedPick(candidates.map(function (t) {
      var diff = Math.abs(t.levelReq - level);
      return { value: t, weight: Math.max(0.2, 12 - diff) };
    }), rng);
    return RPG.makeItem(picked.id, { rng: rng, rarity: rarity, level: Math.max(picked.levelReq, level) });
  };

  // ============================================================
  // 裝備評級與背包稽核
  // ============================================================
  RPG.gearTierLabel = function (instance) {
    var template = templateOf(instance);
    if (!template || !template.slot) return '非裝備';
    var power = RPG.itemPower(instance);
    var expected = 30 + (instance.level || template.levelReq) * 9;
    var ratio = power / expected;
    if (ratio >= 2.4) return '傳說級戰力';
    if (ratio >= 1.7) return '史詩級戰力';
    if (ratio >= 1.25) return '優秀';
    if (ratio >= 0.9) return '合格';
    if (ratio >= 0.6) return '偏弱';
    return '淘汰品';
  };
  // 稽核背包:找出可清理的低階裝備、損壞裝備、佔格的堆疊
  RPG.auditInventory = function (char) {
    if (!ensureChar(char)) return null;
    var junk = [], broken = [], valuables = [], questItems = [];
    char.inventory.forEach(function (item) {
      var t = templateOf(item);
      if (!t) return;
      if (t.type === 'quest') { questItems.push(RPG.itemName(item)); return; }
      if (t.slot && RPG.isBroken(item)) broken.push(RPG.itemName(item));
      if (t.slot && !item.bound && !t.setId && rarityRank(item.rarity) <= 1 &&
          !(item.enhance > 0) && (char.level || 1) - t.levelReq >= 10) {
        junk.push({ uid: item.uid, name: RPG.itemName(item), sellPrice: RPG.sellPrice(item) });
      }
      if (rarityRank(item.rarity) >= 3 || RPG.itemPrice(item) >= 5000) {
        valuables.push({ uid: item.uid, name: RPG.itemName(item), price: RPG.itemPrice(item) });
      }
    });
    var summary = RPG.inventorySummary(char);
    return {
      slotsUsed: summary.slotsUsed,
      freeSlots: summary.freeSlots,
      junk: junk,
      junkSellValue: sum(junk, function (j) { return j.sellPrice; }),
      broken: broken,
      valuables: valuables,
      questItems: questItems,
      repairAllCost: RPG.repairAllCost(char),
      encumbrance: RPG.encumbrance(char),
      advice: summary.freeSlots <= 5
        ? '背包快滿了,建議出售或分解低階裝備'
        : (broken.length ? '有裝備已損壞,記得修理' : '背包狀態良好')
    };
  };
  // 幸運值對稀有度機率的影響曲線 (UI 顯示/平衡用)
  RPG.luckCurve = function (source) {
    return [0, 25, 50, 100, 150, 200].map(function (luck) {
      return { luck: luck, odds: RPG.rarityOdds(source || 'enemy', luck) };
    });
  };
  // 依角色等級建議的藥水劑量:回傳背包中最適合的一瓶
  RPG.recommendedPotion = function (char, kind, missingAmount) {
    if (!isObj(char)) return null;
    var candidates = inventoryOf(char).filter(function (item) {
      var t = templateOf(item);
      return t && t.type === 'consumable' && t.useEffect &&
        t.useEffect.kind === kind && (char.level || 1) >= t.levelReq;
    });
    if (!candidates.length) return null;
    candidates.sort(function (a, b) {
      return (templateOf(a).useEffect.amount || 0) - (templateOf(b).useEffect.amount || 0);
    });
    if (!isNum(missingAmount)) return candidates[0];
    for (var i = 0; i < candidates.length; i++) {
      if ((templateOf(candidates[i]).useEffect.amount || 0) >= missingAmount) {
        return candidates[i];
      }
    }
    return candidates[candidates.length - 1];
  };

  // 模組自我檢查:資料完整性 (整合測試可呼叫)
  RPG.itemsSelfCheck = function () {
    var problems = [];
    var templates = RPG.allItemTemplates();
    if (templates.length < 150) problems.push('物品數量不足 150:' + templates.length);
    if (AFFIXES.length < 40) problems.push('詞綴數量不足 40:' + AFFIXES.length);
    if (keys(SETS).length < 6) problems.push('套裝數量不足 6:' + keys(SETS).length);
    templates.forEach(function (t) {
      if (!t.name) problems.push(t.id + ' 缺少名稱');
      if (t.slot && t.type !== 'weapon' && t.type !== 'armor' && t.type !== 'jewelry') {
        problems.push(t.id + ' 有部位但類型不是裝備');
      }
      if (t.type === 'weapon' && !t.damage) problems.push(t.id + ' 武器缺少傷害');
      if (t.type === 'consumable' && !t.useEffect) problems.push(t.id + ' 消耗品缺少效果');
      if (t.setId && !SETS[t.setId]) problems.push(t.id + ' 引用不存在的套裝');
    });
    keys(SETS).forEach(function (setId) {
      SETS[setId].pieces.forEach(function (pid) {
        if (!ITEMS[pid]) problems.push('套裝 ' + setId + ' 缺件:' + pid);
      });
    });
    RECIPES.forEach(function (recipe) {
      if (!ITEMS[recipe.result.itemId]) problems.push('配方產出不存在:' + recipe.id);
      recipe.materials.forEach(function (m) {
        if (!ITEMS[m.itemId]) problems.push('配方材料不存在:' + recipe.id + '/' + m.itemId);
      });
    });
    return {
      ok: problems.length === 0,
      problems: problems,
      itemCount: templates.length,
      affixCount: AFFIXES.length,
      setCount: keys(SETS).length,
      recipeCount: RECIPES.length
    };
  };
})();
