/* WhiskyBoss Everything — Voxelcraft 紅石 lite (voxel-redstone.js)
 * 載入順序:voxel-blocks → voxel-gen → voxel-world → voxel-physics →
 *   voxel-craft → voxel-redstone → voxel-mobs → voxel-player →
 *   voxel-render → voxel-ui。本檔在其他模組缺席時仍可獨立載入與測試:
 *   世界存取一律走防禦式轉接層(getBlock/setBlock/getMeta/setMeta,
 *   或 Map 形式的 world.blocks / world.meta),事件推入 world.events。
 *
 * ================= meta 位元契約(本檔定義,渲染/UI 請照此讀) =================
 * redstone_wire (51): meta = 目前訊號強度 0..15(整顆 byte 只放強度)。
 * lever         (52): bit0 = 開啟;bits1-2 = 朝向 facing(0..3,拉桿面朝外,
 *                     附著方塊在反方向);bit3 = 開啟狀態鏡像(與 bit0 同步,
 *                     相容 voxel-world/render 以 bit3 讀開關的舊約定;
 *                     外部只改 bit3 時本檔會同步回 bit0);
 *                     bit4 = 附著於天花板(朝下)標記。
 * button        (56): bit0 = 被按下;bits1-2 = facing;bit3 = 按下鏡像
 *                     (同上相容約定);bit4 = 木質(按壓較久,15 tick;
 *                     石質 10 tick)。
 * pressure_plate(55): bit0 = 被踩下;bit1 = 石質(只感應玩家/生物),
 *                     0 = 木質(任何實體含掉落物都感應)。
 * redstone_torch(57): bit0 = 點亮。火把是反相器:輸入端有訊號時熄滅。
 *                     燃盡(burnout)鎖定狀態存在 world._torchBurnout,
 *                     不佔 meta。
 * repeater      (58): bits0-1 = 延遲檔位 0..3(實際延遲 1..4 紅石 tick,
 *                     即 2..8 遊戲 tick);bits2-3 = facing = 輸出方向
 *                     (訊號由背面進入、正面輸出);bit4 = 目前輸出中;
 *                     bit5 = 比較器模式(comparator-lite);
 *                     bit6 = 偵測器模式(observer-lite,此時 facing =
 *                     觀測方向,輸出在反方向);bit7 = 比較器減法模式
 *                     (0 = 比較模式)。比較器輸出強度 0..15 另存
 *                     world._redstoneLevels[key],meta 只存「有無輸出」。
 * redstone_lamp (53): bit0 = 點亮(發光 15;熄滅 0)。meta 變更即觸發
 *                     world.markDirty / 變更清單,供世界重算光照。
 * piston        (54): bits0-2 = facing(0..5,含上下);bit3 = 已伸出;
 *                     bit4 = 黏性活塞;bit5 = 活塞頭(伸出時佔據前方一格
 *                     的同一 id 方塊,渲染請依此畫推桿/頭部)。
 * door          (47): bit0 = 開啟;bit1 = 上半部(0 = 下半部);
 *                     bits2-3 = facing;bit4 = 地板門變體(trapdoor-lite,
 *                     單格,不需要上下配對)。
 * tnt           (32): bit0 = 已點燃(引信進行中);爆炸由世界模組處理,
 *                     本檔只排程 'tnt_explode' 事件(或呼叫 V.primeTnt)。
 * barrel        (98): bits0-2 = facing(發射器-lite 的噴出方向);
 *                     bit3 = 上一 tick 供電邊緣記憶的鏡像(除錯用)。
 * chest         (30): bits0-2 = facing(投擲器-lite 的噴出方向,預設朝下
 *                     以 facing=5 表示);其餘位元保留給世界模組。
 * bookshelf     (27): 音符盒-lite。bits0-4 = 音高索引+1(1..25 對應
 *                     五聲音階 25 音;0 = 未設定,依位置雜湊決定);
 *                     樂器音色由下方方塊決定。
 * lantern(96)/campfire(97)/glowstone(34): 被動光源,不受紅石開關
 *                     (簡化,見檔尾限制說明)。
 *
 * ================= 供電模型(強/弱充能簡化版) =================
 * - 訊號源(開啟的拉桿/按鈕/壓力板/點亮的火把/輸出中的中繼器・比較器・
 *   偵測器)輸出強度 15(比較器輸出其計算強度 0..15)。
 * - 紅石線每走一格衰減 1;斜坡連接:線可沿實心方塊側面上下一格,
 *   但被實心方塊「切斷」時不連(上方被壓住不能往上、側面被擋不能往下)。
 * - 強充能:拉桿/按鈕/壓力板相鄰的導電實心方塊、被中繼器正面指向的
 *   導電方塊、火把正上方的導電方塊,視為強充能;強充能方塊可再供電給
 *   相鄰的紅石線與裝置。
 * - 弱充能:紅石線相鄰的導電實心方塊為弱充能;弱充能方塊可啟動相鄰
 *   裝置(燈/門/活塞/火把輸入端等),但不能再供電給相鄰紅石線,
 *   也不能傳給下一個實心方塊(不串聯)。
 * - 簡化點:拉桿/按鈕/壓力板對「所有」相鄰導電方塊都強充能,不分
 *   附著面(原版只強充能附著的那一塊);火把不供電給正下方;
 *   紅石線不供電給正下方的裝置;活塞含準連接(quasi-connectivity):
 *   活塞正上方一格若會被供電,活塞也視為供電。
 * - 火把輸入端:相鄰訊號源(拉桿/按鈕/壓力板/中繼器正面)或相鄰
 *   已充能導電方塊(弱/強皆可)會使火把熄滅;紅石線本身不直接
 *   熄滅相鄰火把(須經導電方塊),這正是 NOT 閘的接法。
 *
 * ================= tick 模型 =================
 * 遊戲 tick = 1/20 秒;紅石 tick = 2 遊戲 tick = 0.1 秒。
 * V.tickRedstone(world, dt):dt > 0.5 視為遊戲 tick 數(voxel-world
 * 每 tick 呼叫 tickRedstone(world, 1));dt <= 0.5 視為秒。
 * 明確版本:V.tickRedstoneTicks(world, n) / V.tickRedstoneSeconds。
 * V.advanceTicks(world, n) 以遊戲 tick 推進(測試/電路模擬器用)。排程佇列存在
 * world._redstoneQueue(條目 {due,type,x,y,z,value}),不依賴
 * world.scheduledTicks;若世界有 scheduledTicks 也不重複登記,
 * 避免雙重觸發。按鈕自動釋放、中繼器/比較器延遲、偵測器脈衝、
 * 火把燃盡恢復、TNT 引信都在此佇列處理。
 */
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var V = KOS.voxel || (KOS.voxel = {});

  /* ================= 方塊 id(與 voxel-blocks/world 共享契約) ================= */
  var ID = {
    air: 0, stone: 1, grass: 2, dirt: 3, cobblestone: 4, planks: 5,
    log: 6, leaves: 7, sand: 8, gravel: 9, glass: 10, bedrock: 11,
    water: 12, lava: 13, redstone_ore: 18, sandstone: 21, ice: 23,
    brick: 25, stone_brick: 26, bookshelf: 27, crafting_table: 28,
    furnace: 29, chest: 30, torch: 31, tnt: 32, obsidian: 33,
    glowstone: 34, wool: 35, pumpkin: 36, melon: 37, door: 47,
    slab: 50, redstone_wire: 51, lever: 52, redstone_lamp: 53,
    piston: 54, pressure_plate: 55, button: 56, redstone_torch: 57,
    repeater: 58, iron_block: 67, gold_block: 68, diamond_block: 69,
    quartz_block: 66, sea_lantern: 84, lantern: 96, campfire: 97,
    barrel: 98, honey_block: 101, slime_block: 102,
    crying_obsidian: 105, shroomlight: 110, clay: 24, concrete: 82,
    netherrack: 64, warped_planks: 108, crimson_planks: 109,
    bone_block: 86
  };
  /* 若 blocks/world 模組已提供權威 id 表,以其為準(防禦式同步) */
  if (V.ID && typeof V.ID === 'object') {
    Object.keys(ID).forEach(function (name) {
      if (typeof V.ID[name] === 'number') ID[name] = V.ID[name];
    });
  }
  var AIR = ID.air, WIRE = ID.redstone_wire, LEVER = ID.lever,
    LAMP = ID.redstone_lamp, PISTON = ID.piston, PLATE = ID.pressure_plate,
    BUTTON = ID.button, RTORCH = ID.redstone_torch, REPEATER = ID.repeater,
    DOOR = ID.door, TNT = ID.tnt, OBSIDIAN = ID.obsidian,
    BEDROCK = ID.bedrock, BARREL = ID.barrel, CHEST = ID.chest,
    FURNACE = ID.furnace, BOOKSHELF = ID.bookshelf, SLIME = ID.slime_block;

  /* ================= 方向契約 =================
   * 0=北(-z) 1=南(+z) 2=西(-x) 3=東(+x) 4=上(+y) 5=下(-y)。
   * opposite = facing ^ 1(與 voxel-world 的 oppositeFace 一致)。 */
  var DIRS = [
    { x: 0, y: 0, z: -1, name: 'north', zh: '北' },
    { x: 0, y: 0, z: 1, name: 'south', zh: '南' },
    { x: -1, y: 0, z: 0, name: 'west', zh: '西' },
    { x: 1, y: 0, z: 0, name: 'east', zh: '東' },
    { x: 0, y: 1, z: 0, name: 'up', zh: '上' },
    { x: 0, y: -1, z: 0, name: 'down', zh: '下' }
  ];
  var HORIZ = [0, 1, 2, 3];
  V.DIRS = DIRS;
  V.REDSTONE_ID = ID;

  var MAX_POWER = 15;
  var MAX_WIRES = 8192;        /* 單次重算的紅石線網路上限(防失控) */
  var MAX_SETTLE = 32;         /* 火把/活塞連鎖的安定迭代上限 */
  var MAX_PUSH = 12;           /* 活塞最多推動方塊數 */
  var TICKS_PER_SECOND = 20;
  var BUTTON_TICKS = 10;       /* 石質按鈕按壓時間(遊戲 tick) */
  var BUTTON_TICKS_WOOD = 15;  /* 木質按鈕 */
  var OBSERVER_PULSE_TICKS = 2;
  var TNT_FUSE_TICKS = 80;
  var TORCH_BURNOUT_WINDOW = 60;   /* 60 tick 內切換次數上限 */
  var TORCH_BURNOUT_LIMIT = 8;
  var TORCH_BURNOUT_COOLDOWN = 60;

  /* ================= 小工具 ================= */
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function clampPower(v) {
    v = Math.floor(Number(v) || 0);
    return v < 0 ? 0 : (v > MAX_POWER ? MAX_POWER : v);
  }
  function key(x, y, z) { return x + ',' + y + ',' + z; }
  function parseKey(k) {
    var p = String(k).split(',');
    return { x: +p[0] || 0, y: +p[1] || 0, z: +p[2] || 0 };
  }
  function pos(x, y, z) { return { x: x, y: y, z: z }; }
  function addDir(p, facing, dist) {
    var d = DIRS[facing] || DIRS[0];
    var n = (dist === undefined) ? 1 : dist;
    return { x: p.x + d.x * n, y: p.y + d.y * n, z: p.z + d.z * n };
  }
  function opposite(facing) { return (facing | 0) ^ 1; }
  function isHoriz(facing) { return facing >= 0 && facing <= 3; }
  /* 水平朝向順時針旋轉 90°(由上往下看):北→東→南→西 */
  var ROT_CW = { 0: 3, 3: 1, 1: 2, 2: 0, 4: 4, 5: 5 };
  var ROT_CCW = { 0: 2, 2: 1, 1: 3, 3: 0, 4: 4, 5: 5 };
  function rotateFacing(facing, turns) {
    var f = facing | 0;
    var t = ((turns | 0) % 4 + 4) % 4;
    for (var i = 0; i < t; i++) f = ROT_CW[f];
    return f;
  }
  /* 鏡像:axis='x' 表示左右翻轉(東西互換);axis='z' 表示前後翻轉 */
  function mirrorFacing(facing, axis) {
    if (axis === 'x') {
      if (facing === 2) return 3;
      if (facing === 3) return 2;
      return facing;
    }
    if (facing === 0) return 1;
    if (facing === 1) return 0;
    return facing;
  }
  function facingFromDelta(dx, dy, dz) {
    if (Math.abs(dy) >= Math.abs(dx) && Math.abs(dy) >= Math.abs(dz) && dy !== 0) {
      return dy > 0 ? 4 : 5;
    }
    if (Math.abs(dx) >= Math.abs(dz)) return dx >= 0 ? 3 : 2;
    return dz >= 0 ? 1 : 0;
  }
  function facingName(facing) {
    var d = DIRS[facing];
    return d ? d.name : 'north';
  }
  function facingZh(facing) {
    var d = DIRS[facing];
    return d ? d.zh : '北';
  }
  /* 由 yaw(度,0=南、順時針?)或字串解析朝向;UI 傳什麼都能吃 */
  function parseFacing(v, fallback) {
    if (typeof v === 'number' && isFinite(v)) {
      var f = Math.floor(v);
      return (f >= 0 && f <= 5) ? f : (fallback || 0);
    }
    if (typeof v === 'string') {
      var s = v.toLowerCase();
      for (var i = 0; i < DIRS.length; i++) {
        if (DIRS[i].name === s || DIRS[i].zh === v) return i;
      }
      if (s === 'n') return 0;
      if (s === 's') return 1;
      if (s === 'w') return 2;
      if (s === 'e') return 3;
      if (s === 'u') return 4;
      if (s === 'd') return 5;
    }
    if (v && typeof v === 'object' && ('x' in v || 'z' in v)) {
      return facingFromDelta(v.x || 0, v.y || 0, v.z || 0);
    }
    return (fallback === undefined) ? 0 : fallback;
  }
  function hashPos(x, y, z) {
    var h = (x * 374761393 + y * 668265263 + z * 2147483647) | 0;
    h = (h ^ (h >> 13)) | 0;
    h = Math.imul(h, 1274126177);
    return ((h ^ (h >> 16)) >>> 0);
  }

  /* ================= meta 存取子(契約的程式化版本) ================= */
  function wirePowerOf(meta) { return clampPower(meta & 15); }
  function leverOn(meta) { return !!(meta & 1); }
  function leverFacing(meta) { return (meta >> 1) & 3; }
  function makeLeverMeta(on, facing, ceiling) {
    return (on ? 9 : 0) | ((parseFacing(facing) & 3) << 1) |
      (ceiling ? 16 : 0);
  }
  function buttonPressed(meta) { return !!(meta & 1); }
  function buttonFacing(meta) { return (meta >> 1) & 3; }
  function buttonWooden(meta) { return !!(meta & 16); }
  function makeButtonMeta(pressed, facing, wooden) {
    return (pressed ? 9 : 0) | ((parseFacing(facing) & 3) << 1) |
      (wooden ? 16 : 0);
  }
  function platePressed(meta) { return !!(meta & 1); }
  function plateStone(meta) { return !!(meta & 2); }
  function makePlateMeta(pressed, stone) {
    return (pressed ? 1 : 0) | (stone ? 2 : 0);
  }
  function torchLit(meta) { return !!(meta & 1); }
  function repeaterDelay(meta) { return ((meta & 3) + 1); } /* 1..4 紅石 tick */
  function repeaterFacing(meta) { return (meta >> 2) & 3; }
  function repeaterPowered(meta) { return !!(meta & 16); }
  function isComparatorMeta(meta) { return !!(meta & 32); }
  function isObserverMeta(meta) { return !!(meta & 64); }
  function comparatorSubtract(meta) { return !!(meta & 128); }
  function makeRepeaterMeta(opts) {
    opts = opts || {};
    var delay = clamp(Math.floor(opts.delay || 1), 1, 4);
    var m = (delay - 1) | ((parseFacing(opts.facing) & 3) << 2);
    if (opts.powered) m |= 16;
    if (opts.comparator) m |= 32;
    if (opts.observer) m |= 64;
    if (opts.subtract) m |= 128;
    return m & 255;
  }
  function lampLit(meta) { return !!(meta & 1); }
  function pistonFacing(meta) { return meta & 7; }
  function pistonExtended(meta) { return !!(meta & 8); }
  function pistonSticky(meta) { return !!(meta & 16); }
  function pistonHead(meta) { return !!(meta & 32); }
  function makePistonMeta(opts) {
    opts = opts || {};
    var m = parseFacing(opts.facing, 3) & 7;
    if (opts.extended) m |= 8;
    if (opts.sticky) m |= 16;
    if (opts.head) m |= 32;
    return m & 255;
  }
  function doorOpen(meta) { return !!(meta & 1); }
  function doorTop(meta) { return !!(meta & 2); }
  function doorFacing(meta) { return (meta >> 2) & 3; }
  function doorTrapdoor(meta) { return !!(meta & 16); }
  function makeDoorMeta(opts) {
    opts = opts || {};
    var m = (opts.open ? 1 : 0) | (opts.top ? 2 : 0) |
      ((parseFacing(opts.facing) & 3) << 2);
    if (opts.trapdoor) m |= 16;
    return m & 255;
  }
  function containerFacing(meta) { return meta & 7; }

  /* ================= 元件目錄(zh-TW,供 UI/圖鑑/提示使用) ================= */
  var COMPONENT_INFO = [
    { key: 'redstone_wire', id: WIRE, zh: '紅石線', en: 'Redstone Wire',
      role: 'conductor', delayTicks: 0, movable: 'breaks',
      desc: '傳遞訊號,每格衰減 1,最遠 15 格;可沿實心方塊側面上下斜坡連接。',
      input: '相鄰訊號源或強充能方塊', output: '相鄰裝置與弱充能方塊',
      recipe: ['紅石粉 ×1'] },
    { key: 'lever', id: LEVER, zh: '拉桿', en: 'Lever',
      role: 'source', delayTicks: 0, movable: 'breaks',
      desc: '手動開關,開啟時持續輸出強度 15,並強充能相鄰導電方塊。',
      input: '玩家點擊切換', output: '強度 15(持續)',
      recipe: ['木棒 ×1', '鵝卵石 ×1'] },
    { key: 'button', id: BUTTON, zh: '按鈕', en: 'Button',
      role: 'source', delayTicks: 0, movable: 'breaks',
      desc: '按下後輸出 15,石質 10 tick、木質 15 tick 後自動彈回。',
      input: '玩家點擊', output: '強度 15(短脈衝)',
      recipe: ['石頭 ×1(石質)', '木板 ×1(木質)'] },
    { key: 'pressure_plate', id: PLATE, zh: '壓力板', en: 'Pressure Plate',
      role: 'source', delayTicks: 0, movable: 'breaks',
      desc: '實體踩上時輸出 15;木質感應任何實體,石質只感應玩家與生物。',
      input: '實體站上', output: '強度 15(踩住期間)',
      recipe: ['木板 ×2(木質)', '石頭 ×2(石質)'] },
    { key: 'redstone_torch', id: RTORCH, zh: '紅石火把', en: 'Redstone Torch',
      role: 'inverter', delayTicks: 2, movable: 'breaks',
      desc: '反相器:平常點亮輸出 15,輸入端(相鄰充能方塊或訊號源)有訊號時熄滅;快速閃爍會燃盡鎖定。',
      input: '相鄰充能方塊/訊號源', output: '強度 15(熄滅時 0),兼發光 7',
      recipe: ['紅石粉 ×1', '木棒 ×1'] },
    { key: 'repeater', id: REPEATER, zh: '紅石中繼器', en: 'Repeater',
      role: 'delay', delayTicks: 2, movable: 'breaks',
      desc: '單向放大訊號至 15,延遲 1~4 紅石 tick 可調;側面被另一中繼器正面指向時鎖定輸出。',
      input: '背面', output: '正面強度 15',
      recipe: ['紅石火把 ×2', '紅石粉 ×1', '石頭 ×3'] },
    { key: 'comparator', id: REPEATER, zh: '紅石比較器', en: 'Comparator',
      role: 'sensor', delayTicks: 2, movable: 'breaks', variant: 'comparator',
      desc: '中繼器變體(meta bit5):讀取背面容器裝填程度輸出 0~15;比較模式需背面≥側面,減法模式輸出背面−側面。',
      input: '背面容器/訊號 + 側面訊號', output: '正面 0~15',
      recipe: ['紅石火把 ×3', '石英 ×1', '石頭 ×3'] },
    { key: 'observer', id: REPEATER, zh: '偵測器', en: 'Observer',
      role: 'sensor', delayTicks: 0, movable: 'breaks', variant: 'observer',
      desc: '中繼器變體(meta bit6):觀測面前的方塊變化,變化時在背面輸出 2 tick 脈衝。',
      input: '觀測方向的方塊變化', output: '反方向強度 15 脈衝',
      recipe: ['鵝卵石 ×6', '紅石粉 ×2', '石英 ×1'] },
    { key: 'redstone_lamp', id: LAMP, zh: '紅石燈', en: 'Redstone Lamp',
      role: 'sink', delayTicks: 0, movable: 'push',
      desc: '供電時點亮並發光 15,斷電即熄滅;本身是導電實心方塊。',
      input: '任意相鄰訊號', output: '光照 15',
      recipe: ['螢光石 ×1', '紅石粉 ×4'] },
    { key: 'piston', id: PISTON, zh: '活塞', en: 'Piston',
      role: 'actuator', delayTicks: 0, movable: 'block',
      desc: '供電時伸出,最多推動前方 12 個方塊;黑曜石/基岩/伸出中的活塞/容器不可推動。含準連接。',
      input: '任意相鄰訊號(含正上方準連接)', output: '推動方塊與實體',
      recipe: ['木板 ×3', '鵝卵石 ×4', '鐵錠 ×1', '紅石粉 ×1'] },
    { key: 'sticky_piston', id: PISTON, zh: '黏性活塞', en: 'Sticky Piston',
      role: 'actuator', delayTicks: 0, movable: 'block', variant: 'sticky',
      desc: '活塞變體(meta bit4):收回時把活塞頭前方一個方塊拉回。',
      input: '任意相鄰訊號', output: '推動 + 拉回方塊',
      recipe: ['活塞 ×1', '史萊姆球 ×1'] },
    { key: 'door', id: DOOR, zh: '門', en: 'Door',
      role: 'sink', delayTicks: 0, movable: 'breaks',
      desc: '上下兩格配對;供電時開啟,斷電關閉,也可手動開關(供電時以訊號為準)。',
      input: '任意相鄰訊號(任一半部)', output: '開/關',
      recipe: ['木板 ×6'] },
    { key: 'trapdoor', id: DOOR, zh: '地板門', en: 'Trapdoor',
      role: 'sink', delayTicks: 0, movable: 'breaks', variant: 'trapdoor',
      desc: '門變體(meta bit4):單格,供電開啟。',
      input: '任意相鄰訊號', output: '開/關',
      recipe: ['木板 ×6'] },
    { key: 'tnt', id: TNT, zh: 'TNT', en: 'TNT',
      role: 'sink', delayTicks: 0, movable: 'push',
      desc: '供電上升緣點燃引信(80 tick),之後由世界模組引爆。',
      input: '任意相鄰訊號(上升緣)', output: '爆炸事件',
      recipe: ['火藥 ×5', '沙 ×4'] },
    { key: 'barrel', id: BARREL, zh: '木桶(發射器-lite)', en: 'Barrel / Dispenser-lite',
      role: 'actuator', delayTicks: 0, movable: 'block',
      desc: '供電上升緣朝 facing 噴出容器內一件物品(事件交由世界生成實體)。',
      input: '任意相鄰訊號(上升緣)', output: '噴出物品事件',
      recipe: ['木板 ×6', '木台階 ×2'] },
    { key: 'chest', id: CHEST, zh: '箱子(投擲器-lite)', en: 'Chest / Dropper-lite',
      role: 'actuator', delayTicks: 0, movable: 'block',
      desc: '供電上升緣朝 facing(預設向下)投出一件物品;也是比較器可讀取的容器。',
      input: '任意相鄰訊號(上升緣)', output: '投出物品事件',
      recipe: ['木板 ×8'] },
    { key: 'bookshelf', id: BOOKSHELF, zh: '書櫃(音符盒-lite)', en: 'Bookshelf / Note Block-lite',
      role: 'sink', delayTicks: 0, movable: 'push',
      desc: '供電上升緣發聲;音高為五聲音階,音色由下方方塊材質決定。',
      input: '任意相鄰訊號(上升緣)', output: '音符事件',
      recipe: ['木板 ×6', '書 ×3'] },
    { key: 'slime_block', id: SLIME, zh: '黏液塊', en: 'Slime Block',
      role: 'conductor', delayTicks: 0, movable: 'push',
      desc: '被活塞推動時黏住相鄰方塊一起移動(簡化版群組推動);本身不導電。',
      input: '活塞推動', output: '帶動相鄰方塊',
      recipe: ['史萊姆球 ×9'] },
    { key: 'lantern', id: ID.lantern, zh: '燈籠', en: 'Lantern',
      role: 'passive', delayTicks: 0, movable: 'breaks',
      desc: '被動光源(發光 15),紅石不能開關(簡化)。',
      input: '無', output: '光照 15', recipe: ['鐵粒 ×8', '火把 ×1'] },
    { key: 'campfire', id: ID.campfire, zh: '營火', en: 'Campfire',
      role: 'passive', delayTicks: 0, movable: 'breaks',
      desc: '被動光源(發光 15),紅石不能開關(簡化)。',
      input: '無', output: '光照 15',
      recipe: ['原木 ×3', '木棒 ×3', '煤炭 ×1'] }
  ];
  var INFO_BY_ID = {};
  var INFO_BY_KEY = {};
  COMPONENT_INFO.forEach(function (info) {
    INFO_BY_KEY[info.key] = info;
    if (!info.variant) INFO_BY_ID[info.id] = info;
  });
  function redstoneName(id, meta) {
    meta = meta || 0;
    if (id === REPEATER && isObserverMeta(meta)) return '偵測器';
    if (id === REPEATER && isComparatorMeta(meta)) return '紅石比較器';
    if (id === PISTON && pistonSticky(meta)) {
      return pistonHead(meta) ? '黏性活塞頭' : '黏性活塞';
    }
    if (id === PISTON && pistonHead(meta)) return '活塞頭';
    if (id === DOOR && doorTrapdoor(meta)) return '地板門';
    if (id === PLATE) return plateStone(meta) ? '石質壓力板' : '木質壓力板';
    if (id === BUTTON) return buttonWooden(meta) ? '木質按鈕' : '石質按鈕';
    var info = INFO_BY_ID[id];
    if (info) return info.zh;
    if (typeof V.blockZh === 'function') {
      try { return V.blockZh(id); } catch (e) { /* 落入退路 */ }
    }
    return '方塊 ' + id;
  }
  function componentInfo(idOrKey, meta) {
    if (typeof idOrKey === 'string') return INFO_BY_KEY[idOrKey] || null;
    if (idOrKey === REPEATER && meta !== undefined) {
      if (isObserverMeta(meta)) return INFO_BY_KEY.observer;
      if (isComparatorMeta(meta)) return INFO_BY_KEY.comparator;
    }
    if (idOrKey === PISTON && meta !== undefined && pistonSticky(meta)) {
      return INFO_BY_KEY.sticky_piston;
    }
    if (idOrKey === DOOR && meta !== undefined && doorTrapdoor(meta)) {
      return INFO_BY_KEY.trapdoor;
    }
    return INFO_BY_ID[idOrKey] || null;
  }

  /* ================= 世界存取轉接層(防禦式) =================
   * 支援三種世界形狀:
   * 1) voxel-world:world.getBlock/setBlock(x,y,z,id,meta)/getMeta/setMeta
   * 2) Map 形狀:world.blocks = Map<'x,y,z', id|{id,meta}>,world.meta 同理
   * 3) 純物件:world.blocks = {'x,y,z': id}
   * setBlock 可能觸發世界自己的 onBlockChange;本檔以
   * world._redstoneUpdating 旗標防重入,重入的更新先排入 pending。 */
  function mapGet(container, k) {
    if (!container) return undefined;
    if (typeof container.get === 'function') return container.get(k);
    return container[k];
  }
  function mapSet(container, k, v) {
    if (!container) return false;
    if (typeof container.set === 'function') { container.set(k, v); return true; }
    container[k] = v;
    return true;
  }
  function mapDelete(container, k) {
    if (!container) return;
    if (typeof container.delete === 'function') container.delete(k);
    else delete container[k];
  }
  function wb(world, x, y, z) {
    if (!world) return AIR;
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    if (typeof world.getBlock === 'function') {
      var v = world.getBlock(x, y, z);
      if (v && typeof v === 'object') return v.id | 0;
      return (typeof v === 'number') ? (v | 0) : AIR;
    }
    var raw = mapGet(world.blocks, key(x, y, z));
    if (raw && typeof raw === 'object') return raw.id | 0;
    return (typeof raw === 'number') ? (raw | 0) : AIR;
  }
  function wm(world, x, y, z) {
    if (!world) return 0;
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    if (typeof world.getMeta === 'function') {
      return (world.getMeta(x, y, z) | 0) & 255;
    }
    var raw = mapGet(world.blocks, key(x, y, z));
    if (raw && typeof raw === 'object' && typeof raw.meta === 'number') {
      return raw.meta & 255;
    }
    var m = mapGet(world.meta, key(x, y, z));
    return (typeof m === 'number') ? (m & 255) : 0;
  }
  function recordChange(world, x, y, z, prevId, prevMeta, id, meta, type) {
    var list = world && world._redstoneChanges;
    if (Array.isArray(list)) {
      list.push({
        x: x, y: y, z: z, prevId: prevId, prevMeta: prevMeta,
        id: id, meta: meta, type: type || 'block'
      });
    }
    markDirty(world, x, y, z);
  }
  function markDirty(world, x, y, z) {
    if (!world) return;
    try {
      if (typeof world.markDirty === 'function') world.markDirty(x, y, z);
      else if (typeof V.markDirty === 'function') V.markDirty(world, x, y, z);
    } catch (e) { /* 渲染通知失敗不應中斷模擬 */ }
  }
  /* 設定方塊+meta;回傳是否真的有變化 */
  function setB(world, x, y, z, id, meta, type) {
    if (!world) return false;
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    meta = (meta || 0) & 255;
    var prevId = wb(world, x, y, z);
    var prevMeta = wm(world, x, y, z);
    if (prevId === id && prevMeta === meta) return false;
    if (typeof world.setBlock === 'function') {
      world.setBlock(x, y, z, id, meta);
      /* 有些世界實作的 setBlock 不收 meta,補一次 setMeta 對齊 */
      if (typeof world.setMeta === 'function' &&
          wm(world, x, y, z) !== meta && wb(world, x, y, z) === id) {
        world.setMeta(x, y, z, meta);
      }
    } else {
      if (!world.blocks) world.blocks = new Map();
      if (id === AIR) {
        mapDelete(world.blocks, key(x, y, z));
        mapDelete(world.meta, key(x, y, z));
      } else {
        mapSet(world.blocks, key(x, y, z), id);
        if (!world.meta) world.meta = new Map();
        mapSet(world.meta, key(x, y, z), meta);
      }
    }
    recordChange(world, x, y, z, prevId, prevMeta, id, meta, type);
    return true;
  }
  /* 只改 meta(紅石線強度、燈開關等高頻路徑) */
  function setM(world, x, y, z, meta, type) {
    if (!world) return false;
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    meta = (meta || 0) & 255;
    var id = wb(world, x, y, z);
    var prevMeta = wm(world, x, y, z);
    if (prevMeta === meta) return false;
    if (typeof world.setMeta === 'function') {
      world.setMeta(x, y, z, meta);
    } else if (typeof world.setBlock === 'function') {
      world.setBlock(x, y, z, id, meta);
    } else {
      if (!world.meta) world.meta = new Map();
      mapSet(world.meta, key(x, y, z), meta);
    }
    recordChange(world, x, y, z, id, prevMeta, id, meta, type || 'meta');
    return true;
  }
  function pushEvent(world, ev) {
    if (!world) return ev;
    if (!Array.isArray(world.events)) world.events = [];
    ev.tick = worldTick(world);
    world.events.push(ev);
    if (world.events.length > 8192) {
      world.events.splice(0, world.events.length - 8192);
    }
    if (KOS.bus && typeof KOS.bus.emit === 'function') {
      try { KOS.bus.emit('voxel:redstone', ev); } catch (e) { /* 忽略 */ }
    }
    return ev;
  }
  function worldTick(world) {
    if (!world) return 0;
    if (typeof world._redstoneTick !== 'number') world._redstoneTick = 0;
    return world._redstoneTick;
  }
  function blockEntityAt(world, x, y, z) {
    if (!world || !world.blockEntities) return null;
    var be = mapGet(world.blockEntities, key(x, y, z));
    return (be && typeof be === 'object') ? be : null;
  }
  function ensureState(world) {
    if (!world._redstoneQueue) world._redstoneQueue = [];
    if (!world._redstoneEdge) world._redstoneEdge = {};
    if (!world._redstoneLevels) world._redstoneLevels = {};
    if (!world._torchHistory) world._torchHistory = {};
    if (!world._torchBurnout) world._torchBurnout = {};
    if (!world._pressedPlates) world._pressedPlates = {};
    if (!world._observerWatch) world._observerWatch = {};
    if (typeof world._redstoneTick !== 'number') world._redstoneTick = 0;
    if (typeof world._redstoneAcc !== 'number') world._redstoneAcc = 0;
    return world;
  }

  /* ================= 方塊分類 ================= */
  var NON_SOLID = {};
  [AIR, WIRE, LEVER, PLATE, BUTTON, RTORCH, REPEATER, DOOR,
   ID.water, ID.lava, ID.lantern, ID.campfire, ID.torch].forEach(function (id) {
    NON_SOLID[id] = true;
  });
  var NON_CONDUCTIVE = {};
  [AIR, WIRE, LEVER, PLATE, BUTTON, RTORCH, REPEATER, DOOR, ID.glass,
   ID.leaves, ID.ice, SLIME, ID.glowstone, ID.sea_lantern, ID.water,
   ID.lava, ID.lantern, ID.campfire, ID.torch, ID.slab].forEach(function (id) {
    NON_CONDUCTIVE[id] = true;
  });
  /* 容器/方塊實體:活塞不可推動 */
  var TILE_ENTITIES = {};
  [CHEST, FURNACE, BARREL].forEach(function (id) { TILE_ENTITIES[id] = true; });
  /* 附著型元件:被活塞推到時破壞掉落,而非被推動 */
  var ATTACHMENTS = {};
  [WIRE, LEVER, BUTTON, PLATE, RTORCH, REPEATER, DOOR,
   ID.lantern, ID.campfire, ID.torch].forEach(function (id) {
    ATTACHMENTS[id] = true;
  });
  var SOURCE_IDS = {};
  [LEVER, BUTTON, PLATE, RTORCH, REPEATER].forEach(function (id) {
    SOURCE_IDS[id] = true;
  });
  var DEVICE_IDS = {};
  [LAMP, PISTON, DOOR, TNT, BARREL, CHEST, BOOKSHELF,
   RTORCH, REPEATER].forEach(function (id) { DEVICE_IDS[id] = true; });

  function blockDefOf(id) {
    if (typeof V.blockDef === 'function') {
      try { return V.blockDef(id) || null; } catch (e) { return null; }
    }
    if (Array.isArray(V.BLOCKS)) return V.BLOCKS[id] || null;
    return null;
  }
  function isSolidId(id) {
    if (!id) return false;
    if (typeof V.isSolidId === 'function') {
      try { return !!V.isSolidId(id); } catch (e) { /* 落入退路 */ }
    }
    var def = blockDefOf(id);
    if (def && def.solid !== undefined) return !!def.solid;
    return !NON_SOLID[id];
  }
  function isOpaqueId(id) {
    if (!id) return false;
    if (typeof V.isOpaqueId === 'function') {
      try { return !!V.isOpaqueId(id); } catch (e) { /* 落入退路 */ }
    }
    var def = blockDefOf(id);
    if (def && def.opaque !== undefined) return !!def.opaque;
    return isSolidId(id) && id !== ID.glass && id !== ID.leaves;
  }
  /* 導電 = 實心不透明且不在非導電表;未知方塊預設導電(多數建材如此) */
  function isConductiveId(id) {
    if (!id || NON_CONDUCTIVE[id]) return false;
    var def = blockDefOf(id);
    if (def) {
      if (def.conductive !== undefined) return !!def.conductive;
      if (def.opaque === false) return false;
      if (def.solid === false) return false;
    }
    return isSolidId(id);
  }
  function isSourceId(id) { return !!SOURCE_IDS[id]; }
  function isDeviceId(id) { return !!DEVICE_IDS[id]; }
  function isAttachmentId(id) { return !!ATTACHMENTS[id]; }
  function isTileEntityId(id) { return !!TILE_ENTITIES[id]; }
  function isImmovableId(id, meta) {
    if (id === BEDROCK || id === OBSIDIAN || id === ID.crying_obsidian) {
      return true;
    }
    if (TILE_ENTITIES[id]) return true;
    if (id === PISTON && (pistonExtended(meta || 0) || pistonHead(meta || 0))) {
      return true;
    }
    var def = blockDefOf(id);
    if (def && def.push === 'block') return true;
    return false;
  }
  /* 發光強度(供渲染/世界重算光照;世界若有 emissionOf 以其為準但
   * 紅石燈/火把依本檔 meta 契約覆寫) */
  function lightEmission(id, meta) {
    meta = meta || 0;
    if (id === LAMP) return lampLit(meta) ? 15 : 0;
    if (id === RTORCH) return torchLit(meta) ? 7 : 0;
    if (id === ID.glowstone || id === ID.sea_lantern ||
        id === ID.lantern || id === ID.campfire ||
        id === ID.shroomlight) return 15;
    if (id === ID.lava) return 15;
    if (id === FURNACE) return (meta & 8) ? 13 : 0;
    if (id === ID.torch) return 14;
    if (id === ID.crying_obsidian) return 10;
    if (typeof V.emissionOf === 'function') {
      try {
        var v = V.emissionOf(id, meta);
        if (typeof v === 'number') return clamp(v, 0, 15);
      } catch (e) { /* 落入退路 */ }
    }
    return 0;
  }

  /* ================= 供電判定 =================
   * powerFromCell:from 格對 to 格輸出的強度(方向性)。
   * 這是整個供電模型的核心,其他查詢都由它組合。 */
  function repeaterOutputLevel(world, x, y, z, meta) {
    if (!repeaterPowered(meta)) return 0;
    if (isComparatorMeta(meta) && !isObserverMeta(meta)) {
      var lv = world && world._redstoneLevels
        ? world._redstoneLevels[key(x, y, z)] : undefined;
      return (typeof lv === 'number') ? clampPower(lv) : MAX_POWER;
    }
    return MAX_POWER;
  }
  /* 中繼器/比較器的輸出方向;偵測器輸出在觀測方向的反面 */
  function repeaterOutputFacing(meta) {
    var f = repeaterFacing(meta);
    return isObserverMeta(meta) ? opposite(f) : f;
  }
  function powerFromCell(world, fx, fy, fz, tx, ty, tz, opts) {
    opts = opts || {};
    var id = wb(world, fx, fy, fz);
    if (!id) return 0;
    var meta = wm(world, fx, fy, fz);
    if (id === WIRE) {
      if (opts.excludeWire) return 0;
      /* 紅石線不供電給正下方裝置(簡化) */
      if (ty === fy - 1 && tx === fx && tz === fz) return 0;
      return wirePowerOf(meta);
    }
    if (id === LEVER) return leverOn(meta) ? MAX_POWER : 0;
    if (id === BUTTON) return buttonPressed(meta) ? MAX_POWER : 0;
    if (id === PLATE) return platePressed(meta) ? MAX_POWER : 0;
    if (id === RTORCH) {
      if (!torchLit(meta)) return 0;
      /* 火把不供電給正下方 */
      if (ty === fy - 1 && tx === fx && tz === fz) return 0;
      return MAX_POWER;
    }
    if (id === REPEATER) {
      var out = repeaterOutputFacing(meta);
      var d = DIRS[out];
      if (fx + d.x === tx && fy === ty && fz + d.z === tz) {
        return repeaterOutputLevel(world, fx, fy, fz, meta);
      }
      return 0;
    }
    if (isConductiveId(id)) {
      /* 導電方塊對相鄰裝置輸出其充能強度;但對相鄰導電方塊不串聯,
       * 對紅石線只認強充能(由呼叫端以 opts 區分)。 */
      if (opts.strongOnly) {
        return strongPowerLevel(world, fx, fy, fz, opts.excludeKey);
      }
      var targetId = wb(world, tx, ty, tz);
      if (isConductiveId(targetId) && !opts.allowSolidChain) return 0;
      return solidPowerLevel(world, fx, fy, fz, opts.excludeKey);
    }
    return 0;
  }
  /* 導電方塊的強充能強度:拉桿/按鈕/壓力板相鄰、中繼器正面指向、
   * 火把正下方(火把強充能其上方方塊)。excludeKey 用於排除
   * 「自己造成的充能」(火把輸入端判定防自回授)。 */
  function strongPowerLevel(world, x, y, z, excludeKey) {
    if (!isConductiveId(wb(world, x, y, z))) return 0;
    var best = 0;
    for (var i = 0; i < DIRS.length; i++) {
      var d = DIRS[i];
      var nx = x + d.x, ny = y + d.y, nz = z + d.z;
      if (excludeKey && key(nx, ny, nz) === excludeKey) continue;
      var id = wb(world, nx, ny, nz);
      var meta = wm(world, nx, ny, nz);
      if (id === LEVER && leverOn(meta)) best = MAX_POWER;
      else if (id === BUTTON && buttonPressed(meta)) best = MAX_POWER;
      else if (id === PLATE && platePressed(meta)) best = MAX_POWER;
      else if (id === RTORCH && torchLit(meta) && ny === y - 1) {
        best = MAX_POWER; /* 火把在正下方 */
      } else if (id === REPEATER) {
        var out = repeaterOutputFacing(meta);
        var od = DIRS[out];
        if (nx + od.x === x && ny === y && nz + od.z === z) {
          best = Math.max(best,
            repeaterOutputLevel(world, nx, ny, nz, meta));
        }
      }
      if (best >= MAX_POWER) break;
    }
    return best;
  }
  /* 導電方塊的總充能(強或弱):弱充能來自相鄰紅石線與火把側面。 */
  function solidPowerLevel(world, x, y, z, excludeKey) {
    if (!isConductiveId(wb(world, x, y, z))) return 0;
    var best = strongPowerLevel(world, x, y, z, excludeKey);
    if (best >= MAX_POWER) return best;
    for (var i = 0; i < DIRS.length; i++) {
      var d = DIRS[i];
      var nx = x + d.x, ny = y + d.y, nz = z + d.z;
      if (excludeKey && key(nx, ny, nz) === excludeKey) continue;
      var id = wb(world, nx, ny, nz);
      var meta = wm(world, nx, ny, nz);
      if (id === WIRE) {
        best = Math.max(best, wirePowerOf(meta));
      } else if (id === RTORCH && torchLit(meta) && ny !== y + 1) {
        /* 火把弱充能相鄰方塊(正上方是強充能,已在上面處理;
         * 火把在方塊正上方時不回充下方方塊) */
        best = Math.max(best, MAX_POWER);
      }
      if (best >= MAX_POWER) break;
    }
    return best;
  }
  function isStronglyPowered(world, x, y, z) {
    return strongPowerLevel(world, x, y, z) > 0;
  }
  function isWeaklyPowered(world, x, y, z) {
    return solidPowerLevel(world, x, y, z) > 0 &&
      strongPowerLevel(world, x, y, z) === 0;
  }
  /* 某格受到的最強輸入訊號(裝置是否啟動看這個)。
   * 紅石線本身回傳其 meta 強度。opts.excludeKey 排除某來源格;
   * opts.excludeWire 供火把輸入端使用。 */
  function getPower(world, x, y, z, opts) {
    opts = opts || {};
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    var id = wb(world, x, y, z);
    if (id === WIRE && !opts.ignoreSelfWire) {
      return wirePowerOf(wm(world, x, y, z));
    }
    var best = 0;
    for (var i = 0; i < DIRS.length; i++) {
      var d = DIRS[i];
      var nx = x + d.x, ny = y + d.y, nz = z + d.z;
      if (opts.excludeKey && key(nx, ny, nz) === opts.excludeKey) continue;
      var p = powerFromCell(world, nx, ny, nz, x, y, z, opts);
      if (p > best) best = p;
      if (best >= MAX_POWER) break;
    }
    return best;
  }
  function isPowered(world, x, y, z) {
    return getPower(world, x, y, z) > 0;
  }
  /* 火把輸入端強度:相鄰訊號源(不含紅石線、不含其他火把)或
   * 相鄰已充能導電方塊。排除火把自己造成的充能,避免自回授。 */
  function torchInputPower(world, x, y, z) {
    var selfKey = key(x, y, z);
    var best = 0;
    for (var i = 0; i < DIRS.length; i++) {
      var d = DIRS[i];
      var nx = x + d.x, ny = y + d.y, nz = z + d.z;
      var id = wb(world, nx, ny, nz);
      var meta = wm(world, nx, ny, nz);
      if (id === LEVER && leverOn(meta)) best = MAX_POWER;
      else if (id === BUTTON && buttonPressed(meta)) best = MAX_POWER;
      else if (id === PLATE && platePressed(meta)) best = MAX_POWER;
      else if (id === REPEATER) {
        var out = repeaterOutputFacing(meta);
        var od = DIRS[out];
        if (nx + od.x === x && ny === y && nz + od.z === z) {
          best = Math.max(best,
            repeaterOutputLevel(world, nx, ny, nz, meta));
        }
      } else if (isConductiveId(id)) {
        best = Math.max(best, solidPowerLevel(world, nx, ny, nz, selfKey));
      }
      if (best >= MAX_POWER) break;
    }
    return best;
  }
  /* 中繼器/比較器背面輸入強度(比較器讀容器時另行處理) */
  function repeaterBackPower(world, x, y, z, meta) {
    var f = repeaterFacing(meta);
    var back = addDir(pos(x, y, z), opposite(f));
    return powerFromCell(world, back.x, back.y, back.z, x, y, z, {});
  }
  /* 中繼器側面輸入:回傳 {left, right, max, lockedBy}。
   * 鎖定只認「另一中繼器/比較器正面指向側面」。 */
  function repeaterSidePower(world, x, y, z, meta) {
    var f = repeaterFacing(meta);
    var leftFacing = rotateFacing(f, 3);  /* 面向輸出方向時的左手邊 */
    var rightFacing = rotateFacing(f, 1);
    var sides = [leftFacing, rightFacing];
    var result = { left: 0, right: 0, max: 0, lockedBy: null };
    for (var i = 0; i < 2; i++) {
      var cell = addDir(pos(x, y, z), sides[i]);
      var p = powerFromCell(world, cell.x, cell.y, cell.z, x, y, z, {});
      if (i === 0) result.left = p; else result.right = p;
      if (p > result.max) result.max = p;
      var cid = wb(world, cell.x, cell.y, cell.z);
      if (cid === REPEATER && p > 0) {
        result.lockedBy = { x: cell.x, y: cell.y, z: cell.z };
      }
    }
    return result;
  }
  /* 供電來源明細(除錯/UI 顯示「為什麼這格有電」) */
  function inspectPower(world, x, y, z) {
    var id = wb(world, x, y, z);
    var meta = wm(world, x, y, z);
    var sources = [];
    for (var i = 0; i < DIRS.length; i++) {
      var d = DIRS[i];
      var nx = x + d.x, ny = y + d.y, nz = z + d.z;
      var nid = wb(world, nx, ny, nz);
      if (!nid) continue;
      var p = powerFromCell(world, nx, ny, nz, x, y, z, {});
      if (p > 0) {
        sources.push({
          x: nx, y: ny, z: nz, id: nid,
          name: redstoneName(nid, wm(world, nx, ny, nz)),
          from: facingZh(opposite(i)), power: p,
          strong: isConductiveId(nid)
            ? strongPowerLevel(world, nx, ny, nz) > 0 : undefined
        });
      }
    }
    sources.sort(function (a, b) { return b.power - a.power; });
    return {
      x: x, y: y, z: z, id: id, meta: meta,
      name: redstoneName(id, meta),
      power: getPower(world, x, y, z),
      powered: getPower(world, x, y, z) > 0,
      strong: isConductiveId(id) ? strongPowerLevel(world, x, y, z) : 0,
      weak: isConductiveId(id) ? solidPowerLevel(world, x, y, z) : 0,
      sources: sources
    };
  }
  function describeBlock(world, x, y, z) {
    var id = wb(world, x, y, z);
    var meta = wm(world, x, y, z);
    var name = redstoneName(id, meta);
    var parts = [name + ' (' + x + ', ' + y + ', ' + z + ')'];
    if (id === WIRE) parts.push('訊號強度 ' + wirePowerOf(meta) + '/15');
    else if (id === LEVER) parts.push(leverOn(meta) ? '開啟' : '關閉');
    else if (id === BUTTON) parts.push(buttonPressed(meta) ? '按下中' : '未按下');
    else if (id === PLATE) parts.push(platePressed(meta) ? '被踩下' : '未觸發');
    else if (id === RTORCH) {
      parts.push(torchLit(meta) ? '點亮(輸出 15)' : '熄滅');
      parts.push('輸入端強度 ' + torchInputPower(world, x, y, z));
      if (isTorchBurnedOut(world, x, y, z)) parts.push('燃盡鎖定中');
    } else if (id === REPEATER) {
      if (isObserverMeta(meta)) {
        parts.push('觀測' + facingZh(repeaterFacing(meta)) + '方');
        parts.push(repeaterPowered(meta) ? '脈衝輸出中' : '待機');
      } else if (isComparatorMeta(meta)) {
        parts.push(comparatorSubtract(meta) ? '減法模式' : '比較模式');
        parts.push('輸出強度 ' + repeaterOutputLevel(world, x, y, z, meta));
      } else {
        parts.push('延遲 ' + repeaterDelay(meta) + ' 紅石 tick');
        parts.push('輸出朝' + facingZh(repeaterFacing(meta)));
        parts.push(repeaterPowered(meta) ? '輸出中' : '無輸出');
      }
    } else if (id === LAMP) parts.push(lampLit(meta) ? '點亮' : '熄滅');
    else if (id === PISTON) {
      parts.push('朝' + facingZh(pistonFacing(meta)));
      parts.push(pistonHead(meta) ? '活塞頭'
        : (pistonExtended(meta) ? '已伸出' : '已收回'));
    } else if (id === DOOR) {
      parts.push(doorOpen(meta) ? '開啟' : '關閉');
      if (!doorTrapdoor(meta)) parts.push(doorTop(meta) ? '上半部' : '下半部');
    } else if (id === TNT) parts.push((meta & 1) ? '引信點燃中' : '未點燃');
    else {
      var p = getPower(world, x, y, z);
      if (p > 0) parts.push('受電強度 ' + p);
    }
    return parts.join(' · ');
  }

  /* ================= 紅石線網路 =================
   * 連接規則:同高度水平相鄰;斜坡上下一格(沿實心方塊側面),
   * 但往上連接時正上方不可有不透明實心方塊壓住(切斷),
   * 往下連接時側面同高度不可有不透明實心方塊擋住(切斷);
   * 正上/正下方的線直接相連(簡化,方便堆疊測試)。 */
  function wireNeighbors(world, x, y, z) {
    var out = [];
    var i, d, nx, nz;
    for (i = 0; i < HORIZ.length; i++) {
      d = DIRS[HORIZ[i]];
      nx = x + d.x; nz = z + d.z;
      if (wb(world, nx, y, nz) === WIRE) out.push(pos(nx, y, nz));
      /* 往上斜坡:相鄰格是實心支撐、其上有線、自己正上方未被壓住 */
      if (wb(world, nx, y + 1, nz) === WIRE &&
          isSolidId(wb(world, nx, y, nz)) &&
          !isOpaqueId(wb(world, x, y + 1, z))) {
        out.push(pos(nx, y + 1, nz));
      }
      /* 往下斜坡:相鄰格下方有線、相鄰格本身未被實心方塊擋住 */
      if (wb(world, nx, y - 1, nz) === WIRE &&
          !isOpaqueId(wb(world, nx, y, nz))) {
        out.push(pos(nx, y - 1, nz));
      }
    }
    if (wb(world, x, y + 1, z) === WIRE) out.push(pos(x, y + 1, z));
    if (wb(world, x, y - 1, z) === WIRE) out.push(pos(x, y - 1, z));
    return out;
  }
  /* 紅石線在各方向的連接形狀(渲染用):回傳每方向是否連接與連接高度 */
  function wireConnections(world, x, y, z) {
    var conn = {};
    var any = false;
    HORIZ.forEach(function (f) {
      var d = DIRS[f];
      var nx = x + d.x, nz = z + d.z;
      var level = null;
      if (wb(world, nx, y, nz) === WIRE) level = 0;
      else if (wb(world, nx, y + 1, nz) === WIRE &&
               isSolidId(wb(world, nx, y, nz)) &&
               !isOpaqueId(wb(world, x, y + 1, z))) level = 1;
      else if (wb(world, nx, y - 1, nz) === WIRE &&
               !isOpaqueId(wb(world, nx, y, nz))) level = -1;
      else {
        /* 連到裝置/訊號源也算視覺連接(線會朝該方向伸出) */
        var nid = wb(world, nx, y, nz);
        if (isDeviceId(nid) || isSourceId(nid) || nid === LAMP) level = 0;
        else if (isConductiveId(nid) &&
                 wb(world, nx, y + 1, nz) === WIRE) level = 1;
      }
      conn[DIRS[f].name] = level;
      if (level !== null) any = true;
    });
    conn.up = wb(world, x, y + 1, z) === WIRE;
    conn.down = wb(world, x, y - 1, z) === WIRE;
    var count = HORIZ.filter(function (f) {
      return conn[DIRS[f].name] !== null;
    }).length;
    var shape = 'dot';
    if (count === 1) shape = 'end';
    else if (count === 2) {
      var straight = (conn.north !== null && conn.south !== null) ||
        (conn.east !== null && conn.west !== null);
      shape = straight ? 'straight' : 'corner';
    } else if (count === 3) shape = 'tee';
    else if (count === 4) shape = 'cross';
    conn.shape = shape;
    conn.count = count;
    conn.any = any;
    conn.power = wirePowerOf(wm(world, x, y, z));
    return conn;
  }
  /* 從種子位置收集受影響的整片紅石線網路(有界 BFS)。
   * 種子本身與其鄰居(含斜坡位置)若是線都納入,這樣移除一格線
   * 把網路切成兩半時,兩半都會被重算。 */
  function collectWires(world, seeds) {
    var map = new Map();
    var stack = [];
    function tryAdd(x, y, z) {
      var k = key(x, y, z);
      if (map.has(k)) return;
      if (wb(world, x, y, z) !== WIRE) return;
      if (map.size >= MAX_WIRES) return;
      var p = pos(x, y, z);
      map.set(k, p);
      stack.push(p);
    }
    seeds.forEach(function (s) {
      tryAdd(s.x, s.y, s.z);
      DIRS.forEach(function (d) {
        var nx = s.x + d.x, ny = s.y + d.y, nz = s.z + d.z;
        tryAdd(nx, ny, nz);
        /* 種子旁邊是訊號源/裝置/導電方塊時,其另一側的線也屬受影響
         * 範圍(例如拉桿 → 火把 → 線、線 → 石頭 → 火把 → 線);
         * 不同線段即使同批重算,傳播仍只沿線連接,不會互相串電。 */
        var nid = wb(world, nx, ny, nz);
        if (isSourceId(nid) || isDeviceId(nid) || isConductiveId(nid)) {
          DIRS.forEach(function (d2) {
            tryAdd(nx + d2.x, ny + d2.y, nz + d2.z);
          });
        }
      });
      HORIZ.forEach(function (f) {
        var d = DIRS[f];
        tryAdd(s.x + d.x, s.y + 1, s.z + d.z);
        tryAdd(s.x + d.x, s.y - 1, s.z + d.z);
      });
    });
    var truncated = false;
    while (stack.length) {
      var cur = stack.pop();
      var neighbors = wireNeighbors(world, cur.x, cur.y, cur.z);
      for (var i = 0; i < neighbors.length; i++) {
        var n = neighbors[i];
        var k = key(n.x, n.y, n.z);
        if (!map.has(k)) {
          if (map.size >= MAX_WIRES) { truncated = true; continue; }
          map.set(k, n);
          stack.push(n);
        }
      }
    }
    return { map: map, truncated: truncated };
  }
  /* 單格紅石線從「非線來源」得到的初始強度:
   * 相鄰訊號源直接供電;相鄰導電方塊只認強充能。 */
  function wireInitialPower(world, x, y, z) {
    var best = 0;
    for (var i = 0; i < DIRS.length; i++) {
      var d = DIRS[i];
      var nx = x + d.x, ny = y + d.y, nz = z + d.z;
      var p = powerFromCell(world, nx, ny, nz, x, y, z,
        { excludeWire: true, strongOnly: true });
      if (p > best) best = p;
      if (best >= MAX_POWER) break;
    }
    return best;
  }
  /* 多源衰減傳播:桶式優先佇列(Dial 演算法),強度 15→0 逐桶處理,
   * 每跨一格線 -1。回傳 Map<key, power>。 */
  function computeWirePowers(world, wireMap) {
    var powers = new Map();
    var buckets = [];
    var i;
    for (i = 0; i <= MAX_POWER; i++) buckets.push([]);
    wireMap.forEach(function (p, k) {
      var init = wireInitialPower(world, p.x, p.y, p.z);
      powers.set(k, init);
      if (init > 0) buckets[init].push(p);
    });
    for (var level = MAX_POWER; level >= 1; level--) {
      var bucket = buckets[level];
      while (bucket.length) {
        var cur = bucket.pop();
        var curPower = powers.get(key(cur.x, cur.y, cur.z)) || 0;
        if (curPower !== level) continue; /* 已被更高強度更新過 */
        var next = level - 1;
        if (next <= 0) continue;
        var neighbors = wireNeighbors(world, cur.x, cur.y, cur.z);
        for (i = 0; i < neighbors.length; i++) {
          var n = neighbors[i];
          var nk = key(n.x, n.y, n.z);
          if (!wireMap.has(nk)) continue;
          if ((powers.get(nk) || 0) < next) {
            powers.set(nk, next);
            buckets[next].push(n);
          }
        }
      }
    }
    return powers;
  }
  function applyWirePowers(world, wireMap, powers) {
    var changed = 0;
    wireMap.forEach(function (p, k) {
      var want = powers.get(k) || 0;
      if (wirePowerOf(wm(world, p.x, p.y, p.z)) !== want) {
        if (setM(world, p.x, p.y, p.z, want, 'wire')) changed++;
      }
    });
    return changed;
  }
  /* 收集需要評估的裝置:線與種子的鄰居,以及「導電方塊後面」的裝置
   * (例如線 → 石頭 → 火把/活塞)。 */
  function collectDevices(world, seeds, wireMap) {
    var found = new Map();
    function consider(x, y, z) {
      var id = wb(world, x, y, z);
      if (isDeviceId(id)) {
        var k = key(x, y, z);
        if (!found.has(k)) found.set(k, pos(x, y, z));
      }
    }
    function scanAround(p) {
      consider(p.x, p.y, p.z);
      DIRS.forEach(function (d) {
        var nx = p.x + d.x, ny = p.y + d.y, nz = p.z + d.z;
        consider(nx, ny, nz);
        if (isConductiveId(wb(world, nx, ny, nz))) {
          DIRS.forEach(function (d2) {
            consider(nx + d2.x, ny + d2.y, nz + d2.z);
          });
        }
      });
    }
    seeds.forEach(scanAround);
    wireMap.forEach(scanAround);
    var list = Array.from(found.values());
    list.sort(function (a, b) {
      return (a.y - b.y) || (a.z - b.z) || (a.x - b.x);
    });
    return list;
  }

  /* ================= 安定迴圈 / updateRedstone =================
   * 方塊變更後呼叫:重算受影響線網路 → 評估相鄰裝置(燈/門/活塞/
   * TNT/發射器/音符/火把/中繼器排程)。火把狀態改變或活塞推動方塊
   * 時再迭代一輪,直到安定或達上限(防無限迴圈;火把快速振盪另有
   * 燃盡保護)。回傳變更清單 [{x,y,z,prevId,prevMeta,id,meta,type}],
   * 供渲染重算光照/重繪;同時逐格呼叫 world.markDirty(若存在)。 */
  /* 外部模組(voxel-world interact)只切換拉桿/按鈕 bit3 時,
   * 把 bit0 同步成 bit3;本檔寫入永遠兩位一致,不會誤觸。 */
  function syncExternalSwitch(world, x, y, z) {
    var id = wb(world, x, y, z);
    if (id !== LEVER && id !== BUTTON) return false;
    var meta = wm(world, x, y, z);
    if (!!(meta & 1) === !!(meta & 8)) return false;
    var on = !!(meta & 8);
    setM(world, x, y, z, on ? (meta | 9) : (meta & ~9),
      id === LEVER ? 'lever' : 'button');
    if (id === BUTTON && on) {
      schedule(world,
        buttonWooden(meta) ? BUTTON_TICKS_WOOD : BUTTON_TICKS,
        'button_release', x, y, z);
    }
    pushEvent(world, {
      type: id === LEVER ? 'lever' : 'button_press',
      x: x, y: y, z: z, on: on, external: true
    });
    return true;
  }
  function settleAt(world, seed, opts) {
    syncExternalSwitch(world, seed.x, seed.y, seed.z);
    DIRS.forEach(function (d) {
      syncExternalSwitch(world, seed.x + d.x, seed.y + d.y, seed.z + d.z);
    });
    var seeds = [seed];
    var iterations = 0;
    var lastWireChanged = 0;
    for (var iter = 0; iter < MAX_SETTLE; iter++) {
      iterations++;
      var collected = collectWires(world, seeds);
      if (collected.truncated) {
        pushEvent(world, {
          type: 'redstone_truncated', x: seed.x, y: seed.y, z: seed.z,
          message: '紅石線網路超過 ' + MAX_WIRES + ' 格,僅重算部分'
        });
      }
      var powers = computeWirePowers(world, collected.map);
      lastWireChanged = applyWirePowers(world, collected.map, powers);
      var devices = collectDevices(world, seeds, collected.map);
      var result = evaluateDevices(world, devices, opts);
      if (result.extraSeeds && result.extraSeeds.length) {
        seeds = seeds.concat(result.extraSeeds);
      }
      if (!result.torchChanged && !result.pistonMoved) break;
      if (iter === MAX_SETTLE - 1) {
        pushEvent(world, {
          type: 'redstone_settle_limit', x: seed.x, y: seed.y, z: seed.z,
          message: '紅石連鎖達迭代上限,強制停止(可能為火把振盪迴路)'
        });
      }
    }
    return { iterations: iterations, wireChanged: lastWireChanged };
  }
  function updateRedstone(world, x, y, z, opts) {
    if (!world) return [];
    ensureState(world);
    opts = opts || {};
    var seed = pos(Math.floor(x), Math.floor(y), Math.floor(z));
    if (world._redstoneUpdating) {
      if (!world._redstonePending) world._redstonePending = [];
      if (world._redstonePending.length < 256) {
        world._redstonePending.push(seed);
      }
      return [];
    }
    world._redstoneUpdating = true;
    var prevChanges = world._redstoneChanges;
    var changes = [];
    world._redstoneChanges = changes;
    try {
      settleAt(world, seed, opts);
      var guard = 0;
      while (world._redstonePending && world._redstonePending.length &&
             guard < 64) {
        guard++;
        settleAt(world, world._redstonePending.shift(), opts);
      }
      if (world._redstonePending) world._redstonePending.length = 0;
    } finally {
      world._redstoneChanges = prevChanges;
      world._redstoneUpdating = false;
    }
    return changes;
  }
  /* 世界模組在玩家放置/破壞方塊後呼叫:先通知偵測器,再重算紅石。
   * 本檔內部造成的 meta 變更不會經過這裡,避免偵測器自激。 */
  function onBlockChanged(world, x, y, z, opts) {
    if (!world) return [];
    if (world._redstoneUpdating) {
      return updateRedstone(world, x, y, z, opts);
    }
    notifyBlockChange(world, x, y, z);
    return updateRedstone(world, x, y, z, opts);
  }
  /* voxel-world setBlock 的鄰居更新掛鉤:任何方塊變更都通知偵測器
   * 並重算紅石。本檔內部 setBlock 造成的重入會走 pending 佇列,
   * 安定後逐一處理(冪等,不會無限迴圈)。 */
  function onNeighborUpdate(world, x, y, z, oldId, newId) {
    if (!world) return [];
    if (world._redstoneUpdating) {
      return updateRedstone(world, x, y, z);
    }
    notifyBlockChange(world, x, y, z);
    return updateRedstone(world, x, y, z);
  }
  /* 全域重算(載入存檔後校正所有線強度):掃描指定範圍內的每個
   * 訊號源與線,逐一 update。範圍預設以原點為中心 64×64×64,
   * 大世界請傳入玩家周邊範圍。 */
  function refreshRegion(world, minX, minY, minZ, maxX, maxY, maxZ) {
    if (!world) return { updated: 0, changes: 0 };
    ensureState(world);
    var seen = {};
    var updated = 0;
    var totalChanges = 0;
    for (var y = minY; y <= maxY; y++) {
      for (var z = minZ; z <= maxZ; z++) {
        for (var x = minX; x <= maxX; x++) {
          var id = wb(world, x, y, z);
          if (id !== WIRE && !isSourceId(id) && !isDeviceId(id)) continue;
          var k = key(x, y, z);
          if (seen[k]) continue;
          /* 同一片線網路只重算一次:標記其所有線 */
          if (id === WIRE) {
            var collected = collectWires(world, [pos(x, y, z)]);
            collected.map.forEach(function (p) {
              seen[key(p.x, p.y, p.z)] = true;
            });
          }
          seen[k] = true;
          totalChanges += updateRedstone(world, x, y, z).length;
          updated++;
        }
      }
    }
    return { updated: updated, changes: totalChanges };
  }

  /* ================= 排程佇列與 tick =================
   * 佇列條目:{due(遊戲 tick), type, x, y, z, value, fn?}
   * type: button_release / repeater / observer_off / torch_wake /
   *       tnt_explode / custom。存在 world._redstoneQueue。 */
  function schedule(world, delayTicks, type, x, y, z, value, opts) {
    if (!world) return null;
    ensureState(world);
    opts = opts || {};
    var due = worldTick(world) + Math.max(0, Math.floor(delayTicks || 0));
    if (opts.dedupe !== false) {
      for (var i = 0; i < world._redstoneQueue.length; i++) {
        var e = world._redstoneQueue[i];
        if (e.type === type && e.x === x && e.y === y && e.z === z) {
          if (opts.keepDue) { e.value = value; return e; }
          e.due = due;
          e.value = value;
          if (opts.fn) e.fn = opts.fn;
          return e;
        }
      }
    }
    var entry = {
      due: due, type: type, x: x, y: y, z: z, value: value,
      fn: opts.fn || null
    };
    world._redstoneQueue.push(entry);
    return entry;
  }
  function findScheduled(world, type, x, y, z) {
    if (!world || !world._redstoneQueue) return null;
    for (var i = 0; i < world._redstoneQueue.length; i++) {
      var e = world._redstoneQueue[i];
      if (e.type === type && e.x === x && e.y === y && e.z === z) return e;
    }
    return null;
  }
  function cancelScheduled(world, type, x, y, z) {
    if (!world || !world._redstoneQueue) return 0;
    var before = world._redstoneQueue.length;
    world._redstoneQueue = world._redstoneQueue.filter(function (e) {
      return !(e.type === type && e.x === x && e.y === y && e.z === z);
    });
    return before - world._redstoneQueue.length;
  }
  function queueLength(world) {
    return (world && world._redstoneQueue)
      ? world._redstoneQueue.length : 0;
  }
  function processQueueEntry(world, entry) {
    var x = entry.x, y = entry.y, z = entry.z;
    var id = wb(world, x, y, z);
    var meta = wm(world, x, y, z);
    if (entry.type === 'button_release') {
      if (id === BUTTON && buttonPressed(meta)) {
        setM(world, x, y, z, meta & ~9, 'button');
        pushEvent(world, { type: 'button_release', x: x, y: y, z: z });
        updateRedstone(world, x, y, z);
      }
    } else if (entry.type === 'repeater') {
      if (id === REPEATER && !isObserverMeta(meta)) {
        applyRepeaterState(world, x, y, z);
      }
    } else if (entry.type === 'observer_off') {
      if (id === REPEATER && isObserverMeta(meta) && repeaterPowered(meta)) {
        setM(world, x, y, z, meta & ~16, 'observer');
        pushEvent(world, { type: 'observer_off', x: x, y: y, z: z });
        updateRedstone(world, x, y, z);
      }
    } else if (entry.type === 'torch_wake') {
      if (world._torchBurnout) delete world._torchBurnout[key(x, y, z)];
      if (world._torchHistory) delete world._torchHistory[key(x, y, z)];
      pushEvent(world, { type: 'torch_recovered', x: x, y: y, z: z });
      if (id === RTORCH) updateRedstone(world, x, y, z);
    } else if (entry.type === 'tnt_explode') {
      explodeTnt(world, x, y, z);
    } else if (entry.type === 'custom' && typeof entry.fn === 'function') {
      entry.fn(world, entry);
    }
  }
  /* 以遊戲 tick 推進 n 步:每步處理到期佇列 + 壓力板實體偵測 */
  function advanceTicks(world, n) {
    if (!world) return 0;
    ensureState(world);
    n = Math.max(0, Math.floor(n || 0));
    var processed = 0;
    for (var step = 0; step < n; step++) {
      world._redstoneTick++;
      var guard = 0;
      while (guard < 4096) {
        guard++;
        var dueIndex = -1;
        for (var i = 0; i < world._redstoneQueue.length; i++) {
          if (world._redstoneQueue[i].due <= world._redstoneTick) {
            dueIndex = i;
            break;
          }
        }
        if (dueIndex < 0) break;
        var entry = world._redstoneQueue.splice(dueIndex, 1)[0];
        processed++;
        processQueueEntry(world, entry);
      }
      if (Array.isArray(world.entities) && world.entities.length &&
          world._redstoneAutoPlates !== false) {
        updatePlates(world, world.entities);
      }
    }
    return processed;
  }
  /* dt > 0.5 視為遊戲 tick 數(world 每 tick 傳 1);dt <= 0.5 視為秒。
   * 單次最多補 200 tick 防卡頓跳變。 */
  function tickRedstone(world, dt) {
    if (!world) return 0;
    ensureState(world);
    if (dt === undefined || dt === null) dt = 1;
    dt = Math.max(0, Number(dt) || 0);
    if (dt > 0.5) {
      var tickCount = Math.min(200, Math.round(dt));
      if (tickCount > 0) advanceTicks(world, tickCount);
      return tickCount;
    }
    world._redstoneAcc += dt * TICKS_PER_SECOND;
    var ticks = Math.floor(world._redstoneAcc + 1e-9);
    if (ticks > 200) {
      ticks = 200;
      world._redstoneAcc = 0;
    } else {
      world._redstoneAcc -= ticks;
    }
    if (ticks > 0) advanceTicks(world, ticks);
    return ticks;
  }

  function tickRedstoneTicks(world, n) {
    return advanceTicks(world, Math.min(10000, Math.max(0, n || 0)));
  }
  function tickRedstoneSeconds(world, seconds) {
    seconds = Math.max(0, Number(seconds) || 0);
    /* 分段呼叫避開 dt>0.5 的 tick 判定 */
    var advanced = 0;
    while (seconds > 0) {
      var step = Math.min(0.5, seconds);
      advanced += tickRedstone(world, step);
      seconds -= step;
    }
    return advanced;
  }

  /* ================= 比較器容器讀取 =================
   * comparatorOutput(fill):fill 可為 0..1 比例、槽位陣列
   * [{id,count,maxStack}...]、或 {slots/items/inventory, fill/fullness}。
   * 規則同原版:空 = 0;有任何物品至少 1;全滿 = 15。 */
  function slotsFillRatio(slots) {
    if (!Array.isArray(slots) || !slots.length) return 0;
    var sum = 0;
    var counted = 0;
    slots.forEach(function (slot) {
      if (!slot) { counted++; return; }
      var count = (typeof slot.count === 'number') ? slot.count
        : (typeof slot.amount === 'number' ? slot.amount : 0);
      var max = (typeof slot.maxStack === 'number' && slot.maxStack > 0)
        ? slot.maxStack
        : (typeof slot.max === 'number' && slot.max > 0 ? slot.max : 64);
      var hasItem = count > 0 &&
        (slot.id === undefined || slot.id !== null && slot.id !== 0 ||
         slot.item !== undefined || slot.itemId !== undefined);
      if (hasItem) sum += clamp(count / max, 0, 1);
      counted++;
    });
    return counted ? clamp(sum / counted, 0, 1) : 0;
  }
  function comparatorOutput(fill) {
    var ratio;
    if (typeof fill === 'number') {
      ratio = (fill > 1) ? clamp(fill / 15, 0, 1) : clamp(fill, 0, 1);
      /* 大於 1 的數字視為已是強度 0..15,直接夾住回傳 */
      if (fill > 1) return clampPower(fill);
    } else if (Array.isArray(fill)) {
      ratio = slotsFillRatio(fill);
    } else if (fill && typeof fill === 'object') {
      if (typeof fill.fill === 'number') ratio = clamp(fill.fill, 0, 1);
      else if (typeof fill.fullness === 'number') {
        ratio = clamp(fill.fullness, 0, 1);
      } else if (Array.isArray(fill.slots)) ratio = slotsFillRatio(fill.slots);
      else if (Array.isArray(fill.items)) ratio = slotsFillRatio(fill.items);
      else if (Array.isArray(fill.inventory)) {
        ratio = slotsFillRatio(fill.inventory);
      } else ratio = 0;
    } else {
      ratio = 0;
    }
    if (ratio <= 0) return 0;
    return clampPower(Math.floor(ratio * 14) + 1);
  }
  function containerFillRatio(world, x, y, z) {
    var be = blockEntityAt(world, x, y, z);
    if (!be) return 0;
    if (typeof be.fill === 'number') return clamp(be.fill, 0, 1);
    if (typeof be.fullness === 'number') return clamp(be.fullness, 0, 1);
    if (Array.isArray(be.slots)) return slotsFillRatio(be.slots);
    if (Array.isArray(be.items)) return slotsFillRatio(be.items);
    if (Array.isArray(be.inventory)) return slotsFillRatio(be.inventory);
    return 0;
  }
  function containerFillLevel(world, x, y, z) {
    return comparatorOutput(containerFillRatio(world, x, y, z));
  }
  function isContainerId(id) {
    return id === CHEST || id === BARREL || id === FURNACE;
  }

  /* ================= 中繼器/比較器期望狀態 ================= */
  function repeaterDesired(world, x, y, z, meta) {
    var side = repeaterSidePower(world, x, y, z, meta);
    var back = repeaterBackPower(world, x, y, z, meta);
    var result = {
      powered: false, level: 0, input: back, side: side.max,
      locked: false, containerLevel: null
    };
    if (isObserverMeta(meta)) {
      result.powered = repeaterPowered(meta);
      result.level = result.powered ? MAX_POWER : 0;
      return result;
    }
    if (isComparatorMeta(meta)) {
      var f = repeaterFacing(meta);
      var backCell = addDir(pos(x, y, z), opposite(f));
      var backId = wb(world, backCell.x, backCell.y, backCell.z);
      if (isContainerId(backId) ||
          blockEntityAt(world, backCell.x, backCell.y, backCell.z)) {
        result.containerLevel =
          containerFillLevel(world, backCell.x, backCell.y, backCell.z);
        back = result.containerLevel;
        result.input = back;
      }
      if (comparatorSubtract(meta)) {
        result.level = clampPower(back - side.max);
      } else {
        result.level = (back >= side.max) ? clampPower(back) : 0;
      }
      result.powered = result.level > 0;
      return result;
    }
    /* 一般中繼器:側面被另一中繼器正面供電時鎖定(保持現狀) */
    if (side.lockedBy && side.max > 0) {
      result.locked = true;
      result.powered = repeaterPowered(meta);
      result.level = result.powered ? MAX_POWER : 0;
      return result;
    }
    result.powered = back > 0;
    result.level = result.powered ? MAX_POWER : 0;
    return result;
  }
  /* 延遲到期時套用中繼器/比較器輸出(以到期當下輸入為準) */
  function applyRepeaterState(world, x, y, z) {
    ensureState(world);
    var meta = wm(world, x, y, z);
    var desired = repeaterDesired(world, x, y, z, meta);
    if (desired.locked) return false;
    var k = key(x, y, z);
    var prevLevel = repeaterOutputLevel(world, x, y, z, meta);
    var newMeta = desired.powered ? (meta | 16) : (meta & ~16);
    var changed = false;
    if (newMeta !== meta) {
      setM(world, x, y, z, newMeta, 'repeater');
      changed = true;
    }
    if (isComparatorMeta(meta)) {
      if (world._redstoneLevels[k] !== desired.level) {
        world._redstoneLevels[k] = desired.level;
        changed = true;
      }
    }
    if (changed || prevLevel !== desired.level) {
      pushEvent(world, {
        type: isComparatorMeta(meta) ? 'comparator' : 'repeater',
        x: x, y: y, z: z, powered: desired.powered,
        level: desired.level, input: desired.input, side: desired.side
      });
      updateRedstone(world, x, y, z);
    }
    return changed;
  }

  /* ================= 火把燃盡保護 ================= */
  function isTorchBurnedOut(world, x, y, z) {
    if (!world || !world._torchBurnout) return false;
    var until = world._torchBurnout[key(x, y, z)];
    return typeof until === 'number' && until > worldTick(world);
  }
  /* 記錄一次火把切換;窗口內切換過多 → 燃盡鎖定並排程恢復。
   * 回傳 true 表示已燃盡(呼叫端應強制熄滅)。 */
  function noteTorchToggle(world, x, y, z) {
    ensureState(world);
    var k = key(x, y, z);
    var now = worldTick(world);
    var history = world._torchHistory[k] || [];
    history = history.filter(function (t) {
      return now - t < TORCH_BURNOUT_WINDOW;
    });
    history.push(now);
    world._torchHistory[k] = history;
    if (history.length >= TORCH_BURNOUT_LIMIT) {
      world._torchBurnout[k] = now + TORCH_BURNOUT_COOLDOWN;
      world._torchHistory[k] = [];
      schedule(world, TORCH_BURNOUT_COOLDOWN, 'torch_wake', x, y, z);
      pushEvent(world, {
        type: 'torch_burnout', x: x, y: y, z: z,
        message: '紅石火把燃盡,暫時鎖定熄滅'
      });
      return true;
    }
    return false;
  }

  /* ================= 上升緣記憶 ================= */
  function risingEdge(world, x, y, z, powered) {
    ensureState(world);
    var k = key(x, y, z);
    var prev = !!world._redstoneEdge[k];
    world._redstoneEdge[k] = !!powered;
    return !!powered && !prev;
  }
  function clearEdge(world, x, y, z) {
    if (world && world._redstoneEdge) {
      delete world._redstoneEdge[key(x, y, z)];
    }
    if (world && world._redstoneLevels) {
      delete world._redstoneLevels[key(x, y, z)];
    }
  }

  /* ================= 裝置評估(安定迴圈核心) ================= */
  function evaluateDevices(world, devices, opts) {
    opts = opts || {};
    ensureState(world);
    var result = {
      torchChanged: false, pistonMoved: false,
      extraSeeds: [], changed: 0
    };
    var processedDoors = {};
    devices.forEach(function (p) {
      if (opts.skipDeviceKey && key(p.x, p.y, p.z) === opts.skipDeviceKey) {
        return;
      }
      var id = wb(world, p.x, p.y, p.z);
      var meta = wm(world, p.x, p.y, p.z);
      if (!id) { clearEdge(world, p.x, p.y, p.z); return; }

      if (id === LAMP) {
        var lit = getPower(world, p.x, p.y, p.z) > 0;
        if (lit !== lampLit(meta)) {
          setM(world, p.x, p.y, p.z,
            lit ? (meta | 1) : (meta & ~1), 'lamp');
          result.changed++;
          pushEvent(world, {
            type: 'lamp', x: p.x, y: p.y, z: p.z, lit: lit,
            light: lit ? 15 : 0
          });
        }
        return;
      }

      if (id === DOOR) {
        var bottom = doorBottomPos(world, p.x, p.y, p.z);
        var bk = key(bottom.x, bottom.y, bottom.z);
        if (processedDoors[bk]) return;
        processedDoors[bk] = true;
        var doorPowered = getPower(world, bottom.x, bottom.y, bottom.z) > 0;
        if (!doorTrapdoor(wm(world, bottom.x, bottom.y, bottom.z))) {
          doorPowered = doorPowered ||
            getPower(world, bottom.x, bottom.y + 1, bottom.z) > 0;
        }
        if (setDoorOpen(world, bottom.x, bottom.y, bottom.z, doorPowered,
            { fromUpdate: true })) {
          result.changed++;
        }
        return;
      }

      if (id === PISTON) {
        if (pistonHead(meta)) return;
        /* 準連接:正上方一格受電也算供電 */
        var pistonPowered = getPower(world, p.x, p.y, p.z) > 0 ||
          getPower(world, p.x, p.y + 1, p.z) > 0;
        var blockedKey = key(p.x, p.y, p.z) + '#pistonBlocked';
        if (pistonPowered && !pistonExtended(meta)) {
          var ext = tryExtendPiston(world, p.x, p.y, p.z,
            { fromUpdate: true });
          if (ext.ok) {
            result.pistonMoved = true;
            result.changed++;
            result.extraSeeds.push(p);
            var front = addDir(p, pistonFacing(meta));
            result.extraSeeds.push(front);
            delete world._redstoneEdge[blockedKey];
          } else if (!world._redstoneEdge[blockedKey]) {
            world._redstoneEdge[blockedKey] = true;
            pushEvent(world, {
              type: 'piston_blocked', x: p.x, y: p.y, z: p.z,
              reason: ext.reason, message: ext.message
            });
          }
        } else if (!pistonPowered && pistonExtended(meta)) {
          var ret = retractPiston(world, p.x, p.y, p.z,
            { fromUpdate: true });
          if (ret.ok) {
            result.pistonMoved = true;
            result.changed++;
            result.extraSeeds.push(p);
          }
          delete world._redstoneEdge[blockedKey];
        } else if (!pistonPowered) {
          delete world._redstoneEdge[blockedKey];
        }
        return;
      }

      if (id === TNT) {
        var tntPowered = getPower(world, p.x, p.y, p.z) > 0;
        if (risingEdge(world, p.x, p.y, p.z, tntPowered) &&
            !(meta & 1)) {
          primeTntInternal(world, p.x, p.y, p.z);
          result.changed++;
        }
        return;
      }

      if (id === BARREL || id === CHEST) {
        var ejectPowered = getPower(world, p.x, p.y, p.z) > 0;
        if (risingEdge(world, p.x, p.y, p.z, ejectPowered)) {
          ejectFromContainer(world, p.x, p.y, p.z, id);
          result.changed++;
        }
        return;
      }

      if (id === BOOKSHELF) {
        var notePowered = getPower(world, p.x, p.y, p.z) > 0;
        if (risingEdge(world, p.x, p.y, p.z, notePowered)) {
          playNote(world, p.x, p.y, p.z);
          result.changed++;
        }
        return;
      }

      if (id === RTORCH) {
        var burned = isTorchBurnedOut(world, p.x, p.y, p.z);
        var desiredLit = !burned &&
          torchInputPower(world, p.x, p.y, p.z) === 0;
        if (desiredLit !== torchLit(meta)) {
          var nowBurned = noteTorchToggle(world, p.x, p.y, p.z);
          var finalLit = nowBurned ? false : desiredLit;
          if (finalLit !== torchLit(meta)) {
            setM(world, p.x, p.y, p.z,
              finalLit ? (meta | 1) : (meta & ~1), 'torch');
            result.torchChanged = true;
            result.changed++;
            result.extraSeeds.push(p);
            pushEvent(world, {
              type: 'torch', x: p.x, y: p.y, z: p.z, lit: finalLit
            });
          } else if (nowBurned) {
            result.torchChanged = true;
          }
        }
        return;
      }

      if (id === REPEATER) {
        if (isObserverMeta(meta)) {
          /* 快照比對:被觀測格狀態改變(不論經 notify 或鄰居更新
           * 觸發本輪評估)即輸出脈衝,下一輪重算輸出側線路。 */
          if (checkObserver(world, p.x, p.y, p.z, meta)) {
            result.torchChanged = true;
            result.extraSeeds.push(p);
            result.changed++;
          }
          return;
        }
        var desired = repeaterDesired(world, p.x, p.y, p.z, meta);
        if (desired.locked) return;
        var currentLevel = repeaterOutputLevel(world, p.x, p.y, p.z, meta);
        if (desired.powered === repeaterPowered(meta) &&
            desired.level === currentLevel) {
          cancelScheduled(world, 'repeater', p.x, p.y, p.z);
          return;
        }
        if (opts.immediateRepeaters) {
          /* 僅供測試/探測快速安定;正常遊戲請走延遲佇列 */
          var newMeta = desired.powered ? (meta | 16) : (meta & ~16);
          setM(world, p.x, p.y, p.z, newMeta, 'repeater');
          if (isComparatorMeta(meta)) {
            world._redstoneLevels[key(p.x, p.y, p.z)] = desired.level;
          }
          result.torchChanged = true; /* 借用旗標觸發下一輪重算 */
          result.extraSeeds.push(p);
          result.changed++;
          return;
        }
        if (!findScheduled(world, 'repeater', p.x, p.y, p.z)) {
          schedule(world, repeaterDelay(meta) * 2, 'repeater',
            p.x, p.y, p.z, desired.level);
        }
        return;
      }
    });
    return result;
  }

  /* ================= 拉桿 / 按鈕 / 壓力板 ================= */
  function setLever(world, x, y, z, on, opts) {
    if (!world || wb(world, x, y, z) !== LEVER) {
      return { ok: false, reason: 'not_lever', message: '該位置不是拉桿' };
    }
    var meta = wm(world, x, y, z);
    var changed = setM(world, x, y, z,
      on ? (meta | 9) : (meta & ~9), 'lever');
    if (changed) {
      pushEvent(world, {
        type: 'lever', x: x, y: y, z: z, on: !!on,
        message: on ? '拉桿開啟' : '拉桿關閉'
      });
    }
    var changes = (opts && opts.noUpdate)
      ? [] : updateRedstone(world, x, y, z);
    return { ok: true, on: !!on, changed: changed, changes: changes };
  }
  function toggleLever(world, x, y, z) {
    if (!world || wb(world, x, y, z) !== LEVER) {
      return { ok: false, reason: 'not_lever', message: '該位置不是拉桿' };
    }
    return setLever(world, x, y, z, !leverOn(wm(world, x, y, z)));
  }
  function pressButton(world, x, y, z, opts) {
    if (!world || wb(world, x, y, z) !== BUTTON) {
      return { ok: false, reason: 'not_button', message: '該位置不是按鈕' };
    }
    ensureState(world);
    var meta = wm(world, x, y, z);
    var wasPressed = buttonPressed(meta);
    if (!wasPressed) {
      setM(world, x, y, z, meta | 9, 'button');
      pushEvent(world, { type: 'button_press', x: x, y: y, z: z });
    }
    var holdTicks = (opts && opts.holdTicks) ||
      (buttonWooden(meta) ? BUTTON_TICKS_WOOD : BUTTON_TICKS);
    schedule(world, holdTicks, 'button_release', x, y, z);
    var changes = (opts && opts.noUpdate)
      ? [] : updateRedstone(world, x, y, z);
    return {
      ok: true, pressed: true, wasPressed: wasPressed,
      holdTicks: holdTicks, changes: changes
    };
  }
  function releaseButton(world, x, y, z) {
    if (!world || wb(world, x, y, z) !== BUTTON) return { ok: false };
    cancelScheduled(world, 'button_release', x, y, z);
    var meta = wm(world, x, y, z);
    if (buttonPressed(meta)) {
      setM(world, x, y, z, meta & ~9, 'button');
      pushEvent(world, { type: 'button_release', x: x, y: y, z: z });
    }
    return { ok: true, changes: updateRedstone(world, x, y, z) };
  }
  function entityPos(e) {
    if (!e) return null;
    if (typeof e.x === 'number' && typeof e.y === 'number') {
      return { x: e.x, y: e.y, z: e.z || 0 };
    }
    var p = e.pos || e.position || e.location;
    if (p && typeof p.x === 'number') {
      return { x: p.x, y: p.y || 0, z: p.z || 0 };
    }
    return null;
  }
  function entityKind(e) {
    if (!e) return 'unknown';
    if (e.isPlayer || e.type === 'player' || e.kind === 'player') {
      return 'player';
    }
    if (e.isItem || e.type === 'item' || e.kind === 'item' ||
        e.type === 'drop' || e.kind === 'drop') return 'item';
    if (e.type === 'xp' || e.type === 'arrow' || e.type === 'projectile' ||
        e.kind === 'projectile') return 'projectile';
    if (e.isMob || e.type === 'mob' || e.kind === 'mob' ||
        e.type === 'animal' || e.type === 'monster' ||
        e.category === 'hostile' || e.category === 'passive' ||
        e.mobType || e.species) return 'mob';
    return e.type || e.kind || 'entity';
  }
  function entityTriggersPlate(e, stone) {
    var kind = entityKind(e);
    if (stone) return kind === 'player' || kind === 'mob';
    return true; /* 木質:任何實體 */
  }
  /* 實體 y 視為腳底位置;壓力板在 floor(y) 格(腳底貼齊板面時),
   * 若該格不是壓力板且腳底接近格界,再看下一格。 */
  function plateCellForEntity(e) {
    var p = entityPos(e);
    if (!p) return null;
    return {
      x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z),
      fracY: p.y - Math.floor(p.y)
    };
  }
  function updatePlates(world, entities) {
    if (!world) return [];
    ensureState(world);
    if (!Array.isArray(entities)) {
      entities = Array.isArray(world.entities) ? world.entities : [];
      if (world.player) entities = entities.concat([world.player]);
    }
    var occupied = {};
    entities.forEach(function (e) {
      var cell = plateCellForEntity(e);
      if (!cell) return;
      var candidates = [cell.y];
      if (cell.fracY < 0.3) candidates.push(cell.y - 1);
      for (var i = 0; i < candidates.length; i++) {
        var py = candidates[i];
        if (wb(world, cell.x, py, cell.z) === PLATE) {
          var meta = wm(world, cell.x, py, cell.z);
          if (entityTriggersPlate(e, plateStone(meta))) {
            occupied[key(cell.x, py, cell.z)] = {
              x: cell.x, y: py, z: cell.z, entity: e
            };
          }
          break;
        }
      }
    });
    var changed = [];
    Object.keys(occupied).forEach(function (k) {
      var occ = occupied[k];
      world._pressedPlates[k] = occ;
      var meta = wm(world, occ.x, occ.y, occ.z);
      if (!platePressed(meta)) {
        setM(world, occ.x, occ.y, occ.z, meta | 1, 'plate');
        pushEvent(world, {
          type: 'plate_press', x: occ.x, y: occ.y, z: occ.z,
          stone: plateStone(meta)
        });
        changed.push(occ);
        updateRedstone(world, occ.x, occ.y, occ.z);
      }
    });
    Object.keys(world._pressedPlates).forEach(function (k) {
      if (occupied[k]) return;
      var prev = world._pressedPlates[k];
      delete world._pressedPlates[k];
      if (wb(world, prev.x, prev.y, prev.z) === PLATE) {
        var meta = wm(world, prev.x, prev.y, prev.z);
        if (platePressed(meta)) {
          setM(world, prev.x, prev.y, prev.z, meta & ~1, 'plate');
          pushEvent(world, {
            type: 'plate_release', x: prev.x, y: prev.y, z: prev.z
          });
          changed.push(prev);
          updateRedstone(world, prev.x, prev.y, prev.z);
        }
      }
    });
    return changed;
  }
  function setPlatePressed(world, x, y, z, pressed) {
    if (!world || wb(world, x, y, z) !== PLATE) return { ok: false };
    ensureState(world);
    var meta = wm(world, x, y, z);
    if (pressed) world._pressedPlates[key(x, y, z)] = pos(x, y, z);
    else delete world._pressedPlates[key(x, y, z)];
    if (platePressed(meta) !== !!pressed) {
      setM(world, x, y, z, pressed ? (meta | 1) : (meta & ~1), 'plate');
      updateRedstone(world, x, y, z);
    }
    return { ok: true, pressed: !!pressed };
  }

  /* ================= 偵測器(observer-lite) =================
   * 觀測方向 = facing;被觀測格變化時,背面輸出 2 tick 脈衝。
   * 世界在放置/破壞方塊後呼叫 notifyBlockChange(或 onBlockChanged)。 */
  function observerWatchState(world, x, y, z, meta) {
    var watched = addDir(pos(x, y, z), repeaterFacing(meta));
    return {
      watched: watched,
      state: wb(world, watched.x, watched.y, watched.z) + ':' +
        wm(world, watched.x, watched.y, watched.z)
    };
  }
  /* 快照比對式偵測:首次見到只記錄不脈衝;狀態改變才脈衝。
   * 回傳是否剛輸出脈衝。notifyBlockChange 與裝置評估共用。 */
  function checkObserver(world, x, y, z, meta) {
    ensureState(world);
    meta = (meta === undefined) ? wm(world, x, y, z) : meta;
    var info = observerWatchState(world, x, y, z, meta);
    var k = key(x, y, z);
    var prev = world._observerWatch[k];
    world._observerWatch[k] = info.state;
    if (prev === undefined || prev === info.state) return false;
    if (!repeaterPowered(meta)) {
      setM(world, x, y, z, meta | 16, 'observer');
      pushEvent(world, {
        type: 'observer_pulse', x: x, y: y, z: z,
        watched: info.watched
      });
    }
    schedule(world, OBSERVER_PULSE_TICKS, 'observer_off', x, y, z);
    return true;
  }
  function notifyBlockChange(world, x, y, z) {
    if (!world) return [];
    ensureState(world);
    var pulsed = [];
    DIRS.forEach(function (d) {
      var ox = x + d.x, oy = y + d.y, oz = z + d.z;
      if (wb(world, ox, oy, oz) !== REPEATER) return;
      var meta = wm(world, ox, oy, oz);
      if (!isObserverMeta(meta)) return;
      var watched = addDir(pos(ox, oy, oz), repeaterFacing(meta));
      if (watched.x !== x || watched.y !== y || watched.z !== z) return;
      ensureState(world);
      world._observerWatch[key(ox, oy, oz)] =
        observerWatchState(world, ox, oy, oz, meta).state;
      if (!repeaterPowered(meta)) {
        setM(world, ox, oy, oz, meta | 16, 'observer');
        pushEvent(world, {
          type: 'observer_pulse', x: ox, y: oy, z: oz,
          watched: pos(x, y, z)
        });
        pulsed.push(pos(ox, oy, oz));
      }
      schedule(world, OBSERVER_PULSE_TICKS, 'observer_off', ox, oy, oz);
    });
    pulsed.forEach(function (p) { updateRedstone(world, p.x, p.y, p.z); });
    return pulsed;
  }

  /* ================= 活塞 =================
   * 推動規則:前方直線最多 12 格;黑曜石/基岩/伸出中的活塞與活塞頭/
   * 容器(箱子/熔爐/木桶)不可推動;附著型元件(線/拉桿/按鈕/壓力板/
   * 火把/中繼器/門)被推到時破壞掉落;黏液塊會黏住垂直相鄰方塊一起
   * 移動(簡化群組:黏液的鄰居連同其前方直線一併納入,總數仍 ≤12,
   * 黏液黏到不可推動方塊時整體失敗)。 */
  function planPush(world, x, y, z, facing) {
    var dir = DIRS[facing] || DIRS[3];
    var moving = new Map();
    var breaks = new Map();
    var failure = null;
    function collectLine(start) {
      var cur = pos(start.x, start.y, start.z);
      for (var step = 0; step < 64; step++) {
        var id = wb(world, cur.x, cur.y, cur.z);
        var meta = wm(world, cur.x, cur.y, cur.z);
        if (id === AIR) return true;
        if (cur.x === x && cur.y === y && cur.z === z) {
          failure = {
            reason: 'pushes_piston_base',
            message: '推動路徑繞回活塞本體'
          };
          return false;
        }
        if (isAttachmentId(id)) {
          breaks.set(key(cur.x, cur.y, cur.z),
            { x: cur.x, y: cur.y, z: cur.z, id: id, meta: meta });
          return true;
        }
        if (isImmovableId(id, meta)) {
          failure = {
            reason: 'immovable', x: cur.x, y: cur.y, z: cur.z, id: id,
            message: redstoneName(id, meta) + ' 不可被活塞推動'
          };
          return false;
        }
        var k = key(cur.x, cur.y, cur.z);
        if (moving.has(k)) return true;
        moving.set(k, { x: cur.x, y: cur.y, z: cur.z, id: id, meta: meta });
        if (moving.size > MAX_PUSH) {
          failure = {
            reason: 'too_many',
            message: '前方方塊超過 ' + MAX_PUSH + ' 個,活塞推不動'
          };
          return false;
        }
        cur = pos(cur.x + dir.x, cur.y + dir.y, cur.z + dir.z);
      }
      failure = { reason: 'too_long', message: '推動路徑過長' };
      return false;
    }
    var front = pos(x + dir.x, y + dir.y, z + dir.z);
    if (!collectLine(front)) {
      return { ok: false, reason: failure.reason, message: failure.message,
        at: failure, moves: [], breaks: [] };
    }
    /* 黏液塊群組擴展:反覆掃描直到沒有新方塊加入 */
    var expanded = true;
    var guard = 0;
    while (expanded && guard < 16) {
      expanded = false;
      guard++;
      var snapshot = Array.from(moving.values());
      for (var i = 0; i < snapshot.length; i++) {
        var block = snapshot[i];
        for (var f = 0; f < DIRS.length; f++) {
          if (f === facing || f === opposite(facing)) continue;
          var n = addDir(block, f);
          if (n.x === x && n.y === y && n.z === z) continue;
          var nid = wb(world, n.x, n.y, n.z);
          if (!nid || isAttachmentId(nid)) continue;
          var nk = key(n.x, n.y, n.z);
          if (moving.has(nk)) continue;
          /* 黏液黏鄰居;或一般方塊黏到相鄰黏液 */
          if (block.id !== SLIME && nid !== SLIME) continue;
          if (isImmovableId(nid, wm(world, n.x, n.y, n.z))) {
            return {
              ok: false, reason: 'slime_stuck', at: n, id: nid,
              message: '黏液塊黏住不可推動的 ' +
                redstoneName(nid, wm(world, n.x, n.y, n.z)),
              moves: [], breaks: []
            };
          }
          var before = moving.size;
          if (!collectLine(n)) {
            return { ok: false, reason: failure.reason,
              message: failure.message, at: failure,
              moves: [], breaks: [] };
          }
          if (moving.size > before) expanded = true;
        }
      }
    }
    /* 目的地驗證:必須是空氣、將被破壞的附著物、或同群移動中的方塊 */
    var moves = Array.from(moving.values());
    for (var m = 0; m < moves.length; m++) {
      var mv = moves[m];
      var dest = pos(mv.x + dir.x, mv.y + dir.y, mv.z + dir.z);
      mv.to = dest;
      var destId = wb(world, dest.x, dest.y, dest.z);
      if (!destId) continue;
      var destKey = key(dest.x, dest.y, dest.z);
      if (moving.has(destKey) || breaks.has(destKey)) continue;
      if (isAttachmentId(destId)) {
        breaks.set(destKey, {
          x: dest.x, y: dest.y, z: dest.z, id: destId,
          meta: wm(world, dest.x, dest.y, dest.z)
        });
        continue;
      }
      return {
        ok: false, reason: 'destination_blocked', at: dest, id: destId,
        message: '目的地被 ' +
          redstoneName(destId, wm(world, dest.x, dest.y, dest.z)) + ' 擋住',
        moves: [], breaks: []
      };
    }
    return {
      ok: true, moves: moves,
      breaks: Array.from(breaks.values()),
      count: moves.length, facing: facing
    };
  }
  function canExtendPiston(world, x, y, z) {
    if (!world || wb(world, x, y, z) !== PISTON) {
      return { ok: false, reason: 'not_piston', message: '該位置不是活塞' };
    }
    var meta = wm(world, x, y, z);
    if (pistonHead(meta)) {
      return { ok: false, reason: 'piston_head', message: '這是活塞頭' };
    }
    if (pistonExtended(meta)) {
      return { ok: true, alreadyExtended: true, count: 0, moves: [] };
    }
    return planPush(world, x, y, z, pistonFacing(meta));
  }
  function shiftEntity(e, dir) {
    if (typeof e.x === 'number') {
      e.x += dir.x; e.y += dir.y; e.z += dir.z;
      return true;
    }
    var p = e.pos || e.position || e.location;
    if (p && typeof p.x === 'number') {
      p.x += dir.x; p.y += dir.y; p.z += dir.z;
      return true;
    }
    return false;
  }
  function pushEntitiesInCells(world, cellKeys, dir, facing) {
    var pushed = [];
    if (!Array.isArray(world.entities)) return pushed;
    world.entities.forEach(function (e) {
      var p = entityPos(e);
      if (!p) return;
      var cell = key(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
      var below = key(Math.floor(p.x), Math.floor(p.y) - 1,
        Math.floor(p.z));
      var inPath = !!cellKeys[cell];
      var standingOn = isHoriz(facing) && !!cellKeys[below];
      if (inPath || standingOn) {
        if (shiftEntity(e, dir)) {
          pushed.push(e);
          pushEvent(world, {
            type: 'piston_push_entity', entity: e,
            dx: dir.x, dy: dir.y, dz: dir.z
          });
        }
      }
    });
    return pushed;
  }
  function tryExtendPiston(world, x, y, z, opts) {
    opts = opts || {};
    if (!world || wb(world, x, y, z) !== PISTON) {
      return { ok: false, reason: 'not_piston', message: '該位置不是活塞' };
    }
    ensureState(world);
    var meta = wm(world, x, y, z);
    if (pistonHead(meta)) {
      return { ok: false, reason: 'piston_head', message: '這是活塞頭' };
    }
    if (pistonExtended(meta)) {
      return { ok: true, alreadyExtended: true, moved: 0 };
    }
    var facing = pistonFacing(meta);
    var dir = DIRS[facing];
    var plan = planPush(world, x, y, z, facing);
    if (!plan.ok) return plan;
    /* 先破壞附著型元件(掉落事件交世界生成物品實體) */
    plan.breaks.forEach(function (b) {
      pushEvent(world, {
        type: 'drop', x: b.x, y: b.y, z: b.z, id: b.id, meta: b.meta,
        cause: 'piston', message: redstoneName(b.id, b.meta) + ' 被活塞推壞'
      });
      clearEdge(world, b.x, b.y, b.z);
      setB(world, b.x, b.y, b.z, AIR, 0, 'piston_break');
    });
    /* 移動方塊:先全清原位再寫目的地(群組移動不會互相覆寫) */
    var cellKeys = {};
    var front = pos(x + dir.x, y + dir.y, z + dir.z);
    cellKeys[key(front.x, front.y, front.z)] = true;
    plan.moves.forEach(function (mv) {
      cellKeys[key(mv.x, mv.y, mv.z)] = true;
    });
    var pushedEntities = pushEntitiesInCells(world, cellKeys, dir, facing);
    plan.moves.forEach(function (mv) {
      setB(world, mv.x, mv.y, mv.z, AIR, 0, 'piston_move');
    });
    plan.moves.forEach(function (mv) {
      setB(world, mv.to.x, mv.to.y, mv.to.z, mv.id, mv.meta, 'piston_move');
      /* 邊緣記憶跟著裝置走,避免移動後誤觸發上升緣 */
      var fromKey = key(mv.x, mv.y, mv.z);
      var toKey = key(mv.to.x, mv.to.y, mv.to.z);
      if (world._redstoneEdge[fromKey] !== undefined) {
        world._redstoneEdge[toKey] = world._redstoneEdge[fromKey];
        delete world._redstoneEdge[fromKey];
      }
    });
    /* 活塞頭佔據前方一格;本體標記已伸出 */
    setB(world, front.x, front.y, front.z, PISTON,
      makePistonMeta({
        facing: facing, extended: true, head: true,
        sticky: pistonSticky(meta)
      }), 'piston_head');
    setM(world, x, y, z, meta | 8, 'piston');
    pushEvent(world, {
      type: 'piston_extend', x: x, y: y, z: z, facing: facing,
      moved: plan.moves.length, broken: plan.breaks.length,
      entities: pushedEntities.length
    });
    if (!opts.fromUpdate && !opts.noUpdate) {
      /* 手動呼叫伸出/收回時,更新周邊電路但不重新評估本活塞的
       * 供電狀態,否則無供電的手動伸出會立刻被自己收回。 */
      var skipOpts = { skipDeviceKey: key(x, y, z) };
      updateRedstone(world, x, y, z, skipOpts);
      plan.moves.forEach(function (mv) {
        updateRedstone(world, mv.to.x, mv.to.y, mv.to.z, skipOpts);
      });
      plan.breaks.forEach(function (b) {
        updateRedstone(world, b.x, b.y, b.z, skipOpts);
      });
    }
    return {
      ok: true, moved: plan.moves.length, broken: plan.breaks.length,
      entities: pushedEntities.length, moves: plan.moves
    };
  }
  function retractPiston(world, x, y, z, opts) {
    opts = opts || {};
    if (!world || wb(world, x, y, z) !== PISTON) {
      return { ok: false, reason: 'not_piston', message: '該位置不是活塞' };
    }
    var meta = wm(world, x, y, z);
    if (pistonHead(meta)) {
      return { ok: false, reason: 'piston_head', message: '這是活塞頭' };
    }
    if (!pistonExtended(meta)) {
      return { ok: true, alreadyRetracted: true, pulled: 0 };
    }
    var facing = pistonFacing(meta);
    var dir = DIRS[facing];
    var front = pos(x + dir.x, y + dir.y, z + dir.z);
    var pulled = 0;
    var pulledBlock = null;
    if (wb(world, front.x, front.y, front.z) === PISTON &&
        pistonHead(wm(world, front.x, front.y, front.z))) {
      setB(world, front.x, front.y, front.z, AIR, 0, 'piston_head');
    }
    if (pistonSticky(meta)) {
      var beyond = pos(front.x + dir.x, front.y + dir.y, front.z + dir.z);
      var bid = wb(world, beyond.x, beyond.y, beyond.z);
      var bmeta = wm(world, beyond.x, beyond.y, beyond.z);
      /* 黏性拉回只拉一格(黏液群組拉回為簡化:只拉黏液本身) */
      if (bid && !isAttachmentId(bid) && !isImmovableId(bid, bmeta) &&
          wb(world, front.x, front.y, front.z) === AIR) {
        setB(world, beyond.x, beyond.y, beyond.z, AIR, 0, 'piston_pull');
        setB(world, front.x, front.y, front.z, bid, bmeta, 'piston_pull');
        pulled = 1;
        pulledBlock = { id: bid, meta: bmeta, from: beyond, to: front };
      }
    }
    setM(world, x, y, z, meta & ~8, 'piston');
    pushEvent(world, {
      type: 'piston_retract', x: x, y: y, z: z, facing: facing,
      pulled: pulled, sticky: pistonSticky(meta)
    });
    if (!opts.fromUpdate && !opts.noUpdate) {
      var skipOpts = { skipDeviceKey: key(x, y, z) };
      updateRedstone(world, x, y, z, skipOpts);
      updateRedstone(world, front.x, front.y, front.z, skipOpts);
    }
    return { ok: true, pulled: pulled, pulledBlock: pulledBlock };
  }
  /* 活塞推動預覽(UI 高亮用):不實際移動 */
  function pistonPreview(world, x, y, z) {
    var plan = canExtendPiston(world, x, y, z);
    if (!plan.ok) return plan;
    return {
      ok: true, count: plan.count || 0,
      cells: (plan.moves || []).map(function (mv) {
        return { from: pos(mv.x, mv.y, mv.z), to: mv.to, id: mv.id };
      }),
      breaks: plan.breaks || []
    };
  }

  /* ================= 門 / 地板門 ================= */
  function doorBottomPos(world, x, y, z) {
    var meta = wm(world, x, y, z);
    if (doorTrapdoor(meta)) return pos(x, y, z);
    if (doorTop(meta) && wb(world, x, y - 1, z) === DOOR) {
      return pos(x, y - 1, z);
    }
    return pos(x, y, z);
  }
  function isDoorOpen(world, x, y, z) {
    var bottom = doorBottomPos(world, x, y, z);
    return doorOpen(wm(world, bottom.x, bottom.y, bottom.z));
  }
  function setDoorOpen(world, x, y, z, open, opts) {
    opts = opts || {};
    if (!world || wb(world, x, y, z) !== DOOR) return false;
    var bottom = doorBottomPos(world, x, y, z);
    var bmeta = wm(world, bottom.x, bottom.y, bottom.z);
    var changed = false;
    if (doorOpen(bmeta) !== !!open) {
      setM(world, bottom.x, bottom.y, bottom.z,
        open ? (bmeta | 1) : (bmeta & ~1), 'door');
      changed = true;
    }
    if (!doorTrapdoor(bmeta) &&
        wb(world, bottom.x, bottom.y + 1, bottom.z) === DOOR) {
      var tmeta = wm(world, bottom.x, bottom.y + 1, bottom.z);
      if (doorOpen(tmeta) !== !!open) {
        setM(world, bottom.x, bottom.y + 1, bottom.z,
          open ? (tmeta | 1) : (tmeta & ~1), 'door');
        changed = true;
      }
    }
    if (changed) {
      pushEvent(world, {
        type: 'door', x: bottom.x, y: bottom.y, z: bottom.z,
        open: !!open, trapdoor: doorTrapdoor(bmeta)
      });
      if (!opts.fromUpdate && !opts.noUpdate) {
        notifyBlockChange(world, bottom.x, bottom.y, bottom.z);
        updateRedstone(world, bottom.x, bottom.y, bottom.z);
      }
    }
    return changed;
  }
  function toggleDoor(world, x, y, z) {
    if (!world || wb(world, x, y, z) !== DOOR) {
      return { ok: false, reason: 'not_door', message: '該位置不是門' };
    }
    var bottom = doorBottomPos(world, x, y, z);
    var powered = getPower(world, bottom.x, bottom.y, bottom.z) > 0 ||
      getPower(world, bottom.x, bottom.y + 1, bottom.z) > 0;
    if (powered) {
      return {
        ok: false, reason: 'powered', open: true,
        message: '門受紅石訊號控制,斷電後才能手動開關'
      };
    }
    var open = !isDoorOpen(world, x, y, z);
    setDoorOpen(world, bottom.x, bottom.y, bottom.z, open);
    return { ok: true, open: open };
  }

  /* ================= TNT =================
   * 若世界模組已提供 V.primeTnt(載入順序在紅石之前),委派給它;
   * 否則本檔標記引信並排程爆炸事件,爆炸本身交 V.explode 或事件。 */
  var externalPrimeTnt = (typeof V.primeTnt === 'function')
    ? V.primeTnt : null;
  function primeTntInternal(world, x, y, z, opts) {
    opts = opts || {};
    if (!world || wb(world, x, y, z) !== TNT) {
      return { ok: false, reason: 'not_tnt', message: '該位置不是 TNT' };
    }
    ensureState(world);
    var fuseTicks = (typeof opts === 'number') ? opts
      : (opts && opts.fuseTicks);
    if (externalPrimeTnt) {
      var delegated = externalPrimeTnt(world, x, y, z, fuseTicks);
      pushEvent(world, {
        type: 'tnt_prime', x: x, y: y, z: z, delegated: true
      });
      return { ok: true, delegated: true, result: delegated };
    }
    if (typeof V.primeTnt === 'function' && !V.primeTnt._redstoneLite) {
      var late = V.primeTnt(world, x, y, z, fuseTicks);
      pushEvent(world, {
        type: 'tnt_prime', x: x, y: y, z: z, delegated: true
      });
      return { ok: true, delegated: true, result: late };
    }
    var meta = wm(world, x, y, z);
    if (meta & 1) return { ok: true, alreadyPrimed: true };
    setM(world, x, y, z, meta | 1, 'tnt');
    var fuse = fuseTicks || TNT_FUSE_TICKS;
    schedule(world, fuse, 'tnt_explode', x, y, z);
    pushEvent(world, {
      type: 'tnt_prime', x: x, y: y, z: z, fuseTicks: fuse,
      message: 'TNT 引信點燃'
    });
    return { ok: true, fuseTicks: fuse };
  }
  function explodeTnt(world, x, y, z) {
    if (!world || wb(world, x, y, z) !== TNT) return false;
    if (typeof V.explode === 'function') {
      try {
        V.explode(world, x, y, z, 4);
        pushEvent(world, {
          type: 'tnt_explode', x: x, y: y, z: z, radius: 4,
          delegated: true
        });
        updateRedstone(world, x, y, z);
        return true;
      } catch (e) { /* 落入事件退路 */ }
    }
    setB(world, x, y, z, AIR, 0, 'tnt_explode');
    clearEdge(world, x, y, z);
    pushEvent(world, {
      type: 'tnt_explode', x: x, y: y, z: z, radius: 4, power: 4,
      message: 'TNT 爆炸(世界模組未提供 explode,僅發事件)'
    });
    notifyBlockChange(world, x, y, z);
    updateRedstone(world, x, y, z);
    return true;
  }
  function defuseTnt(world, x, y, z) {
    if (!world || wb(world, x, y, z) !== TNT) return { ok: false };
    cancelScheduled(world, 'tnt_explode', x, y, z);
    var meta = wm(world, x, y, z);
    if (meta & 1) setM(world, x, y, z, meta & ~1, 'tnt');
    clearEdge(world, x, y, z);
    return { ok: true };
  }

  /* ================= 發射器/投擲器-lite(木桶/箱子) ================= */
  function containerSlots(world, x, y, z) {
    var be = blockEntityAt(world, x, y, z);
    if (!be) return null;
    if (Array.isArray(be.slots)) return be.slots;
    if (Array.isArray(be.items)) return be.items;
    if (Array.isArray(be.inventory)) return be.inventory;
    return null;
  }
  function takeOneItem(world, x, y, z) {
    var slots = containerSlots(world, x, y, z);
    if (!slots) return null;
    for (var i = 0; i < slots.length; i++) {
      var slot = slots[i];
      if (!slot) continue;
      var count = (typeof slot.count === 'number') ? slot.count
        : (typeof slot.amount === 'number' ? slot.amount : 0);
      if (count <= 0) continue;
      var itemId = (slot.id !== undefined) ? slot.id
        : (slot.itemId !== undefined ? slot.itemId : slot.item);
      if (itemId === undefined || itemId === null || itemId === 0) continue;
      if (typeof slot.count === 'number') slot.count = count - 1;
      else slot.amount = count - 1;
      if ((slot.count || slot.amount || 0) <= 0 && slot.clearWhenEmpty) {
        slots[i] = null;
      }
      return { itemId: itemId, count: 1, slotIndex: i, meta: slot.meta || 0 };
    }
    return null;
  }
  function ejectFromContainer(world, x, y, z, id) {
    id = id || wb(world, x, y, z);
    var meta = wm(world, x, y, z);
    var facing = containerFacing(meta);
    /* 箱子 meta=0 視為預設向下投擲;木桶 meta=0 為朝北發射 */
    if (id === CHEST && facing === 0 && meta === 0) facing = 5;
    var dir = DIRS[facing] || DIRS[5];
    var item = takeOneItem(world, x, y, z);
    var isBarrel = id === BARREL;
    var ev = pushEvent(world, {
      type: isBarrel ? 'dispenser_eject' : 'dropper_eject',
      x: x, y: y, z: z, id: id, facing: facing,
      direction: facingName(facing),
      itemId: item ? item.itemId : null,
      count: item ? item.count : 0,
      empty: !item,
      spawn: {
        x: x + 0.5 + dir.x * 0.7,
        y: y + 0.5 + dir.y * 0.7,
        z: z + 0.5 + dir.z * 0.7
      },
      velocity: {
        x: dir.x * (isBarrel ? 0.45 : 0.15),
        y: dir.y * 0.3 + (isBarrel && isHoriz(facing) ? 0.12 : 0),
        z: dir.z * (isBarrel ? 0.45 : 0.15)
      },
      message: item
        ? (isBarrel ? '木桶噴出物品' : '箱子投出物品')
        : '容器是空的,無物品可噴出'
    });
    if (item && typeof V.spawnItemEntity === 'function') {
      try {
        V.spawnItemEntity(world, ev.spawn.x, ev.spawn.y, ev.spawn.z,
          item.itemId, item.count, ev.velocity);
      } catch (e) { /* 事件已發出,世界可自行生成 */ }
    }
    return { ok: true, empty: !item, item: item, event: ev };
  }

  /* ================= 音符盒-lite(書櫃) =================
   * 五聲音階(C 大調五聲:Do Re Mi Sol La)跨五個八度共 25 音;
   * 基礎音 F#3(185 Hz,同原版音符盒最低音的量級),音色由下方方塊決定。 */
  var PENTATONIC = [0, 2, 4, 7, 9];
  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F',
    'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var SOLFEGE = ['Do', 'Re', 'Mi', 'Sol', 'La'];
  function instrumentFor(belowId) {
    if (belowId === ID.planks || belowId === ID.log ||
        belowId === BOOKSHELF || belowId === BARREL ||
        belowId === CHEST || belowId === DOOR ||
        belowId === ID.crafting_table || belowId === ID.warped_planks ||
        belowId === ID.crimson_planks) {
      return { key: 'bass', zh: '貝斯' };
    }
    if (belowId === ID.sand || belowId === ID.gravel ||
        belowId === ID.concrete) {
      return { key: 'snare', zh: '小鼓' };
    }
    if (belowId === ID.glass || belowId === ID.ice ||
        belowId === ID.sea_lantern || belowId === ID.glowstone) {
      return { key: 'hat', zh: '踩鑔' };
    }
    if (belowId === ID.wool) return { key: 'guitar', zh: '吉他' };
    if (belowId === ID.clay) return { key: 'flute', zh: '長笛' };
    if (belowId === ID.gold_block) return { key: 'bell', zh: '鈴' };
    if (belowId === ID.iron_block) return { key: 'xylophone', zh: '木琴' };
    if (belowId === ID.pumpkin || belowId === ID.melon) {
      return { key: 'didgeridoo', zh: '迪吉里杜管' };
    }
    if (belowId === ID.bone_block) return { key: 'bone', zh: '骨頭木琴' };
    if (belowId === ID.quartz_block || belowId === ID.sandstone) {
      return { key: 'chime', zh: '風鈴' };
    }
    if (belowId === ID.stone || belowId === ID.cobblestone ||
        belowId === ID.brick || belowId === ID.stone_brick ||
        belowId === OBSIDIAN || belowId === BEDROCK ||
        belowId === ID.diamond_block || belowId === ID.netherrack) {
      return { key: 'basedrum', zh: '大鼓' };
    }
    return { key: 'harp', zh: '豎琴' };
  }
  function notePitch(belowId, pitchIndex) {
    var index;
    if (typeof pitchIndex === 'number' && isFinite(pitchIndex)) {
      index = clamp(Math.floor(pitchIndex), 0, 24);
    } else {
      index = ((belowId | 0) % 15 + 15) % 15;
    }
    var degree = index % 5;
    var octave = Math.floor(index / 5);
    var semitones = octave * 12 + PENTATONIC[degree];
    var midi = 54 + semitones; /* F#3 起 */
    var frequency = 185 * Math.pow(2, semitones / 12);
    var instrument = instrumentFor(belowId | 0);
    return {
      index: index, degree: degree, octave: octave,
      solfege: SOLFEGE[degree],
      semitones: semitones, midi: midi,
      noteName: NOTE_NAMES[midi % 12] + (Math.floor(midi / 12) - 1),
      frequency: Math.round(frequency * 100) / 100,
      instrument: instrument.key, instrumentZh: instrument.zh,
      belowId: belowId | 0
    };
  }
  function noteIndexAt(world, x, y, z) {
    var stored = wm(world, x, y, z) & 31;
    if (stored >= 1 && stored <= 25) return stored - 1;
    return hashPos(x, y, z) % 25;
  }
  function playNote(world, x, y, z) {
    var belowId = wb(world, x, y - 1, z);
    var pitch = notePitch(belowId, noteIndexAt(world, x, y, z));
    var ev = pushEvent(world, {
      type: 'note', x: x, y: y, z: z,
      pitch: pitch, frequency: pitch.frequency,
      instrument: pitch.instrument, instrumentZh: pitch.instrumentZh,
      noteName: pitch.noteName, solfege: pitch.solfege
    });
    if (typeof V.playNoteSound === 'function') {
      try { V.playNoteSound(world, x, y, z, pitch); } catch (e) { /* 忽略 */ }
    }
    return { ok: true, pitch: pitch, event: ev };
  }
  function setNotePitch(world, x, y, z, index, opts) {
    if (!world || wb(world, x, y, z) !== BOOKSHELF) {
      return { ok: false, reason: 'not_note_block' };
    }
    index = clamp(Math.floor(index || 0), 0, 24);
    var meta = wm(world, x, y, z);
    setM(world, x, y, z, (meta & ~31) | (index + 1), 'note');
    var pitch = notePitch(wb(world, x, y - 1, z), index);
    if (!opts || opts.play !== false) playNote(world, x, y, z);
    return { ok: true, index: index, pitch: pitch };
  }
  function cycleNotePitch(world, x, y, z) {
    var next = (noteIndexAt(world, x, y, z) + 1) % 25;
    return setNotePitch(world, x, y, z, next);
  }

  /* ================= 放置 / 拆除 / 互動 ================= */
  var ITEM_ALIASES = {
    wire: 'redstone_wire', redstone: 'redstone_wire',
    lamp: 'redstone_lamp', torch: 'redstone_torch',
    plate: 'pressure_plate', stone_plate: 'pressure_plate',
    wooden_plate: 'pressure_plate', wood_plate: 'pressure_plate',
    stone_button: 'button', wooden_button: 'button',
    wood_button: 'button', note_block: 'bookshelf',
    dispenser: 'barrel', dropper: 'chest'
  };
  function resolveItem(item) {
    if (typeof item === 'number') {
      return { id: item, variant: null, info: componentInfo(item) };
    }
    if (typeof item === 'string') {
      var name = ITEM_ALIASES[item] || item;
      var info = INFO_BY_KEY[name] || null;
      if (info) {
        return {
          id: info.id, variant: info.variant || name, info: info, key: name
        };
      }
      if (typeof ID[name] === 'number') {
        return { id: ID[name], variant: name, info: componentInfo(ID[name]) };
      }
      if (typeof V.blockId === 'function') {
        var bid = V.blockId(name);
        if (bid >= 0) return { id: bid, variant: name, info: null };
      }
    }
    if (item && typeof item === 'object' && typeof item.id === 'number') {
      return { id: item.id, variant: item.variant || null, info: null };
    }
    return null;
  }
  function isReplaceable(world, x, y, z) {
    var id = wb(world, x, y, z);
    if (id === AIR) return true;
    if (typeof V.isReplaceableId === 'function') {
      try { return !!V.isReplaceableId(id); } catch (e) { /* 落入退路 */ }
    }
    return id === ID.water || id === ID.lava;
  }
  function hasSupportBelow(world, x, y, z) {
    return isSolidId(wb(world, x, y - 1, z));
  }
  function hasAdjacentSolid(world, x, y, z, horizOnly) {
    var faces = horizOnly ? HORIZ : [0, 1, 2, 3, 4, 5];
    for (var i = 0; i < faces.length; i++) {
      var d = DIRS[faces[i]];
      if (isSolidId(wb(world, x + d.x, y + d.y, z + d.z))) return true;
    }
    return false;
  }
  function canPlaceRedstone(world, x, y, z, item, facing, opts) {
    opts = opts || {};
    var resolved = resolveItem(item);
    if (!resolved) {
      return { ok: false, reason: 'unknown_item', message: '未知元件' };
    }
    if (!isReplaceable(world, x, y, z)) {
      return {
        ok: false, reason: 'occupied',
        message: '該位置已有 ' + redstoneName(wb(world, x, y, z),
          wm(world, x, y, z))
      };
    }
    if (opts.ignoreSupport) return { ok: true, resolved: resolved };
    var id = resolved.id;
    var variant = resolved.variant;
    if (id === WIRE || id === PLATE || id === REPEATER) {
      if (!hasSupportBelow(world, x, y, z)) {
        return {
          ok: false, reason: 'no_support',
          message: redstoneName(id) + ' 需要下方有實心方塊支撐'
        };
      }
    } else if (id === RTORCH) {
      if (!hasSupportBelow(world, x, y, z) &&
          !hasAdjacentSolid(world, x, y, z, true)) {
        return {
          ok: false, reason: 'no_support',
          message: '紅石火把需要地面或牆面支撐'
        };
      }
    } else if (id === LEVER || id === BUTTON) {
      if (!hasAdjacentSolid(world, x, y, z, false)) {
        return {
          ok: false, reason: 'no_support',
          message: redstoneName(id) + ' 需要附著在實心方塊上'
        };
      }
    } else if (id === DOOR && variant !== 'trapdoor') {
      if (!hasSupportBelow(world, x, y, z)) {
        return { ok: false, reason: 'no_support', message: '門需要地面支撐' };
      }
      if (!isReplaceable(world, x, y + 1, z)) {
        return { ok: false, reason: 'no_headroom', message: '門上方空間不足' };
      }
    }
    return { ok: true, resolved: resolved };
  }
  /* 放置紅石元件並設定正確 meta,之後通知偵測器 + 重算紅石。
   * item 可為方塊 id 或名稱字串:'lever'/'sticky_piston'/'comparator'/
   * 'observer'/'stone_plate'/'wooden_button'/'trapdoor'/'note_block' 等。
   * facing:0..5 或 'north' 等字串;中繼器 facing = 輸出方向,
   * 偵測器 facing = 觀測方向,活塞 facing = 伸出方向。 */
  function placeRedstone(world, x, y, z, item, facing, opts) {
    opts = opts || {};
    if (!world) return { ok: false, reason: 'no_world' };
    ensureState(world);
    var check = canPlaceRedstone(world, x, y, z, item, facing, opts);
    if (!check.ok) return check;
    var resolved = check.resolved;
    var id = resolved.id;
    var variant = resolved.variant;
    var f = parseFacing(facing, opts.defaultFacing !== undefined
      ? opts.defaultFacing : 3);
    var meta = 0;
    if (id === WIRE) meta = 0;
    else if (id === LEVER) {
      meta = makeLeverMeta(!!opts.on, isHoriz(f) ? f : 0, f === 5);
    } else if (id === BUTTON) {
      meta = makeButtonMeta(false, isHoriz(f) ? f : 0,
        variant === 'wooden_button' || variant === 'wood_button' ||
        !!opts.wooden);
    } else if (id === PLATE) {
      var stone = !(variant === 'wooden_plate' || variant === 'wood_plate' ||
        opts.wooden);
      if (opts.stone !== undefined) stone = !!opts.stone;
      meta = makePlateMeta(false, stone);
    } else if (id === RTORCH) meta = 1; /* 先點亮,重算時依輸入決定 */
    else if (id === REPEATER) {
      meta = makeRepeaterMeta({
        delay: opts.delay || 1, facing: isHoriz(f) ? f : 3,
        comparator: variant === 'comparator' || !!opts.comparator,
        observer: variant === 'observer' || !!opts.observer,
        subtract: !!opts.subtract
      });
    } else if (id === PISTON) {
      meta = makePistonMeta({
        facing: f,
        sticky: variant === 'sticky_piston' || !!opts.sticky
      });
    } else if (id === DOOR) {
      meta = makeDoorMeta({
        facing: isHoriz(f) ? f : 0,
        trapdoor: variant === 'trapdoor' || !!opts.trapdoor,
        open: !!opts.open
      });
    } else if (id === BARREL) {
      meta = f & 7;
    } else if (id === CHEST) {
      meta = (facing === undefined && opts.defaultFacing === undefined)
        ? 5 : (f & 7);
    } else if (id === BOOKSHELF) {
      meta = (typeof opts.pitch === 'number')
        ? (clamp(Math.floor(opts.pitch), 0, 24) + 1) : 0;
    } else if (id === LAMP || id === TNT) {
      meta = 0;
    } else if (typeof opts.meta === 'number') {
      meta = opts.meta & 255;
    }
    clearEdge(world, x, y, z);
    setB(world, x, y, z, id, meta, 'place');
    if (id === DOOR && !doorTrapdoor(meta)) {
      setB(world, x, y + 1, z, DOOR,
        makeDoorMeta({ facing: doorFacing(meta), top: true,
          open: doorOpen(meta) }), 'place');
    }
    pushEvent(world, {
      type: 'place', x: x, y: y, z: z, id: id, meta: meta,
      name: redstoneName(id, meta)
    });
    if (!opts.noNotify) notifyBlockChange(world, x, y, z);
    var changes = opts.noUpdate ? [] : updateRedstone(world, x, y, z);
    return {
      ok: true, id: id, meta: wm(world, x, y, z),
      name: redstoneName(id, wm(world, x, y, z)), changes: changes
    };
  }
  function breakRedstone(world, x, y, z, opts) {
    opts = opts || {};
    if (!world) return { ok: false, reason: 'no_world' };
    ensureState(world);
    var id = wb(world, x, y, z);
    var meta = wm(world, x, y, z);
    if (!id) return { ok: false, reason: 'air', message: '該位置是空氣' };
    var removed = [{ x: x, y: y, z: z, id: id, meta: meta }];
    if (id === DOOR && !doorTrapdoor(meta)) {
      var bottom = doorBottomPos(world, x, y, z);
      var topY = bottom.y + 1;
      if (wb(world, x, topY, z) === DOOR) {
        removed.push({ x: x, y: topY, z: z, id: DOOR,
          meta: wm(world, x, topY, z) });
        setB(world, x, topY, z, AIR, 0, 'break');
      }
      if (bottom.y !== y) {
        removed.push({ x: x, y: bottom.y, z: z, id: DOOR,
          meta: wm(world, x, bottom.y, z) });
        setB(world, x, bottom.y, z, AIR, 0, 'break');
      }
    }
    if (id === PISTON && pistonExtended(meta) && !pistonHead(meta)) {
      var front = addDir(pos(x, y, z), pistonFacing(meta));
      if (wb(world, front.x, front.y, front.z) === PISTON &&
          pistonHead(wm(world, front.x, front.y, front.z))) {
        removed.push({ x: front.x, y: front.y, z: front.z, id: PISTON,
          meta: wm(world, front.x, front.y, front.z) });
        setB(world, front.x, front.y, front.z, AIR, 0, 'break');
      }
    }
    if (id === PISTON && pistonHead(meta)) {
      var back = addDir(pos(x, y, z), opposite(pistonFacing(meta)));
      if (wb(world, back.x, back.y, back.z) === PISTON) {
        var bmeta = wm(world, back.x, back.y, back.z);
        setM(world, back.x, back.y, back.z, bmeta & ~8, 'piston');
      }
    }
    setB(world, x, y, z, AIR, 0, 'break');
    clearEdge(world, x, y, z);
    cancelScheduled(world, 'button_release', x, y, z);
    cancelScheduled(world, 'repeater', x, y, z);
    cancelScheduled(world, 'observer_off', x, y, z);
    cancelScheduled(world, 'tnt_explode', x, y, z);
    if (world._pressedPlates) delete world._pressedPlates[key(x, y, z)];
    pushEvent(world, {
      type: 'break', x: x, y: y, z: z, id: id, meta: meta,
      name: redstoneName(id, meta)
    });
    if (!opts.noNotify) notifyBlockChange(world, x, y, z);
    var changes = opts.noUpdate ? [] : updateRedstone(world, x, y, z);
    return { ok: true, removed: removed, id: id, meta: meta,
      changes: changes };
  }
  function cycleRepeaterDelay(world, x, y, z) {
    if (!world || wb(world, x, y, z) !== REPEATER) {
      return { ok: false, reason: 'not_repeater' };
    }
    var meta = wm(world, x, y, z);
    if (isObserverMeta(meta)) {
      return { ok: false, reason: 'observer', message: '偵測器沒有延遲檔位' };
    }
    var nextDelay = (repeaterDelay(meta) % 4) + 1;
    var newMeta = (meta & ~3) | (nextDelay - 1);
    setM(world, x, y, z, newMeta, 'repeater');
    pushEvent(world, {
      type: 'repeater_delay', x: x, y: y, z: z, delay: nextDelay,
      message: '延遲調整為 ' + nextDelay + ' 紅石 tick'
    });
    return { ok: true, delay: nextDelay };
  }
  function toggleComparatorMode(world, x, y, z) {
    if (!world || wb(world, x, y, z) !== REPEATER ||
        !isComparatorMeta(wm(world, x, y, z))) {
      return { ok: false, reason: 'not_comparator' };
    }
    var meta = wm(world, x, y, z);
    var subtract = !comparatorSubtract(meta);
    setM(world, x, y, z, subtract ? (meta | 128) : (meta & ~128),
      'comparator');
    pushEvent(world, {
      type: 'comparator_mode', x: x, y: y, z: z, subtract: subtract,
      message: subtract ? '比較器:減法模式' : '比較器:比較模式'
    });
    updateRedstone(world, x, y, z);
    return { ok: true, subtract: subtract };
  }
  /* 玩家右鍵互動分派(UI/玩家模組呼叫) */
  function interactRedstone(world, x, y, z, opts) {
    opts = opts || {};
    if (!world) return { ok: false, reason: 'no_world' };
    var id = wb(world, x, y, z);
    var meta = wm(world, x, y, z);
    if (id === LEVER) {
      var lever = toggleLever(world, x, y, z);
      lever.message = lever.on ? '拉桿開啟,輸出 15' : '拉桿關閉';
      return lever;
    }
    if (id === BUTTON) {
      var button = pressButton(world, x, y, z);
      button.message = '按鈕按下,將自動彈回';
      return button;
    }
    if (id === DOOR) return toggleDoor(world, x, y, z);
    if (id === REPEATER) {
      if (isObserverMeta(meta)) {
        return { ok: true, message: describeBlock(world, x, y, z) };
      }
      if (isComparatorMeta(meta) && !opts.shift) {
        return toggleComparatorMode(world, x, y, z);
      }
      return cycleRepeaterDelay(world, x, y, z);
    }
    if (id === BOOKSHELF) {
      var note = cycleNotePitch(world, x, y, z);
      note.message = '音高 ' + (note.index + 1) + '/25 · ' +
        note.pitch.noteName + ' · ' + note.pitch.instrumentZh;
      return note;
    }
    if (id === PLATE || id === LAMP || id === WIRE || id === RTORCH ||
        id === PISTON || id === TNT || id === BARREL || id === CHEST) {
      return { ok: true, info: true, message: describeBlock(world, x, y, z) };
    }
    return { ok: false, reason: 'not_redstone',
      message: describeBlock(world, x, y, z) };
  }

  /* ================= 電路分析 ================= */
  function powerAfterDistance(startPower, distance) {
    return clampPower(clampPower(startPower) - Math.max(0, distance | 0));
  }
  function signalReach(power) { return clampPower(power); }
  function repeatersNeeded(distance) {
    distance = Math.max(0, Math.floor(distance || 0));
    if (distance <= MAX_POWER) return 0;
    return Math.ceil((distance - MAX_POWER) / MAX_POWER);
  }
  function wireNeeded(distance) {
    return Math.max(0, Math.floor(distance || 0));
  }
  function estimateDelayTicks(repeaterDelays) {
    if (!Array.isArray(repeaterDelays)) {
      return Math.max(0, Math.floor(repeaterDelays || 0)) * 2;
    }
    return repeaterDelays.reduce(function (sum, d) {
      return sum + clamp(Math.floor(d || 1), 1, 4) * 2;
    }, 0);
  }
  function nearestWire(world, p) {
    if (wb(world, p.x, p.y, p.z) === WIRE) return pos(p.x, p.y, p.z);
    for (var i = 0; i < DIRS.length; i++) {
      var d = DIRS[i];
      var n = pos(p.x + d.x, p.y + d.y, p.z + d.z);
      if (wb(world, n.x, n.y, n.z) === WIRE) return n;
    }
    return null;
  }
  function findWirePath(world, from, to) {
    var start = nearestWire(world, from);
    var goal = nearestWire(world, to);
    if (!start || !goal) return null;
    var goalKey = key(goal.x, goal.y, goal.z);
    var prev = new Map();
    var queue = [start];
    prev.set(key(start.x, start.y, start.z), null);
    while (queue.length) {
      var cur = queue.shift();
      if (key(cur.x, cur.y, cur.z) === goalKey) break;
      var neighbors = wireNeighbors(world, cur.x, cur.y, cur.z);
      for (var i = 0; i < neighbors.length; i++) {
        var nk = key(neighbors[i].x, neighbors[i].y, neighbors[i].z);
        if (!prev.has(nk)) {
          prev.set(nk, cur);
          queue.push(neighbors[i]);
        }
      }
      if (prev.size > MAX_WIRES) return null;
    }
    if (!prev.has(goalKey)) return null;
    var path = [];
    var cursor = goal;
    while (cursor) {
      path.unshift(cursor);
      cursor = prev.get(key(cursor.x, cursor.y, cursor.z));
    }
    return path;
  }
  function analyzeNetwork(world, x, y, z) {
    var collected = collectWires(world, [pos(x, y, z)]);
    var wires = Array.from(collected.map.values());
    var sources = new Map();
    var sinks = new Map();
    var endpoints = [];
    var branches = [];
    var maxPower = 0, minPower = MAX_POWER, sum = 0, poweredCount = 0;
    wires.forEach(function (p) {
      var power = wirePowerOf(wm(world, p.x, p.y, p.z));
      if (power > maxPower) maxPower = power;
      if (power < minPower) minPower = power;
      sum += power;
      if (power > 0) poweredCount++;
      var neighborWires = wireNeighbors(world, p.x, p.y, p.z).filter(
        function (n) { return collected.map.has(key(n.x, n.y, n.z)); });
      if (neighborWires.length <= 1) endpoints.push(p);
      if (neighborWires.length >= 3) branches.push(p);
      DIRS.forEach(function (d) {
        var nx = p.x + d.x, ny = p.y + d.y, nz = p.z + d.z;
        var nid = wb(world, nx, ny, nz);
        if (!nid || nid === WIRE) return;
        var entry = {
          x: nx, y: ny, z: nz, id: nid,
          name: redstoneName(nid, wm(world, nx, ny, nz))
        };
        if (isSourceId(nid)) sources.set(key(nx, ny, nz), entry);
        else if (isDeviceId(nid)) sinks.set(key(nx, ny, nz), entry);
      });
    });
    if (!wires.length) minPower = 0;
    return {
      wireCount: wires.length,
      truncated: collected.truncated,
      maxPower: maxPower, minPower: minPower,
      avgPower: wires.length
        ? Math.round((sum / wires.length) * 100) / 100 : 0,
      poweredCount: poweredCount,
      unpoweredCount: wires.length - poweredCount,
      sources: Array.from(sources.values()),
      sinks: Array.from(sinks.values()),
      endpoints: endpoints, branches: branches,
      summary: '紅石線 ' + wires.length + ' 格,訊號源 ' + sources.size +
        ' 個,裝置 ' + sinks.size + ' 個,最高強度 ' + maxPower
    };
  }
  function scanRedstone(world, min, max) {
    var counts = {};
    var total = 0;
    for (var y = min.y; y <= max.y; y++) {
      for (var z = min.z; z <= max.z; z++) {
        for (var x = min.x; x <= max.x; x++) {
          var id = wb(world, x, y, z);
          if (!isSourceId(id) && !isDeviceId(id) && id !== WIRE) continue;
          var name = redstoneName(id, wm(world, x, y, z));
          counts[name] = (counts[name] || 0) + 1;
          total++;
        }
      }
    }
    return { total: total, counts: counts };
  }
  /* 電路健檢:找出懸空、燃盡、卡住等常見問題(供 UI 提示) */
  function validateCircuit(world, min, max) {
    var issues = [];
    function add(x, y, z, severity, message) {
      if (issues.length < 200) {
        issues.push({ x: x, y: y, z: z, severity: severity,
          message: message });
      }
    }
    for (var y = min.y; y <= max.y; y++) {
      for (var z = min.z; z <= max.z; z++) {
        for (var x = min.x; x <= max.x; x++) {
          var id = wb(world, x, y, z);
          if (!id) continue;
          var meta = wm(world, x, y, z);
          if ((id === WIRE || id === PLATE || id === REPEATER) &&
              !hasSupportBelow(world, x, y, z)) {
            add(x, y, z, 'warning',
              redstoneName(id, meta) + ' 下方沒有支撐方塊');
          }
          if (id === RTORCH && isTorchBurnedOut(world, x, y, z)) {
            add(x, y, z, 'error', '紅石火把燃盡鎖定中,稍後自動恢復');
          }
          if (id === PISTON && !pistonHead(meta) && !pistonExtended(meta) &&
              getPower(world, x, y, z) > 0) {
            var plan = canExtendPiston(world, x, y, z);
            if (!plan.ok) {
              add(x, y, z, 'error', '活塞受電但推不動:' + plan.message);
            }
          }
          if (id === DOOR && !doorTrapdoor(meta)) {
            if (!doorTop(meta) && wb(world, x, y + 1, z) !== DOOR) {
              add(x, y, z, 'warning', '門缺少上半部');
            }
            if (doorTop(meta) && wb(world, x, y - 1, z) !== DOOR) {
              add(x, y, z, 'warning', '門缺少下半部');
            }
          }
          if (id === REPEATER && isObserverMeta(meta)) {
            var watched = addDir(pos(x, y, z), repeaterFacing(meta));
            if (wb(world, watched.x, watched.y, watched.z) === AIR) {
              add(x, y, z, 'info', '偵測器觀測方向目前是空氣');
            }
          }
          if (id === REPEATER && isComparatorMeta(meta) &&
              !isObserverMeta(meta)) {
            var desired = repeaterDesired(world, x, y, z, meta);
            if (desired.containerLevel === null && desired.input === 0) {
              add(x, y, z, 'info', '比較器背面沒有容器也沒有訊號輸入');
            }
          }
          if (id === TNT && (meta & 1)) {
            add(x, y, z, 'error', 'TNT 引信已點燃!');
          }
          if (id === WIRE && wirePowerOf(meta) === 0) {
            var nearSource = false;
            DIRS.forEach(function (d) {
              var nid = wb(world, x + d.x, y + d.y, z + d.z);
              if (isSourceId(nid)) nearSource = true;
            });
            if (nearSource) {
              add(x, y, z, 'info',
                '紅石線相鄰有訊號源但強度為 0(來源可能關閉或方向不對)');
            }
          }
        }
      }
    }
    return {
      ok: !issues.some(function (i) { return i.severity === 'error'; }),
      issues: issues,
      summary: issues.length
        ? '發現 ' + issues.length + ' 個提示/問題'
        : '電路健檢通過,未發現問題'
    };
  }

  /* ================= 區域匯出/匯入/旋轉 ================= */
  function rotateMeta(id, meta, turns) {
    turns = ((turns | 0) % 4 + 4) % 4;
    if (!turns) return meta & 255;
    if (id === LEVER || id === BUTTON) {
      var f = rotateFacing((meta >> 1) & 3, turns);
      return (meta & ~6) | (f << 1);
    }
    if (id === REPEATER) {
      var rf = rotateFacing(repeaterFacing(meta), turns);
      return (meta & ~12) | (rf << 2);
    }
    if (id === PISTON) {
      var pf = pistonFacing(meta);
      if (isHoriz(pf)) pf = rotateFacing(pf, turns);
      return (meta & ~7) | pf;
    }
    if (id === DOOR) {
      var df = rotateFacing(doorFacing(meta), turns);
      return (meta & ~12) | (df << 2);
    }
    if (id === BARREL || id === CHEST) {
      var cf = containerFacing(meta);
      if (isHoriz(cf)) cf = rotateFacing(cf, turns);
      return (meta & ~7) | cf;
    }
    return meta & 255;
  }
  function mirrorMeta(id, meta, axis) {
    axis = axis || 'x';
    if (id === LEVER || id === BUTTON) {
      return (meta & ~6) | (mirrorFacing((meta >> 1) & 3, axis) << 1);
    }
    if (id === REPEATER) {
      return (meta & ~12) |
        (mirrorFacing(repeaterFacing(meta), axis) << 2);
    }
    if (id === PISTON) {
      var pf = pistonFacing(meta);
      return (meta & ~7) | (isHoriz(pf) ? mirrorFacing(pf, axis) : pf);
    }
    if (id === DOOR) {
      return (meta & ~12) |
        (mirrorFacing(doorFacing(meta), axis) << 2);
    }
    if (id === BARREL || id === CHEST) {
      var cf = containerFacing(meta);
      return (meta & ~7) | (isHoriz(cf) ? mirrorFacing(cf, axis) : cf);
    }
    return meta & 255;
  }
  function exportRegion(world, min, max, opts) {
    opts = opts || {};
    var blocks = [];
    for (var y = min.y; y <= max.y; y++) {
      for (var z = min.z; z <= max.z; z++) {
        for (var x = min.x; x <= max.x; x++) {
          var id = wb(world, x, y, z);
          if (!id) continue;
          if (opts.redstoneOnly && !isSourceId(id) &&
              !isDeviceId(id) && id !== WIRE) continue;
          blocks.push({
            dx: x - min.x, dy: y - min.y, dz: z - min.z,
            id: id, meta: wm(world, x, y, z)
          });
        }
      }
    }
    return {
      version: 1, kind: 'kavalan-redstone-region',
      origin: pos(min.x, min.y, min.z),
      size: {
        x: max.x - min.x + 1, y: max.y - min.y + 1,
        z: max.z - min.z + 1
      },
      blocks: blocks
    };
  }
  function rotateOffset(dx, dz, sizeX, sizeZ, turns) {
    turns = ((turns | 0) % 4 + 4) % 4;
    if (turns === 0) return { dx: dx, dz: dz };
    if (turns === 1) return { dx: sizeZ - 1 - dz, dz: dx };
    if (turns === 2) return { dx: sizeX - 1 - dx, dz: sizeZ - 1 - dz };
    return { dx: dz, dz: sizeX - 1 - dx };
  }
  function importRegion(world, data, origin, opts) {
    opts = opts || {};
    if (!world || !data || !Array.isArray(data.blocks)) {
      return { ok: false, reason: 'bad_data', message: '匯入資料格式錯誤' };
    }
    ensureState(world);
    var turns = opts.rotate || 0;
    var sizeX = (data.size && data.size.x) || 1;
    var sizeZ = (data.size && data.size.z) || 1;
    var placed = 0;
    var seeds = [];
    data.blocks.forEach(function (b) {
      var dx = b.dx, dz = b.dz;
      if (opts.mirror === 'x') dx = sizeX - 1 - dx;
      if (opts.mirror === 'z') dz = sizeZ - 1 - dz;
      var rotated = rotateOffset(dx, dz, sizeX, sizeZ, turns);
      var x = origin.x + rotated.dx;
      var y = origin.y + b.dy;
      var z = origin.z + rotated.dz;
      var meta = b.meta || 0;
      if (opts.mirror) meta = mirrorMeta(b.id, meta, opts.mirror);
      if (turns) meta = rotateMeta(b.id, meta, turns);
      /* 匯入時清除瞬態:線強度重算、按鈕/壓力板釋放、TNT 熄火 */
      if (b.id === WIRE) meta = 0;
      if (b.id === BUTTON) meta = meta & ~9;
      if (b.id === PLATE) meta = meta & ~1;
      if (b.id === TNT) meta = meta & ~1;
      if (b.id === PISTON && pistonHead(meta)) return;
      if (b.id === PISTON) meta = meta & ~8;
      clearEdge(world, x, y, z);
      setB(world, x, y, z, b.id, meta, 'import');
      placed++;
      seeds.push(pos(x, y, z));
    });
    if (!opts.noUpdate) {
      seeds.forEach(function (s) { updateRedstone(world, s.x, s.y, s.z); });
    }
    return { ok: true, placed: placed };
  }

  /* ================= 無頭電路模擬器(CircuitSim) =================
   * 純邏輯、可在 Node 測試,也供 UI「紅石遊樂場」即時預覽。
   * ASCII 版面:每層是一個字串陣列(列 = z、字元 = x),多層以
   * 陣列的陣列表示(y 由下而上),或單一字串以空行分層。 */
  var LAYOUT_LEGEND = {
    '.': '空氣', ' ': '空氣', '#': '石頭', '=': '木板', 'i': '鐵塊',
    'g': '螢光石', 'G': '玻璃', 'O': '黑曜石', 'b': '基岩',
    'W': '紅石線', 'L': '拉桿(開)', 'l': '拉桿(關)',
    'B': '石質按鈕', 'u': '木質按鈕', 'P': '石質壓力板',
    'q': '木質壓力板', '*': '紅石燈', 'T': '紅石火把(亮)',
    't': '紅石火把(滅)', '>': '中繼器(輸出東)', '<': '中繼器(輸出西)',
    '^': '中繼器(輸出北)', 'v': '中繼器(輸出南)',
    'R': '中繼器(輸出東)', 'C': '比較器(輸出東)',
    'Y': '偵測器(觀測東)', 'p': '活塞(朝東)', 'S': '黏性活塞(朝東)',
    'D': '門(自動補上半部)', 'd': '地板門', 'X': 'TNT',
    'E': '木桶(發射器-lite)', 'H': '箱子(投擲器-lite)',
    'F': '熔爐', 'N': '書櫃(音符盒-lite)', 's': '黏液塊',
    'n': '燈籠', 'f': '營火'
  };
  function charToBlock(ch) {
    switch (ch) {
      case '.': case ' ': return null;
      case '#': return { id: ID.stone, meta: 0 };
      case '=': return { id: ID.planks, meta: 0 };
      case 'i': return { id: ID.iron_block, meta: 0 };
      case 'g': return { id: ID.glowstone, meta: 0 };
      case 'G': return { id: ID.glass, meta: 0 };
      case 'O': return { id: OBSIDIAN, meta: 0 };
      case 'b': return { id: BEDROCK, meta: 0 };
      case 'W': return { id: WIRE, meta: 0 };
      case 'L': return { id: LEVER, meta: makeLeverMeta(true, 3) };
      case 'l': return { id: LEVER, meta: makeLeverMeta(false, 3) };
      case 'B': return { id: BUTTON, meta: makeButtonMeta(false, 3, false) };
      case 'u': return { id: BUTTON, meta: makeButtonMeta(false, 3, true) };
      case 'P': return { id: PLATE, meta: makePlateMeta(false, true) };
      case 'q': return { id: PLATE, meta: makePlateMeta(false, false) };
      case '*': return { id: LAMP, meta: 0 };
      case 'T': return { id: RTORCH, meta: 1 };
      case 't': return { id: RTORCH, meta: 0 };
      case '>': case 'R':
        return { id: REPEATER, meta: makeRepeaterMeta({ facing: 3 }) };
      case '<': return { id: REPEATER, meta: makeRepeaterMeta({ facing: 2 }) };
      case '^': return { id: REPEATER, meta: makeRepeaterMeta({ facing: 0 }) };
      case 'v': return { id: REPEATER, meta: makeRepeaterMeta({ facing: 1 }) };
      case 'C':
        return { id: REPEATER,
          meta: makeRepeaterMeta({ facing: 3, comparator: true }) };
      case 'Y':
        return { id: REPEATER,
          meta: makeRepeaterMeta({ facing: 3, observer: true }) };
      case 'p': return { id: PISTON, meta: makePistonMeta({ facing: 3 }) };
      case 'S':
        return { id: PISTON,
          meta: makePistonMeta({ facing: 3, sticky: true }) };
      case 'D': return { id: DOOR, meta: makeDoorMeta({ facing: 0 }) };
      case 'd':
        return { id: DOOR,
          meta: makeDoorMeta({ facing: 0, trapdoor: true }) };
      case 'X': return { id: TNT, meta: 0 };
      case 'E': return { id: BARREL, meta: 3 };
      case 'H': return { id: CHEST, meta: 5 };
      case 'F': return { id: FURNACE, meta: 0 };
      case 'N': return { id: BOOKSHELF, meta: 0 };
      case 's': return { id: SLIME, meta: 0 };
      case 'n': return { id: ID.lantern, meta: 0 };
      case 'f': return { id: ID.campfire, meta: 0 };
      default: return undefined;
    }
  }
  function parseLayout(layout) {
    var layers;
    if (typeof layout === 'string') {
      layers = layout.split(/\n\s*\n/).map(function (layer) {
        return layer.split('\n').filter(function (row) {
          return row.length > 0;
        });
      });
    } else if (Array.isArray(layout) && layout.length &&
               typeof layout[0] === 'string') {
      layers = [layout];
    } else if (Array.isArray(layout)) {
      layers = layout;
    } else {
      layers = [];
    }
    var width = 0, depth = 0;
    layers.forEach(function (layer) {
      depth = Math.max(depth, layer.length);
      layer.forEach(function (row) {
        width = Math.max(width, String(row).length);
      });
    });
    return { layers: layers, width: width, depth: depth,
      height: layers.length };
  }
  function createStubWorld() {
    return {
      blocks: new Map(), meta: new Map(), events: [], entities: [],
      blockEntities: new Map(), scheduledTicks: []
    };
  }
  function CircuitSim(opts) {
    opts = opts || {};
    this.world = opts.world || createStubWorld();
    ensureState(this.world);
    this.bounds = null;
  }
  CircuitSim.prototype.set = function (x, y, z, id, meta, opts) {
    opts = opts || {};
    clearEdge(this.world, x, y, z);
    setB(this.world, x, y, z, id, meta || 0, 'sim_set');
    if (opts.update) updateRedstone(this.world, x, y, z);
    return this;
  };
  CircuitSim.prototype.get = function (x, y, z) {
    return wb(this.world, x, y, z);
  };
  CircuitSim.prototype.meta = function (x, y, z) {
    return wm(this.world, x, y, z);
  };
  CircuitSim.prototype.power = function (x, y, z) {
    return getPower(this.world, x, y, z);
  };
  CircuitSim.prototype.wirePower = function (x, y, z) {
    return wirePowerOf(wm(this.world, x, y, z));
  };
  CircuitSim.prototype.isPowered = function (x, y, z) {
    return isPowered(this.world, x, y, z);
  };
  CircuitSim.prototype.place = function (x, y, z, item, facing, opts) {
    opts = opts || {};
    if (opts.ignoreSupport === undefined) opts.ignoreSupport = true;
    return placeRedstone(this.world, x, y, z, item, facing, opts);
  };
  CircuitSim.prototype.breakBlock = function (x, y, z) {
    return breakRedstone(this.world, x, y, z);
  };
  CircuitSim.prototype.toggleLever = function (x, y, z) {
    return toggleLever(this.world, x, y, z);
  };
  CircuitSim.prototype.setLever = function (x, y, z, on) {
    return setLever(this.world, x, y, z, on);
  };
  CircuitSim.prototype.pressButton = function (x, y, z) {
    return pressButton(this.world, x, y, z);
  };
  CircuitSim.prototype.update = function (x, y, z) {
    return updateRedstone(this.world, x, y, z);
  };
  CircuitSim.prototype.tick = function (n) {
    advanceTicks(this.world, (n === undefined) ? 1 : n);
    return this;
  };
  CircuitSim.prototype.tickSeconds = function (seconds) {
    tickRedstone(this.world, seconds);
    return this;
  };
  CircuitSim.prototype.now = function () { return worldTick(this.world); };
  CircuitSim.prototype.events = function () {
    return this.world.events.slice();
  };
  CircuitSim.prototype.drainEvents = function () {
    var out = this.world.events;
    this.world.events = [];
    return out;
  };
  CircuitSim.prototype.setContainer = function (x, y, z, slots) {
    if (!this.world.blockEntities) this.world.blockEntities = new Map();
    mapSet(this.world.blockEntities, key(x, y, z), { slots: slots });
    updateRedstone(this.world, x, y, z);
    return this;
  };
  CircuitSim.prototype.addEntity = function (entity) {
    this.world.entities.push(entity);
    updatePlates(this.world, this.world.entities);
    return this;
  };
  CircuitSim.prototype.fillFloor = function (y, minX, minZ, maxX, maxZ, id) {
    for (var z = minZ; z <= maxZ; z++) {
      for (var x = minX; x <= maxX; x++) {
        setB(this.world, x, y, z, id || ID.stone, 0, 'sim_floor');
      }
    }
    return this;
  };
  CircuitSim.prototype.loadLayout = function (layout, origin, opts) {
    opts = opts || {};
    origin = origin || pos(0, 0, 0);
    var parsed = parseLayout(layout);
    var warnings = [];
    var placed = 0;
    var doorBottoms = [];
    for (var y = 0; y < parsed.layers.length; y++) {
      var layer = parsed.layers[y];
      for (var z = 0; z < layer.length; z++) {
        var row = String(layer[z]);
        for (var x = 0; x < row.length; x++) {
          var block = charToBlock(row[x]);
          if (block === undefined) {
            warnings.push('未知版面字元「' + row[x] + '」於 (' +
              x + ', ' + y + ', ' + z + ')');
            continue;
          }
          if (!block) continue;
          var wx = origin.x + x, wy = origin.y + y, wz = origin.z + z;
          clearEdge(this.world, wx, wy, wz);
          setB(this.world, wx, wy, wz, block.id, block.meta, 'sim_load');
          placed++;
          if (block.id === DOOR && !doorTrapdoor(block.meta)) {
            doorBottoms.push(pos(wx, wy, wz));
          }
        }
      }
    }
    doorBottoms.forEach(function (p) {
      if (wb(this.world, p.x, p.y + 1, p.z) === AIR) {
        setB(this.world, p.x, p.y + 1, p.z, DOOR,
          makeDoorMeta({ facing: 0, top: true }), 'sim_load');
      }
    }.bind(this));
    this.bounds = {
      min: pos(origin.x, origin.y, origin.z),
      max: pos(origin.x + parsed.width - 1,
        origin.y + Math.max(1, parsed.height) - 1,
        origin.z + parsed.depth - 1)
    };
    if (opts.floor) {
      this.fillFloor(origin.y - 1, origin.x, origin.z,
        origin.x + parsed.width - 1, origin.z + parsed.depth - 1);
    }
    if (!opts.noRefresh) this.refresh();
    return { placed: placed, warnings: warnings, parsed: parsed };
  };
  CircuitSim.prototype.refresh = function () {
    if (this.bounds) {
      return refreshRegion(this.world,
        this.bounds.min.x, this.bounds.min.y, this.bounds.min.z,
        this.bounds.max.x + 1, this.bounds.max.y + 1,
        this.bounds.max.z + 1);
    }
    return { updated: 0, changes: 0 };
  };
  CircuitSim.prototype.snapshot = function (min, max) {
    min = min || (this.bounds && this.bounds.min) || pos(0, 0, 0);
    max = max || (this.bounds && this.bounds.max) || pos(0, 0, 0);
    var cells = [];
    for (var y = min.y; y <= max.y; y++) {
      for (var z = min.z; z <= max.z; z++) {
        for (var x = min.x; x <= max.x; x++) {
          var id = wb(this.world, x, y, z);
          if (!id) continue;
          cells.push({
            x: x, y: y, z: z, id: id, meta: wm(this.world, x, y, z),
            name: redstoneName(id, wm(this.world, x, y, z)),
            power: getPower(this.world, x, y, z)
          });
        }
      }
    }
    return cells;
  };
  /* 把一層渲染回 ASCII(線以十六進位強度顯示,方便除錯/測試比對) */
  CircuitSim.prototype.renderLayer = function (y, min, max) {
    min = min || (this.bounds && this.bounds.min) || pos(0, 0, 0);
    max = max || (this.bounds && this.bounds.max) || pos(0, 0, 0);
    var rows = [];
    for (var z = min.z; z <= max.z; z++) {
      var row = '';
      for (var x = min.x; x <= max.x; x++) {
        var id = wb(this.world, x, y, z);
        var meta = wm(this.world, x, y, z);
        if (!id) row += '.';
        else if (id === WIRE) {
          row += wirePowerOf(meta).toString(16);
        } else if (id === LEVER) row += leverOn(meta) ? 'L' : 'l';
        else if (id === LAMP) row += lampLit(meta) ? '*' : 'o';
        else if (id === RTORCH) row += torchLit(meta) ? 'T' : 't';
        else if (id === REPEATER) {
          var arrows = ['^', 'v', '<', '>'];
          row += isObserverMeta(meta) ? 'Y'
            : (isComparatorMeta(meta) ? 'C'
              : arrows[repeaterFacing(meta)]);
        } else if (id === PISTON) row += pistonHead(meta) ? 'H' : 'p';
        else if (id === DOOR) row += doorOpen(meta) ? '/' : 'D';
        else if (id === ID.stone) row += '#';
        else if (id === TNT) row += 'X';
        else row += '?';
      }
      rows.push(row);
    }
    return rows;
  };
  /* 執行 ASCII 版面:載入 → 依 tick 套用動作 → 推進 ticks。
   * actions:[{tick, do:'toggleLever'|'setLever'|'pressButton'|
   *   'break'|'set', x,y,z, value, id, meta}] */
  function simulateCircuit(layout, opts) {
    opts = opts || {};
    var sim = new CircuitSim();
    var origin = opts.origin || pos(0, 0, 0);
    var load = sim.loadLayout(layout, origin, { floor: !!opts.floor });
    if (typeof opts.setup === 'function') opts.setup(sim);
    var ticks = (opts.ticks === undefined) ? 0 : opts.ticks;
    var actions = (opts.actions || []).slice().sort(function (a, b) {
      return (a.tick || 0) - (b.tick || 0);
    });
    function applyAction(action) {
      var x = origin.x + (action.x || 0);
      var y = origin.y + (action.y || 0);
      var z = origin.z + (action.z || 0);
      if (action.do === 'toggleLever') sim.toggleLever(x, y, z);
      else if (action.do === 'setLever') {
        sim.setLever(x, y, z, !!action.value);
      } else if (action.do === 'pressButton') sim.pressButton(x, y, z);
      else if (action.do === 'break') sim.breakBlock(x, y, z);
      else if (action.do === 'set') {
        sim.set(x, y, z, action.id, action.meta || 0, { update: true });
      } else if (action.do === 'place') {
        sim.place(x, y, z, action.item, action.facing);
      }
    }
    for (var t = 0; t < ticks; t++) {
      actions.filter(function (a) { return (a.tick || 0) === t; })
        .forEach(applyAction);
      sim.tick(1);
    }
    actions.filter(function (a) { return (a.tick || 0) >= ticks; })
      .forEach(applyAction);
    return {
      sim: sim, world: sim.world, load: load,
      events: sim.events(),
      snapshot: sim.snapshot(),
      render: sim.renderLayer(origin.y),
      tick: sim.now()
    };
  }

  /* ================= 邏輯閘 =================
   * 火把是反相器(NOR 的核心):多個輸入先各自反相或直接併線,
   * 再經火把反相即可組出各種閘。以下定義含真值表、所需火把數、
   * 延遲與 ASCII 版面(有版面者皆可直接 simulateCircuit 驗證)。 */
  var GATE_DEFS = {
    buffer: {
      zh: '緩衝器', inputs: 1, torches: 0, delayTicks: 0,
      desc: '輸出 = 輸入;長距離時以中繼器放大並隔離方向。',
      build: '拉桿 → 紅石線 → 燈;超過 15 格插入中繼器。',
      layout: ['LWWW*'], inputCells: [[0, 0]], outputCell: [4, 0]
    },
    not: {
      zh: 'NOT 反相閘', inputs: 1, torches: 1, delayTicks: 0,
      desc: '輸出 = 非輸入。輸入經導電方塊熄滅火把。',
      build: '輸入線 → 石頭 → 紅石火把 → 輸出線。',
      layout: ['LW#TW*'], inputCells: [[0, 0]], outputCell: [5, 0]
    },
    or: {
      zh: 'OR 或閘', inputs: 2, torches: 0, delayTicks: 0,
      desc: '任一輸入為真,輸出為真;紅石線直接併線即是 OR。',
      build: '兩條輸入線併入同一條輸出線。',
      layout: ['LWW*', '..W.', 'lWW.'],
      inputCells: [[0, 0], [0, 2]], outputCell: [3, 0]
    },
    nor: {
      zh: 'NOR 或非閘', inputs: 2, torches: 1, delayTicks: 0,
      desc: '兩輸入皆假時輸出為真;OR 併線後經火把反相。',
      build: '輸入併線 → 石頭 → 火把 → 輸出。',
      layout: ['LWW#TW*', '..W....', 'lWW....'],
      inputCells: [[0, 0], [0, 2]], outputCell: [6, 0]
    },
    and: {
      zh: 'AND 及閘', inputs: 2, torches: 3, delayTicks: 0,
      desc: '兩輸入皆真,輸出才為真;等價於 NOT((NOT A) OR (NOT B))。',
      build: 'A、B 各經火把反相後併線,再經石頭+火把反相輸出。',
      layout: ['LW#TWW#TW*', '....W.....', 'lW#TWW....'],
      inputCells: [[0, 0], [0, 2]], outputCell: [9, 0]
    },
    nand: {
      zh: 'NAND 及非閘', inputs: 2, torches: 4, delayTicks: 0,
      desc: 'AND 輸出再反相;兩輸入皆真時輸出為假,其餘為真。',
      build: 'AND 閘輸出線 → 石頭 → 火把 → 輸出。',
      layout: ['LW#TWW#TW#TW*', '....W........', 'lW#TWW.......'],
      inputCells: [[0, 0], [0, 2]], outputCell: [12, 0]
    },
    xor: {
      zh: 'XOR 互斥或閘', inputs: 2, torches: 5, delayTicks: 4,
      desc: '兩輸入不同時輸出為真;等價於 (A OR B) AND NOT(A AND B)。',
      build: '以 OR 閘與 NAND 閘輸出再做 AND;或用中繼器鎖定式 XOR(較省空間但需延遲對齊)。',
      layout: null, inputCells: null, outputCell: null
    },
    xnor: {
      zh: 'XNOR 同或閘', inputs: 2, torches: 6, delayTicks: 4,
      desc: '兩輸入相同時輸出為真;XOR 輸出再反相。',
      build: 'XOR 閘輸出 → 石頭 → 火把 → 輸出。',
      layout: null, inputCells: null, outputCell: null
    }
  };
  function gateInfo(name) {
    var def = GATE_DEFS[String(name || '').toLowerCase()];
    if (!def) return null;
    return {
      name: String(name).toLowerCase(), zh: def.zh, inputs: def.inputs,
      torches: def.torches, delayTicks: def.delayTicks,
      desc: def.desc, build: def.build, layout: def.layout,
      inputCells: def.inputCells, outputCell: def.outputCell
    };
  }
  function evaluateGate(name, inputs) {
    var keyName = String(name || '').toLowerCase();
    var a = !!(inputs && inputs[0]);
    var b = !!(inputs && inputs[1]);
    switch (keyName) {
      case 'buffer': return a;
      case 'not': return !a;
      case 'and': return a && b;
      case 'or': return a || b;
      case 'nand': return !(a && b);
      case 'nor': return !(a || b);
      case 'xor': return a !== b;
      case 'xnor': return a === b;
      default: return null;
    }
  }
  function truthTable(name) {
    var def = GATE_DEFS[String(name || '').toLowerCase()];
    if (!def) return null;
    var rows = [];
    var combos = Math.pow(2, def.inputs);
    for (var i = 0; i < combos; i++) {
      var inputs = [];
      for (var bit = def.inputs - 1; bit >= 0; bit--) {
        inputs.push(!!(i & (1 << bit)));
      }
      rows.push({ inputs: inputs, output: evaluateGate(name, inputs) });
    }
    return rows;
  }
  function identifyGate(rows, inputCount) {
    var matches = [];
    Object.keys(GATE_DEFS).forEach(function (name) {
      if (GATE_DEFS[name].inputs !== inputCount) return;
      var table = truthTable(name);
      var same = table.every(function (row, i) {
        return rows[i] && rows[i].output === row.output;
      });
      if (same) matches.push(name);
    });
    return matches;
  }
  /* 實測世界中一組拉桿 → 輸出格的真值表並辨識閘型。
   * 會暫時切換拉桿並推進 tick 讓中繼器安定,結束後還原拉桿狀態。 */
  function probeGate(world, leverPositions, outputPos, opts) {
    opts = opts || {};
    if (!world || !Array.isArray(leverPositions) || !outputPos) {
      return { ok: false, reason: 'bad_args' };
    }
    ensureState(world);
    var settleTicks = (opts.settleTicks === undefined)
      ? 10 : opts.settleTicks;
    var saved = leverPositions.map(function (p) {
      return leverOn(wm(world, p.x, p.y, p.z));
    });
    var rows = [];
    var combos = Math.pow(2, leverPositions.length);
    for (var i = 0; i < combos; i++) {
      var inputs = [];
      for (var bit = leverPositions.length - 1; bit >= 0; bit--) {
        inputs.push(!!(i & (1 << bit)));
      }
      leverPositions.forEach(function (p, idx) {
        setLever(world, p.x, p.y, p.z, inputs[idx]);
      });
      if (settleTicks > 0) advanceTicks(world, settleTicks);
      rows.push({
        inputs: inputs,
        output: getPower(world, outputPos.x, outputPos.y, outputPos.z) > 0,
        power: getPower(world, outputPos.x, outputPos.y, outputPos.z)
      });
    }
    leverPositions.forEach(function (p, idx) {
      setLever(world, p.x, p.y, p.z, saved[idx]);
    });
    if (settleTicks > 0) advanceTicks(world, settleTicks);
    var identified = identifyGate(rows, leverPositions.length);
    return {
      ok: true, rows: rows, identified: identified,
      identifiedZh: identified.map(function (name) {
        return GATE_DEFS[name].zh;
      }),
      restored: true
    };
  }
  /* 驗證內建閘版面:逐一模擬所有輸入組合(供測試與遊樂場自檢) */
  function verifyGateLayouts() {
    var results = {};
    Object.keys(GATE_DEFS).forEach(function (name) {
      var def = GATE_DEFS[name];
      if (!def.layout) {
        results[name] = { skipped: true, reason: '無內建版面' };
        return;
      }
      var rows = [];
      var combos = Math.pow(2, def.inputs);
      var allOk = true;
      for (var i = 0; i < combos; i++) {
        var inputs = [];
        for (var bit = def.inputs - 1; bit >= 0; bit--) {
          inputs.push(!!(i & (1 << bit)));
        }
        var actions = def.inputCells.map(function (cell, idx) {
          return {
            tick: 0, do: 'setLever', x: cell[0], z: cell[1],
            value: inputs[idx]
          };
        });
        var run = simulateCircuit(def.layout,
          { ticks: 4, actions: actions });
        var out = run.sim.power(def.outputCell[0], 0, def.outputCell[1]) > 0;
        var expected = evaluateGate(name, inputs);
        if (out !== expected) allOk = false;
        rows.push({ inputs: inputs, output: out, expected: expected });
      }
      results[name] = { ok: allOk, rows: rows };
    });
    return results;
  }

  /* ================= 遊樂場範例與提示 ================= */
  var EXAMPLES = [
    { key: 'lever_lamp', title: '拉桿點燈', ticks: 2,
      desc: '最基本的電路:拉桿輸出 15,紅石線每格衰減 1,燈受電點亮。',
      layout: ['LWWW*'] },
    { key: 'not_gate', title: 'NOT 反相閘', ticks: 2,
      desc: '拉桿開啟時經石頭熄滅火把,燈滅;拉桿關閉時火把點亮,燈亮。',
      layout: ['LW#TW*'],
      actions: [{ tick: 1, do: 'toggleLever', x: 0, z: 0 }] },
    { key: 'or_gate', title: 'OR 或閘', ticks: 2,
      desc: '兩支拉桿併線,任一開啟燈就亮。',
      layout: GATE_DEFS.or.layout },
    { key: 'and_gate', title: 'AND 及閘', ticks: 2,
      desc: '兩支拉桿都開啟燈才亮(三支火把組成)。試著只開一支看看。',
      layout: GATE_DEFS.and.layout,
      actions: [{ tick: 1, do: 'setLever', x: 0, z: 2, value: true }] },
    { key: 'button_lamp', title: '按鈕短脈衝', ticks: 14,
      desc: '石質按鈕按下後輸出 10 tick 自動彈回,燈亮一下就滅。',
      layout: ['BWW*'],
      actions: [{ tick: 0, do: 'pressButton', x: 0, z: 0 }] },
    { key: 'repeater_delay', title: '中繼器延遲與放大', ticks: 10,
      desc: '中繼器把訊號放大回 15 並延遲 1 紅石 tick;右鍵可調整 1~4 檔。',
      layout: ['LW>WW*'] },
    { key: 'comparator_fill', title: '比較器讀取容器', ticks: 6,
      desc: '箱子半滿時比較器輸出約 8,紅石線強度隨裝填程度變化。',
      layout: ['HCW*'],
      setup: function (sim) {
        sim.setContainer(0, 0, 0, [
          { id: ID.stone, count: 32 }, { id: ID.stone, count: 32 },
          { id: ID.stone, count: 32 }, { id: ID.stone, count: 32 }
        ]);
      } },
    { key: 'observer_pulse', title: '偵測器脈衝', ticks: 2,
      desc: '偵測器觀測東方格子;放上方塊的瞬間,背面輸出短脈衝點燈。',
      layout: ['*WY.'],
      actions: [{ tick: 1, do: 'place', x: 3, z: 0, item: 'stone' }] },
    { key: 'piston_push', title: '活塞推動', ticks: 2,
      desc: '活塞受電伸出,推動前方兩顆石頭;最多可推 12 格,黑曜石推不動。',
      layout: ['LWp##.'] },
    { key: 'sticky_pull', title: '黏性活塞拉回', ticks: 5,
      desc: '黏性活塞伸出推石頭,斷電收回時把石頭拉回原位。',
      layout: ['LWS#.'],
      actions: [{ tick: 2, do: 'setLever', x: 0, z: 0, value: false }] },
    { key: 'plate_door', title: '壓力板自動門', ticks: 2,
      desc: '木質壓力板連掉落物都能感應;踩上開門,離開關門。',
      layout: ['qWD'],
      setup: function (sim) {
        sim.addEntity({ x: 0.5, y: 0, z: 0.5, type: 'item' });
      } },
    { key: 'barrel_eject', title: '木桶發射器-lite', ticks: 3,
      desc: '供電上升緣噴出一件物品;持續供電不會連發,需要斷電再供電。',
      layout: ['lWE'],
      setup: function (sim) {
        sim.setContainer(2, 0, 0, [{ id: ID.stone, count: 3 }]);
      },
      actions: [{ tick: 1, do: 'toggleLever', x: 0, z: 0 }] },
    { key: 'note_block', title: '音符盒-lite', ticks: 3,
      desc: '書櫃受電發聲,下方木板決定音色為貝斯;右鍵調整五聲音階音高。',
      layout: [['..='], ['lWN']],
      actions: [{ tick: 1, do: 'toggleLever', x: 0, y: 1, z: 0 }] },
    { key: 'repeater_clock', title: '中繼器時鐘', ticks: 16,
      desc: '四支中繼器首尾相連,脈衝繞圈循環;週期 = 各延遲總和。',
      layout: ['>v', '^<'],
      actions: [{ tick: 0, do: 'set', x: 0, z: 0, id: REPEATER,
        meta: makeRepeaterMeta({ facing: 3, powered: true }) }] },
    { key: 'tnt_warning', title: 'TNT 點燃(小心)', ticks: 2,
      desc: 'TNT 受電上升緣點燃 80 tick 引信後爆炸;範例預設拉桿關閉。',
      layout: ['lWX'] }
  ];
  var EXAMPLE_BY_KEY = {};
  EXAMPLES.forEach(function (ex) { EXAMPLE_BY_KEY[ex.key] = ex; });
  function listExamples() {
    return EXAMPLES.map(function (ex) {
      return { key: ex.key, title: ex.title, desc: ex.desc,
        layout: ex.layout, ticks: ex.ticks };
    });
  }
  function simulateExample(keyName, opts) {
    var ex = EXAMPLE_BY_KEY[keyName];
    if (!ex) return null;
    opts = opts || {};
    return simulateCircuit(ex.layout, {
      ticks: (opts.ticks === undefined) ? ex.ticks : opts.ticks,
      actions: opts.actions || ex.actions || [],
      setup: ex.setup,
      floor: opts.floor
    });
  }
  var PLAYGROUND_HINTS = {
    power: {
      title: '訊號強度',
      body: '訊號源輸出 15,紅石線每格衰減 1,所以一條線最遠傳 15 格。' +
        '超過就插入中繼器放大回 15。線的顏色越亮代表強度越高。'
    },
    wire: {
      title: '紅石線接法',
      body: '線可以沿實心方塊側面上下斜坡連接,但上方被實心方塊壓住時' +
        '往上連接會被切斷。併線就是 OR 閘:任一輸入有電,輸出就有電。'
    },
    torch: {
      title: '紅石火把與反相',
      body: '火把平常點亮輸出 15;它相鄰的導電方塊被充能時熄滅。' +
        '接法:輸入線 → 石頭 → 火把 → 輸出線,就是 NOT 閘。' +
        '火把快速閃爍會燃盡鎖定一段時間,時鐘請用中繼器做。'
    },
    repeater: {
      title: '中繼器',
      body: '中繼器單向傳輸:背面進、正面出,放大到 15,延遲 1~4 紅石 tick' +
        '(右鍵調整)。側面被另一支中繼器正面指向時會鎖定輸出,' +
        '可用來做記憶電路。'
    },
    comparator: {
      title: '比較器',
      body: '比較器讀取背面容器裝填程度輸出 0~15(空=0、滿=15)。' +
        '比較模式:背面 ≥ 側面才輸出背面強度;減法模式:輸出背面 − 側面。' +
        '右鍵切換模式。'
    },
    observer: {
      title: '偵測器',
      body: '偵測器盯著觀測方向的格子,方塊一變化就在背面輸出 2 tick 脈衝。' +
        '適合做自動農場、方塊更新偵測與脈衝產生器。'
    },
    piston: {
      title: '活塞',
      body: '活塞最多推 12 個方塊;黑曜石、基岩、伸出中的活塞與容器推不動。' +
        '黏性活塞收回時拉回一格;黏液塊會黏住相鄰方塊一起移動。' +
        '活塞還有準連接:正上方一格受電,活塞也會伸出。'
    },
    door: {
      title: '門與壓力板',
      body: '壓力板接門就是自動門。木質壓力板感應任何實體(含掉落物),' +
        '石質只感應玩家與生物。門受電時以訊號為準,不能手動開關。'
    },
    clock: {
      title: '時鐘電路',
      body: '把中繼器首尾相連成環,給一個脈衝就會循環,週期是各延遲總和。' +
        '火把時鐘在本模擬中會因燃盡保護而停下,請改用中繼器環。'
    },
    gates: {
      title: '邏輯閘',
      body: '併線 = OR;火把 = NOT;兩輸入各反相後併線再反相 = AND。' +
        '遊樂場內建 AND/OR/NOT/NOR/NAND 版面可直接載入實驗,' +
        '也可用 probeGate 實測你自己接的電路是哪一種閘。'
    },
    burnout: {
      title: '火把燃盡',
      body: '火把在 60 tick 內切換 8 次以上會燃盡,鎖定熄滅 60 tick 後恢復。' +
        '這是為了避免無延遲振盪迴路拖垮模擬;需要快速脈衝請用偵測器或中繼器。'
    },
    quasi: {
      title: '準連接',
      body: '活塞正上方一格若會被供電(例如上方有受電的線或方塊),' +
        '活塞也會視為受電伸出。這是原版的準連接行為,接線時請留意。'
    },
    slope: {
      title: '斜坡連接',
      body: '紅石線能爬上一格高的實心方塊:下層線與上層線斜向相連。' +
        '但下層線正上方若有實心方塊壓住,連接就被切斷——' +
        '這可以用來做訊號隔離。'
    },
    eject: {
      title: '發射器/投擲器-lite',
      body: '木桶與箱子在供電上升緣噴/投出一件物品,持續供電不會連發。' +
        '用按鈕或時鐘脈衝即可連續發射。'
    },
    note: {
      title: '音符盒-lite',
      body: '書櫃受電上升緣發聲,音高是五聲音階 25 音,右鍵調整;' +
        '下方方塊材質決定音色:木頭貝斯、石頭大鼓、沙子小鼓、玻璃踩鑔。'
    }
  };
  function playgroundHint(topic) {
    if (!topic) {
      return Object.keys(PLAYGROUND_HINTS).map(function (keyName) {
        return { topic: keyName, title: PLAYGROUND_HINTS[keyName].title };
      });
    }
    var hint = PLAYGROUND_HINTS[String(topic).toLowerCase()];
    if (!hint) return null;
    return {
      topic: String(topic).toLowerCase(), title: hint.title,
      body: hint.body
    };
  }
  function listPlaygroundTopics() {
    return Object.keys(PLAYGROUND_HINTS);
  }

  /* ================= 匯出 API ================= */
  primeTntInternal._redstoneLite = true;
  V.REDSTONE_COMPONENTS = COMPONENT_INFO;
  V.LAYOUT_LEGEND = LAYOUT_LEGEND;
  V.GATE_DEFS = GATE_DEFS;
  V.EXAMPLES = EXAMPLES;
  V.MAX_POWER = MAX_POWER;
  V.MAX_PUSH = MAX_PUSH;
  V.TICKS_PER_SECOND = TICKS_PER_SECOND;

  V.redstoneName = redstoneName;
  V.componentInfo = componentInfo;
  V.listRedstoneComponents = function () {
    return COMPONENT_INFO.map(function (info) {
      return {
        key: info.key, id: info.id, zh: info.zh, en: info.en,
        role: info.role, desc: info.desc, recipe: info.recipe
      };
    });
  };
  V.isSolidIdRedstone = isSolidId;
  V.isConductiveId = isConductiveId;
  V.isSourceId = isSourceId;
  V.isDeviceId = isDeviceId;
  V.isAttachmentId = isAttachmentId;
  V.isTileEntityId = isTileEntityId;
  V.isImmovableId = isImmovableId;
  V.isContainerId = isContainerId;
  V.lightEmission = lightEmission;
  V.parseFacing = parseFacing;
  V.facingName = facingName;
  V.facingZh = facingZh;
  V.oppositeFacing = opposite;
  V.rotateFacing = rotateFacing;
  V.mirrorFacing = mirrorFacing;

  /* meta 存取子 */
  V.wirePowerOf = wirePowerOf;
  V.leverOn = leverOn;
  V.leverFacing = leverFacing;
  V.makeLeverMeta = makeLeverMeta;
  V.buttonPressed = buttonPressed;
  V.buttonFacing = buttonFacing;
  V.buttonWooden = buttonWooden;
  V.makeButtonMeta = makeButtonMeta;
  V.platePressed = platePressed;
  V.plateStone = plateStone;
  V.makePlateMeta = makePlateMeta;
  V.torchLit = torchLit;
  V.repeaterDelay = repeaterDelay;
  V.repeaterFacing = repeaterFacing;
  V.repeaterPowered = repeaterPowered;
  V.isComparatorMeta = isComparatorMeta;
  V.isObserverMeta = isObserverMeta;
  V.comparatorSubtract = comparatorSubtract;
  V.makeRepeaterMeta = makeRepeaterMeta;
  V.lampLit = lampLit;
  V.pistonFacing = pistonFacing;
  V.pistonExtended = pistonExtended;
  V.pistonSticky = pistonSticky;
  V.pistonHead = pistonHead;
  V.makePistonMeta = makePistonMeta;
  V.doorOpen = doorOpen;
  V.doorTop = doorTop;
  V.doorFacing = doorFacing;
  V.doorTrapdoor = doorTrapdoor;
  V.makeDoorMeta = makeDoorMeta;

  /* 供電查詢 */
  V.getPower = getPower;
  V.isPowered = isPowered;
  V.powerFromCell = powerFromCell;
  V.strongPowerLevel = strongPowerLevel;
  V.solidPowerLevel = solidPowerLevel;
  V.isStronglyPowered = isStronglyPowered;
  V.isWeaklyPowered = isWeaklyPowered;
  V.torchInputPower = torchInputPower;
  V.repeaterBackPower = repeaterBackPower;
  V.repeaterSidePower = repeaterSidePower;
  V.repeaterDesired = repeaterDesired;
  V.repeaterOutputLevel = repeaterOutputLevel;
  V.repeaterOutputFacing = repeaterOutputFacing;
  V.inspectPower = inspectPower;
  V.describeBlock = describeBlock;
  V.wireConnections = wireConnections;
  V.wireNeighbors = wireNeighbors;
  V.collectWires = collectWires;
  V.computeWirePowers = computeWirePowers;

  /* 模擬推進 */
  V.updateRedstone = updateRedstone;
  V.updateRedstoneAt = updateRedstone;
  V.redstonePowerAt = getPower;
  V.onBlockChanged = onBlockChanged;
  V.onNeighborUpdate = onNeighborUpdate;
  V.checkObserver = checkObserver;
  V.syncExternalSwitch = syncExternalSwitch;
  V.tickRedstoneTicks = tickRedstoneTicks;
  V.tickRedstoneSeconds = tickRedstoneSeconds;
  V.notifyBlockChange = notifyBlockChange;
  V.tickRedstone = tickRedstone;
  V.advanceTicks = advanceTicks;
  V.scheduleRedstone = schedule;
  V.findScheduled = findScheduled;
  V.cancelScheduled = cancelScheduled;
  V.redstoneQueueLength = queueLength;
  V.refreshRegion = refreshRegion;
  V.worldTick = worldTick;

  /* 元件操作 */
  V.setLever = setLever;
  V.toggleLever = toggleLever;
  V.pressButton = pressButton;
  V.releaseButton = releaseButton;
  V.updatePlates = updatePlates;
  V.setPlatePressed = setPlatePressed;
  V.isTorchBurnedOut = isTorchBurnedOut;
  V.comparatorOutput = comparatorOutput;
  V.containerFillRatio = containerFillRatio;
  V.containerFillLevel = containerFillLevel;
  V.applyRepeaterState = applyRepeaterState;
  V.cycleRepeaterDelay = cycleRepeaterDelay;
  V.toggleComparatorMode = toggleComparatorMode;
  V.tryExtendPiston = tryExtendPiston;
  V.retractPiston = retractPiston;
  V.canExtendPiston = canExtendPiston;
  V.planPush = planPush;
  V.pistonPreview = pistonPreview;
  V.doorBottomPos = doorBottomPos;
  V.isDoorOpen = isDoorOpen;
  V.setDoorOpen = setDoorOpen;
  V.toggleDoor = toggleDoor;
  V.primeTnt = primeTntInternal;
  V.explodeTnt = explodeTnt;
  V.defuseTnt = defuseTnt;
  V.ejectFromContainer = ejectFromContainer;
  V.takeOneItem = takeOneItem;
  V.notePitch = notePitch;
  V.instrumentFor = instrumentFor;
  V.playNote = playNote;
  V.setNotePitch = setNotePitch;
  V.cycleNotePitch = cycleNotePitch;
  V.noteIndexAt = noteIndexAt;

  /* 放置/拆除/互動 */
  V.resolveRedstoneItem = resolveItem;
  V.canPlaceRedstone = canPlaceRedstone;
  V.placeRedstone = placeRedstone;
  V.breakRedstone = breakRedstone;
  V.removeRedstone = breakRedstone;
  V.interactRedstone = interactRedstone;

  /* 分析/健檢/區域 */
  V.powerAfterDistance = powerAfterDistance;
  V.signalReach = signalReach;
  V.repeatersNeeded = repeatersNeeded;
  V.wireNeeded = wireNeeded;
  V.estimateDelayTicks = estimateDelayTicks;
  V.findWirePath = findWirePath;
  V.analyzeNetwork = analyzeNetwork;
  V.scanRedstone = scanRedstone;
  V.validateCircuit = validateCircuit;
  V.rotateMeta = rotateMeta;
  V.mirrorMeta = mirrorMeta;
  V.exportRegion = exportRegion;
  V.importRegion = importRegion;

  /* 電路模擬與邏輯閘 */
  V.CircuitSim = CircuitSim;
  V.createStubWorld = createStubWorld;
  V.parseLayout = parseLayout;
  V.charToBlock = charToBlock;
  V.simulateCircuit = simulateCircuit;
  V.gateInfo = gateInfo;
  V.evaluateGate = evaluateGate;
  V.truthTable = truthTable;
  V.identifyGate = identifyGate;
  V.probeGate = probeGate;
  V.verifyGateLayouts = verifyGateLayouts;
  V.listExamples = listExamples;
  V.simulateExample = simulateExample;
  V.playgroundHint = playgroundHint;
  V.listPlaygroundTopics = listPlaygroundTopics;

  /* 命名空間物件(方便 UI 一次取用) */
  V.redstone = {
    ID: ID, DIRS: DIRS, COMPONENTS: COMPONENT_INFO,
    getPower: getPower, isPowered: isPowered,
    update: updateRedstone, tick: tickRedstone,
    advanceTicks: advanceTicks,
    toggleLever: toggleLever, pressButton: pressButton,
    updatePlates: updatePlates,
    place: placeRedstone, breakBlock: breakRedstone,
    interact: interactRedstone,
    name: redstoneName, describe: describeBlock,
    CircuitSim: CircuitSim, simulateCircuit: simulateCircuit,
    truthTable: truthTable, examples: listExamples,
    hint: playgroundHint
  };
})();
