var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var RPG = KOS.rpg = KOS.rpg || {};

  /* ================================================================
     WhiskyBoss Everything — RPG 任務／對話／NPC／聲望系統
     純邏輯核心：可在 Node vm 以 stub KOS 載入，不碰 DOM。
     兄弟模組（gainXp / addItem / makeItem / countItem）在呼叫時
     才以 guard 方式查詢，缺席時退回角色物件的素樸欄位操作。
     故事舞台：噶瑪蘭大陸——大麥平原、橡木森林與霧港之間的
     奇幻世界；橡木之心失竊，暗影蒸餾者在暗影谷蠢蠢欲動。
     含酒精飲品之敘述一律附註：未滿十八歲禁止飲酒。
     ================================================================ */

  /* ---------------- 基礎工具 ---------------- */

  function isObj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  function isArr(v) {
    return Array.isArray(v);
  }

  function isStr(v) {
    return typeof v === 'string';
  }

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function clamp(v, lo, hi) {
    if (!isNum(v)) return lo;
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  function clampInt(v, lo, hi) {
    return Math.round(clamp(v, lo, hi));
  }

  function toInt(v, fallback) {
    var n = Number(v);
    if (!isFinite(n)) return fallback || 0;
    return Math.floor(n);
  }

  function toNum(v, fallback) {
    var n = Number(v);
    if (!isFinite(n)) return fallback || 0;
    return n;
  }

  function str(v, fallback) {
    if (isStr(v) && v.length > 0) return v;
    return fallback || '';
  }

  function clone(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) {
      var arr = [];
      for (var i = 0; i < v.length; i++) arr.push(clone(v[i]));
      return arr;
    }
    var out = {};
    var keys = Object.keys(v);
    for (var j = 0; j < keys.length; j++) {
      out[keys[j]] = clone(v[keys[j]]);
    }
    return out;
  }

  function keysOf(map) {
    if (!isObj(map)) return [];
    return Object.keys(map);
  }

  function valuesOf(map) {
    var ks = keysOf(map);
    var out = [];
    for (var i = 0; i < ks.length; i++) out.push(map[ks[i]]);
    return out;
  }

  function has(map, key) {
    return isObj(map) && Object.prototype.hasOwnProperty.call(map, key);
  }

  function uniq(list) {
    var seen = {};
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var k = String(list[i]);
      if (!seen[k]) {
        seen[k] = true;
        out.push(list[i]);
      }
    }
    return out;
  }

  function contains(list, item) {
    if (!isArr(list)) return false;
    for (var i = 0; i < list.length; i++) {
      if (list[i] === item) return true;
    }
    return false;
  }

  function removeFrom(list, item) {
    if (!isArr(list)) return false;
    var idx = list.indexOf(item);
    if (idx < 0) return false;
    list.splice(idx, 1);
    return true;
  }

  function pad2(n) {
    n = toInt(n, 0);
    return (n < 10 ? '0' : '') + n;
  }

  function formatInt(n) {
    n = Math.round(toNum(n, 0));
    var sign = n < 0 ? '-' : '';
    var s = String(Math.abs(n));
    var out = '';
    while (s.length > 3) {
      out = ',' + s.slice(s.length - 3) + out;
      s = s.slice(0, s.length - 3);
    }
    return sign + s + out;
  }

  function formatPercent(ratio) {
    var p = clamp(toNum(ratio, 0), 0, 1) * 100;
    return String(Math.round(p)) + '%';
  }

  function nowMs() {
    return Date.now();
  }

  /* FNV-1a 雜湊：把任意種子字串壓成 32 位元整數，供每日任務使用。 */
  function hashString(s) {
    var h = 0x811c9dc5;
    s = String(s);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  /* mulberry32：小而快的確定性 PRNG，相同種子必得相同序列。 */
  function makeRng(seed) {
    var state = (typeof seed === 'number' ? seed >>> 0 : hashString(seed));
    if (state === 0) state = 0x9e3779b9;
    function next() {
      state = (state + 0x6d2b79f5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    return {
      next: next,
      int: function (lo, hi) {
        if (hi < lo) { var tmp = lo; lo = hi; hi = tmp; }
        return lo + Math.floor(next() * (hi - lo + 1));
      },
      pick: function (list) {
        if (!list || list.length === 0) return null;
        return list[Math.floor(next() * list.length)];
      },
      chance: function (p) {
        return next() < p;
      },
      shuffle: function (list) {
        var copy = list.slice();
        for (var i = copy.length - 1; i > 0; i--) {
          var j = Math.floor(next() * (i + 1));
          var t = copy[i];
          copy[i] = copy[j];
          copy[j] = t;
        }
        return copy;
      }
    };
  }

  function interpolate(template, vars) {
    if (!isStr(template)) return '';
    if (!isObj(vars)) return template;
    return template.replace(/\{([A-Za-z0-9_]+)\}/g, function (m, key) {
      if (has(vars, key) && vars[key] !== null && vars[key] !== undefined) {
        return String(vars[key]);
      }
      return m;
    });
  }

  function compareStr(a, b) {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  }

  /* ---------------- 常數 ---------------- */

  var ALCOHOL_WARNING = '未滿十八歲禁止飲酒';
  RPG.ALCOHOL_WARNING = ALCOHOL_WARNING;

  var QUEST_TYPES = ['main', 'side', 'daily', 'hidden'];
  var OBJECTIVE_TYPES = ['kill', 'collect', 'talk', 'reach', 'deliver', 'use', 'craft', 'escort'];
  var NPC_ROLES = ['merchant', 'quest', 'trainer', 'innkeeper', 'blacksmith',
    'alchemist', 'guard', 'villager', 'elder', 'bard'];
  var DAILY_LIMIT = 5;
  var DAILY_OFFER_COUNT = 5;
  var MAX_ACTIVE_QUESTS = 25;

  RPG.QUEST_TYPES = QUEST_TYPES.slice();
  RPG.OBJECTIVE_TYPES = OBJECTIVE_TYPES.slice();
  RPG.NPC_ROLES = NPC_ROLES.slice();
  RPG.DAILY_LIMIT = DAILY_LIMIT;
  RPG.MAX_ACTIVE_QUESTS = MAX_ACTIVE_QUESTS;

  var QUEST_TYPE_LABELS = {
    main: '主線任務',
    side: '支線任務',
    daily: '每日任務',
    hidden: '隱藏任務'
  };

  var OBJECTIVE_TYPE_LABELS = {
    kill: '擊敗',
    collect: '收集',
    talk: '交談',
    reach: '前往',
    deliver: '交付',
    use: '使用',
    craft: '製作',
    escort: '護送'
  };

  var NPC_ROLE_LABELS = {
    merchant: '商人',
    quest: '委託人',
    trainer: '訓練師',
    innkeeper: '旅店老闆',
    blacksmith: '鐵匠',
    alchemist: '煉金術士',
    guard: '衛兵',
    villager: '村民',
    elder: '長老',
    bard: '吟遊詩人'
  };

  RPG.questTypeLabel = function (type) {
    return QUEST_TYPE_LABELS[type] || String(type || '');
  };

  RPG.objectiveTypeLabel = function (type) {
    return OBJECTIVE_TYPE_LABELS[type] || String(type || '');
  };

  RPG.npcRoleLabel = function (role) {
    return NPC_ROLE_LABELS[role] || String(role || '');
  };

  /* ---------------- 區域 ---------------- */

  var ZONES = {};
  function defineZone(id, name, icon, levelRange, desc) {
    ZONES[id] = {
      id: id,
      name: name,
      icon: icon,
      levelMin: levelRange[0],
      levelMax: levelRange[1],
      desc: desc
    };
  }

  defineZone('kavalan_town', '噶瑪蘭鎮', '🏘️', [1, 10], '大陸中央的城鎮，長老議會與市集所在，冒險者由此出發。');
  defineZone('barley_fields', '大麥平原', '🌾', [1, 8], '金黃麥浪無邊無際，史萊姆與野狼在田埂間出沒。');
  defineZone('oak_forest', '橡木森林', '🌳', [5, 15], '千年橡木的故鄉，橡木之心原先安放於林心祭壇。');
  defineZone('mist_marsh', '霧沼', '🌫️', [10, 18], '終年濃霧的沼澤，煉金材料豐富，也藏著沉沒的貨車。');
  defineZone('copper_mine', '銅礦坑', '⛏️', [12, 20], '矮人與人類合營的礦坑，深處有哥布林與落石。');
  defineZone('harbor', '霧港', '⚓', [8, 16], '靠海的貿易港，船隻往來，消息與貨物一樣流通。');
  defineZone('snow_peak', '雪峰', '🏔️', [18, 26], '白雪覆頂的高山，冰元素與雪狼守護著古老瞭望塔。');
  defineZone('ember_cave', '熾焰洞窟', '🌋', [22, 30], '地底熔岩河奔流，火蜥蜴與熔岩巨人在此棲息。');
  defineZone('sunken_ruins', '沉沒遺跡', '🏛️', [26, 34], '半沉入湖底的古代神殿，骷髏守衛仍在巡邏。');
  defineZone('sky_isles', '天空群島', '☁️', [32, 40], '漂浮於雲海之上的島嶼，唯有風之橋相連。');
  defineZone('shadow_valley', '暗影谷', '🌑', [36, 45], '陽光照不進的峽谷，暗影蒸餾者的巢穴所在。');
  defineZone('dragon_roost', '龍棲高地', '🐉', [42, 50], '巨龍盤旋的高原，傳說橡木之心的碎片曾墜落於此。');

  if (!RPG.ZONES) {
    RPG.ZONES = ZONES;
  } else {
    Object.keys(ZONES).forEach(function (zid) {
      if (!RPG.ZONES[zid]) RPG.ZONES[zid] = ZONES[zid];
    });
  }

  RPG.zoneInfo = function (zoneId) {
    return ZONES[zoneId] || null;
  };

  RPG.zoneName = function (zoneId) {
    var z = ZONES[zoneId];
    return z ? z.name : String(zoneId || '未知區域');
  };

  RPG.zoneIds = function () {
    return keysOf(ZONES);
  };

  RPG.zonesForLevel = function (level) {
    level = toInt(level, 1);
    var out = [];
    var ids = keysOf(ZONES);
    for (var i = 0; i < ids.length; i++) {
      var z = ZONES[ids[i]];
      if (level >= z.levelMin - 3 && level <= z.levelMax + 3) out.push(z);
    }
    return out;
  };

  /* ---------------- 陣營與聲望 ---------------- */

  var FACTIONS = {};
  function defineFaction(id, name, icon, desc, homeZone) {
    FACTIONS[id] = { id: id, name: name, icon: icon, desc: desc, homeZone: homeZone };
  }

  defineFaction('kavalan_council', '噶瑪蘭議會', '🏛️', '統治噶瑪蘭鎮的長老議會，重視秩序與大陸的安寧。', 'kavalan_town');
  defineFaction('barley_guild', '大麥公會', '🌾', '農夫與釀造師的行會，守護平原的收成與水源。', 'barley_fields');
  defineFaction('oak_wardens', '橡木守望者', '🌳', '守護橡木森林的巡林者與德魯伊，敬畏古老的橡木之心。', 'oak_forest');
  defineFaction('copper_union', '銅礦工會', '⛏️', '礦工與鐵匠的聯合工會，豪爽而重義氣。', 'copper_mine');
  defineFaction('mist_harbor', '霧港商會', '⚓', '霧港的商船聯盟，消息靈通，價格公道。', 'harbor');
  defineFaction('sky_riders', '天空騎士團', '☁️', '騎乘獅鷲巡守天空群島的騎士，行蹤飄忽。', 'sky_isles');
  defineFaction('shadow_cult', '暗影教團', '🌑', '崇拜暗影蒸餾者的祕密教團，與大陸為敵。', 'shadow_valley');

  RPG.FACTIONS = FACTIONS;

  /* 聲望階級：由低至高，min 為進入該階級的最低聲望值。 */
  var REPUTATION_TIERS = [
    { id: 'hated', name: '仇恨', min: -1000, discount: -0.50, color: '#b71c1c' },
    { id: 'hostile', name: '敵對', min: -750, discount: -0.25, color: '#e53935' },
    { id: 'unfriendly', name: '冷淡', min: -350, discount: -0.10, color: '#fb8c00' },
    { id: 'neutral', name: '中立', min: -100, discount: 0, color: '#9e9e9e' },
    { id: 'friendly', name: '友善', min: 100, discount: 0.05, color: '#66bb6a' },
    { id: 'honored', name: '尊敬', min: 350, discount: 0.10, color: '#26a69a' },
    { id: 'revered', name: '崇敬', min: 750, discount: 0.15, color: '#5c6bc0' },
    { id: 'exalted', name: '崇拜', min: 1000, discount: 0.20, color: '#ab47bc' }
  ];
  var REPUTATION_MIN = -1000;
  var REPUTATION_MAX = 1500;

  RPG.REPUTATION_TIERS = clone(REPUTATION_TIERS);

  function tierForValue(value) {
    value = clamp(toNum(value, 0), REPUTATION_MIN, REPUTATION_MAX);
    var current = REPUTATION_TIERS[0];
    for (var i = 0; i < REPUTATION_TIERS.length; i++) {
      if (value >= REPUTATION_TIERS[i].min) current = REPUTATION_TIERS[i];
    }
    return current;
  }

  RPG.reputationTier = function (value) {
    return tierForValue(value).name;
  };

  RPG.reputationTierInfo = function (value) {
    var tier = tierForValue(value);
    var idx = REPUTATION_TIERS.indexOf(tier);
    var next = idx + 1 < REPUTATION_TIERS.length ? REPUTATION_TIERS[idx + 1] : null;
    var v = clamp(toNum(value, 0), REPUTATION_MIN, REPUTATION_MAX);
    return {
      id: tier.id,
      name: tier.name,
      value: v,
      discount: tier.discount,
      color: tier.color,
      nextTier: next ? next.name : null,
      toNext: next ? Math.max(0, next.min - v) : 0,
      progress: next ? clamp((v - tier.min) / (next.min - tier.min), 0, 1) : 1
    };
  };

  RPG.createReputation = function (initial) {
    var rep = {};
    var ids = keysOf(FACTIONS);
    for (var i = 0; i < ids.length; i++) rep[ids[i]] = 0;
    if (isObj(initial)) {
      var src = isObj(initial.values) ? initial.values : initial;
      var ks = keysOf(src);
      for (var j = 0; j < ks.length; j++) {
        if (has(FACTIONS, ks[j])) {
          rep[ks[j]] = clamp(toNum(src[ks[j]], 0), REPUTATION_MIN, REPUTATION_MAX);
        }
      }
    }
    return rep;
  };

  function repValues(rep) {
    if (!isObj(rep)) return null;
    if (isObj(rep.values)) return rep.values;
    return rep;
  }

  RPG.getReputation = function (rep, factionId) {
    var values = repValues(rep);
    if (!values) return 0;
    return clamp(toNum(values[factionId], 0), REPUTATION_MIN, REPUTATION_MAX);
  };

  RPG.addReputation = function (rep, factionId, amount) {
    if (!isObj(rep)) {
      return { ok: false, tier: '中立', changed: false, tierChanged: false, value: 0, delta: 0 };
    }
    if (!has(FACTIONS, factionId)) {
      return { ok: false, tier: '中立', changed: false, tierChanged: false, value: 0, delta: 0,
        reason: '未知陣營：' + factionId };
    }
    var values = repValues(rep);
    if (typeof values[factionId] !== 'number') values[factionId] = 0;
    var before = clamp(values[factionId], REPUTATION_MIN, REPUTATION_MAX);
    var beforeTier = tierForValue(before);
    var after = clamp(before + toNum(amount, 0), REPUTATION_MIN, REPUTATION_MAX);
    values[factionId] = after;
    var afterTier = tierForValue(after);
    var tierChanged = beforeTier.id !== afterTier.id;
    return {
      ok: true,
      factionId: factionId,
      factionName: FACTIONS[factionId].name,
      value: after,
      previousValue: before,
      delta: after - before,
      tier: afterTier.name,
      previousTier: beforeTier.name,
      changed: tierChanged,
      tierChanged: tierChanged
    };
  };

  RPG.factionDiscount = function (rep, factionId) {
    if (!has(FACTIONS, factionId)) return 0;
    var value = RPG.getReputation(rep, factionId);
    return tierForValue(value).discount;
  };

  /* 依聲望折扣換算價格：discount 為正時便宜，為負時加價。 */
  RPG.factionPrice = function (rep, factionId, basePrice) {
    var price = Math.max(0, toNum(basePrice, 0));
    var discount = RPG.factionDiscount(rep, factionId);
    var finalPrice = Math.round(price * (1 - discount));
    if (price > 0 && finalPrice < 1) finalPrice = 1;
    return finalPrice;
  };

  RPG.reputationSummary = function (rep) {
    var out = [];
    var ids = keysOf(FACTIONS);
    for (var i = 0; i < ids.length; i++) {
      var f = FACTIONS[ids[i]];
      var value = RPG.getReputation(rep, ids[i]);
      var info = RPG.reputationTierInfo(value);
      out.push({
        factionId: f.id,
        name: f.name,
        icon: f.icon,
        desc: f.desc,
        homeZone: f.homeZone,
        value: value,
        tier: info.name,
        discount: info.discount,
        toNext: info.toNext,
        nextTier: info.nextTier,
        progress: info.progress
      });
    }
    out.sort(function (a, b) { return b.value - a.value; });
    return out;
  };

  RPG.bestFaction = function (rep) {
    var summary = RPG.reputationSummary(rep);
    return summary.length ? summary[0] : null;
  };

  RPG.worstFaction = function (rep) {
    var summary = RPG.reputationSummary(rep);
    return summary.length ? summary[summary.length - 1] : null;
  };

  RPG.factionByZone = function (zoneId) {
    var ids = keysOf(FACTIONS);
    for (var i = 0; i < ids.length; i++) {
      if (FACTIONS[ids[i]].homeZone === zoneId) return FACTIONS[ids[i]];
    }
    return null;
  };

  RPG.isHostileFaction = function (rep, factionId) {
    var tier = tierForValue(RPG.getReputation(rep, factionId));
    return tier.id === 'hated' || tier.id === 'hostile';
  };

  /* ---------------- 角色欄位存取（兄弟模組 guard） ---------------- */

  function charLevel(char) {
    if (!isObj(char)) return 1;
    if (isNum(char.level)) return Math.max(1, Math.floor(char.level));
    if (isNum(char.lv)) return Math.max(1, Math.floor(char.lv));
    return 1;
  }

  function charGold(char) {
    if (!isObj(char)) return 0;
    return toNum(char.gold, 0);
  }

  function charName(char) {
    if (!isObj(char)) return '冒險者';
    return str(char.name, '冒險者');
  }

  function inventoryList(char) {
    if (!isObj(char)) return null;
    if (isArr(char.inventory)) return char.inventory;
    if (isArr(char.items)) return char.items;
    if (isArr(char.bag)) return char.bag;
    return null;
  }

  function countItemFallback(char, itemId) {
    var list = inventoryList(char);
    if (!list) return 0;
    var total = 0;
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      if (!entry) continue;
      if (isStr(entry)) {
        if (entry === itemId) total += 1;
      } else if (isObj(entry)) {
        var id = entry.itemId || entry.id;
        if (id === itemId) total += toInt(entry.qty || entry.count || 1, 1);
      }
    }
    return total;
  }

  RPG.countItemOf = function (char, itemId) {
    if (typeof RPG.countItem === 'function') {
      try {
        var n = RPG.countItem(char, itemId);
        if (isNum(n)) return Math.max(0, Math.floor(n));
      } catch (e) { /* 退回素樸計算 */ }
    }
    return countItemFallback(char, itemId);
  };

  function addItemFallback(char, itemId, qty) {
    if (!isObj(char)) return false;
    if (!isArr(char.inventory) && !isArr(char.items) && !isArr(char.bag)) {
      char.inventory = [];
    }
    var list = inventoryList(char);
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      if (isObj(entry) && (entry.itemId || entry.id) === itemId) {
        entry.qty = toInt(entry.qty || entry.count || 1, 1) + qty;
        if (entry.count !== undefined) entry.count = entry.qty;
        return true;
      }
    }
    list.push({ itemId: itemId, qty: qty });
    return true;
  }

  RPG.giveItemTo = function (char, itemId, qty) {
    qty = Math.max(1, toInt(qty, 1));
    if (!isObj(char) || !itemId) return false;
    if (typeof RPG.addItem === 'function') {
      try {
        var result = RPG.addItem(char, itemId, qty);
        if (result !== false) return true;
      } catch (e1) { /* 嘗試 makeItem 簽名 */ }
      if (typeof RPG.makeItem === 'function') {
        try {
          var made = RPG.makeItem(itemId, qty);
          var result2 = RPG.addItem(char, made);
          if (result2 !== false) return true;
        } catch (e2) { /* 退回素樸背包 */ }
      }
    }
    return addItemFallback(char, itemId, qty);
  };

  function removeItemFallback(char, itemId, qty) {
    var list = inventoryList(char);
    if (!list) return false;
    var remaining = qty;
    for (var i = list.length - 1; i >= 0 && remaining > 0; i--) {
      var entry = list[i];
      if (isStr(entry) && entry === itemId) {
        list.splice(i, 1);
        remaining -= 1;
      } else if (isObj(entry) && (entry.itemId || entry.id) === itemId) {
        var have = toInt(entry.qty || entry.count || 1, 1);
        if (have > remaining) {
          entry.qty = have - remaining;
          if (entry.count !== undefined) entry.count = entry.qty;
          remaining = 0;
        } else {
          remaining -= have;
          list.splice(i, 1);
        }
      }
    }
    return remaining === 0;
  }

  RPG.takeItemFrom = function (char, itemId, qty) {
    qty = Math.max(1, toInt(qty, 1));
    if (!isObj(char) || !itemId) return false;
    if (typeof RPG.removeItem === 'function') {
      try {
        var result = RPG.removeItem(char, itemId, qty);
        if (result !== false) return true;
      } catch (e) { /* 退回素樸背包 */ }
    }
    return removeItemFallback(char, itemId, qty);
  };

  function xpForLevel(level) {
    level = Math.max(1, toInt(level, 1));
    return Math.round(100 * Math.pow(level, 1.55));
  }
  RPG.xpForLevel = xpForLevel;

  RPG.grantXp = function (char, amount) {
    amount = Math.max(0, toInt(amount, 0));
    if (!isObj(char) || amount === 0) {
      return { gained: 0, levelUps: 0, level: charLevel(char) };
    }
    if (typeof RPG.gainXp === 'function') {
      try {
        var before = charLevel(char);
        var result = RPG.gainXp(char, amount);
        var after = charLevel(char);
        if (isObj(result)) {
          return {
            gained: amount,
            levelUps: isNum(result.levelUps) ? result.levelUps : Math.max(0, after - before),
            level: after
          };
        }
        return { gained: amount, levelUps: Math.max(0, after - before), level: after };
      } catch (e) { /* 退回素樸經驗值 */ }
    }
    if (!isNum(char.xp)) char.xp = 0;
    if (!isNum(char.level)) char.level = 1;
    char.xp += amount;
    var ups = 0;
    var guard = 0;
    while (guard < 200) {
      var need = isNum(char.xpToNext) && char.xpToNext > 0
        ? char.xpToNext : xpForLevel(char.level);
      if (char.xp < need) break;
      char.xp -= need;
      char.level += 1;
      ups += 1;
      guard += 1;
      if (isNum(char.maxHp)) {
        char.maxHp += 12;
        if (isNum(char.hp)) char.hp = Math.min(char.maxHp, char.hp + 12);
      }
      if (isNum(char.skillPoints)) char.skillPoints += 1;
    }
    return { gained: amount, levelUps: ups, level: char.level };
  };

  RPG.grantGold = function (char, amount) {
    amount = toInt(amount, 0);
    if (!isObj(char)) return 0;
    if (!isNum(char.gold)) char.gold = 0;
    char.gold = Math.max(0, char.gold + amount);
    return char.gold;
  };

  RPG.healChar = function (char, amount) {
    if (!isObj(char)) return { healed: 0, hp: 0, maxHp: 0 };
    if (typeof RPG.heal === 'function') {
      try {
        var r = RPG.heal(char, amount);
        if (isObj(r) && isNum(r.healed)) return r;
      } catch (e) { /* 退回素樸治療 */ }
    }
    var maxHp = isNum(char.maxHp) ? char.maxHp : 100;
    if (!isNum(char.hp)) char.hp = maxHp;
    var before = char.hp;
    if (amount === undefined || amount === null || amount === 'full') {
      char.hp = maxHp;
    } else {
      char.hp = clamp(char.hp + toNum(amount, 0), 0, maxHp);
    }
    if (isNum(char.mp) && isNum(char.maxMp) &&
        (amount === undefined || amount === null || amount === 'full')) {
      char.mp = char.maxMp;
    }
    return { healed: char.hp - before, hp: char.hp, maxHp: maxHp };
  };

  /* ---------------- 任務資料建構器 ---------------- */

  var QUESTS = {};
  var GENERATED_QUESTS = {};

  function O(id, type, target, count, desc, zone) {
    var obj = { id: id, type: type, target: target, count: count, desc: desc };
    if (zone) obj.zone = zone;
    return obj;
  }

  function normalizeRewards(raw) {
    var rewards = { xp: 0, gold: 0, items: [], skillPoints: 0 };
    if (isArr(raw)) {
      rewards.xp = toInt(raw[0], 0);
      rewards.gold = toInt(raw[1], 0);
      var items = isArr(raw[2]) ? raw[2] : [];
      for (var i = 0; i < items.length; i++) {
        if (isArr(items[i])) {
          rewards.items.push({ itemId: items[i][0], qty: toInt(items[i][1], 1) });
        } else if (isObj(items[i])) {
          rewards.items.push({ itemId: items[i].itemId, qty: toInt(items[i].qty, 1) });
        }
      }
      rewards.skillPoints = toInt(raw[3], 0);
      if (isObj(raw[4])) rewards.reputation = clone(raw[4]);
      return rewards;
    }
    if (isObj(raw)) {
      rewards.xp = toInt(raw.xp, 0);
      rewards.gold = toInt(raw.gold, 0);
      rewards.skillPoints = toInt(raw.skillPoints, 0);
      var list = isArr(raw.items) ? raw.items : [];
      for (var j = 0; j < list.length; j++) {
        rewards.items.push({ itemId: list[j].itemId, qty: toInt(list[j].qty, 1) });
      }
      if (isObj(raw.reputation)) rewards.reputation = clone(raw.reputation);
    }
    return rewards;
  }

  function Q(spec) {
    var quest = {
      id: spec.id,
      name: spec.name,
      type: spec.type || 'side',
      giver: spec.giver,
      turnIn: spec.turnIn || spec.giver,
      zone: spec.zone,
      levelReq: toInt(spec.levelReq, 1),
      prereq: isArr(spec.prereq) ? spec.prereq.slice() : [],
      desc: spec.desc || '',
      acceptText: spec.acceptText || '',
      progressText: spec.progressText || '',
      completeText: spec.completeText || '',
      objectives: isArr(spec.objectives) ? spec.objectives : [],
      rewards: normalizeRewards(spec.rewards),
      repeatable: !!spec.repeatable,
      chainNext: spec.chainNext || null
    };
    if (spec.factionId) quest.factionId = spec.factionId;
    if (spec.templateId) quest.templateId = spec.templateId;
    QUESTS[quest.id] = quest;
    return quest;
  }

  /* ================================================================
     主線任務（14 章）：橡木之心的失竊與歸還
     噶瑪蘭大陸的橡木之心在滿月之夜被竊，麥田枯萎、霧氣倒灌，
     線索一路指向暗影谷的暗影蒸餾者。玩家自噶瑪蘭鎮出發，
     穿越大麥平原、橡木森林、銅礦坑、雪峰與沉沒遺跡，
     最終在暗影谷迎戰暗影蒸餾者，將橡木之心帶回林心祭壇。
     ================================================================ */

  Q({ id: 'm01', name: '第一章：枯萎的麥穗', type: 'main', giver: 'elder_tomas', zone: 'kavalan_town', levelReq: 1, prereq: [], chainNext: 'm02', factionId: 'kavalan_council',
    desc: '噶瑪蘭鎮外的麥穗一夜枯萎，長老托瑪斯請你先向他報到，再去平原驅散啃食麥根的史萊姆，看看土地出了什麼事。',
    acceptText: '孩子，麥田在哭泣。先去平原看看，別讓史萊姆把最後的麥根也啃光。',
    progressText: '平原的史萊姆還沒清完，麥根撐不了太久。',
    completeText: '史萊姆身上沾著黑色的灰……這不是普通的枯萎，是橡木之心出事了。',
    objectives: [O('o1', 'talk', 'elder_tomas', 1, '與長老托瑪斯交談'), O('o2', 'kill', 'slime', 5, '擊敗啃食麥根的史萊姆', 'barley_fields')],
    rewards: [120, 40, [['healing_potion', 2]], 0, { kavalan_council: 30 }] });

  Q({ id: 'm02', name: '第二章：平原的黑灰', type: 'main', giver: 'elder_tomas', turnIn: 'farmer_marta', zone: 'barley_fields', levelReq: 3, prereq: ['m01'], chainNext: 'm03', factionId: 'barley_guild',
    desc: '史萊姆身上的黑灰散落在麥田各處。收集黑灰樣本，交給農婦瑪爾塔化驗，找出枯萎的源頭。',
    acceptText: '把黑灰帶去給瑪爾塔，她比任何人都懂這片土地。',
    progressText: '黑灰樣本還不夠，田埂邊再找找。',
    completeText: '這灰裡有橡木的焦香……橡木之心被人動過了，孩子。',
    objectives: [O('o1', 'collect', 'black_ash', 6, '收集黑色灰燼樣本', 'barley_fields'), O('o2', 'deliver', 'farmer_marta', 1, '將樣本交付農婦瑪爾塔')],
    rewards: [180, 55, [['barley_bread', 3]], 0, { barley_guild: 40 }] });

  Q({ id: 'm03', name: '第三章：橡木森林的守望者', type: 'main', giver: 'farmer_marta', turnIn: 'warden_sylva', zone: 'oak_forest', levelReq: 5, prereq: ['m02'], chainNext: 'm04', factionId: 'oak_wardens',
    desc: '前往橡木森林尋找守望者希爾瓦，途中野狼群因黑灰而躁動不安，先驅散牠們再深入林心。',
    acceptText: '森林的路不好走，希爾瓦在林心等你。小心那些眼睛發紅的野狼。',
    progressText: '野狼還在林道上徘徊，希爾瓦就在前方。',
    completeText: '你聞到了嗎？林心的空氣是空的——橡木之心，不見了。',
    objectives: [O('o1', 'reach', 'oak_forest', 1, '前往橡木森林'), O('o2', 'kill', 'wolf', 6, '擊敗躁動的野狼', 'oak_forest'), O('o3', 'talk', 'warden_sylva', 1, '與守望者希爾瓦交談')],
    rewards: [260, 80, [['oak_charm', 1]], 1, { oak_wardens: 50 }] });

  Q({ id: 'm04', name: '第四章：林心祭壇的腳印', type: 'main', giver: 'warden_sylva', zone: 'oak_forest', levelReq: 8, prereq: ['m03'], chainNext: 'm05', factionId: 'oak_wardens',
    desc: '調查林心祭壇周邊，收集竊賊留下的暗影碎片，並擊退被暗影侵蝕的樹精。',
    acceptText: '祭壇的封印是從內部被打開的……去找找竊賊留下的痕跡。',
    progressText: '暗影碎片還在林間閃爍，別漏掉任何一塊。',
    completeText: '碎片上有銅礦的味道。竊賊往銅礦坑去了，或是從那裡來。',
    objectives: [O('o1', 'collect', 'shadow_shard', 5, '收集暗影碎片', 'oak_forest'), O('o2', 'kill', 'corrupted_treant', 3, '擊敗被侵蝕的樹精', 'oak_forest')],
    rewards: [380, 120, [['forest_elixir', 1]], 0, { oak_wardens: 60 }] });

  Q({ id: 'm05', name: '第五章：銅礦坑的異響', type: 'main', giver: 'warden_sylva', turnIn: 'foreman_borin', zone: 'copper_mine', levelReq: 11, prereq: ['m04'], chainNext: 'm06', factionId: 'copper_union',
    desc: '帶著暗影碎片前往銅礦坑，請工頭波林辨認礦紋，並清理佔據礦道的哥布林。',
    acceptText: '波林認得每一條礦脈的紋路。把碎片給他看，但先幫他清一清礦道。',
    progressText: '礦道深處還有哥布林的笑聲。',
    completeText: '這礦紋來自坑底最深處……那裡封著一扇不該打開的門。',
    objectives: [O('o1', 'kill', 'goblin', 8, '擊敗佔據礦道的哥布林', 'copper_mine'), O('o2', 'deliver', 'foreman_borin', 1, '將暗影碎片交付工頭波林')],
    rewards: [520, 170, [['copper_pickaxe', 1]], 1, { copper_union: 60 }] });

  Q({ id: 'm06', name: '第六章：坑底的封印門', type: 'main', giver: 'foreman_borin', zone: 'copper_mine', levelReq: 14, prereq: ['m05'], chainNext: 'm07', factionId: 'copper_union',
    desc: '深入銅礦坑底，收集封印門的銅鑰碎片，擊敗守門的石像鬼，查看門後究竟藏著什麼。',
    acceptText: '封印門的鑰匙碎成三塊散在坑底。小心，門口那尊石像會動。',
    progressText: '銅鑰碎片還沒湊齊，石像鬼的眼睛還亮著。',
    completeText: '門後是空的，只有一張霧港的船票存根。竊賊走水路逃了。',
    objectives: [O('o1', 'collect', 'copper_key_shard', 3, '收集銅鑰碎片', 'copper_mine'), O('o2', 'kill', 'gargoyle', 1, '擊敗守門石像鬼', 'copper_mine'), O('o3', 'use', 'sealed_door', 1, '開啟封印門', 'copper_mine')],
    rewards: [700, 230, [['miner_lantern', 1]], 0, { copper_union: 70 }] });

  Q({ id: 'm07', name: '第七章：霧港的船票', type: 'main', giver: 'foreman_borin', turnIn: 'captain_lyra', zone: 'harbor', levelReq: 17, prereq: ['m06'], chainNext: 'm08', factionId: 'mist_harbor',
    desc: '前往霧港打聽船票存根的主人，船長萊拉似乎知道些什麼，但先幫她趕走騷擾碼頭的海盜。',
    acceptText: '萊拉的船跑遍大陸每個港口。她欠我一個人情，去問她吧。',
    progressText: '碼頭的海盜還沒退，萊拉沒空跟你聊。',
    completeText: '那張船票是去雪峰的。買票的人戴著橡木面具，身上有焦香。',
    objectives: [O('o1', 'reach', 'harbor', 1, '前往霧港'), O('o2', 'kill', 'pirate', 7, '擊敗騷擾碼頭的海盜', 'harbor'), O('o3', 'talk', 'captain_lyra', 1, '與船長萊拉交談')],
    rewards: [900, 300, [['sailor_compass', 1]], 1, { mist_harbor: 70 }] });

  Q({ id: 'm08', name: '第八章：雪峰瞭望塔', type: 'main', giver: 'captain_lyra', turnIn: 'hermit_ivan', zone: 'snow_peak', levelReq: 20, prereq: ['m07'], chainNext: 'm09',
    desc: '登上雪峰尋找隱士伊凡，他曾在瞭望塔目擊戴面具的人。沿途擊退雪狼，收集保暖的雪絨草。',
    acceptText: '雪峰的風能把人吹成冰雕。帶上熱湯，去找瞭望塔的老伊凡。',
    progressText: '雪還在下，瞭望塔的燈火就在山脊上。',
    completeText: '面具人往熾焰洞窟去了，懷裡抱著發光的橡木心臟。',
    objectives: [O('o1', 'kill', 'snow_wolf', 6, '擊敗雪狼', 'snow_peak'), O('o2', 'collect', 'snow_floss', 4, '收集雪絨草', 'snow_peak'), O('o3', 'talk', 'hermit_ivan', 1, '與隱士伊凡交談')],
    rewards: [1150, 380, [['frost_cloak', 1]], 0] });

  Q({ id: 'm09', name: '第九章：熾焰洞窟的熔爐', type: 'main', giver: 'hermit_ivan', turnIn: 'smith_ember', zone: 'ember_cave', levelReq: 23, prereq: ['m08'], chainNext: 'm10',
    desc: '暗影蒸餾者想以熔岩之火熔煉橡木之心。深入熾焰洞窟，擊敗火蜥蜴，阻止熔爐點火，並向鐵匠燼心求證。',
    acceptText: '橡木之心若被熔煉，整片大陸的生機都會被蒸餾成暗影。快去！',
    progressText: '熔爐的火光越來越亮，動作要快。',
    completeText: '你來晚一步，熔爐是假的——真正的儀式在沉沒遺跡。',
    objectives: [O('o1', 'kill', 'fire_lizard', 8, '擊敗火蜥蜴', 'ember_cave'), O('o2', 'use', 'ember_furnace', 1, '熄滅熔爐的火種', 'ember_cave'), O('o3', 'talk', 'smith_ember', 1, '與鐵匠燼心交談')],
    rewards: [1450, 470, [['ember_blade', 1]], 1] });

  Q({ id: 'm10', name: '第十章：沉沒遺跡的鐘聲', type: 'main', giver: 'smith_ember', turnIn: 'priestess_noa', zone: 'sunken_ruins', levelReq: 27, prereq: ['m09'], chainNext: 'm11',
    desc: '前往沉沒遺跡，擊退巡邏的骷髏守衛，敲響遺跡之鐘喚醒女祭司諾亞，她知曉暗影蒸餾者的真名。',
    acceptText: '諾亞沉睡在遺跡深處，只有鐘聲能喚醒她。骷髏們不會讓你輕易過去。',
    progressText: '鐘樓就在湖心，骷髏守衛還在巡邏。',
    completeText: '暗影蒸餾者的真名是……曾經的守望者長老，摩拉格。',
    objectives: [O('o1', 'kill', 'skeleton', 10, '擊敗骷髏守衛', 'sunken_ruins'), O('o2', 'use', 'ruin_bell', 1, '敲響遺跡之鐘', 'sunken_ruins'), O('o3', 'talk', 'priestess_noa', 1, '與女祭司諾亞交談')],
    rewards: [1800, 580, [['priestess_blessing', 1]], 0] });

  Q({ id: 'm11', name: '第十一章：天空群島的風之橋', type: 'main', giver: 'priestess_noa', turnIn: 'rider_kai', zone: 'sky_isles', levelReq: 31, prereq: ['m10'], chainNext: 'm12', factionId: 'sky_riders',
    desc: '唯有天空騎士團的獅鷲能飛越暗影谷的瘴氣。前往天空群島，收集風之羽，贏得騎士凱的信任。',
    acceptText: '瘴氣封住了暗影谷的地面入口。你需要一對翅膀，孩子。',
    progressText: '風之羽在雲海間飄散，凱還在等你證明自己。',
    completeText: '獅鷲認可你了。暗影谷的瘴氣，交給我們撕開。',
    objectives: [O('o1', 'reach', 'sky_isles', 1, '前往天空群島'), O('o2', 'collect', 'wind_feather', 5, '收集風之羽', 'sky_isles'), O('o3', 'kill', 'storm_harpy', 6, '擊敗風暴鷹身女妖', 'sky_isles')],
    rewards: [2200, 720, [['griffin_whistle', 1]], 1, { sky_riders: 80 }] });

  Q({ id: 'm12', name: '第十二章：暗影谷的瘴氣', type: 'main', giver: 'rider_kai', turnIn: 'warden_sylva', zone: 'shadow_valley', levelReq: 35, prereq: ['m11'], chainNext: 'm13', factionId: 'oak_wardens',
    desc: '騎乘獅鷲降入暗影谷，清除瘴氣源頭的暗影傀儡，護送希爾瓦抵達谷心祭壇外圍。',
    acceptText: '我把你和希爾瓦送進去，剩下的路，你們自己走。活著回來。',
    progressText: '瘴氣還在翻湧，希爾瓦需要你的護送。',
    completeText: '祭壇就在前方。摩拉格……你為什麼要背叛森林？',
    objectives: [O('o1', 'kill', 'shadow_puppet', 10, '擊敗暗影傀儡', 'shadow_valley'), O('o2', 'escort', 'warden_sylva', 1, '護送希爾瓦抵達祭壇外圍', 'shadow_valley'), O('o3', 'reach', 'shadow_valley', 1, '抵達暗影谷谷心')],
    rewards: [2700, 880, [['shadow_ward', 1]], 0, { oak_wardens: 90 }] });

  Q({ id: 'm13', name: '第十三章：蒸餾儀式', type: 'main', giver: 'warden_sylva', zone: 'shadow_valley', levelReq: 38, prereq: ['m12'], chainNext: 'm14',
    desc: '破壞暗影蒸餾者的儀式法陣：擊敗四名教團祭司，熄滅四座暗影火盆，為最終決戰開路。',
    acceptText: '儀式一旦完成，橡木之心將化為暗影原液。先破壞法陣！',
    progressText: '法陣的光芒還沒熄滅，祭司們還在吟唱。',
    completeText: '法陣破了。摩拉格親自來了——準備迎戰，孩子。',
    objectives: [O('o1', 'kill', 'cult_priest', 4, '擊敗教團祭司', 'shadow_valley'), O('o2', 'use', 'shadow_brazier', 4, '熄滅暗影火盆', 'shadow_valley')],
    rewards: [3300, 1050, [['greater_healing_potion', 3]], 1] });

  Q({ id: 'm14', name: '最終章：橡木之心的歸還', type: 'main', giver: 'warden_sylva', turnIn: 'elder_tomas', zone: 'shadow_valley', levelReq: 40, prereq: ['m13'], chainNext: null, factionId: 'kavalan_council',
    desc: '迎戰暗影蒸餾者摩拉格，奪回橡木之心，將它帶回噶瑪蘭鎮交給長老托瑪斯，讓大陸重獲生機。慶典上若舉杯慶祝，請記得：未滿十八歲禁止飲酒。',
    acceptText: '這是最後一戰。為了森林，為了麥田，為了噶瑪蘭——去吧。',
    progressText: '摩拉格還站在祭壇上，橡木之心在等你。',
    completeText: '橡木之心回來了！麥穗重新金黃，森林重新歌唱。你是噶瑪蘭的英雄。',
    objectives: [O('o1', 'kill', 'shadow_distiller', 1, '擊敗暗影蒸餾者摩拉格', 'shadow_valley'), O('o2', 'collect', 'oak_heart', 1, '奪回橡木之心', 'shadow_valley'), O('o3', 'deliver', 'elder_tomas', 1, '將橡木之心交付長老托瑪斯')],
    rewards: [5000, 2000, [['oak_heart_charm', 1], ['hero_medallion', 1]], 3, { kavalan_council: 200, oak_wardens: 200 }] });

  /* ================================================================
     支線任務（28 個）：分布於各區域，涵蓋全部八種目標類型。
     ================================================================ */

  Q({ id: 's01', name: '麥田的野兔', type: 'side', giver: 'farmer_marta', zone: 'barley_fields', levelReq: 1, prereq: [], factionId: 'barley_guild',
    desc: '野兔啃食新苗，瑪爾塔請你驅趕牠們，順便收集胡蘿蔔當作晚餐食材。',
    acceptText: '兔子比史萊姆還難纏，幫幫我吧。', progressText: '兔子還在田裡蹦躂。',
    completeText: '今晚有胡蘿蔔燉菜了，你也留下來吃吧。',
    objectives: [O('o1', 'kill', 'field_rabbit', 6, '驅趕野兔', 'barley_fields'), O('o2', 'collect', 'carrot', 4, '收集胡蘿蔔', 'barley_fields')],
    rewards: [80, 25, [['barley_bread', 2]], 0, { barley_guild: 20 }] });

  Q({ id: 's02', name: '旅店的柴火', type: 'side', giver: 'innkeeper_rosa', zone: 'kavalan_town', levelReq: 2, prereq: [],
    desc: '旅店柴火告急，羅莎請你去鎮外收集乾柴，今晚的壁爐就靠你了。',
    acceptText: '沒有柴火，客人就要凍著了。', progressText: '柴火還不夠燒一晚。',
    completeText: '壁爐燒起來了，今晚的湯我請你。',
    objectives: [O('o1', 'collect', 'firewood', 8, '收集乾柴', 'kavalan_town')],
    rewards: [70, 30, [['hot_soup', 1]], 0] });

  Q({ id: 's03', name: '衛兵的巡邏', type: 'side', giver: 'guard_bram', zone: 'kavalan_town', levelReq: 3, prereq: [], factionId: 'kavalan_council',
    desc: '陪衛兵布拉姆巡邏鎮外道路，擊退騷擾旅人的野狗群。',
    acceptText: '人手不足，陪我走一趟城外吧。', progressText: '野狗還在道路上徘徊。',
    completeText: '道路安全了，議會會記你一功。',
    objectives: [O('o1', 'reach', 'barley_fields', 1, '巡邏至大麥平原'), O('o2', 'kill', 'wild_dog', 5, '擊退野狗', 'barley_fields')],
    rewards: [110, 45, [], 0, { kavalan_council: 25 }] });

  Q({ id: 's04', name: '鐵匠的訂單', type: 'side', giver: 'blacksmith_hilda', zone: 'kavalan_town', levelReq: 4, prereq: [],
    desc: '希爾達需要銅礦石打造新一批農具，去平原邊的礦點採集。',
    acceptText: '農具訂單排到下個月，礦石卻見底了。', progressText: '銅礦石還差一些。',
    completeText: '好礦石！這把小刀送你防身。',
    objectives: [O('o1', 'collect', 'copper_ore', 6, '採集銅礦石', 'barley_fields')],
    rewards: [130, 60, [['copper_knife', 1]], 0] });

  Q({ id: 's05', name: '煉金術士的草藥', type: 'side', giver: 'alchemist_fenn', zone: 'mist_marsh', levelReq: 6, prereq: [],
    desc: '芬恩需要霧沼的月光草調配藥劑，小心沼澤裡的毒蛙。',
    acceptText: '月光草只在霧最濃時發光，別摘錯了。', progressText: '月光草還不夠一劑藥。',
    completeText: '完美的月光草！這瓶藥劑是你的酬勞。',
    objectives: [O('o1', 'collect', 'moonlight_herb', 5, '收集月光草', 'mist_marsh'), O('o2', 'kill', 'poison_frog', 4, '擊敗毒蛙', 'mist_marsh')],
    rewards: [200, 70, [['antidote', 2]], 0] });

  Q({ id: 's06', name: '吟遊詩人的琴弦', type: 'side', giver: 'bard_lute', zone: 'kavalan_town', levelReq: 2, prereq: [],
    desc: '魯特的琴弦斷了，他需要蜘蛛絲重新編弦，鎮外廢屋裡有不少蜘蛛。',
    acceptText: '沒有琴弦，就沒有歌。幫幫我吧。', progressText: '蜘蛛絲還不夠編一根弦。',
    completeText: '聽，這音色！今晚的歌為你而唱。',
    objectives: [O('o1', 'kill', 'cave_spider', 5, '擊敗廢屋蜘蛛', 'kavalan_town'), O('o2', 'collect', 'spider_silk', 3, '收集蜘蛛絲', 'kavalan_town')],
    rewards: [90, 35, [['lucky_coin', 1]], 0] });

  Q({ id: 's07', name: '商人的貨車', type: 'side', giver: 'merchant_pip', zone: 'mist_marsh', levelReq: 7, prereq: [], factionId: 'mist_harbor',
    desc: '皮普的貨車陷在霧沼裡，護送他把貨物搬回霧港，途中提防沼澤鱷。',
    acceptText: '我的貨啊！幫我把貨搬出去，酬勞好說。', progressText: '貨還沒搬完，鱷魚在附近。',
    completeText: '貨保住了！商會欠你一個人情。',
    objectives: [O('o1', 'kill', 'marsh_crocodile', 3, '擊敗沼澤鱷', 'mist_marsh'), O('o2', 'escort', 'merchant_pip', 1, '護送皮普返回霧港', 'harbor')],
    rewards: [240, 110, [], 0, { mist_harbor: 40 }] });

  Q({ id: 's08', name: '森林的蜂蜜', type: 'side', giver: 'villager_nina', zone: 'oak_forest', levelReq: 5, prereq: [], factionId: 'oak_wardens',
    desc: '妮娜想做蜂蜜蛋糕，需要橡木森林的野蜂蜜，但要小心護巢的巨蜂。',
    acceptText: '野蜂蜜做的蛋糕，連長老都愛吃。', progressText: '蜂蜜還不夠做一個蛋糕。',
    completeText: '蛋糕烤好了，第一塊給你。',
    objectives: [O('o1', 'collect', 'wild_honey', 4, '收集野蜂蜜', 'oak_forest'), O('o2', 'kill', 'giant_bee', 5, '擊退巨蜂', 'oak_forest')],
    rewards: [170, 50, [['honey_cake', 2]], 0, { oak_wardens: 20 }] });

  Q({ id: 's09', name: '礦工的便當', type: 'side', giver: 'miner_dain', zone: 'copper_mine', levelReq: 9, prereq: [], factionId: 'copper_union',
    desc: '礦工戴恩的便當被哥布林搶走了，追回便當並教訓牠們。',
    acceptText: '那是我老婆做的便當，不能便宜了哥布林！', progressText: '哥布林還抱著便當逃竄。',
    completeText: '便當回來了！工會的兄弟都謝謝你。',
    objectives: [O('o1', 'kill', 'goblin', 6, '擊敗搶便當的哥布林', 'copper_mine'), O('o2', 'collect', 'miner_lunchbox', 1, '追回礦工便當', 'copper_mine')],
    rewards: [280, 90, [['healing_potion', 2]], 0, { copper_union: 35 }] });

  Q({ id: 's10', name: '打造一把好劍', type: 'side', giver: 'blacksmith_hilda', zone: 'kavalan_town', levelReq: 10, prereq: ['s04'],
    desc: '希爾達教你鍛造：收集鐵礦石，在熔爐前親手打造一把鐵劍。',
    acceptText: '想學鍛造？先從一把鐵劍開始。', progressText: '鐵礦石還沒湊齊，熔爐等著你。',
    completeText: '這把劍是你親手打的，好好珍惜。',
    objectives: [O('o1', 'collect', 'iron_ore', 5, '收集鐵礦石', 'copper_mine'), O('o2', 'craft', 'iron_sword', 1, '打造鐵劍')],
    rewards: [350, 0, [['iron_sword', 1]], 1] });

  Q({ id: 's11', name: '藥劑學入門', type: 'side', giver: 'alchemist_fenn', zone: 'kavalan_town', levelReq: 8, prereq: ['s05'],
    desc: '芬恩教你調配治療藥劑：收集紅草與泉水，親手完成三瓶藥劑。',
    acceptText: '煉金的第一課：耐心。來，試著調配看看。', progressText: '材料還不夠，或是藥劑還沒完成。',
    completeText: '顏色很正，你有煉金的天賦。',
    objectives: [O('o1', 'collect', 'red_herb', 6, '收集紅草', 'barley_fields'), O('o2', 'craft', 'healing_potion', 3, '調配治療藥劑')],
    rewards: [300, 60, [['healing_potion', 3]], 1] });

  Q({ id: 's12', name: '霧港的漁獲', type: 'side', giver: 'fisher_oma', zone: 'harbor', levelReq: 8, prereq: [], factionId: 'mist_harbor',
    desc: '歐瑪奶奶的漁網被海蛇咬破，擊退海蛇並幫她收集修網的繩索。',
    acceptText: '海蛇又來搗亂，我的網都破了。', progressText: '海蛇還在港灣裡打轉。',
    completeText: '網修好了，今晚請你吃烤魚。',
    objectives: [O('o1', 'kill', 'sea_serpent', 4, '擊退海蛇', 'harbor'), O('o2', 'collect', 'rope', 3, '收集繩索', 'harbor')],
    rewards: [260, 85, [['grilled_fish', 2]], 0, { mist_harbor: 30 }] });

  Q({ id: 's13', name: '雪峰的信件', type: 'side', giver: 'innkeeper_rosa', turnIn: 'hermit_ivan', zone: 'snow_peak', levelReq: 15, prereq: [],
    desc: '羅莎請你把一封信送上雪峰給隱士伊凡，路上小心冰元素。',
    acceptText: '這封信放了十年了……請替我送到伊凡手上。', progressText: '信還在你懷裡，雪峰就在前方。',
    completeText: '羅莎的信……十年了，她還記得。謝謝你，年輕人。',
    objectives: [O('o1', 'kill', 'ice_elemental', 5, '擊敗冰元素', 'snow_peak'), O('o2', 'deliver', 'hermit_ivan', 1, '將信件交付隱士伊凡')],
    rewards: [480, 150, [['warm_cloak', 1]], 0] });

  Q({ id: 's14', name: '熔岩邊的礦工', type: 'side', giver: 'smith_ember', zone: 'ember_cave', levelReq: 20, prereq: [], factionId: 'copper_union',
    desc: '燼心需要熔岩晶石鍛造耐熱工具，深入熾焰洞窟採集，小心熔岩巨人。',
    acceptText: '熔岩晶石只有洞窟深處才有，別被烤熟了。', progressText: '熔岩晶石還不夠。',
    completeText: '好晶石！這副手套送你，下次採集更安全。',
    objectives: [O('o1', 'collect', 'magma_crystal', 4, '收集熔岩晶石', 'ember_cave'), O('o2', 'kill', 'magma_golem', 2, '擊敗熔岩巨人', 'ember_cave')],
    rewards: [650, 210, [['heat_gloves', 1]], 0, { copper_union: 45 }] });

  Q({ id: 's15', name: '遺跡的拓片', type: 'side', giver: 'scholar_vesper', zone: 'sunken_ruins', levelReq: 24, prereq: [],
    desc: '學者薇絲珀研究古代文字，請你去沉沒遺跡拓印石碑，擊退守衛的骷髏弓手。',
    acceptText: '石碑上的文字可能記載著橡木之心的起源。', progressText: '拓片還沒完成，骷髏弓手在瞄準你。',
    completeText: '這文字……原來守望者一族守護橡木之心已千年。',
    objectives: [O('o1', 'kill', 'skeleton_archer', 6, '擊敗骷髏弓手', 'sunken_ruins'), O('o2', 'use', 'ancient_stele', 3, '拓印古代石碑', 'sunken_ruins')],
    rewards: [800, 260, [['scholar_scroll', 1]], 1] });

  Q({ id: 's16', name: '天空的郵差', type: 'side', giver: 'rider_kai', zone: 'sky_isles', levelReq: 30, prereq: [], factionId: 'sky_riders',
    desc: '凱請你協助投遞天空群島的郵件，前往三座浮島並擊退攔路的風暴鷹身女妖。',
    acceptText: '獅鷲受傷了，這批郵件拜託你了。', progressText: '郵件還沒送完，雲海之上小心。',
    completeText: '全數送達！騎士團記你一功。',
    objectives: [O('o1', 'reach', 'sky_isles', 3, '造訪三座浮島'), O('o2', 'kill', 'storm_harpy', 5, '擊敗風暴鷹身女妖', 'sky_isles')],
    rewards: [1050, 340, [], 0, { sky_riders: 50 }] });

  Q({ id: 's17', name: '龍棲高地的傳說', type: 'side', giver: 'scholar_vesper', zone: 'dragon_roost', levelReq: 38, prereq: ['s15'],
    desc: '薇絲珀相信龍棲高地藏有橡木之心碎片的線索，收集龍鱗並擊退幼龍守衛。',
    acceptText: '龍鱗能證明傳說的真偽，拜託了。', progressText: '龍鱗還不夠，幼龍還在盤旋。',
    completeText: '真龍鱗！傳說是真的，碎片確實墜落過高地。',
    objectives: [O('o1', 'collect', 'dragon_scale', 3, '收集龍鱗', 'dragon_roost'), O('o2', 'kill', 'young_dragon', 2, '擊退幼龍', 'dragon_roost')],
    rewards: [1500, 500, [['dragon_scale_armor', 1]], 1] });

  Q({ id: 's18', name: '大麥的豐收祭', type: 'side', giver: 'farmer_marta', zone: 'barley_fields', levelReq: 6, prereq: ['s01'], factionId: 'barley_guild',
    desc: '豐收祭將至，瑪爾塔需要上好的大麥穗編織祭典花環，也要趕走偷吃的烏鴉。慶典飲品請注意：未滿十八歲禁止飲酒。',
    acceptText: '豐收祭是平原的大日子，幫我準備花環吧。', progressText: '麥穗還不夠編花環。',
    completeText: '花環真美！豐收祭見，英雄。',
    objectives: [O('o1', 'collect', 'golden_barley', 10, '收集金黃大麥穗', 'barley_fields'), O('o2', 'kill', 'crow', 6, '趕走偷食烏鴉', 'barley_fields')],
    rewards: [320, 100, [['harvest_wreath', 1]], 0, { barley_guild: 50 }] });

  Q({ id: 's19', name: '橡木桶的匠人', type: 'side', giver: 'cooper_hans', zone: 'oak_forest', levelReq: 9, prereq: [], factionId: 'oak_wardens',
    desc: '製桶匠漢斯需要上好的橡木板製作橡木桶（桶中若盛裝酒精飲品，未滿十八歲禁止飲酒），請你收集橡木並製作桶身。',
    acceptText: '好橡木桶要用百年橡木，森林裡有倒下的老樹。', progressText: '橡木板還不夠做一個桶。',
    completeText: '這桶身的紋路真漂亮，謝謝你。',
    objectives: [O('o1', 'collect', 'oak_plank', 6, '收集橡木板', 'oak_forest'), O('o2', 'craft', 'oak_barrel', 1, '製作橡木桶')],
    rewards: [380, 130, [['oak_barrel', 1]], 0, { oak_wardens: 35 }] });

  Q({ id: 's20', name: '守望者的試煉', type: 'side', giver: 'warden_sylva', zone: 'oak_forest', levelReq: 12, prereq: ['m03'], factionId: 'oak_wardens',
    desc: '希爾瓦的試煉：在森林中擊敗野豬王，並在林心祭壇冥想，證明你與森林的連結。',
    acceptText: '想成為守望者的朋友，先通過試煉。', progressText: '野豬王還在林間咆哮。',
    completeText: '森林認可你了，朋友。',
    objectives: [O('o1', 'kill', 'boar_king', 1, '擊敗野豬王', 'oak_forest'), O('o2', 'use', 'heart_altar', 1, '在林心祭壇冥想', 'oak_forest')],
    rewards: [550, 180, [['warden_bow', 1]], 1, { oak_wardens: 80 }] });

  Q({ id: 's21', name: '失蹤的學徒', type: 'side', giver: 'alchemist_fenn', zone: 'mist_marsh', levelReq: 11, prereq: ['s05'],
    desc: '芬恩的學徒在霧沼失蹤，找到他並護送他回鎮，途中擊退沼澤亡靈。',
    acceptText: '那孩子去採藥就沒回來，我擔心得睡不著。', progressText: '學徒還在霧裡等你。',
    completeText: '老師！我再也不敢一個人進霧沼了。',
    objectives: [O('o1', 'talk', 'apprentice_tom', 1, '找到學徒湯姆'), O('o2', 'kill', 'marsh_wraith', 4, '擊敗沼澤亡靈', 'mist_marsh'), O('o3', 'escort', 'apprentice_tom', 1, '護送湯姆回噶瑪蘭鎮', 'kavalan_town')],
    rewards: [520, 170, [['focus_elixir', 1]], 0] });

  Q({ id: 's22', name: '議會的文書', type: 'side', giver: 'elder_tomas', turnIn: 'captain_lyra', zone: 'harbor', levelReq: 13, prereq: [], factionId: 'kavalan_council',
    desc: '將議會的文書送到霧港交給萊拉船長，並向港務官回報海盜動向。',
    acceptText: '這份文書關係到港口的防務，務必親手交給萊拉。', progressText: '文書還在你身上，霧港不遠了。',
    completeText: '文書收到，議會的安排我明白了。',
    objectives: [O('o1', 'deliver', 'captain_lyra', 1, '將文書交付萊拉船長'), O('o2', 'talk', 'harbor_master', 1, '向港務官回報')],
    rewards: [450, 200, [], 0, { kavalan_council: 45, mist_harbor: 30 }] });

  Q({ id: 's23', name: '訓練場的挑戰', type: 'side', giver: 'trainer_garr', zone: 'kavalan_town', levelReq: 5, prereq: [],
    desc: '訓練師蓋爾的挑戰：擊敗訓練場的木人與陪練傀儡，證明你的基本功。',
    acceptText: '光說不練假把式，來訓練場證明自己。', progressText: '木人還站著，繼續！',
    completeText: '基本功扎實，你可以學進階技巧了。',
    objectives: [O('o1', 'kill', 'training_dummy', 8, '擊敗訓練木人', 'kavalan_town'), O('o2', 'kill', 'sparring_golem', 2, '擊敗陪練傀儡', 'kavalan_town')],
    rewards: [220, 60, [], 1] });

  Q({ id: 's24', name: '法師的冥想石', type: 'side', giver: 'trainer_mira', zone: 'sunken_ruins', levelReq: 22, prereq: [],
    desc: '法師訓練師米拉需要遺跡的冥想石穩定法力，收集石頭並擊退守護的石像。',
    acceptText: '冥想石能讓法力如湖水般平靜，去遺跡找找。', progressText: '冥想石還不夠。',
    completeText: '法力平穩了，這本法術筆記送你。',
    objectives: [O('o1', 'collect', 'meditation_stone', 4, '收集冥想石', 'sunken_ruins'), O('o2', 'kill', 'stone_statue', 3, '擊敗石像守衛', 'sunken_ruins')],
    rewards: [720, 230, [['spell_notes', 1]], 1] });

  Q({ id: 's25', name: '暗影谷的偵察', type: 'side', giver: 'guard_bram', zone: 'shadow_valley', levelReq: 33, prereq: [], factionId: 'kavalan_council',
    desc: '布拉姆請你偵察暗影谷外圍，擊敗教團斥候並收集他們的密信。',
    acceptText: '議會需要知道教團的動向，但別深入谷心。', progressText: '斥候還在外圍活動。',
    completeText: '密信很有價值，議會會妥善運用。',
    objectives: [O('o1', 'kill', 'cult_scout', 6, '擊敗教團斥候', 'shadow_valley'), O('o2', 'collect', 'cult_letter', 3, '收集教團密信', 'shadow_valley')],
    rewards: [1200, 400, [], 0, { kavalan_council: 70, shadow_cult: -50 }] });

  Q({ id: 's26', name: '旅店的招牌菜', type: 'side', giver: 'innkeeper_rosa', zone: 'kavalan_town', levelReq: 7, prereq: ['s02'],
    desc: '羅莎要推出招牌菜，需要野豬肉與香草，去橡木森林邊緣採集。',
    acceptText: '招牌菜成敗在此一舉，食材要最新鮮的。', progressText: '食材還不齊。',
    completeText: '這味道！招牌菜成了，第一份請你。',
    objectives: [O('o1', 'kill', 'wild_boar', 4, '獵取野豬', 'oak_forest'), O('o2', 'collect', 'wild_herb', 6, '收集香草', 'oak_forest')],
    rewards: [300, 120, [['signature_stew', 1]], 0] });

  Q({ id: 's27', name: '銅礦的升降機', type: 'side', giver: 'foreman_borin', zone: 'copper_mine', levelReq: 16, prereq: ['m05'], factionId: 'copper_union',
    desc: '礦坑升降機故障，波林請你收集齒輪零件並修理升降機。',
    acceptText: '升降機不動，礦石就運不出來。幫幫忙。', progressText: '齒輪零件還不齊。',
    completeText: '升降機動了！工會謝謝你。',
    objectives: [O('o1', 'collect', 'gear_part', 5, '收集齒輪零件', 'copper_mine'), O('o2', 'use', 'mine_elevator', 1, '修理礦坑升降機', 'copper_mine')],
    rewards: [600, 220, [], 0, { copper_union: 55 }] });

  Q({ id: 's28', name: '詩人的新歌', type: 'side', giver: 'bard_lute', zone: 'harbor', levelReq: 14, prereq: ['s06'],
    desc: '魯特想寫一首關於霧港的新歌，請你陪他走訪港口，收集水手們的故事。',
    acceptText: '好歌需要好故事，陪我去霧港採風吧。', progressText: '故事還不夠寫一首歌。',
    completeText: '這首《霧港之歌》獻給你，朋友。',
    objectives: [O('o1', 'reach', 'harbor', 1, '前往霧港採風'), O('o2', 'talk', 'fisher_oma', 1, '聽歐瑪奶奶的故事'), O('o3', 'talk', 'captain_lyra', 1, '聽萊拉船長的故事')],
    rewards: [500, 160, [['song_scroll', 1]], 0] });

  /* ================================================================
     每日任務模板（10 個）：generateDailies 依日期種子抽選並縮放。
     ================================================================ */

  Q({ id: 'd01', name: '每日：清理史萊姆', type: 'daily', giver: 'guard_bram', zone: 'barley_fields', levelReq: 1, prereq: [], repeatable: true,
    desc: '大麥平原的史萊姆又繁殖起來了，例行清理。', acceptText: '今天的平原就交給你了。',
    progressText: '史萊姆還沒清完。', completeText: '平原清爽多了，明天見。',
    objectives: [O('o1', 'kill', 'slime', 8, '擊敗史萊姆', 'barley_fields')],
    rewards: [150, 60, [['healing_potion', 1]], 0] });

  Q({ id: 'd02', name: '每日：採集草藥', type: 'daily', giver: 'alchemist_fenn', zone: 'mist_marsh', levelReq: 5, prereq: [], repeatable: true,
    desc: '藥劑庫存需要補充，去霧沼採集月光草。', acceptText: '新鮮的月光草，越多越好。',
    progressText: '月光草還不夠。', completeText: '藥劑有著落了。',
    objectives: [O('o1', 'collect', 'moonlight_herb', 6, '收集月光草', 'mist_marsh')],
    rewards: [220, 80, [['antidote', 1]], 0] });

  Q({ id: 'd03', name: '每日：礦道巡邏', type: 'daily', giver: 'foreman_borin', zone: 'copper_mine', levelReq: 10, prereq: [], repeatable: true,
    desc: '哥布林總想溜進礦道，每日巡邏不可少。', acceptText: '礦道的安全就靠你了。',
    progressText: '礦道深處還有動靜。', completeText: '今天礦道太平了。',
    objectives: [O('o1', 'kill', 'goblin', 10, '擊敗哥布林', 'copper_mine')],
    rewards: [340, 130, [], 0] });

  Q({ id: 'd04', name: '每日：森林巡護', type: 'daily', giver: 'warden_sylva', zone: 'oak_forest', levelReq: 8, prereq: [], repeatable: true,
    desc: '巡護橡木森林，驅散躁動的野狼。', acceptText: '森林需要每日的守護。',
    progressText: '野狼還在林道上。', completeText: '森林安靜下來了。',
    objectives: [O('o1', 'kill', 'wolf', 8, '擊敗野狼', 'oak_forest')],
    rewards: [300, 110, [['forest_elixir', 1]], 0] });

  Q({ id: 'd05', name: '每日：港口防務', type: 'daily', giver: 'captain_lyra', zone: 'harbor', levelReq: 12, prereq: [], repeatable: true,
    desc: '海盜覬覦霧港的貨物，例行防務。', acceptText: '今天的港口交給你守。',
    progressText: '海盜還沒退。', completeText: '港口安全，船隻可以進出了。',
    objectives: [O('o1', 'kill', 'pirate', 9, '擊敗海盜', 'harbor')],
    rewards: [420, 170, [], 0] });

  Q({ id: 'd06', name: '每日：雪峰補給', type: 'daily', giver: 'hermit_ivan', zone: 'snow_peak', levelReq: 18, prereq: [], repeatable: true,
    desc: '收集雪絨草為瞭望塔補給保暖材料。', acceptText: '山上的冬天不好過，拜託了。',
    progressText: '雪絨草還不夠。', completeText: '這個冬天暖和多了。',
    objectives: [O('o1', 'collect', 'snow_floss', 6, '收集雪絨草', 'snow_peak')],
    rewards: [560, 200, [['hot_soup', 1]], 0] });

  Q({ id: 'd07', name: '每日：遺跡清剿', type: 'daily', giver: 'priestess_noa', zone: 'sunken_ruins', levelReq: 24, prereq: [], repeatable: true,
    desc: '骷髏守衛每日都會重新站起，清剿遺跡。', acceptText: '讓亡者安息吧。',
    progressText: '遺跡裡還有骷髏在巡邏。', completeText: '遺跡暫時安靜了。',
    objectives: [O('o1', 'kill', 'skeleton', 12, '擊敗骷髏守衛', 'sunken_ruins')],
    rewards: [780, 300, [], 0] });

  Q({ id: 'd08', name: '每日：鍛造訂單', type: 'daily', giver: 'blacksmith_hilda', zone: 'kavalan_town', levelReq: 6, prereq: [], repeatable: true,
    desc: '完成今日的鍛造訂單：打造農具與小刀。', acceptText: '今天的訂單在這裡。',
    progressText: '訂單還沒完成。', completeText: '訂單完成，手藝越來越好了。',
    objectives: [O('o1', 'craft', 'copper_knife', 3, '打造銅小刀')],
    rewards: [260, 150, [], 0] });

  Q({ id: 'd09', name: '每日：送信跑腿', type: 'daily', giver: 'innkeeper_rosa', zone: 'kavalan_town', levelReq: 3, prereq: [], repeatable: true,
    desc: '把旅店的信件送到鎮上各處。', acceptText: '今天的信件拜託你了。',
    progressText: '還有信沒送到。', completeText: '信都送到了，謝謝你。',
    objectives: [O('o1', 'deliver', 'merchant_pip', 1, '送信給商人皮普'), O('o2', 'deliver', 'bard_lute', 1, '送信給吟遊詩人魯特')],
    rewards: [180, 90, [['barley_bread', 1]], 0] });

  Q({ id: 'd10', name: '每日：天空巡邏', type: 'daily', giver: 'rider_kai', zone: 'sky_isles', levelReq: 28, prereq: [], repeatable: true,
    desc: '巡邏天空群島，驅散風暴鷹身女妖。', acceptText: '雲海之上，拜託你了。',
    progressText: '鷹身女妖還在盤旋。', completeText: '天空清朗了。',
    objectives: [O('o1', 'kill', 'storm_harpy', 10, '擊敗風暴鷹身女妖', 'sky_isles')],
    rewards: [950, 380, [], 0] });

  /* 隱藏任務（2 個）：不顯示於一般任務列表，條件觸發。 */
  Q({ id: 'h01', name: '隱藏：月光下的祭壇', type: 'hidden', giver: 'priestess_noa', zone: 'sunken_ruins', levelReq: 30, prereq: ['m10'],
    desc: '在月圓之夜於遺跡祭壇獻上月光草，聆聽古代守望者的低語。',
    acceptText: '月亮升起時，祭壇會說話。', progressText: '祭壇還在等待月光。',
    completeText: '低語說：橡木之心記得每一位守護者。',
    objectives: [O('o1', 'collect', 'moonlight_herb', 3, '收集月光草', 'mist_marsh'), O('o2', 'use', 'moon_altar', 1, '在月光祭壇獻祭', 'sunken_ruins')],
    rewards: [1300, 400, [['moon_pendant', 1]], 1] });

  Q({ id: 'h02', name: '隱藏：龍的謝禮', type: 'hidden', giver: 'scholar_vesper', zone: 'dragon_roost', levelReq: 42, prereq: ['s17'],
    desc: '傳說幫助過幼龍的人會得到古龍的謝禮。擊退偷獵者，證明你的善意。',
    acceptText: '古龍在看著高地的一切。', progressText: '偷獵者還在高地徘徊。',
    completeText: '古龍銜來了謝禮——一片逆鱗。',
    objectives: [O('o1', 'kill', 'dragon_poacher', 5, '擊敗偷獵者', 'dragon_roost'), O('o2', 'reach', 'dragon_roost', 1, '登上龍棲高地之巔')],
    rewards: [2200, 800, [['dragon_reverse_scale', 1]], 2] });

  RPG.QUESTS = QUESTS;
  RPG._generatedQuests = GENERATED_QUESTS;

  RPG.questDef = function (questId) {
    if (has(QUESTS, questId)) return QUESTS[questId];
    if (has(GENERATED_QUESTS, questId)) return GENERATED_QUESTS[questId];
    return null;
  };

  RPG.allQuestIds = function () {
    return keysOf(QUESTS);
  };

  RPG.questsByType = function (type) {
    var out = [];
    var ids = keysOf(QUESTS);
    for (var i = 0; i < ids.length; i++) {
      if (QUESTS[ids[i]].type === type) out.push(QUESTS[ids[i]]);
    }
    return out;
  };

  RPG.questsInZone = function (zoneId) {
    var out = [];
    var ids = keysOf(QUESTS);
    for (var i = 0; i < ids.length; i++) {
      if (QUESTS[ids[i]].zone === zoneId) out.push(QUESTS[ids[i]]);
    }
    return out;
  };

  RPG.mainChain = function () {
    var chain = [];
    var seen = {};
    var current = QUESTS.m01 || null;
    while (current && !seen[current.id]) {
      seen[current.id] = true;
      chain.push(current);
      current = current.chainNext ? QUESTS[current.chainNext] : null;
    }
    return chain;
  };

  RPG.chainAfter = function (questId) {
    var out = [];
    var seen = {};
    var def = RPG.questDef(questId);
    var nextId = def ? def.chainNext : null;
    while (nextId && !seen[nextId]) {
      seen[nextId] = true;
      var next = RPG.questDef(nextId);
      if (!next) break;
      out.push(next);
      nextId = next.chainNext;
    }
    return out;
  };

  RPG.questDependents = function (questId) {
    var out = [];
    var ids = keysOf(QUESTS);
    for (var i = 0; i < ids.length; i++) {
      if (contains(QUESTS[ids[i]].prereq, questId)) out.push(QUESTS[ids[i]]);
    }
    return out;
  };

  RPG.searchQuests = function (keyword) {
    keyword = str(keyword, '').toLowerCase();
    if (!keyword) return valuesOf(QUESTS);
    var out = [];
    var ids = keysOf(QUESTS);
    for (var i = 0; i < ids.length; i++) {
      var q = QUESTS[ids[i]];
      var hay = (q.id + ' ' + q.name + ' ' + q.desc + ' ' + q.zone).toLowerCase();
      if (hay.indexOf(keyword) >= 0) out.push(q);
    }
    return out;
  };

  /* ---------------- NPC 資料 ---------------- */

  var NPCS = {};

  function P(spec) {
    var npc = {
      id: spec.id,
      name: spec.name,
      icon: spec.icon || '🧑',
      role: spec.role || 'villager',
      zone: spec.zone,
      x: toNum(spec.x, 0),
      y: toNum(spec.y, 0),
      desc: spec.desc || '',
      greeting: spec.greeting || '',
      shopId: spec.shopId || null,
      dialogueId: spec.dialogueId || 'dlg_generic_villager',
      trainerClass: spec.trainerClass || null,
      quests: [],
      schedule: {
        day: (spec.schedule && spec.schedule.day) || '在崗位上忙碌',
        night: (spec.schedule && spec.schedule.night) || '回家休息'
      }
    };
    if (spec.factionId) npc.factionId = spec.factionId;
    NPCS[npc.id] = npc;
    return npc;
  }

  P({ id: 'elder_tomas', name: '長老托瑪斯', icon: '🧙', role: 'elder', zone: 'kavalan_town', x: 50, y: 42, factionId: 'kavalan_council', dialogueId: 'dlg_elder_tomas',
    desc: '噶瑪蘭議會的首席長老，鬍子花白，眼神卻比年輕人還銳利。', greeting: '孩子，噶瑪蘭鎮歡迎你。',
    schedule: { day: '在議會廳處理政務', night: '在書房閱讀古籍' } });
  P({ id: 'farmer_marta', name: '農婦瑪爾塔', icon: '👩‍🌾', role: 'quest', zone: 'barley_fields', x: 34, y: 58, factionId: 'barley_guild', dialogueId: 'dlg_farmer_marta',
    desc: '大麥公會的會長，雙手粗糙，笑聲爽朗，懂土地勝過懂人。', greeting: '麥穗金黃的日子，心情就好。',
    schedule: { day: '在麥田裡巡視作物', night: '在農舍準備晚餐' } });
  P({ id: 'warden_sylva', name: '守望者希爾瓦', icon: '🧝‍♀️', role: 'quest', zone: 'oak_forest', x: 48, y: 36, factionId: 'oak_wardens', dialogueId: 'dlg_warden_sylva',
    desc: '橡木守望者的領袖，弓術精湛，與森林的每棵樹都是朋友。', greeting: '森林在看著你，旅人。',
    schedule: { day: '在林道上巡邏', night: '在林心祭壇守夜' } });
  P({ id: 'foreman_borin', name: '工頭波林', icon: '👷', role: 'quest', zone: 'copper_mine', x: 44, y: 52, factionId: 'copper_union', dialogueId: 'dlg_foreman_borin',
    desc: '銅礦工會的工頭，嗓門大、心腸軟，認得每條礦脈的紋路。', greeting: '礦坑裡小心落石，聽見沒？',
    schedule: { day: '在礦坑入口調度礦工', night: '在工會小屋喝熱茶' } });
  P({ id: 'captain_lyra', name: '船長萊拉', icon: '🧑‍✈️', role: 'quest', zone: 'harbor', x: 62, y: 48, factionId: 'mist_harbor', dialogueId: 'dlg_captain_lyra',
    desc: '霧港最年輕的船長，航線遍布大陸，消息比海風還快。', greeting: '海風正好，今天適合出航。',
    schedule: { day: '在碼頭檢查船隻', night: '在港邊看星圖' } });
  P({ id: 'hermit_ivan', name: '隱士伊凡', icon: '🧔', role: 'elder', zone: 'snow_peak', x: 52, y: 28, dialogueId: 'dlg_hermit_ivan',
    desc: '住在雪峰瞭望塔的老人，年輕時是議會的信使，知道許多舊事。', greeting: '雪峰很少有客人，進來烤烤火吧。',
    schedule: { day: '在瞭望塔眺望山下', night: '在壁爐邊打盹' } });
  P({ id: 'smith_ember', name: '鐵匠燼心', icon: '🔥', role: 'blacksmith', zone: 'ember_cave', x: 40, y: 60, shopId: 'shop_ember_forge', dialogueId: 'dlg_smith_ember',
    desc: '在熾焰洞窟邊開爐的鐵匠，鍛造的武器帶著熔岩的溫度。', greeting: '爐火正旺，要打什麼？',
    schedule: { day: '在熔爐前鍛造', night: '讓爐火慢慢熄滅' } });
  P({ id: 'priestess_noa', name: '女祭司諾亞', icon: '🕊️', role: 'elder', zone: 'sunken_ruins', x: 55, y: 44, dialogueId: 'dlg_priestess_noa',
    desc: '沉沒遺跡的守護者，沉睡多年，只在鐘聲中醒來。', greeting: '鐘聲喚醒了我……你是誰，孩子？',
    schedule: { day: '在遺跡祭壇祈禱', night: '在月光下冥想' } });
  P({ id: 'rider_kai', name: '騎士凱', icon: '🦅', role: 'quest', zone: 'sky_isles', x: 58, y: 38, factionId: 'sky_riders', dialogueId: 'dlg_rider_kai',
    desc: '天空騎士團的獅鷲騎士，笑容和雲一樣輕。', greeting: '雲海之上的風，今天很溫柔。',
    schedule: { day: '騎乘獅鷲巡邏群島', night: '在浮島營地休息' } });
  P({ id: 'innkeeper_rosa', name: '旅店老闆羅莎', icon: '👩', role: 'innkeeper', zone: 'kavalan_town', x: 46, y: 55, shopId: 'shop_inn_rosa', dialogueId: 'dlg_innkeeper_rosa',
    desc: '「金麥穗旅店」的老闆娘，湯品一流，消息靈通。', greeting: '歡迎來到金麥穗，餓了嗎？',
    schedule: { day: '在旅店招呼客人', night: '在櫃檯算帳' } });
  P({ id: 'guard_bram', name: '衛兵布拉姆', icon: '🛡️', role: 'guard', zone: 'kavalan_town', x: 38, y: 40, factionId: 'kavalan_council', dialogueId: 'dlg_guard_bram',
    desc: '鎮衛隊隊長，做事一板一眼，對鎮民卻格外照顧。', greeting: '鎮上治安良好，有事找我。',
    schedule: { day: '在鎮門站崗巡邏', night: '帶隊夜巡街道' } });
  P({ id: 'blacksmith_hilda', name: '鐵匠希爾達', icon: '⚒️', role: 'blacksmith', zone: 'kavalan_town', x: 60, y: 58, shopId: 'shop_hilda_forge', dialogueId: 'dlg_blacksmith_hilda',
    desc: '鎮上唯一的鐵匠，農具與武器都打得俐落，收徒嚴格。', greeting: '要買武器還是修農具？',
    schedule: { day: '在鐵匠鋪打鐵', night: '保養工具' } });
  P({ id: 'alchemist_fenn', name: '煉金術士芬恩', icon: '🧪', role: 'alchemist', zone: 'kavalan_town', x: 42, y: 64, shopId: 'shop_fenn_lab', dialogueId: 'dlg_alchemist_fenn',
    desc: '沉迷藥劑學的煉金術士，實驗室永遠冒著彩色煙霧。', greeting: '小心腳邊的瓶子，那瓶會爆炸。',
    schedule: { day: '在實驗室調配藥劑', night: '記錄實驗筆記' } });
  P({ id: 'bard_lute', name: '吟遊詩人魯特', icon: '🎵', role: 'bard', zone: 'kavalan_town', x: 52, y: 62, dialogueId: 'dlg_bard_lute',
    desc: '走遍大陸的吟遊詩人，歌裡藏著各地傳說。', greeting: '想聽一首歌嗎？新作的。',
    schedule: { day: '在市集廣場彈唱', night: '在旅店表演' } });
  P({ id: 'merchant_pip', name: '商人皮普', icon: '🧳', role: 'merchant', zone: 'harbor', x: 48, y: 56, shopId: 'shop_pip_goods', factionId: 'mist_harbor', dialogueId: 'dlg_merchant_pip',
    desc: '霧港商會的行商，貨車裝滿各地特產，討價還價是他的樂趣。', greeting: '看看貨吧，價格好商量。',
    schedule: { day: '在碼頭擺攤賣貨', night: '清點貨車存貨' } });
  P({ id: 'villager_nina', name: '村民妮娜', icon: '👧', role: 'villager', zone: 'kavalan_town', x: 56, y: 50, dialogueId: 'dlg_generic_villager',
    desc: '愛做蛋糕的年輕村民，夢想開一家甜點店。', greeting: '今天的蛋糕烤得特別好。',
    schedule: { day: '在家中烘焙', night: '研究新食譜' } });
  P({ id: 'miner_dain', name: '礦工戴恩', icon: '⛏️', role: 'villager', zone: 'copper_mine', x: 36, y: 62, factionId: 'copper_union', dialogueId: 'dlg_generic_villager',
    desc: '老實的礦工，最寶貝老婆做的便當。', greeting: '下礦前先吃飽，這是規矩。',
    schedule: { day: '在礦道深處採礦', night: '回家陪家人' } });
  P({ id: 'fisher_oma', name: '漁婦歐瑪', icon: '🎣', role: 'villager', zone: 'harbor', x: 66, y: 60, factionId: 'mist_harbor', dialogueId: 'dlg_generic_villager',
    desc: '在霧港捕魚六十年的奶奶，故事比漁網還長。', greeting: '今天的魚很新鮮喔。',
    schedule: { day: '在港邊補網捕魚', night: '在家中熬魚湯' } });
  P({ id: 'scholar_vesper', name: '學者薇絲珀', icon: '📚', role: 'quest', zone: 'kavalan_town', x: 44, y: 34, dialogueId: 'dlg_scholar_vesper',
    desc: '研究古代文字的學者，對橡木之心的起源著迷。', greeting: '你也對古代文字有興趣嗎？',
    schedule: { day: '在圖書館查閱古籍', night: '撰寫研究筆記' } });
  P({ id: 'cooper_hans', name: '製桶匠漢斯', icon: '🪵', role: 'villager', zone: 'oak_forest', x: 30, y: 66, factionId: 'oak_wardens', dialogueId: 'dlg_generic_villager',
    desc: '手藝精湛的製桶匠，只用倒下的老橡木，絕不砍活樹。', greeting: '好桶子要慢慢做，急不得。',
    schedule: { day: '在林邊工坊製桶', night: '保養刨刀' } });
  P({ id: 'apprentice_tom', name: '學徒湯姆', icon: '🧑‍🎓', role: 'villager', zone: 'mist_marsh', x: 50, y: 70, dialogueId: 'dlg_generic_villager',
    desc: '芬恩的學徒，好奇心旺盛，方向感卻很差。', greeting: '老師說我遲早會迷路……他說對了。',
    schedule: { day: '跟著芬恩學煉金', night: '背誦藥草圖鑑' } });
  P({ id: 'harbor_master', name: '港務官葛倫', icon: '⚓', role: 'guard', zone: 'harbor', x: 58, y: 42, factionId: 'mist_harbor', dialogueId: 'dlg_generic_guard',
    desc: '霧港港務官，記錄每一艘進出港的船。', greeting: '進港請登記，謝謝合作。',
    schedule: { day: '在港務所登記船隻', night: '巡視碼頭燈火' } });
  P({ id: 'trainer_garr', name: '訓練師蓋爾', icon: '🥋', role: 'trainer', zone: 'kavalan_town', x: 64, y: 44, trainerClass: 'warrior', dialogueId: 'dlg_trainer_garr',
    desc: '戰士訓練師，嗓門洪亮，相信汗水勝過天賦。', greeting: '站姿不對！重來！',
    schedule: { day: '在訓練場指導學員', night: '保養訓練器材' } });
  P({ id: 'trainer_mira', name: '訓練師米拉', icon: '🔮', role: 'trainer', zone: 'kavalan_town', x: 68, y: 52, trainerClass: 'mage', dialogueId: 'dlg_trainer_mira',
    desc: '法師訓練師，說話輕柔，法術卻精準無比。', greeting: '法力如水，先學會平靜。',
    schedule: { day: '在法師塔授課', night: '冥想修煉' } });
  P({ id: 'merchant_sana', name: '商人莎娜', icon: '🛍️', role: 'merchant', zone: 'kavalan_town', x: 54, y: 46, shopId: 'shop_sana_general', dialogueId: 'dlg_generic_merchant',
    desc: '雜貨商人，什麼都賣，價格公道。', greeting: '需要什麼？我這裡都有。',
    schedule: { day: '在市集擺攤', night: '整理貨架' } });
  P({ id: 'guard_lee', name: '衛兵李安', icon: '🗡️', role: 'guard', zone: 'barley_fields', x: 28, y: 44, factionId: 'kavalan_council', dialogueId: 'dlg_generic_guard',
    desc: '駐守平原哨站的年輕衛兵，認真負責。', greeting: '平原一帶交給我守護。',
    schedule: { day: '在哨站站崗', night: '巡邏田埂小路' } });
  P({ id: 'villager_otto', name: '村民奧托', icon: '👴', role: 'villager', zone: 'barley_fields', x: 40, y: 70, factionId: 'barley_guild', dialogueId: 'dlg_generic_villager',
    desc: '種了一輩子麥的老農，喜歡講古。', greeting: '今年的麥子啊，比去年好。',
    schedule: { day: '在田裡除草', night: '在門廊抽菸斗看星星' } });
  P({ id: 'villager_mina', name: '村民米娜', icon: '👩‍🦰', role: 'villager', zone: 'harbor', x: 44, y: 66, dialogueId: 'dlg_generic_villager',
    desc: '碼頭邊賣花的姑娘，笑容像海風一樣清爽。', greeting: '買束花吧，今天剛採的。',
    schedule: { day: '在碼頭賣花', night: '編織花環' } });
  P({ id: 'elder_yuna', name: '長老尤娜', icon: '👵', role: 'elder', zone: 'oak_forest', x: 52, y: 30, factionId: 'oak_wardens', dialogueId: 'dlg_generic_villager',
    desc: '守望者一族的長老，記得千年傳說的每個細節。', greeting: '坐下吧，孩子，聽我說個故事。',
    schedule: { day: '在古橡樹下講古', night: '在樹屋休息' } });
  P({ id: 'blacksmith_rook', name: '鐵匠魯克', icon: '🔨', role: 'blacksmith', zone: 'copper_mine', x: 56, y: 64, shopId: 'shop_rook_forge', factionId: 'copper_union', dialogueId: 'dlg_generic_merchant',
    desc: '礦坑邊的鐵匠，專修礦鎬與工具。', greeting: '鎬子鈍了？交給我。',
    schedule: { day: '修理礦工工具', night: '清點礦石存貨' } });
  P({ id: 'alchemist_pell', name: '煉金師佩爾', icon: '⚗️', role: 'alchemist', zone: 'mist_marsh', x: 38, y: 48, shopId: 'shop_pell_potions', dialogueId: 'dlg_generic_merchant',
    desc: '住在霧沼邊的煉金師，藥劑帶著沼澤的氣息。', greeting: '霧裡的藥草，藥效最好。',
    schedule: { day: '在沼澤邊採藥', night: '熬煮藥劑' } });
  P({ id: 'innkeeper_bodhi', name: '旅店老闆菩提', icon: '🏨', role: 'innkeeper', zone: 'harbor', x: 52, y: 70, shopId: 'shop_harbor_inn', dialogueId: 'dlg_generic_merchant',
    desc: '霧港旅店的老闆，接待往來水手，床鋪乾淨溫暖。', greeting: '出海前睡個好覺吧。',
    schedule: { day: '招呼住店客人', night: '在大廳守夜' } });
  P({ id: 'trainer_sora', name: '訓練師索拉', icon: '🏹', role: 'trainer', zone: 'oak_forest', x: 62, y: 40, trainerClass: 'ranger', dialogueId: 'dlg_generic_trainer',
    desc: '遊俠訓練師，箭術與追蹤都是頂尖。', greeting: '森林裡，眼睛要比箭快。',
    schedule: { day: '在林間訓練學員', night: '保養長弓' } });
  P({ id: 'trainer_vex', name: '訓練師維克斯', icon: '🗡️', role: 'trainer', zone: 'kavalan_town', x: 70, y: 60, trainerClass: 'rogue', dialogueId: 'dlg_generic_trainer',
    desc: '盜賊訓練師，行蹤成謎，只在影子裡現身。', greeting: '你發現我了？不錯。',
    schedule: { day: '在暗巷指導學員', night: '不知去向' } });
  P({ id: 'bard_mel', name: '吟遊詩人梅兒', icon: '🎻', role: 'bard', zone: 'harbor', x: 60, y: 66, dialogueId: 'dlg_generic_villager',
    desc: '拉小提琴的吟遊詩人，專唱水手的歌。', greeting: '想聽海的歌嗎？',
    schedule: { day: '在碼頭演奏', night: '在旅店表演' } });
  P({ id: 'merchant_ito', name: '商人伊藤', icon: '🍵', role: 'merchant', zone: 'snow_peak', x: 46, y: 36, shopId: 'shop_ito_tea', dialogueId: 'dlg_generic_merchant',
    desc: '雪峰山腳的茶商，熱茶是登山者的救星。', greeting: '喝杯熱茶再上山吧。',
    schedule: { day: '在茶攤招呼登山客', night: '烘焙茶葉' } });
  P({ id: 'guard_faye', name: '衛兵菲兒', icon: '🏹', role: 'guard', zone: 'sky_isles', x: 50, y: 46, factionId: 'sky_riders', dialogueId: 'dlg_generic_guard',
    desc: '天空群島的守衛，目光如鷹。', greeting: '雲海之上，一切正常。',
    schedule: { day: '在浮島邊緣站崗', night: '巡視風之橋' } });
  P({ id: 'fisher_jun', name: '漁夫阿俊', icon: '🐟', role: 'villager', zone: 'harbor', x: 70, y: 54, dialogueId: 'dlg_generic_villager',
    desc: '年輕漁夫，夢想釣到傳說中的金鱗魚。', greeting: '今天一定能釣到大魚！',
    schedule: { day: '出海捕魚', night: '修補漁網' } });
  P({ id: 'miner_sela', name: '礦工瑟拉', icon: '💎', role: 'villager', zone: 'copper_mine', x: 48, y: 72, factionId: 'copper_union', dialogueId: 'dlg_generic_villager',
    desc: '眼光精準的礦工，總能找到最好的礦脈。', greeting: '這條礦脈，亮得很。',
    schedule: { day: '在礦道探勘', night: '繪製礦脈圖' } });

  RPG.NPCS = NPCS;

  /* 依任務 giver 自動回填 NPC 的 quests 清單，保證兩邊一致。 */
  (function fillNpcQuests() {
    var ids = keysOf(QUESTS);
    for (var i = 0; i < ids.length; i++) {
      var q = QUESTS[ids[i]];
      var npc = NPCS[q.giver];
      if (npc && !contains(npc.quests, q.id)) npc.quests.push(q.id);
    }
  })();

  /* ---------------- 對話資料建構器 ---------------- */

  var DIALOGUES = {};

  function N(speaker, text, choices) {
    return { speaker: speaker, text: text, choices: choices || [] };
  }

  function C(text, next, condition, action) {
    return {
      text: text,
      next: next || 'end',
      condition: condition || null,
      action: action || null
    };
  }

  function condQuest(questId, status) {
    return { type: 'questStatus', questId: questId, status: status };
  }

  function condItem(itemId, count) {
    return { type: 'hasItem', itemId: itemId, count: count || 1 };
  }

  function condLevel(min) {
    return { type: 'level', min: min };
  }

  function condGold(min) {
    return { type: 'gold', min: min };
  }

  function condFlag(flag, value) {
    return { type: 'flag', flag: flag, value: value === undefined ? true : value };
  }

  function actAccept(questId) {
    return { type: 'acceptQuest', questId: questId };
  }

  function actTurnIn(questId) {
    return { type: 'turnInQuest', questId: questId };
  }

  function actShop(shopId) {
    return { type: 'openShop', shopId: shopId };
  }

  function actHeal(amount) {
    return { type: 'heal', amount: amount === undefined ? 'full' : amount };
  }

  function actFlag(flag, value) {
    return { type: 'setFlag', flag: flag, value: value === undefined ? true : value };
  }

  function actGive(itemId, qty) {
    return { type: 'giveItem', itemId: itemId, qty: qty || 1 };
  }

  function actLearn(skillId) {
    return { type: 'learnSkill', skillId: skillId };
  }

  function D(id, start, nodes) {
    DIALOGUES[id] = { id: id, start: start, nodes: nodes };
    return DIALOGUES[id];
  }

  /* 主線 NPC 對話樹：含任務狀態條件與接受／繳交動作。 */
  D('dlg_elder_tomas', 'start', {
    start: N('長老托瑪斯', '孩子，噶瑪蘭鎮歡迎你。麥田枯萎的事，你聽說了嗎？', [
      C('聽說了，我願意幫忙調查。', 'offer_m01', condQuest('m01', 'available'), actAccept('m01')),
      C('史萊姆清完了，牠們身上有黑灰。', 'turnin_m01', condQuest('m01', 'ready'), actTurnIn('m01')),
      C('橡木之心真的不見了嗎？', 'lore_heart', condQuest('m01', 'completed')),
      C('議會有什麼文書要送嗎？', 'offer_s22', condQuest('s22', 'available'), actAccept('s22')),
      C('鎮上有什麼新消息？', 'news'),
      C('告辭，長老。', 'end')
    ]),
    offer_m01: N('長老托瑪斯', '先去大麥平原驅散啃食麥根的史萊姆，看看土地出了什麼事。', [
      C('我這就出發。', 'end'),
      C('史萊姆在哪裡？', 'where_slime')
    ]),
    where_slime: N('長老托瑪斯', '鎮外東邊的大麥平原，田埂邊到處都是。小心，牠們最近很躁動。', [
      C('明白了。', 'end')
    ]),
    turnin_m01: N('長老托瑪斯', '黑灰……這是橡木被暗影侵蝕的痕跡。把樣本收集起來，帶去給農婦瑪爾塔。', [
      C('我去收集黑灰樣本。', 'offer_m02', condQuest('m02', 'available'), actAccept('m02')),
      C('先讓我休息一下。', 'end')
    ]),
    offer_m02: N('長老托瑪斯', '瑪爾塔在大麥平原，她懂土地勝過任何人。', [
      C('好，我出發了。', 'end')
    ]),
    lore_heart: N('長老托瑪斯', '橡木之心是森林的心臟，也是大陸生機的源頭。它失竊的那晚，滿月被黑雲遮住了。', [
      C('竊賊會是誰？', 'lore_thief'),
      C('我會把它找回來。', 'end', null, actFlag('heard_heart_lore'))
    ]),
    lore_thief: N('長老托瑪斯', '能打開林心封印的人，必然熟悉守望者的儀式……我不敢往下想。', [
      C('我會查清楚的。', 'end')
    ]),
    offer_s22: N('長老托瑪斯', '這份文書請親手交給霧港的萊拉船長，關係到港口防務。', [
      C('交給我吧。', 'end'),
      C('霧港怎麼走？', 'where_harbor')
    ]),
    where_harbor: N('長老托瑪斯', '沿著平原南邊的路走，聞到海風的味道就到了。', [
      C('謝謝長老。', 'end')
    ]),
    news: N('長老托瑪斯', '衛兵布拉姆在招募巡邏幫手，鐵匠希爾達缺礦石，旅店的羅莎缺柴火——鎮上到處都需要幫忙。', [
      C('我去看看。', 'end'),
      C('回到剛才的話題。', 'start')
    ])
  });

  D('dlg_farmer_marta', 'start', {
    start: N('農婦瑪爾塔', '麥穗金黃的日子，心情就好——可惜今年的麥子在哭。', [
      C('長老讓我把黑灰樣本交給妳。', 'turnin_m02', condQuest('m02', 'ready'), actTurnIn('m02')),
      C('田裡的野兔需要幫忙嗎？', 'offer_s01', condQuest('s01', 'available'), actAccept('s01')),
      C('豐收祭準備得如何？', 'offer_s18', condQuest('s18', 'available'), actAccept('s18')),
      C('今年的收成如何？', 'harvest'),
      C('告辭。', 'end')
    ]),
    turnin_m02: N('農婦瑪爾塔', '這灰裡有橡木的焦香……橡木之心被人動過了。去橡木森林找守望者希爾瓦，她守護林心祭壇。', [
      C('我去找希爾瓦。', 'offer_m03', condQuest('m03', 'available'), actAccept('m03')),
      C('先在田裡幫忙。', 'end')
    ]),
    offer_m03: N('農婦瑪爾塔', '森林的路不好走，小心眼睛發紅的野狼。', [
      C('放心吧。', 'end')
    ]),
    offer_s01: N('農婦瑪爾塔', '野兔啃新苗啃得兇，驅趕牠們，順便帶些胡蘿蔔回來。', [
      C('交給我。', 'end')
    ]),
    offer_s18: N('農婦瑪爾塔', '豐收祭的花環需要上好的麥穗，還要趕走偷吃的烏鴉。', [
      C('我來幫忙。', 'end')
    ]),
    harvest: N('農婦瑪爾塔', '自從黑灰出現，麥根就一天天枯下去。再這樣下去，今年要歉收了。', [
      C('我會找出原因的。', 'start'),
      C('告辭。', 'end')
    ])
  });

  D('dlg_warden_sylva', 'start', {
    start: N('守望者希爾瓦', '森林在看著你，旅人。你身上有麥田與黑灰的味道。', [
      C('瑪爾塔讓我來找妳，橡木之心出事了。', 'turnin_m03', condQuest('m03', 'ready'), actTurnIn('m03')),
      C('祭壇的腳印，我去調查。', 'offer_m04', condQuest('m04', 'available'), actAccept('m04')),
      C('暗影碎片查到了什麼？', 'turnin_m04', condQuest('m04', 'ready'), actTurnIn('m04')),
      C('我想接受守望者的試煉。', 'offer_s20', condQuest('s20', 'available'), actAccept('s20')),
      C('每日巡護交給我。', 'offer_d04', condQuest('d04', 'available'), actAccept('d04')),
      C('告辭。', 'end')
    ]),
    turnin_m03: N('守望者希爾瓦', '你聞到了嗎？林心的空氣是空的——橡木之心，不見了。祭壇封印是從內部被打開的。', [
      C('我去調查祭壇周邊。', 'offer_m04b', condQuest('m04', 'available'), actAccept('m04')),
      C('從內部？那是守望者自己人……', 'lore_insider')
    ]),
    offer_m04b: N('守望者希爾瓦', '收集暗影碎片，擊退被侵蝕的樹精。小心，森林在痛苦中會攻擊任何人。', [
      C('明白。', 'end')
    ]),
    offer_m04: N('守望者希爾瓦', '暗影碎片散落在祭壇周邊，樹精也被侵蝕了。拜託你。', [
      C('交給我。', 'end')
    ]),
    turnin_m04: N('守望者希爾瓦', '碎片上有銅礦的味道。帶去銅礦坑給工頭波林，他認得礦紋。', [
      C('我去銅礦坑。', 'offer_m05', condQuest('m05', 'available'), actAccept('m05')),
      C('先休整一下。', 'end')
    ]),
    offer_m05: N('守望者希爾瓦', '礦道裡有哥布林，先幫波林清理，他才有空幫你。', [
      C('好。', 'end')
    ]),
    lore_insider: N('守望者希爾瓦', '我不願相信……但證據指向熟悉儀式的人。先找到更多線索再說。', [
      C('我去調查。', 'start')
    ]),
    offer_s20: N('守望者希爾瓦', '試煉是擊敗野豬王，並在林心祭壇冥想。森林會判斷你的心。', [
      C('我接受試煉。', 'end')
    ]),
    offer_d04: N('守望者希爾瓦', '今天的野狼交給你了，森林謝謝你。', [
      C('出發。', 'end')
    ])
  });

  D('dlg_foreman_borin', 'start', {
    start: N('工頭波林', '礦坑裡小心落石，聽見沒？有什麼事？', [
      C('希爾瓦讓我把暗影碎片給你看。', 'turnin_m05', condQuest('m05', 'ready'), actTurnIn('m05')),
      C('坑底的封印門，我去查看。', 'offer_m06', condQuest('m06', 'available'), actAccept('m06')),
      C('封印門後只有船票存根。', 'turnin_m06', condQuest('m06', 'ready'), actTurnIn('m06')),
      C('升降機壞了？我來修。', 'offer_s27', condQuest('s27', 'available'), actAccept('s27')),
      C('每日礦道巡邏交給我。', 'offer_d03', condQuest('d03', 'available'), actAccept('d03')),
      C('告辭。', 'end')
    ]),
    turnin_m05: N('工頭波林', '這礦紋來自坑底最深處……那裡封著一扇不該打開的門，鑰匙碎成了三塊。', [
      C('我去坑底查看。', 'offer_m06b', condQuest('m06', 'available'), actAccept('m06')),
      C('門後藏著什麼？', 'lore_door')
    ]),
    offer_m06b: N('工頭波林', '收集銅鑰碎片，小心門口那尊會動的石像鬼。', [
      C('交給我。', 'end')
    ]),
    offer_m06: N('工頭波林', '銅鑰碎片散在坑底，石像鬼守著門。小心點。', [
      C('明白。', 'end')
    ]),
    turnin_m06: N('工頭波林', '霧港的船票存根？竊賊走水路逃了。去霧港找萊拉船長，她欠我一個人情。', [
      C('我去霧港。', 'offer_m07', condQuest('m07', 'available'), actAccept('m07')),
      C('先休息。', 'end')
    ]),
    offer_m07: N('工頭波林', '萊拉的船跑遍每個港口，她一定知道買票的人是誰。', [
      C('好。', 'end')
    ]),
    lore_door: N('工頭波林', '老礦工說，門後封著暗影教團的舊祭壇。誰知道呢，反正別亂開。', [
      C('我會小心的。', 'start')
    ]),
    offer_s27: N('工頭波林', '齒輪零件散在礦道裡，湊齊就能修升降機。', [
      C('交給我。', 'end')
    ]),
    offer_d03: N('工頭波林', '今天的礦道就靠你了。', [
      C('出發。', 'end')
    ])
  });

  D('dlg_captain_lyra', 'start', {
    start: N('船長萊拉', '海風正好，今天適合出航。你找我有事？', [
      C('波林讓我來問船票存根的事。', 'turnin_m07', condQuest('m07', 'ready'), actTurnIn('m07')),
      C('議會的文書交給妳。', 'turnin_s22', condQuest('s22', 'ready'), actTurnIn('s22')),
      C('每日港口防務交給我。', 'offer_d05', condQuest('d05', 'available'), actAccept('d05')),
      C('最近海上有什麼消息？', 'sea_news'),
      C('告辭，船長。', 'end')
    ]),
    turnin_m07: N('船長萊拉', '那張船票是去雪峰的。買票的人戴著橡木面具，身上有焦香。去雪峰找隱士伊凡，他在瞭望塔什麼都看得見。', [
      C('我去雪峰。', 'offer_m08', condQuest('m08', 'available'), actAccept('m08')),
      C('橡木面具……', 'lore_mask')
    ]),
    offer_m08: N('船長萊拉', '雪峰的風能把人吹成冰雕，帶上熱湯再上山。', [
      C('謝謝提醒。', 'end')
    ]),
    lore_mask: N('船長萊拉', '守望者儀式用的面具。買票的人，要嘛是守望者，要嘛想嫁禍守望者。', [
      C('我會查清楚。', 'start')
    ]),
    turnin_s22: N('船長萊拉', '文書收到，議會的安排我明白了。港口防務會加強。', [
      C('那就好。', 'end')
    ]),
    offer_d05: N('船長萊拉', '今天的港口交給你守，海盜別想靠近貨物。', [
      C('出發。', 'end')
    ]),
    sea_news: N('船長萊拉', '海盜最近特別活躍，霧也比往年濃。海上不太平啊。', [
      C('小心為上。', 'start'),
      C('告辭。', 'end')
    ])
  });

  D('dlg_hermit_ivan', 'start', {
    start: N('隱士伊凡', '雪峰很少有客人，進來烤烤火吧。你為什麼上山？', [
      C('萊拉說戴面具的人來過雪峰。', 'turnin_m08', condQuest('m08', 'ready'), actTurnIn('m08')),
      C('羅莎託我送一封信給你。', 'turnin_s13', condQuest('s13', 'ready'), actTurnIn('s13')),
      C('每日雪峰補給交給我。', 'offer_d06', condQuest('d06', 'available'), actAccept('d06')),
      C('你在瞭望塔看見了什麼？', 'watch'),
      C('告辭。', 'end')
    ]),
    turnin_m08: N('隱士伊凡', '面具人往熾焰洞窟去了，懷裡抱著發光的橡木心臟。他想用熔岩之火熔煉它！', [
      C('我立刻去熾焰洞窟。', 'offer_m09', condQuest('m09', 'available'), actAccept('m09')),
      C('熔煉橡木之心會怎樣？', 'lore_melt')
    ]),
    offer_m09: N('隱士伊凡', '阻止熔爐點火，去找鐵匠燼心求證。快，時間不多了。', [
      C('出發。', 'end')
    ]),
    lore_melt: N('隱士伊凡', '橡木之心的生機若被蒸餾成暗影原液，整片大陸都會枯萎。', [
      C('絕不能讓他得逞。', 'start')
    ]),
    turnin_s13: N('隱士伊凡', '羅莎的信……十年了，她還記得。謝謝你，年輕人。', [
      C('她一直在等你回信。', 'end', null, actFlag('ivan_got_letter'))
    ]),
    offer_d06: N('隱士伊凡', '雪絨草能保暖，瞭望塔需要補給。', [
      C('交給我。', 'end')
    ]),
    watch: N('隱士伊凡', '我看見麥田枯萎，看見霧氣倒灌，也看見一個戴面具的人抱著光走向南方。', [
      C('謝謝你告訴我。', 'start')
    ])
  });

  D('dlg_smith_ember', 'start', {
    start: N('鐵匠燼心', '爐火正旺，要打什麼？還是你為了熔爐的事來？', [
      C('熔爐的火種我熄滅了。', 'turnin_m09', condQuest('m09', 'ready'), actTurnIn('m09')),
      C('需要熔岩晶石嗎？我去採。', 'offer_s14', condQuest('s14', 'available'), actAccept('s14')),
      C('看看你的貨。', 'shop', null, actShop('shop_ember_forge')),
      C('告辭。', 'end')
    ]),
    turnin_m09: N('鐵匠燼心', '你來晚一步，熔爐是假的——真正的儀式在沉沒遺跡。去敲響遺跡之鐘，喚醒女祭司諾亞。', [
      C('我去沉沒遺跡。', 'offer_m10', condQuest('m10', 'available'), actAccept('m10')),
      C('假熔爐是為了引開追兵？', 'lore_decoy')
    ]),
    offer_m10: N('鐵匠燼心', '骷髏守衛不會讓你輕易靠近鐘樓，小心。', [
      C('明白。', 'end')
    ]),
    lore_decoy: N('鐵匠燼心', '面具人很狡猾。他讓所有人以為儀式在洞窟，自己卻去了遺跡。', [
      C('這次不會讓他逃了。', 'start')
    ]),
    offer_s14: N('鐵匠燼心', '熔岩晶石在洞窟深處，小心熔岩巨人。', [
      C('交給我。', 'end')
    ]),
    shop: N('鐵匠燼心', '武器都帶著熔岩的溫度，慢慢挑。', [
      C('謝謝。', 'end')
    ])
  });

  D('dlg_priestess_noa', 'start', {
    start: N('女祭司諾亞', '鐘聲喚醒了我……你是誰，孩子？', [
      C('我來追查橡木之心的竊賊。', 'turnin_m10', condQuest('m10', 'ready'), actTurnIn('m10')),
      C('每日遺跡清剿交給我。', 'offer_d07', condQuest('d07', 'available'), actAccept('d07')),
      C('月光祭壇的傳說是真的嗎？', 'offer_h01', condQuest('h01', 'available'), actAccept('h01')),
      C('請為我治療。', 'heal', null, actHeal('full')),
      C('告辭。', 'end')
    ]),
    turnin_m10: N('女祭司諾亞', '暗影蒸餾者的真名是摩拉格——曾經的守望者長老。他墮入暗影，想把橡木之心蒸餾成永生的原液。', [
      C('我該怎麼去暗影谷？', 'offer_m11', condQuest('m11', 'available'), actAccept('m11')),
      C('摩拉格……希爾瓦知道嗎？', 'lore_morag')
    ]),
    offer_m11: N('女祭司諾亞', '瘴氣封住了地面入口。你需要天空騎士團的獅鷲，去天空群島找騎士凱。', [
      C('我去天空群島。', 'end')
    ]),
    lore_morag: N('女祭司諾亞', '希爾瓦是摩拉格的弟子。真相會讓她心碎，但她必須知道。', [
      C('我會告訴她。', 'start', null, actFlag('knows_morag'))
    ]),
    offer_d07: N('女祭司諾亞', '讓亡者安息吧，孩子。', [
      C('出發。', 'end')
    ]),
    offer_h01: N('女祭司諾亞', '月圓之夜，獻上月光草，祭壇會低語古代的秘密。', [
      C('我試試看。', 'end')
    ]),
    heal: N('女祭司諾亞', '願橡木之心的光治癒你。', [
      C('謝謝妳。', 'end')
    ])
  });

  D('dlg_rider_kai', 'start', {
    start: N('騎士凱', '雲海之上的風，今天很溫柔。你來天空群島做什麼？', [
      C('我需要獅鷲飛越暗影谷的瘴氣。', 'turnin_m11', condQuest('m11', 'ready'), actTurnIn('m11')),
      C('天空郵件交給我送。', 'offer_s16', condQuest('s16', 'available'), actAccept('s16')),
      C('每日天空巡邏交給我。', 'offer_d10', condQuest('d10', 'available'), actAccept('d10')),
      C('獅鷲好相處嗎？', 'griffin'),
      C('告辭。', 'end')
    ]),
    turnin_m11: N('騎士凱', '獅鷲認可你了。我把你和希爾瓦送進暗影谷，瘴氣交給我們撕開。', [
      C('出發去暗影谷。', 'offer_m12', condQuest('m12', 'available'), actAccept('m12')),
      C('謝謝你，凱。', 'end')
    ]),
    offer_m12: N('騎士凱', '谷裡有暗影傀儡，護送希爾瓦到祭壇外圍。活著回來。', [
      C('一定。', 'end')
    ]),
    offer_s16: N('騎士凱', '郵件要送到三座浮島，小心鷹身女妖。', [
      C('交給我。', 'end')
    ]),
    offer_d10: N('騎士凱', '今天的雲海交給你巡邏。', [
      C('出發。', 'end')
    ]),
    griffin: N('騎士凱', '獅鷲只認可心地純粹的人。你通過了牠的考驗。', [
      C('榮幸之至。', 'start')
    ])
  });

  D('dlg_innkeeper_rosa', 'start', {
    start: N('旅店老闆羅莎', '歡迎來到金麥穗，餓了嗎？還是想住店？', [
      C('住一晚，恢復體力。', 'rest', condGold(10), actHeal('full')),
      C('柴火我帶來了。', 'turnin_s02', condQuest('s02', 'ready'), actTurnIn('s02')),
      C('招牌菜的食材交給我。', 'offer_s26', condQuest('s26', 'available'), actAccept('s26')),
      C('每日送信交給我。', 'offer_d09', condQuest('d09', 'available'), actAccept('d09')),
      C('看看菜單。', 'shop', null, actShop('shop_inn_rosa')),
      C('告辭。', 'end')
    ]),
    rest: N('旅店老闆羅莎', '房間在樓上，睡個好覺。', [
      C('謝謝。', 'end')
    ]),
    turnin_s02: N('旅店老闆羅莎', '壁爐燒起來了，今晚的湯我請你。', [
      C('太好了。', 'end')
    ]),
    offer_s26: N('旅店老闆羅莎', '招牌菜需要野豬肉與香草，去森林邊緣採集。', [
      C('交給我。', 'end')
    ]),
    offer_d09: N('旅店老闆羅莎', '今天的信件拜託你了。', [
      C('出發。', 'end')
    ]),
    shop: N('旅店老闆羅莎', '湯品與麵包都是現做的，慢慢挑。', [
      C('謝謝。', 'end')
    ])
  });

  D('dlg_guard_bram', 'start', {
    start: N('衛兵布拉姆', '鎮上治安良好，有事找我。', [
      C('我陪你巡邏鎮外道路。', 'offer_s03', condQuest('s03', 'available'), actAccept('s03')),
      C('暗影谷偵察交給我。', 'offer_s25', condQuest('s25', 'available'), actAccept('s25')),
      C('每日清理史萊姆交給我。', 'offer_d01', condQuest('d01', 'available'), actAccept('d01')),
      C('鎮外安全嗎？', 'safety'),
      C('告辭。', 'end')
    ]),
    offer_s03: N('衛兵布拉姆', '野狗群騷擾旅人，陪我走一趟城外。', [
      C('出發。', 'end')
    ]),
    offer_s25: N('衛兵布拉姆', '偵察暗影谷外圍，收集教團密信，別深入谷心。', [
      C('明白。', 'end')
    ]),
    offer_d01: N('衛兵布拉姆', '今天的平原就交給你了。', [
      C('出發。', 'end')
    ]),
    safety: N('衛兵布拉姆', '自從黑灰出現，野獸都躁動不安。出鎮小心點。', [
      C('謝謝提醒。', 'start')
    ])
  });

  D('dlg_blacksmith_hilda', 'start', {
    start: N('鐵匠希爾達', '要買武器還是修農具？', [
      C('銅礦石我帶來了。', 'turnin_s04', condQuest('s04', 'ready'), actTurnIn('s04')),
      C('我想學鍛造。', 'offer_s10', condQuest('s10', 'available'), actAccept('s10')),
      C('每日鍛造訂單交給我。', 'offer_d08', condQuest('d08', 'available'), actAccept('d08')),
      C('看看你的貨。', 'shop', null, actShop('shop_hilda_forge')),
      C('告辭。', 'end')
    ]),
    turnin_s04: N('鐵匠希爾達', '好礦石！這把小刀送你防身。', [
      C('謝謝。', 'end')
    ]),
    offer_s10: N('鐵匠希爾達', '先收集鐵礦石，再親手打造一把鐵劍。', [
      C('我試試看。', 'end')
    ]),
    offer_d08: N('鐵匠希爾達', '今天的訂單在這裡，別偷懶。', [
      C('出發。', 'end')
    ]),
    shop: N('鐵匠希爾達', '農具武器都有，慢慢挑。', [
      C('謝謝。', 'end')
    ])
  });

  D('dlg_alchemist_fenn', 'start', {
    start: N('煉金術士芬恩', '小心腳邊的瓶子，那瓶會爆炸。找我有事？', [
      C('月光草我帶來了。', 'turnin_s05', condQuest('s05', 'ready'), actTurnIn('s05')),
      C('我想學藥劑學。', 'offer_s11', condQuest('s11', 'available'), actAccept('s11')),
      C('你的學徒失蹤了？我去找。', 'offer_s21', condQuest('s21', 'available'), actAccept('s21')),
      C('每日採集草藥交給我。', 'offer_d02', condQuest('d02', 'available'), actAccept('d02')),
      C('看看藥劑。', 'shop', null, actShop('shop_fenn_lab')),
      C('告辭。', 'end')
    ]),
    turnin_s05: N('煉金術士芬恩', '完美的月光草！這瓶藥劑是你的酬勞。', [
      C('謝謝。', 'end')
    ]),
    offer_s11: N('煉金術士芬恩', '收集紅草與泉水，調配三瓶治療藥劑。耐心是第一課。', [
      C('我試試看。', 'end')
    ]),
    offer_s21: N('煉金術士芬恩', '湯姆去霧沼採藥就沒回來，拜託你找到他。', [
      C('交給我。', 'end')
    ]),
    offer_d02: N('煉金術士芬恩', '新鮮的月光草，越多越好。', [
      C('出發。', 'end')
    ]),
    shop: N('煉金術士芬恩', '藥劑都在架上，別搖晃瓶子。', [
      C('謝謝。', 'end')
    ])
  });

  D('dlg_bard_lute', 'start', {
    start: N('吟遊詩人魯特', '想聽一首歌嗎？新作的。', [
      C('琴弦的蜘蛛絲我帶來了。', 'turnin_s06', condQuest('s06', 'ready'), actTurnIn('s06')),
      C('陪你去霧港採風寫新歌。', 'offer_s28', condQuest('s28', 'available'), actAccept('s28')),
      C('唱一首橡木之心的歌。', 'song_heart', condFlag('heard_heart_lore')),
      C('告辭。', 'end')
    ]),
    turnin_s06: N('吟遊詩人魯特', '聽，這音色！今晚的歌為你而唱。', [
      C('期待。', 'end')
    ]),
    offer_s28: N('吟遊詩人魯特', '好歌需要好故事，去霧港聽水手們講古。', [
      C('出發。', 'end')
    ]),
    song_heart: N('吟遊詩人魯特', '「橡木之心在月下沉睡，守望者啊，你為何流淚……」這是古老的歌了。', [
      C('好聽。', 'end', null, actFlag('heard_heart_song'))
    ])
  });

  D('dlg_merchant_pip', 'start', {
    start: N('商人皮普', '看看貨吧，價格好商量。', [
      C('貨車陷在霧沼？我來幫忙。', 'offer_s07', condQuest('s07', 'available'), actAccept('s07')),
      C('看看你的貨。', 'shop', null, actShop('shop_pip_goods')),
      C('最近什麼貨好賣？', 'market'),
      C('告辭。', 'end')
    ]),
    offer_s07: N('商人皮普', '我的貨啊！幫我把貨搬出霧沼，酬勞好說。', [
      C('交給我。', 'end')
    ]),
    shop: N('商人皮普', '各地特產都有，慢慢挑。', [
      C('謝謝。', 'end')
    ]),
    market: N('商人皮普', '自從麥田枯萎，糧食價格漲了三成。唉，生意難做。', [
      C('希望早日恢復。', 'start')
    ])
  });

  D('dlg_scholar_vesper', 'start', {
    start: N('學者薇絲珀', '你也對古代文字有興趣嗎？', [
      C('遺跡拓片我帶來了。', 'turnin_s15', condQuest('s15', 'ready'), actTurnIn('s15')),
      C('龍棲高地的傳說，我去查證。', 'offer_s17', condQuest('s17', 'available'), actAccept('s17')),
      C('橡木之心的起源是什麼？', 'origin', condLevel(20)),
      C('告辭。', 'end')
    ]),
    turnin_s15: N('學者薇絲珀', '這文字……守望者一族守護橡木之心已千年。', [
      C('原來如此。', 'end')
    ]),
    offer_s17: N('學者薇絲珀', '龍鱗能證明傳說的真偽，拜託了。', [
      C('交給我。', 'end')
    ]),
    origin: N('學者薇絲珀', '傳說橡木之心是世界樹的第一顆種子，落地生根，化作森林的心臟。', [
      C('謝謝妳告訴我。', 'end', null, actFlag('knows_heart_origin'))
    ])
  });

  D('dlg_trainer_garr', 'start', {
    start: N('訓練師蓋爾', '站姿不對！重來！……喔，是你啊。', [
      C('我想接受訓練場挑戰。', 'offer_s23', condQuest('s23', 'available'), actAccept('s23')),
      C('教我戰士的技巧。', 'learn', condLevel(5), actLearn('power_strike')),
      C('告辭。', 'end')
    ]),
    offer_s23: N('訓練師蓋爾', '擊敗木人與陪練傀儡，證明你的基本功。', [
      C('來吧！', 'end')
    ]),
    learn: N('訓練師蓋爾', '強力打擊的要訣是腰馬合一。記住了嗎？', [
      C('記住了。', 'end')
    ])
  });

  D('dlg_trainer_mira', 'start', {
    start: N('訓練師米拉', '法力如水，先學會平靜。你來學法術嗎？', [
      C('冥想石我去遺跡收集。', 'offer_s24', condQuest('s24', 'available'), actAccept('s24')),
      C('教我法師的技巧。', 'learn', condLevel(5), actLearn('arcane_bolt')),
      C('請恢復我的法力。', 'heal', null, actHeal('full')),
      C('告辭。', 'end')
    ]),
    offer_s24: N('訓練師米拉', '冥想石在沉沒遺跡，小心石像守衛。', [
      C('交給我。', 'end')
    ]),
    learn: N('訓練師米拉', '奧術飛彈的要訣是專注。感受法力的流動。', [
      C('謝謝老師。', 'end')
    ]),
    heal: N('訓練師米拉', '閉上眼睛，感受法力如泉水般湧回。', [
      C('謝謝老師。', 'end')
    ])
  });

  D('dlg_generic_merchant', 'start', {
    start: N('商人', '需要什麼？我這裡都有，價格公道。', [
      C('看看貨。', 'shop', null, actShop('shop_general')),
      C('最近生意如何？', 'business'),
      C('告辭。', 'end')
    ]),
    shop: N('商人', '慢慢挑，有需要再叫我。', [
      C('謝謝。', 'end')
    ]),
    business: N('商人', '麥田枯萎後生意難做，希望橡木之心早日回來。', [
      C('會的。', 'start')
    ])
  });

  D('dlg_generic_villager', 'start', {
    start: N('村民', '今天天氣不錯，你是冒險者嗎？', [
      C('最近鎮上有什麼事？', 'news'),
      C('橡木之心的事你知道嗎？', 'heart'),
      C('告辭。', 'end')
    ]),
    news: N('村民', '麥田枯萎、野獸躁動，大家都盼著有人能解決。', [
      C('我會努力的。', 'start')
    ]),
    heart: N('村民', '聽說橡木之心被偷了，森林的心臟不見了，難怪土地在哭。', [
      C('我會把它找回來。', 'end')
    ])
  });

  D('dlg_generic_guard', 'start', {
    start: N('衛兵', '站住——喔，是冒險者啊。有什麼事？', [
      C('附近安全嗎？', 'safety'),
      C('告辭。', 'end')
    ]),
    safety: N('衛兵', '自從黑灰出現，野獸都躁動不安。出城小心點。', [
      C('謝謝提醒。', 'start')
    ])
  });

  D('dlg_generic_trainer', 'start', {
    start: N('訓練師', '想變強嗎？先證明你的決心。', [
      C('教我進階技巧。', 'learn', condLevel(10), actLearn('advanced_technique')),
      C('我還需要練習。', 'practice'),
      C('告辭。', 'end')
    ]),
    learn: N('訓練師', '進階技巧的要訣在於節奏。記住了嗎？', [
      C('記住了。', 'end')
    ]),
    practice: N('訓練師', '去訓練場練練基本功吧，汗水不會騙人。', [
      C('好。', 'end')
    ])
  });

  RPG.DIALOGUES = DIALOGUES;

  RPG.dialogueDef = function (dialogueId) {
    return has(DIALOGUES, dialogueId) ? DIALOGUES[dialogueId] : null;
  };

  RPG.npcDef = function (npcId) {
    return has(NPCS, npcId) ? NPCS[npcId] : null;
  };

/* ================================================================
任務日誌狀態機
狀態流轉：locked（前置未完成）→ available（可接）→ active
（進行中）→ ready（目標全滿，待繳交）→ completed（已完成）。
repeatable 任務完成後回到 available；每日任務另受每日上限約束。
================================================================ */

RPG.createQuestLog = function () {
return {
active: {},
completed: {},
failed: {},
trackedId: null,
daily: {},
questDefs: {},
flags: {},
stats: {
accepted: 0,
completed: 0,
abandoned: 0,
failed: 0,
xpEarned: 0,
goldEarned: 0
},
version: 1
};
};

function ensureLog(log) {
if (!isObj(log)) return RPG.createQuestLog();
if (!isObj(log.active)) log.active = {};
if (!isObj(log.completed)) log.completed = {};
if (!isObj(log.failed)) log.failed = {};
if (!isObj(log.daily)) log.daily = {};
if (!isObj(log.questDefs)) log.questDefs = {};
if (!isObj(log.flags)) log.flags = {};
if (!isObj(log.stats)) {
log.stats = { accepted: 0, completed: 0, abandoned: 0, failed: 0, xpEarned: 0, goldEarned: 0};
}
if (log.trackedId === undefined) log.trackedId = null;
return log;
}
RPG.ensureQuestLog = ensureLog;

/* 任務定義解析：先查日誌內嵌定義（每日生成任務），再查全域表。 */
function resolveQuest(log, questId) {
if (isObj(log) && isObj(log.questDefs) && has(log.questDefs, questId)) {
return log.questDefs[questId];
}
return RPG.questDef(questId);
}
RPG.resolveQuest = resolveQuest;

function objectiveProgress(entry, objective) {
if (!isObj(entry) ||!isObj(entry.objectives)) return 0;
return clamp(toInt(entry.objectives[objective.id], 0), 0, objective.count);
}

function isObjectiveDone(entry, objective) {
return objectiveProgress(entry, objective) >= objective.count;
}

function isQuestReady(log, questId) {
var def = resolveQuest(log, questId);
if (!def ||!isObj(log) ||!has(log.active, questId)) return false;
var entry = log.active[questId];
for (var i = 0; i < def.objectives.length; i++) {
if (!isObjectiveDone(entry, def.objectives[i])) return false;
}
return true;
}
RPG.isQuestReady = isQuestReady;

function prereqMet(log, def) {
if (!def ||!isArr(def.prereq)) return true;
for (var i = 0; i < def.prereq.length; i++) {
if (!has(log.completed, def.prereq[i])) return false;
}
return true;
}

function missingPrereq(log, def) {
var missing = [];
if (!def ||!isArr(def.prereq)) return missing;
for (var i = 0; i < def.prereq.length; i++) {
if (!has(log.completed, def.prereq[i])) missing.push(def.prereq[i]);
}
return missing;
}
RPG.missingPrereq = function (log, questId) {
log = ensureLog(log);
return missingPrereq(log, resolveQuest(log, questId));
};

RPG.questStatus = function (log, questId) {
log = ensureLog(log);
var def = resolveQuest(log, questId);
if (!def) return 'locked';
if (has(log.active, questId)) {
return isQuestReady(log, questId)? 'ready': 'active';
}
if (has(log.completed, questId) &&!def.repeatable) {
return 'completed';
}
if (!prereqMet(log, def)) return 'locked';
return 'available';
};

RPG.questStatusLabel = function (status) {
var labels = {
available: '可接取',
active: '進行中',
ready: '可繳交',
completed: '已完成',
locked: '未解鎖'
};
return labels[status] || String(status || '');
};

/* 每日任務記錄：log.daily[dateKey] = {accepted:[], completed:[]} */
function dailyRecord(log, dateKey, create) {
if (!isObj(log.daily)) log.daily = {};
if (!has(log.daily, dateKey)) {
if (!create) return { accepted: [], completed: []};
log.daily[dateKey] = { accepted: [], completed: []};
}
var rec = log.daily[dateKey];
if (!isArr(rec.accepted)) rec.accepted = [];
if (!isArr(rec.completed)) rec.completed = [];
return rec;
}

RPG.dailyAcceptedCount = function (log, date) {
log = ensureLog(log);
var rec = dailyRecord(log, RPG.dailyResetKey(date), false);
return rec.accepted.length;
};

RPG.dailyCompletedCount = function (log, date) {
log = ensureLog(log);
var rec = dailyRecord(log, RPG.dailyResetKey(date), false);
return rec.completed.length;
};

RPG.dailyRemaining = function (log, date) {
return Math.max(0, DAILY_LIMIT - RPG.dailyAcceptedCount(log, date));
};

function isDailyQuest(def) {
return!!def && def.type === 'daily';
}

RPG.canAcceptQuest = function (log, char, questId) {
log = ensureLog(log);
var def = resolveQuest(log, questId);
if (!def) {
return { ok: false, reason: '未知任務：' + questId};
}
if (has(log.active, questId)) {
return { ok: false, reason: '任務已在進行中：' + def.name};
}
if (has(log.completed, questId) &&!def.repeatable) {
return { ok: false, reason: '任務已完成：' + def.name};
}
var missing = missingPrereq(log, def);
if (missing.length > 0) {
var names = [];
for (var i = 0; i < missing.length; i++) {
var pre = resolveQuest(log, missing[i]);
names.push(pre? pre.name: missing[i]);
}
return { ok: false, reason: '前置任務未完成：' + names.join('、'), missing: missing};
}
var level = charLevel(char);
if (level < def.levelReq) {
return {
ok: false,
reason: '等級不足：需要 Lv.' + def.levelReq + '，目前 Lv.' + level,
levelReq: def.levelReq,
level: level
};
}
if (keysOf(log.active).length >= MAX_ACTIVE_QUESTS) {
return { ok: false, reason: '任務日誌已滿（上限 ' + MAX_ACTIVE_QUESTS + ' 個）'};
}
if (isDailyQuest(def)) {
var todayKey = RPG.dailyResetKey(new Date());
var rec = dailyRecord(log, todayKey, false);
if (contains(rec.completed, questId)) {
return { ok: false, reason: '今日已完成此每日任務，明日再來。'};
}
if (rec.accepted.length >= DAILY_LIMIT &&!contains(rec.accepted, questId)) {
return {
ok: false,
reason: '今日每日任務已達上限（' + DAILY_LIMIT + ' 個），明日重置。'
};
}
}
return { ok: true, reason: ''};
};

RPG.acceptQuest = function (log, char, questId) {
log = ensureLog(log);
var check = RPG.canAcceptQuest(log, char, questId);
if (!check.ok) return { ok: false, reason: check.reason};
var def = resolveQuest(log, questId);
var objectives = {};
for (var i = 0; i < def.objectives.length; i++) {
objectives[def.objectives[i].id] = 0;
}
log.active[questId] = {
objectives: objectives,
acceptedAt: nowMs(),
tracked: false,
lastUpdatedAt: nowMs()
};
/* 生成型任務（每日實例）把定義嵌入日誌，存檔後仍可解析。 */
if (!has(QUESTS, questId)) {
log.questDefs[questId] = clone(def);
}
if (isDailyQuest(def)) {
var rec = dailyRecord(log, RPG.dailyResetKey(new Date()), true);
if (!contains(rec.accepted, questId)) rec.accepted.push(questId);
}
if (has(log.failed, questId)) delete log.failed[questId];
log.stats.accepted += 1;
if (!log.trackedId) RPG.setTracked(log, questId);
return {
ok: true,
reason: '',
questId: questId,
quest: def,
acceptText: def.acceptText
};
};

RPG.abandonQuest = function (log, questId) {
log = ensureLog(log);
if (!has(log.active, questId)) {
return { ok: false, reason: '任務不在進行中，無法放棄。'};
}
var def = resolveQuest(log, questId);
if (def && def.type === 'main') {
return { ok: false, reason: '主線任務無法放棄：' + def.name};
}
delete log.active[questId];
if (log.trackedId === questId) {
log.trackedId = null;
var remaining = keysOf(log.active);
if (remaining.length > 0) RPG.setTracked(log, remaining[0]);
}
log.stats.abandoned += 1;
return { ok: true, reason: '', questId: questId};
};

RPG.failQuest = function (log, questId, reason) {
log = ensureLog(log);
if (!has(log.active, questId)) {
return { ok: false, reason: '任務不在進行中，無法標記失敗。'};
}
delete log.active[questId];
log.failed[questId] = { at: nowMs(), reason: str(reason, '任務失敗')};
if (log.trackedId === questId) log.trackedId = null;
log.stats.failed += 1;
return { ok: true, reason: '', questId: questId};
};

/* 事件型別與目標型別的對應：escort 目標可由 reach/escort 事件推進，
deliver 目標可由 deliver/talk 事件推進（把東西交到對方手上）。 */
var EVENT_OBJECTIVE_MAP = {
kill: ['kill'],
collect: ['collect'],
talk: ['talk', 'deliver'],
reach: ['reach', 'escort'],
deliver: ['deliver'],
use: ['use'],
craft: ['craft'],
escort: ['escort']
};

function eventMatchesObjective(event, objective) {
if (!event ||!objective) return false;
var types = EVENT_OBJECTIVE_MAP[event.type];
if (!types ||!contains(types, objective.type)) return false;
if (event.target!== objective.target) return false;
if (objective.zone && event.zone && event.zone!== objective.zone) return false;
return true;
}
RPG.eventMatchesObjective = eventMatchesObjective;

RPG.updateQuests = function (log, event) {
log = ensureLog(log);
var results = [];
if (!isObj(event) ||!event.type ||!event.target) return results;
var amount = Math.max(1, toInt(event.count, 1));
var activeIds = keysOf(log.active);
for (var i = 0; i < activeIds.length; i++) {
var questId = activeIds[i];
var def = resolveQuest(log, questId);
if (!def) continue;
var entry = log.active[questId];
if (!isObj(entry.objectives)) entry.objectives = {};
for (var j = 0; j < def.objectives.length; j++) {
var objective = def.objectives[j];
if (!eventMatchesObjective(event, objective)) continue;
var before = objectiveProgress(entry, objective);
if (before >= objective.count) continue;
var after = Math.min(objective.count, before + amount);
entry.objectives[objective.id] = after;
entry.lastUpdatedAt = nowMs();
results.push({
questId: questId,
questName: def.name,
objectiveId: objective.id,
objectiveDesc: objective.desc,
progress: after,
count: objective.count,
completed: after >= objective.count,
questReady: isQuestReady(log, questId)
});
}
}
return results;
};

/* 批次事件：一次處理多個事件並合併結果（例如戰鬥結算）。 */
RPG.updateQuestsBatch = function (log, events) {
var all = [];
if (!isArr(events)) return all;
for (var i = 0; i < events.length; i++) {
var part = RPG.updateQuests(log, events[i]);
for (var j = 0; j < part.length; j++) all.push(part[j]);
}
return all;
};

/* 直接設定某目標進度（除錯／劇情跳轉用），仍受上限夾限。 */
RPG.setObjectiveProgress = function (log, questId, objectiveId, value) {
log = ensureLog(log);
var def = resolveQuest(log, questId);
if (!def ||!has(log.active, questId)) {
return { ok: false, reason: '任務不在進行中。'};
}
for (var i = 0; i < def.objectives.length; i++) {
var objective = def.objectives[i];
if (objective.id === objectiveId) {
var v = clamp(toInt(value, 0), 0, objective.count);
log.active[questId].objectives[objectiveId] = v;
log.active[questId].lastUpdatedAt = nowMs();
return {
ok: true,
progress: v,
completed: v >= objective.count,
questReady: isQuestReady(log, questId)
};
}
}
return { ok: false, reason: '未知目標：' + objectiveId};
};

function applyRewards(log, char, def) {
var rewards = def.rewards || { xp: 0, gold: 0, items: [], skillPoints: 0};
var applied = {
xp: toInt(rewards.xp, 0),
gold: toInt(rewards.gold, 0),
items: clone(rewards.items || []),
skillPoints: toInt(rewards.skillPoints, 0),
levelUps: 0,
reputation: []
};
if (isObj(char)) {
var xpResult = RPG.grantXp(char, applied.xp);
applied.levelUps = xpResult.levelUps;
RPG.grantGold(char, applied.gold);
for (var i = 0; i < applied.items.length; i++) {
RPG.giveItemTo(char, applied.items[i].itemId, applied.items[i].qty);
}
if (applied.skillPoints > 0) {
if (!isNum(char.skillPoints)) char.skillPoints = 0;
char.skillPoints += applied.skillPoints;
}
if (isObj(rewards.reputation)) {
if (!isObj(char.reputation)) char.reputation = RPG.createReputation();
var factionIds = keysOf(rewards.reputation);
for (var j = 0; j < factionIds.length; j++) {
var repResult = RPG.addReputation(
char.reputation, factionIds[j], rewards.reputation[factionIds[j]]);
applied.reputation.push(repResult);
}
}
}
log.stats.xpEarned += applied.xp;
log.stats.goldEarned += applied.gold;
return applied;
}

RPG.turnInQuest = function (log, char, questId) {
log = ensureLog(log);
var def = resolveQuest(log, questId);
if (!def) {
return { ok: false, reason: '未知任務：' + questId, rewards: null};
}
if (!has(log.active, questId)) {
return { ok: false, reason: '任務不在進行中：' + def.name, rewards: null};
}
if (!isQuestReady(log, questId)) {
return {
ok: false,
reason: '任務目標尚未完成：' + def.name,
rewards: null,
progress: RPG.questProgressText(log, questId)
};
}
var applied = applyRewards(log, char, def);
delete log.active[questId];
log.completed[questId] = nowMs();
if (has(log.failed, questId)) delete log.failed[questId];
if (isDailyQuest(def)) {
var rec = dailyRecord(log, RPG.dailyResetKey(new Date()), true);
if (!contains(rec.completed, questId)) rec.completed.push(questId);
}
log.stats.completed += 1;
var unlocked = [];
if (def.chainNext) {
var next = resolveQuest(log, def.chainNext);
if (next) unlocked.push(next.id);
}
var dependents = RPG.questDependents(questId);
for (var i = 0; i < dependents.length; i++) {
if (RPG.questStatus(log, dependents[i].id) === 'available' &&
!contains(unlocked, dependents[i].id)) {
unlocked.push(dependents[i].id);
}
}
if (log.trackedId === questId) {
log.trackedId = null;
if (def.chainNext && RPG.canAcceptQuest(log, char, def.chainNext).ok) {
/* 不自動接取，但若已接取則追蹤之。 */
}
var remaining = keysOf(log.active);
if (remaining.length > 0) RPG.setTracked(log, remaining[0]);
}
return {
ok: true,
reason: '',
questId: questId,
quest: def,
rewards: applied,
completeText: def.completeText,
chainNext: def.chainNext || null,
unlocked: unlocked
};
};

/* ---------------- 追蹤 ---------------- */

RPG.setTracked = function (log, questId) {
log = ensureLog(log);
var ids = keysOf(log.active);
for (var i = 0; i < ids.length; i++) {
log.active[ids[i]].tracked = ids[i] === questId;
}
log.trackedId = questId && has(log.active, questId)? questId: null;
return log.trackedId;
};

RPG.trackedQuest = function (log) {
log = ensureLog(log);
if (log.trackedId && has(log.active, log.trackedId)) return log.trackedId;
var ids = keysOf(log.active);
for (var i = 0; i < ids.length; i++) {
if (log.active[ids[i]].tracked) {
log.trackedId = ids[i];
return ids[i];
}
}
return null;
};

RPG.trackedQuestDef = function (log) {
var id = RPG.trackedQuest(log);
return id? resolveQuest(log, id): null;
};

RPG.cycleTracked = function (log) {
log = ensureLog(log);
var ids = keysOf(log.active);
if (ids.length === 0) return null;
var current = RPG.trackedQuest(log);
var idx = ids.indexOf(current);
var next = ids[(idx + 1) % ids.length];
return RPG.setTracked(log, next);
};

/* ---------------- 查詢與列表 ---------------- */

function questSortKey(def) {
var typeOrder = { main: 0, side: 1, daily: 2, hidden: 3};
return (typeOrder[def.type] || 9) * 1000 + def.levelReq;
}

RPG.availableQuests = function (log, char, zone) {
log = ensureLog(log);
var out = [];
var ids = keysOf(QUESTS);
for (var i = 0; i < ids.length; i++) {
var def = QUESTS[ids[i]];
if (zone && def.zone!== zone) continue;
if (def.type === 'hidden') continue;
if (RPG.canAcceptQuest(log, char, def.id).ok) out.push(def);
}
var genIds = keysOf(GENERATED_QUESTS);
for (var j = 0; j < genIds.length; j++) {
var gen = GENERATED_QUESTS[genIds[j]];
if (zone && gen.zone!== zone) continue;
if (RPG.canAcceptQuest(log, char, gen.id).ok) out.push(gen);
}
out.sort(function (a, b) {
var d = questSortKey(a) - questSortKey(b);
return d!== 0? d: compareStr(a.id, b.id);
});
return out;
};

RPG.activeQuestList = function (log) {
log = ensureLog(log);
var out = [];
var ids = keysOf(log.active);
for (var i = 0; i < ids.length; i++) {
var questId = ids[i];
var def = resolveQuest(log, questId);
if (!def) continue;
var entry = log.active[questId];
var objectives = [];
var doneCount = 0;
for (var j = 0; j < def.objectives.length; j++) {
var objective = def.objectives[j];
var progress = objectiveProgress(entry, objective);
var done = progress >= objective.count;
if (done) doneCount += 1;
objectives.push({
id: objective.id,
type: objective.type,
target: objective.target,
desc: objective.desc,
zone: objective.zone || def.zone,
progress: progress,
count: objective.count,
done: done
});
}
out.push({
questId: questId,
quest: def,
name: def.name,
type: def.type,
zone: def.zone,
levelReq: def.levelReq,
tracked:!!entry.tracked || log.trackedId === questId,
ready: isQuestReady(log, questId),
acceptedAt: entry.acceptedAt || null,
objectives: objectives,
progressRatio: def.objectives.length? doneCount / def.objectives.length: 1
});
}
out.sort(function (a, b) {
if (a.tracked!== b.tracked) return a.tracked? -1: 1;
if (a.ready!== b.ready) return a.ready? -1: 1;
return questSortKey(a.quest) - questSortKey(b.quest);
});
return out;
};

RPG.readyQuestList = function (log) {
var list = RPG.activeQuestList(log);
var out = [];
for (var i = 0; i < list.length; i++) {
if (list[i].ready) out.push(list[i]);
}
return out;
};

RPG.completedQuestList = function (log) {
log = ensureLog(log);
var out = [];
var ids = keysOf(log.completed);
for (var i = 0; i < ids.length; i++) {
var def = resolveQuest(log, ids[i]);
out.push({
questId: ids[i],
quest: def,
name: def? def.name: ids[i],
type: def? def.type: 'side',
completedAt: log.completed[ids[i]]
});
}
out.sort(function (a, b) { return b.completedAt - a.completedAt;});
return out;
};

RPG.questProgressText = function (log, questId) {
log = ensureLog(log);
var def = resolveQuest(log, questId);
if (!def) return [];
var lines = [];
var entry = has(log.active, questId)? log.active[questId]: null;
var completed = has(log.completed, questId) &&!entry;
for (var i = 0; i < def.objectives.length; i++) {
var objective = def.objectives[i];
var progress;
if (entry) progress = objectiveProgress(entry, objective);
else if (completed) progress = objective.count;
else progress = 0;
var mark = progress >= objective.count? '✓ ': '・';
lines.push(mark + objective.desc + '（' + progress + '/' + objective.count + '）');
}
return lines;
};

RPG.questProgressRatio = function (log, questId) {
log = ensureLog(log);
var def = resolveQuest(log, questId);
if (!def || def.objectives.length === 0) return 0;
if (!has(log.active, questId)) {
return has(log.completed, questId)? 1: 0;
}
var entry = log.active[questId];
var sum = 0;
for (var i = 0; i < def.objectives.length; i++) {
var objective = def.objectives[i];
sum += objectiveProgress(entry, objective) / objective.count;
}
return clamp(sum / def.objectives.length, 0, 1);
};

RPG.questSummaryText = function (log, questId) {
log = ensureLog(log);
var def = resolveQuest(log, questId);
if (!def) return '';
var status = RPG.questStatus(log, questId);
var lines = [];
lines.push('' + def.name +
'（Lv.' + def.levelReq + '・' + RPG.zoneName(def.zone) + '・' +
RPG.questStatusLabel(status) + '）');
lines.push(def.desc);
var progress = RPG.questProgressText(log, questId);
for (var i = 0; i < progress.length; i++) lines.push(progress[i]);
lines.push('獎勵：經驗 ' + formatInt(def.rewards.xp) +
'、金幣 ' + formatInt(def.rewards.gold) +
(def.rewards.skillPoints? '、技能點 ' + def.rewards.skillPoints: ''));
return lines.join('\n');
};

RPG.recommendedQuests = function (log, char, limit) {
limit = Math.max(1, toInt(limit, 5));
var level = charLevel(char);
var available = RPG.availableQuests(log, char);
var scored = [];
for (var i = 0; i < available.length; i++) {
var def = available[i];
var score = 0;
if (def.type === 'main') score += 100;
if (def.type === 'daily') score += 40;
score -= Math.abs(def.levelReq - level) * 4;
score += Math.min(30, def.rewards.xp / 50);
scored.push({ quest: def, score: score});
}
scored.sort(function (a, b) { return b.score - a.score;});
var out = [];
for (var j = 0; j < scored.length && j < limit; j++) out.push(scored[j].quest);
return out;
};

RPG.questLogStats = function (log) {
log = ensureLog(log);
var byType = { main: 0, side: 0, daily: 0, hidden: 0};
var completedIds = keysOf(log.completed);
for (var i = 0; i < completedIds.length; i++) {
var def = resolveQuest(log, completedIds[i]);
if (def && byType[def.type]!== undefined) byType[def.type] += 1;
}
var mainChain = RPG.mainChain();
var mainDone = 0;
for (var j = 0; j < mainChain.length; j++) {
if (has(log.completed, mainChain[j].id)) mainDone += 1;
}
return {
active: keysOf(log.active).length,
ready: RPG.readyQuestList(log).length,
completed: completedIds.length,
failed: keysOf(log.failed).length,
completedByType: byType,
mainChainDone: mainDone,
mainChainTotal: mainChain.length,
mainChainRatio: mainChain.length? mainDone / mainChain.length: 0,
totalQuests: keysOf(QUESTS).length,
completionRatio: keysOf(QUESTS).length
? completedIds.length / keysOf(QUESTS).length: 0,
xpEarned: log.stats.xpEarned,
goldEarned: log.stats.goldEarned,
accepted: log.stats.accepted,
abandoned: log.stats.abandoned
};
};

RPG.groupActiveByZone = function (log) {
var list = RPG.activeQuestList(log);
var groups = {};
for (var i = 0; i < list.length; i++) {
var zone = list[i].zone;
if (!groups[zone]) groups[zone] = [];
groups[zone].push(list[i]);
}
return groups;
};

RPG.groupActiveByType = function (log) {
var list = RPG.activeQuestList(log);
var groups = { main: [], side: [], daily: [], hidden: []};
for (var i = 0; i < list.length; i++) {
if (!groups[list[i].type]) groups[list[i].type] = [];
groups[list[i].type].push(list[i]);
}
return groups;
};

/* 序列化：只保留可 JSON 化的狀態，讀回時做完整性修復。 */
RPG.serializeQuestLog = function (log) {
log = ensureLog(log);
return JSON.stringify({
active: log.active,
completed: log.completed,
failed: log.failed,
trackedId: log.trackedId,
daily: log.daily,
questDefs: log.questDefs,
flags: log.flags,
stats: log.stats,
version: 1
});
};

RPG.deserializeQuestLog = function (data) {
var log = RPG.createQuestLog();
var parsed = data;
if (isStr(data)) {
try { parsed = JSON.parse(data);} catch (e) { return log;}
}
if (!isObj(parsed)) return log;
if (isObj(parsed.questDefs)) log.questDefs = clone(parsed.questDefs);
if (isObj(parsed.completed)) {
var cIds = keysOf(parsed.completed);
for (var i = 0; i < cIds.length; i++) {
log.completed[cIds[i]] = toNum(parsed.completed[cIds[i]], nowMs());
}
}
if (isObj(parsed.failed)) log.failed = clone(parsed.failed);
if (isObj(parsed.daily)) log.daily = clone(parsed.daily);
if (isObj(parsed.flags)) log.flags = clone(parsed.flags);
if (isObj(parsed.stats)) {
var statKeys = keysOf(log.stats);
for (var s = 0; s < statKeys.length; s++) {
log.stats[statKeys[s]] = toInt(parsed.stats[statKeys[s]], 0);
}
}
if (isObj(parsed.active)) {
var aIds = keysOf(parsed.active);
for (var j = 0; j < aIds.length; j++) {
var questId = aIds[j];
var def = resolveQuest(log, questId);
if (!def) continue;
var saved = parsed.active[questId] || {};
var objectives = {};
for (var k = 0; k < def.objectives.length; k++) {
var objective = def.objectives[k];
var savedValue = isObj(saved.objectives)? saved.objectives[objective.id]: 0;
objectives[objective.id] = clamp(toInt(savedValue, 0), 0, objective.count);
}
log.active[questId] = {
objectives: objectives,
acceptedAt: toNum(saved.acceptedAt, nowMs()),
tracked:!!saved.tracked,
lastUpdatedAt: toNum(saved.lastUpdatedAt, nowMs())
};
}
}
if (parsed.trackedId && has(log.active, parsed.trackedId)) {
RPG.setTracked(log, parsed.trackedId);
} else {
var remaining = keysOf(log.active);
if (remaining.length > 0) RPG.setTracked(log, remaining[0]);
}
return log;
};

  /* ================================================================
     每日任務系統
     以日期字串為種子確定性抽選模板並依角色等級縮放目標與獎勵；
     同一天、同等級必然得到同一組每日任務（可重現、可測試）。
     ================================================================ */

  RPG.dailyResetKey = function (date) {
    var d;
    if (date === undefined || date === null) {
      d = new Date();
    } else if (date instanceof Date) {
      d = date;
    } else if (typeof date === 'number') {
      d = new Date(date);
    } else if (isStr(date)) {
      var m = date.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
      if (m) {
        return m[1] + '-' + pad2(toInt(m[2], 1)) + '-' + pad2(toInt(m[3], 1));
      }
      d = new Date(date);
      if (isNaN(d.getTime())) return RPG.dailyResetKey(new Date());
    } else {
      d = new Date();
    }
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  };

  RPG.nextDailyReset = function (date) {
    var d = date instanceof Date ? new Date(date.getTime()) : new Date();
    d.setHours(24, 0, 0, 0);
    return d;
  };

  RPG.timeUntilDailyReset = function (date) {
    var now = date instanceof Date ? date : new Date();
    var next = RPG.nextDailyReset(now);
    var ms = Math.max(0, next.getTime() - now.getTime());
    var totalMinutes = Math.floor(ms / 60000);
    return {
      ms: ms,
      hours: Math.floor(totalMinutes / 60),
      minutes: totalMinutes % 60,
      text: Math.floor(totalMinutes / 60) + ' 小時 ' + (totalMinutes % 60) + ' 分鐘'
    };
  };

  function dailyTemplates() {
    return RPG.questsByType('daily');
  }
  RPG.dailyTemplates = dailyTemplates;

  /* 等級縮放：目標數量與獎勵隨等級成長，但設有上下限避免失衡。 */
  function scaleDailyTemplate(template, dateKey, charLevelValue, rng) {
    var level = clampInt(charLevelValue, 1, 60);
    var levelDelta = level - template.levelReq;
    var countScale = clamp(1 + levelDelta * 0.04, 0.7, 2.2);
    var rewardScale = clamp(1 + levelDelta * 0.09, 0.6, 4.5);
    var jitter = 0.9 + rng.next() * 0.2;
    var objectives = [];
    for (var i = 0; i < template.objectives.length; i++) {
      var o = template.objectives[i];
      var scaledCount = o.count;
      if (o.type === 'kill' || o.type === 'collect' || o.type === 'craft') {
        scaledCount = Math.max(1, Math.round(o.count * countScale * jitter));
      }
      var copy = {
        id: o.id,
        type: o.type,
        target: o.target,
        count: scaledCount,
        desc: o.desc
      };
      if (o.zone) copy.zone = o.zone;
      objectives.push(copy);
    }
    var items = [];
    for (var j = 0; j < template.rewards.items.length; j++) {
      items.push(clone(template.rewards.items[j]));
    }
    var instance = {
      id: 'daily_' + dateKey.replace(/-/g, '') + '_' + template.id,
      templateId: template.id,
      dateKey: dateKey,
      name: template.name,
      type: 'daily',
      giver: template.giver,
      turnIn: template.turnIn,
      zone: template.zone,
      levelReq: Math.max(1, Math.min(level, template.levelReq)),
      prereq: [],
      desc: template.desc + '（' + dateKey + ' 每日任務，依你的等級縮放。）',
      acceptText: template.acceptText,
      progressText: template.progressText,
      completeText: template.completeText,
      objectives: objectives,
      rewards: {
        xp: Math.round(template.rewards.xp * rewardScale),
        gold: Math.round(template.rewards.gold * rewardScale),
        items: items,
        skillPoints: template.rewards.skillPoints || 0
      },
      repeatable: true,
      chainNext: null
    };
    if (template.factionId) instance.factionId = template.factionId;
    return instance;
  }

  RPG.generateDailies = function (dateSeed, charLevelValue) {
    var dateKey;
    if (isStr(dateSeed) || typeof dateSeed === 'number' || dateSeed instanceof Date) {
      dateKey = RPG.dailyResetKey(dateSeed);
    } else {
      dateKey = RPG.dailyResetKey(new Date());
    }
    var level = clampInt(toInt(charLevelValue, 1), 1, 60);
    var templates = dailyTemplates();
    var rng = makeRng('kavalan-daily|' + dateKey + '|lv' + level);
    var shuffled = rng.shuffle(templates);
    var count = Math.min(DAILY_OFFER_COUNT, shuffled.length);
    var out = [];
    for (var i = 0; i < count; i++) {
      var instance = scaleDailyTemplate(shuffled[i], dateKey, level, rng);
      GENERATED_QUESTS[instance.id] = clone(instance);
      out.push(instance);
    }
    out.sort(function (a, b) { return compareStr(a.id, b.id); });
    return out;
  };

  /* 依日期種子預覽明日每日任務（不註冊到生成表以外的副作用）。 */
  RPG.previewDailies = function (date, charLevelValue) {
    var d = date instanceof Date ? new Date(date.getTime()) : new Date();
    d.setDate(d.getDate() + 1);
    return RPG.generateDailies(RPG.dailyResetKey(d), charLevelValue);
  };

  RPG.isDailyInstance = function (questId) {
    return isStr(questId) && questId.indexOf('daily_') === 0;
  };

  RPG.dailyInstanceDate = function (questId) {
    if (!RPG.isDailyInstance(questId)) return null;
    var m = questId.match(/^daily_(\d{4})(\d{2})(\d{2})_/);
    if (!m) return null;
    return m[1] + '-' + m[2] + '-' + m[3];
  };

  /* 清理過期的每日記錄與生成定義，避免日誌無限膨脹。 */
  RPG.pruneDailyRecords = function (log, keepDays) {
    log = ensureLog(log);
    keepDays = Math.max(1, toInt(keepDays, 7));
    var cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - keepDays);
    var cutoffKey = RPG.dailyResetKey(cutoff);
    var removed = 0;
    var keys = keysOf(log.daily);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i] < cutoffKey) {
        delete log.daily[keys[i]];
        removed += 1;
      }
    }
    var genIds = keysOf(GENERATED_QUESTS);
    for (var j = 0; j < genIds.length; j++) {
      var dateKey = RPG.dailyInstanceDate(genIds[j]);
      if (dateKey && dateKey < cutoffKey && !has(log.active, genIds[j])) {
        delete GENERATED_QUESTS[genIds[j]];
      }
    }
    return removed;
  };

  /* ================================================================
     NPC 查詢與互動輔助
     ================================================================ */

  RPG.npcsInZone = function (zoneId) {
    var out = [];
    var ids = keysOf(NPCS);
    for (var i = 0; i < ids.length; i++) {
      if (NPCS[ids[i]].zone === zoneId) out.push(NPCS[ids[i]]);
    }
    out.sort(function (a, b) { return compareStr(a.name, b.name); });
    return out;
  };

  RPG.npcsByRole = function (role) {
    var out = [];
    var ids = keysOf(NPCS);
    for (var i = 0; i < ids.length; i++) {
      if (NPCS[ids[i]].role === role) out.push(NPCS[ids[i]]);
    }
    return out;
  };

  RPG.questsFromNpc = function (npcId) {
    var npc = RPG.npcDef(npcId);
    var out = [];
    if (npc) {
      for (var i = 0; i < npc.quests.length; i++) {
        var def = RPG.questDef(npc.quests[i]);
        if (def) out.push(def);
      }
      return out;
    }
    var ids = keysOf(QUESTS);
    for (var j = 0; j < ids.length; j++) {
      if (QUESTS[ids[j]].giver === npcId) out.push(QUESTS[ids[j]]);
    }
    return out;
  };

  RPG.questsTurnInToNpc = function (npcId) {
    var out = [];
    var ids = keysOf(QUESTS);
    for (var i = 0; i < ids.length; i++) {
      if (QUESTS[ids[i]].turnIn === npcId) out.push(QUESTS[ids[i]]);
    }
    return out;
  };

  /* NPC 頭頂標記：可繳交（?）優先於可接取（!），主線用金色標記。 */
  RPG.npcQuestMarker = function (log, char, npcId) {
    log = ensureLog(log);
    var turnIns = RPG.questsTurnInToNpc(npcId);
    var i;
    for (i = 0; i < turnIns.length; i++) {
      if (RPG.questStatus(log, turnIns[i].id) === 'ready') {
        return { marker: '?', kind: 'ready', questId: turnIns[i].id,
          main: turnIns[i].type === 'main' };
      }
    }
    var offered = RPG.questsFromNpc(npcId);
    for (i = 0; i < offered.length; i++) {
      if (offered[i].type === 'hidden') continue;
      if (RPG.canAcceptQuest(log, char, offered[i].id).ok) {
        return { marker: '!', kind: 'available', questId: offered[i].id,
          main: offered[i].type === 'main' };
      }
    }
    for (i = 0; i < offered.length; i++) {
      if (RPG.questStatus(log, offered[i].id) === 'active') {
        return { marker: '…', kind: 'active', questId: offered[i].id,
          main: offered[i].type === 'main' };
      }
    }
    return null;
  };

  RPG.npcMarkersInZone = function (log, char, zoneId) {
    var npcs = RPG.npcsInZone(zoneId);
    var out = [];
    for (var i = 0; i < npcs.length; i++) {
      var marker = RPG.npcQuestMarker(log, char, npcs[i].id);
      if (marker) {
        out.push({ npc: npcs[i], marker: marker.marker, kind: marker.kind,
          questId: marker.questId, main: marker.main });
      }
    }
    return out;
  };

  function isNightHour(hour) {
    hour = toInt(hour, 12);
    return hour >= 19 || hour < 6;
  }
  RPG.isNightHour = isNightHour;

  RPG.npcScheduleText = function (npcId, hour) {
    var npc = RPG.npcDef(npcId);
    if (!npc) return '';
    var h = hour === undefined ? new Date().getHours() : toInt(hour, 12);
    return isNightHour(h) ? npc.schedule.night : npc.schedule.day;
  };

  RPG.npcGreeting = function (npcId, context) {
    var npc = RPG.npcDef(npcId);
    if (!npc) return '';
    context = isObj(context) ? context : {};
    var base = npc.greeting || ('你好，我是' + npc.name + '。');
    if (context.char && npc.factionId && isObj(context.char.reputation)) {
      var tier = RPG.reputationTier(
        RPG.getReputation(context.char.reputation, npc.factionId));
      if (tier === '崇拜' || tier === '崇敬') {
        return base + ' 能見到你真是榮幸，英雄。';
      }
      if (tier === '仇恨' || tier === '敵對') {
        return '……你來做什麼？我們不歡迎你。';
      }
      if (tier === '友善' || tier === '尊敬') {
        return base + ' 見到你真好，朋友。';
      }
    }
    if (context.log) {
      var marker = RPG.npcQuestMarker(context.log, context.char, npcId);
      if (marker && marker.kind === 'ready') {
        return base + ' 你回來了！任務完成了嗎？';
      }
      if (marker && marker.kind === 'available') {
        return base + ' 我正好有事想拜託你。';
      }
    }
    return base;
  };

  RPG.searchNpcs = function (keyword) {
    keyword = str(keyword, '').toLowerCase();
    if (!keyword) return valuesOf(NPCS);
    var out = [];
    var ids = keysOf(NPCS);
    for (var i = 0; i < ids.length; i++) {
      var npc = NPCS[ids[i]];
      var hay = (npc.id + ' ' + npc.name + ' ' + npc.role + ' ' +
        npc.zone + ' ' + npc.desc).toLowerCase();
      if (hay.indexOf(keyword) >= 0) out.push(npc);
    }
    return out;
  };

  RPG.shopNpcs = function () {
    var out = [];
    var ids = keysOf(NPCS);
    for (var i = 0; i < ids.length; i++) {
      if (NPCS[ids[i]].shopId) out.push(NPCS[ids[i]]);
    }
    return out;
  };

  RPG.trainerNpcs = function (classId) {
    var out = [];
    var ids = keysOf(NPCS);
    for (var i = 0; i < ids.length; i++) {
      var npc = NPCS[ids[i]];
      if (!npc.trainerClass) continue;
      if (classId && npc.trainerClass !== classId) continue;
      out.push(npc);
    }
    return out;
  };

  RPG.nearestNpc = function (zoneId, x, y, role) {
    var npcs = RPG.npcsInZone(zoneId);
    var best = null;
    var bestDist = Infinity;
    for (var i = 0; i < npcs.length; i++) {
      if (role && npcs[i].role !== role) continue;
      var dx = npcs[i].x - toNum(x, 0);
      var dy = npcs[i].y - toNum(y, 0);
      var dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < bestDist) {
        bestDist = dist;
        best = npcs[i];
      }
    }
    if (!best) return null;
    return { npc: best, distance: bestDist };
  };

  /* ================================================================
     對話引擎
     session 持有目前節點與歷史；條件在顯示選項時即時評估，
     動作在選擇時收集並回傳給 UI，同時可用 applyDialogueAction
     直接套用（接任務／繳任務／治療／旗標／給物品／學技能）。
     ================================================================ */

  function contextFlags(context) {
    if (!isObj(context)) return {};
    if (isObj(context.flags)) return context.flags;
    if (isObj(context.log) && isObj(context.log.flags)) return context.log.flags;
    if (isObj(context.char) && isObj(context.char.flags)) return context.char.flags;
    context.flags = {};
    return context.flags;
  }

  RPG.evaluateCondition = function (condition, context) {
    if (!condition) return true;
    if (!isObj(condition)) return false;
    context = isObj(context) ? context : {};
    var char = context.char || null;
    var log = context.log || null;
    switch (condition.type) {
      case 'questStatus': {
        if (!log) return false;
        var status = RPG.questStatus(log, condition.questId);
        var wanted = condition.status || condition.value;
        if (isArr(wanted)) return contains(wanted, status);
        return status === wanted;
      }
      case 'hasItem': {
        var need = Math.max(1, toInt(condition.count, 1));
        return RPG.countItemOf(char, condition.itemId) >= need;
      }
      case 'level': {
        var min = toInt(condition.min !== undefined ? condition.min : condition.value, 1);
        return charLevel(char) >= min;
      }
      case 'gold': {
        var goldMin = toNum(condition.min !== undefined ? condition.min : condition.value, 0);
        return charGold(char) >= goldMin;
      }
      case 'flag': {
        var flags = contextFlags(context);
        var actual = flags[condition.flag];
        var expected = condition.value === undefined ? true : condition.value;
        if (expected === true) return !!actual;
        if (expected === false) return !actual;
        return actual === expected;
      }
      case 'reputation': {
        if (!char || !isObj(char.reputation)) return false;
        var repValue = RPG.getReputation(char.reputation, condition.factionId);
        return repValue >= toNum(condition.min, 0);
      }
      case 'class': {
        if (!char) return false;
        return (char.classId || char.class) === (condition.classId || condition.value);
      }
      case 'not': {
        return !RPG.evaluateCondition(condition.condition, context);
      }
      case 'all': {
        var allList = isArr(condition.conditions) ? condition.conditions : [];
        for (var i = 0; i < allList.length; i++) {
          if (!RPG.evaluateCondition(allList[i], context)) return false;
        }
        return true;
      }
      case 'any': {
        var anyList = isArr(condition.conditions) ? condition.conditions : [];
        for (var j = 0; j < anyList.length; j++) {
          if (RPG.evaluateCondition(anyList[j], context)) return true;
        }
        return anyList.length === 0;
      }
      default:
        return false;
    }
  };

  RPG.applyDialogueAction = function (action, context) {
    if (!isObj(action) || !action.type) {
      return { ok: false, type: null, reason: '無效動作' };
    }
    context = isObj(context) ? context : {};
    var char = context.char || null;
    var log = context.log ? ensureLog(context.log) : null;
    switch (action.type) {
      case 'acceptQuest': {
        if (!log) return { ok: false, type: action.type, reason: '缺少任務日誌' };
        var acceptResult = RPG.acceptQuest(log, char, action.questId);
        return {
          ok: acceptResult.ok,
          type: action.type,
          questId: action.questId,
          reason: acceptResult.reason || ''
        };
      }
      case 'turnInQuest': {
        if (!log) return { ok: false, type: action.type, reason: '缺少任務日誌' };
        var turnResult = RPG.turnInQuest(log, char, action.questId);
        return {
          ok: turnResult.ok,
          type: action.type,
          questId: action.questId,
          reason: turnResult.reason || '',
          rewards: turnResult.rewards || null,
          unlocked: turnResult.unlocked || []
        };
      }
      case 'openShop': {
        return { ok: true, type: action.type, shopId: action.shopId || null };
      }
      case 'heal': {
        if (!char) return { ok: false, type: action.type, reason: '缺少角色' };
        var healResult = RPG.healChar(char, action.amount);
        return { ok: true, type: action.type, healed: healResult.healed,
          hp: healResult.hp, maxHp: healResult.maxHp };
      }
      case 'setFlag': {
        var flags = contextFlags(context);
        flags[action.flag] = action.value === undefined ? true : action.value;
        if (log && isObj(log.flags)) {
          log.flags[action.flag] = flags[action.flag];
        }
        return { ok: true, type: action.type, flag: action.flag, value: flags[action.flag] };
      }
      case 'giveItem': {
        if (!char) return { ok: false, type: action.type, reason: '缺少角色' };
        var gave = RPG.giveItemTo(char, action.itemId, action.qty || 1);
        return { ok: gave, type: action.type, itemId: action.itemId, qty: action.qty || 1 };
      }
      case 'takeItem': {
        if (!char) return { ok: false, type: action.type, reason: '缺少角色' };
        var took = RPG.takeItemFrom(char, action.itemId, action.qty || 1);
        return { ok: took, type: action.type, itemId: action.itemId, qty: action.qty || 1 };
      }
      case 'learnSkill': {
        if (!char) return { ok: false, type: action.type, reason: '缺少角色' };
        if (typeof RPG.learnSkill === 'function') {
          try {
            var learned = RPG.learnSkill(char, action.skillId);
            if (learned !== false) {
              return { ok: true, type: action.type, skillId: action.skillId };
            }
          } catch (e) { /* 退回素樸技能清單 */ }
        }
        if (!isArr(char.skills)) char.skills = [];
        var already = contains(char.skills, action.skillId);
        if (!already) char.skills.push(action.skillId);
        return { ok: true, type: action.type, skillId: action.skillId, alreadyKnown: already };
      }
      case 'giveGold': {
        if (!char) return { ok: false, type: action.type, reason: '缺少角色' };
        var goldAfter = RPG.grantGold(char, toInt(action.amount, 0));
        return { ok: true, type: action.type, amount: toInt(action.amount, 0), gold: goldAfter };
      }
      case 'takeGold': {
        if (!char) return { ok: false, type: action.type, reason: '缺少角色' };
        var cost = Math.abs(toInt(action.amount, 0));
        if (charGold(char) < cost) {
          return { ok: false, type: action.type, reason: '金幣不足' };
        }
        var afterTake = RPG.grantGold(char, -cost);
        return { ok: true, type: action.type, amount: -cost, gold: afterTake };
      }
      case 'giveXp': {
        if (!char) return { ok: false, type: action.type, reason: '缺少角色' };
        var xpResult = RPG.grantXp(char, toInt(action.amount, 0));
        return { ok: true, type: action.type, amount: toInt(action.amount, 0),
          levelUps: xpResult.levelUps };
      }
      case 'addReputation': {
        if (!char) return { ok: false, type: action.type, reason: '缺少角色' };
        if (!isObj(char.reputation)) char.reputation = RPG.createReputation();
        var repResult = RPG.addReputation(char.reputation, action.factionId, action.amount);
        return { ok: repResult.ok, type: action.type, factionId: action.factionId,
          tier: repResult.tier, changed: repResult.changed, value: repResult.value };
      }
      case 'openTrainer': {
        return { ok: true, type: action.type, classId: action.classId || null };
      }
      default:
        return { ok: false, type: action.type, reason: '未知動作型別：' + action.type };
    }
  };

  function dialogueVars(context) {
    var char = isObj(context) ? context.char : null;
    return {
      playerName: charName(char),
      level: charLevel(char),
      gold: charGold(char)
    };
  }

  function presentNode(def, nodeId, context) {
    var node = def.nodes[nodeId];
    if (!node) return null;
    var vars = dialogueVars(context);
    return {
      id: nodeId,
      speaker: interpolate(node.speaker, vars),
      text: interpolate(node.text, vars),
      choices: node.choices || []
    };
  }

  RPG.createDialogue = function (dialogueId, context) {
    var def = RPG.dialogueDef(dialogueId);
    if (!def) return null;
    context = isObj(context) ? context : {};
    if (!isObj(context.flags)) {
      context.flags = isObj(context.log) && isObj(context.log.flags)
        ? context.log.flags : {};
    }
    var session = {
      dialogueId: dialogueId,
      def: def,
      context: context,
      current: def.start,
      node: presentNode(def, def.start, context),
      history: [],
      ended: false,
      startedAt: nowMs()
    };
    session.history.push({
      nodeId: def.start,
      speaker: session.node ? session.node.speaker : '',
      text: session.node ? session.node.text : '',
      choiceText: null
    });
    return session;
  };

  RPG.dialogueChoices = function (session) {
    if (!isObj(session) || session.ended) return [];
    var def = session.def || RPG.dialogueDef(session.dialogueId);
    if (!def) return [];
    var node = def.nodes[session.current];
    if (!node) return [];
    var vars = dialogueVars(session.context);
    var visible = [];
    var choices = node.choices || [];
    for (var i = 0; i < choices.length; i++) {
      var choice = choices[i];
      if (!RPG.evaluateCondition(choice.condition, session.context)) continue;
      visible.push({
        index: visible.length,
        originalIndex: i,
        text: interpolate(choice.text, vars),
        next: choice.next,
        condition: choice.condition || null,
        action: choice.action || null
      });
    }
    return visible;
  };

  RPG.chooseDialogue = function (session, index) {
    if (!isObj(session)) {
      return { node: null, actions: [], ended: true, reason: '無效對話' };
    }
    if (session.ended) {
      return { node: null, actions: [], ended: true, reason: '對話已結束' };
    }
    var visible = RPG.dialogueChoices(session);
    var choice = visible[toInt(index, -1)];
    if (!choice) {
      return {
        node: session.node,
        nodeId: session.current,
        actions: [],
        ended: false,
        reason: '無效選項索引：' + index
      };
    }
    var actions = [];
    if (choice.action) {
      var applied = RPG.applyDialogueAction(choice.action, session.context);
      actions.push(applied);
    }
    session.history.push({
      nodeId: session.current,
      speaker: session.node ? session.node.speaker : '',
      text: session.node ? session.node.text : '',
      choiceText: choice.text
    });
    if (!choice.next || choice.next === 'end') {
      session.ended = true;
      session.current = null;
      session.node = null;
      return {
        node: null,
        nodeId: null,
        actions: actions,
        ended: true,
        choice: choice
      };
    }
    var def = session.def || RPG.dialogueDef(session.dialogueId);
    if (!def || !def.nodes[choice.next]) {
      session.ended = true;
      session.current = null;
      session.node = null;
      return {
        node: null,
        nodeId: null,
        actions: actions,
        ended: true,
        choice: choice,
        reason: '對話節點不存在：' + choice.next
      };
    }
    session.current = choice.next;
    session.node = presentNode(def, choice.next, session.context);
    session.history.push({
      nodeId: choice.next,
      speaker: session.node.speaker,
      text: session.node.text,
      choiceText: null
    });
    return {
      node: session.node,
      nodeId: choice.next,
      actions: actions,
      ended: false,
      choice: choice
    };
  };

  RPG.restartDialogue = function (session) {
    if (!isObj(session)) return null;
    return RPG.createDialogue(session.dialogueId, session.context);
  };

  RPG.dialogueHistoryText = function (session) {
    if (!isObj(session) || !isArr(session.history)) return '';
    var lines = [];
    var seen = {};
    for (var i = 0; i < session.history.length; i++) {
      var entry = session.history[i];
      if (entry.choiceText) {
        lines.push('你：' + entry.choiceText);
      } else if (entry.text) {
        var key = i + '|' + entry.nodeId + '|' + entry.text;
        if (!seen[key]) {
          seen[key] = true;
          lines.push(entry.speaker + '：' + entry.text);
        }
      }
    }
    return lines.join('\n');
  };

  /* 對話圖分析：可達節點、死路、分支數，供驗證與編輯器使用。 */
  RPG.dialogueGraphStats = function (dialogueId) {
    var def = RPG.dialogueDef(dialogueId);
    if (!def) return null;
    var nodeIds = keysOf(def.nodes);
    var reachable = {};
    var queue = [def.start];
    var choiceCount = 0;
    var conditionalCount = 0;
    var actionCount = 0;
    var deadEnds = [];
    while (queue.length > 0) {
      var current = queue.shift();
      if (reachable[current]) continue;
      var node = def.nodes[current];
      if (!node) continue;
      reachable[current] = true;
      var choices = node.choices || [];
      if (choices.length === 0) deadEnds.push(current);
      for (var i = 0; i < choices.length; i++) {
        choiceCount += 1;
        if (choices[i].condition) conditionalCount += 1;
        if (choices[i].action) actionCount += 1;
        if (choices[i].next && choices[i].next !== 'end') {
          queue.push(choices[i].next);
        }
      }
    }
    var unreachable = [];
    for (var j = 0; j < nodeIds.length; j++) {
      if (!reachable[nodeIds[j]]) unreachable.push(nodeIds[j]);
    }
    return {
      dialogueId: dialogueId,
      nodes: nodeIds.length,
      reachable: keysOf(reachable).length,
      unreachable: unreachable,
      choices: choiceCount,
      conditionalChoices: conditionalCount,
      actionChoices: actionCount,
      deadEnds: deadEnds
    };
  };

  RPG.allDialogueStats = function () {
    var out = [];
    var ids = keysOf(DIALOGUES);
    for (var i = 0; i < ids.length; i++) {
      out.push(RPG.dialogueGraphStats(ids[i]));
    }
    return out;
  };

  /* 依 NPC 開啟對話：自動帶入角色與任務日誌情境。 */
  RPG.talkToNpc = function (npcId, char, log) {
    var npc = RPG.npcDef(npcId);
    if (!npc) return null;
    var context = {
      char: char || null,
      log: log ? ensureLog(log) : null,
      flags: log && isObj(log.flags) ? log.flags : {}
    };
    var session = RPG.createDialogue(npc.dialogueId, context);
    if (session) session.npc = npc;
    /* 與 NPC 交談本身推進 talk 目標。 */
    var updates = [];
    if (log) {
      updates = RPG.updateQuests(log, { type: 'talk', target: npcId, count: 1 });
    }
    return { session: session, npc: npc, questUpdates: updates };
  };

