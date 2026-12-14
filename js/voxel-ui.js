/* Voxelcraft UI — game shell for WhiskyBoss Everything (site #1002).
   Owns: title/world screens, HUD, inventory/crafting/furnace/chest/creative,
   input (keyboard/mouse/touch), game loop, synthesized audio, chat/commands,
   debug overlay, statistics, achievements, pause/death, persistence.
   All sibling voxel modules are called defensively: if a module is missing
   the shell degrades to a built-in flat world + 2.5D fallback renderer. */
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var V = KOS.voxel || (KOS.voxel = {});

  /* ================================================================
     1. Small utilities (pure, headless-testable)
     ================================================================ */

  function clamp(n, lo, hi) {
    n = Number(n);
    if (!isFinite(n)) return lo;
    if (n < lo) return lo;
    if (n > hi) return hi;
    return n;
  }

  function clampInt(n, lo, hi) {
    return Math.round(clamp(n, lo, hi));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function dist3(ax, ay, az, bx, by, bz) {
    var dx = ax - bx;
    var dy = ay - by;
    var dz = az - bz;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  function dist2d(ax, az, bx, bz) {
    var dx = ax - bx;
    var dz = az - bz;
    return Math.sqrt(dx * dx + dz * dz);
  }

  function hashString(str) {
    var h = 2166136261;
    var s = String(str == null ? '' : str);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry(seed) {
    var a = (seed >>> 0) || 1;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pad2(n) {
    n = Math.floor(Math.abs(n));
    return (n < 10 ? '0' : '') + n;
  }

  function formatClock(hoursFloat) {
    var h = ((hoursFloat % 24) + 24) % 24;
    var hh = Math.floor(h);
    var mm = Math.floor((h - hh) * 60);
    return pad2(hh) + ':' + pad2(mm);
  }

  function formatDuration(totalSeconds) {
    var s = Math.max(0, Math.floor(totalSeconds || 0));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var sec = s % 60;
    if (h > 0) return h + ' 小時 ' + m + ' 分';
    if (m > 0) return m + ' 分 ' + sec + ' 秒';
    return sec + ' 秒';
  }

  function formatDateTime(ts) {
    if (!ts) return '—';
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    return d.getFullYear() + '/' + pad2(d.getMonth() + 1) + '/' +
      pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function formatBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  function formatNumber(n) {
    n = Number(n) || 0;
    var neg = n < 0;
    var s = String(Math.round(Math.abs(n)));
    var out = '';
    while (s.length > 3) {
      out = ',' + s.slice(-3) + out;
      s = s.slice(0, -3);
    }
    return (neg ? '-' : '') + s + out;
  }

  function slugifyName(name) {
    var s = String(name == null ? '' : name).trim();
    s = s.replace(/[\\/:*?"<>|]/g, '_');
    s = s.replace(/\s+/g, '_');
    if (!s) s = 'world';
    if (s.length > 48) s = s.slice(0, 48);
    return s;
  }

  function parseSeed(text) {
    if (text == null || String(text).trim() === '') {
      return Math.floor(Math.random() * 2147483647);
    }
    var t = String(text).trim();
    if (/^-?\d+$/.test(t)) {
      var n = parseInt(t, 10);
      return n | 0;
    }
    return hashString(t) | 0;
  }

  function facingName(yawDeg) {
    var dirs = ['北', '東北', '東', '東南', '南', '西南', '西', '西北'];
    var idx = Math.round((((yawDeg % 360) + 360) % 360) / 45) % 8;
    return dirs[idx];
  }

  function facingCode(yawDeg) {
    var dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    var idx = Math.round((((yawDeg % 360) + 360) % 360) / 45) % 8;
    return dirs[idx];
  }

  function xpForLevel(level) {
    level = Math.max(0, Math.floor(level || 0));
    if (level <= 15) return 2 * level + 7;
    if (level <= 30) return 5 * level - 38;
    return 9 * level - 158;
  }

  function xpTotalForLevel(level) {
    var total = 0;
    for (var i = 0; i < level; i++) total += xpForLevel(i);
    return total;
  }

  function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  function safeJsonParse(text, fallback) {
    try {
      var v = JSON.parse(text);
      return v == null ? fallback : v;
    } catch (err) {
      return fallback;
    }
  }

  function deepClone(v) {
    if (v == null) return v;
    try {
      return JSON.parse(JSON.stringify(v));
    } catch (err) {
      return v;
    }
  }

  function nowMs() {
    return (typeof performance !== 'undefined' && performance.now)
      ? performance.now()
      : Date.now();
  }

  /* ================================================================
     2. Settings, key bindings, static text data
     ================================================================ */

  var DEFAULT_SETTINGS = {
    renderDistance: 4,
    fov: 75,
    sensitivity: 1.0,
    fancyLeaves: true,
    ao: true,
    particles: 1,
    volume: 0.7,
    musicVolume: 0.45,
    invertY: false,
    autoJump: false,
    touchControls: false,
    showMinimap: true,
    minimapSize: 132,
    showCompass: true,
    viewBobbing: true,
    clouds: true,
    smoothLighting: true,
    guiScale: 1,
    chatOpacity: 0.75,
    keybinds: {}
  };

  var SETTING_DEFS = [
    { key: 'renderDistance', label: '渲染距離（區塊）', type: 'range', min: 2, max: 8, step: 1 },
    { key: 'fov', label: '視野 FOV', type: 'range', min: 60, max: 110, step: 1 },
    { key: 'sensitivity', label: '滑鼠靈敏度', type: 'range', min: 0.2, max: 3, step: 0.05 },
    { key: 'volume', label: '音效音量', type: 'range', min: 0, max: 1, step: 0.05 },
    { key: 'musicVolume', label: '音樂音量', type: 'range', min: 0, max: 1, step: 0.05 },
    { key: 'particles', label: '粒子數量', type: 'select', options: [
      { value: 0, label: '關閉' },
      { value: 0.5, label: '減少' },
      { value: 1, label: '全部' }
    ] },
    { key: 'fancyLeaves', label: '精美樹葉（示意）', type: 'toggle' },
    { key: 'ao', label: '環境光遮蔽 AO（示意）', type: 'toggle' },
    { key: 'smoothLighting', label: '平滑光照（示意）', type: 'toggle' },
    { key: 'clouds', label: '雲朵', type: 'toggle' },
    { key: 'viewBobbing', label: '走路晃動', type: 'toggle' },
    { key: 'invertY', label: '反轉 Y 軸', type: 'toggle' },
    { key: 'autoJump', label: '自動跳躍', type: 'toggle' },
    { key: 'touchControls', label: '觸控控制', type: 'toggle' },
    { key: 'showMinimap', label: '顯示小地圖', type: 'toggle' },
    { key: 'showCompass', label: '顯示羅盤條', type: 'toggle' },
    { key: 'guiScale', label: '介面縮放', type: 'range', min: 0.75, max: 1.5, step: 0.05 },
    { key: 'chatOpacity', label: '聊天不透明度', type: 'range', min: 0.2, max: 1, step: 0.05 }
  ];

  var DEFAULT_KEYBINDS = {
    forward: 'KeyW',
    back: 'KeyS',
    left: 'KeyA',
    right: 'KeyD',
    jump: 'Space',
    sneak: 'ShiftLeft',
    sprint: 'ControlLeft',
    inventory: 'KeyE',
    drop: 'KeyQ',
    swapOffhand: 'KeyF',
    chat: 'KeyT',
    command: 'Slash',
    minimap: 'KeyM',
    camera: 'F5',
    hideHud: 'F1',
    screenshot: 'F2',
    debug: 'F3'
  };

  var KEYBIND_LABELS = {
    forward: '前進',
    back: '後退',
    left: '左移',
    right: '右移',
    jump: '跳躍／飛行上升',
    sneak: '潛行／飛行下降',
    sprint: '疾跑',
    inventory: '物品欄',
    drop: '丟棄物品',
    swapOffhand: '交換副手',
    chat: '聊天',
    command: '指令',
    minimap: '小地圖',
    camera: '切換視角',
    hideHud: '隱藏 HUD',
    screenshot: '截圖',
    debug: '除錯資訊'
  };

  var SPLASHES = [
    '挖礦、建造、活下去！',
    '小心苦力怕的嘶嘶聲！',
    '鑽石在深處等你！',
    '今晚的月亮真圓！',
    '記得做一張床！',
    '紅石工程師上線中！',
    '樹葉也會掉蘋果喔！',
    '不要往下直直挖！',
    '熔爐正在燃燒！',
    '村莊的鐘聲響起了！',
    '附魔台在閃閃發光！',
    '終界龍在遠方咆哮（示意）！',
    '把火把插好，怪物退散！',
    '農夫的麥田金黃一片！',
    '釣魚竿準備好了嗎？',
    '礦車叮叮噹噹出發！',
    '雪地裡有北極熊嗎？',
    '沙漠神殿藏著寶藏（示意）！',
    '岩漿湖旁邊要小心！',
    '今天也要蓋一座城堡！'
  ];

  var LOADING_TIPS = [
    '小提示：按 E 開啟物品欄，按 T 聊天，輸入 /help 查看指令。',
    '小提示：按住左鍵挖掘方塊，右鍵放置或使用物品。',
    '小提示：夜晚怪物出沒，先做火把與床。',
    '小提示：F3 顯示除錯資訊，F5 切換視角，F2 截圖。',
    '小提示：M 切換小地圖，點擊小地圖可放大。',
    '小提示：雙擊 W 或按住 Ctrl 疾跑，Shift 潛行。',
    '小提示：創造模式雙擊空白鍵切換飛行。',
    '小提示：中鍵點方塊可快速選取同種方塊。',
    '小提示：熔爐需要燃料，煤炭燒得最久。',
    '小提示：吃東西要按住右鍵，飢餓時無法疾跑。',
    '小提示：工具耐久歸零會損壞，記得備用。',
    '小提示：世界每 60 秒自動存檔，也可以手動存檔。'
  ];

  var HELP_SECTIONS = [
    {
      title: '移動與視角',
      rows: [
        ['W / A / S / D', '前進、左移、後退、右移'],
        ['滑鼠', '轉動視角（點擊畫面鎖定指標）'],
        ['空白鍵', '跳躍；飛行時上升'],
        ['Shift', '潛行；飛行時下降'],
        ['Ctrl 或雙擊 W', '疾跑'],
        ['雙擊空白鍵', '創造模式切換飛行'],
        ['F5', '切換第一／第三人稱／背面視角'],
        ['Esc', '暫停選單（解除指標鎖定）']
      ]
    },
    {
      title: '挖掘、放置與戰鬥',
      rows: [
        ['左鍵（按住）', '挖掘方塊；點按攻擊生物'],
        ['右鍵', '放置方塊／使用物品／互動（門、拉桿、按鈕、床、箱子、工作台、熔爐）'],
        ['右鍵（按住）', '吃食物、拉弓蓄力'],
        ['中鍵', '選取指向的方塊（Pick Block）'],
        ['滾輪 / 數字鍵 1-9', '切換快捷欄'],
        ['Q', '丟棄手持物品（Shift+Q 丟整組）'],
        ['F', '與副手交換物品']
      ]
    },
    {
      title: '介面與其他',
      rows: [
        ['E', '物品欄（創造模式開啟物品選單）'],
        ['T 或 /', '聊天／輸入指令（/help 查看全部）'],
        ['M', '顯示／隱藏小地圖'],
        ['F1', '隱藏 HUD'],
        ['F2', '截圖（下載並存入 VFS Pictures）'],
        ['F3', '除錯資訊覆蓋層'],
        ['觸控', '左搖桿移動、右側拖曳看向、按鈕跳躍／挖掘／放置']
      ]
    },
    {
      title: '生存要點',
      rows: [
        ['第一天', '砍木頭 → 做工作台 → 木鎬 → 挖石頭 → 石器與熔爐'],
        ['夜晚', '插火把、蓋庇護所或睡床跳過夜晚'],
        ['飢餓', '飢餓值低於 3 格無法疾跑，歸零會扣血'],
        ['經驗', '挖礦、熔煉、擊敗生物獲得經驗值'],
        ['死亡', '重生回出生點，掉落物品（依世界規則）']
      ]
    }
  ];

  var ACHIEVEMENT_DEFS = [
    { id: 'first_block', name: '取得木頭', desc: '挖掘第一個方塊', icon: '🪵' },
    { id: 'craft_table', name: '工作台', desc: '製作一張工作台', icon: '🛠️' },
    { id: 'stone_age', name: '石器時代', desc: '製作石鎬', icon: '⛏️' },
    { id: 'hot_topic', name: '熱門話題', desc: '製作熔爐', icon: '🔥' },
    { id: 'iron', name: '來點鐵', desc: '熔煉一塊鐵錠', icon: '⛓️' },
    { id: 'diamonds', name: '鑽石！', desc: '取得一顆鑽石', icon: '💎' },
    { id: 'enchanter', name: '附魔師', desc: '完成一次附魔（示意）', icon: '✨' },
    { id: 'monster_hunter', name: '怪物獵人', desc: '擊敗任意敵對生物', icon: '⚔️' },
    { id: 'sniper', name: '狙擊手', desc: '用弓擊中遠處目標（示意）', icon: '🏹' },
    { id: 'farmer', name: '農夫', desc: '收穫農作物', icon: '🌾' },
    { id: 'baker', name: '麵包師', desc: '製作一條麵包', icon: '🍞' },
    { id: 'sweet_dreams', name: '甜美夢鄉', desc: '在床上睡一覺', icon: '🛏️' },
    { id: 'explorer', name: '探險家', desc: '離出生點超過 200 格', icon: '🧭' },
    { id: 'deep', name: '深入地底', desc: '到達 Y < 16 的深度', icon: '🕳️' },
    { id: 'high', name: '高處不勝寒', desc: '到達 Y > 120 的高度', icon: '🏔️' },
    { id: 'redstone', name: '紅石工程師', desc: '啟動一個紅石裝置', icon: '🔴' },
    { id: 'level10', name: '經驗豐富', desc: '達到經驗等級 10', icon: '⭐' },
    { id: 'survivor', name: '倖存者', desc: '在同一世界存活 30 分鐘', icon: '❤️' },
    { id: 'builder', name: '建築師', desc: '累計放置 500 個方塊', icon: '🧱' },
    { id: 'miner', name: '礦工', desc: '累計挖掘 500 個方塊', icon: '⛏️' }
  ];

  var FAKE_PLAYERS = [
    'Steve_台灣', 'Alex建造師', '礦工小明', '紅石阿哲', '農夫阿花',
    '探險家Leo', '夜貓子Mia', '鐵匠老王'
  ];

  var FAKE_CHAT_LINES = [
    '有人找到鑽石了嗎？',
    '我剛蓋好一座燈塔！（示意）',
    '小心，洞穴裡有苦力怕！',
    '誰有多的鐵錠可以換？',
    '今晚一起打殭屍村莊嗎？（示意）',
    '我的麥田終於成熟了 🌾',
    '紅石電梯成功了！',
    '這座山的風景超棒',
    '有人要來參觀我的城堡嗎？',
    '剛釣到一條大魚！',
    '熔爐裡的金錠快好了',
    '出生點附近蓋了驛站喔'
  ];

  var COMMAND_HELP = [
    ['/help', '顯示指令說明'],
    ['/gamemode <survival|creative|adventure|spectator>', '切換遊戲模式'],
    ['/time set <day|night|noon|midnight|數字>', '設定時間'],
    ['/weather <clear|rain|thunder>', '設定天氣'],
    ['/give <物品id> [數量]', '給予物品'],
    ['/tp <x> <y> <z>', '傳送到座標'],
    ['/heal', '回復生命與飢餓'],
    ['/xp <數量>', '給予經驗值'],
    ['/seed', '顯示世界種子'],
    ['/spawn', '回到出生點'],
    ['/kill', '結束目前生命（測試用）'],
    ['/clear', '清空物品欄'],
    ['/say <訊息>', '以系統身分廣播（示意）']
  ];

  var MODE_LABELS = {
    survival: '生存模式',
    creative: '創造模式',
    adventure: '冒險模式',
    spectator: '旁觀模式'
  };

  var DIFFICULTY_LABELS = {
    peaceful: '和平',
    easy: '簡單',
    normal: '普通',
    hard: '困難'
  };

  var BIOME_LABELS = {
    plains: '平原',
    forest: '森林',
    desert: '沙漠',
    snow: '雪原',
    taiga: '針葉林',
    jungle: '叢林',
    savanna: '莽原',
    swamp: '沼澤',
    ocean: '海洋',
    river: '河流',
    mountains: '山地',
    beach: '沙灘',
    mesa: '惡地',
    mushroom: '蘑菇島',
    cave: '洞穴',
    nether: '地獄（示意）',
    end: '終界（示意）'
  };

  var WEATHER_LABELS = {
    clear: '晴朗',
    rain: '下雨',
    thunder: '雷雨',
    snow: '下雪'
  };

  /* ================================================================
     3. Fallback catalog (used only when sibling modules are absent;
        merged under V.BLOCKS / V.ITEMS when they exist)
     ================================================================ */

  var FALLBACK_BLOCKS = [
    ['air', '空氣', '#000000', 'misc'], ['grass', '草方塊', '#6abe30', 'blocks'],
    ['dirt', '泥土', '#8a5f3c', 'blocks'], ['stone', '石頭', '#7d7d7d', 'blocks'],
    ['cobblestone', '鵝卵石', '#6f6f6f', 'blocks'], ['sand', '沙子', '#dcd29b', 'blocks'],
    ['gravel', '礫石', '#8b7f7a', 'blocks'], ['oak_log', '橡木原木', '#6b5334', 'blocks'],
    ['oak_planks', '橡木木板', '#b08d57', 'blocks'], ['oak_leaves', '橡樹樹葉', '#3e7d2c', 'blocks'],
    ['glass', '玻璃', '#cfe8ec', 'blocks'], ['bedrock', '基岩', '#3a3a3a', 'blocks'],
    ['water', '水', '#2f5fd0', 'blocks'], ['lava', '熔岩', '#e25822', 'blocks'],
    ['coal_ore', '煤礦', '#4a4a4a', 'blocks'], ['iron_ore', '鐵礦', '#c8a586', 'blocks'],
    ['gold_ore', '金礦', '#f2d24b', 'blocks'], ['diamond_ore', '鑽石礦', '#5fe3d0', 'blocks'],
    ['redstone_ore', '紅石礦', '#c02a2a', 'blocks'], ['lapis_ore', '青金石礦', '#2a4fc0', 'blocks'],
    ['emerald_ore', '綠寶石礦', '#2ac05a', 'blocks'], ['obsidian', '黑曜石', '#1c1428', 'blocks'],
    ['brick', '磚塊', '#9a4a3a', 'blocks'], ['stone_brick', '石磚', '#7a7a72', 'blocks'],
    ['sandstone', '砂岩', '#d8cfa3', 'blocks'], ['snow', '雪', '#f4f8f8', 'blocks'],
    ['ice', '冰', '#a8d8f0', 'blocks'], ['clay', '黏土', '#9aa3b0', 'blocks'],
    ['pumpkin', '南瓜', '#d07a1e', 'blocks'], ['melon', '西瓜', '#7ab648', 'blocks'],
    ['bookshelf', '書櫃', '#a5824f', 'blocks'], ['crafting_table', '工作台', '#a5824f', 'misc'],
    ['furnace', '熔爐', '#5f5f5f', 'misc'], ['chest', '箱子', '#a5762f', 'misc'],
    ['torch', '火把', '#f2b13c', 'misc'], ['bed', '床', '#c03a3a', 'misc'],
    ['door', '木門', '#8a6a3f', 'misc'], ['tnt', 'TNT', '#d03a2a', 'redstone'],
    ['redstone_lamp', '紅石燈', '#c98a3a', 'redstone'], ['lever', '拉桿', '#8a6a3f', 'redstone'],
    ['button', '按鈕', '#7d7d7d', 'redstone'], ['piston', '活塞', '#9a8a5f', 'redstone'],
    ['repeater', '紅石中繼器', '#b04a4a', 'redstone'], ['redstone_wire', '紅石粉', '#c02a2a', 'redstone'],
    ['oak_stairs', '橡木階梯', '#b08d57', 'blocks'], ['oak_slab', '橡木半磚', '#b08d57', 'blocks'],
    ['fence', '柵欄', '#a5824f', 'misc'], ['ladder', '梯子', '#a5824f', 'misc'],
    ['wheat_crop', '小麥作物', '#c9b64a', 'misc'], ['farmland', '耕地', '#5f4028', 'misc'],
    ['enchanting_table', '附魔台', '#3a2a5a', 'misc'], ['anvil', '鐵砧', '#4a4a52', 'misc'],
    ['brewing_stand', '釀造台', '#6a5a3a', 'misc'], ['spawner', '生怪磚', '#2a3a4a', 'misc'],
    ['portal', '傳送門（示意）', '#7a3ac0', 'misc'], ['end_stone', '終界石', '#d8d8a8', 'blocks'],
    ['netherrack', '地獄石', '#7a2a2a', 'blocks'], ['glowstone', '螢光石', '#f2c94b', 'blocks']
  ];

  var FALLBACK_ITEMS = [
    ['stick', '木棍', '#8a6a3f', 'misc'], ['wooden_pickaxe', '木鎬', '#b08d57', 'tools'],
    ['stone_pickaxe', '石鎬', '#7d7d7d', 'tools'], ['iron_pickaxe', '鐵鎬', '#d8d8d8', 'tools'],
    ['diamond_pickaxe', '鑽石鎬', '#5fe3d0', 'tools'], ['wooden_axe', '木斧', '#b08d57', 'tools'],
    ['stone_axe', '石斧', '#7d7d7d', 'tools'], ['iron_axe', '鐵斧', '#d8d8d8', 'tools'],
    ['wooden_sword', '木劍', '#b08d57', 'tools'], ['stone_sword', '石劍', '#7d7d7d', 'tools'],
    ['iron_sword', '鐵劍', '#d8d8d8', 'tools'], ['diamond_sword', '鑽石劍', '#5fe3d0', 'tools'],
    ['wooden_shovel', '木鏟', '#b08d57', 'tools'], ['iron_shovel', '鐵鏟', '#d8d8d8', 'tools'],
    ['wooden_hoe', '木鋤', '#b08d57', 'tools'], ['iron_hoe', '鐵鋤', '#d8d8d8', 'tools'],
    ['bow', '弓', '#8a6a3f', 'tools'], ['arrow', '箭', '#c8c8c8', 'tools'],
    ['fishing_rod', '釣魚竿', '#8a6a3f', 'tools'], ['shears', '剪刀', '#d8d8d8', 'tools'],
    ['flint_and_steel', '打火石', '#5a5a5a', 'tools'], ['bucket', '鐵桶', '#c8c8c8', 'misc'],
    ['water_bucket', '水桶', '#2f5fd0', 'misc'], ['lava_bucket', '熔岩桶', '#e25822', 'misc'],
    ['coal', '煤炭', '#2a2a2a', 'misc'], ['charcoal', '木炭', '#3a3a3a', 'misc'],
    ['iron_ingot', '鐵錠', '#d8d8d8', 'misc'], ['gold_ingot', '金錠', '#f2d24b', 'misc'],
    ['diamond', '鑽石', '#5fe3d0', 'misc'], ['emerald', '綠寶石', '#2ac05a', 'misc'],
    ['redstone', '紅石粉', '#c02a2a', 'redstone'], ['lapis', '青金石', '#2a4fc0', 'misc'],
    ['flint', '燧石', '#4a4a4a', 'misc'], ['string', '線', '#e8e8e8', 'misc'],
    ['feather', '羽毛', '#f0f0f0', 'misc'], ['leather', '皮革', '#a5764f', 'misc'],
    ['bone', '骨頭', '#e8e4d8', 'misc'], ['gunpowder', '火藥', '#5a5a5a', 'misc'],
    ['ender_pearl', '終界珍珠', '#1e6a5a', 'misc'], ['blaze_rod', '烈焰棒', '#f2a13c', 'misc'],
    ['apple', '蘋果', '#d03a2a', 'food'], ['bread', '麵包', '#c98a4a', 'food'],
    ['cooked_beef', '牛排', '#8a4a2f', 'food'], ['raw_beef', '生牛肉', '#b04a4a', 'food'],
    ['cooked_porkchop', '熟豬排', '#c98a6a', 'food'], ['cooked_chicken', '烤雞', '#c98a5a', 'food'],
    ['carrot', '胡蘿蔔', '#e27a1e', 'food'], ['potato', '馬鈴薯', '#c9a86a', 'food'],
    ['baked_potato', '烤馬鈴薯', '#b08d57', 'food'], ['wheat', '小麥', '#c9b64a', 'food'],
    ['wheat_seeds', '小麥種子', '#8ab648', 'misc'], ['egg', '雞蛋', '#f0e8d8', 'food'],
    ['milk_bucket', '牛奶桶', '#f4f4f4', 'food'], ['cake', '蛋糕', '#f0e0e8', 'food'],
    ['cookie', '餅乾', '#b08d57', 'food'], ['melon_slice', '西瓜片', '#d03a4a', 'food'],
    ['golden_apple', '金蘋果', '#f2d24b', 'food'], ['mushroom_stew', '蘑菇湯', '#a5764f', 'food'],
    ['leather_helmet', '皮革帽子', '#a5764f', 'tools'], ['leather_chestplate', '皮革外衣', '#a5764f', 'tools'],
    ['iron_helmet', '鐵頭盔', '#d8d8d8', 'tools'], ['iron_chestplate', '鐵胸甲', '#d8d8d8', 'tools'],
    ['iron_leggings', '鐵護腿', '#d8d8d8', 'tools'], ['iron_boots', '鐵靴子', '#d8d8d8', 'tools'],
    ['diamond_helmet', '鑽石頭盔', '#5fe3d0', 'tools'], ['diamond_chestplate', '鑽石胸甲', '#5fe3d0', 'tools'],
    ['shield', '盾牌', '#8a6a3f', 'tools'], ['totem', '不死圖騰（示意）', '#f2c94b', 'misc'],
    ['compass', '指南針', '#c8c8c8', 'misc'], ['clock', '時鐘', '#f2d24b', 'misc'],
    ['map', '地圖', '#d8cfa3', 'misc'], ['book', '書', '#a5764f', 'misc'],
    ['paper', '紙', '#f4f4f4', 'misc'], ['glass_bottle', '玻璃瓶', '#cfe8ec', 'misc'],
    ['potion', '藥水（示意）', '#c03a7a', 'misc'], ['name_tag', '命名牌', '#c9b64a', 'misc'],
    ['saddle', '鞍', '#8a5f3c', 'misc'], ['minecart', '礦車', '#7d7d7d', 'redstone'],
    ['rail', '鐵軌', '#9a8a7a', 'redstone'], ['powered_rail', '動力鐵軌', '#c9a84a', 'redstone']
  ];

  var FOOD_VALUES = {
    apple: 4, bread: 5, cooked_beef: 8, raw_beef: 3, cooked_porkchop: 8,
    cooked_chicken: 6, carrot: 3, potato: 1, baked_potato: 5, egg: 2,
    cake: 2, cookie: 2, melon_slice: 2, golden_apple: 4, mushroom_stew: 6,
    milk_bucket: 0
  };

  var TOOL_STATS = {
    wooden_pickaxe: { damage: 2, durability: 59, tier: 1 },
    stone_pickaxe: { damage: 3, durability: 131, tier: 2 },
    iron_pickaxe: { damage: 4, durability: 250, tier: 3 },
    diamond_pickaxe: { damage: 5, durability: 1561, tier: 4 },
    wooden_axe: { damage: 3, durability: 59, tier: 1 },
    stone_axe: { damage: 4, durability: 131, tier: 2 },
    iron_axe: { damage: 5, durability: 250, tier: 3 },
    wooden_sword: { damage: 4, durability: 59, tier: 1 },
    stone_sword: { damage: 5, durability: 131, tier: 2 },
    iron_sword: { damage: 6, durability: 250, tier: 3 },
    diamond_sword: { damage: 7, durability: 1561, tier: 4 },
    wooden_shovel: { damage: 1, durability: 59, tier: 1 },
    iron_shovel: { damage: 3, durability: 250, tier: 3 },
    wooden_hoe: { damage: 1, durability: 59, tier: 1 },
    iron_hoe: { damage: 2, durability: 250, tier: 3 },
    bow: { damage: 6, durability: 384, tier: 0 },
    shears: { damage: 1, durability: 238, tier: 0 },
    fishing_rod: { damage: 0, durability: 64, tier: 0 }
  };

  var ARMOR_VALUES = {
    leather_helmet: 1, leather_chestplate: 3,
    iron_helmet: 2, iron_chestplate: 6, iron_leggings: 5, iron_boots: 2,
    diamond_helmet: 3, diamond_chestplate: 8
  };

  /* Fallback recipes: pattern rows, key map, result. Used by the recipe
     book and by local crafting when V.matchRecipe is unavailable. */
  var FALLBACK_RECIPES = [
    { name: '橡木木板', pattern: ['L'], key: { L: 'oak_log' }, result: 'oak_planks', count: 4 },
    { name: '木棍', pattern: ['P', 'P'], key: { P: 'oak_planks' }, result: 'stick', count: 4 },
    { name: '工作台', pattern: ['PP', 'PP'], key: { P: 'oak_planks' }, result: 'crafting_table', count: 1 },
    { name: '火把', pattern: ['C', 'S'], key: { C: 'coal', S: 'stick' }, result: 'torch', count: 4 },
    { name: '熔爐', pattern: ['CCC', 'C C', 'CCC'], key: { C: 'cobblestone' }, result: 'furnace', count: 1 },
    { name: '箱子', pattern: ['PPP', 'P P', 'PPP'], key: { P: 'oak_planks' }, result: 'chest', count: 1 },
    { name: '木鎬', pattern: ['PPP', ' S ', ' S '], key: { P: 'oak_planks', S: 'stick' }, result: 'wooden_pickaxe', count: 1 },
    { name: '石鎬', pattern: ['CCC', ' S ', ' S '], key: { C: 'cobblestone', S: 'stick' }, result: 'stone_pickaxe', count: 1 },
    { name: '鐵鎬', pattern: ['III', ' S ', ' S '], key: { I: 'iron_ingot', S: 'stick' }, result: 'iron_pickaxe', count: 1 },
    { name: '鑽石鎬', pattern: ['DDD', ' S ', ' S '], key: { D: 'diamond', S: 'stick' }, result: 'diamond_pickaxe', count: 1 },
    { name: '木斧', pattern: ['PP', 'PS', ' S'], key: { P: 'oak_planks', S: 'stick' }, result: 'wooden_axe', count: 1 },
    { name: '鐵斧', pattern: ['II', 'IS', ' S'], key: { I: 'iron_ingot', S: 'stick' }, result: 'iron_axe', count: 1 },
    { name: '木劍', pattern: ['P', 'P', 'S'], key: { P: 'oak_planks', S: 'stick' }, result: 'wooden_sword', count: 1 },
    { name: '石劍', pattern: ['C', 'C', 'S'], key: { C: 'cobblestone', S: 'stick' }, result: 'stone_sword', count: 1 },
    { name: '鐵劍', pattern: ['I', 'I', 'S'], key: { I: 'iron_ingot', S: 'stick' }, result: 'iron_sword', count: 1 },
    { name: '鑽石劍', pattern: ['D', 'D', 'S'], key: { D: 'diamond', S: 'stick' }, result: 'diamond_sword', count: 1 },
    { name: '木鏟', pattern: ['P', 'S', 'S'], key: { P: 'oak_planks', S: 'stick' }, result: 'wooden_shovel', count: 1 },
    { name: '鐵鏟', pattern: ['I', 'S', 'S'], key: { I: 'iron_ingot', S: 'stick' }, result: 'iron_shovel', count: 1 },
    { name: '木鋤', pattern: ['PP', ' S', ' S'], key: { P: 'oak_planks', S: 'stick' }, result: 'wooden_hoe', count: 1 },
    { name: '弓', pattern: [' ST', 'S T', ' ST'], key: { S: 'stick', T: 'string' }, result: 'bow', count: 1 },
    { name: '箭', pattern: ['F', 'S', 'E'], key: { F: 'flint', S: 'stick', E: 'feather' }, result: 'arrow', count: 4 },
    { name: '床', pattern: ['WWW', 'PPP'], key: { W: 'snow', P: 'oak_planks' }, result: 'bed', count: 1 },
    { name: '木門', pattern: ['PP', 'PP', 'PP'], key: { P: 'oak_planks' }, result: 'door', count: 3 },
    { name: '柵欄', pattern: ['PSP', 'PSP'], key: { P: 'oak_planks', S: 'stick' }, result: 'fence', count: 3 },
    { name: '梯子', pattern: ['S S', 'SSS', 'S S'], key: { S: 'stick' }, result: 'ladder', count: 3 },
    { name: '橡木階梯', pattern: ['P  ', 'PP ', 'PPP'], key: { P: 'oak_planks' }, result: 'oak_stairs', count: 4 },
    { name: '橡木半磚', pattern: ['PPP'], key: { P: 'oak_planks' }, result: 'oak_slab', count: 6 },
    { name: '玻璃', pattern: ['S'], key: { S: 'sand' }, result: 'glass', count: 1, smelt: true },
    { name: '麵包', pattern: ['WWW'], key: { W: 'wheat' }, result: 'bread', count: 1 },
    { name: 'TNT', pattern: ['GSG', 'SGS', 'GSG'], key: { G: 'gunpowder', S: 'sand' }, result: 'tnt', count: 1 },
    { name: '拉桿', pattern: ['S', 'C'], key: { S: 'stick', C: 'cobblestone' }, result: 'lever', count: 1 },
    { name: '按鈕', pattern: ['S'], key: { S: 'stone' }, result: 'button', count: 1 },
    { name: '紅石燈', pattern: [' R ', 'RGR', ' R '], key: { R: 'redstone', G: 'glowstone' }, result: 'redstone_lamp', count: 1 },
    { name: '活塞', pattern: ['PPP', 'CIC', 'CRC'], key: { P: 'oak_planks', C: 'cobblestone', I: 'iron_ingot', R: 'redstone' }, result: 'piston', count: 1 },
    { name: '鐵桶', pattern: ['I I', ' I '], key: { I: 'iron_ingot' }, result: 'bucket', count: 1 },
    { name: '剪刀', pattern: [' I', 'I '], key: { I: 'iron_ingot' }, result: 'shears', count: 1 },
    { name: '釣魚竿', pattern: ['  S', ' ST', 'S T'], key: { S: 'stick', T: 'string' }, result: 'fishing_rod', count: 1 },
    { name: '打火石', pattern: ['I ', ' F'], key: { I: 'iron_ingot', F: 'flint' }, result: 'flint_and_steel', count: 1 },
    { name: '書櫃', pattern: ['PPP', 'BBB', 'PPP'], key: { P: 'oak_planks', B: 'book' }, result: 'bookshelf', count: 1 },
    { name: '書', pattern: ['P', 'P', 'P'], key: { P: 'paper' }, result: 'book', count: 1 },
    { name: '紙', pattern: ['SSS'], key: { S: 'wheat' }, result: 'paper', count: 3 },
    { name: '鐵頭盔', pattern: ['III', 'I I'], key: { I: 'iron_ingot' }, result: 'iron_helmet', count: 1 },
    { name: '鐵胸甲', pattern: ['I I', 'III', 'III'], key: { I: 'iron_ingot' }, result: 'iron_chestplate', count: 1 },
    { name: '鐵護腿', pattern: ['III', 'I I', 'I I'], key: { I: 'iron_ingot' }, result: 'iron_leggings', count: 1 },
    { name: '鐵靴子', pattern: ['I I', 'I I'], key: { I: 'iron_ingot' }, result: 'iron_boots', count: 1 },
    { name: '盾牌', pattern: ['PIP', 'PPP', ' P '], key: { P: 'oak_planks', I: 'iron_ingot' }, result: 'shield', count: 1 },
    { name: '指南針', pattern: [' I ', 'IRI', ' I '], key: { I: 'iron_ingot', R: 'redstone' }, result: 'compass', count: 1 },
    { name: '時鐘', pattern: [' G ', 'GRG', ' G '], key: { G: 'gold_ingot', R: 'redstone' }, result: 'clock', count: 1 },
    { name: '礦車', pattern: ['I I', 'III'], key: { I: 'iron_ingot' }, result: 'minecart', count: 1 },
    { name: '鐵軌', pattern: ['I I', 'ISI', 'I I'], key: { I: 'iron_ingot', S: 'stick' }, result: 'rail', count: 16 },
    { name: '磚塊', pattern: ['BB', 'BB'], key: { B: 'clay' }, result: 'brick', count: 1 },
    { name: '石磚', pattern: ['SS', 'SS'], key: { S: 'stone' }, result: 'stone_brick', count: 4 },
    { name: '附魔台', pattern: [' B ', 'DOD', 'OOO'], key: { B: 'book', D: 'diamond', O: 'obsidian' }, result: 'enchanting_table', count: 1 },
    { name: '鐵砧', pattern: ['III', ' I ', 'III'], key: { I: 'iron_ingot' }, result: 'anvil', count: 1 },
    { name: '金蘋果', pattern: ['GGG', 'GAG', 'GGG'], key: { G: 'gold_ingot', A: 'apple' }, result: 'golden_apple', count: 1 },
    { name: '餅乾', pattern: ['WCW'], key: { W: 'wheat', C: 'coal' }, result: 'cookie', count: 8 }
  ];

  var SMELT_MAP = {
    iron_ore: 'iron_ingot',
    gold_ore: 'gold_ingot',
    sand: 'glass',
    cobblestone: 'stone',
    clay: 'brick',
    raw_beef: 'cooked_beef',
    potato: 'baked_potato',
    oak_log: 'charcoal'
  };

  var FUEL_VALUES = {
    coal: 80, charcoal: 80, oak_log: 15, oak_planks: 15,
    stick: 5, lava_bucket: 1000, blaze_rod: 120
  };

  /* ================================================================
     4. Defensive adapter layer for sibling voxel modules.
        Sibling APIs are invoked by matching their declared parameter
        names, so argument order differences do not break the shell.
     ================================================================ */

  function fnParamNames(fn) {
    try {
      var src = Function.prototype.toString.call(fn);
      var m = src.match(/^[^(]*\(([^)]*)\)/);
      if (!m) return [];
      if (!m[1].trim()) return [];
      return m[1].split(',').map(function (p) {
        return p.trim().split('=')[0].trim();
      });
    } catch (err) {
      return [];
    }
  }

  /* Call fn with values chosen by parameter name; `values` maps many
     aliases to values. Falls back to positional `fallback` when names
     are unknown / minified to single letters. Returns {ok, value}. */
  function callApi(fn, values, fallback) {
    if (typeof fn !== 'function') return { ok: false, value: undefined };
    var names = fnParamNames(fn);
    var args = [];
    var matched = 0;
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      if (Object.prototype.hasOwnProperty.call(values, name)) {
        args.push(values[name]);
        matched++;
      } else if (fallback && i < fallback.length) {
        args.push(fallback[i]);
      } else {
        args.push(undefined);
      }
    }
    if (names.length === 0 && fallback) args = fallback.slice();
    if (matched === 0 && fallback && fallback.length) args = fallback.slice();
    try {
      return { ok: true, value: fn.apply(null, args) };
    } catch (err) {
      return { ok: false, value: undefined, error: err };
    }
  }

  function hasApi(name) {
    return typeof V[name] === 'function';
  }

  /* ---- catalog: merge fallback with V.BLOCKS / V.ITEMS ---- */

  function normalizeDef(raw, fallbackId, kind) {
    if (!raw) return null;
    if (typeof raw === 'string') {
      return { id: fallbackId, name: raw, kind: kind };
    }
    var def = {};
    for (var k in raw) {
      if (Object.prototype.hasOwnProperty.call(raw, k)) def[k] = raw[k];
    }
    if (def.id == null) def.id = fallbackId;
    if (def.name && /^[a-z0-9_]+$/.test(def.name) && !def.key) def.key = def.name;
    if (def.zh) def.name = def.zh;
    if (!def.name) def.name = def.displayName || def.label || String(def.id);
    if (typeof def.color === 'number') {
      def.color = def.color === 0 ? colorForId(String(def.key || def.id))
        : '#' + ('000000' + def.color.toString(16)).slice(-6);
    }
    def.kind = def.kind || kind;
    return def;
  }

  function ingestCatalog(source, kind, into) {
    if (!source) return;
    var i;
    if (Array.isArray(source)) {
      for (i = 0; i < source.length; i++) {
        var raw = source[i];
        if (!raw) continue;
        var id = (typeof raw === 'object') ? (raw.id != null ? raw.id : i) : i;
        var def = normalizeDef(raw, id, kind);
        if (def) into[String(def.id)] = def;
      }
      return;
    }
    if (isPlainObject(source)) {
      for (var key in source) {
        if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
        var d = normalizeDef(source[key], key, kind);
        if (d) {
          if (d.id == null) d.id = key;
          into[String(key)] = d;
          into[String(d.id)] = d;
        }
      }
    }
  }

  function buildCatalog() {
    var catalog = { blocks: {}, items: {}, all: {} };
    var i;
    for (i = 0; i < FALLBACK_BLOCKS.length; i++) {
      var b = FALLBACK_BLOCKS[i];
      catalog.blocks[b[0]] = {
        id: b[0], name: b[1], color: b[2], category: b[3], kind: 'block', fallback: true
      };
    }
    for (i = 0; i < FALLBACK_ITEMS.length; i++) {
      var it = FALLBACK_ITEMS[i];
      catalog.items[it[0]] = {
        id: it[0], name: it[1], color: it[2], category: it[3], kind: 'item', fallback: true
      };
    }
    ingestCatalog(V.BLOCKS, 'block', catalog.blocks);
    ingestCatalog(V.ITEMS, 'item', catalog.items);
    var key;
    for (key in catalog.blocks) {
      if (Object.prototype.hasOwnProperty.call(catalog.blocks, key)) {
        catalog.all[key] = catalog.blocks[key];
        var bdef = catalog.blocks[key];
        if (bdef.key && !catalog.all[bdef.key]) catalog.all[bdef.key] = bdef;
      }
    }
    for (key in catalog.items) {
      if (Object.prototype.hasOwnProperty.call(catalog.items, key) && !catalog.all[key]) {
        catalog.all[key] = catalog.items[key];
      }
    }
    /* Enrich with local food/tool/armor knowledge when defs lack it. */
    for (key in catalog.all) {
      if (!Object.prototype.hasOwnProperty.call(catalog.all, key)) continue;
      var def = catalog.all[key];
      var sid = String(def.id);
      if (def.food == null && FOOD_VALUES[sid] != null) def.food = FOOD_VALUES[sid];
      if (def.hunger == null && FOOD_VALUES[sid] != null) def.hunger = FOOD_VALUES[sid];
      if (TOOL_STATS[sid]) {
        if (def.damage == null) def.damage = TOOL_STATS[sid].damage;
        if (def.durability == null) def.durability = TOOL_STATS[sid].durability;
        if (def.maxDurability == null) def.maxDurability = TOOL_STATS[sid].durability;
        if (def.tier == null) def.tier = TOOL_STATS[sid].tier;
      }
      if (def.armor == null && ARMOR_VALUES[sid] != null) def.armor = ARMOR_VALUES[sid];
      if (!def.category) def.category = guessCategory(def);
      if (!def.color) def.color = colorForId(sid);
    }
    return catalog;
  }

  function guessCategory(def) {
    var id = String(def.id || '');
    if (def.kind === 'block') return 'blocks';
    if (/_pickaxe|_axe|_sword|_shovel|_hoe|bow|shears|fishing|helmet|chestplate|leggings|boots|shield/.test(id)) {
      return 'tools';
    }
    if (FOOD_VALUES[id] != null || /apple|bread|beef|pork|chicken|carrot|potato|cookie|cake|melon|stew/.test(id)) {
      return 'food';
    }
    if (/redstone|piston|lever|button|repeater|rail|tnt|hopper|dispenser|observer|comparator/.test(id)) {
      return 'redstone';
    }
    return 'misc';
  }

  var PALETTE = [
    '#6abe30', '#8a5f3c', '#7d7d7d', '#b08d57', '#3e7d2c', '#2f5fd0',
    '#e25822', '#f2d24b', '#5fe3d0', '#c02a2a', '#7a3ac0', '#d07a1e',
    '#9aa3b0', '#4a6a8a', '#8ab648', '#c98a4a'
  ];

  function colorForId(id) {
    return PALETTE[hashString(id) % PALETTE.length];
  }

  function shadeColor(hex, factor) {
    if (typeof hex !== 'string' || hex.charAt(0) !== '#') return hex || '#888888';
    var h = hex.slice(1);
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    if (isNaN(n)) return '#888888';
    var r = clampInt(((n >> 16) & 255) * factor, 0, 255);
    var g = clampInt(((n >> 8) & 255) * factor, 0, 255);
    var b = clampInt((n & 255) * factor, 0, 255);
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }

  /* ---- item stacks ---- */

  function stackId(stack) {
    if (!stack) return null;
    if (typeof stack === 'string' || typeof stack === 'number') return stack;
    if (stack.id != null) return stack.id;
    if (stack.item != null) return stack.item;
    if (stack.itemId != null) return stack.itemId;
    if (stack.block != null) return stack.block;
    if (stack.type != null) return stack.type;
    return null;
  }

  function stackCount(stack) {
    if (!stack) return 0;
    if (typeof stack === 'string' || typeof stack === 'number') return 1;
    var c = stack.count;
    if (c == null) c = stack.amount;
    if (c == null) c = stack.qty;
    if (c == null) c = 1;
    return Math.max(0, Math.floor(c));
  }

  function makeStack(id, count, extra) {
    if (id == null || id === 'air' || id === 0) return null;
    var s = { id: id, count: Math.max(1, Math.floor(count || 1)) };
    if (extra) {
      for (var k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k)) s[k] = extra[k];
      }
    }
    return s;
  }

  function cloneStack(stack) {
    var id = stackId(stack);
    if (id == null) return null;
    var s = makeStack(id, stackCount(stack));
    if (isPlainObject(stack)) {
      if (stack.damage != null) s.damage = stack.damage;
      if (stack.durability != null) s.durability = stack.durability;
      if (stack.enchants) s.enchants = deepClone(stack.enchants);
      if (stack.enchantments) s.enchantments = deepClone(stack.enchantments);
      if (stack.meta != null) s.meta = stack.meta;
      if (stack.name) s.name = stack.name;
    }
    return s;
  }

  function maxStackSize(catalog, id) {
    var def = catalog && catalog.all[String(id)];
    if (def) {
      if (def.maxStack) return def.maxStack;
      if (def.stackSize) return def.stackSize;
      if (def.durability || def.maxDurability) return 1;
    }
    if (TOOL_STATS[String(id)]) return 1;
    return 64;
  }

  function isSameStack(a, b) {
    return !!a && !!b && String(stackId(a)) === String(stackId(b));
  }

  /* ---- player adapters ---- */

  function playerPos(player) {
    if (!player) return { x: 0.5, y: 70, z: 0.5 };
    var p = player.pos || player.position || player;
    return {
      x: Number(p.x) || 0,
      y: Number(p.y) || 0,
      z: Number(p.z) || 0
    };
  }

  function setPlayerPos(player, x, y, z) {
    if (!player) return;
    if (player.pos && typeof player.pos === 'object') {
      player.pos.x = x; player.pos.y = y; player.pos.z = z;
    }
    if (player.position && typeof player.position === 'object') {
      player.position.x = x; player.position.y = y; player.position.z = z;
    }
    player.x = x; player.y = y; player.z = z;
  }

  function playerYaw(player) {
    if (!player) return 0;
    if (player.yaw != null) return Number(player.yaw) || 0;
    if (player.rotation && player.rotation.yaw != null) return Number(player.rotation.yaw) || 0;
    return 0;
  }

  function playerPitch(player) {
    if (!player) return 0;
    if (player.pitch != null) return Number(player.pitch) || 0;
    if (player.rotation && player.rotation.pitch != null) return Number(player.rotation.pitch) || 0;
    return 0;
  }

  function setPlayerLook(player, yaw, pitch) {
    if (!player) return;
    player.yaw = yaw;
    player.pitch = pitch;
    if (player.rotation && typeof player.rotation === 'object') {
      player.rotation.yaw = yaw;
      player.rotation.pitch = pitch;
    }
  }

  /* Yaw/pitch are radians (sibling physics/renderer convention):
     yaw 0 faces -Z (north), pitch positive looks up. */
  function lookDirection(yaw, pitch) {
    return {
      x: -Math.sin(yaw) * Math.cos(pitch),
      y: Math.sin(pitch),
      z: -Math.cos(yaw) * Math.cos(pitch)
    };
  }

  function compassDeg(player) {
    return -playerYaw(player) * 180 / Math.PI;
  }

  function eyePos(player) {
    var p = playerPos(player);
    var sneak = player && (player.sneaking || player.sneak);
    return { x: p.x, y: p.y + (sneak ? 1.54 : 1.62), z: p.z };
  }

  function numField(obj, names, fallback) {
    if (!obj) return fallback;
    for (var i = 0; i < names.length; i++) {
      if (obj[names[i]] != null && isFinite(Number(obj[names[i]]))) {
        return Number(obj[names[i]]);
      }
    }
    return fallback;
  }

  function setNumField(obj, names, value) {
    if (!obj) return;
    for (var i = 0; i < names.length; i++) {
      if (obj[names[i]] != null) obj[names[i]] = value;
    }
    obj[names[0]] = value;
  }

  /* ---- world adapters ---- */

  function worldGetBlock(world, x, y, z) {
    if (!world) return 'air';
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    try {
      if (typeof world.getBlock === 'function') return world.getBlock(x, y, z);
      if (typeof world.get === 'function') return world.get(x, y, z);
      if (typeof V.getBlock === 'function') return V.getBlock(world, x, y, z);
    } catch (err) { /* fall through */ }
    if (world.blocks && typeof world.blocks === 'object') {
      var v = world.blocks[x + ',' + y + ',' + z];
      return v == null ? 'air' : v;
    }
    return 'air';
  }

  function worldSetBlock(world, x, y, z, id, meta) {
    if (!world) return false;
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    if (!world.fallback && typeof id === 'string') {
      id = numericBlockId(id);
    }
    try {
      if (typeof world.setBlock === 'function') {
        world.setBlock(x, y, z, id, meta);
        return true;
      }
      if (typeof world.set === 'function') {
        world.set(x, y, z, id, meta);
        return true;
      }
      if (typeof V.setBlock === 'function') {
        V.setBlock(world, x, y, z, id, meta);
        return true;
      }
    } catch (err) { /* fall through */ }
    if (!world.blocks || typeof world.blocks !== 'object') world.blocks = {};
    if (id == null || id === 'air' || id === 0) {
      delete world.blocks[x + ',' + y + ',' + z];
    } else {
      world.blocks[x + ',' + y + ',' + z] = id;
    }
    return true;
  }

  function numericBlockId(id) {
    if (typeof id === 'number') return id;
    if (isAirId(id)) return 0;
    var candidates = [id, String(id).replace(/^oak_/, '')];
    for (var i = 0; i < candidates.length; i++) {
      var cand = candidates[i];
      if (typeof V.placedBlockId === 'function') {
        try {
          var placed = V.placedBlockId(cand);
          if (placed > 0) return placed;
        } catch (err) { /* ignore */ }
      }
      if (V.ITEMS && V.ITEMS[cand] && V.ITEMS[cand].blockId > 0) {
        return V.ITEMS[cand].blockId;
      }
      if (Array.isArray(V.BLOCKS)) {
        for (var b = 0; b < V.BLOCKS.length; b++) {
          if (V.BLOCKS[b] && V.BLOCKS[b].name === cand) return V.BLOCKS[b].id;
        }
      }
    }
    return id;
  }

  function isAirId(id) {
    return id == null || id === 'air' || id === 0 || id === '0' || id === '';
  }

  function blockKeyOf(id) {
    if (id == null) return 'air';
    if (typeof id === 'object') {
      var inner = stackId(id);
      return inner == null ? 'air' : String(inner);
    }
    return String(id);
  }

  function worldSeed(world, meta) {
    if (world && world.seed != null) return world.seed;
    if (meta && meta.seed != null) return meta.seed;
    return 0;
  }

  function worldTime(world) {
    if (!world) return 0.3;
    var raw = world.time != null ? Number(world.time)
      : world.dayTime != null ? Number(world.dayTime)
      : world.ticks != null ? Number(world.ticks) : null;
    if (raw == null || !isFinite(raw)) return 0.3;
    /* Sibling world stores time in ticks (0-24000); fraction otherwise. */
    if (raw > 1.5) return ((raw % 24000) + 24000) % 24000 / 24000;
    return raw;
  }

  function setWorldTime(world, fraction) {
    if (!world) return;
    var f = ((fraction % 1) + 1) % 1;
    var tickBased = (world.time != null && Number(world.time) > 1.5) ||
      world.playTicks != null || world.ticks != null;
    if (tickBased) {
      if (world.time != null) world.time = Math.floor(f * 24000);
      if (world.ticks != null) world.ticks = Math.floor(f * 24000);
    } else {
      if (world.time != null || world.dayTime == null) world.time = f;
      if (world.dayTime != null) world.dayTime = f;
    }
  }

  function worldWeather(world) {
    if (!world) return 'clear';
    var w = world.weather;
    if (typeof w === 'string') return w;
    if (w && typeof w === 'object') return w.type || w.kind || 'clear';
    return 'clear';
  }

  function setWorldWeather(world, weather) {
    if (!world) return;
    if (world.weather && typeof world.weather === 'object') {
      world.weather.type = weather;
    } else {
      world.weather = weather;
    }
  }

  function biomeAt(world, x, z) {
    if (!world) return 'plains';
    try {
      if (typeof world.biomeAt === 'function') return String(world.biomeAt(x, z));
      if (typeof world.getBiome === 'function') return String(world.getBiome(x, z));
      if (typeof V.biomeAt === 'function') return String(V.biomeAt(world, x, z));
      if (typeof V.getBiome === 'function') return String(V.getBiome(world, x, z));
    } catch (err) { /* ignore */ }
    return 'plains';
  }

  function lightAt(world, x, y, z) {
    if (!world) return 15;
    try {
      if (typeof world.lightAt === 'function') return clampInt(world.lightAt(x, y, z), 0, 15);
      if (typeof world.getLight === 'function') return clampInt(world.getLight(x, y, z), 0, 15);
      if (typeof V.lightAt === 'function') return clampInt(V.lightAt(world, x, y, z), 0, 15);
    } catch (err) { /* ignore */ }
    var t = worldTime(world);
    var day = (t > 0.02 && t < 0.52) ? 15 : 4;
    return day;
  }

  function surfaceHeight(world, x, z) {
    if (world && typeof world.heightAt === 'function') {
      try {
        var h = world.heightAt(Math.floor(x), Math.floor(z));
        if (isFinite(h)) return Math.floor(h);
      } catch (err) { /* fall through */ }
    }
    for (var y = 140; y > 0; y--) {
      var id = worldGetBlock(world, x, y, z);
      if (!isAirId(id) && blockKeyOf(id) !== 'water') return y;
    }
    return 64;
  }

  /* ---- storage / fs helpers ---- */

  function storageGet(key, fallback) {
    try {
      if (KOS.storage && typeof KOS.storage.get === 'function') {
        var v = KOS.storage.get(key, fallback);
        return v == null ? fallback : v;
      }
    } catch (err) { /* ignore */ }
    return fallback;
  }

  function storageSet(key, value) {
    try {
      if (KOS.storage && typeof KOS.storage.set === 'function') {
        KOS.storage.set(key, value);
        return true;
      }
    } catch (err) { /* ignore */ }
    return false;
  }

  function fsAvailable() {
    return !!(KOS.fs && typeof KOS.fs.write === 'function' &&
      typeof KOS.fs.read === 'function');
  }

  function fsEnsureDir(path) {
    if (!fsAvailable()) return false;
    try {
      if (KOS.fs.exists && KOS.fs.exists(path)) return true;
      if (KOS.fs.mkdir) KOS.fs.mkdir(path, true);
      return true;
    } catch (err) {
      return false;
    }
  }

  function fsWrite(path, text) {
    if (!fsAvailable()) return false;
    try {
      var dir = path.slice(0, path.lastIndexOf('/'));
      if (dir) fsEnsureDir(dir);
      KOS.fs.write(path, text);
      return true;
    } catch (err) {
      return false;
    }
  }

  function fsRead(path) {
    if (!fsAvailable()) return null;
    try {
      if (KOS.fs.exists && !KOS.fs.exists(path)) return null;
      return KOS.fs.read(path);
    } catch (err) {
      return null;
    }
  }

  function fsRemove(path) {
    if (!fsAvailable()) return false;
    try {
      if (KOS.fs.rm) KOS.fs.rm(path, true);
      return true;
    } catch (err) {
      return false;
    }
  }

  function fsRename(oldPath, newPath) {
    if (!fsAvailable()) return false;
    try {
      if (KOS.fs.mv) {
        KOS.fs.mv(oldPath, newPath);
        return true;
      }
    } catch (err) { /* fall through */ }
    var text = fsRead(oldPath);
    if (text == null) return false;
    if (!fsWrite(newPath, text)) return false;
    fsRemove(oldPath);
    return true;
  }

  function loadSettings() {
    var saved = storageGet('voxel:settings', null);
    var out = {};
    var k;
    for (k in DEFAULT_SETTINGS) {
      if (Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, k)) {
        out[k] = deepClone(DEFAULT_SETTINGS[k]);
      }
    }
    if (isPlainObject(saved)) {
      for (k in saved) {
        if (Object.prototype.hasOwnProperty.call(saved, k)) out[k] = saved[k];
      }
    }
    out.renderDistance = clampInt(out.renderDistance, 2, 8);
    out.fov = clampInt(out.fov, 60, 110);
    out.sensitivity = clamp(out.sensitivity, 0.2, 3);
    out.volume = clamp(out.volume, 0, 1);
    out.musicVolume = clamp(out.musicVolume, 0, 1);
    if (!isPlainObject(out.keybinds)) out.keybinds = {};
    return out;
  }

  function saveSettings(settings) {
    storageSet('voxel:settings', settings);
  }

  function loadWorldList() {
    var list = storageGet('voxel:worlds', []);
    if (!Array.isArray(list)) return [];
    return list.filter(function (w) { return w && w.name; });
  }

  function saveWorldList(list) {
    storageSet('voxel:worlds', list);
  }

  function worldFilePath(name) {
    return '/home/user/Voxelcraft/' + slugifyName(name) + '.voxel.json';
  }

  /* ================================================================
     5. Fallback world + player (only when sibling modules missing)
     ================================================================ */

  function createFallbackWorld(opts) {
    opts = opts || {};
    var seed = opts.seed != null ? opts.seed : parseSeed('');
    var rng = mulberry(hashString('voxel-fallback-' + seed));
    var blocks = {};
    var blockEntities = {};
    function key(x, y, z) { return x + ',' + y + ',' + z; }
    function heightAt(x, z) {
      var h = 64 +
        Math.round(Math.sin(x * 0.08 + seed % 17) * 2) +
        Math.round(Math.cos(z * 0.07 + seed % 13) * 2);
      return h;
    }
    var world = {
      seed: seed,
      name: opts.name || '新世界',
      mode: opts.mode || 'survival',
      difficulty: opts.difficulty || 'normal',
      time: 0.3,
      weather: 'clear',
      ticks: 7200,
      blocks: blocks,
      blockEntities: blockEntities,
      entities: [],
      mobs: [],
      spawn: { x: 0.5, y: 68, z: 0.5 },
      fallback: true,
      getBlock: function (x, y, z) {
        x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
        var v = blocks[key(x, y, z)];
        if (v != null) return v;
        if (y <= 0) return 'bedrock';
        var h = heightAt(x, z);
        if (y === h) return 'grass';
        if (y < h && y >= h - 3) return 'dirt';
        if (y < h - 3) {
          var r = rng();
          if (y < 20 && r < 0.004) return 'diamond_ore';
          if (y < 32 && r < 0.01) return 'gold_ore';
          if (r < 0.02) return 'iron_ore';
          if (r < 0.045) return 'coal_ore';
          return 'stone';
        }
        return 'air';
      },
      setBlock: function (x, y, z, id) {
        x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
        if (isAirId(id)) blocks[key(x, y, z)] = 'air';
        else blocks[key(x, y, z)] = id;
      },
      biomeAt: function () { return 'plains'; },
      lightAt: function () {
        var t = world.time;
        return (t > 0.02 && t < 0.52) ? 15 : 4;
      }
    };
    /* Scatter a few trees and a pond near spawn for a living scene. */
    var treeSpots = [[6, 4], [-8, 6], [10, -7], [-5, -10], [14, 10], [-13, -3]];
    treeSpots.forEach(function (spot) {
      var tx = spot[0];
      var tz = spot[1];
      var base = heightAt(tx, tz) + 1;
      var i;
      for (i = 0; i < 4; i++) world.setBlock(tx, base + i, tz, 'oak_log');
      for (var dx = -2; dx <= 2; dx++) {
        for (var dz = -2; dz <= 2; dz++) {
          for (var dy = 3; dy <= 4; dy++) {
            if (Math.abs(dx) === 2 && Math.abs(dz) === 2 && rng() < 0.6) continue;
            if (dx === 0 && dz === 0 && dy === 3) continue;
            world.setBlock(tx + dx, base + dy, tz + dz, 'oak_leaves');
          }
        }
      }
      world.setBlock(tx, base + 5, tz, 'oak_leaves');
    });
    world.spawn.y = heightAt(0, 0) + 1;
    return world;
  }

  function createFallbackPlayer(world, opts) {
    opts = opts || {};
    var spawn = (world && world.spawn) || { x: 0.5, y: 68, z: 0.5 };
    return {
      pos: { x: spawn.x, y: spawn.y, z: spawn.z },
      x: spawn.x, y: spawn.y, z: spawn.z,
      vel: { x: 0, y: 0, z: 0 },
      yaw: 0, pitch: 0,
      health: 20, maxHealth: 20,
      hunger: 20, saturation: 5,
      xp: 0, xpLevel: 0, level: 0,
      mode: opts.mode || 'survival',
      gamemode: opts.mode || 'survival',
      flying: false,
      onGround: true,
      sneaking: false,
      sprinting: false,
      inventory: new Array(36).fill(null),
      armor: [null, null, null, null],
      offhand: null,
      selected: 0,
      air: 300,
      absorption: 0
    };
  }

  /* Simple column-ray fallback renderer: sky, sun/moon, ground columns
     sampled from world.getBlock so the shell is playable standalone. */
  function createFallbackRenderer(canvas, world, opts) {
    var ctx = null;
    try { ctx = canvas.getContext('2d'); } catch (err) { ctx = null; }
    var catalog = (opts && opts.catalog) || buildCatalog();
    var disposed = false;
    var particles = [];
    function blockColor(id) {
      var def = catalog.all[blockKeyOf(id)];
      return (def && def.color) || colorForId(blockKeyOf(id));
    }
    return {
      fallback: true,
      resize: function () {},
      dispose: function () { disposed = true; },
      spawnParticles: function (x, y, z, color, count) {
        for (var i = 0; i < (count || 12); i++) {
          particles.push({
            x: x, y: y, z: z,
            vx: (Math.random() - 0.5) * 3,
            vy: Math.random() * 3,
            vz: (Math.random() - 0.5) * 3,
            life: 0.6 + Math.random() * 0.5,
            color: color || '#ffffff'
          });
        }
      },
      render: function (player, camera, dt) {
        if (disposed || !ctx) return;
        var w = canvas.width || 800;
        var h = canvas.height || 500;
        var t = worldTime(world);
        var dayAmount = clamp(Math.sin(t * Math.PI * 2 - 0.4) * 0.5 + 0.55, 0.04, 1);
        var sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, shadeColor('#5a9be0', 0.25 + dayAmount * 0.85));
        sky.addColorStop(0.6, shadeColor('#a8d4f0', 0.3 + dayAmount * 0.8));
        sky.addColorStop(1, shadeColor('#d8ecf8', 0.35 + dayAmount * 0.75));
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);
        var yaw = camera ? camera.yaw : playerYaw(player);
        var pitch = camera ? camera.pitch : playerPitch(player);
        var horizon = h * 0.5 + Math.tan(clamp(pitch, -1.2, 1.2)) * h * 0.42;
        /* Sun / moon */
        var sunA = t * Math.PI * 2;
        var sunX = w * 0.5 + Math.cos(sunA) * w * 0.38;
        var sunY = horizon - Math.sin(sunA) * h * 0.42;
        ctx.fillStyle = dayAmount > 0.35 ? '#ffe98a' : '#e8ecf4';
        ctx.beginPath();
        ctx.arc(sunX, sunY, 26, 0, Math.PI * 2);
        ctx.fill();
        /* Stars at night */
        if (dayAmount < 0.4) {
          ctx.fillStyle = 'rgba(255,255,255,' + (0.85 - dayAmount) + ')';
          var srng = mulberry(12345);
          for (var si = 0; si < 90; si++) {
            ctx.fillRect(srng() * w, srng() * horizon * 0.9, 2, 2);
          }
        }
        var pos = playerPos(player);
        var eyeY = pos.y + 1.62;
        var fovRad = ((camera && camera.fov) || 75) * Math.PI / 180;
        var cols = Math.min(160, Math.max(60, Math.floor(w / 6)));
        var colW = w / cols;
        for (var c = 0; c < cols; c++) {
          var frac = c / cols - 0.5;
          var ang = yaw - frac * fovRad;
          var dx = -Math.sin(ang);
          var dz = -Math.cos(ang);
          var hit = null;
          var hitDist = 0;
          for (var d = 0.4; d < 48; d += 0.35) {
            var bx = Math.floor(pos.x + dx * d);
            var bz = Math.floor(pos.z + dz * d);
            var top = surfaceHeight(world, bx, bz);
            if (top + 1 > eyeY - 0.2 || d > 20) {
              hit = worldGetBlock(world, bx, Math.min(top, Math.floor(eyeY)), bz);
              if (isAirId(hit)) hit = worldGetBlock(world, bx, top, bz);
              hitDist = d;
              var groundTop = top;
              var scale = h / Math.max(1.2, d);
              var topY = horizon - (groundTop + 1 - eyeY) * scale * 0.55;
              var botY = horizon + (eyeY - (groundTop - 6)) * scale * 0.55;
              var fog = clamp(1 - d / 52, 0.25, 1) * (0.3 + dayAmount * 0.75);
              ctx.fillStyle = shadeColor(blockColor(hit), fog);
              ctx.fillRect(c * colW, topY, colW + 1, Math.max(2, botY - topY));
              break;
            }
          }
          if (!hit) {
            ctx.fillStyle = shadeColor('#6abe30', 0.25 + dayAmount * 0.5);
            ctx.fillRect(c * colW, horizon, colW + 1, h - horizon);
          }
          void hitDist;
        }
        /* Particles (screen-space drift,示意) */
        var step = dt || 0.016;
        particles = particles.filter(function (p) {
          p.life -= step;
          p.x += p.vx * step; p.y += p.vy * step; p.z += p.vz * step;
          p.vy -= 6 * step;
          if (p.life <= 0) return false;
          var rel = dist2d(pos.x, pos.z, p.x, p.z);
          var px = w / 2 + (p.x - pos.x) * 22;
          var py = horizon - (p.y - eyeY) * 34;
          ctx.fillStyle = p.color;
          ctx.globalAlpha = clamp(p.life, 0, 1);
          ctx.fillRect(px, py, Math.max(2, 7 - rel), Math.max(2, 7 - rel));
          ctx.globalAlpha = 1;
          return true;
        });
        /* Weather streaks */
        var weather = worldWeather(world);
        if (weather === 'rain' || weather === 'thunder') {
          ctx.strokeStyle = 'rgba(160,190,230,0.55)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (var ri = 0; ri < 70; ri++) {
            var rx = Math.random() * w;
            var ry = Math.random() * h;
            ctx.moveTo(rx, ry);
            ctx.lineTo(rx - 3, ry + 14);
          }
          ctx.stroke();
        }
      }
    };
  }

  /* ================================================================
     6. Synthesized audio: material SFX, ambience, generative music.
        Graceful no-op when AudioContext is unavailable.
     ================================================================ */

  function materialOf(id) {
    var s = String(id || '');
    if (/log|planks|wood|door|fence|ladder|crafting|chest|bookshelf|stairs|slab|bed/.test(s)) return 'wood';
    if (/sand|gravel|dirt|grass|farmland|clay|snow/.test(s)) return 'soft';
    if (/glass|ice/.test(s)) return 'glass';
    if (/leaves|wheat|crop|flower|grass_block/.test(s)) return 'leaf';
    if (/water|lava/.test(s)) return 'liquid';
    if (/iron|gold|diamond|anvil|bucket|rail|minecart/.test(s)) return 'metal';
    return 'stone';
  }

  function createAudio(settings) {
    var ctx = null;
    var master = null;
    var musicGain = null;
    var sfxGain = null;
    var noiseBuffer = null;
    var muted = false;
    var ambientTimer = null;
    var musicTimer = null;
    var windSource = null;
    var windGain = null;
    var destroyed = false;
    var musicStep = 0;

    function ensure() {
      if (ctx) {
        if (ctx.state === 'suspended' && ctx.resume) {
          try { ctx.resume(); } catch (err) { /* ignore */ }
        }
        return true;
      }
      var AC = null;
      if (typeof window !== 'undefined') {
        AC = window.AudioContext || window.webkitAudioContext;
      }
      if (!AC && typeof AudioContext !== 'undefined') AC = AudioContext;
      if (!AC) return false;
      try {
        ctx = new AC();
      } catch (err) {
        ctx = null;
        return false;
      }
      master = ctx.createGain();
      master.gain.value = muted ? 0 : clamp(settings.volume, 0, 1);
      master.connect(ctx.destination);
      sfxGain = ctx.createGain();
      sfxGain.gain.value = 0.9;
      sfxGain.connect(master);
      musicGain = ctx.createGain();
      musicGain.gain.value = clamp(settings.musicVolume, 0, 1) * 0.6;
      musicGain.connect(master);
      var len = ctx.sampleRate * 2;
      noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
      var data = noiseBuffer.getChannelData(0);
      for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      return true;
    }

    function setVolume(v) {
      settings.volume = clamp(v, 0, 1);
      if (master && ctx) {
        master.gain.setValueAtTime(muted ? 0 : settings.volume, ctx.currentTime);
      }
    }

    function setMusicVolume(v) {
      settings.musicVolume = clamp(v, 0, 1);
      if (musicGain && ctx) {
        musicGain.gain.setValueAtTime(settings.musicVolume * 0.6, ctx.currentTime);
      }
    }

    function setMuted(m) {
      muted = !!m;
      if (master && ctx) {
        master.gain.setValueAtTime(muted ? 0 : settings.volume, ctx.currentTime);
      }
      return muted;
    }

    function tone(opts) {
      if (!ensure()) return;
      opts = opts || {};
      var t0 = ctx.currentTime + (opts.delay || 0);
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.type = opts.type || 'sine';
      osc.frequency.setValueAtTime(opts.freq || 440, t0);
      if (opts.freqEnd) {
        osc.frequency.exponentialRampToValueAtTime(
          Math.max(20, opts.freqEnd), t0 + (opts.dur || 0.2));
      }
      var vol = opts.vol != null ? opts.vol : 0.2;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + (opts.attack || 0.008));
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + (opts.dur || 0.2));
      osc.connect(gain);
      gain.connect(opts.music ? musicGain : sfxGain);
      osc.start(t0);
      osc.stop(t0 + (opts.dur || 0.2) + 0.05);
    }

    function noise(opts) {
      if (!ensure()) return;
      opts = opts || {};
      var t0 = ctx.currentTime + (opts.delay || 0);
      var src = ctx.createBufferSource();
      src.buffer = noiseBuffer;
      src.loop = true;
      src.playbackRate.value = opts.rate || 1;
      var filter = ctx.createBiquadFilter();
      filter.type = opts.filterType || 'lowpass';
      filter.frequency.setValueAtTime(opts.freq || 800, t0);
      if (opts.freqEnd) {
        filter.frequency.exponentialRampToValueAtTime(
          Math.max(30, opts.freqEnd), t0 + (opts.dur || 0.2));
      }
      filter.Q.value = opts.q || 0.7;
      var gain = ctx.createGain();
      var vol = opts.vol != null ? opts.vol : 0.2;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + (opts.attack || 0.006));
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + (opts.dur || 0.2));
      src.connect(filter);
      filter.connect(gain);
      gain.connect(opts.music ? musicGain : sfxGain);
      src.start(t0, Math.random() * 1.5);
      src.stop(t0 + (opts.dur || 0.2) + 0.05);
    }

    function distVol(distance, base) {
      var d = Math.max(0, distance || 0);
      return (base != null ? base : 0.3) / (1 + d * 0.22);
    }

    var api = {
      ensure: ensure,
      setVolume: setVolume,
      setMusicVolume: setMusicVolume,
      setMuted: setMuted,
      isMuted: function () { return muted; },
      available: function () { return !!ctx; },

      click: function () {
        tone({ freq: 720, freqEnd: 520, dur: 0.06, type: 'square', vol: 0.05 });
      },
      hover: function () {
        tone({ freq: 980, dur: 0.03, type: 'sine', vol: 0.02 });
      },
      breakBlock: function (id) {
        var m = materialOf(id);
        if (m === 'wood') {
          noise({ freq: 900, freqEnd: 300, dur: 0.18, vol: 0.32, rate: 0.8 });
          tone({ freq: 180, freqEnd: 90, dur: 0.12, type: 'triangle', vol: 0.16 });
        } else if (m === 'soft') {
          noise({ freq: 500, freqEnd: 160, dur: 0.16, vol: 0.26, rate: 0.6 });
        } else if (m === 'glass') {
          noise({ freq: 5200, freqEnd: 2400, dur: 0.28, vol: 0.22, filterType: 'highpass' });
          tone({ freq: 2600, freqEnd: 1800, dur: 0.2, type: 'sine', vol: 0.08 });
          tone({ freq: 3400, freqEnd: 2200, dur: 0.16, type: 'sine', vol: 0.05, delay: 0.04 });
        } else if (m === 'leaf') {
          noise({ freq: 2400, freqEnd: 900, dur: 0.14, vol: 0.18, filterType: 'bandpass', q: 1.2 });
        } else if (m === 'metal') {
          tone({ freq: 1180, freqEnd: 900, dur: 0.22, type: 'square', vol: 0.07 });
          noise({ freq: 3200, dur: 0.1, vol: 0.12, filterType: 'highpass' });
        } else {
          noise({ freq: 1400, freqEnd: 420, dur: 0.18, vol: 0.3, rate: 0.9 });
          tone({ freq: 140, freqEnd: 70, dur: 0.12, type: 'triangle', vol: 0.14 });
        }
      },
      placeBlock: function (id) {
        var m = materialOf(id);
        if (m === 'wood') {
          tone({ freq: 240, freqEnd: 150, dur: 0.09, type: 'triangle', vol: 0.2 });
          noise({ freq: 1100, dur: 0.06, vol: 0.12 });
        } else if (m === 'soft') {
          noise({ freq: 420, dur: 0.1, vol: 0.18, rate: 0.6 });
        } else if (m === 'glass') {
          tone({ freq: 1900, dur: 0.1, type: 'sine', vol: 0.08 });
        } else {
          tone({ freq: 190, freqEnd: 110, dur: 0.09, type: 'triangle', vol: 0.18 });
          noise({ freq: 900, dur: 0.06, vol: 0.14 });
        }
      },
      digTick: function (id) {
        var m = materialOf(id);
        var freq = m === 'soft' ? 480 : m === 'wood' ? 820 : 1250;
        noise({ freq: freq, dur: 0.05, vol: 0.1, rate: 0.85 + Math.random() * 0.3 });
      },
      step: function (id, sprinting) {
        var m = materialOf(id);
        var vol = sprinting ? 0.13 : 0.08;
        if (m === 'soft' || m === 'leaf') {
          noise({ freq: 520, dur: 0.07, vol: vol, rate: 0.55 });
        } else if (m === 'wood') {
          tone({ freq: 210 + Math.random() * 40, freqEnd: 130, dur: 0.06, type: 'triangle', vol: vol });
        } else if (m === 'liquid') {
          noise({ freq: 900, freqEnd: 500, dur: 0.12, vol: vol, filterType: 'bandpass' });
        } else {
          noise({ freq: 1050, dur: 0.055, vol: vol, rate: 0.9 });
        }
      },
      splash: function (big) {
        noise({ freq: 1100, freqEnd: 380, dur: big ? 0.55 : 0.3, vol: big ? 0.34 : 0.2, filterType: 'bandpass', q: 0.9 });
        noise({ freq: 2400, freqEnd: 900, dur: 0.25, vol: 0.1, filterType: 'highpass', delay: 0.05 });
      },
      hurt: function () {
        tone({ freq: 320, freqEnd: 170, dur: 0.16, type: 'sawtooth', vol: 0.14 });
        noise({ freq: 700, dur: 0.1, vol: 0.1 });
      },
      eat: function () {
        for (var i = 0; i < 3; i++) {
          noise({ freq: 650 + Math.random() * 250, dur: 0.07, vol: 0.16, delay: i * 0.13, rate: 0.7 });
        }
        tone({ freq: 520, freqEnd: 760, dur: 0.14, type: 'sine', vol: 0.08, delay: 0.42 });
      },
      drink: function () {
        for (var i = 0; i < 4; i++) {
          tone({ freq: 380 + i * 70, freqEnd: 300 + i * 60, dur: 0.09, type: 'sine', vol: 0.09, delay: i * 0.11 });
        }
      },
      levelUp: function () {
        var notes = [523.25, 659.25, 783.99, 1046.5];
        notes.forEach(function (f, i) {
          tone({ freq: f, dur: 0.34, type: 'triangle', vol: 0.16, delay: i * 0.11 });
          tone({ freq: f * 2, dur: 0.2, type: 'sine', vol: 0.05, delay: i * 0.11 });
        });
      },
      xpPickup: function () {
        var f = 880 + Math.random() * 440;
        tone({ freq: f, freqEnd: f * 1.5, dur: 0.12, type: 'sine', vol: 0.09 });
      },
      itemPickup: function () {
        tone({ freq: 620, freqEnd: 940, dur: 0.09, type: 'sine', vol: 0.1 });
      },
      explosion: function (distance) {
        var vol = distVol(distance, 0.85);
        noise({ freq: 900, freqEnd: 60, dur: 1.1, vol: vol, rate: 0.45 });
        tone({ freq: 90, freqEnd: 32, dur: 1.0, type: 'sine', vol: vol * 0.9 });
        noise({ freq: 2600, freqEnd: 500, dur: 0.35, vol: vol * 0.35 });
      },
      fuse: function (distance) {
        noise({ freq: 3600, dur: 0.5, vol: distVol(distance, 0.14), filterType: 'highpass' });
      },
      bowShoot: function () {
        noise({ freq: 1800, freqEnd: 700, dur: 0.14, vol: 0.16, filterType: 'bandpass' });
        tone({ freq: 300, freqEnd: 140, dur: 0.12, type: 'triangle', vol: 0.1 });
      },
      bowCharge: function (amount) {
        tone({ freq: 240 + amount * 320, dur: 0.08, type: 'sine', vol: 0.05 });
      },
      arrowHit: function (distance) {
        tone({ freq: 840, freqEnd: 420, dur: 0.1, type: 'square', vol: distVol(distance, 0.12) });
      },
      swing: function () {
        noise({ freq: 1500, freqEnd: 500, dur: 0.11, vol: 0.09, filterType: 'bandpass', q: 2 });
      },
      crit: function () {
        tone({ freq: 1240, freqEnd: 1860, dur: 0.14, type: 'triangle', vol: 0.14 });
        noise({ freq: 3200, dur: 0.1, vol: 0.08, filterType: 'highpass' });
      },
      door: function (open) {
        tone({ freq: open ? 190 : 150, freqEnd: open ? 260 : 110, dur: 0.22, type: 'sawtooth', vol: 0.05 });
        noise({ freq: 800, dur: 0.16, vol: 0.08, rate: 0.6 });
      },
      lever: function (on) {
        tone({ freq: on ? 980 : 720, dur: 0.06, type: 'square', vol: 0.09 });
        noise({ freq: 1600, dur: 0.05, vol: 0.08 });
      },
      button: function () {
        tone({ freq: 1100, dur: 0.05, type: 'square', vol: 0.07 });
        tone({ freq: 820, dur: 0.05, type: 'square', vol: 0.06, delay: 0.14 });
      },
      chest: function (open) {
        tone({ freq: open ? 160 : 130, freqEnd: open ? 230 : 95, dur: 0.3, type: 'sawtooth', vol: 0.045 });
        noise({ freq: 650, dur: 0.22, vol: 0.07, rate: 0.55 });
      },
      craft: function () {
        noise({ freq: 1200, dur: 0.07, vol: 0.12 });
        tone({ freq: 660, freqEnd: 880, dur: 0.12, type: 'triangle', vol: 0.09, delay: 0.05 });
      },
      furnaceDone: function () {
        tone({ freq: 784, dur: 0.18, type: 'triangle', vol: 0.1 });
        tone({ freq: 1046.5, dur: 0.24, type: 'triangle', vol: 0.1, delay: 0.13 });
      },
      achievement: function () {
        var notes = [659.25, 783.99, 987.77, 1318.5];
        notes.forEach(function (f, i) {
          tone({ freq: f, dur: 0.3, type: 'triangle', vol: 0.13, delay: i * 0.09 });
        });
      },
      death: function () {
        tone({ freq: 392, freqEnd: 98, dur: 1.1, type: 'sawtooth', vol: 0.12 });
        noise({ freq: 500, freqEnd: 90, dur: 0.9, vol: 0.14 });
      },
      respawn: function () {
        tone({ freq: 392, dur: 0.2, type: 'triangle', vol: 0.12 });
        tone({ freq: 587.33, dur: 0.26, type: 'triangle', vol: 0.12, delay: 0.14 });
      },
      thunder: function (distance) {
        var vol = distVol(distance == null ? 30 : distance, 0.7);
        noise({ freq: 1600, freqEnd: 70, dur: 1.6, vol: vol, rate: 0.4 });
        tone({ freq: 64, freqEnd: 30, dur: 1.4, type: 'sine', vol: vol * 0.8 });
      },
      mobIdle: function (kind, distance) {
        var vol = distVol(distance, 0.2);
        if (vol < 0.008) return;
        var s = String(kind || '');
        if (/pig|sheep|cow|chicken|rabbit/.test(s)) {
          tone({ freq: 420 + Math.random() * 160, freqEnd: 300, dur: 0.18, type: 'square', vol: vol * 0.5 });
        } else if (/creeper/.test(s)) {
          noise({ freq: 3400, dur: 0.3, vol: vol * 0.6, filterType: 'highpass' });
        } else if (/skeleton/.test(s)) {
          noise({ freq: 2100, dur: 0.08, vol: vol * 0.7, filterType: 'bandpass', q: 4 });
          noise({ freq: 1700, dur: 0.08, vol: vol * 0.6, filterType: 'bandpass', q: 4, delay: 0.1 });
        } else if (/spider/.test(s)) {
          noise({ freq: 2600, dur: 0.2, vol: vol * 0.5, filterType: 'bandpass', q: 3 });
        } else {
          tone({ freq: 130 + Math.random() * 50, freqEnd: 85, dur: 0.42, type: 'sawtooth', vol: vol * 0.55 });
        }
      },
      mobHurt: function (kind, distance) {
        var vol = distVol(distance, 0.26);
        tone({ freq: 520, freqEnd: 240, dur: 0.16, type: 'square', vol: vol * 0.6 });
        noise({ freq: 900, dur: 0.1, vol: vol * 0.5 });
      },
      mobDeath: function (kind, distance) {
        var vol = distVol(distance, 0.3);
        tone({ freq: 440, freqEnd: 90, dur: 0.45, type: 'sawtooth', vol: vol * 0.6 });
      },
      birdChirp: function () {
        var base = 2200 + Math.random() * 900;
        var n = 2 + Math.floor(Math.random() * 3);
        for (var i = 0; i < n; i++) {
          tone({
            freq: base + Math.random() * 500,
            freqEnd: base + 700 + Math.random() * 400,
            dur: 0.09, type: 'sine', vol: 0.028, delay: i * 0.14
          });
        }
      },
      caveDrip: function () {
        tone({ freq: 1180, freqEnd: 640, dur: 0.22, type: 'sine', vol: 0.05 });
        tone({ freq: 590, freqEnd: 420, dur: 0.3, type: 'sine', vol: 0.02, delay: 0.16 });
      },
      startAmbience: function (getContext) {
        if (ambientTimer || destroyed) return;
        if (!ensure()) return;
        /* Gentle wind loop */
        try {
          windSource = ctx.createBufferSource();
          windSource.buffer = noiseBuffer;
          windSource.loop = true;
          windSource.playbackRate.value = 0.32;
          var windFilter = ctx.createBiquadFilter();
          windFilter.type = 'lowpass';
          windFilter.frequency.value = 420;
          windGain = ctx.createGain();
          windGain.gain.value = 0.016;
          windSource.connect(windFilter);
          windFilter.connect(windGain);
          windGain.connect(sfxGain);
          windSource.start();
        } catch (err) { /* ignore */ }
        ambientTimer = setInterval(function () {
          if (destroyed) return;
          var info = {};
          try { info = getContext ? getContext() : {}; } catch (err) { info = {}; }
          if (windGain && ctx) {
            var target = info.underground ? 0.004
              : info.weather === 'thunder' ? 0.05
              : info.weather === 'rain' ? 0.034
              : 0.016;
            try {
              windGain.gain.linearRampToValueAtTime(target, ctx.currentTime + 1.2);
            } catch (err) { /* ignore */ }
          }
          var roll = Math.random();
          if (info.underground) {
            if (roll < 0.5) api.caveDrip();
          } else if (info.isDay && info.weather === 'clear') {
            if (roll < 0.62) api.birdChirp();
          } else if (!info.isDay && roll < 0.3) {
            tone({ freq: 1560, dur: 0.16, type: 'sine', vol: 0.016 });
            tone({ freq: 1560, dur: 0.16, type: 'sine', vol: 0.013, delay: 0.22 });
          }
          if (info.weather === 'thunder' && Math.random() < 0.22) {
            api.thunder(18 + Math.random() * 40);
          }
        }, 4200);
      },
      stopAmbience: function () {
        if (ambientTimer) {
          clearInterval(ambientTimer);
          ambientTimer = null;
        }
        if (windSource) {
          try { windSource.stop(); } catch (err) { /* ignore */ }
          windSource = null;
          windGain = null;
        }
      },
      startMusic: function () {
        if (musicTimer || destroyed) return;
        if (!ensure()) return;
        var scale = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25];
        var roots = [130.81, 174.61, 196.0, 220.0];
        function scheduleBar() {
          if (destroyed) return;
          var root = roots[Math.floor(musicStep / 4) % roots.length];
          tone({ freq: root, dur: 3.8, type: 'sine', vol: 0.11, attack: 0.6, music: true });
          tone({ freq: root * 1.5, dur: 3.8, type: 'sine', vol: 0.055, attack: 0.7, music: true });
          tone({ freq: root * 2, dur: 3.6, type: 'triangle', vol: 0.04, attack: 0.8, music: true });
          var notesInBar = 2 + Math.floor(Math.random() * 3);
          for (var i = 0; i < notesInBar; i++) {
            var f = scale[Math.floor(Math.random() * scale.length)];
            tone({
              freq: f, dur: 1.4, type: 'triangle', vol: 0.06,
              attack: 0.04, delay: 0.4 + i * (2.6 / notesInBar) + Math.random() * 0.3,
              music: true
            });
          }
          musicStep++;
        }
        scheduleBar();
        musicTimer = setInterval(scheduleBar, 4000);
      },
      stopMusic: function () {
        if (musicTimer) {
          clearInterval(musicTimer);
          musicTimer = null;
        }
      },
      destroy: function () {
        destroyed = true;
        api.stopAmbience();
        api.stopMusic();
        if (ctx && ctx.close) {
          try { ctx.close(); } catch (err) { /* ignore */ }
        }
        ctx = null;
        master = null;
        sfxGain = null;
        musicGain = null;
      }
    };
    return api;
  }

  /* ================================================================
     7. Item icon drawing (canvas mini-icons) and tooltips
     ================================================================ */

  function iconKindOf(def) {
    if (!def) return 'generic';
    var id = String(def.id || '');
    if (def.kind === 'block' || def.isBlock || def.block) return 'block';
    if (/pickaxe/.test(id)) return 'pickaxe';
    if (/_axe/.test(id)) return 'axe';
    if (/sword/.test(id)) return 'sword';
    if (/shovel/.test(id)) return 'shovel';
    if (/_hoe/.test(id)) return 'hoe';
    if (id === 'bow') return 'bow';
    if (id === 'arrow') return 'arrow';
    if (/helmet/.test(id)) return 'helmet';
    if (/chestplate/.test(id)) return 'chestplate';
    if (/leggings/.test(id)) return 'leggings';
    if (/boots/.test(id)) return 'boots';
    if (id === 'shield') return 'shield';
    if (/apple/.test(id)) return 'apple';
    if (/bread/.test(id)) return 'bread';
    if (/beef|porkchop|chicken|mutton/.test(id)) return 'meat';
    if (/carrot/.test(id)) return 'carrot';
    if (/potato/.test(id)) return 'potato';
    if (/ingot/.test(id)) return 'ingot';
    if (/diamond|emerald|lapis|quartz|amethyst/.test(id)) return 'gem';
    if (/redstone/.test(id)) return 'dust';
    if (/stick|bone|blaze_rod/.test(id)) return 'stick';
    if (/bucket/.test(id)) return 'bucket';
    if (/egg/.test(id)) return 'egg';
    if (/book|paper|map/.test(id)) return 'book';
    if (/potion|bottle/.test(id)) return 'bottle';
    if (/compass|clock/.test(id)) return 'dial';
    if (/seeds|wheat/.test(id)) return 'plant';
    if (/feather/.test(id)) return 'feather';
    if (/string/.test(id)) return 'string';
    if (/coal|charcoal|flint|gunpowder/.test(id)) return 'lump';
    if (/pearl/.test(id)) return 'orb';
    if (/cake|cookie/.test(id)) return 'cake';
    if (/melon/.test(id)) return 'melon';
    if (/totem/.test(id)) return 'totem';
    if (/saddle|leather/.test(id)) return 'leather';
    return 'generic';
  }

  function drawIsoCube(ctx, cx, cy, size, color) {
    var w = size * 0.52;
    var h = size * 0.30;
    var d = size * 0.52;
    /* top */
    ctx.fillStyle = shadeColor(color, 1.18);
    ctx.beginPath();
    ctx.moveTo(cx, cy - h);
    ctx.lineTo(cx + w, cy - h * 0.5);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx - w, cy - h * 0.5);
    ctx.closePath();
    ctx.fill();
    /* left */
    ctx.fillStyle = shadeColor(color, 0.78);
    ctx.beginPath();
    ctx.moveTo(cx - w, cy - h * 0.5);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + d);
    ctx.lineTo(cx - w, cy + d - h * 0.5);
    ctx.closePath();
    ctx.fill();
    /* right */
    ctx.fillStyle = shadeColor(color, 0.58);
    ctx.beginPath();
    ctx.moveTo(cx + w, cy - h * 0.5);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + d);
    ctx.lineTo(cx + w, cy + d - h * 0.5);
    ctx.closePath();
    ctx.fill();
    /* speckles for texture feel */
    ctx.fillStyle = 'rgba(0,0,0,0.16)';
    var rng = mulberry(hashString(color + cx));
    for (var i = 0; i < 7; i++) {
      var sx = cx - w + rng() * w * 2;
      var sy = cy - h * 0.4 + rng() * d * 0.85;
      ctx.fillRect(sx, sy, size * 0.07, size * 0.07);
    }
    ctx.fillStyle = 'rgba(255,255,255,0.20)';
    for (var j = 0; j < 4; j++) {
      ctx.fillRect(cx - w * 0.7 + rng() * w * 1.3, cy - h * 0.85 + rng() * h * 0.5,
        size * 0.06, size * 0.06);
    }
    /* outline */
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.lineWidth = Math.max(1, size * 0.035);
    ctx.beginPath();
    ctx.moveTo(cx, cy - h);
    ctx.lineTo(cx + w, cy - h * 0.5);
    ctx.lineTo(cx + w, cy + d - h * 0.5);
    ctx.lineTo(cx, cy + d);
    ctx.lineTo(cx - w, cy + d - h * 0.5);
    ctx.lineTo(cx - w, cy - h * 0.5);
    ctx.closePath();
    ctx.stroke();
  }

  function drawHandle(ctx, x1, y1, x2, y2, width) {
    ctx.strokeStyle = '#8a6a3f';
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,0.25)';
    ctx.lineWidth = Math.max(1, width * 0.3);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  function drawIcon(canvas, def, stack) {
    if (!canvas || !canvas.getContext) return;
    var ctx = null;
    try { ctx = canvas.getContext('2d'); } catch (err) { return; }
    if (!ctx) return;
    var size = canvas.width || 40;
    ctx.clearRect(0, 0, size, size);
    if (!def) return;
    var color = def.color || colorForId(String(def.id));
    var kind = iconKindOf(def);
    var c = size / 2;
    var u = size / 40;
    ctx.save();
    if (kind === 'block') {
      drawIsoCube(ctx, c, size * 0.30, size * 0.86, color);
    } else if (kind === 'pickaxe') {
      drawHandle(ctx, 13 * u, 34 * u, 27 * u, 15 * u, 4.2 * u);
      ctx.strokeStyle = shadeColor(color, 1.05);
      ctx.lineWidth = 5 * u;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(24 * u, 17 * u, 12 * u, Math.PI * 1.02, Math.PI * 1.98);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(0,0,0,0.3)';
      ctx.lineWidth = 1.4 * u;
      ctx.beginPath();
      ctx.arc(24 * u, 17 * u, 12 * u, Math.PI * 1.02, Math.PI * 1.98);
      ctx.stroke();
    } else if (kind === 'axe') {
      drawHandle(ctx, 14 * u, 35 * u, 26 * u, 13 * u, 4.2 * u);
      ctx.fillStyle = shadeColor(color, 1.05);
      ctx.beginPath();
      ctx.moveTo(22 * u, 6 * u);
      ctx.quadraticCurveTo(36 * u, 8 * u, 35 * u, 20 * u);
      ctx.quadraticCurveTo(28 * u, 17 * u, 23 * u, 19 * u);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.35)';
      ctx.lineWidth = 1.2 * u;
      ctx.stroke();
    } else if (kind === 'sword') {
      drawHandle(ctx, 10 * u, 34 * u, 17 * u, 26 * u, 4 * u);
      ctx.strokeStyle = '#5a4632';
      ctx.lineWidth = 3.4 * u;
      ctx.beginPath();
      ctx.moveTo(13 * u, 22 * u);
      ctx.lineTo(21 * u, 29 * u);
      ctx.stroke();
      ctx.fillStyle = shadeColor(color, 1.12);
      ctx.beginPath();
      ctx.moveTo(18 * u, 24 * u);
      ctx.lineTo(33 * u, 6 * u);
      ctx.lineTo(35 * u, 5 * u);
      ctx.lineTo(34 * u, 8 * u);
      ctx.lineTo(22 * u, 26 * u);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.35)';
      ctx.lineWidth = 1.1 * u;
      ctx.stroke();
    } else if (kind === 'shovel') {
      drawHandle(ctx, 13 * u, 35 * u, 25 * u, 18 * u, 4 * u);
      ctx.fillStyle = shadeColor(color, 1.08);
      ctx.beginPath();
      ctx.ellipse(29 * u, 12 * u, 6.5 * u, 8.5 * u, Math.PI / 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.35)';
      ctx.lineWidth = 1.1 * u;
      ctx.stroke();
    } else if (kind === 'hoe') {
      drawHandle(ctx, 13 * u, 35 * u, 27 * u, 14 * u, 4 * u);
      ctx.strokeStyle = shadeColor(color, 1.05);
      ctx.lineWidth = 4.6 * u;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(18 * u, 10 * u);
      ctx.lineTo(31 * u, 10 * u);
      ctx.lineTo(31 * u, 17 * u);
      ctx.stroke();
    } else if (kind === 'bow') {
      ctx.strokeStyle = '#8a6a3f';
      ctx.lineWidth = 3.6 * u;
      ctx.beginPath();
      ctx.arc(12 * u, 20 * u, 15 * u, -Math.PI * 0.42, Math.PI * 0.42);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(240,240,240,0.9)';
      ctx.lineWidth = 1.2 * u;
      ctx.beginPath();
      ctx.moveTo(23 * u, 8 * u);
      ctx.lineTo(23 * u, 32 * u);
      ctx.stroke();
      drawHandle(ctx, 8 * u, 20 * u, 30 * u, 20 * u, 2 * u);
      ctx.fillStyle = '#c8c8c8';
      ctx.beginPath();
      ctx.moveTo(30 * u, 20 * u);
      ctx.lineTo(25 * u, 17 * u);
      ctx.lineTo(25 * u, 23 * u);
      ctx.closePath();
      ctx.fill();
    } else if (kind === 'arrow') {
      drawHandle(ctx, 8 * u, 32 * u, 30 * u, 10 * u, 2.4 * u);
      ctx.fillStyle = '#d8d8d8';
      ctx.beginPath();
      ctx.moveTo(34 * u, 6 * u);
      ctx.lineTo(26 * u, 8 * u);
      ctx.lineTo(32 * u, 14 * u);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#f0f0f0';
      ctx.beginPath();
      ctx.moveTo(8 * u, 32 * u);
      ctx.lineTo(6 * u, 24 * u);
      ctx.lineTo(13 * u, 27 * u);
      ctx.closePath();
      ctx.fill();
    } else if (kind === 'helmet') {
      ctx.fillStyle = shadeColor(color, 1.05);
      ctx.beginPath();
      ctx.arc(c, 22 * u, 13 * u, Math.PI, 0);
      ctx.lineTo(33 * u, 28 * u);
      ctx.lineTo(7 * u, 28 * u);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = shadeColor(color, 0.7);
      ctx.fillRect(7 * u, 25 * u, 26 * u, 4 * u);
    } else if (kind === 'chestplate') {
      ctx.fillStyle = shadeColor(color, 1.05);
      ctx.beginPath();
      ctx.moveTo(13 * u, 8 * u);
      ctx.lineTo(27 * u, 8 * u);
      ctx.lineTo(34 * u, 15 * u);
      ctx.lineTo(29 * u, 18 * u);
      ctx.lineTo(29 * u, 33 * u);
      ctx.lineTo(11 * u, 33 * u);
      ctx.lineTo(11 * u, 18 * u);
      ctx.lineTo(6 * u, 15 * u);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,0.2)';
      ctx.fillRect(11 * u, 24 * u, 18 * u, 3 * u);
    } else if (kind === 'leggings') {
      ctx.fillStyle = shadeColor(color, 1.05);
      ctx.fillRect(11 * u, 7 * u, 18 * u, 9 * u);
      ctx.fillRect(11 * u, 16 * u, 7.5 * u, 18 * u);
      ctx.fillRect(21.5 * u, 16 * u, 7.5 * u, 18 * u);
      ctx.fillStyle = 'rgba(0,0,0,0.2)';
      ctx.fillRect(11 * u, 13 * u, 18 * u, 3 * u);
    } else if (kind === 'boots') {
      ctx.fillStyle = shadeColor(color, 1.05);
      ctx.fillRect(9 * u, 10 * u, 8 * u, 16 * u);
      ctx.fillRect(23 * u, 10 * u, 8 * u, 16 * u);
      ctx.fillRect(7 * u, 26 * u, 12 * u, 6 * u);
      ctx.fillRect(21 * u, 26 * u, 12 * u, 6 * u);
      ctx.fillStyle = shadeColor(color, 0.68);
      ctx.fillRect(7 * u, 30 * u, 12 * u, 2.4 * u);
      ctx.fillRect(21 * u, 30 * u, 12 * u, 2.4 * u);
    } else if (kind === 'shield') {
      ctx.fillStyle = '#8a6a3f';
      ctx.beginPath();
      ctx.moveTo(10 * u, 6 * u);
      ctx.lineTo(30 * u, 6 * u);
      ctx.lineTo(30 * u, 22 * u);
      ctx.quadraticCurveTo(30 * u, 32 * u, 20 * u, 36 * u);
      ctx.quadraticCurveTo(10 * u, 32 * u, 10 * u, 22 * u);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#c8c8c8';
      ctx.fillRect(10 * u, 6 * u, 20 * u, 4 * u);
      ctx.beginPath();
      ctx.arc(c, 19 * u, 4.5 * u, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'apple') {
      ctx.fillStyle = shadeColor(color, 1.05);
      ctx.beginPath();
      ctx.arc(16 * u, 24 * u, 9 * u, 0, Math.PI * 2);
      ctx.arc(24 * u, 24 * u, 9 * u, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#5a4632';
      ctx.lineWidth = 2.6 * u;
      ctx.beginPath();
      ctx.moveTo(20 * u, 17 * u);
      ctx.quadraticCurveTo(21 * u, 11 * u, 24 * u, 8 * u);
      ctx.stroke();
      ctx.fillStyle = '#3e7d2c';
      ctx.beginPath();
      ctx.ellipse(27 * u, 11 * u, 5 * u, 2.8 * u, -0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.4)';
      ctx.beginPath();
      ctx.arc(14 * u, 20 * u, 3 * u, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'bread') {
      ctx.fillStyle = shadeColor(color, 1.05);
      ctx.beginPath();
      ctx.ellipse(c, 23 * u, 14 * u, 9 * u, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = shadeColor(color, 0.65);
      ctx.lineWidth = 2 * u;
      for (var bi = -1; bi <= 1; bi++) {
        ctx.beginPath();
        ctx.moveTo(c + bi * 7 * u - 3 * u, 18 * u);
        ctx.lineTo(c + bi * 7 * u + 2 * u, 23 * u);
        ctx.stroke();
      }
    } else if (kind === 'meat') {
      ctx.fillStyle = shadeColor(color, 1.05);
      ctx.beginPath();
      ctx.ellipse(17 * u, 17 * u, 11 * u, 9 * u, -0.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#f0e8d8';
      ctx.lineWidth = 4.4 * u;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(24 * u, 24 * u);
      ctx.lineTo(31 * u, 31 * u);
      ctx.stroke();
      ctx.fillStyle = '#f0e8d8';
      ctx.beginPath();
      ctx.arc(32 * u, 29 * u, 3.4 * u, 0, Math.PI * 2);
      ctx.arc(29 * u, 33 * u, 3.4 * u, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'carrot') {
      ctx.fillStyle = '#3e7d2c';
      ctx.beginPath();
      ctx.ellipse(27 * u, 10 * u, 3 * u, 7 * u, 0.6, 0, Math.PI * 2);
      ctx.ellipse(31 * u, 13 * u, 3 * u, 6 * u, 1.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = shadeColor(color, 1.05);
      ctx.beginPath();
      ctx.moveTo(24 * u, 14 * u);
      ctx.lineTo(30 * u, 19 * u);
      ctx.lineTo(11 * u, 34 * u);
      ctx.closePath();
      ctx.fill();
    } else if (kind === 'potato' || kind === 'lump') {
      ctx.fillStyle = shadeColor(color, 1.02);
      ctx.beginPath();
      ctx.ellipse(c, 22 * u, 12 * u, 9.5 * u, 0.35, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      var prng = mulberry(hashString(String(def.id)));
      for (var pi = 0; pi < 6; pi++) {
        ctx.beginPath();
        ctx.arc(12 * u + prng() * 16 * u, 16 * u + prng() * 12 * u, 1.6 * u, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (kind === 'ingot') {
      ctx.fillStyle = shadeColor(color, 1.1);
      ctx.beginPath();
      ctx.moveTo(12 * u, 16 * u);
      ctx.lineTo(28 * u, 16 * u);
      ctx.lineTo(33 * u, 27 * u);
      ctx.lineTo(7 * u, 27 * u);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = shadeColor(color, 0.72);
      ctx.fillRect(7 * u, 27 * u, 26 * u, 4 * u);
      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      ctx.fillRect(14 * u, 18 * u, 9 * u, 2.6 * u);
    } else if (kind === 'gem') {
      ctx.fillStyle = shadeColor(color, 1.1);
      ctx.beginPath();
      ctx.moveTo(20 * u, 6 * u);
      ctx.lineTo(31 * u, 16 * u);
      ctx.lineTo(20 * u, 35 * u);
      ctx.lineTo(9 * u, 16 * u);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = shadeColor(color, 0.68);
      ctx.beginPath();
      ctx.moveTo(20 * u, 6 * u);
      ctx.lineTo(31 * u, 16 * u);
      ctx.lineTo(20 * u, 35 * u);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.beginPath();
      ctx.moveTo(15 * u, 13 * u);
      ctx.lineTo(20 * u, 8 * u);
      ctx.lineTo(20 * u, 16 * u);
      ctx.closePath();
      ctx.fill();
    } else if (kind === 'dust') {
      ctx.fillStyle = shadeColor(color, 1.05);
      var drng = mulberry(hashString(String(def.id)));
      for (var di = 0; di < 16; di++) {
        var dx = 9 * u + drng() * 22 * u;
        var dy = 24 * u + drng() * 9 * u - Math.abs(dx - c) * 0.22;
        ctx.fillRect(dx, dy, 3.4 * u, 3.4 * u);
      }
      ctx.fillStyle = 'rgba(255,90,90,0.8)';
      ctx.fillRect(17 * u, 18 * u, 3 * u, 3 * u);
      ctx.fillRect(24 * u, 21 * u, 3 * u, 3 * u);
    } else if (kind === 'stick') {
      drawHandle(ctx, 11 * u, 33 * u, 29 * u, 9 * u, 4.6 * u);
    } else if (kind === 'bucket') {
      ctx.strokeStyle = '#9a9a9a';
      ctx.lineWidth = 2.4 * u;
      ctx.beginPath();
      ctx.arc(c, 15 * u, 10 * u, Math.PI, 0);
      ctx.stroke();
      ctx.fillStyle = '#c8c8c8';
      ctx.beginPath();
      ctx.moveTo(9 * u, 15 * u);
      ctx.lineTo(31 * u, 15 * u);
      ctx.lineTo(28 * u, 34 * u);
      ctx.lineTo(12 * u, 34 * u);
      ctx.closePath();
      ctx.fill();
      if (/water|lava|milk/.test(String(def.id))) {
        ctx.fillStyle = color;
        ctx.fillRect(11 * u, 16 * u, 18 * u, 5 * u);
      }
    } else if (kind === 'egg') {
      ctx.fillStyle = shadeColor(color, 1.02);
      ctx.beginPath();
      ctx.ellipse(c, 22 * u, 10 * u, 13 * u, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(180,150,110,0.5)';
      ctx.beginPath();
      ctx.arc(16 * u, 26 * u, 2.4 * u, 0, Math.PI * 2);
      ctx.arc(24 * u, 19 * u, 2 * u, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'book') {
      ctx.fillStyle = shadeColor(color, 1.0);
      ctx.fillRect(10 * u, 8 * u, 20 * u, 25 * u);
      ctx.fillStyle = '#f4ecd8';
      ctx.fillRect(14 * u, 11 * u, 13 * u, 19 * u);
      ctx.strokeStyle = 'rgba(0,0,0,0.4)';
      ctx.lineWidth = 1.2 * u;
      for (var li = 0; li < 4; li++) {
        ctx.beginPath();
        ctx.moveTo(16 * u, (15 + li * 4) * u);
        ctx.lineTo(25 * u, (15 + li * 4) * u);
        ctx.stroke();
      }
    } else if (kind === 'bottle') {
      ctx.fillStyle = 'rgba(200,230,240,0.75)';
      ctx.beginPath();
      ctx.moveTo(17 * u, 6 * u);
      ctx.lineTo(23 * u, 6 * u);
      ctx.lineTo(23 * u, 14 * u);
      ctx.quadraticCurveTo(30 * u, 19 * u, 30 * u, 26 * u);
      ctx.quadraticCurveTo(30 * u, 35 * u, 20 * u, 35 * u);
      ctx.quadraticCurveTo(10 * u, 35 * u, 10 * u, 26 * u);
      ctx.quadraticCurveTo(10 * u, 19 * u, 17 * u, 14 * u);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = shadeColor(color, 1.0);
      ctx.fillRect(12 * u, 24 * u, 16 * u, 9 * u);
    } else if (kind === 'dial') {
      ctx.fillStyle = '#c9a84a';
      ctx.beginPath();
      ctx.arc(c, c, 14 * u, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f4ecd8';
      ctx.beginPath();
      ctx.arc(c, c, 11 * u, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#c03a2a';
      ctx.beginPath();
      ctx.moveTo(c, 10 * u);
      ctx.lineTo(23 * u, c);
      ctx.lineTo(17 * u, c);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#3a3a3a';
      ctx.beginPath();
      ctx.moveTo(c, 30 * u);
      ctx.lineTo(23 * u, c);
      ctx.lineTo(17 * u, c);
      ctx.closePath();
      ctx.fill();
    } else if (kind === 'plant') {
      ctx.strokeStyle = '#c9b64a';
      ctx.lineWidth = 2.6 * u;
      ctx.beginPath();
      ctx.moveTo(c, 36 * u);
      ctx.lineTo(c, 14 * u);
      ctx.stroke();
      ctx.fillStyle = shadeColor(color, 1.05);
      for (var wi = 0; wi < 4; wi++) {
        ctx.beginPath();
        ctx.ellipse(15 * u, (13 + wi * 5) * u, 5 * u, 2.6 * u, -0.7, 0, Math.PI * 2);
        ctx.ellipse(25 * u, (13 + wi * 5) * u, 5 * u, 2.6 * u, 0.7, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (kind === 'feather') {
      ctx.fillStyle = '#f4f4f4';
      ctx.beginPath();
      ctx.ellipse(22 * u, 17 * u, 7 * u, 13 * u, 0.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#b8b8b8';
      ctx.lineWidth = 1.6 * u;
      ctx.beginPath();
      ctx.moveTo(12 * u, 33 * u);
      ctx.lineTo(29 * u, 8 * u);
      ctx.stroke();
    } else if (kind === 'string') {
      ctx.strokeStyle = '#e8e8e8';
      ctx.lineWidth = 2 * u;
      for (var si2 = 0; si2 < 3; si2++) {
        ctx.beginPath();
        ctx.arc(c, c, (6 + si2 * 4) * u, si2 * 0.8, si2 * 0.8 + Math.PI * 1.5);
        ctx.stroke();
      }
    } else if (kind === 'orb') {
      var grad = ctx.createRadialGradient(15 * u, 14 * u, 2 * u, c, c, 14 * u);
      grad.addColorStop(0, shadeColor(color, 1.5));
      grad.addColorStop(1, shadeColor(color, 0.55));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(c, c, 12.5 * u, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'cake') {
      ctx.fillStyle = '#f4f0e8';
      ctx.fillRect(8 * u, 16 * u, 24 * u, 14 * u);
      ctx.fillStyle = '#c03a4a';
      ctx.fillRect(8 * u, 16 * u, 24 * u, 5 * u);
      ctx.beginPath();
      ctx.arc(15 * u, 14 * u, 3 * u, 0, Math.PI * 2);
      ctx.arc(25 * u, 14 * u, 3 * u, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'melon') {
      ctx.fillStyle = '#d03a4a';
      ctx.beginPath();
      ctx.moveTo(8 * u, 14 * u);
      ctx.quadraticCurveTo(c, 38 * u, 32 * u, 14 * u);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#3e7d2c';
      ctx.lineWidth = 3.4 * u;
      ctx.beginPath();
      ctx.moveTo(8 * u, 14 * u);
      ctx.quadraticCurveTo(c, 38 * u, 32 * u, 14 * u);
      ctx.stroke();
      ctx.fillStyle = '#2a2a2a';
      ctx.fillRect(16 * u, 19 * u, 2.2 * u, 3.2 * u);
      ctx.fillRect(22 * u, 21 * u, 2.2 * u, 3.2 * u);
    } else if (kind === 'totem') {
      ctx.fillStyle = shadeColor(color, 1.05);
      ctx.beginPath();
      ctx.arc(c, 13 * u, 7 * u, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(15 * u, 19 * u, 10 * u, 13 * u);
      ctx.fillRect(8 * u, 21 * u, 6 * u, 4 * u);
      ctx.fillRect(26 * u, 21 * u, 6 * u, 4 * u);
      ctx.fillStyle = '#2ac05a';
      ctx.fillRect(16.5 * u, 11 * u, 3 * u, 3 * u);
      ctx.fillRect(21 * u, 11 * u, 3 * u, 3 * u);
    } else if (kind === 'leather') {
      ctx.fillStyle = shadeColor(color, 1.02);
      ctx.beginPath();
      ctx.moveTo(12 * u, 9 * u);
      ctx.lineTo(28 * u, 9 * u);
      ctx.lineTo(32 * u, 20 * u);
      ctx.lineTo(26 * u, 33 * u);
      ctx.lineTo(14 * u, 33 * u);
      ctx.lineTo(8 * u, 20 * u);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.3)';
      ctx.lineWidth = 1.2 * u;
      ctx.stroke();
    } else {
      drawIsoCube(ctx, c, size * 0.30, size * 0.8, color);
    }
    ctx.restore();
    void stack;
  }

  function enchantList(stack) {
    if (!stack) return [];
    var raw = stack.enchants || stack.enchantments || stack.enchant;
    if (!raw) return [];
    if (Array.isArray(raw)) {
      return raw.map(function (e) {
        if (typeof e === 'string') return e;
        return (e.name || e.id || '附魔') + (e.level ? ' ' + e.level : '');
      });
    }
    if (isPlainObject(raw)) {
      return Object.keys(raw).map(function (k) { return k + ' ' + raw[k]; });
    }
    return [];
  }

  function tooltipHtml(catalog, stack) {
    var id = stackId(stack);
    if (id == null) return '';
    var def = (catalog && catalog.all[String(id)]) || { id: id, name: String(id) };
    var lines = [];
    lines.push('<div class="vx-tt-name">' + escapeHtml(stack.name || def.name) + '</div>');
    lines.push('<div class="vx-tt-id">' + escapeHtml(String(id)) + '</div>');
    if (def.description || def.desc) {
      lines.push('<div class="vx-tt-line">' + escapeHtml(def.description || def.desc) + '</div>');
    }
    var food = def.food != null ? def.food : def.hunger;
    if (food != null && food > 0) {
      lines.push('<div class="vx-tt-line">🍗 回復飢餓 +' + food + '</div>');
    }
    if (def.damage != null) {
      lines.push('<div class="vx-tt-line">⚔️ 攻擊傷害 ' + def.damage + '</div>');
    }
    if (def.armor != null) {
      lines.push('<div class="vx-tt-line">🛡️ 護甲 +' + def.armor + '</div>');
    }
    if (def.tier != null && def.tier > 0) {
      lines.push('<div class="vx-tt-line">⛏️ 挖掘等級 ' + def.tier + '</div>');
    }
    if (def.hardness != null) {
      lines.push('<div class="vx-tt-line">🧱 硬度 ' + def.hardness + '</div>');
    }
    if (def.light != null && def.light > 0) {
      lines.push('<div class="vx-tt-line">💡 發光 ' + def.light + '</div>');
    }
    var maxDur = def.maxDurability || def.durability;
    if (maxDur) {
      var used = stack.damage || 0;
      var left = stack.durability != null ? stack.durability : maxDur - used;
      lines.push('<div class="vx-tt-line">耐久 ' + Math.max(0, left) + ' / ' + maxDur + '</div>');
    }
    var ench = enchantList(stack);
    ench.forEach(function (e) {
      lines.push('<div class="vx-tt-enchant">✨ ' + escapeHtml(e) + '</div>');
    });
    var catLabel = {
      blocks: '方塊', tools: '工具與裝備', food: '食物',
      redstone: '紅石', misc: '雜項'
    }[def.category || guessCategory(def)] || '物品';
    lines.push('<div class="vx-tt-cat">' + catLabel + '</div>');
    return lines.join('');
  }

  /* ================================================================
     8. Local recipe matching (fallback + recipe book)
     ================================================================ */

  function recipeGridIds(grid) {
    return grid.map(function (s) {
      var id = stackId(s);
      return id == null ? null : String(id);
    });
  }

  function trimGrid(ids, width) {
    var height = Math.floor(ids.length / width);
    var minX = width, maxX = -1, minY = height, maxY = -1;
    for (var y = 0; y < height; y++) {
      for (var x = 0; x < width; x++) {
        if (ids[y * width + x]) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null;
    var rows = [];
    for (var ry = minY; ry <= maxY; ry++) {
      var row = [];
      for (var rx = minX; rx <= maxX; rx++) row.push(ids[ry * width + rx]);
      rows.push(row);
    }
    return rows;
  }

  function matchLocalRecipe(grid, width) {
    var ids = recipeGridIds(grid);
    var trimmed = trimGrid(ids, width);
    if (!trimmed) return null;
    for (var i = 0; i < FALLBACK_RECIPES.length; i++) {
      var recipe = FALLBACK_RECIPES[i];
      if (recipe.smelt) continue;
      var pattern = recipe.pattern;
      if (pattern.length !== trimmed.length) continue;
      var ok = true;
      for (var y = 0; y < pattern.length && ok; y++) {
        var prow = pattern[y];
        if (prow.length !== trimmed[y].length) { ok = false; break; }
        for (var x = 0; x < prow.length; x++) {
          var ch = prow.charAt(x);
          var want = ch === ' ' ? null : recipe.key[ch];
          if ((trimmed[y][x] || null) !== (want || null)) { ok = false; break; }
        }
      }
      if (ok) return recipe;
      /* Mirrored pattern */
      ok = true;
      for (var my = 0; my < pattern.length && ok; my++) {
        var mrow = pattern[my];
        if (mrow.length !== trimmed[my].length) { ok = false; break; }
        for (var mx = 0; mx < mrow.length; mx++) {
          var mch = mrow.charAt(mrow.length - 1 - mx);
          var mwant = mch === ' ' ? null : recipe.key[mch];
          if ((trimmed[my][mx] || null) !== (mwant || null)) { ok = false; break; }
        }
      }
      if (ok) return recipe;
    }
    return null;
  }

  function recipeIngredients(recipe) {
    var counts = {};
    recipe.pattern.forEach(function (row) {
      for (var i = 0; i < row.length; i++) {
        var ch = row.charAt(i);
        if (ch !== ' ' && recipe.key[ch]) {
          counts[recipe.key[ch]] = (counts[recipe.key[ch]] || 0) + 1;
        }
      }
    });
    return counts;
  }

  /* ================================================================
     9. Session: one Voxelcraft window instance
     ================================================================ */

  function defaultStats() {
    return {
      playSeconds: 0,
      blocksMined: 0,
      blocksPlaced: 0,
      mobsKilled: 0,
      deaths: 0,
      itemsCrafted: 0,
      itemsSmelted: 0,
      distanceWalked: 0,
      jumps: 0,
      damageDealt: 0,
      damageTaken: 0,
      foodEaten: 0,
      xpGained: 0,
      worldsCreated: 0,
      screenshots: 0,
      maxY: 0,
      minY: 999,
      farthestFromSpawn: 0
    };
  }

  function Session(win, args) {
    this.win = win || {};
    this.args = args || {};
    this.settings = loadSettings();
    this.catalog = buildCatalog();
    this.audio = createAudio(this.settings);
    this.screen = 'title';
    this.overlay = null;
    this.overlayData = null;
    this.settingsReturn = 'title';
    this.world = null;
    this.player = null;
    this.renderer = null;
    this.meta = null;
    this.inv = new Array(36).fill(null);
    this.armor = [null, null, null, null];
    this.offhand = null;
    this.cursorStack = null;
    this.selected = 0;
    this.craftSize = 2;
    this.craftGrid = new Array(9).fill(null);
    this.craftResult = null;
    this.furnace = null;
    this.furnacePos = null;
    this.chestSlots = null;
    this.chestPos = null;
    this.creativeTab = 'blocks';
    this.creativeSearch = '';
    this.recipeBookOpen = false;
    this.recipeSearch = '';
    this.keys = {};
    this.mouse = { left: false, right: false, middle: false };
    this.pointerLocked = false;
    this.touchMode = !!this.settings.touchControls ||
      (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0 &&
        typeof window !== 'undefined' && 'ontouchstart' in window);
    this.touchMove = { x: 0, y: 0, active: false, id: null };
    this.touchLook = { id: null, lastX: 0, lastY: 0 };
    this.stats = defaultStats();
    this.achievements = {};
    this.chatLog = [];
    this.chatHistory = [];
    this.chatHistIdx = -1;
    this.chatOpen = false;
    this.itemEntities = [];
    this.xpOrbs = [];
    this.projectiles = [];
    this.fallingBlocks = [];
    this.tntList = [];
    this.rafId = null;
    this.lastFrameTs = 0;
    this.accumulator = 0;
    this.tickCount = 0;
    this.fps = 0;
    this.fpsFrames = 0;
    this.fpsTimer = 0;
    this.lastAutosave = 0;
    this.lastHudUpdate = 0;
    this.lastMinimapUpdate = 0;
    this.lastStepAt = 0;
    this.stepDistanceAcc = 0;
    this.lastPos = null;
    this.mining = { key: null, progress: 0, x: 0, y: 0, z: 0, id: null };
    this.placeCooldown = 0;
    this.attackCooldown = 0;
    this.eatProgress = 0;
    this.bowCharge = 0;
    this.bowCharging = false;
    this.cameraMode = 0;
    this.hideHud = false;
    this.showDebug = false;
    this.minimapExpanded = false;
    this.boss = null;
    this.damageFlashUntil = 0;
    this.lastHealth = 20;
    this.selectedNameUntil = 0;
    this.splash = SPLASHES[Math.floor(Math.random() * SPLASHES.length)];
    this.fakeChatTimer = 0;
    this.ambientStarted = false;
    this.musicStarted = false;
    this.destroyed = false;
    this._listeners = [];
    this._timers = [];
    this.el = {};
    this.deathCause = '';
    this.score = 0;
    this.chunkBudgetCursor = 0;
    this.loadedChunks = {};
    this.rebinding = null;
    this.confirmAction = null;
    this.spawnPoint = { x: 0.5, y: 68, z: 0.5 };
    this.sessionStartedAt = Date.now();
    this.buildDom();
    this.bindGlobalInput();
    this.showScreen('title');
    if (this.win && typeof this.win.onClose === 'function') {
      var self = this;
      this.win.onClose(function () { self.destroy(); });
    }
    if (this.win && typeof this.win.onResize === 'function') {
      var self2 = this;
      try {
        this.win.onResize(function () { self2.resizeCanvas(); });
      } catch (err) { /* onResize may be a property, not a registrar */ }
    }
  }

  Session.prototype.on = function (target, type, fn, opts) {
    if (!target || !target.addEventListener) return;
    target.addEventListener(type, fn, opts || false);
    this._listeners.push({ target: target, type: type, fn: fn, opts: opts || false });
  };

  Session.prototype.later = function (fn, ms) {
    var self = this;
    var id = setTimeout(function () {
      if (!self.destroyed) fn();
    }, ms);
    this._timers.push(id);
    return id;
  };

  Session.prototype.q = function (sel, root) {
    return (root || this.root).querySelector(sel);
  };

  Session.prototype.qa = function (sel, root) {
    return Array.prototype.slice.call((root || this.root).querySelectorAll(sel));
  };

  Session.prototype.buildDom = function () {
    var body = this.win.body;
    body.innerHTML = '';
    var root = document.createElement('div');
    root.className = 'vx-root';
    root.tabIndex = 0;
    root.style.setProperty('--vx-gui-scale', String(this.settings.guiScale || 1));
    root.style.setProperty('--vx-chat-opacity', String(this.settings.chatOpacity || 0.75));
    root.innerHTML =
      '<canvas class="vx-canvas"></canvas>' +
      '<div class="vx-underwater"></div>' +
      '<div class="vx-vignette"></div>' +
      '<div class="vx-damage-flash"></div>' +
      '<div class="vx-hud vx-hidden">' +
        '<div class="vx-crosshair"><span class="vx-cross-h"></span><span class="vx-cross-v"></span></div>' +
        '<div class="vx-crack vx-hidden"><div class="vx-crack-fill"></div></div>' +
        '<div class="vx-bossbar vx-hidden">' +
          '<div class="vx-boss-name"></div>' +
          '<div class="vx-boss-track"><div class="vx-boss-fill"></div></div>' +
        '</div>' +
        '<div class="vx-compass"><div class="vx-compass-strip"></div><div class="vx-compass-needle"></div></div>' +
        '<div class="vx-minimap-wrap">' +
          '<canvas class="vx-minimap" width="132" height="132"></canvas>' +
          '<div class="vx-minimap-label"></div>' +
        '</div>' +
        '<div class="vx-time-weather"></div>' +
        '<div class="vx-debug vx-hidden"></div>' +
        '<div class="vx-chat-log"></div>' +
        '<div class="vx-bottom">' +
          '<div class="vx-selected-name"></div>' +
          '<div class="vx-bars">' +
            '<div class="vx-hearts"></div>' +
            '<div class="vx-air"></div>' +
            '<div class="vx-hunger"></div>' +
          '</div>' +
          '<div class="vx-armor-row"></div>' +
          '<div class="vx-xp-row">' +
            '<div class="vx-xp-track"><div class="vx-xp-fill"></div></div>' +
            '<div class="vx-xp-level"></div>' +
          '</div>' +
          '<div class="vx-hotbar"></div>' +
        '</div>' +
      '</div>' +
      '<div class="vx-touch vx-hidden">' +
        '<div class="vx-joystick"><div class="vx-joystick-knob"></div></div>' +
        '<div class="vx-touch-buttons">' +
          '<button class="vx-touch-btn" data-touch="jump" type="button">跳</button>' +
          '<button class="vx-touch-btn" data-touch="break" type="button">挖</button>' +
          '<button class="vx-touch-btn" data-touch="place" type="button">放</button>' +
          '<button class="vx-touch-btn" data-touch="inventory" type="button">包</button>' +
          '<button class="vx-touch-btn" data-touch="sneak" type="button">蹲</button>' +
          '<button class="vx-touch-btn" data-touch="pause" type="button">⏸</button>' +
        '</div>' +
      '</div>' +
      '<div class="vx-screen"></div>' +
      '<div class="vx-overlay vx-hidden"></div>' +
      '<div class="vx-chat-input-wrap vx-hidden">' +
        '<span class="vx-chat-prompt">💬</span>' +
        '<input class="vx-chat-input" type="text" maxlength="256" ' +
          'placeholder="輸入訊息或 /指令，Enter 送出，Esc 取消" autocomplete="off">' +
      '</div>' +
      '<div class="vx-toasts"></div>' +
      '<div class="vx-tooltip vx-hidden"></div>' +
      '<div class="vx-cursor-stack vx-hidden"></div>';
    body.appendChild(root);
    this.root = root;
    this.el.canvas = this.q('.vx-canvas');
    this.el.hud = this.q('.vx-hud');
    this.el.screen = this.q('.vx-screen');
    this.el.overlay = this.q('.vx-overlay');
    this.el.toasts = this.q('.vx-toasts');
    this.el.tooltip = this.q('.vx-tooltip');
    this.el.cursorStack = this.q('.vx-cursor-stack');
    this.el.chatWrap = this.q('.vx-chat-input-wrap');
    this.el.chatInput = this.q('.vx-chat-input');
    this.el.chatLog = this.q('.vx-chat-log');
    this.el.hotbar = this.q('.vx-hotbar');
    this.el.hearts = this.q('.vx-hearts');
    this.el.hunger = this.q('.vx-hunger');
    this.el.armorRow = this.q('.vx-armor-row');
    this.el.air = this.q('.vx-air');
    this.el.xpFill = this.q('.vx-xp-fill');
    this.el.xpLevel = this.q('.vx-xp-level');
    this.el.selectedName = this.q('.vx-selected-name');
    this.el.bossbar = this.q('.vx-bossbar');
    this.el.bossName = this.q('.vx-boss-name');
    this.el.bossFill = this.q('.vx-boss-fill');
    this.el.compassStrip = this.q('.vx-compass-strip');
    this.el.minimapWrap = this.q('.vx-minimap-wrap');
    this.el.minimap = this.q('.vx-minimap');
    this.el.minimapLabel = this.q('.vx-minimap-label');
    this.el.timeWeather = this.q('.vx-time-weather');
    this.el.debug = this.q('.vx-debug');
    this.el.crack = this.q('.vx-crack');
    this.el.crackFill = this.q('.vx-crack-fill');
    this.el.damageFlash = this.q('.vx-damage-flash');
    this.el.underwater = this.q('.vx-underwater');
    this.el.touch = this.q('.vx-touch');
    this.el.joystick = this.q('.vx-joystick');
    this.el.joystickKnob = this.q('.vx-joystick-knob');
    this.buildHotbar();
    this.buildCompass();
    this.resizeCanvas();
    var self = this;
    this.on(this.el.minimapWrap, 'click', function (ev) {
      ev.stopPropagation();
      self.minimapExpanded = !self.minimapExpanded;
      self.el.minimapWrap.classList.toggle('vx-minimap-big', self.minimapExpanded);
      self.updateMinimap(true);
    });
  };

  Session.prototype.resizeCanvas = function () {
    if (!this.el.canvas || !this.root) return;
    var rect = this.root.getBoundingClientRect
      ? this.root.getBoundingClientRect()
      : { width: 960, height: 600 };
    var w = Math.max(320, Math.floor(rect.width || 960));
    var h = Math.max(240, Math.floor(rect.height || 600));
    if (this.el.canvas.width !== w) this.el.canvas.width = w;
    if (this.el.canvas.height !== h) this.el.canvas.height = h;
    if (this.renderer && typeof this.renderer.resize === 'function') {
      try { this.renderer.resize(w, h); } catch (err) { /* ignore */ }
    }
  };

  Session.prototype.buildCompass = function () {
    var points = ['北', '東北', '東', '東南', '南', '西南', '西', '西北'];
    var html = '';
    for (var rep = 0; rep < 3; rep++) {
      for (var i = 0; i < points.length; i++) {
        html += '<span class="vx-compass-point' +
          (points[i].length === 1 ? ' vx-compass-cardinal' : '') + '">' +
          points[i] + '</span>';
        html += '<span class="vx-compass-tick">·</span>';
      }
    }
    this.el.compassStrip.innerHTML = html;
  };

  Session.prototype.slotInnerHtml = function (stack, opts) {
    opts = opts || {};
    if (!stack || stackId(stack) == null) {
      return opts.ghost ? '<span class="vx-slot-ghost">' + escapeHtml(opts.ghost) + '</span>' : '';
    }
    var count = stackCount(stack);
    var def = this.catalog.all[String(stackId(stack))];
    var maxDur = def && (def.maxDurability || def.durability);
    var durHtml = '';
    if (maxDur) {
      var left = stack.durability != null ? stack.durability : maxDur - (stack.damage || 0);
      var frac = clamp(left / maxDur, 0, 1);
      if (frac < 1) {
        var hue = Math.round(frac * 120);
        durHtml = '<span class="vx-durability"><span class="vx-durability-fill" ' +
          'style="width:' + Math.round(frac * 100) + '%;background:hsl(' + hue + ',80%,45%)"></span></span>';
      }
    }
    return '<canvas class="vx-slot-icon" width="40" height="40"></canvas>' +
      (count > 1 ? '<span class="vx-slot-count">' + count + '</span>' : '') +
      durHtml;
  };

  Session.prototype.paintSlotIcons = function (container) {
    var slots = this.qa('.vx-slot', container || this.root);
    for (var i = 0; i < slots.length; i++) {
      var canvas = slots[i].querySelector('.vx-slot-icon');
      if (!canvas) continue;
      var id = slots[i].getAttribute('data-item-id');
      if (!id) continue;
      var def = this.catalog.all[id] || { id: id, name: id, color: colorForId(id) };
      drawIcon(canvas, def, null);
    }
  };

  Session.prototype.buildHotbar = function () {
    var html = '';
    for (var i = 0; i < 9; i++) {
      html += '<div class="vx-slot vx-hotbar-slot" data-hotbar="' + i + '">' +
        '<span class="vx-slot-key">' + (i + 1) + '</span></div>';
    }
    html += '<div class="vx-slot vx-offhand-slot" data-offhand="1">' +
      '<span class="vx-slot-key">F</span></div>';
    this.el.hotbar.innerHTML = html;
    this.renderHotbar();
  };

  Session.prototype.renderHotbar = function () {
    if (!this.el.hotbar) return;
    var slots = this.qa('.vx-hotbar-slot', this.el.hotbar);
    for (var i = 0; i < slots.length; i++) {
      var stack = this.inv[i];
      slots[i].classList.toggle('vx-slot-selected', i === this.selected);
      slots[i].setAttribute('data-item-id', stack ? String(stackId(stack)) : '');
      slots[i].innerHTML = '<span class="vx-slot-key">' + (i + 1) + '</span>' +
        this.slotInnerHtml(stack);
    }
    var off = this.q('.vx-offhand-slot', this.el.hotbar);
    if (off) {
      off.setAttribute('data-item-id', this.offhand ? String(stackId(this.offhand)) : '');
      off.innerHTML = '<span class="vx-slot-key">F</span>' +
        this.slotInnerHtml(this.offhand, { ghost: '副' });
    }
    this.paintSlotIcons(this.el.hotbar);
  };

  Session.prototype.heldStack = function () {
    return this.inv[this.selected] || null;
  };

  Session.prototype.heldDef = function () {
    var stack = this.heldStack();
    if (!stack) return null;
    return this.catalog.all[String(stackId(stack))] || null;
  };

  Session.prototype.defOf = function (id) {
    if (id == null) return null;
    return this.catalog.all[String(id)] ||
      { id: id, name: String(id), color: colorForId(String(id)), kind: 'item' };
  };

  Session.prototype.nameOf = function (id) {
    var def = this.defOf(id);
    return def ? def.name : String(id);
  };

  /* Resolve a numeric sibling block id (or string item id) to its
     semantic English key, e.g. 28 -> 'crafting_table'. */
  Session.prototype.blockName = function (id) {
    if (id == null) return 'air';
    var def = this.catalog.blocks[String(id)] || this.catalog.all[String(id)];
    if (def && def.key) return def.key;
    return String(id);
  };

  Session.prototype.allMobs = function () {
    var mobs = [];
    if (!this.world) return mobs;
    if (Array.isArray(this.world.mobs)) mobs = mobs.concat(this.world.mobs);
    if (Array.isArray(this.world.entities)) {
      mobs = mobs.concat(this.world.entities.filter(function (e) {
        return e && (e.health != null || e.hp != null || e.hostile != null ||
          e.mob || e.type && e.type !== 'item' && e.type !== 'xp');
      }));
    }
    return mobs;
  };

  Session.prototype.isFlying = function () {
    return !!(this.player && (this.player.flying || this.player.fly));
  };

  Session.prototype.setFlying = function (on) {
    if (!this.player) return;
    this.player.flying = !!on;
    this.player.fly = !!on;
  };

  Session.prototype.mode = function () {
    if (this.player) {
      var m = this.player.mode || this.player.gamemode || this.player.gameMode;
      if (m) return String(m);
    }
    if (this.meta && this.meta.mode) return this.meta.mode;
    return 'survival';
  };

  Session.prototype.isCreative = function () {
    return this.mode() === 'creative';
  };

  Session.prototype.isSpectator = function () {
    return this.mode() === 'spectator';
  };

  /* ================================================================
     10. Screens / state machine (title, worlds, create, settings…)
     ================================================================ */

  Session.prototype.showScreen = function (name, data) {
    this.screen = name;
    this.closeOverlay(true);
    var inGame = name === 'game';
    this.el.hud.classList.toggle('vx-hidden', !inGame || this.hideHud);
    this.el.touch.classList.toggle('vx-hidden',
      !(inGame && (this.touchMode || this.settings.touchControls)));
    this.el.screen.classList.toggle('vx-hidden', inGame);
    if (inGame) {
      this.el.screen.innerHTML = '';
      this.resizeCanvas();
      return;
    }
    if (name === 'title') this.renderTitle();
    else if (name === 'worlds') this.renderWorlds();
    else if (name === 'create') this.renderCreate(data);
    else if (name === 'settings') this.renderSettingsScreen();
    else if (name === 'help') this.renderHelp();
    else if (name === 'credits') this.renderCredits();
    else if (name === 'lan') this.renderLan();
    else if (name === 'loading') this.renderLoading(data);
    else if (name === 'death') this.renderDeath();
    else if (name === 'stats') this.renderStatsScreen();
    else if (name === 'achievements') this.renderAchievementsScreen();
    else this.renderTitle();
  };

  Session.prototype.bindButtons = function (container, handlers) {
    var self = this;
    this.qa('[data-action]', container).forEach(function (btn) {
      btn.addEventListener('click', function (ev) {
        var action = btn.getAttribute('data-action');
        self.audio.ensure();
        self.audio.click();
        if (handlers[action]) handlers[action](btn, ev);
      });
      btn.addEventListener('mouseenter', function () { self.audio.hover(); });
    });
  };

  Session.prototype.menuButton = function (action, label, cls) {
    return '<button type="button" class="vx-btn ' + (cls || '') +
      '" data-action="' + action + '">' + label + '</button>';
  };

  Session.prototype.renderTitle = function () {
    var worlds = loadWorldList();
    var last = worlds.length ? worlds[0] : null;
    this.el.screen.innerHTML =
      '<div class="vx-title-screen">' +
        '<div class="vx-title-sky"></div>' +
        '<div class="vx-logo-wrap">' +
          '<div class="vx-logo">VOXELCRAFT</div>' +
          '<div class="vx-logo-sub">方 塊 世 界</div>' +
          '<div class="vx-splash">' + escapeHtml(this.splash) + '</div>' +
        '</div>' +
        '<div class="vx-menu">' +
          (last
            ? this.menuButton('continue', '▶ 繼續遊戲：' + escapeHtml(last.name), 'vx-btn-primary')
            : '') +
          this.menuButton('singleplayer', '🌍 單人遊戲', last ? '' : 'vx-btn-primary') +
          this.menuButton('lan', '🌐 區域網路（示意）') +
          '<div class="vx-menu-row">' +
            this.menuButton('settings', '⚙️ 設定') +
            this.menuButton('help', '❓ 玩法說明') +
          '</div>' +
          '<div class="vx-menu-row">' +
            this.menuButton('achievements', '🏆 成就') +
            this.menuButton('credits', '📜 製作人員') +
          '</div>' +
        '</div>' +
        '<div class="vx-title-footer">' +
          '<span>Voxelcraft — WhiskyBoss Everything #1002</span>' +
          '<span class="vx-title-footer-right">原創方塊沙盒 · 非官方作品 · 部分功能為示意</span>' +
        '</div>' +
      '</div>';
    var self = this;
    this.bindButtons(this.el.screen, {
      continue: function () { if (last) self.startWorld(last, false); },
      singleplayer: function () { self.showScreen('worlds'); },
      lan: function () { self.showScreen('lan'); },
      settings: function () {
        self.settingsReturn = 'title';
        self.showScreen('settings');
      },
      help: function () { self.showScreen('help'); },
      achievements: function () { self.showScreen('achievements'); },
      credits: function () { self.showScreen('credits'); }
    });
  };

  Session.prototype.renderWorlds = function () {
    var worlds = loadWorldList();
    var rows = '';
    if (!worlds.length) {
      rows = '<div class="vx-empty">還沒有任何世界，點「建立新世界」開始冒險！</div>';
    }
    worlds.forEach(function (w, idx) {
      rows +=
        '<div class="vx-world-row" data-world-idx="' + idx + '">' +
          '<div class="vx-world-icon">🌍</div>' +
          '<div class="vx-world-info">' +
            '<div class="vx-world-name">' + escapeHtml(w.name) + '</div>' +
            '<div class="vx-world-meta">' +
              escapeHtml(MODE_LABELS[w.mode] || w.mode || '生存模式') + ' · ' +
              escapeHtml(DIFFICULTY_LABELS[w.difficulty] || w.difficulty || '普通') +
              ' · 種子 ' + escapeHtml(String(w.seed != null ? w.seed : '—')) +
              ' · 最後遊玩 ' + escapeHtml(formatDateTime(w.lastPlayed)) +
              (w.size ? ' · ' + escapeHtml(formatBytes(w.size)) : '') +
            '</div>' +
          '</div>' +
          '<div class="vx-world-actions">' +
            '<button type="button" class="vx-btn vx-btn-small vx-btn-primary" data-world-play="' + idx + '">遊玩</button>' +
            '<button type="button" class="vx-btn vx-btn-small" data-world-rename="' + idx + '">重新命名</button>' +
            '<button type="button" class="vx-btn vx-btn-small vx-btn-danger" data-world-delete="' + idx + '">刪除</button>' +
          '</div>' +
        '</div>';
    });
    this.el.screen.innerHTML =
      '<div class="vx-panel-screen">' +
        '<h1 class="vx-screen-title">🌍 選擇世界</h1>' +
        '<div class="vx-world-list">' + rows + '</div>' +
        '<div class="vx-menu-row vx-screen-actions">' +
          this.menuButton('create', '＋ 建立新世界', 'vx-btn-primary') +
          this.menuButton('back', '← 返回標題') +
        '</div>' +
      '</div>';
    var self = this;
    this.bindButtons(this.el.screen, {
      create: function () { self.showScreen('create'); },
      back: function () { self.showScreen('title'); }
    });
    this.qa('[data-world-play]', this.el.screen).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var meta = loadWorldList()[Number(btn.getAttribute('data-world-play'))];
        if (meta) self.startWorld(meta, false);
      });
    });
    this.qa('[data-world-delete]', this.el.screen).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var list = loadWorldList();
        var meta = list[Number(btn.getAttribute('data-world-delete'))];
        if (!meta) return;
        self.confirmDialog(
          '刪除世界「' + meta.name + '」？',
          '存檔將永久刪除，無法復原。',
          '刪除', true,
          function () {
            var next = loadWorldList().filter(function (w) { return w.name !== meta.name; });
            saveWorldList(next);
            fsRemove(worldFilePath(meta.name));
            storageSet('voxel:save:' + slugifyName(meta.name), null);
            self.toast('世界已刪除', meta.name, '🗑️');
            self.renderWorlds();
          });
      });
    });
    this.qa('[data-world-rename]', this.el.screen).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var list = loadWorldList();
        var meta = list[Number(btn.getAttribute('data-world-rename'))];
        if (!meta) return;
        self.promptDialog('重新命名世界', meta.name, function (newName) {
          newName = String(newName || '').trim();
          if (!newName || newName === meta.name) return;
          var clash = loadWorldList().some(function (w) { return w.name === newName; });
          if (clash) {
            self.toast('名稱已被使用', newName, '⚠️');
            return;
          }
          fsRename(worldFilePath(meta.name), worldFilePath(newName));
          var stored = storageGet('voxel:save:' + slugifyName(meta.name), null);
          if (stored) {
            storageSet('voxel:save:' + slugifyName(newName), stored);
            storageSet('voxel:save:' + slugifyName(meta.name), null);
          }
          var next = loadWorldList().map(function (w) {
            if (w.name === meta.name) w.name = newName;
            return w;
          });
          saveWorldList(next);
          self.toast('已重新命名', newName, '✏️');
          self.renderWorlds();
        });
      });
    });
    this.qa('.vx-world-row', this.el.screen).forEach(function (row) {
      row.addEventListener('dblclick', function () {
        var meta = loadWorldList()[Number(row.getAttribute('data-world-idx'))];
        if (meta) self.startWorld(meta, false);
      });
    });
  };

  Session.prototype.renderCreate = function () {
    var defaultName = '新世界 ' + (loadWorldList().length + 1);
    this.el.screen.innerHTML =
      '<div class="vx-panel-screen">' +
        '<h1 class="vx-screen-title">＋ 建立新世界</h1>' +
        '<div class="vx-form">' +
          '<label class="vx-field"><span>世界名稱</span>' +
            '<input class="vx-input" id="vx-create-name" type="text" maxlength="48" value="' +
              escapeHtml(defaultName) + '"></label>' +
          '<label class="vx-field"><span>種子（留空隨機，可輸入文字）</span>' +
            '<input class="vx-input" id="vx-create-seed" type="text" maxlength="64" placeholder="例如：kavalan-1002"></label>' +
          '<label class="vx-field"><span>遊戲模式</span>' +
            '<select class="vx-input" id="vx-create-mode">' +
              '<option value="survival">生存模式 — 挖掘、建造、活下去</option>' +
              '<option value="creative">創造模式 — 無限方塊、飛行</option>' +
              '<option value="adventure">冒險模式 — 探索為主</option>' +
              '<option value="spectator">旁觀模式 — 穿牆飛行</option>' +
            '</select></label>' +
          '<label class="vx-field"><span>難度</span>' +
            '<select class="vx-input" id="vx-create-difficulty">' +
              '<option value="peaceful">和平 — 無敵對生物</option>' +
              '<option value="easy">簡單</option>' +
              '<option value="normal" selected>普通</option>' +
              '<option value="hard">困難 — 怪物更強</option>' +
            '</select></label>' +
          '<label class="vx-field vx-field-check">' +
            '<input type="checkbox" id="vx-create-bonus"> <span>獎勵箱（出生點附基礎物資，示意）</span></label>' +
          '<div class="vx-form-note">存檔位置：' +
            (fsAvailable()
              ? '/home/user/Voxelcraft/&lt;名稱&gt;.voxel.json（VFS）'
              : '瀏覽器儲存空間（VFS 不可用）') +
          '</div>' +
        '</div>' +
        '<div class="vx-menu-row vx-screen-actions">' +
          this.menuButton('create', '🌍 建立並開始', 'vx-btn-primary') +
          this.menuButton('back', '← 返回') +
        '</div>' +
      '</div>';
    var self = this;
    this.bindButtons(this.el.screen, {
      back: function () { self.showScreen('worlds'); },
      create: function () {
        var name = self.q('#vx-create-name').value.trim() || defaultName;
        var clash = loadWorldList().some(function (w) { return w.name === name; });
        if (clash) {
          self.toast('名稱已被使用', '請換一個世界名稱', '⚠️');
          return;
        }
        var meta = {
          name: name,
          seed: parseSeed(self.q('#vx-create-seed').value),
          mode: self.q('#vx-create-mode').value,
          difficulty: self.q('#vx-create-difficulty').value,
          bonusChest: !!self.q('#vx-create-bonus').checked,
          createdAt: Date.now(),
          lastPlayed: Date.now(),
          size: 0
        };
        self.stats.worldsCreated++;
        self.startWorld(meta, true);
      }
    });
    var nameInput = this.q('#vx-create-name');
    if (nameInput) {
      nameInput.focus();
      nameInput.select();
    }
  };

  Session.prototype.settingsFormHtml = function () {
    var self = this;
    var html = '<div class="vx-settings-grid">';
    SETTING_DEFS.forEach(function (def) {
      var value = self.settings[def.key];
      html += '<div class="vx-setting-row"><span class="vx-setting-label">' +
        escapeHtml(def.label) + '</span>';
      if (def.type === 'range') {
        html += '<input type="range" class="vx-range" data-setting="' + def.key +
          '" min="' + def.min + '" max="' + def.max + '" step="' + def.step +
          '" value="' + value + '">' +
          '<span class="vx-setting-value" data-setting-value="' + def.key + '">' +
          self.settingValueLabel(def, value) + '</span>';
      } else if (def.type === 'toggle') {
        html += '<button type="button" class="vx-btn vx-btn-small vx-toggle' +
          (value ? ' vx-toggle-on' : '') + '" data-setting-toggle="' + def.key + '">' +
          (value ? '開啟' : '關閉') + '</button>';
      } else if (def.type === 'select') {
        html += '<select class="vx-input vx-setting-select" data-setting="' + def.key + '">';
        def.options.forEach(function (opt) {
          html += '<option value="' + opt.value + '"' +
            (String(opt.value) === String(value) ? ' selected' : '') + '>' +
            escapeHtml(opt.label) + '</option>';
        });
        html += '</select>';
      }
      html += '</div>';
    });
    html += '</div>';
    html += '<h2 class="vx-section-title">⌨️ 按鍵綁定（點一下再按新按鍵）</h2>';
    html += '<div class="vx-keybind-grid">';
    Object.keys(DEFAULT_KEYBINDS).forEach(function (action) {
      html += '<div class="vx-keybind-row"><span>' +
        escapeHtml(KEYBIND_LABELS[action] || action) + '</span>' +
        '<button type="button" class="vx-btn vx-btn-small vx-keybind-btn" ' +
        'data-keybind="' + action + '">' +
        escapeHtml(self.keybindLabel(action)) + '</button></div>';
    });
    html += '</div>';
    return html;
  };

  Session.prototype.settingValueLabel = function (def, value) {
    if (def.key === 'volume' || def.key === 'musicVolume' || def.key === 'chatOpacity') {
      return Math.round(value * 100) + '%';
    }
    if (def.key === 'sensitivity' || def.key === 'guiScale') {
      return Number(value).toFixed(2) + '×';
    }
    return String(value);
  };

  Session.prototype.keybindLabel = function (action) {
    var code = (this.settings.keybinds && this.settings.keybinds[action]) ||
      DEFAULT_KEYBINDS[action];
    return code.replace(/^Key/, '').replace(/^Digit/, '')
      .replace('ShiftLeft', 'Shift').replace('ControlLeft', 'Ctrl')
      .replace('Space', '空白鍵').replace('Slash', '/');
  };

  Session.prototype.bindSettingsForm = function (container) {
    var self = this;
    this.qa('[data-setting]', container).forEach(function (input) {
      input.addEventListener('input', function () {
        var key = input.getAttribute('data-setting');
        var def = null;
        SETTING_DEFS.forEach(function (d) { if (d.key === key) def = d; });
        var value = Number(input.value);
        self.settings[key] = value;
        var label = self.q('[data-setting-value="' + key + '"]', container);
        if (label && def) label.textContent = self.settingValueLabel(def, value);
        self.applySettings();
      });
      input.addEventListener('change', function () {
        saveSettings(self.settings);
      });
    });
    this.qa('[data-setting-toggle]', container).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var key = btn.getAttribute('data-setting-toggle');
        self.settings[key] = !self.settings[key];
        btn.textContent = self.settings[key] ? '開啟' : '關閉';
        btn.classList.toggle('vx-toggle-on', !!self.settings[key]);
        self.applySettings();
        saveSettings(self.settings);
        self.audio.click();
      });
    });
    this.qa('[data-keybind]', container).forEach(function (btn) {
      btn.addEventListener('click', function () {
        self.rebinding = btn.getAttribute('data-keybind');
        btn.textContent = '請按新按鍵…（Esc 取消）';
        btn.classList.add('vx-keybind-waiting');
        btn.focus();
      });
      btn.addEventListener('keydown', function (ev) {
        if (!self.rebinding) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (ev.code !== 'Escape') {
          if (!self.settings.keybinds) self.settings.keybinds = {};
          self.settings.keybinds[self.rebinding] = ev.code;
          saveSettings(self.settings);
          self.toast('按鍵已更新',
            (KEYBIND_LABELS[self.rebinding] || self.rebinding) + ' → ' + ev.code, '⌨️');
        }
        self.rebinding = null;
        btn.classList.remove('vx-keybind-waiting');
        btn.textContent = self.keybindLabel(btn.getAttribute('data-keybind'));
      });
    });
  };

  Session.prototype.applySettings = function () {
    this.audio.setVolume(this.settings.volume);
    this.audio.setMusicVolume(this.settings.musicVolume);
    if (this.root) {
      this.root.style.setProperty('--vx-gui-scale', String(this.settings.guiScale || 1));
      this.root.style.setProperty('--vx-chat-opacity', String(this.settings.chatOpacity || 0.75));
    }
    if (this.el.touch && this.screen === 'game') {
      this.el.touch.classList.toggle('vx-hidden',
        !(this.touchMode || this.settings.touchControls));
    }
    if (this.el.minimapWrap) {
      this.el.minimapWrap.classList.toggle('vx-hidden', !this.settings.showMinimap);
    }
    var compass = this.q('.vx-compass');
    if (compass) compass.classList.toggle('vx-hidden', !this.settings.showCompass);
    if (this.renderer && typeof this.renderer.setOptions === 'function') {
      try {
        this.renderer.setOptions({
          renderDistance: this.settings.renderDistance,
          fov: this.settings.fov,
          fancyLeaves: this.settings.fancyLeaves,
          ao: this.settings.ao,
          particles: this.settings.particles,
          clouds: this.settings.clouds,
          smoothLighting: this.settings.smoothLighting
        });
      } catch (err) { /* ignore */ }
    }
  };

  Session.prototype.renderSettingsScreen = function () {
    this.el.screen.innerHTML =
      '<div class="vx-panel-screen vx-panel-wide">' +
        '<h1 class="vx-screen-title">⚙️ 設定</h1>' +
        '<div class="vx-scroll">' + this.settingsFormHtml() + '</div>' +
        '<div class="vx-menu-row vx-screen-actions">' +
          this.menuButton('reset', '↺ 恢復預設') +
          this.menuButton('back', '← 完成', 'vx-btn-primary') +
        '</div>' +
      '</div>';
    this.bindSettingsForm(this.el.screen);
    var self = this;
    this.bindButtons(this.el.screen, {
      back: function () {
        saveSettings(self.settings);
        self.showScreen(self.settingsReturn || 'title');
      },
      reset: function () {
        self.settings = deepClone(DEFAULT_SETTINGS);
        saveSettings(self.settings);
        self.applySettings();
        self.renderSettingsScreen();
        self.toast('設定已恢復預設', '', '⚙️');
      }
    });
  };

  Session.prototype.renderHelp = function () {
    var html = '<div class="vx-panel-screen vx-panel-wide">' +
      '<h1 class="vx-screen-title">❓ 玩法說明</h1><div class="vx-scroll">';
    HELP_SECTIONS.forEach(function (section) {
      html += '<h2 class="vx-section-title">' + escapeHtml(section.title) + '</h2>';
      html += '<table class="vx-help-table">';
      section.rows.forEach(function (row) {
        html += '<tr><td class="vx-help-key">' + escapeHtml(row[0]) +
          '</td><td>' + escapeHtml(row[1]) + '</td></tr>';
      });
      html += '</table>';
    });
    html += '<h2 class="vx-section-title">💬 指令</h2><table class="vx-help-table">';
    COMMAND_HELP.forEach(function (row) {
      html += '<tr><td class="vx-help-key">' + escapeHtml(row[0]) +
        '</td><td>' + escapeHtml(row[1]) + '</td></tr>';
    });
    html += '</table></div>' +
      '<div class="vx-menu-row vx-screen-actions">' +
      this.menuButton('back', '← 返回', 'vx-btn-primary') + '</div></div>';
    this.el.screen.innerHTML = html;
    var self = this;
    this.bindButtons(this.el.screen, {
      back: function () { self.showScreen('title'); }
    });
  };

  Session.prototype.renderCredits = function () {
    this.el.screen.innerHTML =
      '<div class="vx-panel-screen">' +
        '<h1 class="vx-screen-title">📜 製作人員</h1>' +
        '<div class="vx-scroll vx-credits">' +
          '<p><strong>Voxelcraft</strong> — WhiskyBoss Everything（站點 #1002）的方塊沙盒。</p>' +
          '<p>地形生成、方塊與物品、物理、合成與熔煉、紅石、生物 AI、' +
          '玩家系統、渲染器與本介面，皆為原創 JavaScript 實作，零外部相依。</p>' +
          '<p>音效與音樂由 WebAudio 即時合成；圖示由 Canvas 程式繪製。</p>' +
          '<p>部分系統（區域網路、附魔、終界等）為示意／模擬，畫面中皆有標示。</p>' +
          '<p class="vx-credits-dim">本作品為非官方同人性質沙盒，與任何商業遊戲無關。</p>' +
          '<p>感謝遊玩，祝挖到鑽石！💎</p>' +
        '</div>' +
        '<div class="vx-menu-row vx-screen-actions">' +
          this.menuButton('back', '← 返回', 'vx-btn-primary') +
        '</div>' +
      '</div>';
    var self = this;
    this.bindButtons(this.el.screen, {
      back: function () { self.showScreen('title'); }
    });
  };

  Session.prototype.renderLan = function () {
    var fakeServers = [
      { name: '小明的生存世界', players: '3/8', ping: '12 ms', mode: '生存' },
      { name: '紅石實驗室', players: '1/4', ping: '28 ms', mode: '創造' },
      { name: '台灣建築大賽（示意）', players: '7/20', ping: '45 ms', mode: '創造' }
    ];
    var rows = fakeServers.map(function (s) {
      return '<div class="vx-world-row"><div class="vx-world-icon">🌐</div>' +
        '<div class="vx-world-info"><div class="vx-world-name">' +
        escapeHtml(s.name) + '</div><div class="vx-world-meta">' +
        escapeHtml(s.mode) + ' · 玩家 ' + escapeHtml(s.players) +
        ' · 延遲 ' + escapeHtml(s.ping) + '（模擬）</div></div>' +
        '<button type="button" class="vx-btn vx-btn-small" data-lan-join="1">加入（示意）</button></div>';
    }).join('');
    this.el.screen.innerHTML =
      '<div class="vx-panel-screen">' +
        '<h1 class="vx-screen-title">🌐 區域網路</h1>' +
        '<div class="vx-notice">⚠️ 示意功能：Voxelcraft 目前為單機沙盒，' +
        '以下伺服器列表與玩家皆為模擬展示，不會真的連線。' +
        '加入後會進入單人世界，並偶爾出現模擬玩家聊天訊息（標示「模擬」）。</div>' +
        '<div class="vx-world-list">' + rows + '</div>' +
        '<div class="vx-menu-row vx-screen-actions">' +
          this.menuButton('singleplayer', '🌍 改玩單人遊戲', 'vx-btn-primary') +
          this.menuButton('back', '← 返回') +
        '</div>' +
      '</div>';
    var self = this;
    this.bindButtons(this.el.screen, {
      singleplayer: function () { self.showScreen('worlds'); },
      back: function () { self.showScreen('title'); }
    });
    this.qa('[data-lan-join]', this.el.screen).forEach(function (btn) {
      btn.addEventListener('click', function () {
        self.toast('示意模式', '以單人世界進入，聊天為模擬訊息', '🌐');
        var worlds = loadWorldList();
        if (worlds.length) {
          self.startWorld(worlds[0], false);
        } else {
          self.showScreen('create');
        }
        self.fakeChatTimer = 400;
      });
    });
  };

  Session.prototype.renderLoading = function (data) {
    data = data || {};
    var tip = LOADING_TIPS[Math.floor(Math.random() * LOADING_TIPS.length)];
    this.el.screen.innerHTML =
      '<div class="vx-loading-screen">' +
        '<div class="vx-logo vx-logo-small">VOXELCRAFT</div>' +
        '<div class="vx-loading-world">' + escapeHtml(data.name || '載入世界中…') + '</div>' +
        '<div class="vx-loading-track"><div class="vx-loading-fill" style="width:0%"></div></div>' +
        '<div class="vx-loading-status">準備中…</div>' +
        '<div class="vx-loading-tip">' + escapeHtml(tip) + '</div>' +
      '</div>';
  };

  Session.prototype.setLoadingProgress = function (frac, status) {
    var fill = this.q('.vx-loading-fill', this.el.screen);
    var label = this.q('.vx-loading-status', this.el.screen);
    if (fill) fill.style.width = Math.round(clamp(frac, 0, 1) * 100) + '%';
    if (label && status) label.textContent = status;
  };

  Session.prototype.renderDeath = function () {
    this.el.screen.innerHTML =
      '<div class="vx-death-screen">' +
        '<h1 class="vx-death-title">你死了！</h1>' +
        '<div class="vx-death-cause">' + escapeHtml(this.deathCause || '不明原因') + '</div>' +
        '<div class="vx-death-score">分數：<strong>' + formatNumber(this.score) + '</strong>' +
          '　·　存活 ' + escapeHtml(formatDuration(this.stats.playSeconds)) +
          '　·　挖掘 ' + formatNumber(this.stats.blocksMined) + ' 方塊</div>' +
        '<div class="vx-menu">' +
          this.menuButton('respawn', '↻ 重生', 'vx-btn-primary') +
          this.menuButton('title', '🏠 回到標題畫面') +
        '</div>' +
      '</div>';
    var self = this;
    this.bindButtons(this.el.screen, {
      respawn: function () { self.respawn(); },
      title: function () { self.exitToTitle(true); }
    });
  };

  Session.prototype.confirmDialog = function (title, body, confirmLabel, danger, onConfirm) {
    var self = this;
    this.openOverlayHtml(
      '<div class="vx-dialog">' +
        '<h2 class="vx-dialog-title">' + escapeHtml(title) + '</h2>' +
        '<p class="vx-dialog-body">' + escapeHtml(body) + '</p>' +
        '<div class="vx-menu-row">' +
          '<button type="button" class="vx-btn ' + (danger ? 'vx-btn-danger' : 'vx-btn-primary') +
            '" data-dialog="confirm">' + escapeHtml(confirmLabel || '確定') + '</button>' +
          '<button type="button" class="vx-btn" data-dialog="cancel">取消</button>' +
        '</div>' +
      '</div>', 'dialog');
    this.qa('[data-dialog]', this.el.overlay).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var which = btn.getAttribute('data-dialog');
        self.closeOverlay(true);
        if (which === 'confirm' && onConfirm) onConfirm();
      });
    });
  };

  Session.prototype.promptDialog = function (title, initial, onSubmit) {
    var self = this;
    this.openOverlayHtml(
      '<div class="vx-dialog">' +
        '<h2 class="vx-dialog-title">' + escapeHtml(title) + '</h2>' +
        '<input class="vx-input vx-dialog-input" type="text" maxlength="48" value="' +
          escapeHtml(initial || '') + '">' +
        '<div class="vx-menu-row">' +
          '<button type="button" class="vx-btn vx-btn-primary" data-dialog="confirm">確定</button>' +
          '<button type="button" class="vx-btn" data-dialog="cancel">取消</button>' +
        '</div>' +
      '</div>', 'dialog');
    var input = this.q('.vx-dialog-input', this.el.overlay);
    if (input) {
      input.focus();
      input.select();
      input.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          self.closeOverlay(true);
          if (onSubmit) onSubmit(input.value);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          self.closeOverlay(true);
        }
        ev.stopPropagation();
      });
    }
    this.qa('[data-dialog]', this.el.overlay).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var which = btn.getAttribute('data-dialog');
        var value = input ? input.value : '';
        self.closeOverlay(true);
        if (which === 'confirm' && onSubmit) onSubmit(value);
      });
    });
  };

/* ================================================================
11. Overlays, pause, stats, achievements, toasts, chat, HUD
================================================================ */

Session.prototype.openOverlayHtml = function (html, name) {
this.overlay = name || 'overlay';
this.el.overlay.innerHTML = html;
this.el.overlay.classList.remove('vx-hidden');
if (document.exitPointerLock && this.pointerLocked) {
try { document.exitPointerLock();} catch (err) { /* ignore */}
}
};

Session.prototype.closeOverlay = function (silent) {
var wasOpen =!!this.overlay;
this.overlay = null;
this.overlayData = null;
if (this.el.overlay) {
this.el.overlay.classList.add('vx-hidden');
this.el.overlay.innerHTML = '';
}
this.hideTooltip();
if (wasOpen &&!silent) {
/* Returning craft grid / cursor items to inventory is handled by
the specific close paths before calling this. */
}
};

Session.prototype.openPause = function () {
if (this.screen!== 'game') return;
this.saveGame('pause', true);
var self = this;
this.openOverlayHtml(
'<div class="vx-pause">' +
'<h1 class="vx-screen-title">⏸️ 遊戲選單</h1>' +
'<div class="vx-pause-world">' + escapeHtml(this.meta? this.meta.name: '') +
' · ' + escapeHtml(MODE_LABELS[this.mode()] || this.mode()) + '</div>' +
'<div class="vx-menu">' +
this.menuButton('resume', '▶ 回到遊戲', 'vx-btn-primary') +
'<div class="vx-menu-row">' +
this.menuButton('stats', '📊 統計') +
this.menuButton('achievements', '🏆 成就') +
'</div>' +
'<div class="vx-menu-row">' +
this.menuButton('settings', '⚙️ 設定') +
this.menuButton('help', '❓ 玩法說明') +
'</div>' +
this.menuButton('save', '💾 立即存檔') +
this.menuButton('title', '🏠 儲存並回到標題') +
'</div>' +
'</div>', 'pause');
this.bindButtons(this.el.overlay, {
resume: function () {
self.closeOverlay(true);
self.lockPointer();
},
stats: function () { self.renderStatsOverlay();},
achievements: function () { self.renderAchievementsOverlay();},
settings: function () { self.renderSettingsOverlay();},
help: function () { self.renderHelpOverlay();},
save: function () {
self.saveGame('manual');
self.toast('存檔完成', self.meta? self.meta.name: '', '💾');
},
title: function () { self.exitToTitle(true);}
});
};

Session.prototype.renderSettingsOverlay = function () {
var self = this;
this.openOverlayHtml(
'<div class="vx-panel-screen vx-panel-wide vx-overlay-panel">' +
'<h1 class="vx-screen-title">⚙️ 設定</h1>' +
'<div class="vx-scroll">' + this.settingsFormHtml() + '</div>' +
'<div class="vx-menu-row vx-screen-actions">' +
this.menuButton('back', '← 回到遊戲選單', 'vx-btn-primary') +
'</div>' +
'</div>', 'settings');
this.bindSettingsForm(this.el.overlay);
this.bindButtons(this.el.overlay, {
back: function () {
saveSettings(self.settings);
self.openPause();
}
});
};

Session.prototype.renderHelpOverlay = function () {
var html = '<div class="vx-panel-screen vx-panel-wide vx-overlay-panel">' +
'<h1 class="vx-screen-title">❓ 玩法說明</h1><div class="vx-scroll">';
HELP_SECTIONS.forEach(function (section) {
html += '<h2 class="vx-section-title">' + escapeHtml(section.title) + '</h2>';
html += '<table class="vx-help-table">';
section.rows.forEach(function (row) {
html += '<tr><td class="vx-help-key">' + escapeHtml(row[0]) +
'</td><td>' + escapeHtml(row[1]) + '</td></tr>';
});
html += '</table>';
});
html += '</div><div class="vx-menu-row vx-screen-actions">' +
this.menuButton('back', '← 回到遊戲選單', 'vx-btn-primary') + '</div></div>';
this.openOverlayHtml(html, 'help');
var self = this;
this.bindButtons(this.el.overlay, {
back: function () { self.openPause();}
});
};

Session.prototype.statsRows = function () {
var s = this.stats;
return [
['遊玩時間', formatDuration(s.playSeconds)],
['挖掘方塊', formatNumber(s.blocksMined)],
['放置方塊', formatNumber(s.blocksPlaced)],
['擊敗生物', formatNumber(s.mobsKilled)],
['死亡次數', formatNumber(s.deaths)],
['合成物品', formatNumber(s.itemsCrafted)],
['熔煉物品', formatNumber(s.itemsSmelted)],
['行走距離', formatNumber(Math.round(s.distanceWalked)) + ' 格'],
['跳躍次數', formatNumber(s.jumps)],
['造成傷害', formatNumber(Math.round(s.damageDealt))],
['受到傷害', formatNumber(Math.round(s.damageTaken))],
['吃掉食物', formatNumber(s.foodEaten)],
['獲得經驗', formatNumber(s.xpGained)],
['到達最高 Y', String(Math.round(s.maxY))],
['到達最低 Y', s.minY >= 999? '—': String(Math.round(s.minY))],
['離出生點最遠', formatNumber(Math.round(s.farthestFromSpawn)) + ' 格'],
['截圖張數', formatNumber(s.screenshots)],
['建立世界', formatNumber(s.worldsCreated)]
];
};

Session.prototype.statsHtml = function () {
var html = '<table class="vx-stats-table">';
this.statsRows().forEach(function (row) {
html += '<tr><td>' + escapeHtml(row[0]) + '</td><td class="vx-stats-value">' +
escapeHtml(row[1]) + '</td></tr>';
});
html += '</table>';
return html;
};

Session.prototype.renderStatsOverlay = function () {
this.openOverlayHtml(
'<div class="vx-panel-screen vx-overlay-panel">' +
'<h1 class="vx-screen-title">📊 統計</h1>' +
'<div class="vx-scroll">' + this.statsHtml() + '</div>' +
'<div class="vx-menu-row vx-screen-actions">' +
this.menuButton('back', '← 回到遊戲選單', 'vx-btn-primary') +
'</div></div>', 'stats');
var self = this;
this.bindButtons(this.el.overlay, {
back: function () { self.openPause();}
});
};

Session.prototype.renderStatsScreen = function () {
this.el.screen.innerHTML =
'<div class="vx-panel-screen">' +
'<h1 class="vx-screen-title">📊 統計</h1>' +
'<div class="vx-scroll">' + this.statsHtml() + '</div>' +
'<div class="vx-menu-row vx-screen-actions">' +
this.menuButton('back', '← 返回', 'vx-btn-primary') +
'</div></div>';
var self = this;
this.bindButtons(this.el.screen, {
back: function () { self.showScreen('title');}
});
};

Session.prototype.achievementsHtml = function () {
var self = this;
var unlocked = 0;
var html = '<div class="vx-achievement-grid">';
ACHIEVEMENT_DEFS.forEach(function (def) {
var got =!!self.achievements[def.id];
if (got) unlocked++;
html += '<div class="vx-achievement' + (got? ' vx-achievement-got': '') + '">' +
'<div class="vx-achievement-icon">' + def.icon + '</div>' +
'<div class="vx-achievement-text">' +
'<div class="vx-achievement-name">' + escapeHtml(def.name) + '</div>' +
'<div class="vx-achievement-desc">' + escapeHtml(def.desc) + '</div>' +
(got && self.achievements[def.id].at
? '<div class="vx-achievement-date">' +
escapeHtml(formatDateTime(self.achievements[def.id].at)) + '</div>'
: '') +
'</div>' +
'<div class="vx-achievement-state">' + (got? '✅': '🔒') + '</div>' +
'</div>';
});
html += '</div>';
return '<div class="vx-achievement-progress">已解鎖 ' + unlocked + ' / ' +
ACHIEVEMENT_DEFS.length + '</div>' + html;
};

Session.prototype.renderAchievementsOverlay = function () {
this.openOverlayHtml(
'<div class="vx-panel-screen vx-panel-wide vx-overlay-panel">' +
'<h1 class="vx-screen-title">🏆 成就</h1>' +
'<div class="vx-scroll">' + this.achievementsHtml() + '</div>' +
'<div class="vx-menu-row vx-screen-actions">' +
this.menuButton('back', '← 回到遊戲選單', 'vx-btn-primary') +
'</div></div>', 'achievements');
var self = this;
this.bindButtons(this.el.overlay, {
back: function () { self.openPause();}
});
};

Session.prototype.renderAchievementsScreen = function () {
var saved = storageGet('voxel:achievements', null);
if (isPlainObject(saved)) {
for (var k in saved) {
if (!this.achievements[k]) this.achievements[k] = saved[k];
}
}
this.el.screen.innerHTML =
'<div class="vx-panel-screen vx-panel-wide">' +
'<h1 class="vx-screen-title">🏆 成就</h1>' +
'<div class="vx-scroll">' + this.achievementsHtml() + '</div>' +
'<div class="vx-menu-row vx-screen-actions">' +
this.menuButton('back', '← 返回', 'vx-btn-primary') +
'</div></div>';
var self = this;
this.bindButtons(this.el.screen, {
back: function () { self.showScreen('title');}
});
};

Session.prototype.unlockAchievement = function (id) {
if (this.achievements[id]) return false;
var def = null;
ACHIEVEMENT_DEFS.forEach(function (d) { if (d.id === id) def = d;});
this.achievements[id] = { at: Date.now()};
var saved = storageGet('voxel:achievements', {});
if (!isPlainObject(saved)) saved = {};
saved[id] = this.achievements[id];
storageSet('voxel:achievements', saved);
if (def) {
this.toast('成就解鎖：' + def.name, def.desc, def.icon);
this.audio.achievement();
this.chatMessage('🏆 成就解鎖' + def.desc, 'achievement');
}
return true;
};

Session.prototype.checkLocalAchievements = function () {
var s = this.stats;
if (s.blocksMined >= 1) this.unlockAchievement('first_block');
if (s.blocksMined >= 500) this.unlockAchievement('miner');
if (s.blocksPlaced >= 500) this.unlockAchievement('builder');
if (s.mobsKilled >= 1) this.unlockAchievement('monster_hunter');
if (s.farthestFromSpawn >= 200) this.unlockAchievement('explorer');
if (s.minY < 16) this.unlockAchievement('deep');
if (s.maxY > 120) this.unlockAchievement('high');
if (s.playSeconds >= 1800) this.unlockAchievement('survivor');
var level = this.playerLevel();
if (level >= 10) this.unlockAchievement('level10');
if (hasApi('checkAchievements')) {
var res = callApi(V.checkAchievements, {
world: this.world, player: this.player, event: 'tick', stats: this.stats,
achievements: this.achievements, session: this
}, [this.world, this.player, this.stats]);
if (res.ok && Array.isArray(res.value)) {
var self = this;
res.value.forEach(function (id) {
if (typeof id === 'string') self.unlockAchievement(id);
else if (id && id.id) self.unlockAchievement(id.id);
});
}
}
};

Session.prototype.toast = function (title, body, icon) {
if (!this.el.toasts) return;
var toast = document.createElement('div');
toast.className = 'vx-toast';
toast.innerHTML =
'<div class="vx-toast-icon">' + escapeHtml(icon || 'ℹ️') + '</div>' +
'<div class="vx-toast-text">' +
'<div class="vx-toast-title">' + escapeHtml(title) + '</div>' +
(body? '<div class="vx-toast-body">' + escapeHtml(body) + '</div>': '') +
'</div>';
this.el.toasts.appendChild(toast);
while (this.el.toasts.children.length > 4) {
this.el.toasts.removeChild(this.el.toasts.firstChild);
}
var self = this;
this.later(function () {
toast.classList.add('vx-toast-out');
self.later(function () {
if (toast.parentNode) toast.parentNode.removeChild(toast);
}, 350);
}, 3600);
if (KOS.notify && /成就|存檔/.test(title)) {
try { KOS.notify(title, body || '', icon);} catch (err) { /* ignore */}
}
};

Session.prototype.chatMessage = function (text, kind) {
var entry = { text: String(text), kind: kind || 'system', at: Date.now()};
this.chatLog.push(entry);
if (this.chatLog.length > 80) this.chatLog.shift();
this.renderChatLog();
};

Session.prototype.renderChatLog = function () {
if (!this.el.chatLog) return;
var recent = this.chatLog.slice(-9);
var now = Date.now();
this.el.chatLog.innerHTML = recent.map(function (entry) {
var age = now - entry.at;
var faded = age > 9000 &&!this.chatOpen;
return '<div class="vx-chat-line vx-chat-' + entry.kind +
(faded? ' vx-chat-faded': '') + '">' + escapeHtml(entry.text) + '</div>';
}.bind(this)).join('');
};

Session.prototype.openChat = function (prefix) {
if (this.screen!== 'game' || this.overlay) return;
this.chatOpen = true;
this.el.chatWrap.classList.remove('vx-hidden');
this.el.chatInput.value = prefix || '';
this.chatHistIdx = -1;
this.renderChatLog();
if (document.exitPointerLock && this.pointerLocked) {
try { document.exitPointerLock();} catch (err) { /* ignore */}
}
var self = this;
this.later(function () {
self.el.chatInput.focus();
var v = self.el.chatInput.value;
self.el.chatInput.setSelectionRange(v.length, v.length);
}, 10);
};

Session.prototype.closeChat = function (send) {
var text = this.el.chatInput.value.trim();
this.chatOpen = false;
this.el.chatWrap.classList.add('vx-hidden');
this.el.chatInput.value = '';
this.el.chatInput.blur();
this.renderChatLog();
if (send && text) {
this.chatHistory.push(text);
if (this.chatHistory.length > 40) this.chatHistory.shift();
if (text.charAt(0) === '/') {
this.executeChatCommand(text);
} else {
this.chatMessage('<你> ' + text, 'player');
this.maybeFakeReply();
}
}
if (this.screen === 'game' &&!this.overlay) this.lockPointer();
};

Session.prototype.maybeFakeReply = function () {
if (Math.random() > 0.35) return;
var self = this;
this.later(function () {
if (self.screen!== 'game') return;
var who = FAKE_PLAYERS[Math.floor(Math.random() * FAKE_PLAYERS.length)];
var line = FAKE_CHAT_LINES[Math.floor(Math.random() * FAKE_CHAT_LINES.length)];
self.chatMessage('<' + who + '（模擬）> ' + line, 'fake');
}, 1800 + Math.random() * 3200);
};

Session.prototype.playerHealth = function () {
return numField(this.player, ['health', 'hp', 'life'], 20);
};

Session.prototype.playerMaxHealth = function () {
return numField(this.player, ['maxHealth', 'maxHp'], 20);
};

Session.prototype.playerHunger = function () {
return numField(this.player, ['hunger', 'food', 'foodLevel'], 20);
};

Session.prototype.playerLevel = function () {
return Math.floor(numField(this.player, ['xpLevel', 'level', 'expLevel'], 0));
};

Session.prototype.playerXpProgress = function () {
var p = this.player;
if (!p) return 0;
if (p.xpProgress!= null) return clamp(p.xpProgress, 0, 1);
var level = this.playerLevel();
var total = numField(p, ['xp', 'experience', 'exp'], 0);
var base = xpTotalForLevel(level);
var need = xpForLevel(level);
if (total >= base && total <= base + need * 2) {
return clamp((total - base) / need, 0, 1);
}
return clamp(total / need, 0, 1);
};

Session.prototype.armorPoints = function () {
var total = 0;
var self = this;
this.armor.forEach(function (stack) {
if (!stack) return;
var def = self.defOf(stackId(stack));
if (def && def.armor) total += def.armor;
});
return total;
};

Session.prototype.updateHud = function (force) {
if (this.screen!== 'game' ||!this.player) return;
var now = nowMs();
if (!force && now - this.lastHudUpdate < 90) return;
this.lastHudUpdate = now;
var creative = this.isCreative() || this.isSpectator();
var health = this.playerHealth();
var maxHealth = this.playerMaxHealth();
var absorption = numField(this.player, ['absorption', 'absorptionHearts'], 0);
var poisoned =!!(this.player.poisoned || this.player.poison ||
(this.player.effects && this.player.effects.poison));
var heartsHtml = '';
if (!creative) {
var totalHearts = Math.ceil(maxHealth / 2);
for (var i = 0; i < totalHearts; i++) {
var hp = health - i * 2;
var cls = hp >= 2? 'vx-heart-full': hp >= 1? 'vx-heart-half': 'vx-heart-empty';
if (poisoned && hp > 0) cls += ' vx-heart-poison';
heartsHtml += '<span class="vx-heart ' + cls + '">♥</span>';
}
var absHearts = Math.ceil(absorption / 2);
for (var a = 0; a < absHearts; a++) {
heartsHtml += '<span class="vx-heart vx-heart-absorb">♥</span>';
}
}
this.el.hearts.innerHTML = heartsHtml;
this.el.hearts.classList.toggle('vx-low-health',
!creative && health <= 6 && health > 0);
var hunger = this.playerHunger();
var hungerHtml = '';
if (!creative) {
for (var hgi = 9; hgi >= 0; hgi--) {
var hv = hunger - hgi * 2;
var hcls = hv >= 2? 'vx-food-full': hv >= 1? 'vx-food-half': 'vx-food-empty';
hungerHtml += '<span class="vx-food ' + hcls + '">🍗</span>';
}
}
this.el.hunger.innerHTML = hungerHtml;
var armorPts = this.armorPoints();
var armorHtml = '';
if (!creative && armorPts > 0) {
for (var ai = 0; ai < Math.ceil(armorPts / 2); ai++) {
var av = armorPts - ai * 2;
armorHtml += '<span class="vx-armor-icon' +
(av >= 2? '': ' vx-armor-half') + '">🛡️</span>';
}
}
this.el.armorRow.innerHTML = armorHtml;
var air = numField(this.player, ['air', 'oxygen', 'breath'], 300);
var underwater = this.isHeadUnderwater();
var airHtml = '';
if (!creative && (underwater || air < 300)) {
var bubbles = clampInt(Math.ceil(air / 30), 0, 10);
for (var bi = 0; bi < 10; bi++) {
airHtml += '<span class="vx-bubble' +
(bi < bubbles? '': ' vx-bubble-empty') + '">🫧</span>';
}
}
this.el.air.innerHTML = airHtml;
this.el.underwater.classList.toggle('vx-underwater-on', underwater);
var level = this.playerLevel();
this.el.xpFill.style.width = Math.round(this.playerXpProgress() * 100) + '%';
this.el.xpLevel.textContent = level > 0? String(level): '';
if (now < this.selectedNameUntil) {
var held = this.heldStack();
this.el.selectedName.textContent = held? this.nameOf(stackId(held)): '';
this.el.selectedName.style.opacity = '1';
} else {
this.el.selectedName.style.opacity = '0';
}
if (this.boss) {
this.el.bossbar.classList.remove('vx-hidden');
this.el.bossName.textContent = this.boss.name || 'Boss（示意）';
var frac = this.boss.max > 0? clamp(this.boss.health / this.boss.max, 0, 1): 0;
this.el.bossFill.style.width = Math.round(frac * 100) + '%';
} else {
this.el.bossbar.classList.add('vx-hidden');
}
this.el.damageFlash.style.opacity = now < this.damageFlashUntil? '1': '0';
var yaw = playerYaw(this.player);
var stripWidth = 8 * 64;
var yawDeg = compassDeg(this.player); var offset = -(((yawDeg % 360) + 360) % 360) / 360 * stripWidth - stripWidth;
this.el.compassStrip.style.transform = 'translateX(' + offset + 'px)';
var info = this.timeInfo();
var weather = worldWeather(this.world);
this.el.timeWeather.textContent =
(info.isDay? '☀️': '🌙') + ' ' + formatClock(info.hours) + ' · ' +
(WEATHER_LABELS[weather] || weather) +
(this.isFlying() ? ' · 🪽 飛行' : '');
if (this.showDebug) this.updateDebug();
this.renderChatLog();
};

Session.prototype.isHeadUnderwater = function () {
if (!this.world ||!this.player) return false;
var eye = eyePos(this.player);
var id = worldGetBlock(this.world, eye.x, eye.y, eye.z);
return this.blockName(id) === 'water';
};

Session.prototype.timeInfo = function () {
if (hasApi('timeInfo')) {
var res = callApi(V.timeInfo, {
world: this.world, time: worldTime(this.world), session: this
}, [this.world]);
if (res.ok && isPlainObject(res.value)) {
var v = res.value;
var hours = v.clockString ? (Number(v.clockString.split(':')[0]) + Number(v.clockString.split(':')[1] || 0) / 60) : v.hours != null ? v.hours
: v.hour!= null? v.hour
: (worldTime(this.world) * 24 + 6) % 24;
return {
hours: hours,
isDay: v.isDay!= null?!!v.isDay: (hours >= 6 && hours < 18),
phase: v.phase || ''
};
}
}
var t = worldTime(this.world);
var hours2 = (t * 24 + 6) % 24;
return { hours: hours2, isDay: hours2 >= 6 && hours2 < 18, phase: ''};
};

Session.prototype.updateDebug = function () {
if (!this.player ||!this.world) return;
var pos = playerPos(this.player);
var yaw = playerYaw(this.player);
var pitch = playerPitch(this.player);
var chunkX = Math.floor(pos.x / 16);
var chunkZ = Math.floor(pos.z / 16);
var biome = biomeAt(this.world, Math.floor(pos.x), Math.floor(pos.z));
var light = lightAt(this.world, Math.floor(pos.x), Math.floor(pos.y + 1), Math.floor(pos.z));
var entities = this.entityCount();
var target = this.currentTarget();
var lines = [
'Voxelcraft 除錯資訊 (F3)',
'FPS: ' + this.fps + '　Tick: ' + this.tickCount,
'XYZ: ' + pos.x.toFixed(2) + ' / ' + pos.y.toFixed(2) + ' / ' + pos.z.toFixed(2),
'區塊: ' + chunkX + ', ' + chunkZ +
'（區塊內 ' + ((Math.floor(pos.x) % 16 + 16) % 16) + ', ' +
((Math.floor(pos.z) % 16 + 16) % 16) + '）',
'朝向: ' + facingName(compassDeg(this.player)) + ' (' + facingCode(compassDeg(this.player)) + ') yaw ' + (yaw * 180 / Math.PI).toFixed(1) + ' pitch ' + (pitch * 180 / Math.PI).toFixed(1),
'生態域: ' + (BIOME_LABELS[biome] || biome) + '　光照: ' + light,
'實體: ' + entities + '　已載入區塊: ' + Object.keys(this.loadedChunks).length,
'種子: ' + worldSeed(this.world, this.meta) + '　模式: ' +
(MODE_LABELS[this.mode()] || this.mode()),
'時間: ' + formatClock(this.timeInfo().hours) + '　天氣: ' +
(WEATHER_LABELS[worldWeather(this.world)] || worldWeather(this.world)),
'渲染距離: ' + this.settings.renderDistance + '　FOV: ' + this.settings.fov,
target
? '目標方塊: ' + this.nameOf(target.id) + ' @ ' +
target.x + ',' + target.y + ',' + target.z
: '目標方塊: —'
];
this.el.debug.textContent = lines.join('\n');
};

Session.prototype.entityCount = function () {
var n = this.itemEntities.length + this.xpOrbs.length +
this.projectiles.length + this.fallingBlocks.length + this.tntList.length;
if (this.world) {
n += this.allMobs().length;
/* entities already counted via allMobs */
}
return n;
};

Session.prototype.updateMinimap = function (force) {
if (!this.settings.showMinimap ||!this.world ||!this.player) return;
var now = nowMs();
if (!force && now - this.lastMinimapUpdate < 240) return;
this.lastMinimapUpdate = now;
var canvas = this.el.minimap;
var size = this.minimapExpanded? 264: 132;
if (canvas.width!== size) {
canvas.width = size;
canvas.height = size;
}
var pos = playerPos(this.player);
var range = this.minimapExpanded? 96: 48;
var handled = false;
if (hasApi('renderMinimap')) {
var res = callApi(V.renderMinimap, {
canvas: canvas, canvasOrCtx: canvas, ctx: canvas.getContext && canvas.getContext('2d'), opts: { range: range, size: size },
world: this.world, player: this.player, x: pos.x, z: pos.z,
range: range, radius: range, size: size, session: this
}, [canvas, this.world, this.player, range]);
handled = res.ok;
}
if (!handled) this.drawFallbackMinimap(canvas, pos, range);
var biome = biomeAt(this.world, Math.floor(pos.x), Math.floor(pos.z));
this.el.minimapLabel.textContent =
Math.floor(pos.x) + ', ' + Math.floor(pos.z) + ' · ' +
(BIOME_LABELS[biome] || biome) + ' · ' + facingName(compassDeg(this.player));
};

Session.prototype.drawFallbackMinimap = function (canvas, pos, range) {
var ctx = null;
try { ctx = canvas.getContext('2d');} catch (err) { return;}
if (!ctx) return;
var size = canvas.width;
var cell = size / (range * 2);
var step = Math.max(1, Math.floor(range / 44));
ctx.fillStyle = '#1c2a1c';
ctx.fillRect(0, 0, size, size);
for (var dz = -range; dz < range; dz += step) {
for (var dx = -range; dx < range; dx += step) {
var wx = Math.floor(pos.x + dx);
var wz = Math.floor(pos.z + dz);
var top = surfaceHeight(this.world, wx, wz);
var id = worldGetBlock(this.world, wx, top, wz);
var def = this.defOf(id);
var shade = clamp(0.55 + (top - 60) * 0.012, 0.35, 1.15);
ctx.fillStyle = shadeColor((def && def.color) || '#6abe30', shade);
ctx.fillRect((dx + range) * cell, (dz + range) * cell,
cell * step + 1, cell * step + 1);
}
}
/* Mobs as dots */
if (this.world) { var self = this; this.allMobs().forEach(function (mob) {
var mp = playerPos(mob);
var mx = (mp.x - pos.x + range) * cell;
var mz = (mp.z - pos.z + range) * cell;
if (mx < 0 || mz < 0 || mx > size || mz > size) return;
ctx.fillStyle = mob.hostile? '#e03a2a': '#f2d24b';
ctx.beginPath();
ctx.arc(mx, mz, 2.6, 0, Math.PI * 2);
ctx.fill();
void self;
});
}
/* Player arrow */
var yawRad = compassDeg(this.player) * Math.PI / 180 + Math.PI;
ctx.save();
ctx.translate(size / 2, size / 2);
ctx.rotate(yawRad);
ctx.fillStyle = '#ffffff';
ctx.strokeStyle = 'rgba(0,0,0,0.6)';
ctx.beginPath();
ctx.moveTo(0, 7);
ctx.lineTo(-5, -6);
ctx.lineTo(0, -3);
ctx.lineTo(5, -6);
ctx.closePath();
ctx.fill();
ctx.stroke();
ctx.restore();
ctx.strokeStyle = 'rgba(255,255,255,0.35)';
ctx.strokeRect(0.5, 0.5, size - 1, size - 1);
ctx.fillStyle = '#ffffff';
ctx.font = 'bold 11px sans-serif';
ctx.fillText('N', size / 2 - 4, 13);
};

  /* ================================================================
     12. Inventory screens: player / crafting / furnace / chest /
         creative palette / recipe book / tooltips / slot semantics
     ================================================================ */

  Session.prototype.containerSlots = function (name) {
    if (name === 'inv') return this.inv;
    if (name === 'armor') return this.armor;
    if (name === 'craft') return this.craftGrid;
    if (name === 'chest') return this.chestSlots;
    if (name === 'offhand') {
      if (!this._offhandArr) this._offhandArr = [null];
      this._offhandArr[0] = this.offhand;
      return this._offhandArr;
    }
    if (name === 'furnace') {
      if (!this.furnace) return [null, null, null];
      if (!this._furnaceArr) this._furnaceArr = [null, null, null];
      this._furnaceArr[0] = this.furnace.input || null;
      this._furnaceArr[1] = this.furnace.fuel || null;
      this._furnaceArr[2] = this.furnace.output || null;
      return this._furnaceArr;
    }
    return null;
  };

  Session.prototype.syncContainerBack = function (name) {
    if (name === 'offhand' && this._offhandArr) {
      this.offhand = this._offhandArr[0];
    }
    if (name === 'furnace' && this.furnace && this._furnaceArr) {
      this.furnace.input = this._furnaceArr[0];
      this.furnace.fuel = this._furnaceArr[1];
      this.furnace.output = this._furnaceArr[2];
    }
    if (name === 'chest') this.persistChest();
    if (name === 'craft') this.updateCraftResult();
  };

  Session.prototype.slotDiv = function (container, index, stack, cls, ghost) {
    return '<div class="vx-slot ' + (cls || '') + '" data-container="' + container +
      '" data-index="' + index + '" data-item-id="' +
      (stack ? escapeHtml(String(stackId(stack))) : '') + '">' +
      this.slotInnerHtml(stack, { ghost: ghost }) + '</div>';
  };

  Session.prototype.invGridHtml = function () {
    var html = '<div class="vx-inv-main">';
    var i;
    for (i = 9; i < 36; i++) html += this.slotDiv('inv', i, this.inv[i]);
    html += '</div><div class="vx-inv-hotbar">';
    for (i = 0; i < 9; i++) {
      html += this.slotDiv('inv', i, this.inv[i],
        i === this.selected ? 'vx-slot-selected' : '');
    }
    html += '</div>';
    return html;
  };

  Session.prototype.craftAreaHtml = function (size) {
    var html = '<div class="vx-craft-area">' +
      '<div class="vx-craft-grid vx-craft-' + size + '">';
    for (var i = 0; i < size * size; i++) {
      html += this.slotDiv('craft', i, this.craftGrid[i]);
    }
    html += '</div><div class="vx-craft-arrow">➜</div>' +
      '<div class="vx-slot vx-result-slot" data-container="result" data-index="0" ' +
      'data-item-id="' + (this.craftResult ? escapeHtml(String(stackId(this.craftResult))) : '') + '">' +
      this.slotInnerHtml(this.craftResult) + '</div></div>';
    return html;
  };

  Session.prototype.recipeBookHtml = function () {
    if (!this.recipeBookOpen) return '';
    var query = this.recipeSearch.trim();
    var self = this;
    var entries = this.allRecipes().filter(function (recipe) {
      if (!query) return true;
      return recipe.name.indexOf(query) !== -1 ||
        String(recipe.result).indexOf(query) !== -1;
    });
    var html = '<div class="vx-recipe-book">' +
      '<div class="vx-recipe-head"><span>📖 合成表</span>' +
      '<input class="vx-input vx-recipe-search" type="text" placeholder="搜尋配方…" value="' +
        escapeHtml(this.recipeSearch) + '"></div>' +
      '<div class="vx-recipe-list">';
    if (!entries.length) html += '<div class="vx-empty">找不到配方</div>';
    entries.forEach(function (recipe, idx) {
      var can = self.canAffordRecipe(recipe);
      html += '<button type="button" class="vx-recipe-entry' +
        (can ? '' : ' vx-recipe-cant') + '" data-recipe="' + idx + '" ' +
        'data-recipe-name="' + escapeHtml(recipe.name) + '">' +
        '<span class="vx-slot vx-recipe-icon" data-item-id="' +
          escapeHtml(String(recipe.result)) + '">' +
          self.slotInnerHtml(makeStack(recipe.result, recipe.count || 1)) + '</span>' +
        '<span class="vx-recipe-name">' + escapeHtml(recipe.name) +
          (recipe.count > 1 ? ' ×' + recipe.count : '') + '</span>' +
        '<span class="vx-recipe-ingredients">' +
          escapeHtml(self.recipeIngredientText(recipe)) + '</span>' +
      '</button>';
    });
    html += '</div><div class="vx-recipe-note">點配方自動填入材料（需在物品欄內）</div></div>';
    return html;
  };

  Session.prototype.allRecipes = function () {
    var recipes = FALLBACK_RECIPES.slice();
    var extra = V.RECIPES || V.recipes;
    if (Array.isArray(extra)) {
      extra.forEach(function (r) {
        if (!r || !r.pattern || !r.key) return;
        var result = r.result && typeof r.result === 'object'
          ? stackId(r.result) : r.result;
        if (result == null) return;
        var exists = recipes.some(function (x) {
          return String(x.result) === String(result) && x.name === r.name;
        });
        if (!exists) {
          recipes.push({
            name: r.name || String(result),
            pattern: r.pattern,
            key: r.key,
            result: result,
            count: r.count || (r.result && r.result.count) || 1
          });
        }
      });
    }
    return recipes;
  };

  Session.prototype.recipeIngredientText = function (recipe) {
    var counts = recipeIngredients(recipe);
    var self = this;
    return Object.keys(counts).map(function (id) {
      return self.nameOf(id) + '×' + counts[id];
    }).join('、');
  };

  Session.prototype.countInInventory = function (id) {
    var total = 0;
    this.inv.forEach(function (stack) {
      if (stack && String(stackId(stack)) === String(id)) total += stackCount(stack);
    });
    this.craftGrid.forEach(function (stack) {
      if (stack && String(stackId(stack)) === String(id)) total += stackCount(stack);
    });
    return total;
  };

  Session.prototype.canAffordRecipe = function (recipe) {
    if (this.isCreative()) return true;
    var counts = recipeIngredients(recipe);
    var self = this;
    return Object.keys(counts).every(function (id) {
      return self.countInInventory(id) >= counts[id];
    });
  };

  Session.prototype.openInventory = function (kind, data) {
    data = data || {};
    this.overlayData = data;
    if (kind === 'craft') {
      this.craftSize = 3;
    } else if (kind === 'inventory' || kind === 'creative') {
      this.craftSize = 2;
    }
    if (kind === 'furnace') {
      this.furnacePos = data.pos || null;
      this.furnace = this.getFurnaceAt(data.pos);
    }
    if (kind === 'chest') {
      this.chestPos = data.pos || null;
      this.chestSlots = this.getChestAt(data.pos);
      this.audio.chest(true);
    }
    this.updateCraftResult();
    this.renderInventory(kind);
  };

  Session.prototype.inventoryTitle = function (kind) {
    return {
      inventory: '🎒 物品欄',
      craft: '🛠️ 工作台',
      furnace: '🔥 熔爐',
      chest: '📦 箱子',
      creative: '✨ 創造模式物品'
    }[kind] || '🎒 物品欄';
  };

  Session.prototype.renderInventory = function (kind) {
    kind = kind || this.overlay || 'inventory';
    var html = '<div class="vx-inventory vx-inventory-' + kind + '">' +
      '<div class="vx-inv-head"><span>' + this.inventoryTitle(kind) + '</span>' +
      '<span class="vx-inv-head-actions">';
    if (kind === 'inventory' || kind === 'craft') {
      html += '<button type="button" class="vx-btn vx-btn-small" data-inv-action="recipes">' +
        (this.recipeBookOpen ? '📕 關閉合成表' : '📖 合成表') + '</button>';
    }
    html += '<button type="button" class="vx-btn vx-btn-small" data-inv-action="close">✕</button>' +
      '</span></div>';
    html += '<div class="vx-inv-body">';
    if (kind === 'creative') {
      html += this.creativePaletteHtml();
    } else if (kind === 'furnace') {
      html += this.furnaceHtml();
    } else if (kind === 'chest') {
      html += '<div class="vx-chest-grid">';
      for (var ci = 0; ci < 27; ci++) {
        html += this.slotDiv('chest', ci, this.chestSlots ? this.chestSlots[ci] : null);
      }
      html += '</div>';
    } else if (kind === 'craft') {
      html += '<div class="vx-craft-wrap">' + this.craftAreaHtml(3) + '</div>';
    } else {
      var armorGhosts = ['盔', '甲', '腿', '靴'];
      html += '<div class="vx-player-area"><div class="vx-armor-column">';
      for (var ai = 0; ai < 4; ai++) {
        html += this.slotDiv('armor', ai, this.armor[ai], '', armorGhosts[ai]);
      }
      html += '</div><div class="vx-player-preview">' +
        '<div class="vx-player-avatar">🧍</div>' +
        '<div class="vx-player-name">你 · ' +
          escapeHtml(MODE_LABELS[this.mode()] || this.mode()) + '</div>' +
        '<div class="vx-player-stats">❤️ ' + Math.ceil(this.playerHealth()) +
          '　🍗 ' + Math.ceil(this.playerHunger()) +
          '　⭐ Lv.' + this.playerLevel() + '</div>' +
        this.slotDiv('offhand', 0, this.offhand, 'vx-offhand-inv', '副') +
        '</div>' + this.craftAreaHtml(2) + '</div>';
    }
    html += this.recipeBookHtml();
    html += '</div>';
    html += '<div class="vx-inv-player">' + this.invGridHtml() + '</div>';
    html += '<div class="vx-inv-hint">左鍵拿放整組 · 右鍵拿一半/放一個 · ' +
      'Shift+左鍵快速移動 · 數字鍵與快捷欄交換 · 點空白處丟棄 · E/Esc 關閉</div>';
    html += '</div>';
    this.openOverlayHtml(html, kind);
    this.paintSlotIcons(this.el.overlay);
    this.bindInventoryEvents(kind);
  };

  Session.prototype.furnaceHtml = function () {
    var f = this.furnace || {};
    var burnFrac = f.burnTotal > 0 ? clamp((f.burnTime || 0) / f.burnTotal, 0, 1) : 0;
    var cookFrac = f.cookTotal > 0 ? clamp((f.cookTime || 0) / f.cookTotal, 0, 1)
      : clamp((f.cookProgress || 0), 0, 1);
    return '<div class="vx-furnace-area">' +
      '<div class="vx-furnace-col">' +
        this.slotDiv('furnace', 0, f.input || null, '', '料') +
        '<div class="vx-furnace-flame"><div class="vx-furnace-flame-fill" style="height:' +
          Math.round(burnFrac * 100) + '%"></div><span>🔥</span></div>' +
        this.slotDiv('furnace', 1, f.fuel || null, '', '燃') +
      '</div>' +
      '<div class="vx-furnace-arrow"><div class="vx-furnace-arrow-fill" style="width:' +
        Math.round(cookFrac * 100) + '%"></div><span>➜</span></div>' +
      '<div class="vx-furnace-out">' +
        this.slotDiv('furnace', 2, f.output || null, 'vx-result-slot') +
        '<div class="vx-furnace-status">' +
          (f.burnTime > 0 ? '燃燒中…' : '放入燃料與原料') + '</div>' +
      '</div>' +
    '</div>';
  };

  Session.prototype.creativePaletteHtml = function () {
    var tabs = [
      ['blocks', '🧱 方塊'],
      ['tools', '⛏️ 工具'],
      ['food', '🍗 食物'],
      ['redstone', '🔴 紅石'],
      ['misc', '✨ 雜項']
    ];
    var self = this;
    var html = '<div class="vx-creative-tabs">';
    tabs.forEach(function (tab) {
      html += '<button type="button" class="vx-btn vx-btn-small vx-creative-tab' +
        (self.creativeTab === tab[0] ? ' vx-tab-active' : '') +
        '" data-creative-tab="' + tab[0] + '">' + tab[1] + '</button>';
    });
    html += '<input class="vx-input vx-creative-search" type="text" ' +
      'placeholder="搜尋物品…" value="' + escapeHtml(this.creativeSearch) + '"></div>';
    var query = this.creativeSearch.trim().toLowerCase();
    var entries = Object.keys(this.catalog.all).map(function (k) {
      return self.catalog.all[k];
    }).filter(function (def, idx, arr) {
      if (arr.indexOf(def) !== idx) return false;
      if (String(def.id) === 'air') return false;
      if (query) {
        return def.name.toLowerCase().indexOf(query) !== -1 ||
          String(def.id).toLowerCase().indexOf(query) !== -1;
      }
      return (def.category || guessCategory(def)) === self.creativeTab;
    });
    entries.sort(function (a, b) {
      return String(a.name).localeCompare(String(b.name), 'zh-Hant');
    });
    html += '<div class="vx-creative-grid">';
    if (!entries.length) html += '<div class="vx-empty">沒有符合的物品</div>';
    entries.forEach(function (def) {
      html += '<div class="vx-slot vx-creative-slot" data-creative-id="' +
        escapeHtml(String(def.id)) + '" data-item-id="' + escapeHtml(String(def.id)) + '">' +
        self.slotInnerHtml(makeStack(def.id, 1)) + '</div>';
    });
    html += '</div>';
    html += '<div class="vx-inv-hint">左鍵拿一組 · 右鍵拿一個 · Shift+左鍵直接放入物品欄</div>';
    return html;
  };

  Session.prototype.bindInventoryEvents = function (kind) {
    var self = this;
    this.qa('.vx-slot[data-container]', this.el.overlay).forEach(function (slotEl) {
      slotEl.addEventListener('mousedown', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        self.audio.ensure();
        var container = slotEl.getAttribute('data-container');
        var index = Number(slotEl.getAttribute('data-index'));
        self.clickSlot(container, index, ev.button, ev.shiftKey);
      });
      slotEl.addEventListener('mouseenter', function (ev) {
        self.hoveredSlot = {
          container: slotEl.getAttribute('data-container'),
          index: Number(slotEl.getAttribute('data-index'))
        };
        var stack = self.slotStackAt(self.hoveredSlot.container, self.hoveredSlot.index);
        if (stack && !self.cursorStack) self.showTooltip(stack, ev);
      });
      slotEl.addEventListener('mousemove', function (ev) {
        self.moveTooltip(ev);
      });
      slotEl.addEventListener('mouseleave', function () {
        self.hoveredSlot = null;
        self.hideTooltip();
      });
      slotEl.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
    });
    this.qa('.vx-creative-slot', this.el.overlay).forEach(function (slotEl) {
      slotEl.addEventListener('mousedown', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        var id = slotEl.getAttribute('data-creative-id');
        self.creativePick(id, ev.button, ev.shiftKey);
      });
      slotEl.addEventListener('mouseenter', function (ev) {
        if (!self.cursorStack) self.showTooltip(makeStack(slotEl.getAttribute('data-creative-id'), 1), ev);
      });
      slotEl.addEventListener('mousemove', function (ev) { self.moveTooltip(ev); });
      slotEl.addEventListener('mouseleave', function () { self.hideTooltip(); });
      slotEl.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
    });
    this.qa('[data-creative-tab]', this.el.overlay).forEach(function (btn) {
      btn.addEventListener('click', function () {
        self.creativeTab = btn.getAttribute('data-creative-tab');
        self.creativeSearch = '';
        self.renderInventory('creative');
      });
    });
    var search = this.q('.vx-creative-search', this.el.overlay);
    if (search) {
      search.addEventListener('input', function () {
        self.creativeSearch = search.value;
        var pos = search.selectionStart;
        self.renderInventory('creative');
        var next = self.q('.vx-creative-search', self.el.overlay);
        if (next) {
          next.focus();
          try { next.setSelectionRange(pos, pos); } catch (err) { /* ignore */ }
        }
      });
      search.addEventListener('keydown', function (ev) { ev.stopPropagation(); });
    }
    var recipeSearch = this.q('.vx-recipe-search', this.el.overlay);
    if (recipeSearch) {
      recipeSearch.addEventListener('input', function () {
        self.recipeSearch = recipeSearch.value;
        var pos = recipeSearch.selectionStart;
        self.renderInventory(kind);
        var next = self.q('.vx-recipe-search', self.el.overlay);
        if (next) {
          next.focus();
          try { next.setSelectionRange(pos, pos); } catch (err) { /* ignore */ }
        }
      });
      recipeSearch.addEventListener('keydown', function (ev) { ev.stopPropagation(); });
    }
    this.qa('[data-recipe]', this.el.overlay).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var recipe = self.allRecipes().filter(function (r) {
          var query = self.recipeSearch.trim();
          if (!query) return true;
          return r.name.indexOf(query) !== -1 ||
            String(r.result).indexOf(query) !== -1;
        })[Number(btn.getAttribute('data-recipe'))];
        if (recipe) self.autofillRecipe(recipe, kind);
      });
    });
    this.qa('[data-inv-action]', this.el.overlay).forEach(function (btn) {
      btn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var action = btn.getAttribute('data-inv-action');
        if (action === 'close') self.closeInventory();
        if (action === 'recipes') {
          self.recipeBookOpen = !self.recipeBookOpen;
          self.renderInventory(kind);
        }
      });
    });
    var panel = this.q('.vx-inventory', this.el.overlay);
    if (panel) {
      panel.addEventListener('mousedown', function (ev) {
        if (ev.target === panel && self.cursorStack) {
          self.dropCursorStack(ev.button === 2);
          self.refreshInventoryUi();
        }
      });
    }
    this.el.overlay.addEventListener('mousedown', function (ev) {
      if (ev.target === self.el.overlay && self.cursorStack) {
        self.dropCursorStack(ev.button === 2);
        self.refreshInventoryUi();
      }
    });
  };

  Session.prototype.slotStackAt = function (container, index) {
    if (container === 'result') return this.craftResult;
    var slots = this.containerSlots(container);
    return slots ? slots[index] : null;
  };

  Session.prototype.refreshInventoryUi = function () {
    if (!this.overlay) return;
    var kind = this.overlay;
    if (['inventory', 'craft', 'furnace', 'chest', 'creative'].indexOf(kind) !== -1) {
      this.renderInventory(kind);
    }
    this.renderHotbar();
    this.renderCursorStack();
  };

  Session.prototype.renderCursorStack = function () {
    if (!this.cursorStack) {
      this.el.cursorStack.classList.add('vx-hidden');
      this.el.cursorStack.innerHTML = '';
      return;
    }
    this.el.cursorStack.classList.remove('vx-hidden');
    this.el.cursorStack.setAttribute('data-item-id', String(stackId(this.cursorStack)));
    this.el.cursorStack.innerHTML =
      '<div class="vx-slot vx-cursor-slot" data-item-id="' +
      escapeHtml(String(stackId(this.cursorStack))) + '">' +
      this.slotInnerHtml(this.cursorStack) + '</div>';
    this.paintSlotIcons(this.el.cursorStack);
  };

  Session.prototype.showTooltip = function (stack, ev) {
    if (!stack) return;
    this.el.tooltip.innerHTML = tooltipHtml(this.catalog, stack);
    this.el.tooltip.classList.remove('vx-hidden');
    if (ev) this.moveTooltip(ev);
  };

  Session.prototype.moveTooltip = function (ev) {
    if (!ev || !this.root) return;
    var rect = this.root.getBoundingClientRect();
    var x = ev.clientX - rect.left + 14;
    var y = ev.clientY - rect.top + 14;
    var maxX = rect.width - 230;
    var maxY = rect.height - 150;
    this.el.tooltip.style.left = clamp(x, 4, Math.max(4, maxX)) + 'px';
    this.el.tooltip.style.top = clamp(y, 4, Math.max(4, maxY)) + 'px';
  };

  Session.prototype.hideTooltip = function () {
    if (this.el.tooltip) this.el.tooltip.classList.add('vx-hidden');
  };

  Session.prototype.closeInventory = function () {
    var kind = this.overlay;
    if (kind === 'chest') {
      this.persistChest();
      this.audio.chest(false);
    }
    /* Return craft grid + cursor to inventory. */
    for (var i = 0; i < this.craftGrid.length; i++) {
      if (this.craftGrid[i]) {
        var leftover = this.addToInventory(this.craftGrid[i]);
        if (leftover) this.dropStackEntity(leftover);
        this.craftGrid[i] = null;
      }
    }
    if (this.cursorStack) {
      var left2 = this.addToInventory(this.cursorStack);
      if (left2) this.dropStackEntity(left2);
      this.cursorStack = null;
    }
    this.craftResult = null;
    this.closeOverlay(true);
    this.renderHotbar();
    this.renderCursorStack();
    if (this.screen === 'game') this.lockPointer();
  };

  Session.prototype.addToInventory = function (stack) {
    if (!stack || stackId(stack) == null) return null;
    var remaining = cloneStack(stack);
    var max = maxStackSize(this.catalog, stackId(remaining));
    var i;
    for (i = 0; i < 36 && remaining.count > 0; i++) {
      var cur = this.inv[i];
      if (cur && isSameStack(cur, remaining) && stackCount(cur) < max) {
        var move = Math.min(max - stackCount(cur), remaining.count);
        cur.count = stackCount(cur) + move;
        remaining.count -= move;
      }
    }
    for (i = 0; i < 36 && remaining.count > 0; i++) {
      if (!this.inv[i]) {
        var put = Math.min(max, remaining.count);
        this.inv[i] = makeStack(stackId(remaining), put, {
          damage: remaining.damage, durability: remaining.durability,
          enchants: remaining.enchants, meta: remaining.meta
        });
        remaining.count -= put;
      }
    }
    this.renderHotbar();
    return remaining.count > 0 ? remaining : null;
  };

  Session.prototype.giveItem = function (id, count, silent) {
    var leftover = this.addToInventory(makeStack(id, count || 1));
    if (leftover) this.dropStackEntity(leftover);
    if (!silent) {
      this.chatMessage('給予 ' + this.nameOf(id) + ' ×' + (count || 1), 'system');
    }
    this.onItemObtained(id, count || 1);
    return true;
  };

  Session.prototype.onItemObtained = function (id) {
    var s = String(id);
    if (s === 'crafting_table') this.unlockAchievement('craft_table');
    if (s === 'stone_pickaxe') this.unlockAchievement('stone_age');
    if (s === 'furnace') this.unlockAchievement('hot_topic');
    if (s === 'iron_ingot') this.unlockAchievement('iron');
    if (s === 'diamond') this.unlockAchievement('diamonds');
    if (s === 'bread') this.unlockAchievement('baker');
  };

  Session.prototype.creativePick = function (id, button, shift) {
    var max = maxStackSize(this.catalog, id);
    if (shift) {
      this.giveItem(id, max, true);
      this.audio.itemPickup();
      this.refreshInventoryUi();
      return;
    }
    if (this.cursorStack && String(stackId(this.cursorStack)) === String(id) &&
        button === 0) {
      this.cursorStack.count = Math.min(max, stackCount(this.cursorStack) + 1);
    } else {
      this.cursorStack = makeStack(id, button === 2 ? 1 : max);
    }
    this.audio.click();
    this.renderCursorStack();
  };

  Session.prototype.dropCursorStack = function (oneOnly) {
    if (!this.cursorStack) return;
    var drop;
    if (oneOnly && stackCount(this.cursorStack) > 1) {
      drop = makeStack(stackId(this.cursorStack), 1);
      this.cursorStack.count = stackCount(this.cursorStack) - 1;
    } else {
      drop = this.cursorStack;
      this.cursorStack = null;
    }
    this.dropStackEntity(drop);
    this.renderCursorStack();
  };

  Session.prototype.clickSlot = function (container, index, button, shift) {
    this.hideTooltip();
    if (container === 'result') {
      this.takeCraftResult(!!shift);
      this.refreshInventoryUi();
      return;
    }
    if (container === 'furnace' && index === 2 && !shift) {
      this.takeFurnaceOutput(button);
      this.refreshInventoryUi();
      return;
    }
    var slots = this.containerSlots(container);
    if (!slots) return;
    if (shift) {
      this.shiftTransfer(container, index);
      this.syncContainerBack(container);
      this.refreshInventoryUi();
      return;
    }
    /* Prefer sibling implementation when present and it actually
       changes something; otherwise use local semantics. */
    var handled = false;
    if (hasApi('clickSlot')) {
      var before = JSON.stringify(slots) + '|' + JSON.stringify(this.cursorStack);
      var res = callApi(V.clickSlot, {
        slots: slots, container: slots, inventory: this.inv,
        index: index, slot: index, button: button, click: button,
        cursor: this.cursorStack, held: this.cursorStack,
        shift: false, player: this.player, world: this.world, session: this
      }, [slots, index, button, this.cursorStack]);
      if (res.ok) {
        var after = JSON.stringify(slots) + '|' + JSON.stringify(this.cursorStack);
        if (res.value && typeof res.value === 'object' && 'cursor' in res.value) {
          this.cursorStack = res.value.cursor || null;
          handled = true;
        } else if (res.value && stackId(res.value) != null) {
          this.cursorStack = cloneStack(res.value);
          handled = true;
        } else if (res.value === null && before !== after) {
          this.cursorStack = null;
          handled = true;
        } else if (after !== before) {
          handled = true;
        }
      }
    }
    if (!handled) this.localClickSlot(slots, index, button, container);
    this.syncContainerBack(container);
    this.audio.click();
    this.refreshInventoryUi();
  };

  Session.prototype.localClickSlot = function (slots, index, button, container) {
    var current = slots[index] || null;
    var cursor = this.cursorStack;
    if (container === 'armor' && cursor && !current) {
      var def = this.defOf(stackId(cursor));
      var slotKinds = ['helmet', 'chestplate', 'leggings', 'boots'];
      if (String(stackId(cursor)).indexOf(slotKinds[index]) === -1 &&
          !(def && def.armorSlot === index)) {
        this.toast('無法裝備在此欄位', this.nameOf(stackId(cursor)), '🛡️');
        return;
      }
    }
    if (button === 2) {
      /* Right click: place one, or pick up half. */
      if (cursor && (!current || isSameStack(current, cursor))) {
        var max = maxStackSize(this.catalog, stackId(cursor));
        if (!current) {
          slots[index] = makeStack(stackId(cursor), 1, {
            damage: cursor.damage, durability: cursor.durability,
            enchants: cursor.enchants, meta: cursor.meta
          });
          cursor.count = stackCount(cursor) - 1;
        } else if (stackCount(current) < max) {
          current.count = stackCount(current) + 1;
          cursor.count = stackCount(cursor) - 1;
        }
        if (stackCount(cursor) <= 0) this.cursorStack = null;
        return;
      }
      if (!cursor && current) {
        var half = Math.ceil(stackCount(current) / 2);
        this.cursorStack = makeStack(stackId(current), half, {
          damage: current.damage, durability: current.durability,
          enchants: current.enchants, meta: current.meta
        });
        current.count = stackCount(current) - half;
        if (current.count <= 0) slots[index] = null;
        return;
      }
      if (cursor && current && !isSameStack(current, cursor)) {
        slots[index] = cursor;
        this.cursorStack = current;
      }
      return;
    }
    /* Left click. */
    if (!cursor && current) {
      this.cursorStack = current;
      slots[index] = null;
      return;
    }
    if (cursor && !current) {
      slots[index] = cursor;
      this.cursorStack = null;
      return;
    }
    if (cursor && current) {
      if (isSameStack(current, cursor)) {
        var max2 = maxStackSize(this.catalog, stackId(cursor));
        var move = Math.min(max2 - stackCount(current), stackCount(cursor));
        if (move > 0) {
          current.count = stackCount(current) + move;
          cursor.count = stackCount(cursor) - move;
          if (cursor.count <= 0) this.cursorStack = null;
        } else {
          slots[index] = cursor;
          this.cursorStack = current;
        }
      } else {
        slots[index] = cursor;
        this.cursorStack = current;
      }
    }
  };

  Session.prototype.shiftTransfer = function (container, index) {
    var slots = this.containerSlots(container);
    if (!slots) return;
    var stack = slots[index];
    if (!stack) return;
    if (container === 'furnace' && index === 2) {
      this.takeFurnaceOutput(0, true);
      return;
    }
    if (container === 'inv') {
      /* Equip armor / shield first when applicable. */
      var id = String(stackId(stack));
      var armorKinds = ['helmet', 'chestplate', 'leggings', 'boots'];
      for (var ai = 0; ai < 4; ai++) {
        if (id.indexOf(armorKinds[ai]) !== -1 && !this.armor[ai]) {
          this.armor[ai] = makeStack(stackId(stack), 1, {
            damage: stack.damage, durability: stack.durability, enchants: stack.enchants
          });
          stack.count = stackCount(stack) - 1;
          if (stack.count <= 0) slots[index] = null;
          this.audio.click();
          return;
        }
      }
      if (id === 'shield' && !this.offhand) {
        this.offhand = stack;
        slots[index] = null;
        return;
      }
      if (this.overlay === 'chest' && this.chestSlots) {
        slots[index] = this.mergeInto(this.chestSlots, stack);
        return;
      }
      if (this.overlay === 'furnace' && this.furnace) {
        if (SMELT_MAP[id] && !this.furnace.input) {
          this.furnace.input = stack;
          slots[index] = null;
          this.syncContainerBack('furnace');
          return;
        }
        if (FUEL_VALUES[id] && !this.furnace.fuel) {
          this.furnace.fuel = stack;
          slots[index] = null;
          this.syncContainerBack('furnace');
          return;
        }
      }
      /* Hotbar <-> main inventory swap ranges. */
      var targetRange = index < 9 ? [9, 36] : [0, 9];
      slots[index] = this.mergeIntoRange(this.inv, stack, targetRange[0], targetRange[1], index);
      return;
    }
    /* From chest/craft/armor/offhand/furnace into inventory. */
    var leftover = this.addToInventory(stack);
    slots[index] = leftover;
    this.audio.click();
  };

  Session.prototype.mergeInto = function (targetSlots, stack) {
    return this.mergeIntoRange(targetSlots, stack, 0, targetSlots.length, -1);
  };

  Session.prototype.mergeIntoRange = function (targetSlots, stack, from, to, skipIndex) {
    var remaining = cloneStack(stack);
    var max = maxStackSize(this.catalog, stackId(remaining));
    var i;
    for (i = from; i < to && remaining.count > 0; i++) {
      if (i === skipIndex) continue;
      var cur = targetSlots[i];
      if (cur && isSameStack(cur, remaining) && stackCount(cur) < max) {
        var move = Math.min(max - stackCount(cur), remaining.count);
        cur.count = stackCount(cur) + move;
        remaining.count -= move;
      }
    }
    for (i = from; i < to && remaining.count > 0; i++) {
      if (i === skipIndex) continue;
      if (!targetSlots[i]) {
        var put = Math.min(max, remaining.count);
        targetSlots[i] = makeStack(stackId(remaining), put, {
          damage: remaining.damage, durability: remaining.durability,
          enchants: remaining.enchants, meta: remaining.meta
        });
        remaining.count -= put;
      }
    }
    return remaining.count > 0 ? remaining : null;
  };

  Session.prototype.updateCraftResult = function () {
    var size = this.craftSize;
    var grid = this.craftGrid.slice(0, size * size);
    var result = null;
    if (hasApi('matchRecipe')) {
      var res = callApi(V.matchRecipe, {
        grid: grid, slots: grid, width: size, height: size, size: size,
        world: this.world, player: this.player, session: this
      }, [grid, size, size]);
      if (res.ok && res.value) {
        var v = res.value;
        if (stackId(v) != null) result = cloneStack(v);
        else if (v.result != null) {
          result = makeStack(
            typeof v.result === 'object' ? stackId(v.result) : v.result,
            v.count || (v.result && v.result.count) || 1);
        } else if (v.output != null) {
          result = makeStack(
            typeof v.output === 'object' ? stackId(v.output) : v.output,
            v.count || 1);
        }
        if (result && !this.catalog.all[String(stackId(result))]) result = null;
      }
    }
    if (!result) {
      var recipe = matchLocalRecipe(grid, size);
      if (recipe) result = makeStack(recipe.result, recipe.count || 1);
    }
    this.craftResult = result;
    return result;
  };

  Session.prototype.consumeCraftGrid = function () {
    var size = this.craftSize;
    for (var i = 0; i < size * size; i++) {
      var stack = this.craftGrid[i];
      if (stack) {
        stack.count = stackCount(stack) - 1;
        if (stack.count <= 0) this.craftGrid[i] = null;
      }
    }
  };

  Session.prototype.takeCraftResult = function (shift) {
    this.updateCraftResult();
    if (!this.craftResult) return;
    var guard = 0;
    do {
      var result = cloneStack(this.craftResult);
      if (!result) break;
      if (shift) {
        var leftover = this.addToInventory(result);
        if (leftover) {
          if (stackCount(leftover) === stackCount(result)) break;
          this.dropStackEntity(leftover);
        }
      } else if (!this.cursorStack) {
        this.cursorStack = result;
      } else if (isSameStack(this.cursorStack, result) &&
          stackCount(this.cursorStack) + stackCount(result) <=
            maxStackSize(this.catalog, stackId(result))) {
        this.cursorStack.count = stackCount(this.cursorStack) + stackCount(result);
      } else {
        break;
      }
      if (hasApi('craftOnce')) {
        var size = this.craftSize;
        var grid = this.craftGrid.slice(0, size * size);
        var res = callApi(V.craftOnce, { inv: null, grid: grid, slots: grid, width: size, height: size,
          world: this.world, player: this.player, session: this
        }, [grid, size, size]);
        if (res.ok) {
          for (var i = 0; i < grid.length; i++) this.craftGrid[i] = grid[i];
        } else {
          this.consumeCraftGrid();
        }
      } else {
        this.consumeCraftGrid();
      }
      this.stats.itemsCrafted += stackCount(result);
      this.onItemObtained(stackId(result));
      this.audio.craft();
      this.updateCraftResult();
      guard++;
    } while (shift && this.craftResult && guard < 64);
    this.renderCursorStack();
  };

  Session.prototype.autofillRecipe = function (recipe, kind) {
    if (!this.canAffordRecipe(recipe)) {
      this.toast('材料不足', this.recipeIngredientText(recipe), '📖');
      return;
    }
    var size = this.craftSize;
    var needW = Math.max.apply(null, recipe.pattern.map(function (r) { return r.length; }));
    if (needW > size || recipe.pattern.length > size) {
      this.toast('需要工作台', '此配方需要 3×3 合成格', '🛠️');
      return;
    }
    /* Return current grid to inventory first. */
    for (var i = 0; i < this.craftGrid.length; i++) {
      if (this.craftGrid[i]) {
        var left = this.addToInventory(this.craftGrid[i]);
        if (left) this.dropStackEntity(left);
        this.craftGrid[i] = null;
      }
    }
    var self = this;
    recipe.pattern.forEach(function (row, y) {
      for (var x = 0; x < row.length; x++) {
        var ch = row.charAt(x);
        if (ch === ' ' || !recipe.key[ch]) continue;
        var id = recipe.key[ch];
        var idx = y * size + x;
        if (self.isCreative()) {
          self.craftGrid[idx] = makeStack(id, 1);
        } else {
          self.craftGrid[idx] = self.takeFromInventory(id, 1);
        }
      }
    });
    this.updateCraftResult();
    this.audio.click();
    this.renderInventory(kind);
  };

  Session.prototype.takeFromInventory = function (id, count) {
    var taken = 0;
    for (var i = 0; i < 36 && taken < count; i++) {
      var stack = this.inv[i];
      if (stack && String(stackId(stack)) === String(id)) {
        var move = Math.min(count - taken, stackCount(stack));
        stack.count = stackCount(stack) - move;
        taken += move;
        if (stack.count <= 0) this.inv[i] = null;
      }
    }
    this.renderHotbar();
    return taken > 0 ? makeStack(id, taken) : null;
  };

  /* ---- block entities: chest & furnace ---- */

  Session.prototype.blockEntityKey = function (pos) {
    if (!pos) return '0,0,0';
    return Math.floor(pos.x) + ',' + Math.floor(pos.y) + ',' + Math.floor(pos.z);
  };

  Session.prototype.getBlockEntity = function (pos, type) {
    if (!this.world) return null;
    if (!this.world.blockEntities || typeof this.world.blockEntities !== 'object') {
      try { this.world.blockEntities = {}; } catch (err) { return null; }
    }
    var key = this.blockEntityKey(pos);
    var store = this.world.blockEntities;
    var entity = null;
    if (typeof store.get === 'function') entity = store.get(key);
    else entity = store[key];
    if (!entity) {
      entity = { type: type, slots: new Array(27).fill(null) };
      if (typeof store.set === 'function') store.set(key, entity);
      else store[key] = entity;
    }
    return entity;
  };

  Session.prototype.getChestAt = function (pos) {
    var entity = this.getBlockEntity(pos, 'chest');
    if (!entity) {
      if (!this._fallbackChest) this._fallbackChest = new Array(27).fill(null);
      return this._fallbackChest;
    }
    if (Array.isArray(entity)) {
      while (entity.length < 27) entity.push(null);
      return entity;
    }
    if (!Array.isArray(entity.slots)) entity.slots = new Array(27).fill(null);
    while (entity.slots.length < 27) entity.slots.push(null);
    return entity.slots;
  };

  Session.prototype.persistChest = function () {
    if (!this.chestPos || !this.chestSlots) return;
    var entity = this.getBlockEntity(this.chestPos, 'chest');
    if (entity && !Array.isArray(entity)) entity.slots = this.chestSlots;
  };

  Session.prototype.getFurnaceAt = function (pos) {
    var entity = this.getBlockEntity(pos, 'furnace');
    if (entity && entity.furnace) return entity.furnace;
    if (entity && (entity.input !== undefined || entity.fuel !== undefined)) {
      return entity;
    }
    var furnace = null;
    if (hasApi('createFurnace')) {
      var res = callApi(V.createFurnace, {
        world: this.world, x: pos && pos.x, y: pos && pos.y, z: pos && pos.z,
        pos: pos, session: this
      }, []);
      if (res.ok && isPlainObject(res.value)) furnace = res.value;
    }
    if (!furnace) {
      furnace = {
        type: 'furnace',
        input: null, fuel: null, output: null,
        burnTime: 0, burnTotal: 0, cookTime: 0, cookTotal: 200
      };
    }
    if (furnace.input === undefined) furnace.input = null;
    if (furnace.fuel === undefined) furnace.fuel = null;
    if (furnace.output === undefined) furnace.output = null;
    if (furnace.burnTime == null) furnace.burnTime = 0;
    if (furnace.cookTime == null) furnace.cookTime = 0;
    if (furnace.cookTotal == null) furnace.cookTotal = 200;
    if (entity) entity.furnace = furnace;
    return furnace;
  };

  Session.prototype.takeFurnaceOutput = function (button, toInventory) {
    var f = this.furnace;
    if (!f || !f.output) return;
    var output = f.output;
    if (toInventory) {
      var leftover = this.addToInventory(output);
      f.output = leftover;
      if (!leftover || stackCount(leftover) < stackCount(output)) {
        this.onSmeltCollected(output);
      }
    } else if (!this.cursorStack) {
      this.cursorStack = output;
      f.output = null;
      this.onSmeltCollected(output);
    } else if (isSameStack(this.cursorStack, output)) {
      var max = maxStackSize(this.catalog, stackId(output));
      var move = Math.min(max - stackCount(this.cursorStack), stackCount(output));
      if (move > 0) {
        this.cursorStack.count = stackCount(this.cursorStack) + move;
        output.count = stackCount(output) - move;
        if (output.count <= 0) f.output = null;
        this.onSmeltCollected(output);
      }
    }
    this.syncContainerBack('furnace');
    this.renderCursorStack();
    void button;
  };

  Session.prototype.onSmeltCollected = function (output) {
    this.stats.itemsSmelted += 1;
    this.gainXp(1 + Math.floor(Math.random() * 3), true);
    this.onItemObtained(stackId(output));
    this.audio.furnaceDone();
  };

  Session.prototype.tickFurnaces = function () {
    var furnaces = [];
    if (this.furnace) furnaces.push(this.furnace);
    if (this.world && this.world.blockEntities &&
        typeof this.world.blockEntities === 'object' &&
        typeof this.world.blockEntities.get !== 'function') {
      var store = this.world.blockEntities;
      for (var key in store) {
        if (!Object.prototype.hasOwnProperty.call(store, key)) continue;
        var entity = store[key];
        var f = entity && entity.furnace ? entity.furnace
          : entity && entity.type === 'furnace' ? entity : null;
        if (f && furnaces.indexOf(f) === -1) furnaces.push(f);
      }
    }
    var self = this;
    furnaces.forEach(function (furnace) {
      self.tickOneFurnace(furnace);
    });
    if (this.overlay === 'furnace' && this.tickCount % 6 === 0) {
      this.refreshFurnaceUi();
    }
  };

  Session.prototype.tickOneFurnace = function (furnace) {
    if (hasApi('tickFurnace')) {
      var before = JSON.stringify([furnace.input, furnace.fuel, furnace.output,
        furnace.burnTime, furnace.cookTime]);
      var res = callApi(V.tickFurnace, {
        furnace: furnace, world: this.world, dt: 0.05, session: this
      }, [furnace, this.world]);
      if (res.ok) {
        var after = JSON.stringify([furnace.input, furnace.fuel, furnace.output,
          furnace.burnTime, furnace.cookTime]);
        if (after !== before) return;
        /* Sibling tick made no progress on our shape; fall through. */
        if (furnace._siblingTicked) return;
      }
    }
    var input = furnace.input;
    var resultId = input ? SMELT_MAP[String(stackId(input))] : null;
    var canSmelt = !!resultId &&
      (!furnace.output ||
        (String(stackId(furnace.output)) === resultId &&
          stackCount(furnace.output) < maxStackSize(this.catalog, resultId)));
    if (furnace.burnTime > 0) furnace.burnTime--;
    if (canSmelt && furnace.burnTime <= 0 && furnace.fuel) {
      var fuelId = String(stackId(furnace.fuel));
      var fuelTicks = FUEL_VALUES[fuelId];
      if (fuelTicks) {
        furnace.burnTime = fuelTicks * 20;
        furnace.burnTotal = furnace.burnTime;
        furnace.fuel.count = stackCount(furnace.fuel) - 1;
        if (furnace.fuel.count <= 0) {
          furnace.fuel = fuelId === 'lava_bucket' ? makeStack('bucket', 1) : null;
        }
      }
    }
    if (canSmelt && furnace.burnTime > 0) {
      furnace.cookTime = (furnace.cookTime || 0) + 1;
      if (furnace.cookTime >= (furnace.cookTotal || 200)) {
        furnace.cookTime = 0;
        input.count = stackCount(input) - 1;
        if (input.count <= 0) furnace.input = null;
        if (furnace.output) furnace.output.count = stackCount(furnace.output) + 1;
        else furnace.output = makeStack(resultId, 1);
        if (this.overlay === 'furnace' && furnace === this.furnace) {
          this.audio.furnaceDone();
        }
      }
    } else if (!canSmelt) {
      furnace.cookTime = Math.max(0, (furnace.cookTime || 0) - 2);
    }
    if (furnace === this.furnace) this.syncContainerBack('furnace');
  };

  Session.prototype.refreshFurnaceUi = function () {
    var f = this.furnace;
    if (!f) return;
    var slots = this.qa('.vx-slot[data-container="furnace"]', this.el.overlay);
    var values = [f.input, f.fuel, f.output];
    var ghosts = ['料', '燃', null];
    var self = this;
    slots.forEach(function (slotEl) {
      var idx = Number(slotEl.getAttribute('data-index'));
      var stack = values[idx];
      slotEl.setAttribute('data-item-id', stack ? String(stackId(stack)) : '');
      slotEl.innerHTML = self.slotInnerHtml(stack, { ghost: ghosts[idx] });
    });
    this.paintSlotIcons(this.el.overlay);
    var flame = this.q('.vx-furnace-flame-fill', this.el.overlay);
    if (flame) {
      var burnFrac = f.burnTotal > 0 ? clamp(f.burnTime / f.burnTotal, 0, 1) : 0;
      flame.style.height = Math.round(burnFrac * 100) + '%';
    }
    var arrow = this.q('.vx-furnace-arrow-fill', this.el.overlay);
    if (arrow) {
      var cookFrac = clamp((f.cookTime || 0) / (f.cookTotal || 200), 0, 1);
      arrow.style.width = Math.round(cookFrac * 100) + '%';
    }
    var status = this.q('.vx-furnace-status', this.el.overlay);
    if (status) status.textContent = f.burnTime > 0 ? '燃燒中…' : '放入燃料與原料';
  };

  /* ================================================================
     13. World lifecycle: create / load / save / enter / exit
     ================================================================ */

  Session.prototype.startWorld = function (meta, isNew) {
    var self = this;
    this.audio.ensure();
    this.meta = meta;
    this.showScreen('loading', { name: meta.name });
    this.setLoadingProgress(0.05, isNew ? '建立世界中…' : '讀取存檔中…');
    this.later(function () {
      var saved = isNew ? null : self.readSavedWorld(meta);
      self.setLoadingProgress(0.18, saved ? '還原地形與玩家資料…' : '生成地形中…');
      self.later(function () {
        try {
          self.buildWorldAndPlayer(meta, saved, isNew);
        } catch (err) {
          self.toast('世界載入失敗', String(err && err.message || err), '⚠️');
          self.showScreen('worlds');
          return;
        }
        self.generateChunksWithProgress(function () {
          self.enterGame(isNew);
        });
      }, 30);
    }, 30);
  };

  Session.prototype.readSavedWorld = function (meta) {
    var text = fsRead(worldFilePath(meta.name));
    if (text) {
      var parsed = safeJsonParse(text, null);
      if (parsed) return parsed;
    }
    var stored = storageGet('voxel:save:' + slugifyName(meta.name), null);
    if (stored) {
      return typeof stored === 'string' ? safeJsonParse(stored, null) : stored;
    }
    return null;
  };

  Session.prototype.buildWorldAndPlayer = function (meta, saved, isNew) {
    this.catalog = buildCatalog();
    var world = null;
    if (saved && saved.world != null && hasApi('deserializeWorld')) {
      var res = callApi(V.deserializeWorld, {
        data: saved.world, saved: saved.world, json: saved.world,
        meta: meta, session: this
      }, [saved.world]);
      if (res.ok && res.value && typeof res.value === 'object') world = res.value;
    }
    if (!world && saved && isPlainObject(saved.world) && saved.world.blocks) {
      world = createFallbackWorld(meta);
      world.blocks = saved.world.blocks;
      world.blockEntities = saved.world.blockEntities || {};
      if (saved.world.time != null) world.time = saved.world.time;
      if (saved.world.weather) world.weather = saved.world.weather;
      if (saved.world.seed != null) world.seed = saved.world.seed;
    }
    if (!world && hasApi('createWorld')) {
      var opts = {
        seed: meta.seed, name: meta.name, mode: meta.mode,
        difficulty: meta.difficulty, gamemode: meta.mode
      };
      var res2 = callApi(V.createWorld, {
        opts: opts, options: opts, seed: meta.seed, name: meta.name,
        mode: meta.mode, difficulty: meta.difficulty, session: this
      }, [opts]);
      if (res2.ok && res2.value && typeof res2.value === 'object') world = res2.value;
    }
    if (!world) world = createFallbackWorld(meta);
    if (world.seed == null) world.seed = meta.seed;
    if (!world.mode) world.mode = meta.mode;
    if (!world.difficulty) world.difficulty = meta.difficulty;
    if (saved && saved.time != null && world.time == null) world.time = saved.time;
    if (saved && saved.weather && !world.weather) world.weather = saved.weather;
    this.world = world;
    this.spawnPoint = this.findSpawnPoint(saved);
    var player = null;
    if (hasApi('createPlayer')) {
      var popts = {
        mode: meta.mode, gamemode: meta.mode, spawn: this.spawnPoint,
        name: '你'
      };
      var pres = callApi(V.createPlayer, {
        world: world, opts: popts, options: popts, mode: meta.mode,
        spawn: this.spawnPoint, session: this
      }, [world, popts]);
      if (pres.ok && pres.value && typeof pres.value === 'object') player = pres.value;
    }
    if (!player) player = createFallbackPlayer(world, meta);
    this.player = player;
    this.restorePlayerState(saved, meta, isNew);
    this.itemEntities = [];
    this.xpOrbs = [];
    this.projectiles = [];
    this.fallingBlocks = [];
    this.tntList = [];
    this.loadedChunks = {};
    this.tickCount = 0;
    this.accumulator = 0;
    this.lastHealth = this.playerHealth();
  };

  Session.prototype.findSpawnPoint = function (saved) {
    if (saved && saved.player && saved.player.spawn) return saved.player.spawn;
    if (this.world && this.world.spawn) {
      var s = this.world.spawn;
      return { x: s.x != null ? s.x : 0.5, y: s.y != null ? s.y : 68, z: s.z != null ? s.z : 0.5 };
    }
    if (this.world) {
      this.ensureChunk(0, 0);
      var y = surfaceHeight(this.world, 0, 0) + 1;
      if (y <= 1 || y > 200) y = 40;
      return { x: 0.5, y: y, z: 0.5 };
    }
    return { x: 0.5, y: 68, z: 0.5 };
  };

  Session.prototype.restorePlayerState = function (saved, meta, isNew) {
    var player = this.player;
    var sp = saved && saved.player ? saved.player : null;
    if (sp) {
      if (sp.pos) setPlayerPos(player, sp.pos.x, sp.pos.y, sp.pos.z);
      setPlayerLook(player, sp.yaw || 0, sp.pitch || 0);
      setNumField(player, ['health', 'hp'], sp.health != null ? sp.health : 20);
      setNumField(player, ['hunger', 'food'], sp.hunger != null ? sp.hunger : 20);
      setNumField(player, ['xp'], sp.xp || 0);
      setNumField(player, ['xpLevel', 'level'], sp.xpLevel || 0);
      player.mode = sp.mode || meta.mode;
      player.gamemode = player.mode;
      player.flying = !!sp.flying; player.fly = !!sp.flying;
      this.selected = clampInt(sp.selected || 0, 0, 8);
      this.inv = this.normalizeSlotArray(saved.inv, 36);
      this.armor = this.normalizeSlotArray(saved.armor, 4);
      this.offhand = saved.offhand ? cloneStack(saved.offhand) : null;
      if (saved.stats) this.stats = Object.assign(defaultStats(), saved.stats);
      if (saved.achievements) this.achievements = saved.achievements;
    } else {
      setPlayerPos(player, this.spawnPoint.x, this.spawnPoint.y, this.spawnPoint.z);
      setPlayerLook(player, 0, 0);
      player.mode = meta.mode;
      player.gamemode = meta.mode;
      this.selected = 0;
      this.inv = new Array(36).fill(null);
      this.armor = [null, null, null, null];
      this.offhand = null;
      this.stats = defaultStats();
      if (isNew && meta.bonusChest) {
        this.inv[0] = makeStack('wooden_pickaxe', 1);
        this.inv[1] = makeStack('wooden_axe', 1);
        this.inv[2] = makeStack('torch', 8);
        this.inv[3] = makeStack('bread', 3);
        this.inv[4] = makeStack('oak_planks', 16);
      }
      if (meta.mode === 'creative') {
        this.inv[0] = makeStack('grass', 64);
        this.inv[1] = makeStack('stone', 64);
        this.inv[2] = makeStack('oak_planks', 64);
        this.inv[3] = makeStack('glass', 64);
        this.inv[4] = makeStack('torch', 64);
      }
    }
    /* Keep player fields in sync for sibling modules. */
    if (player.inventory && Array.isArray(player.inventory.slots)) {
      player.inventory.slots = this.inv;
      player.inventory.offhand = this.offhand;
      player.inventory.selected = this.selected;
      if (player.inventory.armor && typeof player.inventory.armor === 'object') {
        player.inventory.armor.helmet = this.armor[0];
        player.inventory.armor.chestplate = this.armor[1];
        player.inventory.armor.leggings = this.armor[2];
        player.inventory.armor.boots = this.armor[3];
      }
    } else {
      player.inventory = this.inv;
    }
    player.armor = this.armor;
    player.offhand = this.offhand;
    player.selected = this.selected;
    if (player.vx !== undefined && player.vy !== undefined) {
      var velObj = {};
      ['x', 'y', 'z'].forEach(function (axis) {
        Object.defineProperty(velObj, axis, {
          enumerable: true,
          get: function () { return player['v' + axis] || 0; },
          set: function (v) { player['v' + axis] = v; }
        });
      });
      player.vel = velObj;
    } else if (!player.vel && !player.velocity) {
      player.vel = { x: 0, y: 0, z: 0 };
    }
    this.craftGrid = new Array(9).fill(null);
    this.cursorStack = null;
    this.renderHotbar();
  };

  Session.prototype.normalizeSlotArray = function (raw, length) {
    var out = new Array(length).fill(null);
    if (!Array.isArray(raw)) return out;
    for (var i = 0; i < Math.min(length, raw.length); i++) {
      out[i] = raw[i] ? cloneStack(raw[i]) : null;
    }
    return out;
  };

  Session.prototype.chunkCoordsAround = function (cx, cz, radius) {
    var coords = [];
    for (var dx = -radius; dx <= radius; dx++) {
      for (var dz = -radius; dz <= radius; dz++) {
        coords.push({ cx: cx + dx, cz: cz + dz, d: Math.max(Math.abs(dx), Math.abs(dz)) });
      }
    }
    coords.sort(function (a, b) { return a.d - b.d; });
    return coords;
  };

  Session.prototype.ensureChunk = function (cx, cz) {
    var key = cx + ',' + cz;
    if (this.loadedChunks[key]) return true;
    var world = this.world;
    var done = false;
    try {
      if (world && typeof world.ensureChunk === 'function') {
        world.ensureChunk(cx, cz);
        done = true;
      } else if (world && typeof world.loadChunk === 'function') {
        world.loadChunk(cx, cz);
        done = true;
      } else if (world && typeof world.getChunk === 'function') {
        world.getChunk(cx, cz);
        done = true;
      } else if (hasApi('generateChunk')) {
        var res = callApi(V.generateChunk, {
          world: world, cx: cx, cz: cz, chunkX: cx, chunkZ: cz,
          seed: worldSeed(world, this.meta), session: this
        }, [world, cx, cz]);
        done = res.ok;
      } else if (hasApi('ensureChunk')) {
        var res2 = callApi(V.ensureChunk, {
          world: world, cx: cx, cz: cz, chunkX: cx, chunkZ: cz, session: this
        }, [world, cx, cz]);
        done = res2.ok;
      }
    } catch (err) {
      done = false;
    }
    this.loadedChunks[key] = true;
    return done;
  };

  Session.prototype.generateChunksWithProgress = function (done) {
    var self = this;
    var pos = playerPos(this.player);
    var radius = Math.min(3, this.settings.renderDistance);
    var coords = this.chunkCoordsAround(
      Math.floor(pos.x / 16), Math.floor(pos.z / 16), radius);
    var index = 0;
    function step() {
      if (self.destroyed) return;
      var budget = 6;
      while (budget-- > 0 && index < coords.length) {
        var c = coords[index++];
        self.ensureChunk(c.cx, c.cz);
      }
      var frac = 0.25 + 0.7 * (coords.length ? index / coords.length : 1);
      self.setLoadingProgress(frac,
        '生成區塊中… ' + index + ' / ' + coords.length);
      if (index < coords.length) {
        self.later(step, 16);
      } else {
        self.setLoadingProgress(1, '完成！');
        self.later(done, 120);
      }
    }
    step();
  };

  Session.prototype.enterGame = function (isNew) {
    this.catalog = buildCatalog();
    if (this.renderer && typeof this.renderer.dispose === 'function') {
      try { this.renderer.dispose(); } catch (err) { /* ignore */ }
      this.renderer = null;
    }
    this.resizeCanvas();
    var renderer = null;
    if (hasApi('createRenderer')) {
      var opts = {
        renderDistance: this.settings.renderDistance,
        fov: this.settings.fov,
        fancyLeaves: this.settings.fancyLeaves,
        ao: this.settings.ao,
        particles: this.settings.particles,
        clouds: this.settings.clouds,
        smoothLighting: this.settings.smoothLighting,
        catalog: this.catalog,
        session: this
      };
      var res = callApi(V.createRenderer, {
        canvas: this.el.canvas, world: this.world, opts: opts, options: opts,
        player: this.player, session: this
      }, [this.el.canvas, this.world, opts]);
      if (res.ok && res.value && typeof res.value === 'object') renderer = res.value;
    }
    if (!renderer) {
      renderer = createFallbackRenderer(this.el.canvas, this.world, {
        catalog: this.catalog
      });
    }
    this.renderer = renderer;
    this.showScreen('game');
    this.applySettings();
    this.renderHotbar();
    this.updateHud(true);
    this.updateMinimap(true);
    this.lastAutosave = Date.now();
    this.sessionStartedAt = Date.now();
    this.startLoop();
    this.audio.ensure();
    var self = this;
    if (!this.ambientStarted) {
      this.ambientStarted = true;
      this.audio.startAmbience(function () {
        var pos = self.player ? playerPos(self.player) : { y: 64 };
        return {
          isDay: self.timeInfo().isDay,
          weather: worldWeather(self.world),
          underground: pos.y < 40
        };
      });
    }
    if (!this.musicStarted) {
      this.musicStarted = true;
      this.audio.startMusic();
    }
    this.chatMessage('🌍 歡迎來到「' + (this.meta ? this.meta.name : '世界') + '」' +
      (isNew ? '（新世界）' : ''), 'system');
    this.chatMessage('點擊畫面鎖定滑鼠 · E 物品欄 · T 聊天 · /help 指令 · Esc 選單', 'system');
    if (this.renderer && this.renderer.fallback) {
      this.chatMessage('（示意渲染器：3D 渲染模組未載入，使用備援畫面）', 'system');
    }
    this.touchWorldMeta();
    this.saveGame('enter', true);
  };

  Session.prototype.touchWorldMeta = function () {
    if (!this.meta) return;
    var list = loadWorldList();
    var found = false;
    var meta = this.meta;
    list = list.map(function (w) {
      if (w.name === meta.name) {
        found = true;
        return Object.assign({}, w, meta, { lastPlayed: Date.now() });
      }
      return w;
    });
    if (!found) list.unshift(Object.assign({}, meta, { lastPlayed: Date.now() }));
    list.sort(function (a, b) { return (b.lastPlayed || 0) - (a.lastPlayed || 0); });
    saveWorldList(list);
  };

  Session.prototype.serializeForSave = function () {
    var worldData = null;
    if (hasApi('serializeWorld')) {
      var res = callApi(V.serializeWorld, {
        world: this.world, session: this
      }, [this.world]);
      if (res.ok && res.value != null) worldData = res.value;
    }
    if (worldData == null) {
      worldData = {
        seed: worldSeed(this.world, this.meta),
        time: worldTime(this.world),
        weather: worldWeather(this.world),
        blocks: (this.world && this.world.blocks) || {},
        blockEntities: (this.world && this.world.blockEntities) || {}
      };
    }
    var pos = playerPos(this.player);
    return {
      version: 1,
      app: 'voxelcraft',
      savedAt: Date.now(),
      meta: this.meta,
      world: worldData,
      time: worldTime(this.world),
      weather: worldWeather(this.world),
      player: {
        pos: pos,
        yaw: playerYaw(this.player),
        pitch: playerPitch(this.player),
        health: this.playerHealth(),
        hunger: this.playerHunger(),
        xp: numField(this.player, ['xp', 'experience'], 0),
        xpLevel: this.playerLevel(),
        mode: this.mode(),
        flying: this.isFlying(),
        selected: this.selected,
        spawn: this.spawnPoint
      },
      inv: this.inv,
      armor: this.armor,
      offhand: this.offhand,
      stats: this.stats,
      achievements: this.achievements
    };
  };

  Session.prototype.saveGame = function (reason, silent) {
    if (!this.world || !this.meta || this.destroyed) return false;
    var data;
    try {
      data = this.serializeForSave();
    } catch (err) {
      return false;
    }
    var text;
    try {
      text = JSON.stringify(data);
    } catch (err) {
      return false;
    }
    var ok = false;
    if (fsAvailable()) {
      ok = fsWrite(worldFilePath(this.meta.name), text);
    }
    if (!ok) {
      ok = storageSet('voxel:save:' + slugifyName(this.meta.name), data);
    }
    this.meta.size = text.length;
    this.meta.lastPlayed = Date.now();
    this.touchWorldMeta();
    this.lastAutosave = Date.now();
    if (!silent && reason !== 'autosave') {
      this.toast('存檔完成', this.meta.name + ' · ' + formatBytes(text.length), '💾');
    } else if (reason === 'autosave') {
      this.chatMessage('💾 世界已自動存檔', 'system');
    }
    return ok;
  };

  Session.prototype.exitToTitle = function (save) {
    if (save) this.saveGame('exit', true);
    this.stopLoop();
    if (document.exitPointerLock && this.pointerLocked) {
      try { document.exitPointerLock(); } catch (err) { /* ignore */ }
    }
    if (this.renderer && typeof this.renderer.dispose === 'function') {
      try { this.renderer.dispose(); } catch (err) { /* ignore */ }
    }
    this.renderer = null;
    this.world = null;
    this.player = null;
    this.boss = null;
    this.splash = SPLASHES[Math.floor(Math.random() * SPLASHES.length)];
    this.showScreen('title');
  };

  Session.prototype.die = function (cause) {
    if (this.screen !== 'game') return;
    this.deathCause = cause || '不明原因';
    this.stats.deaths++;
    var level = this.playerLevel();
    this.score = Math.floor(
      this.stats.playSeconds + level * 100 + this.stats.blocksMined);
    this.audio.death();
    this.stopLoop();
    if (document.exitPointerLock && this.pointerLocked) {
      try { document.exitPointerLock(); } catch (err) { /* ignore */ }
    }
    if (!this.isCreative()) {
      /* Drop inventory at death spot (survival rule,示意). */
      var pos = playerPos(this.player);
      var self = this;
      this.inv.forEach(function (stack, idx) {
        if (stack) {
          self.spawnItemEntity(stack, pos.x, pos.y + 0.5, pos.z, true);
          self.inv[idx] = null;
        }
      });
      this.armor.forEach(function (stack, idx) {
        if (stack) {
          self.spawnItemEntity(stack, pos.x, pos.y + 0.5, pos.z, true);
          self.armor[idx] = null;
        }
      });
      if (this.offhand) {
        this.spawnItemEntity(this.offhand, pos.x, pos.y + 0.5, pos.z, true);
        this.offhand = null;
      }
      this.renderHotbar();
    }
    this.saveGame('death', true);
    this.showScreen('death');
  };

  Session.prototype.respawn = function () {
    if (!this.player) return;
    setNumField(this.player, ['health', 'hp'], this.playerMaxHealth());
    setNumField(this.player, ['hunger', 'food'], 20);
    setPlayerPos(this.player, this.spawnPoint.x, this.spawnPoint.y, this.spawnPoint.z);
    if (this.player.vel) {
      this.player.vel.x = 0; this.player.vel.y = 0; this.player.vel.z = 0;
    }
    this.audio.respawn();
    this.showScreen('game');
    this.startLoop();
    this.updateHud(true);
    this.chatMessage('↻ 你在出生點重生了', 'system');
    this.lockPointer();
  };

  /* ================================================================
     14. XP, damage, healing, eating, commands
     ================================================================ */

  Session.prototype.gainXp = function (amount, silent) {
    amount = Math.max(0, Math.floor(amount || 0));
    if (!amount || !this.player) return;
    this.stats.xpGained += amount;
    var beforeLevel = this.playerLevel();
    var handled = false;
    if (hasApi('addXp')) {
      var res = callApi(V.addXp, {
        player: this.player, amount: amount, xp: amount, points: amount,
        world: this.world, session: this
      }, [this.player, amount]);
      handled = res.ok && this.playerLevel() !== beforeLevel;
      if (res.ok && !handled) {
        /* Sibling may only bump xp field; level math below still runs
           from total xp, so avoid double-counting by checking delta. */
        handled = numField(this.player, ['xp'], 0) > 0;
      }
    }
    if (!handled) {
      var total = numField(this.player, ['xp', 'experience'], 0) + amount;
      setNumField(this.player, ['xp'], total);
      var level = 0;
      var rest = total;
      while (rest >= xpForLevel(level)) {
        rest -= xpForLevel(level);
        level++;
        if (level > 200) break;
      }
      setNumField(this.player, ['xpLevel', 'level'], level);
    }
    var afterLevel = this.playerLevel();
    if (afterLevel > beforeLevel) {
      this.audio.levelUp();
      this.toast('升級！', '經驗等級 ' + afterLevel, '⭐');
      this.chatMessage('⭐ 升級到等級 ' + afterLevel + '！', 'achievement');
      this.spawnParticlesAtPlayer('#8aff6a', 26);
    } else if (!silent) {
      this.audio.xpPickup();
    }
    this.checkLocalAchievements();
    this.updateHud(true);
  };

  Session.prototype.damagePlayerLocal = function (amount, cause) {
    if (!this.player || this.isCreative() || this.isSpectator()) return;
    if ((this.meta && this.meta.difficulty === 'peaceful') &&
        cause !== 'fall' && cause !== 'void' && cause !== 'drown') {
      return;
    }
    amount = Math.max(0, amount || 0);
    if (!amount) return;
    var armorPts = this.armorPoints();
    var reduced = amount * (1 - Math.min(0.8, armorPts * 0.04));
    var handled = false;
    if (hasApi('damagePlayer')) {
      var before = this.playerHealth();
      var res = callApi(V.damagePlayer, {
        player: this.player, amount: reduced, damage: reduced,
        cause: cause, source: cause, world: this.world, session: this
      }, [this.player, reduced, cause]);
      handled = res.ok && this.playerHealth() < before;
    }
    if (!handled) {
      var absorption = numField(this.player, ['absorption'], 0);
      var remaining = reduced;
      if (absorption > 0) {
        var absorbed = Math.min(absorption, remaining);
        setNumField(this.player, ['absorption'], absorption - absorbed);
        remaining -= absorbed;
      }
      setNumField(this.player, ['health', 'hp'],
        Math.max(0, this.playerHealth() - remaining));
    }
    this.stats.damageTaken += reduced;
    this.damageFlashUntil = nowMs() + 260;
    this.audio.hurt();
    this.updateHud(true);
    if (this.playerHealth() <= 0) {
      var causes = {
        fall: '摔死了', mob: '被生物擊敗了', explosion: '被爆炸炸飛了',
        drown: '溺水了', lava: '掉進熔岩裡了', starve: '餓死了',
        void: '掉進虛空了', fire: '被燒死了', command: '被指令結束了生命',
        projectile: '被投射物擊中了'
      };
      this.die(causes[cause] || '不明原因');
    }
  };

  Session.prototype.healPlayer = function (amount) {
    if (!this.player) return;
    setNumField(this.player, ['health', 'hp'],
      Math.min(this.playerMaxHealth(), this.playerHealth() + amount));
    this.updateHud(true);
  };

  Session.prototype.eatHeldFood = function () {
    var stack = this.heldStack();
    if (!stack) return false;
    var def = this.defOf(stackId(stack));
    var food = def.food != null ? def.food : def.hunger;
    if (food == null || food <= 0) {
      if (String(stackId(stack)) === 'milk_bucket') {
        if (this.player) {
          this.player.poisoned = false;
          if (this.player.effects) delete this.player.effects.poison;
        }
        this.audio.drink();
        this.consumeHeld(1);
        this.giveItem('bucket', 1, true);
        this.chatMessage('🥛 喝了牛奶，狀態效果已清除', 'system');
        return true;
      }
      return false;
    }
    if (this.playerHunger() >= 20 && !this.isCreative()) {
      this.toast('肚子已經飽了', '', '🍗');
      return false;
    }
    var handled = false;
    if (hasApi('eat')) {
      var before = this.playerHunger();
      var res = callApi(V.eat, {
        player: this.player, item: stack, itemId: stackId(stack), food: stack, stack: stack,
        world: this.world, session: this
      }, [this.player, stack]);
      handled = res.ok && this.playerHunger() > before;
    }
    if (!handled) {
      setNumField(this.player, ['hunger', 'food'],
        Math.min(20, this.playerHunger() + food));
      if (food >= 6) this.healPlayer(1);
    }
    if (String(stackId(stack)) === 'golden_apple') {
      setNumField(this.player, ['absorption'], 4);
      this.healPlayer(4);
      this.spawnParticlesAtPlayer('#f2d24b', 30);
    }
    this.audio.eat();
    this.stats.foodEaten++;
    if (!this.isCreative()) this.consumeHeld(1);
    this.updateHud(true);
    return true;
  };

  Session.prototype.consumeHeld = function (count) {
    var stack = this.heldStack();
    if (!stack) return;
    stack.count = stackCount(stack) - (count || 1);
    if (stack.count <= 0) this.inv[this.selected] = null;
    this.renderHotbar();
  };

  Session.prototype.damageHeldTool = function () {
    if (this.isCreative()) return;
    var stack = this.heldStack();
    if (!stack) return;
    var def = this.defOf(stackId(stack));
    var maxDur = def && (def.maxDurability || def.durability);
    if (!maxDur) return;
    stack.damage = (stack.damage || 0) + 1;
    if (stack.durability != null) stack.durability = maxDur - stack.damage;
    if (stack.damage >= maxDur) {
      this.inv[this.selected] = null;
      this.audio.breakBlock('iron_ingot');
      this.toast('工具損壞了', def.name, '💥');
      this.spawnParticlesAtPlayer('#c8c8c8', 14);
    }
    this.renderHotbar();
  };

  Session.prototype.executeChatCommand = function (text) {
    var raw = text.replace(/^\//, '').trim();
    var parts = raw.split(/\s+/);
    var cmd = (parts[0] || '').toLowerCase();
    var args = parts.slice(1);
    /* Sibling command engine first when it clearly handles it. */
    /* /give and /clear syntax differs in the sibling engine
       (it expects a player argument); handle those locally. */
    if (hasApi('executeCommand') && cmd !== 'give' && cmd !== 'clear') {
      var res = callApi(V.executeCommand, {
        command: text, cmd: text, input: text, text: text,
        world: this.world, player: this.player, session: this,
        args: args, name: cmd
      }, [this.world, this.player, text]);
      if (res.ok && res.value != null && res.value !== false) {
        if (typeof res.value === 'string') {
          this.chatMessage(res.value, 'system');
          this.afterCommand();
          return;
        }
        if (isPlainObject(res.value) &&
            (res.value.handled || res.value.message || res.value.ok)) {
          if (res.value.message) this.chatMessage(String(res.value.message), 'system');
          this.afterCommand();
          return;
        }
        if (res.value === true) {
          this.afterCommand();
          return;
        }
      }
    }
    var self = this;
    function say(msg) { self.chatMessage(msg, 'system'); }
    if (cmd === 'help' || cmd === '?') {
      say('📖 可用指令：');
      COMMAND_HELP.forEach(function (row) { say('  ' + row[0] + ' — ' + row[1]); });
    } else if (cmd === 'gamemode' || cmd === 'gm') {
      var modes = { survival: 'survival', s: 'survival', '0': 'survival',
        creative: 'creative', c: 'creative', '1': 'creative',
        adventure: 'adventure', a: 'adventure', '2': 'adventure',
        spectator: 'spectator', sp: 'spectator', '3': 'spectator' };
      var mode = modes[(args[0] || '').toLowerCase()];
      if (!mode) {
        say('用法：/gamemode <survival|creative|adventure|spectator>');
      } else {
        this.player.mode = mode;
        this.player.gamemode = mode;
        if (this.meta) this.meta.mode = mode;
        if (mode !== 'creative' && mode !== 'spectator') this.setFlying(false);
        say('遊戲模式已切換為 ' + (MODE_LABELS[mode] || mode));
      }
    } else if (cmd === 'time') {
      var when = (args[args[0] === 'set' ? 1 : 0] || '').toLowerCase();
      var times = { day: 0.05, noon: 0.25, night: 0.55, midnight: 0.75, sunrise: 0.0, sunset: 0.5 };
      if (times[when] != null) {
        setWorldTime(this.world, times[when]);
        say('🕐 時間已設定為 ' + when + '（' + formatClock(this.timeInfo().hours) + '）');
      } else if (/^\d+$/.test(when)) {
        setWorldTime(this.world, (Number(when) % 24000) / 24000);
        say('🕐 時間已設定（' + formatClock(this.timeInfo().hours) + '）');
      } else {
        say('目前時間 ' + formatClock(this.timeInfo().hours) +
          '。用法：/time set <day|night|noon|midnight>');
      }
    } else if (cmd === 'weather') {
      var weather = (args[0] || '').toLowerCase();
      if (['clear', 'rain', 'thunder', 'snow'].indexOf(weather) !== -1) {
        setWorldWeather(this.world, weather);
        say('🌦️ 天氣已設定為 ' + (WEATHER_LABELS[weather] || weather));
      } else {
        say('用法：/weather <clear|rain|thunder>');
      }
    } else if (cmd === 'give') {
      var id = args[0];
      var count = clampInt(Number(args[1]) || 1, 1, 640);
      if (!id || !this.catalog.all[id]) {
        say('找不到物品：' + (id || '（未輸入）') + '。例如 /give diamond 5');
      } else {
        this.giveItem(id, count);
      }
    } else if (cmd === 'tp' || cmd === 'teleport') {
      var nums = args.map(Number);
      if (nums.length >= 3 && nums.every(isFinite)) {
        setPlayerPos(this.player, nums[0], nums[1], nums[2]);
        say('🌀 已傳送到 ' + nums[0] + ', ' + nums[1] + ', ' + nums[2]);
      } else {
        say('用法：/tp <x> <y> <z>');
      }
    } else if (cmd === 'heal') {
      setNumField(this.player, ['health', 'hp'], this.playerMaxHealth());
      setNumField(this.player, ['hunger', 'food'], 20);
      say('❤️ 生命與飢餓已回復');
    } else if (cmd === 'xp' || cmd === 'experience') {
      var amount = clampInt(Number(args[0]) || 0, 0, 100000);
      if (amount > 0) {
        this.gainXp(amount);
        say('⭐ 獲得 ' + amount + ' 經驗值');
      } else {
        say('用法：/xp <數量>');
      }
    } else if (cmd === 'seed') {
      say('🌱 世界種子：' + worldSeed(this.world, this.meta));
    } else if (cmd === 'spawn') {
      setPlayerPos(this.player, this.spawnPoint.x, this.spawnPoint.y, this.spawnPoint.z);
      say('🏠 已回到出生點');
    } else if (cmd === 'kill') {
      setNumField(this.player, ['health', 'hp'], 0);
      this.die('被指令結束了生命');
      return;
    } else if (cmd === 'clear') {
      this.inv = new Array(36).fill(null); this.syncPlayerFields();
      this.renderHotbar();
      say('🎒 物品欄已清空');
    } else if (cmd === 'say') {
      say('[系統] ' + args.join(' '));
    } else if (cmd === 'save') {
      this.saveGame('command');
    } else if (cmd === 'summon' && hasApi('createMob')) {
      var pos = playerPos(this.player);
      var dir = lookDirection(playerYaw(this.player), 0);
      var mres = callApi(V.createMob, {
        type: args[0] || 'pig', kind: args[0] || 'pig',
        world: this.world, x: pos.x + dir.x * 3, y: pos.y + 1, z: pos.z + dir.z * 3,
        pos: { x: pos.x + dir.x * 3, y: pos.y + 1, z: pos.z + dir.z * 3 },
        session: this
      }, [args[0] || 'pig', this.world, pos.x + dir.x * 3, pos.y + 1, pos.z + dir.z * 3]);
      say(mres.ok ? '🐷 已召喚 ' + (args[0] || 'pig') : '召喚失敗（示意）');
    } else {
      say('未知指令：/' + cmd + '。輸入 /help 查看說明。');
    }
    this.afterCommand();
  };

  Session.prototype.afterCommand = function () {
    this.renderHotbar();
    this.updateHud(true);
    this.updateMinimap(true);
  };

  /* ================================================================
     15. Input: keyboard, mouse, pointer lock, wheel, touch
     ================================================================ */

  Session.prototype.keybindFor = function (action) {
    return (this.settings.keybinds && this.settings.keybinds[action]) ||
      DEFAULT_KEYBINDS[action];
  };

  Session.prototype.actionForCode = function (code) {
    for (var action in DEFAULT_KEYBINDS) {
      if (this.keybindFor(action) === code) return action;
    }
    return null;
  };

  Session.prototype.lockPointer = function () {
    if (this.touchMode || this.settings.touchControls) return;
    if (this.screen !== 'game' || this.overlay || this.chatOpen) return;
    if (!this.el.canvas || !this.el.canvas.requestPointerLock) return;
    if (document.pointerLockElement === this.el.canvas) return;
    try {
      var result = this.el.canvas.requestPointerLock();
      if (result && typeof result.catch === 'function') {
        result.catch(function () { /* user gesture required; ignore */ });
      }
    } catch (err) { /* ignore */ }
  };

  Session.prototype.unlockPointer = function (suppressPause) {
    if (suppressPause) this._suppressPauseOnUnlock = true;
    if (document.exitPointerLock && this.pointerLocked) {
      try { document.exitPointerLock(); } catch (err) { /* ignore */ }
    }
  };

  Session.prototype.bindGlobalInput = function () {
    var self = this;
    this.on(document, 'pointerlockchange', function () {
      var locked = document.pointerLockElement === self.el.canvas;
      var wasLocked = self.pointerLocked;
      self.pointerLocked = locked;
      if (!locked) {
        self.mouse.left = false;
        self.mouse.right = false;
        self.resetMining();
        if (wasLocked && self.screen === 'game' && !self.overlay &&
            !self.chatOpen && !self._suppressPauseOnUnlock && !self.destroyed) {
          self.openPause();
        }
      }
      self._suppressPauseOnUnlock = false;
    });
    this.on(window, 'resize', function () { self.resizeCanvas(); });
    this.on(this.root, 'contextmenu', function (ev) { ev.preventDefault(); });
    this.on(this.el.canvas, 'mousedown', function (ev) {
      self.audio.ensure();
      if (self.screen !== 'game' || self.overlay || self.chatOpen) return;
      if (!self.pointerLocked && !self.touchMode && !self.settings.touchControls) {
        self.lockPointer();
        return;
      }
      ev.preventDefault();
      if (ev.button === 0) {
        self.mouse.left = true;
        self.onPrimaryActionStart();
      } else if (ev.button === 2) {
        self.mouse.right = true;
        self.onSecondaryActionStart();
      } else if (ev.button === 1) {
        ev.preventDefault();
        self.pickBlock();
      }
    });
    this.on(window, 'mouseup', function (ev) {
      if (ev.button === 0) {
        self.mouse.left = false;
        self.resetMining();
      }
      if (ev.button === 2) {
        self.mouse.right = false;
        self.eatProgress = 0;
        if (self.bowCharging) self.releaseBow();
      }
    });
    this.on(document, 'mousemove', function (ev) {
      if (self.cursorStack && self.el.cursorStack) {
        var rect = self.root.getBoundingClientRect();
        self.el.cursorStack.style.left = (ev.clientX - rect.left + 10) + 'px';
        self.el.cursorStack.style.top = (ev.clientY - rect.top + 10) + 'px';
      }
      if (!self.pointerLocked || self.screen !== 'game' || self.overlay ||
          self.chatOpen || !self.player) return;
      var sens = 0.0026 * self.settings.sensitivity;
      var yaw = playerYaw(self.player) - ev.movementX * sens;
      var pitchDelta = ev.movementY * sens * (self.settings.invertY ? 1 : -1);
      var pitch = clamp(playerPitch(self.player) + pitchDelta, -1.55, 1.55);
      setPlayerLook(self.player, yaw, pitch);
    });
    this.on(this.el.canvas, 'wheel', function (ev) {
      if (self.screen !== 'game' || self.overlay || self.chatOpen) return;
      ev.preventDefault();
      var delta = ev.deltaY > 0 ? 1 : -1;
      self.selectSlot((self.selected + delta + 9) % 9);
    }, { passive: false });
    this.on(document, 'keydown', function (ev) { self.onKeyDown(ev); });
    this.on(document, 'keyup', function (ev) {
      self.keys[ev.code] = false;
    });
    this.on(window, 'blur', function () {
      self.keys = {};
      self.mouse.left = false;
      self.mouse.right = false;
      if (self.screen === 'game' && !self.overlay) self.saveGame('blur', true);
    });
    this.on(this.el.chatInput, 'keydown', function (ev) {
      ev.stopPropagation();
      if (ev.key === 'Enter') {
        ev.preventDefault();
        self.closeChat(true);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        self.closeChat(false);
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        if (self.chatHistory.length) {
          self.chatHistIdx = self.chatHistIdx < 0
            ? self.chatHistory.length - 1
            : Math.max(0, self.chatHistIdx - 1);
          self.el.chatInput.value = self.chatHistory[self.chatHistIdx];
        }
      } else if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        if (self.chatHistIdx >= 0) {
          self.chatHistIdx++;
          self.el.chatInput.value = self.chatHistIdx >= self.chatHistory.length
            ? '' : self.chatHistory[self.chatHistIdx];
          if (self.chatHistIdx >= self.chatHistory.length) self.chatHistIdx = -1;
        }
      } else if (ev.key === 'Tab') {
        ev.preventDefault();
        self.completeChatCommand();
      }
    });
    this.bindTouchInput();
  };

  Session.prototype.completeChatCommand = function () {
    var value = this.el.chatInput.value;
    if (value.charAt(0) !== '/') return;
    var partial = value.slice(1).split(/\s+/)[0].toLowerCase();
    var names = COMMAND_HELP.map(function (row) {
      return row[0].slice(1).split(/\s+/)[0];
    });
    var match = names.filter(function (n) { return n.indexOf(partial) === 0; })[0];
    if (match) this.el.chatInput.value = '/' + match + ' ';
  };

  Session.prototype.selectSlot = function (index) {
    index = clampInt(index, 0, 8);
    if (index === this.selected) {
      this.selectedNameUntil = nowMs() + 1400;
      return;
    }
    this.selected = index;
    if (this.player) this.player.selected = index;
    this.selectedNameUntil = nowMs() + 1600;
    this.eatProgress = 0;
    this.bowCharging = false;
    this.bowCharge = 0;
    this.renderHotbar();
    this.updateHud(true);
  };

  Session.prototype.onKeyDown = function (ev) {
    if (this.destroyed || this.rebinding) return;
    var target = ev.target;
    var typing = target && (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
    if (typing || this.chatOpen) return;
    var code = ev.code;
    var action = this.actionForCode(code);
    if (['F1', 'F2', 'F3', 'F5', 'Space', 'Tab'].indexOf(code) !== -1 &&
        this.screen === 'game') {
      ev.preventDefault();
    }
    if (this.overlay) {
      this.onOverlayKey(ev, action);
      return;
    }
    if (this.screen !== 'game') {
      if (code === 'Enter' && this.screen === 'title') {
        var worlds = loadWorldList();
        if (worlds.length) this.startWorld(worlds[0], false);
      }
      return;
    }
    if (ev.repeat) {
      this.keys[code] = true;
      return;
    }
    this.keys[code] = true;
    var now = nowMs();
    if (action === 'forward') {
      if (now - (this._lastForwardTap || 0) < 280) this._doubleForward = true;
      this._lastForwardTap = now;
    }
    if (action === 'jump') {
      if (now - (this._lastJumpTap || 0) < 300 &&
          (this.isCreative() || this.isSpectator())) {
        this.setFlying(!this.isFlying());
        this.toast(this.isFlying() ? '🪽 飛行開啟' : '🪽 飛行關閉', '', '🪽');
        this._lastJumpTap = 0;
      } else {
        this._lastJumpTap = now;
      }
      if (this.player && this.player.onGround) this.stats.jumps++;
    }
    if (/^Digit[1-9]$/.test(code)) {
      this.selectSlot(Number(code.slice(5)) - 1);
      return;
    }
    switch (action) {
      case 'inventory':
        this._suppressPauseOnUnlock = true;
        this.openInventory(this.isCreative() ? 'creative' : 'inventory');
        break;
      case 'drop':
        this.dropHeld(ev.shiftKey);
        break;
      case 'swapOffhand':
        this.swapOffhand();
        break;
      case 'chat':
        ev.preventDefault();
        this._suppressPauseOnUnlock = true;
        this.openChat('');
        break;
      case 'command':
        ev.preventDefault();
        this._suppressPauseOnUnlock = true;
        this.openChat('/');
        break;
      case 'minimap':
        this.settings.showMinimap = !this.settings.showMinimap;
        saveSettings(this.settings);
        this.applySettings();
        this.updateMinimap(true);
        break;
      case 'camera':
        this.cameraMode = (this.cameraMode + 1) % 3;
        this.toast('視角：' + ['第一人稱', '第三人稱', '正面視角'][this.cameraMode], '', '🎥');
        break;
      case 'hideHud':
        this.hideHud = !this.hideHud;
        this.el.hud.classList.toggle('vx-hidden', this.hideHud);
        break;
      case 'screenshot':
        this.takeScreenshot();
        break;
      case 'debug':
        this.showDebug = !this.showDebug;
        this.el.debug.classList.toggle('vx-hidden', !this.showDebug);
        if (this.showDebug) this.updateDebug();
        break;
      default:
        if (code === 'Escape') this.openPause();
        if (code === 'KeyP') this.openPause();
        break;
    }
  };

  Session.prototype.onOverlayKey = function (ev, action) {
    var kind = this.overlay;
    var inventoryKinds = ['inventory', 'craft', 'furnace', 'chest', 'creative'];
    if (inventoryKinds.indexOf(kind) !== -1) {
      if (ev.code === 'Escape' || action === 'inventory') {
        ev.preventDefault();
        this.closeInventory();
        return;
      }
      if (/^Digit[1-9]$/.test(ev.code) && this.hoveredSlot) {
        var targetIdx = Number(ev.code.slice(5)) - 1;
        var slots = this.containerSlots(this.hoveredSlot.container);
        if (slots && this.hoveredSlot.container !== 'result') {
          var tmp = slots[this.hoveredSlot.index];
          slots[this.hoveredSlot.index] = this.inv[targetIdx];
          this.inv[targetIdx] = tmp;
          this.syncContainerBack(this.hoveredSlot.container);
          this.refreshInventoryUi();
        }
        return;
      }
      if (action === 'drop' && this.hoveredSlot) {
        var slots2 = this.containerSlots(this.hoveredSlot.container);
        if (slots2 && slots2[this.hoveredSlot.index]) {
          var stack = slots2[this.hoveredSlot.index];
          if (ev.shiftKey || stackCount(stack) <= 1) {
            this.dropStackEntity(stack);
            slots2[this.hoveredSlot.index] = null;
          } else {
            this.dropStackEntity(makeStack(stackId(stack), 1));
            stack.count = stackCount(stack) - 1;
          }
          this.syncContainerBack(this.hoveredSlot.container);
          this.refreshInventoryUi();
        }
      }
      return;
    }
    if (ev.code === 'Escape') {
      ev.preventDefault();
      if (kind === 'pause') {
        this.closeOverlay(true);
        this.lockPointer();
      } else if (['settings', 'stats', 'achievements', 'help'].indexOf(kind) !== -1 &&
          this.screen === 'game') {
        this.openPause();
      } else {
        this.closeOverlay(true);
      }
    }
  };

  Session.prototype.dropHeld = function (wholeStack) {
    var stack = this.heldStack();
    if (!stack) return;
    var drop;
    if (wholeStack || stackCount(stack) <= 1) {
      drop = stack;
      this.inv[this.selected] = null;
    } else {
      drop = makeStack(stackId(stack), 1);
      stack.count = stackCount(stack) - 1;
    }
    this.dropStackEntity(drop, true);
    this.renderHotbar();
  };

  Session.prototype.swapOffhand = function () {
    var held = this.heldStack();
    this.inv[this.selected] = this.offhand;
    this.offhand = held;
    if (this.player) this.player.offhand = this.offhand;
    this.audio.click();
    this.renderHotbar();
    this.selectedNameUntil = nowMs() + 1200;
    this.updateHud(true);
  };

  Session.prototype.pickBlock = function () {
    var target = this.currentTarget();
    if (!target || isAirId(target.id)) return;
    var id = target.id;
    for (var i = 0; i < 9; i++) {
      if (this.inv[i] && String(stackId(this.inv[i])) === String(id)) {
        this.selectSlot(i);
        return;
      }
    }
    if (this.isCreative()) {
      this.inv[this.selected] = makeStack(id, 64);
      this.renderHotbar();
      this.selectedNameUntil = nowMs() + 1400;
      this.updateHud(true);
      return;
    }
    for (var j = 9; j < 36; j++) {
      if (this.inv[j] && String(stackId(this.inv[j])) === String(id)) {
        var tmp = this.inv[this.selected];
        this.inv[this.selected] = this.inv[j];
        this.inv[j] = tmp;
        this.renderHotbar();
        this.selectedNameUntil = nowMs() + 1400;
        this.updateHud(true);
        return;
      }
    }
    this.toast('物品欄裡沒有', this.nameOf(id), '🎯');
  };

  Session.prototype.takeScreenshot = function () {
    if (!this.el.canvas || !this.el.canvas.toDataURL) return;
    var dataUrl;
    try {
      dataUrl = this.el.canvas.toDataURL('image/png');
    } catch (err) {
      this.toast('截圖失敗', String(err && err.message || err), '📸');
      return;
    }
    this.stats.screenshots++;
    var stamp = new Date();
    var name = 'voxelcraft-' + stamp.getFullYear() + pad2(stamp.getMonth() + 1) +
      pad2(stamp.getDate()) + '-' + pad2(stamp.getHours()) +
      pad2(stamp.getMinutes()) + pad2(stamp.getSeconds()) + '.png';
    var savedToVfs = false;
    if (fsAvailable()) {
      savedToVfs = fsWrite('/home/user/Pictures/' + name, dataUrl);
    }
    try {
      var a = document.createElement('a');
      a.href = dataUrl;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (err) { /* download may be blocked in sandbox */ }
    this.toast('📸 截圖已儲存', name + (savedToVfs ? '（含 VFS Pictures）' : ''), '📸');
    this.chatMessage('📸 截圖：' + name, 'system');
  };

  Session.prototype.bindTouchInput = function () {
    var self = this;
    var joystick = this.el.joystick;
    var knob = this.el.joystickKnob;
    function joystickPos(ev) {
      var rect = joystick.getBoundingClientRect();
      var cx = rect.left + rect.width / 2;
      var cy = rect.top + rect.height / 2;
      var dx = (ev.clientX - cx) / (rect.width / 2);
      var dy = (ev.clientY - cy) / (rect.height / 2);
      var len = Math.sqrt(dx * dx + dy * dy);
      if (len > 1) { dx /= len; dy /= len; }
      return { x: dx, y: dy };
    }
    this.on(joystick, 'touchstart', function (ev) {
      ev.preventDefault();
      var touch = ev.changedTouches[0];
      self.touchMove.id = touch.identifier;
      self.touchMove.active = true;
      var p = joystickPos(touch);
      self.touchMove.x = p.x;
      self.touchMove.y = p.y;
      knob.style.transform = 'translate(' + p.x * 34 + 'px,' + p.y * 34 + 'px)';
    }, { passive: false });
    this.on(joystick, 'touchmove', function (ev) {
      ev.preventDefault();
      for (var i = 0; i < ev.changedTouches.length; i++) {
        var touch = ev.changedTouches[i];
        if (touch.identifier !== self.touchMove.id) continue;
        var p = joystickPos(touch);
        self.touchMove.x = p.x;
        self.touchMove.y = p.y;
        knob.style.transform = 'translate(' + p.x * 34 + 'px,' + p.y * 34 + 'px)';
      }
    }, { passive: false });
    function joystickEnd(ev) {
      for (var i = 0; i < ev.changedTouches.length; i++) {
        if (ev.changedTouches[i].identifier === self.touchMove.id) {
          self.touchMove.active = false;
          self.touchMove.x = 0;
          self.touchMove.y = 0;
          self.touchMove.id = null;
          knob.style.transform = 'translate(0,0)';
        }
      }
    }
    this.on(joystick, 'touchend', joystickEnd);
    this.on(joystick, 'touchcancel', joystickEnd);
    /* Look drag on the right half of the canvas. */
    this.on(this.el.canvas, 'touchstart', function (ev) {
      if (self.screen !== 'game' || self.overlay) return;
      var touch = ev.changedTouches[0];
      var rect = self.root.getBoundingClientRect();
      if (touch.clientX - rect.left > rect.width * 0.35) {
        self.touchLook.id = touch.identifier;
        self.touchLook.lastX = touch.clientX;
        self.touchLook.lastY = touch.clientY;
        self.touchMode = true;
      }
    }, { passive: true });
    this.on(this.el.canvas, 'touchmove', function (ev) {
      if (self.screen !== 'game' || self.overlay || !self.player) return;
      for (var i = 0; i < ev.changedTouches.length; i++) {
        var touch = ev.changedTouches[i];
        if (touch.identifier !== self.touchLook.id) continue;
        ev.preventDefault();
        var sens = 0.0052 * self.settings.sensitivity;
        var yaw = playerYaw(self.player) - (touch.clientX - self.touchLook.lastX) * sens;
        var pitch = clamp(playerPitch(self.player) - (touch.clientY - self.touchLook.lastY) * sens * (self.settings.invertY ? -1 : 1), -1.55, 1.55);
        setPlayerLook(self.player, yaw, pitch);
        self.touchLook.lastX = touch.clientX;
        self.touchLook.lastY = touch.clientY;
      }
    }, { passive: false });
    this.on(this.el.canvas, 'touchend', function (ev) {
      for (var i = 0; i < ev.changedTouches.length; i++) {
        if (ev.changedTouches[i].identifier === self.touchLook.id) {
          self.touchLook.id = null;
        }
      }
    });
    this.qa('[data-touch]', this.el.touch).forEach(function (btn) {
      var action = btn.getAttribute('data-touch');
      btn.addEventListener('touchstart', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        self.audio.ensure();
        btn.classList.add('vx-touch-btn-active');
        if (action === 'jump') self.keys[self.keybindFor('jump')] = true;
        if (action === 'sneak') self.keys[self.keybindFor('sneak')] = true;
        if (action === 'break') {
          self.mouse.left = true;
          self.onPrimaryActionStart();
        }
        if (action === 'place') {
          self.mouse.right = true;
          self.onSecondaryActionStart();
        }
        if (action === 'inventory') {
          self.openInventory(self.isCreative() ? 'creative' : 'inventory');
        }
        if (action === 'pause') self.openPause();
      }, { passive: false });
      btn.addEventListener('touchend', function (ev) {
        ev.preventDefault();
        btn.classList.remove('vx-touch-btn-active');
        if (action === 'jump') self.keys[self.keybindFor('jump')] = false;
        if (action === 'sneak') self.keys[self.keybindFor('sneak')] = false;
        if (action === 'break') {
          self.mouse.left = false;
          self.resetMining();
        }
        if (action === 'place') {
          self.mouse.right = false;
          if (self.bowCharging) self.releaseBow();
        }
      }, { passive: false });
    });
    /* Tap hotbar slots on touch. */
    this.on(this.el.hotbar, 'touchstart', function (ev) {
      var slot = ev.target.closest ? ev.target.closest('[data-hotbar]') : null;
      if (slot) {
        ev.preventDefault();
        self.selectSlot(Number(slot.getAttribute('data-hotbar')));
      }
    }, { passive: false });
  };

  /* ================================================================
     16. World interaction: raycast, break / place / use, combat
     ================================================================ */

  Session.prototype.currentTarget = function () {
    if (!this.world || !this.player) return null;
    var eye = eyePos(this.player);
    var dir = lookDirection(playerYaw(this.player), playerPitch(this.player));
    var reach = this.isCreative() ? 7 : 5.5;
    if (hasApi('raycast')) {
      var res = callApi(V.raycast, {
        world: this.world, origin: eye, eye: eye, from: eye, pos: eye,
        dir: dir, direction: dir, look: dir,
        maxDist: reach, reach: reach, distance: reach,
        player: this.player, session: this
      }, [this.world, eye, dir, reach]);
      if (res.ok) {
        if (res.value === null) return null;
        var hit = this.normalizeHit(res.value);
        if (hit) return hit;
      }
    }
    return this.raycastLocal(eye, dir, reach);
  };

  Session.prototype.normalizeHit = function (hit) {
    if (!hit || typeof hit !== 'object') return null;
    var x = hit.x != null ? hit.x : hit.bx;
    var y = hit.y != null ? hit.y : hit.by;
    var z = hit.z != null ? hit.z : hit.bz;
    if (hit.blockPos) {
      x = hit.blockPos.x; y = hit.blockPos.y; z = hit.blockPos.z;
    }
    if (x == null || y == null || z == null) return null;
    var id = hit.id != null ? hit.id
      : hit.block != null ? hit.block
      : worldGetBlock(this.world, x, y, z);
    if (isAirId(id)) return null;
    var nx = 0, ny = 0, nz = 0;
    if (hit.nx != null || hit.ny != null || hit.nz != null) {
      nx = hit.nx || 0; ny = hit.ny || 0; nz = hit.nz || 0;
    } else if (hit.normal) {
      nx = hit.normal.x || 0; ny = hit.normal.y || 0; nz = hit.normal.z || 0;
    } else if (hit.face) {
      var faces = {
        top: [0, 1, 0], up: [0, 1, 0], bottom: [0, -1, 0], down: [0, -1, 0],
        north: [0, 0, -1], south: [0, 0, 1], east: [1, 0, 0], west: [-1, 0, 0],
        px: [1, 0, 0], nx: [-1, 0, 0], py: [0, 1, 0], ny: [0, -1, 0],
        pz: [0, 0, 1], nz: [0, 0, -1]
      };
      var f = faces[String(hit.face).toLowerCase()] || [0, 1, 0];
      nx = f[0]; ny = f[1]; nz = f[2];
    } else {
      ny = 1;
    }
    return {
      x: Math.floor(x), y: Math.floor(y), z: Math.floor(z),
      id: id, nx: nx, ny: ny, nz: nz,
      dist: hit.dist != null ? hit.dist : hit.distance
    };
  };

  Session.prototype.raycastLocal = function (eye, dir, reach) {
    var x = Math.floor(eye.x);
    var y = Math.floor(eye.y);
    var z = Math.floor(eye.z);
    var stepX = dir.x > 0 ? 1 : -1;
    var stepY = dir.y > 0 ? 1 : -1;
    var stepZ = dir.z > 0 ? 1 : -1;
    function tDelta(component) {
      return component === 0 ? Infinity : Math.abs(1 / component);
    }
    function tMax(pos, component, cell, step) {
      if (component === 0) return Infinity;
      var boundary = step > 0 ? cell + 1 - pos : pos - cell;
      return boundary / Math.abs(component);
    }
    var tdX = tDelta(dir.x), tdY = tDelta(dir.y), tdZ = tDelta(dir.z);
    var tmX = tMax(eye.x, dir.x, x, stepX);
    var tmY = tMax(eye.y, dir.y, y, stepY);
    var tmZ = tMax(eye.z, dir.z, z, stepZ);
    var nx = 0, ny = 0, nz = 0;
    var t = 0;
    for (var i = 0; i < 128; i++) {
      var id = worldGetBlock(this.world, x, y, z);
      if (!isAirId(id) && this.blockName(id) !== 'water' && this.blockName(id) !== 'lava') {
        if (t > 0 || i > 0) {
          return { x: x, y: y, z: z, id: id, nx: nx, ny: ny, nz: nz, dist: t };
        }
      }
      if (tmX < tmY && tmX < tmZ) {
        x += stepX; t = tmX; tmX += tdX;
        nx = -stepX; ny = 0; nz = 0;
      } else if (tmY < tmZ) {
        y += stepY; t = tmY; tmY += tdY;
        nx = 0; ny = -stepY; nz = 0;
      } else {
        z += stepZ; t = tmZ; tmZ += tdZ;
        nx = 0; ny = 0; nz = -stepZ;
      }
      if (t > reach) return null;
    }
    return null;
  };

  Session.prototype.raycastEntity = function () {
    if (!this.world || !this.player) return null;
    var eye = eyePos(this.player);
    var dir = lookDirection(playerYaw(this.player), playerPitch(this.player));
    var reach = this.isCreative() ? 6 : 4.5;
    if (hasApi('raycastEntity')) {
      var res = callApi(V.raycastEntity, {
        world: this.world, entities: (this.world && this.world.entities) || [], origin: eye, eye: eye, dir: dir, direction: dir, maxDist: reach, reach: reach, player: this.player, session: this
      }, [this.world, eye, dir, reach]);
      if (res.ok && res.value) {
        var mob = res.value.mob || res.value.entity || res.value;
        if (mob && typeof mob === 'object') {
          return { mob: mob, dist: res.value.dist || res.value.distance || 2 };
        }
      }
    }
    var mobs = this.allMobs();
    var best = null;
    var bestDist = reach;
    mobs.forEach(function (mob) {
      if (!mob || mob.dead) return;
      var mp = playerPos(mob);
      var cx = mp.x, cy = mp.y + 0.9, cz = mp.z;
      var vx = cx - eye.x, vy = cy - eye.y, vz = cz - eye.z;
      var dist = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (dist > reach || dist === 0) return;
      var dot = (vx * dir.x + vy * dir.y + vz * dir.z) / dist;
      var threshold = dist < 1.6 ? 0.55 : 0.86;
      if (dot > threshold && dist < bestDist) {
        best = mob;
        bestDist = dist;
      }
    });
    return best ? { mob: best, dist: bestDist } : null;
  };

  Session.prototype.spawnParticles = function (x, y, z, color, count) {
    var amount = Math.round((count || 14) * this.settings.particles);
    if (amount <= 0) return;
    if (this.renderer && typeof this.renderer.spawnParticles === 'function') {
      try {
        if (fnParamNames(this.renderer.spawnParticles).indexOf('type') !== -1) {
          this.renderer.spawnParticles('block', x, y, z, amount, { color: color });
        } else {
          this.renderer.spawnParticles(x, y, z, color, amount);
        }
        return;
      } catch (err) { /* fall through */ }
    }
    if (hasApi('spawnParticles')) {
      callApi(V.spawnParticles, {
        world: this.world, renderer: this.renderer, type: 'block', n: amount, opts: { color: color }, x: x, y: y, z: z, pos: { x: x, y: y, z: z }, color: color, count: amount, session: this
      }, [this.world, x, y, z, color, amount]);
    }
  };

  Session.prototype.spawnParticlesAtPlayer = function (color, count) {
    var pos = playerPos(this.player);
    this.spawnParticles(pos.x, pos.y + 1.2, pos.z, color, count);
  };

  Session.prototype.spawnItemEntity = function (stack, x, y, z, scatter) {
    if (!stack || stackId(stack) == null) return null;
    var pos = playerPos(this.player);
    var entity = {
      type: 'item',
      stack: cloneStack(stack),
      pos: {
        x: x != null ? x : pos.x,
        y: y != null ? y : pos.y + 1.2,
        z: z != null ? z : pos.z
      },
      vel: {
        x: scatter ? (Math.random() - 0.5) * 3 : 0,
        y: scatter ? 3.5 : 1.5,
        z: scatter ? (Math.random() - 0.5) * 3 : 0
      },
      age: 0,
      pickupDelay: scatter ? 14 : 8
    };
    if (scatter && x == null) {
      var dir = lookDirection(playerYaw(this.player), 0);
      entity.vel.x = dir.x * 4;
      entity.vel.z = dir.z * 4;
      entity.vel.y = 2.2;
    }
    this.itemEntities.push(entity);
    if (this.world && Array.isArray(this.world.entities)) {
      /* Keep sibling entity list aware without duplicating ownership. */
      entity._mirrored = true;
    }
    return entity;
  };

  Session.prototype.dropStackEntity = function (stack, toss) {
    return this.spawnItemEntity(stack, null, null, null, !!toss);
  };

  Session.prototype.spawnXpOrbs = function (amount, x, y, z) {
    var remaining = Math.max(0, Math.floor(amount || 0));
    while (remaining > 0) {
      var value = remaining >= 10 ? 10 : remaining >= 5 ? 5 : remaining;
      remaining -= value;
      this.xpOrbs.push({
        type: 'xp',
        value: value,
        pos: { x: x, y: y, z: z },
        vel: {
          x: (Math.random() - 0.5) * 2.4,
          y: 2.6 + Math.random() * 1.6,
          z: (Math.random() - 0.5) * 2.4
        },
        age: 0
      });
    }
  };

  Session.prototype.miningSeconds = function (target) {
    var held = this.heldStack();
    if (hasApi('miningTime')) {
      var res = callApi(V.miningTime, {
        block: target.id, blockId: target.id, id: target.id, tool: held, toolItem: held, held: held, item: held, player: this.player, world: this.world,
        x: target.x, y: target.y, z: target.z, session: this
      }, [target.id, held]);
      if (res.ok && isFinite(Number(res.value)) && Number(res.value) >= 0) {
        var v = Number(res.value);
        /* Sibling may report ticks instead of seconds. */
        return v > 30 ? v / 20 : v;
      }
    }
    var def = this.defOf(target.id);
    var hardness = def.hardness != null ? def.hardness : 1.2;
    var id = this.blockName(target.id);
    if (/leaves|torch|wheat_crop|flower|grass/.test(id) && id !== 'grass') hardness = 0.12;
    if (/dirt|sand|gravel|clay|snow/.test(id)) hardness = 0.45;
    if (/log|planks|wood|crafting|chest|bookshelf|door|fence/.test(id)) hardness = 1.6;
    if (/stone|cobblestone|brick|furnace/.test(id)) hardness = 2.2;
    if (/_ore/.test(id)) hardness = 3.2;
    if (id === 'obsidian') hardness = 14;
    if (id === 'bedrock') return Infinity;
    var toolDef = this.heldDef();
    var speed = 1;
    if (toolDef && toolDef.tier) speed = 1 + toolDef.tier * 1.15;
    if (!this.canHarvestBlock(target)) speed *= 0.45;
    return Math.max(0.08, hardness / speed);
  };

  Session.prototype.canHarvestBlock = function (target) {
    var held = this.heldStack();
    if (hasApi('canHarvest') && /block/i.test(fnParamNames(V.canHarvest).join(','))) { var res = callApi(V.canHarvest, { blockId: target.id, toolItem: held,
        block: target.id, id: target.id, tool: held, held: held,
        player: this.player, world: this.world, session: this
      }, [target.id, held]);
      if (res.ok && typeof res.value === 'boolean') return res.value;
    }
    var id = this.blockName(target.id);
    var heldId = held ? String(stackId(held)) : '';
    if (id === 'diamond_ore' || id === 'gold_ore' || id === 'redstone_ore') {
      return /iron_pickaxe|diamond_pickaxe/.test(heldId);
    }
    if (id === 'iron_ore' || id === 'lapis_ore' || id === 'emerald_ore') {
      return /pickaxe/.test(heldId) && heldId !== 'wooden_pickaxe';
    }
    if (/_ore|stone|cobblestone|brick|furnace|obsidian/.test(id)) {
      return /pickaxe/.test(heldId);
    }
    return true;
  };

  Session.prototype.computeDropsLocal = function (target) {
    var id = this.blockName(target.id); if (hasApi('computeDrops')) {
      var res = callApi(V.computeDrops, {
        block: target.id, blockId: target.id, id: target.id, tool: this.heldStack(), toolItem: this.heldStack(), held: this.heldStack(), player: this.player, world: this.world,
        x: target.x, y: target.y, z: target.z, session: this
      }, [target.id, this.heldStack()]);
      if (res.ok && Array.isArray(res.value) && res.value.length) { return res.value.map(function (d) {
          return typeof d === 'object' ? cloneStack(d) : makeStack(d, 1);
        }).filter(Boolean);
      }
    }
    if (!this.canHarvestBlock(target)) return [];
    var dropMap = {
      grass: 'dirt', stone: 'cobblestone', coal_ore: 'coal',
      diamond_ore: 'diamond', redstone_ore: 'redstone',
      lapis_ore: 'lapis', emerald_ore: 'emerald',
      glowstone: 'glowstone', wheat_crop: 'wheat',
      glass: null, bedrock: null, water: null, lava: null,
      oak_leaves: Math.random() < 0.12 ? 'apple' :
        Math.random() < 0.08 ? 'oak_log' : null
    };
    if (id in dropMap) {
      return dropMap[id] ? [makeStack(dropMap[id], id === 'redstone_ore' ? 4 : 1)] : [];
    }
    return [makeStack(target.id, 1)];
  };

  Session.prototype.resetMining = function () {
    this.mining = { key: null, progress: 0, x: 0, y: 0, z: 0, id: null };
    if (this.el.crack) this.el.crack.classList.add('vx-hidden');
  };

  Session.prototype.onPrimaryActionStart = function () {
    if (this.screen !== 'game' || this.overlay || this.chatOpen) return;
    var entityHit = this.raycastEntity();
    if (entityHit) {
      this.attackEntity(entityHit.mob, entityHit.dist);
      return;
    }
    this.audio.swing();
    if (this.isCreative()) {
      var target = this.currentTarget();
      if (target) this.breakBlock(target, true);
    }
  };

  Session.prototype.updateMining = function (dt) {
    if (!this.mouse.left || this.overlay || this.chatOpen || this.screen !== 'game') {
      if (!this.mouse.left) this.resetMining();
      return;
    }
    if (this.isSpectator() || this.mode() === 'adventure') return;
    var entityHit = this.raycastEntity();
    if (entityHit) {
      this.resetMining();
      if (this.attackCooldown <= 0) this.attackEntity(entityHit.mob, entityHit.dist);
      return;
    }
    var target = this.currentTarget();
    if (!target) {
      this.resetMining();
      return;
    }
    if (this.isCreative()) {
      if (this.placeCooldown <= 0) {
        this.breakBlock(target, true);
        this.placeCooldown = 0.22;
      }
      return;
    }
    var key = target.x + ',' + target.y + ',' + target.z;
    if (this.mining.key !== key) {
      this.mining = {
        key: key, progress: 0,
        x: target.x, y: target.y, z: target.z, id: target.id
      };
    }
    var seconds = this.miningSeconds(target);
    if (!isFinite(seconds)) {
      this.el.crack.classList.remove('vx-hidden');
      this.el.crackFill.style.width = '4%';
      return;
    }
    this.mining.progress += dt / seconds;
    this.el.crack.classList.remove('vx-hidden');
    this.el.crackFill.style.width =
      Math.round(clamp(this.mining.progress, 0, 1) * 100) + '%';
    if (this.tickCount % 5 === 0) {
      this.audio.digTick(target.id);
      var def = this.defOf(target.id);
      this.spawnParticles(target.x + 0.5, target.y + 0.5, target.z + 0.5,
        (def && def.color) || '#aaaaaa', 3);
    }
    if (this.mining.progress >= 1) {
      this.breakBlock(target, false);
      this.resetMining();
    }
  };

  Session.prototype.breakBlock = function (target, creative) {
    var id = worldGetBlock(this.world, target.x, target.y, target.z);
    if (isAirId(id)) return false;
    if (this.blockName(id) === 'bedrock' && !creative) {
      this.toast('基岩無法挖掘', '', '🪨');
      return false;
    }
    var drops = creative ? [] : this.computeDropsLocal(
      { x: target.x, y: target.y, z: target.z, id: id });
    worldSetBlock(this.world, target.x, target.y, target.z, 'air');
    this.audio.breakBlock(id);
    var def = this.defOf(id);
    this.spawnParticles(target.x + 0.5, target.y + 0.5, target.z + 0.5,
      (def && def.color) || '#aaaaaa', 22);
    this.stats.blocksMined++;
    var self = this;
    drops.forEach(function (drop) {
      self.spawnItemEntity(drop, target.x + 0.5, target.y + 0.6, target.z + 0.5, true);
      self.onItemObtained(stackId(drop));
    });
    if (!creative) {
      var xpMap = {
        coal_ore: 2, diamond_ore: 7, emerald_ore: 7, lapis_ore: 5,
        redstone_ore: 5, spawner: 20
      };
      var blockKey = this.blockName(id); if (xpMap[blockKey]) { this.spawnXpOrbs(xpMap[blockKey],
          target.x + 0.5, target.y + 0.7, target.z + 0.5);
      }
      this.damageHeldTool();
      if (this.blockName(id) === 'wheat_crop') this.unlockAchievement('farmer');
    }
    /* Falling sand/gravel above. */
    this.checkFallingBlocks(target.x, target.y + 1, target.z);
    this.notifyRedstone(target.x, target.y, target.z);
    this.checkLocalAchievements();
    return true;
  };

  Session.prototype.checkFallingBlocks = function (x, y, z) {
    for (var yy = y; yy < y + 12; yy++) {
      var id = worldGetBlock(this.world, x, yy, z);
      var key = this.blockName(id); if (key !== 'sand' && key !== 'gravel' && key !== 'sand_block') break;
      worldSetBlock(this.world, x, yy, z, 'air');
      this.fallingBlocks.push({
        type: 'falling',
        id: id,
        pos: { x: x + 0.5, y: yy, z: z + 0.5 },
        vel: { x: 0, y: 0, z: 0 }
      });
    }
  };

  Session.prototype.notifyRedstone = function (x, y, z) {
    if (hasApi('updateRedstone')) {
      callApi(V.updateRedstone, {
        world: this.world, x: x, y: y, z: z,
        pos: { x: x, y: y, z: z }, session: this
      }, [this.world, x, y, z]);
    }
  };

  Session.prototype.isReplaceable = function (id) {
    var key = this.blockName(id);
    return isAirId(id) || key === 'water' || key === 'lava' ||
      key === 'wheat_crop' || key === 'snow' && false;
  };

  Session.prototype.placementMeta = function (id, target) {
    var yaw = ((compassDeg(this.player) % 360) + 360) % 360;
    var facing = Math.round(yaw / 90) % 4;
    var key = String(id);
    if (/door|piston|repeater|stairs|furnace|chest|pumpkin/.test(key)) {
      return { facing: facing, rotation: facing };
    }
    if (/slab/.test(key)) {
      return { half: target && target.ny < 0 ? 'top' : 'bottom' };
    }
    if (/log/.test(key)) {
      return { axis: target && Math.abs(target.ny) === 1 ? 'y' :
        Math.abs(target.nx) === 1 ? 'x' : 'z' };
    }
    return null;
  };

  Session.prototype.onSecondaryActionStart = function () {
    if (this.screen !== 'game' || this.overlay || this.chatOpen) return;
    var held = this.heldStack();
    var heldId = held ? String(stackId(held)) : '';
    var sneaking = this.keys[this.keybindFor('sneak')];
    var target = this.currentTarget();
    if (target && !sneaking && this.interactBlock(target)) return;
    if (heldId === 'bow') {
      if (this.isCreative() || this.countInInventory('arrow') > 0) {
        this.bowCharging = true;
        this.bowCharge = 0;
      } else {
        this.toast('沒有箭', '合成一些箭再拉弓', '🏹');
      }
      return;
    }
    var def = this.heldDef();
    if (def && ((def.food != null && def.food > 0) || heldId === 'milk_bucket')) {
      this.eatProgress = 0.0001;
      return;
    }
    if (heldId === 'flint_and_steel' && target) {
      if (this.blockName(target.id) === 'tnt') {
        this.igniteTnt(target.x, target.y, target.z);
        this.damageHeldTool();
        return;
      }
      this.audio.lever(true);
      this.spawnParticles(target.x + 0.5, target.y + 1, target.z + 0.5, '#f2a13c', 16);
      this.damageHeldTool();
      return;
    }
    if (heldId === 'bucket' && target) {
      var key = this.blockName(target.id);
      if (key === 'water' || key === 'lava') {
        worldSetBlock(this.world, target.x, target.y, target.z, 'air');
        this.inv[this.selected] = makeStack(key + '_bucket', 1);
        this.audio.splash(false);
        this.renderHotbar();
        return;
      }
    }
    if ((heldId === 'water_bucket' || heldId === 'lava_bucket') && target) {
      var px = target.x + target.nx;
      var py = target.y + target.ny;
      var pz = target.z + target.nz;
      if (this.isReplaceable(worldGetBlock(this.world, px, py, pz))) {
        worldSetBlock(this.world, px, py, pz,
          heldId === 'water_bucket' ? 'water' : 'lava');
        if (!this.isCreative()) this.inv[this.selected] = makeStack('bucket', 1);
        this.audio.splash(false);
        this.renderHotbar();
        return;
      }
    }
    if (heldId === 'wheat_seeds' && target &&
        this.blockName(target.id) === 'farmland') {
      var above = worldGetBlock(this.world, target.x, target.y + 1, target.z);
      if (isAirId(above)) {
        worldSetBlock(this.world, target.x, target.y + 1, target.z, 'wheat_crop');
        if (!this.isCreative()) this.consumeHeld(1);
        this.audio.placeBlock('wheat_crop');
        return;
      }
    }
    if (/hoe/.test(heldId) && target &&
        (this.blockName(target.id) === 'grass' || this.blockName(target.id) === 'dirt')) {
      worldSetBlock(this.world, target.x, target.y, target.z, 'farmland');
      this.audio.digTick('dirt');
      this.damageHeldTool();
      return;
    }
    if (heldId === 'shears' && target && this.blockName(target.id) === 'oak_leaves') {
      this.breakBlock(target, false);
      return;
    }
    this.tryPlaceBlock();
  };

  Session.prototype.interactBlock = function (target) {
    var key = this.blockName(target.id);
    var pos = { x: target.x, y: target.y, z: target.z };
    if (key === 'crafting_table') {
      this._suppressPauseOnUnlock = true;
      this.openInventory('craft', { pos: pos });
      return true;
    }
    if (key === 'furnace') {
      this._suppressPauseOnUnlock = true;
      this.openInventory('furnace', { pos: pos });
      return true;
    }
    if (key === 'chest' || key === 'trapped_chest' || key === 'barrel') {
      this._suppressPauseOnUnlock = true;
      this.openInventory('chest', { pos: pos });
      return true;
    }
    if (key === 'bed') {
      this.sleepInBed(pos);
      return true;
    }
    if (key === 'door' || key === 'iron_door' || key === 'trapdoor' ||
        key === 'fence_gate') {
      var entity = this.getBlockEntity(pos, 'door');
      var open = !(entity && entity.open);
      if (entity) entity.open = open;
      // Mirror open state into block meta: bit0 (redstone) + bit2 (render/physics).
      try {
        if (this.world && this.world.getMeta && this.world.setMeta) {
          var dm = this.world.getMeta(pos.x, pos.y, pos.z) | 0;
          dm = open ? (dm | 1 | 4) : (dm & ~1 & ~4);
          this.world.setMeta(pos.x, pos.y, pos.z, dm);
          if (this.world.markDirty) this.world.markDirty(pos.x, pos.y, pos.z);
        }
      } catch (e) { /* meta mirror is best-effort */ }
      this.audio.door(open);
      this.chatMessage(open ? '🚪 門打開了' : '🚪 門關上了', 'system');
      this.notifyRedstone(pos.x, pos.y, pos.z);
      return true;
    }
    if (key === 'lever') {
      var on = false;
      if (hasApi('toggleLever')) {
        var res = callApi(V.toggleLever, {
          world: this.world, x: pos.x, y: pos.y, z: pos.z, pos: pos,
          session: this
        }, [this.world, pos.x, pos.y, pos.z]);
        if (res.ok && typeof res.value === 'boolean') on = res.value;
      }
      var leverEntity = this.getBlockEntity(pos, 'lever');
      if (leverEntity) {
        leverEntity.on = !leverEntity.on;
        on = leverEntity.on;
      }
      this.audio.lever(on);
      this.spawnParticles(pos.x + 0.5, pos.y + 0.7, pos.z + 0.5,
        on ? '#ff5a4a' : '#8a8a8a', 8);
      this.unlockAchievement('redstone');
      this.notifyRedstone(pos.x, pos.y, pos.z);
      return true;
    }
    if (key === 'button' || key === 'stone_button' || key === 'wooden_button') {
      this.audio.button();
      this.spawnParticles(pos.x + 0.5, pos.y + 0.6, pos.z + 0.5, '#ff5a4a', 6);
      this.unlockAchievement('redstone');
      this.notifyRedstone(pos.x, pos.y, pos.z);
      return true;
    }
    if (key === 'repeater' || key === 'comparator') {
      this.audio.lever(true);
      this.chatMessage('🔴 ' + this.nameOf(key) + ' 延遲已調整（示意）', 'system');
      this.unlockAchievement('redstone');
      this.notifyRedstone(pos.x, pos.y, pos.z);
      return true;
    }
    if (key === 'enchanting_table') {
      this.enchantHeldItem();
      return true;
    }
    if (key === 'anvil') {
      this.repairHeldItem();
      return true;
    }
    if (key === 'brewing_stand') {
      this.toast('釀造台（示意）', '藥水釀造尚未實作完整流程', '⚗️');
      return true;
    }
    if (key === 'tnt') {
      var held = this.heldStack();
      if (held && String(stackId(held)) === 'flint_and_steel') {
        this.igniteTnt(pos.x, pos.y, pos.z);
        this.damageHeldTool();
        return true;
      }
      return false;
    }
    if (key === 'cake') {
      setNumField(this.player, ['hunger', 'food'],
        Math.min(20, this.playerHunger() + 2));
      this.audio.eat();
      this.stats.foodEaten++;
      this.updateHud(true);
      return true;
    }
    return false;
  };

  Session.prototype.sleepInBed = function (pos) {
    var info = this.timeInfo();
    if (info.isDay && !this.isCreative()) {
      this.toast('只能在夜晚睡覺', '等天黑再來吧', '🛏️');
      return;
    }
    this.spawnPoint = { x: pos.x + 0.5, y: pos.y + 1, z: pos.z + 0.5 };
    setWorldTime(this.world, 0.02);
    setWorldWeather(this.world, 'clear');
    this.healPlayer(4);
    this.audio.respawn();
    this.unlockAchievement('sweet_dreams');
    this.chatMessage('🌅 睡了一覺，天亮了。重生點已設定。', 'system');
    this.saveGame('sleep', true);
    this.updateHud(true);
  };

  Session.prototype.enchantHeldItem = function () {
    var held = this.heldStack();
    if (!held) {
      this.toast('附魔台（示意）', '手持工具或武器再點附魔台', '✨');
      return;
    }
    var level = this.playerLevel();
    if (level < 1 && !this.isCreative()) {
      this.toast('經驗等級不足', '附魔需要至少 1 級（示意）', '✨');
      return;
    }
    var enchants = ['鋒利', '效率', '耐久', '保護', '力量', '幸運'];
    var name = enchants[Math.floor(Math.random() * enchants.length)];
    if (!Array.isArray(held.enchants)) held.enchants = [];
    held.enchants.push({ name: name, level: 1 + Math.floor(Math.random() * 3) });
    if (!this.isCreative()) {
      setNumField(this.player, ['xpLevel', 'level'], Math.max(0, level - 1));
    }
    this.audio.levelUp();
    this.spawnParticlesAtPlayer('#b48aff', 34);
    this.unlockAchievement('enchanter');
    this.toast('附魔完成（示意）', this.nameOf(stackId(held)) + ' · ' + name, '✨');
    this.renderHotbar();
    this.updateHud(true);
  };

  Session.prototype.repairHeldItem = function () {
    var held = this.heldStack();
    if (!held || !held.damage) {
      this.toast('鐵砧', '手持損壞的工具可修復（示意）', '🔨');
      return;
    }
    held.damage = 0;
    var def = this.defOf(stackId(held));
    if (def && def.maxDurability) held.durability = def.maxDurability;
    this.audio.breakBlock('iron_ingot');
    this.toast('修復完成（示意）', def ? def.name : '', '🔨');
    this.renderHotbar();
  };

  Session.prototype.tryPlaceBlock = function () {
    var held = this.heldStack();
    if (!held) return false;
    var def = this.defOf(stackId(held));
    var isBlock = def && (def.kind === 'block' || def.isBlock || def.block ||
      this.catalog.blocks[String(stackId(held))]);
    if (!isBlock) return false;
    var target = this.currentTarget();
    if (!target) return false;
    var px = target.x + target.nx;
    var py = target.y + target.ny;
    var pz = target.z + target.nz;
    var existing = worldGetBlock(this.world, px, py, pz);
    if (!this.isReplaceable(existing)) return false;
    var id = String(stackId(held));
    if ((id === 'torch' || id === 'ladder' || id === 'lever' || id === 'button') &&
        target.ny === 0 && isAirId(worldGetBlock(this.world, px, py - 1, pz)) &&
        id === 'torch') {
      /* Torches need support below or a wall; wall target is fine. */
    }
    if ((id === 'wheat_crop' || id === 'flower') &&
        this.blockName(worldGetBlock(this.world, px, py - 1, pz)) !== 'farmland' &&
        this.blockName(worldGetBlock(this.world, px, py - 1, pz)) !== 'grass' &&
        this.blockName(worldGetBlock(this.world, px, py - 1, pz)) !== 'dirt') {
      this.toast('需要耕地或泥土支撐', this.nameOf(id), '🌱');
      return false;
    }
    if ((id === 'sand' || id === 'gravel') &&
        isAirId(worldGetBlock(this.world, px, py - 1, pz))) {
      worldSetBlock(this.world, px, py, pz, id);
      this.checkFallingBlocks(px, py, pz);
    } else {
      worldSetBlock(this.world, px, py, pz, stackId(held),
        this.placementMeta(id, target));
    }
    this.audio.placeBlock(id);
    this.stats.blocksPlaced++;
    if (id === 'crafting_table') this.unlockAchievement('craft_table');
    if (id === 'furnace') this.unlockAchievement('hot_topic');
    if (/redstone|lever|button|piston|repeater/.test(id)) {
      this.notifyRedstone(px, py, pz);
    }
    if (!this.isCreative()) this.consumeHeld(1);
    this.placeCooldown = 0.24;
    this.checkLocalAchievements();
    return true;
  };

  Session.prototype.igniteTnt = function (x, y, z) {
    worldSetBlock(this.world, x, y, z, 'air');
    this.tntList.push({
      type: 'tnt',
      pos: { x: x + 0.5, y: y, z: z + 0.5 },
      vel: { x: 0, y: 2.4, z: 0 },
      fuse: 80
    });
    var pos = playerPos(this.player);
    this.audio.fuse(dist3(pos.x, pos.y, pos.z, x, y, z));
    this.chatMessage('🧨 TNT 已點燃，快跑！', 'system');
  };

  Session.prototype.explode = function (x, y, z, power) {
    power = power || 4;
    var pos = playerPos(this.player);
    var dist = dist3(pos.x, pos.y, pos.z, x, y, z);
    this.audio.explosion(dist);
    this.spawnParticles(x, y + 0.5, z, '#f2a13c', 60);
    this.spawnParticles(x, y + 0.5, z, '#5a5a5a', 40);
    var radius = Math.ceil(power);
    for (var dx = -radius; dx <= radius; dx++) {
      for (var dy = -radius; dy <= radius; dy++) {
        for (var dz = -radius; dz <= radius; dz++) {
          var d = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (d > power) continue;
          var bx = Math.floor(x + dx);
          var by = Math.floor(y + dy);
          var bz = Math.floor(z + dz);
          var id = worldGetBlock(this.world, bx, by, bz);
          if (isAirId(id) || this.blockName(id) === 'bedrock' ||
              this.blockName(id) === 'obsidian') continue;
          if (Math.random() < 0.72 - d * 0.08) {
            worldSetBlock(this.world, bx, by, bz, 'air');
            if (Math.random() < 0.3) {
              var drops = this.computeDropsLocal({ x: bx, y: by, z: bz, id: id });
              var self = this;
              drops.forEach(function (drop) {
                self.spawnItemEntity(drop, bx + 0.5, by + 0.5, bz + 0.5, true);
              });
            }
            this.checkFallingBlocks(bx, by + 1, bz);
          }
        }
      }
    }
    if (dist < power * 2.2) {
      var damage = Math.max(0, Math.round((1 - dist / (power * 2.2)) * 22));
      if (damage > 0) this.damagePlayerLocal(damage, 'explosion');
      if (this.player && this.player.vel) {
        var dirx = pos.x - x;
        var dirz = pos.z - z;
        var len = Math.max(0.4, Math.sqrt(dirx * dirx + dirz * dirz));
        this.player.vel.x += dirx / len * 7;
        this.player.vel.y += 5;
        this.player.vel.z += dirz / len * 7;
      }
    }
    this.damageMobsInRadius(x, y, z, power * 2.2, 24, 'explosion');
  };

  Session.prototype.damageMobsInRadius = function (x, y, z, radius, maxDamage, cause) {
    if (!this.world) return; var self = this; this.allMobs().slice().forEach(function (mob) {
      var mp = playerPos(mob);
      var d = dist3(mp.x, mp.y, mp.z, x, y, z);
      if (d < radius) {
        var damage = Math.max(1, Math.round(maxDamage * (1 - d / radius)));
        self.damageMob(mob, damage, cause, null);
      }
    });
  };

  Session.prototype.attackEntity = function (mob, dist) {
    if (this.attackCooldown > 0) return;
    this.attackCooldown = 0.45;
    var def = this.heldDef();
    var baseDamage = def && def.damage != null ? def.damage : 1;
    var falling = this.player && !this.player.onGround &&
      this.player.vel && this.player.vel.y < -0.5;
    var crit = !!falling;
    var damage = baseDamage * (crit ? 1.5 : 1);
    var dir = lookDirection(playerYaw(this.player), 0);
    this.audio.swing();
    if (crit) {
      this.audio.crit();
      var mp = playerPos(mob);
      this.spawnParticles(mp.x, mp.y + 1.1, mp.z, '#ffe98a', 18);
      this.chatMessage('💥 暴擊！', 'system');
    }
    this.damageMob(mob, damage, 'player', dir);
    this.damageHeldTool();
    void dist;
  };

  Session.prototype.damageMob = function (mob, damage, cause, knockDir) {
    if (!mob || mob.dead) return;
    var mp = playerPos(mob);
    var pos = playerPos(this.player);
    var dist = dist3(pos.x, pos.y, pos.z, mp.x, mp.y, mp.z);
    var kind = mob.type || mob.kind || mob.id || 'mob';
    this.audio.mobHurt(kind, dist);
    this.spawnParticles(mp.x, mp.y + 1, mp.z, '#c03a2a', 10);
    var handled = false;
    if (hasApi('damageMob')) {
      var before = numField(mob, ['health', 'hp'], 20);
      var res = callApi(V.damageMob, {
        mob: mob, entity: mob, amount: damage, damage: damage, cause: cause, source: cause, attacker: this.player, world: this.world, player: this.player, session: this
      }, [mob, damage, cause]);
      handled = res.ok && numField(mob, ['health', 'hp'], 20) < before;
    }
    if (!handled) {
      setNumField(mob, ['health', 'hp'],
        numField(mob, ['health', 'hp'], 20) - damage);
    }
    this.stats.damageDealt += damage;
    if (knockDir) {
      if (!mob.vel && !mob.velocity) mob.vel = { x: 0, y: 0, z: 0 };
      var vel = mob.vel || mob.velocity;
      vel.x = (vel.x || 0) + knockDir.x * 6.5;
      vel.y = Math.max(vel.y || 0, 3.6);
      vel.z = (vel.z || 0) + knockDir.z * 6.5;
      if (mob.pos) {
        mob.pos.x += knockDir.x * 0.35;
        mob.pos.z += knockDir.z * 0.35;
      }
    }
    if (mob.boss || /dragon|wither|boss/.test(String(kind))) {
      this.boss = {
        name: mob.name || (String(kind) + '（示意）'),
        health: Math.max(0, numField(mob, ['health', 'hp'], 0)),
        max: numField(mob, ['maxHealth', 'maxHp'], 200)
      };
    }
    if (numField(mob, ['health', 'hp'], 20) <= 0 && !mob.dead) {
      mob.dead = true;
      this.stats.mobsKilled++;
      this.audio.mobDeath(kind, dist);
      this.spawnParticles(mp.x, mp.y + 0.8, mp.z, '#e8e8e8', 24);
      var drops = this.mobDrops(kind);
      var self = this;
      drops.forEach(function (drop) {
        self.spawnItemEntity(drop, mp.x, mp.y + 0.6, mp.z, true);
      });
      var xp = mob.hostile ? 5 : 2;
      if (/dragon|wither|boss/.test(String(kind))) {
        xp = 200;
        this.boss = null;
        this.toast('🏆 Boss 已擊敗！', String(kind), '🏆');
      }
      this.spawnXpOrbs(xp, mp.x, mp.y + 0.8, mp.z);
      if (this.world) {
        ['mobs', 'entities'].forEach(function (key) {
          if (Array.isArray(this.world[key])) {
            var idx = this.world[key].indexOf(mob);
            if (idx !== -1) this.world[key].splice(idx, 1);
          }
        }.bind(this));
      }
      this.checkLocalAchievements();
    }
  };

  Session.prototype.mobDrops = function (kind) {
    var s = String(kind || '');
    if (/pig/.test(s)) return [makeStack('cooked_porkchop', 1)];
    if (/cow/.test(s)) return [makeStack('raw_beef', 2), makeStack('leather', 1)];
    if (/chicken/.test(s)) return [makeStack('cooked_chicken', 1), makeStack('feather', 1)];
    if (/sheep/.test(s)) return [makeStack('snow', 1)];
    if (/zombie/.test(s)) return [makeStack('rotten_flesh', 1)].filter(function (d) {
      return d;
    });
    if (/skeleton/.test(s)) return [makeStack('bone', 1), makeStack('arrow', 2)];
    if (/creeper/.test(s)) return [makeStack('gunpowder', 1)];
    if (/spider/.test(s)) return [makeStack('string', 2)];
    if (/enderman/.test(s)) return [makeStack('ender_pearl', 1)];
    if (/blaze/.test(s)) return [makeStack('blaze_rod', 1)];
    return [];
  };

  Session.prototype.releaseBow = function () {
    if (!this.bowCharging) return;
    var charge = clamp(this.bowCharge, 0, 1);
    this.bowCharging = false;
    this.bowCharge = 0;
    if (charge < 0.08) return;
    if (!this.isCreative()) {
      var arrow = this.takeFromInventory('arrow', 1);
      if (!arrow) return;
      this.damageHeldTool();
    }
    var eye = eyePos(this.player);
    var dir = lookDirection(playerYaw(this.player), playerPitch(this.player));
    var speed = 14 + charge * 26;
    this.projectiles.push({
      type: 'arrow',
      pos: { x: eye.x, y: eye.y, z: eye.z },
      vel: { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed },
      damage: 3 + charge * 7,
      age: 0,
      fromPlayer: true
    });
    this.audio.bowShoot();
  };

  /* ================================================================
     17. Game loop, fixed-step ticks, movement, entities
     ================================================================ */

  Session.prototype.startLoop = function () {
    if (this.rafId != null) return;
    var self = this;
    this.lastFrameTs = nowMs();
    function frame(ts) {
      if (self.destroyed || self.screen !== 'game') {
        self.rafId = null;
        return;
      }
      self.rafId = requestAnimationFrame(frame);
      self.frame(ts || nowMs());
    }
    this.rafId = requestAnimationFrame(frame);
  };

  Session.prototype.stopLoop = function () {
    if (this.rafId != null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
  };

  Session.prototype.frame = function (ts) {
    var dtMs = ts - this.lastFrameTs;
    this.lastFrameTs = ts;
    if (dtMs > 250) dtMs = 250;
    if (dtMs < 0) dtMs = 0;
    var dt = dtMs / 1000;
    this.fpsFrames++;
    this.fpsTimer += dt;
    if (this.fpsTimer >= 0.5) {
      this.fps = Math.round(this.fpsFrames / this.fpsTimer);
      this.fpsFrames = 0;
      this.fpsTimer = 0;
    }
    if (!this.overlay && !this.chatOpen) {
      this.accumulator += dt;
      var step = 1 / 20;
      var guard = 0;
      while (this.accumulator >= step && guard < 6) {
        this.tick(step);
        this.accumulator -= step;
        guard++;
        if (this.screen !== 'game') break;
      }
      if (guard >= 6) this.accumulator = 0;
    } else if (this.overlay === 'furnace') {
      /* Furnaces keep smelting while their UI is open. */
      this.accumulator += dt;
      if (this.accumulator >= 0.05) {
        this.tickFurnaces();
        this.accumulator = 0;
      }
    }
    this.renderFrame(dt);
    this.updateHud(false);
    this.updateMinimap(false);
  };

  Session.prototype.renderFrame = function (dt) {
    if (!this.renderer || !this.world || !this.player) return;
    var pos = playerPos(this.player);
    var bob = 0;
    if (this.settings.viewBobbing && this.player.onGround &&
        this._moveSpeed > 0.5) {
      bob = Math.sin(nowMs() * 0.011) * 0.045;
    }
    var camera = {
      x: pos.x, y: pos.y + 1.62 + bob, z: pos.z,
      pos: { x: pos.x, y: pos.y + 1.62 + bob, z: pos.z },
      yaw: playerYaw(this.player) + (this.cameraMode === 2 ? Math.PI : 0),
      pitch: this.cameraMode === 2
        ? -playerPitch(this.player) : playerPitch(this.player),
      fov: this.settings.fov + (this._sprinting ? 6 : 0) +
        (this.bowCharging ? -this.bowCharge * 8 : 0),
      mode: this.cameraMode,
      thirdPerson: this.cameraMode !== 0,
      renderDistance: this.settings.renderDistance
    };
    if (this.cameraMode !== 0) {
      var back = lookDirection(camera.yaw, camera.pitch);
      var dist = this.cameraMode === 1 ? 4 : 4;
      camera.x -= back.x * dist;
      camera.y -= back.y * dist;
      camera.z -= back.z * dist;
      camera.pos.x = camera.x;
      camera.pos.y = camera.y;
      camera.pos.z = camera.z;
    }
    var fn = this.renderer.render || this.renderer.draw ||
      this.renderer.frame || this.renderer.update;
    if (typeof fn === 'function') {
      var env = {
        timeOfDay: worldTime(this.world),
        weather: worldWeather(this.world),
        entities: (this.world && this.world.entities) || [],
        droppedItems: this.itemEntities,
        projectiles: this.projectiles,
        xpOrbs: this.xpOrbs,
        highlight: this.currentTarget(),
        breaking: this.mining.key
          ? { x: this.mining.x, y: this.mining.y, z: this.mining.z,
              progress: this.mining.progress }
          : null,
        heldItem: this.heldStack(),
        player: this.player,
        underwater: this.isHeadUnderwater(),
        showClouds: this.settings.clouds,
        now: nowMs() / 1000
      };
      var res = callApi(fn.bind(this.renderer), {
        player: this.player, camera: camera, dt: dt, world: this.world,
        env: env, time: nowMs() / 1000, session: this
      }, [camera, dt, env]);
      if (!res.ok && !this._renderErrorLogged) {
        this._renderErrorLogged = true;
        this.chatMessage('⚠️ 渲染器錯誤（示意）：' +
          String(res.error && res.error.message || res.error), 'system');
      }
    }
  };

  Session.prototype.inputState = function () {
    var self = this;
    function down(action) {
      return !!self.keys[self.keybindFor(action)];
    }
    var forward = down('forward');
    var back = down('back');
    var left = down('left');
    var right = down('right');
    var moveX = (right ? 1 : 0) - (left ? 1 : 0);
    var moveZ = (forward ? 1 : 0) - (back ? 1 : 0);
    if (this.touchMove.active) {
      moveX += this.touchMove.x;
      moveZ += -this.touchMove.y;
    }
    var sprint = down('sprint') || (this._doubleForward && forward);
    if (!forward) this._doubleForward = false;
    if (this.playerHunger() <= 6 && !this.isCreative()) sprint = false;
    return {
      forward: forward, back: back, left: left, right: right,
      jump: down('jump'), sneak: down('sneak'), sprint: sprint,
      moveX: clamp(moveX, -1, 1), moveZ: clamp(moveZ, -1, 1),
      yaw: playerYaw(this.player), pitch: playerPitch(this.player)
    };
  };

  Session.prototype.tick = function (dt) {
    if (!this.world || !this.player || this.screen !== 'game') return;
    this.tickCount++;
    this.stats.playSeconds += dt;
    this.attackCooldown = Math.max(0, this.attackCooldown - dt);
    this.placeCooldown = Math.max(0, this.placeCooldown - dt);
    var input = this.inputState();
    this._sprinting = input.sprint && input.moveZ > 0;
    this.tickMovement(input, dt);
    this.updateMining(dt);
    this.updateSecondaryHold(dt);
    if (hasApi('tickWorld')) {
      callApi(V.tickWorld, { world: this.world, dt: dt, dtSeconds: dt, player: this.player, session: this }, [this.world, dt]);
    }
    if (hasApi('tickMobs')) {
      callApi(V.tickMobs, { world: this.world, entities: (this.world && this.world.entities) || [], dt: dt, player: this.player, session: this }, [this.world, dt]);
    }
    if (this.tickCount % 40 === 0 && hasApi('trySpawnMobs')) {
      var difficulty = this.meta ? this.meta.difficulty : 'normal';
      if (difficulty !== 'peaceful') {
        callApi(V.trySpawnMobs, {
          world: this.world, player: this.player, dt: dt,
          difficulty: difficulty, session: this
        }, [this.world, this.player]);
      }
    }
    this.tickFurnaces();
    this.tickEntities(dt);
    this.tickTimeAndWeather(dt);
    this.tickSurvival(dt, input);
    if (this.tickCount % 10 === 0) this.tickChunkLoading();
    if (this.tickCount % 20 === 0) {
      this.checkLocalAchievements();
      this.updateBossBar();
      this.maybeMobSounds();
    }
    if (Date.now() - this.lastAutosave > 60000) {
      this.saveGame('autosave', true);
      this.chatMessage('💾 世界已自動存檔', 'system');
    }
    if (this.fakeChatTimer > 0) {
      this.fakeChatTimer--;
      if (this.fakeChatTimer === 0) {
        var who = FAKE_PLAYERS[Math.floor(Math.random() * FAKE_PLAYERS.length)];
        var line = FAKE_CHAT_LINES[Math.floor(Math.random() * FAKE_CHAT_LINES.length)];
        this.chatMessage('<' + who + '（模擬）> ' + line, 'fake');
        this.fakeChatTimer = 900 + Math.floor(Math.random() * 1400);
      }
    }
    this.syncPlayerFields();
  };

  Session.prototype.syncPlayerFields = function () {
    if (!this.player) return;
    if (this.player.inventory && Array.isArray(this.player.inventory.slots)) {
      this.player.inventory.slots = this.inv;
      this.player.inventory.offhand = this.offhand;
      this.player.inventory.selected = this.selected;
      var armorObj = this.player.inventory.armor;
      if (armorObj && typeof armorObj === 'object') {
        armorObj.helmet = this.armor[0];
        armorObj.chestplate = this.armor[1];
        armorObj.leggings = this.armor[2];
        armorObj.boots = this.armor[3];
      }
    } else {
      this.player.inventory = this.inv;
    }
    this.player.armor = this.armor;
    this.player.offhand = this.offhand;
    this.player.selected = this.selected;
  };

  Session.prototype.tickMovement = function (input, dt) {
    var before = playerPos(this.player);
    var handled = false;
    if (hasApi('tickPlayerMovement')) {
      var res = callApi(V.tickPlayerMovement, {
        player: this.player, world: this.world, input: input,
        keys: input, move: input, dt: dt, session: this
      }, [this.player, this.world, input, dt]);
      handled = res.ok;
    }
    if (!handled) this.movePlayerLocal(input, dt);
    var after = playerPos(this.player);
    var moved = dist2d(before.x, before.z, after.x, after.z);
    this._moveSpeed = dt > 0 ? moved / dt : 0;
    if (this.player.onGround && moved > 0.001) {
      this.stats.distanceWalked += moved;
      this.stepDistanceAcc += moved;
      var stride = input.sprint ? 2.6 : 2.1;
      if (this.stepDistanceAcc >= stride) {
        this.stepDistanceAcc = 0;
        var under = worldGetBlock(this.world, after.x, after.y - 0.4, after.z);
        this.audio.step(under, input.sprint);
      }
    }
    this.stats.maxY = Math.max(this.stats.maxY, after.y);
    this.stats.minY = Math.min(this.stats.minY, after.y);
    var far = dist2d(after.x, after.z, this.spawnPoint.x, this.spawnPoint.z);
    this.stats.farthestFromSpawn = Math.max(this.stats.farthestFromSpawn, far);
    if (after.y < -12) {
      this.damagePlayerLocal(1000, 'void');
      if (this.screen === 'game') {
        setPlayerPos(this.player, this.spawnPoint.x, this.spawnPoint.y, this.spawnPoint.z);
      }
    }
  };

  Session.prototype.isSolidAt = function (x, y, z) {
    var id = worldGetBlock(this.world, x, y, z);
    var key = this.blockName(id); if (isAirId(id)) return false;
    if (key === 'water' || key === 'lava' || key === 'wheat_crop' ||
        key === 'torch' || key === 'lever' || key === 'button' ||
        key === 'redstone_wire' || key === 'rail' || key === 'powered_rail') {
      return false;
    }
    return true;
  };

  Session.prototype.collidesAt = function (x, y, z) {
    var r = 0.31;
    var heights = [0.08, 0.9, 1.72];
    for (var h = 0; h < heights.length; h++) {
      var yy = y + heights[h];
      var corners = [
        [x - r, z - r], [x + r, z - r], [x - r, z + r], [x + r, z + r]
      ];
      for (var c = 0; c < corners.length; c++) {
        if (this.isSolidAt(corners[c][0], yy, corners[c][1])) return true;
      }
    }
    return false;
  };

  Session.prototype.movePlayerLocal = function (input, dt) {
    var player = this.player;
    var pos = playerPos(player);
    if (!player.vel) player.vel = { x: 0, y: 0, z: 0 };
    var vel = player.vel;
    var yawRad = playerYaw(player);
    var sin = Math.sin(yawRad);
    var cos = Math.cos(yawRad);
    var wishX = (-sin * input.moveZ + cos * input.moveX);
    var wishZ = (-cos * input.moveZ - sin * input.moveX);
    var wishLen = Math.sqrt(wishX * wishX + wishZ * wishZ);
    if (wishLen > 1) { wishX /= wishLen; wishZ /= wishLen; }
    var feetBlock = this.blockName(worldGetBlock(this.world, pos.x, pos.y + 0.3, pos.z));
    var inWater = feetBlock === 'water';
    var inLava = feetBlock === 'lava';
    var flying = this.isFlying() || this.isSpectator();
    var speed = flying ? (input.sprint ? 21 : 10.5)
      : input.sprint ? 7.1
      : input.sneak ? 1.6
      : 4.4;
    if (inWater && !flying) speed *= 0.55;
    var accel = player.onGround || flying ? 14 : 4.5;
    vel.x = lerp(vel.x || 0, wishX * speed, clamp(accel * dt, 0, 1));
    vel.z = lerp(vel.z || 0, wishZ * speed, clamp(accel * dt, 0, 1));
    if (flying) {
      var vertical = (input.jump ? 9 : 0) - (input.sneak ? 9 : 0);
      vel.y = lerp(vel.y || 0, vertical, clamp(12 * dt, 0, 1));
    } else if (inWater || inLava) {
      vel.y = (vel.y || 0) - 7 * dt;
      if (input.jump) vel.y = Math.min(vel.y + 26 * dt, 3.4);
      vel.y = clamp(vel.y, -3.2, 3.6);
      vel.x *= 0.92;
      vel.z *= 0.92;
    } else {
      vel.y = (vel.y || 0) - 28 * dt;
      if (vel.y < -42) vel.y = -42;
      if (input.jump && player.onGround) {
        vel.y = 9.2;
        player.onGround = false;
      }
    }
    var wasOnGround = !!player.onGround;
    var fallSpeed = vel.y;
    /* Axis-separated movement with step assist. */
    var nx = pos.x + vel.x * dt;
    if (!this.collidesAt(nx, pos.y, pos.z) || this.isSpectator()) {
      pos.x = nx;
    } else if ((this.settings.autoJump || true) &&
        !this.collidesAt(nx, pos.y + 0.62, pos.z) && wasOnGround) {
      pos.x = nx;
      pos.y += 0.62;
    } else {
      vel.x = 0;
    }
    var nz = pos.z + vel.z * dt;
    if (!this.collidesAt(pos.x, pos.y, nz) || this.isSpectator()) {
      pos.z = nz;
    } else if (!this.collidesAt(pos.x, pos.y + 0.62, nz) && wasOnGround) {
      pos.z = nz;
      pos.y += 0.62;
    } else {
      vel.z = 0;
    }
    var ny = pos.y + vel.y * dt;
    player.onGround = false;
    if (!this.collidesAt(pos.x, ny, pos.z) || this.isSpectator()) {
      pos.y = ny;
    } else {
      if (vel.y < 0) {
        player.onGround = true;
        /* Snap to block top. */
        pos.y = Math.floor(pos.y) + 0.001;
        if (this.collidesAt(pos.x, pos.y, pos.z)) pos.y += 0.5;
        if (!wasOnGround && fallSpeed < -13 && !flying && !inWater) {
          var damage = Math.floor((-fallSpeed - 12) * 0.85);
          if (damage > 0) this.damagePlayerLocal(damage, 'fall');
        }
        if (!wasOnGround && fallSpeed < -7) {
          var under = worldGetBlock(this.world, pos.x, pos.y - 0.4, pos.z);
          this.audio.step(under, true);
        }
      }
      vel.y = 0;
    }
    /* Ground probe for walking off edges. */
    if (!flying && vel.y <= 0 &&
        this.collidesAt(pos.x, pos.y - 0.08, pos.z)) {
      player.onGround = true;
    }
    player.sneaking = input.sneak;
    player.sprinting = input.sprint;
    setPlayerPos(player, pos.x, pos.y, pos.z);
    if (inWater && !this._wasInWater && fallSpeed < -5) this.audio.splash(true);
    this._wasInWater = inWater;
  };

  Session.prototype.updateSecondaryHold = function (dt) {
    if (!this.mouse.right || this.overlay || this.chatOpen) return;
    var held = this.heldStack();
    var heldId = held ? String(stackId(held)) : '';
    if (this.bowCharging) {
      var before = this.bowCharge;
      this.bowCharge = clamp(this.bowCharge + dt / 1.0, 0, 1);
      if (Math.floor(before * 4) !== Math.floor(this.bowCharge * 4)) {
        this.audio.bowCharge(this.bowCharge);
      }
      return;
    }
    var def = this.heldDef();
    if (def && ((def.food != null && def.food > 0) || heldId === 'milk_bucket')) {
      this.eatProgress += dt;
      if (this.tickCount % 6 === 0) {
        this.spawnParticlesAtPlayer((def && def.color) || '#c98a4a', 3);
      }
      if (this.eatProgress >= 1.55) {
        this.eatHeldFood();
        this.eatProgress = 0;
      }
      return;
    }
    if (this.placeCooldown <= 0) {
      var target = this.currentTarget();
      var sneaking = this.keys[this.keybindFor('sneak')];
      if (target && !sneaking &&
          ['crafting_table', 'furnace', 'chest', 'bed', 'door', 'lever',
            'button'].indexOf(this.blockName(target.id)) !== -1) {
        return;
      }
      this.tryPlaceBlock();
    }
  };

  Session.prototype.tickTimeAndWeather = function (dt) {
    var handled = false;
    if (hasApi('tickWeather')) {
      var beforeWeather = worldWeather(this.world);
      var res = callApi(V.tickWeather, {
        world: this.world, dt: dt, rng: Math.random, player: this.player, session: this }, [this.world, dt]); handled = res.ok && worldWeather(this.world) !== beforeWeather;
    }
    if (!handled && Math.random() < dt / 240) {
      var roll = Math.random();
      var next = roll < 0.68 ? 'clear' : roll < 0.9 ? 'rain' : 'thunder';
      if (next !== worldWeather(this.world)) {
        setWorldWeather(this.world, next);
        this.chatMessage('🌦️ 天氣變成了' + (WEATHER_LABELS[next] || next), 'system');
        if (next === 'thunder') this.audio.thunder(26);
      }
    }
    /* Advance time: full day cycle = 10 minutes. Sibling tickWorld may
       already advance time; only advance when time is static. */
    var now = worldTime(this.world);
    if (this._lastWorldTime === now) {
      setWorldTime(this.world, now + dt / 600);
    }
    this._lastWorldTime = worldTime(this.world);
  };

  Session.prototype.tickSurvival = function (dt, input) {
    if (!this.player || this.isCreative() || this.isSpectator()) return;
    var pos = playerPos(this.player);
    var eyeBlock = this.blockName(worldGetBlock(this.world, pos.x, pos.y + 1.55, pos.z));
    var feetBlock = this.blockName(worldGetBlock(this.world, pos.x, pos.y + 0.3, pos.z));
    if (feetBlock === 'lava' || eyeBlock === 'lava') {
      if (this.tickCount % 10 === 0) this.damagePlayerLocal(4, 'lava');
    }
    if (eyeBlock === 'water') {
      var air = numField(this.player, ['air', 'oxygen'], 300);
      air -= dt * 20;
      setNumField(this.player, ['air'], air);
      if (air <= 0 && this.tickCount % 20 === 0) {
        this.damagePlayerLocal(2, 'drown');
      }
    } else {
      setNumField(this.player, ['air'], 300);
    }
    /* Hunger drain. */
    this._hungerAcc = (this._hungerAcc || 0) + dt *
      (input.sprint && input.moveZ > 0 ? 0.016 : 0.0045);
    if (this._hungerAcc >= 1) {
      this._hungerAcc = 0;
      setNumField(this.player, ['hunger', 'food'],
        Math.max(0, this.playerHunger() - 1));
    }
    if (this.tickCount % 80 === 0) {
      if (this.playerHunger() >= 18 && this.playerHealth() < this.playerMaxHealth()) {
        this.healPlayer(1);
      } else if (this.playerHunger() <= 0 &&
          !(this.meta && this.meta.difficulty === 'peaceful')) {
        this.damagePlayerLocal(1, 'starve');
      }
    }
    var health = this.playerHealth();
    if (health < this.lastHealth - 0.01) {
      this.damageFlashUntil = nowMs() + 260;
    }
    this.lastHealth = health;
  };

  Session.prototype.tickChunkLoading = function () {
    var pos = playerPos(this.player);
    var cx = Math.floor(pos.x / 16);
    var cz = Math.floor(pos.z / 16);
    var radius = this.settings.renderDistance;
    var coords = this.chunkCoordsAround(cx, cz, radius);
    var budget = 4;
    for (var i = 0; i < coords.length && budget > 0; i++) {
      var key = coords[i].cx + ',' + coords[i].cz;
      if (!this.loadedChunks[key]) {
        this.ensureChunk(coords[i].cx, coords[i].cz);
        budget--;
      }
    }
    /* Forget far chunks so revisiting regenerates/refreshes them. */
    for (var loadedKey in this.loadedChunks) {
      if (!Object.prototype.hasOwnProperty.call(this.loadedChunks, loadedKey)) continue;
      var parts = loadedKey.split(',');
      var dx = Math.abs(Number(parts[0]) - cx);
      var dz = Math.abs(Number(parts[1]) - cz);
      if (Math.max(dx, dz) > radius + 2) delete this.loadedChunks[loadedKey];
    }
  };

  Session.prototype.updateBossBar = function () {
    if (!this.world) { this.boss = null; return; } var bossMob = null; this.allMobs().forEach(function (mob) {
      var kind = String(mob.type || mob.kind || mob.id || '');
      if (mob.boss || /dragon|wither/.test(kind)) bossMob = mob;
    });
    if (bossMob) {
      this.boss = {
        name: bossMob.name || 'Boss（示意）',
        health: Math.max(0, numField(bossMob, ['health', 'hp'], 0)),
        max: numField(bossMob, ['maxHealth', 'maxHp'], 200)
      };
    } else {
      this.boss = null;
    }
  };

  Session.prototype.maybeMobSounds = function () {
    if (!this.world || !this.allMobs().length) return;
    if (Math.random() > 0.4) return;
    var pos = playerPos(this.player);
    var nearest = null;
    var nearestDist = Infinity;
    this.allMobs().forEach(function (mob) { var mp = playerPos(mob); var d = dist3(pos.x, pos.y, pos.z, mp.x, mp.y, mp.z);
      if (d < nearestDist) {
        nearestDist = d;
        nearest = mob;
      }
    });
    if (nearest && nearestDist < 24) {
      this.audio.mobIdle(nearest.type || nearest.kind || nearest.id, nearestDist);
    }
  };

  Session.prototype.tickEntities = function (dt) {
    var pos = playerPos(this.player);
    var self = this;
    /* Item entities */
    this.itemEntities = this.itemEntities.filter(function (entity) {
      entity.age += dt;
      if (entity.pickupDelay > 0) entity.pickupDelay--;
      entity.vel.y -= 18 * dt;
      entity.pos.x += entity.vel.x * dt;
      entity.pos.y += entity.vel.y * dt;
      entity.pos.z += entity.vel.z * dt;
      entity.vel.x *= 0.92;
      entity.vel.z *= 0.92;
      var ground = surfaceHeight(self.world, entity.pos.x, entity.pos.z) + 1.15;
      if (entity.pos.y < ground) {
        entity.pos.y = ground;
        entity.vel.y = 0;
      }
      var dist = dist3(pos.x, pos.y + 0.8, pos.z,
        entity.pos.x, entity.pos.y, entity.pos.z);
      if (entity.pickupDelay <= 0 && dist < 2.1 && !self.isSpectator()) {
        var leftover = self.addToInventory(entity.stack);
        if (!leftover) {
          self.audio.itemPickup();
          self.onItemObtained(stackId(entity.stack));
          return false;
        }
        entity.stack = leftover;
      }
      if (entity.age > 300) return false;
      return true;
    });
    /* XP orbs */
    this.xpOrbs = this.xpOrbs.filter(function (orb) {
      orb.age += dt;
      var dist = dist3(pos.x, pos.y + 0.9, pos.z, orb.pos.x, orb.pos.y, orb.pos.z);
      if (dist < 6) {
        var pull = (6 - dist) * 3.2 * dt;
        orb.pos.x += (pos.x - orb.pos.x) * pull * 0.24;
        orb.pos.y += (pos.y + 0.9 - orb.pos.y) * pull * 0.24;
        orb.pos.z += (pos.z - orb.pos.z) * pull * 0.24;
      } else {
        orb.vel.y -= 9 * dt;
        orb.pos.x += orb.vel.x * dt;
        orb.pos.y += orb.vel.y * dt;
        orb.pos.z += orb.vel.z * dt;
        var ground = surfaceHeight(self.world, orb.pos.x, orb.pos.z) + 1.25;
        if (orb.pos.y < ground) {
          orb.pos.y = ground;
          orb.vel.y = 0;
        }
      }
      if (dist < 1.15) {
        self.gainXp(orb.value);
        return false;
      }
      return orb.age < 300;
    });
    /* Projectiles */
    this.projectiles = this.projectiles.filter(function (proj) {
      proj.age += dt;
      proj.vel.y -= 16 * dt;
      proj.pos.x += proj.vel.x * dt;
      proj.pos.y += proj.vel.y * dt;
      proj.pos.z += proj.vel.z * dt;
      var block = worldGetBlock(self.world, proj.pos.x, proj.pos.y, proj.pos.z);
      if (!isAirId(block) && self.blockName(block) !== 'water') {
        self.audio.arrowHit(2);
        self.spawnParticles(proj.pos.x, proj.pos.y, proj.pos.z, '#c8c8c8', 6);
        return false;
      }
      if (self.world) { var mobList = self.allMobs(); for (var i = 0; i < mobList.length; i++) { var mob = mobList[i];
          var mp = playerPos(mob);
          if (dist3(mp.x, mp.y + 0.9, mp.z, proj.pos.x, proj.pos.y, proj.pos.z) < 0.95) {
            var speed = Math.sqrt(proj.vel.x * proj.vel.x +
              proj.vel.y * proj.vel.y + proj.vel.z * proj.vel.z);
            var dir = speed > 0
              ? { x: proj.vel.x / speed, z: proj.vel.z / speed }
              : { x: 0, z: 0 };
            self.damageMob(mob, proj.damage || 6, 'projectile', dir);
            if (dist3(pos.x, pos.y, pos.z, mp.x, mp.y, mp.z) > 24) {
              self.unlockAchievement('sniper');
            }
            return false;
          }
        }
      }
      if (!proj.fromPlayer &&
          dist3(pos.x, pos.y + 0.9, pos.z, proj.pos.x, proj.pos.y, proj.pos.z) < 0.8) {
        self.damagePlayerLocal(proj.damage || 4, 'projectile');
        return false;
      }
      return proj.age < 12;
    });
    /* Falling blocks */
    this.fallingBlocks = this.fallingBlocks.filter(function (falling) {
      falling.vel.y -= 24 * dt;
      falling.pos.y += falling.vel.y * dt;
      var below = worldGetBlock(self.world, falling.pos.x, falling.pos.y - 0.05, falling.pos.z);
      if (self.isSolidAt(falling.pos.x, falling.pos.y - 0.05, falling.pos.z) ||
          falling.pos.y <= 1) {
        var landY = Math.floor(falling.pos.y);
        if (!isAirId(worldGetBlock(self.world, falling.pos.x, landY, falling.pos.z))) {
          landY++;
        }
        worldSetBlock(self.world, falling.pos.x, landY, falling.pos.z, falling.id);
        self.audio.placeBlock(falling.id);
        self.checkFallingBlocks(Math.floor(falling.pos.x), landY + 1,
          Math.floor(falling.pos.z));
        return false;
      }
      void below;
      return falling.pos.y > -16;
    });
    /* Primed TNT */
    var exploded = [];
    this.tntList = this.tntList.filter(function (tnt) {
      tnt.fuse--;
      tnt.vel.y -= 20 * dt;
      tnt.pos.y += tnt.vel.y * dt;
      var ground = surfaceHeight(self.world, tnt.pos.x, tnt.pos.z) + 1;
      if (tnt.pos.y < ground) {
        tnt.pos.y = ground;
        tnt.vel.y = 0;
      }
      if (tnt.fuse % 16 === 0) {
        self.spawnParticles(tnt.pos.x, tnt.pos.y + 0.8, tnt.pos.z, '#ffffff', 5);
      }
      if (tnt.fuse <= 0) {
        exploded.push(tnt);
        return false;
      }
      return true;
    });
    exploded.forEach(function (tnt) {
      self.explode(tnt.pos.x, tnt.pos.y, tnt.pos.z, 4);
    });
  };

  Session.prototype.destroy = function () {
    if (this.destroyed) return;
    if (this.screen === 'game' && this.world) {
      this.saveGame('close', true);
    }
    this.destroyed = true;
    this.stopLoop();
    this._timers.forEach(function (id) { clearTimeout(id); });
    this._timers = [];
    this._listeners.forEach(function (entry) {
      try {
        entry.target.removeEventListener(entry.type, entry.fn, entry.opts);
      } catch (err) { /* ignore */ }
    });
    this._listeners = [];
    if (document.exitPointerLock && this.pointerLocked) {
      try { document.exitPointerLock(); } catch (err) { /* ignore */ }
    }
    if (this.renderer && typeof this.renderer.dispose === 'function') {
      try { this.renderer.dispose(); } catch (err) { /* ignore */ }
    }
    this.renderer = null;
    this.audio.destroy();
    if (this.root && this.root.parentNode) {
      this.root.parentNode.removeChild(this.root);
    }
  };

  /* ================================================================
     18. Public API + app registration (headless-safe)
     ================================================================ */

  V.ui = {
    version: '1.0.0',
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    DEFAULT_KEYBINDS: DEFAULT_KEYBINDS,
    ACHIEVEMENTS: ACHIEVEMENT_DEFS,
    RECIPES: FALLBACK_RECIPES,
    clamp: clamp,
    parseSeed: parseSeed,
    slugifyName: slugifyName,
    formatClock: formatClock,
    formatDuration: formatDuration,
    facingName: facingName,
    xpForLevel: xpForLevel,
    xpTotalForLevel: xpTotalForLevel,
    buildCatalog: buildCatalog,
    createFallbackWorld: createFallbackWorld,
    createFallbackPlayer: createFallbackPlayer,
    matchLocalRecipe: matchLocalRecipe,
    drawIcon: drawIcon,
    tooltipHtml: tooltipHtml,
    loadSettings: loadSettings,
    loadWorldList: loadWorldList,
    worldFilePath: worldFilePath,
    Session: Session,
    open: function (args, win) {
      if (typeof document === 'undefined' || !win || !win.body) return null;
      return new Session(win, args || {});
    }
  };

  if (KOS.registerApp) {
    KOS.registerApp({
      id: 'voxel',
      name: 'Voxelcraft',
      icon: '⛏️',
      category: '遊戲',
      width: 1100,
      height: 720,
      open: function (args, win) {
        if (typeof document === 'undefined' || !win || !win.body) return null;
        return new Session(win, args || {});
      }
    });
  }
})();
