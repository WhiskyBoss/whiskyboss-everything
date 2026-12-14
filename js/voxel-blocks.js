var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var V = KOS.voxel || (KOS.voxel = {});

  /* ============================================================
   * Voxelcraft — block & item registry (first voxel file loaded)
   * ------------------------------------------------------------
   * Owns: canonical block ids, block properties, item registry,
   * tools / armour / food, drop & mining rules, procedural texture
   * descriptors, inventory-stack helpers, effects, enchantments,
   * fire / liquid / light / explosion helpers and registry
   * validation.  Pure logic: loads headlessly in a Node vm with
   * nothing but a stub globalThis.  No DOM is touched here.
   *
   * Shared contract (all voxel-*.js files):
   *   V.CHUNK = 16, V.WORLD_H = 64, V.SEA = 26
   *   chunk data Uint8Array(16*64*16), index = (y*16+z)*16+x
   *   light Uint8Array packed (sky<<4 | block), meta Uint8Array
   *   inventory stack {id:string, count:number, durability?:number}
   *   placeable block item id === block name
   * ============================================================ */

  V.CHUNK = 16;
  V.WORLD_H = 64;
  V.SEA = 26;
  V.CHUNK_AREA = V.CHUNK * V.CHUNK;
  V.CHUNK_VOLUME = V.CHUNK * V.WORLD_H * V.CHUNK;

  /* ---------------- small pure helpers ---------------- */

  function clamp(v, lo, hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }
  function clampInt(v, lo, hi) {
    v = Math.floor(Number(v) || 0);
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }
  function isFiniteNumber(v) {
    return typeof v === 'number' && isFinite(v);
  }
  function has(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }
  function pick(opts, key, fallback) {
    if (opts && has(opts, key) && opts[key] !== undefined) return opts[key];
    return fallback;
  }
  function defaultRng() {
    return Math.random();
  }
  function roll(rng) {
    var r = (typeof rng === 'function') ? rng() : Math.random();
    if (!isFiniteNumber(r)) return 0;
    if (r < 0) return 0;
    if (r >= 1) return 0.999999999;
    return r;
  }
  function randInt(rng, lo, hi) {
    if (hi < lo) return lo;
    return lo + Math.floor(roll(rng) * (hi - lo + 1));
  }
  function hashString(str) {
    var h = 2166136261;
    str = String(str);
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function seededRandom(seed) {
    var state = (seed >>> 0) || 1;
    return function () {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      state >>>= 0;
      return state / 4294967296;
    };
  }
  function lerp(a, b, t) {
    return a + (b - a) * clamp(t, 0, 1);
  }
  function uniqueStrings(list) {
    var seen = {};
    var out = [];
    for (var i = 0; i < list.length; i++) {
      if (!seen[list[i]]) {
        seen[list[i]] = true;
        out.push(list[i]);
      }
    }
    return out;
  }

  V.clamp = clamp;
  V.hashString = hashString;
  V.seededRandom = seededRandom;

  /* ============================================================
   * Block table
   * ------------------------------------------------------------
   * One compact row per canonical id, in id order.  Short keys:
   *   h hardness (-1 unbreakable)   tool preferred tool kind
   *   tier minimum tool tier        req tool required to harvest
   *   light emission 0..15          flam flammable, burn burn ticks
   *   liquid 'water'|'lava'         grav falls under gravity
   *   repl replaceable              climb climbable
   *   slip slipperiness 0..1        bounce restitution 0..1
   *   dmg contact damage per tick   support needs support below
   *   render render type            color minimap hex
   *   tex texture name or [top,side,bottom]
   *   sound sound family            drops drop spec (see computeDrops)
   *   solid / opaque / trans        blast blast resistance
   *   cat creative category         opacity light opacity 0..15
   *   friction / speed / jump       movement modifiers
   *   push piston reaction          fuel furnace fuel ticks
   * Everything omitted is inferred by expandBlock() below, so the
   * expanded V.BLOCKS entries always carry the full field set.
   * ============================================================ */

  var RAW_BLOCKS = [
    /* 0 */ ['air', '空氣', { h: 0, solid: false, opaque: false, trans: true, repl: true, render: 'cube', color: 0x000000, tex: 'air', sound: 'dirt', drops: null, cat: 'misc', opacity: 0 }],
    /* 1 */ ['stone', '石頭', { h: 1.5, tool: 'pickaxe', tier: 0, req: true, color: 0x7d7d7d, tex: 'stone', sound: 'stone', blast: 6, drops: 'cobblestone' }],
    /* 2 */ ['grass', '草方塊', { h: 0.6, tool: 'shovel', color: 0x7cbd4f, tex: ['grass_top', 'grass_side', 'dirt'], sound: 'grass', blast: 0.6, drops: 'dirt', cat: 'nature' }],
    /* 3 */ ['dirt', '泥土', { h: 0.5, tool: 'shovel', color: 0x8a5f3c, tex: 'dirt', sound: 'dirt', blast: 0.5, cat: 'nature' }],
    /* 4 */ ['cobblestone', '鵝卵石', { h: 2, tool: 'pickaxe', tier: 0, req: true, color: 0x6f6f6f, tex: 'cobblestone', sound: 'stone', blast: 6 }],
    /* 5 */ ['planks', '橡木木材', { h: 2, tool: 'axe', flam: true, burn: 300, color: 0xa0824f, tex: 'planks', sound: 'wood', blast: 3, fuel: 300 }],
    /* 6 */ ['log', '橡木原木', { h: 2, tool: 'axe', flam: true, burn: 300, color: 0x6b5334, tex: ['log_top', 'log_side', 'log_top'], sound: 'wood', blast: 2, cat: 'nature', fuel: 300 }],
    /* 7 */ ['leaves', '橡木樹葉', { h: 0.2, tool: 'shears', flam: true, burn: 100, opaque: false, trans: true, color: 0x48b518, tex: 'leaves', sound: 'grass', blast: 0.2, cat: 'nature', opacity: 1, drops: { item: 'sapling', chance: 0.05, bonus: [{ item: 'apple', chance: 0.005 }, { item: 'stick', chance: 0.02, min: 1, max: 2 }] } }],
    /* 8 */ ['sand', '沙', { h: 0.5, tool: 'shovel', grav: true, color: 0xdbd3a0, tex: 'sand', sound: 'sand', blast: 0.5, cat: 'nature' }],
    /* 9 */ ['gravel', '礫石', { h: 0.6, tool: 'shovel', grav: true, color: 0x837f7e, tex: 'gravel', sound: 'sand', blast: 0.6, cat: 'nature', drops: { item: 'flint', chance: 0.1, fallback: 'gravel' } }],
    /* 10 */ ['glass', '玻璃', { h: 0.3, opaque: false, trans: true, color: 0xd8f4f4, tex: 'glass', sound: 'glass', blast: 0.3, drops: null, opacity: 0 }],
    /* 11 */ ['bedrock', '基岩', { h: -1, color: 0x3a3a3a, tex: 'bedrock', sound: 'stone', blast: 3600000, drops: null, push: 'block' }],
    /* 12 */ ['water', '水', { h: 100, solid: false, opaque: false, trans: true, repl: true, liquid: 'water', render: 'liquid', color: 0x2f5fe8, tex: 'water', sound: 'liquid', blast: 100, drops: null, cat: 'nature', opacity: 2, friction: 0.8 }],
    /* 13 */ ['lava', '熔岩', { h: 100, solid: false, opaque: false, trans: true, repl: true, liquid: 'lava', light: 15, dmg: 4, render: 'liquid', color: 0xe2580c, tex: 'lava', sound: 'liquid', blast: 100, drops: null, cat: 'nature', opacity: 0, friction: 0.5 }],
    /* 14 */ ['coal_ore', '煤礦', { h: 3, tool: 'pickaxe', tier: 0, req: true, color: 0x6e6e6e, tex: 'coal_ore', sound: 'stone', blast: 3, cat: 'nature', drops: { item: 'coal', min: 1, max: 1, fortune: 'ore', xp: [0, 2] } }],
    /* 15 */ ['iron_ore', '鐵礦', { h: 3, tool: 'pickaxe', tier: 1, req: true, color: 0x8a7a6e, tex: 'iron_ore', sound: 'stone', blast: 3, cat: 'nature', drops: { item: 'raw_iron', fortune: 'ore' } }],
    /* 16 */ ['gold_ore', '金礦', { h: 3, tool: 'pickaxe', tier: 2, req: true, color: 0x8f7d4a, tex: 'gold_ore', sound: 'stone', blast: 3, cat: 'nature', drops: { item: 'raw_gold', fortune: 'ore' } }],
    /* 17 */ ['diamond_ore', '鑽石礦', { h: 3, tool: 'pickaxe', tier: 2, req: true, color: 0x6e8a8a, tex: 'diamond_ore', sound: 'stone', blast: 3, cat: 'nature', drops: { item: 'diamond', fortune: 'ore', xp: [3, 7] } }],
    /* 18 */ ['redstone_ore', '紅石礦', { h: 3, tool: 'pickaxe', tier: 2, req: true, light: 0, color: 0x7a4a4a, tex: 'redstone_ore', sound: 'stone', blast: 3, cat: 'nature', drops: { item: 'redstone', min: 4, max: 5, fortune: 'ore', xp: [1, 5] } }],
    /* 19 */ ['lapis_ore', '青金石礦', { h: 3, tool: 'pickaxe', tier: 1, req: true, color: 0x5a6a9a, tex: 'lapis_ore', sound: 'stone', blast: 3, cat: 'nature', drops: { item: 'lapis_lazuli', min: 4, max: 9, fortune: 'ore', xp: [2, 5] } }],
    /* 20 */ ['emerald_ore', '綠寶石礦', { h: 3, tool: 'pickaxe', tier: 2, req: true, color: 0x6e8a6e, tex: 'emerald_ore', sound: 'stone', blast: 3, cat: 'nature', drops: { item: 'emerald', fortune: 'ore', xp: [3, 7] } }],
    /* 21 */ ['sandstone', '砂岩', { h: 0.8, tool: 'pickaxe', tier: 0, req: true, color: 0xd8d0a8, tex: ['sandstone_top', 'sandstone_side', 'sandstone_bottom'], sound: 'stone', blast: 0.8 }],
    /* 22 */ ['snow', '雪塊', { h: 0.2, tool: 'shovel', color: 0xf2fbfb, tex: 'snow', sound: 'grass', blast: 0.2, cat: 'nature', drops: { item: 'snowball', min: 4, max: 4 } }],
    /* 23 */ ['ice', '冰', { h: 0.5, tool: 'pickaxe', opaque: false, trans: true, slip: 0.98, color: 0xa8c8f0, tex: 'ice', sound: 'glass', blast: 0.5, cat: 'nature', drops: null, opacity: 3 }],
    /* 24 */ ['clay', '黏土', { h: 0.6, tool: 'shovel', color: 0xa0a8b8, tex: 'clay', sound: 'dirt', blast: 0.6, cat: 'nature', drops: { item: 'clay_ball', min: 4, max: 4 } }],
    /* 25 */ ['brick', '磚塊', { h: 2, tool: 'pickaxe', tier: 0, req: true, color: 0x96604f, tex: 'brick', sound: 'stone', blast: 6 }],
    /* 26 */ ['stone_brick', '石磚', { h: 1.5, tool: 'pickaxe', tier: 0, req: true, color: 0x7a7a7a, tex: 'stone_brick', sound: 'stone', blast: 6 }],
    /* 27 */ ['bookshelf', '書櫃', { h: 1.5, tool: 'axe', flam: true, burn: 300, color: 0x9a7a4f, tex: ['planks', 'bookshelf_side', 'planks'], sound: 'wood', blast: 1.5, cat: 'decoration', drops: { item: 'book', min: 3, max: 3 } }],
    /* 28 */ ['crafting_table', '工作台', { h: 2.5, tool: 'axe', flam: true, burn: 300, color: 0x9a7a4f, tex: ['crafting_table_top', 'crafting_table_side', 'planks'], sound: 'wood', blast: 2.5, cat: 'functional', fuel: 300 }],
    /* 29 */ ['furnace', '熔爐', { h: 3.5, tool: 'pickaxe', tier: 0, req: true, color: 0x6a6a6a, tex: ['furnace_top', 'furnace_side', 'furnace_top'], sound: 'stone', blast: 3.5, cat: 'functional' }],
    /* 30 */ ['chest', '箱子', { h: 2.5, tool: 'axe', flam: true, burn: 300, color: 0xa87c34, tex: ['chest_top', 'chest_side', 'chest_top'], sound: 'wood', blast: 2.5, cat: 'functional', fuel: 300 }],
    /* 31 */ ['torch', '火把', { h: 0, solid: false, opaque: false, trans: true, light: 14, support: true, render: 'torch', color: 0xffc84f, tex: 'torch', sound: 'wood', blast: 0, cat: 'decoration', opacity: 0 }],
    /* 32 */ ['tnt', 'TNT', { h: 0, flam: true, burn: 100, color: 0xc83c1e, tex: ['tnt_top', 'tnt_side', 'tnt_bottom'], sound: 'grass', blast: 0, cat: 'redstone' }],
    /* 33 */ ['obsidian', '黑曜石', { h: 50, tool: 'pickaxe', tier: 3, req: true, color: 0x1a1226, tex: 'obsidian', sound: 'stone', blast: 1200 }],
    /* 34 */ ['glowstone', '螢光石', { h: 0.3, light: 15, color: 0xd8a84f, tex: 'glowstone', sound: 'glass', blast: 0.3, cat: 'decoration', drops: { item: 'glowstone_dust', min: 2, max: 4, fortune: 'glowstone' } }],
    /* 35 */ ['wool', '羊毛', { h: 0.8, tool: 'shears', flam: true, burn: 100, color: 0xe8e8e8, tex: 'wool', sound: 'wool', blast: 0.8, cat: 'decoration' }],
    /* 36 */ ['pumpkin', '南瓜', { h: 1, tool: 'axe', color: 0xc87818, tex: ['pumpkin_top', 'pumpkin_side', 'pumpkin_top'], sound: 'wood', blast: 1, cat: 'nature' }],
    /* 37 */ ['melon', '西瓜', { h: 1, tool: 'axe', color: 0x6a9a1e, tex: ['melon_top', 'melon_side', 'melon_top'], sound: 'wood', blast: 1, cat: 'nature', drops: { item: 'melon_slice', min: 3, max: 7, fortune: 'melon' } }],
    /* 38 */ ['cactus', '仙人掌', { h: 0.4, dmg: 1, support: true, color: 0x2e7a2e, tex: ['cactus_top', 'cactus_side', 'cactus_top'], sound: 'wool', blast: 0.4, cat: 'nature' }],
    /* 39 */ ['sugar_cane', '甘蔗', { h: 0, solid: false, opaque: false, trans: true, support: true, render: 'cross', color: 0x8ac86a, tex: 'sugar_cane', sound: 'grass', blast: 0, cat: 'nature', opacity: 0 }],
    /* 40 */ ['tall_grass', '草叢', { h: 0, solid: false, opaque: false, trans: true, repl: true, support: true, render: 'cross', color: 0x6ab84f, tex: 'tall_grass', sound: 'grass', blast: 0, cat: 'nature', opacity: 0, drops: { item: 'wheat_seeds', chance: 0.125 } }],
    /* 41 */ ['flower_red', '罌粟', { h: 0, solid: false, opaque: false, trans: true, support: true, render: 'cross', color: 0xc82e2e, tex: 'flower_red', sound: 'grass', blast: 0, cat: 'nature', opacity: 0 }],
    /* 42 */ ['flower_yellow', '蒲公英', { h: 0, solid: false, opaque: false, trans: true, support: true, render: 'cross', color: 0xe8d82e, tex: 'flower_yellow', sound: 'grass', blast: 0, cat: 'nature', opacity: 0 }],
    /* 43 */ ['mushroom', '蘑菇', { h: 0, solid: false, opaque: false, trans: true, support: true, render: 'cross', color: 0xa84a3a, tex: 'mushroom', sound: 'grass', blast: 0, cat: 'nature', opacity: 0 }],
    /* 44 */ ['sapling', '橡木樹苗', { h: 0, solid: false, opaque: false, trans: true, support: true, render: 'cross', color: 0x5a9a3a, tex: 'sapling', sound: 'grass', blast: 0, cat: 'nature', opacity: 0, fuel: 100 }],
    /* 45 */ ['wheat_crop', '小麥作物', { h: 0, solid: false, opaque: false, trans: true, support: true, render: 'crop', color: 0xc8b84f, tex: 'wheat_stage0', sound: 'grass', blast: 0, cat: 'nature', opacity: 0, drops: { item: 'wheat_seeds', crop: true } }],
    /* 46 */ ['farmland', '耕地', { h: 0.6, tool: 'shovel', color: 0x5a3d24, tex: ['farmland_top', 'dirt', 'dirt'], sound: 'dirt', blast: 0.6, cat: 'nature', drops: 'dirt' }],
    /* 47 */ ['door', '橡木門', { h: 3, tool: 'axe', flam: true, burn: 200, opaque: false, trans: true, support: true, render: 'door', color: 0xa0824f, tex: 'door', sound: 'wood', blast: 3, cat: 'functional', opacity: 0, fuel: 200 }],
    /* 48 */ ['ladder', '梯子', { h: 0.4, tool: 'axe', solid: false, opaque: false, trans: true, climb: true, flam: true, burn: 300, support: true, render: 'ladder', color: 0xa0824f, tex: 'ladder', sound: 'wood', blast: 0.4, cat: 'functional', opacity: 0, fuel: 300 }],
    /* 49 */ ['fence', '橡木柵欄', { h: 2, tool: 'axe', flam: true, burn: 300, opaque: false, trans: true, render: 'fence', color: 0xa0824f, tex: 'planks', sound: 'wood', blast: 3, cat: 'decoration', opacity: 0, fuel: 300 }],
    /* 50 */ ['slab', '石半磚', { h: 2, tool: 'pickaxe', tier: 0, req: true, opaque: false, trans: true, render: 'slab', color: 0x8a8a8a, tex: ['slab_top', 'slab_side', 'slab_top'], sound: 'stone', blast: 6, opacity: 0 }],
    /* 51 */ ['redstone_wire', '紅石線', { h: 0, solid: false, opaque: false, trans: true, support: true, render: 'wire', color: 0xa81e1e, tex: 'redstone_wire', sound: 'stone', blast: 0, cat: 'redstone', opacity: 0, drops: 'redstone' }],
    /* 52 */ ['lever', '拉桿', { h: 0.5, solid: false, opaque: false, trans: true, support: true, render: 'lever', color: 0x8a7a5a, tex: 'lever', sound: 'wood', blast: 0.5, cat: 'redstone', opacity: 0 }],
    /* 53 */ ['redstone_lamp', '紅石燈', { h: 0.3, light: 0, color: 0xb87a3a, tex: 'redstone_lamp', sound: 'glass', blast: 0.3, cat: 'redstone' }],
    /* 54 */ ['piston', '活塞', { h: 1.5, tool: 'pickaxe', tier: 0, color: 0x9a8a6a, tex: ['piston_top', 'piston_side', 'piston_bottom'], sound: 'stone', blast: 1.5, cat: 'redstone', push: 'block' }],
    /* 55 */ ['pressure_plate', '石質壓力板', { h: 0.5, tool: 'pickaxe', tier: 0, solid: false, opaque: false, trans: true, support: true, render: 'plate', color: 0x8a8a8a, tex: 'stone', sound: 'stone', blast: 0.5, cat: 'redstone', opacity: 0 }],
    /* 56 */ ['button', '石質按鈕', { h: 0.5, solid: false, opaque: false, trans: true, support: true, render: 'button', color: 0x8a8a8a, tex: 'stone', sound: 'stone', blast: 0.5, cat: 'redstone', opacity: 0 }],
    /* 57 */ ['redstone_torch', '紅石火把', { h: 0, solid: false, opaque: false, trans: true, light: 7, support: true, render: 'torch', color: 0xe83a2e, tex: 'redstone_torch', sound: 'wood', blast: 0, cat: 'redstone', opacity: 0 }],
    /* 58 */ ['repeater', '紅石中繼器', { h: 0, solid: false, opaque: false, trans: true, support: true, render: 'repeater', color: 0xb8a8a8, tex: ['repeater_top', 'stone', 'stone'], sound: 'stone', blast: 0, cat: 'redstone', opacity: 0 }],
    /* 59 */ ['bed', '床', { h: 0.2, opaque: false, trans: true, support: true, render: 'bed', color: 0xb83a3a, tex: ['bed_top', 'bed_side', 'planks'], sound: 'wood', blast: 0.2, cat: 'functional', opacity: 0, flam: true, burn: 100 }],
    /* 60 */ ['sign', '橡木告示牌', { h: 1, tool: 'axe', solid: false, opaque: false, trans: true, flam: true, burn: 200, support: true, render: 'sign', color: 0xa0824f, tex: 'sign', sound: 'wood', blast: 1, cat: 'decoration', opacity: 0, fuel: 200 }],
    /* 61 */ ['rail', '鐵軌', { h: 0.7, tool: 'pickaxe', tier: 0, solid: false, opaque: false, trans: true, support: true, render: 'rail', color: 0x8a7a6a, tex: 'rail', sound: 'metal', blast: 0.7, cat: 'redstone', opacity: 0 }],
    /* 62 */ ['cobweb', '蜘蛛網', { h: 4, tool: 'sword', solid: false, opaque: false, trans: true, render: 'cross', color: 0xe8e8e8, tex: 'cobweb', sound: 'wool', blast: 4, cat: 'nature', opacity: 0, drops: 'string', speed: 0.25 }],
    /* 63 */ ['sponge', '海綿', { h: 0.6, tool: 'hoe', color: 0xc8c84f, tex: 'sponge', sound: 'grass', blast: 0.6, cat: 'functional' }],
    /* 64 */ ['netherrack', '地獄石', { h: 0.4, tool: 'pickaxe', tier: 0, req: true, flam: true, burn: 100000, color: 0x6e2a22, tex: 'netherrack', sound: 'stone', blast: 0.4, cat: 'nature' }],
    /* 65 */ ['soul_sand', '靈魂沙', { h: 0.5, tool: 'shovel', color: 0x5a4636, tex: 'soul_sand', sound: 'sand', blast: 0.5, cat: 'nature', speed: 0.4 }],
    /* 66 */ ['quartz_block', '石英塊', { h: 0.8, tool: 'pickaxe', tier: 0, req: true, color: 0xe8e0d4, tex: ['quartz_top', 'quartz_side', 'quartz_top'], sound: 'stone', blast: 0.8 }],
    /* 67 */ ['iron_block', '鐵塊', { h: 5, tool: 'pickaxe', tier: 1, req: true, color: 0xd8d8d8, tex: 'iron_block', sound: 'metal', blast: 6 }],
    /* 68 */ ['gold_block', '金塊', { h: 3, tool: 'pickaxe', tier: 2, req: true, color: 0xf8d84f, tex: 'gold_block', sound: 'metal', blast: 6 }],
    /* 69 */ ['diamond_block', '鑽石塊', { h: 5, tool: 'pickaxe', tier: 2, req: true, color: 0x6fe8dc, tex: 'diamond_block', sound: 'metal', blast: 6 }],
    /* 70 */ ['emerald_block', '綠寶石塊', { h: 5, tool: 'pickaxe', tier: 2, req: true, color: 0x3ad86a, tex: 'emerald_block', sound: 'metal', blast: 6 }],
    /* 71 */ ['lapis_block', '青金石塊', { h: 3, tool: 'pickaxe', tier: 1, req: true, color: 0x2e4aa8, tex: 'lapis_block', sound: 'stone', blast: 3 }],
    /* 72 */ ['coal_block', '煤炭塊', { h: 5, tool: 'pickaxe', tier: 0, req: true, flam: true, burn: 16000, color: 0x1e1e1e, tex: 'coal_block', sound: 'stone', blast: 6, fuel: 16000 }],
    /* 73 */ ['mossy_cobble', '青苔鵝卵石', { h: 2, tool: 'pickaxe', tier: 0, req: true, color: 0x5a7a4f, tex: 'mossy_cobble', sound: 'stone', blast: 6 }],
    /* 74 */ ['cracked_stone_brick', '裂紋石磚', { h: 1.5, tool: 'pickaxe', tier: 0, req: true, color: 0x747474, tex: 'cracked_stone_brick', sound: 'stone', blast: 6 }],
    /* 75 */ ['chiseled_stone', '雕紋石磚', { h: 1.5, tool: 'pickaxe', tier: 0, req: true, color: 0x7a7a7a, tex: 'chiseled_stone', sound: 'stone', blast: 6 }],
    /* 76 */ ['granite', '花崗岩', { h: 1.5, tool: 'pickaxe', tier: 0, req: true, color: 0x9a6a5a, tex: 'granite', sound: 'stone', blast: 6, cat: 'nature' }],
    /* 77 */ ['diorite', '閃長岩', { h: 1.5, tool: 'pickaxe', tier: 0, req: true, color: 0xc8c8c8, tex: 'diorite', sound: 'stone', blast: 6, cat: 'nature' }],
    /* 78 */ ['andesite', '安山岩', { h: 1.5, tool: 'pickaxe', tier: 0, req: true, color: 0x8a8a8a, tex: 'andesite', sound: 'stone', blast: 6, cat: 'nature' }],
    /* 79 */ ['podzol', '灰壤', { h: 0.5, tool: 'shovel', color: 0x6a4a2a, tex: ['podzol_top', 'podzol_side', 'dirt'], sound: 'dirt', blast: 0.5, cat: 'nature', drops: 'dirt' }],
    /* 80 */ ['mycelium', '菌絲體', { h: 0.6, tool: 'shovel', color: 0x7a6a7a, tex: ['mycelium_top', 'mycelium_side', 'dirt'], sound: 'dirt', blast: 0.6, cat: 'nature', drops: 'dirt' }],
    /* 81 */ ['terracotta', '陶土', { h: 1.25, tool: 'pickaxe', tier: 0, req: true, color: 0x9a5a3a, tex: 'terracotta', sound: 'stone', blast: 4.2 }],
    /* 82 */ ['concrete', '混凝土', { h: 1.8, tool: 'pickaxe', tier: 0, req: true, color: 0xb8b8b8, tex: 'concrete', sound: 'stone', blast: 1.8 }],
    /* 83 */ ['prismarine', '海磷石', { h: 1.5, tool: 'pickaxe', tier: 0, req: true, color: 0x5a9a8a, tex: 'prismarine', sound: 'stone', blast: 6 }],
    /* 84 */ ['sea_lantern', '海燈籠', { h: 0.3, light: 15, color: 0xb8e0dc, tex: 'sea_lantern', sound: 'glass', blast: 0.3, cat: 'decoration', drops: { item: 'prismarine_crystals', min: 2, max: 3, fortune: 'glowstone' } }],
    /* 85 */ ['magma', '岩漿塊', { h: 0.5, tool: 'pickaxe', tier: 0, req: true, light: 3, dmg: 1, color: 0xb84a1e, tex: 'magma', sound: 'stone', blast: 0.5, cat: 'nature' }],
    /* 86 */ ['bone_block', '骨塊', { h: 2, tool: 'pickaxe', tier: 0, req: true, color: 0xe0d8c0, tex: ['bone_top', 'bone_side', 'bone_top'], sound: 'stone', blast: 2, cat: 'nature' }],
    /* 87 */ ['hay_bale', '乾草捆', { h: 0.5, tool: 'hoe', flam: true, burn: 100, color: 0xc8a83a, tex: ['hay_top', 'hay_side', 'hay_top'], sound: 'grass', blast: 0.5, cat: 'nature', fuel: 100 }],
    /* 88 */ ['stairs', '橡木樓梯', { h: 2, tool: 'axe', flam: true, burn: 300, opaque: false, trans: true, render: 'stairs', color: 0xa0824f, tex: 'planks', sound: 'wood', blast: 3, opacity: 0, fuel: 300 }],
    /* 89 */ ['gravel_path', '砂礫小徑', { h: 0.6, tool: 'shovel', opaque: false, trans: true, render: 'slab', color: 0x9a8a6a, tex: ['gravel_path_top', 'dirt', 'dirt'], sound: 'dirt', blast: 0.6, cat: 'decoration', drops: 'dirt', opacity: 0 }],
    /* 90 */ ['coarse_dirt', '粗泥', { h: 0.5, tool: 'shovel', color: 0x7a5a3e, tex: 'coarse_dirt', sound: 'dirt', blast: 0.5, cat: 'nature' }],
    /* 91 */ ['packed_ice', '浮冰', { h: 0.5, tool: 'pickaxe', slip: 0.98, color: 0x8ab8e8, tex: 'packed_ice', sound: 'glass', blast: 0.5, cat: 'nature', drops: null }],
    /* 92 */ ['blue_ice', '藍冰', { h: 2.8, tool: 'pickaxe', slip: 0.989, color: 0x5a8ae8, tex: 'blue_ice', sound: 'glass', blast: 2.8, cat: 'nature' }],
    /* 93 */ ['coral', '珊瑚', { h: 0.2, solid: false, opaque: false, trans: true, support: true, render: 'cross', color: 0xe86a8a, tex: 'coral', sound: 'stone', blast: 0.2, cat: 'nature', opacity: 0 }],
    /* 94 */ ['kelp', '海帶', { h: 0, solid: false, opaque: false, trans: true, climb: true, support: true, render: 'cross', color: 0x3a7a3a, tex: 'kelp', sound: 'grass', blast: 0, cat: 'nature', opacity: 0, drops: 'kelp' }],
    /* 95 */ ['bamboo', '竹子', { h: 1, tool: 'axe', solid: false, opaque: false, trans: true, support: true, render: 'cross', flam: true, burn: 50, color: 0x7ab84f, tex: 'bamboo', sound: 'wood', blast: 1, cat: 'nature', opacity: 0, fuel: 50 }],
    /* 96 */ ['lantern', '燈籠', { h: 3.5, tool: 'pickaxe', tier: 0, opaque: false, trans: true, light: 15, support: true, render: 'torch', color: 0xf8c84f, tex: 'lantern', sound: 'metal', blast: 3.5, cat: 'decoration', opacity: 0 }],
    /* 97 */ ['campfire', '營火', { h: 2, tool: 'axe', opaque: false, trans: true, light: 15, dmg: 1, flam: true, burn: 100, render: 'slab', color: 0x8a5a2a, tex: ['campfire_top', 'campfire_side', 'campfire_top'], sound: 'wood', blast: 2, cat: 'functional', opacity: 0, drops: { item: 'charcoal', min: 2, max: 2 } }],
    /* 98 */ ['barrel', '木桶', { h: 2.5, tool: 'axe', flam: true, burn: 300, color: 0x8a6a3a, tex: ['barrel_top', 'barrel_side', 'barrel_top'], sound: 'wood', blast: 2.5, cat: 'functional', fuel: 300 }],
    /* 99 */ ['composter', '堆肥桶', { h: 0.6, tool: 'axe', flam: true, burn: 300, opaque: false, trans: true, color: 0x7a5a34, tex: ['composter_top', 'composter_side', 'planks'], sound: 'wood', blast: 0.6, cat: 'functional', opacity: 0, fuel: 300 }],
    /* 100 */ ['beehive', '蜂窩', { h: 0.6, tool: 'axe', flam: true, burn: 300, color: 0xc8a84f, tex: ['beehive_top', 'beehive_side', 'beehive_top'], sound: 'wood', blast: 0.6, cat: 'nature', fuel: 300 }],
    /* 101 */ ['honey_block', '蜂蜜塊', { h: 0, opaque: false, trans: true, slip: 0.8, color: 0xf8b83a, tex: ['honey_top', 'honey_side', 'honey_top'], sound: 'dirt', blast: 0, cat: 'decoration', opacity: 0, speed: 0.4, jump: 0.5, bounce: 0.2 }],
    /* 102 */ ['slime_block', '史萊姆方塊', { h: 0, opaque: false, trans: true, slip: 0.8, bounce: 1, color: 0x6ad86a, tex: 'slime_block', sound: 'dirt', blast: 0, cat: 'redstone', opacity: 0 }],
    /* 103 */ ['honeycomb_block', '蜂巢塊', { h: 0.6, color: 0xe8a83a, tex: ['honeycomb_top', 'honeycomb_side', 'honeycomb_top'], sound: 'wood', blast: 0.6, cat: 'decoration' }],
    /* 104 */ ['lodestone', '磁石', { h: 3.5, tool: 'pickaxe', tier: 0, req: true, color: 0x8a8a9a, tex: ['lodestone_top', 'lodestone_side', 'lodestone_top'], sound: 'stone', blast: 3.5, cat: 'functional' }],
    /* 105 */ ['crying_obsidian', '哭泣的黑曜石', { h: 50, tool: 'pickaxe', tier: 3, req: true, light: 10, color: 0x2a1a4a, tex: 'crying_obsidian', sound: 'stone', blast: 1200 }],
    /* 106 */ ['basalt', '玄武岩', { h: 1.25, tool: 'pickaxe', tier: 0, req: true, color: 0x4a4a52, tex: ['basalt_top', 'basalt_side', 'basalt_top'], sound: 'stone', blast: 4.2, cat: 'nature' }],
    /* 107 */ ['blackstone', '黑石', { h: 1.5, tool: 'pickaxe', tier: 0, req: true, color: 0x2a262e, tex: 'blackstone', sound: 'stone', blast: 6, cat: 'nature' }],
    /* 108 */ ['warped_planks', '扭曲木材', { h: 2, tool: 'axe', color: 0x2a7a7a, tex: 'warped_planks', sound: 'wood', blast: 3, fuel: 0 }],
    /* 109 */ ['crimson_planks', '緋紅木材', { h: 2, tool: 'axe', color: 0x7a2a3a, tex: 'crimson_planks', sound: 'wood', blast: 3, fuel: 0 }],
    /* 110 */ ['shroomlight', '菌光體', { h: 1, tool: 'hoe', light: 15, color: 0xf8a84f, tex: 'shroomlight', sound: 'wood', blast: 1, cat: 'nature' }],
    /* 111 */ ['ancient_debris', '遠古遺骸', { h: 30, tool: 'pickaxe', tier: 3, req: true, color: 0x6a4a3a, tex: ['ancient_debris_top', 'ancient_debris_side', 'ancient_debris_top'], sound: 'stone', blast: 1200, cat: 'nature', push: 'block' }],
    /* 112 */ ['netherite_block', '獄髓塊', { h: 50, tool: 'pickaxe', tier: 3, req: true, color: 0x3a2e2e, tex: 'netherite_block', sound: 'metal', blast: 1200 }],
    /* 113 */ ['copper_block', '銅塊', { h: 3, tool: 'pickaxe', tier: 1, req: true, color: 0xc87a52, tex: 'copper_block', sound: 'metal', blast: 6 }],
    /* 114 */ ['amethyst_block', '紫水晶塊', { h: 1.5, tool: 'pickaxe', tier: 0, req: true, color: 0x9a6ac8, tex: 'amethyst_block', sound: 'glass', blast: 1.5, cat: 'decoration' }],
    /* 115 */ ['calcite', '方解石', { h: 0.75, tool: 'pickaxe', tier: 0, req: true, color: 0xe0dcd4, tex: 'calcite', sound: 'stone', blast: 0.75, cat: 'nature' }],
    /* 116 */ ['tuff', '凝灰岩', { h: 1.5, tool: 'pickaxe', tier: 0, req: true, color: 0x6a7a62, tex: 'tuff', sound: 'stone', blast: 6, cat: 'nature' }],
    /* 117 */ ['deepslate', '深板岩', { h: 3, tool: 'pickaxe', tier: 0, req: true, color: 0x4a4a52, tex: ['deepslate_top', 'deepslate_side', 'deepslate_top'], sound: 'stone', blast: 6, cat: 'nature', drops: 'deepslate' }],
    /* 118 */ ['dripstone', '滴水石', { h: 1.5, tool: 'pickaxe', tier: 0, req: true, opaque: false, trans: true, support: true, render: 'cross', color: 0x9a7a62, tex: 'dripstone', sound: 'stone', blast: 1, cat: 'nature', opacity: 0 }],
    /* 119 */ ['moss_block', '苔蘚塊', { h: 0.1, tool: 'hoe', color: 0x5a8a3a, tex: 'moss_block', sound: 'grass', blast: 0.1, cat: 'nature' }],
    /* 120 */ ['azalea_leaves', '杜鵑樹葉', { h: 0.2, tool: 'shears', flam: true, burn: 100, opaque: false, trans: true, color: 0x4a8a3a, tex: 'azalea_leaves', sound: 'grass', blast: 0.2, cat: 'nature', opacity: 1, drops: { item: 'sapling', chance: 0.05 } }],
    /* 121 */ ['rooted_dirt', '根土', { h: 0.5, tool: 'shovel', color: 0x7a5a42, tex: 'rooted_dirt', sound: 'dirt', blast: 0.5, cat: 'nature' }],
    /* 122 */ ['mud', '泥巴', { h: 0.5, tool: 'shovel', color: 0x4a3a3a, tex: 'mud', sound: 'dirt', blast: 0.5, cat: 'nature', speed: 0.9 }],
    /* 123 */ ['mangrove_log', '紅樹林原木', { h: 2, tool: 'axe', flam: true, burn: 300, color: 0x6a3a2a, tex: ['mangrove_log_top', 'mangrove_log_side', 'mangrove_log_top'], sound: 'wood', blast: 2, cat: 'nature', fuel: 300 }],
    /* 124 */ ['cherry_log', '櫻花原木', { h: 2, tool: 'axe', flam: true, burn: 300, color: 0x5a3a3a, tex: ['cherry_log_top', 'cherry_log_side', 'cherry_log_top'], sound: 'wood', blast: 2, cat: 'nature', fuel: 300 }],
    /* 125 */ ['cherry_leaves', '櫻花樹葉', { h: 0.2, tool: 'shears', flam: true, burn: 100, opaque: false, trans: true, color: 0xf8b8d0, tex: 'cherry_leaves', sound: 'grass', blast: 0.2, cat: 'nature', opacity: 1, drops: { item: 'sapling', chance: 0.05 } }],
    /* 126 */ ['bamboo_planks', '竹木材', { h: 2, tool: 'axe', flam: true, burn: 300, color: 0xc8b84f, tex: 'bamboo_planks', sound: 'wood', blast: 3, fuel: 300 }],
    /* 127 */ ['sculk', '幽匿方塊', { h: 0.2, tool: 'hoe', color: 0x0e2a2e, tex: 'sculk', sound: 'dirt', blast: 0.2, cat: 'nature', drops: { item: 'sculk', xp: [1, 1] } }],
    /* 128 */ ['reinforced_deepslate', '強化深板岩', { h: 55, tool: 'pickaxe', tier: 3, req: true, color: 0x3a3a42, tex: ['reinforced_deepslate_top', 'reinforced_deepslate_side', 'reinforced_deepslate_top'], sound: 'stone', blast: 1200, push: 'block' }]
  ];

  /* ---------------- block expansion ---------------- */

  var WOOD_NAMES = {
    planks: 1, log: 1, bookshelf: 1, crafting_table: 1, chest: 1,
    door: 1, ladder: 1, fence: 1, stairs: 1, sign: 1, barrel: 1,
    composter: 1, beehive: 1, warped_planks: 1, crimson_planks: 1,
    mangrove_log: 1, cherry_log: 1, bamboo_planks: 1, campfire: 1
  };
  var LEAF_NAMES = { leaves: 1, azalea_leaves: 1, cherry_leaves: 1 };
  var LOG_NAMES = { log: 1, mangrove_log: 1, cherry_log: 1 };
  var PLANK_NAMES = {
    planks: 1, warped_planks: 1, crimson_planks: 1, bamboo_planks: 1
  };
  var ORE_NAMES = {
    coal_ore: 1, iron_ore: 1, gold_ore: 1, diamond_ore: 1,
    redstone_ore: 1, lapis_ore: 1, emerald_ore: 1, ancient_debris: 1
  };
  var PLANT_NAMES = {
    tall_grass: 1, flower_red: 1, flower_yellow: 1, mushroom: 1,
    sapling: 1, wheat_crop: 1, sugar_cane: 1, cactus: 1, kelp: 1,
    bamboo: 1, coral: 1
  };
  var REDSTONE_NAMES = {
    redstone_wire: 1, lever: 1, redstone_lamp: 1, piston: 1,
    pressure_plate: 1, button: 1, redstone_torch: 1, repeater: 1,
    tnt: 1, rail: 1, slime_block: 1, honey_block: 1
  };
  var CONTAINER_NAMES = {
    chest: 1, furnace: 1, barrel: 1, composter: 1, beehive: 1,
    crafting_table: 1, bookshelf: 1, bed: 1, sign: 1, lodestone: 1
  };
  var SOIL_NAMES = {
    dirt: 1, grass: 1, coarse_dirt: 1, podzol: 1, mycelium: 1,
    farmland: 1, rooted_dirt: 1, mud: 1, moss_block: 1, gravel_path: 1
  };

  function inferCategory(name, opts) {
    if (opts.cat) return opts.cat;
    if (REDSTONE_NAMES[name]) return 'redstone';
    if (PLANT_NAMES[name] || LEAF_NAMES[name] || LOG_NAMES[name]) return 'nature';
    if (ORE_NAMES[name]) return 'nature';
    if (CONTAINER_NAMES[name]) return 'functional';
    return 'building';
  }

  function inferTags(name, opts, renderType) {
    var tags = [];
    function add(t) {
      if (tags.indexOf(t) === -1) tags.push(t);
    }
    if (opts.tool) add('mineable/' + opts.tool);
    if (opts.req) add('needs_correct_tool');
    if (LOG_NAMES[name]) { add('logs'); add('logs_that_burn'); }
    if (PLANK_NAMES[name]) add('planks');
    if (LEAF_NAMES[name]) add('leaves');
    if (ORE_NAMES[name]) add('ores');
    if (PLANT_NAMES[name]) add('plants');
    if (SOIL_NAMES[name]) add('dirt');
    if (WOOD_NAMES[name]) add('wooden');
    if (REDSTONE_NAMES[name]) add('redstone_components');
    if (name === 'wool') add('wool');
    if (name === 'sand') add('sand');
    if (name === 'stone' || name === 'granite' || name === 'diorite' ||
        name === 'andesite' || name === 'deepslate' || name === 'tuff' ||
        name === 'calcite') add('stone_crafting_materials');
    if (name === 'cobblestone' || name === 'mossy_cobble' ||
        name === 'blackstone') add('stone_tool_materials');
    if (renderType === 'slab') add('slabs');
    if (renderType === 'stairs') add('stairs');
    if (renderType === 'fence') add('fences');
    if (renderType === 'door') add('doors');
    if (name === 'flower_red' || name === 'flower_yellow') add('flowers');
    if (name === 'ice' || name === 'packed_ice' || name === 'blue_ice') add('ice');
    if (name === 'snow') add('snow');
    if (name === 'water' || name === 'kelp' || name === 'coral') add('aquatic');
    if (name === 'netherrack' || name === 'soul_sand' || name === 'basalt' ||
        name === 'blackstone' || name === 'warped_planks' ||
        name === 'crimson_planks' || name === 'shroomlight' ||
        name === 'ancient_debris' || name === 'crying_obsidian') add('nether');
    if (name === 'sculk' || name === 'reinforced_deepslate' ||
        name === 'deepslate') add('deep_dark');
    if (opts.flam) add('flammable');
    if (opts.grav) add('gravity_affected');
    if (opts.light > 0) add('light_source');
    if (opts.liquid) add('liquid');
    if (CONTAINER_NAMES[name]) add('block_entity');
    return tags;
  }

  function expandTextures(name, tex) {
    if (Array.isArray(tex)) {
      return { top: tex[0], side: tex[1], bottom: tex[2] || tex[0] };
    }
    var t = tex || name;
    return { top: t, side: t, bottom: t };
  }

  function expandBlock(id, row) {
    var name = row[0];
    var zh = row[1];
    var o = row[2] || {};
    var renderType = o.render || 'cube';
    var solid = pick(o, 'solid', true);
    var opaque = pick(o, 'opaque', renderType === 'cube');
    var transparent = pick(o, 'trans', !opaque);
    var hardness = pick(o, 'h', 1);
    var light = clampInt(pick(o, 'light', 0), 0, 15);
    var opacity;
    if (o.opacity !== undefined) opacity = clampInt(o.opacity, 0, 15);
    else if (opaque) opacity = 15;
    else if (LEAF_NAMES[name]) opacity = 1;
    else if (name === 'water') opacity = 2;
    else if (name === 'ice') opacity = 3;
    else opacity = 0;
    var drops = has(o, 'drops') ? o.drops : name;
    if (name === 'air') drops = null;
    var entry = {
      id: id,
      name: name,
      zh: zh,
      solid: !!solid,
      opaque: !!opaque,
      transparent: !!transparent,
      hardness: hardness,
      tool: o.tool || null,
      minToolTier: pick(o, 'tier', 0),
      requiresTool: !!o.req,
      light: light,
      lightEmission: light,
      flammable: !!o.flam,
      burnTime: pick(o, 'burn', o.flam ? 300 : 0),
      liquid: o.liquid || null,
      gravity: !!o.grav,
      replaceable: !!o.repl,
      climbable: !!o.climb,
      slippery: pick(o, 'slip', 0.6),
      bounce: pick(o, 'bounce', 0),
      damage: pick(o, 'dmg', 0),
      supportRequired: !!o.support,
      renderType: renderType,
      color: pick(o, 'color', 0x808080),
      textures: expandTextures(name, o.tex),
      sound: o.sound || 'stone',
      drops: drops,
      blastResistance: pick(o, 'blast', Math.max(0, hardness)),
      category: inferCategory(name, o),
      lightOpacity: opacity,
      friction: pick(o, 'friction', pick(o, 'slip', 0.6)),
      speedFactor: pick(o, 'speed', 1),
      jumpFactor: pick(o, 'jump', 1),
      pushReaction: o.push || (solid ? 'normal' : 'destroy'),
      fuelTime: pick(o, 'fuel', 0),
      tags: inferTags(name, o, renderType),
      blockEntity: !!CONTAINER_NAMES[name],
      redstoneComponent: !!REDSTONE_NAMES[name],
      plant: !!PLANT_NAMES[name],
      unbreakable: hardness < 0
    };
    entry.slippery = clamp(entry.slippery, 0, 0.999);
    entry.bounce = clamp(entry.bounce, 0, 1);
    return entry;
  }

  V.BLOCKS = [];
  V.BLOCK_BY_NAME = {};
  for (var bi = 0; bi < RAW_BLOCKS.length; bi++) {
    var bent = expandBlock(bi, RAW_BLOCKS[bi]);
    V.BLOCKS.push(bent);
    V.BLOCK_BY_NAME[bent.name] = bent;
  }
  V.BLOCK_COUNT = V.BLOCKS.length;
  V.MAX_BLOCK_ID = V.BLOCKS.length - 1;

  /* Canonical id constants, e.g. V.BLOCK.stone === 1. */
  V.BLOCK = {};
  for (var bj = 0; bj < V.BLOCKS.length; bj++) {
    V.BLOCK[V.BLOCKS[bj].name] = V.BLOCKS[bj].id;
  }
  V.AIR = 0;

  /* ---------------- lookup & predicates ---------------- */

  function resolveBlock(idOrName) {
    if (typeof idOrName === 'string') {
      var byName = V.BLOCK_BY_NAME[idOrName];
      return byName || null;
    }
    if (typeof idOrName === 'number' && idOrName >= 0 &&
        idOrName < V.BLOCKS.length && Math.floor(idOrName) === idOrName) {
      return V.BLOCKS[idOrName];
    }
    if (idOrName && typeof idOrName === 'object' &&
        typeof idOrName.id === 'number') {
      return resolveBlock(idOrName.id);
    }
    return null;
  }
  V.resolveBlock = resolveBlock;

  V.blockId = function (name) {
    var b = V.BLOCK_BY_NAME[name];
    return b ? b.id : -1;
  };
  V.blockName = function (id) {
    var b = resolveBlock(id);
    return b ? b.name : 'air';
  };
  V.blockZh = function (idOrName) {
    var b = resolveBlock(idOrName);
    return b ? b.zh : '空氣';
  };
  V.getBlock = function (idOrName) {
    return resolveBlock(idOrName) || V.BLOCKS[0];
  };
  V.isValidBlockId = function (id) {
    return typeof id === 'number' && Math.floor(id) === id &&
      id >= 0 && id < V.BLOCKS.length;
  };
  V.isAir = function (id) { return id === 0 || id === 'air'; };
  V.isSolid = function (id) {
    var b = resolveBlock(id);
    return !!(b && b.solid);
  };
  V.isOpaque = function (id) {
    var b = resolveBlock(id);
    return !!(b && b.opaque);
  };
  V.isTransparent = function (id) {
    var b = resolveBlock(id);
    return !!(b && b.transparent);
  };
  V.isLiquid = function (id) {
    var b = resolveBlock(id);
    return !!(b && b.liquid);
  };
  V.isWater = function (id) {
    var b = resolveBlock(id);
    return !!(b && b.liquid === 'water');
  };
  V.isLava = function (id) {
    var b = resolveBlock(id);
    return !!(b && b.liquid === 'lava');
  };
  V.liquidType = function (id) {
    var b = resolveBlock(id);
    return b ? b.liquid : null;
  };
  V.lightEmission = function (id) {
    var b = resolveBlock(id);
    return b ? b.light : 0;
  };
  /* State-aware emission: lit lamp / furnace, powered wire and
   * torches differ from their base table value.  Lighting code
   * should prefer this over lightEmission() when meta is known. */
  V.lightEmissionFor = function (id, meta) {
    var b = resolveBlock(id);
    if (!b) return 0;
    meta = meta || 0;
    if (b.name === 'redstone_lamp') return (meta & 0x08) ? 15 : 0;
    if (b.name === 'furnace') return (meta & 0x08) ? 13 : 0;
    if (b.name === 'redstone_wire') {
      return V.wirePower ? Math.round(V.wirePower(meta) * 0.5) : 0;
    }
    if (b.name === 'redstone_torch') return (meta & 0x08) ? 0 : 7;
    if (b.name === 'campfire') return (meta & 0x08) ? 0 : 15;
    if (b.name === 'redstone_ore') return (meta & 0x08) ? 9 : 0;
    return b.light;
  };
  V.lightOpacity = function (id) {
    var b = resolveBlock(id);
    return b ? b.lightOpacity : 0;
  };
  V.hardness = function (id) {
    var b = resolveBlock(id);
    return b ? b.hardness : 0;
  };
  V.blastResistance = function (id) {
    var b = resolveBlock(id);
    return b ? b.blastResistance : 0;
  };
  V.isReplaceable = function (id) {
    var b = resolveBlock(id);
    return !!(b && (b.replaceable || b.id === 0));
  };
  V.isClimbable = function (id) {
    var b = resolveBlock(id);
    return !!(b && b.climbable);
  };
  V.hasGravity = function (id) {
    var b = resolveBlock(id);
    return !!(b && b.gravity);
  };
  V.isFlammable = function (id) {
    var b = resolveBlock(id);
    return !!(b && b.flammable);
  };
  V.canBurn = V.isFlammable;
  V.isPlant = function (id) {
    var b = resolveBlock(id);
    return !!(b && b.plant);
  };
  V.isLeaves = function (id) {
    var b = resolveBlock(id);
    return !!(b && LEAF_NAMES[b.name]);
  };
  V.isLog = function (id) {
    var b = resolveBlock(id);
    return !!(b && LOG_NAMES[b.name]);
  };
  V.isOre = function (id) {
    var b = resolveBlock(id);
    return !!(b && ORE_NAMES[b.name]);
  };
  V.isSoil = function (id) {
    var b = resolveBlock(id);
    return !!(b && SOIL_NAMES[b.name]);
  };
  V.isUnbreakable = function (id) {
    var b = resolveBlock(id);
    return !!(b && b.unbreakable);
  };
  V.hasBlockEntity = function (id) {
    var b = resolveBlock(id);
    return !!(b && b.blockEntity);
  };
  V.isRedstoneComponent = function (id) {
    var b = resolveBlock(id);
    return !!(b && b.redstoneComponent);
  };
  V.renderTypeOf = function (id) {
    var b = resolveBlock(id);
    return b ? b.renderType : 'cube';
  };
  V.soundOf = function (id) {
    var b = resolveBlock(id);
    return b ? b.sound : 'stone';
  };
  V.colorOf = function (id) {
    var b = resolveBlock(id);
    return b ? b.color : 0;
  };
  V.hasTag = function (id, tag) {
    var b = resolveBlock(id);
    return !!(b && b.tags.indexOf(tag) !== -1);
  };
  V.blocksWithTag = function (tag) {
    var out = [];
    for (var i = 0; i < V.BLOCKS.length; i++) {
      if (V.BLOCKS[i].tags.indexOf(tag) !== -1) out.push(V.BLOCKS[i].id);
    }
    return out;
  };
  V.allTags = function () {
    var seen = {};
    var out = [];
    for (var i = 0; i < V.BLOCKS.length; i++) {
      var tags = V.BLOCKS[i].tags;
      for (var j = 0; j < tags.length; j++) {
        if (!seen[tags[j]]) { seen[tags[j]] = true; out.push(tags[j]); }
      }
    }
    out.sort();
    return out;
  };
  V.blocksInCategory = function (category) {
    var out = [];
    for (var i = 0; i < V.BLOCKS.length; i++) {
      if (V.BLOCKS[i].category === category) out.push(V.BLOCKS[i]);
    }
    return out;
  };
  V.blockCategories = function () {
    return uniqueStrings(V.BLOCKS.map(function (b) { return b.category; }));
  };

  /* Face culling: should the face of `id` touching `neighbourId`
   * be drawn?  Opaque neighbours hide faces; identical transparent
   * blocks (glass, leaves, liquids) hide shared faces too. */
  V.shouldRenderFace = function (id, neighbourId) {
    var b = resolveBlock(id);
    var n = resolveBlock(neighbourId);
    if (!b || b.id === 0) return false;
    if (!n || n.id === 0) return true;
    if (n.opaque && n.renderType === 'cube') return false;
    if (b.id === n.id && (b.liquid || b.name === 'glass' ||
        LEAF_NAMES[b.name] || b.name === 'ice')) return false;
    if (b.liquid && n.liquid) return false;
    return true;
  };
  V.isFullCube = function (id) {
    var b = resolveBlock(id);
    return !!(b && b.solid && b.opaque && b.renderType === 'cube');
  };
  V.blocksLight = function (id) {
    return V.lightOpacity(id) >= 15;
  };
  /* Light level after passing through one cell of this block. */
  V.attenuateLight = function (id, level) {
    var opacity = Math.max(1, V.lightOpacity(id));
    return clampInt(level - opacity, 0, 15);
  };
  V.combinedLight = function (sky, block) {
    return clampInt(Math.max(sky || 0, block || 0), 0, 15);
  };
  V.packLight = function (sky, block) {
    return (clampInt(sky, 0, 15) << 4) | clampInt(block, 0, 15);
  };
  V.unpackLight = function (packed) {
    packed = packed & 0xff;
    return { sky: (packed >> 4) & 0x0f, block: packed & 0x0f };
  };
  /* Daylight factor 0..1 for a time-of-day in ticks (24000/day,
   * 0 = dawn, 6000 = noon, 12000 = dusk, 18000 = midnight). */
  V.daylightFactor = function (ticks) {
    var t = ((ticks % 24000) + 24000) % 24000;
    var angle = (t / 24000) * Math.PI * 2;
    var sun = Math.sin(angle);
    return clamp(0.5 + sun * 0.65, 0.08, 1);
  };
  V.effectiveSkyLight = function (sky, ticks) {
    return Math.round(clampInt(sky, 0, 15) * V.daylightFactor(ticks));
  };
  V.isDaytime = function (ticks) {
    var t = ((ticks % 24000) + 24000) % 24000;
    return t < 12000;
  };
  V.timeOfDayName = function (ticks) {
    var t = ((ticks % 24000) + 24000) % 24000;
    if (t < 1000) return '清晨';
    if (t < 5500) return '上午';
    if (t < 6500) return '中午';
    if (t < 11000) return '下午';
    if (t < 13000) return '黃昏';
    if (t < 18000) return '夜晚';
    if (t < 23000) return '深夜';
    return '黎明前';
  };

  /* ============================================================
   * Item registry
   * ------------------------------------------------------------
   * V.ITEMS maps string id -> item definition.  Every block gets
   * a block item with the same id automatically; foods, tools and
   * armour are generated from their own tables below; everything
   * else is listed in RAW_ITEMS.  Stacks elsewhere are plain
   * {id, count, durability?} objects.
   * ============================================================ */

  V.ITEMS = {};
  V.ITEM_LIST = [];

  function registerItem(def) {
    if (!def || !def.id) throw new Error('item definition needs an id');
    if (V.ITEMS[def.id]) throw new Error('duplicate item id: ' + def.id);
    def.kind = def.kind || 'misc';
    def.maxStack = def.maxStack || 64;
    def.zh = def.zh || def.id;
    def.rarity = def.rarity || 'common';
    def.category = def.category || def.kind;
    V.ITEMS[def.id] = def;
    V.ITEM_LIST.push(def);
    return def;
  }
  V.registerItem = registerItem;

  /* Block items first, so placeable ids always resolve.  Air,
   * water and lava are not obtainable items in survival, but are
   * registered (creative-only) so stacks never dangle. */
  for (var ib = 0; ib < V.BLOCKS.length; ib++) {
    var blk = V.BLOCKS[ib];
    registerItem({
      id: blk.name,
      zh: blk.zh,
      kind: 'block',
      blockId: blk.id,
      maxStack: 64,
      category: blk.category,
      creativeOnly: blk.name === 'air' || blk.name === 'water' ||
        blk.name === 'lava' || blk.name === 'bedrock' ||
        blk.name === 'reinforced_deepslate',
      fuelTime: blk.fuelTime,
      rarity: blk.name === 'ancient_debris' ||
        blk.name === 'netherite_block' ? 'rare' : 'common'
    });
  }

  /* ---------------- food table ----------------
   * [id, zh, hunger, saturation, opts]
   * opts: always (edible at full hunger), effects [{id,ticks,
   * amplifier,chance}], returns (container item left behind),
   * fast (snack), wolf (wolves can eat), compost chance. */

  var RAW_FOODS = [
    ['apple', '蘋果', 4, 2.4, { compost: 0.65 }],
    ['golden_apple', '金蘋果', 4, 9.6, { always: true, rarity: 'rare', effects: [{ id: 'regeneration', ticks: 100, amplifier: 1 }, { id: 'absorption', ticks: 2400, amplifier: 0 }] }],
    ['enchanted_golden_apple', '附魔金蘋果', 4, 9.6, { always: true, rarity: 'epic', effects: [{ id: 'regeneration', ticks: 400, amplifier: 1 }, { id: 'absorption', ticks: 2400, amplifier: 3 }, { id: 'resistance', ticks: 6000, amplifier: 0 }, { id: 'fire_resistance', ticks: 6000, amplifier: 0 }] }],
    ['bread', '麵包', 5, 6, { compost: 0.85 }],
    ['carrot', '胡蘿蔔', 3, 3.6, { compost: 0.65, plantable: 'carrot' }],
    ['golden_carrot', '金胡蘿蔔', 6, 14.4, { rarity: 'uncommon' }],
    ['potato', '馬鈴薯', 1, 0.6, { compost: 0.65, plantable: 'potato' }],
    ['baked_potato', '烤馬鈴薯', 5, 6, { compost: 0.85 }],
    ['poisonous_potato', '毒馬鈴薯', 2, 1.2, { effects: [{ id: 'poison', ticks: 100, amplifier: 0, chance: 0.6 }] }],
    ['beetroot', '甜菜根', 1, 1.2, { compost: 0.65 }],
    ['melon_slice', '西瓜片', 2, 1.2, { fast: true, compost: 0.5 }],
    ['cookie', '餅乾', 2, 0.4, { fast: true, compost: 0.85 }],
    ['cake', '蛋糕', 14, 2.8, { placeable: false, compost: 1 }],
    ['pumpkin_pie', '南瓜派', 8, 4.8, { compost: 1 }],
    ['mushroom_stew', '蘑菇煲', 6, 7.2, { returns: 'bowl', maxStack: 1 }],
    ['rabbit_stew', '兔肉煲', 10, 12, { returns: 'bowl', maxStack: 1 }],
    ['beetroot_soup', '甜菜湯', 6, 7.2, { returns: 'bowl', maxStack: 1 }],
    ['suspicious_stew', '迷之燉菜', 6, 7.2, { returns: 'bowl', maxStack: 1, effects: [{ id: 'regeneration', ticks: 160, amplifier: 0, chance: 0.5 }] }],
    ['beef', '生牛肉', 3, 1.8, { wolf: true }],
    ['cooked_beef', '牛排', 8, 12.8, { wolf: true }],
    ['porkchop', '生豬排', 3, 1.8, { wolf: true }],
    ['cooked_porkchop', '熟豬排', 8, 12.8, { wolf: true }],
    ['chicken', '生雞肉', 2, 1.2, { effects: [{ id: 'hunger', ticks: 600, amplifier: 0, chance: 0.3 }] }],
    ['cooked_chicken', '烤雞', 6, 7.2, { wolf: true }],
    ['mutton', '生羊肉', 2, 1.2, { wolf: true }],
    ['cooked_mutton', '熟羊肉', 6, 9.6, { wolf: true }],
    ['rabbit', '生兔肉', 3, 1.8, { wolf: true }],
    ['cooked_rabbit', '烤兔肉', 5, 6, { wolf: true }],
    ['cod', '生鱈魚', 2, 0.4, {}],
    ['cooked_cod', '烤鱈魚', 5, 6, {}],
    ['salmon', '生鮭魚', 2, 0.4, {}],
    ['cooked_salmon', '烤鮭魚', 6, 9.6, {}],
    ['tropical_fish', '熱帶魚', 1, 0.2, {}],
    ['pufferfish', '河豚', 1, 0.2, { effects: [{ id: 'poison', ticks: 1200, amplifier: 1 }, { id: 'hunger', ticks: 300, amplifier: 2 }, { id: 'nausea', ticks: 300, amplifier: 0 }] }],
    ['dried_kelp', '海帶乾', 1, 0.6, { fast: true, compost: 0.3 }],
    ['rotten_flesh', '腐肉', 4, 0.8, { effects: [{ id: 'hunger', ticks: 600, amplifier: 0, chance: 0.8 }] }],
    ['spider_eye', '蜘蛛眼', 2, 3.2, { effects: [{ id: 'poison', ticks: 100, amplifier: 0 }] }],
    ['sweet_berries', '甜莓', 2, 0.4, { compost: 0.3 }],
    ['glow_berries', '螢光莓', 2, 0.4, { compost: 0.3 }],
    ['chorus_fruit', '歌萊果', 4, 2.4, { always: true, teleport: true }],
    ['honey_bottle', '蜂蜜瓶', 6, 1.2, { returns: 'glass_bottle', maxStack: 16, clearsPoison: true }],
    ['milk_bucket', '牛奶桶', 0, 0, { drink: true, returns: 'bucket', maxStack: 1, clearsEffects: true }],
    ['wheat', '小麥', 0, 0, { notEdible: true, compost: 0.65 }],
    ['egg', '雞蛋', 0, 0, { throwable: true, maxStack: 16 }]
  ];

  V.FOODS = {};
  for (var fi = 0; fi < RAW_FOODS.length; fi++) {
    var frow = RAW_FOODS[fi];
    var fopts = frow[4] || {};
    var food = {
      id: frow[0],
      zh: frow[1],
      hunger: frow[2],
      saturation: frow[3],
      alwaysEdible: !!fopts.always,
      effects: fopts.effects || [],
      returns: fopts.returns || null,
      fast: !!fopts.fast,
      drink: !!fopts.drink,
      wolfFood: !!fopts.wolf,
      compostChance: fopts.compost || 0,
      clearsEffects: !!fopts.clearsEffects,
      clearsPoison: !!fopts.clearsPoison,
      teleport: !!fopts.teleport,
      edible: !fopts.notEdible && !fopts.throwable
    };
    V.FOODS[food.id] = food;
    registerItem({
      id: food.id,
      zh: food.zh,
      kind: food.edible ? 'food' : 'material',
      maxStack: fopts.maxStack || 64,
      category: 'food',
      rarity: fopts.rarity || 'common',
      hunger: food.hunger,
      saturation: food.saturation,
      compostChance: food.compostChance,
      throwable: !!fopts.throwable,
      plantable: fopts.plantable || null
    });
  }

  /* ---------------- materials & misc items ----------------
   * [id, zh, kind, opts]  kind: material | misc | weapon | tool */

  var RAW_ITEMS = [
    ['stick', '木棒', 'material', {}],
    ['coal', '煤炭', 'material', { fuel: 1600 }],
    ['charcoal', '木炭', 'material', { fuel: 1600 }],
    ['raw_iron', '粗鐵', 'material', {}],
    ['raw_gold', '粗金', 'material', {}],
    ['raw_copper', '粗銅', 'material', {}],
    ['iron_ingot', '鐵錠', 'material', {}],
    ['gold_ingot', '金錠', 'material', {}],
    ['copper_ingot', '銅錠', 'material', {}],
    ['netherite_ingot', '獄髓錠', 'material', { rarity: 'rare' }],
    ['netherite_scrap', '獄髓碎片', 'material', { rarity: 'rare' }],
    ['iron_nugget', '鐵粒', 'material', {}],
    ['gold_nugget', '金粒', 'material', {}],
    ['diamond', '鑽石', 'material', { rarity: 'uncommon' }],
    ['emerald', '綠寶石', 'material', { rarity: 'uncommon' }],
    ['lapis_lazuli', '青金石', 'material', {}],
    ['redstone', '紅石粉', 'material', { category: 'redstone' }],
    ['quartz', '地獄石英', 'material', {}],
    ['amethyst_shard', '紫水晶碎片', 'material', {}],
    ['flint', '燧石', 'material', {}],
    ['string', '線', 'material', {}],
    ['feather', '羽毛', 'material', {}],
    ['leather', '皮革', 'material', {}],
    ['rabbit_hide', '兔子皮', 'material', {}],
    ['clay_ball', '黏土球', 'material', {}],
    ['snowball', '雪球', 'misc', { throwable: true, maxStack: 16 }],
    ['bone', '骨頭', 'material', { compost: 0.65 }],
    ['bone_meal', '骨粉', 'material', { compost: 0.65, fertiliser: true }],
    ['gunpowder', '火藥', 'material', {}],
    ['slime_ball', '史萊姆球', 'material', {}],
    ['honeycomb', '蜂巢', 'material', {}],
    ['glowstone_dust', '螢光石粉', 'material', {}],
    ['sugar', '糖', 'material', {}],
    ['paper', '紙', 'material', {}],
    ['book', '書', 'material', {}],
    ['writable_book', '書和羽毛筆', 'misc', { maxStack: 1 }],
    ['written_book', '成書', 'misc', { maxStack: 16 }],
    ['enchanted_book', '附魔書', 'misc', { maxStack: 1, rarity: 'uncommon' }],
    ['bowl', '碗', 'misc', {}],
    ['glass_bottle', '玻璃瓶', 'misc', {}],
    ['experience_bottle', '經驗瓶', 'misc', { throwable: true, rarity: 'uncommon' }],
    ['fire_charge', '火焰彈', 'misc', { throwable: true }],
    ['firework_rocket', '煙火', 'misc', {}],
    ['firework_star', '煙火之星', 'misc', {}],
    ['nether_star', '地獄之星', 'material', { rarity: 'epic' }],
    ['dragon_breath', '龍息', 'material', { rarity: 'rare' }],
    ['shulker_shell', '界伏蚌殼', 'material', { rarity: 'rare' }],
    ['prismarine_shard', '海磷碎片', 'material', {}],
    ['prismarine_crystals', '海磷晶體', 'material', {}],
    ['nautilus_shell', '鸚鵡螺殼', 'material', { rarity: 'uncommon' }],
    ['heart_of_the_sea', '海洋之心', 'material', { rarity: 'rare' }],
    ['scute', '海龜鱗甲', 'material', {}],
    ['phantom_membrane', '夜魅皮膜', 'material', {}],
    ['ink_sac', '墨囊', 'material', { dye: 'black' }],
    ['glow_ink_sac', '螢光墨囊', 'material', {}],
    ['cocoa_beans', '可可豆', 'material', { dye: 'brown', compost: 0.65 }],
    ['wheat_seeds', '小麥種子', 'material', { compost: 0.3, plantable: 'wheat_crop' }],
    ['beetroot_seeds', '甜菜種子', 'material', { compost: 0.3 }],
    ['melon_seeds', '西瓜種子', 'material', { compost: 0.3 }],
    ['pumpkin_seeds', '南瓜種子', 'material', { compost: 0.3 }],
    ['torchflower_seeds', '火把花種子', 'material', { compost: 0.3 }],
    ['pitcher_pod', '瓶子草莢果', 'material', { compost: 0.3 }],
    ['nether_wart', '地獄疙瘩', 'material', { brewing: true }],
    ['blaze_rod', '烈焰桿', 'material', { fuel: 2400 }],
    ['blaze_powder', '烈焰粉', 'material', { brewing: true }],
    ['ghast_tear', '地獄幽靈之淚', 'material', { brewing: true }],
    ['magma_cream', '岩漿球', 'material', { brewing: true }],
    ['fermented_spider_eye', '發酵蜘蛛眼', 'material', { brewing: true }],
    ['ender_pearl', '終界珍珠', 'misc', { throwable: true, maxStack: 16 }],
    ['ender_eye', '終界之眼', 'misc', { rarity: 'uncommon' }],
    ['bucket', '鐵桶', 'misc', { maxStack: 16 }],
    ['water_bucket', '水桶', 'misc', { maxStack: 1 }],
    ['lava_bucket', '熔岩桶', 'misc', { maxStack: 1, fuel: 20000 }],
    ['powder_snow_bucket', '細雪桶', 'misc', { maxStack: 1 }],
    ['cod_bucket', '鱈魚桶', 'misc', { maxStack: 1 }],
    ['salmon_bucket', '鮭魚桶', 'misc', { maxStack: 1 }],
    ['tropical_fish_bucket', '熱帶魚桶', 'misc', { maxStack: 1 }],
    ['pufferfish_bucket', '河豚桶', 'misc', { maxStack: 1 }],
    ['axolotl_bucket', '六角恐龍桶', 'misc', { maxStack: 1 }],
    ['tadpole_bucket', '蝌蚪桶', 'misc', { maxStack: 1 }],
    ['bow', '弓', 'weapon', { maxStack: 1, durability: 384, damage: 9, ranged: true }],
    ['crossbow', '弩', 'weapon', { maxStack: 1, durability: 465, damage: 11, ranged: true }],
    ['arrow', '箭', 'misc', { ammo: 'bow' }],
    ['spectral_arrow', '光靈箭', 'misc', { ammo: 'bow' }],
    ['tipped_arrow', '藥水箭', 'misc', { ammo: 'bow' }],
    ['trident', '三叉戟', 'weapon', { maxStack: 1, durability: 250, damage: 9, rarity: 'rare' }],
    ['shield', '盾牌', 'misc', { maxStack: 1, durability: 336, blocksDamage: true }],
    ['fishing_rod', '釣竿', 'tool', { maxStack: 1, durability: 64 }],
    ['carrot_on_a_stick', '胡蘿蔔釣竿', 'tool', { maxStack: 1, durability: 25 }],
    ['warped_fungus_on_a_stick', '扭曲蕈菇釣竿', 'tool', { maxStack: 1, durability: 100 }],
    ['shears', '剪刀', 'tool', { maxStack: 1, durability: 238, toolKind: 'shears', speed: 5 }],
    ['flint_and_steel', '打火石', 'tool', { maxStack: 1, durability: 64, ignites: true }],
    ['compass', '指南針', 'misc', {}],
    ['recovery_compass', '追溯指南針', 'misc', { rarity: 'uncommon' }],
    ['clock', '時鐘', 'misc', {}],
    ['map', '地圖', 'misc', {}],
    ['filled_map', '已繪製地圖', 'misc', { maxStack: 1 }],
    ['name_tag', '命名牌', 'misc', { rarity: 'uncommon' }],
    ['saddle', '鞍', 'misc', { maxStack: 1 }],
    ['lead', '拴繩', 'misc', {}],
    ['elytra', '鞘翅', 'misc', { maxStack: 1, durability: 432, rarity: 'epic', slot: 'chestplate' }],
    ['totem_of_undying', '不死圖騰', 'misc', { maxStack: 1, rarity: 'rare', savesFromDeath: true }],
    ['potion', '藥水', 'misc', { maxStack: 1, drink: true }],
    ['splash_potion', '飛濺藥水', 'misc', { maxStack: 1, throwable: true }],
    ['lingering_potion', '滯留藥水', 'misc', { maxStack: 1, throwable: true }],
    ['minecart', '礦車', 'misc', { maxStack: 1 }],
    ['chest_minecart', '箱子礦車', 'misc', { maxStack: 1 }],
    ['furnace_minecart', '熔爐礦車', 'misc', { maxStack: 1 }],
    ['hopper_minecart', '漏斗礦車', 'misc', { maxStack: 1 }],
    ['tnt_minecart', 'TNT 礦車', 'misc', { maxStack: 1 }],
    ['powered_rail', '動力鐵軌', 'misc', { category: 'redstone' }],
    ['detector_rail', '探測鐵軌', 'misc', { category: 'redstone' }],
    ['activator_rail', '觸發鐵軌', 'misc', { category: 'redstone' }],
    ['goat_horn', '山羊角', 'misc', { maxStack: 1 }],
    ['echo_shard', '回響碎片', 'material', { rarity: 'rare' }],
    ['brush', '刷子', 'tool', { maxStack: 1, durability: 64 }],
    ['disc_fragment', '唱片碎片', 'material', {}],
    ['armor_trim_template', '盔甲紋飾範本', 'misc', { rarity: 'rare' }],
    ['netherite_upgrade_template', '獄髓升級範本', 'misc', { rarity: 'rare' }],
    ['pottery_sherd', '陶片', 'material', {}],
    ['trial_key', '試煉鑰匙', 'misc', { rarity: 'uncommon' }],
    ['ominous_trial_key', '不祥試煉鑰匙', 'misc', { rarity: 'rare' }],
    ['wind_charge', '風彈', 'misc', { throwable: true }],
    ['breeze_rod', '旋風桿', 'material', {}],
    ['heavy_core', '沉重核心', 'material', { rarity: 'rare' }],
    ['mace', '重錘', 'weapon', { maxStack: 1, durability: 500, damage: 6, rarity: 'rare' }],
    ['ominous_bottle', '不祥之瓶', 'misc', { maxStack: 1, drink: true }],
    ['popped_chorus_fruit', '爆開的歌萊果', 'material', {}],
    ['dragon_egg', '龍蛋', 'misc', { maxStack: 1, rarity: 'epic' }],
    ['netherite_horse_armor', '獄髓馬鎧', 'misc', { maxStack: 1, rarity: 'rare' }],
    ['diamond_horse_armor', '鑽石馬鎧', 'misc', { maxStack: 1 }],
    ['golden_horse_armor', '金馬鎧', 'misc', { maxStack: 1 }],
    ['iron_horse_armor', '鐵馬鎧', 'misc', { maxStack: 1 }],
    ['leather_horse_armor', '皮革馬鎧', 'misc', { maxStack: 1 }],
    ['wolf_armor', '狼鎧', 'misc', { maxStack: 1, durability: 64 }],
    ['turtle_helmet', '海龜殼', 'armor', { maxStack: 1, durability: 275, slot: 'helmet', defense: 2, toughness: 0, waterBreathing: true }],
    ['carved_pumpkin', '雕刻南瓜', 'misc', { slot: 'helmet' }],
    ['item_frame', '物品展示框', 'misc', { category: 'decoration' }],
    ['glow_item_frame', '螢光物品展示框', 'misc', { category: 'decoration' }],
    ['painting', '畫', 'misc', { category: 'decoration' }],
    ['armor_stand', '盔甲座', 'misc', { maxStack: 16, category: 'decoration' }],
    ['banner', '旗幟', 'misc', { maxStack: 16, category: 'decoration' }],
    ['flower_pot', '花盆', 'misc', { category: 'decoration' }],
    ['brewing_stand', '釀造台', 'misc', { category: 'functional' }],
    ['cauldron', '鍋釜', 'misc', { category: 'functional' }],
    ['anvil', '鐵砧', 'misc', { category: 'functional', maxStack: 1 }],
    ['enchanting_table', '附魔台', 'misc', { category: 'functional' }],
    ['grindstone', '砂輪', 'misc', { category: 'functional' }],
    ['smithing_table', '鍛造台', 'misc', { category: 'functional' }],
    ['stonecutter', '切石機', 'misc', { category: 'functional' }],
    ['loom', '織布機', 'misc', { category: 'functional' }],
    ['cartography_table', '製圖台', 'misc', { category: 'functional' }],
    ['fletching_table', '製箭台', 'misc', { category: 'functional' }],
    ['blast_furnace', '高爐', 'misc', { category: 'functional' }],
    ['smoker', '煙燻爐', 'misc', { category: 'functional' }],
    ['hopper', '漏斗', 'misc', { category: 'redstone' }],
    ['dispenser', '發射器', 'misc', { category: 'redstone' }],
    ['dropper', '投擲器', 'misc', { category: 'redstone' }],
    ['observer', '偵測器', 'misc', { category: 'redstone' }],
    ['comparator', '紅石比較器', 'misc', { category: 'redstone' }],
    ['daylight_detector', '日光感測器', 'misc', { category: 'redstone' }],
    ['tripwire_hook', '絆線鉤', 'misc', { category: 'redstone' }],
    ['target', '標靶', 'misc', { category: 'redstone' }],
    ['lightning_rod', '避雷針', 'misc', { category: 'functional' }],
    ['spyglass', '望遠鏡', 'misc', { maxStack: 1 }],
    ['bundle', '收納袋', 'misc', { maxStack: 1, container: true }],
    ['shulker_box', '界伏盒', 'misc', { maxStack: 1, container: true, category: 'functional' }],
    ['ender_chest', '終界箱', 'misc', { category: 'functional', rarity: 'uncommon' }],
    ['beacon', '信標', 'misc', { category: 'functional', rarity: 'rare' }],
    ['conduit', '潮湧核心', 'misc', { category: 'functional', rarity: 'rare' }],
    ['respawn_anchor', '重生錨', 'misc', { category: 'functional' }],
    ['scaffolding', '鷹架', 'misc', { climbableItem: true }],
    ['candle', '蠟燭', 'misc', { lightItem: 3, category: 'decoration' }],
    ['end_crystal', '終界水晶', 'misc', { maxStack: 1, rarity: 'rare' }],
    ['wither_skeleton_skull', '凋零骷髏頭顱', 'misc', { maxStack: 1, rarity: 'rare' }],
    ['zombie_head', '殭屍頭顱', 'misc', { maxStack: 1 }],
    ['skeleton_skull', '骷髏頭顱', 'misc', { maxStack: 1 }],
    ['creeper_head', '苦力怕頭顱', 'misc', { maxStack: 1 }],
    ['dragon_head', '龍首', 'misc', { maxStack: 1, rarity: 'rare' }],
    ['piglin_head', '豬布林頭顱', 'misc', { maxStack: 1 }],
    ['player_head', '玩家頭顱', 'misc', { maxStack: 1 }],
    ['knowledge_book', '知識之書', 'misc', { maxStack: 1, creativeOnly: true }],
    ['debug_stick', '除錯棒', 'tool', { maxStack: 1, creativeOnly: true }],
    ['structure_block', '結構方塊', 'misc', { creativeOnly: true }],
    ['jigsaw_block', '拼圖方塊', 'misc', { creativeOnly: true }],
    ['command_block', '指令方塊', 'misc', { creativeOnly: true }],
    ['barrier', '屏障', 'misc', { creativeOnly: true }],
    ['light_block', '光源方塊', 'misc', { creativeOnly: true }]
  ];

  for (var ri = 0; ri < RAW_ITEMS.length; ri++) {
    var rrow = RAW_ITEMS[ri];
    var ropts = rrow[3] || {};
    registerItem({
      id: rrow[0],
      zh: rrow[1],
      kind: rrow[2],
      maxStack: ropts.maxStack || 64,
      category: ropts.category ||
        (rrow[2] === 'weapon' || rrow[2] === 'armor' ? 'combat' :
         rrow[2] === 'tool' ? 'tools' : rrow[2]),
      rarity: ropts.rarity || 'common',
      durability: ropts.durability || 0,
      damage: ropts.damage || 0,
      toolKind: ropts.toolKind || null,
      speed: ropts.speed || 0,
      fuelTime: ropts.fuel || 0,
      compostChance: ropts.compost || 0,
      throwable: !!ropts.throwable,
      ammo: ropts.ammo || null,
      slot: ropts.slot || null,
      defense: ropts.defense || 0,
      toughness: ropts.toughness || 0,
      creativeOnly: !!ropts.creativeOnly,
      container: !!ropts.container,
      brewing: !!ropts.brewing,
      fertiliser: !!ropts.fertiliser,
      dye: ropts.dye || null,
      plantable: ropts.plantable || null,
      savesFromDeath: !!ropts.savesFromDeath,
      blocksDamage: !!ropts.blocksDamage,
      ignites: !!ropts.ignites,
      ranged: !!ropts.ranged,
      drink: !!ropts.drink,
      waterBreathing: !!ropts.waterBreathing
    });
  }

  /* Dyes, coloured beds, boats, music discs and spawn eggs are
   * generated from name tables so ids stay systematic. */
  V.DYE_COLORS = [
    ['white', '白色', 0xf9fffe], ['orange', '橘色', 0xf9801d],
    ['magenta', '洋紅色', 0xc74ebd], ['light_blue', '淺藍色', 0x3ab3da],
    ['yellow', '黃色', 0xfed83d], ['lime', '淺綠色', 0x80c71f],
    ['pink', '粉紅色', 0xf38baa], ['gray', '灰色', 0x474f52],
    ['light_gray', '淺灰色', 0x9d9d97], ['cyan', '青色', 0x169c9c],
    ['purple', '紫色', 0x8932b8], ['blue', '藍色', 0x3c44aa],
    ['brown', '棕色', 0x835432], ['green', '綠色', 0x5e7c16],
    ['red', '紅色', 0xb02e26], ['black', '黑色', 0x1d1d21]
  ];
  V.DYE_BY_NAME = {};
  for (var di = 0; di < V.DYE_COLORS.length; di++) {
    var dye = V.DYE_COLORS[di];
    V.DYE_BY_NAME[dye[0]] = { name: dye[0], zh: dye[1], color: dye[2] };
    registerItem({
      id: dye[0] + '_dye', zh: dye[1] + '染料', kind: 'material',
      category: 'material', dye: dye[0], color: dye[2]
    });
    registerItem({
      id: dye[0] + '_bed', zh: dye[1] + '床', kind: 'misc',
      category: 'functional', maxStack: 1, color: dye[2],
      placesBlock: 'bed'
    });
    registerItem({
      id: dye[0] + '_wool', zh: dye[1] + '羊毛', kind: 'block',
      category: 'decoration', color: dye[2], placesBlock: 'wool'
    });
    registerItem({
      id: dye[0] + '_concrete', zh: dye[1] + '混凝土', kind: 'block',
      category: 'building', color: dye[2], placesBlock: 'concrete'
    });
    registerItem({
      id: dye[0] + '_terracotta', zh: dye[1] + '陶土', kind: 'block',
      category: 'building', color: dye[2], placesBlock: 'terracotta'
    });
  }

  var BOAT_WOODS = [
    ['oak', '橡木'], ['spruce', '杉木'], ['birch', '樺木'],
    ['jungle', '叢林木'], ['acacia', '相思木'], ['dark_oak', '黑橡木'],
    ['mangrove', '紅樹林木'], ['cherry', '櫻花木']
  ];
  for (var boi = 0; boi < BOAT_WOODS.length; boi++) {
    registerItem({
      id: BOAT_WOODS[boi][0] + '_boat',
      zh: BOAT_WOODS[boi][1] + '船', kind: 'misc', maxStack: 1,
      vehicle: 'boat'
    });
    registerItem({
      id: BOAT_WOODS[boi][0] + '_chest_boat',
      zh: BOAT_WOODS[boi][1] + '箱子船', kind: 'misc', maxStack: 1,
      vehicle: 'boat', container: true
    });
  }
  registerItem({ id: 'bamboo_raft', zh: '竹筏', kind: 'misc', maxStack: 1, vehicle: 'boat' });
  registerItem({ id: 'bamboo_chest_raft', zh: '箱子竹筏', kind: 'misc', maxStack: 1, vehicle: 'boat', container: true });

  var DISC_NAMES = ['13', 'cat', 'blocks', 'chirp', 'far', 'mall', 'mellohi',
    'stal', 'strad', 'ward', '11', 'wait', 'otherside', '5', 'pigstep',
    'relic', 'creator', 'precipice'];
  for (var dci = 0; dci < DISC_NAMES.length; dci++) {
    registerItem({
      id: 'music_disc_' + DISC_NAMES[dci],
      zh: '音樂唱片 ' + DISC_NAMES[dci], kind: 'misc', maxStack: 1,
      rarity: 'rare', category: 'misc'
    });
  }

  var SPAWN_EGGS = [
    ['pig', '豬'], ['cow', '牛'], ['sheep', '羊'], ['chicken', '雞'],
    ['wolf', '狼'], ['cat', '貓'], ['horse', '馬'], ['villager', '村民'],
    ['zombie', '殭屍'], ['skeleton', '骷髏'], ['creeper', '苦力怕'],
    ['spider', '蜘蛛'], ['enderman', '終界使者'], ['slime', '史萊姆'],
    ['bee', '蜜蜂'], ['axolotl', '六角恐龍'], ['frog', '青蛙'],
    ['warden', '伏守者'], ['allay', '悅靈'], ['camel', '駱駝']
  ];
  for (var sei = 0; sei < SPAWN_EGGS.length; sei++) {
    registerItem({
      id: SPAWN_EGGS[sei][0] + '_spawn_egg',
      zh: SPAWN_EGGS[sei][1] + '生怪蛋', kind: 'misc',
      category: 'spawn_egg', spawns: SPAWN_EGGS[sei][0]
    });
  }

  /* ---------------- tools ----------------
   * Tier numbering is the harvest ladder used by minToolTier:
   * wood 0, stone 1, iron 2, gold 2 (fast but fragile, harvests
   * like iron in this lite ruleset), diamond 3, netherite 4. */

  V.TOOL_TIERS = {
    wood:      { name: 'wood',      zh: '木',     tier: 0, speed: 2,  durability: 59,   damageBonus: 0, enchantability: 15, repair: 'planks' },
    stone:     { name: 'stone',     zh: '石',     tier: 1, speed: 4,  durability: 131,  damageBonus: 1, enchantability: 5,  repair: 'cobblestone' },
    iron:      { name: 'iron',      zh: '鐵',     tier: 2, speed: 6,  durability: 250,  damageBonus: 2, enchantability: 14, repair: 'iron_ingot' },
    gold:      { name: 'gold',      zh: '金',     tier: 2, speed: 12, durability: 32,   damageBonus: 0, enchantability: 22, repair: 'gold_ingot' },
    diamond:   { name: 'diamond',   zh: '鑽石',   tier: 3, speed: 8,  durability: 1561, damageBonus: 3, enchantability: 10, repair: 'diamond' },
    netherite: { name: 'netherite', zh: '獄髓',   tier: 4, speed: 9,  durability: 2031, damageBonus: 4, enchantability: 15, repair: 'netherite_ingot', fireproof: true }
  };
  V.TOOL_TIER_ORDER = ['wood', 'stone', 'iron', 'gold', 'diamond', 'netherite'];

  var TOOL_KINDS = {
    pickaxe: { zh: '鎬', baseDamage: 2, attackSpeed: 1.2 },
    axe:     { zh: '斧', baseDamage: 6, attackSpeed: 0.9 },
    shovel:  { zh: '鏟', baseDamage: 2, attackSpeed: 1.0 },
    hoe:     { zh: '鋤', baseDamage: 1, attackSpeed: 2.0 },
    sword:   { zh: '劍', baseDamage: 4, attackSpeed: 1.6 }
  };
  V.TOOL_KINDS = TOOL_KINDS;

  function toolDamage(kind, tierDef) {
    if (kind === 'sword') return 4 + tierDef.damageBonus;
    if (kind === 'axe') {
      /* Axes hit hard but swing slowly; wood/gold axes are the
       * famous exception that out-damage their tier. */
      var axeTable = { wood: 7, stone: 9, iron: 9, gold: 7, diamond: 9, netherite: 10 };
      return axeTable[tierDef.name] || 7;
    }
    if (kind === 'pickaxe') return 2 + tierDef.damageBonus;
    if (kind === 'shovel') return 2.5 + tierDef.damageBonus * 0.5;
    if (kind === 'hoe') {
      var hoeTable = { wood: 1, stone: 1, iron: 1, gold: 1, diamond: 1, netherite: 1 };
      return hoeTable[tierDef.name] || 1;
    }
    return 1;
  }
  function toolAttackSpeed(kind, tierDef) {
    if (kind === 'axe') {
      var speedTable = { wood: 0.8, stone: 0.8, iron: 0.9, gold: 1.0, diamond: 1.0, netherite: 1.0 };
      return speedTable[tierDef.name] || 0.9;
    }
    if (kind === 'hoe') {
      var hoeSpeed = { wood: 1, stone: 2, iron: 3, gold: 1, diamond: 4, netherite: 4 };
      return hoeSpeed[tierDef.name] || 2;
    }
    return TOOL_KINDS[kind].attackSpeed;
  }

  V.TOOLS = {};
  for (var tki = 0; tki < V.TOOL_TIER_ORDER.length; tki++) {
    var tierName = V.TOOL_TIER_ORDER[tki];
    var tierDef = V.TOOL_TIERS[tierName];
    var kindNames = Object.keys(TOOL_KINDS);
    for (var kki = 0; kki < kindNames.length; kki++) {
      var kind = kindNames[kki];
      var idPrefix = tierName === 'wood' ? 'wooden' :
        tierName === 'gold' ? 'golden' : tierName;
      var toolId = idPrefix + '_' + kind;
      var toolDef = {
        id: toolId,
        zh: tierDef.zh + TOOL_KINDS[kind].zh,
        kind: kind === 'sword' ? 'weapon' : 'tool',
        toolKind: kind,
        tier: tierDef.tier,
        tierName: tierName,
        speed: tierDef.speed,
        damage: toolDamage(kind, tierDef),
        attackSpeed: toolAttackSpeed(kind, tierDef),
        durability: tierDef.durability,
        enchantability: tierDef.enchantability,
        repairMaterial: tierDef.repair,
        fireproof: !!tierDef.fireproof,
        maxStack: 1,
        category: kind === 'sword' ? 'combat' : 'tools',
        rarity: tierName === 'netherite' ? 'rare' :
          tierName === 'diamond' ? 'uncommon' : 'common'
      };
      V.TOOLS[toolId] = toolDef;
      registerItem(toolDef);
    }
  }

  /* ---------------- armour ---------------- */

  V.ARMOR_MATERIALS = {
    leather:   { name: 'leather',   zh: '皮革', defense: { helmet: 1, chestplate: 3, leggings: 2, boots: 1 }, toughness: 0, durabilityFactor: 5,  enchantability: 15, repair: 'leather', knockbackResistance: 0 },
    chain:     { name: 'chain',     zh: '鎖鏈', defense: { helmet: 2, chestplate: 5, leggings: 4, boots: 1 }, toughness: 0, durabilityFactor: 15, enchantability: 12, repair: 'iron_ingot', knockbackResistance: 0 },
    iron:      { name: 'iron',      zh: '鐵',   defense: { helmet: 2, chestplate: 6, leggings: 5, boots: 2 }, toughness: 0, durabilityFactor: 15, enchantability: 9,  repair: 'iron_ingot', knockbackResistance: 0 },
    gold:      { name: 'gold',      zh: '金',   defense: { helmet: 2, chestplate: 5, leggings: 3, boots: 1 }, toughness: 0, durabilityFactor: 7,  enchantability: 25, repair: 'gold_ingot', knockbackResistance: 0 },
    diamond:   { name: 'diamond',   zh: '鑽石', defense: { helmet: 3, chestplate: 8, leggings: 6, boots: 3 }, toughness: 2, durabilityFactor: 33, enchantability: 10, repair: 'diamond', knockbackResistance: 0 },
    netherite: { name: 'netherite', zh: '獄髓', defense: { helmet: 3, chestplate: 8, leggings: 6, boots: 3 }, toughness: 3, durabilityFactor: 37, enchantability: 15, repair: 'netherite_ingot', knockbackResistance: 0.1, fireproof: true }
  };
  V.ARMOR_MATERIAL_ORDER = ['leather', 'chain', 'iron', 'gold', 'diamond', 'netherite'];
  V.ARMOR_SLOTS = ['helmet', 'chestplate', 'leggings', 'boots'];
  var ARMOR_SLOT_ZH = { helmet: '頭盔', chestplate: '胸甲', leggings: '護腿', boots: '靴子' };
  var ARMOR_SLOT_DURABILITY = { helmet: 11, chestplate: 16, leggings: 15, boots: 13 };
  V.ARMOR_SLOT_ZH = ARMOR_SLOT_ZH;

  V.ARMOR = {};
  for (var ami = 0; ami < V.ARMOR_MATERIAL_ORDER.length; ami++) {
    var matName = V.ARMOR_MATERIAL_ORDER[ami];
    var mat = V.ARMOR_MATERIALS[matName];
    for (var asi = 0; asi < V.ARMOR_SLOTS.length; asi++) {
      var slot = V.ARMOR_SLOTS[asi];
      var armorPrefix = matName === 'chain' ? 'chainmail' :
        matName === 'gold' ? 'golden' : matName;
      var armorId = armorPrefix + '_' + slot;
      var armorDef = {
        id: armorId,
        zh: mat.zh + ARMOR_SLOT_ZH[slot],
        kind: 'armor',
        slot: slot,
        material: matName,
        defense: mat.defense[slot],
        toughness: mat.toughness,
        durability: mat.durabilityFactor * ARMOR_SLOT_DURABILITY[slot],
        enchantability: mat.enchantability,
        repairMaterial: mat.repair,
        knockbackResistance: mat.knockbackResistance,
        fireproof: !!mat.fireproof,
        maxStack: 1,
        category: 'combat',
        rarity: matName === 'netherite' ? 'rare' :
          matName === 'diamond' ? 'uncommon' : 'common'
      };
      V.ARMOR[armorId] = armorDef;
      registerItem(armorDef);
    }
  }

  V.ITEM_COUNT = V.ITEM_LIST.length;
  V.NON_BLOCK_ITEM_COUNT = V.ITEM_LIST.filter(function (it) {
    return it.kind !== 'block';
  }).length;

  /* Aliases other teams may reasonably use; getItem() and
   * makeStack() canonicalise them to the registered id. */
  V.ITEM_ALIASES = {
    redstone_dust: 'redstone',
    slimeball: 'slime_ball',
    lapis: 'lapis_lazuli',
    bonemeal: 'bone_meal',
    gun_powder: 'gunpowder',
    flint_and_steel_item: 'flint_and_steel'
  };
  (function buildAliases() {
    var kinds = ['pickaxe', 'axe', 'shovel', 'hoe', 'sword'];
    var i, j;
    for (i = 0; i < kinds.length; i++) {
      V.ITEM_ALIASES['wood_' + kinds[i]] = 'wooden_' + kinds[i];
      V.ITEM_ALIASES['gold_' + kinds[i]] = 'golden_' + kinds[i];
    }
    for (j = 0; j < V.ARMOR_SLOTS.length; j++) {
      V.ITEM_ALIASES['gold_' + V.ARMOR_SLOTS[j]] =
        'golden_' + V.ARMOR_SLOTS[j];
      V.ITEM_ALIASES['chain_' + V.ARMOR_SLOTS[j]] =
        'chainmail_' + V.ARMOR_SLOTS[j];
    }
  })();
  V.canonicalItemId = function (id) {
    if (typeof id !== 'string') return id;
    return V.ITEM_ALIASES[id] || id;
  };

  /* ---------------- item lookup helpers ---------------- */

  function itemIdOf(item) {
    if (!item) return null;
    if (typeof item === 'string') return V.canonicalItemId(item);
    if (typeof item === 'object' && item.id) {
      return V.canonicalItemId(item.id);
    }
    return null;
  }
  V.itemIdOf = itemIdOf;
  V.getItem = function (item) {
    var id = itemIdOf(item);
    return id ? (V.ITEMS[id] || null) : null;
  };
  V.itemExists = function (item) {
    return !!V.getItem(item);
  };
  V.itemZh = function (item) {
    var def = V.getItem(item);
    return def ? def.zh : String(itemIdOf(item) || '');
  };
  V.itemKind = function (item) {
    var def = V.getItem(item);
    return def ? def.kind : null;
  };
  V.maxStackOf = function (item) {
    var def = V.getItem(item);
    return def ? def.maxStack : 64;
  };
  V.isBlockItem = function (item) {
    var def = V.getItem(item);
    return !!(def && def.kind === 'block');
  };
  V.isToolItem = function (item) {
    var def = V.getItem(item);
    return !!(def && (def.toolKind || def.kind === 'tool'));
  };
  V.isWeaponItem = function (item) {
    var def = V.getItem(item);
    return !!(def && def.kind === 'weapon');
  };
  V.isArmorItem = function (item) {
    var def = V.getItem(item);
    return !!(def && def.kind === 'armor');
  };
  V.isFoodItem = function (item) {
    var id = itemIdOf(item);
    return !!(id && V.FOODS[id] && V.FOODS[id].edible);
  };
  V.placedBlockId = function (item) {
    var def = V.getItem(item);
    if (!def) return -1;
    if (def.blockId !== undefined) return def.blockId;
    if (def.placesBlock) return V.blockId(def.placesBlock);
    return -1;
  };
  V.itemsInCategory = function (category) {
    return V.ITEM_LIST.filter(function (it) {
      return it.category === category && !it.creativeOnly;
    });
  };
  V.itemCategories = function () {
    return uniqueStrings(V.ITEM_LIST.map(function (it) { return it.category; }));
  };
  V.searchItems = function (query, limit) {
    var q = String(query || '').trim().toLowerCase();
    var out = [];
    var max = limit || 50;
    for (var i = 0; i < V.ITEM_LIST.length && out.length < max; i++) {
      var it = V.ITEM_LIST[i];
      if (!q || it.id.indexOf(q) !== -1 || it.zh.indexOf(q) !== -1) {
        out.push(it);
      }
    }
    return out;
  };
  V.searchBlocks = function (query, limit) {
    var q = String(query || '').trim().toLowerCase();
    var out = [];
    var max = limit || 50;
    for (var i = 0; i < V.BLOCKS.length && out.length < max; i++) {
      var b = V.BLOCKS[i];
      if (!q || b.name.indexOf(q) !== -1 || b.zh.indexOf(q) !== -1) {
        out.push(b);
      }
    }
    return out;
  };
  /* Rarity ordering for sorting / tooltip colours. */
  V.RARITY_ORDER = { common: 0, uncommon: 1, rare: 2, epic: 3 };
  V.RARITY_ZH = { common: '普通', uncommon: '罕見', rare: '稀有', epic: '史詩' };
  V.RARITY_COLOR = {
    common: '#ffffff', uncommon: '#ffff55',
    rare: '#55ffff', epic: '#ff55ff'
  };
  V.rarityOf = function (item) {
    var def = V.getItem(item);
    return def ? def.rarity : 'common';
  };

  /* ============================================================
   * Colours
   * ============================================================ */

  V.hexToRgb = function (hex) {
    hex = hex >>> 0;
    return { r: (hex >> 16) & 0xff, g: (hex >> 8) & 0xff, b: hex & 0xff };
  };
  V.rgbToHex = function (r, g, b) {
    r = clampInt(r, 0, 255);
    g = clampInt(g, 0, 255);
    b = clampInt(b, 0, 255);
    return (r << 16) | (g << 8) | b;
  };
  V.hexToCss = function (hex) {
    var s = (hex >>> 0).toString(16);
    while (s.length < 6) s = '0' + s;
    return '#' + s;
  };
  V.cssToHex = function (css) {
    if (typeof css !== 'string') return 0;
    var m = css.trim().match(/^#?([0-9a-fA-F]{6})$/);
    return m ? parseInt(m[1], 16) : 0;
  };
  V.shadeColor = function (hex, factor) {
    var c = V.hexToRgb(hex);
    return V.rgbToHex(c.r * factor, c.g * factor, c.b * factor);
  };
  V.tintColor = function (hex, other, amount) {
    var a = V.hexToRgb(hex);
    var b = V.hexToRgb(other);
    return V.rgbToHex(
      lerp(a.r, b.r, amount),
      lerp(a.g, b.g, amount),
      lerp(a.b, b.b, amount)
    );
  };
  V.blendColors = function (colors, weights) {
    var r = 0, g = 0, b = 0, total = 0;
    for (var i = 0; i < colors.length; i++) {
      var w = weights && weights[i] !== undefined ? weights[i] : 1;
      var c = V.hexToRgb(colors[i]);
      r += c.r * w;
      g += c.g * w;
      b += c.b * w;
      total += w;
    }
    if (!total) return 0;
    return V.rgbToHex(r / total, g / total, b / total);
  };
  V.colorLuminance = function (hex) {
    var c = V.hexToRgb(hex);
    return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
  };
  V.contrastTextColor = function (hex) {
    return V.colorLuminance(hex) > 0.55 ? '#1a1a1a' : '#f5f5f5';
  };
  /* Minimap colour with simple height / water-depth shading. */
  V.minimapColor = function (id, opts) {
    opts = opts || {};
    var b = resolveBlock(id);
    if (!b) return 0x000000;
    var color = b.color;
    if (opts.biomeTint && (b.name === 'grass' || LEAF_NAMES[b.name])) {
      color = V.tintColor(color, opts.biomeTint, 0.45);
    }
    if (b.liquid === 'water' && opts.depth) {
      color = V.shadeColor(color, clamp(1 - opts.depth * 0.07, 0.35, 1));
    }
    if (opts.height !== undefined) {
      var shade = clamp(0.82 + (opts.height - V.SEA) * 0.008, 0.6, 1.18);
      color = V.shadeColor(color, shade);
    }
    if (opts.slope) {
      color = V.shadeColor(color, clamp(1 - Math.abs(opts.slope) * 0.05, 0.7, 1));
    }
    return color;
  };
  V.dyeColor = function (dyeName) {
    var d = V.DYE_BY_NAME[dyeName];
    return d ? d.color : null;
  };
  /* Dyeing leather / wool averages the dye into the base colour,
   * matching the washed-out result players expect. */
  V.dyedColor = function (baseColor, dyeName) {
    var dye = V.dyeColor(dyeName);
    if (dye === null) return baseColor;
    return V.blendColors([baseColor, dye], [1, 2]);
  };

  /* ============================================================
   * Procedural texture descriptors
   * ------------------------------------------------------------
   * The renderer builds a texture atlas from these descriptors:
   * each texture has a base colour, a small palette, a pattern
   * type and deterministic noise parameters.  Descriptors are
   * generated from the block table (plus a handful of state
   * variants) instead of being hand-listed, so adding a block
   * automatically gives it textures.
   * ============================================================ */

  var ORE_ACCENTS = {
    coal_ore: 0x1a1a1a, iron_ore: 0xd8af93, gold_ore: 0xfcee4b,
    diamond_ore: 0x6ff2e4, redstone_ore: 0xff2a1a,
    lapis_ore: 0x2a4ad8, emerald_ore: 0x2ee85a,
    ancient_debris: 0x8a6a52
  };
  var TEXTURE_BASE_OVERRIDES = {
    grass_top: 0x7cbd4f, grass_side: 0x8a5f3c, dirt: 0x8a5f3c,
    log_top: 0xb89a5e, log_side: 0x6b5334, planks: 0xa0824f,
    stone: 0x7d7d7d, cobblestone: 0x6f6f6f, sand: 0xdbd3a0,
    gravel: 0x837f7e, glass: 0xd8f4f4, water: 0x2f5fe8,
    lava: 0xe2580c, bedrock: 0x3a3a3a, leaves: 0x48b518,
    snow: 0xf2fbfb, ice: 0xa8c8f0, clay: 0xa0a8b8,
    furnace_side: 0x6a6a6a, chest_side: 0xa87c34,
    crafting_table_top: 0xb89a5e, bookshelf_side: 0x9a7a4f,
    tnt_side: 0xc83c1e, tnt_top: 0xd84a2a, obsidian: 0x1a1226,
    glowstone: 0xd8a84f, wool: 0xe8e8e8, pumpkin_side: 0xc87818,
    melon_side: 0x6a9a1e, cactus_side: 0x2e7a2e,
    farmland_top: 0x5a3d24, redstone_wire: 0xa81e1e,
    redstone_lamp: 0xb87a3a, redstone_lamp_lit: 0xffc86a,
    torch: 0xffc84f, redstone_torch: 0xe83a2e, lantern: 0xf8c84f,
    netherrack: 0x6e2a22, soul_sand: 0x5a4636, quartz_side: 0xe8e0d4,
    iron_block: 0xd8d8d8, gold_block: 0xf8d84f,
    diamond_block: 0x6fe8dc, emerald_block: 0x3ad86a,
    lapis_block: 0x2e4aa8, coal_block: 0x1e1e1e,
    podzol_top: 0x6a4a2a, mycelium_top: 0x7a6a7a,
    sea_lantern: 0xb8e0dc, magma: 0xb84a1e, hay_side: 0xc8a83a,
    cherry_leaves: 0xf8b8d0, azalea_leaves: 0x4a8a3a,
    sculk: 0x0e2a2e, deepslate_side: 0x4a4a52,
    copper_block: 0xc87a52, amethyst_block: 0x9a6ac8,
    crying_obsidian: 0x2a1a4a, shroomlight: 0xf8a84f,
    honey_side: 0xf8b83a, slime_block: 0x6ad86a,
    warped_planks: 0x2a7a7a, crimson_planks: 0x7a2a3a,
    bamboo_planks: 0xc8b84f, mud: 0x4a3a3a, moss_block: 0x5a8a3a
  };

  function texturePattern(name) {
    if (/_ore$/.test(name) || name === 'ancient_debris_side') return 'ore';
    if (/planks$/.test(name) || name === 'planks') return 'planks';
    if (/_log_side$/.test(name) || name === 'log_side') return 'bark';
    if (/_log_top$/.test(name) || name === 'log_top') return 'rings';
    if (/leaves$/.test(name)) return 'leaves';
    if (name === 'glass' || name === 'ice' || name === 'packed_ice' ||
        name === 'blue_ice') return 'glass';
    if (name === 'water' || name === 'lava') return 'liquid';
    if (name === 'grass_top' || name === 'podzol_top' ||
        name === 'mycelium_top' || name === 'moss_block') return 'grass';
    if (name === 'grass_side' || name === 'podzol_side' ||
        name === 'mycelium_side') return 'grass_side';
    if (/brick/.test(name)) return 'brick';
    if (name === 'sand' || name === 'sandstone_side' ||
        name === 'soul_sand' || name === 'gravel_path_top') return 'sand';
    if (name === 'gravel' || name === 'cobblestone' ||
        name === 'mossy_cobble') return 'cobble';
    if (name === 'wool' || name === 'snow' || name === 'concrete' ||
        name === 'terracotta' || name === 'clay') return 'smooth';
    if (/^wheat_stage/.test(name) || name === 'tall_grass' ||
        name === 'sapling' || name === 'sugar_cane' ||
        name === 'kelp' || name === 'bamboo' || name === 'coral' ||
        /^flower_/.test(name) || name === 'mushroom') return 'plant';
    if (name === 'torch' || name === 'redstone_torch' ||
        name === 'lantern') return 'torch';
    if (name === 'redstone_wire' || /^redstone_wire_/.test(name)) return 'wire';
    if (name === 'rail' || /_rail$/.test(name)) return 'rail';
    if (name === 'bookshelf_side') return 'books';
    if (name === 'crafting_table_top' || name === 'crafting_table_side') return 'crafting';
    if (name === 'furnace_side' || name === 'furnace_side_lit') return 'furnace';
    if (name === 'tnt_side') return 'tnt';
    if (name === 'glowstone' || name === 'sea_lantern' ||
        name === 'shroomlight' || name === 'magma' ||
        name === 'redstone_lamp' || name === 'redstone_lamp_lit') return 'glowing';
    if (name === 'bedrock' || name === 'obsidian' ||
        name === 'crying_obsidian' || name === 'netherrack') return 'rough';
    if (/_block$/.test(name) && /iron|gold|diamond|emerald|lapis|coal|copper|netherite/.test(name)) return 'metal_block';
    if (name === 'farmland_top' || name === 'farmland_wet') return 'furrows';
    if (name === 'ladder' || name === 'sign' || name === 'door') return 'wood_detail';
    if (name === 'cobweb') return 'web';
    if (name === 'sponge') return 'sponge';
    if (name === 'cactus_side' || name === 'melon_side' ||
        name === 'pumpkin_side' || name === 'hay_side' ||
        name === 'basalt_side' || name === 'deepslate_side') return 'stripes';
    return 'stone';
  }

  function texturePalette(name, base) {
    var pattern = texturePattern(name);
    var palette = [
      V.shadeColor(base, 0.72),
      V.shadeColor(base, 0.88),
      base,
      V.shadeColor(base, 1.1),
      V.shadeColor(base, 1.24)
    ];
    if (pattern === 'ore') {
      var accent = ORE_ACCENTS[name] || 0xffffff;
      palette.push(accent);
      palette.push(V.shadeColor(accent, 0.75));
      palette.push(V.shadeColor(accent, 1.2));
    }
    if (pattern === 'grass_side') {
      palette.push(0x7cbd4f);
      palette.push(0x5a9a3a);
    }
    if (pattern === 'books') {
      palette.push(0xb83a3a);
      palette.push(0x3a6ab8);
      palette.push(0x3ab86a);
      palette.push(0xe8d84f);
    }
    if (pattern === 'liquid' && name === 'lava') {
      palette.push(0xffc82e);
      palette.push(0x8a2a08);
    }
    if (pattern === 'liquid' && name === 'water') {
      palette.push(0x6a9af8);
      palette.push(0x1e3a9a);
    }
    if (pattern === 'glowing') {
      palette.push(0xfff2c8);
      palette.push(V.shadeColor(base, 0.55));
    }
    if (pattern === 'tnt') {
      palette.push(0xf2e8d8);
      palette.push(0x2a2a2a);
    }
    return palette;
  }

  function makeTextureDescriptor(name, baseColor) {
    var base = TEXTURE_BASE_OVERRIDES[name] !== undefined ?
      TEXTURE_BASE_OVERRIDES[name] : (baseColor || 0x808080);
    var pattern = texturePattern(name);
    var seed = hashString('tex:' + name);
    var contrastByPattern = {
      smooth: 0.06, glass: 0.1, liquid: 0.22, grass: 0.28,
      stone: 0.18, cobble: 0.34, rough: 0.42, ore: 0.2,
      planks: 0.16, bark: 0.3, leaves: 0.38, brick: 0.14,
      sand: 0.12, plant: 0.3, glowing: 0.36, metal_block: 0.12
    };
    return {
      name: name,
      base: base,
      baseCss: V.hexToCss(base),
      palette: texturePalette(name, base),
      pattern: pattern,
      seed: seed,
      noiseScale: pattern === 'cobble' || pattern === 'rough' ? 4 :
        pattern === 'smooth' ? 1 : 2,
      contrast: contrastByPattern[pattern] || 0.2,
      alpha: name === 'glass' ? 0.25 :
        name === 'water' ? 0.75 :
        name === 'ice' ? 0.85 :
        pattern === 'plant' || pattern === 'web' ? 0 : 1,
      cutout: pattern === 'plant' || pattern === 'web' ||
        pattern === 'torch' || pattern === 'wire' || pattern === 'rail',
      animated: name === 'water' || name === 'lava' ||
        name === 'campfire_top' || name === 'magma',
      frames: name === 'water' || name === 'lava' ? 16 : 1,
      emissive: pattern === 'glowing' || name === 'lava' ||
        name === 'torch' || name === 'redstone_torch' ||
        name === 'lantern' || name === 'redstone_lamp_lit'
    };
  }

  V.TEXTURES = {};
  function ensureTexture(name, baseColor) {
    if (!V.TEXTURES[name]) {
      V.TEXTURES[name] = makeTextureDescriptor(name, baseColor);
    }
    return V.TEXTURES[name];
  }
  V.ensureTexture = ensureTexture;

  for (var txi = 0; txi < V.BLOCKS.length; txi++) {
    var txb = V.BLOCKS[txi];
    ensureTexture(txb.textures.top, txb.color);
    ensureTexture(txb.textures.side, txb.color);
    ensureTexture(txb.textures.bottom, txb.color);
  }
  /* State variants the renderer may ask for. */
  var EXTRA_TEXTURES = [
    'redstone_lamp_lit', 'furnace_side_lit', 'farmland_wet',
    'piston_head', 'piston_head_sticky', 'door_top', 'door_bottom',
    'bed_head_top', 'bed_foot_top', 'sign_post', 'lever_handle',
    'button_pressed', 'pressure_plate_pressed', 'repeater_on',
    'redstone_wire_dot', 'redstone_wire_line', 'redstone_wire_cross',
    'grass_snow_side', 'fire', 'soul_fire', 'portal', 'end_portal',
    'item_frame', 'painting', 'water_flow', 'lava_flow',
    'destroy_stage_0', 'destroy_stage_5', 'destroy_stage_9'
  ];
  for (var exi = 0; exi < EXTRA_TEXTURES.length; exi++) {
    ensureTexture(EXTRA_TEXTURES[exi], 0x808080);
  }
  for (var stage = 0; stage <= 7; stage++) {
    ensureTexture('wheat_stage' + stage,
      V.tintColor(0x5a9a3a, 0xc8b84f, stage / 7));
  }
  V.TEXTURE_COUNT = Object.keys(V.TEXTURES).length;
  V.textureNames = function () {
    return Object.keys(V.TEXTURES).sort();
  };
  V.getTexture = function (name) {
    return V.TEXTURES[name] || ensureTexture(name, 0x808080);
  };

  /* Texture for one face of a block, honouring meta state.
   * face: 'top'|'bottom'|'north'|'south'|'east'|'west' or 0..5
   * (0 bottom, 1 top, 2 north, 3 south, 4 west, 5 east). */
  var FACE_NAMES = ['bottom', 'top', 'north', 'south', 'west', 'east'];
  V.FACE_NAMES = FACE_NAMES;
  V.faceName = function (face) {
    if (typeof face === 'number') return FACE_NAMES[clampInt(face, 0, 5)];
    return FACE_NAMES.indexOf(face) !== -1 ? face : 'side';
  };
  V.faceTexture = function (id, face, meta) {
    var b = resolveBlock(id);
    if (!b) return 'air';
    meta = meta || 0;
    var f = V.faceName(face);
    if (b.name === 'wheat_crop') {
      return 'wheat_stage' + clampInt(meta & 0x07, 0, 7);
    }
    if (b.name === 'redstone_lamp' && (meta & 0x08)) {
      return 'redstone_lamp_lit';
    }
    if (b.name === 'furnace' && (meta & 0x08) &&
        f !== 'top' && f !== 'bottom') {
      return 'furnace_side_lit';
    }
    if (b.name === 'farmland' && f === 'top' && (meta & 0x07) >= 4) {
      return 'farmland_wet';
    }
    if (b.name === 'grass' && f !== 'top' && f !== 'bottom' &&
        (meta & 0x08)) {
      return 'grass_snow_side';
    }
    if (LOG_NAMES[b.name]) {
      /* meta bits 0..1: axis 0=y, 1=x, 2=z */
      var axis = meta & 0x03;
      if (axis === 1 && (f === 'east' || f === 'west')) return b.textures.top;
      if (axis === 2 && (f === 'north' || f === 'south')) return b.textures.top;
      if (axis === 0 && (f === 'top' || f === 'bottom')) return b.textures.top;
      return b.textures.side;
    }
    if (f === 'top') return b.textures.top;
    if (f === 'bottom') return b.textures.bottom;
    return b.textures.side;
  };

  /* Deterministic atlas layout: sorted names on a square-ish
   * grid.  Returns {cols, rows, tile, uv:{name:{u0,v0,u1,v1,col,row}}} */
  V.buildAtlasLayout = function (names, tileSize) {
    var list = (names || V.textureNames()).slice().sort();
    var tile = tileSize || 16;
    var cols = Math.ceil(Math.sqrt(list.length));
    var rows = Math.ceil(list.length / cols);
    var uv = {};
    for (var i = 0; i < list.length; i++) {
      var col = i % cols;
      var row = Math.floor(i / cols);
      uv[list[i]] = {
        col: col,
        row: row,
        u0: col / cols,
        v0: row / rows,
        u1: (col + 1) / cols,
        v1: (row + 1) / rows,
        px: col * tile,
        py: row * tile
      };
    }
    return {
      cols: cols, rows: rows, tile: tile,
      width: cols * tile, height: rows * tile,
      count: list.length, uv: uv
    };
  };
  V.ATLAS = V.buildAtlasLayout();
  V.textureUV = function (name) {
    return V.ATLAS.uv[name] || null;
  };

  /* One texel of a procedural texture, for renderers that paint
   * pixels directly and for tests.  Pure and deterministic. */
  V.texturePixel = function (name, x, y, size, frame) {
    var tex = V.getTexture(name);
    size = size || 16;
    x = ((x % size) + size) % size;
    y = ((y % size) + size) % size;
    frame = frame || 0;
    var rng = seededRandom(tex.seed ^ (x * 374761393) ^
      (y * 668265263) ^ (frame * 2246822519));
    var n = rng();
    var palette = tex.palette;
    var idx;
    switch (tex.pattern) {
      case 'planks':
        idx = (y % 4 === 3) ? 0 : 1 + Math.floor(n * 3);
        if ((x + Math.floor(y / 4) * 5) % 16 === 0) idx = 0;
        break;
      case 'brick':
        idx = (y % 4 === 3 || (x + (Math.floor(y / 4) % 2) * 4) % 8 === 7) ?
          4 : 1 + Math.floor(n * 3);
        break;
      case 'bark':
        idx = (x % 4 === 0) ? 0 : 1 + Math.floor(n * 3);
        break;
      case 'rings': {
        var dx = Math.abs(x - size / 2 + 0.5);
        var dy = Math.abs(y - size / 2 + 0.5);
        var ring = Math.floor(Math.max(dx, dy)) % 2;
        idx = ring ? 1 : 3;
        if (n < 0.08) idx = 2;
        break;
      }
      case 'ore':
        idx = 1 + Math.floor(n * 3);
        if (palette.length > 5) {
          var blob = seededRandom(tex.seed ^
            (Math.floor(x / 3) * 73856093) ^
            (Math.floor(y / 3) * 19349663))();
          if (blob < 0.16) idx = 5 + Math.floor(n * 3);
        }
        break;
      case 'leaves':
        idx = n < 0.12 ? 0 : 1 + Math.floor(n * 4);
        break;
      case 'grass_side':
        idx = y < 3 + Math.floor(seededRandom(tex.seed ^ x * 97)() * 3) ?
          5 + Math.floor(n * 2) : 1 + Math.floor(n * 3);
        break;
      case 'glass':
        idx = (x === 0 || y === 0 || x === size - 1 || y === size - 1) ? 4 : 2;
        if (x - y === 4 || x - y === 5) idx = 4;
        break;
      case 'liquid': {
        var wave = Math.sin((x + frame * 2) * 0.6) +
          Math.cos((y - frame) * 0.5);
        idx = wave > 1.1 ? 4 : wave < -1.1 ? 0 : 1 + Math.floor(n * 3);
        break;
      }
      case 'plant':
        if (x < 2 || x > size - 3) return null;
        idx = 1 + Math.floor(n * 4);
        break;
      case 'smooth':
        idx = n < 0.04 ? 1 : n > 0.96 ? 3 : 2;
        break;
      case 'cobble': {
        var cell = seededRandom(tex.seed ^
          (Math.floor(x / 4) * 31) ^ (Math.floor(y / 4) * 57))();
        idx = (x % 4 === 0 || y % 4 === 0) ? 0 :
          1 + Math.floor(cell * 4);
        break;
      }
      case 'stripes':
        idx = (x % 4 === 0) ? 0 : 1 + Math.floor(n * 3);
        break;
      case 'furrows':
        idx = (x % 4 < 2) ? 0 : 2 + Math.floor(n * 2);
        break;
      case 'glowing':
        idx = n < 0.18 ? 5 : n < 0.3 ? 6 : 1 + Math.floor(n * 4);
        break;
      case 'web':
        if (!(x === y || x + y === size - 1 || x === size / 2 ||
            y === size / 2 || Math.abs(x - size / 2) === Math.abs(y - size / 2))) {
          return null;
        }
        idx = 4;
        break;
      default:
        idx = Math.floor(clamp(2 + (n - 0.5) * 2 *
          (tex.contrast / 0.2), 0, 4.999));
        break;
    }
    idx = clampInt(idx, 0, palette.length - 1);
    return palette[idx];
  };

  /* ============================================================
   * Block meta / state
   * ------------------------------------------------------------
   * Meta is one byte per block.  Bit layout is per block type:
   *   bits 0..2  facing (0..5), crop stage, moisture, axis,
   *              repeater delay-1, liquid level, rotation
   *   bit  3     open / powered / lit / extended / top-half /
   *              snowy / pressed
   *   bits 4..5  secondary value (door hinge half, bed part,
   *              stair shape, sign rotation high bits)
   *   bit  6     waterlogged
   *   bit  7     persistent (leaves) / inverted (daylight)
   * Helpers below are the only sanctioned way to pack these.
   * ============================================================ */

  V.FACING = { down: 0, up: 1, north: 2, south: 3, west: 4, east: 5 };
  V.FACING_NAMES = ['down', 'up', 'north', 'south', 'west', 'east'];
  V.FACING_VECTOR = [
    { x: 0, y: -1, z: 0 }, { x: 0, y: 1, z: 0 },
    { x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: 1 },
    { x: -1, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }
  ];
  V.OPPOSITE_FACE = [1, 0, 3, 2, 5, 4];
  V.HORIZONTAL_FACINGS = [2, 3, 4, 5];

  V.oppositeFace = function (face) {
    return V.OPPOSITE_FACE[clampInt(face, 0, 5)];
  };
  V.faceVector = function (face) {
    var v = V.FACING_VECTOR[clampInt(face, 0, 5)];
    return { x: v.x, y: v.y, z: v.z };
  };
  V.facingFromYaw = function (yawDegrees) {
    var yaw = ((yawDegrees % 360) + 360) % 360;
    if (yaw >= 315 || yaw < 45) return V.FACING.south;
    if (yaw < 135) return V.FACING.west;
    if (yaw < 225) return V.FACING.north;
    return V.FACING.east;
  };
  V.yawFromFacing = function (face) {
    var table = { 2: 180, 3: 0, 4: 90, 5: 270 };
    return table[face] !== undefined ? table[face] : 0;
  };
  V.rotateFacing = function (face, quarterTurns) {
    var order = [2, 5, 3, 4]; /* north -> east -> south -> west */
    var idx = order.indexOf(face);
    if (idx === -1) return face;
    var turns = ((quarterTurns % 4) + 4) % 4;
    return order[(idx + turns) % 4];
  };

  function metaBits(meta, shift, mask) {
    return ((meta || 0) >> shift) & mask;
  }
  function withMetaBits(meta, shift, mask, value) {
    meta = (meta || 0) & 0xff;
    meta &= ~(mask << shift);
    meta |= (value & mask) << shift;
    return meta & 0xff;
  }
  V.metaFacing = function (meta) { return metaBits(meta, 0, 0x07); };
  V.withMetaFacing = function (meta, face) {
    return withMetaBits(meta, 0, 0x07, clampInt(face, 0, 5));
  };
  V.metaFlag = function (meta) { return !!(meta & 0x08); };
  V.withMetaFlag = function (meta, on) {
    return withMetaBits(meta, 3, 0x01, on ? 1 : 0);
  };
  V.metaSecondary = function (meta) { return metaBits(meta, 4, 0x03); };
  V.withMetaSecondary = function (meta, value) {
    return withMetaBits(meta, 4, 0x03, clampInt(value, 0, 3));
  };
  V.isWaterlogged = function (meta) { return !!(meta & 0x40); };
  V.withWaterlogged = function (meta, on) {
    return withMetaBits(meta, 6, 0x01, on ? 1 : 0);
  };
  V.cropStage = function (meta) { return clampInt(metaBits(meta, 0, 0x07), 0, 7); };
  V.withCropStage = function (meta, stage) {
    return withMetaBits(meta, 0, 0x07, clampInt(stage, 0, 7));
  };
  V.farmlandMoisture = function (meta) {
    return clampInt(metaBits(meta, 0, 0x07), 0, 7);
  };
  V.withFarmlandMoisture = function (meta, moisture) {
    return withMetaBits(meta, 0, 0x07, clampInt(moisture, 0, 7));
  };
  V.repeaterDelay = function (meta) {
    return clampInt(metaBits(meta, 0, 0x03), 0, 3) + 1;
  };
  V.withRepeaterDelay = function (meta, delay) {
    return withMetaBits(meta, 0, 0x03, clampInt(delay, 1, 4) - 1);
  };
  V.liquidLevel = function (meta) {
    return clampInt(metaBits(meta, 0, 0x07), 0, 7);
  };
  V.withLiquidLevel = function (meta, level, falling) {
    var m = withMetaBits(meta, 0, 0x07, clampInt(level, 0, 7));
    return V.withMetaFlag(m, !!falling);
  };
  V.isFallingLiquid = function (meta) { return V.metaFlag(meta); };
  V.logAxis = function (meta) {
    var axis = metaBits(meta, 0, 0x03);
    return axis === 1 ? 'x' : axis === 2 ? 'z' : 'y';
  };
  V.withLogAxis = function (meta, axis) {
    var v = axis === 'x' ? 1 : axis === 'z' ? 2 : 0;
    return withMetaBits(meta, 0, 0x03, v);
  };
  V.slabHalf = function (meta) {
    return V.metaFlag(meta) ? 'top' : 'bottom';
  };
  V.withSlabHalf = function (meta, half) {
    return V.withMetaFlag(meta, half === 'top');
  };
  V.doorOpen = function (meta) { return V.metaFlag(meta); };
  V.withDoorOpen = function (meta, open) {
    return V.withMetaFlag(meta, !!open);
  };
  V.isPoweredMeta = function (meta) { return V.metaFlag(meta); };
  V.withPoweredMeta = function (meta, on) {
    return V.withMetaFlag(meta, !!on);
  };
  V.wirePower = function (meta) {
    return clampInt(metaBits(meta, 0, 0x0f), 0, 15);
  };
  V.withWirePower = function (meta, power) {
    return withMetaBits(meta, 0, 0x0f, clampInt(power, 0, 15));
  };

  /* Human-readable blockstate string, e.g.
   * "wheat_crop[age=7]" or "log[axis=x]" or "slab[half=top]". */
  V.blockStateString = function (id, meta) {
    var b = resolveBlock(id);
    if (!b) return 'air';
    meta = meta || 0;
    var props = [];
    switch (b.name) {
      case 'wheat_crop':
        props.push('age=' + V.cropStage(meta));
        break;
      case 'farmland':
        props.push('moisture=' + V.farmlandMoisture(meta));
        break;
      case 'log': case 'mangrove_log': case 'cherry_log':
        props.push('axis=' + V.logAxis(meta));
        break;
      case 'slab': case 'gravel_path': case 'stairs':
        props.push('half=' + V.slabHalf(meta));
        if (b.name === 'stairs') {
          props.push('facing=' + V.FACING_NAMES[V.metaFacing(meta)] || 'north');
        }
        break;
      case 'door':
        props.push('facing=' + (V.FACING_NAMES[V.metaFacing(meta)] || 'north'));
        props.push('open=' + V.doorOpen(meta));
        props.push('half=' + (V.metaSecondary(meta) ? 'upper' : 'lower'));
        break;
      case 'redstone_wire':
        props.push('power=' + V.wirePower(meta));
        break;
      case 'repeater':
        props.push('delay=' + V.repeaterDelay(meta));
        props.push('powered=' + V.isPoweredMeta(meta));
        break;
      case 'lever': case 'button': case 'pressure_plate':
      case 'redstone_torch': case 'redstone_lamp': case 'piston':
        props.push('powered=' + V.isPoweredMeta(meta));
        break;
      case 'water': case 'lava':
        props.push('level=' + V.liquidLevel(meta));
        props.push('falling=' + V.isFallingLiquid(meta));
        break;
      case 'bed':
        props.push('part=' + (V.metaSecondary(meta) ? 'head' : 'foot'));
        props.push('occupied=' + V.metaFlag(meta));
        break;
      case 'furnace': case 'chest': case 'barrel': case 'ladder':
      case 'sign': case 'pumpkin':
        props.push('facing=' + (V.FACING_NAMES[V.metaFacing(meta)] || 'north'));
        break;
      default:
        break;
    }
    if (V.isWaterlogged(meta) && !b.liquid) props.push('waterlogged=true');
    return props.length ? b.name + '[' + props.join(',') + ']' : b.name;
  };

  /* Inverse of blockStateString for the properties above. */
  V.parseBlockState = function (str) {
    if (typeof str !== 'string') return null;
    var m = str.trim().match(/^([a-z0-9_]+)(?:\[([^\]]*)\])?$/i);
    if (!m) return null;
    var id = V.blockId(m[1].toLowerCase());
    if (id < 0) return null;
    var meta = 0;
    if (m[2]) {
      var pairs = m[2].split(',');
      for (var i = 0; i < pairs.length; i++) {
        var kv = pairs[i].split('=');
        if (kv.length !== 2) continue;
        var key = kv[0].trim();
        var val = kv[1].trim();
        if (key === 'age') meta = V.withCropStage(meta, parseInt(val, 10) || 0);
        else if (key === 'moisture') meta = V.withFarmlandMoisture(meta, parseInt(val, 10) || 0);
        else if (key === 'axis') meta = V.withLogAxis(meta, val);
        else if (key === 'half' && (val === 'top' || val === 'bottom')) meta = V.withSlabHalf(meta, val);
        else if (key === 'half') meta = V.withMetaSecondary(meta, val === 'upper' ? 1 : 0);
        else if (key === 'open') meta = V.withDoorOpen(meta, val === 'true');
        else if (key === 'powered') meta = V.withPoweredMeta(meta, val === 'true');
        else if (key === 'power') meta = V.withWirePower(meta, parseInt(val, 10) || 0);
        else if (key === 'delay') meta = V.withRepeaterDelay(meta, parseInt(val, 10) || 1);
        else if (key === 'level') meta = V.withLiquidLevel(meta, parseInt(val, 10) || 0, V.isFallingLiquid(meta));
        else if (key === 'falling') meta = V.withMetaFlag(meta, val === 'true');
        else if (key === 'facing' && V.FACING[val] !== undefined) meta = V.withMetaFacing(meta, V.FACING[val]);
        else if (key === 'part') meta = V.withMetaSecondary(meta, val === 'head' ? 1 : 0);
        else if (key === 'occupied') meta = V.withMetaFlag(meta, val === 'true');
        else if (key === 'waterlogged') meta = V.withWaterlogged(meta, val === 'true');
      }
    }
    return { id: id, name: V.blockName(id), meta: meta };
  };

  /* Default meta when a player places this block facing `face`
   * (the face of the clicked block) with look yaw. */
  V.placementMeta = function (id, opts) {
    opts = opts || {};
    var b = resolveBlock(id);
    if (!b) return 0;
    var meta = 0;
    var yaw = opts.yaw || 0;
    var clickedFace = opts.face !== undefined ? opts.face : V.FACING.up;
    var hitY = opts.hitY !== undefined ? opts.hitY : 0;
    switch (b.renderType) {
      case 'slab':
        meta = V.withSlabHalf(meta,
          clickedFace === V.FACING.down || hitY > 0.5 ? 'top' : 'bottom');
        break;
      case 'stairs':
        meta = V.withMetaFacing(meta, V.facingFromYaw(yaw));
        meta = V.withSlabHalf(meta, hitY > 0.5 ? 'top' : 'bottom');
        break;
      case 'door': case 'bed': case 'fence': case 'sign':
        meta = V.withMetaFacing(meta, V.facingFromYaw(yaw));
        break;
      case 'ladder': case 'button': case 'lever': case 'torch':
        meta = V.withMetaFacing(meta, clickedFace);
        break;
      case 'repeater':
        meta = V.withMetaFacing(meta,
          V.oppositeFace(V.facingFromYaw(yaw)));
        meta = V.withRepeaterDelay(meta, 1);
        break;
      case 'crop':
        meta = V.withCropStage(meta, 0);
        break;
      default:
        if (LOG_NAMES[b.name]) {
          var axis = clickedFace <= 1 ? 'y' :
            clickedFace <= 3 ? 'z' : 'x';
          meta = V.withLogAxis(meta, axis);
        } else if (b.name === 'furnace' || b.name === 'chest' ||
            b.name === 'barrel' || b.name === 'pumpkin' ||
            b.name === 'piston' || b.name === 'composter') {
          meta = V.withMetaFacing(meta,
            V.oppositeFace(V.facingFromYaw(yaw)));
        }
        break;
    }
    if (opts.waterlogged) meta = V.withWaterlogged(meta, true);
    return meta & 0xff;
  };

  /* ============================================================
   * Support & placement rules
   * ============================================================ */

  V.needsSupport = function (id) {
    var b = resolveBlock(id);
    return !!(b && b.supportRequired);
  };
  /* Blocks that can hold up plants / torches / wire from below. */
  V.isSturdyTop = function (id, meta) {
    var b = resolveBlock(id);
    if (!b || b.id === 0) return false;
    if (b.name === 'farmland' || b.name === 'gravel_path') return true;
    if (b.renderType === 'slab') return V.slabHalf(meta || 0) === 'top';
    if (b.renderType === 'stairs') return V.slabHalf(meta || 0) === 'bottom';
    return b.solid && b.renderType === 'cube';
  };
  V.isSturdySide = function (id) {
    var b = resolveBlock(id);
    return !!(b && b.solid && b.renderType === 'cube');
  };
  var PLANT_SOILS = {
    wheat_crop: { farmland: 1 },
    sapling: { dirt: 1, grass: 1, podzol: 1, coarse_dirt: 1, rooted_dirt: 1, mud: 1, moss_block: 1, mycelium: 1 },
    tall_grass: { dirt: 1, grass: 1, podzol: 1, coarse_dirt: 1, rooted_dirt: 1, mud: 1, moss_block: 1, mycelium: 1 },
    flower_red: { dirt: 1, grass: 1, podzol: 1, coarse_dirt: 1, rooted_dirt: 1, mud: 1, moss_block: 1, mycelium: 1 },
    flower_yellow: { dirt: 1, grass: 1, podzol: 1, coarse_dirt: 1, rooted_dirt: 1, mud: 1, moss_block: 1, mycelium: 1 },
    mushroom: { dirt: 1, grass: 1, podzol: 1, mycelium: 1, stone: 1, moss_block: 1 },
    cactus: { sand: 1, cactus: 1 },
    sugar_cane: { dirt: 1, grass: 1, sand: 1, mud: 1, sugar_cane: 1, coarse_dirt: 1, podzol: 1, rooted_dirt: 1 },
    bamboo: { dirt: 1, grass: 1, sand: 1, gravel: 1, mud: 1, bamboo: 1, coarse_dirt: 1, podzol: 1, rooted_dirt: 1, moss_block: 1 },
    kelp: { dirt: 1, gravel: 1, sand: 1, kelp: 1, stone: 1, clay: 1 },
    coral: { dirt: 1, gravel: 1, sand: 1, stone: 1, prismarine: 1 }
  };
  V.plantSoils = function (id) {
    var b = resolveBlock(id);
    if (!b || !PLANT_SOILS[b.name]) return null;
    return Object.keys(PLANT_SOILS[b.name]);
  };
  /* Can `blockId` sit on top of `belowId`?  Side-attached blocks
   * (ladder, wall torch, button) are checked by canAttachToSide. */
  V.canPlaceOn = function (blockId, belowId, belowMeta) {
    var b = resolveBlock(blockId);
    var below = resolveBlock(belowId);
    if (!b || b.id === 0) return false;
    if (!below) return false;
    if (PLANT_SOILS[b.name]) {
      return !!PLANT_SOILS[b.name][below.name];
    }
    if (b.name === 'door' || b.name === 'bed') {
      return V.isSturdyTop(belowId, belowMeta);
    }
    if (b.supportRequired) {
      if (b.name === 'redstone_wire' || b.name === 'rail' ||
          b.name === 'pressure_plate' || b.name === 'repeater') {
        return V.isSturdyTop(belowId, belowMeta) ||
          below.name === 'glowstone' || below.name === 'slab';
      }
      return V.isSturdyTop(belowId, belowMeta);
    }
    return true;
  };
  V.canAttachToSide = function (blockId, sideId) {
    var b = resolveBlock(blockId);
    if (!b) return false;
    if (b.name === 'ladder' || b.name === 'button' ||
        b.name === 'lever' || b.name === 'torch' ||
        b.name === 'redstone_torch' || b.name === 'sign' ||
        b.name === 'lantern') {
      return V.isSturdySide(sideId);
    }
    return V.canPlaceOn(blockId, sideId);
  };
  V.canPlaceIn = function (blockId, existingId) {
    var existing = resolveBlock(existingId);
    if (!existing) return true;
    if (existing.id === 0) return true;
    if (existing.replaceable) {
      var b = resolveBlock(blockId);
      if (b && b.liquid && existing.liquid === b.liquid) return false;
      return true;
    }
    return false;
  };
  /* Whether losing the block below should pop this block off. */
  V.breaksWithoutSupport = function (id) {
    var b = resolveBlock(id);
    if (!b) return false;
    if (b.gravity) return false;
    return b.supportRequired || b.plant;
  };
  /* Falling blocks land on these instead of breaking. */
  V.fallingBlockLandsOn = function (belowId) {
    var below = resolveBlock(belowId);
    if (!below) return false;
    if (below.liquid) return false;
    if (below.name === 'torch' || below.name === 'redstone_torch' ||
        below.name === 'rail' || below.name === 'pressure_plate') {
      return false;
    }
    return below.solid;
  };

  /* ============================================================
   * Collision / selection shapes
   * Boxes are [minX,minY,minZ,maxX,maxY,maxZ] in block units.
   * ============================================================ */

  function box(x0, y0, z0, x1, y1, z1) {
    return [x0, y0, z0, x1, y1, z1];
  }
  V.blockShapes = function (id, meta, opts) {
    opts = opts || {};
    var b = resolveBlock(id);
    if (!b || b.id === 0) return [];
    meta = meta || 0;
    switch (b.renderType) {
      case 'cross':
        if (b.name === 'cactus') return [box(0.0625, 0, 0.0625, 0.9375, 1, 0.9375)];
        return [box(0.1, 0, 0.1, 0.9, 0.8, 0.9)];
      case 'crop': {
        var h = 0.2 + V.cropStage(meta) * 0.1;
        return [box(0.05, 0, 0.05, 0.95, Math.min(h, 0.9), 0.95)];
      }
      case 'torch': {
        var face = V.metaFacing(meta);
        if (face === 1 || face === 0) {
          return [box(0.4, 0, 0.4, 0.6, 0.65, 0.6)];
        }
        var v = V.faceVector(face);
        var cx = 0.5 + v.x * 0.35;
        var cz = 0.5 + v.z * 0.35;
        return [box(cx - 0.1, 0.2, cz - 0.1, cx + 0.1, 0.85, cz + 0.1)];
      }
      case 'wire':
        return [box(0, 0, 0, 1, 0.0625, 1)];
      case 'rail':
        return [box(0, 0, 0, 1, 0.125, 1)];
      case 'plate':
        return [box(0.0625, 0, 0.0625, 0.9375,
          V.isPoweredMeta(meta) ? 0.03125 : 0.0625, 0.9375)];
      case 'button': {
        var bf = V.metaFacing(meta);
        var bv = V.faceVector(bf);
        var depth = V.isPoweredMeta(meta) ? 0.03125 : 0.0625;
        if (bf <= 1) return [box(0.3125, bf === 1 ? 0 : 1 - depth, 0.375, 0.6875, bf === 1 ? depth : 1, 0.625)];
        return [box(
          bv.x > 0 ? 1 - depth : 0, 0.375,
          bv.z > 0 ? 1 - depth : 0,
          bv.x < 0 ? depth : 1, 0.625,
          bv.z < 0 ? depth : 1)];
      }
      case 'lever':
        return [box(0.25, 0, 0.25, 0.75, 0.6, 0.75)];
      case 'repeater':
        return [box(0, 0, 0, 1, 0.125, 1)];
      case 'slab':
        return V.slabHalf(meta) === 'top' ?
          [box(0, 0.5, 0, 1, 1, 1)] : [box(0, 0, 0, 1, 0.5, 1)];
      case 'stairs': {
        var top = V.slabHalf(meta) === 'top';
        var facing = V.metaFacing(meta);
        var base = top ? box(0, 0.5, 0, 1, 1, 1) : box(0, 0, 0, 1, 0.5, 1);
        var stepY0 = top ? 0 : 0.5;
        var stepY1 = top ? 0.5 : 1;
        var step;
        if (facing === V.FACING.north) step = box(0, stepY0, 0, 1, stepY1, 0.5);
        else if (facing === V.FACING.south) step = box(0, stepY0, 0.5, 1, stepY1, 1);
        else if (facing === V.FACING.west) step = box(0, stepY0, 0, 0.5, stepY1, 1);
        else step = box(0.5, stepY0, 0, 1, stepY1, 1);
        return [base, step];
      }
      case 'fence': {
        var boxes = [box(0.375, 0, 0.375, 0.625, 1, 0.625)];
        var conn = opts.connections || {};
        if (conn.north) boxes.push(box(0.4375, 0.375, 0, 0.5625, 0.9375, 0.5));
        if (conn.south) boxes.push(box(0.4375, 0.375, 0.5, 0.5625, 0.9375, 1));
        if (conn.west) boxes.push(box(0, 0.375, 0.4375, 0.5, 0.9375, 0.5625));
        if (conn.east) boxes.push(box(0.5, 0.375, 0.4375, 1, 0.9375, 0.5625));
        return boxes;
      }
      case 'door': {
        if (V.doorOpen(meta)) {
          var df = V.rotateFacing(V.metaFacing(meta), 1);
          if (df === V.FACING.north) return [box(0, 0, 0, 0.1875, 1, 1)];
          if (df === V.FACING.south) return [box(0.8125, 0, 0, 1, 1, 1)];
          if (df === V.FACING.west) return [box(0, 0, 0, 1, 1, 0.1875)];
          return [box(0, 0, 0.8125, 1, 1, 1)];
        }
        var cf = V.metaFacing(meta);
        if (cf === V.FACING.north) return [box(0, 0, 0, 1, 1, 0.1875)];
        if (cf === V.FACING.south) return [box(0, 0, 0.8125, 1, 1, 1)];
        if (cf === V.FACING.west) return [box(0, 0, 0, 0.1875, 1, 1)];
        return [box(0.8125, 0, 0, 1, 1, 1)];
      }
      case 'bed':
        return [box(0, 0, 0, 1, 0.5625, 1)];
      case 'sign':
        return [box(0.05, 0.25, 0.4375, 0.95, 0.85, 0.5625)];
      case 'ladder': {
        var lf = V.metaFacing(meta);
        if (lf === V.FACING.north) return [box(0, 0, 0, 1, 1, 0.1875)];
        if (lf === V.FACING.south) return [box(0, 0, 0.8125, 1, 1, 1)];
        if (lf === V.FACING.west) return [box(0, 0, 0, 0.1875, 1, 1)];
        return [box(0.8125, 0, 0, 1, 1, 1)];
      }
      case 'liquid': {
        var level = V.liquidLevel(meta);
        var height = V.isFallingLiquid(meta) ? 1 :
          level === 0 ? 0.875 : 0.875 - level * 0.109375;
        return [box(0, 0, 0, 1, clamp(height, 0.05, 1), 1)];
      }
      default:
        if (b.name === 'composter') {
          return [box(0, 0, 0, 1, 1, 1)];
        }
        if (b.name === 'honey_block' || b.name === 'slime_block') {
          return [box(0, 0, 0, 1, 0.9375, 1)];
        }
        if (b.name === 'soul_sand' || b.name === 'mud') {
          return [box(0, 0, 0, 1, 0.875, 1)];
        }
        if (b.name === 'farmland' || b.name === 'gravel_path') {
          return [box(0, 0, 0, 1, 0.9375, 1)];
        }
        if (b.name === 'chest' || b.name === 'barrel') {
          return [box(0.0625, 0, 0.0625, 0.9375, 0.875, 0.9375)];
        }
        if (b.name === 'campfire') {
          return [box(0, 0, 0, 1, 0.4375, 1)];
        }
        if (b.name === 'lantern') {
          return [box(0.3125, 0, 0.3125, 0.6875, 0.625, 0.6875)];
        }
        return [box(0, 0, 0, 1, 1, 1)];
    }
  };
  /* Collision boxes: plants, wire, rails etc. do not collide;
   * fences collide taller than they look (1.5) so mobs cannot
   * hop them. */
  V.collisionShapes = function (id, meta, opts) {
    var b = resolveBlock(id);
    if (!b || !b.solid) return [];
    var shapes = V.blockShapes(id, meta, opts);
    if (b.renderType === 'fence') {
      return shapes.map(function (s) {
        return [s[0], s[1], s[2], s[3], 1.5, s[5]];
      });
    }
    return shapes;
  };
  V.selectionShape = function (id, meta, opts) {
    var shapes = V.blockShapes(id, meta, opts);
    if (!shapes.length) return null;
    var out = shapes[0].slice();
    for (var i = 1; i < shapes.length; i++) {
      for (var j = 0; j < 3; j++) {
        out[j] = Math.min(out[j], shapes[i][j]);
        out[j + 3] = Math.max(out[j + 3], shapes[i][j + 3]);
      }
    }
    return out;
  };
  V.pointInBlockShape = function (id, meta, x, y, z) {
    var shapes = V.blockShapes(id, meta);
    for (var i = 0; i < shapes.length; i++) {
      var s = shapes[i];
      if (x >= s[0] && x <= s[3] && y >= s[1] && y <= s[4] &&
          z >= s[2] && z <= s[5]) return true;
    }
    return false;
  };

  /* ============================================================
   * Mining & drops
   * ============================================================ */

  function toolDefOf(toolItem) {
    if (!toolItem) return null;
    var def = V.getItem(toolItem);
    return def || null;
  }
  V.toolKindOf = function (toolItem) {
    var def = toolDefOf(toolItem);
    if (!def) return null;
    if (def.toolKind) return def.toolKind;
    if (def.id === 'shears') return 'shears';
    return null;
  };
  V.toolTierOf = function (toolItem) {
    var def = toolDefOf(toolItem);
    if (!def) return -1;
    if (def.tier !== undefined) return def.tier;
    if (def.id === 'shears') return 0;
    return -1;
  };
  V.isCorrectTool = function (blockId, toolItem) {
    var b = resolveBlock(blockId);
    if (!b || !b.tool) return false;
    return V.toolKindOf(toolItem) === b.tool;
  };
  /* Can this tool actually harvest drops from the block?
   * Blocks that do not require a tool drop by hand; the rest
   * need the right kind at or above the minimum tier. */
  V.canHarvest = function (blockId, toolItem) {
    var b = resolveBlock(blockId);
    if (!b || b.id === 0) return false;
    if (b.unbreakable) return false;
    if (!b.requiresTool) return true;
    if (!V.isCorrectTool(blockId, toolItem)) return false;
    return V.toolTierOf(toolItem) >= b.minToolTier;
  };
  V.requiredToolZh = function (blockId) {
    var b = resolveBlock(blockId);
    if (!b || !b.tool) return '徒手';
    var kindZh = {
      pickaxe: '鎬', axe: '斧', shovel: '鏟',
      hoe: '鋤', sword: '劍', shears: '剪刀'
    }[b.tool] || b.tool;
    var tierZh = ['木', '石', '鐵', '鑽石', '獄髓'][b.minToolTier] || '';
    return (b.requiresTool ? tierZh : '') + kindZh;
  };

  /* Digging speed multiplier for a tool on a block, before
   * enchantments / status effects. */
  V.toolSpeedOn = function (blockId, toolItem) {
    var b = resolveBlock(blockId);
    var def = toolDefOf(toolItem);
    if (!b || !def) return 1;
    var kind = V.toolKindOf(toolItem);
    if (kind === 'sword') {
      if (b.name === 'cobweb') return 15;
      if (LEAF_NAMES[b.name] || b.plant) return 1.5;
      return 1;
    }
    if (kind === 'shears') {
      if (LEAF_NAMES[b.name] || b.name === 'wool' ||
          b.name === 'cobweb') return 5;
      if (b.plant) return 2;
      return 1;
    }
    if (kind && kind === b.tool) {
      return def.speed || 1;
    }
    /* A hoe is also the fast tool for leaves / sponge-like
     * blocks even where the table says shears. */
    if (kind === 'hoe' && (LEAF_NAMES[b.name] ||
        b.name === 'sponge' || b.name === 'moss_block' ||
        b.name === 'sculk' || b.name === 'shroomlight' ||
        b.name === 'hay_bale')) {
      return def.speed || 1;
    }
    return 1;
  };

  /* Seconds to break.  opts: {underwater, onGround, efficiency,
   * haste, miningFatigue, creative}.  Infinity = unbreakable. */
  V.miningTime = function (blockId, toolItem, opts) {
    opts = opts || {};
    var b = resolveBlock(blockId);
    if (!b || b.id === 0) return 0;
    if (opts.creative) return 0;
    if (b.unbreakable) return Infinity;
    if (b.hardness <= 0) return 0;
    if (b.liquid) return Infinity;
    var speed = V.toolSpeedOn(blockId, toolItem);
    var correct = V.isCorrectTool(blockId, toolItem) ||
      speed > 1;
    if (correct && opts.efficiency) {
      var eff = clampInt(opts.efficiency, 0, 5);
      speed += eff * eff + 1;
    }
    if (opts.haste) {
      speed *= 1 + 0.2 * clampInt(opts.haste, 0, 5);
    }
    if (opts.miningFatigue) {
      speed *= Math.pow(0.3, clampInt(opts.miningFatigue, 1, 4));
    }
    if (opts.underwater && !opts.aquaAffinity) speed /= 5;
    if (opts.onGround === false) speed /= 5;
    var divisor = V.canHarvest(blockId, toolItem) ? 30 : 100;
    /* divisor 30 = hardness*1.5/speed seconds when harvestable,
     * divisor 100 = hardness*5/speed when it is not. */
    return b.hardness * divisor / speed / 20;
  };
  V.miningTicks = function (blockId, toolItem, opts) {
    var seconds = V.miningTime(blockId, toolItem, opts);
    if (!isFinite(seconds)) return Infinity;
    return Math.ceil(seconds * 20);
  };
  V.breakProgressPerTick = function (blockId, toolItem, opts) {
    var ticks = V.miningTicks(blockId, toolItem, opts);
    if (!isFinite(ticks)) return 0;
    if (ticks <= 0) return 1;
    return 1 / ticks;
  };
  V.destroyStage = function (progress) {
    if (progress <= 0) return -1;
    return clampInt(Math.floor(progress * 10), 0, 9);
  };

  /* Fortune multiplier for ore-like drops: level n gives an
   * even chance of 1x..(n+1)x, the classic table. */
  function fortuneMultiplier(rng, fortune) {
    fortune = clampInt(fortune || 0, 0, 3);
    if (!fortune) return 1;
    var rollValue = randInt(rng, 0, fortune + 1);
    return Math.max(1, rollValue);
  }
  V.fortuneMultiplier = fortuneMultiplier;
  V.fortuneExpectedMultiplier = function (fortune) {
    fortune = clampInt(fortune || 0, 0, 3);
    if (!fortune) return 1;
    /* outcomes 0..fortune+1, clamped below at 1 */
    var sum = 0;
    for (var i = 0; i <= fortune + 1; i++) sum += Math.max(1, i);
    return sum / (fortune + 2);
  };

  function pushDrop(out, id, count) {
    if (!id || count <= 0) return;
    for (var i = 0; i < out.length; i++) {
      if (out[i].id === id) {
        out[i].count += count;
        return;
      }
    }
    out.push({ id: id, count: count });
  }

  /* Blocks that only drop themselves with Silk Touch. */
  var SILK_ONLY = {
    glass: 1, ice: 1, packed_ice: 1, blue_ice: 1, grass: 1,
    podzol: 1, mycelium: 1, farmland: 1, gravel_path: 1,
    bookshelf: 1, glowstone: 1, sea_lantern: 1, stone: 1,
    coal_ore: 1, iron_ore: 1, gold_ore: 1, diamond_ore: 1,
    redstone_ore: 1, lapis_ore: 1, emerald_ore: 1, snow: 1,
    clay: 1, melon: 1, sculk: 1, campfire: 1
  };
  V.dropsSelfWithSilkTouch = function (blockId) {
    var b = resolveBlock(blockId);
    return !!(b && SILK_ONLY[b.name]);
  };

  /* computeDrops(blockId, toolItem, rng, opts)
   * opts: {fortune, silkTouch, meta, explosion, shears}
   * Returns [{id, count}] — possibly empty.  Experience is
   * reported separately by dropExperience(). */
  V.computeDrops = function (blockId, toolItem, rng, opts) {
    opts = opts || {};
    rng = typeof rng === 'function' ? rng : defaultRng;
    var b = resolveBlock(blockId);
    var out = [];
    if (!b || b.id === 0) return out;
    if (b.unbreakable || b.liquid) return out;
    if (!V.canHarvest(blockId, toolItem) && !opts.explosion) {
      return out;
    }
    var fortune = clampInt(opts.fortune || 0, 0, 3);
    var silk = !!opts.silkTouch;
    var meta = opts.meta || 0;
    var toolKind = V.toolKindOf(toolItem);
    var usingShears = toolKind === 'shears' || !!opts.shears;

    if (silk && SILK_ONLY[b.name]) {
      pushDrop(out, b.name, 1);
      return out;
    }
    if (usingShears && (LEAF_NAMES[b.name] || b.name === 'cobweb' ||
        b.name === 'tall_grass' || b.name === 'kelp' ||
        b.name === 'coral')) {
      pushDrop(out, b.name, 1);
      return out;
    }

    /* Crop: mature wheat gives wheat + seeds, immature only seeds. */
    if (b.name === 'wheat_crop') {
      var stage = V.cropStage(meta);
      if (stage >= 7) {
        pushDrop(out, 'wheat', 1);
        var seedCount = 1;
        for (var s = 0; s < 3 + fortune; s++) {
          if (roll(rng) < 0.5714286) seedCount++;
        }
        pushDrop(out, 'wheat_seeds', seedCount);
      } else {
        pushDrop(out, 'wheat_seeds', 1);
      }
      return applyExplosionLoss(out, rng, opts);
    }
    if (b.name === 'melon' && !silk) {
      var slices = randInt(rng, 3, 7);
      if (fortune) slices = Math.min(9, slices + randInt(rng, 0, fortune));
      pushDrop(out, 'melon_slice', slices);
      return applyExplosionLoss(out, rng, opts);
    }
    if (b.name === 'glowstone' || b.name === 'sea_lantern') {
      var dustItem = b.name === 'glowstone' ?
        'glowstone_dust' : 'prismarine_crystals';
      var dust = randInt(rng, 2, 4);
      if (fortune) dust = Math.min(4, dust + randInt(rng, 0, fortune));
      pushDrop(out, dustItem, dust);
      return applyExplosionLoss(out, rng, opts);
    }
    if (b.name === 'gravel' && !silk) {
      var flintChance = 0.1 + fortune * 0.1;
      if (fortune >= 3 || roll(rng) < flintChance) {
        pushDrop(out, 'flint', 1);
      } else {
        pushDrop(out, 'gravel', 1);
      }
      return applyExplosionLoss(out, rng, opts);
    }
    if (LEAF_NAMES[b.name]) {
      var saplingChance = 0.05 + fortune * 0.0125;
      if (roll(rng) < saplingChance) pushDrop(out, 'sapling', 1);
      if (b.name === 'leaves') {
        if (roll(rng) < 0.005 + fortune * 0.000625) {
          pushDrop(out, 'apple', 1);
        }
        if (roll(rng) < 0.02 + fortune * 0.005) {
          pushDrop(out, 'stick', randInt(rng, 1, 2));
        }
      }
      return applyExplosionLoss(out, rng, opts);
    }
    if (b.name === 'tall_grass') {
      if (roll(rng) < 0.125 + fortune * 0.03125) {
        pushDrop(out, 'wheat_seeds', 1);
      }
      return applyExplosionLoss(out, rng, opts);
    }
    if (b.name === 'snow' && !silk) {
      pushDrop(out, 'snowball', 4);
      return applyExplosionLoss(out, rng, opts);
    }
    if (b.name === 'clay' && !silk) {
      pushDrop(out, 'clay_ball', 4);
      return applyExplosionLoss(out, rng, opts);
    }
    if (b.name === 'bookshelf' && !silk) {
      pushDrop(out, 'book', 3);
      return applyExplosionLoss(out, rng, opts);
    }
    if (b.name === 'campfire' && !silk) {
      pushDrop(out, 'charcoal', 2);
      return applyExplosionLoss(out, rng, opts);
    }
    if (b.name === 'glass' || b.name === 'ice' ||
        b.name === 'packed_ice') {
      return out; /* nothing without silk touch */
    }
    if (b.name === 'door' || b.name === 'bed') {
      /* Two-block structures drop one item, from either half. */
      pushDrop(out, b.name, 1);
      return applyExplosionLoss(out, rng, opts);
    }
    if (b.name === 'tnt' && opts.explosion) {
      return out; /* primed by the blast instead of dropping */
    }

    var spec = b.drops;
    if (spec === null || spec === undefined) {
      return applyExplosionLoss(out, rng, opts);
    }
    if (typeof spec === 'string') {
      pushDrop(out, spec, 1);
      return applyExplosionLoss(out, rng, opts);
    }
    if (typeof spec === 'function') {
      var produced = spec(rng, opts) || [];
      for (var pi = 0; pi < produced.length; pi++) {
        pushDrop(out, produced[pi].id, produced[pi].count || 1);
      }
      return applyExplosionLoss(out, rng, opts);
    }
    /* Object spec: {item,min,max,chance,fallback,fortune,bonus} */
    if (spec.chance !== undefined && roll(rng) >= spec.chance) {
      if (spec.fallback) pushDrop(out, spec.fallback, 1);
    } else {
      var min = spec.min !== undefined ? spec.min : 1;
      var max = spec.max !== undefined ? spec.max : min;
      var count = randInt(rng, min, max);
      if (spec.fortune === 'ore' && fortune) {
        count *= fortuneMultiplier(rng, fortune);
      }
      pushDrop(out, spec.item, count);
    }
    if (spec.bonus) {
      for (var bo = 0; bo < spec.bonus.length; bo++) {
        var bonus = spec.bonus[bo];
        if (roll(rng) < (bonus.chance || 0)) {
          pushDrop(out, bonus.item,
            randInt(rng, bonus.min || 1, bonus.max || bonus.min || 1));
        }
      }
    }
    return applyExplosionLoss(out, rng, opts);
  };

  function applyExplosionLoss(drops, rng, opts) {
    if (!opts || !opts.explosion) return drops;
    var survival = opts.explosionSurvival !== undefined ?
      clamp(opts.explosionSurvival, 0, 1) : 0.3;
    var out = [];
    for (var i = 0; i < drops.length; i++) {
      var kept = 0;
      for (var c = 0; c < drops[i].count; c++) {
        if (roll(rng) < survival) kept++;
      }
      if (kept > 0) out.push({ id: drops[i].id, count: kept });
    }
    return out;
  }
  V.explosionDropSurvival = function (distance, power) {
    if (!power || power <= 0) return 1;
    return clamp(1 - distance / (power * 2), 0, 1);
  };

  /* Experience orbs from mining (not smelting). */
  V.dropExperience = function (blockId, toolItem, rng, opts) {
    opts = opts || {};
    if (opts.silkTouch) return 0;
    rng = typeof rng === 'function' ? rng : defaultRng;
    var b = resolveBlock(blockId);
    if (!b) return 0;
    if (!V.canHarvest(blockId, toolItem)) return 0;
    var spec = b.drops;
    if (spec && typeof spec === 'object' && spec.xp) {
      return randInt(rng, spec.xp[0], spec.xp[1]);
    }
    if (b.name === 'sculk') return 1;
    return 0;
  };

  /* Shearing a block / mob-side helper: wool, leaves, plants. */
  V.shearDrops = function (blockId, rng) {
    rng = typeof rng === 'function' ? rng : defaultRng;
    var b = resolveBlock(blockId);
    if (!b) return [];
    if (b.name === 'wool') return [{ id: 'wool', count: 1 }];
    if (LEAF_NAMES[b.name] || b.name === 'cobweb' ||
        b.name === 'tall_grass' || b.name === 'kelp') {
      return [{ id: b.name, count: 1 }];
    }
    if (b.name === 'pumpkin') return [{ id: 'pumpkin_seeds', count: 4 }];
    if (b.name === 'beehive') return [{ id: 'honeycomb', count: 3 }];
    return [];
  };
  V.canShear = function (blockId) {
    return V.shearDrops(blockId, function () { return 0; }).length > 0;
  };

  /* What a block drops when it pops off for lack of support —
   * same table, but no tool is involved. */
  V.supportLossDrops = function (blockId, rng, meta) {
    return V.computeDrops(blockId, null, rng, { meta: meta || 0 });
  };

  /* ============================================================
   * Inventory stacks
   * Stacks are {id, count, durability?, enchantments?, name?}.
   * Inventories are plain arrays of stack-or-null slots.
   * ============================================================ */

  V.makeStack = function (id, count, opts) {
    opts = opts || {};
    var def = V.getItem(id);
    if (!def) return null;
    var stack = {
      id: def.id,
      count: clampInt(count === undefined ? 1 : count, 1, def.maxStack)
    };
    if (def.durability) {
      stack.durability = opts.durability !== undefined ?
        clampInt(opts.durability, 0, def.durability) : def.durability;
    }
    if (opts.enchantments) stack.enchantments = opts.enchantments;
    if (opts.name) stack.name = opts.name;
    if (opts.meta !== undefined) stack.meta = opts.meta;
    return stack;
  };
  V.cloneStack = function (stack) {
    if (!stack) return null;
    var out = { id: stack.id, count: stack.count };
    if (stack.durability !== undefined) out.durability = stack.durability;
    if (stack.enchantments) {
      out.enchantments = {};
      var keys = Object.keys(stack.enchantments);
      for (var i = 0; i < keys.length; i++) {
        out.enchantments[keys[i]] = stack.enchantments[keys[i]];
      }
    }
    if (stack.name) out.name = stack.name;
    if (stack.meta !== undefined) out.meta = stack.meta;
    return out;
  };
  V.isEmptyStack = function (stack) {
    return !stack || !stack.id || stack.count <= 0;
  };
  V.stacksCompatible = function (a, b) {
    if (!a || !b) return false;
    if (a.id !== b.id) return false;
    if ((a.name || '') !== (b.name || '')) return false;
    if ((a.meta || 0) !== (b.meta || 0)) return false;
    var ea = a.enchantments || {};
    var eb = b.enchantments || {};
    var keys = Object.keys(ea).concat(Object.keys(eb));
    for (var i = 0; i < keys.length; i++) {
      if ((ea[keys[i]] || 0) !== (eb[keys[i]] || 0)) return false;
    }
    /* Damageable items never stack in practice (maxStack 1). */
    return V.maxStackOf(a.id) > 1;
  };
  /* Merge `source` into `target` in place; returns leftover count. */
  V.mergeStacks = function (target, source) {
    if (!target || !source) return source ? source.count : 0;
    if (!V.stacksCompatible(target, source)) return source.count;
    var room = V.maxStackOf(target.id) - target.count;
    var moved = Math.min(room, source.count);
    target.count += moved;
    source.count -= moved;
    return source.count;
  };
  V.splitStack = function (stack, amount) {
    if (!stack || amount <= 0) return null;
    var taken = Math.min(amount, stack.count);
    var out = V.cloneStack(stack);
    out.count = taken;
    stack.count -= taken;
    return out;
  };
  V.halfStack = function (stack) {
    if (!stack) return null;
    return V.splitStack(stack, Math.ceil(stack.count / 2));
  };
  /* Add a stack to an inventory; returns the leftover stack or
   * null when everything fit.  Existing partial stacks fill
   * first, then empty slots. */
  V.addToInventory = function (inventory, stack) {
    if (!inventory || V.isEmptyStack(stack)) return null;
    var remaining = V.cloneStack(stack);
    var i;
    for (i = 0; i < inventory.length && remaining.count > 0; i++) {
      if (inventory[i] && V.stacksCompatible(inventory[i], remaining)) {
        V.mergeStacks(inventory[i], remaining);
      }
    }
    for (i = 0; i < inventory.length && remaining.count > 0; i++) {
      if (!inventory[i]) {
        var placed = V.cloneStack(remaining);
        placed.count = Math.min(remaining.count, V.maxStackOf(remaining.id));
        inventory[i] = placed;
        remaining.count -= placed.count;
      }
    }
    return remaining.count > 0 ? remaining : null;
  };
  V.countInInventory = function (inventory, id) {
    var total = 0;
    for (var i = 0; i < inventory.length; i++) {
      if (inventory[i] && inventory[i].id === id) {
        total += inventory[i].count;
      }
    }
    return total;
  };
  V.hasInInventory = function (inventory, id, count) {
    return V.countInInventory(inventory, id) >= (count || 1);
  };
  /* Remove up to `count` of an item; returns how many were taken. */
  V.removeFromInventory = function (inventory, id, count) {
    var wanted = count || 1;
    var taken = 0;
    for (var i = 0; i < inventory.length && taken < wanted; i++) {
      var slot = inventory[i];
      if (slot && slot.id === id) {
        var take = Math.min(slot.count, wanted - taken);
        slot.count -= take;
        taken += take;
        if (slot.count <= 0) inventory[i] = null;
      }
    }
    return taken;
  };
  V.findInInventory = function (inventory, id) {
    for (var i = 0; i < inventory.length; i++) {
      if (inventory[i] && inventory[i].id === id) return i;
    }
    return -1;
  };
  V.firstEmptySlot = function (inventory) {
    for (var i = 0; i < inventory.length; i++) {
      if (!inventory[i]) return i;
    }
    return -1;
  };
  V.inventoryFreeSpace = function (inventory, id) {
    var space = 0;
    var max = V.maxStackOf(id);
    for (var i = 0; i < inventory.length; i++) {
      if (!inventory[i]) space += max;
      else if (inventory[i].id === id) space += max - inventory[i].count;
    }
    return space;
  };
  V.canFitInInventory = function (inventory, stack) {
    if (V.isEmptyStack(stack)) return true;
    return V.inventoryFreeSpace(inventory, stack.id) >= stack.count;
  };
  /* Compact an inventory: merge partial stacks of the same item
   * and pull everything towards slot 0, preserving order. */
  V.compactInventory = function (inventory) {
    var stacks = [];
    var i;
    for (i = 0; i < inventory.length; i++) {
      if (inventory[i]) stacks.push(V.cloneStack(inventory[i]));
    }
    var merged = [];
    for (i = 0; i < stacks.length; i++) {
      var placed = false;
      for (var j = 0; j < merged.length; j++) {
        if (V.stacksCompatible(merged[j], stacks[i]) &&
            merged[j].count < V.maxStackOf(merged[j].id)) {
          V.mergeStacks(merged[j], stacks[i]);
          if (stacks[i].count <= 0) { placed = true; break; }
        }
      }
      if (!placed && stacks[i].count > 0) merged.push(stacks[i]);
    }
    for (i = 0; i < inventory.length; i++) {
      inventory[i] = merged[i] || null;
    }
    return inventory;
  };
  V.sortInventory = function (inventory, mode) {
    var stacks = inventory.filter(function (s) { return !!s; });
    stacks.sort(function (a, b) {
      if (mode === 'count') return b.count - a.count;
      if (mode === 'rarity') {
        var ra = V.RARITY_ORDER[V.rarityOf(a.id)] || 0;
        var rb = V.RARITY_ORDER[V.rarityOf(b.id)] || 0;
        if (rb !== ra) return rb - ra;
      }
      var ka = V.itemKind(a.id) || '';
      var kb = V.itemKind(b.id) || '';
      if (ka !== kb) return ka < kb ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    for (var i = 0; i < inventory.length; i++) {
      inventory[i] = stacks[i] || null;
    }
    return inventory;
  };
  V.stackDisplayName = function (stack) {
    if (!stack) return '';
    var base = stack.name || V.itemZh(stack.id);
    return stack.count > 1 ? base + ' ×' + stack.count : base;
  };
  V.serializeStack = function (stack) {
    if (!stack) return null;
    var out = { id: stack.id, count: stack.count };
    if (stack.durability !== undefined) out.durability = stack.durability;
    if (stack.enchantments) out.enchantments = stack.enchantments;
    if (stack.name) out.name = stack.name;
    if (stack.meta !== undefined) out.meta = stack.meta;
    return out;
  };
  V.deserializeStack = function (data) {
    if (!data || !V.itemExists(data.id)) return null;
    var stack = V.makeStack(data.id, data.count || 1, {
      durability: data.durability,
      enchantments: data.enchantments,
      name: data.name,
      meta: data.meta
    });
    return stack;
  };

  /* ---------------- durability ---------------- */

  V.maxDurability = function (item) {
    var def = V.getItem(item);
    return def ? (def.durability || 0) : 0;
  };
  V.durabilityFraction = function (stack) {
    if (!stack) return 1;
    var max = V.maxDurability(stack.id);
    if (!max) return 1;
    var current = stack.durability !== undefined ? stack.durability : max;
    return clamp(current / max, 0, 1);
  };
  V.durabilityBarColor = function (stack) {
    var f = V.durabilityFraction(stack);
    var hue = Math.round(f * 120);
    return 'hsl(' + hue + ', 90%, 45%)';
  };
  V.isBroken = function (stack) {
    if (!stack) return true;
    var max = V.maxDurability(stack.id);
    if (!max) return false;
    return (stack.durability !== undefined ? stack.durability : max) <= 0;
  };
  /* Damage an item stack; returns true when it breaks.
   * Unbreaking gives each point a chance to be ignored. */
  V.damageItem = function (stack, amount, rng, opts) {
    opts = opts || {};
    if (!stack || amount <= 0) return false;
    var max = V.maxDurability(stack.id);
    if (!max) return false;
    if (stack.durability === undefined) stack.durability = max;
    rng = typeof rng === 'function' ? rng : defaultRng;
    var unbreaking = clampInt(
      (stack.enchantments && stack.enchantments.unbreaking) ||
      opts.unbreaking || 0, 0, 3);
    var applied = 0;
    for (var i = 0; i < amount; i++) {
      if (unbreaking && roll(rng) < unbreaking / (unbreaking + 1)) {
        continue;
      }
      applied++;
    }
    stack.durability -= applied;
    if (stack.durability <= 0) {
      stack.durability = 0;
      return true;
    }
    return false;
  };
  V.repairItem = function (stack, amount) {
    if (!stack) return 0;
    var max = V.maxDurability(stack.id);
    if (!max) return 0;
    if (stack.durability === undefined) stack.durability = max;
    var before = stack.durability;
    stack.durability = clampInt(stack.durability + amount, 0, max);
    return stack.durability - before;
  };
  /* Anvil-style material repair: each unit restores 25%. */
  V.materialRepairAmount = function (stack) {
    return Math.floor(V.maxDurability(stack && stack.id) * 0.25);
  };
  V.repairMaterialOf = function (item) {
    var def = V.getItem(item);
    return def ? (def.repairMaterial || null) : null;
  };
  V.canRepairWith = function (stack, materialId) {
    if (!stack) return false;
    if (V.durabilityFraction(stack) >= 1) return false;
    return V.repairMaterialOf(stack.id) === materialId;
  };
  /* Combining two damaged copies on an anvil / grindstone. */
  V.combineDurability = function (a, b) {
    var max = V.maxDurability(a && a.id);
    if (!max || !b || a.id !== b.id) return null;
    var da = a.durability !== undefined ? a.durability : max;
    var db = b.durability !== undefined ? b.durability : max;
    var bonus = Math.floor(max * 0.12);
    return clampInt(da + db + bonus, 0, max);
  };
  V.mendingRepair = function (stack, xpPoints) {
    /* 2 durability per experience point. */
    return V.repairItem(stack, Math.floor(xpPoints) * 2);
  };

  /* ---------------- armour & damage ---------------- */

  function equippedList(equipped) {
    var out = [];
    if (!equipped) return out;
    if (Array.isArray(equipped)) {
      for (var i = 0; i < equipped.length; i++) {
        if (equipped[i]) out.push(equipped[i]);
      }
      return out;
    }
    var slots = V.ARMOR_SLOTS.concat(['offhand', 'mainhand']);
    for (var j = 0; j < slots.length; j++) {
      if (equipped[slots[j]]) out.push(equipped[slots[j]]);
    }
    return out;
  }
  V.equippedList = equippedList;
  V.armorValue = function (equipped) {
    var total = 0;
    var list = equippedList(equipped);
    for (var i = 0; i < list.length; i++) {
      var def = V.getItem(list[i]);
      if (def && def.defense) total += def.defense;
    }
    return total;
  };
  V.armorToughness = function (equipped) {
    var total = 0;
    var list = equippedList(equipped);
    for (var i = 0; i < list.length; i++) {
      var def = V.getItem(list[i]);
      if (def && def.toughness) total += def.toughness;
    }
    return total;
  };
  V.knockbackResistance = function (equipped) {
    var total = 0;
    var list = equippedList(equipped);
    for (var i = 0; i < list.length; i++) {
      var def = V.getItem(list[i]);
      if (def && def.knockbackResistance) {
        total += def.knockbackResistance;
      }
    }
    return clamp(total, 0, 1);
  };
  /* The modern armour formula: bigger hits punch through. */
  V.reduceDamage = function (amount, armorPoints, toughness) {
    if (amount <= 0) return 0;
    armorPoints = clamp(armorPoints || 0, 0, 20);
    toughness = Math.max(0, toughness || 0);
    var effective = Math.min(20, Math.max(
      armorPoints / 5,
      armorPoints - amount / (2 + toughness / 4)
    ));
    return amount * (1 - effective / 25);
  };
  V.damageAfterArmor = function (amount, equipped, opts) {
    opts = opts || {};
    if (opts.bypassesArmor) return amount;
    var reduced = V.reduceDamage(amount,
      V.armorValue(equipped), V.armorToughness(equipped));
    if (opts.protection) {
      reduced = V.applyProtection(reduced, opts.protection);
    }
    if (opts.resistance) {
      reduced *= clamp(1 - 0.2 * opts.resistance, 0, 1);
    }
    if (opts.blocking) {
      reduced = Math.max(0, reduced - (opts.shieldBlock || reduced));
    }
    return Math.max(0, reduced);
  };
  /* Protection enchantment: each level is an EPF point, capped
   * at 20, worth 4% per point. */
  V.applyProtection = function (amount, epf) {
    var capped = clamp(epf || 0, 0, 20);
    return amount * (1 - capped * 0.04);
  };
  V.protectionEpf = function (equipped, damageType) {
    var total = 0;
    var list = equippedList(equipped);
    var specialised = {
      fire: 'fire_protection', lava: 'fire_protection',
      explosion: 'blast_protection',
      projectile: 'projectile_protection', fall: 'feather_falling'
    }[damageType];
    for (var i = 0; i < list.length; i++) {
      var ench = list[i].enchantments || {};
      if (ench.protection) total += ench.protection;
      if (specialised && ench[specialised]) {
        total += ench[specialised] * 2;
      }
    }
    return clamp(total, 0, 20);
  };
  V.fallDamage = function (fallDistance, opts) {
    opts = opts || {};
    if (opts.slowFalling || opts.levitation) return 0;
    var safe = opts.safeDistance !== undefined ? opts.safeDistance : 3;
    if (opts.jumpBoost) safe += opts.jumpBoost;
    var damage = Math.floor(fallDistance - safe);
    if (damage <= 0) return 0;
    if (opts.hayBale) damage = Math.floor(damage * 0.2);
    if (opts.honeyBlock) damage = Math.floor(damage * 0.2);
    if (opts.featherFalling) {
      damage = Math.floor(damage *
        (1 - 0.12 * clampInt(opts.featherFalling, 0, 4)));
    }
    return Math.max(0, damage);
  };
  V.explosionDamage = function (distance, power, opts) {
    opts = opts || {};
    if (!power || power <= 0) return 0;
    var radius = power * 2;
    if (distance >= radius) return 0;
    var exposure = opts.exposure !== undefined ?
      clamp(opts.exposure, 0, 1) : 1;
    var impact = (1 - distance / radius) * exposure;
    return Math.floor((impact * impact + impact) / 2 * 7 * radius + 1);
  };
  V.knockbackVelocity = function (strength, resistance, sprinting) {
    var base = 0.4 + (sprinting ? 0.2 : 0) + (strength || 0) * 0.2;
    return base * (1 - clamp(resistance || 0, 0, 1));
  };
  V.criticalDamage = function (baseDamage, opts) {
    opts = opts || {};
    if (opts.falling && !opts.onGround && !opts.sprinting &&
        !opts.inWater && !opts.blind) {
      return baseDamage * 1.5;
    }
    return baseDamage;
  };
  V.weaponDamage = function (item, opts) {
    opts = opts || {};
    var def = V.getItem(item);
    var base = def && def.damage ? def.damage : 1;
    var ench = (item && item.enchantments) || {};
    if (ench.sharpness) base += 0.5 + ench.sharpness * 0.5;
    if (opts.targetType === 'undead' && ench.smite) {
      base += ench.smite * 2.5;
    }
    if (opts.targetType === 'arthropod' && ench.bane_of_arthropods) {
      base += ench.bane_of_arthropods * 2.5;
    }
    if (opts.targetType === 'aquatic' && ench.impaling) {
      base += ench.impaling * 2.5;
    }
    if (ench.power && def && def.ranged) {
      base *= 1 + ench.power * 0.25;
    }
    return V.criticalDamage(base, opts);
  };
  V.attackCooldownDamage = function (baseDamage, chargeFraction) {
    var f = clamp(chargeFraction, 0, 1);
    return baseDamage * (0.2 + 0.8 * f * f);
  };
  V.bowDamage = function (chargeTicks, opts) {
    opts = opts || {};
    var power = clamp(chargeTicks / 20, 0, 1);
    power = (power * power + power * 2) / 3;
    if (power < 0.1) return 0;
    var damage = 6 * power;
    if (power >= 1) damage += 1;
    if (opts.power) damage *= 1 + opts.power * 0.25;
    if (opts.flame) damage += 1;
    return damage;
  };
  V.bowVelocity = function (chargeTicks) {
    var power = clamp(chargeTicks / 20, 0, 1);
    power = (power * power + power * 2) / 3;
    return power * 3;
  };

  /* ============================================================
   * Status effects
   * ============================================================ */

  var RAW_EFFECTS = [
    ['speed', '加速', true, 0x7cafc6],
    ['slowness', '緩速', false, 0x5a6c81],
    ['haste', '急迫', true, 0xd9c043],
    ['mining_fatigue', '挖掘疲勞', false, 0x4a4217],
    ['strength', '力量', true, 0x932423],
    ['instant_health', '立即治療', true, 0xf82423],
    ['instant_damage', '立即傷害', false, 0x430a09],
    ['jump_boost', '跳躍提升', true, 0x22ff4c],
    ['nausea', '反胃', false, 0x551d4a],
    ['regeneration', '回復', true, 0xcd5cab],
    ['resistance', '抗性提升', true, 0x99453a],
    ['fire_resistance', '防火', true, 0xe49a3a],
    ['water_breathing', '水下呼吸', true, 0x2e5299],
    ['invisibility', '隱形', true, 0x7f8392],
    ['blindness', '失明', false, 0x1f1f23],
    ['night_vision', '夜視', true, 0x1f1fa1],
    ['hunger', '飢餓', false, 0x587653],
    ['weakness', '虛弱', false, 0x484d48],
    ['poison', '中毒', false, 0x4e9331],
    ['wither', '凋零', false, 0x352a27],
    ['health_boost', '生命提升', true, 0xf87d23],
    ['absorption', '傷害吸收', true, 0x2552a5],
    ['saturation', '飽食', true, 0xf82423],
    ['glowing', '發光', false, 0x94a061],
    ['levitation', '飄浮', false, 0xceffff],
    ['luck', '幸運', true, 0x339900],
    ['unluck', '不幸', false, 0xc0a44d],
    ['slow_falling', '緩降', true, 0xf3cfb9],
    ['conduit_power', '潮湧能量', true, 0x1dc2d1],
    ['dolphins_grace', '海豚的恩惠', true, 0x88a3be],
    ['bad_omen', '不祥之兆', false, 0x0b6138],
    ['hero_of_the_village', '村莊英雄', true, 0x44ff44],
    ['darkness', '黑暗', false, 0x292721],
    ['trial_omen', '試煉之兆', false, 0x15a4a4],
    ['raid_omen', '襲擊之兆', false, 0x15a4a4],
    ['wind_charged', '蓄風', false, 0xbdc9c9],
    ['weaving', '盤絲', false, 0x78695a],
    ['oozing', '滲漿', false, 0xa3c27a],
    ['infested', '寄生', false, 0x8c9b8c]
  ];
  V.EFFECTS = {};
  for (var efi = 0; efi < RAW_EFFECTS.length; efi++) {
    var erow = RAW_EFFECTS[efi];
    V.EFFECTS[erow[0]] = {
      id: erow[0],
      zh: erow[1],
      beneficial: erow[2],
      color: erow[3],
      instant: erow[0] === 'instant_health' ||
        erow[0] === 'instant_damage' || erow[0] === 'saturation'
    };
  }
  V.effectZh = function (id) {
    var e = V.EFFECTS[id];
    return e ? e.zh : String(id);
  };
  /* entity.effects: {effectId: {amplifier, ticks}} */
  V.applyEffect = function (entity, effectId, ticks, amplifier) {
    if (!entity || !V.EFFECTS[effectId]) return false;
    entity.effects = entity.effects || {};
    amplifier = clampInt(amplifier || 0, 0, 255);
    ticks = Math.max(0, Math.floor(ticks || 0));
    var def = V.EFFECTS[effectId];
    if (def.instant) {
      V.applyInstantEffect(entity, effectId, amplifier);
      return true;
    }
    var current = entity.effects[effectId];
    if (!current || amplifier > current.amplifier ||
        (amplifier === current.amplifier && ticks > current.ticks)) {
      entity.effects[effectId] = { amplifier: amplifier, ticks: ticks };
    }
    return true;
  };
  V.applyInstantEffect = function (entity, effectId, amplifier) {
    amplifier = amplifier || 0;
    if (effectId === 'instant_health') {
      V.healEntity(entity, 4 << amplifier);
    } else if (effectId === 'instant_damage') {
      entity.health = Math.max(0, (entity.health || 20) - (6 << amplifier));
    } else if (effectId === 'saturation') {
      entity.hunger = clampInt((entity.hunger || 0) + amplifier + 1, 0, 20);
      entity.saturation = clamp(
        (entity.saturation || 0) + (amplifier + 1) * 2, 0, entity.hunger);
    }
  };
  V.healEntity = function (entity, amount) {
    if (!entity || amount <= 0) return 0;
    var max = entity.maxHealth || 20;
    var before = entity.health !== undefined ? entity.health : max;
    entity.health = clamp(before + amount, 0, max);
    return entity.health - before;
  };
  V.hasEffect = function (entity, effectId) {
    return !!(entity && entity.effects && entity.effects[effectId] &&
      entity.effects[effectId].ticks > 0);
  };
  V.effectAmplifier = function (entity, effectId) {
    if (!V.hasEffect(entity, effectId)) return -1;
    return entity.effects[effectId].amplifier;
  };
  V.removeEffect = function (entity, effectId) {
    if (entity && entity.effects) delete entity.effects[effectId];
  };
  V.clearEffects = function (entity, onlyHarmful) {
    if (!entity || !entity.effects) return 0;
    var removed = 0;
    var keys = Object.keys(entity.effects);
    for (var i = 0; i < keys.length; i++) {
      var def = V.EFFECTS[keys[i]];
      if (onlyHarmful && def && def.beneficial) continue;
      delete entity.effects[keys[i]];
      removed++;
    }
    return removed;
  };
  /* Advance effects by `ticks`; applies regeneration / poison /
   * wither / hunger drain and removes expired effects.
   * Returns a list of {type, effect} events for UI feedback. */
  V.tickEffects = function (entity, ticks) {
    var events = [];
    if (!entity || !entity.effects) return events;
    ticks = Math.max(1, Math.floor(ticks || 1));
    var keys = Object.keys(entity.effects);
    for (var i = 0; i < keys.length; i++) {
      var id = keys[i];
      var eff = entity.effects[id];
      if (!eff) continue;
      var amp = eff.amplifier;
      if (id === 'regeneration') {
        var interval = Math.max(1, 50 >> amp);
        var heals = Math.floor(ticks / interval);
        if (heals > 0 && entity.health < (entity.maxHealth || 20)) {
          V.healEntity(entity, heals);
          events.push({ type: 'heal', effect: id, amount: heals });
        }
      } else if (id === 'poison') {
        var pInterval = Math.max(1, 25 >> amp);
        var pHits = Math.floor(ticks / pInterval);
        if (pHits > 0 && entity.health > 1) {
          entity.health = Math.max(1, entity.health - pHits);
          events.push({ type: 'damage', effect: id, amount: pHits });
        }
      } else if (id === 'wither') {
        var wInterval = Math.max(1, 40 >> amp);
        var wHits = Math.floor(ticks / wInterval);
        if (wHits > 0) {
          entity.health = Math.max(0, entity.health - wHits);
          events.push({ type: 'damage', effect: id, amount: wHits });
        }
      } else if (id === 'hunger') {
        entity.exhaustion = (entity.exhaustion || 0) +
          ticks * 0.005 * (amp + 1);
      } else if (id === 'absorption') {
        if (entity.absorption === undefined) {
          entity.absorption = 4 * (amp + 1);
        }
      } else if (id === 'health_boost') {
        entity.maxHealth = 20 + 4 * (amp + 1);
      }
      eff.ticks -= ticks;
      if (eff.ticks <= 0) {
        delete entity.effects[id];
        if (id === 'absorption') entity.absorption = 0;
        if (id === 'health_boost') {
          entity.maxHealth = 20;
          entity.health = Math.min(entity.health, 20);
        }
        events.push({ type: 'expired', effect: id });
      }
    }
    return events;
  };
  V.effectSpeedMultiplier = function (entity) {
    var mult = 1;
    var speed = V.effectAmplifier(entity, 'speed');
    if (speed >= 0) mult *= 1 + 0.2 * (speed + 1);
    var slow = V.effectAmplifier(entity, 'slowness');
    if (slow >= 0) mult *= Math.max(0.1, 1 - 0.15 * (slow + 1));
    return mult;
  };
  V.effectDamageBonus = function (entity) {
    var bonus = 0;
    var strength = V.effectAmplifier(entity, 'strength');
    if (strength >= 0) bonus += 3 * (strength + 1);
    var weakness = V.effectAmplifier(entity, 'weakness');
    if (weakness >= 0) bonus -= 4 * (weakness + 1);
    return bonus;
  };

  /* ---------------- food & hunger ---------------- */

  V.canEat = function (player, itemId) {
    var food = V.FOODS[itemId];
    if (!food || !food.edible) return false;
    if (!player) return false;
    if (player.creative) return true;
    if (food.alwaysEdible || food.clearsEffects) return true;
    return (player.hunger || 0) < 20;
  };
  /* Pure-ish: mutates the plain player object, returns a result
   * describing what happened (container returned, effects). */
  V.eatFood = function (player, itemId, rng) {
    rng = typeof rng === 'function' ? rng : defaultRng;
    var food = V.FOODS[itemId];
    var result = {
      eaten: false, hungerRestored: 0, saturationRestored: 0,
      returns: null, effects: []
    };
    if (!food || !player) return result;
    if (!V.canEat(player, itemId) && !player.creative) return result;
    var beforeHunger = player.hunger || 0;
    var beforeSat = player.saturation || 0;
    player.hunger = clampInt(beforeHunger + food.hunger, 0, 20);
    player.saturation = clamp(beforeSat + food.saturation,
      0, player.hunger);
    result.hungerRestored = player.hunger - beforeHunger;
    result.saturationRestored = player.saturation - beforeSat;
    if (food.clearsEffects) {
      V.clearEffects(player, false);
    }
    if (food.clearsPoison) {
      V.removeEffect(player, 'poison');
    }
    for (var i = 0; i < food.effects.length; i++) {
      var eff = food.effects[i];
      if (eff.chance !== undefined && roll(rng) >= eff.chance) continue;
      V.applyEffect(player, eff.id, eff.ticks, eff.amplifier || 0);
      result.effects.push(eff.id);
    }
    result.returns = food.returns;
    result.teleport = !!food.teleport;
    result.eaten = true;
    return result;
  };
  V.foodValue = function (itemId) {
    var food = V.FOODS[itemId];
    if (!food) return null;
    return {
      hunger: food.hunger,
      saturation: food.saturation,
      effective: food.hunger + food.saturation,
      zh: food.zh
    };
  };
  V.bestFoods = function (limit) {
    var list = Object.keys(V.FOODS)
      .map(function (id) { return V.FOODS[id]; })
      .filter(function (f) { return f.edible && f.hunger > 0; });
    list.sort(function (a, b) {
      return (b.hunger + b.saturation) - (a.hunger + a.saturation);
    });
    return list.slice(0, limit || 10);
  };
  /* Hunger simulation for one tick of activity.
   * player: {hunger, saturation, exhaustion, health, maxHealth}
   * activity exhaustion amounts follow the usual table. */
  V.EXHAUSTION = {
    sprintPerMeter: 0.1, swimPerMeter: 0.01, jump: 0.05,
    sprintJump: 0.2, attack: 0.1, damageTaken: 0.1,
    breakBlock: 0.005, regenPerHalfHeart: 6, walkPerMeter: 0
  };
  V.addExhaustion = function (player, amount) {
    if (!player || player.creative) return;
    player.exhaustion = (player.exhaustion || 0) + amount;
    while (player.exhaustion >= 4) {
      player.exhaustion -= 4;
      if ((player.saturation || 0) > 0) {
        player.saturation = Math.max(0, player.saturation - 1);
      } else if ((player.hunger || 0) > 0) {
        player.hunger = Math.max(0, player.hunger - 1);
      }
    }
  };
  V.tickHunger = function (player, opts) {
    opts = opts || {};
    var events = [];
    if (!player || player.creative) return events;
    player.hungerTick = (player.hungerTick || 0) + 1;
    var hunger = player.hunger || 0;
    if (hunger >= 18 && player.health < (player.maxHealth || 20)) {
      var fast = hunger >= 20 && (player.saturation || 0) > 0;
      var interval = fast ? 10 : 80;
      if (player.hungerTick % interval === 0) {
        V.healEntity(player, 1);
        V.addExhaustion(player, fast ? 6 : 6);
        events.push({ type: 'regen' });
      }
    } else if (hunger <= 0) {
      if (player.hungerTick % 80 === 0) {
        var floor = opts.difficulty === 'easy' ? 10 :
          opts.difficulty === 'normal' ? 1 : 0;
        if (player.health > floor) {
          player.health -= 1;
          events.push({ type: 'starve' });
        }
      }
    }
    return events;
  };
  V.canSprint = function (player) {
    if (!player) return false;
    if (player.creative) return true;
    return (player.hunger || 0) > 6 &&
      !V.hasEffect(player, 'blindness');
  };
  V.hungerIcons = function (player) {
    var hunger = clampInt(player ? player.hunger : 20, 0, 20);
    var icons = [];
    for (var i = 0; i < 10; i++) {
      var value = hunger - i * 2;
      icons.push(value >= 2 ? 'full' : value === 1 ? 'half' : 'empty');
    }
    return icons;
  };

  /* ============================================================
   * Enchantments
   * ============================================================ */

  var RAW_ENCHANTMENTS = [
    ['protection', '保護', 4, 'armor', false],
    ['fire_protection', '火焰保護', 4, 'armor', false],
    ['feather_falling', '輕盈', 4, 'boots', false],
    ['blast_protection', '爆炸保護', 4, 'armor', false],
    ['projectile_protection', '投射物保護', 4, 'armor', false],
    ['respiration', '水下呼吸', 3, 'helmet', false],
    ['aqua_affinity', '水下速掘', 1, 'helmet', false],
    ['thorns', '荊棘', 3, 'armor', false],
    ['depth_strider', '深海漫遊', 3, 'boots', false],
    ['frost_walker', '冰霜行者', 2, 'boots', true],
    ['binding_curse', '綁定詛咒', 1, 'armor', true],
    ['soul_speed', '靈魂疾行', 3, 'boots', true],
    ['swift_sneak', '迅捷潛行', 3, 'leggings', true],
    ['sharpness', '鋒利', 5, 'sword', false],
    ['smite', '不死剋星', 5, 'sword', false],
    ['bane_of_arthropods', '節肢剋星', 5, 'sword', false],
    ['knockback', '擊退', 2, 'sword', false],
    ['fire_aspect', '燃燒', 2, 'sword', false],
    ['looting', '掠奪', 3, 'sword', false],
    ['sweeping_edge', '橫掃之刃', 3, 'sword', false],
    ['efficiency', '效率', 5, 'tool', false],
    ['silk_touch', '絲綢之觸', 1, 'tool', false],
    ['unbreaking', '耐久', 3, 'all', false],
    ['fortune', '幸運', 3, 'tool', false],
    ['power', '強力', 5, 'bow', false],
    ['punch', '衝擊', 2, 'bow', false],
    ['flame', '火焰', 1, 'bow', false],
    ['infinity', '無限', 1, 'bow', false],
    ['luck_of_the_sea', '海之眷顧', 3, 'fishing_rod', false],
    ['lure', '魚餌', 3, 'fishing_rod', false],
    ['loyalty', '忠誠', 3, 'trident', false],
    ['impaling', '魚叉', 5, 'trident', false],
    ['riptide', '激流', 3, 'trident', false],
    ['channeling', '引雷', 1, 'trident', false],
    ['multishot', '多重射擊', 1, 'crossbow', false],
    ['quick_charge', '快速裝填', 3, 'crossbow', false],
    ['piercing', '穿透', 4, 'crossbow', false],
    ['mending', '修補', 1, 'all', true],
    ['vanishing_curse', '消失詛咒', 1, 'all', true],
    ['density', '緻密', 5, 'mace', false],
    ['breach', '破甲', 4, 'mace', false],
    ['wind_burst', '風爆', 3, 'mace', true]
  ];
  V.ENCHANTMENTS = {};
  for (var eni = 0; eni < RAW_ENCHANTMENTS.length; eni++) {
    var enrow = RAW_ENCHANTMENTS[eni];
    V.ENCHANTMENTS[enrow[0]] = {
      id: enrow[0], zh: enrow[1], maxLevel: enrow[2],
      appliesTo: enrow[3], treasure: enrow[4],
      curse: /curse/.test(enrow[0])
    };
  }
  var ENCHANT_CONFLICTS = [
    ['protection', 'fire_protection'], ['protection', 'blast_protection'],
    ['protection', 'projectile_protection'],
    ['fire_protection', 'blast_protection'],
    ['fire_protection', 'projectile_protection'],
    ['blast_protection', 'projectile_protection'],
    ['sharpness', 'smite'], ['sharpness', 'bane_of_arthropods'],
    ['smite', 'bane_of_arthropods'],
    ['silk_touch', 'fortune'], ['depth_strider', 'frost_walker'],
    ['infinity', 'mending'], ['multishot', 'piercing'],
    ['loyalty', 'riptide'], ['channeling', 'riptide'],
    ['density', 'breach']
  ];
  V.enchantmentsConflict = function (a, b) {
    if (a === b) return false;
    for (var i = 0; i < ENCHANT_CONFLICTS.length; i++) {
      var pair = ENCHANT_CONFLICTS[i];
      if ((pair[0] === a && pair[1] === b) ||
          (pair[0] === b && pair[1] === a)) return true;
    }
    return false;
  };
  V.canEnchantItem = function (itemId, enchantmentId) {
    var def = V.getItem(itemId);
    var ench = V.ENCHANTMENTS[enchantmentId];
    if (!def || !ench) return false;
    switch (ench.appliesTo) {
      case 'all': return !!def.durability;
      case 'armor': return def.kind === 'armor';
      case 'helmet': case 'boots': case 'leggings':
        return def.kind === 'armor' && def.slot === ench.appliesTo;
      case 'sword': return def.toolKind === 'sword' ||
        def.toolKind === 'axe';
      case 'tool': return !!def.toolKind;
      case 'bow': return def.id === 'bow';
      case 'crossbow': return def.id === 'crossbow';
      case 'trident': return def.id === 'trident';
      case 'fishing_rod': return def.id === 'fishing_rod';
      case 'mace': return def.id === 'mace';
      default: return false;
    }
  };
  V.enchantmentLevel = function (stack, enchantmentId) {
    if (!stack || !stack.enchantments) return 0;
    return stack.enchantments[enchantmentId] || 0;
  };
  V.applyEnchantment = function (stack, enchantmentId, level) {
    var ench = V.ENCHANTMENTS[enchantmentId];
    if (!stack || !ench) return false;
    if (!V.canEnchantItem(stack.id, enchantmentId)) return false;
    stack.enchantments = stack.enchantments || {};
    var keys = Object.keys(stack.enchantments);
    for (var i = 0; i < keys.length; i++) {
      if (V.enchantmentsConflict(keys[i], enchantmentId)) return false;
    }
    stack.enchantments[enchantmentId] =
      clampInt(level || 1, 1, ench.maxLevel);
    return true;
  };
  V.enchantmentZh = function (id, level) {
    var ench = V.ENCHANTMENTS[id];
    if (!ench) return String(id);
    var numerals = ['', 'I', 'II', 'III', 'IV', 'V'];
    if (!level || ench.maxLevel === 1) return ench.zh;
    return ench.zh + ' ' + (numerals[level] || level);
  };
  /* Anvil cost in levels for combining / renaming, simplified. */
  V.anvilCost = function (target, sacrifice, opts) {
    opts = opts || {};
    var cost = 0;
    if (opts.rename) cost += 1;
    if (sacrifice && sacrifice.enchantments) {
      var keys = Object.keys(sacrifice.enchantments);
      for (var i = 0; i < keys.length; i++) {
        var ench = V.ENCHANTMENTS[keys[i]];
        if (!ench) continue;
        var per = ench.treasure ? 4 : 1;
        if (sacrifice.id === 'enchanted_book') per = Math.max(1, per - 1);
        cost += per * sacrifice.enchantments[keys[i]];
      }
    }
    if (sacrifice && target && sacrifice.id === target.id &&
        V.maxDurability(target.id)) {
      cost += 2;
    }
    cost += opts.priorWorkPenalty || 0;
    return cost;
  };
  V.xpForLevel = function (level) {
    if (level <= 16) return level * level + 6 * level;
    if (level <= 31) {
      return Math.floor(2.5 * level * level - 40.5 * level + 360);
    }
    return Math.floor(4.5 * level * level - 162.5 * level + 2220);
  };
  V.xpToNextLevel = function (level) {
    if (level < 16) return 2 * level + 7;
    if (level < 31) return 5 * level - 38;
    return 9 * level - 158;
  };
  V.levelFromXp = function (totalXp) {
    var level = 0;
    while (V.xpForLevel(level + 1) <= totalXp) level++;
    return level;
  };

  /* ============================================================
   * Fire, liquids and the environment
   * ============================================================ */

  V.fireSpreadChance = function (id) {
    var b = resolveBlock(id);
    if (!b || !b.flammable) return 0;
    if (LEAF_NAMES[b.name] || b.name === 'tall_grass' ||
        b.name === 'wool') return 0.45;
    if (b.name === 'tnt') return 1;
    if (b.name === 'bookshelf') return 0.3;
    if (b.name === 'netherrack') return 0.05;
    if (WOOD_NAMES[b.name]) return 0.2;
    return 0.15;
  };
  V.fireBurnsForeverOn = function (id) {
    var b = resolveBlock(id);
    return !!(b && (b.name === 'netherrack' || b.name === 'magma'));
  };
  V.canIgnite = function (id, opts) {
    opts = opts || {};
    var b = resolveBlock(id);
    if (!b) return false;
    if (b.name === 'tnt') return true;
    if (opts.onTopOf && V.fireBurnsForeverOn(opts.onTopOf)) return true;
    return b.flammable;
  };
  /* One fire tick against a neighbour lookup function
   * getBlock(x,y,z) -> id.  Returns cells that should ignite. */
  V.fireSpreadTargets = function (x, y, z, getBlock, rng, opts) {
    opts = opts || {};
    rng = typeof rng === 'function' ? rng : defaultRng;
    var humidity = clamp(opts.humidity || 0, 0, 1);
    var out = [];
    var offsets = [
      [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0],
      [0, 0, 1], [0, 0, -1], [1, 1, 0], [-1, 1, 0],
      [0, 1, 1], [0, 1, -1]
    ];
    for (var i = 0; i < offsets.length; i++) {
      var nx = x + offsets[i][0];
      var ny = y + offsets[i][1];
      var nz = z + offsets[i][2];
      var id = getBlock(nx, ny, nz);
      var chance = V.fireSpreadChance(id) * (1 - humidity * 0.7);
      if (offsets[i][1] === 1) chance *= 1.6;
      if (chance > 0 && roll(rng) < chance) {
        out.push({ x: nx, y: ny, z: nz, id: id });
      }
    }
    return out;
  };
  V.rainExtinguishesFire = function (opts) {
    opts = opts || {};
    return !!opts.raining && !opts.underCover;
  };

  V.liquidFlowSpeed = function (id, opts) {
    opts = opts || {};
    var b = resolveBlock(id);
    if (!b || !b.liquid) return 0;
    if (b.liquid === 'water') return 5;
    return opts.nether ? 10 : 30;
  };
  V.liquidSpreadDistance = function (id, opts) {
    opts = opts || {};
    var b = resolveBlock(id);
    if (!b || !b.liquid) return 0;
    if (b.liquid === 'water') return 7;
    return opts.nether ? 7 : 3;
  };
  V.liquidHeight = function (id, meta) {
    var b = resolveBlock(id);
    if (!b || !b.liquid) return 0;
    if (V.isFallingLiquid(meta || 0)) return 1;
    var level = V.liquidLevel(meta || 0);
    return level === 0 ? 0.875 : 0.875 - level * 0.109375;
  };
  V.isSourceLiquid = function (id, meta) {
    return V.isLiquid(id) && V.liquidLevel(meta || 0) === 0 &&
      !V.isFallingLiquid(meta || 0);
  };
  /* Water meeting lava: source lava makes obsidian, flowing
   * lava makes cobblestone, lava over water makes stone. */
  V.liquidInteraction = function (aId, aMeta, bId, bMeta) {
    var a = V.liquidType(aId);
    var b = V.liquidType(bId);
    if (!a || !b || a === b) return null;
    var lavaMeta = a === 'lava' ? aMeta : bMeta;
    var lavaIsSource = V.liquidLevel(lavaMeta || 0) === 0 &&
      !V.isFallingLiquid(lavaMeta || 0);
    return lavaIsSource ? 'obsidian' : 'cobblestone';
  };
  V.liquidFlowInto = function (liquidId, targetId) {
    var target = resolveBlock(targetId);
    if (!target) return false;
    if (target.id === 0) return true;
    if (target.liquid) {
      return target.liquid !== V.liquidType(liquidId);
    }
    return target.replaceable && !target.solid;
  };
  V.swimDrag = function (liquidId) {
    var type = V.liquidType(liquidId);
    if (type === 'water') return 0.8;
    if (type === 'lava') return 0.5;
    return 0.91;
  };
  V.buoyancy = function (liquidId) {
    var type = V.liquidType(liquidId);
    if (type === 'water') return 0.04;
    if (type === 'lava') return 0.02;
    return 0;
  };
  V.drowningTicks = function (opts) {
    opts = opts || {};
    var base = 300;
    if (opts.respiration) base += opts.respiration * 300;
    if (opts.waterBreathing || opts.conduitPower) return Infinity;
    return base;
  };
  V.bucketFillResult = function (heldItem, targetId, targetMeta) {
    if (heldItem !== 'bucket') return null;
    var type = V.liquidType(targetId);
    if (!type) return null;
    if (!V.isSourceLiquid(targetId, targetMeta)) return null;
    return type === 'water' ? 'water_bucket' : 'lava_bucket';
  };
  V.bucketEmptyResult = function (heldItem) {
    if (heldItem === 'water_bucket') return 'water';
    if (heldItem === 'lava_bucket') return 'lava';
    if (heldItem === 'powder_snow_bucket') return 'snow';
    return null;
  };
  V.spongeAbsorbs = function (id) {
    return V.isWater(id);
  };
  V.iceMeltsAt = function (lightLevel, opts) {
    opts = opts || {};
    if (opts.biome === 'snowy' || opts.biome === 'frozen') return false;
    return lightLevel > 11;
  };
  V.waterFreezesAt = function (temperature, opts) {
    opts = opts || {};
    if (opts.underCover) return false;
    return temperature < 0.15;
  };
  V.snowAccumulates = function (temperature, opts) {
    opts = opts || {};
    return !!opts.snowing && temperature < 0.15 && !opts.underCover;
  };
  V.grassSpreadsTo = function (id, lightLevel) {
    var b = resolveBlock(id);
    return !!(b && b.name === 'dirt' && lightLevel >= 9);
  };
  V.grassDiesUnder = function (aboveId) {
    var above = resolveBlock(aboveId);
    return !!(above && above.opaque && above.solid);
  };
  V.myceliumSpreadsTo = function (id) {
    var b = resolveBlock(id);
    return !!(b && (b.name === 'dirt' || b.name === 'grass'));
  };

  /* Explosion ray resistance of a single block, used by the
   * world / physics teams when tracing blast rays. */
  V.explosionResistanceAt = function (id, distance, power) {
    var resistance = V.blastResistance(id);
    if (resistance >= 100000) return Infinity;
    var step = 0.3;
    return (resistance + 0.3) * step;
  };
  V.blockSurvivesExplosion = function (id, blastStrength) {
    return V.explosionResistanceAt(id) > blastStrength;
  };

  /* Step / break / place sound parameters, deterministic per
   * position so neighbouring blocks do not all sound identical. */
  V.soundParams = function (id, action, seed) {
    var b = resolveBlock(id);
    var family = b ? b.sound : 'stone';
    var basePitch = {
      stone: 0.9, wood: 0.85, dirt: 0.8, grass: 0.9,
      sand: 0.75, glass: 1.1, wool: 0.7, metal: 1.0, liquid: 0.8
    }[family] || 0.9;
    var rng = seededRandom(hashString(
      family + ':' + action + ':' + (seed || 0)));
    var pitch = basePitch * (0.92 + rng() * 0.16);
    var volume = action === 'step' ? 0.35 :
      action === 'place' ? 0.7 : 1;
    return {
      family: family,
      event: 'block.' + (b ? b.name : 'air') + '.' + action,
      pitch: Math.round(pitch * 1000) / 1000,
      volume: volume
    };
  };

  /* ============================================================
   * Farming & growth
   * ============================================================ */

  V.cropGrowthChance = function (opts) {
    opts = opts || {};
    var points = 1;
    var neighbours = opts.neighbourFarmland || 0;
    points += Math.min(neighbours, 8) * 0.25;
    if (opts.moist) points *= 3;
    if (opts.sameCropAdjacent) points *= 0.5;
    return 1 / (Math.floor(25 / points) + 1);
  };
  V.tickCrop = function (meta, opts, rng) {
    rng = typeof rng === 'function' ? rng : defaultRng;
    var stage = V.cropStage(meta);
    if (stage >= 7) return meta;
    if ((opts && opts.light !== undefined && opts.light < 9)) return meta;
    if (roll(rng) < V.cropGrowthChance(opts)) {
      return V.withCropStage(meta, stage + 1);
    }
    return meta;
  };
  V.bonemealCropStages = function (rng) {
    rng = typeof rng === 'function' ? rng : defaultRng;
    return randInt(rng, 2, 5);
  };
  V.applyBonemeal = function (blockId, meta, rng) {
    rng = typeof rng === 'function' ? rng : defaultRng;
    var b = resolveBlock(blockId);
    if (!b) return null;
    if (b.name === 'wheat_crop') {
      var stage = Math.min(7,
        V.cropStage(meta) + V.bonemealCropStages(rng));
      return { id: b.id, meta: V.withCropStage(meta, stage) };
    }
    if (b.name === 'sapling') {
      return { id: b.id, meta: meta, growTree: roll(rng) < 0.45 };
    }
    if (b.name === 'grass' || b.name === 'moss_block') {
      return { id: b.id, meta: meta, spreadPlants: true };
    }
    if (b.name === 'kelp' || b.name === 'bamboo' ||
        b.name === 'sugar_cane' || b.name === 'cactus') {
      return { id: b.id, meta: meta, growUp: true };
    }
    if (b.name === 'flower_red' || b.name === 'flower_yellow' ||
        b.name === 'mushroom') {
      return { id: b.id, meta: meta, duplicate: true };
    }
    return null;
  };
  V.saplingGrowthChance = function (lightLevel) {
    if (lightLevel < 9) return 0;
    return 1 / 7;
  };
  V.treeClearance = function (treeType) {
    var table = {
      oak: { height: 6, radius: 2 }, birch: { height: 7, radius: 2 },
      spruce: { height: 11, radius: 2 }, jungle: { height: 12, radius: 2 },
      acacia: { height: 7, radius: 3 }, dark_oak: { height: 8, radius: 3 },
      cherry: { height: 8, radius: 3 }, mangrove: { height: 9, radius: 3 }
    };
    return table[treeType] || table.oak;
  };
  V.farmlandHydration = function (distanceToWater, raining) {
    if (raining) return 7;
    if (distanceToWater <= 4) return 7;
    return 0;
  };
  V.tickFarmland = function (meta, opts) {
    opts = opts || {};
    var moisture = V.farmlandMoisture(meta);
    if (opts.nearWater || opts.raining) {
      return V.withFarmlandMoisture(meta, 7);
    }
    if (moisture > 0) {
      return V.withFarmlandMoisture(meta, moisture - 1);
    }
    return meta;
  };
  V.farmlandTramples = function (fallDistance, opts) {
    opts = opts || {};
    if (opts.featherFalling) return false;
    return fallDistance > 0.5;
  };
  V.cactusGrowthHeight = function () { return 3; };
  V.sugarCaneGrowthHeight = function () { return 3; };
  V.bambooGrowthHeight = function () { return 16; };
  V.kelpGrowthHeight = function () { return 26; };
  V.beePollinationBonus = function (opts) {
    return opts && opts.beeNearby ? 1 : 0;
  };
  V.composterFillChance = function (itemId) {
    var def = V.getItem(itemId);
    if (!def) return 0;
    if (def.compostChance) return def.compostChance;
    var table = {
      wheat_seeds: 0.3, beetroot_seeds: 0.3, melon_seeds: 0.3,
      pumpkin_seeds: 0.3, tall_grass: 0.3, leaves: 0.3,
      sapling: 0.3, kelp: 0.3, dried_kelp: 0.3, sweet_berries: 0.3,
      glow_berries: 0.3, cactus: 0.5, melon_slice: 0.5,
      sugar_cane: 0.5, bamboo: 0.5, apple: 0.65, carrot: 0.65,
      potato: 0.65, beetroot: 0.65, wheat: 0.65, bone_meal: 0.65,
      bread: 0.85, baked_potato: 0.85, cookie: 0.85,
      hay_bale: 0.85, cake: 1, pumpkin_pie: 1
    };
    return table[itemId] || 0;
  };
  V.composterAdd = function (level, itemId, rng) {
    rng = typeof rng === 'function' ? rng : defaultRng;
    var chance = V.composterFillChance(itemId);
    if (!chance || level >= 8) return level;
    if (level === 0 || roll(rng) < chance) {
      return Math.min(8, level + 1);
    }
    return level;
  };

  /* ============================================================
   * Fuel, smelting classification and interactions
   * ============================================================ */

  V.fuelTime = function (itemId) {
    var def = V.getItem(itemId);
    if (def && def.fuelTime) return def.fuelTime;
    var table = {
      stick: 100, sapling: 100, bamboo: 50, planks: 300,
      log: 300, mangrove_log: 300, cherry_log: 300,
      bamboo_planks: 300, crafting_table: 300, chest: 300,
      barrel: 300, bookshelf: 300, fence: 300, stairs: 300,
      door: 200, sign: 200, ladder: 300, coal: 1600,
      charcoal: 1600, coal_block: 16000, lava_bucket: 20000,
      blaze_rod: 2400, hay_bale: 100, dried_kelp: 200,
      wooden_pickaxe: 200, wooden_axe: 200, wooden_shovel: 200,
      wooden_hoe: 200, wooden_sword: 200, bowl: 100,
      banner: 300, carpet: 67, wool: 100
    };
    if (table[itemId]) return table[itemId];
    if (def && def.kind === 'block') {
      var blk = resolveBlock(def.blockId);
      if (blk && blk.flammable && blk.fuelTime) return blk.fuelTime;
    }
    return 0;
  };
  V.isFuel = function (itemId) {
    return V.fuelTime(itemId) > 0;
  };
  V.fuelItems = function () {
    return V.ITEM_LIST.filter(function (it) {
      return V.fuelTime(it.id) > 0;
    }).sort(function (a, b) {
      return V.fuelTime(b.id) - V.fuelTime(a.id);
    });
  };
  V.smeltTimeTicks = function (furnaceType) {
    if (furnaceType === 'blast_furnace') return 100;
    if (furnaceType === 'smoker') return 100;
    if (furnaceType === 'campfire') return 600;
    return 200;
  };
  V.canSmeltIn = function (itemId, furnaceType) {
    var rawFoods = {
      beef: 1, porkchop: 1, chicken: 1, mutton: 1, rabbit: 1,
      cod: 1, salmon: 1, potato: 1, kelp: 1
    };
    var ores = {
      raw_iron: 1, raw_gold: 1, raw_copper: 1, iron_ore: 1,
      gold_ore: 1, sand: 1, cobblestone: 1, stone: 1, clay: 1,
      clay_ball: 1, log: 1, mangrove_log: 1, cherry_log: 1,
      cactus: 1, ancient_debris: 1, netherrack: 1,
      stone_brick: 1, quartz_block: 1, wet_sponge: 1, sponge: 1,
      terracotta: 1, sea_pickle: 1, chorus_fruit: 1
    };
    if (furnaceType === 'smoker') return !!rawFoods[itemId];
    if (furnaceType === 'blast_furnace') {
      return !!ores[itemId] && !rawFoods[itemId] &&
        itemId !== 'log' && itemId !== 'sand';
    }
    if (furnaceType === 'campfire') return !!rawFoods[itemId];
    return !!(ores[itemId] || rawFoods[itemId]);
  };
  V.interactResult = function (heldItem, targetId, opts) {
    opts = opts || {};
    var target = resolveBlock(targetId);
    if (!target) return null;
    if (heldItem === 'flint_and_steel') {
      if (target.name === 'tnt') return { action: 'prime_tnt' };
      if (target.name === 'campfire') return { action: 'light_campfire' };
      return { action: 'ignite', consumesDurability: 1 };
    }
    if (heldItem === 'shears') {
      var drops = V.shearDrops(targetId);
      if (drops.length) {
        return { action: 'shear', drops: drops, consumesDurability: 1 };
      }
    }
    if (heldItem === 'bone_meal') {
      var grown = V.applyBonemeal(targetId, opts.meta || 0, opts.rng);
      if (grown) return { action: 'bonemeal', result: grown };
    }
    if (heldItem === 'bucket' && target.liquid) {
      var filled = V.bucketFillResult(heldItem, targetId, opts.meta);
      if (filled) return { action: 'fill_bucket', item: filled };
    }
    if (target.name === 'crafting_table') return { action: 'open_crafting' };
    if (target.name === 'furnace') return { action: 'open_furnace' };
    if (target.name === 'chest' || target.name === 'barrel') {
      return { action: 'open_container', slots: 27 };
    }
    if (target.name === 'bed') {
      return { action: opts.isNight ? 'sleep' : 'bed_too_early' };
    }
    if (target.name === 'lever' || target.name === 'button') {
      return { action: 'toggle_redstone' };
    }
    if (target.name === 'door') return { action: 'toggle_door' };
    if (target.name === 'composter') {
      return { action: 'compost', chance: V.composterFillChance(heldItem) };
    }
    if (target.name === 'beehive' && heldItem === 'glass_bottle') {
      return { action: 'collect_honey', item: 'honey_bottle' };
    }
    if (target.name === 'beehive' && heldItem === 'shears') {
      return { action: 'shear', drops: [{ id: 'honeycomb', count: 3 }] };
    }
    if (target.name === 'farmland' && heldItem === 'wheat_seeds') {
      return { action: 'plant', block: 'wheat_crop' };
    }
    if ((target.name === 'dirt' || target.name === 'grass') &&
        /_hoe$/.test(heldItem || '')) {
      return { action: 'till', block: 'farmland' };
    }
    if (target.name === 'grass' && /_shovel$/.test(heldItem || '')) {
      return { action: 'make_path', block: 'gravel_path' };
    }
    if (target.name === 'log' && /_axe$/.test(heldItem || '')) {
      return { action: 'strip_log' };
    }
    return null;
  };
  V.containerSlots = function (blockId) {
    var b = resolveBlock(blockId);
    if (!b) return 0;
    var table = {
      chest: 27, barrel: 27, furnace: 3, composter: 1,
      beehive: 0, crafting_table: 9, bookshelf: 0
    };
    return table[b.name] || 0;
  };

  /* ============================================================
   * Redstone classification (signal logic lives in
   * voxel-redstone.js; this is the shared vocabulary)
   * ============================================================ */

  var POWER_SOURCES = {
    lever: 1, button: 1, pressure_plate: 1, redstone_torch: 1,
    repeater: 1, redstone_wire: 1, daylight_detector: 1,
    tripwire_hook: 1, target: 1, observer: 1, comparator: 1
  };
  V.isPowerSource = function (id) {
    var b = resolveBlock(id);
    return !!(b && POWER_SOURCES[b.name]);
  };
  V.isRedstoneConductor = function (id) {
    var b = resolveBlock(id);
    return !!(b && b.opaque && b.solid && b.renderType === 'cube');
  };
  V.isRedstoneTransparent = function (id) {
    return !V.isRedstoneConductor(id);
  };
  V.wireConnectsTo = function (id) {
    var b = resolveBlock(id);
    if (!b) return false;
    return !!(POWER_SOURCES[b.name] || b.name === 'redstone_lamp' ||
      b.name === 'piston' || b.name === 'tnt' || b.name === 'door' ||
      b.name === 'rail');
  };
  V.signalDecay = function (power, distance) {
    return clampInt(power - distance, 0, 15);
  };
  V.comparatorOutput = function (containerFillFraction, mode, sidePower) {
    var signal = Math.floor(clamp(containerFillFraction, 0, 1) * 14) +
      (containerFillFraction > 0 ? 1 : 0);
    if (mode === 'subtract') {
      return clampInt(signal - (sidePower || 0), 0, 15);
    }
    return (sidePower || 0) > signal ? 0 : signal;
  };
  V.containerSignal = function (slots) {
    if (!slots || !slots.length) return 0;
    var filled = 0;
    var capacity = 0;
    for (var i = 0; i < slots.length; i++) {
      capacity += 64;
      if (slots[i]) {
        filled += slots[i].count / V.maxStackOf(slots[i].id) * 64;
      }
    }
    if (!filled) return 0;
    return clampInt(Math.floor(filled / capacity * 14) + 1, 1, 15);
  };
  V.pistonCanPush = function (id) {
    var b = resolveBlock(id);
    if (!b || b.id === 0) return true;
    if (b.pushReaction === 'block') return false;
    if (b.unbreakable) return false;
    return true;
  };
  V.pistonPushLimit = function () { return 12; };
  V.pressurePlatePower = function (entityCount, weighted) {
    if (!entityCount) return 0;
    if (!weighted) return 15;
    return clampInt(Math.ceil(entityCount / 10), 1, 15);
  };
  V.daylightDetectorPower = function (ticks, inverted) {
    var factor = V.daylightFactor(ticks);
    var power = Math.round(factor * 15);
    return inverted ? 15 - power : power;
  };

  /* ============================================================
   * Weighted loot tables
   * Entries: {id, weight, min, max, enchantChance}
   * ============================================================ */

  V.pickWeighted = function (entries, rng) {
    rng = typeof rng === 'function' ? rng : defaultRng;
    var total = 0;
    var i;
    for (i = 0; i < entries.length; i++) total += entries[i].weight || 1;
    if (total <= 0) return null;
    var rollValue = roll(rng) * total;
    for (i = 0; i < entries.length; i++) {
      rollValue -= entries[i].weight || 1;
      if (rollValue < 0) return entries[i];
    }
    return entries[entries.length - 1];
  };
  V.rollLootTable = function (entries, rng, opts) {
    opts = opts || {};
    rng = typeof rng === 'function' ? rng : defaultRng;
    var rolls = opts.rolls || 1;
    var luck = opts.luck || 0;
    var out = [];
    for (var r = 0; r < rolls; r++) {
      var adjusted = entries.map(function (entry) {
        var copy = {};
        var keys = Object.keys(entry);
        for (var k = 0; k < keys.length; k++) copy[keys[k]] = entry[keys[k]];
        if (entry.quality) {
          copy.weight = Math.max(1,
            (entry.weight || 1) + entry.quality * luck);
        }
        return copy;
      });
      var picked = V.pickWeighted(adjusted, rng);
      if (!picked) continue;
      if (picked.chance !== undefined && roll(rng) >= picked.chance) {
        continue;
      }
      var count = randInt(rng,
        picked.min !== undefined ? picked.min : 1,
        picked.max !== undefined ? picked.max :
          (picked.min !== undefined ? picked.min : 1));
      pushDrop(out, picked.id, count);
    }
    return out;
  };

  V.LOOT_TABLES = {
    fishing: [
      { id: 'cod', weight: 60, quality: -1 },
      { id: 'salmon', weight: 25, quality: -1 },
      { id: 'tropical_fish', weight: 2, quality: -1 },
      { id: 'pufferfish', weight: 13, quality: -1 },
      { id: 'bow', weight: 1, quality: 2 },
      { id: 'enchanted_book', weight: 1, quality: 2 },
      { id: 'fishing_rod', weight: 1, quality: 2 },
      { id: 'name_tag', weight: 1, quality: 2 },
      { id: 'nautilus_shell', weight: 1, quality: 2 },
      { id: 'saddle', weight: 1, quality: 2 },
      { id: 'lily_pad', weight: 10, quality: -2 },
      { id: 'bowl', weight: 10, quality: -2 },
      { id: 'leather', weight: 10, quality: -2 },
      { id: 'string', weight: 5, quality: -2 },
      { id: 'stick', weight: 5, quality: -2 },
      { id: 'bone', weight: 10, quality: -2 },
      { id: 'ink_sac', weight: 1, quality: -2 },
      { id: 'tripwire_hook', weight: 10, quality: -2 },
      { id: 'rotten_flesh', weight: 10, quality: -2 }
    ],
    dungeon_chest: [
      { id: 'saddle', weight: 20 }, { id: 'golden_apple', weight: 15 },
      { id: 'enchanted_golden_apple', weight: 2 },
      { id: 'music_disc_13', weight: 15 },
      { id: 'music_disc_cat', weight: 15 },
      { id: 'name_tag', weight: 20 }, { id: 'iron_ingot', weight: 10, min: 1, max: 4 },
      { id: 'gold_ingot', weight: 10, min: 1, max: 4 },
      { id: 'bread', weight: 20 }, { id: 'wheat', weight: 20, min: 1, max: 4 },
      { id: 'bucket', weight: 10 }, { id: 'redstone', weight: 10, min: 1, max: 4 },
      { id: 'coal', weight: 10, min: 1, max: 4 },
      { id: 'melon_seeds', weight: 10, min: 2, max: 4 },
      { id: 'pumpkin_seeds', weight: 10, min: 2, max: 4 },
      { id: 'beetroot_seeds', weight: 10, min: 2, max: 4 },
      { id: 'bone', weight: 10, min: 1, max: 8 },
      { id: 'gunpowder', weight: 10, min: 1, max: 8 },
      { id: 'string', weight: 10, min: 1, max: 8 },
      { id: 'enchanted_book', weight: 10 }
    ],
    village_chest: [
      { id: 'bread', weight: 10, min: 1, max: 3 },
      { id: 'apple', weight: 10, min: 1, max: 5 },
      { id: 'iron_ingot', weight: 5, min: 1, max: 5 },
      { id: 'oak_sapling', weight: 5, min: 1, max: 7 },
      { id: 'emerald', weight: 2, min: 1, max: 4 },
      { id: 'book', weight: 5, min: 1, max: 3 },
      { id: 'paper', weight: 5, min: 1, max: 3 }
    ],
    nether_fortress: [
      { id: 'diamond', weight: 3, min: 1, max: 3 },
      { id: 'iron_ingot', weight: 5, min: 1, max: 5 },
      { id: 'gold_ingot', weight: 5, min: 1, max: 3 },
      { id: 'golden_sword', weight: 5 },
      { id: 'golden_chestplate', weight: 5 },
      { id: 'flint_and_steel', weight: 5 },
      { id: 'nether_wart', weight: 5, min: 3, max: 7 },
      { id: 'saddle', weight: 10 },
      { id: 'golden_horse_armor', weight: 8 },
      { id: 'iron_horse_armor', weight: 5 },
      { id: 'diamond_horse_armor', weight: 3 },
      { id: 'obsidian', weight: 2, min: 2, max: 4 }
    ],
    end_city: [
      { id: 'diamond', weight: 5, min: 2, max: 7 },
      { id: 'iron_ingot', weight: 10, min: 4, max: 8 },
      { id: 'gold_ingot', weight: 15, min: 2, max: 7 },
      { id: 'emerald', weight: 2, min: 2, max: 6 },
      { id: 'beetroot_seeds', weight: 5, min: 1, max: 10 },
      { id: 'saddle', weight: 3 },
      { id: 'iron_horse_armor', weight: 1 },
      { id: 'golden_horse_armor', weight: 1 },
      { id: 'diamond_horse_armor', weight: 1 },
      { id: 'diamond_sword', weight: 3 },
      { id: 'diamond_boots', weight: 3 },
      { id: 'diamond_chestplate', weight: 3 },
      { id: 'diamond_helmet', weight: 3 },
      { id: 'diamond_leggings', weight: 3 },
      { id: 'diamond_pickaxe', weight: 3 },
      { id: 'diamond_shovel', weight: 3 }
    ]
  };
  /* Fishing table references a couple of ids that are not full
   * registry items in this lite set; register them so loot never
   * dangles. */
  if (!V.ITEMS.lily_pad) {
    registerItem({ id: 'lily_pad', zh: '睡蓮', kind: 'misc', category: 'nature' });
  }
  if (!V.ITEMS.oak_sapling) {
    registerItem({
      id: 'oak_sapling', zh: '橡木樹苗', kind: 'misc',
      category: 'nature', placesBlock: 'sapling'
    });
  }
  V.fishingLoot = function (rng, opts) {
    opts = opts || {};
    var luck = (opts.luckOfTheSea || 0) - (opts.lurePenalty || 0);
    return V.rollLootTable(V.LOOT_TABLES.fishing, rng,
      { rolls: 1, luck: luck });
  };
  V.fishingWaitTicks = function (rng, opts) {
    opts = opts || {};
    rng = typeof rng === 'function' ? rng : defaultRng;
    var wait = randInt(rng, 100, 600);
    wait -= (opts.lure || 0) * 100;
    if (opts.raining) wait = Math.floor(wait * 0.8);
    if (opts.openWater === false) wait += 200;
    return Math.max(20, wait);
  };

  /* Mob drops, keyed by the mob ids the mobs team uses. */
  V.MOB_DROPS = {
    pig: [{ id: 'porkchop', min: 1, max: 3 }],
    cow: [{ id: 'beef', min: 1, max: 3 }, { id: 'leather', min: 0, max: 2 }],
    sheep: [{ id: 'mutton', min: 1, max: 2 }, { id: 'wool', min: 1, max: 1 }],
    chicken: [{ id: 'chicken', min: 1, max: 1 }, { id: 'feather', min: 0, max: 2 }],
    zombie: [{ id: 'rotten_flesh', min: 0, max: 2 }],
    skeleton: [{ id: 'bone', min: 0, max: 2 }, { id: 'arrow', min: 0, max: 2 }],
    creeper: [{ id: 'gunpowder', min: 0, max: 2 }],
    spider: [{ id: 'string', min: 0, max: 2 }, { id: 'spider_eye', chance: 0.33 }],
    enderman: [{ id: 'ender_pearl', min: 0, max: 1 }],
    slime: [{ id: 'slime_ball', min: 0, max: 2 }],
    blaze: [{ id: 'blaze_rod', min: 0, max: 1 }],
    ghast: [{ id: 'ghast_tear', min: 0, max: 1 }, { id: 'gunpowder', min: 0, max: 2 }],
    witch: [{ id: 'glowstone_dust', min: 0, max: 6 }, { id: 'redstone', min: 0, max: 6 }, { id: 'sugar', min: 0, max: 6 }, { id: 'glass_bottle', min: 0, max: 6 }],
    squid: [{ id: 'ink_sac', min: 1, max: 3 }],
    glow_squid: [{ id: 'glow_ink_sac', min: 1, max: 3 }],
    bee: [],
    wolf: [],
    horse: [{ id: 'leather', min: 0, max: 2 }],
    rabbit: [{ id: 'rabbit', min: 0, max: 1 }, { id: 'rabbit_hide', min: 0, max: 1 }],
    turtle: [{ id: 'seagrass', min: 0, max: 2 }],
    drowned: [{ id: 'rotten_flesh', min: 0, max: 2 }, { id: 'copper_ingot', chance: 0.11 }],
    husk: [{ id: 'rotten_flesh', min: 0, max: 2 }],
    stray: [{ id: 'bone', min: 0, max: 2 }, { id: 'arrow', min: 0, max: 2 }],
    wither_skeleton: [{ id: 'coal', min: 0, max: 1 }, { id: 'bone', min: 0, max: 2 }, { id: 'wither_skeleton_skull', chance: 0.025 }],
    magma_cube: [{ id: 'magma_cream', min: 0, max: 1 }],
    phantom: [{ id: 'phantom_membrane', min: 0, max: 1 }],
    guardian: [{ id: 'prismarine_shard', min: 0, max: 2 }, { id: 'cod', min: 0, max: 1 }],
    shulker: [{ id: 'shulker_shell', min: 0, max: 1 }],
    warden: [{ id: 'sculk', min: 1, max: 1 }],
    iron_golem: [{ id: 'iron_ingot', min: 3, max: 5 }, { id: 'flower_red', min: 0, max: 2 }],
    snow_golem: [{ id: 'snowball', min: 0, max: 15 }],
    villager: [],
    cat: [{ id: 'string', min: 0, max: 2 }],
    fox: [],
    goat: [{ id: 'mutton', min: 1, max: 2 }],
    frog: [],
    axolotl: [],
    camel: [],
    allay: []
  };
  if (!V.ITEMS.seagrass) {
    registerItem({ id: 'seagrass', zh: '海草', kind: 'misc', category: 'nature', compostChance: 0.3 });
  }
  V.mobDrops = function (mobId, rng, opts) {
    opts = opts || {};
    rng = typeof rng === 'function' ? rng : defaultRng;
    var table = V.MOB_DROPS[mobId];
    if (!table) return [];
    var looting = clampInt(opts.looting || 0, 0, 3);
    var out = [];
    for (var i = 0; i < table.length; i++) {
      var entry = table[i];
      if (entry.chance !== undefined) {
        var chance = entry.chance + looting * 0.01;
        if (roll(rng) < chance) pushDrop(out, entry.id, 1);
        continue;
      }
      var max = (entry.max || 0) + looting;
      var count = randInt(rng, entry.min || 0, max);
      if (opts.cooked) {
        var cookedMap = {
          beef: 'cooked_beef', porkchop: 'cooked_porkchop',
          chicken: 'cooked_chicken', mutton: 'cooked_mutton',
          rabbit: 'cooked_rabbit', cod: 'cooked_cod',
          salmon: 'cooked_salmon', potato: 'baked_potato'
        };
        if (cookedMap[entry.id]) {
          pushDrop(out, cookedMap[entry.id], count);
          continue;
        }
      }
      pushDrop(out, entry.id, count);
    }
    if (mobId === 'creeper' && opts.killedBySkeleton) {
      pushDrop(out, 'music_disc_13', 1);
    }
    if (mobId === 'sheep' && opts.sheared) {
      /* Sheared sheep drop extra wool instead of one. */
      out = out.filter(function (d) { return d.id !== 'wool'; });
      pushDrop(out, 'wool', randInt(rng, 1, 3));
    }
    return out;
  };
  V.mobExperience = function (mobId, opts) {
    opts = opts || {};
    if (opts.baby) return 0;
    var table = {
      pig: 3, cow: 3, sheep: 3, chicken: 3, zombie: 5,
      skeleton: 5, creeper: 5, spider: 5, enderman: 5,
      slime: 2, blaze: 10, ghast: 5, witch: 5, squid: 3,
      drowned: 5, husk: 5, stray: 5, wither_skeleton: 5,
      magma_cube: 2, phantom: 5, guardian: 10, shulker: 5,
      warden: 5, iron_golem: 0, villager: 0, bee: 3,
      wolf: 3, horse: 3, rabbit: 3, turtle: 3
    };
    return table[mobId] !== undefined ? table[mobId] : 3;
  };

  /* ============================================================
   * Creative palette & tooltips
   * ============================================================ */

  V.CREATIVE_CATEGORIES = [
    { id: 'building', zh: '建築方塊' },
    { id: 'nature', zh: '自然方塊' },
    { id: 'functional', zh: '功能方塊' },
    { id: 'redstone', zh: '紅石' },
    { id: 'decoration', zh: '裝飾方塊' },
    { id: 'tools', zh: '工具' },
    { id: 'combat', zh: '戰鬥' },
    { id: 'food', zh: '食物' },
    { id: 'material', zh: '材料' },
    { id: 'spawn_egg', zh: '生怪蛋' },
    { id: 'misc', zh: '雜項' }
  ];
  V.creativePalette = function (category) {
    return V.ITEM_LIST.filter(function (it) {
      if (category && it.category !== category) return false;
      return it.id !== 'air';
    });
  };
  V.tooltipLines = function (stack) {
    if (!stack) return [];
    var def = V.getItem(stack.id);
    if (!def) return [String(stack.id)];
    var lines = [stack.name || def.zh];
    if (def.rarity !== 'common') {
      lines.push(V.RARITY_ZH[def.rarity] || def.rarity);
    }
    if (def.kind === 'block') {
      var blk = resolveBlock(def.blockId !== undefined ?
        def.blockId : V.blockId(def.placesBlock || ''));
      if (blk) {
        lines.push('硬度 ' + (blk.hardness < 0 ? '不可破壞' : blk.hardness));
        if (blk.tool) lines.push('適合工具：' + V.requiredToolZh(blk.id));
        if (blk.light) lines.push('光照 ' + blk.light);
        if (blk.flammable) lines.push('可燃');
      }
    }
    if (def.toolKind) {
      lines.push('挖掘速度 ' + (def.speed || 1));
      lines.push('攻擊傷害 ' + (def.damage || 1));
      lines.push('攻擊速度 ' + (def.attackSpeed || 1.6));
    }
    if (def.kind === 'weapon' && !def.toolKind) {
      lines.push('攻擊傷害 ' + (def.damage || 1));
    }
    if (def.kind === 'armor') {
      lines.push('盔甲值 +' + def.defense);
      if (def.toughness) lines.push('盔甲韌性 +' + def.toughness);
    }
    var food = V.FOODS[def.id];
    if (food && food.edible) {
      lines.push('恢復飢餓 ' + food.hunger);
      lines.push('飽食度 ' + food.saturation);
    }
    if (V.fuelTime(def.id)) {
      lines.push('燃料時間 ' + (V.fuelTime(def.id) / 20) + ' 秒');
    }
    if (stack.enchantments) {
      var keys = Object.keys(stack.enchantments);
      for (var i = 0; i < keys.length; i++) {
        lines.push(V.enchantmentZh(keys[i], stack.enchantments[keys[i]]));
      }
    }
    if (def.durability) {
      var current = stack.durability !== undefined ?
        stack.durability : def.durability;
      lines.push('耐久度 ' + current + ' / ' + def.durability);
    }
    if (def.creativeOnly) lines.push('僅創造模式');
    return lines;
  };

  /* ============================================================
   * Registry validation & statistics
   * ============================================================ */

  V.validateRegistry = function () {
    var problems = [];
    var seenNames = {};
    var i, b, def;
    if (!V.BLOCKS.length) problems.push('no blocks registered');
    for (i = 0; i < V.BLOCKS.length; i++) {
      b = V.BLOCKS[i];
      if (b.id !== i) {
        problems.push('block id not contiguous at index ' + i +
          ': ' + b.name + ' has id ' + b.id);
      }
      if (seenNames[b.name]) problems.push('duplicate block name ' + b.name);
      seenNames[b.name] = true;
      if (!b.zh) problems.push('block ' + b.name + ' missing zh name');
      if (b.light < 0 || b.light > 15) {
        problems.push('block ' + b.name + ' light out of range');
      }
      if (b.lightOpacity < 0 || b.lightOpacity > 15) {
        problems.push('block ' + b.name + ' opacity out of range');
      }
      var renders = ['cube', 'cross', 'torch', 'wire', 'door', 'slab',
        'stairs', 'fence', 'liquid', 'crop', 'rail', 'plate', 'lever',
        'button', 'repeater', 'bed', 'sign', 'ladder'];
      if (renders.indexOf(b.renderType) === -1) {
        problems.push('block ' + b.name + ' bad renderType ' + b.renderType);
      }
      var sounds = ['stone', 'wood', 'dirt', 'grass', 'sand', 'glass',
        'wool', 'metal', 'liquid'];
      if (sounds.indexOf(b.sound) === -1) {
        problems.push('block ' + b.name + ' bad sound ' + b.sound);
      }
      if (b.tool !== null &&
          ['pickaxe', 'axe', 'shovel', 'hoe', 'sword', 'shears']
            .indexOf(b.tool) === -1) {
        problems.push('block ' + b.name + ' bad tool ' + b.tool);
      }
      if (!b.textures || !b.textures.top || !b.textures.side ||
          !b.textures.bottom) {
        problems.push('block ' + b.name + ' missing textures');
      } else {
        var texNames = [b.textures.top, b.textures.side, b.textures.bottom];
        for (var t = 0; t < texNames.length; t++) {
          if (!V.TEXTURES[texNames[t]]) {
            problems.push('block ' + b.name +
              ' texture not registered: ' + texNames[t]);
          }
        }
      }
      if (typeof b.color !== 'number') {
        problems.push('block ' + b.name + ' missing minimap colour');
      }
      /* Drops must reference real items. */
      var spec = b.drops;
      if (typeof spec === 'string' && !V.ITEMS[spec]) {
        problems.push('block ' + b.name + ' drops unknown item ' + spec);
      }
      if (spec && typeof spec === 'object') {
        if (spec.item && !V.ITEMS[spec.item]) {
          problems.push('block ' + b.name +
            ' drops unknown item ' + spec.item);
        }
        if (spec.fallback && !V.ITEMS[spec.fallback]) {
          problems.push('block ' + b.name +
            ' drop fallback unknown ' + spec.fallback);
        }
        if (spec.bonus) {
          for (var bo = 0; bo < spec.bonus.length; bo++) {
            if (!V.ITEMS[spec.bonus[bo].item]) {
              problems.push('block ' + b.name +
                ' bonus drop unknown ' + spec.bonus[bo].item);
            }
          }
        }
      }
      if (!V.ITEMS[b.name]) {
        problems.push('block ' + b.name + ' has no block item');
      }
    }
    var seenItems = {};
    for (i = 0; i < V.ITEM_LIST.length; i++) {
      def = V.ITEM_LIST[i];
      if (seenItems[def.id]) problems.push('duplicate item ' + def.id);
      seenItems[def.id] = true;
      if (!def.zh) problems.push('item ' + def.id + ' missing zh name');
      if (!def.kind) problems.push('item ' + def.id + ' missing kind');
      if (!(def.maxStack >= 1 && def.maxStack <= 64)) {
        problems.push('item ' + def.id + ' bad maxStack ' + def.maxStack);
      }
      if (def.placesBlock && V.blockId(def.placesBlock) < 0) {
        problems.push('item ' + def.id +
          ' places unknown block ' + def.placesBlock);
      }
      if (def.repairMaterial && !V.ITEMS[def.repairMaterial]) {
        problems.push('item ' + def.id +
          ' repair material unknown ' + def.repairMaterial);
      }
    }
    var foodIds = Object.keys(V.FOODS);
    for (i = 0; i < foodIds.length; i++) {
      var food = V.FOODS[foodIds[i]];
      if (!V.ITEMS[food.id]) {
        problems.push('food ' + food.id + ' has no item');
      }
      if (food.returns && !V.ITEMS[food.returns]) {
        problems.push('food ' + food.id +
          ' returns unknown item ' + food.returns);
      }
      for (var e = 0; e < food.effects.length; e++) {
        if (!V.EFFECTS[food.effects[e].id]) {
          problems.push('food ' + food.id +
            ' unknown effect ' + food.effects[e].id);
        }
      }
    }
    var tableNames = Object.keys(V.LOOT_TABLES);
    for (i = 0; i < tableNames.length; i++) {
      var entries = V.LOOT_TABLES[tableNames[i]];
      for (var li = 0; li < entries.length; li++) {
        if (!V.ITEMS[entries[li].id]) {
          problems.push('loot table ' + tableNames[i] +
            ' unknown item ' + entries[li].id);
        }
      }
    }
    var mobNames = Object.keys(V.MOB_DROPS);
    for (i = 0; i < mobNames.length; i++) {
      var drops = V.MOB_DROPS[mobNames[i]];
      for (var mi = 0; mi < drops.length; mi++) {
        if (!V.ITEMS[drops[mi].id]) {
          problems.push('mob ' + mobNames[i] +
            ' drops unknown item ' + drops[mi].id);
        }
      }
    }
    if (V.BLOCKS.length < 120) {
      problems.push('expected at least 120 blocks, got ' + V.BLOCKS.length);
    }
    if (V.NON_BLOCK_ITEM_COUNT < 120) {
      problems.push('expected at least 120 non-block items, got ' +
        V.NON_BLOCK_ITEM_COUNT);
    }
    return problems;
  };

  V.registryStats = function () {
    var byKind = {};
    var byCategory = {};
    var i;
    for (i = 0; i < V.ITEM_LIST.length; i++) {
      var it = V.ITEM_LIST[i];
      byKind[it.kind] = (byKind[it.kind] || 0) + 1;
      byCategory[it.category] = (byCategory[it.category] || 0) + 1;
    }
    var byRender = {};
    var lightSources = 0;
    var flammable = 0;
    for (i = 0; i < V.BLOCKS.length; i++) {
      var b = V.BLOCKS[i];
      byRender[b.renderType] = (byRender[b.renderType] || 0) + 1;
      if (b.light > 0) lightSources++;
      if (b.flammable) flammable++;
    }
    return {
      blocks: V.BLOCKS.length,
      items: V.ITEM_LIST.length,
      nonBlockItems: V.NON_BLOCK_ITEM_COUNT,
      foods: Object.keys(V.FOODS).length,
      tools: Object.keys(V.TOOLS).length,
      armorPieces: Object.keys(V.ARMOR).length,
      textures: Object.keys(V.TEXTURES).length,
      effects: Object.keys(V.EFFECTS).length,
      enchantments: Object.keys(V.ENCHANTMENTS).length,
      lightSources: lightSources,
      flammableBlocks: flammable,
      itemsByKind: byKind,
      itemsByCategory: byCategory,
      blocksByRenderType: byRender
    };
  };

  /* Refresh derived counts now that late registrations (loot
   * table fill-ins) have run. */
  V.ITEM_COUNT = V.ITEM_LIST.length;
  V.NON_BLOCK_ITEM_COUNT = V.ITEM_LIST.filter(function (it) {
    return it.kind !== 'block';
  }).length;
  V.TEXTURE_COUNT = Object.keys(V.TEXTURES).length;
})();