/* ================================================================
資料驗證
validateQuestData 必須對出貨資料回傳空陣列；任何引用斷裂、
鏈結不一致、目標不合理都會被列出，供整合測試把關。
================================================================ */

var KNOWN_CONDITION_TYPES = ['questStatus', 'hasItem', 'level', 'gold',
'flag', 'reputation', 'class', 'not', 'all', 'any'];
var KNOWN_ACTION_TYPES = ['acceptQuest', 'turnInQuest', 'openShop', 'heal',
'setFlag', 'giveItem', 'takeItem', 'learnSkill', 'giveGold', 'takeGold',
'giveXp', 'addReputation', 'openTrainer'];
var KNOWN_QUEST_STATUSES = ['available', 'active', 'ready', 'completed', 'locked'];

function validateCondition(condition, where, errors) {
if (!condition) return;
if (!isObj(condition) ||!contains(KNOWN_CONDITION_TYPES, condition.type)) {
errors.push(where + '：未知條件型別 ' + (condition && condition.type));
return;
}
if (condition.type === 'questStatus') {
if (!RPG.questDef(condition.questId)) {
errors.push(where + '：條件引用未知任務 ' + condition.questId);
}
var wanted = condition.status || condition.value;
var list = isArr(wanted)? wanted: [wanted];
for (var i = 0; i < list.length; i++) {
if (!contains(KNOWN_QUEST_STATUSES, list[i])) {
errors.push(where + '：未知任務狀態 ' + list[i]);
}
}
}
if (condition.type === 'hasItem' &&!condition.itemId) {
errors.push(where + '：hasItem 條件缺少 itemId');
}
if (condition.type === 'flag' &&!condition.flag) {
errors.push(where + '：flag 條件缺少 flag');
}
if (condition.type === 'reputation' &&!has(FACTIONS, condition.factionId)) {
errors.push(where + '：條件引用未知陣營 ' + condition.factionId);
}
if (condition.type === 'not') {
validateCondition(condition.condition, where, errors);
}
if ((condition.type === 'all' || condition.type === 'any') &&
isArr(condition.conditions)) {
for (var j = 0; j < condition.conditions.length; j++) {
validateCondition(condition.conditions[j], where, errors);
}
}
}

