// WhiskyBoss Everything — RPG 製作與生活技能系統 (site #1002)
// 專業(鍛造/煉金/附魔/烹飪/採集)、配方、品質、附魔、分解、採集、釣魚、
// 食物增益、材料規劃、製作訂單與資料驗證。純邏輯模組:可在 Node vm 中以
// KOS stub 載入,不依賴 DOM。兄弟模組 (rpg-items 等) 一律在呼叫時解析,
// 載入順序不拘;物品系統缺席時,牽涉背包的操作回傳 {ok:false, reason},
// 而配方查詢、經驗曲線、品質機率、規劃器等純邏輯照常運作。
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var RPG = KOS.rpg = KOS.rpg || {};

  // ============================================================
  // 基礎工具
  // ============================================================
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function isStr(v) { return typeof v === 'string' && v.length > 0; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function clampInt(v, lo, hi) { return Math.round(clamp(isNum(v) ? v : lo, lo, hi)); }
  function round2(v) { return Math.round(v * 100) / 100; }
  function round4(v) { return Math.round(v * 10000) / 10000; }
  function str(v, dflt) { return isStr(v) ? v : (dflt || ''); }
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
  function unique(list) {
    var seen = {}, out = [];
    for (var i = 0; i < list.length; i++) {
      var k = String(list[i]);
      if (!seen[k]) { seen[k] = 1; out.push(list[i]); }
    }
    return out;
  }
  function sumBy(list, fn) {
    var t = 0;
    for (var i = 0; i < list.length; i++) t += fn(list[i], i) || 0;
    return t;
  }
  function groupBy(list, fn) {
    var out = {};
    list.forEach(function (item) {
      var k = fn(item);
      if (!out[k]) out[k] = [];
      out[k].push(item);
    });
    return out;
  }
  function sortBy(list, fn) {
    return list.slice().sort(function (a, b) {
      var va = fn(a), vb = fn(b);
      if (va < vb) return -1;
      if (va > vb) return 1;
      return 0;
    });
  }
  function formatGold(n) {
    n = Math.round(isNum(n) ? n : 0);
    var neg = n < 0;
    var s = String(Math.abs(n));
    var out = '';
    while (s.length > 3) { out = ',' + s.slice(-3) + out; s = s.slice(0, -3); }
    return (neg ? '-' : '') + s + out;
  }
  function formatDuration(sec) {
    sec = Math.max(0, Math.round(isNum(sec) ? sec : 0));
    if (sec < 60) return sec + ' 秒';
    if (sec < 3600) {
      var m = Math.floor(sec / 60), s = sec % 60;
      return m + ' 分' + (s ? ' ' + s + ' 秒' : '');
    }
    var h = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60);
    return h + ' 小時' + (mm ? ' ' + mm + ' 分' : '');
  }
  function hashString(s) {
    var h = 2166136261;
    s = String(s);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function nowMs(opts) {
    if (opts && isNum(opts.now)) return opts.now;
    return Date.now();
  }
  function fail(reason, extra) {
    var out = { ok: false, reason: reason };
    if (isObj(extra)) for (var k in extra) if (hasOwn(extra, k)) out[k] = extra[k];
    return out;
  }
  function okResult(extra) {
    var out = { ok: true, reason: '' };
    if (isObj(extra)) for (var k in extra) if (hasOwn(extra, k)) out[k] = extra[k];
    return out;
  }

  // ============================================================
  // RNG:優先使用兄弟模組的 RPG.makeRng,否則自備 mulberry32
  // ============================================================
  var fallbackSeed = 20261215;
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
  // 正規化各種 rng 輸入:函式直接用;數字當種子;有 next/random 的物件包一層;
  // 字串以雜湊當種子(方便每日訂單等確定性生成);其餘用 Math.random。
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
    if (isNum(rng) || isStr(rng)) {
      var seed = isNum(rng) ? rng : hashString(rng);
      if (typeof RPG.makeRng === 'function') {
        try {
          var made = RPG.makeRng(seed);
          if (typeof made === 'function') return resolveRng(made);
          if (made && typeof made.next === 'function') return resolveRng(made);
        } catch (e) { /* 落回自備 rng */ }
      }
      return ownRng(seed);
    }
    if (rng && typeof rng.next === 'function') {
      return resolveRng(function () { return rng.next(); });
    }
    if (rng && typeof rng.random === 'function') {
      return resolveRng(function () { return rng.random(); });
    }
    return Math.random;
  }
  function rngInt(rng, lo, hi) {
    lo = Math.ceil(lo); hi = Math.floor(hi);
    if (hi < lo) { var t = lo; lo = hi; hi = t; }
    return lo + Math.floor(rng() * (hi - lo + 1));
  }
  function rngRange(rng, lo, hi) { return lo + rng() * (hi - lo); }
  function rngChance(rng, p) { return rng() < clamp(isNum(p) ? p : 0, 0, 1); }
  function pick(list, rng) {
    if (!list.length) return null;
    return list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
  }
  function shuffle(list, rng) {
    var a = list.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function weightedPick(entries, rng) {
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

  // ============================================================
  // 兄弟模組(物品系統)介接層 — 一律呼叫時解析,容忍多種回傳形狀
  // 預期簽名(與 rpg-items 約定):
  //   RPG.countItem(char, itemId) -> number
  //   RPG.consumeMaterials(char, [{itemId, qty}]) -> bool | {ok}
  //   RPG.addItem(char, itemOrId, qty) -> bool | {ok} | instance
  //   RPG.makeItem(itemId, opts) -> instance
  //   RPG.generateLoot(...) 僅作來源提示,不在此直接呼叫
  // ============================================================
  function hasCountItem() { return typeof RPG.countItem === 'function'; }
  function hasConsume() {
    return typeof RPG.consumeMaterials === 'function' ||
      typeof RPG.removeItem === 'function' ||
      typeof RPG.consumeItem === 'function';
  }
  function hasAddItem() { return typeof RPG.addItem === 'function'; }
  function hasMakeItem() { return typeof RPG.makeItem === 'function'; }
  function inventoryReady() { return hasCountItem() && hasConsume() && hasAddItem(); }
  var NO_ITEMS_REASON = '物品系統尚未載入,無法操作背包';

  function interpretOk(ret, defaultOk) {
    if (ret === false) return false;
    if (ret === true) return true;
    if (isObj(ret) && hasOwn(ret, 'ok')) return !!ret.ok;
    if (isNum(ret)) return ret > 0;
    if (ret === null) return false;
    return defaultOk;
  }
  function countItemAdapter(char, itemId) {
    if (!hasCountItem() || !char) return null;
    try {
      var ret = RPG.countItem(char, itemId);
      if (isNum(ret)) return Math.max(0, Math.floor(ret));
      if (isObj(ret)) {
        if (isNum(ret.qty)) return Math.max(0, Math.floor(ret.qty));
        if (isNum(ret.count)) return Math.max(0, Math.floor(ret.count));
        if (isNum(ret.have)) return Math.max(0, Math.floor(ret.have));
      }
      return 0;
    } catch (e) { return null; }
  }
  function consumeAdapter(char, materials) {
    var mats = arr(materials).filter(function (m) { return m && m.qty > 0; });
    if (!mats.length) return okResult({ consumed: [] });
    if (typeof RPG.consumeMaterials === 'function') {
      try {
        var ret = RPG.consumeMaterials(char, deepClone(mats));
        if (interpretOk(ret, true)) return okResult({ consumed: deepClone(mats) });
        return fail(isObj(ret) && ret.reason ? ret.reason : '材料不足,無法扣除');
      } catch (e) { return fail('扣除材料時發生錯誤:' + (e && e.message ? e.message : e)); }
    }
    var remover = typeof RPG.removeItem === 'function' ? RPG.removeItem
      : (typeof RPG.consumeItem === 'function' ? RPG.consumeItem : null);
    if (remover) {
      for (var i = 0; i < mats.length; i++) {
        try {
          var r = remover.call(RPG, char, mats[i].itemId, mats[i].qty);
          if (!interpretOk(r, true)) return fail('材料不足:' + itemName(mats[i].itemId));
        } catch (e2) { return fail('扣除材料時發生錯誤:' + (e2 && e2.message ? e2.message : e2)); }
      }
      return okResult({ consumed: deepClone(mats) });
    }
    return fail(NO_ITEMS_REASON);
  }
  function addItemAdapter(char, itemOrId, qty) {
    qty = Math.max(1, Math.floor(isNum(qty) ? qty : 1));
    if (!hasAddItem()) return fail(NO_ITEMS_REASON);
    try {
      var ret = RPG.addItem(char, itemOrId, qty);
      if (interpretOk(ret, true)) return okResult({ added: itemOrId, qty: qty, raw: ret });
      // 有些實作只接受 itemId 字串:物件失敗時以 id 重試一次
      if (isObj(itemOrId) && isStr(itemOrId.itemId || itemOrId.id)) {
        var ret2 = RPG.addItem(char, itemOrId.itemId || itemOrId.id, qty);
        if (interpretOk(ret2, true)) return okResult({ added: itemOrId, qty: qty, raw: ret2 });
      }
      return fail(isObj(ret) && ret.reason ? ret.reason : '背包已滿,無法放入物品');
    } catch (e) { return fail('放入物品時發生錯誤:' + (e && e.message ? e.message : e)); }
  }
  function makeItemAdapter(itemId, opts) {
    if (!hasMakeItem()) return null;
    var o = deepClone(opts || {});
    o.itemId = itemId;
    try {
      var ret = RPG.makeItem(itemId, deepClone(o));
      if (isObj(ret) && (isStr(ret.itemId) || isStr(ret.id) || isStr(ret.uid))) return ret;
    } catch (e) { /* 換一種簽名再試 */ }
    try {
      var ret2 = RPG.makeItem(deepClone(o));
      if (isObj(ret2) && (isStr(ret2.itemId) || isStr(ret2.id) || isStr(ret2.uid))) return ret2;
    } catch (e2) { /* 落回 null */ }
    return null;
  }
  // 在角色身上找物品實例:優先兄弟模組查詢,其次掃 inventory/items/bag 與裝備欄
  function inventoryArrays(char) {
    var out = [];
    if (!char) return out;
    ['inventory', 'items', 'bag', 'backpack'].forEach(function (k) {
      if (Array.isArray(char[k])) out.push({ key: k, list: char[k] });
    });
    return out;
  }
  function instanceUid(inst) {
    if (!isObj(inst)) return null;
    return inst.uid || inst.instanceId || inst.uuid || null;
  }
  function findInstance(char, itemUid) {
    if (isObj(itemUid)) return { instance: itemUid, where: 'direct', key: null, index: -1 };
    if (!char || !isStr(itemUid)) return null;
    var finders = ['findItemInstance', 'getItemInstance', 'findItemByUid', 'getItemByUid'];
    for (var f = 0; f < finders.length; f++) {
      if (typeof RPG[finders[f]] === 'function') {
        try {
          var found = RPG[finders[f]](char, itemUid);
          if (isObj(found)) return { instance: found, where: 'sibling', key: null, index: -1 };
          if (isObj(found) === false && found && isObj(found.instance)) {
            return { instance: found.instance, where: 'sibling', key: null, index: -1 };
          }
        } catch (e) { /* 繼續用掃描方式 */ }
      }
    }
    var arrays = inventoryArrays(char);
    for (var a = 0; a < arrays.length; a++) {
      var list = arrays[a].list;
      for (var i = 0; i < list.length; i++) {
        var inst = list[i];
        if (isObj(inst) && (instanceUid(inst) === itemUid || inst.id === itemUid)) {
          return { instance: inst, where: 'inventory', key: arrays[a].key, index: i };
        }
      }
    }
    var equip = isObj(char.equipment) ? char.equipment : (isObj(char.equipped) ? char.equipped : null);
    if (equip) {
      var slots = keys(equip);
      for (var s = 0; s < slots.length; s++) {
        var eq = equip[slots[s]];
        if (isObj(eq) && (instanceUid(eq) === itemUid || eq.id === itemUid)) {
          return { instance: eq, where: 'equipment', key: slots[s], index: -1 };
        }
      }
    }
    return null;
  }
  function removeInstance(char, located) {
    if (!located || !located.instance) return false;
    var uid = instanceUid(located.instance);
    var removers = ['removeItemInstance', 'destroyItemInstance'];
    for (var r = 0; r < removers.length; r++) {
      if (typeof RPG[removers[r]] === 'function' && uid) {
        try {
          if (interpretOk(RPG[removers[r]](char, uid), false)) return true;
        } catch (e) { /* 落回手動移除 */ }
      }
    }
    if (located.where === 'inventory' && char && Array.isArray(char[located.key])) {
      var list = char[located.key];
      var idx = list.indexOf(located.instance);
      if (idx >= 0) { list.splice(idx, 1); return true; }
      if (located.index >= 0 && located.index < list.length) {
        list.splice(located.index, 1); return true;
      }
      return false;
    }
    if (located.where === 'equipment' && char) {
      var equip = isObj(char.equipment) ? char.equipment : char.equipped;
      if (equip && equip[located.key] === located.instance) {
        equip[located.key] = null; return true;
      }
      return false;
    }
    return located.where === 'direct';
  }
  // 角色幸運值:容忍多種欄位位置,夾在 0..60
  function charLuck(char) {
    if (!char) return 0;
    var candidates = [
      char.luck,
      char.stats && char.stats.luck,
      char.attributes && char.attributes.luck,
      char.derived && char.derived.luck
    ];
    for (var i = 0; i < candidates.length; i++) {
      if (isNum(candidates[i])) return clamp(candidates[i], 0, 60);
    }
    return 0;
  }
  function charGold(char) {
    if (!char) return 0;
    if (isNum(char.gold)) return char.gold;
    if (isNum(char.money)) return char.money;
    if (isNum(char.coins)) return char.coins;
    return 0;
  }
  function addGold(char, amount) {
    if (!char || !isNum(amount)) return 0;
    if (typeof RPG.addGold === 'function') {
      try { RPG.addGold(char, amount); return charGold(char); } catch (e) { /* 落回直接加 */ }
    }
    if (isNum(char.gold) || !isNum(char.money)) char.gold = (isNum(char.gold) ? char.gold : 0) + amount;
    else char.money += amount;
    return charGold(char);
  }

  // ============================================================
  // 製作站與區域
  // ============================================================
  var STATIONS = {
    forge: { id: 'forge', name: '鍛造爐', icon: '🔥', desc: '熔煉礦石、鍛打武器與防具的火爐與鐵砧。' },
    alchemy_table: { id: 'alchemy_table', name: '煉金台', icon: '⚗️', desc: '研磨藥草、蒸餾藥劑與調配爆裂物的實驗台。' },
    enchanting_altar: { id: 'enchanting_altar', name: '附魔祭壇', icon: '🔮', desc: '將魔法精華銘刻進裝備與卷軸的祭壇。' },
    campfire: { id: 'campfire', name: '營火', icon: '🍳', desc: '烹煮食物、烘烤麵包與處理野味的營火。' },
    none: { id: 'none', name: '隨處可做', icon: '👐', desc: '不需要任何設施,徒手即可完成。' }
  };
  var STATION_IDS = ['forge', 'alchemy_table', 'enchanting_altar', 'campfire', 'none'];
  // 區域 -> 可用製作站(示意對照,供 UI 判斷玩家附近有什麼設施)
  var ZONE_STATIONS = {
    starter_village: ['forge', 'campfire'],
    capital_city: ['forge', 'alchemy_table', 'enchanting_altar', 'campfire'],
    guild_hall: ['forge', 'alchemy_table', 'enchanting_altar', 'campfire'],
    forest_camp: ['campfire'],
    mountain_mine: ['forge', 'campfire'],
    harbor_town: ['forge', 'alchemy_table', 'campfire'],
    desert_oasis: ['alchemy_table', 'campfire'],
    snow_village: ['forge', 'campfire'],
    swamp_hut: ['alchemy_table', 'enchanting_altar', 'campfire'],
    academy: ['alchemy_table', 'enchanting_altar'],
    elven_grove: ['enchanting_altar', 'campfire'],
    dwarven_hold: ['forge', 'enchanting_altar', 'campfire'],
    pirate_cove: ['forge', 'campfire'],
    monastery: ['alchemy_table', 'campfire'],
    frontier_outpost: ['forge', 'campfire'],
    floating_isles: ['alchemy_table', 'enchanting_altar'],
    volcanic_forge: ['forge', 'enchanting_altar'],
    wilderness: ['campfire'],
    dungeon: [],
    player_house: ['forge', 'alchemy_table', 'enchanting_altar', 'campfire']
  };
  var ZONE_NAMES = {
    starter_village: '新手村', capital_city: '王都', guild_hall: '公會大廳',
    forest_camp: '森林營地', mountain_mine: '山脈礦場', harbor_town: '港口鎮',
    desert_oasis: '沙漠綠洲', snow_village: '雪村', swamp_hut: '沼澤小屋',
    academy: '魔法學院', elven_grove: '精靈林地', dwarven_hold: '矮人要塞',
    pirate_cove: '海盜灣', monastery: '修道院', frontier_outpost: '邊境哨站',
    floating_isles: '浮空島', volcanic_forge: '火山熔爐', wilderness: '荒野',
    dungeon: '地城', player_house: '玩家小屋'
  };
  function stationsInZone(zoneId) {
    var ids = ZONE_STATIONS[zoneId];
    if (!ids) return [];
    return ids.map(function (id) { return deepClone(STATIONS[id]); });
  }
  function stationIdsInZone(zoneId) {
    return (ZONE_STATIONS[zoneId] || []).slice();
  }
  function zoneHasStation(zoneId, stationId) {
    if (stationId === 'none' || !stationId) return true;
    return stationIdsInZone(zoneId).indexOf(stationId) >= 0;
  }
  function zonesWithStation(stationId) {
    return keys(ZONE_STATIONS).filter(function (z) {
      return ZONE_STATIONS[z].indexOf(stationId) >= 0;
    }).map(function (z) { return { zoneId: z, name: ZONE_NAMES[z] || z }; });
  }
  function stationInfo(stationId) {
    return STATIONS[stationId] ? deepClone(STATIONS[stationId]) : null;
  }

  // ============================================================
  // 專業定義
  // ============================================================
  var PROFESSIONS = {
    smithing: {
      id: 'smithing', name: '鍛造', icon: '⚒️',
      desc: '熔煉礦石成錠,鍛造武器、防具與工具。高等鍛造能打出大師之作。',
      stations: ['forge'], primaryStats: ['str'], trainerZone: 'capital_city'
    },
    alchemy: {
      id: 'alchemy', name: '煉金', icon: '🧪',
      desc: '調配回復藥水、增益靈藥與爆裂物,戰鬥與探索的後勤核心。',
      stations: ['alchemy_table'], primaryStats: ['int'], trainerZone: 'academy'
    },
    enchanting: {
      id: 'enchanting', name: '附魔', icon: '✨',
      desc: '分解魔法裝備取得精華,將屬性銘刻進裝備、卷軸與符文。',
      stations: ['enchanting_altar'], primaryStats: ['int', 'wis'], trainerZone: 'academy'
    },
    cooking: {
      id: 'cooking', name: '烹飪', icon: '🍲',
      desc: '把食材與漁獲變成帶增益效果的料理,吃飽才有力氣打怪。',
      stations: ['campfire'], primaryStats: ['vit'], trainerZone: 'harbor_town'
    },
    gathering: {
      id: 'gathering', name: '採集', icon: '⛏️',
      desc: '挖礦、採藥、伐木、剝皮與釣魚,所有製作鏈的源頭。',
      stations: ['none'], primaryStats: ['dex', 'vit'], trainerZone: 'forest_camp'
    }
  };
  var PROFESSION_IDS = ['smithing', 'alchemy', 'enchanting', 'cooking', 'gathering'];
  var MAX_PROFESSION_LEVEL = 50;
  function isProfession(id) { return hasOwn(PROFESSIONS, id); }
  function professionInfo(id) {
    return PROFESSIONS[id] ? deepClone(PROFESSIONS[id]) : null;
  }
  function professionName(id) {
    return PROFESSIONS[id] ? PROFESSIONS[id].name : String(id || '');
  }

  // ============================================================
  // 經驗曲線:1..50 級,每級所需經驗以冪次成長,累計表開機預算
  // ============================================================
  function xpToNextRaw(level) {
    // 從 level 升到 level+1 所需經驗
    return Math.round(90 * Math.pow(level, 1.52) + 40 * level);
  }
  var XP_TABLE = [0, 0]; // XP_TABLE[level] = 到達該級的累計經驗
  (function buildXpTable() {
    var acc = 0;
    for (var lv = 2; lv <= MAX_PROFESSION_LEVEL; lv++) {
      acc += xpToNextRaw(lv - 1);
      XP_TABLE[lv] = acc;
    }
  })();
  function professionXpForLevel(level) {
    level = clampInt(level, 1, MAX_PROFESSION_LEVEL);
    return XP_TABLE[level];
  }
  function professionLevel(xp) {
    xp = isNum(xp) ? Math.max(0, xp) : 0;
    var lo = 1, hi = MAX_PROFESSION_LEVEL;
    while (lo < hi) {
      var mid = Math.ceil((lo + hi) / 2);
      if (XP_TABLE[mid] <= xp) lo = mid; else hi = mid - 1;
    }
    return lo;
  }
  function xpToNextLevel(level) {
    level = clampInt(level, 1, MAX_PROFESSION_LEVEL);
    if (level >= MAX_PROFESSION_LEVEL) return 0;
    return XP_TABLE[level + 1] - XP_TABLE[level];
  }
  function professionProgress(xp) {
    xp = isNum(xp) ? Math.max(0, xp) : 0;
    var level = professionLevel(xp);
    var base = XP_TABLE[level];
    var next = level >= MAX_PROFESSION_LEVEL ? base : XP_TABLE[level + 1];
    var into = xp - base;
    var span = next - base;
    return {
      level: level, xp: xp, xpIntoLevel: into,
      xpForNextLevel: span, xpRemaining: Math.max(0, span - into),
      ratio: span > 0 ? clamp(into / span, 0, 1) : 1,
      isMax: level >= MAX_PROFESSION_LEVEL
    };
  }
  // 專業稱號:依等級分段
  var PROFESSION_TITLES = [
    { minLevel: 1, title: '學徒' }, { minLevel: 5, title: '見習工匠' },
    { minLevel: 10, title: '工匠' }, { minLevel: 15, title: '熟練工匠' },
    { minLevel: 20, title: '專家' }, { minLevel: 25, title: '大師' },
    { minLevel: 30, title: '宗師' }, { minLevel: 35, title: '傳奇工匠' },
    { minLevel: 40, title: '神匠' }, { minLevel: 45, title: '造物者' },
    { minLevel: 50, title: '造物之神' }
  ];
  function professionTitle(level) {
    level = clampInt(level, 1, MAX_PROFESSION_LEVEL);
    var title = PROFESSION_TITLES[0].title;
    PROFESSION_TITLES.forEach(function (t) {
      if (level >= t.minLevel) title = t.title;
    });
    return title;
  }
  function nextTitleAt(level) {
    for (var i = 0; i < PROFESSION_TITLES.length; i++) {
      if (PROFESSION_TITLES[i].minLevel > level) return deepClone(PROFESSION_TITLES[i]);
    }
    return null;
  }

  // ============================================================
  // 專業里程碑加成(被動):每 5 級解鎖一項,累計生效
  // ============================================================
  var PROFESSION_PERKS = {
    smithing: [
      { level: 5, id: 'smith_steady', name: '穩定的錘擊', desc: '鍛造品質機率 +2%', qualityBonus: 0.02 },
      { level: 10, id: 'smith_salvage', name: '廢料回收', desc: '暴擊製作機率 +2%', critBonus: 0.02 },
      { level: 15, id: 'smith_efficient', name: '爐火純青', desc: '鍛造經驗 +10%', xpBonus: 0.10 },
      { level: 20, id: 'smith_master_eye', name: '大師之眼', desc: '大師之作機率 +1.5%', masterworkBonus: 0.015 },
      { level: 25, id: 'smith_legendary', name: '傳說之手', desc: '傳說工藝機率 +0.4%', legendaryBonus: 0.004 },
      { level: 30, id: 'smith_thrifty', name: '精打細算', desc: '暴擊製作機率 +3%', critBonus: 0.03 },
      { level: 40, id: 'smith_grand', name: '宗師鍛造', desc: '鍛造品質機率 +4%', qualityBonus: 0.04 },
      { level: 50, id: 'smith_godhand', name: '造物之手', desc: '大師之作 +3%、傳說工藝 +0.8%', masterworkBonus: 0.03, legendaryBonus: 0.008 }
    ],
    alchemy: [
      { level: 5, id: 'alch_precise', name: '精準計量', desc: '煉金品質機率 +2%', qualityBonus: 0.02 },
      { level: 10, id: 'alch_double', name: '雙倍蒸餾', desc: '暴擊製作機率 +2%', critBonus: 0.02 },
      { level: 15, id: 'alch_insight', name: '藥理洞察', desc: '煉金經驗 +10%', xpBonus: 0.10 },
      { level: 20, id: 'alch_potent', name: '濃縮精華', desc: '大師之作機率 +1.5%', masterworkBonus: 0.015 },
      { level: 25, id: 'alch_philosopher', name: '賢者之石', desc: '傳說工藝機率 +0.4%', legendaryBonus: 0.004 },
      { level: 30, id: 'alch_thrifty', name: '滴滴珍貴', desc: '暴擊製作機率 +3%', critBonus: 0.03 },
      { level: 40, id: 'alch_grand', name: '宗師煉金', desc: '煉金品質機率 +4%', qualityBonus: 0.04 },
      { level: 50, id: 'alch_elixir_god', name: '不死藥師', desc: '大師之作 +3%、傳說工藝 +0.8%', masterworkBonus: 0.03, legendaryBonus: 0.008 }
    ],
    enchanting: [
      { level: 5, id: 'ench_focus', name: '專注銘刻', desc: '附魔品質機率 +2%', qualityBonus: 0.02 },
      { level: 10, id: 'ench_residue', name: '殘渣回收', desc: '暴擊製作機率 +2%', critBonus: 0.02 },
      { level: 15, id: 'ench_attune', name: '魔力調和', desc: '附魔經驗 +10%', xpBonus: 0.10 },
      { level: 20, id: 'ench_rune_master', name: '符文大師', desc: '大師之作機率 +1.5%', masterworkBonus: 0.015 },
      { level: 25, id: 'ench_arcane', name: '奧術共鳴', desc: '傳說工藝機率 +0.4%', legendaryBonus: 0.004 },
      { level: 30, id: 'ench_thrifty', name: '精華節約', desc: '暴擊製作機率 +3%', critBonus: 0.03 },
      { level: 40, id: 'ench_grand', name: '宗師附魔', desc: '附魔品質機率 +4%', qualityBonus: 0.04 },
      { level: 50, id: 'ench_weaver', name: '命運織者', desc: '大師之作 +3%、傳說工藝 +0.8%', masterworkBonus: 0.03, legendaryBonus: 0.008 }
    ],
    cooking: [
      { level: 5, id: 'cook_season', name: '調味直覺', desc: '烹飪品質機率 +2%', qualityBonus: 0.02 },
      { level: 10, id: 'cook_leftovers', name: '剩菜利用', desc: '暴擊製作機率 +2%', critBonus: 0.02 },
      { level: 15, id: 'cook_palate', name: '味覺敏銳', desc: '烹飪經驗 +10%', xpBonus: 0.10 },
      { level: 20, id: 'cook_chef', name: '主廚手藝', desc: '大師之作機率 +1.5%', masterworkBonus: 0.015 },
      { level: 25, id: 'cook_legendary', name: '傳說食譜', desc: '傳說工藝機率 +0.4%', legendaryBonus: 0.004 },
      { level: 30, id: 'cook_thrifty', name: '不浪費食材', desc: '暴擊製作機率 +3%', critBonus: 0.03 },
      { level: 40, id: 'cook_grand', name: '宗師廚藝', desc: '烹飪品質機率 +4%', qualityBonus: 0.04 },
      { level: 50, id: 'cook_god_tongue', name: '食神降臨', desc: '大師之作 +3%、傳說工藝 +0.8%', masterworkBonus: 0.03, legendaryBonus: 0.008 }
    ],
    gathering: [
      { level: 5, id: 'gath_eye', name: '眼明手快', desc: '採集額外產出機率 +5%', yieldBonus: 0.05 },
      { level: 10, id: 'gath_rare', name: '尋寶直覺', desc: '稀有發現機率 +2%', rareBonus: 0.02 },
      { level: 15, id: 'gath_efficient', name: '熟能生巧', desc: '採集經驗 +10%', xpBonus: 0.10 },
      { level: 20, id: 'gath_bountiful', name: '豐收', desc: '採集額外產出機率 +8%', yieldBonus: 0.08 },
      { level: 25, id: 'gath_lucky', name: '幸運之手', desc: '稀有發現機率 +3%', rareBonus: 0.03 },
      { level: 30, id: 'gath_master', name: '採集大師', desc: '採集額外產出機率 +10%', yieldBonus: 0.10 },
      { level: 40, id: 'gath_grand', name: '宗師採集', desc: '稀有發現機率 +4%', rareBonus: 0.04 },
      { level: 50, id: 'gath_nature', name: '自然之子', desc: '額外產出 +15%、稀有發現 +5%', yieldBonus: 0.15, rareBonus: 0.05 }
    ]
  };
  function perksFor(profession, level) {
    var list = PROFESSION_PERKS[profession] || [];
    return list.filter(function (p) { return level >= p.level; }).map(deepClone);
  }
  function nextPerk(profession, level) {
    var list = PROFESSION_PERKS[profession] || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].level > level) return deepClone(list[i]);
    }
    return null;
  }
  function professionBonuses(char, profession) {
    var level = professionLevelOf(char, profession);
    var bonus = {
      qualityBonus: 0, critBonus: 0, xpBonus: 0,
      masterworkBonus: 0, legendaryBonus: 0, yieldBonus: 0, rareBonus: 0
    };
    (PROFESSION_PERKS[profession] || []).forEach(function (p) {
      if (level < p.level) return;
      keys(bonus).forEach(function (k) {
        if (isNum(p[k])) bonus[k] += p[k];
      });
    });
    return bonus;
  }

  // ============================================================
  // 角色專業狀態:char.professions[prof] = {xp, level}
  // 容忍舊形狀:數字(視為 xp)或缺席(視為 1 級 0 經驗)
  // ============================================================
  function readProfessionXp(char, profession) {
    if (!char || !isObj(char.professions)) return 0;
    var entry = char.professions[profession];
    if (isNum(entry)) return Math.max(0, entry);
    if (isObj(entry) && isNum(entry.xp)) return Math.max(0, entry.xp);
    if (isObj(entry) && isNum(entry.level)) return XP_TABLE[clampInt(entry.level, 1, MAX_PROFESSION_LEVEL)];
    return 0;
  }
  function professionLevelOf(char, profession) {
    return professionLevel(readProfessionXp(char, profession));
  }
  function ensureProfession(char, profession) {
    if (!isObj(char.professions)) char.professions = {};
    var xp = readProfessionXp(char, profession);
    if (!isObj(char.professions[profession])) {
      char.professions[profession] = { xp: xp, level: professionLevel(xp) };
    } else {
      char.professions[profession].xp = xp;
      char.professions[profession].level = professionLevel(xp);
    }
    return char.professions[profession];
  }
  function professionState(char, profession) {
    var xp = readProfessionXp(char, profession);
    var prog = professionProgress(xp);
    return {
      profession: profession, name: professionName(profession),
      icon: PROFESSIONS[profession] ? PROFESSIONS[profession].icon : '',
      level: prog.level, xp: xp, title: professionTitle(prog.level),
      xpIntoLevel: prog.xpIntoLevel, xpForNextLevel: prog.xpForNextLevel,
      xpRemaining: prog.xpRemaining, ratio: round4(prog.ratio), isMax: prog.isMax,
      perks: perksFor(profession, prog.level),
      nextPerk: nextPerk(profession, prog.level),
      bonuses: professionBonuses(char, profession)
    };
  }
  function allProfessionStates(char) {
    return PROFESSION_IDS.map(function (p) { return professionState(char, p); });
  }
  function totalProfessionLevel(char) {
    return sumBy(PROFESSION_IDS, function (p) { return professionLevelOf(char, p); });
  }
  function bestProfession(char) {
    var best = null;
    PROFESSION_IDS.forEach(function (p) {
      var st = professionState(char, p);
      if (!best || st.level > best.level || (st.level === best.level && st.xp > best.xp)) best = st;
    });
    return best;
  }

  // ============================================================
  // 物品名稱/價格提示表(材料與中間產物;成品優先查兄弟模組 RPG.ITEMS)
  // 形狀:id -> [名稱, 圖示, 參考價, 分類]
  // ============================================================
  var ITEM_INFO_RAW = {
    copper_ore: ['銅礦', '🪨', 4, 'ore'], tin_ore: ['錫礦', '🪨', 5, 'ore'],
    iron_ore: ['鐵礦', '🪨', 9, 'ore'], silver_ore: ['銀礦', '🪨', 26, 'ore'],
    gold_ore: ['金礦', '🪨', 60, 'ore'], mithril_ore: ['秘銀礦', '💠', 140, 'ore'],
    coal: ['煤炭', '⬛', 3, 'ore'], obsidian_shard: ['黑曜石碎片', '🖤', 45, 'ore'],
    stone_rough: ['粗石', '🪨', 1, 'ore'], crystal_arcane: ['奧術水晶', '🔮', 80, 'gem'],
    gem_ruby: ['紅寶石', '♦️', 120, 'gem'], gem_sapphire: ['藍寶石', '🔷', 115, 'gem'],
    gem_emerald: ['祖母綠', '🟢', 110, 'gem'], gem_diamond: ['鑽石', '💎', 320, 'gem'],
    gem_amber: ['琥珀', '🟠', 55, 'gem'], pearl: ['珍珠', '⚪', 70, 'gem'],
    herb_mint: ['薄荷', '🌿', 3, 'herb'], herb_sage: ['鼠尾草', '🌿', 5, 'herb'],
    herb_moonpetal: ['月瓣花', '🌸', 22, 'herb'], herb_firebloom: ['火焰花', '🌺', 18, 'herb'],
    herb_frostleaf: ['霜葉草', '🍃', 18, 'herb'], herb_ginseng: ['人參', '🫚', 65, 'herb'],
    mushroom_glow: ['發光菇', '🍄', 14, 'herb'], mushroom_common: ['野菇', '🍄', 4, 'food'],
    wood_pine: ['松木', '🪵', 3, 'wood'], wood_oak: ['橡木', '🪵', 6, 'wood'],
    wood_ancient: ['古樹木', '🌳', 48, 'wood'], leather: ['皮革', '🟫', 7, 'leather'],
    thick_leather: ['厚皮革', '🟤', 20, 'leather'], dragon_scale: ['龍鱗', '🐉', 260, 'rare'],
    cloth_linen: ['亞麻布', '🧵', 5, 'cloth'], cloth_silk: ['絲綢', '🧶', 30, 'cloth'],
    spider_silk: ['蜘蛛絲', '🕸️', 16, 'cloth'], wool: ['羊毛', '🐑', 4, 'cloth'],
    bone_fragment: ['骨頭碎片', '🦴', 3, 'monster'], wolf_fang: ['狼牙', '🦷', 11, 'monster'],
    slime_gel: ['史萊姆膠', '🟢', 6, 'monster'], bat_wing: ['蝙蝠翅膀', '🦇', 8, 'monster'],
    elemental_fire: ['火焰元素精華', '🔥', 55, 'elemental'],
    elemental_water: ['水元素精華', '💧', 55, 'elemental'],
    elemental_earth: ['土元素精華', '🌍', 55, 'elemental'],
    elemental_air: ['風元素精華', '🌪️', 55, 'elemental'],
    essence_magic: ['魔法精華', '✨', 25, 'essence'],
    essence_greater: ['高等魔法精華', '🌟', 85, 'essence'],
    essence_legendary: ['傳說精華', '💫', 300, 'essence'],
    ingot_copper: ['銅錠', '🟧', 12, 'ingot'], ingot_bronze: ['青銅錠', '🟫', 20, 'ingot'],
    ingot_iron: ['鐵錠', '⬜', 26, 'ingot'], ingot_steel: ['鋼錠', '🔩', 62, 'ingot'],
    ingot_silver: ['銀錠', '⚪', 74, 'ingot'], ingot_gold: ['金錠', '🟨', 170, 'ingot'],
    ingot_mithril: ['秘銀錠', '💠', 380, 'ingot'], plank_oak: ['橡木板', '🪵', 16, 'wood'],
    leather_cured: ['鞣製皮革', '🟫', 18, 'leather'], cloth_bolt: ['布卷', '🧵', 14, 'cloth'],
    scroll_blank: ['空白卷軸', '📜', 12, 'enchanting'], rune_blank: ['空白符石', '🪨', 20, 'enchanting'],
    potion_base: ['藥劑基底', '🧪', 10, 'alchemy'], flask_water: ['清水瓶', '💧', 1, 'alchemy'],
    oil: ['油脂', '🫒', 5, 'alchemy'], flux: ['助熔劑', '🧂', 4, 'smithing'],
    salt: ['鹽', '🧂', 2, 'food'], flour: ['麵粉', '🌾', 3, 'food'],
    egg: ['雞蛋', '🥚', 2, 'food'], milk: ['牛奶', '🥛', 4, 'food'],
    honey: ['蜂蜜', '🍯', 9, 'food'], sugar: ['砂糖', '🍬', 4, 'food'],
    rice: ['米', '🍚', 3, 'food'], barley: ['大麥', '🌾', 3, 'food'],
    apple: ['蘋果', '🍎', 3, 'food'], berry_wild: ['野莓', '🫐', 5, 'food'],
    vegetable_potato: ['馬鈴薯', '🥔', 2, 'food'], vegetable_carrot: ['胡蘿蔔', '🥕', 2, 'food'],
    vegetable_onion: ['洋蔥', '🧅', 2, 'food'], spice_pepper: ['胡椒', '🌶️', 6, 'food'],
    meat_boar: ['野豬肉', '🥩', 8, 'food'], meat_venison: ['鹿肉', '🍖', 14, 'food'],
    meat_dragon: ['龍肉', '🐲', 220, 'rare'], noodle_dry: ['乾麵條', '🍜', 4, 'food'],
    herb_bundle: ['藥草束', '💐', 16, 'herb'], dried_herbs: ['乾燥藥草', '🍂', 24, 'herb'],
    bait_worm: ['蚯蚓餌', '🪱', 2, 'fishing'], bait_lure: ['擬餌', '🎣', 18, 'fishing'],
    pickaxe_iron: ['鐵鎬', '⛏️', 90, 'tool'], axe_woodcutting: ['伐木斧', '🪓', 70, 'tool'],
    sickle_herbalism: ['採藥鐮', '🌙', 55, 'tool'], knife_skinning: ['剝皮刀', '🔪', 60, 'tool'],
    fishing_rod: ['釣竿', '🎣', 65, 'tool'], fishing_rod_master: ['大師釣竿', '🎣', 420, 'tool']
  };
  var ITEM_INFO = {};
  keys(ITEM_INFO_RAW).forEach(function (id) {
    var r = ITEM_INFO_RAW[id];
    ITEM_INFO[id] = { id: id, name: r[0], icon: r[1], price: r[2], category: r[3] };
  });
  function siblingItemDef(itemId) {
    var pools = [RPG.ITEMS, RPG.ITEM_DEFS, RPG.ITEM_DATABASE, RPG.items];
    for (var i = 0; i < pools.length; i++) {
      var pool = pools[i];
      if (isObj(pool) && isObj(pool[itemId])) return pool[itemId];
      if (Array.isArray(pool)) {
        for (var j = 0; j < pool.length; j++) {
          if (pool[j] && (pool[j].id === itemId || pool[j].itemId === itemId)) return pool[j];
        }
      }
    }
    if (typeof RPG.getItemDef === 'function') {
      try { var d = RPG.getItemDef(itemId); if (isObj(d)) return d; } catch (e) { /* 忽略 */ }
    }
    return null;
  }
  function prettifyItemId(itemId) {
    return String(itemId || '').split('_').map(function (w) {
      return w ? w.charAt(0).toUpperCase() + w.slice(1) : w;
    }).join(' ');
  }
  function itemName(itemId) {
    var def = siblingItemDef(itemId);
    if (def && isStr(def.name)) return def.name;
    if (ITEM_INFO[itemId]) return ITEM_INFO[itemId].name;
    if (typeof RECIPES !== 'undefined' && RECIPES) {
      var ids = keys(RECIPES);
      for (var i = 0; i < ids.length; i++) {
        if (RECIPES[ids[i]].output.itemId === itemId) return RECIPES[ids[i]].name;
      }
    }
    if (typeof FISH !== 'undefined' && FISH) {
      for (var f = 0; f < FISH.length; f++) if (FISH[f].id === itemId) return FISH[f].name;
    }
    return prettifyItemId(itemId);
  }
  function itemIcon(itemId) {
    var def = siblingItemDef(itemId);
    if (def && isStr(def.icon)) return def.icon;
    if (ITEM_INFO[itemId]) return ITEM_INFO[itemId].icon;
    return '📦';
  }
  function itemCategory(itemId) {
    var def = siblingItemDef(itemId);
    if (def && isStr(def.category || def.type)) return def.category || def.type;
    if (ITEM_INFO[itemId]) return ITEM_INFO[itemId].category;
    var id = String(itemId || '');
    if (/^sword_|^axe_|^dagger_|^mace_|^bow_|^staff_|^wand_/.test(id)) return 'weapon';
    if (/^helm_|^chest_|^boots_|^gloves_|^shield_|^armor_/.test(id)) return 'armor';
    if (/^ring_|^amulet_/.test(id)) return 'accessory';
    if (/^potion_|^elixir_|^flask_/.test(id)) return 'potion';
    if (/^bomb_/.test(id)) return 'bomb';
    if (/^scroll_|^rune_/.test(id)) return 'enchanting';
    if (/^fish_/.test(id)) return 'fish';
    if (/^herb_/.test(id)) return 'herb';
    if (/_ore$/.test(id)) return 'ore';
    if (/^ingot_/.test(id)) return 'ingot';
    if (/^essence_/.test(id)) return 'essence';
    if (/^gem_/.test(id)) return 'gem';
    return 'misc';
  }
  // 參考價格:兄弟模組定義 > 提示表 > 依分類與階級關鍵字估算(示意)
  function itemPrice(itemId) {
    var def = siblingItemDef(itemId);
    if (def) {
      if (isNum(def.price)) return def.price;
      if (isNum(def.value)) return def.value;
      if (isNum(def.sellPrice)) return Math.round(def.sellPrice / 0.25);
    }
    if (ITEM_INFO[itemId]) return ITEM_INFO[itemId].price;
    var id = String(itemId || '');
    var base = { weapon: 90, armor: 80, accessory: 110, potion: 35, bomb: 45,
      enchanting: 60, fish: 12, herb: 6, ore: 10, ingot: 30, essence: 30,
      gem: 90, misc: 15 }[itemCategory(id)] || 15;
    var mult = 1;
    if (/mithril|dragon|legendary|diamond/.test(id)) mult = 6;
    else if (/gold|arcane|moon|greater/.test(id)) mult = 3;
    else if (/steel|silver|large|master/.test(id)) mult = 2;
    else if (/iron|medium/.test(id)) mult = 1.4;
    else if (/copper|small|common/.test(id)) mult = 0.7;
    return Math.round(base * mult);
  }

  // ============================================================
  // 配方資料(≥72;材料/產出皆 snake_case itemId)
  // R(id, 名稱, 圖示, 專業, 等級, 製作站, 學習來源, 學習價, 經驗,
  //   [[材料, 數量]...], [產出, 數量], 說明, 標籤)
  // ============================================================
  var RECIPES = {};
  function R(id, name, icon, profession, levelReq, station, learnedFrom, price, xp,
             materials, output, desc, tags) {
    RECIPES[id] = {
      id: id, name: name, icon: icon, profession: profession,
      levelReq: levelReq, station: station, learnedFrom: learnedFrom,
      price: price, xp: xp,
      materials: materials.map(function (m) { return { itemId: m[0], qty: m[1] }; }),
      output: { itemId: output[0], qty: output[1] },
      desc: desc, tags: tags || []
    };
  }
  // ---- 鍛造:熔煉 ----
  R('smelt_copper', '熔煉銅錠', '🟧', 'smithing', 1, 'forge', 'default', 0, 12,
    [['copper_ore', 2]], ['ingot_copper', 1], '將銅礦熔成銅錠,鍛造的起點。', ['smelt']);
  R('smelt_bronze', '熔煉青銅錠', '🟫', 'smithing', 3, 'forge', 'default', 0, 20,
    [['copper_ore', 2], ['tin_ore', 1]], ['ingot_bronze', 1], '銅與錫的合金,比純銅堅韌。', ['smelt']);
  R('smelt_iron', '熔煉鐵錠', '⬜', 'smithing', 5, 'forge', 'default', 0, 32,
    [['iron_ore', 2], ['coal', 1]], ['ingot_iron', 1], '鐵礦與煤炭在高溫下化為鐵錠。', ['smelt']);
  R('smelt_steel', '熔煉鋼錠', '🔩', 'smithing', 12, 'forge', 'trainer', 120, 70,
    [['ingot_iron', 1], ['coal', 2], ['flux', 1]], ['ingot_steel', 1], '二次精煉的鋼,武器防具的上選。', ['smelt']);
  R('smelt_silver', '熔煉銀錠', '⚪', 'smithing', 15, 'forge', 'default', 0, 85,
    [['silver_ore', 2]], ['ingot_silver', 1], '銀錠對亡靈與狼人有額外殺傷力。', ['smelt']);
  R('smelt_gold', '熔煉金錠', '🟨', 'smithing', 18, 'forge', 'trainer', 260, 110,
    [['gold_ore', 2]], ['ingot_gold', 1], '金錠多用於飾品與附魔導體。', ['smelt']);
  R('smelt_mithril', '熔煉秘銀錠', '💠', 'smithing', 25, 'forge', 'trainer', 600, 180,
    [['mithril_ore', 2], ['coal', 2]], ['ingot_mithril', 1], '輕如羽毛、堅逾鋼鐵的傳說金屬。', ['smelt']);
  // ---- 鍛造:武器 ----
  R('forge_dagger_copper', '銅匕首', '🗡️', 'smithing', 2, 'forge', 'default', 0, 22,
    [['ingot_copper', 1], ['leather', 1]], ['dagger_copper', 1], '新手刺客的入門短刃。', ['weapon', 'dagger']);
  R('forge_sword_copper', '銅劍', '⚔️', 'smithing', 2, 'forge', 'default', 0, 26,
    [['ingot_copper', 2], ['wood_pine', 1]], ['sword_copper', 1], '樸實可靠的銅製長劍。', ['weapon', 'sword']);
  R('forge_sword_iron', '鐵劍', '⚔️', 'smithing', 6, 'forge', 'default', 0, 48,
    [['ingot_iron', 2], ['leather', 1]], ['sword_iron', 1], '士兵與冒險者的標準配劍。', ['weapon', 'sword']);
  R('forge_axe_iron', '鐵戰斧', '🪓', 'smithing', 7, 'forge', 'default', 0, 55,
    [['ingot_iron', 2], ['wood_oak', 1]], ['axe_iron', 1], '勢大力沉,一斧破盾。', ['weapon', 'axe']);
  R('forge_mace_iron', '鐵釘頭錘', '🔨', 'smithing', 7, 'forge', 'default', 0, 55,
    [['ingot_iron', 2], ['wood_oak', 1]], ['mace_iron', 1], '對付骷髏與重甲的利器。', ['weapon', 'mace']);
  R('craft_bow_oak', '橡木長弓', '🏹', 'smithing', 6, 'none', 'default', 0, 46,
    [['plank_oak', 2], ['spider_silk', 1]], ['bow_oak', 1], '以蜘蛛絲為弦的橡木長弓。', ['weapon', 'bow']);
  R('forge_sword_steel', '鋼劍', '⚔️', 'smithing', 14, 'forge', 'trainer', 200, 105,
    [['ingot_steel', 2], ['leather_cured', 1], ['gem_amber', 1]], ['sword_steel', 1],
    '鋼刃配琥珀劍格,騎士的最愛。', ['weapon', 'sword']);
  R('forge_sword_silver', '銀劍', '⚔️', 'smithing', 18, 'forge', 'drop', 0, 140,
    [['ingot_silver', 2], ['ingot_steel', 1], ['herb_moonpetal', 1]], ['sword_silver', 1],
    '獵魔人傳承的銀劍,配方多半來自戰利品。', ['weapon', 'sword']);
  R('forge_sword_mithril', '秘銀劍', '⚔️', 'smithing', 28, 'forge', 'trainer', 900, 240,
    [['ingot_mithril', 2], ['leather_cured', 1], ['gem_sapphire', 1]], ['sword_mithril', 1],
    '揮舞時幾乎感覺不到重量。', ['weapon', 'sword']);
  R('forge_dragon_slayer', '屠龍劍', '🐉', 'smithing', 40, 'forge', 'quest', 0, 520,
    [['ingot_mithril', 3], ['dragon_scale', 2], ['gem_diamond', 1], ['elemental_fire', 1]],
    ['sword_dragon_slayer', 1], '以龍鱗為鞘、鑽石為心的傳說之劍。', ['weapon', 'sword', 'legendary']);
  // ---- 鍛造:防具與飾品、工具 ----
  R('forge_shield_iron', '鐵盾', '🛡️', 'smithing', 8, 'forge', 'default', 0, 60,
    [['ingot_iron', 2], ['plank_oak', 1]], ['shield_iron', 1], '能擋下大多數物理攻擊。', ['armor', 'shield']);
  R('forge_helm_iron', '鐵盔', '⛑️', 'smithing', 8, 'forge', 'default', 0, 58,
    [['ingot_iron', 2], ['leather', 1]], ['helm_iron', 1], '保護腦袋,打怪必備。', ['armor', 'helm']);
  R('forge_boots_iron', '鐵靴', '🥾', 'smithing', 9, 'forge', 'default', 0, 62,
    [['ingot_iron', 1], ['leather_cured', 1]], ['boots_iron', 1], '踩到陷阱也不怕。', ['armor', 'boots']);
  R('forge_chest_iron', '鐵胸甲', '🦺', 'smithing', 10, 'forge', 'default', 0, 78,
    [['ingot_iron', 4], ['leather_cured', 1]], ['chest_iron', 1], '完整的鐵製胸甲。', ['armor', 'chest']);
  R('forge_chest_steel', '鋼胸甲', '🦺', 'smithing', 16, 'forge', 'trainer', 320, 130,
    [['ingot_steel', 4], ['thick_leather', 1]], ['chest_steel', 1], '鋼板與厚皮的雙重防護。', ['armor', 'chest']);
  R('forge_chest_mithril', '秘銀胸甲', '🦺', 'smithing', 30, 'forge', 'quest', 0, 300,
    [['ingot_mithril', 4], ['cloth_silk', 2], ['essence_greater', 1]], ['chest_mithril', 1],
    '輕盈如衣、堅固如堡。', ['armor', 'chest']);
  R('forge_ring_silver', '銀戒指', '💍', 'smithing', 16, 'forge', 'default', 0, 95,
    [['ingot_silver', 1], ['gem_ruby', 1]], ['ring_silver', 1], '鑲著紅寶石的銀戒。', ['accessory', 'ring']);
  R('forge_amulet_gold', '金護符', '📿', 'smithing', 22, 'forge', 'trainer', 450, 165,
    [['ingot_gold', 1], ['gem_emerald', 1], ['spider_silk', 1]], ['amulet_gold', 1],
    '祖母綠護符,據說能帶來好運。', ['accessory', 'amulet']);
  R('forge_pickaxe_iron', '鐵鎬', '⛏️', 'smithing', 5, 'forge', 'default', 0, 40,
    [['ingot_iron', 2], ['wood_oak', 1]], ['pickaxe_iron', 1], '挖礦必備工具。', ['tool']);
  // ---- 煉金 ----
  R('brew_potion_base', '藥劑基底', '🧪', 'alchemy', 1, 'alchemy_table', 'default', 0, 10,
    [['flask_water', 1], ['herb_mint', 1]], ['potion_base', 2], '大多數藥劑的共同基底。', ['base']);
  R('brew_potion_hp_small', '小型回復藥水', '🧪', 'alchemy', 1, 'alchemy_table', 'default', 0, 16,
    [['potion_base', 1], ['herb_mint', 1]], ['potion_hp_small', 1], '回復少量生命值。', ['potion', 'heal']);
  R('brew_potion_mp_small', '小型魔力藥水', '🔵', 'alchemy', 2, 'alchemy_table', 'default', 0, 18,
    [['potion_base', 1], ['herb_sage', 1]], ['potion_mp_small', 1], '回復少量魔力值。', ['potion', 'mana']);
  R('brew_antidote', '解毒劑', '💚', 'alchemy', 4, 'alchemy_table', 'default', 0, 30,
    [['potion_base', 1], ['mushroom_glow', 1], ['herb_mint', 1]], ['antidote', 1],
    '解除中毒狀態。', ['potion', 'cure']);
  R('brew_potion_hp_medium', '中型回復藥水', '🧪', 'alchemy', 8, 'alchemy_table', 'default', 0, 55,
    [['potion_base', 1], ['herb_sage', 2], ['honey', 1]], ['potion_hp_medium', 1],
    '回復中量生命值。', ['potion', 'heal']);
  R('brew_potion_mp_medium', '中型魔力藥水', '🔵', 'alchemy', 9, 'alchemy_table', 'default', 0, 58,
    [['potion_base', 1], ['herb_moonpetal', 1]], ['potion_mp_medium', 1],
    '回復中量魔力值。', ['potion', 'mana']);
  R('brew_elixir_strength', '力量靈藥', '💪', 'alchemy', 10, 'alchemy_table', 'trainer', 150, 75,
    [['potion_base', 1], ['wolf_fang', 1], ['herb_firebloom', 1]], ['elixir_strength', 1],
    '暫時提升力量。', ['elixir', 'buff']);
  R('brew_elixir_agility', '敏捷靈藥', '🌀', 'alchemy', 10, 'alchemy_table', 'trainer', 150, 75,
    [['potion_base', 1], ['bat_wing', 1], ['herb_mint', 2]], ['elixir_agility', 1],
    '暫時提升敏捷。', ['elixir', 'buff']);
  R('brew_elixir_intellect', '智力靈藥', '🧠', 'alchemy', 12, 'alchemy_table', 'trainer', 180, 88,
    [['potion_base', 1], ['crystal_arcane', 1], ['herb_sage', 1]], ['elixir_intellect', 1],
    '暫時提升智力。', ['elixir', 'buff']);
  R('brew_elixir_vitality', '活力靈藥', '❤️', 'alchemy', 12, 'alchemy_table', 'default', 0, 88,
    [['potion_base', 1], ['herb_ginseng', 1], ['honey', 1]], ['elixir_vitality', 1],
    '暫時提升體力上限。', ['elixir', 'buff']);
  R('brew_bomb_small', '小型爆裂物', '💣', 'alchemy', 6, 'alchemy_table', 'default', 0, 44,
    [['coal', 2], ['oil', 1], ['stone_rough', 1]], ['bomb_small', 2],
    '投擲造成範圍火焰傷害,小心別炸到自己。', ['bomb']);
  R('brew_weapon_oil', '武器油', '🫒', 'alchemy', 7, 'alchemy_table', 'default', 0, 50,
    [['oil', 2], ['herb_firebloom', 1]], ['weapon_oil', 1],
    '塗抹武器,暫時附加火焰傷害。', ['buff', 'weapon']);
  R('brew_resistance_fire', '抗火藥劑', '🔥', 'alchemy', 14, 'alchemy_table', 'trainer', 220, 100,
    [['potion_base', 1], ['elemental_water', 1], ['herb_frostleaf', 1]], ['potion_resist_fire', 1],
    '暫時提升火焰抗性。', ['potion', 'resist']);
  R('brew_resistance_frost', '抗寒藥劑', '❄️', 'alchemy', 14, 'alchemy_table', 'trainer', 220, 100,
    [['potion_base', 1], ['elemental_fire', 1], ['herb_firebloom', 1]], ['potion_resist_frost', 1],
    '暫時提升冰霜抗性。', ['potion', 'resist']);
  R('brew_bomb_large', '大型爆裂物', '🧨', 'alchemy', 16, 'alchemy_table', 'drop', 0, 125,
    [['coal', 4], ['oil', 2], ['elemental_fire', 1]], ['bomb_large', 1],
    '威力驚人,配方來自哥布林工程師的遺物。', ['bomb']);
  R('brew_flask_stamina', '耐力合劑', '🏃', 'alchemy', 15, 'alchemy_table', 'default', 0, 110,
    [['potion_base', 1], ['herb_ginseng', 1], ['berry_wild', 2]], ['flask_stamina', 1],
    '暫時提升耐力與移動速度。', ['elixir', 'buff']);
  R('brew_potion_hp_large', '大型回復藥水', '🧪', 'alchemy', 18, 'alchemy_table', 'trainer', 380, 145,
    [['potion_base', 1], ['herb_moonpetal', 2], ['essence_magic', 1]], ['potion_hp_large', 1],
    '回復大量生命值。', ['potion', 'heal']);
  R('brew_potion_mp_large', '大型魔力藥水', '🔵', 'alchemy', 20, 'alchemy_table', 'trainer', 380, 155,
    [['potion_base', 1], ['crystal_arcane', 1], ['essence_magic', 1]], ['potion_mp_large', 1],
    '回復大量魔力值。', ['potion', 'mana']);
  R('brew_invisibility', '隱形藥水', '👻', 'alchemy', 20, 'alchemy_table', 'trainer', 500, 165,
    [['potion_base', 1], ['herb_moonpetal', 2], ['spider_silk', 1], ['essence_magic', 1]],
    ['potion_invisibility', 1], '短時間內隱形,攻擊後現形。', ['potion', 'stealth']);
  R('brew_elixir_luck', '幸運靈藥', '🍀', 'alchemy', 24, 'alchemy_table', 'quest', 0, 210,
    [['potion_base', 1], ['gem_amber', 1], ['herb_ginseng', 1], ['essence_greater', 1]],
    ['elixir_luck', 1], '暫時提升幸運,掉寶與暴擊都受益。', ['elixir', 'buff']);
  R('brew_philosopher_tonic', '賢者補劑', '🌟', 'alchemy', 35, 'alchemy_table', 'quest', 0, 420,
    [['potion_base', 2], ['essence_legendary', 1], ['herb_ginseng', 2], ['gem_diamond', 1]],
    ['tonic_philosopher', 1], '傳說中能延年益壽的補劑(示意效果)。', ['elixir', 'legendary']);
  // ---- 附魔 ----
  R('craft_scroll_blank', '空白卷軸', '📜', 'enchanting', 1, 'enchanting_altar', 'default', 0, 12,
    [['cloth_linen', 1], ['wood_pine', 1]], ['scroll_blank', 2], '承載附魔的空白卷軸。', ['base']);
  R('craft_rune_blank', '空白符石', '🪨', 'enchanting', 3, 'enchanting_altar', 'default', 0, 24,
    [['stone_rough', 2], ['crystal_arcane', 1]], ['rune_blank', 1], '尚未銘刻的符石。', ['base']);
  R('craft_scroll_enchant_weapon', '武器附魔卷軸', '📜', 'enchanting', 5, 'enchanting_altar', 'default', 0, 42,
    [['scroll_blank', 1], ['essence_magic', 1]], ['scroll_enchant_weapon', 1],
    '使用後為武器附加攻擊附魔。', ['scroll']);
  R('craft_scroll_enchant_armor', '防具附魔卷軸', '📜', 'enchanting', 5, 'enchanting_altar', 'default', 0, 42,
    [['scroll_blank', 1], ['essence_magic', 1], ['cloth_silk', 1]], ['scroll_enchant_armor', 1],
    '使用後為防具附加防禦附魔。', ['scroll']);
  R('combine_essence_greater', '合成高等精華', '🌟', 'enchanting', 8, 'enchanting_altar', 'default', 0, 55,
    [['essence_magic', 3]], ['essence_greater', 1], '三份魔法精華凝聚成高等精華。', ['essence']);
  R('craft_rune_fire', '火焰符文', '🔥', 'enchanting', 10, 'enchanting_altar', 'default', 0, 72,
    [['rune_blank', 1], ['elemental_fire', 1]], ['rune_fire', 1], '鑲嵌後附加火焰傷害。', ['rune']);
  R('craft_rune_frost', '冰霜符文', '❄️', 'enchanting', 10, 'enchanting_altar', 'default', 0, 72,
    [['rune_blank', 1], ['elemental_water', 1]], ['rune_frost', 1], '鑲嵌後附加冰霜傷害與緩速。', ['rune']);
  R('craft_wand_oak', '橡木魔杖', '🪄', 'enchanting', 4, 'enchanting_altar', 'default', 0, 34,
    [['plank_oak', 1], ['crystal_arcane', 1]], ['wand_oak', 1], '法師學徒的入門魔杖。', ['weapon', 'wand']);
  R('craft_rune_lightning', '雷電符文', '⚡', 'enchanting', 14, 'enchanting_altar', 'trainer', 280, 105,
    [['rune_blank', 1], ['elemental_air', 1], ['essence_magic', 1]], ['rune_lightning', 1],
    '鑲嵌後附加雷電傷害。', ['rune']);
  R('craft_staff_arcane', '奧術法杖', '🔮', 'enchanting', 16, 'enchanting_altar', 'trainer', 420, 135,
    [['wood_ancient', 1], ['crystal_arcane', 2], ['essence_greater', 1]], ['staff_arcane', 1],
    '古樹木與奧術水晶的結合。', ['weapon', 'staff']);
  R('craft_ring_arcane', '奧術戒指', '💍', 'enchanting', 18, 'enchanting_altar', 'default', 0, 150,
    [['ingot_silver', 1], ['crystal_arcane', 1], ['essence_magic', 2]], ['ring_arcane', 1],
    '提升魔力回復的戒指。', ['accessory', 'ring']);
  R('combine_essence_legendary', '合成傳說精華', '💫', 'enchanting', 20, 'enchanting_altar', 'trainer', 500, 165,
    [['essence_greater', 3]], ['essence_legendary', 1], '三份高等精華凝聚成傳說精華。', ['essence']);
  R('craft_amulet_moon', '月亮護符', '🌙', 'enchanting', 22, 'enchanting_altar', 'drop', 0, 195,
    [['ingot_silver', 1], ['herb_moonpetal', 2], ['essence_greater', 1]], ['amulet_moon', 1],
    '夜晚時回復效果提升,配方來自月神祭司。', ['accessory', 'amulet']);
  R('craft_grimoire', '附魔典籍', '📖', 'enchanting', 30, 'enchanting_altar', 'quest', 0, 310,
    [['scroll_blank', 3], ['leather_cured', 1], ['essence_legendary', 1], ['gem_sapphire', 1]],
    ['grimoire_enchanting', 1], '記載失傳附魔的典籍。', ['accessory', 'legendary']);
  // ---- 烹飪 ----
  R('cook_bread', '麵包', '🍞', 'cooking', 1, 'campfire', 'default', 0, 12,
    [['flour', 2], ['flask_water', 1]], ['food_bread', 2], '樸實的麵包,回復少量體力。', ['food']);
  R('cook_grilled_fish', '烤魚', '🐟', 'cooking', 1, 'campfire', 'default', 0, 14,
    [['fish_trout', 1], ['salt', 1]], ['food_grilled_fish', 1], '營火烤魚,外酥內嫩。', ['food', 'fish']);
  R('cook_herb_tea', '香草茶', '🍵', 'cooking', 2, 'campfire', 'default', 0, 16,
    [['herb_mint', 1], ['flask_water', 1]], ['food_herb_tea', 1], '清香提神,魔力回復提升。', ['food', 'drink']);
  R('cook_honey_tea', '蜂蜜茶', '🍯', 'cooking', 2, 'campfire', 'default', 0, 18,
    [['honey', 1], ['flask_water', 1]], ['food_honey_tea', 1], '甜甜的蜂蜜茶,生命回復提升。', ['food', 'drink']);
  R('cook_berry_jam', '野莓果醬', '🫐', 'cooking', 3, 'campfire', 'default', 0, 22,
    [['berry_wild', 3], ['sugar', 1]], ['food_berry_jam', 1], '抹麵包或直接吃都好。', ['food']);
  R('cook_rice_ball', '飯糰', '🍙', 'cooking', 3, 'campfire', 'default', 0, 22,
    [['rice', 2], ['salt', 1]], ['food_rice_ball', 2], '方便攜帶的飯糰。', ['food']);
  R('cook_boar_stew', '野豬燉肉', '🍲', 'cooking', 4, 'campfire', 'default', 0, 30,
    [['meat_boar', 1], ['vegetable_potato', 1], ['vegetable_carrot', 1]], ['food_boar_stew', 1],
    '燉得軟爛的野豬肉,力量提升。', ['food', 'buff']);
  R('cook_salad', '田園沙拉', '🥗', 'cooking', 4, 'none', 'default', 0, 28,
    [['vegetable_carrot', 1], ['apple', 1], ['herb_mint', 1]], ['food_salad', 1],
    '清爽沙拉,敏捷提升。', ['food', 'buff']);
  R('cook_fish_soup', '魚湯', '🍜', 'cooking', 5, 'campfire', 'default', 0, 36,
    [['fish_carp', 1], ['flask_water', 1], ['vegetable_onion', 1]], ['food_fish_soup', 1],
    '鮮甜魚湯,智力提升。', ['food', 'fish', 'buff']);
  R('cook_mushroom_soup', '蘑菇濃湯', '🍄', 'cooking', 6, 'campfire', 'default', 0, 42,
    [['mushroom_common', 2], ['milk', 1], ['flour', 1]], ['food_mushroom_soup', 1],
    '濃郁的蘑菇湯,體力提升。', ['food', 'buff']);
  R('cook_smoked_fish', '燻魚', '🐠', 'cooking', 6, 'campfire', 'default', 0, 44,
    [['fish_salmon', 1], ['wood_pine', 1], ['salt', 1]], ['food_smoked_fish', 1],
    '松木煙燻鮭魚,保存久又美味。', ['food', 'fish']);
  R('cook_apple_pie', '蘋果派', '🥧', 'cooking', 7, 'campfire', 'default', 0, 50,
    [['apple', 2], ['flour', 2], ['sugar', 1], ['egg', 1]], ['food_apple_pie', 1],
    '金黃酥脆的蘋果派。', ['food']);
  R('cook_venison_steak', '鹿肉排', '🥩', 'cooking', 8, 'campfire', 'default', 0, 58,
    [['meat_venison', 1], ['spice_pepper', 1], ['salt', 1]], ['food_venison_steak', 1],
    '煎得恰到好處的鹿肉排,力量大幅提升。', ['food', 'buff']);
  R('brew_ale_barley', '大麥酒', '🍺', 'cooking', 8, 'campfire', 'default', 0, 55,
    [['barley', 3], ['flask_water', 1], ['honey', 1]], ['drink_ale', 2],
    '冒險者酒館的招牌麥酒。未滿十八歲禁止飲酒。', ['drink', 'alcohol']);
  R('cook_noodle_soup', '牛肉麵', '🍜', 'cooking', 9, 'campfire', 'trainer', 160, 68,
    [['noodle_dry', 1], ['meat_boar', 1], ['vegetable_onion', 1], ['spice_pepper', 1]],
    ['food_noodle_soup', 1], '湯頭濃郁的麵食,全屬性小幅提升。', ['food', 'buff']);
  R('cook_honey_cake', '蜂蜜蛋糕', '🍰', 'cooking', 10, 'campfire', 'default', 0, 74,
    [['flour', 2], ['honey', 2], ['egg', 2], ['milk', 1]], ['food_honey_cake', 1],
    '香甜鬆軟的蜂蜜蛋糕。', ['food']);
  R('cook_sashimi', '鮭魚生魚片', '🍣', 'cooking', 12, 'none', 'trainer', 240, 92,
    [['fish_salmon', 1], ['herb_mint', 1]], ['food_sashimi', 1],
    '刀工講究的生魚片,暴擊率提升。', ['food', 'fish', 'buff']);
  R('brew_rice_wine', '米酒', '🍶', 'cooking', 12, 'campfire', 'trainer', 240, 90,
    [['rice', 4], ['flask_water', 1], ['sugar', 1]], ['drink_rice_wine', 2],
    '以米釀造的酒,香氣清雅。未滿十八歲禁止飲酒。', ['drink', 'alcohol']);
  R('cook_feast', '豐盛大餐', '🍽️', 'cooking', 20, 'campfire', 'trainer', 520, 175,
    [['meat_venison', 1], ['fish_salmon', 1], ['vegetable_potato', 2], ['honey', 1], ['spice_pepper', 1]],
    ['food_feast', 1], '宴會級大餐,全隊共享增益。', ['food', 'buff', 'feast']);
  R('cook_dragon_steak', '龍肉排', '🐲', 'cooking', 35, 'campfire', 'quest', 0, 430,
    [['meat_dragon', 1], ['spice_pepper', 2], ['herb_ginseng', 1], ['elemental_fire', 1]],
    ['food_dragon_steak', 1], '傳說中的龍肉排,吃下後力量泉湧。', ['food', 'buff', 'legendary']);
  // ---- 採集加工 ----
  R('gather_herb_bundle', '藥草束', '💐', 'gathering', 1, 'none', 'default', 0, 12,
    [['herb_mint', 2], ['herb_sage', 1]], ['herb_bundle', 1], '把藥草綁成一束方便販售。', ['process']);
  R('gather_bait_worm', '蚯蚓餌', '🪱', 'gathering', 2, 'none', 'default', 0, 14,
    [['mushroom_common', 1]], ['bait_worm', 3], '以野菇引來蚯蚓當魚餌。', ['process', 'fishing']);
  R('gather_leather_cured', '鞣製皮革', '🟫', 'gathering', 2, 'none', 'default', 0, 18,
    [['leather', 1], ['salt', 1]], ['leather_cured', 1], '鹽鞣後的皮革更耐用。', ['process']);
  R('gather_plank_oak', '橡木板', '🪵', 'gathering', 1, 'none', 'default', 0, 12,
    [['wood_oak', 2]], ['plank_oak', 1], '把橡木鋸成木板。', ['process']);
  R('gather_dried_herbs', '乾燥藥草', '🍂', 'gathering', 3, 'campfire', 'default', 0, 24,
    [['herb_bundle', 1], ['salt', 1]], ['dried_herbs', 1], '乾燥保存的藥草,藥效更濃縮。', ['process']);
  R('gather_cloth_bolt', '布卷', '🧵', 'gathering', 4, 'none', 'default', 0, 30,
    [['cloth_linen', 3]], ['cloth_bolt', 1], '織成一卷布料。', ['process']);

