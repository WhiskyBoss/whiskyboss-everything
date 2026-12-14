var KOS = globalThis.KOS || (globalThis.KOS = {});

/*
 * WhiskyBoss Everything — Voxelcraft 玩家與生存系統 (voxel-player)
 *
 * 本檔負責：玩家建立/序列化、傷害與死亡、飢餓與進食、空氣/火焰/凍結、
 * 經驗值與經驗球、狀態效果與藥水、日夜與天氣、遊戲模式與遊戲規則、
 * 統計與成就、聊天指令解析、釣魚、村民交易輔助、地圖物品。
 *
 * 載入順序：voxel-blocks, voxel-gen, voxel-world, voxel-physics,
 * voxel-craft, voxel-redstone, voxel-mobs, voxel-player, voxel-render,
 * voxel-ui。前置模組缺席時本檔以內建後備表獨立運作（無 DOM 相依）。
 * 數值多依 Minecraft Java 版公開機制近似，屬示意模型。
 */
(function () {
  'use strict';

  var V = KOS.voxel || (KOS.voxel = {});

  /* ============================================================ 工具 */

  function clamp(v, lo, hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function numOr(v, fallback) {
    return isNum(v) ? v : fallback;
  }

  function intOr(v, fallback) {
    return isNum(v) ? Math.floor(v) : fallback;
  }

  function strOr(v, fallback) {
    return typeof v === 'string' && v.length ? v : fallback;
  }

  function deepClone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      var arr = [];
      for (var i = 0; i < value.length; i++) arr.push(deepClone(value[i]));
      return arr;
    }
    var out = {};
    for (var key in value) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        var v = value[key];
        if (typeof v !== 'function') out[key] = deepClone(v);
      }
    }
    return out;
  }

  /* mulberry32：可種子化的確定性亂數，方便測試重播 */
  function createRng(seed) {
    var state = (isNum(seed) ? Math.floor(seed) : 0x9e3779b9) >>> 0;
    if (state === 0) state = 0x9e3779b9;
    var rng = function () {
      state = (state + 0x6d2b79f5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    rng.state = function () { return state; };
    rng.range = function (lo, hi) { return lo + rng() * (hi - lo); };
    rng.int = function (lo, hi) { return lo + Math.floor(rng() * (hi - lo + 1)); };
    rng.pick = function (list) { return list[Math.floor(rng() * list.length)]; };
    rng.chance = function (p) { return rng() < p; };
    return rng;
  }
  V.createRng = createRng;

  function resolveRng(rng, world) {
    if (typeof rng === 'function') return rng;
    if (world && typeof world.rng === 'function') return world.rng;
    if (world && isNum(world.seed)) {
      if (!world._playerRng) world._playerRng = createRng(world.seed ^ 0x51ab);
      return world._playerRng;
    }
    return Math.random;
  }

  /*
   * 事件出口：同時通知 player.onEvent / world.onEvent / KOS.bus，
   * 並把 toast 類事件堆到 player.toasts 供 UI 顯示。佇列有上限避免膨脹。
   */
  function emit(player, world, type, data) {
    var event = { type: type, data: data || {}, at: Date.now() };
    try {
      if (player && typeof player.onEvent === 'function') player.onEvent(event);
    } catch (e) { /* UI 回呼錯誤不應中斷模擬 */ }
    try {
      if (world && typeof world.onEvent === 'function') world.onEvent(event);
    } catch (e) { /* 同上 */ }
    try {
      if (KOS.bus && typeof KOS.bus.emit === 'function') {
        KOS.bus.emit('voxel:' + type, event);
      }
    } catch (e) { /* 同上 */ }
    if (player) {
      if (!Array.isArray(player._events)) player._events = [];
      player._events.push(event);
      if (player._events.length > 64) {
        player._events.splice(0, player._events.length - 64);
      }
      if (data && data.toast) {
        if (!Array.isArray(player.toasts)) player.toasts = [];
        player.toasts.push({
          title: data.toastTitle || '',
          body: data.toast,
          icon: data.icon || null,
          at: event.at
        });
        if (player.toasts.length > 16) {
          player.toasts.splice(0, player.toasts.length - 16);
        }
      }
    }
    return event;
  }
  V.emitPlayerEvent = emit;

  function drainToasts(player) {
    if (!player || !Array.isArray(player.toasts)) return [];
    var out = player.toasts.slice();
    player.toasts.length = 0;
    return out;
  }
  V.drainToasts = drainToasts;

  /* ===================================================== 方塊常數 */

  /* 與共享契約一致的方塊 id；前置模組若提供 V.BLOCK_IDS 則以其為準 */
  var FALLBACK_BLOCK_IDS = {
    air: 0, water: 12, lava: 13, cactus: 38, farmland: 46,
    bed: 59, magma: 85, campfire: 97
  };

  function blockId(name) {
    if (V.BLOCK_IDS && isNum(V.BLOCK_IDS[name])) return V.BLOCK_IDS[name];
    if (V.BLOCKS && !Array.isArray(V.BLOCKS) && V.BLOCKS[name] &&
        isNum(V.BLOCKS[name].id)) return V.BLOCKS[name].id;
    return FALLBACK_BLOCK_IDS[name];
  }
  V.blockIdByName = blockId;

  function blockDef(id) {
    if (Array.isArray(V.BLOCKS)) return V.BLOCKS[id] || null;
    if (V.BLOCKS && typeof V.BLOCKS === 'object') {
      if (V.BLOCKS[id]) return V.BLOCKS[id];
      for (var key in V.BLOCKS) {
        if (V.BLOCKS[key] && V.BLOCKS[key].id === id) return V.BLOCKS[key];
      }
    }
    return null;
  }
  V.blockDefById = blockDef;

  function worldGetBlock(world, x, y, z) {
    if (!world || typeof world.getBlock !== 'function') return 0;
    try {
      var id = world.getBlock(Math.floor(x), Math.floor(y), Math.floor(z));
      return isNum(id) ? id : 0;
    } catch (e) {
      return 0;
    }
  }

  function worldSetBlock(world, x, y, z, id) {
    if (!world || typeof world.setBlock !== 'function') return false;
    try {
      world.setBlock(Math.floor(x), Math.floor(y), Math.floor(z), id);
      return true;
    } catch (e) {
      return false;
    }
  }

  /* 以英文 key / 中文名 / id 解析方塊（指令與地圖共用） */
  function resolveBlock(query) {
    if (isNum(query)) return { id: query, name: String(query) };
    if (typeof query !== 'string' || !query) return null;
    var q = query.toLowerCase().replace(/^minecraft:/, '');
    if (/^-?\d+$/.test(q)) return { id: parseInt(q, 10), name: q };
    if (V.BLOCK_IDS && isNum(V.BLOCK_IDS[q])) {
      return { id: V.BLOCK_IDS[q], name: q };
    }
    if (isNum(FALLBACK_BLOCK_IDS[q])) {
      return { id: FALLBACK_BLOCK_IDS[q], name: q };
    }
    var pools = [];
    if (Array.isArray(V.BLOCKS)) pools.push(V.BLOCKS);
    else if (V.BLOCKS) pools.push(Object.keys(V.BLOCKS).map(function (k) {
      var d = V.BLOCKS[k];
      if (d && !d.key) d = Object.assign({ key: k }, d);
      return d;
    }));
    for (var p = 0; p < pools.length; p++) {
      for (var i = 0; i < pools[p].length; i++) {
        var def = pools[p][i];
        if (!def) continue;
        var id = isNum(def.id) ? def.id : i;
        var names = [def.key, def.name, def.zh, def.idName];
        for (var n = 0; n < names.length; n++) {
          if (typeof names[n] === 'string' &&
              names[n].toLowerCase() === q) {
            return { id: id, name: def.key || def.name || q, def: def };
          }
        }
      }
    }
    return null;
  }
  V.resolveBlock = resolveBlock;

  /* ===================================================== 物品解析 */

  /*
   * 物品 id 在各模組間可能是字串 key（'diamond'）或數字。
   * itemDef 同時查 V.ITEMS（物件或陣列）與本檔食物後備表，
   * 回傳正規化定義 {id, key, zh, name, ...} 或 null。
   */
  function itemDef(itemId) {
    if (itemId === null || itemId === undefined) return null;
    var pools = [];
    if (V.ITEMS) pools.push(V.ITEMS);
    if (V.FOODS) pools.push(V.FOODS);
    for (var p = 0; p < pools.length; p++) {
      var pool = pools[p];
      if (Array.isArray(pool)) {
        if (isNum(itemId) && pool[itemId]) {
          return normalizeItemDef(pool[itemId], itemId);
        }
        for (var i = 0; i < pool.length; i++) {
          var d = pool[i];
          if (d && (d.key === itemId || d.id === itemId ||
              d.name === itemId || d.zh === itemId)) {
            return normalizeItemDef(d, isNum(d.id) ? d.id : i);
          }
        }
      } else if (typeof pool === 'object') {
        if (pool[itemId]) return normalizeItemDef(pool[itemId], itemId);
        for (var key in pool) {
          var def = pool[key];
          if (def && (def.id === itemId || def.key === itemId ||
              def.name === itemId || def.zh === itemId)) {
            return normalizeItemDef(def, key);
          }
        }
      }
    }
    if (typeof itemId === 'string' && FALLBACK_FOODS[itemId]) {
      return normalizeItemDef(FALLBACK_FOODS[itemId], itemId);
    }
    if (typeof itemId === 'string') {
      for (var fk in FALLBACK_FOODS) {
        if (FALLBACK_FOODS[fk].zh === itemId) {
          return normalizeItemDef(FALLBACK_FOODS[fk], fk);
        }
      }
    }
    return null;
  }

  function normalizeItemDef(def, id) {
    if (!def || typeof def !== 'object') return null;
    var out = {};
    for (var key in def) out[key] = def[key];
    if (out.id === undefined) out.id = id;
    if (!out.key && typeof id === 'string') out.key = id;
    if (!out.zh) out.zh = out.name || String(id);
    return out;
  }
  V.itemDefById = itemDef;

  function itemDisplayName(itemId) {
    var def = itemDef(itemId);
    if (def) return def.zh || def.name || String(itemId);
    return String(itemId);
  }
  V.itemDisplayName = itemDisplayName;

  /* 由名稱片段判斷特殊物品（盾/圖騰/盔甲），相容未知 id 命名 */
  function itemKeyText(slotOrId) {
    if (!slotOrId) return '';
    var id = typeof slotOrId === 'object' ? slotOrId.id : slotOrId;
    var def = itemDef(id);
    var parts = [String(id)];
    if (def) parts.push(def.key || '', def.name || '', def.zh || '');
    if (typeof slotOrId === 'object' && slotOrId.name) {
      parts.push(slotOrId.name);
    }
    return parts.join(' ').toLowerCase();
  }

  function isShieldItem(slotOrId) {
    var t = itemKeyText(slotOrId);
    return t.indexOf('shield') >= 0 || t.indexOf('盾') >= 0;
  }
  V.isShieldItem = isShieldItem;

  function isTotemItem(slotOrId) {
    var t = itemKeyText(slotOrId);
    return t.indexOf('totem') >= 0 || t.indexOf('不死圖騰') >= 0;
  }
  V.isTotemItem = isTotemItem;

  /* ===================================================== 食物後備表 */

  /*
   * voxel-blocks 若提供 V.FOODS 則優先使用；此表為獨立運作後備，
   * hunger 為回復飢餓值（半格=1），saturation 為飽和度回復量。
   * effects: [{id, seconds, amplifier, chance}]
   */
  var FALLBACK_FOODS = {
    apple: { zh: '蘋果', hunger: 4, saturation: 2.4 },
    golden_apple: { zh: '金蘋果', hunger: 4, saturation: 9.6, alwaysEdible: true,
      effects: [{ id: 'regeneration', seconds: 5, amplifier: 1 },
                { id: 'absorption', seconds: 120, amplifier: 0 }] },
    enchanted_golden_apple: { zh: '附魔金蘋果', hunger: 4, saturation: 9.6,
      alwaysEdible: true,
      effects: [{ id: 'regeneration', seconds: 20, amplifier: 1 },
                { id: 'absorption', seconds: 120, amplifier: 3 },
                { id: 'fire_resistance', seconds: 300, amplifier: 0 },
                { id: 'resistance', seconds: 300, amplifier: 0 }] },
    bread: { zh: '麵包', hunger: 5, saturation: 6 },
    cooked_beef: { zh: '牛排', hunger: 8, saturation: 12.8 },
    cooked_porkchop: { zh: '熟豬排', hunger: 8, saturation: 12.8 },
    cooked_chicken: { zh: '烤雞', hunger: 6, saturation: 7.2 },
    cooked_mutton: { zh: '熟羊肉', hunger: 6, saturation: 9.6 },
    cooked_rabbit: { zh: '烤兔肉', hunger: 5, saturation: 6 },
    cooked_cod: { zh: '烤鱈魚', hunger: 5, saturation: 6 },
    cooked_salmon: { zh: '烤鮭魚', hunger: 6, saturation: 9.6 },
    baked_potato: { zh: '烤馬鈴薯', hunger: 5, saturation: 6 },
    carrot: { zh: '胡蘿蔔', hunger: 3, saturation: 3.6 },
    golden_carrot: { zh: '金胡蘿蔔', hunger: 6, saturation: 14.4 },
    potato: { zh: '馬鈴薯', hunger: 1, saturation: 0.6 },
    poisonous_potato: { zh: '毒馬鈴薯', hunger: 2, saturation: 1.2,
      effects: [{ id: 'poison', seconds: 4, amplifier: 0, chance: 0.6 }] },
    beetroot: { zh: '甜菜根', hunger: 1, saturation: 1.2 },
    beetroot_soup: { zh: '甜菜湯', hunger: 6, saturation: 7.2, container: 'bowl' },
    mushroom_stew: { zh: '蘑菇湯', hunger: 6, saturation: 7.2, container: 'bowl' },
    rabbit_stew: { zh: '兔肉湯', hunger: 10, saturation: 12, container: 'bowl' },
    suspicious_stew: { zh: '可疑的燉菜', hunger: 6, saturation: 7.2,
      container: 'bowl', randomEffect: true },
    melon_slice: { zh: '西瓜片', hunger: 2, saturation: 1.2 },
    sweet_berries: { zh: '甜漿果', hunger: 2, saturation: 0.4 },
    glow_berries: { zh: '發光漿果', hunger: 2, saturation: 0.4 },
    cookie: { zh: '餅乾', hunger: 2, saturation: 0.4 },
    pumpkin_pie: { zh: '南瓜派', hunger: 8, saturation: 4.8 },
    dried_kelp: { zh: '海帶乾', hunger: 1, saturation: 0.6, fastEat: true },
    honey_bottle: { zh: '蜂蜜瓶', hunger: 6, saturation: 1.2,
      container: 'glass_bottle', clearsPoison: true },
    milk_bucket: { zh: '牛奶桶', hunger: 0, saturation: 0,
      container: 'bucket', clearsEffects: true, alwaysEdible: true },
    chorus_fruit: { zh: '歌萊果', hunger: 4, saturation: 2.4,
      alwaysEdible: true, teleport: true },
    beef: { zh: '生牛肉', hunger: 3, saturation: 1.8 },
    porkchop: { zh: '生豬排', hunger: 3, saturation: 1.8 },
    chicken: { zh: '生雞肉', hunger: 2, saturation: 1.2,
      effects: [{ id: 'hunger', seconds: 30, amplifier: 0, chance: 0.3 }] },
    mutton: { zh: '生羊肉', hunger: 2, saturation: 1.2 },
    rabbit: { zh: '生兔肉', hunger: 3, saturation: 1.8 },
    cod: { zh: '鱈魚', hunger: 2, saturation: 0.4 },
    salmon: { zh: '鮭魚', hunger: 2, saturation: 0.4 },
    tropical_fish: { zh: '熱帶魚', hunger: 1, saturation: 0.2 },
    pufferfish: { zh: '河豚', hunger: 1, saturation: 0.2,
      effects: [{ id: 'poison', seconds: 60, amplifier: 1 },
                { id: 'hunger', seconds: 15, amplifier: 2 },
                { id: 'nausea', seconds: 15, amplifier: 0 }] },
    rotten_flesh: { zh: '腐肉', hunger: 4, saturation: 0.8,
      effects: [{ id: 'hunger', seconds: 30, amplifier: 0, chance: 0.8 }] },
    spider_eye: { zh: '蜘蛛眼', hunger: 2, saturation: 3.2,
      effects: [{ id: 'poison', seconds: 4, amplifier: 0 }] }
  };
  V.FALLBACK_FOODS = FALLBACK_FOODS;

  function foodDef(itemId) {
    var def = null;
    if (V.FOODS) {
      if (Array.isArray(V.FOODS)) {
        for (var i = 0; i < V.FOODS.length; i++) {
          var d = V.FOODS[i];
          if (d && (d.id === itemId || d.key === itemId || d.zh === itemId)) {
            def = d; break;
          }
        }
      } else if (V.FOODS[itemId]) {
        def = V.FOODS[itemId];
      }
    }
    if (!def) def = itemDef(itemId);
    if (!def && typeof itemId === 'string' && FALLBACK_FOODS[itemId]) {
      def = FALLBACK_FOODS[itemId];
    }
    if (!def) return null;
    /* 正規化欄位別名：hunger/food/restore、saturation/sat */
    var hunger = numOr(def.hunger, numOr(def.food, numOr(def.restore, NaN)));
    if (!isNum(hunger)) {
      /* V.ITEMS 裡的非食物不應被當食物；後備表命中才算 */
      if (typeof itemId === 'string' && FALLBACK_FOODS[itemId]) {
        def = FALLBACK_FOODS[itemId];
        hunger = def.hunger;
      } else {
        return null;
      }
    }
    var out = {};
    for (var key in def) out[key] = def[key];
    out.hunger = hunger;
    out.saturation = numOr(def.saturation, numOr(def.sat, hunger * 0.6));
    if (!out.zh) out.zh = itemDisplayName(itemId);
    return out;
  }
  V.foodDefById = foodDef;

  /* ===================================================== 背包介面 */

  /*
   * 相容多種背包形狀：
   *  {slots:[slot|null x36], selected, armor:[4], offhand}
   *  {items:[...], selected} / 純陣列
   * slot 形狀 {id, count, ...}（count 亦相容 n/amount/qty）。
   */
  function createFallbackInventory() {
    var slots = [];
    for (var i = 0; i < 36; i++) slots.push(null);
    return {
      slots: slots,
      selected: 0,
      armor: [null, null, null, null],
      offhand: null
    };
  }

  function ensureInventory(player) {
    if (!player.inventory || typeof player.inventory !== 'object') {
      if (typeof V.createInventory === 'function') {
        try { player.inventory = V.createInventory(); } catch (e) { /* 後備 */ }
      }
      if (!player.inventory) player.inventory = createFallbackInventory();
    }
    return player.inventory;
  }

  function invSlots(player) {
    var inv = ensureInventory(player);
    if (Array.isArray(inv)) return inv;
    if (Array.isArray(inv.slots)) return inv.slots;
    if (Array.isArray(inv.items)) return inv.items;
    inv.slots = [];
    for (var i = 0; i < 36; i++) inv.slots.push(null);
    return inv.slots;
  }

  function slotCount(slot) {
    if (!slot) return 0;
    return intOr(slot.count, intOr(slot.n, intOr(slot.amount,
      intOr(slot.qty, 1))));
  }

  function setSlotCount(slot, count) {
    if (!slot) return;
    slot.count = count;
    if ('n' in slot) slot.n = count;
    if ('amount' in slot) slot.amount = count;
    if ('qty' in slot) slot.qty = count;
  }

  function maxStackOf(itemId) {
    var def = itemDef(itemId);
    if (def && isNum(def.maxStack)) return def.maxStack;
    if (def && isNum(def.stack)) return def.stack;
    var t = itemKeyText(itemId);
    if (/sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots|bow|shield|totem|bucket|bed|劍|鎬|斧|鏟|鋤|頭盔|胸甲|護腿|靴|弓|盾|圖騰|桶|床/.test(t)) {
      return 1;
    }
    if (/egg|ender_pearl|snowball|蛋|珍珠|雪球/.test(t)) return 16;
    return 64;
  }
  V.maxStackOf = maxStackOf;

  function heldSlot(player) {
    var slots = invSlots(player);
    var inv = player.inventory;
    var idx = 0;
    if (inv && !Array.isArray(inv) && isNum(inv.selected)) idx = inv.selected;
    else if (isNum(player.selectedSlot)) idx = player.selectedSlot;
    idx = clamp(Math.floor(idx), 0, Math.max(0, slots.length - 1));
    return slots[idx] || null;
  }
  V.heldSlot = heldSlot;

  function offhandSlot(player) {
    var inv = ensureInventory(player);
    if (Array.isArray(inv)) return player.offhand || null;
    return inv.offhand || player.offhand || null;
  }
  V.offhandSlot = offhandSlot;

  function armorSlots(player) {
    var inv = ensureInventory(player);
    if (!Array.isArray(inv) && Array.isArray(inv.armor)) return inv.armor;
    if (Array.isArray(player.armor)) return player.armor;
    return [null, null, null, null];
  }
  V.armorSlots = armorSlots;

  function countItem(player, itemId) {
    var total = 0;
    // Accept a bare inventory ({slots:[...]}) as well as a player object:
    // voxel-craft's V.countItem(inv, id) shares this name.
    var slots = (player && Array.isArray(player.slots) && !player.inventory)
      ? player.slots : invSlots(player);
    for (var i = 0; i < slots.length; i++) {
      if (slots[i] && slots[i].id === itemId) total += slotCount(slots[i]);
    }
    var off = offhandSlot(player);
    if (off && off.id === itemId) total += slotCount(off);
    return total;
  }
  V.countItem = countItem;

  function hasItemMatching(player, predicate) {
    var slots = invSlots(player);
    for (var i = 0; i < slots.length; i++) {
      if (slots[i] && predicate(slots[i])) return slots[i];
    }
    var off = offhandSlot(player);
    if (off && predicate(off)) return off;
    var armor = armorSlots(player);
    for (var a = 0; a < armor.length; a++) {
      if (armor[a] && predicate(armor[a])) return armor[a];
    }
    return null;
  }

  /* 加入物品：先疊同種、再填空位；回傳 {added, leftover} */
  function addItem(player, itemId, count, extra) {
    count = Math.max(0, intOr(count, 1));
    if (count === 0) return { added: 0, leftover: 0 };
    /* voxel-craft 若提供 addItem 且形狀相容，優先委派一次 */
    if (typeof V.addItemToInventory === 'function') {
      try {
        var r = V.addItemToInventory(player.inventory, itemId, count);
        if (r && isNum(r.added)) return r;
        if (isNum(r)) return { added: r, leftover: count - r };
      } catch (e) { /* 落回本地實作 */ }
    }
    var slots = invSlots(player);
    var maxStack = maxStackOf(itemId);
    var remaining = count;
    var i, slot;
    for (i = 0; i < slots.length && remaining > 0; i++) {
      slot = slots[i];
      if (slot && slot.id === itemId && slotCount(slot) < maxStack) {
        var move = Math.min(maxStack - slotCount(slot), remaining);
        setSlotCount(slot, slotCount(slot) + move);
        remaining -= move;
      }
    }
    for (i = 0; i < slots.length && remaining > 0; i++) {
      if (!slots[i]) {
        var put = Math.min(maxStack, remaining);
        slot = { id: itemId, count: put };
        if (extra) {
          for (var key in extra) slot[key] = deepClone(extra[key]);
        }
        slots[i] = slot;
        remaining -= put;
      }
    }
    return { added: count - remaining, leftover: remaining };
  }
  V.addItemToPlayer = addItem;

  /* 移除物品（背包+副手）；回傳實際移除數 */
  function removeItem(player, itemId, count) {
    var remaining = Math.max(0, intOr(count, 1));
    var removed = 0;
    var slots = invSlots(player);
    for (var i = 0; i < slots.length && remaining > 0; i++) {
      var slot = slots[i];
      if (slot && slot.id === itemId) {
        var take = Math.min(slotCount(slot), remaining);
        setSlotCount(slot, slotCount(slot) - take);
        if (slotCount(slot) <= 0) slots[i] = null;
        remaining -= take;
        removed += take;
      }
    }
    if (remaining > 0) {
      var inv = player.inventory;
      var off = offhandSlot(player);
      if (off && off.id === itemId) {
        var takeOff = Math.min(slotCount(off), remaining);
        setSlotCount(off, slotCount(off) - takeOff);
        if (slotCount(off) <= 0 && inv && !Array.isArray(inv)) {
          inv.offhand = null;
        }
        removed += takeOff;
      }
    }
    return removed;
  }
  V.removeItemFromPlayer = removeItem;

  function clearInventory(player, itemId, maxCount) {
    var slots = invSlots(player);
    var cleared = 0;
    var limit = isNum(maxCount) ? maxCount : Infinity;
    for (var i = 0; i < slots.length && cleared < limit; i++) {
      var slot = slots[i];
      if (!slot) continue;
      if (itemId !== undefined && itemId !== null && slot.id !== itemId) {
        continue;
      }
      var take = Math.min(slotCount(slot), limit - cleared);
      setSlotCount(slot, slotCount(slot) - take);
      if (slotCount(slot) <= 0) slots[i] = null;
      cleared += take;
    }
    return cleared;
  }
  V.clearPlayerInventory = clearInventory;

  /* 盔甲點數：優先讀物品定義，否則依材質/部位名稱推估 */
  var ARMOR_MATERIAL_POINTS = [
    { match: /netherite|獄髓/, helmet: 3, chestplate: 8, leggings: 6, boots: 3, toughness: 3 },
    { match: /diamond|鑽石/, helmet: 3, chestplate: 8, leggings: 6, boots: 3, toughness: 2 },
    { match: /iron|鐵/, helmet: 2, chestplate: 6, leggings: 5, boots: 2, toughness: 0 },
    { match: /chainmail|chain|鎖鏈/, helmet: 2, chestplate: 5, leggings: 4, boots: 1, toughness: 0 },
    { match: /golden|gold|金/, helmet: 2, chestplate: 5, leggings: 3, boots: 1, toughness: 0 },
    { match: /leather|皮革/, helmet: 1, chestplate: 3, leggings: 2, boots: 1, toughness: 0 },
    { match: /turtle|海龜/, helmet: 2, chestplate: 0, leggings: 0, boots: 0, toughness: 0 }
  ];

  function armorPieceInfo(slot) {
    if (!slot) return null;
    var def = itemDef(slot.id);
    var points = NaN;
    var toughness = 0;
    if (def) {
      points = numOr(def.armor, numOr(def.defense,
        numOr(def.armorPoints, NaN)));
      toughness = numOr(def.toughness, 0);
    }
    if (isNum(slot.armor)) points = slot.armor;
    var t = itemKeyText(slot);
    var part = null;
    if (/helmet|cap|頭盔|帽/.test(t)) part = 'helmet';
    else if (/chestplate|tunic|胸甲|外衣/.test(t)) part = 'chestplate';
    else if (/leggings|pants|護腿|褲/.test(t)) part = 'leggings';
    else if (/boots|靴/.test(t)) part = 'boots';
    if (!isNum(points) && part) {
      for (var i = 0; i < ARMOR_MATERIAL_POINTS.length; i++) {
        var m = ARMOR_MATERIAL_POINTS[i];
        if (m.match.test(t)) {
          points = m[part];
          toughness = m.toughness;
          break;
        }
      }
    }
    if (!isNum(points)) return null;
    return { points: points, toughness: toughness, part: part };
  }

  function armorTotals(player) {
    var armor = armorSlots(player);
    var points = 0;
    var toughness = 0;
    for (var i = 0; i < armor.length; i++) {
      var info = armorPieceInfo(armor[i]);
      if (info) {
        points += info.points;
        toughness += info.toughness;
      }
    }
    return { points: clamp(points, 0, 30), toughness: toughness };
  }
  V.armorTotals = armorTotals;

  /* 附魔等級查詢：相容 slot.enchants {id:level} / [{id,level}] */
  function enchantLevel(slot, enchantId) {
    if (!slot) return 0;
    var ench = slot.enchants || slot.enchantments;
    if (!ench) return 0;
    if (Array.isArray(ench)) {
      for (var i = 0; i < ench.length; i++) {
        if (ench[i] && (ench[i].id === enchantId ||
            ench[i].key === enchantId)) {
          return intOr(ench[i].level, 1);
        }
      }
      return 0;
    }
    return intOr(ench[enchantId], 0);
  }
  V.enchantLevelOf = enchantLevel;

  function totalEnchantLevel(player, enchantId) {
    var total = 0;
    var armor = armorSlots(player);
    for (var i = 0; i < armor.length; i++) {
      total += enchantLevel(armor[i], enchantId);
    }
    return total;
  }

  /* ===================================================== 玩家建立 */

  var GAME_MODES = {
    survival: { zh: '生存模式', canFly: false, invulnerable: false,
      instantBreak: false, needsFood: true, canTakeDamage: true },
    creative: { zh: '創造模式', canFly: true, invulnerable: true,
      instantBreak: true, needsFood: false, canTakeDamage: false },
    adventure: { zh: '冒險模式', canFly: false, invulnerable: false,
      instantBreak: false, needsFood: true, canTakeDamage: true },
    spectator: { zh: '旁觀者模式', canFly: true, invulnerable: true,
      instantBreak: false, needsFood: false, canTakeDamage: false }
  };
  V.GAME_MODES = GAME_MODES;

  function normalizeMode(mode) {
    if (typeof mode === 'number') {
      return ['survival', 'creative', 'adventure', 'spectator'][mode] ||
        'survival';
    }
    if (typeof mode !== 'string') return 'survival';
    var m = mode.toLowerCase().trim();
    var aliases = {
      s: 'survival', survival: 'survival', '生存': 'survival', '0': 'survival',
      c: 'creative', creative: 'creative', '創造': 'creative', '1': 'creative',
      a: 'adventure', adventure: 'adventure', '冒險': 'adventure', '2': 'adventure',
      sp: 'spectator', spectator: 'spectator', '旁觀': 'spectator',
      '旁觀者': 'spectator', '3': 'spectator'
    };
    return aliases[m] || 'survival';
  }
  V.normalizeGameMode = normalizeMode;

  function createPlayer(opts) {
    opts = opts || {};
    var spawn = opts.spawnPoint || opts.spawn || { x: 0.5, y: 64, z: 0.5 };
    var player = {
      name: strOr(opts.name, '玩家'),
      x: numOr(opts.x, numOr(spawn.x, 0.5)),
      y: numOr(opts.y, numOr(spawn.y, 64)),
      z: numOr(opts.z, numOr(spawn.z, 0.5)),
      vx: 0, vy: 0, vz: 0,
      yaw: numOr(opts.yaw, 0),
      pitch: clamp(numOr(opts.pitch, 0), -Math.PI / 2, Math.PI / 2),
      width: 0.6,
      height: 1.8,
      eyeHeight: 1.62,
      onGround: false,
      health: numOr(opts.health, 20),
      maxHealth: numOr(opts.maxHealth, 20),
      absorption: 0,
      hunger: numOr(opts.hunger, 20),
      saturation: numOr(opts.saturation, 5),
      exhaustion: 0,
      air: numOr(opts.air, 300),
      maxAir: 300,
      xp: Math.max(0, intOr(opts.xp, 0)),
      level: 0,
      mode: normalizeMode(opts.mode),
      inventory: null,
      spawnPoint: {
        x: numOr(spawn.x, 0.5),
        y: numOr(spawn.y, 64),
        z: numOr(spawn.z, 0.5),
        bed: !!spawn.bed
      },
      effects: {},
      stats: {},
      achievements: {},
      dead: false,
      fly: false,
      onFire: 0,
      freeze: 0,
      invulnerableTicks: 0,
      lastDamageAmount: 0,
      lastDamageSource: null,
      lastAttacker: null,
      hurtTime: 0,
      regenTimer: 0,
      starveTimer: 0,
      drownTimer: 0,
      fireTimer: 0,
      voidTimer: 0,
      contactTimer: 0,
      fishing: null,
      toasts: [],
      _events: []
    };
    if (opts.inventory) player.inventory = opts.inventory;
    ensureInventory(player);
    if (isNum(opts.selectedSlot) && player.inventory &&
        !Array.isArray(player.inventory)) {
      player.inventory.selected = clamp(Math.floor(opts.selectedSlot), 0, 8);
    }
    player.level = levelForXp(player.xp);
    player.health = clamp(player.health, 0, player.maxHealth);
    player.hunger = clamp(player.hunger, 0, 20);
    player.saturation = clamp(player.saturation, 0, player.hunger);
    if (opts.stats) player.stats = deepClone(opts.stats);
    if (opts.achievements) player.achievements = deepClone(opts.achievements);
    ensureStats(player);
    return player;
  }
  V.createPlayer = createPlayer;

  /* ===================================================== 序列化 */

  var PLAYER_SAVE_VERSION = 1;

  function serializePlayer(player) {
    if (!player) return null;
    var effects = {};
    for (var id in player.effects || {}) {
      var e = player.effects[id];
      if (e && e.remaining > 0) {
        effects[id] = {
          remaining: e.remaining,
          amplifier: e.amplifier || 0
        };
      }
    }
    return {
      version: PLAYER_SAVE_VERSION,
      name: player.name,
      x: player.x, y: player.y, z: player.z,
      vx: player.vx, vy: player.vy, vz: player.vz,
      yaw: player.yaw, pitch: player.pitch,
      health: player.health,
      maxHealth: player.maxHealth,
      absorption: player.absorption || 0,
      hunger: player.hunger,
      saturation: player.saturation,
      exhaustion: player.exhaustion,
      air: player.air,
      xp: player.xp,
      level: player.level,
      mode: player.mode,
      fly: !!player.fly,
      onFire: player.onFire || 0,
      freeze: player.freeze || 0,
      dead: !!player.dead,
      inventory: deepClone(player.inventory),
      spawnPoint: deepClone(player.spawnPoint),
      effects: effects,
      stats: deepClone(player.stats || {}),
      achievements: deepClone(player.achievements || {})
    };
  }
  V.serializePlayer = serializePlayer;

  function deserializePlayer(data) {
    if (!data || typeof data !== 'object') return createPlayer();
    var player = createPlayer({
      name: data.name,
      x: data.x, y: data.y, z: data.z,
      yaw: data.yaw, pitch: data.pitch,
      health: data.health,
      maxHealth: data.maxHealth,
      hunger: data.hunger,
      saturation: data.saturation,
      air: data.air,
      xp: data.xp,
      mode: data.mode,
      spawnPoint: data.spawnPoint,
      inventory: data.inventory ? deepClone(data.inventory) : null,
      stats: data.stats,
      achievements: data.achievements
    });
    player.vx = numOr(data.vx, 0);
    player.vy = numOr(data.vy, 0);
    player.vz = numOr(data.vz, 0);
    player.absorption = Math.max(0, numOr(data.absorption, 0));
    player.exhaustion = clamp(numOr(data.exhaustion, 0), 0, 40);
    player.fly = !!data.fly && canFly(player);
    player.onFire = Math.max(0, numOr(data.onFire, 0));
    player.freeze = clamp(numOr(data.freeze, 0), 0, 140);
    player.dead = !!data.dead || player.health <= 0;
    if (data.effects && typeof data.effects === 'object') {
      for (var id in data.effects) {
        var e = data.effects[id];
        if (e && isNum(e.remaining) && e.remaining > 0 && EFFECTS[id]) {
          applyEffect(player, id, e.remaining, intOr(e.amplifier, 0),
            { silent: true });
        }
      }
    }
    /* level 以 xp 為準重新推導，避免存檔不一致 */
    player.level = levelForXp(player.xp);
    return player;
  }
  V.deserializePlayer = deserializePlayer;

  /* ===================================================== 難度 */

  var DIFFICULTIES = {
    peaceful: { zh: '和平', mobDamage: 0, starveFloor: 20, hungerDrain: false },
    easy: { zh: '簡單', mobDamage: 0.5, starveFloor: 10, hungerDrain: true },
    normal: { zh: '普通', mobDamage: 1, starveFloor: 1, hungerDrain: true },
    hard: { zh: '困難', mobDamage: 1.5, starveFloor: 0, hungerDrain: true }
  };
  V.DIFFICULTIES = DIFFICULTIES;

  function normalizeDifficulty(value) {
    if (typeof value === 'number') {
      return ['peaceful', 'easy', 'normal', 'hard'][value] || 'normal';
    }
    if (typeof value !== 'string') return 'normal';
    var d = value.toLowerCase().trim();
    var aliases = {
      peaceful: 'peaceful', p: 'peaceful', '和平': 'peaceful', '0': 'peaceful',
      easy: 'easy', e: 'easy', '簡單': 'easy', '1': 'easy',
      normal: 'normal', n: 'normal', '普通': 'normal', '2': 'normal',
      hard: 'hard', h: 'hard', '困難': 'hard', '3': 'hard'
    };
    return aliases[d] || 'normal';
  }
  V.normalizeDifficulty = normalizeDifficulty;

  function difficultyOf(world, player) {
    if (world && world.difficulty !== undefined) {
      return normalizeDifficulty(world.difficulty);
    }
    if (player && player.difficulty !== undefined) {
      return normalizeDifficulty(player.difficulty);
    }
    return 'normal';
  }
  V.difficultyOf = difficultyOf;

  /* ===================================================== 傷害來源 */

  /*
   * bypassArmor: 不受盔甲減傷；bypassInvuln: 無視受傷無敵幀；
   * blockable: 可被盾格擋；isFire: 受火焰保護/抗火影響；
   * knockback: 預設擊退強度（有 knockbackFrom 時套用）。
   */
  var DAMAGE_SOURCES = {
    generic: { zh: '不明原因', bypassArmor: false, blockable: true },
    mob: { zh: '怪物攻擊', bypassArmor: false, blockable: true, knockback: 0.4 },
    player: { zh: '玩家攻擊', bypassArmor: false, blockable: true, knockback: 0.4 },
    projectile: { zh: '投射物', bypassArmor: false, blockable: true, knockback: 0.3 },
    arrow: { zh: '箭矢', bypassArmor: false, blockable: true, knockback: 0.3 },
    explosion: { zh: '爆炸', bypassArmor: false, blockable: true, knockback: 0.8 },
    fall: { zh: '摔落', bypassArmor: true, blockable: false },
    lava: { zh: '熔岩', bypassArmor: false, blockable: false, isFire: true },
    fire: { zh: '火焰', bypassArmor: true, blockable: false, isFire: true },
    on_fire: { zh: '燃燒', bypassArmor: true, blockable: false, isFire: true },
    campfire: { zh: '營火', bypassArmor: false, blockable: false, isFire: true },
    magma: { zh: '岩漿塊', bypassArmor: false, blockable: false, isFire: true },
    hot_floor: { zh: '燙腳的地板', bypassArmor: false, blockable: false, isFire: true },
    cactus: { zh: '仙人掌', bypassArmor: false, blockable: false },
    sweet_berry: { zh: '甜漿果叢', bypassArmor: false, blockable: false },
    drown: { zh: '溺水', bypassArmor: true, blockable: false },
    starve: { zh: '飢餓', bypassArmor: true, blockable: false },
    void: { zh: '虛空', bypassArmor: true, blockable: false, bypassInvuln: true },
    out_of_world: { zh: '掉出世界', bypassArmor: true, blockable: false, bypassInvuln: true },
    lightning: { zh: '閃電', bypassArmor: false, blockable: false, isFire: true },
    freeze: { zh: '凍傷', bypassArmor: true, blockable: false },
    wither: { zh: '凋零', bypassArmor: true, blockable: false },
    poison: { zh: '中毒', bypassArmor: true, blockable: false },
    magic: { zh: '魔法', bypassArmor: true, blockable: false },
    thorns: { zh: '荊棘', bypassArmor: false, blockable: false },
    suffocation: { zh: '窒息', bypassArmor: true, blockable: false },
    cramming: { zh: '擠壓', bypassArmor: true, blockable: false },
    anvil: { zh: '鐵砧', bypassArmor: false, blockable: true },
    falling_block: { zh: '墜落方塊', bypassArmor: false, blockable: true },
    stalagmite: { zh: '石筍', bypassArmor: true, blockable: false },
    command: { zh: '指令', bypassArmor: true, blockable: false, bypassInvuln: true }
  };
  V.DAMAGE_SOURCES = DAMAGE_SOURCES;

  function deathMessage(player, source, opts) {
    opts = opts || {};
    var name = player && player.name ? player.name : '玩家';
    var attacker = opts.attackerName ||
      (opts.attacker && (opts.attacker.zh || opts.attacker.name)) || null;
    var item = opts.weaponName ||
      (opts.weapon ? itemDisplayName(opts.weapon) : null);
    switch (source) {
      case 'fall': return name + ' 從高處摔落身亡';
      case 'lava': return name + ' 試圖在熔岩裡游泳';
      case 'drown': return name + ' 溺水身亡';
      case 'mob':
      case 'player':
        if (attacker && item) {
          return name + ' 被 ' + attacker + ' 用 ' + item + ' 擊殺';
        }
        if (attacker) return name + ' 被 ' + attacker + ' 擊殺';
        return name + ' 被怪物擊殺';
      case 'projectile':
      case 'arrow':
        return attacker ? name + ' 被 ' + attacker + ' 射殺'
          : name + ' 被射殺';
      case 'void':
      case 'out_of_world': return name + ' 掉出了這個世界';
      case 'starve': return name + ' 餓死了';
      case 'fire':
      case 'on_fire': return name + ' 被燒死了';
      case 'campfire': return name + ' 在營火上烤熟了';
      case 'magma':
      case 'hot_floor': return name + ' 發現地板是熔岩';
      case 'cactus': return name + ' 被仙人掌刺死了';
      case 'sweet_berry': return name + ' 被甜漿果叢刺死了';
      case 'explosion': return name + ' 被炸飛了';
      case 'lightning': return name + ' 被閃電擊中身亡';
      case 'freeze': return name + ' 被凍死了';
      case 'wither': return name + ' 凋零而亡';
      case 'poison': return name + ' 中毒身亡';
      case 'magic': return name + ' 被魔法殺死了';
      case 'thorns': return name + ' 被荊棘刺死了';
      case 'suffocation': return name + ' 在牆裡窒息了';
      case 'cramming': return name + ' 被擠扁了';
      case 'anvil': return name + ' 被掉下來的鐵砧砸扁了';
      case 'falling_block': return name + ' 被墜落的方塊壓死了';
      case 'stalagmite': return name + ' 被石筍刺穿了';
      case 'command': return name + ' 被指令擊殺';
      default: return name + ' 死了';
    }
  }
  V.deathMessage = deathMessage;

  /* 盔甲減傷（Java 版公式）；voxel-craft/mobs 若提供 reduceDamage 則優先 */
  function armorReducedDamage(amount, armorPoints, toughness) {
    if (amount <= 0) return 0;
    armorPoints = clamp(numOr(armorPoints, 0), 0, 30);
    toughness = Math.max(0, numOr(toughness, 0));
    if (armorPoints <= 0) return amount;
    if (typeof V.reduceDamage === 'function') {
      try {
        var external = V.reduceDamage(amount, armorPoints, toughness);
        if (isNum(external) && external >= 0 && external <= amount) {
          return external;
        }
      } catch (e) { /* 使用本地公式 */ }
    }
    var effective = Math.min(20, Math.max(armorPoints / 5,
      armorPoints - amount / (2 + toughness / 4)));
    return amount * (1 - effective / 25);
  }
  V.armorReducedDamage = armorReducedDamage;

  function isInvulnerable(player) {
    if (!player) return true;
    var mode = GAME_MODES[player.mode] || GAME_MODES.survival;
    return !!mode.invulnerable;
  }
  V.isInvulnerable = isInvulnerable;

  function canFly(player) {
    if (!player) return false;
    var mode = GAME_MODES[player.mode] || GAME_MODES.survival;
    return !!mode.canFly || !!player.allowFlight;
  }
  V.canFly = canFly;

  function canBreakInstantly(player) {
    if (!player) return false;
    var mode = GAME_MODES[player.mode] || GAME_MODES.survival;
    return !!mode.instantBreak;
  }
  V.canBreakInstantly = canBreakInstantly;

  function setGamemode(player, mode, world) {
    var next = normalizeMode(mode);
    var prev = player.mode;
    player.mode = next;
    if (!canFly(player)) player.fly = false;
    if (next === 'creative' || next === 'spectator') {
      player.onFire = 0;
      player.freeze = 0;
      player.air = player.maxAir || 300;
    }
    var message = '遊戲模式已切換為' + GAME_MODES[next].zh;
    emit(player, world, 'gamemode', { from: prev, to: next, toast: message });
    return { ok: true, mode: next, previous: prev, message: message };
  }
  V.setGamemode = setGamemode;

  /* 盾格擋判定：副手（或主手）持盾且攻擊來自正面 100 度內 */
  function shieldBlocks(player, source, opts) {
    var def = DAMAGE_SOURCES[source] || DAMAGE_SOURCES.generic;
    if (!def.blockable) return false;
    if (opts.blocking === false) return false;
    var off = offhandSlot(player);
    var held = heldSlot(player);
    var shield = null;
    if (off && isShieldItem(off)) shield = off;
    else if (held && isShieldItem(held)) shield = held;
    if (!shield && !opts.shield) return false;
    /* 需主動格擋：opts.blocking 明示，或玩家處於格擋狀態 */
    if (opts.blocking !== true && !player.blocking && !opts.shield) {
      return false;
    }
    var from = opts.knockbackFrom || opts.from;
    if (from && isNum(from.x) && isNum(from.z)) {
      var dx = from.x - player.x;
      var dz = from.z - player.z;
      if (dx !== 0 || dz !== 0) {
        /* yaw 約定：0 朝南(+z)，逆時針為正；視線向量 = (-sin, cos) */
        var lookX = -Math.sin(player.yaw || 0);
        var lookZ = Math.cos(player.yaw || 0);
        var len = Math.sqrt(dx * dx + dz * dz);
        var dot = (dx / len) * lookX + (dz / len) * lookZ;
        /* dot > cos(50°) ≈ 0.64 才算正面；放寬為 0.2 方便操作 */
        if (dot < 0.2) return false;
      }
    }
    return shield || true;
  }

  function consumeTotem(player) {
    var inv = player.inventory;
    var off = offhandSlot(player);
    if (off && isTotemItem(off)) {
      setSlotCount(off, slotCount(off) - 1);
      if (slotCount(off) <= 0 && inv && !Array.isArray(inv)) {
        inv.offhand = null;
      }
      return true;
    }
    var slots = invSlots(player);
    for (var i = 0; i < slots.length; i++) {
      if (slots[i] && isTotemItem(slots[i])) {
        setSlotCount(slots[i], slotCount(slots[i]) - 1);
        if (slotCount(slots[i]) <= 0) slots[i] = null;
        return true;
      }
    }
    return false;
  }

  /*
   * 傷害主入口。opts: {armorPoints, toughness, knockbackFrom:{x,z},
   * knockback, attacker, attackerName, weapon, blocking, shield,
   * world, difficulty, protection, fireProtection, featherFalling,
   * bypassInvuln, noTotem, noKnockback}
   * 回傳 {applied, blocked, died, totemUsed, health, message?}
   */
  function damagePlayer(player, amount, source, opts) {
    opts = opts || {};
    source = source || 'generic';
    var def = DAMAGE_SOURCES[source] || DAMAGE_SOURCES.generic;
    var world = opts.world || null;
    var result = {
      applied: 0, blocked: false, died: false, totemUsed: false,
      ignored: false, health: player ? player.health : 0
    };
    if (!player || player.dead || !(amount > 0)) {
      result.ignored = true;
      return result;
    }
    if (isInvulnerable(player) && source !== 'void' &&
        source !== 'out_of_world' && source !== 'command') {
      result.ignored = true;
      result.reason = 'invulnerable-mode';
      return result;
    }
    if (def.isFire && hasEffect(player, 'fire_resistance')) {
      result.ignored = true;
      result.reason = 'fire-resistance';
      return result;
    }

    var difficulty = opts.difficulty ?
      normalizeDifficulty(opts.difficulty) : difficultyOf(world, player);
    var dmg = amount;
    if (source === 'mob' || source === 'projectile' ||
        source === 'arrow' || source === 'explosion') {
      if (difficulty === 'peaceful' && source !== 'explosion') {
        result.ignored = true;
        result.reason = 'peaceful';
        return result;
      }
      /* 困難模式公式近似：dmg*1.5；簡單：dmg/2+1 上限 dmg */
      if (difficulty === 'easy') dmg = Math.min(dmg, dmg / 2 + 1);
      else if (difficulty === 'hard') dmg = dmg * 1.5;
    }

    /* 受傷無敵幀（0.5 秒）：更強的攻擊只補差額 */
    var bypassInvuln = def.bypassInvuln || opts.bypassInvuln;
    if (!bypassInvuln && player.invulnerableTicks > 0) {
      if (dmg <= (player.lastDamageAmount || 0)) {
        result.ignored = true;
        result.reason = 'invulnerability-frames';
        return result;
      }
      dmg = dmg - (player.lastDamageAmount || 0);
    }

    /* 盾格擋：完全擋下並大幅削弱擊退 */
    var shield = shieldBlocks(player, source, opts);
    if (shield) {
      result.blocked = true;
      result.applied = 0;
      player.invulnerableTicks = Math.max(player.invulnerableTicks || 0, 10);
      if (shield !== true && isNum(shield.durability)) {
        shield.durability -= Math.max(1, Math.floor(amount));
      }
      applyKnockback(player, opts, 0.15);
      incStat(player, 'damageBlocked', amount);
      emit(player, world, 'shield-block', {
        source: source, amount: amount
      });
      result.health = player.health;
      return result;
    }

    /* 盔甲減傷 */
    if (!def.bypassArmor) {
      var totals = armorTotals(player);
      var armorPoints = isNum(opts.armorPoints) ?
        opts.armorPoints : totals.points;
      var toughness = isNum(opts.toughness) ?
        opts.toughness : totals.toughness;
      dmg = armorReducedDamage(dmg, armorPoints, toughness);
      /* 保護附魔：每級 4% 減傷，上限 80% */
      var protection = intOr(opts.protection,
        totalEnchantLevel(player, 'protection'));
      if (def.isFire) {
        protection += intOr(opts.fireProtection,
          totalEnchantLevel(player, 'fire_protection')) * 2;
      }
      if (source === 'fall') {
        protection += intOr(opts.featherFalling,
          totalEnchantLevel(player, 'feather_falling')) * 3;
      }
      if (source === 'explosion') {
        protection += totalEnchantLevel(player, 'blast_protection') * 2;
      }
      if (source === 'projectile' || source === 'arrow') {
        protection += totalEnchantLevel(player, 'projectile_protection') * 2;
      }
      if (protection > 0) {
        dmg *= 1 - Math.min(20, protection) * 0.04;
      }
    }

    /* 抗性效果：每級 20% 減傷 */
    var resistance = getEffect(player, 'resistance');
    if (resistance) {
      var resistFactor = 1 - (resistance.amplifier + 1) * 0.2;
      if (resistFactor <= 0) {
        result.ignored = true;
        result.reason = 'resistance';
        return result;
      }
      dmg *= resistFactor;
    }

    if (dmg <= 0) {
      result.ignored = true;
      return result;
    }

    /* 吸收之心先抵扣 */
    var absorbed = 0;
    if (player.absorption > 0 && source !== 'void' &&
        source !== 'out_of_world' && source !== 'starve') {
      absorbed = Math.min(player.absorption, dmg);
      player.absorption -= absorbed;
      dmg -= absorbed;
    }

    player.health -= dmg;
    result.applied = dmg + absorbed;
    result.absorbed = absorbed;
    player.invulnerableTicks = 10; /* 0.5 秒 = 10 ticks */
    player.lastDamageAmount = amount;
    player.lastDamageSource = source;
    player.lastAttacker = opts.attacker || null;
    player.hurtTime = 0.5;
    addExhaustion(player, 'damage', 1, { silent: true });
    incStat(player, 'damageTaken', result.applied);
    if (opts.attackerName || opts.attacker) {
      player.lastAttackerName = opts.attackerName ||
        (opts.attacker && (opts.attacker.zh || opts.attacker.name));
    }
    applyKnockback(player, opts, 1);
    emit(player, world, 'hurt', {
      source: source, amount: result.applied, health: player.health
    });

    if (player.health <= 0) {
      /* 不死圖騰救援（虛空/指令不可救） */
      if (!opts.noTotem && source !== 'void' &&
          source !== 'out_of_world' && source !== 'command' &&
          consumeTotem(player)) {
        player.health = 1;
        player.absorption = Math.max(player.absorption || 0, 8);
        clearEffects(player, { silent: true });
        applyEffect(player, 'regeneration', 45, 1, { silent: true });
        applyEffect(player, 'fire_resistance', 40, 0, { silent: true });
        applyEffect(player, 'absorption', 5, 1, { silent: true });
        player.onFire = 0;
        result.totemUsed = true;
        result.health = player.health;
        incStat(player, 'totemsUsed', 1);
        emit(player, world, 'totem', {
          toast: '不死圖騰救了你一命！', icon: 'totem_of_undying'
        });
        checkAchievements(player, 'totem_used', { world: world });
        return result;
      }
      var death = killPlayer(player, source, opts);
      result.died = true;
      result.death = death;
      result.message = death.message;
    }
    result.health = Math.max(0, player.health);
    return result;
  }
  V.damagePlayer = damagePlayer;

  function applyKnockback(player, opts, scale) {
    if (opts.noKnockback) return;
    var from = opts.knockbackFrom || opts.from;
    var strength = numOr(opts.knockback, 0.4) * (scale || 1);
    if (strength <= 0) return;
    var resistance = clamp(numOr(player.knockbackResistance, 0), 0, 1);
    strength *= 1 - resistance;
    if (from && isNum(from.x) && isNum(from.z)) {
      var dx = player.x - from.x;
      var dz = player.z - from.z;
      var len = Math.sqrt(dx * dx + dz * dz);
      if (len < 0.001) { dx = 0; dz = 1; len = 1; }
      player.vx = (player.vx || 0) / 2 + (dx / len) * strength;
      player.vz = (player.vz || 0) / 2 + (dz / len) * strength;
      if (player.onGround) {
        player.vy = Math.min(0.4, (player.vy || 0) / 2 + strength);
      }
    } else if (isNum(opts.knockbackX) || isNum(opts.knockbackZ)) {
      player.vx = (player.vx || 0) + numOr(opts.knockbackX, 0) * scale;
      player.vz = (player.vz || 0) + numOr(opts.knockbackZ, 0) * scale;
    }
  }
  V.applyKnockback = applyKnockback;

  function healPlayer(player, amount, opts) {
    opts = opts || {};
    if (!player || player.dead || !(amount > 0)) {
      return { healed: 0, health: player ? player.health : 0 };
    }
    var maxHealth = effectiveMaxHealth(player);
    var before = player.health;
    player.health = clamp(player.health + amount, 0, maxHealth);
    var healed = player.health - before;
    if (healed > 0) {
      incStat(player, 'healthRegenerated', healed);
      emit(player, opts.world, 'heal', {
        amount: healed, health: player.health
      });
    }
    return { healed: healed, health: player.health };
  }
  V.healPlayer = healPlayer;

  function effectiveMaxHealth(player) {
    var max = numOr(player.maxHealth, 20);
    var boost = getEffect(player, 'health_boost');
    if (boost) max += (boost.amplifier + 1) * 4;
    return max;
  }
  V.effectiveMaxHealth = effectiveMaxHealth;

  /* ===================================================== 死亡與重生 */

  function collectDrops(player) {
    var drops = [];
    var slots = invSlots(player);
    var i, slot;
    for (i = 0; i < slots.length; i++) {
      slot = slots[i];
      if (slot && slotCount(slot) > 0) {
        drops.push({ id: slot.id, count: slotCount(slot),
          slot: deepClone(slot) });
      }
    }
    var armor = armorSlots(player);
    for (i = 0; i < armor.length; i++) {
      slot = armor[i];
      if (slot && slotCount(slot) > 0) {
        drops.push({ id: slot.id, count: slotCount(slot),
          slot: deepClone(slot), armor: true });
      }
    }
    var off = offhandSlot(player);
    if (off && slotCount(off) > 0) {
      drops.push({ id: off.id, count: slotCount(off),
        slot: deepClone(off), offhand: true });
    }
    return drops;
  }

  function killPlayer(player, source, opts) {
    opts = opts || {};
    var world = opts.world || null;
    source = source || player.lastDamageSource || 'generic';
    var keepInventory = opts.keepInventory !== undefined ?
      !!opts.keepInventory : !!getGamerule(world, 'keepInventory');
    var drops = keepInventory ? [] : collectDrops(player);
    var xpDrop = keepInventory ? 0 : Math.min(player.level * 7, 100);
    player.health = 0;
    player.dead = true;
    player.onFire = 0;
    player.freeze = 0;
    player.vx = 0; player.vy = 0; player.vz = 0;
    clearEffects(player, { silent: true });
    player.absorption = 0;
    if (!keepInventory) {
      var slots = invSlots(player);
      for (var i = 0; i < slots.length; i++) slots[i] = null;
      var inv = player.inventory;
      if (inv && !Array.isArray(inv)) {
        if (Array.isArray(inv.armor)) {
          for (var a = 0; a < inv.armor.length; a++) inv.armor[a] = null;
        }
        inv.offhand = null;
      }
      player.xp = 0;
      player.level = 0;
    }
    incStat(player, 'deaths', 1);
    var message = deathMessage(player, source, opts);
    var death = {
      message: message,
      source: source,
      drops: drops,
      xpDrop: xpDrop,
      keepInventory: keepInventory,
      x: player.x, y: player.y, z: player.z,
      score: intOr(player.stats && player.stats.score, 0)
    };
    player.lastDeath = death;
    emit(player, world, 'death', {
      message: message, source: source, drops: drops, xpDrop: xpDrop,
      toast: message
    });
    return death;
  }
  V.killPlayer = killPlayer;

  function setSpawnPoint(player, x, y, z, opts) {
    opts = opts || {};
    player.spawnPoint = {
      x: numOr(x, player.x), y: numOr(y, player.y), z: numOr(z, player.z),
      bed: !!opts.bed
    };
    var message = '重生點已設定為 ' +
      Math.floor(player.spawnPoint.x) + ', ' +
      Math.floor(player.spawnPoint.y) + ', ' +
      Math.floor(player.spawnPoint.z);
    emit(player, opts.world, 'spawnpoint', { toast: message });
    return { ok: true, spawnPoint: deepClone(player.spawnPoint),
      message: message };
  }
  V.setSpawnPoint = setSpawnPoint;

  function respawnPlayer(player, world, opts) {
    opts = opts || {};
    var spawn = player.spawnPoint || { x: 0.5, y: 64, z: 0.5 };
    var usedBed = !!spawn.bed;
    /* 床被拆掉時回到世界出生點 */
    if (usedBed && world && typeof world.getBlock === 'function') {
      var bedId = blockId('bed');
      var found = false;
      for (var dx = -1; dx <= 1 && !found; dx++) {
        for (var dz = -1; dz <= 1 && !found; dz++) {
          if (worldGetBlock(world, spawn.x + dx, spawn.y - 1,
              spawn.z + dz) === bedId ||
              worldGetBlock(world, spawn.x + dx, spawn.y,
              spawn.z + dz) === bedId) {
            found = true;
          }
        }
      }
      if (!found) {
        usedBed = false;
        var worldSpawn = (world && world.spawn) || { x: 0.5, y: 64, z: 0.5 };
        spawn = { x: worldSpawn.x, y: worldSpawn.y, z: worldSpawn.z };
        player.spawnPoint = deepClone(spawn);
      }
    }
    player.x = numOr(spawn.x, 0.5);
    player.y = numOr(spawn.y, 64);
    player.z = numOr(spawn.z, 0.5);
    player.vx = 0; player.vy = 0; player.vz = 0;
    player.health = effectiveMaxHealth(player);
    player.hunger = 20;
    player.saturation = 5;
    player.exhaustion = 0;
    player.air = player.maxAir || 300;
    player.onFire = 0;
    player.freeze = 0;
    player.dead = false;
    player.invulnerableTicks = 60; /* 重生保護 3 秒 */
    player.hurtTime = 0;
    clearEffects(player, { silent: true });
    emit(player, world, 'respawn', {
      x: player.x, y: player.y, z: player.z, usedBed: usedBed,
      toast: usedBed ? '你在床邊重生了' : '你重生了'
    });
    return { ok: true, x: player.x, y: player.y, z: player.z,
      usedBed: usedBed };
  }
  V.respawnPlayer = respawnPlayer;

  /* ===================================================== 飢餓系統 */

  /* 消耗度表（Java 版近似）：累積滿 4 扣 1 飽和度，無飽和度則扣飢餓 */
  var EXHAUSTION_ACTIONS = {
    sprint: { zh: '疾跑（每公尺）', value: 0.1 },
    walk: { zh: '行走（每公尺）', value: 0 },
    jump: { zh: '跳躍', value: 0.05 },
    sprintJump: { zh: '疾跑跳躍', value: 0.2 },
    swim: { zh: '游泳（每公尺）', value: 0.01 },
    swimSprint: { zh: '疾游（每公尺）', value: 0.01 },
    mine: { zh: '挖掘方塊', value: 0.005 },
    place: { zh: '放置方塊', value: 0 },
    attack: { zh: '攻擊命中', value: 0.1 },
    damage: { zh: '受到傷害', value: 0.1 },
    heal: { zh: '自然回復（每點生命）', value: 6 },
    regen: { zh: '自然回復（每點生命）', value: 6 },
    hungerEffect: { zh: '飢餓效果（每秒）', value: 0.1 },
    climb: { zh: '攀爬（每公尺）', value: 0.01 },
    fly: { zh: '飛行（每公尺）', value: 0 },
    fish: { zh: '釣魚收竿', value: 0.01 },
    craft: { zh: '合成物品', value: 0 },
    trade: { zh: '村民交易', value: 0 }
  };
  V.EXHAUSTION_ACTIONS = EXHAUSTION_ACTIONS;

  function addExhaustion(player, action, amount, opts) {
    opts = opts || {};
    if (!player || player.dead) return 0;
    var mode = GAME_MODES[player.mode] || GAME_MODES.survival;
    if (!mode.needsFood) return 0;
    var per = 0;
    if (isNum(action)) per = action;
    else if (EXHAUSTION_ACTIONS[action]) per = EXHAUSTION_ACTIONS[action].value;
    var multiplier = isNum(amount) ? amount : 1;
    var total = per * multiplier;
    if (total <= 0) return 0;
    player.exhaustion = (player.exhaustion || 0) + total;
    var drained = 0;
    while (player.exhaustion >= 4) {
      player.exhaustion -= 4;
      if (player.saturation > 0) {
        player.saturation = Math.max(0, player.saturation - 1);
        drained++;
      } else if (player.hunger > 0) {
        player.hunger = Math.max(0, player.hunger - 1);
        drained++;
        if (player.hunger <= 6) {
          emit(player, opts.world, 'hunger-low', {
            hunger: player.hunger,
            toast: player.hunger === 0 ? '你快餓死了，快吃東西！' :
              '你餓了，無法疾跑'
          });
        }
      }
    }
    return drained;
  }
  V.addExhaustion = addExhaustion;

  function canSprint(player) {
    if (!player || player.dead) return false;
    if (player.mode === 'creative' || player.mode === 'spectator') {
      return true;
    }
    return player.hunger > 6;
  }
  V.canSprint = canSprint;

  function feedPlayer(player, hunger, saturation) {
    if (!player) return { hunger: 0, saturation: 0 };
    player.hunger = clamp(player.hunger + numOr(hunger, 0), 0, 20);
    player.saturation = clamp(
      player.saturation + numOr(saturation, 0), 0, player.hunger);
    return { hunger: player.hunger, saturation: player.saturation };
  }
  V.feedPlayer = feedPlayer;

  /* ===================================================== 進食 */

  function canEat(player, itemId) {
    var def = foodDef(itemId);
    if (!def) return { ok: false, reason: '這不是食物' };
    if (!player || player.dead) return { ok: false, reason: '玩家已死亡' };
    if (player.mode === 'creative') return { ok: true, def: def };
    if (def.alwaysEdible || def.clearsEffects) return { ok: true, def: def };
    if (player.hunger >= 20) return { ok: false, reason: '肚子已經飽了' };
    return { ok: true, def: def };
  }
  V.canEat = canEat;

  /*
   * 吃下食物。opts: {world, rng, consume（預設有該物品才扣）,
   * fromInventory（true 時背包沒有就失敗）}
   */
  function eat(player, itemId, opts) {
    opts = opts || {};
    var check = canEat(player, itemId);
    if (!check.ok) return { ok: false, message: check.reason };
    var def = check.def;
    var rng = resolveRng(opts.rng, opts.world);
    if (opts.consume !== false && player.mode !== 'creative') {
      var removed = removeItem(player, itemId, 1);
      if (removed === 0 && opts.fromInventory) {
        return { ok: false, message: '背包裡沒有' + def.zh };
      }
    }
    var hungerBefore = player.hunger;
    feedPlayer(player, def.hunger, def.saturation);
    var appliedEffects = [];
    if (def.clearsEffects) {
      clearEffects(player, { silent: true });
    }
    if (def.clearsPoison) {
      removeEffect(player, 'poison');
    }
    var effects = def.effects || [];
    for (var i = 0; i < effects.length; i++) {
      var e = effects[i];
      var chance = isNum(e.chance) ? e.chance : 1;
      if (rng() < chance) {
        applyEffect(player, e.id, e.seconds, e.amplifier || 0,
          { world: opts.world });
        appliedEffects.push(e.id);
      }
    }
    if (def.randomEffect) {
      var pool = [
        { id: 'regeneration', seconds: 5 }, { id: 'night_vision', seconds: 5 },
        { id: 'jump_boost', seconds: 5 }, { id: 'poison', seconds: 4 },
        { id: 'weakness', seconds: 6 }, { id: 'blindness', seconds: 6 },
        { id: 'saturation', seconds: 1 }, { id: 'hunger', seconds: 7 }
      ];
      var chosen = pool[Math.floor(rng() * pool.length)];
      applyEffect(player, chosen.id, chosen.seconds, 0,
        { world: opts.world });
      appliedEffects.push(chosen.id);
    }
    var teleported = false;
    if (def.teleport) {
      /* 歌萊果：隨機傳送到附近（示意，不檢查落點安全性） */
      player.x += Math.floor(rng() * 17) - 8;
      player.z += Math.floor(rng() * 17) - 8;
      player.y += Math.floor(rng() * 9) - 4;
      teleported = true;
    }
    if (def.container && player.mode !== 'creative') {
      addItem(player, def.container, 1);
    }
    incStat(player, 'foodEaten', 1);
    emit(player, opts.world, 'eat', {
      item: itemId, zh: def.zh, hunger: player.hunger,
      effects: appliedEffects
    });
    checkAchievements(player, 'eat', {
      world: opts.world, item: itemId, hungerBefore: hungerBefore
    });
    return {
      ok: true, item: itemId, zh: def.zh,
      hunger: player.hunger, saturation: player.saturation,
      effects: appliedEffects, teleported: teleported,
      message: '吃下了' + def.zh
    };
  }
  V.eat = eat;

  /* 喝藥水/牛奶等飲品走同一入口，僅訊息不同 */
  function drink(player, itemId, opts) {
    var result = eat(player, itemId, opts);
    if (result.ok) result.message = '喝下了' + result.zh;
    return result;
  }
  V.drink = drink;

  /* ===================================================== 掉落傷害 */

  function applyFallDamage(player, fallDistance, opts) {
    opts = opts || {};
    if (!player || player.dead) return { applied: 0, ignored: true };
    if (player.fly || player.mode === 'creative' ||
        player.mode === 'spectator') {
      return { applied: 0, ignored: true, reason: 'flying' };
    }
    if (opts.world && !getGamerule(opts.world, 'fallDamage')) {
      return { applied: 0, ignored: true, reason: 'gamerule' };
    }
    if (hasEffect(player, 'slow_falling')) {
      return { applied: 0, ignored: true, reason: 'slow-falling' };
    }
    if (opts.inWater || opts.onHayBale || opts.onSlimeBlock ||
        opts.onBed) {
      return { applied: 0, ignored: true, reason: 'soft-landing' };
    }
    var jumpBoost = getEffect(player, 'jump_boost');
    var safe = 3 + (jumpBoost ? jumpBoost.amplifier + 1 : 0);
    var damage = Math.floor(numOr(fallDistance, 0) - safe);
    if (opts.onHoneyBlock) damage = Math.floor(damage * 0.2);
    if (damage <= 0) return { applied: 0, ignored: true, reason: 'safe' };
    incStat(player, 'fallDistanceTotal', fallDistance);
    var result = damagePlayer(player, damage, 'fall', opts);
    result.fallDistance = fallDistance;
    if (!result.died && fallDistance >= 10) {
      checkAchievements(player, 'fall_survive', {
        world: opts.world, fallDistance: fallDistance
      });
    }
    return result;
  }
  V.applyFallDamage = applyFallDamage;

  /* 落地事件包裝：物理模組在著地時呼叫，傳入墜落距離或落地速度 */
  function onPlayerLand(player, landing, opts) {
    opts = opts || {};
    landing = landing || {};
    var distance = numOr(landing.fallDistance,
      isNum(landing.vy) ? Math.pow(Math.abs(landing.vy), 2) / (2 * 32) : 0);
    player.onGround = true;
    if (distance > 0) {
      incStat(player, 'distanceFallen', distance);
    }
    return applyFallDamage(player, distance, Object.assign({}, opts, {
      inWater: landing.inWater, onHayBale: landing.onHayBale,
      onSlimeBlock: landing.onSlimeBlock, onBed: landing.onBed,
      onHoneyBlock: landing.onHoneyBlock
    }));
  }
  V.onPlayerLand = onPlayerLand;

  /* ===================================================== 環境傷害 */

  function blockAtPlayer(player, world, dy) {
    return worldGetBlock(world, player.x, player.y + dy, player.z);
  }

  function playerInWater(player, world, opts) {
    if (opts && opts.inWater !== undefined) return !!opts.inWater;
    if (!world) return false;
    var water = blockId('water');
    return blockAtPlayer(player, world, 0.2) === water ||
      blockAtPlayer(player, world, 1.0) === water;
  }

  function playerHeadInWater(player, world, opts) {
    if (opts && opts.headInWater !== undefined) return !!opts.headInWater;
    if (!world) return false;
    return blockAtPlayer(player, world, player.eyeHeight || 1.62) ===
      blockId('water');
  }

  /*
   * 每幀環境結算：空氣/溺水、火焰、凍結、虛空、接觸傷害、
   * 自然回復、飢餓傷害、無敵幀遞減、遊玩時間。
   * opts 可覆寫感測結果（inWater/headInWater/inLava/inPowderSnow/
   * raining/onMagma...），方便物理模組或測試注入。
   */
  function tickEnvironment(player, world, dt, opts) {
    opts = opts || {};
    dt = clamp(numOr(dt, 0.05), 0, 1);
    var events = [];
    if (!player || player.dead) return events;
    var difficulty = difficultyOf(world, player);
    var survivalLike = player.mode === 'survival' ||
      player.mode === 'adventure';

    if (player.invulnerableTicks > 0) {
      player.invulnerableTicks = Math.max(0,
        player.invulnerableTicks - dt * 20);
      if (player.invulnerableTicks === 0) player.lastDamageAmount = 0;
    }
    if (player.hurtTime > 0) {
      player.hurtTime = Math.max(0, player.hurtTime - dt);
    }
    incStat(player, 'playTime', dt, { silent: true });

    var inWater = playerInWater(player, world, opts);
    var headInWater = playerHeadInWater(player, world, opts);
    player._inWater = inWater;
    player._headInWater = headInWater;

    /* --- 空氣與溺水 --- */
    if (survivalLike && headInWater &&
        !hasEffect(player, 'water_breathing') &&
        !hasEffect(player, 'conduit_power')) {
      var respiration = totalEnchantLevel(player, 'respiration');
      /* 水下呼吸附魔：每級延長約 15 秒（示意換算為消耗率） */
      var drainRate = 20 / (1 + respiration);
      player.air = Math.max(-20, (player.air || 0) - dt * drainRate);
      if (player.air <= -20) {
        player.air = 0;
        if (!world || getGamerule(world, 'drowningDamage')) {
          var drown = damagePlayer(player, 2, 'drown',
            { world: world, bypassInvuln: false });
          events.push({ type: 'drown', applied: drown.applied });
          if (drown.died) return events;
        }
      }
    } else {
      player.air = Math.min(player.maxAir || 300,
        (player.air || 0) + dt * 20 * 4);
    }

    /* --- 熔岩與火焰 --- */
    var inLava = opts.inLava !== undefined ? !!opts.inLava :
      (world && (blockAtPlayer(player, world, 0.2) === blockId('lava') ||
        blockAtPlayer(player, world, 1.0) === blockId('lava')));
    if (inLava && survivalLike) {
      player.onFire = Math.max(player.onFire || 0, 15);
      player.fireTimer = (player.fireTimer || 0) + dt;
      if (player.fireTimer >= 0.5) {
        player.fireTimer = 0;
        var lavaHit = damagePlayer(player, 4, 'lava', { world: world });
        events.push({ type: 'lava', applied: lavaHit.applied });
        if (lavaHit.died) return events;
      }
    } else if (inWater || opts.raining) {
      if (player.onFire > 0) {
        player.onFire = 0;
        events.push({ type: 'extinguished' });
        emit(player, world, 'extinguish', {});
      }
    }

    if (player.onFire > 0 && survivalLike) {
      player.onFire = Math.max(0, player.onFire - dt);
      if (!world || getGamerule(world, 'fireDamage')) {
        player.fireTickTimer = (player.fireTickTimer || 0) + dt;
        if (player.fireTickTimer >= 1) {
          player.fireTickTimer = 0;
          var fireHit = damagePlayer(player, 1, 'on_fire',
            { world: world });
          events.push({ type: 'fire', applied: fireHit.applied });
          if (fireHit.died) return events;
        }
      }
    }

    /* --- 細雪凍結（lite：以 opts 或方塊名稱感測） --- */
    var inPowderSnow = !!opts.inPowderSnow;
    if (!inPowderSnow && world) {
      var feetDef = blockDef(blockAtPlayer(player, world, 0.2));
      if (feetDef && /powder_snow|細雪/.test(
          (feetDef.key || '') + (feetDef.zh || ''))) {
        inPowderSnow = true;
      }
    }
    var leatherBoots = false;
    var armor = armorSlots(player);
    if (armor[3] && /leather|皮革/.test(itemKeyText(armor[3]))) {
      leatherBoots = true;
    }
    if (inPowderSnow && survivalLike && !leatherBoots &&
        !hasEffect(player, 'fire_resistance')) {
      player.freeze = clamp((player.freeze || 0) + dt * 20, 0, 140);
      if (player.freeze >= 140) {
        player.freezeTimer = (player.freezeTimer || 0) + dt;
        if (player.freezeTimer >= 2) {
          player.freezeTimer = 0;
          var freezeHit = damagePlayer(player, 1, 'freeze',
            { world: world });
          events.push({ type: 'freeze', applied: freezeHit.applied });
          if (freezeHit.died) return events;
        }
      }
    } else if (player.freeze > 0) {
      player.freeze = clamp(player.freeze - dt * 20 *
        (inLava || player.onFire > 0 ? 4 : 1), 0, 140);
    }

    /* --- 接觸傷害：仙人掌 / 岩漿塊 / 營火 --- */
    if (survivalLike && world && !inLava) {
      var contact = contactDamageSource(player, world, opts);
      if (contact) {
        player.contactTimer = (player.contactTimer || 0) + dt;
        if (player.contactTimer >= 0.5) {
          player.contactTimer = 0;
          var contactHit = damagePlayer(player, 1, contact,
            { world: world });
          events.push({ type: 'contact', source: contact,
            applied: contactHit.applied });
          if (contactHit.died) return events;
        }
      } else {
        player.contactTimer = 0;
      }
    }

    /* --- 虛空 --- */
    if (player.y < -16 && player.mode !== 'spectator') {
      player.voidTimer = (player.voidTimer || 0) + dt;
      if (player.voidTimer >= 0.5) {
        player.voidTimer = 0;
        var voidHit = damagePlayer(player, 4, 'void', { world: world });
        events.push({ type: 'void', applied: voidHit.applied });
        if (voidHit.died) return events;
      }
    } else {
      player.voidTimer = 0;
    }

    /* --- 自然回復與飢餓傷害 --- */
    if (survivalLike) {
      var naturalRegen = !world ||
        getGamerule(world, 'naturalRegeneration');
      if (naturalRegen && player.hunger >= 18 &&
          player.health < effectiveMaxHealth(player)) {
        player.regenTimer = (player.regenTimer || 0) + dt;
        var interval = player.hunger >= 20 && player.saturation > 0 ?
          0.5 : 4;
        if (player.regenTimer >= interval) {
          player.regenTimer = 0;
          var healAmount = interval === 0.5 ?
            Math.min(player.saturation, 1) / 6 + 1 / 6 : 1;
          healAmount = Math.min(1, healAmount + 0.83);
          var healed = healPlayer(player, healAmount, { world: world });
          if (healed.healed > 0) {
            addExhaustion(player, 'heal', healed.healed,
              { silent: true });
            events.push({ type: 'regen', healed: healed.healed });
          }
        }
      } else {
        player.regenTimer = 0;
      }

      if (player.hunger <= 0 && DIFFICULTIES[difficulty].hungerDrain) {
        player.starveTimer = (player.starveTimer || 0) + dt;
        if (player.starveTimer >= 4) {
          player.starveTimer = 0;
          var floor = DIFFICULTIES[difficulty].starveFloor;
          if (player.health > floor) {
            var starveHit = damagePlayer(player, 1, 'starve',
              { world: world });
            events.push({ type: 'starve', applied: starveHit.applied });
            if (starveHit.died) return events;
          }
        }
      } else {
        player.starveTimer = 0;
      }

      /* 和平模式：飢餓不減、緩慢回復 */
      if (difficulty === 'peaceful') {
        player.hunger = 20;
        if (player.health < effectiveMaxHealth(player)) {
          player.peacefulTimer = (player.peacefulTimer || 0) + dt;
          if (player.peacefulTimer >= 0.5) {
            player.peacefulTimer = 0;
            healPlayer(player, 1, { world: world });
          }
        }
      }
    }
    return events;
  }
  V.tickEnvironment = tickEnvironment;

  function contactDamageSource(player, world, opts) {
    if (opts.onCactus) return 'cactus';
    if (opts.onMagma) return 'magma';
    if (opts.onCampfire) return 'campfire';
    if (!world || typeof world.getBlock !== 'function') return null;
    var cactus = blockId('cactus');
    var magma = blockId('magma');
    var campfire = blockId('campfire');
    var half = (player.width || 0.6) / 2;
    var xs = [player.x - half, player.x, player.x + half];
    var zs = [player.z - half, player.z, player.z + half];
    var ys = [player.y + 0.1, player.y + 0.9, player.y - 0.1];
    for (var yi = 0; yi < ys.length; yi++) {
      for (var xi = 0; xi < xs.length; xi++) {
        for (var zi = 0; zi < zs.length; zi++) {
          var id = worldGetBlock(world, xs[xi], ys[yi], zs[zi]);
          if (id === cactus) return 'cactus';
          if (id === campfire && yi < 2) return 'campfire';
          if (id === magma && yi === 2 &&
              !hasEffect(player, 'fire_resistance')) {
            var boots = armorSlots(player)[3];
            if (boots && enchantLevel(boots, 'frost_walker') > 0) {
              continue;
            }
            return 'magma';
          }
        }
      }
    }
    return null;
  }
  V.contactDamageSource = contactDamageSource;

  /* ignitePlayer：被火焰/熔岩/閃電點燃 */
  function ignitePlayer(player, seconds, world) {
    if (!player || player.dead || isInvulnerable(player)) return false;
    if (hasEffect(player, 'fire_resistance')) return false;
    player.onFire = Math.max(player.onFire || 0, numOr(seconds, 5));
    emit(player, world, 'ignite', { seconds: player.onFire });
    return true;
  }
  V.ignitePlayer = ignitePlayer;

  function extinguishPlayer(player, world) {
    if (!player || !(player.onFire > 0)) return false;
    player.onFire = 0;
    emit(player, world, 'extinguish', {});
    return true;
  }
  V.extinguishPlayer = extinguishPlayer;

  /* ===================================================== 經驗值 */

  /* Java 版公式：達到某等級所需的總經驗 */
  function xpForLevel(level) {
    level = Math.max(0, Math.floor(numOr(level, 0)));
    if (level <= 16) return level * level + 6 * level;
    if (level <= 31) {
      return Math.floor(2.5 * level * level - 40.5 * level + 360);
    }
    return Math.floor(4.5 * level * level - 162.5 * level + 2220);
  }
  V.xpForLevel = xpForLevel;

  function xpToNextLevel(level) {
    level = Math.max(0, Math.floor(numOr(level, 0)));
    return xpForLevel(level + 1) - xpForLevel(level);
  }
  V.xpToNextLevel = xpToNextLevel;

  function levelForXp(xp) {
    xp = Math.max(0, Math.floor(numOr(xp, 0)));
    var lo = 0;
    var hi = 1;
    while (xpForLevel(hi) <= xp) {
      lo = hi;
      hi *= 2;
      if (hi > 100000) break;
    }
    while (lo + 1 < hi) {
      var mid = Math.floor((lo + hi) / 2);
      if (xpForLevel(mid) <= xp) lo = mid;
      else hi = mid;
    }
    return lo;
  }
  V.levelForXp = levelForXp;

  function xpProgress(player) {
    var level = levelForXp(player.xp);
    var base = xpForLevel(level);
    var next = xpForLevel(level + 1);
    return {
      level: level,
      intoLevel: player.xp - base,
      needed: next - base,
      fraction: next > base ? (player.xp - base) / (next - base) : 0
    };
  }
  V.xpProgress = xpProgress;

  function addXp(player, amount, opts) {
    opts = opts || {};
    amount = Math.floor(numOr(amount, 0));
    if (!player || amount === 0) {
      return { xp: player ? player.xp : 0, level: player ? player.level : 0,
        levelsGained: 0 };
    }
    var beforeLevel = levelForXp(player.xp);
    player.xp = Math.max(0, player.xp + amount);
    player.level = levelForXp(player.xp);
    var gained = player.level - beforeLevel;
    if (amount > 0) incStat(player, 'xpGained', amount, { silent: true });
    if (gained > 0) {
      emit(player, opts.world, 'level-up', {
        level: player.level, levelsGained: gained,
        toast: '升級！你現在是 ' + player.level + ' 級',
        icon: 'experience_bottle'
      });
      checkAchievements(player, 'level_up', {
        world: opts.world, level: player.level
      });
    } else if (amount > 0 && !opts.silent) {
      emit(player, opts.world, 'xp', { amount: amount, xp: player.xp });
    }
    return { xp: player.xp, level: player.level, levelsGained: gained };
  }
  V.addXp = addXp;

  function setXp(player, totalXp, opts) {
    opts = opts || {};
    player.xp = Math.max(0, Math.floor(numOr(totalXp, 0)));
    player.level = levelForXp(player.xp);
    emit(player, opts.world, 'xp-set', { xp: player.xp, level: player.level });
    return { xp: player.xp, level: player.level };
  }
  V.setXp = setXp;

  function setLevel(player, level, opts) {
    var progress = xpProgress(player).fraction;
    level = Math.max(0, Math.floor(numOr(level, 0)));
    var total = xpForLevel(level) +
      Math.floor(progress * xpToNextLevel(level));
    return setXp(player, total, opts);
  }
  V.setLevel = setLevel;

  /* 附魔扣等級：保留當前等級內的進度比例（Java 版行為） */
  function spendLevels(player, levels, opts) {
    opts = opts || {};
    levels = Math.max(0, Math.floor(numOr(levels, 0)));
    if (player.mode === 'creative' && !opts.force) {
      return { ok: true, level: player.level, spent: 0, creative: true };
    }
    if (player.level < levels) {
      return { ok: false, level: player.level,
        message: '經驗等級不足（需要 ' + levels + ' 級）' };
    }
    var fraction = xpProgress(player).fraction;
    var newLevel = player.level - levels;
    player.xp = xpForLevel(newLevel) +
      Math.floor(fraction * xpToNextLevel(newLevel));
    player.level = newLevel;
    emit(player, opts.world, 'xp-spent', {
      levels: levels, level: newLevel
    });
    return { ok: true, level: newLevel, spent: levels };
  }
  V.spendLevels = spendLevels;

  /* 附魔台三個選項的等級需求（書架 0-15，示意公式） */
  function enchantOptions(player, bookshelves, rng) {
    var shelves = clamp(intOr(bookshelves, 0), 0, 15);
    var rand = resolveRng(rng, null);
    var base = Math.floor(rand() * 8) + 1 + Math.floor(shelves / 2) +
      Math.floor(rand() * (shelves + 1));
    var options = [
      Math.max(1, Math.floor(base / 3)),
      Math.max(1, Math.floor(base * 2 / 3) + 1),
      Math.max(base, shelves * 2)
    ];
    return options.map(function (requirement, index) {
      return {
        slot: index,
        levelRequirement: requirement,
        levelsCost: index + 1,
        lapisCost: index + 1,
        affordable: !player || player.level >= requirement ||
          player.mode === 'creative'
      };
    });
  }
  V.enchantOptions = enchantOptions;

  function applyEnchantCost(player, option, opts) {
    opts = opts || {};
    if (!option) return { ok: false, message: '無效的附魔選項' };
    if (player.mode !== 'creative' &&
        player.level < option.levelRequirement) {
      return { ok: false,
        message: '需要 ' + option.levelRequirement + ' 級才能附魔' };
    }
    if (player.mode !== 'creative' && opts.requireLapis !== false) {
      var lapis = countItem(player, 'lapis_lazuli');
      if (lapis < option.lapisCost) {
        return { ok: false,
          message: '青金石不足（需要 ' + option.lapisCost + ' 個）' };
      }
      removeItem(player, 'lapis_lazuli', option.lapisCost);
    }
    var spent = spendLevels(player, option.levelsCost, opts);
    if (!spent.ok) return spent;
    incStat(player, 'itemsEnchanted', 1);
    checkAchievements(player, 'enchant', { world: opts.world });
    return { ok: true, level: player.level,
      message: '附魔完成，剩餘 ' + player.level + ' 級' };
  }
  V.applyEnchantCost = applyEnchantCost;

  /* 各來源經驗值參考表（供 mobs/挖掘模組查詢） */
  var XP_SOURCES = {
    coal_ore: [0, 2], diamond_ore: [3, 7], emerald_ore: [3, 7],
    lapis_ore: [2, 5], redstone_ore: [1, 5], nether_quartz_ore: [2, 5],
    spawner: [15, 43], furnace_smelt: [0, 1], breeding: [1, 7],
    fishing: [1, 6], trading: [3, 6], bottle_o_enchanting: [3, 11],
    zombie: 5, skeleton: 5, creeper: 5, spider: 5, enderman: 5,
    blaze: 10, witch: 5, slime: 1, animal: [1, 3],
    ender_dragon_first: 12000, ender_dragon: 500, wither_boss: 50,
    elder_guardian: 10, ravager: 20, evoker: 10
  };
  V.XP_SOURCES = XP_SOURCES;

  function xpFromSource(source, rng) {
    var entry = XP_SOURCES[source];
    if (entry === undefined) return 0;
    if (Array.isArray(entry)) {
      var rand = resolveRng(rng, null);
      return entry[0] + Math.floor(rand() * (entry[1] - entry[0] + 1));
    }
    return entry;
  }
  V.xpFromSource = xpFromSource;

  /* 死亡掉落經驗：等級 * 7，上限 100 */
  function deathXpDrop(player) {
    return Math.min((player ? player.level : 0) * 7, 100);
  }
  V.deathXpDrop = deathXpDrop;

  /* ===================================================== 經驗球 */

  var XP_ORB_DENOMINATIONS = [2477, 1237, 617, 307, 149, 73, 37, 17, 7, 3, 1];

  function createXpOrb(x, y, z, value, opts) {
    opts = opts || {};
    var rng = resolveRng(opts.rng, null);
    return {
      type: 'xp_orb',
      x: numOr(x, 0), y: numOr(y, 0), z: numOr(z, 0),
      vx: (rng() - 0.5) * 0.2,
      vy: rng() * 0.2 + 0.1,
      vz: (rng() - 0.5) * 0.2,
      value: Math.max(1, Math.floor(numOr(value, 1))),
      age: 0,
      pickupDelay: numOr(opts.pickupDelay, 0.5),
      merged: false
    };
  }
  V.createXpOrb = createXpOrb;

  /* 把總經驗拆成原版面額的經驗球 */
  function splitXpOrbs(x, y, z, total, opts) {
    var orbs = [];
    var remaining = Math.max(0, Math.floor(numOr(total, 0)));
    while (remaining > 0) {
      var denom = 1;
      for (var i = 0; i < XP_ORB_DENOMINATIONS.length; i++) {
        if (XP_ORB_DENOMINATIONS[i] <= remaining) {
          denom = XP_ORB_DENOMINATIONS[i];
          break;
        }
      }
      orbs.push(createXpOrb(x, y, z, denom, opts));
      remaining -= denom;
    }
    return orbs;
  }
  V.splitXpOrbs = splitXpOrbs;

  function orbSizeTier(value) {
    var thresholds = [1, 3, 7, 17, 37, 73, 149, 307, 617, 1237, 2477];
    var tier = 0;
    for (var i = 0; i < thresholds.length; i++) {
      if (value >= thresholds[i]) tier = i;
    }
    return tier;
  }
  V.xpOrbSizeTier = orbSizeTier;

  /*
   * 經驗球物理 lite：重力、摩擦、8 格內磁吸玩家、1.2 格內拾取、
   * 鄰近同面額合併、5 分鐘消失。回傳 {collected, xpGained, remaining}
   * orbs 陣列會被就地修改（移除已拾取/消失者）。
   */
  function tickXpOrbs(orbs, player, dt, world) {
    dt = clamp(numOr(dt, 0.05), 0, 1);
    var collected = 0;
    var xpGained = 0;
    if (!Array.isArray(orbs)) return { collected: 0, xpGained: 0 };
    for (var i = orbs.length - 1; i >= 0; i--) {
      var orb = orbs[i];
      if (!orb || orb.merged) {
        orbs.splice(i, 1);
        continue;
      }
      orb.age += dt;
      if (orb.pickupDelay > 0) orb.pickupDelay -= dt;
      if (orb.age > 300) {
        orbs.splice(i, 1);
        continue;
      }
      var dx = player ? player.x - orb.x : 0;
      var dy = player ? (player.y + 0.9) - orb.y : 0;
      var dz = player ? player.z - orb.z : 0;
      var distSq = dx * dx + dy * dy + dz * dz;
      var dist = Math.sqrt(distSq);
      var magnetized = false;
      if (player && !player.dead && orb.pickupDelay <= 0) {
        if (dist < 1.2) {
          addXp(player, orb.value, { world: world, silent: true });
          xpGained += orb.value;
          collected++;
          incStat(player, 'xpOrbsCollected', 1, { silent: true });
          emit(player, world, 'xp-orb', { value: orb.value });
          orbs.splice(i, 1);
          continue;
        }
        if (dist < 8 && dist > 0.001) {
          magnetized = true;
          var pull = (1 - dist / 8) * 16 * dt;
          orb.vx += (dx / dist) * pull;
          orb.vy += (dy / dist) * pull;
          orb.vz += (dz / dist) * pull;
        }
      }
      /* 磁吸中大幅降低重力，讓經驗球能飛向玩家 */
      orb.vy -= 9.8 * 0.6 * dt * (magnetized ? 0.15 : 1);
      orb.vy = Math.max(orb.vy, -8);
      var friction = Math.pow(0.98, dt * 20);
      orb.vx *= friction;
      orb.vz *= friction;
      orb.x += orb.vx * dt;
      orb.y += orb.vy * dt;
      orb.z += orb.vz * dt;
      /* 簡易落地：有 world.getBlock 時停在實心方塊上 */
      if (world && typeof world.getBlock === 'function') {
        var below = worldGetBlock(world, orb.x, orb.y - 0.1, orb.z);
        if (below !== 0 && below !== blockId('water') &&
            below !== blockId('lava')) {
          orb.y = Math.floor(orb.y - 0.1) + 1.1;
          orb.vy = 0;
          orb.vx *= 0.8;
          orb.vz *= 0.8;
        }
      }
    }
    /* 合併鄰近經驗球，控制實體數量 */
    if (orbs.length > 40) {
      for (var a = 0; a < orbs.length; a++) {
        for (var b = a + 1; b < orbs.length; b++) {
          var o1 = orbs[a];
          var o2 = orbs[b];
          var ddx = o1.x - o2.x;
          var ddy = o1.y - o2.y;
          var ddz = o1.z - o2.z;
          if (ddx * ddx + ddy * ddy + ddz * ddz < 1) {
            o1.value += o2.value;
            o2.merged = true;
          }
        }
      }
      for (var k = orbs.length - 1; k >= 0; k--) {
        if (orbs[k].merged) orbs.splice(k, 1);
      }
    }
    return { collected: collected, xpGained: xpGained,
      remaining: orbs.length };
  }
  V.tickXpOrbs = tickXpOrbs;

  /* ===================================================== 狀態效果 */

  /*
   * category: beneficial/harmful/neutral；color 為粒子顏色（示意）；
   * tickSeconds(amplifier) 回傳週期性結算間隔（無則 null）；
   * instant 為立即結算型（飽和/立即傷害/立即治療）。
   */
  var EFFECTS = {
    speed: { zh: '速度', category: 'beneficial', color: '#7cafc6',
      defaultSeconds: 180, desc: '移動速度 +20%/級' },
    slowness: { zh: '緩慢', category: 'harmful', color: '#5a6c81',
      defaultSeconds: 90, desc: '移動速度 -15%/級' },
    haste: { zh: '挖掘加速', category: 'beneficial', color: '#d9c043',
      defaultSeconds: 180, desc: '挖掘速度 +20%/級' },
    mining_fatigue: { zh: '挖掘疲勞', category: 'harmful', color: '#4a4217',
      defaultSeconds: 90, desc: '挖掘速度大幅降低' },
    strength: { zh: '力量', category: 'beneficial', color: '#932423',
      defaultSeconds: 180, desc: '近戰傷害 +3/級' },
    weakness: { zh: '虛弱', category: 'harmful', color: '#484d48',
      defaultSeconds: 90, desc: '近戰傷害 -4/級' },
    regeneration: { zh: '生命恢復', category: 'beneficial', color: '#cd5cab',
      defaultSeconds: 45, desc: '持續回復生命', periodic: 'heal' },
    poison: { zh: '中毒', category: 'harmful', color: '#4e9331',
      defaultSeconds: 45, desc: '持續扣血但不會致死', periodic: 'poison' },
    wither: { zh: '凋零', category: 'harmful', color: '#352a27',
      defaultSeconds: 40, desc: '持續扣血且可致死', periodic: 'wither' },
    fire_resistance: { zh: '抗火', category: 'beneficial', color: '#e49a3a',
      defaultSeconds: 180, desc: '免疫火焰與熔岩傷害' },
    water_breathing: { zh: '水下呼吸', category: 'beneficial',
      color: '#2e5299', defaultSeconds: 180, desc: '水下不消耗空氣' },
    night_vision: { zh: '夜視', category: 'beneficial', color: '#1f1fa1',
      defaultSeconds: 180, desc: '黑暗中看得一清二楚' },
    invisibility: { zh: '隱形', category: 'beneficial', color: '#7f8392',
      defaultSeconds: 180, desc: '身體變得看不見' },
    jump_boost: { zh: '跳躍提升', category: 'beneficial', color: '#22ff4c',
      defaultSeconds: 180, desc: '跳得更高，摔落更安全' },
    slow_falling: { zh: '緩降', category: 'beneficial', color: '#f3cfb9',
      defaultSeconds: 90, desc: '緩緩落下且免疫摔落傷害' },
    levitation: { zh: '漂浮', category: 'harmful', color: '#ceffff',
      defaultSeconds: 10, desc: '不受控制地向上漂浮' },
    glowing: { zh: '發光', category: 'neutral', color: '#94a061',
      defaultSeconds: 60, desc: '輪廓發光，隔牆可見' },
    absorption: { zh: '傷害吸收', category: 'beneficial', color: '#2552a5',
      defaultSeconds: 120, desc: '獲得額外的吸收之心' },
    health_boost: { zh: '生命提升', category: 'beneficial', color: '#f87d23',
      defaultSeconds: 120, desc: '最大生命 +4/級' },
    hunger: { zh: '飢餓', category: 'harmful', color: '#587653',
      defaultSeconds: 30, desc: '消耗度快速累積', periodic: 'hunger' },
    nausea: { zh: '反胃', category: 'harmful', color: '#551d4a',
      defaultSeconds: 15, desc: '畫面扭曲晃動' },
    blindness: { zh: '失明', category: 'harmful', color: '#1f1f23',
      defaultSeconds: 10, desc: '視野被濃霧遮蔽' },
    darkness: { zh: '黑暗', category: 'harmful', color: '#292721',
      defaultSeconds: 15, desc: '視野周期性變暗' },
    luck: { zh: '幸運', category: 'beneficial', color: '#339900',
      defaultSeconds: 300, desc: '釣魚與戰利品運氣提升' },
    bad_luck: { zh: '厄運', category: 'harmful', color: '#c0a44d',
      defaultSeconds: 300, desc: '釣魚與戰利品運氣降低' },
    resistance: { zh: '抗性提升', category: 'beneficial', color: '#99453a',
      defaultSeconds: 180, desc: '受到的傷害 -20%/級' },
    conduit_power: { zh: '潮湧能量', category: 'beneficial', color: '#1dc2d1',
      defaultSeconds: 60, desc: '水下呼吸、夜視與挖掘加速' },
    dolphins_grace: { zh: '海豚的恩惠', category: 'beneficial',
      color: '#88a3be', defaultSeconds: 10, desc: '游泳速度大幅提升' },
    hero_of_the_village: { zh: '村莊英雄', category: 'beneficial',
      color: '#44ff44', defaultSeconds: 2400, desc: '村民交易折扣' },
    bad_omen: { zh: '不祥之兆', category: 'neutral', color: '#0b6138',
      defaultSeconds: 6000, desc: '進入村莊將觸發襲擊' },
    saturation: { zh: '飽和', category: 'beneficial', color: '#f82423',
      defaultSeconds: 1, desc: '立即回復飢餓與飽和度', instant: true },
    instant_health: { zh: '立即治療', category: 'beneficial', color: '#f82423',
      defaultSeconds: 1, desc: '立即回復生命', instant: true },
    instant_damage: { zh: '立即傷害', category: 'harmful', color: '#430a09',
      defaultSeconds: 1, desc: '立即受到魔法傷害', instant: true }
  };
  V.EFFECTS = EFFECTS;

  var ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII',
    'IX', 'X'];

  function effectDisplayName(id, amplifier) {
    var def = EFFECTS[id];
    var base = def ? def.zh : id;
    var amp = intOr(amplifier, 0);
    if (amp > 0) {
      base += ' ' + (ROMAN[amp + 1] || String(amp + 1));
    }
    return base;
  }
  V.effectDisplayName = effectDisplayName;

  function getEffect(player, id) {
    if (!player || !player.effects) return null;
    var e = player.effects[id];
    return e && e.remaining > 0 ? e : null;
  }
  V.getEffect = getEffect;

  function hasEffect(player, id) {
    return !!getEffect(player, id);
  }
  V.hasEffect = hasEffect;

  /*
   * 施加效果。合併規則：更高級數取代；同級取較長剩餘；
   * 低級但更久者存為 ambient 備援（簡化：直接忽略低級）。
   * seconds 為 Infinity 表示無限（信標/指令）。
   */
  function applyEffect(player, id, seconds, amplifier, opts) {
    opts = opts || {};
    var def = EFFECTS[id];
    if (!player || !def) {
      return { ok: false, message: '未知的效果：' + id };
    }
    if (player.dead && !opts.force) {
      return { ok: false, message: '玩家已死亡' };
    }
    amplifier = clamp(intOr(amplifier, 0), 0, 255);
    var duration = seconds === Infinity ? Infinity :
      numOr(seconds, def.defaultSeconds);
    if (duration <= 0) return removeEffect(player, id, opts);

    if (def.instant) {
      return applyInstantEffect(player, id, amplifier, opts);
    }

    if (!player.effects) player.effects = {};
    var existing = player.effects[id];
    var replaced = false;
    if (existing && existing.remaining > 0) {
      if (amplifier < existing.amplifier) {
        return { ok: true, applied: false, reason: 'weaker',
          effect: existing };
      }
      if (amplifier === existing.amplifier &&
          duration <= existing.remaining) {
        return { ok: true, applied: false, reason: 'shorter',
          effect: existing };
      }
      replaced = true;
    }
    var effect = {
      id: id,
      remaining: duration,
      duration: duration,
      amplifier: amplifier,
      tickTimer: 0,
      source: opts.source || null
    };
    player.effects[id] = effect;

    if (id === 'absorption') {
      player.absorption = Math.max(player.absorption || 0,
        (amplifier + 1) * 4);
    }
    if (id === 'health_boost') {
      /* 最大生命提升不直接補血；結束時在 tickEffects 夾回 */
    }
    if (!opts.silent) {
      emit(player, opts.world, 'effect-applied', {
        id: id, zh: effectDisplayName(id, amplifier),
        seconds: duration, amplifier: amplifier,
        toast: '獲得效果：' + effectDisplayName(id, amplifier)
      });
    }
    return { ok: true, applied: true, replaced: replaced, effect: effect };
  }
  V.applyEffect = applyEffect;

  function applyInstantEffect(player, id, amplifier, opts) {
    if (id === 'saturation') {
      feedPlayer(player, amplifier + 1, (amplifier + 1) * 2);
      return { ok: true, applied: true, instant: true };
    }
    if (id === 'instant_health') {
      var healed = healPlayer(player, 4 * Math.pow(2, amplifier), opts);
      return { ok: true, applied: true, instant: true,
        healed: healed.healed };
    }
    if (id === 'instant_damage') {
      var hit = damagePlayer(player, 6 * Math.pow(2, amplifier), 'magic',
        { world: opts.world });
      return { ok: true, applied: true, instant: true,
        damage: hit.applied, died: hit.died };
    }
    return { ok: false, message: '未知立即效果' };
  }

  function removeEffect(player, id, opts) {
    opts = opts || {};
    if (!player || !player.effects || !player.effects[id]) {
      return { ok: false, removed: false };
    }
    delete player.effects[id];
    if (id === 'absorption') player.absorption = 0;
    if (id === 'health_boost') {
      player.health = Math.min(player.health, effectiveMaxHealth(player));
    }
    if (!opts.silent) {
      emit(player, opts.world, 'effect-removed', { id: id });
    }
    return { ok: true, removed: true };
  }
  V.removeEffect = removeEffect;

  function clearEffects(player, opts) {
    opts = opts || {};
    if (!player) return { ok: true, cleared: 0 };
    var count = player.effects ? Object.keys(player.effects).length : 0;
    player.effects = {};
    player.absorption = 0;
    player.health = Math.min(player.health, numOr(player.maxHealth, 20));
    if (!opts.silent && count > 0) {
      emit(player, opts.world, 'effects-cleared', { cleared: count });
    }
    return { ok: true, cleared: count };
  }
  V.clearEffects = clearEffects;

  function listEffects(player) {
    var out = [];
    if (!player || !player.effects) return out;
    for (var id in player.effects) {
      var e = player.effects[id];
      if (!e || e.remaining <= 0) continue;
      var def = EFFECTS[id] || {};
      out.push({
        id: id,
        zh: effectDisplayName(id, e.amplifier),
        amplifier: e.amplifier,
        remaining: e.remaining,
        category: def.category || 'neutral',
        color: def.color || '#ffffff',
        desc: def.desc || ''
      });
    }
    out.sort(function (a, b) { return a.remaining - b.remaining; });
    return out;
  }
  V.listEffects = listEffects;

  /* 週期結算間隔（秒）：再生/中毒 50>>級 ticks，凋零 40>>級 ticks */
  function effectTickInterval(id, amplifier) {
    var amp = clamp(intOr(amplifier, 0), 0, 10);
    if (id === 'regeneration' || id === 'poison') {
      return Math.max(1, 50 >> amp) / 20;
    }
    if (id === 'wither') return Math.max(1, 40 >> amp) / 20;
    if (id === 'hunger') return 1;
    return null;
  }

  function tickEffects(player, dt, world) {
    var events = [];
    if (!player || player.dead || !player.effects) return events;
    dt = clamp(numOr(dt, 0.05), 0, 1);
    var ids = Object.keys(player.effects);
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i];
      var effect = player.effects[id];
      if (!effect) continue;
      if (effect.remaining !== Infinity) {
        effect.remaining -= dt;
      }
      var interval = effectTickInterval(id, effect.amplifier);
      if (interval !== null) {
        effect.tickTimer = (effect.tickTimer || 0) + dt;
        while (effect.tickTimer >= interval && !player.dead) {
          effect.tickTimer -= interval;
          var ev = applyPeriodicEffect(player, id, effect, world);
          if (ev) events.push(ev);
        }
      }
      if (id === 'levitation' && !player.dead) {
        var lift = 0.9 * (effect.amplifier + 1);
        player.vy = Math.min(numOr(player.vy, 0) + lift * dt * 4,
          lift);
        player.onGround = false;
      }
      if (id === 'slow_falling' && !player.dead &&
          numOr(player.vy, 0) < -0.125 * 20) {
        player.vy = -0.125 * 20;
      }
      if (effect.remaining <= 0) {
        removeEffect(player, id, { world: world });
        events.push({ type: 'effect-expired', id: id });
      }
      if (player.dead) break;
    }
    return events;
  }
  V.tickEffects = tickEffects;

  function applyPeriodicEffect(player, id, effect, world) {
    if (id === 'regeneration') {
      if (player.health < effectiveMaxHealth(player)) {
        var healed = healPlayer(player, 1, { world: world });
        return { type: 'regeneration', healed: healed.healed };
      }
      return null;
    }
    if (id === 'poison') {
      /* 中毒不會殺死玩家：生命下限 1 */
      if (player.health > 1) {
        var before = player.health;
        player.health = Math.max(1, player.health - 1);
        player.hurtTime = 0.5;
        incStat(player, 'damageTaken', before - player.health,
          { silent: true });
        emit(player, world, 'hurt', {
          source: 'poison', amount: before - player.health,
          health: player.health
        });
        return { type: 'poison', applied: before - player.health };
      }
      return null;
    }
    if (id === 'wither') {
      var hit = damagePlayer(player, 1, 'wither',
        { world: world, bypassInvuln: true });
      return { type: 'wither', applied: hit.applied, died: hit.died };
    }
    if (id === 'hunger') {
      addExhaustion(player, 'hungerEffect',
        0.1 * (effect.amplifier + 1) * 10, { silent: true });
      return { type: 'hunger-effect' };
    }
    return null;
  }

  /* ===================================================== 屬性修正 */

  function moveSpeedMultiplier(player, opts) {
    opts = opts || {};
    var mult = 1;
    var speed = getEffect(player, 'speed');
    if (speed) mult *= 1 + 0.2 * (speed.amplifier + 1);
    var slowness = getEffect(player, 'slowness');
    if (slowness) mult *= Math.max(0, 1 - 0.15 * (slowness.amplifier + 1));
    if (opts.sprinting && canSprint(player)) mult *= 1.3;
    if (opts.sneaking) mult *= 0.3;
    if (opts.inWater) {
      mult *= hasEffect(player, 'dolphins_grace') ? 1.6 : 0.55;
      var depthStrider = totalEnchantLevel(player, 'depth_strider');
      if (depthStrider > 0 && !hasEffect(player, 'dolphins_grace')) {
        mult *= 1 + depthStrider * 0.18;
      }
    }
    if (opts.onSoulSand) {
      var soulSpeed = totalEnchantLevel(player, 'soul_speed');
      mult *= soulSpeed > 0 ? 1 + soulSpeed * 0.1 : 0.4;
    }
    if (player.freeze > 0) mult *= 1 - (player.freeze / 140) * 0.5;
    return mult;
  }
  V.moveSpeedMultiplier = moveSpeedMultiplier;

  function miningSpeedMultiplier(player, opts) {
    opts = opts || {};
    var mult = 1;
    var haste = getEffect(player, 'haste');
    if (haste) mult *= 1 + 0.2 * (haste.amplifier + 1);
    if (hasEffect(player, 'conduit_power')) mult *= 1.2;
    var fatigue = getEffect(player, 'mining_fatigue');
    if (fatigue) {
      var factors = [0.3, 0.09, 0.0027, 0.00081];
      mult *= factors[Math.min(fatigue.amplifier, 3)];
    }
    if (opts.headInWater &&
        totalEnchantLevel(player, 'aqua_affinity') === 0) {
      mult *= 0.2;
    }
    if (opts.airborne && !player.onGround && !player.fly) mult *= 0.2;
    return mult;
  }
  V.miningSpeedMultiplier = miningSpeedMultiplier;

  function attackDamageBonus(player) {
    var bonus = 0;
    var strength = getEffect(player, 'strength');
    if (strength) bonus += 3 * (strength.amplifier + 1);
    var weakness = getEffect(player, 'weakness');
    if (weakness) bonus -= 4 * (weakness.amplifier + 1);
    return bonus;
  }
  V.attackDamageBonus = attackDamageBonus;

  function jumpVelocity(player) {
    var base = 8.5; /* 約可跳 1.25 格（示意，物理模組可覆寫） */
    var boost = getEffect(player, 'jump_boost');
    if (boost) base *= 1 + 0.22 * (boost.amplifier + 1);
    return base;
  }
  V.jumpVelocity = jumpVelocity;

  function luckLevel(player) {
    var luck = 0;
    var good = getEffect(player, 'luck');
    if (good) luck += good.amplifier + 1;
    var bad = getEffect(player, 'bad_luck');
    if (bad) luck -= bad.amplifier + 1;
    var held = heldSlot(player);
    luck += enchantLevel(held, 'luck_of_the_sea');
    return luck;
  }
  V.luckLevel = luckLevel;

  /* 供 render 使用的視覺旗標彙總 */
  function effectVisuals(player) {
    var visuals = {
      fovMultiplier: 1,
      fogDensity: 0,
      wobble: 0,
      darknessPulse: 0,
      nightVision: false,
      invisible: false,
      glowing: false,
      particleColors: []
    };
    if (!player) return visuals;
    var speed = getEffect(player, 'speed');
    if (speed) visuals.fovMultiplier += 0.05 * (speed.amplifier + 1);
    var slowness = getEffect(player, 'slowness');
    if (slowness) visuals.fovMultiplier -= 0.04 * (slowness.amplifier + 1);
    if (hasEffect(player, 'nausea')) visuals.wobble = 1;
    if (hasEffect(player, 'blindness')) visuals.fogDensity = 1;
    if (hasEffect(player, 'darkness')) visuals.darknessPulse = 1;
    visuals.nightVision = hasEffect(player, 'night_vision') ||
      hasEffect(player, 'conduit_power');
    visuals.invisible = hasEffect(player, 'invisibility') ||
      player.mode === 'spectator';
    visuals.glowing = hasEffect(player, 'glowing');
    var list = listEffects(player);
    for (var i = 0; i < list.length; i++) {
      visuals.particleColors.push(list[i].color);
    }
    return visuals;
  }
  V.effectVisuals = effectVisuals;

  /* ===================================================== 藥水 */

  var POTIONS = {
    water: { zh: '水瓶', effects: [] },
    mundane: { zh: '平凡藥水', effects: [] },
    thick: { zh: '濃稠藥水', effects: [] },
    awkward: { zh: '粗製藥水', effects: [] },
    night_vision: { zh: '夜視藥水',
      effects: [{ id: 'night_vision', seconds: 180 }] },
    long_night_vision: { zh: '夜視藥水（延長）',
      effects: [{ id: 'night_vision', seconds: 480 }] },
    invisibility: { zh: '隱形藥水',
      effects: [{ id: 'invisibility', seconds: 180 }] },
    long_invisibility: { zh: '隱形藥水（延長）',
      effects: [{ id: 'invisibility', seconds: 480 }] },
    leaping: { zh: '跳躍藥水',
      effects: [{ id: 'jump_boost', seconds: 180 }] },
    strong_leaping: { zh: '跳躍藥水 II',
      effects: [{ id: 'jump_boost', seconds: 90, amplifier: 1 }] },
    fire_resistance: { zh: '抗火藥水',
      effects: [{ id: 'fire_resistance', seconds: 180 }] },
    long_fire_resistance: { zh: '抗火藥水（延長）',
      effects: [{ id: 'fire_resistance', seconds: 480 }] },
    swiftness: { zh: '迅捷藥水',
      effects: [{ id: 'speed', seconds: 180 }] },
    strong_swiftness: { zh: '迅捷藥水 II',
      effects: [{ id: 'speed', seconds: 90, amplifier: 1 }] },
    slowness: { zh: '緩慢藥水',
      effects: [{ id: 'slowness', seconds: 90 }] },
    strong_slowness: { zh: '緩慢藥水 IV',
      effects: [{ id: 'slowness', seconds: 20, amplifier: 3 }] },
    turtle_master: { zh: '神龜藥水',
      effects: [{ id: 'slowness', seconds: 20, amplifier: 3 },
                { id: 'resistance', seconds: 20, amplifier: 2 }] },
    water_breathing: { zh: '水下呼吸藥水',
      effects: [{ id: 'water_breathing', seconds: 180 }] },
    long_water_breathing: { zh: '水下呼吸藥水（延長）',
      effects: [{ id: 'water_breathing', seconds: 480 }] },
    healing: { zh: '治療藥水',
      effects: [{ id: 'instant_health', seconds: 1 }] },
    strong_healing: { zh: '治療藥水 II',
      effects: [{ id: 'instant_health', seconds: 1, amplifier: 1 }] },
    harming: { zh: '傷害藥水',
      effects: [{ id: 'instant_damage', seconds: 1 }] },
    strong_harming: { zh: '傷害藥水 II',
      effects: [{ id: 'instant_damage', seconds: 1, amplifier: 1 }] },
    poison: { zh: '劇毒藥水',
      effects: [{ id: 'poison', seconds: 45 }] },
    strong_poison: { zh: '劇毒藥水 II',
      effects: [{ id: 'poison', seconds: 21, amplifier: 1 }] },
    regeneration: { zh: '回覆藥水',
      effects: [{ id: 'regeneration', seconds: 45 }] },
    strong_regeneration: { zh: '回覆藥水 II',
      effects: [{ id: 'regeneration', seconds: 22, amplifier: 1 }] },
    strength: { zh: '力量藥水',
      effects: [{ id: 'strength', seconds: 180 }] },
    strong_strength: { zh: '力量藥水 II',
      effects: [{ id: 'strength', seconds: 90, amplifier: 1 }] },
    weakness: { zh: '虛弱藥水',
      effects: [{ id: 'weakness', seconds: 90 }] },
    long_weakness: { zh: '虛弱藥水（延長）',
      effects: [{ id: 'weakness', seconds: 240 }] },
    luck: { zh: '幸運藥水', effects: [{ id: 'luck', seconds: 300 }] },
    slow_falling: { zh: '緩降藥水',
      effects: [{ id: 'slow_falling', seconds: 90 }] },
    long_slow_falling: { zh: '緩降藥水（延長）',
      effects: [{ id: 'slow_falling', seconds: 240 }] }
  };
  V.POTIONS = POTIONS;

  function drinkPotion(player, potionId, opts) {
    opts = opts || {};
    var def = POTIONS[potionId];
    if (!def) {
      /* 允許傳入效果 id 直接當藥水 */
      if (EFFECTS[potionId]) {
        def = { zh: EFFECTS[potionId].zh + '藥水',
          effects: [{ id: potionId,
            seconds: EFFECTS[potionId].defaultSeconds }] };
      } else {
        return { ok: false, message: '未知的藥水：' + potionId };
      }
    }
    if (!player || player.dead) return { ok: false, message: '玩家已死亡' };
    var applied = [];
    for (var i = 0; i < def.effects.length; i++) {
      var e = def.effects[i];
      var r = applyEffect(player, e.id, e.seconds, e.amplifier || 0,
        { world: opts.world, source: 'potion' });
      if (r.ok) applied.push(e.id);
    }
    incStat(player, 'potionsDrunk', 1);
    emit(player, opts.world, 'drink-potion', {
      potion: potionId, zh: def.zh, effects: applied
    });
    return { ok: true, potion: potionId, zh: def.zh, effects: applied,
      message: '喝下了' + def.zh };
  }
  V.drinkPotion = drinkPotion;

  /* 飛濺/滯留藥水 lite：對範圍內實體（含玩家）依距離衰減持續時間 */
  function splashPotion(world, x, y, z, potionId, entities, opts) {
    opts = opts || {};
    var def = POTIONS[potionId];
    if (!def) return { ok: false, message: '未知的藥水：' + potionId };
    var radius = numOr(opts.radius, 4);
    var lingering = !!opts.lingering;
    var affected = [];
    var targets = Array.isArray(entities) ? entities : [];
    for (var i = 0; i < targets.length; i++) {
      var target = targets[i];
      if (!target || target.dead) continue;
      var dx = target.x - x;
      var dy = target.y - y;
      var dz = target.z - z;
      var dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dist > radius) continue;
      var factor = lingering ? 0.25 : 1 - dist / (radius * 1.5);
      factor = clamp(factor, 0.1, 1);
      for (var e = 0; e < def.effects.length; e++) {
        var eff = def.effects[e];
        if (EFFECTS[eff.id] && EFFECTS[eff.id].instant) {
          if (typeof target.health === 'number' && target.effects) {
            applyEffect(target, eff.id, 1, eff.amplifier || 0,
              { world: world });
          }
        } else if (target.effects) {
          applyEffect(target, eff.id,
            Math.max(1, eff.seconds * factor), eff.amplifier || 0,
            { world: world, source: lingering ? 'lingering' : 'splash' });
        }
      }
      affected.push(target);
    }
    return { ok: true, potion: potionId, zh: def.zh,
      affected: affected.length, lingering: lingering };
  }
  V.splashPotion = splashPotion;

  /* ===================================================== 日夜循環 */

  /*
   * 時間約定（Java 版）：0=日出(06:00)、6000=正午、12000=日落、
   * 18000=午夜，一天 24000 ticks，預設現實 20 分鐘。
   */
  var DAY_TICKS = 24000;
  var DEFAULT_DAY_LENGTH_SECONDS = 1200;
  V.DAY_TICKS = DAY_TICKS;

  var TIME_PRESETS = {
    day: 1000, noon: 6000, sunset: 12000, night: 13000,
    midnight: 18000, sunrise: 23000,
    '白天': 1000, '正午': 6000, '黃昏': 12000, '夜晚': 13000,
    '午夜': 18000, '日出': 23000
  };
  V.TIME_PRESETS = TIME_PRESETS;

  function normalizeTime(time) {
    var t = numOr(time, 0) % DAY_TICKS;
    if (t < 0) t += DAY_TICKS;
    return t;
  }
  V.normalizeTime = normalizeTime;

  function timeInfo(world) {
    var time = normalizeTime(world ? world.time : 0);
    var day = world ? intOr(world.day, 0) : 0;
    var phase;
    if (time < 1000 || time >= 23000) phase = 'dawn';
    else if (time < 11000) phase = 'day';
    else if (time < 13000) phase = 'dusk';
    else phase = 'night';
    /* 太陽角度：0 度在東方地平線，90 度正午天頂 */
    var sunAngle = (time / DAY_TICKS) * Math.PI * 2;
    var sunHeight = Math.sin(sunAngle);
    /* 天空亮度以太陽高度平滑插值，夜間保留月光下限 */
    var skyBrightness = clamp(0.5 + sunHeight * 0.7, 0.08, 1);
    if (phase === 'day') skyBrightness = Math.max(skyBrightness, 0.85);
    if (phase === 'night') skyBrightness = Math.min(skyBrightness, 0.22);
    var weather = weatherInfo(world);
    if (weather.type === 'rain') skyBrightness *= 0.75;
    if (weather.type === 'thunder') skyBrightness *= 0.55;
    var ambientLight = clamp(Math.round(skyBrightness * 15), 0, 15);
    var moonPhase = ((day % 8) + 8) % 8;
    var hourFloat = (6 + time / 1000) % 24;
    var hour = Math.floor(hourFloat);
    var minute = Math.floor((hourFloat - hour) * 60);
    var clockString = (hour < 10 ? '0' : '') + hour + ':' +
      (minute < 10 ? '0' : '') + minute;
    var phaseZh = { dawn: '黎明', day: '白天', dusk: '黃昏',
      night: '夜晚' }[phase];
    var moonZh = ['滿月', '虧凸月', '下弦月', '殘月', '新月',
      '娥眉月', '上弦月', '盈凸月'][moonPhase];
    return {
      time: time,
      day: day,
      phase: phase,
      phaseZh: phaseZh,
      sunAngle: sunAngle,
      sunHeight: sunHeight,
      skyBrightness: skyBrightness,
      ambientLight: ambientLight,
      moonPhase: moonPhase,
      moonPhaseZh: moonZh,
      clockString: clockString,
      isDay: phase === 'day' || phase === 'dawn',
      isNight: phase === 'night',
      canSleep: time >= 12542 && time <= 23460 ||
        weather.type === 'thunder',
      monstersCanSpawn: ambientLight <= 7
    };
  }
  V.timeInfo = timeInfo;

  function tickTime(world, dt, opts) {
    opts = opts || {};
    var events = [];
    if (!world) return events;
    if (!getGamerule(world, 'doDaylightCycle') && !opts.force) {
      return events;
    }
    var dayLength = numOr(opts.dayLengthSeconds,
      numOr(world.dayLengthSeconds, DEFAULT_DAY_LENGTH_SECONDS));
    var ticksPerSecond = DAY_TICKS / Math.max(10, dayLength);
    var before = normalizeTime(world.time);
    var advance = clamp(numOr(dt, 0), 0, 86400) * ticksPerSecond;
    var raw = before + advance;
    if (raw >= DAY_TICKS) {
      world.day = intOr(world.day, 0) + Math.floor(raw / DAY_TICKS);
      events.push({ type: 'new-day', day: world.day });
    }
    world.time = normalizeTime(raw);
    var marks = [
      { at: 0, type: 'dawn', zh: '天亮了' },
      { at: 6000, type: 'noon', zh: '正午' },
      { at: 12000, type: 'dusk', zh: '太陽下山了' },
      { at: 13000, type: 'nightfall', zh: '夜幕降臨，小心怪物' },
      { at: 18000, type: 'midnight', zh: '午夜' }
    ];
    for (var i = 0; i < marks.length; i++) {
      var at = marks[i].at;
      var crossed = advance >= DAY_TICKS ||
        (before < at && raw >= at) ||
        (at === 0 && raw >= DAY_TICKS);
      if (crossed && advance > 0) {
        events.push({ type: marks[i].type, zh: marks[i].zh,
          day: world.day });
      }
    }
    return events;
  }
  V.tickTime = tickTime;

  function setTime(world, value) {
    if (!world) return { ok: false, message: '沒有世界' };
    var target;
    if (typeof value === 'string' && TIME_PRESETS[value] !== undefined) {
      target = TIME_PRESETS[value];
    } else if (isNum(value)) {
      target = value;
    } else if (typeof value === 'string' && /^-?\d+$/.test(value)) {
      target = parseInt(value, 10);
    } else {
      return { ok: false, message: '無效的時間：' + value };
    }
    var before = normalizeTime(world.time);
    world.time = normalizeTime(target);
    if (world.time < before) world.day = intOr(world.day, 0) + 1;
    var info = timeInfo(world);
    return { ok: true, time: world.time, day: world.day,
      message: '時間已設定為 ' + Math.floor(world.time) +
        '（' + info.phaseZh + ' ' + info.clockString + '）' };
  }
  V.setTime = setTime;

  function addTime(world, ticks) {
    if (!world) return { ok: false, message: '沒有世界' };
    var raw = normalizeTime(world.time) + numOr(ticks, 0);
    if (raw >= DAY_TICKS) {
      world.day = intOr(world.day, 0) + Math.floor(raw / DAY_TICKS);
    } else if (raw < 0) {
      world.day = Math.max(0, intOr(world.day, 0) +
        Math.floor(raw / DAY_TICKS));
    }
    world.time = normalizeTime(raw);
    var info = timeInfo(world);
    return { ok: true, time: world.time, day: world.day,
      message: '時間已推進到 ' + Math.floor(world.time) +
        '（' + info.phaseZh + ' ' + info.clockString + '）' };
  }
  V.addTime = addTime;

  /* ===================================================== 睡眠 */

  /*
   * trySleep(player, world, opts{bedPos, monstersNear, rng})
   * 規則：夜晚或雷雨才能睡；附近有怪物不能睡；睡醒跳到清晨、
   * 設定重生點、回復生命、天氣轉晴。
   */
  function trySleep(player, world, opts) {
    opts = opts || {};
    if (!player || player.dead) {
      return { ok: false, message: '你現在無法睡覺' };
    }
    if (!world) return { ok: false, message: '沒有世界' };
    var info = timeInfo(world);
    var weather = weatherInfo(world);
    var bedPos = opts.bedPos || null;
    if (bedPos) {
      setSpawnPoint(player, bedPos.x, bedPos.y, bedPos.z,
        { bed: true, world: world });
    }
    if (!info.canSleep) {
      return { ok: false, reason: 'daytime',
        message: '你只能在夜晚或雷雨時睡覺' };
    }
    var monstersNear = opts.monstersNear;
    if (monstersNear === undefined &&
        typeof world.monstersNear === 'function') {
      try {
        monstersNear = world.monstersNear(player.x, player.y, player.z);
      } catch (e) { monstersNear = false; }
    }
    if (monstersNear === undefined && Array.isArray(world.entities)) {
      monstersNear = world.entities.some(function (entity) {
        if (!entity || entity.dead || !entity.hostile) return false;
        var dx = entity.x - player.x;
        var dy = entity.y - player.y;
        var dz = entity.z - player.z;
        return dx * dx + dy * dy + dz * dz < 64;
      });
    }
    if (monstersNear) {
      return { ok: false, reason: 'monsters',
        message: '附近有怪物，你無法休息' };
    }
    var rng = resolveRng(opts.rng, world);
    var sleptFrom = world.time;
    if (normalizeTime(world.time) > 0) {
      world.day = intOr(world.day, 0) + 1;
    }
    world.time = 0;
    if (weather.type !== 'clear' && rng() < 0.9) {
      setWeather(world, 'clear', null, { silent: true });
    }
    var healed = healPlayer(player, effectiveMaxHealth(player),
      { world: world });
    player.onFire = 0;
    incStat(player, 'timesSlept', 1);
    emit(player, world, 'sleep', {
      from: sleptFrom, day: world.day, healed: healed.healed,
      toast: '睡了個好覺，迎接第 ' + world.day + ' 天'
    });
    checkAchievements(player, 'sleep', { world: world });
    return {
      ok: true, day: world.day, time: world.time,
      healed: healed.healed,
      message: '晚安……天亮了（第 ' + world.day + ' 天）'
    };
  }
  V.trySleep = trySleep;

  /* 使用床：白天只設重生點，夜晚嘗試睡覺 */
  function useBed(player, world, bedPos, opts) {
    opts = opts || {};
    if (bedPos) {
      setSpawnPoint(player, bedPos.x, bedPos.y, bedPos.z,
        { bed: true, world: world });
    }
    var result = trySleep(player, world,
      Object.assign({}, opts, { bedPos: null }));
    if (!result.ok && result.reason === 'daytime') {
      return { ok: true, slept: false,
        message: '重生點已設定（白天無法睡覺）' };
    }
    result.slept = result.ok;
    return result;
  }
  V.useBed = useBed;

  /* ===================================================== 天氣 */

  var WEATHER_TYPES = {
    clear: { zh: '晴天', minSeconds: 300, maxSeconds: 900,
      lightPenalty: 0, hostileSpawnBonus: 0 },
    rain: { zh: '下雨', minSeconds: 180, maxSeconds: 600,
      lightPenalty: 3, hostileSpawnBonus: 0.2 },
    thunder: { zh: '雷雨', minSeconds: 120, maxSeconds: 360,
      lightPenalty: 5, hostileSpawnBonus: 0.5 }
  };
  V.WEATHER_TYPES = WEATHER_TYPES;

  function normalizeWeatherType(value) {
    if (typeof value !== 'string') return 'clear';
    var w = value.toLowerCase().trim();
    var aliases = {
      clear: 'clear', sunny: 'clear', '晴天': 'clear', '晴': 'clear',
      rain: 'rain', rainy: 'rain', '下雨': 'rain', '雨': 'rain',
      thunder: 'thunder', storm: 'thunder', thunderstorm: 'thunder',
      '雷雨': 'thunder', '雷暴': 'thunder'
    };
    return aliases[w] || 'clear';
  }
  V.normalizeWeatherType = normalizeWeatherType;

  /* world.weather 可為字串或 {type, timer}；統一正規化為物件 */
  function weatherState(world) {
    if (!world) return { type: 'clear', timer: 600 };
    if (typeof world.weather === 'string') {
      world.weather = { type: normalizeWeatherType(world.weather),
        timer: 300 };
    } else if (!world.weather || typeof world.weather !== 'object') {
      world.weather = { type: 'clear', timer: 600 };
    }
    world.weather.type = normalizeWeatherType(world.weather.type);
    if (!isNum(world.weather.timer)) world.weather.timer = 300;
    return world.weather;
  }

  function weatherInfo(world) {
    var state = weatherState(world);
    var def = WEATHER_TYPES[state.type];
    return {
      type: state.type,
      zh: def.zh,
      timer: state.timer,
      isRaining: state.type !== 'clear',
      isThundering: state.type === 'thunder',
      lightPenalty: def.lightPenalty,
      hostileSpawnBonus: def.hostileSpawnBonus,
      extinguishesFire: state.type !== 'clear',
      hydratesFarmland: state.type !== 'clear',
      fillsCauldron: state.type !== 'clear',
      fishingBiteBonus: state.type !== 'clear' ? 0.25 : 0
    };
  }
  V.weatherInfo = weatherInfo;

  function setWeather(world, type, durationSeconds, opts) {
    opts = opts || {};
    if (!world) return { ok: false, message: '沒有世界' };
    var state = weatherState(world);
    var next = normalizeWeatherType(type);
    var def = WEATHER_TYPES[next];
    var rng = resolveRng(opts.rng, world);
    state.type = next;
    state.timer = isNum(durationSeconds) && durationSeconds > 0 ?
      durationSeconds :
      def.minSeconds + rng() * (def.maxSeconds - def.minSeconds);
    var message = '天氣已設定為' + def.zh;
    if (!opts.silent) {
      emit(opts.player || null, world, 'weather', {
        type: next, toast: message
      });
    }
    return { ok: true, type: next, zh: def.zh, timer: state.timer,
      message: message };
  }
  V.setWeather = setWeather;

  /*
   * 天氣推進：計時結束後依機率轉換；雷雨時隨機落雷；
   * 下雨時熄滅玩家火焰、標記耕地濕潤、機率填滿煉藥鍋。
   * opts: {player, rng, cauldrons:[{x,y,z,level}], strikeArea:{x,z,radius}}
   */
  function tickWeather(world, dt, rng, opts) {
    opts = opts || {};
    var events = [];
    if (!world) return events;
    dt = clamp(numOr(dt, 0.05), 0, 10);
    var rand = resolveRng(rng || opts.rng, world);
    var state = weatherState(world);
    var player = opts.player || null;

    if (getGamerule(world, 'doWeatherCycle')) {
      state.timer -= dt;
      if (state.timer <= 0) {
        var roll = rand();
        var next;
        if (state.type === 'clear') {
          next = roll < 0.65 ? 'clear' : (roll < 0.9 ? 'rain' : 'thunder');
        } else if (state.type === 'rain') {
          next = roll < 0.55 ? 'clear' :
            (roll < 0.85 ? 'rain' : 'thunder');
        } else {
          next = roll < 0.6 ? 'clear' : 'rain';
        }
        var changed = next !== state.type;
        setWeather(world, next, null, { rng: rand, silent: true });
        if (changed) {
          events.push({ type: 'weather-change', weather: next,
            zh: WEATHER_TYPES[next].zh });
          emit(player, world, 'weather', {
            type: next,
            toast: next === 'clear' ? '雨停了，天空放晴' :
              next === 'rain' ? '開始下雨了' : '雷雨交加，小心閃電！'
          });
        }
      }
    }

    var info = weatherInfo(world);
    if (info.isRaining) {
      world.farmlandHydrated = true;
      if (player && player.onFire > 0 && !opts.underCover) {
        extinguishPlayer(player, world);
        events.push({ type: 'rain-extinguish' });
      }
      if (Array.isArray(opts.cauldrons)) {
        for (var i = 0; i < opts.cauldrons.length; i++) {
          var cauldron = opts.cauldrons[i];
          if (cauldron && cauldron.level < 3 &&
              rand() < dt * 0.02) {
            cauldron.level++;
            events.push({ type: 'cauldron-fill',
              x: cauldron.x, y: cauldron.y, z: cauldron.z,
              level: cauldron.level });
          }
        }
      }
    } else {
      world.farmlandHydrated = false;
    }

    if (info.isThundering && rand() < dt * 0.02) {
      var cx = player ? player.x : 0;
      var cz = player ? player.z : 0;
      if (opts.strikeArea) {
        cx = numOr(opts.strikeArea.x, cx);
        cz = numOr(opts.strikeArea.z, cz);
      }
      var radius = opts.strikeArea ?
        numOr(opts.strikeArea.radius, 48) : 48;
      var sx = cx + (rand() * 2 - 1) * radius;
      var sz = cz + (rand() * 2 - 1) * radius;
      var strike = lightningStrike(world, sx, sz, {
        player: player, entities: opts.entities, rng: rand
      });
      events.push({ type: 'lightning', strike: strike });
    }
    return events;
  }
  V.tickWeather = tickWeather;

  /*
   * 落雷：找地面高度、傷害半徑內實體與玩家、點燃可燃方塊、
   * 苦力怕變成閃電苦力怕（旗標）。opts: {player, entities, rng, power}
   */
  function lightningStrike(world, x, z, opts) {
    opts = opts || {};
    var rng = resolveRng(opts.rng, world);
    var groundY = isNum(opts.y) ? opts.y : findGroundY(world, x, z);
    var strike = {
      x: x, y: groundY, z: z,
      hitPlayer: false, hitEntities: [], ignited: false
    };
    var radius = 3;
    var player = opts.player || null;
    if (player && !player.dead) {
      var pdx = player.x - x;
      var pdy = player.y - groundY;
      var pdz = player.z - z;
      var pDist = Math.sqrt(pdx * pdx + pdy * pdy + pdz * pdz);
      if (pDist <= radius) {
        var hit = damagePlayer(player, 5, 'lightning', {
          world: world, knockbackFrom: { x: x, z: z }
        });
        ignitePlayer(player, 8, world);
        strike.hitPlayer = true;
        strike.playerDamage = hit.applied;
        if (!hit.died) {
          checkAchievements(player, 'lightning_survive',
            { world: world });
        }
      }
    }
    if (Array.isArray(opts.entities)) {
      for (var i = 0; i < opts.entities.length; i++) {
        var entity = opts.entities[i];
        if (!entity || entity.dead) continue;
        var dx = entity.x - x;
        var dy = entity.y - groundY;
        var dz = entity.z - z;
        if (dx * dx + dy * dy + dz * dz <= radius * radius) {
          if (typeof entity.health === 'number') entity.health -= 5;
          entity.onFire = Math.max(entity.onFire || 0, 8);
          var typeText = String(entity.type || entity.id || '')
            .toLowerCase();
          if (typeText.indexOf('creeper') >= 0) {
            entity.charged = true;
            strike.chargedCreeper = true;
          }
          if (typeText.indexOf('villager') >= 0) {
            entity.convertTo = 'witch';
          }
          if (typeText.indexOf('pig') >= 0) {
            entity.convertTo = 'zombified_piglin';
          }
          strike.hitEntities.push(entity);
        }
      }
    }
    /* 點燃落點上方空氣（有 setBlock 與 fire 方塊時） */
    var fire = resolveBlock('fire');
    if (world && fire && rng() < 0.8 &&
        worldGetBlock(world, x, groundY + 1, z) === 0) {
      if (worldSetBlock(world, x, groundY + 1, z, fire.id)) {
        strike.ignited = true;
      }
    }
    emit(player, world, 'lightning', {
      x: x, y: groundY, z: z, hitPlayer: strike.hitPlayer
    });
    return strike;
  }
  V.lightningStrike = lightningStrike;

  function findGroundY(world, x, z) {
    if (!world || typeof world.getBlock !== 'function') return 64;
    var top = isNum(world.height) ? world.height : 128;
    for (var y = top; y > -64; y--) {
      var id = worldGetBlock(world, x, y, z);
      if (id !== 0 && id !== blockId('water')) return y;
    }
    return 64;
  }
  V.findGroundY = findGroundY;

  /* 雨天對玩家的彙總效果（供 UI/physics 查詢） */
  function rainEffects(world, player, opts) {
    opts = opts || {};
    var info = weatherInfo(world);
    var exposed = info.isRaining && !opts.underCover;
    return {
      raining: info.isRaining,
      thundering: info.isThundering,
      exposed: exposed,
      extinguishesFire: exposed,
      hydratesFarmland: info.hydratesFarmland,
      fillsCauldron: info.fillsCauldron,
      fishingBiteBonus: info.fishingBiteBonus,
      hostileSpawnBonus: info.hostileSpawnBonus,
      lightPenalty: info.lightPenalty,
      tridentRiptideUsable: exposed,
      playerOnFire: player ? player.onFire > 0 : false
    };
  }
  V.rainEffects = rainEffects;

  /* ===================================================== 遊戲規則 */

  var GAMERULES = {
    keepInventory: { zh: '死亡保留物品', type: 'boolean', def: false },
    doDaylightCycle: { zh: '日夜循環', type: 'boolean', def: true },
    doWeatherCycle: { zh: '天氣循環', type: 'boolean', def: true },
    doMobSpawning: { zh: '自然生成生物', type: 'boolean', def: true },
    doMobLoot: { zh: '生物掉落物品', type: 'boolean', def: true },
    doTileDrops: { zh: '方塊掉落物品', type: 'boolean', def: true },
    mobGriefing: { zh: '生物破壞地形', type: 'boolean', def: true },
    fallDamage: { zh: '摔落傷害', type: 'boolean', def: true },
    drowningDamage: { zh: '溺水傷害', type: 'boolean', def: true },
    fireDamage: { zh: '火焰傷害', type: 'boolean', def: true },
    freezeDamage: { zh: '凍結傷害', type: 'boolean', def: true },
    naturalRegeneration: { zh: '自然回復生命', type: 'boolean', def: true },
    tntExplodes: { zh: 'TNT 爆炸', type: 'boolean', def: true },
    doFireTick: { zh: '火焰蔓延', type: 'boolean', def: true },
    doInsomnia: { zh: '幻翼生成', type: 'boolean', def: true },
    doPatrolSpawning: { zh: '掠奪者巡邏', type: 'boolean', def: true },
    doTraderSpawning: { zh: '流浪商人生成', type: 'boolean', def: true },
    announceAdvancements: { zh: '廣播成就', type: 'boolean', def: true },
    showDeathMessages: { zh: '顯示死亡訊息', type: 'boolean', def: true },
    sendCommandFeedback: { zh: '指令回饋', type: 'boolean', def: true },
    commandBlockOutput: { zh: '指令方塊輸出', type: 'boolean', def: true },
    reducedDebugInfo: { zh: '精簡除錯資訊', type: 'boolean', def: false },
    spectatorsGenerateChunks: { zh: '旁觀者生成區塊', type: 'boolean',
      def: true },
    universalAnger: { zh: '中立生物群體仇恨', type: 'boolean', def: false },
    forgiveDeadPlayers: { zh: '原諒已死亡玩家', type: 'boolean', def: true },
    randomTickSpeed: { zh: '隨機刻速度', type: 'integer', def: 3,
      min: 0, max: 4096 },
    spawnRadius: { zh: '出生點保護半徑', type: 'integer', def: 10,
      min: 0, max: 1000 },
    maxEntityCramming: { zh: '實體擠壓上限', type: 'integer', def: 24,
      min: 0, max: 1000 },
    playersSleepingPercentage: { zh: '跳過夜晚所需睡眠比例',
      type: 'integer', def: 100, min: 0, max: 100 },
    snowAccumulationHeight: { zh: '積雪高度', type: 'integer', def: 1,
      min: 0, max: 8 },
    waterSourceConversion: { zh: '水源轉換', type: 'boolean', def: true },
    lavaSourceConversion: { zh: '熔岩源轉換', type: 'boolean', def: false },
    globalSoundEvents: { zh: '全域音效事件', type: 'boolean', def: true }
  };
  V.GAMERULES = GAMERULES;

  function ensureGamerules(world) {
    if (!world) return null;
    if (!world.gamerules || typeof world.gamerules !== 'object') {
      world.gamerules = {};
    }
    for (var key in GAMERULES) {
      if (world.gamerules[key] === undefined) {
        world.gamerules[key] = GAMERULES[key].def;
      }
    }
    return world.gamerules;
  }
  V.ensureGamerules = ensureGamerules;

  function getGamerule(world, name) {
    var def = GAMERULES[name];
    if (!def) return undefined;
    if (!world) return def.def;
    var rules = ensureGamerules(world);
    return rules[name] === undefined ? def.def : rules[name];
  }
  V.getGamerule = getGamerule;

  function setGamerule(world, name, value) {
    var def = GAMERULES[name];
    if (!def) {
      var suggestion = suggestName(name, Object.keys(GAMERULES));
      return { ok: false,
        message: '未知的遊戲規則：' + name +
          (suggestion ? '（你是不是指 ' + suggestion + '？）' : '') };
    }
    if (!world) return { ok: false, message: '沒有世界' };
    var coerced;
    if (def.type === 'boolean') {
      if (typeof value === 'boolean') coerced = value;
      else if (value === 'true' || value === '是' || value === 1) {
        coerced = true;
      } else if (value === 'false' || value === '否' || value === 0) {
        coerced = false;
      } else {
        return { ok: false,
          message: '遊戲規則 ' + name + ' 需要 true 或 false' };
      }
    } else if (def.type === 'integer') {
      var parsed = typeof value === 'number' ? value :
        parseInt(value, 10);
      if (!isNum(parsed) || String(value).trim() === '' ||
          (typeof value === 'string' && !/^-?\d+$/.test(value.trim()))) {
        return { ok: false,
          message: '遊戲規則 ' + name + ' 需要整數' };
      }
      coerced = clamp(Math.floor(parsed),
        numOr(def.min, -Infinity), numOr(def.max, Infinity));
    } else {
      coerced = value;
    }
    var rules = ensureGamerules(world);
    var previous = rules[name];
    rules[name] = coerced;
    return { ok: true, name: name, value: coerced, previous: previous,
      message: '遊戲規則 ' + name + '（' + def.zh + '）已設定為 ' +
        coerced };
  }
  V.setGamerule = setGamerule;

  function listGamerules(world) {
    var out = [];
    for (var key in GAMERULES) {
      out.push({
        name: key,
        zh: GAMERULES[key].zh,
        type: GAMERULES[key].type,
        value: getGamerule(world, key),
        defaultValue: GAMERULES[key].def
      });
    }
    return out;
  }
  V.listGamerules = listGamerules;

  /* 編輯距離建議（指令/規則打錯字時提示） */
  function levenshtein(a, b) {
    a = String(a); b = String(b);
    var row = [];
    var i, j;
    for (j = 0; j <= b.length; j++) row[j] = j;
    for (i = 1; i <= a.length; i++) {
      var prev = row[0];
      row[0] = i;
      for (j = 1; j <= b.length; j++) {
        var tmp = row[j];
        row[j] = Math.min(
          row[j] + 1,
          row[j - 1] + 1,
          prev + (a[i - 1] === b[j - 1] ? 0 : 1)
        );
        prev = tmp;
      }
    }
    return row[b.length];
  }

  function suggestName(input, candidates) {
    if (!input) return null;
    var best = null;
    var bestDist = Infinity;
    var lower = String(input).toLowerCase();
    for (var i = 0; i < candidates.length; i++) {
      var dist = levenshtein(lower, candidates[i].toLowerCase());
      if (dist < bestDist) {
        bestDist = dist;
        best = candidates[i];
      }
    }
    return bestDist <= Math.max(2, Math.floor(lower.length / 3)) ?
      best : null;
  }
  V.suggestName = suggestName;

  /* ===================================================== 統計 */

  var STATS = {
    playTime: { zh: '遊玩時間', category: 'general', format: 'duration' },
    deaths: { zh: '死亡次數', category: 'general', format: 'int' },
    jumps: { zh: '跳躍次數', category: 'movement', format: 'int' },
    distanceWalked: { zh: '步行距離', category: 'movement',
      format: 'distance' },
    distanceSprinted: { zh: '疾跑距離', category: 'movement',
      format: 'distance' },
    distanceSwum: { zh: '游泳距離', category: 'movement',
      format: 'distance' },
    distanceFlown: { zh: '飛行距離', category: 'movement',
      format: 'distance' },
    distanceFallen: { zh: '墜落距離', category: 'movement',
      format: 'distance' },
    distanceClimbed: { zh: '攀爬距離', category: 'movement',
      format: 'distance' },
    distanceBoated: { zh: '划船距離', category: 'movement',
      format: 'distance' },
    distanceRidden: { zh: '騎乘距離', category: 'movement',
      format: 'distance' },
    blocksMined: { zh: '挖掘方塊', category: 'blocks', format: 'int' },
    blocksPlaced: { zh: '放置方塊', category: 'blocks', format: 'int' },
    itemsCrafted: { zh: '合成物品', category: 'items', format: 'int' },
    itemsSmelted: { zh: '燒煉物品', category: 'items', format: 'int' },
    itemsEnchanted: { zh: '附魔物品', category: 'items', format: 'int' },
    itemsDropped: { zh: '丟棄物品', category: 'items', format: 'int' },
    itemsPickedUp: { zh: '撿起物品', category: 'items', format: 'int' },
    mobsKilled: { zh: '擊殺生物', category: 'combat', format: 'int' },
    hostileKilled: { zh: '擊殺敵對生物', category: 'combat', format: 'int' },
    animalsKilled: { zh: '擊殺動物', category: 'combat', format: 'int' },
    playerKills: { zh: '擊殺玩家', category: 'combat', format: 'int' },
    damageDealt: { zh: '造成傷害', category: 'combat', format: 'decimal' },
    damageTaken: { zh: '受到傷害', category: 'combat', format: 'decimal' },
    damageBlocked: { zh: '盾格擋傷害', category: 'combat',
      format: 'decimal' },
    arrowsShot: { zh: '射出箭矢', category: 'combat', format: 'int' },
    arrowsHit: { zh: '箭矢命中', category: 'combat', format: 'int' },
    healthRegenerated: { zh: '回復生命', category: 'general',
      format: 'decimal' },
    foodEaten: { zh: '吃下食物', category: 'general', format: 'int' },
    potionsDrunk: { zh: '喝下藥水', category: 'items', format: 'int' },
    fishCaught: { zh: '釣到魚', category: 'general', format: 'int' },
    treasureFished: { zh: '釣到寶藏', category: 'general', format: 'int' },
    junkFished: { zh: '釣到垃圾', category: 'general', format: 'int' },
    tradesDone: { zh: '村民交易', category: 'general', format: 'int' },
    timesSlept: { zh: '睡覺次數', category: 'general', format: 'int' },
    chestsOpened: { zh: '開啟箱子', category: 'blocks', format: 'int' },
    furnacesUsed: { zh: '使用熔爐', category: 'blocks', format: 'int' },
    craftingTablesUsed: { zh: '使用工作台', category: 'blocks',
      format: 'int' },
    animalsBred: { zh: '繁殖動物', category: 'general', format: 'int' },
    cropsHarvested: { zh: '收穫作物', category: 'blocks', format: 'int' },
    xpGained: { zh: '獲得經驗', category: 'general', format: 'int' },
    xpOrbsCollected: { zh: '拾取經驗球', category: 'general',
      format: 'int' },
    totemsUsed: { zh: '不死圖騰觸發', category: 'combat', format: 'int' },
    fallDistanceTotal: { zh: '累計墜落距離', category: 'movement',
      format: 'distance' },
    score: { zh: '分數', category: 'general', format: 'int' }
  };
  V.STATS = STATS;

  var STAT_CATEGORY_ZH = {
    general: '一般', movement: '移動', blocks: '方塊',
    items: '物品', combat: '戰鬥'
  };
  V.STAT_CATEGORY_ZH = STAT_CATEGORY_ZH;

  function ensureStats(player) {
    if (!player.stats || typeof player.stats !== 'object') {
      player.stats = {};
    }
    for (var key in STATS) {
      if (!isNum(player.stats[key])) player.stats[key] = 0;
    }
    return player.stats;
  }
  V.ensureStats = ensureStats;

  function incStat(player, name, amount, opts) {
    opts = opts || {};
    if (!player) return 0;
    ensureStats(player);
    var delta = isNum(amount) ? amount : 1;
    player.stats[name] = (player.stats[name] || 0) + delta;
    if (!opts.silent) {
      checkAchievements(player, 'stat', {
        world: opts.world, stat: name, value: player.stats[name]
      });
    }
    return player.stats[name];
  }
  V.incStat = incStat;

  function getStat(player, name) {
    if (!player || !player.stats) return 0;
    return numOr(player.stats[name], 0);
  }
  V.getStat = getStat;

  function setStat(player, name, value) {
    ensureStats(player);
    player.stats[name] = numOr(value, 0);
    return player.stats[name];
  }
  V.setStat = setStat;

  function formatStat(name, value) {
    var def = STATS[name];
    var format = def ? def.format : 'int';
    value = numOr(value, 0);
    if (format === 'duration') {
      var seconds = Math.floor(value);
      var hours = Math.floor(seconds / 3600);
      var minutes = Math.floor((seconds % 3600) / 60);
      var secs = seconds % 60;
      if (hours > 0) return hours + ' 小時 ' + minutes + ' 分';
      if (minutes > 0) return minutes + ' 分 ' + secs + ' 秒';
      return secs + ' 秒';
    }
    if (format === 'distance') {
      if (value >= 1000) return (value / 1000).toFixed(2) + ' 公里';
      return value.toFixed(1) + ' 公尺';
    }
    if (format === 'decimal') return value.toFixed(1);
    return String(Math.floor(value));
  }
  V.formatStat = formatStat;

  function listStats(player, category) {
    ensureStats(player);
    var out = [];
    for (var key in STATS) {
      if (category && STATS[key].category !== category) continue;
      out.push({
        name: key,
        zh: STATS[key].zh,
        category: STATS[key].category,
        categoryZh: STAT_CATEGORY_ZH[STATS[key].category],
        value: player.stats[key],
        formatted: formatStat(key, player.stats[key])
      });
    }
    return out;
  }
  V.listStats = listStats;

  function resetStats(player) {
    player.stats = {};
    ensureStats(player);
    return player.stats;
  }
  V.resetStats = resetStats;

  /* 移動統計：物理模組每幀傳入位移與移動方式 */
  function trackMovement(player, dx, dy, dz, medium) {
    if (!player || player.dead) return 0;
    var horizontal = Math.sqrt(dx * dx + dz * dz);
    var total = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (total < 0.0001) return 0;
    var statByMedium = {
      walk: 'distanceWalked', sprint: 'distanceSprinted',
      swim: 'distanceSwum', fly: 'distanceFlown',
      fall: 'distanceFallen', climb: 'distanceClimbed',
      boat: 'distanceBoated', ride: 'distanceRidden'
    };
    var stat = statByMedium[medium] || 'distanceWalked';
    var distance = medium === 'fall' || medium === 'climb' ?
      Math.abs(dy) : horizontal;
    incStat(player, stat, distance, { silent: true });
    if (medium === 'sprint') {
      addExhaustion(player, 'sprint', distance, { silent: true });
    } else if (medium === 'swim') {
      addExhaustion(player, 'swim', distance, { silent: true });
    }
    return distance;
  }
  V.trackMovement = trackMovement;

  function recordJump(player, sprinting) {
    incStat(player, 'jumps', 1, { silent: true });
    addExhaustion(player, sprinting ? 'sprintJump' : 'jump', 1,
      { silent: true });
  }
  V.recordJump = recordJump;

  /* ===================================================== 成就（進度） */

  /*
   * check: {event} 事件觸發 / {stat, threshold} 統計門檻 /
   * {item} 持有物品 / {level} 經驗等級 / {custom:'fnName'} 具名檢查
   * parent 構成進度樹；解鎖不強制父節點（與原版進度一致），
   * 但 nextAchievements 只列出父節點已解鎖的前沿。
   */
  var ACHIEVEMENTS = [
    { id: 'root', zh: 'Voxelcraft', desc: '踏入方塊世界的第一步',
      icon: 'grass_block', parent: null, check: { event: 'join' } },
    { id: 'getting_wood', zh: '取得木頭', desc: '用拳頭敲下一塊原木',
      icon: 'oak_log', parent: 'root',
      check: { event: 'mine', blockTag: 'log' } },
    { id: 'workbench', zh: '工作台', desc: '合成一張工作台',
      icon: 'crafting_table', parent: 'getting_wood',
      check: { event: 'craft', item: 'crafting_table' } },
    { id: 'wooden_tools', zh: '木器時代', desc: '合成任意木製工具',
      icon: 'wooden_pickaxe', parent: 'workbench',
      check: { event: 'craft', itemTag: 'wooden_tool' } },
    { id: 'stone_age', zh: '石器時代', desc: '用木鎬挖到鵝卵石',
      icon: 'cobblestone', parent: 'wooden_tools',
      check: { event: 'mine', item: 'cobblestone' } },
    { id: 'stone_tools', zh: '升級工具', desc: '合成任意石製工具',
      icon: 'stone_pickaxe', parent: 'stone_age',
      check: { event: 'craft', itemTag: 'stone_tool' } },
    { id: 'furnace', zh: '火熱的議題', desc: '合成一座熔爐',
      icon: 'furnace', parent: 'stone_tools',
      check: { event: 'craft', item: 'furnace' } },
    { id: 'iron_age', zh: '鐵器時代', desc: '燒煉出一塊鐵錠',
      icon: 'iron_ingot', parent: 'furnace',
      check: { event: 'smelt', item: 'iron_ingot' } },
    { id: 'iron_tools', zh: '全副武裝', desc: '合成鐵製工具或盔甲',
      icon: 'iron_chestplate', parent: 'iron_age',
      check: { event: 'craft', itemTag: 'iron_gear' } },
    { id: 'diamonds', zh: '鑽石！', desc: '取得一顆鑽石',
      icon: 'diamond', parent: 'iron_tools',
      check: { item: 'diamond' } },
    { id: 'diamond_gear', zh: '鑽石裝備', desc: '合成鑽石工具或盔甲',
      icon: 'diamond_sword', parent: 'diamonds',
      check: { event: 'craft', itemTag: 'diamond_gear' } },
    { id: 'enchanting', zh: '附魔師', desc: '在附魔台完成一次附魔',
      icon: 'enchanting_table', parent: 'diamonds',
      check: { event: 'enchant' } },
    { id: 'obsidian', zh: '黑曜石', desc: '挖到一塊黑曜石',
      icon: 'obsidian', parent: 'diamond_gear',
      check: { item: 'obsidian' } },
    { id: 'nether', zh: '進入地獄', desc: '建造並穿越地獄門（lite）',
      icon: 'netherrack', parent: 'obsidian',
      check: { event: 'enter_nether' } },
    { id: 'blaze_rod', zh: '烈焰人', desc: '取得一根烈焰棒',
      icon: 'blaze_rod', parent: 'nether',
      check: { item: 'blaze_rod' } },
    { id: 'ender_eye', zh: '末影之眼', desc: '合成一顆末影之眼',
      icon: 'ender_eye', parent: 'blaze_rod',
      check: { item: 'ender_eye' } },
    { id: 'the_end', zh: '進入終界', desc: '穿越終界傳送門（lite）',
      icon: 'end_stone', parent: 'ender_eye',
      check: { event: 'enter_end' } },
    { id: 'dragon', zh: '解放終界', desc: '擊敗終界龍',
      icon: 'dragon_egg', parent: 'the_end',
      check: { event: 'kill', mob: 'ender_dragon' } },
    { id: 'elytra', zh: '天空不再是極限', desc: '取得鞘翅',
      icon: 'elytra', parent: 'dragon', check: { item: 'elytra' } },
    { id: 'first_night', zh: '第一個夜晚', desc: '活著度過第一個夜晚',
      icon: 'bed', parent: 'root', check: { event: 'sleep' } },
    { id: 'sweet_dreams', zh: '美夢', desc: '在床上睡覺並設定重生點',
      icon: 'red_bed', parent: 'first_night', check: { event: 'sleep' } },
    { id: 'monster_hunter', zh: '怪物獵人', desc: '擊殺任意敵對生物',
      icon: 'iron_sword', parent: 'root',
      check: { stat: 'hostileKilled', threshold: 1 } },
    { id: 'monster_slayer', zh: '怪物殺手', desc: '累計擊殺 100 隻敵對生物',
      icon: 'diamond_sword', parent: 'monster_hunter',
      check: { stat: 'hostileKilled', threshold: 100 } },
    { id: 'sniper', zh: '狙擊手', desc: '用箭命中 50 公尺外的目標',
      icon: 'bow', parent: 'monster_hunter',
      check: { event: 'arrow_hit', minDistance: 50 } },
    { id: 'farmer', zh: '農夫', desc: '收穫任意作物',
      icon: 'wheat', parent: 'root',
      check: { stat: 'cropsHarvested', threshold: 1 } },
    { id: 'bread_winner', zh: '麵包師傅', desc: '合成一條麵包',
      icon: 'bread', parent: 'farmer',
      check: { event: 'craft', item: 'bread' } },
    { id: 'balanced_diet', zh: '均衡飲食', desc: '吃下任意食物',
      icon: 'apple', parent: 'root', check: { event: 'eat' } },
    { id: 'gourmet', zh: '美食家', desc: '累計吃下 100 份食物',
      icon: 'cooked_beef', parent: 'balanced_diet',
      check: { stat: 'foodEaten', threshold: 100 } },
    { id: 'fisherman', zh: '漁夫', desc: '釣到一條魚',
      icon: 'cod', parent: 'root',
      check: { stat: 'fishCaught', threshold: 1 } },
    { id: 'treasure_fisher', zh: '釣寶高手', desc: '釣到一件寶藏',
      icon: 'name_tag', parent: 'fisherman',
      check: { stat: 'treasureFished', threshold: 1 } },
    { id: 'trader', zh: '交易員', desc: '與村民完成一次交易',
      icon: 'emerald', parent: 'root',
      check: { stat: 'tradesDone', threshold: 1 } },
    { id: 'rich', zh: '富甲一方', desc: '持有 64 顆綠寶石',
      icon: 'emerald_block', parent: 'trader',
      check: { custom: 'hasEmeraldStack' } },
    { id: 'explorer', zh: '探險家', desc: '步行累計 10 公里',
      icon: 'compass', parent: 'root',
      check: { stat: 'distanceWalked', threshold: 10000 } },
    { id: 'marathon', zh: '馬拉松', desc: '疾跑累計 42 公里',
      icon: 'leather_boots', parent: 'explorer',
      check: { stat: 'distanceSprinted', threshold: 42000 } },
    { id: 'high_diver', zh: '高空跳水', desc: '墜落 30 格後存活',
      icon: 'water_bucket', parent: 'root',
      check: { event: 'fall_survive', minFall: 30 } },
    { id: 'totem_save', zh: '死裡逃生', desc: '被不死圖騰救回一命',
      icon: 'totem_of_undying', parent: 'root',
      check: { event: 'totem_used' } },
    { id: 'lightning_survivor', zh: '雷擊倖存者', desc: '被閃電擊中後存活',
      icon: 'lightning_rod', parent: 'root',
      check: { event: 'lightning_survive' } },
    { id: 'level_10', zh: '小有成就', desc: '達到 10 級',
      icon: 'experience_bottle', parent: 'root',
      check: { level: 10 } },
    { id: 'level_30', zh: '附魔大師', desc: '達到 30 級',
      icon: 'enchanted_book', parent: 'level_10',
      check: { level: 30 } },
    { id: 'miner_1000', zh: '挖礦達人', desc: '累計挖掘 1000 個方塊',
      icon: 'iron_pickaxe', parent: 'stone_age',
      check: { stat: 'blocksMined', threshold: 1000 } },
    { id: 'builder', zh: '建築師', desc: '累計放置 1000 個方塊',
      icon: 'bricks', parent: 'root',
      check: { stat: 'blocksPlaced', threshold: 1000 } },
    { id: 'architect', zh: '大建築師', desc: '累計放置 10000 個方塊',
      icon: 'quartz_block', parent: 'builder',
      check: { stat: 'blocksPlaced', threshold: 10000 } },
    { id: 'breeder', zh: '畜牧業者', desc: '繁殖任意動物',
      icon: 'wheat', parent: 'farmer',
      check: { stat: 'animalsBred', threshold: 1 } },
    { id: 'beacon', zh: '信標之光', desc: '建造並啟動信標（lite）',
      icon: 'beacon', parent: 'dragon',
      check: { event: 'beacon_activate' } },
    { id: 'netherite', zh: '獄髓裝備', desc: '取得獄髓錠',
      icon: 'netherite_ingot', parent: 'nether',
      check: { item: 'netherite_ingot' } },
    { id: 'shield_wall', zh: '盾牆', desc: '用盾格擋累計 100 點傷害',
      icon: 'shield', parent: 'monster_hunter',
      check: { stat: 'damageBlocked', threshold: 100 } },
    { id: 'cartographer', zh: '製圖師', desc: '探索一張地圖的全部區域',
      icon: 'filled_map', parent: 'explorer',
      check: { event: 'map_complete' } },
    { id: 'all_that_glitters', zh: '閃閃發光', desc: '取得一塊金錠',
      icon: 'gold_ingot', parent: 'iron_age',
      check: { item: 'gold_ingot' } }
  ];
  V.ACHIEVEMENTS = ACHIEVEMENTS;

  var ACHIEVEMENT_BY_ID = {};
  ACHIEVEMENTS.forEach(function (achievement) {
    ACHIEVEMENT_BY_ID[achievement.id] = achievement;
  });
  V.ACHIEVEMENT_BY_ID = ACHIEVEMENT_BY_ID;

  /* 具名自訂檢查（check.custom） */
  var ACHIEVEMENT_CHECKS = {
    hasEmeraldStack: function (player) {
      return countItem(player, 'emerald') >= 64;
    }
  };
  V.ACHIEVEMENT_CHECKS = ACHIEVEMENT_CHECKS;

  function hasAchievement(player, id) {
    return !!(player && player.achievements && player.achievements[id]);
  }
  V.hasAchievement = hasAchievement;

  function awardAchievement(player, id, opts) {
    opts = opts || {};
    var def = ACHIEVEMENT_BY_ID[id];
    if (!def || !player) return null;
    if (!player.achievements) player.achievements = {};
    if (player.achievements[id]) return null;
    player.achievements[id] = {
      unlockedAt: Date.now(),
      day: opts.world ? intOr(opts.world.day, 0) : null
    };
    var announce = !opts.world ||
      getGamerule(opts.world, 'announceAdvancements');
    emit(player, opts.world, 'achievement', {
      id: id, zh: def.zh, desc: def.desc, icon: def.icon,
      toast: announce ? '成就達成：' + def.zh : null,
      toastTitle: '進度已完成'
    });
    return def;
  }
  V.awardAchievement = awardAchievement;

  function itemTagMatches(itemId, tag) {
    var t = itemKeyText(itemId);
    switch (tag) {
      case 'wooden_tool':
        return /wooden_(pickaxe|axe|shovel|hoe|sword)|木(鎬|斧|鏟|鋤|劍)/
          .test(t);
      case 'stone_tool':
        return /stone_(pickaxe|axe|shovel|hoe|sword)|石(鎬|斧|鏟|鋤|劍)/
          .test(t);
      case 'iron_gear':
        return /iron_(pickaxe|axe|shovel|hoe|sword|helmet|chestplate|leggings|boots)|鐵(鎬|斧|鏟|鋤|劍|頭盔|胸甲|護腿|靴)/
          .test(t);
      case 'diamond_gear':
        return /diamond_(pickaxe|axe|shovel|hoe|sword|helmet|chestplate|leggings|boots)|鑽石(鎬|斧|鏟|鋤|劍|頭盔|胸甲|護腿|靴)/
          .test(t);
      default:
        return t.indexOf(tag) >= 0;
    }
  }

  function achievementConditionMet(player, def, event, ctx) {
    var check = def.check || {};
    if (check.stat) {
      return getStat(player, check.stat) >= (check.threshold || 1);
    }
    if (check.level) return player.level >= check.level;
    if (check.custom) {
      var fn = ACHIEVEMENT_CHECKS[check.custom];
      return fn ? !!fn(player, ctx) : false;
    }
    if (check.item && !check.event) {
      return countItem(player, check.item) > 0;
    }
    if (check.event) {
      if (event !== check.event) return false;
      if (check.item && ctx.item !== check.item) return false;
      if (check.itemTag && !itemTagMatches(ctx.item, check.itemTag)) {
        return false;
      }
      if (check.blockTag) {
        var blockText = itemKeyText(ctx.block || ctx.item || '');
        if (check.blockTag === 'log' &&
            !/log|原木|木頭|wood/.test(blockText)) return false;
      }
      if (check.mob && ctx.mob !== check.mob) return false;
      if (check.minDistance &&
          !(ctx.distance >= check.minDistance)) return false;
      if (check.minFall &&
          !(ctx.fallDistance >= check.minFall)) return false;
      return true;
    }
    return false;
  }

  /*
   * 事件驅動檢查：event 例 'mine'/'craft'/'eat'/'kill'/'stat'/'join'，
   * ctx 帶 {item, block, mob, distance, fallDistance, world}。
   * 回傳本次新解鎖的成就定義陣列。
   */
  function checkAchievements(player, event, ctx) {
    ctx = ctx || {};
    if (!player) return [];
    if (!player.achievements) player.achievements = {};
    var unlocked = [];
    for (var i = 0; i < ACHIEVEMENTS.length; i++) {
      var def = ACHIEVEMENTS[i];
      if (player.achievements[def.id]) continue;
      if (achievementConditionMet(player, def, event, ctx)) {
        var awarded = awardAchievement(player, def.id,
          { world: ctx.world });
        if (awarded) unlocked.push(awarded);
      }
    }
    return unlocked;
  }
  V.checkAchievements = checkAchievements;

  function achievementProgress(player) {
    var unlocked = 0;
    for (var i = 0; i < ACHIEVEMENTS.length; i++) {
      if (hasAchievement(player, ACHIEVEMENTS[i].id)) unlocked++;
    }
    return {
      unlocked: unlocked,
      total: ACHIEVEMENTS.length,
      fraction: ACHIEVEMENTS.length ?
        unlocked / ACHIEVEMENTS.length : 0
    };
  }
  V.achievementProgress = achievementProgress;

  /* 前沿：父節點已解鎖（或無父）且自身未解鎖 */
  function nextAchievements(player) {
    var out = [];
    for (var i = 0; i < ACHIEVEMENTS.length; i++) {
      var def = ACHIEVEMENTS[i];
      if (hasAchievement(player, def.id)) continue;
      if (def.parent && !hasAchievement(player, def.parent)) continue;
      out.push(def);
    }
    return out;
  }
  V.nextAchievements = nextAchievements;

  function achievementTree(player) {
    var children = {};
    ACHIEVEMENTS.forEach(function (def) {
      var parent = def.parent || '__root__';
      if (!children[parent]) children[parent] = [];
      children[parent].push(def);
    });
    function build(def, depth) {
      return {
        id: def.id, zh: def.zh, desc: def.desc, icon: def.icon,
        depth: depth,
        unlocked: hasAchievement(player, def.id),
        children: (children[def.id] || []).map(function (child) {
          return build(child, depth + 1);
        })
      };
    }
    return (children.__root__ || []).map(function (def) {
      return build(def, 0);
    });
  }
  V.achievementTree = achievementTree;

  /* ===================================================== 計分板 lite */

  var SCOREBOARD_CRITERIA = {
    dummy: { zh: '手動' },
    trigger: { zh: '觸發器' },
    deathCount: { zh: '死亡次數' },
    playerKillCount: { zh: '擊殺玩家' },
    totalKillCount: { zh: '總擊殺' },
    health: { zh: '生命值' },
    xp: { zh: '經驗等級' },
    food: { zh: '飢餓值' },
    air: { zh: '空氣值' },
    armor: { zh: '盔甲值' }
  };
  V.SCOREBOARD_CRITERIA = SCOREBOARD_CRITERIA;

  function createScoreboard() {
    return { objectives: {}, display: { sidebar: null, list: null,
      belowName: null } };
  }
  V.createScoreboard = createScoreboard;

  function ensureScoreboard(world) {
    if (!world.scoreboard) world.scoreboard = createScoreboard();
    return world.scoreboard;
  }

  function addObjective(world, name, criteria, displayName) {
    var board = ensureScoreboard(world);
    if (board.objectives[name]) {
      return { ok: false, message: '目標 ' + name + ' 已存在' };
    }
    if (!SCOREBOARD_CRITERIA[criteria]) {
      return { ok: false, message: '未知的計分準則：' + criteria };
    }
    board.objectives[name] = {
      name: name,
      criteria: criteria,
      displayName: displayName || name,
      scores: {}
    };
    return { ok: true,
      message: '已新增目標 ' + name + '（' +
        SCOREBOARD_CRITERIA[criteria].zh + '）' };
  }
  V.addObjective = addObjective;

  function removeObjective(world, name) {
    var board = ensureScoreboard(world);
    if (!board.objectives[name]) {
      return { ok: false, message: '目標 ' + name + ' 不存在' };
    }
    delete board.objectives[name];
    for (var slot in board.display) {
      if (board.display[slot] === name) board.display[slot] = null;
    }
    return { ok: true, message: '已移除目標 ' + name };
  }
  V.removeObjective = removeObjective;

  function setDisplayObjective(world, slot, name) {
    var board = ensureScoreboard(world);
    if (!board.display.hasOwnProperty(slot)) {
      return { ok: false, message: '未知的顯示位置：' + slot };
    }
    if (name !== null && !board.objectives[name]) {
      return { ok: false, message: '目標 ' + name + ' 不存在' };
    }
    board.display[slot] = name;
    return { ok: true, message: '已將 ' + slot + ' 顯示設定為 ' +
      (name || '（無）') };
  }
  V.setDisplayObjective = setDisplayObjective;

  function setScore(world, objective, holder, value) {
    var board = ensureScoreboard(world);
    var obj = board.objectives[objective];
    if (!obj) return { ok: false, message: '目標不存在' };
    obj.scores[holder] = Math.floor(numOr(value, 0));
    return { ok: true, value: obj.scores[holder] };
  }
  V.setScore = setScore;

  function addScore(world, objective, holder, delta) {
    var board = ensureScoreboard(world);
    var obj = board.objectives[objective];
    if (!obj) return { ok: false, message: '目標不存在' };
    obj.scores[holder] = (obj.scores[holder] || 0) +
      Math.floor(numOr(delta, 0));
    return { ok: true, value: obj.scores[holder] };
  }
  V.addScore = addScore;

  function getScore(world, objective, holder) {
    var board = ensureScoreboard(world);
    var obj = board.objectives[objective];
    if (!obj) return null;
    return obj.scores[holder] === undefined ? null : obj.scores[holder];
  }
  V.getScore = getScore;

  /* 依準則把玩家即時數值同步進計分板 */
  function syncScoreboard(world, player) {
    if (!world || !player) return;
    var board = ensureScoreboard(world);
    var values = {
      deathCount: getStat(player, 'deaths'),
      playerKillCount: getStat(player, 'playerKills'),
      totalKillCount: getStat(player, 'mobsKilled'),
      health: Math.ceil(player.health),
      xp: player.level,
      food: player.hunger,
      air: Math.ceil(player.air),
      armor: armorTotals(player).points
    };
    for (var name in board.objectives) {
      var obj = board.objectives[name];
      if (values[obj.criteria] !== undefined) {
        obj.scores[player.name] = values[obj.criteria];
      }
    }
  }
  V.syncScoreboard = syncScoreboard;

  function sidebarLines(world) {
    var board = ensureScoreboard(world);
    var name = board.display.sidebar;
    if (!name || !board.objectives[name]) return [];
    var obj = board.objectives[name];
    var lines = [{ text: obj.displayName, score: null, title: true }];
    var entries = Object.keys(obj.scores).map(function (holder) {
      return { holder: holder, score: obj.scores[holder] };
    });
    entries.sort(function (a, b) { return b.score - a.score; });
    entries.slice(0, 15).forEach(function (entry) {
      lines.push({ text: entry.holder, score: entry.score });
    });
    return lines;
  }
  V.sidebarLines = sidebarLines;

  /* ===================================================== 指令系統 */

  var COMMANDS = {
    help: { usage: '/help [指令]', zh: '顯示指令說明' },
    gamemode: { usage: '/gamemode <模式> [玩家]', zh: '切換遊戲模式' },
    give: { usage: '/give <玩家> <物品> [數量]', zh: '給予物品' },
    tp: { usage: '/tp [目標] <x> <y> <z> 或 /tp <玩家>', zh: '傳送' },
    teleport: { usage: '/teleport [目標] <x> <y> <z>', zh: '傳送' },
    time: { usage: '/time set|add|query <值>', zh: '設定或查詢時間' },
    weather: { usage: '/weather clear|rain|thunder [秒數]', zh: '設定天氣' },
    seed: { usage: '/seed', zh: '顯示世界種子' },
    spawnpoint: { usage: '/spawnpoint [x y z]', zh: '設定重生點' },
    kill: { usage: '/kill [玩家]', zh: '擊殺目標' },
    heal: { usage: '/heal [玩家]', zh: '回復生命' },
    feed: { usage: '/feed [玩家]', zh: '回復飢餓' },
    xp: { usage: '/xp add|set|query <值> [levels]', zh: '經驗值操作' },
    effect: { usage: '/effect give|clear <效果> [秒] [級數]',
      zh: '狀態效果操作' },
    gamerule: { usage: '/gamerule [規則] [值]', zh: '查詢或設定遊戲規則' },
    difficulty: { usage: '/difficulty <難度>', zh: '設定難度' },
    summon: { usage: '/summon <生物> [x y z]', zh: '召喚生物' },
    setblock: { usage: '/setblock <x> <y> <z> <方塊>', zh: '放置方塊' },
    fill: { usage: '/fill <x1 y1 z1> <x2 y2 z2> <方塊> [模式]',
      zh: '填充區域' },
    clear: { usage: '/clear [物品] [數量]', zh: '清除背包物品' },
    scoreboard: { usage: '/scoreboard objectives|players ...',
      zh: '計分板操作' },
    say: { usage: '/say <訊息>', zh: '廣播訊息' },
    me: { usage: '/me <動作>', zh: '以第三人稱發言' }
  };
  V.COMMANDS = COMMANDS;

  var FILL_VOLUME_CAP = 32768;
  V.FILL_VOLUME_CAP = FILL_VOLUME_CAP;

  /* 引號感知的分詞：/say "hello world" 視為一個參數 */
  function tokenizeCommand(str) {
    var tokens = [];
    var current = '';
    var inQuote = false;
    var quoteChar = '';
    for (var i = 0; i < str.length; i++) {
      var ch = str[i];
      if (inQuote) {
        if (ch === quoteChar) inQuote = false;
        else if (ch === '\\' && i + 1 < str.length) current += str[++i];
        else current += ch;
      } else if (ch === '"' || ch === "'") {
        inQuote = true;
        quoteChar = ch;
      } else if (/\s/.test(ch)) {
        if (current.length) {
          tokens.push(current);
          current = '';
        }
      } else {
        current += ch;
      }
    }
    if (current.length) tokens.push(current);
    return tokens;
  }

  function parseCommand(str) {
    if (typeof str !== 'string' || !str.trim()) {
      return { valid: false, name: null, args: [], raw: str || '',
        error: '空指令' };
    }
    var raw = str.trim();
    var body = raw[0] === '/' ? raw.slice(1) : raw;
    var tokens = tokenizeCommand(body);
    if (!tokens.length) {
      return { valid: false, name: null, args: [], raw: raw,
        error: '空指令' };
    }
    var name = tokens[0].toLowerCase();
    var args = tokens.slice(1);
    if (!COMMANDS[name]) {
      var suggestion = suggestName(name, Object.keys(COMMANDS));
      return {
        valid: false, name: name, args: args, raw: raw,
        error: '未知的指令：/' + name +
          (suggestion ? '（你是不是指 /' + suggestion + '？）' : ''),
        suggestion: suggestion
      };
    }
    return { valid: true, name: name, args: args, raw: raw };
  }
  V.parseCommand = parseCommand;

  /* 座標解析：絕對值、~ 相對、~5 偏移 */
  function parseCoordinate(token, base) {
    if (token === undefined) return null;
    if (token[0] === '~') {
      var offset = token.length > 1 ? parseFloat(token.slice(1)) : 0;
      if (!isNum(offset)) return null;
      return base + offset;
    }
    var value = parseFloat(token);
    return isNum(value) ? value : null;
  }

  function parsePosition(args, startIndex, player) {
    var x = parseCoordinate(args[startIndex], player.x);
    var y = parseCoordinate(args[startIndex + 1], player.y);
    var z = parseCoordinate(args[startIndex + 2], player.z);
    if (x === null || y === null || z === null) return null;
    return { x: x, y: y, z: z };
  }

  function isCoordinateToken(token) {
    return token !== undefined &&
      (token[0] === '~' || /^-?\d+(\.\d+)?$/.test(token));
  }

  /*
   * 目標選擇器 lite：@p 最近玩家、@s 自己、@a 全部玩家、
   * @r 隨機玩家、@e 全部實體（支援 [type=,r=,limit=]），
   * 或玩家名稱。ctx: {players, entities, rng}
   */
  function resolveTargets(token, player, world, ctx) {
    ctx = ctx || {};
    var players = Array.isArray(ctx.players) && ctx.players.length ?
      ctx.players : [player];
    if (!token || token === '@s') return [player];
    if (token[0] !== '@') {
      for (var i = 0; i < players.length; i++) {
        if (players[i].name === token) return [players[i]];
      }
      return [];
    }
    var kind = token[1];
    var filter = {};
    var bracket = token.match(/\[(.*)\]/);
    if (bracket) {
      bracket[1].split(',').forEach(function (pair) {
        var parts = pair.split('=');
        if (parts.length === 2) filter[parts[0].trim()] = parts[1].trim();
      });
    }
    var pool;
    if (kind === 'a') pool = players.slice();
    else if (kind === 'e') {
      pool = (ctx.entities || (world && world.entities) || []).slice();
      if (filter.type) {
        pool = pool.filter(function (entity) {
          return String(entity.type || entity.id) === filter.type;
        });
      }
    } else if (kind === 'p') {
      pool = players.slice().sort(function (a, b) {
        return distanceSq(a, player) - distanceSq(b, player);
      }).slice(0, 1);
    } else if (kind === 'r') {
      var rng = resolveRng(ctx.rng, world);
      pool = [players[Math.floor(rng() * players.length)]];
    } else {
      return [];
    }
    if (filter.r) {
      var radius = parseFloat(filter.r);
      pool = pool.filter(function (entity) {
        return distanceSq(entity, player) <= radius * radius;
      });
    }
    if (filter.limit) {
      pool = pool.slice(0, Math.max(0, parseInt(filter.limit, 10) || 0));
    }
    return pool.filter(Boolean);
  }
  V.resolveTargets = resolveTargets;

  function distanceSq(a, b) {
    var dx = a.x - b.x;
    var dy = a.y - b.y;
    var dz = a.z - b.z;
    return dx * dx + dy * dy + dz * dz;
  }

  /* 物品解析：key / 中文名 / 數字 id，未知時仍回傳字串 id（寬容） */
  function resolveItemId(token) {
    if (token === undefined) return null;
    var cleaned = String(token).replace(/^minecraft:/, '');
    var def = itemDef(cleaned);
    if (def) return def.key || def.id;
    if (/^\d+$/.test(cleaned)) return parseInt(cleaned, 10);
    return cleaned;
  }
  V.resolveItemId = resolveItemId;

  function commandError(message) {
    return { ok: false, message: message, messages: [message] };
  }

  function commandOk(message, extra) {
    var result = { ok: true, message: message, messages: [message] };
    if (extra) {
      for (var key in extra) result[key] = extra[key];
    }
    return result;
  }

  /*
   * 指令執行主入口。ctx: {players, entities, rng, spawnMob(type,x,y,z)}
   * 回傳 {ok, message, messages, ...}；fill 附 undo 資訊。
   */
  function executeCommand(world, player, str, ctx) {
    ctx = ctx || {};
    var parsed = parseCommand(str);
    if (!parsed.valid) return commandError(parsed.error);
    var args = parsed.args;
    try {
      switch (parsed.name) {
        case 'help': return cmdHelp(args);
        case 'gamemode': return cmdGamemode(world, player, args, ctx);
        case 'give': return cmdGive(world, player, args, ctx);
        case 'tp':
        case 'teleport': return cmdTeleport(world, player, args, ctx);
        case 'time': return cmdTime(world, player, args);
        case 'weather': return cmdWeather(world, player, args, ctx);
        case 'seed':
          return commandOk('世界種子：' +
            (world && world.seed !== undefined ? world.seed : '（未知）'));
        case 'spawnpoint': return cmdSpawnpoint(world, player, args);
        case 'kill': return cmdKill(world, player, args, ctx);
        case 'heal': return cmdHeal(world, player, args, ctx);
        case 'feed': return cmdFeed(world, player, args, ctx);
        case 'xp': return cmdXp(world, player, args, ctx);
        case 'effect': return cmdEffect(world, player, args, ctx);
        case 'gamerule': return cmdGamerule(world, player, args);
        case 'difficulty': return cmdDifficulty(world, player, args);
        case 'summon': return cmdSummon(world, player, args, ctx);
        case 'setblock': return cmdSetblock(world, player, args);
        case 'fill': return cmdFill(world, player, args);
        case 'clear': return cmdClear(world, player, args, ctx);
        case 'scoreboard': return cmdScoreboard(world, player, args, ctx);
        case 'say':
          return commandOk('[' + player.name + '] ' + args.join(' '),
            { broadcast: true });
        case 'me':
          return commandOk('* ' + player.name + ' ' + args.join(' '),
            { broadcast: true });
        default:
          return commandError('未知的指令：/' + parsed.name);
      }
    } catch (e) {
      return commandError('指令執行失敗：' +
        (e && e.message ? e.message : String(e)));
    }
  }
  V.executeCommand = executeCommand;

  function cmdHelp(args) {
    if (args[0]) {
      var name = args[0].replace(/^\//, '').toLowerCase();
      var def = COMMANDS[name];
      if (!def) return commandError('未知的指令：/' + name);
      return commandOk(def.usage + ' — ' + def.zh);
    }
    var lines = ['可用指令：'];
    for (var key in COMMANDS) {
      lines.push(COMMANDS[key].usage + ' — ' + COMMANDS[key].zh);
    }
    return { ok: true, message: lines.join('\n'), messages: lines };
  }

  function cmdGamemode(world, player, args, ctx) {
    if (!args[0]) return commandError('用法：' + COMMANDS.gamemode.usage);
    var mode = normalizeMode(args[0]);
    if (!GAME_MODES[mode] ||
        (args[0].toLowerCase() !== mode &&
         ['s', 'c', 'a', 'sp', '0', '1', '2', '3', '生存', '創造',
          '冒險', '旁觀', '旁觀者'].indexOf(args[0].toLowerCase()) < 0)) {
      return commandError('未知的遊戲模式：' + args[0]);
    }
    var targets = args[1] ?
      resolveTargets(args[1], player, world, ctx) : [player];
    if (!targets.length) return commandError('找不到目標玩家');
    targets.forEach(function (target) {
      setGamemode(target, mode, world);
    });
    return commandOk('已將 ' + targets.length + ' 名玩家的遊戲模式' +
      '設定為' + GAME_MODES[mode].zh);
  }

  function cmdGive(world, player, args, ctx) {
    if (args.length < 2) {
      return commandError('用法：' + COMMANDS.give.usage);
    }
    var targets = resolveTargets(args[0], player, world, ctx);
    if (!targets.length) return commandError('找不到目標玩家：' + args[0]);
    var itemId = resolveItemId(args[1]);
    var count = args[2] ? parseInt(args[2], 10) : 1;
    if (!isNum(count) || count <= 0) {
      return commandError('數量必須是正整數');
    }
    count = Math.min(count, 6400);
    var totalAdded = 0;
    targets.forEach(function (target) {
      var result = addItem(target, itemId, count);
      totalAdded += result.added;
      checkAchievements(target, 'give',
        { world: world, item: itemId });
      /* 持有型成就（鑽石等）在給予後立即檢查 */
      checkAchievements(target, 'inventory', { world: world });
    });
    var name = itemDisplayName(itemId);
    if (totalAdded < count * targets.length) {
      return commandOk('已給予 ' + name + ' x' + totalAdded +
        '（背包空間不足，其餘未給予）', { added: totalAdded });
    }
    return commandOk('已給予 ' + name + ' x' + count +
      (targets.length > 1 ? '（共 ' + targets.length + ' 名玩家）' : ''),
      { added: totalAdded, item: itemId, count: count });
  }

  function cmdTeleport(world, player, args, ctx) {
    if (!args.length) {
      return commandError('用法：' + COMMANDS.tp.usage);
    }
    var targets = [player];
    var index = 0;
    /* /tp <玩家>：傳送到該玩家位置 */
    if (args.length === 1 && !isCoordinateToken(args[0])) {
      var destination = resolveTargets(args[0], player, world, ctx)[0];
      if (!destination) return commandError('找不到目標：' + args[0]);
      teleportPlayer(player, destination.x, destination.y,
        destination.z, world);
      return commandOk('已傳送到 ' + destination.name + ' 身邊');
    }
    /* /tp <目標> <x> <y> <z> */
    if (args.length >= 4 && !isCoordinateToken(args[0])) {
      targets = resolveTargets(args[0], player, world, ctx);
      if (!targets.length) return commandError('找不到目標：' + args[0]);
      index = 1;
    }
    if (args.length - index < 3) {
      return commandError('用法：' + COMMANDS.tp.usage);
    }
    var pos = parsePosition(args, index, player);
    if (!pos) return commandError('座標格式錯誤');
    var yaw = args[index + 3] !== undefined ?
      parseFloat(args[index + 3]) : null;
    var pitch = args[index + 4] !== undefined ?
      parseFloat(args[index + 4]) : null;
    targets.forEach(function (target) {
      teleportPlayer(target, pos.x, pos.y, pos.z, world);
      if (isNum(yaw)) target.yaw = yaw * Math.PI / 180;
      if (isNum(pitch)) {
        target.pitch = clamp(pitch * Math.PI / 180,
          -Math.PI / 2, Math.PI / 2);
      }
    });
    return commandOk('已傳送到 ' + pos.x.toFixed(1) + ', ' +
      pos.y.toFixed(1) + ', ' + pos.z.toFixed(1),
      { x: pos.x, y: pos.y, z: pos.z });
  }

  function teleportPlayer(player, x, y, z, world) {
    player.x = x;
    player.y = y;
    player.z = z;
    player.vx = 0;
    player.vy = 0;
    player.vz = 0;
    player.fallDistance = 0;
    emit(player, world, 'teleport', { x: x, y: y, z: z });
  }
  V.teleportPlayer = teleportPlayer;

  function cmdTime(world, player, args) {
    if (!world) return commandError('沒有世界');
    var action = (args[0] || 'query').toLowerCase();
    if (action === 'query' || action === '查詢') {
      var info = timeInfo(world);
      return commandOk('目前時間：' + Math.floor(info.time) + '（第 ' +
        info.day + ' 天 ' + info.phaseZh + ' ' + info.clockString + '）',
        { time: info.time, day: info.day });
    }
    if (action === 'set' || action === '設定') {
      if (args[1] === undefined) {
        return commandError('用法：/time set <時間|day|night|noon|midnight>');
      }
      var setResult = setTime(world, args[1]);
      return setResult.ok ? commandOk(setResult.message, setResult) :
        commandError(setResult.message);
    }
    if (action === 'add' || action === '增加') {
      var ticks = parseInt(args[1], 10);
      if (!isNum(ticks)) return commandError('請輸入要增加的 ticks');
      var addResult = addTime(world, ticks);
      return commandOk(addResult.message, addResult);
    }
    return commandError('用法：' + COMMANDS.time.usage);
  }

  function cmdWeather(world, player, args, ctx) {
    if (!args[0]) {
      var info = weatherInfo(world);
      return commandOk('目前天氣：' + info.zh +
        '（剩餘約 ' + Math.ceil(info.timer) + ' 秒）');
    }
    var type = normalizeWeatherType(args[0]);
    if (['clear', 'rain', 'thunder', '晴天', '下雨', '雷雨', '晴', '雨']
        .indexOf(args[0].toLowerCase()) < 0) {
      return commandError('未知的天氣：' + args[0] +
        '（clear / rain / thunder）');
    }
    var duration = args[1] ? parseFloat(args[1]) : null;
    var result = setWeather(world, type, duration,
      { rng: ctx.rng, player: player });
    return commandOk(result.message, result);
  }

  function cmdSpawnpoint(world, player, args) {
    if (args.length >= 3) {
      var pos = parsePosition(args, 0, player);
      if (!pos) return commandError('座標格式錯誤');
      var result = setSpawnPoint(player, pos.x, pos.y, pos.z,
        { world: world });
      return commandOk(result.message, result);
    }
    var here = setSpawnPoint(player, player.x, player.y, player.z,
      { world: world });
    return commandOk(here.message, here);
  }

  function cmdKill(world, player, args, ctx) {
    var targets = args[0] ?
      resolveTargets(args[0], player, world, ctx) : [player];
    if (!targets.length) return commandError('找不到目標');
    var messages = [];
    targets.forEach(function (target) {
      if (target === player || target.inventory) {
        var death = killPlayer(target, 'command', { world: world });
        messages.push(death.message);
      } else {
        target.health = 0;
        target.dead = true;
        messages.push((target.zh || target.name || '生物') + ' 已死亡');
      }
    });
    return { ok: true, message: messages.join('\n'), messages: messages };
  }

  function cmdHeal(world, player, args, ctx) {
    var targets = args[0] ?
      resolveTargets(args[0], player, world, ctx) : [player];
    if (!targets.length) return commandError('找不到目標玩家');
    targets.forEach(function (target) {
      if (target.dead) respawnPlayer(target, world);
      target.health = effectiveMaxHealth(target);
      target.onFire = 0;
      target.freeze = 0;
    });
    return commandOk('已回復 ' + targets.length + ' 名玩家的生命');
  }

  function cmdFeed(world, player, args, ctx) {
    var targets = args[0] ?
      resolveTargets(args[0], player, world, ctx) : [player];
    if (!targets.length) return commandError('找不到目標玩家');
    targets.forEach(function (target) {
      target.hunger = 20;
      target.saturation = 20;
      target.exhaustion = 0;
    });
    return commandOk('已填飽 ' + targets.length + ' 名玩家的肚子');
  }

  function cmdXp(world, player, args, ctx) {
    var action = (args[0] || 'query').toLowerCase();
    if (action === 'query' || action === '查詢') {
      var progress = xpProgress(player);
      return commandOk(player.name + ' 目前 ' + progress.level +
        ' 級（總經驗 ' + player.xp + '，距離下一級還差 ' +
        (progress.needed - progress.intoLevel) + '）',
        { level: progress.level, xp: player.xp });
    }
    var value = parseInt(args[1], 10);
    if (!isNum(value)) return commandError('請輸入數值');
    var asLevels = args[2] && /level|級/.test(args[2]);
    if (action === 'add' || action === '增加') {
      if (asLevels) {
        var targetLevel = Math.max(0, player.level + value);
        setLevel(player, targetLevel, { world: world });
        return commandOk('已增加 ' + value + ' 級，目前 ' +
          player.level + ' 級', { level: player.level });
      }
      var added = addXp(player, value, { world: world });
      return commandOk('已增加 ' + value + ' 經驗，目前 ' +
        added.level + ' 級', added);
    }
    if (action === 'set' || action === '設定') {
      if (asLevels) {
        setLevel(player, value, { world: world });
        return commandOk('等級已設定為 ' + player.level + ' 級',
          { level: player.level });
      }
      var set = setXp(player, value, { world: world });
      return commandOk('總經驗已設定為 ' + set.xp + '（' +
        set.level + ' 級）', set);
    }
    return commandError('用法：' + COMMANDS.xp.usage);
  }

  function cmdEffect(world, player, args, ctx) {
    var action = (args[0] || '').toLowerCase();
    if (action === 'clear' || action === '清除') {
      var clearTargets = args[1] ?
        resolveTargets(args[1], player, world, ctx) : [player];
      var total = 0;
      clearTargets.forEach(function (target) {
        total += clearEffects(target, { world: world }).cleared;
      });
      return commandOk('已清除 ' + total + ' 個狀態效果');
    }
    if (action === 'give' || action === '給予') {
      var effectId = args[1];
      if (!effectId || !EFFECTS[effectId]) {
        var suggestion = suggestName(effectId || '',
          Object.keys(EFFECTS));
        return commandError('未知的效果：' + effectId +
          (suggestion ? '（你是不是指 ' + suggestion + '？）' : ''));
      }
      var seconds = args[2] ? parseFloat(args[2]) :
        EFFECTS[effectId].defaultSeconds;
      var amplifier = args[3] ? parseInt(args[3], 10) : 0;
      var result = applyEffect(player, effectId, seconds, amplifier,
        { world: world, source: 'command' });
      if (!result.ok) return commandError(result.message);
      return commandOk('已給予效果：' +
        effectDisplayName(effectId, amplifier) + '（' +
        seconds + ' 秒）');
    }
    if (action === 'list' || action === '列表') {
      var list = listEffects(player);
      if (!list.length) return commandOk('目前沒有任何狀態效果');
      var lines = list.map(function (e) {
        return e.zh + ' — 剩餘 ' +
          (e.remaining === Infinity ? '無限' :
            Math.ceil(e.remaining) + ' 秒');
      });
      return { ok: true, message: lines.join('\n'), messages: lines };
    }
    return commandError('用法：' + COMMANDS.effect.usage);
  }

  function cmdGamerule(world, player, args) {
    if (!args[0]) {
      var lines = listGamerules(world).map(function (rule) {
        return rule.name + '（' + rule.zh + '）= ' + rule.value;
      });
      return { ok: true, message: lines.join('\n'), messages: lines };
    }
    if (args[1] === undefined) {
      if (!GAMERULES[args[0]]) {
        return commandError('未知的遊戲規則：' + args[0]);
      }
      return commandOk(args[0] + '（' + GAMERULES[args[0]].zh +
        '）= ' + getGamerule(world, args[0]));
    }
    var result = setGamerule(world, args[0], args[1]);
    return result.ok ? commandOk(result.message, result) :
      commandError(result.message);
  }

  function cmdDifficulty(world, player, args) {
    if (!args[0]) {
      var current = difficultyOf(world, player);
      return commandOk('目前難度：' + DIFFICULTIES[current].zh);
    }
    var difficulty = normalizeDifficulty(args[0]);
    if (['peaceful', 'easy', 'normal', 'hard', '和平', '簡單', '普通',
        '困難', '0', '1', '2', '3']
        .indexOf(args[0].toLowerCase()) < 0) {
      return commandError('未知的難度：' + args[0]);
    }
    if (world) world.difficulty = difficulty;
    player.difficulty = difficulty;
    return commandOk('難度已設定為' + DIFFICULTIES[difficulty].zh,
      { difficulty: difficulty });
  }

  function cmdSummon(world, player, args, ctx) {
    if (!args[0]) return commandError('用法：' + COMMANDS.summon.usage);
    var type = args[0].replace(/^minecraft:/, '');
    var pos = { x: player.x, y: player.y, z: player.z };
    if (args.length >= 4) {
      pos = parsePosition(args, 1, player);
      if (!pos) return commandError('座標格式錯誤');
    }
    var entity = null;
    if (typeof ctx.spawnMob === 'function') {
      entity = ctx.spawnMob(type, pos.x, pos.y, pos.z);
    } else if (world && typeof world.spawnMob === 'function') {
      entity = world.spawnMob(type, pos.x, pos.y, pos.z);
    } else if (typeof V.spawnMob === 'function') {
      entity = V.spawnMob(world, type, pos.x, pos.y, pos.z);
    }
    if (!entity) {
      entity = { type: type, x: pos.x, y: pos.y, z: pos.z,
        health: 20, dead: false, summoned: true };
      if (world) {
        if (!Array.isArray(world.entities)) world.entities = [];
        world.entities.push(entity);
      }
    }
    emit(player, world, 'summon', { type: type, x: pos.x, y: pos.y,
      z: pos.z });
    return commandOk('已召喚 ' + type + ' 於 ' + pos.x.toFixed(1) +
      ', ' + pos.y.toFixed(1) + ', ' + pos.z.toFixed(1),
      { entity: entity });
  }

  function cmdSetblock(world, player, args) {
    if (args.length < 4) {
      return commandError('用法：' + COMMANDS.setblock.usage);
    }
    var pos = parsePosition(args, 0, player);
    if (!pos) return commandError('座標格式錯誤');
    var block = resolveBlock(args[3]);
    if (!block) return commandError('未知的方塊：' + args[3]);
    var previous = worldGetBlock(world, pos.x, pos.y, pos.z);
    if (!worldSetBlock(world, pos.x, pos.y, pos.z, block.id)) {
      return commandError('此世界不支援放置方塊');
    }
    return commandOk('已在 ' + Math.floor(pos.x) + ', ' +
      Math.floor(pos.y) + ', ' + Math.floor(pos.z) + ' 放置 ' +
      args[3], { previous: previous, block: block.id });
  }

  /*
   * /fill：模式 replace（預設）/ keep（只填空氣）/
   * hollow（空心）/ outline（外殼）/ destroy（同 replace 並回報掉落數）
   * 體積上限 32768，回傳 undo 資訊供 V.undoFill 還原。
   */
  function cmdFill(world, player, args) {
    if (args.length < 7) {
      return commandError('用法：' + COMMANDS.fill.usage);
    }
    var from = parsePosition(args, 0, player);
    var to = parsePosition(args, 3, player);
    if (!from || !to) return commandError('座標格式錯誤');
    var block = resolveBlock(args[6]);
    if (!block) return commandError('未知的方塊：' + args[6]);
    var mode = (args[7] || 'replace').toLowerCase();
    if (['replace', 'keep', 'hollow', 'outline', 'destroy']
        .indexOf(mode) < 0) {
      return commandError('未知的填充模式：' + mode);
    }
    var x1 = Math.floor(Math.min(from.x, to.x));
    var x2 = Math.floor(Math.max(from.x, to.x));
    var y1 = Math.floor(Math.min(from.y, to.y));
    var y2 = Math.floor(Math.max(from.y, to.y));
    var z1 = Math.floor(Math.min(from.z, to.z));
    var z2 = Math.floor(Math.max(from.z, to.z));
    var volume = (x2 - x1 + 1) * (y2 - y1 + 1) * (z2 - z1 + 1);
    if (volume > FILL_VOLUME_CAP) {
      return commandError('填充體積 ' + volume + ' 超過上限 ' +
        FILL_VOLUME_CAP + '，請縮小範圍');
    }
    if (!world || typeof world.setBlock !== 'function') {
      return commandError('此世界不支援放置方塊');
    }
    var undo = [];
    var changed = 0;
    for (var x = x1; x <= x2; x++) {
      for (var y = y1; y <= y2; y++) {
        for (var z = z1; z <= z2; z++) {
          var onShell = x === x1 || x === x2 || y === y1 || y === y2 ||
            z === z1 || z === z2;
          var targetId = block.id;
          if (mode === 'hollow' && !onShell) targetId = 0;
          if (mode === 'outline' && !onShell) continue;
          var previous = worldGetBlock(world, x, y, z);
          if (mode === 'keep' && previous !== 0) continue;
          if (previous === targetId) continue;
          undo.push({ x: x, y: y, z: z, id: previous });
          worldSetBlock(world, x, y, z, targetId);
          changed++;
        }
      }
    }
    return commandOk('已填充 ' + changed + ' 個方塊（模式：' + mode +
      '）', {
        changed: changed, volume: volume, mode: mode,
        undo: { blocks: undo, block: block.id, mode: mode }
      });
  }

  function undoFill(world, undo) {
    if (!world || !undo || !Array.isArray(undo.blocks)) {
      return { ok: false, message: '沒有可還原的填充紀錄' };
    }
    var restored = 0;
    for (var i = 0; i < undo.blocks.length; i++) {
      var entry = undo.blocks[i];
      if (worldSetBlock(world, entry.x, entry.y, entry.z, entry.id)) {
        restored++;
      }
    }
    return { ok: true, restored: restored,
      message: '已還原 ' + restored + ' 個方塊' };
  }
  V.undoFill = undoFill;

  function cmdClear(world, player, args, ctx) {
    var targets = [player];
    var index = 0;
    if (args[0] && (args[0][0] === '@' ||
        resolveTargets(args[0], player, world, ctx).length &&
        !itemDef(args[0]))) {
      var found = resolveTargets(args[0], player, world, ctx);
      if (found.length) {
        targets = found;
        index = 1;
      }
    }
    var itemId = args[index] ? resolveItemId(args[index]) : null;
    var maxCount = args[index + 1] ?
      parseInt(args[index + 1], 10) : undefined;
    var cleared = 0;
    targets.forEach(function (target) {
      cleared += clearInventory(target, itemId, maxCount);
    });
    if (cleared === 0) {
      return commandOk(itemId ?
        '背包裡沒有 ' + itemDisplayName(itemId) : '背包已經是空的');
    }
    return commandOk('已清除 ' + cleared + ' 個物品',
      { cleared: cleared });
  }

  function cmdScoreboard(world, player, args, ctx) {
    var section = (args[0] || '').toLowerCase();
    if (section === 'objectives') {
      var action = (args[1] || 'list').toLowerCase();
      if (action === 'add') {
        if (!args[2] || !args[3]) {
          return commandError(
            '用法：/scoreboard objectives add <名稱> <準則> [顯示名]');
        }
        var added = addObjective(world, args[2], args[3],
          args.slice(4).join(' ') || null);
        return added.ok ? commandOk(added.message) :
          commandError(added.message);
      }
      if (action === 'remove') {
        var removed = removeObjective(world, args[2]);
        return removed.ok ? commandOk(removed.message) :
          commandError(removed.message);
      }
      if (action === 'setdisplay') {
        var display = setDisplayObjective(world, args[2],
          args[3] || null);
        return display.ok ? commandOk(display.message) :
          commandError(display.message);
      }
      var board = ensureScoreboard(world);
      var names = Object.keys(board.objectives);
      return commandOk(names.length ?
        '計分目標：' + names.join('、') : '尚無任何計分目標');
    }
    if (section === 'players') {
      var op = (args[1] || '').toLowerCase();
      var holder = args[2] === '@s' ? player.name : args[2];
      var objective = args[3];
      var value = parseInt(args[4], 10);
      if (!holder || !objective) {
        return commandError(
          '用法：/scoreboard players set|add|get <對象> <目標> [值]');
      }
      if (op === 'set') {
        var set = setScore(world, objective, holder, value);
        return set.ok ? commandOk(holder + ' 的 ' + objective +
          ' 已設定為 ' + set.value) : commandError(set.message);
      }
      if (op === 'add') {
        var add = addScore(world, objective, holder, value);
        return add.ok ? commandOk(holder + ' 的 ' + objective +
          ' 現在是 ' + add.value) : commandError(add.message);
      }
      if (op === 'get') {
        var score = getScore(world, objective, holder);
        return commandOk(score === null ?
          holder + ' 在 ' + objective + ' 尚無分數' :
          holder + ' 的 ' + objective + ' = ' + score);
      }
    }
    return commandError('用法：' + COMMANDS.scoreboard.usage);
  }

  /* ===================================================== 釣魚 lite */

  var FISHING_LOOT = {
    fish: [
      { id: 'cod', zh: '鱈魚', weight: 60 },
      { id: 'salmon', zh: '鮭魚', weight: 25 },
      { id: 'tropical_fish', zh: '熱帶魚', weight: 2 },
      { id: 'pufferfish', zh: '河豚', weight: 13 }
    ],
    junk: [
      { id: 'lily_pad', zh: '睡蓮', weight: 17 },
      { id: 'bowl', zh: '碗', weight: 10 },
      { id: 'leather', zh: '皮革', weight: 10 },
      { id: 'leather_boots', zh: '皮革靴子', weight: 10 },
      { id: 'rotten_flesh', zh: '腐肉', weight: 10 },
      { id: 'stick', zh: '木棒', weight: 5 },
      { id: 'string', zh: '線', weight: 5 },
      { id: 'potion_water', zh: '水瓶', weight: 10 },
      { id: 'bone', zh: '骨頭', weight: 10 },
      { id: 'ink_sac', zh: '墨囊', weight: 1 },
      { id: 'tripwire_hook', zh: '絆線鉤', weight: 10 },
      { id: 'bamboo', zh: '竹子', weight: 2 }
    ],
    treasure: [
      { id: 'bow_enchanted', zh: '附魔弓', weight: 1 },
      { id: 'enchanted_book', zh: '附魔書', weight: 1 },
      { id: 'fishing_rod_enchanted', zh: '附魔釣竿', weight: 1 },
      { id: 'name_tag', zh: '命名牌', weight: 1 },
      { id: 'nautilus_shell', zh: '鸚鵡螺殼', weight: 1 },
      { id: 'saddle', zh: '鞍', weight: 1 }
    ]
  };
  V.FISHING_LOOT = FISHING_LOOT;

  function weightedPick(list, rng) {
    var total = 0;
    for (var i = 0; i < list.length; i++) total += list[i].weight;
    var roll = rng() * total;
    for (var j = 0; j < list.length; j++) {
      roll -= list[j].weight;
      if (roll <= 0) return list[j];
    }
    return list[list.length - 1];
  }

  function nearWater(player, world, opts) {
    if (opts && opts.inWater !== undefined) return !!opts.inWater;
    if (!world || typeof world.getBlock !== 'function') return true;
    var water = blockId('water');
    for (var dx = -4; dx <= 4; dx++) {
      for (var dz = -4; dz <= 4; dz++) {
        for (var dy = -2; dy <= 1; dy++) {
          if (worldGetBlock(world, player.x + dx, player.y + dy,
              player.z + dz) === water) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /*
   * 拋竿。opts: {rng, inWater, openWater, lure（餌釣等級）}
   * 狀態存 player.fishing，由 tickFishing 推進、reelFishing 收竿。
   */
  function castFishing(player, world, rng, opts) {
    opts = opts || {};
    if (!player || player.dead) {
      return { ok: false, message: '現在無法釣魚' };
    }
    if (player.fishing && player.fishing.state !== 'idle') {
      return reelFishing(player, world, rng, opts);
    }
    if (!nearWater(player, world, opts)) {
      return { ok: false, message: '附近沒有水，無法釣魚' };
    }
    var rand = resolveRng(rng || opts.rng, world);
    var held = heldSlot(player);
    var lure = intOr(opts.lure, enchantLevel(held, 'lure'));
    var wait = 5 + rand() * 25;
    wait -= lure * 5;
    if (weatherInfo(world).isRaining) wait *= 0.75;
    if (opts.openWater) wait *= 0.85;
    wait = Math.max(1, wait);
    player.fishing = {
      state: 'waiting',
      timer: wait,
      biteWindow: 0,
      x: player.x, y: player.y, z: player.z,
      openWater: !!opts.openWater,
      lure: lure
    };
    emit(player, world, 'fishing-cast', { wait: wait });
    return { ok: true, state: 'waiting', wait: wait,
      message: '拋出釣竿，靜待魚兒上鉤……' };
  }
  V.castFishing = castFishing;

  function tickFishing(player, world, dt, rng) {
    if (!player || !player.fishing ||
        player.fishing.state === 'idle') {
      return null;
    }
    dt = clamp(numOr(dt, 0.05), 0, 1);
    var fishing = player.fishing;
    /* 移動太遠自動收竿 */
    var dx = player.x - fishing.x;
    var dz = player.z - fishing.z;
    if (dx * dx + dz * dz > 1024) {
      player.fishing = null;
      return { type: 'fishing-cancelled', reason: 'too-far' };
    }
    if (fishing.state === 'waiting') {
      fishing.timer -= dt;
      if (fishing.timer <= 0) {
        fishing.state = 'bite';
        fishing.biteWindow = 0.5 + resolveRng(rng, world)() * 0.5;
        emit(player, world, 'fishing-bite', {
          toast: '有魚上鉤了，快收竿！'
        });
        return { type: 'fishing-bite' };
      }
      return { type: 'fishing-waiting', remaining: fishing.timer };
    }
    if (fishing.state === 'bite') {
      fishing.biteWindow -= dt;
      if (fishing.biteWindow <= 0) {
        /* 魚跑了，重新等待 */
        var rand = resolveRng(rng, world);
        fishing.state = 'waiting';
        fishing.timer = 5 + rand() * 20;
        emit(player, world, 'fishing-escaped', {
          toast: '魚跑掉了……'
        });
        return { type: 'fishing-escaped' };
      }
      return { type: 'fishing-bite', remaining: fishing.biteWindow };
    }
    return null;
  }
  V.tickFishing = tickFishing;

  function rollFishingLoot(player, rng, opts) {
    opts = opts || {};
    var rand = resolveRng(rng, null);
    var luck = luckLevel(player) + intOr(opts.luck, 0);
    /* 基礎機率：魚 85%、垃圾 10%、寶藏 5%；幸運每級調整 */
    var treasureChance = clamp(0.05 + luck * 0.021, 0, 0.5);
    var junkChance = clamp(0.10 - luck * 0.019, 0.01, 0.9);
    var roll = rand();
    var category;
    if (roll < treasureChance) category = 'treasure';
    else if (roll < treasureChance + junkChance) category = 'junk';
    else category = 'fish';
    var entry = weightedPick(FISHING_LOOT[category], rand);
    return { category: category, id: entry.id, zh: entry.zh, count: 1 };
  }
  V.rollFishingLoot = rollFishingLoot;

  function reelFishing(player, world, rng, opts) {
    opts = opts || {};
    if (!player || !player.fishing ||
        player.fishing.state === 'idle') {
      return { ok: false, message: '尚未拋竿' };
    }
    var state = player.fishing.state;
    player.fishing = null;
    addExhaustion(player, 'fish', 1, { silent: true });
    if (state !== 'bite') {
      emit(player, world, 'fishing-reel-empty', {});
      return { ok: true, caught: null, message: '收竿了，什麼也沒釣到' };
    }
    var rand = resolveRng(rng || opts.rng, world);
    var loot = rollFishingLoot(player, rand, opts);
    var added = addItem(player, loot.id, loot.count);
    var xp = 1 + Math.floor(rand() * 6);
    addXp(player, xp, { world: world, silent: true });
    incStat(player, 'fishCaught', 1, { silent: true });
    if (loot.category === 'treasure') {
      incStat(player, 'treasureFished', 1, { silent: true });
    } else if (loot.category === 'junk') {
      incStat(player, 'junkFished', 1, { silent: true });
    }
    var held = heldSlot(player);
    if (held && isNum(held.durability)) held.durability -= 1;
    var message = '釣到了' + loot.zh + '！（+' + xp + ' 經驗）';
    emit(player, world, 'fishing-caught', {
      loot: loot, xp: xp, toast: message, icon: loot.id
    });
    checkAchievements(player, 'fish', { world: world, loot: loot });
    checkAchievements(player, 'stat', { world: world });
    return {
      ok: true, caught: loot, xp: xp,
      added: added.added, leftover: added.leftover,
      message: added.leftover > 0 ?
        message + '（背包已滿，物品掉在地上）' : message
    };
  }
  V.reelFishing = reelFishing;

  /* ===================================================== 村民交易輔助 */

  var VILLAGER_LEVELS = [
    { level: 1, zh: '新手', xpNeeded: 0 },
    { level: 2, zh: '學徒', xpNeeded: 10 },
    { level: 3, zh: '老手', xpNeeded: 70 },
    { level: 4, zh: '專家', xpNeeded: 150 },
    { level: 5, zh: '大師', xpNeeded: 250 }
  ];
  V.VILLAGER_LEVELS = VILLAGER_LEVELS;

  function villagerLevelForXp(xp) {
    var level = 1;
    for (var i = 0; i < VILLAGER_LEVELS.length; i++) {
      if (xp >= VILLAGER_LEVELS[i].xpNeeded) {
        level = VILLAGER_LEVELS[i].level;
      }
    }
    return level;
  }
  V.villagerLevelForXp = villagerLevelForXp;

  function createTradeOffer(costA, result, opts) {
    opts = opts || {};
    return {
      costA: costA, /* {id, count} */
      costB: opts.costB || null,
      result: result, /* {id, count} */
      uses: 0,
      maxUses: intOr(opts.maxUses, 12),
      villagerXp: intOr(opts.villagerXp, 2),
      priceMultiplier: numOr(opts.priceMultiplier, 0.05),
      demand: 0,
      locked: false
    };
  }
  V.createTradeOffer = createTradeOffer;

  /* 價格受需求、村莊英雄、好感影響（示意） */
  function tradePrice(player, offer) {
    var base = offer.costA.count;
    var demandAdjust = Math.floor(base * offer.demand *
      offer.priceMultiplier);
    var price = base + demandAdjust;
    var hero = getEffect(player, 'hero_of_the_village');
    if (hero) {
      price -= Math.floor(price * (0.3 + hero.amplifier * 0.0625));
    }
    return clamp(price, 1, 64);
  }
  V.tradePrice = tradePrice;

  function canAffordTrade(player, offer) {
    if (!offer || offer.locked || offer.uses >= offer.maxUses) {
      return { ok: false, reason: '此交易已售罄，等待村民補貨' };
    }
    var price = tradePrice(player, offer);
    if (countItem(player, offer.costA.id) < price) {
      return { ok: false,
        reason: itemDisplayName(offer.costA.id) + '不足（需要 ' +
          price + '）' };
    }
    if (offer.costB &&
        countItem(player, offer.costB.id) < offer.costB.count) {
      return { ok: false,
        reason: itemDisplayName(offer.costB.id) + '不足' };
    }
    return { ok: true, price: price };
  }
  V.canAffordTrade = canAffordTrade;

  function executeTrade(villager, player, offerIndex, opts) {
    opts = opts || {};
    if (!villager || !Array.isArray(villager.offers)) {
      return { ok: false, message: '這位村民沒有交易選項' };
    }
    var offer = villager.offers[offerIndex];
    if (!offer) return { ok: false, message: '無效的交易選項' };
    var check = canAffordTrade(player, offer);
    if (!check.ok) return { ok: false, message: check.reason };
    removeItem(player, offer.costA.id, check.price);
    if (offer.costB) removeItem(player, offer.costB.id, offer.costB.count);
    var added = addItem(player, offer.result.id, offer.result.count);
    offer.uses++;
    offer.demand = Math.min(10, offer.demand + 1);
    if (offer.uses >= offer.maxUses) offer.locked = true;
    villager.xp = (villager.xp || 0) + offer.villagerXp;
    var newLevel = villagerLevelForXp(villager.xp);
    var leveledUp = newLevel > (villager.level || 1);
    villager.level = newLevel;
    var playerXp = 3 + Math.floor(resolveRng(opts.rng, opts.world)() * 4);
    addXp(player, playerXp, { world: opts.world, silent: true });
    incStat(player, 'tradesDone', 1, { silent: true });
    emit(player, opts.world, 'trade', {
      result: offer.result, price: check.price,
      villagerLevel: newLevel
    });
    checkAchievements(player, 'trade', { world: opts.world });
    checkAchievements(player, 'stat', { world: opts.world });
    return {
      ok: true,
      result: offer.result,
      price: check.price,
      added: added.added,
      leftover: added.leftover,
      villagerLevel: newLevel,
      villagerLeveledUp: leveledUp,
      message: '交易完成：獲得 ' +
        itemDisplayName(offer.result.id) + ' x' + offer.result.count +
        (leveledUp ? '，村民升級為' +
          VILLAGER_LEVELS[newLevel - 1].zh + '！' : '')
    };
  }
  V.executeTrade = executeTrade;

  /* 村民補貨：每天兩次（由 UI/世界計時呼叫），需求衰減 */
  function restockVillager(villager) {
    if (!villager || !Array.isArray(villager.offers)) return 0;
    var restocked = 0;
    villager.offers.forEach(function (offer) {
      if (offer.locked || offer.uses > 0) {
        offer.uses = 0;
        offer.locked = false;
        offer.demand = Math.max(0, offer.demand - 1);
        restocked++;
      }
    });
    return restocked;
  }
  V.restockVillager = restockVillager;

  /* ===================================================== 地圖物品 lite */

  var MAP_FALLBACK_COLORS = {
    0: null, 12: '#3f76e4', 13: '#d45a12', 38: '#2d6a1e',
    46: '#5d3a1a', 59: '#b03030', 85: '#8a3b12', 97: '#6b4a2a'
  };

  function blockMapColor(id) {
    var def = blockDef(id);
    if (def) {
      if (def.mapColor) return def.mapColor;
      if (def.color) return def.color;
      if (Array.isArray(def.colors) && def.colors[0]) return def.colors[0];
      var text = ((def.key || '') + ' ' + (def.zh || '')).toLowerCase();
      if (/grass|草/.test(text)) return '#7cbd51';
      if (/sand|沙/.test(text)) return '#dcd29b';
      if (/stone|cobble|石/.test(text)) return '#7d7d7d';
      if (/log|wood|plank|木/.test(text)) return '#8a6b42';
      if (/leaves|葉/.test(text)) return '#3e7a28';
      if (/snow|雪/.test(text)) return '#f2fbfb';
      if (/dirt|泥土/.test(text)) return '#79553a';
      if (/water|水/.test(text)) return '#3f76e4';
      if (/lava|熔岩/.test(text)) return '#d45a12';
    }
    return MAP_FALLBACK_COLORS[id] || '#9a9a9a';
  }
  V.blockMapColor = blockMapColor;

  function shadeColor(hex, factor) {
    if (!hex || hex[0] !== '#' || hex.length < 7) return hex;
    var r = clamp(Math.round(parseInt(hex.slice(1, 3), 16) * factor),
      0, 255);
    var g = clamp(Math.round(parseInt(hex.slice(3, 5), 16) * factor),
      0, 255);
    var b = clamp(Math.round(parseInt(hex.slice(5, 7), 16) * factor),
      0, 255);
    function part(v) {
      var s = v.toString(16);
      return s.length < 2 ? '0' + s : s;
    }
    return '#' + part(r) + part(g) + part(b);
  }

  /*
   * 地圖資料：128x128 像素，每像素代表 2^scale 格。
   * colors 為列優先陣列，null 表示未探索。
   */
  function createMapData(centerX, centerZ, scale, opts) {
    opts = opts || {};
    var size = intOr(opts.size, 128);
    var colors = [];
    for (var i = 0; i < size * size; i++) colors.push(null);
    return {
      type: 'map',
      centerX: numOr(centerX, 0),
      centerZ: numOr(centerZ, 0),
      scale: clamp(intOr(scale, 0), 0, 4),
      size: size,
      colors: colors,
      heights: [],
      markers: [],
      explored: 0,
      locked: false
    };
  }
  V.createMapData = createMapData;

  function mapBlocksPerPixel(map) {
    return Math.pow(2, map.scale);
  }

  function worldToMap(map, x, z) {
    var per = mapBlocksPerPixel(map);
    var half = map.size / 2;
    return {
      px: Math.floor((x - map.centerX) / per + half),
      pz: Math.floor((z - map.centerZ) / per + half)
    };
  }
  V.worldToMap = worldToMap;

  function mapToWorld(map, px, pz) {
    var per = mapBlocksPerPixel(map);
    var half = map.size / 2;
    return {
      x: map.centerX + (px - half) * per,
      z: map.centerZ + (pz - half) * per
    };
  }
  V.mapToWorld = mapToWorld;

  function surfaceBlockAt(world, x, z, topY) {
    var top = isNum(topY) ? topY :
      (isNum(world.height) ? world.height : 128);
    for (var y = top; y > -64; y--) {
      var id = worldGetBlock(world, x, y, z);
      if (id !== 0) return { id: id, y: y };
    }
    return null;
  }

  /*
   * 更新地圖：以玩家為中心半徑內取樣地表顏色，
   * 依與北鄰高度差做地形陰影。回傳新探索像素數。
   */
  function updateMap(map, world, player, opts) {
    opts = opts || {};
    if (!map || map.locked || !world ||
        typeof world.getBlock !== 'function') {
      return { updated: 0, explored: map ? map.explored : 0 };
    }
    var radius = intOr(opts.radius, 16);
    var center = worldToMap(map, player.x, player.z);
    var updated = 0;
    for (var pz = center.pz - radius; pz <= center.pz + radius; pz++) {
      if (pz < 0 || pz >= map.size) continue;
      for (var px = center.px - radius; px <= center.px + radius; px++) {
        if (px < 0 || px >= map.size) continue;
        var pos = mapToWorld(map, px, pz);
        var surface = surfaceBlockAt(world, pos.x, pos.z, opts.topY);
        if (!surface) continue;
        var index = pz * map.size + px;
        var north = surfaceBlockAt(world, pos.x,
          pos.z - mapBlocksPerPixel(map), opts.topY);
        var factor = 1;
        if (north) {
          if (surface.y > north.y) factor = 1.15;
          else if (surface.y < north.y) factor = 0.85;
        }
        var color = shadeColor(blockMapColor(surface.id), factor);
        if (map.colors[index] === null) map.explored++;
        if (map.colors[index] !== color) {
          map.colors[index] = color;
          updated++;
        }
        map.heights[index] = surface.y;
      }
    }
    var total = map.size * map.size;
    if (map.explored >= total && !map.completed) {
      map.completed = true;
      emit(player, world, 'map-complete', {
        toast: '地圖探索完成！', icon: 'filled_map'
      });
      checkAchievements(player, 'map_complete', { world: world });
    }
    return { updated: updated, explored: map.explored,
      fraction: map.explored / total };
  }
  V.updateMap = updateMap;

  function addMapMarker(map, x, z, type, name) {
    var pos = worldToMap(map, x, z);
    var marker = {
      x: x, z: z, px: pos.px, pz: pos.pz,
      type: type || 'marker', name: name || ''
    };
    map.markers.push(marker);
    return marker;
  }
  V.addMapMarker = addMapMarker;

  /* 地圖縮放：scale+1 覆蓋四倍面積，已探索內容清除重繪 */
  function zoomOutMap(map) {
    if (map.scale >= 4) {
      return { ok: false, message: '地圖已達最大縮放' };
    }
    map.scale++;
    for (var i = 0; i < map.colors.length; i++) map.colors[i] = null;
    map.heights = [];
    map.explored = 0;
    map.completed = false;
    map.markers.forEach(function (marker) {
      var pos = worldToMap(map, marker.x, marker.z);
      marker.px = pos.px;
      marker.pz = pos.pz;
    });
    return { ok: true, scale: map.scale,
      message: '地圖縮放等級：' + map.scale + '（每像素 ' +
        mapBlocksPerPixel(map) + ' 格）' };
  }
  V.zoomOutMap = zoomOutMap;

  function serializeMap(map) {
    return deepClone(map);
  }
  V.serializeMap = serializeMap;

  /* ===================================================== 玩家總 tick 與 HUD */

  /*
   * UI 主迴圈每幀呼叫：效果、環境、釣魚、計分板同步。
   * opts 透傳給 tickEnvironment（inWater 等感測覆寫）。
   */
  function tickPlayer(player, world, dt, opts) {
    opts = opts || {};
    var events = [];
    if (!player) return events;
    events = events.concat(tickEffects(player, dt, world));
    if (!player.dead) {
      events = events.concat(tickEnvironment(player, world, dt, opts));
    }
    if (!player.dead && player.fishing) {
      var fishingEvent = tickFishing(player, world, dt, opts.rng);
      if (fishingEvent) events.push(fishingEvent);
    }
    if (world && world.scoreboard) syncScoreboard(world, player);
    return events;
  }
  V.tickPlayer = tickPlayer;

  /* HUD 彙總：愛心/飢餓/盔甲圖示數、經驗條、空氣泡泡、效果列 */
  function playerHud(player, world) {
    var maxHealth = effectiveMaxHealth(player);
    var armor = armorTotals(player);
    var progress = xpProgress(player);
    var info = world ? timeInfo(world) : null;
    var weather = world ? weatherInfo(world) : null;
    return {
      hearts: Math.ceil(clamp(player.health, 0, maxHealth) / 2),
      halfHeart: player.health % 2 >= 1 && player.health > 0,
      maxHearts: Math.ceil(maxHealth / 2),
      absorptionHearts: Math.ceil((player.absorption || 0) / 2),
      hungerIcons: Math.ceil(clamp(player.hunger, 0, 20) / 2),
      saturation: player.saturation,
      armorIcons: Math.ceil(armor.points / 2),
      armorPoints: armor.points,
      airBubbles: player._headInWater ?
        Math.ceil(clamp(player.air, 0, 300) / 30) : 10,
      showAir: !!player._headInWater,
      level: progress.level,
      xpFraction: progress.fraction,
      effects: listEffects(player),
      mode: player.mode,
      modeZh: GAME_MODES[player.mode].zh,
      canSprint: canSprint(player),
      onFire: player.onFire > 0,
      freezeFraction: clamp((player.freeze || 0) / 140, 0, 1),
      clock: info ? info.clockString : null,
      phaseZh: info ? info.phaseZh : null,
      weatherZh: weather ? weather.zh : null,
      heldItem: heldSlot(player),
      selectedSlot: player.inventory && !Array.isArray(player.inventory) ?
        intOr(player.inventory.selected, 0) : 0
    };
  }
  V.playerHud = playerHud;

  /* 供 UI 顯示的玩家摘要文字 */
  function playerSummary(player, world) {
    var hud = playerHud(player, world);
    var lines = [
      player.name + '（' + hud.modeZh + '）',
      '生命 ' + Math.ceil(player.health) + '/' +
        effectiveMaxHealth(player) +
        (player.absorption > 0 ?
          '（+' + Math.ceil(player.absorption) + ' 吸收）' : ''),
      '飢餓 ' + Math.floor(player.hunger) + '/20' +
        '　盔甲 ' + hud.armorPoints,
      '等級 ' + hud.level + '（經驗 ' + player.xp + '）',
      '位置 ' + player.x.toFixed(1) + ', ' + player.y.toFixed(1) +
        ', ' + player.z.toFixed(1)
    ];
    if (hud.effects.length) {
      lines.push('效果：' + hud.effects.map(function (e) {
        return e.zh;
      }).join('、'));
    }
    if (world) {
      lines.push('第 ' + intOr(world.day, 0) + ' 天 ' + hud.clock +
        '（' + hud.phaseZh + '，' + hud.weatherZh + '）');
    }
    return lines.join('\n');
  }
  V.playerSummary = playerSummary;
})();
