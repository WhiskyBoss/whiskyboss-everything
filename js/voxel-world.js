/* WhiskyBoss Everything — Voxelcraft 世界核心 (voxel-world.js)
 * 區塊儲存、光照傳播、方塊更新、流體、隨機刻、爆炸、天氣與存檔序列化。
 * 載入順序:voxel-blocks → voxel-gen → voxel-world → 其餘模組。
 * 本檔在 voxel-gen 缺席時以平坦地形退路運作,方便單獨測試。
 */
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var V = KOS.voxel || (KOS.voxel = {});
  /* 保存 voxel-gen 先載入的函式,本檔的 world 版 API 會覆蓋同名者 */
  var genBiomeAt = (typeof V.biomeAt === 'function') ? V.biomeAt : null;
  var genHeightAt = (typeof V.heightAt === 'function') ? V.heightAt : null;
  var genFindSpawn = (typeof V.findSpawn === 'function') ? V.findSpawn : null;
  V.genBiomeAt = genBiomeAt;
  V.genHeightAt = genHeightAt;

  /* ================= 基本常數 ================= */
  V.CHUNK = 16;
  V.WORLD_H = 64;
  V.SEA = 26;
  V.TICKS_PER_DAY = 24000;
  V.TICKS_PER_SECOND = 20;
  V.SAVE_VERSION = 1;
  var CHUNK = V.CHUNK;
  var WORLD_H = V.WORLD_H;
  var SEA = V.SEA;
  var CHUNK_VOL = CHUNK * CHUNK * WORLD_H; /* 16384 */

  /* 方塊 id 對照表(與 voxel-blocks 共享契約) */
  var ID = {
    air: 0, stone: 1, grass: 2, dirt: 3, cobblestone: 4, planks: 5, log: 6,
    leaves: 7, sand: 8, gravel: 9, glass: 10, bedrock: 11, water: 12, lava: 13,
    coal_ore: 14, iron_ore: 15, gold_ore: 16, diamond_ore: 17, redstone_ore: 18,
    lapis_ore: 19, emerald_ore: 20, sandstone: 21, snow: 22, ice: 23, clay: 24,
    brick: 25, stone_brick: 26, bookshelf: 27, crafting_table: 28, furnace: 29,
    chest: 30, torch: 31, tnt: 32, obsidian: 33, glowstone: 34, wool: 35,
    pumpkin: 36, melon: 37, cactus: 38, sugar_cane: 39, tall_grass: 40,
    flower_red: 41, flower_yellow: 42, mushroom: 43, sapling: 44, wheat_crop: 45,
    farmland: 46, door: 47, ladder: 48, fence: 49, slab: 50, redstone_wire: 51,
    lever: 52, redstone_lamp: 53, piston: 54, pressure_plate: 55, button: 56,
    redstone_torch: 57, repeater: 58, bed: 59, sign: 60, rail: 61, cobweb: 62,
    sponge: 63, netherrack: 64, soul_sand: 65, quartz_block: 66, iron_block: 67,
    gold_block: 68, diamond_block: 69, emerald_block: 70, lapis_block: 71,
    coal_block: 72, mossy_cobble: 73, cracked_stone_brick: 74, chiseled_stone: 75,
    granite: 76, diorite: 77, andesite: 78, podzol: 79, mycelium: 80,
    terracotta: 81, concrete: 82, prismarine: 83, sea_lantern: 84, magma: 85,
    bone_block: 86, hay_bale: 87, stairs: 88, gravel_path: 89, coarse_dirt: 90,
    packed_ice: 91, blue_ice: 92, coral: 93, kelp: 94, bamboo: 95, lantern: 96,
    campfire: 97, barrel: 98, composter: 99, beehive: 100, honey_block: 101,
    slime_block: 102, honeycomb_block: 103, lodestone: 104, crying_obsidian: 105,
    basalt: 106, blackstone: 107, warped_planks: 108, crimson_planks: 109,
    shroomlight: 110, ancient_debris: 111, netherite_block: 112, copper_block: 113,
    amethyst_block: 114, calcite: 115, tuff: 116, deepslate: 117, dripstone: 118,
    moss_block: 119, azalea_leaves: 120, rooted_dirt: 121, mud: 122,
    mangrove_log: 123, cherry_log: 124, cherry_leaves: 125, bamboo_planks: 126,
    sculk: 127, reinforced_deepslate: 128
  };
  V.ID = ID;
  V.BLOCK_COUNT = 129;

  var NAME_BY_ID = [];
  Object.keys(ID).forEach(function (name) { NAME_BY_ID[ID[name]] = name; });
  V.NAME_BY_ID = NAME_BY_ID;
  V.blockName = function (id) { return NAME_BY_ID[id] || 'unknown_' + id; };
  V.blockId = function (name) {
    return Object.prototype.hasOwnProperty.call(ID, name) ? ID[name] : -1;
  };

  /* 繁體中文顯示名稱(UI 用) */
  var ZH = [
    '空氣', '石頭', '草方塊', '泥土', '鵝卵石', '木板', '原木', '樹葉',
    '沙', '礫石', '玻璃', '基岩', '水', '熔岩', '煤礦石', '鐵礦石',
    '金礦石', '鑽石礦石', '紅石礦石', '青金石礦石', '綠寶石礦石', '砂岩',
    '雪', '冰', '黏土', '磚塊', '石磚', '書櫃', '工作台', '熔爐',
    '箱子', '火把', 'TNT', '黑曜石', '螢光石', '羊毛', '南瓜', '西瓜',
    '仙人掌', '甘蔗', '草', '紅花', '黃花', '蘑菇', '樹苗', '小麥',
    '耕地', '門', '梯子', '柵欄', '半磚', '紅石粉', '拉桿', '紅石燈',
    '活塞', '壓力板', '按鈕', '紅石火把', '紅石中繼器', '床', '告示牌',
    '鐵軌', '蜘蛛網', '海綿', '地獄石', '靈魂沙', '石英塊', '鐵塊',
    '金塊', '鑽石塊', '綠寶石塊', '青金石塊', '煤炭塊', '苔鵝卵石',
    '裂紋石磚', '雕紋石磚', '花崗岩', '閃長岩', '安山岩', '灰壤',
    '菌絲土', '陶土', '混凝土', '海磷石', '海燈籠', '岩漿塊', '骨塊',
    '乾草捆', '樓梯', '礫石小徑', '粗泥', '浮冰', '藍冰', '珊瑚',
    '海帶', '竹子', '燈籠', '營火', '木桶', '堆肥桶', '蜂巢', '蜂蜜塊',
    '黏液塊', '蜂巢塊', '磁石', '哭泣的黑曜石', '玄武岩', '黑石',
    '扭曲木板', '緋紅木板', '菌光體', '遠古遺骸', '獄髓塊', '銅塊',
    '紫水晶塊', '方解石', '凝灰岩', '深板岩', '鐘乳石', '苔蘚塊',
    '杜鵑樹葉', '纏根泥土', '泥巴', '紅樹原木', '櫻花原木', '櫻花樹葉',
    '竹板', '伏聆', '強化深板岩'
  ];
  V.BLOCK_ZH = ZH;
  V.blockZh = function (id) { return ZH[id] || ('方塊 ' + id); };

  /* ================= 方塊性質(退路表) =================
   * voxel-blocks 載入後優先讀 V.BLOCKS;此表保證本檔可獨立運作,
   * 同時補齊 BLOCKS 未提供的欄位(爆炸抗性、光衰減等)。
   */
  function idSet(list) {
    var s = {};
    list.forEach(function (id) { s[id] = true; });
    return s;
  }
  var NON_SOLID = idSet([
    ID.air, ID.water, ID.lava, ID.torch, ID.sugar_cane, ID.tall_grass,
    ID.flower_red, ID.flower_yellow, ID.mushroom, ID.sapling, ID.wheat_crop,
    ID.door, ID.ladder, ID.redstone_wire, ID.lever, ID.pressure_plate,
    ID.button, ID.redstone_torch, ID.repeater, ID.sign, ID.rail, ID.cobweb,
    ID.kelp, ID.bamboo, ID.lantern, ID.campfire
  ]);
  var NON_OPAQUE = idSet([
    ID.air, ID.leaves, ID.glass, ID.water, ID.lava, ID.ice, ID.torch,
    ID.sugar_cane, ID.tall_grass, ID.flower_red, ID.flower_yellow,
    ID.mushroom, ID.sapling, ID.wheat_crop, ID.door, ID.ladder, ID.fence,
    ID.slab, ID.redstone_wire, ID.lever, ID.pressure_plate, ID.button,
    ID.redstone_torch, ID.repeater, ID.bed, ID.sign, ID.rail, ID.cobweb,
    ID.kelp, ID.bamboo, ID.lantern, ID.campfire, ID.stairs, ID.cactus,
    ID.azalea_leaves, ID.cherry_leaves, ID.coral, ID.snow, ID.honey_block,
    ID.slime_block, ID.amethyst_block, ID.beehive
  ]);
  var GRAVITY_BLOCKS = idSet([ID.sand, ID.gravel, ID.dripstone]);
  var FLAMMABLE = idSet([
    ID.planks, ID.log, ID.leaves, ID.bookshelf, ID.crafting_table, ID.chest,
    ID.wool, ID.pumpkin, ID.melon, ID.tall_grass, ID.flower_red,
    ID.flower_yellow, ID.sapling, ID.wheat_crop, ID.door, ID.ladder,
    ID.fence, ID.bed, ID.sign, ID.cobweb, ID.hay_bale, ID.stairs, ID.bamboo,
    ID.barrel, ID.composter, ID.beehive, ID.sugar_cane, ID.mangrove_log,
    ID.cherry_log, ID.cherry_leaves, ID.bamboo_planks, ID.azalea_leaves,
    ID.coal_block
  ]);
  var SUPPORT_REQUIRED = idSet([
    ID.torch, ID.sugar_cane, ID.tall_grass, ID.flower_red, ID.flower_yellow,
    ID.mushroom, ID.sapling, ID.wheat_crop, ID.door, ID.ladder,
    ID.redstone_wire, ID.lever, ID.pressure_plate, ID.button,
    ID.redstone_torch, ID.repeater, ID.bed, ID.sign, ID.rail, ID.snow,
    ID.kelp, ID.bamboo, ID.cactus, ID.coral, ID.lantern, ID.campfire
  ]);
  /* 自體發光等級 */
  var EMISSION = {};
  EMISSION[ID.lava] = 15;
  EMISSION[ID.torch] = 14;
  EMISSION[ID.glowstone] = 15;
  EMISSION[ID.redstone_lamp] = 15;
  EMISSION[ID.redstone_torch] = 7;
  EMISSION[ID.sea_lantern] = 15;
  EMISSION[ID.magma] = 3;
  EMISSION[ID.lantern] = 15;
  EMISSION[ID.campfire] = 15;
  EMISSION[ID.shroomlight] = 15;
  EMISSION[ID.crying_obsidian] = 10;
  EMISSION[ID.sculk] = 1;
  EMISSION[ID.amethyst_block] = 2;
  EMISSION[ID.furnace] = 0; /* 燃燒中由 meta 決定,見 emissionOf */
  /* 光線穿透衰減(額外成本):樹葉/水較不透光 */
  var ATTENUATION = {};
  ATTENUATION[ID.leaves] = 2;
  ATTENUATION[ID.azalea_leaves] = 2;
  ATTENUATION[ID.cherry_leaves] = 2;
  ATTENUATION[ID.water] = 2;
  ATTENUATION[ID.ice] = 1;
  ATTENUATION[ID.cobweb] = 1;
  ATTENUATION[ID.honey_block] = 1;
  ATTENUATION[ID.slime_block] = 1;
  /* 爆炸抗性:基岩/強化深板岩免疫,黑曜石近乎免疫 */
  var BLAST = {};
  BLAST[ID.bedrock] = Infinity;
  BLAST[ID.reinforced_deepslate] = Infinity;
  BLAST[ID.obsidian] = 1200;
  BLAST[ID.crying_obsidian] = 1200;
  BLAST[ID.ancient_debris] = 1200;
  BLAST[ID.netherite_block] = 1200;
  BLAST[ID.water] = 100;
  BLAST[ID.lava] = 100;
  BLAST[ID.stone] = 6;
  BLAST[ID.cobblestone] = 6;
  BLAST[ID.stone_brick] = 6;
  BLAST[ID.brick] = 6;
  BLAST[ID.deepslate] = 6;
  BLAST[ID.blackstone] = 6;
  BLAST[ID.basalt] = 4.2;
  BLAST[ID.iron_block] = 6;
  BLAST[ID.gold_block] = 6;
  BLAST[ID.diamond_block] = 6;
  BLAST[ID.emerald_block] = 6;
  BLAST[ID.lapis_block] = 3;
  BLAST[ID.coal_block] = 6;
  BLAST[ID.copper_block] = 6;
  BLAST[ID.quartz_block] = 0.8;
  BLAST[ID.sandstone] = 0.8;
  BLAST[ID.grass] = 0.6;
  BLAST[ID.dirt] = 0.5;
  BLAST[ID.sand] = 0.5;
  BLAST[ID.gravel] = 0.6;
  BLAST[ID.planks] = 3;
  BLAST[ID.log] = 2;
  BLAST[ID.leaves] = 0.2;
  BLAST[ID.glass] = 0.3;
  BLAST[ID.wool] = 0.8;
  BLAST[ID.tnt] = 0;
  BLAST[ID.snow] = 0.1;
  BLAST[ID.ice] = 0.5;
  BLAST[ID.clay] = 0.6;
  BLAST[ID.netherrack] = 0.4;
  BLAST[ID.soul_sand] = 0.5;
  BLAST[ID.glowstone] = 0.3;
  BLAST[ID.bookshelf] = 1.5;
  BLAST[ID.chest] = 2.5;
  BLAST[ID.furnace] = 3.5;
  BLAST[ID.crafting_table] = 2.5;
  BLAST[ID.pumpkin] = 1;
  BLAST[ID.melon] = 1;
  BLAST[ID.cactus] = 0.4;
  BLAST[ID.sponge] = 0.6;
  BLAST[ID.hay_bale] = 0.5;
  BLAST[ID.bone_block] = 2;
  BLAST[ID.terracotta] = 4.2;
  BLAST[ID.concrete] = 1.8;
  BLAST[ID.prismarine] = 6;
  BLAST[ID.sea_lantern] = 0.3;
  BLAST[ID.magma] = 0.5;
  /* 硬度(挖掘時間參考,供 player 模組退路使用) */
  var HARDNESS = {};
  HARDNESS[ID.bedrock] = Infinity;
  HARDNESS[ID.reinforced_deepslate] = Infinity;
  HARDNESS[ID.obsidian] = 50;
  HARDNESS[ID.crying_obsidian] = 50;
  HARDNESS[ID.ancient_debris] = 30;
  HARDNESS[ID.netherite_block] = 50;
  HARDNESS[ID.stone] = 1.5;
  HARDNESS[ID.cobblestone] = 2;
  HARDNESS[ID.deepslate] = 3;
  HARDNESS[ID.dirt] = 0.5;
  HARDNESS[ID.grass] = 0.6;
  HARDNESS[ID.sand] = 0.5;
  HARDNESS[ID.gravel] = 0.6;
  HARDNESS[ID.planks] = 2;
  HARDNESS[ID.log] = 2;
  HARDNESS[ID.leaves] = 0.2;
  HARDNESS[ID.glass] = 0.3;
  HARDNESS[ID.snow] = 0.1;
  HARDNESS[ID.ice] = 0.5;
  HARDNESS[ID.diamond_ore] = 3;
  HARDNESS[ID.iron_ore] = 3;
  HARDNESS[ID.gold_ore] = 3;
  HARDNESS[ID.coal_ore] = 3;

  /* 從 V.BLOCKS 取定義:支援陣列(以 id 索引)或物件(以名稱索引)兩種形狀 */
  var _blocksCacheRef = null;
  var _blocksById = null;
  function blockDef(id) {
    var B = V.BLOCKS;
    if (!B) return null;
    if (Array.isArray(B)) return B[id] || null;
    if (_blocksCacheRef !== B) {
      _blocksCacheRef = B;
      _blocksById = {};
      Object.keys(B).forEach(function (name) {
        var def = B[name];
        if (def && typeof def === 'object') {
          var did = (typeof def.id === 'number') ? def.id : ID[name];
          if (typeof did === 'number') _blocksById[did] = def;
        }
      });
    }
    return _blocksById[id] || null;
  }
  V.blockDef = blockDef;

  function defProp(id, keys) {
    var def = blockDef(id);
    if (!def) return undefined;
    for (var i = 0; i < keys.length; i++) {
      if (def[keys[i]] !== undefined) return def[keys[i]];
    }
    return undefined;
  }

  /* 性質快取表:光照/物理熱路徑直接查表,V.BLOCKS 換參考時重建 */
  var PROP = null;
  var _propSource = undefined;
  function ensurePropTables() {
    if (PROP && _propSource === V.BLOCKS) return PROP;
    _propSource = V.BLOCKS;
    PROP = {
      solid: new Uint8Array(256), opaque: new Uint8Array(256),
      gravity: new Uint8Array(256), flammable: new Uint8Array(256),
      support: new Uint8Array(256), attenuation: new Uint8Array(256),
      emission: new Uint8Array(256),
      blast: new Float64Array(256), hardness: new Float64Array(256)
    };
    for (var id = 0; id < 256; id++) {
      var v;
      v = defProp(id, ['solid', 'isSolid', 'collidable']);
      PROP.solid[id] = id && (v !== undefined ? !!v : !NON_SOLID[id]) ? 1 : 0;
      v = defProp(id, ['opaque', 'isOpaque']);
      if (v === undefined) {
        var t = defProp(id, ['transparent']);
        v = t !== undefined ? !t : !NON_OPAQUE[id];
      }
      PROP.opaque[id] = id && v ? 1 : 0;
      v = defProp(id, ['gravity', 'falls', 'gravityAffected']);
      PROP.gravity[id] = (v !== undefined ? !!v : !!GRAVITY_BLOCKS[id]) ? 1 : 0;
      v = defProp(id, ['flammable', 'burnable']);
      PROP.flammable[id] = (v !== undefined ? !!v : !!FLAMMABLE[id]) ? 1 : 0;
      v = defProp(id, ['supportRequired', 'needsSupport', 'requiresSupport']);
      PROP.support[id] = (v !== undefined ? !!v : !!SUPPORT_REQUIRED[id]) ? 1 : 0;
      v = defProp(id, ['attenuation', 'lightAttenuation', 'opacity']);
      PROP.attenuation[id] = !id ? 0 : PROP.opaque[id] ? 15
        : (typeof v === 'number' ? Math.max(0, Math.min(15, v))
          : (ATTENUATION[id] || 0));
      v = defProp(id, ['light', 'lightLevel', 'emission', 'emitsLight']);
      PROP.emission[id] = typeof v === 'number' ? v
        : v === true ? (EMISSION[id] || 15) : (EMISSION[id] || 0);
      v = defProp(id, ['blastResistance', 'blast', 'explosionResistance']);
      PROP.blast[id] = typeof v === 'number' ? v
        : BLAST[id] !== undefined ? BLAST[id] : (PROP.solid[id] ? 1 : 0);
      v = defProp(id, ['hardness']);
      PROP.hardness[id] = typeof v === 'number' ? v
        : HARDNESS[id] !== undefined ? HARDNESS[id] : (PROP.solid[id] ? 1 : 0);
    }
    return PROP;
  }
  V.propTables = ensurePropTables;
  V.isSolidId = function (id) {
    return !!id && !!ensurePropTables().solid[id];
  };
  V.isOpaqueId = function (id) {
    return !!id && !!ensurePropTables().opaque[id];
  };
  V.isGravityId = function (id) {
    return !!ensurePropTables().gravity[id];
  };
  V.isFlammableId = function (id) {
    return !!ensurePropTables().flammable[id];
  };
  V.needsSupportId = function (id) {
    return !!ensurePropTables().support[id];
  };
  V.isFluidId = function (id) { return id === ID.water || id === ID.lava; };
  V.isReplaceableId = function (id) {
    return id === ID.air || id === ID.tall_grass || id === ID.flower_red ||
      id === ID.flower_yellow || id === ID.snow || id === ID.water ||
      id === ID.lava || id === ID.cobweb || id === ID.kelp;
  };
  V.emissionOf = function (id, meta) {
    if (id === ID.furnace) return (meta && (meta & 8)) ? 13 : 0;
    if (id === ID.redstone_lamp) return (meta === undefined || meta) ? 15 : 0;
    if (id === ID.redstone_ore) return (meta && (meta & 1)) ? 9 : 0;
    return ensurePropTables().emission[id] || 0;
  };
  V.attenuationOf = function (id) {
    return id ? ensurePropTables().attenuation[id] : 0;
  };
  V.blastResistance = function (id) {
    return ensurePropTables().blast[id];
  };
  V.hardnessOf = function (id) {
    return ensurePropTables().hardness[id];
  };
  V.isLogId = function (id) {
    return id === ID.log || id === ID.mangrove_log || id === ID.cherry_log;
  };
  V.isLeavesId = function (id) {
    return id === ID.leaves || id === ID.azalea_leaves || id === ID.cherry_leaves;
  };
  V.isPlantId = function (id) {
    return id === ID.tall_grass || id === ID.flower_red || id === ID.flower_yellow ||
      id === ID.mushroom || id === ID.sapling || id === ID.wheat_crop ||
      id === ID.sugar_cane || id === ID.cactus || id === ID.bamboo ||
      id === ID.kelp || id === ID.coral;
  };

  /* ================= 通用工具 ================= */
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  V.clamp = clamp;
  function floorDiv(a, b) { return Math.floor(a / b); }
  V.chunkCoord = function (v) { return floorDiv(Math.floor(v), CHUNK); };
  V.localCoord = function (v) {
    var f = Math.floor(v);
    return ((f % CHUNK) + CHUNK) % CHUNK;
  };
  function chunkKey(cx, cz) { return cx + ',' + cz; }
  V.chunkKey = chunkKey;
  function blockKey(x, y, z) { return x + ',' + y + ',' + z; }
  V.blockKey = blockKey;
  function parseBlockKey(key) {
    var p = String(key).split(',');
    return { x: +p[0] || 0, y: +p[1] || 0, z: +p[2] || 0 };
  }
  V.parseBlockKey = parseBlockKey;
  function idx(lx, y, lz) { return (y * CHUNK + lz) * CHUNK + lx; }
  V.blockIndex = idx;

  /* 種子雜湊:字串/數字皆可,輸出 uint32 */
  V.hashSeed = function (seed) {
    if (typeof seed === 'number' && isFinite(seed)) return seed >>> 0;
    var s = String(seed === undefined || seed === null ? 'kavalan' : seed);
    var h = 2166136261 >>> 0;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    /* 再攪拌一次,避免相近字串種子產生相近地形 */
    h ^= h >>> 16;
    h = Math.imul(h, 2246822519) >>> 0;
    h ^= h >>> 13;
    return h >>> 0;
  };

  /* 可序列化狀態的 RNG(mulberry32) */
  function makeRng(state) {
    var s = (state >>> 0) || 1;
    return {
      get state() { return s >>> 0; },
      set state(v) { s = (v >>> 0) || 1; },
      next: function () {
        s = (s + 0x6D2B79F5) >>> 0;
        var t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1) >>> 0;
        t ^= (t + Math.imul(t ^ (t >>> 7), t | 61)) >>> 0;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      },
      int: function (n) { return Math.floor(this.next() * n); },
      range: function (lo, hi) { return lo + this.next() * (hi - lo); },
      chance: function (p) { return this.next() < p; },
      pick: function (arr) { return arr[this.int(arr.length)]; }
    };
  }
  V.makeRng = makeRng;

  /* 座標雜湊(與載入順序無關的確定性隨機) */
  V.hash3 = function (seed, x, y, z) {
    var h = (seed >>> 0) ^ Math.imul(x | 0, 374761393) ^
      Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1103515245) >>> 0;
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
  V.hash2 = function (seed, x, z) { return V.hash3(seed, x, 0, z); };

  var DIRS6 = [
    [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]
  ];
  var DIRS4 = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
  V.DIRS6 = DIRS6;
  V.DIRS4 = DIRS4;
  /* 面向編碼 meta 約定:0 下 1 上 2 北(-z) 3 南(+z) 4 西(-x) 5 東(+x) */
  V.FACE_NORMALS = [
    [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]
  ];
  V.FACE_NAMES_ZH = ['下', '上', '北', '南', '西', '東'];
  V.oppositeFace = function (f) { return f ^ 1; };

  /* ================= 生態域退路表 ================= */
  var BIOMES = {
    plains: { zh: '平原', temp: 0.8, rain: 0.4, snow: false, trees: 0.01 },
    forest: { zh: '森林', temp: 0.7, rain: 0.8, snow: false, trees: 0.08 },
    birch_forest: { zh: '樺木森林', temp: 0.6, rain: 0.6, snow: false, trees: 0.06 },
    taiga: { zh: '針葉林', temp: 0.25, rain: 0.8, snow: true, trees: 0.05 },
    snowy_taiga: { zh: '雪地針葉林', temp: -0.5, rain: 0.4, snow: true, trees: 0.04 },
    snow_plains: { zh: '雪原', temp: -0.5, rain: 0.5, snow: true, trees: 0.002 },
    desert: { zh: '沙漠', temp: 2.0, rain: 0.0, snow: false, trees: 0.0 },
    savanna: { zh: '莽原', temp: 1.2, rain: 0.0, snow: false, trees: 0.01 },
    jungle: { zh: '叢林', temp: 0.95, rain: 0.9, snow: false, trees: 0.15 },
    swamp: { zh: '沼澤', temp: 0.8, rain: 0.9, snow: false, trees: 0.02 },
    mountains: { zh: '山地', temp: 0.2, rain: 0.3, snow: true, trees: 0.005 },
    ocean: { zh: '海洋', temp: 0.5, rain: 0.5, snow: false, trees: 0.0 },
    deep_ocean: { zh: '深海', temp: 0.5, rain: 0.5, snow: false, trees: 0.0 },
    river: { zh: '河流', temp: 0.5, rain: 0.5, snow: false, trees: 0.0 },
    beach: { zh: '海灘', temp: 0.8, rain: 0.4, snow: false, trees: 0.0 },
    mushroom_fields: { zh: '蘑菇島', temp: 0.9, rain: 1.0, snow: false, trees: 0.0 },
    cherry_grove: { zh: '櫻花林', temp: 0.5, rain: 0.8, snow: false, trees: 0.06 },
    mangrove_swamp: { zh: '紅樹林沼澤', temp: 0.8, rain: 0.9, snow: false, trees: 0.05 },
    bamboo_jungle: { zh: '竹林', temp: 0.95, rain: 0.9, snow: false, trees: 0.1 },
    meadow: { zh: '草甸', temp: 0.5, rain: 0.8, snow: false, trees: 0.01 },
    badlands: { zh: '惡地', temp: 2.0, rain: 0.0, snow: false, trees: 0.0 },
    ice_spikes: { zh: '冰刺之地', temp: -0.7, rain: 0.5, snow: true, trees: 0.0 },
    nether: { zh: '地獄', temp: 2.0, rain: 0.0, snow: false, trees: 0.0 },
    cave: { zh: '洞穴', temp: 0.5, rain: 0.0, snow: false, trees: 0.0 }
  };
  V.BIOMES_FALLBACK = BIOMES;
  V.biomeInfo = function (name) {
    if (V.BIOME_INFO && V.BIOME_INFO[name]) return V.BIOME_INFO[name];
    if (V.BIOMES && !Array.isArray(V.BIOMES) && V.BIOMES[name]) return V.BIOMES[name];
    return BIOMES[name] || BIOMES.plains;
  };
  V.biomeZh = function (name) {
    var info = V.biomeInfo(name);
    return (info && (info.zh || info.nameZh || info.name)) || String(name || '平原');
  };
  V.isSnowBiome = function (name) {
    var info = V.biomeInfo(name);
    if (info && typeof info.snow === 'boolean') return info.snow;
    if (info && typeof info.temp === 'number') return info.temp < 0.15;
    return /snow|taiga|ice/.test(String(name || ''));
  };
  V.isDryBiome = function (name) {
    var info = V.biomeInfo(name);
    if (info && typeof info.rain === 'number') return info.rain <= 0.05;
    return /desert|badlands|savanna|nether/.test(String(name || ''));
  };

  /* 平滑值噪聲(退路地形與生態域用) */
  function smoothNoise(seed, x, z, scale) {
    var fx = x / scale;
    var fz = z / scale;
    var ix = Math.floor(fx);
    var iz = Math.floor(fz);
    var tx = fx - ix;
    var tz = fz - iz;
    var sx = tx * tx * (3 - 2 * tx);
    var sz = tz * tz * (3 - 2 * tz);
    var a = V.hash2(seed, ix, iz);
    var b = V.hash2(seed, ix + 1, iz);
    var c = V.hash2(seed, ix, iz + 1);
    var d = V.hash2(seed, ix + 1, iz + 1);
    return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
  }
  V.smoothNoise = smoothNoise;
  V.fbm = function (seed, x, z, octaves, scale) {
    var sum = 0;
    var amp = 1;
    var total = 0;
    var s = scale || 64;
    for (var i = 0; i < (octaves || 4); i++) {
      sum += smoothNoise(seed + i * 1013, x, z, s) * amp;
      total += amp;
      amp *= 0.5;
      s *= 0.5;
    }
    return sum / total;
  };

  /* 退路生態域判定(gen 模組缺席時) */
  function fallbackBiomeAt(seed, x, z) {
    var temp = V.fbm(seed ^ 0x51ab, x, z, 3, 180);
    var moist = V.fbm(seed ^ 0x9e37, x, z, 3, 160);
    var h = fallbackHeightAt(seed, x, z);
    if (h < SEA - 4) return 'deep_ocean';
    if (h < SEA) return 'ocean';
    if (h <= SEA + 1) return temp > 0.72 ? 'desert' : 'beach';
    if (h > SEA + 22) return 'mountains';
    if (temp < 0.28) return moist > 0.5 ? 'snowy_taiga' : 'snow_plains';
    if (temp < 0.42) return 'taiga';
    if (temp > 0.78) return moist < 0.35 ? 'desert' : 'savanna';
    if (temp > 0.66 && moist > 0.62) return 'jungle';
    if (moist > 0.68) return 'swamp';
    if (moist > 0.52) return 'forest';
    return 'plains';
  }
  function fallbackHeightAt(seed, x, z) {
    var base = V.fbm(seed, x, z, 4, 96);
    var hills = V.fbm(seed ^ 0x1234, x, z, 3, 28);
    var h = SEA - 6 + base * 22 + (hills - 0.5) * 8;
    return clamp(Math.round(h), 4, WORLD_H - 12);
  }

  /* ================= 區塊 ================= */
  function emptyChunk(cx, cz) {
    return {
      cx: cx,
      cz: cz,
      blocks: new Uint8Array(CHUNK_VOL),
      meta: new Uint8Array(CHUNK_VOL),
      light: new Uint8Array(CHUNK_VOL),
      biomes: new Array(CHUNK * CHUNK).fill('plains'),
      heightmap: new Int16Array(CHUNK * CHUNK),
      dirty: true,
      meshDirty: true,
      modified: false,
      generated: false,
      lightReady: false,
      populated: false,
      lastTick: 0
    };
  }
  V.emptyChunk = emptyChunk;

  function normalizeChunk(chunk, cx, cz) {
    if (!chunk || typeof chunk !== 'object') return null;
    if (!(chunk.blocks instanceof Uint8Array)) {
      if (Array.isArray(chunk.blocks) || ArrayBuffer.isView(chunk.blocks)) {
        chunk.blocks = Uint8Array.from(chunk.blocks);
      } else {
        return null;
      }
    }
    if (chunk.blocks.length !== CHUNK_VOL) {
      var fixed = new Uint8Array(CHUNK_VOL);
      fixed.set(chunk.blocks.subarray(0, Math.min(CHUNK_VOL, chunk.blocks.length)));
      chunk.blocks = fixed;
    }
    if (!(chunk.meta instanceof Uint8Array) || chunk.meta.length !== CHUNK_VOL) {
      var meta = new Uint8Array(CHUNK_VOL);
      if (chunk.meta && chunk.meta.length) {
        meta.set(Uint8Array.from(chunk.meta).subarray(0, CHUNK_VOL));
      }
      chunk.meta = meta;
    }
    if (!(chunk.light instanceof Uint8Array) || chunk.light.length !== CHUNK_VOL) {
      chunk.light = new Uint8Array(CHUNK_VOL);
      chunk.lightReady = false;
    }
    if (!Array.isArray(chunk.biomes) || chunk.biomes.length !== CHUNK * CHUNK) {
      var old = Array.isArray(chunk.biomes) ? chunk.biomes : [];
      chunk.biomes = new Array(CHUNK * CHUNK);
      for (var i = 0; i < CHUNK * CHUNK; i++) {
        chunk.biomes[i] = old[i] || 'plains';
      }
    }
    if (!chunk.heightmap || chunk.heightmap.length !== CHUNK * CHUNK) {
      chunk.heightmap = new Int16Array(CHUNK * CHUNK);
      recomputeHeightmap(chunk);
    }
    chunk.cx = cx;
    chunk.cz = cz;
    if (chunk.dirty === undefined) chunk.dirty = true;
    if (chunk.meshDirty === undefined) chunk.meshDirty = true;
    if (chunk.modified === undefined) chunk.modified = false;
    chunk.generated = true;
    return chunk;
  }
  V.normalizeChunk = normalizeChunk;

  function recomputeHeightmap(chunk) {
    for (var lz = 0; lz < CHUNK; lz++) {
      for (var lx = 0; lx < CHUNK; lx++) {
        var top = 0;
        for (var y = WORLD_H - 1; y >= 0; y--) {
          var id = chunk.blocks[idx(lx, y, lz)];
          if (id && V.isOpaqueId(id)) { top = y; break; }
        }
        chunk.heightmap[lz * CHUNK + lx] = top;
      }
    }
    return chunk.heightmap;
  }
  V.recomputeHeightmap = recomputeHeightmap;

  function updateHeightmapColumn(chunk, lx, lz) {
    var top = 0;
    for (var y = WORLD_H - 1; y >= 0; y--) {
      var id = chunk.blocks[idx(lx, y, lz)];
      if (id && V.isOpaqueId(id)) { top = y; break; }
    }
    chunk.heightmap[lz * CHUNK + lx] = top;
    return top;
  }

  /* 平坦退路地形:草原 + 少量樹木/礦石,保證單獨測試也有完整世界 */
  function generateFlatChunk(world, cx, cz) {
    var chunk = emptyChunk(cx, cz);
    var seed = world ? world.seedHash : 1;
    var surface = SEA + 4;
    for (var lz = 0; lz < CHUNK; lz++) {
      for (var lx = 0; lx < CHUNK; lx++) {
        var wx = cx * CHUNK + lx;
        var wz = cz * CHUNK + lz;
        chunk.biomes[lz * CHUNK + lx] = 'plains';
        for (var y = 0; y <= surface; y++) {
          var id;
          if (y === 0) id = ID.bedrock;
          else if (y === surface) id = ID.grass;
          else if (y >= surface - 3) id = ID.dirt;
          else id = ID.stone;
          /* 礦石散佈(確定性雜湊) */
          if (id === ID.stone) {
            var hh = (seed ^ Math.imul(wx, 374761393) ^
              Math.imul(y, 668265263) ^ Math.imul(wz, 1274126177)) >>> 0;
            hh = Math.imul(hh ^ (hh >>> 13), 1103515245) >>> 0;
            var r = ((hh ^ (hh >>> 16)) >>> 0) / 4294967296;
            if (y < 14 && r < 0.002) id = ID.diamond_ore;
            else if (y < 20 && r < 0.004) id = ID.gold_ore;
            else if (y < 30 && r < 0.008) id = ID.iron_ore;
            else if (r < 0.014) id = ID.coal_ore;
            else if (r > 0.996) id = ID.gravel;
          }
          chunk.blocks[idx(lx, y, lz)] = id;
        }
        chunk.heightmap[lz * CHUNK + lx] = surface;
      }
    }
    /* 每區塊至多一棵樹,位置由種子決定且避開邊界 */
    var tr = V.hash2(seed ^ 0x7ee5, cx, cz);
    if (tr < 0.75) {
      var tx = 3 + Math.floor(V.hash2(seed ^ 0x11, cx, cz) * 10);
      var tz = 3 + Math.floor(V.hash2(seed ^ 0x22, cx, cz) * 10);
      stampTree(chunk, tx, surface + 1, tz, ID.log, ID.leaves);
    }
    /* 花草點綴 */
    for (var i = 0; i < 10; i++) {
      var px = Math.floor(V.hash3(seed, cx, i, cz) * CHUNK);
      var pz = Math.floor(V.hash3(seed, cz, i + 50, cx) * CHUNK);
      if (chunk.blocks[idx(px, surface + 1, pz)] === ID.air) {
        var kind = V.hash3(seed, px + cx * 16, i, pz + cz * 16);
        chunk.blocks[idx(px, surface + 1, pz)] =
          kind < 0.7 ? ID.tall_grass : (kind < 0.85 ? ID.flower_red : ID.flower_yellow);
      }
    }
    chunk.generated = true;
    chunk.populated = true;
    return chunk;
  }
  V.generateFlatChunk = generateFlatChunk;

  /* 在區塊陣列上直接蓋一棵樹(生成期用,不走 setBlock) */
  function stampTree(chunk, lx, baseY, lz, logId, leavesId) {
    var trunkH = 4 + Math.floor(V.hash2(lx * 31 + baseY, lx, lz) * 2);
    var y, dx, dz;
    for (y = baseY + trunkH - 2; y <= baseY + trunkH + 1; y++) {
      var rad = (y >= baseY + trunkH) ? 1 : 2;
      for (dx = -rad; dx <= rad; dx++) {
        for (dz = -rad; dz <= rad; dz++) {
          if (dx === 0 && dz === 0 && y <= baseY + trunkH) continue;
          if (Math.abs(dx) === rad && Math.abs(dz) === rad &&
              (y === baseY + trunkH + 1 || V.hash3(lx, dx, y, dz) < 0.5)) continue;
          var x = lx + dx;
          var z = lz + dz;
          if (x < 0 || x >= CHUNK || z < 0 || z >= CHUNK || y >= WORLD_H) continue;
          if (chunk.blocks[idx(x, y, z)] === ID.air) {
            chunk.blocks[idx(x, y, z)] = leavesId;
          }
        }
      }
    }
    for (y = baseY; y < baseY + trunkH; y++) {
      if (y < WORLD_H) chunk.blocks[idx(lx, y, lz)] = logId;
    }
    if (baseY + trunkH < WORLD_H) {
      chunk.blocks[idx(lx, baseY + trunkH, lz)] = leavesId;
    }
  }
  V.stampTree = stampTree;

  /* 呼叫 voxel-gen 的 generateChunk,容忍多種簽名 */
  function tryExternalGenerate(world, cx, cz) {
    if (typeof V.generateChunk !== 'function') return null;
    var attempts = [
      function () { return V.generateChunk(world, cx, cz); },
      function () { return V.generateChunk(cx, cz, world.seedHash, world); },
      function () { return V.generateChunk(cx, cz, world.seed); },
      function () {
        var c = emptyChunk(cx, cz);
        var r = V.generateChunk(c, world.seedHash, world);
        return (r && r.blocks) ? r : c;
      }
    ];
    for (var i = 0; i < attempts.length; i++) {
      try {
        var result = attempts[i]();
        if (result && (result.blocks || ArrayBuffer.isView(result))) {
          var chunk = ArrayBuffer.isView(result)
            ? { blocks: Uint8Array.from(result) } : result;
          chunk = normalizeChunk(chunk, cx, cz);
          if (chunk && chunkHasContent(chunk)) return chunk;
          if (chunk && i === attempts.length - 1) return chunk;
        }
      } catch (e) { /* 換下一種簽名 */ }
    }
    return null;
  }
  function chunkHasContent(chunk) {
    for (var i = 0; i < chunk.blocks.length; i += 97) {
      if (chunk.blocks[i]) return true;
    }
    return false;
  }

  /* ================= 世界建立 ================= */
  V.createWorld = function (opts) {
    opts = opts || {};
    var seed = (opts.seed === undefined || opts.seed === null)
      ? Math.floor(Math.random() * 0xffffffff) : opts.seed;
    var world = {
      seed: seed,
      seedHash: V.hashSeed(seed),
      name: opts.name || '未命名世界',
      mode: opts.mode === 'creative' ? 'creative' : 'survival',
      difficulty: opts.difficulty || 'normal',
      chunks: new Map(),
      time: (typeof opts.time === 'number') ? ((opts.time % 24000) + 24000) % 24000 : 1000,
      day: (typeof opts.day === 'number') ? opts.day : 1,
      weather: opts.weather || 'clear',
      weatherTimer: 0,
      entities: [],
      blockEntities: new Map(),
      scheduledTicks: [],
      events: [],
      burning: new Map(),
      stats: {
        blocksPlaced: 0, blocksBroken: 0, explosions: 0, chunksGenerated: 0,
        ticks: 0, randomTicks: 0, fluidUpdates: 0, entitiesSpawned: 0,
        itemsDropped: 0, treesGrown: 0, cropsHarvested: 0, lightningStrikes: 0
      },
      player: opts.player || null,
      spawn: opts.spawn || null,
      createdAt: Date.now(),
      playTicks: 0,
      _tickAccum: 0,
      _updateQueue: [],
      _updateSet: new Set(),
      _scheduledSet: new Set(),
      _nextEntityId: 1,
      _lightQueue: [],
      onEntityDamage: opts.onEntityDamage || null,
      onBlockChange: opts.onBlockChange || null,
      gameRules: {
        doDaylightCycle: true,
        doWeatherCycle: true,
        doFireTick: true,
        randomTickSpeed: 3,
        mobGriefing: true,
        keepInventory: false,
        naturalRegeneration: true
      }
    };
    if (opts.gameRules) {
      Object.keys(opts.gameRules).forEach(function (k) {
        world.gameRules[k] = opts.gameRules[k];
      });
    }
    world.rng = makeRng(world.seedHash ^ 0x5eed);
    world.weatherTimer = 6000 + world.rng.int(12000);
    /* 方法綁定(同時保留 V.* 函式式 API) */
    world.key = chunkKey;
    world.getChunk = function (cx, cz, create) {
      return V.getChunk(world, cx, cz, create);
    };
    world.ensureChunk = function (cx, cz) { return V.ensureChunk(world, cx, cz); };
    world.getBlock = function (x, y, z) { return V.getBlock(world, x, y, z); };
    world.setBlock = function (x, y, z, id, meta, o) {
      return V.setBlock(world, x, y, z, id, meta, o);
    };
    world.getMeta = function (x, y, z) { return V.getMeta(world, x, y, z); };
    world.setMeta = function (x, y, z, meta, o) {
      return V.setMeta(world, x, y, z, meta, o);
    };
    world.getLight = function (x, y, z) { return V.getLight(world, x, y, z); };
    world.biomeAt = function (x, z) { return V.biomeAt(world, x, z); };
    world.heightAt = function (x, z) { return V.heightAt(world, x, z); };
    world.isSolidAt = function (x, y, z) { return V.isSolidAt(world, x, y, z); };
    world.isLoaded = function (x, z) { return V.isLoaded(world, x, z); };
    world.tick = function (dt) { return V.tickWorld(world, dt); };
    return world;
  };

  V.getChunk = function (world, cx, cz, create) {
    var key = chunkKey(cx, cz);
    var chunk = world.chunks.get(key);
    if (chunk) return chunk;
    if (!create) return null;
    return V.ensureChunk(world, cx, cz);
  };

  V.ensureChunk = function (world, cx, cz) {
    var key = chunkKey(cx, cz);
    var existing = world.chunks.get(key);
    if (existing) return existing;
    var chunk = tryExternalGenerate(world, cx, cz);
    if (!chunk) chunk = generateFlatChunk(world, cx, cz);
    chunk = normalizeChunk(chunk, cx, cz);
    world.chunks.set(key, chunk);
    world.stats.chunksGenerated++;
    /* 先放入 map 再算光,讓跨區塊 BFS 能看到自己與鄰居 */
    V.computeChunkLight(world, chunk);
    chunk.meshDirty = true;
    chunk.dirty = true;
    /* 鄰居邊界光照可能因新區塊改變,標記重建網格 */
    for (var i = 0; i < DIRS4.length; i++) {
      var n = world.chunks.get(chunkKey(cx + DIRS4[i][0], cz + DIRS4[i][2]));
      if (n) n.meshDirty = true;
    }
    emitEvent(world, { type: 'chunkLoaded', cx: cx, cz: cz });
    return chunk;
  };

  V.unloadChunk = function (world, cx, cz) {
    var key = chunkKey(cx, cz);
    var chunk = world.chunks.get(key);
    if (!chunk) return false;
    world.chunks.delete(key);
    emitEvent(world, { type: 'chunkUnloaded', cx: cx, cz: cz, modified: chunk.modified });
    return true;
  };

  V.isLoaded = function (world, x, z) {
    return world.chunks.has(chunkKey(V.chunkCoord(x), V.chunkCoord(z)));
  };
  V.isChunkLoaded = function (world, cx, cz) {
    return world.chunks.has(chunkKey(cx, cz));
  };
  V.loadedChunkCount = function (world) { return world.chunks.size; };

  /* 確保以 (cx,cz) 為中心、半徑 r 區塊都已載入 */
  V.ensureArea = function (world, cx, cz, r) {
    var loaded = [];
    for (var dx = -r; dx <= r; dx++) {
      for (var dz = -r; dz <= r; dz++) {
        loaded.push(V.ensureChunk(world, cx + dx, cz + dz));
      }
    }
    return loaded;
  };
  V.ensureAround = function (world, x, z, radiusBlocks) {
    var r = Math.ceil((radiusBlocks || 32) / CHUNK);
    return V.ensureArea(world, V.chunkCoord(x), V.chunkCoord(z), r);
  };
  /* 卸載距離中心太遠的區塊(保留 modified 供存檔時由呼叫端處理) */
  V.pruneChunks = function (world, cx, cz, keepRadius) {
    var removed = [];
    world.chunks.forEach(function (chunk, key) {
      if (Math.max(Math.abs(chunk.cx - cx), Math.abs(chunk.cz - cz)) > keepRadius) {
        removed.push(chunk);
        world.chunks.delete(key);
      }
    });
    return removed;
  };

  /* ================= 方塊存取 ================= */
  function chunkAtBlock(world, x, z) {
    return world.chunks.get(
      Math.floor(x / CHUNK) + ',' + Math.floor(z / CHUNK)) || null;
  }

  V.getBlock = function (world, x, y, z) {
    y = Math.floor(y);
    if (y < 0 || y >= WORLD_H) return ID.air;
    x = Math.floor(x);
    z = Math.floor(z);
    var cx = Math.floor(x / CHUNK);
    var cz = Math.floor(z / CHUNK);
    var chunk = world.chunks.get(cx + ',' + cz);
    if (!chunk) return ID.air;
    return chunk.blocks[(y * CHUNK + (z - cz * CHUNK)) * CHUNK + (x - cx * CHUNK)];
  };
  V.getMeta = function (world, x, y, z) {
    y = Math.floor(y);
    if (y < 0 || y >= WORLD_H) return 0;
    x = Math.floor(x);
    z = Math.floor(z);
    var cx = Math.floor(x / CHUNK);
    var cz = Math.floor(z / CHUNK);
    var chunk = world.chunks.get(cx + ',' + cz);
    if (!chunk) return 0;
    return chunk.meta[(y * CHUNK + (z - cz * CHUNK)) * CHUNK + (x - cx * CHUNK)];
  };
  V.getBlockState = function (world, x, y, z) {
    return { id: V.getBlock(world, x, y, z), meta: V.getMeta(world, x, y, z) };
  };
  V.isSolidAt = function (world, x, y, z) {
    if (Math.floor(y) < 0) return true; /* 世界底部視為實心,防止掉出 */
    return V.isSolidId(V.getBlock(world, x, y, z));
  };
  V.isOpaqueAt = function (world, x, y, z) {
    return V.isOpaqueId(V.getBlock(world, x, y, z));
  };
  V.isFluidAt = function (world, x, y, z) {
    return V.isFluidId(V.getBlock(world, x, y, z));
  };
  V.isWaterAt = function (world, x, y, z) {
    return V.getBlock(world, x, y, z) === ID.water;
  };
  V.isLavaAt = function (world, x, y, z) {
    return V.getBlock(world, x, y, z) === ID.lava;
  };

  V.biomeAt = function (world, x, z) {
    // Dispatch: gen signature biomeAt(seed, x, z) vs world biomeAt(world, x, z).
    // voxel-gen calls V.biomeAt internally, so the seed form must keep working.
    if (!world || typeof world !== 'object' || !world.chunks) {
      if (genBiomeAt) return genBiomeAt(world, x, z);
      return fallbackBiomeAt(world, Math.floor(x), Math.floor(z));
    }
    var chunk = chunkAtBlock(world, x, z);
    if (chunk) {
      var b = chunk.biomes[V.localCoord(z) * CHUNK + V.localCoord(x)];
      if (b) return b;
    }
    if (genBiomeAt) {
      var gx = Math.floor(x), gz = Math.floor(z);
      var tries = [
        function () { return genBiomeAt(world.seedHash, gx, gz); },
        function () { return genBiomeAt(gx, gz, world.seedHash); },
        function () { return genBiomeAt(world, gx, gz); },
        function () { return genBiomeAt(gx, gz); }
      ];
      for (var i = 0; i < tries.length; i++) {
        try {
          var b2 = tries[i]();
          if (typeof b2 === 'string' && b2) return b2;
          if (b2 && typeof b2 === 'object' && (b2.id || b2.name)) return b2.id || b2.name;
        } catch (e) { /* 換下一種簽名 */ }
      }
    }
    return fallbackBiomeAt(world.seedHash, Math.floor(x), Math.floor(z));
  };

  V.heightAt = function (world, x, z) {
    // Dispatch: gen signature heightAt(seed, x, z) vs world heightAt(world, x, z).
    if (!world || typeof world !== 'object' || !world.chunks) {
      if (genHeightAt) return genHeightAt(world, x, z);
      return fallbackHeightAt(world, Math.floor(x), Math.floor(z));
    }
    var chunk = chunkAtBlock(world, x, z);
    if (chunk) {
      /* 直接掃描,保證與目前方塊一致(heightmap 可能因透明方塊而不同) */
      var lx = V.localCoord(x);
      var lz = V.localCoord(z);
      for (var y = WORLD_H - 1; y >= 0; y--) {
        var id = chunk.blocks[idx(lx, y, lz)];
        if (id && id !== ID.water && id !== ID.lava) return y;
      }
      return 0;
    }
    if (genHeightAt) {
      var hx = Math.floor(x), hz = Math.floor(z);
      var htries = [
        function () { return genHeightAt(world.seedHash, hx, hz); },
        function () { return genHeightAt(hx, hz, world.seedHash); },
        function () { return genHeightAt(world, hx, hz); },
        function () { return genHeightAt(hx, hz); }
      ];
      for (var hi = 0; hi < htries.length; hi++) {
        try {
          var hv = htries[hi]();
          if (typeof hv === 'number' && isFinite(hv)) return Math.round(hv);
        } catch (e) { /* 換下一種簽名 */ }
      }
    }
    return fallbackHeightAt(world.seedHash, Math.floor(x), Math.floor(z));
  };
  V.surfaceY = function (world, x, z) {
    V.ensureChunk(world, V.chunkCoord(x), V.chunkCoord(z));
    return V.heightAt(world, x, z);
  };
  V.canSeeSky = function (world, x, y, z) {
    var chunk = chunkAtBlock(world, x, z);
    if (!chunk) return true;
    var lx = V.localCoord(x);
    var lz = V.localCoord(z);
    for (var yy = Math.floor(y) + 1; yy < WORLD_H; yy++) {
      if (V.isOpaqueId(chunk.blocks[idx(lx, yy, lz)])) return false;
    }
    return true;
  };

  /* 事件佇列:UI/音效/粒子模組每幀取走 */
  function emitEvent(world, ev) {
    if (!world.events) world.events = [];
    world.events.push(ev);
    if (world.events.length > 4096) world.events.splice(0, world.events.length - 4096);
    return ev;
  }
  V.emitEvent = emitEvent;
  V.drainEvents = function (world) {
    var out = world.events || [];
    world.events = [];
    return out;
  };

  /* ================= 光照 =================
   * light 陣列打包:高 4 位元天空光,低 4 位元方塊光。
   * 全量計算:天空光逐柱向下 + BFS 擴散;方塊光由發光體 BFS。
   * 增量更新:setBlock 時用移除/加入雙佇列,只處理受影響範圍。
   */
  function getLightRaw(world, x, y, z) {
    if (y < 0 || y >= WORLD_H) return 0;
    var chunk = chunkAtBlock(world, x, z);
    if (!chunk) return 0xf0; /* 未載入視為天空光滿,避免邊界全黑 */
    return chunk.light[idx(V.localCoord(x), y, V.localCoord(z))];
  }
  function setLightRaw(world, x, y, z, packed) {
    if (y < 0 || y >= WORLD_H) return false;
    var chunk = chunkAtBlock(world, x, z);
    if (!chunk) return false;
    chunk.light[idx(V.localCoord(x), y, V.localCoord(z))] = packed & 0xff;
    chunk.meshDirty = true;
    return true;
  }
  function getSky(world, x, y, z) {
    if (y >= WORLD_H) return 15;
    if (y < 0) return 0;
    return (getLightRaw(world, x, y, z) >> 4) & 0xf;
  }
  function getBlockLight(world, x, y, z) {
    if (y < 0 || y >= WORLD_H) return 0;
    return getLightRaw(world, x, y, z) & 0xf;
  }
  function setSky(world, x, y, z, v) {
    var raw = getLightRaw(world, x, y, z);
    setLightRaw(world, x, y, z, ((v & 0xf) << 4) | (raw & 0x0f));
  }
  function setBlockLight(world, x, y, z, v) {
    var raw = getLightRaw(world, x, y, z);
    setLightRaw(world, x, y, z, (raw & 0xf0) | (v & 0xf));
  }
  V.getLight = function (world, x, y, z) {
    return {
      sky: getSky(world, Math.floor(x), Math.floor(y), Math.floor(z)),
      block: getBlockLight(world, Math.floor(x), Math.floor(y), Math.floor(z))
    };
  };
  V.getSkyLight = function (world, x, y, z) {
    return getSky(world, Math.floor(x), Math.floor(y), Math.floor(z));
  };
  V.getBlockLight = function (world, x, y, z) {
    return getBlockLight(world, Math.floor(x), Math.floor(y), Math.floor(z));
  };
  /* 依時間折算後的實際亮度(0..15) */
  V.effectiveLight = function (world, x, y, z) {
    var l = V.getLight(world, x, y, z);
    var sky = Math.round(l.sky * V.skyBrightness(world));
    return Math.max(sky, l.block);
  };

  /* 光從 from 傳到 to 時的衰減後等級;dy=-1 且天空光 15 直下不衰減。
     衰減 = max(1, att):樹葉/水 att=2 每格扣 2。 */
  function propagatedLevel(world, level, tx, ty, tz, isSky, dy) {
    var att = ensurePropTables().attenuation[V.getBlock(world, tx, ty, tz)];
    if (att >= 15) return 0;
    if (isSky && dy === -1 && level === 15 && att === 0) return 15;
    return level - (att > 1 ? att : 1);
  }

  /* BFS 佇列為扁平陣列 [x,y,z,x,y,z...],同區塊鄰居直接索引 */
  function bfsAddLight(world, queue, isSky) {
    var attTable = ensurePropTables().attenuation;
    var shift = isSky ? 4 : 0;
    var mask = isSky ? 0x0f : 0xf0;
    var head = 0;
    while (head < queue.length) {
      var x = queue[head], y = queue[head + 1], z = queue[head + 2];
      head += 3;
      var cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
      var chunk = world.chunks.get(cx + ',' + cz);
      if (!chunk) continue;
      var lx = x - cx * CHUNK, lz = z - cz * CHUNK;
      var level = (chunk.light[(y * CHUNK + lz) * CHUNK + lx] >> shift) & 0xf;
      if (level <= 0) continue;
      for (var i = 0; i < 6; i++) {
        var d = DIRS6[i];
        var nx = x + d[0], ny = y + d[1], nz = z + d[2];
        if (ny < 0 || ny >= WORLD_H) continue;
        var nlx = lx + d[0], nlz = lz + d[2];
        var nChunk = chunk;
        if (nlx < 0 || nlx >= CHUNK || nlz < 0 || nlz >= CHUNK) {
          var ncx = Math.floor(nx / CHUNK), ncz = Math.floor(nz / CHUNK);
          nChunk = world.chunks.get(ncx + ',' + ncz);
          if (!nChunk) continue;
          nlx = nx - ncx * CHUNK;
          nlz = nz - ncz * CHUNK;
        }
        var nIdx = (ny * CHUNK + nlz) * CHUNK + nlx;
        var att = attTable[nChunk.blocks[nIdx]];
        if (att >= 15) continue;
        var want = (isSky && d[1] === -1 && level === 15 && att === 0)
          ? 15 : level - (att > 1 ? att : 1);
        if (want <= 0) continue;
        var raw = nChunk.light[nIdx];
        if (((raw >> shift) & 0xf) < want) {
          nChunk.light[nIdx] = (raw & mask) | (want << shift);
          nChunk.meshDirty = true;
          queue.push(nx, ny, nz);
        }
      }
    }
    return queue.length / 3;
  }

  /* 移除光:把曾由 oldLevel 照亮的格子清掉,邊界殘光重新加入佇列 */
  function bfsRemoveLight(world, x, y, z, oldLevel, isSky) {
    var attTable = ensurePropTables().attenuation;
    var shift = isSky ? 4 : 0;
    var mask = isSky ? 0x0f : 0xf0;
    var removeQueue = [x, y, z, oldLevel];
    var addQueue = [];
    var head = 0;
    while (head < removeQueue.length) {
      var cx0 = removeQueue[head], cy = removeQueue[head + 1];
      var cz0 = removeQueue[head + 2], lvl = removeQueue[head + 3];
      head += 4;
      var ccx = Math.floor(cx0 / CHUNK), ccz = Math.floor(cz0 / CHUNK);
      var chunk = world.chunks.get(ccx + ',' + ccz);
      if (!chunk) continue;
      var lx = cx0 - ccx * CHUNK, lz = cz0 - ccz * CHUNK;
      for (var i = 0; i < 6; i++) {
        var d = DIRS6[i];
        var nx = cx0 + d[0], ny = cy + d[1], nz = cz0 + d[2];
        if (ny < 0 || ny >= WORLD_H) continue;
        var nlx = lx + d[0], nlz = lz + d[2];
        var nChunk = chunk;
        if (nlx < 0 || nlx >= CHUNK || nlz < 0 || nlz >= CHUNK) {
          var ncx = Math.floor(nx / CHUNK), ncz = Math.floor(nz / CHUNK);
          nChunk = world.chunks.get(ncx + ',' + ncz);
          if (!nChunk) continue;
          nlx = nx - ncx * CHUNK;
          nlz = nz - ncz * CHUNK;
        }
        var nIdx = (ny * CHUNK + nlz) * CHUNK + nlx;
        var raw = nChunk.light[nIdx];
        var cur = (raw >> shift) & 0xf;
        if (cur === 0) continue;
        var att = attTable[nChunk.blocks[nIdx]];
        var expected = att >= 15 ? 0
          : (isSky && d[1] === -1 && lvl === 15 && att === 0)
            ? 15 : lvl - (att > 1 ? att : 1);
        if (cur <= expected) {
          nChunk.light[nIdx] = raw & mask;
          nChunk.meshDirty = true;
          removeQueue.push(nx, ny, nz, cur);
        } else if (cur >= lvl) {
          addQueue.push(nx, ny, nz);
        }
      }
    }
    return addQueue;
  }

  V.computeChunkLight = function (world, chunk) {
    if (!chunk) return null;
    chunk.light.fill(0);
    var baseX = chunk.cx * CHUNK;
    var baseZ = chunk.cz * CHUNK;
    var skyQueue = [];
    var blockQueue = [];
    var lx, lz, y;
    var attTable = ensurePropTables().attenuation;
    var emitTable = ensurePropTables().emission;
    /* 1) 天空光逐柱向下 */
    for (lz = 0; lz < CHUNK; lz++) {
      for (lx = 0; lx < CHUNK; lx++) {
        var level = 15;
        var border = lx === 0 || lx === CHUNK - 1 || lz === 0 || lz === CHUNK - 1;
        for (y = WORLD_H - 1; y >= 0; y--) {
          var i = (y * CHUNK + lz) * CHUNK + lx;
          var att = attTable[chunk.blocks[i]];
          if (att >= 15) {
            level = 0;
          } else if (att > 0) {
            level = Math.max(0, level - att);
          }
          /* 空氣/玻璃 att=0:天空光直下不衰減 */
          if (level > 0) {
            chunk.light[i] |= (level << 4);
            /* 只有需要側向擴散的格子入列:非滿光或區塊邊界 */
            if (level < 15 || border) {
              skyQueue.push(baseX + lx, y, baseZ + lz);
            }
          }
        }
      }
    }
    /* 2) 方塊光種子 */
    for (y = 0; y < WORLD_H; y++) {
      for (lz = 0; lz < CHUNK; lz++) {
        for (lx = 0; lx < CHUNK; lx++) {
          var bi = (y * CHUNK + lz) * CHUNK + lx;
          var bid = chunk.blocks[bi];
          if (!bid) continue;
          var emit = (bid === ID.furnace || bid === ID.redstone_lamp ||
              bid === ID.redstone_ore)
            ? V.emissionOf(bid, chunk.meta[bi]) : emitTable[bid];
          if (emit > 0) {
            if (emit > (chunk.light[bi] & 0x0f)) {
              chunk.light[bi] = (chunk.light[bi] & 0xf0) | emit;
            }
            blockQueue.push(baseX + lx, y, baseZ + lz);
          }
        }
      }
    }
    /* 2.5) 滿天空光但鄰格較暗者(洞口/懸崖邊)也需側向擴散 */
    for (y = 0; y < WORLD_H; y++) {
      for (lz = 0; lz < CHUNK; lz++) {
        for (lx = 0; lx < CHUNK; lx++) {
          var ci = (y * CHUNK + lz) * CHUNK + lx;
          var sky = chunk.light[ci] >> 4;
          if (sky < 15) continue;
          var need = false;
          if (lx > 0 && (chunk.light[ci - 1] >> 4) < 14 &&
              attTable[chunk.blocks[ci - 1]] < 15) need = true;
          else if (lx < CHUNK - 1 && (chunk.light[ci + 1] >> 4) < 14 &&
              attTable[chunk.blocks[ci + 1]] < 15) need = true;
          else if (lz > 0 && (chunk.light[ci - CHUNK] >> 4) < 14 &&
              attTable[chunk.blocks[ci - CHUNK]] < 15) need = true;
          else if (lz < CHUNK - 1 && (chunk.light[ci + CHUNK] >> 4) < 14 &&
              attTable[chunk.blocks[ci + CHUNK]] < 15) need = true;
          if (need) skyQueue.push(baseX + lx, y, baseZ + lz);
        }
      }
    }
    /* 2.6) 鄰居區塊邊界光源入列,避免重算後跨界光消失 */
    var neighborBorders = [
      { cx: chunk.cx - 1, cz: chunk.cz, fixed: 'x', at: baseX - 1 },
      { cx: chunk.cx + 1, cz: chunk.cz, fixed: 'x', at: baseX + CHUNK },
      { cx: chunk.cx, cz: chunk.cz - 1, fixed: 'z', at: baseZ - 1 },
      { cx: chunk.cx, cz: chunk.cz + 1, fixed: 'z', at: baseZ + CHUNK }
    ];
    neighborBorders.forEach(function (nb) {
      var nChunk = world.chunks.get(chunkKey(nb.cx, nb.cz));
      if (!nChunk) return;
      for (var t = 0; t < CHUNK; t++) {
        for (var yy = 0; yy < WORLD_H; yy++) {
          var wx = nb.fixed === 'x' ? nb.at : baseX + t;
          var wz = nb.fixed === 'z' ? nb.at : baseZ + t;
          var nlx = wx - nb.cx * CHUNK;
          var nlz = wz - nb.cz * CHUNK;
          var raw = nChunk.light[(yy * CHUNK + nlz) * CHUNK + nlx];
          if (raw >> 4) skyQueue.push(wx, yy, wz);
          if (raw & 0x0f) blockQueue.push(wx, yy, wz);
        }
      }
    });
    /* 3) BFS 擴散(可跨入已載入鄰居) */
    bfsAddLight(world, skyQueue, true);
    bfsAddLight(world, blockQueue, false);
    chunk.lightReady = true;
    chunk.meshDirty = true;
    return chunk;
  };

  /* 重算某點周圍區塊的光照(粗粒度但正確) */
  V.relightArea = function (world, x, y, z, radius) {
    var r = (radius === undefined) ? CHUNK : radius;
    var cx0 = V.chunkCoord(x - r);
    var cx1 = V.chunkCoord(x + r);
    var cz0 = V.chunkCoord(z - r);
    var cz1 = V.chunkCoord(z + r);
    var done = 0;
    for (var cx = cx0; cx <= cx1; cx++) {
      for (var cz = cz0; cz <= cz1; cz++) {
        var chunk = world.chunks.get(chunkKey(cx, cz));
        if (chunk) {
          V.computeChunkLight(world, chunk);
          done++;
        }
      }
    }
    return done;
  };
  V.relightAll = function (world) {
    var n = 0;
    world.chunks.forEach(function (chunk) {
      V.computeChunkLight(world, chunk);
      n++;
    });
    return n;
  };

  /* setBlock 後的增量光照更新 */
  function incrementalRelight(world, x, y, z, oldId, oldMeta, newId, newMeta) {
    var oldEmit = V.emissionOf(oldId, oldMeta);
    var newEmit = V.emissionOf(newId, newMeta);
    var oldAtt = V.attenuationOf(oldId);
    var newAtt = V.attenuationOf(newId);
    var i, d, nx, ny, nz;
    /* --- 方塊光 --- */
    if (oldEmit > 0 || newAtt > oldAtt) {
      var oldBlock = getBlockLight(world, x, y, z);
      if (oldBlock > 0) {
        setBlockLight(world, x, y, z, 0);
        var reAdd = bfsRemoveLight(world, x, y, z, oldBlock, false);
        /* 鄰居殘光也重新擴散 */
        for (i = 0; i < DIRS6.length; i++) {
          d = DIRS6[i];
          nx = x + d[0]; ny = y + d[1]; nz = z + d[2];
          if (getBlockLight(world, nx, ny, nz) > 0) reAdd.push(nx, ny, nz);
        }
        bfsAddLight(world, reAdd, false);
      }
    }
    if (newEmit > 0) {
      if (getBlockLight(world, x, y, z) < newEmit) {
        setBlockLight(world, x, y, z, newEmit);
      }
      bfsAddLight(world, [x, y, z], false);
    } else if (newAtt < oldAtt) {
      /* 變透明:鄰居的光可以穿進來 */
      var q = [];
      for (i = 0; i < DIRS6.length; i++) {
        d = DIRS6[i];
        nx = x + d[0]; ny = y + d[1]; nz = z + d[2];
        if (getBlockLight(world, nx, ny, nz) > 1) q.push(nx, ny, nz);
      }
      bfsAddLight(world, q, false);
    }
    /* --- 天空光 --- */
    if (newAtt > oldAtt) {
      var oldSky = getSky(world, x, y, z);
      if (oldSky > 0) {
        /* 新方塊本身依衰減保留部分天空光(樹葉/水) */
        var keep = newAtt >= 15 ? 0 : Math.max(0, oldSky - newAtt);
        setSky(world, x, y, z, keep);
        var reAddSky = bfsRemoveLight(world, x, y, z, oldSky, true);
        for (i = 0; i < DIRS6.length; i++) {
          d = DIRS6[i];
          nx = x + d[0]; ny = y + d[1]; nz = z + d[2];
          if (getSky(world, nx, ny, nz) > 0) reAddSky.push(nx, ny, nz);
        }
        if (keep > 0) reAddSky.push(x, y, z);
        bfsAddLight(world, reAddSky, true);
      }
    } else if (newAtt < oldAtt) {
      /* 變透明:上方天空光直下,側面光也補入 */
      var above = getSky(world, x, y + 1, z);
      var want = 0;
      if (y === WORLD_H - 1) want = 15;
      else if (above === 15 && newAtt === 0) want = 15;
      else want = Math.max(0, above - Math.max(1, newAtt));
      if (want > getSky(world, x, y, z)) setSky(world, x, y, z, want);
      var qs = [x, y, z];
      for (i = 0; i < DIRS6.length; i++) {
        d = DIRS6[i];
        nx = x + d[0]; ny = y + d[1]; nz = z + d[2];
        if (getSky(world, nx, ny, nz) > 0) qs.push(nx, ny, nz);
      }
      bfsAddLight(world, qs, true);
    }
  }
  V.incrementalRelight = incrementalRelight;

  /* 天空亮度係數:正午 1、午夜約 0.2(月光) */
  V.skyBrightness = function (world) {
    var t = world.time / V.TICKS_PER_DAY; /* 0=日出 0.25=正午 0.5=日落 */
    var sun = Math.sin(t * Math.PI * 2);
    /* 日出後快速變亮(1000 tick 即接近全亮),入夜後降至月光 0.2 */
    return clamp(0.2 + 0.8 * clamp((sun + 0.2) / 0.5, 0, 1), 0.2, 1);
  };
  V.sunAngle = function (world) {
    return (world.time / V.TICKS_PER_DAY) * Math.PI * 2;
  };
  V.isNight = function (world) {
    return world.time > 13000 && world.time < 23000;
  };
  V.isDay = function (world) { return !V.isNight(world); };
  V.timeString = function (world) {
    /* 0 tick = 06:00,1000 tick = 1 小時 */
    var hours = (6 + world.time / 1000) % 24;
    var hh = Math.floor(hours);
    var mm = Math.floor((hours - hh) * 60);
    return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
  };
  V.moonPhase = function (world) { return ((world.day % 8) + 8) % 8; };
  V.MOON_PHASE_ZH = ['滿月', '虧凸月', '下弦月', '殘月', '新月', '眉月', '上弦月', '盈凸月'];

  /* ================= 方塊實體(箱子/熔爐/告示牌…) ================= */
  var BLOCK_ENTITY_IDS = idSet([
    ID.chest, ID.furnace, ID.sign, ID.barrel, ID.beehive, ID.campfire,
    ID.bed, ID.composter, ID.lodestone, ID.sculk
  ]);
  V.isBlockEntityId = function (id) { return !!BLOCK_ENTITY_IDS[id]; };
  function defaultBlockEntity(id, x, y, z) {
    var base = { id: id, x: x, y: y, z: z, type: NAME_BY_ID[id] || 'unknown' };
    if (id === ID.chest || id === ID.barrel) {
      base.slots = new Array(27).fill(null);
      base.name = id === ID.chest ? '箱子' : '木桶';
    } else if (id === ID.furnace) {
      base.input = null;
      base.fuel = null;
      base.output = null;
      base.burnTime = 0;
      base.burnTotal = 0;
      base.cookTime = 0;
      base.cookTotal = 200;
      base.name = '熔爐';
    } else if (id === ID.sign) {
      base.lines = ['', '', '', ''];
      base.name = '告示牌';
    } else if (id === ID.beehive) {
      base.bees = 0;
      base.honey = 0;
      base.name = '蜂巢';
    } else if (id === ID.campfire) {
      base.cooking = [null, null, null, null];
      base.cookTimes = [0, 0, 0, 0];
      base.name = '營火';
    } else if (id === ID.composter) {
      base.level = 0;
      base.name = '堆肥桶';
    } else if (id === ID.bed) {
      base.name = '床';
      base.occupied = false;
    }
    return base;
  }
  V.defaultBlockEntity = defaultBlockEntity;
  V.getBlockEntity = function (world, x, y, z) {
    return world.blockEntities.get(blockKey(Math.floor(x), Math.floor(y), Math.floor(z))) || null;
  };
  V.ensureBlockEntity = function (world, x, y, z) {
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    var key = blockKey(x, y, z);
    var be = world.blockEntities.get(key);
    if (be) return be;
    var id = V.getBlock(world, x, y, z);
    if (!BLOCK_ENTITY_IDS[id]) return null;
    be = defaultBlockEntity(id, x, y, z);
    world.blockEntities.set(key, be);
    return be;
  };
  V.removeBlockEntity = function (world, x, y, z, dropContents) {
    var key = blockKey(Math.floor(x), Math.floor(y), Math.floor(z));
    var be = world.blockEntities.get(key);
    if (!be) return null;
    world.blockEntities.delete(key);
    if (dropContents && be.slots) {
      be.slots.forEach(function (slot) {
        if (slot && slot.id) {
          V.spawnItem(world, x + 0.5, y + 0.5, z + 0.5, slot.id, slot.count || 1, slot.meta || 0);
        }
      });
    }
    if (dropContents && be.type === 'furnace') {
      ['input', 'fuel', 'output'].forEach(function (k) {
        var slot = be[k];
        if (slot && slot.id) {
          V.spawnItem(world, x + 0.5, y + 0.5, z + 0.5, slot.id, slot.count || 1, slot.meta || 0);
        }
      });
    }
    return be;
  };

  /* ================= 排程刻與鄰居更新 ================= */
  V.scheduleBlockTick = function (world, x, y, z, delayTicks, kind) {
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    kind = kind || 'block';
    var key = kind + '@' + blockKey(x, y, z);
    if (world._scheduledSet.has(key)) return false;
    world._scheduledSet.add(key);
    var entry = {
      x: x, y: y, z: z, kind: kind, key: key,
      due: world.playTicks + Math.max(1, Math.round(delayTicks || 1))
    };
    /* 插入排序:佇列通常不大,線性插入足夠 */
    var arr = world.scheduledTicks;
    var i = arr.length;
    while (i > 0 && arr[i - 1].due > entry.due) i--;
    arr.splice(i, 0, entry);
    return true;
  };
  V.cancelScheduled = function (world, x, y, z, kind) {
    var key = (kind || 'block') + '@' + blockKey(Math.floor(x), Math.floor(y), Math.floor(z));
    if (!world._scheduledSet.has(key)) return false;
    world._scheduledSet.delete(key);
    world.scheduledTicks = world.scheduledTicks.filter(function (e) { return e.key !== key; });
    return true;
  };

  function queueNeighborUpdate(world, x, y, z) {
    var key = blockKey(x, y, z);
    if (world._updateSet.has(key)) return;
    world._updateSet.add(key);
    world._updateQueue.push([x, y, z]);
  }
  V.queueNeighborUpdate = queueNeighborUpdate;
  function queueNeighbors(world, x, y, z, includeSelf) {
    if (includeSelf) queueNeighborUpdate(world, x, y, z);
    for (var i = 0; i < DIRS6.length; i++) {
      queueNeighborUpdate(world, x + DIRS6[i][0], y + DIRS6[i][1], z + DIRS6[i][2]);
    }
  }
  V.queueNeighbors = queueNeighbors;

  /* ================= 設定方塊 ================= */
  V.setBlock = function (world, x, y, z, id, meta, opts) {
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    if (y < 0 || y >= WORLD_H) return false;
    opts = opts || {};
    var chunk = chunkAtBlock(world, x, z);
    if (!chunk) {
      if (opts.createChunk === false) return false;
      chunk = V.ensureChunk(world, V.chunkCoord(x), V.chunkCoord(z));
    }
    var lx = V.localCoord(x);
    var lz = V.localCoord(z);
    var i = idx(lx, y, lz);
    var oldId = chunk.blocks[i];
    var oldMeta = chunk.meta[i];
    var newMeta = (meta === undefined || meta === null) ? 0 : (meta & 0xff);
    if (oldId === id && oldMeta === newMeta && !opts.force) return false;
    chunk.blocks[i] = id;
    chunk.meta[i] = newMeta;
    chunk.dirty = true;
    chunk.meshDirty = true;
    if (!opts.fromGeneration) chunk.modified = true;
    updateHeightmapColumn(chunk, lx, lz);
    /* 邊界:鄰居區塊網格也要重建 */
    if (lx === 0) markNeighborMesh(world, chunk.cx - 1, chunk.cz);
    if (lx === CHUNK - 1) markNeighborMesh(world, chunk.cx + 1, chunk.cz);
    if (lz === 0) markNeighborMesh(world, chunk.cx, chunk.cz - 1);
    if (lz === CHUNK - 1) markNeighborMesh(world, chunk.cx, chunk.cz + 1);
    if (lx === 0 && lz === 0) markNeighborMesh(world, chunk.cx - 1, chunk.cz - 1);
    if (lx === 0 && lz === CHUNK - 1) markNeighborMesh(world, chunk.cx - 1, chunk.cz + 1);
    if (lx === CHUNK - 1 && lz === 0) markNeighborMesh(world, chunk.cx + 1, chunk.cz - 1);
    if (lx === CHUNK - 1 && lz === CHUNK - 1) {
      markNeighborMesh(world, chunk.cx + 1, chunk.cz + 1);
    }
    /* 方塊實體維護 */
    if (BLOCK_ENTITY_IDS[oldId] && oldId !== id) {
      V.removeBlockEntity(world, x, y, z, !!opts.dropContents);
    }
    if (BLOCK_ENTITY_IDS[id] && !world.blockEntities.has(blockKey(x, y, z))) {
      world.blockEntities.set(blockKey(x, y, z), defaultBlockEntity(id, x, y, z));
    }
    if (oldId && !id) world.stats.blocksBroken++;
    if (id && !oldId) world.stats.blocksPlaced++;
    /* 燃燒中方塊被移除時清除燃燒狀態 */
    if (!id) world.burning.delete(blockKey(x, y, z));
    if (opts.updateLight !== false) {
      incrementalRelight(world, x, y, z, oldId, oldMeta, id, newMeta);
    }
    if (opts.notify !== false) {
      queueNeighbors(world, x, y, z, true);
      if (typeof V.onNeighborUpdate === 'function') {
        try { V.onNeighborUpdate(world, x, y, z, oldId, id); } catch (e) { /* 紅石模組自理 */ }
      }
      if (typeof world.onBlockChange === 'function') {
        try { world.onBlockChange(world, x, y, z, oldId, id); } catch (e) { /* 忽略 */ }
      }
    }
    /* 流體與重力方塊排程 */
    if (id === ID.water) V.scheduleBlockTick(world, x, y, z, 5, 'fluid');
    else if (id === ID.lava) V.scheduleBlockTick(world, x, y, z, 30, 'fluid');
    if (V.isGravityId(id)) V.scheduleBlockTick(world, x, y, z, 2, 'gravity');
    if (id === ID.tnt && opts.primeTnt) V.primeTnt(world, x, y, z, opts.fuse);
    return true;
  };
  function markNeighborMesh(world, cx, cz) {
    var n = world.chunks.get(chunkKey(cx, cz));
    if (n) n.meshDirty = true;
  }
  V.setMeta = function (world, x, y, z, meta, opts) {
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    if (y < 0 || y >= WORLD_H) return false;
    var chunk = chunkAtBlock(world, x, z);
    if (!chunk) return false;
    var i = idx(V.localCoord(x), y, V.localCoord(z));
    var oldMeta = chunk.meta[i];
    var newMeta = meta & 0xff;
    if (oldMeta === newMeta) return false;
    chunk.meta[i] = newMeta;
    chunk.dirty = true;
    chunk.meshDirty = true;
    chunk.modified = true;
    opts = opts || {};
    var id = chunk.blocks[i];
    if (opts.updateLight !== false &&
        V.emissionOf(id, oldMeta) !== V.emissionOf(id, newMeta)) {
      incrementalRelight(world, x, y, z, id, oldMeta, id, newMeta);
    }
    if (opts.notify) queueNeighbors(world, x, y, z, true);
    return true;
  };
  /* 批次設定(結構生成用):最後統一重算光照 */
  V.setBlocks = function (world, list, opts) {
    opts = opts || {};
    var changed = 0;
    var touched = {};
    list.forEach(function (entry) {
      var ok = V.setBlock(world, entry.x, entry.y, entry.z, entry.id,
        entry.meta || 0, { updateLight: false, notify: false, fromGeneration: opts.fromGeneration });
      if (ok) {
        changed++;
        touched[chunkKey(V.chunkCoord(entry.x), V.chunkCoord(entry.z))] = true;
      }
    });
    Object.keys(touched).forEach(function (key) {
      var chunk = world.chunks.get(key);
      if (chunk) V.computeChunkLight(world, chunk);
    });
    if (opts.notify !== false) {
      list.forEach(function (entry) {
        queueNeighbors(world, entry.x, entry.y, entry.z, false);
      });
    }
    return changed;
  };
  V.fillBox = function (world, x0, y0, z0, x1, y1, z1, id, meta) {
    var list = [];
    var xa = Math.min(x0, x1), xb = Math.max(x0, x1);
    var ya = Math.max(0, Math.min(y0, y1)), yb = Math.min(WORLD_H - 1, Math.max(y0, y1));
    var za = Math.min(z0, z1), zb = Math.max(z0, z1);
    for (var x = xa; x <= xb; x++) {
      for (var y = ya; y <= yb; y++) {
        for (var z = za; z <= zb; z++) {
          list.push({ x: x, y: y, z: z, id: id, meta: meta || 0 });
        }
      }
    }
    return V.setBlocks(world, list);
  };

  /* 破壞方塊並掉落(玩家挖掘/爆炸共用) */
  V.breakBlock = function (world, x, y, z, opts) {
    opts = opts || {};
    var id = V.getBlock(world, x, y, z);
    if (!id) return null;
    if (id === ID.bedrock && !opts.force) return null;
    var meta = V.getMeta(world, x, y, z);
    var drops = opts.noDrops ? [] : V.defaultDrops(world, id, meta, opts);
    V.setBlock(world, x, y, z, ID.air, 0, { dropContents: !opts.noDrops });
    if (!opts.noDrops && world.mode !== 'creative') {
      drops.forEach(function (d) {
        if (d.count > 0) {
          V.spawnItem(world, x + 0.5, y + 0.5, z + 0.5, d.id, d.count, d.meta || 0);
        }
      });
    }
    emitEvent(world, {
      type: 'blockBreak', x: x, y: y, z: z, id: id,
      sound: 'break_' + (NAME_BY_ID[id] || 'stone')
    });
    return { id: id, meta: meta, drops: drops };
  };

  /* 預設掉落表(craft 模組若有 dropsFor 則優先) */
  var DROP_MAP = {};
  DROP_MAP[ID.grass] = ID.dirt;
  DROP_MAP[ID.stone] = ID.cobblestone;
  DROP_MAP[ID.coal_ore] = ID.coal_block; /* 無煤炭物品 id,以煤炭塊示意 */
  DROP_MAP[ID.glass] = 0;
  DROP_MAP[ID.leaves] = 0;
  DROP_MAP[ID.azalea_leaves] = 0;
  DROP_MAP[ID.cherry_leaves] = 0;
  DROP_MAP[ID.ice] = 0;
  DROP_MAP[ID.packed_ice] = ID.packed_ice;
  DROP_MAP[ID.blue_ice] = ID.blue_ice;
  DROP_MAP[ID.snow] = ID.snow;
  DROP_MAP[ID.glowstone] = ID.glowstone;
  DROP_MAP[ID.bookshelf] = ID.bookshelf;
  DROP_MAP[ID.farmland] = ID.dirt;
  DROP_MAP[ID.gravel_path] = ID.dirt;
  DROP_MAP[ID.coarse_dirt] = ID.coarse_dirt;
  DROP_MAP[ID.rooted_dirt] = ID.dirt;
  DROP_MAP[ID.mycelium] = ID.dirt;
  DROP_MAP[ID.podzol] = ID.dirt;
  DROP_MAP[ID.moss_block] = ID.moss_block;
  DROP_MAP[ID.sculk] = 0;
  V.defaultDrops = function (world, id, meta, opts) {
    opts = opts || {};
    if (typeof V.dropsFor === 'function' && !opts._fromDropsFor) {
      try {
        var external = V.dropsFor(id, meta, opts.tool, world);
        if (Array.isArray(external)) return external;
      } catch (e) { /* 用退路表 */ }
    }
    var rng = world ? world.rng : makeRng(1);
    if (id === ID.wheat_crop) {
      var mature = (meta & 7) >= 7;
      return [
        { id: ID.wheat_crop, count: mature ? 1 : 0 },
        { id: ID.sapling, count: rng.chance(0.4) ? 1 + rng.int(2) : 0 }
      ].filter(function (d) { return d.count > 0; });
    }
    if (V.isLeavesId(id)) {
      var out = [];
      if (rng.chance(0.05)) out.push({ id: ID.sapling, count: 1 });
      if (id === ID.leaves && rng.chance(0.005)) out.push({ id: ID.melon, count: 1 });
      return out;
    }
    if (id === ID.gravel) {
      return [{ id: rng.chance(0.1) ? ID.cobblestone : ID.gravel, count: 1 }];
    }
    if (id === ID.tall_grass) {
      return rng.chance(0.3) ? [{ id: ID.sapling, count: 1 }] : [];
    }
    if (id === ID.diamond_ore || id === ID.emerald_ore || id === ID.lapis_ore ||
        id === ID.redstone_ore) {
      return [{ id: id, count: 1 }];
    }
    if (DROP_MAP[id] !== undefined) {
      return DROP_MAP[id] ? [{ id: DROP_MAP[id], count: 1 }] : [];
    }
    if (id === ID.water || id === ID.lava || id === ID.air) return [];
    return [{ id: id, count: 1, meta: meta || 0 }];
  };

  /* ================= 支撐檢查 ================= */
  function isSoil(id) {
    return id === ID.grass || id === ID.dirt || id === ID.coarse_dirt ||
      id === ID.podzol || id === ID.mycelium || id === ID.farmland ||
      id === ID.moss_block || id === ID.rooted_dirt || id === ID.mud;
  }
  V.isSoilId = isSoil;
  V.hasSupport = function (world, x, y, z) {
    var id = V.getBlock(world, x, y, z);
    if (!id || !V.needsSupportId(id)) return true;
    var meta = V.getMeta(world, x, y, z);
    var below = V.getBlock(world, x, y - 1, z);
    switch (id) {
      case ID.torch:
      case ID.redstone_torch:
      case ID.lever:
      case ID.button: {
        /* meta 0=立於地面,2..5=附於牆面(面向) */
        var face = meta & 7;
        if (face === 0 || face === 1) return V.isSolidId(below);
        var n = V.FACE_NORMALS[face] || [0, 1, 0];
        return V.isSolidId(V.getBlock(world, x - n[0], y - n[1], z - n[2]));
      }
      case ID.ladder: {
        var lf = meta & 7;
        var ln = V.FACE_NORMALS[lf] || [0, 0, -1];
        return V.isSolidId(V.getBlock(world, x - ln[0], y, z - ln[2])) ||
          V.getBlock(world, x, y - 1, z) === ID.ladder;
      }
      case ID.sign:
        if (meta & 8) { /* 牆面告示牌 */
          var sf = meta & 7;
          var sn = V.FACE_NORMALS[sf] || [0, 0, -1];
          return V.isSolidId(V.getBlock(world, x - sn[0], y, z - sn[2]));
        }
        return V.isSolidId(below);
      case ID.door:
        if (meta & 8) return V.getBlock(world, x, y - 1, z) === ID.door;
        return V.isSolidId(below);
      case ID.bed:
        return V.isSolidId(below);
      case ID.tall_grass:
      case ID.flower_red:
      case ID.flower_yellow:
      case ID.sapling:
        return isSoil(below);
      case ID.mushroom:
        return isSoil(below) || below === ID.mycelium || below === ID.podzol ||
          V.isSolidId(below);
      case ID.wheat_crop:
        return below === ID.farmland;
      case ID.sugar_cane:
        if (below === ID.sugar_cane) return true;
        if (!(below === ID.sand || below === ID.dirt || below === ID.grass ||
              below === ID.mud)) return false;
        return hasAdjacentWater(world, x, y - 1, z);
      case ID.cactus:
        return below === ID.sand || below === ID.cactus;
      case ID.bamboo:
        return below === ID.bamboo || isSoil(below) || below === ID.sand ||
          below === ID.gravel;
      case ID.kelp:
        return below === ID.kelp || V.isSolidId(below) ||
          V.getBlock(world, x, y + 1, z) === ID.water;
      case ID.coral:
        return V.isSolidId(below) && V.getBlock(world, x, y + 1, z) === ID.water;
      case ID.snow:
        return V.isSolidId(below) || below === ID.snow;
      case ID.rail:
      case ID.redstone_wire:
      case ID.repeater:
      case ID.pressure_plate:
        return V.isSolidId(below);
      case ID.lantern:
        if (meta & 1) return V.isSolidId(V.getBlock(world, x, y + 1, z));
        return V.isSolidId(below);
      case ID.campfire:
        return V.isSolidId(below);
      default:
        return V.isSolidId(below);
    }
  };
  function hasAdjacentWater(world, x, y, z) {
    for (var i = 0; i < DIRS4.length; i++) {
      if (V.getBlock(world, x + DIRS4[i][0], y, z + DIRS4[i][2]) === ID.water) {
        return true;
      }
    }
    return V.getBlock(world, x, y + 1, z) === ID.water;
  }
  V.hasAdjacentWater = hasAdjacentWater;

  /* 處理單一鄰居更新:支撐、重力、流體排程、互動 */
  V.processBlockUpdate = function (world, x, y, z) {
    if (y < 0 || y >= WORLD_H) return;
    if (!chunkAtBlock(world, x, z)) return;
    var id = V.getBlock(world, x, y, z);
    if (!id) return;
    /* 水/熔岩接觸反應優先 */
    if (V.isFluidId(id)) {
      if (checkFluidInteraction(world, x, y, z)) return;
      V.scheduleBlockTick(world, x, y, z, id === ID.water ? 5 : 30, 'fluid');
      return;
    }
    /* 重力方塊:下方可穿透則掉落 */
    if (V.isGravityId(id)) {
      var belowId = V.getBlock(world, x, y - 1, z);
      if (y > 0 && (belowId === ID.air || V.isFluidId(belowId) ||
          V.isReplaceableId(belowId))) {
        V.scheduleBlockTick(world, x, y, z, 2, 'gravity');
      }
      return;
    }
    /* 支撐不足:掉落成物品 */
    if (V.needsSupportId(id) && !V.hasSupport(world, x, y, z)) {
      var meta = V.getMeta(world, x, y, z);
      V.setBlock(world, x, y, z, ID.air, 0);
      if (world.mode !== 'creative') {
        V.defaultDrops(world, id, meta).forEach(function (d) {
          if (d.count > 0) V.spawnItem(world, x + 0.5, y + 0.5, z + 0.5, d.id, d.count, d.meta || 0);
        });
      }
      emitEvent(world, { type: 'supportLost', x: x, y: y, z: z, id: id });
      return;
    }
    /* 耕地被水淹/上方實心:退化為泥土 */
    if (id === ID.farmland) {
      var above = V.getBlock(world, x, y + 1, z);
      if (V.isOpaqueId(above) && V.isSolidId(above)) {
        V.setBlock(world, x, y, z, ID.dirt, 0);
      }
    }
    /* 紅石模組掛鉤 */
    if (typeof V.updateRedstoneAt === 'function' &&
        (id === ID.redstone_wire || id === ID.lever || id === ID.button ||
         id === ID.pressure_plate || id === ID.redstone_torch ||
         id === ID.repeater || id === ID.piston || id === ID.redstone_lamp ||
         id === ID.tnt)) {
      try { V.updateRedstoneAt(world, x, y, z); } catch (e) { /* 忽略 */ }
    }
  };

  function processUpdateQueue(world, budget) {
    var processed = 0;
    var queue = world._updateQueue;
    var head = world._updateHead || 0;
    while (head < queue.length && processed < budget) {
      var pos = queue[head++];
      world._updateSet.delete(blockKey(pos[0], pos[1], pos[2]));
      V.processBlockUpdate(world, pos[0], pos[1], pos[2]);
      processed++;
    }
    if (head >= queue.length) {
      world._updateQueue = [];
      world._updateHead = 0;
    } else {
      world._updateQueue = queue.slice(head);
      world._updateHead = 0;
    }
    return processed;
  }
  V.processUpdateQueue = processUpdateQueue;

  /* ================= 實體(世界層) =================
   * mobs 模組負責生物 AI;此處處理掉落物、墜落方塊、點燃 TNT、經驗球
   * 等世界實體的物理與生命週期。生物實體若帶 tick 函式也會被呼叫。
   */
  V.addEntity = function (world, entity) {
    entity.id = world._nextEntityId++;
    if (entity.x === undefined) entity.x = 0;
    if (entity.y === undefined) entity.y = 0;
    if (entity.z === undefined) entity.z = 0;
    if (entity.vx === undefined) entity.vx = 0;
    if (entity.vy === undefined) entity.vy = 0;
    if (entity.vz === undefined) entity.vz = 0;
    if (entity.age === undefined) entity.age = 0;
    if (entity.dead === undefined) entity.dead = false;
    if (entity.width === undefined) entity.width = 0.3;
    if (entity.height === undefined) entity.height = 0.3;
    world.entities.push(entity);
    world.stats.entitiesSpawned++;
    return entity;
  };
  V.removeEntity = function (world, entity) {
    entity.dead = true;
  };
  V.spawnItem = function (world, x, y, z, itemId, count, meta) {
    /* 與附近同種掉落物合併,避免實體爆炸 */
    for (var i = 0; i < world.entities.length; i++) {
      var e = world.entities[i];
      if (e.type === 'item' && !e.dead && e.itemId === itemId &&
          (e.meta || 0) === (meta || 0) && e.count < 64) {
        var dx = e.x - x, dy = e.y - y, dz = e.z - z;
        if (dx * dx + dy * dy + dz * dz < 1.0) {
          e.count = Math.min(64, e.count + (count || 1));
          return e;
        }
      }
    }
    var rng = world.rng;
    var item = V.addEntity(world, {
      type: 'item',
      itemId: itemId,
      count: count || 1,
      meta: meta || 0,
      x: x, y: y, z: z,
      vx: (rng.next() - 0.5) * 0.12,
      vy: 0.18,
      vz: (rng.next() - 0.5) * 0.12,
      pickupDelay: 10,
      lifespan: 6000,
      width: 0.25,
      height: 0.25,
      onGround: false
    });
    world.stats.itemsDropped++;
    return item;
  };
  V.spawnXpOrb = function (world, x, y, z, amount) {
    return V.addEntity(world, {
      type: 'xp_orb', amount: amount || 1, x: x, y: y, z: z,
      vx: (world.rng.next() - 0.5) * 0.2,
      vy: 0.25,
      vz: (world.rng.next() - 0.5) * 0.2,
      lifespan: 6000, width: 0.2, height: 0.2
    });
  };
  V.spawnFallingBlock = function (world, x, y, z, blockId, meta) {
    return V.addEntity(world, {
      type: 'falling_block', blockId: blockId, meta: meta || 0,
      x: x + 0.5, y: y, z: z + 0.5,
      vx: 0, vy: 0, vz: 0,
      width: 0.98, height: 0.98, fallDistance: 0
    });
  };
  V.primeTnt = function (world, x, y, z, fuseTicks) {
    var id = V.getBlock(world, x, y, z);
    if (id === ID.tnt) V.setBlock(world, x, y, z, ID.air, 0);
    var tnt = V.addEntity(world, {
      type: 'tnt', x: x + 0.5, y: y, z: z + 0.5,
      vx: (world.rng.next() - 0.5) * 0.04,
      vy: 0.2,
      vz: (world.rng.next() - 0.5) * 0.04,
      fuse: (fuseTicks === undefined) ? 80 : fuseTicks,
      power: 4, width: 0.98, height: 0.98
    });
    emitEvent(world, { type: 'tntPrimed', x: x, y: y, z: z, sound: 'tnt_prime' });
    return tnt;
  };

  V.damageEntity = function (world, entity, amount, source, knockback) {
    if (!entity || entity.dead || amount <= 0) return false;
    if (entity.invulnerable) return false;
    if (typeof entity.onDamage === 'function') {
      try {
        if (entity.onDamage(world, amount, source) === false) return false;
      } catch (e) { /* 忽略 */ }
    }
    if (typeof world.onEntityDamage === 'function') {
      try { world.onEntityDamage(world, entity, amount, source); } catch (e) { /* 忽略 */ }
    }
    if (typeof entity.health === 'number') {
      entity.health -= amount;
      entity.lastDamageSource = source || 'generic';
      entity.hurtTime = 10;
      if (knockback) {
        entity.vx = (entity.vx || 0) + knockback.x;
        entity.vy = (entity.vy || 0) + knockback.y;
        entity.vz = (entity.vz || 0) + knockback.z;
      }
      if (entity.health <= 0) V.killEntity(world, entity, source);
    }
    emitEvent(world, {
      type: 'entityDamage', entityId: entity.id, amount: amount,
      source: source, x: entity.x, y: entity.y, z: entity.z
    });
    return true;
  };
  V.killEntity = function (world, entity, source) {
    if (entity.dead) return;
    entity.dead = true;
    if (Array.isArray(entity.drops)) {
      entity.drops.forEach(function (d) {
        if (d && d.id && (d.count || 1) > 0) {
          V.spawnItem(world, entity.x, entity.y + 0.3, entity.z, d.id, d.count || 1, d.meta || 0);
        }
      });
    }
    if (entity.xpReward) {
      V.spawnXpOrb(world, entity.x, entity.y + 0.3, entity.z, entity.xpReward);
    }
    emitEvent(world, {
      type: 'entityDeath', entityId: entity.id, entityType: entity.type,
      source: source, x: entity.x, y: entity.y, z: entity.z
    });
  };

  /* 簡易 AABB 與方塊碰撞(供世界實體用;玩家物理在 voxel-physics) */
  function entityCollides(world, e, nx, ny, nz) {
    var hw = (e.width || 0.3) / 2;
    var x0 = Math.floor(nx - hw), x1 = Math.floor(nx + hw);
    var y0 = Math.floor(ny), y1 = Math.floor(ny + (e.height || 0.3) - 0.001);
    var z0 = Math.floor(nz - hw), z1 = Math.floor(nz + hw);
    for (var x = x0; x <= x1; x++) {
      for (var y = y0; y <= y1; y++) {
        for (var z = z0; z <= z1; z++) {
          if (V.isSolidAt(world, x, y, z)) {
            /* 半磚/樓梯等以碰撞盒高度判斷 */
            var boxes = V.collisionBoxes(world, x, y, z);
            for (var b = 0; b < boxes.length; b++) {
              var box = boxes[b];
              if (nx + hw > box[0] && nx - hw < box[3] &&
                  ny + (e.height || 0.3) > box[1] && ny < box[4] &&
                  nz + hw > box[2] && nz - hw < box[5]) {
                return true;
              }
            }
          }
        }
      }
    }
    return false;
  }
  V.entityCollides = entityCollides;

  function tickWorldEntity(world, e, dtTicks) {
    e.age += dtTicks;
    if (e.pickupDelay > 0) e.pickupDelay -= dtTicks;
    if (e.hurtTime > 0) e.hurtTime -= dtTicks;
    if (e.lifespan !== undefined && e.age > e.lifespan) {
      e.dead = true;
      return;
    }
    if (e.type === 'tnt') {
      e.fuse -= dtTicks;
      if (e.fuse <= 0) {
        e.dead = true;
        V.explode(world, e.x, e.y + 0.5, e.z, e.power || 4, { source: 'tnt' });
        return;
      }
      if (world.rng.chance(0.3)) {
        emitEvent(world, { type: 'particle', particle: 'smoke', x: e.x, y: e.y + 1, z: e.z });
      }
    }
    /* 生物等外部實體交給 mobs 模組 */
    if (typeof e.tick === 'function') {
      try { e.tick(world, dtTicks / V.TICKS_PER_SECOND); } catch (err) { /* 忽略 */ }
      return;
    }
    if (e.type !== 'item' && e.type !== 'falling_block' && e.type !== 'tnt' &&
        e.type !== 'xp_orb' && e.type !== 'projectile') {
      return;
    }
    var inWater = V.isWaterAt(world, e.x, e.y + 0.1, e.z);
    var inLava = V.isLavaAt(world, e.x, e.y + 0.1, e.z);
    if (inLava) {
      if (e.type === 'item' || e.type === 'xp_orb') { e.dead = true; return; }
      if (e.type === 'tnt') { /* TNT 在熔岩中照常引爆 */ }
      else V.damageEntity(world, e, 4, 'lava');
    }
    /* 重力與阻力(每 tick 單位,dtTicks 以子步進處理) */
    var steps = Math.max(1, Math.round(dtTicks));
    for (var s = 0; s < steps; s++) {
      if (e.dead) break;
      var gravity = inWater ? 0.01 : 0.04;
      if (e.type === 'falling_block') gravity = 0.04;
      e.vy -= gravity;
      if (inWater) {
        e.vy *= 0.85;
        e.vx *= 0.85;
        e.vz *= 0.85;
        if (e.type === 'item') e.vy += 0.012; /* 掉落物在水中上浮 */
      } else {
        e.vx *= 0.98;
        e.vz *= 0.98;
        e.vy *= 0.98;
      }
      if (e.vy < -3.92) e.vy = -3.92;
      /* 軸分離移動 */
      var nx = e.x + e.vx;
      if (!entityCollides(world, e, nx, e.y, e.z)) e.x = nx;
      else e.vx = 0;
      var nz = e.z + e.vz;
      if (!entityCollides(world, e, e.x, e.y, nz)) e.z = nz;
      else e.vz = 0;
      var ny = e.y + e.vy;
      e.onGround = false;
      if (!entityCollides(world, e, e.x, ny, e.z)) {
        if (e.vy < 0) e.fallDistance = (e.fallDistance || 0) - e.vy;
        e.y = ny;
      } else {
        if (e.vy < 0) {
          e.onGround = true;
          /* 對齊到方塊頂面 */
          e.y = Math.floor(ny) + 1;
          if (entityCollides(world, e, e.x, e.y, e.z)) e.y = Math.ceil(e.y);
        }
        e.vy = 0;
      }
      if (e.onGround) {
        e.vx *= 0.7;
        e.vz *= 0.7;
        if (e.type === 'falling_block') {
          landFallingBlock(world, e);
          break;
        }
      }
      if (e.y < -16) {
        e.dead = true;
        break;
      }
    }
    /* 仙人掌/營火/岩漿塊接觸傷害 */
    if (typeof e.health === 'number') {
      var feet = V.getBlock(world, e.x, e.y, e.z);
      var below = V.getBlock(world, e.x, e.y - 0.1, e.z);
      if (feet === ID.cactus || below === ID.cactus) {
        V.damageEntity(world, e, 1, 'cactus');
      } else if (below === ID.magma || below === ID.campfire) {
        V.damageEntity(world, e, 1, 'hot_floor');
      } else if (feet === ID.sweet_berry_bush) {
        V.damageEntity(world, e, 1, 'berry_bush');
      }
    }
  }
  function landFallingBlock(world, e) {
    var bx = Math.floor(e.x);
    var by = Math.floor(e.y);
    var bz = Math.floor(e.z);
    e.dead = true;
    var target = V.getBlock(world, bx, by, bz);
    if (target === ID.air || V.isReplaceableId(target) || V.isFluidId(target)) {
      V.setBlock(world, bx, by, bz, e.blockId, e.meta || 0);
    } else {
      /* 落點被佔據:往上找空位,找不到就掉落成物品 */
      var placed = false;
      for (var dy = 1; dy <= 3; dy++) {
        var t = V.getBlock(world, bx, by + dy, bz);
        if (t === ID.air || V.isReplaceableId(t)) {
          V.setBlock(world, bx, by + dy, bz, e.blockId, e.meta || 0);
          placed = true;
          break;
        }
      }
      if (!placed && world.mode !== 'creative') {
        V.spawnItem(world, e.x, e.y + 0.5, e.z, e.blockId, 1, e.meta || 0);
      }
    }
    emitEvent(world, {
      type: 'fallingBlockLand', x: bx, y: by, z: bz, id: e.blockId,
      fallDistance: e.fallDistance || 0, sound: 'land'
    });
    /* 墜落方塊砸傷下方生物 */
    if ((e.fallDistance || 0) > 1) {
      world.entities.forEach(function (other) {
        if (other === e || other.dead || typeof other.health !== 'number') return;
        if (Math.abs(other.x - e.x) < 0.8 && Math.abs(other.z - e.z) < 0.8 &&
            Math.abs(other.y - e.y) < 1.5) {
          V.damageEntity(world, other, Math.min(40, Math.floor(e.fallDistance)), 'falling_block');
        }
      });
    }
  }
  V.tickWorldEntity = tickWorldEntity;

  /* 重力方塊開始掉落(排程刻觸發) */
  V.startFalling = function (world, x, y, z) {
    var id = V.getBlock(world, x, y, z);
    if (!V.isGravityId(id)) return false;
    var below = V.getBlock(world, x, y - 1, z);
    if (!(below === ID.air || V.isFluidId(below) || V.isReplaceableId(below))) {
      return false;
    }
    var meta = V.getMeta(world, x, y, z);
    V.setBlock(world, x, y, z, ID.air, 0);
    V.spawnFallingBlock(world, x, y, z, id, meta);
    /* 上方同柱重力方塊連鎖 */
    var above = V.getBlock(world, x, y + 1, z);
    if (V.isGravityId(above)) {
      V.scheduleBlockTick(world, x, y + 1, z, 2, 'gravity');
    }
    return true;
  };

  /* ================= 爆炸 ================= */
  V.explode = function (world, cx, cy, cz, power, opts) {
    opts = opts || {};
    power = (power === undefined) ? 4 : power;
    world.stats.explosions++;
    var radius = power * 1.7;
    var destroyed = [];
    var x0 = Math.floor(cx - radius), x1 = Math.ceil(cx + radius);
    var y0 = Math.max(0, Math.floor(cy - radius)), y1 = Math.min(WORLD_H - 1, Math.ceil(cy + radius));
    var z0 = Math.floor(cz - radius), z1 = Math.ceil(cz + radius);
    for (var x = x0; x <= x1; x++) {
      for (var y = y0; y <= y1; y++) {
        for (var z = z0; z <= z1; z++) {
          var id = V.getBlock(world, x, y, z);
          if (!id) continue;
          var dx = x + 0.5 - cx;
          var dy = y + 0.5 - cy;
          var dz = z + 0.5 - cz;
          var dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (dist > radius) continue;
          var resistance = V.blastResistance(id);
          if (!isFinite(resistance)) continue;
          /* 強度隨距離衰減;射線遮蔽以沿途抗性近似 */
          var intensity = power * (1 - dist / radius) * 2.2;
          intensity -= shielding(world, cx, cy, cz, x + 0.5, y + 0.5, z + 0.5);
          intensity *= 0.85 + world.rng.next() * 0.3;
          if (intensity > resistance * 0.32) {
            destroyed.push({ x: x, y: y, z: z, id: id, meta: V.getMeta(world, x, y, z) });
          }
        }
      }
    }
    destroyed.forEach(function (b) {
      if (b.id === ID.tnt) {
        V.setBlock(world, b.x, b.y, b.z, ID.air, 0);
        var tnt = V.primeTnt(world, b.x, b.y, b.z,
          10 + world.rng.int(30));
        tnt.vx = (b.x + 0.5 - cx) * 0.05;
        tnt.vz = (b.z + 0.5 - cz) * 0.05;
        tnt.vy = 0.25;
        return;
      }
      var be = V.getBlockEntity(world, b.x, b.y, b.z);
      V.setBlock(world, b.x, b.y, b.z, ID.air, 0,
        { dropContents: !!be, updateLight: false });
      /* 爆炸掉落機率約 30% */
      if (!opts.noDrops && world.mode !== 'creative' && world.rng.chance(0.3)) {
        V.defaultDrops(world, b.id, b.meta).forEach(function (d) {
          if (d.count > 0) V.spawnItem(world, b.x + 0.5, b.y + 0.5, b.z + 0.5, d.id, d.count, d.meta || 0);
        });
      }
      /* 可燃方塊殘骸點燃鄰居 */
      if (opts.fire && V.isFlammableId(b.id) && world.rng.chance(0.3)) {
        igniteNeighbors(world, b.x, b.y, b.z);
      }
    });
    if (destroyed.length) V.relightArea(world, cx, cy, cz, radius);
    /* 實體傷害與擊退 */
    var damageRadius = power * 2;
    world.entities.slice().forEach(function (e) {
      if (e.dead || e.type === 'item' && world.rng.chance(0.5)) {
        if (e.type === 'item' && !e.dead) {
          var ddx = e.x - cx, ddy = e.y - cy, ddz = e.z - cz;
          if (ddx * ddx + ddy * ddy + ddz * ddz < damageRadius * damageRadius) {
            e.dead = true;
          }
        }
        return;
      }
      var dx = e.x - cx;
      var dy = (e.y + (e.height || 0.3) / 2) - cy;
      var dz = e.z - cz;
      var dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dist > damageRadius || dist === 0) return;
      var exposure = 1 - dist / damageRadius;
      var damage = Math.floor((exposure * exposure + exposure) / 2 * 7 * power + 1);
      var kb = {
        x: (dx / dist) * exposure * 1.2,
        y: (dy / dist) * exposure * 0.9 + 0.25,
        z: (dz / dist) * exposure * 1.2
      };
      if (typeof e.health === 'number' || typeof e.onDamage === 'function') {
        V.damageEntity(world, e, damage, opts.source || 'explosion', kb);
      } else {
        e.vx = (e.vx || 0) + kb.x;
        e.vy = (e.vy || 0) + kb.y;
        e.vz = (e.vz || 0) + kb.z;
      }
    });
    /* 玩家傷害回呼(player 模組可掛 world.onPlayerExplosion) */
    if (typeof world.onPlayerExplosion === 'function') {
      try { world.onPlayerExplosion(world, cx, cy, cz, power); } catch (e) { /* 忽略 */ }
    }
    if (typeof V.onExplosion === 'function') {
      try { V.onExplosion(world, cx, cy, cz, power, destroyed); } catch (e) { /* 忽略 */ }
    }
    emitEvent(world, {
      type: 'explosion', x: cx, y: cy, z: cz, power: power,
      destroyed: destroyed.length, sound: 'explosion', particle: 'explosion'
    });
    return destroyed;
  };
  /* 爆心到目標沿途的遮蔽抗性總和(取樣) */
  function shielding(world, x0, y0, z0, x1, y1, z1) {
    var dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    var dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (dist < 1.2) return 0;
    var steps = Math.ceil(dist * 2);
    var total = 0;
    var lastKey = '';
    for (var i = 1; i < steps; i++) {
      var t = i / steps;
      var bx = Math.floor(x0 + dx * t);
      var by = Math.floor(y0 + dy * t);
      var bz = Math.floor(z0 + dz * t);
      var key = blockKey(bx, by, bz);
      if (key === lastKey) continue;
      lastKey = key;
      var id = V.getBlock(world, bx, by, bz);
      if (id && V.isOpaqueId(id)) {
        total += Math.min(10, V.blastResistance(id)) * 0.09;
      }
    }
    return total;
  }
  function igniteNeighbors(world, x, y, z) {
    for (var i = 0; i < DIRS6.length; i++) {
      var nx = x + DIRS6[i][0], ny = y + DIRS6[i][1], nz = z + DIRS6[i][2];
      if (V.isFlammableId(V.getBlock(world, nx, ny, nz))) {
        V.igniteBlock(world, nx, ny, nz);
      }
    }
  }

  /* ================= 流體 =================
   * meta:0 = 源頭,1..7 = 流動等級(越大越淺);meta bit3(8)= 下落中。
   * 水每 5 tick 更新、水平擴散 7 格;熔岩每 30 tick、擴散 3 格(地獄外)。
   */
  V.fluidLevel = function (meta) { return meta & 7; };
  V.isFluidSource = function (world, x, y, z) {
    return V.isFluidId(V.getBlock(world, x, y, z)) && (V.getMeta(world, x, y, z) & 7) === 0;
  };
  V.fluidHeight = function (meta) {
    if (meta & 8) return 1;
    var level = meta & 7;
    return level === 0 ? 0.875 : (8 - level) / 9;
  };
  V.fluidMaxSpread = function (id) { return id === ID.lava ? 3 : 7; };
  V.fluidTickDelay = function (id) { return id === ID.lava ? 30 : 5; };

  /* 水與熔岩接觸:源頭熔岩→黑曜石,流動熔岩→鵝卵石,熔岩壓水→石頭 */
  function checkFluidInteraction(world, x, y, z) {
    var id = V.getBlock(world, x, y, z);
    if (!V.isFluidId(id)) return false;
    var other = id === ID.water ? ID.lava : ID.water;
    var dirs = DIRS6.concat([[0, 1, 0]]);
    for (var i = 0; i < dirs.length; i++) {
      var nx = x + dirs[i][0], ny = y + dirs[i][1], nz = z + dirs[i][2];
      if (V.getBlock(world, nx, ny, nz) !== other) continue;
      var lavaPos = id === ID.lava ? [x, y, z] : [nx, ny, nz];
      var waterPos = id === ID.water ? [x, y, z] : [nx, ny, nz];
      var lavaMeta = V.getMeta(world, lavaPos[0], lavaPos[1], lavaPos[2]);
      var result;
      if ((lavaMeta & 7) === 0) result = ID.obsidian;
      else if (lavaPos[1] > waterPos[1]) result = ID.stone;
      else result = ID.cobblestone;
      V.setBlock(world, lavaPos[0], lavaPos[1], lavaPos[2], result, 0);
      emitEvent(world, {
        type: 'particle', particle: 'steam',
        x: lavaPos[0] + 0.5, y: lavaPos[1] + 0.8, z: lavaPos[2] + 0.5,
        sound: 'fizz'
      });
      return true;
    }
    return false;
  }
  V.checkFluidInteraction = checkFluidInteraction;

  function fluidCanFlowInto(world, x, y, z, fluidId) {
    if (y < 0 || y >= WORLD_H) return false;
    var id = V.getBlock(world, x, y, z);
    if (id === fluidId) return false;
    if (id === ID.air) return true;
    if (V.isFluidId(id)) return true; /* 交給互動檢查處理 */
    if (id === ID.tall_grass || id === ID.flower_red || id === ID.flower_yellow ||
        id === ID.snow || id === ID.torch || id === ID.redstone_wire ||
        id === ID.rail || id === ID.sapling || id === ID.wheat_crop ||
        id === ID.sugar_cane || id === ID.mushroom || id === ID.cobweb) {
      return true;
    }
    return false;
  }
  function flowInto(world, x, y, z, fluidId, meta) {
    var existing = V.getBlock(world, x, y, z);
    if (V.isFluidId(existing) && existing !== fluidId) {
      checkFluidInteraction(world, x, y, z);
      return false;
    }
    if (existing && existing !== ID.air && !V.isFluidId(existing)) {
      /* 沖掉植物/火把並掉落 */
      if (world.mode !== 'creative') {
        V.defaultDrops(world, existing, V.getMeta(world, x, y, z)).forEach(function (d) {
          if (d.count > 0) V.spawnItem(world, x + 0.5, y + 0.5, z + 0.5, d.id, d.count, d.meta || 0);
        });
      }
    }
    V.setBlock(world, x, y, z, fluidId, meta);
    return true;
  }

  /* 計算流動方向:優先朝最近的低窪(3 格內搜尋) */
  function flowDirections(world, x, y, z, fluidId) {
    var best = Infinity;
    var result = [];
    for (var i = 0; i < DIRS4.length; i++) {
      var d = DIRS4[i];
      var nx = x + d[0], nz = z + d[2];
      if (!fluidCanFlowInto(world, nx, y, nz, fluidId) &&
          V.getBlock(world, nx, y, nz) !== fluidId) continue;
      var score = slopeDistance(world, nx, y, nz, fluidId, 1, d);
      if (score < best) {
        best = score;
        result = [d];
      } else if (score === best) {
        result.push(d);
      }
    }
    return result;
  }
  function slopeDistance(world, x, y, z, fluidId, depth, fromDir) {
    var below = V.getBlock(world, x, y - 1, z);
    if (below === ID.air || (V.isReplaceableId(below) && !V.isFluidId(below))) {
      return depth;
    }
    if (depth >= 4) return 1000;
    var best = 1000;
    for (var i = 0; i < DIRS4.length; i++) {
      var d = DIRS4[i];
      if (d[0] === -fromDir[0] && d[2] === -fromDir[2]) continue;
      var nx = x + d[0], nz = z + d[2];
      if (!fluidCanFlowInto(world, nx, y, nz, fluidId) &&
          V.getBlock(world, nx, y, nz) !== fluidId) continue;
      var s = slopeDistance(world, nx, y, nz, fluidId, depth + 1, d);
      if (s < best) best = s;
    }
    return best;
  }

  function scheduleFluidNeighbors(world, x, y, z, fluidId) {
    for (var i = 0; i < DIRS4.length; i++) {
      var nx = x + DIRS4[i][0], nz = z + DIRS4[i][2];
      if (V.getBlock(world, nx, y, nz) === fluidId) {
        V.scheduleBlockTick(world, nx, y, nz, V.fluidTickDelay(fluidId), 'fluid');
      }
    }
    if (V.getBlock(world, x, y - 1, z) === fluidId) {
      V.scheduleBlockTick(world, x, y - 1, z, V.fluidTickDelay(fluidId), 'fluid');
    }
  }
  V.tickFluid = function (world, x, y, z) {
    var id = V.getBlock(world, x, y, z);
    if (!V.isFluidId(id)) return false;
    world.stats.fluidUpdates++;
    if (checkFluidInteraction(world, x, y, z)) return true;
    var meta = V.getMeta(world, x, y, z);
    var level = meta & 7;
    var falling = !!(meta & 8);
    var isSource = level === 0 && !falling;
    var maxSpread = V.fluidMaxSpread(id);

    /* 非源頭:檢查是否仍有供給,否則衰減 */
    if (!isSource) {
      var supply = fluidSupplyLevel(world, x, y, z, id);
      if (supply === null) {
        if (level >= maxSpread || falling) {
          V.setBlock(world, x, y, z, ID.air, 0);
        } else {
          V.setMeta(world, x, y, z, (level + 1) | (falling ? 8 : 0));
          V.scheduleBlockTick(world, x, y, z, V.fluidTickDelay(id), 'fluid');
          scheduleFluidNeighbors(world, x, y, z, id);
        }
        return true;
      }
      if (supply !== level && !falling) {
        V.setMeta(world, x, y, z, supply);
        level = supply;
        /* 等級變化後需再次檢查並通知鄰居,否則源頭移除後流體不會乾涸 */
        V.scheduleBlockTick(world, x, y, z, V.fluidTickDelay(id), 'fluid');
        scheduleFluidNeighbors(world, x, y, z, id);
      }
    }
    /* 無限水源:兩側源頭 + 下方實心/源頭 → 變源頭 */
    if (id === ID.water && !isSource && !falling) {
      var sources = 0;
      for (var si = 0; si < DIRS4.length; si++) {
        var sx = x + DIRS4[si][0], sz = z + DIRS4[si][2];
        if (V.getBlock(world, sx, y, sz) === ID.water &&
            (V.getMeta(world, sx, y, sz) & 7) === 0) sources++;
      }
      var belowId0 = V.getBlock(world, x, y - 1, z);
      if (sources >= 2 && (V.isSolidId(belowId0) ||
          (belowId0 === ID.water && (V.getMeta(world, x, y - 1, z) & 7) === 0))) {
        V.setMeta(world, x, y, z, 0);
        level = 0;
        isSource = true;
      }
    }
    /* 優先向下流 */
    var belowId = V.getBlock(world, x, y - 1, z);
    if (y > 0 && fluidCanFlowInto(world, x, y - 1, z, id)) {
      if (V.isFluidId(belowId) && belowId !== id) {
        checkFluidInteraction(world, x, y - 1, z);
        return true;
      }
      flowInto(world, x, y - 1, z, id, (falling ? level : 0) | 8);
      return true;
    }
    if (belowId === id) {
      /* 下方已是同種流體:下落狀態延續 */
      var belowMeta = V.getMeta(world, x, y - 1, z);
      if (!(belowMeta & 8) && (belowMeta & 7) !== 0) {
        V.setMeta(world, x, y - 1, z, belowMeta | 8);
        V.scheduleBlockTick(world, x, y - 1, z, V.fluidTickDelay(id), 'fluid');
      }
      if (falling) return true; /* 瀑布不橫向擴散,除非落地 */
    }
    /* 水平擴散 */
    if (level >= maxSpread && !falling) return false;
    var nextLevel = falling ? 1 : level + 1;
    if (nextLevel > maxSpread) nextLevel = maxSpread;
    var dirs = flowDirections(world, x, y, z, id);
    if (!dirs.length) dirs = DIRS4;
    var flowed = false;
    for (var i = 0; i < dirs.length; i++) {
      var nx = x + dirs[i][0], nz = z + dirs[i][2];
      var target = V.getBlock(world, nx, y, nz);
      if (target === id) {
        var targetLevel = V.getMeta(world, nx, y, nz) & 7;
        if (targetLevel > nextLevel) {
          V.setMeta(world, nx, y, nz, nextLevel);
          V.scheduleBlockTick(world, nx, y, nz, V.fluidTickDelay(id), 'fluid');
          flowed = true;
        }
        continue;
      }
      if (fluidCanFlowInto(world, nx, y, nz, id)) {
        if (flowInto(world, nx, y, nz, id, nextLevel)) flowed = true;
      }
    }
    return flowed;
  };
  /* 回傳此格應有的流動等級,無供給回傳 null */
  function fluidSupplyLevel(world, x, y, z, id) {
    var above = V.getBlock(world, x, y + 1, z);
    if (above === id) return V.getMeta(world, x, y, z) & 7; /* 瀑布供給 */
    var best = null;
    for (var i = 0; i < DIRS4.length; i++) {
      var nx = x + DIRS4[i][0], nz = z + DIRS4[i][2];
      if (V.getBlock(world, nx, y, nz) !== id) continue;
      var nMeta = V.getMeta(world, nx, y, nz);
      if (nMeta & 8) continue; /* 下落流不橫向供給 */
      var candidate = (nMeta & 7) + 1;
      if (candidate <= V.fluidMaxSpread(id) &&
          (best === null || candidate < best)) {
        best = candidate;
      }
    }
    return best;
  }
  V.fluidSupplyLevel = fluidSupplyLevel;

  /* 流體流向向量(物理模組推擠實體用) */
  V.fluidFlowAt = function (world, x, y, z) {
    var bx = Math.floor(x), by = Math.floor(y), bz = Math.floor(z);
    var id = V.getBlock(world, bx, by, bz);
    if (!V.isFluidId(id)) return { x: 0, y: 0, z: 0, id: 0 };
    var meta = V.getMeta(world, bx, by, bz);
    var level = meta & 7;
    var vx = 0, vz = 0;
    for (var i = 0; i < DIRS4.length; i++) {
      var nx = bx + DIRS4[i][0], nz = bz + DIRS4[i][2];
      var nid = V.getBlock(world, nx, by, nz);
      var nLevel;
      if (nid === id) nLevel = V.getMeta(world, nx, by, nz) & 7;
      else if (nid === ID.air) nLevel = level + 1;
      else continue;
      var diff = (level - nLevel) * 0.25;
      vx += DIRS4[i][0] * diff;
      vz += DIRS4[i][2] * diff;
    }
    var vy = (meta & 8) ? -0.5 : 0;
    var len = Math.sqrt(vx * vx + vz * vz);
    if (len > 1) { vx /= len; vz /= len; }
    return { x: vx, y: vy, z: vz, id: id, level: level };
  };
  /* 海綿吸水 */
  V.spongeAbsorb = function (world, x, y, z, radius) {
    var r = radius || 3;
    var absorbed = 0;
    for (var dx = -r; dx <= r; dx++) {
      for (var dy = -r; dy <= r; dy++) {
        for (var dz = -r; dz <= r; dz++) {
          if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) > r + 2) continue;
          if (V.getBlock(world, x + dx, y + dy, z + dz) === ID.water) {
            V.setBlock(world, x + dx, y + dy, z + dz, ID.air, 0);
            absorbed++;
          }
        }
      }
    }
    if (absorbed > 0) {
      emitEvent(world, { type: 'spongeAbsorb', x: x, y: y, z: z, count: absorbed });
    }
    return absorbed;
  };
  /* 放置流體源頭(水桶/熔岩桶) */
  V.placeFluidSource = function (world, x, y, z, fluidId) {
    var existing = V.getBlock(world, x, y, z);
    if (existing && !V.isReplaceableId(existing) && !V.isFluidId(existing)) {
      return false;
    }
    V.setBlock(world, x, y, z, fluidId, 0);
    return true;
  };
  V.removeFluidSource = function (world, x, y, z) {
    var id = V.getBlock(world, x, y, z);
    if (!V.isFluidId(id) || (V.getMeta(world, x, y, z) & 7) !== 0) return 0;
    V.setBlock(world, x, y, z, ID.air, 0);
    return id;
  };

  /* ================= 樹木生成(樹苗成長共用) ================= */
  V.buildTree = function (world, x, y, z, kind) {
    kind = kind || 'oak';
    var logId = ID.log;
    var leavesId = ID.leaves;
    var trunkH = 4 + world.rng.int(3);
    if (kind === 'cherry') { logId = ID.cherry_log; leavesId = ID.cherry_leaves; trunkH = 5 + world.rng.int(2); }
    if (kind === 'mangrove') { logId = ID.mangrove_log; leavesId = ID.leaves; trunkH = 6 + world.rng.int(3); }
    if (kind === 'birch') { trunkH = 5 + world.rng.int(2); }
    if (kind === 'spruce' || kind === 'pine') { trunkH = 7 + world.rng.int(4); }
    if (kind === 'jungle') { trunkH = 8 + world.rng.int(5); }
    if (kind === 'azalea') { leavesId = ID.azalea_leaves; trunkH = 4; }
    if (y + trunkH + 2 >= WORLD_H) return false;
    /* 空間檢查:樹幹柱不可有實心方塊 */
    for (var cy = y; cy < y + trunkH; cy++) {
      var existing = V.getBlock(world, x, cy, z);
      if (existing && existing !== ID.sapling && !V.isLeavesId(existing) &&
          existing !== ID.tall_grass) {
        return false;
      }
    }
    var placements = [];
    var topY = y + trunkH;
    if (kind === 'spruce' || kind === 'pine') {
      /* 針葉樹:錐形樹冠 */
      for (var ly = topY - 4; ly <= topY + 1; ly++) {
        var rad = ly >= topY ? 1 : (ly === topY - 1 ? 1 : 2);
        if (ly === topY + 1) rad = 0;
        for (var dx = -rad; dx <= rad; dx++) {
          for (var dz = -rad; dz <= rad; dz++) {
            if (dx === 0 && dz === 0 && ly <= topY) continue;
            if (Math.abs(dx) === rad && Math.abs(dz) === rad && rad > 1) continue;
            placements.push({ x: x + dx, y: ly, z: z + dz, id: leavesId, meta: 0 });
          }
        }
      }
    } else {
      for (var ly2 = topY - 2; ly2 <= topY + 1; ly2++) {
        var rad2 = ly2 >= topY ? 1 : 2;
        for (var dx2 = -rad2; dx2 <= rad2; dx2++) {
          for (var dz2 = -rad2; dz2 <= rad2; dz2++) {
            if (dx2 === 0 && dz2 === 0 && ly2 <= topY) continue;
            if (Math.abs(dx2) === rad2 && Math.abs(dz2) === rad2) {
              if (ly2 === topY + 1) continue;
              if (world.rng.chance(0.5)) continue;
            }
            placements.push({ x: x + dx2, y: ly2, z: z + dz2, id: leavesId, meta: 0 });
          }
        }
      }
      /* 櫻花/叢林:垂枝 */
      if (kind === 'cherry' || kind === 'jungle') {
        placements.forEach(function (p) {
          if (world.rng.chance(0.12)) {
            placements.push({ x: p.x, y: p.y - 1, z: p.z, id: leavesId, meta: 0 });
          }
        });
      }
    }
    /* 只覆蓋空氣/樹葉/草,保護玩家建築 */
    placements = placements.filter(function (p) {
      var cur = V.getBlock(world, p.x, p.y, p.z);
      return cur === ID.air || V.isLeavesId(cur) || cur === ID.tall_grass ||
        cur === ID.sapling || cur === ID.snow;
    });
    for (var ty = y; ty < topY; ty++) {
      placements.push({ x: x, y: ty, z: z, id: logId, meta: 0 });
    }
    placements.push({ x: x, y: topY, z: z, id: leavesId, meta: 0 });
    /* 紅樹林根部 */
    if (kind === 'mangrove') {
      DIRS4.forEach(function (d) {
        placements.push({ x: x + d[0], y: y - 1, z: z + d[2], id: ID.mangrove_log, meta: 0 });
      });
    }
    V.setBlocks(world, placements);
    world.stats.treesGrown++;
    emitEvent(world, { type: 'treeGrown', x: x, y: y, z: z, kind: kind });
    return true;
  };
  var SAPLING_KINDS = ['oak', 'birch', 'spruce', 'jungle', 'cherry', 'mangrove', 'azalea'];
  V.SAPLING_KINDS = SAPLING_KINDS;
  V.growSapling = function (world, x, y, z) {
    if (V.getBlock(world, x, y, z) !== ID.sapling) return false;
    var meta = V.getMeta(world, x, y, z);
    var kind = SAPLING_KINDS[meta & 7] || 'oak';
    var light = V.effectiveLight(world, x, y, z);
    if (light < 9 && world.mode !== 'creative') return false;
    V.setBlock(world, x, y, z, ID.air, 0, { notify: false });
    var ok = V.buildTree(world, x, y, z, kind);
    if (!ok) V.setBlock(world, x, y, z, ID.sapling, meta, { notify: false });
    return ok;
  };
  /* 骨粉催熟 */
  V.applyBonemeal = function (world, x, y, z) {
    var id = V.getBlock(world, x, y, z);
    if (id === ID.sapling) {
      var meta = V.getMeta(world, x, y, z);
      if (meta & 8) return V.growSapling(world, x, y, z);
      V.setMeta(world, x, y, z, meta | 8);
      emitEvent(world, { type: 'particle', particle: 'bonemeal', x: x, y: y, z: z });
      return true;
    }
    if (id === ID.wheat_crop) {
      var stage = V.getMeta(world, x, y, z) & 7;
      var next = Math.min(7, stage + 2 + world.rng.int(3));
      V.setMeta(world, x, y, z, next);
      emitEvent(world, { type: 'particle', particle: 'bonemeal', x: x, y: y, z: z });
      return true;
    }
    if (id === ID.grass) {
      /* 草方塊骨粉:周圍長草花 */
      var grown = 0;
      for (var i = 0; i < 24; i++) {
        var gx = x + world.rng.int(7) - 3;
        var gz = z + world.rng.int(7) - 3;
        var gy = V.heightAt(world, gx, gz);
        if (V.getBlock(world, gx, gy, gz) === ID.grass &&
            V.getBlock(world, gx, gy + 1, gz) === ID.air) {
          var r = world.rng.next();
          V.setBlock(world, gx, gy + 1, gz,
            r < 0.8 ? ID.tall_grass : (r < 0.9 ? ID.flower_red : ID.flower_yellow), 0);
          grown++;
        }
      }
      return grown > 0;
    }
    if (id === ID.bamboo || id === ID.sugar_cane || id === ID.kelp) {
      return V.growColumnPlant(world, x, y, z);
    }
    if (id === ID.mushroom) {
      return V.growHugeMushroom(world, x, y, z);
    }
    if (id === ID.moss_block) {
      var spread = 0;
      for (var j = 0; j < 16; j++) {
        var mx = x + world.rng.int(5) - 2;
        var mz = z + world.rng.int(5) - 2;
        var my = V.heightAt(world, mx, mz);
        var mid = V.getBlock(world, mx, my, mz);
        if (mid === ID.stone || mid === ID.dirt || mid === ID.cobblestone) {
          V.setBlock(world, mx, my, mz, ID.moss_block, 0);
          spread++;
        }
      }
      return spread > 0;
    }
    return false;
  };
  V.growHugeMushroom = function (world, x, y, z) {
    var trunkH = 4 + world.rng.int(3);
    if (y + trunkH + 1 >= WORLD_H) return false;
    var placements = [];
    for (var ty = y; ty < y + trunkH; ty++) {
      placements.push({ x: x, y: ty, z: z, id: ID.mushroom, meta: 1 });
    }
    for (var dx = -2; dx <= 2; dx++) {
      for (var dz = -2; dz <= 2; dz++) {
        if (Math.abs(dx) === 2 && Math.abs(dz) === 2) continue;
        placements.push({ x: x + dx, y: y + trunkH, z: z + dz, id: ID.mushroom, meta: 2 });
      }
    }
    placements.push({ x: x, y: y + trunkH + 1, z: z, id: ID.mushroom, meta: 2 });
    placements = placements.filter(function (p) {
      var cur = V.getBlock(world, p.x, p.y, p.z);
      return cur === ID.air || cur === ID.mushroom || cur === ID.tall_grass;
    });
    V.setBlocks(world, placements);
    return true;
  };

  /* ================= 農作物與植物成長 ================= */
  V.cropGrowthChance = function (world, x, y, z) {
    var light = V.effectiveLight(world, x, y, z);
    if (light < 9) return 0;
    var below = V.getBlock(world, x, y - 1, z);
    if (below !== ID.farmland) return 0;
    var hydration = V.getMeta(world, x, y - 1, z) & 7;
    var points = hydration > 0 ? 4 : 2;
    /* 同種作物成排種植會減速(輪作鼓勵) */
    var sameRow = 0;
    var neighbors = 0;
    for (var dx = -1; dx <= 1; dx++) {
      for (var dz = -1; dz <= 1; dz++) {
        if (!dx && !dz) continue;
        if (V.getBlock(world, x + dx, y, z + dz) === ID.wheat_crop) {
          neighbors++;
          if (dx === 0 || dz === 0) sameRow++;
        }
      }
    }
    points += Math.min(3, neighbors * 0.25);
    if (sameRow >= 2) points *= 0.5;
    return 1 / (Math.floor(25 / points) + 1);
  };
  V.growCrop = function (world, x, y, z, force) {
    if (V.getBlock(world, x, y, z) !== ID.wheat_crop) return false;
    var stage = V.getMeta(world, x, y, z) & 7;
    if (stage >= 7) return false;
    if (!force && !world.rng.chance(V.cropGrowthChance(world, x, y, z))) {
      return false;
    }
    V.setMeta(world, x, y, z, stage + 1);
    if (stage + 1 >= 7) {
      emitEvent(world, { type: 'cropMature', x: x, y: y, z: z });
    }
    return true;
  };
  V.harvestCrop = function (world, x, y, z) {
    if (V.getBlock(world, x, y, z) !== ID.wheat_crop) return null;
    var stage = V.getMeta(world, x, y, z) & 7;
    var result = V.breakBlock(world, x, y, z);
    if (stage >= 7) world.stats.cropsHarvested++;
    return result;
  };
  /* 柱狀植物:甘蔗/仙人掌/竹子/海帶向上生長 */
  V.growColumnPlant = function (world, x, y, z) {
    var id = V.getBlock(world, x, y, z);
    var maxH = id === ID.bamboo ? 16 : (id === ID.kelp ? 24 : 3);
    if (id !== ID.sugar_cane && id !== ID.cactus && id !== ID.bamboo &&
        id !== ID.kelp) return false;
    /* 找到柱頂與柱高 */
    var top = y;
    while (V.getBlock(world, x, top + 1, z) === id) top++;
    var base = y;
    while (V.getBlock(world, x, base - 1, z) === id) base--;
    if (top - base + 1 >= maxH) return false;
    var aboveId = V.getBlock(world, x, top + 1, z);
    if (id === ID.kelp) {
      if (aboveId !== ID.water) return false;
    } else if (aboveId !== ID.air) {
      return false;
    }
    if (id === ID.cactus) {
      /* 仙人掌旁邊不可有實心方塊 */
      for (var i = 0; i < DIRS4.length; i++) {
        if (V.isSolidId(V.getBlock(world, x + DIRS4[i][0], top + 1, z + DIRS4[i][2]))) {
          return false;
        }
      }
    }
    var age = V.getMeta(world, x, top, z) & 15;
    if (age < 15 && id !== ID.bamboo) {
      V.setMeta(world, x, top, z, age + 1);
      return true;
    }
    V.setBlock(world, x, top + 1, z, id, 0);
    return true;
  };
  /* 耕地濕潤/乾燥 */
  V.updateFarmland = function (world, x, y, z) {
    if (V.getBlock(world, x, y, z) !== ID.farmland) return false;
    var meta = V.getMeta(world, x, y, z) & 7;
    var nearWater = false;
    outer:
    for (var dx = -4; dx <= 4; dx++) {
      for (var dz = -4; dz <= 4; dz++) {
        for (var dy = 0; dy <= 1; dy++) {
          if (V.getBlock(world, x + dx, y + dy, z + dz) === ID.water) {
            nearWater = true;
            break outer;
          }
        }
      }
    }
    if (world.weather === 'rain' || world.weather === 'thunder') nearWater = true;
    if (nearWater) {
      if (meta !== 7) V.setMeta(world, x, y, z, 7);
      return true;
    }
    if (meta > 0) {
      V.setMeta(world, x, y, z, meta - 1);
    } else if (V.getBlock(world, x, y + 1, z) !== ID.wheat_crop) {
      /* 乾燥且無作物:退化泥土 */
      if (world.rng.chance(0.3)) V.setBlock(world, x, y, z, ID.dirt, 0);
    }
    return true;
  };
  V.tillSoil = function (world, x, y, z) {
    var id = V.getBlock(world, x, y, z);
    if (id !== ID.grass && id !== ID.dirt && id !== ID.coarse_dirt &&
        id !== ID.gravel_path) return false;
    if (V.getBlock(world, x, y + 1, z) !== ID.air) return false;
    V.setBlock(world, x, y, z, ID.farmland, 0);
    V.updateFarmland(world, x, y, z);
    emitEvent(world, { type: 'till', x: x, y: y, z: z, sound: 'till' });
    return true;
  };
  V.flattenPath = function (world, x, y, z) {
    var id = V.getBlock(world, x, y, z);
    if (id !== ID.grass && id !== ID.dirt && id !== ID.coarse_dirt &&
        id !== ID.podzol && id !== ID.mycelium) return false;
    if (V.getBlock(world, x, y + 1, z) !== ID.air) return false;
    V.setBlock(world, x, y, z, ID.gravel_path, 0);
    return true;
  };

  /* ================= 草/菌絲蔓延與枯萎 ================= */
  V.spreadGrassLike = function (world, x, y, z) {
    var id = V.getBlock(world, x, y, z);
    var spreadable = { 2: true, 79: true, 80: true, 119: true };
    if (!spreadable[id]) return false;
    var above = V.getBlock(world, x, y + 1, z);
    if (V.isOpaqueId(above) && V.isSolidId(above)) {
      /* 被遮蓋:枯萎回泥土 */
      V.setBlock(world, x, y, z, ID.dirt, 0);
      return true;
    }
    if (V.effectiveLight(world, x, y + 1, z) < 4) return false;
    for (var i = 0; i < 4; i++) {
      var nx = x + world.rng.int(3) - 1;
      var ny = y + world.rng.int(5) - 3;
      var nz = z + world.rng.int(3) - 1;
      var target = V.getBlock(world, nx, ny, nz);
      if (target !== ID.dirt && target !== ID.coarse_dirt) continue;
      var tAbove = V.getBlock(world, nx, ny + 1, nz);
      if (V.isOpaqueId(tAbove) && V.isSolidId(tAbove)) continue;
      if (V.effectiveLight(world, nx, ny + 1, nz) < 4) continue;
      V.setBlock(world, nx, ny, nz, id, 0);
      return true;
    }
    return false;
  };
  /* 樹葉凋零:距離原木 >4 格(經樹葉連通)則消失 */
  V.leavesDistanceToLog = function (world, x, y, z, maxDist) {
    maxDist = maxDist || 4;
    var visited = {};
    var queue = [[x, y, z, 0]];
    visited[blockKey(x, y, z)] = true;
    var head = 0;
    while (head < queue.length) {
      var node = queue[head++];
      if (node[3] > maxDist) continue;
      for (var i = 0; i < DIRS6.length; i++) {
        var nx = node[0] + DIRS6[i][0];
        var ny = node[1] + DIRS6[i][1];
        var nz = node[2] + DIRS6[i][2];
        var key = blockKey(nx, ny, nz);
        if (visited[key]) continue;
        visited[key] = true;
        var id = V.getBlock(world, nx, ny, nz);
        if (V.isLogId(id)) return node[3] + 1;
        if (V.isLeavesId(id) && node[3] + 1 <= maxDist) {
          queue.push([nx, ny, nz, node[3] + 1]);
        }
      }
    }
    return Infinity;
  };
  V.decayLeaves = function (world, x, y, z) {
    var id = V.getBlock(world, x, y, z);
    if (!V.isLeavesId(id)) return false;
    var meta = V.getMeta(world, x, y, z);
    if (meta & 8) return false; /* 玩家放置的樹葉不凋零 */
    if (V.leavesDistanceToLog(world, x, y, z, 4) <= 4) return false;
    V.setBlock(world, x, y, z, ID.air, 0);
    if (world.mode !== 'creative') {
      V.defaultDrops(world, id, meta).forEach(function (d) {
        if (d.count > 0) V.spawnItem(world, x + 0.5, y + 0.5, z + 0.5, d.id, d.count, d.meta || 0);
      });
    }
    emitEvent(world, { type: 'particle', particle: 'leaf', x: x, y: y, z: z });
    return true;
  };

  /* ================= 冰雪 ================= */
  V.meltIce = function (world, x, y, z) {
    var id = V.getBlock(world, x, y, z);
    if (id !== ID.ice && id !== ID.snow) return false;
    var biome = V.biomeAt(world, x, z);
    var light = V.getBlockLight(world, x, y, z);
    var temp = (V.biomeInfo(biome).temp !== undefined) ? V.biomeInfo(biome).temp : 0.8;
    if (light <= 11 && temp < 0.15) return false;
    if (id === ID.snow) {
      var layers = V.getMeta(world, x, y, z) & 7;
      if (layers > 0) V.setMeta(world, x, y, z, layers - 1);
      else V.setBlock(world, x, y, z, ID.air, 0);
    } else {
      V.setBlock(world, x, y, z, ID.water, 0);
    }
    emitEvent(world, { type: 'particle', particle: 'drip', x: x, y: y, z: z });
    return true;
  };
  V.freezeWater = function (world, x, y, z) {
    if (V.getBlock(world, x, y, z) !== ID.water) return false;
    if ((V.getMeta(world, x, y, z) & 7) !== 0) return false;
    var biome = V.biomeAt(world, x, z);
    if (!V.isSnowBiome(biome)) return false;
    if (!V.canSeeSky(world, x, y, z)) return false;
    if (V.effectiveLight(world, x, y, z) > 12) return false;
    V.setBlock(world, x, y, z, ID.ice, 0);
    return true;
  };
  V.accumulateSnow = function (world, x, y, z) {
    if (world.weather !== 'rain' && world.weather !== 'thunder') return false;
    var biome = V.biomeAt(world, x, z);
    if (!V.isSnowBiome(biome)) return false;
    var top = V.heightAt(world, x, z);
    if (!V.canSeeSky(world, x, top, z)) return false;
    var surface = V.getBlock(world, x, top, z);
    var above = V.getBlock(world, x, top + 1, z);
    if (above === ID.snow) {
      var layers = V.getMeta(world, x, top + 1, z) & 7;
      if (layers < 7 && world.rng.chance(0.3)) {
        V.setMeta(world, x, top + 1, z, layers + 1);
        return true;
      }
      return false;
    }
    if (above === ID.air && V.isSolidId(surface) && surface !== ID.ice) {
      V.setBlock(world, x, top + 1, z, ID.snow, 0);
      return true;
    }
    if (surface === ID.water) return V.freezeWater(world, x, top, z);
    return false;
  };
  /* 雨是否淋到此格(天氣/燃燒/作物判斷) */
  V.isRainingAt = function (world, x, y, z) {
    if (world.weather === 'clear') return false;
    var biome = V.biomeAt(world, x, z);
    if (V.isDryBiome(biome) || V.isSnowBiome(biome)) return false;
    return V.canSeeSky(world, x, y, z);
  };
  V.isSnowingAt = function (world, x, y, z) {
    if (world.weather === 'clear') return false;
    return V.isSnowBiome(V.biomeAt(world, x, z)) && V.canSeeSky(world, x, y, z);
  };

  /* ================= 火焰 =================
   * 方塊 id 表沒有火焰方塊,以 world.burning Map 記錄燃燒中的方塊,
   * 渲染層讀取此 Map 畫火焰粒子;燒盡後方塊消失並可能蔓延。
   */
  V.igniteBlock = function (world, x, y, z, durationTicks) {
    var id = V.getBlock(world, x, y, z);
    if (!V.isFlammableId(id)) return false;
    if (V.isRainingAt(world, x, y, z)) return false;
    var key = blockKey(x, y, z);
    if (world.burning.has(key)) return false;
    world.burning.set(key, {
      x: x, y: y, z: z,
      ticksLeft: durationTicks || (60 + world.rng.int(120)),
      age: 0
    });
    emitEvent(world, { type: 'ignite', x: x, y: y, z: z, sound: 'fire' });
    return true;
  };
  V.extinguishBlock = function (world, x, y, z) {
    return world.burning.delete(blockKey(x, y, z));
  };
  V.isBurning = function (world, x, y, z) {
    return world.burning.has(blockKey(Math.floor(x), Math.floor(y), Math.floor(z)));
  };
  function tickFire(world, dtTicks) {
    if (!world.gameRules.doFireTick) return;
    var toRemove = [];
    world.burning.forEach(function (fire, key) {
      fire.age += dtTicks;
      fire.ticksLeft -= dtTicks;
      var id = V.getBlock(world, fire.x, fire.y, fire.z);
      if (!V.isFlammableId(id)) {
        toRemove.push(key);
        return;
      }
      if (V.isRainingAt(world, fire.x, fire.y, fire.z) && world.rng.chance(0.4)) {
        toRemove.push(key);
        emitEvent(world, { type: 'particle', particle: 'steam', x: fire.x, y: fire.y, z: fire.z });
        return;
      }
      /* 蔓延到鄰近可燃方塊 */
      for (var i = 0; i < DIRS6.length; i++) {
        var nx = fire.x + DIRS6[i][0];
        var ny = fire.y + DIRS6[i][1];
        var nz = fire.z + DIRS6[i][2];
        var nid = V.getBlock(world, nx, ny, nz);
        if (nid === ID.tnt && world.rng.chance(0.1)) {
          V.primeTnt(world, nx, ny, nz);
        } else if (V.isFlammableId(nid) && world.rng.chance(0.04)) {
          V.igniteBlock(world, nx, ny, nz);
        }
      }
      /* 向上蔓延機率較高 */
      var aboveId = V.getBlock(world, fire.x, fire.y + 1, fire.z);
      if (V.isFlammableId(aboveId) && world.rng.chance(0.08)) {
        V.igniteBlock(world, fire.x, fire.y + 1, fire.z);
      }
      if (world.rng.chance(0.5)) {
        emitEvent(world, {
          type: 'particle', particle: 'flame',
          x: fire.x + world.rng.next(), y: fire.y + world.rng.next(),
          z: fire.z + world.rng.next()
        });
      }
      if (fire.ticksLeft <= 0) {
        toRemove.push(key);
        V.setBlock(world, fire.x, fire.y, fire.z, ID.air, 0);
        emitEvent(world, { type: 'burnedOut', x: fire.x, y: fire.y, z: fire.z, id: id });
      }
    });
    toRemove.forEach(function (key) { world.burning.delete(key); });
    /* 熔岩隨機點燃附近可燃物(由隨機刻觸發,此處只處理已燃燒者) */
  }
  V.tickFire = tickFire;
  V.lavaIgniteCheck = function (world, x, y, z) {
    if (V.getBlock(world, x, y, z) !== ID.lava) return false;
    for (var i = 0; i < 3; i++) {
      var nx = x + world.rng.int(3) - 1;
      var ny = y + world.rng.int(3);
      var nz = z + world.rng.int(3) - 1;
      if (V.isFlammableId(V.getBlock(world, nx, ny, nz))) {
        return V.igniteBlock(world, nx, ny, nz);
      }
    }
    return false;
  };

  /* 營火:煙霧粒子 + 烹飪 + 點燃上方 */
  function tickCampfire(world, x, y, z, dtTicks) {
    var meta = V.getMeta(world, x, y, z);
    if (meta & 8) return; /* 熄滅狀態 */
    if (world.rng.chance(0.6)) {
      emitEvent(world, {
        type: 'particle', particle: 'campfire_smoke',
        x: x + 0.5, y: y + 1, z: z + 0.5,
        signal: V.getBlock(world, x, y - 1, z) === ID.hay_bale
      });
    }
    if (V.isRainingAt(world, x, y, z) && world.rng.chance(0.02)) {
      V.setMeta(world, x, y, z, meta | 8);
      emitEvent(world, { type: 'campfireOut', x: x, y: y, z: z, sound: 'fizz' });
      return;
    }
    var be = V.getBlockEntity(world, x, y, z);
    if (be && be.cooking) {
      for (var i = 0; i < be.cooking.length; i++) {
        if (!be.cooking[i]) continue;
        be.cookTimes[i] += dtTicks;
        if (be.cookTimes[i] >= 600) {
          var cooked = be.cooking[i];
          be.cooking[i] = null;
          be.cookTimes[i] = 0;
          V.spawnItem(world, x + 0.5, y + 1, z + 0.5, cooked.id, cooked.count || 1, cooked.meta || 0);
          emitEvent(world, { type: 'campfireCooked', x: x, y: y, z: z });
        }
      }
    }
  }

  /* ================= 隨機刻 ================= */
  V.randomTickBlock = function (world, x, y, z) {
    var id = V.getBlock(world, x, y, z);
    if (!id) return false;
    world.stats.randomTicks++;
    switch (id) {
      case ID.grass:
      case ID.podzol:
      case ID.mycelium:
      case ID.moss_block:
        return V.spreadGrassLike(world, x, y, z);
      case ID.leaves:
      case ID.azalea_leaves:
      case ID.cherry_leaves:
        return world.rng.chance(0.25) ? V.decayLeaves(world, x, y, z) : false;
      case ID.wheat_crop:
        return V.growCrop(world, x, y, z, false);
      case ID.farmland:
        return V.updateFarmland(world, x, y, z);
      case ID.sapling:
        if (V.effectiveLight(world, x, y, z) >= 9 && world.rng.chance(0.07)) {
          var meta = V.getMeta(world, x, y, z);
          if (meta & 8) return V.growSapling(world, x, y, z);
          V.setMeta(world, x, y, z, meta | 8);
          return true;
        }
        return false;
      case ID.sugar_cane:
      case ID.cactus:
      case ID.bamboo:
      case ID.kelp:
        return world.rng.chance(0.1) ? V.growColumnPlant(world, x, y, z) : false;
      case ID.ice:
      case ID.snow:
        return world.rng.chance(0.2) ? V.meltIce(world, x, y, z) : false;
      case ID.water:
        return V.freezeWater(world, x, y, z);
      case ID.lava:
        return V.lavaIgniteCheck(world, x, y, z);
      case ID.campfire:
        tickCampfire(world, x, y, z, 20);
        return true;
      case ID.mushroom:
        /* 蘑菇在暗處蔓延 */
        if (V.effectiveLight(world, x, y, z) < 13 && world.rng.chance(0.02)) {
          var mx = x + world.rng.int(3) - 1;
          var my = y + world.rng.int(3) - 1;
          var mz = z + world.rng.int(3) - 1;
          if (V.getBlock(world, mx, my, mz) === ID.air &&
              V.hasSupport(world, mx, my, mz) === false) {
            /* hasSupport 對空氣恆真,改檢查下方 */
          }
          if (V.getBlock(world, mx, my, mz) === ID.air &&
              isSoil(V.getBlock(world, mx, my - 1, mz))) {
            V.setBlock(world, mx, my, mz, ID.mushroom, 0);
            return true;
          }
        }
        return false;
      case ID.beehive: {
        var be = V.ensureBlockEntity(world, x, y, z);
        if (be && be.honey < 5 && world.rng.chance(0.05)) {
          be.honey++;
          return true;
        }
        return false;
      }
      case ID.composter: {
        var cbe = V.ensureBlockEntity(world, x, y, z);
        if (cbe && cbe.level >= 7 && world.rng.chance(0.1)) {
          cbe.level = 8; /* 可收穫骨粉 */
          return true;
        }
        return false;
      }
      case ID.sculk:
        if (world.rng.chance(0.01)) {
          emitEvent(world, { type: 'particle', particle: 'sculk', x: x, y: y, z: z });
          return true;
        }
        return false;
      case ID.crying_obsidian:
        if (world.rng.chance(0.05)) {
          emitEvent(world, { type: 'particle', particle: 'drip', x: x, y: y, z: z });
          return true;
        }
        return false;
      case ID.pumpkin:
      case ID.melon:
        return false; /* 瓜類由藤蔓模組處理,此處保留 */
      default:
        return false;
    }
  };

  function randomTickChunk(world, chunk, ticksPerChunk) {
    var baseX = chunk.cx * CHUNK;
    var baseZ = chunk.cz * CHUNK;
    for (var i = 0; i < ticksPerChunk; i++) {
      var lx = world.rng.int(CHUNK);
      var lz = world.rng.int(CHUNK);
      var y = world.rng.int(WORLD_H);
      var id = chunk.blocks[idx(lx, y, lz)];
      if (!id) continue;
      V.randomTickBlock(world, baseX + lx, y, baseZ + lz);
    }
    /* 地表天氣效果:積雪/結冰以柱為單位 */
    if (world.weather !== 'clear' && world.rng.chance(0.5)) {
      var sx = baseX + world.rng.int(CHUNK);
      var sz = baseZ + world.rng.int(CHUNK);
      V.accumulateSnow(world, sx, 0, sz);
    }
  }
  V.randomTickChunk = randomTickChunk;

  /* ================= 天氣與時間 ================= */
  V.setWeather = function (world, weather, durationTicks) {
    if (weather !== 'clear' && weather !== 'rain' && weather !== 'thunder') {
      return false;
    }
    var changed = world.weather !== weather;
    world.weather = weather;
    world.weatherTimer = durationTicks ||
      (weather === 'clear' ? 12000 + world.rng.int(18000)
                           : 6000 + world.rng.int(12000));
    if (changed) {
      emitEvent(world, {
        type: 'weatherChange', weather: weather,
        sound: weather === 'clear' ? null : 'rain'
      });
    }
    return true;
  };
  function tickWeather(world, dtTicks) {
    if (!world.gameRules.doWeatherCycle) return;
    world.weatherTimer -= dtTicks;
    if (world.weatherTimer <= 0) {
      var r = world.rng.next();
      if (world.weather === 'clear') {
        V.setWeather(world, r < 0.75 ? 'rain' : 'thunder');
      } else if (world.weather === 'rain') {
        V.setWeather(world, r < 0.3 ? 'thunder' : 'clear');
      } else {
        V.setWeather(world, 'clear');
      }
    }
    /* 雷暴隨機落雷 */
    if (world.weather === 'thunder' && world.chunks.size &&
        world.rng.chance(0.002 * dtTicks)) {
      var chunks = Array.from(world.chunks.values());
      var chunk = chunks[world.rng.int(chunks.length)];
      var x = chunk.cx * CHUNK + world.rng.int(CHUNK);
      var z = chunk.cz * CHUNK + world.rng.int(CHUNK);
      V.strikeLightning(world, x, z);
    }
    if (world.weather !== 'clear' && world.rng.chance(0.3)) {
      emitEvent(world, { type: 'weatherParticles', weather: world.weather });
    }
  }
  V.strikeLightning = function (world, x, z) {
    V.ensureChunk(world, V.chunkCoord(x), V.chunkCoord(z));
    var y = V.heightAt(world, x, z);
    world.stats.lightningStrikes++;
    emitEvent(world, {
      type: 'lightning', x: x, y: y, z: z, sound: 'thunder', particle: 'lightning'
    });
    /* 點燃落點附近可燃物 */
    for (var dx = -1; dx <= 1; dx++) {
      for (var dz = -1; dz <= 1; dz++) {
        var id = V.getBlock(world, x + dx, y, z + dz);
        if (V.isFlammableId(id)) V.igniteBlock(world, x + dx, y, z + dz);
        var above = V.getBlock(world, x + dx, y + 1, z + dz);
        if (V.isFlammableId(above)) V.igniteBlock(world, x + dx, y + 1, z + dz);
      }
    }
    /* 傷害附近實體 */
    world.entities.forEach(function (e) {
      if (e.dead || typeof e.health !== 'number') return;
      var ddx = e.x - (x + 0.5), ddz = e.z - (z + 0.5);
      if (ddx * ddx + ddz * ddz < 9 && Math.abs(e.y - y) < 4) {
        V.damageEntity(world, e, 5, 'lightning');
      }
    });
    return { x: x, y: y, z: z };
  };
  V.setTime = function (world, ticks) {
    world.time = ((Math.floor(ticks) % V.TICKS_PER_DAY) + V.TICKS_PER_DAY) % V.TICKS_PER_DAY;
    emitEvent(world, { type: 'timeChange', time: world.time });
    return world.time;
  };
  V.addTime = function (world, ticks) {
    var total = world.time + ticks;
    var days = Math.floor(total / V.TICKS_PER_DAY);
    if (days !== 0) world.day += days;
    world.time = ((total % V.TICKS_PER_DAY) + V.TICKS_PER_DAY) % V.TICKS_PER_DAY;
    return world.time;
  };
  /* 睡覺跳到清晨 */
  V.sleepUntilMorning = function (world) {
    if (!V.isNight(world) && world.weather === 'clear') return false;
    world.day++;
    world.time = 0;
    if (world.weather !== 'clear') V.setWeather(world, 'clear');
    emitEvent(world, { type: 'sleep', day: world.day });
    return true;
  };

  /* ================= 世界刻 ================= */
  function processScheduled(world) {
    var processed = 0;
    while (world.scheduledTicks.length &&
           world.scheduledTicks[0].due <= world.playTicks) {
      var entry = world.scheduledTicks.shift();
      world._scheduledSet.delete(entry.key);
      processed++;
      if (entry.kind === 'fluid') {
        V.tickFluid(world, entry.x, entry.y, entry.z);
      } else if (entry.kind === 'gravity') {
        V.startFalling(world, entry.x, entry.y, entry.z);
      } else if (entry.kind === 'button') {
        V.tickButton(world, entry.x, entry.y, entry.z);
      } else if (entry.kind === 'redstone') {
        if (typeof V.updateRedstoneAt === 'function') {
          try { V.updateRedstoneAt(world, entry.x, entry.y, entry.z); }
          catch (e) { /* 忽略 */ }
        }
      } else {
        V.processBlockUpdate(world, entry.x, entry.y, entry.z);
      }
      if (processed > 4096) break; /* 防爆:單刻上限 */
    }
    return processed;
  }
  V.processScheduled = processScheduled;

  function tickBlockEntities(world, dtTicks) {
    world.blockEntities.forEach(function (be, key) {
      var id = V.getBlock(world, be.x, be.y, be.z);
      if (!BLOCK_ENTITY_IDS[id]) {
        world.blockEntities.delete(key);
        return;
      }
      if (id === ID.furnace && typeof V.tickFurnaceEntity === 'function') {
        try { V.tickFurnaceEntity(world, be, dtTicks); } catch (e) { /* craft 模組自理 */ }
      }
      if (id === ID.campfire) tickCampfire(world, be.x, be.y, be.z, dtTicks);
      if (id === ID.beehive && be.bees > 0 && world.rng.chance(0.01)) {
        emitEvent(world, { type: 'particle', particle: 'bee', x: be.x, y: be.y, z: be.z });
      }
    });
  }

  V.tickWorld = function (world, dtSeconds) {
    if (!world || !(dtSeconds > 0)) return 0;
    /* 單幀上限 1 秒,避免切換分頁回來時世界快轉爆炸 */
    dtSeconds = Math.min(dtSeconds, 1);
    world._tickAccum += dtSeconds * V.TICKS_PER_SECOND;
    var wholeTicks = Math.floor(world._tickAccum);
    world._tickAccum -= wholeTicks;
    if (wholeTicks <= 0) {
      /* 不足一刻:仍處理鄰居更新,讓互動即時反應 */
      processUpdateQueue(world, 256);
      return 0;
    }
    for (var t = 0; t < wholeTicks; t++) {
      world.playTicks++;
      world.stats.ticks++;
      if (world.gameRules.doDaylightCycle) {
        var prevTime = world.time;
        world.time += 1;
        if (world.time >= V.TICKS_PER_DAY) {
          world.time -= V.TICKS_PER_DAY;
          world.day++;
          emitEvent(world, { type: 'newDay', day: world.day });
        }
        if (prevTime < 13000 && world.time >= 13000) {
          emitEvent(world, { type: 'nightfall', day: world.day });
        }
        if (prevTime < 23000 && world.time >= 23000) {
          emitEvent(world, { type: 'dawn', day: world.day });
        }
      }
      tickWeather(world, 1);
      processScheduled(world);
      processUpdateQueue(world, 1024);
      /* 隨機刻:每區塊每刻 randomTickSpeed 次嘗試(上限保護效能) */
      var speed = world.gameRules.randomTickSpeed || 0;
      if (speed > 0 && world.chunks.size) {
        var budget = Math.min(world.chunks.size, 256);
        var count = 0;
        world.chunks.forEach(function (chunk) {
          if (count++ >= budget) return;
          randomTickChunk(world, chunk, speed * 3);
        });
      }
      tickFire(world, 1);
      tickBlockEntities(world, 1);
      /* 實體 */
      for (var i = world.entities.length - 1; i >= 0; i--) {
        var e = world.entities[i];
        if (e.dead) continue;
        tickWorldEntity(world, e, 1);
      }
      /* 清理死亡實體 */
      if (world.entities.some(function (e2) { return e2.dead; })) {
        world.entities = world.entities.filter(function (e3) { return !e3.dead; });
      }
      /* 紅石/生物模組掛鉤 */
      if (typeof V.tickRedstone === 'function') {
        try { V.tickRedstone(world, 1); } catch (err) { /* 忽略 */ }
      }
      if (typeof V.tickMobs === 'function') {
        try { V.tickMobs(world, 1 / V.TICKS_PER_SECOND); } catch (err) { /* 忽略 */ }
      }
    }
    return wholeTicks;
  };
  /* 直接推進 N 個遊戲刻(測試/快轉用) */
  V.tickWorldTicks = function (world, ticks) {
    var done = 0;
    while (done < ticks) {
      var step = Math.min(20, ticks - done);
      done += V.tickWorld(world, step / V.TICKS_PER_SECOND);
    }
    return done;
  };

  /* ================= 序列化:RLE + Base64 ================= */
  /* RLE 格式:[count, value, count, value, ...],count 上限 65535 */
  V.rleEncode = function (data) {
    var out = [];
    if (!data || !data.length) return out;
    var runValue = data[0];
    var runCount = 1;
    for (var i = 1; i < data.length; i++) {
      if (data[i] === runValue && runCount < 65535) {
        runCount++;
      } else {
        out.push(runCount, runValue);
        runValue = data[i];
        runCount = 1;
      }
    }
    out.push(runCount, runValue);
    return out;
  };
  V.rleDecode = function (encoded, expectedLength) {
    var total = 0;
    for (var i = 0; i + 1 < encoded.length; i += 2) total += encoded[i];
    var out = new Uint8Array(expectedLength || total);
    var pos = 0;
    for (var j = 0; j + 1 < encoded.length; j += 2) {
      var count = encoded[j];
      var value = encoded[j + 1] & 0xff;
      for (var k = 0; k < count && pos < out.length; k++) {
        out[pos++] = value;
      }
    }
    return out;
  };
  /* RLE 陣列打包成位元組:count 以 varint 表示 */
  function rleToBytes(encoded) {
    var bytes = [];
    for (var i = 0; i + 1 < encoded.length; i += 2) {
      var count = encoded[i];
      var value = encoded[i + 1] & 0xff;
      var c = count;
      do {
        var byte = c & 0x7f;
        c >>= 7;
        if (c > 0) byte |= 0x80;
        bytes.push(byte);
      } while (c > 0);
      bytes.push(value);
    }
    return new Uint8Array(bytes);
  }
  function bytesToRle(bytes) {
    var out = [];
    var i = 0;
    while (i < bytes.length) {
      var count = 0;
      var shift = 0;
      while (i < bytes.length) {
        var byte = bytes[i++];
        count |= (byte & 0x7f) << shift;
        shift += 7;
        if (!(byte & 0x80)) break;
      }
      if (i >= bytes.length) break;
      out.push(count, bytes[i++]);
    }
    return out;
  }
  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var B64_REVERSE = {};
  for (var bi = 0; bi < B64.length; bi++) B64_REVERSE[B64[bi]] = bi;
  V.bytesToBase64 = function (bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var a = bytes[i];
      var b = i + 1 < bytes.length ? bytes[i + 1] : 0;
      var c = i + 2 < bytes.length ? bytes[i + 2] : 0;
      out += B64[a >> 2];
      out += B64[((a & 3) << 4) | (b >> 4)];
      out += i + 1 < bytes.length ? B64[((b & 15) << 2) | (c >> 6)] : '=';
      out += i + 2 < bytes.length ? B64[c & 63] : '=';
    }
    return out;
  };
  V.base64ToBytes = function (str) {
    var clean = String(str).replace(/[^A-Za-z0-9+/=]/g, '');
    var bytes = [];
    for (var i = 0; i < clean.length; i += 4) {
      var a = B64_REVERSE[clean[i]] || 0;
      var b = B64_REVERSE[clean[i + 1]] || 0;
      var c = clean[i + 2] === '=' ? 0 : (B64_REVERSE[clean[i + 2]] || 0);
      var d = clean[i + 3] === '=' ? 0 : (B64_REVERSE[clean[i + 3]] || 0);
      bytes.push((a << 2) | (b >> 4));
      if (clean[i + 2] !== '=') bytes.push(((b & 15) << 4) | (c >> 2));
      if (clean[i + 3] !== '=') bytes.push(((c & 3) << 6) | d);
    }
    return new Uint8Array(bytes);
  };
  function encodeArrayCompact(data) {
    return 'rle64:' + V.bytesToBase64(rleToBytes(V.rleEncode(data)));
  }
  function decodeArrayCompact(encoded, expectedLength) {
    if (!encoded) return new Uint8Array(expectedLength);
    if (Array.isArray(encoded)) {
      /* 相容舊格式:純 RLE 陣列或原始陣列 */
      if (encoded.length === expectedLength) return Uint8Array.from(encoded);
      return V.rleDecode(encoded, expectedLength);
    }
    var str = String(encoded);
    if (str.indexOf('rle64:') === 0) {
      return V.rleDecode(bytesToRle(V.base64ToBytes(str.slice(6))), expectedLength);
    }
    if (str.indexOf('b64:') === 0) {
      var raw = V.base64ToBytes(str.slice(4));
      var out = new Uint8Array(expectedLength);
      out.set(raw.subarray(0, Math.min(expectedLength, raw.length)));
      return out;
    }
    return new Uint8Array(expectedLength);
  }
  V.encodeChunkData = encodeArrayCompact;
  V.decodeChunkData = decodeArrayCompact;

  function serializeEntity(e) {
    var out = {};
    Object.keys(e).forEach(function (k) {
      var v = e[k];
      if (typeof v === 'function' || v === undefined) return;
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        try { out[k] = JSON.parse(JSON.stringify(v)); } catch (err) { /* 跳過 */ }
      } else {
        out[k] = v;
      }
    });
    return out;
  }

  V.serializeWorld = function (world, opts) {
    opts = opts || {};
    var chunks = {};
    world.chunks.forEach(function (chunk, key) {
      if (opts.onlyModified && !chunk.modified) return;
      chunks[key] = {
        b: encodeArrayCompact(chunk.blocks),
        m: encodeArrayCompact(chunk.meta),
        biomes: chunk.biomes.slice()
      };
    });
    var blockEntities = {};
    world.blockEntities.forEach(function (be, key) {
      blockEntities[key] = serializeEntity(be);
    });
    var data = {
      version: V.SAVE_VERSION,
      seed: world.seed,
      name: world.name,
      mode: world.mode,
      difficulty: world.difficulty,
      time: world.time,
      day: world.day,
      weather: world.weather,
      weatherTimer: world.weatherTimer,
      playTicks: world.playTicks,
      rngState: world.rng.state,
      spawn: world.spawn,
      gameRules: Object.assign({}, world.gameRules),
      stats: Object.assign({}, world.stats),
      chunks: chunks,
      blockEntities: blockEntities,
      entities: world.entities.filter(function (e) { return !e.dead; })
        .map(serializeEntity),
      savedAt: new Date().toISOString()
    };
    if (world.player) {
      try { data.player = JSON.parse(JSON.stringify(world.player)); }
      catch (e) { /* 玩家資料不可序列化時跳過 */ }
    }
    if (opts.player) data.player = opts.player;
    return data;
  };

  V.deserializeWorld = function (data) {
    if (!data || typeof data !== 'object') {
      throw new Error('存檔格式錯誤:不是物件');
    }
    if (data.version !== undefined && data.version > V.SAVE_VERSION) {
      throw new Error('存檔版本 ' + data.version + ' 比目前支援的 ' +
        V.SAVE_VERSION + ' 新,無法載入');
    }
    var world = V.createWorld({
      seed: data.seed,
      name: data.name,
      mode: data.mode,
      difficulty: data.difficulty,
      time: data.time,
      day: data.day,
      weather: data.weather,
      gameRules: data.gameRules,
      spawn: data.spawn,
      player: data.player || null
    });
    if (typeof data.weatherTimer === 'number') world.weatherTimer = data.weatherTimer;
    if (typeof data.playTicks === 'number') world.playTicks = data.playTicks;
    if (typeof data.rngState === 'number') world.rng.state = data.rngState;
    if (data.stats) Object.assign(world.stats, data.stats);
    var chunkData = data.chunks || {};
    Object.keys(chunkData).forEach(function (key) {
      var parts = key.split(',');
      var cx = parseInt(parts[0], 10) || 0;
      var cz = parseInt(parts[1], 10) || 0;
      var saved = chunkData[key] || {};
      var chunk = emptyChunk(cx, cz);
      chunk.blocks = decodeArrayCompact(saved.b, CHUNK_VOL);
      chunk.meta = decodeArrayCompact(saved.m, CHUNK_VOL);
      if (Array.isArray(saved.biomes) && saved.biomes.length === CHUNK * CHUNK) {
        chunk.biomes = saved.biomes.slice();
      }
      chunk.generated = true;
      chunk.modified = true; /* 存檔中的區塊視為已修改,避免被 onlyModified 漏掉 */
      chunk.dirty = true;
      chunk.meshDirty = true;
      recomputeHeightmap(chunk);
      world.chunks.set(key, chunk);
    });
    /* 全部區塊就位後再算光,跨區塊光照才正確 */
    world.chunks.forEach(function (chunk) {
      V.computeChunkLight(world, chunk);
    });
    var beData = data.blockEntities || {};
    Object.keys(beData).forEach(function (key) {
      world.blockEntities.set(key, beData[key]);
    });
    if (Array.isArray(data.entities)) {
      data.entities.forEach(function (e) {
        if (e && e.type) V.addEntity(world, e);
      });
    }
    /* 流體/重力方塊重新排程,讓世界活起來 */
    world.chunks.forEach(function (chunk) {
      for (var y = 0; y < WORLD_H; y++) {
        for (var lz = 0; lz < CHUNK; lz++) {
          for (var lx = 0; lx < CHUNK; lx++) {
            var id = chunk.blocks[idx(lx, y, lz)];
            if (V.isFluidId(id)) {
              V.scheduleBlockTick(world, chunk.cx * CHUNK + lx, y,
                chunk.cz * CHUNK + lz, V.fluidTickDelay(id), 'fluid');
            }
          }
        }
      }
    });
    return world;
  };

  /* KOS.fs 存讀檔(守衛:fs 不存在時回傳 false/null) */
  V.saveWorldToFs = function (world, path, opts) {
    if (!KOS.fs || typeof KOS.fs.write !== 'function') return false;
    try {
      var data = V.serializeWorld(world, opts || { onlyModified: true });
      var dir = path.slice(0, path.lastIndexOf('/'));
      if (dir && KOS.fs.mkdir) {
        try { KOS.fs.mkdir(dir, true); } catch (e) { /* 目錄可能已存在 */ }
      }
      KOS.fs.write(path, JSON.stringify(data));
      emitEvent(world, { type: 'worldSaved', path: path });
      return true;
    } catch (e) {
      return false;
    }
  };
  V.loadWorldFromFs = function (path) {
    if (!KOS.fs || typeof KOS.fs.read !== 'function') return null;
    try {
      var text = KOS.fs.read(path);
      if (!text) return null;
      return V.deserializeWorld(JSON.parse(text));
    } catch (e) {
      return null;
    }
  };
  V.worldSaveExists = function (path) {
    if (!KOS.fs || typeof KOS.fs.exists !== 'function') return false;
    try { return !!KOS.fs.exists(path); } catch (e) { return false; }
  };
  /* 存檔大小估計(位元組) */
  V.estimateSaveSize = function (world, opts) {
    return JSON.stringify(V.serializeWorld(world, opts)).length;
  };

  /* ================= 查詢 ================= */
  V.findBlocks = function (world, id, radius, center) {
    center = center || { x: 0, y: SEA, z: 0 };
    radius = radius || 16;
    var results = [];
    var x0 = Math.floor(center.x - radius), x1 = Math.ceil(center.x + radius);
    var y0 = Math.max(0, Math.floor(center.y - radius));
    var y1 = Math.min(WORLD_H - 1, Math.ceil(center.y + radius));
    var z0 = Math.floor(center.z - radius), z1 = Math.ceil(center.z + radius);
    for (var x = x0; x <= x1; x++) {
      for (var z = z0; z <= z1; z++) {
        if (!chunkAtBlock(world, x, z)) continue;
        for (var y = y0; y <= y1; y++) {
          if (V.getBlock(world, x, y, z) === id) {
            var dx = x - center.x, dy = y - center.y, dz = z - center.z;
            results.push({
              x: x, y: y, z: z, id: id,
              distance: Math.sqrt(dx * dx + dy * dy + dz * dz)
            });
          }
        }
      }
    }
    results.sort(function (a, b) { return a.distance - b.distance; });
    return results;
  };
  V.findNearestBlock = function (world, id, radius, center) {
    var found = V.findBlocks(world, id, radius, center);
    return found.length ? found[0] : null;
  };
  V.countBlocksInChunk = function (world, cx, cz, id) {
    var chunk = world.chunks.get(chunkKey(cx, cz));
    if (!chunk) return 0;
    var count = 0;
    if (id === undefined) {
      for (var i = 0; i < chunk.blocks.length; i++) {
        if (chunk.blocks[i]) count++;
      }
      return count;
    }
    for (var j = 0; j < chunk.blocks.length; j++) {
      if (chunk.blocks[j] === id) count++;
    }
    return count;
  };
  V.chunkBlockHistogram = function (world, cx, cz) {
    var chunk = world.chunks.get(chunkKey(cx, cz));
    var hist = {};
    if (!chunk) return hist;
    for (var i = 0; i < chunk.blocks.length; i++) {
      var id = chunk.blocks[i];
      hist[id] = (hist[id] || 0) + 1;
    }
    return hist;
  };
  V.worldStats = function (world) {
    var modified = 0;
    var totalBlocks = 0;
    world.chunks.forEach(function (chunk) {
      if (chunk.modified) modified++;
      for (var i = 0; i < chunk.blocks.length; i++) {
        if (chunk.blocks[i]) totalBlocks++;
      }
    });
    return {
      name: world.name,
      seed: world.seed,
      mode: world.mode,
      day: world.day,
      time: world.time,
      timeString: V.timeString(world),
      weather: world.weather,
      loadedChunks: world.chunks.size,
      modifiedChunks: modified,
      entities: world.entities.length,
      blockEntities: world.blockEntities.size,
      burningBlocks: world.burning.size,
      scheduledTicks: world.scheduledTicks.length,
      totalBlocks: totalBlocks,
      playTicks: world.playTicks,
      stats: Object.assign({}, world.stats)
    };
  };
  V.entitiesInRadius = function (world, x, y, z, radius, type) {
    var r2 = radius * radius;
    return world.entities.filter(function (e) {
      if (e.dead) return false;
      if (type && e.type !== type) return false;
      var dx = e.x - x, dy = e.y - y, dz = e.z - z;
      return dx * dx + dy * dy + dz * dz <= r2;
    });
  };
  V.nearestEntity = function (world, x, y, z, radius, type) {
    var list = V.entitiesInRadius(world, x, y, z, radius, type);
    var best = null;
    var bestDist = Infinity;
    list.forEach(function (e) {
      var dx = e.x - x, dy = e.y - y, dz = e.z - z;
      var d = dx * dx + dy * dy + dz * dz;
      if (d < bestDist) { bestDist = d; best = e; }
    });
    return best;
  };

  /* 出生點:優先 gen 模組,其次在原點附近找安全地表 */
  V.spawnPoint = function (world) {
    if (world.spawn) return world.spawn;
    if (genFindSpawn) {
      var tries = [
        function () { return genFindSpawn(world); },
        function () { return genFindSpawn(world.seedHash); },
        function () { return genFindSpawn(world.seed); }
      ];
      for (var i = 0; i < tries.length; i++) {
        try {
          var p = tries[i]();
          if (p && typeof p.x === 'number' && typeof p.z === 'number') {
            V.ensureAround(world, p.x, p.z, 32);
            var sy = (typeof p.y === 'number') ? p.y : V.heightAt(world, p.x, p.z) + 1;
            world.spawn = { x: Math.floor(p.x) + 0.5, y: sy, z: Math.floor(p.z) + 0.5 };
            return world.spawn;
          }
        } catch (e) { /* 換下一種簽名 */ }
      }
    }
    /* 螺旋搜尋安全出生地:地表非水/熔岩/仙人掌,上方兩格空氣 */
    V.ensureArea(world, 0, 0, 2);
    for (var r = 0; r < 128; r += 4) {
      for (var a = 0; a < 16; a++) {
        var x = Math.round(Math.cos(a / 16 * Math.PI * 2) * r);
        var z = Math.round(Math.sin(a / 16 * Math.PI * 2) * r);
        V.ensureChunk(world, V.chunkCoord(x), V.chunkCoord(z));
        var y = V.heightAt(world, x, z);
        var ground = V.getBlock(world, x, y, z);
        if (ground === ID.water || ground === ID.lava || ground === ID.cactus ||
            ground === ID.magma) continue;
        if (V.getBlock(world, x, y + 1, z) !== ID.air) continue;
        if (V.getBlock(world, x, y + 2, z) !== ID.air) continue;
        world.spawn = { x: x + 0.5, y: y + 1, z: z + 0.5 };
        return world.spawn;
      }
    }
    var fallbackY = V.heightAt(world, 0, 0) + 1;
    world.spawn = { x: 0.5, y: fallbackY, z: 0.5 };
    return world.spawn;
  };
  V.setSpawnPoint = function (world, x, y, z) {
    world.spawn = { x: x, y: y, z: z };
    emitEvent(world, { type: 'spawnSet', x: x, y: y, z: z });
    return world.spawn;
  };
  /* 床/重生錨是否可用 */
  V.isSafeSpawnAt = function (world, x, y, z) {
    var feet = V.getBlock(world, x, y, z);
    var head = V.getBlock(world, x, y + 1, z);
    var ground = V.getBlock(world, x, y - 1, z);
    return !V.isSolidId(feet) && !V.isSolidId(head) &&
      V.isSolidId(ground) && ground !== ID.magma && ground !== ID.cactus;
  };

  /* ================= 碰撞盒與射線 ================= */
  /* 回傳世界座標 AABB 陣列 [x0,y0,z0,x1,y1,z1] */
  V.collisionBoxes = function (world, x, y, z) {
    var id = V.getBlock(world, x, y, z);
    if (!id || !V.isSolidId(id)) return [];
    var meta = V.getMeta(world, x, y, z);
    switch (id) {
      case ID.slab:
        return (meta & 8)
          ? [[x, y + 0.5, z, x + 1, y + 1, z + 1]]
          : [[x, y, z, x + 1, y + 0.5, z + 1]];
      case ID.stairs:
        return [[x, y, z, x + 1, y + 0.5, z + 1],
                [x, y + 0.5, z, x + 1, y + 1, z + 0.5]];
      case ID.fence:
        return [[x + 0.375, y, z + 0.375, x + 0.625, y + 1.5, z + 0.625]];
      case ID.door:
        return [[x, y, z, x + 1, y + 1, z + 0.1875]];
      case ID.bed:
        return [[x, y, z, x + 1, y + 0.5625, z + 1]];
      case ID.cactus:
        return [[x + 0.0625, y, z + 0.0625, x + 0.9375, y + 1, z + 0.9375]];
      case ID.snow: {
        var layers = (meta & 7) + 1;
        return layers >= 8 ? [[x, y, z, x + 1, y + 1, z + 1]] : [];
      }
      case ID.farmland:
      case ID.gravel_path:
        return [[x, y, z, x + 1, y + 0.9375, z + 1]];
      case ID.soul_sand:
      case ID.mud:
        return [[x, y, z, x + 1, y + 0.875, z + 1]];
      case ID.chest:
      case ID.barrel:
        return [[x + 0.0625, y, z + 0.0625, x + 0.9375, y + 0.875, z + 0.9375]];
      case ID.campfire:
        return [[x, y, z, x + 1, y + 0.4375, z + 1]];
      case ID.lantern:
        return [[x + 0.3125, y, z + 0.3125, x + 0.6875, y + 0.625, z + 0.6875]];
      case ID.honey_block:
        return [[x + 0.0625, y, z + 0.0625, x + 0.9375, y + 0.9375, z + 0.9375]];
      case ID.composter:
        return [[x, y, z, x + 1, y + 1, z + 1]];
      default:
        return [[x, y, z, x + 1, y + 1, z + 1]];
    }
  };
  V.isBlockFullCube = function (id) {
    return V.isSolidId(id) && V.isOpaqueId(id) &&
      id !== ID.slab && id !== ID.stairs && id !== ID.fence;
  };
  /* 選取盒(準星框選用,含非實心方塊) */
  V.selectionBox = function (world, x, y, z) {
    var id = V.getBlock(world, x, y, z);
    if (!id) return null;
    if (id === ID.torch || id === ID.redstone_torch) {
      return [x + 0.4, y, z + 0.4, x + 0.6, y + 0.6, z + 0.6];
    }
    if (V.isPlantId(id)) {
      return [x + 0.1, y, z + 0.1, x + 0.9, y + 0.9, z + 0.9];
    }
    if (id === ID.redstone_wire || id === ID.pressure_plate || id === ID.rail) {
      return [x, y, z, x + 1, y + 0.125, z + 1];
    }
    if (V.isFluidId(id)) {
      return [x, y, z, x + 1, y + V.fluidHeight(V.getMeta(world, x, y, z)), z + 1];
    }
    var boxes = V.collisionBoxes(world, x, y, z);
    return boxes.length ? boxes[0] : [x, y, z, x + 1, y + 1, z + 1];
  };

  /* 體素射線行進(DDA):回傳命中方塊、面法線與距離 */
  V.raycastBlock = function (world, origin, dir, maxDist, opts) {
    opts = opts || {};
    var len = Math.sqrt(dir.x * dir.x + dir.y * dir.y + dir.z * dir.z);
    if (!len) return null;
    var dx = dir.x / len, dy = dir.y / len, dz = dir.z / len;
    maxDist = maxDist || 8;
    var x = Math.floor(origin.x);
    var y = Math.floor(origin.y);
    var z = Math.floor(origin.z);
    var stepX = dx > 0 ? 1 : -1;
    var stepY = dy > 0 ? 1 : -1;
    var stepZ = dz > 0 ? 1 : -1;
    var tDeltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity;
    var tDeltaY = dy !== 0 ? Math.abs(1 / dy) : Infinity;
    var tDeltaZ = dz !== 0 ? Math.abs(1 / dz) : Infinity;
    var tMaxX = dx !== 0
      ? ((dx > 0 ? x + 1 - origin.x : origin.x - x) * tDeltaX) : Infinity;
    var tMaxY = dy !== 0
      ? ((dy > 0 ? y + 1 - origin.y : origin.y - y) * tDeltaY) : Infinity;
    var tMaxZ = dz !== 0
      ? ((dz > 0 ? z + 1 - origin.z : origin.z - z) * tDeltaZ) : Infinity;
    var face = -1;
    var t = 0;
    for (var i = 0; i < 512; i++) {
      var id = V.getBlock(world, x, y, z);
      var hit = false;
      if (id) {
        if (V.isFluidId(id)) hit = !!opts.hitFluids;
        else if (opts.hitNonSolid) hit = true;
        else hit = V.isSolidId(id) || V.needsSupportId(id) || V.isPlantId(id);
      }
      if (hit && t <= maxDist) {
        return {
          x: x, y: y, z: z, id: id, meta: V.getMeta(world, x, y, z),
          face: face,
          normal: face >= 0 ? V.FACE_NORMALS[face] : [0, 0, 0],
          distance: t,
          point: {
            x: origin.x + dx * t,
            y: origin.y + dy * t,
            z: origin.z + dz * t
          }
        };
      }
      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        x += stepX;
        t = tMaxX;
        tMaxX += tDeltaX;
        face = stepX > 0 ? 4 : 5;
      } else if (tMaxY < tMaxZ) {
        y += stepY;
        t = tMaxY;
        tMaxY += tDeltaY;
        face = stepY > 0 ? 0 : 1;
      } else {
        z += stepZ;
        t = tMaxZ;
        tMaxZ += tDeltaZ;
        face = stepZ > 0 ? 2 : 3;
      }
      if (t > maxDist) return null;
    }
    return null;
  };
  /* 兩點之間是否有視線(生物 AI 用) */
  V.hasLineOfSight = function (world, a, b) {
    var dir = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
    var dist = Math.sqrt(dir.x * dir.x + dir.y * dir.y + dir.z * dir.z);
    if (dist < 0.001) return true;
    var hit = V.raycastBlock(world, a, dir, dist);
    return !hit || hit.distance >= dist - 0.5;
  };

  /* ================= 結構小工具(供 gen/player 使用) ================= */
  V.placeStructure = function (world, originX, originY, originZ, structure, rotation) {
    /* structure: [{dx,dy,dz,id,meta}] 或 {blocks:[...]} */
    var blocks = Array.isArray(structure) ? structure : (structure.blocks || []);
    var rot = ((rotation || 0) % 4 + 4) % 4;
    var placements = blocks.map(function (b) {
      var dx = b.dx || 0, dz = b.dz || 0;
      for (var i = 0; i < rot; i++) {
        var tmp = dx;
        dx = -dz;
        dz = tmp;
      }
      return {
        x: originX + dx, y: originY + (b.dy || 0), z: originZ + dz,
        id: b.id, meta: b.meta || 0
      };
    }).filter(function (p) { return p.y >= 0 && p.y < WORLD_H; });
    return V.setBlocks(world, placements);
  };
  V.copyRegion = function (world, x0, y0, z0, x1, y1, z1) {
    var blocks = [];
    for (var x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) {
      for (var y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) {
        for (var z = Math.min(z0, z1); z <= Math.max(z0, z1); z++) {
          var id = V.getBlock(world, x, y, z);
          if (id) {
            blocks.push({
              dx: x - x0, dy: y - y0, dz: z - z0,
              id: id, meta: V.getMeta(world, x, y, z)
            });
          }
        }
      }
    }
    return { blocks: blocks, size: {
      x: Math.abs(x1 - x0) + 1, y: Math.abs(y1 - y0) + 1, z: Math.abs(z1 - z0) + 1
    } };
  };
  V.clearRegion = function (world, x0, y0, z0, x1, y1, z1) {
    return V.fillBox(world, x0, y0, z0, x1, y1, z1, ID.air, 0);
  };
  /* 世界邊界/虛空檢查 */
  V.isInWorld = function (x, y, z) {
    return y >= 0 && y < WORLD_H && Math.abs(x) < 30000000 && Math.abs(z) < 30000000;
  };
  V.describeBlock = function (world, x, y, z) {
    var id = V.getBlock(world, x, y, z);
    var light = V.getLight(world, x, y, z);
    return {
      x: Math.floor(x), y: Math.floor(y), z: Math.floor(z),
      id: id,
      name: V.blockName(id),
      zh: V.blockZh(id),
      meta: V.getMeta(world, x, y, z),
      biome: V.biomeAt(world, x, z),
      biomeZh: V.biomeZh(V.biomeAt(world, x, z)),
      skyLight: light.sky,
      blockLight: light.block,
      solid: V.isSolidId(id),
      opaque: V.isOpaqueId(id)
    };
  };

  /* ================= 方塊材質與物理係數(供 physics/render) ================= */
  var MATERIAL = {};
  function setMaterial(ids, mat) {
    ids.forEach(function (id) { MATERIAL[id] = mat; });
  }
  setMaterial([ID.stone, ID.cobblestone, ID.brick, ID.stone_brick, ID.obsidian,
    ID.bedrock, ID.deepslate, ID.blackstone, ID.basalt, ID.granite, ID.diorite,
    ID.andesite, ID.sandstone, ID.terracotta, ID.concrete, ID.prismarine,
    ID.mossy_cobble, ID.cracked_stone_brick, ID.chiseled_stone, ID.quartz_block,
    ID.iron_block, ID.gold_block, ID.diamond_block, ID.emerald_block,
    ID.lapis_block, ID.coal_block, ID.copper_block, ID.netherite_block,
    ID.ancient_debris, ID.crying_obsidian, ID.lodestone, ID.calcite,
    ID.tuff, ID.dripstone, ID.reinforced_deepslate, ID.furnace], 'stone');
  setMaterial([ID.planks, ID.log, ID.bookshelf, ID.crafting_table, ID.chest,
    ID.door, ID.ladder, ID.fence, ID.sign, ID.barrel, ID.composter,
    ID.mangrove_log, ID.cherry_log, ID.bamboo_planks, ID.warped_planks,
    ID.crimson_planks, ID.stairs, ID.slab, ID.beehive], 'wood');
  setMaterial([ID.grass, ID.dirt, ID.coarse_dirt, ID.podzol, ID.mycelium,
    ID.farmland, ID.gravel_path, ID.rooted_dirt, ID.mud, ID.moss_block], 'dirt');
  setMaterial([ID.sand, ID.gravel, ID.soul_sand], 'sand');
  setMaterial([ID.leaves, ID.azalea_leaves, ID.cherry_leaves, ID.tall_grass,
    ID.flower_red, ID.flower_yellow, ID.sapling, ID.wheat_crop, ID.cactus,
    ID.sugar_cane, ID.bamboo, ID.kelp, ID.coral, ID.mushroom, ID.pumpkin,
    ID.melon, ID.hay_bale], 'plant');
  setMaterial([ID.glass, ID.ice, ID.packed_ice, ID.blue_ice, ID.sea_lantern,
    ID.glowstone, ID.amethyst_block], 'glass');
  setMaterial([ID.wool, ID.bed, ID.cobweb, ID.sponge], 'cloth');
  setMaterial([ID.snow], 'snow');
  setMaterial([ID.water], 'water');
  setMaterial([ID.lava, ID.magma, ID.netherrack], 'lava');
  setMaterial([ID.iron_ore, ID.gold_ore, ID.coal_ore, ID.diamond_ore,
    ID.redstone_ore, ID.lapis_ore, ID.emerald_ore], 'ore');
  V.blockMaterial = function (id) {
    var v = defProp(id, ['material']);
    if (typeof v === 'string') return v;
    return MATERIAL[id] || (V.isSolidId(id) ? 'stone' : 'plant');
  };
  V.stepSound = function (id) { return 'step_' + V.blockMaterial(id); };
  V.breakSound = function (id) { return 'break_' + V.blockMaterial(id); };
  V.placeSound = function (id) { return 'place_' + V.blockMaterial(id); };
  /* 摩擦/速度係數:冰滑、靈魂沙慢、蜂蜜黏 */
  V.blockSlipperiness = function (id) {
    if (id === ID.ice || id === ID.packed_ice) return 0.98;
    if (id === ID.blue_ice) return 0.989;
    if (id === ID.slime_block) return 0.8;
    return 0.6;
  };
  V.blockSpeedFactor = function (id) {
    if (id === ID.soul_sand || id === ID.honey_block) return 0.4;
    if (id === ID.cobweb) return 0.25;
    if (id === ID.sweet_berry_bush) return 0.5;
    return 1;
  };
  V.blockJumpFactor = function (id) {
    if (id === ID.honey_block) return 0.5;
    return 1;
  };
  V.blockBounciness = function (id) {
    if (id === ID.slime_block) return 1;
    if (id === ID.bed) return 0.66;
    return 0;
  };
  /* 工具適性:回傳建議工具類別 */
  V.preferredTool = function (id) {
    var mat = V.blockMaterial(id);
    if (mat === 'stone' || mat === 'ore' || mat === 'glass') return 'pickaxe';
    if (mat === 'wood') return 'axe';
    if (mat === 'dirt' || mat === 'sand' || mat === 'snow') return 'shovel';
    if (mat === 'plant' || mat === 'cloth') return 'shears';
    return 'hand';
  };
  V.requiresToolForDrop = function (id) {
    return V.blockMaterial(id) === 'stone' || V.blockMaterial(id) === 'ore' ||
      id === ID.obsidian || id === ID.crying_obsidian;
  };
  /* 挖掘所需時間(秒),toolPower 為工具倍率 */
  V.breakTime = function (world, x, y, z, toolPower, correctTool) {
    var id = V.getBlock(world, x, y, z);
    var hardness = V.hardnessOf(id);
    if (!isFinite(hardness)) return Infinity;
    if (hardness === 0) return 0;
    var base = correctTool ? 1.5 : 5;
    var time = hardness * base / (toolPower || 1);
    if (world && world.mode === 'creative') return 0;
    return time;
  };

  /* ================= 方塊互動(右鍵) ================= */
  V.useBlock = function (world, x, y, z, player, heldItemId) {
    var id = V.getBlock(world, x, y, z);
    var meta = V.getMeta(world, x, y, z);
    switch (id) {
      case ID.door: {
        var lowerY = (meta & 8) ? y - 1 : y;
        var lowerMeta = V.getMeta(world, x, lowerY, z);
        var open = !(lowerMeta & 4);
        V.setMeta(world, x, lowerY, z, open ? (lowerMeta | 4) : (lowerMeta & ~4),
          { notify: true });
        emitEvent(world, {
          type: 'doorToggle', x: x, y: lowerY, z: z, open: open,
          sound: open ? 'door_open' : 'door_close'
        });
        return { action: 'door', open: open };
      }
      case ID.lever: {
        var on = !(meta & 8);
        V.setMeta(world, x, y, z, on ? (meta | 8) : (meta & ~8), { notify: true });
        emitEvent(world, { type: 'leverToggle', x: x, y: y, z: z, on: on, sound: 'lever' });
        return { action: 'lever', on: on };
      }
      case ID.button: {
        if (meta & 8) return { action: 'button', on: true };
        V.setMeta(world, x, y, z, meta | 8, { notify: true });
        V.scheduleBlockTick(world, x, y, z, 20, 'button');
        emitEvent(world, { type: 'buttonPress', x: x, y: y, z: z, sound: 'button' });
        return { action: 'button', on: true };
      }
      case ID.bed: {
        if (V.isNight(world) || world.weather === 'thunder') {
          var slept = V.sleepUntilMorning(world);
          return { action: 'sleep', slept: slept };
        }
        emitEvent(world, { type: 'message', text: '只能在夜晚或雷雨時睡覺' });
        return { action: 'sleep', slept: false, reason: 'daytime' };
      }
      case ID.chest:
      case ID.barrel:
      case ID.furnace:
      case ID.crafting_table:
      case ID.composter: {
        if (id === ID.composter) {
          var cbe = V.ensureBlockEntity(world, x, y, z);
          if (cbe && cbe.level >= 8) {
            cbe.level = 0;
            V.spawnItem(world, x + 0.5, y + 1.2, z + 0.5, ID.sapling, 1, 0);
            emitEvent(world, { type: 'composterHarvest', x: x, y: y, z: z });
            return { action: 'composterHarvest' };
          }
        }
        emitEvent(world, {
          type: 'openContainer', x: x, y: y, z: z, id: id,
          blockEntity: V.ensureBlockEntity(world, x, y, z), sound: 'chest_open'
        });
        return { action: 'openContainer', id: id };
      }
      case ID.beehive: {
        var be = V.ensureBlockEntity(world, x, y, z);
        if (be && be.honey >= 5) {
          be.honey = 0;
          V.spawnItem(world, x + 0.5, y + 0.5, z + 0.5, ID.honeycomb_block, 3, 0);
          emitEvent(world, { type: 'honeyHarvest', x: x, y: y, z: z });
          return { action: 'honeyHarvest' };
        }
        return { action: 'beehive', honey: be ? be.honey : 0 };
      }
      case ID.campfire: {
        if (meta & 8) {
          V.setMeta(world, x, y, z, meta & ~8, { notify: true });
          return { action: 'campfireLight' };
        }
        return { action: 'campfire' };
      }
      case ID.tnt: {
        if (heldItemId === ID.torch || heldItemId === ID.lantern) {
          V.primeTnt(world, x, y, z);
          return { action: 'primeTnt' };
        }
        return { action: 'tnt' };
      }
      case ID.sign: {
        emitEvent(world, {
          type: 'editSign', x: x, y: y, z: z,
          blockEntity: V.ensureBlockEntity(world, x, y, z)
        });
        return { action: 'editSign' };
      }
      case ID.lodestone: {
        emitEvent(world, { type: 'lodestone', x: x, y: y, z: z });
        return { action: 'lodestone' };
      }
      case ID.wheat_crop: {
        if ((meta & 7) >= 7) {
          V.harvestCrop(world, x, y, z);
          V.setBlock(world, x, y, z, ID.wheat_crop, 0);
          return { action: 'harvestReplant' };
        }
        return { action: 'crop', stage: meta & 7 };
      }
      default:
        return null;
    }
  };
  /* 按鈕自動彈回、壓力板狀態(排程刻 kind=button 在此處理) */
  V.tickButton = function (world, x, y, z) {
    if (V.getBlock(world, x, y, z) !== ID.button) return false;
    var meta = V.getMeta(world, x, y, z);
    if (meta & 8) {
      V.setMeta(world, x, y, z, meta & ~8, { notify: true });
      return true;
    }
    return false;
  };
  /* 壓力板:依上方實體更新狀態 */
  V.updatePressurePlate = function (world, x, y, z) {
    if (V.getBlock(world, x, y, z) !== ID.pressure_plate) return false;
    var pressed = false;
    world.entities.forEach(function (e) {
      if (e.dead) return;
      if (Math.floor(e.x) === x && Math.floor(e.z) === z &&
          e.y >= y && e.y < y + 1) pressed = true;
    });
    if (world.player && Math.floor(world.player.x) === x &&
        Math.floor(world.player.z) === z &&
        world.player.y >= y && world.player.y < y + 1) {
      pressed = true;
    }
    var meta = V.getMeta(world, x, y, z);
    var was = !!(meta & 1);
    if (pressed !== was) {
      V.setMeta(world, x, y, z, pressed ? (meta | 1) : (meta & ~1), { notify: true });
      emitEvent(world, {
        type: 'pressurePlate', x: x, y: y, z: z, pressed: pressed,
        sound: pressed ? 'plate_on' : 'plate_off'
      });
      return true;
    }
    return false;
  };
  /* 簡易紅石功率查詢(redstone 模組缺席時的退路) */
  V.getPowerAt = function (world, x, y, z) {
    if (typeof V.redstonePowerAt === 'function') {
      try { return V.redstonePowerAt(world, x, y, z); } catch (e) { /* 退路 */ }
    }
    var id = V.getBlock(world, x, y, z);
    var meta = V.getMeta(world, x, y, z);
    if (id === ID.lever || id === ID.button) return (meta & 8) ? 15 : 0;
    if (id === ID.redstone_torch) return (meta & 8) ? 0 : 15;
    if (id === ID.pressure_plate) return (meta & 1) ? 15 : 0;
    if (id === ID.redstone_wire) return meta & 15;
    if (id === ID.repeater) return (meta & 8) ? 15 : 0;
    var best = 0;
    for (var i = 0; i < DIRS6.length; i++) {
      var nx = x + DIRS6[i][0], ny = y + DIRS6[i][1], nz = z + DIRS6[i][2];
      var nid = V.getBlock(world, nx, ny, nz);
      var nmeta = V.getMeta(world, nx, ny, nz);
      var p = 0;
      if (nid === ID.lever || nid === ID.button) p = (nmeta & 8) ? 15 : 0;
      else if (nid === ID.redstone_torch) p = (nmeta & 8) ? 0 : 15;
      else if (nid === ID.redstone_wire) p = Math.max(0, (nmeta & 15) - 1);
      else if (nid === ID.pressure_plate) p = (nmeta & 1) ? 15 : 0;
      if (p > best) best = p;
    }
    return best;
  };
  V.isPowered = function (world, x, y, z) {
    return V.getPowerAt(world, x, y, z) > 0;
  };

  /* ================= 連通域工具(挖礦脈/砍樹) ================= */
  V.floodFillBlocks = function (world, x, y, z, matchIds, maxCount) {
    var startId = V.getBlock(world, x, y, z);
    if (!startId) return [];
    var match = {};
    (matchIds || [startId]).forEach(function (id) { match[id] = true; });
    if (!match[startId]) return [];
    maxCount = maxCount || 256;
    var visited = {};
    var queue = [[x, y, z]];
    var result = [];
    visited[blockKey(x, y, z)] = true;
    var head = 0;
    while (head < queue.length && result.length < maxCount) {
      var node = queue[head++];
      result.push({ x: node[0], y: node[1], z: node[2],
        id: V.getBlock(world, node[0], node[1], node[2]) });
      for (var dx = -1; dx <= 1; dx++) {
        for (var dy = -1; dy <= 1; dy++) {
          for (var dz = -1; dz <= 1; dz++) {
            if (!dx && !dy && !dz) continue;
            var nx = node[0] + dx, ny = node[1] + dy, nz = node[2] + dz;
            var key = blockKey(nx, ny, nz);
            if (visited[key]) continue;
            visited[key] = true;
            if (match[V.getBlock(world, nx, ny, nz)]) queue.push([nx, ny, nz]);
          }
        }
      }
    }
    return result;
  };
  V.mineVein = function (world, x, y, z, maxCount) {
    var vein = V.floodFillBlocks(world, x, y, z, null, maxCount || 64);
    var broken = 0;
    vein.forEach(function (b) {
      if (V.breakBlock(world, b.x, b.y, b.z)) broken++;
    });
    return broken;
  };
  V.fellTree = function (world, x, y, z) {
    if (!V.isLogId(V.getBlock(world, x, y, z))) return 0;
    var logs = V.floodFillBlocks(world, x, y, z,
      [ID.log, ID.mangrove_log, ID.cherry_log], 128);
    var broken = 0;
    logs.forEach(function (b) {
      if (V.breakBlock(world, b.x, b.y, b.z)) broken++;
    });
    return broken;
  };
  /* 生物生成條件(光照/空間/地面) */
  V.canMobSpawnAt = function (world, x, y, z, hostile) {
    var ground = V.getBlock(world, x, y - 1, z);
    if (!V.isSolidId(ground)) return false;
    if (ground === ID.bedrock || ground === ID.magma) return false;
    var feet = V.getBlock(world, x, y, z);
    var head = V.getBlock(world, x, y + 1, z);
    if (V.isSolidId(feet) || V.isSolidId(head)) return false;
    if (V.isFluidId(feet)) return false;
    var light = V.effectiveLight(world, x, y, z);
    if (hostile) return light <= 7;
    return light >= 9 && (ground === ID.grass || ground === ID.dirt);
  };
  V.temperatureAt = function (world, x, y, z) {
    var biome = V.biomeAt(world, x, z);
    var info = V.biomeInfo(biome);
    var temp = (info.temp !== undefined) ? info.temp : 0.8;
    /* 高度越高越冷 */
    if (y > SEA + 16) temp -= (y - SEA - 16) * 0.02;
    return temp;
  };
  V.precipitationAt = function (world, x, y, z) {
    if (world.weather === 'clear') return 'none';
    var biome = V.biomeAt(world, x, z);
    if (V.isDryBiome(biome)) return 'none';
    if (V.temperatureAt(world, x, y, z) < 0.15) return 'snow';
    return 'rain';
  };


  /* ================= 地形裝飾與洞穴(供 gen 模組或退路使用) ================= */
  V.carveCave = function (world, startX, startY, startZ, length, radius) {
    var x = startX, y = startY, z = startZ;
    var yaw = world.rng.next() * Math.PI * 2;
    var pitch = (world.rng.next() - 0.5) * 0.6;
    var carved = 0;
    var placements = [];
    for (var step = 0; step < (length || 60); step++) {
      yaw += (world.rng.next() - 0.5) * 0.5;
      pitch += (world.rng.next() - 0.5) * 0.2;
      pitch = clamp(pitch, -0.8, 0.8);
      x += Math.cos(yaw) * Math.cos(pitch);
      z += Math.sin(yaw) * Math.cos(pitch);
      y += Math.sin(pitch);
      y = clamp(y, 4, SEA + 6);
      var r = (radius || 2) * (0.7 + world.rng.next() * 0.6);
      var ri = Math.ceil(r);
      for (var dx = -ri; dx <= ri; dx++) {
        for (var dy = -ri; dy <= ri; dy++) {
          for (var dz = -ri; dz <= ri; dz++) {
            if (dx * dx + dy * dy * 1.6 + dz * dz > r * r) continue;
            var bx = Math.floor(x + dx);
            var by = Math.floor(y + dy);
            var bz = Math.floor(z + dz);
            var id = V.getBlock(world, bx, by, bz);
            if (id && id !== ID.bedrock && !V.isFluidId(id)) {
              placements.push({ x: bx, y: by, z: bz, id: ID.air, meta: 0 });
              carved++;
            }
          }
        }
      }
    }
    V.setBlocks(world, placements, { notify: false });
    return carved;
  };
  V.generateOreVein = function (world, x, y, z, oreId, size) {
    var placed = 0;
    var cx = x, cy = y, cz = z;
    for (var i = 0; i < (size || 6); i++) {
      var id = V.getBlock(world, cx, cy, cz);
      if (id === ID.stone || id === ID.deepslate || id === ID.andesite ||
          id === ID.granite || id === ID.diorite || id === ID.tuff) {
        V.setBlock(world, cx, cy, cz, oreId, 0, { updateLight: false, notify: false });
        placed++;
      }
      var d = DIRS6[world.rng.int(6)];
      cx += d[0]; cy += d[1]; cz += d[2];
      cy = clamp(cy, 1, WORLD_H - 2);
    }
    return placed;
  };
  /* 區塊裝飾:依生態域撒花草/仙人掌/甘蔗/南瓜/樹木 */
  V.populateChunk = function (world, cx, cz) {
    var chunk = V.ensureChunk(world, cx, cz);
    if (chunk.populated && chunk._decorated) return chunk;
    chunk._decorated = true;
    var baseX = cx * CHUNK;
    var baseZ = cz * CHUNK;
    for (var i = 0; i < 40; i++) {
      var x = baseX + world.rng.int(CHUNK);
      var z = baseZ + world.rng.int(CHUNK);
      var y = V.heightAt(world, x, z);
      var ground = V.getBlock(world, x, y, z);
      var above = V.getBlock(world, x, y + 1, z);
      if (above !== ID.air) continue;
      var biome = V.biomeAt(world, x, z);
      var info = V.biomeInfo(biome);
      var r = world.rng.next();
      if (ground === ID.grass) {
        if (r < (info.trees || 0.01)) {
          var kind = biome === 'cherry_grove' ? 'cherry'
            : biome === 'taiga' || biome === 'snowy_taiga' ? 'spruce'
            : biome === 'jungle' ? 'jungle'
            : biome === 'mangrove_swamp' ? 'mangrove'
            : biome === 'birch_forest' ? 'birch' : 'oak';
          V.buildTree(world, x, y + 1, z, kind);
        } else if (r < 0.25) {
          V.setBlock(world, x, y + 1, z, ID.tall_grass, 0, { notify: false });
        } else if (r < 0.3) {
          V.setBlock(world, x, y + 1, z,
            world.rng.chance(0.5) ? ID.flower_red : ID.flower_yellow, 0,
            { notify: false });
        } else if (r < 0.32) {
          V.setBlock(world, x, y + 1, z,
            world.rng.chance(0.5) ? ID.pumpkin : ID.melon, 0, { notify: false });
        }
      } else if (ground === ID.sand && (biome === 'desert' || biome === 'beach')) {
        if (r < 0.04) {
          var h = 1 + world.rng.int(3);
          for (var cy = 1; cy <= h; cy++) {
            V.setBlock(world, x, y + cy, z, ID.cactus, 0, { notify: false });
          }
        } else if (r < 0.06) {
          V.setBlock(world, x, y + 1, z, ID.tall_grass, 0, { notify: false });
        }
      } else if ((ground === ID.dirt || ground === ID.grass) &&
                 V.hasAdjacentWater(world, x, y, z)) {
        if (r < 0.2) {
          var sh = 1 + world.rng.int(3);
          for (var sy = 1; sy <= sh; sy++) {
            V.setBlock(world, x, y + sy, z, ID.sugar_cane, 0, { notify: false });
          }
        }
      } else if (ground === ID.mycelium && r < 0.15) {
        V.setBlock(world, x, y + 1, z, ID.mushroom, 0, { notify: false });
      } else if (ground === ID.snow || ground === ID.ice) {
        if (r < 0.05) V.setBlock(world, x, y + 1, z, ID.snow, 0, { notify: false });
      }
    }
    /* 竹林 */
    if (V.biomeAt(world, baseX + 8, baseZ + 8) === 'bamboo_jungle') {
      for (var b = 0; b < 8; b++) {
        var bx = baseX + world.rng.int(CHUNK);
        var bz = baseZ + world.rng.int(CHUNK);
        var by = V.heightAt(world, bx, bz);
        if (V.getBlock(world, bx, by, bz) === ID.grass) {
          var bh = 6 + world.rng.int(6);
          for (var j = 1; j <= bh; j++) {
            V.setBlock(world, bx, by + j, bz, ID.bamboo, 0, { notify: false });
          }
        }
      }
    }
    chunk.populated = true;
    return chunk;
  };

  /* ================= 結構生成 ================= */
  function boxPlacements(x0, y0, z0, x1, y1, z1, id, hollow) {
    var out = [];
    for (var x = x0; x <= x1; x++) {
      for (var y = y0; y <= y1; y++) {
        for (var z = z0; z <= z1; z++) {
          if (hollow && x > x0 && x < x1 && y > y0 && y < y1 && z > z0 && z < z1) {
            continue;
          }
          out.push({ x: x, y: y, z: z, id: id, meta: 0 });
        }
      }
    }
    return out;
  }
  V.buildHouse = function (world, x, y, z, opts) {
    opts = opts || {};
    var w = opts.width || 7;
    var d = opts.depth || 9;
    var h = opts.height || 4;
    var wallId = opts.wallId || ID.planks;
    var roofId = opts.roofId || ID.stairs;
    var placements = [];
    /* 地基與地板 */
    placements = placements.concat(boxPlacements(x, y - 1, z, x + w - 1, y - 1, z + d - 1, ID.cobblestone, false));
    placements = placements.concat(boxPlacements(x, y, z, x + w - 1, y, z + d - 1, ID.planks, false));
    /* 牆壁(原木柱角) */
    for (var wy = y + 1; wy <= y + h; wy++) {
      for (var wx = x; wx < x + w; wx++) {
        for (var wz = z; wz < z + d; wz++) {
          var edge = wx === x || wx === x + w - 1 || wz === z || wz === z + d - 1;
          if (!edge) continue;
          var corner = (wx === x || wx === x + w - 1) && (wz === z || wz === z + d - 1);
          placements.push({ x: wx, y: wy, z: wz, id: corner ? ID.log : wallId, meta: 0 });
        }
      }
    }
    /* 屋頂:逐層內縮 */
    for (var layer = 0; layer <= Math.floor(w / 2); layer++) {
      var ry = y + h + 1 + layer;
      for (var rx = x - 1 + layer; rx < x + w + 1 - layer; rx++) {
        for (var rz = z - 1; rz < z + d + 1; rz++) {
          var roofEdge = rx === x - 1 + layer || rx === x + w - layer ||
            rz === z - 1 || rz === z + d;
          if (layer > 0 && !roofEdge && rz > z - 1 && rz < z + d) {
            /* 頂層封口 */
            if (layer < Math.floor(w / 2)) continue;
          }
          placements.push({ x: rx, y: ry, z: rz, id: roofId, meta: 0 });
        }
      }
    }
    V.setBlocks(world, placements);
    /* 門與窗 */
    var doorX = x + Math.floor(w / 2);
    V.setBlock(world, doorX, y + 1, z, ID.door, 2);
    V.setBlock(world, doorX, y + 2, z, ID.door, 10);
    [x + 1, x + w - 2].forEach(function (wx2) {
      V.setBlock(world, wx2, y + 2, z, ID.glass, 0);
      V.setBlock(world, wx2, y + 2, z + d - 1, ID.glass, 0);
    });
    for (var wz2 = z + 2; wz2 < z + d - 2; wz2 += 3) {
      V.setBlock(world, x, y + 2, wz2, ID.glass, 0);
      V.setBlock(world, x + w - 1, y + 2, wz2, ID.glass, 0);
    }
    /* 室內:床、工作台、熔爐、箱子、火把 */
    V.setBlock(world, x + 1, y + 1, z + d - 2, ID.bed, 0);
    V.setBlock(world, x + w - 2, y + 1, z + d - 2, ID.crafting_table, 0);
    V.setBlock(world, x + w - 2, y + 1, z + d - 3, ID.furnace, 0);
    var chestX = x + 1, chestZ = z + 1;
    V.setBlock(world, chestX, y + 1, chestZ, ID.chest, 0);
    var be = V.ensureBlockEntity(world, chestX, y + 1, chestZ);
    if (be && be.slots) {
      be.slots[0] = { id: ID.torch, count: 8 };
      be.slots[1] = { id: ID.planks, count: 16 };
      be.slots[2] = { id: ID.wheat_crop, count: 4 };
    }
    V.setBlock(world, x + Math.floor(w / 2), y + h, z + Math.floor(d / 2), ID.lantern, 1);
    /* 門前小徑 */
    for (var pz = z - 3; pz < z; pz++) {
      var py = V.heightAt(world, doorX, pz);
      V.setBlock(world, doorX, py, pz, ID.gravel_path, 0);
    }
    emitEvent(world, { type: 'structureBuilt', kind: 'house', x: x, y: y, z: z });
    return { x: x, y: y, z: z, width: w, depth: d, height: h };
  };
  V.buildDungeon = function (world, x, y, z) {
    var w = 7 + world.rng.int(4);
    var d = 7 + world.rng.int(4);
    var placements = boxPlacements(x, y, z, x + w - 1, y + 4, z + d - 1, ID.cobblestone, true);
    /* 苔鵝卵石混雜 */
    placements.forEach(function (p) {
      if (world.rng.chance(0.35)) p.id = ID.mossy_cobble;
    });
    /* 內部清空 */
    for (var ix = x + 1; ix < x + w - 1; ix++) {
      for (var iy = y + 1; iy < y + 4; iy++) {
        for (var iz = z + 1; iz < z + d - 1; iz++) {
          placements.push({ x: ix, y: iy, z: iz, id: ID.air, meta: 0 });
        }
      }
    }
    V.setBlocks(world, placements);
    /* 寶箱與戰利品 */
    var chestX = x + 1 + world.rng.int(w - 2);
    var chestZ = z + 1;
    V.setBlock(world, chestX, y + 1, chestZ, ID.chest, 0);
    var be = V.ensureBlockEntity(world, chestX, y + 1, chestZ);
    if (be && be.slots) {
      var loot = [ID.iron_block, ID.gold_block, ID.diamond_ore, ID.torch,
        ID.bone_block, ID.saddle || ID.leather || ID.wool, ID.bookshelf];
      for (var i = 0; i < 5; i++) {
        be.slots[world.rng.int(27)] = {
          id: loot[world.rng.int(loot.length)],
          count: 1 + world.rng.int(4)
        };
      }
    }
    /* 蜘蛛網與刷怪籠示意(以鐵欄概念:用 cobweb + 紅石燈) */
    for (var c = 0; c < 6; c++) {
      V.setBlock(world, x + 1 + world.rng.int(w - 2), y + 3,
        z + 1 + world.rng.int(d - 2), ID.cobweb, 0);
    }
    V.setBlock(world, x + Math.floor(w / 2), y + 1, z + Math.floor(d / 2),
      ID.redstone_lamp, 0);
    emitEvent(world, { type: 'structureBuilt', kind: 'dungeon', x: x, y: y, z: z });
    return { x: x, y: y, z: z, width: w, depth: d };
  };
  V.buildMineshaftCorridor = function (world, x, y, z, length, dir) {
    dir = dir || [1, 0];
    var placements = [];
    for (var i = 0; i < (length || 24); i++) {
      var cx = x + dir[0] * i;
      var cz = z + dir[1] * i;
      /* 通道 3 寬 3 高 */
      for (var dx = -1; dx <= 1; dx++) {
        for (var dz = -1; dz <= 1; dz++) {
          for (var dy = 0; dy <= 2; dy++) {
            placements.push({
              x: cx + (dir[1] ? dx : 0), y: y + dy, z: cz + (dir[0] ? dz : 0),
              id: ID.air, meta: 0
            });
          }
        }
      }
      /* 支撐柱與橫梁 */
      if (i % 4 === 0) {
        placements.push({ x: cx - dir[1], y: y, z: cz - dir[0], id: ID.fence, meta: 0 });
        placements.push({ x: cx - dir[1], y: y + 1, z: cz - dir[0], id: ID.fence, meta: 0 });
        placements.push({ x: cx + dir[1], y: y, z: cz + dir[0], id: ID.fence, meta: 0 });
        placements.push({ x: cx + dir[1], y: y + 1, z: cz + dir[0], id: ID.fence, meta: 0 });
        placements.push({ x: cx - dir[1], y: y + 2, z: cz - dir[0], id: ID.planks, meta: 0 });
        placements.push({ x: cx, y: y + 2, z: cz, id: ID.planks, meta: 0 });
        placements.push({ x: cx + dir[1], y: y + 2, z: cz + dir[0], id: ID.planks, meta: 0 });
      }
      /* 鐵軌 */
      placements.push({ x: cx, y: y, z: cz, id: ID.rail, meta: dir[0] ? 1 : 0 });
      if (i % 8 === 4) {
        placements.push({ x: cx - dir[1], y: y + 1, z: cz - dir[0], id: ID.torch, meta: 0 });
      }
      if (world.rng.chance(0.06)) {
        placements.push({
          x: cx + dir[1], y: y, z: cz + dir[0], id: ID.cobweb, meta: 0
        });
      }
    }
    V.setBlocks(world, placements);
    return { x: x, y: y, z: z, length: length || 24 };
  };
  V.buildIgloo = function (world, x, y, z) {
    var placements = [];
    var r = 3;
    for (var dx = -r; dx <= r; dx++) {
      for (var dz = -r; dz <= r; dz++) {
        for (var dy = 0; dy <= r; dy++) {
          var dist = Math.sqrt(dx * dx + dy * dy * 1.4 + dz * dz);
          if (dist > r + 0.4) continue;
          var shell = dist > r - 0.6;
          placements.push({
            x: x + dx, y: y + dy, z: z + dz,
            id: shell ? ID.snow : ID.air, meta: 7
          });
        }
      }
    }
    V.setBlocks(world, placements);
    /* 入口通道 */
    for (var i = 1; i <= 4; i++) {
      V.setBlock(world, x + i, y, z, ID.air, 0);
      V.setBlock(world, x + i, y + 1, z, ID.air, 0);
      V.setBlock(world, x + i, y - 1, z, ID.snow, 7);
    }
    V.setBlock(world, x - 2, y, z - 1, ID.bed, 0);
    V.setBlock(world, x - 2, y, z + 1, ID.crafting_table, 0);
    V.setBlock(world, x, y + 2, z, ID.lantern, 1);
    return { x: x, y: y, z: z };
  };
  V.buildDesertWell = function (world, x, y, z) {
    var placements = boxPlacements(x - 2, y, z - 2, x + 2, y, z + 2, ID.sandstone, false);
    placements = placements.concat(
      boxPlacements(x - 2, y + 3, z - 2, x + 2, y + 3, z + 2, ID.sandstone, false));
    [[-2, -2], [2, -2], [-2, 2], [2, 2]].forEach(function (c) {
      placements.push({ x: x + c[0], y: y + 1, z: z + c[1], id: ID.sandstone, meta: 0 });
      placements.push({ x: x + c[0], y: y + 2, z: z + c[1], id: ID.sandstone, meta: 0 });
    });
    placements.push({ x: x, y: y, z: z, id: ID.water, meta: 0 });
    V.setBlocks(world, placements);
    return { x: x, y: y, z: z };
  };
  V.buildFarmPlot = function (world, x, y, z, w, d) {
    w = w || 9;
    d = d || 9;
    var placements = [];
    for (var dx = 0; dx < w; dx++) {
      for (var dz = 0; dz < d; dz++) {
        var isWaterChannel = dx === Math.floor(w / 2);
        placements.push({
          x: x + dx, y: y, z: z + dz,
          id: isWaterChannel ? ID.water : ID.farmland, meta: isWaterChannel ? 0 : 7
        });
        if (!isWaterChannel) {
          placements.push({
            x: x + dx, y: y + 1, z: z + dz,
            id: ID.wheat_crop, meta: world.rng.int(8)
          });
        }
      }
    }
    /* 圍欄 */
    for (var fx = -1; fx <= w; fx++) {
      placements.push({ x: x + fx, y: y + 1, z: z - 1, id: ID.fence, meta: 0 });
      placements.push({ x: x + fx, y: y + 1, z: z + d, id: ID.fence, meta: 0 });
    }
    for (var fz = 0; fz < d; fz++) {
      placements.push({ x: x - 1, y: y + 1, z: z + fz, id: ID.fence, meta: 0 });
      placements.push({ x: x + w, y: y + 1, z: z + fz, id: ID.fence, meta: 0 });
    }
    placements.push({ x: x + Math.floor(w / 2), y: y + 1, z: z - 1, id: ID.air, meta: 0 });
    V.setBlocks(world, placements);
    return { x: x, y: y, z: z, width: w, depth: d };
  };

  /* ================= 地獄傳送門 ================= */
  /* 偵測黑曜石門框:回傳 {axis:'x'|'z', width, height, origin} 或 null */
  V.detectPortalFrame = function (world, x, y, z) {
    var axes = ['x', 'z'];
    for (var a = 0; a < axes.length; a++) {
      var axis = axes[a];
      /* 找門框左下角:往負方向與下掃描 */
      var ox = x, oy = y, oz = z;
      var guard = 0;
      while (guard++ < 24) {
        var nx = axis === 'x' ? ox - 1 : ox;
        var nz = axis === 'z' ? oz - 1 : oz;
        var cellId2 = V.getBlock(world, nx, oy, nz);
        if ((cellId2 === ID.air || cellId2 === ID.crying_obsidian) &&
            V.getBlock(world, nx, oy - 1, nz) === ID.obsidian) {
          ox = nx; oz = nz; continue;
        }
        break;
      }
      guard = 0;
      while (guard++ < 24 && V.getBlock(world, ox, oy - 1, oz) !== ID.obsidian &&
             V.getBlock(world, ox, oy - 1, oz) === ID.air) {
        oy--;
      }
      /* 量測內部寬高 */
      var width = 0;
      while (width < 21) {
        var tx = axis === 'x' ? ox + width : ox;
        var tz = axis === 'z' ? oz + width : oz;
        var belowId = V.getBlock(world, tx, oy - 1, tz);
        var cellId = V.getBlock(world, tx, oy, tz);
        if (belowId !== ID.obsidian) break;
        if (cellId !== ID.air && cellId !== ID.crying_obsidian) break;
        width++;
      }
      if (width < 2) continue;
      var height = 0;
      while (height < 21) {
        var rowOk = true;
        for (var i = 0; i < width; i++) {
          var cx2 = axis === 'x' ? ox + i : ox;
          var cz2 = axis === 'z' ? oz + i : oz;
          var cell = V.getBlock(world, cx2, oy + height, cz2);
          if (cell !== ID.air && cell !== ID.crying_obsidian) { rowOk = false; break; }
        }
        if (!rowOk) break;
        height++;
      }
      if (height < 3) continue;
      /* 驗證四邊黑曜石 */
      var ok = true;
      for (var j = 0; j < width && ok; j++) {
        var bx = axis === 'x' ? ox + j : ox;
        var bz = axis === 'z' ? oz + j : oz;
        if (V.getBlock(world, bx, oy - 1, bz) !== ID.obsidian) ok = false;
        if (V.getBlock(world, bx, oy + height, bz) !== ID.obsidian) ok = false;
      }
      for (var k = 0; k < height && ok; k++) {
        var lx2 = axis === 'x' ? ox - 1 : ox;
        var lz2 = axis === 'z' ? oz - 1 : oz;
        var rx2 = axis === 'x' ? ox + width : ox;
        var rz2 = axis === 'z' ? oz + width : oz;
        if (V.getBlock(world, lx2, oy + k, lz2) !== ID.obsidian) ok = false;
        if (V.getBlock(world, rx2, oy + k, rz2) !== ID.obsidian) ok = false;
      }
      if (ok) {
        return { axis: axis, width: width, height: height, x: ox, y: oy, z: oz };
      }
    }
    return null;
  };
  V.ignitePortal = function (world, x, y, z) {
    var frame = V.detectPortalFrame(world, x, y, z);
    if (!frame) return null;
    /* 以哭泣的黑曜石示意傳送門面(無專用 id) */
    var placements = [];
    for (var i = 0; i < frame.width; i++) {
      for (var j = 0; j < frame.height; j++) {
        placements.push({
          x: frame.axis === 'x' ? frame.x + i : frame.x,
          y: frame.y + j,
          z: frame.axis === 'z' ? frame.z + i : frame.z,
          id: ID.crying_obsidian, meta: frame.axis === 'x' ? 1 : 2
        });
      }
    }
    V.setBlocks(world, placements);
    emitEvent(world, {
      type: 'portalIgnited', x: frame.x, y: frame.y, z: frame.z,
      axis: frame.axis, sound: 'portal'
    });
    return frame;
  };
  V.buildPortalFrame = function (world, x, y, z, axis) {
    axis = axis || 'x';
    var placements = [];
    for (var i = -1; i <= 2; i++) {
      for (var j = -1; j <= 3; j++) {
        var isFrame = i === -1 || i === 2 || j === -1 || j === 3;
        if (!isFrame) continue;
        placements.push({
          x: axis === 'x' ? x + i : x,
          y: y + j,
          z: axis === 'z' ? z + i : z,
          id: ID.obsidian, meta: 0
        });
      }
    }
    V.setBlocks(world, placements);
    return { x: x, y: y, z: z, axis: axis };
  };

  /* ================= 尋路(A*,供 mobs 使用) ================= */
  function walkableAt(world, x, y, z) {
    var feet = V.getBlock(world, x, y, z);
    var head = V.getBlock(world, x, y + 1, z);
    if (V.isSolidId(feet) || V.isSolidId(head)) return false;
    if (feet === ID.lava || head === ID.lava) return false;
    if (feet === ID.cactus) return false;
    var ground = V.getBlock(world, x, y - 1, z);
    if (V.isSolidId(ground)) return true;
    if (ground === ID.water || feet === ID.water) return true; /* 游泳 */
    if (ground === ID.ladder || feet === ID.ladder) return true;
    return false;
  }
  V.isWalkableAt = walkableAt;
  V.findPath = function (world, start, goal, opts) {
    opts = opts || {};
    var maxNodes = opts.maxNodes || 2048;
    var canJump = opts.canJump !== false;
    var maxFall = opts.maxFall || 3;
    var sx = Math.floor(start.x), sy = Math.floor(start.y), sz = Math.floor(start.z);
    var gx = Math.floor(goal.x), gy = Math.floor(goal.y), gz = Math.floor(goal.z);
    function heuristic(x, y, z) {
      return Math.abs(x - gx) + Math.abs(y - gy) + Math.abs(z - gz);
    }
    var open = [{ x: sx, y: sy, z: sz, g: 0, f: heuristic(sx, sy, sz), parent: null }];
    var visited = {};
    visited[blockKey(sx, sy, sz)] = 0;
    var expanded = 0;
    while (open.length && expanded < maxNodes) {
      /* 取 f 最小者(線性掃描,節點上限內可接受) */
      var bestIdx = 0;
      for (var i = 1; i < open.length; i++) {
        if (open[i].f < open[bestIdx].f) bestIdx = i;
      }
      var node = open.splice(bestIdx, 1)[0];
      expanded++;
      if (node.x === gx && node.y === gy && node.z === gz) {
        var path = [];
        var cur = node;
        while (cur) {
          path.unshift({ x: cur.x + 0.5, y: cur.y, z: cur.z + 0.5 });
          cur = cur.parent;
        }
        return path;
      }
      for (var d = 0; d < DIRS4.length; d++) {
        var nx = node.x + DIRS4[d][0];
        var nz = node.z + DIRS4[d][2];
        /* 同高、跳上一格、落下數格三種高度嘗試 */
        var candidates = [node.y];
        if (canJump) candidates.push(node.y + 1);
        for (var fall = 1; fall <= maxFall; fall++) candidates.push(node.y - fall);
        for (var c = 0; c < candidates.length; c++) {
          var ny = candidates[c];
          if (ny < 1 || ny >= WORLD_H - 1) continue;
          if (!walkableAt(world, nx, ny, nz)) continue;
          if (ny === node.y + 1) {
            /* 跳躍需要頭頂空間 */
            if (V.isSolidId(V.getBlock(world, node.x, node.y + 2, node.z))) continue;
          }
          if (ny < node.y - 1) {
            /* 落下路徑不可有實心阻擋 */
            var blocked = false;
            for (var fy = ny + 2; fy <= node.y; fy++) {
              if (V.isSolidId(V.getBlock(world, nx, fy, nz))) { blocked = true; break; }
            }
            if (blocked) continue;
          }
          var key = blockKey(nx, ny, nz);
          var cost = node.g + 1 + Math.abs(ny - node.y) * 0.5;
          if (V.getBlock(world, nx, ny, nz) === ID.water) cost += 2;
          if (visited[key] !== undefined && visited[key] <= cost) continue;
          visited[key] = cost;
          open.push({
            x: nx, y: ny, z: nz, g: cost,
            f: cost + heuristic(nx, ny, nz), parent: node
          });
          break; /* 每方向只取第一個可行高度 */
        }
      }
      /* 梯子上下 */
      if (V.getBlock(world, node.x, node.y, node.z) === ID.ladder ||
          V.getBlock(world, node.x, node.y - 1, node.z) === ID.ladder) {
        [node.y + 1, node.y - 1].forEach(function (ny2) {
          if (ny2 < 1 || ny2 >= WORLD_H - 1) return;
          if (!walkableAt(world, node.x, ny2, node.z)) return;
          var key2 = blockKey(node.x, ny2, node.z);
          if (visited[key2] !== undefined && visited[key2] <= node.g + 1) return;
          visited[key2] = node.g + 1;
          open.push({
            x: node.x, y: ny2, z: node.z, g: node.g + 1,
            f: node.g + 1 + heuristic(node.x, ny2, node.z), parent: node
          });
        });
      }
    }
    return null;
  };

  /* ================= 區塊載入管理(渲染距離) ================= */
  V.updateChunkLoading = function (world, centerX, centerZ, radiusChunks, budget) {
    var ccx = V.chunkCoord(centerX);
    var ccz = V.chunkCoord(centerZ);
    budget = budget || 4;
    var wanted = [];
    for (var dx = -radiusChunks; dx <= radiusChunks; dx++) {
      for (var dz = -radiusChunks; dz <= radiusChunks; dz++) {
        if (dx * dx + dz * dz > (radiusChunks + 0.5) * (radiusChunks + 0.5)) continue;
        var cx = ccx + dx, cz = ccz + dz;
        if (!world.chunks.has(chunkKey(cx, cz))) {
          wanted.push({ cx: cx, cz: cz, dist: dx * dx + dz * dz });
        }
      }
    }
    wanted.sort(function (a, b) { return a.dist - b.dist; });
    var loaded = 0;
    for (var i = 0; i < wanted.length && loaded < budget; i++) {
      V.ensureChunk(world, wanted[i].cx, wanted[i].cz);
      loaded++;
    }
    /* 卸載過遠區塊 */
    var unloaded = 0;
    var keep = radiusChunks + 2;
    var toRemove = [];
    world.chunks.forEach(function (chunk, key) {
      if (Math.max(Math.abs(chunk.cx - ccx), Math.abs(chunk.cz - ccz)) > keep) {
        toRemove.push(key);
      }
    });
    toRemove.forEach(function (key) {
      world.chunks.delete(key);
      unloaded++;
    });
    return { loaded: loaded, unloaded: unloaded, pending: wanted.length - loaded };
  };
  V.dirtyChunks = function (world) {
    var out = [];
    world.chunks.forEach(function (chunk) {
      if (chunk.meshDirty) out.push(chunk);
    });
    return out;
  };
  V.clearMeshDirty = function (world, chunk) {
    if (chunk) {
      chunk.meshDirty = false;
      return 1;
    }
    var n = 0;
    world.chunks.forEach(function (c) {
      if (c.meshDirty) { c.meshDirty = false; n++; }
    });
    return n;
  };

  /* ================= 遊戲規則與指令 ================= */
  V.GAME_RULES_ZH = {
    doDaylightCycle: '日夜循環',
    doWeatherCycle: '天氣變化',
    doFireTick: '火焰蔓延',
    randomTickSpeed: '隨機刻速度',
    mobGriefing: '生物破壞地形',
    keepInventory: '死亡保留物品',
    naturalRegeneration: '自然回復'
  };
  V.setGameRule = function (world, rule, value) {
    if (!(rule in world.gameRules)) return false;
    world.gameRules[rule] = value;
    emitEvent(world, {
      type: 'message',
      text: '遊戲規則 ' + (V.GAME_RULES_ZH[rule] || rule) + ' 已設為 ' + value
    });
    return true;
  };
  /* 簡易世界指令:/time set day、/weather rain、/gamerule …(終端機/UI 共用) */
  V.runWorldCommand = function (world, text) {
    var parts = String(text || '').trim().replace(/^\//, '').split(/\s+/);
    var cmd = (parts[0] || '').toLowerCase();
    if (cmd === 'time') {
      if (parts[1] === 'set') {
        var presets = { day: 1000, noon: 6000, night: 13000, midnight: 18000, sunrise: 0, sunset: 12000 };
        var value = presets[parts[2]] !== undefined ? presets[parts[2]] : parseInt(parts[2], 10);
        if (isNaN(value)) return '用法:/time set <day|noon|night|midnight|數字>';
        V.setTime(world, value);
        return '時間已設為 ' + V.timeString(world);
      }
      if (parts[1] === 'add') {
        V.addTime(world, parseInt(parts[2], 10) || 0);
        return '時間已推進至 ' + V.timeString(world);
      }
      return '目前時間:' + V.timeString(world) + '(第 ' + world.day + ' 天)';
    }
    if (cmd === 'weather') {
      var map = { clear: 'clear', rain: 'rain', thunder: 'thunder',
        '晴': 'clear', '雨': 'rain', '雷雨': 'thunder' };
      var w = map[parts[1]];
      if (!w) return '用法:/weather <clear|rain|thunder>';
      V.setWeather(world, w);
      return '天氣已設為 ' + ({ clear: '晴天', rain: '雨天', thunder: '雷雨' })[w];
    }
    if (cmd === 'gamerule') {
      if (!parts[1]) {
        return Object.keys(world.gameRules).map(function (k) {
          return k + ' = ' + world.gameRules[k];
        }).join('\n');
      }
      var raw = parts[2];
      var parsed = raw === 'true' ? true : raw === 'false' ? false
        : !isNaN(parseInt(raw, 10)) ? parseInt(raw, 10) : raw;
      return V.setGameRule(world, parts[1], parsed)
        ? parts[1] + ' = ' + parsed : '未知遊戲規則:' + parts[1];
    }
    if (cmd === 'seed') return '世界種子:' + world.seed;
    if (cmd === 'gamemode') {
      if (parts[1] === 'survival' || parts[1] === 'creative') {
        world.mode = parts[1];
        return '遊戲模式已切換為 ' + (parts[1] === 'creative' ? '創造' : '生存');
      }
      return '目前模式:' + world.mode;
    }
    if (cmd === 'difficulty') {
      var levels = ['peaceful', 'easy', 'normal', 'hard'];
      if (levels.indexOf(parts[1]) >= 0) {
        world.difficulty = parts[1];
        return '難度已設為 ' + parts[1];
      }
      return '目前難度:' + world.difficulty;
    }
    if (cmd === 'setworldspawn') {
      var spawn = V.spawnPoint(world);
      return '世界出生點:' + spawn.x + ', ' + spawn.y + ', ' + spawn.z;
    }
    if (cmd === 'kill' && parts[1] === '@e') {
      var killed = 0;
      world.entities.forEach(function (e) {
        if (!e.dead && e.type !== 'item') { e.dead = true; killed++; }
      });
      return '已清除 ' + killed + ' 個實體';
    }
    return '未知指令:' + cmd;
  };
  V.difficultyDamageScale = function (world) {
    switch (world.difficulty) {
      case 'peaceful': return 0;
      case 'easy': return 0.5;
      case 'hard': return 1.5;
      default: return 1;
    }
  };

  /* ================= 存檔槽管理 ================= */
  V.SAVE_DIR = '/home/user/Voxelcraft/saves';
  V.saveSlotPath = function (slotName) {
    var safe = String(slotName || 'world').replace(/[^\w\- ]/g, '_');
    return V.SAVE_DIR + '/' + safe + '.json';
  };
  V.listSaveSlots = function () {
    if (!KOS.fs || typeof KOS.fs.list !== 'function') return [];
    try {
      var entries = KOS.fs.list(V.SAVE_DIR) || [];
      return entries.map(function (entry) {
        var name = typeof entry === 'string' ? entry : entry.name;
        return String(name).replace(/\.json$/, '');
      }).filter(function (name) { return name && name[0] !== '.'; });
    } catch (e) {
      return [];
    }
  };
  V.deleteSaveSlot = function (slotName) {
    if (!KOS.fs) return false;
    var path = V.saveSlotPath(slotName);
    try {
      if (typeof KOS.fs.unlink === 'function') { KOS.fs.unlink(path); return true; }
      if (typeof KOS.fs.remove === 'function') { KOS.fs.remove(path); return true; }
      if (typeof KOS.fs.delete === 'function') { KOS.fs.delete(path); return true; }
    } catch (e) { /* 忽略 */ }
    return false;
  };
  V.saveToSlot = function (world, slotName) {
    return V.saveWorldToFs(world, V.saveSlotPath(slotName));
  };
  V.loadFromSlot = function (slotName) {
    return V.loadWorldFromFs(V.saveSlotPath(slotName));
  };

  /* ================= 成就里程碑(示意) ================= */
  var MILESTONES = [
    { id: 'first_block', zh: '第一步', check: function (s) { return s.blocksPlaced >= 1; } },
    { id: 'builder', zh: '建築師', check: function (s) { return s.blocksPlaced >= 500; } },
    { id: 'miner', zh: '礦工', check: function (s) { return s.blocksBroken >= 500; } },
    { id: 'demolition', zh: '爆破專家', check: function (s) { return s.explosions >= 10; } },
    { id: 'farmer', zh: '農夫', check: function (s) { return s.cropsHarvested >= 64; } },
    { id: 'forester', zh: '林業家', check: function (s) { return s.treesGrown >= 20; } },
    { id: 'explorer', zh: '探險家', check: function (s) { return s.chunksGenerated >= 100; } },
    { id: 'survivor', zh: '倖存者', check: function (s, w) { return w.day >= 7; } }
  ];
  V.MILESTONES = MILESTONES;
  V.checkMilestones = function (world) {
    if (!world._milestonesDone) world._milestonesDone = {};
    var newly = [];
    MILESTONES.forEach(function (m) {
      if (world._milestonesDone[m.id]) return;
      if (m.check(world.stats, world)) {
        world._milestonesDone[m.id] = true;
        newly.push(m);
        emitEvent(world, {
          type: 'milestone', id: m.id, zh: m.zh,
          text: '達成里程碑:' + m.zh
        });
      }
    });
    return newly;
  };

  /* ================= 爆炸曝露與光照除錯 ================= */
  V.explosionExposure = function (world, cx, cy, cz, tx, ty, tz) {
    var samples = 0;
    var clear = 0;
    var offsets = [-0.4, 0, 0.4];
    offsets.forEach(function (ox) {
      offsets.forEach(function (oy) {
        offsets.forEach(function (oz) {
          samples++;
          var hit = V.raycastBlock(world,
            { x: cx, y: cy, z: cz },
            { x: tx + ox - cx, y: ty + oy - cy, z: tz + oz - cz },
            Math.sqrt(Math.pow(tx + ox - cx, 2) + Math.pow(ty + oy - cy, 2) +
              Math.pow(tz + oz - cz, 2)));
          if (!hit) clear++;
        });
      });
    });
    return samples ? clear / samples : 1;
  };
  V.lightReport = function (world, x, y, z) {
    var light = V.getLight(world, x, y, z);
    return {
      sky: light.sky,
      block: light.block,
      effective: V.effectiveLight(world, x, y, z),
      canSeeSky: V.canSeeSky(world, x, y, z),
      biome: V.biomeAt(world, x, z),
      precipitation: V.precipitationAt(world, x, y, z),
      temperature: V.temperatureAt(world, x, y, z)
    };
  };
  /* 檢查區塊光照一致性(除錯用):回傳異常格數 */
  V.validateChunkLight = function (world, cx, cz) {
    var chunk = world.chunks.get(chunkKey(cx, cz));
    if (!chunk) return { ok: false, problems: ['區塊未載入'] };
    var problems = [];
    var baseX = cx * CHUNK;
    var baseZ = cz * CHUNK;
    for (var lx = 0; lx < CHUNK; lx++) {
      for (var lz = 0; lz < CHUNK; lz++) {
        var topSky = getSky(world, baseX + lx, WORLD_H - 1, baseZ + lz);
        var topId = chunk.blocks[idx(lx, WORLD_H - 1, lz)];
        if (!V.isOpaqueId(topId) && topSky < 15) {
          problems.push('頂層天空光不足 @' + lx + ',' + lz + '=' + topSky);
        }
      }
    }
    for (var y = 0; y < WORLD_H; y++) {
      for (var lx2 = 0; lx2 < CHUNK; lx2++) {
        for (var lz2 = 0; lz2 < CHUNK; lz2++) {
          var id = chunk.blocks[idx(lx2, y, lz2)];
          var emit = V.emissionOf(id, chunk.meta[idx(lx2, y, lz2)]);
          if (emit > 0 && getBlockLight(world, baseX + lx2, y, baseZ + lz2) < emit) {
            problems.push('發光體光照不足 @' + lx2 + ',' + y + ',' + lz2);
          }
          if (V.isOpaqueId(id) && getSky(world, baseX + lx2, y, baseZ + lz2) > 0) {
            problems.push('不透明方塊內有天空光 @' + lx2 + ',' + y + ',' + lz2);
          }
        }
      }
    }
    return { ok: problems.length === 0, problems: problems.slice(0, 20) };
  };

  /* ================= 村莊與大型結構 ================= */
  V.buildLampPost = function (world, x, y, z) {
    V.setBlock(world, x, y, z, ID.fence, 0);
    V.setBlock(world, x, y + 1, z, ID.fence, 0);
    V.setBlock(world, x, y + 2, z, ID.fence, 0);
    V.setBlock(world, x, y + 3, z, ID.glowstone, 0);
    V.setBlock(world, x, y + 4, z, ID.slab, 0);
    return { x: x, y: y, z: z };
  };
  V.buildVillage = function (world, cx, cz, opts) {
    opts = opts || {};
    var houses = opts.houses || 5;
    var built = [];
    V.ensureArea(world, V.chunkCoord(cx), V.chunkCoord(cz), 3);
    var centerY = V.heightAt(world, cx, cz);
    /* 中央水井 */
    V.buildDesertWell(world, cx, centerY + 1, cz);
    V.buildLampPost(world, cx + 4, V.heightAt(world, cx + 4, cz + 4) + 1, cz + 4);
    V.buildLampPost(world, cx - 4, V.heightAt(world, cx - 4, cz - 4) + 1, cz - 4);
    for (var i = 0; i < houses; i++) {
      var angle = (i / houses) * Math.PI * 2 + world.rng.next() * 0.4;
      var dist = 14 + world.rng.int(10);
      var hx = Math.round(cx + Math.cos(angle) * dist);
      var hz = Math.round(cz + Math.sin(angle) * dist);
      V.ensureAround(world, hx, hz, 24);
      var hy = V.heightAt(world, hx + 3, hz + 4);
      /* 整平地基 */
      for (var dx = -1; dx < 8; dx++) {
        for (var dz = -1; dz < 10; dz++) {
          for (var dy = 1; dy <= 5; dy++) {
            var cur = V.getBlock(world, hx + dx, hy + dy, hz + dz);
            if (cur && cur !== ID.air) {
              V.setBlock(world, hx + dx, hy + dy, hz + dz, ID.air, 0,
                { updateLight: false, notify: false });
            }
          }
          V.setBlock(world, hx + dx, hy, hz + dz, ID.grass, 0,
            { updateLight: false, notify: false });
        }
      }
      V.relightArea(world, hx + 3, hy, hz + 4, 24);
      built.push(V.buildHouse(world, hx, hy + 1, hz, {
        wallId: world.rng.chance(0.3) ? ID.cobblestone : ID.planks
      }));
      /* 連往中心的碎石路 */
      var steps = Math.max(Math.abs(hx - cx), Math.abs(hz - cz));
      for (var s = 0; s <= steps; s++) {
        var px = Math.round(cx + (hx - cx) * s / steps);
        var pz = Math.round(cz + (hz - cz) * s / steps);
        var py = V.heightAt(world, px, pz);
        var ground = V.getBlock(world, px, py, pz);
        if (ground === ID.grass || ground === ID.dirt) {
          V.setBlock(world, px, py, pz, ID.gravel_path, 0, { notify: false });
        }
      }
    }
    /* 農田 */
    var farmX = cx + 10;
    var farmZ = cz - 16;
    V.ensureAround(world, farmX, farmZ, 24);
    var farmY = V.heightAt(world, farmX + 4, farmZ + 4);
    V.buildFarmPlot(world, farmX, farmY, farmZ, 9, 9);
    emitEvent(world, {
      type: 'structureBuilt', kind: 'village', x: cx, y: centerY, z: cz,
      houses: built.length
    });
    return { x: cx, z: cz, houses: built };
  };
  /* 烽火台金字塔等級檢查 */
  V.beaconPyramidLevel = function (world, x, y, z) {
    var precious = {};
    [ID.iron_block, ID.gold_block, ID.diamond_block, ID.emerald_block,
     ID.netherite_block].forEach(function (id) { precious[id] = true; });
    var level = 0;
    for (var layer = 1; layer <= 4; layer++) {
      var ok = true;
      for (var dx = -layer; dx <= layer && ok; dx++) {
        for (var dz = -layer; dz <= layer && ok; dz++) {
          if (!precious[V.getBlock(world, x + dx, y - layer, z + dz)]) ok = false;
        }
      }
      if (!ok) break;
      level = layer;
    }
    return level;
  };
  /* 附魔台書櫃加成(周圍 2 格內書櫃數,上限 15) */
  V.enchantingPower = function (world, x, y, z) {
    var count = 0;
    for (var dx = -2; dx <= 2; dx++) {
      for (var dz = -2; dz <= 2; dz++) {
        if (Math.abs(dx) !== 2 && Math.abs(dz) !== 2) continue;
        for (var dy = 0; dy <= 1; dy++) {
          if (V.getBlock(world, x + dx, y + dy, z + dz) === ID.bookshelf) {
            /* 中間不可有方塊阻擋 */
            var midX = x + Math.round(dx / 2);
            var midZ = z + Math.round(dz / 2);
            if (V.getBlock(world, midX, y + dy, midZ) === ID.air) count++;
          }
        }
      }
    }
    return Math.min(15, count);
  };
  /* 世界邊界 */
  V.setWorldBorder = function (world, centerX, centerZ, size) {
    world.border = { centerX: centerX, centerZ: centerZ, size: size };
    emitEvent(world, { type: 'worldBorder', size: size });
    return world.border;
  };
  V.isInsideBorder = function (world, x, z) {
    if (!world.border) return true;
    var half = world.border.size / 2;
    return Math.abs(x - world.border.centerX) <= half &&
      Math.abs(z - world.border.centerZ) <= half;
  };
  V.borderDistance = function (world, x, z) {
    if (!world.border) return Infinity;
    var half = world.border.size / 2;
    var dx = half - Math.abs(x - world.border.centerX);
    var dz = half - Math.abs(z - world.border.centerZ);
    return Math.min(dx, dz);
  };
  /* 依點擊面決定放置 meta(火把/梯子/原木方向等) */
  V.placementMeta = function (id, face, playerYaw) {
    if (id === ID.torch || id === ID.redstone_torch || id === ID.lever ||
        id === ID.button) {
      return face === 1 ? 0 : face;
    }
    if (id === ID.ladder || id === ID.sign) {
      return (face >= 2 && face <= 5) ? face : 2;
    }
    if (V.isLogId(id) || id === ID.bamboo || id === ID.bone_block) {
      if (face === 0 || face === 1) return 0; /* 直立 */
      return (face === 4 || face === 5) ? 1 : 2; /* 橫放軸向 */
    }
    if (id === ID.slab) return face === 0 ? 8 : 0;
    if (id === ID.stairs || id === ID.furnace || id === ID.chest ||
        id === ID.pumpkin || id === ID.crafting_table) {
      var yaw = ((playerYaw || 0) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
      return Math.floor(yaw / (Math.PI / 2)) & 3;
    }
    if (id === ID.lantern) return face === 0 ? 1 : 0;
    return 0;
  };
  V.rotateMeta = function (id, meta, turns) {
    turns = ((turns || 1) % 4 + 4) % 4;
    var facing = meta & 3;
    if (id === ID.stairs || id === ID.furnace || id === ID.chest ||
        id === ID.door || id === ID.bed) {
      return (meta & ~3) | ((facing + turns) & 3);
    }
    if (id === ID.rail) return (meta & 1) ^ (turns & 1);
    return meta;
  };
  /* 複製世界(經序列化往返) */
  V.cloneWorld = function (world) {
    return V.deserializeWorld(V.serializeWorld(world));
  };
  /* 比較兩世界已修改區塊差異(除錯/同步用) */
  V.diffWorlds = function (a, b) {
    var diffs = [];
    var keys = {};
    a.chunks.forEach(function (chunk, key) { keys[key] = true; });
    b.chunks.forEach(function (chunk, key) { keys[key] = true; });
    Object.keys(keys).forEach(function (key) {
      var ca = a.chunks.get(key);
      var cb = b.chunks.get(key);
      if (!ca || !cb) {
        diffs.push({ chunk: key, kind: ca ? 'onlyA' : 'onlyB' });
        return;
      }
      var changed = 0;
      for (var i = 0; i < CHUNK_VOL; i++) {
        if (ca.blocks[i] !== cb.blocks[i] || ca.meta[i] !== cb.meta[i]) changed++;
      }
      if (changed) diffs.push({ chunk: key, kind: 'modified', blocks: changed });
    });
    return diffs;
  };
  /* 區塊完整性檢查 */
  V.validateChunk = function (world, cx, cz) {
    var chunk = world.chunks.get(chunkKey(cx, cz));
    if (!chunk) return { ok: false, problems: ['區塊未載入'] };
    var problems = [];
    if (chunk.blocks.length !== CHUNK_VOL) problems.push('blocks 長度錯誤');
    if (chunk.meta.length !== CHUNK_VOL) problems.push('meta 長度錯誤');
    if (chunk.light.length !== CHUNK_VOL) problems.push('light 長度錯誤');
    if (chunk.biomes.length !== CHUNK * CHUNK) problems.push('biomes 長度錯誤');
    for (var i = 0; i < chunk.blocks.length; i++) {
      if (chunk.blocks[i] >= V.BLOCK_COUNT) {
        problems.push('未知方塊 id ' + chunk.blocks[i] + ' @' + i);
        break;
      }
    }
    var lightCheck = V.validateChunkLight(world, cx, cz);
    problems = problems.concat(lightCheck.problems);
    return { ok: problems.length === 0, problems: problems };
  };

  /* 世界摘要(zh-TW,UI 顯示用) */
  V.worldSummaryZh = function (world) {
    var stats = V.worldStats(world);
    var weatherZh = { clear: '晴天', rain: '雨天', thunder: '雷雨' }[world.weather];
    var modeZh = world.mode === 'creative' ? '創造模式' : '生存模式';
    var lines = [
      '世界:' + world.name + '(' + modeZh + ')',
      '種子:' + world.seed,
      '時間:第 ' + world.day + ' 天 ' + stats.timeString +
        (V.isNight(world) ? '(夜晚)' : '(白天)'),
      '天氣:' + weatherZh,
      '已載入區塊:' + stats.loadedChunks +
        '(已修改 ' + stats.modifiedChunks + ')',
      '實體:' + stats.entities + '、方塊實體:' + stats.blockEntities,
      '放置方塊:' + stats.stats.blocksPlaced +
        '、破壞方塊:' + stats.stats.blocksBroken,
      '爆炸次數:' + stats.stats.explosions +
        '、種出樹木:' + stats.stats.treesGrown,
      '遊玩時間:' + Math.floor(world.playTicks / V.TICKS_PER_SECOND / 60) + ' 分鐘'
    ];
    return lines.join('\n');
  };
  /* 依種子字串建立世界名稱建議 */
  V.suggestWorldName = function (seed) {
    var prefixes = ['翠谷', '雲端', '星野', '霧島', '楓林', '潮汐', '曙光', '月影'];
    var suffixes = ['之地', '世界', '大陸', '之境', '原野', '群島'];
    var h = V.hashSeed(seed);
    return prefixes[h % prefixes.length] +
      suffixes[Math.floor(h / 8) % suffixes.length];
  };

  V.WORLD_API_VERSION = 1;
})();