function validateAction(action, where, errors) {
if (!action) return;
if (!isObj(action) ||!contains(KNOWN_ACTION_TYPES, action.type)) {
errors.push(where + '：未知動作型別 ' + (action && action.type));
return;
}
if ((action.type === 'acceptQuest' || action.type === 'turnInQuest') &&
!RPG.questDef(action.questId)) {
errors.push(where + '：動作引用未知任務 ' + action.questId);
}
if (action.type === 'giveItem' &&!action.itemId) {
errors.push(where + '：giveItem 動作缺少 itemId');
}
if (action.type === 'setFlag' &&!action.flag) {
errors.push(where + '：setFlag 動作缺少 flag');
}
if (action.type === 'learnSkill' &&!action.skillId) {
errors.push(where + '：learnSkill 動作缺少 skillId');
}
if (action.type === 'addReputation' &&!has(FACTIONS, action.factionId)) {
errors.push(where + '：動作引用未知陣營 ' + action.factionId);
}
}

RPG.validateQuestData = function () {
var errors = [];
var questIds = keysOf(QUESTS);
var npcIds = keysOf(NPCS);
var dialogueIds = keysOf(DIALOGUES);
var i;
var j;

/* 數量門檻（合約要求）。 */
var counts = { main: 0, side: 0, daily: 0, hidden: 0};
for (i = 0; i < questIds.length; i++) {
var counted = QUESTS[questIds[i]];
if (counts[counted.type]!== undefined) counts[counted.type] += 1;
}
if (questIds.length < 52) errors.push('任務總數不足 52：' + questIds.length);
if (counts.main < 14) errors.push('主線任務不足 14：' + counts.main);
if (counts.side < 28) errors.push('支線任務不足 28：' + counts.side);
if (counts.daily < 10) errors.push('每日模板不足 10：' + counts.daily);
if (npcIds.length < 36) errors.push('NPC 總數不足 36：' + npcIds.length);
if (dialogueIds.length < 20) errors.push('對話樹不足 20：' + dialogueIds.length);
if (keysOf(FACTIONS).length < 5) errors.push('陣營不足 5');

/* 逐一檢查任務定義。 */
for (i = 0; i < questIds.length; i++) {
var quest = QUESTS[questIds[i]];
var where = '任務 ' + quest.id;
if (quest.id!== questIds[i]) errors.push(where + '：id 與鍵不一致');
if (!quest.name) errors.push(where + '：缺少名稱');
if (!contains(QUEST_TYPES, quest.type)) {
errors.push(where + '：未知型別 ' + quest.type);
}
if (!has(NPCS, quest.giver)) errors.push(where + '：giver 不存在 ' + quest.giver);
if (!has(NPCS, quest.turnIn)) errors.push(where + '：turnIn 不存在 ' + quest.turnIn);
if (!has(ZONES, quest.zone)) errors.push(where + '：zone 不存在 ' + quest.zone);
if (!isNum(quest.levelReq) || quest.levelReq < 1) {
errors.push(where + '：levelReq 不合理 ' + quest.levelReq);
}
if (!quest.desc) errors.push(where + '：缺少 desc');
if (!quest.acceptText) errors.push(where + '：缺少 acceptText');
if (!quest.progressText) errors.push(where + '：缺少 progressText');
if (!quest.completeText) errors.push(where + '：缺少 completeText');
if (!isArr(quest.prereq)) {
errors.push(where + '：prereq 不是陣列');
} else {
for (j = 0; j < quest.prereq.length; j++) {
if (!has(QUESTS, quest.prereq[j])) {
errors.push(where + '：prereq 不存在 ' + quest.prereq[j]);
}
if (quest.prereq[j] === quest.id) {
errors.push(where + '：prereq 指向自己');
}
}
}
if (quest.chainNext!== null && quest.chainNext!== undefined) {
if (!has(QUESTS, quest.chainNext)) {
errors.push(where + '：chainNext 不存在 ' + quest.chainNext);
} else {
var nextQuest = QUESTS[quest.chainNext];
if (!contains(nextQuest.prereq, quest.id)) {
errors.push(where + '：chainNext ' + quest.chainNext +
' 的 prereq 未包含本任務');
}
}
}
if (!isArr(quest.objectives) || quest.objectives.length === 0) {
errors.push(where + '：缺少 objectives');
} else {
var objectiveIds = {};
for (j = 0; j < quest.objectives.length; j++) {
var objective = quest.objectives[j];
var oWhere = where + ' 目標 ' + objective.id;
if (!objective.id) errors.push(oWhere + '：缺少 id');
if (objectiveIds[objective.id]) errors.push(oWhere + '：id 重複');
objectiveIds[objective.id] = true;
if (!contains(OBJECTIVE_TYPES, objective.type)) {
errors.push(oWhere + '：未知型別 ' + objective.type);
}
if (!objective.target) errors.push(oWhere + '：缺少 target');
if (!isNum(objective.count) || objective.count < 1) {
errors.push(oWhere + '：count 不合理 ' + objective.count);
}
if (!objective.desc) errors.push(oWhere + '：缺少 desc');
if (objective.zone &&!has(ZONES, objective.zone)) {
errors.push(oWhere + '：zone 不存在 ' + objective.zone);
}
if ((objective.type === 'talk' || objective.type === 'deliver' ||
objective.type === 'escort') &&!has(NPCS, objective.target)) {
errors.push(oWhere + '：目標 NPC 不存在 ' + objective.target);
}
if (objective.type === 'reach' &&!has(ZONES, objective.target)) {
errors.push(oWhere + '：reach 目標不是區域 ' + objective.target);
}
}
}
if (!isObj(quest.rewards)) {
errors.push(where + '：缺少 rewards');
} else {
if (!isNum(quest.rewards.xp) || quest.rewards.xp < 0) {
errors.push(where + '：rewards.xp 不合理');
}
if (!isNum(quest.rewards.gold) || quest.rewards.gold < 0) {
errors.push(where + '：rewards.gold 不合理');
}
if (!isArr(quest.rewards.items)) {
errors.push(where + '：rewards.items 不是陣列');
} else {
for (j = 0; j < quest.rewards.items.length; j++) {
var item = quest.rewards.items[j];
if (!item.itemId) errors.push(where + '：獎勵物品缺少 itemId');
if (!isNum(item.qty) || item.qty < 1) {
errors.push(where + '：獎勵物品 qty 不合理');
}
}
}
if (isObj(quest.rewards.reputation)) {
var repFactions = keysOf(quest.rewards.reputation);
for (j = 0; j < repFactions.length; j++) {
if (!has(FACTIONS, repFactions[j])) {
errors.push(where + '：聲望獎勵引用未知陣營 ' + repFactions[j]);
}
}
}
}
if (quest.type === 'daily' &&!quest.repeatable) {
errors.push(where + '：每日任務應為 repeatable');
}
if (quest.factionId &&!has(FACTIONS, quest.factionId)) {
errors.push(where + '：factionId 不存在 ' + quest.factionId);
}
}

/* 主線鏈完整性：自 m01 沿 chainNext 必須走完所有主線且無循環。 */
var chain = RPG.mainChain();
if (chain.length!== counts.main) {
errors.push('主線鏈長度 ' + chain.length + ' 與主線任務數 ' +
counts.main + ' 不一致');
}
for (i = 1; i < chain.length; i++) {
if (!contains(chain[i].prereq, chain[i - 1].id)) {
errors.push('主線 ' + chain[i].id + ' 的 prereq 未包含前一章 ' +
chain[i - 1].id);
}
if (chain[i].levelReq < chain[i - 1].levelReq) {
errors.push('主線 ' + chain[i].id + ' 等級需求倒退');
}
}
if (chain.length > 0 && chain[chain.length - 1].chainNext!== null) {
errors.push('主線最終章 chainNext 應為 null');
}
var finalObjectives = chain.length? chain[chain.length - 1].objectives: [];
var hasBoss = false;
for (i = 0; i < finalObjectives.length; i++) {
if (finalObjectives[i].type === 'kill') hasBoss = true;
}
if (!hasBoss) errors.push('主線最終章缺少擊敗首領目標');

/* prereq 無循環（拓撲檢查）。 */
var visitState = {};
function visitQuest(questId, path) {
if (visitState[questId] === 2) return;
if (visitState[questId] === 1) {
errors.push('prereq 循環：' + path.concat([questId]).join(' -> '));
return;
}
visitState[questId] = 1;
var def = QUESTS[questId];
if (def) {
for (var k = 0; k < def.prereq.length; k++) {
if (has(QUESTS, def.prereq[k])) {
visitQuest(def.prereq[k], path.concat([questId]));
}
}
}
visitState[questId] = 2;
}
for (i = 0; i < questIds.length; i++) visitQuest(questIds[i], []);

/* NPC 檢查。 */
for (i = 0; i < npcIds.length; i++) {
var npc = NPCS[npcIds[i]];
var nWhere = 'NPC ' + npc.id;
if (npc.id!== npcIds[i]) errors.push(nWhere + '：id 與鍵不一致');
if (!npc.name) errors.push(nWhere + '：缺少名稱');
if (!npc.icon) errors.push(nWhere + '：缺少 icon');
if (!contains(NPC_ROLES, npc.role)) {
errors.push(nWhere + '：未知 role ' + npc.role);
}
if (!has(ZONES, npc.zone)) errors.push(nWhere + '：zone 不存在 ' + npc.zone);
if (!isNum(npc.x) ||!isNum(npc.y)) errors.push(nWhere + '：座標不合理');
if (!npc.desc) errors.push(nWhere + '：缺少 desc');
if (!npc.greeting) errors.push(nWhere + '：缺少 greeting');
if (npc.shopId!== null &&!isStr(npc.shopId)) {
errors.push(nWhere + '：shopId 應為字串或 null');
}
if (!has(DIALOGUES, npc.dialogueId)) {
errors.push(nWhere + '：dialogueId 不存在 ' + npc.dialogueId);
}
if (npc.trainerClass!== null &&!isStr(npc.trainerClass)) {
errors.push(nWhere + '：trainerClass 應為字串或 null');
}
if (npc.role === 'trainer' &&!npc.trainerClass) {
errors.push(nWhere + '：訓練師缺少 trainerClass');
}
if (!isArr(npc.quests)) {
errors.push(nWhere + '：quests 不是陣列');
} else {
for (j = 0; j < npc.quests.length; j++) {
if (!has(QUESTS, npc.quests[j])) {
errors.push(nWhere + '：quests 引用未知任務 ' + npc.quests[j]);
} else if (QUESTS[npc.quests[j]].giver!== npc.id) {
errors.push(nWhere + '：quests ' + npc.quests[j] + ' 的 giver 不一致');
}
}
}
if (!isObj(npc.schedule) ||!npc.schedule.day ||!npc.schedule.night) {
errors.push(nWhere + '：schedule 缺少 day/night');
}
if (npc.factionId &&!has(FACTIONS, npc.factionId)) {
errors.push(nWhere + '：factionId 不存在 ' + npc.factionId);
}
}

/* 對話樹檢查。 */
for (i = 0; i < dialogueIds.length; i++) {
var dialogue = DIALOGUES[dialogueIds[i]];
var dWhere = '對話 ' + dialogue.id;
if (dialogue.id!== dialogueIds[i]) errors.push(dWhere + '：id 與鍵不一致');
if (!isObj(dialogue.nodes) || keysOf(dialogue.nodes).length === 0) {
errors.push(dWhere + '：缺少 nodes');
continue;
}
if (!has(dialogue.nodes, dialogue.start)) {
errors.push(dWhere + '：start 節點不存在 ' + dialogue.start);
}
var nodeIds = keysOf(dialogue.nodes);
var hasBranch = false;
var hasCondition = false;
var hasAction = false;
for (j = 0; j < nodeIds.length; j++) {
var node = dialogue.nodes[nodeIds[j]];
var nodeWhere = dWhere + ' 節點 ' + nodeIds[j];
if (!node.speaker) errors.push(nodeWhere + '：缺少 speaker');
if (!node.text) errors.push(nodeWhere + '：缺少 text');
if (!isArr(node.choices) || node.choices.length === 0) {
errors.push(nodeWhere + '：缺少 choices');
continue;
}
if (node.choices.length > 1) hasBranch = true;
for (var c = 0; c < node.choices.length; c++) {
var choice = node.choices[c];
var cWhere = nodeWhere + ' 選項 ' + c;
if (!choice.text) errors.push(cWhere + '：缺少 text');
if (choice.next!== 'end' &&!has(dialogue.nodes, choice.next)) {
errors.push(cWhere + '：next 節點不存在 ' + choice.next);
}
if (choice.condition) hasCondition = true;
if (choice.action) hasAction = true;
validateCondition(choice.condition, cWhere, errors);
validateAction(choice.action, cWhere, errors);
}
}
if (!hasBranch) errors.push(dWhere + '：缺少分支選項');
var stats = RPG.dialogueGraphStats(dialogue.id);
if (stats && stats.unreachable.length > 0) {
errors.push(dWhere + '：有不可達節點 ' + stats.unreachable.join(','));
}
void hasCondition;
void hasAction;
}

/* 陣營檢查。 */
var factionIds = keysOf(FACTIONS);
for (i = 0; i < factionIds.length; i++) {
var faction = FACTIONS[factionIds[i]];
if (!faction.name ||!faction.icon ||!faction.desc) {
errors.push('陣營 ' + faction.id + '：欄位不完整');
}
if (!has(ZONES, faction.homeZone)) {
errors.push('陣營 ' + faction.id + '：homeZone 不存在 ' + faction.homeZone);
}
}

return errors;
};