// ============================================================
// 配方查詢與索引
// ============================================================
function recipeById(recipeId) {
if (isObj(recipeId) && isStr(recipeId.id) && RECIPES[recipeId.id]) return RECIPES[recipeId.id];
if (isObj(recipeId) && isStr(recipeId.profession)) return recipeId;
return RECIPES[recipeId] || null;
}
function allRecipes() {
return keys(RECIPES).map(function (id) { return RECIPES[id];});
}
function recipeCount() { return keys(RECIPES).length;}
function recipesForProfession(profession, level) {
var list = allRecipes().filter(function (r) { return r.profession === profession;});
if (isNum(level)) list = list.filter(function (r) { return r.levelReq <= level;});
return sortBy(list, function (r) { return r.levelReq * 1000 + r.name.length;})
.map(function (r) { return deepClone(r);});
}
function recipesByStation(station) {
return allRecipes().filter(function (r) { return r.station === station;})
.map(function (r) { return deepClone(r);});
}
function recipesByLearnedFrom(source) {
return allRecipes().filter(function (r) { return r.learnedFrom === source;})
.map(function (r) { return deepClone(r);});
}
function recipesProducing(itemId) {
return allRecipes().filter(function (r) { return r.output.itemId === itemId;})
.map(function (r) { return deepClone(r);});
}
function recipesUsing(itemId) {
return allRecipes().filter(function (r) {
return r.materials.some(function (m) { return m.itemId === itemId;});
}).map(function (r) { return deepClone(r);});
}
function recipeForOutput(itemId) {
// 規劃器挑選子配方:等級需求最低、學習價最低者優先
var candidates = allRecipes().filter(function (r) { return r.output.itemId === itemId;});
if (!candidates.length) return null;
candidates.sort(function (a, b) {
if (a.levelReq!== b.levelReq) return a.levelReq - b.levelReq;
return a.price - b.price;
});
return candidates[0];
}
function outputItemIds() {
return unique(allRecipes().map(function (r) { return r.output.itemId;}));
}
function materialItemIds() {
var ids = [];
allRecipes().forEach(function (r) {
r.materials.forEach(function (m) { ids.push(m.itemId);});
});
return unique(ids);
}
function isCraftableItem(itemId) { return!!recipeForOutput(itemId);}
function isBaseMaterial(itemId) {
return!recipeForOutput(itemId) && materialItemIds().indexOf(itemId) >= 0;
}
function searchRecipes(query, opts) {
opts = opts || {};
var q = String(query || '').trim().toLowerCase();
var list = allRecipes().filter(function (r) {
if (opts.profession && r.profession!== opts.profession) return false;
if (opts.station && r.station!== opts.station) return false;
if (opts.learnedFrom && r.learnedFrom!== opts.learnedFrom) return false;
if (isNum(opts.maxLevel) && r.levelReq > opts.maxLevel) return false;
if (isNum(opts.minLevel) && r.levelReq < opts.minLevel) return false;
if (opts.materialId &&!r.materials.some(function (m) { return m.itemId === opts.materialId;})) return false;
if (opts.outputId && r.output.itemId!== opts.outputId) return false;
if (opts.tag && r.tags.indexOf(opts.tag) < 0) return false;
if (opts.knownOnly && opts.char &&!isRecipeKnown(opts.char, r.id)) return false;
if (opts.unknownOnly && opts.char && isRecipeKnown(opts.char, r.id)) return false;
if (!q) return true;
var hay = (r.id + ' ' + r.name + ' ' + r.desc + ' ' + r.output.itemId + ' ' +
itemName(r.output.itemId) + ' ' + r.tags.join(' ')).toLowerCase();
return q.split(/\s+/).every(function (word) { return hay.indexOf(word) >= 0;});
});
var sort = opts.sort || 'level';
if (sort === 'name') list = sortBy(list, function (r) { return r.name;});
else if (sort === 'xp') list = sortBy(list, function (r) { return -r.xp;});
else if (sort === 'price') list = sortBy(list, function (r) { return r.price;});
else list = sortBy(list, function (r) { return r.levelReq;});
var offset = clampInt(opts.offset, 0, 100000);
var limit = isNum(opts.limit)? clampInt(opts.limit, 1, 1000): list.length;
return list.slice(offset, offset + limit).map(function (r) { return deepClone(r);});
}
function recipeSummary(recipe) {
var r = recipeById(recipe);
if (!r) return null;
return {
id: r.id, name: r.name, icon: r.icon, profession: r.profession,
professionName: professionName(r.profession), levelReq: r.levelReq,
station: r.station, stationName: STATIONS[r.station]? STATIONS[r.station].name: r.station,
learnedFrom: r.learnedFrom, price: r.price, xp: r.xp,
materials: r.materials.map(function (m) {
return { itemId: m.itemId, name: itemName(m.itemId), icon: itemIcon(m.itemId), qty: m.qty};
}),
output: {
itemId: r.output.itemId, name: itemName(r.output.itemId),
icon: itemIcon(r.output.itemId), qty: r.output.qty
},
materialCost: recipeMaterialCost(r.id),
outputValue: itemPrice(r.output.itemId) * r.output.qty,
desc: r.desc, tags: r.tags.slice()
};
}
function recipeMaterialCost(recipeId) {
var r = recipeById(recipeId);
if (!r) return 0;
return sumBy(r.materials, function (m) { return itemPrice(m.itemId) * m.qty;});
}
function recipeProfit(recipeId) {
var r = recipeById(recipeId);
if (!r) return null;
var cost = recipeMaterialCost(r.id);
var value = itemPrice(r.output.itemId) * r.output.qty;
return {
recipeId: r.id, materialCost: cost, outputValue: value,
profit: value - cost,
marginRatio: cost > 0? round4((value - cost) / cost): 0,
note: '價格為示意參考價,實際依商店與市場浮動'
};
}
function mostProfitableRecipes(profession, limit) {
var list = allRecipes().filter(function (r) {
return!profession || r.profession === profession;
});
return list.map(function (r) {
var p = recipeProfit(r.id);
return { recipeId: r.id, name: r.name, profession: r.profession, profit: p.profit, marginRatio: p.marginRatio};
}).sort(function (a, b) { return b.profit - a.profit;})
.slice(0, clampInt(limit, 1, 50) || 10);
}
function craftTimeSec(recipe, char) {
var r = recipeById(recipe);
if (!r) return 0;
var base = { smithing: 6, alchemy: 5, enchanting: 7, cooking: 5, gathering: 3}[r.profession] || 5;
var time = base + r.levelReq * 0.25;
if (char) {
var surplus = professionLevelOf(char, r.profession) - r.levelReq;
time *= clamp(1 - surplus * 0.012, 0.55, 1.25);
}
return round2(Math.max(1.5, time));
}
function batchCraftTimeSec(recipe, qty, char) {
return round2(craftTimeSec(recipe, char) * clampInt(qty, 1, 999));
}

