/* WhiskyBoss Everything — Voxelcraft crafting / inventory / furnace module.
 * Load order: voxel-blocks, voxel-gen, voxel-world, voxel-physics,
 * voxel-craft (this file), voxel-redstone, voxel-mobs, voxel-player,
 * voxel-render, voxel-ui.
 *
 * Shared contract:
 *   stack      = { id, count, durability?, enchants?, name?, potion?, meta? }
 *   inventory  = { slots: Array(36) stack|null (0-8 hotbar, 9-35 main),
 *                  armor: {helmet,chestplate,leggings,boots},
 *                  offhand: stack|null, selected: 0..8 }
 *   grid       = Array(4) (2x2) or Array(9) (3x3) of stack|null
 * Item ids come from V.ITEMS (voxel-blocks). Block items use the block
 * name as their id; tools look like 'iron_pickaxe'; materials look like
 * 'iron_ingot', 'stick', 'diamond'. When V.ITEMS is absent (standalone
 * tests, or blocks module not loaded yet) a full fallback catalogue is
 * built here so every function below still works. When V.ITEMS exists,
 * only ids it does not already define are added, never overwritten.
 * All player-facing strings are zh-TW. No DOM access: pure logic.
 */
(function () {
  'use strict';
  var KOS = globalThis.KOS || (globalThis.KOS = {});
  var V = KOS.voxel || (KOS.voxel = {});

  /* ------------------------------------------------------------------ *
   * Small generic helpers (kept local; other voxel modules may have
   * their own copies, this file must stand alone).
   * ------------------------------------------------------------------ */

  function isObj(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }
  function isArr(x) { return Array.isArray(x); }
  function clamp(n, lo, hi) { return n < lo ? lo : (n > hi ? hi : n); }
  function clampInt(n, lo, hi) { return clamp(Math.floor(Number(n) || 0), lo, hi); }
  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  function deepClone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      var out = new Array(value.length);
      for (var i = 0; i < value.length; i++) out[i] = deepClone(value[i]);
      return out;
    }
    var copy = {};
    for (var k in value) {
      if (hasOwn(value, k)) copy[k] = deepClone(value[k]);
    }
    return copy;
  }

  /* Deterministic RNG (mulberry32) so loot / trades / enchanting offers
   * are reproducible in tests when a seed is supplied. Accepts a number
   * seed, a function (used as-is), or nothing (Math.random). */
  function makeRng(seed) {
    if (typeof seed === 'function') return seed;
    if (typeof seed !== 'number' || !isFinite(seed)) return Math.random;
    var state = (Math.floor(seed) >>> 0) || 0x9e3779b9;
    return function () {
      state = (state + 0x6d2b79f5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  V.makeRng = makeRng;

  function randInt(rng, lo, hi) {
    if (hi < lo) { var tmp = lo; lo = hi; hi = tmp; }
    return lo + Math.floor(rng() * (hi - lo + 1));
  }

  function pickWeighted(entries, rng) {
    var total = 0;
    var i;
    for (i = 0; i < entries.length; i++) total += Math.max(0, entries[i].weight || 0);
    if (total <= 0) return null;
    var roll = rng() * total;
    for (i = 0; i < entries.length; i++) {
      roll -= Math.max(0, entries[i].weight || 0);
      if (roll < 0) return entries[i];
    }
    return entries[entries.length - 1];
  }

  function shuffle(list, rng) {
    var out = list.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = out[i]; out[i] = out[j]; out[j] = t;
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   * Vocabulary shared by the fallback catalogue and the recipe builder.
   * ------------------------------------------------------------------ */

  var WOODS = [
    { id: 'oak', zh: '橡木' },
    { id: 'spruce', zh: '雲杉木' },
    { id: 'birch', zh: '樺木' },
    { id: 'jungle', zh: '叢林木' },
    { id: 'acacia', zh: '相思木' },
    { id: 'dark_oak', zh: '黑橡木' },
    { id: 'mangrove', zh: '紅樹林木' },
    { id: 'cherry', zh: '櫻花木' }
  ];
  V.WOODS = WOODS;

  var COLORS = [
    { id: 'white', zh: '白色', dye: 'white_dye' },
    { id: 'orange', zh: '橙色', dye: 'orange_dye' },
    { id: 'magenta', zh: '洋紅色', dye: 'magenta_dye' },
    { id: 'light_blue', zh: '淺藍色', dye: 'light_blue_dye' },
    { id: 'yellow', zh: '黃色', dye: 'yellow_dye' },
    { id: 'lime', zh: '淺綠色', dye: 'lime_dye' },
    { id: 'pink', zh: '粉紅色', dye: 'pink_dye' },
    { id: 'gray', zh: '灰色', dye: 'gray_dye' },
    { id: 'light_gray', zh: '淺灰色', dye: 'light_gray_dye' },
    { id: 'cyan', zh: '青色', dye: 'cyan_dye' },
    { id: 'purple', zh: '紫色', dye: 'purple_dye' },
    { id: 'blue', zh: '藍色', dye: 'blue_dye' },
    { id: 'brown', zh: '棕色', dye: 'brown_dye' },
    { id: 'green', zh: '綠色', dye: 'green_dye' },
    { id: 'red', zh: '紅色', dye: 'red_dye' },
    { id: 'black', zh: '黑色', dye: 'black_dye' }
  ];
  V.COLORS = COLORS;

  /* Tool tiers. harvest: 0 hand/wood, 1 stone, 2 iron, 3 diamond,
   * 4 netherite. speed is the mining-speed multiplier vs bare hand. */
  var TOOL_TIERS = [
    { id: 'wooden', zh: '木', material: null, durability: 59, speed: 2, harvest: 0, damage: 0 },
    { id: 'stone', zh: '石', material: 'cobblestone', durability: 131, speed: 4, harvest: 1, damage: 1 },
    { id: 'iron', zh: '鐵', material: 'iron_ingot', durability: 250, speed: 6, harvest: 2, damage: 2 },
    { id: 'golden', zh: '金', material: 'gold_ingot', durability: 32, speed: 12, harvest: 0, damage: 0 },
    { id: 'diamond', zh: '鑽石', material: 'diamond', durability: 1561, speed: 8, harvest: 3, damage: 3 },
    { id: 'netherite', zh: '獄髓', material: 'netherite_ingot', durability: 2031, speed: 9, harvest: 4, damage: 4 }
  ];
  V.TOOL_TIERS = TOOL_TIERS;

  var TOOL_KINDS = [
    { id: 'pickaxe', zh: '鎬', baseDamage: 2, effective: ['stone', 'ore', 'metal', 'ice'] },
    { id: 'axe', zh: '斧', baseDamage: 6, effective: ['wood', 'plant'] },
    { id: 'shovel', zh: '鏟', baseDamage: 2, effective: ['dirt', 'sand', 'gravel', 'snow'] },
    { id: 'sword', zh: '劍', baseDamage: 4, effective: ['web', 'plant'] },
    { id: 'hoe', zh: '鋤', baseDamage: 1, effective: ['leaves', 'plant'] }
  ];
  V.TOOL_KINDS = TOOL_KINDS;

  var ARMOR_MATERIALS = [
    { id: 'leather', zh: '皮革', material: 'leather', points: { helmet: 1, chestplate: 3, leggings: 2, boots: 1 },
      durability: { helmet: 55, chestplate: 80, leggings: 75, boots: 65 }, toughness: 0 },
    { id: 'chainmail', zh: '鎖鏈', material: 'iron_nugget', points: { helmet: 2, chestplate: 5, leggings: 4, boots: 1 },
      durability: { helmet: 165, chestplate: 240, leggings: 225, boots: 195 }, toughness: 0 },
    { id: 'iron', zh: '鐵', material: 'iron_ingot', points: { helmet: 2, chestplate: 6, leggings: 5, boots: 2 },
      durability: { helmet: 165, chestplate: 240, leggings: 225, boots: 195 }, toughness: 0 },
    { id: 'golden', zh: '金', material: 'gold_ingot', points: { helmet: 2, chestplate: 5, leggings: 3, boots: 1 },
      durability: { helmet: 77, chestplate: 112, leggings: 105, boots: 91 }, toughness: 0 },
    { id: 'diamond', zh: '鑽石', material: 'diamond', points: { helmet: 3, chestplate: 8, leggings: 6, boots: 3 },
      durability: { helmet: 363, chestplate: 528, leggings: 495, boots: 429 }, toughness: 2 },
    { id: 'netherite', zh: '獄髓', material: 'netherite_ingot', points: { helmet: 3, chestplate: 8, leggings: 6, boots: 3 },
      durability: { helmet: 407, chestplate: 592, leggings: 555, boots: 481 }, toughness: 3 }
  ];
  V.ARMOR_MATERIALS = ARMOR_MATERIALS;

  var ARMOR_SLOTS = ['helmet', 'chestplate', 'leggings', 'boots'];
  V.ARMOR_SLOTS = ARMOR_SLOTS;
  var ARMOR_SLOT_ZH = { helmet: '頭盔', chestplate: '胸甲', leggings: '護腿', boots: '靴子' };
  V.ARMOR_SLOT_ZH = ARMOR_SLOT_ZH;

  function tierById(id) {
    for (var i = 0; i < TOOL_TIERS.length; i++) if (TOOL_TIERS[i].id === id) return TOOL_TIERS[i];
    return null;
  }
  function kindById(id) {
    for (var i = 0; i < TOOL_KINDS.length; i++) if (TOOL_KINDS[i].id === id) return TOOL_KINDS[i];
    return null;
  }
  function armorMatById(id) {
    for (var i = 0; i < ARMOR_MATERIALS.length; i++) if (ARMOR_MATERIALS[i].id === id) return ARMOR_MATERIALS[i];
    return null;
  }

  /* ------------------------------------------------------------------ *
   * Fallback item catalogue.
   * defItem only fills gaps: a real V.ITEMS from voxel-blocks wins.
   * ------------------------------------------------------------------ */

  if (!isObj(V.ITEMS)) V.ITEMS = {};
  var ITEMS = V.ITEMS;

  function defItem(id, zh, opts) {
    if (!id || ITEMS[id]) return ITEMS[id] || null;
    var def = { id: id, zh: zh || id, name: zh || id, category: 'misc', maxStack: 64 };
    if (opts) {
      for (var k in opts) if (hasOwn(opts, k)) def[k] = opts[k];
    }
    ITEMS[id] = def;
    return def;
  }

  function defBlock(id, zh, opts) {
    var o = { category: 'block', block: true };
    if (opts) for (var k in opts) if (hasOwn(opts, k)) o[k] = opts[k];
    return defItem(id, zh, o);
  }
  function defFood(id, zh, hunger, saturation, opts) {
    var o = { category: 'food', food: hunger, saturation: saturation };
    if (opts) for (var k in opts) if (hasOwn(opts, k)) o[k] = opts[k];
    return defItem(id, zh, o);
  }

  /* --- raw materials & mob drops --- */
  [
    ['stick', '木棒'], ['coal', '煤炭'], ['charcoal', '木炭'],
    ['iron_ingot', '鐵錠'], ['gold_ingot', '金錠'], ['copper_ingot', '銅錠'],
    ['iron_nugget', '鐵粒'], ['gold_nugget', '金粒'],
    ['raw_iron', '粗鐵'], ['raw_gold', '粗金'], ['raw_copper', '粗銅'],
    ['diamond', '鑽石'], ['emerald', '綠寶石'], ['lapis_lazuli', '青金石'],
    ['redstone', '紅石粉'], ['quartz', '下界石英'], ['amethyst_shard', '紫水晶碎片'],
    ['netherite_scrap', '獄髓碎片'], ['netherite_ingot', '獄髓錠'],
    ['flint', '燧石'], ['clay_ball', '黏土球'], ['brick', '紅磚'],
    ['nether_brick', '地獄磚'], ['prismarine_shard', '海磷碎片'],
    ['prismarine_crystals', '海磷晶體'], ['glowstone_dust', '螢光石粉'],
    ['gunpowder', '火藥'], ['string', '線'], ['feather', '羽毛'],
    ['leather', '皮革'], ['rabbit_hide', '兔子皮'], ['bone', '骨頭'],
    ['bone_meal', '骨粉'], ['slime_ball', '黏液球'], ['magma_cream', '岩漿球'],
    ['blaze_rod', '烈焰桿'], ['blaze_powder', '烈焰粉'],
    ['ghast_tear', '惡魂之淚'], ['ender_pearl', '終界珍珠'],
    ['eye_of_ender', '終界之眼'], ['spider_eye', '蜘蛛眼'],
    ['fermented_spider_eye', '發酵蜘蛛眼'], ['rotten_flesh', '腐肉'],
    ['ink_sac', '墨囊'], ['glow_ink_sac', '螢光墨囊'],
    ['wheat', '小麥'], ['wheat_seeds', '小麥種子'], ['sugar', '糖'],
    ['sugar_cane', '甘蔗'], ['paper', '紙'], ['book', '書'],
    ['writable_book', '書與筆'], ['written_book', '成書'],
    ['enchanted_book', '附魔書'], ['knowledge_book', '知識之書'],
    ['apple', '蘋果'], ['golden_apple', '金蘋果'],
    ['enchanted_golden_apple', '附魔金蘋果'], ['melon_slice', '西瓜片'],
    ['glistering_melon_slice', '閃爍的西瓜片'], ['pumpkin_seeds', '南瓜種子'],
    ['melon_seeds', '西瓜種子'], ['beetroot_seeds', '甜菜種子'],
    ['cocoa_beans', '可可豆'], ['sweet_berries', '甜莓果'],
    ['glow_berries', '螢光莓果'], ['nether_wart', '地獄疙瘩'],
    ['chorus_fruit', '歌萊果'], ['popped_chorus_fruit', '爆裂歌萊果'],
    ['shulker_shell', '界伏殼'], ['phantom_membrane', '夜魅皮膜'],
    ['turtle_scute', '海龜鱗甲'], ['armadillo_scute', '犰狳鱗甲'],
    ['honeycomb', '蜜脾'], ['honey_bottle', '蜂蜜瓶'],
    ['milk_bucket', '牛奶桶'], ['water_bucket', '水桶'],
    ['lava_bucket', '熔岩桶'], ['bucket', '鐵桶'],
    ['powder_snow_bucket', '細雪桶'], ['axolotl_bucket', '六角恐龍桶'],
    ['cod_bucket', '鱈魚桶'], ['salmon_bucket', '鮭魚桶'],
    ['tropical_fish_bucket', '熱帶魚桶'], ['pufferfish_bucket', '河豚桶'],
    ['tadpole_bucket', '蝌蚪桶'], ['glass_bottle', '玻璃瓶'],
    ['dragon_breath', '龍息'], ['experience_bottle', '經驗瓶'],
    ['name_tag', '命名牌'], ['saddle', '鞍'], ['lead', '拴繩'],
    ['totem_of_undying', '不死圖騰'], ['heart_of_the_sea', '海洋之心'],
    ['nautilus_shell', '鸚鵡螺殼'], ['echo_shard', '回響碎片'],
    ['disc_fragment_5', '唱片碎片'], ['music_disc_13', '音樂唱片 13'],
    ['music_disc_cat', '音樂唱片 cat'], ['music_disc_blocks', '音樂唱片 blocks'],
    ['music_disc_chirp', '音樂唱片 chirp'], ['music_disc_far', '音樂唱片 far'],
    ['music_disc_mall', '音樂唱片 mall'], ['music_disc_mellohi', '音樂唱片 mellohi'],
    ['music_disc_stal', '音樂唱片 stal'], ['music_disc_strad', '音樂唱片 strad'],
    ['music_disc_ward', '音樂唱片 ward'], ['music_disc_11', '音樂唱片 11'],
    ['music_disc_wait', '音樂唱片 wait'], ['music_disc_pigstep', '音樂唱片 Pigstep'],
    ['music_disc_otherside', '音樂唱片 otherside'], ['music_disc_5', '音樂唱片 5'],
    ['music_disc_relic', '音樂唱片 Relic'], ['music_disc_creator', '音樂唱片 Creator'],
    ['music_disc_precipice', '音樂唱片 Precipice'],
    ['goat_horn', '山羊角'], ['trial_key', '試煉鑰匙'],
    ['ominous_trial_key', '不祥試煉鑰匙'], ['breeze_rod', '旋風桿'],
    ['wind_charge', '風彈'], ['heavy_core', '沉重核心'],
    ['ominous_bottle', '不祥之瓶'], ['wheat_seeds', '小麥種子'],
    ['torchflower_seeds', '火把花種子'], ['pitcher_pod', '瓶子草莢果'],
    ['sniffer_egg', '嗅探獸蛋'], ['kelp', '海帶'], ['dried_kelp', '乾海帶'],
    ['seagrass', '海草'], ['sea_pickle', '海鞘'], ['bamboo', '竹子'],
    ['cactus', '仙人掌'], ['vine', '藤蔓'], ['lily_pad', '睡蓮'],
    ['moss_block', '苔蘚方塊'], ['moss_carpet', '苔蘚地毯'],
    ['hanging_roots', '垂根'], ['big_dripleaf', '大型垂滴葉'],
    ['small_dripleaf', '小型垂滴葉'], ['spore_blossom', '孢子花'],
    ['azalea', '杜鵑叢'], ['flowering_azalea', '盛開的杜鵑叢'],
    ['pointed_dripstone', '滴水石錐'], ['glow_lichen', '發光地衣'],
    ['sculk_sensor', '幽匿感測器'], ['sculk_shrieker', '幽匿尖嘯體'],
    ['sculk_catalyst', '幽匿催化體'], ['sculk_vein', '幽匿脈絡'],
    ['frogspawn', '青蛙卵'], ['ochre_froglight', '赭黃蛙光體'],
    ['verdant_froglight', '青翠蛙光體'], ['pearlescent_froglight', '珠光蛙光體']
  ].forEach(function (pair) { defItem(pair[0], pair[1], { category: 'material' }); });

  /* stack-size exceptions: 16 and 1 */
  ['egg', 'snowball', 'ender_pearl', 'honey_bottle', 'sign', 'oak_sign',
   'spruce_sign', 'birch_sign', 'jungle_sign', 'acacia_sign',
   'dark_oak_sign', 'mangrove_sign', 'cherry_sign', 'armor_stand',
   'banner', 'white_banner'].forEach(function (id) {
    if (ITEMS[id]) ITEMS[id].maxStack = ITEMS[id].maxStack === 64 ? 16 : ITEMS[id].maxStack;
  });
  defItem('egg', '雞蛋', { category: 'material', maxStack: 16 });
  defItem('snowball', '雪球', { category: 'material', maxStack: 16 });
  defItem('armor_stand', '盔甲座', { category: 'misc', maxStack: 16 });
  if (ITEMS.ender_pearl) ITEMS.ender_pearl.maxStack = 16;
  if (ITEMS.honey_bottle) ITEMS.honey_bottle.maxStack = 16;
  ['bucket', 'water_bucket', 'lava_bucket', 'milk_bucket',
   'powder_snow_bucket', 'axolotl_bucket', 'cod_bucket', 'salmon_bucket',
   'tropical_fish_bucket', 'pufferfish_bucket', 'tadpole_bucket',
   'saddle', 'totem_of_undying', 'written_book', 'writable_book',
   'enchanted_book', 'knowledge_book', 'goat_horn', 'sniffer_egg',
   'ominous_bottle', 'heavy_core'].forEach(function (id) {
    if (ITEMS[id]) ITEMS[id].maxStack = 1;
  });

  /* --- food --- */
  defFood('bread', '麵包', 5, 6);
  defFood('cookie', '餅乾', 2, 0.4);
  defFood('cake', '蛋糕', 0, 0, { category: 'block', block: true });
  defFood('pumpkin_pie', '南瓜派', 8, 4.8);
  defFood('mushroom_stew', '蘑菇湯', 6, 7.2, { maxStack: 1, returns: 'bowl' });
  defFood('beetroot_soup', '甜菜湯', 6, 7.2, { maxStack: 1, returns: 'bowl' });
  defFood('rabbit_stew', '兔肉湯', 10, 12, { maxStack: 1, returns: 'bowl' });
  defFood('suspicious_stew', '迷之燉菜', 6, 7.2, { maxStack: 1, returns: 'bowl' });
  defFood('baked_potato', '烤馬鈴薯', 5, 6);
  defFood('potato', '馬鈴薯', 1, 0.6);
  defFood('poisonous_potato', '毒馬鈴薯', 2, 1.2);
  defFood('carrot', '胡蘿蔔', 3, 3.6);
  defFood('golden_carrot', '金胡蘿蔔', 6, 14.4);
  defFood('beetroot', '甜菜根', 1, 1.2);
  defFood('dried_kelp', '乾海帶', 1, 0.6);
  defFood('sweet_berries', '甜莓果', 2, 0.4);
  defFood('glow_berries', '螢光莓果', 2, 0.4);
  defFood('apple', '蘋果', 4, 2.4);
  defFood('golden_apple', '金蘋果', 4, 9.6);
  defFood('enchanted_golden_apple', '附魔金蘋果', 4, 9.6);
  defFood('melon_slice', '西瓜片', 2, 1.2);
  defFood('chorus_fruit', '歌萊果', 4, 2.4);
  defFood('honey_bottle', '蜂蜜瓶', 6, 1.2, { maxStack: 16, returns: 'glass_bottle' });
  [
    ['porkchop', '生豬排', 3, 1.8], ['cooked_porkchop', '熟豬排', 8, 12.8],
    ['beef', '生牛肉', 3, 1.8], ['cooked_beef', '牛排', 8, 12.8],
    ['chicken', '生雞肉', 2, 1.2], ['cooked_chicken', '烤雞肉', 6, 7.2],
    ['mutton', '生羊肉', 2, 1.2], ['cooked_mutton', '烤羊肉', 6, 9.6],
    ['rabbit', '生兔肉', 3, 1.8], ['cooked_rabbit', '烤兔肉', 5, 6],
    ['cod', '生鱈魚', 2, 0.4], ['cooked_cod', '烤鱈魚', 5, 6],
    ['salmon', '生鮭魚', 2, 0.4], ['cooked_salmon', '烤鮭魚', 6, 9.6],
    ['tropical_fish', '熱帶魚', 1, 0.2], ['pufferfish', '河豚', 1, 0.2],
    ['rotten_flesh', '腐肉', 4, 0.8], ['spider_eye', '蜘蛛眼', 2, 3.2]
  ].forEach(function (row) { defFood(row[0], row[1], row[2], row[3]); });

  /* --- terrain & building blocks --- */
  [
    ['stone', '石頭'], ['cobblestone', '鵝卵石'], ['mossy_cobblestone', '苔石'],
    ['smooth_stone', '平滑石頭'], ['stone_bricks', '石磚'],
    ['mossy_stone_bricks', '苔石磚'], ['cracked_stone_bricks', '裂紋石磚'],
    ['chiseled_stone_bricks', '浮雕石磚'], ['granite', '花崗岩'],
    ['polished_granite', '磨製花崗岩'], ['diorite', '閃長岩'],
    ['polished_diorite', '磨製閃長岩'], ['andesite', '安山岩'],
    ['polished_andesite', '磨製安山岩'], ['deepslate', '深板岩'],
    ['cobbled_deepslate', '深板岩鵝卵石'], ['polished_deepslate', '磨製深板岩'],
    ['deepslate_bricks', '深板岩磚'], ['deepslate_tiles', '深板岩瓦'],
    ['cracked_deepslate_bricks', '裂紋深板岩磚'],
    ['cracked_deepslate_tiles', '裂紋深板岩瓦'],
    ['chiseled_deepslate', '浮雕深板岩'], ['tuff', '凝灰岩'],
    ['polished_tuff', '磨製凝灰岩'], ['tuff_bricks', '凝灰岩磚'],
    ['chiseled_tuff', '浮雕凝灰岩'], ['chiseled_tuff_bricks', '浮雕凝灰岩磚'],
    ['calcite', '方解石'], ['dripstone_block', '滴水石塊'],
    ['dirt', '泥土'], ['coarse_dirt', '砂土'], ['podzol', '灰壤'],
    ['rooted_dirt', '纏根泥土'], ['grass_block', '草方塊'],
    ['mycelium', '菌絲土'], ['mud', '泥巴'], ['packed_mud', '泥磚塊'],
    ['mud_bricks', '泥磚'], ['clay', '黏土'], ['sand', '沙'],
    ['red_sand', '紅沙'], ['gravel', '礫石'], ['sandstone', '砂岩'],
    ['smooth_sandstone', '平滑砂岩'], ['cut_sandstone', '切製砂岩'],
    ['chiseled_sandstone', '浮雕砂岩'], ['red_sandstone', '紅砂岩'],
    ['smooth_red_sandstone', '平滑紅砂岩'], ['cut_red_sandstone', '切製紅砂岩'],
    ['chiseled_red_sandstone', '浮雕紅砂岩'], ['glass', '玻璃'],
    ['glass_pane', '玻璃片'], ['tinted_glass', '遮光玻璃'],
    ['ice', '冰'], ['packed_ice', '浮冰'], ['blue_ice', '藍冰'],
    ['snow_block', '雪塊'], ['snow', '雪'], ['powder_snow', '細雪'],
    ['obsidian', '黑曜石'], ['crying_obsidian', '哭泣的黑曜石'],
    ['bedrock', '基岩'], ['netherrack', '地獄岩'], ['soul_sand', '靈魂沙'],
    ['soul_soil', '靈魂土'], ['basalt', '玄武岩'], ['smooth_basalt', '平滑玄武岩'],
    ['polished_basalt', '磨製玄武岩'], ['blackstone', '黑石'],
    ['polished_blackstone', '磨製黑石'],
    ['polished_blackstone_bricks', '磨製黑石磚'],
    ['cracked_polished_blackstone_bricks', '裂紋磨製黑石磚'],
    ['chiseled_polished_blackstone', '浮雕磨製黑石'],
    ['gilded_blackstone', '鑲金黑石'], ['end_stone', '終界石'],
    ['end_stone_bricks', '終界石磚'], ['purpur_block', '紫珀塊'],
    ['purpur_pillar', '紫珀柱'], ['prismarine', '海磷石'],
    ['prismarine_bricks', '海磷石磚'], ['dark_prismarine', '暗海磷石'],
    ['sea_lantern', '海燈籠'], ['glowstone', '螢光石'],
    ['magma_block', '岩漿塊'], ['nether_wart_block', '地獄疙瘩塊'],
    ['warped_wart_block', '扭曲疙瘩塊'], ['shroomlight', '菌光體'],
    ['crimson_stem', '緋紅菌柄'], ['warped_stem', '扭曲菌柄'],
    ['crimson_planks', '緋紅木材'], ['warped_planks', '扭曲木材'],
    ['crimson_hyphae', '緋紅菌絲體'], ['warped_hyphae', '扭曲菌絲體'],
    ['bone_block', '骨塊'], ['coal_block', '煤炭塊'], ['iron_block', '鐵塊'],
    ['gold_block', '金塊'], ['copper_block', '銅塊'],
    ['exposed_copper', '斑駁的銅塊'], ['weathered_copper', '風化的銅塊'],
    ['oxidized_copper', '氧化的銅塊'], ['cut_copper', '切製銅塊'],
    ['diamond_block', '鑽石塊'], ['emerald_block', '綠寶石塊'],
    ['lapis_block', '青金石塊'], ['redstone_block', '紅石塊'],
    ['quartz_block', '石英塊'], ['smooth_quartz', '平滑石英塊'],
    ['quartz_bricks', '石英磚'], ['quartz_pillar', '石英柱'],
    ['chiseled_quartz_block', '浮雕石英塊'], ['amethyst_block', '紫水晶塊'],
    ['budding_amethyst', '紫水晶母岩'], ['netherite_block', '獄髓塊'],
    ['raw_iron_block', '粗鐵塊'], ['raw_gold_block', '粗金塊'],
    ['raw_copper_block', '粗銅塊'], ['honey_block', '蜂蜜塊'],
    ['honeycomb_block', '蜜脾塊'], ['slime_block', '黏液塊'],
    ['bricks', '磚塊'], ['nether_bricks', '地獄磚塊'],
    ['red_nether_bricks', '紅色地獄磚塊'], ['cracked_nether_bricks', '裂紋地獄磚塊'],
    ['chiseled_nether_bricks', '浮雕地獄磚塊'], ['terracotta', '陶土'],
    ['white_terracotta', '白色陶土'], ['orange_terracotta', '橙色陶土'],
    ['magenta_terracotta', '洋紅色陶土'], ['light_blue_terracotta', '淺藍色陶土'],
    ['yellow_terracotta', '黃色陶土'], ['lime_terracotta', '淺綠色陶土'],
    ['pink_terracotta', '粉紅色陶土'], ['gray_terracotta', '灰色陶土'],
    ['light_gray_terracotta', '淺灰色陶土'], ['cyan_terracotta', '青色陶土'],
    ['purple_terracotta', '紫色陶土'], ['blue_terracotta', '藍色陶土'],
    ['brown_terracotta', '棕色陶土'], ['green_terracotta', '綠色陶土'],
    ['red_terracotta', '紅色陶土'], ['black_terracotta', '黑色陶土'],
    ['sponge', '海綿'], ['wet_sponge', '濕海綿'], ['melon', '西瓜'],
    ['pumpkin', '南瓜'], ['carved_pumpkin', '雕刻過的南瓜'],
    ['jack_o_lantern', '南瓜燈'], ['hay_block', '乾草捆'],
    ['dried_kelp_block', '乾海帶塊'], ['target', '標靶'],
    ['bookshelf', '書櫃'], ['chiseled_bookshelf', '雕紋書櫃'],
    ['crafting_table', '工作台'], ['furnace', '熔爐'],
    ['blast_furnace', '高爐'], ['smoker', '煙燻爐'],
    ['chest', '箱子'], ['trapped_chest', '陷阱箱'], ['ender_chest', '終界箱'],
    ['barrel', '木桶'], ['shulker_box', '界伏盒'], ['anvil', '鐵砧'],
    ['chipped_anvil', '輕微損壞的鐵砧'], ['damaged_anvil', '嚴重損壞的鐵砧'],
    ['enchanting_table', '附魔台'], ['brewing_stand', '釀造台'],
    ['cauldron', '鍋釜'], ['grindstone', '砂輪'], ['stonecutter', '切石機'],
    ['loom', '織布機'], ['cartography_table', '製圖台'],
    ['fletching_table', '製箭台'], ['smithing_table', '鍛造台'],
    ['composter', '堆肥桶'], ['beehive', '蜂箱'], ['bee_nest', '蜂巢'],
    ['campfire', '營火'], ['soul_campfire', '靈魂營火'],
    ['lantern', '燈籠'], ['soul_lantern', '靈魂燈籠'],
    ['torch', '火把'], ['soul_torch', '靈魂火把'],
    ['redstone_torch', '紅石火把'], ['ladder', '梯子'],
    ['scaffolding', '鷹架'], ['iron_bars', '鐵柵欄'], ['chain', '鎖鏈'],
    ['iron_door', '鐵門'], ['iron_trapdoor', '鐵地板門'],
    ['tnt', 'TNT'], ['bedrock', '基岩'], ['spawner', '生怪磚'],
    ['end_portal_frame', '終界傳送門框架'], ['dragon_egg', '龍蛋'],
    ['conduit', '海靈核心'], ['beacon', '信標'], ['respawn_anchor', '重生錨'],
    ['lodestone', '磁石'], ['candle', '蠟燭'], ['flower_pot', '花盆'],
    ['item_frame', '物品展示框'], ['glow_item_frame', '螢光物品展示框'],
    ['painting', '畫'], ['jukebox', '唱片機'], ['note_block', '音階盒'],
    ['dispenser', '發射器'], ['dropper', '投擲器'], ['hopper', '漏斗'],
    ['observer', '偵測器'], ['piston', '活塞'], ['sticky_piston', '黏性活塞'],
    ['lever', '拉桿'], ['tripwire_hook', '絆線鉤'], ['daylight_detector', '日光感測器'],
    ['redstone_lamp', '紅石燈'], ['repeater', '紅石中繼器'],
    ['comparator', '紅石比較器'], ['stone_button', '石頭按鈕'],
    ['polished_blackstone_button', '磨製黑石按鈕'],
    ['stone_pressure_plate', '石頭壓力板'],
    ['polished_blackstone_pressure_plate', '磨製黑石壓力板'],
    ['light_weighted_pressure_plate', '輕質測重壓力板'],
    ['heavy_weighted_pressure_plate', '重質測重壓力板'],
    ['rail', '鐵軌'], ['powered_rail', '動力鐵軌'],
    ['detector_rail', '感測鐵軌'], ['activator_rail', '觸發鐵軌'],
    ['minecart', '礦車'], ['chest_minecart', '箱子礦車'],
    ['furnace_minecart', '熔爐礦車'], ['tnt_minecart', 'TNT 礦車'],
    ['hopper_minecart', '漏斗礦車'], ['command_block', '指令方塊'],
    ['structure_block', '結構方塊'], ['jigsaw', '拼圖方塊'],
    ['barrier', '屏障'], ['light', '光源方塊'], ['reinforced_deepslate', '強化深板岩'],
    ['sculk', '幽匿方塊'], ['muddy_mangrove_roots', '沾泥的紅樹林根'],
    ['mangrove_roots', '紅樹林根'], ['bamboo_block', '竹塊'],
    ['stripped_bamboo_block', '去皮竹塊'], ['bamboo_planks', '竹木材'],
    ['bamboo_mosaic', '竹馬賽克'], ['cherry_leaves', '櫻花樹葉'],
    ['pink_petals', '粉紅色花瓣'], ['decorated_pot', '陶罐'],
    ['suspicious_sand', '可疑的沙'], ['suspicious_gravel', '可疑的礫石'],
    ['crafter', '合成器'], ['copper_bulb', '銅燈泡'],
    ['copper_grate', '銅格柵'], ['copper_door', '銅門'],
    ['copper_trapdoor', '銅地板門'], ['chiseled_copper', '浮雕銅塊'],
    ['tuff_stairs', '凝灰岩階梯'], ['tuff_slab', '凝灰岩半磚'],
    ['tuff_wall', '凝灰岩牆'], ['polished_tuff_stairs', '磨製凝灰岩階梯'],
    ['polished_tuff_slab', '磨製凝灰岩半磚'], ['polished_tuff_wall', '磨製凝灰岩牆'],
    ['tuff_brick_stairs', '凝灰岩磚階梯'], ['tuff_brick_slab', '凝灰岩磚半磚'],
    ['tuff_brick_wall', '凝灰岩磚牆'], ['vault', '寶庫'],
    ['trial_spawner', '試煉生怪磚'], ['ominous_vault', '不祥寶庫']
  ].forEach(function (pair) { defBlock(pair[0], pair[1]); });

  /* ores (block items; smelting / drops reference these) */
  [
    ['coal_ore', '煤礦'], ['deepslate_coal_ore', '深層煤礦'],
    ['iron_ore', '鐵礦'], ['deepslate_iron_ore', '深層鐵礦'],
    ['copper_ore', '銅礦'], ['deepslate_copper_ore', '深層銅礦'],
    ['gold_ore', '金礦'], ['deepslate_gold_ore', '深層金礦'],
    ['redstone_ore', '紅石礦'], ['deepslate_redstone_ore', '深層紅石礦'],
    ['lapis_ore', '青金石礦'], ['deepslate_lapis_ore', '深層青金石礦'],
    ['diamond_ore', '鑽石礦'], ['deepslate_diamond_ore', '深層鑽石礦'],
    ['emerald_ore', '綠寶石礦'], ['deepslate_emerald_ore', '深層綠寶石礦'],
    ['nether_gold_ore', '地獄金礦'], ['nether_quartz_ore', '地獄石英礦'],
    ['ancient_debris', '遠古遺骸'], ['gilded_blackstone', '鑲金黑石']
  ].forEach(function (pair) { defBlock(pair[0], pair[1], { ore: true }); });

  /* plants & flowers */
  [
    ['oak_sapling', '橡樹樹苗'], ['spruce_sapling', '雲杉樹苗'],
    ['birch_sapling', '樺樹樹苗'], ['jungle_sapling', '叢林樹苗'],
    ['acacia_sapling', '相思樹苗'], ['dark_oak_sapling', '黑橡樹樹苗'],
    ['mangrove_propagule', '紅樹林胎生苗'], ['cherry_sapling', '櫻花樹苗'],
    ['dandelion', '蒲公英'], ['poppy', '罌粟'], ['blue_orchid', '藍色蘭花'],
    ['allium', '紫紅球花'], ['azure_bluet', '雛草'], ['red_tulip', '紅色鬱金香'],
    ['orange_tulip', '橙色鬱金香'], ['white_tulip', '白色鬱金香'],
    ['pink_tulip', '粉紅色鬱金香'], ['oxeye_daisy', '法蘭西菊'],
    ['cornflower', '矢車菊'], ['lily_of_the_valley', '鈴蘭'],
    ['wither_rose', '凋零玫瑰'], ['sunflower', '向日葵'], ['lilac', '丁香'],
    ['rose_bush', '玫瑰叢'], ['peony', '牡丹'], ['pitcher_plant', '瓶子草'],
    ['torchflower', '火把花'], ['short_grass', '草'], ['tall_grass', '高草叢'],
    ['fern', '蕨'], ['large_fern', '大型蕨'], ['dead_bush', '枯萎的灌木'],
    ['seagrass', '海草'], ['tall_seagrass', '高海草'], ['kelp', '海帶'],
    ['brown_mushroom', '棕色蘑菇'], ['red_mushroom', '紅色蘑菇'],
    ['crimson_fungus', '緋紅蕈菇'], ['warped_fungus', '扭曲蕈菇'],
    ['crimson_roots', '緋紅菌索'], ['warped_roots', '扭曲菌索'],
    ['nether_sprouts', '地獄芽'], ['weeping_vines', '垂淚藤'],
    ['twisting_vines', '扭曲藤'], ['cave_vines', '洞穴藤蔓'],
    ['glow_berries', '螢光莓果'], ['sweet_berry_bush', '甜莓果叢'],
    ['azalea_leaves', '杜鵑樹葉'], ['flowering_azalea_leaves', '盛開的杜鵑樹葉'],
    ['oak_leaves', '橡樹樹葉'], ['spruce_leaves', '雲杉樹葉'],
    ['birch_leaves', '樺樹樹葉'], ['jungle_leaves', '叢林樹葉'],
    ['acacia_leaves', '相思樹樹葉'], ['dark_oak_leaves', '黑橡樹樹葉'],
    ['mangrove_leaves', '紅樹林樹葉'], ['cherry_leaves', '櫻花樹葉']
  ].forEach(function (pair) { defBlock(pair[0], pair[1], { category: 'plant' }); });

  /* dyes */
  COLORS.forEach(function (c) {
    defItem(c.dye, c.zh + '染料', { category: 'material', dyeColor: c.id });
  });
  defItem('cocoa_beans', '可可豆', { category: 'material' });

  /* wood families: log / wood / stripped / planks / stairs / slab /
   * fence / fence_gate / door / trapdoor / button / pressure_plate /
   * sign / hanging_sign / boat / chest_boat */
  WOODS.forEach(function (w) {
    defBlock(w.id + '_log', w.zh + '原木', { log: true, wood: w.id });
    defBlock(w.id + '_wood', w.zh + '木塊', { log: true, wood: w.id });
    defBlock('stripped_' + w.id + '_log', '去皮' + w.zh + '原木', { log: true, wood: w.id });
    defBlock('stripped_' + w.id + '_wood', '去皮' + w.zh + '木塊', { log: true, wood: w.id });
    defBlock(w.id + '_planks', w.zh + '木材', { planks: true, wood: w.id });
    defBlock(w.id + '_stairs', w.zh + '階梯', { wood: w.id });
    defBlock(w.id + '_slab', w.zh + '半磚', { wood: w.id });
    defBlock(w.id + '_fence', w.zh + '柵欄', { wood: w.id });
    defBlock(w.id + '_fence_gate', w.zh + '柵欄門', { wood: w.id });
    defBlock(w.id + '_door', w.zh + '門', { wood: w.id });
    defBlock(w.id + '_trapdoor', w.zh + '地板門', { wood: w.id });
    defBlock(w.id + '_button', w.zh + '按鈕', { wood: w.id, redstone: true });
    defBlock(w.id + '_pressure_plate', w.zh + '壓力板', { wood: w.id, redstone: true });
    defItem(w.id + '_sign', w.zh + '告示牌', { category: 'block', block: true, wood: w.id, maxStack: 16 });
    defItem(w.id + '_hanging_sign', w.zh + '懸掛式告示牌', { category: 'block', block: true, wood: w.id, maxStack: 16 });
    defItem(w.id + '_boat', w.zh + '船', { category: 'transport', wood: w.id, maxStack: 1 });
    defItem(w.id + '_chest_boat', w.zh + '運輸船', { category: 'transport', wood: w.id, maxStack: 1 });
  });
  defBlock('bamboo_planks', '竹木材', { planks: true, wood: 'bamboo' });
  defBlock('crimson_planks', '緋紅木材', { planks: true, wood: 'crimson' });
  defBlock('warped_planks', '扭曲木材', { planks: true, wood: 'warped' });
  ['crimson', 'warped'].forEach(function (id) {
    var zh = id === 'crimson' ? '緋紅' : '扭曲';
    defBlock(id + '_stairs', zh + '階梯', { wood: id });
    defBlock(id + '_slab', zh + '半磚', { wood: id });
    defBlock(id + '_fence', zh + '柵欄', { wood: id });
    defBlock(id + '_fence_gate', zh + '柵欄門', { wood: id });
    defBlock(id + '_door', zh + '門', { wood: id });
    defBlock(id + '_trapdoor', zh + '地板門', { wood: id });
    defBlock(id + '_button', zh + '按鈕', { wood: id, redstone: true });
    defBlock(id + '_pressure_plate', zh + '壓力板', { wood: id, redstone: true });
    defItem(id + '_sign', zh + '告示牌', { category: 'block', block: true, wood: id, maxStack: 16 });
    defItem(id + '_hanging_sign', zh + '懸掛式告示牌', { category: 'block', block: true, wood: id, maxStack: 16 });
  });

  /* coloured families */
  COLORS.forEach(function (c) {
    defBlock(c.id + '_wool', c.zh + '羊毛', { color: c.id });
    defBlock(c.id + '_carpet', c.zh + '地毯', { color: c.id });
    defBlock(c.id + '_bed', c.zh + '床', { color: c.id, maxStack: 1 });
    defBlock(c.id + '_stained_glass', c.zh + '染色玻璃', { color: c.id });
    defBlock(c.id + '_stained_glass_pane', c.zh + '染色玻璃片', { color: c.id });
    defBlock(c.id + '_concrete', c.zh + '混凝土', { color: c.id });
    defBlock(c.id + '_concrete_powder', c.zh + '混凝土粉末', { color: c.id });
    defBlock(c.id + '_glazed_terracotta', c.zh + '釉陶', { color: c.id });
    defBlock(c.id + '_shulker_box', c.zh + '界伏盒', { color: c.id, maxStack: 1 });
    defItem(c.id + '_banner', c.zh + '旗幟', { category: 'block', block: true, color: c.id, maxStack: 16 });
    defBlock(c.id + '_candle', c.zh + '蠟燭', { color: c.id });
  });
  defBlock('white_wool', '白色羊毛', { color: 'white' });

  /* stone-ish stairs / slabs / walls generated from base blocks */
  [
    ['cobblestone', '鵝卵石'], ['mossy_cobblestone', '苔石'],
    ['stone', '石頭'], ['smooth_stone', '平滑石頭'],
    ['stone_brick', '石磚'], ['mossy_stone_brick', '苔石磚'],
    ['granite', '花崗岩'], ['polished_granite', '磨製花崗岩'],
    ['diorite', '閃長岩'], ['polished_diorite', '磨製閃長岩'],
    ['andesite', '安山岩'], ['polished_andesite', '磨製安山岩'],
    ['cobbled_deepslate', '深板岩鵝卵石'], ['polished_deepslate', '磨製深板岩'],
    ['deepslate_brick', '深板岩磚'], ['deepslate_tile', '深板岩瓦'],
    ['brick', '紅磚'], ['mud_brick', '泥磚'], ['sandstone', '砂岩'],
    ['smooth_sandstone', '平滑砂岩'], ['cut_sandstone', '切製砂岩'],
    ['red_sandstone', '紅砂岩'], ['smooth_red_sandstone', '平滑紅砂岩'],
    ['cut_red_sandstone', '切製紅砂岩'], ['nether_brick', '地獄磚'],
    ['red_nether_brick', '紅色地獄磚'], ['blackstone', '黑石'],
    ['polished_blackstone', '磨製黑石'],
    ['polished_blackstone_brick', '磨製黑石磚'],
    ['end_stone_brick', '終界石磚'], ['prismarine', '海磷石'],
    ['prismarine_brick', '海磷石磚'], ['dark_prismarine', '暗海磷石'],
    ['quartz', '石英'], ['smooth_quartz', '平滑石英'],
    ['purpur', '紫珀'], ['cut_copper', '切製銅'],
    ['exposed_cut_copper', '斑駁的切製銅'],
    ['weathered_cut_copper', '風化的切製銅'],
    ['oxidized_cut_copper', '氧化的切製銅']
  ].forEach(function (pair) {
    defBlock(pair[0] + '_stairs', pair[1] + '階梯');
    defBlock(pair[0] + '_slab', pair[1] + '半磚');
    defBlock(pair[0] + '_wall', pair[1] + '牆');
  });
  /* pluralised base names that differ from the stair prefix */
  defBlock('stone_bricks', '石磚'); defBlock('mossy_stone_bricks', '苔石磚');
  defBlock('deepslate_bricks', '深板岩磚'); defBlock('deepslate_tiles', '深板岩瓦');
  defBlock('mud_bricks', '泥磚'); defBlock('bricks', '磚塊');
  defBlock('nether_bricks', '地獄磚塊'); defBlock('red_nether_bricks', '紅色地獄磚塊');
  defBlock('polished_blackstone_bricks', '磨製黑石磚');
  defBlock('end_stone_bricks', '終界石磚'); defBlock('prismarine_bricks', '海磷石磚');
  defBlock('quartz_block', '石英塊'); defBlock('purpur_block', '紫珀塊');

  /* tools, weapons, armour */
  TOOL_TIERS.forEach(function (tier) {
    TOOL_KINDS.forEach(function (kind) {
      defItem(tier.id + '_' + kind.id, tier.zh + kind.zh, {
        category: kind.id === 'sword' ? 'weapon' : 'tool',
        tool: kind.id, tier: tier.id, maxStack: 1,
        durability: tier.durability, maxDurability: tier.durability,
        miningSpeed: tier.speed, harvestLevel: tier.harvest,
        attackDamage: kind.baseDamage + tier.damage,
        effective: kind.effective.slice()
      });
    });
  });
  ARMOR_MATERIALS.forEach(function (mat) {
    ARMOR_SLOTS.forEach(function (slot) {
      defItem(mat.id + '_' + slot, mat.zh + ARMOR_SLOT_ZH[slot], {
        category: 'armor', armorSlot: slot, armorMaterial: mat.id,
        armorPoints: mat.points[slot], toughness: mat.toughness,
        maxStack: 1, durability: mat.durability[slot],
        maxDurability: mat.durability[slot]
      });
    });
  });
  defItem('turtle_helmet', '海龜殼', {
    category: 'armor', armorSlot: 'helmet', armorMaterial: 'turtle',
    armorPoints: 2, toughness: 0, maxStack: 1,
    durability: 275, maxDurability: 275
  });
  defItem('elytra', '鞘翅', {
    category: 'armor', armorSlot: 'chestplate', armorMaterial: 'elytra',
    armorPoints: 0, toughness: 0, maxStack: 1,
    durability: 432, maxDurability: 432
  });
  defItem('carved_pumpkin', '雕刻過的南瓜', {
    category: 'block', block: true, armorSlot: 'helmet', maxStack: 64
  });
  defItem('shield', '盾牌', {
    category: 'weapon', maxStack: 1, durability: 336, maxDurability: 336
  });
  defItem('bow', '弓', {
    category: 'weapon', maxStack: 1, durability: 384, maxDurability: 384,
    attackDamage: 0, ranged: true
  });
  defItem('crossbow', '弩', {
    category: 'weapon', maxStack: 1, durability: 465, maxDurability: 465,
    ranged: true
  });
  defItem('trident', '三叉戟', {
    category: 'weapon', maxStack: 1, durability: 250, maxDurability: 250,
    attackDamage: 9, ranged: true
  });
  defItem('mace', '重錘', {
    category: 'weapon', maxStack: 1, durability: 500, maxDurability: 500,
    attackDamage: 6
  });
  defItem('arrow', '箭矢', { category: 'weapon' });
  defItem('spectral_arrow', '光靈箭', { category: 'weapon' });
  defItem('tipped_arrow', '藥水箭', { category: 'weapon' });
  defItem('firework_rocket', '煙火火箭', { category: 'misc' });
  defItem('firework_star', '煙火之星', { category: 'misc' });
  defItem('fishing_rod', '釣竿', {
    category: 'tool', tool: 'fishing_rod', maxStack: 1,
    durability: 64, maxDurability: 64
  });
  defItem('carrot_on_a_stick', '胡蘿蔔釣竿', {
    category: 'tool', maxStack: 1, durability: 25, maxDurability: 25
  });
  defItem('warped_fungus_on_a_stick', '扭曲蕈菇釣竿', {
    category: 'tool', maxStack: 1, durability: 100, maxDurability: 100
  });
  defItem('shears', '剪刀', {
    category: 'tool', tool: 'shears', maxStack: 1,
    durability: 238, maxDurability: 238, effective: ['leaves', 'web', 'plant']
  });
  defItem('flint_and_steel', '打火石', {
    category: 'tool', tool: 'flint_and_steel', maxStack: 1,
    durability: 64, maxDurability: 64
  });
  defItem('brush', '刷子', {
    category: 'tool', tool: 'brush', maxStack: 1,
    durability: 64, maxDurability: 64
  });
  defItem('spyglass', '望遠鏡', { category: 'tool', maxStack: 1 });
  defItem('compass', '指南針', { category: 'tool', maxStack: 64 });
  defItem('recovery_compass', '追溯指南針', { category: 'tool', maxStack: 64 });
  defItem('clock', '時鐘', { category: 'tool', maxStack: 64 });
  defItem('map', '地圖', { category: 'tool', maxStack: 64 });
  defItem('filled_map', '已探索的地圖', { category: 'tool', maxStack: 64 });
  defItem('bowl', '碗', { category: 'misc' });
  defItem('flower_pot', '花盆', { category: 'block', block: true });
  defItem('potion', '藥水', { category: 'potion', maxStack: 1 });
  defItem('splash_potion', '飛濺藥水', { category: 'potion', maxStack: 1 });
  defItem('lingering_potion', '滯留藥水', { category: 'potion', maxStack: 1 });
  defItem('experience_bottle', '經驗瓶', { category: 'misc' });
  defItem('lead', '拴繩', { category: 'misc' });
  defItem('fire_charge', '火焰彈', { category: 'weapon' });
  defItem('snowball', '雪球', { category: 'weapon', maxStack: 16 });
  defItem('egg', '雞蛋', { category: 'material', maxStack: 16 });
  defItem('ender_pearl', '終界珍珠', { category: 'material', maxStack: 16 });
  defItem('chorus_fruit', '歌萊果', { category: 'food', food: 4, saturation: 2.4 });
  defItem('music_disc_5', '音樂唱片 5', { category: 'misc', maxStack: 1 });
  ['13', 'cat', 'blocks', 'chirp', 'far', 'mall', 'mellohi', 'stal',
   'strad', 'ward', '11', 'wait', 'pigstep', 'otherside', 'relic',
   'creator', 'precipice', 'creator_music_box'].forEach(function (n) {
    defItem('music_disc_' + n, '音樂唱片 ' + n, { category: 'misc', maxStack: 1 });
  });
  defItem('pottery_sherd', '陶器碎片', { category: 'misc' });
  ['angler', 'archer', 'arms_up', 'blade', 'brewer', 'burn', 'danger',
   'explorer', 'flow', 'friend', 'guster', 'heart', 'heartbreak', 'howl',
   'miner', 'mourner', 'plenty', 'prize', 'scrape', 'sheaf', 'shelter',
   'skull', 'snort'].forEach(function (n) {
    defItem(n + '_pottery_sherd', '陶器碎片（' + n + '）', { category: 'misc' });
  });
  ['creeper', 'skeleton', 'wither_skeleton', 'zombie', 'dragon',
   'piglin', 'player'].forEach(function (n) {
    var zhMap = { creeper: '苦力怕的頭', skeleton: '骷髏頭顱',
      wither_skeleton: '凋零骷髏頭顱', zombie: '殭屍頭顱',
      dragon: '龍首', piglin: '豬布林頭顱', player: '玩家頭顱' };
    defItem(n + '_head', zhMap[n], {
      category: 'block', block: true, armorSlot: 'helmet', maxStack: 64
    });
  });
  defItem('dragon_head', '龍首', { category: 'block', block: true, armorSlot: 'helmet' });
  defItem('wither_skeleton_skull', '凋零骷髏頭顱', {
    category: 'block', block: true, armorSlot: 'helmet'
  });
  defItem('skeleton_skull', '骷髏頭顱', {
    category: 'block', block: true, armorSlot: 'helmet'
  });
  defItem('zombie_head', '殭屍頭顱', {
    category: 'block', block: true, armorSlot: 'helmet'
  });
  defItem('creeper_head', '苦力怕的頭', {
    category: 'block', block: true, armorSlot: 'helmet'
  });
  defItem('piglin_head', '豬布林頭顱', {
    category: 'block', block: true, armorSlot: 'helmet'
  });
  defItem('player_head', '玩家頭顱', {
    category: 'block', block: true, armorSlot: 'helmet'
  });

  /* spawn eggs (creative palette completeness) */
  [
    ['allay', '悅靈'], ['armadillo', '犰狳'], ['axolotl', '六角恐龍'],
    ['bat', '蝙蝠'], ['bee', '蜜蜂'], ['blaze', '烈焰使者'],
    ['bogged', '沼骸'], ['breeze', '旋風使者'], ['camel', '駱駝'],
    ['cat', '貓'], ['cave_spider', '洞穴蜘蛛'], ['chicken', '雞'],
    ['cod', '鱈魚'], ['cow', '牛'], ['creeper', '苦力怕'],
    ['dolphin', '海豚'], ['donkey', '驢子'], ['drowned', '沉屍'],
    ['elder_guardian', '遠古守衛者'], ['enderman', '終界使者'],
    ['endermite', '終界蟎'], ['evoker', '喚魔者'], ['fox', '狐狸'],
    ['frog', '青蛙'], ['ghast', '惡魂'], ['glow_squid', '螢光魷魚'],
    ['goat', '山羊'], ['guardian', '守衛者'], ['hoglin', '豬獸'],
    ['horse', '馬'], ['husk', '屍殼'], ['iron_golem', '鐵魔像'],
    ['llama', '羊駝'], ['magma_cube', '岩漿史萊姆'], ['mooshroom', '哞菇'],
    ['mule', '騾子'], ['ocelot', '山貓'], ['panda', '熊貓'],
    ['parrot', '鸚鵡'], ['phantom', '夜魅'], ['pig', '豬'],
    ['piglin', '豬布林'], ['piglin_brute', '豬布林蠻兵'],
    ['pillager', '掠奪者'], ['polar_bear', '北極熊'], ['pufferfish', '河豚'],
    ['rabbit', '兔子'], ['ravager', '劫毀獸'], ['salmon', '鮭魚'],
    ['sheep', '綿羊'], ['shulker', '界伏蚌'], ['silverfish', '蠹魚'],
    ['skeleton', '骷髏'], ['skeleton_horse', '骷髏馬'], ['slime', '史萊姆'],
    ['sniffer', '嗅探獸'], ['snow_golem', '雪人'], ['spider', '蜘蛛'],
    ['squid', '魷魚'], ['stray', '流浪者'], ['strider', '熾足獸'],
    ['tadpole', '蝌蚪'], ['trader_llama', '商駝'], ['tropical_fish', '熱帶魚'],
    ['turtle', '海龜'], ['vex', '惱鬼'], ['villager', '村民'],
    ['vindicator', '衛道士'], ['wandering_trader', '流浪商人'],
    ['warden', '伏守者'], ['witch', '女巫'], ['wither_skeleton', '凋零骷髏'],
    ['wolf', '狼'], ['zoglin', '殭屍豬獸'], ['zombie', '殭屍'],
    ['zombie_horse', '殭屍馬'], ['zombie_villager', '殭屍村民'],
    ['zombified_piglin', '殭屍化豬布林']
  ].forEach(function (pair) {
    defItem(pair[0] + '_spawn_egg', pair[1] + '生怪蛋', { category: 'spawn_egg' });
  });

  /* If voxel-blocks supplied its own ITEMS, re-sync our local reference
   * (it is the same object) and remember whether we built the fallback. */
  V.ITEMS = ITEMS;
  V._craftFallbackItems = true;

  /* ------------------------------------------------------------------ *
   * Item definition accessors. Everything downstream goes through
   * these so a differently-shaped ITEMS table still behaves.
   * ------------------------------------------------------------------ */

  function itemDef(id) {
    if (!id) return null;
    return ITEMS[id] || null;
  }
  V.itemDef = itemDef;

  function itemExists(id) { return !!ITEMS[id]; }
  V.itemExists = itemExists;

  function itemName(id) {
    var def = itemDef(id);
    if (!def) return String(id || '');
    return def.zh || def.name || def.label || id;
  }
  V.itemName = itemName;
  V.zhName = itemName;

  function maxStackOf(id) {
    var def = itemDef(id);
    if (def && typeof def.maxStack === 'number' && def.maxStack > 0) {
      return Math.floor(def.maxStack);
    }
    if (def && (def.durability || def.maxDurability)) return 1;
    if (id === 'egg' || id === 'snowball' || id === 'ender_pearl' ||
        id === 'honey_bottle') return 16;
    if (/_sign$/.test(String(id)) || /_banner$/.test(String(id))) return 16;
    if (/_bucket$/.test(String(id)) || id === 'bucket') return 1;
    if (/_bed$/.test(String(id)) || /_boat$/.test(String(id)) ||
        /_shulker_box$/.test(String(id))) return 1;
    return 64;
  }
  V.maxStackOf = maxStackOf;

  function maxDurabilityOf(id) {
    var def = itemDef(id);
    if (!def) return 0;
    if (typeof def.maxDurability === 'number') return def.maxDurability;
    if (typeof def.durability === 'number') return def.durability;
    return 0;
  }
  V.maxDurabilityOf = maxDurabilityOf;

  function isDurable(id) { return maxDurabilityOf(id) > 0; }
  V.isDurable = isDurable;

  function categoryOf(id) {
    var def = itemDef(id);
    return def && def.category ? def.category : 'misc';
  }
  V.categoryOf = categoryOf;

  function isBlockItem(id) {
    var def = itemDef(id);
    if (def && (def.block || def.isBlock)) return true;
    if (V.BLOCKS && V.BLOCKS[id]) return true;
    return false;
  }
  V.isBlockItem = isBlockItem;

  function isTool(id) {
    var def = itemDef(id);
    return !!(def && (def.tool || def.category === 'tool'));
  }
  V.isTool = isTool;

  function isWeapon(id) {
    var def = itemDef(id);
    return !!(def && def.category === 'weapon');
  }
  V.isWeapon = isWeapon;

  function isArmor(id) {
    var def = itemDef(id);
    return !!(def && def.armorSlot);
  }
  V.isArmor = isArmor;

  function armorSlotFor(id) {
    var def = itemDef(id);
    if (def && def.armorSlot) return def.armorSlot;
    var m = /_(helmet|chestplate|leggings|boots)$/.exec(String(id || ''));
    return m ? m[1] : null;
  }
  V.armorSlotFor = armorSlotFor;

  function isFood(id) {
    var def = itemDef(id);
    return !!(def && typeof def.food === 'number' && def.food > 0);
  }
  V.isFood = isFood;

  function isPlanks(id) {
    var def = itemDef(id);
    if (def && def.planks) return true;
    return /_planks$/.test(String(id || ''));
  }
  V.isPlanks = isPlanks;

  function isLog(id) {
    var def = itemDef(id);
    if (def && def.log) return true;
    return /(_log|_stem|_hyphae)$/.test(String(id || ''));
  }
  V.isLog = isLog;

  function allItemIds() { return Object.keys(ITEMS); }
  V.allItemIds = allItemIds;

  /* Ingredient groups used by recipes ("any planks", "any wool", ...).
   * Computed from the live catalogue so blocks-module items join in. */
  function idsMatching(predicate) {
    return allItemIds().filter(predicate);
  }

  function preferredOrder(ids, preferred) {
    return ids.slice().sort(function (a, b) {
      var ia = preferred.indexOf(a);
      var ib = preferred.indexOf(b);
      if (ia >= 0 || ib >= 0) {
        if (ia < 0) return 1;
        if (ib < 0) return -1;
        return ia - ib;
      }
      return a < b ? -1 : 1;
    });
  }
  function planksIds() {
    return preferredOrder(idsMatching(isPlanks),
      WOODS.map(function (w) { return w.id + '_planks'; }));
  }
  function logIds() {
    return preferredOrder(idsMatching(isLog),
      WOODS.map(function (w) { return w.id + '_log'; }));
  }
  function woolIds() {
    return preferredOrder(
      idsMatching(function (id) { return /_wool$/.test(id); }),
      ['white_wool']);
  }
  function coalIds() { return ['coal', 'charcoal']; }
  function sandIds() { return ['sand', 'red_sand']; }
  function stoneToolMaterialIds() {
    return ['cobblestone', 'cobbled_deepslate', 'blackstone'];
  }
  V.planksIds = planksIds;
  V.logIds = logIds;
  V.woolIds = woolIds;

  /* ------------------------------------------------------------------ *
   * Stacks
   * ------------------------------------------------------------------ */

  function createStack(id, count, opts) {
    if (!id) return null;
    var n = count === undefined ? 1 : Math.floor(Number(count));
    if (!isFinite(n) || n <= 0) return null;
    var stack = { id: id, count: n };
    var maxDur = maxDurabilityOf(id);
    if (maxDur > 0) stack.durability = maxDur;
    if (opts) {
      if (typeof opts.durability === 'number') {
        stack.durability = clampInt(opts.durability, 0, maxDur || opts.durability);
      }
      if (opts.enchants) stack.enchants = deepClone(opts.enchants);
      if (opts.name) stack.name = String(opts.name);
      if (opts.potion) stack.potion = String(opts.potion);
      if (opts.effects) stack.effects = deepClone(opts.effects);
      if (opts.meta) stack.meta = deepClone(opts.meta);
      if (opts.lore) stack.lore = opts.lore.slice();
      if (opts.repairCost) stack.repairCost = opts.repairCost;
    }
    return stack;
  }
  V.createStack = createStack;
  V.stack = createStack;

  function cloneStack(stack) {
    if (!stack) return null;
    return deepClone(stack);
  }
  V.cloneStack = cloneStack;

  function isValidStack(stack) {
    return isObj(stack) && typeof stack.id === 'string' && stack.id.length > 0 &&
      typeof stack.count === 'number' && isFinite(stack.count) && stack.count > 0;
  }
  V.isValidStack = isValidStack;

  /* Two stacks may merge only when every distinguishing field matches:
   * same id, same custom name, same enchants, same potion contents.
   * Durable items never merge (maxStack 1 covers that, but a renamed
   * stack of blocks must also stay separate). */
  function enchantsEqual(a, b) {
    var ea = a || {};
    var eb = b || {};
    var ka = Object.keys(ea);
    var kb = Object.keys(eb);
    if (ka.length !== kb.length) return false;
    for (var i = 0; i < ka.length; i++) {
      if (ea[ka[i]] !== eb[ka[i]]) return false;
    }
    return true;
  }

  function canMerge(a, b) {
    if (!isValidStack(a) || !isValidStack(b)) return false;
    if (a.id !== b.id) return false;
    if ((a.name || '') !== (b.name || '')) return false;
    if ((a.potion || '') !== (b.potion || '')) return false;
    if (!enchantsEqual(a.enchants, b.enchants)) return false;
    if (maxStackOf(a.id) <= 1) return false;
    return true;
  }
  V.canMerge = canMerge;
  V.stacksCompatible = canMerge;

  function stackDisplayName(stack) {
    if (!stack) return '';
    if (stack.name) return stack.name;
    if (stack.potion && POTION_TYPES[stack.potion]) {
      return POTION_TYPES[stack.potion].zh;
    }
    return itemName(stack.id);
  }
  V.stackDisplayName = stackDisplayName;

  /* Split `amount` off a stack in place; returns the split-off stack. */
  function splitStack(stack, amount) {
    if (!isValidStack(stack)) return null;
    var n = clampInt(amount, 0, stack.count);
    if (n <= 0) return null;
    var part = cloneStack(stack);
    part.count = n;
    stack.count -= n;
    return part;
  }
  V.splitStack = splitStack;

  /* Merge src into dst in place as far as maxStack allows.
   * Returns the number actually moved. */
  function mergeInto(dst, src) {
    if (!canMerge(dst, src)) return 0;
    var room = maxStackOf(dst.id) - dst.count;
    if (room <= 0) return 0;
    var moved = Math.min(room, src.count);
    dst.count += moved;
    src.count -= moved;
    return moved;
  }
  V.mergeInto = mergeInto;

  function durabilityFraction(stack) {
    if (!stack) return 1;
    var max = maxDurabilityOf(stack.id);
    if (max <= 0) return 1;
    var cur = typeof stack.durability === 'number' ? stack.durability : max;
    return clamp(cur / max, 0, 1);
  }
  V.durabilityFraction = durabilityFraction;

  function durabilityBarColor(stack) {
    var f = durabilityFraction(stack);
    if (f > 0.5) return '#4caf50';
    if (f > 0.25) return '#ffc107';
    if (f > 0.1) return '#ff9800';
    return '#f44336';
  }
  V.durabilityBarColor = durabilityBarColor;

  /* Damage a durable stack. Returns true when it broke (durability hit
   * zero); the caller removes it from its slot. Exact amount by
   * default; pass {useUnbreaking:true, rng} for the probabilistic
   * Unbreaking behaviour. */
  function damageTool(stack, amount, opts) {
    if (!isValidStack(stack)) return false;
    var max = maxDurabilityOf(stack.id);
    if (max <= 0) return false;
    var dmg = Math.max(0, Math.floor(Number(amount) || 0));
    if (dmg === 0) return false;
    if (opts && opts.useUnbreaking && stack.enchants &&
        stack.enchants.unbreaking > 0) {
      var rng = makeRng(opts.rng);
      var level = stack.enchants.unbreaking;
      var isArmorPiece = isArmor(stack.id);
      var applied = 0;
      for (var i = 0; i < dmg; i++) {
        var chance = isArmorPiece
          ? 0.6 + 0.4 / (level + 1)
          : 1 / (level + 1);
        if (rng() < chance) applied++;
      }
      dmg = applied;
      if (dmg === 0) return false;
    }
    if (typeof stack.durability !== 'number') stack.durability = max;
    stack.durability -= dmg;
    if (stack.durability <= 0) {
      stack.durability = 0;
      return true;
    }
    return false;
  }
  V.damageTool = damageTool;
  V.damageStack = damageTool;

  function repairStackBy(stack, amount) {
    if (!isValidStack(stack)) return 0;
    var max = maxDurabilityOf(stack.id);
    if (max <= 0) return 0;
    if (typeof stack.durability !== 'number') stack.durability = max;
    var before = stack.durability;
    stack.durability = clamp(stack.durability + Math.max(0, amount || 0), 0, max);
    return stack.durability - before;
  }
  V.repairStackBy = repairStackBy;

  /* ------------------------------------------------------------------ *
   * Inventory
   * ------------------------------------------------------------------ */

  var HOTBAR_SIZE = 9;
  var INVENTORY_SIZE = 36;
  V.HOTBAR_SIZE = HOTBAR_SIZE;
  V.INVENTORY_SIZE = INVENTORY_SIZE;

  function emptySlots(n) {
    var slots = new Array(n);
    for (var i = 0; i < n; i++) slots[i] = null;
    return slots;
  }

  function createInventory() {
    return {
      slots: emptySlots(INVENTORY_SIZE),
      armor: { helmet: null, chestplate: null, leggings: null, boots: null },
      offhand: null,
      selected: 0
    };
  }
  V.createInventory = createInventory;

  function createContainer(size) {
    return { slots: emptySlots(clampInt(size || 27, 1, 216)) };
  }
  V.createContainer = createContainer;
  function createChest(doubleChest) {
    return { slots: emptySlots(doubleChest ? 54 : 27), kind: doubleChest ? 'double_chest' : 'chest' };
  }
  V.createChest = createChest;

  /* Normalise anything inventory-like in place: guarantees 36 slots,
   * an armor record, offhand and a clamped selection. UI/player code
   * can hand us a deserialised object and trust the shape afterwards. */
  function ensureInventory(inv) {
    if (!isObj(inv)) return createInventory();
    if (!isArr(inv.slots)) inv.slots = emptySlots(INVENTORY_SIZE);
    while (inv.slots.length < INVENTORY_SIZE) inv.slots.push(null);
    if (inv.slots.length > INVENTORY_SIZE) inv.slots.length = INVENTORY_SIZE;
    for (var i = 0; i < INVENTORY_SIZE; i++) {
      if (inv.slots[i] && !isValidStack(inv.slots[i])) inv.slots[i] = null;
    }
    if (!isObj(inv.armor)) inv.armor = {};
    ARMOR_SLOTS.forEach(function (slot) {
      if (inv.armor[slot] && !isValidStack(inv.armor[slot])) inv.armor[slot] = null;
      if (!(slot in inv.armor)) inv.armor[slot] = null;
    });
    if (inv.offhand && !isValidStack(inv.offhand)) inv.offhand = null;
    if (!('offhand' in inv)) inv.offhand = null;
    inv.selected = clampInt(inv.selected || 0, 0, HOTBAR_SIZE - 1);
    return inv;
  }
  V.ensureInventory = ensureInventory;

  function slotsOf(container) {
    if (isArr(container)) return container;
    if (isObj(container) && isArr(container.slots)) return container.slots;
    return null;
  }

  /* Insertion order for pickups: merge into existing stacks first
   * (hotbar before main), then empty hotbar slots, then empty main
   * slots. For a plain container, plain left-to-right. */
  function insertionOrder(slots, isPlayerInventory) {
    var order = [];
    var i;
    if (isPlayerInventory && slots.length === INVENTORY_SIZE) {
      for (i = 0; i < HOTBAR_SIZE; i++) order.push(i);
      for (i = HOTBAR_SIZE; i < INVENTORY_SIZE; i++) order.push(i);
    } else {
      for (i = 0; i < slots.length; i++) order.push(i);
    }
    return order;
  }

  /* Add a stack to an inventory/container. The input stack is never
   * mutated. Returns the leftover stack, or null when everything fit.
   * opts: {hotbarOnly, mainOnly, range:[from,to]} restricts slots. */
  function addToSlots(slots, stack, opts) {
    if (!slots || !isValidStack(stack)) return cloneStack(stack);
    opts = opts || {};
    var remaining = cloneStack(stack);
    var isPlayer = slots.length === INVENTORY_SIZE && opts.player !== false;
    var order = insertionOrder(slots, isPlayer);
    if (opts.hotbarOnly) order = order.filter(function (i) { return i < HOTBAR_SIZE; });
    if (opts.mainOnly) order = order.filter(function (i) { return i >= HOTBAR_SIZE; });
    if (isArr(opts.range)) {
      order = order.filter(function (i) { return i >= opts.range[0] && i < opts.range[1]; });
    }
    var i, idx, existing;
    /* pass 1: top up compatible stacks */
    for (i = 0; i < order.length && remaining.count > 0; i++) {
      idx = order[i];
      existing = slots[idx];
      if (existing && canMerge(existing, remaining)) {
        mergeInto(existing, remaining);
      }
    }
    /* pass 2: empty slots */
    var max = maxStackOf(remaining.id);
    for (i = 0; i < order.length && remaining.count > 0; i++) {
      idx = order[i];
      if (!slots[idx]) {
        var placed = cloneStack(remaining);
        placed.count = Math.min(max, remaining.count);
        slots[idx] = placed;
        remaining.count -= placed.count;
      }
    }
    return remaining.count > 0 ? remaining : null;
  }

  function addToInventory(inv, stack, opts) {
    ensureInventory(inv);
    return addToSlots(inv.slots, stack, opts);
  }
  V.addToInventory = addToInventory;
  V.addToContainer = function (container, stack, opts) {
    var slots = slotsOf(container);
    if (!slots) return cloneStack(stack);
    var o = opts || {};
    if (o.player === undefined) o.player = false;
    return addToSlots(slots, stack, o);
  };

  /* How many of `stack` would fit, without mutating anything. */
  function spaceFor(inv, stack) {
    var slots = slotsOf(inv);
    if (!slots || !isValidStack(stack)) return 0;
    var max = maxStackOf(stack.id);
    var space = 0;
    for (var i = 0; i < slots.length; i++) {
      var s = slots[i];
      if (!s) space += max;
      else if (canMerge(s, stack)) space += Math.max(0, max - s.count);
    }
    return space;
  }
  V.spaceFor = spaceFor;

  function canFit(inv, stack) {
    return isValidStack(stack) && spaceFor(inv, stack) >= stack.count;
  }
  V.canFit = canFit;

  function isInventoryFull(inv) {
    var slots = slotsOf(inv);
    if (!slots) return true;
    for (var i = 0; i < slots.length; i++) if (!slots[i]) return false;
    return true;
  }
  V.isInventoryFull = isInventoryFull;

  function emptySlotCount(inv) {
    var slots = slotsOf(inv);
    if (!slots) return 0;
    var n = 0;
    for (var i = 0; i < slots.length; i++) if (!slots[i]) n++;
    return n;
  }
  V.emptySlotCount = emptySlotCount;

  /* Count an item id across slots (+ armor/offhand when asked). */
  function countItem(inv, id, opts) {
    opts = opts || {};
    var total = 0;
    var slots = slotsOf(inv);
    if (slots) {
      for (var i = 0; i < slots.length; i++) {
        if (slots[i] && slots[i].id === id) total += slots[i].count;
      }
    }
    if (opts.includeArmor && isObj(inv) && isObj(inv.armor)) {
      ARMOR_SLOTS.forEach(function (slot) {
        if (inv.armor[slot] && inv.armor[slot].id === id) total += inv.armor[slot].count;
      });
    }
    if (opts.includeOffhand && isObj(inv) && inv.offhand && inv.offhand.id === id) {
      total += inv.offhand.count;
    }
    return total;
  }
  V.countItem = countItem;

  /* Normalise the many shapes callers use for "a list of ingredients":
   * {id: n}, [{id,count}], [[id,n]], or a single stack. */
  function normaliseNeeds(needs) {
    var out = [];
    if (!needs) return out;
    if (isObj(needs) && typeof needs.id === 'string') {
      out.push({ id: needs.id, count: Math.max(1, needs.count || 1) });
      return out;
    }
    if (isArr(needs)) {
      needs.forEach(function (entry) {
        if (isArr(entry)) out.push({ id: entry[0], count: entry[1] || 1 });
        else if (isObj(entry) && entry.id) {
          out.push({ id: entry.id, count: entry.count || 1 });
        } else if (typeof entry === 'string') {
          out.push({ id: entry, count: 1 });
        }
      });
      return out;
    }
    if (isObj(needs)) {
      Object.keys(needs).forEach(function (id) {
        out.push({ id: id, count: needs[id] });
      });
    }
    /* merge duplicate ids */
    var merged = {};
    out.forEach(function (n) { merged[n.id] = (merged[n.id] || 0) + n.count; });
    return Object.keys(merged).map(function (id) {
      return { id: id, count: merged[id] };
    });
  }
  V.normaliseNeeds = normaliseNeeds;

  function hasItems(inv, needs) {
    var list = normaliseNeeds(needs);
    for (var i = 0; i < list.length; i++) {
      if (countItem(inv, list[i].id) < list[i].count) return false;
    }
    return true;
  }
  V.hasItems = hasItems;

  function missingItems(inv, needs) {
    var list = normaliseNeeds(needs);
    var missing = [];
    list.forEach(function (n) {
      var have = countItem(inv, n.id);
      if (have < n.count) missing.push({ id: n.id, count: n.count - have, have: have, need: n.count });
    });
    return missing;
  }
  V.missingItems = missingItems;

  /* Remove up to `count` of an id. Drains main inventory before the
   * hotbar so the player's selected tools survive longest, and small
   * stacks before large ones to free slots. Returns amount removed. */
  function removeFromInventory(inv, id, count) {
    var slots = slotsOf(inv);
    if (!slots || !id) return 0;
    var want = count === undefined ? Infinity : Math.max(0, Math.floor(count));
    if (want === 0) return 0;
    var indices = [];
    var i;
    for (i = 0; i < slots.length; i++) {
      if (slots[i] && slots[i].id === id) indices.push(i);
    }
    indices.sort(function (a, b) {
      var aHot = a < HOTBAR_SIZE ? 1 : 0;
      var bHot = b < HOTBAR_SIZE ? 1 : 0;
      if (aHot !== bHot) return aHot - bHot;
      return slots[a].count - slots[b].count;
    });
    var removed = 0;
    for (i = 0; i < indices.length && removed < want; i++) {
      var slot = slots[indices[i]];
      var take = Math.min(slot.count, want - removed);
      slot.count -= take;
      removed += take;
      if (slot.count <= 0) slots[indices[i]] = null;
    }
    return removed;
  }
  V.removeFromInventory = removeFromInventory;

  /* Atomic consumption: either every ingredient is taken or none is. */
  function consumeItems(inv, needs) {
    if (!hasItems(inv, needs)) return false;
    normaliseNeeds(needs).forEach(function (n) {
      removeFromInventory(inv, n.id, n.count);
    });
    return true;
  }
  V.consumeItems = consumeItems;

  function clearInventory(inv, opts) {
    ensureInventory(inv);
    opts = opts || {};
    for (var i = 0; i < INVENTORY_SIZE; i++) inv.slots[i] = null;
    if (opts.armor) ARMOR_SLOTS.forEach(function (s) { inv.armor[s] = null; });
    if (opts.offhand) inv.offhand = null;
    return inv;
  }
  V.clearInventory = clearInventory;

  /* List every distinct stack (cloned) — used by death drops, /clear
   * style commands, and save serialisation. */
  function allStacks(inv, opts) {
    opts = opts || {};
    var out = [];
    var slots = slotsOf(inv);
    if (slots) {
      slots.forEach(function (s) { if (s) out.push(cloneStack(s)); });
    }
    if (opts.armor && isObj(inv) && isObj(inv.armor)) {
      ARMOR_SLOTS.forEach(function (slot) {
        if (inv.armor[slot]) out.push(cloneStack(inv.armor[slot]));
      });
    }
    if (opts.offhand && isObj(inv) && inv.offhand) out.push(cloneStack(inv.offhand));
    return out;
  }
  V.allStacks = allStacks;

  function inventoryItemIds(inv) {
    var seen = {};
    allStacks(inv, { armor: true, offhand: true }).forEach(function (s) {
      seen[s.id] = true;
    });
    return Object.keys(seen);
  }
  V.inventoryItemIds = inventoryItemIds;

  /* Merge partial stacks of the same item, then (optionally) sort.
   * Hotbar contents keep their relative order unless sortHotbar. */
  function compactInventory(inv, opts) {
    ensureInventory(inv);
    opts = opts || {};
    function compactRange(from, to) {
      var stacks = [];
      var i;
      for (i = from; i < to; i++) {
        if (inv.slots[i]) stacks.push(inv.slots[i]);
        inv.slots[i] = null;
      }
      stacks.forEach(function (s) {
        addToSlots(inv.slots, s, { range: [from, to], player: false });
      });
    }
    compactRange(HOTBAR_SIZE, INVENTORY_SIZE);
    if (opts.hotbar) compactRange(0, HOTBAR_SIZE);
    if (opts.sort) sortInventory(inv, opts);
    return inv;
  }
  V.compactInventory = compactInventory;

  var CATEGORY_ORDER = ['block', 'plant', 'material', 'tool', 'weapon',
    'armor', 'food', 'redstone', 'transport', 'potion', 'spawn_egg', 'misc'];

  function stackSortKey(stack) {
    var cat = categoryOf(stack.id);
    var catIdx = CATEGORY_ORDER.indexOf(cat);
    if (catIdx < 0) catIdx = CATEGORY_ORDER.length;
    return catIdx * 100000 + itemName(stack.id).length;
  }

  function sortInventory(inv, opts) {
    ensureInventory(inv);
    opts = opts || {};
    function sortRange(from, to) {
      var stacks = [];
      var i;
      for (i = from; i < to; i++) {
        if (inv.slots[i]) stacks.push(inv.slots[i]);
        inv.slots[i] = null;
      }
      stacks.sort(function (a, b) {
        var ka = stackSortKey(a);
        var kb = stackSortKey(b);
        if (ka !== kb) return ka - kb;
        var na = itemName(a.id);
        var nb = itemName(b.id);
        if (na !== nb) return na < nb ? -1 : 1;
        if (a.id !== b.id) return a.id < b.id ? -1 : 1;
        return b.count - a.count;
      });
      /* re-merge while placing so sorting also compacts */
      stacks.forEach(function (s) {
        addToSlots(inv.slots, s, { range: [from, to], player: false });
      });
    }
    sortRange(HOTBAR_SIZE, INVENTORY_SIZE);
    if (opts.hotbar) sortRange(0, HOTBAR_SIZE);
    return inv;
  }
  V.sortInventory = sortInventory;

  /* --- hotbar selection --- */

  function selectedStack(inv) {
    ensureInventory(inv);
    return inv.slots[inv.selected] || null;
  }
  V.selectedStack = selectedStack;
  V.heldStack = selectedStack;

  function setSelected(inv, index) {
    ensureInventory(inv);
    inv.selected = ((Math.floor(index) % HOTBAR_SIZE) + HOTBAR_SIZE) % HOTBAR_SIZE;
    return inv.selected;
  }
  V.setSelected = setSelected;

  function scrollHotbar(inv, delta) {
    ensureInventory(inv);
    return setSelected(inv, inv.selected + (delta > 0 ? 1 : -1));
  }
  V.scrollHotbar = scrollHotbar;

  /* Consume one item from the selected slot (placing a block, eating).
   * Returns the consumed stack (count 1) or null. Creative mode is the
   * caller's concern: pass {creative:true} to not decrement. */
  function consumeSelected(inv, opts) {
    ensureInventory(inv);
    var stack = inv.slots[inv.selected];
    if (!stack) return null;
    var taken = cloneStack(stack);
    taken.count = 1;
    if (!opts || !opts.creative) {
      stack.count -= 1;
      if (stack.count <= 0) inv.slots[inv.selected] = null;
    }
    return taken;
  }
  V.consumeSelected = consumeSelected;

  function consumeFromSlot(inv, index, amount) {
    var slots = slotsOf(inv);
    if (!slots || index < 0 || index >= slots.length || !slots[index]) return null;
    var n = clampInt(amount || 1, 1, slots[index].count);
    var taken = cloneStack(slots[index]);
    taken.count = n;
    slots[index].count -= n;
    if (slots[index].count <= 0) slots[index] = null;
    return taken;
  }
  V.consumeFromSlot = consumeFromSlot;

  /* Swap two slots inside one container, or between two containers. */
  function swapSlots(invA, indexA, invB, indexB) {
    var slotsA = slotsOf(invA);
    var slotsB = slotsOf(invB || invA);
    var bIndex = indexB === undefined ? indexA : indexB;
    if (!slotsA || !slotsB) return false;
    if (indexA < 0 || indexA >= slotsA.length) return false;
    if (bIndex < 0 || bIndex >= slotsB.length) return false;
    var tmp = slotsA[indexA];
    slotsA[indexA] = slotsB[bIndex];
    slotsB[bIndex] = tmp;
    return true;
  }
  V.swapSlots = swapSlots;

  /* Move a whole stack (merging where possible). Returns leftover. */
  function moveSlot(fromInv, fromIndex, toInv, opts) {
    var fromSlots = slotsOf(fromInv);
    var toSlots = slotsOf(toInv);
    if (!fromSlots || !toSlots) return null;
    var stack = fromSlots[fromIndex];
    if (!stack) return null;
    fromSlots[fromIndex] = null;
    var leftover = addToSlots(toSlots, stack, opts || { player: false });
    if (leftover) {
      /* put back what did not fit, preferring the original slot */
      if (!fromSlots[fromIndex]) fromSlots[fromIndex] = leftover;
      else {
        var still = addToSlots(fromSlots, leftover, { player: false });
        return still;
      }
    }
    return null;
  }
  V.moveSlot = moveSlot;

  /* Shift-click transfer: player main <-> hotbar, or player <-> chest /
   * furnace / any container. `target` may be another inventory, a
   * container {slots}, a raw slots array, or omitted (hotbar<->main).
   * Returns the stack that could not move (still in place) or null. */
  function shiftClick(inv, index, target) {
    var slots = slotsOf(inv);
    if (!slots || index < 0 || index >= slots.length) return null;
    var stack = slots[index];
    if (!stack) return null;
    if (!target) {
      if (slots.length !== INVENTORY_SIZE) return stack;
      var range = index < HOTBAR_SIZE ? [HOTBAR_SIZE, INVENTORY_SIZE] : [0, HOTBAR_SIZE];
      slots[index] = null;
      var left = addToSlots(slots, stack, { range: range, player: false });
      if (left) slots[index] = left;
      return left;
    }
    var targetSlots = slotsOf(target);
    if (!targetSlots) return stack;
    slots[index] = null;
    var leftover = addToSlots(targetSlots, stack, { player: false });
    if (leftover) slots[index] = leftover;
    return leftover;
  }
  V.shiftClick = shiftClick;
  V.shiftTransfer = shiftClick;

  /* Move everything possible from one container to another.
   * Returns {moved: nStacks, remaining: nStacks}. */
  function transferAll(fromInv, toInv) {
    var fromSlots = slotsOf(fromInv);
    var toSlots = slotsOf(toInv);
    var moved = 0;
    var remaining = 0;
    if (!fromSlots || !toSlots) return { moved: 0, remaining: 0 };
    for (var i = 0; i < fromSlots.length; i++) {
      if (!fromSlots[i]) continue;
      var leftover = shiftClick(fromInv, i, toInv);
      if (leftover) remaining++;
      else moved++;
    }
    return { moved: moved, remaining: remaining };
  }
  V.transferAll = transferAll;

  /* --- slot clicking (mouse semantics for the UI) --- */

  function resolveSlotRef(inv, index) {
    /* index: number | 'offhand' | 'armor:helmet' | {armor:'helmet'} */
    if (typeof index === 'number') {
      var slots = slotsOf(inv);
      if (!slots || index < 0 || index >= slots.length) return null;
      return {
        get: function () { return slots[index]; },
        set: function (s) { slots[index] = s; },
        kind: index < HOTBAR_SIZE && slots.length === INVENTORY_SIZE ? 'hotbar' : 'main'
      };
    }
    if (index === 'offhand') {
      ensureInventory(inv);
      return {
        get: function () { return inv.offhand; },
        set: function (s) { inv.offhand = s; },
        kind: 'offhand'
      };
    }
    var armorSlot = null;
    if (typeof index === 'string' && index.indexOf('armor:') === 0) {
      armorSlot = index.slice(6);
    } else if (isObj(index) && index.armor) {
      armorSlot = index.armor;
    }
    if (armorSlot && ARMOR_SLOTS.indexOf(armorSlot) >= 0) {
      ensureInventory(inv);
      return {
        get: function () { return inv.armor[armorSlot]; },
        set: function (s) { inv.armor[armorSlot] = s; },
        kind: 'armor',
        armorSlot: armorSlot
      };
    }
    return null;
  }

  function normaliseButton(button) {
    if (button === 1 || button === 'right' || button === 'R') return 'right';
    if (button === 2 || button === 'middle' || button === 'M') return 'middle';
    return 'left';
  }

  /* V.clickSlot(inv, index, held, button) -> new held stack (or null).
   * Left click : pick up whole stack / place whole stack / merge /
   *              swap when incompatible.
   * Right click: pick up half (rounded up) / place exactly one /
   *              merge exactly one.
   * Middle click (creative clone): copy the slot stack to held.
   * Armor slots validate the piece; an invalid piece is refused and
   * held is returned unchanged. Neither input stack is mutated when
   * the click is refused. */
  function clickSlot(inv, index, held, button) {
    var ref = resolveSlotRef(inv, index);
    if (!ref) return held || null;
    var btn = normaliseButton(button);
    var current = ref.get();
    var cursor = isValidStack(held) ? cloneStack(held) : null;

    if (btn === 'middle') {
      if (!current) return cursor;
      var clone = cloneStack(current);
      clone.count = maxStackOf(clone.id);
      return clone;
    }

    /* armor validation applies to anything we would place */
    if (ref.kind === 'armor' && cursor && armorSlotFor(cursor.id) !== ref.armorSlot) {
      return cursor;
    }

    if (!cursor && !current) return null;

    if (!cursor && current) {
      if (btn === 'right' && current.count > 1) {
        var half = Math.ceil(current.count / 2);
        var taken = cloneStack(current);
        taken.count = half;
        current.count -= half;
        if (current.count <= 0) ref.set(null);
        return taken;
      }
      ref.set(null);
      return current;
    }

    if (cursor && !current) {
      if (btn === 'right') {
        var one = cloneStack(cursor);
        one.count = 1;
        ref.set(one);
        cursor.count -= 1;
        return cursor.count > 0 ? cursor : null;
      }
      ref.set(cursor);
      return null;
    }

    /* both occupied */
    if (canMerge(current, cursor)) {
      if (btn === 'right') {
        if (current.count >= maxStackOf(current.id)) return cursor;
        current.count += 1;
        cursor.count -= 1;
        return cursor.count > 0 ? cursor : null;
      }
      mergeInto(current, cursor);
      return cursor.count > 0 ? cursor : null;
    }

    if (btn === 'right') {
      /* incompatible + right click: do nothing (vanilla behaviour) */
      return cursor;
    }
    /* left click swap */
    if (ref.kind === 'armor' && armorSlotFor(cursor.id) !== ref.armorSlot) {
      return cursor;
    }
    ref.set(cursor);
    return current;
  }
  V.clickSlot = clickSlot;

  /* Double-click gather: pull every compatible stack in the container
   * onto the cursor, up to maxStack. */
  function gatherToCursor(inv, held) {
    var slots = slotsOf(inv);
    if (!slots || !isValidStack(held)) return held || null;
    var cursor = cloneStack(held);
    var max = maxStackOf(cursor.id);
    for (var i = 0; i < slots.length && cursor.count < max; i++) {
      var s = slots[i];
      if (s && canMerge(cursor, s)) {
        var moved = mergeInto(cursor, s);
        if (s.count <= 0) slots[i] = null;
        if (moved === 0) break;
      }
    }
    return cursor;
  }
  V.gatherToCursor = gatherToCursor;

  /* Drag-paint distribution: spread held evenly over the given slot
   * indices (left-drag) or one each (right-drag). Returns new held. */
  function distributeHeld(inv, indices, held, button) {
    var slots = slotsOf(inv);
    if (!slots || !isValidStack(held) || !isArr(indices) || indices.length === 0) {
      return held || null;
    }
    var btn = normaliseButton(button);
    var cursor = cloneStack(held);
    var eligible = indices.filter(function (idx) {
      if (typeof idx !== 'number' || idx < 0 || idx >= slots.length) return false;
      var s = slots[idx];
      return !s || canMerge(s, cursor);
    });
    if (eligible.length === 0) return cursor;
    var per = btn === 'right' ? 1 : Math.floor(cursor.count / eligible.length);
    if (per <= 0) per = 1;
    eligible.forEach(function (idx) {
      if (cursor.count <= 0) return;
      var give = Math.min(per, cursor.count);
      if (!slots[idx]) {
        var placed = cloneStack(cursor);
        placed.count = Math.min(give, maxStackOf(cursor.id));
        slots[idx] = placed;
        cursor.count -= placed.count;
      } else {
        var room = maxStackOf(cursor.id) - slots[idx].count;
        var moved = Math.min(give, room, cursor.count);
        slots[idx].count += moved;
        cursor.count -= moved;
      }
    });
    return cursor.count > 0 ? cursor : null;
  }
  V.distributeHeld = distributeHeld;

  /* --- armor --- */

  function equipArmor(inv, stack) {
    ensureInventory(inv);
    if (!isValidStack(stack)) return { ok: false, reason: 'invalid', returned: stack || null };
    var slot = armorSlotFor(stack.id);
    if (!slot) return { ok: false, reason: 'not_armor', returned: stack };
    var previous = inv.armor[slot];
    var piece = cloneStack(stack);
    piece.count = 1;
    inv.armor[slot] = piece;
    var rest = null;
    if (stack.count > 1) {
      rest = cloneStack(stack);
      rest.count = stack.count - 1;
    }
    return { ok: true, slot: slot, previous: previous, returned: rest };
  }
  V.equipArmor = equipArmor;

  /* Equip from a slot index (right-click armour in inventory). The
   * previously worn piece goes back to that slot when possible. */
  function equipFromSlot(inv, index) {
    ensureInventory(inv);
    var stack = inv.slots[index];
    if (!stack) return false;
    var slot = armorSlotFor(stack.id);
    if (!slot) return false;
    var previous = inv.armor[slot];
    inv.armor[slot] = stack;
    inv.slots[index] = previous || null;
    return true;
  }
  V.equipFromSlot = equipFromSlot;

  function unequipArmor(inv, slot) {
    ensureInventory(inv);
    if (ARMOR_SLOTS.indexOf(slot) < 0) return null;
    var piece = inv.armor[slot];
    if (!piece) return null;
    inv.armor[slot] = null;
    var leftover = addToInventory(inv, piece);
    if (leftover) {
      inv.armor[slot] = piece;
      return null;
    }
    return piece;
  }
  V.unequipArmor = unequipArmor;

  function armorPoints(inv) {
    if (!isObj(inv) || !isObj(inv.armor)) return 0;
    var total = 0;
    ARMOR_SLOTS.forEach(function (slot) {
      var piece = inv.armor[slot];
      if (!piece) return;
      var def = itemDef(piece.id);
      if (def && typeof def.armorPoints === 'number') total += def.armorPoints;
    });
    return total;
  }
  V.armorPoints = armorPoints;

  function armorToughness(inv) {
    if (!isObj(inv) || !isObj(inv.armor)) return 0;
    var total = 0;
    ARMOR_SLOTS.forEach(function (slot) {
      var piece = inv.armor[slot];
      if (!piece) return;
      var def = itemDef(piece.id);
      if (def && typeof def.toughness === 'number') total += def.toughness;
    });
    return total;
  }
  V.armorToughness = armorToughness;

  /* Vanilla armour reduction, then Protection-style EPF reduction. */
  function damageAfterArmor(inv, rawDamage, opts) {
    opts = opts || {};
    var damage = Math.max(0, Number(rawDamage) || 0);
    if (damage === 0 || opts.bypassesArmor) {
      return applyProtection(inv, damage, opts);
    }
    var points = armorPoints(inv);
    var toughness = armorToughness(inv);
    var effective = Math.min(20, Math.max(points / 5,
      points - damage / (2 + toughness / 4)));
    var reduced = damage * (1 - effective / 25);
    return applyProtection(inv, reduced, opts);
  }
  V.damageAfterArmor = damageAfterArmor;

  function protectionEpf(inv, damageType) {
    if (!isObj(inv) || !isObj(inv.armor)) return 0;
    var epf = 0;
    ARMOR_SLOTS.forEach(function (slot) {
      var piece = inv.armor[slot];
      if (!piece || !piece.enchants) return;
      var e = piece.enchants;
      if (e.protection) epf += e.protection;
      if (damageType === 'fire' && e.fire_protection) epf += e.fire_protection * 2;
      if (damageType === 'fall' && e.feather_falling) epf += e.feather_falling * 3;
      if (damageType === 'explosion' && e.blast_protection) epf += e.blast_protection * 2;
      if (damageType === 'projectile' && e.projectile_protection) {
        epf += e.projectile_protection * 2;
      }
    });
    return Math.min(20, epf);
  }
  V.protectionEpf = protectionEpf;

  function applyProtection(inv, damage, opts) {
    opts = opts || {};
    var epf = protectionEpf(inv, opts.type);
    if (epf <= 0) return damage;
    return damage * (1 - epf / 25);
  }

  /* Damage every worn piece (1 durability per point of damage, min 1,
   * capped at 4 per piece like vanilla). Broken pieces are removed
   * and reported so the UI can play the break sound. */
  function damageArmor(inv, rawDamage, opts) {
    ensureInventory(inv);
    var broken = [];
    var perPiece = clamp(Math.floor((Number(rawDamage) || 0) / 4), 1, 4);
    ARMOR_SLOTS.forEach(function (slot) {
      var piece = inv.armor[slot];
      if (!piece || maxDurabilityOf(piece.id) <= 0) return;
      var broke = damageTool(piece, perPiece,
        { useUnbreaking: true, rng: opts && opts.rng });
      if (broke) {
        broken.push(cloneStack(piece));
        inv.armor[slot] = null;
      }
    });
    return broken;
  }
  V.damageArmor = damageArmor;

  function swapOffhand(inv) {
    ensureInventory(inv);
    var current = inv.slots[inv.selected];
    inv.slots[inv.selected] = inv.offhand;
    inv.offhand = current;
    return inv.offhand;
  }
  V.swapOffhand = swapOffhand;

  /* --- creative palette & search --- */

  var CREATIVE_TABS = [
    { id: 'block', zh: '建築方塊' },
    { id: 'plant', zh: '自然方塊' },
    { id: 'material', zh: '材料' },
    { id: 'tool', zh: '工具' },
    { id: 'weapon', zh: '戰鬥' },
    { id: 'armor', zh: '盔甲' },
    { id: 'food', zh: '食物' },
    { id: 'redstone', zh: '紅石' },
    { id: 'transport', zh: '交通' },
    { id: 'potion', zh: '藥水' },
    { id: 'spawn_egg', zh: '生怪蛋' },
    { id: 'misc', zh: '雜項' }
  ];
  V.CREATIVE_TABS = CREATIVE_TABS;

  function creativeCategories() {
    return CREATIVE_TABS.map(function (tab) {
      return {
        id: tab.id,
        zh: tab.zh,
        count: allItemIds().filter(function (id) {
          return categoryOf(id) === tab.id;
        }).length
      };
    });
  }
  V.creativeCategories = creativeCategories;

  /* Creative palette: full stacks ready to place on the cursor.
   * category omitted/'all' returns everything, sorted by tab then name. */
  function creativePalette(category) {
    var ids = allItemIds();
    if (category && category !== 'all') {
      ids = ids.filter(function (id) { return categoryOf(id) === category; });
    }
    ids.sort(function (a, b) {
      var ca = CATEGORY_ORDER.indexOf(categoryOf(a));
      var cb = CATEGORY_ORDER.indexOf(categoryOf(b));
      if (ca !== cb) return ca - cb;
      var na = itemName(a);
      var nb = itemName(b);
      if (na !== nb) return na < nb ? -1 : 1;
      return a < b ? -1 : 1;
    });
    return ids.map(function (id) {
      return createStack(id, maxStackOf(id));
    });
  }
  V.creativePalette = creativePalette;

  function searchItems(query, limit) {
    var q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    var max = limit || 64;
    var exact = [];
    var prefix = [];
    var contains = [];
    allItemIds().forEach(function (id) {
      var zh = itemName(id);
      var hay = (id + ' ' + zh).toLowerCase();
      if (id === q || zh === q) exact.push(id);
      else if (id.indexOf(q) === 0 || zh.indexOf(q) === 0) prefix.push(id);
      else if (hay.indexOf(q) >= 0) contains.push(id);
    });
    return exact.concat(prefix, contains).slice(0, max).map(function (id) {
      return { id: id, zh: itemName(id), category: categoryOf(id) };
    });
  }
  V.searchItems = searchItems;

  /* --- serialisation --- */

  function serialiseStack(stack) {
    if (!isValidStack(stack)) return null;
    var out = { id: stack.id, count: stack.count };
    if (typeof stack.durability === 'number') out.durability = stack.durability;
    if (stack.enchants && Object.keys(stack.enchants).length) {
      out.enchants = deepClone(stack.enchants);
    }
    if (stack.name) out.name = stack.name;
    if (stack.potion) out.potion = stack.potion;
    if (stack.effects) out.effects = deepClone(stack.effects);
    if (stack.meta) out.meta = deepClone(stack.meta);
    if (stack.lore) out.lore = stack.lore.slice();
    if (stack.repairCost) out.repairCost = stack.repairCost;
    return out;
  }
  V.serialiseStack = serialiseStack;
  V.serializeStack = serialiseStack;

  function deserialiseStack(data) {
    if (!isObj(data) || typeof data.id !== 'string') return null;
    var count = clampInt(data.count || 1, 1, Math.max(1, maxStackOf(data.id)));
    var stack = createStack(data.id, count, data);
    return stack;
  }
  V.deserialiseStack = deserialiseStack;
  V.deserializeStack = deserialiseStack;

  function serialiseInventory(inv) {
    ensureInventory(inv);
    var armor = {};
    ARMOR_SLOTS.forEach(function (slot) {
      armor[slot] = serialiseStack(inv.armor[slot]);
    });
    return {
      slots: inv.slots.map(serialiseStack),
      armor: armor,
      offhand: serialiseStack(inv.offhand),
      selected: inv.selected
    };
  }
  V.serialiseInventory = serialiseInventory;
  V.serializeInventory = serialiseInventory;

  function deserialiseInventory(data) {
    var inv = createInventory();
    if (!isObj(data)) return inv;
    if (isArr(data.slots)) {
      for (var i = 0; i < Math.min(INVENTORY_SIZE, data.slots.length); i++) {
        inv.slots[i] = deserialiseStack(data.slots[i]);
      }
    }
    if (isObj(data.armor)) {
      ARMOR_SLOTS.forEach(function (slot) {
        var piece = deserialiseStack(data.armor[slot]);
        if (piece && armorSlotFor(piece.id) === slot) inv.armor[slot] = piece;
      });
    }
    inv.offhand = deserialiseStack(data.offhand);
    inv.selected = clampInt(data.selected || 0, 0, HOTBAR_SIZE - 1);
    return inv;
  }
  V.deserialiseInventory = deserialiseInventory;
  V.deserializeInventory = deserialiseInventory;

  /* Starter kit for a fresh survival world. */
  function starterInventory() {
    var inv = createInventory();
    addToInventory(inv, createStack('bread', 3));
    addToInventory(inv, createStack('torch', 8));
    return inv;
  }
  V.starterInventory = starterInventory;

  function giveItems(inv, list) {
    var leftovers = [];
    normaliseNeeds(list).forEach(function (n) {
      var left = addToInventory(inv, createStack(n.id, n.count));
      if (left) leftovers.push(left);
    });
    return leftovers;
  }
  V.giveItems = giveItems;

  /* ------------------------------------------------------------------ *
   * Recipes
   *
   * Shaped:    { type:'shaped', pattern:['##','# '], key:{'#': id|[ids]},
   *              result:{id,count} }
   * Shapeless: { type:'shapeless', ingredients:[id|[ids]|{id,count}...],
   *              result:{id,count} }
   * A key/ingredient that is an array means "any of these" (any planks,
   * any wool, coal or charcoal, ...). Patterns are matched with offset
   * normalisation and horizontal mirroring, so a 2x2 recipe works in
   * any corner of a 3x3 grid and a door pattern works flipped.
   * ------------------------------------------------------------------ */

  var RECIPES = [];
  var recipeSeq = 0;

  function addRecipe(recipe) {
    recipeSeq++;
    recipe.id = recipe.id || ('recipe_' + recipeSeq + '_' + recipe.result.id);
    recipe.category = recipe.category || categoryOf(recipe.result.id);
    RECIPES.push(recipe);
    return recipe;
  }

  function shaped(pattern, key, resultId, count, category) {
    return addRecipe({
      type: 'shaped',
      pattern: pattern.slice(),
      key: key,
      result: { id: resultId, count: count || 1 },
      category: category
    });
  }

  function shapeless(ingredients, resultId, count, category) {
    return addRecipe({
      type: 'shapeless',
      ingredients: ingredients.slice(),
      result: { id: resultId, count: count || 1 },
      category: category
    });
  }

  var ANY_PLANKS = planksIds();
  var ANY_LOG = logIds();
  var ANY_WOOL = woolIds();
  var ANY_COAL = coalIds();
  var ANY_SAND = sandIds();
  var ANY_STONE_TOOL_MAT = stoneToolMaterialIds();
  if (ANY_PLANKS.length === 0) ANY_PLANKS = ['oak_planks'];
  if (ANY_LOG.length === 0) ANY_LOG = ['oak_log'];
  if (ANY_WOOL.length === 0) ANY_WOOL = ['white_wool'];

  /* --- wood families --- */
  WOODS.forEach(function (w) {
    var p = w.id + '_planks';
    shapeless([w.id + '_log'], p, 4, 'block');
    shapeless([w.id + '_wood'], p, 4, 'block');
    shapeless(['stripped_' + w.id + '_log'], p, 4, 'block');
    shapeless(['stripped_' + w.id + '_wood'], p, 4, 'block');
    shaped(['#  ', '## ', '###'], { '#': p }, w.id + '_stairs', 4, 'block');
    shaped(['###'], { '#': p }, w.id + '_slab', 6, 'block');
    shaped(['#S#', '#S#'], { '#': p, S: 'stick' }, w.id + '_fence', 3, 'block');
    shaped(['S#S', 'S#S'], { '#': p, S: 'stick' }, w.id + '_fence_gate', 1, 'block');
    shaped(['##', '##', '##'], { '#': p }, w.id + '_door', 3, 'block');
    shaped(['###', '###'], { '#': p }, w.id + '_trapdoor', 2, 'block');
    shapeless([p], w.id + '_button', 1, 'redstone');
    shaped(['##'], { '#': p }, w.id + '_pressure_plate', 1, 'redstone');
    shaped(['###', '###', ' S '], { '#': p, S: 'stick' }, w.id + '_sign', 3, 'block');
    shaped(['C C', '###', '###'], { '#': p, C: 'chain' }, w.id + '_hanging_sign', 6, 'block');
    shaped(['# #', '###'], { '#': p }, w.id + '_boat', 1, 'transport');
    shapeless([w.id + '_boat', 'chest'], w.id + '_chest_boat', 1, 'transport');
  });
  ['crimson', 'warped'].forEach(function (id) {
    var p = id + '_planks';
    shapeless([id + '_stem'], p, 4, 'block');
    shapeless([id + '_hyphae'], p, 4, 'block');
    shaped(['#  ', '## ', '###'], { '#': p }, id + '_stairs', 4, 'block');
    shaped(['###'], { '#': p }, id + '_slab', 6, 'block');
    shaped(['#S#', '#S#'], { '#': p, S: 'stick' }, id + '_fence', 3, 'block');
    shaped(['S#S', 'S#S'], { '#': p, S: 'stick' }, id + '_fence_gate', 1, 'block');
    shaped(['##', '##', '##'], { '#': p }, id + '_door', 3, 'block');
    shaped(['###', '###'], { '#': p }, id + '_trapdoor', 2, 'block');
    shapeless([p], id + '_button', 1, 'redstone');
    shaped(['##'], { '#': p }, id + '_pressure_plate', 1, 'redstone');
    shaped(['###', '###', ' S '], { '#': p, S: 'stick' }, id + '_sign', 3, 'block');
    shaped(['C C', '###', '###'], { '#': p, C: 'chain' }, id + '_hanging_sign', 6, 'block');
  });
  shapeless(['bamboo_block'], 'bamboo_planks', 2, 'block');
  shapeless(['stripped_bamboo_block'], 'bamboo_planks', 2, 'block');
  shaped(['##', '##'], { '#': 'bamboo_slab' }, 'bamboo_mosaic', 1, 'block');
  defBlock('bamboo_stairs', '竹階梯'); defBlock('bamboo_slab', '竹半磚');
  defBlock('bamboo_fence', '竹柵欄'); defBlock('bamboo_fence_gate', '竹柵欄門');
  defBlock('bamboo_door', '竹門'); defBlock('bamboo_trapdoor', '竹地板門');
  defBlock('bamboo_button', '竹按鈕'); defBlock('bamboo_pressure_plate', '竹壓力板');
  defItem('bamboo_sign', '竹告示牌', { category: 'block', block: true, maxStack: 16 });
  defItem('bamboo_hanging_sign', '竹懸掛式告示牌', { category: 'block', block: true, maxStack: 16 });
  defItem('bamboo_raft', '竹筏', { category: 'transport', maxStack: 1 });
  defItem('bamboo_chest_raft', '運輸竹筏', { category: 'transport', maxStack: 1 });
  shaped(['#  ', '## ', '###'], { '#': 'bamboo_planks' }, 'bamboo_stairs', 4, 'block');
  shaped(['###'], { '#': 'bamboo_planks' }, 'bamboo_slab', 6, 'block');
  shaped(['#S#', '#S#'], { '#': 'bamboo_planks', S: 'stick' }, 'bamboo_fence', 3, 'block');
  shaped(['S#S', 'S#S'], { '#': 'bamboo_planks', S: 'stick' }, 'bamboo_fence_gate', 1, 'block');
  shaped(['##', '##', '##'], { '#': 'bamboo_planks' }, 'bamboo_door', 3, 'block');
  shaped(['###', '###'], { '#': 'bamboo_planks' }, 'bamboo_trapdoor', 2, 'block');
  shapeless(['bamboo_planks'], 'bamboo_button', 1, 'redstone');
  shaped(['##'], { '#': 'bamboo_planks' }, 'bamboo_pressure_plate', 1, 'redstone');
  shaped(['###', '###', ' S '], { '#': 'bamboo_planks', S: 'stick' }, 'bamboo_sign', 3, 'block');
  shaped(['# #', '###'], { '#': 'bamboo_planks' }, 'bamboo_raft', 1, 'transport');
  shapeless(['bamboo_raft', 'chest'], 'bamboo_chest_raft', 1, 'transport');

  /* --- basics --- */
  shaped(['#', '#'], { '#': ANY_PLANKS }, 'stick', 4, 'material');
  shaped(['##', '##'], { '#': ANY_PLANKS }, 'crafting_table', 1, 'block');
  shaped(['###', '# #', '###'], { '#': 'cobblestone' }, 'furnace', 1, 'block');
  shaped(['###', '# #', '###'], { '#': ['cobblestone', 'cobbled_deepslate', 'blackstone'] },
    'furnace', 1, 'block');
  shaped(['###', '# #', '###'], { '#': ANY_PLANKS }, 'chest', 1, 'block');
  shaped(['#S#', 'S S', '#S#'], { '#': ANY_PLANKS, S: 'stick' }, 'barrel', 1, 'block');
  shaped(['###', 'BBB', '###'], { '#': ANY_PLANKS, B: 'book' }, 'bookshelf', 1, 'block');
  shaped(['# #', '# #', '###'], { '#': ANY_PLANKS }, 'ladder', 3, 'block');
  shaped(['S', 'C'], { S: 'stick', C: ANY_COAL }, 'torch', 4, 'block');
  shaped(['C', 'S'], { S: 'stick', C: ANY_COAL }, 'torch', 4, 'block');
  shaped(['S', 'C', 'S'], { S: 'soul_sand', C: ANY_COAL }, 'soul_torch', 4, 'block');
  shaped(['# #', ' # '], { '#': ANY_PLANKS }, 'bowl', 4, 'misc');
  shaped(['# #', ' # '], { '#': 'glass' }, 'glass_bottle', 3, 'misc');
  shaped(['# #', ' # '], { '#': 'brick' }, 'flower_pot', 1, 'block');
  shaped(['SSS', 'SLS', 'SSS'], { S: 'stick', L: 'leather' }, 'item_frame', 1, 'misc');
  shapeless(['item_frame', 'glow_ink_sac'], 'glow_item_frame', 1, 'misc');
  shaped(['SSS', 'SWS', 'SSS'], { S: 'stick', W: ANY_WOOL }, 'painting', 1, 'misc');
  shaped(['S S', ' S ', 'SSS'], { S: 'stick' }, 'armor_stand', 1, 'misc');
  shaped(['SS ', 'SS ', '  S'], { S: 'string' }, 'lead', 2, 'misc');
  shapeless(['string', 'string', 'string', 'string'], 'white_wool', 1, 'block');
  shaped(['###', '###', '###'], { '#': 'string' }, 'white_wool', 1, 'block');

  /* --- tools & weapons by tier --- */
  var TOOL_PATTERNS = {
    pickaxe: ['MMM', ' S ', ' S '],
    axe: ['MM', 'MS', ' S'],
    shovel: ['M', 'S', 'S'],
    sword: ['M', 'M', 'S'],
    hoe: ['MM', ' S', ' S']
  };
  TOOL_TIERS.forEach(function (tier) {
    if (tier.id === 'netherite') return; /* upgrade recipes below */
    var material = tier.id === 'wooden' ? ANY_PLANKS
      : (tier.id === 'stone' ? ANY_STONE_TOOL_MAT : tier.material);
    TOOL_KINDS.forEach(function (kind) {
      shaped(TOOL_PATTERNS[kind.id], { M: material, S: 'stick' },
        tier.id + '_' + kind.id, 1, kind.id === 'sword' ? 'weapon' : 'tool');
    });
  });
  TOOL_KINDS.forEach(function (kind) {
    shapeless(['diamond_' + kind.id, 'netherite_ingot'],
      'netherite_' + kind.id, 1, kind.id === 'sword' ? 'weapon' : 'tool');
  });
  shaped([' ST', 'S T', ' ST'], { S: 'stick', T: 'string' }, 'bow', 1, 'weapon');
  shaped(['F', 'S', 'E'], { F: 'flint', S: 'stick', E: 'feather' }, 'arrow', 4, 'weapon');
  shaped(['GGG', 'GAG', 'GGG'], { G: 'glowstone_dust', A: 'arrow' }, 'spectral_arrow', 2, 'weapon');
  shaped(['#I#', '###', ' # '], { '#': ANY_PLANKS, I: 'iron_ingot' }, 'shield', 1, 'weapon');
  shaped(['I T', 'SKI', ' S '], { I: 'iron_ingot', T: 'string', S: 'stick', K: 'tripwire_hook' },
    'crossbow', 1, 'weapon');
  shaped(['  S', ' ST', 'S T'], { S: 'stick', T: 'string' }, 'fishing_rod', 1, 'tool');
  shapeless(['fishing_rod', 'carrot'], 'carrot_on_a_stick', 1, 'tool');
  shapeless(['fishing_rod', 'warped_fungus'], 'warped_fungus_on_a_stick', 1, 'tool');
  shaped([' I', 'I '], { I: 'iron_ingot' }, 'shears', 1, 'tool');
  shapeless(['iron_ingot', 'flint'], 'flint_and_steel', 1, 'tool');
  shaped(['I I', ' I '], { I: 'iron_ingot' }, 'bucket', 1, 'tool');
  shaped(['F', 'S', 'C'], { F: 'feather', S: 'stick', C: 'copper_ingot' }, 'brush', 1, 'tool');
  shaped([' A ', ' C ', ' C '], { A: 'amethyst_shard', C: 'copper_ingot' }, 'spyglass', 1, 'tool');
  shaped([' I ', 'IRI', ' I '], { I: 'iron_ingot', R: 'redstone' }, 'compass', 1, 'tool');
  shaped([' E ', 'ECE', ' E '], { E: 'echo_shard', C: 'compass' }, 'recovery_compass', 1, 'tool');
  shaped([' G ', 'GRG', ' G '], { G: 'gold_ingot', R: 'redstone' }, 'clock', 1, 'tool');
  shaped(['PPP', 'PCP', 'PPP'], { P: 'paper', C: 'compass' }, 'filled_map', 1, 'tool');
  shaped(['PPP', 'PPP', 'PPP'], { P: 'paper' }, 'map', 1, 'tool');

  /* --- armour by material --- */
  var ARMOR_PATTERNS = {
    helmet: ['MMM', 'M M'],
    chestplate: ['M M', 'MMM', 'MMM'],
    leggings: ['MMM', 'M M', 'M M'],
    boots: ['M M', 'M M']
  };
  ARMOR_MATERIALS.forEach(function (mat) {
    if (mat.id === 'netherite') return;
    ARMOR_SLOTS.forEach(function (slot) {
      shaped(ARMOR_PATTERNS[slot], { M: mat.material },
        mat.id + '_' + slot, 1, 'armor');
    });
  });
  ARMOR_SLOTS.forEach(function (slot) {
    shapeless(['diamond_' + slot, 'netherite_ingot'],
      'netherite_' + slot, 1, 'armor');
  });
  shaped(['SSS', 'S S'], { S: 'turtle_scute' }, 'turtle_helmet', 1, 'armor');

  /* --- coloured families --- */
  COLORS.forEach(function (c) {
    shapeless([ANY_WOOL, c.dye], c.id + '_wool', 1, 'block');
    shaped(['##'], { '#': c.id + '_wool' }, c.id + '_carpet', 3, 'block');
    shapeless([c.id + '_carpet', c.dye], c.id + '_carpet', 1, 'block');
    shaped(['WWW', '###'], { W: c.id + '_wool', '#': ANY_PLANKS }, c.id + '_bed', 1, 'block');
    shaped(['GGG', 'GDG', 'GGG'], { G: 'glass', D: c.dye }, c.id + '_stained_glass', 8, 'block');
    shaped(['###', '###'], { '#': c.id + '_stained_glass' }, c.id + '_stained_glass_pane', 16, 'block');
    shapeless([
      { id: 'sand', count: 4 }, { id: 'gravel', count: 4 }, c.dye
    ], c.id + '_concrete_powder', 8, 'block');
    shaped(['TTT', 'TDT', 'TTT'], { T: 'terracotta', D: c.dye }, c.id + '_terracotta', 8, 'block');
    shaped(['WWW', 'WWW', ' S '], { W: c.id + '_wool', S: 'stick' }, c.id + '_banner', 1, 'block');
    shapeless(['candle', c.dye], c.id + '_candle', 1, 'block');
    shapeless(['shulker_box', c.dye], c.id + '_shulker_box', 1, 'block');
  });
  shaped(['###', '###'], { '#': 'glass' }, 'glass_pane', 16, 'block');
  shapeless(['string', 'honeycomb'], 'candle', 1, 'block');
  shaped(['S', 'B', 'S'], { S: 'shulker_shell', B: 'chest' }, 'shulker_box', 1, 'block');

  /* dye mixing & dye sources */
  shapeless(['red_dye', 'yellow_dye'], 'orange_dye', 2, 'material');
  shapeless(['red_dye', 'white_dye'], 'pink_dye', 2, 'material');
  shapeless(['blue_dye', 'white_dye'], 'light_blue_dye', 2, 'material');
  shapeless(['blue_dye', 'green_dye'], 'cyan_dye', 2, 'material');
  shapeless(['blue_dye', 'red_dye'], 'purple_dye', 2, 'material');
  shapeless(['purple_dye', 'pink_dye'], 'magenta_dye', 2, 'material');
  shapeless(['magenta_dye', 'pink_dye'], 'magenta_dye', 2, 'material');
  shapeless(['green_dye', 'white_dye'], 'lime_dye', 2, 'material');
  shapeless(['black_dye', 'white_dye'], 'gray_dye', 2, 'material');
  shapeless(['gray_dye', 'white_dye'], 'light_gray_dye', 2, 'material');
  shapeless(['black_dye', 'white_dye', 'white_dye'], 'light_gray_dye', 3, 'material');
  shapeless(['bone_meal'], 'white_dye', 1, 'material');
  shapeless(['ink_sac'], 'black_dye', 1, 'material');
  shapeless(['lapis_lazuli'], 'blue_dye', 1, 'material');
  shapeless(['cocoa_beans'], 'brown_dye', 1, 'material');
  shapeless(['poppy'], 'red_dye', 1, 'material');
  shapeless(['dandelion'], 'yellow_dye', 1, 'material');
  shapeless(['cornflower'], 'blue_dye', 1, 'material');
  shapeless(['lily_of_the_valley'], 'white_dye', 1, 'material');
  shapeless(['blue_orchid'], 'light_blue_dye', 1, 'material');
  shapeless(['allium'], 'magenta_dye', 1, 'material');
  shapeless(['azure_bluet'], 'light_gray_dye', 1, 'material');
  shapeless(['oxeye_daisy'], 'light_gray_dye', 1, 'material');
  shapeless(['red_tulip'], 'red_dye', 1, 'material');
  shapeless(['orange_tulip'], 'orange_dye', 1, 'material');
  shapeless(['white_tulip'], 'light_gray_dye', 1, 'material');
  shapeless(['pink_tulip'], 'pink_dye', 1, 'material');
  shapeless(['wither_rose'], 'black_dye', 1, 'material');
  shapeless(['sunflower'], 'yellow_dye', 2, 'material');
  shapeless(['lilac'], 'magenta_dye', 2, 'material');
  shapeless(['rose_bush'], 'red_dye', 2, 'material');
  shapeless(['peony'], 'pink_dye', 2, 'material');
  shapeless(['beetroot'], 'red_dye', 1, 'material');
  shapeless(['sweet_berries'], 'red_dye', 1, 'material');
  shapeless(['glow_ink_sac'], 'white_dye', 1, 'material');
  shapeless(['pitcher_plant'], 'cyan_dye', 2, 'material');
  shapeless(['torchflower'], 'orange_dye', 1, 'material');
  shapeless(['sea_pickle'], 'lime_dye', 1, 'material');

  /* --- storage blocks 9 <-> 1 and nuggets --- */
  [
    ['iron_ingot', 'iron_block'], ['gold_ingot', 'gold_block'],
    ['copper_ingot', 'copper_block'], ['diamond', 'diamond_block'],
    ['emerald', 'emerald_block'], ['lapis_lazuli', 'lapis_block'],
    ['redstone', 'redstone_block'], ['coal', 'coal_block'],
    ['netherite_ingot', 'netherite_block'], ['raw_iron', 'raw_iron_block'],
    ['raw_gold', 'raw_gold_block'], ['raw_copper', 'raw_copper_block'],
    ['wheat', 'hay_block'], ['bone_meal', 'bone_block'],
    ['dried_kelp', 'dried_kelp_block'], ['slime_ball', 'slime_block'],
    ['honeycomb', 'honeycomb_block'], ['amethyst_shard', 'amethyst_block'],
    ['bamboo', 'bamboo_block'], ['melon_slice', 'melon'],
    ['snowball', 'snow_block'], ['clay_ball', 'clay'],
    ['glowstone_dust', 'glowstone'], ['prismarine_shard', 'prismarine'],
    ['nether_wart', 'nether_wart_block'], ['magma_cream', 'magma_block']
  ].forEach(function (pair) {
    shaped(['###', '###', '###'], { '#': pair[0] }, pair[1], 1, 'block');
    shapeless([pair[1]], pair[0], 9, 'material');
  });
  shaped(['##', '##'], { '#': 'quartz' }, 'quartz_block', 1, 'block');
  shaped(['##', '##'], { '#': 'glowstone_dust' }, 'glowstone', 1, 'block');
  shaped(['##', '##'], { '#': 'prismarine_shard' }, 'prismarine', 1, 'block');
  shaped(['###', '###', '###'], { '#': 'prismarine_crystals' }, 'sea_lantern', 1, 'block');
  shaped([' P ', 'PSP', ' P '], { P: 'prismarine_shard', S: 'prismarine_crystals' },
    'sea_lantern', 1, 'block');
  shaped(['###', '#C#', '###'], { '#': 'prismarine_shard', C: 'prismarine_crystals' },
    'dark_prismarine', 1, 'block');
  shapeless(['iron_ingot'], 'iron_nugget', 9, 'material');
  shaped(['###', '###', '###'], { '#': 'iron_nugget' }, 'iron_ingot', 1, 'material');
  shapeless(['gold_ingot'], 'gold_nugget', 9, 'material');
  shaped(['###', '###', '###'], { '#': 'gold_nugget' }, 'gold_ingot', 1, 'material');
  shapeless([
    { id: 'netherite_scrap', count: 4 }, { id: 'gold_ingot', count: 4 }
  ], 'netherite_ingot', 1, 'material');
  shapeless(['bone'], 'bone_meal', 3, 'material');
  shapeless(['blaze_rod'], 'blaze_powder', 2, 'material');
  shapeless(['blaze_powder', 'ender_pearl'], 'eye_of_ender', 1, 'material');
  shapeless(['spider_eye', 'brown_mushroom', 'sugar'], 'fermented_spider_eye', 1, 'material');
  shapeless(['slime_ball', 'blaze_powder'], 'magma_cream', 1, 'material');
  shaped(['GGG', 'GMG', 'GGG'], { G: 'gold_nugget', M: 'melon_slice' },
    'glistering_melon_slice', 1, 'material');
  shaped(['GGG', 'GAG', 'GGG'], { G: 'gold_ingot', A: 'apple' }, 'golden_apple', 1, 'food');
  shaped(['GGG', 'GCG', 'GGG'], { G: 'gold_nugget', C: 'carrot' }, 'golden_carrot', 1, 'food');

  /* --- stone & mineral building variants --- */
  shaped(['##', '##'], { '#': 'stone' }, 'stone_bricks', 4, 'block');
  shapeless(['stone_bricks', 'vine'], 'mossy_stone_bricks', 1, 'block');
  shapeless(['cobblestone', 'vine'], 'mossy_cobblestone', 1, 'block');
  shaped(['##', '##'], { '#': 'granite' }, 'polished_granite', 4, 'block');
  shaped(['##', '##'], { '#': 'diorite' }, 'polished_diorite', 4, 'block');
  shaped(['##', '##'], { '#': 'andesite' }, 'polished_andesite', 4, 'block');
  shaped(['DQ', 'QD'], { D: 'diorite', Q: 'quartz' }, 'granite', 1, 'block');
  shaped(['C C', ' Q ', 'C C'], { C: 'cobblestone', Q: 'quartz' }, 'diorite', 2, 'block');
  shaped(['CD', 'DC'], { C: 'cobblestone', D: 'diorite' }, 'andesite', 2, 'block');
  shaped(['##', '##'], { '#': 'brick' }, 'bricks', 4, 'block');
  shaped(['##', '##'], { '#': 'nether_brick' }, 'nether_bricks', 4, 'block');
  shaped(['BN', 'NB'], { B: 'nether_brick', N: 'nether_wart' }, 'red_nether_bricks', 1, 'block');
  shaped(['##', '##'], { '#': 'sand' }, 'sandstone', 1, 'block');
  shaped(['##', '##'], { '#': 'red_sand' }, 'red_sandstone', 1, 'block');
  shaped(['##', '##'], { '#': 'sandstone_slab' }, 'chiseled_sandstone', 1, 'block');
  shaped(['##', '##'], { '#': 'red_sandstone_slab' }, 'chiseled_red_sandstone', 1, 'block');
  shaped(['##', '##'], { '#': 'quartz_block' }, 'quartz_bricks', 4, 'block');
  shaped(['##', '##'], { '#': 'quartz_slab' }, 'chiseled_quartz_block', 1, 'block');
  shaped(['#', '#', '#'], { '#': 'quartz_block' }, 'quartz_pillar', 2, 'block');
  shaped(['##', '##'], { '#': 'purpur_block' }, 'purpur_bricks', 4, 'block');
  defBlock('purpur_bricks', '紫珀磚');
  shaped(['#', '#', '#'], { '#': 'purpur_block' }, 'purpur_pillar', 2, 'block');
  shaped(['###', '###', '###'], { '#': 'prismarine_shard' }, 'prismarine_bricks', 1, 'block');
  shaped(['##', '##'], { '#': 'end_stone' }, 'end_stone_bricks', 4, 'block');
  shaped(['##', '##'], { '#': 'cobbled_deepslate' }, 'polished_deepslate', 4, 'block');
  shaped(['##', '##'], { '#': 'polished_deepslate' }, 'deepslate_bricks', 4, 'block');
  shaped(['##', '##'], { '#': 'deepslate_bricks' }, 'deepslate_tiles', 4, 'block');
  shaped(['##', '##'], { '#': 'blackstone' }, 'polished_blackstone', 4, 'block');
  shaped(['##', '##'], { '#': 'polished_blackstone' }, 'polished_blackstone_bricks', 4, 'block');
  shaped(['##', '##'], { '#': 'basalt' }, 'polished_basalt', 4, 'block');
  shaped(['##', '##'], { '#': 'tuff' }, 'polished_tuff', 4, 'block');
  shaped(['##', '##'], { '#': 'polished_tuff' }, 'tuff_bricks', 4, 'block');
  shaped(['##', '##'], { '#': 'mud_brick' }, 'mud_bricks', 4, 'block');
  defItem('mud_brick', '泥磚（材料）', { category: 'material' });
  shapeless(['mud', 'wheat'], 'packed_mud', 1, 'block');
  shaped(['##', '##'], { '#': 'packed_mud' }, 'mud_bricks', 4, 'block');
  shaped(['DG', 'GD'], { D: 'dirt', G: 'gravel' }, 'coarse_dirt', 4, 'block');
  shapeless(['dirt', 'spruce_leaves'], 'podzol', 1, 'block');
  shapeless(['dirt', 'hanging_roots'], 'rooted_dirt', 1, 'block');
  shaped(['II', 'II'], { I: 'ice' }, 'packed_ice', 1, 'block');
  shaped(['II', 'II'], { I: 'packed_ice' }, 'blue_ice', 1, 'block');
  shaped(['SS', 'SS'], { S: 'snowball' }, 'snow_block', 1, 'block');
  shaped(['###'], { '#': 'snow_block' }, 'snow', 6, 'block');
  shaped(['SS', 'SS'], { S: 'string' }, 'white_wool', 1, 'block');
  shaped(['###', '###'], { '#': 'iron_ingot' }, 'iron_bars', 16, 'block');
  shaped(['I', 'N', 'I'], { I: 'iron_ingot', N: 'iron_nugget' }, 'chain', 1, 'block');
  shaped(['III', 'I I', 'III'], { I: 'iron_ingot' }, 'iron_door', 3, 'block');
  shaped(['II', 'II'], { I: 'iron_ingot' }, 'iron_trapdoor', 1, 'block');

  /* stairs / slabs / walls for mineral bases */
  [
    ['cobblestone', 'cobblestone'], ['mossy_cobblestone', 'mossy_cobblestone'],
    ['stone', 'stone'], ['smooth_stone', 'smooth_stone'],
    ['stone_brick', 'stone_bricks'], ['mossy_stone_brick', 'mossy_stone_bricks'],
    ['granite', 'granite'], ['polished_granite', 'polished_granite'],
    ['diorite', 'diorite'], ['polished_diorite', 'polished_diorite'],
    ['andesite', 'andesite'], ['polished_andesite', 'polished_andesite'],
    ['cobbled_deepslate', 'cobbled_deepslate'],
    ['polished_deepslate', 'polished_deepslate'],
    ['deepslate_brick', 'deepslate_bricks'], ['deepslate_tile', 'deepslate_tiles'],
    ['brick', 'bricks'], ['mud_brick', 'mud_bricks'],
    ['sandstone', 'sandstone'], ['smooth_sandstone', 'smooth_sandstone'],
    ['cut_sandstone', 'cut_sandstone'], ['red_sandstone', 'red_sandstone'],
    ['smooth_red_sandstone', 'smooth_red_sandstone'],
    ['cut_red_sandstone', 'cut_red_sandstone'],
    ['nether_brick', 'nether_bricks'], ['red_nether_brick', 'red_nether_bricks'],
    ['blackstone', 'blackstone'], ['polished_blackstone', 'polished_blackstone'],
    ['polished_blackstone_brick', 'polished_blackstone_bricks'],
    ['end_stone_brick', 'end_stone_bricks'], ['prismarine', 'prismarine'],
    ['prismarine_brick', 'prismarine_bricks'], ['dark_prismarine', 'dark_prismarine'],
    ['quartz', 'quartz_block'], ['smooth_quartz', 'smooth_quartz'],
    ['purpur', 'purpur_block'], ['cut_copper', 'cut_copper'],
    ['tuff', 'tuff'], ['polished_tuff', 'polished_tuff'],
    ['tuff_brick', 'tuff_bricks']
  ].forEach(function (pair) {
    var prefix = pair[0];
    var base = pair[1];
    shaped(['#  ', '## ', '###'], { '#': base }, prefix + '_stairs', 4, 'block');
    shaped(['###'], { '#': base }, prefix + '_slab', 6, 'block');
    shaped(['###', '###'], { '#': base }, prefix + '_wall', 6, 'block');
  });

  /* --- workstations & utility blocks --- */
  shaped(['III', 'IFI', 'SSS'], { I: 'iron_ingot', F: 'furnace', S: 'smooth_stone' },
    'blast_furnace', 1, 'block');
  shaped([' S ', 'SFS', ' S '], { S: ANY_LOG, F: 'furnace' }, 'smoker', 1, 'block');
  shaped([' B ', 'DOD', 'OOO'], { B: 'book', D: 'diamond', O: 'obsidian' },
    'enchanting_table', 1, 'block');
  shaped(['BBB', ' I ', 'III'], { B: 'iron_block', I: 'iron_ingot' }, 'anvil', 1, 'block');
  shaped(['S S', '# #', '###'], { S: 'stick', '#': ANY_PLANKS }, 'grindstone', 1, 'block');
  shaped(['S S', 'I I', '###'], { S: 'stick', I: 'iron_ingot', '#': ANY_PLANKS },
    'grindstone', 1, 'block');
  shaped([' I ', 'SSS'], { I: 'iron_ingot', S: 'stone' }, 'stonecutter', 1, 'block');
  shaped(['SS', '##'], { S: 'string', '#': ANY_PLANKS }, 'loom', 1, 'block');
  shaped(['PG', '##', '##'], { P: 'paper', G: 'glass_pane', '#': ANY_PLANKS },
    'cartography_table', 1, 'block');
  shaped(['FF', '##', '##'], { F: 'flint', '#': ANY_PLANKS }, 'fletching_table', 1, 'block');
  shaped(['II', '##', '##'], { I: 'iron_ingot', '#': ANY_PLANKS }, 'smithing_table', 1, 'block');
  shaped(['# #', '# #', '###'], { '#': ANY_PLANKS }, 'composter', 1, 'block');
  shaped(['###', 'HHH', '###'], { '#': ANY_PLANKS, H: 'honeycomb' }, 'beehive', 1, 'block');
  shaped([' S ', 'SCS', 'LLL'], { S: 'stick', C: ANY_COAL, L: ANY_LOG }, 'campfire', 1, 'block');
  shaped([' S ', 'STS', 'LLL'], { S: 'stick', T: 'soul_torch', L: ANY_LOG },
    'soul_campfire', 1, 'block');
  shaped(['NNN', 'NTN', 'NNN'], { N: 'iron_nugget', T: 'torch' }, 'lantern', 1, 'block');
  shaped(['NNN', 'NTN', 'NNN'], { N: 'iron_nugget', T: 'soul_torch' }, 'soul_lantern', 1, 'block');
  shaped([' B ', 'CCC'], { B: 'blaze_rod', C: 'cobblestone' }, 'brewing_stand', 1, 'block');
  shaped(['I I', 'I I', 'III'], { I: 'iron_ingot' }, 'cauldron', 1, 'block');
  shaped(['OOO', 'OEO', 'OOO'], { O: 'obsidian', E: 'eye_of_ender' }, 'ender_chest', 1, 'block');
  shapeless(['chest', 'tripwire_hook'], 'trapped_chest', 1, 'block');
  shaped([' P ', 'NSN', 'OOO'], { P: 'prismarine_crystals', N: 'nautilus_shell', S: 'heart_of_the_sea', O: 'nautilus_shell' },
    'conduit', 1, 'block');
  shaped(['GGG', 'GSG', 'OOO'], { G: 'glass', S: 'nether_star', O: 'obsidian' }, 'beacon', 1, 'block');
  defItem('nether_star', '地獄之星', { category: 'material' });
  shaped(['OOO', 'OGO', 'OOO'], { O: 'crying_obsidian', G: 'glowstone' }, 'respawn_anchor', 1, 'block');
  shaped(['SSS', 'SNS', 'SSS'], { S: 'chiseled_stone_bricks', N: 'netherite_ingot' },
    'lodestone', 1, 'block');
  shaped(['#B#', '#B#', '###'], { '#': ANY_PLANKS, B: 'book' }, 'chiseled_bookshelf', 1, 'block');
  shaped([' B ', 'B B', ' B '], { B: 'brick' }, 'decorated_pot', 1, 'block');
  shaped(['BSB', 'B B', 'B B'], { B: 'bamboo', S: 'string' }, 'scaffolding', 6, 'block');

  /* --- redstone --- */
  shaped(['R', 'S'], { R: 'redstone', S: 'stick' }, 'redstone_torch', 1, 'redstone');
  shaped(['TRT', 'SSS'], { T: 'redstone_torch', R: 'redstone', S: 'stone' },
    'repeater', 1, 'redstone');
  shaped([' T ', 'TQT', 'SSS'], { T: 'redstone_torch', Q: 'quartz', S: 'stone' },
    'comparator', 1, 'redstone');
  shaped(['S', 'C'], { S: 'stick', C: 'cobblestone' }, 'lever', 1, 'redstone');
  shapeless(['stone'], 'stone_button', 1, 'redstone');
  shapeless(['polished_blackstone'], 'polished_blackstone_button', 1, 'redstone');
  shaped(['##'], { '#': 'stone' }, 'stone_pressure_plate', 1, 'redstone');
  shaped(['##'], { '#': 'polished_blackstone' }, 'polished_blackstone_pressure_plate', 1, 'redstone');
  shaped(['##'], { '#': 'gold_ingot' }, 'light_weighted_pressure_plate', 1, 'redstone');
  shaped(['##'], { '#': 'iron_ingot' }, 'heavy_weighted_pressure_plate', 1, 'redstone');
  shaped(['PPP', 'CIC', 'CRC'], { P: ANY_PLANKS, C: 'cobblestone', I: 'iron_ingot', R: 'redstone' },
    'piston', 1, 'redstone');
  shapeless(['piston', 'slime_ball'], 'sticky_piston', 1, 'redstone');
  shaped(['CCC', 'CBC', 'CRC'], { C: 'cobblestone', B: 'bow', R: 'redstone' },
    'dispenser', 1, 'redstone');
  shaped(['CCC', 'C C', 'CRC'], { C: 'cobblestone', R: 'redstone' }, 'dropper', 1, 'redstone');
  shaped(['I I', 'ICI', ' I '], { I: 'iron_ingot', C: 'chest' }, 'hopper', 1, 'redstone');
  shaped(['CCC', 'RRQ', 'CCC'], { C: 'cobblestone', R: 'redstone', Q: 'quartz' },
    'observer', 1, 'redstone');
  shaped(['RRR', 'RGR', 'RRR'], { R: 'redstone', G: 'glowstone' }, 'redstone_lamp', 1, 'redstone');
  shaped([' H ', 'R R', ' H '], { H: 'hay_block', R: 'redstone' }, 'target', 1, 'redstone');
  shaped(['I', 'S', 'P'], { I: 'iron_ingot', S: 'stick', P: ANY_PLANKS },
    'tripwire_hook', 2, 'redstone');
  shaped(['GGG', 'QQQ', 'SSS'], { G: 'glass', Q: 'quartz', S: ANY_PLANKS },
    'daylight_detector', 1, 'redstone');
  shaped(['###', '#R#', '###'], { '#': ANY_PLANKS, R: 'redstone' }, 'note_block', 1, 'redstone');
  shaped(['###', '#D#', '###'], { '#': ANY_PLANKS, D: 'diamond' }, 'jukebox', 1, 'block');
  shaped(['GRG', 'RGR', 'GRG'], { G: 'gunpowder', R: ANY_SAND }, 'tnt', 1, 'redstone');
  shaped(['I I', 'ISI', 'I I'], { I: 'iron_ingot', S: 'stick' }, 'rail', 16, 'transport');
  shaped(['I I', 'IRI', 'ISI'], { I: 'gold_ingot', R: 'redstone', S: 'stick' },
    'powered_rail', 6, 'transport');
  shaped(['I I', 'IPI', 'IRI'], { I: 'iron_ingot', P: 'stone_pressure_plate', R: 'redstone' },
    'detector_rail', 6, 'transport');
  shaped(['ISI', 'IRI', 'ISI'], { I: 'iron_ingot', S: 'stick', R: 'redstone_torch' },
    'activator_rail', 6, 'transport');
  shaped(['I I', 'III'], { I: 'iron_ingot' }, 'minecart', 1, 'transport');
  shapeless(['minecart', 'chest'], 'chest_minecart', 1, 'transport');
  shapeless(['minecart', 'furnace'], 'furnace_minecart', 1, 'transport');
  shapeless(['minecart', 'tnt'], 'tnt_minecart', 1, 'transport');
  shapeless(['minecart', 'hopper'], 'hopper_minecart', 1, 'transport');
  shaped(['CCC', 'CRC', 'CCC'], { C: 'copper_ingot', R: 'redstone' }, 'copper_bulb', 4, 'redstone');
  shaped(['CCC', 'C C', 'CCC'], { C: 'copper_block' }, 'copper_grate', 4, 'block');
  shaped(['CC', 'CC', 'CC'], { C: 'copper_ingot' }, 'copper_door', 3, 'block');
  shaped(['CC', 'CC'], { C: 'copper_ingot' }, 'copper_trapdoor', 2, 'block');
  shaped(['CC', 'CC'], { C: 'cut_copper_slab' }, 'chiseled_copper', 1, 'block');
  shaped(['III', 'ICI', 'IRI'], { I: 'iron_ingot', C: 'crafting_table', R: 'redstone' },
    'crafter', 1, 'redstone');

  /* --- food & farming --- */
  shaped(['WWW'], { W: 'wheat' }, 'bread', 1, 'food');
  shaped(['WCW'], { W: 'wheat', C: 'cocoa_beans' }, 'cookie', 8, 'food');
  shaped(['MMM', 'SES', 'WWW'], { M: 'milk_bucket', S: 'sugar', E: 'egg', W: 'wheat' },
    'cake', 1, 'food');
  shapeless(['pumpkin', 'sugar', 'egg'], 'pumpkin_pie', 1, 'food');
  shapeless(['brown_mushroom', 'red_mushroom', 'bowl'], 'mushroom_stew', 1, 'food');
  shapeless([
    { id: 'beetroot', count: 6 }, 'bowl'
  ], 'beetroot_soup', 1, 'food');
  shapeless(['cooked_rabbit', 'carrot', 'baked_potato', 'brown_mushroom', 'bowl'],
    'rabbit_stew', 1, 'food');
  shapeless(['red_mushroom', 'brown_mushroom', 'bowl', 'dandelion'],
    'suspicious_stew', 1, 'food');
  shapeless(['sugar_cane'], 'sugar', 1, 'material');
  shaped(['SSS'], { S: 'sugar_cane' }, 'paper', 3, 'material');
  shapeless(['paper', 'paper', 'paper', 'leather'], 'book', 1, 'material');
  shapeless(['book', 'ink_sac', 'feather'], 'writable_book', 1, 'material');

  /* --- misc crafting --- */
  shapeless(['gunpowder', 'blaze_powder', ANY_COAL], 'fire_charge', 3, 'weapon');
  shaped([' P ', 'PGP', ' P '], { P: 'paper', G: 'gunpowder' }, 'firework_rocket', 3, 'misc');
  shapeless(['gunpowder', 'red_dye'], 'firework_star', 1, 'misc');
  shapeless(['gunpowder', 'blue_dye'], 'firework_star', 1, 'misc');
  shapeless(['gunpowder', 'green_dye'], 'firework_star', 1, 'misc');
  shapeless(['gunpowder', 'diamond'], 'firework_star', 1, 'misc');
  shapeless(['gunpowder', 'glowstone_dust'], 'firework_star', 1, 'misc');
  shapeless(['gunpowder', 'gold_nugget'], 'firework_star', 1, 'misc');
  shaped(['LLL', 'LLL', 'LLL'], { L: 'rabbit_hide' }, 'leather', 1, 'material');
  shapeless(['pumpkin'], 'pumpkin_seeds', 4, 'material');
  shapeless(['melon'], 'melon_seeds', 1, 'material');
  shapeless(['melon_slice'], 'melon_seeds', 1, 'material');

  V.RECIPES = RECIPES;

  /* Concrete powder hardens on contact with water (not a grid recipe,
   * but UI/world code needs the mapping in one place). */
  function hardenedConcrete(powderId) {
    if (typeof powderId !== 'string') return null;
    var m = /^(.+)_concrete_powder$/.exec(powderId);
    return m ? m[1] + '_concrete' : null;
  }
  V.hardenedConcrete = hardenedConcrete;
  V.concretePowderFor = function (concreteId) {
    var m = /^(.+)_concrete$/.exec(String(concreteId || ''));
    return m ? m[1] + '_concrete_powder' : null;
  };

  /* ------------------------------------------------------------------ *
   * Recipe matching
   * ------------------------------------------------------------------ */

  function gridSize(grid) {
    if (!isArr(grid)) return 0;
    if (grid.length === 4) return 2;
    if (grid.length === 9) return 3;
    if (grid.length === 1) return 1;
    return 0;
  }

  /* Accept a grid of stacks, bare id strings, or nulls. */
  function gridIds(grid) {
    return grid.map(function (cell) {
      if (!cell) return null;
      if (typeof cell === 'string') return cell;
      if (isObj(cell) && cell.id && (cell.count === undefined || cell.count > 0)) {
        return cell.id;
      }
      return null;
    });
  }

  function ingredientAccepts(spec, id) {
    if (!id) return false;
    if (typeof spec === 'string') return spec === id;
    if (isArr(spec)) return spec.indexOf(id) >= 0;
    if (isObj(spec)) {
      if (spec.id) return spec.id === id;
      if (isArr(spec.anyOf)) return spec.anyOf.indexOf(id) >= 0;
    }
    return false;
  }
  V.ingredientAccepts = ingredientAccepts;

  function ingredientOptions(spec) {
    if (typeof spec === 'string') return [spec];
    if (isArr(spec)) return spec.slice();
    if (isObj(spec)) {
      if (isArr(spec.anyOf)) return spec.anyOf.slice();
      if (spec.id) return [spec.id];
    }
    return [];
  }

  function ingredientCount(spec) {
    if (isObj(spec) && typeof spec.count === 'number') return spec.count;
    return 1;
  }

  /* Trim empty border rows/columns from a pattern. Returns
   * {rows, width, height} or null for an all-empty pattern. */
  function normalisePattern(pattern) {
    var rows = pattern.map(function (row) { return String(row); });
    var width = 0;
    rows.forEach(function (row) { width = Math.max(width, row.length); });
    rows = rows.map(function (row) {
      while (row.length < width) row += ' ';
      return row;
    });
    function rowEmpty(row) { return /^ *$/.test(row); }
    function colEmpty(col) {
      for (var r = 0; r < rows.length; r++) if (rows[r][col] !== ' ') return false;
      return true;
    }
    while (rows.length && rowEmpty(rows[0])) rows.shift();
    while (rows.length && rowEmpty(rows[rows.length - 1])) rows.pop();
    if (rows.length === 0) return null;
    var left = 0;
    var right = width - 1;
    while (left <= right && colEmpty(left)) left++;
    while (right >= left && colEmpty(right)) right--;
    rows = rows.map(function (row) { return row.slice(left, right + 1); });
    return { rows: rows, width: right - left + 1, height: rows.length };
  }

  function mirrorPattern(rows) {
    return rows.map(function (row) {
      return row.split('').reverse().join('');
    });
  }

  /* Trim a placed grid the same way, returning the occupied bounding
   * box as rows of ids (null for holes inside the box). */
  function normaliseGrid(ids, size) {
    var minR = size, maxR = -1, minC = size, maxC = -1;
    var r, c;
    for (r = 0; r < size; r++) {
      for (c = 0; c < size; c++) {
        if (ids[r * size + c]) {
          if (r < minR) minR = r;
          if (r > maxR) maxR = r;
          if (c < minC) minC = c;
          if (c > maxC) maxC = c;
        }
      }
    }
    if (maxR < 0) return null;
    var rows = [];
    for (r = minR; r <= maxR; r++) {
      var row = [];
      for (c = minC; c <= maxC; c++) row.push(ids[r * size + c]);
      rows.push(row);
    }
    return { rows: rows, width: maxC - minC + 1, height: maxR - minR + 1 };
  }

  function shapedMatches(recipe, placed) {
    var pattern = normalisePattern(recipe.pattern);
    if (!pattern || !placed) return false;
    if (pattern.width !== placed.width || pattern.height !== placed.height) {
      return false;
    }
    var variants = [pattern.rows];
    var mirrored = mirrorPattern(pattern.rows);
    if (mirrored.join('\n') !== pattern.rows.join('\n')) variants.push(mirrored);
    for (var v = 0; v < variants.length; v++) {
      var rows = variants[v];
      var ok = true;
      for (var r = 0; r < pattern.height && ok; r++) {
        for (var c = 0; c < pattern.width; c++) {
          var ch = rows[r][c];
          var placedId = placed.rows[r][c];
          if (ch === ' ') {
            if (placedId) { ok = false; break; }
          } else {
            var spec = recipe.key[ch];
            if (!spec || !ingredientAccepts(spec, placedId)) { ok = false; break; }
          }
        }
      }
      if (ok) return true;
    }
    return false;
  }

  /* Expand a shapeless ingredient list into unit slots: an entry with
   * count 4 becomes four unit requirements. */
  function expandIngredients(ingredients) {
    var units = [];
    (ingredients || []).forEach(function (spec) {
      var n = ingredientCount(spec);
      for (var i = 0; i < n; i++) units.push(spec);
    });
    return units;
  }

  function shapelessMatches(recipe, ids) {
    var placed = ids.filter(function (id) { return !!id; });
    var units = expandIngredients(recipe.ingredients);
    if (placed.length !== units.length) return false;
    /* bipartite matching: alternatives ("any planks") make a greedy
     * pass incorrect in corner cases, so do proper augmenting paths */
    var matchOfUnit = new Array(units.length).fill(-1);
    function tryAssign(placedIdx, seen) {
      for (var u = 0; u < units.length; u++) {
        if (seen[u]) continue;
        if (!ingredientAccepts(units[u], placed[placedIdx])) continue;
        seen[u] = true;
        if (matchOfUnit[u] === -1 || tryAssign(matchOfUnit[u], seen)) {
          matchOfUnit[u] = placedIdx;
          return true;
        }
      }
      return false;
    }
    for (var p = 0; p < placed.length; p++) {
      if (!tryAssign(p, new Array(units.length).fill(false))) return false;
    }
    return true;
  }

  function recipeMatchesGrid(recipe, grid) {
    var size = gridSize(grid);
    if (!size || !recipe) return false;
    var ids = gridIds(grid);
    if (recipe.type === 'shaped') {
      var pattern = normalisePattern(recipe.pattern);
      if (!pattern) return false;
      if (pattern.width > size || pattern.height > size) return false;
      return shapedMatches(recipe, normaliseGrid(ids, size));
    }
    if (recipe.type === 'shapeless') {
      return shapelessMatches(recipe, ids);
    }
    return false;
  }
  V.recipeMatchesGrid = recipeMatchesGrid;

  /* Find the recipe a grid represents. More specific recipes win:
   * exact-id ingredients beat "any of" groups, and larger patterns
   * beat smaller ones, so oak planks prefer the oak recipe. */
  function recipeSpecificity(recipe) {
    var score = 0;
    function scoreSpec(spec) {
      var options = ingredientOptions(spec);
      if (options.length === 1) score += 10;
      else if (options.length > 1) score += Math.max(1, 10 - options.length);
    }
    if (recipe.type === 'shaped') {
      var pattern = normalisePattern(recipe.pattern);
      if (pattern) score += pattern.width * pattern.height;
      Object.keys(recipe.key).forEach(function (ch) { scoreSpec(recipe.key[ch]); });
    } else {
      expandIngredients(recipe.ingredients).forEach(scoreSpec);
    }
    return score;
  }

  function matchRecipe(grid) {
    var size = gridSize(grid);
    if (!size) return null;
    var ids = gridIds(grid);
    if (!ids.some(function (id) { return !!id; })) return null;
    var best = null;
    var bestScore = -1;
    for (var i = 0; i < RECIPES.length; i++) {
      var recipe = RECIPES[i];
      if (!recipeMatchesGrid(recipe, grid)) continue;
      var score = recipeSpecificity(recipe);
      if (score > bestScore) {
        bestScore = score;
        best = recipe;
      }
    }
    if (!best) return null;
    return {
      recipe: best,
      result: { id: best.result.id, count: best.result.count }
    };
  }
  V.matchRecipe = matchRecipe;

  function recipesFor(itemId) {
    return RECIPES.filter(function (r) { return r.result.id === itemId; });
  }
  V.recipesFor = recipesFor;

  function recipesUsing(itemId) {
    return RECIPES.filter(function (r) {
      var specs = [];
      if (r.type === 'shaped') {
        Object.keys(r.key).forEach(function (ch) { specs.push(r.key[ch]); });
      } else {
        specs = r.ingredients;
      }
      return specs.some(function (spec) {
        return ingredientOptions(spec).indexOf(itemId) >= 0;
      });
    });
  }
  V.recipesUsing = recipesUsing;

  /* The concrete ingredient list of one craft, choosing for each
   * "any of" group the option the inventory actually holds (most
   * abundant first), falling back to the first option for display. */
  function recipeIngredients(recipe, inv) {
    var needs = {};
    function addSpec(spec, count) {
      var options = ingredientOptions(spec);
      if (options.length === 0) return;
      var chosen = options[0];
      if (inv && options.length > 1) {
        var bestCount = -1;
        options.forEach(function (id) {
          var have = countItem(inv, id);
          if (have > bestCount) { bestCount = have; chosen = id; }
        });
      }
      needs[chosen] = (needs[chosen] || 0) + count;
    }
    if (recipe.type === 'shaped') {
      var pattern = normalisePattern(recipe.pattern);
      if (!pattern) return [];
      var counts = {};
      pattern.rows.forEach(function (row) {
        row.split('').forEach(function (ch) {
          if (ch !== ' ') counts[ch] = (counts[ch] || 0) + 1;
        });
      });
      Object.keys(counts).forEach(function (ch) {
        addSpec(recipe.key[ch], counts[ch]);
      });
    } else {
      (recipe.ingredients || []).forEach(function (spec) {
        addSpec(spec, ingredientCount(spec));
      });
    }
    return Object.keys(needs).map(function (id) {
      return { id: id, count: needs[id] };
    });
  }
  V.recipeIngredients = recipeIngredients;

  /* For "any of" groups, availability is the sum over the group. */
  function ingredientAvailability(inv, spec) {
    var total = 0;
    ingredientOptions(spec).forEach(function (id) {
      total += countItem(inv, id);
    });
    return total;
  }

  function canCraft(inv, recipe) {
    if (!inv || !recipe) return false;
    var ok = true;
    if (recipe.type === 'shaped') {
      var pattern = normalisePattern(recipe.pattern);
      if (!pattern) return false;
      var counts = {};
      pattern.rows.forEach(function (row) {
        row.split('').forEach(function (ch) {
          if (ch !== ' ') counts[ch] = (counts[ch] || 0) + 1;
        });
      });
      Object.keys(counts).forEach(function (ch) {
        if (ingredientAvailability(inv, recipe.key[ch]) < counts[ch]) ok = false;
      });
      return ok;
    }
    /* shapeless: check each distinct spec's total demand */
    var demand = {};
    (recipe.ingredients || []).forEach(function (spec) {
      var key = ingredientOptions(spec).join('|');
      if (!demand[key]) demand[key] = { spec: spec, count: 0 };
      demand[key].count += ingredientCount(spec);
    });
    Object.keys(demand).forEach(function (key) {
      if (ingredientAvailability(inv, demand[key].spec) < demand[key].count) ok = false;
    });
    return ok;
  }
  V.canCraft = canCraft;

  function maxCraftable(inv, recipe) {
    if (!inv || !recipe) return 0;
    var limit = Infinity;
    function consider(spec, perCraft) {
      if (perCraft <= 0) return;
      var have = ingredientAvailability(inv, spec);
      limit = Math.min(limit, Math.floor(have / perCraft));
    }
    if (recipe.type === 'shaped') {
      var pattern = normalisePattern(recipe.pattern);
      if (!pattern) return 0;
      var counts = {};
      pattern.rows.forEach(function (row) {
        row.split('').forEach(function (ch) {
          if (ch !== ' ') counts[ch] = (counts[ch] || 0) + 1;
        });
      });
      Object.keys(counts).forEach(function (ch) {
        consider(recipe.key[ch], counts[ch]);
      });
    } else {
      var demand = {};
      (recipe.ingredients || []).forEach(function (spec) {
        var key = ingredientOptions(spec).join('|');
        if (!demand[key]) demand[key] = { spec: spec, count: 0 };
        demand[key].count += ingredientCount(spec);
      });
      Object.keys(demand).forEach(function (key) {
        consider(demand[key].spec, demand[key].count);
      });
    }
    return limit === Infinity ? 0 : limit;
  }
  V.maxCraftable = maxCraftable;

  /* Consume ingredients for one craft directly from an inventory,
   * honouring "any of" groups. Atomic: checks first. */
  function consumeForRecipe(inv, recipe) {
    if (!canCraft(inv, recipe)) return false;
    function consumeSpec(spec, count) {
      var remaining = count;
      var options = ingredientOptions(spec).slice();
      /* drain the most abundant option first, keep variety */
      options.sort(function (a, b) { return countItem(inv, b) - countItem(inv, a); });
      options.forEach(function (id) {
        if (remaining <= 0) return;
        var taken = removeFromInventory(inv, id, remaining);
        remaining -= taken;
      });
      return remaining === 0;
    }
    if (recipe.type === 'shaped') {
      var pattern = normalisePattern(recipe.pattern);
      var counts = {};
      pattern.rows.forEach(function (row) {
        row.split('').forEach(function (ch) {
          if (ch !== ' ') counts[ch] = (counts[ch] || 0) + 1;
        });
      });
      var keys = Object.keys(counts);
      for (var i = 0; i < keys.length; i++) {
        if (!consumeSpec(recipe.key[keys[i]], counts[keys[i]])) return false;
      }
      return true;
    }
    var demand = {};
    (recipe.ingredients || []).forEach(function (spec) {
      var key = ingredientOptions(spec).join('|');
      if (!demand[key]) demand[key] = { spec: spec, count: 0 };
      demand[key].count += ingredientCount(spec);
    });
    var demandKeys = Object.keys(demand);
    for (var j = 0; j < demandKeys.length; j++) {
      if (!consumeSpec(demand[demandKeys[j]].spec, demand[demandKeys[j]].count)) {
        return false;
      }
    }
    return true;
  }
  V.consumeForRecipe = consumeForRecipe;

  /* Craft once from a placed grid. Consumes one item from each
   * occupied grid cell (container items like milk buckets leave
   * their empty container behind in the grid). When inv is given the
   * result is added to it; the returned stack reports `added` and
   * `leftover`. With inv null the result stack is simply returned. */
  function craftOnce(inv, grid) {
    var match = matchRecipe(grid);
    if (!match) return null;
    for (var i = 0; i < grid.length; i++) {
      var cell = grid[i];
      if (!cell) continue;
      if (typeof cell === 'string') { grid[i] = null; continue; }
      var def = itemDef(cell.id);
      cell.count -= 1;
      if (cell.count <= 0) {
        grid[i] = def && def.returns ? createStack(def.returns, 1) : null;
      }
    }
    var result = createStack(match.result.id, match.result.count);
    result.recipeId = match.recipe.id;
    if (inv) {
      var leftover = addToInventory(inv, result);
      result.added = !leftover;
      result.leftover = leftover;
    }
    return result;
  }
  V.craftOnce = craftOnce;

  /* Craft repeatedly from a grid until it no longer matches or the
   * inventory cannot hold more. Returns total produced stack. */
  function craftAll(inv, grid, maxCrafts) {
    var limit = maxCrafts || 1024;
    var total = null;
    var crafts = 0;
    while (crafts < limit) {
      var match = matchRecipe(grid);
      if (!match) break;
      if (inv && !canFit(inv, createStack(match.result.id, match.result.count))) break;
      var result = craftOnce(inv, grid);
      if (!result) break;
      crafts++;
      if (!total) total = createStack(result.id, result.count);
      else total.count += result.count;
    }
    if (total) total.crafts = crafts;
    return total;
  }
  V.craftAll = craftAll;

  /* Recipe-book crafting: pull ingredients from the inventory. */
  function craftFromBook(inv, recipe, times) {
    if (!inv || !recipe) return null;
    var wanted = Math.max(1, Math.floor(times || 1));
    var done = 0;
    var total = null;
    while (done < wanted) {
      if (!canCraft(inv, recipe)) break;
      var probe = createStack(recipe.result.id, recipe.result.count);
      if (!canFit(inv, probe)) break;
      if (!consumeForRecipe(inv, recipe)) break;
      var leftover = addToInventory(inv, probe);
      done++;
      if (!total) total = createStack(recipe.result.id, recipe.result.count);
      else total.count += recipe.result.count;
      if (leftover) { total.leftover = leftover; break; }
    }
    if (total) total.crafts = done;
    return total;
  }
  V.craftFromBook = craftFromBook;

  /* Preview what a grid would craft without consuming anything. */
  function previewCraft(grid) {
    var match = matchRecipe(grid);
    if (!match) return null;
    return createStack(match.result.id, match.result.count);
  }
  V.previewCraft = previewCraft;

  /* Fill a grid from a recipe using inventory stock (recipe-book
   * click). Returns the grid, or null when stock is insufficient.
   * Existing grid contents are first returned to the inventory. */
  function fillGridFromRecipe(inv, grid, recipe) {
    var size = gridSize(grid);
    if (!size || !recipe) return null;
    if (recipe.type === 'shaped') {
      var pattern = normalisePattern(recipe.pattern);
      if (!pattern || pattern.width > size || pattern.height > size) return null;
    }
    if (!canCraft(inv, recipe)) return null;
    /* return current grid contents */
    var i;
    for (i = 0; i < grid.length; i++) {
      if (grid[i] && isObj(grid[i])) {
        var left = addToInventory(inv, grid[i]);
        if (left) return null;
      }
      grid[i] = null;
    }
    function takeOne(spec) {
      var options = ingredientOptions(spec).slice();
      options.sort(function (a, b) { return countItem(inv, b) - countItem(inv, a); });
      for (var j = 0; j < options.length; j++) {
        if (countItem(inv, options[j]) > 0) {
          removeFromInventory(inv, options[j], 1);
          return createStack(options[j], 1);
        }
      }
      return null;
    }
    if (recipe.type === 'shaped') {
      var pat = normalisePattern(recipe.pattern);
      for (var r = 0; r < pat.height; r++) {
        for (var c = 0; c < pat.width; c++) {
          var ch = pat.rows[r][c];
          if (ch === ' ') continue;
          grid[r * size + c] = takeOne(recipe.key[ch]);
        }
      }
    } else {
      var units = expandIngredients(recipe.ingredients);
      if (units.length > grid.length) return null;
      for (i = 0; i < units.length; i++) grid[i] = takeOne(units[i]);
    }
    return grid;
  }
  V.fillGridFromRecipe = fillGridFromRecipe;

  function clearGridToInventory(inv, grid) {
    var leftovers = [];
    for (var i = 0; i < grid.length; i++) {
      if (grid[i] && isObj(grid[i])) {
        var left = addToInventory(inv, grid[i]);
        if (left) leftovers.push(left);
        else grid[i] = null;
      } else {
        grid[i] = null;
      }
    }
    return leftovers;
  }
  V.clearGridToInventory = clearGridToInventory;

  /* --- recipe book --- */

  /* A recipe is "unlocked" when the player has seen (held) at least
   * one of its ingredients, mirroring vanilla advancement unlocks.
   * `seen` may be an inventory, an array of ids, or a Set-like map. */
  function seenIdSet(seen) {
    var set = {};
    if (!seen) return set;
    if (isArr(seen)) {
      seen.forEach(function (id) { set[id] = true; });
    } else if (isObj(seen) && isArr(seen.slots)) {
      inventoryItemIds(seen).forEach(function (id) { set[id] = true; });
    } else if (isObj(seen)) {
      Object.keys(seen).forEach(function (id) { if (seen[id]) set[id] = true; });
    }
    return set;
  }

  function recipeUnlocked(recipe, seen) {
    var set = seenIdSet(seen);
    var specs = [];
    if (recipe.type === 'shaped') {
      Object.keys(recipe.key).forEach(function (ch) { specs.push(recipe.key[ch]); });
    } else {
      specs = recipe.ingredients || [];
    }
    return specs.some(function (spec) {
      return ingredientOptions(spec).some(function (id) { return !!set[id]; });
    });
  }
  V.recipeUnlocked = recipeUnlocked;

  function unlockedRecipes(seen) {
    var set = seenIdSet(seen);
    return RECIPES.filter(function (recipe) {
      return recipeUnlocked(recipe, set);
    });
  }
  V.unlockedRecipes = unlockedRecipes;

  function recipeBook(seen, inv) {
    return unlockedRecipes(seen).map(function (recipe) {
      return {
        recipe: recipe,
        result: { id: recipe.result.id, count: recipe.result.count },
        zh: itemName(recipe.result.id),
        category: recipe.category,
        craftable: inv ? canCraft(inv, recipe) : false,
        maxCraftable: inv ? maxCraftable(inv, recipe) : 0,
        ingredients: recipeIngredients(recipe, inv)
      };
    });
  }
  V.recipeBook = recipeBook;

  function searchRecipes(query) {
    var q = String(query || '').trim().toLowerCase();
    if (!q) return RECIPES.slice();
    return RECIPES.filter(function (recipe) {
      var id = recipe.result.id;
      return id.indexOf(q) >= 0 || itemName(id).indexOf(q) >= 0;
    });
  }
  V.searchRecipes = searchRecipes;

  /* Recursive raw-material cost: expand craftable ingredients until
   * only uncraftable (or cycle-guarded) items remain. Chooses the
   * recipe yielding the most per craft when several exist. */
  function rawCost(itemId, count, depth) {
    var wanted = count || 1;
    var seen = {};
    function expand(id, n, level) {
      if (level > 12 || seen[id]) {
        var leaf = {};
        leaf[id] = n;
        return leaf;
      }
      /* smelted goods (ingots, glass, stone...) count as raw leaves:
       * expanding them into nuggets/storage blocks is never useful */
      var isSmelted = Object.keys(SMELTING).some(function (input) {
        return SMELTING[input].result === id;
      });
      if (isSmelted) {
        var smeltedLeaf = {};
        smeltedLeaf[id] = n;
        return smeltedLeaf;
      }
      var options = recipesFor(id).filter(function (recipe) {
        /* skip unpacking recipes (block -> 9 ingots) and any recipe
         * that consumes the item it produces: expanding those loops */
        var ingredients = recipeIngredients(recipe, null);
        if (ingredients.some(function (ing) { return ing.id === id; })) {
          return false;
        }
        if (ingredients.length === 1 && ingredients[0].count === 1 &&
            recipe.result.count > 1) {
          var sourceRecipes = recipesFor(ingredients[0].id);
          var isStorageBlock = sourceRecipes.some(function (source) {
            return recipeIngredients(source, null).some(function (ing) {
              return ing.id === id;
            });
          });
          if (isStorageBlock) return false;
        }
        return true;
      });
      if (options.length === 0) {
        var base = {};
        base[id] = n;
        return base;
      }
      options.sort(function (a, b) { return a.result.count - b.result.count; });
      var recipe = options[0];
      var crafts = Math.ceil(n / recipe.result.count);
      seen[id] = true;
      var total = {};
      recipeIngredients(recipe, null).forEach(function (ing) {
        var sub = expand(ing.id, ing.count * crafts, level + 1);
        Object.keys(sub).forEach(function (k) {
          total[k] = (total[k] || 0) + sub[k];
        });
      });
      delete seen[id];
      return total;
    }
    var cost = expand(itemId, wanted, depth || 0);
    return Object.keys(cost).map(function (id) {
      return { id: id, count: cost[id], zh: itemName(id) };
    }).sort(function (a, b) { return b.count - a.count; });
  }
  V.rawCost = rawCost;

  /* Can the inventory afford an item if intermediate crafting is
   * allowed? (Approximation via raw cost; exact planning is NP-ish
   * with alternatives, and the UI labels it 示意.) */
  function canAffordWithCrafting(inv, itemId, count) {
    var cost = rawCost(itemId, count || 1);
    return cost.every(function (entry) {
      if (entry.id === itemId) return countItem(inv, entry.id) >= entry.count;
      return countItem(inv, entry.id) >= entry.count;
    });
  }
  V.canAffordWithCrafting = canAffordWithCrafting;

  function recipeDescription(recipe) {
    if (!recipe) return '';
    var parts = recipeIngredients(recipe, null).map(function (ing) {
      return itemName(ing.id) + '×' + ing.count;
    });
    return parts.join('＋') + ' → ' + itemName(recipe.result.id) +
      '×' + recipe.result.count;
  }
  V.recipeDescription = recipeDescription;

  /* Stonecutter: stone-like blocks convert 1:1 into their variants. */
  var STONECUTTER = {};
  [
    ['stone', ['stone_bricks', 'stone_stairs', 'stone_slab', 'stone_brick_stairs',
      'stone_brick_slab', 'stone_brick_wall', 'chiseled_stone_bricks']],
    ['cobblestone', ['cobblestone_stairs', 'cobblestone_slab', 'cobblestone_wall']],
    ['granite', ['polished_granite', 'granite_stairs', 'granite_slab', 'granite_wall',
      'polished_granite_stairs', 'polished_granite_slab']],
    ['diorite', ['polished_diorite', 'diorite_stairs', 'diorite_slab', 'diorite_wall',
      'polished_diorite_stairs', 'polished_diorite_slab']],
    ['andesite', ['polished_andesite', 'andesite_stairs', 'andesite_slab',
      'andesite_wall', 'polished_andesite_stairs', 'polished_andesite_slab']],
    ['sandstone', ['cut_sandstone', 'smooth_sandstone', 'sandstone_stairs',
      'sandstone_slab', 'sandstone_wall', 'chiseled_sandstone',
      'cut_sandstone_slab', 'smooth_sandstone_stairs', 'smooth_sandstone_slab']],
    ['red_sandstone', ['cut_red_sandstone', 'smooth_red_sandstone',
      'red_sandstone_stairs', 'red_sandstone_slab', 'red_sandstone_wall',
      'chiseled_red_sandstone', 'cut_red_sandstone_slab',
      'smooth_red_sandstone_stairs', 'smooth_red_sandstone_slab']],
    ['quartz_block', ['quartz_bricks', 'quartz_pillar', 'chiseled_quartz_block',
      'quartz_stairs', 'quartz_slab', 'smooth_quartz']],
    ['nether_bricks', ['nether_brick_stairs', 'nether_brick_slab',
      'nether_brick_wall', 'chiseled_nether_bricks', 'cracked_nether_bricks']],
    ['blackstone', ['polished_blackstone', 'blackstone_stairs', 'blackstone_slab',
      'blackstone_wall', 'polished_blackstone_stairs', 'polished_blackstone_slab',
      'polished_blackstone_wall', 'chiseled_polished_blackstone']],
    ['polished_blackstone', ['polished_blackstone_bricks',
      'polished_blackstone_stairs', 'polished_blackstone_slab',
      'polished_blackstone_wall']],
    ['cobbled_deepslate', ['polished_deepslate', 'cobbled_deepslate_stairs',
      'cobbled_deepslate_slab', 'cobbled_deepslate_wall', 'deepslate_bricks',
      'deepslate_tiles', 'chiseled_deepslate']],
    ['deepslate_bricks', ['deepslate_brick_stairs', 'deepslate_brick_slab',
      'deepslate_brick_wall', 'cracked_deepslate_bricks']],
    ['deepslate_tiles', ['deepslate_tile_stairs', 'deepslate_tile_slab',
      'deepslate_tile_wall', 'cracked_deepslate_tiles']],
    ['bricks', ['brick_stairs', 'brick_slab', 'brick_wall']],
    ['mud_bricks', ['mud_brick_stairs', 'mud_brick_slab', 'mud_brick_wall']],
    ['end_stone', ['end_stone_bricks', 'end_stone_brick_stairs',
      'end_stone_brick_slab', 'end_stone_brick_wall']],
    ['prismarine', ['prismarine_stairs', 'prismarine_slab', 'prismarine_wall']],
    ['purpur_block', ['purpur_pillar', 'purpur_stairs', 'purpur_slab']],
    ['copper_block', ['cut_copper', 'cut_copper_stairs', 'cut_copper_slab',
      'chiseled_copper']],
    ['tuff', ['polished_tuff', 'tuff_stairs', 'tuff_slab', 'tuff_wall',
      'tuff_bricks', 'chiseled_tuff']],
    ['polished_tuff', ['tuff_bricks', 'polished_tuff_stairs',
      'polished_tuff_slab', 'polished_tuff_wall']],
    ['tuff_bricks', ['tuff_brick_stairs', 'tuff_brick_slab', 'tuff_brick_wall',
      'chiseled_tuff_bricks']]
  ].forEach(function (pair) { STONECUTTER[pair[0]] = pair[1]; });
  V.STONECUTTER = STONECUTTER;

  function stonecutterOptions(inputId) {
    return (STONECUTTER[inputId] || []).map(function (id) {
      return { id: id, count: /_slab$/.test(id) ? 2 : 1, zh: itemName(id) };
    });
  }
  V.stonecutterOptions = stonecutterOptions;

  function stonecut(inv, inputId, outputId, times) {
    var options = stonecutterOptions(inputId);
    var chosen = null;
    options.forEach(function (o) { if (o.id === outputId) chosen = o; });
    if (!chosen) return null;
    var n = Math.min(times || 1, countItem(inv, inputId));
    if (n <= 0) return null;
    removeFromInventory(inv, inputId, n);
    var result = createStack(outputId, chosen.count * n);
    var leftover = addToInventory(inv, result);
    result.leftover = leftover;
    result.crafts = n;
    return result;
  }
  V.stonecut = stonecut;

  /* ------------------------------------------------------------------ *
   * Furnace / blast furnace / smoker
   *
   * state = { kind, input, fuel, output, burnTime, burnTotal,
   *           cookTime, cookTotal, xp }
   * Times are in seconds. tickFurnace advances the state machine:
   * fuel is only consumed when there is something smeltable and room
   * in the output; cooking pauses (and slowly regresses, like
   * vanilla) when the fire goes out.
   * ------------------------------------------------------------------ */

  var SMELTING = {};
  function smelt(input, result, xp, category, count) {
    SMELTING[input] = {
      result: result, count: count || 1,
      xp: xp || 0, category: category || 'misc'
    };
  }
  /* ores & raw metals (blast furnace) */
  smelt('iron_ore', 'iron_ingot', 0.7, 'ore');
  smelt('deepslate_iron_ore', 'iron_ingot', 0.7, 'ore');
  smelt('raw_iron', 'iron_ingot', 0.7, 'ore');
  smelt('gold_ore', 'gold_ingot', 1.0, 'ore');
  smelt('deepslate_gold_ore', 'gold_ingot', 1.0, 'ore');
  smelt('nether_gold_ore', 'gold_nugget', 0.1, 'ore');
  smelt('raw_gold', 'gold_ingot', 1.0, 'ore');
  smelt('copper_ore', 'copper_ingot', 0.7, 'ore');
  smelt('deepslate_copper_ore', 'copper_ingot', 0.7, 'ore');
  smelt('raw_copper', 'copper_ingot', 0.7, 'ore');
  smelt('ancient_debris', 'netherite_scrap', 2.0, 'ore');
  smelt('nether_quartz_ore', 'quartz', 0.2, 'ore');
  smelt('gilded_blackstone', 'gold_nugget', 0.1, 'ore');
  smelt('raw_iron_block', 'iron_block', 6.3, 'ore');
  smelt('raw_gold_block', 'gold_block', 9.0, 'ore');
  smelt('raw_copper_block', 'copper_block', 6.3, 'ore');
  /* stone & building */
  smelt('cobblestone', 'stone', 0.1, 'stone');
  smelt('stone', 'smooth_stone', 0.1, 'stone');
  smelt('stone_bricks', 'cracked_stone_bricks', 0.1, 'stone');
  smelt('deepslate_bricks', 'cracked_deepslate_bricks', 0.1, 'stone');
  smelt('deepslate_tiles', 'cracked_deepslate_tiles', 0.1, 'stone');
  smelt('nether_bricks', 'cracked_nether_bricks', 0.1, 'stone');
  smelt('polished_blackstone_bricks', 'cracked_polished_blackstone_bricks', 0.1, 'stone');
  smelt('sand', 'glass', 0.1, 'stone');
  smelt('red_sand', 'glass', 0.1, 'stone');
  smelt('sandstone', 'smooth_sandstone', 0.1, 'stone');
  smelt('red_sandstone', 'smooth_red_sandstone', 0.1, 'stone');
  smelt('quartz_block', 'smooth_quartz', 0.1, 'stone');
  smelt('basalt', 'smooth_basalt', 0.1, 'stone');
  smelt('clay', 'terracotta', 0.35, 'stone');
  smelt('clay_ball', 'brick', 0.3, 'stone');
  smelt('netherrack', 'nether_brick', 0.1, 'stone');
  smelt('wet_sponge', 'sponge', 0.15, 'stone');
  smelt('cobbled_deepslate', 'deepslate', 0.1, 'stone');
  smelt('mud', 'packed_mud', 0.1, 'stone');
  smelt('resin_clump', 'resin_brick', 0.1, 'stone');
  defItem('resin_clump', '樹脂團', { category: 'material' });
  defItem('resin_brick', '樹脂磚', { category: 'material' });
  defBlock('resin_block', '樹脂塊');
  defBlock('resin_bricks', '樹脂磚塊');
  COLORS.forEach(function (c) {
    smelt(c.id + '_terracotta', c.id + '_glazed_terracotta', 0.1, 'stone');
  });
  /* wood -> charcoal (any log) */
  logIds().forEach(function (id) { smelt(id, 'charcoal', 0.15, 'wood'); });
  smelt('crimson_stem', 'charcoal', 0.15, 'wood');
  smelt('warped_stem', 'charcoal', 0.15, 'wood');
  /* food (smoker) */
  smelt('porkchop', 'cooked_porkchop', 0.35, 'food');
  smelt('beef', 'cooked_beef', 0.35, 'food');
  smelt('chicken', 'cooked_chicken', 0.35, 'food');
  smelt('mutton', 'cooked_mutton', 0.35, 'food');
  smelt('rabbit', 'cooked_rabbit', 0.35, 'food');
  smelt('cod', 'cooked_cod', 0.35, 'food');
  smelt('salmon', 'cooked_salmon', 0.35, 'food');
  smelt('potato', 'baked_potato', 0.35, 'food');
  smelt('kelp', 'dried_kelp', 0.1, 'food');
  /* misc */
  smelt('cactus', 'green_dye', 0.2, 'misc');
  smelt('chorus_fruit', 'popped_chorus_fruit', 0.1, 'misc');
  smelt('sea_pickle', 'lime_dye', 0.1, 'misc');
  /* recycling tools/armour into nuggets */
  ['iron_pickaxe', 'iron_axe', 'iron_shovel', 'iron_sword', 'iron_hoe',
   'iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots',
   'chainmail_helmet', 'chainmail_chestplate', 'chainmail_leggings',
   'chainmail_boots'].forEach(function (id) {
    smelt(id, 'iron_nugget', 0.1, 'ore');
  });
  ['golden_pickaxe', 'golden_axe', 'golden_shovel', 'golden_sword',
   'golden_hoe', 'golden_helmet', 'golden_chestplate',
   'golden_leggings', 'golden_boots'].forEach(function (id) {
    smelt(id, 'gold_nugget', 0.1, 'ore');
  });
  V.SMELTING = SMELTING;

  var FUELS = {};
  function fuel(id, seconds, returns) {
    FUELS[id] = { burnTime: seconds, returns: returns || null };
  }
  fuel('lava_bucket', 1000, 'bucket');
  fuel('coal_block', 800);
  fuel('dried_kelp_block', 200);
  fuel('blaze_rod', 120);
  fuel('coal', 80);
  fuel('charcoal', 80);
  logIds().forEach(function (id) { fuel(id, 15); });
  planksIds().forEach(function (id) { fuel(id, 15); });
  WOODS.forEach(function (w) {
    fuel(w.id + '_stairs', 15);
    fuel(w.id + '_slab', 7.5);
    fuel(w.id + '_fence', 15);
    fuel(w.id + '_fence_gate', 15);
    fuel(w.id + '_door', 15);
    fuel(w.id + '_trapdoor', 15);
    fuel(w.id + '_sign', 10);
    fuel(w.id + '_hanging_sign', 10);
    fuel(w.id + '_boat', 60);
    fuel(w.id + '_chest_boat', 60);
    fuel(w.id + '_button', 5);
    fuel(w.id + '_pressure_plate', 15);
    fuel(w.id + '_sapling', 5);
  });
  fuel('bamboo', 2.5);
  fuel('bamboo_block', 15);
  fuel('bamboo_planks', 15);
  fuel('bamboo_mosaic', 15);
  fuel('stick', 5);
  fuel('crafting_table', 15);
  fuel('chest', 15);
  fuel('trapped_chest', 15);
  fuel('barrel', 15);
  fuel('bookshelf', 15);
  fuel('chiseled_bookshelf', 15);
  fuel('note_block', 15);
  fuel('jukebox', 15);
  fuel('ladder', 15);
  fuel('bowl', 5);
  fuel('wooden_pickaxe', 10);
  fuel('wooden_axe', 10);
  fuel('wooden_shovel', 10);
  fuel('wooden_sword', 10);
  fuel('wooden_hoe', 10);
  defItem('carpet', '地毯', { category: 'block', block: true });
  defItem('mangrove_sapling', '紅樹林樹苗', { category: 'plant', block: true });
  fuel('carpet', 3.35);
  COLORS.forEach(function (c) {
    fuel(c.id + '_carpet', 3.35);
    fuel(c.id + '_wool', 5);
    fuel(c.id + '_banner', 15);
  });
  fuel('white_wool', 5);
  fuel('azalea', 5);
  fuel('flowering_azalea', 5);
  fuel('mangrove_roots', 15);
  fuel('scaffolding', 10);
  fuel('loom', 15);
  fuel('cartography_table', 15);
  fuel('fletching_table', 15);
  fuel('smithing_table', 15);
  fuel('composter', 15);
  fuel('beehive', 15);
  fuel('bee_nest', 15);
  V.FUELS = FUELS;

  function fuelValue(id) {
    var entry = FUELS[id];
    return entry ? entry.burnTime : 0;
  }
  V.fuelValue = fuelValue;
  V.isFuel = function (id) { return fuelValue(id) > 0; };

  function smeltResult(id) {
    return SMELTING[id] || null;
  }
  V.smeltResult = smeltResult;
  V.isSmeltable = function (id) { return !!SMELTING[id]; };

  var FURNACE_KINDS = {
    furnace: { zh: '熔爐', speed: 1, categories: null },
    blast_furnace: { zh: '高爐', speed: 2, categories: ['ore'] },
    smoker: { zh: '煙燻爐', speed: 2, categories: ['food'] }
  };
  V.FURNACE_KINDS = FURNACE_KINDS;

  function createFurnace(kind) {
    var k = FURNACE_KINDS[kind] ? kind : 'furnace';
    return {
      kind: k,
      input: null,
      fuel: null,
      output: null,
      burnTime: 0,
      burnTotal: 0,
      cookTime: 0,
      cookTotal: 10 / FURNACE_KINDS[k].speed,
      xp: 0,
      itemsSmelted: 0
    };
  }
  V.createFurnace = createFurnace;

  function furnaceAccepts(furnace, inputId) {
    var entry = SMELTING[inputId];
    if (!entry) return false;
    var kind = FURNACE_KINDS[furnace.kind] || FURNACE_KINDS.furnace;
    if (kind.categories && kind.categories.indexOf(entry.category) < 0) {
      return false;
    }
    return true;
  }
  V.furnaceAccepts = furnaceAccepts;

  function furnaceCanSmelt(furnace) {
    if (!furnace.input || furnace.input.count <= 0) return false;
    if (!furnaceAccepts(furnace, furnace.input.id)) return false;
    var entry = SMELTING[furnace.input.id];
    if (!furnace.output) return true;
    if (furnace.output.id !== entry.result) return false;
    return furnace.output.count + entry.count <= maxStackOf(entry.result);
  }
  V.furnaceCanSmelt = furnaceCanSmelt;

  function furnaceIsLit(furnace) { return furnace.burnTime > 0; }
  V.furnaceIsLit = furnaceIsLit;

  function furnaceProgress(furnace) {
    if (!furnace.cookTotal) return 0;
    return clamp(furnace.cookTime / furnace.cookTotal, 0, 1);
  }
  V.furnaceProgress = furnaceProgress;

  function furnaceFuelProgress(furnace) {
    if (!furnace.burnTotal) return 0;
    return clamp(furnace.burnTime / furnace.burnTotal, 0, 1);
  }
  V.furnaceFuelProgress = furnaceFuelProgress;

  /* Advance the furnace by dt seconds. Sub-steps internally so a
   * large dt (chunk reload, sleeping) smelts the right number of
   * items and consumes the right amount of fuel. Returns a summary
   * {smelted, fuelUsed, lit} for sounds/particles. */
  function tickFurnace(furnace, dt) {
    var summary = { smelted: 0, fuelUsed: 0, lit: furnace.burnTime > 0 };
    if (!furnace || !(dt > 0)) return summary;
    var remaining = dt;
    var guard = 0;
    while (remaining > 0 && guard++ < 100000) {
      var canSmelt = furnaceCanSmelt(furnace);
      if (furnace.burnTime <= 0) {
        if (canSmelt && furnace.fuel && fuelValue(furnace.fuel.id) > 0) {
          var entry = FUELS[furnace.fuel.id];
          furnace.burnTime = entry.burnTime;
          furnace.burnTotal = entry.burnTime;
          summary.fuelUsed++;
          furnace.fuel.count -= 1;
          if (furnace.fuel.count <= 0) {
            furnace.fuel = entry.returns ? createStack(entry.returns, 1) : null;
          }
        } else {
          /* nothing to burn: cooking progress regresses, then idle */
          if (furnace.cookTime > 0) {
            var decay = Math.min(remaining * 2, furnace.cookTime);
            furnace.cookTime -= decay;
            remaining -= decay / 2;
            if (furnace.cookTime <= 0) furnace.cookTime = 0;
          }
          break;
        }
      }
      if (!canSmelt) {
        /* lit but nothing (valid) to cook: burn down and stop */
        var burnDown = Math.min(remaining, furnace.burnTime);
        furnace.burnTime -= burnDown;
        remaining -= burnDown;
        furnace.cookTime = 0;
        break;
      }
      var step = Math.min(remaining, furnace.burnTime,
        furnace.cookTotal - furnace.cookTime);
      if (step <= 0) step = Math.min(remaining, furnace.burnTime);
      furnace.burnTime -= step;
      furnace.cookTime += step;
      remaining -= step;
      if (furnace.cookTime >= furnace.cookTotal - 1e-9) {
        var smeltEntry = SMELTING[furnace.input.id];
        furnace.input.count -= 1;
        if (furnace.input.count <= 0) furnace.input = null;
        if (!furnace.output) {
          furnace.output = createStack(smeltEntry.result, smeltEntry.count);
        } else {
          furnace.output.count += smeltEntry.count;
        }
        furnace.xp += smeltEntry.xp;
        furnace.itemsSmelted++;
        summary.smelted++;
        furnace.cookTime = 0;
      }
      if (step === 0) break;
    }
    summary.lit = furnace.burnTime > 0;
    return summary;
  }
  V.tickFurnace = tickFurnace;

  /* Slot helpers so UI/hoppers treat a furnace like a container.
   * slot: 'input' | 'fuel' | 'output' (or 0/1/2). */
  function furnaceSlotName(slot) {
    if (slot === 0 || slot === 'input') return 'input';
    if (slot === 1 || slot === 'fuel') return 'fuel';
    if (slot === 2 || slot === 'output') return 'output';
    return null;
  }

  function furnaceInsert(furnace, slot, stack) {
    var name = furnaceSlotName(slot);
    if (!name || !isValidStack(stack) || name === 'output') {
      return cloneStack(stack);
    }
    if (name === 'input' && !furnaceAccepts(furnace, stack.id)) {
      return cloneStack(stack);
    }
    if (name === 'fuel' && fuelValue(stack.id) <= 0 &&
        !(stack.id === 'bucket')) {
      return cloneStack(stack);
    }
    var current = furnace[name];
    if (!current) {
      var placed = cloneStack(stack);
      var max = maxStackOf(stack.id);
      var leftover = null;
      if (placed.count > max) {
        leftover = cloneStack(stack);
        leftover.count = placed.count - max;
        placed.count = max;
      }
      furnace[name] = placed;
      return leftover;
    }
    if (canMerge(current, stack)) {
      var rest = cloneStack(stack);
      mergeInto(current, rest);
      return rest.count > 0 ? rest : null;
    }
    return cloneStack(stack);
  }
  V.furnaceInsert = furnaceInsert;

  function furnaceExtract(furnace, slot, amount) {
    var name = furnaceSlotName(slot);
    if (!name || !furnace[name]) return null;
    var stack = furnace[name];
    var n = amount === undefined ? stack.count
      : clampInt(amount, 0, stack.count);
    if (n <= 0) return null;
    var taken = cloneStack(stack);
    taken.count = n;
    stack.count -= n;
    if (stack.count <= 0) furnace[name] = null;
    return taken;
  }
  V.furnaceExtract = furnaceExtract;

  /* Taking the output grants the accumulated XP (whole points, the
   * fractional remainder stays banked like vanilla). */
  function takeFurnaceOutput(furnace) {
    var output = furnaceExtract(furnace, 'output');
    var xp = Math.floor(furnace.xp);
    furnace.xp -= xp;
    return { stack: output, xp: xp };
  }
  V.takeFurnaceOutput = takeFurnaceOutput;

  function furnaceClickSlot(furnace, slot, held, button) {
    var name = furnaceSlotName(slot);
    if (!name) return held || null;
    var pseudo = { slots: [furnace[name]] };
    var result = clickSlot(pseudo, 0, held, button);
    /* validate what would be placed */
    var placed = pseudo.slots[0];
    if (placed && name === 'input' && !furnaceAccepts(furnace, placed.id)) {
      return held || null;
    }
    if (placed && name === 'fuel' && fuelValue(placed.id) <= 0 &&
        placed.id !== 'bucket') {
      return held || null;
    }
    if (placed && name === 'output' && (!held || placed.id !== held.id)) {
      /* output slot is take-only */
      if (held) return held;
    }
    furnace[name] = placed;
    return result;
  }
  V.furnaceClickSlot = furnaceClickSlot;

  /* How long the current fuel load can keep the furnace lit, and how
   * many items that covers — the numbers the UI tooltip shows. */
  function furnaceFuelEstimate(furnace) {
    var seconds = furnace.burnTime;
    if (furnace.fuel) seconds += fuelValue(furnace.fuel.id) * furnace.fuel.count;
    return {
      seconds: seconds,
      items: Math.floor(seconds / furnace.cookTotal)
    };
  }
  V.furnaceFuelEstimate = furnaceFuelEstimate;

  function serialiseFurnace(furnace) {
    return {
      kind: furnace.kind,
      input: serialiseStack(furnace.input),
      fuel: serialiseStack(furnace.fuel),
      output: serialiseStack(furnace.output),
      burnTime: furnace.burnTime,
      burnTotal: furnace.burnTotal,
      cookTime: furnace.cookTime,
      cookTotal: furnace.cookTotal,
      xp: furnace.xp,
      itemsSmelted: furnace.itemsSmelted
    };
  }
  V.serialiseFurnace = serialiseFurnace;
  V.serializeFurnace = serialiseFurnace;

  function deserialiseFurnace(data) {
    var furnace = createFurnace(data && data.kind);
    if (!isObj(data)) return furnace;
    furnace.input = deserialiseStack(data.input);
    furnace.fuel = deserialiseStack(data.fuel);
    furnace.output = deserialiseStack(data.output);
    furnace.burnTime = Math.max(0, Number(data.burnTime) || 0);
    furnace.burnTotal = Math.max(0, Number(data.burnTotal) || 0);
    furnace.cookTime = Math.max(0, Number(data.cookTime) || 0);
    furnace.xp = Math.max(0, Number(data.xp) || 0);
    furnace.itemsSmelted = Math.max(0, Math.floor(Number(data.itemsSmelted) || 0));
    return furnace;
  }
  V.deserialiseFurnace = deserialiseFurnace;
  V.deserializeFurnace = deserialiseFurnace;

  /* Campfire cooking: four slots, 30 s each, no fuel. */
  function createCampfire(soul) {
    return {
      kind: soul ? 'soul_campfire' : 'campfire',
      slots: [null, null, null, null],
      timers: [0, 0, 0, 0],
      cookTotal: 30
    };
  }
  V.createCampfire = createCampfire;

  function campfireAdd(campfire, stack) {
    if (!isValidStack(stack)) return false;
    var entry = SMELTING[stack.id];
    if (!entry || entry.category !== 'food') return false;
    for (var i = 0; i < 4; i++) {
      if (!campfire.slots[i]) {
        campfire.slots[i] = createStack(stack.id, 1);
        campfire.timers[i] = 0;
        stack.count -= 1;
        return true;
      }
    }
    return false;
  }
  V.campfireAdd = campfireAdd;

  function tickCampfire(campfire, dt) {
    var finished = [];
    for (var i = 0; i < 4; i++) {
      if (!campfire.slots[i]) continue;
      campfire.timers[i] += dt;
      if (campfire.timers[i] >= campfire.cookTotal) {
        var entry = SMELTING[campfire.slots[i].id];
        finished.push(createStack(entry.result, entry.count));
        campfire.slots[i] = null;
        campfire.timers[i] = 0;
      }
    }
    return finished;
  }
  V.tickCampfire = tickCampfire;

  /* ------------------------------------------------------------------ *
   * Brewing (lite)
   * ------------------------------------------------------------------ */

  var POTION_TYPES = {
    water: { zh: '水瓶', effects: [] },
    awkward: { zh: '粗製藥水', effects: [] },
    mundane: { zh: '平凡藥水', effects: [] },
    thick: { zh: '濃稠藥水', effects: [] },
    night_vision: { zh: '夜視藥水', effects: [{ id: 'night_vision', duration: 180, amplifier: 0 }] },
    invisibility: { zh: '隱形藥水', effects: [{ id: 'invisibility', duration: 180, amplifier: 0 }] },
    leaping: { zh: '跳躍藥水', effects: [{ id: 'jump_boost', duration: 180, amplifier: 0 }] },
    fire_resistance: { zh: '抗火藥水', effects: [{ id: 'fire_resistance', duration: 180, amplifier: 0 }] },
    swiftness: { zh: '迅捷藥水', effects: [{ id: 'speed', duration: 180, amplifier: 0 }] },
    slowness: { zh: '緩速藥水', effects: [{ id: 'slowness', duration: 90, amplifier: 0 }] },
    water_breathing: { zh: '水下呼吸藥水', effects: [{ id: 'water_breathing', duration: 180, amplifier: 0 }] },
    healing: { zh: '治療藥水', effects: [{ id: 'instant_health', duration: 0, amplifier: 0 }] },
    harming: { zh: '傷害藥水', effects: [{ id: 'instant_damage', duration: 0, amplifier: 0 }] },
    poison: { zh: '劇毒藥水', effects: [{ id: 'poison', duration: 45, amplifier: 0 }] },
    regeneration: { zh: '回覆藥水', effects: [{ id: 'regeneration', duration: 45, amplifier: 0 }] },
    strength: { zh: '力量藥水', effects: [{ id: 'strength', duration: 180, amplifier: 0 }] },
    weakness: { zh: '虛弱藥水', effects: [{ id: 'weakness', duration: 90, amplifier: 0 }] },
    luck: { zh: '幸運藥水', effects: [{ id: 'luck', duration: 300, amplifier: 0 }] },
    turtle_master: { zh: '神龜藥水', effects: [
      { id: 'slowness', duration: 20, amplifier: 3 },
      { id: 'resistance', duration: 20, amplifier: 2 }] },
    slow_falling: { zh: '緩降藥水', effects: [{ id: 'slow_falling', duration: 90, amplifier: 0 }] },
    wind_charged: { zh: '蓄風藥水', effects: [{ id: 'wind_charged', duration: 180, amplifier: 0 }] },
    weaving: { zh: '盤絲藥水', effects: [{ id: 'weaving', duration: 180, amplifier: 0 }] },
    oozing: { zh: '滲漿藥水', effects: [{ id: 'oozing', duration: 180, amplifier: 0 }] },
    infested: { zh: '寄生藥水', effects: [{ id: 'infested', duration: 180, amplifier: 0 }] }
  };
  V.POTION_TYPES = POTION_TYPES;

  var EFFECT_ZH = {
    speed: '速度', slowness: '緩速', haste: '急迫', mining_fatigue: '挖掘疲勞',
    strength: '力量', instant_health: '立即治療', instant_damage: '立即傷害',
    jump_boost: '跳躍提升', nausea: '反胃', regeneration: '生命恢復',
    resistance: '抗性提升', fire_resistance: '抗火', water_breathing: '水下呼吸',
    invisibility: '隱形', blindness: '失明', night_vision: '夜視',
    hunger: '飢餓', weakness: '虛弱', poison: '中毒', wither: '凋零',
    health_boost: '生命提升', absorption: '傷害吸收', saturation: '飽食',
    glowing: '發光', levitation: '飄浮', luck: '幸運', unluck: '霉運',
    slow_falling: '緩降', conduit_power: '海靈能量', dolphins_grace: '海豚的恩惠',
    bad_omen: '不祥之兆', hero_of_the_village: '村莊英雄',
    darkness: '黑暗', wind_charged: '蓄風', weaving: '盤絲',
    oozing: '滲漿', infested: '寄生', raid_omen: '襲擊之兆',
    trial_omen: '試煉之兆'
  };
  V.EFFECT_ZH = EFFECT_ZH;

  /* base potion type + ingredient -> new potion type */
  var BREWING = [];
  function brew(base, ingredient, result) {
    BREWING.push({ base: base, ingredient: ingredient, result: result });
  }
  brew('water', 'nether_wart', 'awkward');
  brew('water', 'redstone', 'mundane');
  brew('water', 'glowstone_dust', 'thick');
  brew('water', 'fermented_spider_eye', 'weakness');
  brew('awkward', 'golden_carrot', 'night_vision');
  brew('awkward', 'rabbit_foot', 'leaping');
  defItem('rabbit_foot', '兔子腳', { category: 'material' });
  brew('awkward', 'magma_cream', 'fire_resistance');
  brew('awkward', 'sugar', 'swiftness');
  brew('awkward', 'pufferfish', 'water_breathing');
  brew('awkward', 'glistering_melon_slice', 'healing');
  brew('awkward', 'spider_eye', 'poison');
  brew('awkward', 'ghast_tear', 'regeneration');
  brew('awkward', 'blaze_powder', 'strength');
  brew('awkward', 'turtle_helmet', 'turtle_master');
  brew('awkward', 'phantom_membrane', 'slow_falling');
  brew('awkward', 'breeze_rod', 'wind_charged');
  brew('awkward', 'cobweb', 'weaving');
  defBlock('cobweb', '蜘蛛網');
  brew('awkward', 'slime_block', 'oozing');
  brew('awkward', 'stone', 'infested');
  /* corruption with fermented spider eye */
  brew('night_vision', 'fermented_spider_eye', 'invisibility');
  brew('leaping', 'fermented_spider_eye', 'slowness');
  brew('swiftness', 'fermented_spider_eye', 'slowness');
  brew('healing', 'fermented_spider_eye', 'harming');
  brew('poison', 'fermented_spider_eye', 'harming');
  brew('water_breathing', 'fermented_spider_eye', 'harming');
  brew('regeneration', 'fermented_spider_eye', 'weakness');
  brew('strength', 'fermented_spider_eye', 'weakness');
  brew('fire_resistance', 'fermented_spider_eye', 'slowness');
  brew('slow_falling', 'fermented_spider_eye', 'slowness');
  V.BREWING = BREWING;

  function potionStack(type, form) {
    var def = POTION_TYPES[type] || POTION_TYPES.water;
    var id = form === 'splash' ? 'splash_potion'
      : (form === 'lingering' ? 'lingering_potion' : 'potion');
    var stack = createStack(id, 1);
    stack.potion = type;
    stack.effects = deepClone(def.effects);
    return stack;
  }
  V.potionStack = potionStack;

  /* Brew one step. Modifiers: redstone extends duration, glowstone
   * raises amplifier, gunpowder -> splash, dragon_breath -> lingering.
   * Returns a new stack or null when the combination is invalid. */
  function brewPotion(baseStack, ingredientId) {
    if (!isValidStack(baseStack)) return null;
    var type = baseStack.potion || (baseStack.id === 'potion' ? 'water' : null);
    if (!type) return null;
    var form = baseStack.id === 'splash_potion' ? 'splash'
      : (baseStack.id === 'lingering_potion' ? 'lingering' : 'drink');
    var result = null;
    if (ingredientId === 'gunpowder' && form === 'drink') {
      result = potionStack(type, 'splash');
      result.effects = deepClone(baseStack.effects || result.effects);
      return result;
    }
    if (ingredientId === 'dragon_breath' && form === 'splash') {
      result = potionStack(type, 'lingering');
      result.effects = deepClone(baseStack.effects || result.effects);
      result.effects.forEach(function (e) { e.duration = Math.ceil(e.duration / 4); });
      return result;
    }
    if (ingredientId === 'redstone' || ingredientId === 'glowstone_dust') {
      var effects = deepClone(baseStack.effects || []);
      if (effects.length === 0) return null;
      var changed = false;
      effects.forEach(function (e) {
        if (ingredientId === 'redstone' && e.duration > 0 && !e.extended) {
          e.duration = Math.round(e.duration * 8 / 3);
          e.extended = true;
          changed = true;
        }
        if (ingredientId === 'glowstone_dust' && !e.enhanced &&
            e.id !== 'instant_health' && e.id !== 'instant_damage') {
          e.amplifier += 1;
          e.duration = Math.ceil(e.duration / 2);
          e.enhanced = true;
          changed = true;
        }
        if (ingredientId === 'glowstone_dust' && !e.enhanced &&
            (e.id === 'instant_health' || e.id === 'instant_damage')) {
          e.amplifier += 1;
          e.enhanced = true;
          changed = true;
        }
      });
      if (!changed) return null;
      result = potionStack(type, form);
      result.effects = effects;
      return result;
    }
    for (var i = 0; i < BREWING.length; i++) {
      if (BREWING[i].base === type && BREWING[i].ingredient === ingredientId) {
        return potionStack(BREWING[i].result, form);
      }
    }
    return null;
  }
  V.brewPotion = brewPotion;

  function brewingOptions(type) {
    return BREWING.filter(function (b) { return b.base === type; })
      .map(function (b) {
        return {
          ingredient: b.ingredient,
          ingredientZh: itemName(b.ingredient),
          result: b.result,
          resultZh: POTION_TYPES[b.result] ? POTION_TYPES[b.result].zh : b.result
        };
      });
  }
  V.brewingOptions = brewingOptions;

  /* Brewing stand: 3 bottle slots, 1 ingredient, blaze-powder fuel
   * (20 brews per powder), 20 s per brew. */
  function createBrewingStand() {
    return {
      bottles: [null, null, null],
      ingredient: null,
      fuel: null,
      fuelCharges: 0,
      brewTime: 0,
      brewTotal: 20
    };
  }
  V.createBrewingStand = createBrewingStand;

  function brewingCanBrew(stand) {
    if (!stand.ingredient) return false;
    var any = false;
    for (var i = 0; i < 3; i++) {
      var bottle = stand.bottles[i];
      if (bottle && brewPotion(bottle, stand.ingredient.id)) any = true;
    }
    return any;
  }
  V.brewingCanBrew = brewingCanBrew;

  function tickBrewing(stand, dt) {
    var summary = { brewed: 0, brewing: false };
    if (!stand || !(dt > 0)) return summary;
    if (stand.fuel && stand.fuel.id === 'blaze_powder' && stand.fuelCharges <= 0) {
      stand.fuelCharges = 20;
      stand.fuel.count -= 1;
      if (stand.fuel.count <= 0) stand.fuel = null;
    }
    if (!brewingCanBrew(stand) || stand.fuelCharges <= 0) {
      stand.brewTime = 0;
      return summary;
    }
    summary.brewing = true;
    stand.brewTime += dt;
    if (stand.brewTime >= stand.brewTotal) {
      stand.brewTime = 0;
      stand.fuelCharges -= 1;
      var ingredientId = stand.ingredient.id;
      for (var i = 0; i < 3; i++) {
        if (!stand.bottles[i]) continue;
        var result = brewPotion(stand.bottles[i], ingredientId);
        if (result) {
          stand.bottles[i] = result;
          summary.brewed++;
        }
      }
      stand.ingredient.count -= 1;
      if (stand.ingredient.count <= 0) stand.ingredient = null;
    }
    return summary;
  }
  V.tickBrewing = tickBrewing;

  function effectDescription(effect) {
    var name = EFFECT_ZH[effect.id] || effect.id;
    var level = effect.amplifier > 0 ? ' ' + toRoman(effect.amplifier + 1) : '';
    if (!effect.duration) return name + level;
    var mins = Math.floor(effect.duration / 60);
    var secs = effect.duration % 60;
    var time = mins + ':' + (secs < 10 ? '0' : '') + secs;
    return name + level + '（' + time + '）';
  }
  V.effectDescription = effectDescription;

  function toRoman(n) {
    var table = [[10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
    var out = '';
    var value = Math.max(1, Math.floor(n));
    table.forEach(function (pair) {
      while (value >= pair[0]) {
        out += pair[1];
        value -= pair[0];
      }
    });
    return out;
  }
  V.toRoman = toRoman;

  /* ------------------------------------------------------------------ *
   * Enchanting (lite), anvil, grindstone
   * ------------------------------------------------------------------ */

  var ENCHANTMENTS = {
    protection: { zh: '保護', maxLevel: 4, applies: ['armor'], treasure: false,
      conflicts: ['fire_protection', 'blast_protection', 'projectile_protection'] },
    fire_protection: { zh: '火焰保護', maxLevel: 4, applies: ['armor'], treasure: false,
      conflicts: ['protection', 'blast_protection', 'projectile_protection'] },
    feather_falling: { zh: '輕盈', maxLevel: 4, applies: ['boots'], treasure: false, conflicts: [] },
    blast_protection: { zh: '爆炸保護', maxLevel: 4, applies: ['armor'], treasure: false,
      conflicts: ['protection', 'fire_protection', 'projectile_protection'] },
    projectile_protection: { zh: '投射物保護', maxLevel: 4, applies: ['armor'], treasure: false,
      conflicts: ['protection', 'fire_protection', 'blast_protection'] },
    respiration: { zh: '水下呼吸', maxLevel: 3, applies: ['helmet'], treasure: false, conflicts: [] },
    aqua_affinity: { zh: '親水性', maxLevel: 1, applies: ['helmet'], treasure: false, conflicts: [] },
    thorns: { zh: '尖刺', maxLevel: 3, applies: ['armor'], treasure: false, conflicts: [] },
    depth_strider: { zh: '深海漫遊', maxLevel: 3, applies: ['boots'], treasure: false,
      conflicts: ['frost_walker'] },
    frost_walker: { zh: '冰霜行者', maxLevel: 2, applies: ['boots'], treasure: true,
      conflicts: ['depth_strider'] },
    soul_speed: { zh: '靈魂疾走', maxLevel: 3, applies: ['boots'], treasure: true, conflicts: [] },
    swift_sneak: { zh: '迅捷潛行', maxLevel: 3, applies: ['leggings'], treasure: true, conflicts: [] },
    sharpness: { zh: '鋒利', maxLevel: 5, applies: ['sword', 'axe'], treasure: false,
      conflicts: ['smite', 'bane_of_arthropods'] },
    smite: { zh: '不死剋星', maxLevel: 5, applies: ['sword', 'axe'], treasure: false,
      conflicts: ['sharpness', 'bane_of_arthropods'] },
    bane_of_arthropods: { zh: '節肢剋星', maxLevel: 5, applies: ['sword', 'axe'],
      treasure: false, conflicts: ['sharpness', 'smite'] },
    knockback: { zh: '擊退', maxLevel: 2, applies: ['sword'], treasure: false, conflicts: [] },
    fire_aspect: { zh: '燃燒', maxLevel: 2, applies: ['sword'], treasure: false, conflicts: [] },
    looting: { zh: '掠奪', maxLevel: 3, applies: ['sword'], treasure: false, conflicts: [] },
    sweeping_edge: { zh: '橫掃之刃', maxLevel: 3, applies: ['sword'], treasure: false, conflicts: [] },
    efficiency: { zh: '效率', maxLevel: 5, applies: ['pickaxe', 'axe', 'shovel', 'hoe', 'shears'],
      treasure: false, conflicts: [] },
    silk_touch: { zh: '絲綢之觸', maxLevel: 1, applies: ['pickaxe', 'axe', 'shovel', 'hoe'],
      treasure: false, conflicts: ['fortune'] },
    unbreaking: { zh: '耐久', maxLevel: 3, applies: ['durable'], treasure: false, conflicts: [] },
    fortune: { zh: '幸運', maxLevel: 3, applies: ['pickaxe', 'axe', 'shovel', 'hoe'],
      treasure: false, conflicts: ['silk_touch'] },
    power: { zh: '強力', maxLevel: 5, applies: ['bow'], treasure: false, conflicts: [] },
    punch: { zh: '衝擊', maxLevel: 2, applies: ['bow'], treasure: false, conflicts: [] },
    flame: { zh: '火焰', maxLevel: 1, applies: ['bow'], treasure: false, conflicts: [] },
    infinity: { zh: '無限', maxLevel: 1, applies: ['bow'], treasure: false, conflicts: ['mending'] },
    luck_of_the_sea: { zh: '海洋的祝福', maxLevel: 3, applies: ['fishing_rod'],
      treasure: false, conflicts: [] },
    lure: { zh: '魚餌', maxLevel: 3, applies: ['fishing_rod'], treasure: false, conflicts: [] },
    loyalty: { zh: '忠誠', maxLevel: 3, applies: ['trident'], treasure: false,
      conflicts: ['riptide'] },
    impaling: { zh: '魚叉', maxLevel: 5, applies: ['trident'], treasure: false, conflicts: [] },
    riptide: { zh: '激流', maxLevel: 3, applies: ['trident'], treasure: false,
      conflicts: ['loyalty', 'channeling'] },
    channeling: { zh: '引雷', maxLevel: 1, applies: ['trident'], treasure: false,
      conflicts: ['riptide'] },
    multishot: { zh: '多重射擊', maxLevel: 1, applies: ['crossbow'], treasure: false,
      conflicts: ['piercing'] },
    quick_charge: { zh: '快速裝填', maxLevel: 3, applies: ['crossbow'], treasure: false,
      conflicts: [] },
    piercing: { zh: '穿透', maxLevel: 4, applies: ['crossbow'], treasure: false,
      conflicts: ['multishot'] },
    mending: { zh: '修補', maxLevel: 1, applies: ['durable'], treasure: true,
      conflicts: ['infinity'] },
    curse_of_binding: { zh: '綁定詛咒', maxLevel: 1, applies: ['armor'], treasure: true,
      conflicts: [] },
    curse_of_vanishing: { zh: '消失詛咒', maxLevel: 1, applies: ['durable'],
      treasure: true, conflicts: [] },
    density: { zh: '緻密', maxLevel: 5, applies: ['mace'], treasure: false,
      conflicts: ['breach'] },
    breach: { zh: '破甲', maxLevel: 4, applies: ['mace'], treasure: false,
      conflicts: ['density'] },
    wind_burst: { zh: '風爆', maxLevel: 3, applies: ['mace'], treasure: true, conflicts: [] }
  };
  V.ENCHANTMENTS = ENCHANTMENTS;

  function enchantmentName(id, level) {
    var def = ENCHANTMENTS[id];
    var zh = def ? def.zh : id;
    if (def && def.maxLevel === 1) return zh;
    return zh + ' ' + toRoman(level || 1);
  }
  V.enchantmentName = enchantmentName;

  function enchantAppliesTo(enchId, itemId) {
    var def = ENCHANTMENTS[enchId];
    if (!def) return false;
    var item = itemDef(itemId);
    if (!item) return false;
    return def.applies.some(function (target) {
      if (target === 'durable') return maxDurabilityOf(itemId) > 0;
      if (target === 'armor') return !!item.armorSlot;
      if (target === item.armorSlot) return true;
      if (target === item.tool) return true;
      if (target === itemId) return true;
      if (target === 'bow' && itemId === 'bow') return true;
      if (target === 'crossbow' && itemId === 'crossbow') return true;
      if (target === 'trident' && itemId === 'trident') return true;
      if (target === 'mace' && itemId === 'mace') return true;
      if (target === 'fishing_rod' && itemId === 'fishing_rod') return true;
      if (target === 'shears' && itemId === 'shears') return true;
      return false;
    });
  }
  V.enchantAppliesTo = enchantAppliesTo;

  function enchantConflicts(enchId, existing) {
    var def = ENCHANTMENTS[enchId];
    if (!def || !existing) return false;
    var present = Object.keys(existing);
    for (var i = 0; i < present.length; i++) {
      if (present[i] === enchId) continue;
      if (def.conflicts.indexOf(present[i]) >= 0) return true;
      var other = ENCHANTMENTS[present[i]];
      if (other && other.conflicts.indexOf(enchId) >= 0) return true;
    }
    return false;
  }
  V.enchantConflicts = enchantConflicts;

  /* Apply (or raise) an enchantment. Returns {ok, reason}. Books
   * accept anything; curses/treasure need opts.allowTreasure. */
  function applyEnchantment(stack, enchId, level, opts) {
    opts = opts || {};
    if (!isValidStack(stack)) return { ok: false, reason: 'invalid_stack' };
    var def = ENCHANTMENTS[enchId];
    if (!def) return { ok: false, reason: 'unknown_enchantment' };
    var lvl = clampInt(level || 1, 1, def.maxLevel);
    var isBook = stack.id === 'enchanted_book' || stack.id === 'book';
    if (!isBook && !enchantAppliesTo(enchId, stack.id)) {
      return { ok: false, reason: 'not_applicable' };
    }
    if (def.treasure && !opts.allowTreasure && !isBook) {
      return { ok: false, reason: 'treasure_only' };
    }
    if (!stack.enchants) stack.enchants = {};
    if (enchantConflicts(enchId, stack.enchants)) {
      return { ok: false, reason: 'conflict' };
    }
    var current = stack.enchants[enchId] || 0;
    stack.enchants[enchId] = Math.max(current, lvl);
    if (stack.id === 'book') stack.id = 'enchanted_book';
    return { ok: true, level: stack.enchants[enchId] };
  }
  V.applyEnchantment = applyEnchantment;

  function removeEnchantment(stack, enchId) {
    if (!stack || !stack.enchants || !stack.enchants[enchId]) return false;
    delete stack.enchants[enchId];
    return true;
  }
  V.removeEnchantment = removeEnchantment;

  function enchantLevel(stack, enchId) {
    if (!stack || !stack.enchants) return 0;
    return stack.enchants[enchId] || 0;
  }
  V.enchantLevel = enchantLevel;

  /* Enchanting-table maths. Bookshelves cap at 15; the three offers
   * land roughly at 1/3, 2/3 and full power like vanilla. */
  function enchantPower(bookshelves) {
    return clampInt(bookshelves || 0, 0, 15);
  }

  function enchantCost(level, bookshelves) {
    var power = enchantPower(bookshelves);
    var base = Math.min(30, 1 + power * 2);
    var slot = clampInt(level || 3, 1, 3);
    var cost;
    if (slot === 1) cost = Math.max(1, Math.floor(base / 3));
    else if (slot === 2) cost = Math.max(2, Math.floor(base * 2 / 3) + 1);
    else cost = base;
    return {
      levelRequirement: cost,
      lapisCost: slot,
      xpLevelsSpent: slot
    };
  }
  V.enchantCost = enchantCost;

  function enchantableEnchantments(itemId, opts) {
    opts = opts || {};
    return Object.keys(ENCHANTMENTS).filter(function (id) {
      var def = ENCHANTMENTS[id];
      if (def.treasure && !opts.allowTreasure) return false;
      if (id.indexOf('curse_') === 0 && !opts.allowCurses) return false;
      return enchantAppliesTo(id, itemId) || itemId === 'book';
    });
  }
  V.enchantableEnchantments = enchantableEnchantments;

  /* Roll the three table offers for an item. Deterministic with rng. */
  function enchantOffers(stack, bookshelves, rng) {
    var rand = makeRng(rng);
    var power = enchantPower(bookshelves);
    var pool = enchantableEnchantments(stack ? stack.id : 'book');
    var offers = [];
    for (var slot = 1; slot <= 3; slot++) {
      var cost = enchantCost(slot, power);
      if (pool.length === 0) {
        offers.push(null);
        continue;
      }
      var enchId = pool[Math.floor(rand() * pool.length)];
      var def = ENCHANTMENTS[enchId];
      var maxByPower = 1 + Math.floor(power / 5) + (slot - 1);
      var level = clampInt(1 + Math.floor(rand() * maxByPower), 1, def.maxLevel);
      if (slot === 3 && power >= 15) level = def.maxLevel;
      offers.push({
        slot: slot,
        enchantment: enchId,
        zh: enchantmentName(enchId, level),
        level: level,
        levelRequirement: cost.levelRequirement,
        lapisCost: cost.lapisCost,
        xpLevelsSpent: cost.xpLevelsSpent
      });
    }
    return offers;
  }
  V.enchantOffers = enchantOffers;

  /* Perform a table enchant: checks levels + lapis, mutates the
   * stack, returns what was spent. player = {xpLevel} mutated. */
  function enchantAtTable(stack, offer, player, inv) {
    if (!stack || !offer) return { ok: false, reason: 'invalid' };
    var level = player && typeof player.xpLevel === 'number' ? player.xpLevel : 0;
    if (level < offer.levelRequirement) {
      return { ok: false, reason: 'level_too_low', need: offer.levelRequirement };
    }
    if (inv && countItem(inv, 'lapis_lazuli') < offer.lapisCost) {
      return { ok: false, reason: 'not_enough_lapis', need: offer.lapisCost };
    }
    var applied = applyEnchantment(stack, offer.enchantment, offer.level);
    if (!applied.ok) return applied;
    if (inv) removeFromInventory(inv, 'lapis_lazuli', offer.lapisCost);
    if (player) player.xpLevel = Math.max(0, level - offer.xpLevelsSpent);
    return { ok: true, enchantment: offer.enchantment, level: offer.level };
  }
  V.enchantAtTable = enchantAtTable;

  /* --- anvil --- */

  var REPAIR_MATERIALS = {
    leather: 'leather', chainmail: 'iron_ingot', iron: 'iron_ingot',
    golden: 'gold_ingot', diamond: 'diamond', netherite: 'netherite_ingot',
    wooden: ANY_PLANKS, stone: ANY_STONE_TOOL_MAT, turtle: 'turtle_scute'
  };

  function repairMaterialFor(itemId) {
    var def = itemDef(itemId);
    if (!def) return null;
    if (def.armorMaterial && REPAIR_MATERIALS[def.armorMaterial]) {
      return REPAIR_MATERIALS[def.armorMaterial];
    }
    if (def.tier && REPAIR_MATERIALS[def.tier]) return REPAIR_MATERIALS[def.tier];
    if (itemId === 'bow' || itemId === 'fishing_rod' ||
        itemId === 'crossbow') return 'string';
    if (itemId === 'shield') return ANY_PLANKS;
    if (itemId === 'elytra') return 'phantom_membrane';
    if (itemId === 'trident') return 'prismarine_shard';
    if (itemId === 'shears' || itemId === 'flint_and_steel') return 'iron_ingot';
    return null;
  }
  V.repairMaterialFor = repairMaterialFor;

  function priorWorkPenalty(stack) {
    var cost = (stack && stack.repairCost) || 0;
    return Math.pow(2, cost) - 1;
  }

  /* Combine two stacks on an anvil: same item merges durability and
   * enchantments (equal levels bump by one, capped); an enchanted
   * book applies its enchants; a repair material restores 25% per
   * unit. Returns {ok, result, cost, reason}. Inputs not mutated. */
  function anvilCombine(a, b, opts) {
    opts = opts || {};
    if (!isValidStack(a) || !isValidStack(b)) {
      return { ok: false, reason: 'invalid_stack' };
    }
    var result = cloneStack(a);
    var cost = priorWorkPenalty(a) + priorWorkPenalty(b);
    var isBook = b.id === 'enchanted_book';
    var repairMat = repairMaterialFor(a.id);
    var isMaterial = repairMat &&
      ingredientAccepts(repairMat, b.id);
    if (!isBook && !isMaterial && a.id !== b.id) {
      return { ok: false, reason: 'incompatible' };
    }
    if (isMaterial) {
      var max = maxDurabilityOf(a.id);
      if (max <= 0) return { ok: false, reason: 'not_durable' };
      var current = typeof a.durability === 'number' ? a.durability : max;
      if (current >= max) return { ok: false, reason: 'already_full' };
      var units = Math.min(b.count, 4);
      var restored = Math.min(max - current, Math.ceil(max * 0.25) * units);
      var unitsNeeded = Math.ceil(restored / Math.ceil(max * 0.25));
      result.durability = current + restored;
      cost += unitsNeeded;
      result.repairCost = ((a.repairCost || 0) + 1);
      return {
        ok: true, result: result, cost: cost,
        consumed: { id: b.id, count: unitsNeeded },
        tooExpensive: cost >= 40 && !opts.creative
      };
    }
    /* enchantment merge */
    var enchants = deepClone(a.enchants || {});
    var incoming = b.enchants || {};
    var appliedAny = false;
    Object.keys(incoming).forEach(function (enchId) {
      var def = ENCHANTMENTS[enchId];
      if (!def) return;
      if (!isBook && a.id !== b.id) return;
      if (isBook && !enchantAppliesTo(enchId, a.id) &&
          a.id !== 'enchanted_book' && a.id !== 'book') return;
      if (enchantConflicts(enchId, enchants)) return;
      var currentLevel = enchants[enchId] || 0;
      var incomingLevel = incoming[enchId];
      var merged = currentLevel === incomingLevel
        ? Math.min(def.maxLevel, currentLevel + 1)
        : Math.max(currentLevel, incomingLevel);
      if (merged !== currentLevel) {
        enchants[enchId] = merged;
        appliedAny = true;
        cost += merged * (def.treasure ? 4 : 1);
      }
    });
    /* durability merge for same-item sacrifice */
    var durabilityChanged = false;
    if (a.id === b.id && maxDurabilityOf(a.id) > 0) {
      var maxDur = maxDurabilityOf(a.id);
      var aDur = typeof a.durability === 'number' ? a.durability : maxDur;
      var bDur = typeof b.durability === 'number' ? b.durability : maxDur;
      var combined = Math.min(maxDur,
        aDur + bDur + Math.floor(maxDur * 0.12));
      if (combined > aDur) {
        result.durability = combined;
        durabilityChanged = true;
        cost += 2;
      }
    }
    if (!appliedAny && !durabilityChanged && !opts.rename) {
      return { ok: false, reason: 'nothing_to_do' };
    }
    result.enchants = enchants;
    if (opts.rename) {
      result.name = String(opts.rename).slice(0, 50);
      cost += 1;
    }
    result.repairCost = Math.max(a.repairCost || 0, b.repairCost || 0) + 1;
    return {
      ok: true, result: result, cost: cost,
      consumed: { id: b.id, count: 1 },
      tooExpensive: cost >= 40 && !opts.creative
    };
  }
  V.anvilCombine = anvilCombine;

  function renameStack(stack, name, opts) {
    if (!isValidStack(stack)) return { ok: false, reason: 'invalid_stack' };
    var trimmed = String(name || '').trim().slice(0, 50);
    var result = cloneStack(stack);
    if (trimmed) result.name = trimmed;
    else delete result.name;
    var cost = priorWorkPenalty(stack) + 1;
    result.repairCost = (stack.repairCost || 0) + 1;
    return {
      ok: true, result: result, cost: cost,
      tooExpensive: cost >= 40 && !(opts && opts.creative)
    };
  }
  V.renameStack = renameStack;
  V.anvilRename = renameStack;

  /* Grindstone: strip non-curse enchantments, refund XP, and combine
   * two same items into one repaired plain item. */
  function grindstone(stack, other) {
    if (!isValidStack(stack)) return { ok: false, reason: 'invalid_stack' };
    var result = cloneStack(stack);
    var xp = 0;
    var removed = [];
    if (result.enchants) {
      Object.keys(result.enchants).forEach(function (enchId) {
        if (enchId.indexOf('curse_') === 0) return;
        xp += result.enchants[enchId] * 5;
        removed.push(enchId);
        delete result.enchants[enchId];
      });
    }
    if (other && other.id === stack.id && maxDurabilityOf(stack.id) > 0) {
      var max = maxDurabilityOf(stack.id);
      var aDur = typeof result.durability === 'number' ? result.durability : max;
      var bDur = typeof other.durability === 'number' ? other.durability : max;
      result.durability = Math.min(max, aDur + bDur + Math.floor(max * 0.05));
      if (other.enchants) {
        Object.keys(other.enchants).forEach(function (enchId) {
          if (enchId.indexOf('curse_') !== 0) xp += other.enchants[enchId] * 5;
        });
      }
    }
    delete result.repairCost;
    if (result.id === 'enchanted_book' && removed.length > 0 &&
        Object.keys(result.enchants || {}).length === 0) {
      result.id = 'book';
    }
    return { ok: true, result: result, xp: xp, removed: removed };
  }
  V.grindstone = grindstone;
  V.disenchant = grindstone;

  /* Mending: convert XP orbs into durability (2 per point). */
  function applyMending(stack, xpPoints) {
    if (!isValidStack(stack) || enchantLevel(stack, 'mending') <= 0) {
      return { repaired: 0, xpUsed: 0, xpLeft: xpPoints || 0 };
    }
    var max = maxDurabilityOf(stack.id);
    var current = typeof stack.durability === 'number' ? stack.durability : max;
    var missing = max - current;
    if (missing <= 0) return { repaired: 0, xpUsed: 0, xpLeft: xpPoints || 0 };
    var xpNeeded = Math.ceil(missing / 2);
    var xpUsed = Math.min(xpNeeded, Math.max(0, Math.floor(xpPoints || 0)));
    var repaired = Math.min(missing, xpUsed * 2);
    stack.durability = current + repaired;
    return { repaired: repaired, xpUsed: xpUsed, xpLeft: (xpPoints || 0) - xpUsed };
  }
  V.applyMending = applyMending;

  /* ------------------------------------------------------------------ *
   * Tool / combat maths
   * ------------------------------------------------------------------ */

  function toolInfo(stack) {
    if (!stack) return null;
    var def = itemDef(stack.id) || {};
    var max = maxDurabilityOf(stack.id);
    var current = typeof stack.durability === 'number' ? stack.durability : max;
    return {
      id: stack.id,
      zh: stackDisplayName(stack),
      category: categoryOf(stack.id),
      tool: def.tool || null,
      tier: def.tier || null,
      armorSlot: def.armorSlot || null,
      armorPoints: def.armorPoints || 0,
      toughness: def.toughness || 0,
      attackDamage: attackDamage(stack),
      miningSpeed: miningSpeed(stack),
      harvestLevel: def.harvestLevel || 0,
      effective: (def.effective || []).slice(),
      durability: max > 0 ? current : null,
      maxDurability: max > 0 ? max : null,
      durabilityFraction: durabilityFraction(stack),
      enchants: deepClone(stack.enchants || {}),
      enchantNames: Object.keys(stack.enchants || {}).map(function (id) {
        return enchantmentName(id, stack.enchants[id]);
      })
    };
  }
  V.toolInfo = toolInfo;

  function attackDamage(stack, opts) {
    opts = opts || {};
    if (!stack) return 1;
    var def = itemDef(stack.id) || {};
    var base = typeof def.attackDamage === 'number' ? def.attackDamage : 1;
    var damage = base;
    var sharpness = enchantLevel(stack, 'sharpness');
    if (sharpness > 0) damage += 0.5 + 0.5 * sharpness;
    if (opts.targetType === 'undead') {
      damage += enchantLevel(stack, 'smite') * 2.5;
    }
    if (opts.targetType === 'arthropod') {
      damage += enchantLevel(stack, 'bane_of_arthropods') * 2.5;
    }
    if (opts.targetType === 'aquatic') {
      damage += enchantLevel(stack, 'impaling') * 2.5;
    }
    if (opts.critical) damage *= 1.5;
    if (opts.fallDistance && stack.id === 'mace') {
      var density = enchantLevel(stack, 'density');
      damage += opts.fallDistance * (1 + density * 0.5);
    }
    return damage;
  }
  V.attackDamage = attackDamage;

  function miningSpeed(stack, blockCategory) {
    if (!stack) return 1;
    var def = itemDef(stack.id) || {};
    var speed = typeof def.miningSpeed === 'number' ? def.miningSpeed : 1;
    if (blockCategory && def.effective &&
        def.effective.indexOf(blockCategory) < 0) {
      speed = 1;
    }
    var efficiency = enchantLevel(stack, 'efficiency');
    if (efficiency > 0 && speed > 1) speed += efficiency * efficiency + 1;
    return speed;
  }
  V.miningSpeed = miningSpeed;

  /* Seconds to break a block of the given hardness. harvestable=false
   * (wrong tool tier) makes it 3.33x slower and yields no drop. */
  function breakTime(stack, hardness, opts) {
    opts = opts || {};
    if (hardness < 0) return Infinity;
    if (hardness === 0) return 0;
    var speed = miningSpeed(stack, opts.blockCategory);
    var divisor = opts.harvestable === false ? 100 : 30;
    /* tick-accurate: ceil(hardness * divisor / speed) ticks at 20 tps */
    var ticks = Math.ceil(hardness * divisor / speed);
    var seconds = ticks / 20;
    if (opts.underwater && !opts.aquaAffinity) seconds *= 5;
    if (opts.airborne) seconds *= 5;
    if (opts.haste) seconds /= (1 + 0.2 * opts.haste);
    if (opts.miningFatigue) seconds *= Math.pow(3, opts.miningFatigue);
    return seconds;
  }
  V.breakTime = breakTime;

  function canHarvest(stack, requiredLevel) {
    var def = stack ? itemDef(stack.id) : null;
    var level = def && typeof def.harvestLevel === 'number' ? def.harvestLevel : -1;
    return level >= (requiredLevel || 0);
  }
  // voxel-blocks owns V.canHarvest(blockId, toolItem); do not shadow it.
  V.canHarvestLevel = canHarvest;
  if (typeof V.canHarvest !== 'function') V.canHarvest = canHarvest;

  /* Block drops with Fortune / Silk Touch. Table covers the ores and
   * common blocks players ask about; unknown blocks drop themselves. */
  var BLOCK_DROPS = {
    stone: { drop: 'cobblestone' },
    grass_block: { drop: 'dirt' },
    dirt: { drop: 'dirt' },
    coarse_dirt: { drop: 'coarse_dirt' },
    podzol: { drop: 'dirt' },
    mycelium: { drop: 'dirt' },
    sand: { drop: 'sand' },
    gravel: { drop: 'gravel', bonus: { id: 'flint', chance: 0.1, replaces: true } },
    clay: { drop: 'clay_ball', count: 4 },
    glowstone: { drop: 'glowstone_dust', min: 2, max: 4, fortune: true },
    sea_lantern: { drop: 'prismarine_crystals', min: 2, max: 3, fortune: true },
    coal_ore: { drop: 'coal', xp: [0, 2], fortune: true },
    deepslate_coal_ore: { drop: 'coal', xp: [0, 2], fortune: true },
    iron_ore: { drop: 'raw_iron', fortune: true },
    deepslate_iron_ore: { drop: 'raw_iron', fortune: true },
    copper_ore: { drop: 'raw_copper', min: 2, max: 5, fortune: true },
    deepslate_copper_ore: { drop: 'raw_copper', min: 2, max: 5, fortune: true },
    gold_ore: { drop: 'raw_gold', fortune: true },
    deepslate_gold_ore: { drop: 'raw_gold', fortune: true },
    nether_gold_ore: { drop: 'gold_nugget', min: 2, max: 6, fortune: true },
    redstone_ore: { drop: 'redstone', min: 4, max: 5, xp: [1, 5], fortune: true },
    deepslate_redstone_ore: { drop: 'redstone', min: 4, max: 5, xp: [1, 5], fortune: true },
    lapis_ore: { drop: 'lapis_lazuli', min: 4, max: 9, xp: [2, 5], fortune: true },
    deepslate_lapis_ore: { drop: 'lapis_lazuli', min: 4, max: 9, xp: [2, 5], fortune: true },
    diamond_ore: { drop: 'diamond', xp: [3, 7], fortune: true },
    deepslate_diamond_ore: { drop: 'diamond', xp: [3, 7], fortune: true },
    emerald_ore: { drop: 'emerald', xp: [3, 7], fortune: true },
    deepslate_emerald_ore: { drop: 'emerald', xp: [3, 7], fortune: true },
    nether_quartz_ore: { drop: 'quartz', xp: [2, 5], fortune: true },
    ancient_debris: { drop: 'ancient_debris' },
    ice: { drop: null },
    packed_ice: { drop: null },
    blue_ice: { drop: null },
    snow_block: { drop: 'snowball', count: 4 },
    snow: { drop: 'snowball' },
    melon: { drop: 'melon_slice', min: 3, max: 7, fortune: true },
    pumpkin: { drop: 'pumpkin' },
    bookshelf: { drop: 'book', count: 3 },
    glass: { drop: null },
    glass_pane: { drop: null },
    glow_lichen: { drop: null },
    sculk: { drop: null, xp: [1, 1] },
    spawner: { drop: null, xp: [15, 43] },
    end_stone: { drop: 'end_stone' },
    obsidian: { drop: 'obsidian' },
    bedrock: { drop: null },
    tnt: { drop: 'tnt' },
    leaves: { drop: null },
    oak_leaves: { drop: null, bonus: { id: 'oak_sapling', chance: 0.05 } },
    spruce_leaves: { drop: null, bonus: { id: 'spruce_sapling', chance: 0.05 } },
    birch_leaves: { drop: null, bonus: { id: 'birch_sapling', chance: 0.05 } },
    jungle_leaves: { drop: null, bonus: { id: 'jungle_sapling', chance: 0.025 } },
    acacia_leaves: { drop: null, bonus: { id: 'acacia_sapling', chance: 0.05 } },
    dark_oak_leaves: { drop: null, bonus: { id: 'dark_oak_sapling', chance: 0.05 } },
    mangrove_leaves: { drop: null, bonus: { id: 'mangrove_propagule', chance: 0.05 } },
    cherry_leaves: { drop: null, bonus: { id: 'cherry_sapling', chance: 0.05 } },
    short_grass: { drop: null, bonus: { id: 'wheat_seeds', chance: 0.125 } },
    tall_grass: { drop: null, bonus: { id: 'wheat_seeds', chance: 0.125 } },
    fern: { drop: null, bonus: { id: 'wheat_seeds', chance: 0.125 } },
    dead_bush: { drop: 'stick', min: 0, max: 2 },
    cobweb: { drop: 'string' },
    vine: { drop: null },
    kelp: { drop: 'kelp' },
    seagrass: { drop: null },
    wheat: { drop: 'wheat', bonus: { id: 'wheat_seeds', chance: 1, min: 0, max: 3 } },
    carrots: { drop: 'carrot', min: 1, max: 4, fortune: true },
    potatoes: { drop: 'potato', min: 1, max: 4, fortune: true },
    beetroots: { drop: 'beetroot', bonus: { id: 'beetroot_seeds', chance: 1, min: 0, max: 3 } },
    nether_wart: { drop: 'nether_wart', min: 2, max: 4, fortune: true },
    cocoa: { drop: 'cocoa_beans', count: 3 },
    sweet_berry_bush: { drop: 'sweet_berries', min: 2, max: 3 },
    glow_berries: { drop: 'glow_berries' },
    amethyst_cluster: { drop: 'amethyst_shard', count: 4 },
    budding_amethyst: { drop: null },
    pointed_dripstone: { drop: 'pointed_dripstone' },
    dripstone_block: { drop: 'dripstone_block' },
    moss_block: { drop: 'moss_block' },
    azalea_leaves: { drop: null },
    flowering_azalea_leaves: { drop: null }
  };
  V.BLOCK_DROPS = BLOCK_DROPS;

  function fortuneMultiplier(level, rng) {
    if (!level || level <= 0) return 1;
    var roll = Math.floor(rng() * (level + 2)) - 1;
    if (roll < 0) roll = 0;
    return roll + 1;
  }

  function blockDrop(blockId, toolStack, rng) {
    var rand = makeRng(rng);
    var entry = BLOCK_DROPS[blockId];
    var silk = enchantLevel(toolStack, 'silk_touch') > 0;
    var fortune = enchantLevel(toolStack, 'fortune');
    var drops = [];
    var xp = 0;
    if (silk) {
      /* silk touch takes the block itself (except spawners/bedrock) */
      if (blockId !== 'spawner' && blockId !== 'bedrock' &&
          blockId !== 'budding_amethyst' && blockId !== 'reinforced_deepslate') {
        drops.push(createStack(blockId, 1));
      }
      return { drops: drops, xp: 0 };
    }
    if (!entry) {
      if (itemExists(blockId)) drops.push(createStack(blockId, 1));
      return { drops: drops, xp: 0 };
    }
    if (entry.drop) {
      var count;
      if (typeof entry.count === 'number') count = entry.count;
      else if (entry.min !== undefined) count = randInt(rand, entry.min, entry.max);
      else count = 1;
      if (entry.fortune && fortune > 0) {
        if (entry.min !== undefined) {
          count += randInt(rand, 0, fortune);
        } else {
          count *= fortuneMultiplier(fortune, rand);
        }
      }
      if (count > 0) drops.push(createStack(entry.drop, count));
    }
    if (entry.bonus) {
      var bonus = entry.bonus;
      var chance = bonus.chance;
      if (fortune > 0 && bonus.id !== 'flint') chance *= (1 + fortune * 0.5);
      if (rand() < chance) {
        var bonusCount = bonus.min !== undefined
          ? randInt(rand, bonus.min, bonus.max) : 1;
        if (bonus.replaces) drops = [];
        if (bonusCount > 0) drops.push(createStack(bonus.id, bonusCount));
      }
    }
    if (entry.xp) xp = randInt(rand, entry.xp[0], entry.xp[1]);
    return { drops: drops, xp: xp };
  }
  V.blockDrop = blockDrop;

  /* Salvage: break an item back down into a fraction of its recipe
   * cost, scaled by remaining durability. 示意 economy helper. */
  function salvageStack(stack) {
    if (!isValidStack(stack)) return [];
    var recipes = recipesFor(stack.id);
    if (recipes.length === 0) return [];
    var recipe = recipes[0];
    var fraction = 0.5 * durabilityFraction(stack);
    var out = [];
    recipeIngredients(recipe, null).forEach(function (ing) {
      var total = ing.count * stack.count / recipe.result.count;
      var recovered = Math.floor(total * fraction);
      if (recovered > 0) out.push(createStack(ing.id, recovered));
    });
    return out;
  }
  V.salvageStack = salvageStack;

  /* ------------------------------------------------------------------ *
   * Food
   * ------------------------------------------------------------------ */

  function foodValue(id) {
    var def = itemDef(id);
    if (!def || typeof def.food !== 'number') return null;
    return { hunger: def.food, saturation: def.saturation || 0 };
  }
  V.foodValue = foodValue;

  /* Eat from a stack. state = {hunger, saturation, health} mutated.
   * Returns {ok, hungerRestored, saturationRestored, returns}. */
  function eatFood(stack, state, opts) {
    opts = opts || {};
    if (!isValidStack(stack)) return { ok: false, reason: 'invalid_stack' };
    var value = foodValue(stack.id);
    if (!value) return { ok: false, reason: 'not_food' };
    state = state || { hunger: 20, saturation: 5 };
    if (state.hunger >= 20 && !opts.force && stack.id !== 'golden_apple' &&
        stack.id !== 'enchanted_golden_apple' && stack.id !== 'chorus_fruit' &&
        stack.id !== 'honey_bottle') {
      return { ok: false, reason: 'full' };
    }
    var beforeHunger = state.hunger;
    var beforeSat = state.saturation || 0;
    state.hunger = clamp(state.hunger + value.hunger, 0, 20);
    state.saturation = clamp(beforeSat + value.saturation, 0, state.hunger);
    var def = itemDef(stack.id) || {};
    var returns = def.returns ? createStack(def.returns, 1) : null;
    if (!opts.creative) {
      stack.count -= 1;
    }
    var effects = [];
    if (stack.id === 'golden_apple') {
      effects.push({ id: 'regeneration', duration: 5, amplifier: 1 });
      effects.push({ id: 'absorption', duration: 120, amplifier: 0 });
    }
    if (stack.id === 'enchanted_golden_apple') {
      effects.push({ id: 'regeneration', duration: 20, amplifier: 1 });
      effects.push({ id: 'absorption', duration: 120, amplifier: 3 });
      effects.push({ id: 'resistance', duration: 300, amplifier: 0 });
      effects.push({ id: 'fire_resistance', duration: 300, amplifier: 0 });
    }
    if (stack.id === 'rotten_flesh') {
      effects.push({ id: 'hunger', duration: 30, amplifier: 0, chance: 0.8 });
    }
    if (stack.id === 'pufferfish') {
      effects.push({ id: 'poison', duration: 60, amplifier: 1 });
      effects.push({ id: 'hunger', duration: 15, amplifier: 2 });
      effects.push({ id: 'nausea', duration: 15, amplifier: 0 });
    }
    if (stack.id === 'spider_eye') {
      effects.push({ id: 'poison', duration: 5, amplifier: 0 });
    }
    if (stack.id === 'chorus_fruit') {
      effects.push({ id: 'teleport_random', duration: 0, amplifier: 0 });
    }
    if (stack.id === 'honey_bottle') {
      effects.push({ id: 'clear_poison', duration: 0, amplifier: 0 });
    }
    return {
      ok: true,
      hungerRestored: state.hunger - beforeHunger,
      saturationRestored: state.saturation - beforeSat,
      returns: returns,
      effects: effects,
      consumed: !opts.creative
    };
  }
  V.eatFood = eatFood;

  function bestFoodInInventory(inv) {
    var best = null;
    var bestScore = -1;
    allStacks(inv).forEach(function (stack) {
      var value = foodValue(stack.id);
      if (!value) return;
      var score = value.hunger * 2 + value.saturation;
      if (score > bestScore) {
        bestScore = score;
        best = stack;
      }
    });
    return best;
  }
  V.bestFoodInInventory = bestFoodInInventory;

  /* Composter fill chance per item (lite table + fallbacks). */
  var COMPOST_CHANCE = {
    wheat_seeds: 0.3, melon_seeds: 0.3, pumpkin_seeds: 0.3,
    beetroot_seeds: 0.3, sweet_berries: 0.3, glow_berries: 0.3,
    short_grass: 0.3, tall_grass: 0.5, fern: 0.5, large_fern: 0.65,
    oak_leaves: 0.3, spruce_leaves: 0.3, birch_leaves: 0.3,
    jungle_leaves: 0.3, acacia_leaves: 0.3, dark_oak_leaves: 0.3,
    mangrove_leaves: 0.3, cherry_leaves: 0.3, azalea_leaves: 0.3,
    flowering_azalea_leaves: 0.5, dandelion: 0.65, poppy: 0.65,
    blue_orchid: 0.65, allium: 0.65, azure_bluet: 0.65, red_tulip: 0.65,
    orange_tulip: 0.65, white_tulip: 0.65, pink_tulip: 0.65,
    oxeye_daisy: 0.65, cornflower: 0.65, lily_of_the_valley: 0.65,
    wither_rose: 0.65, sunflower: 0.65, lilac: 0.65, rose_bush: 0.65,
    peony: 0.65, pitcher_plant: 0.65, torchflower: 0.65,
    wheat: 0.65, sugar_cane: 0.5, kelp: 0.3, dried_kelp: 0.3,
    dried_kelp_block: 1.0, hay_block: 0.85, bread: 0.85, cookie: 0.85,
    baked_potato: 0.85, potato: 0.65, carrot: 0.65, beetroot: 0.65,
    apple: 0.65, melon_slice: 0.5, melon: 0.65, pumpkin: 0.65,
    carved_pumpkin: 0.65, cactus: 0.5, bamboo: 0.5, vine: 0.5,
    lily_pad: 0.65, cocoa_beans: 0.5, nether_wart: 0.5,
    crimson_fungus: 0.65, warped_fungus: 0.65, brown_mushroom: 0.65,
    red_mushroom: 0.65, moss_block: 0.65, moss_carpet: 0.3,
    hanging_roots: 0.3, big_dripleaf: 0.65, small_dripleaf: 0.3,
    spore_blossom: 0.65, azalea: 0.65, flowering_azalea: 0.85,
    pumpkin_pie: 1.0, cake: 1.0, egg: 0.3
  };
  V.COMPOST_CHANCE = COMPOST_CHANCE;

  function createComposter() {
    return { level: 0, ready: false };
  }
  V.createComposter = createComposter;

  function compostAdd(composter, stack, rng) {
    if (!isValidStack(stack)) return { ok: false, reason: 'invalid_stack' };
    if (composter.ready) return { ok: false, reason: 'ready' };
    var chance = COMPOST_CHANCE[stack.id];
    if (chance === undefined) return { ok: false, reason: 'not_compostable' };
    var rand = makeRng(rng);
    stack.count -= 1;
    var rose = false;
    if (composter.level === 0 || rand() < chance) {
      composter.level += 1;
      rose = true;
      if (composter.level >= 7) {
        composter.level = 7;
        composter.ready = true;
      }
    }
    return { ok: true, rose: rose, level: composter.level, ready: composter.ready };
  }
  V.compostAdd = compostAdd;

  function compostHarvest(composter) {
    if (!composter.ready) return null;
    composter.level = 0;
    composter.ready = false;
    return createStack('bone_meal', 1);
  }
  V.compostHarvest = compostHarvest;

  /* ------------------------------------------------------------------ *
   * Villager trading (lite)
   *
   * Trade = { give:{id,count}, get:{id,count}, maxUses, uses,
   *           xp, priceMultiplier, demand }
   * `give` is what the player hands over, `get` what they receive.
   * Emerald prices drift with demand: repeated buying raises the
   * price, restocking with no sales lowers it (vanilla-like).
   * ------------------------------------------------------------------ */

  function trade(giveId, giveCount, getId, getCount, maxUses, xp) {
    return {
      give: { id: giveId, count: giveCount },
      get: { id: getId, count: getCount },
      maxUses: maxUses || 12,
      xp: xp || 2
    };
  }

  var VILLAGER_TRADES = {
    farmer: {
      zh: '農夫', workstation: 'composter',
      levels: [
        [trade('wheat', 20, 'emerald', 1, 16, 2),
         trade('potato', 26, 'emerald', 1, 16, 2),
         trade('carrot', 22, 'emerald', 1, 16, 2),
         trade('beetroot', 15, 'emerald', 1, 16, 2),
         trade('emerald', 1, 'bread', 6, 16, 1)],
        [trade('pumpkin', 6, 'emerald', 1, 12, 5),
         trade('emerald', 1, 'pumpkin_pie', 4, 12, 5),
         trade('emerald', 1, 'apple', 4, 12, 5)],
        [trade('melon', 4, 'emerald', 1, 12, 10),
         trade('emerald', 3, 'cookie', 18, 12, 10),
         trade('emerald', 1, 'cake', 1, 12, 10)],
        [trade('emerald', 1, 'suspicious_stew', 1, 12, 15),
         trade('emerald', 3, 'golden_carrot', 3, 12, 15),
         trade('emerald', 4, 'glistering_melon_slice', 1, 12, 15)],
        [trade('emerald', 1, 'golden_apple', 1, 12, 30)]
      ]
    },
    librarian: {
      zh: '圖書管理員', workstation: 'lectern',
      levels: [
        [trade('paper', 24, 'emerald', 1, 16, 2),
         trade('emerald', 9, 'bookshelf', 1, 12, 1),
         trade('emerald', 5, 'enchanted_book', 1, 12, 5)],
        [trade('book', 4, 'emerald', 1, 12, 5),
         trade('emerald', 1, 'lantern', 1, 12, 5),
         trade('emerald', 12, 'enchanted_book', 1, 12, 10)],
        [trade('ink_sac', 5, 'emerald', 1, 12, 10),
         trade('emerald', 1, 'glass', 4, 12, 10),
         trade('emerald', 18, 'enchanted_book', 1, 12, 15)],
        [trade('writable_book', 2, 'emerald', 1, 12, 15),
         trade('emerald', 1, 'clock', 1, 12, 15),
         trade('emerald', 1, 'compass', 1, 12, 15),
         trade('emerald', 24, 'enchanted_book', 1, 12, 20)],
        [trade('emerald', 20, 'name_tag', 1, 12, 30),
         trade('emerald', 30, 'enchanted_book', 1, 12, 30)]
      ]
    },
    blacksmith: {
      zh: '鐵匠', workstation: 'smithing_table',
      levels: [
        [trade('coal', 15, 'emerald', 1, 16, 2),
         trade('iron_ingot', 4, 'emerald', 1, 12, 2),
         trade('emerald', 3, 'iron_axe', 1, 12, 1),
         trade('emerald', 2, 'iron_sword', 1, 12, 1)],
        [trade('flint', 24, 'emerald', 1, 12, 5),
         trade('emerald', 6, 'iron_chestplate', 1, 12, 5),
         trade('emerald', 4, 'iron_pickaxe', 1, 12, 5)],
        [trade('diamond', 1, 'emerald', 1, 12, 10),
         trade('emerald', 8, 'diamond_sword', 1, 3, 10),
         trade('emerald', 12, 'diamond_pickaxe', 1, 3, 10)],
        [trade('emerald', 14, 'diamond_chestplate', 1, 3, 15),
         trade('emerald', 10, 'diamond_axe', 1, 3, 15),
         trade('emerald', 5, 'shield', 1, 12, 15)],
        [trade('emerald', 18, 'diamond_leggings', 1, 3, 30),
         trade('emerald', 13, 'diamond_helmet', 1, 3, 30),
         trade('emerald', 13, 'diamond_boots', 1, 3, 30)]
      ]
    },
    toolsmith: {
      zh: '工具匠', workstation: 'smithing_table',
      levels: [
        [trade('coal', 15, 'emerald', 1, 16, 2),
         trade('emerald', 1, 'stone_axe', 1, 12, 1),
         trade('emerald', 1, 'stone_pickaxe', 1, 12, 1)],
        [trade('iron_ingot', 4, 'emerald', 1, 12, 5),
         trade('emerald', 2, 'iron_hoe', 1, 12, 5),
         trade('emerald', 3, 'iron_shovel', 1, 12, 5)],
        [trade('flint', 24, 'emerald', 1, 12, 10),
         trade('emerald', 8, 'diamond_hoe', 1, 3, 10),
         trade('emerald', 9, 'diamond_shovel', 1, 3, 10)],
        [trade('emerald', 12, 'diamond_pickaxe', 1, 3, 15),
         trade('emerald', 5, 'bell', 1, 12, 15)],
        [trade('emerald', 18, 'diamond_axe', 1, 3, 30)]
      ]
    },
    armorer: {
      zh: '盔甲匠', workstation: 'blast_furnace',
      levels: [
        [trade('coal', 15, 'emerald', 1, 16, 2),
         trade('emerald', 5, 'iron_leggings', 1, 12, 1),
         trade('emerald', 4, 'iron_boots', 1, 12, 1)],
        [trade('iron_ingot', 4, 'emerald', 1, 12, 5),
         trade('emerald', 5, 'iron_helmet', 1, 12, 5),
         trade('emerald', 9, 'iron_chestplate', 1, 12, 5)],
        [trade('lava_bucket', 1, 'emerald', 1, 12, 10),
         trade('emerald', 11, 'diamond_leggings', 1, 3, 10),
         trade('emerald', 10, 'diamond_boots', 1, 3, 10)],
        [trade('diamond', 1, 'emerald', 1, 12, 15),
         trade('emerald', 13, 'diamond_helmet', 1, 3, 15)],
        [trade('emerald', 19, 'diamond_chestplate', 1, 3, 30)]
      ]
    },
    cleric: {
      zh: '牧師', workstation: 'brewing_stand',
      levels: [
        [trade('rotten_flesh', 32, 'emerald', 1, 16, 2),
         trade('emerald', 1, 'redstone', 2, 12, 1)],
        [trade('gold_ingot', 3, 'emerald', 1, 12, 5),
         trade('emerald', 1, 'lapis_lazuli', 1, 12, 5)],
        [trade('rabbit_foot', 2, 'emerald', 1, 12, 10),
         trade('emerald', 4, 'glowstone', 1, 12, 10)],
        [trade('turtle_scute', 4, 'emerald', 1, 12, 15),
         trade('emerald', 5, 'experience_bottle', 1, 12, 15),
         trade('emerald', 5, 'glass_bottle', 1, 12, 15)],
        [trade('emerald', 40, 'ender_pearl', 1, 12, 30)]
      ]
    },
    butcher: {
      zh: '屠夫', workstation: 'smoker',
      levels: [
        [trade('chicken', 14, 'emerald', 1, 16, 2),
         trade('porkchop', 7, 'emerald', 1, 16, 2),
         trade('rabbit', 4, 'emerald', 1, 16, 2),
         trade('emerald', 1, 'cooked_porkchop', 5, 16, 1),
         trade('emerald', 1, 'cooked_chicken', 8, 16, 1)],
        [trade('coal', 15, 'emerald', 1, 16, 5),
         trade('emerald', 1, 'cooked_rabbit', 1, 12, 5)],
        [trade('mutton', 7, 'emerald', 1, 16, 10),
         trade('beef', 10, 'emerald', 1, 16, 10)],
        [trade('dried_kelp_block', 1, 'emerald', 1, 12, 15)],
        [trade('emerald', 1, 'cooked_beef', 3, 12, 30),
         trade('emerald', 1, 'cooked_mutton', 3, 12, 30)]
      ]
    },
    cartographer: {
      zh: '製圖師', workstation: 'cartography_table',
      levels: [
        [trade('paper', 24, 'emerald', 1, 16, 2),
         trade('emerald', 7, 'filled_map', 1, 12, 5)],
        [trade('glass_pane', 11, 'emerald', 1, 16, 5),
         trade('emerald', 13, 'filled_map', 1, 12, 10)],
        [trade('compass', 1, 'emerald', 1, 12, 10),
         trade('emerald', 14, 'filled_map', 1, 12, 15)],
        [trade('emerald', 7, 'item_frame', 1, 12, 15),
         trade('emerald', 3, 'white_banner', 1, 12, 15)],
        [trade('emerald', 8, 'globe_banner_pattern', 1, 12, 30)]
      ]
    },
    fisherman: {
      zh: '漁夫', workstation: 'barrel',
      levels: [
        [trade('string', 20, 'emerald', 1, 16, 2),
         trade('coal', 10, 'emerald', 1, 16, 2),
         trade('emerald', 1, 'cooked_cod', 6, 16, 1)],
        [trade('cod', 15, 'emerald', 1, 16, 5),
         trade('emerald', 1, 'cooked_salmon', 6, 16, 5),
         trade('emerald', 1, 'campfire', 1, 12, 5)],
        [trade('salmon', 13, 'emerald', 1, 16, 10),
         trade('emerald', 3, 'fishing_rod', 1, 12, 10)],
        [trade('tropical_fish', 6, 'emerald', 1, 12, 15)],
        [trade('pufferfish', 4, 'emerald', 1, 12, 30),
         trade('emerald', 3, 'boat', 1, 12, 30)]
      ]
    },
    fletcher: {
      zh: '製箭師', workstation: 'fletching_table',
      levels: [
        [trade('stick', 32, 'emerald', 1, 16, 2),
         trade('emerald', 1, 'arrow', 16, 12, 1)],
        [trade('flint', 26, 'emerald', 1, 12, 5),
         trade('emerald', 2, 'bow', 1, 12, 5)],
        [trade('string', 14, 'emerald', 1, 16, 10),
         trade('emerald', 3, 'crossbow', 1, 12, 10)],
        [trade('feather', 24, 'emerald', 1, 16, 15)],
        [trade('emerald', 2, 'tipped_arrow', 5, 12, 30)]
      ]
    },
    leatherworker: {
      zh: '皮匠', workstation: 'cauldron',
      levels: [
        [trade('leather', 6, 'emerald', 1, 16, 2),
         trade('emerald', 3, 'leather_leggings', 1, 12, 1),
         trade('emerald', 2, 'leather_chestplate', 1, 12, 1)],
        [trade('flint', 26, 'emerald', 1, 12, 5),
         trade('emerald', 3, 'leather_helmet', 1, 12, 5),
         trade('emerald', 4, 'leather_boots', 1, 12, 5)],
        [trade('rabbit_hide', 9, 'emerald', 1, 12, 10),
         trade('emerald', 3, 'leather_leggings', 1, 12, 10)],
        [trade('turtle_scute', 4, 'emerald', 1, 12, 15),
         trade('emerald', 6, 'leather_chestplate', 1, 12, 15)],
        [trade('emerald', 6, 'saddle', 1, 12, 30)]
      ]
    },
    mason: {
      zh: '石匠', workstation: 'stonecutter',
      levels: [
        [trade('clay_ball', 10, 'emerald', 1, 16, 2),
         trade('emerald', 1, 'bricks', 10, 16, 1)],
        [trade('stone', 20, 'emerald', 1, 16, 5),
         trade('emerald', 1, 'chiseled_stone_bricks', 4, 16, 5)],
        [trade('granite', 16, 'emerald', 1, 16, 10),
         trade('andesite', 16, 'emerald', 1, 16, 10),
         trade('diorite', 16, 'emerald', 1, 16, 10),
         trade('emerald', 1, 'polished_andesite', 4, 16, 10)],
        [trade('quartz', 12, 'emerald', 1, 12, 15),
         trade('emerald', 1, 'terracotta', 1, 12, 15)],
        [trade('emerald', 1, 'quartz_block', 1, 12, 30),
         trade('emerald', 1, 'quartz_pillar', 1, 12, 30)]
      ]
    },
    shepherd: {
      zh: '牧羊人', workstation: 'loom',
      levels: [
        [trade('white_wool', 18, 'emerald', 1, 16, 2),
         trade('emerald', 2, 'shears', 1, 12, 1)],
        [trade('white_dye', 12, 'emerald', 1, 12, 5),
         trade('emerald', 1, 'white_wool', 1, 12, 5),
         trade('emerald', 1, 'white_carpet', 4, 12, 5)],
        [trade('black_dye', 12, 'emerald', 1, 12, 10),
         trade('emerald', 3, 'white_bed', 1, 12, 10)],
        [trade('brown_dye', 12, 'emerald', 1, 12, 15),
         trade('emerald', 3, 'white_banner', 1, 12, 15)],
        [trade('emerald', 2, 'painting', 1, 12, 30)]
      ]
    },
    wandering_trader: {
      zh: '流浪商人', workstation: null,
      levels: [
        [trade('emerald', 1, 'oak_sapling', 1, 8, 1),
         trade('emerald', 1, 'dandelion', 1, 12, 1),
         trade('emerald', 3, 'blue_ice', 1, 6, 1),
         trade('emerald', 5, 'nautilus_shell', 1, 5, 1),
         trade('emerald', 1, 'glowstone', 1, 12, 1),
         trade('emerald', 1, 'kelp', 1, 12, 1),
         trade('emerald', 1, 'sea_pickle', 1, 12, 1),
         trade('emerald', 1, 'podzol', 3, 12, 1),
         trade('emerald', 1, 'packed_ice', 1, 6, 1),
         trade('emerald', 1, 'slime_ball', 1, 5, 1)]
      ]
    }
  };
  V.VILLAGER_TRADES = VILLAGER_TRADES;
  defBlock('lectern', '講台');
  defItem('bell', '鐘', { category: 'block', block: true, maxStack: 64 });
  defItem('boat', '船', { category: 'transport', maxStack: 1 });
  defItem('globe_banner_pattern', '地球旗幟圖案', { category: 'misc', maxStack: 1 });
  defItem('white_carpet', '白色地毯', { category: 'block', block: true });

  var VILLAGER_LEVEL_XP = [0, 10, 70, 150, 250];
  V.VILLAGER_LEVEL_XP = VILLAGER_LEVEL_XP;
  var VILLAGER_LEVEL_ZH = ['新手', '學徒', '老手', '專家', '大師'];
  V.VILLAGER_LEVEL_ZH = VILLAGER_LEVEL_ZH;

  function villagerLevelForXp(xp) {
    var level = 1;
    for (var i = 0; i < VILLAGER_LEVEL_XP.length; i++) {
      if ((xp || 0) >= VILLAGER_LEVEL_XP[i]) level = i + 1;
    }
    return clamp(level, 1, 5);
  }
  V.villagerLevelForXp = villagerLevelForXp;

  /* Roll the concrete trade list for a villager: two trades per level
   * up to their level, randomised prices within vanilla ranges, and
   * enchanted-book trades get a real random enchantment. */
  function rollTrades(profession, rng, level) {
    var def = VILLAGER_TRADES[profession];
    if (!def) return [];
    var rand = makeRng(rng);
    var maxLevel = clampInt(level || 1, 1, def.levels.length);
    var trades = [];
    for (var lv = 0; lv < maxLevel; lv++) {
      var pool = shuffle(def.levels[lv], rand);
      var take = Math.min(2, pool.length);
      if (profession === 'wandering_trader') take = Math.min(6, pool.length);
      for (var i = 0; i < take; i++) {
        var base = pool[i];
        var instance = {
          profession: profession,
          level: lv + 1,
          give: { id: base.give.id, count: base.give.count },
          get: { id: base.get.id, count: base.get.count },
          maxUses: base.maxUses,
          uses: 0,
          xp: base.xp,
          demand: 0,
          priceMultiplier: 0.05 + rand() * 0.15
        };
        if (instance.get.id === 'enchanted_book') {
          var poolIds = Object.keys(ENCHANTMENTS).filter(function (id) {
            return id.indexOf('curse_') !== 0;
          });
          var enchId = poolIds[Math.floor(rand() * poolIds.length)];
          var enchDef = ENCHANTMENTS[enchId];
          var enchLevel = randInt(rand, 1, enchDef.maxLevel);
          instance.get.enchants = {};
          instance.get.enchants[enchId] = enchLevel;
          instance.give.count = clampInt(
            5 + enchLevel * 5 + Math.floor(rand() * 10), 5, 64);
          if (enchDef.treasure) instance.give.count *= 2;
        }
        trades.push(instance);
      }
    }
    return trades;
  }
  V.rollTrades = rollTrades;

  function createVillager(profession, rng) {
    return {
      profession: profession,
      zh: VILLAGER_TRADES[profession] ? VILLAGER_TRADES[profession].zh : profession,
      level: 1,
      xp: 0,
      trades: rollTrades(profession, rng, 1),
      restocksToday: 0
    };
  }
  V.createVillager = createVillager;

  /* Current price of a trade after demand / reputation adjustment.
   * Only the emerald side moves, like vanilla. */
  function tradePrice(tradeInstance, opts) {
    opts = opts || {};
    var give = { id: tradeInstance.give.id, count: tradeInstance.give.count };
    if (give.id === 'emerald') {
      var demandBonus = Math.floor(
        give.count * (tradeInstance.demand || 0) *
        (tradeInstance.priceMultiplier || 0.05));
      var reputation = opts.reputation || 0;
      var discount = Math.floor(give.count * reputation * 0.01);
      give.count = clamp(give.count + demandBonus - discount, 1, 64);
    }
    return give;
  }
  V.tradePrice = tradePrice;
  V.adjustPrice = tradePrice;

  function tradeLocked(tradeInstance) {
    return tradeInstance.uses >= tradeInstance.maxUses;
  }
  V.tradeLocked = tradeLocked;

  /* Execute a trade against a player inventory. Villager XP/level-up
   * and demand are updated when a villager object is supplied. */
  function executeTrade(inv, tradeInstance, villager, opts) {
    if (!inv || !tradeInstance) return { ok: false, reason: 'invalid' };
    if (tradeLocked(tradeInstance)) return { ok: false, reason: 'locked' };
    var price = tradePrice(tradeInstance, opts);
    if (countItem(inv, price.id) < price.count) {
      return { ok: false, reason: 'cannot_afford', need: price };
    }
    var reward = createStack(tradeInstance.get.id, tradeInstance.get.count);
    if (tradeInstance.get.enchants) {
      reward.enchants = deepClone(tradeInstance.get.enchants);
    }
    if (!canFit(inv, reward) && price.id !== reward.id) {
      /* freeing the payment may make room; check optimistically */
      var freed = spaceFor(inv, reward) +
        (price.id === reward.id ? price.count : 0);
      if (freed < reward.count && emptySlotCount(inv) === 0) {
        return { ok: false, reason: 'inventory_full' };
      }
    }
    removeFromInventory(inv, price.id, price.count);
    var leftover = addToInventory(inv, reward);
    tradeInstance.uses += 1;
    tradeInstance.demand = (tradeInstance.demand || 0) + 1;
    var levelledUp = false;
    if (villager) {
      villager.xp += tradeInstance.xp || 2;
      var newLevel = villagerLevelForXp(villager.xp);
      if (newLevel > villager.level) {
        villager.level = newLevel;
        levelledUp = true;
        var fresh = rollTrades(villager.profession, opts && opts.rng, newLevel);
        /* keep existing trades, append the newly unlocked tier */
        fresh.forEach(function (t) {
          if (t.level === newLevel) villager.trades.push(t);
        });
      }
    }
    return {
      ok: true,
      paid: price,
      received: reward,
      leftover: leftover,
      xp: tradeInstance.xp || 2,
      levelledUp: levelledUp
    };
  }
  V.executeTrade = executeTrade;

  /* Restock: uses reset, demand decays toward zero (prices fall for
   * trades nobody bought). Vanilla allows two restocks per day. */
  function restockVillager(villager) {
    if (!villager) return false;
    if (villager.restocksToday >= 2) return false;
    villager.restocksToday += 1;
    villager.trades.forEach(function (t) {
      if (t.uses === 0 && t.demand > 0) t.demand -= 1;
      t.uses = 0;
    });
    return true;
  }
  V.restockVillager = restockVillager;

  function newDayVillager(villager) {
    if (villager) villager.restocksToday = 0;
    return villager;
  }
  V.newDayVillager = newDayVillager;

  /* Piglin bartering (lite): gold ingot -> weighted reward. */
  var BARTERING = [
    { id: 'enchanted_book', weight: 5, min: 1, max: 1, enchants: { soul_speed: 1 } },
    { id: 'iron_boots', weight: 8, min: 1, max: 1, enchants: { soul_speed: 1 } },
    { id: 'potion', weight: 8, min: 1, max: 1, potion: 'fire_resistance' },
    { id: 'splash_potion', weight: 8, min: 1, max: 1, potion: 'fire_resistance' },
    { id: 'iron_nugget', weight: 10, min: 10, max: 36 },
    { id: 'ender_pearl', weight: 10, min: 2, max: 4 },
    { id: 'string', weight: 20, min: 3, max: 9 },
    { id: 'quartz', weight: 20, min: 5, max: 12 },
    { id: 'obsidian', weight: 40, min: 1, max: 1 },
    { id: 'crying_obsidian', weight: 40, min: 1, max: 3 },
    { id: 'fire_charge', weight: 40, min: 1, max: 1 },
    { id: 'leather', weight: 40, min: 2, max: 4 },
    { id: 'soul_sand', weight: 40, min: 2, max: 8 },
    { id: 'nether_brick', weight: 40, min: 2, max: 8 },
    { id: 'spectral_arrow', weight: 40, min: 6, max: 12 },
    { id: 'gravel', weight: 40, min: 8, max: 16 },
    { id: 'blackstone', weight: 40, min: 8, max: 16 }
  ];
  V.BARTERING = BARTERING;

  function rollBarter(rng) {
    var rand = makeRng(rng);
    var entry = pickWeighted(BARTERING, rand);
    if (!entry) return null;
    var stack = createStack(entry.id, randInt(rand, entry.min, entry.max));
    if (entry.enchants) stack.enchants = deepClone(entry.enchants);
    if (entry.potion) {
      stack.potion = entry.potion;
      stack.effects = deepClone(POTION_TYPES[entry.potion].effects);
    }
    return stack;
  }
  V.rollBarter = rollBarter;

  /* ------------------------------------------------------------------ *
   * Loot tables
   * ------------------------------------------------------------------ */

  function lootEntry(id, weight, min, max, extra) {
    var entry = { id: id, weight: weight, min: min || 1, max: max || min || 1 };
    if (extra) for (var k in extra) if (hasOwn(extra, k)) entry[k] = extra[k];
    return entry;
  }

  var LOOT_TABLES = {
    dungeon: {
      zh: '地牢箱子', rolls: [3, 6],
      entries: [
        lootEntry('saddle', 20), lootEntry('golden_apple', 15),
        lootEntry('enchanted_golden_apple', 2),
        lootEntry('music_disc_13', 15), lootEntry('music_disc_cat', 15),
        lootEntry('name_tag', 20), lootEntry('golden_horse_armor', 15),
        lootEntry('iron_horse_armor', 15), lootEntry('diamond_horse_armor', 10),
        lootEntry('enchanted_book', 10, 1, 1, { randomEnchant: true }),
        lootEntry('iron_ingot', 10, 1, 4), lootEntry('gold_ingot', 10, 1, 4),
        lootEntry('bread', 20, 1, 3), lootEntry('wheat', 20, 1, 4),
        lootEntry('bucket', 10), lootEntry('redstone', 15, 1, 4),
        lootEntry('coal', 15, 1, 4), lootEntry('melon_seeds', 10, 2, 4),
        lootEntry('pumpkin_seeds', 10, 2, 4), lootEntry('beetroot_seeds', 10, 2, 4),
        lootEntry('bone', 10, 1, 8), lootEntry('gunpowder', 10, 1, 8),
        lootEntry('string', 10, 1, 8), lootEntry('rotten_flesh', 10, 1, 8)
      ]
    },
    village: {
      zh: '村莊箱子', rolls: [3, 8],
      entries: [
        lootEntry('bread', 20, 1, 6), lootEntry('apple', 15, 1, 5),
        lootEntry('wheat', 15, 1, 7), lootEntry('potato', 15, 1, 7),
        lootEntry('carrot', 15, 1, 7), lootEntry('emerald', 8, 1, 4),
        lootEntry('iron_ingot', 8, 1, 5), lootEntry('iron_pickaxe', 5),
        lootEntry('iron_sword', 5), lootEntry('iron_helmet', 5),
        lootEntry('iron_chestplate', 5), lootEntry('oak_sapling', 10, 1, 7),
        lootEntry('paper', 10, 1, 4), lootEntry('book', 8, 1, 3),
        lootEntry('compass', 5), lootEntry('map', 5),
        lootEntry('saddle', 5), lootEntry('iron_horse_armor', 5),
        lootEntry('golden_horse_armor', 3), lootEntry('diamond_horse_armor', 1),
        lootEntry('golden_apple', 3), lootEntry('enchanted_book', 5, 1, 1,
          { randomEnchant: true }),
        lootEntry('obsidian', 8, 3, 7), lootEntry('flint', 8, 1, 4),
        lootEntry('torch', 10, 1, 8), lootEntry('white_wool', 10, 1, 8),
        lootEntry('white_bed', 5), lootEntry('flower_pot', 5),
        lootEntry('dandelion', 8, 1, 3), lootEntry('poppy', 8, 1, 3)
      ]
    },
    mineshaft: {
      zh: '廢棄礦坑箱子', rolls: [3, 6],
      entries: [
        lootEntry('torch', 15, 1, 16), lootEntry('bread', 15, 1, 3),
        lootEntry('coal', 15, 3, 8), lootEntry('iron_ingot', 10, 1, 5),
        lootEntry('gold_ingot', 5, 1, 3), lootEntry('redstone', 10, 4, 9),
        lootEntry('lapis_lazuli', 10, 4, 9), lootEntry('diamond', 3, 1, 2),
        lootEntry('rail', 20, 4, 8), lootEntry('powered_rail', 5, 1, 4),
        lootEntry('detector_rail', 5, 1, 4), lootEntry('activator_rail', 5, 1, 4),
        lootEntry('iron_pickaxe', 5), lootEntry('name_tag', 10),
        lootEntry('golden_apple', 5), lootEntry('enchanted_golden_apple', 1),
        lootEntry('pumpkin_seeds', 10, 2, 4), lootEntry('melon_seeds', 10, 2, 4),
        lootEntry('beetroot_seeds', 10, 2, 4),
        lootEntry('glow_berries', 15, 1, 6)
      ]
    },
    temple: {
      zh: '沙漠神殿箱子', rolls: [2, 6],
      entries: [
        lootEntry('diamond', 5, 1, 3), lootEntry('iron_ingot', 10, 1, 5),
        lootEntry('gold_ingot', 15, 2, 7), lootEntry('emerald', 15, 1, 3),
        lootEntry('bone', 25, 4, 6), lootEntry('rotten_flesh', 25, 3, 7),
        lootEntry('saddle', 20), lootEntry('iron_horse_armor', 15),
        lootEntry('golden_horse_armor', 10), lootEntry('diamond_horse_armor', 5),
        lootEntry('enchanted_book', 20, 1, 1, { randomEnchant: true }),
        lootEntry('golden_apple', 20), lootEntry('enchanted_golden_apple', 2),
        lootEntry('tnt', 10, 1, 2), lootEntry('sand', 20, 4, 8),
        lootEntry('gunpowder', 15, 1, 8), lootEntry('string', 15, 1, 8),
        lootEntry('spider_eye', 15, 1, 8)
      ]
    },
    jungle_temple: {
      zh: '叢林神殿箱子', rolls: [2, 6],
      entries: [
        lootEntry('diamond', 3, 1, 2), lootEntry('iron_ingot', 10, 1, 5),
        lootEntry('gold_ingot', 15, 2, 7), lootEntry('emerald', 15, 1, 3),
        lootEntry('bone', 20, 4, 6), lootEntry('rotten_flesh', 16, 3, 7),
        lootEntry('saddle', 15), lootEntry('iron_horse_armor', 15),
        lootEntry('golden_horse_armor', 10), lootEntry('diamond_horse_armor', 5),
        lootEntry('enchanted_book', 15, 1, 1, { randomEnchant: true }),
        lootEntry('bamboo', 20, 1, 3), lootEntry('cocoa_beans', 15, 2, 5)
      ]
    },
    shipwreck: {
      zh: '沉船箱子', rolls: [3, 8],
      entries: [
        lootEntry('paper', 20, 1, 12), lootEntry('map', 10),
        lootEntry('compass', 10), lootEntry('clock', 10),
        lootEntry('feather', 15, 1, 5), lootEntry('book', 10, 1, 5),
        lootEntry('coal', 15, 2, 8), lootEntry('iron_ingot', 10, 1, 5),
        lootEntry('gold_ingot', 10, 1, 5), lootEntry('emerald', 10, 1, 5),
        lootEntry('diamond', 5, 1, 2), lootEntry('tnt', 10, 1, 2),
        lootEntry('leather_helmet', 10), lootEntry('leather_chestplate', 10),
        lootEntry('leather_leggings', 10), lootEntry('leather_boots', 10),
        lootEntry('wheat', 15, 8, 21), lootEntry('carrot', 15, 4, 8),
        lootEntry('potato', 15, 2, 6), lootEntry('poisonous_potato', 10, 2, 6),
        lootEntry('moss_block', 10, 1, 4), lootEntry('bamboo', 15, 1, 3),
        lootEntry('pumpkin', 10, 1, 3), lootEntry('suspicious_stew', 10),
        lootEntry('heart_of_the_sea', 1)
      ]
    },
    stronghold: {
      zh: '要塞箱子', rolls: [2, 6],
      entries: [
        lootEntry('ender_pearl', 10, 1, 2), lootEntry('diamond', 3, 1, 3),
        lootEntry('iron_ingot', 10, 1, 5), lootEntry('gold_ingot', 5, 1, 3),
        lootEntry('redstone', 10, 4, 9), lootEntry('bread', 15, 1, 3),
        lootEntry('apple', 15, 1, 3), lootEntry('iron_pickaxe', 5),
        lootEntry('iron_sword', 5), lootEntry('iron_chestplate', 5),
        lootEntry('iron_helmet', 5), lootEntry('iron_leggings', 5),
        lootEntry('iron_boots', 5), lootEntry('enchanted_book', 10, 1, 1,
          { randomEnchant: true }),
        lootEntry('golden_apple', 5), lootEntry('coal', 10, 3, 8),
        lootEntry('torch', 10, 1, 8), lootEntry('paper', 15, 2, 7),
        lootEntry('book', 15, 1, 3), lootEntry('compass', 5),
        lootEntry('map', 5), lootEntry('saddle', 5),
        lootEntry('iron_horse_armor', 5), lootEntry('golden_horse_armor', 3),
        lootEntry('diamond_horse_armor', 1)
      ]
    },
    ruined_portal: {
      zh: '廢棄傳送門箱子', rolls: [4, 8],
      entries: [
        lootEntry('obsidian', 40, 1, 2), lootEntry('flint', 40, 1, 4),
        lootEntry('iron_nugget', 40, 9, 18), lootEntry('flint_and_steel', 40),
        lootEntry('fire_charge', 40, 1, 1), lootEntry('golden_apple', 15),
        lootEntry('golden_carrot', 15, 4, 12), lootEntry('clock', 15),
        lootEntry('gold_nugget', 15, 4, 24), lootEntry('glistering_melon_slice', 5, 4, 12),
        lootEntry('golden_sword', 15), lootEntry('golden_axe', 15),
        lootEntry('golden_pickaxe', 15), lootEntry('golden_shovel', 15),
        lootEntry('golden_hoe', 15), lootEntry('golden_helmet', 15),
        lootEntry('golden_chestplate', 15), lootEntry('golden_leggings', 15),
        lootEntry('golden_boots', 15), lootEntry('gold_ingot', 5, 2, 8),
        lootEntry('bell', 2), lootEntry('enchanted_golden_apple', 1),
        lootEntry('light_weighted_pressure_plate', 5),
        lootEntry('gold_block', 2), lootEntry('music_disc_pigstep', 5)
      ]
    },
    nether_fortress: {
      zh: '地獄堡壘箱子', rolls: [2, 5],
      entries: [
        lootEntry('diamond', 3, 1, 3), lootEntry('iron_ingot', 5, 1, 5),
        lootEntry('gold_ingot', 5, 1, 3), lootEntry('golden_sword', 5),
        lootEntry('golden_chestplate', 5), lootEntry('flint_and_steel', 5),
        lootEntry('nether_wart', 5, 3, 7), lootEntry('saddle', 10),
        lootEntry('golden_horse_armor', 8), lootEntry('iron_horse_armor', 5),
        lootEntry('diamond_horse_armor', 3), lootEntry('obsidian', 2, 2, 4)
      ]
    },
    bastion: {
      zh: '堡壘遺跡箱子', rolls: [3, 6],
      entries: [
        lootEntry('diamond', 5, 1, 3), lootEntry('netherite_ingot', 2),
        lootEntry('ancient_debris', 8, 1, 2), lootEntry('gold_ingot', 10, 2, 6),
        lootEntry('gold_block', 5, 1, 2), lootEntry('diamond_sword', 6),
        lootEntry('diamond_pickaxe', 6), lootEntry('diamond_chestplate', 6),
        lootEntry('enchanted_book', 10, 1, 1, { randomEnchant: true }),
        lootEntry('golden_apple', 10), lootEntry('arrow', 10, 12, 25),
        lootEntry('spectral_arrow', 10, 10, 22), lootEntry('crossbow', 10),
        lootEntry('iron_block', 5), lootEntry('gilded_blackstone', 10, 8, 17),
        lootEntry('crying_obsidian', 10, 3, 5), lootEntry('magma_cream', 10, 2, 6),
        lootEntry('music_disc_pigstep', 5), lootEntry('netherite_scrap', 8)
      ]
    },
    end_city: {
      zh: '終界城箱子', rolls: [2, 6],
      entries: [
        lootEntry('diamond', 5, 2, 7), lootEntry('iron_ingot', 10, 4, 8),
        lootEntry('gold_ingot', 15, 2, 7), lootEntry('emerald', 2, 2, 6),
        lootEntry('beetroot_seeds', 5, 1, 10), lootEntry('saddle', 3),
        lootEntry('iron_horse_armor', 1), lootEntry('golden_horse_armor', 1),
        lootEntry('diamond_horse_armor', 1),
        lootEntry('diamond_sword', 3, 1, 1, { randomEnchant: true }),
        lootEntry('diamond_pickaxe', 3, 1, 1, { randomEnchant: true }),
        lootEntry('diamond_chestplate', 3, 1, 1, { randomEnchant: true }),
        lootEntry('diamond_helmet', 3, 1, 1, { randomEnchant: true }),
        lootEntry('diamond_leggings', 3, 1, 1, { randomEnchant: true }),
        lootEntry('diamond_boots', 3, 1, 1, { randomEnchant: true }),
        lootEntry('elytra', 1)
      ]
    },
    ancient_city: {
      zh: '遠古城市箱子', rolls: [5, 10],
      entries: [
        lootEntry('enchanted_golden_apple', 2), lootEntry('golden_apple', 10),
        lootEntry('echo_shard', 30, 1, 3), lootEntry('disc_fragment_5', 30, 1, 3),
        lootEntry('music_disc_otherside', 10), lootEntry('name_tag', 30),
        lootEntry('lead', 20), lootEntry('saddle', 20),
        lootEntry('diamond_leggings', 5, 1, 1, { randomEnchant: true }),
        lootEntry('diamond_hoe', 5, 1, 1, { randomEnchant: true }),
        lootEntry('enchanted_book', 10, 1, 1, { randomEnchant: true }),
        lootEntry('iron_ingot', 10, 1, 10), lootEntry('coal', 10, 6, 15),
        lootEntry('amethyst_shard', 20, 1, 15), lootEntry('experience_bottle', 10, 1, 3),
        lootEntry('sculk_sensor', 20, 1, 3), lootEntry('sculk_catalyst', 10, 1, 2),
        lootEntry('swift_sneak_book', 5)
      ]
    },
    buried_treasure: {
      zh: '埋藏的寶藏', rolls: [5, 8],
      entries: [
        lootEntry('heart_of_the_sea', 100), lootEntry('iron_ingot', 20, 1, 4),
        lootEntry('gold_ingot', 10, 1, 4), lootEntry('tnt', 5, 1, 2),
        lootEntry('emerald', 5, 4, 8), lootEntry('diamond', 5, 1, 2),
        lootEntry('prismarine_crystals', 5, 1, 5),
        lootEntry('cooked_cod', 10, 2, 4), lootEntry('cooked_salmon', 10, 2, 4),
        lootEntry('leather_chestplate', 5), lootEntry('iron_sword', 5),
        lootEntry('potion', 5, 1, 1, { potion: 'water_breathing' })
      ]
    },
    fishing: {
      zh: '釣魚', rolls: [1, 1],
      entries: [
        lootEntry('cod', 60), lootEntry('salmon', 25),
        lootEntry('tropical_fish', 2), lootEntry('pufferfish', 13),
        lootEntry('enchanted_book', 1, 1, 1, { randomEnchant: true }),
        lootEntry('fishing_rod', 1), lootEntry('name_tag', 1),
        lootEntry('nautilus_shell', 1), lootEntry('saddle', 1),
        lootEntry('lily_pad', 17), lootEntry('bowl', 10),
        lootEntry('leather', 10), lootEntry('leather_boots', 10),
        lootEntry('rotten_flesh', 10), lootEntry('stick', 5),
        lootEntry('string', 5), lootEntry('potion', 10, 1, 1, { potion: 'water' }),
        lootEntry('bone', 10), lootEntry('ink_sac', 1), lootEntry('tripwire_hook', 10)
      ]
    },
    trial_chamber: {
      zh: '試煉密室', rolls: [3, 6],
      entries: [
        lootEntry('trial_key', 30), lootEntry('emerald', 10, 2, 6),
        lootEntry('iron_ingot', 10, 2, 6), lootEntry('diamond', 5, 1, 3),
        lootEntry('enchanted_book', 10, 1, 1, { randomEnchant: true }),
        lootEntry('golden_apple', 8), lootEntry('arrow', 15, 8, 24),
        lootEntry('wind_charge', 15, 4, 12), lootEntry('breeze_rod', 5, 1, 2),
        lootEntry('heavy_core', 1), lootEntry('ominous_bottle', 5),
        lootEntry('diamond_axe', 4, 1, 1, { randomEnchant: true }),
        lootEntry('diamond_chestplate', 4, 1, 1, { randomEnchant: true })
      ]
    }
  };
  V.LOOT_TABLES = LOOT_TABLES;
  defItem('golden_horse_armor', '金製馬鎧', { category: 'misc', maxStack: 1 });
  defItem('iron_horse_armor', '鐵製馬鎧', { category: 'misc', maxStack: 1 });
  defItem('diamond_horse_armor', '鑽石馬鎧', { category: 'misc', maxStack: 1 });
  defItem('leather_horse_armor', '皮革馬鎧', { category: 'misc', maxStack: 1 });
  defItem('swift_sneak_book', '迅捷潛行附魔書', { category: 'misc', maxStack: 1 });

  function randomEnchantFor(itemId, rand) {
    var pool = enchantableEnchantments(itemId, { allowTreasure: true });
    if (pool.length === 0) return null;
    var enchId = pool[Math.floor(rand() * pool.length)];
    var def = ENCHANTMENTS[enchId];
    return { id: enchId, level: randInt(rand, 1, def.maxLevel) };
  }

  /* Roll a loot table. `table` is a name or a table object.
   * luck shifts weights toward rare (low-weight) entries and adds
   * bonus rolls, like Luck of the Sea / Luck effect. */
  function rollLoot(table, rng, luck) {
    var def = typeof table === 'string' ? LOOT_TABLES[table] : table;
    if (!def || !isArr(def.entries)) return [];
    var rand = makeRng(rng);
    var luckLevel = Math.max(0, Math.floor(luck || 0));
    var rolls = randInt(rand, def.rolls[0], def.rolls[1]) +
      (luckLevel > 0 && rand() < luckLevel * 0.25 ? 1 : 0);
    var weighted = def.entries.map(function (entry) {
      var weight = entry.weight;
      if (luckLevel > 0) {
        /* rare entries gain, common entries lose a little */
        weight = weight <= 10
          ? weight * (1 + luckLevel * 0.5)
          : Math.max(1, weight * (1 - luckLevel * 0.05));
      }
      var copy = {};
      for (var k in entry) if (hasOwn(entry, k)) copy[k] = entry[k];
      copy.weight = weight;
      return copy;
    });
    var out = [];
    for (var r = 0; r < rolls; r++) {
      var entry = pickWeighted(weighted, rand);
      if (!entry) continue;
      if (entry.chance !== undefined && rand() > entry.chance) continue;
      var count = randInt(rand, entry.min, entry.max);
      if (count <= 0) continue;
      var stack = createStack(entry.id, count);
      if (entry.potion) {
        stack.potion = entry.potion;
        stack.effects = deepClone(
          (POTION_TYPES[entry.potion] || POTION_TYPES.water).effects);
      }
      if (entry.randomEnchant) {
        var rolled = randomEnchantFor(entry.id, rand);
        if (rolled) {
          stack.enchants = {};
          stack.enchants[rolled.id] = rolled.level;
        }
      }
      if (entry.enchants) stack.enchants = deepClone(entry.enchants);
      /* merge into an existing identical stack in the result */
      var merged = false;
      for (var i = 0; i < out.length; i++) {
        if (canMerge(out[i], stack)) {
          mergeInto(out[i], stack);
          if (stack.count > 0) out.push(stack);
          merged = true;
          break;
        }
      }
      if (!merged) out.push(stack);
    }
    return out;
  }
  V.rollLoot = rollLoot;

  /* Fill a chest container with loot, scattered into random slots. */
  function fillChestWithLoot(container, table, rng, luck) {
    var slots = slotsOf(container);
    if (!slots) return [];
    var rand = makeRng(rng);
    var loot = rollLoot(table, rand, luck);
    var empty = [];
    for (var i = 0; i < slots.length; i++) if (!slots[i]) empty.push(i);
    empty = shuffle(empty, rand);
    loot.forEach(function (stack, idx) {
      if (idx < empty.length) slots[empty[idx]] = stack;
    });
    return loot;
  }
  V.fillChestWithLoot = fillChestWithLoot;

  /* Mob drop helper (lite): common drops with looting scaling. */
  var MOB_DROPS = {
    zombie: [
      { id: 'rotten_flesh', min: 0, max: 2, looting: true },
      { id: 'iron_ingot', chance: 0.025 }, { id: 'carrot', chance: 0.025 },
      { id: 'potato', chance: 0.025 }
    ],
    skeleton: [
      { id: 'arrow', min: 0, max: 2, looting: true },
      { id: 'bone', min: 0, max: 2, looting: true },
      { id: 'bow', chance: 0.085 }
    ],
    creeper: [{ id: 'gunpowder', min: 0, max: 2, looting: true }],
    spider: [
      { id: 'string', min: 0, max: 2, looting: true },
      { id: 'spider_eye', chance: 0.33, lootingChance: 0.01 }
    ],
    enderman: [{ id: 'ender_pearl', min: 0, max: 1, looting: true }],
    blaze: [{ id: 'blaze_rod', min: 0, max: 1, looting: true }],
    ghast: [
      { id: 'ghast_tear', min: 0, max: 1, looting: true },
      { id: 'gunpowder', min: 0, max: 2, looting: true }
    ],
    slime: [{ id: 'slime_ball', min: 0, max: 2, looting: true }],
    cow: [
      { id: 'leather', min: 0, max: 2, looting: true },
      { id: 'beef', min: 1, max: 3, looting: true }
    ],
    pig: [{ id: 'porkchop', min: 1, max: 3, looting: true }],
    chicken: [
      { id: 'feather', min: 0, max: 2, looting: true },
      { id: 'chicken', min: 1, max: 1 }
    ],
    sheep: [
      { id: 'white_wool', min: 1, max: 1 },
      { id: 'mutton', min: 1, max: 2, looting: true }
    ],
    rabbit: [
      { id: 'rabbit_hide', min: 0, max: 1, looting: true },
      { id: 'rabbit', min: 0, max: 1 },
      { id: 'rabbit_foot', chance: 0.1, lootingChance: 0.03 }
    ],
    witch: [
      { id: 'glass_bottle', min: 0, max: 6 },
      { id: 'glowstone_dust', min: 0, max: 6 },
      { id: 'gunpowder', min: 0, max: 6 },
      { id: 'redstone', min: 0, max: 6 },
      { id: 'spider_eye', min: 0, max: 6 },
      { id: 'sugar', min: 0, max: 6 },
      { id: 'stick', min: 0, max: 6 }
    ],
    wither_skeleton: [
      { id: 'coal', min: 0, max: 1, looting: true },
      { id: 'bone', min: 0, max: 2, looting: true },
      { id: 'wither_skeleton_skull', chance: 0.025, lootingChance: 0.01 }
    ],
    drowned: [
      { id: 'rotten_flesh', min: 0, max: 2, looting: true },
      { id: 'copper_ingot', chance: 0.11, lootingChance: 0.02 },
      { id: 'trident', chance: 0.0625 }
    ],
    guardian: [
      { id: 'prismarine_shard', min: 0, max: 2, looting: true },
      { id: 'cod', min: 0, max: 1 }
    ],
    shulker: [{ id: 'shulker_shell', chance: 0.5, lootingChance: 0.0625 }],
    phantom: [{ id: 'phantom_membrane', min: 0, max: 1, looting: true }],
    pillager: [
      { id: 'arrow', min: 0, max: 2, looting: true },
      { id: 'crossbow', chance: 0.085 }
    ],
    vindicator: [{ id: 'emerald', min: 0, max: 1, looting: true }],
    evoker: [{ id: 'totem_of_undying', min: 1, max: 1 }],
    warden: [{ id: 'sculk_catalyst', min: 1, max: 1 }],
    iron_golem: [
      { id: 'iron_ingot', min: 3, max: 5 },
      { id: 'poppy', min: 0, max: 2 }
    ],
    snow_golem: [{ id: 'snowball', min: 0, max: 15 }],
    bat: [],
    squid: [{ id: 'ink_sac', min: 1, max: 3, looting: true }],
    glow_squid: [{ id: 'glow_ink_sac', min: 1, max: 3, looting: true }],
    bee: [],
    fox: [],
    wolf: [],
    cat: [{ id: 'string', min: 0, max: 2, looting: true }],
    horse: [{ id: 'leather', min: 0, max: 2, looting: true }],
    llama: [{ id: 'leather', min: 0, max: 2, looting: true }],
    polar_bear: [
      { id: 'cod', min: 0, max: 2, looting: true },
      { id: 'salmon', chance: 0.25 }
    ],
    panda: [{ id: 'bamboo', min: 0, max: 2, looting: true }],
    turtle: [{ id: 'seagrass', min: 0, max: 2, looting: true }],
    frog: [],
    axolotl: [],
    allay: [],
    sniffer: [],
    camel: [],
    armadillo: [],
    breeze: [{ id: 'breeze_rod', min: 1, max: 2, looting: true }],
    bogged: [
      { id: 'arrow', min: 0, max: 2, looting: true },
      { id: 'bone', min: 0, max: 2, looting: true },
      { id: 'tipped_arrow', min: 0, max: 1 }
    ],
    stray: [
      { id: 'arrow', min: 0, max: 2, looting: true },
      { id: 'bone', min: 0, max: 2, looting: true },
      { id: 'tipped_arrow', min: 0, max: 1 }
    ],
    husk: [{ id: 'rotten_flesh', min: 0, max: 2, looting: true }],
    cave_spider: [
      { id: 'string', min: 0, max: 2, looting: true },
      { id: 'spider_eye', chance: 0.33, lootingChance: 0.01 }
    ],
    magma_cube: [{ id: 'magma_cream', min: 0, max: 1, looting: true }],
    piglin: [],
    hoglin: [
      { id: 'porkchop', min: 2, max: 4, looting: true },
      { id: 'leather', min: 0, max: 1, looting: true }
    ],
    zoglin: [{ id: 'rotten_flesh', min: 1, max: 3, looting: true }],
    strider: [{ id: 'string', min: 2, max: 5, looting: true }],
    endermite: [],
    silverfish: [],
    vex: [],
    ravager: [{ id: 'saddle', min: 1, max: 1 }],
    elder_guardian: [
      { id: 'prismarine_shard', min: 0, max: 2, looting: true },
      { id: 'wet_sponge', min: 1, max: 1 }
    ],
    wither: [{ id: 'nether_star', min: 1, max: 1 }],
    ender_dragon: []
  };
  V.MOB_DROPS = MOB_DROPS;

  function rollMobDrops(mobId, opts) {
    opts = opts || {};
    var rand = makeRng(opts.rng);
    var looting = opts.looting || 0;
    var entries = MOB_DROPS[mobId] || [];
    var drops = [];
    entries.forEach(function (entry) {
      var count = 0;
      if (entry.chance !== undefined) {
        var chance = entry.chance + (entry.lootingChance || 0) * looting;
        if (rand() < chance) count = 1;
      } else {
        var max = entry.max + (entry.looting ? looting : 0);
        count = randInt(rand, entry.min, max);
        if (opts.cooked) {
          /* fire aspect / lava death cooks meat drops */
          var cookedMap = {
            beef: 'cooked_beef', porkchop: 'cooked_porkchop',
            chicken: 'cooked_chicken', mutton: 'cooked_mutton',
            rabbit: 'cooked_rabbit', cod: 'cooked_cod',
            salmon: 'cooked_salmon', potato: 'baked_potato'
          };
          if (cookedMap[entry.id]) {
            drops.push(createStack(cookedMap[entry.id], count));
            return;
          }
        }
      }
      if (count > 0) drops.push(createStack(entry.id, count));
    });
    return drops.filter(function (s) { return s && s.count > 0; });
  }
  V.rollMobDrops = rollMobDrops;

  /* ------------------------------------------------------------------ *
   * Tooltips & display
   * ------------------------------------------------------------------ */

  function itemTooltip(stack) {
    if (!stack) return [];
    var def = itemDef(stack.id) || {};
    var lines = [];
    lines.push(stackDisplayName(stack));
    if (stack.enchants) {
      Object.keys(stack.enchants).forEach(function (id) {
        lines.push(enchantmentName(id, stack.enchants[id]));
      });
    }
    if (stack.effects && stack.effects.length) {
      stack.effects.forEach(function (effect) {
        lines.push(effectDescription(effect));
      });
    }
    if (typeof def.attackDamage === 'number' && def.attackDamage > 0) {
      lines.push('攻擊傷害：' + attackDamage(stack));
    }
    if (def.armorPoints) {
      lines.push('盔甲值：＋' + def.armorPoints +
        (def.toughness ? '（盔甲韌性 ＋' + def.toughness + '）' : ''));
    }
    if (def.tool) {
      lines.push('挖掘速度：' + miningSpeed(stack) + '×');
    }
    if (typeof def.food === 'number' && def.food > 0) {
      lines.push('飢餓值：＋' + def.food + '　飽食度：＋' + (def.saturation || 0));
    }
    if (fuelValue(stack.id) > 0) {
      lines.push('燃料：可燃燒 ' + fuelValue(stack.id) + ' 秒');
    }
    if (SMELTING[stack.id]) {
      lines.push('可燒製為：' + itemName(SMELTING[stack.id].result));
    }
    var max = maxDurabilityOf(stack.id);
    if (max > 0) {
      var current = typeof stack.durability === 'number' ? stack.durability : max;
      lines.push('耐久度：' + current + ' / ' + max);
    }
    if (stack.lore) {
      stack.lore.forEach(function (line) { lines.push(String(line)); });
    }
    lines.push(stack.id);
    return lines;
  }
  V.itemTooltip = itemTooltip;

  function stackSummary(stack) {
    if (!stack) return '（空）';
    return stackDisplayName(stack) + '×' + stack.count;
  }
  V.stackSummary = stackSummary;

  function inventorySummary(inv) {
    ensureInventory(inv);
    var lines = [];
    var i;
    for (i = 0; i < HOTBAR_SIZE; i++) {
      lines.push((i === inv.selected ? '▶ ' : '　 ') +
        (i + 1) + '. ' + stackSummary(inv.slots[i]));
    }
    for (i = HOTBAR_SIZE; i < INVENTORY_SIZE; i++) {
      if (inv.slots[i]) lines.push('　 ' + stackSummary(inv.slots[i]));
    }
    ARMOR_SLOTS.forEach(function (slot) {
      lines.push(ARMOR_SLOT_ZH[slot] + '：' + stackSummary(inv.armor[slot]));
    });
    lines.push('副手：' + stackSummary(inv.offhand));
    lines.push('盔甲值：' + armorPoints(inv) + ' / 20');
    return lines;
  }
  V.inventorySummary = inventorySummary;

  /* ------------------------------------------------------------------ *
   * Self-test (also used by tests/test-voxel-craft.js style harnesses)
   * ------------------------------------------------------------------ */

  function selfTest() {
    var results = [];
    function check(name, condition) {
      results.push({ name: name, ok: !!condition });
    }
    /* shaped: 4 oak planks -> crafting table, offset in a 3x3 grid */
    var grid = [null, null, null,
      null, createStack('oak_planks', 1), createStack('oak_planks', 1),
      null, createStack('oak_planks', 1), createStack('oak_planks', 1)];
    var match = matchRecipe(grid);
    check('shaped offset crafting_table',
      match && match.result.id === 'crafting_table');
    /* 2x2 grid */
    var grid2 = [createStack('oak_planks', 1), createStack('oak_planks', 1),
      createStack('oak_planks', 1), createStack('oak_planks', 1)];
    check('shaped 2x2 crafting_table',
      matchRecipe(grid2) && matchRecipe(grid2).result.id === 'crafting_table');
    /* mirrored axe pattern */
    var axeGrid = [createStack('iron_ingot', 1), createStack('iron_ingot', 1), null,
      createStack('stick', 1), createStack('iron_ingot', 1), null,
      createStack('stick', 1), null, null];
    var axeMatch = matchRecipe(axeGrid);
    check('mirrored iron_axe', axeMatch && axeMatch.result.id === 'iron_axe');
    /* shapeless */
    var stewGrid = [createStack('brown_mushroom', 1), null, createStack('bowl', 1),
      null, createStack('red_mushroom', 1), null, null, null, null];
    var stew = matchRecipe(stewGrid);
    check('shapeless mushroom_stew', stew && stew.result.id === 'mushroom_stew');
    /* furnace: iron ore + coal over ticks */
    var furnace = createFurnace();
    furnace.input = createStack('iron_ore', 2);
    furnace.fuel = createStack('coal', 1);
    tickFurnace(furnace, 25);
    check('furnace smelts iron', furnace.output &&
      furnace.output.id === 'iron_ingot' && furnace.output.count === 2);
    check('furnace xp banked', furnace.xp > 1);
    /* inventory stacking / overflow */
    var inv = createInventory();
    var leftover = addToInventory(inv, createStack('dirt', 200));
    check('addToInventory stacks', countItem(inv, 'dirt') === 200 && !leftover);
    var full = createInventory();
    for (var i = 0; i < 36; i++) full.slots[i] = createStack('stone', 64);
    var overflow = addToInventory(full, createStack('dirt', 10));
    check('addToInventory overflow', overflow && overflow.count === 10);
    /* click semantics */
    var clickInv = createInventory();
    clickInv.slots[0] = createStack('dirt', 10);
    var held = clickSlot(clickInv, 0, null, 'right');
    check('right click picks half', held && held.count === 5 &&
      clickInv.slots[0].count === 5);
    held = clickSlot(clickInv, 1, held, 'right');
    check('right click places one', held && held.count === 4 &&
      clickInv.slots[1].count === 1);
    held = clickSlot(clickInv, 0, held, 'left');
    check('left click merges', !held && clickInv.slots[0].count === 9);
    /* armor validation */
    var armorInv = createInventory();
    var refused = clickSlot(armorInv, 'armor:helmet',
      createStack('iron_boots', 1), 'left');
    check('armor slot refuses wrong piece',
      refused && refused.id === 'iron_boots' && !armorInv.armor.helmet);
    /* loot */
    var loot = rollLoot('dungeon', 12345, 0);
    check('loot roll returns items', loot.length > 0 &&
      loot.every(function (s) { return s.count > 0; }));
    /* brewing + enchanting */
    var awkward = brewPotion(potionStack('water'), 'nether_wart');
    check('brewing awkward', awkward && awkward.potion === 'awkward');
    var sword = createStack('diamond_sword', 1);
    var applied = applyEnchantment(sword, 'sharpness', 5);
    check('enchant sharpness', applied.ok && sword.enchants.sharpness === 5);
    /* trading */
    var trades = rollTrades('farmer', 42, 1);
    check('rollTrades', trades.length === 2);
    var passed = results.filter(function (r) { return r.ok; }).length;
    return { passed: passed, total: results.length, results: results };
  }
  V.selfTest = selfTest;

  /* Counts for reporting / integration checks. */
  V.craftStats = function () {
    return {
      items: Object.keys(ITEMS).length,
      recipes: RECIPES.length,
      shaped: RECIPES.filter(function (r) { return r.type === 'shaped'; }).length,
      shapeless: RECIPES.filter(function (r) { return r.type === 'shapeless'; }).length,
      smelting: Object.keys(SMELTING).length,
      fuels: Object.keys(FUELS).length,
      brewing: BREWING.length,
      enchantments: Object.keys(ENCHANTMENTS).length,
      professions: Object.keys(VILLAGER_TRADES).length,
      lootTables: Object.keys(LOOT_TABLES).length
    };
  };

})();