RPG.dataSummary = function () {
var counts = { main: 0, side: 0, daily: 0, hidden: 0};
var ids = keysOf(QUESTS);
for (var i = 0; i < ids.length; i++) {
if (counts[QUESTS[ids[i]].type]!== undefined) {
counts[QUESTS[ids[i]].type] += 1;
}
}
var dialogueStats = RPG.allDialogueStats();
var totalNodes = 0;
var totalChoices = 0;
for (var j = 0; j < dialogueStats.length; j++) {
totalNodes += dialogueStats[j].nodes;
totalChoices += dialogueStats[j].choices;
}
return {
quests: ids.length,
questsByType: counts,
npcs: keysOf(NPCS).length,
dialogues: keysOf(DIALOGUES).length,
dialogueNodes: totalNodes,
dialogueChoices: totalChoices,
factions: keysOf(FACTIONS).length,
zones: keysOf(ZONES).length,
mainChainLength: RPG.mainChain().length
};
};

/* 任務鏈進度：主線目前章節與下一章提示，供 UI 顯示。 */
RPG.mainQuestProgress = function (log, char) {
log = ensureLog(log);
var chain = RPG.mainChain();
var done = 0;
var current = null;
for (var i = 0; i < chain.length; i++) {
if (has(log.completed, chain[i].id)) {
done += 1;
} else if (!current) {
current = chain[i];
}
}
var status = current? RPG.questStatus(log, current.id): 'completed';
var canAccept = current
? RPG.canAcceptQuest(log, char, current.id)
: { ok: false, reason: '主線已全部完成'};
return {
done: done,
total: chain.length,
ratio: chain.length? done / chain.length: 1,
current: current,
currentStatus: status,
canAcceptCurrent: canAccept.ok,
blockedReason: canAccept.ok? '': canAccept.reason,
finished: done === chain.length
};
};