// ============================================================
// 難度分級(灰/綠/黃/橘)與經驗縮放
// ============================================================
var DIFFICULTY_INFO = {
trivial: { id: 'trivial', name: '太簡單', color: '#9ca3af', xpScale: 0, desc: '等級遠超需求,不再獲得經驗。'},
easy: { id: 'easy', name: '簡單', color: '#4ade80', xpScale: 0.5, desc: '駕輕就熟,經驗減半。'},
normal: { id: 'normal', name: '適中', color: '#facc15', xpScale: 1, desc: '適合目前等級,全額經驗。'},
hard: { id: 'hard', name: '困難', color: '#fb923c', xpScale: 1.25, desc: '剛學會不久,經驗加成 25%。'},
impossible: { id: 'impossible', name: '無法製作', color: '#f87171', xpScale: 0, desc: '專業等級不足。'}
};
function recipeDifficulty(recipe, char) {
var r = recipeById(recipe);
if (!r) return 'impossible';
var level = char? professionLevelOf(char, r.profession): 1;
var diff = level - r.levelReq;
if (diff < 0) return 'impossible';
if (diff <= 2) return 'hard';
if (diff <= 7) return 'normal';
if (diff <= 14) return 'easy';
return 'trivial';
}
function difficultyInfo(recipe, char) {
var id = recipeDifficulty(recipe, char);
var info = deepClone(DIFFICULTY_INFO[id]);
var r = recipeById(recipe);
info.recipeId = r? r.id: null;
info.levelReq = r? r.levelReq: null;
info.professionLevel = (r && char)? professionLevelOf(char, r.profession): null;
info.xpGain = r? Math.round(r.xp * info.xpScale): 0;
return info;
}
function xpScaleFor(recipe, char) {
return DIFFICULTY_INFO[recipeDifficulty(recipe, char)].xpScale;
}
function expectedCraftXp(recipe, char) {
var r = recipeById(recipe);
if (!r) return 0;
var bonus = char? professionBonuses(char, r.profession).xpBonus: 0;
return Math.round(r.xp * xpScaleFor(r, char) * (1 + bonus));
}
// 升到目標等級還需要做幾次某配方(經驗不變的粗估,示意)
function craftsToLevel(char, profession, targetLevel, recipeId) {
var current = professionLevelOf(char, profession);
targetLevel = clampInt(targetLevel, 1, MAX_PROFESSION_LEVEL);
if (targetLevel <= current) return { crafts: 0, xpNeeded: 0, alreadyThere: true};
var xpNeeded = professionXpForLevel(targetLevel) - readProfessionXp(char, profession);
var perCraft = 0;
if (recipeId) perCraft = expectedCraftXp(recipeId, char);
else {
var candidates = recipesForProfession(profession, current)
.filter(function (r) { return isRecipeKnown(char, r.id);});
candidates.forEach(function (r) {
perCraft = Math.max(perCraft, expectedCraftXp(r.id, char));
});
}
return {
crafts: perCraft > 0? Math.ceil(xpNeeded / perCraft): null,
xpNeeded: xpNeeded, xpPerCraft: perCraft, alreadyThere: false,
note: perCraft > 0? '以目前經驗收益粗估,升級後收益會變化': '目前沒有可獲得經驗的已知配方'
};
}

