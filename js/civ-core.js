/* WhiskyBoss Everything #1002 — civ 模組核心引擎 (civ-core.js)
 * 4X 大戰略：遊戲建立、回合引擎、經濟、計分、勝利、顧問、人口統計、存讀檔。
 * Headless 可載入（無 DOM）；其他 civ 子模組（data/map/city/units/tech/
 * diplomacy/religion/ai）皆於呼叫時以 typeof 守衛存取，缺席時以內建
 * fallback 運作，僅有 data+map（甚至全缺）也能建立基本遊戲。
 * 座標：axial q,r；tile index = r*w+q。所有玩家可見字串為 zh-TW。
 * 模擬數值（人口、軍事力等）為遊戲示意，非真實統計。
 */
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var civ = KOS.civ || (KOS.civ = {});

  /* ================= 通用工具 ================= */

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function clamp01(v) { return clamp(isNum(v) ? v : 0, 0, 1); }
  function round2(v) { return Math.round((isNum(v) ? v : 0) * 100) / 100; }
  function round1(v) { return Math.round((isNum(v) ? v : 0) * 10) / 10; }
  function intOr(v, d) { return isNum(v) ? Math.floor(v) : d; }
  function strOr(v, d) { return (typeof v === 'string' && v.length) ? v : d; }
  function arrOr(v) { return Array.isArray(v) ? v : []; }
  function objOr(v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }
  function has(obj, key) {
    return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  }
  function keysOf(obj) { return obj ? Object.keys(obj) : []; }
  function countKeys(obj) { return keysOf(obj).length; }
  function sum(arr, fn) {
    var s = 0;
    for (var i = 0; i < arr.length; i++) s += fn ? fn(arr[i], i) : arr[i];
    return s;
  }
  function avg(arr, fn) { return arr.length ? sum(arr, fn) / arr.length : 0; }
  function median(arr) {
    if (!arr.length) return 0;
    var s = arr.slice().sort(function (a, b) { return a - b; });
    var m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function unique(arr) {
    var seen = {}, out = [];
    for (var i = 0; i < arr.length; i++) {
      var k = String(arr[i]);
      if (!seen[k]) { seen[k] = true; out.push(arr[i]); }
    }
    return out;
  }
  function shuffleWith(arr, rand) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rand() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function pickWeighted(items, weightFn, rand) {
    var total = 0, i;
    for (i = 0; i < items.length; i++) total += Math.max(0, weightFn(items[i]));
    if (total <= 0) return items.length ? items[0] : null;
    var roll = rand() * total;
    for (i = 0; i < items.length; i++) {
      roll -= Math.max(0, weightFn(items[i]));
      if (roll <= 0) return items[i];
    }
    return items[items.length - 1];
  }
  function deepClone(v) {
    if (v === null || typeof v !== 'object') return v;
    return JSON.parse(JSON.stringify(v));
  }
  function nowMs() {
    return (typeof Date !== 'undefined' && Date.now) ? Date.now() : 0;
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function formatInt(n) {
    var neg = n < 0;
    var s = String(Math.abs(Math.round(isNum(n) ? n : 0)));
    var out = '';
    while (s.length > 3) {
      out = ',' + s.slice(s.length - 3) + out;
      s = s.slice(0, s.length - 3);
    }
    return (neg ? '-' : '') + s + out;
  }
  function formatSigned(n) {
    var v = round1(n);
    return (v > 0 ? '+' : '') + v;
  }

  /* ================= 確定性 RNG =================
   * game.rngState 為 uint32；civ.rng(game) 推進狀態並回傳 [0,1)。
   * 相同 seed + 相同操作序列 => 相同結果（存檔可重現）。 */

  function hashSeed(seed) {
    if (isNum(seed)) return (Math.floor(Math.abs(seed)) >>> 0) || 1;
    var s = String(seed === undefined || seed === null ? 'kavalan' : seed);
    var h = 2166136261 >>> 0;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h || 1;
  }
  function rngNext(state) {
    var x = (state >>> 0) || 1;
    x ^= x << 13; x >>>= 0;
    x ^= x >> 17;
    x ^= x << 5; x >>>= 0;
    return x >>> 0;
  }
  civ.hashSeed = hashSeed;
  civ.rng = function (game) {
    if (!game || typeof game !== 'object') {
      /* 無 game 時退化為非確定性（僅供 UI 雜用） */
      return Math.random();
    }
    if (!isNum(game.rngState)) game.rngState = hashSeed(game.seed);
    game.rngState = rngNext(game.rngState);
    return game.rngState / 4294967296;
  };
  civ.rngInt = function (game, lo, hi) {
    if (hi < lo) { var t = lo; lo = hi; hi = t; }
    return lo + Math.floor(civ.rng(game) * (hi - lo + 1));
  };
  civ.rngRange = function (game, lo, hi) {
    return lo + civ.rng(game) * (hi - lo);
  };
  civ.rngChance = function (game, p) {
    return civ.rng(game) < clamp01(p);
  };
  civ.rngPick = function (game, arr) {
    if (!arr || !arr.length) return null;
    return arr[Math.floor(civ.rng(game) * arr.length)];
  };
  civ.rngShuffle = function (game, arr) {
    return shuffleWith(arr || [], function () { return civ.rng(game); });
  };
  /* 獨立串流 RNG（地圖生成等，不污染 game 狀態） */
  function makeStreamRng(seed) {
    var state = hashSeed(seed);
    var fn = function () {
      state = rngNext(state);
      return state / 4294967296;
    };
    fn.int = function (lo, hi) { return lo + Math.floor(fn() * (hi - lo + 1)); };
    fn.pick = function (arr) { return arr.length ? arr[Math.floor(fn() * arr.length)] : null; };
    fn.chance = function (p) { return fn() < p; };
    fn.shuffle = function (arr) { return shuffleWith(arr, fn); };
    return fn;
  }
  civ.makeRng = makeStreamRng;

  /* ================= 六角格數學（axial） ================= */

  var DIRS = [
    { q: 1, r: 0, name: '東' },
    { q: 1, r: -1, name: '東北' },
    { q: 0, r: -1, name: '西北' },
    { q: -1, r: 0, name: '西' },
    { q: -1, r: 1, name: '西南' },
    { q: 0, r: 1, name: '東南' }
  ];
  civ.HEX_DIRS = DIRS;
  civ.hexDistance = function (aq, ar, bq, br) {
    var dq = aq - bq, dr = ar - br;
    return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
  };
  civ.hexNeighbors = function (q, r) {
    var out = [];
    for (var i = 0; i < 6; i++) out.push({ q: q + DIRS[i].q, r: r + DIRS[i].r });
    return out;
  };
  civ.hexRing = function (cq, cr, radius) {
    var out = [];
    if (radius <= 0) return [{ q: cq, r: cr }];
    var q = cq + DIRS[4].q * radius;
    var r = cr + DIRS[4].r * radius;
    for (var side = 0; side < 6; side++) {
      for (var step = 0; step < radius; step++) {
        out.push({ q: q, r: r });
        q += DIRS[side].q;
        r += DIRS[side].r;
      }
    }
    return out;
  };
  civ.hexSpiral = function (cq, cr, radius) {
    var out = [{ q: cq, r: cr }];
    for (var rad = 1; rad <= radius; rad++) {
      var ring = civ.hexRing(cq, cr, rad);
      for (var i = 0; i < ring.length; i++) out.push(ring[i]);
    }
    return out;
  };
  civ.hexLine = function (aq, ar, bq, br) {
    var n = civ.hexDistance(aq, ar, bq, br);
    var out = [];
    if (n === 0) return [{ q: aq, r: ar }];
    function cubeRound(q, r) {
      var x = q, z = r, y = -x - z;
      var rx = Math.round(x), ry = Math.round(y), rz = Math.round(z);
      var dx = Math.abs(rx - x), dy = Math.abs(ry - y), dz = Math.abs(rz - z);
      if (dx > dy && dx > dz) rx = -ry - rz;
      else if (dy > dz) ry = -rx - rz;
      else rz = -rx - ry;
      return { q: rx, r: rz };
    }
    for (var i = 0; i <= n; i++) {
      var t = i / n;
      out.push(cubeRound(aq + (bq - aq) * t, ar + (br - ar) * t));
    }
    return out;
  };
  civ.directionName = function (aq, ar, bq, br) {
    var dq = bq - aq, dr = br - ar;
    if (dq === 0 && dr === 0) return '原地';
    var angle = Math.atan2(dr + dq / 2, dq * 0.866);
    var names = ['東', '東南', '西南', '西', '西北', '東北'];
    var idx = Math.round(angle / (Math.PI / 3));
    return names[((idx % 6) + 6) % 6];
  };

  /* ================= 基礎常數 ================= */

  civ.YIELD_KEYS = ['food', 'production', 'gold', 'science', 'culture', 'faith'];
  civ.YIELD_NAMES = {
    food: '食物', production: '生產力', gold: '金幣',
    science: '科學', culture: '文化', faith: '信仰',
    tourism: '觀光', amenities: '宜居度', housing: '住房'
  };
  civ.VICTORY_TYPES = ['domination', 'science', 'culture', 'religion', 'diplomatic', 'score'];
  civ.VICTORY_NAMES = {
    domination: '征服勝利', science: '科學勝利', culture: '文化勝利',
    religion: '宗教勝利', diplomatic: '外交勝利', score: '分數勝利'
  };
  civ.SPEEDS = {
    online: { id: 'online', name: '線上速度', costMult: 0.5, turnLimit: 250 },
    quick: { id: 'quick', name: '快速', costMult: 0.67, turnLimit: 330 },
    standard: { id: 'standard', name: '標準', costMult: 1, turnLimit: 500 },
    epic: { id: 'epic', name: '史詩', costMult: 1.5, turnLimit: 750 },
    marathon: { id: 'marathon', name: '馬拉松', costMult: 3, turnLimit: 1500 }
  };
  civ.MAP_TYPES = [
    { id: 'continents', name: '大陸' },
    { id: 'pangaea', name: '盤古大陸' },
    { id: 'archipelago', name: '群島' },
    { id: 'islands', name: '島嶼鏈' },
    { id: 'inland_sea', name: '內海' },
    { id: 'lakes', name: '湖區' },
    { id: 'highlands', name: '高地' },
    { id: 'fractal', name: '碎形' }
  ];
  /* 地形/地貌基礎產出（data 模組可覆寫 civ.TERRAIN_YIELDS） */
  if (!civ.TERRAIN_YIELDS) {
    civ.TERRAIN_YIELDS = {
      grassland: { food: 2, production: 0 },
      plains: { food: 1, production: 1 },
      desert: { food: 0, production: 0 },
      tundra: { food: 1, production: 0 },
      snow: { food: 0, production: 0 },
      coast: { food: 1, production: 0, gold: 1 },
      ocean: { food: 1, production: 0 },
      lake: { food: 2, production: 0, gold: 1 },
      mountain: { food: 0, production: 0 }
    };
  }
  if (!civ.FEATURE_YIELDS) {
    civ.FEATURE_YIELDS = {
      forest: { production: 1 },
      jungle: { food: 1 },
      marsh: { food: 1 },
      floodplains: { food: 3 },
      oasis: { food: 3, gold: 1 },
      reef: { food: 1, production: 1 },
      ice: {},
      geothermal: { science: 2 },
      volcanic_soil: { food: 2, production: 1 }
    };
  }
  civ.TERRAIN_NAMES = {
    grassland: '草原', plains: '平原', desert: '沙漠', tundra: '苔原',
    snow: '雪地', coast: '海岸', ocean: '海洋', lake: '湖泊', mountain: '山脈'
  };
  civ.FEATURE_NAMES = {
    forest: '森林', jungle: '雨林', marsh: '沼澤', floodplains: '氾濫平原',
    oasis: '綠洲', reef: '珊瑚礁', ice: '冰層', geothermal: '地熱裂縫',
    volcanic_soil: '火山土壤'
  };
  civ.isWaterTerrain = function (terrain) {
    return terrain === 'coast' || terrain === 'ocean' || terrain === 'lake';
  };
  civ.isLandTile = function (tile) {
    return !!tile && !civ.isWaterTerrain(tile.terrain) && tile.terrain !== 'mountain';
  };
  civ.isPassableTile = function (tile) {
    return !!tile && tile.terrain !== 'mountain';
  };

  /* ================= Fallback 資料表 =================
   * data 模組（civ-data.js）載入後會以完整表格取代；此處僅在缺席時
   * 提供足以運作的最小表格，且不覆寫已存在的表格。 */

  function setIfAbsent(name, value) {
    if (!civ[name] || (Array.isArray(civ[name]) && !civ[name].length)) civ[name] = value;
  }

  setIfAbsent('ERAS', [
    { id: 'ancient', name: '遠古時代', index: 0 },
    { id: 'classical', name: '古典時代', index: 1 },
    { id: 'medieval', name: '中古時代', index: 2 },
    { id: 'renaissance', name: '文藝復興時代', index: 3 },
    { id: 'industrial', name: '工業時代', index: 4 },
    { id: 'modern', name: '現代', index: 5 },
    { id: 'atomic', name: '原子時代', index: 6 },
    { id: 'information', name: '資訊時代', index: 7 },
    { id: 'future', name: '未來時代', index: 8 }
  ]);
  setIfAbsent('MAP_SIZES', [
    { id: 'duel', name: '決鬥', w: 44, h: 26, players: 2, cityStates: 3 },
    { id: 'tiny', name: '微型', w: 60, h: 38, players: 4, cityStates: 6 },
    { id: 'small', name: '小型', w: 74, h: 46, players: 6, cityStates: 9 },
    { id: 'standard', name: '標準', w: 84, h: 54, players: 8, cityStates: 12 },
    { id: 'large', name: '大型', w: 96, h: 60, players: 10, cityStates: 15 },
    { id: 'huge', name: '巨大', w: 106, h: 66, players: 12, cityStates: 18 }
  ]);
  setIfAbsent('DIFFICULTIES', [
    { id: 'settler', name: '拓荒者', aiYieldBonus: -0.2, aiCombatBonus: -2, playerYieldBonus: 0.2, aiExtraUnits: [], playerGold: 100, barbarianStrength: -2 },
    { id: 'chieftain', name: '酋長', aiYieldBonus: -0.1, aiCombatBonus: -1, playerYieldBonus: 0.1, aiExtraUnits: [], playerGold: 50, barbarianStrength: -1 },
    { id: 'warlord', name: '軍閥', aiYieldBonus: 0, aiCombatBonus: 0, playerYieldBonus: 0.05, aiExtraUnits: [], playerGold: 25, barbarianStrength: 0 },
    { id: 'prince', name: '王子', aiYieldBonus: 0, aiCombatBonus: 0, playerYieldBonus: 0, aiExtraUnits: [], playerGold: 0, barbarianStrength: 0 },
    { id: 'king', name: '國王', aiYieldBonus: 0.08, aiCombatBonus: 1, playerYieldBonus: 0, aiExtraUnits: ['warrior'], playerGold: 0, barbarianStrength: 1 },
    { id: 'emperor', name: '皇帝', aiYieldBonus: 0.16, aiCombatBonus: 2, playerYieldBonus: 0, aiExtraUnits: ['warrior', 'builder'], playerGold: 0, barbarianStrength: 2 },
    { id: 'immortal', name: '不朽', aiYieldBonus: 0.24, aiCombatBonus: 3, playerYieldBonus: 0, aiExtraUnits: ['settler', 'warrior', 'builder'], playerGold: 0, barbarianStrength: 3 },
    { id: 'deity', name: '神級', aiYieldBonus: 0.32, aiCombatBonus: 4, playerYieldBonus: 0, aiExtraUnits: ['settler', 'settler', 'warrior', 'builder'], playerGold: 0, barbarianStrength: 4 }
  ]);
  setIfAbsent('GOVERNMENTS', [
    { id: 'chiefdom', name: '酋邦', era: 'ancient', slots: { military: 1, economic: 1, diplomatic: 0, wildcard: 0 }, bonus: '首都 +1 宜居度（示意）' },
    { id: 'autocracy', name: '獨裁政體', era: 'classical', slots: { military: 2, economic: 1, diplomatic: 0, wildcard: 1 }, bonus: '首都產出 +10%' },
    { id: 'oligarchy', name: '寡頭政體', era: 'classical', slots: { military: 1, economic: 1, diplomatic: 1, wildcard: 1 }, bonus: '近戰單位戰鬥力 +4' },
    { id: 'classical_republic', name: '古典共和', era: 'classical', slots: { military: 0, economic: 2, diplomatic: 1, wildcard: 1 }, bonus: '宜居度 +1' },
    { id: 'monarchy', name: '君主政體', era: 'medieval', slots: { military: 3, economic: 1, diplomatic: 1, wildcard: 1 }, bonus: '城牆住房 +2' },
    { id: 'merchant_republic', name: '商業共和', era: 'medieval', slots: { military: 1, economic: 2, diplomatic: 1, wildcard: 2 }, bonus: '貿易路線 +2' },
    { id: 'theocracy', name: '神權政體', era: 'medieval', slots: { military: 2, economic: 2, diplomatic: 1, wildcard: 1 }, bonus: '信仰購買單位折扣' },
    { id: 'democracy', name: '民主政體', era: 'modern', slots: { military: 1, economic: 3, diplomatic: 2, wildcard: 2 }, bonus: '貿易路線產出提升' },
    { id: 'communism', name: '共產主義', era: 'modern', slots: { military: 3, economic: 3, diplomatic: 1, wildcard: 1 }, bonus: '生產力 +10%' },
    { id: 'fascism', name: '法西斯主義', era: 'modern', slots: { military: 4, economic: 1, diplomatic: 1, wildcard: 2 }, bonus: '軍事單位戰鬥力 +5' }
  ]);
  setIfAbsent('POLICIES', [
    { id: 'discipline', name: '紀律', slot: 'military', effect: '對抗蠻族戰鬥力 +5' },
    { id: 'survey', name: '勘測', slot: 'military', effect: '偵察單位經驗 +100%' },
    { id: 'god_king', name: '神王', slot: 'economic', effect: '首都 +1 信仰、+1 金幣' },
    { id: 'urban_planning', name: '都市規劃', slot: 'economic', effect: '所有城市 +1 生產力' },
    { id: 'ilkum', name: '徭役', slot: 'economic', effect: '建造者生產 +30%' },
    { id: 'colonization', name: '殖民', slot: 'economic', effect: '拓荒者生產 +50%' },
    { id: 'caravansaries', name: '商隊驛站', slot: 'economic', effect: '貿易路線 +2 金幣' },
    { id: 'bastions', name: '堡壘', slot: 'military', effect: '城市防禦 +6' },
    { id: 'strategos', name: '將軍', slot: 'military', effect: '大將軍點數 +2' },
    { id: 'charismatic_leader', name: '魅力領袖', slot: 'diplomatic', effect: '使節點數 +2' },
    { id: 'diplomatic_league', name: '外交聯盟', slot: 'diplomatic', effect: '首位使節效果加倍' },
    { id: 'inspiration', name: '靈感', slot: 'wildcard', effect: '大科學家點數 +2' },
    { id: 'revelation', name: '啟示', slot: 'wildcard', effect: '大預言家點數 +2' },
    { id: 'literary_tradition', name: '文學傳統', slot: 'wildcard', effect: '大作家點數 +2' }
  ]);

  setIfAbsent('CIVS', [
    { id: 'kavalan', name: '噶瑪蘭', leaderName: '潘賢文', color: '#9bc53d', capital: '新社', cityNames: ['新社', '加禮宛', '哆囉美遠', '打馬煙', '奇武荖', '武暖', '瑪僚', '流流', '番社頭', '珍仔滿力'], ability: '蘭陽平原：河流地塊 +1 食物', startBias: 'river' },
    { id: 'china', name: '中國', leaderName: '秦始皇', color: '#c0392b', capital: '西安', cityNames: ['西安', '北京', '南京', '洛陽', '開封', '成都', '廣州', '杭州', '蘇州', '武漢'], ability: '朝代更迭：尤里卡與靈感加速', startBias: 'plains' },
    { id: 'rome', name: '羅馬', leaderName: '圖拉真', color: '#8e44ad', capital: '羅馬', cityNames: ['羅馬', '奧斯提亞', '安提烏姆', '庫邁', '阿奎萊亞', '拉文納', '米蘭', '那不勒斯', '都靈', '熱那亞'], ability: '所有道路通羅馬：免費道路與貿易站', startBias: 'hills' },
    { id: 'egypt', name: '埃及', leaderName: '克麗奧佩特拉', color: '#d4ac0d', capital: '拉美西斯', cityNames: ['拉美西斯', '底比斯', '孟斐斯', '赫利奧波利斯', '亞歷山卓', '吉薩', '阿拜多斯', '布巴斯提斯', '埃德富', '塞伊斯'], ability: '地中海新娘：國際貿易 +4 金幣', startBias: 'river' },
    { id: 'greece', name: '希臘', leaderName: '伯里克利', color: '#2471a3', capital: '雅典', cityNames: ['雅典', '斯巴達', '科林斯', '底比斯', '阿爾戈斯', '麥加拉', '米利都', '羅德島', '敘拉古', '以弗所'], ability: '城邦聯盟：額外萬能政策槽', startBias: 'coast' },
    { id: 'japan', name: '日本', leaderName: '北條時宗', color: '#e6e6e6', capital: '京都', cityNames: ['京都', '東京', '大阪', '名古屋', '福岡', '札幌', '仙台', '廣島', '神戶', '橫濱'], ability: '明治維新：區域相鄰加成加倍', startBias: 'coast' },
    { id: 'india', name: '印度', leaderName: '甘地', color: '#e67e22', capital: '德里', cityNames: ['德里', '孟買', '班加羅爾', '加爾各答', '清奈', '海德拉巴', '浦那', '齋浦爾', '勒克瑙', '艾哈邁達巴德'], ability: '真理的力量：宗教多樣性帶來信仰', startBias: 'grassland' },
    { id: 'mongolia', name: '蒙古', leaderName: '成吉思汗', color: '#b03a2e', capital: '哈拉和林', cityNames: ['哈拉和林', '烏蘭巴托', '達爾汗', '額爾登特', '科布多', '烏蘭固木', '巴彥洪戈爾', '阿爾拜赫雷', '喬巴山', '賽音山達'], ability: '蒙古騎兵：騎兵戰鬥力提升', startBias: 'plains' },
    { id: 'france', name: '法國', leaderName: '凱薩琳', color: '#2e5aa8', capital: '巴黎', cityNames: ['巴黎', '里昂', '馬賽', '波爾多', '南特', '圖盧茲', '里爾', '斯特拉斯堡', '尼斯', '魯昂'], ability: '凱薩琳的飛行中隊：間諜能力提升', startBias: 'grassland' },
    { id: 'england', name: '英格蘭', leaderName: '維多利亞', color: '#922b21', capital: '倫敦', cityNames: ['倫敦', '曼徹斯特', '利物浦', '利茲', '伯明翰', '紐卡斯爾', '普利茅斯', '布里斯托', '謝菲爾德', '考文垂'], ability: '日不落帝國：跨大陸城市加成', startBias: 'coast' },
    { id: 'aztec', name: '阿茲特克', leaderName: '蒙特蘇馬', color: '#148f77', capital: '特諾奇提特蘭', cityNames: ['特諾奇提特蘭', '特斯科科', '特拉科潘', '特拉特洛爾科', '霍奇米爾科', '阿斯卡波特薩爾科', '庫爾瓦坎', '特奧蒂瓦坎', '喬盧拉', '特拉斯卡拉'], ability: '五個太陽：奢侈品提升戰鬥力', startBias: 'lake' },
    { id: 'nubia', name: '努比亞', leaderName: '阿曼尼托爾', color: '#b7950b', capital: '麥羅埃', cityNames: ['麥羅埃', '納帕塔', '庫爾古斯', '賽伊', '博爾戈爾', '沙納克達赫特', '卡瓦', '普努布斯', '塞德因加', '法拉斯'], ability: '塔塞提：遠程單位生產加速', startBias: 'desert' },
    { id: 'korea', name: '韓國', leaderName: '善德女王', color: '#5dade2', capital: '慶州', cityNames: ['慶州', '首爾', '釜山', '仁川', '大邱', '光州', '大田', '蔚山', '水原', '濟州'], ability: '三國時代：書院科學加成', startBias: 'hills' },
    { id: 'poland', name: '波蘭', leaderName: '雅德維加', color: '#f2f3f4', capital: '克拉科夫', cityNames: ['克拉科夫', '華沙', '格但斯克', '波茲南', '弗羅茨瓦夫', '什切青', '盧布林', '卡托維茲', '比亞韋斯托克', '格丁尼亞'], ability: '黃金自由：軍事政策轉萬能槽', startBias: 'plains' },
    { id: 'spain', name: '西班牙', leaderName: '菲利普二世', color: '#c9a227', capital: '馬德里', cityNames: ['馬德里', '巴塞隆納', '塞維亞', '瓦倫西亞', '薩拉戈薩', '畢爾包', '馬拉加', '穆爾西亞', '帕爾馬', '拉斯帕爾馬斯'], ability: '寶藏船隊：跨大陸貿易加成', startBias: 'coast' },
    { id: 'russia', name: '俄羅斯', leaderName: '彼得大帝', color: '#7d6608', capital: '聖彼得堡', cityNames: ['聖彼得堡', '莫斯科', '諾夫哥羅德', '喀山', '葉卡捷琳堡', '新西伯利亞', '下諾夫哥羅德', '薩馬拉', '鄂木斯克', '車里雅賓斯克'], ability: '祖國母親：領土擴張加速', startBias: 'tundra' }
  ]);
  setIfAbsent('CITY_STATES', [
    { id: 'cs_taipei', name: '臺北', type: 'commercial', color: '#f39c12' },
    { id: 'cs_kyoto', name: '京都城邦', type: 'cultural', color: '#af7ac5' },
    { id: 'cs_venice', name: '威尼斯', type: 'commercial', color: '#5dade2' },
    { id: 'cs_athens', name: '雅典城邦', type: 'scientific', color: '#48c9b0' },
    { id: 'cs_sparta', name: '斯巴達城邦', type: 'militaristic', color: '#ec7063' },
    { id: 'cs_vatican', name: '梵蒂岡', type: 'religious', color: '#f7dc6f' },
    { id: 'cs_geneva', name: '日內瓦', type: 'scientific', color: '#aed6f1' },
    { id: 'cs_hongkong', name: '香港', type: 'commercial', color: '#f5b041' },
    { id: 'cs_singapore', name: '新加坡', type: 'commercial', color: '#f1948a' },
    { id: 'cs_zanzibar', name: '桑給巴爾', type: 'commercial', color: '#82e0aa' },
    { id: 'cs_kabul', name: '喀布爾', type: 'militaristic', color: '#d98880' },
    { id: 'cs_preslav', name: '普雷斯拉夫', type: 'cultural', color: '#bb8fce' },
    { id: 'cs_yerevan', name: '葉里溫', type: 'religious', color: '#f0b27a' },
    { id: 'cs_brussels', name: '布魯塞爾', type: 'industrial', color: '#aab7b8' },
    { id: 'cs_toronto', name: '多倫多', type: 'industrial', color: '#85c1e9' },
    { id: 'cs_auckland', name: '奧克蘭', type: 'industrial', color: '#76d7c4' },
    { id: 'cs_antananarivo', name: '安塔那那利佛', type: 'cultural', color: '#c39bd3' },
    { id: 'cs_muscat', name: '馬斯喀特', type: 'commercial', color: '#f8c471' },
    { id: 'cs_Valletta', name: '瓦萊塔', type: 'militaristic', color: '#e5989b' },
    { id: 'cs_mohenjo', name: '摩亨佐-達羅', type: 'cultural', color: '#d7bde2' }
  ]);
  civ.CITY_STATE_TYPES = {
    cultural: '文化', religious: '宗教', scientific: '科學',
    militaristic: '軍事', commercial: '商業', industrial: '工業'
  };

  function fbTech(id, name, era, cost, prereq) {
    return { id: id, name: name, era: era, cost: cost, prereq: prereq || [] };
  }
  setIfAbsent('TECHS', [
    fbTech('pottery', '製陶', 'ancient', 25), fbTech('animal_husbandry', '畜牧', 'ancient', 25),
    fbTech('mining', '採礦', 'ancient', 25), fbTech('sailing', '航海', 'ancient', 50),
    fbTech('astrology', '占星', 'ancient', 50), fbTech('irrigation', '灌溉', 'ancient', 50, ['pottery']),
    fbTech('writing', '文字', 'ancient', 50, ['pottery']), fbTech('archery', '弓箭', 'ancient', 50, ['animal_husbandry']),
    fbTech('masonry', '石工', 'ancient', 80, ['mining']), fbTech('bronze_working', '青銅器', 'ancient', 80, ['mining']),
    fbTech('wheel', '車輪', 'ancient', 80, ['mining']), fbTech('celestial_navigation', '天文航海', 'classical', 120, ['sailing', 'astrology']),
    fbTech('currency', '貨幣', 'classical', 120, ['writing']), fbTech('horseback_riding', '騎術', 'classical', 120, ['animal_husbandry']),
    fbTech('iron_working', '鐵器', 'classical', 120, ['bronze_working']), fbTech('shipbuilding', '造船', 'classical', 200, ['sailing']),
    fbTech('mathematics', '數學', 'classical', 200, ['currency']), fbTech('construction', '建築工程', 'classical', 200, ['masonry', 'horseback_riding']),
    fbTech('engineering', '工程學', 'classical', 200, ['wheel']), fbTech('military_tactics', '軍事戰術', 'medieval', 275, ['mathematics']),
    fbTech('apprenticeship', '學徒制', 'medieval', 275, ['currency', 'horseback_riding']), fbTech('machinery', '機械', 'medieval', 275, ['iron_working', 'engineering']),
    fbTech('education', '教育', 'medieval', 335, ['mathematics', 'shipbuilding']), fbTech('stirrups', '馬鐙', 'medieval', 335, ['horseback_riding']),
    fbTech('military_engineering', '軍事工程', 'medieval', 335, ['construction']), fbTech('castles', '城堡', 'medieval', 390, ['construction']),
    fbTech('cartography', '製圖學', 'renaissance', 490, ['shipbuilding']), fbTech('mass_production', '大量生產', 'renaissance', 490, ['shipbuilding', 'education']),
    fbTech('banking', '銀行業', 'renaissance', 490, ['education', 'stirrups']), fbTech('gunpowder', '火藥', 'renaissance', 490, ['military_engineering', 'apprenticeship']),
    fbTech('printing', '印刷術', 'renaissance', 490, ['machinery']), fbTech('square_rigging', '方帆', 'renaissance', 600, ['cartography']),
    fbTech('astronomy', '天文學', 'renaissance', 600, ['education']), fbTech('metal_casting', '金屬鑄造', 'renaissance', 660, ['gunpowder']),
    fbTech('siege_tactics', '攻城戰術', 'renaissance', 660, ['castles']), fbTech('industrialization', '工業化', 'industrial', 845, ['mass_production', 'square_rigging']),
    fbTech('scientific_theory', '科學理論', 'industrial', 845, ['astronomy', 'banking']), fbTech('ballistics', '彈道學', 'industrial', 845, ['metal_casting']),
    fbTech('military_science', '軍事科學', 'industrial', 845, ['printing', 'siege_tactics']), fbTech('steam_power', '蒸汽動力', 'industrial', 805, ['industrialization']),
    fbTech('sanitation', '衛生設施', 'industrial', 805, ['scientific_theory']), fbTech('economics', '經濟學', 'industrial', 805, ['metal_casting', 'scientific_theory']),
    fbTech('rifling', '膛線', 'industrial', 970, ['ballistics', 'military_science']), fbTech('flight', '飛行', 'modern', 1070, ['industrialization', 'scientific_theory']),
    fbTech('radio', '無線電', 'modern', 1070, ['steam_power']), fbTech('chemistry', '化學', 'modern', 1070, ['scientific_theory']),
    fbTech('electricity', '電力', 'modern', 1070, ['steam_power']), fbTech('replaceable_parts', '可替換零件', 'modern', 1250, ['economics']),
    fbTech('steel', '鋼鐵', 'modern', 1140, ['rifling']), fbTech('refining', '精煉', 'modern', 1250, ['rifling']),
    fbTech('combustion', '內燃機', 'modern', 1250, ['steel', 'rifling']), fbTech('advanced_flight', '先進飛行', 'atomic', 1440, ['flight', 'radio']),
    fbTech('rocketry', '火箭學', 'atomic', 1440, ['radio', 'chemistry']), fbTech('advanced_ballistics', '先進彈道學', 'atomic', 1440, ['replaceable_parts', 'steel']),
    fbTech('combined_arms', '聯合作戰', 'atomic', 1440, ['steel']), fbTech('plastics', '塑膠', 'atomic', 1440, ['combustion']),
    fbTech('computers', '電腦', 'atomic', 1440, ['electricity', 'radio']), fbTech('nuclear_fission', '核分裂', 'atomic', 1665, ['advanced_ballistics', 'combined_arms']),
    fbTech('synthetic_materials', '合成材料', 'atomic', 1665, ['plastics']), fbTech('telecommunications', '電信', 'information', 1665, ['computers']),
    fbTech('satellites', '衛星', 'information', 1665, ['advanced_flight', 'rocketry']), fbTech('guidance_systems', '導引系統', 'information', 1855, ['rocketry', 'advanced_ballistics']),
    fbTech('lasers', '雷射', 'information', 1855, ['nuclear_fission', 'synthetic_materials']), fbTech('composites', '複合材料', 'information', 1855, ['synthetic_materials']),
    fbTech('stealth_technology', '隱形技術', 'information', 1855, ['synthetic_materials', 'telecommunications']),
    fbTech('robotics', '機器人學', 'information', 2155, ['computers']), fbTech('nanotechnology', '奈米科技', 'information', 2155, ['composites']),
    fbTech('nuclear_fusion', '核融合', 'information', 2155, ['lasers']), fbTech('future_tech', '未來科技', 'future', 2500, ['nanotechnology', 'nuclear_fusion'])
  ]);
  setIfAbsent('CIVICS', [
    fbTech('code_of_laws', '法典', 'ancient', 20), fbTech('craftsmanship', '工藝', 'ancient', 40, ['code_of_laws']),
    fbTech('foreign_trade', '對外貿易', 'ancient', 40, ['code_of_laws']), fbTech('military_tradition', '軍事傳統', 'ancient', 40, ['code_of_laws']),
    fbTech('state_workforce', '國家勞動力', 'ancient', 70, ['craftsmanship']), fbTech('early_empire', '早期帝國', 'ancient', 70, ['foreign_trade']),
    fbTech('mysticism', '神秘主義', 'ancient', 50, ['foreign_trade']), fbTech('games_recreation', '遊戲與娛樂', 'classical', 110, ['state_workforce']),
    fbTech('political_philosophy', '政治哲學', 'classical', 110, ['early_empire', 'mysticism']), fbTech('drama_poetry', '戲劇與詩歌', 'classical', 110, ['state_workforce']),
    fbTech('military_training', '軍事訓練', 'classical', 120, ['military_tradition']), fbTech('defensive_tactics', '防禦戰術', 'classical', 175, ['games_recreation']),
    fbTech('recorded_history', '歷史記載', 'classical', 175, ['political_philosophy']), fbTech('theology', '神學', 'classical', 175, ['mysticism']),
    fbTech('naval_tradition', '海軍傳統', 'medieval', 200, ['defensive_tactics']), fbTech('feudalism', '封建制度', 'medieval', 275, ['defensive_tactics']),
    fbTech('civil_service', '文官制度', 'medieval', 275, ['recorded_history', 'theology']), fbTech('medieval_faires', '中世紀市集', 'medieval', 275, ['recorded_history']),
    fbTech('guilds', '行會', 'medieval', 335, ['feudalism']), fbTech('divine_right', '君權神授', 'medieval', 335, ['theology', 'feudalism']),
    fbTech('exploration', '探索', 'renaissance', 490, ['feudalism', 'medieval_faires']), fbTech('humanism', '人文主義', 'renaissance', 490, ['medieval_faires']),
    fbTech('diplomatic_service', '外交服務', 'renaissance', 490, ['feudalism']), fbTech('reformed_church', '宗教改革', 'renaissance', 490, ['guilds', 'divine_right']),
    fbTech('mercantilism', '重商主義', 'renaissance', 490, ['guilds', 'medieval_faires']), fbTech('enlightenment', '啟蒙運動', 'renaissance', 660, ['diplomatic_service', 'humanism']),
    fbTech('colonialism', '殖民主義', 'renaissance', 660, ['exploration']), fbTech('civil_engineering', '土木工程', 'industrial', 845, ['colonialism', 'mercantilism']),
    fbTech('nationalism', '民族主義', 'industrial', 845, ['enlightenment']), fbTech('opera_ballet', '歌劇與芭蕾', 'industrial', 845, ['humanism']),
    fbTech('natural_history', '自然史', 'industrial', 845, ['colonialism']), fbTech('scorched_earth', '焦土政策', 'industrial', 845, ['nationalism']),
    fbTech('urbanization', '都市化', 'industrial', 1070, ['civil_engineering']), fbTech('conservation', '保育', 'modern', 1250, ['natural_history']),
    fbTech('mass_media', '大眾媒體', 'modern', 1250, ['nationalism']), fbTech('mobilization', '動員', 'modern', 1250, ['nationalism']),
    fbTech('capitalism', '資本主義', 'modern', 1250, ['mass_media']), fbTech('ideology', '意識形態', 'modern', 1250, ['nationalism']),
    fbTech('nuclear_program', '核武計畫', 'atomic', 1440, ['ideology']), fbTech('suffrage', '選舉權', 'atomic', 1440, ['ideology']),
    fbTech('totalitarianism', '極權主義', 'atomic', 1440, ['ideology']), fbTech('class_struggle', '階級鬥爭', 'atomic', 1440, ['ideology']),
    fbTech('cold_war', '冷戰', 'information', 1665, ['suffrage']), fbTech('professional_sports', '職業運動', 'information', 1665, ['suffrage']),
    fbTech('rapid_deployment', '快速部署', 'information', 1665, ['totalitarianism']), fbTech('space_race', '太空競賽', 'information', 1855, ['cold_war']),
    fbTech('globalization', '全球化', 'information', 1855, ['cold_war', 'professional_sports']), fbTech('social_media', '社群媒體', 'information', 1855, ['cold_war']),
    fbTech('near_future_governance', '近未來治理', 'future', 2500, ['globalization', 'social_media'])
  ]);

  function fbUnit(id, name, cls, cost, strength, ranged, moves, era, maintenance) {
    return {
      id: id, name: name, class: cls, cost: cost, strength: strength,
      rangedStrength: ranged || 0, moves: moves, era: era,
      maintenance: maintenance || 0, domain: cls === 'naval' ? 'sea' : 'land'
    };
  }
  setIfAbsent('UNITS', [
    fbUnit('settler', '拓荒者', 'civilian', 80, 0, 0, 2, 'ancient', 0),
    fbUnit('builder', '建造者', 'civilian', 50, 0, 0, 2, 'ancient', 0),
    fbUnit('trader', '商人', 'civilian', 40, 0, 0, 2, 'ancient', 0),
    fbUnit('scout', '偵察兵', 'recon', 30, 10, 0, 3, 'ancient', 0),
    fbUnit('warrior', '戰士', 'melee', 40, 20, 0, 2, 'ancient', 0),
    fbUnit('slinger', '投石兵', 'ranged', 35, 5, 15, 2, 'ancient', 0),
    fbUnit('archer', '弓箭手', 'ranged', 60, 15, 25, 2, 'ancient', 1),
    fbUnit('spearman', '矛兵', 'anti_cavalry', 65, 25, 0, 2, 'ancient', 1),
    fbUnit('heavy_chariot', '重型戰車', 'heavy_cavalry', 65, 28, 0, 2, 'ancient', 1),
    fbUnit('horseman', '騎兵', 'light_cavalry', 80, 36, 0, 4, 'classical', 2),
    fbUnit('swordsman', '劍士', 'melee', 90, 35, 0, 2, 'classical', 2),
    fbUnit('battering_ram', '攻城槌', 'siege', 65, 0, 0, 2, 'ancient', 1),
    fbUnit('catapult', '投石機', 'siege', 120, 23, 35, 2, 'classical', 2),
    fbUnit('galley', '槳帆船', 'naval', 65, 30, 0, 3, 'ancient', 1),
    fbUnit('quadrireme', '四列槳戰船', 'naval', 120, 20, 25, 3, 'classical', 2),
    fbUnit('crossbowman', '弩手', 'ranged', 180, 30, 40, 2, 'medieval', 3),
    fbUnit('pikeman', '長矛兵', 'anti_cavalry', 200, 41, 0, 2, 'medieval', 3),
    fbUnit('knight', '騎士', 'heavy_cavalry', 220, 48, 0, 4, 'medieval', 4),
    fbUnit('courser', '輕騎兵', 'light_cavalry', 160, 44, 0, 5, 'medieval', 3),
    fbUnit('man_at_arms', '重裝步兵', 'melee', 160, 45, 0, 2, 'medieval', 3),
    fbUnit('trebuchet', '投石炮', 'siege', 200, 35, 45, 2, 'medieval', 3),
    fbUnit('caravel', '卡拉維爾帆船', 'naval', 240, 50, 0, 4, 'renaissance', 4),
    fbUnit('musketman', '火槍兵', 'melee', 240, 55, 0, 2, 'renaissance', 4),
    fbUnit('bombard', '臼炮', 'siege', 280, 43, 55, 2, 'renaissance', 4),
    fbUnit('privateer', '私掠船', 'naval', 280, 40, 50, 4, 'renaissance', 4),
    fbUnit('frigate', '巡防艦', 'naval', 280, 45, 55, 4, 'renaissance', 4),
    fbUnit('field_cannon', '野戰炮', 'siege', 330, 50, 60, 2, 'industrial', 5),
    fbUnit('cavalry', '近代騎兵', 'light_cavalry', 330, 62, 0, 5, 'industrial', 5),
    fbUnit('ranger', '遊騎兵', 'recon', 380, 45, 60, 3, 'industrial', 4),
    fbUnit('ironclad', '鐵甲艦', 'naval', 380, 70, 0, 4, 'industrial', 6),
    fbUnit('infantry', '步兵', 'melee', 430, 70, 0, 2, 'modern', 6),
    fbUnit('artillery', '火炮', 'siege', 430, 58, 70, 2, 'modern', 6),
    fbUnit('tank', '坦克', 'heavy_cavalry', 480, 80, 0, 4, 'modern', 7),
    fbUnit('fighter', '戰鬥機', 'air', 520, 80, 0, 0, 'modern', 7),
    fbUnit('bomber', '轟炸機', 'air', 560, 65, 85, 0, 'modern', 8),
    fbUnit('submarine', '潛艇', 'naval', 480, 65, 75, 3, 'modern', 7),
    fbUnit('battleship', '戰艦', 'naval', 600, 70, 80, 5, 'modern', 8),
    fbUnit('mechanized_infantry', '機械化步兵', 'melee', 650, 85, 0, 3, 'atomic', 8),
    fbUnit('rocket_artillery', '火箭炮', 'siege', 680, 70, 90, 2, 'atomic', 8),
    fbUnit('jet_fighter', '噴射戰鬥機', 'air', 720, 95, 0, 0, 'atomic', 9),
    fbUnit('aircraft_carrier', '航空母艦', 'naval', 740, 65, 0, 5, 'atomic', 9),
    fbUnit('modern_armor', '現代裝甲', 'heavy_cavalry', 760, 95, 0, 4, 'information', 10),
    fbUnit('mobile_sam', '機動防空飛彈', 'anti_cavalry', 700, 70, 85, 3, 'information', 9),
    fbUnit('missile_cruiser', '飛彈巡洋艦', 'naval', 800, 80, 95, 6, 'information', 10),
    fbUnit('giant_death_robot', '巨型死亡機器人', 'melee', 1500, 130, 0, 3, 'future', 15),
    fbUnit('missionary', '傳教士', 'religious', 0, 0, 0, 4, 'ancient', 0),
    fbUnit('apostle', '使徒', 'religious', 0, 0, 0, 4, 'classical', 0),
    fbUnit('inquisitor', '宗教裁判官', 'religious', 0, 0, 0, 4, 'medieval', 0),
    fbUnit('guru', '上師', 'religious', 0, 0, 0, 4, 'medieval', 0),
    fbUnit('spy', '間諜', 'civilian', 0, 0, 0, 0, 'renaissance', 0),
    fbUnit('great_general', '大將軍', 'great_person', 0, 0, 0, 4, 'ancient', 0),
    fbUnit('great_scientist', '大科學家', 'great_person', 0, 0, 0, 4, 'ancient', 0)
  ]);
  function fbBuilding(id, name, district, cost, yields, maintenance, housing, amenities) {
    return {
      id: id, name: name, district: district, cost: cost, yields: yields || {},
      maintenance: maintenance || 0, housing: housing || 0, amenities: amenities || 0
    };
  }
  setIfAbsent('BUILDINGS', [
    fbBuilding('monument', '紀念碑', 'city_center', 60, { culture: 2 }, 0),
    fbBuilding('granary', '穀倉', 'city_center', 65, { food: 1 }, 1, 2),
    fbBuilding('water_mill', '水磨坊', 'city_center', 80, { food: 1, production: 1 }, 1),
    fbBuilding('ancient_walls', '古代城牆', 'city_center', 80, {}, 0),
    fbBuilding('library', '圖書館', 'campus', 90, { science: 2 }, 1),
    fbBuilding('university', '大學', 'campus', 250, { science: 4, housing: 1 }, 2, 1),
    fbBuilding('research_lab', '研究實驗室', 'campus', 525, { science: 5 }, 3),
    fbBuilding('shrine', '神社', 'holy_site', 70, { faith: 2 }, 1),
    fbBuilding('temple', '寺廟', 'holy_site', 120, { faith: 4 }, 2),
    fbBuilding('market', '市場', 'commercial_hub', 120, { gold: 3 }, 0),
    fbBuilding('bank', '銀行', 'commercial_hub', 265, { gold: 5 }, 0),
    fbBuilding('stock_exchange', '證券交易所', 'commercial_hub', 355, { gold: 7 }, 0),
    fbBuilding('workshop', '工坊', 'industrial_zone', 195, { production: 3 }, 1),
    fbBuilding('factory', '工廠', 'industrial_zone', 390, { production: 6 }, 2),
    fbBuilding('power_plant', '發電廠', 'industrial_zone', 580, { production: 8 }, 3),
    fbBuilding('barracks', '兵營', 'encampment', 90, { production: 1, housing: 1 }, 1, 1),
    fbBuilding('stable', '馬廄', 'encampment', 90, { production: 1, housing: 1 }, 1, 1),
    fbBuilding('armory', '軍械庫', 'encampment', 195, { production: 2 }, 2),
    fbBuilding('military_academy', '軍事學院', 'encampment', 390, { production: 3 }, 3),
    fbBuilding('amphitheater', '圓形劇場', 'theater_square', 150, { culture: 3 }, 1),
    fbBuilding('art_museum', '藝術博物館', 'theater_square', 290, { culture: 4, tourism: 6 }, 2),
    fbBuilding('broadcast_center', '廣播中心', 'theater_square', 525, { culture: 6, tourism: 8 }, 3),
    fbBuilding('arena', '競技場', 'entertainment_complex', 150, { culture: 1 }, 1, 0, 1),
    fbBuilding('zoo', '動物園', 'entertainment_complex', 445, { science: 1 }, 2, 0, 1),
    fbBuilding('lighthouse', '燈塔', 'harbor', 120, { food: 1, gold: 1, housing: 1 }, 1, 1),
    fbBuilding('shipyard', '造船廠', 'harbor', 265, { production: 3, gold: 1 }, 2),
    fbBuilding('seaport', '海港', 'harbor', 660, { production: 4, gold: 2, housing: 1 }, 3, 1),
    fbBuilding('aqueduct_b', '引水渠', 'aqueduct', 36, {}, 0, 2),
    fbBuilding('sewer', '下水道', 'city_center', 200, {}, 2, 2, 1),
    fbBuilding('medieval_walls', '中世紀城牆', 'city_center', 220, {}, 0),
    fbBuilding('renaissance_walls', '文藝復興城牆', 'city_center', 390, {}, 0),
    fbBuilding('shopping_mall', '購物中心', 'neighborhood', 660, { gold: 2, tourism: 4 }, 2, 0, 1),
    fbBuilding('food_market', '食品市場', 'neighborhood', 660, { food: 3 }, 2, 0, 1),
    fbBuilding('aerodrome_b', '機場航廈', 'aerodrome', 400, { gold: 2 }, 2),
    fbBuilding('spaceport_b', '太空中心設施', 'spaceport', 600, { science: 3 }, 3)
  ]);
  function fbDistrict(id, name, cost, yields, maintenance) {
    return { id: id, name: name, cost: cost, yields: yields || {}, maintenance: maintenance || 1 };
  }
  setIfAbsent('DISTRICTS', [
    fbDistrict('city_center', '市中心', 0, {}),
    fbDistrict('campus', '學院區', 54, { science: 1 }),
    fbDistrict('holy_site', '聖地', 54, { faith: 1 }),
    fbDistrict('commercial_hub', '商業中心', 54, { gold: 1 }),
    fbDistrict('industrial_zone', '工業區', 54, { production: 1 }),
    fbDistrict('encampment', '軍營區', 54, {}),
    fbDistrict('theater_square', '劇院廣場', 54, { culture: 1 }),
    fbDistrict('entertainment_complex', '娛樂園區', 54, {}),
    fbDistrict('harbor', '港口', 54, { gold: 1 }),
    fbDistrict('aqueduct', '引水渠區', 36, {}),
    fbDistrict('neighborhood', '社區', 54, {}),
    fbDistrict('aerodrome', '機場', 54, {}),
    fbDistrict('spaceport', '太空發射場', 54, { science: 1 }),
    fbDistrict('government_plaza', '政府廣場', 54, {}),
    fbDistrict('diplomatic_quarter', '外交區', 54, {}),
    fbDistrict('preserve', '自然保護區', 54, { food: 1, culture: 1 }),
    fbDistrict('water_park', '水上樂園', 54, {}),
    fbDistrict('canal', '運河', 54, { gold: 1 }),
    fbDistrict('dam', '水壩', 54, { production: 1 })
  ]);
  function fbWonder(id, name, era, cost, yields, tourism) {
    return { id: id, name: name, era: era, cost: cost, yields: yields || {}, tourism: tourism || 4 };
  }
  setIfAbsent('WONDERS', [
    fbWonder('stonehenge', '巨石陣', 'ancient', 180, { faith: 2 }, 2),
    fbWonder('hanging_gardens', '空中花園', 'ancient', 180, { food: 2 }, 2),
    fbWonder('pyramids', '金字塔', 'ancient', 220, { culture: 1 }, 4),
    fbWonder('great_bath', '大浴場', 'ancient', 180, { faith: 1 }, 2),
    fbWonder('oracle', '神諭所', 'classical', 290, { culture: 1, faith: 1 }, 4),
    fbWonder('colosseum', '羅馬競技場', 'classical', 400, { culture: 2 }, 4),
    fbWonder('great_library', '大圖書館', 'classical', 400, { science: 2 }, 4),
    fbWonder('petra', '佩特拉', 'classical', 400, { food: 2, gold: 2, production: 2 }, 4),
    fbWonder('terracotta_army', '兵馬俑', 'classical', 400, { culture: 1 }, 4),
    fbWonder('chichen_itza', '奇琴伊察', 'medieval', 710, { culture: 2, production: 2 }, 6),
    fbWonder('hagiasophia', '聖索菲亞大教堂', 'medieval', 710, { faith: 4 }, 6),
    fbWonder('machu_picchu', '馬丘比丘', 'medieval', 710, { gold: 4 }, 6),
    fbWonder('forbidden_city', '紫禁城', 'renaissance', 920, { culture: 5 }, 8),
    fbWonder('potala_palace', '布達拉宮', 'renaissance', 1060, { culture: 2, faith: 2 }, 8),
    fbWonder('taj_mahal', '泰姬瑪哈陵', 'renaissance', 920, { culture: 2 }, 10),
    fbWonder('big_ben', '大笨鐘', 'industrial', 1240, { gold: 6 }, 8),
    fbWonder('eiffel_tower', '艾菲爾鐵塔', 'industrial', 1240, { culture: 2 }, 12),
    fbWonder('oxford_university', '牛津大學', 'industrial', 1240, { science: 6 }, 8),
    fbWonder('broadway', '百老匯', 'modern', 1620, { culture: 6 }, 16),
    fbWonder('cristo_redentor', '救世基督像', 'modern', 1620, { culture: 4, faith: 2 }, 14),
    fbWonder('sydney_opera_house', '雪梨歌劇院', 'atomic', 1850, { culture: 8 }, 18),
    fbWonder('amundsen_scott', '阿蒙森-史考特南極站', 'atomic', 1850, { science: 8, production: 4 }, 10),
    fbWonder('biosphere', '生物圈', 'information', 2100, { science: 4, culture: 4 }, 12)
  ]);
  function fbResource(id, name, kind, yields, terrain) {
    return { id: id, name: name, kind: kind, yields: yields || {}, terrain: terrain || [] };
  }
  setIfAbsent('RESOURCES', [
    fbResource('wheat', '小麥', 'bonus', { food: 1 }, ['grassland', 'plains']),
    fbResource('rice', '稻米', 'bonus', { food: 1 }, ['grassland']),
    fbResource('cattle', '牛', 'bonus', { food: 1 }, ['grassland']),
    fbResource('sheep', '綿羊', 'bonus', { food: 1 }, ['grassland', 'plains']),
    fbResource('deer', '鹿', 'bonus', { production: 1 }, ['tundra', 'grassland']),
    fbResource('fish', '魚', 'bonus', { food: 1 }, ['coast', 'lake']),
    fbResource('crabs', '螃蟹', 'bonus', { gold: 2 }, ['coast']),
    fbResource('bananas', '香蕉', 'bonus', { food: 1 }, ['grassland', 'plains']),
    fbResource('stone', '石材', 'bonus', { production: 1 }, ['grassland', 'plains']),
    fbResource('copper', '銅', 'bonus', { gold: 2 }, ['grassland', 'plains', 'desert', 'tundra']),
    fbResource('horses', '馬', 'strategic', { production: 1 }, ['grassland', 'plains']),
    fbResource('iron', '鐵', 'strategic', { science: 1 }, ['grassland', 'plains', 'desert', 'tundra']),
    fbResource('niter', '硝石', 'strategic', { production: 1, food: 1 }, ['grassland', 'plains', 'desert', 'tundra']),
    fbResource('coal', '煤炭', 'strategic', { production: 2 }, ['grassland', 'plains']),
    fbResource('oil', '石油', 'strategic', { production: 3 }, ['grassland', 'plains', 'desert', 'tundra', 'snow', 'coast']),
    fbResource('aluminum', '鋁', 'strategic', { production: 2, science: 1 }, ['grassland', 'plains', 'desert']),
    fbResource('uranium', '鈾', 'strategic', { production: 2, science: 2 }, ['grassland', 'plains', 'desert', 'tundra', 'snow']),
    fbResource('wine', '葡萄酒', 'luxury', { food: 1, gold: 1 }, ['grassland', 'plains']),
    fbResource('silk', '絲綢', 'luxury', { culture: 1 }, ['grassland', 'plains']),
    fbResource('tea', '茶葉', 'luxury', { science: 1 }, ['grassland', 'plains']),
    fbResource('coffee', '咖啡', 'luxury', { culture: 1 }, ['grassland', 'plains']),
    fbResource('spices', '香料', 'luxury', { food: 2 }, ['grassland', 'plains']),
    fbResource('sugar', '糖', 'luxury', { food: 2 }, ['grassland', 'plains']),
    fbResource('cotton', '棉花', 'luxury', { gold: 3 }, ['grassland', 'plains']),
    fbResource('diamonds', '鑽石', 'luxury', { gold: 3 }, ['grassland', 'plains', 'desert']),
    fbResource('gold_ore', '金礦', 'luxury', { gold: 3 }, ['grassland', 'plains', 'desert']),
    fbResource('silver', '銀礦', 'luxury', { gold: 3 }, ['grassland', 'plains', 'desert', 'tundra']),
    fbResource('ivory', '象牙', 'luxury', { production: 1, gold: 1 }, ['grassland', 'plains']),
    fbResource('jade', '玉石', 'luxury', { culture: 1, gold: 1 }, ['grassland', 'plains']),
    fbResource('pearls', '珍珠', 'luxury', { faith: 1 }, ['coast']),
    fbResource('whales', '鯨魚', 'luxury', { production: 1, gold: 1 }, ['coast']),
    fbResource('turtles', '海龜', 'luxury', { science: 1 }, ['coast']),
    fbResource('marble', '大理石', 'luxury', { culture: 1 }, ['grassland', 'plains']),
    fbResource('gypsum', '石膏', 'luxury', { production: 1, gold: 1 }, ['grassland', 'plains', 'desert']),
    fbResource('salt', '鹽', 'luxury', { food: 1, gold: 1 }, ['grassland', 'plains', 'desert']),
    fbResource('tobacco', '菸草', 'luxury', { faith: 1, gold: 1 }, ['grassland', 'plains']),
    fbResource('whisky', '威士忌', 'luxury', { culture: 1, gold: 2 }, ['grassland', 'plains'])
  ]);
  civ.SPACE_STAGES = [
    { id: 'earth_satellite', name: '發射人造衛星', cost: 1500 },
    { id: 'moon_landing', name: '登陸月球', cost: 2500 },
    { id: 'mars_colony', name: '火星殖民地', cost: 3500 },
    { id: 'exoplanet_expedition', name: '系外行星遠征', cost: 5000 },
    { id: 'exoplanet_arrival', name: '抵達系外行星', cost: 0 }
  ];

  /* 資料表查詢（每次呼叫時讀 civ.*，容忍 data 模組晚載入/覆寫） */
  function tableById(table) {
    var map = {};
    var arr = arrOr(table);
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] && arr[i].id !== undefined) map[arr[i].id] = arr[i];
    }
    return map;
  }
  civ.tableEntry = function (tableName, id) {
    var arr = arrOr(civ[tableName]);
    for (var i = 0; i < arr.length; i++) if (arr[i] && arr[i].id === id) return arr[i];
    return null;
  };
  civ.techDef = function (id) { return civ.tableEntry('TECHS', id); };
  civ.civicDef = function (id) { return civ.tableEntry('CIVICS', id); };
  civ.unitDef = function (id) { return civ.tableEntry('UNITS', id); };
  civ.buildingDef = function (id) { return civ.tableEntry('BUILDINGS', id); };
  civ.districtDef = function (id) { return civ.tableEntry('DISTRICTS', id); };
  civ.wonderDef = function (id) { return civ.tableEntry('WONDERS', id); };
  civ.civDef = function (id) { return civ.tableEntry('CIVS', id); };
  civ.resourceDef = function (id) { return civ.tableEntry('RESOURCES', id); };
  civ.governmentDef = function (id) { return civ.tableEntry('GOVERNMENTS', id); };
  civ.policyDef = function (id) { return civ.tableEntry('POLICIES', id); };
  civ.difficultyDef = function (id) {
    return civ.tableEntry('DIFFICULTIES', id) || civ.tableEntry('DIFFICULTIES', 'prince') ||
      { id: 'prince', name: '王子', aiYieldBonus: 0, aiCombatBonus: 0, playerYieldBonus: 0, aiExtraUnits: [] };
  };
  civ.mapSizeDef = function (id) {
    return civ.tableEntry('MAP_SIZES', id) || { id: 'small', name: '小型', w: 74, h: 46, players: 6, cityStates: 9 };
  };
  civ.eraDef = function (indexOrId) {
    var eras = arrOr(civ.ERAS);
    if (isNum(indexOrId)) return eras[clamp(Math.floor(indexOrId), 0, eras.length - 1)] || eras[0];
    for (var i = 0; i < eras.length; i++) if (eras[i].id === indexOrId) return eras[i];
    return eras[0] || { id: 'ancient', name: '遠古時代', index: 0 };
  };
  civ.eraIndexOf = function (eraIdOrIndex) {
    if (isNum(eraIdOrIndex)) return clamp(Math.floor(eraIdOrIndex), 0, 8);
    var eras = arrOr(civ.ERAS);
    for (var i = 0; i < eras.length; i++) if (eras[i].id === eraIdOrIndex) return i;
    var known = ['ancient', 'classical', 'medieval', 'renaissance', 'industrial',
      'modern', 'atomic', 'information', 'future'];
    var idx = known.indexOf(eraIdOrIndex);
    return idx >= 0 ? idx : 0;
  };

  /* ================= 設定正規化 ================= */

  civ.normalizeSettings = function (opts) {
    opts = objOr(opts);
    var sizeDef = civ.mapSizeDef(strOr(opts.mapSize, 'small'));
    var w = clamp(intOr(opts.w, sizeDef.w || 74), 12, 160);
    var h = clamp(intOr(opts.h, sizeDef.h || 46), 10, 120);
    var speed = has(civ.SPEEDS, opts.speed) ? opts.speed : 'standard';
    var difficulty = civ.difficultyDef(strOr(opts.difficulty, 'prince')).id;
    var mapType = strOr(opts.mapType, 'continents');
    var validTypes = civ.MAP_TYPES.map(function (t) { return t.id; });
    if (validTypes.indexOf(mapType) < 0) mapType = 'continents';
    var victories = arrOr(opts.victories).filter(function (v) {
      return civ.VICTORY_TYPES.indexOf(v) >= 0;
    });
    if (!victories.length) victories = civ.VICTORY_TYPES.slice();
    var defaultAI = Math.max(1, (sizeDef.players || 6) - 1);
    var numAI = clamp(intOr(opts.numAI, defaultAI), 0, 15);
    if (Array.isArray(opts.aiCivIds)) numAI = clamp(opts.aiCivIds.length, 0, 15);
    var numCS = clamp(intOr(opts.numCityStates,
      sizeDef.cityStates === undefined ? 6 : sizeDef.cityStates), 0, 24);
    /* 小地圖自動縮減，避免起始位置擠爆 */
    var area = w * h;
    if (area < 600) { numAI = Math.min(numAI, 3); numCS = Math.min(numCS, 4); }
    else if (area < 1200) { numAI = Math.min(numAI, 5); numCS = Math.min(numCS, 8); }
    return {
      mapSize: sizeDef.id, mapType: mapType, difficulty: difficulty,
      speed: speed, victories: victories, numAI: numAI,
      numCityStates: numCS, barbarians: opts.barbarians !== false,
      w: w, h: h,
      turnLimit: clamp(intOr(opts.turnLimit, civ.SPEEDS[speed].turnLimit), 50, 5000),
      seaLevel: clamp(isNum(opts.seaLevel) ? opts.seaLevel : 0.5, 0, 1),
      rainfall: clamp(isNum(opts.rainfall) ? opts.rainfall : 0.5, 0, 1),
      temperature: clamp(isNum(opts.temperature) ? opts.temperature : 0.5, 0, 1),
      worldAge: clamp(isNum(opts.worldAge) ? opts.worldAge : 0.5, 0, 1),
      resources: strOr(opts.resources, 'standard'),
      startEra: clamp(intOr(opts.startEra, 0), 0, 8),
      disasterIntensity: clamp(intOr(opts.disasterIntensity, 2), 0, 4),
      humanCivId: opts.humanCivId || null,
      aiCivIds: Array.isArray(opts.aiCivIds) ? opts.aiCivIds.slice() : null,
      seed: opts.seed
    };
  };
  civ.speedMultiplier = function (game) {
    var speed = game && game.settings ? game.settings.speed : 'standard';
    var def = civ.SPEEDS[speed] || civ.SPEEDS.standard;
    return def.costMult;
  };
  civ.scaledCost = function (game, baseCost) {
    return Math.max(1, Math.round((isNum(baseCost) ? baseCost : 0) * civ.speedMultiplier(game)));
  };
  civ.difficultyOf = function (game) {
    return civ.difficultyDef(game && game.settings ? game.settings.difficulty : 'prince');
  };

  /* ================= 年份與時代 =================
   * 回合 1 = 西元前 4000 年；每回合年數隨時代遞減。 */

  var YEAR_SEGMENTS = [
    { untilTurn: 40, yearsPerTurn: 40 },
    { untilTurn: 80, yearsPerTurn: 25 },
    { untilTurn: 120, yearsPerTurn: 20 },
    { untilTurn: 160, yearsPerTurn: 10 },
    { untilTurn: 200, yearsPerTurn: 5 },
    { untilTurn: 250, yearsPerTurn: 2 },
    { untilTurn: Infinity, yearsPerTurn: 1 }
  ];
  civ.yearForTurn = function (turn, speed) {
    var t = Math.max(1, intOr(turn, 1));
    var mult = 1;
    if (speed && civ.SPEEDS[speed]) mult = civ.SPEEDS[speed].costMult;
    /* 速度越慢，每回合年數越少，總跨度相近 */
    var effective = 1 + (t - 1) / mult;
    var year = -4000;
    var prev = 1;
    for (var i = 0; i < YEAR_SEGMENTS.length; i++) {
      var seg = YEAR_SEGMENTS[i];
      if (effective <= seg.untilTurn) {
        year += (effective - prev) * seg.yearsPerTurn;
        break;
      }
      year += (seg.untilTurn - prev) * seg.yearsPerTurn;
      prev = seg.untilTurn;
    }
    return Math.round(year);
  };
  civ.formatYear = function (year) {
    if (!isNum(year)) return '西元前 4000 年';
    if (year < 0) return '西元前 ' + formatInt(-year) + ' 年';
    if (year === 0) return '西元 1 年';
    return '西元 ' + formatInt(year) + ' 年';
  };
  civ.eraName = function (indexOrId) {
    var def = civ.eraDef(indexOrId);
    return def ? def.name : '遠古時代';
  };
  /* 玩家時代：已研究科技中最高時代；無科技時以科技數推估 */
  civ.eraForPlayer = function (game, pid) {
    var player = civ.getPlayer(game, pid);
    if (!player) return 0;
    var best = 0;
    var techIds = keysOf(objOr(player.techs)).filter(function (id) {
      return player.techs[id];
    });
    for (var i = 0; i < techIds.length; i++) {
      var def = civ.techDef(techIds[i]);
      if (def && def.era !== undefined) {
        best = Math.max(best, civ.eraIndexOf(def.era));
      }
    }
    if (best === 0 && techIds.length > 0) {
      var total = Math.max(1, arrOr(civ.TECHS).length);
      best = clamp(Math.floor((techIds.length / total) * 9), 0, 8);
    }
    var civicIds = keysOf(objOr(player.civics)).filter(function (id) {
      return player.civics[id];
    });
    for (var j = 0; j < civicIds.length; j++) {
      var cdef = civ.civicDef(civicIds[j]);
      if (cdef && cdef.era !== undefined) {
        /* 市政時代落後一階才拉動整體時代，避免單衝市政 */
        best = Math.max(best, Math.max(0, civ.eraIndexOf(cdef.era) - 0));
      }
    }
    return clamp(best, 0, 8);
  };
  civ.worldEra = function (game) {
    if (!game) return 0;
    var eras = [];
    arrOr(game.players).forEach(function (p) {
      if (p && p.alive && !p.isCityState && !p.isBarbarian) {
        eras.push(civ.eraForPlayer(game, p.id));
      }
    });
    if (!eras.length) return intOr(game.eraIndex, 0);
    return clamp(Math.round(median(eras)), 0, 8);
  };

  /* ================= 地圖存取 helpers ================= */

  civ.tileIndex = function (game, q, r) {
    if (!game || !game.map) return -1;
    return r * game.map.w + q;
  };
  civ.inBounds = function (game, q, r) {
    return !!game && !!game.map && q >= 0 && r >= 0 && q < game.map.w && r < game.map.h;
  };
  civ.tileAt = function (game, q, r) {
    if (!civ.inBounds(game, q, r)) return null;
    return game.map.tiles[r * game.map.w + q] || null;
  };
  civ.tileByIndex = function (game, idx) {
    if (!game || !game.map || !Array.isArray(game.map.tiles)) return null;
    return game.map.tiles[idx] || null;
  };
  civ.neighborTiles = function (game, q, r) {
    var out = [];
    var coords = civ.hexNeighbors(q, r);
    for (var i = 0; i < coords.length; i++) {
      var t = civ.tileAt(game, coords[i].q, coords[i].r);
      if (t) out.push(t);
    }
    return out;
  };
  civ.tilesInRadius = function (game, q, r, radius) {
    var out = [];
    var coords = civ.hexSpiral(q, r, radius);
    for (var i = 0; i < coords.length; i++) {
      var t = civ.tileAt(game, coords[i].q, coords[i].r);
      if (t) out.push(t);
    }
    return out;
  };
  civ.ringTiles = function (game, q, r, radius) {
    var out = [];
    var coords = civ.hexRing(q, r, radius);
    for (var i = 0; i < coords.length; i++) {
      var t = civ.tileAt(game, coords[i].q, coords[i].r);
      if (t) out.push(t);
    }
    return out;
  };
  civ.cityAt = function (game, q, r) {
    if (!game) return null;
    var tile = civ.tileAt(game, q, r);
    if (tile && tile.cityId !== null && tile.cityId !== undefined) {
      var byTile = civ.getCity(game, tile.cityId);
      if (byTile && byTile.q === q && byTile.r === r) return byTile;
    }
    var cities = arrOr(game.cities);
    for (var i = 0; i < cities.length; i++) {
      if (cities[i].q === q && cities[i].r === r) return cities[i];
    }
    return null;
  };
  civ.unitsAt = function (game, q, r) {
    return arrOr(game && game.units).filter(function (u) {
      return u && u.q === q && u.r === r && u.hp > 0;
    });
  };
  civ.unitAt = function (game, q, r, ownerPid) {
    var list = civ.unitsAt(game, q, r);
    if (ownerPid !== undefined && ownerPid !== null) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].owner === ownerPid) return list[i];
      }
      return null;
    }
    return list.length ? list[0] : null;
  };
  civ.getPlayer = function (game, pid) {
    if (pid && typeof pid === 'object') pid = pid.id;
    if (!game || pid === null || pid === undefined) return null;
    var players = arrOr(game.players);
    for (var i = 0; i < players.length; i++) {
      if (players[i] && players[i].id === pid) return players[i];
    }
    return null;
  };
  civ.getCity = function (game, cityId) {
    if (!game || cityId === null || cityId === undefined) return null;
    var cities = arrOr(game.cities);
    for (var i = 0; i < cities.length; i++) {
      if (cities[i] && cities[i].id === cityId) return cities[i];
    }
    return null;
  };
  civ.getUnit = function (game, unitId) {
    if (!game || unitId === null || unitId === undefined) return null;
    var units = arrOr(game.units);
    for (var i = 0; i < units.length; i++) {
      if (units[i] && units[i].id === unitId) return units[i];
    }
    return null;
  };
  civ.citiesOf = function (game, pid) {
    if (pid && typeof pid === 'object') pid = pid.id;
    return arrOr(game && game.cities).filter(function (c) {
      return c && c.owner === pid;
    });
  };
  civ.unitsOf = function (game, pid) {
    if (pid && typeof pid === 'object') pid = pid.id;
    return arrOr(game && game.units).filter(function (u) {
      return u && u.owner === pid && u.hp > 0;
    });
  };
  civ.majorPlayers = function (game) {
    return arrOr(game && game.players).filter(function (p) {
      return p && !p.isCityState && !p.isBarbarian;
    });
  };
  civ.aliveMajors = function (game) {
    return civ.majorPlayers(game).filter(function (p) { return p.alive; });
  };
  civ.cityStatePlayers = function (game) {
    return arrOr(game && game.players).filter(function (p) {
      return p && p.isCityState;
    });
  };
  civ.barbarianPlayer = function (game) {
    var players = arrOr(game && game.players);
    for (var i = 0; i < players.length; i++) {
      if (players[i] && players[i].isBarbarian) return players[i];
    }
    return null;
  };
  civ.humanPlayer = function (game) {
    var players = arrOr(game && game.players);
    for (var i = 0; i < players.length; i++) {
      if (players[i] && players[i].isHuman) return players[i];
    }
    return players.length ? players[0] : null;
  };
  civ.playerName = function (game, pid) {
    var p = civ.getPlayer(game, pid);
    return p ? (p.name || p.leaderName || ('玩家 ' + pid)) : '未知文明';
  };
  civ.cityName = function (game, cityId) {
    var c = civ.getCity(game, cityId);
    return c ? c.name : '未知城市';
  };

  /* ================= 日誌與通知 ================= */

  civ.log = function (game, type, text, pid) {
    if (!game) return null;
    if (!Array.isArray(game.log)) game.log = [];
    var entry = {
      turn: intOr(game.turn, 1),
      type: strOr(type, 'info'),
      text: String(text === undefined ? '' : text),
      pid: (pid === undefined ? null : pid)
    };
    game.log.push(entry);
    /* 防止長局日誌無限膨脹：保留最近 2000 則 */
    if (game.log.length > 2000) game.log.splice(0, game.log.length - 2000);
    return entry;
  };
  civ.notify = function (game, pid, title, text, type) {
    var entry = civ.log(game, type || 'notify',
      (title ? title + '：' : '') + (text || ''), pid);
    /* 若在 OS 環境且通知對象為人類玩家，同步推播 */
    try {
      var human = civ.humanPlayer(game);
      if (human && pid === human.id && typeof KOS.notify === 'function' &&
          typeof document !== 'undefined') {
        KOS.notify(title || '文明', text || '');
      }
    } catch (e) { /* headless 忽略 */ }
    return entry;
  };
  civ.logForPlayer = function (game, pid, limit) {
    var list = arrOr(game && game.log).filter(function (e) {
      return e.pid === null || e.pid === undefined || e.pid === pid;
    });
    if (limit && list.length > limit) list = list.slice(list.length - limit);
    return list;
  };
  civ.recentLog = function (game, limit) {
    var list = arrOr(game && game.log);
    var n = limit || 20;
    return list.slice(Math.max(0, list.length - n));
  };

  /* ================= Fallback 地圖生成 =================
   * civ-map.js 存在時優先使用 civ.generateMap；此 fallback 以多層
   * value-noise 產生大陸、緯度氣候、河流、資源與自然奇觀，確保
   * core 單獨載入也能開局。回傳 {w,h,tiles,starts}。 */

  function makeTile(q, r) {
    return {
      q: q, r: r, terrain: 'ocean', feature: null, resource: null,
      river: false, hills: false, elevation: 0, continent: -1,
      wonder: null, improvement: null, district: null, cityId: null,
      owner: null, road: false, pillaged: false, appeal: 0
    };
  }
  civ.makeTile = makeTile;

  function noiseField(w, h, rand, cellSize) {
    var gw = Math.ceil(w / cellSize) + 2;
    var gh = Math.ceil(h / cellSize) + 2;
    var grid = [];
    for (var i = 0; i < gw * gh; i++) grid.push(rand());
    function sample(q, r) {
      var x = q / cellSize, y = r / cellSize;
      var x0 = Math.floor(x), y0 = Math.floor(y);
      var fx = x - x0, fy = y - y0;
      var sx = fx * fx * (3 - 2 * fx);
      var sy = fy * fy * (3 - 2 * fy);
      function at(gx, gy) {
        gx = clamp(gx, 0, gw - 1); gy = clamp(gy, 0, gh - 1);
        return grid[gy * gw + gx];
      }
      var top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx;
      var bot = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx;
      return top + (bot - top) * sy;
    }
    return sample;
  }
  function fbm(w, h, rand, baseCell, octaves) {
    var layers = [];
    var cell = baseCell, amp = 1, totalAmp = 0;
    for (var i = 0; i < octaves; i++) {
      layers.push({ sample: noiseField(w, h, rand, cell), amp: amp });
      totalAmp += amp;
      cell = Math.max(2, cell / 2);
      amp *= 0.5;
    }
    return function (q, r) {
      var v = 0;
      for (var j = 0; j < layers.length; j++) v += layers[j].sample(q, r) * layers[j].amp;
      return v / totalAmp;
    };
  }

  function fallbackGenerateMap(opts) {
    opts = objOr(opts);
    var w = clamp(intOr(opts.w, 74), 12, 160);
    var h = clamp(intOr(opts.h, 46), 10, 120);
    var mapType = strOr(opts.mapType, 'continents');
    var seaLevel = clamp(isNum(opts.seaLevel) ? opts.seaLevel : 0.5, 0, 1);
    var rainfall = clamp(isNum(opts.rainfall) ? opts.rainfall : 0.5, 0, 1);
    var temperature = clamp(isNum(opts.temperature) ? opts.temperature : 0.5, 0, 1);
    var rand = makeStreamRng(hashSeed(opts.seed) ^ 0x9e3779b9);
    var elevNoise = fbm(w, h, rand, Math.max(8, w / 4), 4);
    var moistNoise = fbm(w, h, rand, Math.max(6, w / 5), 3);
    var detailNoise = fbm(w, h, rand, 5, 3);
    /* 大陸種子點：依地圖類型決定陸塊數量與形狀偏壓 */
    var continentSeeds = [];
    var seedCount = { continents: 4, pangaea: 1, archipelago: 14, islands: 9,
      inland_sea: 6, lakes: 3, highlands: 3, fractal: 5 }[mapType] || 4;
    for (var s = 0; s < seedCount; s++) {
      continentSeeds.push({
        q: rand.int(Math.floor(w * 0.12), Math.floor(w * 0.88)),
        r: rand.int(Math.floor(h * 0.15), Math.floor(h * 0.85)),
        radius: (mapType === 'pangaea' ? 0.42 :
          mapType === 'archipelago' ? 0.10 : 0.20) * Math.max(w, h) *
          (0.7 + rand() * 0.6)
      });
    }
    var seaThreshold = 0.42 + (seaLevel - 0.5) * 0.16;
    if (mapType === 'pangaea' || mapType === 'lakes' || mapType === 'highlands') {
      seaThreshold -= 0.10;
    }
    if (mapType === 'archipelago' || mapType === 'islands') seaThreshold += 0.08;
    var tiles = [];
    var q, r, idx;
    for (r = 0; r < h; r++) {
      for (q = 0; q < w; q++) {
        var tile = makeTile(q, r);
        var e = elevNoise(q, r) * 0.62 + detailNoise(q, r) * 0.18;
        var bestBias = -1;
        for (var c = 0; c < continentSeeds.length; c++) {
          var cs = continentSeeds[c];
          var d = civ.hexDistance(q, r, cs.q, cs.r);
          var bias = 1 - d / Math.max(1, cs.radius);
          if (bias > bestBias) bestBias = bias;
        }
        e += clamp(bestBias, -0.6, 1) * 0.34;
        /* 邊緣沉降，避免陸地貼邊 */
        var edgeDist = Math.min(q, r, w - 1 - q, h - 1 - r);
        if (edgeDist < 3) e -= (3 - edgeDist) * 0.09;
        if (mapType === 'inland_sea') {
          var dc = civ.hexDistance(q, r, Math.floor(w / 2), Math.floor(h / 2));
          if (dc < Math.min(w, h) * 0.22) e -= 0.30;
        }
        if (mapType === 'highlands') e += 0.08;
        tile.elevation = round2(clamp(e, 0, 1.4));
        var lat = Math.abs(r / Math.max(1, h - 1) - 0.5) * 2; /* 0 赤道 1 極地 */
        var temp = (1 - lat) * 0.75 + temperature * 0.35 - Math.max(0, e - 0.8) * 0.3;
        var moist = moistNoise(q, r) * 0.7 + rainfall * 0.45 - lat * 0.12;
        if (e < seaThreshold - 0.10) {
          tile.terrain = 'ocean';
        } else if (e < seaThreshold) {
          tile.terrain = 'coast';
        } else if (e > seaThreshold + 0.42 && rand() < 0.75) {
          tile.terrain = 'mountain';
          tile.hills = false;
        } else {
          if (lat > 0.92 || temp < 0.08) tile.terrain = 'snow';
          else if (lat > 0.78 || temp < 0.20) tile.terrain = 'tundra';
          else if (moist < 0.34 && temp > 0.45) tile.terrain = 'desert';
          else if (moist < 0.52) tile.terrain = 'plains';
          else tile.terrain = 'grassland';
          tile.hills = e > seaThreshold + 0.24 && rand() < 0.65;
        }
        tile._temp = round2(temp);
        tile._moist = round2(moist);
        tiles.push(tile);
      }
    }
    function at(qq, rr) {
      if (qq < 0 || rr < 0 || qq >= w || rr >= h) return null;
      return tiles[rr * w + qq];
    }
    /* 海岸修正：與陸地相鄰的海洋改為海岸；內陸小水體改湖泊 */
    for (r = 0; r < h; r++) {
      for (q = 0; q < w; q++) {
        var t2 = at(q, r);
        if (t2.terrain !== 'ocean') continue;
        var nb = civ.hexNeighbors(q, r);
        var touchesLand = false, waterCount = 0;
        for (var n = 0; n < nb.length; n++) {
          var nt = at(nb[n].q, nb[n].r);
          if (!nt) continue;
          if (!civ.isWaterTerrain(nt.terrain)) touchesLand = true;
          else waterCount++;
        }
        if (touchesLand) t2.terrain = 'coast';
      }
    }
    /* 湖泊：被陸地包圍的小型水體（flood fill 計數） */
    var visited = {};
    for (idx = 0; idx < tiles.length; idx++) {
      var start = tiles[idx];
      if (!civ.isWaterTerrain(start.terrain) || visited[idx]) continue;
      var queue = [idx], body = [];
      visited[idx] = true;
      while (queue.length) {
        var cur = queue.pop();
        body.push(cur);
        var ct = tiles[cur];
        var cnb = civ.hexNeighbors(ct.q, ct.r);
        for (var k = 0; k < cnb.length; k++) {
          var nidx = cnb[k].r * w + cnb[k].q;
          if (cnb[k].q < 0 || cnb[k].r < 0 || cnb[k].q >= w || cnb[k].r >= h) continue;
          if (visited[nidx]) continue;
          if (!civ.isWaterTerrain(tiles[nidx].terrain)) continue;
          visited[nidx] = true;
          queue.push(nidx);
        }
      }
      if (body.length <= 6) {
        for (var b = 0; b < body.length; b++) tiles[body[b]].terrain = 'lake';
      }
    }
    /* 大陸編號：陸地 flood fill */
    var continentId = 0;
    var seenLand = {};
    for (idx = 0; idx < tiles.length; idx++) {
      var lt = tiles[idx];
      if (civ.isWaterTerrain(lt.terrain) || seenLand[idx]) continue;
      var stack = [idx];
      seenLand[idx] = true;
      while (stack.length) {
        var curIdx = stack.pop();
        tiles[curIdx].continent = continentId;
        var lct = tiles[curIdx];
        var lnb = civ.hexNeighbors(lct.q, lct.r);
        for (var m = 0; m < lnb.length; m++) {
          if (lnb[m].q < 0 || lnb[m].r < 0 || lnb[m].q >= w || lnb[m].r >= h) continue;
          var lidx = lnb[m].r * w + lnb[m].q;
          if (seenLand[lidx] || civ.isWaterTerrain(tiles[lidx].terrain)) continue;
          seenLand[lidx] = true;
          stack.push(lidx);
        }
      }
      continentId++;
    }
    /* 河流：自高地向低處隨機漫步至水體 */
    var riverTarget = Math.max(2, Math.floor(w * h / 220));
    var riverMade = 0, attempts = 0;
    while (riverMade < riverTarget && attempts < riverTarget * 30) {
      attempts++;
      var sq = rand.int(2, w - 3), sr = rand.int(2, h - 3);
      var st = at(sq, sr);
      if (!st || civ.isWaterTerrain(st.terrain) || st.elevation < seaThreshold + 0.12) continue;
      var cq = sq, cr = sr, length = 0, path = [];
      while (length < 40) {
        var curTile = at(cq, cr);
        if (!curTile) break;
        if (civ.isWaterTerrain(curTile.terrain)) break;
        path.push(curTile);
        var options = civ.hexNeighbors(cq, cr)
          .map(function (c2) { return at(c2.q, c2.r); })
          .filter(function (x) { return !!x; })
          .sort(function (a2, b2) { return a2.elevation - b2.elevation; });
        if (!options.length) break;
        var next = options[rand() < 0.75 ? 0 : rand.int(0, Math.min(2, options.length - 1))];
        if (next.q === cq && next.r === cr) break;
        cq = next.q; cr = next.r; length++;
        if (civ.isWaterTerrain(next.terrain)) break;
      }
      if (path.length >= 3) {
        for (var p = 0; p < path.length; p++) path[p].river = true;
        riverMade++;
      }
    }
    /* 地貌：森林/雨林/沼澤/氾濫平原/綠洲/冰層/珊瑚礁 */
    for (idx = 0; idx < tiles.length; idx++) {
      var ft = tiles[idx];
      var roll = rand();
      if (ft.terrain === 'grassland' || ft.terrain === 'plains') {
        if (ft._temp > 0.62 && ft._moist > 0.62 && roll < 0.30) ft.feature = 'jungle';
        else if (ft._moist > 0.45 && roll < 0.34) ft.feature = 'forest';
        else if (ft.river && roll < 0.18) ft.feature = 'floodplains';
        else if (ft._moist > 0.85 && !ft.hills && roll < 0.10) ft.feature = 'marsh';
      } else if (ft.terrain === 'tundra') {
        if (roll < 0.38) ft.feature = 'forest';
      } else if (ft.terrain === 'desert') {
        if (ft.river && roll < 0.45) ft.feature = 'floodplains';
        else if (roll < 0.03) ft.feature = 'oasis';
      } else if (ft.terrain === 'coast') {
        if (ft._temp > 0.55 && roll < 0.10) ft.feature = 'reef';
      } else if (ft.terrain === 'ocean') {
        var lat2 = Math.abs(ft.r / Math.max(1, h - 1) - 0.5) * 2;
        if (lat2 > 0.94 && roll < 0.7) ft.feature = 'ice';
      }
      if (ft.terrain === 'mountain') ft.feature = null;
    }
    /* 資源放置：依地形相容與密度 */
    var resourceDefs = arrOr(civ.RESOURCES);
    var density = opts.resources === 'abundant' ? 0.11 :
      opts.resources === 'scarce' ? 0.045 : 0.075;
    for (idx = 0; idx < tiles.length; idx++) {
      var rt = tiles[idx];
      if (rt.terrain === 'mountain' || rt.terrain === 'snow') continue;
      if (rand() > density) continue;
      var candidates = resourceDefs.filter(function (def) {
        if (!def) return false;
        var terrains = arrOr(def.terrain);
        if (terrains.length && terrains.indexOf(rt.terrain) < 0) return false;
        if (def.kind === 'strategic' && rand() < 0.45) return false;
        if (def.kind === 'luxury' && rand() < 0.35) return false;
        return true;
      });
      if (candidates.length) rt.resource = rand.pick(candidates).id;
    }
    /* 保證戰略資源最低數量（馬/鐵） */
    ['horses', 'iron'].forEach(function (resId) {
      var count = tiles.filter(function (x) { return x.resource === resId; }).length;
      var need = Math.max(2, Math.floor(w * h / 900));
      var guard = 0;
      while (count < need && guard < 400) {
        guard++;
        var cand = tiles[rand.int(0, tiles.length - 1)];
        if (cand && !cand.resource && civ.isLandTile(cand) &&
            cand.terrain !== 'desert' && cand.terrain !== 'snow') {
          cand.resource = resId;
          count++;
        }
      }
    });
    /* 自然奇觀：挑選地形合適的分散地塊（示意名稱） */
    var wonderNames = ['巨人堤道', '張家界', '大堡礁', '珠穆朗瑪峰', '黃石公園',
      '優勝美地', '撒哈拉之眼', '潘塔納爾濕地', '白崖', '火山口湖', '羚羊峽谷', '死海'];
    var wonderCount = clamp(Math.floor(w * h / 650), 2, 7);
    var shuffled = rand.shuffle(tiles.slice());
    var placedWonders = [];
    for (var wi = 0; wi < shuffled.length && placedWonders.length < wonderCount; wi++) {
      var wt = shuffled[wi];
      if (wt.terrain === 'ocean' || wt.terrain === 'lake') continue;
      var tooClose = placedWonders.some(function (pw) {
        return civ.hexDistance(pw.q, pw.r, wt.q, wt.r) < 8;
      });
      if (tooClose) continue;
      wt.wonder = wonderNames[placedWonders.length % wonderNames.length];
      wt.appeal = 4;
      placedWonders.push(wt);
    }
    /* 魅力值：依周邊地貌/水體/奇觀 */
    for (idx = 0; idx < tiles.length; idx++) {
      var apt = tiles[idx];
      var appeal = 0;
      if (apt.feature === 'forest' || apt.feature === 'jungle') appeal += 1;
      if (apt.river) appeal += 1;
      if (apt.wonder) appeal += 4;
      var anb = civ.hexNeighbors(apt.q, apt.r);
      for (var a = 0; a < anb.length; a++) {
        var ant = at(anb[a].q, anb[a].r);
        if (!ant) continue;
        if (ant.terrain === 'mountain') appeal += 1;
        if (ant.wonder) appeal += 2;
        if (ant.feature === 'forest') appeal += 0; /* 避免通膨 */
        if (ant.terrain === 'coast' || ant.terrain === 'lake') appeal += 1;
      }
      apt.appeal = clamp(appeal, -2, 6);
      delete apt._temp;
      delete apt._moist;
    }
    return { w: w, h: h, tiles: tiles, starts: null };
  }
  if (typeof civ.generateMap !== 'function') {
    civ.generateMap = fallbackGenerateMap;
    civ._generateMapIsFallback = true;
  }
  civ.fallbackGenerateMap = fallbackGenerateMap;

  /* 正規化外部 generateMap 的回傳形狀 */
  function normalizeMap(raw, settings) {
    var map = null;
    if (Array.isArray(raw)) map = { w: settings.w, h: settings.h, tiles: raw };
    else if (raw && Array.isArray(raw.tiles)) map = raw;
    else if (raw && raw.map && Array.isArray(raw.map.tiles)) map = raw.map;
    if (!map || !map.tiles.length) return null;
    var w = intOr(map.w, settings.w);
    var h = intOr(map.h, Math.ceil(map.tiles.length / w));
    var tiles = [];
    for (var r = 0; r < h; r++) {
      for (var q = 0; q < w; q++) {
        var src = map.tiles[r * w + q] || {};
        var t = makeTile(q, r);
        t.terrain = strOr(src.terrain, 'ocean');
        t.feature = src.feature || null;
        t.resource = src.resource || null;
        t.river = !!src.river;
        t.hills = !!src.hills;
        t.elevation = isNum(src.elevation) ? src.elevation : 0;
        t.continent = isNum(src.continent) ? src.continent : -1;
        t.wonder = src.wonder || null;
        t.improvement = src.improvement || null;
        t.district = src.district || null;
        t.cityId = (src.cityId === undefined ? null : src.cityId);
        t.owner = (src.owner === undefined ? null : src.owner);
        t.road = !!src.road;
        t.pillaged = !!src.pillaged;
        t.appeal = isNum(src.appeal) ? src.appeal : 0;
        tiles.push(t);
      }
    }
    var starts = null;
    if (Array.isArray(map.starts)) starts = map.starts;
    else if (Array.isArray(map.startPositions)) starts = map.startPositions;
    else if (Array.isArray(raw && raw.starts)) starts = raw.starts;
    return { w: w, h: h, tiles: tiles, starts: starts };
  }

  /* 起始位置評分：淡水、產出、陸地比例、資源 */
  civ.tileYields = function (tile) {
    var out = { food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0 };
    if (!tile) return out;
    var base = (civ.TERRAIN_YIELDS || {})[tile.terrain] || {};
    var feat = tile.feature ? (civ.FEATURE_YIELDS || {})[tile.feature] || {} : {};
    civ.YIELD_KEYS.forEach(function (k) {
      out[k] += (base[k] || 0) + (feat[k] || 0);
    });
    if (tile.hills) out.production += 1;
    if (tile.river && civ.isLandTile(tile)) out.gold += 0; /* 河流金幣由城市中心處理 */
    if (tile.resource) {
      var def = civ.resourceDef(tile.resource);
      if (def && def.yields) {
        civ.YIELD_KEYS.forEach(function (k) { out[k] += def.yields[k] || 0; });
      }
    }
    if (tile.improvement && !tile.pillaged) {
      var impYields = {
        farm: { food: 1 }, mine: { production: 1 }, quarry: { production: 1 },
        plantation: { gold: 1 }, camp: { gold: 1 }, pasture: { production: 1 },
        fishing_boats: { food: 1 }, lumber_mill: { production: 1 },
        oil_well: { production: 2 }, offshore_rig: { production: 2 },
        seaside_resort: { gold: 2, culture: 1 }, ski_resort: { gold: 1, culture: 1 }
      }[tile.improvement];
      if (impYields) {
        civ.YIELD_KEYS.forEach(function (k) { out[k] += impYields[k] || 0; });
      }
    }
    if (tile.wonder) { out.culture += 1; out.faith += 1; }
    return out;
  };
  civ.tileYieldScore = function (tile) {
    var y = civ.tileYields(tile);
    return y.food * 1.4 + y.production * 1.3 + y.gold * 0.7 +
      y.science + y.culture + y.faith * 0.8;
  };
  civ.hasFreshWater = function (game, q, r) {
    var tile = civ.tileAt(game, q, r);
    if (!tile) return false;
    if (tile.river) return true;
    if (tile.feature === 'oasis') return true;
    var nb = civ.neighborTiles(game, q, r);
    for (var i = 0; i < nb.length; i++) {
      if (nb[i].terrain === 'lake') return true;
      if (nb[i].river && civ.isLandTile(nb[i])) return true;
    }
    return false;
  };
  civ.isCoastal = function (game, q, r) {
    var nb = civ.neighborTiles(game, q, r);
    for (var i = 0; i < nb.length; i++) {
      if (nb[i].terrain === 'coast' || nb[i].terrain === 'ocean') return true;
    }
    return false;
  };
  function startScore(game, tile, bias) {
    if (!civ.isLandTile(tile)) return -Infinity;
    if (tile.terrain === 'snow' || tile.terrain === 'desert') return -Infinity;
    var score = 0;
    var ring = civ.tilesInRadius(game, tile.q, tile.r, 2);
    var land = 0;
    ring.forEach(function (t) {
      if (civ.isLandTile(t)) {
        land++;
        score += civ.tileYieldScore(t);
        if (t.resource) score += 2;
        if (t.river) score += 1.5;
      } else if (t.terrain === 'coast' || t.terrain === 'lake') {
        score += 1.2;
      } else if (t.terrain === 'mountain') {
        score += 0.4;
      }
    });
    if (land < 7) score -= (7 - land) * 6;
    if (civ.hasFreshWater(game, tile.q, tile.r)) score += 14;
    if (civ.isCoastal(game, tile.q, tile.r)) score += 4;
    if (tile.hills) score += 2;
    if (bias === 'river' && tile.river) score += 8;
    if (bias === 'coast' && civ.isCoastal(game, tile.q, tile.r)) score += 8;
    if (bias === 'desert' && tile.terrain === 'desert') score += 20;
    if (bias === 'tundra' && tile.terrain === 'tundra') score += 16;
    if (bias === 'hills' && tile.hills) score += 6;
    if (bias === 'plains' && tile.terrain === 'plains') score += 5;
    if (bias === 'grassland' && tile.terrain === 'grassland') score += 5;
    if (bias === 'lake' && civ.neighborTiles(game, tile.q, tile.r)
        .some(function (t) { return t.terrain === 'lake'; })) score += 10;
    /* 邊緣懲罰 */
    var edge = Math.min(tile.q, tile.r, game.map.w - 1 - tile.q, game.map.h - 1 - tile.r);
    if (edge < 3) score -= (3 - edge) * 8;
    return score;
  }
  civ.startScore = startScore;
  function pickStartPositions(game, count, biases, rand) {
    var candidates = game.map.tiles.filter(function (t) {
      return civ.isLandTile(t) && t.terrain !== 'snow';
    });
    /* 基礎分只算一次（startScore 含半徑掃描，逐文明重算太慢） */
    var baseScore = {};
    candidates.forEach(function (t) {
      baseScore[t.r * game.map.w + t.q] = startScore(game, t, null);
    });
    function biasBonus(tile, bias) {
      if (!bias) return 0;
      if (bias === 'river' && tile.river) return 8;
      if (bias === 'coast' && civ.isCoastal(game, tile.q, tile.r)) return 8;
      if (bias === 'desert' && tile.terrain === 'desert') return 20;
      if (bias === 'tundra' && tile.terrain === 'tundra') return 16;
      if (bias === 'hills' && tile.hills) return 6;
      if (bias === 'plains' && tile.terrain === 'plains') return 5;
      if (bias === 'grassland' && tile.terrain === 'grassland') return 5;
      if (bias === 'lake' && civ.neighborTiles(game, tile.q, tile.r)
          .some(function (t) { return t.terrain === 'lake'; })) return 10;
      return 0;
    }
    var starts = [];
    var minDist = count > 10 ? 7 : count > 6 ? 9 : 11;
    /* 地圖太小時自動放寬間距，確保人人有位置 */
    while (starts.length < count && minDist >= 3) {
      starts = [];
      for (var i = 0; i < count; i++) {
        var bias = biases && biases[i];
        var best = null, bestScore = -Infinity;
        for (var j = 0; j < candidates.length; j++) {
          var t = candidates[j];
          var tooClose = false;
          for (var k = 0; k < starts.length; k++) {
            if (civ.hexDistance(starts[k].q, starts[k].r, t.q, t.r) < minDist) {
              tooClose = true;
              break;
            }
          }
          if (tooClose) continue;
          var score = baseScore[t.r * game.map.w + t.q];
          if (!isFinite(score)) continue;
          score += biasBonus(t, bias) + rand() * 6;
          if (score > bestScore) { bestScore = score; best = t; }
        }
        if (!best) break;
        starts.push({ q: best.q, r: best.r });
      }
      if (starts.length < count) minDist -= 2;
    }
    /* 最後手段：任意陸地 */
    if (starts.length < count) {
      var shuffled = rand.shuffle(candidates);
      for (var m = 0; m < shuffled.length && starts.length < count; m++) {
        var t2 = shuffled[m];
        var dup = starts.some(function (st) { return st.q === t2.q && st.r === t2.r; });
        if (!dup) starts.push({ q: t2.q, r: t2.r });
      }
    }
    return starts;
  }

  /* ================= 視野（fallback） =================
   * game.visibility[pid] = {visible:[idx...], explored:[idx...]}
   * 單位視野 2（偵察 3、丘陵/山上 +1），城市 3，領土全可見。 */

  function unitSightRange(game, unit) {
    var def = civ.unitDef(unit.type) || {};
    var range = def.class === 'recon' ? 3 : 2;
    if (def.class === 'air') range = 4;
    var tile = civ.tileAt(game, unit.q, unit.r);
    if (tile && tile.hills) range += 1;
    if (unit.promotions && unit.promotions.indexOf('ranger') >= 0) range += 1;
    return range;
  }
  function fallbackComputeVisibility(game, pid) {
    if (!game || !game.map) return { visible: [], explored: [] };
    if (!game.visibility) game.visibility = {};
    var prev = game.visibility[pid] || { visible: [], explored: [] };
    var exploredSet = {};
    arrOr(prev.explored).forEach(function (idx) { exploredSet[idx] = true; });
    var visibleSet = {};
    function reveal(q, r, range) {
      var coords = civ.hexSpiral(q, r, range);
      for (var i = 0; i < coords.length; i++) {
        var t = civ.tileAt(game, coords[i].q, coords[i].r);
        if (!t) continue;
        var idx = t.r * game.map.w + t.q;
        visibleSet[idx] = true;
        exploredSet[idx] = true;
      }
    }
    civ.unitsOf(game, pid).forEach(function (u) {
      reveal(u.q, u.r, unitSightRange(game, u));
    });
    civ.citiesOf(game, pid).forEach(function (c) {
      reveal(c.q, c.r, 3);
      arrOr(c.territory).forEach(function (idx) {
        visibleSet[idx] = true;
        exploredSet[idx] = true;
      });
    });
    /* 盟友共享視野 */
    var player = civ.getPlayer(game, pid);
    if (player) {
      keysOf(objOr(player.relations)).forEach(function (otherId) {
        var rel = player.relations[otherId];
        if (rel && rel.state === 'alliance') {
          civ.unitsOf(game, Number(otherId)).forEach(function (u) {
            reveal(u.q, u.r, 2);
          });
          civ.citiesOf(game, Number(otherId)).forEach(function (c) {
            reveal(c.q, c.r, 3);
          });
        }
      });
    }
    var result = {
      visible: keysOf(visibleSet).map(Number).sort(function (a, b) { return a - b; }),
      explored: keysOf(exploredSet).map(Number).sort(function (a, b) { return a - b; })
    };
    game.visibility[pid] = result;
    return result;
  }
  if (typeof civ.computeVisibility !== 'function') {
    civ.computeVisibility = fallbackComputeVisibility;
  }
  civ.fallbackComputeVisibility = fallbackComputeVisibility;
  civ.isVisibleTo = function (game, pid, q, r) {
    if (!game || !game.visibility || !game.visibility[pid]) return false;
    var idx = r * game.map.w + q;
    return arrOr(game.visibility[pid].visible).indexOf(idx) >= 0;
  };
  civ.isExploredBy = function (game, pid, q, r) {
    if (!game || !game.visibility || !game.visibility[pid]) return false;
    var idx = r * game.map.w + q;
    return arrOr(game.visibility[pid].explored).indexOf(idx) >= 0;
  };
  civ.refreshAllVisibility = function (game) {
    arrOr(game && game.players).forEach(function (p) {
      if (p && p.alive) {
        try { civ.computeVisibility(game, p.id); } catch (e) {
          fallbackComputeVisibility(game, p.id);
        }
      }
    });
  };

  /* ================= 單位/城市建立（fallback） =================
   * units/city 模組若已提供 spawnUnit/foundCity 則保留其版本；
   * core 內部一律透過 spawnUnitSafe/foundCitySafe 呼叫並正規化回傳。 */

  function nextId(game, kind) {
    if (!game.nextIds) game.nextIds = { city: 1, unit: 1, religion: 1, deal: 1 };
    if (!isNum(game.nextIds[kind])) game.nextIds[kind] = 1;
    return game.nextIds[kind]++;
  }
  civ.nextId = nextId;

  function makeUnit(game, pid, type, q, r) {
    var def = civ.unitDef(type) || {};
    var unit = {
      id: nextId(game, 'unit'), owner: pid, type: type, q: q, r: r,
      hp: 100, moves: isNum(def.moves) ? def.moves : 2,
      maxMoves: isNum(def.moves) ? def.moves : 2,
      xp: 0, level: 1, promotions: [], fortified: false, embarked: false,
      charges: (type === 'builder' ? 3 : type === 'military_engineer' ? 2 : 0),
      religionId: null, spreadCharges: 0, sleeping: false, alert: false,
      path: [], name: def.name || type, foundedTurn: intOr(game.turn, 1)
    };
    if (def.class === 'religious') {
      var owner = civ.getPlayer(game, pid);
      unit.religionId = owner ? owner.religionId : null;
      unit.spreadCharges = type === 'apostle' ? 3 : type === 'missionary' ? 2 : 1;
    }
    return unit;
  }
  civ.makeUnit = makeUnit;
  function fallbackSpawnUnit(game, pid, type, q, r) {
    if (!game) return null;
    if (!Array.isArray(game.units)) game.units = [];
    var tile = civ.tileAt(game, q, r);
    if (!tile) return null;
    var def = civ.unitDef(type) || {};
    var domain = def.domain || (def.class === 'naval' ? 'sea' : 'land');
    /* 目標格不合適或被同類單位佔據時，找鄰格 */
    function suitable(t) {
      if (!t) return false;
      if (domain === 'sea') return civ.isWaterTerrain(t.terrain);
      if (domain === 'air') return true;
      return civ.isLandTile(t) || t.cityId !== null;
    }
    var spot = suitable(tile) ? tile : null;
    if (spot) {
      var occupied = civ.unitsAt(game, spot.q, spot.r).some(function (u) {
        var udef = civ.unitDef(u.type) || {};
        var uCivilian = udef.class === 'civilian' || udef.class === 'religious' ||
          udef.class === 'great_person';
        var newCivilian = def.class === 'civilian' || def.class === 'religious' ||
          def.class === 'great_person';
        return uCivilian === newCivilian;
      });
      if (occupied) spot = null;
    }
    if (!spot) {
      var ring = civ.tilesInRadius(game, q, r, 2);
      for (var i = 0; i < ring.length; i++) {
        if (suitable(ring[i]) && !civ.unitAt(game, ring[i].q, ring[i].r)) {
          spot = ring[i];
          break;
        }
      }
    }
    if (!spot) spot = tile;
    var unit = makeUnit(game, pid, type, spot.q, spot.r);
    game.units.push(unit);
    return unit;
  }
  if (typeof civ.spawnUnit !== 'function') civ.spawnUnit = fallbackSpawnUnit;
  civ.fallbackSpawnUnit = fallbackSpawnUnit;
  function spawnUnitSafe(game, pid, type, q, r) {
    var before = arrOr(game.units).length;
    var result = null;
    try { result = civ.spawnUnit(game, pid, type, q, r); } catch (e) { result = null; }
    if (result && typeof result === 'object' && result.type) return result;
    if (isNum(result)) {
      var byId = civ.getUnit(game, result);
      if (byId) return byId;
    }
    if (arrOr(game.units).length > before) return game.units[game.units.length - 1];
    /* 外部實作失敗時退回 fallback */
    if (civ.spawnUnit !== fallbackSpawnUnit) {
      return fallbackSpawnUnit(game, pid, type, q, r);
    }
    return null;
  }
  civ.spawnUnitSafe = spawnUnitSafe;

  var GENERIC_CITY_NAMES = ['新城', '河畔鎮', '丘陵堡', '港灣市', '綠野城',
    '石橋鎮', '楓林市', '星野城', '湖光鎮', '風車村', '銅山城', '鹽田鎮',
    '松濤市', '雲端堡', '潮汐港', '麥田鎮', '鐵匠村', '書院城', '燈塔港', '花都'];
  civ.nextCityName = function (game, pid) {
    var player = civ.getPlayer(game, pid);
    var used = {};
    arrOr(game && game.cities).forEach(function (c) { used[c.name] = true; });
    var pool = [];
    if (player) {
      var def = civ.civDef(player.civId);
      if (def && Array.isArray(def.cityNames)) pool = pool.concat(def.cityNames);
      if (def && def.capital) pool.unshift(def.capital);
      if (player.isCityState && player.name) pool.unshift(player.name);
    }
    pool = pool.concat(GENERIC_CITY_NAMES);
    for (var i = 0; i < pool.length; i++) {
      if (!used[pool[i]]) return pool[i];
    }
    var base = pool[0] || '新城';
    var n = 2;
    while (used[base + ' ' + n]) n++;
    return base + ' ' + n;
  };

  function makeCity(game, pid, q, r, name) {
    var player = civ.getPlayer(game, pid);
    var isFirst = civ.citiesOf(game, pid).length === 0;
    var city = {
      id: nextId(game, 'city'), owner: pid,
      name: name || civ.nextCityName(game, pid),
      q: q, r: r, pop: 1, food: 0,
      productionQueue: [], productionProgress: 0,
      buildings: [], districts: { city_center: { q: q, r: r } },
      workedTiles: [], territory: [], hp: 200, maxHp: 200, walls: 0,
      isCapital: isFirst && !(player && player.isCityState) ? true : isFirst,
      originalOwner: pid, foundedTurn: intOr(game.turn, 1),
      loyalty: 100, amenities: 0, housing: 2,
      religionPressure: {}, majorityReligion: null,
      tradeRoutes: [], governor: null, projects: [],
      borderProgress: 0, cultureStored: 0, lastYields: null
    };
    return city;
  }
  civ.makeCity = makeCity;
  function claimTerritory(game, city, radius) {
    var tiles = civ.tilesInRadius(game, city.q, city.r, radius);
    tiles.forEach(function (t) {
      var idx = t.r * game.map.w + t.q;
      if (t.owner === null || t.owner === undefined) {
        t.owner = city.owner;
        if (city.territory.indexOf(idx) < 0) city.territory.push(idx);
      } else if (t.owner === city.owner && city.territory.indexOf(idx) < 0) {
        city.territory.push(idx);
      }
    });
  }
  civ.claimTerritory = claimTerritory;
  function fallbackFoundCity(game, pid, q, r, name) {
    if (!game) return null;
    if (!Array.isArray(game.cities)) game.cities = [];
    var tile = civ.tileAt(game, q, r);
    if (!tile || !civ.isLandTile(tile)) return null;
    if (civ.cityAt(game, q, r)) return null;
    var city = makeCity(game, pid, q, r, name);
    game.cities.push(city);
    tile.cityId = city.id;
    tile.owner = pid;
    tile.district = 'city_center';
    tile.improvement = null;
    tile.feature = null;
    claimTerritory(game, city, 1);
    var player = civ.getPlayer(game, pid);
    if (player && (player.capitalCityId === null || player.capitalCityId === undefined)) {
      player.capitalCityId = city.id;
      city.isCapital = true;
    }
    civ.log(game, 'city', civ.playerName(game, pid) + ' 建立了城市「' + city.name + '」。', pid);
    try { civ.computeVisibility(game, pid); } catch (e) { /* ignore */ }
    return city;
  }
  if (typeof civ.foundCity !== 'function') civ.foundCity = fallbackFoundCity;
  civ.fallbackFoundCity = fallbackFoundCity;
  function foundCitySafe(game, pid, q, r, name) {
    var before = arrOr(game.cities).length;
    var result = null;
    try { result = civ.foundCity(game, pid, q, r, name); } catch (e) { result = null; }
    if (result && typeof result === 'object' && result.name) {
      normalizeCityShape(game, result);
      return result;
    }
    if (isNum(result)) {
      var byId = civ.getCity(game, result);
      if (byId) { normalizeCityShape(game, byId); return byId; }
    }
    if (arrOr(game.cities).length > before) {
      var created = game.cities[game.cities.length - 1];
      normalizeCityShape(game, created);
      return created;
    }
    if (civ.foundCity !== fallbackFoundCity) {
      return fallbackFoundCity(game, pid, q, r, name);
    }
    return null;
  }
  civ.foundCitySafe = foundCitySafe;
  /* 外部 foundCity 產出的城市補齊 core 需要的欄位 */
  function normalizeCityShape(game, city) {
    if (!city) return city;
    var defaults = {
      pop: 1, food: 0, productionQueue: [], productionProgress: 0,
      buildings: [], districts: {}, workedTiles: [], territory: [],
      hp: 200, maxHp: 200, walls: 0, isCapital: false,
      foundedTurn: intOr(game && game.turn, 1), loyalty: 100,
      amenities: 0, housing: 2, religionPressure: {},
      majorityReligion: null, tradeRoutes: [], governor: null,
      projects: [], borderProgress: 0, originalOwner: city.owner
    };
    keysOf(defaults).forEach(function (k) {
      if (city[k] === undefined || city[k] === null) {
        if (k === 'majorityReligion' || k === 'governor') {
          if (city[k] === undefined) city[k] = null;
        } else city[k] = deepClone(defaults[k]);
      }
    });
    if (!city.districts.city_center) {
      city.districts.city_center = { q: city.q, r: city.r };
    }
    var tile = civ.tileAt(game, city.q, city.r);
    if (tile) {
      if (tile.cityId === null || tile.cityId === undefined) tile.cityId = city.id;
      if (tile.owner === null || tile.owner === undefined) tile.owner = city.owner;
    }
    if (!city.territory.length) claimTerritory(game, city, 1);
    var player = civ.getPlayer(game, city.owner);
    if (player && (player.capitalCityId === null || player.capitalCityId === undefined) &&
        civ.citiesOf(game, city.owner).length <= 1) {
      player.capitalCityId = city.id;
      city.isCapital = true;
    }
    return city;
  }
  civ.normalizeCityShape = normalizeCityShape;

  /* ================= 玩家建立 ================= */

  var PLAYER_COLORS = ['#9bc53d', '#c0392b', '#2471a3', '#d4ac0d', '#8e44ad',
    '#e67e22', '#148f77', '#b03a2e', '#2e5aa8', '#922b21', '#7d6608', '#5dade2',
    '#af7ac5', '#f39c12', '#48c9b0', '#ec7063'];
  function makePlayer(id, civDef, opts) {
    opts = objOr(opts);
    var player = {
      id: id,
      civId: civDef ? civDef.id : (opts.civId || 'unknown'),
      leaderName: opts.leaderName || (civDef && civDef.leaderName) || '領袖',
      name: opts.name || (civDef && civDef.name) || ('文明 ' + id),
      color: opts.color || (civDef && civDef.color) || PLAYER_COLORS[id % PLAYER_COLORS.length],
      isHuman: !!opts.isHuman,
      isCityState: !!opts.isCityState,
      isBarbarian: !!opts.isBarbarian,
      cityStateType: opts.cityStateType || null,
      alive: true,
      gold: 0, faith: 0, science: 0, culture: 0,
      totalScienceEarned: 0, totalCultureEarned: 0, totalFaithEarned: 0,
      totalGoldEarned: 0,
      techs: {}, civics: {}, currentTech: null, researchProgress: {},
      currentCivic: null, civicProgress: {},
      government: 'chiefdom', policies: [],
      resources: {}, strategic: {},
      relations: {}, envoys: {},
      religionId: null, pantheonId: null,
      eraScore: 0, eraScoreThisEra: 0,
      goldenAge: { active: false, untilEra: -1 },
      darkAge: false, heroicAge: false,
      score: 0, capitalCityId: null, capitalCapturedBy: null,
      diplomaticFavor: 0, diplomaticVictoryPoints: 0,
      tourism: 0, visitingTourists: 0, domesticTourists: 0,
      grievances: {}, metPlayers: {},
      spaceStage: 0, spaceProgress: 0,
      greatPeopleEarned: [], tradeRouteCapacity: 1,
      yieldMultiplier: 1, combatBonus: 0,
      difficultyBonuses: {},
      lifetimeCulture: 0, lifetimeTourism: 0,
      greatPeoplePoints: {}, eurekas: {}, inspirations: {},
      researchQueue: [], civicQueue: [], greatWorks: [],
      govHistory: [], legacyBonuses: {}, spaceProjects: {},
      dedications: [], age: 'normal', eraIndex: 0,
      futureTechCount: 0, futureCivicCount: 0, anarchyTurns: 0,
      eliminatedTurn: null, foundedReligionTurn: null,
      wondersBuiltCount: 0, citiesFounded: 0, unitsLost: 0, unitsKilled: 0
    };
    return player;
  }
  civ.makePlayer = makePlayer;

  function applyDifficultyBonuses(game, player, difficulty) {
    var bonuses = {};
    if (player.isBarbarian) {
      player.combatBonus = difficulty.barbarianStrength || 0;
      bonuses.combatBonus = player.combatBonus;
      player.difficultyBonuses = bonuses;
      return bonuses;
    }
    if (player.isCityState) {
      player.yieldMultiplier = 1 + Math.max(0, (difficulty.aiYieldBonus || 0) * 0.5);
      player.combatBonus = Math.max(0, difficulty.aiCombatBonus || 0);
      player.gold = 50;
      bonuses.yieldMultiplier = player.yieldMultiplier;
      player.difficultyBonuses = bonuses;
      return bonuses;
    }
    if (player.isHuman) {
      player.yieldMultiplier = 1 + (difficulty.playerYieldBonus || 0);
      player.gold = difficulty.playerGold || 0;
      if (difficulty.id === 'settler' || difficulty.id === 'chieftain') {
        player.faith = 25;
        bonuses.faith = 25;
      }
      bonuses.yieldMultiplier = player.yieldMultiplier;
      bonuses.gold = player.gold;
    } else {
      player.yieldMultiplier = 1 + (difficulty.aiYieldBonus || 0);
      player.combatBonus = difficulty.aiCombatBonus || 0;
      /* AI 起始資源隨難度增加 */
      var tier = arrOr(civ.DIFFICULTIES).findIndex(function (d) {
        return d.id === difficulty.id;
      });
      player.gold = Math.max(0, tier - 3) * 40;
      player.faith = Math.max(0, tier - 4) * 20;
      bonuses.yieldMultiplier = player.yieldMultiplier;
      bonuses.combatBonus = player.combatBonus;
      bonuses.gold = player.gold;
      bonuses.extraUnits = arrOr(difficulty.aiExtraUnits).slice();
    }
    player.difficultyBonuses = bonuses;
    return bonuses;
  }
  civ.applyDifficultyBonuses = applyDifficultyBonuses;

  function firstAvailableTech(player) {
    var techs = arrOr(civ.TECHS);
    for (var i = 0; i < techs.length; i++) {
      var t = techs[i];
      if (player.techs[t.id]) continue;
      var prereq = arrOr(t.prereq);
      var ok = prereq.every(function (p) { return !!player.techs[p]; });
      if (ok) return t.id;
    }
    return null;
  }
  function firstAvailableCivic(player) {
    var civics = arrOr(civ.CIVICS);
    for (var i = 0; i < civics.length; i++) {
      var c = civics[i];
      if (player.civics[c.id]) continue;
      var prereq = arrOr(c.prereq);
      var ok = prereq.every(function (p) { return !!player.civics[p]; });
      if (ok) return c.id;
    }
    return null;
  }
  civ.availableTechs = function (game, pid) {
    var player = civ.getPlayer(game, pid);
    if (!player) return [];
    return arrOr(civ.TECHS).filter(function (t) {
      if (player.techs[t.id]) return false;
      return arrOr(t.prereq).every(function (p) { return !!player.techs[p]; });
    });
  };
  civ.availableCivics = function (game, pid) {
    var player = civ.getPlayer(game, pid);
    if (!player) return [];
    return arrOr(civ.CIVICS).filter(function (c) {
      if (player.civics[c.id]) return false;
      return arrOr(c.prereq).every(function (p) { return !!player.civics[p]; });
    });
  };
  function grantStartingResearch(game, player, startEra) {
    /* 起始時代 > 0 時，授予該時代之前全部科技/市政（示意簡化） */
    if (startEra > 0) {
      arrOr(civ.TECHS).forEach(function (t) {
        if (civ.eraIndexOf(t.era) < startEra) player.techs[t.id] = true;
      });
      arrOr(civ.CIVICS).forEach(function (c) {
        if (civ.eraIndexOf(c.era) < startEra) player.civics[c.id] = true;
      });
      var govByEra = ['chiefdom', 'autocracy', 'monarchy', 'merchant_republic',
        'democracy', 'democracy', 'democracy', 'democracy', 'democracy'];
      player.government = govByEra[clamp(startEra, 0, 8)];
      player.gold += startEra * 200;
      player.faith += startEra * 50;
    }
    player.currentTech = firstAvailableTech(player);
    player.currentCivic = firstAvailableCivic(player);
    if (!player.policies.length) {
      player.policies = player.isHuman ? [] : ['discipline', 'urban_planning'];
    }
  }

  /* ================= 建立遊戲 ================= */

  civ.createGame = function (opts) {
    opts = objOr(opts);
    var settings = civ.normalizeSettings(opts);
    var seed = (opts.seed === undefined || opts.seed === null)
      ? Math.floor(Math.random() * 1000000000)
      : opts.seed;
    settings.seed = seed;
    var rand = makeStreamRng(hashSeed(seed) ^ 0x51ab);
    var game = {
      version: 1, seed: seed, rngState: hashSeed(seed),
      turn: 1, year: civ.yearForTurn(1, settings.speed),
      eraIndex: settings.startEra,
      map: null, players: [], cities: [], units: [], religions: [],
      deals: [], log: [], settings: settings, visibility: {},
      greatPeople: { claimed: [], points: {} },
      wondersBuilt: {}, winner: null, victoryType: null,
      history: [], nextIds: { city: 1, unit: 1, religion: 1, deal: 1 },
      startedAt: nowMs(), lastAutosaveTurn: 0, eventsFired: {}
    };
    /* 地圖：外部 generateMap 優先，失敗或缺席用 fallback */
    var rawMap = null;
    var mapOpts = {
      seed: seed, w: settings.w, h: settings.h,
      mapSize: settings.mapSize, mapType: settings.mapType,
      seaLevel: settings.seaLevel, rainfall: settings.rainfall,
      temperature: settings.temperature, worldAge: settings.worldAge,
      resources: settings.resources,
      numPlayers: 1 + settings.numAI, numCityStates: settings.numCityStates
    };
    if (typeof civ.generateMap === 'function' && !civ._generateMapIsFallback) {
      try { rawMap = civ.generateMap(mapOpts); } catch (e) { rawMap = null; }
      game.map = normalizeMap(rawMap, settings);
    }
    if (!game.map) {
      game.map = normalizeMap(fallbackGenerateMap(mapOpts), settings);
    }
    if (!game.map) throw new Error('地圖生成失敗');
    settings.w = game.map.w;
    settings.h = game.map.h;

    /* 文明選擇：人類指定優先，AI 指定或隨機不重複 */
    var civPool = arrOr(civ.CIVS).filter(function (c) {
      return c && c.id && !c.isCityState;
    });
    if (!civPool.length) {
      civPool = [{ id: 'kavalan', name: '噶瑪蘭', leaderName: '領袖', color: '#9bc53d', capital: '新社', cityNames: ['新社'] }];
    }
    var usedCivIds = {};
    function takeCiv(preferredId) {
      if (preferredId) {
        var found = civPool.filter(function (c) { return c.id === preferredId; })[0];
        if (found && !usedCivIds[found.id]) {
          usedCivIds[found.id] = true;
          return found;
        }
        if (found) return found; /* 允許重複指定時共用定義 */
      }
      var shuffled = rand.shuffle(civPool);
      for (var i = 0; i < shuffled.length; i++) {
        if (!usedCivIds[shuffled[i].id]) {
          usedCivIds[shuffled[i].id] = true;
          return shuffled[i];
        }
      }
      return shuffled[0];
    }
    var difficulty = civ.difficultyDef(settings.difficulty);
    var humanDef = takeCiv(settings.humanCivId || opts.humanCivId);
    var human = makePlayer(0, humanDef, { isHuman: true });
    game.players.push(human);
    var aiDefs = [];
    for (var a = 0; a < settings.numAI; a++) {
      var pref = settings.aiCivIds ? settings.aiCivIds[a] : null;
      aiDefs.push(takeCiv(pref));
    }
    aiDefs.forEach(function (def, i) {
      game.players.push(makePlayer(i + 1, def, {}));
    });
    /* 城邦 */
    var csPool = rand.shuffle(arrOr(civ.CITY_STATES));
    var csTypes = keysOf(civ.CITY_STATE_TYPES);
    for (var cs = 0; cs < settings.numCityStates; cs++) {
      var csDef = csPool[cs % Math.max(1, csPool.length)] || {
        id: 'cs_' + cs, name: '城邦' + (cs + 1), type: 'commercial', color: '#aab7b8'
      };
      var csPlayer = makePlayer(game.players.length, null, {
        isCityState: true,
        civId: csDef.id + (cs >= csPool.length ? '_' + cs : ''),
        name: csDef.name + (cs >= csPool.length ? ' ' + (Math.floor(cs / csPool.length) + 1) : ''),
        leaderName: csDef.name + '議會',
        color: csDef.color || '#aab7b8',
        cityStateType: csDef.type || csTypes[cs % csTypes.length]
      });
      game.players.push(csPlayer);
    }
    /* 蠻族偽玩家 */
    var barbarian = null;
    if (settings.barbarians) {
      barbarian = makePlayer(game.players.length, null, {
        isBarbarian: true, civId: 'barbarians', name: '蠻族',
        leaderName: '蠻族酋長', color: '#616a6b'
      });
      game.players.push(barbarian);
    }
    game.players.forEach(function (p) {
      applyDifficultyBonuses(game, p, difficulty);
      grantStartingResearch(game, p, settings.startEra);
      game.greatPeople.points[p.id] = {};
    });
    /* 起始位置：主要文明 + 城邦 */
    var starters = game.players.filter(function (p) { return !p.isBarbarian; });
    var biases = starters.map(function (p) {
      var def = civ.civDef(p.civId);
      return def ? def.startBias : null;
    });
    var starts = null;
    if (game.map.starts && game.map.starts.length >= starters.length) {
      starts = game.map.starts.slice(0, starters.length).map(function (s) {
        return { q: intOr(s.q, 0), r: intOr(s.r, 0) };
      });
      /* 驗證起始格為陸地，否則重挑 */
      var valid = starts.every(function (s) {
        var t = civ.tileAt(game, s.q, s.r);
        return t && civ.isLandTile(t);
      });
      if (!valid) starts = null;
    }
    if (!starts) starts = pickStartPositions(game, starters.length, biases, rand);
    delete game.map.starts;
    starters.forEach(function (player, i) {
      var start = starts[i] || { q: Math.floor(game.map.w / 2), r: Math.floor(game.map.h / 2) };
      player.startQ = start.q;
      player.startR = start.r;
      if (player.isCityState) {
        /* 城邦立即建都並駐軍 */
        var csCity = foundCitySafe(game, player.id, start.q, start.r, player.name);
        if (csCity) {
          csCity.pop = 2;
          csCity.isCapital = true;
          player.capitalCityId = csCity.id;
          player.citiesFounded = 1;
        }
        spawnUnitSafe(game, player.id, 'warrior', start.q, start.r);
        spawnUnitSafe(game, player.id, 'warrior', start.q, start.r);
      } else {
        spawnUnitSafe(game, player.id, 'settler', start.q, start.r);
        var escort = player.isHuman ? 'warrior' : (rand() < 0.5 ? 'warrior' : 'scout');
        spawnUnitSafe(game, player.id, escort, start.q, start.r);
        if (!player.isHuman) {
          arrOr(difficulty.aiExtraUnits).forEach(function (type) {
            spawnUnitSafe(game, player.id, type, start.q, start.r);
          });
        }
        if (settings.startEra >= 2) {
          spawnUnitSafe(game, player.id, 'builder', start.q, start.r);
          spawnUnitSafe(game, player.id, 'settler', start.q, start.r);
        }
      }
    });
    /* 初始外交：蠻族與所有人交戰，其餘未相遇 */
    game.players.forEach(function (p) {
      game.players.forEach(function (other) {
        if (p.id === other.id) return;
        if (p.isBarbarian || other.isBarbarian) {
          p.relations[other.id] = {
            state: 'war', opinion: -100, grievances: 0,
            sinceTurn: 1, metTurn: 1
          };
          p.metPlayers[other.id] = true;
        }
      });
    });
    civ.refreshAllVisibility(game);
    /* 相鄰起始文明視為已相遇 */
    civ.updateMeetings(game);
    civ.log(game, 'welcome',
      '歡迎來到 WhiskyBoss 文明（示意模擬）。你領導' + human.name +
      '（' + human.leaderName + '），於' + civ.formatYear(game.year) +
      '在未知大陸展開拓荒。', human.id);
    civ.log(game, 'welcome',
      '地圖：' + civ.mapSizeDef(settings.mapSize).name + '（' + game.map.w +
      '×' + game.map.h + '），難度：' + difficulty.name +
      '，速度：' + civ.SPEEDS[settings.speed].name +
      '，對手 ' + settings.numAI + ' 個文明、' + settings.numCityStates + ' 個城邦。',
      human.id);
    civ.log(game, 'tip',
      '建議先讓拓荒者在淡水旁建立首都，再派戰士探索周邊地形與村落。',
      human.id);
    game.players.forEach(function (p) {
      p.score = civ.computeScore(game, p.id);
    });
    civ.recordHistory(game);
    return game;
  };

  /* ================= 外交關係 helpers ================= */

  function ensureRelation(game, a, b) {
    var pa = civ.getPlayer(game, a);
    if (!pa) return null;
    if (!pa.relations) pa.relations = {};
    if (!pa.relations[b]) {
      pa.relations[b] = {
        state: 'peace', opinion: 0, grievances: 0,
        sinceTurn: intOr(game.turn, 1), metTurn: null
      };
    }
    return pa.relations[b];
  }
  civ.ensureRelation = ensureRelation;
  civ.relationBetween = function (game, a, b) {
    var pa = civ.getPlayer(game, a);
    if (!pa || !pa.relations) return null;
    return pa.relations[b] || null;
  };
  civ.hasMet = function (game, a, b) {
    if (a === b) return true;
    var pa = civ.getPlayer(game, a);
    if (pa && pa.metPlayers && pa.metPlayers[b]) return true;
    var pb = civ.getPlayer(game, b);
    return !!(pb && pb.metPlayers && pb.metPlayers[a]);
  };
  civ.meetPlayers = function (game, a, b, silent) {
    if (a === b) return false;
    var pa = civ.getPlayer(game, a), pb = civ.getPlayer(game, b);
    if (!pa || !pb) return false;
    var already = civ.hasMet(game, a, b);
    pa.metPlayers[b] = true;
    pb.metPlayers[a] = true;
    var rab = ensureRelation(game, a, b);
    var rba = ensureRelation(game, b, a);
    if (rab && rab.metTurn === null) rab.metTurn = intOr(game.turn, 1);
    if (rba && rba.metTurn === null) rba.metTurn = intOr(game.turn, 1);
    if (!already && !silent) {
      if (pa.isHuman) {
        civ.notify(game, a, '初次接觸',
          '你遇見了' + pb.name + '（領袖：' + pb.leaderName + '）。', 'diplomacy');
      }
      if (pb.isHuman) {
        civ.notify(game, b, '初次接觸',
          '你遇見了' + pa.name + '（領袖：' + pa.leaderName + '）。', 'diplomacy');
      }
      /* 時代分數：首次接觸新文明 */
      pa.eraScore = (pa.eraScore || 0) + 1;
      pa.eraScoreThisEra = (pa.eraScoreThisEra || 0) + 1;
      pb.eraScore = (pb.eraScore || 0) + 1;
      pb.eraScoreThisEra = (pb.eraScoreThisEra || 0) + 1;
    }
    return !already;
  };
  civ.updateMeetings = function (game) {
    if (!game) return 0;
    var meetings = 0;
    var players = arrOr(game.players).filter(function (p) {
      return p && p.alive && !p.isBarbarian;
    });
    /* 以單位/城市位置鄰近判定相遇（距離 <=2） */
    var positions = {};
    players.forEach(function (p) {
      var pts = [];
      civ.unitsOf(game, p.id).forEach(function (u) { pts.push(u); });
      civ.citiesOf(game, p.id).forEach(function (c) { pts.push(c); });
      positions[p.id] = pts;
    });
    for (var i = 0; i < players.length; i++) {
      for (var j = i + 1; j < players.length; j++) {
        var a = players[i], b = players[j];
        if (civ.hasMet(game, a.id, b.id)) continue;
        var near = false;
        var pa = positions[a.id], pb = positions[b.id];
        for (var x = 0; x < pa.length && !near; x++) {
          for (var y = 0; y < pb.length && !near; y++) {
            if (civ.hexDistance(pa[x].q, pa[x].r, pb[y].q, pb[y].r) <= 2) near = true;
          }
        }
        if (near && civ.meetPlayers(game, a.id, b.id)) meetings++;
      }
    }
    return meetings;
  };
  civ.isAtWar = function (game, a, b) {
    if (a === b) return false;
    var rab = civ.relationBetween(game, a, b);
    var rba = civ.relationBetween(game, b, a);
    if (rab && rab.state === 'war') return true;
    if (rba && rba.state === 'war') return true;
    var pa = civ.getPlayer(game, a), pb = civ.getPlayer(game, b);
    if (pa && pb && (pa.isBarbarian || pb.isBarbarian)) return true;
    return false;
  };
  civ.isAllied = function (game, a, b) {
    var rab = civ.relationBetween(game, a, b);
    return !!(rab && rab.state === 'alliance');
  };
  civ.declareWar = function (game, a, b, reason) {
    var pa = civ.getPlayer(game, a), pb = civ.getPlayer(game, b);
    if (!pa || !pb || a === b) return false;
    if (civ.isAtWar(game, a, b)) return false;
    civ.meetPlayers(game, a, b, true);
    var rab = ensureRelation(game, a, b);
    var rba = ensureRelation(game, b, a);
    rab.state = 'war'; rab.sinceTurn = intOr(game.turn, 1);
    rab.opinion = Math.min(rab.opinion || 0, -60);
    rba.state = 'war'; rba.sinceTurn = intOr(game.turn, 1);
    rba.opinion = Math.min(rba.opinion || 0, -60);
    rba.grievances = (rba.grievances || 0) + 100;
    pb.grievances[a] = (pb.grievances[a] || 0) + 100;
    civ.log(game, 'war', pa.name + ' 向 ' + pb.name + ' 宣戰！' +
      (reason ? '（' + reason + '）' : ''), null);
    if (pb.isHuman) {
      civ.notify(game, b, '宣戰', pa.name + ' 已向你宣戰，邊境城市務必加強防禦。', 'war');
    }
    return true;
  };
  civ.makePeace = function (game, a, b) {
    var pa = civ.getPlayer(game, a), pb = civ.getPlayer(game, b);
    if (!pa || !pb || !civ.isAtWar(game, a, b)) return false;
    if (pa.isBarbarian || pb.isBarbarian) return false;
    var rab = ensureRelation(game, a, b);
    var rba = ensureRelation(game, b, a);
    rab.state = 'peace'; rab.sinceTurn = intOr(game.turn, 1);
    rba.state = 'peace'; rba.sinceTurn = intOr(game.turn, 1);
    civ.log(game, 'diplomacy', pa.name + ' 與 ' + pb.name + ' 締結和平條約。', null);
    return true;
  };
  civ.addGrievances = function (game, againstPid, fromPid, amount, reason) {
    var p = civ.getPlayer(game, againstPid);
    if (!p) return;
    if (!p.grievances) p.grievances = {};
    p.grievances[fromPid] = (p.grievances[fromPid] || 0) + amount;
    var rel = ensureRelation(game, againstPid, fromPid);
    if (rel) {
      rel.grievances = (rel.grievances || 0) + amount;
      rel.opinion = clamp((rel.opinion || 0) - amount * 0.2, -100, 100);
    }
    if (reason && p.isHuman) {
      civ.notify(game, againstPid, '不滿', reason, 'diplomacy');
    }
  };
  civ.opinionLabel = function (opinion) {
    if (opinion >= 60) return '親密盟友';
    if (opinion >= 30) return '友好';
    if (opinion >= 10) return '略有好感';
    if (opinion > -10) return '中立';
    if (opinion > -30) return '冷淡';
    if (opinion > -60) return '敵視';
    return '不共戴天';
  };

  /* ================= 城市產出（fallback） =================
   * city 模組提供 civ.cityYields 時優先使用；此處為基本版：
   * 中心格 + 最佳 workedTiles + 建築/區域 + 人口 + 貿易路線。 */

  function emptyYields() {
    return { food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0, tourism: 0 };
  }
  civ.emptyYields = emptyYields;
  function addYields(target, src, mult) {
    if (!src) return target;
    var m = mult === undefined ? 1 : mult;
    civ.YIELD_KEYS.concat(['tourism']).forEach(function (k) {
      if (isNum(src[k])) target[k] = (target[k] || 0) + src[k] * m;
    });
    return target;
  }
  civ.addYields = addYields;

  function basicCityYields(game, city) {
    var y = emptyYields();
    if (!game || !city) return y;
    var center = civ.tileAt(game, city.q, city.r);
    if (center) {
      var cy = civ.tileYields(center);
      /* 市中心保底 2 食物 1 生產力 */
      y.food += Math.max(2, cy.food);
      y.production += Math.max(1, cy.production);
      y.gold += cy.gold;
      if (center.river) y.gold += 1;
      if (civ.isCoastal(game, city.q, city.r)) y.gold += 1;
    }
    /* 工作地塊：領土內最佳 pop 格（排除中心與區域格） */
    var territoryTiles = arrOr(city.territory)
      .map(function (idx) { return civ.tileByIndex(game, idx); })
      .filter(function (t) {
        return t && !(t.q === city.q && t.r === city.r) && !t.district;
      })
      .sort(function (a, b) {
        return civ.tileYieldScore(b) - civ.tileYieldScore(a);
      });
    var worked = territoryTiles.slice(0, Math.max(0, city.pop));
    city.workedTiles = worked.map(function (t) { return t.r * game.map.w + t.q; });
    worked.forEach(function (t) { addYields(y, civ.tileYields(t)); });
    /* 人口基礎產出 */
    y.science += city.pop * 0.5;
    y.culture += city.pop * 0.3;
    /* 建築與區域 */
    arrOr(city.buildings).forEach(function (bid) {
      var def = civ.buildingDef(bid);
      if (def && def.yields) addYields(y, def.yields);
    });
    keysOf(objOr(city.districts)).forEach(function (did) {
      if (did === 'city_center') return;
      var def = civ.districtDef(did);
      if (def && def.yields) addYields(y, def.yields);
      /* 相鄰加成簡化：學院靠山、聖地靠山、商業靠河/港、工業靠礦 */
      var spot = city.districts[did];
      if (spot && isNum(spot.q)) {
        var nb = civ.neighborTiles(game, spot.q, spot.r);
        nb.forEach(function (t) {
          if ((did === 'campus' || did === 'holy_site') && t.terrain === 'mountain') {
            y[did === 'campus' ? 'science' : 'faith'] += 1;
          }
          if (did === 'commercial_hub' && (t.river || t.district === 'harbor')) y.gold += 1;
          if (did === 'industrial_zone' && (t.resource === 'iron' || t.resource === 'coal' ||
              t.improvement === 'mine')) y.production += 1;
          if (did === 'theater_square' && t.wonder) y.culture += 1;
          if (did === 'harbor' && (t.resource === 'fish' || t.resource === 'crabs')) y.gold += 1;
        });
      }
    });
    /* 奇觀（建於本城者記錄於 city.wonders 或 game.wondersBuilt） */
    arrOr(city.wonders).forEach(function (wid) {
      var def = civ.wonderDef(wid);
      if (def) {
        if (def.yields) addYields(y, def.yields);
        y.tourism += def.tourism || 0;
      }
    });
    /* 貿易路線（出發城市獲得產出） */
    arrOr(city.tradeRoutes).forEach(function (route) {
      if (route && route.yields) addYields(y, route.yields);
      else if (route) { y.gold += 3; y.food += 1; }
    });
    /* 宜居度修正：負宜居降低全產出，正宜居小幅提升 */
    var amen = isNum(city.amenities) ? city.amenities : 0;
    var amenMult = amen >= 3 ? 1.1 : amen >= 1 ? 1.05 :
      amen <= -3 ? 0.8 : amen <= -1 ? 0.9 : 1;
    civ.YIELD_KEYS.forEach(function (k) { y[k] *= amenMult; });
    /* 忠誠度過低產出打折 */
    if (isNum(city.loyalty) && city.loyalty < 50) {
      civ.YIELD_KEYS.forEach(function (k) { y[k] *= 0.75; });
    }
    civ.YIELD_KEYS.concat(['tourism']).forEach(function (k) {
      y[k] = round2(y[k]);
    });
    return y;
  }
  civ.basicCityYields = basicCityYields;
  function cityYieldsSafe(game, city) {
    if (typeof civ.cityYields === 'function') {
      try {
        var y = civ.cityYields(game, city);
        if (y && typeof y === 'object') {
          var out = emptyYields();
          addYields(out, y);
          return out;
        }
      } catch (e) { /* fall through */ }
    }
    return basicCityYields(game, city);
  }
  civ.cityYieldsSafe = cityYieldsSafe;

  /* 住房/宜居度基本重算（city 模組缺席時） */
  function recalcCityBasics(game, city) {
    var housing = 2;
    if (civ.hasFreshWater(game, city.q, city.r)) housing += 3;
    else if (civ.isCoastal(game, city.q, city.r)) housing += 1;
    arrOr(city.buildings).forEach(function (bid) {
      var def = civ.buildingDef(bid);
      if (def) housing += def.housing || 0;
    });
    if (city.districts && city.districts.aqueduct) housing += 2;
    if (city.districts && city.districts.neighborhood) housing += 4;
    var farms = 0;
    arrOr(city.territory).forEach(function (idx) {
      var t = civ.tileByIndex(game, idx);
      if (t && (t.improvement === 'farm' || t.improvement === 'pasture' ||
          t.improvement === 'plantation' || t.improvement === 'camp')) farms++;
    });
    housing += Math.floor(farms / 2) * 0.5;
    city.housing = round1(housing);
    /* 宜居度：奢侈品種類 + 娛樂建築 - 人口需求 */
    var luxuries = {};
    civ.citiesOf(game, city.owner).forEach(function (c) {
      arrOr(c.territory).forEach(function (idx) {
        var t = civ.tileByIndex(game, idx);
        if (t && t.resource && t.improvement) {
          var def = civ.resourceDef(t.resource);
          if (def && def.kind === 'luxury') luxuries[t.resource] = true;
        }
      });
    });
    var amenities = Math.min(4, countKeys(luxuries));
    arrOr(city.buildings).forEach(function (bid) {
      var def = civ.buildingDef(bid);
      if (def) amenities += def.amenities || 0;
    });
    if (city.districts && city.districts.entertainment_complex) amenities += 1;
    if (city.districts && city.districts.water_park) amenities += 1;
    var needed = Math.max(0, Math.floor((city.pop - 2) / 2));
    city.amenities = amenities - needed;
    return city;
  }
  civ.recalcCityBasics = recalcCityBasics;

  /* ================= 玩家經濟 ================= */

  civ.unitMaintenance = function (game, pid) {
    var total = 0;
    civ.unitsOf(game, pid).forEach(function (u) {
      var def = civ.unitDef(u.type) || {};
      total += isNum(def.maintenance) ? def.maintenance : 0;
    });
    return total;
  };
  civ.buildingMaintenance = function (game, pid) {
    var total = 0;
    civ.citiesOf(game, pid).forEach(function (city) {
      arrOr(city.buildings).forEach(function (bid) {
        var def = civ.buildingDef(bid);
        if (def) total += def.maintenance || 0;
      });
      keysOf(objOr(city.districts)).forEach(function (did) {
        if (did === 'city_center') return;
        var def = civ.districtDef(did);
        if (def) total += def.maintenance || 0;
      });
    });
    return total;
  };
  civ.tradeRouteIncome = function (game, pid) {
    var gold = 0, routes = 0;
    civ.citiesOf(game, pid).forEach(function (city) {
      arrOr(city.tradeRoutes).forEach(function (route) {
        routes++;
        if (route && route.yields && isNum(route.yields.gold)) gold += route.yields.gold;
        else gold += 3;
      });
    });
    return { gold: gold, routes: routes };
  };
  civ.playerYields = function (game, pid) {
    var out = emptyYields();
    var player = civ.getPlayer(game, pid);
    if (!player) return out;
    civ.citiesOf(game, pid).forEach(function (city) {
      addYields(out, cityYieldsSafe(game, city));
    });
    /* 城邦使節加成：每城邦依類型與使節數給予首都/全域加成（簡化） */
    if (!player.isCityState && !player.isBarbarian) {
      keysOf(objOr(player.envoys)).forEach(function (csId) {
        var count = player.envoys[csId] || 0;
        if (count <= 0) return;
        var cs = civ.getPlayer(game, Number(csId));
        if (!cs || !cs.isCityState) return;
        var tier = count >= 6 ? 3 : count >= 3 ? 2 : 1;
        var perCity = Math.max(1, civ.citiesOf(game, pid).length);
        var bonus = tier * Math.min(perCity, 4) * 0.5;
        if (cs.cityStateType === 'scientific') out.science += bonus;
        else if (cs.cityStateType === 'cultural') out.culture += bonus;
        else if (cs.cityStateType === 'religious') out.faith += bonus;
        else if (cs.cityStateType === 'commercial') out.gold += bonus * 2;
        else if (cs.cityStateType === 'industrial') out.production += bonus;
        else if (cs.cityStateType === 'militaristic') out.production += bonus * 0.5;
      });
    }
    /* 政策簡化效果 */
    var policies = arrOr(player.policies);
    var cityCount = civ.citiesOf(game, pid).length;
    if (policies.indexOf('urban_planning') >= 0) out.production += cityCount;
    if (policies.indexOf('god_king') >= 0 && cityCount > 0) {
      out.faith += 1; out.gold += 1;
    }
    if (policies.indexOf('caravansaries') >= 0) {
      out.gold += civ.tradeRouteIncome(game, pid).routes * 2;
    }
    /* 黃金時代/黑暗時代 */
    if (player.goldenAge && player.goldenAge.active) {
      civ.YIELD_KEYS.forEach(function (k) { out[k] *= 1.1; });
    } else if (player.darkAge) {
      civ.YIELD_KEYS.forEach(function (k) { out[k] *= 0.95; });
    }
    /* 難度產出倍率（AI 加成/人類低難度加成） */
    var mult = isNum(player.yieldMultiplier) ? player.yieldMultiplier : 1;
    if (mult !== 1) {
      civ.YIELD_KEYS.forEach(function (k) { out[k] *= mult; });
    }
    /* 無城市時保底微量研究，避免開局卡死 */
    if (cityCount === 0 && !player.isBarbarian) {
      out.science += 0.5;
      out.culture += 0.3;
    }
    civ.YIELD_KEYS.concat(['tourism']).forEach(function (k) {
      out[k] = round2(out[k]);
    });
    return out;
  };
  civ.playerIncome = function (game, pid) {
    var yields = civ.playerYields(game, pid);
    var unitMaint = civ.unitMaintenance(game, pid);
    var buildingMaint = civ.buildingMaintenance(game, pid);
    var trade = civ.tradeRouteIncome(game, pid);
    return {
      grossGold: yields.gold,
      unitMaintenance: unitMaint,
      buildingMaintenance: buildingMaint,
      tradeGold: trade.gold,
      tradeRoutes: trade.routes,
      net: round2(yields.gold - unitMaint - buildingMaint)
    };
  };
  civ.economyBreakdown = function (game, pid) {
    var player = civ.getPlayer(game, pid);
    var yields = civ.playerYields(game, pid);
    var income = civ.playerIncome(game, pid);
    var perCity = civ.citiesOf(game, pid).map(function (city) {
      return {
        cityId: city.id, name: city.name, pop: city.pop,
        yields: cityYieldsSafe(game, city),
        housing: city.housing, amenities: city.amenities
      };
    });
    return {
      pid: pid,
      name: player ? player.name : '未知',
      stockpiles: player ? {
        gold: round1(player.gold), faith: round1(player.faith),
        science: round1(player.science), culture: round1(player.culture)
      } : {},
      yields: yields, income: income, perCity: perCity,
      strategic: player ? deepClone(objOr(player.strategic)) : {},
      resources: player ? deepClone(objOr(player.resources)) : {}
    };
  };
  /* 戰略資源每回合累積：領土內已開發戰略資源 +2/回合 */
  function accumulateStrategic(game, player) {
    if (!player.strategic) player.strategic = {};
    if (!player.resources) player.resources = {};
    var seenLuxury = {};
    civ.citiesOf(game, player.id).forEach(function (city) {
      arrOr(city.territory).forEach(function (idx) {
        var t = civ.tileByIndex(game, idx);
        if (!t || !t.resource) return;
        var def = civ.resourceDef(t.resource);
        if (!def) return;
        if (def.kind === 'strategic' && t.improvement && !t.pillaged) {
          player.strategic[t.resource] = (player.strategic[t.resource] || 0) + 2;
        }
        if (def.kind === 'luxury' && t.improvement && !t.pillaged) {
          seenLuxury[t.resource] = true;
        }
      });
    });
    player.resources = seenLuxury;
  }
  civ.accumulateStrategic = accumulateStrategic;

  /* ================= 生產佇列（fallback 城市回合） ================= */

  function productionItemCost(game, item) {
    if (!item) return 0;
    if (isNum(item.cost)) return civ.scaledCost(game, item.cost);
    var def = null;
    if (item.kind === 'unit') def = civ.unitDef(item.id);
    else if (item.kind === 'building') def = civ.buildingDef(item.id);
    else if (item.kind === 'district') def = civ.districtDef(item.id);
    else if (item.kind === 'wonder') def = civ.wonderDef(item.id);
    if (def && isNum(def.cost)) return civ.scaledCost(game, def.cost);
    return civ.scaledCost(game, 60);
  }
  civ.productionItemCost = productionItemCost;
  civ.normalizeProductionItem = function (item) {
    if (!item) return null;
    if (typeof item === 'string') {
      if (civ.unitDef(item)) return { kind: 'unit', id: item };
      if (civ.buildingDef(item)) return { kind: 'building', id: item };
      if (civ.districtDef(item)) return { kind: 'district', id: item };
      if (civ.wonderDef(item)) return { kind: 'wonder', id: item };
      return { kind: 'project', id: item };
    }
    var kind = item.kind || item.type || 'project';
    return { kind: kind, id: item.id, q: item.q, r: item.r, cost: item.cost };
  };
  civ.productionItemName = function (item) {
    var norm = civ.normalizeProductionItem(item);
    if (!norm) return '無';
    var def = civ.unitDef(norm.id) || civ.buildingDef(norm.id) ||
      civ.districtDef(norm.id) || civ.wonderDef(norm.id);
    if (def) return def.name;
    var projects = {
      campus_research: '學院研究計畫', theater_festival: '劇院節慶',
      holy_site_prayers: '聖地祈禱', commercial_investment: '商業投資',
      industrial_logistics: '工業物流', encampment_training: '軍營訓練',
      harbor_shipping: '港口運輸', space_race_project: '太空競賽計畫',
      manhattan_project: '曼哈頓計畫', carbon_recapture: '碳捕捉計畫'
    };
    return projects[norm.id] || norm.id;
  };
  function completeProduction(game, city, item) {
    var player = civ.getPlayer(game, city.owner);
    var name = civ.productionItemName(item);
    if (item.kind === 'unit') {
      var unit = spawnUnitSafe(game, city.owner, item.id, city.q, city.r);
      if (unit && player && player.isHuman) {
        civ.notify(game, city.owner, '單位完成',
          city.name + ' 生產了' + name + '。', 'production');
      }
      if (item.id === 'trader' && player) {
        player.tradeRouteCapacity = (player.tradeRouteCapacity || 1) + 0;
      }
      return unit;
    }
    if (item.kind === 'building') {
      if (city.buildings.indexOf(item.id) < 0) city.buildings.push(item.id);
      var bdef = civ.buildingDef(item.id);
      if (bdef && bdef.district && !city.districts[bdef.district]) {
        city.districts[bdef.district] = { q: city.q, r: city.r };
      }
      if (item.id === 'ancient_walls') { city.walls = Math.max(city.walls, 1); city.maxHp += 100; city.hp += 100; }
      if (item.id === 'medieval_walls') { city.walls = Math.max(city.walls, 2); city.maxHp += 100; city.hp += 100; }
      if (item.id === 'renaissance_walls') { city.walls = Math.max(city.walls, 3); city.maxHp += 100; city.hp += 100; }
      if (player && player.isHuman) {
        civ.notify(game, city.owner, '建築完成',
          city.name + ' 建成了' + name + '。', 'production');
      }
      return true;
    }
    if (item.kind === 'district') {
      var spot = (isNum(item.q) && isNum(item.r))
        ? { q: item.q, r: item.r } : { q: city.q, r: city.r };
      city.districts[item.id] = spot;
      var tile = civ.tileAt(game, spot.q, spot.r);
      if (tile) {
        tile.district = item.id;
        tile.owner = city.owner;
        var idx = spot.r * game.map.w + spot.q;
        if (city.territory.indexOf(idx) < 0) city.territory.push(idx);
      }
      if (item.id === 'commercial_hub' || item.id === 'harbor') {
        if (player) player.tradeRouteCapacity = (player.tradeRouteCapacity || 1) + 1;
      }
      if (player && player.isHuman) {
        civ.notify(game, city.owner, '區域完成',
          city.name + ' 建成了' + name + '。', 'production');
      }
      return true;
    }
    if (item.kind === 'wonder') {
      if (!game.wondersBuilt) game.wondersBuilt = {};
      game.wondersBuilt[item.id] = { pid: city.owner, cityId: city.id, turn: game.turn };
      if (!Array.isArray(city.wonders)) city.wonders = [];
      if (city.wonders.indexOf(item.id) < 0) city.wonders.push(item.id);
      if (player) {
        player.wondersBuiltCount = (player.wondersBuiltCount || 0) + 1;
        player.eraScore = (player.eraScore || 0) + 4;
        player.eraScoreThisEra = (player.eraScoreThisEra || 0) + 4;
      }
      civ.log(game, 'wonder',
        civ.playerName(game, city.owner) + ' 在' + city.name + ' 建成了世界奇觀「' + name + '」！',
        null);
      return true;
    }
    /* 計畫：轉換為對應產出 */
    if (player) {
      var reward = productionItemCost(game, item) * 0.15;
      if (item.id.indexOf('research') >= 0) player.science += reward;
      else if (item.id.indexOf('festival') >= 0) player.culture += reward;
      else if (item.id.indexOf('prayer') >= 0) player.faith += reward;
      else if (item.id.indexOf('investment') >= 0) player.gold += reward;
      else if (item.id === 'space_race_project') {
        civ.advanceSpaceStage(game, city.owner);
      } else player.gold += reward * 0.5;
    }
    return true;
  }
  civ.completeProduction = completeProduction;

  function foodNeededForGrowth(pop) {
    return 15 + 8 * Math.max(0, pop - 1) + Math.pow(Math.max(0, pop - 1), 1.5);
  }
  civ.foodNeededForGrowth = foodNeededForGrowth;
  function fallbackCityTurn(game, city) {
    if (!game || !city) return;
    normalizeCityShape(game, city);
    recalcCityBasics(game, city);
    var yields = basicCityYields(game, city);
    city.lastYields = yields;
    var player = civ.getPlayer(game, city.owner);
    /* 食物與成長 */
    var foodSurplus = yields.food - city.pop * 2;
    var housingCap = city.housing;
    var growthMult = 1;
    if (city.pop >= housingCap + 2) growthMult = 0.25;
    else if (city.pop >= housingCap) growthMult = 0.5;
    if (city.amenities <= -2) growthMult *= 0.7;
    if (foodSurplus > 0) {
      city.food += foodSurplus * growthMult;
      var need = foodNeededForGrowth(city.pop);
      if (city.food >= need) {
        city.food -= need;
        city.pop += 1;
        if (player && player.isHuman) {
          civ.notify(game, city.owner, '城市成長',
            city.name + ' 人口成長至 ' + city.pop + '。', 'city');
        }
        if (city.pop === 10 && player) {
          player.eraScore = (player.eraScore || 0) + 2;
          player.eraScoreThisEra = (player.eraScoreThisEra || 0) + 2;
        }
      }
    } else if (foodSurplus < 0) {
      city.food += foodSurplus;
      if (city.food < -10 && city.pop > 1) {
        city.pop -= 1;
        city.food = 0;
        if (player && player.isHuman) {
          civ.notify(game, city.owner, '饑荒',
            city.name + ' 因糧食短缺人口減少至 ' + city.pop + '。', 'warning');
        }
      }
      if (city.food < 0) city.food = Math.max(city.food, -20);
    }
    /* 生產 */
    if (Array.isArray(city.productionQueue) && city.productionQueue.length) {
      var item = civ.normalizeProductionItem(city.productionQueue[0]);
      var cost = productionItemCost(game, item);
      var prod = yields.production;
      /* 政策加成 */
      if (player && arrOr(player.policies).indexOf('colonization') >= 0 &&
          item.kind === 'unit' && item.id === 'settler') prod *= 1.5;
      if (player && arrOr(player.policies).indexOf('ilkum') >= 0 &&
          item.kind === 'unit' && item.id === 'builder') prod *= 1.3;
      city.productionProgress = (city.productionProgress || 0) + prod;
      if (city.productionProgress >= cost) {
        city.productionProgress -= cost;
        city.productionQueue.shift();
        completeProduction(game, city, item);
        /* 溢出保留但不超過下一項成本 */
        if (city.productionQueue.length) {
          var nextCost = productionItemCost(game,
            civ.normalizeProductionItem(city.productionQueue[0]));
          city.productionProgress = Math.min(city.productionProgress, nextCost - 1);
        } else {
          city.productionProgress = 0;
        }
      }
    }
    /* 邊境擴張：文化累積領取最佳相鄰地塊 */
    city.borderProgress = (city.borderProgress || 0) + yields.culture + 0.5;
    var borderNeed = 10 + city.territory.length * 6;
    if (city.borderProgress >= borderNeed) {
      var candidates = [];
      arrOr(city.territory).forEach(function (idx) {
        var t = civ.tileByIndex(game, idx);
        if (!t) return;
        civ.neighborTiles(game, t.q, t.r).forEach(function (nt) {
          if ((nt.owner === null || nt.owner === undefined) &&
              civ.hexDistance(city.q, city.r, nt.q, nt.r) <= 3) {
            candidates.push(nt);
          }
        });
      });
      candidates = unique(candidates.map(function (t) { return t.r * game.map.w + t.q; }))
        .map(function (idx) { return civ.tileByIndex(game, idx); })
        .sort(function (a, b) { return civ.tileYieldScore(b) - civ.tileYieldScore(a); });
      if (candidates.length) {
        var claimed = candidates[0];
        claimed.owner = city.owner;
        city.territory.push(claimed.r * game.map.w + claimed.q);
        city.borderProgress = 0;
        if (claimed.resource && player && player.isHuman) {
          var rdef = civ.resourceDef(claimed.resource);
          civ.notify(game, city.owner, '邊境擴張',
            city.name + ' 的領土擴張至' + (rdef ? rdef.name : '資源') + '地塊。', 'city');
        }
      } else {
        city.borderProgress = borderNeed;
      }
    }
    /* 城市生命回復 */
    if (city.hp < city.maxHp) {
      var besieged = civ.unitsOf(game, city.owner).length === 0 &&
        arrOr(game.units).some(function (u) {
          return u.owner !== city.owner &&
            civ.hexDistance(u.q, u.r, city.q, city.r) <= 1 &&
            civ.isAtWar(game, u.owner, city.owner);
        });
      if (!besieged) city.hp = Math.min(city.maxHp, city.hp + 20);
    }
    /* 忠誠度：鄰近我方人口壓力 vs 他方 */
    var ownPressure = 0, foreignPressure = 0;
    arrOr(game.cities).forEach(function (other) {
      var d = civ.hexDistance(other.q, other.r, city.q, city.r);
      if (d > 9) return;
      var pressure = other.pop * Math.max(0, 10 - d);
      if (other.owner === city.owner) ownPressure += pressure;
      else foreignPressure += pressure;
    });
    var loyaltyDelta = clamp((ownPressure - foreignPressure) * 0.05, -5, 5);
    if (city.isCapital) loyaltyDelta += 2;
    if (city.amenities >= 1) loyaltyDelta += 1;
    if (city.amenities <= -2) loyaltyDelta -= 2;
    city.loyalty = clamp((isNum(city.loyalty) ? city.loyalty : 100) + loyaltyDelta, 0, 100);
    if (city.loyalty <= 0 && !city.isCapital) {
      /* 叛變為自由城市：轉交蠻族偽玩家（簡化） */
      var barb = civ.barbarianPlayer(game);
      if (barb) {
        var oldOwner = city.owner;
        city.owner = barb.id;
        city.loyalty = 50;
        arrOr(city.territory).forEach(function (idx) {
          var t = civ.tileByIndex(game, idx);
          if (t && t.owner === oldOwner) t.owner = barb.id;
        });
        civ.log(game, 'loyalty', city.name + ' 因忠誠度崩潰而叛變為自由城市！', null);
      }
    }
  }
  civ.fallbackCityTurn = fallbackCityTurn;

  /* ================= 科技/市政回合（fallback） ================= */

  function researchCost(game, def) {
    return def ? civ.scaledCost(game, def.cost || 50) : 50;
  }
  civ.techCost = function (game, techId) {
    return researchCost(game, civ.techDef(techId));
  };
  civ.civicCost = function (game, civicId) {
    return researchCost(game, civ.civicDef(civicId));
  };
  function chooseNextResearch(game, player, kind) {
    var available = kind === 'tech'
      ? civ.availableTechs(game, player.id)
      : civ.availableCivics(game, player.id);
    if (!available.length) return null;
    if (player.isHuman) return available[0].id;
    /* AI：偏好便宜且時代靠前，帶隨機 */
    var sorted = available.slice().sort(function (a, b) {
      return (a.cost || 0) - (b.cost || 0);
    });
    var top = sorted.slice(0, Math.min(4, sorted.length));
    return civ.rngPick(game, top).id;
  }
  function fallbackTechTurn(game, player, yields) {
    if (!player || player.isBarbarian) return;
    yields = yields || civ.playerYields(game, player.id);
    /* 科技 */
    if (!player.currentTech) player.currentTech = chooseNextResearch(game, player, 'tech');
    if (player.currentTech) {
      var tdef = civ.techDef(player.currentTech);
      var progress = objOr(player.researchProgress);
      progress[player.currentTech] = (progress[player.currentTech] || 0) + yields.science;
      player.researchProgress = progress;
      if (tdef && progress[player.currentTech] >= researchCost(game, tdef)) {
        var doneTech = player.currentTech;
        player.techs[doneTech] = true;
        delete progress[doneTech];
        player.currentTech = chooseNextResearch(game, player, 'tech');
        if (player.isHuman) {
          civ.notify(game, player.id, '科技完成',
            '已研究完成「' + tdef.name + '」' +
            (player.currentTech ? '，接續研究「' +
              (civ.techDef(player.currentTech) || {}).name + '」。' : '。'),
            'research');
        }
        if (civ.eraIndexOf(tdef.era) >= 1) {
          player.eraScore = (player.eraScore || 0) + 1;
          player.eraScoreThisEra = (player.eraScoreThisEra || 0) + 1;
        }
      }
    }
    /* 市政 */
    if (!player.currentCivic) player.currentCivic = chooseNextResearch(game, player, 'civic');
    if (player.currentCivic) {
      var cdef = civ.civicDef(player.currentCivic);
      var cprogress = objOr(player.civicProgress);
      cprogress[player.currentCivic] = (cprogress[player.currentCivic] || 0) + yields.culture;
      player.civicProgress = cprogress;
      if (cdef && cprogress[player.currentCivic] >= researchCost(game, cdef)) {
        var doneCivic = player.currentCivic;
        player.civics[doneCivic] = true;
        delete cprogress[doneCivic];
        player.currentCivic = chooseNextResearch(game, player, 'civic');
        if (player.isHuman) {
          civ.notify(game, player.id, '市政完成',
            '已完成市政「' + cdef.name + '」，可檢視政府與政策。', 'civic');
        }
        /* 政府解鎖提示/自動切換（AI） */
        var govUnlock = {
          political_philosophy: 'autocracy', recorded_history: 'monarchy',
          exploration: 'merchant_republic', divine_right: 'theocracy',
          suffrage: 'democracy', class_struggle: 'communism',
          totalitarianism: 'fascism'
        }[doneCivic];
        if (govUnlock && !player.isHuman) player.government = govUnlock;
        if (govUnlock && player.isHuman) {
          var gdef = civ.governmentDef(govUnlock);
          civ.notify(game, player.id, '新政府解鎖',
            '可改組為「' + (gdef ? gdef.name : govUnlock) + '」。', 'civic');
        }
      }
    }
  }
  civ.fallbackTechTurn = fallbackTechTurn;

  /* ================= 單位回合（fallback） ================= */

  function fallbackUnitTurn(game, unit) {
    if (!game || !unit) return;
    var def = civ.unitDef(unit.type) || {};
    unit.maxMoves = isNum(def.moves) ? def.moves : unit.maxMoves || 2;
    unit.moves = unit.maxMoves;
    /* 治療：駐紮/我方領土/城市內 */
    if (unit.hp < 100) {
      var tile = civ.tileAt(game, unit.q, unit.r);
      var heal = 0;
      if (civ.cityAt(game, unit.q, unit.r) &&
          civ.cityAt(game, unit.q, unit.r).owner === unit.owner) heal = 20;
      else if (tile && tile.owner === unit.owner) heal = 15;
      else if (unit.fortified) heal = 10;
      else heal = 5;
      var enemyNear = arrOr(game.units).some(function (u) {
        return u.owner !== unit.owner && civ.isAtWar(game, u.owner, unit.owner) &&
          civ.hexDistance(u.q, u.r, unit.q, unit.r) <= 1;
      });
      if (enemyNear) heal = Math.floor(heal / 2);
      unit.hp = Math.min(100, unit.hp + heal);
    }
    if (unit.alert) {
      var spotted = arrOr(game.units).some(function (u) {
        return u.owner !== unit.owner && civ.isAtWar(game, u.owner, unit.owner) &&
          civ.hexDistance(u.q, u.r, unit.q, unit.r) <= 2;
      });
      if (spotted) {
        unit.alert = false;
        var owner = civ.getPlayer(game, unit.owner);
        if (owner && owner.isHuman) {
          civ.notify(game, unit.owner, '警戒',
            unit.name + ' 發現敵軍接近！', 'warning');
        }
      }
    }
  }
  civ.fallbackUnitTurn = fallbackUnitTurn;
  function resetUnitsForPlayer(game, pid) {
    civ.unitsOf(game, pid).forEach(function (unit) {
      if (typeof civ.unitTurn === 'function') {
        try { civ.unitTurn(game, unit); return; } catch (e) { /* fallback */ }
      }
      fallbackUnitTurn(game, unit);
    });
  }

  /* ================= 戰鬥（簡化，供 fallback AI 使用） ================= */

  civ.unitStrength = function (game, unit) {
    if (!unit) return 0;
    var def = civ.unitDef(unit.type) || {};
    var strength = def.strength || 0;
    var player = civ.getPlayer(game, unit.owner);
    if (player) strength += player.combatBonus || 0;
    strength += (unit.level - 1) * 2;
    if (unit.fortified) strength += 3;
    var tile = civ.tileAt(game, unit.q, unit.r);
    if (tile && tile.hills) strength += 3;
    if (tile && (tile.feature === 'forest' || tile.feature === 'jungle')) strength += 3;
    /* 受傷削弱 */
    strength -= Math.floor((100 - unit.hp) / 10);
    return Math.max(0, strength);
  };
  civ.combatDamage = function (attackerStrength, defenderStrength, randValue) {
    var diff = attackerStrength - defenderStrength;
    var base = 30 * Math.exp(diff * 0.04);
    var variance = 0.8 + (isNum(randValue) ? randValue : 0.5) * 0.4;
    return clamp(Math.round(base * variance), 1, 100);
  };
  civ.attackUnit = function (game, attacker, defender) {
    if (!game || !attacker || !defender) return null;
    if (attacker.moves <= 0) return null;
    var aStr = civ.unitStrength(game, attacker);
    var dStr = civ.unitStrength(game, defender);
    var def = civ.unitDef(attacker.type) || {};
    var isRanged = (def.rangedStrength || 0) > 0 &&
      civ.hexDistance(attacker.q, attacker.r, defender.q, defender.r) > 1;
    if (isRanged) aStr = def.rangedStrength + (attacker.level - 1) * 2;
    var dmgToDef = civ.combatDamage(aStr, dStr, civ.rng(game));
    var dmgToAtk = isRanged ? 0 : civ.combatDamage(dStr, aStr, civ.rng(game));
    defender.hp -= dmgToDef;
    attacker.hp -= dmgToAtk;
    attacker.moves = 0;
    attacker.fortified = false;
    attacker.xp = (attacker.xp || 0) + 4;
    defender.xp = (defender.xp || 0) + 3;
    [attacker, defender].forEach(function (u) {
      var need = u.level * 15;
      if (u.xp >= need) { u.level++; u.xp -= need; }
    });
    var result = {
      damageToDefender: dmgToDef, damageToAttacker: dmgToAtk,
      defenderDied: defender.hp <= 0, attackerDied: attacker.hp <= 0
    };
    if (result.defenderDied) civ.killUnit(game, defender, attacker.owner);
    if (result.attackerDied) civ.killUnit(game, attacker, defender.owner);
    else if (result.defenderDied && !isRanged) {
      attacker.q = defender.q;
      attacker.r = defender.r;
    }
    return result;
  };
  civ.killUnit = function (game, unit, killerPid) {
    if (!game || !unit) return false;
    var owner = civ.getPlayer(game, unit.owner);
    var killer = civ.getPlayer(game, killerPid);
    if (owner) owner.unitsLost = (owner.unitsLost || 0) + 1;
    if (killer) killer.unitsKilled = (killer.unitsKilled || 0) + 1;
    var idx = game.units.indexOf(unit);
    if (idx >= 0) game.units.splice(idx, 1);
    if (owner && owner.isHuman) {
      civ.notify(game, owner.id, '單位損失',
        unit.name + ' 已被擊毀。', 'warning');
    }
    if (killer && killer.isHuman && unit.type === 'settler') {
      civ.notify(game, killer.id, '俘獲拓荒者', '你俘獲了敵方拓荒者。', 'war');
      spawnUnitSafe(game, killer.id, 'settler', unit.q, unit.r);
    }
    return true;
  };
  civ.militaryPower = function (game, pid) {
    var power = 0;
    civ.unitsOf(game, pid).forEach(function (u) {
      var def = civ.unitDef(u.type) || {};
      if (def.class === 'civilian' || def.class === 'religious' ||
          def.class === 'great_person') return;
      power += Math.max(def.strength || 0, def.rangedStrength || 0) * (u.hp / 100);
    });
    civ.citiesOf(game, pid).forEach(function (c) {
      power += 20 + (c.walls || 0) * 15;
    });
    return Math.round(power);
  };

  /* ================= 大人物與太空計畫 ================= */

  civ.GREAT_PEOPLE_TYPES = [
    { id: 'great_scientist', name: '大科學家', district: 'campus' },
    { id: 'great_engineer', name: '大工程師', district: 'industrial_zone' },
    { id: 'great_merchant', name: '大商人', district: 'commercial_hub' },
    { id: 'great_general', name: '大將軍', district: 'encampment' },
    { id: 'great_admiral', name: '大海軍上將', district: 'harbor' },
    { id: 'great_writer', name: '大作家', district: 'theater_square' },
    { id: 'great_artist', name: '大藝術家', district: 'theater_square' },
    { id: 'great_musician', name: '大音樂家', district: 'theater_square' },
    { id: 'great_prophet', name: '大預言家', district: 'holy_site' }
  ];
  function accrueGreatPeoplePoints(game, player) {
    if (!game.greatPeople) game.greatPeople = { claimed: [], points: {} };
    if (!game.greatPeople.points[player.id]) game.greatPeople.points[player.id] = {};
    var points = game.greatPeople.points[player.id];
    var policies = arrOr(player.policies);
    civ.GREAT_PEOPLE_TYPES.forEach(function (type) {
      var gain = 0;
      civ.citiesOf(game, player.id).forEach(function (city) {
        if (city.districts && city.districts[type.district]) gain += 1;
        arrOr(city.buildings).forEach(function (bid) {
          var def = civ.buildingDef(bid);
          if (def && def.district === type.district) gain += 1;
        });
      });
      if (type.id === 'great_scientist' && policies.indexOf('inspiration') >= 0) gain += 2;
      if (type.id === 'great_prophet' && policies.indexOf('revelation') >= 0) gain += 2;
      if (type.id === 'great_writer' && policies.indexOf('literary_tradition') >= 0) gain += 2;
      if (type.id === 'great_general' && policies.indexOf('strategos') >= 0) gain += 2;
      if (gain > 0) points[type.id] = (points[type.id] || 0) + gain;
    });
    /* 達到門檻自動招募（示意：給予一次性獎勵並記錄） */
    var threshold = 60 + arrOr(player.greatPeopleEarned).length * 30;
    civ.GREAT_PEOPLE_TYPES.forEach(function (type) {
      if ((points[type.id] || 0) >= threshold) {
        points[type.id] -= threshold;
        if (!Array.isArray(player.greatPeopleEarned)) player.greatPeopleEarned = [];
        player.greatPeopleEarned.push({ type: type.id, turn: game.turn });
        game.greatPeople.claimed.push({
          type: type.id, pid: player.id, turn: game.turn
        });
        if (type.id === 'great_scientist') player.science += 100;
        else if (type.id === 'great_engineer') player.gold += 100;
        else if (type.id === 'great_merchant') player.gold += 200;
        else if (type.id === 'great_writer' || type.id === 'great_artist' ||
                 type.id === 'great_musician') player.culture += 100;
        else if (type.id === 'great_prophet') player.faith += 100;
        player.eraScore = (player.eraScore || 0) + 2;
        player.eraScoreThisEra = (player.eraScoreThisEra || 0) + 2;
        if (player.isHuman) {
          civ.notify(game, player.id, '大人物誕生',
            '一位' + type.name + '加入了你的文明。', 'great_person');
        }
      }
    });
  }
  civ.accrueGreatPeoplePoints = accrueGreatPeoplePoints;
  civ.advanceSpaceStage = function (game, pid) {
    var player = civ.getPlayer(game, pid);
    if (!player) return false;
    if (player.spaceStage >= civ.SPACE_STAGES.length) return false;
    var stage = civ.SPACE_STAGES[player.spaceStage];
    player.spaceStage += 1;
    player.spaceProgress = 0;
    player.eraScore = (player.eraScore || 0) + 5;
    player.eraScoreThisEra = (player.eraScoreThisEra || 0) + 5;
    civ.log(game, 'science',
      player.name + ' 完成太空計畫階段：「' + stage.name + '」。', null);
    return true;
  };
  civ.awardDiplomaticPoints = function (game, pid, points, reason) {
    var player = civ.getPlayer(game, pid);
    if (!player) return false;
    player.diplomaticVictoryPoints =
      Math.max(0, (player.diplomaticVictoryPoints || 0) + points);
    if (player.isHuman) {
      civ.notify(game, pid, '外交勝利點數',
        formatSigned(points) + ' 點' + (reason ? '（' + reason + '）' : '') +
        '，目前共 ' + player.diplomaticVictoryPoints + ' / 20 點。', 'diplomacy');
    }
    return true;
  };

  /* ================= Fallback AI =================
   * ai 模組缺席時的基本 AI：建城、選生產、探索、攻擊蠻族/敵軍、
   * 建造者改良。強度刻意保守，僅保證遊戲能推進。 */

  function aiChooseProduction(game, city, player) {
    var cities = civ.citiesOf(game, player.id);
    var units = civ.unitsOf(game, player.id);
    var military = units.filter(function (u) {
      var def = civ.unitDef(u.type) || {};
      return def.class !== 'civilian' && def.class !== 'religious';
    });
    var hasSettler = units.some(function (u) { return u.type === 'settler'; });
    var era = civ.eraForPlayer(game, player.id);
    /* 優先序：拓荒擴張 > 防禦 > 基礎建築 > 區域 > 軍隊 */
    if (!hasSettler && cities.length < 3 + era && city.pop >= 2 &&
        civ.rngChance(game, 0.6)) {
      return { kind: 'unit', id: 'settler' };
    }
    if (military.length < cities.length + 1) {
      var bestMilitary = era >= 4 ? 'infantry' : era >= 3 ? 'musketman' :
        era >= 2 ? 'man_at_arms' : era >= 1 ? 'swordsman' : 'warrior';
      if (civ.unitDef(bestMilitary)) return { kind: 'unit', id: bestMilitary };
      return { kind: 'unit', id: 'warrior' };
    }
    var buildingOrder = ['monument', 'granary', 'library', 'shrine', 'market',
      'workshop', 'amphitheater', 'university', 'bank', 'factory', 'temple',
      'ancient_walls', 'barracks', 'lighthouse'];
    for (var i = 0; i < buildingOrder.length; i++) {
      var bid = buildingOrder[i];
      var bdef = civ.buildingDef(bid);
      if (!bdef || city.buildings.indexOf(bid) >= 0) continue;
      if (bdef.district && bdef.district !== 'city_center' &&
          !(city.districts && city.districts[bdef.district])) continue;
      return { kind: 'building', id: bid };
    }
    var districtOrder = ['campus', 'commercial_hub', 'holy_site',
      'industrial_zone', 'theater_square', 'encampment', 'harbor'];
    var districtCap = 1 + Math.floor(city.pop / 3);
    var districtCount = keysOf(objOr(city.districts)).filter(function (d) {
      return d !== 'city_center';
    }).length;
    if (districtCount < districtCap) {
      for (var j = 0; j < districtOrder.length; j++) {
        var did = districtOrder[j];
        if (city.districts && city.districts[did]) continue;
        if (did === 'harbor' && !civ.isCoastal(game, city.q, city.r)) continue;
        return { kind: 'district', id: did, q: city.q, r: city.r };
      }
    }
    if (!units.some(function (u) { return u.type === 'builder'; }) &&
        civ.rngChance(game, 0.5)) {
      return { kind: 'unit', id: 'builder' };
    }
    var projects = ['campus_research', 'commercial_investment', 'theater_festival'];
    return { kind: 'project', id: civ.rngPick(game, projects) };
  }
  function aiMoveUnitToward(game, unit, targetQ, targetR) {
    var steps = Math.floor(unit.moves);
    var moved = 0;
    while (steps > 0 && (unit.q !== targetQ || unit.r !== targetR)) {
      var neighbors = civ.neighborTiles(game, unit.q, unit.r)
        .filter(function (t) {
          var def = civ.unitDef(unit.type) || {};
          if (def.domain === 'sea' || def.class === 'naval') {
            return civ.isWaterTerrain(t.terrain);
          }
          return civ.isLandTile(t);
        })
        .sort(function (a, b) {
          return civ.hexDistance(a.q, a.r, targetQ, targetR) -
            civ.hexDistance(b.q, b.r, targetQ, targetR);
        });
      if (!neighbors.length) break;
      var next = neighbors[0];
      if (civ.hexDistance(next.q, next.r, targetQ, targetR) >=
          civ.hexDistance(unit.q, unit.r, targetQ, targetR) && moved > 0) break;
      var occupant = civ.unitAt(game, next.q, next.r);
      if (occupant && occupant.owner !== unit.owner &&
          civ.isAtWar(game, unit.owner, occupant.owner)) {
        civ.attackUnit(game, unit, occupant);
        break;
      }
      if (occupant && occupant.id !== unit.id) {
        if (neighbors.length > 1) next = neighbors[1];
        else break;
      }
      unit.q = next.q;
      unit.r = next.r;
      unit.moves -= (next.hills || next.feature === 'forest' ||
        next.feature === 'jungle') ? 2 : 1;
      steps = Math.floor(unit.moves);
      moved++;
    }
    return moved;
  }
  function fallbackAiTakeTurn(game, pid) {
    var player = civ.getPlayer(game, pid);
    if (!player || !player.alive) return;
    /* 城市生產選擇 */
    civ.citiesOf(game, pid).forEach(function (city) {
      if (!city.productionQueue || !city.productionQueue.length) {
        city.productionQueue = [aiChooseProduction(game, city, player)];
      }
    });
    var units = civ.unitsOf(game, pid).slice();
    units.forEach(function (unit) {
      if (unit.hp <= 0 || unit.moves <= 0) return;
      if (unit.type === 'settler') {
        var tile = civ.tileAt(game, unit.q, unit.r);
        var score = tile ? startScore(game, tile, null) : -Infinity;
        var tooClose = arrOr(game.cities).some(function (c) {
          return civ.hexDistance(c.q, c.r, unit.q, unit.r) < 4;
        });
        if (score > 25 && !tooClose) {
          var city = foundCitySafe(game, pid, unit.q, unit.r);
          if (city) {
            player.citiesFounded = (player.citiesFounded || 0) + 1;
            civ.killUnitSilent(game, unit);
            return;
          }
        }
        /* 朝最佳鄰近格移動 */
        var ring = civ.tilesInRadius(game, unit.q, unit.r, 4)
          .filter(function (t) { return civ.isLandTile(t); })
          .sort(function (a, b) {
            return startScore(game, b, null) - startScore(game, a, null);
          });
        if (ring.length) aiMoveUnitToward(game, unit, ring[0].q, ring[0].r);
        return;
      }
      if (unit.type === 'builder') {
        var btile = civ.tileAt(game, unit.q, unit.r);
        if (btile && btile.owner === pid && !btile.improvement && !btile.district &&
            civ.isLandTile(btile) && unit.charges > 0) {
          btile.improvement = btile.resource
            ? (civ.resourceDef(btile.resource) || {}).kind === 'strategic' ? 'mine' : 'plantation'
            : btile.hills ? 'mine' : 'farm';
          unit.charges--;
          unit.moves = 0;
          if (unit.charges <= 0) civ.killUnitSilent(game, unit);
          return;
        }
        var ownCity = civ.citiesOf(game, pid)[0];
        if (ownCity) aiMoveUnitToward(game, unit, ownCity.q, ownCity.r);
        return;
      }
      var def = civ.unitDef(unit.type) || {};
      if (def.class === 'civilian' || def.class === 'religious' ||
          def.class === 'great_person') return;
      /* 軍事單位：攻擊鄰近敵人，否則探索/巡邏 */
      var enemies = arrOr(game.units).filter(function (u) {
        return u.owner !== pid && civ.isAtWar(game, pid, u.owner) &&
          civ.hexDistance(u.q, u.r, unit.q, unit.r) <= 3;
      }).sort(function (a, b) {
        return civ.hexDistance(a.q, a.r, unit.q, unit.r) -
          civ.hexDistance(b.q, b.r, unit.q, unit.r);
      });
      if (enemies.length && unit.hp > 30) {
        var target = enemies[0];
        if (civ.hexDistance(unit.q, unit.r, target.q, target.r) <= 1) {
          civ.attackUnit(game, unit, target);
        } else {
          aiMoveUnitToward(game, unit, target.q, target.r);
          if (unit.hp > 0 && unit.moves > 0 &&
              civ.hexDistance(unit.q, unit.r, target.q, target.r) <= 1 &&
              game.units.indexOf(target) >= 0) {
            civ.attackUnit(game, unit, target);
          }
        }
        return;
      }
      if (unit.hp <= 40) {
        unit.fortified = true;
        unit.moves = 0;
        return;
      }
      /* 探索：朝未探索方向隨機移動 */
      var explored = {};
      if (game.visibility[pid]) {
        arrOr(game.visibility[pid].explored).forEach(function (idx) {
          explored[idx] = true;
        });
      }
      var frontier = civ.tilesInRadius(game, unit.q, unit.r, 5)
        .filter(function (t) {
          return civ.isLandTile(t) && !explored[t.r * game.map.w + t.q];
        });
      if (frontier.length) {
        var dest = civ.rngPick(game, frontier);
        aiMoveUnitToward(game, unit, dest.q, dest.r);
      } else {
        var home = civ.citiesOf(game, pid)[0];
        if (home && civ.hexDistance(unit.q, unit.r, home.q, home.r) > 3) {
          aiMoveUnitToward(game, unit, home.q, home.r);
        } else {
          unit.fortified = true;
          unit.moves = 0;
        }
      }
    });
  }
  civ.fallbackAiTakeTurn = fallbackAiTakeTurn;
  civ.killUnitSilent = function (game, unit) {
    var idx = game.units.indexOf(unit);
    if (idx >= 0) game.units.splice(idx, 1);
    return idx >= 0;
  };
  function fallbackCityStateTurn(game, pid) {
    var player = civ.getPlayer(game, pid);
    if (!player || !player.alive) return;
    civ.citiesOf(game, pid).forEach(function (city) {
      if (!city.productionQueue || !city.productionQueue.length) {
        var options = [
          { kind: 'unit', id: 'warrior' },
          { kind: 'building', id: 'monument' },
          { kind: 'building', id: 'granary' },
          { kind: 'building', id: 'ancient_walls' }
        ].filter(function (item) {
          return item.kind !== 'building' || city.buildings.indexOf(item.id) < 0;
        });
        city.productionQueue = [civ.rngPick(game, options)];
      }
    });
    /* 駐軍守城 */
    civ.unitsOf(game, pid).forEach(function (unit) {
      var city = civ.citiesOf(game, pid)[0];
      if (!city) return;
      var enemies = arrOr(game.units).filter(function (u) {
        return u.owner !== pid && civ.isAtWar(game, pid, u.owner) &&
          civ.hexDistance(u.q, u.r, unit.q, unit.r) <= 2;
      });
      if (enemies.length) {
        var target = enemies[0];
        if (civ.hexDistance(unit.q, unit.r, target.q, target.r) <= 1) {
          civ.attackUnit(game, unit, target);
        } else aiMoveUnitToward(game, unit, target.q, target.r);
      } else if (civ.hexDistance(unit.q, unit.r, city.q, city.r) > 2) {
        aiMoveUnitToward(game, unit, city.q, city.r);
      } else {
        unit.fortified = true;
        unit.moves = 0;
      }
    });
  }
  civ.fallbackCityStateTurn = fallbackCityStateTurn;
  function fallbackBarbarianTurn(game) {
    var barb = civ.barbarianPlayer(game);
    if (!barb || !barb.alive) return;
    var era = intOr(game.eraIndex, 0);
    /* 營地生成：未探索陸地偶爾刷出蠻族（示意） */
    var barbUnits = civ.unitsOf(game, barb.id);
    var cap = 4 + era * 2 + civ.aliveMajors(game).length;
    if (game.turn > 4 && barbUnits.length < cap && civ.rngChance(game, 0.35)) {
      var human = civ.humanPlayer(game);
      var exploredByHuman = {};
      if (human && game.visibility[human.id]) {
        arrOr(game.visibility[human.id].explored).forEach(function (idx) {
          exploredByHuman[idx] = true;
        });
      }
      var candidates = game.map.tiles.filter(function (t) {
        return civ.isLandTile(t) && t.owner === null &&
          !exploredByHuman[t.r * game.map.w + t.q] &&
          arrOr(game.cities).every(function (c) {
            return civ.hexDistance(c.q, c.r, t.q, t.r) >= 6;
          }) &&
          arrOr(game.units).every(function (u) {
            return u.owner === barb.id ||
              civ.hexDistance(u.q, u.r, t.q, t.r) >= 6;
          });
      });
      if (candidates.length) {
        var spot = civ.rngPick(game, candidates);
        var type = era >= 3 ? 'musketman' : era >= 2 ? 'man_at_arms' :
          era >= 1 ? 'swordsman' : (civ.rngChance(game, 0.3) ? 'slinger' : 'warrior');
        spawnUnitSafe(game, barb.id, type, spot.q, spot.r);
        if (civ.rngChance(game, 0.3)) {
          spawnUnitSafe(game, barb.id, 'scout', spot.q, spot.r);
        }
      }
    }
    civ.unitsOf(game, barb.id).slice().forEach(function (unit) {
      if (unit.hp <= 0 || unit.moves <= 0) return;
      var prey = arrOr(game.units).filter(function (u) {
        return u.owner !== barb.id &&
          civ.hexDistance(u.q, u.r, unit.q, unit.r) <= 3;
      }).sort(function (a, b) {
        var aCivilian = a.type === 'settler' || a.type === 'builder' ? 0 : 1;
        var bCivilian = b.type === 'settler' || b.type === 'builder' ? 0 : 1;
        if (aCivilian !== bCivilian) return aCivilian - bCivilian;
        return civ.hexDistance(a.q, a.r, unit.q, unit.r) -
          civ.hexDistance(b.q, b.r, unit.q, unit.r);
      });
      if (prey.length) {
        var target = prey[0];
        if (civ.hexDistance(unit.q, unit.r, target.q, target.r) <= 1) {
          civ.attackUnit(game, unit, target);
        } else {
          aiMoveUnitToward(game, unit, target.q, target.r);
          if (unit.hp > 0 && unit.moves > 0 &&
              game.units.indexOf(target) >= 0 &&
              civ.hexDistance(unit.q, unit.r, target.q, target.r) <= 1) {
            civ.attackUnit(game, unit, target);
          }
        }
        return;
      }
      /* 劫掠改良設施 */
      var tile = civ.tileAt(game, unit.q, unit.r);
      if (tile && tile.improvement && !tile.pillaged && tile.owner !== null) {
        tile.pillaged = true;
        unit.hp = Math.min(100, unit.hp + 25);
        unit.moves = 0;
        var victim = civ.getPlayer(game, tile.owner);
        if (victim && victim.isHuman) {
          civ.notify(game, victim.id, '蠻族劫掠',
            '蠻族劫掠了你的' + tile.improvement + '，需派建造者修復。', 'warning');
        }
        return;
      }
      /* 隨機遊蕩 */
      var neighbors = civ.neighborTiles(game, unit.q, unit.r)
        .filter(function (t) { return civ.isLandTile(t); });
      if (neighbors.length) {
        var dest = civ.rngPick(game, neighbors);
        aiMoveUnitToward(game, unit, dest.q, dest.r);
      }
    });
  }
  civ.fallbackBarbarianTurn = fallbackBarbarianTurn;

  /* ================= 計分 ================= */

  civ.scoreBreakdown = function (game, pid) {
    var player = civ.getPlayer(game, pid);
    var empty = {
      cities: 0, population: 0, districts: 0, buildings: 0, techs: 0,
      civics: 0, wonders: 0, religion: 0, greatPeople: 0, eraScore: 0,
      territory: 0, military: 0, total: 0
    };
    if (!player || player.isBarbarian) return empty;
    var cities = civ.citiesOf(game, pid);
    var pop = sum(cities, function (c) { return c.pop; });
    var districts = 0, buildings = 0, territory = 0;
    cities.forEach(function (c) {
      districts += keysOf(objOr(c.districts)).filter(function (d) {
        return d !== 'city_center';
      }).length;
      buildings += arrOr(c.buildings).length;
      territory += arrOr(c.territory).length;
    });
    var techCount = keysOf(objOr(player.techs)).filter(function (id) {
      return player.techs[id];
    }).length;
    var civicCount = keysOf(objOr(player.civics)).filter(function (id) {
      return player.civics[id];
    }).length;
    var wonders = 0;
    keysOf(objOr(game.wondersBuilt)).forEach(function (wid) {
      if (game.wondersBuilt[wid] && game.wondersBuilt[wid].pid === pid) wonders++;
    });
    if (!wonders && player.wondersBuiltCount) wonders = player.wondersBuiltCount;
    var religionCities = 0;
    if (player.religionId !== null && player.religionId !== undefined) {
      arrOr(game.cities).forEach(function (c) {
        if (c.majorityReligion === player.religionId) religionCities++;
      });
    }
    var breakdown = {
      cities: cities.length * 5,
      population: pop * 1,
      districts: districts * 3,
      buildings: buildings * 1,
      techs: techCount * 2,
      civics: civicCount * 2,
      wonders: wonders * 15,
      religion: religionCities * 2 + (player.religionId ? 10 : 0),
      greatPeople: arrOr(player.greatPeopleEarned).length * 5,
      eraScore: Math.floor((player.eraScore || 0) * 0.5),
      territory: Math.floor(territory * 0.2),
      military: Math.floor(civ.militaryPower(game, pid) * 0.05)
    };
    breakdown.total = sum(keysOf(breakdown), function (k) { return breakdown[k]; });
    return breakdown;
  };
  civ.computeScore = function (game, pid) {
    return civ.scoreBreakdown(game, pid).total;
  };
  civ.recomputeScores = function (game) {
    arrOr(game && game.players).forEach(function (p) {
      if (p) p.score = civ.computeScore(game, p.id);
    });
  };
  civ.scoreStandings = function (game) {
    return civ.majorPlayers(game)
      .map(function (p) {
        return {
          pid: p.id, name: p.name, leaderName: p.leaderName,
          score: civ.computeScore(game, p.id), alive: p.alive,
          cities: civ.citiesOf(game, p.id).length
        };
      })
      .sort(function (a, b) { return b.score - a.score; });
  };

  /* ================= 勝利判定 ================= */

  function originalCapitals(game) {
    var caps = [];
    civ.majorPlayers(game).forEach(function (p) {
      if (p.capitalCityId !== null && p.capitalCityId !== undefined) {
        var city = civ.getCity(game, p.capitalCityId);
        if (city) caps.push({ pid: p.id, cityId: city.id, owner: city.owner });
      }
    });
    return caps;
  }
  civ.originalCapitals = originalCapitals;
  function dominationProgress(game, pid) {
    var caps = originalCapitals(game);
    if (caps.length <= 1) return 0;
    var held = caps.filter(function (c) { return c.owner === pid; }).length;
    return held / caps.length;
  }
  function scienceProgress(game, player) {
    var stages = civ.SPACE_STAGES.length;
    var stage = clamp(intOr(player.spaceStage, 0), 0, stages);
    var partial = 0;
    if (stage < stages) {
      var cost = civ.SPACE_STAGES[stage].cost || 1;
      partial = clamp01((player.spaceProgress || 0) / Math.max(1, cost));
    }
    return clamp01((stage + partial) / stages);
  }
  function cultureProgress(game, player) {
    var others = civ.aliveMajors(game).filter(function (p) {
      return p.id !== player.id;
    });
    if (!others.length) return 0;
    var worst = 1;
    others.forEach(function (other) {
      var domestic = Math.max(1, other.domesticTourists || 0);
      var ratio = (player.visitingTourists || 0) / domestic;
      worst = Math.min(worst, ratio);
    });
    return clamp01(worst);
  }
  function religionProgress(game, player) {
    if (player.religionId === null || player.religionId === undefined) return 0;
    var majors = civ.majorPlayers(game);
    if (!majors.length) return 0;
    var converted = 0;
    majors.forEach(function (major) {
      var cities = civ.citiesOf(game, major.id);
      if (!cities.length) { converted++; return; }
      var following = cities.filter(function (c) {
        return c.majorityReligion === player.religionId;
      }).length;
      if (following > cities.length / 2) converted++;
    });
    return converted / majors.length;
  }
  function coreVictoryProgress(game) {
    var out = {};
    if (!game) return out;
    var turnLimit = game.settings ? game.settings.turnLimit : 500;
    var standings = civ.scoreStandings(game);
    var topScore = standings.length ? Math.max(1, standings[0].score) : 1;
    civ.majorPlayers(game).forEach(function (player) {
      out[player.id] = {
        domination: round2(dominationProgress(game, player.id)),
        science: round2(scienceProgress(game, player)),
        culture: round2(cultureProgress(game, player)),
        religion: round2(religionProgress(game, player)),
        diplomatic: round2(clamp01((player.diplomaticVictoryPoints || 0) / 20)),
        score: round2(clamp01(
          (civ.computeScore(game, player.id) / topScore) *
          clamp01(intOr(game.turn, 1) / Math.max(1, turnLimit)) +
          (standings.length && standings[0].pid === player.id
            ? clamp01(intOr(game.turn, 1) / Math.max(1, turnLimit)) * 0 : 0)
        ))
      };
    });
    return out;
  }
  civ.victoryProgress = coreVictoryProgress;
  civ.coreVictoryProgress = coreVictoryProgress;
  civ.checkVictory = function (game) {
    if (!game || game.winner !== null && game.winner !== undefined) {
      return game && game.winner !== null && game.winner !== undefined
        ? { winner: game.winner, victoryType: game.victoryType } : null;
    }
    var enabled = arrOr(game.settings && game.settings.victories);
    if (!enabled.length) enabled = civ.VICTORY_TYPES.slice();
    var majors = civ.majorPlayers(game);
    function declare(player, type) {
      game.winner = player.id;
      game.victoryType = type;
      civ.log(game, 'victory',
        player.name + '（' + player.leaderName + '）達成' +
        civ.VICTORY_NAMES[type] + '！', null);
      if (player.isHuman) {
        civ.notify(game, player.id, '勝利',
          '恭喜！你達成了' + civ.VICTORY_NAMES[type] + '。', 'victory');
      } else {
        var human = civ.humanPlayer(game);
        if (human) {
          civ.notify(game, human.id, '敗北',
            player.name + ' 已達成' + civ.VICTORY_NAMES[type] + '。', 'victory');
        }
      }
      return { winner: player.id, victoryType: type };
    }
    /* 征服：持有所有原始首都 */
    if (enabled.indexOf('domination') >= 0 && majors.length > 1) {
      for (var i = 0; i < majors.length; i++) {
        if (majors[i].alive && dominationProgress(game, majors[i].id) >= 1) {
          return declare(majors[i], 'domination');
        }
      }
    }
    if (enabled.indexOf('science') >= 0) {
      for (var s = 0; s < majors.length; s++) {
        if (majors[s].alive &&
            intOr(majors[s].spaceStage, 0) >= civ.SPACE_STAGES.length) {
          return declare(majors[s], 'science');
        }
      }
    }
    if (enabled.indexOf('culture') >= 0) {
      for (var c = 0; c < majors.length; c++) {
        var p = majors[c];
        if (!p.alive || (p.visitingTourists || 0) <= 0) continue;
        var others = civ.aliveMajors(game).filter(function (o) { return o.id !== p.id; });
        var beatsAll = others.length > 0 && others.every(function (o) {
          return (p.visitingTourists || 0) > (o.domesticTourists || 0);
        });
        if (beatsAll) return declare(p, 'culture');
      }
    }
    if (enabled.indexOf('religion') >= 0) {
      for (var r = 0; r < majors.length; r++) {
        if (majors[r].alive && religionProgress(game, majors[r]) >= 1 &&
            majors[r].religionId !== null && majors[r].religionId !== undefined) {
          return declare(majors[r], 'religion');
        }
      }
    }
    if (enabled.indexOf('diplomatic') >= 0) {
      for (var d = 0; d < majors.length; d++) {
        if (majors[d].alive && (majors[d].diplomaticVictoryPoints || 0) >= 20) {
          return declare(majors[d], 'diplomatic');
        }
      }
    }
    /* 僅剩一個主要文明存活：視為征服 */
    var alive = civ.aliveMajors(game);
    if (majors.length > 1 && alive.length === 1 &&
        enabled.indexOf('domination') >= 0) {
      return declare(alive[0], 'domination');
    }
    if (enabled.indexOf('score') >= 0) {
      var limit = game.settings ? game.settings.turnLimit : 500;
      if (intOr(game.turn, 1) >= limit) {
        var standings = civ.scoreStandings(game)
          .filter(function (entry) { return entry.alive; });
        if (standings.length) {
          var winner = civ.getPlayer(game, standings[0].pid);
          if (winner) return declare(winner, 'score');
        }
      }
    }
    return null;
  };
  civ.victoryStandings = function (game) {
    var progress = coreVictoryProgress(game);
    return civ.majorPlayers(game).map(function (p) {
      var prog = progress[p.id] || {};
      var bestType = null, bestValue = -1;
      civ.VICTORY_TYPES.forEach(function (type) {
        if ((prog[type] || 0) > bestValue) {
          bestValue = prog[type] || 0;
          bestType = type;
        }
      });
      return {
        pid: p.id, name: p.name, progress: prog,
        bestType: bestType, bestValue: bestValue,
        score: civ.computeScore(game, p.id)
      };
    }).sort(function (a, b) { return b.bestValue - a.bestValue; });
  };

  /* ================= 歷史快照與人口統計 ================= */

  civ.recordHistory = function (game) {
    if (!game) return null;
    if (!Array.isArray(game.history)) game.history = [];
    var snapshot = {
      turn: intOr(game.turn, 1), year: game.year,
      players: {}
    };
    civ.majorPlayers(game).forEach(function (p) {
      var yields = civ.playerYields(game, p.id);
      snapshot.players[p.id] = {
        score: civ.computeScore(game, p.id),
        science: yields.science, culture: yields.culture,
        gold: round1(p.gold),
        goldPerTurn: round2(yields.gold - civ.unitMaintenance(game, p.id) -
          civ.buildingMaintenance(game, p.id)),
        faith: round1(p.faith),
        military: civ.militaryPower(game, p.id),
        cities: civ.citiesOf(game, p.id).length,
        pop: sum(civ.citiesOf(game, p.id), function (c) { return c.pop; }),
        techs: keysOf(objOr(p.techs)).filter(function (id) { return p.techs[id]; }).length,
        civics: keysOf(objOr(p.civics)).filter(function (id) { return p.civics[id]; }).length
      };
    });
    game.history.push(snapshot);
    if (game.history.length > 600) game.history.splice(0, game.history.length - 600);
    return snapshot;
  };
  civ.historySeries = function (game, pid, metric) {
    return arrOr(game && game.history).map(function (snap) {
      var entry = snap.players ? snap.players[pid] : null;
      return {
        turn: snap.turn, year: snap.year,
        value: entry && isNum(entry[metric]) ? entry[metric] : 0
      };
    });
  };
  var DEMOGRAPHIC_METRICS = [
    { id: 'population', name: '人口（示意）', unit: '人' },
    { id: 'land', name: '領土面積', unit: '格' },
    { id: 'military', name: '軍事力量（示意）', unit: '' },
    { id: 'science', name: '科學產出', unit: '/回合' },
    { id: 'culture', name: '文化產出', unit: '/回合' },
    { id: 'gold', name: '金幣收入', unit: '/回合' },
    { id: 'faith', name: '信仰產出', unit: '/回合' },
    { id: 'cities', name: '城市數量', unit: '座' },
    { id: 'techs', name: '科技數量', unit: '項' },
    { id: 'score', name: '總分', unit: '分' }
  ];
  civ.DEMOGRAPHIC_METRICS = DEMOGRAPHIC_METRICS;
  function demographicValue(game, player, metric) {
    var cities = civ.citiesOf(game, player.id);
    switch (metric) {
      case 'population': {
        var pop = sum(cities, function (c) { return c.pop; });
        /* 示意換算：人口點數轉約略人數 */
        return Math.round(Math.pow(pop, 1.6) * 12000);
      }
      case 'land':
        return sum(cities, function (c) { return arrOr(c.territory).length; });
      case 'military': return civ.militaryPower(game, player.id);
      case 'science': return civ.playerYields(game, player.id).science;
      case 'culture': return civ.playerYields(game, player.id).culture;
      case 'gold': return civ.playerIncome(game, player.id).net;
      case 'faith': return civ.playerYields(game, player.id).faith;
      case 'cities': return cities.length;
      case 'techs':
        return keysOf(objOr(player.techs)).filter(function (id) {
          return player.techs[id];
        }).length;
      case 'score': return civ.computeScore(game, player.id);
      default: return 0;
    }
  }
  civ.demographics = function (game) {
    var majors = civ.aliveMajors(game);
    var result = { turn: intOr(game && game.turn, 1), metrics: {} };
    DEMOGRAPHIC_METRICS.forEach(function (metric) {
      var entries = majors.map(function (p) {
        return {
          pid: p.id, name: p.name, isHuman: p.isHuman,
          value: round2(demographicValue(game, p, metric.id))
        };
      }).sort(function (a, b) { return b.value - a.value; });
      entries.forEach(function (entry, i) { entry.rank = i + 1; });
      var values = entries.map(function (e) { return e.value; });
      result.metrics[metric.id] = {
        name: metric.name, unit: metric.unit,
        rankings: entries,
        best: entries.length ? entries[0] : null,
        worst: entries.length ? entries[entries.length - 1] : null,
        average: round2(avg(values))
      };
    });
    return result;
  };
  civ.demographicRank = function (game, pid, metric) {
    var demo = civ.demographics(game);
    var data = demo.metrics[metric];
    if (!data) return null;
    for (var i = 0; i < data.rankings.length; i++) {
      if (data.rankings[i].pid === pid) return data.rankings[i];
    }
    return null;
  };

  /* ================= 隨機事件 ================= */

  var RANDOM_EVENTS = [
    {
      id: 'flood', name: '河川氾濫', weight: 10,
      canFire: function (game) {
        return game.map.tiles.some(function (t) { return t.river && t.owner !== null; });
      },
      fire: function (game) {
        var riverTiles = game.map.tiles.filter(function (t) {
          return t.river && t.owner !== null && t.improvement;
        });
        if (!riverTiles.length) return null;
        var tile = civ.rngPick(game, riverTiles);
        tile.pillaged = true;
        var owner = civ.getPlayer(game, tile.owner);
        return {
          pid: tile.owner,
          text: '河川氾濫沖毀了' + (owner ? owner.name : '') +
            '的一處改良設施，淤泥同時帶來肥沃土壤（示意）。'
        };
      }
    },
    {
      id: 'volcano', name: '火山噴發', weight: 5,
      canFire: function (game) { return game.turn > 20; },
      fire: function (game) {
        var mountains = game.map.tiles.filter(function (t) {
          return t.terrain === 'mountain';
        });
        if (!mountains.length) return null;
        var peak = civ.rngPick(game, mountains);
        var affected = civ.tilesInRadius(game, peak.q, peak.r, 1);
        var damaged = 0;
        affected.forEach(function (t) {
          if (t.improvement && !t.pillaged) { t.pillaged = true; damaged++; }
          if (civ.isLandTile(t) && civ.rngChance(game, 0.4)) {
            t.feature = 'volcanic_soil';
          }
        });
        return {
          pid: null,
          text: '火山噴發！熔岩損毀 ' + damaged +
            ' 處改良設施，周邊形成肥沃的火山土壤。'
        };
      }
    },
    {
      id: 'drought', name: '乾旱', weight: 9,
      canFire: function () { return true; },
      fire: function (game) {
        var majors = civ.aliveMajors(game);
        if (!majors.length) return null;
        var player = civ.rngPick(game, majors);
        var cities = civ.citiesOf(game, player.id);
        if (!cities.length) return null;
        var city = civ.rngPick(game, cities);
        city.food = Math.max(0, (city.food || 0) - 15);
        return {
          pid: player.id,
          text: '乾旱侵襲' + city.name + '，糧食儲備大幅減少。'
        };
      }
    },
    {
      id: 'comet', name: '彗星劃過天際', weight: 6,
      canFire: function () { return true; },
      fire: function (game) {
        civ.aliveMajors(game).forEach(function (p) {
          p.faith += 10;
          p.science += 5;
        });
        return {
          pid: null,
          text: '彗星劃過夜空，各文明的占星家與祭司深受震撼（+10 信仰、+5 科學）。'
        };
      }
    },
    {
      id: 'plague', name: '疫病', weight: 6,
      canFire: function (game) {
        return arrOr(game.cities).some(function (c) { return c.pop >= 6; });
      },
      fire: function (game) {
        var big = arrOr(game.cities).filter(function (c) { return c.pop >= 6; });
        if (!big.length) return null;
        var city = civ.rngPick(game, big);
        city.pop = Math.max(1, city.pop - 1);
        return {
          pid: city.owner,
          text: '疫病在' + city.name + '蔓延，人口減少 1。'
        };
      }
    },
    {
      id: 'gold_rush', name: '淘金熱', weight: 7,
      canFire: function (game) { return game.turn > 30; },
      fire: function (game) {
        var majors = civ.aliveMajors(game).filter(function (p) {
          return civ.citiesOf(game, p.id).length > 0;
        });
        if (!majors.length) return null;
        var player = civ.rngPick(game, majors);
        var gain = civ.rngInt(game, 80, 200);
        player.gold += gain;
        return {
          pid: player.id,
          text: player.name + ' 境內發現金礦脈，淘金熱帶來 ' + gain + ' 金幣。'
        };
      }
    },
    {
      id: 'earthquake', name: '地震', weight: 5,
      canFire: function (game) { return arrOr(game.cities).length > 0; },
      fire: function (game) {
        var city = civ.rngPick(game, arrOr(game.cities));
        if (!city) return null;
        city.hp = Math.max(1, city.hp - civ.rngInt(game, 30, 80));
        return {
          pid: city.owner,
          text: '地震重創' + city.name + '，城市防禦受損。'
        };
      }
    },
    {
      id: 'storm', name: '沿海風暴', weight: 8,
      canFire: function (game) {
        return arrOr(game.cities).some(function (c) {
          return civ.isCoastal(game, c.q, c.r);
        });
      },
      fire: function (game) {
        var coastal = arrOr(game.cities).filter(function (c) {
          return civ.isCoastal(game, c.q, c.r);
        });
        if (!coastal.length) return null;
        var city = civ.rngPick(game, coastal);
        city.food = Math.max(0, (city.food || 0) - 10);
        city.hp = Math.max(1, city.hp - 20);
        return {
          pid: city.owner,
          text: '強烈風暴襲擊沿海城市' + city.name + '。'
        };
      }
    },
    {
      id: 'meteor', name: '隕石墜落', weight: 4,
      canFire: function () { return true; },
      fire: function (game) {
        var land = game.map.tiles.filter(function (t) {
          return civ.isLandTile(t) && !t.resource && !t.district;
        });
        if (!land.length) return null;
        var tile = civ.rngPick(game, land);
        tile.resource = 'iron';
        return {
          pid: null,
          text: '隕石墜落大地，撞擊點留下富含鐵質的礦床。'
        };
      }
    },
    {
      id: 'aurora', name: '極光', weight: 5,
      canFire: function () { return true; },
      fire: function (game) {
        civ.aliveMajors(game).forEach(function (p) { p.culture += 8; });
        return {
          pid: null,
          text: '絢爛極光照亮夜空，詩人與畫家靈感泉湧（所有文明 +8 文化）。'
        };
      }
    },
    {
      id: 'locusts', name: '蝗災', weight: 6,
      canFire: function (game) {
        return game.map.tiles.some(function (t) {
          return t.improvement === 'farm' && !t.pillaged;
        });
      },
      fire: function (game) {
        var farms = game.map.tiles.filter(function (t) {
          return t.improvement === 'farm' && !t.pillaged;
        });
        var hit = civ.rngShuffle(game, farms).slice(0, civ.rngInt(game, 1, 3));
        hit.forEach(function (t) { t.pillaged = true; });
        return {
          pid: hit.length ? hit[0].owner : null,
          text: '蝗蟲群席捲農田，' + hit.length + ' 處農場遭到破壞。'
        };
      }
    },
    {
      id: 'wildfire', name: '森林野火', weight: 6,
      canFire: function (game) {
        return game.map.tiles.some(function (t) { return t.feature === 'forest'; });
      },
      fire: function (game) {
        var forests = game.map.tiles.filter(function (t) {
          return t.feature === 'forest';
        });
        var start = civ.rngPick(game, forests);
        var burned = civ.tilesInRadius(game, start.q, start.r, 1)
          .filter(function (t) { return t.feature === 'forest'; });
        burned.forEach(function (t) {
          t.feature = null;
          if (t.improvement) t.pillaged = true;
        });
        return {
          pid: null,
          text: '森林野火延燒，' + burned.length + ' 格森林化為灰燼。'
        };
      }
    },
    {
      id: 'eclipse', name: '日食', weight: 5,
      canFire: function () { return true; },
      fire: function (game) {
        civ.aliveMajors(game).forEach(function (p) { p.faith += 15; });
        return {
          pid: null,
          text: '日食令萬民敬畏，宗教熱忱高漲（所有文明 +15 信仰）。'
        };
      }
    },
    {
      id: 'trade_fair', name: '國際商展', weight: 7,
      canFire: function (game) { return game.turn > 40; },
      fire: function (game) {
        var majors = civ.aliveMajors(game);
        majors.forEach(function (p) { p.gold += 30; p.diplomaticFavor += 5; });
        return {
          pid: null,
          text: '國際商展盛大舉行，各國商旅雲集（+30 金幣、+5 外交支持）。'
        };
      }
    },
    {
      id: 'pilgrims', name: '朝聖熱潮', weight: 5,
      canFire: function (game) { return arrOr(game.religions).length > 0; },
      fire: function (game) {
        var founders = civ.aliveMajors(game).filter(function (p) {
          return p.religionId !== null && p.religionId !== undefined;
        });
        if (!founders.length) return null;
        var player = civ.rngPick(game, founders);
        player.faith += 60;
        player.gold += 40;
        return {
          pid: player.id,
          text: '朝聖者湧入' + player.name + '的聖地，帶來信仰與財富。'
        };
      }
    },
    {
      id: 'bumper_harvest', name: '豐收', weight: 9,
      canFire: function (game) { return arrOr(game.cities).length > 0; },
      fire: function (game) {
        var city = civ.rngPick(game, arrOr(game.cities));
        if (!city) return null;
        city.food = (city.food || 0) + 20;
        return {
          pid: city.owner,
          text: city.name + ' 今年大豐收，糧倉充盈。'
        };
      }
    },
    {
      id: 'scientific_breakthrough', name: '科學突破', weight: 6,
      canFire: function (game) { return game.turn > 50; },
      fire: function (game) {
        var majors = civ.aliveMajors(game);
        if (!majors.length) return null;
        var player = civ.rngPick(game, majors);
        player.science += 60;
        return {
          pid: player.id,
          text: player.name + ' 的學者取得重大科學突破（+60 科學）。'
        };
      }
    },
    {
      id: 'cultural_festival', name: '文化節慶', weight: 7,
      canFire: function (game) { return game.turn > 30; },
      fire: function (game) {
        var majors = civ.aliveMajors(game);
        if (!majors.length) return null;
        var player = civ.rngPick(game, majors);
        player.culture += 50;
        player.visitingTourists = (player.visitingTourists || 0) + 1;
        return {
          pid: player.id,
          text: player.name + ' 舉辦盛大文化節慶，吸引外國遊客。'
        };
      }
    },
    {
      id: 'refugee_wave', name: '難民潮', weight: 4,
      canFire: function (game) {
        return civ.aliveMajors(game).some(function (p) {
          return arrOr(game.players).some(function (o) {
            return o.id !== p.id && civ.isAtWar(game, p.id, o.id);
          });
        });
      },
      fire: function (game) {
        var peaceful = civ.aliveMajors(game).filter(function (p) {
          return civ.citiesOf(game, p.id).length > 0;
        });
        if (!peaceful.length) return null;
        var player = civ.rngPick(game, peaceful);
        var city = civ.rngPick(game, civ.citiesOf(game, player.id));
        if (city) city.pop += 1;
        return {
          pid: player.id,
          text: '戰亂難民湧入' + (city ? city.name : player.name) + '，人口增加。'
        };
      }
    },
    {
      id: 'ancient_ruins', name: '古代遺跡發現', weight: 6,
      canFire: function () { return true; },
      fire: function (game) {
        var majors = civ.aliveMajors(game);
        if (!majors.length) return null;
        var player = civ.rngPick(game, majors);
        var reward = civ.rngPick(game, ['gold', 'science', 'culture', 'faith']);
        var amount = civ.rngInt(game, 40, 100);
        player[reward] += amount;
        var names = { gold: '金幣', science: '科學', culture: '文化', faith: '信仰' };
        return {
          pid: player.id,
          text: player.name + ' 的探險隊發現古代遺跡，獲得 ' + amount + ' ' + names[reward] + '。'
        };
      }
    }
  ];
  civ.RANDOM_EVENTS = RANDOM_EVENTS.map(function (e) {
    return { id: e.id, name: e.name, weight: e.weight };
  });
  function maybeFireRandomEvent(game) {
    var intensity = game.settings ? intOr(game.settings.disasterIntensity, 2) : 2;
    if (intensity <= 0) return null;
    var chance = 0.04 + intensity * 0.03;
    if (!civ.rngChance(game, chance)) return null;
    var eligible = RANDOM_EVENTS.filter(function (e) {
      try { return e.canFire(game); } catch (err) { return false; }
    });
    if (!eligible.length) return null;
    var event = pickWeighted(eligible, function (e) { return e.weight; },
      function () { return civ.rng(game); });
    var result = null;
    try { result = event.fire(game); } catch (err) { result = null; }
    if (!result) return null;
    if (!game.eventsFired) game.eventsFired = {};
    game.eventsFired[event.id] = (game.eventsFired[event.id] || 0) + 1;
    civ.log(game, 'event', '【' + event.name + '】' + result.text, result.pid);
    var human = civ.humanPlayer(game);
    if (human && (result.pid === human.id || result.pid === null)) {
      civ.notify(game, human.id, event.name, result.text, 'event');
    }
    return { id: event.id, name: event.name, text: result.text, pid: result.pid };
  }
  civ.maybeFireRandomEvent = maybeFireRandomEvent;

  /* ================= 時代推進與黃金/黑暗時代 ================= */

  function eraScoreThresholds(eraIndex) {
    /* 進入新時代時依本時代分數判定（示意門檻） */
    return {
      golden: 24 + eraIndex * 6,
      dark: 12 + eraIndex * 3
    };
  }
  civ.eraScoreThresholds = eraScoreThresholds;
  function evaluateAges(game, newEra) {
    civ.majorPlayers(game).forEach(function (player) {
      if (!player.alive) return;
      var thresholds = eraScoreThresholds(newEra);
      var score = player.eraScoreThisEra || 0;
      var wasDark = !!player.darkAge;
      player.goldenAge = { active: false, untilEra: -1 };
      player.darkAge = false;
      player.heroicAge = false;
      player.age = 'normal';
      player.eraIndex = newEra;
      if (score >= thresholds.golden) {
        player.age = wasDark ? 'heroic' : 'golden';
        if (wasDark) {
          player.heroicAge = true;
          player.goldenAge = { active: true, untilEra: newEra };
          civ.log(game, 'era', player.name + ' 迎來英雄時代！產出大幅提升。', null);
        } else {
          player.goldenAge = { active: true, untilEra: newEra };
          civ.log(game, 'era', player.name + ' 進入黃金時代！', null);
        }
        if (player.isHuman) {
          civ.notify(game, player.id, player.heroicAge ? '英雄時代' : '黃金時代',
            '你的文明在本時代表現卓越，全產出 +10%、忠誠度提升。', 'era');
        }
      } else if (score < thresholds.dark && newEra >= 1) {
        player.darkAge = true;
        player.age = 'dark';
        civ.log(game, 'era', player.name + ' 陷入黑暗時代。', null);
        if (player.isHuman) {
          civ.notify(game, player.id, '黑暗時代',
            '時代分數不足，城市忠誠度將承受壓力；下個時代可爭取英雄時代。', 'era');
        }
      }
      player.eraScoreThisEra = 0;
    });
  }
  function checkEraAdvancement(game) {
    var world = civ.worldEra(game);
    if (world > intOr(game.eraIndex, 0)) {
      var oldEra = game.eraIndex;
      game.eraIndex = world;
      civ.log(game, 'era',
        '世界進入' + civ.eraName(world) + '！（原為' + civ.eraName(oldEra) + '）',
        null);
      var human = civ.humanPlayer(game);
      if (human) {
        civ.notify(game, human.id, '新時代',
          '世界已進入' + civ.eraName(world) + '。', 'era');
      }
      evaluateAges(game, world);
      return true;
    }
    return false;
  }
  civ.checkEraAdvancement = checkEraAdvancement;

  /* ================= 淘汰檢查 ================= */

  function checkEliminations(game) {
    var eliminated = [];
    civ.majorPlayers(game).forEach(function (player) {
      if (!player.alive) return;
      var cities = civ.citiesOf(game, player.id);
      var settlers = civ.unitsOf(game, player.id).filter(function (u) {
        return u.type === 'settler';
      });
      if (game.turn > 1 && cities.length === 0 && settlers.length === 0) {
        player.alive = false;
        player.eliminatedTurn = game.turn;
        civ.log(game, 'elimination',
          player.name + '（' + player.leaderName + '）已被淘汰出局。', null);
        var human = civ.humanPlayer(game);
        if (human && player.isHuman) {
          civ.notify(game, human.id, '敗北', '你的文明已被消滅。', 'elimination');
        }
        eliminated.push(player.id);
      }
    });
    civ.cityStatePlayers(game).forEach(function (player) {
      if (player.alive && game.turn > 1 &&
          civ.citiesOf(game, player.id).length === 0) {
        player.alive = false;
        player.eliminatedTurn = game.turn;
        civ.log(game, 'elimination', '城邦' + player.name + ' 已被征服。', null);
        eliminated.push(player.id);
      }
    });
    return eliminated;
  }
  civ.checkEliminations = checkEliminations;
  /* 城市易主時由 city/units 模組呼叫（或 core 內部） */
  civ.onCityCaptured = function (game, city, newOwnerPid, oldOwnerPid) {
    if (!game || !city) return;
    var newOwner = civ.getPlayer(game, newOwnerPid);
    var oldOwner = civ.getPlayer(game, oldOwnerPid);
    city.owner = newOwnerPid;
    city.loyalty = 50;
    city.hp = Math.max(1, Math.floor(city.maxHp * 0.5));
    arrOr(city.territory).forEach(function (idx) {
      var t = civ.tileByIndex(game, idx);
      if (t) t.owner = newOwnerPid;
    });
    var center = civ.tileAt(game, city.q, city.r);
    if (center) center.owner = newOwnerPid;
    if (oldOwner && oldOwner.capitalCityId === city.id) {
      oldOwner.capitalCapturedBy = newOwnerPid;
      civ.log(game, 'war',
        (newOwner ? newOwner.name : '') + ' 攻陷了' +
        (oldOwner ? oldOwner.name : '') + '的首都' + city.name + '！', null);
      if (newOwner) {
        newOwner.eraScore = (newOwner.eraScore || 0) + 5;
        newOwner.eraScoreThisEra = (newOwner.eraScoreThisEra || 0) + 5;
      }
    } else {
      civ.log(game, 'war',
        (newOwner ? newOwner.name : '') + ' 攻陷了城市' + city.name + '。', null);
    }
    if (oldOwner) {
      civ.addGrievances(game, oldOwnerPid, newOwnerPid, 150,
        '你的城市' + city.name + '被攻陷。');
    }
    checkEliminations(game);
  };

  /* ================= 單一玩家回合結算 ================= */

  function processPlayerEconomy(game, player, yields) {
    yields = yields || civ.playerYields(game, player.id);
    var income = {
      grossGold: yields.gold,
      unitMaintenance: civ.unitMaintenance(game, player.id),
      buildingMaintenance: civ.buildingMaintenance(game, player.id),
      net: 0
    };
    income.net = round2(yields.gold - income.unitMaintenance -
      income.buildingMaintenance);
    player.gold = round2((player.gold || 0) + income.net);
    player.faith = round2((player.faith || 0) + yields.faith);
    player.science = round2((player.science || 0) + 0); /* 科學直接進研究 */
    player.totalScienceEarned = round2((player.totalScienceEarned || 0) + yields.science);
    player.totalCultureEarned = round2((player.totalCultureEarned || 0) + yields.culture);
    player.totalFaithEarned = round2((player.totalFaithEarned || 0) + yields.faith);
    if (income.net > 0) {
      player.totalGoldEarned = round2((player.totalGoldEarned || 0) + income.net);
    }
    /* 觀光：旅遊產出累積造訪遊客；國內遊客依總文化 */
    player.tourism = round2(yields.tourism || 0);
    player.visitingTourists = round2((player.visitingTourists || 0) +
      (yields.tourism || 0) / 100);
    player.lifetimeCulture = round2((player.lifetimeCulture || 0) + yields.culture);
    player.lifetimeTourism = round2((player.lifetimeTourism || 0) +
      (yields.tourism || 0));
    player.domesticTourists = Math.max(player.domesticTourists || 0,
      Math.floor((player.totalCultureEarned || 0) / 100));
    /* 外交支持緩慢累積 */
    if (!player.isCityState && !player.isBarbarian) {
      var favorGain = 1 + civ.cityStatePlayers(game).filter(function (cs) {
        return (player.envoys[cs.id] || 0) >= 3;
      }).length;
      player.diplomaticFavor = (player.diplomaticFavor || 0) + favorGain;
    }
    accumulateStrategic(game, player);
    accrueGreatPeoplePoints(game, player);
    /* 破產處理 */
    if (player.gold < 0) {
      if (player.isHuman) {
        civ.notify(game, player.id, '財政危機',
          '國庫赤字 ' + Math.abs(Math.round(player.gold)) +
          ' 金幣，單位可能因欠餉而解散。', 'warning');
      }
      if (player.gold < -50) {
        var disbandable = civ.unitsOf(game, player.id).filter(function (u) {
          var def = civ.unitDef(u.type) || {};
          return def.class !== 'civilian' && (def.maintenance || 0) > 0;
        }).sort(function (a, b) {
          return (civ.unitDef(b.type) || {}).maintenance -
            (civ.unitDef(a.type) || {}).maintenance;
        });
        if (disbandable.length) {
          var victim = disbandable[0];
          civ.log(game, 'economy',
            player.name + ' 因財政破產解散了' + victim.name + '。', player.id);
          civ.killUnitSilent(game, victim);
          player.gold += 25;
        } else {
          /* 無單位可解散：科學/文化懲罰後債務減半（示意） */
          player.gold = Math.ceil(player.gold / 2);
        }
      }
    }
    return income;
  }
  civ.processPlayerEconomy = processPlayerEconomy;

  function processPlayerEndTurn(game, player) {
    if (!player || !player.alive || player.isBarbarian) return;
    var yields = civ.playerYields(game, player.id);
    /* 城市回合 */
    civ.citiesOf(game, player.id).slice().forEach(function (city) {
      if (typeof civ.cityTurn === 'function') {
        try { civ.cityTurn(game, city); return; } catch (e) { /* fallback */ }
      }
      fallbackCityTurn(game, city);
    });
    /* 研究回合 */
    if (typeof civ.techTurn === 'function') {
      try { civ.techTurn(game, player); } catch (e) {
        fallbackTechTurn(game, player, yields);
      }
    } else {
      fallbackTechTurn(game, player, yields);
    }
    processPlayerEconomy(game, player, yields);
  }

  /* ================= 回合引擎 ================= */

  civ.endTurn = function (game) {
    if (!game) return null;
    if (game.winner !== null && game.winner !== undefined) {
      return { turn: game.turn, winner: game.winner, victoryType: game.victoryType };
    }
    var summary = {
      turn: game.turn, events: [], eliminated: [],
      eraChanged: false, winner: null, victoryType: null
    };
    var human = civ.humanPlayer(game);
    /* 1) 人類玩家回合結算 */
    if (human && human.alive) processPlayerEndTurn(game, human);
    /* 2) AI 主要文明：重置單位 -> 行動 -> 結算 */
    civ.majorPlayers(game).forEach(function (player) {
      if (player.isHuman || !player.alive) return;
      resetUnitsForPlayer(game, player.id);
      if (typeof civ.aiTakeTurn === 'function') {
        try { civ.aiTakeTurn(game, player.id); } catch (e) {
          fallbackAiTakeTurn(game, player.id);
        }
      } else {
        fallbackAiTakeTurn(game, player.id);
      }
      processPlayerEndTurn(game, player);
    });
    /* 3) 城邦 */
    civ.cityStatePlayers(game).forEach(function (player) {
      if (!player.alive) return;
      resetUnitsForPlayer(game, player.id);
      if (typeof civ.cityStateTurn === 'function') {
        try { civ.cityStateTurn(game, player.id); } catch (e) {
          fallbackCityStateTurn(game, player.id);
        }
      } else {
        fallbackCityStateTurn(game, player.id);
      }
      processPlayerEndTurn(game, player);
    });
    /* 4) 蠻族 */
    var barb = civ.barbarianPlayer(game);
    if (barb && barb.alive) {
      resetUnitsForPlayer(game, barb.id);
      if (typeof civ.barbarianTurn === 'function') {
        try { civ.barbarianTurn(game); } catch (e) {
          fallbackBarbarianTurn(game);
        }
      } else {
        fallbackBarbarianTurn(game);
      }
    }
    /* 5) 外交與宗教 tick（子模組） */
    if (typeof civ.diplomacyTurn === 'function') {
      try { civ.diplomacyTurn(game); } catch (e) { /* 子模組錯誤不中斷回合 */ }
    } else {
      /* fallback：不滿衰減、意見緩慢回歸中立 */
      arrOr(game.players).forEach(function (p) {
        keysOf(objOr(p.relations)).forEach(function (otherId) {
          var rel = p.relations[otherId];
          if (!rel) return;
          rel.grievances = Math.max(0, (rel.grievances || 0) - 2);
          if (rel.state !== 'war') {
            rel.opinion = clamp((rel.opinion || 0) +
              ((rel.opinion || 0) > 0 ? -0.5 : 0.5), -100, 100);
            if (Math.abs(rel.opinion) < 0.5) rel.opinion = 0;
          }
        });
        keysOf(objOr(p.grievances)).forEach(function (otherId) {
          p.grievances[otherId] = Math.max(0, (p.grievances[otherId] || 0) - 2);
        });
      });
    }
    if (typeof civ.religionTurn === 'function') {
      try { civ.religionTurn(game); } catch (e) { /* ignore */ }
    } else {
      /* fallback 宗教壓力：多數宗教城市向鄰近城市擴散 */
      arrOr(game.cities).forEach(function (city) {
        if (city.majorityReligion === null || city.majorityReligion === undefined) return;
        arrOr(game.cities).forEach(function (other) {
          if (other.id === city.id) return;
          var d = civ.hexDistance(city.q, city.r, other.q, other.r);
          if (d > 10) return;
          if (!other.religionPressure) other.religionPressure = {};
          var rid = city.majorityReligion;
          other.religionPressure[rid] =
            (other.religionPressure[rid] || 0) + Math.max(1, 6 - Math.floor(d / 2));
        });
      });
      arrOr(game.cities).forEach(function (city) {
        var pressure = objOr(city.religionPressure);
        var bestId = null, bestValue = 0, total = 0;
        keysOf(pressure).forEach(function (rid) {
          total += pressure[rid];
          if (pressure[rid] > bestValue) {
            bestValue = pressure[rid];
            bestId = isNaN(Number(rid)) ? rid : Number(rid);
          }
        });
        if (bestId !== null && total > 0 && bestValue / total > 0.5) {
          city.majorityReligion = bestId;
        }
      });
    }
    /* 6) 相遇、隨機事件、淘汰 */
    civ.updateMeetings(game);
    var fired = maybeFireRandomEvent(game);
    if (fired) summary.events.push(fired);
    summary.eliminated = checkEliminations(game);
    /* 7) 時代推進 */
    summary.eraChanged = checkEraAdvancement(game);
    /* 8) 計分、勝利、歷史 */
    civ.recomputeScores(game);
    var victory = civ.checkVictory(game);
    if (victory) {
      summary.winner = victory.winner;
      summary.victoryType = victory.victoryType;
    }
    civ.recordHistory(game);
    /* 9) 回合推進 */
    game.turn = intOr(game.turn, 1) + 1;
    game.year = civ.yearForTurn(game.turn, game.settings && game.settings.speed);
    /* 人類單位重置（新回合可行動） */
    if (human && human.alive) resetUnitsForPlayer(game, human.id);
    civ.refreshAllVisibility(game);
    civ.updateMeetings(game);
    if (human && human.alive && !victory) {
      civ.log(game, 'turn',
        '第 ' + game.turn + ' 回合（' + civ.formatYear(game.year) + '，' +
        civ.eraName(game.eraIndex) + '）開始。', human.id);
    }
    summary.turn = game.turn;
    summary.year = game.year;
    return summary;
  };
  civ.simulateTurn = civ.endTurn;
  civ.simulateTurns = function (game, count) {
    var summaries = [];
    var n = clamp(intOr(count, 1), 1, 1000);
    for (var i = 0; i < n; i++) {
      var s = civ.endTurn(game);
      summaries.push(s);
      if (game.winner !== null && game.winner !== undefined) break;
    }
    return summaries;
  };
  civ.turnsRemaining = function (game) {
    if (!game) return 0;
    var limit = game.settings ? game.settings.turnLimit : 500;
    return Math.max(0, limit - intOr(game.turn, 1));
  };

  /* ================= 顧問 ================= */

  civ.advisorTips = function (game, pid) {
    var tips = [];
    var player = civ.getPlayer(game, pid);
    if (!game || !player) return tips;
    function tip(priority, category, title, text) {
      tips.push({ priority: priority, category: category, title: title, text: text });
    }
    var cities = civ.citiesOf(game, pid);
    var units = civ.unitsOf(game, pid);
    var yields = civ.playerYields(game, pid);
    var income = civ.playerIncome(game, pid);
    var settlers = units.filter(function (u) { return u.type === 'settler'; });
    var military = units.filter(function (u) {
      var def = civ.unitDef(u.type) || {};
      return def.class !== 'civilian' && def.class !== 'religious' &&
        def.class !== 'great_person';
    });
    if (!cities.length && settlers.length) {
      tip(100, 'expansion', '建立首都',
        '你的拓荒者尚未建城。尋找淡水（河流/湖泊）旁、食物與生產力兼具的地塊建立首都，越早建城發展越快。');
    }
    if (!cities.length && !settlers.length && game.turn > 1) {
      tip(100, 'survival', '文明危急',
        '你沒有城市也沒有拓荒者，文明瀕臨滅亡。');
    }
    if (cities.length === 1 && !settlers.length && game.turn > 15) {
      tip(80, 'expansion', '擴張領土',
        '只有一座城市將限制發展。生產拓荒者建立第二座城市，優先選擇淡水與奢侈品附近。');
    }
    if (cities.length >= 1 && cities.length < 4 && game.turn > 60) {
      tip(55, 'expansion', '城市數量偏少',
        '目前僅 ' + cities.length + ' 座城市，中期建議擴張至 6-8 座以支撐產出。');
    }
    if (!player.currentTech) {
      tip(90, 'research', '選擇研究目標',
        '目前沒有進行中的科技研究，請立即選擇一項科技，否則科學產出將被浪費。');
    }
    if (!player.currentCivic) {
      tip(85, 'research', '選擇市政目標',
        '目前沒有進行中的市政，請選擇一項市政以解鎖政策與政府。');
    }
    if (income.net < 0) {
      tip(88, 'economy', '財政赤字',
        '每回合淨收入 ' + income.net + ' 金幣（維護費 ' +
        (income.unitMaintenance + income.buildingMaintenance) +
        '）。考慮建立商業中心、貿易路線，或解散過剩單位。');
    }
    if (player.gold < 0) {
      tip(95, 'economy', '國庫透支',
        '國庫已透支 ' + Math.abs(Math.round(player.gold)) +
        ' 金幣，單位可能因欠餉解散。立即削減開支或出售資源。');
    }
    if (yields.science < 5 && game.turn > 40) {
      tip(60, 'research', '科學產出偏低',
        '每回合僅 ' + yields.science + ' 科學。建立學院區與圖書館，並讓城市人口成長。');
    }
    if (yields.culture < 5 && game.turn > 40) {
      tip(58, 'culture', '文化產出偏低',
        '每回合僅 ' + yields.culture + ' 文化。紀念碑與劇院廣場能加速市政進度。');
    }
    cities.forEach(function (city) {
      if (!city.productionQueue || !city.productionQueue.length) {
        tip(75, 'production', '城市閒置',
          city.name + ' 目前沒有生產項目，生產力正在浪費，請指定建造目標。');
      }
      if (city.pop >= city.housing && city.housing > 0) {
        tip(65, 'growth', '住房不足',
          city.name + ' 人口 ' + city.pop + ' 已達住房上限 ' + city.housing +
          '，成長將大幅放緩。建造穀倉、引水渠或社區。');
      }
      if (city.amenities <= -2) {
        tip(62, 'growth', '宜居度低落',
          city.name + ' 宜居度 ' + city.amenities +
          '，產出與成長受罰。取得奢侈品或建造娛樂園區。');
      }
      if (city.loyalty < 50) {
        tip(92, 'loyalty', '忠誠度危機',
          city.name + ' 忠誠度僅 ' + Math.round(city.loyalty) +
          '，可能叛變。派駐總督/駐軍，或提升宜居度與鄰近我方人口壓力。');
      }
      var cy = cityYieldsSafe(game, city);
      if (cy.food - city.pop * 2 < 0) {
        tip(70, 'growth', '糧食短缺',
          city.name + ' 食物入不敷出，人口可能減少。改良農場或建立貿易路線運糧。');
      }
    });
    var idleMilitary = military.filter(function (u) {
      return u.moves > 0 && !u.fortified && !u.sleeping && !u.alert;
    });
    if (idleMilitary.length >= 3 && game.turn > 5) {
      tip(40, 'military', '閒置單位',
        '有 ' + idleMilitary.length + ' 個軍事單位尚未行動，可派往探索或駐守邊境。');
    }
    if (military.length === 0 && cities.length > 0) {
      tip(86, 'military', '毫無防禦',
        '你沒有任何軍事單位，蠻族與鄰國可能趁虛而入。立即生產戰士或弓箭手。');
    }
    var atWarWith = arrOr(game.players).filter(function (p) {
      return p.id !== pid && !p.isBarbarian && civ.isAtWar(game, pid, p.id);
    });
    atWarWith.forEach(function (enemy) {
      var enemyPower = civ.militaryPower(game, enemy.id);
      var myPower = civ.militaryPower(game, pid);
      tip(84, 'war', '戰爭進行中',
        '你正與' + enemy.name + '交戰（敵軍力約 ' + enemyPower +
        '，我方約 ' + myPower + '）。' +
        (enemyPower > myPower * 1.3 ? '敵強我弱，建議固守並尋求和談。' :
          '可考慮進攻其邊境城市。'));
    });
    var barbNear = arrOr(game.units).filter(function (u) {
      var owner = civ.getPlayer(game, u.owner);
      return owner && owner.isBarbarian && cities.some(function (c) {
        return civ.hexDistance(u.q, u.r, c.q, c.r) <= 5;
      });
    });
    if (barbNear.length) {
      tip(78, 'military', '蠻族逼近',
        '有 ' + barbNear.length + ' 個蠻族單位接近你的城市，派兵迎擊並保護拓荒者/建造者。');
    }
    if (!player.religionId && !player.pantheonId && player.faith >= 25) {
      tip(50, 'religion', '建立萬神殿',
        '信仰已達 ' + Math.floor(player.faith) + '，可建立萬神殿獲得加成。');
    }
    if (player.faith >= 200 && !player.religionId) {
      tip(52, 'religion', '創立宗教',
        '信仰充裕，若能取得大預言家即可創立宗教，邁向宗教勝利。');
    }
    var unexploredRatio = 1;
    if (game.visibility[pid]) {
      unexploredRatio = 1 - arrOr(game.visibility[pid].explored).length /
        Math.max(1, game.map.w * game.map.h);
    }
    if (unexploredRatio > 0.8 && game.turn > 30) {
      tip(45, 'exploration', '探索不足',
        '仍有 ' + Math.round(unexploredRatio * 100) +
        '% 地圖未探索。派偵察兵尋找城邦、自然奇觀與定居點。');
    }
    var metCount = keysOf(objOr(player.metPlayers)).length;
    if (metCount === 0 && game.turn > 25) {
      tip(48, 'diplomacy', '尚未接觸其他文明',
        '探索周邊以遇見鄰國與城邦，開啟貿易與外交。');
    }
    if (player.goldenAge && player.goldenAge.active) {
      tip(35, 'era', '黃金時代進行中',
        '把握黃金時代的產出加成，加速擴張與建設。');
    }
    if (player.darkAge) {
      tip(66, 'era', '黑暗時代',
        '累積時代分數（探索、建奇觀、首次接觸）以在下個時代爭取英雄時代。');
    }
    var progress = coreVictoryProgress(game)[pid] || {};
    civ.VICTORY_TYPES.forEach(function (type) {
      if ((progress[type] || 0) >= 0.7 && (progress[type] || 0) < 1) {
        tip(72, 'victory', '勝利在望',
          civ.VICTORY_NAMES[type] + '進度已達 ' +
          Math.round(progress[type] * 100) + '%，集中資源衝刺。');
      }
    });
    var standings = civ.scoreStandings(game);
    if (standings.length && standings[0].pid !== pid && game.turn > 50) {
      var leader = standings[0];
      tip(38, 'score', '分數落後',
        leader.name + ' 目前以 ' + leader.score + ' 分領先（你 ' +
        civ.computeScore(game, pid) + ' 分）。擴張城市與科技可追趕。');
    }
    if (!tips.length) {
      tip(10, 'general', '發展穩健',
        '文明運作良好。持續探索、擴張並規劃勝利路線。');
    }
    return tips.sort(function (a, b) { return b.priority - a.priority; });
  };
  civ.topAdvisorTip = function (game, pid) {
    var tips = civ.advisorTips(game, pid);
    return tips.length ? tips[0] : null;
  };

  /* ================= 新手教學 ================= */

  civ.tutorialSteps = [
    { id: 'found_capital', title: '建立首都', text: '讓拓荒者在淡水旁建立你的第一座城市。' },
    { id: 'explore', title: '探索周邊', text: '移動戰士/偵察兵探索地圖，尋找資源與村落。' },
    { id: 'research_tech', title: '完成第一項科技', text: '選擇並完成一項科技研究。' },
    { id: 'complete_civic', title: '完成第一項市政', text: '完成市政以解鎖政策卡。' },
    { id: 'build_unit', title: '生產單位', text: '在城市生產任意單位（建造者或軍事單位）。' },
    { id: 'grow_city', title: '城市成長', text: '讓任意城市人口達到 3。' },
    { id: 'meet_civ', title: '接觸其他文明', text: '遇見另一個文明或城邦。' },
    { id: 'second_city', title: '建立第二座城市', text: '生產拓荒者並建立第二座城市。' },
    { id: 'build_district', title: '建造區域', text: '建造學院區、商業中心等專門區域。' },
    { id: 'improve_tile', title: '改良地塊', text: '用建造者改良一處資源或農場。' },
    { id: 'trade_route', title: '建立貿易路線', text: '生產商人並開闢貿易路線。' },
    { id: 'golden_age', title: '迎來黃金時代', text: '累積時代分數進入黃金時代。' },
    { id: 'wonder', title: '建造世界奇觀', text: '完成一座世界奇觀。' },
    { id: 'religion', title: '創立宗教', text: '取得大預言家並創立宗教。' },
    { id: 'victory_path', title: '規劃勝利', text: '任一勝利進度達到 50%。' }
  ];
  civ.tutorialProgress = function (game, pid) {
    var player = civ.getPlayer(game, pid);
    if (!game || !player) return { steps: [], completed: 0, total: 0, ratio: 0 };
    var cities = civ.citiesOf(game, pid);
    var explored = game.visibility[pid]
      ? arrOr(game.visibility[pid].explored).length : 0;
    var checks = {
      found_capital: cities.length >= 1,
      explore: explored >= 60,
      research_tech: keysOf(objOr(player.techs)).some(function (id) {
        return player.techs[id];
      }),
      complete_civic: keysOf(objOr(player.civics)).some(function (id) {
        return player.civics[id];
      }),
      build_unit: civ.unitsOf(game, pid).length >= 3 || game.turn > 20,
      grow_city: cities.some(function (c) { return c.pop >= 3; }),
      meet_civ: keysOf(objOr(player.metPlayers)).some(function (id) {
        var other = civ.getPlayer(game, Number(id));
        return other && !other.isBarbarian;
      }),
      second_city: cities.length >= 2,
      build_district: cities.some(function (c) {
        return keysOf(objOr(c.districts)).some(function (d) {
          return d !== 'city_center';
        });
      }),
      improve_tile: game.map.tiles.some(function (t) {
        return t.owner === pid && t.improvement;
      }),
      trade_route: cities.some(function (c) {
        return arrOr(c.tradeRoutes).length > 0;
      }),
      golden_age: !!(player.goldenAge && player.goldenAge.active) ||
        (player.eraScore || 0) >= 24,
      wonder: keysOf(objOr(game.wondersBuilt)).some(function (wid) {
        return game.wondersBuilt[wid] && game.wondersBuilt[wid].pid === pid;
      }),
      religion: player.religionId !== null && player.religionId !== undefined,
      victory_path: (function () {
        var prog = coreVictoryProgress(game)[pid] || {};
        return civ.VICTORY_TYPES.some(function (type) {
          return (prog[type] || 0) >= 0.5;
        });
      })()
    };
    var steps = civ.tutorialSteps.map(function (step) {
      return {
        id: step.id, title: step.title, text: step.text,
        done: !!checks[step.id]
      };
    });
    var completed = steps.filter(function (s) { return s.done; }).length;
    var next = steps.filter(function (s) { return !s.done; })[0] || null;
    return {
      steps: steps, completed: completed, total: steps.length,
      ratio: steps.length ? completed / steps.length : 0, next: next
    };
  };

  /* ================= 存檔 / 讀檔 ================= */

  civ.serialize = function (game) {
    if (!game) throw new Error('無法序列化：game 為空');
    var clean = JSON.parse(JSON.stringify(game, function (key, value) {
      if (typeof value === 'function') return undefined;
      if (value && typeof value === 'object' &&
          typeof Set !== 'undefined' && value instanceof Set) {
        return Array.from(value);
      }
      if (value && typeof value === 'object' &&
          typeof Map !== 'undefined' && value instanceof Map) {
        var obj = {};
        value.forEach(function (v, k) { obj[k] = v; });
        return obj;
      }
      return value;
    }));
    clean.version = 1;
    clean.savedAt = nowMs();
    return JSON.stringify(clean);
  };
  function migratePlayer(p, index) {
    var base = makePlayer(isNum(p.id) ? p.id : index, null, {
      isHuman: !!p.isHuman, isCityState: !!p.isCityState,
      isBarbarian: !!p.isBarbarian, civId: p.civId,
      name: p.name, leaderName: p.leaderName, color: p.color,
      cityStateType: p.cityStateType
    });
    keysOf(p).forEach(function (k) { base[k] = p[k]; });
    /* 補齊可能缺失的容器欄位 */
    ['techs', 'civics', 'researchProgress', 'civicProgress', 'resources',
     'strategic', 'relations', 'envoys', 'grievances', 'metPlayers',
     'difficultyBonuses'].forEach(function (k) {
      if (!base[k] || typeof base[k] !== 'object') base[k] = {};
    });
    if (!Array.isArray(base.policies)) base.policies = [];
    if (!Array.isArray(base.greatPeopleEarned)) base.greatPeopleEarned = [];
    if (!base.goldenAge || typeof base.goldenAge !== 'object') {
      base.goldenAge = { active: false, untilEra: -1 };
    }
    ['gold', 'faith', 'science', 'culture', 'eraScore', 'score',
     'diplomaticFavor', 'diplomaticVictoryPoints', 'tourism',
     'visitingTourists', 'domesticTourists', 'spaceStage'].forEach(function (k) {
      if (!isNum(base[k])) base[k] = 0;
    });
    if (base.alive === undefined) base.alive = true;
    if (!base.government) base.government = 'chiefdom';
    return base;
  }
  function migrateCity(c) {
    var defaults = {
      pop: 1, food: 0, productionQueue: [], productionProgress: 0,
      buildings: [], districts: {}, workedTiles: [], territory: [],
      hp: 200, maxHp: 200, walls: 0, isCapital: false, loyalty: 100,
      amenities: 0, housing: 2, religionPressure: {},
      majorityReligion: null, tradeRoutes: [], governor: null,
      projects: [], borderProgress: 0, wonders: []
    };
    keysOf(defaults).forEach(function (k) {
      if (c[k] === undefined) c[k] = deepClone(defaults[k]);
    });
    if (c.originalOwner === undefined) c.originalOwner = c.owner;
    if (c.foundedTurn === undefined) c.foundedTurn = 1;
    return c;
  }
  function migrateUnit(u) {
    var defaults = {
      hp: 100, moves: 2, maxMoves: 2, xp: 0, level: 1, promotions: [],
      fortified: false, embarked: false, charges: 0, religionId: null,
      spreadCharges: 0, sleeping: false, alert: false, path: []
    };
    keysOf(defaults).forEach(function (k) {
      if (u[k] === undefined) u[k] = deepClone(defaults[k]);
    });
    if (!u.name) {
      var def = civ.unitDef(u.type);
      u.name = def ? def.name : u.type;
    }
    return u;
  }
  civ.deserialize = function (str) {
    if (typeof str !== 'string' || !str.trim()) {
      throw new Error('讀檔失敗：存檔內容為空');
    }
    var data;
    try {
      data = JSON.parse(str);
    } catch (e) {
      throw new Error('讀檔失敗：存檔不是有效的 JSON');
    }
    if (!data || typeof data !== 'object') {
      throw new Error('讀檔失敗：存檔格式不正確');
    }
    if (!data.map || !Array.isArray(data.map.tiles) || !data.map.tiles.length) {
      throw new Error('讀檔失敗：存檔缺少地圖資料');
    }
    if (!Array.isArray(data.players) || !data.players.length) {
      throw new Error('讀檔失敗：存檔缺少玩家資料');
    }
    var version = intOr(data.version, 0);
    if (version > 1) {
      throw new Error('讀檔失敗：存檔版本 ' + version + ' 高於目前支援版本 1');
    }
    var game = data;
    game.version = 1;
    game.seed = (game.seed === undefined ? 1 : game.seed);
    game.rngState = isNum(game.rngState) ? game.rngState : hashSeed(game.seed);
    game.turn = Math.max(1, intOr(game.turn, 1));
    game.settings = civ.normalizeSettings(objOr(game.settings));
    game.settings.w = game.map.w;
    game.settings.h = game.map.h;
    game.year = isNum(game.year)
      ? game.year : civ.yearForTurn(game.turn, game.settings.speed);
    game.eraIndex = clamp(intOr(game.eraIndex, 0), 0, 8);
    /* 地圖正規化（補齊 tile 欄位） */
    var normalized = normalizeMap(game.map, game.settings);
    if (!normalized) throw new Error('讀檔失敗：地圖資料損毀');
    game.map = { w: normalized.w, h: normalized.h, tiles: normalized.tiles };
    game.players = game.players.map(migratePlayer);
    game.cities = arrOr(game.cities).map(migrateCity);
    game.units = arrOr(game.units).map(migrateUnit)
      .filter(function (u) { return u.hp > 0; });
    game.religions = arrOr(game.religions);
    game.deals = arrOr(game.deals);
    game.log = arrOr(game.log);
    game.history = arrOr(game.history);
    game.visibility = objOr(game.visibility);
    game.greatPeople = objOr(game.greatPeople);
    if (!Array.isArray(game.greatPeople.claimed)) game.greatPeople.claimed = [];
    if (!game.greatPeople.points) game.greatPeople.points = {};
    game.wondersBuilt = objOr(game.wondersBuilt);
    if (game.winner === undefined) game.winner = null;
    if (game.victoryType === undefined) game.victoryType = null;
    game.nextIds = objOr(game.nextIds);
    /* nextIds 必須大於現有最大 id，避免碰撞 */
    var maxCity = 0, maxUnit = 0;
    game.cities.forEach(function (c) { maxCity = Math.max(maxCity, c.id || 0); });
    game.units.forEach(function (u) { maxUnit = Math.max(maxUnit, u.id || 0); });
    game.nextIds.city = Math.max(intOr(game.nextIds.city, 1), maxCity + 1);
    game.nextIds.unit = Math.max(intOr(game.nextIds.unit, 1), maxUnit + 1);
    game.nextIds.religion = Math.max(1, intOr(game.nextIds.religion, 1));
    game.nextIds.deal = Math.max(1, intOr(game.nextIds.deal, 1));
    game.startedAt = isNum(game.startedAt) ? game.startedAt : nowMs();
    game.eventsFired = objOr(game.eventsFired);
    /* 城市領土/中心格一致性修復 */
    game.cities.forEach(function (city) { normalizeCityShape(game, city); });
    if (!keysOf(game.visibility).length) civ.refreshAllVisibility(game);
    civ.recomputeScores(game);
    civ.log(game, 'system',
      '已載入存檔：第 ' + game.turn + ' 回合（' + civ.formatYear(game.year) + '）。',
      null);
    return game;
  };
  civ.autosaveName = function (game) {
    var human = civ.humanPlayer(game);
    var civName = human ? human.name : '文明';
    return 'autosave-' + civName + '-turn' + pad2(intOr(game && game.turn, 1)) +
      '-' + (game ? game.seed : 0) + '.civsave';
  };
  civ.saveFileName = function (game, label) {
    var human = civ.humanPlayer(game);
    var base = label || (human ? human.name : '文明');
    return base + '-第' + intOr(game && game.turn, 1) + '回合.civsave';
  };
  civ.saveToFs = function (game, path) {
    if (!KOS.fs || typeof KOS.fs.write !== 'function') {
      throw new Error('KOS.fs 不可用，無法存檔至檔案系統');
    }
    var target = path || ('/home/user/' + civ.autosaveName(game));
    var dir = target.slice(0, target.lastIndexOf('/'));
    if (dir && typeof KOS.fs.mkdir === 'function') {
      try { KOS.fs.mkdir(dir, true); } catch (e) { /* 已存在 */ }
    }
    KOS.fs.write(target, civ.serialize(game));
    game.lastAutosaveTurn = game.turn;
    return target;
  };
  civ.loadFromFs = function (path) {
    if (!KOS.fs || typeof KOS.fs.read !== 'function') {
      throw new Error('KOS.fs 不可用，無法自檔案系統讀檔');
    }
    if (!path) throw new Error('讀檔失敗：未指定路徑');
    var content = KOS.fs.read(path);
    return civ.deserialize(content);
  };
  civ.maybeAutosave = function (game, everyTurns) {
    var interval = clamp(intOr(everyTurns, 10), 1, 100);
    if (!game || game.turn % interval !== 0) return null;
    if (game.lastAutosaveTurn === game.turn) return null;
    try {
      return civ.saveToFs(game);
    } catch (e) {
      return null;
    }
  };

  /* ================= 摘要報告 ================= */

  civ.exportSummary = function (game) {
    if (!game) return '（無遊戲資料）';
    var lines = [];
    var human = civ.humanPlayer(game);
    lines.push('=== WhiskyBoss 文明 — 遊戲摘要（示意模擬） ===');
    lines.push('回合：第 ' + game.turn + ' 回合（' + civ.formatYear(game.year) +
      '，' + civ.eraName(game.eraIndex) + '）');
    lines.push('地圖：' + civ.mapSizeDef(game.settings.mapSize).name + ' ' +
      game.map.w + '×' + game.map.h + '，類型 ' + game.settings.mapType +
      '，種子 ' + game.seed);
    lines.push('難度：' + civ.difficultyOf(game).name +
      '，速度：' + civ.SPEEDS[game.settings.speed].name +
      '，回合上限：' + game.settings.turnLimit);
    if (game.winner !== null && game.winner !== undefined) {
      lines.push('結果：' + civ.playerName(game, game.winner) + ' 達成' +
        civ.VICTORY_NAMES[game.victoryType] + '。');
    } else {
      lines.push('結果：進行中（剩餘 ' + civ.turnsRemaining(game) + ' 回合）');
    }
    lines.push('');
    lines.push('--- 文明排名（依分數） ---');
    civ.scoreStandings(game).forEach(function (entry, i) {
      var player = civ.getPlayer(game, entry.pid);
      var yields = civ.playerYields(game, entry.pid);
      lines.push((i + 1) + '. ' + entry.name + '（' + entry.leaderName + '）' +
        (entry.alive ? '' : '［已淘汰］') +
        ' 分數 ' + entry.score +
        '｜城市 ' + entry.cities +
        '｜人口 ' + sum(civ.citiesOf(game, entry.pid), function (c) { return c.pop; }) +
        '｜科技 ' + keysOf(objOr(player.techs)).filter(function (id) {
          return player.techs[id];
        }).length +
        '｜科學/回合 ' + yields.science +
        '｜文化/回合 ' + yields.culture +
        '｜金幣 ' + Math.round(player.gold) +
        '｜軍力（示意）' + civ.militaryPower(game, entry.pid));
    });
    lines.push('');
    lines.push('--- 勝利進度 ---');
    var progress = coreVictoryProgress(game);
    civ.majorPlayers(game).forEach(function (player) {
      var prog = progress[player.id] || {};
      var parts = civ.VICTORY_TYPES.map(function (type) {
        return civ.VICTORY_NAMES[type] + ' ' + Math.round((prog[type] || 0) * 100) + '%';
      });
      lines.push(player.name + '：' + parts.join('、'));
    });
    if (human) {
      lines.push('');
      lines.push('--- 你的城市（' + human.name + '） ---');
      var myCities = civ.citiesOf(game, human.id);
      if (!myCities.length) lines.push('（尚無城市）');
      myCities.forEach(function (city) {
        var y = cityYieldsSafe(game, city);
        lines.push('・' + city.name + (city.isCapital ? '（首都）' : '') +
          ' 人口 ' + city.pop + '，食物 ' + y.food + '，生產 ' + y.production +
          '，金幣 ' + y.gold + '，住房 ' + city.housing +
          '，宜居度 ' + city.amenities +
          '，生產中：' + (city.productionQueue && city.productionQueue.length
            ? civ.productionItemName(city.productionQueue[0]) : '無'));
      });
      lines.push('');
      lines.push('--- 顧問建議 ---');
      civ.advisorTips(game, human.id).slice(0, 5).forEach(function (tip) {
        lines.push('・[' + tip.title + '] ' + tip.text);
      });
    }
    lines.push('');
    lines.push('--- 近期大事 ---');
    civ.recentLog(game, 12).forEach(function (entry) {
      lines.push('第 ' + entry.turn + ' 回合：' + entry.text);
    });
    lines.push('');
    lines.push('註：本摘要所有數值皆為遊戲示意，非真實統計。' +
      '涉及酒類資源時，未滿十八歲禁止飲酒。');
    return lines.join('\n');
  };

  /* ================= 雜項 API ================= */

  civ.gameStats = function (game) {
    if (!game) return null;
    return {
      turn: game.turn, year: game.year, era: civ.eraName(game.eraIndex),
      players: arrOr(game.players).length,
      majorsAlive: civ.aliveMajors(game).length,
      cityStatesAlive: civ.cityStatePlayers(game).filter(function (p) {
        return p.alive;
      }).length,
      cities: arrOr(game.cities).length,
      units: arrOr(game.units).length,
      religions: arrOr(game.religions).length,
      wondersBuilt: keysOf(objOr(game.wondersBuilt)).length,
      landTiles: game.map.tiles.filter(function (t) {
        return civ.isLandTile(t);
      }).length,
      waterTiles: game.map.tiles.filter(function (t) {
        return civ.isWaterTerrain(t.terrain);
      }).length,
      winner: game.winner, victoryType: game.victoryType
    };
  };
  civ.validateGame = function (game) {
    var problems = [];
    if (!game) return { ok: false, problems: ['game 為空'] };
    if (!game.map || !Array.isArray(game.map.tiles)) problems.push('缺少地圖');
    else if (game.map.tiles.length !== game.map.w * game.map.h) {
      problems.push('地圖格數與尺寸不符');
    }
    if (!Array.isArray(game.players) || !game.players.length) {
      problems.push('缺少玩家');
    }
    arrOr(game.cities).forEach(function (city) {
      if (!civ.getPlayer(game, city.owner)) {
        problems.push('城市' + city.name + '的擁有者不存在');
      }
      if (!civ.tileAt(game, city.q, city.r)) {
        problems.push('城市' + city.name + '座標超出地圖');
      }
    });
    arrOr(game.units).forEach(function (unit) {
      if (!civ.getPlayer(game, unit.owner)) {
        problems.push('單位 ' + unit.id + ' 的擁有者不存在');
      }
      if (!civ.tileAt(game, unit.q, unit.r)) {
        problems.push('單位 ' + unit.id + ' 座標超出地圖');
      }
    });
    var ids = {};
    arrOr(game.units).forEach(function (unit) {
      if (ids[unit.id]) problems.push('單位 id 重複：' + unit.id);
      ids[unit.id] = true;
    });
    return { ok: problems.length === 0, problems: problems };
  };
  civ.describeTile = function (game, q, r) {
    var tile = civ.tileAt(game, q, r);
    if (!tile) return '地圖之外';
    var parts = [];
    parts.push(civ.TERRAIN_NAMES[tile.terrain] || tile.terrain);
    if (tile.hills) parts.push('丘陵');
    if (tile.feature) parts.push(civ.FEATURE_NAMES[tile.feature] || tile.feature);
    if (tile.river) parts.push('河流');
    if (tile.resource) {
      var def = civ.resourceDef(tile.resource);
      parts.push('資源：' + (def ? def.name : tile.resource));
    }
    if (tile.wonder) parts.push('自然奇觀：' + tile.wonder);
    if (tile.improvement) parts.push('改良：' + tile.improvement +
      (tile.pillaged ? '（已劫掠）' : ''));
    if (tile.district) {
      var ddef = civ.districtDef(tile.district);
      parts.push('區域：' + (ddef ? ddef.name : tile.district));
    }
    if (tile.owner !== null && tile.owner !== undefined) {
      parts.push('領土：' + civ.playerName(game, tile.owner));
    }
    var y = civ.tileYields(tile);
    var yieldText = civ.YIELD_KEYS.filter(function (k) { return y[k] > 0; })
      .map(function (k) { return civ.YIELD_NAMES[k] + ' ' + y[k]; })
      .join('、');
    if (yieldText) parts.push('產出：' + yieldText);
    parts.push('魅力 ' + tile.appeal);
    return parts.join('，');
  };
  civ.describeUnit = function (game, unit) {
    if (!unit) return '無單位';
    var def = civ.unitDef(unit.type) || {};
    return (def.name || unit.type) + '（' + civ.playerName(game, unit.owner) +
      '，生命 ' + Math.round(unit.hp) + '，移動 ' + unit.moves + '/' +
      unit.maxMoves + '，等級 ' + unit.level + '）';
  };
  civ.describeCity = function (game, city) {
    if (!city) return '無城市';
    var y = cityYieldsSafe(game, city);
    return city.name + '（' + civ.playerName(game, city.owner) +
      (city.isCapital ? '，首都' : '') + '，人口 ' + city.pop +
      '，食物 ' + y.food + '，生產 ' + y.production +
      '，金幣 ' + y.gold + '，科學 ' + y.science +
      '，文化 ' + y.culture + '，信仰 ' + y.faith + '）';
  };
  civ.coreVersion = '1.0.0';
})();