/* 依目標型別彙總進行中任務需求（例如地圖標記要打的怪）。 */
RPG.activeObjectiveTargets = function (log, objectiveType) {
log = ensureLog(log);
var totals = {};
var list = RPG.activeQuestList(log);
for (var i = 0; i < list.length; i++) {
var objectives = list[i].objectives;
for (var j = 0; j < objectives.length; j++) {
var objective = objectives[j];
if (objective.done) continue;
if (objectiveType && objective.type!== objectiveType) continue;
var key = objective.type + ':' + objective.target;
if (!totals[key]) {
totals[key] = {
type: objective.type,
target: objective.target,
remaining: 0,
quests: []
};
}
totals[key].remaining += objective.count - objective.progress;
if (!contains(totals[key].quests, list[i].questId)) {
totals[key].quests.push(list[i].questId);
}
}
}
return valuesOf(totals);
};

RPG.questRewardText = function (questId) {
var def = RPG.questDef(questId);
if (!def) return '';
var parts = [];
if (def.rewards.xp) parts.push('經驗 ' + formatInt(def.rewards.xp));
if (def.rewards.gold) parts.push('金幣 ' + formatInt(def.rewards.gold));
if (def.rewards.skillPoints) parts.push('技能點 ' + def.rewards.skillPoints);
for (var i = 0; i < def.rewards.items.length; i++) {
parts.push(def.rewards.items[i].itemId + ' ×' + def.rewards.items[i].qty);
}
return parts.join('、');
};