// ============================================================
// 已知配方 / 學習配方
// char.knownRecipes:已學配方 id 陣列;learnedFrom==='default' 自動已知
// ============================================================
function learnedRecipeIds(char) {
if (!char) return [];
return unique(arr(char.knownRecipes).filter(isStr));
}
function isRecipeKnown(char, recipeId) {
var r = recipeById(recipeId);
if (!r) return false;
if (r.learnedFrom === 'default') return true;
return learnedRecipeIds(char).indexOf(r.id) >= 0;
}
function knownRecipes(char, profession) {
return allRecipes().filter(function (r) {
if (profession && r.profession!== profession) return false;
return isRecipeKnown(char, r.id);
}).sort(function (a, b) {
if (a.profession!== b.profession) return a.profession < b.profession? -1: 1;
return a.levelReq - b.levelReq;
}).map(function (r) { return deepClone(r);});
}
function knownRecipeIds(char, profession) {
return knownRecipes(char, profession).map(function (r) { return r.id;});
}
function unknownRecipes(char, profession) {
return allRecipes().filter(function (r) {
if (profession && r.profession!== profession) return false;
return!isRecipeKnown(char, r.id);
}).map(function (r) { return deepClone(r);});
}
function canLearnRecipe(char, recipeId, opts) {
opts = opts || {};
var r = recipeById(recipeId);
if (!r) return fail('找不到配方:' + recipeId);
if (!char) return fail('沒有角色資料');
if (isRecipeKnown(char, r.id)) {
return fail('已經學會這個配方了', { alreadyKnown: true, recipe: deepClone(r)});
}
if (opts.source && r.learnedFrom!== opts.source) {
var sourceNames = { trainer: '訓練師', drop: '掉落', quest: '任務', default: '自動習得'};
return fail('這個配方需透過「' + (sourceNames[r.learnedFrom] || r.learnedFrom) + '」習得',
{ learnedFrom: r.learnedFrom});
}
if (opts.payGold && charGold(char) < r.price) {
return fail('金幣不足:需要 ' + formatGold(r.price) + ',目前 ' + formatGold(charGold(char)),
{ price: r.price, gold: charGold(char)});
}
return okResult({ recipe: deepClone(r), price: r.price});
}
function learnRecipe(char, recipeId, opts) {
opts = opts || {};
var check = canLearnRecipe(char, recipeId, opts);
if (!check.ok) return check;
var r = recipeById(recipeId);
if (opts.payGold && r.price > 0) addGold(char, -r.price);
if (!Array.isArray(char.knownRecipes)) char.knownRecipes = [];
if (char.knownRecipes.indexOf(r.id) < 0) char.knownRecipes.push(r.id);
recordCraftStat(char, 'recipesLearned', 1);
return okResult({
recipe: deepClone(r), recipeId: r.id,
paid: opts.payGold? r.price: 0,
message: '學會了新配方:「' + r.name + '」'
});
}
function forgetRecipe(char, recipeId) {
var r = recipeById(recipeId);
if (!r) return fail('找不到配方:' + recipeId);
if (r.learnedFrom === 'default') return fail('基礎配方無法遺忘');
if (!char ||!Array.isArray(char.knownRecipes)) return fail('尚未學會這個配方');
var idx = char.knownRecipes.indexOf(r.id);
if (idx < 0) return fail('尚未學會這個配方');
char.knownRecipes.splice(idx, 1);
return okResult({ recipeId: r.id, message: '遺忘了配方:「' + r.name + '」'});
}
function trainerCatalog(char, profession) {
return allRecipes().filter(function (r) {
return r.learnedFrom === 'trainer' && (!profession || r.profession === profession);
}).sort(function (a, b) { return a.levelReq - b.levelReq;}).map(function (r) {
var level = char? professionLevelOf(char, r.profession): 1;
return {
recipe: deepClone(r), price: r.price,
known: char? isRecipeKnown(char, r.id): false,
levelMet: level >= r.levelReq,
affordable: char? charGold(char) >= r.price: false
};
});
}
function learnFromTrainer(char, recipeId) {
return learnRecipe(char, recipeId, { source: 'trainer', payGold: true});
}
function nextUnlocks(char, profession, limit) {
var level = professionLevelOf(char, profession);
return allRecipes().filter(function (r) {
return r.profession === profession && r.levelReq > level;
}).sort(function (a, b) { return a.levelReq - b.levelReq;})
.slice(0, clampInt(limit, 1, 50) || 5)
.map(function (r) {
return {
recipe: deepClone(r), levelsAway: r.levelReq - level,
known: isRecipeKnown(char, r.id)
};
});
}
function recommendRecipes(char, profession, limit) {
var pool = knownRecipes(char, profession).filter(function (r) {
return professionLevelOf(char, r.profession) >= r.levelReq;
});
var scored = pool.map(function (r) {
var xp = expectedCraftXp(r.id, char);
var cost = recipeMaterialCost(r.id);
var profit = recipeProfit(r.id).profit;
var haveAll = null;
if (hasCountItem()) {
haveAll = r.materials.every(function (m) {
return (countItemAdapter(char, m.itemId) || 0) >= m.qty;
});
}
var score = xp * 2 + Math.max(-50, Math.min(120, profit)) * 0.4 +
(haveAll? 60: 0) - cost * 0.05;
return {
recipe: r, difficulty: recipeDifficulty(r.id, char),
expectedXp: xp, materialCost: cost, profit: profit,
materialsReady: haveAll, score: round2(score)
};
});
scored.sort(function (a, b) { return b.score - a.score;});
return scored.slice(0, clampInt(limit, 1, 50) || 5);
}

// ============================================================
// 獲得專業經驗與升級
// ============================================================
function gainProfessionXp(char, profession, amount) {
if (!char) return { leveled: false, newLevel: 1, unlockedRecipes: [], reason: '沒有角色資料'};
if (!isProfession(profession)) {
return { leveled: false, newLevel: 1, unlockedRecipes: [], reason: '未知專業:' + profession};
}
var entry = ensureProfession(char, profession);
var oldLevel = professionLevel(entry.xp);
var gained = Math.max(0, Math.round(isNum(amount)? amount: 0));
var maxXp = XP_TABLE[MAX_PROFESSION_LEVEL];
entry.xp = Math.min(maxXp, entry.xp + gained);
var newLevel = professionLevel(entry.xp);
entry.level = newLevel;
var unlocked = [];
var newlyAvailable = [];
if (newLevel > oldLevel) {
allRecipes().forEach(function (r) {
if (r.profession!== profession) return;
if (r.levelReq > oldLevel && r.levelReq <= newLevel) {
if (r.learnedFrom === 'default') unlocked.push(r.id);
else newlyAvailable.push(r.id);
}
});
}
var newPerks = [];
if (newLevel > oldLevel) {
(PROFESSION_PERKS[profession] || []).forEach(function (p) {
if (p.level > oldLevel && p.level <= newLevel) newPerks.push(deepClone(p));
});
}
return {
leveled: newLevel > oldLevel,
levelsGained: Math.max(0, newLevel - oldLevel),
oldLevel: oldLevel, newLevel: newLevel,
xp: entry.xp, xpGained: gained,
title: professionTitle(newLevel),
unlockedRecipes: unlocked,
newlyAvailableRecipes: newlyAvailable,
newPerks: newPerks,
progress: professionProgress(entry.xp)
};
}
function setProfessionLevel(char, profession, level) {
// 測試/管理用:直接設定等級(經驗設為該級門檻)
if (!char ||!isProfession(profession)) return fail('參數錯誤');
var entry = ensureProfession(char, profession);
entry.xp = professionXpForLevel(level);
entry.level = professionLevel(entry.xp);
return okResult({ profession: profession, level: entry.level, xp: entry.xp});
}

// ============================================================
// 製作統計(char.craftStats)
// ============================================================
function ensureCraftStats(char) {
if (!isObj(char.craftStats)) char.craftStats = {};
var s = char.craftStats;
['totalCrafts', 'criticalCrafts', 'fineCrafts', 'masterworkCrafts',
'legendaryCrafts', 'totalGathered', 'rareFinds', 'fishCaught',
'trophyFish', 'enchantsDone', 'disenchantsDone', 'recipesLearned',
'ordersCompleted', 'materialsConsumed', 'xpEarned'].forEach(function (k) {
if (!isNum(s[k])) s[k] = 0;
});
if (!isObj(s.byProfession)) s.byProfession = {};
if (!isObj(s.byQuality)) s.byQuality = {};
return s;
}
function recordCraftStat(char, key, amount, profession) {
if (!char) return null;
var s = ensureCraftStats(char);
amount = isNum(amount)? amount: 1;
if (isNum(s[key])) s[key] += amount;
if (profession) {
if (!isNum(s.byProfession[profession])) s.byProfession[profession] = 0;
s.byProfession[profession] += amount;
}
return s;
}
function getCraftStats(char) {
if (!char) return null;
var s = ensureCraftStats(char);
var total = s.totalCrafts;
return {
totalCrafts: total,
criticalCrafts: s.criticalCrafts,
criticalRate: total > 0? round4(s.criticalCrafts / total): 0,
fineCrafts: s.fineCrafts,
masterworkCrafts: s.masterworkCrafts,
legendaryCrafts: s.legendaryCrafts,
masterworkRate: total > 0? round4(s.masterworkCrafts / total): 0,
totalGathered: s.totalGathered, rareFinds: s.rareFinds,
fishCaught: s.fishCaught, trophyFish: s.trophyFish,
enchantsDone: s.enchantsDone, disenchantsDone: s.disenchantsDone,
recipesLearned: s.recipesLearned, ordersCompleted: s.ordersCompleted,
materialsConsumed: s.materialsConsumed, xpEarned: s.xpEarned,
byProfession: deepClone(s.byProfession),
byQuality: deepClone(s.byQuality),
knownRecipeCount: knownRecipeIds(char).length,
totalProfessionLevel: totalProfessionLevel(char)
};
}
function craftingAchievements(char) {
var s = getCraftStats(char);
if (!s) return [];
var defs = [
{ id: 'first_craft', name: '初試身手', desc: '完成第一次製作', done: s.totalCrafts >= 1},
{ id: 'craft_100', name: '百鍊成鋼', desc: '累計製作 100 次', done: s.totalCrafts >= 100},
{ id: 'craft_1000', name: '千錘百鍊', desc: '累計製作 1000 次', done: s.totalCrafts >= 1000},
{ id: 'first_masterwork', name: '大師之作', desc: '做出第一件大師之作', done: s.masterworkCrafts >= 1},
{ id: 'first_legendary', name: '傳說工藝', desc: '做出第一件傳說工藝', done: s.legendaryCrafts >= 1},
{ id: 'lucky_hands', name: '幸運之手', desc: '暴擊製作 25 次', done: s.criticalCrafts >= 25},
{ id: 'gatherer', name: '採集達人', desc: '累計採集 200 次', done: s.totalGathered >= 200},
{ id: 'angler', name: '釣魚翁', desc: '釣到 50 條魚', done: s.fishCaught >= 50},
{ id: 'trophy', name: '大魚上鉤', desc: '釣到一條獎盃魚', done: s.trophyFish >= 1},
{ id: 'enchanter', name: '附魔師', desc: '完成 20 次附魔', done: s.enchantsDone >= 20},
{ id: 'scholar', name: '配方收藏家', desc: '學會 10 個非基礎配方', done: s.recipesLearned >= 10},
{ id: 'grandmaster', name: '全能工匠', desc: '五個專業總等級達 150', done: s.totalProfessionLevel >= 150}
];
return defs;
}

// ============================================================
// 製作品質:normal / fine / masterwork / legendary_craft
// ============================================================
var QUALITY_INFO = {
normal: { id: 'normal', name: '普通', color: '#b8b8b8', statMult: 1, priceMult: 1, desc: '標準工藝。'},
fine: { id: 'fine', name: '精良', color: '#4ade80', statMult: 1.12, priceMult: 1.5, desc: '做工細緻,屬性略高。'},
masterwork: { id: 'masterwork', name: '大師之作', color: '#38bdf8', statMult: 1.3, priceMult: 2.6, desc: '大師手藝,附帶額外屬性。'},
legendary_craft: { id: 'legendary_craft', name: '傳說工藝', color: '#fbbf24', statMult: 1.6, priceMult: 5, desc: '傳說中的工藝,屬性大幅提升。'}
};
var QUALITY_ORDER = ['normal', 'fine', 'masterwork', 'legendary_craft'];
function qualityInfo(quality) {
return deepClone(QUALITY_INFO[quality] || QUALITY_INFO.normal);
}
// 品質機率:專業等級超越配方越多、幸運越高、里程碑加成越多,高品質機率越高
function qualityChances(char, recipe) {
var r = recipeById(recipe);
if (!r) return { normal: 1, fine: 0, masterwork: 0, legendary_craft: 0};
var level = char? professionLevelOf(char, r.profession): r.levelReq;
var surplus = clamp(level - r.levelReq, -10, 45);
var luck = charLuck(char);
var bonus = char? professionBonuses(char, r.profession)
: { qualityBonus: 0, masterworkBonus: 0, legendaryBonus: 0};
var fine = 0.10 + surplus * 0.006 + luck * 0.0012 + bonus.qualityBonus;
var master = 0.018 + Math.max(0, surplus) * 0.0016 + luck * 0.0005 +
bonus.masterworkBonus + bonus.qualityBonus * 0.35;
var legendary = 0.0012 + Math.max(0, surplus - 8) * 0.00035 + luck * 0.00008 +
bonus.legendaryBonus;
// 配方本身等級越高,傳說工藝越有價值但也越難
legendary *= clamp(1.25 - r.levelReq * 0.012, 0.45, 1.25);
fine = clamp(fine, 0.02, 0.55);
master = clamp(master, 0.002, 0.22);
legendary = clamp(legendary, 0.0002, 0.05);
var normal = clamp(1 - fine - master - legendary, 0.05, 0.98);
var total = normal + fine + master + legendary;
return {
normal: round4(normal / total), fine: round4(fine / total),
masterwork: round4(master / total), legendary_craft: round4(legendary / total)
};
}
function rollQuality(char, recipe, rng) {
var chances = qualityChances(char, recipe);
var roll = rng();
if (roll < chances.legendary_craft) return 'legendary_craft';
roll -= chances.legendary_craft;
if (roll < chances.masterwork) return 'masterwork';
roll -= chances.masterwork;
if (roll < chances.fine) return 'fine';
return 'normal';
}
function criticalCraftChance(char, recipe) {
var r = recipeById(recipe);
if (!r) return 0;
var level = char? professionLevelOf(char, r.profession): r.levelReq;
var surplus = clamp(level - r.levelReq, 0, 45);
var bonus = char? professionBonuses(char, r.profession).critBonus: 0;
return round4(clamp(0.04 + surplus * 0.0018 + charLuck(char) * 0.0009 + bonus, 0.01, 0.3));
}
// 依產出分類推估品質加成屬性(示意;makeItem 在場時寫入實例 stats)
function bonusStatsFor(recipe, quality) {
var r = recipeById(recipe);
if (!r || quality === 'normal') return {};
var mult = { fine: 1, masterwork: 2.2, legendary_craft: 4}[quality] || 0;
var tier = 1 + r.levelReq * 0.22;
var cat = itemCategory(r.output.itemId);
var tags = r.tags || [];
function v(base) { return Math.max(1, Math.round(base * tier * mult));}
if (cat === 'weapon' || tags.indexOf('weapon') >= 0) {
if (tags.indexOf('staff') >= 0 || tags.indexOf('wand') >= 0) {
return { int: v(2), magicAtk: v(3)};
}
if (tags.indexOf('bow') >= 0 || tags.indexOf('dagger') >= 0) {
return { dex: v(2), critRate: round2(0.01 * mult)};
}
return { atk: v(3), str: v(1)};
}
if (cat === 'armor' || tags.indexOf('armor') >= 0) {
return { def: v(3), vit: v(1)};
}
if (cat === 'accessory' || tags.indexOf('accessory') >= 0) {
return { allStats: v(1), luck: v(1)};
}
if (cat === 'potion' || tags.indexOf('potion') >= 0 || tags.indexOf('elixir') >= 0) {
return { potency: round2(0.15 * mult)};
}
if (cat === 'bomb') return { blastRadius: round2(0.2 * mult), atk: v(2)};
if (tags.indexOf('food') >= 0 || tags.indexOf('drink') >= 0) {
return { buffDuration: Math.round(120 * mult), potency: round2(0.1 * mult)};
}
if (cat === 'enchanting' || tags.indexOf('scroll') >= 0 || tags.indexOf('rune') >= 0) {
return { enchantPower: v(2)};
}
return { qualityScore: v(1)};
}
function applyQualityToInstance(instance, recipe, quality, char) {
if (!isObj(instance)) return instance;
var bonus = bonusStatsFor(recipe, quality);
instance.quality = quality;
instance.crafted = true;
instance.craftedBy = char && (char.name || char.id)? (char.name || char.id): '工匠';
instance.craftRecipeId = recipe.id;
instance.bonusStats = bonus;
if (keys(bonus).length) {
if (!isObj(instance.stats)) instance.stats = {};
keys(bonus).forEach(function (k) {
instance.stats[k] = round2((isNum(instance.stats[k])? instance.stats[k]: 0) + bonus[k]);
});
if (!Array.isArray(instance.affixes)) instance.affixes = [];
if (quality === 'masterwork' || quality === 'legendary_craft') {
instance.affixes.push({
id: 'craft_' + quality, name: QUALITY_INFO[quality].name,
stats: deepClone(bonus), source: 'crafting'
});
}
}
if (isNum(instance.price)) {
instance.price = Math.round(instance.price * QUALITY_INFO[quality].priceMult);
}
return instance;
}

