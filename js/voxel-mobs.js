/* WhiskyBoss Everything — Voxelcraft 生物系統 (voxel-mobs.js)
 *
 * 生物定義、AI 狀態機、A* 尋路-lite、生成規則、戰鬥、掉落、
 * 繁殖/馴服/交易、Boss-lite 與序列化。純邏輯、零外部相依，
 * 可在 Node 以 stub world 單獨測試（不碰 DOM）。
 *
 * 載入順序：voxel-blocks, voxel-gen, voxel-world, voxel-physics,
 * voxel-craft, voxel-redstone, voxel-mobs, voxel-player,
 * voxel-render, voxel-ui。本檔對前置模組一律防禦式存取：
 *   - world.getBlock(x,y,z) / world.isSolidAt(x,y,z)（可缺）
 *   - world.getLight(x,y,z) -> {sky,block} 或數字（可缺）
 *   - world.getBiome(x,z) / world.biomeAt(x,z)（可缺）
 *   - V.moveEntity(world, entity, dt)（可缺，缺時用內建物理）
 *   - V.createProjectile(spec) / V.explode(world,x,y,z,power,source)
 *     （可缺，缺時改發 event 給上層處理）
 *   - V.BLOCKS[id] 屬性表（可缺，缺時用內建方塊性質表）
 *
 * 座標約定：entity.x/y/z 為腳底中心；yaw=0 朝 +Z，順時針為正
 * （yaw = atan2(dx, dz)）。時間約定：0..24000 tick，
 * 0 日出、6000 正午、12000 日落、18000 午夜；也接受 0..1 分數。
 */
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var V = KOS.voxel || (KOS.voxel = {});

  /* ================================================================
   * 1. 基礎工具
   * ================================================================ */

  var PI = Math.PI;
  var TAU = PI * 2;

  function clamp(v, lo, hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function num(v, fallback) {
    return isNum(v) ? v : fallback;
  }

  /* 角度正規化到 [-PI, PI) */
  function wrapAngle(a) {
    a = a % TAU;
    if (a >= PI) a -= TAU;
    if (a < -PI) a += TAU;
    return a;
  }

  function angleDiff(from, to) {
    return wrapAngle(to - from);
  }

  /* 朝目標角度平滑轉向，maxStep 為本 tick 最大轉幅（弧度） */
  function turnTowards(current, target, maxStep) {
    var d = angleDiff(current, target);
    if (Math.abs(d) <= maxStep) return wrapAngle(target);
    return wrapAngle(current + (d > 0 ? maxStep : -maxStep));
  }

  function dist2(ax, ay, az, bx, by, bz) {
    var dx = ax - bx;
    var dy = ay - by;
    var dz = az - bz;
    return dx * dx + dy * dy + dz * dz;
  }

  function dist(ax, ay, az, bx, by, bz) {
    return Math.sqrt(dist2(ax, ay, az, bx, by, bz));
  }

  function distXZ(ax, az, bx, bz) {
    var dx = ax - bx;
    var dz = az - bz;
    return Math.sqrt(dx * dx + dz * dz);
  }

  function yawTo(fromX, fromZ, toX, toZ) {
    return Math.atan2(toX - fromX, toZ - fromZ);
  }

  function pitchTo(fromX, fromY, fromZ, toX, toY, toZ) {
    var dx = toX - fromX;
    var dz = toZ - fromZ;
    var dy = toY - fromY;
    var horiz = Math.sqrt(dx * dx + dz * dz);
    return Math.atan2(dy, horiz);
  }

  function eyeY(e) {
    return e.y + (e.height || 1.8) * 0.85;
  }

  function centerY(e) {
    return e.y + (e.height || 1.8) * 0.5;
  }

  /* 可種子的 RNG（mulberry32）；rng 參數可為函式、種子數字或 undefined */
  function makeRng(seed) {
    var s = (seed >>> 0) || 0x9e3779b9;
    return function () {
      s = (s + 0x6d2b79f5) >>> 0;
      var t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function resolveRng(rng) {
    if (typeof rng === 'function') return rng;
    if (isNum(rng)) return makeRng(Math.floor(rng));
    return Math.random;
  }

  function rand(ctx) {
    if (ctx && typeof ctx.rng === 'function') return ctx.rng();
    return Math.random();
  }

  function randRange(rngFn, lo, hi) {
    return lo + rngFn() * (hi - lo);
  }

  function randInt(rngFn, lo, hi) {
    /* 含上下界 */
    return lo + Math.floor(rngFn() * (hi - lo + 1));
  }

  function pick(rngFn, arr) {
    if (!arr || arr.length === 0) return null;
    return arr[Math.floor(rngFn() * arr.length) % arr.length];
  }

  function pickWeighted(rngFn, entries) {
    var total = 0;
    var i;
    for (i = 0; i < entries.length; i++) total += Math.max(0, entries[i].weight || 0);
    if (total <= 0) return null;
    var roll = rngFn() * total;
    for (i = 0; i < entries.length; i++) {
      roll -= Math.max(0, entries[i].weight || 0);
      if (roll <= 0) return entries[i];
    }
    return entries[entries.length - 1];
  }

  function shuffle(rngFn, arr) {
    var out = arr.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(rngFn() * (i + 1));
      var tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  function hashString(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function deepClone(obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) {
      var arr = [];
      for (var i = 0; i < obj.length; i++) arr.push(deepClone(obj[i]));
      return arr;
    }
    var out = {};
    for (var k in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, k)) out[k] = deepClone(obj[k]);
    }
    return out;
  }

  /* ================================================================
   * 2. 方塊 / 物品 / 難度常數（與共享契約一致）
   * ================================================================ */

  var BLOCK = {
    air: 0, stone: 1, grass: 2, dirt: 3, cobblestone: 4, planks: 5,
    log: 6, leaves: 7, sand: 8, gravel: 9, glass: 10, bedrock: 11,
    water: 12, lava: 13, snow: 22, chest: 30, torch: 31,
    glowstone: 34, wheat_crop: 45, farmland: 46, door: 47,
    fence: 49, bed: 59, cactus: 60, magma_block: 61, flower: 62,
    tall_grass: 63, sandstone: 64, ice: 65, soul_sand: 66,
    netherrack: 67, end_stone: 68, obsidian: 69, pumpkin: 70,
    melon: 71, hay_bale: 72, wool: 73, bookshelf: 74, crafting_table: 75,
    furnace: 76, anvil: 77, beehive: 78, bee_nest: 79, turtle_egg: 80,
    cobweb: 81, fire: 82, portal: 83, barrier: 84
  };
  V.BLOCK_IDS = BLOCK;

  /* 內建方塊性質（V.BLOCKS 缺席或未涵蓋時的 fallback） */
  var NON_SOLID = {};
  [BLOCK.air, BLOCK.water, BLOCK.lava, BLOCK.torch, BLOCK.wheat_crop,
   BLOCK.door, BLOCK.flower, BLOCK.tall_grass, BLOCK.cobweb,
   BLOCK.fire, BLOCK.portal].forEach(function (id) { NON_SOLID[id] = true; });

  var HAZARD_BLOCKS = {};
  HAZARD_BLOCKS[BLOCK.lava] = 'lava';
  HAZARD_BLOCKS[BLOCK.cactus] = 'cactus';
  HAZARD_BLOCKS[BLOCK.magma_block] = 'magma';
  HAZARD_BLOCKS[BLOCK.fire] = 'fire';

  var SLOW_BLOCKS = {};
  SLOW_BLOCKS[BLOCK.soul_sand] = 0.4;
  SLOW_BLOCKS[BLOCK.cobweb] = 0.25;
  SLOW_BLOCKS[BLOCK.water] = 0.55;
  SLOW_BLOCKS[BLOCK.honeycomb] = 0.5;

  /* 掉落物白名單（共享契約的 item ids） */
  var DROP_ITEMS = [
    'leather', 'beef', 'porkchop', 'chicken', 'feather', 'wool',
    'string', 'bone', 'gunpowder', 'rotten_flesh', 'arrow',
    'ender_pearl', 'slimeball', 'egg', 'milk_bucket', 'iron_ingot',
    'gold_ingot', 'emerald', 'wheat', 'carrot', 'potato', 'apple',
    'spider_eye', 'blaze_rod', 'ghast_tear', 'magma_cream',
    'prismarine_shard', 'cod', 'salmon', 'ink_sac', 'rabbit_hide',
    'mutton', 'honeycomb', 'phantom_membrane', 'trident',
    'nautilus_shell', 'heart_of_the_sea', 'totem_of_undying',
    'saddle', 'name_tag', 'music_disc', 'experience_bottle'
  ];
  var DROP_ITEM_SET = {};
  DROP_ITEMS.forEach(function (id) { DROP_ITEM_SET[id] = true; });
  V.DROP_ITEMS = DROP_ITEMS.slice();

  function isValidDropItem(id) {
    return !!DROP_ITEM_SET[id];
  }
  V.isValidDropItem = isValidDropItem;

  /* 難度：傷害倍率、飢餓倍率、敵對生成、特殊行為開關 */
  V.DIFFICULTY = {
    peaceful: {
      id: 'peaceful', zh: '和平', damageMul: 0, hungerMul: 0,
      hostileSpawn: false, mobGriefing: false, regen: true,
      reinforcementChance: 0, equipmentChance: 0
    },
    easy: {
      id: 'easy', zh: '簡單', damageMul: 0.5, hungerMul: 0.7,
      hostileSpawn: true, mobGriefing: true, regen: false,
      reinforcementChance: 0.02, equipmentChance: 0.02
    },
    normal: {
      id: 'normal', zh: '普通', damageMul: 1, hungerMul: 1,
      hostileSpawn: true, mobGriefing: true, regen: false,
      reinforcementChance: 0.05, equipmentChance: 0.06
    },
    hard: {
      id: 'hard', zh: '困難', damageMul: 1.5, hungerMul: 1.4,
      hostileSpawn: true, mobGriefing: true, regen: false,
      reinforcementChance: 0.1, equipmentChance: 0.12
    }
  };

  function difficultyOf(world, ctx) {
    var id = null;
    if (ctx && ctx.difficulty) id = ctx.difficulty;
    else if (world && world.difficulty) id = world.difficulty;
    if (id && typeof id === 'object' && id.damageMul !== undefined) return id;
    return V.DIFFICULTY[id] || V.DIFFICULTY.normal;
  }
  V.difficultyOf = difficultyOf;

  /* 羊毛顏色（16 色，權重近似原版自然生成比例） */
  V.WOOL_COLORS = [
    { id: 'white', zh: '白色', hex: '#e8e8e8', weight: 81 },
    { id: 'gray', zh: '灰色', hex: '#474f52', weight: 5 },
    { id: 'light_gray', zh: '淺灰色', hex: '#9d9d97', weight: 5 },
    { id: 'black', zh: '黑色', hex: '#1d1d21', weight: 5 },
    { id: 'brown', zh: '棕色', hex: '#835432', weight: 3 },
    { id: 'pink', zh: '粉紅色', hex: '#f38baa', weight: 0.16 },
    { id: 'red', zh: '紅色', hex: '#b02e26', weight: 0.1 },
    { id: 'orange', zh: '橘色', hex: '#f9801d', weight: 0.1 },
    { id: 'yellow', zh: '黃色', hex: '#fed83d', weight: 0.1 },
    { id: 'lime', zh: '黃綠色', hex: '#80c71f', weight: 0.1 },
    { id: 'green', zh: '綠色', hex: '#5e7c16', weight: 0.1 },
    { id: 'cyan', zh: '青色', hex: '#169c9c', weight: 0.1 },
    { id: 'light_blue', zh: '淺藍色', hex: '#3ab3da', weight: 0.1 },
    { id: 'blue', zh: '藍色', hex: '#3c44aa', weight: 0.1 },
    { id: 'purple', zh: '紫色', hex: '#8932b8', weight: 0.1 },
    { id: 'magenta', zh: '洋紅色', hex: '#c74ebd', weight: 0.1 }
  ];

  V.HORSE_COLORS = [
    { id: 'white', zh: '白色', hex: '#e6e0d8' },
    { id: 'creamy', zh: '奶油色', hex: '#d9c49a' },
    { id: 'chestnut', zh: '栗色', hex: '#8a5a33' },
    { id: 'brown', zh: '棕色', hex: '#6b4423' },
    { id: 'black', zh: '黑色', hex: '#2b2320' },
    { id: 'gray', zh: '灰色', hex: '#7a7a7a' },
    { id: 'dark_brown', zh: '深棕色', hex: '#4a2f1d' }
  ];

  V.HORSE_MARKINGS = ['none', 'white_socks', 'white_field', 'white_dots', 'black_dots'];

  V.CAT_VARIANTS = [
    { id: 'tabby', zh: '虎斑', hex: '#c98a4b' },
    { id: 'tuxedo', zh: '賓士', hex: '#2e2e2e' },
    { id: 'red', zh: '橘貓', hex: '#d97b2f' },
    { id: 'siamese', zh: '暹羅', hex: '#e3d5c0' },
    { id: 'british_shorthair', zh: '英國短毛', hex: '#8d99ae' },
    { id: 'calico', zh: '三花', hex: '#e8e0d0' },
    { id: 'persian', zh: '波斯', hex: '#f2ead8' },
    { id: 'ragdoll', zh: '布偶', hex: '#d8c8b8' },
    { id: 'white', zh: '白貓', hex: '#f5f5f5' },
    { id: 'jellie', zh: '灰白', hex: '#b8b8b8' },
    { id: 'black', zh: '黑貓', hex: '#1c1c1c' }
  ];

  V.FOX_VARIANTS = [
    { id: 'red', zh: '紅狐', hex: '#d96f32' },
    { id: 'snow', zh: '雪狐', hex: '#eef2f5' }
  ];

  V.RABBIT_VARIANTS = [
    { id: 'brown', zh: '棕色', hex: '#8a6a4a' },
    { id: 'white', zh: '白色', hex: '#f0f0f0' },
    { id: 'black', zh: '黑色', hex: '#26221f' },
    { id: 'white_splotched', zh: '黑白斑', hex: '#d8d8d8' },
    { id: 'gold', zh: '金色', hex: '#c9a227' },
    { id: 'salt', zh: '椒鹽', hex: '#9a938a' }
  ];

  V.LLAMA_COLORS = [
    { id: 'creamy', zh: '奶油色', hex: '#e0d3b8' },
    { id: 'white', zh: '白色', hex: '#f2f2f2' },
    { id: 'brown', zh: '棕色', hex: '#7a5230' },
    { id: 'gray', zh: '灰色', hex: '#8a8a8a' }
  ];

  /* 村民職業與交易表（in/out 用契約 item ids + emerald） */
  V.VILLAGER_PROFESSIONS = [
    { id: 'farmer', zh: '農夫', block: BLOCK.composter || 90, color: '#7a9a3d',
      trades: [
        { give: { id: 'wheat', count: 20 }, get: { id: 'emerald', count: 1 }, xp: 2 },
        { give: { id: 'carrot', count: 22 }, get: { id: 'emerald', count: 1 }, xp: 2 },
        { give: { id: 'potato', count: 26 }, get: { id: 'emerald', count: 1 }, xp: 2 },
        { give: { id: 'emerald', count: 1 }, get: { id: 'apple', count: 4 }, xp: 1 },
        { give: { id: 'emerald', count: 3 }, get: { id: 'golden_carrot', count: 3 }, xp: 5 }
      ] },
    { id: 'librarian', zh: '圖書管理員', block: 91, color: '#b8a888',
      trades: [
        { give: { id: 'paper', count: 24 }, get: { id: 'emerald', count: 1 }, xp: 2 },
        { give: { id: 'emerald', count: 9 }, get: { id: 'bookshelf', count: 1 }, xp: 5 },
        { give: { id: 'emerald', count: 5 }, get: { id: 'name_tag', count: 1 }, xp: 10 },
        { give: { id: 'emerald', count: 20 }, get: { id: 'music_disc', count: 1 }, xp: 15 }
      ] },
    { id: 'cleric', zh: '牧師', block: 92, color: '#6a4a8a',
      trades: [
        { give: { id: 'rotten_flesh', count: 32 }, get: { id: 'emerald', count: 1 }, xp: 2 },
        { give: { id: 'emerald', count: 1 }, get: { id: 'experience_bottle', count: 1 }, xp: 3 },
        { give: { id: 'gold_ingot', count: 3 }, get: { id: 'emerald', count: 1 }, xp: 5 },
        { give: { id: 'emerald', count: 4 }, get: { id: 'ender_pearl', count: 1 }, xp: 10 }
      ] },
    { id: 'armorer', zh: '盔甲匠', block: 93, color: '#5a5a5a',
      trades: [
        { give: { id: 'iron_ingot', count: 4 }, get: { id: 'emerald', count: 1 }, xp: 2 },
        { give: { id: 'emerald', count: 7 }, get: { id: 'iron_helmet', count: 1 }, xp: 5 },
        { give: { id: 'emerald', count: 15 }, get: { id: 'diamond_chestplate', count: 1 }, xp: 15 }
      ] },
    { id: 'weaponsmith', zh: '武器匠', block: 94, color: '#4a4a52',
      trades: [
        { give: { id: 'iron_ingot', count: 4 }, get: { id: 'emerald', count: 1 }, xp: 2 },
        { give: { id: 'emerald', count: 7 }, get: { id: 'iron_sword', count: 1 }, xp: 5 },
        { give: { id: 'emerald', count: 13 }, get: { id: 'diamond_axe', count: 1 }, xp: 15 }
      ] },
    { id: 'butcher', zh: '屠夫', block: 95, color: '#a84a4a',
      trades: [
        { give: { id: 'porkchop', count: 7 }, get: { id: 'emerald', count: 1 }, xp: 2 },
        { give: { id: 'chicken', count: 14 }, get: { id: 'emerald', count: 1 }, xp: 2 },
        { give: { id: 'beef', count: 10 }, get: { id: 'emerald', count: 1 }, xp: 2 },
        { give: { id: 'emerald', count: 1 }, get: { id: 'mutton', count: 5 }, xp: 1 }
      ] },
    { id: 'fisherman', zh: '漁夫', block: 96, color: '#4a7a9a',
      trades: [
        { give: { id: 'cod', count: 15 }, get: { id: 'emerald', count: 1 }, xp: 2 },
        { give: { id: 'salmon', count: 13 }, get: { id: 'emerald', count: 1 }, xp: 2 },
        { give: { id: 'emerald', count: 1 }, get: { id: 'cod', count: 6 }, xp: 1 }
      ] },
    { id: 'shepherd', zh: '牧羊人', block: 97, color: '#c9b896',
      trades: [
        { give: { id: 'wool', count: 18 }, get: { id: 'emerald', count: 1 }, xp: 2 },
        { give: { id: 'emerald', count: 2 }, get: { id: 'wool', count: 1 }, xp: 1 },
        { give: { id: 'emerald', count: 3 }, get: { id: 'bed', count: 1 }, xp: 5 }
      ] },
    { id: 'leatherworker', zh: '皮革匠', block: 98, color: '#8a5a33',
      trades: [
        { give: { id: 'leather', count: 6 }, get: { id: 'emerald', count: 1 }, xp: 2 },
        { give: { id: 'rabbit_hide', count: 4 }, get: { id: 'emerald', count: 1 }, xp: 2 },
        { give: { id: 'emerald', count: 7 }, get: { id: 'saddle', count: 1 }, xp: 10 }
      ] },
    { id: 'fletcher', zh: '製箭師', block: 99, color: '#7a6a4a',
      trades: [
        { give: { id: 'feather', count: 24 }, get: { id: 'emerald', count: 1 }, xp: 2 },
        { give: { id: 'emerald', count: 1 }, get: { id: 'arrow', count: 16 }, xp: 1 },
        { give: { id: 'emerald', count: 2 }, get: { id: 'bow', count: 1 }, xp: 5 }
      ] },
    { id: 'cartographer', zh: '製圖師', block: 100, color: '#a88a5a',
      trades: [
        { give: { id: 'paper', count: 24 }, get: { id: 'emerald', count: 1 }, xp: 2 },
        { give: { id: 'emerald', count: 7 }, get: { id: 'map', count: 1 }, xp: 5 }
      ] },
    { id: 'mason', zh: '石匠', block: 101, color: '#9a9a9a',
      trades: [
        { give: { id: 'emerald', count: 1 }, get: { id: 'brick', count: 10 }, xp: 1 },
        { give: { id: 'emerald', count: 1 }, get: { id: 'quartz_block', count: 1 }, xp: 5 }
      ] },
    { id: 'toolsmith', zh: '工具匠', block: 102, color: '#6a6a72',
      trades: [
        { give: { id: 'iron_ingot', count: 4 }, get: { id: 'emerald', count: 1 }, xp: 2 },
        { give: { id: 'emerald', count: 5 }, get: { id: 'iron_pickaxe', count: 1 }, xp: 5 }
      ] },
    { id: 'nitwit', zh: '傻子', block: 0, color: '#6a8a5a', trades: [] },
    { id: 'unemployed', zh: '無業', block: 0, color: '#8a7a5a', trades: [] }
  ];

  /* 誘惑食物（手持時跟隨）與繁殖食物 */
  V.TEMPT_FOODS = {
    pig: ['carrot', 'potato', 'beetroot'],
    cow: ['wheat'],
    sheep: ['wheat'],
    chicken: ['wheat_seeds', 'beetroot_seeds', 'melon_seeds', 'pumpkin_seeds'],
    rabbit: ['carrot', 'golden_carrot', 'dandelion'],
    horse: ['apple', 'golden_carrot', 'golden_apple', 'sugar', 'wheat'],
    donkey: ['apple', 'golden_carrot', 'golden_apple', 'sugar', 'wheat'],
    wolf: ['beef', 'porkchop', 'chicken', 'mutton', 'rabbit'],
    cat: ['cod', 'salmon'],
    ocelot: ['cod', 'salmon'],
    fox: ['sweet_berries', 'glow_berries'],
    bee: ['flower', 'dandelion', 'poppy'],
    turtle: ['seagrass'],
    llama: ['hay_bale', 'wheat'],
    villager: []
  };

  V.BREED_FOODS = {
    pig: ['carrot', 'potato', 'beetroot'],
    cow: ['wheat'],
    sheep: ['wheat'],
    chicken: ['wheat_seeds', 'beetroot_seeds', 'melon_seeds', 'pumpkin_seeds'],
    rabbit: ['carrot', 'golden_carrot', 'dandelion'],
    horse: ['golden_carrot', 'golden_apple'],
    donkey: ['golden_carrot', 'golden_apple'],
    wolf: ['beef', 'porkchop', 'chicken', 'mutton', 'rabbit'],
    cat: ['cod', 'salmon'],
    fox: ['sweet_berries', 'glow_berries'],
    bee: ['flower', 'dandelion', 'poppy'],
    turtle: ['seagrass'],
    llama: ['hay_bale'],
    villager: ['bread', 'carrot', 'potato', 'beetroot']
  };

  /* 治療 / 馴服 / 特殊餵食 */
  V.HEAL_FOODS = {
    wolf: { beef: 8, porkchop: 8, chicken: 6, mutton: 6, rabbit: 5, rotten_flesh: 4 },
    cat: { cod: 4, salmon: 4 },
    horse: { apple: 3, wheat: 2, sugar: 1, golden_carrot: 4, golden_apple: 10 },
    donkey: { apple: 3, wheat: 2, sugar: 1, golden_carrot: 4, golden_apple: 10 }
  };

  /* 天敵關係：key 會逃離 value 中的生物 */
  V.PREDATORS = {
    sheep: ['wolf'],
    pig: ['wolf'],
    chicken: ['fox', 'ocelot', 'cat'],
    rabbit: ['wolf', 'fox', 'cat', 'ocelot'],
    turtle: ['zombie', 'drowned', 'husk'],
    villager: ['zombie', 'husk', 'drowned', 'pillager', 'vindicator',
      'evoker', 'ravager', 'witch', 'vex'],
    wandering_trader: ['zombie', 'pillager', 'vindicator', 'evoker', 'ravager'],
    creeper: ['cat', 'ocelot'],
    phantom: ['cat'],
    cod: ['cod'], /* 占位避免空表；實際掠食見 HUNT_TARGETS */
    bee: []
  };

  /* 主動獵食目標（非玩家） */
  V.HUNT_TARGETS = {
    wolf: ['sheep', 'rabbit', 'fox', 'skeleton', 'stray'],
    fox: ['chicken', 'rabbit', 'cod', 'salmon'],
    cat: ['rabbit', 'chicken'],
    ocelot: ['chicken', 'rabbit'],
    iron_golem: ['zombie', 'husk', 'drowned', 'skeleton', 'stray',
      'creeper', 'spider', 'cave_spider', 'witch', 'pillager',
      'vindicator', 'evoker', 'ravager', 'slime', 'magma_cube',
      'blaze', 'phantom', 'enderman'],
    snow_golem: ['zombie', 'husk', 'skeleton', 'stray', 'creeper',
      'spider', 'cave_spider', 'witch', 'pillager', 'slime'],
    zombie: ['villager', 'wandering_trader', 'iron_golem', 'turtle'],
    husk: ['villager', 'wandering_trader', 'iron_golem'],
    drowned: ['villager', 'wandering_trader', 'turtle'],
    pillager: ['villager', 'wandering_trader', 'iron_golem'],
    vindicator: ['villager', 'wandering_trader', 'iron_golem'],
    evoker: ['villager', 'wandering_trader', 'iron_golem'],
    ravager: ['villager', 'wandering_trader', 'iron_golem'],
    witch: ['villager', 'wandering_trader'],
    warden: ['villager', 'wandering_trader', 'iron_golem', 'wolf',
      'cat', 'pig', 'cow', 'sheep', 'chicken']
  };

  /* 狀態效果定義：tick 間隔與行為 */
  V.EFFECTS = {
    poison: { zh: '中毒', color: '#4e9331', harmful: true },
    regeneration: { zh: '生命回復', color: '#cd5cab', harmful: false },
    slowness: { zh: '緩速', color: '#5a6c81', harmful: true },
    speed: { zh: '加速', color: '#7cafc6', harmful: false },
    weakness: { zh: '虛弱', color: '#484d48', harmful: true },
    strength: { zh: '力量', color: '#932423', harmful: false },
    wither: { zh: '凋零', color: '#352a27', harmful: true },
    fire_resistance: { zh: '抗火', color: '#e49a3a', harmful: false },
    invisibility: { zh: '隱形', color: '#f6f6f6', harmful: false },
    darkness: { zh: '黑暗', color: '#1a1a2e', harmful: true },
    levitation: { zh: '飄浮', color: '#ceffff', harmful: true },
    glowing: { zh: '發光', color: '#f5f5a0', harmful: false },
    absorption: { zh: '傷害吸收', color: '#2552a5', harmful: false },
    resistance: { zh: '抗性提升', color: '#99453a', harmful: false },
    water_breathing: { zh: '水下呼吸', color: '#98d0c0', harmful: false },
    hunger: { zh: '飢餓', color: '#587653', harmful: true },
    nausea: { zh: '反胃', color: '#551d4a', harmful: true },
    blindness: { zh: '失明', color: '#1f1f23', harmful: true }
  };

  /* ================================================================
   * 3. 模型部位（renderer 用：盒子 + 顏色 + 樞軸）
   * part: {name, x,y,z（相對腳底中心，+Z 為前方）, sx,sy,sz,
   *        color, pivot:[x,y,z]|null, swing:'leg'|'arm'|'wing'|
   *        'tail'|'head'|'ear'|null, phase: 擺動相位偏移}
   * ================================================================ */

  function part(name, x, y, z, sx, sy, sz, color, swing, phase) {
    return {
      name: name, x: x, y: y, z: z, sx: sx, sy: sy, sz: sz,
      color: color, swing: swing || null, phase: phase || 0,
      pivot: swing ? [x, y + sy / 2, z] : null
    };
  }

  function legs4(w, legH, legW, bodyY, bodyLen, color, hoofColor) {
    var parts = [];
    var xs = [-w / 2 + legW / 2, w / 2 - legW / 2];
    var zs = [bodyLen / 2 - legW / 2 - 0.04, -bodyLen / 2 + legW / 2 + 0.04];
    var names = [['leg_fl', 'leg_fr'], ['leg_bl', 'leg_br']];
    for (var zi = 0; zi < 2; zi++) {
      for (var xi = 0; xi < 2; xi++) {
        var phase = (zi === 0) === (xi === 0) ? 0 : PI;
        parts.push(part(names[zi][xi], xs[xi], legH / 2, zs[zi],
          legW, legH, legW, color, 'leg', phase));
        if (hoofColor) {
          parts.push(part(names[zi][xi] + '_hoof', xs[xi], 0.04, zs[zi] + 0.01,
            legW + 0.02, 0.08, legW + 0.02, hoofColor, 'leg', phase));
        }
      }
    }
    return parts;
  }

  function quadrupedModel(o) {
    /* o: {body, belly, head, snout, leg, hoof, ear, tail, wool,
           w, h, len, legH, headSize, snoutLen, ears, horns, mane} */
    var w = o.w || 0.7;
    var len = o.len || 1.0;
    var legH = o.legH || 0.45;
    var bodyH = (o.h || 0.9) - legH;
    var bodyY = legH + bodyH / 2;
    var hs = o.headSize || 0.42;
    var parts = legs4(w, legH, o.legW || 0.18, bodyY, len, o.leg || o.body, o.hoof);
    parts.push(part('body', 0, bodyY, 0, w, bodyH, len, o.body));
    if (o.belly) {
      parts.push(part('belly', 0, legH + 0.06, 0, w - 0.08, 0.14, len - 0.12, o.belly));
    }
    if (o.wool) {
      parts.push(part('wool', 0, bodyY + 0.04, 0, w + 0.22, bodyH + 0.18,
        len + 0.16, o.wool));
    }
    if (o.mane) {
      parts.push(part('mane', 0, bodyY + bodyH / 2 + 0.12, len / 2 - 0.18,
        0.14, 0.5, 0.55, o.mane));
    }
    var headY = o.headY !== undefined ? o.headY : bodyY + bodyH * 0.28;
    var headZ = len / 2 + hs / 2 - 0.04;
    parts.push(part('head', 0, headY, headZ, hs, hs, hs, o.head || o.body, 'head'));
    if (o.snoutLen) {
      parts.push(part('snout', 0, headY - hs * 0.14, headZ + hs / 2 + o.snoutLen / 2 - 0.02,
        hs * 0.58, hs * 0.46, o.snoutLen, o.snout || o.head || o.body, 'head'));
      parts.push(part('nose', 0, headY - hs * 0.08,
        headZ + hs / 2 + o.snoutLen - 0.01,
        hs * 0.4, hs * 0.3, 0.04, o.nose || '#2b2b2b', 'head'));
    }
    if (o.ears) {
      var earH = o.earH || 0.18;
      parts.push(part('ear_l', -hs / 2 + 0.06, headY + hs / 2 + earH / 2 - 0.03,
        headZ - 0.04, 0.1, earH, 0.05, o.ear || o.head || o.body, 'ear'));
      parts.push(part('ear_r', hs / 2 - 0.06, headY + hs / 2 + earH / 2 - 0.03,
        headZ - 0.04, 0.1, earH, 0.05, o.ear || o.head || o.body, 'ear'));
    }
    if (o.horns) {
      parts.push(part('horn_l', -hs / 2 - 0.05, headY + hs * 0.3, headZ,
        0.09, 0.22, 0.09, o.horns, 'head'));
      parts.push(part('horn_r', hs / 2 + 0.05, headY + hs * 0.3, headZ,
        0.09, 0.22, 0.09, o.horns, 'head'));
    }
    if (o.udder) {
      parts.push(part('udder', 0, legH - 0.02, -len / 2 + 0.28,
        0.34, 0.2, 0.3, o.udder));
    }
    if (o.tail !== null) {
      var tailLen = o.tailLen || 0.4;
      parts.push(part('tail', 0, bodyY + bodyH * 0.22, -len / 2 - tailLen / 2 + 0.05,
        o.tailW || 0.12, o.tailW || 0.12, tailLen,
        o.tail || o.body, 'tail'));
    }
    /* 眼睛（renderer 可略過小部位） */
    parts.push(part('eye_l', -hs * 0.26, headY + hs * 0.12, headZ + hs / 2 + 0.005,
      0.07, 0.09, 0.02, o.eye || '#1a1a1a', 'head'));
    parts.push(part('eye_r', hs * 0.26, headY + hs * 0.12, headZ + hs / 2 + 0.005,
      0.07, 0.09, 0.02, o.eye || '#1a1a1a', 'head'));
    return parts;
  }

  function bipedModel(o) {
    /* o: {skin, shirt, pants, shoes, hair, hat, w,h, armW, robe,
           nose, ears, armsForward, bulky} */
    var h = o.h || 1.95;
    var w = o.w || 0.6;
    var legH = h * 0.46;
    var torsoH = h * 0.3;
    var headS = h * 0.24;
    var armW = o.armW || 0.16;
    var parts = [];
    if (o.robe) {
      parts.push(part('robe', 0, legH * 0.55, 0, w + 0.1, legH * 1.1, 0.42, o.robe));
    } else {
      parts.push(part('leg_l', -w / 4, legH / 2, 0, w / 2 - 0.03, legH, 0.24,
        o.pants || o.shirt, 'leg', 0));
      parts.push(part('leg_r', w / 4, legH / 2, 0, w / 2 - 0.03, legH, 0.24,
        o.pants || o.shirt, 'leg', PI));
      if (o.shoes) {
        parts.push(part('shoe_l', -w / 4, 0.05, 0.03, w / 2 - 0.02, 0.1, 0.3,
          o.shoes, 'leg', 0));
        parts.push(part('shoe_r', w / 4, 0.05, 0.03, w / 2 - 0.02, 0.1, 0.3,
          o.shoes, 'leg', PI));
      }
    }
    var torsoY = legH + torsoH / 2;
    parts.push(part('torso', 0, torsoY, 0, w, torsoH, 0.32, o.shirt));
    if (o.belt) {
      parts.push(part('belt', 0, legH + 0.05, 0, w + 0.03, 0.1, 0.35, o.belt));
    }
    var armLen = torsoH + legH * 0.32;
    var armY = torsoY + torsoH / 2 - armLen / 2;
    var armSwing = o.armsForward ? 'arm_forward' : 'arm';
    parts.push(part('arm_l', -w / 2 - armW / 2, armY, 0, armW, armLen, armW,
      o.sleeve || o.shirt, armSwing, PI));
    parts.push(part('arm_r', w / 2 + armW / 2, armY, 0, armW, armLen, armW,
      o.sleeve || o.shirt, armSwing, 0));
    parts.push(part('hand_l', -w / 2 - armW / 2, armY - armLen / 2 + 0.07, 0,
      armW - 0.02, 0.16, armW - 0.02, o.skin, armSwing, PI));
    parts.push(part('hand_r', w / 2 + armW / 2, armY - armLen / 2 + 0.07, 0,
      armW - 0.02, 0.16, armW - 0.02, o.skin, armSwing, 0));
    var headY = legH + torsoH + headS / 2;
    parts.push(part('head', 0, headY, 0, headS, headS, headS, o.skin, 'head'));
    if (o.hair) {
      parts.push(part('hair', 0, headY + headS * 0.34, -0.02,
        headS + 0.04, headS * 0.36, headS + 0.04, o.hair, 'head'));
    }
    if (o.hat) {
      parts.push(part('hat', 0, headY + headS * 0.42, 0,
        headS + 0.1, headS * 0.3, headS + 0.1, o.hat, 'head'));
      parts.push(part('hat_brim', 0, headY + headS * 0.3, 0,
        headS + 0.34, 0.05, headS + 0.34, o.hat, 'head'));
    }
    if (o.nose) {
      parts.push(part('nose', 0, headY - headS * 0.18, headS / 2 + 0.05,
        0.11, 0.3, 0.1, o.skin, 'head'));
    }
    if (o.ears) {
      parts.push(part('ear_l', -headS / 2 - 0.03, headY, 0, 0.06, 0.16, 0.1,
        o.skin, 'head'));
      parts.push(part('ear_r', headS / 2 + 0.03, headY, 0, 0.06, 0.16, 0.1,
        o.skin, 'head'));
    }
    parts.push(part('eye_l', -headS * 0.24, headY + headS * 0.06, headS / 2 + 0.005,
      0.08, 0.08, 0.02, o.eye || '#2a4a2a', 'head'));
    parts.push(part('eye_r', headS * 0.24, headY + headS * 0.06, headS / 2 + 0.005,
      0.08, 0.08, 0.02, o.eye || '#2a4a2a', 'head'));
    if (o.mouth) {
      parts.push(part('mouth', 0, headY - headS * 0.34, headS / 2 + 0.005,
        0.16, 0.05, 0.02, o.mouth, 'head'));
    }
    return parts;
  }

  function birdModel(o) {
    var parts = [];
    var bodyY = o.bodyY || 0.42;
    parts.push(part('body', 0, bodyY, 0, 0.42, 0.42, 0.58, o.body));
    parts.push(part('head', 0, bodyY + 0.34, 0.3, 0.32, 0.36, 0.32,
      o.head || o.body, 'head'));
    parts.push(part('beak', 0, bodyY + 0.3, 0.52, 0.16, 0.1, 0.14,
      o.beak || '#e8a33d', 'head'));
    if (o.comb) {
      parts.push(part('comb', 0, bodyY + 0.58, 0.28, 0.08, 0.14, 0.2, o.comb, 'head'));
      parts.push(part('wattle', 0, bodyY + 0.14, 0.44, 0.1, 0.16, 0.08, o.comb, 'head'));
    }
    parts.push(part('wing_l', -0.26, bodyY + 0.04, -0.02, 0.08, 0.34, 0.46,
      o.wing || o.body, 'wing', 0));
    parts.push(part('wing_r', 0.26, bodyY + 0.04, -0.02, 0.08, 0.34, 0.46,
      o.wing || o.body, 'wing', 0));
    parts.push(part('tail', 0, bodyY + 0.14, -0.38, 0.3, 0.08, 0.26,
      o.tail || o.wing || o.body, 'tail'));
    parts.push(part('leg_l', -0.11, 0.11, 0.02, 0.05, 0.22, 0.05,
      o.leg || '#e8a33d', 'leg', 0));
    parts.push(part('leg_r', 0.11, 0.11, 0.02, 0.05, 0.22, 0.05,
      o.leg || '#e8a33d', 'leg', PI));
    return parts;
  }

  function fishModel(o) {
    var len = o.len || 0.55;
    var parts = [];
    parts.push(part('body', 0, 0.28, 0, 0.16, 0.3, len, o.body, 'swim'));
    parts.push(part('head', 0, 0.28, len / 2 - 0.04, 0.2, 0.28, 0.22,
      o.head || o.body, 'swim'));
    parts.push(part('tail_fin', 0, 0.28, -len / 2 - 0.12, 0.04, 0.3, 0.24,
      o.fin || o.body, 'tail'));
    parts.push(part('dorsal_fin', 0, 0.5, -0.02, 0.04, 0.16, 0.3,
      o.fin || o.body, 'swim'));
    parts.push(part('fin_l', -0.13, 0.2, 0.1, 0.16, 0.04, 0.2,
      o.fin || o.body, 'wing', 0));
    parts.push(part('fin_r', 0.13, 0.2, 0.1, 0.16, 0.04, 0.2,
      o.fin || o.body, 'wing', 0));
    if (o.stripe) {
      parts.push(part('stripe', 0, 0.34, 0, 0.18, 0.1, len - 0.1, o.stripe, 'swim'));
    }
    parts.push(part('eye_l', -0.09, 0.34, len / 2 + 0.06, 0.03, 0.07, 0.07,
      '#101010', 'swim'));
    parts.push(part('eye_r', 0.09, 0.34, len / 2 + 0.06, 0.03, 0.07, 0.07,
      '#101010', 'swim'));
    return parts;
  }

  function spiderModel(o) {
    var parts = [];
    var s = o.scale || 1;
    parts.push(part('abdomen', 0, 0.42 * s, -0.34 * s, 0.72 * s, 0.62 * s,
      0.9 * s, o.body));
    parts.push(part('cephalothorax', 0, 0.4 * s, 0.34 * s, 0.56 * s, 0.52 * s,
      0.6 * s, o.head || o.body, 'head'));
    for (var i = 0; i < 4; i++) {
      var z = (0.42 - i * 0.28) * s;
      var phase = (i % 2) * PI;
      parts.push(part('leg_l' + i, -0.62 * s, 0.34 * s, z, 0.62 * s, 0.1 * s,
        0.1 * s, o.leg || o.body, 'leg', phase));
      parts.push(part('leg_r' + i, 0.62 * s, 0.34 * s, z, 0.62 * s, 0.1 * s,
        0.1 * s, o.leg || o.body, 'leg', phase + PI));
    }
    for (var e = 0; e < 4; e++) {
      parts.push(part('eye_' + e, (-0.18 + e * 0.12) * s, 0.5 * s, 0.65 * s,
        0.07 * s, 0.07 * s, 0.03, o.eye || '#c02020', 'head'));
    }
    parts.push(part('fang_l', -0.12 * s, 0.26 * s, 0.68 * s, 0.07, 0.16, 0.07,
      '#d8d0c0', 'head'));
    parts.push(part('fang_r', 0.12 * s, 0.26 * s, 0.68 * s, 0.07, 0.16, 0.07,
      '#d8d0c0', 'head'));
    return parts;
  }

  function slimeModel(o) {
    var s = o.size || 0.9;
    var parts = [];
    parts.push(part('outer', 0, s / 2, 0, s, s, s, o.body, 'squash'));
    parts.push(part('inner', 0, s * 0.42, 0, s * 0.55, s * 0.55, s * 0.55,
      o.inner || o.body, 'squash'));
    parts.push(part('eye_l', -s * 0.2, s * 0.62, s / 2 + 0.005, s * 0.14,
      s * 0.18, 0.02, o.eye || '#1d3a1d', 'squash'));
    parts.push(part('eye_r', s * 0.2, s * 0.62, s / 2 + 0.005, s * 0.14,
      s * 0.18, 0.02, o.eye || '#1d3a1d', 'squash'));
    parts.push(part('mouth', 0, s * 0.34, s / 2 + 0.005, s * 0.3, s * 0.07,
      0.02, o.eye || '#1d3a1d', 'squash'));
    return parts;
  }

  function creeperModel(o) {
    var parts = [];
    var legH = 0.42;
    var xs = [-0.16, 0.16];
    var zs = [0.16, -0.16];
    var names = [['leg_fl', 'leg_fr'], ['leg_bl', 'leg_br']];
    for (var zi = 0; zi < 2; zi++) {
      for (var xi = 0; xi < 2; xi++) {
        parts.push(part(names[zi][xi], xs[xi], legH / 2, zs[zi], 0.24, legH,
          0.24, o.leg || o.body, 'leg', (zi === 0) === (xi === 0) ? 0 : PI));
      }
    }
    parts.push(part('body', 0, legH + 0.42, 0, 0.52, 0.84, 0.36, o.body));
    parts.push(part('head', 0, legH + 0.84 + 0.28, 0, 0.56, 0.56, 0.56,
      o.head || o.body, 'head'));
    parts.push(part('eye_l', -0.14, legH + 1.2, 0.29, 0.11, 0.16, 0.02,
      '#101510', 'head'));
    parts.push(part('eye_r', 0.14, legH + 1.2, 0.29, 0.11, 0.16, 0.02,
      '#101510', 'head'));
    parts.push(part('mouth', 0, legH + 0.94, 0.29, 0.14, 0.22, 0.02,
      '#101510', 'head'));
    return parts;
  }

  function squidModel(o) {
    var parts = [];
    parts.push(part('mantle', 0, 0.62, 0, 0.62, 0.78, 0.62, o.body, 'swim'));
    parts.push(part('head', 0, 0.28, 0, 0.52, 0.34, 0.52, o.head || o.body, 'swim'));
    for (var i = 0; i < 8; i++) {
      var a = (i / 8) * TAU;
      parts.push(part('tentacle_' + i, Math.cos(a) * 0.2, 0.02, Math.sin(a) * 0.2,
        0.09, 0.42, 0.09, o.tentacle || o.body, 'tentacle', a));
    }
    parts.push(part('eye_l', -0.27, 0.34, 0.14, 0.04, 0.16, 0.16, '#101018', 'swim'));
    parts.push(part('eye_r', 0.27, 0.34, 0.14, 0.04, 0.16, 0.16, '#101018', 'swim'));
    return parts;
  }

  function turtleModel(o) {
    var parts = [];
    parts.push(part('shell', 0, 0.34, -0.04, 0.95, 0.42, 1.15, o.shell));
    parts.push(part('shell_top', 0, 0.58, -0.04, 0.72, 0.14, 0.9,
      o.shellTop || o.shell));
    parts.push(part('belly', 0, 0.14, -0.04, 0.8, 0.16, 1.0, o.belly));
    parts.push(part('head', 0, 0.3, 0.68, 0.34, 0.3, 0.36, o.skin, 'head'));
    var flipperPos = [[-0.55, 0.36], [0.55, 0.36], [-0.52, -0.42], [0.52, -0.42]];
    var flipperNames = ['flipper_fl', 'flipper_fr', 'flipper_bl', 'flipper_br'];
    for (var i = 0; i < 4; i++) {
      parts.push(part(flipperNames[i], flipperPos[i][0], 0.12, flipperPos[i][1],
        0.34, 0.09, 0.42, o.skin, 'wing', i % 2 ? PI : 0));
    }
    parts.push(part('eye_l', -0.12, 0.38, 0.87, 0.06, 0.06, 0.02, '#101010', 'head'));
    parts.push(part('eye_r', 0.12, 0.38, 0.87, 0.06, 0.06, 0.02, '#101010', 'head'));
    return parts;
  }

  function beeModel(o) {
    var parts = [];
    parts.push(part('body', 0, 0.34, -0.06, 0.52, 0.48, 0.72, o.body, 'hover'));
    parts.push(part('stripe_1', 0, 0.34, -0.18, 0.54, 0.5, 0.14, o.stripe, 'hover'));
    parts.push(part('stripe_2', 0, 0.34, -0.4, 0.5, 0.46, 0.12, o.stripe, 'hover'));
    parts.push(part('head', 0, 0.38, 0.42, 0.44, 0.42, 0.36, o.head || o.body, 'head'));
    parts.push(part('wing_l', -0.3, 0.62, 0.02, 0.42, 0.03, 0.3,
      'rgba(220,235,255,0.55)', 'wing', 0));
    parts.push(part('wing_r', 0.3, 0.62, 0.02, 0.42, 0.03, 0.3,
      'rgba(220,235,255,0.55)', 'wing', 0));
    parts.push(part('stinger', 0, 0.32, -0.52, 0.08, 0.08, 0.16, '#2b2b2b', 'hover'));
    parts.push(part('eye_l', -0.13, 0.44, 0.61, 0.09, 0.12, 0.02, '#101010', 'head'));
    parts.push(part('eye_r', 0.13, 0.44, 0.61, 0.09, 0.12, 0.02, '#101010', 'head'));
    return parts;
  }

  function golemModel(o) {
    var parts = bipedModel({
      skin: o.skin, shirt: o.body, pants: o.body, sleeve: o.body,
      w: o.w || 0.95, h: o.h || 2.7, armW: 0.3,
      eye: o.eye || '#7a1a1a', nose: o.nose, mouth: o.mouth
    });
    if (o.vines) {
      parts.push(part('vine_1', -0.3, 1.7, 0.19, 0.12, 0.6, 0.04, '#4a7a3a'));
      parts.push(part('vine_2', 0.34, 1.5, 0.19, 0.1, 0.44, 0.04, '#5a8a44'));
      parts.push(part('flower', 0.34, 1.78, 0.22, 0.12, 0.12, 0.04, '#c94a6a'));
    }
    if (o.pumpkin) {
      parts.push(part('pumpkin_head', 0, (o.h || 1.9) - 0.24, 0, 0.52, 0.52,
        0.52, '#d97b2f', 'head'));
      parts.push(part('pumpkin_face', 0, (o.h || 1.9) - 0.24, 0.27, 0.36, 0.24,
        0.02, '#3a2410', 'head'));
    }
    return parts;
  }

  function blazeModel(o) {
    var parts = [];
    parts.push(part('head', 0, 1.55, 0, 0.52, 0.52, 0.52, o.head, 'head'));
    parts.push(part('eye_l', -0.13, 1.6, 0.27, 0.09, 0.09, 0.02, '#2b1408', 'head'));
    parts.push(part('eye_r', 0.13, 1.6, 0.27, 0.09, 0.09, 0.02, '#2b1408', 'head'));
    for (var ring = 0; ring < 3; ring++) {
      var count = ring === 0 ? 4 : (ring === 1 ? 6 : 8);
      var radius = 0.34 + ring * 0.13;
      var y = 1.12 - ring * 0.34;
      for (var i = 0; i < count; i++) {
        var a = (i / count) * TAU + ring * 0.5;
        parts.push(part('rod_' + ring + '_' + i, Math.cos(a) * radius, y,
          Math.sin(a) * radius, 0.09, 0.42, 0.09, o.rod, 'orbit', a));
      }
    }
    return parts;
  }

  function ghastModel(o) {
    var parts = [];
    parts.push(part('body', 0, 2.2, 0, 2.4, 2.4, 2.4, o.body, 'hover'));
    parts.push(part('eye_l', -0.5, 2.45, 1.21, 0.28, 0.42, 0.03, '#2b2b33', 'head'));
    parts.push(part('eye_r', 0.5, 2.45, 1.21, 0.28, 0.42, 0.03, '#2b2b33', 'head'));
    parts.push(part('mouth', 0, 1.8, 1.21, 0.44, 0.52, 0.03, '#3a3a44', 'head'));
    for (var i = 0; i < 9; i++) {
      var x = -0.9 + (i % 3) * 0.9;
      var z = -0.9 + Math.floor(i / 3) * 0.9;
      parts.push(part('tentacle_' + i, x, 0.55, z, 0.2, 1.1, 0.2,
        o.tentacle || o.body, 'tentacle', i * 0.7));
    }
    return parts;
  }

  function phantomModel(o) {
    var parts = [];
    parts.push(part('body', 0, 0.3, 0, 0.5, 0.34, 1.15, o.body, 'hover'));
    parts.push(part('head', 0, 0.34, 0.66, 0.46, 0.36, 0.42, o.head || o.body, 'head'));
    parts.push(part('wing_l', -0.85, 0.36, -0.08, 1.25, 0.06, 0.72,
      o.wing || o.body, 'wing', 0));
    parts.push(part('wing_r', 0.85, 0.36, -0.08, 1.25, 0.06, 0.72,
      o.wing || o.body, 'wing', 0));
    parts.push(part('tail', 0, 0.3, -0.78, 0.34, 0.08, 0.5, o.wing || o.body, 'tail'));
    parts.push(part('eye_l', -0.14, 0.4, 0.88, 0.1, 0.08, 0.02, '#9fe8ff', 'head'));
    parts.push(part('eye_r', 0.14, 0.4, 0.88, 0.1, 0.08, 0.02, '#9fe8ff', 'head'));
    return parts;
  }

  function dragonModel(o) {
    var parts = [];
    parts.push(part('body', 0, 1.6, 0, 1.7, 1.5, 3.6, o.body, 'hover'));
    parts.push(part('neck', 0, 1.95, 2.15, 0.8, 0.8, 1.1, o.body, 'head'));
    parts.push(part('head', 0, 2.15, 3.05, 0.95, 0.8, 1.35, o.head || o.body, 'head'));
    parts.push(part('jaw', 0, 1.78, 3.2, 0.8, 0.3, 1.2, o.belly || o.body, 'jaw'));
    parts.push(part('horn_l', -0.34, 2.72, 2.7, 0.14, 0.55, 0.14, o.horn, 'head'));
    parts.push(part('horn_r', 0.34, 2.72, 2.7, 0.14, 0.55, 0.14, o.horn, 'head'));
    parts.push(part('eye_l', -0.3, 2.3, 3.74, 0.14, 0.1, 0.03, '#ff4ad8', 'head'));
    parts.push(part('eye_r', 0.3, 2.3, 3.74, 0.14, 0.1, 0.03, '#ff4ad8', 'head'));
    parts.push(part('wing_l_inner', -1.85, 2.35, 0.5, 2.1, 0.14, 1.5,
      o.wing, 'wing', 0));
    parts.push(part('wing_r_inner', 1.85, 2.35, 0.5, 2.1, 0.14, 1.5,
      o.wing, 'wing', 0));
    parts.push(part('wing_l_outer', -4.05, 2.35, 0.25, 2.4, 0.11, 1.85,
      o.wing, 'wing', 0.35));
    parts.push(part('wing_r_outer', 4.05, 2.35, 0.25, 2.4, 0.11, 1.85,
      o.wing, 'wing', 0.35));
    for (var i = 0; i < 5; i++) {
      parts.push(part('tail_' + i, 0, 1.55 - i * 0.09, -2.15 - i * 0.85,
        1.15 - i * 0.17, 1.0 - i * 0.15, 0.9, o.body, 'tail', i * 0.45));
    }
    var legPos = [[-0.75, 1.25], [0.75, 1.25], [-0.75, -1.3], [0.75, -1.3]];
    var legNames = ['leg_fl', 'leg_fr', 'leg_bl', 'leg_br'];
    for (var j = 0; j < 4; j++) {
      parts.push(part(legNames[j], legPos[j][0], 0.55, legPos[j][1],
        0.45, 1.1, 0.45, o.leg || o.body, 'leg', j % 2 ? PI : 0));
    }
    return parts;
  }

  function witherModel(o) {
    var parts = [];
    parts.push(part('ribcage', 0, 1.85, 0, 1.05, 0.95, 0.55, o.body, 'hover'));
    parts.push(part('spine', 0, 1.05, 0, 0.3, 0.85, 0.3, o.body, 'hover'));
    parts.push(part('tail_bone', 0, 0.45, -0.05, 0.2, 0.5, 0.2, o.body, 'tail'));
    parts.push(part('head_center', 0, 2.72, 0.08, 0.66, 0.66, 0.66, o.head, 'head'));
    parts.push(part('head_l', -0.85, 2.42, 0, 0.5, 0.5, 0.5, o.head, 'head_l'));
    parts.push(part('head_r', 0.85, 2.42, 0, 0.5, 0.5, 0.5, o.head, 'head_r'));
    parts.push(part('arm_l', -0.72, 1.8, 0, 0.22, 0.9, 0.22, o.body, 'arm', 0));
    parts.push(part('arm_r', 0.72, 1.8, 0, 0.22, 0.9, 0.22, o.body, 'arm', PI));
    parts.push(part('eye_cl', -0.17, 2.78, 0.42, 0.11, 0.11, 0.02, '#e8e8ff', 'head'));
    parts.push(part('eye_cr', 0.17, 2.78, 0.42, 0.11, 0.11, 0.02, '#e8e8ff', 'head'));
    parts.push(part('eye_ll', -0.98, 2.48, 0.26, 0.09, 0.09, 0.02, '#e8e8ff', 'head_l'));
    parts.push(part('eye_rr', 0.98, 2.48, 0.26, 0.09, 0.09, 0.02, '#e8e8ff', 'head_r'));
    return parts;
  }

  function wardenModel(o) {
    var parts = bipedModel({
      skin: o.skin, shirt: o.body, pants: o.body, sleeve: o.body,
      w: 0.95, h: 2.9, armW: 0.34, eye: '#0a2a33', mouth: '#0d3038'
    });
    parts.push(part('chest_core', 0, 2.0, 0.19, 0.42, 0.52, 0.05, '#39d5e8'));
    parts.push(part('horn_l', -0.42, 2.95, 0, 0.12, 0.5, 0.12, o.horn, 'ear'));
    parts.push(part('horn_r', 0.42, 2.95, 0, 0.12, 0.5, 0.12, o.horn, 'ear'));
    parts.push(part('rib_l', -0.36, 1.95, 0.18, 0.1, 0.62, 0.04, '#d8e4e0'));
    parts.push(part('rib_r', 0.36, 1.95, 0.18, 0.1, 0.62, 0.04, '#d8e4e0'));
    return parts;
  }

  function ravagerModel(o) {
    var parts = quadrupedModel({
      body: o.body, head: o.head, leg: o.leg, hoof: '#3a3a40',
      w: 1.5, h: 2.2, len: 2.3, legH: 0.95, headSize: 0.95,
      snoutLen: 0.42, snout: o.snout, nose: '#2b2b30', ears: true,
      earH: 0.3, horns: o.horn, tail: o.body, tailLen: 0.5, legW: 0.34
    });
    parts.push(part('saddle', 0, 2.28, -0.1, 0.85, 0.16, 0.95, '#6a4a2a'));
    parts.push(part('brow', 0, 1.95, 1.62, 0.95, 0.2, 0.2, o.head, 'head'));
    return parts;
  }

  var MODEL_PLANS = {
    quadruped: quadrupedModel,
    biped: bipedModel,
    bird: birdModel,
    fish: fishModel,
    spider: spiderModel,
    slime: slimeModel,
    creeper: creeperModel,
    squid: squidModel,
    turtle: turtleModel,
    bee: beeModel,
    golem: golemModel,
    blaze: blazeModel,
    ghast: ghastModel,
    phantom: phantomModel,
    dragon: dragonModel,
    wither: witherModel,
    warden: wardenModel,
    ravager: ravagerModel
  };
  V.MODEL_PLANS = Object.keys(MODEL_PLANS);

  /* ================================================================
   * 4. 生物定義表（45 種）
   * drops: [{id,min,max,chance,looting}]  looting = 每級掠奪額外上限
   * spawn: {biomes:['*']|清單, light:[min,max], time:'day'|'night'|
   *         'any', blockBelow:[方塊id]|'grass'|'water'|'any',
   *         group:[min,max], weight, dimension:'overworld'|'nether'|'end'}
   * flags: 行為旗標，AI 以旗標分派而非逐種硬寫死
   * ================================================================ */

  function drop(id, min, max, chance, looting) {
    return {
      id: id, min: min, max: max,
      chance: chance === undefined ? 1 : chance,
      looting: looting || 0
    };
  }

  function spawnRule(o) {
    o = o || {};
    return {
      biomes: o.biomes || ['*'],
      light: o.light || [0, 15],
      time: o.time || 'any',
      blockBelow: o.blockBelow || 'any',
      group: o.group || [1, 1],
      weight: o.weight === undefined ? 10 : o.weight,
      dimension: o.dimension || 'overworld',
      minY: o.minY === undefined ? -64 : o.minY,
      maxY: o.maxY === undefined ? 320 : o.maxY,
      needsSky: !!o.needsSky,
      needsWater: !!o.needsWater
    };
  }

  var PASSIVE_SPAWN = {
    light: [9, 15], time: 'day', blockBelow: 'grass', needsSky: true
  };
  var HOSTILE_SPAWN = { light: [0, 7], time: 'any', blockBelow: 'solid' };

  function def(type, zh, hostile, o) {
    var plan = o.plan || 'quadruped';
    var modelOpts = o.model || {};
    var parts = MODEL_PLANS[plan] ? MODEL_PLANS[plan](modelOpts) : [];
    var flags = o.flags || {};
    var entry = {
      type: type,
      zh: zh,
      hostile: hostile,
      health: o.health,
      width: o.width,
      height: o.height,
      speed: o.speed,
      damage: o.damage || 0,
      xp: o.xp || [0, 0],
      armor: o.armor || 0,
      knockbackResist: o.knockbackResist || 0,
      followRange: o.followRange || (hostile === 'hostile' ? 32 : 16),
      attackRange: o.attackRange || Math.max(1.2, o.width + 0.9),
      attackCooldown: o.attackCooldown || 1.0,
      drops: o.drops || [],
      spawn: spawnRule(o.spawn),
      sounds: {
        idle: 'entity.' + type + '.ambient',
        hurt: 'entity.' + type + '.hurt',
        death: 'entity.' + type + '.death',
        step: 'entity.' + type + '.step',
        attack: o.attackSound || null
      },
      model: { plan: plan, parts: parts, scale: o.modelScale || 1 },
      flags: flags,
      category: o.category || (hostile === 'hostile' ? 'hostile'
        : hostile === 'neutral' ? 'neutral' : 'passive'),
      despawn: o.despawn !== false && !flags.persistent,
      breedable: !!V.BREED_FOODS[type],
      temptItems: V.TEMPT_FOODS[type] || []
    };
    if (o.sounds) {
      for (var k in o.sounds) entry.sounds[k] = o.sounds[k];
    }
    return entry;
  }

  function mergeSpawn(base, extra) {
    var out = {};
    var k;
    for (k in base) out[k] = base[k];
    if (extra) for (k in extra) out[k] = extra[k];
    return out;
  }

  var MOBS = {};
  V.MOBS = MOBS;

  /* ---------- 被動生物 ---------- */

  MOBS.pig = def('pig', '豬', 'passive', {
    health: 10, width: 0.9, height: 0.9, speed: 2.4, xp: [1, 3],
    plan: 'quadruped',
    model: { body: '#e8a0a8', head: '#edaeb4', snout: '#d97f8c', nose: '#c96a78',
      leg: '#e0959f', w: 0.72, h: 0.9, len: 1.05, legH: 0.42, headSize: 0.46,
      snoutLen: 0.2, ears: true, earH: 0.14, tail: '#d97f8c', tailLen: 0.28, tailW: 0.07 },
    drops: [drop('porkchop', 1, 3, 1, 1)],
    spawn: mergeSpawn(PASSIVE_SPAWN, { group: [2, 4], weight: 10 }),
    flags: { rideableWithSaddle: true, carrotStick: true }
  });

  MOBS.cow = def('cow', '牛', 'passive', {
    health: 10, width: 0.9, height: 1.4, speed: 2.2, xp: [1, 3],
    plan: 'quadruped',
    model: { body: '#6a4a33', head: '#7a563c', snout: '#c9a0a8', nose: '#a87f88',
      leg: '#5d3f2c', hoof: '#3a3a3a', w: 0.78, h: 1.35, len: 1.25, legH: 0.62,
      headSize: 0.5, snoutLen: 0.24, ears: true, horns: '#d8d0c0',
      udder: '#d9a0a8', tail: '#5d3f2c', tailLen: 0.55 },
    drops: [drop('leather', 0, 2, 1, 1), drop('beef', 1, 3, 1, 1)],
    spawn: mergeSpawn(PASSIVE_SPAWN, { group: [2, 4], weight: 8 }),
    flags: { milkable: true }
  });

  MOBS.sheep = def('sheep', '綿羊', 'passive', {
    health: 8, width: 0.9, height: 1.3, speed: 2.3, xp: [1, 3],
    plan: 'quadruped',
    model: { body: '#c9b8a8', wool: '#e8e8e8', head: '#b8a48f', leg: '#a8937d',
      hoof: '#4a4038', w: 0.72, h: 1.25, len: 1.1, legH: 0.58, headSize: 0.44,
      snoutLen: 0.16, ears: true, tail: '#e8e8e8', tailLen: 0.3 },
    drops: [drop('wool', 1, 1), drop('mutton', 1, 2, 1, 1)],
    spawn: mergeSpawn(PASSIVE_SPAWN, { group: [2, 4], weight: 12 }),
    flags: { shearable: true, grazes: true }
  });

  MOBS.chicken = def('chicken', '雞', 'passive', {
    health: 4, width: 0.4, height: 0.7, speed: 2.1, xp: [1, 3],
    plan: 'bird',
    model: { body: '#f2f2f2', head: '#f5f5f5', wing: '#e2e2e2', comb: '#c03030',
      beak: '#e8a33d', tail: '#e8e8e8' },
    drops: [drop('feather', 0, 2, 1, 1), drop('chicken', 1, 1)],
    spawn: mergeSpawn(PASSIVE_SPAWN, { group: [2, 4], weight: 10 }),
    flags: { laysEggs: true, slowFall: true, flaps: true }
  });

  MOBS.rabbit = def('rabbit', '兔子', 'passive', {
    health: 3, width: 0.4, height: 0.5, speed: 3.2, xp: [1, 3],
    plan: 'quadruped',
    model: { body: '#8a6a4a', head: '#96755a', snout: '#a8856a', nose: '#c97f8c',
      leg: '#7a5d40', w: 0.4, h: 0.5, len: 0.55, legH: 0.2, headSize: 0.34,
      snoutLen: 0.1, ears: true, earH: 0.34, tail: '#f0e8dc', tailLen: 0.14 },
    drops: [drop('rabbit_hide', 0, 1, 1, 1), drop('rabbit', 0, 1, 0.6)],
    spawn: mergeSpawn(PASSIVE_SPAWN, {
      biomes: ['plains', 'desert', 'snowy_plains', 'taiga', 'forest', 'flower_forest'],
      group: [2, 3], weight: 6
    }),
    flags: { hops: true, fleesFast: true }
  });

  MOBS.horse = def('horse', '馬', 'passive', {
    health: 22, width: 1.4, height: 1.6, speed: 5.2, xp: [1, 3],
    plan: 'quadruped',
    model: { body: '#8a5a33', head: '#96653c', snout: '#7a4f2c', nose: '#3a2a1c',
      leg: '#7a4f2c', hoof: '#2e2e2e', mane: '#3a2a1c', w: 0.85, h: 1.55,
      len: 1.65, legH: 0.85, headSize: 0.46, headY: 1.62, snoutLen: 0.42,
      ears: true, earH: 0.2, tail: '#3a2a1c', tailLen: 0.7, tailW: 0.16 },
    drops: [drop('leather', 0, 2, 1, 1)],
    spawn: mergeSpawn(PASSIVE_SPAWN, {
      biomes: ['plains', 'savanna'], group: [2, 6], weight: 5
    }),
    flags: { rideable: true, tameable: true, jumpStrength: true, wearsArmor: true }
  });

  MOBS.donkey = def('donkey', '驢', 'passive', {
    health: 22, width: 1.4, height: 1.5, speed: 4.4, xp: [1, 3],
    plan: 'quadruped',
    model: { body: '#8a8378', belly: '#d8d2c4', head: '#948d80', snout: '#e0dacc',
      nose: '#4a443c', leg: '#7d766a', hoof: '#2e2e2e', mane: '#3a362f',
      w: 0.8, h: 1.45, len: 1.5, legH: 0.78, headSize: 0.44, headY: 1.5,
      snoutLen: 0.38, ears: true, earH: 0.42, tail: '#6a645a', tailLen: 0.6 },
    drops: [drop('leather', 0, 2, 1, 1)],
    spawn: mergeSpawn(PASSIVE_SPAWN, {
      biomes: ['plains', 'savanna', 'meadow'], group: [1, 3], weight: 3
    }),
    flags: { rideable: true, tameable: true, jumpStrength: true, carriesChest: true }
  });

  MOBS.wolf = def('wolf', '狼', 'neutral', {
    health: 8, width: 0.6, height: 0.85, speed: 3.6, damage: 4, xp: [1, 3],
    plan: 'quadruped',
    model: { body: '#c9c9c9', belly: '#e8e8e8', head: '#d4d4d4', snout: '#e0e0e0',
      nose: '#1c1c1c', leg: '#bcbcbc', w: 0.55, h: 0.85, len: 0.95, legH: 0.45,
      headSize: 0.42, snoutLen: 0.26, ears: true, earH: 0.2,
      tail: '#c9c9c9', tailLen: 0.5, tailW: 0.14 },
    drops: [],
    spawn: mergeSpawn(PASSIVE_SPAWN, {
      biomes: ['forest', 'taiga', 'snowy_taiga', 'grove', 'old_growth_taiga'],
      group: [2, 4], weight: 5, blockBelow: 'any'
    }),
    flags: { tameable: true, followsOwner: true, packAggro: true, hunts: true }
  });

  MOBS.cat = def('cat', '貓', 'passive', {
    health: 10, width: 0.6, height: 0.7, speed: 3.4, xp: [1, 3],
    plan: 'quadruped',
    model: { body: '#c98a4b', belly: '#e8d8c0', head: '#d4965a', snout: '#e8d8c0',
      nose: '#c97f8c', leg: '#bc7f42', w: 0.45, h: 0.68, len: 0.8, legH: 0.36,
      headSize: 0.38, snoutLen: 0.1, ears: true, earH: 0.18,
      tail: '#c98a4b', tailLen: 0.55, tailW: 0.09 },
    drops: [drop('string', 0, 2, 1, 1)],
    spawn: mergeSpawn(PASSIVE_SPAWN, {
      biomes: ['village', 'swamp', 'plains'], group: [1, 1], weight: 3,
      blockBelow: 'any'
    }),
    flags: { tameable: true, followsOwner: true, scaresCreepers: true,
      scaresPhantoms: true, bringsGifts: true, sitsOnChests: true }
  });

  MOBS.ocelot = def('ocelot', '豹貓', 'passive', {
    health: 10, width: 0.6, height: 0.7, speed: 3.8, xp: [1, 3],
    plan: 'quadruped',
    model: { body: '#d9b878', belly: '#f0e4cc', head: '#e2c488', snout: '#f0e4cc',
      nose: '#8a5a4a', leg: '#cdaa68', w: 0.45, h: 0.68, len: 0.85, legH: 0.36,
      headSize: 0.36, snoutLen: 0.1, ears: true, earH: 0.16,
      tail: '#d9b878', tailLen: 0.6, tailW: 0.09 },
    drops: [],
    spawn: mergeSpawn(PASSIVE_SPAWN, {
      biomes: ['jungle', 'bamboo_jungle', 'sparse_jungle'],
      group: [1, 2], weight: 4, blockBelow: 'any'
    }),
    flags: { trustable: true, scaresCreepers: true, hunts: true, shy: true }
  });

  MOBS.fox = def('fox', '狐狸', 'passive', {
    health: 10, width: 0.6, height: 0.7, speed: 3.9, damage: 2, xp: [1, 3],
    plan: 'quadruped',
    model: { body: '#d96f32', belly: '#f5ead8', head: '#e07c3e', snout: '#f5ead8',
      nose: '#1c1c1c', leg: '#4a3226', ear: '#3a2a20', w: 0.48, h: 0.68,
      len: 0.85, legH: 0.36, headSize: 0.38, snoutLen: 0.24, ears: true,
      earH: 0.24, tail: '#d96f32', tailLen: 0.6, tailW: 0.2 },
    drops: [],
    spawn: mergeSpawn(PASSIVE_SPAWN, {
      biomes: ['taiga', 'snowy_taiga', 'forest', 'grove'],
      group: [2, 4], weight: 5, blockBelow: 'any'
    }),
    flags: { hunts: true, pounces: true, stealsItems: true, sleepsDay: true,
      trustsBreeder: true }
  });

  MOBS.bee = def('bee', '蜜蜂', 'neutral', {
    health: 10, width: 0.7, height: 0.6, speed: 3.0, damage: 2, xp: [1, 3],
    plan: 'bee',
    model: { body: '#e8b93d', stripe: '#3a3226', head: '#4a3f30' },
    drops: [],
    spawn: mergeSpawn(PASSIVE_SPAWN, {
      biomes: ['plains', 'forest', 'flower_forest', 'meadow', 'birch_forest'],
      group: [3, 3], weight: 4, blockBelow: 'any'
    }),
    flags: { flying: true, pollinates: true, stingsOnce: true, packAggro: true,
      needsHive: true }
  });

  MOBS.turtle = def('turtle', '海龜', 'passive', {
    health: 30, width: 1.2, height: 0.4, speed: 1.4, xp: [1, 3],
    plan: 'turtle',
    model: { shell: '#4a7a4a', shellTop: '#5d8f5a', belly: '#d9cfa8', skin: '#6a9a6a' },
    drops: [drop('seagrass', 0, 2, 1, 1)],
    spawn: mergeSpawn(PASSIVE_SPAWN, {
      biomes: ['beach', 'ocean', 'warm_ocean'], group: [2, 5], weight: 4,
      blockBelow: 'sand'
    }),
    flags: { swimming: true, amphibious: true, homeBeach: true, laysEggs: true }
  });

  MOBS.squid = def('squid', '魷魚', 'passive', {
    health: 10, width: 0.8, height: 0.8, speed: 2.2, xp: [1, 3],
    plan: 'squid',
    model: { body: '#3a4a7a', head: '#46588c', tentacle: '#33436e' },
    drops: [drop('ink_sac', 1, 3, 1, 1)],
    spawn: spawnRule({
      biomes: ['ocean', 'river', 'deep_ocean', 'cold_ocean', 'warm_ocean'],
      light: [0, 15], time: 'any', blockBelow: 'water', needsWater: true,
      group: [2, 4], weight: 8, minY: 40, maxY: 62
    }),
    flags: { swimming: true, aquatic: true, inkEscape: true, darts: true },
    category: 'water'
  });

  MOBS.cod = def('cod', '鱈魚', 'passive', {
    health: 3, width: 0.5, height: 0.3, speed: 2.6, xp: [1, 2],
    plan: 'fish',
    model: { body: '#b8a888', head: '#c4b496', fin: '#9a8a6e', len: 0.55 },
    drops: [drop('cod', 1, 1), drop('bone', 0, 1, 0.25)],
    spawn: spawnRule({
      biomes: ['ocean', 'cold_ocean', 'deep_ocean', 'lukewarm_ocean'],
      light: [0, 15], time: 'any', blockBelow: 'water', needsWater: true,
      group: [3, 6], weight: 10
    }),
    flags: { swimming: true, aquatic: true, schooling: true },
    category: 'water'
  });

  MOBS.salmon = def('salmon', '鮭魚', 'passive', {
    health: 3, width: 0.7, height: 0.4, speed: 3.0, xp: [1, 2],
    plan: 'fish',
    model: { body: '#a85a4a', head: '#b86858', fin: '#8a4a3c', stripe: '#5a6a4a',
      len: 0.75 },
    drops: [drop('salmon', 1, 1), drop('bone', 0, 1, 0.25)],
    spawn: spawnRule({
      biomes: ['river', 'ocean', 'cold_ocean', 'frozen_river'],
      light: [0, 15], time: 'any', blockBelow: 'water', needsWater: true,
      group: [1, 5], weight: 8
    }),
    flags: { swimming: true, aquatic: true, schooling: true, leaps: true },
    category: 'water'
  });

  MOBS.villager = def('villager', '村民', 'passive', {
    health: 20, width: 0.6, height: 1.95, speed: 2.6, xp: [0, 0],
    plan: 'biped',
    model: { skin: '#b07a52', shirt: '#6a5a3d', pants: '#5a4a33',
      sleeve: '#6a5a3d', shoes: '#3a2f22', nose: true, ears: false,
      eye: '#2a7a3a', h: 1.95 },
    drops: [],
    spawn: spawnRule({ biomes: ['village', 'plains'], light: [0, 15],
      time: 'any', blockBelow: 'solid', group: [1, 1], weight: 0 }),
    flags: { villager: true, trades: true, schedule: true, persistent: true,
      opensDoors: true, gossip: true, fleesHostiles: true }
  });

  MOBS.wandering_trader = def('wandering_trader', '流浪商人', 'passive', {
    health: 20, width: 0.6, height: 1.95, speed: 2.6, xp: [0, 0],
    plan: 'biped',
    model: { skin: '#b07a52', shirt: '#3d5a8a', pants: '#4a3d5a',
      sleeve: '#3d5a8a', robe: '#34507c', hat: '#c9a227', nose: true,
      eye: '#2a4a7a', h: 1.95 },
    drops: [],
    spawn: spawnRule({ biomes: ['*'], light: [0, 15], time: 'day',
      blockBelow: 'solid', group: [1, 1], weight: 0 }),
    flags: { villager: true, trades: true, trader: true, drinksInvisibility: true,
      fleesHostiles: true }
  });

  MOBS.iron_golem = def('iron_golem', '鐵魔像', 'neutral', {
    health: 100, width: 1.4, height: 2.7, speed: 3.0, damage: 15, xp: [0, 0],
    plan: 'golem',
    model: { skin: '#c9c9c9', body: '#d4d4d4', w: 0.95, h: 2.7, vines: true,
      nose: true, eye: '#8a1a1a' },
    drops: [drop('iron_ingot', 3, 5, 1, 0), drop('poppy', 0, 2, 1, 1)],
    spawn: spawnRule({ biomes: ['village'], light: [0, 15], time: 'any',
      blockBelow: 'solid', group: [1, 1], weight: 0 }),
    flags: { golem: true, defendsVillagers: true, offersFlower: true,
      knockbackResist: true, crackStages: true, persistent: true },
    knockbackResist: 1, attackCooldown: 1.4
  });

  MOBS.snow_golem = def('snow_golem', '雪魔像', 'neutral', {
    health: 4, width: 0.7, height: 1.9, speed: 2.8, damage: 0, xp: [0, 0],
    plan: 'golem',
    model: { skin: '#f5f8fa', body: '#eef4f8', w: 0.62, h: 1.9, pumpkin: true,
      eye: '#2b2b2b' },
    drops: [drop('snowball', 0, 15, 1, 0)],
    spawn: spawnRule({ biomes: ['snowy_plains', 'snowy_taiga'],
      light: [0, 15], time: 'any', blockBelow: 'solid',
      group: [1, 1], weight: 0 }),
    flags: { golem: true, shoots: true, projectile: 'snowball',
      leavesSnowTrail: true, meltsInHeat: true, persistent: true }
  });

  /* ---------- 中立生物 ---------- */

  MOBS.spider = def('spider', '蜘蛛', 'neutral', {
    health: 16, width: 1.4, height: 0.9, speed: 3.4, damage: 2, xp: [5, 5],
    plan: 'spider',
    model: { body: '#3d3436', head: '#463c3e', leg: '#332b2d', eye: '#c02020' },
    drops: [drop('string', 0, 2, 1, 1), drop('spider_eye', 0, 1, 0.33, 1)],
    spawn: mergeSpawn(HOSTILE_SPAWN, { group: [1, 1], weight: 10 }),
    flags: { climbs: true, leaps: true, dayNeutral: true, hostileAtNight: true },
    category: 'hostile'
  });

  MOBS.enderman = def('enderman', '終界使者', 'neutral', {
    health: 40, width: 0.6, height: 2.9, speed: 3.8, damage: 7, xp: [5, 5],
    plan: 'biped',
    model: { skin: '#16161c', shirt: '#1a1a22', pants: '#16161c',
      sleeve: '#1a1a22', w: 0.52, h: 2.9, armW: 0.13, eye: '#d84ad8' },
    drops: [drop('ender_pearl', 0, 1, 1, 1)],
    spawn: mergeSpawn(HOSTILE_SPAWN, {
      biomes: ['*'], group: [1, 4], weight: 2, dimension: 'any'
    }),
    flags: { teleports: true, stareAggro: true, waterHurt: true,
      picksBlocks: true, longReach: true },
    attackRange: 2.2
  });

  MOBS.piglin = def('piglin', '豬布林', 'neutral', {
    health: 16, width: 0.6, height: 1.95, speed: 3.2, damage: 5, xp: [5, 5],
    plan: 'biped',
    model: { skin: '#d9a08a', shirt: '#5a4632', pants: '#4a3828',
      sleeve: '#d9a08a', ears: true, nose: true, eye: '#f5f5f5', h: 1.95 },
    drops: [],
    spawn: spawnRule({
      biomes: ['nether_wastes', 'crimson_forest', 'basalt_deltas'],
      light: [0, 15], time: 'any', blockBelow: 'solid',
      group: [2, 4], weight: 8, dimension: 'nether'
    }),
    flags: { piglin: true, goldArmorNeutral: true, barters: true,
      packAggro: true, huntsHoglins: true, zombifiesInOverworld: true,
      equipment: true }
  });

  MOBS.llama = def('llama', '駱馬', 'neutral', {
    health: 22, width: 0.9, height: 1.87, speed: 3.0, damage: 1, xp: [1, 3],
    plan: 'quadruped',
    model: { body: '#e0d3b8', head: '#e8ddc6', snout: '#f0e8d4', nose: '#8a7a5f',
      leg: '#d4c5a8', hoof: '#4a4038', w: 0.72, h: 1.45, len: 1.25, legH: 0.72,
      headSize: 0.4, headY: 1.78, snoutLen: 0.28, ears: true, earH: 0.26,
      tail: '#e0d3b8', tailLen: 0.3 },
    drops: [drop('leather', 0, 2, 1, 1)],
    spawn: mergeSpawn(PASSIVE_SPAWN, {
      biomes: ['savanna', 'windswept_hills', 'meadow'],
      group: [2, 6], weight: 4, blockBelow: 'any'
    }),
    flags: { spits: true, caravan: true, carriesChest: true, decorable: true }
  });

  MOBS.polar_bear = def('polar_bear', '北極熊', 'neutral', {
    health: 30, width: 1.4, height: 1.4, speed: 3.4, damage: 6, xp: [1, 3],
    plan: 'quadruped',
    model: { body: '#f0f2f0', head: '#f5f7f5', snout: '#e8eae8', nose: '#1c1c1c',
      leg: '#e6e8e6', hoof: '#3a3a3a', w: 0.95, h: 1.35, len: 1.55, legH: 0.6,
      headSize: 0.52, snoutLen: 0.3, ears: true, earH: 0.14,
      tail: '#f0f2f0', tailLen: 0.22 },
    drops: [drop('cod', 0, 2, 1, 1), drop('salmon', 0, 2, 1, 1)],
    spawn: mergeSpawn(PASSIVE_SPAWN, {
      biomes: ['snowy_plains', 'ice_spikes', 'frozen_ocean', 'snowy_beach'],
      group: [1, 2], weight: 3, blockBelow: 'any'
    }),
    flags: { protectsBabies: true, swimming: true, standsToAttack: true }
  });

  /* ---------- 敵對生物 ---------- */

  MOBS.zombie = def('zombie', '殭屍', 'hostile', {
    health: 20, width: 0.6, height: 1.95, speed: 2.9, damage: 3, xp: [5, 5],
    plan: 'biped',
    model: { skin: '#5a7a4a', shirt: '#2a7a7a', pants: '#3d3d8a',
      sleeve: '#5a7a4a', shoes: '#4a4a4a', hair: '#2a3a22', armsForward: true,
      eye: '#1a1a1a', h: 1.95 },
    drops: [drop('rotten_flesh', 0, 2, 1, 1), drop('iron_ingot', 0, 1, 0.025),
      drop('carrot', 0, 1, 0.025), drop('potato', 0, 1, 0.025)],
    spawn: mergeSpawn(HOSTILE_SPAWN, { group: [1, 1], weight: 12 }),
    flags: { undead: true, burnsInSunlight: true, breaksDoors: true,
      huntsVillagers: true, equipment: true, reinforcements: true }
  });

  MOBS.skeleton = def('skeleton', '骷髏', 'hostile', {
    health: 20, width: 0.6, height: 1.99, speed: 3.1, damage: 2, xp: [5, 5],
    plan: 'biped',
    model: { skin: '#d8d8d8', shirt: '#c9c9c9', pants: '#c9c9c9',
      sleeve: '#d0d0d0', w: 0.52, h: 1.99, armW: 0.13, eye: '#1a1a1a' },
    drops: [drop('arrow', 0, 2, 1, 1), drop('bone', 0, 2, 1, 1),
      drop('bow', 0, 1, 0.085)],
    spawn: mergeSpawn(HOSTILE_SPAWN, { group: [1, 1], weight: 10 }),
    flags: { undead: true, burnsInSunlight: true, shoots: true, ranged: true,
      strafes: true, equipment: true, projectile: 'arrow' }
  });

  MOBS.creeper = def('creeper', '苦力怕', 'hostile', {
    health: 20, width: 0.6, height: 1.7, speed: 3.0, damage: 0, xp: [5, 5],
    plan: 'creeper',
    model: { body: '#4a9a3d', head: '#55a848', leg: '#3f8a34' },
    drops: [drop('gunpowder', 0, 2, 1, 1), drop('music_disc', 0, 1, 0.02)],
    spawn: mergeSpawn(HOSTILE_SPAWN, { group: [1, 1], weight: 8 }),
    flags: { explodes: true, fuseTime: 1.5, blastPower: 3, silent: true },
    sounds: { idle: null, hurt: 'entity.creeper.hurt',
      death: 'entity.creeper.death', fuse: 'entity.creeper.primed' }
  });

  MOBS.cave_spider = def('cave_spider', '洞穴蜘蛛', 'hostile', {
    health: 12, width: 0.7, height: 0.5, speed: 3.6, damage: 2, xp: [5, 5],
    plan: 'spider',
    model: { body: '#2a3a5a', head: '#32466e', leg: '#22304a', eye: '#c02020',
      scale: 0.62 },
    drops: [drop('string', 0, 2, 1, 1), drop('spider_eye', 0, 1, 0.33, 1)],
    spawn: mergeSpawn(HOSTILE_SPAWN, {
      biomes: ['mineshaft', 'cave'], group: [1, 1], weight: 3, maxY: 60
    }),
    flags: { climbs: true, leaps: true, poisons: true }
  });

  MOBS.witch = def('witch', '女巫', 'hostile', {
    health: 26, width: 0.6, height: 1.95, speed: 3.0, damage: 0, xp: [5, 5],
    plan: 'biped',
    model: { skin: '#b07a52', shirt: '#4a3a5e', robe: '#423354',
      sleeve: '#4a3a5e', hat: '#2e2438', nose: true, eye: '#7a3a9a', h: 1.95 },
    drops: [drop('glass_bottle', 0, 2, 1, 1), drop('glowstone_dust', 0, 2, 1, 1),
      drop('gunpowder', 0, 2, 1, 1), drop('redstone', 0, 2, 1, 1),
      drop('spider_eye', 0, 2, 1, 1), drop('sugar', 0, 2, 1, 1),
      drop('stick', 0, 2, 1, 1)],
    spawn: mergeSpawn(HOSTILE_SPAWN, {
      biomes: ['swamp', '*'], group: [1, 1], weight: 2
    }),
    flags: { shoots: true, ranged: true, throwsPotions: true, healsSelf: true,
      projectile: 'splash_potion', strafes: true }
  });

  MOBS.slime = def('slime', '史萊姆', 'hostile', {
    health: 16, width: 1.0, height: 1.0, speed: 2.6, damage: 3, xp: [2, 4],
    plan: 'slime',
    model: { body: 'rgba(90,200,90,0.75)', inner: '#4ab04a', eye: '#1d3a1d',
      size: 0.95 },
    drops: [drop('slimeball', 0, 2, 1, 1)],
    spawn: mergeSpawn(HOSTILE_SPAWN, {
      biomes: ['swamp', 'slime_chunk'], group: [1, 1], weight: 4, maxY: 70
    }),
    flags: { hops: true, splits: true, sizes: true }
  });

  MOBS.magma_cube = def('magma_cube', '岩漿立方怪', 'hostile', {
    health: 16, width: 1.0, height: 1.0, speed: 2.8, damage: 4, xp: [2, 4],
    plan: 'slime',
    model: { body: '#8a3a1c', inner: '#e87a2a', eye: '#f5c93d', size: 0.95 },
    drops: [drop('magma_cream', 0, 1, 1, 1)],
    spawn: spawnRule({
      biomes: ['nether_wastes', 'basalt_deltas', 'nether_fortress'],
      light: [0, 15], time: 'any', blockBelow: 'solid',
      group: [1, 1], weight: 5, dimension: 'nether'
    }),
    flags: { hops: true, splits: true, sizes: true, fireImmune: true,
      lavaSwims: true }
  });

  MOBS.blaze = def('blaze', '烈焰使者', 'hostile', {
    health: 20, width: 0.6, height: 1.8, speed: 3.2, damage: 6, xp: [10, 10],
    plan: 'blaze',
    model: { head: '#e8c93d', rod: '#d9a82a' },
    drops: [drop('blaze_rod', 0, 1, 1, 1)],
    spawn: spawnRule({
      biomes: ['nether_fortress'], light: [0, 15], time: 'any',
      blockBelow: 'any', group: [1, 1], weight: 4, dimension: 'nether'
    }),
    flags: { flying: true, hovers: true, shoots: true, ranged: true,
      projectile: 'fireball', fireImmune: true, waterHurt: true,
      burstShots: 3 }
  });

  MOBS.ghast = def('ghast', '地獄幽靈', 'hostile', {
    health: 10, width: 4.0, height: 4.0, speed: 2.6, damage: 0, xp: [5, 5],
    plan: 'ghast',
    model: { body: '#e8e8e8', tentacle: '#dcdcdc' },
    drops: [drop('ghast_tear', 0, 1, 1, 1), drop('gunpowder', 0, 2, 1, 1)],
    spawn: spawnRule({
      biomes: ['nether_wastes', 'soul_sand_valley', 'basalt_deltas'],
      light: [0, 15], time: 'any', blockBelow: 'any',
      group: [1, 1], weight: 3, dimension: 'nether'
    }),
    flags: { flying: true, hovers: true, shoots: true, ranged: true,
      projectile: 'ghast_fireball', explosiveProjectile: true,
      fireImmune: true },
    followRange: 64
  });

  MOBS.phantom = def('phantom', '夜魅', 'hostile', {
    health: 20, width: 0.9, height: 0.5, speed: 6.5, damage: 2, xp: [5, 5],
    plan: 'phantom',
    model: { body: '#3d4a7a', head: '#46558c', wing: '#33406e' },
    drops: [drop('phantom_membrane', 0, 1, 1, 1)],
    spawn: spawnRule({
      biomes: ['*'], light: [0, 7], time: 'night', blockBelow: 'any',
      group: [1, 2], weight: 2, needsSky: true
    }),
    flags: { flying: true, swoops: true, undead: true, burnsInSunlight: true,
      insomnia: true },
    followRange: 48
  });

  MOBS.drowned = def('drowned', '沉屍', 'hostile', {
    health: 20, width: 0.6, height: 1.95, speed: 2.8, damage: 3, xp: [5, 5],
    plan: 'biped',
    model: { skin: '#4a7a6a', shirt: '#3d6a5e', pants: '#33544c',
      sleeve: '#4a7a6a', hair: '#2a4a42', armsForward: true, eye: '#101a16',
      h: 1.95 },
    drops: [drop('rotten_flesh', 0, 2, 1, 1), drop('copper_ingot', 0, 1, 0.11),
      drop('trident', 0, 1, 0.085), drop('nautilus_shell', 0, 1, 0.03)],
    spawn: spawnRule({
      biomes: ['ocean', 'river', 'deep_ocean', 'cold_ocean', 'warm_ocean'],
      light: [0, 7], time: 'any', blockBelow: 'water', needsWater: true,
      group: [1, 1], weight: 6
    }),
    flags: { undead: true, swimming: true, amphibious: true,
      huntsVillagers: true, equipment: true, throwsTrident: true },
    category: 'water'
  });

  MOBS.husk = def('husk', '屍殼', 'hostile', {
    health: 20, width: 0.6, height: 1.95, speed: 2.9, damage: 3, xp: [5, 5],
    plan: 'biped',
    model: { skin: '#9a8a6a', shirt: '#8a7a5e', pants: '#7a6c52',
      sleeve: '#9a8a6a', hair: '#6a5c42', armsForward: true, eye: '#1a1408',
      h: 1.95 },
    drops: [drop('rotten_flesh', 0, 2, 1, 1), drop('iron_ingot', 0, 1, 0.025)],
    spawn: mergeSpawn(HOSTILE_SPAWN, {
      biomes: ['desert'], group: [1, 1], weight: 8, needsSky: true
    }),
    flags: { undead: true, huntsVillagers: true, equipment: true,
      inflictsHunger: true }
  });

  MOBS.stray = def('stray', '流浪者', 'hostile', {
    health: 20, width: 0.6, height: 1.99, speed: 3.1, damage: 2, xp: [5, 5],
    plan: 'biped',
    model: { skin: '#d8dde2', shirt: '#5a6a7a', pants: '#4a5a6a',
      sleeve: '#d0d6dc', w: 0.52, h: 1.99, armW: 0.13, eye: '#2a4a6a',
      hat: '#6a7a8a' },
    drops: [drop('arrow', 0, 2, 1, 1), drop('bone', 0, 2, 1, 1),
      drop('bow', 0, 1, 0.085)],
    spawn: mergeSpawn(HOSTILE_SPAWN, {
      biomes: ['snowy_plains', 'ice_spikes', 'snowy_taiga', 'frozen_river'],
      group: [1, 1], weight: 6, needsSky: true
    }),
    flags: { undead: true, shoots: true, ranged: true, strafes: true,
      equipment: true, projectile: 'arrow', slownessArrows: true }
  });

  MOBS.pillager = def('pillager', '掠奪者', 'hostile', {
    health: 24, width: 0.6, height: 1.95, speed: 3.1, damage: 3, xp: [5, 5],
    plan: 'biped',
    model: { skin: '#9a9a9a', shirt: '#4a3a2e', pants: '#3a2e24',
      sleeve: '#4a3a2e', belt: '#2e241c', eye: '#2a5a2a', h: 1.95 },
    drops: [drop('arrow', 0, 2, 1, 1), drop('crossbow', 0, 1, 0.085)],
    spawn: mergeSpawn(HOSTILE_SPAWN, {
      biomes: ['plains', 'forest', 'taiga', 'savanna', 'desert'],
      group: [1, 3], weight: 3
    }),
    flags: { illager: true, shoots: true, ranged: true, strafes: true,
      projectile: 'arrow', huntsVillagers: true, equipment: true,
      patrol: true }
  });

  MOBS.vindicator = def('vindicator', '衛道士', 'hostile', {
    health: 24, width: 0.6, height: 1.95, speed: 3.6, damage: 7, xp: [5, 5],
    plan: 'biped',
    model: { skin: '#9a9a9a', shirt: '#3d4a3d', pants: '#2e3a2e',
      sleeve: '#3d4a3d', belt: '#8a6a2a', eye: '#2a5a2a', h: 1.95 },
    drops: [drop('emerald', 0, 1, 1, 1), drop('iron_axe', 0, 1, 0.085)],
    spawn: mergeSpawn(HOSTILE_SPAWN, {
      biomes: ['dark_forest', 'woodland_mansion'], group: [1, 1], weight: 2
    }),
    flags: { illager: true, huntsVillagers: true, equipment: true,
      breaksDoors: true, fastChase: true }
  });

  MOBS.evoker = def('evoker', '喚魔者', 'hostile', {
    health: 24, width: 0.6, height: 1.95, speed: 3.0, damage: 6, xp: [10, 10],
    plan: 'biped',
    model: { skin: '#9a9a9a', shirt: '#2e2e3d', robe: '#262634',
      sleeve: '#2e2e3d', belt: '#c9a227', eye: '#2a5a2a', h: 1.95 },
    drops: [drop('totem_of_undying', 1, 1), drop('emerald', 0, 1, 1, 1)],
    spawn: mergeSpawn(HOSTILE_SPAWN, {
      biomes: ['dark_forest', 'woodland_mansion'], group: [1, 1], weight: 1
    }),
    flags: { illager: true, summonsVex: true, evokerFangs: true,
      huntsVillagers: true, strafes: true }
  });

  MOBS.ravager = def('ravager', '劫毀獸', 'hostile', {
    health: 100, width: 1.95, height: 2.2, speed: 3.8, damage: 12, xp: [20, 20],
    plan: 'ravager',
    model: { body: '#6a6a72', head: '#75757e', leg: '#5d5d64', snout: '#4a4a52',
      horn: '#3a3a40' },
    drops: [drop('saddle', 1, 1)],
    spawn: mergeSpawn(HOSTILE_SPAWN, {
      biomes: ['plains', 'village'], group: [1, 1], weight: 0
    }),
    flags: { illager: true, charges: true, roars: true, breaksBlocks: true,
      huntsVillagers: true, knockbackResist: true },
    knockbackResist: 0.75, attackCooldown: 1.6, attackRange: 2.4
  });

  MOBS.warden = def('warden', '監守者', 'hostile', {
    health: 500, width: 0.9, height: 2.9, speed: 3.4, damage: 16, xp: [5, 5],
    plan: 'warden',
    model: { skin: '#1e3a42', body: '#24444e', horn: '#d8e4e0' },
    drops: [drop('sculk_catalyst', 1, 1)],
    spawn: spawnRule({
      biomes: ['deep_dark'], light: [0, 0], time: 'any',
      blockBelow: 'solid', group: [1, 1], weight: 0, maxY: 0
    }),
    flags: { boss: true, warden: true, blind: true, sniffs: true,
      sonicBoom: true, darknessPulse: true, knockbackResist: true,
      persistent: true },
    knockbackResist: 1, attackRange: 2.4, followRange: 48
  });

  MOBS.ender_dragon = def('ender_dragon', '終界龍', 'hostile', {
    health: 200, width: 8.0, height: 3.0, speed: 9.0, damage: 10,
    xp: [12000, 12000],
    plan: 'dragon',
    model: { body: '#1c1c24', head: '#22222c', belly: '#8a8a9a',
      wing: '#2c2c38', horn: '#c9c9d4', leg: '#1c1c24' },
    drops: [],
    spawn: spawnRule({
      biomes: ['the_end'], light: [0, 15], time: 'any', blockBelow: 'any',
      group: [1, 1], weight: 0, dimension: 'end'
    }),
    flags: { boss: true, dragon: true, flying: true, circles: true,
      perches: true, breathes: true, knockbackResist: true,
      persistent: true, breaksBlocks: true },
    knockbackResist: 1, followRange: 128, attackRange: 4
  });

  MOBS.wither = def('wither', '凋零怪', 'hostile', {
    health: 300, width: 0.9, height: 3.5, speed: 4.2, damage: 8,
    xp: [50, 50],
    plan: 'wither',
    model: { body: '#2b2b33', head: '#33333d' },
    drops: [drop('nether_star', 1, 1)],
    spawn: spawnRule({
      biomes: ['*'], light: [0, 15], time: 'any', blockBelow: 'any',
      group: [1, 1], weight: 0
    }),
    flags: { boss: true, wither: true, flying: true, hovers: true,
      shoots: true, ranged: true, projectile: 'wither_skull',
      explosiveProjectile: true, knockbackResist: true,
      persistent: true, breaksBlocks: true, regen: true },
    knockbackResist: 1, followRange: 64
  });

  V.MOB_TYPES = Object.keys(MOBS);

  function mobDef(type) {
    return MOBS[type] || null;
  }
  V.mobDef = mobDef;

  function isHostileType(type) {
    var d = MOBS[type];
    return !!d && d.hostile === 'hostile';
  }
  V.isHostileType = isHostileType;

  function typesByCategory(category) {
    return V.MOB_TYPES.filter(function (t) {
      return MOBS[t].category === category;
    });
  }
  V.typesByCategory = typesByCategory;

  /* ================================================================
   * 5. 世界存取（防禦式：world 介面可缺）
   * ================================================================ */

  function getBlock(world, x, y, z) {
    if (!world) return BLOCK.air;
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    try {
      if (typeof world.getBlock === 'function') {
        var b = world.getBlock(x, y, z);
        if (b === null || b === undefined) return BLOCK.air;
        if (typeof b === 'object') return num(b.id, BLOCK.air);
        return b | 0;
      }
      if (typeof world.blockAt === 'function') return world.blockAt(x, y, z) | 0;
      if (world.blocks && typeof world.blocks === 'object') {
        var key = x + ',' + y + ',' + z;
        return num(world.blocks[key], BLOCK.air) | 0;
      }
    } catch (err) {
      return BLOCK.air;
    }
    return BLOCK.air;
  }
  V.getBlockSafe = getBlock;

  function blockProps(id) {
    if (V.BLOCKS) {
      var entry = null;
      if (Array.isArray(V.BLOCKS)) entry = V.BLOCKS[id];
      else if (typeof V.BLOCKS === 'object') {
        entry = V.BLOCKS[id];
        if (!entry) {
          for (var name in V.BLOCKS) {
            var e = V.BLOCKS[name];
            if (e && e.id === id) { entry = e; break; }
          }
        }
      }
      if (entry && typeof entry === 'object') return entry;
    }
    return null;
  }

  function isSolidBlockId(id) {
    if (id === BLOCK.air) return false;
    var props = blockProps(id);
    if (props) {
      if (typeof props.solid === 'boolean') return props.solid;
      if (typeof props.collidable === 'boolean') return props.collidable;
      if (props.liquid) return false;
    }
    return !NON_SOLID[id];
  }
  V.isSolidBlockId = isSolidBlockId;

  function isSolidAt(world, x, y, z) {
    if (world && typeof world.isSolidAt === 'function') {
      try {
        return !!world.isSolidAt(Math.floor(x), Math.floor(y), Math.floor(z));
      } catch (err) { /* 落到 fallback */ }
    }
    return isSolidBlockId(getBlock(world, x, y, z));
  }
  V.isSolidAtSafe = isSolidAt;

  function isLiquidId(id) {
    return id === BLOCK.water || id === BLOCK.lava;
  }

  function blockAtEntity(world, e, dy) {
    return getBlock(world, e.x, e.y + (dy || 0), e.z);
  }

  function inWater(world, e) {
    var feet = blockAtEntity(world, e, 0.2);
    var mid = blockAtEntity(world, e, (e.height || 1) * 0.5);
    return feet === BLOCK.water || mid === BLOCK.water;
  }

  function headInWater(world, e) {
    return getBlock(world, e.x, eyeY(e), e.z) === BLOCK.water;
  }

  function inLava(world, e) {
    return blockAtEntity(world, e, 0.2) === BLOCK.lava ||
      blockAtEntity(world, e, (e.height || 1) * 0.5) === BLOCK.lava;
  }

  /* 時間正規化：回傳 0..24000 tick */
  function timeOfDay(world, ctx) {
    var raw = null;
    if (ctx) {
      if (isNum(ctx.timeOfDay)) raw = ctx.timeOfDay;
      else if (isNum(ctx.time)) raw = ctx.time;
    }
    if (raw === null && world) {
      if (isNum(world.timeOfDay)) raw = world.timeOfDay;
      else if (isNum(world.time)) raw = world.time;
      else if (isNum(world.dayTime)) raw = world.dayTime;
    }
    if (raw === null) return 6000; /* 預設正午 */
    if (raw > 0 && raw <= 1) return raw * 24000;
    var t = raw % 24000;
    if (t < 0) t += 24000;
    return t;
  }
  V.timeOfDay = timeOfDay;

  function isDaytime(world, ctx) {
    if (ctx && typeof ctx.isDay === 'boolean') return ctx.isDay;
    if (world && typeof world.isDay === 'boolean') return world.isDay;
    var t = timeOfDay(world, ctx);
    return t < 12300 || t > 23850;
  }
  V.isDaytime = isDaytime;

  /* 日照強度 0..1（正午 1、午夜 0） */
  function daylightFactor(world, ctx) {
    var t = timeOfDay(world, ctx);
    var angle = ((t - 6000) / 24000) * TAU;
    return clamp(Math.cos(angle) * 0.5 + 0.5, 0, 1);
  }
  V.daylightFactor = daylightFactor;

  function dimensionOf(world, ctx) {
    if (ctx && ctx.dimension) return ctx.dimension;
    if (world && world.dimension) return world.dimension;
    return 'overworld';
  }

  var BIOME_ALIASES = {
    '平原': 'plains', '沙漠': 'desert', '森林': 'forest', '雪原': 'snowy_plains',
    '針葉林': 'taiga', '叢林': 'jungle', '沼澤': 'swamp', '海洋': 'ocean',
    '河流': 'river', '海灘': 'beach', '村莊': 'village', '草原': 'savanna',
    '山地': 'windswept_hills', '地獄': 'nether_wastes', '終界': 'the_end',
    '深暗之域': 'deep_dark', '花林': 'flower_forest', '樺木林': 'birch_forest',
    '黑森林': 'dark_forest', '草甸': 'meadow', '冰刺之地': 'ice_spikes',
    '緋紅森林': 'crimson_forest', '玄武岩三角洲': 'basalt_deltas',
    '靈魂砂峽谷': 'soul_sand_valley', '地獄要塞': 'nether_fortress',
    '洞穴': 'cave', '廢棄礦坑': 'mineshaft'
  };

  function biomeAt(world, x, z, ctx) {
    var raw = null;
    try {
      if (world && typeof world.getBiome === 'function') raw = world.getBiome(x, z);
      else if (world && typeof world.biomeAt === 'function') raw = world.biomeAt(x, z);
      else if (ctx && ctx.biome) raw = ctx.biome;
      else if (world && world.biome) raw = world.biome;
    } catch (err) {
      raw = null;
    }
    if (!raw) return 'plains';
    if (typeof raw === 'object') raw = raw.id || raw.name || 'plains';
    raw = String(raw).toLowerCase();
    return BIOME_ALIASES[raw] || raw;
  }
  V.biomeAtSafe = biomeAt;

  function biomeMatches(ruleBiomes, biome) {
    if (!ruleBiomes || ruleBiomes.length === 0) return true;
    for (var i = 0; i < ruleBiomes.length; i++) {
      var want = ruleBiomes[i];
      if (want === '*') return true;
      if (want === biome) return true;
      /* 家族比對：ocean 涵蓋 deep_ocean、cold_ocean 等 */
      if (biome.indexOf(want) !== -1) return true;
      if (want === 'ocean' && biome.indexOf('ocean') !== -1) return true;
      if (want === 'forest' && biome.indexOf('forest') !== -1) return true;
      if (want === 'taiga' && biome.indexOf('taiga') !== -1) return true;
      if (want === 'snowy' && (biome.indexOf('snowy') !== -1 ||
          biome.indexOf('frozen') !== -1 || biome.indexOf('ice') !== -1)) return true;
    }
    return false;
  }

  /* 光照：回傳 {sky, block, effective}，effective 計入日照衰減 */
  function lightAt(world, x, y, z, ctx) {
    var sky = null;
    var block = 0;
    if (world && typeof world.getLight === 'function') {
      try {
        var raw = world.getLight(Math.floor(x), Math.floor(y), Math.floor(z));
        if (isNum(raw)) {
          sky = raw;
        } else if (raw && typeof raw === 'object') {
          sky = isNum(raw.sky) ? raw.sky : null;
          block = isNum(raw.block) ? raw.block : 0;
        }
      } catch (err) {
        sky = null;
      }
    }
    if (sky === null) {
      /* 無光照系統：以是否能看到天空粗估（向上掃描） */
      sky = canSeeSky(world, x, y, z) ? 15 : 0;
      var here = getBlock(world, x, y, z);
      if (here === BLOCK.torch) block = 14;
      else if (here === BLOCK.glowstone) block = 15;
      else if (here === BLOCK.lava) block = 15;
      else if (here === BLOCK.fire) block = 15;
    }
    var day = daylightFactor(world, ctx);
    /* 夜晚天空光衰減到約 4（滿月） */
    var skyEffective = Math.round(sky * (0.27 + 0.73 * day));
    return {
      sky: sky, block: block,
      effective: clamp(Math.max(block, skyEffective), 0, 15)
    };
  }
  V.lightAt = lightAt;

  function canSeeSky(world, x, y, z) {
    if (world && typeof world.canSeeSky === 'function') {
      try {
        return !!world.canSeeSky(Math.floor(x), Math.floor(y), Math.floor(z));
      } catch (err) { /* fallback */ }
    }
    var startY = Math.floor(y) + 1;
    var limit = Math.min(startY + 64, 320);
    for (var yy = startY; yy < limit; yy++) {
      var id = getBlock(world, x, yy, z);
      if (isSolidBlockId(id) && id !== BLOCK.leaves && id !== BLOCK.glass) {
        return false;
      }
      if (id === BLOCK.leaves) return false;
    }
    return true;
  }
  V.canSeeSkySafe = canSeeSky;

  /* 從 y 向下找地面（第一個實心方塊頂面），找不到回傳 null */
  function groundY(world, x, y, z, maxDrop) {
    var start = Math.floor(y);
    var limit = start - (maxDrop || 64);
    for (var yy = start; yy >= limit; yy--) {
      if (isSolidAt(world, x, yy, z)) return yy + 1;
      var id = getBlock(world, x, yy, z);
      if (id === BLOCK.water || id === BLOCK.lava) return yy + 1;
    }
    return null;
  }
  V.groundY = groundY;

  function surfaceY(world, x, z) {
    if (world && typeof world.getHeight === 'function') {
      try {
        var h = world.getHeight(Math.floor(x), Math.floor(z));
        if (isNum(h)) return h;
      } catch (err) { /* fallback */ }
    }
    if (world && typeof world.heightAt === 'function') {
      try {
        var h2 = world.heightAt(Math.floor(x), Math.floor(z));
        if (isNum(h2)) return h2;
      } catch (err) { /* fallback */ }
    }
    for (var y = 200; y >= -32; y--) {
      if (isSolidAt(world, x, y, z)) return y + 1;
      if (getBlock(world, x, y, z) === BLOCK.water) return y + 1;
    }
    return null;
  }
  V.surfaceY = surfaceY;

  /* 該格是否可站立：腳下實心、身體淨空（依高度） */
  function canStandAt(world, x, y, z, height) {
    var bx = Math.floor(x);
    var by = Math.floor(y);
    var bz = Math.floor(z);
    if (!isSolidAt(world, bx, by - 1, bz)) {
      var below = getBlock(world, bx, by - 1, bz);
      if (below !== BLOCK.water) return false;
    }
    var cells = Math.max(1, Math.ceil(height || 1.8));
    for (var i = 0; i < cells; i++) {
      var id = getBlock(world, bx, by + i, bz);
      if (isSolidBlockId(id)) return false;
      if (id === BLOCK.lava || id === BLOCK.cactus) return false;
    }
    return true;
  }
  V.canStandAt = canStandAt;

  function headroomAt(world, x, y, z) {
    var by = Math.floor(y);
    var room = 0;
    for (var i = 0; i < 8; i++) {
      if (isSolidAt(world, x, by + i, z)) break;
      room++;
    }
    return room;
  }

  /* 視線：3D DDA 體素走訪，實心方塊（樹葉/玻璃除外）阻擋 */
  function hasLineOfSight(world, ax, ay, az, bx, by, bz) {
    var dx = bx - ax;
    var dy = by - ay;
    var dz = bz - az;
    var distTotal = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (distTotal < 0.001) return true;
    var step = 0.25;
    var steps = Math.ceil(distTotal / step);
    var startCell = [Math.floor(ax), Math.floor(ay), Math.floor(az)];
    var endCell = [Math.floor(bx), Math.floor(by), Math.floor(bz)];
    var lastCell = null;
    for (var i = 1; i < steps; i++) {
      var t = i / steps;
      var x = ax + dx * t;
      var y = ay + dy * t;
      var z = az + dz * t;
      var cx = Math.floor(x);
      var cy = Math.floor(y);
      var cz = Math.floor(z);
      var key = cx + ',' + cy + ',' + cz;
      if (key === lastCell) continue;
      lastCell = key;
      if (cx === startCell[0] && cy === startCell[1] && cz === startCell[2]) continue;
      if (cx === endCell[0] && cy === endCell[1] && cz === endCell[2]) continue;
      var id = getBlock(world, cx, cy, cz);
      if (id === BLOCK.air || id === BLOCK.water || id === BLOCK.glass ||
          id === BLOCK.torch || id === BLOCK.wheat_crop ||
          id === BLOCK.flower || id === BLOCK.tall_grass ||
          id === BLOCK.cobweb || id === BLOCK.door) {
        continue;
      }
      if (isSolidBlockId(id)) return false;
    }
    return true;
  }
  V.hasLineOfSight = hasLineOfSight;

  function entityLineOfSight(world, a, b) {
    return hasLineOfSight(world, a.x, eyeY(a), a.z, b.x, eyeY(b), b.z);
  }

  /* ================================================================
   * 6. 事件
   * ================================================================ */

  function emit(ctx, mob, event) {
    event.mobId = mob ? mob.id : null;
    event.mobType = mob ? mob.type : null;
    if (ctx && Array.isArray(ctx.events)) ctx.events.push(event);
    if (ctx && Array.isArray(ctx._out)) ctx._out.push(event);
    return event;
  }

  function emitSound(ctx, mob, kind) {
    var d = mobDef(mob.type);
    if (!d) return;
    var name = d.sounds[kind];
    if (!name) return;
    emit(ctx, mob, {
      type: 'sound', sound: name, kind: kind,
      x: mob.x, y: mob.y, z: mob.z, volume: 1,
      pitch: 0.9 + rand(ctx) * 0.2
    });
  }

  function emitParticles(ctx, mob, particle, count, spread) {
    emit(ctx, mob, {
      type: 'particles', particle: particle, count: count || 8,
      x: mob.x, y: centerY(mob), z: mob.z, spread: spread || 0.4
    });
  }

  /* ================================================================
   * 7. 內建物理 fallback（V.moveEntity 缺席時）
   * AABB 逐軸碰撞；速度單位 格/秒；重力 -28（近似原版手感）
   * ================================================================ */

  var GRAVITY = 28;
  var TERMINAL_VELOCITY = 55;

  function aabbCollides(world, e, x, y, z) {
    var half = (e.width || 0.6) / 2;
    var minX = Math.floor(x - half);
    var maxX = Math.floor(x + half - 0.0001);
    var minY = Math.floor(y);
    var maxY = Math.floor(y + (e.height || 1.8) - 0.0001);
    var minZ = Math.floor(z - half);
    var maxZ = Math.floor(z + half - 0.0001);
    for (var bx = minX; bx <= maxX; bx++) {
      for (var by = minY; by <= maxY; by++) {
        for (var bz = minZ; bz <= maxZ; bz++) {
          if (isSolidAt(world, bx, by, bz)) {
            /* 柵欄視為 1.5 高：腳底高於 1.5 即可越過 */
            if (getBlock(world, bx, by, bz) === BLOCK.fence &&
                y >= by + 1.5) {
              continue;
            }
            return { x: bx, y: by, z: bz };
          }
        }
      }
    }
    return null;
  }

  function moveAxis(world, e, axis, amount) {
    if (amount === 0) return false;
    var nx = e.x + (axis === 'x' ? amount : 0);
    var ny = e.y + (axis === 'y' ? amount : 0);
    var nz = e.z + (axis === 'z' ? amount : 0);
    var hit = aabbCollides(world, e, nx, ny, nz);
    if (!hit) {
      e.x = nx; e.y = ny; e.z = nz;
      return false;
    }
    /* 二分逼近接觸面，避免嵌入 */
    var lo = 0;
    var hi = 1;
    for (var i = 0; i < 8; i++) {
      var mid = (lo + hi) / 2;
      var tx = e.x + (axis === 'x' ? amount * mid : 0);
      var ty = e.y + (axis === 'y' ? amount * mid : 0);
      var tz = e.z + (axis === 'z' ? amount * mid : 0);
      if (aabbCollides(world, e, tx, ty, tz)) hi = mid;
      else lo = mid;
    }
    if (axis === 'x') e.x += amount * lo;
    if (axis === 'y') e.y += amount * lo;
    if (axis === 'z') e.z += amount * lo;
    return true;
  }

  var moveEntityBroken = false;

  function integratePhysics(world, mob, dt, ctx) {
    var d = mobDef(mob.type);
    var flags = d ? d.flags : {};
    var flying = flags.flying || mob.flying;
    var swimmingNow = inWater(world, mob) || inLava(world, mob);
    mob.inWater = inWater(world, mob);
    mob.inLava = inLava(world, mob);

    if (V.moveEntity && !moveEntityBroken && !ctxForceFallback(ctx)) {
      var beforeX = mob.x;
      var beforeY = mob.y;
      var beforeZ = mob.z;
      try {
        V.moveEntity(world, mob, dt);
        mob._usedExternalPhysics = true;
        /* 外部物理若完全沒動且速度非零，視為簽名不符，改用內建 */
        var moved = Math.abs(mob.x - beforeX) + Math.abs(mob.y - beforeY) +
          Math.abs(mob.z - beforeZ);
        var speed = Math.abs(mob.vx) + Math.abs(mob.vy) + Math.abs(mob.vz);
        if (moved < 0.00001 && speed > 0.5 && mob._externalStuck === undefined) {
          mob._externalStuck = 1;
        } else if (moved >= 0.00001) {
          mob._externalStuck = 0;
        }
        if (mob._externalStuck > 30) moveEntityBroken = true;
        else if (mob._externalStuck) mob._externalStuck++;
        return;
      } catch (err) {
        moveEntityBroken = true;
      }
    }

    /* 重力 / 浮力 */
    if (flying) {
      /* 飛行生物速度由 AI 直接控制，僅做阻尼 */
      mob.vx *= Math.pow(0.12, dt);
      mob.vz *= Math.pow(0.12, dt);
      mob.vy *= Math.pow(0.05, dt);
    } else if (swimmingNow) {
      var buoyancy = mob.wantSwimUp ? 14 : 6;
      mob.vy += (buoyancy - GRAVITY * 0.32) * dt;
      mob.vy = clamp(mob.vy, -3.2, 3.6);
      var waterDrag = Math.pow(0.18, dt);
      mob.vx *= waterDrag;
      mob.vz *= waterDrag;
      if (flags.aquatic && !mob.dead) {
        /* 水生生物保持在水中，不被浮力推出水面太遠 */
        if (!headInWater(world, mob) && mob.vy > 0) mob.vy *= 0.4;
      }
    } else if (flags.climbs && mob.climbing) {
      mob.vy = clamp(mob.vy, -2.4, 2.8);
    } else {
      mob.vy -= GRAVITY * dt;
      if (mob.vy < -TERMINAL_VELOCITY) mob.vy = -TERMINAL_VELOCITY;
      if (flags.slowFall && mob.vy < -2.2 && !mob.onGround) {
        /* 雞拍翅緩降 */
        mob.vy = -2.2;
        mob.flapping = true;
      } else {
        mob.flapping = false;
      }
      var airDrag = mob.onGround ? Math.pow(0.001, dt) : Math.pow(0.35, dt);
      if (mob._knockbackTime > 0) {
        mob.vx *= Math.pow(0.02, dt);
        mob.vz *= Math.pow(0.02, dt);
      } else if (!mob._steering) {
        mob.vx *= airDrag;
        mob.vz *= airDrag;
      }
    }

    var prevVy = mob.vy;
    var wasGround = mob.onGround;
    mob.hitWall = false;

    if (moveAxis(world, mob, 'x', mob.vx * dt)) {
      mob.hitWall = true;
      mob.vx = 0;
    }
    if (moveAxis(world, mob, 'z', mob.vz * dt)) {
      mob.hitWall = true;
      mob.vz = 0;
    }
    var hitY = moveAxis(world, mob, 'y', mob.vy * dt);
    if (hitY) {
      if (mob.vy < 0) {
        mob.onGround = true;
        mob.landingVy = prevVy;
        if (!wasGround) mob.justLanded = true;
      } else if (mob.vy > 0) {
        mob.hitCeiling = true;
      }
      mob.vy = 0;
    } else {
      /* 腳下 0.05 內有地面視為站立（避免抖動） */
      mob.onGround = !!aabbCollides(world, mob, mob.x, mob.y - 0.06, mob.z) &&
        mob.vy <= 0;
      if (mob.onGround && mob.vy < 0) mob.vy = 0;
    }
    if (flying) mob.onGround = false;
  }

  function ctxForceFallback(ctx) {
    return !!(ctx && ctx.forceFallbackPhysics);
  }

  /* ================================================================
   * 8. 轉向與移動 steering
   * ================================================================ */

  function faceTowards(mob, tx, tz, dt, turnSpeed) {
    var target = yawTo(mob.x, mob.z, tx, tz);
    var maxStep = (turnSpeed || 7) * dt;
    mob.yaw = turnTowards(mob.yaw || 0, target, maxStep);
    return Math.abs(angleDiff(mob.yaw, target));
  }

  function lookAt(mob, tx, ty, tz, dt) {
    faceTowards(mob, tx, tz, dt, 9);
    var targetPitch = pitchTo(mob.x, eyeY(mob), mob.z, tx, ty, tz);
    var maxStep = 6 * dt;
    var diff = targetPitch - (mob.pitch || 0);
    mob.pitch = clamp((mob.pitch || 0) + clamp(diff, -maxStep, maxStep),
      -1.4, 1.4);
  }

  function effectSpeedMul(mob) {
    var mul = 1;
    if (mob.effects) {
      if (mob.effects.slowness) {
        mul *= Math.max(0.2, 1 - 0.15 * (mob.effects.slowness.amp + 1));
      }
      if (mob.effects.speed) {
        mul *= 1 + 0.2 * (mob.effects.speed.amp + 1);
      }
    }
    if (mob.baby) mul *= 1.15;
    if (mob.sitting) mul = 0;
    if (mob.leashed && mob.leashAnchor) {
      var d = dist(mob.x, mob.y, mob.z,
        mob.leashAnchor.x, mob.leashAnchor.y, mob.leashAnchor.z);
      if (d > 10) mul = 0;
      else if (d > 6) mul *= 0.4;
    }
    return mul;
  }

  /* 朝目標水平移動；處理跳躍越障、懸崖迴避、水/熔岩迴避 */
  function steerTowards(world, mob, tx, ty, tz, dt, speedMul, ctx) {
    var d = mobDef(mob.type);
    var flags = d ? d.flags : {};
    var dx = tx - mob.x;
    var dz = tz - mob.z;
    var horiz = Math.sqrt(dx * dx + dz * dz);
    mob._steering = true;
    if (horiz < 0.05) {
      mob.vx = 0;
      mob.vz = 0;
      return 0;
    }
    var dirX = dx / horiz;
    var dirZ = dz / horiz;
    faceTowards(mob, tx, tz, dt, flags.fastChase ? 10 : 7);

    /* 分離：避免與其他生物重疊 */
    var sepX = 0;
    var sepZ = 0;
    var entities = ctxEntities(ctx, world);
    for (var i = 0; i < entities.length; i++) {
      var other = entities[i];
      if (!other || other === mob || other.dead) continue;
      if (other.kind && other.kind !== 'mob') continue;
      var odx = mob.x - other.x;
      var odz = mob.z - other.z;
      var od = Math.sqrt(odx * odx + odz * odz);
      var minDist = ((mob.width || 0.6) + (other.width || 0.6)) / 2 + 0.12;
      if (od > 0.001 && od < minDist) {
        var push = (minDist - od) / minDist;
        sepX += (odx / od) * push * 1.4;
        sepZ += (odz / od) * push * 1.4;
      }
    }

    var speed = (d ? d.speed : 2.5) * (speedMul === undefined ? 1 : speedMul) *
      effectSpeedMul(mob);
    if (mob.inWater && !flags.aquatic && !flags.swimming) speed *= 0.62;
    var slowId = blockAtEntity(world, mob, 0.1);
    if (SLOW_BLOCKS[slowId] !== undefined && !flags.fireImmune) {
      speed *= SLOW_BLOCKS[slowId];
    }
    if (mob._knockbackTime > 0) {
      /* 擊退期間 steering 減弱，讓擊退有感 */
      speed *= 0.25;
    }

    var wantVx = dirX * speed + sepX;
    var wantVz = dirZ * speed + sepZ;
    var accel = mob.onGround || flags.flying || mob.inWater ? 14 : 4.5;
    var blend = clamp(accel * dt, 0, 1);
    mob.vx = lerp(mob.vx, wantVx, blend);
    mob.vz = lerp(mob.vz, wantVz, blend);

    if (flags.flying) {
      var targetY = ty === undefined || ty === null ? mob.y : ty;
      var dy = targetY - mob.y;
      mob.vy = clamp(dy * 2.2, -speed * 0.9, speed * 0.9);
      if (mob.hoverBob) {
        mob.vy += Math.sin(mob.age * 3.1 + mob.id) * 0.35;
      }
      return horiz;
    }

    if (flags.aquatic || (flags.swimming && mob.inWater)) {
      var swimTargetY = ty === undefined || ty === null ? mob.y : ty;
      mob.wantSwimUp = swimTargetY > mob.y + 0.25;
      if (mob.inWater) {
        mob.vy = clamp((swimTargetY - mob.y) * 2.4, -2.6, 2.8);
      }
      return horiz;
    }

    /* 陸地生物：前方障礙跳躍 / 懸崖檢查 */
    if (mob.onGround && !mob.inWater) {
      var probeDist = (mob.width || 0.6) / 2 + 0.45;
      var aheadX = mob.x + dirX * probeDist;
      var aheadZ = mob.z + dirZ * probeDist;
      var feetBlock = getBlock(world, aheadX, mob.y + 0.15, aheadZ);
      var headBlock = getBlock(world, aheadX, mob.y + 1.15, aheadZ);
      var aboveBlock = getBlock(world, aheadX, mob.y + 2.15, aheadZ);
      var feetSolid = isSolidBlockId(feetBlock) || feetBlock === BLOCK.fence;
      if (feetSolid && !isSolidBlockId(headBlock) &&
          !isSolidBlockId(aboveBlock) && feetBlock !== BLOCK.fence) {
        mob.vy = 8.6; /* 跳上一格 */
        mob.onGround = false;
      } else if (feetSolid && flags.climbs) {
        mob.climbing = true;
        mob.vy = 2.8;
      } else if (mob.hitWall) {
        /* 撞牆且跳不上去：嘗試側移繞行 */
        mob.vx += -dirZ * speed * 0.55 * (mob._detourSide || 1);
        mob.vz += dirX * speed * 0.55 * (mob._detourSide || 1);
        if (rand(ctx) < dt * 0.7) mob._detourSide = -(mob._detourSide || 1);
        if (!isSolidBlockId(headBlock)) {
          mob.vy = 8.6;
          mob.onGround = false;
        }
      }

      /* 懸崖迴避（被動/中立與追逐中的謹慎生物） */
      var careful = !d || d.hostile !== 'hostile' || mob.state === 'wander' ||
        mob.state === 'follow' || mob.state === 'tempt';
      if (careful && !flags.flying) {
        var cliffX = mob.x + dirX * (probeDist + 0.35);
        var cliffZ = mob.z + dirZ * (probeDist + 0.35);
        var ground = groundY(world, cliffX, mob.y + 0.5, cliffZ, 8);
        var drop = ground === null ? 99 : mob.y - ground;
        var intoWater = getBlock(world, cliffX, mob.y - 1, cliffZ) === BLOCK.water;
        var intoLava = getBlock(world, cliffX, mob.y - 1, cliffZ) === BLOCK.lava;
        if (intoLava || (drop > 3.2 && !intoWater && !flags.slowFall)) {
          mob.vx = lerp(mob.vx, -dirX * speed * 0.4, 0.7);
          mob.vz = lerp(mob.vz, -dirZ * speed * 0.4, 0.7);
          mob.blockedByCliff = true;
          if (mob.state === 'wander') mob.wanderTarget = null;
        } else {
          mob.blockedByCliff = false;
        }
      }

      /* 避免走進熔岩/仙人掌（除非免疫或正在逃命） */
      if (!flags.fireImmune && mob.state !== 'flee') {
        var danger = getBlock(world, aheadX, mob.y - 0.4, aheadZ);
        if (danger === BLOCK.lava || danger === BLOCK.cactus ||
            danger === BLOCK.magma_block) {
          mob.vx *= 0.15;
          mob.vz *= 0.15;
          mob.wanderTarget = null;
        }
      }
    }

    if (mob.inWater && !flags.aquatic) {
      /* 陸地生物游泳：往上浮並朝岸邊 */
      mob.wantSwimUp = true;
      if (ty !== undefined && ty !== null && ty > mob.y + 0.6 &&
          mob.hitWall) {
        mob.vy = Math.max(mob.vy, 3.4);
      }
    }
    return horiz;
  }

  function stopMoving(mob, dt) {
    var blend = clamp(12 * dt, 0, 1);
    mob.vx = lerp(mob.vx, 0, blend);
    mob.vz = lerp(mob.vz, 0, blend);
    mob._steering = true;
  }

  function ctxEntities(ctx, world) {
    if (ctx && Array.isArray(ctx.entities)) return ctx.entities;
    if (world && Array.isArray(world.entities)) return world.entities;
    return [];
  }

  /* ================================================================
   * 9. 建立生物（含變體、裝備、幼年、命名）
   * ================================================================ */

  var nextMobId = 1;

  var ARMOR_PIECES = [
    { slot: 'helmet', tiers: ['leather_helmet', 'chainmail_helmet',
      'iron_helmet', 'golden_helmet', 'diamond_helmet'], armor: [1, 2, 2, 2, 3] },
    { slot: 'chestplate', tiers: ['leather_chestplate', 'chainmail_chestplate',
      'iron_chestplate', 'golden_chestplate', 'diamond_chestplate'],
      armor: [3, 5, 6, 5, 8] },
    { slot: 'leggings', tiers: ['leather_leggings', 'chainmail_leggings',
      'iron_leggings', 'golden_leggings', 'diamond_leggings'],
      armor: [2, 4, 5, 3, 6] },
    { slot: 'boots', tiers: ['leather_boots', 'chainmail_boots',
      'iron_boots', 'golden_boots', 'diamond_boots'], armor: [1, 1, 2, 1, 3] }
  ];

  function rollEquipment(mob, d, rngFn, difficulty) {
    var eq = { helmet: null, chestplate: null, leggings: null, boots: null,
      mainHand: null, offHand: null };
    mob.equipment = eq;
    mob.armorValue = d.armor || 0;
    if (!d.flags.equipment && mob.type !== 'piglin') {
      if (mob.type === 'skeleton' || mob.type === 'stray') eq.mainHand = 'bow';
      if (mob.type === 'pillager') eq.mainHand = 'crossbow';
      if (mob.type === 'vindicator') eq.mainHand = 'iron_axe';
      if (mob.type === 'witch') eq.mainHand = 'potion';
      return eq;
    }
    var diff = difficulty || V.DIFFICULTY.normal;
    var chance = diff.equipmentChance || 0.06;
    if (mob.type === 'zombie' || mob.type === 'husk' ||
        mob.type === 'drowned') {
      if (rngFn() < 0.06) eq.mainHand = pick(rngFn, ['iron_sword', 'iron_shovel']);
      if (mob.type === 'drowned' && rngFn() < 0.15) eq.mainHand = 'trident';
      if (mob.type === 'drowned' && rngFn() < 0.03) eq.offHand = 'nautilus_shell';
    }
    if (mob.type === 'skeleton' || mob.type === 'stray') eq.mainHand = 'bow';
    if (mob.type === 'pillager') eq.mainHand = 'crossbow';
    if (mob.type === 'vindicator') eq.mainHand = 'iron_axe';
    if (mob.type === 'piglin') {
      eq.mainHand = rngFn() < 0.5 ? 'golden_sword' : 'crossbow';
      if (rngFn() < 0.2) eq.helmet = 'golden_helmet';
      if (rngFn() < 0.1) eq.chestplate = 'golden_chestplate';
    }
    if (rngFn() < chance * 2.2) {
      /* 區域難度越高裝備越好；此處以隨機階層近似 */
      var tierRoll = rngFn();
      var tier = tierRoll < 0.45 ? 0 : tierRoll < 0.7 ? 1 :
        tierRoll < 0.88 ? 2 : tierRoll < 0.97 ? 3 : 4;
      for (var i = 0; i < ARMOR_PIECES.length; i++) {
        var piece = ARMOR_PIECES[i];
        if (rngFn() < 0.72) {
          eq[piece.slot] = piece.tiers[tier];
          mob.armorValue += piece.armor[tier];
        }
      }
    }
    if ((mob.type === 'zombie' || mob.type === 'husk') && rngFn() < 0.02) {
      eq.helmet = 'carved_pumpkin';
      mob.armorValue += 0;
    }
    return eq;
  }

  function rollVariant(mob, d, rngFn, opts) {
    var variant = {};
    mob.variant = variant;
    switch (mob.type) {
      case 'sheep': {
        var wool = pickWeighted(rngFn, V.WOOL_COLORS);
        variant.woolColor = opts.woolColor || (wool ? wool.id : 'white');
        var woolEntry = null;
        for (var i = 0; i < V.WOOL_COLORS.length; i++) {
          if (V.WOOL_COLORS[i].id === variant.woolColor) woolEntry = V.WOOL_COLORS[i];
        }
        variant.woolHex = woolEntry ? woolEntry.hex : '#e8e8e8';
        mob.sheared = !!opts.sheared;
        break;
      }
      case 'horse': {
        var color = pick(rngFn, V.HORSE_COLORS);
        variant.color = opts.color || color.id;
        variant.colorHex = color.hex;
        variant.markings = opts.markings || pick(rngFn, V.HORSE_MARKINGS);
        mob.jumpStrength = opts.jumpStrength ||
          randRange(rngFn, 0.4, 1.0);
        mob.maxSpeedStat = randRange(rngFn, 4.7, 7.2);
        mob.health = mob.maxHealth = opts.health ||
          randInt(rngFn, 15, 30);
        break;
      }
      case 'donkey':
        mob.jumpStrength = opts.jumpStrength || randRange(rngFn, 0.4, 0.7);
        mob.health = mob.maxHealth = opts.health || randInt(rngFn, 15, 30);
        mob.hasChest = !!opts.hasChest;
        break;
      case 'cat': {
        var cat = pick(rngFn, V.CAT_VARIANTS);
        variant.color = opts.color || cat.id;
        variant.colorHex = cat.hex;
        variant.collarColor = opts.collarColor || 'red';
        break;
      }
      case 'fox': {
        var fox = pick(rngFn, V.FOX_VARIANTS);
        variant.color = opts.color || fox.id;
        variant.colorHex = fox.hex;
        break;
      }
      case 'rabbit': {
        var rabbit = pick(rngFn, V.RABBIT_VARIANTS);
        variant.color = opts.color || rabbit.id;
        variant.colorHex = rabbit.hex;
        variant.killer = !!opts.killer;
        if (variant.killer) mob.damageOverride = 8;
        break;
      }
      case 'llama': {
        var llama = pick(rngFn, V.LLAMA_COLORS);
        variant.color = opts.color || llama.id;
        variant.colorHex = llama.hex;
        mob.strength = opts.strength || randInt(rngFn, 1, 5);
        mob.health = mob.maxHealth = opts.health ||
          (15 + mob.strength * 3);
        mob.hasChest = !!opts.hasChest;
        mob.decor = opts.decor || null;
        break;
      }
      case 'villager': {
        var prof = null;
        if (opts.profession) {
          for (var p = 0; p < V.VILLAGER_PROFESSIONS.length; p++) {
            if (V.VILLAGER_PROFESSIONS[p].id === opts.profession) {
              prof = V.VILLAGER_PROFESSIONS[p];
            }
          }
        }
        if (!prof) {
          var employable = V.VILLAGER_PROFESSIONS.filter(function (pr) {
            return pr.id !== 'nitwit' && pr.id !== 'unemployed';
          });
          prof = rngFn() < 0.08
            ? V.VILLAGER_PROFESSIONS.filter(function (pr) {
                return pr.id === 'nitwit';
              })[0]
            : pick(rngFn, employable);
        }
        variant.profession = prof.id;
        variant.professionZh = prof.zh;
        mob.profession = prof.id;
        mob.trades = deepClone(prof.trades);
        mob.tradeLevel = opts.tradeLevel || 1;
        mob.tradeXp = opts.tradeXp || 0;
        mob.gossip = {};
        break;
      }
      case 'wandering_trader':
        mob.trades = [
          { give: { id: 'emerald', count: 1 }, get: { id: 'flower', count: 1 }, xp: 1 },
          { give: { id: 'emerald', count: 3 }, get: { id: 'slimeball', count: 1 }, xp: 1 },
          { give: { id: 'emerald', count: 5 }, get: { id: 'nautilus_shell', count: 1 }, xp: 1 },
          { give: { id: 'emerald', count: 5 }, get: { id: 'honeycomb', count: 3 }, xp: 1 },
          { give: { id: 'emerald', count: 5 }, get: { id: 'saddle', count: 1 }, xp: 1 },
          { give: { id: 'emerald', count: 1 }, get: { id: 'wheat', count: 4 }, xp: 1 }
        ];
        mob.despawnTimer = opts.despawnTimer || 48000;
        break;
      case 'slime':
      case 'magma_cube': {
        var sizes = [1, 2, 4];
        mob.size = opts.size || pick(rngFn, sizes);
        applySlimeSize(mob, d);
        break;
      }
      case 'zombie':
      case 'husk':
      case 'drowned':
      case 'piglin':
        mob.baby = opts.baby !== undefined ? !!opts.baby : rngFn() < 0.05;
        break;
      case 'wolf':
        variant.collarColor = opts.collarColor || 'red';
        break;
      case 'bee':
        mob.hasNectar = !!opts.hasNectar;
        mob.hasStung = !!opts.hasStung;
        mob.hivePos = opts.hivePos || null;
        break;
      case 'turtle':
        mob.homeBeach = opts.homeBeach || { x: mob.x, z: mob.z };
        mob.hasEgg = !!opts.hasEgg;
        break;
      case 'iron_golem':
        mob.playerCreated = !!opts.playerCreated;
        break;
      case 'creeper':
        mob.charged = !!opts.charged;
        break;
      case 'enderman':
        mob.carriedBlock = opts.carriedBlock || 0;
        break;
      case 'fox2':
        break;
      default:
        break;
    }
    if (opts.variant && typeof opts.variant === 'object') {
      for (var k in opts.variant) variant[k] = opts.variant[k];
    }
    return variant;
  }

  function applySlimeSize(mob, d) {
    var size = mob.size || 1;
    var scale = size === 1 ? 0.52 : size === 2 ? 1.04 : 2.08;
    mob.width = scale;
    mob.height = scale;
    mob.maxHealth = size * size;
    mob.health = Math.min(mob.health || mob.maxHealth, mob.maxHealth);
    if (mob.type === 'magma_cube') {
      mob.damageOverride = size === 1 ? 2 : size === 2 ? 4 : 6;
    } else {
      mob.damageOverride = size === 1 ? 0 : size === 2 ? 2 : 4;
    }
    mob.xpOverride = size;
  }

  function createMob(type, x, y, z, opts) {
    opts = opts || {};
    var d = mobDef(type);
    if (!d) throw new Error('未知生物類型：' + type);
    var rngFn = resolveRng(opts.rng);
    var mob = {
      id: opts.id !== undefined ? opts.id : nextMobId++,
      type: type,
      kind: 'mob',
      zh: d.zh,
      x: num(x, 0), y: num(y, 64), z: num(z, 0),
      vx: 0, vy: 0, vz: 0,
      width: d.width, height: d.height,
      yaw: opts.yaw !== undefined ? opts.yaw : rngFn() * TAU,
      pitch: 0,
      onGround: false,
      health: d.health, maxHealth: d.health,
      state: 'idle', stateTime: 0,
      target: null, targetId: null,
      age: 0, dead: false,
      baby: !!opts.baby,
      growth: 0,
      loveTime: 0, breedCooldown: 0,
      attackCooldownTimer: 0, shootCooldownTimer: 0,
      hurtTime: 0, invulnTime: 0,
      anger: 0, lastAttackerId: null, lastHurtByPlayerTime: -999,
      air: 300, fireTicks: 0,
      effects: {},
      path: null, pathIndex: 0, repathTimer: 0,
      wanderTarget: null, idleTimer: randRange(rngFn, 0.5, 3),
      home: opts.home || { x: num(x, 0), y: num(y, 64), z: num(z, 0) },
      ownerId: opts.ownerId || null,
      tamed: !!opts.tamed,
      sitting: !!opts.sitting,
      saddle: !!opts.saddle,
      nameTag: opts.nameTag || opts.name || null,
      persistent: !!opts.persistent || !!opts.nameTag || !!opts.name ||
        !!d.flags.persistent,
      leashed: !!opts.leashed,
      leashAnchor: opts.leashAnchor || null,
      animPhase: rngFn() * TAU,
      legSwing: 0, wingPhase: 0, tailPhase: rngFn() * TAU,
      soundTimer: randRange(rngFn, 4, 14),
      eggTimer: randRange(rngFn, 300, 600),
      fuse: 0, swelling: 0,
      climbing: false, inWater: false, inLava: false,
      wantSwimUp: false, hitWall: false, justLanded: false,
      landingVy: 0, fallDistance: 0,
      riderId: null, vehicleId: null,
      inventory: [],
      _detourSide: rngFn() < 0.5 ? -1 : 1,
      _steering: false, _knockbackTime: 0,
      _lastKnownPos: null, _loseSightTimer: 0,
      _fleeFrom: null, _fleeTimer: 0,
      _temptedBy: null, _mateId: null,
      _scheduleState: null, _workPos: null, _bedPos: null,
      _pollinateTarget: null, _stingDeathTimer: 0,
      _bossPhase: 'circle', _bossTimer: 0, _circleAngle: rngFn() * TAU,
      _sonicCooldown: 0, _darknessTimer: 0, _sniffTimer: 0,
      _summonCooldown: 0, _fangCooldown: 0, _roarCooldown: 0,
      _chargeTimer: 0, _potionCooldown: 0, _drinkTimer: 0,
      _teleportCooldown: 0, _hopTimer: randRange(rngFn, 0.4, 1.2),
      _swoopState: 'circle', _swoopTimer: 0,
      _grazeTimer: randRange(rngFn, 4, 12), _grazing: 0,
      _shearRegrow: 0, _milkCooldown: 0,
      _giftTimer: randRange(rngFn, 600, 1200),
      _spitCooldown: 0, _inkCooldown: 0,
      _schoolOffset: { x: randRange(rngFn, -1.5, 1.5),
        y: randRange(rngFn, -0.6, 0.6), z: randRange(rngFn, -1.5, 1.5) },
      _strafeDir: rngFn() < 0.5 ? -1 : 1, _strafeTimer: 0,
      _burstLeft: 0, _burstTimer: 0,
      _despawnIdle: 0
    };
    rollVariant(mob, d, rngFn, opts);
    if (opts.baby !== undefined) mob.baby = !!opts.baby;
    if (mob.baby) {
      mob.growth = opts.growth !== undefined ? opts.growth : -1200;
      applyBabyScale(mob, d);
    }
    rollEquipment(mob, d, rngFn, opts.difficulty);
    if (opts.equipment) {
      for (var slot in opts.equipment) mob.equipment[slot] = opts.equipment[slot];
      recalcArmor(mob);
    }
    if (opts.health !== undefined) {
      mob.health = clamp(opts.health, 0, mob.maxHealth);
    }
    if (opts.maxHealth !== undefined) {
      mob.maxHealth = opts.maxHealth;
      mob.health = Math.min(mob.health, mob.maxHealth);
    }
    if (mob.tamed && d.flags.tameable) {
      /* 馴服狼血量翻倍（原版 8 -> 20，此處用 20 上限） */
      if (type === 'wolf') {
        mob.maxHealth = 20;
        mob.health = opts.health !== undefined ? opts.health : 20;
      }
      mob.persistent = true;
    }
    if (opts.state) mob.state = opts.state;
    if (opts.target) mob.target = opts.target;
    return mob;
  }
  V.createMob = createMob;

  function applyBabyScale(mob, d) {
    var scale = mob.type === 'turtle' ? 0.35 : 0.5;
    mob.width = d.width * scale;
    mob.height = d.height * scale;
    mob._babyScale = scale;
  }

  function recalcArmor(mob) {
    var d = mobDef(mob.type);
    var total = d ? (d.armor || 0) : 0;
    if (mob.equipment) {
      for (var i = 0; i < ARMOR_PIECES.length; i++) {
        var piece = ARMOR_PIECES[i];
        var item = mob.equipment[piece.slot];
        if (!item) continue;
        var idx = piece.tiers.indexOf(item);
        if (idx >= 0) total += piece.armor[idx];
      }
    }
    mob.armorValue = total;
    return total;
  }
  V.recalcArmor = recalcArmor;

  function mobDamage(mob, difficulty) {
    var d = mobDef(mob.type);
    if (!d) return 0;
    var base = mob.damageOverride !== undefined ? mob.damageOverride : d.damage;
    if (mob.equipment && mob.equipment.mainHand) {
      var weaponBonus = {
        iron_sword: 6, golden_sword: 4, iron_axe: 9, iron_shovel: 4,
        trident: 9, bow: 0, crossbow: 0
      };
      if (weaponBonus[mob.equipment.mainHand] !== undefined &&
          !d.flags.ranged) {
        base = Math.max(base, weaponBonus[mob.equipment.mainHand]);
      }
    }
    if (mob.effects && mob.effects.strength) {
      base += 3 * (mob.effects.strength.amp + 1);
    }
    if (mob.effects && mob.effects.weakness) {
      base -= 4 * (mob.effects.weakness.amp + 1);
    }
    var diff = difficulty || V.DIFFICULTY.normal;
    return Math.max(0, base * diff.damageMul);
  }
  V.mobDamage = mobDamage;

  /* 依動畫狀態產生 renderer 部位（含擺動/膨脹/壓扁變換） */
  function getMobModel(mob) {
    var d = mobDef(mob.type);
    if (!d) return [];
    var parts = deepClone(d.model.parts);
    var speed = Math.sqrt(mob.vx * mob.vx + mob.vz * mob.vz);
    var swingAmp = clamp(speed / Math.max(1, d.speed), 0, 1.2) * 0.75;
    var babyScale = mob.baby ? (mob._babyScale || 0.5) : 1;
    var slimeScale = (mob.type === 'slime' || mob.type === 'magma_cube')
      ? (mob.width / 0.95) : 1;
    var swell = 1 + (mob.swelling || 0) * 0.45;
    var squash = 1;
    if (d.flags.sizes) {
      squash = mob.onGround ? 0.82 : 1.12;
    }
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      var scale = babyScale * slimeScale * swell;
      p.x *= scale;
      p.y *= scale * squash;
      p.z *= scale;
      p.sx *= scale;
      p.sy *= scale * squash;
      p.sz *= scale;
      p.rotX = 0;
      p.rotY = 0;
      p.rotZ = 0;
      switch (p.swing) {
        case 'leg':
          p.rotX = Math.sin(mob.animPhase + p.phase) * swingAmp;
          break;
        case 'arm':
          p.rotX = Math.sin(mob.animPhase + p.phase) * swingAmp * 0.85;
          break;
        case 'arm_forward':
          p.rotX = -PI / 2 + Math.sin(mob.animPhase + p.phase) * 0.12;
          break;
        case 'wing':
          p.rotZ = (p.x < 0 ? 1 : -1) *
            (0.15 + Math.sin(mob.wingPhase + p.phase) *
              (mob.flapping || d.flags.flying ? 0.95 : 0.18));
          break;
        case 'tail':
          p.rotY = Math.sin(mob.tailPhase + p.phase) *
            (mob.tamed && mob.health > mob.maxHealth * 0.5 ? 0.7 : 0.3);
          if (mob.type === 'wolf') {
            /* 狼尾巴高度反映血量 */
            p.rotX = lerp(0.75, -0.35, mob.health / Math.max(1, mob.maxHealth));
          }
          if (mob.type === 'cat' || mob.type === 'ocelot') p.rotX = -0.7;
          break;
        case 'head':
          p.rotY = wrapAngle((mob.headYaw !== undefined ? mob.headYaw : mob.yaw) -
            (mob.yaw || 0));
          p.rotX = -(mob.pitch || 0) + (mob._grazing > 0 ? 0.85 : 0) +
            (mob.state === 'sleep' ? 0.35 : 0);
          break;
        case 'ear':
          p.rotZ = Math.sin(mob.age * 2.3 + p.phase) * 0.08;
          break;
        case 'tentacle':
          p.rotX = Math.sin(mob.animPhase * 1.6 + p.phase) * 0.32;
          p.rotZ = Math.cos(mob.animPhase * 1.3 + p.phase) * 0.22;
          break;
        case 'orbit':
          p.rotY = mob.age * 2.6 + p.phase;
          p.y += Math.sin(mob.age * 4 + p.phase) * 0.045;
          break;
        case 'hover':
          p.y += Math.sin(mob.age * 2.8 + mob.id) * 0.05;
          break;
        case 'swim':
          p.rotY = Math.sin(mob.animPhase * 2.1 + p.phase) * 0.24;
          break;
        case 'squash':
          p.rotY = 0;
          break;
        case 'jaw':
          p.rotX = mob._jawOpen ? 0.55 : 0.06;
          break;
        case 'head_l':
          p.rotY = Math.sin(mob.age * 1.7) * 0.4;
          break;
        case 'head_r':
          p.rotY = Math.cos(mob.age * 1.9) * 0.4;
          break;
        default:
          break;
      }
      /* 變體顏色覆寫 */
      if (mob.type === 'sheep' && p.name === 'wool') {
        if (mob.sheared) p.hidden = true;
        else if (mob.variant && mob.variant.woolHex) p.color = mob.variant.woolHex;
      }
      if ((mob.type === 'horse' || mob.type === 'cat' ||
           mob.type === 'fox' || mob.type === 'rabbit' ||
           mob.type === 'llama') && mob.variant && mob.variant.colorHex &&
          (p.name === 'body' || p.name === 'head')) {
        p.color = mob.variant.colorHex;
      }
      if (mob.hurtTime > 0) p.flash = true;
      if (mob.effects && mob.effects.invisibility) p.hidden = true;
      if (mob.saddle && p.name === 'body' &&
          (mob.type === 'pig' || mob.type === 'horse' ||
           mob.type === 'donkey')) {
        p.saddled = true;
      }
    }
    if (mob.saddle && (mob.type === 'pig' || mob.type === 'horse' ||
        mob.type === 'donkey' || mob.type === 'llama')) {
      parts.push({
        name: 'saddle', x: 0, y: mob.height * 0.92, z: -0.05,
        sx: mob.width * 0.72, sy: 0.12, sz: 0.55, color: '#7a4a2a',
        swing: null, phase: 0, pivot: null, rotX: 0, rotY: 0, rotZ: 0
      });
    }
    if (mob.equipment && mob.equipment.mainHand) {
      parts.push({
        name: 'held_item', item: mob.equipment.mainHand,
        x: mob.width / 2 + 0.22, y: mob.height * 0.48, z: 0.22,
        sx: 0.09, sy: 0.5, sz: 0.09, color: '#b8b8b8',
        swing: 'arm', phase: 0, pivot: null,
        rotX: mob.state === 'attack' ? -1.9 : -0.4, rotY: 0, rotZ: 0
      });
    }
    if (mob.nameTag) {
      parts.push({
        name: 'name_tag', text: mob.nameTag,
        x: 0, y: mob.height + 0.42, z: 0,
        sx: 0, sy: 0, sz: 0, color: '#ffffff',
        swing: null, phase: 0, pivot: null, rotX: 0, rotY: 0, rotZ: 0
      });
    }
    return parts;
  }
  V.getMobModel = getMobModel;

  /* ================================================================
   * 10. A* 尋路-lite
   * 限制（刻意取捨，換取效能與可預測性）：
   * - 僅水平 8 方向（含對角，檢查切角），垂直靠跳上 1 格 /
   *   下落至多 maxDrop（被動 3、敵對 4，落差更大視為不可走）。
   * - 不處理梯子、門的開關（門視為可通行）、游泳長距離、
   *   飛行（飛行生物直接 steering）、1 格寬以上的體寬（以
   *   中心格判定，大型生物可能擦牆，由 steering 分離修正）。
   * - maxNodes 上限防止卡頓；找不到完整路徑時回傳最接近目標
   *   的部分路徑（partial:true），讓生物至少朝目標靠近。
   * 回傳：[{x,y,z}...] 世界座標（格中心）或 null；陣列帶
   * .partial / .nodesVisited / .cost 屬性。
   * ================================================================ */

  function walkableCell(world, x, y, z, opts) {
    opts = opts || {};
    var heightCells = Math.max(1, Math.ceil(opts.height || 1.8));
    var belowId = getBlock(world, x, y - 1, z);
    var belowSolid = isSolidAt(world, x, y - 1, z);
    if (!belowSolid) {
      if (belowId === BLOCK.water && opts.canSwim !== false) {
        /* 水面格可走（游泳） */
      } else if (belowId === BLOCK.lava && opts.fireImmune) {
        /* 岩漿游泳 */
      } else {
        return false;
      }
    }
    if (belowId === BLOCK.cactus && !opts.ignoreHazards) return false;
    if (belowId === BLOCK.magma_block && !opts.fireImmune &&
        !opts.ignoreHazards) return false;
    for (var i = 0; i < heightCells; i++) {
      var id = getBlock(world, x, y + i, z);
      if (id === BLOCK.lava && !opts.fireImmune) return false;
      if (id === BLOCK.cactus) return false;
      if (isSolidBlockId(id)) return false;
      if (id === BLOCK.fence) return false;
    }
    return true;
  }
  V.walkableCell = walkableCell;

  function cellCost(world, x, y, z, opts) {
    var cost = 1;
    var feet = getBlock(world, x, y, z);
    var below = getBlock(world, x, y - 1, z);
    if (feet === BLOCK.water) cost += opts && opts.aquatic ? 0 : 2.2;
    if (below === BLOCK.soul_sand) cost += 1.6;
    if (below === BLOCK.magma_block) cost += 6;
    if (below === BLOCK.cactus) cost += 8;
    if (feet === BLOCK.cobweb) cost += 5;
    if (feet === BLOCK.door) cost += 0.4;
    if (below === BLOCK.farmland) cost += opts && opts.avoidFarmland ? 3 : 0.3;
    if (below === BLOCK.ice) cost -= 0.25;
    return Math.max(0.4, cost);
  }

  /* 二元堆積（A* open list） */
  function heapPush(heap, node) {
    heap.push(node);
    var i = heap.length - 1;
    while (i > 0) {
      var parent = (i - 1) >> 1;
      if (heap[parent].f <= heap[i].f) break;
      var tmp = heap[parent];
      heap[parent] = heap[i];
      heap[i] = tmp;
      i = parent;
    }
  }

  function heapPop(heap) {
    var top = heap[0];
    var last = heap.pop();
    if (heap.length > 0) {
      heap[0] = last;
      var i = 0;
      for (;;) {
        var left = i * 2 + 1;
        var right = left + 1;
        var smallest = i;
        if (left < heap.length && heap[left].f < heap[smallest].f) smallest = left;
        if (right < heap.length && heap[right].f < heap[smallest].f) smallest = right;
        if (smallest === i) break;
        var tmp = heap[smallest];
        heap[smallest] = heap[i];
        heap[i] = tmp;
        i = smallest;
      }
    }
    return top;
  }

  function findPath(world, start, goal, maxNodes, opts) {
    opts = opts || {};
    maxNodes = maxNodes || opts.maxNodes || 512;
    var sx = Math.floor(start.x);
    var sy = Math.floor(start.y);
    var sz = Math.floor(start.z);
    var gx = Math.floor(goal.x);
    var gy = Math.floor(goal.y);
    var gz = Math.floor(goal.z);
    var maxDrop = opts.maxDrop !== undefined ? opts.maxDrop : 3;
    var goalTolerance = opts.goalTolerance !== undefined
      ? opts.goalTolerance : 0;

    /* 起點若懸空，先落到地面 */
    if (!walkableCell(world, sx, sy, sz, opts)) {
      var g = groundY(world, sx + 0.5, sy + 2, sz + 0.5, 12);
      if (g !== null) sy = Math.floor(g);
    }
    /* 終點若不可站，找附近可站格 */
    if (!walkableCell(world, gx, gy, gz, opts)) {
      var found = null;
      for (var r = 1; r <= 3 && !found; r++) {
        for (var dx = -r; dx <= r && !found; dx++) {
          for (var dz = -r; dz <= r && !found; dz++) {
            for (var dy = -2; dy <= 2; dy++) {
              if (walkableCell(world, gx + dx, gy + dy, gz + dz, opts)) {
                found = { x: gx + dx, y: gy + dy, z: gz + dz };
                break;
              }
            }
          }
        }
      }
      if (found) {
        gx = found.x; gy = found.y; gz = found.z;
      }
    }
    if (sx === gx && sy === gy && sz === gz) {
      var trivial = [{ x: gx + 0.5, y: gy, z: gz + 0.5 }];
      trivial.partial = false;
      trivial.nodesVisited = 0;
      trivial.cost = 0;
      return trivial;
    }

    function key(x, y, z) {
      return x + ',' + y + ',' + z;
    }
    function heuristic(x, y, z) {
      var hx = Math.abs(x - gx);
      var hz = Math.abs(z - gz);
      var diag = Math.min(hx, hz);
      var straight = Math.max(hx, hz) - diag;
      return diag * 1.4142 + straight + Math.abs(y - gy) * 0.6;
    }

    var open = [];
    var cameFrom = {};
    var gScore = {};
    var closed = {};
    var startNode = { x: sx, y: sy, z: sz, g: 0, f: heuristic(sx, sy, sz) };
    gScore[key(sx, sy, sz)] = 0;
    heapPush(open, startNode);
    var visited = 0;
    var bestNode = startNode;
    var bestHeuristic = startNode.f;
    var goalNode = null;

    var dirs = [
      [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
      [1, 1, 1.4142], [1, -1, 1.4142], [-1, 1, 1.4142], [-1, -1, 1.4142]
    ];

    while (open.length > 0 && visited < maxNodes) {
      var current = heapPop(open);
      var ck = key(current.x, current.y, current.z);
      if (closed[ck]) continue;
      closed[ck] = true;
      visited++;
      var h = heuristic(current.x, current.y, current.z);
      if (h < bestHeuristic) {
        bestHeuristic = h;
        bestNode = current;
      }
      var reached = current.x === gx && current.z === gz &&
        Math.abs(current.y - gy) <= 1;
      if (!reached && goalTolerance > 0) {
        var gd = Math.sqrt(Math.pow(current.x - gx, 2) +
          Math.pow(current.z - gz, 2));
        reached = gd <= goalTolerance && Math.abs(current.y - gy) <= 2;
      }
      if (reached) {
        goalNode = current;
        break;
      }
      for (var di = 0; di < dirs.length; di++) {
        var nx = current.x + dirs[di][0];
        var nz = current.z + dirs[di][1];
        var stepCost = dirs[di][2];
        /* 對角切角檢查：兩側正交格至少一格可走 */
        if (dirs[di][0] !== 0 && dirs[di][1] !== 0) {
          var sideA = walkableCell(world, current.x + dirs[di][0],
            current.y, current.z, opts);
          var sideB = walkableCell(world, current.x, current.y,
            current.z + dirs[di][1], opts);
          if (!sideA && !sideB) continue;
        }
        /* 垂直調整：同高、跳上 1、或下落至多 maxDrop */
        var ny = null;
        var verticalCost = 0;
        if (walkableCell(world, nx, current.y, nz, opts)) {
          ny = current.y;
        } else if (walkableCell(world, nx, current.y + 1, nz, opts) &&
            headroomAt(world, current.x + 0.5, current.y, current.z + 0.5) >= 2) {
          ny = current.y + 1;
          verticalCost = 0.7;
        } else {
          for (var drop = 1; drop <= maxDrop; drop++) {
            if (walkableCell(world, nx, current.y - drop, nz, opts)) {
              ny = current.y - drop;
              verticalCost = drop * 0.35;
              break;
            }
            /* 下落途中被實心擋住就停 */
            if (isSolidAt(world, nx, current.y - drop, nz)) break;
          }
        }
        if (ny === null) continue;
        var nk = key(nx, ny, nz);
        if (closed[nk]) continue;
        var tentative = current.g + stepCost * cellCost(world, nx, ny, nz, opts) +
          verticalCost;
        if (gScore[nk] !== undefined && tentative >= gScore[nk]) continue;
        gScore[nk] = tentative;
        cameFrom[nk] = current;
        heapPush(open, {
          x: nx, y: ny, z: nz, g: tentative,
          f: tentative + heuristic(nx, ny, nz)
        });
      }
    }

    var endNode = goalNode || bestNode;
    if (!endNode || (endNode.x === sx && endNode.z === sz &&
        endNode.y === sy && !goalNode)) {
      return null;
    }
    var cells = [];
    var node = endNode;
    var guard = 0;
    while (node && guard++ < 10000) {
      cells.push({ x: node.x + 0.5, y: node.y, z: node.z + 0.5 });
      if (node.x === sx && node.y === sy && node.z === sz) break;
      node = cameFrom[key(node.x, node.y, node.z)];
    }
    cells.reverse();
    var smoothed = smoothPath(world, cells, opts);
    smoothed.partial = !goalNode;
    smoothed.nodesVisited = visited;
    smoothed.cost = endNode.g;
    return smoothed;
  }
  V.findPath = findPath;

  /* 路徑平滑：貪婪跳過直線可達的中繼點（地面連續性抽樣檢查） */
  function smoothPath(world, cells, opts) {
    if (!cells || cells.length <= 2) return cells;
    var out = [cells[0]];
    var anchor = 0;
    for (var i = 2; i < cells.length; i++) {
      if (!straightWalkable(world, cells[anchor], cells[i], opts)) {
        out.push(cells[i - 1]);
        anchor = i - 1;
      }
    }
    out.push(cells[cells.length - 1]);
    return out;
  }
  V.smoothPath = smoothPath;

  function straightWalkable(world, a, b, opts) {
    var dx = b.x - a.x;
    var dz = b.z - a.z;
    var dy = Math.abs(b.y - a.y);
    if (dy > 1) return false;
    var length = Math.sqrt(dx * dx + dz * dz);
    var steps = Math.max(1, Math.ceil(length * 2));
    var prevY = a.y;
    for (var i = 1; i < steps; i++) {
      var t = i / steps;
      var x = a.x + dx * t;
      var z = a.z + dz * t;
      var expectedY = Math.round(lerp(a.y, b.y, t));
      var ok = false;
      for (var yy = expectedY + 1; yy >= expectedY - 1; yy--) {
        if (walkableCell(world, Math.floor(x), yy, Math.floor(z), opts)) {
          if (Math.abs(yy - prevY) > 1) return false;
          prevY = yy;
          ok = true;
          break;
        }
      }
      if (!ok) return false;
    }
    return true;
  }

  /* 沿路徑移動；回傳 'arrived' | 'moving' | 'blocked' */
  function followPath(world, mob, dt, speedMul, ctx) {
    if (!mob.path || mob.path.length === 0) return 'arrived';
    if (mob.pathIndex >= mob.path.length) return 'arrived';
    var wp = mob.path[mob.pathIndex];
    var d = distXZ(mob.x, mob.z, wp.x, wp.z);
    var dy = Math.abs(mob.y - wp.y);
    if (d < 0.45 && dy < 1.2) {
      mob.pathIndex++;
      if (mob.pathIndex >= mob.path.length) return 'arrived';
      wp = mob.path[mob.pathIndex];
    }
    steerTowards(world, mob, wp.x, wp.y, wp.z, dt, speedMul, ctx);
    /* 卡住偵測：位置幾乎不變且不在地面移動 */
    if (mob._pathStuckCheck === undefined) mob._pathStuckCheck = 0;
    mob._pathStuckCheck += dt;
    if (mob._pathStuckCheck > 1.2) {
      var moved = distXZ(mob.x, mob.z,
        mob._pathLastX === undefined ? mob.x : mob._pathLastX,
        mob._pathLastZ === undefined ? mob.z : mob._pathLastZ);
      mob._pathLastX = mob.x;
      mob._pathLastZ = mob.z;
      mob._pathStuckCheck = 0;
      if (moved < 0.25 && mob.onGround) {
        mob.path = null;
        mob.repathTimer = 0;
        return 'blocked';
      }
    }
    return 'moving';
  }
  V.followPath = followPath;

  /* 規劃到目標（含節流）；force 強制重算 */
  function planPathTo(world, mob, tx, ty, tz, dt, ctx, force) {
    mob.repathTimer -= dt;
    var goalMoved = !mob._pathGoal ||
      distXZ(tx, tz, mob._pathGoal.x, mob._pathGoal.z) > 2.5 ||
      Math.abs(ty - mob._pathGoal.y) > 2;
    if (!force && mob.path && mob.pathIndex < mob.path.length &&
        mob.repathTimer > 0 && !goalMoved) {
      return mob.path;
    }
    if (!force && mob.repathTimer > 0 && mob.path) return mob.path;
    var d = mobDef(mob.type);
    var flags = d ? d.flags : {};
    if (flags.flying || flags.aquatic) {
      mob.path = null;
      return null;
    }
    var opts = {
      height: mob.height,
      maxDrop: d && d.hostile === 'hostile' ? 4 : 3,
      fireImmune: !!flags.fireImmune,
      aquatic: !!flags.aquatic,
      avoidFarmland: mob.type !== 'villager' || true
    };
    var path = findPath(world,
      { x: mob.x, y: mob.y, z: mob.z },
      { x: tx, y: ty, z: tz },
      mob.type === 'ender_dragon' ? 64 : 640, opts);
    mob.path = path;
    mob.pathIndex = path && path.length > 1 ? 1 : 0;
    mob._pathGoal = { x: tx, y: ty, z: tz };
    mob.repathTimer = path ? randRange(resolveRng(ctx && ctx.rng), 0.8, 1.6)
      : 0.6;
    return path;
  }
  V.planPathTo = planPathTo;

  /* 移動到目標：有路徑走路徑，否則直線 steering */
  function moveToTarget(world, mob, tx, ty, tz, dt, speedMul, ctx, usePath) {
    var d = mobDef(mob.type);
    var flags = d ? d.flags : {};
    var horiz = distXZ(mob.x, mob.z, tx, tz);
    if (flags.flying || flags.aquatic || (flags.swimming && mob.inWater)) {
      steerTowards(world, mob, tx, ty, tz, dt, speedMul, ctx);
      return horiz;
    }
    if (usePath === false || horiz < 2.2) {
      steerTowards(world, mob, tx, ty, tz, dt, speedMul, ctx);
      return horiz;
    }
    var path = planPathTo(world, mob, tx, ty, tz, dt, ctx, false);
    if (path && path.length > 0) {
      var result = followPath(world, mob, dt, speedMul, ctx);
      if (result === 'blocked') {
        steerTowards(world, mob, tx, ty, tz, dt, speedMul, ctx);
      }
    } else {
      steerTowards(world, mob, tx, ty, tz, dt, speedMul, ctx);
    }
    return horiz;
  }
  V.moveToTarget = moveToTarget;

  /* ================================================================
   * 11. 感知與目標選擇
   * ================================================================ */

  function playerAlive(player) {
    return !!player && !player.dead &&
      (player.health === undefined || player.health > 0);
  }

  function playerTargetable(player, mob) {
    if (!playerAlive(player)) return false;
    if (player.mode === 'creative' || player.mode === 'spectator') return false;
    if (player.invisible && mob && mob.type !== 'warden') return false;
    return true;
  }

  function canSee(world, mob, target, ctx) {
    if (!target) return false;
    var d = mobDef(mob.type);
    var range = d ? d.followRange : 16;
    if (mob.effects && mob.effects.blindness) range = Math.min(range, 4);
    var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
    if (distance > range) return false;
    if (d && d.flags.blind) {
      /* 監守者靠震動/嗅覺：近距離或目標移動才感知 */
      var targetSpeed = Math.sqrt((target.vx || 0) * (target.vx || 0) +
        (target.vz || 0) * (target.vz || 0));
      return distance < 6 || targetSpeed > 0.6 || mob.anger > 40;
    }
    if (distance < 2.2) return true;
    return entityLineOfSight(world, mob, target);
  }
  V.canSee = canSee;

  /* 玩家是否正盯著生物（終界使者仇恨判定） */
  function isStaredAt(mob, player) {
    if (!playerAlive(player)) return false;
    var lookYaw = player.yaw;
    var lookPitch = player.pitch || 0;
    if (!isNum(lookYaw)) return false;
    var toMobYaw = yawTo(player.x, player.z, mob.x, mob.z);
    var yawDiff = Math.abs(angleDiff(lookYaw, toMobYaw));
    var toMobPitch = pitchTo(player.x, eyeY(player), player.z,
      mob.x, eyeY(mob), mob.z);
    var pitchDiff = Math.abs(lookPitch - toMobPitch);
    var distance = dist(player.x, player.y, player.z, mob.x, mob.y, mob.z);
    if (distance > 64) return false;
    if (player.wearingPumpkin || player.carvedPumpkin) return false;
    return yawDiff < 0.12 && pitchDiff < 0.12;
  }
  V.isStaredAt = isStaredAt;

  function nearestEntity(entities, mob, predicate, maxDist) {
    var best = null;
    var bestD2 = maxDist * maxDist;
    for (var i = 0; i < entities.length; i++) {
      var e = entities[i];
      if (!e || e === mob || e.dead) continue;
      if (predicate && !predicate(e)) continue;
      var d2 = dist2(mob.x, mob.y, mob.z, e.x, e.y, e.z);
      if (d2 < bestD2) {
        bestD2 = d2;
        best = e;
      }
    }
    return best;
  }
  V.nearestEntity = nearestEntity;

  function findEntityById(entities, id) {
    if (id === null || id === undefined) return null;
    for (var i = 0; i < entities.length; i++) {
      if (entities[i] && entities[i].id === id) return entities[i];
    }
    return null;
  }

  /* 中立生物是否已被激怒到攻擊玩家 */
  function neutralAggro(world, mob, player, ctx) {
    if (!playerTargetable(player, mob)) return false;
    var d = mobDef(mob.type);
    if (mob.anger > 0 && mob.lastAttackerId === 'player') return true;
    switch (mob.type) {
      case 'spider':
        return !isDaytime(world, ctx) ||
          lightAt(world, mob.x, mob.y + 1, mob.z, ctx).effective <= 7;
      case 'enderman':
        return isStaredAt(mob, player) &&
          entityLineOfSight(world, mob, player);
      case 'piglin':
        if (player.wearingGold || player.goldArmor) return false;
        if (player.openingChest || player.miningGold) return true;
        return mob.anger > 0;
      case 'llama':
        return mob.anger > 0;
      case 'polar_bear': {
        if (mob.anger > 0) return true;
        var entities = ctxEntities(ctx, world);
        for (var i = 0; i < entities.length; i++) {
          var e = entities[i];
          if (e && e.type === 'polar_bear' && e.baby && !e.dead &&
              dist(mob.x, mob.y, mob.z, e.x, e.y, e.z) < 10 &&
              dist(player.x, player.y, player.z, e.x, e.y, e.z) < 8) {
            return true;
          }
        }
        return false;
      }
      case 'wolf':
        return !mob.tamed && mob.anger > 0;
      case 'bee':
        return mob.anger > 0;
      case 'iron_golem':
        return !mob.playerCreated && mob.anger > 0 &&
          mob.lastAttackerId === 'player';
      case 'snow_golem':
        return false;
      default:
        return mob.anger > 0;
    }
  }

  /* 選擇攻擊目標：玩家 / 獵物 / 主人目標 / 村民 */
  function acquireTarget(world, mob, player, ctx) {
    var d = mobDef(mob.type);
    if (!d) return null;
    var entities = ctxEntities(ctx, world);
    var difficulty = difficultyOf(world, ctx);

    /* 馴服生物：攻擊主人正在打的目標 */
    if (mob.tamed && mob.ownerId !== null && mob.ownerId !== undefined) {
      var ownerTarget = null;
      if (player && (mob.ownerId === 'player' || mob.ownerId === player.id)) {
        ownerTarget = player.lastAttackedMob || player.attackTarget || null;
      }
      if (ownerTarget && !ownerTarget.dead && ownerTarget !== mob &&
          dist(mob.x, mob.y, mob.z, ownerTarget.x, ownerTarget.y,
            ownerTarget.z) < 32) {
        return ownerTarget;
      }
      if (mob.lastAttackerId && mob.anger > 0) {
        var attacker = findEntityById(entities, mob.lastAttackerId);
        if (attacker && !attacker.dead) return attacker;
      }
      return null;
    }

    if (difficulty.id === 'peaceful' && d.hostile === 'hostile') return null;

    /* 已有仇恨對象（被打）優先 */
    if (mob.anger > 0 && mob.lastAttackerId) {
      if (mob.lastAttackerId === 'player' && playerTargetable(player, mob)) {
        if (canSee(world, mob, player, ctx) || mob._lastKnownPos) return player;
      } else {
        var foe = findEntityById(entities, mob.lastAttackerId);
        if (foe && !foe.dead) return foe;
      }
    }

    var huntList = V.HUNT_TARGETS[mob.type] || [];
    if (huntList.length > 0) {
      var prey = nearestEntity(entities, mob, function (e) {
        return e.kind === 'mob' && huntList.indexOf(e.type) !== -1 &&
          !(e.type === 'creeper' && mob.type === 'iron_golem' &&
            dist(mob.x, mob.y, mob.z, e.x, e.y, e.z) > 10);
      }, d.followRange);
      if (prey && canSee(world, mob, prey, ctx)) {
        /* 敵對生物在玩家與村民之間偏好較近者 */
        if (d.hostile === 'hostile' && playerTargetable(player, mob) &&
            canSee(world, mob, player, ctx)) {
          var dp = dist(mob.x, mob.y, mob.z, player.x, player.y, player.z);
          var dv = dist(mob.x, mob.y, mob.z, prey.x, prey.y, prey.z);
          if (dp < dv * 0.8) return player;
        }
        return prey;
      }
    }

    if (d.hostile === 'hostile') {
      if (playerTargetable(player, mob) && canSee(world, mob, player, ctx)) {
        if (mob.type === 'phantom' && player.daysSinceSleep !== undefined &&
            player.daysSinceSleep < 3 && mob.anger <= 0) {
          return null;
        }
        return player;
      }
      return null;
    }

    if (d.hostile === 'neutral') {
      if (neutralAggro(world, mob, player, ctx) &&
          canSee(world, mob, player, ctx)) {
        return player;
      }
      return null;
    }

    /* 被動：殺手兔等例外 */
    if (mob.variant && mob.variant.killer && playerTargetable(player, mob) &&
        canSee(world, mob, player, ctx)) {
      return player;
    }
    return null;
  }
  V.acquireTarget = acquireTarget;

  /* ================================================================
   * 12. 狀態效果
   * ================================================================ */

  function applyEffect(mob, effectId, duration, amp, ctx) {
    if (!V.EFFECTS[effectId]) return false;
    if (mob.type === 'warden' && (effectId === 'darkness' ||
        effectId === 'blindness')) return false;
    var d = mobDef(mob.type);
    if (d && d.flags.undead && (effectId === 'poison' ||
        effectId === 'regeneration')) {
      /* 不死生物：中毒無效、回復反傷（簡化為無效） */
      return false;
    }
    if (!mob.effects) mob.effects = {};
    var existing = mob.effects[effectId];
    if (!existing || amp > existing.amp ||
        (amp === existing.amp && duration > existing.timeLeft)) {
      mob.effects[effectId] = {
        amp: amp || 0, timeLeft: duration, tickTimer: 0
      };
    }
    if (ctx) {
      emit(ctx, mob, { type: 'effect', effect: effectId,
        duration: duration, amp: amp || 0 });
    }
    return true;
  }
  V.applyEffect = applyEffect;

  function hasEffect(mob, effectId) {
    return !!(mob.effects && mob.effects[effectId]);
  }
  V.hasEffect = hasEffect;

  function clearEffects(mob) {
    mob.effects = {};
  }
  V.clearEffects = clearEffects;

  function tickEffects(world, mob, dt, ctx) {
    if (!mob.effects) return;
    for (var id in mob.effects) {
      var eff = mob.effects[id];
      eff.timeLeft -= dt;
      eff.tickTimer += dt;
      var interval = null;
      var action = null;
      if (id === 'poison') {
        interval = Math.max(0.25, 1.25 / Math.pow(2, eff.amp));
        action = function () {
          if (mob.health > 1) damageMob(world, mob, 1, 'poison', null, ctx);
        };
      } else if (id === 'wither') {
        interval = Math.max(0.2, 2 / Math.pow(2, eff.amp));
        action = function () {
          damageMob(world, mob, 1, 'wither', null, ctx);
        };
      } else if (id === 'regeneration') {
        interval = Math.max(0.4, 2.5 / Math.pow(2, eff.amp));
        action = function () { healMob(mob, 1, ctx); };
      } else if (id === 'levitation') {
        mob.vy = Math.max(mob.vy, 1.8 + eff.amp * 0.9);
        mob.onGround = false;
      }
      if (interval !== null && eff.tickTimer >= interval) {
        eff.tickTimer = 0;
        if (action) action();
        if (mob.dead) return;
      }
      if (eff.timeLeft <= 0) delete mob.effects[id];
    }
  }

  function healMob(mob, amount, ctx) {
    if (mob.dead) return 0;
    var before = mob.health;
    mob.health = clamp(mob.health + amount, 0, mob.maxHealth);
    var healed = mob.health - before;
    if (healed > 0 && ctx) {
      emit(ctx, mob, { type: 'heal', amount: healed });
      emitParticles(ctx, mob, 'heart', 4, 0.3);
    }
    return healed;
  }
  V.healMob = healMob;

  /* ================================================================
   * 13. 掉落與經驗
   * ================================================================ */

  function rollMobDrops(mob, rng, looting, ctx) {
    var d = mobDef(mob.type);
    if (!d) return [];
    var rngFn = resolveRng(rng);
    looting = looting || 0;
    var out = [];
    var recentlyHitByPlayer = mob.age - (mob.lastHurtByPlayerTime || -999) < 5;
    for (var i = 0; i < d.drops.length; i++) {
      var spec = d.drops[i];
      var chance = spec.chance;
      /* 稀有掉落（裝備/珍珠等）需玩家擊殺才掉 */
      if (chance <= 0.1 && !recentlyHitByPlayer && !(ctx && ctx.forceDrops)) {
        continue;
      }
      if (rngFn() > chance) continue;
      var max = spec.max + (spec.looting ? looting * spec.looting : 0);
      var count = randInt(rngFn, spec.min, Math.max(spec.min, max));
      if (mob.baby && spec.id !== 'wool') count = 0;
      if (count <= 0) continue;
      /* 羊被剪過不掉羊毛 */
      if (mob.type === 'sheep' && spec.id === 'wool' && mob.sheared) continue;
      var itemId = spec.id;
      var entry = { id: itemId, count: count };
      if (spec.id === 'wool' && mob.variant && mob.variant.woolColor) {
        entry.variant = mob.variant.woolColor;
      }
      out.push(entry);
    }
    /* 裝備掉落（小機率，耐久隨機） */
    if (mob.equipment && recentlyHitByPlayer) {
      var slots = ['helmet', 'chestplate', 'leggings', 'boots', 'mainHand'];
      for (var s = 0; s < slots.length; s++) {
        var item = mob.equipment[slots[s]];
        if (!item) continue;
        var dropChance = 0.085 + looting * 0.01;
        var alreadyInTable = d.drops.some(function (sp) {
          return sp.id === item;
        });
        if (!alreadyInTable && rngFn() < dropChance) {
          out.push({ id: item, count: 1,
            durability: Math.round(randRange(rngFn, 0.1, 0.9) * 100) / 100 });
        }
      }
    }
    if (mob.saddle && (mob.type === 'pig' || mob.type === 'horse' ||
        mob.type === 'donkey')) {
      out.push({ id: 'saddle', count: 1 });
    }
    if (mob.hasChest) out.push({ id: 'chest', count: 1 });
    if (mob.nameTag) {
      out.push({ id: 'name_tag', count: 1, name: mob.nameTag });
    }
    return out;
  }
  V.rollMobDrops = rollMobDrops;

  function rollXp(mob, rngFn) {
    var d = mobDef(mob.type);
    if (!d) return 0;
    if (mob.xpOverride !== undefined) return mob.xpOverride;
    if (mob.baby) return 0;
    var lo = d.xp[0];
    var hi = d.xp[1];
    if (hi <= lo) return lo;
    return randInt(rngFn, lo, hi);
  }
  V.rollXp = rollXp;

  /* 把經驗拆成經驗球（大面額優先） */
  function splitXpOrbs(total) {
    var denominations = [2477, 1237, 617, 307, 149, 73, 37, 17, 7, 3, 1];
    var orbs = [];
    var remaining = total;
    for (var i = 0; i < denominations.length; i++) {
      while (remaining >= denominations[i]) {
        orbs.push(denominations[i]);
        remaining -= denominations[i];
      }
    }
    return orbs;
  }
  V.splitXpOrbs = splitXpOrbs;

  /* ================================================================
   * 14. 戰鬥：傷害、擊退、死亡
   * source: 'melee'|'arrow'|'fire'|'lava'|'fall'|'drown'|'suffocate'|
   * 'cactus'|'magma'|'explosion'|'magic'|'poison'|'wither'|'sonic'...
   * attacker: player 物件（kind 缺省）或 mob 或 null
   * ================================================================ */

  var ARMOR_BYPASS_SOURCES = {
    fall: true, drown: true, suffocate: true, starve: true,
    void: true, sonic: true, magic: true, poison: true, wither: true
  };

  function damageMob(world, mob, amount, source, attacker, ctx) {
    ctx = ctx || {};
    if (!mob || mob.dead || amount <= 0) return 0;
    var d = mobDef(mob.type);
    var flags = d ? d.flags : {};
    source = source || 'melee';

    if ((source === 'fire' || source === 'lava' || source === 'magma') &&
        (flags.fireImmune || hasEffect(mob, 'fire_resistance'))) {
      return 0;
    }
    if (source === 'fall' && (flags.flying || flags.slowFall ||
        mob.type === 'cat' || mob.type === 'ocelot' ||
        mob.type === 'iron_golem')) {
      return 0;
    }
    if (source === 'drown' && (flags.aquatic || flags.undead ||
        hasEffect(mob, 'water_breathing'))) {
      return 0;
    }
    if (mob.invulnTime > 0 && source !== 'void' &&
        amount <= (mob._lastDamageAmount || 0)) {
      return 0;
    }

    var dealt = amount;
    if (!ARMOR_BYPASS_SOURCES[source]) {
      var armor = mob.armorValue || 0;
      var reduction = Math.min(0.8, armor * 0.04);
      dealt = amount * (1 - reduction);
      if (hasEffect(mob, 'resistance')) {
        dealt *= Math.max(0, 1 - 0.2 * (mob.effects.resistance.amp + 1));
      }
    }
    dealt = Math.round(dealt * 2) / 2;
    if (dealt <= 0) dealt = amount > 0 ? 0.5 : 0;

    mob.health -= dealt;
    mob.hurtTime = 0.45;
    mob.invulnTime = 0.5;
    mob._lastDamageAmount = amount;
    mob._despawnIdle = 0;
    emitSound(ctx, mob, 'hurt');
    emit(ctx, mob, {
      type: 'mobHurt', amount: dealt, source: source,
      health: Math.max(0, mob.health),
      attackerId: attacker ? (attacker.id !== undefined ? attacker.id : 'player') : null
    });
    emitParticles(ctx, mob, 'damage', 6, 0.35);

    /* 擊退 */
    if (attacker && isNum(attacker.x) && source !== 'poison' &&
        source !== 'wither' && source !== 'drown' &&
        source !== 'suffocate' && source !== 'fall') {
      var kbResist = d ? d.knockbackResist : 0;
      if (flags.knockbackResist && kbResist === 0) kbResist = 0.6;
      var kbPower = (ctx.knockback || 7) * (1 - kbResist);
      if (kbPower > 0) {
        var dx = mob.x - attacker.x;
        var dz = mob.z - attacker.z;
        var len = Math.sqrt(dx * dx + dz * dz) || 1;
        mob.vx += (dx / len) * kbPower;
        mob.vz += (dz / len) * kbPower;
        if (mob.onGround && !flags.flying) mob.vy = Math.max(mob.vy, 4.2);
        mob._knockbackTime = 0.35;
      }
    }

    /* 仇恨 / 逃跑反應 */
    var attackerIsPlayer = attacker && attacker.kind !== 'mob';
    if (attacker) {
      mob.lastAttackerId = attackerIsPlayer
        ? 'player'
        : (attacker.id !== undefined ? attacker.id : null);
      if (attackerIsPlayer) mob.lastHurtByPlayerTime = mob.age;
      mob.anger = Math.max(mob.anger, flags.boss ? 999 : 30);
      mob._lastKnownPos = { x: attacker.x, y: attacker.y, z: attacker.z };
      mob._loseSightTimer = 0;
      if (d && d.hostile === 'passive' && !mob.tamed) {
        mob.state = 'flee';
        mob.stateTime = 0;
        mob._fleeFrom = { x: attacker.x, y: attacker.y, z: attacker.z };
        mob._fleeTimer = randRange(resolveRng(ctx.rng), 2.5, 4.5);
        mob.path = null;
      } else if (mob.type === 'enderman' && mob._teleportCooldown <= 0) {
        teleportEnderman(world, mob, ctx, true);
      } else if (mob.type === 'squid') {
        squidInkEscape(world, mob, ctx);
      } else if (mob.type === 'ocelot' || mob.type === 'cat') {
        if (!mob.tamed) {
          mob.state = 'flee';
          mob._fleeFrom = { x: attacker.x, y: attacker.y, z: attacker.z };
          mob._fleeTimer = 3;
        }
      }
      /* 群體仇恨 */
      if (flags.packAggro || mob.type === 'bee' || mob.type === 'piglin' ||
          mob.type === 'wolf' || mob.type === 'llama') {
        alertPack(world, mob, attacker, ctx);
      }
      /* 殭屍增援（困難較常） */
      if (flags.reinforcements && mob.health > 0) {
        var diff = difficultyOf(world, ctx);
        if (rand(ctx) < diff.reinforcementChance) {
          emit(ctx, mob, { type: 'spawnRequest', mobType: 'zombie',
            near: { x: mob.x, y: mob.y, z: mob.z }, reason: 'reinforcement' });
        }
      }
      /* 村民被打：附近鐵魔像與村民記仇（gossip-lite） */
      if (flags.villager && attackerIsPlayer) {
        spreadGossip(world, mob, playerKey(attacker), -5, ctx);
      }
    }

    if (source === 'fire' || source === 'lava') {
      mob.fireTicks = Math.max(mob.fireTicks, source === 'lava' ? 8 : 4);
    }

    if (mob.health <= 0) {
      killMob(world, mob, source, attacker, ctx);
    }
    return dealt;
  }
  V.damageMob = damageMob;

  function playerKey(player) {
    return player && player.id !== undefined ? String(player.id) : 'player';
  }

  function alertPack(world, mob, attacker, ctx) {
    var entities = ctxEntities(ctx, world);
    var radius = mob.type === 'bee' ? 16 : 24;
    for (var i = 0; i < entities.length; i++) {
      var other = entities[i];
      if (!other || other === mob || other.dead) continue;
      if (other.type !== mob.type) continue;
      if (other.tamed) continue;
      if (dist(mob.x, mob.y, mob.z, other.x, other.y, other.z) > radius) {
        continue;
      }
      other.anger = Math.max(other.anger, 30);
      other.lastAttackerId = attacker && attacker.kind !== 'mob'
        ? 'player' : (attacker ? attacker.id : null);
      other._lastKnownPos = attacker
        ? { x: attacker.x, y: attacker.y, z: attacker.z } : null;
    }
  }

  function spreadGossip(world, villager, key, delta, ctx) {
    var entities = ctxEntities(ctx, world);
    for (var i = 0; i < entities.length; i++) {
      var other = entities[i];
      if (!other || other.dead || other.type !== 'villager') continue;
      if (dist(villager.x, villager.y, villager.z,
          other.x, other.y, other.z) > 32) continue;
      if (!other.gossip) other.gossip = {};
      other.gossip[key] = clamp((other.gossip[key] || 0) + delta, -100, 100);
    }
  }
  V.spreadGossip = spreadGossip;

  function killMob(world, mob, source, attacker, ctx) {
    ctx = ctx || {};
    if (mob.dead) return;
    mob.dead = true;
    mob.health = 0;
    mob.state = 'dead';
    mob.stateTime = 0;
    emitSound(ctx, mob, 'death');
    emitParticles(ctx, mob, 'poof', 18, 0.6);
    var rngFn = resolveRng(ctx.rng);
    var looting = ctx.looting || 0;
    var drops = rollMobDrops(mob, rngFn, looting, ctx);
    var xp = rollXp(mob, rngFn);
    emit(ctx, mob, {
      type: 'mobDeath', source: source || 'unknown',
      x: mob.x, y: mob.y, z: mob.z,
      drops: drops, xp: xp, xpOrbs: splitXpOrbs(xp),
      nameTag: mob.nameTag || null,
      attackerId: attacker
        ? (attacker.kind !== 'mob' ? 'player' : attacker.id) : null
    });
    for (var i = 0; i < drops.length; i++) {
      emit(ctx, mob, {
        type: 'dropItem', item: drops[i].id, count: drops[i].count,
        variant: drops[i].variant || null,
        x: mob.x, y: mob.y + 0.4, z: mob.z,
        vx: randRange(rngFn, -1.2, 1.2), vy: randRange(rngFn, 2, 4),
        vz: randRange(rngFn, -1.2, 1.2)
      });
    }
    if (xp > 0) {
      emit(ctx, mob, {
        type: 'xpOrbs', total: xp, orbs: splitXpOrbs(xp),
        x: mob.x, y: mob.y + 0.5, z: mob.z
      });
    }
    /* 史萊姆分裂 */
    var d = mobDef(mob.type);
    if (d && d.flags.splits && (mob.size || 1) > 1) {
      var childSize = mob.size === 4 ? 2 : 1;
      var count = randInt(rngFn, 2, 4);
      var entities = ctxEntities(ctx, world);
      for (var c = 0; c < count; c++) {
        var child = createMob(mob.type,
          mob.x + randRange(rngFn, -0.6, 0.6), mob.y + 0.2,
          mob.z + randRange(rngFn, -0.6, 0.6),
          { size: childSize, rng: rngFn });
        child.vx = randRange(rngFn, -2.5, 2.5);
        child.vz = randRange(rngFn, -2.5, 2.5);
        child.vy = randRange(rngFn, 3, 5.5);
        child.anger = mob.anger;
        child.lastAttackerId = mob.lastAttackerId;
        if (Array.isArray(entities) && entities.length > 0 &&
            ctx && Array.isArray(ctx.entities)) {
          ctx.entities.push(child);
        } else if (world && Array.isArray(world.entities)) {
          world.entities.push(child);
        }
        emit(ctx, mob, { type: 'spawnMob', mob: child, reason: 'split' });
      }
    }
    /* 蜜蜂螫後死亡、村民死亡降價/漲價 gossip */
    if (mob.type === 'villager' && attacker && attacker.kind !== 'mob') {
      spreadGossip(world, mob, playerKey(attacker), -25, ctx);
    }
    if (d && d.flags.boss) {
      emit(ctx, mob, { type: 'bossDefeated', boss: mob.type,
        x: mob.x, y: mob.y, z: mob.z });
    }
  }
  V.killMob = killMob;

  /* 對玩家造成傷害（優先用 ctx.damagePlayer，否則直接扣血） */
  function damagePlayer(world, mob, player, amount, source, ctx) {
    if (!playerTargetable(player, mob)) return 0;
    var difficulty = difficultyOf(world, ctx);
    var dealt = amount * (source === 'explosion' || source === 'sonic'
      ? Math.max(0.5, difficulty.damageMul) : 1);
    if (difficulty.id === 'peaceful') dealt = 0;
    if (dealt <= 0) return 0;
    if (ctx && typeof ctx.damagePlayer === 'function') {
      ctx.damagePlayer(dealt, source, mob);
    } else if (player.health !== undefined) {
      var armor = player.armorValue || 0;
      var reduction = Math.min(0.8, armor * 0.04);
      if (!ARMOR_BYPASS_SOURCES[source]) dealt *= (1 - reduction);
      player.health = Math.max(0, player.health - dealt);
    }
    emit(ctx, mob, {
      type: 'damagePlayer', amount: dealt, source: source || 'melee',
      x: player.x, y: player.y, z: player.z
    });
    if (mob) mob.attackCooldownTimer = mobDef(mob.type)
      ? mobDef(mob.type).attackCooldown : 1;
    return dealt;
  }
  V.damagePlayer = damagePlayer;

  function damageTarget(world, mob, target, amount, source, ctx) {
    if (!target) return 0;
    if (target.kind === 'mob') {
      return damageMob(world, target, amount, source, mob, ctx);
    }
    return damagePlayer(world, mob, target, amount, source, ctx);
  }

  /* ================================================================
   * 15. 投射物（內建 fallback；V.createProjectile 存在時優先用它）
   * ================================================================ */

  function spawnProjectile(world, mob, target, kind, speed, damage, ctx, extra) {
    var fromX = mob.x;
    var fromY = eyeY(mob) - 0.1;
    var fromZ = mob.z;
    var tx = target.x;
    var ty = centerY(target);
    var tz = target.z;
    /* 預判移動目標 */
    var distance = dist(fromX, fromY, fromZ, tx, ty, tz);
    var flightTime = distance / Math.max(1, speed);
    if (target.vx !== undefined) {
      tx += (target.vx || 0) * flightTime * 0.75;
      tz += (target.vz || 0) * flightTime * 0.75;
    }
    var dx = tx - fromX;
    var dy = ty - fromY;
    var dz = tz - fromZ;
    var len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    /* 拋物補償（箭/藥水受重力） */
    var gravity = kind === 'arrow' ? 12 : kind === 'splash_potion' ? 14 :
      kind === 'snowball' ? 12 : kind === 'trident' ? 10 : 0;
    var vy = (dy / len) * speed + gravity * flightTime * 0.5;
    var spread = (extra && extra.spread) || 0.012;
    var rngFn = resolveRng(ctx && ctx.rng);
    var spec = {
      kind: 'projectile',
      projectileType: kind,
      x: fromX, y: fromY, z: fromZ,
      vx: (dx / len) * speed + randRange(rngFn, -spread, spread) * speed,
      vy: vy + randRange(rngFn, -spread, spread) * speed * 0.4,
      vz: (dz / len) * speed + randRange(rngFn, -spread, spread) * speed,
      damage: damage,
      gravity: gravity,
      ownerId: mob.id,
      ownerType: mob.type,
      age: 0, dead: false,
      explosive: !!(extra && extra.explosive),
      blastPower: (extra && extra.blastPower) || 0,
      effect: (extra && extra.effect) || null,
      fire: !!(extra && extra.fire)
    };
    if (V.createProjectile && !(ctx && ctx.forceFallbackProjectiles)) {
      try {
        var created = V.createProjectile(spec);
        emit(ctx, mob, { type: 'projectile', projectile: created || spec,
          projectileType: kind });
        return created || spec;
      } catch (err) { /* fallback */ }
    }
    if (ctx && Array.isArray(ctx.projectiles)) ctx.projectiles.push(spec);
    else if (world && Array.isArray(world.projectiles)) {
      world.projectiles.push(spec);
    }
    emit(ctx, mob, { type: 'projectile', projectile: spec,
      projectileType: kind });
    emit(ctx, mob, { type: 'sound',
      sound: kind === 'arrow' ? 'entity.skeleton.shoot'
        : kind === 'snowball' ? 'entity.snow_golem.shoot'
        : 'entity.' + mob.type + '.shoot',
      x: mob.x, y: mob.y, z: mob.z, volume: 1, pitch: 1 });
    return spec;
  }
  V.spawnMobProjectile = spawnProjectile;

  /* 推進內建投射物：重力、撞牆、命中生物/玩家、爆炸/藥水效果 */
  function tickProjectiles(world, projectiles, player, dt, ctx) {
    ctx = ctx || {};
    var entities = ctxEntities(ctx, world);
    for (var i = projectiles.length - 1; i >= 0; i--) {
      var p = projectiles[i];
      if (!p || p.dead) {
        projectiles.splice(i, 1);
        continue;
      }
      p.age += dt;
      if (p.age > 30) {
        p.dead = true;
        projectiles.splice(i, 1);
        continue;
      }
      p.vy -= (p.gravity || 0) * dt;
      var steps = Math.max(1, Math.ceil(
        Math.sqrt(p.vx * p.vx + p.vy * p.vy + p.vz * p.vz) * dt / 0.25));
      var hit = false;
      for (var s = 0; s < steps && !hit; s++) {
        p.x += (p.vx * dt) / steps;
        p.y += (p.vy * dt) / steps;
        p.z += (p.vz * dt) / steps;
        if (isSolidAt(world, p.x, p.y, p.z)) {
          hit = true;
          onProjectileHit(world, p, null, player, ctx);
          break;
        }
        if (playerAlive(player) && p.ownerId !== 'player') {
          var pd = dist(p.x, p.y, p.z, player.x, centerY(player), player.z);
          if (pd < 0.65 && p.y > player.y - 0.2 &&
              p.y < player.y + (player.height || 1.8) + 0.2) {
            hit = true;
            onProjectileHit(world, p, player, player, ctx);
            break;
          }
        }
        for (var e = 0; e < entities.length; e++) {
          var mob = entities[e];
          if (!mob || mob.dead || mob.kind !== 'mob') continue;
          if (mob.id === p.ownerId) continue;
          var md = dist(p.x, p.y, p.z, mob.x, centerY(mob), mob.z);
          if (md < (mob.width || 0.6) / 2 + 0.35 &&
              p.y > mob.y - 0.2 && p.y < mob.y + mob.height + 0.2) {
            hit = true;
            onProjectileHit(world, p, mob, player, ctx);
            break;
          }
        }
      }
      if (hit || p.dead) projectiles.splice(i, 1);
    }
    return projectiles;
  }
  V.tickProjectiles = tickProjectiles;

  function onProjectileHit(world, p, hitTarget, player, ctx) {
    p.dead = true;
    var owner = { id: p.ownerId, type: p.ownerType, kind: 'mob',
      x: p.x - p.vx * 0.05, y: p.y, z: p.z - p.vz * 0.05 };
    if (p.explosive && p.blastPower > 0) {
      explodeAt(world, p.x, p.y, p.z, p.blastPower, owner, ctx);
      return;
    }
    if (p.projectileType === 'splash_potion' && p.effect) {
      applySplashEffect(world, p, player, ctx);
      emit(ctx, owner, { type: 'splashPotion', effect: p.effect,
        x: p.x, y: p.y, z: p.z });
      return;
    }
    if (!hitTarget) {
      emit(ctx, owner, { type: 'projectileHitBlock',
        projectileType: p.projectileType, x: p.x, y: p.y, z: p.z });
      return;
    }
    var source = p.projectileType === 'arrow' ? 'arrow' : 'projectile';
    if (hitTarget.kind === 'mob') {
      damageMob(world, hitTarget, p.damage, source, owner, ctx);
      if (p.fire) hitTarget.fireTicks = Math.max(hitTarget.fireTicks, 5);
      if (p.effect) {
        applyEffect(hitTarget, p.effect.id, p.effect.duration,
          p.effect.amp || 0, ctx);
      }
    } else {
      damagePlayer(world, owner, hitTarget, p.damage, source, ctx);
      if (p.effect && ctx) {
        emit(ctx, owner, { type: 'playerEffect', effect: p.effect.id,
          duration: p.effect.duration, amp: p.effect.amp || 0 });
      }
      if (p.fire) {
        emit(ctx, owner, { type: 'playerFire', duration: 5 });
      }
    }
  }

  function applySplashEffect(world, p, player, ctx) {
    var radius = 4;
    var entities = ctxEntities(ctx, world);
    for (var i = 0; i < entities.length; i++) {
      var mob = entities[i];
      if (!mob || mob.dead || mob.kind !== 'mob') continue;
      var d = dist(p.x, p.y, p.z, mob.x, centerY(mob), mob.z);
      if (d > radius) continue;
      var scale = 1 - d / radius;
      if (p.effect.id === 'harming') {
        damageMob(world, mob, 6 * scale, 'magic',
          { id: p.ownerId, kind: 'mob', x: p.x, y: p.y, z: p.z }, ctx);
      } else {
        applyEffect(mob, p.effect.id, p.effect.duration * scale,
          p.effect.amp || 0, ctx);
      }
    }
    if (playerAlive(player)) {
      var pd = dist(p.x, p.y, p.z, player.x, centerY(player), player.z);
      if (pd <= radius) {
        var pScale = 1 - pd / radius;
        if (p.effect.id === 'harming') {
          damagePlayer(world, { id: p.ownerId, type: p.ownerType },
            player, 6 * pScale, 'magic', ctx);
        } else {
          emit(ctx, { id: p.ownerId, type: p.ownerType },
            { type: 'playerEffect', effect: p.effect.id,
              duration: p.effect.duration * pScale,
              amp: p.effect.amp || 0 });
        }
      }
    }
  }

  /* ================================================================
   * 16. 爆炸（苦力怕 / 火球 / 凋零頭顱）
   * ================================================================ */

  function explodeAt(world, x, y, z, power, sourceMob, ctx) {
    ctx = ctx || {};
    var difficulty = difficultyOf(world, ctx);
    emit(ctx, sourceMob, {
      type: 'explode', x: x, y: y, z: z, power: power,
      mobGriefing: difficulty.mobGriefing
    });
    emit(ctx, sourceMob, { type: 'sound', sound: 'entity.generic.explode',
      x: x, y: y, z: z, volume: 1, pitch: 0.9 });
    emitParticles(ctx, sourceMob || { x: x, y: y, z: z, height: 1 },
      'explosion', 30, power * 0.5);
    if (V.explode && !(ctx && ctx.forceFallbackExplosion)) {
      try {
        V.explode(world, x, y, z, power, sourceMob);
      } catch (err) { /* 仍做傷害計算 */ }
    } else if (world && typeof world.explode === 'function') {
      try {
        world.explode(x, y, z, power, sourceMob);
      } catch (err) { /* ignore */ }
    }
    var radius = power * 2;
    var entities = ctxEntities(ctx, world);
    for (var i = 0; i < entities.length; i++) {
      var mob = entities[i];
      if (!mob || mob.dead || mob.kind !== 'mob') continue;
      if (sourceMob && mob.id === sourceMob.id) continue;
      var d = dist(x, y, z, mob.x, centerY(mob), mob.z);
      if (d > radius) continue;
      var exposure = entityLineOfSight(world,
        { x: x, y: y, z: z, height: 0.2 }, mob) ? 1 : 0.35;
      var impact = (1 - d / radius) * exposure;
      var damage = Math.round((impact * impact + impact) / 2 * 7 * power + 1);
      damageMob(world, mob, damage, 'explosion',
        { id: sourceMob ? sourceMob.id : null, kind: 'mob', x: x, y: y, z: z },
        ctx);
      if (!mob.dead) {
        var dx = mob.x - x;
        var dz = mob.z - z;
        var len = Math.sqrt(dx * dx + dz * dz) || 1;
        mob.vx += (dx / len) * impact * 14;
        mob.vz += (dz / len) * impact * 14;
        mob.vy += impact * 7;
      }
    }
    var player = ctx.player;
    if (playerAlive(player)) {
      var pd = dist(x, y, z, player.x, centerY(player), player.z);
      if (pd <= radius) {
        var pExposure = hasLineOfSight(world, x, y, z,
          player.x, centerY(player), player.z) ? 1 : 0.35;
        var pImpact = (1 - pd / radius) * pExposure;
        var pDamage = Math.round((pImpact * pImpact + pImpact) / 2 *
          7 * power + 1);
        damagePlayer(world, sourceMob, player, pDamage, 'explosion', ctx);
        if (player.vx !== undefined) {
          var pdx = player.x - x;
          var pdz = player.z - z;
          var plen = Math.sqrt(pdx * pdx + pdz * pdz) || 1;
          player.vx += (pdx / plen) * pImpact * 12;
          player.vz += (pdz / plen) * pImpact * 12;
          player.vy = (player.vy || 0) + pImpact * 6;
        }
      }
    }
    return { x: x, y: y, z: z, power: power, radius: radius };
  }
  V.explodeAt = explodeAt;

  /* ================================================================
   * 17. 環境傷害與生理（燃燒/溺水/摔落/窒息/接觸）
   * ================================================================ */

  function setState(mob, state) {
    if (mob.state !== state) {
      mob.state = state;
      mob.stateTime = 0;
    }
  }
  V.setMobState = setState;

  function tickEnvironment(world, mob, player, dt, ctx) {
    var d = mobDef(mob.type);
    var flags = d ? d.flags : {};
    var feetId = blockAtEntity(world, mob, 0.1);
    var headId = getBlock(world, mob.x, eyeY(mob), mob.z);
    var belowId = getBlock(world, mob.x, mob.y - 0.4, mob.z);

    /* 不死生物日曬燃燒（頭盔/水中/陰影可避免） */
    if (flags.burnsInSunlight && isDaytime(world, ctx) && !mob.inWater) {
      var light = lightAt(world, mob.x, eyeY(mob), mob.z, ctx);
      var hasHelmet = mob.equipment && mob.equipment.helmet;
      if (light.sky >= 12 && canSeeSky(world, mob.x, eyeY(mob), mob.z)) {
        if (hasHelmet) {
          mob._helmetBurnTimer = (mob._helmetBurnTimer || 0) + dt;
          if (mob._helmetBurnTimer > 30) {
            mob.equipment.helmet = null;
            mob._helmetBurnTimer = 0;
            recalcArmor(mob);
            emit(ctx, mob, { type: 'helmetBurned' });
          }
        } else if (rand(ctx) < dt * 0.9) {
          mob.fireTicks = Math.max(mob.fireTicks, 6);
        }
      }
    }

    /* 著火 */
    if (mob.fireTicks > 0) {
      mob.fireTicks -= dt;
      if (mob.inWater) mob.fireTicks = 0;
      mob._fireDamageTimer = (mob._fireDamageTimer || 0) + dt;
      if (mob._fireDamageTimer >= 1) {
        mob._fireDamageTimer = 0;
        damageMob(world, mob, 1, 'fire', null, ctx);
        if (mob.dead) return;
      }
      if (rand(ctx) < dt * 8) emitParticles(ctx, mob, 'flame', 2, 0.3);
    }

    /* 熔岩 */
    if (mob.inLava || feetId === BLOCK.lava) {
      mob._lavaTimer = (mob._lavaTimer || 0) + dt;
      if (mob._lavaTimer >= 0.5) {
        mob._lavaTimer = 0;
        damageMob(world, mob, 4, 'lava', null, ctx);
        if (mob.dead) return;
      }
    }

    /* 接觸傷害：仙人掌 / 岩漿塊 / 火 */
    if (feetId === BLOCK.cactus || belowId === BLOCK.cactus) {
      mob._contactTimer = (mob._contactTimer || 0) + dt;
      if (mob._contactTimer >= 0.5) {
        mob._contactTimer = 0;
        damageMob(world, mob, 1, 'cactus', null, ctx);
        if (mob.dead) return;
      }
    }
    if (belowId === BLOCK.magma_block && mob.onGround &&
        !flags.fireImmune) {
      mob._magmaTimer = (mob._magmaTimer || 0) + dt;
      if (mob._magmaTimer >= 1) {
        mob._magmaTimer = 0;
        damageMob(world, mob, 1, 'magma', null, ctx);
        if (mob.dead) return;
      }
    }
    if (feetId === BLOCK.fire && !flags.fireImmune) {
      mob.fireTicks = Math.max(mob.fireTicks, 4);
    }

    /* 窒息：頭部埋在實心方塊 */
    if (isSolidBlockId(headId) && headId !== BLOCK.leaves) {
      mob._suffocateTimer = (mob._suffocateTimer || 0) + dt;
      if (mob._suffocateTimer >= 1) {
        mob._suffocateTimer = 0;
        damageMob(world, mob, 1, 'suffocate', null, ctx);
        if (mob.dead) return;
      }
    } else {
      mob._suffocateTimer = 0;
    }

    /* 溺水 / 水生生物離水 */
    if (flags.aquatic) {
      if (mob.inWater) {
        mob.air = 300;
        mob._outOfWaterTime = 0;
      } else {
        mob._outOfWaterTime = (mob._outOfWaterTime || 0) + dt;
        /* 擱淺撲騰 */
        if (mob.onGround && rand(ctx) < dt * 2.2) {
          mob.vy = randRange(resolveRng(ctx.rng), 3, 5);
          mob.vx += randRange(resolveRng(ctx.rng), -1.6, 1.6);
          mob.vz += randRange(resolveRng(ctx.rng), -1.6, 1.6);
          mob.onGround = false;
        }
        if (mob._outOfWaterTime > 12) {
          mob._drownTimer = (mob._drownTimer || 0) + dt;
          if (mob._drownTimer >= 1) {
            mob._drownTimer = 0;
            damageMob(world, mob, 1, 'suffocate', null, ctx);
            if (mob.dead) return;
          }
        }
      }
    } else if (headInWater(world, mob) && !flags.undead &&
        !hasEffect(mob, 'water_breathing')) {
      mob.air -= dt * 20;
      if (mob.air <= -20) {
        mob.air = 0;
        damageMob(world, mob, 2, 'drown', null, ctx);
        if (mob.dead) return;
      }
      if (rand(ctx) < dt * 3) emitParticles(ctx, mob, 'bubble', 2, 0.25);
    } else {
      mob.air = Math.min(300, mob.air + dt * 80);
    }

    /* 終界使者/烈焰使者怕水 */
    if (flags.waterHurt && mob.inWater) {
      mob._waterHurtTimer = (mob._waterHurtTimer || 0) + dt;
      if (mob._waterHurtTimer >= 0.5) {
        mob._waterHurtTimer = 0;
        damageMob(world, mob, 1, 'water', null, ctx);
        if (mob.dead) return;
        if (mob.type === 'enderman') teleportEnderman(world, mob, ctx, true);
      }
    }

    /* 摔落傷害（落地瞬間結算） */
    if (mob.justLanded) {
      mob.justLanded = false;
      var fallSpeed = Math.abs(mob.landingVy || 0);
      var fallBlocks = (fallSpeed * fallSpeed) / (2 * GRAVITY);
      if (fallBlocks > 3.5 && !mob.inWater) {
        var fallDamage = Math.floor(fallBlocks - 3);
        if (fallDamage > 0) {
          damageMob(world, mob, fallDamage, 'fall', null, ctx);
          emitParticles(ctx, mob, 'block_dust', 10, 0.5);
          if (mob.dead) return;
        }
      }
      mob.landingVy = 0;
    }

    /* 虛空 */
    if (mob.y < -80) {
      damageMob(world, mob, 1000, 'void', null, ctx);
      return;
    }

    /* 緩慢回復：鐵魔像（被治療外不回）、女巫、凋零怪、村民吃飽 */
    if (flags.regen || mob.type === 'witch') {
      mob._regenTimer = (mob._regenTimer || 0) + dt;
      var regenInterval = mob.type === 'wither' ? 1 : 4;
      if (mob._regenTimer >= regenInterval) {
        mob._regenTimer = 0;
        if (mob.health < mob.maxHealth) healMob(mob, 1, ctx);
      }
    }
    if (mob.type === 'villager' && mob.foodLevel > 0 &&
        mob.health < mob.maxHealth) {
      mob._regenTimer = (mob._regenTimer || 0) + dt;
      if (mob._regenTimer >= 4) {
        mob._regenTimer = 0;
        healMob(mob, 1, ctx);
        mob.foodLevel = Math.max(0, (mob.foodLevel || 0) - 1);
      }
    }

    /* 雪魔像在炎熱生態域融化 */
    if (flags.meltsInHeat) {
      var biome = biomeAt(world, mob.x, mob.z, ctx);
      var hot = biome === 'desert' || biome === 'savanna' ||
        biome === 'badlands' || biome === 'jungle' ||
        dimensionOf(world, ctx) === 'nether';
      if (hot && !mob.inWater) {
        mob._meltTimer = (mob._meltTimer || 0) + dt;
        if (mob._meltTimer >= 1) {
          mob._meltTimer = 0;
          damageMob(world, mob, 1, 'fire', null, ctx);
          if (mob.dead) return;
        }
      }
    }

    /* 蜜蜂螫人後逐漸死亡 */
    if (mob.type === 'bee' && mob.hasStung) {
      mob._stingDeathTimer += dt;
      if (mob._stingDeathTimer > 50 && rand(ctx) < dt * 0.08) {
        damageMob(world, mob, 1, 'sting', null, ctx);
        if (mob.dead) return;
      }
    }

    /* 豬布林在主世界殭屍化 */
    if (flags.zombifiesInOverworld &&
        dimensionOf(world, ctx) === 'overworld') {
      mob._zombifyTimer = (mob._zombifyTimer || 0) + dt;
      if (mob._zombifyTimer > 15) {
        emit(ctx, mob, { type: 'transform', from: 'piglin',
          to: 'zombie', reason: 'zombify' });
        transformMob(mob, 'zombie');
      }
    }
  }

  function transformMob(mob, newType) {
    var oldHealthRatio = mob.health / Math.max(1, mob.maxHealth);
    var fresh = createMob(newType, mob.x, mob.y, mob.z, {
      id: mob.id, nameTag: mob.nameTag, baby: mob.baby
    });
    var keep = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'yaw', 'pitch', 'age',
      'anger', 'lastAttackerId', 'persistent', 'nameTag'];
    for (var i = 0; i < keep.length; i++) fresh[keep[i]] = mob[keep[i]];
    fresh.health = Math.max(1, Math.round(fresh.maxHealth * oldHealthRatio));
    for (var k in fresh) mob[k] = fresh[k];
    return mob;
  }
  V.transformMob = transformMob;

  /* ================================================================
   * 18. 通用行為：閒逛 / 誘惑 / 跟隨 / 逃跑 / 追擊 / 遠程
   * ================================================================ */

  function heldItemOf(player) {
    if (!player) return null;
    var item = player.heldItem || player.selectedItem || player.handItem ||
      player.mainHand || null;
    if (item && typeof item === 'object') return item.id || null;
    return item;
  }
  V.heldItemOf = heldItemOf;

  function pickWanderTarget(world, mob, ctx, radius) {
    var rngFn = resolveRng(ctx && ctx.rng);
    var d = mobDef(mob.type);
    var flags = d ? d.flags : {};
    var best = null;
    var bestScore = -Infinity;
    var homeBias = mob.home && (flags.villager || mob.type === 'turtle' ||
      mob.tamed);
    for (var attempt = 0; attempt < 10; attempt++) {
      var angle = rngFn() * TAU;
      var r = (radius || 10) * (0.35 + rngFn() * 0.65);
      var cx = mob.x + Math.cos(angle) * r;
      var cz = mob.z + Math.sin(angle) * r;
      if (homeBias) {
        cx = lerp(cx, mob.home.x, 0.35);
        cz = lerp(cz, mob.home.z, 0.35);
      }
      var cy;
      if (flags.flying) {
        var surf = surfaceY(world, cx, cz);
        cy = (surf === null ? mob.y : surf) + randRange(rngFn, 2, 7);
      } else if (flags.aquatic) {
        cy = mob.y + randRange(rngFn, -2.5, 1.5);
        if (getBlock(world, cx, cy, cz) !== BLOCK.water) continue;
      } else {
        cy = groundY(world, cx, mob.y + 3, cz, 14);
        if (cy === null) continue;
        if (Math.abs(cy - mob.y) > 5) continue;
      }
      var score = rngFn() * 2;
      var below = getBlock(world, cx, cy - 1, cz);
      var feet = getBlock(world, cx, cy, cz);
      if (below === BLOCK.grass) score += 2.2;
      if (feet === BLOCK.flower || feet === BLOCK.tall_grass) score += 1.6;
      if (below === BLOCK.farmland) score -= mob.type === 'villager' ? -1 : 2;
      if (below === BLOCK.lava || feet === BLOCK.lava) score -= 30;
      if (below === BLOCK.cactus || below === BLOCK.magma_block) score -= 12;
      if (feet === BLOCK.water) score += flags.aquatic || flags.swimming
        ? 3 : -2.5;
      if (mob.type === 'bee' && feet === BLOCK.flower) score += 8;
      if (mob.type === 'turtle' && below === BLOCK.sand) score += 3;
      if (mob.type === 'squid' && feet === BLOCK.water) score += 4;
      var light = lightAt(world, cx, cy + 1, cz, ctx).effective;
      if (d && d.hostile === 'hostile') score += (7 - Math.min(7, light)) * 0.4;
      if (d && d.hostile === 'passive' && !flags.aquatic) {
        score += light * 0.08;
      }
      /* 遠離懸崖邊緣 */
      if (!flags.flying && !flags.aquatic) {
        var edgeDrop = 0;
        var offsets = [[1, 0], [-1, 0], [0, 1], [0, -1]];
        for (var o = 0; o < offsets.length; o++) {
          var gy = groundY(world, cx + offsets[o][0], cy + 1,
            cz + offsets[o][1], 10);
          if (gy === null || cy - gy > 3) edgeDrop++;
        }
        score -= edgeDrop * 1.1;
      }
      if (score > bestScore) {
        bestScore = score;
        best = { x: cx, y: cy, z: cz };
      }
    }
    return best;
  }
  V.pickWanderTarget = pickWanderTarget;

  function behaviorWander(world, mob, player, dt, ctx, speedMul) {
    var d = mobDef(mob.type);
    if (!mob.wanderTarget) {
      mob.idleTimer -= dt;
      stopMoving(mob, dt);
      /* 閒置時隨機張望 */
      if (rand(ctx) < dt * 0.35) {
        mob._lookYaw = (mob.yaw || 0) + randRange(resolveRng(ctx.rng), -1.4, 1.4);
      }
      if (mob._lookYaw !== undefined) {
        mob.yaw = turnTowards(mob.yaw || 0, mob._lookYaw, 2.2 * dt);
      }
      if (mob.idleTimer <= 0) {
        mob.wanderTarget = pickWanderTarget(world, mob, ctx,
          d && d.flags.villager ? 14 : 10);
        mob.idleTimer = randRange(resolveRng(ctx.rng), 2, 7);
        mob.path = null;
        mob.repathTimer = 0;
        if (mob.wanderTarget) setState(mob, 'wander');
      } else {
        setState(mob, 'idle');
      }
      return;
    }
    setState(mob, 'wander');
    var t = mob.wanderTarget;
    var horiz = moveToTarget(world, mob, t.x, t.y, t.z, dt,
      speedMul === undefined ? 0.62 : speedMul, ctx, true);
    mob._wanderTime = (mob._wanderTime || 0) + dt;
    if (horiz < 0.7 || mob._wanderTime > 14 || mob.blockedByCliff) {
      mob.wanderTarget = null;
      mob._wanderTime = 0;
      mob.idleTimer = randRange(resolveRng(ctx.rng), 1.5, 6);
      setState(mob, 'idle');
    }
  }

  function behaviorFlee(world, mob, player, dt, ctx, fromPos) {
    setState(mob, 'flee');
    var rngFn = resolveRng(ctx.rng);
    var dx = mob.x - fromPos.x;
    var dz = mob.z - fromPos.z;
    var len = Math.sqrt(dx * dx + dz * dz) || 1;
    /* 逃跑方向加隨機偏折，避免直線撞牆 */
    if (!mob._fleeAngle || rand(ctx) < dt * 0.8) {
      mob._fleeAngle = Math.atan2(dz, dx) + randRange(rngFn, -0.7, 0.7);
    }
    var tx = mob.x + Math.cos(mob._fleeAngle) * 12;
    var tz = mob.z + Math.sin(mob._fleeAngle) * 12;
    var ty = groundY(world, tx, mob.y + 3, tz, 12);
    steerTowards(world, mob, tx, ty === null ? mob.y : ty, tz, dt, 1.38, ctx);
    if (mob.onGround && mob.hitWall && rand(ctx) < dt * 3) {
      mob.vy = 8.6;
      mob.onGround = false;
    }
    if (rand(ctx) < dt * 1.5) emitParticles(ctx, mob, 'sweat', 1, 0.2);
  }

  function nearestPredator(world, mob, ctx) {
    var predators = V.PREDATORS[mob.type] || [];
    if (predators.length === 0) return null;
    if (mob.type === 'creeper' || mob.type === 'phantom') return null;
    var entities = ctxEntities(ctx, world);
    return nearestEntity(entities, mob, function (e) {
      return e.kind === 'mob' && predators.indexOf(e.type) !== -1 &&
        !(e.tamed && (mob.type === 'sheep' || mob.type === 'pig'));
    }, mob.type === 'villager' ? 16 : 11);
  }

  function behaviorTempt(world, mob, player, dt, ctx) {
    if (!playerAlive(player)) return false;
    var d = mobDef(mob.type);
    if (!d || d.temptItems.length === 0) return false;
    if (mob.tamed && mob.type !== 'horse' && mob.type !== 'donkey') {
      return false;
    }
    var held = heldItemOf(player);
    if (!held || d.temptItems.indexOf(held) === -1) return false;
    var distance = dist(mob.x, mob.y, mob.z, player.x, player.y, player.z);
    if (distance > 10) return false;
    setState(mob, 'tempt');
    lookAt(mob, player.x, eyeY(player), player.z, dt);
    if (distance > 2.4) {
      moveToTarget(world, mob, player.x, player.y, player.z, dt, 0.92, ctx,
        true);
    } else {
      stopMoving(mob, dt);
    }
    mob._temptedBy = 'player';
    return true;
  }

  function ownerEntity(world, mob, player, ctx) {
    if (mob.ownerId === null || mob.ownerId === undefined) return null;
    if (player && (mob.ownerId === 'player' || mob.ownerId === player.id)) {
      return player;
    }
    return findEntityById(ctxEntities(ctx, world), mob.ownerId);
  }

  function behaviorFollowOwner(world, mob, player, dt, ctx) {
    if (!mob.tamed) return false;
    var owner = ownerEntity(world, mob, player, ctx);
    if (!owner) return false;
    if (mob.sitting) {
      setState(mob, 'sit');
      stopMoving(mob, dt);
      lookAt(mob, owner.x, eyeY(owner), owner.z, dt);
      return true;
    }
    var distance = dist(mob.x, mob.y, mob.z, owner.x, owner.y, owner.z);
    if (distance > 24 && mob.type !== 'horse' && mob.type !== 'donkey') {
      /* 主人太遠：傳送到主人身邊（找可站位置） */
      var rngFn = resolveRng(ctx.rng);
      for (var attempt = 0; attempt < 10; attempt++) {
        var tx = owner.x + randRange(rngFn, -2, 2);
        var tz = owner.z + randRange(rngFn, -2, 2);
        var ty = groundY(world, tx, owner.y + 2, tz, 8);
        if (ty !== null && canStandAt(world, tx, ty, tz, mob.height)) {
          mob.x = tx; mob.y = ty; mob.z = tz;
          mob.vx = mob.vy = mob.vz = 0;
          mob.path = null;
          emitParticles(ctx, mob, 'poof', 8, 0.4);
          break;
        }
      }
      return true;
    }
    if (distance > 3.2) {
      setState(mob, 'follow');
      var speedMul = distance > 10 ? 1.45 : 1.08;
      moveToTarget(world, mob, owner.x, owner.y, owner.z, dt, speedMul, ctx,
        true);
      return true;
    }
    return false;
  }

  function meleeAttack(world, mob, target, dt, ctx) {
    var d = mobDef(mob.type);
    if (mob.attackCooldownTimer > 0) return false;
    var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
    var range = (d ? d.attackRange : 1.6) +
      ((target.width || 0.6) / 2);
    if (distance > range) return false;
    if (Math.abs(mob.y - target.y) > Math.max(1.6, mob.height)) return false;
    setState(mob, 'attack');
    lookAt(mob, target.x, centerY(target), target.z, dt);
    var difficulty = difficultyOf(world, ctx);
    var damage = mobDamage(mob, difficulty);
    if (damage <= 0 && mob.type !== 'bee' && mob.type !== 'llama') {
      mob.attackCooldownTimer = d ? d.attackCooldown : 1;
      return false;
    }
    mob.attackCooldownTimer = d ? d.attackCooldown : 1;
    emit(ctx, mob, { type: 'meleeSwing', targetId:
      target.kind === 'mob' ? target.id : 'player' });
    if (d && d.sounds.attack) emitSound(ctx, mob, 'attack');
    var dealt = damageTarget(world, mob, target, damage, 'melee', ctx);

    /* 命中附加效果 */
    if (target.kind === 'mob') {
      if (mob.type === 'cave_spider') {
        applyEffect(target, 'poison', difficulty.id === 'hard' ? 15 : 7, 0, ctx);
      }
      if (mob.type === 'husk') applyEffect(target, 'hunger', 30, 0, ctx);
      if (mob.type === 'wither') applyEffect(target, 'wither', 10, 0, ctx);
      if (mob.type === 'iron_golem' && !target.dead) {
        target.vy = Math.max(target.vy, 8.5);
      }
      if (mob.type === 'ravager' && !target.dead) {
        target.vy = Math.max(target.vy, 6);
      }
      if (mob.type === 'zombie' && target.type === 'villager' &&
          target.dead) {
        var convertChance = difficulty.id === 'hard' ? 1
          : difficulty.id === 'normal' ? 0.5 : 0;
        if (rand(ctx) < convertChance) {
          emit(ctx, mob, { type: 'spawnRequest', mobType: 'zombie',
            near: { x: target.x, y: target.y, z: target.z },
            reason: 'villagerConverted', profession: target.profession });
        }
      }
    } else {
      if (mob.type === 'cave_spider') {
        emit(ctx, mob, { type: 'playerEffect', effect: 'poison',
          duration: difficulty.id === 'hard' ? 15 : 7, amp: 0 });
      }
      if (mob.type === 'husk') {
        emit(ctx, mob, { type: 'playerEffect', effect: 'hunger',
          duration: 30, amp: 0 });
      }
      if (mob.type === 'bee' && !mob.hasStung) {
        mob.hasStung = true;
        mob.anger = 0;
        emit(ctx, mob, { type: 'playerEffect', effect: 'poison',
          duration: difficulty.id === 'hard' ? 18 : 10, amp: 0 });
      }
      if (mob.type === 'iron_golem' && playerAlive(target)) {
        target.vy = Math.max(target.vy || 0, 8.5);
      }
    }
    return dealt > 0;
  }

  function behaviorChase(world, mob, target, dt, ctx, speedMul) {
    setState(mob, 'chase');
    mob.target = target;
    mob.targetId = target.kind === 'mob' ? target.id : 'player';
    var seen = canSee(world, mob, target, ctx);
    if (seen) {
      mob._lastKnownPos = { x: target.x, y: target.y, z: target.z };
      mob._loseSightTimer = 0;
    } else {
      mob._loseSightTimer += dt;
    }
    var goal = seen || !mob._lastKnownPos ? target : mob._lastKnownPos;
    var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
    lookAt(mob, target.x, eyeY(target), target.z, dt);
    var d = mobDef(mob.type);
    var flags = d ? d.flags : {};

    /* 蜘蛛跳撲 */
    if (flags.leaps && mob.onGround && distance > 2.2 && distance < 6.5 &&
        seen && rand(ctx) < dt * 0.55) {
      var dx = target.x - mob.x;
      var dz = target.z - mob.z;
      var len = Math.sqrt(dx * dx + dz * dz) || 1;
      mob.vx = (dx / len) * 6.2;
      mob.vz = (dz / len) * 6.2;
      mob.vy = 6.4;
      mob.onGround = false;
      emit(ctx, mob, { type: 'leap' });
      return distance;
    }
    /* 狐狸撲擊 */
    if (flags.pounces && mob.onGround && distance > 1.6 && distance < 5 &&
        rand(ctx) < dt * 0.5) {
      var fdx = target.x - mob.x;
      var fdz = target.z - mob.z;
      var flen = Math.sqrt(fdx * fdx + fdz * fdz) || 1;
      mob.vx = (fdx / flen) * 7;
      mob.vz = (fdz / flen) * 7;
      mob.vy = 7.2;
      mob.onGround = false;
      emit(ctx, mob, { type: 'pounce' });
      return distance;
    }

    var mul = speedMul === undefined ? 1.12 : speedMul;
    if (mob.baby && (mob.type === 'zombie' || mob.type === 'husk')) mul = 1.45;
    if (flags.fastChase) mul = Math.max(mul, 1.18);
    moveToTarget(world, mob, goal.x, goal.y, goal.z, dt, mul, ctx, true);
    meleeAttack(world, mob, target, dt, ctx);
    return distance;
  }

  /* 遠程生物：保持距離帶、橫移、射擊冷卻 */
  function behaviorRanged(world, mob, target, dt, ctx, opts) {
    opts = opts || {};
    var d = mobDef(mob.type);
    var flags = d ? d.flags : {};
    setState(mob, 'chase');
    mob.target = target;
    var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
    var seen = canSee(world, mob, target, ctx);
    if (seen) {
      mob._lastKnownPos = { x: target.x, y: target.y, z: target.z };
      mob._loseSightTimer = 0;
    } else {
      mob._loseSightTimer += dt;
    }
    lookAt(mob, target.x, eyeY(target), target.z, dt);
    var minRange = opts.minRange || 7;
    var maxRange = opts.maxRange || 15;
    var dx = mob.x - target.x;
    var dz = mob.z - target.z;
    var len = Math.sqrt(dx * dx + dz * dz) || 1;

    if (!seen) {
      var goal = mob._lastKnownPos || target;
      moveToTarget(world, mob, goal.x, goal.y, goal.z, dt, 1.05, ctx, true);
      return distance;
    }
    if (distance < minRange) {
      /* 太近：後退（骷髏怕狼時由上層處理） */
      steerTowards(world, mob, mob.x + (dx / len) * 8, mob.y,
        mob.z + (dz / len) * 8, dt, 1.05, ctx);
    } else if (distance > maxRange) {
      moveToTarget(world, mob, target.x, target.y, target.z, dt, 1.1, ctx,
        true);
    } else if (flags.strafes) {
      mob._strafeTimer -= dt;
      if (mob._strafeTimer <= 0) {
        mob._strafeTimer = randRange(resolveRng(ctx.rng), 0.8, 2.2);
        if (rand(ctx) < 0.55) mob._strafeDir = -mob._strafeDir;
      }
      var sideX = (-dz / len) * mob._strafeDir;
      var sideZ = (dx / len) * mob._strafeDir;
      steerTowards(world, mob, mob.x + sideX * 6, mob.y, mob.z + sideZ * 6,
        dt, 0.78, ctx);
    } else {
      stopMoving(mob, dt);
    }

    if (mob.shootCooldownTimer <= 0 && distance <= (opts.shootRange || 18)) {
      var difficulty = difficultyOf(world, ctx);
      var kind = opts.projectile || flags.projectile || 'arrow';
      var damage = opts.damage;
      if (damage === undefined) {
        damage = kind === 'snowball' ? 0
          : Math.max(1, mobDamage(mob, difficulty) + 2);
        if (kind === 'arrow') {
          damage = difficulty.id === 'hard' ? 5
            : difficulty.id === 'easy' ? 2.5 : 4;
        }
      }
      var extra = {};
      if (mob.type === 'stray') {
        extra.effect = { id: 'slowness', duration: 30, amp: 0 };
      }
      if (opts.effect) extra.effect = opts.effect;
      if (opts.explosive) {
        extra.explosive = true;
        extra.blastPower = opts.blastPower || 1;
      }
      if (opts.fire) extra.fire = true;
      spawnProjectile(world, mob, target, kind, opts.speed || 22, damage,
        ctx, extra);
      mob.shootCooldownTimer = opts.cooldown ||
        randRange(resolveRng(ctx.rng), 1.6, 2.6);
      setState(mob, 'attack');
    }
    /* 近身被貼臉時改近戰（掠奪者/女巫除外有自己的邏輯） */
    if (distance < 1.8 && mob.type !== 'witch') {
      meleeAttack(world, mob, target, dt, ctx);
    }
    return distance;
  }

  /* ================================================================
   * 19. 特殊行為（逐種）
   * 每個函式回傳 true 表示本 tick 已完全處理移動，
   * false 表示交回通用流程（追擊/閒逛等）。
   * ================================================================ */

  function teleportEnderman(world, mob, ctx, randomSpot) {
    var rngFn = resolveRng(ctx && ctx.rng);
    emitParticles(ctx, mob, 'portal', 24, 0.6);
    emit(ctx, mob, { type: 'sound', sound: 'entity.enderman.teleport',
      x: mob.x, y: mob.y, z: mob.z, volume: 1, pitch: 1 });
    for (var attempt = 0; attempt < 16; attempt++) {
      var tx = mob.x + randRange(rngFn, -16, 16);
      var tz = mob.z + randRange(rngFn, -16, 16);
      var ty = groundY(world, tx, mob.y + 8, tz, 24);
      if (ty === null) continue;
      if (!canStandAt(world, tx, ty, tz, mob.height)) continue;
      if (getBlock(world, tx, ty, tz) === BLOCK.water) continue;
      mob.x = tx; mob.y = ty; mob.z = tz;
      mob.vx = mob.vy = mob.vz = 0;
      mob.path = null;
      mob._teleportCooldown = 1.2;
      emitParticles(ctx, mob, 'portal', 24, 0.6);
      return true;
    }
    mob._teleportCooldown = 0.6;
    return false;
  }
  V.teleportEnderman = teleportEnderman;

  function squidInkEscape(world, mob, ctx) {
    if (mob._inkCooldown > 0) return false;
    mob._inkCooldown = 5;
    emit(ctx, mob, { type: 'inkCloud', x: mob.x, y: mob.y, z: mob.z,
      radius: 2.5 });
    emitParticles(ctx, mob, 'ink', 30, 0.9);
    var rngFn = resolveRng(ctx && ctx.rng);
    var angle = rngFn() * TAU;
    mob.vx = Math.cos(angle) * 6;
    mob.vz = Math.sin(angle) * 6;
    mob.vy = randRange(rngFn, -1, 1.5);
    mob.yaw = yawTo(0, 0, mob.vx, mob.vz);
    return true;
  }
  V.squidInkEscape = squidInkEscape;

  function behaviorCreeper(world, mob, player, dt, ctx, target) {
    /* 怕貓 */
    var entities = ctxEntities(ctx, world);
    var cat = nearestEntity(entities, mob, function (e) {
      return e.kind === 'mob' && (e.type === 'cat' || e.type === 'ocelot');
    }, 6);
    if (cat) {
      mob.fuse = 0;
      mob.swelling = 0;
      behaviorFlee(world, mob, player, dt, ctx, cat);
      return true;
    }
    if (!target) {
      mob.fuse = Math.max(0, mob.fuse - dt * 1.4);
      mob.swelling = mob.fuse / 1.5;
      return false;
    }
    var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
    var seen = canSee(world, mob, target, ctx);
    if (distance < 3 && seen) {
      setState(mob, 'fuse');
      stopMoving(mob, dt);
      lookAt(mob, target.x, eyeY(target), target.z, dt);
      if (mob.fuse === 0) emitSound(ctx, mob, 'fuse');
      mob.fuse += dt;
      mob.swelling = clamp(mob.fuse / 1.5, 0, 1);
      if (mob.fuse >= 1.5) {
        var power = mob.charged ? 6 : 3;
        var ex = mob.x;
        var ey = centerY(mob);
        var ez = mob.z;
        mob.dead = true;
        mob.health = 0;
        mob.state = 'dead';
        emit(ctx, mob, { type: 'mobDeath', source: 'explosion',
          x: ex, y: ey, z: ez, drops: [], xp: 0, xpOrbs: [] });
        explodeAt(world, ex, ey, ez, power, mob, ctx);
      }
      return true;
    }
    mob.fuse = Math.max(0, mob.fuse - dt * 1.4);
    mob.swelling = clamp(mob.fuse / 1.5, 0, 1);
    return false;
  }

  function behaviorEnderman(world, mob, player, dt, ctx, target) {
    mob._teleportCooldown = Math.max(0, mob._teleportCooldown - dt);
    if (target && target.kind !== 'mob' && isStaredAt(mob, target) &&
        mob.anger <= 0) {
      mob.anger = 999;
      mob.lastAttackerId = 'player';
      emitSound(ctx, mob, 'idle');
      emit(ctx, mob, { type: 'endermanStare' });
    }
    if (target) {
      var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
      /* 目標太遠或被卡住時傳送到目標附近 */
      if (mob._teleportCooldown <= 0 &&
          (distance > 18 || (mob.hitWall && rand(ctx) < dt * 0.8))) {
        var rngFn = resolveRng(ctx.rng);
        var angle = rngFn() * TAU;
        var tx = target.x + Math.cos(angle) * 3;
        var tz = target.z + Math.sin(angle) * 3;
        var ty = groundY(world, tx, target.y + 4, tz, 16);
        if (ty !== null && canStandAt(world, tx, ty, tz, mob.height)) {
          emitParticles(ctx, mob, 'portal', 24, 0.6);
          mob.x = tx; mob.y = ty; mob.z = tz;
          mob.vx = mob.vy = mob.vz = 0;
          mob.path = null;
          mob._teleportCooldown = 2.5;
          emitParticles(ctx, mob, 'portal', 24, 0.6);
          return true;
        }
        teleportEnderman(world, mob, ctx, true);
        return true;
      }
      return false; /* 通用追擊 */
    }
    /* 無目標：偶爾搬方塊 */
    mob._blockTimer = (mob._blockTimer || 0) + dt;
    if (mob._blockTimer > 12) {
      mob._blockTimer = 0;
      if (!mob.carriedBlock) {
        var bx = Math.floor(mob.x + randRange(resolveRng(ctx.rng), -2, 2));
        var bz = Math.floor(mob.z + randRange(resolveRng(ctx.rng), -2, 2));
        var by = Math.floor(mob.y);
        var id = getBlock(world, bx, by, bz);
        var carryable = [BLOCK.grass, BLOCK.dirt, BLOCK.sand, BLOCK.gravel,
          BLOCK.flower, BLOCK.pumpkin, BLOCK.melon, BLOCK.tnt || 85];
        if (carryable.indexOf(id) !== -1) {
          mob.carriedBlock = id;
          emit(ctx, mob, { type: 'setBlock', x: bx, y: by, z: bz,
            block: BLOCK.air, reason: 'endermanPickup' });
          if (world && typeof world.setBlock === 'function') {
            try { world.setBlock(bx, by, bz, BLOCK.air); } catch (err) {}
          }
        }
      } else if (rand(ctx) < 0.5) {
        var px = Math.floor(mob.x + randRange(resolveRng(ctx.rng), -2, 2));
        var pz = Math.floor(mob.z + randRange(resolveRng(ctx.rng), -2, 2));
        var py = Math.floor(mob.y);
        if (getBlock(world, px, py, pz) === BLOCK.air &&
            isSolidAt(world, px, py - 1, pz)) {
          emit(ctx, mob, { type: 'setBlock', x: px, y: py, z: pz,
            block: mob.carriedBlock, reason: 'endermanPlace' });
          if (world && typeof world.setBlock === 'function') {
            try { world.setBlock(px, py, pz, mob.carriedBlock); } catch (err) {}
          }
          mob.carriedBlock = 0;
        }
      }
    }
    return false;
  }

  function behaviorWitch(world, mob, player, dt, ctx, target) {
    mob._potionCooldown = Math.max(0, mob._potionCooldown - dt);
    /* 自我治療：血低時喝治療藥水 */
    if (mob.health < mob.maxHealth * 0.45 && mob._drinkTimer <= 0 &&
        mob._potionCooldown <= 0) {
      mob._drinkTimer = 1.6;
      mob._drinkEffect = 'healing';
      emit(ctx, mob, { type: 'witchDrink', effect: 'healing' });
    }
    if (mob.inWater && !hasEffect(mob, 'water_breathing') &&
        mob._drinkTimer <= 0 && rand(ctx) < dt * 0.4) {
      mob._drinkTimer = 1.6;
      mob._drinkEffect = 'water_breathing';
    }
    if (mob.fireTicks > 0 && !hasEffect(mob, 'fire_resistance') &&
        mob._drinkTimer <= 0) {
      mob._drinkTimer = 1.6;
      mob._drinkEffect = 'fire_resistance';
    }
    if (mob._drinkTimer > 0) {
      mob._drinkTimer -= dt;
      setState(mob, 'drink');
      stopMoving(mob, dt);
      if (rand(ctx) < dt * 6) emitParticles(ctx, mob, 'potion', 2, 0.25);
      if (mob._drinkTimer <= 0) {
        if (mob._drinkEffect === 'healing') healMob(mob, 8, ctx);
        else applyEffect(mob, mob._drinkEffect, 180, 0, ctx);
        mob._potionCooldown = randRange(resolveRng(ctx.rng), 2.5, 4.5);
        mob._drinkEffect = null;
      }
      return true;
    }
    if (!target) return false;
    var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
    /* 依距離與目標狀態選藥水 */
    var effect = null;
    if (distance > 8 && !(target.effects && target.effects.slowness)) {
      effect = { id: 'slowness', duration: 90, amp: 0 };
    } else if (target.health > 8 && !(target.effects &&
        target.effects.poison) && distance > 3.5) {
      effect = { id: 'poison', duration: 45, amp: 0 };
    } else if (distance <= 3.5) {
      effect = { id: 'weakness', duration: 90, amp: 0 };
    } else {
      effect = { id: 'harming', duration: 0, amp: 0 };
    }
    if (mob._potionCooldown <= 0 && distance <= 11 &&
        canSee(world, mob, target, ctx)) {
      spawnProjectile(world, mob, target, 'splash_potion', 13, 0, ctx,
        { effect: effect, spread: 0.03 });
      mob._potionCooldown = randRange(resolveRng(ctx.rng), 2.8, 4.2);
      setState(mob, 'attack');
    }
    /* 保持距離橫移 */
    behaviorRanged(world, mob, target, dt, ctx, {
      minRange: 5, maxRange: 10, shootRange: 0, cooldown: 999
    });
    mob.shootCooldownTimer = Math.max(mob.shootCooldownTimer, 0.5);
    return true;
  }

  function behaviorSlime(world, mob, player, dt, ctx, target) {
    setState(mob, target ? 'chase' : 'wander');
    mob._hopTimer -= dt;
    var goal = target || mob.wanderTarget;
    if (!goal && mob.idleTimer <= 0) {
      mob.wanderTarget = pickWanderTarget(world, mob, ctx, 9);
      mob.idleTimer = randRange(resolveRng(ctx.rng), 2, 5);
      goal = mob.wanderTarget;
    }
    mob.idleTimer -= dt;
    if (goal) {
      faceTowards(mob, goal.x, goal.z, dt, 5.5);
      var horiz = distXZ(mob.x, mob.z, goal.x, goal.z);
      if (target && horiz < (mob.width / 2 + 1.1)) {
        meleeAttack(world, mob, target, dt, ctx);
      }
      if (horiz < 0.8 && !target) mob.wanderTarget = null;
    }
    if (mob.onGround && mob._hopTimer <= 0) {
      var hopPower = mob.size === 4 ? 7.6 : mob.size === 2 ? 6.8 : 5.8;
      mob.vy = hopPower;
      mob.onGround = false;
      var forward = (mob.size || 1) * 1.55;
      mob.vx = Math.sin(mob.yaw) * forward;
      mob.vz = Math.cos(mob.yaw) * forward;
      mob._hopTimer = randRange(resolveRng(ctx.rng), 0.7, 1.5);
      emit(ctx, mob, { type: 'sound',
        sound: 'entity.' + mob.type + '.jump',
        x: mob.x, y: mob.y, z: mob.z, volume: 0.7, pitch: 1 });
    }
    if (mob.inWater && mob.type === 'slime') mob.wantSwimUp = true;
    if (mob.inLava && mob.type === 'magma_cube') mob.wantSwimUp = true;
    return true;
  }

  function behaviorBlaze(world, mob, player, dt, ctx, target) {
    mob.hoverBob = true;
    if (!target) {
      /* 無目標：緩慢漂移回出生點上方 */
      var surf = surfaceY(world, mob.home.x, mob.home.z);
      var homeY = (surf === null ? mob.home.y : surf) + 3;
      if (dist(mob.x, mob.y, mob.z, mob.home.x, homeY, mob.home.z) > 3) {
        steerTowards(world, mob, mob.home.x, homeY, mob.home.z, dt, 0.5, ctx);
        setState(mob, 'wander');
        return true;
      }
      return false;
    }
    setState(mob, 'chase');
    var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
    lookAt(mob, target.x, eyeY(target), target.z, dt);
    /* 懸停在目標上方 2-4 格、水平 8-14 格 */
    var desiredY = target.y + 3;
    if (distance < 7) {
      var dx = mob.x - target.x;
      var dz = mob.z - target.z;
      var len = Math.sqrt(dx * dx + dz * dz) || 1;
      steerTowards(world, mob, mob.x + (dx / len) * 7, desiredY,
        mob.z + (dz / len) * 7, dt, 0.85, ctx);
    } else if (distance > 15) {
      steerTowards(world, mob, target.x, desiredY, target.z, dt, 1, ctx);
    } else {
      steerTowards(world, mob, mob.x, desiredY, mob.z, dt, 0.4, ctx);
    }
    if (rand(ctx) < dt * 5) emitParticles(ctx, mob, 'flame', 2, 0.4);
    /* 三連發火球 */
    mob._burstTimer -= dt;
    if (mob.shootCooldownTimer <= 0 && distance <= 24 &&
        canSee(world, mob, target, ctx)) {
      mob._burstLeft = 3;
      mob._burstTimer = 0;
      mob.shootCooldownTimer = randRange(resolveRng(ctx.rng), 3.2, 4.6);
    }
    if (mob._burstLeft > 0 && mob._burstTimer <= 0) {
      mob._burstLeft--;
      mob._burstTimer = 0.28;
      var difficulty = difficultyOf(world, ctx);
      spawnProjectile(world, mob, target, 'fireball', 18,
        5 * difficulty.damageMul, ctx, { fire: true, spread: 0.02 });
      setState(mob, 'attack');
    }
    if (distance < 1.8) meleeAttack(world, mob, target, dt, ctx);
    return true;
  }

  function behaviorGhast(world, mob, player, dt, ctx, target) {
    mob.hoverBob = true;
    if (!target) {
      if (!mob.wanderTarget || rand(ctx) < dt * 0.05) {
        var rngFn = resolveRng(ctx.rng);
        mob.wanderTarget = {
          x: mob.home.x + randRange(rngFn, -28, 28),
          y: mob.home.y + randRange(rngFn, -4, 10),
          z: mob.home.z + randRange(rngFn, -28, 28)
        };
      }
      steerTowards(world, mob, mob.wanderTarget.x, mob.wanderTarget.y,
        mob.wanderTarget.z, dt, 0.55, ctx);
      setState(mob, 'wander');
      if (dist(mob.x, mob.y, mob.z, mob.wanderTarget.x,
          mob.wanderTarget.y, mob.wanderTarget.z) < 3) {
        mob.wanderTarget = null;
      }
      return true;
    }
    setState(mob, 'chase');
    var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
    lookAt(mob, target.x, eyeY(target), target.z, dt);
    if (distance < 18) {
      var dx = mob.x - target.x;
      var dz = mob.z - target.z;
      var len = Math.sqrt(dx * dx + dz * dz) || 1;
      steerTowards(world, mob, mob.x + (dx / len) * 10, target.y + 7,
        mob.z + (dz / len) * 10, dt, 0.8, ctx);
    } else if (distance > 42) {
      steerTowards(world, mob, target.x, target.y + 8, target.z, dt, 0.9, ctx);
    } else {
      steerTowards(world, mob, mob.x, target.y + 7, mob.z, dt, 0.35, ctx);
    }
    if (mob.shootCooldownTimer <= 0 && distance <= 64 &&
        canSee(world, mob, target, ctx)) {
      emit(ctx, mob, { type: 'sound', sound: 'entity.ghast.warn',
        x: mob.x, y: mob.y, z: mob.z, volume: 1, pitch: 1 });
      spawnProjectile(world, mob, target, 'ghast_fireball', 15, 6, ctx,
        { explosive: true, blastPower: 1, fire: true, spread: 0.015 });
      mob.shootCooldownTimer = randRange(resolveRng(ctx.rng), 2.6, 4);
      setState(mob, 'attack');
    }
    return true;
  }

  function behaviorPhantom(world, mob, player, dt, ctx, target) {
    /* 怕貓 */
    var entities = ctxEntities(ctx, world);
    var cat = nearestEntity(entities, mob, function (e) {
      return e.kind === 'mob' && e.type === 'cat';
    }, 12);
    var center = target || player || mob.home;
    if (cat) center = mob.home;
    mob._swoopTimer -= dt;
    if (mob._swoopState === 'circle') {
      setState(mob, 'circle');
      mob._circleAngle += dt * 0.55;
      var radius = cat ? 18 : 13;
      var cx = center.x + Math.cos(mob._circleAngle) * radius;
      var cz = center.z + Math.sin(mob._circleAngle) * radius;
      var cy = (center.y || mob.y) + 14;
      steerTowards(world, mob, cx, cy, cz, dt, 1, ctx);
      if (target && !cat && mob._swoopTimer <= 0 &&
          canSee(world, mob, target, ctx)) {
        mob._swoopState = 'swoop';
        mob._swoopTimer = 4;
        emit(ctx, mob, { type: 'sound', sound: 'entity.phantom.swoop',
          x: mob.x, y: mob.y, z: mob.z, volume: 1, pitch: 1 });
      }
      return true;
    }
    /* 俯衝 */
    setState(mob, 'swoop');
    if (!target) {
      mob._swoopState = 'circle';
      mob._swoopTimer = randRange(resolveRng(ctx.rng), 2, 5);
      return true;
    }
    var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
    steerTowards(world, mob, target.x, centerY(target), target.z, dt, 1.5,
      ctx);
    lookAt(mob, target.x, centerY(target), target.z, dt);
    if (distance < 2.1) {
      meleeAttack(world, mob, target, dt, ctx);
      mob._swoopState = 'circle';
      mob._swoopTimer = randRange(resolveRng(ctx.rng), 3, 7);
      mob._circleAngle = Math.atan2(mob.z - center.z, mob.x - center.x);
    } else if (mob._swoopTimer <= 0 || mob.hitWall) {
      mob._swoopState = 'circle';
      mob._swoopTimer = randRange(resolveRng(ctx.rng), 2, 5);
    }
    return true;
  }

  function behaviorSpider(world, mob, player, dt, ctx, target) {
    /* 爬牆：撞牆且目標在上方時垂直爬升 */
    if (target && mob.hitWall && target.y > mob.y + 0.6) {
      mob.climbing = true;
      mob.vy = 2.8;
      faceTowards(mob, target.x, target.z, dt, 8);
      setState(mob, 'climb');
      return true;
    }
    if (!mob.hitWall) mob.climbing = false;
    if (mob.climbing && target && mob.y >= target.y - 0.4) {
      mob.climbing = false;
    }
    return false; /* 通用追擊（含跳撲）或閒逛 */
  }

  function behaviorVillager(world, mob, player, dt, ctx, target) {
    var t = timeOfDay(world, ctx);
    var entities = ctxEntities(ctx, world);
    /* 逃離敵對生物，往門/家跑 */
    var threat = nearestPredator(world, mob, ctx);
    if (!threat && mob.anger > 0 && mob._fleeFrom) {
      threat = { x: mob._fleeFrom.x, y: mob._fleeFrom.y, z: mob._fleeFrom.z };
    }
    if (threat) {
      var door = mob._bedPos || mob.home;
      if (dist(mob.x, mob.y, mob.z, door.x, door.y, door.z) > 3) {
        setState(mob, 'flee');
        moveToTarget(world, mob, door.x, door.y, door.z, dt, 1.3, ctx, true);
      } else {
        behaviorFlee(world, mob, player, dt, ctx, threat);
      }
      if (rand(ctx) < dt * 0.6) emitSound(ctx, mob, 'idle');
      return true;
    }
    /* 幼年村民跟隨成年村民 */
    if (mob.baby) {
      var adult = nearestEntity(entities, mob, function (e) {
        return e.type === 'villager' && !e.baby;
      }, 18);
      if (adult && dist(mob.x, mob.y, mob.z, adult.x, adult.y, adult.z) > 3) {
        setState(mob, 'follow');
        moveToTarget(world, mob, adult.x, adult.y, adult.z, dt, 1.15, ctx,
          true);
        return true;
      }
    }
    /* 作息：夜晚睡覺、上午工作、下午閒逛/社交 */
    var schedule;
    if (t >= 12500 && t < 23500) schedule = 'sleep';
    else if (t >= 2000 && t < 9000) schedule = 'work';
    else if (t >= 9000 && t < 11000) schedule = 'social';
    else schedule = 'wander';
    if (mob._scheduleState !== schedule) {
      mob._scheduleState = schedule;
      mob.wanderTarget = null;
      mob.path = null;
      if (schedule === 'work' && mob.profession &&
          mob.profession !== 'nitwit' && mob.profession !== 'unemployed') {
        /* 補貨 */
        mob._restocked = (mob._restocked || 0) + 1;
        emit(ctx, mob, { type: 'villagerRestock',
          profession: mob.profession });
      }
    }
    if (schedule === 'sleep') {
      var bed = mob._bedPos || mob.home;
      if (dist(mob.x, mob.y, mob.z, bed.x, bed.y, bed.z) > 1.6) {
        setState(mob, 'wander');
        moveToTarget(world, mob, bed.x, bed.y, bed.z, dt, 0.95, ctx, true);
      } else {
        setState(mob, 'sleep');
        stopMoving(mob, dt);
        if (rand(ctx) < dt * 0.25) emitParticles(ctx, mob, 'zzz', 1, 0.2);
      }
      return true;
    }
    if (schedule === 'work' && mob._workPos) {
      if (dist(mob.x, mob.y, mob.z, mob._workPos.x, mob._workPos.y,
          mob._workPos.z) > 1.8) {
        setState(mob, 'wander');
        moveToTarget(world, mob, mob._workPos.x, mob._workPos.y,
          mob._workPos.z, dt, 0.85, ctx, true);
      } else {
        setState(mob, 'work');
        stopMoving(mob, dt);
        if (rand(ctx) < dt * 0.8) emitParticles(ctx, mob, 'work', 1, 0.3);
      }
      return true;
    }
    if (schedule === 'social') {
      var friend = nearestEntity(entities, mob, function (e) {
        return e.type === 'villager' && e !== mob;
      }, 16);
      if (friend) {
        var fd = dist(mob.x, mob.y, mob.z, friend.x, friend.y, friend.z);
        if (fd > 2.2) {
          setState(mob, 'wander');
          moveToTarget(world, mob, friend.x, friend.y, friend.z, dt, 0.8,
            ctx, true);
        } else {
          setState(mob, 'social');
          stopMoving(mob, dt);
          lookAt(mob, friend.x, eyeY(friend), friend.z, dt);
          if (rand(ctx) < dt * 0.5) emitSound(ctx, mob, 'idle');
          /* 交換 gossip */
          if (friend.gossip && mob.gossip && rand(ctx) < dt * 0.2) {
            for (var key in friend.gossip) {
              var mine = mob.gossip[key] || 0;
              mob.gossip[key] = clamp(Math.round(
                (mine + friend.gossip[key]) / 2), -100, 100);
            }
          }
        }
        return true;
      }
    }
    /* 看玩家（交易意圖） */
    if (playerAlive(player) &&
        dist(mob.x, mob.y, mob.z, player.x, player.y, player.z) < 4 &&
        heldItemOf(player) === 'emerald') {
      setState(mob, 'idle');
      stopMoving(mob, dt);
      lookAt(mob, player.x, eyeY(player), player.z, dt);
      return true;
    }
    return false;
  }

  function behaviorTrader(world, mob, player, dt, ctx, target) {
    mob.despawnTimer = (mob.despawnTimer || 48000) - dt * 20;
    if (mob.despawnTimer <= 0) {
      mob.dead = true;
      emit(ctx, mob, { type: 'despawn', reason: 'traderTimeout' });
      return true;
    }
    /* 夜晚喝隱形藥水 */
    if (!isDaytime(world, ctx) && !hasEffect(mob, 'invisibility') &&
        mob._drinkTimer <= 0) {
      mob._drinkTimer = 1.6;
      mob._drinkEffect = 'invisibility';
    }
    if (isDaytime(world, ctx) && hasEffect(mob, 'invisibility') &&
        mob._drinkTimer <= 0 && rand(ctx) < dt * 0.3) {
      delete mob.effects.invisibility;
      emit(ctx, mob, { type: 'traderVisible' });
    }
    if (mob._drinkTimer > 0) {
      mob._drinkTimer -= dt;
      stopMoving(mob, dt);
      if (mob._drinkTimer <= 0 && mob._drinkEffect) {
        applyEffect(mob, mob._drinkEffect, 600, 0, ctx);
        mob._drinkEffect = null;
      }
      return true;
    }
    var threat = nearestPredator(world, mob, ctx);
    if (threat) {
      behaviorFlee(world, mob, player, dt, ctx, threat);
      return true;
    }
    return false;
  }

  function behaviorGolem(world, mob, player, dt, ctx, target) {
    if (mob.type === 'snow_golem') {
      /* 留下雪跡 */
      if (mob.onGround && rand(ctx) < dt * 4) {
        var below = getBlock(world, mob.x, mob.y - 0.4, mob.z);
        var feet = getBlock(world, mob.x, mob.y + 0.1, mob.z);
        if (feet === BLOCK.air && isSolidBlockId(below) &&
            below !== BLOCK.lava) {
          emit(ctx, mob, { type: 'setBlock',
            x: Math.floor(mob.x), y: Math.floor(mob.y),
            z: Math.floor(mob.z), block: BLOCK.snow, reason: 'snowTrail' });
        }
      }
      if (target) {
        behaviorRanged(world, mob, target, dt, ctx, {
          minRange: 4, maxRange: 12, shootRange: 16,
          projectile: 'snowball', damage: target.type === 'blaze' ? 3 : 0,
          speed: 18, cooldown: 1.1
        });
        return true;
      }
      return false;
    }
    /* 鐵魔像：送花給村民 */
    if (!target && rand(ctx) < dt * 0.012) {
      var entities = ctxEntities(ctx, world);
      var villager = nearestEntity(entities, mob, function (e) {
        return e.type === 'villager' && e.baby;
      }, 10);
      if (villager) {
        setState(mob, 'offerFlower');
        lookAt(mob, villager.x, eyeY(villager), villager.z, dt);
        emit(ctx, mob, { type: 'offerFlower', villagerId: villager.id });
        stopMoving(mob, dt);
        return true;
      }
    }
    return false; /* 通用追擊（獵物清單） */
  }

  function behaviorWolfCat(world, mob, player, dt, ctx, target) {
    if (mob.inWater && mob.onGround && rand(ctx) < dt * 0.4) {
      emitParticles(ctx, mob, 'splash', 10, 0.4);
    }
    if (mob.type === 'cat' && mob.tamed && playerAlive(player) &&
        player.sleeping && mob._giftTimer > 0) {
      mob._giftTimer -= dt;
      if (mob._giftTimer <= 0) {
        mob._giftTimer = randRange(resolveRng(ctx.rng), 600, 1200);
        var gifts = ['rabbit_hide', 'string', 'feather', 'chicken',
          'phantom_membrane'];
        emit(ctx, mob, { type: 'catGift',
          item: pick(resolveRng(ctx.rng), gifts) });
      }
    }
    if (target) return false;
    if (behaviorFollowOwner(world, mob, player, dt, ctx)) return true;
    if (mob.tamed && mob.sitting) {
      setState(mob, 'sit');
      stopMoving(mob, dt);
      return true;
    }
    return false;
  }

  function behaviorFox(world, mob, player, dt, ctx, target) {
    var day = isDaytime(world, ctx);
    if (day && !target && mob.anger <= 0) {
      /* 白天睡覺（樹蔭下） */
      var light = lightAt(world, mob.x, mob.y + 1, mob.z, ctx);
      if (light.effective < 13 || rand(ctx) < 0.5) {
        setState(mob, 'sleep');
        stopMoving(mob, dt);
        if (rand(ctx) < dt * 0.2) emitParticles(ctx, mob, 'zzz', 1, 0.2);
        return true;
      }
    }
    /* 叼走掉落物 */
    if (ctx && Array.isArray(ctx.droppedItems) && !mob.heldItem) {
      for (var i = 0; i < ctx.droppedItems.length; i++) {
        var item = ctx.droppedItems[i];
        if (!item || item.dead) continue;
        if (dist(mob.x, mob.y, mob.z, item.x, item.y, item.z) < 6) {
          setState(mob, 'wander');
          moveToTarget(world, mob, item.x, item.y, item.z, dt, 1.1, ctx,
            true);
          if (dist(mob.x, mob.y, mob.z, item.x, item.y, item.z) < 0.8) {
            mob.heldItem = item.id || item.item;
            item.dead = true;
            emit(ctx, mob, { type: 'foxSteal', item: mob.heldItem });
          }
          return true;
        }
      }
    }
    return false;
  }

  function behaviorBee(world, mob, player, dt, ctx, target) {
    mob.hoverBob = true;
    if (target && !mob.hasStung) {
      setState(mob, 'chase');
      var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
      steerTowards(world, mob, target.x, centerY(target), target.z, dt, 1.25,
        ctx);
      lookAt(mob, target.x, centerY(target), target.z, dt);
      if (distance < 1.3) meleeAttack(world, mob, target, dt, ctx);
      return true;
    }
    if (mob.hasStung) {
      /* 螫後無攻擊性，緩慢飛回蜂巢 */
      if (mob.hivePos) {
        steerTowards(world, mob, mob.hivePos.x, mob.hivePos.y,
          mob.hivePos.z, dt, 0.7, ctx);
        setState(mob, 'wander');
        return true;
      }
      return false;
    }
    /* 採蜜：找花 -> 停留 -> 回巢 */
    if (!mob.hasNectar) {
      if (!mob._pollinateTarget || rand(ctx) < dt * 0.08) {
        mob._pollinateTarget = findFlowerNear(world, mob, 14);
      }
      var flower = mob._pollinateTarget;
      if (flower) {
        var fd = dist(mob.x, mob.y, mob.z, flower.x, flower.y, flower.z);
        steerTowards(world, mob, flower.x, flower.y + 0.7, flower.z, dt,
          fd > 3 ? 1 : 0.45, ctx);
        setState(mob, 'pollinate');
        if (fd < 1.1) {
          mob._pollinateTime = (mob._pollinateTime || 0) + dt;
          emitParticles(ctx, mob, 'pollen', 2, 0.3);
          if (mob._pollinateTime > 2.2) {
            mob.hasNectar = true;
            mob._pollinateTime = 0;
            mob._pollinateTarget = null;
            emit(ctx, mob, { type: 'beePollinated' });
          }
        }
        return true;
      }
      return false;
    }
    /* 有花蜜：回巢交蜜 */
    if (mob.hivePos) {
      var hd = dist(mob.x, mob.y, mob.z,
        mob.hivePos.x, mob.hivePos.y, mob.hivePos.z);
      steerTowards(world, mob, mob.hivePos.x, mob.hivePos.y, mob.hivePos.z,
        dt, 1.05, ctx);
      setState(mob, 'wander');
      if (hd < 1.4) {
        mob.hasNectar = false;
        emit(ctx, mob, { type: 'beeDeliverHoney',
          x: mob.hivePos.x, y: mob.hivePos.y, z: mob.hivePos.z });
        mob._hiveRest = randRange(resolveRng(ctx.rng), 20, 60);
      }
      return true;
    }
    /* 沒巢：找蜂巢方塊 */
    var hive = findBlockNear(world, mob,
      [BLOCK.beehive, BLOCK.bee_nest], 20);
    if (hive) mob.hivePos = hive;
    return false;
  }

  function findFlowerNear(world, mob, radius) {
    var best = null;
    var bestD = Infinity;
    var cx = Math.floor(mob.x);
    var cy = Math.floor(mob.y);
    var cz = Math.floor(mob.z);
    for (var dx = -radius; dx <= radius; dx += 2) {
      for (var dz = -radius; dz <= radius; dz += 2) {
        for (var dy = -4; dy <= 4; dy += 2) {
          var id = getBlock(world, cx + dx, cy + dy, cz + dz);
          if (id === BLOCK.flower) {
            var d = dx * dx + dy * dy + dz * dz;
            if (d < bestD) {
              bestD = d;
              best = { x: cx + dx + 0.5, y: cy + dy, z: cz + dz + 0.5 };
            }
          }
        }
      }
    }
    return best;
  }

  function findBlockNear(world, mob, ids, radius) {
    var cx = Math.floor(mob.x);
    var cy = Math.floor(mob.y);
    var cz = Math.floor(mob.z);
    for (var r = 1; r <= radius; r += 2) {
      for (var dx = -r; dx <= r; dx += 2) {
        for (var dz = -r; dz <= r; dz += 2) {
          for (var dy = -4; dy <= 4; dy++) {
            var id = getBlock(world, cx + dx, cy + dy, cz + dz);
            if (ids.indexOf(id) !== -1) {
              return { x: cx + dx + 0.5, y: cy + dy, z: cz + dz + 0.5 };
            }
          }
        }
      }
    }
    return null;
  }

  function behaviorTurtle(world, mob, player, dt, ctx, target) {
    if (mob.hasEgg) {
      /* 回出生海灘產卵 */
      var home = mob.homeBeach || mob.home;
      var hd = distXZ(mob.x, mob.z, home.x, home.z);
      if (hd > 2) {
        setState(mob, 'wander');
        moveToTarget(world, mob, home.x, mob.y, home.z, dt, 1.05, ctx,
          !mob.inWater);
        return true;
      }
      var below = getBlock(world, mob.x, mob.y - 0.4, mob.z);
      if (below === BLOCK.sand && mob.onGround) {
        mob._layTimer = (mob._layTimer || 0) + dt;
        stopMoving(mob, dt);
        setState(mob, 'layEgg');
        if (mob._layTimer > 3) {
          mob._layTimer = 0;
          mob.hasEgg = false;
          var eggCount = randInt(resolveRng(ctx.rng), 1, 4);
          emit(ctx, mob, { type: 'setBlock',
            x: Math.floor(mob.x), y: Math.floor(mob.y),
            z: Math.floor(mob.z), block: BLOCK.turtle_egg,
            count: eggCount, reason: 'turtleLay' });
          emit(ctx, mob, { type: 'turtleLayEggs', count: eggCount });
        }
        return true;
      }
    }
    if (mob.baby) {
      /* 幼龜往水裡跑 */
      var water = findBlockNear(world, mob, [BLOCK.water], 16);
      if (water && !mob.inWater) {
        setState(mob, 'wander');
        moveToTarget(world, mob, water.x, water.y, water.z, dt, 1.2, ctx,
          true);
        return true;
      }
    }
    if (mob.inWater) {
      if (!mob.wanderTarget || rand(ctx) < dt * 0.06) {
        mob.wanderTarget = pickWanderTarget(world, mob, ctx, 16);
      }
      if (mob.wanderTarget) {
        steerTowards(world, mob, mob.wanderTarget.x,
          mob.wanderTarget.y, mob.wanderTarget.z, dt, 0.95, ctx);
        setState(mob, 'wander');
        if (dist(mob.x, mob.y, mob.z, mob.wanderTarget.x,
            mob.wanderTarget.y, mob.wanderTarget.z) < 1.2) {
          mob.wanderTarget = null;
        }
        return true;
      }
    }
    return false;
  }

  function behaviorFish(world, mob, player, dt, ctx, target) {
    mob._inkCooldown = Math.max(0, mob._inkCooldown - dt);
    if (!mob.inWater) return false; /* 擱淺撲騰由環境處理 */
    /* 逃離快速接近的玩家 */
    if (playerAlive(player)) {
      var pd = dist(mob.x, mob.y, mob.z, player.x, player.y, player.z);
      var playerSpeed = Math.sqrt((player.vx || 0) * (player.vx || 0) +
        (player.vz || 0) * (player.vz || 0));
      if (pd < 4 && playerSpeed > 2.2) {
        behaviorFlee(world, mob, player, dt, ctx, player);
        return true;
      }
      if (mob.type === 'squid' && pd < 3 && mob._inkCooldown <= 0 &&
          rand(ctx) < dt * 0.8) {
        squidInkEscape(world, mob, ctx);
        return true;
      }
    }
    if (mob.type === 'squid') {
      /* 魷魚緩慢漂移、偶爾噴射 */
      if (!mob.wanderTarget || rand(ctx) < dt * 0.05) {
        mob.wanderTarget = pickWanderTarget(world, mob, ctx, 12);
      }
      if (mob.wanderTarget) {
        steerTowards(world, mob, mob.wanderTarget.x, mob.wanderTarget.y,
          mob.wanderTarget.z, dt, 0.55, ctx);
        setState(mob, 'wander');
        if (dist(mob.x, mob.y, mob.z, mob.wanderTarget.x,
            mob.wanderTarget.y, mob.wanderTarget.z) < 1.4) {
          mob.wanderTarget = null;
        }
        return true;
      }
      return false;
    }
    /* 魚群：朝同類重心 + 個人偏移 + 領隊方向 */
    var entities = ctxEntities(ctx, world);
    var cx = 0;
    var cy = 0;
    var cz = 0;
    var count = 0;
    var leader = null;
    for (var i = 0; i < entities.length; i++) {
      var other = entities[i];
      if (!other || other === mob || other.dead) continue;
      if (other.type !== mob.type) continue;
      var d = dist(mob.x, mob.y, mob.z, other.x, other.y, other.z);
      if (d > 12) continue;
      cx += other.x; cy += other.y; cz += other.z;
      count++;
      if (!leader || other.id < leader.id) leader = other;
    }
    if (!mob.wanderTarget || rand(ctx) < dt * 0.04) {
      mob.wanderTarget = pickWanderTarget(world, mob, ctx, 18);
    }
    var goal = mob.wanderTarget;
    if (count > 0 && goal) {
      cx /= count; cy /= count; cz /= count;
      var isLeader = !leader || mob.id < leader.id;
      if (!isLeader) {
        goal = {
          x: lerp(goal.x, cx + mob._schoolOffset.x, 0.72),
          y: lerp(goal.y, cy + mob._schoolOffset.y, 0.72),
          z: lerp(goal.z, cz + mob._schoolOffset.z, 0.72)
        };
      }
    }
    if (goal) {
      steerTowards(world, mob, goal.x, goal.y, goal.z, dt, 0.95, ctx);
      setState(mob, 'wander');
      if (mob.wanderTarget &&
          dist(mob.x, mob.y, mob.z, mob.wanderTarget.x,
            mob.wanderTarget.y, mob.wanderTarget.z) < 1.6) {
        mob.wanderTarget = null;
      }
      return true;
    }
    return false;
  }

  function behaviorRideable(world, mob, player, dt, ctx, target) {
    var rider = null;
    if (playerAlive(player) &&
        (mob.riderId === 'player' || mob.riderId === player.id ||
         player.vehicleId === mob.id || player.ridingId === mob.id)) {
      rider = player;
    }
    if (!rider) return false;
    setState(mob, 'ridden');
    var input = (ctx && ctx.input) || rider.input || {};
    var forward = num(input.forward, 0);
    var strafe = num(input.strafe, 0);
    var controllable = mob.tamed || mob.type === 'llama' ||
      (mob.type === 'pig' && mob.saddle &&
        heldItemOf(rider) === 'carrot_on_a_stick');
    if (!controllable) {
      /* 未馴服：亂走並可能甩下騎手 */
      if (rand(ctx) < dt * 0.22) {
        emit(ctx, mob, { type: 'buckRider' });
        mob.riderId = null;
        if (rider.vehicleId === mob.id) rider.vehicleId = null;
        mob.vy = 6;
        mob.onGround = false;
      }
      behaviorWander(world, mob, player, dt, ctx, 0.8);
      return true;
    }
    var yaw = isNum(rider.yaw) ? rider.yaw : mob.yaw;
    mob.yaw = turnTowards(mob.yaw || 0, yaw, 6 * dt);
    var speedMul = mob.type === 'pig' ? 0.55 : 1.05;
    if (input.sprint) speedMul *= 1.35;
    var dirX = Math.sin(mob.yaw) * forward + Math.cos(mob.yaw) * strafe;
    var dirZ = Math.cos(mob.yaw) * forward - Math.sin(mob.yaw) * strafe;
    var len = Math.sqrt(dirX * dirX + dirZ * dirZ);
    if (len > 0.05) {
      steerTowards(world, mob, mob.x + dirX * 8, mob.y, mob.z + dirZ * 8,
        dt, speedMul * Math.min(1, len), ctx);
    } else {
      stopMoving(mob, dt);
    }
    /* 跳躍蓄力 */
    if (input.jump && mob.onGround) {
      mob._jumpCharge = clamp((mob._jumpCharge || 0) + dt * 1.6, 0, 1);
    } else if (mob._jumpCharge > 0 && mob.onGround) {
      var strength = mob.jumpStrength || 0.6;
      mob.vy = (5.5 + strength * 7.5) * (0.45 + mob._jumpCharge * 0.55);
      mob.onGround = false;
      mob._jumpCharge = 0;
      emit(ctx, mob, { type: 'mountJump', strength: strength });
    } else {
      mob._jumpCharge = 0;
    }
    /* 騎手位置同步事件（renderer/player 模組用） */
    emit(ctx, mob, { type: 'riderPosition',
      x: mob.x, y: mob.y + mob.height * 0.92, z: mob.z, yaw: mob.yaw });
    return true;
  }

  function behaviorLlama(world, mob, player, dt, ctx, target) {
    mob._spitCooldown = Math.max(0, mob._spitCooldown - dt);
    if (target && mob._spitCooldown <= 0) {
      var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
      if (distance <= 12 && canSee(world, mob, target, ctx)) {
        spawnProjectile(world, mob, target, 'llama_spit', 16, 1, ctx,
          { spread: 0.02 });
        mob._spitCooldown = randRange(resolveRng(ctx.rng), 1.8, 3);
        setState(mob, 'attack');
        lookAt(mob, target.x, eyeY(target), target.z, dt);
        return true;
      }
    }
    if (target) return false;
    /* 商隊：跟隨流浪商人或領頭駱馬 */
    var entities = ctxEntities(ctx, world);
    var leader = nearestEntity(entities, mob, function (e) {
      return e.type === 'wandering_trader' ||
        (e.type === 'llama' && e.id < mob.id && e._caravanLeader);
    }, 20);
    if (!leader) {
      leader = nearestEntity(entities, mob, function (e) {
        return e.type === 'wandering_trader';
      }, 24);
    }
    if (leader) {
      var ld = dist(mob.x, mob.y, mob.z, leader.x, leader.y, leader.z);
      if (ld > 3) {
        setState(mob, 'follow');
        moveToTarget(world, mob, leader.x, leader.y, leader.z, dt, 1.05,
          ctx, true);
        return true;
      }
    }
    return false;
  }

  function behaviorPiglin(world, mob, player, dt, ctx, target) {
    /* 欣賞金錠：玩家丟金/手持金時停下 */
    if (playerAlive(player) && heldItemOf(player) === 'gold_ingot' &&
        dist(mob.x, mob.y, mob.z, player.x, player.y, player.z) < 8 &&
        mob.anger <= 0) {
      setState(mob, 'admire');
      stopMoving(mob, dt);
      lookAt(mob, player.x, eyeY(player), player.z, dt);
      return true;
    }
    if (target) {
      if (mob.equipment && mob.equipment.mainHand === 'crossbow') {
        behaviorRanged(world, mob, target, dt, ctx, {
          minRange: 5, maxRange: 13, shootRange: 16, cooldown: 2.4
        });
        return true;
      }
      return false;
    }
    /* 逃離靈魂火/凋零骷髏（以方塊近似） */
    var soul = findBlockNear(world, mob, [BLOCK.soul_sand], 6);
    if (soul && rand(ctx) < dt * 0.5) {
      behaviorFlee(world, mob, player, dt, ctx, soul);
      return true;
    }
    return false;
  }

  function behaviorEvoker(world, mob, player, dt, ctx, target) {
    mob._summonCooldown = Math.max(0, mob._summonCooldown - dt);
    mob._fangCooldown = Math.max(0, mob._fangCooldown - dt);
    if (!target) return false;
    var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
    lookAt(mob, target.x, eyeY(target), target.z, dt);
    if (distance < 12 && mob._fangCooldown <= 0 &&
        canSee(world, mob, target, ctx)) {
      /* 喚魔者尖牙：沿直線一排地刺 */
      mob._fangCooldown = randRange(resolveRng(ctx.rng), 3.5, 5.5);
      setState(mob, 'attack');
      var fangs = [];
      var dx = target.x - mob.x;
      var dz = target.z - mob.z;
      var len = Math.sqrt(dx * dx + dz * dz) || 1;
      for (var i = 1; i <= 8; i++) {
        var fx = mob.x + (dx / len) * i * 1.1;
        var fz = mob.z + (dz / len) * i * 1.1;
        var fy = groundY(world, fx, mob.y + 2, fz, 8);
        fangs.push({ x: fx, y: fy === null ? mob.y : fy, z: fz,
          delay: i * 0.09 });
      }
      emit(ctx, mob, { type: 'evokerFangs', fangs: fangs, damage: 6 });
      if (distance < 9) {
        damageTarget(world, mob, target, 6, 'magic', ctx);
      }
      stopMoving(mob, dt);
      return true;
    }
    if (mob._summonCooldown <= 0 && distance < 16) {
      mob._summonCooldown = randRange(resolveRng(ctx.rng), 12, 20);
      setState(mob, 'attack');
      emit(ctx, mob, { type: 'summonVex', count: 3,
        x: mob.x, y: mob.y + 1, z: mob.z });
      stopMoving(mob, dt);
      return true;
    }
    behaviorRanged(world, mob, target, dt, ctx, {
      minRange: 7, maxRange: 13, shootRange: 0, cooldown: 999
    });
    mob.shootCooldownTimer = Math.max(mob.shootCooldownTimer, 0.5);
    return true;
  }

  function behaviorRavager(world, mob, player, dt, ctx, target) {
    mob._roarCooldown = Math.max(0, mob._roarCooldown - dt);
    if (!target) return false;
    var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
    if (mob._chargeTimer > 0) {
      mob._chargeTimer -= dt;
      setState(mob, 'charge');
      steerTowards(world, mob, target.x, target.y, target.z, dt, 1.55, ctx);
      if (distance < 2.6) {
        meleeAttack(world, mob, target, dt, ctx);
        mob._chargeTimer = 0;
      }
      /* 衝撞破壞農作物/樹葉（事件） */
      var feet = blockAtEntity(world, mob, 0.4);
      if (feet === BLOCK.wheat_crop || feet === BLOCK.leaves ||
          feet === BLOCK.flower) {
        emit(ctx, mob, { type: 'setBlock',
          x: Math.floor(mob.x), y: Math.floor(mob.y + 0.4),
          z: Math.floor(mob.z), block: BLOCK.air, reason: 'ravagerTrample' });
      }
      return true;
    }
    if (distance > 6 && distance < 18 && mob._roarCooldown <= 0 &&
        canSee(world, mob, target, ctx)) {
      mob._roarCooldown = randRange(resolveRng(ctx.rng), 6, 10);
      mob._chargeTimer = 2.2;
      emit(ctx, mob, { type: 'sound', sound: 'entity.ravager.roar',
        x: mob.x, y: mob.y, z: mob.z, volume: 1, pitch: 1 });
      emit(ctx, mob, { type: 'ravagerRoar', radius: 6 });
      /* 咆哮擊退周圍生物 */
      var entities = ctxEntities(ctx, world);
      for (var i = 0; i < entities.length; i++) {
        var other = entities[i];
        if (!other || other === mob || other.dead || other.kind !== 'mob') {
          continue;
        }
        var od = dist(mob.x, mob.y, mob.z, other.x, other.y, other.z);
        if (od < 6 && od > 0.01) {
          other.vx += ((other.x - mob.x) / od) * 9;
          other.vz += ((other.z - mob.z) / od) * 9;
          other.vy = Math.max(other.vy, 4);
        }
      }
      return true;
    }
    return false;
  }

  function behaviorDrowned(world, mob, player, dt, ctx, target) {
    if (target && mob.equipment && mob.equipment.mainHand === 'trident' &&
        mob.inWater) {
      var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
      if (distance > 4 && distance < 18 && mob.shootCooldownTimer <= 0 &&
          canSee(world, mob, target, ctx)) {
        spawnProjectile(world, mob, target, 'trident', 20, 8, ctx,
          { spread: 0.015 });
        mob.shootCooldownTimer = randRange(resolveRng(ctx.rng), 2.2, 3.4);
        setState(mob, 'attack');
      }
    }
    if (target) return false;
    /* 白天待在水裡，夜晚上岸 */
    if (isDaytime(world, ctx) && !mob.inWater) {
      var water = findBlockNear(world, mob, [BLOCK.water], 18);
      if (water) {
        setState(mob, 'wander');
        moveToTarget(world, mob, water.x, water.y, water.z, dt, 1, ctx, true);
        return true;
      }
    }
    return false;
  }

  function behaviorSheepCowPig(world, mob, player, dt, ctx, target) {
    if (mob.type === 'sheep') {
      mob._grazeTimer -= dt;
      if (mob._grazing > 0) {
        mob._grazing -= dt;
        setState(mob, 'graze');
        stopMoving(mob, dt);
        if (mob._grazing <= 0) {
          var below = getBlock(world, mob.x, mob.y - 0.4, mob.z);
          if (below === BLOCK.grass) {
            emit(ctx, mob, { type: 'setBlock',
              x: Math.floor(mob.x), y: Math.floor(mob.y - 0.4),
              z: Math.floor(mob.z), block: BLOCK.dirt, reason: 'sheepGraze' });
            if (world && typeof world.setBlock === 'function') {
              try {
                world.setBlock(Math.floor(mob.x), Math.floor(mob.y - 0.4),
                  Math.floor(mob.z), BLOCK.dirt);
              } catch (err) {}
            }
            if (mob.sheared) {
              mob.sheared = false;
              emit(ctx, mob, { type: 'woolRegrown' });
            }
          }
          mob._grazeTimer = randRange(resolveRng(ctx.rng), 6, 16);
        }
        return true;
      }
      if (mob._grazeTimer <= 0 && mob.onGround &&
          getBlock(world, mob.x, mob.y - 0.4, mob.z) === BLOCK.grass) {
        mob._grazing = 1.8;
        return true;
      }
    }
    if (mob.type === 'pig' || mob.type === 'horse' ||
        mob.type === 'donkey') {
      if (behaviorRideable(world, mob, player, dt, ctx, target)) return true;
    }
    return false;
  }

  function behaviorChickenRabbit(world, mob, player, dt, ctx, target) {
    if (mob.type === 'rabbit' && !target) {
      /* 兔子跳躍移動 */
      mob._hopTimer -= dt;
      if (mob.onGround && mob._hopTimer <= 0 && mob.wanderTarget) {
        faceTowards(mob, mob.wanderTarget.x, mob.wanderTarget.z, dt, 9);
        mob.vy = 5.6;
        mob.onGround = false;
        mob.vx = Math.sin(mob.yaw) * 2.6;
        mob.vz = Math.cos(mob.yaw) * 2.6;
        mob._hopTimer = randRange(resolveRng(ctx.rng), 0.5, 1.1);
      }
    }
    return false;
  }

  function behaviorPolarBear(world, mob, player, dt, ctx, target) {
    if (target) {
      var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
      mob.standing = distance < 5;
      if (mob.standing && rand(ctx) < dt * 0.5) {
        emit(ctx, mob, { type: 'sound', sound: 'entity.polar_bear.warning',
          x: mob.x, y: mob.y, z: mob.z, volume: 1, pitch: 1 });
      }
      return false;
    }
    mob.standing = false;
    return false;
  }

  /* ================================================================
   * 20. Boss-lite：終界龍 / 凋零怪 / 監守者
   * ================================================================ */

  function bossBar(mob) {
    var d = mobDef(mob.type);
    if (!d || !d.flags.boss) return null;
    return {
      id: mob.id,
      type: mob.type,
      title: mob.nameTag || d.zh,
      health: Math.max(0, mob.health),
      maxHealth: mob.maxHealth,
      fraction: clamp(mob.health / Math.max(1, mob.maxHealth), 0, 1),
      color: mob.type === 'ender_dragon' ? 'purple'
        : mob.type === 'wither' ? 'purple' : 'blue',
      phase: mob._bossPhase || null,
      crackStage: mob.type === 'iron_golem'
        ? clamp(Math.floor((1 - mob.health / mob.maxHealth) * 4), 0, 3)
        : null
    };
  }
  V.bossBar = bossBar;

  function behaviorDragon(world, mob, player, dt, ctx, target) {
    var center = mob.home || { x: 0, y: 80, z: 0 };
    mob._bossTimer -= dt;
    mob._jawOpen = mob._bossPhase === 'breath' || mob._bossPhase === 'charge';
    /* 終界水晶治療 */
    var crystals = ctx && isNum(ctx.endCrystals) ? ctx.endCrystals : 0;
    if (crystals > 0 && mob.health < mob.maxHealth) {
      mob._crystalHealTimer = (mob._crystalHealTimer || 0) + dt;
      if (mob._crystalHealTimer > 0.5) {
        mob._crystalHealTimer = 0;
        healMob(mob, 1, ctx);
        emit(ctx, mob, { type: 'dragonCrystalBeam', crystals: crystals });
      }
    }
    if (mob._bossPhase === 'circle') {
      setState(mob, 'circle');
      mob._circleAngle += dt * 0.32;
      var radius = 42;
      var cx = center.x + Math.cos(mob._circleAngle) * radius;
      var cz = center.z + Math.sin(mob._circleAngle) * radius;
      var cy = center.y + 26 + Math.sin(mob.age * 0.4) * 4;
      steerTowards(world, mob, cx, cy, cz, dt, 1, ctx);
      if (mob._bossTimer <= 0) {
        var roll = rand(ctx);
        if (target && roll < 0.45) {
          mob._bossPhase = 'charge';
          mob._bossTimer = 5;
        } else if (roll < 0.75) {
          mob._bossPhase = 'perch';
          mob._bossTimer = randRange(resolveRng(ctx.rng), 6, 11);
        } else {
          mob._bossTimer = randRange(resolveRng(ctx.rng), 4, 8);
        }
      }
      return true;
    }
    if (mob._bossPhase === 'charge') {
      setState(mob, 'charge');
      if (!target) {
        mob._bossPhase = 'circle';
        mob._bossTimer = 3;
        return true;
      }
      steerTowards(world, mob, target.x, centerY(target), target.z, dt,
        1.35, ctx);
      lookAt(mob, target.x, centerY(target), target.z, dt);
      var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
      if (distance < 5) {
        var difficulty = difficultyOf(world, ctx);
        damageTarget(world, mob, target,
          mobDamage(mob, difficulty), 'melee', ctx);
        /* 擊飛 */
        if (target.vx !== undefined) {
          var dx = target.x - mob.x;
          var dz = target.z - mob.z;
          var len = Math.sqrt(dx * dx + dz * dz) || 1;
          target.vx += (dx / len) * 13;
          target.vz += (dz / len) * 13;
          target.vy = Math.max(target.vy || 0, 6);
        }
        mob._bossPhase = 'circle';
        mob._bossTimer = randRange(resolveRng(ctx.rng), 3, 6);
      } else if (mob._bossTimer <= 0 || mob.hitWall) {
        /* 撞牆破壞方塊（事件） */
        if (mob.hitWall) {
          emit(ctx, mob, { type: 'dragonBreakBlocks',
            x: mob.x, y: mob.y, z: mob.z, radius: 3 });
        }
        mob._bossPhase = 'circle';
        mob._bossTimer = randRange(resolveRng(ctx.rng), 3, 6);
      }
      return true;
    }
    if (mob._bossPhase === 'perch') {
      setState(mob, 'perch');
      var perchY = center.y + 4;
      var pd = dist(mob.x, mob.y, mob.z, center.x, perchY, center.z);
      if (pd > 3) {
        steerTowards(world, mob, center.x, perchY, center.z, dt, 0.8, ctx);
      } else {
        stopMoving(mob, dt);
        mob.vy = lerp(mob.vy, 0, clamp(8 * dt, 0, 1));
        if (target) lookAt(mob, target.x, eyeY(target), target.z, dt);
        /* 棲息時噴龍息 */
        if (target && rand(ctx) < dt * 0.55) {
          mob._bossPhase = 'breath';
          mob._bossTimer = 3.2;
          emit(ctx, mob, { type: 'sound',
            sound: 'entity.ender_dragon.shoot',
            x: mob.x, y: mob.y, z: mob.z, volume: 1, pitch: 1 });
        }
      }
      if (mob._bossTimer <= 0 && mob._bossPhase === 'perch') {
        mob._bossPhase = 'circle';
        mob._bossTimer = randRange(resolveRng(ctx.rng), 5, 9);
        emit(ctx, mob, { type: 'dragonTakeoff' });
      }
      return true;
    }
    if (mob._bossPhase === 'breath') {
      setState(mob, 'breath');
      stopMoving(mob, dt);
      if (target) {
        lookAt(mob, target.x, centerY(target), target.z, dt);
        emit(ctx, mob, { type: 'dragonBreath',
          x: mob.x + Math.sin(mob.yaw) * 4, y: mob.y + 1.4,
          z: mob.z + Math.cos(mob.yaw) * 4,
          dirX: Math.sin(mob.yaw), dirZ: Math.cos(mob.yaw),
          radius: 4, damagePerSecond: 3 });
        var bd = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
        if (bd < 13 && canSee(world, mob, target, ctx)) {
          mob._breathDamageTimer = (mob._breathDamageTimer || 0) + dt;
          if (mob._breathDamageTimer >= 0.5) {
            mob._breathDamageTimer = 0;
            damageTarget(world, mob, target, 3, 'magic', ctx);
          }
        }
        if (rand(ctx) < dt * 10) emitParticles(ctx, mob, 'dragon_breath', 4, 1);
      }
      if (mob._bossTimer <= 0) {
        mob._bossPhase = 'perch';
        mob._bossTimer = randRange(resolveRng(ctx.rng), 3, 6);
      }
      return true;
    }
    mob._bossPhase = 'circle';
    return true;
  }

  function behaviorWither(world, mob, player, dt, ctx, target) {
    mob.hoverBob = true;
    var halfHealth = mob.health <= mob.maxHealth / 2;
    mob._bossPhase = halfHealth ? 'armored' : 'normal';
    if (!target) {
      var surf = surfaceY(world, mob.home.x, mob.home.z);
      var homeY = (surf === null ? mob.home.y : surf) + 8;
      steerTowards(world, mob, mob.home.x, homeY, mob.home.z, dt, 0.55, ctx);
      setState(mob, 'wander');
      return true;
    }
    setState(mob, 'chase');
    var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
    lookAt(mob, target.x, eyeY(target), target.z, dt);
    var desiredY = target.y + (halfHealth ? 3.2 : 5);
    if (distance < 9 && !halfHealth) {
      var dx = mob.x - target.x;
      var dz = mob.z - target.z;
      var len = Math.sqrt(dx * dx + dz * dz) || 1;
      steerTowards(world, mob, mob.x + (dx / len) * 8, desiredY,
        mob.z + (dz / len) * 8, dt, 0.9, ctx);
    } else if (distance > 20 || halfHealth) {
      steerTowards(world, mob, target.x, desiredY, target.z, dt,
        halfHealth ? 1.15 : 1, ctx);
    } else {
      steerTowards(world, mob, mob.x, desiredY, mob.z, dt, 0.4, ctx);
    }
    if (halfHealth && distance < 3.2) {
      meleeAttack(world, mob, target, dt, ctx);
      if (target.effects !== undefined && target.kind === 'mob') {
        applyEffect(target, 'wither', 10, 1, ctx);
      }
    }
    mob._burstTimer -= dt;
    if (mob.shootCooldownTimer <= 0 && distance <= 36 &&
        canSee(world, mob, target, ctx)) {
      mob._burstLeft = halfHealth ? 5 : 3;
      mob._burstTimer = 0;
      mob.shootCooldownTimer = randRange(resolveRng(ctx.rng), 2.8, 4.2);
    }
    if (mob._burstLeft > 0 && mob._burstTimer <= 0) {
      mob._burstLeft--;
      mob._burstTimer = 0.32;
      var blue = rand(ctx) < 0.12;
      spawnProjectile(world, mob, target, 'wither_skull', 19, 8, ctx, {
        explosive: true, blastPower: blue ? 1.6 : 1,
        effect: { id: 'wither', duration: 10, amp: 1 },
        spread: 0.025
      });
      emit(ctx, mob, { type: 'witherSkull', blue: blue });
      setState(mob, 'attack');
    }
    /* 破壞接觸方塊（事件） */
    if (mob.hitWall && rand(ctx) < dt * 2) {
      emit(ctx, mob, { type: 'witherBreakBlocks',
        x: mob.x, y: mob.y, z: mob.z, radius: 2 });
    }
    return true;
  }

  function behaviorWarden(world, mob, player, dt, ctx, target) {
    mob._sonicCooldown = Math.max(0, mob._sonicCooldown - dt);
    mob._darknessTimer -= dt;
    mob._sniffTimer -= dt;
    /* 黑暗脈衝 */
    if (mob._darknessTimer <= 0) {
      mob._darknessTimer = 6;
      emit(ctx, mob, { type: 'darknessPulse', x: mob.x, y: mob.y,
        z: mob.z, radius: 20, duration: 5 });
      if (playerAlive(player) &&
          dist(mob.x, mob.y, mob.z, player.x, player.y, player.z) < 20) {
        emit(ctx, mob, { type: 'playerEffect', effect: 'darkness',
          duration: 5, amp: 0 });
      }
    }
    /* 嗅探：感知附近生物氣味 */
    if (mob._sniffTimer <= 0) {
      mob._sniffTimer = randRange(resolveRng(ctx.rng), 3, 6);
      emit(ctx, mob, { type: 'sound', sound: 'entity.warden.sniff',
        x: mob.x, y: mob.y, z: mob.z, volume: 1, pitch: 1 });
      emitParticles(ctx, mob, 'sculk', 6, 0.5);
      if (!target && playerAlive(player)) {
        var pd = dist(mob.x, mob.y, mob.z, player.x, player.y, player.z);
        if (pd < 16) {
          mob.anger = Math.min(150, mob.anger + 12);
          mob._lastKnownPos = { x: player.x, y: player.y, z: player.z };
        }
      }
    }
    /* 震動感知：玩家移動/動作累積怒氣 */
    if (playerAlive(player) && playerTargetable(player, mob)) {
      var playerSpeed = Math.sqrt((player.vx || 0) * (player.vx || 0) +
        (player.vz || 0) * (player.vz || 0));
      var pDist = dist(mob.x, mob.y, mob.z, player.x, player.y, player.z);
      if (pDist < 24 && playerSpeed > 1.2 && !player.sneaking) {
        mob.anger = Math.min(150, mob.anger + dt * 14);
        mob._lastKnownPos = { x: player.x, y: player.y, z: player.z };
        if (mob.anger > 80 && !target) {
          mob.target = player;
          target = player;
        }
      }
      if (ctx && Array.isArray(ctx.vibrations)) {
        for (var v = 0; v < ctx.vibrations.length; v++) {
          var vib = ctx.vibrations[v];
          if (vib && dist(mob.x, mob.y, mob.z, vib.x, vib.y, vib.z) < 16) {
            mob.anger = Math.min(150, mob.anger + (vib.strength || 10));
            mob._lastKnownPos = { x: vib.x, y: vib.y, z: vib.z };
          }
        }
      }
    }
    if (!target) {
      if (mob._lastKnownPos &&
          dist(mob.x, mob.y, mob.z, mob._lastKnownPos.x,
            mob._lastKnownPos.y, mob._lastKnownPos.z) > 2) {
        setState(mob, 'chase');
        moveToTarget(world, mob, mob._lastKnownPos.x, mob._lastKnownPos.y,
          mob._lastKnownPos.z, dt, 0.85, ctx, true);
        return true;
      }
      return false;
    }
    var distance = dist(mob.x, mob.y, mob.z, target.x, target.y, target.z);
    /* 音波攻擊：穿牆、遠程 */
    if (distance > 4 && distance < 20 && mob._sonicCooldown <= 0) {
      mob._sonicCooldown = randRange(resolveRng(ctx.rng), 3.5, 5);
      setState(mob, 'attack');
      stopMoving(mob, dt);
      lookAt(mob, target.x, centerY(target), target.z, dt);
      emit(ctx, mob, { type: 'sonicBoom',
        from: { x: mob.x, y: eyeY(mob), z: mob.z },
        to: { x: target.x, y: centerY(target), z: target.z },
        damage: 10 });
      emit(ctx, mob, { type: 'sound', sound: 'entity.warden.sonic_boom',
        x: mob.x, y: mob.y, z: mob.z, volume: 1, pitch: 1 });
      damageTarget(world, mob, target, 10, 'sonic', ctx);
      if (target.vx !== undefined) {
        var dx = target.x - mob.x;
        var dz = target.z - mob.z;
        var len = Math.sqrt(dx * dx + dz * dz) || 1;
        target.vx += (dx / len) * 10;
        target.vz += (dz / len) * 10;
        target.vy = Math.max(target.vy || 0, 4);
      }
      return true;
    }
    return false; /* 通用追擊近戰 */
  }

  var SPECIAL_BEHAVIORS = {
    creeper: behaviorCreeper,
    enderman: behaviorEnderman,
    witch: behaviorWitch,
    slime: behaviorSlime,
    magma_cube: behaviorSlime,
    blaze: behaviorBlaze,
    ghast: behaviorGhast,
    phantom: behaviorPhantom,
    spider: behaviorSpider,
    cave_spider: behaviorSpider,
    villager: behaviorVillager,
    wandering_trader: behaviorTrader,
    iron_golem: behaviorGolem,
    snow_golem: behaviorGolem,
    wolf: behaviorWolfCat,
    cat: behaviorWolfCat,
    ocelot: behaviorWolfCat,
    fox: behaviorFox,
    bee: behaviorBee,
    turtle: behaviorTurtle,
    squid: behaviorFish,
    cod: behaviorFish,
    salmon: behaviorFish,
    llama: behaviorLlama,
    piglin: behaviorPiglin,
    evoker: behaviorEvoker,
    ravager: behaviorRavager,
    drowned: behaviorDrowned,
    pig: behaviorSheepCowPig,
    cow: behaviorSheepCowPig,
    sheep: behaviorSheepCowPig,
    horse: behaviorSheepCowPig,
    donkey: behaviorSheepCowPig,
    chicken: behaviorChickenRabbit,
    rabbit: behaviorChickenRabbit,
    polar_bear: behaviorPolarBear,
    ender_dragon: behaviorDragon,
    wither: behaviorWither,
    warden: behaviorWarden
  };

  /* ================================================================
   * 21. 生命週期：成長、繁殖、產蛋、剪毛再生
   * ================================================================ */

  function tickLifecycle(world, mob, player, dt, ctx) {
    var d = mobDef(mob.type);
    var flags = d ? d.flags : {};

    /* 成長 */
    if (mob.baby && mob.growth < 0) {
      mob.growth += dt;
      var ratio = clamp(1 + mob.growth / 1200, 0.5, 1);
      if (d) {
        mob.width = d.width * ratio;
        mob.height = d.height * ratio;
      }
      if (mob.growth >= 0) {
        mob.baby = false;
        if (d) {
          mob.width = d.width;
          mob.height = d.height;
        }
        emit(ctx, mob, { type: 'grewUp' });
        emitParticles(ctx, mob, 'poof', 10, 0.4);
      }
    }

    /* 繁殖冷卻與愛心模式 */
    mob.breedCooldown = Math.max(0, mob.breedCooldown - dt);
    if (mob.loveTime > 0) {
      mob.loveTime -= dt;
      if (rand(ctx) < dt * 2.2) emitParticles(ctx, mob, 'heart', 1, 0.35);
      /* 找伴侶 */
      var entities = ctxEntities(ctx, world);
      var mate = nearestEntity(entities, mob, function (e) {
        return e.kind === 'mob' && e.type === mob.type && !e.baby &&
          e.loveTime > 0 && e.breedCooldown <= 0;
      }, 10);
      if (mate) {
        mob._mateId = mate.id;
        var md = dist(mob.x, mob.y, mob.z, mate.x, mate.y, mate.z);
        if (md > 1.6) {
          setState(mob, 'love');
          moveToTarget(world, mob, mate.x, mate.y, mate.z, dt, 1, ctx, true);
          return true;
        }
        /* 只由 id 較小者生成寶寶，避免重複 */
        if (mob.id < mate.id) {
          breedPair(world, mob, mate, ctx);
        }
        return true;
      }
    }

    /* 雞下蛋 */
    if (flags.laysEggs && mob.type === 'chicken' && !mob.baby) {
      mob.eggTimer -= dt;
      if (mob.eggTimer <= 0) {
        mob.eggTimer = randRange(resolveRng(ctx.rng), 300, 600);
        emit(ctx, mob, { type: 'dropItem', item: 'egg', count: 1,
          x: mob.x, y: mob.y + 0.3, z: mob.z, vx: 0, vy: 1, vz: 0 });
        emit(ctx, mob, { type: 'sound', sound: 'entity.chicken.egg',
          x: mob.x, y: mob.y, z: mob.z, volume: 0.8, pitch: 1 });
      }
    }

    /* 村民繁殖意願（食物足夠 + 床位由上層判定） */
    if (mob.type === 'villager' && !mob.baby) {
      mob.foodLevel = mob.foodLevel || 0;
      if (mob.foodLevel >= 12 && mob.breedCooldown <= 0 &&
          ctx && ctx.villagerBedsAvailable) {
        mob.loveTime = Math.max(mob.loveTime, 8);
      }
    }
    return false;
  }

  function breedPair(world, a, b, ctx) {
    var rngFn = resolveRng(ctx && ctx.rng);
    a.loveTime = 0;
    b.loveTime = 0;
    a.breedCooldown = 300;
    b.breedCooldown = 300;
    a._mateId = null;
    b._mateId = null;
    var opts = { baby: true, rng: rngFn };
    /* 遺傳：羊毛顏色混合、馬匹屬性平均、狐狸信任 */
    if (a.type === 'sheep') {
      var colorA = a.variant ? a.variant.woolColor : 'white';
      var colorB = b.variant ? b.variant.woolColor : 'white';
      opts.woolColor = mixWoolColor(colorA, colorB, rngFn);
    }
    if (a.type === 'horse' || a.type === 'donkey') {
      opts.jumpStrength = clamp(
        ((a.jumpStrength || 0.6) + (b.jumpStrength || 0.6)) / 2 +
        randRange(rngFn, -0.08, 0.08), 0.4, 1);
      opts.health = Math.round(
        (a.maxHealth + b.maxHealth) / 2 + randRange(rngFn, -2, 2));
      if (a.variant && b.variant && rngFn() < 0.5) {
        opts.color = rngFn() < 0.5 ? a.variant.color : b.variant.color;
      }
    }
    if (a.type === 'wolf' || a.type === 'cat') {
      opts.tamed = a.tamed && b.tamed;
      opts.ownerId = a.ownerId || b.ownerId;
    }
    if (a.type === 'turtle') {
      /* 海龜繁殖：雌龜獲得蛋，之後回海灘產卵 */
      a.hasEgg = true;
      emit(ctx, a, { type: 'turtleHasEgg' });
      emitParticles(ctx, a, 'heart', 8, 0.4);
      emitParticles(ctx, b, 'heart', 8, 0.4);
      emit(ctx, a, { type: 'breed', baby: null, xp: randInt(rngFn, 1, 7) });
      return null;
    }
    var baby = createMob(a.type, (a.x + b.x) / 2, a.y, (a.z + b.z) / 2, opts);
    if (a.type === 'fox') baby.trustsPlayer = true;
    var entities = ctxEntities(ctx, world);
    if (ctx && Array.isArray(ctx.entities)) ctx.entities.push(baby);
    else if (world && Array.isArray(world.entities)) world.entities.push(baby);
    else if (Array.isArray(entities) && entities.length > 0) {
      entities.push(baby);
    }
    emitParticles(ctx, a, 'heart', 8, 0.4);
    emitParticles(ctx, b, 'heart', 8, 0.4);
    emit(ctx, a, { type: 'breed', baby: baby, xp: randInt(rngFn, 1, 7) });
    emit(ctx, a, { type: 'spawnMob', mob: baby, reason: 'breed' });
    return baby;
  }
  V.breedPair = breedPair;

  var WOOL_MIX = {
    'white+black': 'gray', 'white+gray': 'light_gray',
    'white+red': 'pink', 'red+yellow': 'orange', 'blue+yellow': 'green',
    'blue+white': 'light_blue', 'red+blue': 'purple',
    'red+white': 'pink', 'black+gray': 'gray', 'green+white': 'lime',
    'blue+green': 'cyan', 'purple+pink': 'magenta'
  };

  function mixWoolColor(a, b, rngFn) {
    if (a === b) return a;
    var key1 = a + '+' + b;
    var key2 = b + '+' + a;
    if (WOOL_MIX[key1]) return WOOL_MIX[key1];
    if (WOOL_MIX[key2]) return WOOL_MIX[key2];
    return rngFn() < 0.5 ? a : b;
  }
  V.mixWoolColor = mixWoolColor;

  /* ================================================================
   * 22. 主 tick
   * ================================================================ */

  function tickMob(world, mob, player, dt, ctx) {
    ctx = ctx || {};
    var out = [];
    ctx._out = out;
    ctx.player = player || ctx.player || null;
    if (!mob) return out;
    if (mob.dead) {
      mob.stateTime += dt || 0;
      return out;
    }
    dt = clamp(num(dt, 0.05), 0, 1);
    if (dt === 0) return out;
    /* 大 dt 分步，避免穿牆/跳過攻擊判定 */
    var steps = Math.max(1, Math.ceil(dt / 0.05));
    var stepDt = dt / steps;
    for (var i = 0; i < steps && !mob.dead; i++) {
      tickMobStep(world, mob, player, stepDt, ctx);
    }
    ctx._out = null;
    return out;
  }
  V.tickMob = tickMob;

  function tickMobStep(world, mob, player, dt, ctx) {
    var d = mobDef(mob.type);
    if (!d) return;
    var flags = d.flags;
    mob.age += dt;
    mob.stateTime += dt;
    mob.hurtTime = Math.max(0, mob.hurtTime - dt);
    mob.invulnTime = Math.max(0, mob.invulnTime - dt);
    mob.attackCooldownTimer = Math.max(0, mob.attackCooldownTimer - dt);
    mob.shootCooldownTimer = Math.max(0, mob.shootCooldownTimer - dt);
    mob._knockbackTime = Math.max(0, (mob._knockbackTime || 0) - dt);
    mob.anger = Math.max(0, mob.anger - dt * (flags.boss ? 0.4 : 1));
    if (mob.anger <= 0 && mob.lastAttackerId &&
        mob.age - (mob.lastHurtByPlayerTime || -999) > 30) {
      mob.lastAttackerId = null;
    }
    mob._steering = false;
    mob.climbing = flags.climbs ? mob.climbing : false;

    /* 環境與效果先行（可能致死） */
    tickEnvironment(world, mob, player, dt, ctx);
    if (mob.dead) return;
    tickEffects(world, mob, dt, ctx);
    if (mob.dead) return;

    /* 閒置叫聲 */
    mob.soundTimer -= dt;
    if (mob.soundTimer <= 0) {
      mob.soundTimer = randRange(resolveRng(ctx.rng), 5, 16);
      var nearPlayer = playerAlive(player) &&
        dist(mob.x, mob.y, mob.z, player.x, player.y, player.z) < 24;
      if (nearPlayer || !player) emitSound(ctx, mob, 'idle');
    }

    /* 目標取得（節流 0.15 秒，死亡/失效立即清除） */
    mob._targetTimer = (mob._targetTimer || 0) - dt;
    if (mob.target && (mob.target.dead ||
        (mob.target.kind !== 'mob' && !playerTargetable(mob.target, mob)))) {
      mob.target = null;
      mob.targetId = null;
    }
    if (mob._targetTimer <= 0) {
      mob._targetTimer = 0.15;
      var acquired = acquireTarget(world, mob, player, ctx);
      if (acquired) {
        mob.target = acquired;
        mob.targetId = acquired.kind === 'mob' ? acquired.id : 'player';
      } else if (mob.target && mob._loseSightTimer > 6) {
        mob.target = null;
        mob.targetId = null;
        mob._lastKnownPos = null;
      } else if (!mob.target) {
        mob.target = null;
      }
    }
    var target = mob.target;
    if (target && target.kind !== 'mob' && player) target = player;

    var handled = false;

    /* 1. 逃跑（被打的被動生物 / 天敵） */
    if (mob._fleeTimer > 0) {
      mob._fleeTimer -= dt;
      var fleeFrom = mob._fleeFrom || target || player;
      if (fleeFrom) {
        behaviorFlee(world, mob, player, dt, ctx, fleeFrom);
        handled = true;
      }
      if (mob._fleeTimer <= 0) {
        mob._fleeFrom = null;
        mob._fleeAngle = null;
      }
    }
    if (!handled && !target && d.hostile === 'passive' && !mob.tamed) {
      var predator = nearestPredator(world, mob, ctx);
      if (predator) {
        behaviorFlee(world, mob, player, dt, ctx, predator);
        handled = true;
      }
    }

    /* 2. 繁殖/成長 */
    if (!handled) {
      handled = tickLifecycle(world, mob, player, dt, ctx);
    }

    /* 3. 特殊行為 */
    if (!handled) {
      var special = SPECIAL_BEHAVIORS[mob.type];
      if (special) {
        handled = special(world, mob, player, dt, ctx, target);
      }
    }

    /* 4. 坐下 */
    if (!handled && mob.sitting) {
      setState(mob, 'sit');
      stopMoving(mob, dt);
      handled = true;
    }

    /* 5. 追擊 / 遠程 */
    if (!handled && target) {
      if (flags.ranged && mob.type !== 'witch' && mob.type !== 'evoker') {
        behaviorRanged(world, mob, target, dt, ctx, {
          minRange: mob.type === 'pillager' ? 6 : 7,
          maxRange: 15, shootRange: 18,
          cooldown: mob.type === 'pillager'
            ? randRange(resolveRng(ctx.rng), 2.2, 3.2) : undefined
        });
      } else {
        behaviorChase(world, mob, target, dt, ctx);
      }
      handled = true;
      /* 殭屍破門：追擊被門擋住 */
      if (flags.breaksDoors && mob.hitWall) {
        var doorId = getBlock(world,
          mob.x + Math.sin(mob.yaw) * 0.9, mob.y + 0.6,
          mob.z + Math.cos(mob.yaw) * 0.9);
        if (doorId === BLOCK.door) {
          mob._doorTimer = (mob._doorTimer || 0) + dt;
          if (mob._doorTimer > 4) {
            mob._doorTimer = 0;
            emit(ctx, mob, { type: 'breakDoor',
              x: Math.floor(mob.x + Math.sin(mob.yaw) * 0.9),
              y: Math.floor(mob.y + 0.6),
              z: Math.floor(mob.z + Math.cos(mob.yaw) * 0.9) });
            if (difficultyOf(world, ctx).id === 'hard') {
              emit(ctx, mob, { type: 'setBlock',
                x: Math.floor(mob.x + Math.sin(mob.yaw) * 0.9),
                y: Math.floor(mob.y + 0.6),
                z: Math.floor(mob.z + Math.cos(mob.yaw) * 0.9),
                block: BLOCK.air, reason: 'zombieBreakDoor' });
            }
          }
        }
      }
    }

    /* 6. 誘惑（手持食物） */
    if (!handled) handled = behaviorTempt(world, mob, player, dt, ctx);

    /* 7. 跟隨主人 */
    if (!handled) handled = behaviorFollowOwner(world, mob, player, dt, ctx);

    /* 8. 閒逛 */
    if (!handled) {
      behaviorWander(world, mob, player, dt, ctx);
    }

    /* 物理整合 */
    integratePhysics(world, mob, dt, ctx);

    /* 動畫相位 */
    var horizSpeed = Math.sqrt(mob.vx * mob.vx + mob.vz * mob.vz);
    mob.animPhase += dt * (2 + horizSpeed * 2.6);
    mob.legSwing = clamp(horizSpeed / Math.max(1, d.speed), 0, 1.3);
    mob.wingPhase += dt * (flags.flying || mob.flapping ? 26 : 7);
    mob.tailPhase += dt * (mob.tamed ? 7 : 3.2);
    if (mob.headYaw === undefined) mob.headYaw = mob.yaw;
    mob.headYaw = turnTowards(mob.headYaw, mob.yaw, 5 * dt);
    if (mob.state !== 'chase' && mob.state !== 'attack' &&
        mob.state !== 'tempt' && mob.state !== 'fuse') {
      mob.pitch = lerp(mob.pitch || 0, 0, clamp(3 * dt, 0, 1));
    }
    mob._despawnIdle += dt;
  }

  /* 批次 tick（上層迴圈方便用） */
  function tickMobs(world, entities, player, dt, ctx) {
    ctx = ctx || {};
    ctx.entities = entities;
    var allEvents = [];
    for (var i = 0; i < entities.length; i++) {
      var mob = entities[i];
      if (!mob || mob.kind !== 'mob' || mob.dead) continue;
      var events = tickMob(world, mob, player, dt, ctx);
      for (var e = 0; e < events.length; e++) allEvents.push(events[e]);
    }
    /* 清理死亡生物（保留屍體動畫由上層決定時可傳 keepDead） */
    if (!ctx.keepDead) {
      for (var j = entities.length - 1; j >= 0; j--) {
        if (entities[j] && entities[j].kind === 'mob' && entities[j].dead &&
            entities[j].stateTime > 0.6) {
          entities.splice(j, 1);
        }
      }
    }
    return allEvents;
  }
  V.tickMobs = tickMobs;

  /* ================================================================
   * 23. 玩家互動：餵食/繁殖/馴服/剪毛/擠奶/騎乘/交易/命名
   * 回傳 {ok, consume, action, message, ...}；consume 表示消耗物品
   * ================================================================ */

  function feedMob(mob, itemId, player, ctx) {
    ctx = ctx || {};
    var result = { ok: false, consume: false, action: null, message: '' };
    if (!mob || mob.dead) {
      result.message = '生物已死亡';
      return result;
    }
    var d = mobDef(mob.type);
    var flags = d ? d.flags : {};

    /* 命名牌 */
    if (itemId === 'name_tag' && ctx.name) {
      return nameMob(mob, ctx.name, ctx);
    }
    /* 鞍 */
    if (itemId === 'saddle' && (mob.type === 'pig' || mob.type === 'horse' ||
        mob.type === 'donkey') && !mob.saddle) {
      if ((mob.type === 'horse' || mob.type === 'donkey') && !mob.tamed) {
        result.message = '必須先馴服';
        return result;
      }
      mob.saddle = true;
      mob.persistent = true;
      result.ok = true;
      result.consume = true;
      result.action = 'saddle';
      result.message = '已裝上鞍';
      return result;
    }
    /* 箱子（驢/駱馬） */
    if (itemId === 'chest' && flags.carriesChest && mob.tamed &&
        !mob.hasChest) {
      mob.hasChest = true;
      mob.inventory = mob.inventory || [];
      result.ok = true;
      result.consume = true;
      result.action = 'chest';
      result.message = '已裝上箱子';
      return result;
    }
    /* 馬鎧 */
    if (mob.type === 'horse' && mob.tamed &&
        /_horse_armor$/.test(itemId || '')) {
      mob.horseArmor = itemId;
      mob.armorValue = itemId.indexOf('diamond') !== -1 ? 11
        : itemId.indexOf('golden') !== -1 ? 7
        : itemId.indexOf('iron') !== -1 ? 5 : 3;
      result.ok = true;
      result.consume = true;
      result.action = 'horseArmor';
      return result;
    }
    /* 染料染羊毛 / 項圈 */
    if (mob.type === 'sheep' && /_dye$/.test(itemId || '')) {
      var colorId = itemId.replace(/_dye$/, '');
      var found = null;
      for (var i = 0; i < V.WOOL_COLORS.length; i++) {
        if (V.WOOL_COLORS[i].id === colorId) found = V.WOOL_COLORS[i];
      }
      if (found) {
        mob.variant.woolColor = found.id;
        mob.variant.woolHex = found.hex;
        result.ok = true;
        result.consume = true;
        result.action = 'dye';
        result.message = '羊毛染成' + found.zh;
        return result;
      }
    }
    if ((mob.type === 'wolf' || mob.type === 'cat') && mob.tamed &&
        /_dye$/.test(itemId || '')) {
      mob.variant.collarColor = itemId.replace(/_dye$/, '');
      result.ok = true;
      result.consume = true;
      result.action = 'dyeCollar';
      return result;
    }
    /* 剪刀 */
    if (itemId === 'shears') {
      return shearSheep(mob, ctx);
    }
    /* 空桶擠奶 */
    if (itemId === 'bucket' && flags.milkable) {
      return milkCow(mob, ctx);
    }
    /* 骨頭馴狼 */
    if (mob.type === 'wolf' && itemId === 'bone' && !mob.tamed) {
      return tameMob(mob, player, ctx, 1 / 3);
    }
    /* 魚馴貓/豹貓信任 */
    if ((mob.type === 'cat' || mob.type === 'ocelot') &&
        (itemId === 'cod' || itemId === 'salmon') && !mob.tamed) {
      return tameMob(mob, player, ctx, 1 / 3);
    }
    /* 豬布林以物易物 */
    if (mob.type === 'piglin' && itemId === 'gold_ingot') {
      return barterPiglin(mob, ctx);
    }
    /* 治療食物 */
    var healTable = V.HEAL_FOODS[mob.type];
    if (healTable && healTable[itemId] !== undefined &&
        mob.health < mob.maxHealth && mob.tamed) {
      healMob(mob, healTable[itemId], ctx);
      result.ok = true;
      result.consume = true;
      result.action = 'heal';
      result.message = '恢復了生命';
      return result;
    }
    /* 幼年加速成長 */
    var breedFoods = V.BREED_FOODS[mob.type] || [];
    if (mob.baby && breedFoods.indexOf(itemId) !== -1) {
      mob.growth = Math.min(0, mob.growth + 120);
      emitParticles(ctx, mob, 'heart', 4, 0.3);
      result.ok = true;
      result.consume = true;
      result.action = 'grow';
      result.message = '成長加速';
      return result;
    }
    /* 繁殖食物 -> 愛心模式 */
    if (!mob.baby && breedFoods.indexOf(itemId) !== -1) {
      if (mob.breedCooldown > 0) {
        result.message = '繁殖冷卻中';
        return result;
      }
      if (mob.type === 'villager') {
        mob.foodLevel = (mob.foodLevel || 0) +
          (itemId === 'bread' ? 4 : itemId === 'carrot' ? 1 : 1);
        result.ok = true;
        result.consume = true;
        result.action = 'feedVillager';
        result.message = '村民收下食物';
        emitParticles(ctx, mob, 'heart', 3, 0.3);
        return result;
      }
      if (mob.type === 'horse' || mob.type === 'donkey') {
        if (!mob.tamed) {
          result.message = '必須先馴服';
          return result;
        }
      }
      mob.loveTime = 30;
      mob.wanderTarget = null;
      emitParticles(ctx, mob, 'heart', 6, 0.35);
      result.ok = true;
      result.consume = true;
      result.action = 'love';
      result.message = d.zh + '進入求偶模式';
      return result;
    }
    /* 一般餵食（馬/驢增進馴服進度與治療） */
    var tempt = V.TEMPT_FOODS[mob.type] || [];
    if (tempt.indexOf(itemId) !== -1) {
      if (healTable && healTable[itemId] !== undefined) {
        healMob(mob, healTable[itemId], ctx);
      }
      mob.tameProgress = (mob.tameProgress || 0) + 0.12;
      emitParticles(ctx, mob, 'heart', 3, 0.3);
      result.ok = true;
      result.consume = true;
      result.action = 'feed';
      result.message = d.zh + '吃下了食物';
      return result;
    }
    result.message = d.zh + '對此物品沒興趣';
    return result;
  }
  V.feedMob = feedMob;

  function tameMob(mob, player, ctx, chance) {
    ctx = ctx || {};
    var rngFn = resolveRng(ctx.rng);
    var result = { ok: false, consume: true, action: 'tame', message: '' };
    if (mob.tamed) {
      result.message = '已經馴服';
      result.consume = false;
      return result;
    }
    var bonus = mob.tameProgress || 0;
    if (rngFn() < (chance || 1 / 3) + bonus) {
      mob.tamed = true;
      mob.ownerId = player
        ? (player.id !== undefined ? player.id : 'player') : 'player';
      mob.persistent = true;
      mob.anger = 0;
      mob.lastAttackerId = null;
      mob.sitting = mob.type === 'wolf' || mob.type === 'cat';
      if (mob.type === 'wolf') {
        mob.maxHealth = 20;
        mob.health = 20;
      }
      if (mob.type === 'ocelot') {
        mob.trusting = true;
        mob.sitting = false;
      }
      emitParticles(ctx, mob, 'heart', 10, 0.45);
      emit(ctx, mob, { type: 'tamed', ownerId: mob.ownerId });
      result.ok = true;
      result.message = '馴服成功！';
    } else {
      emitParticles(ctx, mob, 'smoke', 6, 0.35);
      result.message = '馴服失敗';
    }
    return result;
  }
  V.tameMob = tameMob;

  function shearSheep(mob, ctx) {
    ctx = ctx || {};
    var result = { ok: false, consume: false, action: 'shear',
      message: '', drops: [] };
    if (!mob || mob.type !== 'sheep') {
      result.message = '只能剪綿羊';
      return result;
    }
    if (mob.sheared) {
      result.message = '羊毛還沒長回來';
      return result;
    }
    if (mob.baby) {
      result.message = '小羊不能剪毛';
      return result;
    }
    mob.sheared = true;
    var rngFn = resolveRng(ctx.rng);
    var count = randInt(rngFn, 1, 3);
    result.drops = [{ id: 'wool', count: count,
      variant: mob.variant ? mob.variant.woolColor : 'white' }];
    result.ok = true;
    result.message = '剪下 ' + count + ' 塊羊毛';
    emit(ctx, mob, { type: 'sheared', drops: result.drops });
    emit(ctx, mob, { type: 'sound', sound: 'entity.sheep.shear',
      x: mob.x, y: mob.y, z: mob.z, volume: 1, pitch: 1 });
    for (var i = 0; i < result.drops.length; i++) {
      emit(ctx, mob, { type: 'dropItem', item: 'wool',
        count: result.drops[i].count, variant: result.drops[i].variant,
        x: mob.x, y: mob.y + 0.6, z: mob.z, vx: 0, vy: 2, vz: 0 });
    }
    return result;
  }
  V.shearSheep = shearSheep;

  function milkCow(mob, ctx) {
    ctx = ctx || {};
    var result = { ok: false, consume: false, action: 'milk',
      message: '', item: null };
    if (!mob || mob.type !== 'cow') {
      result.message = '只能擠牛奶';
      return result;
    }
    if (mob.baby) {
      result.message = '小牛不能擠奶';
      return result;
    }
    result.ok = true;
    result.consume = true;
    result.item = 'milk_bucket';
    result.message = '擠了一桶牛奶';
    emit(ctx, mob, { type: 'milked', item: 'milk_bucket' });
    emit(ctx, mob, { type: 'sound', sound: 'entity.cow.milk',
      x: mob.x, y: mob.y, z: mob.z, volume: 1, pitch: 1 });
    return result;
  }
  V.milkCow = milkCow;

  function mountMob(mob, player, ctx) {
    ctx = ctx || {};
    var result = { ok: false, action: 'mount', message: '' };
    if (!mob || mob.dead || !player) return result;
    var d = mobDef(mob.type);
    var flags = d ? d.flags : {};
    if (mob.baby) {
      result.message = '幼年生物不能騎';
      return result;
    }
    if (mob.type === 'pig' && !mob.saddle) {
      result.message = '豬需要鞍';
      return result;
    }
    if ((mob.type === 'horse' || mob.type === 'donkey')) {
      if (mob.tamed && !mob.saddle) {
        result.message = '需要鞍才能控制';
        /* 仍可騎乘嘗試馴服 */
      }
    } else if (!flags.rideable && !flags.rideableWithSaddle &&
        mob.type !== 'llama') {
      result.message = d.zh + '不能騎乘';
      return result;
    }
    mob.riderId = player.id !== undefined ? player.id : 'player';
    player.vehicleId = mob.id;
    player.x = mob.x;
    player.y = mob.y + mob.height * 0.92;
    player.z = mob.z;
    result.ok = true;
    result.message = '騎上' + d.zh;
    emit(ctx, mob, { type: 'mounted', riderId: mob.riderId });
    /* 未馴服馬：騎乘馴服判定 */
    if ((mob.type === 'horse' || mob.type === 'donkey') && !mob.tamed) {
      var rngFn = resolveRng(ctx.rng);
      var tameChance = 0.35 + (mob.tameProgress || 0);
      if (rngFn() < tameChance) {
        tameMob(mob, player, ctx, 1);
        result.message = '馴服了' + d.zh + '！';
      }
    }
    return result;
  }
  V.mountMob = mountMob;

  function dismountMob(mob, player, ctx) {
    if (!mob) return { ok: false };
    mob.riderId = null;
    if (player && player.vehicleId === mob.id) {
      player.vehicleId = null;
      player.x = mob.x + 1;
      player.y = mob.y;
      player.z = mob.z;
    }
    emit(ctx || {}, mob, { type: 'dismounted' });
    return { ok: true, action: 'dismount' };
  }
  V.dismountMob = dismountMob;

  function nameMob(mob, name, ctx) {
    if (!mob || !name) return { ok: false, message: '需要名稱' };
    mob.nameTag = String(name).slice(0, 64);
    mob.persistent = true;
    /* 彩蛋名稱 */
    if (mob.nameTag === 'Dinnerbone' || mob.nameTag === 'Grumm') {
      mob.upsideDown = true;
    }
    if (mob.type === 'rabbit' && mob.nameTag === 'Toast') {
      mob.variant = mob.variant || {};
      mob.variant.color = 'toast';
    }
    if (mob.type === 'sheep' && mob.nameTag === 'jeb_') {
      mob.variant = mob.variant || {};
      mob.variant.rainbow = true;
    }
    emit(ctx || {}, mob, { type: 'named', name: mob.nameTag });
    return { ok: true, consume: true, action: 'name',
      message: '命名為 ' + mob.nameTag };
  }
  V.nameMob = nameMob;

  function leashMob(mob, anchor, ctx) {
    if (!mob) return { ok: false };
    var d = mobDef(mob.type);
    if (d && (d.hostile === 'hostile' || mob.type === 'villager' ||
        mob.type === 'wandering_trader')) {
      return { ok: false, message: d.zh + '不能拴繩' };
    }
    mob.leashed = true;
    mob.leashAnchor = anchor || null;
    mob.persistent = true;
    emit(ctx || {}, mob, { type: 'leashed', anchor: anchor });
    return { ok: true, action: 'leash' };
  }
  V.leashMob = leashMob;

  function unleashMob(mob, ctx) {
    if (!mob) return { ok: false };
    mob.leashed = false;
    mob.leashAnchor = null;
    emit(ctx || {}, mob, { type: 'unleashed' });
    return { ok: true, action: 'unleash' };
  }
  V.unleashMob = unleashMob;

  function toggleSit(mob, ctx) {
    if (!mob || !mob.tamed) return { ok: false, message: '未馴服' };
    if (mob.type !== 'wolf' && mob.type !== 'cat') {
      return { ok: false, message: '此生物不會坐下' };
    }
    mob.sitting = !mob.sitting;
    if (mob.sitting) {
      mob.wanderTarget = null;
      mob.path = null;
      setState(mob, 'sit');
    }
    emit(ctx || {}, mob, { type: 'sitToggle', sitting: mob.sitting });
    return { ok: true, action: 'sit', sitting: mob.sitting };
  }
  V.toggleSit = toggleSit;

  /* 村民交易：inventory 為 {itemId: count} 或陣列；回傳結果與新庫存 */
  function tradeWithVillager(mob, tradeIndex, inventory, player, ctx) {
    ctx = ctx || {};
    var result = { ok: false, message: '', trade: null };
    if (!mob || (mob.type !== 'villager' &&
        mob.type !== 'wandering_trader')) {
      result.message = '不是可交易的村民';
      return result;
    }
    if (!mob.trades || !mob.trades[tradeIndex]) {
      result.message = '交易不存在';
      return result;
    }
    var trade = mob.trades[tradeIndex];
    var price = tradePrice(mob, trade, player);
    var inv = normalizeInventory(inventory);
    if ((inv[price.id] || 0) < price.count) {
      result.message = '物品不足：需要 ' + price.count + ' 個 ' + price.id;
      result.price = price;
      return result;
    }
    inv[price.id] -= price.count;
    inv[trade.get.id] = (inv[trade.get.id] || 0) + trade.get.count;
    trade.uses = (trade.uses || 0) + 1;
    mob.tradeXp = (mob.tradeXp || 0) + (trade.xp || 1);
    var newLevel = tradeLevelForXp(mob.tradeXp);
    var leveled = newLevel > (mob.tradeLevel || 1);
    mob.tradeLevel = newLevel;
    spreadGossip(null, mob, playerKey(player), 2, ctx);
    emit(ctx, mob, { type: 'trade', trade: trade, price: price,
      leveledUp: leveled });
    emitParticles(ctx, mob, 'happy_villager', 6, 0.4);
    result.ok = true;
    result.trade = trade;
    result.price = price;
    result.inventory = inv;
    result.leveledUp = leveled;
    result.message = '交易完成';
    return result;
  }
  V.tradeWithVillager = tradeWithVillager;

  function normalizeInventory(inventory) {
    var inv = {};
    if (!inventory) return inv;
    if (Array.isArray(inventory)) {
      for (var i = 0; i < inventory.length; i++) {
        var entry = inventory[i];
        if (!entry) continue;
        var id = entry.id || entry.item;
        if (id) inv[id] = (inv[id] || 0) + (entry.count || 1);
      }
      return inv;
    }
    for (var k in inventory) inv[k] = inventory[k];
    return inv;
  }

  function tradePrice(mob, trade, player) {
    var base = trade.give;
    var gossip = 0;
    if (mob.gossip) gossip = mob.gossip[playerKey(player)] || 0;
    var demand = Math.min(0.5, (trade.uses || 0) * 0.04);
    var discount = clamp(gossip / 200, -0.35, 0.35);
    var count = Math.max(1, Math.round(
      base.count * (1 + demand - discount)));
    return { id: base.id, count: count, baseCount: base.count };
  }
  V.tradePrice = tradePrice;

  function tradeLevelForXp(xp) {
    if (xp >= 250) return 5;
    if (xp >= 150) return 4;
    if (xp >= 70) return 3;
    if (xp >= 10) return 2;
    return 1;
  }
  V.tradeLevelForXp = tradeLevelForXp;

  var BARTER_TABLE = [
    { id: 'ender_pearl', min: 2, max: 4, weight: 10 },
    { id: 'iron_ingot', min: 9, max: 36, weight: 20 },
    { id: 'string', min: 3, max: 9, weight: 20 },
    { id: 'arrow', min: 6, max: 12, weight: 8 },
    { id: 'fire_charge', min: 1, max: 1, weight: 8 },
    { id: 'gravel', min: 8, max: 16, weight: 8 },
    { id: 'leather', min: 2, max: 4, weight: 8 },
    { id: 'obsidian', min: 1, max: 1, weight: 8 },
    { id: 'soul_sand', min: 2, max: 8, weight: 8 },
    { id: 'quartz', min: 5, max: 12, weight: 20 }
  ];

  function barterPiglin(mob, ctx) {
    ctx = ctx || {};
    var rngFn = resolveRng(ctx.rng);
    var entry = pickWeighted(rngFn, BARTER_TABLE);
    var count = randInt(rngFn, entry.min, entry.max);
    var result = { ok: true, consume: true, action: 'barter',
      item: entry.id, count: count,
      message: '豬布林給了 ' + count + ' 個 ' + entry.id };
    emit(ctx, mob, { type: 'barter', item: entry.id, count: count });
    emit(ctx, mob, { type: 'dropItem', item: entry.id, count: count,
      x: mob.x, y: mob.y + 0.6, z: mob.z, vx: 0, vy: 2, vz: 0 });
    mob.anger = 0;
    return result;
  }
  V.barterPiglin = barterPiglin;

  /* ================================================================
   * 24. 生成規則與消失
   * ================================================================ */

  V.SPAWN_CAPS = {
    hostile: 40, passive: 24, neutral: 18, water: 18, boss: 2
  };

  V.SPAWN_RING = { min: 24, max: 64, despawn: 128, softDespawn: 32 };

  function countByCategory(entities) {
    var counts = { hostile: 0, passive: 0, neutral: 0, water: 0,
      boss: 0, total: 0 };
    for (var i = 0; i < entities.length; i++) {
      var mob = entities[i];
      if (!mob || mob.kind !== 'mob' || mob.dead) continue;
      var d = mobDef(mob.type);
      if (!d) continue;
      counts.total++;
      if (d.flags.boss) counts.boss++;
      else if (counts[d.category] !== undefined) counts[d.category]++;
    }
    return counts;
  }
  V.countByCategory = countByCategory;

  /* 檢查某位置是否可生成某生物；回傳 {ok, reason} */
  function canSpawnAt(world, type, x, y, z, ctx) {
    ctx = ctx || {};
    var d = mobDef(type);
    if (!d) return { ok: false, reason: 'unknownType' };
    var rule = d.spawn;
    var difficulty = difficultyOf(world, ctx);
    if (d.hostile === 'hostile' && !difficulty.hostileSpawn) {
      return { ok: false, reason: 'peaceful' };
    }
    var dimension = dimensionOf(world, ctx);
    if (rule.dimension !== 'any' && rule.dimension !== dimension) {
      return { ok: false, reason: 'dimension' };
    }
    if (y < rule.minY || y > rule.maxY) {
      return { ok: false, reason: 'height' };
    }
    var biome = biomeAt(world, x, z, ctx);
    if (!biomeMatches(rule.biomes, biome)) {
      return { ok: false, reason: 'biome', biome: biome };
    }
    var t = timeOfDay(world, ctx);
    var day = isDaytime(world, ctx);
    if (rule.time === 'day' && !day) return { ok: false, reason: 'time' };
    if (rule.time === 'night' && day) return { ok: false, reason: 'time' };
    var light = lightAt(world, x, y + 0.5, z, ctx);
    if (light.effective < rule.light[0] || light.effective > rule.light[1]) {
      return { ok: false, reason: 'light', light: light.effective };
    }
    if (rule.needsSky && !canSeeSky(world, x, y, z)) {
      return { ok: false, reason: 'sky' };
    }
    var below = getBlock(world, x, y - 1, z);
    var feet = getBlock(world, x, y, z);
    if (rule.needsWater || rule.blockBelow === 'water') {
      if (feet !== BLOCK.water) return { ok: false, reason: 'water' };
    } else if (rule.blockBelow === 'grass') {
      if (below !== BLOCK.grass) return { ok: false, reason: 'blockBelow' };
    } else if (rule.blockBelow === 'sand') {
      if (below !== BLOCK.sand && below !== BLOCK.grass) {
        return { ok: false, reason: 'blockBelow' };
      }
    } else if (rule.blockBelow === 'solid') {
      if (!isSolidAt(world, x, y - 1, z)) {
        return { ok: false, reason: 'blockBelow' };
      }
    }
    if (feet === BLOCK.lava && !d.flags.fireImmune) {
      return { ok: false, reason: 'lava' };
    }
    if (!d.flags.flying && !d.flags.aquatic) {
      if (!canStandAt(world, x, y, z, d.height)) {
        return { ok: false, reason: 'space' };
      }
    } else if (d.flags.aquatic) {
      if (feet !== BLOCK.water) return { ok: false, reason: 'water' };
    } else if (d.flags.flying) {
      if (isSolidAt(world, x, y, z)) return { ok: false, reason: 'space' };
    }
    void t;
    return { ok: true, reason: 'ok', biome: biome, light: light.effective };
  }
  V.canSpawnAt = canSpawnAt;

  /* 依權重挑選可生成類型（給定位置條件） */
  function pickSpawnType(world, x, y, z, ctx, category) {
    ctx = ctx || {};
    var rngFn = resolveRng(ctx.rng);
    var candidates = [];
    for (var i = 0; i < V.MOB_TYPES.length; i++) {
      var type = V.MOB_TYPES[i];
      var d = MOBS[type];
      if (d.spawn.weight <= 0) continue;
      if (category && d.category !== category) continue;
      if (d.flags.boss) continue;
      var check = canSpawnAt(world, type, x, y, z, ctx);
      if (check.ok) candidates.push({ type: type, weight: d.spawn.weight });
    }
    if (candidates.length === 0) return null;
    var picked = pickWeighted(rngFn, candidates);
    return picked ? picked.type : null;
  }
  V.pickSpawnType = pickSpawnType;

  function spawnGroup(world, type, x, y, z, ctx) {
    ctx = ctx || {};
    var d = mobDef(type);
    if (!d) return [];
    var rngFn = resolveRng(ctx.rng);
    var count = ctx.count || randInt(rngFn, d.spawn.group[0], d.spawn.group[1]);
    var spawned = [];
    var entities = ctxEntities(ctx, world);
    for (var i = 0; i < count; i++) {
      var sx = x + (i === 0 ? 0 : randRange(rngFn, -4, 4));
      var sz = z + (i === 0 ? 0 : randRange(rngFn, -4, 4));
      var sy = y;
      if (!d.flags.flying && !d.flags.aquatic && i > 0) {
        var gy = groundY(world, sx, y + 4, sz, 12);
        if (gy !== null) sy = gy;
      }
      if (i > 0 && !ctx.force &&
          !canSpawnAt(world, type, sx, sy, sz, ctx).ok) {
        continue;
      }
      var babyChance = d.breedable ? 0.05 : 0;
      var mob = createMob(type, sx, sy, sz, {
        rng: rngFn, baby: rngFn() < babyChance,
        difficulty: difficultyOf(world, ctx)
      });
      /* 群體領隊（駱馬商隊、魚群） */
      if (i === 0 && type === 'llama') mob._caravanLeader = true;
      spawned.push(mob);
      if (ctx && Array.isArray(ctx.entities)) ctx.entities.push(mob);
      else if (world && Array.isArray(world.entities)) {
        world.entities.push(mob);
      }
      emit(ctx, mob, { type: 'spawnMob', mob: mob, reason: 'natural' });
    }
    return spawned;
  }
  V.spawnGroup = spawnGroup;

  /* 自然生成主入口：環形距離、分類上限、光照/生態域過濾 */
  function trySpawnMobs(world, player, dt, rng, ctx) {
    ctx = ctx || {};
    if (rng !== undefined) ctx.rng = rng;
    var rngFn = resolveRng(ctx.rng);
    var entities = ctxEntities(ctx, world);
    var difficulty = difficultyOf(world, ctx);
    var spawned = [];
    if (!player) return spawned;

    /* 消失檢查（和平模式清除敵對、過遠消失） */
    despawnCheck(world, entities, player, dt, ctx);

    /* 生成節流：每秒嘗試一輪（首次立即） */
    if (world) {
      if (world._mobSpawnTimer === undefined) world._mobSpawnTimer = 0;
      world._mobSpawnTimer -= dt;
      if (world._mobSpawnTimer > 0 && !ctx.force) return spawned;
      world._mobSpawnTimer = 1;
    }

    var counts = countByCategory(entities);
    var attempts = ctx.attempts || 10;
    for (var attempt = 0; attempt < attempts; attempt++) {
      var angle = rngFn() * TAU;
      var radius = randRange(rngFn, V.SPAWN_RING.min, V.SPAWN_RING.max);
      var x = player.x + Math.cos(angle) * radius;
      var z = player.z + Math.sin(angle) * radius;
      var y = surfaceY(world, x, z);
      if (y === null) {
        y = player.y + randRange(rngFn, -8, 8);
      }
      /* 洞穴生成：有時取玩家高度附近的地下位置 */
      if (rngFn() < 0.35) {
        var caveY = groundY(world, x, player.y + 6, z, 24);
        if (caveY !== null) y = caveY;
      }
      var type = pickSpawnType(world, x, y, z, ctx);
      if (!type) continue;
      var d = mobDef(type);
      var category = d.category;
      var cap = V.SPAWN_CAPS[category];
      if (cap !== undefined && counts[category] >= cap) continue;
      if (d.hostile === 'hostile' && !difficulty.hostileSpawn) continue;
      /* 玩家附近 24 格內不生成（環形已保證，雙重檢查） */
      if (dist(player.x, player.y, player.z, x, y, z) < 20) continue;
      var group = spawnGroup(world, type, x, y, z, ctx);
      for (var g = 0; g < group.length; g++) {
        spawned.push(group[g]);
        counts[category] = (counts[category] || 0) + 1;
      }
      if (spawned.length >= 12) break;
    }
    return spawned;
  }
  V.trySpawnMobs = trySpawnMobs;

  function shouldDespawn(world, mob, player, dt, ctx) {
    var d = mobDef(mob.type);
    if (!d) return false;
    if (mob.persistent || mob.nameTag || mob.tamed || mob.leashed ||
        mob.riderId) {
      return false;
    }
    if (!d.despawn) return false;
    var difficulty = difficultyOf(world, ctx);
    if (difficulty.id === 'peaceful' && d.hostile === 'hostile' &&
        !d.flags.boss) {
      return true;
    }
    if (!player) return false;
    var distance = dist(mob.x, mob.y, mob.z, player.x, player.y, player.z);
    if (distance > V.SPAWN_RING.despawn) return true;
    if (distance > V.SPAWN_RING.softDespawn && mob._despawnIdle > 30) {
      /* 軟消失：隨機機率 */
      var rngFn = resolveRng(ctx && ctx.rng);
      if (rngFn() < dt * 0.02) return true;
    }
    return false;
  }
  V.shouldDespawn = shouldDespawn;

  function despawnCheck(world, entities, player, dt, ctx) {
    var removed = [];
    for (var i = entities.length - 1; i >= 0; i--) {
      var mob = entities[i];
      if (!mob || mob.kind !== 'mob' || mob.dead) continue;
      if (shouldDespawn(world, mob, player, dt, ctx)) {
        emit(ctx || {}, mob, { type: 'despawn', reason: 'distance' });
        removed.push(mob);
        entities.splice(i, 1);
      }
    }
    return removed;
  }
  V.despawnCheck = despawnCheck;

  /* 指令/刷怪蛋生成 */
  function summonMob(world, type, x, y, z, opts, ctx) {
    var mob = createMob(type, x, y, z, opts || {});
    mob.persistent = true;
    if (ctx && Array.isArray(ctx.entities)) ctx.entities.push(mob);
    else if (world && Array.isArray(world.entities)) world.entities.push(mob);
    emit(ctx || {}, mob, { type: 'spawnMob', mob: mob, reason: 'summon' });
    return mob;
  }
  V.summonMob = summonMob;

  /* ================================================================
   * 25. 序列化
   * ================================================================ */

  var SERIALIZE_FIELDS = [
    'id', 'type', 'x', 'y', 'z', 'vx', 'vy', 'vz', 'yaw', 'pitch',
    'health', 'maxHealth', 'baby', 'growth', 'age', 'state',
    'tamed', 'ownerId', 'sitting', 'saddle', 'nameTag', 'persistent',
    'leashed', 'leashAnchor', 'armorValue', 'equipment', 'variant',
    'profession', 'trades', 'tradeLevel', 'tradeXp', 'gossip',
    'sheared', 'hasChest', 'hasNectar', 'hasStung', 'hivePos',
    'home', 'homeBeach', 'hasEgg', 'size', 'charged', 'carriedBlock',
    'jumpStrength', 'strength', 'heldItem', 'foodLevel',
    'breedCooldown', 'loveTime', 'eggTimer', 'fireTicks', 'air',
    'effects', 'inventory', 'playerCreated', 'despawnTimer',
    'horseArmor', 'decor', 'trustsPlayer', 'upsideDown'
  ];

  function serializeMob(mob) {
    var out = { v: 1 };
    for (var i = 0; i < SERIALIZE_FIELDS.length; i++) {
      var field = SERIALIZE_FIELDS[i];
      if (mob[field] !== undefined && mob[field] !== null) {
        out[field] = deepClone(mob[field]);
      }
    }
    out.x = Math.round(mob.x * 1000) / 1000;
    out.y = Math.round(mob.y * 1000) / 1000;
    out.z = Math.round(mob.z * 1000) / 1000;
    return out;
  }
  V.serializeMob = serializeMob;

  function deserializeMob(data) {
    if (!data || !mobDef(data.type)) return null;
    var mob = createMob(data.type, data.x || 0, data.y || 64, data.z || 0, {
      id: data.id, baby: !!data.baby, nameTag: data.nameTag || null,
      profession: data.profession || undefined,
      size: data.size || undefined,
      woolColor: data.variant && data.variant.woolColor,
      sheared: !!data.sheared
    });
    for (var i = 0; i < SERIALIZE_FIELDS.length; i++) {
      var field = SERIALIZE_FIELDS[i];
      if (data[field] !== undefined) mob[field] = deepClone(data[field]);
    }
    mob.kind = 'mob';
    mob.dead = mob.health <= 0;
    mob.target = null;
    mob.path = null;
    mob.wanderTarget = null;
    recalcArmor(mob);
    if (mob.baby) {
      var d = mobDef(mob.type);
      var ratio = clamp(1 + (mob.growth || -1200) / 1200, 0.5, 1);
      mob.width = d.width * ratio;
      mob.height = d.height * ratio;
    }
    if ((mob.type === 'slime' || mob.type === 'magma_cube') && mob.size) {
      var hp = mob.health;
      applySlimeSize(mob, mobDef(mob.type));
      mob.health = Math.min(hp, mob.maxHealth);
    }
    return mob;
  }
  V.deserializeMob = deserializeMob;

  function serializeMobs(entities) {
    var out = [];
    for (var i = 0; i < entities.length; i++) {
      var mob = entities[i];
      if (mob && mob.kind === 'mob' && !mob.dead) {
        out.push(serializeMob(mob));
      }
    }
    return out;
  }
  V.serializeMobs = serializeMobs;

  function deserializeMobs(list) {
    var out = [];
    if (!Array.isArray(list)) return out;
    for (var i = 0; i < list.length; i++) {
      var mob = deserializeMob(list[i]);
      if (mob) out.push(mob);
    }
    /* 避免 id 衝突 */
    for (var j = 0; j < out.length; j++) {
      if (out[j].id >= nextMobId) nextMobId = out[j].id + 1;
    }
    return out;
  }
  V.deserializeMobs = deserializeMobs;

  /* ================================================================
   * 26. 查詢與說明（UI / 圖鑑用）
   * ================================================================ */

  function describeMob(mobOrType) {
    var type = typeof mobOrType === 'string' ? mobOrType : mobOrType.type;
    var d = mobDef(type);
    if (!d) return null;
    var hostileZh = d.hostile === 'hostile' ? '敵對'
      : d.hostile === 'neutral' ? '中立' : '被動';
    var lines = [];
    lines.push(d.zh + '（' + type + '）— ' + hostileZh);
    lines.push('生命 ' + d.health + '　傷害 ' + d.damage +
      '　速度 ' + d.speed + '　經驗 ' + d.xp[0] +
      (d.xp[1] > d.xp[0] ? '~' + d.xp[1] : ''));
    if (d.drops.length > 0) {
      lines.push('掉落：' + d.drops.map(function (dropSpec) {
        return dropSpec.id + ' x' + dropSpec.min + '~' + dropSpec.max +
          (dropSpec.chance < 1
            ? '（' + Math.round(dropSpec.chance * 100) + '%）' : '');
      }).join('、'));
    }
    var flagZh = {
      flying: '飛行', swimming: '游泳', aquatic: '水生', undead: '不死',
      burnsInSunlight: '日曬燃燒', explodes: '爆炸', shoots: '遠程射擊',
      ranged: '遠程', teleports: '傳送', splits: '分裂', climbs: '爬牆',
      leaps: '跳撲', healsSelf: '自我治療', tameable: '可馴服',
      rideable: '可騎乘', shearable: '可剪毛', milkable: '可擠奶',
      pollinates: '授粉', trades: '可交易', boss: 'Boss',
      fireImmune: '免疫火焰', packAggro: '群體仇恨'
    };
    var traits = [];
    for (var flag in flagZh) {
      if (d.flags[flag]) traits.push(flagZh[flag]);
    }
    if (traits.length > 0) lines.push('特性：' + traits.join('、'));
    lines.push('生成：' + spawnDescription(d));
    if (typeof mobOrType === 'object' && mobOrType) {
      var mob = mobOrType;
      lines.push('目前生命 ' + Math.ceil(mob.health) + '/' + mob.maxHealth +
        '　狀態 ' + mob.state +
        (mob.baby ? '　幼年' : '') +
        (mob.tamed ? '　已馴服' : '') +
        (mob.nameTag ? '　名稱 ' + mob.nameTag : ''));
      if (mob.variant && mob.variant.professionZh) {
        lines.push('職業：' + mob.variant.professionZh);
      }
      if (mob.variant && mob.variant.woolColor) {
        lines.push('羊毛顏色：' + mob.variant.woolColor);
      }
    }
    return lines.join('\n');
  }
  V.describeMob = describeMob;

  function spawnDescription(d) {
    var rule = d.spawn;
    var parts = [];
    if (rule.biomes.indexOf('*') !== -1) parts.push('多數生態域');
    else parts.push(rule.biomes.join('/'));
    if (rule.time === 'day') parts.push('白天');
    else if (rule.time === 'night') parts.push('夜晚');
    parts.push('光照 ' + rule.light[0] + '~' + rule.light[1]);
    if (rule.blockBelow === 'grass') parts.push('草地上');
    else if (rule.blockBelow === 'water') parts.push('水中');
    else if (rule.blockBelow === 'sand') parts.push('沙灘');
    if (rule.group[1] > 1) {
      parts.push('群體 ' + rule.group[0] + '~' + rule.group[1]);
    }
    return parts.join('、');
  }
  V.spawnDescription = spawnDescription;

  function mobInfo(type) {
    var d = mobDef(type);
    if (!d) return null;
    return {
      type: type, zh: d.zh, hostile: d.hostile, category: d.category,
      health: d.health, damage: d.damage, speed: d.speed,
      width: d.width, height: d.height, xp: d.xp.slice(),
      drops: deepClone(d.drops), spawn: deepClone(d.spawn),
      sounds: deepClone(d.sounds), flags: deepClone(d.flags),
      modelPlan: d.model.plan, modelParts: d.model.parts.length,
      description: describeMob(type)
    };
  }
  V.mobInfo = mobInfo;

  function nearestMob(entities, x, y, z, maxDist, predicate) {
    var best = null;
    var bestD2 = (maxDist || 32) * (maxDist || 32);
    for (var i = 0; i < entities.length; i++) {
      var mob = entities[i];
      if (!mob || mob.kind !== 'mob' || mob.dead) continue;
      if (predicate && !predicate(mob)) continue;
      var d2 = dist2(x, y, z, mob.x, mob.y, mob.z);
      if (d2 < bestD2) {
        bestD2 = d2;
        best = mob;
      }
    }
    return best;
  }
  V.nearestMob = nearestMob;

  /* 驗證定義表完整性（整合測試用） */
  function validateMobDefs() {
    var problems = [];
    var required = ['pig', 'cow', 'sheep', 'chicken', 'rabbit', 'horse',
      'donkey', 'wolf', 'cat', 'ocelot', 'fox', 'bee', 'turtle', 'squid',
      'cod', 'salmon', 'villager', 'wandering_trader', 'iron_golem',
      'snow_golem', 'spider', 'enderman', 'piglin', 'llama', 'polar_bear',
      'zombie', 'skeleton', 'creeper', 'cave_spider', 'witch', 'slime',
      'magma_cube', 'blaze', 'ghast', 'phantom', 'drowned', 'husk',
      'stray', 'pillager', 'vindicator', 'evoker', 'ravager', 'warden',
      'ender_dragon', 'wither'];
    for (var i = 0; i < required.length; i++) {
      if (!MOBS[required[i]]) problems.push('缺少生物：' + required[i]);
    }
    for (var type in MOBS) {
      var d = MOBS[type];
      if (!d.zh) problems.push(type + ' 缺中文名');
      if (!(d.health > 0)) problems.push(type + ' 血量異常');
      if (!(d.width > 0) || !(d.height > 0)) {
        problems.push(type + ' 尺寸異常');
      }
      if (!d.model || !d.model.parts || d.model.parts.length === 0) {
        problems.push(type + ' 缺模型部位');
      }
      if (!d.sounds || !d.sounds.hurt || !d.sounds.death) {
        problems.push(type + ' 缺音效');
      }
      for (var j = 0; j < d.drops.length; j++) {
        var dropSpec = d.drops[j];
        if (dropSpec.min > dropSpec.max) {
          problems.push(type + ' 掉落數量異常：' + dropSpec.id);
        }
        if (dropSpec.chance <= 0 || dropSpec.chance > 1) {
          problems.push(type + ' 掉落機率異常：' + dropSpec.id);
        }
      }
    }
    return problems;
  }
  V.validateMobDefs = validateMobDefs;

  V.MOB_COUNT = V.MOB_TYPES.length;
})();