/* 匯出任務日誌為人類可讀文字（可存入 VFS 與其他 app 互通）。 */
RPG.exportQuestLogText = function (log, char) {
log = ensureLog(log);
var lines = [];
lines.push('噶瑪蘭大陸冒險日誌');
lines.push('冒險者：' + charName(char) + '（Lv.' + charLevel(char) + '）');
lines.push('');
lines.push('');
var active = RPG.activeQuestList(log);
if (active.length === 0) lines.push('（無）');
for (var i = 0; i < active.length; i++) {
lines.push('- ' + active[i].name + (active[i].ready? '（可繳交）': ''));
var progress = RPG.questProgressText(log, active[i].questId);
for (var j = 0; j < progress.length; j++) lines.push(' ' + progress[j]);
}
lines.push('');
lines.push('');
var completed = RPG.completedQuestList(log);
if (completed.length === 0) lines.push('（無）');
for (var k = 0; k < completed.length; k++) {
lines.push('- ' + completed[k].name);
}
var stats = RPG.questLogStats(log);
lines.push('');
lines.push('主線進度：' + stats.mainChainDone + '/' + stats.mainChainTotal);
lines.push('累計經驗：' + formatInt(stats.xpEarned) +
'，累計金幣：' + formatInt(stats.goldEarned));
return lines.join('\n');
};

RPG._questInternals = {
hashString: hashString,
makeRng: makeRng,
tierForValue: tierForValue,
ensureLog: ensureLog,
resolveQuest: resolveQuest
};
})();