// ============================================================
// 能否製作 / 製作
// opts.station:有傳入才檢查製作站(UI 應傳玩家所在站別;
// 未傳視為呼叫端已確認環境,方便批次/測試直接製作)
// ============================================================
function missingMaterials(char, materials) {
var missing = [];
materials.forEach(function (m) {
var have = countItemAdapter(char, m.itemId);
if (have === null) have = 0;
if (have < m.qty) missing.push({ itemId: m.itemId, need: m.qty, have: have});
});
return missing;
}
function canCraft(char, recipeId, opts) {
opts = opts || {};
var r = recipeById(recipeId);
if (!r) return fail('找不到配方:' + recipeId, { missing: []});
if (!char) return fail('沒有角色資料', { missing: []});
if (!isRecipeKnown(char, r.id)) {
var sourceNames = { trainer: '向訓練師學習', drop: '由掉落習得', quest: '完成任務習得'};
return fail('尚未學會配方「' + r.name + '」(' +
(sourceNames[r.learnedFrom] || r.learnedFrom) + ')', { missing: [], recipe: deepClone(r)});
}
var level = professionLevelOf(char, r.profession);
if (level < r.levelReq) {
return fail(professionName(r.profession) + '等級不足:需要 ' + r.levelReq +
' 級,目前 ' + level + ' 級', { missing: [], recipe: deepClone(r), levelReq: r.levelReq, level: level});
}
if (r.station!== 'none' && hasOwn(opts, 'station') && opts.station!== r.station) {
return fail('需要在「' + STATIONS[r.station].name + '」製作「' + r.name + '」',
{ missing: [], recipe: deepClone(r), station: r.station});
}
if (opts.zoneId &&!zoneHasStation(opts.zoneId, r.station)) {
return fail((ZONE_NAMES[opts.zoneId] || opts.zoneId) + '沒有「' +
STATIONS[r.station].name + '」', { missing: [], recipe: deepClone(r), station: r.station});
}
if (!hasCountItem()) {
return fail(NO_ITEMS_REASON, {
missing: r.materials.map(function (m) {
return { itemId: m.itemId, need: m.qty, have: 0};
}),
recipe: deepClone(r)
});
}
var missing = missingMaterials(char, r.materials);
if (missing.length) {
var text = missing.map(function (m) {
return itemName(m.itemId) + ' 需要 ' + m.need + '、只有 ' + m.have;
}).join(';');
return fail('材料不足:' + text, { missing: missing, recipe: deepClone(r)});
}
return okResult({
missing: [], recipe: deepClone(r),
difficulty: recipeDifficulty(r.id, char),
expectedXp: expectedCraftXp(r.id, char),
qualityChances: qualityChances(char, r),
criticalChance: criticalCraftChance(char, r)
});
}
function maxCraftable(char, recipeId, opts) {
opts = opts || {};
var r = recipeById(recipeId);
if (!r ||!char ||!hasCountItem()) return 0;
var check = canCraft(char, r.id, opts);
if (!check.ok && check.missing && check.missing.length === 0 &&
professionLevelOf(char, r.profession) < r.levelReq) return 0;
var max = Infinity;
r.materials.forEach(function (m) {
var have = countItemAdapter(char, m.itemId) || 0;
max = Math.min(max, Math.floor(have / m.qty));
});
return isFinite(max)? max: 0;
}
function craftOnce(char, r, rng, opts) {
var check = canCraft(char, r.id, opts);
if (!check.ok) return check;
if (!hasAddItem()) return fail(NO_ITEMS_REASON, { missing: []});
var consumed = consumeAdapter(char, r.materials);
if (!consumed.ok) return fail(consumed.reason, { missing: missingMaterials(char, r.materials)});
var quality = rollQuality(char, r, rng);
var critical = rngChance(rng, criticalCraftChance(char, r));
var bonusStats = bonusStatsFor(r, quality);
var item = makeItemAdapter(r.output.itemId, {
qty: r.output.qty, quality: quality, bonusStats: bonusStats,
crafted: true, craftedBy: char.name || char.id || '工匠',
craftRecipeId: r.id, rng: rng
});
if (item) {
if (!isStr(item.itemId)) item.itemId = r.output.itemId;
applyQualityToInstance(item, r, quality, char);
} else {
item = {
itemId: r.output.itemId, id: r.output.itemId,
name: itemName(r.output.itemId), icon: itemIcon(r.output.itemId),
qty: r.output.qty, quality: quality, bonusStats: bonusStats,
crafted: true, craftedBy: char.name || char.id || '工匠',
craftRecipeId: r.id
};
}
var added = addItemAdapter(char, item, r.output.qty);
if (!added.ok) {
// 放不進背包:退還材料,避免玩家損失
r.materials.forEach(function (m) { addItemAdapter(char, m.itemId, m.qty);});
return fail(added.reason + '(材料已退還)', { missing: []});
}
var refunded = [];
if (critical) {
// 暴擊製作:返還全部材料
r.materials.forEach(function (m) {
var back = addItemAdapter(char, m.itemId, m.qty);
if (back.ok) refunded.push({ itemId: m.itemId, qty: m.qty});
});
}
var xpGain = expectedCraftXp(r.id, char);
var gain = gainProfessionXp(char, r.profession, xpGain);
var stats = ensureCraftStats(char);
stats.totalCrafts += 1;
stats.byProfession[r.profession] = (stats.byProfession[r.profession] || 0) + 1;
stats.byQuality[quality] = (stats.byQuality[quality] || 0) + 1;
stats.materialsConsumed += sumBy(r.materials, function (m) { return m.qty;});
stats.xpEarned += xpGain;
if (critical) stats.criticalCrafts += 1;
if (quality === 'fine') stats.fineCrafts += 1;
if (quality === 'masterwork') stats.masterworkCrafts += 1;
if (quality === 'legendary_craft') stats.legendaryCrafts += 1;
return okResult({
item: item, quality: quality, bonusStats: bonusStats,
critical: critical, refunded: refunded,
xpGained: xpGain, leveled: gain.leveled, newLevel: gain.newLevel,
unlockedRecipes: gain.unlockedRecipes
});
}
function craft(char, recipeId, opts) {
opts = opts || {};
var r = recipeById(recipeId);
if (!r) return fail('找不到配方:' + recipeId, { results: [], xpGained: 0, leveled: false});
if (!char) return fail('沒有角色資料', { results: [], xpGained: 0, leveled: false});
var qty = clampInt(opts.qty, 1, 999);
var rng = resolveRng(opts.rng);
var results = [];
var totalXp = 0;
var leveled = false;
var unlockedAll = [];
var stopReason = '';
for (var i = 0; i < qty; i++) {
var one = craftOnce(char, r, rng, opts);
if (!one.ok) { stopReason = one.reason; break;}
results.push({
item: one.item, quality: one.quality,
bonusStats: one.bonusStats, critical: one.critical,
refunded: one.refunded
});
totalXp += one.xpGained;
if (one.leveled) leveled = true;
unlockedAll = unlockedAll.concat(one.unlockedRecipes || []);
}
if (!results.length) {
return fail(stopReason || '製作失敗', {
results: [], xpGained: 0, leveled: false, recipe: deepClone(r)
});
}
var qualityCounts = {};
results.forEach(function (res) {
qualityCounts[res.quality] = (qualityCounts[res.quality] || 0) + 1;
});
return okResult({
results: results, xpGained: totalXp, leveled: leveled,
newLevel: professionLevelOf(char, r.profession),
unlockedRecipes: unique(unlockedAll),
crafted: results.length, requested: qty,
partial: results.length < qty,
reason: results.length < qty? stopReason: '',
qualityCounts: qualityCounts,
criticalCount: results.filter(function (x) { return x.critical;}).length,
recipe: deepClone(r),
message: '製作了 ' + results.length + ' 次「' + r.name + '」' +
(leveled? ',' + professionName(r.profession) + '升級至 ' +
professionLevelOf(char, r.profession) + ' 級!': '')
});
}
// 純模擬:不動背包,估計品質分布/經驗/暴擊返還(示意)
function simulateCrafts(char, recipeId, times, seed) {
var r = recipeById(recipeId);
if (!r) return fail('找不到配方:' + recipeId);
times = clampInt(times, 1, 100000);
var rng = resolveRng(isNum(seed) || isStr(seed)? seed: 12345);
var ghost = {
name: char && char.name, luck: charLuck(char),
stats: { luck: charLuck(char)},
professions: {}, knownRecipes: learnedRecipeIds(char)
};
PROFESSION_IDS.forEach(function (p) {
ghost.professions[p] = { xp: readProfessionXp(char, p)};
});
var counts = { normal: 0, fine: 0, masterwork: 0, legendary_craft: 0};
var crits = 0, totalXp = 0, levels = 0;
for (var i = 0; i < times; i++) {
counts[rollQuality(ghost, r, rng)] += 1;
if (rngChance(rng, criticalCraftChance(ghost, r))) crits += 1;
var xp = expectedCraftXp(r.id, ghost);
totalXp += xp;
var gain = gainProfessionXp(ghost, r.profession, xp);
if (gain.leveled) levels += gain.levelsGained;
}
var materialTotals = {};
r.materials.forEach(function (m) {
materialTotals[m.itemId] = {
itemId: m.itemId, name: itemName(m.itemId),
gross: m.qty * times,
expectedRefund: round2(m.qty * crits),
net: round2(m.qty * (times - crits))
};
});
return okResult({
recipeId: r.id, times: times, qualityCounts: counts,
qualityRates: {
normal: round4(counts.normal / times), fine: round4(counts.fine / times),
masterwork: round4(counts.masterwork / times),
legendary_craft: round4(counts.legendary_craft / times)
},
criticalCount: crits, criticalRate: round4(crits / times),
totalXp: totalXp, levelsGained: levels,
endLevel: professionLevelOf(ghost, r.profession),
materials: keys(materialTotals).map(function (k) { return materialTotals[k];}),
outputQty: r.output.qty * times,
estimatedTimeSec: batchCraftTimeSec(r.id, times, char),
note: '模擬結果為示意,實際依隨機與等級變化浮動'
});
}

// ============================================================
// 附魔資料(≥18)
// E(id, 名稱, 適用部位, 屬性, [[材料,數量]...], 等級, 說明)
// ============================================================
var ENCHANTMENTS = {};
function E(id, name, slotTypes, stats, materials, levelReq, desc) {
ENCHANTMENTS[id] = {
id: id, name: name, slotTypes: slotTypes, stats: stats,
materials: materials.map(function (m) { return { itemId: m[0], qty: m[1]};}),
levelReq: levelReq, desc: desc, profession: 'enchanting'
};
}
E('ench_sharpness', '鋒利', ['weapon'], { atk: 4},
[['essence_magic', 2]], 3, '武器攻擊力 +4。');
E('ench_sharpness_greater', '高等鋒利', ['weapon'], { atk: 10},
[['essence_greater', 2]], 16, '武器攻擊力 +10。');
E('ench_flame', '烈焰', ['weapon'], { fireAtk: 6},
[['essence_magic', 1], ['elemental_fire', 1]], 8, '武器附加火焰傷害。');
E('ench_frost', '寒霜', ['weapon'], { frostAtk: 6, slowChance: 0.08},
[['essence_magic', 1], ['elemental_water', 1]], 8, '武器附加冰霜傷害並有機率緩速。');
E('ench_lightning', '雷霆', ['weapon'], { lightningAtk: 8, critRate: 0.02},
[['essence_greater', 1], ['elemental_air', 1]], 15, '武器附加雷電傷害與暴擊率。');
E('ench_vampiric', '吸血', ['weapon'], { lifeSteal: 0.04},
[['essence_greater', 2], ['bat_wing', 2]], 20, '攻擊回復造成傷害的 4%。');
E('ench_spellpower', '法術強度', ['weapon', 'staff', 'wand'], { magicAtk: 7, int: 3},
[['essence_magic', 2], ['crystal_arcane', 1]], 10, '法術傷害與智力提升。');
E('ench_defense', '堅固', ['armor', 'chest', 'helm', 'boots', 'gloves', 'shield'], { def: 5},
[['essence_magic', 2]], 3, '防禦力 +5。');
E('ench_defense_greater', '高等堅固', ['armor', 'chest', 'helm', 'boots', 'gloves', 'shield'], { def: 12},
[['essence_greater', 2]], 16, '防禦力 +12。');
E('ench_vitality', '活力', ['armor', 'chest', 'ring', 'amulet'], { vit: 5, maxHp: 40},
[['essence_magic', 2], ['herb_ginseng', 1]], 9, '體力與生命上限提升。');
E('ench_swiftness', '迅捷', ['boots'], { moveSpeed: 0.08, dex: 3},
[['essence_magic', 1], ['elemental_air', 1]], 7, '移動速度與敏捷提升。');
E('ench_strength', '力量', ['gloves', 'ring', 'amulet'], { str: 5},
[['essence_magic', 2], ['wolf_fang', 1]], 9, '力量 +5。');
E('ench_agility', '敏捷', ['gloves', 'boots', 'ring'], { dex: 5},
[['essence_magic', 2], ['spider_silk', 1]], 9, '敏捷 +5。');
E('ench_intellect', '智力', ['helm', 'ring', 'amulet'], { int: 5},
[['essence_magic', 2], ['crystal_arcane', 1]], 9, '智力 +5。');
E('ench_wisdom', '智慧', ['helm', 'amulet'], { wis: 5, mpRegen: 2},
[['essence_magic', 2], ['herb_moonpetal', 1]], 11, '智慧與魔力回復提升。');
E('ench_fire_resist', '抗火', ['armor', 'chest', 'shield', 'amulet'], { fireResist: 0.15},
[['essence_magic', 1], ['elemental_water', 1]], 8, '火焰抗性 +15%。');
E('ench_frost_resist', '抗寒', ['armor', 'chest', 'shield', 'amulet'], { frostResist: 0.15},
[['essence_magic', 1], ['elemental_fire', 1]], 8, '冰霜抗性 +15%。');
E('ench_luck', '幸運', ['ring', 'amulet', 'gloves'], { luck: 6},
[['essence_greater', 1], ['gem_amber', 1]], 14, '幸運 +6,掉寶與暴擊受益。');
E('ench_thorns', '荊棘', ['armor', 'chest', 'shield'], { thorns: 8},
[['essence_magic', 2], ['bone_fragment', 3]], 10, '受擊時反彈傷害。');
E('ench_regeneration', '再生', ['armor', 'chest', 'ring'], { hpRegen: 3},
[['essence_greater', 1], ['herb_ginseng', 2]], 15, '生命持續回復。');
E('ench_mana_flow', '魔力湧流', ['weapon', 'staff', 'wand', 'ring'], { mpRegen: 3, maxMp: 30},
[['essence_greater', 1], ['crystal_arcane', 1]], 15, '魔力上限與回復提升。');
E('ench_dragonslayer', '屠龍者', ['weapon'], { atk: 8, dragonDamage: 0.25},
[['essence_legendary', 1], ['dragon_scale', 1]], 28, '對龍類敵人傷害 +25%。');
E('ench_undying', '不朽', ['armor', 'chest', 'amulet'], { def: 8, maxHp: 80, deathSave: 1},
[['essence_legendary', 1], ['gem_diamond', 1]], 30, '致命傷害時保留 1 點生命(冷卻長)。');
E('ench_all_stats', '全能', ['ring', 'amulet', 'chest'], { allStats: 4},
[['essence_greater', 3]], 22, '所有屬性 +4。');

var SLOT_ALIASES = {
mainHand: 'weapon', offHand: 'shield', weapon: 'weapon', sword: 'weapon',
axe: 'weapon', dagger: 'weapon', mace: 'weapon', bow: 'weapon',
staff: 'staff', wand: 'wand', shield: 'shield',
head: 'helm', helm: 'helm', helmet: 'helm',
chest: 'chest', body: 'chest', armor: 'armor',
feet: 'boots', boots: 'boots', shoes: 'boots',
hands: 'gloves', gloves: 'gloves',
ring: 'ring', amulet: 'amulet', necklace: 'amulet'
};
function itemSlotType(instance) {
if (!isObj(instance)) return null;
var raw = instance.slot || instance.slotType || instance.equipSlot ||
instance.type || instance.category || instance.weaponType || instance.armorType;
if (isStr(raw) && SLOT_ALIASES[raw]) return SLOT_ALIASES[raw];
var id = String(instance.itemId || instance.id || '');
var def = siblingItemDef(id);
if (def) {
var defRaw = def.slot || def.slotType || def.equipSlot || def.type || def.category;
if (isStr(defRaw) && SLOT_ALIASES[defRaw]) return SLOT_ALIASES[defRaw];
}
if (/^(sword|axe|dagger|mace|bow)_/.test(id)) return 'weapon';
if (/^staff_/.test(id)) return 'staff';
if (/^wand_/.test(id)) return 'wand';
if (/^shield_/.test(id)) return 'shield';
if (/^helm_/.test(id)) return 'helm';
if (/^chest_|^armor_/.test(id)) return 'chest';
if (/^boots_/.test(id)) return 'boots';
if (/^gloves_/.test(id)) return 'gloves';
if (/^ring_/.test(id)) return 'ring';
if (/^amulet_/.test(id)) return 'amulet';
return isStr(raw)? raw: null;
}
function enchantmentById(id) {
if (isObj(id) && ENCHANTMENTS[id.id]) return ENCHANTMENTS[id.id];
return ENCHANTMENTS[id] || null;
}
function allEnchantments() {
return keys(ENCHANTMENTS).map(function (id) { return deepClone(ENCHANTMENTS[id]);})
.sort(function (a, b) { return a.levelReq - b.levelReq;});
}
function enchantmentsForSlot(slotType) {
var slot = SLOT_ALIASES[slotType] || slotType;
return allEnchantments().filter(function (e) {
return e.slotTypes.indexOf(slot) >= 0 ||
(slot === 'chest' && e.slotTypes.indexOf('armor') >= 0) ||
((slot === 'staff' || slot === 'wand') && e.slotTypes.indexOf('weapon') >= 0);
});
}
function enchantmentsForItem(instance) {
var slot = itemSlotType(instance);
if (!slot) return [];
return enchantmentsForSlot(slot);
}
function canEnchant(char, itemUid, enchantmentId) {
var ench = enchantmentById(enchantmentId);
if (!ench) return fail('找不到附魔:' + enchantmentId);
if (!char) return fail('沒有角色資料');
var level = professionLevelOf(char, 'enchanting');
if (level < ench.levelReq) {
return fail('附魔等級不足:需要 ' + ench.levelReq + ' 級,目前 ' + level + ' 級',
{ levelReq: ench.levelReq, level: level});
}
var located = findInstance(char, itemUid);
if (!located) return fail('找不到要附魔的物品');
var slot = itemSlotType(located.instance);
var compatible = enchantmentsForItem(located.instance)
.some(function (e) { return e.id === ench.id;});
if (!compatible) {
return fail('「' + ench.name + '」不能附魔在這個部位(' + (slot || '未知') + ')',
{ slotType: slot, slotTypes: ench.slotTypes.slice()});
}
if (!hasCountItem()) return fail(NO_ITEMS_REASON, { missing: []});
var missing = missingMaterials(char, ench.materials);
if (missing.length) {
return fail('材料不足:' + missing.map(function (m) {
return itemName(m.itemId) + ' 需要 ' + m.need + '、只有 ' + m.have;
}).join(';'), { missing: missing});
}
return okResult({
enchantment: deepClone(ench), item: located.instance,
replaces: located.instance.enchant? deepClone(located.instance.enchant): null,
missing: []
});
}
function enchantItem(char, itemUid, enchantmentId, rng) {
var check = canEnchant(char, itemUid, enchantmentId);
if (!check.ok) return check;
var ench = enchantmentById(enchantmentId);
var located = findInstance(char, itemUid);
var consumed = consumeAdapter(char, ench.materials);
if (!consumed.ok) return fail(consumed.reason);
var rand = resolveRng(rng);
// 附魔強度浮動:依附魔等級與幸運,0.9~1.2 倍
var level = professionLevelOf(char, 'enchanting');
var power = clamp(0.92 + rand() * 0.16 + (level - ench.levelReq) * 0.004 +
charLuck(char) * 0.001, 0.85, 1.3);
var rolledStats = {};
keys(ench.stats).forEach(function (k) {
var base = ench.stats[k];
rolledStats[k] = Math.abs(base) < 1? round4(base * power)
: Math.max(1, Math.round(base * power));
});
var previous = located.instance.enchant? deepClone(located.instance.enchant): null;
if (previous && isObj(previous.stats)) {
// 先移除舊附魔寫入的屬性,避免疊加
if (!isObj(located.instance.stats)) located.instance.stats = {};
keys(previous.stats).forEach(function (k) {
if (isNum(located.instance.stats[k])) {
located.instance.stats[k] = round2(located.instance.stats[k] - previous.stats[k]);
}
});
}
located.instance.enchant = {
id: ench.id, name: ench.name, stats: rolledStats,
power: round4(power), enchantedBy: char.name || char.id || '附魔師'
};
if (!isObj(located.instance.stats)) located.instance.stats = {};
keys(rolledStats).forEach(function (k) {
located.instance.stats[k] = round2(
(isNum(located.instance.stats[k])? located.instance.stats[k]: 0) + rolledStats[k]);
});
var xpGain = Math.round((18 + ench.levelReq * 4) *
(level - ench.levelReq >= 15? 0.3: 1) *
(1 + professionBonuses(char, 'enchanting').xpBonus));
var gain = gainProfessionXp(char, 'enchanting', xpGain);
recordCraftStat(char, 'enchantsDone', 1, 'enchanting');
recordCraftStat(char, 'xpEarned', xpGain);
return okResult({
item: located.instance,
enchantment: deepClone(ench),
enchant: deepClone(located.instance.enchant),
previousEnchant: previous,
power: round4(power),
xpGained: xpGain, leveled: gain.leveled, newLevel: gain.newLevel,
message: '成功將「' + ench.name + '」附魔到物品上' +
(previous? '(取代了「' + (previous.name || previous.id) + '」)': '')
});
}
function removeEnchant(char, itemUid) {
var located = findInstance(char, itemUid);
if (!located) return fail('找不到物品');
var previous = located.instance.enchant? deepClone(located.instance.enchant): null;
if (!previous) return fail('這件物品沒有附魔');
if (isObj(previous.stats) && isObj(located.instance.stats)) {
keys(previous.stats).forEach(function (k) {
if (isNum(located.instance.stats[k])) {
located.instance.stats[k] = round2(located.instance.stats[k] - previous.stats[k]);
}
});
}
delete located.instance.enchant;
return okResult({ item: located.instance, removed: previous});
}
// 分解產出預覽:依稀有度與物品等級
var RARITY_RANK = { common: 0, uncommon: 1, rare: 2, epic: 3, legendary: 4};
function itemRarity(instance) {
if (!isObj(instance)) return 'common';
var r = instance.rarity || (siblingItemDef(instance.itemId || instance.id) || {}).rarity;
return hasOwn(RARITY_RANK, r)? r: 'common';
}
function disenchantYield(instance, rng) {
var rarity = itemRarity(instance);
var rank = RARITY_RANK[rarity];
var itemLevel = isNum(instance && instance.level)? instance.level
: (isNum(instance && instance.itemLevel)? instance.itemLevel: 1);
var rand = rng? resolveRng(rng): null;
var yields = [];
function add(itemId, qty) { if (qty > 0) yields.push({ itemId: itemId, qty: qty});}
if (rank === 0) add('essence_magic', 1);
else if (rank === 1) add('essence_magic', 2);
else if (rank === 2) { add('essence_magic', 2); add('essence_greater', 1);}
else if (rank === 3) { add('essence_greater', 2); add('crystal_arcane', 1);}
else { add('essence_legendary', 1); add('essence_greater', 2);}
if (itemLevel >= 20) add('essence_magic', 1);
if (itemLevel >= 35) add('essence_greater', 1);
if (instance && instance.enchant) add('essence_magic', 1);
if (rand && rngChance(rand, 0.12 + rank * 0.05)) add('crystal_arcane', 1);
// 合併同 id
var merged = {};
yields.forEach(function (y) { merged[y.itemId] = (merged[y.itemId] || 0) + y.qty;});
return keys(merged).map(function (id) {
return { itemId: id, name: itemName(id), qty: merged[id]};
});
}
function disenchant(char, itemUid, rng) {
if (!char) return fail('沒有角色資料', { items: []});
var located = findInstance(char, itemUid);
if (!located) return fail('找不到要分解的物品', { items: []});
if (!hasAddItem()) return fail(NO_ITEMS_REASON, { items: []});
var rand = resolveRng(rng);
var yields = disenchantYield(located.instance, rand);
var rarity = itemRarity(located.instance);
var removed = removeInstance(char, located);
if (!removed) return fail('無法移除該物品,分解取消', { items: []});
var addedItems = [];
yields.forEach(function (y) {
var res = addItemAdapter(char, y.itemId, y.qty);
if (res.ok) addedItems.push({ itemId: y.itemId, qty: y.qty});
});
var xpGain = Math.round((10 + RARITY_RANK[rarity] * 14) *
(1 + professionBonuses(char, 'enchanting').xpBonus));
var gain = gainProfessionXp(char, 'enchanting', xpGain);
recordCraftStat(char, 'disenchantsDone', 1, 'enchanting');
recordCraftStat(char, 'xpEarned', xpGain);
return okResult({
items: addedItems, yields: yields, rarity: rarity,
xpGained: xpGain, leveled: gain.leveled, newLevel: gain.newLevel,
message: '分解完成,獲得 ' + addedItems.map(function (y) {
return itemName(y.itemId) + ' ×' + y.qty;
}).join('、')
});
}
// 精華兌換:3 份低階 -> 1 份高階;1 份高階 -> 2 份低階(有損耗)
var ESSENCE_TIERS = ['essence_magic', 'essence_greater', 'essence_legendary'];
function convertEssence(char, fromTier, qty, direction) {
qty = clampInt(qty, 1, 999);
var idx = ESSENCE_TIERS.indexOf(fromTier);
if (idx < 0) return fail('未知精華種類:' + fromTier);
var up = direction!== 'down';
if (up && idx >= ESSENCE_TIERS.length - 1) return fail('已是最高階精華');
if (!up && idx <= 0) return fail('已是最低階精華');
var need = up? qty * 3: qty;
var give = up? qty: qty * 2;
var target = ESSENCE_TIERS[up? idx + 1: idx - 1];
if (!hasCountItem() ||!hasAddItem()) return fail(NO_ITEMS_REASON);
var have = countItemAdapter(char, fromTier) || 0;
if (have < need) {
return fail(itemName(fromTier) + ' 不足:需要 ' + need + '、只有 ' + have,
{ missing: [{ itemId: fromTier, need: need, have: have}]});
}
var consumed = consumeAdapter(char, [{ itemId: fromTier, qty: need}]);
if (!consumed.ok) return consumed;
var added = addItemAdapter(char, target, give);
if (!added.ok) {
addItemAdapter(char, fromTier, need);
return fail(added.reason + '(精華已退還)');
}
return okResult({
from: { itemId: fromTier, qty: need},
to: { itemId: target, qty: give},
message: '將 ' + need + ' 份' + itemName(fromTier) + '兌換為 ' +
give + ' 份' + itemName(target)
});
}

