// WhiskyBoss Everything — RPG 使用者介面與遊戲主迴圈 (site #1002)
// 標題/創角/遊戲畫面/HUD/背包/技能/任務/地圖/商店/製作/對話/
// 隊伍/成就/設定/存讀檔/死亡與勝利畫面/教學,加上即時戰鬥膠水層、
// 輸入 (鍵盤/滑鼠/觸控/手把)、敵人生成、掉落、區域與地城切換。
// 兄弟模組 (rpg-core/items/enemies/combat/quests/world/dungeon/
// craft/party/render/audio) 一律在呼叫當下解析並以 guard 包覆:
// 缺少任一模組時顯示「載入中/缺少模組」並以內建後備資料降級運作,
// 絕不在載入期 throw。Node vm headless 載入 (無 document) 安全。
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var RPG = KOS.rpg = KOS.rpg || {};

  // ============================================================
  // 基礎工具 (純函式,headless 可測)
  // ============================================================
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function obj(v) { return isObj(v) ? v : {}; }
  function str(v, dflt) { return (typeof v === 'string' && v.length) ? v : (dflt || ''); }
  function clamp(v, lo, hi) {
    if (!isNum(v)) v = lo;
    if (lo > hi) { var t = lo; lo = hi; hi = t; }
    return v < lo ? lo : (v > hi ? hi : v);
  }
  function clamp01(v) { return clamp(v, 0, 1); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function int(v, dflt) {
    var n = Math.floor(Number(v));
    return isFinite(n) ? n : (dflt || 0);
  }
  function round1(v) { return Math.round(v * 10) / 10; }
  function dist(ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    return Math.sqrt(dx * dx + dy * dy);
  }
  function dist2(ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    return dx * dx + dy * dy;
  }
  function angleTo(ax, ay, bx, by) { return Math.atan2(by - ay, bx - ax); }
  function angleDiff(a, b) {
    var d = (a - b) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
  }
  function hasOwn(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
  function keys(o) { return isObj(o) ? Object.keys(o) : []; }
  function deepClone(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(deepClone);
    var out = {};
    for (var k in v) if (hasOwn(v, k)) out[k] = deepClone(v[k]);
    return out;
  }
  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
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
    if (Math.abs(n) >= 10000) return formatGold(n);
    if (Math.abs(n - Math.round(n)) < 0.005) return String(Math.round(n));
    return String(round1(n));
  }
  function signed(n) {
    if (!isNum(n) || n === 0) return '0';
    return (n > 0 ? '+' : '') + formatNumber(n);
  }
  function pct(cur, max) {
    if (!isNum(max) || max <= 0) return 0;
    return clamp01((isNum(cur) ? cur : 0) / max);
  }
  function nowMs() {
    if (typeof performance !== 'undefined' && performance.now) return performance.now();
    return Date.now();
  }
  // 安全呼叫兄弟模組函式:不存在或 throw 時回傳 fallback,永不中斷遊戲。
  function call(fn, fallback) {
    if (typeof fn !== 'function') return fallback;
    var args = Array.prototype.slice.call(arguments, 2);
    try {
      var r = fn.apply(null, args);
      return r === undefined ? fallback : r;
    } catch (e) {
      return fallback;
    }
  }
  function hasApi(path) {
    var cur = RPG;
    var parts = String(path).split('.');
    for (var i = 0; i < parts.length; i++) {
      if (!cur || typeof cur !== 'object') return false;
      cur = cur[parts[i]];
    }
    return cur !== undefined && cur !== null;
  }
  // 檢查契約模組齊備程度,供標題畫面顯示缺少模組提示。
  var MODULE_CHECKS = [
    { id: 'core', label: '核心 (職業/技能)', test: function () { return hasApi('CLASSES') && hasApi('createCharacter'); } },
    { id: 'items', label: '物品', test: function () { return hasApi('ITEMS') && hasApi('makeItem'); } },
    { id: 'enemies', label: '敵人', test: function () { return hasApi('ENEMIES') && hasApi('spawnEnemy'); } },
    { id: 'combat', label: '戰鬥', test: function () { return hasApi('combat.createBattle') && hasApi('combat.tickBattle'); } },
    { id: 'quests', label: '任務/對話', test: function () { return hasApi('QUESTS') && hasApi('createQuestLog'); } },
    { id: 'world', label: '世界', test: function () { return hasApi('ZONES') && hasApi('generateZoneMap'); } },
    { id: 'dungeon', label: '地城', test: function () { return hasApi('generateDungeon'); } },
    { id: 'craft', label: '製作', test: function () { return hasApi('RECIPES') && hasApi('craft'); } },
    { id: 'party', label: '隊伍/存檔', test: function () { return hasApi('serializeGame') && hasApi('saveToSlot'); } },
    { id: 'render', label: '渲染', test: function () { return hasApi('render.drawWorld'); } },
    { id: 'audio', label: '音效', test: function () { return hasApi('audio.createPlayer'); } }
  ];
  function moduleStatus() {
    return MODULE_CHECKS.map(function (m) {
      var ok = false;
      try { ok = !!m.test(); } catch (e) { ok = false; }
      return { id: m.id, label: m.label, ok: ok };
    });
  }
  function missingModules() {
    return moduleStatus().filter(function (m) { return !m.ok; });
  }

  // ============================================================
  // RNG (優先 RPG.makeRng,否則自備 mulberry32)
  // ============================================================
  function hashSeed(seed) {
    if (isNum(seed)) return (Math.floor(seed) >>> 0) || 0x9e3779b9;
    var s = String(seed == null ? 'kavalan-rpg-ui' : seed);
    var h = 2166136261 >>> 0;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) || 0x9e3779b9;
  }
  function ownMakeRng(seed) {
    var state = hashSeed(seed);
    function next() {
      state = (state + 0x6d2b79f5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    var rng = function () { return next(); };
    rng.next = next;
    rng.random = next;
    rng.range = function (min, max) { return min + next() * (max - min); };
    rng.int = function (min, max) {
      if (max < min) { var t = min; min = max; max = t; }
      return min + Math.floor(next() * (max - min + 1));
    };
    rng.chance = function (p) { return next() < clamp01(p); };
    rng.pick = function (list) {
      return list && list.length ? list[Math.min(list.length - 1, Math.floor(next() * list.length))] : null;
    };
    rng.shuffle = function (list) {
      var a = arr(list).slice();
      for (var i = a.length - 1; i > 0; i--) {
        var j = Math.floor(next() * (i + 1));
        var t = a[i]; a[i] = a[j]; a[j] = t;
      }
      return a;
    };
    rng.seed = state;
    return rng;
  }
  function makeRng(seed) {
    if (typeof RPG.makeRng === 'function') {
      try {
        var made = RPG.makeRng(seed);
        if (typeof made === 'function') return made;
        if (made && typeof made.next === 'function') {
          var wrapped = function () { return made.next(); };
          wrapped.next = wrapped;
          return wrapped;
        }
      } catch (e) { /* 落入後備 */ }
    }
    return ownMakeRng(seed);
  }
  function rngFloat(rng) {
    if (typeof rng === 'function') {
      var v = rng();
      return isNum(v) ? clamp01(v) : Math.random();
    }
    if (rng && typeof rng.next === 'function') return clamp01(rng.next());
    return Math.random();
  }
  function rngRange(rng, min, max) { return min + rngFloat(rng) * (max - min); }
  function rngInt(rng, min, max) {
    if (max < min) { var t = min; min = max; max = t; }
    return min + Math.floor(rngFloat(rng) * (max - min + 1));
  }
  function rngPick(rng, list) {
    if (!list || !list.length) return null;
    return list[Math.min(list.length - 1, Math.floor(rngFloat(rng) * list.length))];
  }
  function rngChance(rng, p) { return rngFloat(rng) < clamp01(p); }

  // ============================================================
  // 常數:按鍵、排序模式、名稱、標籤
  // ============================================================
  var TILE = 32;               // 世界座標單位:1 格 = 32px(邏輯)
  var PLAYER_SPEED = 4.6;      // 格/秒
  var DODGE_SPEED = 11;
  var DODGE_TIME = 0.28;
  var DODGE_COOLDOWN = 1.1;
  var ATTACK_RANGE = 1.7;      // 格
  var INTERACT_RANGE = 1.9;
  var PICKUP_RANGE = 1.1;
  var AGGRO_RANGE = 7;
  var LEASH_RANGE = 16;
  var RESPAWN_TIME = 14;       // 秒
  var AUTOSAVE_INTERVAL = 60;  // 秒
  var MAX_DT = 0.05;
  var LOG_LIMIT = 120;
  var TOAST_LIMIT = 6;

  // 動作 -> 顯示名稱與預設按鍵 (KeyboardEvent.code)
  var KEYBIND_DEFS = [
    { action: 'up', label: '向上移動', keys: ['KeyW', 'ArrowUp'] },
    { action: 'down', label: '向下移動', keys: ['KeyS', 'ArrowDown'] },
    { action: 'left', label: '向左移動', keys: ['KeyA', 'ArrowLeft'] },
    { action: 'right', label: '向右移動', keys: ['KeyD', 'ArrowRight'] },
    { action: 'attack', label: '普通攻擊', keys: ['Space', 'KeyJ'] },
    { action: 'dodge', label: '閃避翻滾', keys: ['ShiftLeft', 'ShiftRight'] },
    { action: 'interact', label: '互動 / 對話', keys: ['KeyE', 'Enter'] },
    { action: 'target', label: '切換目標', keys: ['Tab'] },
    { action: 'skill1', label: '技能 1', keys: ['Digit1'] },
    { action: 'skill2', label: '技能 2', keys: ['Digit2'] },
    { action: 'skill3', label: '技能 3', keys: ['Digit3'] },
    { action: 'skill4', label: '技能 4', keys: ['Digit4'] },
    { action: 'skill5', label: '技能 Q', keys: ['KeyQ'] },
    { action: 'skill6', label: '技能 R', keys: ['KeyR'] },
    { action: 'skill7', label: '技能 F', keys: ['KeyF'] },
    { action: 'skill8', label: '技能 G', keys: ['KeyG'] },
    { action: 'inventory', label: '背包', keys: ['KeyI', 'KeyB'] },
    { action: 'character', label: '角色 / 技能樹', keys: ['KeyC', 'KeyK'] },
    { action: 'quests', label: '任務日誌', keys: ['KeyL'] },
    { action: 'map', label: '世界地圖', keys: ['KeyM'] },
    { action: 'party', label: '隊伍', keys: ['KeyP'] },
    { action: 'achievements', label: '成就', keys: ['KeyY'] },
    { action: 'craft', label: '製作', keys: ['KeyH'] },
    { action: 'log', label: '戰鬥紀錄', keys: ['KeyV'] },
    { action: 'save', label: '存檔', keys: ['F5'] },
    { action: 'pause', label: '暫停 / 選單', keys: ['Escape'] }
  ];
  // keybindMap(): { code -> action } 純函式,可傳入自訂覆寫表。
  function keybindMap(overrides) {
    var map = {};
    KEYBIND_DEFS.forEach(function (def) {
      def.keys.forEach(function (code) { map[code] = def.action; });
    });
    if (isObj(overrides)) {
      keys(overrides).forEach(function (action) {
        var codes = arr(overrides[action]);
        // 先移除該動作舊鍵
        keys(map).forEach(function (code) {
          if (map[code] === action) delete map[code];
        });
        codes.forEach(function (code) { if (typeof code === 'string') map[code] = action; });
      });
    }
    return map;
  }
  function keyLabel(code) {
    if (!code) return '—';
    var special = {
      Space: '空白鍵', ShiftLeft: '左 Shift', ShiftRight: '右 Shift',
      ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
      Enter: 'Enter', Escape: 'Esc', Tab: 'Tab'
    };
    if (special[code]) return special[code];
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    return code;
  }
  function actionKeysLabel(action, overrides) {
    var def = null;
    for (var i = 0; i < KEYBIND_DEFS.length; i++) {
      if (KEYBIND_DEFS[i].action === action) def = KEYBIND_DEFS[i];
    }
    var codes = (isObj(overrides) && arr(overrides[action]).length)
      ? overrides[action] : (def ? def.keys : []);
    return codes.map(keyLabel).join(' / ') || '未綁定';
  }

  var SORT_MODES = [
    { id: 'rarity', label: '依稀有度' },
    { id: 'type', label: '依類型' },
    { id: 'level', label: '依等級' },
    { id: 'name', label: '依名稱' },
    { id: 'price', label: '依價值' },
    { id: 'recent', label: '依取得順序' }
  ];
  function sortModes() { return deepClone(SORT_MODES); }
  function sortModeLabel(id) {
    for (var i = 0; i < SORT_MODES.length; i++) {
      if (SORT_MODES[i].id === id) return SORT_MODES[i].label;
    }
    return '依稀有度';
  }

  // 遊玩時間格式化: <1h -> MM:SS;<24h -> H:MM:SS;否則 D天 H:MM
  function formatPlayTime(sec) {
    sec = Math.max(0, Math.floor(isNum(sec) ? sec : 0));
    var d = Math.floor(sec / 86400);
    var h = Math.floor((sec % 86400) / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    if (d > 0) return d + ' 天 ' + h + ':' + pad(m);
    if (h > 0) return h + ':' + pad(m) + ':' + pad(s);
    return pad(m) + ':' + pad(s);
  }
  function formatClockFallback(clock) {
    if (!clock) return '--:--';
    var hour = int(clock.hour, 8);
    var minute = int(clock.minute, 0);
    return (hour < 10 ? '0' : '') + hour + ':' + (minute < 10 ? '0' : '') + minute;
  }
  // 血條顏色:>50% 綠、25-50% 黃、<=25% 紅(閃爍由 CSS 處理)
  function hpBarColor(cur, max) {
    var p = pct(cur, max);
    if (p > 0.5) return '#4caf50';
    if (p > 0.25) return '#ffb300';
    return '#e53935';
  }
  function mpBarColor() { return '#42a5f5'; }
  function xpBarColor() { return '#ab47bc'; }
  function staminaBarColor() { return '#26a69a'; }
  function barWidthPct(cur, max) { return Math.round(pct(cur, max) * 1000) / 10; }

  var STAT_LABELS = {
    str: '力量', dex: '敏捷', int: '智力', vit: '體質', wis: '感知', luk: '幸運',
    atk: '攻擊力', matk: '魔法攻擊', def: '防禦力', mdef: '魔法防禦',
    hp: '生命值', maxHp: '生命上限', mp: '魔力值', maxMp: '魔力上限',
    crit: '暴擊率', critDmg: '暴擊傷害', dodge: '閃避率', speed: '移動速度',
    aspd: '攻擊速度', cdr: '冷卻縮減', lifesteal: '吸血', regen: '生命回復',
    mpRegen: '魔力回復', armorPen: '護甲穿透', resist: '抗性'
  };
  function statLabel(key) {
    if (RPG.STAT_LABELS && RPG.STAT_LABELS[key]) return RPG.STAT_LABELS[key];
    return STAT_LABELS[key] || key;
  }
  var SLOT_LABELS = {
    weapon: '武器', offhand: '副手', head: '頭部', chest: '胸甲', legs: '腿甲',
    feet: '鞋子', hands: '手套', amulet: '項鍊', ring1: '戒指一', ring2: '戒指二',
    belt: '腰帶', cloak: '披風', trinket: '飾品'
  };
  var SLOT_ICONS = {
    weapon: '🗡️', offhand: '🛡️', head: '🪖', chest: '🥋', legs: '👖', feet: '🥾',
    hands: '🧤', amulet: '📿', ring1: '💍', ring2: '💍', belt: '🎗️', cloak: '🧥',
    trinket: '🔮'
  };
  var EQUIP_SLOTS = ['weapon', 'offhand', 'head', 'chest', 'legs', 'feet', 'hands',
    'amulet', 'ring1', 'ring2', 'belt', 'cloak'];
  function equipSlots() {
    return arr(RPG.EQUIP_SLOTS).length ? RPG.EQUIP_SLOTS.slice() : EQUIP_SLOTS.slice();
  }
  function slotLabel(slot) {
    if (RPG.SLOT_LABELS && RPG.SLOT_LABELS[slot]) return RPG.SLOT_LABELS[slot];
    return SLOT_LABELS[slot] || slot;
  }
  var RARITY_FALLBACK = {
    common: { name: '普通', color: '#bdbdbd', rank: 0 },
    uncommon: { name: '優秀', color: '#66bb6a', rank: 1 },
    rare: { name: '稀有', color: '#42a5f5', rank: 2 },
    epic: { name: '史詩', color: '#ab47bc', rank: 3 },
    legendary: { name: '傳說', color: '#ffa726', rank: 4 },
    mythic: { name: '神話', color: '#ef5350', rank: 5 }
  };
  function rarityInfo(rarity) {
    var table = isObj(RPG.RARITIES) ? RPG.RARITIES : RARITY_FALLBACK;
    var info = table[rarity] || RARITY_FALLBACK[rarity] || RARITY_FALLBACK.common;
    return {
      name: str(info.name, '普通'),
      color: str(info.color, '#bdbdbd'),
      rank: isNum(info.rank) ? info.rank : 0
    };
  }
  var WEATHER_LABELS = {
    clear: '☀️ 晴朗', cloudy: '☁️ 多雲', rain: '🌧️ 下雨', storm: '⛈️ 雷雨',
    snow: '❄️ 下雪', fog: '🌫️ 濃霧', wind: '💨 強風', heat: '🔥 酷熱'
  };
  function weatherLabel(w) {
    var id = isObj(w) ? (w.id || w.type) : w;
    return WEATHER_LABELS[id] || str(id, '☀️ 晴朗');
  }
  var PHASE_LABELS = {
    dawn: '🌅 清晨', morning: '🌤️ 上午', noon: '☀️ 正午', afternoon: '🌤️ 下午',
    dusk: '🌇 黃昏', evening: '🌆 傍晚', night: '🌙 夜晚', midnight: '🌌 深夜'
  };
  function phaseLabel(p) { return PHASE_LABELS[p] || str(p, ''); }

  // 隨機角色名:台灣風 + 奇幻風組合
  var NAME_PREFIX = ['阿', '小', '大', '老', '夜', '風', '雲', '星', '月', '雪',
    '雷', '炎', '海', '山', '林', '劍', '影', '光', '霧', '潮'];
  var NAME_CORE = ['凱', '嵐', '翔', '澈', '凜', '曜', '澪', '楓', '巖', '瀾',
    '燁', '霜', '霆', '璃', '珩', '澐', '嶼', '汀', '沐', '璟'];
  var NAME_SUFFIX = ['蘭', '影', '心', '歌', '刃', '羽', '塵', '痕', '語', '行',
    '者', '客', '俠', '靈', '騎', '衛', '', '', '', ''];
  var NAME_WEST = ['Kael', 'Mira', 'Thorne', 'Lyra', 'Rowan', 'Seren', 'Dain',
    'Elowen', 'Garrick', 'Isolde', 'Fenris', 'Aria', 'Caspian', 'Noctis'];
  function randomName(rng) {
    rng = rng || Math.random;
    if (rngChance(rng, 0.25)) return rngPick(rng, NAME_WEST);
    return rngPick(rng, NAME_PREFIX) + rngPick(rng, NAME_CORE) + rngPick(rng, NAME_SUFFIX);
  }
  function validateName(name) {
    name = String(name == null ? '' : name).trim();
    if (!name) return { ok: false, error: '請輸入角色名稱' };
    if (name.length > 12) return { ok: false, error: '名稱最多 12 個字' };
    if (/[<>\/\\"'`;&]/.test(name)) return { ok: false, error: '名稱含有不允許的字元' };
    return { ok: true, name: name };
  }

  // ============================================================
  // 後備資料:兄弟模組缺席時仍可開局的最小集合 (示意)
  // ============================================================
  var FALLBACK_CLASSES = [
    { id: 'warrior', name: '戰士', icon: '⚔️', desc: '近戰前排,高生命與防禦,揮舞重劍衝鋒陷陣。',
      base: { str: 14, dex: 8, int: 5, vit: 14, wis: 7, luk: 6 }, hp: 160, mp: 40 },
    { id: 'mage', name: '法師', icon: '🔮', desc: '遠程法術爆發,脆弱但能以元素之力清場。',
      base: { str: 5, dex: 8, int: 16, vit: 7, wis: 12, luk: 7 }, hp: 90, mp: 140 },
    { id: 'ranger', name: '遊俠', icon: '🏹', desc: '弓箭與陷阱專家,機動性極高,擅長風箏敵人。',
      base: { str: 9, dex: 16, int: 8, vit: 9, wis: 11, luk: 10 }, hp: 115, mp: 80 },
    { id: 'cleric', name: '牧師', icon: '✨', desc: '治療與聖光支援,隊伍的續航核心。',
      base: { str: 8, dex: 7, int: 12, vit: 11, wis: 16, luk: 8 }, hp: 125, mp: 120 },
    { id: 'rogue', name: '盜賊', icon: '🗡️', desc: '潛行背刺與高暴擊,玻璃大砲的極致。',
      base: { str: 10, dex: 17, int: 7, vit: 8, wis: 8, luk: 13 }, hp: 105, mp: 60 },
    { id: 'paladin', name: '聖騎士', icon: '🛡️', desc: '攻守兼備的聖光騎士,能坦能補。',
      base: { str: 13, dex: 7, int: 9, vit: 13, wis: 12, luk: 7 }, hp: 150, mp: 90 }
  ];
  function classList() {
    var src = RPG.CLASSES;
    var list = [];
    if (Array.isArray(src)) list = src.slice();
    else if (isObj(src)) {
      list = keys(src).map(function (id) {
        var c = obj(src[id]);
        return Object.assign({ id: id }, c);
      });
    }
    return list.length ? list : deepClone(FALLBACK_CLASSES);
  }
  function classById(id) {
    var list = classList();
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return list[0] || null;
  }
  function className(id) {
    var c = classById(id);
    return c ? str(c.name, id) : str(id, '冒險者');
  }
  function classIcon(id) {
    var c = classById(id);
    return c ? str(c.icon, '⚔️') : '⚔️';
  }
  var FALLBACK_ZONES = [
    { id: 'town', name: '噶瑪蘭鎮', type: 'town', level: 1, safe: true,
      desc: '冒險者的起點,有旅店、商店與工匠。' },
    { id: 'plains', name: '蘭陽平原', type: 'field', level: 1,
      desc: '稻浪與溪流交錯的平原,史萊姆與野狼出沒。' },
    { id: 'forest', name: '霧林', type: 'field', level: 5,
      desc: '常年濃霧的森林,哥布林在此築巢。' },
    { id: 'cave', name: '鐘乳洞窟', type: 'dungeon', level: 8,
      desc: '深不見底的洞窟,傳說有巨魔守護寶藏。' }
  ];
  function zoneList() {
    var src = RPG.ZONES;
    var list = [];
    if (Array.isArray(src)) list = src.slice();
    else if (isObj(src)) {
      list = keys(src).map(function (id) {
        return Object.assign({ id: id }, obj(src[id]));
      });
    }
    return list.length ? list : deepClone(FALLBACK_ZONES);
  }
  function zoneById(id) {
    var list = zoneList();
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return list[0] || null;
  }
  function zoneName(id) {
    var z = zoneById(id);
    return z ? str(z.name, id) : str(id, '未知區域');
  }
  function isTownZone(zone) {
    if (!zone) return false;
    return zone.safe === true || zone.type === 'town' || zone.type === 'city';
  }
  var FALLBACK_DIFFICULTIES = [
    { id: 'story', name: '故事', desc: '敵人傷害 -40%,經驗 +20%,適合看劇情。' },
    { id: 'normal', name: '普通', desc: '標準體驗。' },
    { id: 'hard', name: '困難', desc: '敵人傷害 +50%,掉落品質提升。' },
    { id: 'nightmare', name: '噩夢', desc: '敵人傷害 +120%,死亡掉落金幣,傳說掉率大增。' }
  ];
  function difficultyList() {
    var src = RPG.DIFFICULTIES;
    var list = [];
    if (Array.isArray(src)) list = src.slice();
    else if (isObj(src)) {
      list = keys(src).map(function (id) {
        return Object.assign({ id: id }, obj(src[id]));
      });
    }
    return list.length ? list : deepClone(FALLBACK_DIFFICULTIES);
  }
  function difficultyName(id) {
    var list = difficultyList();
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return str(list[i].name, id);
    }
    return str(id, '普通');
  }

  // ============================================================
  // 設定
  // ============================================================
  var DEFAULT_SETTINGS_LOCAL = {
    masterVolume: 0.8, musicVolume: 0.6, sfxVolume: 0.8, muted: false,
    difficulty: 'normal', autoLoot: true, showDamageNumbers: true,
    screenShake: true, showMinimap: true, showQuestTracker: true,
    showCombatLog: false, invertY: false, clickToMove: true,
    tutorialSeen: false, language: 'zh-TW', particleDensity: 1,
    autosave: true, keybinds: {}
  };
  function defaultSettings() {
    var base = isObj(RPG.DEFAULT_SETTINGS) ? deepClone(RPG.DEFAULT_SETTINGS) : {};
    var out = Object.assign({}, deepClone(DEFAULT_SETTINGS_LOCAL), base);
    if (!isObj(out.keybinds)) out.keybinds = {};
    return out;
  }
  function normalizeSettings(raw) {
    var s = Object.assign(defaultSettings(), obj(raw));
    if (typeof RPG.validateSettings === 'function') {
      var validated = call(RPG.validateSettings, null, s);
      if (isObj(validated)) s = Object.assign(defaultSettings(), validated);
    }
    s.masterVolume = clamp01(isNum(s.masterVolume) ? s.masterVolume : 0.8);
    s.musicVolume = clamp01(isNum(s.musicVolume) ? s.musicVolume : 0.6);
    s.sfxVolume = clamp01(isNum(s.sfxVolume) ? s.sfxVolume : 0.8);
    s.particleDensity = clamp(isNum(s.particleDensity) ? s.particleDensity : 1, 0, 2);
    s.muted = !!s.muted;
    s.autoLoot = s.autoLoot !== false;
    s.showDamageNumbers = s.showDamageNumbers !== false;
    s.screenShake = s.screenShake !== false;
    s.showMinimap = s.showMinimap !== false;
    s.showQuestTracker = s.showQuestTracker !== false;
    s.showCombatLog = !!s.showCombatLog;
    s.clickToMove = s.clickToMove !== false;
    s.autosave = s.autosave !== false;
    if (!isObj(s.keybinds)) s.keybinds = {};
    return s;
  }

  // ============================================================
  // 角色/物品/任務的正規化讀取 (容忍兄弟模組欄位差異)
  // ============================================================
  function charLevel(char) { return Math.max(1, int(obj(char).level, 1)); }
  function charName(char) { return str(obj(char).name, '冒險者'); }
  function charClassId(char) {
    var c = obj(char);
    return str(c.classId || c.class || c.job, 'warrior');
  }
  function charGold(char) { return Math.max(0, int(obj(char).gold, 0)); }
  function derived(char) {
    var d = call(RPG.derivedStats, null, char);
    if (isObj(d)) return d;
    // 後備推導:從 char 本身欄位組裝
    var c = obj(char);
    var base = obj(c.stats || c.baseStats || c.attributes);
    var cls = classById(charClassId(char)) || {};
    var cb = obj(cls.base);
    function stat(k, dflt) {
      if (isNum(c[k])) return c[k];
      if (isNum(base[k])) return base[k];
      if (isNum(cb[k])) return cb[k];
      return dflt;
    }
    var level = charLevel(char);
    var vit = stat('vit', 10), intl = stat('int', 10);
    var maxHp = isNum(c.maxHp) ? c.maxHp : Math.round((cls.hp || 120) + vit * 6 + (level - 1) * 14);
    var maxMp = isNum(c.maxMp) ? c.maxMp : Math.round((cls.mp || 60) + intl * 4 + (level - 1) * 6);
    return {
      str: stat('str', 10), dex: stat('dex', 10), int: intl, vit: vit,
      wis: stat('wis', 10), luk: stat('luk', 10),
      maxHp: maxHp, maxMp: maxMp,
      atk: isNum(c.atk) ? c.atk : 8 + stat('str', 10) * 1.6 + level * 2,
      matk: isNum(c.matk) ? c.matk : 8 + intl * 1.8 + level * 2,
      def: isNum(c.def) ? c.def : 4 + vit * 0.8 + level,
      mdef: isNum(c.mdef) ? c.mdef : 4 + stat('wis', 10) * 0.8 + level,
      crit: isNum(c.crit) ? c.crit : 0.05 + stat('luk', 10) * 0.002,
      dodge: isNum(c.dodge) ? c.dodge : 0.03 + stat('dex', 10) * 0.002,
      speed: isNum(c.speed) ? c.speed : PLAYER_SPEED
    };
  }
  function charHp(char) {
    var c = obj(char);
    if (isNum(c.hp)) return c.hp;
    return derived(char).maxHp || 100;
  }
  function charMp(char) {
    var c = obj(char);
    if (isNum(c.mp)) return c.mp;
    return derived(char).maxMp || 50;
  }
  function charXp(char) { return Math.max(0, int(obj(char).xp, 0)); }
  function xpForLevel(level) {
    // 與 core 可能的曲線對齊的後備:100 * level^1.55
    return Math.round(100 * Math.pow(Math.max(1, level), 1.55));
  }
  function xpProgress(char) {
    var c = obj(char);
    var level = charLevel(char);
    var cur = isNum(c.xp) ? c.xp : 0;
    var need = isNum(c.xpNext) ? c.xpNext
      : (isNum(c.xpToNext) ? c.xpToNext : xpForLevel(level));
    var base = isNum(c.xpBase) ? c.xpBase : 0;
    // 若 xp 為累計值且超過 need,視為本級進度需扣除前級門檻的近似
    if (cur > need && !isNum(c.xpNext) && !isNum(c.xpToNext)) {
      base = xpForLevel(level - 1);
      need = xpForLevel(level);
      if (cur < base) { base = 0; }
    }
    return {
      cur: Math.max(0, cur - base),
      need: Math.max(1, need - base),
      ratio: pct(cur - base, Math.max(1, need - base))
    };
  }
  function skillPoints(char) {
    var c = obj(char);
    if (isNum(c.skillPoints)) return c.skillPoints;
    if (isNum(c.sp)) return c.sp;
    return Math.max(0, charLevel(char) - arr(c.skills).length);
  }
  function knownSkillIds(char) {
    var c = obj(char);
    var raw = c.skills || c.knownSkills || c.learnedSkills;
    if (Array.isArray(raw)) {
      return raw.map(function (s) { return isObj(s) ? (s.id || s.skillId) : s; })
        .filter(function (s) { return typeof s === 'string'; });
    }
    if (isObj(raw)) return keys(raw).filter(function (k) { return raw[k]; });
    return [];
  }
  function skillDef(id) {
    var table = RPG.SKILLS;
    if (isObj(table) && isObj(table[id])) return Object.assign({ id: id }, table[id]);
    if (Array.isArray(table)) {
      for (var i = 0; i < table.length; i++) {
        if (table[i] && table[i].id === id) return table[i];
      }
    }
    return null;
  }
  function skillName(id) {
    var d = skillDef(id);
    return d ? str(d.name, id) : str(id, '技能');
  }
  function skillIcon(id) {
    var d = skillDef(id);
    return d ? str(d.icon, '✦') : '✦';
  }
  function skillCooldown(id) {
    var d = skillDef(id);
    return d && isNum(d.cooldown) ? d.cooldown : 6;
  }
  function skillMpCost(id) {
    var d = skillDef(id);
    if (!d) return 10;
    if (isNum(d.mpCost)) return d.mpCost;
    if (isNum(d.cost)) return d.cost;
    if (isNum(d.mana)) return d.mana;
    return 10;
  }
  function inventoryOf(char) {
    var c = obj(char);
    if (Array.isArray(c.inventory)) return c.inventory;
    if (Array.isArray(c.bag)) return c.bag;
    if (Array.isArray(c.items)) return c.items;
    c.inventory = [];
    return c.inventory;
  }
  function equipmentOf(char) {
    var c = obj(char);
    if (!isObj(c.equipment)) c.equipment = isObj(c.equipped) ? c.equipped : {};
    return c.equipment;
  }
  function itemDisplayName(item) {
    if (!item) return '';
    var n = call(RPG.itemName, null, item);
    if (typeof n === 'string' && n) return n;
    if (typeof item === 'string') {
      var def = itemDef(item);
      return def ? str(def.name, item) : item;
    }
    return str(item.name, str(item.id, '物品'));
  }
  function itemDef(id) {
    var table = RPG.ITEMS;
    if (isObj(table) && isObj(table[id])) return Object.assign({ id: id }, table[id]);
    if (Array.isArray(table)) {
      for (var i = 0; i < table.length; i++) {
        if (table[i] && table[i].id === id) return table[i];
      }
    }
    return null;
  }
  function itemIcon(item) {
    if (!item) return '📦';
    if (isObj(item) && item.icon) return item.icon;
    var def = itemDef(isObj(item) ? (item.defId || item.id) : item);
    if (def && def.icon) return def.icon;
    var type = isObj(item) ? (item.type || (def && def.type)) : (def && def.type);
    var icons = {
      weapon: '🗡️', armor: '🥋', potion: '🧪', consumable: '🧪', material: '🪨',
      gem: '💎', scroll: '📜', food: '🍞', quest: '❗', misc: '📦', ring: '💍',
      amulet: '📿', shield: '🛡️', bow: '🏹', staff: '🪄', boots: '🥾', helm: '🪖'
    };
    return icons[type] || '📦';
  }
  function itemRarity(item) {
    if (!item) return 'common';
    if (isObj(item) && item.rarity) return item.rarity;
    var def = itemDef(isObj(item) ? (item.defId || item.id) : item);
    return (def && def.rarity) || 'common';
  }
  function itemCount(item) {
    if (!isObj(item)) return 1;
    if (isNum(item.count)) return item.count;
    if (isNum(item.qty)) return item.qty;
    if (isNum(item.quantity)) return item.quantity;
    return 1;
  }
  function itemSlot(item) {
    if (!item) return null;
    if (isObj(item) && item.slot) return item.slot;
    var def = itemDef(isObj(item) ? (item.defId || item.id) : item);
    return def ? (def.slot || null) : null;
  }
  function isEquippable(item) { return !!itemSlot(item); }
  function isConsumable(item) {
    if (!item) return false;
    var type = isObj(item) ? item.type : null;
    var def = itemDef(isObj(item) ? (item.defId || item.id) : item);
    if (!type && def) type = def.type;
    return type === 'potion' || type === 'consumable' || type === 'food' || type === 'scroll';
  }
  function tooltipLines(item, char) {
    var lines = call(RPG.itemTooltipLines, null, item, char);
    if (Array.isArray(lines) && lines.length) {
      return lines.map(function (l) { return String(l); });
    }
    // 後備 tooltip 組裝
    var out = [];
    var def = itemDef(isObj(item) ? (item.defId || item.id) : item) || {};
    var rarity = rarityInfo(itemRarity(item));
    out.push(itemDisplayName(item) + ' (' + rarity.name + ')');
    var slot = itemSlot(item);
    if (slot) out.push('部位:' + slotLabel(slot));
    var level = isObj(item) && isNum(item.level) ? item.level : def.level;
    if (isNum(level)) out.push('需求等級:' + level);
    var stats = call(RPG.itemStats, null, item) || (isObj(item) ? item.stats : null) || def.stats;
    if (isObj(stats)) {
      keys(stats).forEach(function (k) {
        if (isNum(stats[k]) && stats[k] !== 0) out.push(statLabel(k) + ' ' + signed(stats[k]));
      });
    }
    if (isObj(item) && isNum(item.enhance) && item.enhance > 0) {
      out.push('強化 +' + item.enhance);
    }
    var desc = (isObj(item) && item.desc) || def.desc || def.description;
    if (desc) out.push(String(desc));
    var price = call(RPG.sellPrice, null, item);
    if (isNum(price)) out.push('出售價:' + formatGold(price) + ' 金幣');
    return out;
  }
  function questDef(id) {
    var table = RPG.QUESTS;
    if (isObj(table) && isObj(table[id])) return Object.assign({ id: id }, table[id]);
    if (Array.isArray(table)) {
      for (var i = 0; i < table.length; i++) {
        if (table[i] && table[i].id === id) return table[i];
      }
    }
    return null;
  }
  function questName(id) {
    var d = questDef(id);
    return d ? str(d.name || d.title, id) : str(id, '任務');
  }
  function npcDef(id) {
    var table = RPG.NPCS;
    if (isObj(table) && isObj(table[id])) return Object.assign({ id: id }, table[id]);
    if (Array.isArray(table)) {
      for (var i = 0; i < table.length; i++) {
        if (table[i] && table[i].id === id) return table[i];
      }
    }
    return null;
  }
  function enemyDef(id) {
    var table = RPG.ENEMIES;
    if (isObj(table) && isObj(table[id])) return Object.assign({ id: id }, table[id]);
    if (Array.isArray(table)) {
      for (var i = 0; i < table.length; i++) {
        if (table[i] && table[i].id === id) return table[i];
      }
    }
    var bosses = RPG.BOSSES;
    if (isObj(bosses) && isObj(bosses[id])) return Object.assign({ id: id, boss: true }, bosses[id]);
    if (Array.isArray(bosses)) {
      for (var j = 0; j < bosses.length; j++) {
        if (bosses[j] && bosses[j].id === id) return bosses[j];
      }
    }
    return null;
  }
  function achievementList() {
    var src = RPG.ACHIEVEMENTS;
    if (Array.isArray(src)) return src.slice();
    if (isObj(src)) {
      return keys(src).map(function (id) {
        return Object.assign({ id: id }, obj(src[id]));
      });
    }
    return [];
  }
  function companionList() {
    var src = RPG.COMPANIONS;
    if (Array.isArray(src)) return src.slice();
    if (isObj(src)) {
      return keys(src).map(function (id) {
        return Object.assign({ id: id }, obj(src[id]));
      });
    }
    return [];
  }
  function recipeList() {
    var src = RPG.RECIPES;
    if (Array.isArray(src)) return src.slice();
    if (isObj(src)) {
      return keys(src).map(function (id) {
        return Object.assign({ id: id }, obj(src[id]));
      });
    }
    return [];
  }
  function professionList() {
    var src = RPG.PROFESSIONS;
    if (Array.isArray(src)) return src.slice();
    if (isObj(src)) {
      return keys(src).map(function (id) {
        return Object.assign({ id: id }, obj(src[id]));
      });
    }
    return [
      { id: 'blacksmith', name: '鍛造', icon: '⚒️' },
      { id: 'alchemy', name: '鍊金', icon: '⚗️' },
      { id: 'cooking', name: '烹飪', icon: '🍳' },
      { id: 'tailoring', name: '裁縫', icon: '🧵' },
      { id: 'enchanting', name: '附魔', icon: '✨' }
    ];
  }

  // ============================================================
  // 遊戲狀態工廠 (純邏輯部分 headless 可測)
  // ============================================================
  var SAVE_VERSION = 1;
  function emptyStats() {
    return {
      kills: 0, eliteKills: 0, bossKills: 0, deaths: 0, questsDone: 0,
      goldEarned: 0, goldSpent: 0, itemsLooted: 0, itemsCrafted: 0,
      damageDealt: 0, damageTaken: 0, healingDone: 0, distanceWalked: 0,
      zonesVisited: {}, dungeonsCleared: 0, chestsOpened: 0, trapsDisarmed: 0,
      potionsUsed: 0, skillsUsed: 0, dodges: 0, crits: 0, playTimeSec: 0
    };
  }
  function createGameState(opts) {
    opts = obj(opts);
    return {
      version: SAVE_VERSION,
      screen: 'title',           // title|create|game|dead
      char: null,
      party: null,               // RPG.createParty 結果或後備 {members:[]}
      companions: [],            // 場上同伴實體 (runtime)
      questLog: null,
      world: null,               // RPG.createWorldState 結果
      reputation: null,
      achievements: {},          // id -> unlockedAt
      settings: normalizeSettings(opts.settings),
      flags: {},
      stats: emptyStats(),
      playTimeSec: 0,
      seed: isNum(opts.seed) ? opts.seed : Math.floor(Math.random() * 1e9),
      zoneId: null,
      dungeon: null,             // {seed,floors,theme,level,floor,data}
      player: { x: 10, y: 10, dirX: 0, dirY: 1, facing: Math.PI / 2, moving: false },
      hotbar: [null, null, null, null, null, null, null, null],
      trackedQuestId: null,
      createdAt: Date.now(),
      lastSavedAt: 0
    };
  }
  function fallbackCreateCharacter(opts) {
    var cls = classById(opts.classId) || FALLBACK_CLASSES[0];
    var rng = makeRng(opts.seed);
    var base = obj(cls.base);
    var stats = {};
    ['str', 'dex', 'int', 'vit', 'wis', 'luk'].forEach(function (k) {
      stats[k] = (isNum(base[k]) ? base[k] : 10) + rngInt(rng, -1, 2);
    });
    var char = {
      id: 'player-' + hashSeed(opts.name + opts.seed).toString(36),
      name: opts.name,
      classId: cls.id,
      level: 1,
      xp: 0,
      gold: 120,
      stats: stats,
      hp: cls.hp || 120,
      mp: cls.mp || 60,
      maxHp: cls.hp || 120,
      maxMp: cls.mp || 60,
      skills: [],
      skillPoints: 1,
      inventory: [
        { id: 'potion_hp_small', defId: 'potion_hp_small', name: '小型生命藥水',
          type: 'potion', icon: '🧪', rarity: 'common', count: 3 },
        { id: 'potion_mp_small', defId: 'potion_mp_small', name: '小型魔力藥水',
          type: 'potion', icon: '🔵', rarity: 'common', count: 2 },
        { id: 'bread', defId: 'bread', name: '旅行麵包', type: 'food',
          icon: '🍞', rarity: 'common', count: 2 }
      ],
      equipment: {},
      statuses: [],
      professions: {},
      knownRecipes: []
    };
    return char;
  }
  function createCharacterSafe(opts) {
    var char = call(RPG.createCharacter, null, {
      name: opts.name, classId: opts.classId, seed: opts.seed
    });
    if (!isObj(char)) char = fallbackCreateCharacter(opts);
    // 補齊 UI 需要的欄位 (不覆寫兄弟模組已給的值)
    if (!char.name) char.name = opts.name;
    if (!char.classId && !char.class) char.classId = opts.classId;
    if (!isNum(char.level)) char.level = 1;
    if (!isNum(char.xp)) char.xp = 0;
    if (!isNum(char.gold)) char.gold = 100;
    inventoryOf(char);
    equipmentOf(char);
    var d = derived(char);
    if (!isNum(char.hp)) char.hp = d.maxHp;
    if (!isNum(char.mp)) char.mp = d.maxMp;
    if (!isNum(char.maxHp)) char.maxHp = d.maxHp;
    if (!isNum(char.maxMp)) char.maxMp = d.maxMp;
    return char;
  }
  function startingZoneId() {
    var zones = zoneList();
    for (var i = 0; i < zones.length; i++) {
      if (isTownZone(zones[i])) return zones[i].id;
    }
    return zones.length ? zones[0].id : 'town';
  }
  function autoFillHotbar(state) {
    var known = knownSkillIds(state.char);
    var bar = state.hotbar.slice();
    var used = {};
    bar.forEach(function (id) { if (id) used[id] = true; });
    var slot = 0;
    known.forEach(function (id) {
      if (used[id]) return;
      while (slot < bar.length && bar[slot]) slot++;
      if (slot < bar.length) { bar[slot] = id; used[id] = true; }
    });
    state.hotbar = bar;
    return bar;
  }
  // startNewGame(opts):建立完整新局狀態 (不碰 DOM)。
  // opts: {name, classId, difficulty, seed, settings}
  function startNewGame(opts) {
    opts = obj(opts);
    var nameCheck = validateName(opts.name || randomName());
    var name = nameCheck.ok ? nameCheck.name : randomName();
    var classId = str(opts.classId, (classList()[0] || {}).id || 'warrior');
    var seed = isNum(opts.seed) ? opts.seed : Math.floor(Math.random() * 1e9);
    var state = createGameState({ seed: seed, settings: opts.settings });
    if (opts.difficulty) state.settings.difficulty = opts.difficulty;
    state.char = createCharacterSafe({ name: name, classId: classId, seed: seed });
    state.party = call(RPG.createParty, null, state.char) || { leader: state.char, members: [] };
    state.questLog = call(RPG.createQuestLog, null) || { active: {}, completed: {}, tracked: null };
    state.world = call(RPG.createWorldState, null, { seed: seed }) ||
      { seed: seed, clock: { day: 1, hour: 8, minute: 0 }, weather: 'clear', zoneId: null };
    state.reputation = call(RPG.createReputation, null) || {};
    state.zoneId = startingZoneId();
    state.player = { x: 12, y: 12, dirX: 0, dirY: 1, facing: Math.PI / 2, moving: false };
    state.screen = 'game';
    state.flags = { introSeen: false, firstKill: false, firstQuest: false };
    state.stats.zonesVisited[state.zoneId] = true;
    autoFillHotbar(state);
    return state;
  }
  // 組裝存檔物件交給 RPG.serializeGame;缺席時直接回傳可 JSON 化狀態。
  function buildSaveData(state) {
    return {
      version: SAVE_VERSION,
      char: state.char,
      party: state.party,
      questLog: state.questLog,
      world: state.world,
      reputation: state.reputation,
      achievements: state.achievements,
      settings: state.settings,
      flags: state.flags,
      stats: state.stats,
      playTimeSec: Math.floor(state.playTimeSec),
      seed: state.seed,
      zoneId: state.zoneId,
      dungeon: state.dungeon ? {
        seed: state.dungeon.seed, floors: state.dungeon.floors,
        theme: state.dungeon.theme, level: state.dungeon.level,
        floor: state.dungeon.floor
      } : null,
      player: { x: state.player.x, y: state.player.y, facing: state.player.facing },
      hotbar: state.hotbar.slice(),
      trackedQuestId: state.trackedQuestId,
      createdAt: state.createdAt,
      savedAt: Date.now()
    };
  }
  function restoreSaveData(data) {
    if (!isObj(data)) return null;
    var state = createGameState({ seed: data.seed, settings: data.settings });
    state.char = isObj(data.char) ? data.char : null;
    if (!state.char) return null;
    inventoryOf(state.char);
    equipmentOf(state.char);
    state.party = data.party || { leader: state.char, members: [] };
    state.questLog = data.questLog || { active: {}, completed: {}, tracked: null };
    state.world = data.world || { seed: state.seed, clock: { day: 1, hour: 8, minute: 0 }, weather: 'clear' };
    state.reputation = data.reputation || {};
    state.achievements = obj(data.achievements);
    state.flags = obj(data.flags);
    state.stats = Object.assign(emptyStats(), obj(data.stats));
    if (!isObj(state.stats.zonesVisited)) state.stats.zonesVisited = {};
    state.playTimeSec = isNum(data.playTimeSec) ? data.playTimeSec : 0;
    state.zoneId = str(data.zoneId, startingZoneId());
    state.dungeon = isObj(data.dungeon) ? data.dungeon : null;
    var p = obj(data.player);
    state.player = {
      x: isNum(p.x) ? p.x : 12, y: isNum(p.y) ? p.y : 12,
      dirX: 0, dirY: 1, facing: isNum(p.facing) ? p.facing : Math.PI / 2,
      moving: false
    };
    state.hotbar = arr(data.hotbar).slice(0, 8);
    while (state.hotbar.length < 8) state.hotbar.push(null);
    state.trackedQuestId = data.trackedQuestId || null;
    state.createdAt = isNum(data.createdAt) ? data.createdAt : Date.now();
    state.screen = 'game';
    autoFillHotbar(state);
    return state;
  }
  function saveSummaryText(summary, slot) {
    if (!summary) return '存檔 ' + slot + ':(空)';
    var name = str(summary.name || summary.charName, '冒險者');
    var level = int(summary.level, 1);
    var zone = zoneName(summary.zoneId || summary.zone);
    var time = formatPlayTime(summary.playTimeSec || 0);
    var when = summary.savedAt ? new Date(summary.savedAt).toLocaleString('zh-TW') : '';
    return name + ' Lv.' + level + ' · ' + zone + ' · 遊玩 ' + time + (when ? ' · ' + when : '');
  }
  function tutorialSteps() {
    var steps = RPG.TUTORIAL_STEPS;
    if (Array.isArray(steps) && steps.length) {
      return steps.map(function (s, i) {
        if (typeof s === 'string') return { id: 'step' + i, title: '教學 ' + (i + 1), text: s };
        return {
          id: str(obj(s).id, 'step' + i),
          title: str(obj(s).title, '教學 ' + (i + 1)),
          text: str(obj(s).text || obj(s).desc || obj(s).body, '')
        };
      });
    }
    return [
      { id: 'move', title: '移動', text: '使用 WASD / 方向鍵移動,或點擊地面走過去。Shift 翻滾閃避。' },
      { id: 'attack', title: '攻擊', text: '空白鍵 / J 普通攻擊,Tab 切換目標,點擊敵人也能鎖定攻擊。' },
      { id: 'skills', title: '技能', text: '1-4 與 Q/R/F/G 施放技能,注意魔力與冷卻。C 開啟技能樹學習新技能。' },
      { id: 'interact', title: '互動', text: '靠近 NPC、寶箱或傳送門按 E 互動;頭上有 ! 的 NPC 有任務可接。' },
      { id: 'bag', title: '背包', text: 'I 開啟背包,點擊裝備穿上、藥水使用;L 看任務,M 開世界地圖快速旅行。' },
      { id: 'save', title: '存檔', text: 'F5 快速存檔;遊戲也會每分鐘自動存檔到自動欄位。祝冒險順利!' }
    ];
  }
  var HELP_SECTIONS = [
    { title: '基本操作', lines: [
      'WASD / 方向鍵:移動(也可點擊地面移動)',
      '空白鍵 / J:普通攻擊;點擊敵人鎖定並攻擊',
      'Shift:翻滾閃避(短暫無敵);Tab:切換目標',
      'E / Enter:與 NPC、寶箱、傳送門、採集點互動',
      '1-4、Q、R、F、G:技能快捷欄;Esc:暫停選單'
    ] },
    { title: '介面快捷鍵', lines: [
      'I / B:背包與裝備;C / K:角色與技能樹;L:任務日誌',
      'M:世界地圖(快速旅行);P:隊伍;Y:成就;H:製作',
      'V:戰鬥紀錄;F5:快速存檔;滑鼠滾輪:縮放畫面'
    ] },
    { title: '冒險提示', lines: [
      '城鎮內安全,可在旅店休息回復、商店買賣、鐵匠修理強化。',
      '夜晚野外敵人更強;天氣會影響視野與屬性(示意)。',
      '菁英怪與首領掉落更好裝備;地城深處有寶箱與陷阱,小心腳下。',
      '同伴會自動跟隨並協助戰鬥,在隊伍面板查看狀態。',
      '任務追蹤顯示於右上角;完成任務找 NPC 回報領獎。'
    ] },
    { title: '手把與觸控', lines: [
      '手把:左搖桿移動,A 攻擊,B 閃避,X 互動,Y 切換目標,肩鍵施放技能。',
      '觸控:左下虛擬搖桿移動,右下按鈕攻擊/技能/互動。'
    ] }
  ];
  // 成就後備檢查:兄弟模組缺席時以 stats 推導常見成就
  var FALLBACK_ACHIEVEMENTS = [
    { id: 'first_blood', name: '初試身手', icon: '🩸', desc: '擊殺第一隻敵人', stat: 'kills', goal: 1 },
    { id: 'slayer_100', name: '百人斬', icon: '⚔️', desc: '累計擊殺 100 隻敵人', stat: 'kills', goal: 100 },
    { id: 'boss_slayer', name: '屠龍者', icon: '🐉', desc: '擊敗一隻首領', stat: 'bossKills', goal: 1 },
    { id: 'quest_10', name: '熱心助人', icon: '📜', desc: '完成 10 個任務', stat: 'questsDone', goal: 10 },
    { id: 'rich', name: '小有積蓄', icon: '💰', desc: '累計獲得 10,000 金幣', stat: 'goldEarned', goal: 10000 },
    { id: 'crafter', name: '工匠之心', icon: '⚒️', desc: '製作 20 件物品', stat: 'itemsCrafted', goal: 20 },
    { id: 'explorer', name: '探險家', icon: '🧭', desc: '造訪 8 個不同區域', stat: 'zones', goal: 8 },
    { id: 'dungeon_clear', name: '地城征服者', icon: '🏰', desc: '通關一座地城', stat: 'dungeonsCleared', goal: 1 }
  ];
  function achievementProgressLocal(ach, state) {
    var fromApi = call(RPG.achievementProgress, null, ach, state);
    if (isObj(fromApi)) return fromApi;
    if (isNum(fromApi)) return { cur: fromApi, goal: ach.goal || 1 };
    var stats = obj(state && state.stats);
    var cur = 0;
    if (ach.stat === 'zones') cur = keys(stats.zonesVisited).length;
    else if (ach.stat && isNum(stats[ach.stat])) cur = stats[ach.stat];
    return { cur: cur, goal: ach.goal || 1 };
  }
  function checkAchievementsLocal(state) {
    var newly = [];
    var fromApi = call(RPG.checkAchievements, null, state);
    if (Array.isArray(fromApi)) {
      fromApi.forEach(function (a) {
        var id = isObj(a) ? a.id : a;
        if (id && !state.achievements[id]) {
          state.achievements[id] = Date.now();
          newly.push(isObj(a) ? a : { id: id, name: String(id), icon: '🏆' });
        }
      });
      return newly;
    }
    FALLBACK_ACHIEVEMENTS.forEach(function (ach) {
      if (state.achievements[ach.id]) return;
      var prog = achievementProgressLocal(ach, state);
      if (prog.cur >= prog.goal) {
        state.achievements[ach.id] = Date.now();
        newly.push(ach);
      }
    });
    return newly;
  }
  function allAchievements() {
    var list = achievementList();
    return list.length ? list : deepClone(FALLBACK_ACHIEVEMENTS);
  }

  // ============================================================
  // DOM 輔助 (僅在瀏覽器環境呼叫;headless 不觸發)
  // ============================================================
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function btn(cls, text, onClick) {
    var b = el('button', 'rpg-btn ' + (cls || ''), text);
    b.type = 'button';
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function setStyle(node, styles) {
    if (!node || !node.style) return node;
    keys(styles).forEach(function (k) { node.style[k] = styles[k]; });
    return node;
  }
  function clearNode(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }
  function barEl(cls, color) {
    var wrap = el('div', 'rpg-bar ' + (cls || ''));
    setStyle(wrap, {
      position: 'relative', height: '14px', background: 'rgba(0,0,0,.55)',
      border: '1px solid rgba(255,255,255,.35)', borderRadius: '7px',
      overflow: 'hidden', minWidth: '120px'
    });
    var fill = el('div', 'rpg-bar-fill');
    setStyle(fill, {
      position: 'absolute', left: '0', top: '0', bottom: '0', width: '100%',
      background: color || '#4caf50', transition: 'width .18s ease'
    });
    var label = el('div', 'rpg-bar-label');
    setStyle(label, {
      position: 'absolute', left: '0', right: '0', top: '0', bottom: '0',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontSize: '11px', color: '#fff', textShadow: '0 1px 2px #000',
      pointerEvents: 'none', whiteSpace: 'nowrap'
    });
    wrap.appendChild(fill);
    wrap.appendChild(label);
    wrap._fill = fill;
    wrap._label = label;
    return wrap;
  }
  function setBar(bar, cur, max, text, color) {
    if (!bar || !bar._fill) return;
    bar._fill.style.width = barWidthPct(cur, max) + '%';
    if (color) bar._fill.style.background = color;
    bar._label.textContent = text != null ? text
      : (formatNumber(Math.ceil(cur)) + ' / ' + formatNumber(Math.ceil(max)));
  }
  function sectionTitle(text) {
    var h = el('div', 'rpg-section-title', text);
    setStyle(h, {
      fontWeight: '700', fontSize: '15px', margin: '10px 0 6px',
      color: '#ffd54f', borderBottom: '1px solid rgba(255,255,255,.18)',
      paddingBottom: '4px'
    });
    return h;
  }
  function kvRow(label, value) {
    var row = el('div', 'rpg-kv');
    setStyle(row, {
      display: 'flex', justifyContent: 'space-between', gap: '12px',
      padding: '2px 0', fontSize: '13px'
    });
    var l = el('span', 'rpg-kv-label', label);
    setStyle(l, { opacity: '0.8' });
    var v = el('span', 'rpg-kv-value', String(value));
    setStyle(v, { fontWeight: '600' });
    row.appendChild(l);
    row.appendChild(v);
    return row;
  }

  // ============================================================
  // Game:單一視窗的遊戲實例 (single:true,全域只保留一個)
  // ============================================================
  var activeGame = null;

  function Game(win, args) {
    this.win = win || null;
    this.args = obj(args);
    this.state = createGameState();
    this.destroyed = false;
    this.rafId = null;
    this.lastTs = 0;
    this.keysDown = {};
    this.keybinds = keybindMap(this.state.settings.keybinds);
    this.mouse = { x: 0, y: 0, down: false, worldX: 0, worldY: 0 };
    this.clickTarget = null;      // 點擊移動目標 {x,y}
    this.target = null;           // 目前鎖定敵人實體
    this.enemies = [];            // 場上敵人實體
    this.npcs = [];               // 場上 NPC 實體
    this.companions = [];         // 場上同伴實體 {char,x,y,...}
    this.traps = [];
    this.explored = {};
    this.drops = [];              // 地面掉落 {x,y,item,gold,t}
    this.pois = [];               // 互動點 {kind,x,y,...}
    this.spawners = [];           // 敵人生成點 {x,y,enemyId,level,timer,alive}
    this.map = null;              // 目前區域地圖資料
    this.mapW = 48;
    this.mapH = 36;
    this.obstacles = {};          // "x,y" -> true
    this.camera = null;
    this.zoom = 1;
    this.battle = null;           // RPG.combat battle state
    this.battleEnemies = [];
    this.cooldowns = {};          // skillId -> 剩餘秒
    this.attackCd = 0;
    this.dodgeT = 0;
    this.dodgeCd = 0;
    this.dodgeDir = { x: 0, y: 1 };
    this.hurtFlash = 0;
    this.shake = 0;
    this.particles = null;
    this.floaters = [];           // 後備浮動文字
    this.toasts = [];
    this.logLines = [];
    this.panel = null;            // 目前開啟面板 id
    this.panelData = {};
    this.dialogue = null;         // {npc, state}
    this.shopState = null;
    this.craftTab = null;
    this.invSort = 'rarity';
    this.invFilter = 'all';
    this.sellMode = false;
    this.selectedItem = null;
    this.weatherTimer = 0;
    this.autosaveTimer = 0;
    this.achievementTimer = 0;
    this.spawnTimer = 0;
    this.tutorialIndex = -1;
    this.paused = false;
    this.audio = null;
    this.musicMood = null;
    this.gamepadPrev = {};
    this.touch = { active: false, joyX: 0, joyY: 0, joyId: null };
    this.bossRef = null;
    this.victoryShown = {};
    this.listeners = [];          // [target,type,fn] 供清理
    this.rng = makeRng(this.state.seed ^ 0x5eed);
    this.buildDom();
    this.bindInput();
    this.initAudio();
    this.showTitle();
    this.startLoop();
  }
  Game.prototype.on = function (target, type, fn, opts) {
    if (!target || !target.addEventListener) return;
    target.addEventListener(type, fn, opts);
    this.listeners.push([target, type, fn, opts]);
  };
  Game.prototype.sfx = function (name) {
    if (this.state.settings.muted) return;
    if (this.audio && typeof this.audio.playSfx === 'function') {
      call(this.audio.playSfx.bind(this.audio), null, name);
      return;
    }
    if (RPG.audio && typeof RPG.audio.playSfx === 'function') {
      call(RPG.audio.playSfx, null, name);
    }
  };
  Game.prototype.initAudio = function () {
    if (RPG.audio && typeof RPG.audio.createPlayer === 'function') {
      this.audio = call(RPG.audio.createPlayer, null, {
        masterVolume: this.state.settings.masterVolume,
        musicVolume: this.state.settings.musicVolume,
        sfxVolume: this.state.settings.sfxVolume
      });
    }
    this.applyAudioSettings();
  };
  Game.prototype.applyAudioSettings = function () {
    var s = this.state.settings;
    if (this.audio) {
      if (typeof this.audio.setVolume === 'function') {
        call(this.audio.setVolume.bind(this.audio), null, 'master', s.muted ? 0 : s.masterVolume);
        call(this.audio.setVolume.bind(this.audio), null, 'music', s.musicVolume);
        call(this.audio.setVolume.bind(this.audio), null, 'sfx', s.sfxVolume);
      }
      if (typeof this.audio.setMuted === 'function') {
        call(this.audio.setMuted.bind(this.audio), null, !!s.muted);
      }
    }
  };
  Game.prototype.startMusicForZone = function () {
    if (this.state.settings.muted) return;
    var mood = null;
    if (RPG.audio && typeof RPG.audio.moodForZone === 'function') {
      mood = call(RPG.audio.moodForZone, null, this.state.zoneId, this.state.dungeon);
    }
    if (!mood) {
      mood = this.state.dungeon ? 'dungeon'
        : (isTownZone(zoneById(this.state.zoneId)) ? 'town' : 'field');
    }
    if (mood === this.musicMood) return;
    this.musicMood = mood;
    if (this.audio && typeof this.audio.startMusic === 'function') {
      call(this.audio.startMusic.bind(this.audio), null, mood);
    } else if (RPG.audio && typeof RPG.audio.startMusic === 'function') {
      call(RPG.audio.startMusic, null, mood);
    }
  };
  Game.prototype.stopMusic = function () {
    this.musicMood = null;
    if (this.audio && typeof this.audio.stopMusic === 'function') {
      call(this.audio.stopMusic.bind(this.audio), null);
    } else if (RPG.audio && typeof RPG.audio.stopMusic === 'function') {
      call(RPG.audio.stopMusic, null);
    }
  };

  // ---------- DOM 骨架 ----------
  Game.prototype.buildDom = function () {
    var body = this.win && this.win.body ? this.win.body : null;
    if (!body) {
      // 無視窗 body 時建立游離根節點 (整合環境異常也不 throw)
      body = el('div');
    }
    clearNode(body);
    var root = el('div', 'rpg-root');
    setStyle(root, {
      position: 'relative', width: '100%', height: '100%', minHeight: '480px',
      overflow: 'hidden', background: '#10141c', color: '#eceff1',
      fontFamily: '"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif',
      userSelect: 'none', WebkitUserSelect: 'none'
    });
    root.tabIndex = 0;
    this.root = root;
    body.appendChild(root);

    this.canvas = el('canvas', 'rpg-canvas');
    setStyle(this.canvas, {
      position: 'absolute', left: '0', top: '0', width: '100%', height: '100%',
      display: 'block', background: '#1a2233'
    });
    root.appendChild(this.canvas);
    this.ctx = this.canvas.getContext ? this.canvas.getContext('2d') : null;

    // HUD 層
    this.hud = el('div', 'rpg-hud');
    setStyle(this.hud, {
      position: 'absolute', left: '0', top: '0', right: '0', bottom: '0',
      pointerEvents: 'none', display: 'none'
    });
    root.appendChild(this.hud);
    this.buildHud();

    // 螢幕層 (標題/創角/死亡)
    this.screenLayer = el('div', 'rpg-screen-layer');
    setStyle(this.screenLayer, {
      position: 'absolute', left: '0', top: '0', right: '0', bottom: '0',
      overflow: 'auto'
    });
    root.appendChild(this.screenLayer);

    // 面板層
    this.panelLayer = el('div', 'rpg-panel-layer');
    setStyle(this.panelLayer, {
      position: 'absolute', left: '0', top: '0', right: '0', bottom: '0',
      display: 'none', alignItems: 'center', justifyContent: 'center',
      background: 'rgba(5,8,14,.55)', zIndex: '30'
    });
    root.appendChild(this.panelLayer);

    // 對話層
    this.dialogueLayer = el('div', 'rpg-dialogue-layer');
    setStyle(this.dialogueLayer, {
      position: 'absolute', left: '0', right: '0', bottom: '0',
      display: 'none', zIndex: '40', pointerEvents: 'none'
    });
    root.appendChild(this.dialogueLayer);

    // 橫幅 (首領/勝利/區域)
    this.banner = el('div', 'rpg-banner');
    setStyle(this.banner, {
      position: 'absolute', left: '0', right: '0', top: '18%',
      textAlign: 'center', pointerEvents: 'none', zIndex: '50',
      display: 'none', textShadow: '0 2px 12px #000'
    });
    root.appendChild(this.banner);
    this.bannerTimer = 0;

    // Toast 層
    this.toastLayer = el('div', 'rpg-toast-layer');
    setStyle(this.toastLayer, {
      position: 'absolute', right: '12px', bottom: '96px', zIndex: '60',
      display: 'flex', flexDirection: 'column', gap: '6px',
      alignItems: 'flex-end', pointerEvents: 'none'
    });
    root.appendChild(this.toastLayer);

    // Tooltip
    this.tooltip = el('div', 'rpg-tooltip');
    setStyle(this.tooltip, {
      position: 'absolute', zIndex: '80', display: 'none', maxWidth: '280px',
      background: 'rgba(10,14,22,.95)', border: '1px solid rgba(255,213,79,.6)',
      borderRadius: '8px', padding: '8px 10px', fontSize: '12px',
      lineHeight: '1.55', pointerEvents: 'none', whiteSpace: 'pre-line',
      boxShadow: '0 6px 24px rgba(0,0,0,.6)'
    });
    root.appendChild(this.tooltip);

    // 教學層
    this.tutorialLayer = el('div', 'rpg-tutorial');
    setStyle(this.tutorialLayer, {
      position: 'absolute', left: '50%', bottom: '110px',
      transform: 'translateX(-50%)', zIndex: '70', display: 'none',
      maxWidth: '520px', width: 'calc(100% - 40px)'
    });
    root.appendChild(this.tutorialLayer);

    // 觸控層
    this.touchLayer = el('div', 'rpg-touch');
    setStyle(this.touchLayer, {
      position: 'absolute', left: '0', right: '0', bottom: '0', height: '180px',
      display: 'none', zIndex: '25', pointerEvents: 'none'
    });
    root.appendChild(this.touchLayer);
    this.buildTouchControls();

    this.resizeCanvas();
  };
  Game.prototype.resizeCanvas = function () {
    if (!this.canvas || !this.root) return;
    var w = this.root.clientWidth || 1100;
    var h = this.root.clientHeight || 720;
    var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    dpr = Math.min(2, dpr);
    this.canvas.width = Math.max(320, Math.floor(w * dpr));
    this.canvas.height = Math.max(240, Math.floor(h * dpr));
    this.viewW = w;
    this.viewH = h;
    this.dpr = dpr;
  };

  // ---------- HUD ----------
  Game.prototype.buildHud = function () {
    var hud = this.hud;
    // 左上:角色狀態
    var status = el('div', 'rpg-status');
    setStyle(status, {
      position: 'absolute', left: '12px', top: '10px', width: '250px',
      background: 'rgba(10,14,22,.72)', border: '1px solid rgba(255,255,255,.16)',
      borderRadius: '10px', padding: '8px 10px', pointerEvents: 'auto'
    });
    this.hudName = el('div', 'rpg-hud-name', '冒險者');
    setStyle(this.hudName, { fontWeight: '700', fontSize: '14px', marginBottom: '4px' });
    this.hudHp = barEl('rpg-bar-hp', hpBarColor(1, 1));
    this.hudMp = barEl('rpg-bar-mp', mpBarColor());
    setStyle(this.hudMp, { marginTop: '4px', height: '11px' });
    this.hudXp = barEl('rpg-bar-xp', xpBarColor());
    setStyle(this.hudXp, { marginTop: '4px', height: '8px' });
    this.hudBuffs = el('div', 'rpg-buffs');
    setStyle(this.hudBuffs, {
      display: 'flex', gap: '4px', marginTop: '5px', flexWrap: 'wrap',
      minHeight: '0', fontSize: '12px'
    });
    status.appendChild(this.hudName);
    status.appendChild(this.hudHp);
    status.appendChild(this.hudMp);
    status.appendChild(this.hudXp);
    status.appendChild(this.hudBuffs);
    hud.appendChild(status);

    // 左上下方:隊伍框架
    this.hudParty = el('div', 'rpg-party-frames');
    setStyle(this.hudParty, {
      position: 'absolute', left: '12px', top: '150px', width: '210px',
      display: 'flex', flexDirection: 'column', gap: '5px', pointerEvents: 'auto'
    });
    hud.appendChild(this.hudParty);

    // 右上:區域/時鐘/天氣/金幣 + 小地圖
    var info = el('div', 'rpg-zone-info');
    setStyle(info, {
      position: 'absolute', right: '12px', top: '10px', textAlign: 'right',
      background: 'rgba(10,14,22,.72)', border: '1px solid rgba(255,255,255,.16)',
      borderRadius: '10px', padding: '8px 10px', pointerEvents: 'auto',
      minWidth: '170px'
    });
    this.hudZone = el('div', 'rpg-hud-zone', '—');
    setStyle(this.hudZone, { fontWeight: '700', fontSize: '14px', color: '#ffd54f' });
    this.hudClock = el('div', 'rpg-hud-clock', '');
    setStyle(this.hudClock, { fontSize: '12px', opacity: '0.9' });
    this.hudGold = el('div', 'rpg-hud-gold', '💰 0');
    setStyle(this.hudGold, { fontSize: '13px', color: '#ffe082', fontWeight: '700' });
    this.minimap = el('canvas', 'rpg-minimap');
    this.minimap.width = 150;
    this.minimap.height = 150;
    setStyle(this.minimap, {
      display: 'block', marginTop: '6px', marginLeft: 'auto',
      border: '1px solid rgba(255,255,255,.3)', borderRadius: '8px',
      background: 'rgba(0,0,0,.6)'
    });
    info.appendChild(this.hudZone);
    info.appendChild(this.hudClock);
    info.appendChild(this.hudGold);
    info.appendChild(this.minimap);
    hud.appendChild(info);

    // 右側:任務追蹤
    this.hudQuests = el('div', 'rpg-quest-tracker');
    setStyle(this.hudQuests, {
      position: 'absolute', right: '12px', top: '300px', width: '230px',
      background: 'rgba(10,14,22,.6)', borderRadius: '10px',
      padding: '8px 10px', fontSize: '12px', lineHeight: '1.6',
      pointerEvents: 'auto'
    });
    hud.appendChild(this.hudQuests);

    // 目標框架 (上方中央)
    this.hudTarget = el('div', 'rpg-target-frame');
    setStyle(this.hudTarget, {
      position: 'absolute', left: '50%', top: '10px',
      transform: 'translateX(-50%)', width: '280px', display: 'none',
      background: 'rgba(10,14,22,.72)', border: '1px solid rgba(239,83,80,.5)',
      borderRadius: '10px', padding: '6px 10px', pointerEvents: 'auto'
    });
    this.hudTargetName = el('div', 'rpg-target-name', '');
    setStyle(this.hudTargetName, {
      fontWeight: '700', fontSize: '13px', textAlign: 'center', marginBottom: '3px'
    });
    this.hudTargetHp = barEl('rpg-bar-target', '#e53935');
    this.hudTarget.appendChild(this.hudTargetName);
    this.hudTarget.appendChild(this.hudTargetHp);
    hud.appendChild(this.hudTarget);

    // 首領血條 (下方中央上方)
    this.hudBoss = el('div', 'rpg-boss-bar');
    setStyle(this.hudBoss, {
      position: 'absolute', left: '50%', bottom: '118px',
      transform: 'translateX(-50%)', width: 'min(560px,80%)', display: 'none',
      pointerEvents: 'none'
    });
    this.hudBossName = el('div', 'rpg-boss-name', '');
    setStyle(this.hudBossName, {
      textAlign: 'center', fontWeight: '800', fontSize: '16px',
      color: '#ff8a80', textShadow: '0 2px 8px #000', marginBottom: '3px'
    });
    this.hudBossHp = barEl('rpg-bar-boss', '#c62828');
    setStyle(this.hudBossHp, { height: '18px' });
    this.hudBoss.appendChild(this.hudBossName);
    this.hudBoss.appendChild(this.hudBossHp);
    hud.appendChild(this.hudBoss);

    // 互動提示
    this.hudInteract = el('div', 'rpg-interact-hint');
    setStyle(this.hudInteract, {
      position: 'absolute', left: '50%', bottom: '150px',
      transform: 'translateX(-50%)', display: 'none',
      background: 'rgba(10,14,22,.85)', border: '1px solid rgba(255,213,79,.7)',
      borderRadius: '999px', padding: '5px 14px', fontSize: '13px',
      pointerEvents: 'none', whiteSpace: 'nowrap'
    });
    hud.appendChild(this.hudInteract);

    // 底部中央:快捷欄
    this.hotbarEl = el('div', 'rpg-hotbar');
    setStyle(this.hotbarEl, {
      position: 'absolute', left: '50%', bottom: '12px',
      transform: 'translateX(-50%)', display: 'flex', gap: '6px',
      pointerEvents: 'auto'
    });
    hud.appendChild(this.hotbarEl);
    this.buildHotbar();

    // 左下:戰鬥紀錄
    this.logEl = el('div', 'rpg-combat-log');
    setStyle(this.logEl, {
      position: 'absolute', left: '12px', bottom: '12px', width: '320px',
      maxHeight: '150px', overflow: 'hidden', fontSize: '12px',
      lineHeight: '1.55', background: 'rgba(10,14,22,.55)',
      borderRadius: '10px', padding: '6px 9px', pointerEvents: 'auto',
      display: 'none'
    });
    hud.appendChild(this.logEl);

    // 右下:功能按鈕列
    var menu = el('div', 'rpg-menu-bar');
    setStyle(menu, {
      position: 'absolute', right: '12px', bottom: '12px',
      display: 'flex', gap: '5px', pointerEvents: 'auto', flexWrap: 'wrap',
      justifyContent: 'flex-end', maxWidth: '300px'
    });
    var self = this;
    var menuDefs = [
      ['🎒 背包', 'inventory'], ['🧑 角色', 'character'], ['📜 任務', 'quests'],
      ['🗺️ 地圖', 'map'], ['👥 隊伍', 'party'], ['⚒️ 製作', 'craft'],
      ['🏆 成就', 'achievements'], ['💾 存檔', 'save'], ['⚙️ 設定', 'settings']
    ];
    menuDefs.forEach(function (def) {
      var b = btn('rpg-menu-btn', def[0], function () { self.togglePanel(def[1]); });
      setStyle(b, { fontSize: '12px', padding: '5px 8px' });
      menu.appendChild(b);
    });
    hud.appendChild(menu);
  };
  Game.prototype.buildHotbar = function () {
    clearNode(this.hotbarEl);
    this.hotbarSlots = [];
    var labels = ['1', '2', '3', '4', 'Q', 'R', 'F', 'G'];
    var self = this;
    for (var i = 0; i < 8; i++) {
      (function (index) {
        var slot = el('div', 'rpg-slot rpg-hotbar-slot');
        setStyle(slot, {
          position: 'relative', width: '52px', height: '52px',
          background: 'rgba(10,14,22,.8)', border: '1px solid rgba(255,255,255,.3)',
          borderRadius: '9px', cursor: 'pointer', overflow: 'hidden',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontSize: '22px'
        });
        var icon = el('span', 'rpg-hotbar-icon', '');
        var key = el('span', 'rpg-hotbar-key', labels[index]);
        setStyle(key, {
          position: 'absolute', left: '4px', top: '2px', fontSize: '10px',
          color: '#ffd54f', fontWeight: '700'
        });
        var cd = el('div', 'rpg-hotbar-cd');
        setStyle(cd, {
          position: 'absolute', left: '0', right: '0', bottom: '0', height: '0%',
          background: 'rgba(0,0,0,.65)', pointerEvents: 'none'
        });
        var cdText = el('span', 'rpg-hotbar-cd-text', '');
        setStyle(cdText, {
          position: 'absolute', left: '0', right: '0', top: '50%',
          transform: 'translateY(-50%)', textAlign: 'center', fontSize: '13px',
          fontWeight: '800', color: '#fff', textShadow: '0 1px 3px #000'
        });
        var cost = el('span', 'rpg-hotbar-cost', '');
        setStyle(cost, {
          position: 'absolute', right: '4px', bottom: '2px', fontSize: '10px',
          color: '#90caf9'
        });
        slot.appendChild(icon);
        slot.appendChild(key);
        slot.appendChild(cd);
        slot.appendChild(cdText);
        slot.appendChild(cost);
        slot.addEventListener('click', function () { self.useHotbarSlot(index); });
        slot.addEventListener('mouseenter', function (ev) {
          var id = self.state.hotbar[index];
          if (id) self.showTooltip(skillTooltipLines(id, self.state.char), ev);
        });
        slot.addEventListener('mouseleave', function () { self.hideTooltip(); });
        self.hotbarEl.appendChild(slot);
        self.hotbarSlots.push({ root: slot, icon: icon, cd: cd, cdText: cdText, cost: cost });
      })(i);
    }
  };
  function skillTooltipLines(id, char) {
    var def = skillDef(id) || {};
    var lines = [];
    lines.push(skillIcon(id) + ' ' + skillName(id));
    if (def.desc || def.description) lines.push(String(def.desc || def.description));
    lines.push('魔力消耗:' + skillMpCost(id) + ' · 冷卻:' + skillCooldown(id) + ' 秒');
    if (isNum(def.damage) || isNum(def.power)) {
      lines.push('威力:' + formatNumber(def.damage || def.power));
    }
    if (def.element) lines.push('屬性:' + def.element);
    if (def.range) lines.push('射程:' + def.range);
    var known = char ? knownSkillIds(char).indexOf(id) >= 0 : false;
    if (!known) lines.push('(尚未習得)');
    return lines;
  }
  Game.prototype.updateHud = function () {
    var state = this.state;
    var char = state.char;
    if (!char) return;
    var d = derived(char);
    var maxHp = isNum(char.maxHp) ? char.maxHp : d.maxHp;
    var maxMp = isNum(char.maxMp) ? char.maxMp : d.maxMp;
    this.hudName.textContent = classIcon(charClassId(char)) + ' ' + charName(char) +
      ' · ' + className(charClassId(char)) + ' Lv.' + charLevel(char);
    setBar(this.hudHp, charHp(char), maxHp, null, hpBarColor(charHp(char), maxHp));
    setBar(this.hudMp, charMp(char), maxMp);
    var xp = xpProgress(char);
    setBar(this.hudXp, xp.cur, xp.need,
      '經驗 ' + formatNumber(xp.cur) + ' / ' + formatNumber(xp.need));
    this.hudGold.textContent = '💰 ' + formatGold(charGold(char)) + ' 金幣';
    // 區域/時鐘/天氣
    var zoneLabel = this.state.dungeon
      ? zoneName(state.zoneId) + ' · 地城 ' + (this.state.dungeon.floor || 1) + 'F'
      : zoneName(state.zoneId);
    this.hudZone.textContent = zoneLabel;
    var clockText = '';
    var world = obj(state.world);
    var clock = world.clock || state.clock;
    if (clock) {
      clockText = call(RPG.formatClock, null, clock) || formatClockFallback(clock);
      var phase = call(RPG.clockPhase, null, clock);
      if (phase) clockText += ' ' + phaseLabel(phase);
      if (isNum(clock.day)) clockText = '第 ' + clock.day + ' 天 ' + clockText;
    }
    var weather = world.weather || state.weather;
    if (weather) clockText += ' · ' + weatherLabel(weather);
    clockText += ' · ' + difficultyName(state.settings.difficulty);
    this.hudClock.textContent = clockText;
    this.minimap.style.display = state.settings.showMinimap ? 'block' : 'none';
    this.hudQuests.style.display = state.settings.showQuestTracker ? 'block' : 'none';
    this.logEl.style.display = state.settings.showCombatLog ? 'block' : 'none';
    this.updateBuffs();
    this.updatePartyFrames();
    this.updateQuestTracker();
    this.updateTargetFrame();
    this.updateBossBar();
    this.updateHotbar();
  };
  Game.prototype.updateBuffs = function () {
    clearNode(this.hudBuffs);
    var char = this.state.char;
    var statuses = arr(obj(char).statuses || obj(char).buffs);
    var self = this;
    statuses.slice(0, 10).forEach(function (st) {
      var id = isObj(st) ? (st.id || st.type) : st;
      var chip = el('span', 'rpg-buff', statusIcon(id) + (isObj(st) && isNum(st.remaining)
        ? ' ' + Math.ceil(st.remaining) + 's' : ''));
      setStyle(chip, {
        background: 'rgba(255,255,255,.12)', borderRadius: '6px',
        padding: '1px 6px', fontSize: '11px'
      });
      chip.title = statusName(id);
      self.hudBuffs.appendChild(chip);
    });
    if (this.dodgeCd > 0) {
      var dodge = el('span', 'rpg-buff', '💨 ' + this.dodgeCd.toFixed(1) + 's');
      setStyle(dodge, {
        background: 'rgba(255,255,255,.12)', borderRadius: '6px',
        padding: '1px 6px', fontSize: '11px'
      });
      this.hudBuffs.appendChild(dodge);
    }
  };
  function statusIcon(id) {
    var icons = {
      poison: '☠️', burn: '🔥', freeze: '❄️', stun: '💫', bleed: '🩸',
      regen: '💚', shield: '🛡️', haste: '⚡', slow: '🐌', atkUp: '⚔️',
      defUp: '🧱', critUp: '🎯', invisible: '👻', curse: '🌑', bless: '✨'
    };
    return icons[id] || '✦';
  }
  function statusName(id) {
    var names = {
      poison: '中毒', burn: '燃燒', freeze: '凍結', stun: '暈眩', bleed: '流血',
      regen: '再生', shield: '護盾', haste: '加速', slow: '緩速', atkUp: '攻擊提升',
      defUp: '防禦提升', critUp: '暴擊提升', invisible: '隱形', curse: '詛咒', bless: '祝福'
    };
    return names[id] || str(id, '狀態');
  }
  Game.prototype.partyMembers = function () {
    var party = obj(this.state.party);
    var members = arr(party.members);
    // 過濾掉主角本人 (部分實作把 leader 也放進 members)
    return members.filter(function (m) {
      return m && m !== this.state.char && m.id !== obj(this.state.char).id;
    }, this);
  };
  Game.prototype.updatePartyFrames = function () {
    clearNode(this.hudParty);
    var members = this.partyMembers();
    var self = this;
    members.slice(0, 3).forEach(function (m) {
      var frame = el('div', 'rpg-party-frame');
      setStyle(frame, {
        background: 'rgba(10,14,22,.72)', border: '1px solid rgba(255,255,255,.16)',
        borderRadius: '9px', padding: '5px 8px'
      });
      var name = el('div', '', classIcon(charClassId(m)) + ' ' + charName(m) +
        ' Lv.' + charLevel(m));
      setStyle(name, { fontSize: '12px', fontWeight: '700', marginBottom: '3px' });
      var d = derived(m);
      var hp = barEl('rpg-bar-party', hpBarColor(charHp(m), d.maxHp));
      setStyle(hp, { height: '10px' });
      setBar(hp, charHp(m), isNum(m.maxHp) ? m.maxHp : d.maxHp, null,
        hpBarColor(charHp(m), d.maxHp));
      frame.appendChild(name);
      frame.appendChild(hp);
      self.hudParty.appendChild(frame);
    });
  };
  Game.prototype.updateQuestTracker = function () {
    var lines = this.trackedQuestLines();
    clearNode(this.hudQuests);
    if (!lines.length) {
      this.hudQuests.appendChild(el('div', '', '📜 尚無追蹤任務'));
      var hint = el('div', '', '找頭上有 ! 的 NPC 接任務');
      setStyle(hint, { opacity: '0.75' });
      this.hudQuests.appendChild(hint);
      return;
    }
    lines.forEach(function (line, i) {
      var node = el('div', i === 0 ? 'rpg-quest-track-title' : '', line);
      if (i === 0) setStyle(node, { fontWeight: '700', color: '#ffd54f' });
      this.hudQuests.appendChild(node);
    }, this);
  };
  Game.prototype.trackedQuestLines = function () {
    var state = this.state;
    var active = this.activeQuests();
    if (!active.length) return [];
    var tracked = null;
    for (var i = 0; i < active.length; i++) {
      if (active[i].id === state.trackedQuestId) tracked = active[i];
    }
    if (!tracked) tracked = active[0];
    var lines = ['📜 ' + questName(tracked.id)];
    var progress = call(RPG.questProgressText, null, state.questLog, tracked.id) ||
      call(RPG.questProgressText, null, tracked);
    if (typeof progress === 'string' && progress) {
      progress.split('\n').forEach(function (l) { lines.push('· ' + l); });
    } else if (Array.isArray(progress)) {
      progress.forEach(function (l) { lines.push('· ' + l); });
    } else {
      this.objectiveLines(tracked).forEach(function (l) { lines.push('· ' + l); });
    }
    if (active.length > 1) lines.push('(另有 ' + (active.length - 1) + ' 個任務進行中)');
    return lines;
  };
  Game.prototype.objectiveLines = function (questEntry) {
    var def = questDef(questEntry.id) || {};
    var objectives = arr(def.objectives || questEntry.objectives);
    var progress = obj(questEntry.progress);
    if (!objectives.length) return [str(def.desc || def.description, '進行中…')];
    return objectives.map(function (ob, i) {
      var label = str(obj(ob).label || obj(ob).desc || obj(ob).text, '目標 ' + (i + 1));
      var need = int(obj(ob).count || obj(ob).need || obj(ob).amount, 1);
      var cur = isNum(progress[i]) ? progress[i]
        : (isNum(progress[obj(ob).id]) ? progress[obj(ob).id] : 0);
      var done = cur >= need;
      return (done ? '✔ ' : '') + label + ' (' + Math.min(cur, need) + '/' + need + ')';
    });
  };
  Game.prototype.activeQuests = function () {
    var list = call(RPG.activeQuestList, null, this.state.questLog);
    if (Array.isArray(list)) {
      return list.map(function (q) {
        return isObj(q) ? Object.assign({ id: q.id || q.questId }, q) : { id: q };
      }).filter(function (q) { return q.id; });
    }
    var log = obj(this.state.questLog);
    var active = log.active;
    if (Array.isArray(active)) {
      return active.map(function (q) {
        return isObj(q) ? Object.assign({ id: q.id || q.questId }, q) : { id: q };
      }).filter(function (q) { return q.id; });
    }
    if (isObj(active)) {
      return keys(active).map(function (id) {
        return Object.assign({ id: id }, obj(active[id]));
      });
    }
    return [];
  };
  Game.prototype.updateTargetFrame = function () {
    var t = this.target;
    if (!t || t.hp <= 0) {
      this.hudTarget.style.display = 'none';
      return;
    }
    this.hudTarget.style.display = 'block';
    var label = (t.elite ? '⭐ ' : '') + (t.boss ? '👑 ' : '') + str(t.name, '敵人') +
      ' Lv.' + int(t.level, 1);
    this.hudTargetName.textContent = label;
    setBar(this.hudTargetHp, t.hp, t.maxHp, null, hpBarColor(t.hp, t.maxHp));
  };
  Game.prototype.updateBossBar = function () {
    var boss = this.bossRef;
    if (!boss || boss.hp <= 0) {
      this.hudBoss.style.display = 'none';
      return;
    }
    this.hudBoss.style.display = 'block';
    this.hudBossName.textContent = '👑 ' + str(boss.name, '首領');
    setBar(this.hudBossHp, boss.hp, boss.maxHp, null, hpBarColor(boss.hp, boss.maxHp));
  };
  Game.prototype.updateHotbar = function () {
    var char = this.state.char;
    for (var i = 0; i < 8; i++) {
      var slot = this.hotbarSlots[i];
      var id = this.state.hotbar[i];
      if (!id) {
        slot.icon.textContent = '';
        slot.cd.style.height = '0%';
        slot.cdText.textContent = '';
        slot.cost.textContent = '';
        slot.root.style.opacity = '0.55';
        continue;
      }
      slot.root.style.opacity = '1';
      slot.icon.textContent = skillIcon(id);
      slot.cost.textContent = String(skillMpCost(id));
      var remain = this.cooldowns[id] || 0;
      var total = skillCooldown(id);
      if (remain > 0) {
        slot.cd.style.height = Math.round(clamp01(remain / total) * 100) + '%';
        slot.cdText.textContent = remain >= 1 ? String(Math.ceil(remain)) : remain.toFixed(1);
      } else {
        slot.cd.style.height = '0%';
        slot.cdText.textContent = '';
      }
      var enoughMp = !char || charMp(char) >= skillMpCost(id);
      slot.icon.style.filter = enoughMp ? '' : 'grayscale(1) brightness(.6)';
      slot.root.style.borderColor = remain > 0 ? 'rgba(255,255,255,.3)' : 'rgba(255,213,79,.75)';
    }
  };

  // ---------- 通知/紀錄/橫幅/浮動文字 ----------
  Game.prototype.toast = function (text, kind) {
    var colors = {
      info: 'rgba(38,50,66,.95)', success: 'rgba(27,94,32,.95)',
      warn: 'rgba(230,126,34,.95)', error: 'rgba(183,28,28,.95)',
      loot: 'rgba(74,20,140,.95)', quest: 'rgba(13,71,161,.95)'
    };
    var node = el('div', 'rpg-toast', text);
    setStyle(node, {
      background: colors[kind] || colors.info, color: '#fff',
      border: '1px solid rgba(255,255,255,.25)', borderRadius: '9px',
      padding: '7px 12px', fontSize: '13px', maxWidth: '340px',
      boxShadow: '0 4px 16px rgba(0,0,0,.5)'
    });
    this.toastLayer.appendChild(node);
    var entry = { node: node, t: 4.2 };
    this.toasts.push(entry);
    while (this.toasts.length > TOAST_LIMIT) {
      var old = this.toasts.shift();
      if (old.node.parentNode) old.node.parentNode.removeChild(old.node);
    }
    this.log(text, kind);
  };
  Game.prototype.log = function (text, kind) {
    var time = '';
    var clock = obj(this.state.world).clock;
    if (clock) time = '[' + formatClockFallback(clock) + '] ';
    this.logLines.push({ text: time + text, kind: kind || 'info' });
    if (this.logLines.length > LOG_LIMIT) {
      this.logLines.splice(0, this.logLines.length - LOG_LIMIT);
    }
    this.renderLog();
  };
  Game.prototype.renderLog = function () {
    if (!this.logEl) return;
    clearNode(this.logEl);
    var colors = {
      info: '#cfd8dc', success: '#a5d6a7', warn: '#ffcc80', error: '#ef9a9a',
      loot: '#ce93d8', quest: '#90caf9', combat: '#fff9c4'
    };
    var tail = this.logLines.slice(-9);
    tail.forEach(function (line) {
      var node = el('div', 'rpg-log-line', line.text);
      setStyle(node, { color: colors[line.kind] || colors.info });
      this.logEl.appendChild(node);
    }, this);
  };
  Game.prototype.showBanner = function (title, subtitle, color) {
    clearNode(this.banner);
    var t = el('div', 'rpg-banner-title', title);
    setStyle(t, {
      fontSize: '40px', fontWeight: '900', letterSpacing: '4px',
      color: color || '#ffd54f'
    });
    this.banner.appendChild(t);
    if (subtitle) {
      var s = el('div', 'rpg-banner-sub', subtitle);
      setStyle(s, { fontSize: '16px', color: '#eceff1', marginTop: '4px' });
      this.banner.appendChild(s);
    }
    this.banner.style.display = 'block';
    this.banner.style.opacity = '1';
    this.bannerTimer = 3.2;
  };
  Game.prototype.floater = function (x, y, text, color, big) {
    if (!this.state.settings.showDamageNumbers && !big) return;
    // 優先使用 render 模組的浮動文字
    if (RPG.render && typeof RPG.render.addFloatingText === 'function') {
      var ok = call(RPG.render.addFloatingText, null, {
        x: x, y: y, text: text, color: color || '#fff', big: !!big
      });
      if (ok !== null && ok !== false) return;
    }
    this.floaters.push({
      x: x, y: y, text: String(text), color: color || '#ffffff',
      t: 0, life: big ? 1.6 : 1.1, big: !!big,
      vx: rngRange(this.rng, -0.4, 0.4), vy: -1.6
    });
    if (this.floaters.length > 80) this.floaters.splice(0, this.floaters.length - 80);
  };
  Game.prototype.emitParticles = function (x, y, kind, count) {
    var density = this.state.settings.particleDensity;
    if (density <= 0) return;
    count = Math.max(1, Math.round((count || 14) * density));
    if (RPG.render && typeof RPG.render.emit === 'function' && this.particles) {
      call(RPG.render.emit, null, this.particles, {
        x: x, y: y, kind: kind, count: count
      });
      return;
    }
    // 後備粒子:借用 floaters 的小點
    var colors = {
      hit: '#ffcc80', heal: '#a5d6a7', levelup: '#ffd54f', death: '#ef9a9a',
      loot: '#ce93d8', magic: '#90caf9', fire: '#ff8a65', ice: '#b3e5fc'
    };
    for (var i = 0; i < Math.min(count, 24); i++) {
      this.floaters.push({
        x: x, y: y, text: '•', color: colors[kind] || '#ffffff',
        t: 0, life: rngRange(this.rng, 0.4, 0.9), big: false,
        vx: rngRange(this.rng, -2.4, 2.4), vy: rngRange(this.rng, -2.8, 0.4),
        particle: true
      });
    }
  };
  Game.prototype.showTooltip = function (lines, ev) {
    if (!lines || !lines.length) return;
    this.tooltip.textContent = lines.join('\n');
    this.tooltip.style.display = 'block';
    this.moveTooltip(ev);
  };
  Game.prototype.moveTooltip = function (ev) {
    if (this.tooltip.style.display === 'none' || !ev) return;
    var rect = this.root.getBoundingClientRect();
    var x = ev.clientX - rect.left + 16;
    var y = ev.clientY - rect.top + 14;
    var w = this.tooltip.offsetWidth || 240;
    var h = this.tooltip.offsetHeight || 120;
    if (x + w > rect.width - 8) x = ev.clientX - rect.left - w - 12;
    if (y + h > rect.height - 8) y = rect.height - h - 8;
    this.tooltip.style.left = Math.max(4, x) + 'px';
    this.tooltip.style.top = Math.max(4, y) + 'px';
  };
  Game.prototype.hideTooltip = function () {
    this.tooltip.style.display = 'none';
  };

  // ---------- 面板框架 ----------
  Game.prototype.openPanel = function (id, data) {
    this.panel = id;
    this.panelData = obj(data);
    this.hideTooltip();
    this.renderPanel();
    this.sfx('ui-open');
  };
  Game.prototype.closePanel = function () {
    this.panel = null;
    this.panelData = {};
    this.sellMode = false;
    this.panelLayer.style.display = 'none';
    clearNode(this.panelLayer);
    this.hideTooltip();
    if (this.root) this.root.focus();
  };
  Game.prototype.togglePanel = function (id) {
    if (this.state.screen !== 'game') return;
    if (this.panel === id) this.closePanel();
    else this.openPanel(id);
  };
  Game.prototype.panelShell = function (title, width) {
    clearNode(this.panelLayer);
    this.panelLayer.style.display = 'flex';
    var box = el('div', 'rpg-panel');
    setStyle(box, {
      width: 'min(' + (width || 720) + 'px,94%)', maxHeight: '92%',
      overflow: 'auto', background: 'rgba(16,22,34,.97)',
      border: '1px solid rgba(255,213,79,.45)', borderRadius: '14px',
      padding: '16px 18px', boxShadow: '0 18px 60px rgba(0,0,0,.7)'
    });
    var head = el('div', 'rpg-panel-head');
    setStyle(head, {
      display: 'flex', justifyContent: 'space-between', alignItems: 'center',
      marginBottom: '10px'
    });
    var h = el('div', 'rpg-panel-title', title);
    setStyle(h, { fontSize: '19px', fontWeight: '800', color: '#ffd54f' });
    var self = this;
    var close = btn('rpg-panel-close', '✕ 關閉 (Esc)', function () { self.closePanel(); });
    head.appendChild(h);
    head.appendChild(close);
    box.appendChild(head);
    var body = el('div', 'rpg-panel-body');
    box.appendChild(body);
    this.panelLayer.appendChild(box);
    return body;
  };
  Game.prototype.renderPanel = function () {
    if (!this.panel) return;
    var renderers = {
      inventory: 'renderInventory', character: 'renderCharacter',
      quests: 'renderQuestLog', map: 'renderWorldMap', shop: 'renderShop',
      craft: 'renderCraft', party: 'renderParty', achievements: 'renderAchievements',
      settings: 'renderSettings', save: 'renderSaveSlots', load: 'renderSaveSlots',
      help: 'renderHelp', pause: 'renderPause', npc: 'renderNpcMenu',
      train: 'renderTrain'
    };
    var method = renderers[this.panel];
    if (method && typeof this[method] === 'function') this[method]();
    else this.closePanel();
  };
  Game.prototype.refreshPanel = function () {
    if (this.panel) this.renderPanel();
    this.updateHud();
  };

  // ---------- 畫面切換 ----------
  Game.prototype.setScreen = function (screen) {
    this.state.screen = screen;
    var inGame = screen === 'game';
    this.hud.style.display = inGame ? 'block' : 'none';
    this.screenLayer.style.display = inGame ? 'none' : 'block';
    if (!inGame) {
      this.closePanel();
      this.hideDialogue();
      this.touchLayer.style.display = 'none';
    } else {
      this.updateTouchVisibility();
    }
    if (this.win && this.win.setTitle) {
      var titles = {
        title: 'WhiskyBoss RPG', create: 'WhiskyBoss RPG — 建立角色',
        game: 'WhiskyBoss RPG — ' + zoneName(this.state.zoneId),
        dead: 'WhiskyBoss RPG — 你倒下了'
      };
      call(this.win.setTitle.bind(this.win), null, titles[screen] || 'WhiskyBoss RPG');
    }
  };
  Game.prototype.screenShell = function (cls) {
    clearNode(this.screenLayer);
    var wrap = el('div', 'rpg-screen ' + (cls || ''));
    setStyle(wrap, {
      minHeight: '100%', display: 'flex', flexDirection: 'column',
      alignItems: 'center', justifyContent: 'center', padding: '28px 18px',
      background: 'radial-gradient(ellipse at 50% 30%,#26334d 0%,#10141c 65%)',
      boxSizing: 'border-box'
    });
    this.screenLayer.appendChild(wrap);
    return wrap;
  };
  Game.prototype.bigButton = function (text, onClick, primary) {
    var b = btn('rpg-btn-big' + (primary ? ' rpg-btn-primary' : ''), text, onClick);
    setStyle(b, {
      display: 'block', width: '300px', maxWidth: '86vw', margin: '6px auto',
      padding: '12px 18px', fontSize: '16px', fontWeight: '700',
      borderRadius: '10px', cursor: 'pointer',
      background: primary ? 'linear-gradient(180deg,#ffb300,#f57c00)' : 'rgba(255,255,255,.1)',
      color: primary ? '#1a1200' : '#eceff1',
      border: '1px solid ' + (primary ? '#ffe082' : 'rgba(255,255,255,.3)')
    });
    return b;
  };

  // ---------- 標題畫面 ----------
  Game.prototype.showTitle = function () {
    this.setScreen('title');
    this.stopMusic();
    var wrap = this.screenShell('rpg-title');
    var logo = el('div', 'rpg-title-logo', '⚔️');
    setStyle(logo, { fontSize: '64px', lineHeight: '1' });
    var title = el('div', 'rpg-title-name', 'WhiskyBoss RPG');
    setStyle(title, {
      fontSize: '52px', fontWeight: '900', letterSpacing: '3px',
      color: '#ffd54f', textShadow: '0 4px 24px rgba(255,167,38,.45)',
      textAlign: 'center'
    });
    var sub = el('div', 'rpg-title-sub', '噶瑪蘭大陸的冒險 · 即時戰鬥 / 任務 / 製作 / 地城');
    setStyle(sub, { opacity: '0.85', margin: '6px 0 22px', textAlign: 'center' });
    wrap.appendChild(logo);
    wrap.appendChild(title);
    wrap.appendChild(sub);

    var self = this;
    var slots = this.listSaveSlots();
    var hasSave = slots.some(function (s) { return !!s; });
    wrap.appendChild(this.bigButton('🆕 新遊戲', function () { self.showCreate(); }, true));
    var continueBtn = this.bigButton('▶️ 繼續遊戲', function () { self.continueGame(); });
    if (!hasSave) {
      continueBtn.disabled = true;
      continueBtn.style.opacity = '0.45';
      continueBtn.title = '尚無存檔';
    }
    wrap.appendChild(continueBtn);
    wrap.appendChild(this.bigButton('💾 讀取存檔', function () {
      self.panelData = { mode: 'load', fromTitle: true };
      self.panel = 'load';
      self.renderPanel();
    }));
    wrap.appendChild(this.bigButton('⚙️ 設定', function () {
      self.panelData = { fromTitle: true };
      self.panel = 'settings';
      self.renderPanel();
    }));
    wrap.appendChild(this.bigButton('❓ 說明 / 操作', function () {
      self.panelData = { fromTitle: true };
      self.panel = 'help';
      self.renderPanel();
    }));

    var missing = missingModules();
    if (missing.length) {
      var warn = el('div', 'rpg-missing-modules');
      setStyle(warn, {
        marginTop: '20px', maxWidth: '560px', textAlign: 'center',
        background: 'rgba(230,126,34,.16)', border: '1px solid rgba(255,167,38,.55)',
        borderRadius: '10px', padding: '10px 14px', fontSize: '13px',
        lineHeight: '1.6'
      });
      warn.textContent = '⏳ 載入中 / 缺少模組:' +
        missing.map(function (m) { return m.label; }).join('、') +
        '。遊戲將以降級模式運作,部分功能可能受限。';
      wrap.appendChild(warn);
    }
    var foot = el('div', 'rpg-title-foot',
      'WhiskyBoss Everything · 站點 #1002 · 虛構世界,所有地名與角色皆為示意');
    setStyle(foot, { marginTop: '22px', fontSize: '12px', opacity: '0.6' });
    wrap.appendChild(foot);
    this.startMusicForZone();
  };

  // ---------- 角色建立 ----------
  Game.prototype.showCreate = function () {
    this.setScreen('create');
    var wrap = this.screenShell('rpg-create');
    setStyle(wrap, { justifyContent: 'flex-start' });
    var title = el('div', 'rpg-create-title', '建立你的冒險者');
    setStyle(title, {
      fontSize: '32px', fontWeight: '900', color: '#ffd54f', marginBottom: '4px'
    });
    var sub = el('div', '', '選擇職業、取個名字、決定難度,然後踏入噶瑪蘭大陸。');
    setStyle(sub, { opacity: '0.85', marginBottom: '16px' });
    wrap.appendChild(title);
    wrap.appendChild(sub);

    var self = this;
    var draft = {
      classId: (classList()[0] || {}).id || 'warrior',
      name: randomName(this.rng),
      difficulty: this.state.settings.difficulty || 'normal'
    };
    this.createDraft = draft;

    // 名稱列
    var nameRow = el('div', 'rpg-create-name');
    setStyle(nameRow, {
      display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '16px',
      flexWrap: 'wrap', justifyContent: 'center'
    });
    var nameLabel = el('label', '', '角色名稱:');
    setStyle(nameLabel, { fontWeight: '700' });
    var nameInput = el('input', 'rpg-name-input');
    nameInput.type = 'text';
    nameInput.maxLength = 12;
    nameInput.value = draft.name;
    setStyle(nameInput, {
      padding: '9px 12px', fontSize: '16px', borderRadius: '9px',
      border: '1px solid rgba(255,213,79,.6)', background: 'rgba(0,0,0,.4)',
      color: '#fff', width: '200px', textAlign: 'center'
    });
    nameInput.addEventListener('input', function () { draft.name = nameInput.value; });
    var dice = btn('', '🎲 隨機名稱', function () {
      draft.name = randomName(self.rng);
      nameInput.value = draft.name;
      self.sfx('ui-click');
    });
    nameRow.appendChild(nameLabel);
    nameRow.appendChild(nameInput);
    nameRow.appendChild(dice);
    wrap.appendChild(nameRow);

    // 職業卡片
    var grid = el('div', 'rpg-grid rpg-class-grid');
    setStyle(grid, {
      display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(210px,1fr))',
      gap: '12px', width: 'min(980px,96%)'
    });
    wrap.appendChild(grid);
    function renderCards() {
      clearNode(grid);
      classList().forEach(function (cls) {
        var selected = draft.classId === cls.id;
        var card = el('div', 'rpg-class-card' + (selected ? ' rpg-selected' : ''));
        setStyle(card, {
          background: selected ? 'rgba(255,167,38,.18)' : 'rgba(255,255,255,.06)',
          border: '2px solid ' + (selected ? '#ffb300' : 'rgba(255,255,255,.18)'),
          borderRadius: '14px', padding: '14px', cursor: 'pointer'
        });
        var head = el('div', '', str(cls.icon, '⚔️') + ' ' + str(cls.name, cls.id));
        setStyle(head, { fontSize: '19px', fontWeight: '800', marginBottom: '5px' });
        var desc = el('div', '', str(cls.desc || cls.description, ''));
        setStyle(desc, { fontSize: '13px', opacity: '0.88', lineHeight: '1.55', minHeight: '40px' });
        card.appendChild(head);
        card.appendChild(desc);
        var base = obj(cls.base || cls.baseStats || cls.stats);
        var statKeys = ['str', 'dex', 'int', 'vit', 'wis', 'luk'];
        statKeys.forEach(function (k) {
          if (!isNum(base[k])) return;
          var row = el('div', 'rpg-class-stat');
          setStyle(row, {
            display: 'flex', alignItems: 'center', gap: '7px',
            fontSize: '12px', marginTop: '3px'
          });
          var lab = el('span', '', statLabel(k));
          setStyle(lab, { width: '34px', opacity: '0.85' });
          var track = el('div', '');
          setStyle(track, {
            flex: '1', height: '7px', background: 'rgba(0,0,0,.5)',
            borderRadius: '4px', overflow: 'hidden'
          });
          var fill = el('div', '');
          setStyle(fill, {
            height: '100%', width: clamp(base[k] / 20 * 100, 4, 100) + '%',
            background: selected ? '#ffb300' : '#78909c'
          });
          track.appendChild(fill);
          var val = el('span', '', String(base[k]));
          setStyle(val, { width: '22px', textAlign: 'right', fontWeight: '700' });
          row.appendChild(lab);
          row.appendChild(track);
          row.appendChild(val);
          card.appendChild(row);
        });
        if (isNum(cls.hp) || isNum(cls.mp)) {
          var pool = el('div', '', '❤️ ' + (cls.hp || '—') + ' · 🔵 ' + (cls.mp || '—'));
          setStyle(pool, { marginTop: '8px', fontSize: '13px', fontWeight: '700' });
          card.appendChild(pool);
        }
        var skills = arr(cls.startingSkills || cls.skills);
        if (skills.length) {
          var sk = el('div', '', '起始技能:' + skills.map(function (s) {
            return skillName(isObj(s) ? s.id : s);
          }).join('、'));
          setStyle(sk, { marginTop: '5px', fontSize: '12px', opacity: '0.85' });
          card.appendChild(sk);
        }
        card.addEventListener('click', function () {
          draft.classId = cls.id;
          self.sfx('ui-click');
          renderCards();
        });
        grid.appendChild(card);
      });
    }
    renderCards();

    // 難度
    wrap.appendChild(sectionTitle('難度'));
    var diffRow = el('div', 'rpg-difficulty-row');
    setStyle(diffRow, {
      display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center'
    });
    wrap.appendChild(diffRow);
    var diffDesc = el('div', 'rpg-difficulty-desc', '');
    setStyle(diffDesc, { marginTop: '8px', fontSize: '13px', opacity: '0.88', textAlign: 'center' });
    wrap.appendChild(diffDesc);
    function renderDiffs() {
      clearNode(diffRow);
      difficultyList().forEach(function (diff) {
        var selected = draft.difficulty === diff.id;
        var b = btn(selected ? 'rpg-btn-primary' : '', str(diff.name, diff.id), function () {
          draft.difficulty = diff.id;
          self.sfx('ui-click');
          renderDiffs();
        });
        setStyle(b, {
          padding: '9px 18px', fontSize: '15px', fontWeight: '700',
          borderRadius: '9px', cursor: 'pointer',
          background: selected ? 'linear-gradient(180deg,#ffb300,#f57c00)' : 'rgba(255,255,255,.1)',
          color: selected ? '#1a1200' : '#eceff1',
          border: '1px solid ' + (selected ? '#ffe082' : 'rgba(255,255,255,.3)')
        });
        diffRow.appendChild(b);
        if (selected) diffDesc.textContent = str(diff.desc || diff.description, '');
      });
    }
    renderDiffs();

    var error = el('div', 'rpg-create-error', '');
    setStyle(error, { color: '#ef9a9a', marginTop: '12px', minHeight: '20px', fontWeight: '700' });
    wrap.appendChild(error);
    var actions = el('div', 'rpg-create-actions');
    setStyle(actions, { display: 'flex', gap: '10px', marginTop: '8px', flexWrap: 'wrap', justifyContent: 'center' });
    var start = this.bigButton('⚔️ 開始冒險', function () {
      var check = validateName(draft.name);
      if (!check.ok) {
        error.textContent = '⚠️ ' + check.error;
        nameInput.focus();
        return;
      }
      self.beginNewGame({
        name: check.name, classId: draft.classId, difficulty: draft.difficulty
      });
    }, true);
    setStyle(start, { width: '240px', margin: '0' });
    var back = this.bigButton('← 返回標題', function () { self.showTitle(); });
    setStyle(back, { width: '180px', margin: '0' });
    actions.appendChild(start);
    actions.appendChild(back);
    wrap.appendChild(actions);
    nameInput.focus();
    nameInput.select();
  };
  Game.prototype.beginNewGame = function (opts) {
    var settings = this.state.settings;
    this.state = startNewGame({
      name: opts.name, classId: opts.classId,
      difficulty: opts.difficulty, settings: settings
    });
    this.keybinds = keybindMap(this.state.settings.keybinds);
    this.resetRuntime();
    this.enterZone(this.state.zoneId, null, { silent: true });
    this.setScreen('game');
    this.showBanner(zoneName(this.state.zoneId), '冒險開始,祝好運,' + charName(this.state.char) + '!');
    this.toast('歡迎來到噶瑪蘭大陸,' + charName(this.state.char) + '!', 'success');
    this.log('新冒險開始:' + charName(this.state.char) + ' (' +
      className(charClassId(this.state.char)) + ')', 'quest');
    if (!this.state.settings.tutorialSeen) this.startTutorial();
    this.updateHud();
    this.autosave();
    this.sfx('levelup');
  };
  Game.prototype.resetRuntime = function () {
    this.enemies = [];
    this.npcs = [];
    this.drops = [];
    this.pois = [];
    this.spawners = [];
    this.target = null;
    this.bossRef = null;
    this.battle = null;
    this.battleEnemies = [];
    this.cooldowns = {};
    this.attackCd = 0;
    this.dodgeT = 0;
    this.dodgeCd = 0;
    this.clickTarget = null;
    this.dialogue = null;
    this.shopState = null;
    this.floaters = [];
    this.paused = false;
    this.victoryShown = {};
    if (RPG.render && typeof RPG.render.createParticles === 'function') {
      this.particles = call(RPG.render.createParticles, null);
    }
    if (RPG.render && typeof RPG.render.createCamera === 'function') {
      this.camera = call(RPG.render.createCamera, null, {
        x: this.state.player.x, y: this.state.player.y
      });
    }
  };

  // ---------- 死亡 / 暫停 ----------
  Game.prototype.showDeath = function (killerName) {
    this.setScreen('dead');
    this.sfx('death');
    this.stopMusic();
    var wrap = this.screenShell('rpg-death');
    var skull = el('div', '', '💀');
    setStyle(skull, { fontSize: '72px' });
    var title = el('div', '', '你倒下了');
    setStyle(title, { fontSize: '44px', fontWeight: '900', color: '#ef5350' });
    var sub = el('div', '', killerName
      ? '被「' + killerName + '」擊敗 · 等級 ' + charLevel(this.state.char) +
        ' · 遊玩 ' + formatPlayTime(this.state.playTimeSec)
      : '等級 ' + charLevel(this.state.char) + ' · 遊玩 ' + formatPlayTime(this.state.playTimeSec));
    setStyle(sub, { opacity: '0.88', margin: '8px 0 20px', textAlign: 'center' });
    wrap.appendChild(skull);
    wrap.appendChild(title);
    wrap.appendChild(sub);
    var self = this;
    wrap.appendChild(this.bigButton('🏠 復活回鎮', function () { self.respawnInTown(); }, true));
    wrap.appendChild(this.bigButton('💾 讀取存檔', function () {
      self.panelData = { mode: 'load', fromTitle: true };
      self.panel = 'load';
      self.renderPanel();
    }));
    wrap.appendChild(this.bigButton('🏳️ 回到標題畫面', function () { self.showTitle(); }));
    var note = el('div', '', '復活將損失 ' + this.deathGoldLoss() + ' 金幣並回復至半血。');
    setStyle(note, { marginTop: '14px', fontSize: '13px', opacity: '0.75' });
    wrap.appendChild(note);
  };
  Game.prototype.deathGoldLoss = function () {
    var rate = this.state.settings.difficulty === 'nightmare' ? 0.2
      : (this.state.settings.difficulty === 'story' ? 0 : 0.1);
    return Math.floor(charGold(this.state.char) * rate);
  };
  Game.prototype.respawnInTown = function () {
    var char = this.state.char;
    var loss = this.deathGoldLoss();
    char.gold = Math.max(0, charGold(char) - loss);
    var d = derived(char);
    char.hp = Math.max(1, Math.floor((char.maxHp || d.maxHp) * 0.5));
    char.mp = Math.floor((char.maxMp || d.maxMp) * 0.5);
    if (Array.isArray(char.statuses)) char.statuses = [];
    this.state.dungeon = null;
    this.resetRuntime();
    this.enterZone(startingZoneId(), null, { silent: true });
    this.setScreen('game');
    this.showBanner(zoneName(this.state.zoneId), '你在旅店醒來' + (loss ? '(損失 ' + loss + ' 金幣)' : ''));
    this.toast('已復活回鎮', 'info');
    this.updateHud();
    this.autosave();
  };
  Game.prototype.renderPause = function () {
    var body = this.panelShell('⏸️ 暫停選單', 420);
    var self = this;
    var info = el('div', '', charName(this.state.char) + ' · ' +
      className(charClassId(this.state.char)) + ' Lv.' + charLevel(this.state.char) +
      ' · ' + zoneName(this.state.zoneId) + ' · 遊玩 ' + formatPlayTime(this.state.playTimeSec));
    setStyle(info, { textAlign: 'center', opacity: '0.9', marginBottom: '14px' });
    body.appendChild(info);
    body.appendChild(this.bigButton('▶️ 繼續遊戲', function () { self.closePanel(); }, true));
    body.appendChild(this.bigButton('💾 存檔', function () { self.openPanel('save', { mode: 'save' }); }));
    body.appendChild(this.bigButton('📂 讀取存檔', function () { self.openPanel('load', { mode: 'load' }); }));
    body.appendChild(this.bigButton('⚙️ 設定', function () { self.openPanel('settings'); }));
    body.appendChild(this.bigButton('❓ 說明 / 操作', function () { self.openPanel('help'); }));
    body.appendChild(this.bigButton('🏠 回到標題畫面', function () {
      self.autosave();
      self.closePanel();
      self.showTitle();
    }));
  };

  // ---------- 存檔 / 讀檔 ----------
  var SAVE_SLOTS = ['auto', '1', '2', '3', '4', '5'];
  Game.prototype.listSaveSlots = function () {
    var slots = call(RPG.listSlots, null);
    var byId = {};
    if (Array.isArray(slots)) {
      slots.forEach(function (s) {
        if (isObj(s)) byId[String(s.slot != null ? s.slot : s.id)] = s;
        else if (s != null) byId[String(s)] = { slot: s };
      });
    } else if (isObj(slots)) {
      keys(slots).forEach(function (k) { byId[k] = slots[k]; });
    }
    var self = this;
    return SAVE_SLOTS.map(function (slot) {
      var summary = call(RPG.saveSummary, null, slot);
      if (!summary && byId[slot]) summary = byId[slot];
      if (!summary) summary = self.localSaveSummary(slot);
      return summary ? Object.assign({ slot: slot }, obj(summary)) : null;
    });
  };
  Game.prototype.localSaveKey = function (slot) { return 'rpg-save-' + slot; };
  Game.prototype.localSaveSummary = function (slot) {
    try {
      if (!KOS.storage || typeof KOS.storage.get !== 'function') return null;
      var raw = KOS.storage.get(this.localSaveKey(slot));
      if (!raw) return null;
      var data = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!isObj(data) || !isObj(data.char)) return null;
      return {
        slot: slot, name: data.char.name, level: data.char.level,
        zoneId: data.zoneId, playTimeSec: data.playTimeSec, savedAt: data.savedAt
      };
    } catch (e) { return null; }
  };
  Game.prototype.saveToSlotUi = function (slot, silent) {
    if (!this.state.char) return false;
    var data = buildSaveData(this.state);
    var serialized = call(RPG.serializeGame, null, data);
    var payload = serialized != null ? serialized : data;
    var ok = call(RPG.saveToSlot, null, slot, payload);
    if (ok === null || ok === false) {
      // 後備:KOS.storage 直接存 JSON
      try {
        if (KOS.storage && typeof KOS.storage.set === 'function') {
          KOS.storage.set(this.localSaveKey(slot),
            typeof payload === 'string' ? payload : JSON.stringify(data));
          ok = true;
        }
      } catch (e) { ok = false; }
    }
    if (ok) {
      this.state.lastSavedAt = Date.now();
      if (!silent) {
        this.toast('💾 已存檔至欄位 ' + (slot === 'auto' ? '自動' : slot), 'success');
        this.sfx('save');
      }
    } else if (!silent) {
      this.toast('⚠️ 存檔失敗(儲存空間可能不足)', 'error');
    }
    return !!ok;
  };
  Game.prototype.loadFromSlotUi = function (slot) {
    var raw = call(RPG.loadFromSlot, null, slot);
    if (raw == null) {
      try {
        if (KOS.storage && typeof KOS.storage.get === 'function') {
          raw = KOS.storage.get(this.localSaveKey(slot));
        }
      } catch (e) { raw = null; }
    }
    if (raw == null) {
      this.toast('⚠️ 該欄位沒有存檔', 'warn');
      return false;
    }
    var data = call(RPG.deserializeGame, null, raw);
    if (!isObj(data)) {
      try { data = typeof raw === 'string' ? JSON.parse(raw) : raw; }
      catch (e) { data = null; }
    }
    var restored = restoreSaveData(data);
    if (!restored) {
      this.toast('⚠️ 存檔損毀,無法讀取', 'error');
      return false;
    }
    this.state = restored;
    this.keybinds = keybindMap(this.state.settings.keybinds);
    this.resetRuntime();
    this.closePanel();
    if (this.state.dungeon) {
      this.enterDungeon(this.state.dungeon, { restoring: true });
    } else {
      this.enterZone(this.state.zoneId, {
        x: this.state.player.x, y: this.state.player.y
      }, { silent: true });
    }
    this.setScreen('game');
    this.applyAudioSettings();
    this.showBanner(zoneName(this.state.zoneId),
      '歡迎回來,' + charName(this.state.char) + '!');
    this.toast('📂 已讀取存檔', 'success');
    this.updateHud();
    this.sfx('load');
    return true;
  };
  Game.prototype.continueGame = function () {
    var slots = this.listSaveSlots();
    var best = null;
    slots.forEach(function (s) {
      if (!s) return;
      if (!best || (s.savedAt || 0) > (best.savedAt || 0)) best = s;
    });
    if (best) this.loadFromSlotUi(best.slot);
    else this.toast('尚無存檔,請先開始新遊戲', 'warn');
  };
  Game.prototype.autosave = function () {
    if (!this.state.char || this.state.screen !== 'game') return;
    if (!this.state.settings.autosave) return;
    this.saveToSlotUi('auto', true);
  };
  Game.prototype.renderSaveSlots = function () {
    var mode = this.panelData.mode || (this.panel === 'load' ? 'load' : 'save');
    var body = this.panelShell(mode === 'save' ? '💾 存檔' : '📂 讀取存檔', 560);
    var self = this;
    var slots = this.listSaveSlots();
    SAVE_SLOTS.forEach(function (slot, i) {
      var summary = slots[i];
      var row = el('div', 'rpg-save-slot');
      setStyle(row, {
        display: 'flex', alignItems: 'center', gap: '10px',
        background: 'rgba(255,255,255,.06)', border: '1px solid rgba(255,255,255,.16)',
        borderRadius: '11px', padding: '10px 12px', marginBottom: '8px'
      });
      var icon = el('div', '', slot === 'auto' ? '🤖' : '💾');
      setStyle(icon, { fontSize: '24px' });
      var info = el('div', '');
      setStyle(info, { flex: '1', minWidth: '0' });
      var name = el('div', '', slot === 'auto' ? '自動存檔' : '存檔欄位 ' + slot);
      setStyle(name, { fontWeight: '800' });
      var desc = el('div', '', summary ? saveSummaryText(summary, slot) : '(空欄位)');
      setStyle(desc, { fontSize: '12px', opacity: '0.85' });
      info.appendChild(name);
      info.appendChild(desc);
      row.appendChild(icon);
      row.appendChild(info);
      if (mode === 'save') {
        var saveBtn = btn('', summary ? '覆寫' : '存檔', function () {
          if (slot === 'auto') {
            self.toast('自動欄位由系統管理', 'warn');
            return;
          }
          if (self.saveToSlotUi(slot)) self.refreshPanel();
        });
        if (slot === 'auto') saveBtn.disabled = true;
        row.appendChild(saveBtn);
      } else {
        var loadBtn = btn('', '讀取', function () { self.loadFromSlotUi(slot); });
        if (!summary) loadBtn.disabled = true;
        row.appendChild(loadBtn);
      }
      if (summary && slot !== 'auto') {
        var delBtn = btn('rpg-btn-danger', '刪除', function () {
          var ok = call(RPG.deleteSlot, null, slot);
          if (!ok) {
            try {
              if (KOS.storage && KOS.storage.remove) KOS.storage.remove(self.localSaveKey(slot));
              else if (KOS.storage && KOS.storage.del) KOS.storage.del(self.localSaveKey(slot));
            } catch (e) { /* 忽略 */ }
          }
          self.toast('已刪除存檔欄位 ' + slot, 'info');
          self.refreshPanel();
        });
        row.appendChild(delBtn);
      }
      body.appendChild(row);
    });
    var hint = el('div', '', '自動存檔每分鐘與切換區域時更新;手動存檔可保留多個進度。');
    setStyle(hint, { fontSize: '12px', opacity: '0.75', marginTop: '6px' });
    body.appendChild(hint);
  };

  // ---------- 設定 ----------
  Game.prototype.renderSettings = function () {
    var body = this.panelShell('⚙️ 設定', 600);
    var s = this.state.settings;
    var self = this;
    function sliderRow(label, key, format) {
      var row = el('div', 'rpg-settings-row');
      setStyle(row, {
        display: 'flex', alignItems: 'center', gap: '12px', padding: '6px 0'
      });
      var lab = el('span', '', label);
      setStyle(lab, { width: '130px', fontWeight: '600' });
      var input = el('input', 'rpg-settings-slider');
      input.type = 'range';
      input.min = '0';
      input.max = '100';
      input.value = String(Math.round((s[key] || 0) * 100));
      setStyle(input, { flex: '1' });
      var val = el('span', '', format(s[key]));
      setStyle(val, { width: '52px', textAlign: 'right' });
      input.addEventListener('input', function () {
        s[key] = Number(input.value) / 100;
        val.textContent = format(s[key]);
        self.applyAudioSettings();
      });
      row.appendChild(lab);
      row.appendChild(input);
      row.appendChild(val);
      return row;
    }
    function toggleRow(label, key, hint) {
      var row = el('label', 'rpg-settings-row');
      setStyle(row, {
        display: 'flex', alignItems: 'center', gap: '10px', padding: '6px 0',
        cursor: 'pointer'
      });
      var input = el('input', '');
      input.type = 'checkbox';
      input.checked = !!s[key];
      input.addEventListener('change', function () {
        s[key] = input.checked;
        self.applyAudioSettings();
        self.updateHud();
        self.updateTouchVisibility();
      });
      var lab = el('span', '', label + (hint ? ' — ' + hint : ''));
      row.appendChild(input);
      row.appendChild(lab);
      return row;
    }
    body.appendChild(sectionTitle('🔊 音量'));
    body.appendChild(sliderRow('主音量', 'masterVolume', function (v) { return Math.round(v * 100) + '%'; }));
    body.appendChild(sliderRow('音樂音量', 'musicVolume', function (v) { return Math.round(v * 100) + '%'; }));
    body.appendChild(sliderRow('音效音量', 'sfxVolume', function (v) { return Math.round(v * 100) + '%'; }));
    body.appendChild(toggleRow('靜音', 'muted'));
    var testSfx = btn('', '🔔 試聽音效', function () { self.sfx('ui-click'); });
    body.appendChild(testSfx);

    body.appendChild(sectionTitle('🎮 遊戲'));
    var diffRow = el('div', 'rpg-settings-row');
    setStyle(diffRow, { display: 'flex', alignItems: 'center', gap: '12px', padding: '6px 0' });
    var diffLab = el('span', '', '難度');
    setStyle(diffLab, { width: '130px', fontWeight: '600' });
    var diffSel = el('select', 'rpg-settings-select');
    difficultyList().forEach(function (diff) {
      var opt = el('option', '', str(diff.name, diff.id));
      opt.value = diff.id;
      if (s.difficulty === diff.id) opt.selected = true;
      diffSel.appendChild(opt);
    });
    diffSel.addEventListener('change', function () {
      s.difficulty = diffSel.value;
      self.toast('難度已改為「' + difficultyName(s.difficulty) + '」', 'info');
      self.updateHud();
    });
    diffRow.appendChild(diffLab);
    diffRow.appendChild(diffSel);
    body.appendChild(diffRow);
    body.appendChild(toggleRow('自動拾取掉落', 'autoLoot', '走近自動撿起'));
    body.appendChild(toggleRow('顯示傷害數字', 'showDamageNumbers'));
    body.appendChild(toggleRow('螢幕震動', 'screenShake'));
    body.appendChild(toggleRow('點擊移動', 'clickToMove'));
    body.appendChild(toggleRow('自動存檔', 'autosave', '每分鐘存入自動欄位'));

    body.appendChild(sectionTitle('🖥️ 介面'));
    body.appendChild(toggleRow('顯示小地圖', 'showMinimap'));
    body.appendChild(toggleRow('顯示任務追蹤', 'showQuestTracker'));
    body.appendChild(toggleRow('顯示戰鬥紀錄', 'showCombatLog'));
    var densityRow = el('div', 'rpg-settings-row');
    setStyle(densityRow, { display: 'flex', alignItems: 'center', gap: '12px', padding: '6px 0' });
    var densityLab = el('span', '', '粒子密度');
    setStyle(densityLab, { width: '130px', fontWeight: '600' });
    var density = el('input', '');
    density.type = 'range';
    density.min = '0';
    density.max = '200';
    density.value = String(Math.round(s.particleDensity * 100));
    setStyle(density, { flex: '1' });
    var densityVal = el('span', '', Math.round(s.particleDensity * 100) + '%');
    setStyle(densityVal, { width: '52px', textAlign: 'right' });
    density.addEventListener('input', function () {
      s.particleDensity = Number(density.value) / 100;
      densityVal.textContent = density.value + '%';
    });
    densityRow.appendChild(densityLab);
    densityRow.appendChild(density);
    densityRow.appendChild(densityVal);
    body.appendChild(densityRow);

    body.appendChild(sectionTitle('⌨️ 按鍵一覽'));
    var table = el('div', 'rpg-keybind-table');
    setStyle(table, {
      display: 'grid', gridTemplateColumns: '1fr auto', gap: '3px 18px',
      fontSize: '13px'
    });
    KEYBIND_DEFS.forEach(function (def) {
      var lab = el('span', '', def.label);
      setStyle(lab, { opacity: '0.88' });
      var val = el('span', '', actionKeysLabel(def.action, s.keybinds));
      setStyle(val, { fontWeight: '700', color: '#ffd54f', textAlign: 'right' });
      table.appendChild(lab);
      table.appendChild(val);
    });
    body.appendChild(table);
    var note = el('div', '', '自訂按鍵將於後續版本開放;目前顯示預設綁定。');
    setStyle(note, { fontSize: '12px', opacity: '0.7', marginTop: '8px' });
    body.appendChild(note);

    var actions = el('div', '');
    setStyle(actions, { display: 'flex', gap: '8px', marginTop: '14px' });
    actions.appendChild(btn('', '↩️ 恢復預設', function () {
      var difficulty = s.difficulty;
      self.state.settings = defaultSettings();
      self.state.settings.difficulty = difficulty;
      self.keybinds = keybindMap(self.state.settings.keybinds);
      self.applyAudioSettings();
      self.refreshPanel();
      self.toast('已恢復預設設定', 'info');
    }));
    actions.appendChild(btn('', '✔ 完成', function () { self.closePanel(); }));
    body.appendChild(actions);
  };

  // ---------- 說明 ----------
  Game.prototype.renderHelp = function () {
    var body = this.panelShell('❓ 說明 / 操作', 620);
    HELP_SECTIONS.forEach(function (section) {
      body.appendChild(sectionTitle(section.title));
      section.lines.forEach(function (line) {
        var node = el('div', 'rpg-help-line', '· ' + line);
        setStyle(node, { fontSize: '13px', lineHeight: '1.7', opacity: '0.94' });
        body.appendChild(node);
      });
    });
    body.appendChild(sectionTitle('⌨️ 按鍵總表'));
    var table = el('div', '');
    setStyle(table, {
      display: 'grid', gridTemplateColumns: '1fr auto', gap: '3px 18px', fontSize: '13px'
    });
    KEYBIND_DEFS.forEach(function (def) {
      var lab = el('span', '', def.label);
      var val = el('span', '', actionKeysLabel(def.action, this.state.settings.keybinds));
      setStyle(val, { fontWeight: '700', color: '#ffd54f', textAlign: 'right' });
      table.appendChild(lab);
      table.appendChild(val);
    }, this);
    body.appendChild(table);
    var missing = missingModules();
    if (missing.length) {
      body.appendChild(sectionTitle('⏳ 模組狀態'));
      var warn = el('div', '', '缺少模組:' +
        missing.map(function (m) { return m.label; }).join('、') +
        '(降級模式運作中)');
      setStyle(warn, { fontSize: '13px', color: '#ffcc80' });
      body.appendChild(warn);
    }
  };

  // ---------- 教學 ----------
  Game.prototype.startTutorial = function () {
    this.tutorialIndex = 0;
    this.renderTutorial();
  };
  Game.prototype.renderTutorial = function () {
    var steps = tutorialSteps();
    if (this.tutorialIndex < 0 || this.tutorialIndex >= steps.length) {
      this.tutorialLayer.style.display = 'none';
      clearNode(this.tutorialLayer);
      return;
    }
    var step = steps[this.tutorialIndex];
    var self = this;
    clearNode(this.tutorialLayer);
    this.tutorialLayer.style.display = 'block';
    var box = el('div', 'rpg-tutorial-box');
    setStyle(box, {
      background: 'rgba(16,22,34,.96)', border: '1px solid rgba(255,213,79,.65)',
      borderRadius: '13px', padding: '13px 16px',
      boxShadow: '0 12px 40px rgba(0,0,0,.65)'
    });
    var head = el('div', '', '🎓 ' + step.title +
      ' (' + (this.tutorialIndex + 1) + '/' + steps.length + ')');
    setStyle(head, { fontWeight: '800', color: '#ffd54f', marginBottom: '5px' });
    var text = el('div', '', step.text);
    setStyle(text, { fontSize: '13px', lineHeight: '1.65' });
    var actions = el('div', '');
    setStyle(actions, {
      display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '10px'
    });
    actions.appendChild(btn('', '略過教學', function () { self.finishTutorial(); }));
    var last = this.tutorialIndex === steps.length - 1;
    actions.appendChild(btn('rpg-btn-primary', last ? '開始冒險!' : '下一步 →', function () {
      self.tutorialIndex++;
      if (self.tutorialIndex >= steps.length) self.finishTutorial();
      else self.renderTutorial();
    }));
    box.appendChild(head);
    box.appendChild(text);
    box.appendChild(actions);
    this.tutorialLayer.appendChild(box);
  };
  Game.prototype.finishTutorial = function () {
    this.tutorialIndex = -1;
    this.state.settings.tutorialSeen = true;
    this.tutorialLayer.style.display = 'none';
    clearNode(this.tutorialLayer);
    if (this.root) this.root.focus();
  };

  // ---------- 背包 / 裝備 ----------
  Game.prototype.sortedInventory = function () {
    var inv = inventoryOf(this.state.char).slice();
    var mode = this.invSort;
    var fromApi = call(RPG.sortInventory, null, inv.slice(), mode);
    if (Array.isArray(fromApi) && fromApi.length === inv.length) inv = fromApi;
    else {
      var rank = function (item) { return rarityInfo(itemRarity(item)).rank; };
      var price = function (item) {
        var p = call(RPG.sellPrice, null, item);
        return isNum(p) ? p : 0;
      };
      inv.sort(function (a, b) {
        if (mode === 'rarity') return rank(b) - rank(a) || price(b) - price(a);
        if (mode === 'type') {
          return String(obj(a).type || '').localeCompare(String(obj(b).type || '')) ||
            itemDisplayName(a).localeCompare(itemDisplayName(b));
        }
        if (mode === 'level') return int(obj(b).level, 0) - int(obj(a).level, 0);
        if (mode === 'name') return itemDisplayName(a).localeCompare(itemDisplayName(b));
        if (mode === 'price') return price(b) - price(a);
        return 0; // recent:維持原順序
      });
    }
    if (this.invFilter !== 'all') {
      var filter = this.invFilter;
      inv = inv.filter(function (item) {
        if (filter === 'equipment') return isEquippable(item);
        if (filter === 'consumable') return isConsumable(item);
        if (filter === 'material') {
          var def = itemDef(obj(item).defId || obj(item).id);
          return obj(item).type === 'material' || (def && def.type === 'material') ||
            obj(item).type === 'gem';
        }
        if (filter === 'quest') return obj(item).type === 'quest';
        return true;
      });
    }
    return inv;
  };
  Game.prototype.renderInventory = function () {
    var char = this.state.char;
    var body = this.panelShell('🎒 背包與裝備', 860);
    var self = this;
    var layout = el('div', 'rpg-inventory-layout');
    setStyle(layout, { display: 'flex', gap: '18px', flexWrap: 'wrap' });
    body.appendChild(layout);

    // 左:裝備欄
    var equipCol = el('div', 'rpg-equipment');
    setStyle(equipCol, { width: '250px' });
    equipCol.appendChild(sectionTitle('裝備'));
    var equipment = equipmentOf(char);
    equipSlots().forEach(function (slot) {
      var item = equipment[slot];
      var row = el('div', 'rpg-equip-row');
      setStyle(row, {
        display: 'flex', alignItems: 'center', gap: '9px', padding: '5px 7px',
        borderRadius: '9px', marginBottom: '4px', cursor: item ? 'pointer' : 'default',
        background: 'rgba(255,255,255,.05)',
        border: '1px solid ' + (item ? rarityInfo(itemRarity(item)).color : 'rgba(255,255,255,.12)')
      });
      var icon = el('span', '', item ? itemIcon(item) : (SLOT_ICONS[slot] || '📦'));
      setStyle(icon, { fontSize: '20px', width: '28px', textAlign: 'center' });
      var info = el('div', '');
      setStyle(info, { flex: '1', minWidth: '0' });
      var slotName = el('div', '', slotLabel(slot));
      setStyle(slotName, { fontSize: '11px', opacity: '0.7' });
      var itemName = el('div', '', item ? itemDisplayName(item) : '(空)');
      setStyle(itemName, {
        fontSize: '13px', fontWeight: '700', whiteSpace: 'nowrap',
        overflow: 'hidden', textOverflow: 'ellipsis',
        color: item ? rarityInfo(itemRarity(item)).color : 'rgba(255,255,255,.45)'
      });
      info.appendChild(slotName);
      info.appendChild(itemName);
      row.appendChild(icon);
      row.appendChild(info);
      if (item) {
        row.title = '點擊卸下';
        row.addEventListener('click', function () { self.unequipUi(slot); });
        row.addEventListener('mouseenter', function (ev) {
          self.showTooltip(tooltipLines(item, char), ev);
        });
        row.addEventListener('mousemove', function (ev) { self.moveTooltip(ev); });
        row.addEventListener('mouseleave', function () { self.hideTooltip(); });
      }
      equipCol.appendChild(row);
    });
    var repairBtn = btn('', '🔧 修理全部裝備', function () {
      var result = call(RPG.repairAll, null, char);
      if (result === null) self.toast('修理服務目前不可用(缺少物品模組)', 'warn');
      else {
        var cost = isObj(result) ? int(result.cost, 0) : 0;
        self.toast(cost ? '已修理全部裝備,花費 ' + cost + ' 金幣' : '裝備狀態良好,無需修理', 'success');
        self.sfx('repair');
        self.refreshPanel();
      }
    });
    setStyle(repairBtn, { marginTop: '8px', width: '100%' });
    equipCol.appendChild(repairBtn);
    var d = derived(char);
    equipCol.appendChild(sectionTitle('戰鬥屬性'));
    [['atk', d.atk], ['matk', d.matk], ['def', d.def], ['mdef', d.mdef]].forEach(function (pair) {
      if (isNum(pair[1])) equipCol.appendChild(kvRow(statLabel(pair[0]), formatNumber(pair[1])));
    });
    if (isNum(d.crit)) equipCol.appendChild(kvRow('暴擊率', Math.round(d.crit * 100) + '%'));
    if (isNum(d.dodge)) equipCol.appendChild(kvRow('閃避率', Math.round(d.dodge * 100) + '%'));
    layout.appendChild(equipCol);

    // 右:背包格
    var bagCol = el('div', 'rpg-bag');
    setStyle(bagCol, { flex: '1', minWidth: '340px' });
    var bagHead = el('div', '');
    setStyle(bagHead, {
      display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap',
      marginBottom: '8px'
    });
    var bagTitle = el('span', '', '背包 ' + inventoryOf(char).length + ' / ' +
      (RPG.INVENTORY_CAPACITY || 60) + ' · 💰 ' + formatGold(charGold(char)));
    setStyle(bagTitle, { fontWeight: '800', color: '#ffd54f' });
    bagHead.appendChild(bagTitle);
    var sortSel = el('select', 'rpg-sort-select');
    SORT_MODES.forEach(function (mode) {
      var opt = el('option', '', mode.label);
      opt.value = mode.id;
      if (self.invSort === mode.id) opt.selected = true;
      sortSel.appendChild(opt);
    });
    sortSel.addEventListener('change', function () {
      self.invSort = sortSel.value;
      self.refreshPanel();
    });
    bagHead.appendChild(sortSel);
    var filterSel = el('select', 'rpg-filter-select');
    [['all', '全部'], ['equipment', '裝備'], ['consumable', '消耗品'],
     ['material', '材料'], ['quest', '任務物品']].forEach(function (pair) {
      var opt = el('option', '', pair[1]);
      opt.value = pair[0];
      if (self.invFilter === pair[0]) opt.selected = true;
      filterSel.appendChild(opt);
    });
    filterSel.addEventListener('change', function () {
      self.invFilter = filterSel.value;
      self.refreshPanel();
    });
    bagHead.appendChild(filterSel);
    if (this.shopState) {
      var sellToggle = btn(this.sellMode ? 'rpg-btn-primary' : '',
        this.sellMode ? '💰 出售模式:開' : '💰 出售模式:關', function () {
          self.sellMode = !self.sellMode;
          self.refreshPanel();
        });
      bagHead.appendChild(sellToggle);
    }
    bagCol.appendChild(bagHead);

    var grid = el('div', 'rpg-grid rpg-inventory-grid');
    setStyle(grid, {
      display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(64px,1fr))',
      gap: '7px'
    });
    var items = this.sortedInventory();
    if (!items.length) {
      var empty = el('div', '', '背包是空的。去野外打怪或採集吧!');
      setStyle(empty, { opacity: '0.75', padding: '18px 0', textAlign: 'center' });
      bagCol.appendChild(empty);
    }
    items.forEach(function (item) {
      grid.appendChild(self.itemSlotEl(item, function () { self.onInventoryItemClick(item); }));
    });
    bagCol.appendChild(grid);
    var hint = el('div', '', this.sellMode
      ? '出售模式:點擊物品賣給商店。'
      : '點擊裝備穿上、藥水使用;右鍵查看進階操作(強化/鑲嵌/丟棄)。');
    setStyle(hint, { fontSize: '12px', opacity: '0.75', marginTop: '9px' });
    bagCol.appendChild(hint);
    layout.appendChild(bagCol);
  };
  Game.prototype.itemSlotEl = function (item, onClick, opts) {
    opts = obj(opts);
    var self = this;
    var rarity = rarityInfo(itemRarity(item));
    var slot = el('div', 'rpg-slot rpg-item-slot');
    setStyle(slot, {
      position: 'relative', height: '64px', borderRadius: '10px',
      background: 'rgba(255,255,255,.06)', cursor: 'pointer',
      border: '2px solid ' + rarity.color,
      display: 'flex', flexDirection: 'column', alignItems: 'center',
      justifyContent: 'center', padding: '3px', boxSizing: 'border-box',
      overflow: 'hidden'
    });
    slot.draggable = true;
    var icon = el('div', '', itemIcon(item));
    setStyle(icon, { fontSize: '24px', lineHeight: '1.1' });
    var name = el('div', '', itemDisplayName(item));
    setStyle(name, {
      fontSize: '10px', textAlign: 'center', lineHeight: '1.25',
      maxHeight: '25px', overflow: 'hidden', color: rarity.color
    });
    slot.appendChild(icon);
    slot.appendChild(name);
    var count = itemCount(item);
    if (count > 1) {
      var badge = el('span', 'rpg-item-count', '×' + count);
      setStyle(badge, {
        position: 'absolute', right: '4px', top: '3px', fontSize: '11px',
        fontWeight: '800', color: '#ffe082', textShadow: '0 1px 3px #000'
      });
      slot.appendChild(badge);
    }
    if (isObj(item) && isNum(item.enhance) && item.enhance > 0) {
      var enh = el('span', '', '+' + item.enhance);
      setStyle(enh, {
        position: 'absolute', left: '4px', top: '3px', fontSize: '11px',
        fontWeight: '800', color: '#80d8ff'
      });
      slot.appendChild(enh);
    }
    if (opts.price != null) {
      var price = el('div', '', '💰' + formatGold(opts.price));
      setStyle(price, { fontSize: '10px', color: '#ffe082' });
      slot.appendChild(price);
    }
    slot.addEventListener('click', function () { if (onClick) onClick(item); });
    slot.addEventListener('contextmenu', function (ev) {
      ev.preventDefault();
      self.showItemActions(item);
    });
    slot.addEventListener('mouseenter', function (ev) {
      self.showTooltip(tooltipLines(item, self.state.char), ev);
    });
    slot.addEventListener('mousemove', function (ev) { self.moveTooltip(ev); });
    slot.addEventListener('mouseleave', function () { self.hideTooltip(); });
    slot.addEventListener('dragstart', function (ev) {
      self.dragItem = item;
      if (ev.dataTransfer) {
        try { ev.dataTransfer.setData('text/plain', itemDisplayName(item)); } catch (e) { /* 忽略 */ }
      }
    });
    slot.addEventListener('dragend', function () { self.dragItem = null; });
    return slot;
  };
  Game.prototype.onInventoryItemClick = function (item) {
    this.hideTooltip();
    if (this.sellMode && this.shopState) {
      this.sellItemUi(item);
      return;
    }
    if (isEquippable(item)) this.equipUi(item);
    else if (isConsumable(item)) this.useItemUi(item);
    else this.showItemActions(item);
  };
  Game.prototype.equipUi = function (item) {
    var char = this.state.char;
    var can = call(RPG.canEquip, null, char, item);
    if (can === false || (isObj(can) && can.ok === false)) {
      this.toast('⚠️ 無法裝備:' + (isObj(can) && can.reason ? can.reason : '條件不符'), 'warn');
      this.sfx('error');
      return;
    }
    var result = call(RPG.equipItem, null, char, item);
    if (result === null) {
      // 後備裝備邏輯
      var slot = itemSlot(item);
      var equipment = equipmentOf(char);
      var inv = inventoryOf(char);
      var idx = inv.indexOf(item);
      if (idx >= 0) inv.splice(idx, 1);
      if (equipment[slot]) inv.push(equipment[slot]);
      equipment[slot] = item;
      result = true;
    }
    if (result === false || (isObj(result) && result.ok === false)) {
      this.toast('⚠️ 裝備失敗', 'warn');
      return;
    }
    this.toast('已裝備 ' + itemDisplayName(item), 'success');
    this.sfx('equip');
    this.syncDerivedPools();
    this.refreshPanel();
  };
  Game.prototype.unequipUi = function (slot) {
    var char = this.state.char;
    var item = equipmentOf(char)[slot];
    if (!item) return;
    var result = call(RPG.unequipItem, null, char, slot);
    if (result === null) {
      delete equipmentOf(char)[slot];
      inventoryOf(char).push(item);
      result = true;
    }
    if (result === false) {
      this.toast('⚠️ 背包已滿,無法卸下', 'warn');
      return;
    }
    this.toast('已卸下 ' + itemDisplayName(item), 'info');
    this.sfx('equip');
    this.syncDerivedPools();
    this.refreshPanel();
  };
  Game.prototype.useItemUi = function (item) {
    var char = this.state.char;
    var before = { hp: charHp(char), mp: charMp(char) };
    var result = call(RPG.useItem, null, char, item);
    if (result === null) {
      // 後備消耗品效果
      var def = itemDef(obj(item).defId || obj(item).id) || {};
      var heal = int(obj(item).heal || def.heal, /hp|生命/.test(String(obj(item).id || '')) ? 60 : 0);
      var mana = int(obj(item).mana || def.mana, /mp|魔力/.test(String(obj(item).id || '')) ? 40 : 0);
      var d = derived(char);
      char.hp = clamp(charHp(char) + heal, 0, char.maxHp || d.maxHp);
      char.mp = clamp(charMp(char) + mana, 0, char.maxMp || d.maxMp);
      this.consumeItem(item, 1);
      result = true;
    }
    if (result === false || (isObj(result) && result.ok === false)) {
      this.toast('⚠️ 無法使用 ' + itemDisplayName(item), 'warn');
      return;
    }
    this.state.stats.potionsUsed++;
    var healed = Math.round(charHp(char) - before.hp);
    var restored = Math.round(charMp(char) - before.mp);
    var parts = [];
    if (healed > 0) parts.push('回復 ' + healed + ' 生命');
    if (restored > 0) parts.push('回復 ' + restored + ' 魔力');
    this.toast('使用 ' + itemDisplayName(item) + (parts.length ? ':' + parts.join('、') : ''), 'success');
    this.sfx('potion');
    this.emitParticles(this.state.player.x, this.state.player.y, 'heal', 12);
    this.refreshPanel();
  };
  Game.prototype.consumeItem = function (item, count) {
    var inv = inventoryOf(this.state.char);
    var idx = inv.indexOf(item);
    if (idx < 0) return false;
    if (itemCount(item) > count) {
      if (isNum(item.count)) item.count -= count;
      else if (isNum(item.qty)) item.qty -= count;
      else if (isNum(item.quantity)) item.quantity -= count;
    } else {
      inv.splice(idx, 1);
    }
    return true;
  };
  Game.prototype.addItemUi = function (item, silent) {
    var char = this.state.char;
    var result = call(RPG.addItem, null, char, item);
    if (result === null) {
      var inv = inventoryOf(char);
      var capacity = RPG.INVENTORY_CAPACITY || 60;
      // 嘗試堆疊同 id 消耗品/材料
      var stacked = false;
      if (isObj(item) && (isConsumable(item) || item.type === 'material')) {
        for (var i = 0; i < inv.length; i++) {
          if (obj(inv[i]).id === item.id && obj(inv[i]).rarity === item.rarity) {
            inv[i].count = itemCount(inv[i]) + itemCount(item);
            stacked = true;
            break;
          }
        }
      }
      if (!stacked) {
        if (inv.length >= capacity) result = false;
        else { inv.push(item); result = true; }
      } else result = true;
    }
    if (result === false || (isObj(result) && result.ok === false)) {
      if (!silent) this.toast('⚠️ 背包已滿!', 'warn');
      return false;
    }
    this.state.stats.itemsLooted++;
    if (!silent) {
      this.toast('獲得 ' + itemIcon(item) + ' ' + itemDisplayName(item) +
        (itemCount(item) > 1 ? ' ×' + itemCount(item) : ''), 'loot');
    }
    this.updateQuestEvent({ type: 'collect', itemId: obj(item).defId || obj(item).id, count: itemCount(item) });
    return true;
  };
  Game.prototype.showItemActions = function (item) {
    var self = this;
    var char = this.state.char;
    this.selectedItem = item;
    var body = this.panelShell(itemIcon(item) + ' ' + itemDisplayName(item), 460);
    var lines = tooltipLines(item, char);
    lines.forEach(function (line, i) {
      var node = el('div', '', line);
      setStyle(node, {
        fontSize: '13px', lineHeight: '1.65',
        color: i === 0 ? rarityInfo(itemRarity(item)).color : '#eceff1',
        fontWeight: i === 0 ? '800' : '400'
      });
      body.appendChild(node);
    });
    var actions = el('div', '');
    setStyle(actions, {
      display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '14px'
    });
    if (isEquippable(item)) {
      actions.appendChild(btn('', '⚔️ 裝備', function () {
        self.panel = 'inventory';
        self.equipUi(item);
      }));
      actions.appendChild(btn('', '⬆️ 強化', function () { self.enhanceUi(item); }));
      actions.appendChild(btn('', '💎 鑲嵌寶石', function () { self.socketUi(item); }));
      actions.appendChild(btn('', '🔮 分解', function () { self.disenchantUi(item); }));
    }
    if (isConsumable(item)) {
      actions.appendChild(btn('', '🧪 使用', function () {
        self.panel = 'inventory';
        self.useItemUi(item);
      }));
    }
    if (this.shopState) {
      var price = call(RPG.sellPrice, null, item);
      actions.appendChild(btn('', '💰 出售' + (isNum(price) ? '(' + formatGold(price) + ')' : ''),
        function () { self.sellItemUi(item); }));
    }
    actions.appendChild(btn('rpg-btn-danger', '🗑️ 丟棄', function () {
      self.dropItemUi(item);
    }));
    actions.appendChild(btn('', '← 返回背包', function () { self.openPanel('inventory'); }));
    body.appendChild(actions);
  };
  Game.prototype.enhanceUi = function (item) {
    var result = call(RPG.enhanceItem, null, this.state.char, item);
    if (result === null) {
      this.toast('強化服務目前不可用(缺少物品模組)', 'warn');
      return;
    }
    if (result === false || (isObj(result) && result.ok === false)) {
      this.toast('⚠️ 強化失敗:' + (isObj(result) && result.reason ? result.reason : '材料或金幣不足'), 'error');
      this.sfx('error');
    } else {
      this.toast('⬆️ ' + itemDisplayName(item) + ' 強化成功!', 'success');
      this.sfx('enhance');
      this.syncDerivedPools();
    }
    this.showItemActions(item);
    this.updateHud();
  };
  Game.prototype.socketUi = function (item) {
    var gems = inventoryOf(this.state.char).filter(function (it) {
      var def = itemDef(obj(it).defId || obj(it).id);
      return obj(it).type === 'gem' || (def && def.type === 'gem');
    });
    if (!gems.length) {
      this.toast('背包裡沒有寶石可鑲嵌', 'warn');
      return;
    }
    var result = call(RPG.socketGem, null, this.state.char, item, gems[0]);
    if (result === null) {
      this.toast('鑲嵌服務目前不可用(缺少物品模組)', 'warn');
      return;
    }
    if (result === false || (isObj(result) && result.ok === false)) {
      this.toast('⚠️ 鑲嵌失敗:沒有空插槽或寶石不合', 'error');
    } else {
      this.toast('💎 已將 ' + itemDisplayName(gems[0]) + ' 鑲嵌至 ' + itemDisplayName(item), 'success');
      this.sfx('enhance');
      this.syncDerivedPools();
    }
    this.showItemActions(item);
  };
  Game.prototype.disenchantUi = function (item) {
    var result = call(RPG.disenchant, null, this.state.char, item);
    if (result === null) {
      this.toast('分解服務目前不可用(缺少製作模組)', 'warn');
      return;
    }
    if (result === false || (isObj(result) && result.ok === false)) {
      this.toast('⚠️ 分解失敗', 'error');
      return;
    }
    this.toast('🔮 已分解 ' + itemDisplayName(item), 'loot');
    this.sfx('disenchant');
    this.openPanel('inventory');
  };
  Game.prototype.dropItemUi = function (item) {
    var inv = inventoryOf(this.state.char);
    var idx = inv.indexOf(item);
    if (idx >= 0) inv.splice(idx, 1);
    this.drops.push({
      x: this.state.player.x + rngRange(this.rng, -0.6, 0.6),
      y: this.state.player.y + rngRange(this.rng, -0.6, 0.6),
      item: item, gold: 0, t: 0
    });
    this.toast('已丟棄 ' + itemDisplayName(item), 'info');
    this.openPanel('inventory');
  };
  Game.prototype.syncDerivedPools = function () {
    var char = this.state.char;
    var d = derived(char);
    if (isNum(d.maxHp)) {
      char.maxHp = d.maxHp;
      char.hp = clamp(charHp(char), 0, d.maxHp);
    }
    if (isNum(d.maxMp)) {
      char.maxMp = d.maxMp;
      char.mp = clamp(charMp(char), 0, d.maxMp);
    }
  };

  // ---------- 角色面板 / 技能樹 ----------
  Game.prototype.renderCharacter = function () {
    var char = this.state.char;
    var body = this.panelShell('🧑 角色與技能樹', 900);
    var self = this;
    var layout = el('div', '');
    setStyle(layout, { display: 'flex', gap: '20px', flexWrap: 'wrap' });
    body.appendChild(layout);

    var left = el('div', '');
    setStyle(left, { width: '290px' });
    var portrait = el('div', '', classIcon(charClassId(char)));
    setStyle(portrait, { fontSize: '64px', textAlign: 'center', lineHeight: '1.2' });
    left.appendChild(portrait);
    var nameNode = el('div', '', charName(char));
    setStyle(nameNode, { fontSize: '21px', fontWeight: '900', textAlign: 'center' });
    left.appendChild(nameNode);
    var sub = el('div', '', className(charClassId(char)) + ' · Lv.' + charLevel(char) +
      ' · ' + difficultyName(this.state.settings.difficulty));
    setStyle(sub, { textAlign: 'center', opacity: '0.85', marginBottom: '10px' });
    left.appendChild(sub);
    var d = derived(char);
    var hpBar = barEl('', hpBarColor(charHp(char), d.maxHp));
    setBar(hpBar, charHp(char), char.maxHp || d.maxHp, null, hpBarColor(charHp(char), d.maxHp));
    left.appendChild(hpBar);
    var mpBar = barEl('', mpBarColor());
    setStyle(mpBar, { marginTop: '5px' });
    setBar(mpBar, charMp(char), char.maxMp || d.maxMp);
    left.appendChild(mpBar);
    var xp = xpProgress(char);
    var xpBar = barEl('', xpBarColor());
    setStyle(xpBar, { marginTop: '5px', height: '10px' });
    setBar(xpBar, xp.cur, xp.need, '經驗 ' + formatNumber(xp.cur) + ' / ' + formatNumber(xp.need));
    left.appendChild(xpBar);

    left.appendChild(sectionTitle('基礎屬性'));
    ['str', 'dex', 'int', 'vit', 'wis', 'luk'].forEach(function (k) {
      if (isNum(d[k])) left.appendChild(kvRow(statLabel(k), formatNumber(d[k])));
    });
    left.appendChild(sectionTitle('戰鬥屬性'));
    [['atk'], ['matk'], ['def'], ['mdef'], ['speed'], ['aspd'], ['lifesteal'],
     ['regen'], ['mpRegen'], ['armorPen']].forEach(function (pair) {
      var k = pair[0];
      if (isNum(d[k])) left.appendChild(kvRow(statLabel(k), formatNumber(d[k])));
    });
    if (isNum(d.crit)) left.appendChild(kvRow('暴擊率', Math.round(d.crit * 100) + '%'));
    if (isNum(d.critDmg)) left.appendChild(kvRow('暴擊傷害', Math.round(d.critDmg * 100) + '%'));
    if (isNum(d.dodge)) left.appendChild(kvRow('閃避率', Math.round(d.dodge * 100) + '%'));
    if (isNum(d.cdr)) left.appendChild(kvRow('冷卻縮減', Math.round(d.cdr * 100) + '%'));
    left.appendChild(sectionTitle('冒險紀錄'));
    var stats = this.state.stats;
    left.appendChild(kvRow('遊玩時間', formatPlayTime(this.state.playTimeSec)));
    left.appendChild(kvRow('擊殺敵人', formatGold(stats.kills)));
    left.appendChild(kvRow('擊敗首領', formatGold(stats.bossKills)));
    left.appendChild(kvRow('完成任務', formatGold(stats.questsDone)));
    left.appendChild(kvRow('造訪區域', keys(stats.zonesVisited).length));
    left.appendChild(kvRow('死亡次數', formatGold(stats.deaths)));
    left.appendChild(kvRow('金幣', '💰 ' + formatGold(charGold(char))));
    var factions = this.factionRows();
    if (factions.length) {
      left.appendChild(sectionTitle('陣營聲望'));
      factions.forEach(function (row) { left.appendChild(kvRow(row.label, row.value)); });
    }
    layout.appendChild(left);

    var right = el('div', '');
    setStyle(right, { flex: '1', minWidth: '360px' });
    var sp = skillPoints(char);
    var head = el('div', '', '技能樹 · 可用技能點:' + sp);
    setStyle(head, { fontWeight: '800', fontSize: '16px', color: '#ffd54f', marginBottom: '4px' });
    right.appendChild(head);
    var hint = el('div', '', '點擊技能學習;已學技能自動排入快捷欄 (1-4 / Q / R / F / G)。');
    setStyle(hint, { fontSize: '12px', opacity: '0.78', marginBottom: '10px' });
    right.appendChild(hint);
    var tree = this.skillTreeNodes();
    if (!tree.length) {
      var empty = el('div', '', '技能資料載入中 / 缺少核心模組,暫無技能可學。');
      setStyle(empty, { opacity: '0.8', padding: '16px 0' });
      right.appendChild(empty);
    }
    // 依階層分組
    var tiers = {};
    tree.forEach(function (node) {
      var tier = int(node.tier || node.row || node.level, 1);
      if (!tiers[tier]) tiers[tier] = [];
      tiers[tier].push(node);
    });
    keys(tiers).sort(function (a, b) { return Number(a) - Number(b); }).forEach(function (tier) {
      right.appendChild(sectionTitle('第 ' + tier + ' 階'));
      var grid = el('div', 'rpg-grid rpg-skill-grid');
      setStyle(grid, {
        display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(150px,1fr))',
        gap: '9px'
      });
      tiers[tier].forEach(function (node) {
        grid.appendChild(self.skillNodeEl(node));
      });
      right.appendChild(grid);
    });
    // 快捷欄編輯
    right.appendChild(sectionTitle('快捷欄配置'));
    var barRow = el('div', '');
    setStyle(barRow, { display: 'flex', gap: '6px', flexWrap: 'wrap' });
    var labels = ['1', '2', '3', '4', 'Q', 'R', 'F', 'G'];
    this.state.hotbar.forEach(function (id, i) {
      var slot = el('div', 'rpg-slot');
      setStyle(slot, {
        width: '52px', height: '52px', borderRadius: '9px', cursor: 'pointer',
        background: 'rgba(255,255,255,.06)',
        border: '1px solid ' + (id ? 'rgba(255,213,79,.7)' : 'rgba(255,255,255,.2)'),
        display: 'flex', flexDirection: 'column', alignItems: 'center',
        justifyContent: 'center', position: 'relative'
      });
      var key = el('span', '', labels[i]);
      setStyle(key, {
        position: 'absolute', left: '4px', top: '2px', fontSize: '10px',
        color: '#ffd54f', fontWeight: '700'
      });
      var icon = el('span', '', id ? skillIcon(id) : '·');
      setStyle(icon, { fontSize: '21px' });
      slot.appendChild(key);
      slot.appendChild(icon);
      slot.title = id ? skillName(id) + '(點擊清除)' : '空欄位';
      slot.addEventListener('click', function () {
        self.state.hotbar[i] = null;
        self.refreshPanel();
      });
      barRow.appendChild(slot);
    });
    right.appendChild(barRow);
    var known = knownSkillIds(char);
    if (known.length) {
      var assignHint = el('div', '', '將已學技能放入第一個空欄:');
      setStyle(assignHint, { fontSize: '12px', opacity: '0.8', margin: '10px 0 6px' });
      right.appendChild(assignHint);
      var assignRow = el('div', '');
      setStyle(assignRow, { display: 'flex', gap: '6px', flexWrap: 'wrap' });
      known.forEach(function (id) {
        var b = btn('', skillIcon(id) + ' ' + skillName(id), function () {
          var bar = self.state.hotbar;
          var existing = bar.indexOf(id);
          if (existing >= 0) { self.toast(skillName(id) + ' 已在快捷欄', 'info'); return; }
          var emptyIdx = bar.indexOf(null);
          if (emptyIdx < 0) { self.toast('快捷欄已滿,先清除一格', 'warn'); return; }
          bar[emptyIdx] = id;
          self.refreshPanel();
        });
        assignRow.appendChild(b);
      });
      right.appendChild(assignRow);
    }
    layout.appendChild(right);
  };
  Game.prototype.factionRows = function () {
    var rows = [];
    var factions = RPG.FACTIONS;
    var rep = obj(this.state.reputation);
    var list = [];
    if (Array.isArray(factions)) list = factions;
    else if (isObj(factions)) {
      list = keys(factions).map(function (id) {
        return Object.assign({ id: id }, obj(factions[id]));
      });
    }
    list.forEach(function (f) {
      var value = rep[f.id];
      if (isObj(value)) value = value.value != null ? value.value : value.rep;
      rows.push({
        label: str(f.icon, '🏳️') + ' ' + str(f.name, f.id),
        value: isNum(value) ? signed(value) : '0'
      });
    });
    return rows;
  };
  Game.prototype.skillTreeNodes = function () {
    var classId = charClassId(this.state.char);
    var tree = call(RPG.skillTreeFor, null, classId);
    var nodes = [];
    if (Array.isArray(tree)) nodes = tree.slice();
    else if (isObj(tree)) {
      if (Array.isArray(tree.nodes)) nodes = tree.nodes.slice();
      else if (Array.isArray(tree.skills)) nodes = tree.skills.slice();
      else {
        nodes = keys(tree).map(function (id) {
          return Object.assign({ id: id }, obj(tree[id]));
        });
      }
    }
    if (!nodes.length) {
      // 後備:列出 SKILLS 中屬於本職業或通用者
      var table = RPG.SKILLS;
      var all = [];
      if (isObj(table)) {
        all = keys(table).map(function (id) {
          return Object.assign({ id: id }, obj(table[id]));
        });
      } else if (Array.isArray(table)) all = table.slice();
      nodes = all.filter(function (s) {
        return !s.classId || s.classId === classId || s.class === classId;
      });
    }
    return nodes.map(function (node) {
      var id = node.id || node.skillId;
      var def = skillDef(id) || {};
      return Object.assign({}, def, node, { id: id });
    }).filter(function (node) { return node.id; });
  };
  Game.prototype.skillNodeEl = function (node) {
    var self = this;
    var char = this.state.char;
    var known = knownSkillIds(char).indexOf(node.id) >= 0;
    var can = call(RPG.canLearnSkill, null, char, node.id);
    var canLearn = !known && (can === true || (isObj(can) && can.ok) ||
      (can === null && skillPoints(char) > 0 &&
        charLevel(char) >= int(node.levelReq || node.reqLevel, 1)));
    var card = el('div', 'rpg-skill-node');
    setStyle(card, {
      borderRadius: '11px', padding: '10px',
      background: known ? 'rgba(76,175,80,.16)' : 'rgba(255,255,255,.05)',
      border: '1px solid ' + (known ? '#66bb6a' : (canLearn ? '#ffb300' : 'rgba(255,255,255,.16)')),
      opacity: known || canLearn ? '1' : '0.62',
      cursor: canLearn ? 'pointer' : 'default'
    });
    var head = el('div', '', skillIcon(node.id) + ' ' + skillName(node.id) +
      (known ? ' ✔' : ''));
    setStyle(head, { fontWeight: '800', fontSize: '14px' });
    card.appendChild(head);
    var desc = el('div', '', str(node.desc || node.description, ''));
    setStyle(desc, { fontSize: '12px', opacity: '0.88', lineHeight: '1.5', margin: '4px 0' });
    card.appendChild(desc);
    var meta = el('div', '', '🔵 ' + skillMpCost(node.id) + ' · ⏱ ' +
      skillCooldown(node.id) + 's' +
      (int(node.levelReq || node.reqLevel, 1) > 1
        ? ' · 需 Lv.' + int(node.levelReq || node.reqLevel, 1) : ''));
    setStyle(meta, { fontSize: '11px', opacity: '0.8' });
    card.appendChild(meta);
    var prereq = arr(node.prereq || node.requires || node.prerequisites);
    if (prereq.length) {
      var pre = el('div', '', '前置:' + prereq.map(function (p) {
        return skillName(isObj(p) ? p.id : p);
      }).join('、'));
      setStyle(pre, { fontSize: '11px', opacity: '0.75' });
      card.appendChild(pre);
    }
    if (!known) {
      var learnBtn = btn(canLearn ? 'rpg-btn-primary' : '',
        canLearn ? '學習 (1 點)' : '尚未解鎖', function () {
          self.learnSkillUi(node.id);
        });
      learnBtn.disabled = !canLearn;
      setStyle(learnBtn, { marginTop: '7px', width: '100%' });
      card.appendChild(learnBtn);
    }
    card.addEventListener('mouseenter', function (ev) {
      self.showTooltip(skillTooltipLines(node.id, char), ev);
    });
    card.addEventListener('mousemove', function (ev) { self.moveTooltip(ev); });
    card.addEventListener('mouseleave', function () { self.hideTooltip(); });
    return card;
  };
  Game.prototype.learnSkillUi = function (skillId) {
    var char = this.state.char;
    var result = call(RPG.learnSkill, null, char, skillId);
    if (result === null) {
      // 後備學習
      if (skillPoints(char) <= 0) {
        this.toast('⚠️ 技能點不足', 'warn');
        return;
      }
      if (!Array.isArray(char.skills)) char.skills = knownSkillIds(char);
      char.skills.push(skillId);
      if (isNum(char.skillPoints)) char.skillPoints--;
      result = true;
    }
    if (result === false || (isObj(result) && result.ok === false)) {
      this.toast('⚠️ 無法學習:' + (isObj(result) && result.reason ? result.reason : '條件不符'), 'warn');
      this.sfx('error');
      return;
    }
    autoFillHotbar(this.state);
    this.toast('✦ 習得技能「' + skillName(skillId) + '」!', 'success');
    this.sfx('levelup');
    this.refreshPanel();
  };

  // ---------- 任務日誌 ----------
  Game.prototype.renderQuestLog = function () {
    var body = this.panelShell('📜 任務日誌', 760);
    var self = this;
    var active = this.activeQuests();
    var log = obj(this.state.questLog);
    var completed = [];
    if (Array.isArray(log.completed)) completed = log.completed;
    else if (isObj(log.completed)) completed = keys(log.completed);
    body.appendChild(sectionTitle('進行中 (' + active.length + ')'));
    if (!active.length) {
      var empty = el('div', '', '目前沒有進行中的任務。找頭上有 ! 的 NPC 聊聊吧。');
      setStyle(empty, { opacity: '0.8', padding: '10px 0' });
      body.appendChild(empty);
    }
    active.forEach(function (quest) {
      body.appendChild(self.questCardEl(quest, true));
    });
    var available = call(RPG.availableQuests, null, this.state.questLog, this.state.char);
    if (Array.isArray(available) && available.length) {
      body.appendChild(sectionTitle('可接取 (' + available.length + ')'));
      available.slice(0, 12).forEach(function (q) {
        var entry = isObj(q) ? Object.assign({ id: q.id || q.questId }, q) : { id: q };
        body.appendChild(self.questCardEl(entry, false));
      });
    }
    body.appendChild(sectionTitle('已完成 (' + completed.length + ')'));
    if (!completed.length) {
      var none = el('div', '', '尚無完成紀錄。');
      setStyle(none, { opacity: '0.7' });
      body.appendChild(none);
    }
    completed.slice(-20).reverse().forEach(function (id) {
      var row = el('div', 'rpg-quest rpg-quest-done', '✔ ' + questName(isObj(id) ? id.id : id));
      setStyle(row, { fontSize: '13px', opacity: '0.78', padding: '3px 0' });
      body.appendChild(row);
    });
  };
  Game.prototype.questCardEl = function (quest, isActive) {
    var self = this;
    var def = questDef(quest.id) || {};
    var status = call(RPG.questStatus, null, this.state.questLog, quest.id);
    var ready = status === 'ready' || status === 'complete' || quest.ready === true ||
      quest.status === 'ready';
    var card = el('div', 'rpg-quest');
    setStyle(card, {
      background: 'rgba(255,255,255,.05)', borderRadius: '11px',
      border: '1px solid ' + (ready ? '#66bb6a' : 'rgba(255,255,255,.16)'),
      padding: '11px 13px', marginBottom: '9px'
    });
    var head = el('div', '');
    setStyle(head, { display: 'flex', justifyContent: 'space-between', gap: '10px' });
    var title = el('div', '', (ready ? '❓ ' : '📜 ') + questName(quest.id) +
      (isNum(def.level) ? ' (建議 Lv.' + def.level + ')' : ''));
    setStyle(title, { fontWeight: '800', fontSize: '15px', color: ready ? '#a5d6a7' : '#ffd54f' });
    head.appendChild(title);
    if (this.state.trackedQuestId === quest.id) {
      var badge = el('span', '', '📌 追蹤中');
      setStyle(badge, { fontSize: '12px', color: '#90caf9' });
      head.appendChild(badge);
    }
    card.appendChild(head);
    var desc = el('div', '', str(def.desc || def.description, ''));
    if (desc.textContent) {
      setStyle(desc, { fontSize: '13px', opacity: '0.9', lineHeight: '1.6', margin: '4px 0' });
      card.appendChild(desc);
    }
    if (isActive) {
      this.objectiveLines(quest).forEach(function (line) {
        var node = el('div', '', '· ' + line);
        setStyle(node, { fontSize: '13px', lineHeight: '1.6' });
        card.appendChild(node);
      });
      if (ready) {
        var turnIn = el('div', '', '✔ 目標達成,回去找任務 NPC 回報!');
        setStyle(turnIn, { color: '#a5d6a7', fontWeight: '700', marginTop: '4px' });
        card.appendChild(turnIn);
      }
    }
    var rewards = this.questRewardText(def);
    if (rewards) {
      var rewardNode = el('div', '', '🎁 獎勵:' + rewards);
      setStyle(rewardNode, { fontSize: '12px', color: '#ffe082', marginTop: '5px' });
      card.appendChild(rewardNode);
    }
    var giver = def.giver || def.npcId || def.giverId;
    if (giver) {
      var giverDef = npcDef(giver);
      var giverNode = el('div', '', '委託人:' + (giverDef ? str(giverDef.name, giver) : giver) +
        (def.zoneId ? ' · ' + zoneName(def.zoneId) : ''));
      setStyle(giverNode, { fontSize: '12px', opacity: '0.78' });
      card.appendChild(giverNode);
    }
    var actions = el('div', '');
    setStyle(actions, { display: 'flex', gap: '7px', marginTop: '9px', flexWrap: 'wrap' });
    if (isActive) {
      actions.appendChild(btn('', '📌 追蹤', function () {
        self.state.trackedQuestId = quest.id;
        call(RPG.setTracked, null, self.state.questLog, quest.id);
        self.toast('已追蹤任務「' + questName(quest.id) + '」', 'quest');
        self.refreshPanel();
      }));
      actions.appendChild(btn('rpg-btn-danger', '放棄任務', function () {
        self.abandonQuestUi(quest.id);
      }));
    } else {
      actions.appendChild(btn('rpg-btn-primary', '接受任務', function () {
        self.acceptQuestUi(quest.id);
      }));
    }
    card.appendChild(actions);
    return card;
  };
  Game.prototype.questRewardText = function (def) {
    var rewards = obj(def.rewards || def.reward);
    var parts = [];
    var xp = rewards.xp != null ? rewards.xp : def.xp;
    var gold = rewards.gold != null ? rewards.gold : def.gold;
    if (isNum(xp)) parts.push(xp + ' 經驗');
    if (isNum(gold)) parts.push(gold + ' 金幣');
    arr(rewards.items || def.items).forEach(function (item) {
      parts.push(itemDisplayName(isObj(item) ? (item.id || item) : item));
    });
    return parts.join('、');
  };
  Game.prototype.acceptQuestUi = function (questId) {
    var can = call(RPG.canAcceptQuest, null, this.state.questLog, questId, this.state.char);
    if (can === false || (isObj(can) && can.ok === false)) {
      this.toast('⚠️ 無法接取:' + (isObj(can) && can.reason ? can.reason : '條件不符'), 'warn');
      return false;
    }
    var result = call(RPG.acceptQuest, null, this.state.questLog, questId, this.state.char);
    if (result === null) {
      var log = this.state.questLog;
      if (!isObj(log.active)) log.active = {};
      log.active[questId] = { id: questId, progress: {}, acceptedAt: Date.now() };
      result = true;
    }
    if (result === false || (isObj(result) && result.ok === false)) {
      this.toast('⚠️ 接取任務失敗', 'warn');
      return false;
    }
    if (!this.state.trackedQuestId) this.state.trackedQuestId = questId;
    this.toast('📜 接受任務「' + questName(questId) + '」', 'quest');
    this.sfx('quest');
    this.refreshPanel();
    return true;
  };
  Game.prototype.abandonQuestUi = function (questId) {
    var result = call(RPG.abandonQuest, null, this.state.questLog, questId);
    if (result === null) {
      var log = obj(this.state.questLog);
      if (isObj(log.active)) delete log.active[questId];
      if (Array.isArray(log.active)) {
        log.active = log.active.filter(function (q) {
          return (isObj(q) ? q.id : q) !== questId;
        });
      }
    }
    if (this.state.trackedQuestId === questId) this.state.trackedQuestId = null;
    this.toast('已放棄任務「' + questName(questId) + '」', 'info');
    this.refreshPanel();
  };
  Game.prototype.updateQuestEvent = function (event) {
    if (!this.state.questLog) return;
    var result = call(RPG.updateQuests, null, this.state.questLog, event, this.state.char);
    var completed = [];
    if (Array.isArray(result)) completed = result;
    else if (isObj(result) && Array.isArray(result.completed)) completed = result.completed;
    else if (isObj(result) && Array.isArray(result.ready)) completed = result.ready;
    var self = this;
    completed.forEach(function (q) {
      var id = isObj(q) ? (q.id || q.questId) : q;
      self.toast('❓ 任務「' + questName(id) + '」目標達成,回去回報!', 'quest');
      self.sfx('quest');
    });
    this.updateQuestTracker();
  };

  // ---------- 世界地圖 / 快速旅行 ----------
  Game.prototype.renderWorldMap = function () {
    var body = this.panelShell('🗺️ 世界地圖', 860);
    var self = this;
    var mapData = call(RPG.worldMapData, null, this.state.world, this.state.char);
    var zones = zoneList();
    var positions = {};
    if (isObj(mapData) && Array.isArray(mapData.zones)) {
      mapData.zones.forEach(function (z) {
        positions[z.id] = { x: z.x, y: z.y };
      });
    }
    // 後備佈局:螺旋排布
    zones.forEach(function (zone, i) {
      if (positions[zone.id] && isNum(positions[zone.id].x)) return;
      if (isNum(zone.mapX) && isNum(zone.mapY)) {
        positions[zone.id] = { x: zone.mapX, y: zone.mapY };
        return;
      }
      var angle = i * 2.39996;
      var radius = 0.12 + 0.11 * Math.sqrt(i + 1);
      positions[zone.id] = {
        x: clamp(0.5 + Math.cos(angle) * radius, 0.06, 0.94),
        y: clamp(0.5 + Math.sin(angle) * radius * 0.8, 0.08, 0.92)
      };
    });
    var mapBox = el('div', 'rpg-map');
    setStyle(mapBox, {
      position: 'relative', height: '420px', borderRadius: '14px',
      overflow: 'hidden', border: '1px solid rgba(255,255,255,.25)',
      background: 'linear-gradient(160deg,#1b3a2a 0%,#274b63 55%,#3d5a80 100%)'
    });
    body.appendChild(mapBox);
    // 連接線 (canvas)
    var linkCanvas = el('canvas', '');
    linkCanvas.width = 820;
    linkCanvas.height = 420;
    setStyle(linkCanvas, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%' });
    mapBox.appendChild(linkCanvas);
    var lctx = linkCanvas.getContext ? linkCanvas.getContext('2d') : null;
    if (lctx) {
      lctx.strokeStyle = 'rgba(255,255,255,.35)';
      lctx.lineWidth = 2;
      lctx.setLineDash([6, 6]);
      zones.forEach(function (zone) {
        arr(zone.exits || zone.links || zone.neighbors).forEach(function (exit) {
          var targetId = isObj(exit) ? (exit.zoneId || exit.to || exit.id) : exit;
          var a = positions[zone.id];
          var b = positions[targetId];
          if (!a || !b) return;
          lctx.beginPath();
          lctx.moveTo(a.x * 820, a.y * 420);
          lctx.lineTo(b.x * 820, b.y * 420);
          lctx.stroke();
        });
      });
    }
    var visited = obj(this.state.stats.zonesVisited);
    zones.forEach(function (zone) {
      var pos = positions[zone.id];
      var isCurrent = zone.id === self.state.zoneId && !self.state.dungeon;
      var known = visited[zone.id] || isTownZone(zone) || isCurrent;
      var pin = el('button', 'rpg-map-pin');
      pin.type = 'button';
      setStyle(pin, {
        position: 'absolute', left: (pos.x * 100) + '%', top: (pos.y * 100) + '%',
        transform: 'translate(-50%,-50%)', background: 'transparent',
        border: 'none', cursor: 'pointer', textAlign: 'center', color: '#fff',
        padding: '2px'
      });
      var icon = el('div', '', isCurrent ? '📍' : (isTownZone(zone) ? '🏘️'
        : (zone.type === 'dungeon' ? '🏰' : '🌲')));
      setStyle(icon, {
        fontSize: isCurrent ? '30px' : '24px', lineHeight: '1',
        filter: known ? '' : 'grayscale(1) opacity(.55)',
        textShadow: '0 2px 8px #000'
      });
      var label = el('div', '', known ? str(zone.name, zone.id) : '???');
      setStyle(label, {
        fontSize: '12px', fontWeight: '700', textShadow: '0 1px 4px #000',
        color: isCurrent ? '#ffd54f' : '#fff', whiteSpace: 'nowrap'
      });
      var level = el('div', '', isNum(zone.level) ? 'Lv.' + zone.level : '');
      setStyle(level, { fontSize: '10px', opacity: '0.85', textShadow: '0 1px 3px #000' });
      pin.appendChild(icon);
      pin.appendChild(label);
      pin.appendChild(level);
      pin.title = known ? str(zone.desc || zone.description, '') : '尚未探索';
      pin.addEventListener('click', function () {
        self.showZoneDetail(zone, known);
      });
      mapBox.appendChild(pin);
    });
    this.mapDetail = el('div', 'rpg-map-detail');
    setStyle(this.mapDetail, { marginTop: '12px', minHeight: '64px' });
    body.appendChild(this.mapDetail);
    var current = zoneById(this.state.zoneId);
    if (current) this.showZoneDetail(current, true);
  };
  Game.prototype.showZoneDetail = function (zone, known) {
    if (!this.mapDetail) return;
    clearNode(this.mapDetail);
    var self = this;
    var title = el('div', '', (known ? str(zone.name, zone.id) : '未探索區域') +
      (isNum(zone.level) ? ' · 建議等級 Lv.' + zone.level : '') +
      (isTownZone(zone) ? ' · 安全區' : ''));
    setStyle(title, { fontWeight: '800', fontSize: '16px', color: '#ffd54f' });
    this.mapDetail.appendChild(title);
    var desc = el('div', '', known ? str(zone.desc || zone.description, '') : '親自前往探索後將顯示詳細資訊。');
    setStyle(desc, { fontSize: '13px', opacity: '0.9', lineHeight: '1.6', margin: '4px 0' });
    this.mapDetail.appendChild(desc);
    var isCurrent = zone.id === this.state.zoneId && !this.state.dungeon;
    if (isCurrent) {
      var here = el('div', '', '📍 你目前在此區域。');
      setStyle(here, { fontWeight: '700', color: '#a5d6a7' });
      this.mapDetail.appendChild(here);
      return;
    }
    var cost = call(RPG.fastTravelCost, null, this.state.zoneId, zone.id, this.state.char);
    if (!isNum(cost)) cost = known ? 25 : 60;
    var travelBtn = btn('rpg-btn-primary',
      '🧭 快速旅行 (' + formatGold(cost) + ' 金幣)', function () {
        self.fastTravelUi(zone, cost);
      });
    if (charGold(this.state.char) < cost) {
      travelBtn.disabled = true;
      travelBtn.title = '金幣不足';
    }
    this.mapDetail.appendChild(travelBtn);
    if (this.enemies.some(function (e) { return e.hp > 0 && e.aggro; })) {
      var warn = el('div', '', '⚠️ 戰鬥中無法快速旅行,先脫離戰鬥。');
      setStyle(warn, { color: '#ffcc80', fontSize: '13px', marginTop: '6px' });
      this.mapDetail.appendChild(warn);
      travelBtn.disabled = true;
    }
  };
  Game.prototype.fastTravelUi = function (zone, cost) {
    var char = this.state.char;
    if (charGold(char) < cost) {
      this.toast('⚠️ 金幣不足,無法快速旅行', 'warn');
      return;
    }
    char.gold = charGold(char) - cost;
    this.state.stats.goldSpent += cost;
    this.closePanel();
    this.state.dungeon = null;
    this.enterZone(zone.id, null, {});
    this.toast('🧭 已快速旅行至「' + zoneName(zone.id) + '」', 'success');
    this.sfx('portal');
    this.autosave();
  };

  // ---------- 商店 ----------
  Game.prototype.openShop = function (shopId, npc) {
    var state = call(RPG.createShopState, null, shopId, this.state.char);
    if (!isObj(state)) {
      var shopDef = this.shopDef(shopId);
      state = {
        id: shopId,
        name: shopDef ? str(shopDef.name, '商店') : '商店',
        stock: shopDef ? arr(shopDef.stock || shopDef.items) : this.fallbackShopStock()
      };
    }
    state.npc = npc || null;
    this.shopState = state;
    this.panelData = { tab: 'buy' };
    this.openPanel('shop');
  };
  Game.prototype.shopDef = function (shopId) {
    var table = RPG.SHOPS;
    if (isObj(table) && isObj(table[shopId])) return Object.assign({ id: shopId }, table[shopId]);
    if (Array.isArray(table)) {
      for (var i = 0; i < table.length; i++) {
        if (table[i] && table[i].id === shopId) return table[i];
      }
    }
    return null;
  };
  Game.prototype.fallbackShopStock = function () {
    return [
      { id: 'potion_hp_small', name: '小型生命藥水', type: 'potion', icon: '🧪', rarity: 'common', price: 30 },
      { id: 'potion_mp_small', name: '小型魔力藥水', type: 'potion', icon: '🔵', rarity: 'common', price: 30 },
      { id: 'bread', name: '旅行麵包', type: 'food', icon: '🍞', rarity: 'common', price: 12 }
    ];
  };
  Game.prototype.shopStockItems = function () {
    var state = obj(this.shopState);
    var stock = arr(state.stock || state.items || state.inventory);
    return stock.map(function (entry) {
      if (typeof entry === 'string') {
        var made = call(RPG.makeItem, null, entry);
        return made || { id: entry, defId: entry };
      }
      if (isObj(entry) && entry.item) return entry.item;
      if (isObj(entry) && (entry.defId || entry.itemId) && !entry.name) {
        var made2 = call(RPG.makeItem, null, entry.defId || entry.itemId, entry);
        if (made2) return Object.assign({}, made2, { price: entry.price, stockCount: entry.count });
      }
      return entry;
    }).filter(Boolean);
  };
  Game.prototype.buyPriceOf = function (item) {
    var price = call(RPG.itemPrice, null, item, this.shopState);
    if (isNum(price)) return price;
    if (isObj(item) && isNum(item.price)) return item.price;
    var def = itemDef(obj(item).defId || obj(item).id);
    if (def && isNum(def.price)) return def.price;
    return 50;
  };
  Game.prototype.renderShop = function () {
    var shop = obj(this.shopState);
    var title = '🛒 ' + str(shop.name, '商店') +
      (shop.npc ? ' — ' + str(shop.npc.name, '') : '');
    var body = this.panelShell(title, 820);
    var self = this;
    var tab = this.panelData.tab || 'buy';
    var head = el('div', 'rpg-shop-head');
    setStyle(head, { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap' });
    [['buy', '🛍️ 購買'], ['sell', '💰 出售'], ['repair', '🔧 修理/強化']].forEach(function (pair) {
      var b = btn(tab === pair[0] ? 'rpg-btn-primary' : '', pair[1], function () {
        self.panelData.tab = pair[0];
        self.sellMode = pair[0] === 'sell';
        self.renderPanel();
      });
      head.appendChild(b);
    });
    var gold = el('span', '', '💰 ' + formatGold(charGold(this.state.char)) + ' 金幣');
    setStyle(gold, { marginLeft: 'auto', fontWeight: '800', color: '#ffe082' });
    head.appendChild(gold);
    body.appendChild(head);

    if (tab === 'buy') {
      var grid = el('div', 'rpg-grid rpg-shop-grid');
      setStyle(grid, {
        display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(96px,1fr))',
        gap: '9px'
      });
      var stock = this.shopStockItems();
      if (!stock.length) {
        var empty = el('div', '', '商店目前沒有貨品。');
        setStyle(empty, { opacity: '0.8' });
        body.appendChild(empty);
      }
      stock.forEach(function (item) {
        var price = self.buyPriceOf(item);
        var slot = self.itemSlotEl(item, function () { self.buyItemUi(item); }, { price: price });
        setStyle(slot, { height: '86px' });
        if (charGold(self.state.char) < price) slot.style.opacity = '0.55';
        grid.appendChild(slot);
      });
      body.appendChild(grid);
      var hint = el('div', '', '點擊物品購買;滑鼠停留查看屬性。');
      setStyle(hint, { fontSize: '12px', opacity: '0.75', marginTop: '9px' });
      body.appendChild(hint);
    } else if (tab === 'sell') {
      var sellGrid = el('div', 'rpg-grid rpg-shop-grid');
      setStyle(sellGrid, {
        display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(96px,1fr))',
        gap: '9px'
      });
      var inv = inventoryOf(this.state.char);
      if (!inv.length) {
        var empty2 = el('div', '', '背包是空的,沒有可出售的物品。');
        setStyle(empty2, { opacity: '0.8' });
        body.appendChild(empty2);
      }
      inv.forEach(function (item) {
        var price = call(RPG.sellPrice, null, item);
        if (!isNum(price)) price = Math.max(1, Math.floor(self.buyPriceOf(item) * 0.4));
        var slot = self.itemSlotEl(item, function () { self.sellItemUi(item); }, { price: price });
        setStyle(slot, { height: '86px' });
        sellGrid.appendChild(slot);
      });
      body.appendChild(sellGrid);
      var sellHint = el('div', '', '點擊物品以標示價格出售(任務物品無法出售)。');
      setStyle(sellHint, { fontSize: '12px', opacity: '0.75', marginTop: '9px' });
      body.appendChild(sellHint);
    } else {
      body.appendChild(sectionTitle('修理'));
      var repairDesc = el('div', '', '修理全部已裝備物品,恢復耐久度。');
      setStyle(repairDesc, { fontSize: '13px', opacity: '0.9', marginBottom: '8px' });
      body.appendChild(repairDesc);
      body.appendChild(btn('', '🔧 修理全部裝備', function () {
        var result = call(RPG.repairAll, null, self.state.char);
        if (result === null) self.toast('修理服務目前不可用', 'warn');
        else {
          var cost = isObj(result) ? int(result.cost, 0) : 0;
          self.toast(cost ? '修理完成,花費 ' + cost + ' 金幣' : '裝備狀態良好', 'success');
          self.sfx('repair');
          self.refreshPanel();
        }
      }));
      body.appendChild(sectionTitle('強化 / 附魔'));
      var enhDesc = el('div', '', '在背包對裝備按右鍵,可強化、鑲嵌寶石或分解。');
      setStyle(enhDesc, { fontSize: '13px', opacity: '0.9', marginBottom: '8px' });
      body.appendChild(enhDesc);
      body.appendChild(btn('', '🎒 開啟背包', function () { self.openPanel('inventory'); }));
    }
  };
  Game.prototype.buyItemUi = function (item) {
    var char = this.state.char;
    var price = this.buyPriceOf(item);
    var result = call(RPG.buyItem, null, this.shopState, char, item);
    if (result === null) {
      if (charGold(char) < price) result = false;
      else {
        char.gold = charGold(char) - price;
        var copy = deepClone(item);
        delete copy.price;
        if (!this.addItemUi(copy, true)) {
          char.gold = charGold(char) + price;
          result = false;
        } else result = true;
      }
    }
    if (result === false || (isObj(result) && result.ok === false)) {
      this.toast('⚠️ 購買失敗:' + (isObj(result) && result.reason ? result.reason : '金幣不足或背包已滿'), 'warn');
      this.sfx('error');
      return;
    }
    this.state.stats.goldSpent += price;
    this.toast('🛍️ 購買 ' + itemDisplayName(item) + ' (-' + formatGold(price) + ' 金幣)', 'success');
    this.sfx('buy');
    this.refreshPanel();
  };
  Game.prototype.sellItemUi = function (item) {
    var char = this.state.char;
    if (obj(item).type === 'quest') {
      this.toast('⚠️ 任務物品無法出售', 'warn');
      return;
    }
    var price = call(RPG.sellPrice, null, item);
    if (!isNum(price)) price = Math.max(1, Math.floor(this.buyPriceOf(item) * 0.4));
    var result = call(RPG.sellItem, null, this.shopState, char, item);
    if (result === null) {
      var inv = inventoryOf(char);
      var idx = inv.indexOf(item);
      if (idx < 0) result = false;
      else {
        inv.splice(idx, 1);
        char.gold = charGold(char) + price;
        result = true;
      }
    }
    if (result === false || (isObj(result) && result.ok === false)) {
      this.toast('⚠️ 出售失敗', 'warn');
      return;
    }
    this.state.stats.goldEarned += price;
    this.toast('💰 出售 ' + itemDisplayName(item) + ' (+' + formatGold(price) + ' 金幣)', 'success');
    this.sfx('sell');
    this.refreshPanel();
  };

  // ---------- 製作 ----------
  Game.prototype.renderCraft = function () {
    var body = this.panelShell('⚒️ 製作', 880);
    var self = this;
    var professions = professionList();
    if (!this.craftTab || !professions.some(function (p) { return p.id === self.craftTab; })) {
      this.craftTab = professions.length ? professions[0].id : null;
    }
    var tabs = el('div', 'rpg-craft-tabs');
    setStyle(tabs, { display: 'flex', gap: '7px', flexWrap: 'wrap', marginBottom: '12px' });
    professions.forEach(function (prof) {
      var level = self.professionLevel(prof.id);
      var b = btn(self.craftTab === prof.id ? 'rpg-btn-primary' : '',
        str(prof.icon, '⚒️') + ' ' + str(prof.name, prof.id) + ' Lv.' + level,
        function () {
          self.craftTab = prof.id;
          self.renderPanel();
        });
      tabs.appendChild(b);
    });
    body.appendChild(tabs);
    var gatherRow = el('div', '');
    setStyle(gatherRow, { marginBottom: '10px' });
    gatherRow.appendChild(btn('', '⛏️ 在附近採集材料', function () { self.gatherUi(); }));
    body.appendChild(gatherRow);

    var recipes = recipeList().filter(function (r) {
      return !r.profession || r.profession === self.craftTab ||
        r.professionId === self.craftTab;
    });
    var known = call(RPG.knownRecipes, null, this.state.char);
    var knownSet = null;
    if (Array.isArray(known)) {
      knownSet = {};
      known.forEach(function (id) { knownSet[isObj(id) ? id.id : id] = true; });
    }
    if (!recipes.length) {
      var empty = el('div', '', '此專業尚無配方(或製作模組載入中)。');
      setStyle(empty, { opacity: '0.8', padding: '14px 0' });
      body.appendChild(empty);
      return;
    }
    var list = el('div', 'rpg-craft-list');
    body.appendChild(list);
    recipes.forEach(function (recipe) {
      list.appendChild(self.recipeRowEl(recipe, knownSet));
    });
  };
  Game.prototype.professionLevel = function (profId) {
    var char = this.state.char;
    var profs = obj(char.professions);
    var entry = profs[profId];
    if (isNum(entry)) return entry;
    if (isObj(entry) && isNum(entry.level)) return entry.level;
    return 1;
  };
  Game.prototype.recipeMaterials = function (recipe) {
    var mats = recipe.materials || recipe.ingredients || recipe.cost || [];
    if (isObj(mats)) {
      return keys(mats).map(function (id) { return { id: id, count: mats[id] }; });
    }
    return arr(mats).map(function (m) {
      if (typeof m === 'string') return { id: m, count: 1 };
      return { id: m.id || m.itemId || m.defId, count: int(m.count || m.qty, 1) };
    }).filter(function (m) { return m.id; });
  };
  Game.prototype.countInInventory = function (itemId) {
    var total = 0;
    inventoryOf(this.state.char).forEach(function (item) {
      var id = obj(item).defId || obj(item).id;
      if (id === itemId) total += itemCount(item);
    });
    return total;
  };
  Game.prototype.recipeRowEl = function (recipe, knownSet) {
    var self = this;
    var resultItem = recipe.result || recipe.output || recipe.item;
    var resultId = isObj(resultItem) ? (resultItem.id || resultItem.defId) : resultItem;
    var displayItem = isObj(resultItem) ? resultItem : { id: resultId, defId: resultId };
    var isKnown = !knownSet || knownSet[recipe.id];
    var can = call(RPG.canCraft, null, this.state.char, recipe.id);
    var mats = this.recipeMaterials(recipe);
    var matsOk = mats.every(function (m) {
      return self.countInInventory(m.id) >= m.count;
    });
    var canCraft = isKnown && matsOk &&
      (can === true || (isObj(can) && can.ok) || can === null);
    var row = el('div', 'rpg-craft-row');
    setStyle(row, {
      display: 'flex', gap: '12px', alignItems: 'center',
      background: 'rgba(255,255,255,.05)', borderRadius: '11px',
      border: '1px solid rgba(255,255,255,.14)', padding: '10px 12px',
      marginBottom: '8px', opacity: isKnown ? '1' : '0.6'
    });
    var icon = el('div', '', itemIcon(displayItem));
    setStyle(icon, { fontSize: '30px', width: '42px', textAlign: 'center' });
    row.appendChild(icon);
    var info = el('div', '');
    setStyle(info, { flex: '1', minWidth: '0' });
    var name = el('div', '', str(recipe.name, itemDisplayName(displayItem)) +
      (isNum(recipe.level) ? ' · 需專業 Lv.' + recipe.level : '') +
      (isKnown ? '' : ' · 未習得配方'));
    setStyle(name, { fontWeight: '800' });
    info.appendChild(name);
    if (recipe.desc || recipe.description) {
      var desc = el('div', '', String(recipe.desc || recipe.description));
      setStyle(desc, { fontSize: '12px', opacity: '0.85' });
      info.appendChild(desc);
    }
    var matLine = el('div', '');
    setStyle(matLine, { fontSize: '12px', marginTop: '3px', display: 'flex', gap: '10px', flexWrap: 'wrap' });
    mats.forEach(function (m) {
      var have = self.countInInventory(m.id);
      var chip = el('span', '', itemDisplayName({ id: m.id, defId: m.id }) +
        ' ' + have + '/' + m.count);
      setStyle(chip, { color: have >= m.count ? '#a5d6a7' : '#ef9a9a', fontWeight: '700' });
      matLine.appendChild(chip);
    });
    if (!mats.length) matLine.appendChild(el('span', '', '無材料需求'));
    info.appendChild(matLine);
    row.appendChild(info);
    if (!isKnown) {
      row.appendChild(btn('', '📖 學習配方', function () {
        var result = call(RPG.learnRecipe, null, self.state.char, recipe.id);
        if (result === false) self.toast('⚠️ 無法學習此配方', 'warn');
        else {
          self.toast('📖 習得配方「' + str(recipe.name, recipe.id) + '」', 'success');
          self.refreshPanel();
        }
      }));
    } else {
      var craftBtn = btn(canCraft ? 'rpg-btn-primary' : '', '⚒️ 製作', function () {
        self.craftUi(recipe);
      });
      craftBtn.disabled = !canCraft;
      row.appendChild(craftBtn);
      var craft5 = btn('', '×5', function () {
        for (var i = 0; i < 5; i++) {
          if (!self.craftUi(recipe, true)) break;
        }
        self.refreshPanel();
      });
      craft5.disabled = !canCraft;
      row.appendChild(craft5);
    }
    return row;
  };
  Game.prototype.craftUi = function (recipe, silent) {
    var result = call(RPG.craft, null, this.state.char, recipe.id);
    if (result === null) {
      // 後備製作:扣材料、給成品
      var mats = this.recipeMaterials(recipe);
      var self = this;
      var ok = mats.every(function (m) { return self.countInInventory(m.id) >= m.count; });
      if (!ok) result = false;
      else {
        mats.forEach(function (m) { self.removeItemsById(m.id, m.count); });
        var resultItem = recipe.result || recipe.output;
        var item = isObj(resultItem) ? deepClone(resultItem)
          : { id: resultItem, defId: resultItem };
        this.addItemUi(item, true);
        result = true;
      }
    }
    if (result === false || (isObj(result) && result.ok === false)) {
      if (!silent) {
        this.toast('⚠️ 製作失敗:' + (isObj(result) && result.reason ? result.reason : '材料不足'), 'warn');
        this.sfx('error');
      }
      return false;
    }
    this.state.stats.itemsCrafted++;
    if (!silent) {
      this.toast('⚒️ 製作完成:' + str(recipe.name, recipe.id), 'success');
      this.sfx('craft');
      this.refreshPanel();
    }
    return true;
  };
  Game.prototype.removeItemsById = function (itemId, count) {
    var inv = inventoryOf(this.state.char);
    var remaining = count;
    for (var i = inv.length - 1; i >= 0 && remaining > 0; i--) {
      var id = obj(inv[i]).defId || obj(inv[i]).id;
      if (id !== itemId) continue;
      var have = itemCount(inv[i]);
      if (have > remaining) {
        if (isNum(inv[i].count)) inv[i].count -= remaining;
        remaining = 0;
      } else {
        remaining -= have;
        inv.splice(i, 1);
      }
    }
    return remaining === 0;
  };
  Game.prototype.gatherUi = function () {
    var result = call(RPG.gather, null, this.state.char, this.state.zoneId, this.rng);
    if (result === null) {
      this.toast('附近沒有可採集的資源點(或製作模組載入中)', 'warn');
      return;
    }
    var items = Array.isArray(result) ? result : arr(obj(result).items);
    if (!items.length && isObj(result) && result.id) items = [result];
    if (!items.length) {
      this.toast('採集一無所獲,再試試看。', 'info');
      return;
    }
    var self = this;
    items.forEach(function (item) { self.addItemUi(item); });
    this.sfx('gather');
    this.refreshPanel();
  };

  // ---------- 隊伍 ----------
  Game.prototype.renderParty = function () {
    var body = this.panelShell('👥 隊伍', 760);
    var self = this;
    body.appendChild(sectionTitle('隊長'));
    body.appendChild(this.memberCardEl(this.state.char, true));
    var members = this.partyMembers();
    body.appendChild(sectionTitle('同伴 (' + members.length + ' / 3)'));
    if (!members.length) {
      var empty = el('div', '', '尚無同伴。在城鎮與冒險者 NPC 對話可招募同行。');
      setStyle(empty, { opacity: '0.8', padding: '8px 0' });
      body.appendChild(empty);
    }
    members.forEach(function (member) {
      body.appendChild(self.memberCardEl(member, false));
    });
    var available = companionList().filter(function (c) {
      return !members.some(function (m) {
        return m.companionId === c.id || m.id === c.id;
      });
    });
    if (available.length) {
      body.appendChild(sectionTitle('可招募的冒險者'));
      available.forEach(function (comp) {
        var row = el('div', 'rpg-companion-row');
        setStyle(row, {
          display: 'flex', gap: '11px', alignItems: 'center',
          background: 'rgba(255,255,255,.05)', borderRadius: '11px',
          border: '1px solid rgba(255,255,255,.14)', padding: '10px 12px',
          marginBottom: '8px'
        });
        var icon = el('div', '', str(comp.icon, classIcon(comp.classId)));
        setStyle(icon, { fontSize: '30px' });
        var info = el('div', '');
        setStyle(info, { flex: '1' });
        var name = el('div', '', str(comp.name, comp.id) + ' · ' +
          className(comp.classId) + (isNum(comp.level) ? ' Lv.' + comp.level : ''));
        setStyle(name, { fontWeight: '800' });
        var desc = el('div', '', str(comp.desc || comp.description || comp.personality, ''));
        setStyle(desc, { fontSize: '12px', opacity: '0.87', lineHeight: '1.55' });
        info.appendChild(name);
        info.appendChild(desc);
        if (isNum(comp.cost)) {
          var cost = el('div', '', '招募費用:💰 ' + formatGold(comp.cost));
          setStyle(cost, { fontSize: '12px', color: '#ffe082' });
          info.appendChild(cost);
        }
        row.appendChild(icon);
        row.appendChild(info);
        var recruitBtn = btn('rpg-btn-primary', '招募', function () {
          self.recruitCompanion(comp);
        });
        if (members.length >= 3) recruitBtn.disabled = true;
        row.appendChild(recruitBtn);
        body.appendChild(row);
      });
    }
  };
  Game.prototype.memberCardEl = function (member, isLeader) {
    var self = this;
    var d = derived(member);
    var card = el('div', 'rpg-member-card');
    setStyle(card, {
      display: 'flex', gap: '12px', alignItems: 'center',
      background: 'rgba(255,255,255,.05)', borderRadius: '11px',
      border: '1px solid rgba(255,255,255,.14)', padding: '10px 12px',
      marginBottom: '8px'
    });
    var icon = el('div', '', classIcon(charClassId(member)));
    setStyle(icon, { fontSize: '34px' });
    var info = el('div', '');
    setStyle(info, { flex: '1', minWidth: '0' });
    var name = el('div', '', charName(member) + (isLeader ? ' 👑' : '') + ' · ' +
      className(charClassId(member)) + ' Lv.' + charLevel(member));
    setStyle(name, { fontWeight: '800' });
    info.appendChild(name);
    var hp = barEl('', hpBarColor(charHp(member), d.maxHp));
    setStyle(hp, { marginTop: '4px', height: '11px' });
    setBar(hp, charHp(member), member.maxHp || d.maxHp, null, hpBarColor(charHp(member), d.maxHp));
    info.appendChild(hp);
    var mp = barEl('', mpBarColor());
    setStyle(mp, { marginTop: '4px', height: '9px' });
    setBar(mp, charMp(member), member.maxMp || d.maxMp);
    info.appendChild(mp);
    var skills = knownSkillIds(member);
    if (skills.length) {
      var sk = el('div', '', '技能:' + skills.map(skillName).join('、'));
      setStyle(sk, { fontSize: '12px', opacity: '0.85', marginTop: '4px' });
      info.appendChild(sk);
    }
    card.appendChild(icon);
    card.appendChild(info);
    if (!isLeader) {
      var actions = el('div', '');
      setStyle(actions, { display: 'flex', flexDirection: 'column', gap: '6px' });
      actions.appendChild(btn('', '🧪 使用藥水', function () {
        self.healMemberWithPotion(member);
      }));
      actions.appendChild(btn('rpg-btn-danger', '請離隊伍', function () {
        self.dismissCompanion(member);
      }));
      card.appendChild(actions);
    }
    return card;
  };
  Game.prototype.healMemberWithPotion = function (member) {
    var potions = inventoryOf(this.state.char).filter(function (item) {
      return isConsumable(item) && /hp|生命|治療/.test(
        String(obj(item).id || '') + itemDisplayName(item));
    });
    if (!potions.length) {
      this.toast('背包裡沒有生命藥水', 'warn');
      return;
    }
    var d = derived(member);
    member.hp = clamp(charHp(member) + 60, 0, member.maxHp || d.maxHp);
    this.consumeItem(potions[0], 1);
    this.toast(charName(member) + ' 回復了生命', 'success');
    this.sfx('potion');
    this.refreshPanel();
  };
  Game.prototype.recruitCompanion = function (compDef) {
    var members = this.partyMembers();
    if (members.length >= 3) {
      this.toast('⚠️ 隊伍已滿 (最多 3 名同伴)', 'warn');
      return false;
    }
    var cost = int(compDef.cost, 0);
    if (cost > 0 && charGold(this.state.char) < cost) {
      this.toast('⚠️ 金幣不足,招募需要 ' + formatGold(cost) + ' 金幣', 'warn');
      return false;
    }
    var companion = call(RPG.createCompanion, null, compDef.id, {
      level: Math.max(charLevel(this.state.char), int(compDef.level, 1))
    });
    if (!isObj(companion)) {
      companion = createCharacterSafe({
        name: str(compDef.name, '同伴'),
        classId: str(compDef.classId, 'warrior'),
        seed: hashSeed(compDef.id)
      });
      companion.level = Math.max(charLevel(this.state.char), int(compDef.level, 1));
      var d = derived(companion);
      companion.maxHp = d.maxHp;
      companion.hp = d.maxHp;
      companion.maxMp = d.maxMp;
      companion.mp = d.maxMp;
    }
    companion.companionId = compDef.id;
    var result = call(RPG.addToParty, null, this.state.party, companion);
    if (result === null) {
      if (!Array.isArray(this.state.party.members)) this.state.party.members = [];
      this.state.party.members.push(companion);
      result = true;
    }
    if (result === false || (isObj(result) && result.ok === false)) {
      this.toast('⚠️ 招募失敗', 'warn');
      return false;
    }
    if (cost > 0) {
      this.state.char.gold = charGold(this.state.char) - cost;
      this.state.stats.goldSpent += cost;
    }
    this.spawnCompanionEntity(companion);
    this.toast('👥 ' + charName(companion) + ' 加入了隊伍!', 'success');
    this.sfx('quest');
    this.refreshPanel();
    return true;
  };
  Game.prototype.dismissCompanion = function (member) {
    var party = obj(this.state.party);
    if (Array.isArray(party.members)) {
      party.members = party.members.filter(function (m) { return m !== member; });
    }
    this.companions = this.companions.filter(function (c) { return c.char !== member; });
    this.toast(charName(member) + ' 離開了隊伍', 'info');
    this.refreshPanel();
  };
  Game.prototype.spawnCompanionEntity = function (member) {
    var exists = this.companions.some(function (c) { return c.char === member; });
    if (exists) return;
    this.companions.push({
      char: member,
      x: this.state.player.x + rngRange(this.rng, -1, 1),
      y: this.state.player.y + rngRange(this.rng, -1, 1),
      facing: Math.PI / 2, attackCd: 0, skillCd: rngRange(this.rng, 2, 5)
    });
  };
  Game.prototype.syncCompanionEntities = function () {
    var members = this.partyMembers();
    var self = this;
    members.forEach(function (m) { self.spawnCompanionEntity(m); });
    this.companions = this.companions.filter(function (c) {
      return members.indexOf(c.char) >= 0;
    });
  };

  // ---------- 成就 ----------
  Game.prototype.renderAchievements = function () {
    var body = this.panelShell('🏆 成就', 760);
    var list = allAchievements();
    var unlocked = obj(this.state.achievements);
    var doneCount = list.filter(function (a) { return unlocked[a.id]; }).length;
    var summary = el('div', '', '已解鎖 ' + doneCount + ' / ' + list.length);
    setStyle(summary, { fontWeight: '800', color: '#ffd54f', marginBottom: '10px' });
    body.appendChild(summary);
    var grid = el('div', 'rpg-grid rpg-achievement-grid');
    setStyle(grid, {
      display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(220px,1fr))',
      gap: '10px'
    });
    var self = this;
    list.forEach(function (ach) {
      var isDone = !!unlocked[ach.id];
      var prog = achievementProgressLocal(ach, self.state);
      var card = el('div', 'rpg-achievement');
      setStyle(card, {
        borderRadius: '11px', padding: '11px 12px',
        background: isDone ? 'rgba(255,167,38,.15)' : 'rgba(255,255,255,.05)',
        border: '1px solid ' + (isDone ? '#ffb300' : 'rgba(255,255,255,.15)'),
        opacity: isDone ? '1' : '0.78'
      });
      var head = el('div', '', str(ach.icon, '🏆') + ' ' + str(ach.name, ach.id) +
        (isDone ? ' ✔' : ''));
      setStyle(head, { fontWeight: '800' });
      card.appendChild(head);
      var desc = el('div', '', str(ach.desc || ach.description, ''));
      setStyle(desc, { fontSize: '12px', opacity: '0.88', lineHeight: '1.55', margin: '4px 0' });
      card.appendChild(desc);
      if (prog && isNum(prog.goal) && prog.goal > 1) {
        var bar = barEl('', isDone ? '#ffb300' : '#78909c');
        setStyle(bar, { height: '10px' });
        setBar(bar, Math.min(prog.cur, prog.goal), prog.goal,
          formatGold(Math.min(prog.cur, prog.goal)) + ' / ' + formatGold(prog.goal));
        card.appendChild(bar);
      }
      if (isDone && isNum(unlocked[ach.id])) {
        var when = el('div', '', '解鎖於 ' + new Date(unlocked[ach.id]).toLocaleDateString('zh-TW'));
        setStyle(when, { fontSize: '11px', opacity: '0.7', marginTop: '4px' });
        card.appendChild(when);
      }
      grid.appendChild(card);
    });
    body.appendChild(grid);
  };
  Game.prototype.checkAchievementsUi = function () {
    var newly = checkAchievementsLocal(this.state);
    var self = this;
    newly.forEach(function (ach) {
      self.toast('🏆 成就解鎖:' + str(ach.icon, '🏆') + ' ' + str(ach.name, ach.id), 'quest');
      self.sfx('achievement');
    });
    return newly;
  };

  // ---------- NPC 互動選單 / 對話 ----------
  Game.prototype.openNpcMenu = function (npc) {
    this.panelData = { npc: npc };
    this.openPanel('npc');
  };
  Game.prototype.npcQuestMarker = function (npc) {
    // 回傳 '!' 可接任務 / '?' 可回報 / '' 無
    var available = call(RPG.availableQuests, null, this.state.questLog, this.state.char);
    if (Array.isArray(available)) {
      for (var i = 0; i < available.length; i++) {
        var q = available[i];
        var def = questDef(isObj(q) ? (q.id || q.questId) : q) || {};
        var giver = def.giver || def.npcId || def.giverId;
        if (giver && giver === npc.id) return '!';
      }
    }
    var active = this.activeQuests();
    for (var j = 0; j < active.length; j++) {
      var adef = questDef(active[j].id) || {};
      var turnIn = adef.turnIn || adef.giver || adef.npcId || adef.giverId;
      var status = call(RPG.questStatus, null, this.state.questLog, active[j].id);
      if (turnIn === npc.id && (status === 'ready' || status === 'complete' || active[j].ready)) {
        return '?';
      }
    }
    if (arr(npc.quests).length && !available) return '!';
    return '';
  };
  Game.prototype.renderNpcMenu = function () {
    var npc = this.panelData.npc;
    if (!npc) { this.closePanel(); return; }
    var self = this;
    var body = this.panelShell(str(npc.icon, '🧑') + ' ' + str(npc.name, 'NPC') +
      (npc.title ? ' · ' + npc.title : ''), 520);
    var greeting = el('div', 'rpg-npc-greeting',
      '「' + str(npc.greeting || npc.desc, '你好,冒險者。') + '」');
    setStyle(greeting, {
      fontSize: '14px', lineHeight: '1.65', background: 'rgba(255,255,255,.06)',
      borderRadius: '11px', padding: '11px 13px', marginBottom: '13px'
    });
    body.appendChild(greeting);
    var marker = this.npcQuestMarker(npc);
    var options = [];
    options.push(['💬 交談' + (marker === '!' ? ' (有新任務!)' : marker === '?' ? ' (可回報任務)' : ''),
      function () { self.startDialogue(npc); }]);
    if (npc.shopId || npc.shop || npc.role === 'merchant' || npc.role === 'blacksmith') {
      options.push(['🛒 商店', function () {
        self.openShop(npc.shopId || npc.shop || npc.id, npc);
      }]);
    }
    if (npc.role === 'trainer' || npc.train) {
      options.push(['🎯 訓練技能', function () {
        self.panelData = { npc: npc };
        self.openPanel('train');
      }]);
    }
    if (npc.role === 'innkeeper' || npc.inn || npc.rest) {
      var cost = int(npc.restCost, 20);
      options.push(['🛏️ 休息回復 (' + cost + ' 金幣)', function () { self.restAtInn(npc, cost); }]);
    }
    if (npc.companionId || npc.recruitable) {
      options.push(['👥 招募同行', function () {
        var comp = companionList().filter(function (c) {
          return c.id === (npc.companionId || npc.id);
        })[0] || { id: npc.companionId || npc.id, name: npc.name, classId: npc.classId };
        if (self.recruitCompanion(comp)) self.closePanel();
      }]);
    }
    if (npc.role === 'healer' || npc.heal) {
      options.push(['💚 治療 (免費)', function () { self.healAtNpc(npc); }]);
    }
    options.push(['👋 離開', function () { self.closePanel(); }]);
    options.forEach(function (pair, i) {
      body.appendChild(self.bigButton(pair[0], pair[1], i === 0));
    });
  };
  Game.prototype.restAtInn = function (npc, cost) {
    var char = this.state.char;
    if (charGold(char) < cost) {
      this.toast('⚠️ 金幣不足,住宿需要 ' + cost + ' 金幣', 'warn');
      return;
    }
    char.gold = charGold(char) - cost;
    this.state.stats.goldSpent += cost;
    var d = derived(char);
    char.hp = char.maxHp || d.maxHp;
    char.mp = char.maxMp || d.maxMp;
    if (Array.isArray(char.statuses)) char.statuses = [];
    this.partyMembers().forEach(function (m) {
      var md = derived(m);
      m.hp = m.maxHp || md.maxHp;
      m.mp = m.maxMp || md.maxMp;
    });
    // 時間推進到隔天清晨
    var clock = obj(this.state.world).clock;
    if (clock) {
      call(RPG.advanceClock, null, clock, 8 * 60);
      if (!RPG.advanceClock) {
        clock.day = int(clock.day, 1) + 1;
        clock.hour = 7;
        clock.minute = 0;
      }
    }
    this.closePanel();
    this.showBanner('🌅 新的一天', '你在旅店好好睡了一覺,狀態全滿。');
    this.toast('🛏️ 休息完成,生命與魔力全滿', 'success');
    this.sfx('rest');
    this.updateHud();
    this.autosave();
  };
  Game.prototype.healAtNpc = function (npc) {
    var char = this.state.char;
    var d = derived(char);
    char.hp = char.maxHp || d.maxHp;
    if (Array.isArray(char.statuses)) {
      char.statuses = char.statuses.filter(function (st) {
        var id = isObj(st) ? st.id : st;
        return ['poison', 'burn', 'bleed', 'curse'].indexOf(id) < 0;
      });
    }
    this.emitParticles(this.state.player.x, this.state.player.y, 'heal', 18);
    this.toast('💚 ' + str(npc.name, '治療師') + ' 為你治療了傷勢', 'success');
    this.sfx('heal');
    this.closePanel();
    this.updateHud();
  };
  Game.prototype.renderTrain = function () {
    var npc = this.panelData.npc || {};
    var body = this.panelShell('🎯 技能訓練 — ' + str(npc.name, '訓練師'), 640);
    var self = this;
    var intro = el('div', '', '可用技能點:' + skillPoints(this.state.char) +
      '。升級可獲得更多技能點,也可在此學習本職業技能。');
    setStyle(intro, { fontSize: '13px', opacity: '0.9', marginBottom: '12px' });
    body.appendChild(intro);
    var tree = this.skillTreeNodes();
    if (!tree.length) {
      body.appendChild(el('div', '', '目前沒有可訓練的技能。'));
      return;
    }
    var grid = el('div', 'rpg-grid');
    setStyle(grid, {
      display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(170px,1fr))',
      gap: '9px'
    });
    tree.forEach(function (node) { grid.appendChild(self.skillNodeEl(node)); });
    body.appendChild(grid);
    var back = btn('', '← 返回', function () { self.openNpcMenu(npc); });
    setStyle(back, { marginTop: '12px' });
    body.appendChild(back);
  };
  Game.prototype.startDialogue = function (npc) {
    this.closePanel();
    var dialogueId = npc.dialogueId || npc.dialogue || npc.id;
    var state = call(RPG.createDialogue, null, dialogueId, {
      char: this.state.char, questLog: this.state.questLog, npc: npc
    });
    if (!isObj(state)) {
      state = {
        npcId: npc.id,
        node: {
          speaker: npc.name,
          text: str(npc.greeting || npc.desc, '你好,冒險者。有什麼需要幫忙的嗎?'),
          choices: this.fallbackDialogueChoices(npc)
        }
      };
    }
    this.dialogue = { npc: npc, state: state };
    this.updateQuestEvent({ type: 'talk', npcId: npc.id });
    this.renderDialogue();
    this.sfx('ui-open');
  };
  Game.prototype.fallbackDialogueChoices = function (npc) {
    var choices = [];
    var marker = this.npcQuestMarker(npc);
    if (marker === '?') choices.push({ id: 'turnin', text: '我完成了你委託的任務。', action: 'turnIn' });
    if (marker === '!') choices.push({ id: 'accept', text: '聽說你有事需要幫忙?', action: 'acceptQuest' });
    if (npc.shopId || npc.role === 'merchant') choices.push({ id: 'shop', text: '讓我看看你的貨品。', action: 'shop' });
    if (npc.role === 'innkeeper' || npc.inn) choices.push({ id: 'rest', text: '我想休息一晚。', action: 'rest' });
    choices.push({ id: 'rumor', text: '最近有什麼傳聞嗎?', action: 'rumor' });
    choices.push({ id: 'bye', text: '再見。', action: 'end' });
    return choices;
  };
  Game.prototype.dialogueNode = function () {
    var state = obj(obj(this.dialogue).state);
    return obj(state.node || state.current || state);
  };
  Game.prototype.renderDialogue = function () {
    if (!this.dialogue) return;
    var npc = this.dialogue.npc;
    var node = this.dialogueNode();
    var choices = call(RPG.dialogueChoices, null, this.dialogue.state) ||
      arr(node.choices);
    clearNode(this.dialogueLayer);
    this.dialogueLayer.style.display = 'block';
    var box = el('div', 'rpg-dialogue');
    setStyle(box, {
      margin: '0 auto 14px', width: 'min(760px,94%)', pointerEvents: 'auto',
      background: 'rgba(13,18,29,.97)', border: '1px solid rgba(255,213,79,.55)',
      borderRadius: '15px', padding: '15px 18px',
      boxShadow: '0 16px 50px rgba(0,0,0,.7)'
    });
    var head = el('div', '');
    setStyle(head, { display: 'flex', gap: '11px', alignItems: 'center', marginBottom: '7px' });
    var avatar = el('div', '', str(npc.icon, '🧑'));
    setStyle(avatar, { fontSize: '36px' });
    var who = el('div', '');
    var name = el('div', '', str(node.speaker, npc.name));
    setStyle(name, { fontWeight: '900', fontSize: '16px', color: '#ffd54f' });
    var title = el('div', '', str(npc.title, ''));
    setStyle(title, { fontSize: '12px', opacity: '0.75' });
    who.appendChild(name);
    who.appendChild(title);
    head.appendChild(avatar);
    head.appendChild(who);
    box.appendChild(head);
    var text = el('div', 'rpg-dialogue-text', str(node.text, '……'));
    setStyle(text, { fontSize: '15px', lineHeight: '1.75', minHeight: '52px' });
    box.appendChild(text);
    var choiceBox = el('div', 'rpg-dialogue-choices');
    setStyle(choiceBox, { display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '11px' });
    var self = this;
    if (!choices.length) choices = [{ id: 'end', text: '(結束對話)', action: 'end' }];
    choices.forEach(function (choice, i) {
      var label = str(obj(choice).text || obj(choice).label, '選項 ' + (i + 1));
      var b = btn('rpg-dialogue-choice', (i + 1) + '. ' + label, function () {
        self.chooseDialogueUi(choice, i);
      });
      setStyle(b, { textAlign: 'left', padding: '9px 13px', fontSize: '14px' });
      choiceBox.appendChild(b);
    });
    box.appendChild(choiceBox);
    this.dialogueLayer.appendChild(box);
  };
  Game.prototype.chooseDialogueUi = function (choice, index) {
    if (this._dialogueInterceptor && this._dialogueInterceptor(choice)) return;
    var npc = this.dialogue.npc;
    var action = obj(choice).action;
    // 先套用對話動作 (接/交任務、給物品等)
    var applied = call(RPG.applyDialogueAction, null, this.dialogue.state, choice, {
      char: this.state.char, questLog: this.state.questLog, game: this.state
    });
    this.handleDialogueActionResult(applied, npc);
    var next = call(RPG.chooseDialogue, null, this.dialogue.state,
      obj(choice).id != null ? obj(choice).id : index);
    if (isObj(next)) {
      this.dialogue.state = next;
      if (next.ended || next.done || !this.dialogueNode().text) {
        this.hideDialogue();
        return;
      }
      this.renderDialogue();
      return;
    }
    // 後備對話流程
    if (action === 'end' || obj(choice).id === 'bye') {
      this.hideDialogue();
      return;
    }
    if (action === 'shop') {
      this.hideDialogue();
      this.openShop(npc.shopId || npc.shop || npc.id, npc);
      return;
    }
    if (action === 'rest') {
      this.hideDialogue();
      this.restAtInn(npc, int(npc.restCost, 20));
      return;
    }
    if (action === 'acceptQuest') {
      this.offerNpcQuests(npc);
      return;
    }
    if (action === 'turnIn') {
      this.turnInNpcQuests(npc);
      return;
    }
    if (action === 'rumor') {
      var rumors = [
        '聽說霧林深處的哥布林最近越來越猖狂了。',
        '鐘乳洞窟裡有巨魔守著寶藏,但沒人活著回來過。',
        '夜晚的野外比白天危險得多,記得帶藥水。',
        '鐵匠的強化手藝一流,只要你付得起材料費。',
        '傳說噶瑪蘭大陸的盡頭有一座漂浮的島嶼…'
      ];
      this.dialogue.state.node = {
        speaker: npc.name,
        text: rngPick(this.rng, rumors),
        choices: this.fallbackDialogueChoices(npc)
      };
      this.renderDialogue();
      return;
    }
    this.hideDialogue();
  };
  Game.prototype.handleDialogueActionResult = function (result, npc) {
    if (!isObj(result)) return;
    var self = this;
    if (result.questAccepted) this.acceptQuestUi(result.questAccepted);
    if (result.questTurnedIn) this.turnInQuestUi(result.questTurnedIn, npc);
    arr(result.items).forEach(function (item) { self.addItemUi(item); });
    if (isNum(result.gold) && result.gold !== 0) {
      this.state.char.gold = Math.max(0, charGold(this.state.char) + result.gold);
      this.toast((result.gold > 0 ? '獲得 ' : '支付 ') + Math.abs(result.gold) + ' 金幣',
        result.gold > 0 ? 'loot' : 'info');
    }
    if (result.openShop) {
      this.hideDialogue();
      this.openShop(result.openShop === true ? (npc.shopId || npc.id) : result.openShop, npc);
    }
    if (result.message) this.toast(String(result.message), 'quest');
    this.updateHud();
  };
  Game.prototype.offerNpcQuests = function (npc) {
    var available = call(RPG.availableQuests, null, this.state.questLog, this.state.char);
    var offered = [];
    if (Array.isArray(available)) {
      offered = available.filter(function (q) {
        var def = questDef(isObj(q) ? (q.id || q.questId) : q) || {};
        return (def.giver || def.npcId || def.giverId) === npc.id;
      }).map(function (q) { return isObj(q) ? (q.id || q.questId) : q; });
    }
    if (!offered.length) offered = arr(npc.quests).slice();
    if (!offered.length) {
      this.dialogue.state.node = {
        speaker: npc.name,
        text: '目前沒有需要你幫忙的事,謝謝你的好意。',
        choices: this.fallbackDialogueChoices(npc)
      };
      this.renderDialogue();
      return;
    }
    var questId = offered[0];
    var def = questDef(questId) || {};
    var self = this;
    this.dialogue.state.node = {
      speaker: npc.name,
      text: '「' + questName(questId) + '」— ' + str(def.desc || def.description, '可以拜託你嗎?') +
        (this.questRewardText(def) ? '\n獎勵:' + this.questRewardText(def) : ''),
      choices: [
        { id: 'yes', text: '交給我吧!', action: 'accept:' + questId },
        { id: 'no', text: '我再考慮一下。', action: 'end' }
      ]
    };
    // 攔截 accept: 動作
    var original = this.chooseDialogueUi.bind(this);
    this._dialogueInterceptor = function (choice) {
      var action = obj(choice).action || '';
      if (action.indexOf('accept:') === 0) {
        self.acceptQuestUi(action.slice(7));
        self.hideDialogue();
        return true;
      }
      return false;
    };
    this.renderDialogue();
    void original;
  };
  Game.prototype.turnInNpcQuests = function (npc) {
    var self = this;
    var ready = this.activeQuests().filter(function (q) {
      var def = questDef(q.id) || {};
      var turnIn = def.turnIn || def.giver || def.npcId || def.giverId;
      var status = call(RPG.questStatus, null, self.state.questLog, q.id);
      return turnIn === npc.id &&
        (status === 'ready' || status === 'complete' || q.ready);
    });
    if (!ready.length) {
      this.dialogue.state.node = {
        speaker: npc.name,
        text: '你還沒完成委託呢,加油!',
        choices: this.fallbackDialogueChoices(npc)
      };
      this.renderDialogue();
      return;
    }
    ready.forEach(function (q) { self.turnInQuestUi(q.id, npc); });
    this.dialogue.state.node = {
      speaker: npc.name,
      text: '太感謝你了!這是約好的報酬。',
      choices: [{ id: 'bye', text: '不客氣,再見。', action: 'end' }]
    };
    this.renderDialogue();
  };
  Game.prototype.turnInQuestUi = function (questId, npc) {
    var result = call(RPG.turnInQuest, null, this.state.questLog, questId, this.state.char);
    var def = questDef(questId) || {};
    if (result === null) {
      // 後備結算
      var log = obj(this.state.questLog);
      if (isObj(log.active)) delete log.active[questId];
      if (!isObj(log.completed)) log.completed = {};
      log.completed[questId] = Date.now();
      var rewards = obj(def.rewards || def.reward);
      var xp = int(rewards.xp != null ? rewards.xp : def.xp, 50);
      var gold = int(rewards.gold != null ? rewards.gold : def.gold, 30);
      this.gainXpUi(xp);
      this.state.char.gold = charGold(this.state.char) + gold;
      this.state.stats.goldEarned += gold;
      result = { xp: xp, gold: gold };
    }
    if (result === false || (isObj(result) && result.ok === false)) {
      this.toast('⚠️ 任務回報失敗', 'warn');
      return false;
    }
    this.state.stats.questsDone++;
    if (this.state.trackedQuestId === questId) this.state.trackedQuestId = null;
    var parts = [];
    if (isObj(result) && isNum(result.xp)) parts.push(result.xp + ' 經驗');
    if (isObj(result) && isNum(result.gold)) parts.push(result.gold + ' 金幣');
    this.toast('✔ 完成任務「' + questName(questId) + '」' +
      (parts.length ? '(' + parts.join('、') + ')' : ''), 'quest');
    this.sfx('quest-complete');
    this.checkAchievementsUi();
    this.updateHud();
    return true;
  };
  Game.prototype.hideDialogue = function () {
    this.dialogue = null;
    this._dialogueInterceptor = null;
    this.dialogueLayer.style.display = 'none';
    clearNode(this.dialogueLayer);
    if (this.root) this.root.focus();
  };

  // ---------- 區域 / 地城載入 ----------
  Game.prototype.enterZone = function (zoneId, spawn, opts) {
    opts = obj(opts);
    var zone = zoneById(zoneId) || zoneList()[0];
    if (!zone) zone = { id: zoneId, name: zoneId };
    this.state.zoneId = zone.id;
    this.state.stats.zonesVisited[zone.id] = true;
    var seed = hashSeed(this.state.seed + ':' + zone.id);
    var map = call(RPG.generateZoneMap, null, zone.id, seed);
    this.loadMapData(map, zone, seed);
    var spawnPoint = spawn || this.mapSpawnPoint(zone);
    this.state.player.x = spawnPoint.x;
    this.state.player.y = spawnPoint.y;
    this.clickTarget = null;
    this.target = null;
    this.bossRef = null;
    this.battle = null;
    this.placeNpcs(zone);
    this.placePois(zone);
    this.placeSpawners(zone);
    this.syncCompanionEntities();
    this.companions.forEach(function (c, i) {
      c.x = spawnPoint.x + (i + 1) * 0.8;
      c.y = spawnPoint.y + 0.8;
    });
    this.drops = [];
    this.startMusicForZone();
    if (!opts.silent) {
      this.showBanner(str(zone.name, zone.id), str(zone.desc || zone.description, ''));
    }
    this.updateQuestEvent({ type: 'reach', zoneId: zone.id });
    this.updateHud();
    if (this.win && this.win.setTitle) {
      call(this.win.setTitle.bind(this.win), null, 'WhiskyBoss RPG — ' + zoneName(zone.id));
    }
  };
  Game.prototype.loadMapData = function (map, zone, seed) {
    this.map = isObj(map) ? map : null;
    this.obstacles = {};
    var tiles = this.map && (this.map.tiles || this.map.grid || this.map.cells);
    if (Array.isArray(tiles) && tiles.length) {
      this.mapH = tiles.length;
      this.mapW = Array.isArray(tiles[0]) ? tiles[0].length : String(tiles[0]).length;
      for (var y = 0; y < this.mapH; y++) {
        var row = tiles[y];
        for (var x = 0; x < this.mapW; x++) {
          var cell = Array.isArray(row) ? row[x] : row[x];
          if (this.isSolidCell(cell)) this.obstacles[x + ',' + y] = true;
        }
      }
    } else {
      // 後備程序化地圖:邊界牆 + 隨機障礙,中央與出生點淨空
      this.mapW = 48;
      this.mapH = 36;
      var rng = makeRng(seed);
      var density = isTownZone(zone) ? 0.03 : 0.07;
      for (var yy = 0; yy < this.mapH; yy++) {
        for (var xx = 0; xx < this.mapW; xx++) {
          var border = xx === 0 || yy === 0 || xx === this.mapW - 1 || yy === this.mapH - 1;
          var centerClear = Math.abs(xx - 24) < 4 && Math.abs(yy - 18) < 4;
          if (border || (!centerClear && rngChance(rng, density))) {
            this.obstacles[xx + ',' + yy] = true;
          }
        }
      }
      this.map = {
        width: this.mapW, height: this.mapH, zoneId: zone.id,
        fallback: true, obstacles: this.obstacles
      };
    }
    // 明確障礙清單 (物件陣列形式)
    var obstacleList = this.map && arr(this.map.obstacles);
    obstacleList.forEach(function (o) {
      if (isObj(o) && isNum(o.x) && isNum(o.y)) {
        this.obstacles[Math.floor(o.x) + ',' + Math.floor(o.y)] = true;
      }
    }, this);
  };
  Game.prototype.isSolidCell = function (cell) {
    if (cell == null) return false;
    if (typeof cell === 'number') return cell === 1 || cell === 2 || cell === 9;
    if (typeof cell === 'string') return '#TW~^'.indexOf(cell) >= 0;
    if (isObj(cell)) return !!(cell.solid || cell.blocked || cell.wall);
    return false;
  };
  Game.prototype.isWalkable = function (x, y) {
    var tx = Math.floor(x), ty = Math.floor(y);
    if (tx < 0 || ty < 0 || tx >= this.mapW || ty >= this.mapH) return false;
    return !this.obstacles[tx + ',' + ty];
  };
  Game.prototype.findWalkableNear = function (x, y, radius) {
    radius = radius || 6;
    if (this.isWalkable(x, y)) return { x: x, y: y };
    for (var r = 1; r <= radius; r++) {
      for (var dy = -r; dy <= r; dy++) {
        for (var dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          var nx = Math.floor(x) + dx + 0.5;
          var ny = Math.floor(y) + dy + 0.5;
          if (this.isWalkable(nx, ny)) return { x: nx, y: ny };
        }
      }
    }
    return { x: this.mapW / 2, y: this.mapH / 2 };
  };
  Game.prototype.mapSpawnPoint = function (zone) {
    var map = obj(this.map);
    var spawn = map.spawn || map.entry || map.playerStart;
    if (isObj(spawn) && isNum(spawn.x) && isNum(spawn.y)) {
      return this.findWalkableNear(spawn.x, spawn.y);
    }
    if (isNum(zone.spawnX) && isNum(zone.spawnY)) {
      return this.findWalkableNear(zone.spawnX, zone.spawnY);
    }
    return this.findWalkableNear(this.mapW / 2, this.mapH / 2);
  };
  Game.prototype.placeNpcs = function (zone) {
    this.npcs = [];
    var self = this;
    var defs = [];
    var table = RPG.NPCS;
    var all = [];
    if (Array.isArray(table)) all = table;
    else if (isObj(table)) {
      all = keys(table).map(function (id) {
        return Object.assign({ id: id }, obj(table[id]));
      });
    }
    defs = all.filter(function (npc) {
      return !npc.zoneId || npc.zoneId === zone.id || npc.zone === zone.id;
    });
    if (!defs.length && isTownZone(zone)) {
      defs = [
        { id: 'elder', name: '村長阿蘭', icon: '👵', title: '噶瑪蘭鎮村長', role: 'quest',
          greeting: '年輕人,鎮外最近不太平,你願意幫忙嗎?', quests: [] },
        { id: 'merchant', name: '商人阿哲', icon: '🧔', title: '雜貨商', role: 'merchant',
          shopId: 'general', greeting: '歡迎光臨!藥水、裝備應有盡有。' },
        { id: 'smith', name: '鐵匠大熊', icon: '👨‍🏭', title: '鐵匠', role: 'blacksmith',
          shopId: 'smithy', greeting: '要修理還是強化?包在我身上。' },
        { id: 'innkeeper', name: '旅店老闆娘小芬', icon: '👩', title: '旅店主人', role: 'innkeeper',
          inn: true, restCost: 20, greeting: '累了吧?住一晚只要 20 金幣喔。' },
        { id: 'trainer', name: '教官雷恩', icon: '🥷', title: '技能教官', role: 'trainer',
          train: true, greeting: '想變強嗎?我可以教你幾招。' },
        { id: 'healer', name: '祭司希雅', icon: '🧝‍♀️', title: '治療師', role: 'healer',
          heal: true, greeting: '願聖光撫平你的傷痛。' }
      ];
    }
    var center = this.mapSpawnPoint(zone);
    defs.slice(0, 14).forEach(function (def, i) {
      var angle = (i / Math.max(1, defs.length)) * Math.PI * 2;
      var radius = 3 + (i % 3) * 2.2;
      var px = isNum(def.x) ? def.x : center.x + Math.cos(angle) * radius;
      var py = isNum(def.y) ? def.y : center.y + Math.sin(angle) * radius * 0.75;
      var spot = self.findWalkableNear(px, py);
      self.npcs.push(Object.assign({}, def, {
        x: spot.x, y: spot.y, homeX: spot.x, homeY: spot.y,
        facing: Math.PI / 2, wanderT: rngRange(self.rng, 2, 6)
      }));
    });
  };
  Game.prototype.placePois = function (zone) {
    this.pois = [];
    var map = obj(this.map);
    var self = this;
    arr(map.pois || map.pointsOfInterest).forEach(function (poi) {
      if (!isObj(poi) || !isNum(poi.x)) return;
      self.pois.push(Object.assign({ kind: poi.kind || poi.type || 'poi' }, poi));
    });
    arr(map.exits).forEach(function (exit) {
      if (!isObj(exit)) return;
      self.pois.push({
        kind: 'exit', x: exit.x, y: exit.y,
        zoneId: exit.zoneId || exit.to || exit.target,
        name: exit.name || ('前往 ' + zoneName(exit.zoneId || exit.to))
      });
    });
    // 區域出口 (zone 定義)
    arr(zone.exits || zone.links).forEach(function (exit, i) {
      var targetId = isObj(exit) ? (exit.zoneId || exit.to || exit.id) : exit;
      if (!targetId || targetId === zone.id) return;
      if (self.pois.some(function (p) { return p.kind === 'exit' && p.zoneId === targetId; })) return;
      var spots = [
        { x: this.mapW - 2.5, y: this.mapH / 2 }, { x: 1.5, y: this.mapH / 2 },
        { x: this.mapW / 2, y: 1.5 }, { x: this.mapW / 2, y: this.mapH - 2.5 }
      ];
      var spot = this.findWalkableNear(spots[i % spots.length].x, spots[i % spots.length].y);
      self.pois.push({
        kind: 'exit', x: spot.x, y: spot.y, zoneId: targetId,
        name: '前往 ' + zoneName(targetId)
      });
    }, this);
    // 地城入口
    if (zone.type === 'dungeon' || zone.dungeon) {
      var center = this.mapSpawnPoint(zone);
      var spot2 = this.findWalkableNear(center.x + 5, center.y);
      this.pois.push({
        kind: 'dungeon', x: spot2.x, y: spot2.y,
        name: '進入 ' + str(zone.name, '地城'),
        theme: zone.theme || 'cave', floors: zone.floors || 3,
        level: zone.level || charLevel(this.state.char)
      });
    }
    // 採集點 (野外)
    if (!isTownZone(zone)) {
      for (var i = 0; i < 5; i++) {
        var gx = rngRange(this.rng, 3, this.mapW - 3);
        var gy = rngRange(this.rng, 3, this.mapH - 3);
        var gSpot = this.findWalkableNear(gx, gy);
        this.pois.push({
          kind: 'gather', x: gSpot.x, y: gSpot.y,
          name: rngPick(this.rng, ['藥草叢', '礦脈', '野果樹', '蘑菇圈']),
          icon: rngPick(this.rng, ['🌿', '⛏️', '🍎', '🍄']),
          cooldown: 0
        });
      }
      // 寶箱
      var chestSpot = this.findWalkableNear(
        rngRange(this.rng, 4, this.mapW - 4), rngRange(this.rng, 4, this.mapH - 4));
      this.pois.push({
        kind: 'chest', x: chestSpot.x, y: chestSpot.y,
        name: '寶箱', opened: false, level: zone.level || 1
      });
    }
  };
  Game.prototype.placeSpawners = function (zone) {
    this.spawners = [];
    this.enemies = [];
    if (isTownZone(zone)) return;
    var table = arr(zone.enemies || zone.enemyTable || zone.spawns);
    var enemyIds = table.map(function (entry) {
      return isObj(entry) ? (entry.id || entry.enemyId) : entry;
    }).filter(Boolean);
    if (!enemyIds.length) {
      var all = RPG.ENEMIES;
      if (isObj(all)) enemyIds = keys(all).slice(0, 8);
      else if (Array.isArray(all)) enemyIds = all.slice(0, 8).map(function (e) { return e.id; });
    }
    if (!enemyIds.length) enemyIds = ['slime', 'wolf', 'goblin'];
    var baseLevel = int(zone.level, Math.max(1, charLevel(this.state.char)));
    var count = clamp(6 + Math.floor(baseLevel / 2), 6, 14);
    for (var i = 0; i < count; i++) {
      var x = rngRange(this.rng, 3, this.mapW - 3);
      var y = rngRange(this.rng, 3, this.mapH - 3);
      var spot = this.findWalkableNear(x, y);
      // 避免生在玩家臉上
      if (dist(spot.x, spot.y, this.state.player.x, this.state.player.y) < 6) {
        spot = this.findWalkableNear(this.mapW - spot.x, this.mapH - spot.y);
      }
      var spawner = {
        x: spot.x, y: spot.y,
        enemyId: rngPick(this.rng, enemyIds),
        level: Math.max(1, baseLevel + rngInt(this.rng, -1, 2)),
        elite: rngChance(this.rng, 0.08),
        timer: 0, alive: null
      };
      this.spawners.push(spawner);
      this.spawnFromSpawner(spawner);
    }
    // 區域首領 (若定義)
    if (zone.bossId || zone.boss) {
      var bossId = zone.bossId || zone.boss;
      var bossSpot = this.findWalkableNear(this.mapW - 6, 6);
      var boss = this.createEnemyEntity(bossId, {
        level: baseLevel + 2, x: bossSpot.x, y: bossSpot.y, boss: true
      });
      if (boss) this.enemies.push(boss);
    }
  };
  Game.prototype.spawnFromSpawner = function (spawner) {
    var enemy = this.createEnemyEntity(spawner.enemyId, {
      level: spawner.level, x: spawner.x, y: spawner.y, elite: spawner.elite
    });
    if (enemy) {
      enemy.spawner = spawner;
      spawner.alive = enemy;
      this.enemies.push(enemy);
    }
    return enemy;
  };
  Game.prototype.createEnemyEntity = function (enemyId, opts) {
    opts = obj(opts);
    var spawned = call(RPG.spawnEnemy, null, enemyId, {
      level: opts.level, rng: this.rng, elite: !!opts.elite,
      x: opts.x, y: opts.y
    });
    var def = enemyDef(enemyId) || {};
    var level = int(opts.level, int(def.level, 1));
    var entity;
    if (isObj(spawned)) {
      entity = spawned;
    } else {
      var baseHp = int(def.hp, 45 + level * 16);
      entity = {
        id: enemyId, defId: enemyId,
        name: str(def.name, enemyId),
        level: level,
        hp: baseHp, maxHp: baseHp,
        atk: int(def.atk, 6 + level * 2),
        def: int(def.def, 2 + level),
        xp: int(def.xp, 18 + level * 9),
        gold: int(def.gold, 6 + level * 4),
        icon: str(def.icon, '👾')
      };
    }
    entity.defId = entity.defId || enemyId;
    entity.id = entity.id || enemyId;
    entity.name = str(entity.name, str(def.name, enemyId));
    entity.icon = str(entity.icon, str(def.icon, opts.boss ? '👑' : '👾'));
    entity.level = int(entity.level, level);
    entity.maxHp = isNum(entity.maxHp) ? entity.maxHp
      : (isNum(entity.hp) ? entity.hp : 50);
    entity.hp = isNum(entity.hp) ? entity.hp : entity.maxHp;
    if (opts.elite) {
      entity.elite = true;
      entity.maxHp = Math.round(entity.maxHp * 2.4);
      entity.hp = entity.maxHp;
      if (!/菁英/.test(entity.name)) entity.name = '菁英' + entity.name;
    }
    entity.boss = !!(opts.boss || entity.boss || def.boss);
    entity.x = isNum(opts.x) ? opts.x : (isNum(entity.x) ? entity.x : 5);
    entity.y = isNum(opts.y) ? opts.y : (isNum(entity.y) ? entity.y : 5);
    entity.homeX = entity.x;
    entity.homeY = entity.y;
    entity.facing = rngRange(this.rng, 0, Math.PI * 2);
    entity.aggro = false;
    entity.attackCd = rngRange(this.rng, 0.2, 0.9);
    entity.wanderT = rngRange(this.rng, 1, 4);
    entity.wanderX = entity.x;
    entity.wanderY = entity.y;
    entity.statuses = arr(entity.statuses);
    entity.speed = isNum(entity.speed) ? entity.speed : rngRange(this.rng, 1.7, 2.5);
    entity.range = isNum(entity.range) ? entity.range : 1.5;
    return entity;
  };

  // ---------- 地城 ----------
  Game.prototype.enterDungeon = function (dungeonOpts, opts) {
    opts = obj(opts);
    var level = int(dungeonOpts.level, charLevel(this.state.char));
    var dungeon = {
      seed: isNum(dungeonOpts.seed) ? dungeonOpts.seed
        : hashSeed(this.state.seed + ':dungeon:' + Date.now()),
      floors: int(dungeonOpts.floors, 3),
      theme: str(dungeonOpts.theme, 'cave'),
      level: level,
      floor: int(dungeonOpts.floor, 1)
    };
    this.state.dungeon = dungeon;
    this.loadDungeonFloor(dungeon.floor, opts);
    this.showBanner('🏰 ' + zoneName(this.state.zoneId),
      '地城第 ' + dungeon.floor + ' / ' + dungeon.floors + ' 層 — 小心陷阱與首領!');
    this.sfx('portal');
    this.autosave();
  };
  Game.prototype.loadDungeonFloor = function (floor, opts) {
    opts = obj(opts);
    var dungeon = this.state.dungeon;
    dungeon.floor = floor;
    var data = call(RPG.generateDungeon, null, {
      seed: dungeon.seed + floor * 7919,
      floors: dungeon.floors, theme: dungeon.theme,
      level: dungeon.level + floor - 1, floor: floor
    });
    dungeon.data = isObj(data) ? data : null;
    var floorData = data;
    if (isObj(data) && Array.isArray(data.floors)) {
      floorData = data.floors[floor - 1] || data.floors[0] || data;
    }
    this.loadMapData(isObj(floorData) ? floorData : null,
      { id: this.state.zoneId, type: 'dungeon' }, dungeon.seed + floor);
    var entry = obj(floorData).entry || obj(floorData).spawn || obj(floorData).stairsUp;
    var spawn = isObj(entry) && isNum(entry.x)
      ? this.findWalkableNear(entry.x, entry.y)
      : this.findWalkableNear(3, 3);
    if (!opts.restoring) {
      this.state.player.x = spawn.x;
      this.state.player.y = spawn.y;
    }
    this.target = null;
    this.bossRef = null;
    this.battle = null;
    this.npcs = [];
    this.drops = [];
    this.pois = [];
    this.enemies = [];
    this.spawners = [];
    // 樓梯/出口
    var stairsDown = obj(floorData).stairsDown || obj(floorData).exit;
    var downSpot = isObj(stairsDown) && isNum(stairsDown.x)
      ? this.findWalkableNear(stairsDown.x, stairsDown.y)
      : this.findWalkableNear(this.mapW - 4, this.mapH - 4);
    if (floor < dungeon.floors) {
      this.pois.push({
        kind: 'stairs-down', x: downSpot.x, y: downSpot.y,
        name: '前往地城第 ' + (floor + 1) + ' 層'
      });
    }
    this.pois.push({
      kind: 'dungeon-exit', x: spawn.x, y: spawn.y,
      name: floor > 1 ? '回到上一層' : '離開地城'
    });
    // 寶箱與陷阱
    arr(obj(floorData).chests).forEach(function (chest) {
      if (!isObj(chest) || !isNum(chest.x)) return;
      this.pois.push({
        kind: 'chest', x: chest.x, y: chest.y, name: '寶箱',
        opened: !!chest.opened, level: dungeon.level + floor,
        chestData: chest
      });
    }, this);
    if (!arr(obj(floorData).chests).length) {
      for (var ci = 0; ci < 2; ci++) {
        var cSpot = this.findWalkableNear(
          rngRange(this.rng, 4, this.mapW - 4), rngRange(this.rng, 4, this.mapH - 4));
        this.pois.push({
          kind: 'chest', x: cSpot.x, y: cSpot.y, name: '寶箱',
          opened: false, level: dungeon.level + floor
        });
      }
    }
    this.traps = arr(obj(floorData).traps).map(function (trap) {
      return Object.assign({ triggered: false, detected: false }, trap);
    });
    if (!this.traps.length) {
      for (var ti = 0; ti < 4; ti++) {
        var tSpot = this.findWalkableNear(
          rngRange(this.rng, 4, this.mapW - 4), rngRange(this.rng, 4, this.mapH - 4));
        this.traps.push({
          x: tSpot.x, y: tSpot.y, type: rngPick(this.rng, ['spike', 'poison', 'fire']),
          damage: 12 + dungeon.level * 3, triggered: false, detected: false
        });
      }
    }
    // 敵人:最深層放首領
    var isBossFloor = floor >= dungeon.floors;
    var encounter = call(RPG.buildEncounter, null, {
      level: dungeon.level + floor - 1, rng: this.rng,
      count: isBossFloor ? 3 : 8, boss: isBossFloor
    });
    var enemyIds = [];
    if (Array.isArray(encounter)) {
      enemyIds = encounter.map(function (e) {
        return isObj(e) ? (e.defId || e.id) : e;
      }).filter(Boolean);
    }
    if (!enemyIds.length) {
      var all = RPG.ENEMIES;
      var pool = isObj(all) ? keys(all) : (Array.isArray(all)
        ? all.map(function (e) { return e.id; }) : ['skeleton', 'bat', 'goblin']);
      for (var ei = 0; ei < (isBossFloor ? 3 : 8); ei++) {
        enemyIds.push(rngPick(this.rng, pool));
      }
    }
    var self = this;
    enemyIds.forEach(function (id) {
      var spot = self.findWalkableNear(
        rngRange(self.rng, 6, self.mapW - 4), rngRange(self.rng, 4, self.mapH - 4));
      var enemy = self.createEnemyEntity(id, {
        level: dungeon.level + floor - 1 + rngInt(self.rng, 0, 1),
        x: spot.x, y: spot.y, elite: rngChance(self.rng, 0.1)
      });
      if (enemy) self.enemies.push(enemy);
    });
    if (isBossFloor) {
      var bossIds = isObj(RPG.BOSSES) ? keys(RPG.BOSSES)
        : (Array.isArray(RPG.BOSSES) ? RPG.BOSSES.map(function (b) { return b.id; }) : []);
      var bossId = bossIds.length ? rngPick(this.rng, bossIds) : 'dungeon_boss';
      var bossSpot = this.findWalkableNear(this.mapW - 6, this.mapH / 2);
      var boss = this.createEnemyEntity(bossId, {
        level: dungeon.level + floor + 1, x: bossSpot.x, y: bossSpot.y, boss: true
      });
      if (boss) {
        if (!bossIds.length) boss.name = '地城守護者';
        boss.maxHp = Math.round(boss.maxHp * 3);
        boss.hp = boss.maxHp;
        this.enemies.push(boss);
      }
    }
    // 戰爭迷霧
    this.explored = {};
    call(RPG.updateExplored, null, this.explored,
      this.state.player.x, this.state.player.y, 7);
    this.syncCompanionEntities();
    this.companions.forEach(function (c, i) {
      c.x = this.state.player.x + (i + 1) * 0.8;
      c.y = this.state.player.y + 0.8;
    }, this);
    this.startMusicForZone();
    this.updateHud();
  };
  Game.prototype.exitDungeon = function (cleared) {
    var dungeon = this.state.dungeon;
    this.state.dungeon = null;
    this.traps = [];
    if (cleared) {
      this.state.stats.dungeonsCleared++;
      this.showBanner('🏆 地城通關!', '你征服了這座地城,滿載而歸。');
      this.checkAchievementsUi();
    }
    this.enterZone(this.state.zoneId, null, { silent: !!cleared });
    this.autosave();
    void dungeon;
  };

  // ---------- 輸入 ----------
  Game.prototype.bindInput = function () {
    var self = this;
    this.on(this.root, 'keydown', function (ev) { self.onKeyDown(ev); });
    this.on(this.root, 'keyup', function (ev) { self.onKeyUp(ev); });
    this.on(this.canvas, 'mousedown', function (ev) { self.onMouseDown(ev); });
    this.on(this.canvas, 'mousemove', function (ev) { self.onMouseMove(ev); });
    this.on(this.canvas, 'mouseup', function () { self.mouse.down = false; });
    this.on(this.canvas, 'wheel', function (ev) {
      ev.preventDefault();
      self.zoom = clamp(self.zoom * (ev.deltaY < 0 ? 1.1 : 0.9), 0.6, 1.8);
    }, { passive: false });
    this.on(this.canvas, 'contextmenu', function (ev) { ev.preventDefault(); });
    this.on(this.panelLayer, 'mousedown', function (ev) {
      if (ev.target === self.panelLayer) self.closePanel();
    });
    if (typeof window !== 'undefined') {
      this.on(window, 'resize', function () { self.resizeCanvas(); });
      this.on(window, 'blur', function () { self.keysDown = {}; });
    }
    if (this.win && typeof this.win.onClose === 'function') {
      this.win.onClose(function () { self.destroy(); });
    }
    if (this.win && typeof this.win.onResize === 'function') {
      this.win.onResize(function () { self.resizeCanvas(); });
    }
    setTimeout(function () {
      if (!self.destroyed && self.root) self.root.focus();
    }, 60);
  };
  Game.prototype.isTypingTarget = function (ev) {
    var target = ev.target;
    if (!target) return false;
    var tag = String(target.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' ||
      target.isContentEditable;
  };
  Game.prototype.onKeyDown = function (ev) {
    if (this.destroyed) return;
    if (this.isTypingTarget(ev)) {
      if (ev.code === 'Escape') ev.target.blur();
      return;
    }
    var action = this.keybinds[ev.code];
    // 對話數字選項
    if (this.dialogue && /^Digit[1-9]$/.test(ev.code)) {
      var choices = this.dialogueLayer.querySelectorAll('.rpg-dialogue-choice');
      var idx = Number(ev.code.slice(5)) - 1;
      if (choices[idx]) {
        ev.preventDefault();
        choices[idx].click();
      }
      return;
    }
    if (ev.code === 'Tab' || ev.code === 'Space') ev.preventDefault();
    if (action) this.keysDown[action] = true;
    if (ev.repeat) return;
    if (this.state.screen !== 'game') {
      if (ev.code === 'Escape' && this.panel) this.closePanel();
      return;
    }
    if (this.dialogue) {
      if (ev.code === 'Escape') this.hideDialogue();
      return;
    }
    switch (action) {
      case 'attack': this.playerAttack(); break;
      case 'dodge': this.playerDodge(); break;
      case 'interact': this.tryInteract(); break;
      case 'target': this.cycleTarget(); break;
      case 'skill1': this.useHotbarSlot(0); break;
      case 'skill2': this.useHotbarSlot(1); break;
      case 'skill3': this.useHotbarSlot(2); break;
      case 'skill4': this.useHotbarSlot(3); break;
      case 'skill5': this.useHotbarSlot(4); break;
      case 'skill6': this.useHotbarSlot(5); break;
      case 'skill7': this.useHotbarSlot(6); break;
      case 'skill8': this.useHotbarSlot(7); break;
      case 'inventory': this.togglePanel('inventory'); break;
      case 'character': this.togglePanel('character'); break;
      case 'quests': this.togglePanel('quests'); break;
      case 'map': this.togglePanel('map'); break;
      case 'party': this.togglePanel('party'); break;
      case 'achievements': this.togglePanel('achievements'); break;
      case 'craft': this.togglePanel('craft'); break;
      case 'log':
        this.state.settings.showCombatLog = !this.state.settings.showCombatLog;
        this.updateHud();
        break;
      case 'save':
        ev.preventDefault();
        this.saveToSlotUi('1');
        break;
      case 'pause':
        if (this.panel) this.closePanel();
        else this.openPanel('pause');
        break;
      default: break;
    }
  };
  Game.prototype.onKeyUp = function (ev) {
    var action = this.keybinds[ev.code];
    if (action) this.keysDown[action] = false;
  };
  Game.prototype.canvasPos = function (ev) {
    var rect = this.canvas.getBoundingClientRect();
    return {
      x: ev.clientX - rect.left,
      y: ev.clientY - rect.top,
      w: rect.width, h: rect.height
    };
  };
  Game.prototype.screenToWorld = function (sx, sy) {
    var cam = this.cameraPos();
    var scale = TILE * this.zoom;
    return {
      x: cam.x + (sx - this.viewW / 2) / scale,
      y: cam.y + (sy - this.viewH / 2) / scale
    };
  };
  Game.prototype.worldToScreen = function (wx, wy) {
    var cam = this.cameraPos();
    var scale = TILE * this.zoom;
    return {
      x: this.viewW / 2 + (wx - cam.x) * scale,
      y: this.viewH / 2 + (wy - cam.y) * scale
    };
  };
  Game.prototype.cameraPos = function () {
    var p = this.state.player;
    if (this.camera && isNum(this.camera.x)) {
      return { x: this.camera.x, y: this.camera.y };
    }
    return { x: p.x, y: p.y };
  };
  Game.prototype.onMouseMove = function (ev) {
    var pos = this.canvasPos(ev);
    this.mouse.x = pos.x;
    this.mouse.y = pos.y;
    var world = this.screenToWorld(pos.x, pos.y);
    this.mouse.worldX = world.x;
    this.mouse.worldY = world.y;
  };
  Game.prototype.onMouseDown = function (ev) {
    if (this.root) this.root.focus();
    if (this.state.screen !== 'game' || this.panel || this.dialogue) return;
    var pos = this.canvasPos(ev);
    var world = this.screenToWorld(pos.x, pos.y);
    this.mouse.down = true;
    if (ev.button === 2) {
      // 右鍵:朝滑鼠方向閃避
      var p = this.state.player;
      var angle = angleTo(p.x, p.y, world.x, world.y);
      this.playerDodge(Math.cos(angle), Math.sin(angle));
      return;
    }
    if (ev.button !== 0) return;
    // 點敵人:鎖定並攻擊
    var enemy = this.enemyAt(world.x, world.y, 0.9);
    if (enemy) {
      this.target = enemy;
      this.clickTarget = null;
      var d = dist(this.state.player.x, this.state.player.y, enemy.x, enemy.y);
      if (d <= ATTACK_RANGE + 0.4) this.playerAttack();
      else this.clickTarget = { x: enemy.x, y: enemy.y, chase: enemy };
      this.updateTargetFrame();
      return;
    }
    // 點 NPC/互動點
    var npc = this.npcAt(world.x, world.y, 0.9);
    if (npc) {
      var nd = dist(this.state.player.x, this.state.player.y, npc.x, npc.y);
      if (nd <= INTERACT_RANGE) this.openNpcMenu(npc);
      else this.clickTarget = { x: npc.x, y: npc.y, interactNpc: npc };
      return;
    }
    var poi = this.poiAt(world.x, world.y, 0.9);
    if (poi) {
      var pd = dist(this.state.player.x, this.state.player.y, poi.x, poi.y);
      if (pd <= INTERACT_RANGE) this.interactPoi(poi);
      else this.clickTarget = { x: poi.x, y: poi.y, interactPoi: poi };
      return;
    }
    if (this.state.settings.clickToMove && this.isWalkable(world.x, world.y)) {
      this.clickTarget = { x: world.x, y: world.y };
      this.emitParticles(world.x, world.y, 'magic', 4);
    }
  };
  Game.prototype.enemyAt = function (x, y, radius) {
    var best = null;
    var bestDist = radius;
    this.enemies.forEach(function (enemy) {
      if (enemy.hp <= 0) return;
      var d = dist(x, y, enemy.x, enemy.y);
      if (d < bestDist) { bestDist = d; best = enemy; }
    });
    return best;
  };
  Game.prototype.npcAt = function (x, y, radius) {
    var best = null;
    var bestDist = radius;
    this.npcs.forEach(function (npc) {
      var d = dist(x, y, npc.x, npc.y);
      if (d < bestDist) { bestDist = d; best = npc; }
    });
    return best;
  };
  Game.prototype.poiAt = function (x, y, radius) {
    var best = null;
    var bestDist = radius;
    this.pois.forEach(function (poi) {
      var d = dist(x, y, poi.x, poi.y);
      if (d < bestDist) { bestDist = d; best = poi; }
    });
    return best;
  };
  Game.prototype.cycleTarget = function () {
    var p = this.state.player;
    var candidates = this.enemies.filter(function (e) {
      return e.hp > 0 && dist(p.x, p.y, e.x, e.y) < 14;
    }).sort(function (a, b) {
      return dist2(p.x, p.y, a.x, a.y) - dist2(p.x, p.y, b.x, b.y);
    });
    if (!candidates.length) {
      this.target = null;
      this.toast('附近沒有敵人', 'info');
      return;
    }
    var idx = candidates.indexOf(this.target);
    this.target = candidates[(idx + 1) % candidates.length];
    this.sfx('ui-click');
    this.updateTargetFrame();
  };

  // ---------- 觸控 ----------
  Game.prototype.buildTouchControls = function () {
    var self = this;
    var joyBase = el('div', 'rpg-touch-joy');
    setStyle(joyBase, {
      position: 'absolute', left: '22px', bottom: '22px', width: '118px',
      height: '118px', borderRadius: '50%', pointerEvents: 'auto',
      background: 'rgba(255,255,255,.08)', border: '2px solid rgba(255,255,255,.3)'
    });
    var joyKnob = el('div', 'rpg-touch-knob');
    setStyle(joyKnob, {
      position: 'absolute', left: '50%', top: '50%', width: '52px', height: '52px',
      borderRadius: '50%', background: 'rgba(255,213,79,.75)',
      transform: 'translate(-50%,-50%)'
    });
    joyBase.appendChild(joyKnob);
    this.touchLayer.appendChild(joyBase);
    this.joyKnob = joyKnob;
    function joyMove(ev) {
      var rect = joyBase.getBoundingClientRect();
      var cx = rect.left + rect.width / 2;
      var cy = rect.top + rect.height / 2;
      var dx = (ev.clientX - cx) / (rect.width / 2);
      var dy = (ev.clientY - cy) / (rect.height / 2);
      var len = Math.sqrt(dx * dx + dy * dy);
      if (len > 1) { dx /= len; dy /= len; }
      self.touch.joyX = dx;
      self.touch.joyY = dy;
      joyKnob.style.transform = 'translate(calc(-50% + ' + (dx * 34) +
        'px), calc(-50% + ' + (dy * 34) + 'px))';
    }
    function joyEnd() {
      self.touch.joyX = 0;
      self.touch.joyY = 0;
      self.touch.joyId = null;
      joyKnob.style.transform = 'translate(-50%,-50%)';
    }
    joyBase.addEventListener('touchstart', function (ev) {
      ev.preventDefault();
      self.touch.active = true;
      joyMove(ev.changedTouches[0]);
    }, { passive: false });
    joyBase.addEventListener('touchmove', function (ev) {
      ev.preventDefault();
      joyMove(ev.changedTouches[0]);
    }, { passive: false });
    joyBase.addEventListener('touchend', function (ev) {
      ev.preventDefault();
      joyEnd();
    }, { passive: false });

    var buttons = el('div', 'rpg-touch-buttons');
    setStyle(buttons, {
      position: 'absolute', right: '18px', bottom: '18px',
      display: 'grid', gridTemplateColumns: 'repeat(3,58px)', gap: '9px',
      pointerEvents: 'auto'
    });
    var defs = [
      ['⚔️', function () { self.playerAttack(); }],
      ['✦', function () { self.useHotbarSlot(0); }],
      ['💨', function () { self.playerDodge(); }],
      ['💬', function () { self.tryInteract(); }],
      ['🎯', function () { self.cycleTarget(); }],
      ['🎒', function () { self.togglePanel('inventory'); }]
    ];
    defs.forEach(function (def) {
      var b = el('button', 'rpg-touch-btn', def[0]);
      b.type = 'button';
      setStyle(b, {
        width: '58px', height: '58px', borderRadius: '50%', fontSize: '23px',
        background: 'rgba(16,22,34,.75)', color: '#fff',
        border: '2px solid rgba(255,255,255,.35)'
      });
      b.addEventListener('touchstart', function (ev) {
        ev.preventDefault();
        self.touch.active = true;
        def[1]();
      }, { passive: false });
      buttons.appendChild(b);
    });
    this.touchLayer.appendChild(buttons);
    this.on(this.root, 'touchstart', function () {
      self.touch.active = true;
      self.updateTouchVisibility();
    }, { passive: true });
  };
  Game.prototype.updateTouchVisibility = function () {
    var isTouch = this.touch.active ||
      (typeof window !== 'undefined' && 'ontouchstart' in window);
    this.touchLayer.style.display =
      (isTouch && this.state.screen === 'game' && !this.panel) ? 'block' : 'none';
  };

  // ---------- 手把 ----------
  Game.prototype.pollGamepad = function () {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) {
      return { x: 0, y: 0 };
    }
    var pads = navigator.getGamepads();
    var pad = null;
    for (var i = 0; i < pads.length; i++) {
      if (pads[i] && pads[i].connected) { pad = pads[i]; break; }
    }
    if (!pad) return { x: 0, y: 0 };
    var dead = 0.22;
    var x = Math.abs(pad.axes[0] || 0) > dead ? pad.axes[0] : 0;
    var y = Math.abs(pad.axes[1] || 0) > dead ? pad.axes[1] : 0;
    if (pad.buttons[14] && pad.buttons[14].pressed) x = -1;
    if (pad.buttons[15] && pad.buttons[15].pressed) x = 1;
    if (pad.buttons[12] && pad.buttons[12].pressed) y = -1;
    if (pad.buttons[13] && pad.buttons[13].pressed) y = 1;
    var self = this;
    var bindings = [
      [0, function () { self.playerAttack(); }],        // A
      [1, function () { self.playerDodge(); }],         // B
      [2, function () { self.tryInteract(); }],         // X
      [3, function () { self.cycleTarget(); }],         // Y
      [4, function () { self.useHotbarSlot(0); }],      // LB
      [5, function () { self.useHotbarSlot(1); }],      // RB
      [6, function () { self.useHotbarSlot(2); }],      // LT
      [7, function () { self.useHotbarSlot(3); }],      // RT
      [9, function () {                                  // Start
        if (self.panel) self.closePanel();
        else self.openPanel('pause');
      }]
    ];
    bindings.forEach(function (pair) {
      var pressed = !!(pad.buttons[pair[0]] && pad.buttons[pair[0]].pressed);
      if (pressed && !self.gamepadPrev[pair[0]] &&
          self.state.screen === 'game' && !self.panel && !self.dialogue) {
        pair[1]();
      }
      self.gamepadPrev[pair[0]] = pressed;
    });
    return { x: x, y: y };
  };

  // ---------- 主迴圈 ----------
  Game.prototype.startLoop = function () {
    var self = this;
    this.lastTs = nowMs();
    function frame(ts) {
      if (self.destroyed) return;
      var dt = Math.min(MAX_DT, Math.max(0, (ts - self.lastTs) / 1000));
      self.lastTs = ts;
      try {
        self.update(dt);
        self.render();
      } catch (err) {
        // 單幀錯誤不應讓遊戲整個停擺
        if (typeof console !== 'undefined' && console.error) console.error(err);
      }
      self.rafId = requestAnimationFrame(frame);
    }
    if (typeof requestAnimationFrame === 'function') {
      this.rafId = requestAnimationFrame(frame);
    }
  };
  Game.prototype.update = function (dt) {
    // Toast / 橫幅計時 (所有畫面)
    this.updateToasts(dt);
    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0.6) {
        this.banner.style.opacity = String(clamp01(this.bannerTimer / 0.6));
      }
      if (this.bannerTimer <= 0) this.banner.style.display = 'none';
    }
    if (this.state.screen !== 'game' || !this.state.char) return;
    var paused = !!this.panel || !!this.dialogue;
    this.paused = paused;
    if (paused) return;
    this.state.playTimeSec += dt;
    this.state.stats.playTimeSec = this.state.playTimeSec;
    var pad = this.pollGamepad();
    this.updatePlayer(dt, pad);
    this.updateCompanions(dt);
    this.updateEnemies(dt);
    this.updateNpcs(dt);
    this.updateDrops(dt);
    this.updateCombat(dt);
    this.updateCooldowns(dt);
    this.updateWorldClock(dt);
    this.updateSpawners(dt);
    this.updateTraps(dt);
    this.pois.forEach(function (poi) {
      if (poi.cooldown > 0) poi.cooldown -= dt;
    });
    this.updateFloaters(dt);
    if (this.particles && RPG.render && RPG.render.updateParticles) {
      call(RPG.render.updateParticles, null, this.particles, dt);
    }
    if (this.hurtFlash > 0) this.hurtFlash -= dt * 2.2;
    if (this.shake > 0) this.shake = Math.max(0, this.shake - dt * 3);
    // 自動存檔
    this.autosaveTimer += dt;
    if (this.autosaveTimer >= AUTOSAVE_INTERVAL) {
      this.autosaveTimer = 0;
      this.autosave();
    }
    // 成就定期檢查
    this.achievementTimer += dt;
    if (this.achievementTimer >= 5) {
      this.achievementTimer = 0;
      this.checkAchievementsUi();
    }
    this.updateInteractHint();
    this.updateHud();
  };
  Game.prototype.updateToasts = function (dt) {
    for (var i = this.toasts.length - 1; i >= 0; i--) {
      var toast = this.toasts[i];
      toast.t -= dt;
      if (toast.t <= 0.5) toast.node.style.opacity = String(clamp01(toast.t / 0.5));
      if (toast.t <= 0) {
        if (toast.node.parentNode) toast.node.parentNode.removeChild(toast.node);
        this.toasts.splice(i, 1);
      }
    }
  };
  Game.prototype.updateCooldowns = function (dt) {
    var self = this;
    keys(this.cooldowns).forEach(function (id) {
      self.cooldowns[id] = Math.max(0, self.cooldowns[id] - dt);
      if (self.cooldowns[id] === 0) delete self.cooldowns[id];
    });
    if (this.attackCd > 0) this.attackCd -= dt;
    if (this.dodgeCd > 0) this.dodgeCd -= dt;
    // 魔力/生命自然回復
    var char = this.state.char;
    var d = derived(char);
    var mpRegen = isNum(d.mpRegen) ? d.mpRegen : 1.6;
    var hpRegen = isNum(d.regen) ? d.regen : 0.4;
    if (isTownZone(zoneById(this.state.zoneId)) && !this.state.dungeon) {
      hpRegen *= 4;
      mpRegen *= 3;
    }
    char.mp = clamp(charMp(char) + mpRegen * dt, 0, char.maxMp || d.maxMp);
    if (charHp(char) > 0) {
      char.hp = clamp(charHp(char) + hpRegen * dt, 0, char.maxHp || d.maxHp);
    }
    // 狀態 tick
    var ticked = call(RPG.tickStatuses, null, char, dt);
    if (Array.isArray(ticked)) {
      var self2 = this;
      ticked.forEach(function (ev) { self2.handleStatusEvent(ev, char); });
    } else if (Array.isArray(char.statuses)) {
      char.statuses = char.statuses.filter(function (st) {
        if (isObj(st) && isNum(st.remaining)) {
          st.remaining -= dt;
          return st.remaining > 0;
        }
        return true;
      });
    }
  };
  Game.prototype.handleStatusEvent = function (ev, target) {
    if (!isObj(ev)) return;
    var p = this.state.player;
    if (isNum(ev.damage) && ev.damage > 0) {
      this.floater(p.x, p.y - 0.6, '-' + Math.round(ev.damage), '#aed581');
    }
    if (isNum(ev.heal) && ev.heal > 0) {
      this.floater(p.x, p.y - 0.6, '+' + Math.round(ev.heal), '#a5d6a7');
    }
    if (ev.expired) this.log(statusName(ev.expired) + ' 效果結束', 'info');
    void target;
  };
  Game.prototype.updateWorldClock = function (dt) {
    var world = obj(this.state.world);
    // 世界 tick (兄弟模組)
    call(RPG.tickWorld, null, this.state.world, dt);
    var clock = world.clock;
    if (clock && !RPG.tickWorld) {
      // 後備:遊戲內 1 秒 = 1 分鐘
      clock.minute = (isNum(clock.minute) ? clock.minute : 0) + dt;
      while (clock.minute >= 60) {
        clock.minute -= 60;
        clock.hour = (int(clock.hour, 8) + 1) % 24;
        if (clock.hour === 0) clock.day = int(clock.day, 1) + 1;
      }
    }
    if (clock && RPG.advanceClock && !RPG.tickWorld) {
      // 已用後備推進,避免重複
    }
    // 天氣變化
    this.weatherTimer += dt;
    if (this.weatherTimer >= 90) {
      this.weatherTimer = 0;
      var weather = call(RPG.rollWeather, null, this.state.zoneId, this.rng, clock);
      if (weather) {
        var prev = world.weather;
        world.weather = weather;
        var effects = call(RPG.weatherEffects, null, weather);
        if (weatherLabel(weather) !== weatherLabel(prev)) {
          this.toast('天氣變化:' + weatherLabel(weather) +
            (isObj(effects) && effects.desc ? '(' + effects.desc + ')' : ''), 'info');
        }
      }
    }
    // 隨機遭遇 (野外移動時小機率刷怪)
    if (!isTownZone(zoneById(this.state.zoneId)) && this.state.player.moving) {
      var encounter = call(RPG.rollEncounter, null, this.state.zoneId, this.rng, dt);
      if (encounter) this.spawnEncounter(encounter);
    }
  };
  Game.prototype.spawnEncounter = function (encounter) {
    var ids = [];
    if (Array.isArray(encounter)) {
      ids = encounter.map(function (e) { return isObj(e) ? (e.defId || e.id) : e; });
    } else if (isObj(encounter)) {
      ids = arr(encounter.enemies).map(function (e) {
        return isObj(e) ? (e.defId || e.id) : e;
      });
      if (!ids.length && encounter.id) ids = [encounter.id];
    }
    var p = this.state.player;
    var self = this;
    ids.filter(Boolean).slice(0, 4).forEach(function (id) {
      var angle = rngRange(self.rng, 0, Math.PI * 2);
      var spot = self.findWalkableNear(
        p.x + Math.cos(angle) * 6, p.y + Math.sin(angle) * 6);
      var enemy = self.createEnemyEntity(id, {
        level: charLevel(self.state.char), x: spot.x, y: spot.y
      });
      if (enemy) {
        enemy.aggro = true;
        self.enemies.push(enemy);
      }
    });
    if (ids.length) this.toast('⚔️ 遭遇敵人!', 'warn');
  };
  Game.prototype.updateSpawners = function (dt) {
    var self = this;
    this.spawners.forEach(function (spawner) {
      if (spawner.alive && spawner.alive.hp > 0) return;
      spawner.alive = null;
      spawner.timer += dt;
      if (spawner.timer >= RESPAWN_TIME) {
        spawner.timer = 0;
        // 玩家太近時延後重生
        if (dist(spawner.x, spawner.y, self.state.player.x, self.state.player.y) > 5) {
          self.spawnFromSpawner(spawner);
        }
      }
    });
    // 清理死亡敵人屍體 (戰鬥結算後移除)
    this.enemies = this.enemies.filter(function (e) {
      return e.hp > 0 || (e.deathT != null && e.deathT > 0);
    });
    this.enemies.forEach(function (e) {
      if (e.hp <= 0 && e.deathT != null) e.deathT -= dt;
    });
  };
  Game.prototype.updateTraps = function (dt) {
    if (!this.state.dungeon || !arr(this.traps).length) return;
    var p = this.state.player;
    // 偵測
    call(RPG.detectTraps, null, this.traps, p.x, p.y, this.state.char);
    var self = this;
    this.traps.forEach(function (trap) {
      if (trap.triggered || trap.disarmed) return;
      var d = dist(p.x, p.y, trap.x, trap.y);
      if (d < 2.2 && !trap.detected && rngChance(self.rng, dt * 0.8)) {
        trap.detected = true;
        self.toast('⚠️ 發現陷阱!靠近按 E 可嘗試解除', 'warn');
      }
      if (d < 0.55 && self.dodgeT <= 0) {
        trap.triggered = true;
        var result = call(RPG.triggerTrap, null, trap, self.state.char);
        var damage = isObj(result) && isNum(result.damage) ? result.damage
          : int(trap.damage, 15);
        self.damagePlayer(damage, '陷阱');
        self.emitParticles(trap.x, trap.y, 'fire', 16);
        self.sfx('trap');
      }
    });
  };
  Game.prototype.updateFloaters = function (dt) {
    for (var i = this.floaters.length - 1; i >= 0; i--) {
      var f = this.floaters[i];
      f.t += dt;
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      if (!f.particle) f.vy -= dt * 0.6;
      if (f.t >= f.life) this.floaters.splice(i, 1);
    }
  };

  // ---------- 玩家移動 ----------
  Game.prototype.moveEntity = function (entity, dx, dy, dt, speed) {
    var len = Math.sqrt(dx * dx + dy * dy);
    if (len < 0.001) return 0;
    dx /= len;
    dy /= len;
    var step = speed * dt;
    var moved = 0;
    // 分軸移動以便貼牆滑動
    var nx = entity.x + dx * step;
    if (this.isWalkable(nx, entity.y)) {
      moved += Math.abs(nx - entity.x);
      entity.x = nx;
    }
    var ny = entity.y + dy * step;
    if (this.isWalkable(entity.x, ny)) {
      moved += Math.abs(ny - entity.y);
      entity.y = ny;
    }
    entity.facing = Math.atan2(dy, dx);
    return moved;
  };
  Game.prototype.updatePlayer = function (dt, pad) {
    var p = this.state.player;
    var char = this.state.char;
    if (charHp(char) <= 0) return;
    var inputX = 0, inputY = 0;
    if (this.keysDown.left) inputX -= 1;
    if (this.keysDown.right) inputX += 1;
    if (this.keysDown.up) inputY -= 1;
    if (this.keysDown.down) inputY += 1;
    if (this.touch.joyX || this.touch.joyY) {
      inputX += this.touch.joyX;
      inputY += this.touch.joyY;
    }
    if (pad && (pad.x || pad.y)) {
      inputX += pad.x;
      inputY += pad.y;
    }
    var d = derived(char);
    var speed = isNum(d.speed) && d.speed > 0.5 && d.speed < 20 ? d.speed : PLAYER_SPEED;
    // 狀態減速 (後備)
    var statuses = arr(char.statuses);
    if (statuses.some(function (s) { return (isObj(s) ? s.id : s) === 'slow'; })) speed *= 0.55;
    if (statuses.some(function (s) { return (isObj(s) ? s.id : s) === 'haste'; })) speed *= 1.3;
    if (statuses.some(function (s) { return (isObj(s) ? s.id : s) === 'stun'; })) speed = 0;

    if (this.dodgeT > 0) {
      this.dodgeT -= dt;
      var dodgeMoved = this.moveEntity(p, this.dodgeDir.x, this.dodgeDir.y, dt, DODGE_SPEED);
      this.state.stats.distanceWalked += dodgeMoved;
      p.moving = true;
      return;
    }
    if (inputX !== 0 || inputY !== 0) {
      this.clickTarget = null;
      p.dirX = inputX;
      p.dirY = inputY;
      var moved = this.moveEntity(p, inputX, inputY, dt, speed);
      p.moving = moved > 0.001;
      this.state.stats.distanceWalked += moved;
    } else if (this.clickTarget) {
      var target = this.clickTarget;
      var destX = target.chase ? target.chase.x : target.x;
      var destY = target.chase ? target.chase.y : target.y;
      var distance = dist(p.x, p.y, destX, destY);
      var stopAt = target.chase ? ATTACK_RANGE * 0.85 : 0.25;
      if (target.chase && target.chase.hp <= 0) {
        this.clickTarget = null;
        p.moving = false;
      } else if (distance <= stopAt) {
        if (target.chase) this.playerAttack();
        if (target.interactNpc) this.openNpcMenu(target.interactNpc);
        if (target.interactPoi) this.interactPoi(target.interactPoi);
        this.clickTarget = null;
        p.moving = false;
      } else {
        p.dirX = destX - p.x;
        p.dirY = destY - p.y;
        var moved2 = this.moveEntity(p, p.dirX, p.dirY, dt, speed);
        p.moving = moved2 > 0.001;
        this.state.stats.distanceWalked += moved2;
        if (!p.moving) this.clickTarget = null; // 被牆擋住
      }
    } else {
      p.moving = false;
    }
    // 地城迷霧更新
    if (this.state.dungeon) {
      call(RPG.updateExplored, null, this.explored, p.x, p.y, 7);
    }
    // 相機跟隨
    if (this.camera) {
      this.camera.x = lerp(isNum(this.camera.x) ? this.camera.x : p.x, p.x, clamp01(dt * 7));
      this.camera.y = lerp(isNum(this.camera.y) ? this.camera.y : p.y, p.y, clamp01(dt * 7));
      if (RPG.render && RPG.render.updateCamera) {
        call(RPG.render.updateCamera, null, this.camera, p, dt);
      }
    }
  };
  Game.prototype.playerDodge = function (dirX, dirY) {
    if (this.state.screen !== 'game' || this.panel || this.dialogue) return;
    if (this.dodgeCd > 0 || this.dodgeT > 0) return;
    var p = this.state.player;
    var dx = isNum(dirX) ? dirX : p.dirX;
    var dy = isNum(dirY) ? dirY : p.dirY;
    if (this.keysDown.left) dx = -1;
    if (this.keysDown.right) dx = 1;
    if (this.keysDown.up) dy = -1;
    if (this.keysDown.down) dy = 1;
    var len = Math.sqrt(dx * dx + dy * dy);
    if (len < 0.01) {
      dx = Math.cos(p.facing);
      dy = Math.sin(p.facing);
      len = 1;
    }
    this.dodgeDir = { x: dx / len, y: dy / len };
    this.dodgeT = DODGE_TIME;
    this.dodgeCd = DODGE_COOLDOWN;
    this.state.stats.dodges++;
    this.sfx('dodge');
    this.emitParticles(p.x, p.y, 'magic', 8);
  };
  Game.prototype.isInvulnerable = function () {
    return this.dodgeT > 0;
  };

  // ---------- 同伴 AI ----------
  Game.prototype.updateCompanions = function (dt) {
    var p = this.state.player;
    var self = this;
    this.companions.forEach(function (comp, index) {
      var member = comp.char;
      if (charHp(member) <= 0) return;
      var followX = p.x - Math.cos(p.facing) * (1.4 + index * 0.5) +
        Math.cos(p.facing + Math.PI / 2) * (index - 0.5) * 1.1;
      var followY = p.y - Math.sin(p.facing) * (1.4 + index * 0.5) +
        Math.sin(p.facing + Math.PI / 2) * (index - 0.5) * 1.1;
      var distance = dist(comp.x, comp.y, p.x, p.y);
      if (distance > 14) {
        // 太遠直接傳送跟上
        comp.x = p.x + rngRange(self.rng, -1, 1);
        comp.y = p.y + rngRange(self.rng, -1, 1);
        return;
      }
      // 戰鬥:攻擊最近敵人
      var nearest = null;
      var nearestDist = 9;
      self.enemies.forEach(function (enemy) {
        if (enemy.hp <= 0) return;
        var d = dist(comp.x, comp.y, enemy.x, enemy.y);
        if (d < nearestDist) { nearestDist = d; nearest = enemy; }
      });
      comp.attackCd -= dt;
      comp.skillCd -= dt;
      if (nearest && (nearest.aggro || nearestDist < 4)) {
        if (nearestDist > ATTACK_RANGE) {
          self.moveEntity(comp, nearest.x - comp.x, nearest.y - comp.y, dt, PLAYER_SPEED * 0.95);
        } else if (comp.attackCd <= 0) {
          comp.attackCd = rngRange(self.rng, 0.9, 1.4);
          var dStats = derived(member);
          var damage = Math.max(1, Math.round(
            (dStats.atk || 10) * rngRange(self.rng, 0.8, 1.2) - (nearest.def || 0) * 0.4));
          self.damageEnemy(nearest, damage, { source: member, companion: true });
        }
        // 同伴技能 (治療/增益示意)
        if (comp.skillCd <= 0) {
          comp.skillCd = rngRange(self.rng, 7, 12);
          var playerRatio = pct(charHp(self.state.char),
            self.state.char.maxHp || derived(self.state.char).maxHp);
          var known = knownSkillIds(member);
          var healSkill = known.filter(function (id) {
            return /heal|治療|治癒/.test(id + skillName(id));
          })[0];
          if (healSkill && playerRatio < 0.55) {
            var heal = Math.round(30 + charLevel(member) * 6);
            var pd = derived(self.state.char);
            self.state.char.hp = clamp(charHp(self.state.char) + heal, 0,
              self.state.char.maxHp || pd.maxHp);
            self.floater(p.x, p.y - 0.8, '+' + heal, '#a5d6a7', true);
            self.toast('💚 ' + charName(member) + ' 施放了 ' + skillName(healSkill), 'success');
            self.sfx('heal');
          }
        }
        return;
      }
      if (dist(comp.x, comp.y, followX, followY) > 0.7) {
        var speed = distance > 5 ? PLAYER_SPEED * 1.25 : PLAYER_SPEED * 0.92;
        self.moveEntity(comp, followX - comp.x, followY - comp.y, dt, speed);
      }
    });
  };

  // ---------- NPC 行為 ----------
  Game.prototype.updateNpcs = function (dt) {
    var self = this;
    this.npcs.forEach(function (npc) {
      if (npc.static) return;
      npc.wanderT -= dt;
      if (npc.wanderT <= 0) {
        npc.wanderT = rngRange(self.rng, 3, 8);
        var spot = self.findWalkableNear(
          npc.homeX + rngRange(self.rng, -2.5, 2.5),
          npc.homeY + rngRange(self.rng, -2, 2));
        npc.wanderX = spot.x;
        npc.wanderY = spot.y;
      }
      if (isNum(npc.wanderX) && dist(npc.x, npc.y, npc.wanderX, npc.wanderY) > 0.3) {
        self.moveEntity(npc, npc.wanderX - npc.x, npc.wanderY - npc.y, dt, 0.9);
      }
    });
  };

  // ---------- 敵人 AI (非戰鬥模組路徑的移動/仇恨) ----------
  Game.prototype.updateEnemies = function (dt) {
    var p = this.state.player;
    var night = this.isNight();
    var aggroRange = AGGRO_RANGE * (night ? 1.25 : 1);
    var self = this;
    this.enemies.forEach(function (enemy) {
      if (enemy.hp <= 0) return;
      var distance = dist(enemy.x, enemy.y, p.x, p.y);
      if (!enemy.aggro && distance < aggroRange &&
          !isTownZone(zoneById(self.state.zoneId))) {
        enemy.aggro = true;
        if (enemy.boss) self.onBossAggro(enemy);
      }
      if (enemy.aggro && dist(enemy.x, enemy.y, enemy.homeX, enemy.homeY) > LEASH_RANGE &&
          !enemy.boss) {
        enemy.aggro = false;
        enemy.hp = Math.min(enemy.maxHp, enemy.hp + enemy.maxHp * 0.3);
      }
      enemy.attackCd -= dt;
      // 狀態 tick
      if (Array.isArray(enemy.statuses) && enemy.statuses.length) {
        call(RPG.tickStatuses, null, enemy, dt);
        enemy.statuses = enemy.statuses.filter(function (st) {
          if (isObj(st) && isNum(st.remaining)) {
            st.remaining -= dt;
            return st.remaining > 0;
          }
          return true;
        });
      }
      var stunned = arr(enemy.statuses).some(function (s) {
        return (isObj(s) ? s.id : s) === 'stun' || (isObj(s) ? s.id : s) === 'freeze';
      });
      if (stunned) return;
      var slowed = arr(enemy.statuses).some(function (s) {
        return (isObj(s) ? s.id : s) === 'slow';
      });
      var speed = (enemy.speed || 2.1) * (slowed ? 0.5 : 1) * (enemy.boss ? 0.85 : 1);
      if (enemy.aggro) {
        var range = enemy.range || 1.5;
        if (distance > range) {
          self.moveEntity(enemy, p.x - enemy.x, p.y - enemy.y, dt, speed);
        } else {
          enemy.facing = angleTo(enemy.x, enemy.y, p.x, p.y);
          if (enemy.attackCd <= 0 && !self.battle) {
            enemy.attackCd = rngRange(self.rng, 1.0, 1.7);
            self.enemyAttackPlayer(enemy);
          }
        }
      } else {
        enemy.wanderT -= dt;
        if (enemy.wanderT <= 0) {
          enemy.wanderT = rngRange(self.rng, 2.5, 6);
          var spot = self.findWalkableNear(
            enemy.homeX + rngRange(self.rng, -3, 3),
            enemy.homeY + rngRange(self.rng, -3, 3));
          enemy.wanderX = spot.x;
          enemy.wanderY = spot.y;
        }
        if (dist(enemy.x, enemy.y, enemy.wanderX, enemy.wanderY) > 0.4) {
          self.moveEntity(enemy, enemy.wanderX - enemy.x,
            enemy.wanderY - enemy.y, dt, speed * 0.35);
        }
      }
    });
    // 首領血條追蹤
    var boss = this.enemies.filter(function (e) {
      return e.boss && e.hp > 0 && e.aggro;
    })[0];
    this.bossRef = boss || null;
    if (this.target && this.target.hp <= 0) this.target = null;
  };
  Game.prototype.isNight = function () {
    var clock = obj(this.state.world).clock;
    if (!clock) return false;
    var phase = call(RPG.clockPhase, null, clock);
    if (phase) return phase === 'night' || phase === 'midnight' || phase === 'evening';
    var hour = int(clock.hour, 12);
    return hour >= 19 || hour < 5;
  };
  Game.prototype.onBossAggro = function (boss) {
    this.showBanner('👑 ' + boss.name, '首領戰開始!小心它的特殊技能。', '#ff8a80');
    this.sfx('boss');
    this.shake = Math.max(this.shake, 0.5);
    this.log('首領「' + boss.name + '」出現了!', 'error');
  };

  // ---------- 掉落 ----------
  Game.prototype.updateDrops = function (dt) {
    var p = this.state.player;
    var autoLoot = this.state.settings.autoLoot;
    for (var i = this.drops.length - 1; i >= 0; i--) {
      var drop = this.drops[i];
      drop.t += dt;
      if (drop.t > 120) {
        this.drops.splice(i, 1);
        continue;
      }
      var distance = dist(p.x, p.y, drop.x, drop.y);
      if (autoLoot && distance < 2.4 && drop.t > 0.35) {
        // 磁吸
        var pull = 6 * dt;
        drop.x += (p.x - drop.x) * Math.min(1, pull);
        drop.y += (p.y - drop.y) * Math.min(1, pull);
      }
      if (distance < PICKUP_RANGE && (autoLoot || this.keysDown.interact)) {
        if (this.pickupDrop(drop)) this.drops.splice(i, 1);
      }
    }
  };
  Game.prototype.pickupDrop = function (drop) {
    if (drop.gold > 0) {
      this.state.char.gold = charGold(this.state.char) + drop.gold;
      this.state.stats.goldEarned += drop.gold;
      this.floater(drop.x, drop.y - 0.5, '+' + drop.gold + ' 💰', '#ffe082');
      this.sfx('coin');
      return true;
    }
    if (drop.item) {
      if (this.addItemUi(drop.item)) {
        this.sfx('pickup');
        this.emitParticles(drop.x, drop.y, 'loot', 8);
        return true;
      }
      return false;
    }
    return true;
  };
  Game.prototype.dropLoot = function (enemy) {
    var loot = call(RPG.rollEnemyLoot, null, enemy, this.rng);
    var items = [];
    var gold = 0;
    if (Array.isArray(loot)) items = loot;
    else if (isObj(loot)) {
      items = arr(loot.items);
      gold = int(loot.gold, 0);
    }
    if (!items.length && !gold) {
      // 後備掉落
      gold = Math.max(1, Math.round(int(enemy.gold, 8) * rngRange(this.rng, 0.7, 1.4) *
        (enemy.elite ? 3 : 1) * (enemy.boss ? 12 : 1)));
      var dropChance = enemy.boss ? 1 : (enemy.elite ? 0.85 : 0.32);
      if (rngChance(this.rng, dropChance)) {
        var generated = call(RPG.generateLoot, null, {
          level: enemy.level, rng: this.rng,
          rarityBoost: enemy.boss ? 3 : (enemy.elite ? 1 : 0)
        });
        if (Array.isArray(generated)) items = generated;
        else if (isObj(generated)) items = [generated];
        if (!items.length) {
          items = [{
            id: 'potion_hp_small', defId: 'potion_hp_small', name: '小型生命藥水',
            type: 'potion', icon: '🧪', rarity: 'common', count: 1
          }];
        }
      }
    }
    var self = this;
    if (gold > 0) {
      this.drops.push({
        x: enemy.x + rngRange(this.rng, -0.5, 0.5),
        y: enemy.y + rngRange(this.rng, -0.5, 0.5),
        gold: gold, item: null, t: 0
      });
    }
    items.forEach(function (item) {
      self.drops.push({
        x: enemy.x + rngRange(self.rng, -0.8, 0.8),
        y: enemy.y + rngRange(self.rng, -0.8, 0.8),
        gold: 0, item: item, t: 0
      });
    });
  };

  // ---------- 戰鬥膠水層 ----------
  Game.prototype.nearestEnemy = function (maxDist) {
    var p = this.state.player;
    var best = null;
    var bestDist = maxDist || 12;
    this.enemies.forEach(function (enemy) {
      if (enemy.hp <= 0) return;
      var d = dist(p.x, p.y, enemy.x, enemy.y);
      if (d < bestDist) { bestDist = d; best = enemy; }
    });
    return best;
  };
  Game.prototype.ensureBattle = function () {
    if (this.battle) return this.battle;
    if (!RPG.combat || typeof RPG.combat.createBattle !== 'function') return null;
    var p = this.state.player;
    var engaged = this.enemies.filter(function (e) {
      return e.hp > 0 && (e.aggro || dist(p.x, p.y, e.x, e.y) < 8);
    });
    if (!engaged.length) return null;
    var party = [this.state.char].concat(this.partyMembers());
    var battle = call(RPG.combat.createBattle, null, {
      party: party, enemies: engaged, rng: this.rng,
      arena: { obstacles: this.obstacles, width: this.mapW, height: this.mapH }
    });
    if (isObj(battle)) {
      this.battle = battle;
      this.battleEnemies = engaged;
    }
    return this.battle;
  };
  Game.prototype.updateCombat = function (dt) {
    var p = this.state.player;
    var anyAggro = this.enemies.some(function (e) { return e.hp > 0 && e.aggro; });
    if (!anyAggro) {
      this.battle = null;
      this.battleEnemies = [];
      return;
    }
    var battle = this.ensureBattle();
    if (!battle || !RPG.combat || typeof RPG.combat.tickBattle !== 'function') {
      return; // 後備:敵人 AI 直接攻擊玩家 (updateEnemies 處理)
    }
    var inputs = {
      playerX: p.x, playerY: p.y, facing: p.facing,
      targetId: this.target ? (this.target.id || this.target.defId) : null,
      moving: p.moving, dodging: this.dodgeT > 0
    };
    var events = call(RPG.combat.tickBattle, null, battle, dt, inputs);
    if (Array.isArray(events)) {
      var self = this;
      events.forEach(function (ev) { self.handleCombatEvent(ev); });
    }
    // 戰鬥結束偵測
    var alive = this.enemies.some(function (e) { return e.hp > 0 && e.aggro; });
    if (!alive || battle.ended || battle.done) {
      this.battle = null;
      this.battleEnemies = [];
    }
  };
  Game.prototype.handleCombatEvent = function (ev) {
    if (!isObj(ev)) return;
    var p = this.state.player;
    var type = ev.type || ev.kind;
    var target = ev.target || ev.enemy;
    var tx = isObj(target) && isNum(target.x) ? target.x : p.x;
    var ty = isObj(target) && isNum(target.y) ? target.y : p.y;
    switch (type) {
      case 'damage':
      case 'hit':
        if (isNum(ev.amount)) {
          this.floater(tx, ty - 0.7,
            (ev.crit ? '💥' : '') + Math.round(ev.amount),
            ev.crit ? '#ffd54f' : '#ffffff', ev.crit);
          if (ev.toPlayer) {
            this.hurtFlash = 1;
            if (this.state.settings.screenShake) this.shake = Math.max(this.shake, 0.35);
            this.state.stats.damageTaken += ev.amount;
          } else {
            this.state.stats.damageDealt += ev.amount;
            if (ev.crit) this.state.stats.crits++;
          }
        }
        this.sfx(ev.crit ? 'crit' : 'hit');
        break;
      case 'heal':
        this.floater(tx, ty - 0.7, '+' + Math.round(ev.amount || 0), '#a5d6a7');
        this.state.stats.healingDone += ev.amount || 0;
        this.sfx('heal');
        break;
      case 'miss':
      case 'dodge':
        this.floater(tx, ty - 0.7, 'MISS', '#b0bec5');
        break;
      case 'kill':
      case 'death':
        if (isObj(target) && target !== this.state.char) this.onEnemyKilled(target);
        break;
      case 'playerDeath':
        this.onPlayerDeath(ev.killerName || (isObj(ev.source) ? ev.source.name : null));
        break;
      case 'status':
        if (ev.status) {
          this.floater(tx, ty - 0.9, statusIcon(ev.status) + statusName(ev.status), '#ce93d8');
        }
        break;
      case 'skill':
        if (ev.skillId) {
          this.log(charName(this.state.char) + ' 施放 ' + skillName(ev.skillId), 'combat');
        }
        break;
      case 'message':
      case 'log':
        if (ev.text) this.log(String(ev.text), 'combat');
        break;
      default:
        if (ev.text) this.log(String(ev.text), 'combat');
        break;
    }
    // 敵人血量同步 (battle 內部實體與場上實體可能不同物件)
    if (isObj(target) && target !== this.state.char && isNum(target.hp)) {
      var match = this.enemies.filter(function (e) {
        return e === target || (e.id && e.id === target.id && e.hp > 0);
      })[0];
      if (match && match !== target) {
        match.hp = target.hp;
        if (match.hp <= 0) this.onEnemyKilled(match);
      }
    }
    if (charHp(this.state.char) <= 0 && this.state.screen === 'game') {
      this.onPlayerDeath(null);
    }
  };
  Game.prototype.playerAttack = function () {
    if (this.state.screen !== 'game' || this.panel || this.dialogue) return;
    if (this.attackCd > 0) return;
    var char = this.state.char;
    if (charHp(char) <= 0) return;
    var p = this.state.player;
    var d = derived(char);
    var aspd = isNum(d.aspd) && d.aspd > 0 ? d.aspd : 1.4;
    this.attackCd = clamp(1 / aspd, 0.28, 1.2);
    this.sfx('swing');
    // 目標:鎖定優先,否則前方最近
    var target = (this.target && this.target.hp > 0) ? this.target : null;
    if (!target || dist(p.x, p.y, target.x, target.y) > ATTACK_RANGE + 1.2) {
      target = null;
      var bestScore = Infinity;
      this.enemies.forEach(function (enemy) {
        if (enemy.hp <= 0) return;
        var distance = dist(p.x, p.y, enemy.x, enemy.y);
        if (distance > ATTACK_RANGE + 0.5) return;
        var angle = Math.abs(angleDiff(angleTo(p.x, p.y, enemy.x, enemy.y), p.facing));
        var score = distance + angle * 1.5;
        if (score < bestScore) { bestScore = score; target = enemy; }
      });
    }
    if (!target) {
      // 揮空:朝向滑鼠
      if (this.mouse.worldX || this.mouse.worldY) {
        p.facing = angleTo(p.x, p.y, this.mouse.worldX, this.mouse.worldY);
      }
      return;
    }
    this.target = target;
    p.facing = angleTo(p.x, p.y, target.x, target.y);
    target.aggro = true;
    if (target.boss) this.onBossAggro(target);
    // 戰鬥模組路徑:送出攻擊輸入
    var battle = this.ensureBattle();
    if (battle && RPG.combat && typeof RPG.combat.tickBattle === 'function') {
      var events = call(RPG.combat.tickBattle, null, battle, 0.016, {
        action: 'attack', targetId: target.id || target.defId,
        playerX: p.x, playerY: p.y, facing: p.facing
      });
      if (Array.isArray(events) && events.length) {
        var self = this;
        events.forEach(function (ev) { self.handleCombatEvent(ev); });
        return;
      }
      // 模組未回事件時落入後備結算,避免打了沒反應
    }
    // 後備傷害結算
    var critChance = isNum(d.crit) ? d.crit : 0.08;
    var crit = rngChance(this.rng, critChance);
    var base = (d.atk || 12) * rngRange(this.rng, 0.85, 1.15);
    if (crit) base *= isNum(d.critDmg) ? Math.max(1.5, d.critDmg) : 1.8;
    var damage = Math.max(1, Math.round(base - (target.def || 0) * 0.45));
    this.damageEnemy(target, damage, { crit: crit, source: char });
    // 吸血
    if (isNum(d.lifesteal) && d.lifesteal > 0) {
      char.hp = clamp(charHp(char) + damage * d.lifesteal, 0, char.maxHp || d.maxHp);
    }
  };
  Game.prototype.damageEnemy = function (enemy, damage, opts) {
    opts = obj(opts);
    if (!enemy || enemy.hp <= 0) return;
    enemy.hp -= damage;
    enemy.aggro = true;
    if (enemy.boss) this.bossRef = enemy;
    this.state.stats.damageDealt += damage;
    if (opts.crit) this.state.stats.crits++;
    this.floater(enemy.x, enemy.y - 0.7,
      (opts.crit ? '💥' : '') + Math.round(damage),
      opts.crit ? '#ffd54f' : '#ffffff', opts.crit);
    this.emitParticles(enemy.x, enemy.y, opts.element === 'fire' ? 'fire' : 'hit',
      opts.crit ? 18 : 9);
    this.sfx(opts.crit ? 'crit' : 'hit');
    if (this.state.settings.screenShake && opts.crit) {
      this.shake = Math.max(this.shake, 0.3);
    }
    // 擊退
    if (!enemy.boss) {
      var p = this.state.player;
      var angle = angleTo(p.x, p.y, enemy.x, enemy.y);
      var kx = enemy.x + Math.cos(angle) * 0.22;
      var ky = enemy.y + Math.sin(angle) * 0.22;
      if (this.isWalkable(kx, ky)) { enemy.x = kx; enemy.y = ky; }
    }
    if (enemy.hp <= 0) this.onEnemyKilled(enemy);
    this.updateTargetFrame();
    this.updateBossBar();
  };
  Game.prototype.onEnemyKilled = function (enemy) {
    if (enemy._rewarded) return;
    enemy._rewarded = true;
    enemy.hp = 0;
    enemy.deathT = 0.6;
    enemy.aggro = false;
    this.state.stats.kills++;
    if (enemy.elite) this.state.stats.eliteKills++;
    this.emitParticles(enemy.x, enemy.y, 'death', enemy.boss ? 60 : 22);
    this.floater(enemy.x, enemy.y - 1, '擊殺 ' + enemy.name, '#ffcc80', enemy.boss);
    this.log('擊殺 ' + enemy.name + ' (Lv.' + enemy.level + ')', 'combat');
    this.sfx(enemy.boss ? 'boss-death' : 'kill');
    // 經驗 (隊伍分配)
    var xp = int(enemy.xp, 15 + enemy.level * 8) *
      (enemy.elite ? 2.5 : 1) * (enemy.boss ? 8 : 1);
    xp = Math.round(xp);
    var distributed = call(RPG.distributeXp, null, this.state.party, xp);
    if (distributed === null) {
      this.gainXpUi(xp);
      var self = this;
      this.partyMembers().forEach(function (member) {
        self.gainXpFor(member, Math.round(xp * 0.8));
      });
    }
    this.dropLoot(enemy);
    this.updateQuestEvent({
      type: 'kill', enemyId: enemy.defId || enemy.id, count: 1,
      elite: !!enemy.elite, boss: !!enemy.boss
    });
    if (this.target === enemy) this.target = null;
    if (enemy.boss) {
      this.state.stats.bossKills++;
      this.bossRef = null;
      this.showBanner('🏆 首領擊敗!', enemy.name + ' 已被擊倒,戰利品掉落中…', '#a5d6a7');
      this.sfx('victory');
      if (this.state.dungeon && this.state.dungeon.floor >= this.state.dungeon.floors) {
        var self2 = this;
        setTimeout(function () {
          if (!self2.destroyed && self2.state.dungeon) self2.exitDungeon(true);
        }, 2600);
      }
    }
    this.checkAchievementsUi();
    this.updateHud();
  };
  Game.prototype.gainXpUi = function (amount) {
    this.gainXpFor(this.state.char, amount, true);
  };
  Game.prototype.gainXpFor = function (char, amount, isPlayer) {
    if (!char || amount <= 0) return;
    var beforeLevel = charLevel(char);
    var result = call(RPG.gainXp, null, char, amount);
    if (result === null) {
      char.xp = charXp(char) + amount;
      var guard = 0;
      while (char.xp >= xpForLevel(charLevel(char)) && guard++ < 50) {
        char.xp -= xpForLevel(charLevel(char));
        char.level = charLevel(char) + 1;
        if (isNum(char.skillPoints)) char.skillPoints += 1;
        else char.skillPoints = 1;
        var d = derived(char);
        char.maxHp = d.maxHp;
        char.maxMp = d.maxMp;
        char.hp = d.maxHp;
        char.mp = d.maxMp;
      }
      result = { levels: charLevel(char) - beforeLevel };
    }
    if (isPlayer) {
      this.floater(this.state.player.x, this.state.player.y - 1.1,
        '+' + Math.round(amount) + ' 經驗', '#ce93d8');
    }
    var levels = isObj(result) && isNum(result.levels) ? result.levels
      : charLevel(char) - beforeLevel;
    if (levels > 0 || charLevel(char) > beforeLevel) {
      this.onLevelUp(char, isPlayer);
    }
    this.updateHud();
  };
  Game.prototype.onLevelUp = function (char, isPlayer) {
    var d = derived(char);
    char.maxHp = isNum(d.maxHp) ? d.maxHp : char.maxHp;
    char.maxMp = isNum(d.maxMp) ? d.maxMp : char.maxMp;
    char.hp = char.maxHp;
    char.mp = char.maxMp;
    if (isPlayer) {
      this.showBanner('⭐ 等級提升!', charName(char) + ' 達到 Lv.' + charLevel(char) +
        ' · 獲得技能點 (按 C 學習技能)');
      this.emitParticles(this.state.player.x, this.state.player.y, 'levelup', 46);
      this.sfx('levelup');
      this.toast('⭐ 升級!現在是 Lv.' + charLevel(char), 'success');
      this.autosave();
    } else {
      this.toast('⭐ ' + charName(char) + ' 升級至 Lv.' + charLevel(char), 'success');
    }
    this.checkAchievementsUi();
  };
  Game.prototype.enemyAttackPlayer = function (enemy) {
    var char = this.state.char;
    if (charHp(char) <= 0) return;
    var d = derived(char);
    var dodgeChance = isNum(d.dodge) ? d.dodge : 0.05;
    if (this.isInvulnerable() || rngChance(this.rng, dodgeChance)) {
      this.floater(this.state.player.x, this.state.player.y - 0.8, '閃避!', '#b0bec5');
      this.sfx('dodge');
      return;
    }
    var difficultyMult = { story: 0.6, normal: 1, hard: 1.5, nightmare: 2.2 }[
      this.state.settings.difficulty] || 1;
    var nightMult = this.isNight() && !this.state.dungeon ? 1.15 : 1;
    var base = int(enemy.atk, 8 + enemy.level * 2) * rngRange(this.rng, 0.85, 1.2);
    var damage = Math.max(1, Math.round(
      (base - (d.def || 0) * 0.4) * difficultyMult * nightMult));
    this.damagePlayer(damage, enemy.name);
  };
  Game.prototype.damagePlayer = function (damage, sourceName) {
    var char = this.state.char;
    if (charHp(char) <= 0) return;
    if (this.isInvulnerable()) {
      this.floater(this.state.player.x, this.state.player.y - 0.8, '閃避!', '#b0bec5');
      return;
    }
    char.hp = Math.max(0, charHp(char) - damage);
    this.state.stats.damageTaken += damage;
    this.hurtFlash = 1;
    if (this.state.settings.screenShake) this.shake = Math.max(this.shake, 0.4);
    this.floater(this.state.player.x, this.state.player.y - 0.8,
      '-' + Math.round(damage), '#ef9a9a', damage > (char.maxHp || 100) * 0.18);
    this.sfx('hurt');
    this.updateHud();
    if (char.hp <= 0) this.onPlayerDeath(sourceName);
  };
  Game.prototype.onPlayerDeath = function (killerName) {
    if (this.state.screen !== 'game') return;
    this.state.stats.deaths++;
    this.battle = null;
    this.enemies.forEach(function (e) { e.aggro = false; });
    this.showDeath(killerName);
  };
  Game.prototype.useHotbarSlot = function (index) {
    if (this.state.screen !== 'game' || this.panel || this.dialogue) return;
    var skillId = this.state.hotbar[index];
    if (!skillId) {
      this.toast('快捷欄 ' + (index + 1) + ' 是空的,按 C 配置技能', 'info');
      return;
    }
    this.castSkill(skillId);
  };
  Game.prototype.castSkill = function (skillId) {
    var char = this.state.char;
    if (charHp(char) <= 0) return false;
    if ((this.cooldowns[skillId] || 0) > 0) {
      this.toast(skillName(skillId) + ' 冷卻中 (' +
        this.cooldowns[skillId].toFixed(1) + 's)', 'warn');
      return false;
    }
    var cost = skillMpCost(skillId);
    if (charMp(char) < cost) {
      this.toast('⚠️ 魔力不足 (需要 ' + cost + ')', 'warn');
      this.sfx('error');
      return false;
    }
    var def = skillDef(skillId) || {};
    var p = this.state.player;
    // 戰鬥模組路徑
    var battle = this.ensureBattle();
    if (battle && RPG.combat && typeof RPG.combat.tickBattle === 'function') {
      var events = call(RPG.combat.tickBattle, null, battle, 0.016, {
        action: 'skill', skillId: skillId,
        targetId: this.target ? (this.target.id || this.target.defId) : null,
        playerX: p.x, playerY: p.y, facing: p.facing
      });
      if (Array.isArray(events) && events.length) {
        char.mp = Math.max(0, charMp(char) - cost);
        this.cooldowns[skillId] = skillCooldown(skillId);
        this.state.stats.skillsUsed++;
        var self = this;
        events.forEach(function (ev) { self.handleCombatEvent(ev); });
        this.sfx('skill');
        this.updateHud();
        return true;
      }
    }
    // 後備技能結算:依技能屬性分類
    char.mp = Math.max(0, charMp(char) - cost);
    this.cooldowns[skillId] = skillCooldown(skillId);
    this.state.stats.skillsUsed++;
    var d = derived(char);
    var power = isNum(def.power) ? def.power : (isNum(def.damage) ? def.damage : 1.6);
    var kind = str(def.kind || def.type, '');
    var isHeal = /heal|治療|治癒|回復/.test(kind + skillId + skillName(skillId));
    var isBuff = /buff|增益|護盾|加速/.test(kind + skillName(skillId));
    var isAoe = /aoe|範圍|全體|旋風|隕石|暴風/.test(kind + skillName(skillId)) ||
      (isNum(def.radius) && def.radius > 1.5);
    this.floater(p.x, p.y - 1.2, skillIcon(skillId) + ' ' + skillName(skillId), '#90caf9', true);
    if (isHeal) {
      var heal = Math.round((d.matk || 20) * 1.4 * power / 1.6 + 30);
      char.hp = clamp(charHp(char) + heal, 0, char.maxHp || d.maxHp);
      this.state.stats.healingDone += heal;
      this.floater(p.x, p.y - 0.7, '+' + heal, '#a5d6a7', true);
      this.emitParticles(p.x, p.y, 'heal', 22);
      this.sfx('heal');
    } else if (isBuff) {
      var statusId = /護盾|shield/.test(skillName(skillId)) ? 'shield' : 'atkUp';
      call(RPG.applyStatus, null, char, statusId, { duration: 12 });
      if (!RPG.applyStatus) {
        if (!Array.isArray(char.statuses)) char.statuses = [];
        char.statuses.push({ id: statusId, remaining: 12 });
      }
      this.emitParticles(p.x, p.y, 'magic', 20);
      this.sfx('buff');
    } else {
      var radius = isAoe ? (isNum(def.radius) ? def.radius : 3.4) : ATTACK_RANGE + 1.6;
      var range = isNum(def.range) ? def.range : (isAoe ? radius : 7);
      var center = { x: p.x, y: p.y };
      if (!isAoe && this.target && this.target.hp > 0) {
        center = { x: this.target.x, y: this.target.y };
      } else if (!isAoe) {
        var nearest = this.nearestEnemy(range);
        if (nearest) center = { x: nearest.x, y: nearest.y };
      }
      var element = str(def.element, '');
      var hitCount = 0;
      var self2 = this;
      this.enemies.forEach(function (enemy) {
        if (enemy.hp <= 0) return;
        var distance = dist(center.x, center.y, enemy.x, enemy.y);
        var inRange = isAoe ? distance <= radius
          : dist(p.x, p.y, enemy.x, enemy.y) <= range &&
            (enemy === self2.target || distance <= 1.2 || !self2.target);
        if (!inRange) return;
        var crit = rngChance(self2.rng, isNum(d.crit) ? d.crit : 0.08);
        var base = Math.max(d.atk || 10, d.matk || 10) * power *
          rngRange(self2.rng, 0.9, 1.15);
        if (crit) base *= 1.8;
        var damage = Math.max(1, Math.round(base - (enemy.def || 0) * 0.35));
        self2.damageEnemy(enemy, damage, { crit: crit, element: element, skill: skillId });
        hitCount++;
        if (def.status || element === 'ice' || element === 'fire' || element === 'poison') {
          var status = def.status || (element === 'ice' ? 'slow'
            : element === 'fire' ? 'burn' : 'poison');
          call(RPG.applyStatus, null, enemy, status, { duration: 4 });
          if (!RPG.applyStatus) {
            if (!Array.isArray(enemy.statuses)) enemy.statuses = [];
            enemy.statuses.push({ id: status, remaining: 4 });
          }
        }
      });
      this.emitParticles(center.x, center.y,
        element === 'fire' ? 'fire' : element === 'ice' ? 'ice' : 'magic',
        isAoe ? 40 : 18);
      if (!hitCount) this.toast(skillName(skillId) + ' 沒有命中任何目標', 'info');
      this.sfx(element === 'fire' ? 'fire' : 'skill');
      if (this.state.settings.screenShake && isAoe) this.shake = Math.max(this.shake, 0.35);
    }
    this.updateHud();
    return true;
  };

  // ---------- 互動 ----------
  Game.prototype.nearestInteractable = function () {
    var p = this.state.player;
    var best = null;
    var bestDist = INTERACT_RANGE;
    this.npcs.forEach(function (npc) {
      var d = dist(p.x, p.y, npc.x, npc.y);
      if (d < bestDist) { bestDist = d; best = { kind: 'npc', npc: npc, label: '與 ' + npc.name + ' 交談' }; }
    });
    this.pois.forEach(function (poi) {
      var d = dist(p.x, p.y, poi.x, poi.y);
      if (d < bestDist) {
        bestDist = d;
        best = { kind: 'poi', poi: poi, label: poi.name || '互動' };
      }
    });
    if (this.state.dungeon) {
      arr(this.traps).forEach(function (trap) {
        if (!trap.detected || trap.triggered || trap.disarmed) return;
        var d = dist(p.x, p.y, trap.x, trap.y);
        if (d < bestDist) {
          bestDist = d;
          best = { kind: 'trap', trap: trap, label: '解除陷阱' };
        }
      });
    }
    return best;
  };
  Game.prototype.updateInteractHint = function () {
    if (this.panel || this.dialogue) {
      this.hudInteract.style.display = 'none';
      return;
    }
    var near = this.nearestInteractable();
    if (!near) {
      this.hudInteract.style.display = 'none';
      return;
    }
    this.hudInteract.textContent = '[E] ' + near.label;
    this.hudInteract.style.display = 'block';
  };
  Game.prototype.tryInteract = function () {
    if (this.state.screen !== 'game' || this.panel || this.dialogue) return;
    var near = this.nearestInteractable();
    if (!near) return;
    if (near.kind === 'npc') this.openNpcMenu(near.npc);
    else if (near.kind === 'poi') this.interactPoi(near.poi);
    else if (near.kind === 'trap') this.disarmTrapUi(near.trap);
  };
  Game.prototype.disarmTrapUi = function (trap) {
    var result = call(RPG.disarmTrap, null, trap, this.state.char);
    var success = result === true || (isObj(result) && result.ok) ||
      (result === null && rngChance(this.rng, 0.65));
    if (success) {
      trap.disarmed = true;
      this.state.stats.trapsDisarmed++;
      this.toast('✔ 成功解除陷阱', 'success');
      this.sfx('disarm');
      this.gainXpUi(12);
    } else {
      trap.triggered = true;
      this.toast('💥 解除失敗,陷阱觸發!', 'error');
      this.damagePlayer(int(trap.damage, 15), '陷阱');
      this.sfx('trap');
    }
  };
  Game.prototype.interactPoi = function (poi) {
    switch (poi.kind) {
      case 'exit':
        if (poi.zoneId) {
          this.enterZone(poi.zoneId, null, {});
          this.sfx('portal');
          this.autosave();
        }
        break;
      case 'dungeon':
        this.enterDungeon({
          theme: poi.theme, floors: poi.floors, level: poi.level
        });
        break;
      case 'stairs-down':
        if (this.state.dungeon) {
          this.loadDungeonFloor(this.state.dungeon.floor + 1);
          this.showBanner('地城第 ' + this.state.dungeon.floor + ' 層',
            this.state.dungeon.floor >= this.state.dungeon.floors
              ? '首領就在這一層!' : '越深越危險,也越有寶藏。');
          this.sfx('portal');
          this.autosave();
        }
        break;
      case 'dungeon-exit':
        if (this.state.dungeon && this.state.dungeon.floor > 1) {
          this.loadDungeonFloor(this.state.dungeon.floor - 1);
          this.showBanner('地城第 ' + this.state.dungeon.floor + ' 層', '');
        } else {
          this.exitDungeon(false);
        }
        break;
      case 'chest':
        this.openChestUi(poi);
        break;
      case 'gather':
        if (poi.cooldown > 0) {
          this.toast(poi.name + ' 還在再生中…', 'info');
        } else {
          poi.cooldown = 45;
          this.gatherUi();
        }
        break;
      case 'shop':
        this.openShop(poi.shopId || poi.id, null);
        break;
      case 'inn':
        this.restAtInn({ name: poi.name }, int(poi.cost, 20));
        break;
      default:
        if (poi.name) this.toast(poi.name + (poi.desc ? ':' + poi.desc : ''), 'info');
        break;
    }
  };
  Game.prototype.openChestUi = function (poi) {
    if (poi.opened) {
      this.toast('寶箱已經空了', 'info');
      return;
    }
    poi.opened = true;
    this.state.stats.chestsOpened++;
    var result = call(RPG.openChest, null, poi.chestData || poi, this.state.char, this.rng);
    var items = [];
    var gold = 0;
    if (Array.isArray(result)) items = result;
    else if (isObj(result)) {
      items = arr(result.items);
      gold = int(result.gold, 0);
    }
    if (!items.length && !gold) {
      gold = Math.round(rngRange(this.rng, 40, 120) * (1 + int(poi.level, 1) * 0.25));
      var generated = call(RPG.generateLoot, null, {
        level: int(poi.level, charLevel(this.state.char)),
        rng: this.rng, rarityBoost: 1
      });
      if (Array.isArray(generated)) items = generated;
      else if (isObj(generated)) items = [generated];
    }
    var self = this;
    if (gold > 0) {
      this.state.char.gold = charGold(this.state.char) + gold;
      this.state.stats.goldEarned += gold;
      this.toast('🎁 寶箱:獲得 ' + formatGold(gold) + ' 金幣', 'loot');
    }
    items.forEach(function (item) { self.addItemUi(item); });
    this.emitParticles(poi.x, poi.y, 'loot', 26);
    this.sfx('chest');
    this.checkAchievementsUi();
    this.updateHud();
  };

  // ---------- 渲染 ----------
  Game.prototype.render = function () {
    var ctx = this.ctx;
    if (!ctx) return;
    var w = this.canvas.width;
    var h = this.canvas.height;
    ctx.save();
    ctx.scale(this.dpr || 1, this.dpr || 1);
    if (this.state.screen !== 'game' || !this.state.char) {
      // 標題/創角背景:漸層 + 星點
      var grad = ctx.createLinearGradient(0, 0, 0, this.viewH);
      grad.addColorStop(0, '#1c2a44');
      grad.addColorStop(1, '#0d1119');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, this.viewW, this.viewH);
      ctx.fillStyle = 'rgba(255,255,255,.55)';
      for (var i = 0; i < 70; i++) {
        var sx = (i * 137.5) % this.viewW;
        var sy = (i * 89.3) % (this.viewH * 0.7);
        ctx.fillRect(sx, sy, 2, 2);
      }
      ctx.restore();
      return;
    }
    var shakeX = 0, shakeY = 0;
    if (this.shake > 0 && this.state.settings.screenShake) {
      shakeX = rngRange(this.rng, -1, 1) * this.shake * 9;
      shakeY = rngRange(this.rng, -1, 1) * this.shake * 9;
    }
    ctx.translate(shakeX, shakeY);
    var view = this.buildView();
    var rendered = false;
    if (RPG.render && typeof RPG.render.drawWorld === 'function') {
      var result = call(RPG.render.drawWorld, null, ctx, view);
      rendered = result !== null && result !== false;
    }
    if (!rendered) this.drawWorldFallback(ctx, view);
    // 浮動文字 (後備層,render 模組未接管時)
    this.drawFloaters(ctx);
    // 晝夜光照覆蓋
    this.drawLighting(ctx);
    // 受傷紅閃
    if (this.hurtFlash > 0) {
      ctx.fillStyle = 'rgba(198,40,40,' + (clamp01(this.hurtFlash) * 0.28) + ')';
      ctx.fillRect(-20, -20, this.viewW + 40, this.viewH + 40);
    }
    ctx.restore();
    void w; void h;
    this.drawMinimap();
  };
  Game.prototype.buildView = function () {
    var cam = this.cameraPos();
    return {
      camera: this.camera || { x: cam.x, y: cam.y },
      camX: cam.x, camY: cam.y,
      width: this.viewW, height: this.viewH,
      tileSize: TILE * this.zoom, zoom: this.zoom,
      map: this.map, mapW: this.mapW, mapH: this.mapH,
      obstacles: this.obstacles,
      zone: zoneById(this.state.zoneId), zoneId: this.state.zoneId,
      dungeon: this.state.dungeon,
      player: Object.assign({}, this.state.player, {
        char: this.state.char, icon: classIcon(charClassId(this.state.char)),
        name: charName(this.state.char), hp: charHp(this.state.char),
        maxHp: this.state.char.maxHp
      }),
      enemies: this.enemies, npcs: this.npcs, pois: this.pois,
      drops: this.drops, companions: this.companions,
      target: this.target, particles: this.particles,
      explored: this.explored, traps: this.traps || [],
      clock: obj(this.state.world).clock,
      weather: obj(this.state.world).weather,
      time: nowMs() / 1000
    };
  };
  Game.prototype.drawLighting = function (ctx) {
    var clock = obj(this.state.world).clock;
    var light = call(RPG.lightLevel, null, clock);
    if (!isNum(light)) {
      if (this.state.dungeon) light = 0.45;
      else if (!clock) light = 1;
      else {
        var hour = int(clock.hour, 12) + int(clock.minute, 0) / 60;
        if (hour >= 7 && hour <= 17) light = 1;
        else if (hour > 17 && hour < 20) light = 1 - (hour - 17) / 3 * 0.55;
        else if (hour >= 20 || hour < 5) light = 0.42;
        else light = 0.42 + (hour - 5) / 2 * 0.58;
      }
    }
    var darkness = clamp01(1 - light) * 0.62;
    if (darkness <= 0.01) return;
    ctx.fillStyle = 'rgba(8,12,34,' + darkness + ')';
    ctx.fillRect(-20, -20, this.viewW + 40, this.viewH + 40);
    // 玩家周圍光暈
    var center = this.worldToScreen(this.state.player.x, this.state.player.y);
    var radius = TILE * this.zoom * (this.state.dungeon ? 5 : 6.5);
    var grad = ctx.createRadialGradient(
      center.x, center.y, radius * 0.25, center.x, center.y, radius);
    grad.addColorStop(0, 'rgba(255,213,120,' + (darkness * 0.5) + ')');
    grad.addColorStop(1, 'rgba(255,213,120,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(center.x, center.y, radius, 0, Math.PI * 2);
    ctx.fill();
  };
  Game.prototype.drawFloaters = function (ctx) {
    var self = this;
    ctx.textAlign = 'center';
    this.floaters.forEach(function (f) {
      var pos = self.worldToScreen(f.x, f.y);
      var alpha = clamp01(1 - f.t / f.life);
      ctx.globalAlpha = alpha;
      ctx.font = (f.big ? '800 19px' : '700 14px') + ' sans-serif';
      ctx.fillStyle = f.color;
      ctx.strokeStyle = 'rgba(0,0,0,.75)';
      ctx.lineWidth = 3;
      ctx.strokeText(f.text, pos.x, pos.y);
      ctx.fillText(f.text, pos.x, pos.y);
    });
    ctx.globalAlpha = 1;
  };
  Game.prototype.zonePalette = function () {
    var zone = zoneById(this.state.zoneId) || {};
    if (this.state.dungeon) {
      return { ground: '#2b2f3a', groundAlt: '#262a34', wall: '#454b5c', accent: '#7986cb' };
    }
    var palettes = {
      town: { ground: '#7a9a5b', groundAlt: '#719154', wall: '#8d6e63', accent: '#ffd54f' },
      city: { ground: '#8a8f7a', groundAlt: '#7f8470', wall: '#6d6d6d', accent: '#ffd54f' },
      field: { ground: '#6f9e52', groundAlt: '#67944b', wall: '#4e6b3a', accent: '#c5e1a5' },
      forest: { ground: '#46684a', groundAlt: '#3f5f43', wall: '#2e4a33', accent: '#a5d6a7' },
      desert: { ground: '#d9b878', groundAlt: '#cfae6b', wall: '#a9824f', accent: '#ffe082' },
      snow: { ground: '#dfe9f2', groundAlt: '#d2e0ec', wall: '#90a4ae', accent: '#b3e5fc' },
      cave: { ground: '#3a3f4a', groundAlt: '#343945', wall: '#565d6e', accent: '#90caf9' },
      dungeon: { ground: '#2b2f3a', groundAlt: '#262a34', wall: '#454b5c', accent: '#7986cb' },
      coast: { ground: '#c9bd8f', groundAlt: '#bdb181', wall: '#5d8aa8', accent: '#80deea' },
      mountain: { ground: '#7d8471', groundAlt: '#727a66', wall: '#5a6055', accent: '#cfd8dc' }
    };
    return palettes[zone.type] || palettes.field;
  };
  Game.prototype.drawWorldFallback = function (ctx, view) {
    var palette = this.zonePalette();
    var scale = TILE * this.zoom;
    var cam = this.cameraPos();
    var halfW = this.viewW / 2 / scale + 1;
    var halfH = this.viewH / 2 / scale + 1;
    var minX = Math.max(0, Math.floor(cam.x - halfW));
    var maxX = Math.min(this.mapW - 1, Math.ceil(cam.x + halfW));
    var minY = Math.max(0, Math.floor(cam.y - halfH));
    var maxY = Math.min(this.mapH - 1, Math.ceil(cam.y + halfH));
    ctx.fillStyle = '#141a26';
    ctx.fillRect(-20, -20, this.viewW + 40, this.viewH + 40);
    var x, y, pos;
    for (y = minY; y <= maxY; y++) {
      for (x = minX; x <= maxX; x++) {
        pos = this.worldToScreen(x, y);
        var explored = !this.state.dungeon || !this.explored ||
          this.explored[x + ',' + y];
        if (!explored) {
          ctx.fillStyle = '#0a0d14';
          ctx.fillRect(pos.x, pos.y, scale + 1, scale + 1);
          continue;
        }
        ctx.fillStyle = (x + y) % 2 === 0 ? palette.ground : palette.groundAlt;
        ctx.fillRect(pos.x, pos.y, scale + 1, scale + 1);
        if (this.obstacles[x + ',' + y]) {
          ctx.fillStyle = palette.wall;
          ctx.fillRect(pos.x + 2, pos.y + 2, scale - 4, scale - 4);
          ctx.fillStyle = 'rgba(255,255,255,.14)';
          ctx.fillRect(pos.x + 2, pos.y + 2, scale - 4, 4);
        }
      }
    }
    var self = this;
    // 陷阱 (已偵測)
    arr(this.traps).forEach(function (trap) {
      if (!trap.detected || trap.triggered || trap.disarmed) return;
      var p = self.worldToScreen(trap.x, trap.y);
      ctx.font = Math.round(scale * 0.7) + 'px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('⚠️', p.x, p.y + scale * 0.25);
    });
    // POI
    this.pois.forEach(function (poi) {
      var p = self.worldToScreen(poi.x, poi.y);
      var icons = {
        exit: '🚪', dungeon: '🏰', 'stairs-down': '⬇️', 'dungeon-exit': '⬆️',
        chest: poi.opened ? '📭' : '🎁', gather: poi.icon || '🌿',
        shop: '🛒', inn: '🛏️', poi: '✦'
      };
      ctx.font = Math.round(scale * 0.85) + 'px sans-serif';
      ctx.textAlign = 'center';
      var bob = Math.sin(nowMs() / 350 + poi.x) * 2;
      ctx.fillText(icons[poi.kind] || '✦', p.x, p.y + bob);
      if (poi.kind === 'exit' || poi.kind === 'dungeon') {
        ctx.font = '700 11px sans-serif';
        ctx.fillStyle = '#fff';
        ctx.strokeStyle = 'rgba(0,0,0,.8)';
        ctx.lineWidth = 3;
        ctx.strokeText(poi.name || '', p.x, p.y - scale * 0.55);
        ctx.fillText(poi.name || '', p.x, p.y - scale * 0.55);
      }
    });
    // 掉落
    this.drops.forEach(function (drop) {
      var p = self.worldToScreen(drop.x, drop.y);
      var bob = Math.sin(nowMs() / 280 + drop.x * 3) * 3;
      ctx.font = Math.round(scale * 0.72) + 'px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(drop.gold > 0 ? '🪙' : itemIcon(drop.item), p.x, p.y + bob);
      if (drop.item && rarityInfo(itemRarity(drop.item)).rank >= 3) {
        ctx.strokeStyle = rarityInfo(itemRarity(drop.item)).color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y - scale * 0.25, scale * 0.42, 0, Math.PI * 2);
        ctx.stroke();
      }
    });
    // NPC
    this.npcs.forEach(function (npc) {
      self.drawActor(ctx, npc.x, npc.y, str(npc.icon, '🧑'), npc.name, null);
      var marker = self.npcQuestMarker(npc);
      if (marker) {
        var p = self.worldToScreen(npc.x, npc.y);
        ctx.font = '900 20px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = marker === '!' ? '#ffd54f' : '#a5d6a7';
        ctx.strokeStyle = 'rgba(0,0,0,.85)';
        ctx.lineWidth = 4;
        var bobY = Math.sin(nowMs() / 300) * 3;
        ctx.strokeText(marker, p.x, p.y - scale * 0.95 + bobY);
        ctx.fillText(marker, p.x, p.y - scale * 0.95 + bobY);
      }
    });
    // 同伴
    this.companions.forEach(function (comp) {
      self.drawActor(ctx, comp.x, comp.y, classIcon(charClassId(comp.char)),
        charName(comp.char), {
          cur: charHp(comp.char), max: comp.char.maxHp || derived(comp.char).maxHp
        });
    });
    // 敵人
    this.enemies.forEach(function (enemy) {
      if (enemy.hp <= 0 && enemy.deathT == null) return;
      var alpha = enemy.hp <= 0 ? clamp01((enemy.deathT || 0) / 0.6) : 1;
      ctx.globalAlpha = alpha;
      self.drawActor(ctx, enemy.x, enemy.y, enemy.icon, enemy.name, {
        cur: Math.max(0, enemy.hp), max: enemy.maxHp
      }, enemy);
      ctx.globalAlpha = 1;
      if (self.target === enemy && enemy.hp > 0) {
        var p = self.worldToScreen(enemy.x, enemy.y);
        ctx.strokeStyle = '#ef5350';
        ctx.lineWidth = 2.5;
        var r = scale * 0.55 + Math.sin(nowMs() / 160) * 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y - scale * 0.2, r, 0, Math.PI * 2);
        ctx.stroke();
      }
    });
    // 玩家
    var p = this.state.player;
    if (this.dodgeT > 0) {
      ctx.globalAlpha = 0.45;
      this.drawActor(ctx, p.x - this.dodgeDir.x * 0.5, p.y - this.dodgeDir.y * 0.5,
        classIcon(charClassId(this.state.char)), '', null);
      ctx.globalAlpha = 1;
    }
    this.drawActor(ctx, p.x, p.y, classIcon(charClassId(this.state.char)),
      charName(this.state.char), null, null, true);
    // 點擊移動標記
    if (this.clickTarget) {
      var cp = this.worldToScreen(this.clickTarget.x, this.clickTarget.y);
      ctx.strokeStyle = 'rgba(255,213,79,.9)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, 8 + Math.sin(nowMs() / 150) * 2, 0, Math.PI * 2);
      ctx.stroke();
    }
    void view;
  };
  Game.prototype.drawActor = function (ctx, wx, wy, icon, name, hp, enemy, isPlayer) {
    var scale = TILE * this.zoom;
    var pos = this.worldToScreen(wx, wy);
    // 影子
    ctx.fillStyle = 'rgba(0,0,0,.32)';
    ctx.beginPath();
    ctx.ellipse(pos.x, pos.y + scale * 0.32, scale * 0.34, scale * 0.13, 0, 0, Math.PI * 2);
    ctx.fill();
    var size = enemy && enemy.boss ? scale * 1.5 : scale * 0.95;
    ctx.font = Math.round(size) + 'px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(icon || '🧑', pos.x, pos.y - scale * 0.12);
    ctx.textBaseline = 'alphabetic';
    if (name) {
      ctx.font = (isPlayer ? '800 ' : '700 ') + '11px sans-serif';
      ctx.fillStyle = isPlayer ? '#ffd54f' : (enemy && enemy.elite ? '#ffb74d' : '#ffffff');
      ctx.strokeStyle = 'rgba(0,0,0,.85)';
      ctx.lineWidth = 3;
      var label = name + (enemy ? ' Lv.' + enemy.level : '');
      ctx.strokeText(label, pos.x, pos.y - scale * 0.72);
      ctx.fillText(label, pos.x, pos.y - scale * 0.72);
    }
    if (hp && hp.max > 0 && hp.cur < hp.max) {
      var barW = scale * 1.05;
      var barX = pos.x - barW / 2;
      var barY = pos.y - scale * 0.62;
      ctx.fillStyle = 'rgba(0,0,0,.65)';
      ctx.fillRect(barX, barY, barW, 5);
      ctx.fillStyle = hpBarColor(hp.cur, hp.max);
      ctx.fillRect(barX, barY, barW * pct(hp.cur, hp.max), 5);
    }
    // 狀態圖示
    var statuses = enemy ? arr(enemy.statuses) : [];
    if (statuses.length) {
      ctx.font = '12px sans-serif';
      var text = statuses.slice(0, 3).map(function (s) {
        return statusIcon(isObj(s) ? s.id : s);
      }).join('');
      ctx.fillText(text, pos.x, pos.y - scale * 0.88);
    }
  };
  Game.prototype.drawMinimap = function () {
    if (!this.minimap || this.state.screen !== 'game') return;
    if (!this.state.settings.showMinimap) return;
    var ctx = this.minimap.getContext ? this.minimap.getContext('2d') : null;
    if (!ctx) return;
    var size = this.minimap.width;
    var view = this.buildView();
    if (RPG.render && typeof RPG.render.drawMinimap === 'function') {
      var result = call(RPG.render.drawMinimap, null, ctx, view, size);
      if (result !== null && result !== false) return;
    }
    var sx = size / this.mapW;
    var sy = size / this.mapH;
    ctx.fillStyle = 'rgba(10,16,12,.92)';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = 'rgba(255,255,255,.28)';
    for (var key in this.obstacles) {
      if (!hasOwn(this.obstacles, key)) continue;
      var parts = key.split(',');
      ctx.fillRect(Number(parts[0]) * sx, Number(parts[1]) * sy,
        Math.max(1.5, sx), Math.max(1.5, sy));
    }
    var self = this;
    function dot(x, y, color, r) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x * sx, y * sy, r || 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
    this.pois.forEach(function (poi) {
      dot(poi.x, poi.y, poi.kind === 'chest' ? '#ffd54f' : '#90caf9', 3);
    });
    this.npcs.forEach(function (npc) {
      dot(npc.x, npc.y, self.npcQuestMarker(npc) ? '#ffd54f' : '#a5d6a7', 2.8);
    });
    this.enemies.forEach(function (enemy) {
      if (enemy.hp > 0) dot(enemy.x, enemy.y, enemy.boss ? '#ff1744' : '#ef5350', enemy.boss ? 4 : 2.5);
    });
    this.companions.forEach(function (comp) { dot(comp.x, comp.y, '#80cbc4', 2.8); });
    var p = this.state.player;
    dot(p.x, p.y, '#ffffff', 4);
    ctx.strokeStyle = '#ffd54f';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(p.x * sx, p.y * sy, 5.5, 0, Math.PI * 2);
    ctx.stroke();
  };

  // ---------- 清理 ----------
  Game.prototype.destroy = function () {
    if (this.destroyed) return;
    this.destroyed = true;
    this.autosave();
    if (this.rafId != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
    this.listeners.forEach(function (entry) {
      try { entry[0].removeEventListener(entry[1], entry[2], entry[3]); }
      catch (e) { /* 忽略 */ }
    });
    this.listeners = [];
    this.stopMusic();
    if (this.audio && typeof this.audio.destroy === 'function') {
      call(this.audio.destroy.bind(this.audio), null);
    }
    if (activeGame === this) activeGame = null;
  };

  // ============================================================
  // 對外 API
  // ============================================================
  function openApp(args, win) {
    if (activeGame && !activeGame.destroyed) {
      if (activeGame.win && activeGame.win.focus) {
        call(activeGame.win.focus.bind(activeGame.win), null);
      }
      return activeGame;
    }
    var game = new Game(win, args);
    activeGame = game;
    if (args && args.newGame) {
      game.beginNewGame({
        name: args.name || randomName(), classId: args.classId,
        difficulty: args.difficulty
      });
    } else if (args && args.continueGame) {
      game.continueGame();
    }
    return game;
  }
  RPG.ui = {
    open: openApp,
    createGameState: createGameState,
    startNewGame: startNewGame,
    buildSaveData: buildSaveData,
    restoreSaveData: restoreSaveData,
    moduleStatus: moduleStatus,
    _test: {
      keybindMap: keybindMap,
      keybindDefs: KEYBIND_DEFS,
      actionKeysLabel: actionKeysLabel,
      formatPlayTime: formatPlayTime,
      formatGold: formatGold,
      hpBarColor: hpBarColor,
      mpBarColor: mpBarColor,
      xpBarColor: xpBarColor,
      barWidthPct: barWidthPct,
      sortModes: sortModes,
      sortModeLabel: sortModeLabel,
      randomName: randomName,
      validateName: validateName,
      defaultSettings: defaultSettings,
      normalizeSettings: normalizeSettings,
      classList: classList,
      zoneList: zoneList,
      difficultyList: difficultyList,
      xpProgress: xpProgress,
      xpForLevel: xpForLevel,
      escapeHtml: escapeHtml,
      clamp: clamp,
      pct: pct,
      tutorialSteps: tutorialSteps,
      saveSummaryText: saveSummaryText,
      emptyStats: emptyStats,
      checkAchievementsLocal: checkAchievementsLocal,
      missingModules: missingModules
    }
  };

  // 註冊 app (僅瀏覽器 + KOS.registerApp 存在時)
  if (typeof document !== 'undefined' && KOS.registerApp) {
    KOS.registerApp({
      id: 'rpg',
      name: 'WhiskyBoss RPG',
      icon: '⚔️',
      category: '遊戲',
      width: 1100,
      height: 720,
      single: true,
      open: function (args, win) { return openApp(args, win); }
    });
  }
})();