// ============================================================
// 採集節點(≥16 種)
// N(id, 名稱, 圖示, 等級, 工具, 重生秒, [[物品,權重,數量,稀有?]...], 經驗, 區域, 說明)
// ============================================================
var GATHER_NODES = {};
function N(id, name, icon, levelReq, toolRequired, respawnSec, yields, xp, zones, desc) {
GATHER_NODES[id] = {
id: id, name: name, icon: icon, profession: 'gathering',
levelReq: levelReq, toolRequired: toolRequired, respawnSec: respawnSec,
yields: yields.map(function (y) {
return { itemId: y[0], weight: y[1], qty: y[2] || 1, rare:!!y[3]};
}),
xp: xp, zones: zones, desc: desc
};
}
N('node_copper_vein', '銅礦脈', '🪨', 1, 'pickaxe_iron', 60,
[['copper_ore', 70, 2], ['stone_rough', 25, 1], ['gem_amber', 5, 1, true]], 14,
['starter_village', 'mountain_mine'], '常見的銅礦脈,新手挖礦起點。');
N('node_tin_vein', '錫礦脈', '🪨', 2, 'pickaxe_iron', 75,
[['tin_ore', 75, 2], ['copper_ore', 20, 1], ['stone_rough', 5, 1]], 18,
['mountain_mine', 'frontier_outpost'], '與銅礦共生的錫礦。');
N('node_iron_vein', '鐵礦脈', '⛏️', 5, 'pickaxe_iron', 90,
[['iron_ore', 72, 2], ['coal', 20, 1], ['gem_ruby', 3, 1, true], ['stone_rough', 5, 1]], 30,
['mountain_mine', 'dwarven_hold'], '鐵礦與煤炭常一起出現。');
N('node_silver_vein', '銀礦脈', '⚪', 14, 'pickaxe_iron', 150,
[['silver_ore', 75, 2], ['iron_ore', 15, 1], ['gem_sapphire', 4, 1, true]], 70,
['mountain_mine', 'snow_village'], '月光下閃爍的銀礦脈。');
N('node_gold_vein', '金礦脈', '🟨', 18, 'pickaxe_iron', 180,
[['gold_ore', 78, 2], ['silver_ore', 14, 1], ['gem_diamond', 2, 1, true]], 95,
['desert_oasis', 'dwarven_hold'], '引人爭奪的金礦脈。');
N('node_mithril_vein', '秘銀礦脈', '💠', 25, 'pickaxe_iron', 300,
[['mithril_ore', 80, 1], ['crystal_arcane', 12, 1], ['gem_diamond', 3, 1, true]], 150,
['dwarven_hold', 'volcanic_forge'], '矮人守護的秘銀礦脈。');
N('node_crystal_cluster', '水晶簇', '🔮', 10, 'pickaxe_iron', 160,
[['crystal_arcane', 70, 1], ['gem_emerald', 10, 1], ['essence_magic', 15, 1]], 60,
['academy', 'floating_isles'], '蘊含奧術能量的水晶簇。');
N('node_obsidian', '黑曜石岩層', '🖤', 16, 'pickaxe_iron', 170,
[['obsidian_shard', 80, 2], ['coal', 12, 1], ['elemental_fire', 5, 1, true]], 85,
['volcanic_forge'], '火山地帶的黑曜石。');
N('node_herb_patch', '藥草叢', '🌿', 1, 'sickle_herbalism', 45,
[['herb_mint', 55, 2], ['herb_sage', 35, 1], ['berry_wild', 10, 1]], 13,
['starter_village', 'forest_camp'], '隨處可見的藥草叢。');
N('node_moonpetal', '月瓣花圃', '🌸', 12, 'sickle_herbalism', 140,
[['herb_moonpetal', 70, 1], ['herb_sage', 20, 1], ['essence_magic', 6, 1, true]], 65,
['elven_grove', 'swamp_hut'], '只在月夜綻放的花圃。');
N('node_firebloom', '火焰花叢', '🌺', 9, 'sickle_herbalism', 120,
[['herb_firebloom', 75, 1], ['herb_mint', 15, 1], ['elemental_fire', 4, 1, true]], 52,
['volcanic_forge', 'desert_oasis'], '生長在炎熱地帶的花。');
N('node_frostleaf', '霜葉草叢', '🍃', 9, 'sickle_herbalism', 120,
[['herb_frostleaf', 75, 1], ['herb_sage', 15, 1], ['elemental_water', 4, 1, true]], 52,
['snow_village'], '覆著薄霜的藥草。');
N('node_ginseng', '人參叢', '🫚', 20, 'sickle_herbalism', 240,
[['herb_ginseng', 65, 1], ['herb_moonpetal', 20, 1], ['mushroom_glow', 10, 1]], 115,
['forest_camp', 'monastery'], '珍貴的人參,採集需耐心。');
N('node_mushroom_ring', '蘑菇圈', '🍄', 3, 'sickle_herbalism', 60,
[['mushroom_common', 65, 2], ['mushroom_glow', 25, 1], ['herb_mint', 10, 1]], 20,
['forest_camp', 'swamp_hut'], '精靈傳說中的蘑菇圈。');
N('node_pine_tree', '松樹', '🌲', 1, 'axe_woodcutting', 50,
[['wood_pine', 85, 2], ['berry_wild', 8, 1], ['honey', 4, 1, true]], 13,
['starter_village', 'forest_camp', 'snow_village'], '筆直的松樹。');
N('node_oak_tree', '橡樹', '🌳', 4, 'axe_woodcutting', 80,
[['wood_oak', 85, 2], ['apple', 10, 1], ['herb_sage', 5, 1]], 26,
['forest_camp', 'elven_grove'], '堅硬的橡木來源。');
N('node_ancient_tree', '古樹', '🌲', 18, 'axe_woodcutting', 260,
[['wood_ancient', 80, 1], ['herb_moonpetal', 12, 1], ['essence_greater', 4, 1, true]], 105,
['elven_grove'], '千年古樹,精靈會不高興(示意)。');
N('node_beast_carcass', '野獸遺骸', '🦴', 2, 'knife_skinning', 70,
[['leather', 55, 2], ['meat_boar', 30, 1], ['bone_fragment', 12, 1], ['wolf_fang', 3, 1, true]], 18,
['wilderness', 'forest_camp'], '剝皮取肉的來源。');
N('node_deer_trail', '鹿群足跡', '🦌', 6, 'knife_skinning', 100,
[['meat_venison', 50, 1], ['thick_leather', 35, 1], ['leather', 12, 1]], 36,
['forest_camp', 'wilderness'], '追蹤鹿群取得鹿肉與厚皮。');
N('node_farm_plot', '農田', '🌾', 1, null, 55,
[['vegetable_potato', 40, 2], ['vegetable_carrot', 30, 1], ['flour', 15, 1], ['egg', 10, 1]], 12,
['starter_village', 'harbor_town'], '村莊旁的農田(記得付錢,示意)。');
N('node_berry_bush', '野莓灌木', '🫐', 1, null, 40,
[['berry_wild', 70, 2], ['apple', 20, 1], ['honey', 5, 1, true]], 11,
['forest_camp', 'starter_village'], '酸甜的野莓。');
N('node_spider_nest', '蜘蛛巢', '🕸️', 8, 'knife_skinning', 130,
[['spider_silk', 70, 2], ['cloth_silk', 15, 1], ['essence_magic', 8, 1, true]], 48,
['swamp_hut', 'dungeon'], '黏膩的蜘蛛巢穴。');
N('node_elemental_rift', '元素裂隙', '🌪️', 22, null, 280,
[['elemental_fire', 25, 1], ['elemental_water', 25, 1],
['elemental_earth', 25, 1], ['elemental_air', 20, 1], ['essence_greater', 5, 1, true]], 135,
['floating_isles', 'volcanic_forge'], '元素能量外洩的裂隙。');

var TOOL_INFO = {
pickaxe_iron: { id: 'pickaxe_iron', name: '鐵鎬', icon: '⛏️', forNodes: '礦脈'},
axe_woodcutting: { id: 'axe_woodcutting', name: '伐木斧', icon: '🪓', forNodes: '樹木'},
sickle_herbalism: { id: 'sickle_herbalism', name: '採藥鐮', icon: '🌙', forNodes: '藥草'},
knife_skinning: { id: 'knife_skinning', name: '剝皮刀', icon: '🔪', forNodes: '野獸'},
fishing_rod: { id: 'fishing_rod', name: '釣竿', icon: '🎣', forNodes: '釣魚'},
fishing_rod_master: { id: 'fishing_rod_master', name: '大師釣竿', icon: '🎣', forNodes: '釣魚'}
};
function gatherNodeById(nodeId) {
if (isObj(nodeId) && GATHER_NODES[nodeId.id]) return GATHER_NODES[nodeId.id];
return GATHER_NODES[nodeId] || null;
}
function allGatherNodes() {
return keys(GATHER_NODES).map(function (id) { return deepClone(GATHER_NODES[id]);})
.sort(function (a, b) { return a.levelReq - b.levelReq;});
}
function nodesInZone(zoneId) {
return allGatherNodes().filter(function (n) { return n.zones.indexOf(zoneId) >= 0;});
}
function nodesYielding(itemId) {
return allGatherNodes().filter(function (n) {
return n.yields.some(function (y) { return y.itemId === itemId;});
});
}
function nodeYieldForecast(nodeId) {
var node = gatherNodeById(nodeId);
if (!node) return null;
var totalWeight = sumBy(node.yields, function (y) { return y.weight;});
return {
nodeId: node.id, name: node.name, levelReq: node.levelReq,
toolRequired: node.toolRequired, respawnSec: node.respawnSec, xp: node.xp,
yields: node.yields.map(function (y) {
return {
itemId: y.itemId, name: itemName(y.itemId), qty: y.qty, rare: y.rare,
chance: round4(totalWeight > 0? y.weight / totalWeight: 0),
expectedQty: round4(totalWeight > 0? (y.weight / totalWeight) * y.qty: 0)
};
})
};
}
function bestNodeForItem(itemId) {
var candidates = nodesYielding(itemId).map(function (n) {
var forecast = nodeYieldForecast(n.id);
var entry = forecast.yields.filter(function (y) { return y.itemId === itemId;})[0];
return {
nodeId: n.id, name: n.name, levelReq: n.levelReq,
expectedQty: entry? entry.expectedQty: 0,
chance: entry? entry.chance: 0, respawnSec: n.respawnSec,
expectedPerHour: entry? round2(entry.expectedQty * 3600 / Math.max(1, n.respawnSec)): 0
};
});
candidates.sort(function (a, b) { return b.expectedPerHour - a.expectedPerHour;});
return candidates;
}
function charHasTool(char, toolId, opts) {
if (!toolId) return true;
if (opts && opts.ignoreTool) return true;
if (char && Array.isArray(char.tools)) return char.tools.indexOf(toolId) >= 0;
if (hasCountItem()) return (countItemAdapter(char, toolId) || 0) > 0;
// 沒有工具資訊來源時不擋人(呼叫端可傳 opts.checkTool 強制檢查 char.tools)
return!(opts && opts.checkTool);
}
function gatherCooldownRemaining(char, nodeId, opts) {
var node = gatherNodeById(nodeId);
if (!node ||!char ||!isObj(char.gatherCooldowns)) return 0;
var readyAt = char.gatherCooldowns[node.id];
if (!isNum(readyAt)) return 0;
return Math.max(0, Math.ceil((readyAt - nowMs(opts)) / 1000));
}
function canGather(char, nodeId, opts) {
opts = opts || {};
var node = gatherNodeById(nodeId);
if (!node) return fail('找不到採集節點:' + nodeId);
if (!char) return fail('沒有角色資料');
var level = professionLevelOf(char, 'gathering');
if (level < node.levelReq) {
return fail('採集等級不足:需要 ' + node.levelReq + ' 級,目前 ' + level + ' 級',
{ levelReq: node.levelReq, level: level});
}
if (!charHasTool(char, node.toolRequired, opts)) {
return fail('需要工具:' + (TOOL_INFO[node.toolRequired]
? TOOL_INFO[node.toolRequired].name: itemName(node.toolRequired)),
{ toolRequired: node.toolRequired});
}
if (!opts.ignoreCooldown) {
var remaining = gatherCooldownRemaining(char, node.id, opts);
if (remaining > 0) {
return fail('節點尚未重生,還需 ' + formatDuration(remaining),
{ cooldownRemainingSec: remaining});
}
}
return okResult({ node: deepClone(node), forecast: nodeYieldForecast(node.id)});
}
function gather(char, nodeId, rng, opts) {
if (isObj(rng) &&!opts) { opts = rng; rng = opts.rng;}
opts = opts || {};
var check = canGather(char, nodeId, opts);
if (!check.ok) return fail(check.reason, { items: [], xpGained: 0, rareFind: false});
var node = gatherNodeById(nodeId);
var rand = resolveRng(rng || opts.rng);
var level = professionLevelOf(char, 'gathering');
var bonus = professionBonuses(char, 'gathering');
var rolls = 1;
if (rngChance(rand, clamp(0.15 + (level - node.levelReq) * 0.01 + bonus.yieldBonus, 0, 0.75))) rolls += 1;
if (rngChance(rand, clamp(bonus.yieldBonus * 0.5, 0, 0.4))) rolls += 1;
var collected = {};
var rareFind = false;
for (var i = 0; i < rolls; i++) {
var entry = weightedPick(node.yields.map(function (y) {
return { value: y, weight: y.weight * (y.rare? 1 + bonus.rareBonus * 8 + charLuck(char) * 0.02: 1)};
}), rand);
if (!entry) continue;
var qty = entry.qty;
if (rngChance(rand, 0.12 + bonus.yieldBonus * 0.4)) qty += 1;
collected[entry.itemId] = (collected[entry.itemId] || 0) + qty;
if (entry.rare) rareFind = true;
}
// 稀有發現:額外一擲專抽稀有產出
if (!rareFind && rngChance(rand, 0.03 + bonus.rareBonus + charLuck(char) * 0.001)) {
var rares = node.yields.filter(function (y) { return y.rare;});
if (rares.length) {
var rare = pick(rares, rand);
collected[rare.itemId] = (collected[rare.itemId] || 0) + 1;
rareFind = true;
}
}
var items = keys(collected).map(function (id) {
return { itemId: id, name: itemName(id), qty: collected[id]};
});
if (!hasAddItem() &&!opts.preview) {
return fail(NO_ITEMS_REASON, { items: items, xpGained: 0, rareFind: rareFind, added: false});
}
var addedItems = [];
if (!opts.preview) {
items.forEach(function (it) {
if (addItemAdapter(char, it.itemId, it.qty).ok) addedItems.push(it);
});
if (!isObj(char.gatherCooldowns)) char.gatherCooldowns = {};
char.gatherCooldowns[node.id] = nowMs(opts) + node.respawnSec * 1000;
}
var diff = level - node.levelReq;
var xpScale = diff >= 15? 0.2: (diff >= 8? 0.55: 1);
var xpGain = opts.preview? 0
: Math.round(node.xp * xpScale * (1 + bonus.xpBonus));
var gain = opts.preview? { leveled: false, newLevel: level}
: gainProfessionXp(char, 'gathering', xpGain);
if (!opts.preview) {
recordCraftStat(char, 'totalGathered', 1, 'gathering');
if (rareFind) recordCraftStat(char, 'rareFinds', 1);
recordCraftStat(char, 'xpEarned', xpGain);
}
return okResult({
items: opts.preview? items: addedItems,
xpGained: xpGain, rareFind: rareFind, rolls: rolls,
leveled: gain.leveled, newLevel: gain.newLevel,
respawnSec: node.respawnSec, node: deepClone(node),
message: '採集「' + node.name + '」獲得 ' + items.map(function (it) {
return it.name + ' ×' + it.qty;
}).join('、') + (rareFind? '(稀有發現!)': '')
});
}

// ============================================================
// 釣魚:魚種表(≥14)與水域
// F(id, 名稱, 圖示, 稀有度, 權重, [最小cm,最大cm], [水域...], 價格, 說明)
// ============================================================
var FISHING_ZONES = {
river: { id: 'river', name: '河流', icon: '🏞️'},
lake: { id: 'lake', name: '湖泊', icon: '🛶'},
pond: { id: 'pond', name: '池塘', icon: '🐸'},
sea: { id: 'sea', name: '海洋', icon: '🌊'},
deep_sea: { id: 'deep_sea', name: '深海', icon: '🐙'},
swamp: { id: 'swamp', name: '沼澤', icon: '🌿'},
ice_lake: { id: 'ice_lake', name: '冰湖', icon: '🧊'},
hot_spring: { id: 'hot_spring', name: '溫泉', icon: '♨️'}
};
var FISH = [];
function F(id, name, icon, rarity, weight, sizeCm, zones, price, desc) {
FISH.push({
id: id, name: name, icon: icon, rarity: rarity, weight: weight,
sizeCm: sizeCm, zones: zones, price: price, desc: desc,
cookingRecipeIds: []
});
}
F('fish_carp', '鯉魚', '🐟', 'common', 100, [18, 55], ['river', 'pond', 'lake'], 8, '最常見的淡水魚。');
F('fish_trout', '鱒魚', '🐠', 'common', 85, [20, 48], ['river', 'lake'], 12, '烤起來特別香。');
F('fish_bass', '鱸魚', '🐟', 'common', 70, [22, 60], ['lake', 'river'], 14, '力道十足的淡水魚。');
F('fish_catfish', '鯰魚', '🐡', 'common', 55, [30, 90], ['river', 'swamp', 'pond'], 13, '夜行性的大魚。');
F('fish_salmon', '鮭魚', '🍣', 'uncommon', 42, [45, 95], ['river', 'sea', 'ice_lake'], 30, '逆流而上的鮭魚,生魚片首選。');
F('fish_tuna', '鮪魚', '🐟', 'uncommon', 36, [70, 180], ['sea', 'deep_sea'], 42, '海洋中的速度選手。');
F('fish_eel', '鰻魚', '🐍', 'uncommon', 34, [40, 110], ['swamp', 'river', 'sea'], 28, '滑溜難抓,蒲燒美味。');
F('fish_pike', '狗魚', '🐟', 'uncommon', 30, [45, 105], ['lake', 'ice_lake'], 26, '淡水掠食者。');
F('fish_koi', '錦鯉', '🎏', 'rare', 14, [25, 70], ['pond', 'lake'], 95, '象徵好運的錦鯉。');
F('fish_golden_carp', '金鯉', '✨', 'rare', 10, [20, 60], ['pond', 'river'], 130, '通體金黃的稀有鯉魚。');
F('fish_moonfish', '月光魚', '🌙', 'rare', 9, [18, 45], ['lake', 'ice_lake'], 150, '鱗片如月光般閃爍。');
F('fish_lava_eel', '熔岩鰻', '🔥', 'rare', 7, [50, 120], ['hot_spring'], 175, '只在溫泉深處出沒。');
F('fish_abyssal', '深淵魚', '🐙', 'epic', 4, [60, 160], ['deep_sea'], 320, '來自深海的發光魚。');
F('fish_dragon_koi', '龍鯉', '🐉', 'epic', 3, [40, 100], ['lake', 'hot_spring'], 420, '傳說中能化龍的鯉魚。');
F('fish_leviathan_fry', '利維坦幼魚', '🐋', 'legendary', 1, [120, 300], ['deep_sea', 'sea'], 950, '傳說巨獸的幼體,放生或許有好報。');
F('fish_crystal', '水晶魚', '💎', 'epic', 3, [15, 40], ['ice_lake', 'deep_sea'], 380, '身體近乎透明的水晶魚。');
// 魚 -> 烹飪配方連結(依配方材料反查)
FISH.forEach(function (fish) {
fish.cookingRecipeIds = recipesUsing(fish.id).map(function (r) { return r.id;});
ITEM_INFO[fish.id] = {
id: fish.id, name: fish.name, icon: fish.icon,
price: fish.price, category: 'fish'
};
});
function fishById(fishId) {
for (var i = 0; i < FISH.length; i++) if (FISH[i].id === fishId) return FISH[i];
return null;
}
function fishInZone(zone) {
return FISH.filter(function (f) { return f.zones.indexOf(zone) >= 0;})
.map(deepClone);
}
function fishingForecast(zone, char) {
var pool = FISH.filter(function (f) { return f.zones.indexOf(zone) >= 0;});
if (!pool.length) return null;
var luckBoost = char? charLuck(char) * 0.01: 0;
var weighted = pool.map(function (f) {
var rank = RARITY_RANK[f.rarity] || 0;
return { fish: f, w: f.weight * (1 + rank * luckBoost)};
});
var total = sumBy(weighted, function (x) { return x.w;});
return {
zone: zone, zoneName: FISHING_ZONES[zone]? FISHING_ZONES[zone].name: zone,
fish: weighted.map(function (x) {
return {
fishId: x.fish.id, name: x.fish.name, rarity: x.fish.rarity,
chance: round4(x.w / total), price: x.fish.price,
cookingRecipeIds: x.fish.cookingRecipeIds.slice()
};
}).sort(function (a, b) { return b.chance - a.chance;})
};
}
function fishing(char, zone, rng, opts) {
if (isObj(rng) &&!opts) { opts = rng; rng = opts.rng;}
opts = opts || {};
var zoneId = isObj(zone)? (zone.id || zone.zoneId): zone;
if (!FISHING_ZONES[zoneId]) {
return fail('未知釣魚水域:' + zoneId + '(可用:' +
keys(FISHING_ZONES).join('、') + ')', { items: []});
}
if (!char) return fail('沒有角色資料', { items: []});
if (!charHasTool(char, 'fishing_rod', opts) &&
!charHasTool(char, 'fishing_rod_master', opts)) {
return fail('需要工具:釣竿', { items: [], toolRequired: 'fishing_rod'});
}
var rand = resolveRng(rng || opts.rng);
var level = professionLevelOf(char, 'gathering');
var bonus = professionBonuses(char, 'gathering');
var baitBonus = 0;
if (opts.bait && hasCountItem() && (countItemAdapter(char, opts.bait) || 0) > 0) {
consumeAdapter(char, [{ itemId: opts.bait, qty: 1}]);
baitBonus = opts.bait === 'bait_lure'? 0.35: 0.15;
}
var pool = FISH.filter(function (f) { return f.zones.indexOf(zoneId) >= 0;});
var fish = weightedPick(pool.map(function (f) {
var rank = RARITY_RANK[f.rarity] || 0;
var boost = 1 + rank * (0.06 + level * 0.006 + baitBonus + bonus.rareBonus * 2 +
charLuck(char) * 0.008);
return { value: f, weight: f.weight * boost};
}), rand);
if (!fish) return fail('這片水域釣不到魚', { items: []});
var sizeRatio = Math.pow(rand(), 1.6); // 大魚較罕見
var sizeCm = round2(fish.sizeCm[0] + (fish.sizeCm[1] - fish.sizeCm[0]) * sizeRatio);
var trophy = sizeRatio >= 0.92;
var weightKg = round2(Math.pow(sizeCm / 30, 3) * 0.32);
var rank = RARITY_RANK[fish.rarity] || 0;
var rareFind = rank >= 2 || trophy;
var item = {
itemId: fish.id, id: fish.id, name: fish.name, icon: fish.icon,
qty: 1, rarity: fish.rarity, sizeCm: sizeCm, weightKg: weightKg,
trophy: trophy, caughtIn: zoneId
};
if (!hasAddItem() &&!opts.preview) {
return fail(NO_ITEMS_REASON, { items: [item], fish: deepClone(fish), rareFind: rareFind});
}
if (!opts.preview) addItemAdapter(char, item, 1);
var xpGain = opts.preview? 0: Math.round(
(10 + rank * 16 + (trophy? 25: 0)) * (1 + bonus.xpBonus));
var gain = opts.preview? { leveled: false, newLevel: level}
: gainProfessionXp(char, 'gathering', xpGain);
if (!opts.preview) {
recordCraftStat(char, 'fishCaught', 1, 'gathering');
if (trophy) recordCraftStat(char, 'trophyFish', 1);
if (rareFind) recordCraftStat(char, 'rareFinds', 1);
recordCraftStat(char, 'xpEarned', xpGain);
}
return okResult({
items: [item], fish: deepClone(fish), sizeCm: sizeCm,
weightKg: weightKg, trophy: trophy, rareFind: rareFind,
xpGained: xpGain, leveled: gain.leveled, newLevel: gain.newLevel,
zone: zoneId,
message: '釣到了「' + fish.name + '」(' + sizeCm + ' cm,' + weightKg + ' kg)' +
(trophy? '— 獎盃級大魚!': '')
});
}
function fishingContest(char, zone, casts, seed) {
// 純模擬釣魚比賽:不動背包,比總重量與最大魚
casts = clampInt(casts, 1, 500);
var rng = resolveRng(isNum(seed) || isStr(seed)? seed: 'contest');
var ghost = { tools: ['fishing_rod'], professions: {}, stats: { luck: charLuck(char)}};
PROFESSION_IDS.forEach(function (p) {
ghost.professions[p] = { xp: readProfessionXp(char, p)};
});
var caught = [], totalWeight = 0, biggest = null;
for (var i = 0; i < casts; i++) {
var res = fishing(ghost, zone, rng, { preview: true, ignoreTool: true});
if (!res.ok) return res;
caught.push(res.items[0]);
totalWeight += res.weightKg;
if (!biggest || res.sizeCm > biggest.sizeCm) biggest = res.items[0];
}
return okResult({
zone: zone, casts: casts, caught: caught,
totalWeightKg: round2(totalWeight), biggest: biggest,
trophyCount: caught.filter(function (c) { return c.trophy;}).length
});
}

// ============================================================
// 食物增益:食用由物品系統 useItem 處理,此處提供增益定義與套用
// B(itemId, 名稱, 秒數, 屬性, 分組, 說明)
// ============================================================
var FOOD_BUFFS = {};
function B(itemId, name, durationSec, stats, stackGroup, desc) {
FOOD_BUFFS[itemId] = {
id: 'buff_' + itemId, itemId: itemId, name: name,
icon: itemIcon(itemId), durationSec: durationSec, stats: stats,
stackGroup: stackGroup || 'food', desc: desc
};
}
B('food_bread', '飽足', 600, { hpRegen: 1}, 'food', '生命緩慢回復。');
B('food_grilled_fish', '烤魚香氣', 900, { dex: 2}, 'food', '敏捷 +2。');
B('food_herb_tea', '清心', 900, { mpRegen: 2, wis: 1}, 'drink', '魔力回復與智慧提升。');
B('food_honey_tea', '暖身', 900, { hpRegen: 2, vit: 1}, 'drink', '生命回復與體力提升。');
B('food_berry_jam', '甜蜜', 600, { luck: 1}, 'food', '幸運 +1。');
B('food_rice_ball', '飯糰能量', 600, { vit: 2}, 'food', '體力 +2。');
B('food_boar_stew', '野豬之力', 1800, { str: 4, maxHp: 30}, 'food', '力量 +4、生命上限 +30。');
B('food_salad', '清爽', 1200, { dex: 3, moveSpeed: 0.03}, 'food', '敏捷與移動速度提升。');
B('food_fish_soup', '魚湯智慧', 1800, { int: 4, mpRegen: 1}, 'food', '智力 +4、魔力回復提升。');
B('food_mushroom_soup', '蘑菇活力', 1800, { vit: 4, maxHp: 40}, 'food', '體力 +4、生命上限 +40。');
B('food_smoked_fish', '燻魚風味', 1500, { dex: 3, critRate: 0.01}, 'food', '敏捷與暴擊率提升。');
B('food_apple_pie', '蘋果派幸福', 1200, { allStats: 1}, 'food', '所有屬性 +1。');
B('food_venison_steak', '鹿肉力量', 2400, { str: 7, atk: 4}, 'food', '力量 +7、攻擊 +4。');
B('drink_ale', '微醺', 1200, { str: 3, vit: 3, dex: -2}, 'alcohol',
'力量與體力提升、敏捷下降。未滿十八歲禁止飲酒。');
B('food_noodle_soup', '麵食滿足', 2400, { allStats: 2, hpRegen: 2}, 'food',
'所有屬性 +2、生命回復提升。');
B('food_honey_cake', '蜂蜜甜香', 1500, { wis: 3, luck: 2}, 'food', '智慧 +3、幸運 +2。');
B('food_sashimi', '生魚片鮮味', 2400, { dex: 5, critRate: 0.03}, 'food',
'敏捷 +5、暴擊率 +3%。');
B('drink_rice_wine', '米酒暖意', 1800, { wis: 4, mpRegen: 2, dex: -1}, 'alcohol',
'智慧與魔力回復提升。未滿十八歲禁止飲酒。');
B('food_feast', '豐盛大餐', 3600, { allStats: 5, maxHp: 100, hpRegen: 3}, 'feast',
'全屬性 +5、生命上限 +100,持續一小時。');
B('food_dragon_steak', '龍之力量', 3600, { str: 15, atk: 12, fireResist: 0.2}, 'feast',
'力量 +15、攻擊 +12、抗火 +20%。');
// 靈藥增益(煉金產出,與食物分開分組,可同時存在)
var ELIXIR_BUFFS = {};
function EB(itemId, name, durationSec, stats, desc) {
ELIXIR_BUFFS[itemId] = {
id: 'buff_' + itemId, itemId: itemId, name: name,
icon: itemIcon(itemId), durationSec: durationSec, stats: stats,
stackGroup: 'elixir', desc: desc
};
}
EB('elixir_strength', '力量靈藥', 1800, { str: 8}, '力量 +8。');
EB('elixir_agility', '敏捷靈藥', 1800, { dex: 8}, '敏捷 +8。');
EB('elixir_intellect', '智力靈藥', 1800, { int: 8}, '智力 +8。');
EB('elixir_vitality', '活力靈藥', 1800, { vit: 8, maxHp: 60}, '體力 +8、生命上限 +60。');
EB('flask_stamina', '耐力合劑', 2400, { moveSpeed: 0.1, vit: 4}, '移動速度 +10%、體力 +4。');
EB('elixir_luck', '幸運靈藥', 1800, { luck: 10}, '幸運 +10。');
EB('tonic_philosopher', '賢者補劑', 3600, { allStats: 6, hpRegen: 4, mpRegen: 4},
'全屬性與回復大幅提升(示意)。');
EB('potion_resist_fire', '抗火', 1800, { fireResist: 0.35}, '火焰抗性 +35%。');
EB('potion_resist_frost', '抗寒', 1800, { frostResist: 0.35}, '冰霜抗性 +35%。');
EB('weapon_oil', '火焰武器油', 1800, { fireAtk: 8}, '武器附加火焰傷害。');

function foodBuffFor(itemId) {
var buff = FOOD_BUFFS[itemId] || ELIXIR_BUFFS[itemId];
return buff? deepClone(buff): null;
}
function allFoodBuffs() {
return keys(FOOD_BUFFS).map(function (id) { return deepClone(FOOD_BUFFS[id]);});
}
function ensureActiveBuffs(char) {
if (!Array.isArray(char.activeBuffs)) char.activeBuffs = [];
return char.activeBuffs;
}
function applyFoodBuff(char, itemId, opts) {
opts = opts || {};
if (!char) return fail('沒有角色資料');
var buff = FOOD_BUFFS[itemId] || ELIXIR_BUFFS[itemId];
if (!buff) return fail('這個物品沒有食物/靈藥增益:' + itemId);
var now = nowMs(opts);
var list = ensureActiveBuffs(char);
// 同分組增益互相取代(食物/飲料/酒/大餐/靈藥各一)
var replaced = null;
for (var i = list.length - 1; i >= 0; i--) {
if (list[i].stackGroup === buff.stackGroup) {
replaced = list[i];
list.splice(i, 1);
}
}
var potency = isNum(opts.potency)? clamp(opts.potency, 0.5, 2): 1;
var stats = {};
keys(buff.stats).forEach(function (k) {
var v = buff.stats[k] * potency;
stats[k] = Math.abs(buff.stats[k]) < 1? round4(v): Math.round(v);
});
var active = {
buffId: buff.id, itemId: itemId, name: buff.name, icon: buff.icon,
stackGroup: buff.stackGroup, stats: stats,
appliedAt: now, expiresAt: now + buff.durationSec * 1000,
durationSec: buff.durationSec
};
list.push(active);
return okResult({
buff: deepClone(active), replaced: replaced? deepClone(replaced): null,
message: '獲得增益「' + buff.name + '」,持續 ' + formatDuration(buff.durationSec)
});
}
function activeFoodBuffs(char, opts) {
if (!char ||!Array.isArray(char.activeBuffs)) return [];
var now = nowMs(opts);
char.activeBuffs = char.activeBuffs.filter(function (b) {
return isNum(b.expiresAt) && b.expiresAt > now;
});
return char.activeBuffs.map(function (b) {
var copy = deepClone(b);
copy.remainingSec = Math.max(0, Math.ceil((b.expiresAt - now) / 1000));
return copy;
});
}
function foodBuffTotals(char, opts) {
var totals = {};
activeFoodBuffs(char, opts).forEach(function (b) {
keys(b.stats || {}).forEach(function (k) {
totals[k] = round4((totals[k] || 0) + b.stats[k]);
});
});
return totals;
}
function clearFoodBuffs(char, stackGroup) {
if (!char ||!Array.isArray(char.activeBuffs)) return okResult({ removed: 0});
var before = char.activeBuffs.length;
char.activeBuffs = stackGroup
? char.activeBuffs.filter(function (b) { return b.stackGroup!== stackGroup;})
: [];
return okResult({ removed: before - char.activeBuffs.length});
}
function bestFoodBuffForStat(stat) {
var pool = allFoodBuffs().concat(
keys(ELIXIR_BUFFS).map(function (id) { return deepClone(ELIXIR_BUFFS[id]);}));
return pool.filter(function (b) { return isNum(b.stats[stat]);})
.sort(function (a, b) { return b.stats[stat] - a.stats[stat];})
.map(function (b) {
return {
itemId: b.itemId, name: b.name, value: b.stats[stat],
durationSec: b.durationSec, recipeIds: recipesProducing(b.itemId)
.map(function (r) { return r.id;})
};
});
}

// ============================================================
// 材料規劃器:遞迴展開子配方
// ============================================================
function craftingPlanner(char, recipeId, qty, opts) {
opts = opts || {};
var root = recipeById(recipeId);
if (!root) return fail('找不到配方:' + recipeId);
qty = clampInt(qty, 1, 9999);
var baseMaterials = {};
var intermediate = {};
var stepsByRecipe = {};
var stepOrder = [];
var totalXp = 0;
var stationsNeeded = {};
var surplus = {};

function plan(recipe, craftsNeeded, visiting) {
var entry = stepsByRecipe[recipe.id];
if (!entry) {
entry = {
recipeId: recipe.id, name: recipe.name, icon: recipe.icon,
profession: recipe.profession, station: recipe.station,
levelReq: recipe.levelReq, crafts: 0,
outputItemId: recipe.output.itemId, outputQty: 0,
materials: {}, xp: 0,
known: char? isRecipeKnown(char, recipe.id): null,
levelMet: char? professionLevelOf(char, recipe.profession) >= recipe.levelReq: null
};
stepsByRecipe[recipe.id] = entry;
stepOrder.push(recipe.id);
}
entry.crafts += craftsNeeded;
entry.outputQty += craftsNeeded * recipe.output.qty;
entry.xp += craftsNeeded * recipe.xp;
totalXp += craftsNeeded * recipe.xp;
if (recipe.station!== 'none') stationsNeeded[recipe.station] = true;
recipe.materials.forEach(function (m) {
var need = m.qty * craftsNeeded;
entry.materials[m.itemId] = (entry.materials[m.itemId] || 0) + need;
var sub = opts.expandSubRecipes === false? null: recipeForOutput(m.itemId);
if (sub && visiting.indexOf(sub.id) < 0 && sub.id!== recipe.id) {
intermediate[m.itemId] = (intermediate[m.itemId] || 0) + need;
var subCrafts = Math.ceil(need / sub.output.qty);
var produced = subCrafts * sub.output.qty;
if (produced > need) surplus[m.itemId] = (surplus[m.itemId] || 0) + (produced - need);
plan(sub, subCrafts, visiting.concat([recipe.id]));
} else {
baseMaterials[m.itemId] = (baseMaterials[m.itemId] || 0) + need;
}
});
}
plan(root, qty, []);
// 步驟依相依順序:子配方在前(以深度排序:材料被其他步驟產出的排前面)
var steps = stepOrder.map(function (id) {
var e = stepsByRecipe[id];
return {
recipeId: e.recipeId, name: e.name, icon: e.icon,
profession: e.profession, station: e.station, levelReq: e.levelReq,
crafts: e.crafts, outputItemId: e.outputItemId,
outputName: itemName(e.outputItemId), outputQty: e.outputQty,
materials: keys(e.materials).map(function (mid) {
return { itemId: mid, name: itemName(mid), qty: e.materials[mid]};
}),
xp: e.xp, known: e.known, levelMet: e.levelMet,
estimatedTimeSec: batchCraftTimeSec(e.recipeId, e.crafts, char)
};
});
steps.sort(function (a, b) {
var aIsSub = intermediate[a.outputItemId]? 0: 1;
var bIsSub = intermediate[b.outputItemId]? 0: 1;
if (aIsSub!== bIsSub) return aIsSub - bIsSub;
return a.levelReq - b.levelReq;
});
function materialList(map) {
return keys(map).map(function (id) {
var have = (char && hasCountItem())? (countItemAdapter(char, id) || 0): null;
return {
itemId: id, name: itemName(id), icon: itemIcon(id), qty: map[id],
have: have, missing: have === null? null: Math.max(0, map[id] - have),
unitPrice: itemPrice(id), totalPrice: itemPrice(id) * map[id],
sources: materialSources(id).map(function (s) { return s.type;})
};
}).sort(function (a, b) { return b.totalPrice - a.totalPrice;});
}
var baseList = materialList(baseMaterials);
return okResult({
recipeId: root.id, recipeName: root.name, qty: qty,
outputItemId: root.output.itemId,
outputQty: qty * root.output.qty,
baseMaterials: baseMaterials,
baseMaterialList: baseList,
intermediateMaterials: intermediate,
surplus: surplus,
steps: steps,
totalXp: totalXp,
stationsNeeded: keys(stationsNeeded),
estimatedCost: sumBy(baseList, function (m) { return m.totalPrice;}),
estimatedTimeSec: round2(sumBy(steps, function (s) { return s.estimatedTimeSec;})),
missing: baseList.filter(function (m) { return m.missing > 0;}),
canCraftNow: char? canCraft(char, root.id, opts).ok: null
});
}
function shoppingList(char, recipeId, qty) {
var plan = craftingPlanner(char, recipeId, qty);
if (!plan.ok) return plan;
var items = plan.baseMaterialList.map(function (m) {
var needToBuy = m.missing === null? m.qty: m.missing;
return {
itemId: m.itemId, name: m.name, icon: m.icon,
need: m.qty, have: m.have, buy: needToBuy,
unitPrice: m.unitPrice, cost: needToBuy * m.unitPrice,
sources: materialSources(m.itemId)
};
}).filter(function (m) { return m.buy > 0;});
return okResult({
recipeId: recipeId, qty: qty, items: items,
totalCost: sumBy(items, function (m) { return m.cost;}),
complete: items.length === 0,
note: '價格為示意參考價'
});
}
// 材料來源反向索引:採集 / 釣魚 / 製作 / 分解 / 商店 / 掉落提示
var DROP_HINTS = {
dragon_scale: '巨龍類 Boss 掉落', meat_dragon: '巨龍類 Boss 掉落',
wolf_fang: '狼類敵人掉落', slime_gel: '史萊姆掉落',
bat_wing: '蝙蝠掉落', bone_fragment: '骷髏掉落',
spider_silk: '蜘蛛掉落', thick_leather: '大型野獸掉落',
leather: '野獸掉落', elemental_fire: '火焰元素掉落',
elemental_water: '水元素掉落', elemental_earth: '土元素掉落',
elemental_air: '風元素掉落', gem_diamond: '稀有礦脈/寶箱',
cloth_silk: '貴族敵人/寶箱掉落', herb_ginseng: '稀有藥草點'
};
var VENDOR_HINTS = {
ore: '礦石商', herb: '藥草商', food: '食材商', cloth: '布料商',
leather: '皮革商', wood: '木材商', alchemy: '煉金材料商',
smithing: '鐵匠鋪', gem: '珠寶商', essence: '附魔師', fish: '魚販',
tool: '工具店', fishing: '漁具店', enchanting: '附魔師'
};
function materialSources(itemId) {
var sources = [];
nodesYielding(itemId).forEach(function (n) {
sources.push({
type: 'gather', nodeId: n.id, name: n.name, levelReq: n.levelReq,
toolRequired: n.toolRequired, zones: n.zones.slice(),
hint: '在' + n.zones.map(function (z) { return ZONE_NAMES[z] || z;}).join('、') +
'採集'
});
});
var fish = fishById(itemId);
if (fish) {
sources.push({
type: 'fishing', fishId: fish.id, zones: fish.zones.slice(),
hint: '在' + fish.zones.map(function (z) {
return FISHING_ZONES[z]? FISHING_ZONES[z].name: z;
}).join('、') + '釣魚'
});
}
recipesProducing(itemId).forEach(function (r) {
sources.push({
type: 'craft', recipeId: r.id, name: r.name, profession: r.profession,
levelReq: r.levelReq, station: r.station,
hint: '以' + professionName(r.profession) + '配方「' + r.name + '」製作'
});
});
if (ESSENCE_TIERS.indexOf(itemId) >= 0 || itemId === 'crystal_arcane') {
sources.push({
type: 'disenchant', hint: '分解魔法裝備取得(附魔專業)'
});
}
if (DROP_HINTS[itemId]) {
sources.push({ type: 'drop', hint: DROP_HINTS[itemId]});
}
var category = itemCategory(itemId);
if (VENDOR_HINTS[category]) {
sources.push({
type: 'vendor', vendor: VENDOR_HINTS[category],
price: itemPrice(itemId),
hint: '向' + VENDOR_HINTS[category] + '購買(約 ' + itemPrice(itemId) + ' 金,示意)'
});
}
if (!sources.length) {
sources.push({ type: 'unknown', hint: '來源不明,試試市場或掉落'});
}
return sources;
}
function materialSourceSummary(itemId) {
return {
itemId: itemId, name: itemName(itemId), icon: itemIcon(itemId),
category: itemCategory(itemId), price: itemPrice(itemId),
craftable: isCraftableItem(itemId),
usedIn: recipesUsing(itemId).map(function (r) { return r.id;}),
sources: materialSources(itemId)
};
}

  // ============================================================
  // 製作訂單(每日委託):確定性生成,可交付換金幣與經驗
  // ============================================================
  var ORDER_CUSTOMERS = [
    '酒館老闆娘', '守衛隊長', '旅行商人', '魔法學院學徒', '礦場工頭',
    '漁夫阿海', '騎士團軍需官', '藥草婆婆', '鐵匠師傅', '神秘收藏家',
    '村長', '冒險者公會', '廚師長', '精靈使者', '矮人長老'
  ];
  var ORDER_FLAVOR = [
    '急需一批{ item },價格好商量。', '為了即將到來的節慶,想訂製{ item }。',
    '隊伍要出發了,麻煩準備{ item }。', '聽說你的手藝不錯,{ item }就拜託了。',
    '倉庫缺貨,需要補充{ item }。', '這是給重要客人的,{ item }品質要好。'
  ];
  function generateCraftingOrders(char, seed, count) {
    count = clampInt(count, 1, 20) || 5;
    var rng = resolveRng(isNum(seed) || isStr(seed) ? seed
      : 'orders-' + new Date().toISOString().slice(0, 10));
    var orders = [];
    var usedRecipes = {};
    var guard = 0;
    while (orders.length < count && guard < count * 40) {
      guard += 1;
      var profession = pick(PROFESSION_IDS.filter(function (p) { return p !== 'gathering'; }), rng);
      var level = char ? professionLevelOf(char, profession) : 10;
      var pool = allRecipes().filter(function (r) {
        return r.profession === profession &&
          r.levelReq <= Math.max(3, level + 3) &&
          r.levelReq >= Math.max(1, level - 12) &&
          !usedRecipes[r.id];
      });
      if (!pool.length) continue;
      var recipe = pick(pool, rng);
      usedRecipes[recipe.id] = true;
      var qty = rngInt(rng, 1, recipe.levelReq >= 15 ? 2 : 5);
      var unitValue = itemPrice(recipe.output.itemId);
      var rewardGold = Math.round(unitValue * recipe.output.qty * qty *
        rngRange(rng, 1.25, 1.8));
      var customer = pick(ORDER_CUSTOMERS, rng);
      orders.push({
        id: 'order_' + hashString(String(seed) + ':' + recipe.id + ':' + orders.length).toString(36),
        recipeId: recipe.id, recipeName: recipe.name,
        itemId: recipe.output.itemId, itemName: itemName(recipe.output.itemId),
        icon: recipe.icon, profession: profession,
        professionName: professionName(profession),
        levelReq: recipe.levelReq, qty: qty,
        outputQty: qty * recipe.output.qty,
        rewardGold: rewardGold,
        rewardXp: Math.round(recipe.xp * qty * 0.6),
        customer: customer,
        flavor: pick(ORDER_FLAVOR, rng).replace('{ item }', itemName(recipe.output.itemId)),
        known: char ? isRecipeKnown(char, recipe.id) : null,
        materialCost: recipeMaterialCost(recipe.id) * qty
      });
    }
    return orders;
  }
  function canCompleteOrder(char, order) {
    if (!char || !isObj(order)) return fail('訂單資料錯誤');
    if (!hasCountItem()) return fail(NO_ITEMS_REASON);
    var need = isNum(order.outputQty) ? order.outputQty : order.qty;
    var have = countItemAdapter(char, order.itemId) || 0;
    if (have < need) {
      return fail(itemName(order.itemId) + ' 不足:需要 ' + need + '、只有 ' + have,
        { missing: [{ itemId: order.itemId, need: need, have: have }] });
    }
    return okResult({ need: need, have: have });
  }
  function completeOrder(char, order) {
    var check = canCompleteOrder(char, order);
    if (!check.ok) return check;
    var consumed = consumeAdapter(char, [{ itemId: order.itemId, qty: check.need }]);
    if (!consumed.ok) return fail(consumed.reason);
    addGold(char, order.rewardGold || 0);
    var gain = gainProfessionXp(char, order.profession, order.rewardXp || 0);
    recordCraftStat(char, 'ordersCompleted', 1, order.profession);
    recordCraftStat(char, 'xpEarned', order.rewardXp || 0);
    return okResult({
      orderId: order.id, rewardGold: order.rewardGold,
      rewardXp: order.rewardXp, leveled: gain.leveled,
      newLevel: gain.newLevel, gold: charGold(char),
      message: '交付訂單完成!獲得 ' + formatGold(order.rewardGold) + ' 金幣與 ' +
        order.rewardXp + ' 點' + professionName(order.profession) + '經驗。'
    });
  }
  function orderProfit(order) {
    if (!isObj(order)) return null;
    return {
      orderId: order.id, rewardGold: order.rewardGold,
      materialCost: order.materialCost,
      profit: order.rewardGold - order.materialCost,
      worthIt: order.rewardGold > order.materialCost
    };
  }

  // ============================================================
  // 角色製作總覽 / 狀態匯出入
  // ============================================================
  function craftingOverview(char) {
    if (!char) return null;
    return {
      professions: allProfessionStates(char),
      totalProfessionLevel: totalProfessionLevel(char),
      bestProfession: bestProfession(char),
      knownRecipeCount: knownRecipeIds(char).length,
      totalRecipeCount: recipeCount(),
      stats: getCraftStats(char),
      achievements: craftingAchievements(char),
      activeBuffs: activeFoodBuffs(char),
      buffTotals: foodBuffTotals(char)
    };
  }
  function exportProfessionState(char) {
    if (!char) return null;
    var professions = {};
    PROFESSION_IDS.forEach(function (p) {
      professions[p] = { xp: readProfessionXp(char, p), level: professionLevelOf(char, p) };
    });
    return {
      version: 1, professions: professions,
      knownRecipes: learnedRecipeIds(char),
      craftStats: deepClone(ensureCraftStats(char))
    };
  }
  function importProfessionState(char, data) {
    if (!char || !isObj(data)) return fail('匯入資料錯誤');
    var applied = [];
    if (isObj(data.professions)) {
      PROFESSION_IDS.forEach(function (p) {
        var entry = data.professions[p];
        if (isObj(entry) && isNum(entry.xp)) {
          if (!isObj(char.professions)) char.professions = {};
          char.professions[p] = {
            xp: clamp(entry.xp, 0, XP_TABLE[MAX_PROFESSION_LEVEL]),
            level: professionLevel(entry.xp)
          };
          applied.push(p);
        }
      });
    }
    if (Array.isArray(data.knownRecipes)) {
      char.knownRecipes = unique(data.knownRecipes.filter(function (id) {
        return isStr(id) && RECIPES[id] && RECIPES[id].learnedFrom !== 'default';
      }));
    }
    if (isObj(data.craftStats)) char.craftStats = deepClone(data.craftStats);
    ensureCraftStats(char);
    return okResult({ appliedProfessions: applied, overview: craftingOverview(char) });
  }
  function resetProfessions(char) {
    if (!char) return fail('沒有角色資料');
    char.professions = {};
    PROFESSION_IDS.forEach(function (p) { ensureProfession(char, p); });
    char.knownRecipes = [];
    char.craftStats = {};
    ensureCraftStats(char);
    return okResult({ message: '已重置所有專業進度' });
  }

  // ============================================================
  // 資料驗證:回傳錯誤陣列,正常應為 []
  // ============================================================
  function validateCraftData() {
    var errors = [];
    function err(msg) { errors.push(msg); }
    // 專業
    PROFESSION_IDS.forEach(function (p) {
      var prof = PROFESSIONS[p];
      if (!prof) { err('缺少專業定義:' + p); return; }
      if (!isStr(prof.name) || !isStr(prof.icon) || !isStr(prof.desc)) {
        err('專業欄位不完整:' + p);
      }
      arr(prof.stations).forEach(function (s) {
        if (!STATIONS[s]) err('專業 ' + p + ' 引用未知製作站:' + s);
      });
    });
    // 經驗曲線單調遞增
    for (var lv = 2; lv <= MAX_PROFESSION_LEVEL; lv++) {
      if (!(XP_TABLE[lv] > XP_TABLE[lv - 1])) err('經驗曲線非遞增:等級 ' + lv);
      if (professionLevel(XP_TABLE[lv]) !== lv) err('經驗曲線反查錯誤:等級 ' + lv);
    }
    // 配方
    var recipes = allRecipes();
    if (recipes.length < 72) err('配方數量不足 72:目前 ' + recipes.length);
    var perProfession = groupBy(recipes, function (r) { return r.profession; });
    PROFESSION_IDS.forEach(function (p) {
      if (!perProfession[p] || !perProfession[p].length) err('專業沒有配方:' + p);
    });
    var seenIds = {};
    recipes.forEach(function (r) {
      if (seenIds[r.id]) err('配方 id 重複:' + r.id);
      seenIds[r.id] = true;
      if (!/^[a-z][a-z0-9_]*$/.test(r.id)) err('配方 id 非 snake_case:' + r.id);
      if (!isProfession(r.profession)) err('配方專業未知:' + r.id);
      if (!STATIONS[r.station]) err('配方製作站未知:' + r.id + ' -> ' + r.station);
      if (['default', 'trainer', 'drop', 'quest'].indexOf(r.learnedFrom) < 0) {
        err('配方學習來源未知:' + r.id);
      }
      if (!(r.levelReq >= 1 && r.levelReq <= MAX_PROFESSION_LEVEL)) {
        err('配方等級需求超出範圍:' + r.id);
      }
      if (!(r.xp > 0)) err('配方經驗應為正:' + r.id);
      if (!(r.price >= 0)) err('配方價格為負:' + r.id);
      if (r.learnedFrom === 'trainer' && !(r.price > 0)) {
        err('訓練師配方應有學習價格:' + r.id);
      }
      if (!r.materials.length) err('配方沒有材料:' + r.id);
      var materialIds = {};
      r.materials.forEach(function (m) {
        if (!/^[a-z][a-z0-9_]*$/.test(m.itemId)) err('材料 id 非 snake_case:' + r.id + '/' + m.itemId);
        if (!(m.qty >= 1 && m.qty <= 99)) err('材料數量不合理:' + r.id + '/' + m.itemId);
        if (materialIds[m.itemId]) err('配方材料重複:' + r.id + '/' + m.itemId);
        materialIds[m.itemId] = true;
        if (m.itemId === r.output.itemId) err('配方產出與材料相同(自我循環):' + r.id);
      });
      if (!/^[a-z][a-z0-9_]*$/.test(r.output.itemId)) err('產出 id 非 snake_case:' + r.id);
      if (!(r.output.qty >= 1 && r.output.qty <= 99)) err('產出數量不合理:' + r.id);
      if (!isStr(r.name) || !isStr(r.desc)) err('配方名稱/說明缺失:' + r.id);
      var isAlcohol = r.tags.indexOf('alcohol') >= 0 || /酒/.test(r.name);
      if (isAlcohol && r.desc.indexOf('未滿十八歲禁止飲酒') < 0) {
        err('酒精配方缺少年齡警語:' + r.id);
      }
    });
    // 配方相依循環偵測(DFS)
    var visiting = {}, visited = {};
    function dfs(recipeId, path) {
      if (visited[recipeId]) return;
      if (visiting[recipeId]) {
        err('配方相依循環:' + path.concat([recipeId]).join(' -> '));
        return;
      }
      visiting[recipeId] = true;
      var recipe = RECIPES[recipeId];
      if (recipe) {
        recipe.materials.forEach(function (m) {
          var sub = recipeForOutput(m.itemId);
          if (sub) dfs(sub.id, path.concat([recipeId]));
        });
      }
      visiting[recipeId] = false;
      visited[recipeId] = true;
    }
    recipes.forEach(function (r) { dfs(r.id, []); });
    // 附魔
    var enchantments = allEnchantments();
    if (enchantments.length < 18) err('附魔數量不足 18:目前 ' + enchantments.length);
    var validSlots = ['weapon', 'staff', 'wand', 'shield', 'helm', 'chest',
      'armor', 'boots', 'gloves', 'ring', 'amulet'];
    enchantments.forEach(function (e) {
      if (!e.slotTypes.length) err('附魔沒有適用部位:' + e.id);
      e.slotTypes.forEach(function (s) {
        if (validSlots.indexOf(s) < 0) err('附魔部位未知:' + e.id + ' -> ' + s);
      });
      if (!keys(e.stats).length) err('附魔沒有屬性:' + e.id);
      if (!e.materials.length) err('附魔沒有材料:' + e.id);
      e.materials.forEach(function (m) {
        if (!(m.qty >= 1)) err('附魔材料數量不合理:' + e.id);
      });
      if (!(e.levelReq >= 1 && e.levelReq <= MAX_PROFESSION_LEVEL)) {
        err('附魔等級需求超出範圍:' + e.id);
      }
    });
    // 採集節點
    var nodes = allGatherNodes();
    if (nodes.length < 16) err('採集節點不足 16:目前 ' + nodes.length);
    nodes.forEach(function (n) {
      if (n.profession !== 'gathering') err('節點專業應為 gathering:' + n.id);
      if (!n.yields.length) err('節點沒有產出:' + n.id);
      var totalWeight = sumBy(n.yields, function (y) { return y.weight; });
      if (!(totalWeight > 0)) err('節點權重總和應為正:' + n.id);
      n.yields.forEach(function (y) {
        if (!(y.weight > 0)) err('節點產出權重應為正:' + n.id + '/' + y.itemId);
        if (!(y.qty >= 1)) err('節點產出數量不合理:' + n.id + '/' + y.itemId);
      });
      if (!(n.respawnSec > 0)) err('節點重生時間應為正:' + n.id);
      if (n.toolRequired && !TOOL_INFO[n.toolRequired]) {
        err('節點工具未知:' + n.id + ' -> ' + n.toolRequired);
      }
      n.zones.forEach(function (z) {
        if (!ZONE_STATIONS[z]) err('節點區域未知:' + n.id + ' -> ' + z);
      });
    });
    // 魚種
    if (FISH.length < 14) err('魚種不足 14:目前 ' + FISH.length);
    FISH.forEach(function (fish) {
      if (!fish.zones.length) err('魚種沒有水域:' + fish.id);
      fish.zones.forEach(function (z) {
        if (!FISHING_ZONES[z]) err('魚種水域未知:' + fish.id + ' -> ' + z);
      });
      if (!(fish.weight > 0)) err('魚種權重應為正:' + fish.id);
      if (!(fish.sizeCm[0] > 0 && fish.sizeCm[1] > fish.sizeCm[0])) {
        err('魚種尺寸範圍不合理:' + fish.id);
      }
      if (!hasOwn(RARITY_RANK, fish.rarity)) err('魚種稀有度未知:' + fish.id);
    });
    keys(FISHING_ZONES).forEach(function (z) {
      if (!fishInZone(z).length) err('釣魚水域沒有魚:' + z);
    });
    // 食物增益:應對應烹飪/煉金產出,酒精需警語
    keys(FOOD_BUFFS).forEach(function (itemId) {
      var buff = FOOD_BUFFS[itemId];
      if (!recipesProducing(itemId).length) err('食物增益沒有對應配方:' + itemId);
      if (!(buff.durationSec > 0)) err('食物增益持續時間應為正:' + itemId);
      if (buff.stackGroup === 'alcohol' && buff.desc.indexOf('未滿十八歲禁止飲酒') < 0) {
        err('酒精增益缺少年齡警語:' + itemId);
      }
    });
    keys(ELIXIR_BUFFS).forEach(function (itemId) {
      if (!recipesProducing(itemId).length) err('靈藥增益沒有對應配方:' + itemId);
    });
    // 區域製作站
    keys(ZONE_STATIONS).forEach(function (z) {
      ZONE_STATIONS[z].forEach(function (s) {
        if (!STATIONS[s]) err('區域引用未知製作站:' + z + ' -> ' + s);
      });
    });
    // 品質機率總和約為 1
    var sampleChar = { professions: { smithing: { xp: professionXpForLevel(20) } }, stats: { luck: 10 } };
    var chances = qualityChances(sampleChar, 'forge_sword_iron');
    var chanceSum = chances.normal + chances.fine + chances.masterwork + chances.legendary_craft;
    if (Math.abs(chanceSum - 1) > 0.01) err('品質機率總和不為 1:' + chanceSum);
    return errors;
  }
  function craftDataStats() {
    var perProfession = {};
    PROFESSION_IDS.forEach(function (p) {
      perProfession[p] = recipesForProfession(p).length;
    });
    return {
      professions: PROFESSION_IDS.length,
      recipes: recipeCount(), recipesPerProfession: perProfession,
      enchantments: keys(ENCHANTMENTS).length,
      gatherNodes: keys(GATHER_NODES).length,
      fish: FISH.length, foodBuffs: keys(FOOD_BUFFS).length,
      elixirBuffs: keys(ELIXIR_BUFFS).length,
      stations: STATION_IDS.length, zones: keys(ZONE_STATIONS).length,
      validationErrors: validateCraftData()
    };
  }

  // ============================================================
  // 對外 API
  // ============================================================
  RPG.PROFESSIONS = deepClone(PROFESSIONS);
  RPG.PROFESSION_IDS = PROFESSION_IDS.slice();
  RPG.MAX_PROFESSION_LEVEL = MAX_PROFESSION_LEVEL;
  RPG.STATIONS = deepClone(STATIONS);
  RPG.STATION_IDS = STATION_IDS.slice();
  RPG.ZONE_STATIONS = deepClone(ZONE_STATIONS);
  RPG.ZONE_NAMES = deepClone(ZONE_NAMES);
  RPG.RECIPES = RECIPES;
  RPG.ENCHANTMENTS = ENCHANTMENTS;
  RPG.GATHER_NODES = GATHER_NODES;
  RPG.FISH = FISH;
  RPG.FISHING_ZONES = deepClone(FISHING_ZONES);
  RPG.FOOD_BUFFS = FOOD_BUFFS;
  RPG.ELIXIR_BUFFS = ELIXIR_BUFFS;
  RPG.QUALITY_INFO = deepClone(QUALITY_INFO);
  RPG.QUALITY_ORDER = QUALITY_ORDER.slice();
  RPG.DIFFICULTY_INFO = deepClone(DIFFICULTY_INFO);
  RPG.PROFESSION_PERKS = deepClone(PROFESSION_PERKS);
  RPG.PROFESSION_TITLES = deepClone(PROFESSION_TITLES);
  RPG.TOOL_INFO = deepClone(TOOL_INFO);
  RPG.ITEM_INFO = ITEM_INFO;

  RPG.professionInfo = professionInfo;
  RPG.professionName = professionName;
  RPG.isProfession = isProfession;
  RPG.professionLevel = professionLevel;
  RPG.professionXpForLevel = professionXpForLevel;
  RPG.xpToNextLevel = xpToNextLevel;
  RPG.professionProgress = professionProgress;
  RPG.professionTitle = professionTitle;
  RPG.nextTitleAt = nextTitleAt;
  RPG.professionLevelOf = professionLevelOf;
  RPG.readProfessionXp = readProfessionXp;
  RPG.professionState = professionState;
  RPG.allProfessionStates = allProfessionStates;
  RPG.totalProfessionLevel = totalProfessionLevel;
  RPG.bestProfession = bestProfession;
  RPG.professionBonuses = professionBonuses;
  RPG.perksFor = perksFor;
  RPG.nextPerk = nextPerk;
  RPG.gainProfessionXp = gainProfessionXp;
  RPG.setProfessionLevel = setProfessionLevel;

  RPG.recipeById = function (id) {
    var r = recipeById(id);
    return r ? deepClone(r) : null;
  };
  RPG.allRecipes = function () {
    return allRecipes().map(function (r) { return deepClone(r); });
  };
  RPG.recipeCount = recipeCount;
  RPG.recipesForProfession = recipesForProfession;
  RPG.recipesByStation = recipesByStation;
  RPG.recipesByLearnedFrom = recipesByLearnedFrom;
  RPG.recipesProducing = recipesProducing;
  RPG.recipesUsing = recipesUsing;
  RPG.searchRecipes = searchRecipes;
  RPG.recipeSummary = recipeSummary;
  RPG.recipeMaterialCost = recipeMaterialCost;
  RPG.recipeProfit = recipeProfit;
  RPG.mostProfitableRecipes = mostProfitableRecipes;
  RPG.craftTimeSec = craftTimeSec;
  RPG.batchCraftTimeSec = batchCraftTimeSec;
  RPG.recipeDifficulty = recipeDifficulty;
  RPG.difficultyInfo = difficultyInfo;
  RPG.expectedCraftXp = expectedCraftXp;
  RPG.craftsToLevel = craftsToLevel;

  RPG.knownRecipes = knownRecipes;
  RPG.knownRecipeIds = knownRecipeIds;
  RPG.unknownRecipes = unknownRecipes;
  RPG.isRecipeKnown = isRecipeKnown;
  RPG.canLearnRecipe = canLearnRecipe;
  RPG.learnRecipe = learnRecipe;
  RPG.forgetRecipe = forgetRecipe;
  RPG.trainerCatalog = trainerCatalog;
  RPG.learnFromTrainer = learnFromTrainer;
  RPG.nextUnlocks = nextUnlocks;
  RPG.recommendRecipes = recommendRecipes;

  RPG.canCraft = canCraft;
  RPG.craft = craft;
  RPG.maxCraftable = maxCraftable;
  RPG.simulateCrafts = simulateCrafts;
  RPG.qualityInfo = qualityInfo;
  RPG.qualityChances = qualityChances;
  RPG.rollQuality = function (char, recipe, rng) {
    return rollQuality(char, recipe, resolveRng(rng));
  };
  RPG.criticalCraftChance = criticalCraftChance;
  RPG.bonusStatsFor = bonusStatsFor;
  RPG.getCraftStats = getCraftStats;
  RPG.craftingAchievements = craftingAchievements;

  RPG.allEnchantments = allEnchantments;
  RPG.enchantmentById = function (id) {
    var e = enchantmentById(id);
    return e ? deepClone(e) : null;
  };
  RPG.enchantmentsForSlot = enchantmentsForSlot;
  RPG.enchantmentsForItem = enchantmentsForItem;
  RPG.itemSlotType = itemSlotType;
  RPG.canEnchant = canEnchant;
  RPG.enchantItem = enchantItem;
  RPG.removeEnchant = removeEnchant;
  RPG.disenchant = disenchant;
  RPG.disenchantYield = function (instance) { return disenchantYield(instance, null); };
  RPG.convertEssence = convertEssence;

  RPG.allGatherNodes = allGatherNodes;
  RPG.gatherNodeById = function (id) {
    var n = gatherNodeById(id);
    return n ? deepClone(n) : null;
  };
  RPG.nodesInZone = nodesInZone;
  RPG.nodesYielding = nodesYielding;
  RPG.nodeYieldForecast = nodeYieldForecast;
  RPG.bestNodeForItem = bestNodeForItem;
  RPG.canGather = canGather;
  RPG.gather = gather;
  RPG.gatherCooldownRemaining = gatherCooldownRemaining;
  RPG.fishById = function (id) {
    var f = fishById(id);
    return f ? deepClone(f) : null;
  };
  RPG.fishInZone = fishInZone;
  RPG.fishingForecast = fishingForecast;
  RPG.fishing = fishing;
  RPG.fishingContest = fishingContest;

  RPG.foodBuffFor = foodBuffFor;
  RPG.allFoodBuffs = allFoodBuffs;
  RPG.applyFoodBuff = applyFoodBuff;
  RPG.activeFoodBuffs = activeFoodBuffs;
  RPG.foodBuffTotals = foodBuffTotals;
  RPG.clearFoodBuffs = clearFoodBuffs;
  RPG.bestFoodBuffForStat = bestFoodBuffForStat;

  RPG.craftingPlanner = craftingPlanner;
  RPG.shoppingList = shoppingList;
  RPG.materialSources = materialSources;
  RPG.materialSourceSummary = materialSourceSummary;
  RPG.itemName = itemName;
  RPG.itemIcon = itemIcon;
  RPG.itemPrice = itemPrice;
  RPG.itemCategory = itemCategory;
  RPG.isCraftableItem = isCraftableItem;
  RPG.isBaseMaterial = isBaseMaterial;

  RPG.generateCraftingOrders = generateCraftingOrders;
  RPG.canCompleteOrder = canCompleteOrder;
  RPG.completeOrder = completeOrder;
  RPG.orderProfit = orderProfit;
  RPG.craftingOverview = craftingOverview;
  RPG.exportProfessionState = exportProfessionState;
  RPG.importProfessionState = importProfessionState;
  RPG.resetProfessions = resetProfessions;
  RPG.stationsInZone = stationsInZone;
  RPG.stationIdsInZone = stationIdsInZone;
  RPG.zoneHasStation = zoneHasStation;
  RPG.zonesWithStation = zonesWithStation;
  RPG.stationInfo = stationInfo;
  RPG.validateCraftData = validateCraftData;
  RPG.craftDataStats = craftDataStats;
  RPG.inventoryReady = inventoryReady;
})();
