// WhiskyBoss Everything — RPG 隊伍/夥伴/成就/存檔系統 (site #1002)
// 夥伴招募、隊伍編成與陣型、經驗分配、好感度與禮物、成就、
// 設定與難度、新手教學、存檔序列化/校驗/遷移/槽位、周目繼承、稱號與排行榜。
// 純邏輯模組:可在 Node vm 中以 KOS stub 載入,不依賴 DOM。
// 兄弟模組 (rpg-core 的 createCharacter/derivedStats 等) 一律在呼叫時解析並加 guard,
// 載入順序不拘;缺席時本模組自備相容的角色形狀與經驗曲線。
// 持久化只經 KOS.storage (若存在),且全程 try/catch;serialize/deserialize 為純函式。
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
  function num(v, dflt) { return isNum(v) ? v : (isNum(dflt) ? dflt : 0); }
  function str(v, dflt) { return isStr(v) ? v : (dflt || ''); }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function bool(v, dflt) { return typeof v === 'boolean' ? v : !!dflt; }
  function hasOwn(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
  function keys(o) { return isObj(o) ? Object.keys(o) : []; }
  function round1(v) { return Math.round(v * 10) / 10; }
  function round2(v) { return Math.round(v * 100) / 100; }
  function deepClone(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(deepClone);
    var out = {};
    for (var k in v) if (hasOwn(v, k)) out[k] = deepClone(v[k]);
    return out;
  }
  // 深合併:source 蓋過 target,但物件遞迴合併、陣列整體取代;不改動輸入
  function deepMerge(target, source) {
    var out = isObj(target) ? deepClone(target) : {};
    if (!isObj(source)) return out;
    keys(source).forEach(function (k) {
      var sv = source[k];
      if (isObj(sv) && isObj(out[k])) out[k] = deepMerge(out[k], sv);
      else out[k] = deepClone(sv);
    });
    return out;
  }
  function sum(list, fn) {
    var t = 0;
    for (var i = 0; i < list.length; i++) t += fn(list[i], i) || 0;
    return t;
  }
  function unique(list) {
    var seen = {}, out = [];
    arr(list).forEach(function (v) {
      var k = String(v);
      if (!seen[k]) { seen[k] = 1; out.push(v); }
    });
    return out;
  }
  function formatNumber(n) {
    n = Math.round(num(n, 0));
    var neg = n < 0;
    var s = String(Math.abs(n));
    var out = '';
    while (s.length > 3) { out = ',' + s.slice(-3) + out; s = s.slice(0, -3); }
    return (neg ? '-' : '') + s + out;
  }
  function formatPlayTime(sec) {
    sec = Math.max(0, Math.floor(num(sec, 0)));
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    if (h > 0) return h + ' 小時 ' + m + ' 分';
    if (m > 0) return m + ' 分 ' + s + ' 秒';
    return s + ' 秒';
  }
  function formatClock(sec) {
    sec = Math.max(0, Math.floor(num(sec, 0)));
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return pad(h) + ':' + pad(m) + ':' + pad(s);
  }
  function isoOrNull(v) {
    if (isNum(v) && v > 0) {
      try { return new Date(v).toISOString(); } catch (e) { return null; }
    }
    if (isStr(v)) {
      var t = Date.parse(v);
      if (isFinite(t)) return new Date(t).toISOString();
    }
    return null;
  }
  function dateLabel(iso) {
    var t = isStr(iso) ? Date.parse(iso) : NaN;
    if (!isFinite(t)) return '未知時間';
    var d = new Date(t);
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '/' + pad(d.getMonth() + 1) + '/' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  // ============================================================
  // RNG:優先 RPG.makeRng,否則自備 mulberry32;輸入正規化同兄弟模組慣例
  // ============================================================
  var fallbackSeed = 135792468;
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
    if (isNum(rng)) {
      if (typeof RPG.makeRng === 'function') {
        try {
          var made = RPG.makeRng(rng);
          if (typeof made === 'function') return resolveRng(made);
          if (made && typeof made.next === 'function') return resolveRng(made);
        } catch (e) { /* 落回自備 rng */ }
      }
      return ownRng(rng);
    }
    if (rng && typeof rng.next === 'function') {
      return resolveRng(function () { return rng.next(); });
    }
    if (rng && typeof rng.random === 'function') {
      return resolveRng(function () { return rng.random(); });
    }
    return Math.random;
  }
  function pick(list, rng) {
    if (!list || !list.length) return null;
    return list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
  }
  function shuffle(list, rng) {
    var a = arr(list).slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  // ============================================================
  // 校驗和:FNV-1a + djb2 雙雜湊,輸出 16 位 hex;純函式、跨平台穩定
  // (只防意外損毀與隨手竄改,不是密碼學簽章,存檔 UI 應如此標示)
  // ============================================================
  function hashString(s) {
    s = String(s == null ? '' : s);
    var fnv = 0x811c9dc5;
    var djb = 5381;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      // 逐 byte 處理 UTF-16 碼元的低/高位元組,讓中文內容也充分混合
      fnv ^= (c & 0xff);
      fnv = Math.imul(fnv, 0x01000193);
      fnv ^= ((c >> 8) & 0xff);
      fnv = Math.imul(fnv, 0x01000193);
      djb = ((djb << 5) + djb + c) | 0;
      djb = Math.imul(djb ^ (djb >>> 13), 0x5bd1e995);
    }
    function hex(n) {
      var h = (n >>> 0).toString(16);
      while (h.length < 8) h = '0' + h;
      return h;
    }
    return hex(fnv) + hex(djb);
  }
  RPG.hashString = hashString;

  // 安全 JSON 化:剔除函式/undefined、斷開循環參照、NaN/Infinity 轉 0
  function safeCloneForJson(value, seen) {
    if (value === null) return null;
    var t = typeof value;
    if (t === 'number') return isFinite(value) ? value : 0;
    if (t === 'string' || t === 'boolean') return value;
    if (t !== 'object') return undefined; // function/symbol/undefined/bigint
    seen = seen || [];
    if (seen.indexOf(value) >= 0) return null; // 循環參照以 null 取代
    seen.push(value);
    var out;
    if (Array.isArray(value)) {
      out = value.map(function (v) {
        var c = safeCloneForJson(v, seen);
        return c === undefined ? null : c;
      });
    } else if (value instanceof Date) {
      out = value.toISOString();
    } else {
      out = {};
      keys(value).forEach(function (k) {
        var c = safeCloneForJson(value[k], seen);
        if (c !== undefined) out[k] = c;
      });
    }
    seen.pop();
    return out;
  }

  // ============================================================
  // 職業 / 區域 / 角色定位的顯示名稱 (兄弟模組若有定義,呼叫時優先採用)
  // ============================================================
  var CLASS_NAMES = {
    warrior: '戰士', paladin: '聖騎士', mage: '法師', cleric: '牧師',
    ranger: '遊俠', rogue: '盜賊', warlock: '術士', druid: '德魯伊',
    bard: '吟遊詩人', monk: '武僧', necromancer: '死靈法師',
    shaman: '薩滿', knight: '騎士', alchemist: '鍊金術士',
    gunslinger: '槍手', summoner: '召喚師'
  };
  var CLASS_ICONS = {
    warrior: '⚔️', paladin: '🛡️', mage: '🔮', cleric: '✨', ranger: '🏹',
    rogue: '🗡️', warlock: '🌑', druid: '🌿', bard: '🎵', monk: '👊',
    necromancer: '💀', shaman: '🪶', knight: '🐴', alchemist: '⚗️',
    gunslinger: '🔫', summoner: '🌀'
  };
  var ZONE_NAMES = {
    kavalan_town: '噶瑪蘭鎮', whispering_forest: '低語森林',
    ember_mines: '餘燼礦坑', frostpeak: '霜峰高地', sunken_ruins: '沉沒遺跡',
    misty_swamp: '迷霧沼澤', golden_fields: '金穗平原', obsidian_desert: '黑曜沙漠',
    sky_isles: '天空群島', abyss_gate: '深淵之門', harbor_city: '港都瀾城',
    ancient_library: '古代圖書館', dragon_valley: '龍眠谷', crystal_caverns: '水晶洞窟',
    storm_coast: '風暴海岸', shadow_market: '影子市集'
  };
  var ROLE_NAMES = { tank: '坦克', healer: '治療', dps: '輸出', support: '輔助' };
  var ROLE_ICONS = { tank: '🛡️', healer: '💚', dps: '⚔️', support: '🎵' };
  var ROLE_DESCS = {
    tank: '站在最前線吸收傷害,保護隊友不被集火。',
    healer: '回復隊友生命、驅散異常,是隊伍的續航核心。',
    dps: '專注造成傷害,盡快結束戰鬥。',
    support: '增益隊友、削弱敵人,放大整個隊伍的戰力。'
  };
  function siblingName(table, id) {
    // 兄弟模組可能提供 RPG.CLASSES / RPG.ZONES (物件或陣列),形狀容忍
    var ext = RPG[table];
    if (isObj(ext) && isObj(ext[id]) && isStr(ext[id].name)) return ext[id].name;
    if (Array.isArray(ext)) {
      for (var i = 0; i < ext.length; i++) {
        if (ext[i] && ext[i].id === id && isStr(ext[i].name)) return ext[i].name;
      }
    }
    return null;
  }
  RPG.className = function (classId) {
    return siblingName('CLASSES', classId) || CLASS_NAMES[classId] || str(classId, '冒險者');
  };
  RPG.classIcon = function (classId) { return CLASS_ICONS[classId] || '🧭'; };
  RPG.zoneName = function (zoneId) {
    return siblingName('ZONES', zoneId) || ZONE_NAMES[zoneId] || str(zoneId, '未知區域');
  };
  RPG.roleName = function (role) { return ROLE_NAMES[role] || str(role, '隊員'); };
  RPG.ROLE_NAMES = deepClone(ROLE_NAMES);
  RPG.ROLE_ICONS = deepClone(ROLE_ICONS);
  RPG.ROLE_DESCS = deepClone(ROLE_DESCS);
  RPG.CLASS_NAMES = deepClone(CLASS_NAMES);
  RPG.ZONE_NAMES = deepClone(ZONE_NAMES);

  // ============================================================
  // 夥伴資料庫 (12 名):招募區域/任務、定位、技能、台詞、喜好禮物
  // giftLikes / giftDislikes 的 itemId 對應 rpg-items 的物品 id;
  // 物品不存在時送禮仍以 GIFT_VALUES 的保底價值計算,不會出錯。
  // ============================================================
  var COMPANIONS = {
    bram: {
      id: 'bram', name: '布蘭姆', icon: '🛡️', classId: 'paladin', role: 'tank',
      desc: '退役的王城衛隊長,盾牌上刻著每一位沒能救下的同袍名字。話不多,但只要他站著,隊伍就不會倒。',
      personality: '沉穩寡言、重承諾、對甜食毫無抵抗力',
      recruitZone: 'kavalan_town', recruitQuest: 'quest_oath_of_the_gate',
      baseLevel: 3,
      statBias: { str: 4, vit: 7, wis: 2, dex: -1, int: -2, luk: 0 },
      skills: ['shield_wall', 'taunt', 'holy_strike', 'guardian_oath'],
      dialogueLines: {
        join: '我的盾,從今天起為你們而舉。走吧,別讓我失望。',
        levelUp: '嗯。盾又沉了一分——是責任的重量。',
        lowHp: '還……站得住。你們先退,我墊後。',
        victory: '清點傷員。勝利之後,先照顧活著的人。',
        idle: [
          '城門的風,和當年一樣冷。',
          '這面盾跟了我二十年。它比我更懂堅持。',
          '若有蜂蜜蛋糕……咳,沒什麼,繼續趕路。',
          '隊長,你的站位不錯。繼續保持。'
        ]
      },
      romanceable: false,
      giftLikes: ['honey_cake', 'polished_shield_oil', 'oath_medallion', 'warm_milk'],
      giftDislikes: ['shadow_essence', 'rotten_fish']
    },
    lyra: {
      id: 'lyra', name: '萊拉', icon: '✨', classId: 'cleric', role: 'healer',
      desc: '在低語森林的神殿長大的年輕牧師,相信每一道傷口都值得被溫柔對待,包括敵人的。',
      personality: '溫柔堅定、愛花草、說謊時耳朵會紅',
      recruitZone: 'whispering_forest', recruitQuest: 'quest_wounded_stag',
      baseLevel: 2,
      statBias: { wis: 7, int: 3, vit: 2, luk: 2, str: -3, dex: 0 },
      skills: ['heal', 'group_heal', 'cleanse', 'blessing_of_dawn'],
      dialogueLines: {
        join: '女神說,今天會遇見值得同行的人。原來是你呀。',
        levelUp: '光更亮了一點……我會好好使用這份力量的。',
        lowHp: '沒關係的,先治療大家……我還可以的。',
        victory: '謝謝女神,也謝謝你們都平安。',
        idle: [
          '這朵花叫晨星草,搗碎了可以止血喔。',
          '你有沒有聞到?森林在下雨前會先嘆氣。',
          '累了就說喔,逞強是傷口惡化的第一步。',
          '我昨晚夢見大家一起野餐,希望成真。'
        ]
      },
      romanceable: true,
      giftLikes: ['morning_star_flower', 'herbal_tea', 'silver_bell', 'pressed_flower_book'],
      giftDislikes: ['bone_charm', 'poison_vial']
    },
    kaze: {
      id: 'kaze', name: '疾風', icon: '🏹', classId: 'ranger', role: 'dps',
      desc: '來自風暴海岸的獵手,箭比話快。欠了港都地下錢莊一大筆錢,加入隊伍一半是為了躲債。',
      personality: '嘴賤心軟、嗜酒、怕欠人情',
      recruitZone: 'storm_coast', recruitQuest: 'quest_debt_of_the_hunter',
      baseLevel: 4,
      statBias: { dex: 8, luk: 3, str: 1, vit: 0, int: -1, wis: -1 },
      skills: ['piercing_shot', 'multi_shot', 'trap_arrow', 'eagle_eye'],
      dialogueLines: {
        join: '先說好,分贓要公平。……開玩笑的,走啦隊長。',
        levelUp: '手感又回來了。下一箭,百步穿楊。',
        lowHp: '嘖,大意了……別管我,先解決那傢伙!',
        victory: '看到沒?這就叫專業。酒錢你出。',
        idle: [
          '海風的味道……嗯,適合喝一杯。',
          '未滿十八歲禁止飲酒,你們小鬼別學我。',
          '我欠的債?早就……還在還啦,別問。',
          '那隻鳥在跟蹤我們三天了,是我養的,別怕。'
        ]
      },
      romanceable: true,
      giftLikes: ['aged_whisky', 'arrow_fletching_kit', 'dried_seaweed', 'lucky_coin'],
      giftDislikes: ['debt_notice', 'herbal_tea']
    },
    mira: {
      id: 'mira', name: '米拉', icon: '🔮', classId: 'mage', role: 'dps',
      desc: '古代圖書館最年輕的館員,能背出三千本禁書的目錄,卻記不住自己的午餐放在哪。',
      personality: '好奇心爆棚、毒舌、熬夜成性',
      recruitZone: 'ancient_library', recruitQuest: 'quest_the_forbidden_index',
      baseLevel: 5,
      statBias: { int: 9, wis: 2, luk: 1, dex: 0, vit: -2, str: -4 },
      skills: ['fireball', 'frost_nova', 'arcane_missiles', 'meteor'],
      dialogueLines: {
        join: '跟著你能看到更多沒寫進書裡的東西。成交。',
        levelUp: '新的公式在我腦中成形了……漂亮。',
        lowHp: '計算錯誤……這不在我的預測模型裡!',
        victory: '記錄下來:第' + '一次實戰驗證,結果完美。',
        idle: [
          '你知道嗎?這座遺跡的磚,每塊都刻著情詩。',
          '別碰那個符文。除非你想變成青蛙,隨你。',
          '咖啡。現在。立刻。這是學術需求。',
          '我不是在發呆,我在腦內推演十七種未來。'
        ]
      },
      romanceable: true,
      giftLikes: ['ancient_tome', 'strong_coffee', 'crystal_lens', 'star_chart'],
      giftDislikes: ['burned_book', 'loud_bell']
    },
    thorne: {
      id: 'thorne', name: '荊棘', icon: '🗡️', classId: 'rogue', role: 'dps',
      desc: '影子市集的傳奇竊賊,真名無人知曉。只偷「偷來的東西」,自稱有職業道德。',
      personality: '神秘、幽默、對鎖有強迫症',
      recruitZone: 'shadow_market', recruitQuest: 'quest_thief_of_thieves',
      baseLevel: 6,
      statBias: { dex: 7, luk: 5, int: 2, str: 0, vit: -1, wis: -2 },
      skills: ['backstab', 'smoke_bomb', 'shadow_step', 'poison_blade'],
      dialogueLines: {
        join: '你沒抓我,還請我入隊?有趣。我喜歡有趣的人。',
        levelUp: '手法又精進了。鎖匠們要失眠了。',
        lowHp: '呵……這刀,記下了。',
        victory: '戰利品清單我已經列好了,別擔心。',
        idle: [
          '那個商人的錢袋,繩結打得真業餘。',
          '放心,我不偷隊友。這是底線,也是投資。',
          '影子是最誠實的東西,它從不說謊。',
          '你剛才的表情,我能賣個好價錢。開玩笑的。'
        ]
      },
      romanceable: true,
      giftLikes: ['master_lockpick', 'black_silk_gloves', 'rare_gem', 'shadow_essence'],
      giftDislikes: ['oath_medallion', 'loud_bell']
    },
    elowen: {
      id: 'elowen', name: '艾洛雯', icon: '🌿', classId: 'druid', role: 'support',
      desc: '迷霧沼澤的守護者,能與樹木交談。加入隊伍是因為「森林夢見了你們的旅途」。',
      personality: '超然、慢條斯理、偶爾語出驚人',
      recruitZone: 'misty_swamp', recruitQuest: 'quest_dream_of_the_forest',
      baseLevel: 5,
      statBias: { wis: 6, int: 3, vit: 3, luk: 2, dex: 0, str: -2 },
      skills: ['entangling_roots', 'natures_blessing', 'summon_wolf', 'regrowth'],
      dialogueLines: {
        join: '樹根說,跟著你們,能走到夢的盡頭。',
        levelUp: '年輪又多了一圈。謝謝你們。',
        lowHp: '大地……借我一點力氣……',
        victory: '萬物各歸其位。這樣就好。',
        idle: [
          '這棵樹在抱怨你踩到它的腳趾。',
          '雨要來了。不是預測,是青蛙告訴我的。',
          '人類總是趕路。樹從不趕路,卻活得最久。',
          '你的心跳聲,和森林的節奏很合喔。'
        ]
      },
      romanceable: false,
      giftLikes: ['morning_star_flower', 'ancient_seed', 'rain_stone', 'herbal_tea'],
      giftDislikes: ['burned_book', 'iron_axe']
    },
    garruk: {
      id: 'garruk', name: '嘎魯克', icon: '🪓', classId: 'warrior', role: 'tank',
      desc: '餘燼礦坑的獸人礦工工頭,力氣大得能徒手掰彎鐵軌。夢想是開一家自己的麵包店。',
      personality: '豪爽、護短、烘焙高手',
      recruitZone: 'ember_mines', recruitQuest: 'quest_collapsed_shaft',
      baseLevel: 4,
      statBias: { str: 8, vit: 6, dex: -2, int: -3, wis: 0, luk: 1 },
      skills: ['cleave', 'battle_cry', 'earth_shatter', 'unyielding'],
      dialogueLines: {
        join: '你救了礦坑的兄弟,嘎魯克的斧頭就是你的斧頭!',
        levelUp: '肌肉在唱歌!今晚加菜,我烤麵包!',
        lowHp: '哈哈!這點傷,還沒礦坑塌方痛!',
        victory: '贏啦!走,吃麵包慶祝!我請客!',
        idle: [
          '麵團要醒發,跟打架一樣,急不得。',
          '誰敢欺負我們隊的治療?先過我這關!',
          '礦坑的兄弟寫信來了,說麵包店選好址了!',
          '隊長,你太瘦了。吃,這是命令。'
        ]
      },
      romanceable: false,
      giftLikes: ['sourdough_loaf', 'iron_axe', 'spiced_meat', 'baking_flour'],
      giftDislikes: ['herbal_tea', 'pressed_flower_book']
    },
    seraphine: {
      id: 'seraphine', name: '瑟拉菲娜', icon: '🎵', classId: 'bard', role: 'support',
      desc: '港都瀾城最受歡迎的吟遊詩人,她的歌能讓水手哭、讓海盜跳舞、讓稅務官打折。',
      personality: '魅力四射、八卦、藏著一段傷心往事',
      recruitZone: 'harbor_city', recruitQuest: 'quest_song_of_the_tide',
      baseLevel: 3,
      statBias: { luk: 6, dex: 4, wis: 3, int: 2, str: -2, vit: 0 },
      skills: ['inspiring_song', 'lullaby', 'discord', 'grand_finale'],
      dialogueLines: {
        join: '你們的故事值得一首歌。而我,最愛現場取材。',
        levelUp: '新的旋律!這段副歌會傳唱百年!',
        lowHp: '咳……歌聲不能停……大家還需要我……',
        victory: '完美的結尾!觀眾——我是說隊友——都哭了!',
        idle: [
          '聽說隔壁鎮的鎮長,假髮是借來的喔。',
          '這段旅程,我已經寫到第三章了。',
          '你的睡相,我也寫進歌裡了。不客氣。',
          '海的另一邊……沒什麼,唱首歌吧。'
        ]
      },
      romanceable: true,
      giftLikes: ['rare_gem', 'silk_ribbon', 'aged_whisky', 'love_letter'],
      giftDislikes: ['rotten_fish', 'debt_notice']
    },
    fenwick: {
      id: 'fenwick', name: '芬威克', icon: '⚗️', classId: 'alchemist', role: 'support',
      desc: '金穗平原的流浪鍊金術士,背包裡永遠有爆炸的風險與解藥,順序不保證。',
      personality: '樂觀、健忘、實驗狂',
      recruitZone: 'golden_fields', recruitQuest: 'quest_exploding_harvest',
      baseLevel: 4,
      statBias: { int: 6, luk: 4, dex: 3, wis: 1, vit: 0, str: -3 },
      skills: ['acid_flask', 'healing_mist', 'transmutation', 'volatile_mix'],
      dialogueLines: {
        join: '隊伍裡有我,成功率提升百分之……我算算,總之提升!',
        levelUp: '配方最佳化完成!這次應該不會爆炸。大概。',
        lowHp: '啊,這瓶是解藥還是……喝了就知道!',
        victory: '實驗成功!數據寶貴,傷員……啊抱歉,來治療。',
        idle: [
          '這個蘑菇能吃嗎?只有一個方法知道。',
          '我的眉毛?上次實驗的紀念品。',
          '金子?點石成金早就過時了,現在流行點石成蛋糕。',
          '聞到沒?這是進步的味道。或者硫磺。'
        ]
      },
      romanceable: false,
      giftLikes: ['crystal_lens', 'rare_mushroom', 'volatile_powder', 'strong_coffee'],
      giftDislikes: ['warm_milk', 'oath_medallion']
    },
    yuki: {
      id: 'yuki', name: '雪乃', icon: '❄️', classId: 'monk', role: 'dps',
      desc: '霜峰高地修道院的武僧,拳法如雪崩般安靜而致命。下山是為了尋找失蹤的師兄。',
      personality: '冷靜、禮貌、甜點控',
      recruitZone: 'frostpeak', recruitQuest: 'quest_missing_brother',
      baseLevel: 7,
      statBias: { dex: 6, str: 4, wis: 4, vit: 2, int: 0, luk: 0 },
      skills: ['flurry_of_blows', 'stunning_palm', 'meditation', 'avalanche_fist'],
      dialogueLines: {
        join: '師父說,緣分到了。請多指教,隊長。',
        levelUp: '心如止水,拳如落雪。又進了一步。',
        lowHp: '呼吸……調整呼吸……還不能倒下。',
        victory: '承讓了。願敗者安息。',
        idle: [
          '山上的雪,比這裡的安靜許多。',
          '這家店的麻糬……咳,修行的一部分。',
          '師兄的線索,又多了一條。謝謝你們。',
          '打坐時,能聽見自己的心跳。很吵,但很真實。'
        ]
      },
      romanceable: true,
      giftLikes: ['mochi', 'honey_cake', 'prayer_beads', 'warm_milk'],
      giftDislikes: ['aged_whisky', 'spiced_meat']
    },
    morvain: {
      id: 'morvain', name: '莫維恩', icon: '💀', classId: 'necromancer', role: 'dps',
      desc: '沉沒遺跡中醒來的古代死靈法師,記憶缺了一大塊。說話文雅,骷髏僕從卻很會吐槽。',
      personality: '文雅、憂鬱、冷笑話大師',
      recruitZone: 'sunken_ruins', recruitQuest: 'quest_the_sleeping_tomb',
      baseLevel: 8,
      statBias: { int: 8, wis: 4, luk: 2, vit: 1, dex: -1, str: -4 },
      skills: ['raise_skeleton', 'life_drain', 'bone_spear', 'army_of_dead'],
      dialogueLines: {
        join: '沉睡三百年,醒來便遇見你們。命運,真幽默。',
        levelUp: '記憶的碎片,又回來了一片。',
        lowHp: '死亡……對我而言只是舊識。別擔心。',
        victory: '塵歸塵。諸位,辛苦了。',
        idle: [
          '我的骷髏說你今天氣色不錯。它很少夸人。',
          '三百年前的流行語,現在還能用嗎?「酷」。',
          '我想起了一首歌的旋律,卻想不起唱歌的人。',
          '別怕我的僕從,它生前是個好廚師。'
        ]
      },
      romanceable: false,
      giftLikes: ['ancient_tome', 'bone_charm', 'star_chart', 'pressed_flower_book'],
      giftDislikes: ['silver_bell', 'morning_star_flower']
    },
    pip: {
      id: 'pip', name: '皮普', icon: '🔫', classId: 'gunslinger', role: 'support',
      desc: '天空群島的少年機械師兼槍手,自製的左輪會唱歌。夢想是造一艘能飛到月亮的船。',
      personality: '熱血、話多、機械天才',
      recruitZone: 'sky_isles', recruitQuest: 'quest_broken_airship',
      baseLevel: 5,
      statBias: { dex: 6, int: 4, luk: 4, str: 0, vit: 0, wis: -2 },
      skills: ['rapid_fire', 'deploy_turret', 'smoke_screen', 'overcharge'],
      dialogueLines: {
        join: '哇!真正的冒險隊伍!我的槍已經等不及了!',
        levelUp: '改裝完成!火力提升,帥氣度也提升!',
        lowHp: '系統警告……啊不對,是我受傷了……',
        victory: '看到沒看到沒!我的炮塔超強的對吧!',
        idle: [
          '這顆螺絲是飛船的心臟……大概吧。',
          '月亮上一定有寶藏,我跟你賭五枚金幣。',
          '我的槍會唱歌喔,要聽嗎?要嗎要嗎?',
          '隊長隊長,下一個城鎮有零件店嗎?'
        ]
      },
      romanceable: false,
      giftLikes: ['gear_part', 'volatile_powder', 'lucky_coin', 'sourdough_loaf'],
      giftDislikes: ['ancient_tome', 'herbal_tea']
    }
  };
  RPG.COMPANIONS = deepClone(COMPANIONS);
  RPG.companionIds = function () { return keys(COMPANIONS); };
  RPG.companionDef = function (companionId) {
    var def = COMPANIONS[companionId];
    return def ? deepClone(def) : null;
  };
  RPG.companionsByRole = function (role) {
    return keys(COMPANIONS)
      .filter(function (id) { return COMPANIONS[id].role === role; })
      .map(function (id) { return deepClone(COMPANIONS[id]); });
  };
  RPG.companionsInZone = function (zoneId) {
    return keys(COMPANIONS)
      .filter(function (id) { return COMPANIONS[id].recruitZone === zoneId; })
      .map(function (id) { return deepClone(COMPANIONS[id]); });
  };

  // ============================================================
  // 角色基礎數值 (兄弟模組缺席時的保底;有 createCharacter 時以其為準)
  // ============================================================
  var PRIMARY_STATS = ['str', 'dex', 'int', 'vit', 'wis', 'luk'];
  var STAT_NAMES = {
    str: '力量', dex: '敏捷', int: '智力', vit: '體力', wis: '智慧', luk: '幸運'
  };
  RPG.PRIMARY_STATS = PRIMARY_STATS.slice();
  RPG.STAT_NAMES = deepClone(STAT_NAMES);
  // 每職業:1 級基礎屬性、每級成長、生命/魔力基底與成長
  var CLASS_BASE = {
    warrior:     { stats: { str: 14, dex: 9,  int: 5,  vit: 13, wis: 7,  luk: 8 },
                   growth: { str: 2.2, dex: 1.0, int: 0.4, vit: 2.0, wis: 0.6, luk: 0.8 },
                   hp: 120, hpGrowth: 16, mp: 30, mpGrowth: 3 },
    paladin:     { stats: { str: 13, dex: 8,  int: 7,  vit: 14, wis: 11, luk: 8 },
                   growth: { str: 1.9, dex: 0.8, int: 0.7, vit: 2.2, wis: 1.3, luk: 0.8 },
                   hp: 130, hpGrowth: 17, mp: 55, mpGrowth: 6 },
    knight:      { stats: { str: 13, dex: 9,  int: 6,  vit: 14, wis: 9,  luk: 8 },
                   growth: { str: 2.0, dex: 0.9, int: 0.5, vit: 2.2, wis: 0.9, luk: 0.8 },
                   hp: 132, hpGrowth: 17, mp: 40, mpGrowth: 4 },
    mage:        { stats: { str: 5,  dex: 9,  int: 16, vit: 8,  wis: 11, luk: 9 },
                   growth: { str: 0.4, dex: 0.9, int: 2.6, vit: 1.0, wis: 1.4, luk: 0.9 },
                   hp: 78, hpGrowth: 9, mp: 110, mpGrowth: 13 },
    cleric:      { stats: { str: 8,  dex: 8,  int: 11, vit: 11, wis: 15, luk: 9 },
                   growth: { str: 0.8, dex: 0.8, int: 1.4, vit: 1.5, wis: 2.4, luk: 0.9 },
                   hp: 98, hpGrowth: 12, mp: 100, mpGrowth: 12 },
    ranger:      { stats: { str: 10, dex: 15, int: 8,  vit: 10, wis: 10, luk: 10 },
                   growth: { str: 1.2, dex: 2.4, int: 0.8, vit: 1.3, wis: 1.1, luk: 1.1 },
                   hp: 100, hpGrowth: 12, mp: 60, mpGrowth: 7 },
    rogue:       { stats: { str: 10, dex: 16, int: 9,  vit: 9,  wis: 8,  luk: 12 },
                   growth: { str: 1.2, dex: 2.5, int: 0.9, vit: 1.1, wis: 0.8, luk: 1.4 },
                   hp: 92, hpGrowth: 11, mp: 55, mpGrowth: 6 },
    warlock:     { stats: { str: 6,  dex: 9,  int: 15, vit: 10, wis: 10, luk: 9 },
                   growth: { str: 0.5, dex: 0.9, int: 2.4, vit: 1.3, wis: 1.2, luk: 1.0 },
                   hp: 88, hpGrowth: 11, mp: 105, mpGrowth: 12 },
    druid:       { stats: { str: 8,  dex: 10, int: 11, vit: 12, wis: 14, luk: 10 },
                   growth: { str: 0.8, dex: 1.0, int: 1.4, vit: 1.6, wis: 2.2, luk: 1.0 },
                   hp: 104, hpGrowth: 13, mp: 95, mpGrowth: 11 },
    bard:        { stats: { str: 8,  dex: 12, int: 10, vit: 10, wis: 11, luk: 14 },
                   growth: { str: 0.8, dex: 1.6, int: 1.2, vit: 1.3, wis: 1.4, luk: 1.8 },
                   hp: 96, hpGrowth: 12, mp: 80, mpGrowth: 9 },
    monk:        { stats: { str: 12, dex: 14, int: 8,  vit: 12, wis: 12, luk: 9 },
                   growth: { str: 1.7, dex: 2.1, int: 0.8, vit: 1.7, wis: 1.5, luk: 0.9 },
                   hp: 112, hpGrowth: 14, mp: 65, mpGrowth: 7 },
    necromancer: { stats: { str: 5,  dex: 8,  int: 16, vit: 10, wis: 12, luk: 8 },
                   growth: { str: 0.4, dex: 0.8, int: 2.5, vit: 1.3, wis: 1.5, luk: 0.8 },
                   hp: 90, hpGrowth: 11, mp: 115, mpGrowth: 13 },
    shaman:      { stats: { str: 10, dex: 9,  int: 11, vit: 12, wis: 13, luk: 9 },
                   growth: { str: 1.2, dex: 0.9, int: 1.5, vit: 1.6, wis: 1.9, luk: 0.9 },
                   hp: 106, hpGrowth: 13, mp: 90, mpGrowth: 10 },
    alchemist:   { stats: { str: 7,  dex: 12, int: 14, vit: 10, wis: 10, luk: 11 },
                   growth: { str: 0.7, dex: 1.5, int: 2.1, vit: 1.3, wis: 1.2, luk: 1.3 },
                   hp: 94, hpGrowth: 12, mp: 85, mpGrowth: 10 },
    gunslinger:  { stats: { str: 9,  dex: 15, int: 10, vit: 10, wis: 8,  luk: 12 },
                   growth: { str: 1.0, dex: 2.3, int: 1.1, vit: 1.3, wis: 0.8, luk: 1.4 },
                   hp: 98, hpGrowth: 12, mp: 60, mpGrowth: 7 },
    summoner:    { stats: { str: 6,  dex: 9,  int: 14, vit: 10, wis: 13, luk: 10 },
                   growth: { str: 0.5, dex: 0.9, int: 2.2, vit: 1.3, wis: 1.8, luk: 1.1 },
                   hp: 92, hpGrowth: 12, mp: 110, mpGrowth: 13 }
  };
  var DEFAULT_CLASS_BASE = {
    stats: { str: 10, dex: 10, int: 10, vit: 10, wis: 10, luk: 10 },
    growth: { str: 1.4, dex: 1.4, int: 1.4, vit: 1.4, wis: 1.4, luk: 1.0 },
    hp: 100, hpGrowth: 13, mp: 60, mpGrowth: 7
  };
  RPG.CLASS_BASE = deepClone(CLASS_BASE);
  RPG.MAX_LEVEL = 60;

  // 經驗曲線:升到下一級所需經驗 (兄弟模組有 xpForLevel 時優先)
  function xpForLevel(level) {
    level = clampInt(level, 1, RPG.MAX_LEVEL);
    if (typeof RPG.xpForLevel === 'function' && RPG.xpForLevel !== xpForLevel) {
      try {
        var v = RPG.xpForLevel(level);
        if (isNum(v) && v > 0) return Math.round(v);
      } catch (e) { /* 落回內建曲線 */ }
    }
    // 溫和指數曲線:1 級 100,之後約每級 +18% 並加線性項
    return Math.round(100 * Math.pow(1.18, level - 1) + 40 * (level - 1));
  }
  // 注意:不可把 xpForLevel 指派回 RPG.xpForLevel 又在函式內呼叫自己造成遞迴;
  // 上面的自我比對 guard 已處理 (RPG.xpForLevel === xpForLevel 時跳過兄弟路徑)。
  RPG.xpForLevel = xpForLevel;
  RPG.totalXpToLevel = function (level) {
    var total = 0;
    for (var l = 1; l < clampInt(level, 1, RPG.MAX_LEVEL); l++) total += xpForLevel(l);
    return total;
  };
  RPG.levelFromTotalXp = function (totalXp) {
    var remain = Math.max(0, num(totalXp, 0));
    var level = 1;
    while (level < RPG.MAX_LEVEL && remain >= xpForLevel(level)) {
      remain -= xpForLevel(level);
      level++;
    }
    return { level: level, xp: Math.floor(remain), xpNext: xpForLevel(level) };
  };

  function emptyTrackers() {
    return {
      kills: 0, bossKills: 0, eliteKills: 0, deaths: 0, revives: 0,
      damageDealt: 0, damageTaken: 0, healingDone: 0, crits: 0, dodges: 0,
      questsCompleted: 0, questsFailed: 0, dungeonsCleared: 0,
      itemsCrafted: 0, itemsLooted: 0, goldEarned: 0, goldSpent: 0,
      zonesVisited: 0, secretsFound: 0, chestsOpened: 0,
      giftsGiven: 0, companionsRecruited: 0, battlesWon: 0, battlesFled: 0,
      potionsUsed: 0, skillsUsed: 0, distanceTraveled: 0, playTimeSec: 0,
      highestHit: 0, longestWinStreak: 0, currentWinStreak: 0,
      flags: {}
    };
  }
  RPG.emptyTrackers = emptyTrackers;
  // 把任意 trackers 物件補齊成完整形狀 (存檔回填、成就判定共用)
  function normalizeTrackers(trackers) {
    var base = emptyTrackers();
    if (!isObj(trackers)) return base;
    keys(base).forEach(function (k) {
      if (k === 'flags') {
        base.flags = isObj(trackers.flags) ? deepClone(trackers.flags) : {};
      } else if (isNum(trackers[k])) {
        base[k] = Math.max(0, trackers[k]);
      }
    });
    // 保留未知計數器 (其他模組可能自訂),成就 condition.type 可直接引用
    keys(trackers).forEach(function (k) {
      if (!hasOwn(base, k) && (isNum(trackers[k]) || typeof trackers[k] === 'boolean')) {
        base[k] = trackers[k];
      }
    });
    return base;
  }
  RPG.normalizeTrackers = normalizeTrackers;

  // 依職業+等級+偏置算出屬性與生命/魔力上限 (保底公式)
  function statsForClassLevel(classId, level, statBias, rng) {
    var base = CLASS_BASE[classId] || DEFAULT_CLASS_BASE;
    level = clampInt(level, 1, RPG.MAX_LEVEL);
    var stats = {};
    PRIMARY_STATS.forEach(function (k) {
      var v = base.stats[k] + base.growth[k] * (level - 1);
      if (isObj(statBias) && isNum(statBias[k])) v += statBias[k];
      if (rng) v += Math.floor(rng() * 3) - 1; // ±1 個體差異
      stats[k] = Math.max(1, Math.round(v));
    });
    var maxHp = Math.round(base.hp + base.hpGrowth * (level - 1) + stats.vit * 4);
    var maxMp = Math.round(base.mp + base.mpGrowth * (level - 1) + stats.wis * 2 + stats.int);
    return { stats: stats, maxHp: maxHp, maxMp: maxMp };
  }
  RPG.statsForClassLevel = function (classId, level, statBias) {
    return statsForClassLevel(classId, level, statBias, null);
  };

  // 保底衍生屬性:戰鬥模組若有 derivedStats 會覆寫/補強這裡的結果
  function fallbackDerived(char) {
    var s = isObj(char.stats) ? char.stats : {};
    var level = clampInt(char.level, 1, RPG.MAX_LEVEL);
    return {
      attack: Math.round(6 + num(s.str) * 1.6 + level * 1.2),
      magicAttack: Math.round(6 + num(s.int) * 1.7 + level * 1.2),
      defense: Math.round(3 + num(s.vit) * 0.9 + level * 0.6),
      magicDefense: Math.round(3 + num(s.wis) * 0.9 + level * 0.6),
      critChance: round2(clamp(0.05 + num(s.luk) * 0.002 + num(s.dex) * 0.001, 0, 0.75)),
      critDamage: round2(1.5 + num(s.luk) * 0.004),
      dodge: round2(clamp(num(s.dex) * 0.0025, 0, 0.5)),
      accuracy: round2(clamp(0.85 + num(s.dex) * 0.003, 0.5, 0.99)),
      speed: Math.round(90 + num(s.dex) * 1.5),
      healingPower: Math.round(num(s.wis) * 1.8 + level),
      maxHp: num(char.maxHp, 100),
      maxMp: num(char.maxMp, 50)
    };
  }
  // 刷新角色衍生屬性:優先兄弟模組 derivedStats,失敗或缺席用保底公式;
  // 同步 maxHp/maxMp 並把 hp/mp 夾在合法範圍。
  function refreshDerived(char) {
    if (!isObj(char)) return char;
    var derived = null;
    if (typeof RPG.derivedStats === 'function') {
      try {
        var d = RPG.derivedStats(char);
        if (isObj(d)) derived = d;
      } catch (e) { derived = null; }
    }
    if (!derived) derived = fallbackDerived(char);
    else {
      // 兄弟結果可能缺欄位,用保底補齊,戰鬥讀取時不需逐欄 guard
      var fb = fallbackDerived(char);
      keys(fb).forEach(function (k) {
        if (!isNum(derived[k])) derived[k] = fb[k];
      });
    }
    char.derived = derived;
    if (isNum(derived.maxHp) && derived.maxHp > 0) char.maxHp = Math.round(derived.maxHp);
    if (isNum(derived.maxMp) && derived.maxMp >= 0) char.maxMp = Math.round(derived.maxMp);
    if (!isNum(char.hp)) char.hp = char.maxHp;
    if (!isNum(char.mp)) char.mp = char.maxMp;
    char.hp = clamp(Math.round(char.hp), 0, Math.max(1, num(char.maxHp, 1)));
    char.mp = clamp(Math.round(char.mp), 0, Math.max(0, num(char.maxMp, 0)));
    char.alive = char.hp > 0;
    return char;
  }
  RPG.refreshDerived = refreshDerived;

  var charUidCounter = 0;
  function makeCharUid(prefix, rng) {
    charUidCounter = (charUidCounter + 1) % 1000000007;
    var rand = Math.floor((rng ? rng() : Math.random()) * 0xffffffff).toString(36);
    return prefix + '_' + Date.now().toString(36) + '_' +
      charUidCounter.toString(36) + '_' + rand;
  }

  // 保底角色形狀:與戰鬥模組預期的 char 相容欄位一次給齊
  function buildFallbackChar(opts) {
    opts = isObj(opts) ? opts : {};
    var level = clampInt(opts.level, 1, RPG.MAX_LEVEL);
    var computed = statsForClassLevel(opts.classId, level, opts.statBias, opts.rng || null);
    var char = {
      id: opts.id || makeCharUid('char', opts.rng),
      name: str(opts.name, '冒險者'),
      icon: str(opts.icon, '🧭'),
      classId: str(opts.classId, 'warrior'),
      level: level,
      xp: 0,
      xpNext: xpForLevel(level),
      stats: computed.stats,
      baseStats: deepClone(computed.stats),
      maxHp: computed.maxHp,
      hp: computed.maxHp,
      maxMp: computed.maxMp,
      mp: computed.maxMp,
      alive: true,
      gold: 0,
      skills: arr(opts.skills).slice(),
      skillCooldowns: {},
      statusEffects: [],
      buffs: [],
      equipment: {
        weapon: null, offhand: null, head: null, chest: null, legs: null,
        feet: null, hands: null, amulet: null, ring1: null, ring2: null
      },
      inventory: [],
      trackers: emptyTrackers(),
      titles: [],
      activeTitle: null,
      zone: str(opts.zone, 'kavalan_town'),
      position: { x: 0, y: 0 },
      isCompanion: false,
      isPlayer: false
    };
    return refreshDerived(char);
  }
  RPG.buildFallbackChar = function (opts) { return buildFallbackChar(opts); };

  // 嘗試用兄弟模組 createCharacter 建立角色;簽名未知,依序嘗試常見形狀。
  // 任一嘗試回傳物件即採用,之後由呼叫端覆寫 name/class/skills/stats。
  function trySiblingCreateCharacter(def, level, rng) {
    if (typeof RPG.createCharacter !== 'function') return null;
    var attempts = [
      function () {
        return RPG.createCharacter({
          name: def.name, classId: def.classId, level: level,
          icon: def.icon, rng: rng, isCompanion: true
        });
      },
      function () { return RPG.createCharacter(def.name, def.classId, level); },
      function () { return RPG.createCharacter(def.classId, level); },
      function () { return RPG.createCharacter({ classId: def.classId, level: level }); }
    ];
    for (var i = 0; i < attempts.length; i++) {
      try {
        var made = attempts[i]();
        if (isObj(made)) return made;
      } catch (e) { /* 試下一種簽名 */ }
    }
    return null;
  }

  // 夥伴 AI 行為參數:依定位決定戰鬥中的預設決策傾向 (戰鬥模組可讀取)
  var ROLE_AI = {
    tank: {
      aggression: 0.55, protectAllies: true, tauntPriority: 0.9,
      healThreshold: 0.35, retreatThreshold: 0.12, targetPreference: 'strongest',
      skillUseRate: 0.6, positionRow: 'front'
    },
    healer: {
      aggression: 0.2, protectAllies: true, tauntPriority: 0,
      healThreshold: 0.65, retreatThreshold: 0.3, targetPreference: 'weakest',
      skillUseRate: 0.85, positionRow: 'back'
    },
    dps: {
      aggression: 0.9, protectAllies: false, tauntPriority: 0.1,
      healThreshold: 0.3, retreatThreshold: 0.18, targetPreference: 'weakest',
      skillUseRate: 0.8, positionRow: 'front'
    },
    support: {
      aggression: 0.4, protectAllies: true, tauntPriority: 0.2,
      healThreshold: 0.5, retreatThreshold: 0.25, targetPreference: 'debuffed',
      skillUseRate: 0.9, positionRow: 'back'
    }
  };
  RPG.ROLE_AI = deepClone(ROLE_AI);

  // ============================================================
  // 建立夥伴角色
  // ============================================================
  RPG.createCompanion = function (companionId, opts) {
    var def = COMPANIONS[companionId];
    if (!def) return null;
    opts = isObj(opts) ? opts : {};
    var rng = resolveRng(opts.rng);
    var level = clampInt(isNum(opts.level) ? opts.level : def.baseLevel, 1, RPG.MAX_LEVEL);

    var char = trySiblingCreateCharacter(def, level, rng);
    if (!char) {
      char = buildFallbackChar({
        name: def.name, icon: def.icon, classId: def.classId, level: level,
        statBias: def.statBias, skills: def.skills, zone: def.recruitZone, rng: rng
      });
    } else {
      // 兄弟建立的角色:覆寫身分與技能,屬性套用夥伴偏置後重算衍生值
      char.name = def.name;
      char.icon = def.icon;
      char.classId = def.classId;
      char.level = level;
      if (!isObj(char.stats)) char.stats = {};
      var computed = statsForClassLevel(def.classId, level, def.statBias, null);
      PRIMARY_STATS.forEach(function (k) {
        if (!isNum(char.stats[k])) char.stats[k] = computed.stats[k];
        else if (isNum(def.statBias[k])) {
          char.stats[k] = Math.max(1, Math.round(char.stats[k] + def.statBias[k]));
        }
      });
      if (!isNum(char.maxHp) || char.maxHp <= 0) char.maxHp = computed.maxHp;
      if (!isNum(char.maxMp) || char.maxMp < 0) char.maxMp = computed.maxMp;
      if (!isNum(char.hp)) char.hp = char.maxHp;
      if (!isNum(char.mp)) char.mp = char.maxMp;
      if (!isNum(char.xp)) char.xp = 0;
      char.xpNext = xpForLevel(level);
      if (!isObj(char.trackers)) char.trackers = emptyTrackers();
      if (!Array.isArray(char.inventory)) char.inventory = [];
      if (!isObj(char.equipment)) char.equipment = {};
      if (!Array.isArray(char.statusEffects)) char.statusEffects = [];
      if (!isObj(char.skillCooldowns)) char.skillCooldowns = {};
      if (!isStr(char.id)) char.id = makeCharUid('comp', rng);
      refreshDerived(char);
      // 滿血滿魔入隊 (除非呼叫端指定保留比例)
      if (!opts.keepHpRatio) { char.hp = char.maxHp; char.mp = char.maxMp; char.alive = true; }
    }

    char.skills = def.skills.slice();
    char.companionId = def.id;
    char.role = def.role;
    char.isCompanion = true;
    char.isPlayer = false;
    char.personality = def.personality;
    char.desc = def.desc;
    char.romanceable = def.romanceable;
    char.affinity = clampInt(opts.affinity, 0, 1000);
    char.loyalty = clampInt(isNum(opts.loyalty) ? opts.loyalty : 50, 0, 100);
    char.giftsReceived = 0;
    char.lastGiftDay = -1;
    char.giftsToday = 0;
    char.joinedAtLevel = level;
    char.aiProfile = deepClone(ROLE_AI[def.role] || ROLE_AI.dps);
    char.dialogueLines = deepClone(def.dialogueLines);
    return char;
  };

  // 招募資格檢查:區域、任務完成、隊伍名額、是否已在隊中、等級門檻
  // context: {zone, completedQuests:[ids]|{id:true}, party, playerLevel, flags}
  RPG.canRecruit = function (companionId, context) {
    var def = COMPANIONS[companionId];
    if (!def) return { ok: false, reason: 'unknown-companion', message: '查無此夥伴。' };
    context = isObj(context) ? context : {};
    if (isStr(context.zone) && context.zone !== def.recruitZone) {
      return {
        ok: false, reason: 'wrong-zone',
        message: def.name + ' 目前在「' + RPG.zoneName(def.recruitZone) + '」,不在此地。'
      };
    }
    var done = context.completedQuests;
    var questDone = false;
    if (Array.isArray(done)) questDone = done.indexOf(def.recruitQuest) >= 0;
    else if (isObj(done)) questDone = !!done[def.recruitQuest];
    else if (isObj(context.flags)) questDone = !!context.flags[def.recruitQuest];
    if ((Array.isArray(done) || isObj(done) || isObj(context.flags)) && !questDone) {
      return {
        ok: false, reason: 'quest-incomplete', questId: def.recruitQuest,
        message: '需先完成招募任務,才能邀請 ' + def.name + ' 入隊。'
      };
    }
    if (isObj(context.party)) {
      var members = partyMembers(context.party);
      for (var i = 0; i < members.length; i++) {
        if (members[i] && members[i].companionId === companionId) {
          return { ok: false, reason: 'already-in-party', message: def.name + ' 已在隊伍中。' };
        }
      }
      if (members.length >= RPG.PARTY_MAX) {
        return { ok: false, reason: 'party-full', message: '隊伍已滿 (上限 ' + RPG.PARTY_MAX + ' 人)。' };
      }
    }
    if (isNum(context.playerLevel) && context.playerLevel + 5 < def.baseLevel) {
      return {
        ok: false, reason: 'level-too-low',
        message: def.name + ' 認為你還太弱 (建議等級 ' + Math.max(1, def.baseLevel - 5) + ' 以上)。'
      };
    }
    return { ok: true, reason: 'ok', message: def.name + ' 願意加入隊伍!' };
  };

  // 取一句夥伴台詞:situation = join|levelUp|lowHp|victory|idle
  RPG.companionDialogue = function (companion, situation, rng) {
    if (!isObj(companion)) return '';
    var def = COMPANIONS[companion.companionId];
    var lines = isObj(companion.dialogueLines) ? companion.dialogueLines
      : (def ? def.dialogueLines : null);
    if (!lines) return '';
    var r = resolveRng(rng);
    if (situation === 'idle') return pick(arr(lines.idle), r) || '';
    if (isStr(lines[situation])) return lines[situation];
    return pick(arr(lines.idle), r) || '';
  };
  // 依當前狀態自動挑台詞情境 (低血優先,其次勝利/閒聊)
  RPG.companionContextLine = function (companion, context, rng) {
    if (!isObj(companion)) return '';
    context = isObj(context) ? context : {};
    var hpRatio = isNum(companion.maxHp) && companion.maxHp > 0
      ? num(companion.hp) / companion.maxHp : 1;
    if (hpRatio <= 0) return '……';
    if (hpRatio < 0.3) return RPG.companionDialogue(companion, 'lowHp', rng);
    if (context.justWon) return RPG.companionDialogue(companion, 'victory', rng);
    if (context.justLeveled) return RPG.companionDialogue(companion, 'levelUp', rng);
    if (context.justJoined) return RPG.companionDialogue(companion, 'join', rng);
    return RPG.companionDialogue(companion, 'idle', rng);
  };

  // ============================================================
  // 隊伍編成與陣型
  // ============================================================
  RPG.PARTY_MAX = 4;
  var FORMATIONS = {
    balanced: {
      id: 'balanced', name: '均衡陣型', icon: '⚖️',
      desc: '攻守兼備,無明顯弱點。新手與未知敵人時的穩妥選擇。',
      buffs: { attackMult: 1.0, defenseMult: 1.0, healingMult: 1.0, critBonus: 0, dodgeBonus: 0 },
      threat: { tank: 1.6, dps: 1.0, support: 0.8, healer: 0.7, leader: 1.0 }
    },
    offensive: {
      id: 'offensive', name: '強攻陣型', icon: '🔥',
      desc: '全員壓上,攻擊與爆擊提升,但防禦下降。速戰速決時使用。',
      buffs: { attackMult: 1.15, defenseMult: 0.9, healingMult: 0.95, critBonus: 0.05, dodgeBonus: 0 },
      threat: { tank: 1.2, dps: 1.3, support: 0.9, healer: 0.8, leader: 1.2 }
    },
    defensive: {
      id: 'defensive', name: '堅守陣型', icon: '🏰',
      desc: '收縮防線,防禦與治療提升,攻擊略降。面對強敵或拖延戰時使用。',
      buffs: { attackMult: 0.92, defenseMult: 1.18, healingMult: 1.12, critBonus: 0, dodgeBonus: 0.03 },
      threat: { tank: 2.0, dps: 0.8, support: 0.6, healer: 0.5, leader: 0.9 }
    },
    protect_healer: {
      id: 'protect_healer', name: '護衛治療', icon: '💚',
      desc: '坦克與輸出環繞治療者,敵人極難集火後排,治療量提升。',
      buffs: { attackMult: 0.97, defenseMult: 1.05, healingMult: 1.15, critBonus: 0, dodgeBonus: 0.02 },
      threat: { tank: 2.2, dps: 1.0, support: 0.7, healer: 0.25, leader: 1.0 }
    }
  };
  RPG.FORMATIONS = deepClone(FORMATIONS);
  RPG.formationDef = function (formationId) {
    var def = FORMATIONS[formationId];
    return def ? deepClone(def) : deepClone(FORMATIONS.balanced);
  };
  RPG.isValidFormation = function (formationId) { return hasOwn(FORMATIONS, formationId); };

  // 隊伍全員 (含隊長) 的統一存取:容忍 party 缺欄位/成員含 null
  function partyMembers(party) {
    if (!isObj(party)) return [];
    var out = [];
    if (isObj(party.leader)) out.push(party.leader);
    arr(party.members).forEach(function (m) { if (isObj(m)) out.push(m); });
    return out;
  }
  RPG.partyMembers = partyMembers;
  function partyCompanions(party) {
    return partyMembers(party).filter(function (m) { return m.isCompanion || isStr(m.companionId); });
  }
  RPG.partyCompanions = partyCompanions;
  function findMember(party, idOrCompanionId) {
    var members = partyMembers(party);
    for (var i = 0; i < members.length; i++) {
      if (members[i].id === idOrCompanionId || members[i].companionId === idOrCompanionId) {
        return members[i];
      }
    }
    return null;
  }
  RPG.findPartyMember = findMember;

  RPG.createParty = function (leaderChar, opts) {
    opts = isObj(opts) ? opts : {};
    var leader = isObj(leaderChar) ? leaderChar : buildFallbackChar({ name: '冒險者', level: 1 });
    leader.isPlayer = true;
    if (!isStr(leader.role)) leader.role = 'dps';
    var party = {
      leader: leader,
      members: [],
      formation: RPG.isValidFormation(opts.formation) ? opts.formation : 'balanced',
      sharedGold: opts.sharedGold !== false,
      gold: isNum(opts.gold) ? Math.max(0, Math.round(opts.gold)) : num(leader.gold, 0),
      createdAt: new Date().toISOString(),
      battlesTogether: 0,
      totalXpEarned: 0,
      totalGoldEarned: 0
    };
    return party;
  };

  // 加入夥伴:上限含隊長共 4 人;重複 companionId 拒絕;回傳 {ok,reason,message}
  RPG.addToParty = function (party, companion) {
    if (!isObj(party)) return { ok: false, reason: 'no-party', message: '隊伍不存在。' };
    if (!isObj(companion)) return { ok: false, reason: 'no-companion', message: '夥伴不存在。' };
    if (!Array.isArray(party.members)) party.members = [];
    var members = partyMembers(party);
    if (members.length >= RPG.PARTY_MAX) {
      return { ok: false, reason: 'party-full', message: '隊伍已滿 (上限 ' + RPG.PARTY_MAX + ' 人)。' };
    }
    for (var i = 0; i < members.length; i++) {
      if (members[i] === companion) {
        return { ok: false, reason: 'already-in-party', message: companion.name + ' 已在隊伍中。' };
      }
      if (isStr(companion.companionId) && members[i].companionId === companion.companionId) {
        return { ok: false, reason: 'already-in-party', message: companion.name + ' 已在隊伍中。' };
      }
    }
    party.members.push(companion);
    if (isObj(party.leader) && isObj(party.leader.trackers)) {
      party.leader.trackers.companionsRecruited =
        num(party.leader.trackers.companionsRecruited) + 1;
    }
    return {
      ok: true, reason: 'joined',
      message: companion.name + ' 加入了隊伍!',
      line: RPG.companionDialogue(companion, 'join')
    };
  };

  // 移除夥伴 (隊長不可移除);以 companionId 或角色 id 指定
  RPG.removeFromParty = function (party, idOrCompanionId) {
    if (!isObj(party) || !Array.isArray(party.members)) {
      return { ok: false, reason: 'no-party', message: '隊伍不存在。' };
    }
    if (isObj(party.leader) &&
        (party.leader.id === idOrCompanionId || party.leader.companionId === idOrCompanionId)) {
      return { ok: false, reason: 'cannot-remove-leader', message: '隊長不能離隊。' };
    }
    for (var i = 0; i < party.members.length; i++) {
      var m = party.members[i];
      if (m && (m.id === idOrCompanionId || m.companionId === idOrCompanionId)) {
        party.members.splice(i, 1);
        return { ok: true, reason: 'removed', removed: m, message: m.name + ' 離開了隊伍。' };
      }
    }
    return { ok: false, reason: 'not-found', message: '隊伍中查無此人。' };
  };

  // 調整站位順序 (members 陣列順序即站位);index 夾在合法範圍
  RPG.moveInParty = function (party, idOrCompanionId, newIndex) {
    if (!isObj(party) || !Array.isArray(party.members)) return { ok: false, reason: 'no-party' };
    var from = -1;
    for (var i = 0; i < party.members.length; i++) {
      var m = party.members[i];
      if (m && (m.id === idOrCompanionId || m.companionId === idOrCompanionId)) { from = i; break; }
    }
    if (from < 0) return { ok: false, reason: 'not-found' };
    var to = clampInt(newIndex, 0, party.members.length - 1);
    var moved = party.members.splice(from, 1)[0];
    party.members.splice(to, 0, moved);
    return { ok: true, reason: 'moved', from: from, to: to };
  };

  RPG.setFormation = function (party, formationId) {
    if (!isObj(party)) return { ok: false, reason: 'no-party', message: '隊伍不存在。' };
    if (!RPG.isValidFormation(formationId)) {
      return { ok: false, reason: 'unknown-formation', message: '未知陣型:' + String(formationId) };
    }
    var prev = party.formation;
    party.formation = formationId;
    return {
      ok: true, reason: 'changed', previous: prev, formation: formationId,
      message: '陣型切換為「' + FORMATIONS[formationId].name + '」。'
    };
  };
  // 陣型對單一成員的實際加成 (含定位威脅值,供敵人選目標)
  RPG.formationBuffFor = function (party, member) {
    var def = FORMATIONS[isObj(party) ? party.formation : 'balanced'] || FORMATIONS.balanced;
    var role = isObj(member) ? str(member.role, 'dps') : 'dps';
    var isLeader = isObj(party) && party.leader === member;
    var threat = def.threat[role];
    if (isLeader && isNum(def.threat.leader)) threat = Math.max(num(threat, 1), def.threat.leader);
    return {
      attackMult: def.buffs.attackMult,
      defenseMult: def.buffs.defenseMult,
      healingMult: def.buffs.healingMult,
      critBonus: def.buffs.critBonus,
      dodgeBonus: def.buffs.dodgeBonus,
      threat: isNum(threat) ? threat : 1,
      formation: def.id
    };
  };
  // 敵人選目標權重:存活成員依陣型威脅值加權,低血治療者略升權重 (敵人 AI 偏好)
  RPG.enemyTargetWeights = function (party) {
    return partyMembers(party)
      .filter(function (m) { return num(m.hp) > 0; })
      .map(function (m) {
        var w = RPG.formationBuffFor(party, m).threat;
        var hpRatio = isNum(m.maxHp) && m.maxHp > 0 ? num(m.hp) / m.maxHp : 1;
        if (m.role === 'healer' && hpRatio < 0.5) w *= 1.25;
        if (hpRatio < 0.25) w *= 1.15; // 敵人偏好收割殘血
        return { member: m, id: m.id, name: m.name, role: m.role, weight: round2(w) };
      });
  };
  RPG.pickEnemyTarget = function (party, rng) {
    var weights = RPG.enemyTargetWeights(party);
    if (!weights.length) return null;
    var r = resolveRng(rng);
    var total = sum(weights, function (w) { return w.weight; });
    var roll = r() * total;
    for (var i = 0; i < weights.length; i++) {
      roll -= weights[i].weight;
      if (roll < 0) return weights[i].member;
    }
    return weights[weights.length - 1].member;
  };

  RPG.partyAlive = function (party) {
    return partyMembers(party).some(function (m) { return num(m.hp) > 0; });
  };
  RPG.partyAliveMembers = function (party) {
    return partyMembers(party).filter(function (m) { return num(m.hp) > 0; });
  };
  RPG.partyWiped = function (party) {
    var members = partyMembers(party);
    return members.length > 0 && !RPG.partyAlive(party);
  };
  RPG.partyAverageLevel = function (party) {
    var members = partyMembers(party);
    if (!members.length) return 0;
    return round1(sum(members, function (m) { return clampInt(m.level, 1, RPG.MAX_LEVEL); }) / members.length);
  };
  RPG.partyHighestLevel = function (party) {
    var members = partyMembers(party);
    if (!members.length) return 0;
    return Math.max.apply(null, members.map(function (m) { return clampInt(m.level, 1, RPG.MAX_LEVEL); }));
  };
  RPG.partyLowestLevel = function (party) {
    var members = partyMembers(party);
    if (!members.length) return 0;
    return Math.min.apply(null, members.map(function (m) { return clampInt(m.level, 1, RPG.MAX_LEVEL); }));
  };
  RPG.partyHpRatio = function (party) {
    var members = partyMembers(party);
    var hp = sum(members, function (m) { return Math.max(0, num(m.hp)); });
    var max = sum(members, function (m) { return Math.max(0, num(m.maxHp)); });
    return max > 0 ? round2(hp / max) : 0;
  };
  RPG.partyHasRole = function (party, role) {
    return partyMembers(party).some(function (m) { return m.role === role && num(m.hp) > 0; });
  };
  RPG.partyRoleCounts = function (party) {
    var counts = { tank: 0, healer: 0, dps: 0, support: 0 };
    partyMembers(party).forEach(function (m) {
      if (hasOwn(counts, m.role)) counts[m.role]++;
    });
    return counts;
  };

  // 單一角色戰力分:等級、屬性、衍生攻防、技能數、裝備件數的加權總和
  function charPowerScore(char) {
    if (!isObj(char)) return 0;
    if (num(char.hp) <= 0) return 0;
    var level = clampInt(char.level, 1, RPG.MAX_LEVEL);
    var stats = isObj(char.stats) ? char.stats : {};
    var statSum = sum(PRIMARY_STATS, function (k) { return num(stats[k]); });
    var d = isObj(char.derived) ? char.derived : fallbackDerived(char);
    var equipCount = 0;
    if (isObj(char.equipment)) {
      keys(char.equipment).forEach(function (slot) {
        if (char.equipment[slot]) equipCount++;
      });
    }
    var score = level * 100
      + statSum * 6
      + num(d.attack) * 4
      + num(d.magicAttack) * 3
      + num(d.defense) * 3
      + num(d.magicDefense) * 2
      + num(char.maxHp) * 0.8
      + num(char.maxMp) * 0.4
      + arr(char.skills).length * 45
      + equipCount * 60
      + num(d.critChance) * 300;
    return Math.round(score);
  }
  RPG.charPowerScore = charPowerScore;
  // 隊伍戰力:全員戰力 + 定位齊全獎勵 + 陣型修正 + 好感加成
  RPG.partyPowerScore = function (party) {
    var members = partyMembers(party);
    if (!members.length) return 0;
    var base = sum(members, charPowerScore);
    var counts = RPG.partyRoleCounts(party);
    var synergy = 1;
    if (counts.tank > 0 && counts.healer > 0) synergy += 0.08;
    if (counts.dps > 0 && counts.support > 0) synergy += 0.05;
    if (counts.tank > 0 && counts.healer > 0 && counts.dps > 0 && counts.support > 0) synergy += 0.07;
    var formationMult = 1;
    var fdef = FORMATIONS[isObj(party) ? party.formation : 'balanced'];
    if (fdef) formationMult = (fdef.buffs.attackMult + fdef.buffs.defenseMult) / 2;
    var affinityBonus = sum(partyCompanions(party), function (m) {
      return Math.min(0.05, num(m.affinity) / 10000);
    });
    return Math.round(base * synergy * formationMult * (1 + affinityBonus));
  };
  // 隊伍組成建議 (zh-TW):缺坦/缺治療/等級落差/全員同定位等
  RPG.partyAdvice = function (party) {
    var members = partyMembers(party);
    var advice = [];
    if (!members.length) return ['隊伍是空的,先建立隊長角色。'];
    var counts = RPG.partyRoleCounts(party);
    if (members.length < RPG.PARTY_MAX) {
      advice.push('隊伍還有空位 (' + members.length + '/' + RPG.PARTY_MAX + '),可再招募夥伴。');
    }
    if (!counts.tank) advice.push('缺少坦克:後排容易被集火,建議招募坦克定位夥伴。');
    if (!counts.healer) advice.push('缺少治療:續航仰賴藥水,長途探索前多備補給。');
    if (!counts.dps) advice.push('缺少輸出:戰鬥會拖得很長,注意魔力與補給。');
    if (!counts.support) advice.push('沒有輔助:增益與削弱手段較少,可考慮吟遊詩人或德魯伊。');
    if (counts.tank >= 2 && !counts.dps) advice.push('雙坦無輸出:很耐打但打不動,小心被耗死。');
    var spread = RPG.partyHighestLevel(party) - RPG.partyLowestLevel(party);
    if (spread >= 5) {
      advice.push('等級落差達 ' + spread + ' 級:低等級夥伴有追趕經驗加成,可多帶其出戰。');
    }
    if (RPG.partyHpRatio(party) < 0.4) advice.push('全隊生命偏低,建議休息或治療後再前進。');
    if (!advice.length) advice.push('隊伍組成均衡,定位齊全,可以出發了!');
    return advice;
  };

  // ============================================================
  // 經驗與升級
  // ============================================================
  // 單一角色獲得經驗並處理升級:優先兄弟模組 gainXp,否則內建曲線。
  // 回傳 {gained, levelsGained, newLevel, line?}
  function gainXpInternal(char, amount) {
    amount = Math.max(0, Math.round(num(amount, 0)));
    if (!isObj(char) || amount === 0) {
      return { gained: 0, levelsGained: 0, newLevel: isObj(char) ? clampInt(char.level, 1, RPG.MAX_LEVEL) : 0 };
    }
    if (typeof RPG.gainXp === 'function') {
      try {
        var before = clampInt(char.level, 1, RPG.MAX_LEVEL);
        var res = RPG.gainXp(char, amount);
        var after = clampInt(char.level, 1, RPG.MAX_LEVEL);
        refreshDerived(char);
        return {
          gained: amount,
          levelsGained: isObj(res) && isNum(res.levelsGained) ? res.levelsGained : Math.max(0, after - before),
          newLevel: after
        };
      } catch (e) { /* 落回內建升級 */ }
    }
    char.level = clampInt(char.level, 1, RPG.MAX_LEVEL);
    char.xp = Math.max(0, num(char.xp, 0)) + amount;
    var levels = 0;
    while (char.level < RPG.MAX_LEVEL && char.xp >= xpForLevel(char.level)) {
      char.xp -= xpForLevel(char.level);
      char.level++;
      levels++;
      // 升級成長:依職業成長率補屬性,生命/魔力上限提升並回復差額
      var base = CLASS_BASE[char.classId] || DEFAULT_CLASS_BASE;
      if (!isObj(char.stats)) char.stats = {};
      PRIMARY_STATS.forEach(function (k) {
        char.stats[k] = Math.max(1, Math.round(num(char.stats[k], 10) + base.growth[k]));
      });
      var computed = statsForClassLevel(char.classId, char.level,
        char.companionId && COMPANIONS[char.companionId]
          ? COMPANIONS[char.companionId].statBias : null, null);
      var hpGain = Math.max(0, computed.maxHp - num(char.maxHp, computed.maxHp));
      var mpGain = Math.max(0, computed.maxMp - num(char.maxMp, computed.maxMp));
      char.maxHp = Math.max(num(char.maxHp, 0), computed.maxHp);
      char.maxMp = Math.max(num(char.maxMp, 0), computed.maxMp);
      char.hp = Math.min(char.maxHp, num(char.hp, 0) + hpGain + Math.round(char.maxHp * 0.25));
      char.mp = Math.min(char.maxMp, num(char.mp, 0) + mpGain + Math.round(char.maxMp * 0.25));
    }
    if (char.level >= RPG.MAX_LEVEL) char.xp = Math.min(char.xp, xpForLevel(RPG.MAX_LEVEL));
    char.xpNext = xpForLevel(char.level);
    refreshDerived(char);
    return { gained: amount, levelsGained: levels, newLevel: char.level };
  }
  RPG.gainXpInternal = gainXpInternal;

  // 分配經驗給全隊:
  // - 基礎份額 = 總量 / 存活人數 (倒下者得 25% 保底,不浪費也不鼓勵躺贏)
  // - 追趕加成:低於隊伍平均等級者,每低 1 級 +12%,上限 +60%
  // - 好感加成:夥伴好感每 200 點 +2%,上限 +10%
  // - opts.xpMult (難度倍率)、opts.onlyAlive (倒下者 0 經驗)
  // 回傳 {total, perMember:[{id,name,amount,catchUpMult,levelsGained,newLevel,line}]}
  RPG.distributeXp = function (party, amount, opts) {
    opts = isObj(opts) ? opts : {};
    var members = partyMembers(party);
    var total = Math.max(0, Math.round(num(amount, 0) * num(opts.xpMult, 1)));
    var result = { total: total, perMember: [], levelUps: [] };
    if (!members.length || total === 0) return result;
    var alive = members.filter(function (m) { return num(m.hp) > 0; });
    var divisor = Math.max(1, alive.length);
    var baseShare = total / divisor;
    var avgLevel = RPG.partyAverageLevel(party);
    members.forEach(function (m) {
      var isAlive = num(m.hp) > 0;
      var share = baseShare;
      if (!isAlive) share = opts.onlyAlive ? 0 : baseShare * 0.25;
      var levelGap = Math.max(0, avgLevel - clampInt(m.level, 1, RPG.MAX_LEVEL));
      var catchUpMult = 1 + Math.min(0.6, levelGap * 0.12);
      var affinityMult = 1 + Math.min(0.1, num(m.affinity) / 200 * 0.02);
      var finalAmount = Math.round(share * catchUpMult * affinityMult);
      var gained = gainXpInternal(m, finalAmount);
      var entry = {
        id: m.id, name: m.name, companionId: m.companionId || null,
        amount: finalAmount, baseShare: Math.round(share),
        catchUpMult: round2(catchUpMult), affinityMult: round2(affinityMult),
        alive: isAlive, levelsGained: gained.levelsGained, newLevel: gained.newLevel
      };
      if (gained.levelsGained > 0) {
        entry.line = m.isCompanion
          ? RPG.companionDialogue(m, 'levelUp')
          : m.name + ' 升到了 ' + gained.newLevel + ' 級!';
        result.levelUps.push(entry);
      }
      result.perMember.push(entry);
    });
    if (isObj(party)) party.totalXpEarned = num(party.totalXpEarned) + total;
    return result;
  };

  // 分配金幣:sharedGold 時進隊伍公庫,否則平均分給存活成員 (餘數給隊長)
  RPG.distributeGold = function (party, amount, opts) {
    opts = isObj(opts) ? opts : {};
    var total = Math.max(0, Math.round(num(amount, 0) * num(opts.goldMult, 1)));
    var result = { total: total, shared: false, perMember: [] };
    if (!isObj(party) || total === 0) return result;
    party.totalGoldEarned = num(party.totalGoldEarned) + total;
    if (party.sharedGold !== false && !opts.forceSplit) {
      party.gold = num(party.gold) + total;
      result.shared = true;
      result.partyGold = party.gold;
      return result;
    }
    var alive = RPG.partyAliveMembers(party);
    if (!alive.length) alive = partyMembers(party);
    if (!alive.length) return result;
    var each = Math.floor(total / alive.length);
    var remainder = total - each * alive.length;
    alive.forEach(function (m, i) {
      var give = each + (i === 0 ? remainder : 0);
      m.gold = num(m.gold) + give;
      result.perMember.push({ id: m.id, name: m.name, amount: give });
    });
    return result;
  };
  // 隊伍可用金幣 (公庫 + 隊長錢包的合併檢視)
  RPG.partyGold = function (party) {
    if (!isObj(party)) return 0;
    if (party.sharedGold !== false) return num(party.gold);
    return sum(partyMembers(party), function (m) { return num(m.gold); });
  };
  // 隊伍付款:公庫優先,不足時依序向成員湊;成功才扣款 (原子性)
  RPG.partySpendGold = function (party, amount) {
    amount = Math.max(0, Math.round(num(amount, 0)));
    if (!isObj(party)) return { ok: false, reason: 'no-party', message: '隊伍不存在。' };
    if (amount === 0) return { ok: true, reason: 'free', spent: 0 };
    if (RPG.partyGold(party) < amount) {
      return {
        ok: false, reason: 'insufficient-gold',
        message: '金幣不足:需要 ' + formatNumber(amount) + ',持有 ' + formatNumber(RPG.partyGold(party)) + '。'
      };
    }
    var remain = amount;
    if (party.sharedGold !== false && num(party.gold) > 0) {
      var fromPool = Math.min(num(party.gold), remain);
      party.gold -= fromPool;
      remain -= fromPool;
    }
    if (remain > 0) {
      partyMembers(party).forEach(function (m) {
        if (remain <= 0) return;
        var take = Math.min(num(m.gold), remain);
        m.gold = num(m.gold) - take;
        remain -= take;
      });
    }
    return { ok: true, reason: 'paid', spent: amount, remainingGold: RPG.partyGold(party) };
  };

  // 全隊治療/回復魔力/復活 (休息、營火、旅店共用);回傳實際回復量明細
  RPG.healParty = function (party, opts) {
    opts = isObj(opts) ? opts : {};
    var hpRatio = isNum(opts.hpRatio) ? clamp(opts.hpRatio, 0, 1) : 1;
    var mpRatio = isNum(opts.mpRatio) ? clamp(opts.mpRatio, 0, 1) : 1;
    var revive = opts.revive !== false;
    var details = [];
    partyMembers(party).forEach(function (m) {
      var wasDead = num(m.hp) <= 0;
      if (wasDead && !revive) {
        details.push({ id: m.id, name: m.name, hpRestored: 0, mpRestored: 0, revived: false });
        return;
      }
      var targetHp = Math.round(num(m.maxHp, 1) * (wasDead ? Math.max(hpRatio, 0.25) : hpRatio));
      var targetMp = Math.round(num(m.maxMp, 0) * mpRatio);
      var hpRestored = Math.max(0, targetHp - num(m.hp));
      var mpRestored = Math.max(0, targetMp - num(m.mp));
      m.hp = Math.max(num(m.hp), targetHp);
      m.mp = Math.max(num(m.mp), targetMp);
      m.alive = m.hp > 0;
      if (opts.clearStatus) m.statusEffects = [];
      details.push({
        id: m.id, name: m.name, hpRestored: hpRestored,
        mpRestored: mpRestored, revived: wasDead && m.hp > 0
      });
    });
    return { details: details, hpRatio: RPG.partyHpRatio(party) };
  };
  // 單一成員受傷/治療 (戰鬥外事件用);回傳是否倒下
  RPG.damageMember = function (member, amount) {
    if (!isObj(member)) return { ok: false, reason: 'no-member' };
    amount = Math.max(0, Math.round(num(amount, 0)));
    member.hp = clamp(num(member.hp) - amount, 0, num(member.maxHp, 1));
    member.alive = member.hp > 0;
    if (isObj(member.trackers)) {
      member.trackers.damageTaken = num(member.trackers.damageTaken) + amount;
      if (!member.alive) member.trackers.deaths = num(member.trackers.deaths) + 1;
    }
    return {
      ok: true, damage: amount, hp: member.hp, died: !member.alive,
      line: member.isCompanion && member.hp > 0 && member.hp / num(member.maxHp, 1) < 0.3
        ? RPG.companionDialogue(member, 'lowHp') : null
    };
  };
  RPG.healMember = function (member, amount, opts) {
    if (!isObj(member)) return { ok: false, reason: 'no-member' };
    opts = isObj(opts) ? opts : {};
    amount = Math.max(0, Math.round(num(amount, 0)));
    var wasDead = num(member.hp) <= 0;
    if (wasDead && !opts.revive) return { ok: false, reason: 'dead', message: member.name + ' 已倒下,需要復活。' };
    var before = num(member.hp);
    member.hp = clamp(before + amount, 0, num(member.maxHp, 1));
    member.alive = member.hp > 0;
    return { ok: true, healed: member.hp - before, hp: member.hp, revived: wasDead && member.alive };
  };

  // ============================================================
  // 好感度、禮物與忠誠
  // ============================================================
  RPG.AFFINITY_MAX = 1000;
  var AFFINITY_TIERS = [
    { tier: 0, id: 'stranger', name: '陌生', min: 0, icon: '·',
      desc: '剛認識,還在互相觀察。' },
    { tier: 1, id: 'acquaintance', name: '熟識', min: 100, icon: '🌱',
      desc: '開始信任你的判斷,戰鬥配合更順暢。' },
    { tier: 2, id: 'friend', name: '朋友', min: 300, icon: '🤝',
      desc: '無話不談,會主動分享心事與弱點。' },
    { tier: 3, id: 'close', name: '摯友', min: 550, icon: '💛',
      desc: '生死之交,關鍵時刻會為你擋下致命一擊。' },
    { tier: 4, id: 'bonded', name: '羈絆', min: 800, icon: '💎',
      desc: '心意相通,解鎖專屬羈絆技能與結局分支。' }
  ];
  RPG.AFFINITY_TIERS = deepClone(AFFINITY_TIERS);
  RPG.affinityTier = function (value) {
    var v = clamp(num(value, 0), 0, RPG.AFFINITY_MAX);
    var current = AFFINITY_TIERS[0];
    for (var i = 0; i < AFFINITY_TIERS.length; i++) {
      if (v >= AFFINITY_TIERS[i].min) current = AFFINITY_TIERS[i];
    }
    var next = AFFINITY_TIERS[current.tier + 1] || null;
    return {
      tier: current.tier, id: current.id, name: current.name, icon: current.icon,
      desc: current.desc, value: Math.round(v), min: current.min,
      nextAt: next ? next.min : null,
      nextName: next ? next.name : null,
      progress: next ? round2((v - current.min) / (next.min - current.min)) : 1
    };
  };

  // 禮物基礎價值表:itemId -> 好感基礎值 (喜好 ×3、厭惡 -2 倍、普通 ×1)
  var GIFT_VALUES = {
    honey_cake: 12, polished_shield_oil: 10, oath_medallion: 25, warm_milk: 8,
    morning_star_flower: 14, herbal_tea: 10, silver_bell: 16, pressed_flower_book: 18,
    aged_whisky: 20, arrow_fletching_kit: 12, dried_seaweed: 7, lucky_coin: 15,
    ancient_tome: 24, strong_coffee: 9, crystal_lens: 18, star_chart: 20,
    master_lockpick: 22, black_silk_gloves: 16, rare_gem: 26, shadow_essence: 18,
    ancient_seed: 22, rain_stone: 14, sourdough_loaf: 11, iron_axe: 16,
    spiced_meat: 10, baking_flour: 8, silk_ribbon: 12, love_letter: 15,
    rare_mushroom: 13, volatile_powder: 14, mochi: 11, prayer_beads: 15,
    bone_charm: 16, gear_part: 12, rotten_fish: 3, poison_vial: 8,
    burned_book: 4, loud_bell: 6, debt_notice: 2
  };
  RPG.GIFT_VALUES = deepClone(GIFT_VALUES);
  var GIFT_NAMES = {
    honey_cake: '蜂蜜蛋糕', polished_shield_oil: '盾牌保養油', oath_medallion: '誓言徽章',
    warm_milk: '溫牛奶', morning_star_flower: '晨星花', herbal_tea: '草藥茶',
    silver_bell: '銀鈴', pressed_flower_book: '押花書', aged_whisky: '陳年威士忌',
    arrow_fletching_kit: '箭羽工具組', dried_seaweed: '海苔乾', lucky_coin: '幸運幣',
    ancient_tome: '古代典籍', strong_coffee: '濃咖啡', crystal_lens: '水晶透鏡',
    star_chart: '星圖', master_lockpick: '大師開鎖器', black_silk_gloves: '黑絲手套',
    rare_gem: '稀有寶石', shadow_essence: '暗影精華', ancient_seed: '古代種子',
    rain_stone: '雨石', sourdough_loaf: '酸種麵包', iron_axe: '鐵斧',
    spiced_meat: '香料肉乾', baking_flour: '烘焙麵粉', silk_ribbon: '絲綢緞帶',
    love_letter: '情書', rare_mushroom: '稀有蘑菇', volatile_powder: '揮發火藥',
    mochi: '麻糬', prayer_beads: '念珠', bone_charm: '骨製護符', gear_part: '齒輪零件',
    rotten_fish: '腐爛的魚', poison_vial: '毒藥瓶', burned_book: '燒焦的書',
    loud_bell: '吵鬧的鈴', debt_notice: '催債通知'
  };
  RPG.GIFT_NAMES = deepClone(GIFT_NAMES);
  RPG.giftName = function (itemId) {
    // 兄弟模組物品庫若有定義,優先用其名稱
    var items = RPG.ITEMS || RPG.ITEM_DEFS;
    if (isObj(items) && isObj(items[itemId]) && isStr(items[itemId].name)) return items[itemId].name;
    if (Array.isArray(items)) {
      for (var i = 0; i < items.length; i++) {
        if (items[i] && items[i].id === itemId && isStr(items[i].name)) return items[i].name;
      }
    }
    return GIFT_NAMES[itemId] || str(itemId, '禮物');
  };
  // 禮物對某夥伴的預期反應 (送禮前 UI 提示用,不洩漏精確數字)
  RPG.giftReactionPreview = function (companionId, itemId) {
    var def = COMPANIONS[companionId];
    if (!def) return { reaction: 'unknown', label: '未知' };
    if (arr(def.giftLikes).indexOf(itemId) >= 0) return { reaction: 'loved', label: '應該會很喜歡' };
    if (arr(def.giftDislikes).indexOf(itemId) >= 0) return { reaction: 'disliked', label: '恐怕會惹他不高興' };
    return { reaction: 'neutral', label: '反應應該普通' };
  };
  // 建議禮物清單:喜好禮物依價值排序,附名稱 (商店/背包 UI 用)
  RPG.suggestedGifts = function (companionId) {
    var def = COMPANIONS[companionId];
    if (!def) return [];
    return arr(def.giftLikes).map(function (itemId) {
      return {
        itemId: itemId, name: RPG.giftName(itemId),
        baseValue: num(GIFT_VALUES[itemId], 10),
        expectedGain: Math.round(num(GIFT_VALUES[itemId], 10) * 3)
      };
    }).sort(function (a, b) { return b.expectedGain - a.expectedGain; });
  };

  var GIFT_REACTION_LINES = {
    loved: [
      '這、這是給我的嗎?你怎麼知道我喜歡這個!',
      '……謝謝。我會好好珍惜的,真的。',
      '你總是記得這種小事。真拿你沒辦法。'
    ],
    liked: [
      '喔,不錯嘛。謝啦,隊長。',
      '心意收到了。改天請你吃飯。',
      '嗯,正合用。你很會挑禮物。'
    ],
    neutral: [
      '謝謝,我收下了。',
      '喔,禮物啊。嗯,謝啦。',
      '這是……好吧,心意我懂。'
    ],
    disliked: [
      '……你認真的嗎?這東西我最討厭了。',
      '隊長,你的品味需要搶救一下。',
      '我收下,但你欠我一個解釋。'
    ]
  };
  // 送禮:依喜好增減好感,同日重複送禮遞減 (防刷),回傳完整結果。
  // opts: {day: 遊戲天數, value: 覆寫基礎價值, rng}
  // 注意:不負責從背包扣除物品,由呼叫端在 ok 後扣除 (避免與物品模組耦合)。
  RPG.giveGift = function (party, companionId, itemId, opts) {
    opts = isObj(opts) ? opts : {};
    var member = findMember(party, companionId);
    if (!member) return { ok: false, reason: 'not-in-party', message: '該夥伴不在隊伍中。' };
    var def = COMPANIONS[member.companionId];
    if (!def) return { ok: false, reason: 'not-companion', message: member.name + ' 不是可送禮的夥伴。' };
    if (!isStr(itemId)) return { ok: false, reason: 'no-item', message: '未指定禮物。' };
    var day = isNum(opts.day) ? Math.floor(opts.day) : null;
    if (day !== null && member.lastGiftDay !== day) {
      member.lastGiftDay = day;
      member.giftsToday = 0;
    }
    var baseValue = isNum(opts.value) ? opts.value : num(GIFT_VALUES[itemId], 10);
    var reaction = 'neutral';
    var mult = 1;
    if (arr(def.giftLikes).indexOf(itemId) >= 0) { reaction = 'loved'; mult = 3; }
    else if (arr(def.giftDislikes).indexOf(itemId) >= 0) { reaction = 'disliked'; mult = -2; }
    else if (baseValue >= 18) { reaction = 'liked'; mult = 1.5; }
    // 同日遞減:第 1 件全額,之後每件打對折,下限 25%
    var giftsToday = num(member.giftsToday, 0);
    var dailyMult = giftsToday === 0 ? 1 : Math.max(0.25, Math.pow(0.5, giftsToday));
    var gain = Math.round(baseValue * mult * (mult > 0 ? dailyMult : 1));
    var beforeTier = RPG.affinityTier(member.affinity);
    member.affinity = clamp(num(member.affinity) + gain, 0, RPG.AFFINITY_MAX);
    member.giftsReceived = num(member.giftsReceived) + 1;
    member.giftsToday = giftsToday + 1;
    // 忠誠隨好感緩慢連動:送對禮 +2,送錯禮 -3
    member.loyalty = clamp(num(member.loyalty, 50) + (gain > 0 ? 2 : (gain < 0 ? -3 : 0)), 0, 100);
    var afterTier = RPG.affinityTier(member.affinity);
    if (isObj(party) && isObj(party.leader) && isObj(party.leader.trackers)) {
      party.leader.trackers.giftsGiven = num(party.leader.trackers.giftsGiven) + 1;
    }
    var rng = resolveRng(opts.rng);
    return {
      ok: true, reason: 'gifted', reaction: reaction,
      itemId: itemId, itemName: RPG.giftName(itemId),
      affinityGain: gain, affinity: member.affinity,
      tierBefore: beforeTier, tierAfter: afterTier,
      tierUp: afterTier.tier > beforeTier.tier,
      loyalty: member.loyalty,
      dailyMult: round2(dailyMult),
      line: pick(GIFT_REACTION_LINES[reaction], rng),
      message: member.name + ' 的好感度' + (gain >= 0 ? '提升了 ' + gain : '下降了 ' + (-gain)) + '。'
    };
  };

  // 直接增減好感 (劇情事件用),回傳階層變化
  RPG.adjustAffinity = function (party, companionId, delta, reason) {
    var member = findMember(party, companionId);
    if (!member || !isStr(member.companionId)) {
      return { ok: false, reason: 'not-companion', message: '查無此夥伴。' };
    }
    var before = RPG.affinityTier(member.affinity);
    member.affinity = clamp(num(member.affinity) + Math.round(num(delta, 0)), 0, RPG.AFFINITY_MAX);
    var after = RPG.affinityTier(member.affinity);
    return {
      ok: true, affinity: member.affinity, delta: Math.round(num(delta, 0)),
      tierBefore: before, tierAfter: after,
      tierUp: after.tier > before.tier, tierDown: after.tier < before.tier,
      reason: str(reason, ''),
      message: member.name + ' 的好感度' + (delta >= 0 ? '提升' : '下降') + '了。' +
        (after.tier > before.tier ? '關係進展為「' + after.name + '」!' : '')
    };
  };

  // 好感被動加成:階層越高加成越強,並依定位給專屬效果。
  // 戰鬥模組讀取此物件套用;未達階層的欄位為 0/false。
  RPG.affinityBuffs = function (companion) {
    var buffs = {
      tier: 0, tierName: '陌生',
      attackMult: 1, defenseMult: 1, healingMult: 1,
      critBonus: 0, dodgeBonus: 0, xpMult: 1,
      protectLeaderChance: 0, reviveChance: 0,
      comboSkillUnlocked: false, bondSkillUnlocked: false,
      descriptions: []
    };
    if (!isObj(companion)) return buffs;
    var tier = RPG.affinityTier(companion.affinity);
    buffs.tier = tier.tier;
    buffs.tierName = tier.name;
    var role = str(companion.role, 'dps');
    if (tier.tier >= 1) {
      buffs.xpMult = 1.03;
      buffs.descriptions.push('熟識:經驗獲得 +3%');
    }
    if (tier.tier >= 2) {
      buffs.critBonus = 0.03;
      buffs.dodgeBonus = 0.02;
      buffs.descriptions.push('朋友:爆擊率 +3%、閃避 +2%');
      if (role === 'healer') {
        buffs.healingMult = 1.08;
        buffs.descriptions.push('朋友(治療):治療量 +8%');
      }
      if (role === 'tank') {
        buffs.defenseMult = 1.06;
        buffs.descriptions.push('朋友(坦克):防禦 +6%');
      }
    }
    if (tier.tier >= 3) {
      buffs.attackMult = 1.08;
      buffs.protectLeaderChance = 0.25;
      buffs.comboSkillUnlocked = true;
      buffs.descriptions.push('摯友:攻擊 +8%,25% 機率替隊長擋下攻擊,解鎖合擊技');
      if (role === 'dps') {
        buffs.critBonus += 0.04;
        buffs.descriptions.push('摯友(輸出):爆擊率再 +4%');
      }
      if (role === 'support') {
        buffs.xpMult = 1.08;
        buffs.descriptions.push('摯友(輔助):全隊經驗 +8%(由輔助者觸發)');
      }
    }
    if (tier.tier >= 4) {
      buffs.attackMult = 1.15;
      buffs.defenseMult = Math.max(buffs.defenseMult, 1.1);
      buffs.reviveChance = 0.3;
      buffs.bondSkillUnlocked = true;
      buffs.descriptions.push('羈絆:攻擊 +15%、防禦 +10%,倒下時 30% 機率以 1 點生命站起,解鎖羈絆技');
    }
    return buffs;
  };
  // 全隊好感加成彙總 (平均階層、合擊/羈絆技可用人數)
  RPG.partyAffinitySummary = function (party) {
    var companions = partyCompanions(party);
    if (!companions.length) {
      return { companions: 0, averageAffinity: 0, averageTier: 0, comboReady: 0, bondReady: 0, details: [] };
    }
    var details = companions.map(function (m) {
      var tier = RPG.affinityTier(m.affinity);
      return {
        companionId: m.companionId, name: m.name, icon: m.icon,
        affinity: Math.round(num(m.affinity)), tier: tier.tier, tierName: tier.name,
        loyalty: Math.round(num(m.loyalty, 50)), romanceable: !!m.romanceable
      };
    });
    return {
      companions: companions.length,
      averageAffinity: Math.round(sum(details, function (d) { return d.affinity; }) / details.length),
      averageTier: round1(sum(details, function (d) { return d.tier; }) / details.length),
      comboReady: details.filter(function (d) { return d.tier >= 3; }).length,
      bondReady: details.filter(function (d) { return d.tier >= 4; }).length,
      details: details
    };
  };
  // 戀愛路線資格:可戀愛 + 好感達摯友 + 忠誠達標
  RPG.canRomance = function (party, companionId) {
    var member = findMember(party, companionId);
    if (!member) return { ok: false, reason: 'not-in-party', message: '該夥伴不在隊伍中。' };
    if (!member.romanceable) {
      return { ok: false, reason: 'not-romanceable', message: member.name + ' 與你之間是純粹的戰友情誼。' };
    }
    var tier = RPG.affinityTier(member.affinity);
    if (tier.tier < 3) {
      return {
        ok: false, reason: 'affinity-too-low',
        message: '好感度不足:目前「' + tier.name + '」,需要「摯友」以上。'
      };
    }
    if (num(member.loyalty, 50) < 60) {
      return { ok: false, reason: 'loyalty-too-low', message: member.name + ' 對隊伍的忠誠還不夠穩定。' };
    }
    return { ok: true, reason: 'ok', message: member.name + ' 的心意,似乎與你相同。' };
  };

  // 忠誠事件:戰鬥勝利/敗北/隊長倒下等事件對忠誠的影響
  var LOYALTY_EVENTS = {
    battle_won: 1, boss_won: 4, battle_lost: -4, leader_died: -6,
    companion_died: -3, revived_companion: 3, quest_completed: 2,
    quest_failed: -3, shared_loot: 2, hoarded_loot: -5,
    rested_well: 1, starved: -2, gift_loved: 2, gift_disliked: -3
  };
  RPG.LOYALTY_EVENTS = deepClone(LOYALTY_EVENTS);
  RPG.applyLoyaltyEvent = function (party, eventId) {
    var delta = LOYALTY_EVENTS[eventId];
    if (!isNum(delta)) return { ok: false, reason: 'unknown-event', eventId: eventId };
    var changes = [];
    partyCompanions(party).forEach(function (m) {
      var before = num(m.loyalty, 50);
      m.loyalty = clamp(before + delta, 0, 100);
      changes.push({ companionId: m.companionId, name: m.name, before: before, after: m.loyalty });
    });
    return { ok: true, eventId: eventId, delta: delta, changes: changes };
  };
  // 離隊風險檢查:忠誠過低的夥伴可能在休息時離開 (由呼叫端決定是否執行)
  RPG.desertionRisks = function (party) {
    return partyCompanions(party)
      .filter(function (m) { return num(m.loyalty, 50) < 25; })
      .map(function (m) {
        var loyalty = num(m.loyalty, 50);
        return {
          companionId: m.companionId, name: m.name, loyalty: loyalty,
          risk: loyalty < 10 ? 'high' : 'medium',
          message: m.name + ' 對隊伍心生不滿 (忠誠 ' + Math.round(loyalty) + '),可能離隊。'
        };
      });
  };

  // 夥伴閒聊 (banter):特定組合的專屬對話,無專屬時用通用句式拼湊
  var BANTER_PAIRS = {
    'bram|lyra': [
      ['bram', '萊拉,你的治療總是來得剛好。'],
      ['lyra', '因為布蘭姆先生總是擋在最前面呀。']
    ],
    'kaze|thorne': [
      ['kaze', '喂,荊棘,我的錢袋剛才是不是變輕了?'],
      ['thorne', '錯覺。你的錢袋本來就很輕,獵手先生。']
    ],
    'mira|morvain': [
      ['mira', '莫維恩,三百年前的魔法理論,跟我講講。'],
      ['morvain', '可以。但先說好,聽完不許寫進論文。']
    ],
    'garruk|yuki': [
      ['garruk', '雪乃,嚐嚐新烤的麵包!加了蜂蜜!'],
      ['yuki', '……修行中不宜貪食。但只吃一口的話……']
    ],
    'seraphine|pip': [
      ['pip', '瑟拉菲娜!我的炮塔能幫你的歌伴奏喔!'],
      ['seraphine', '親愛的,炮火聲不是伴奏,是事故。']
    ],
    'elowen|fenwick': [
      ['fenwick', '艾洛雯,這株蘑菇我能採嗎?就一株!'],
      ['elowen', '森林說可以。但它說你上次的爆炸,嚇到了松鼠。']
    ],
    'lyra|yuki': [
      ['lyra', '雪乃小姐的拳法,像雪花一樣漂亮。'],
      ['yuki', '萊拉小姐的治療,也像春天的陽光。']
    ],
    'bram|garruk': [
      ['garruk', '布蘭姆!比比誰的盾更硬!'],
      ['bram', '……上次比完,鐵匠哭了三天。免了。']
    ]
  };
  var BANTER_GENERIC = [
    '今天的天氣,適合趕路。',
    '隊長的指揮越來越可靠了。',
    '等這趟旅程結束,想好好睡一覺。',
    '你有沒有覺得,我們變強了?',
    '下一站的補給,記得買齊。',
    '這條路我走過,前面有間不錯的茶館。'
  ];
  RPG.partyBanter = function (party, rng) {
    var companions = partyCompanions(party).filter(function (m) { return num(m.hp) > 0; });
    if (companions.length < 2) return null;
    var r = resolveRng(rng);
    var pair = shuffle(companions, r).slice(0, 2);
    var keyA = pair[0].companionId + '|' + pair[1].companionId;
    var keyB = pair[1].companionId + '|' + pair[0].companionId;
    var script = BANTER_PAIRS[keyA] || BANTER_PAIRS[keyB];
    if (script) {
      return {
        speakers: script.map(function (line) { return line[0]; }),
        lines: script.map(function (line) {
          var speaker = findMember(party, line[0]);
          return { speakerId: line[0], speakerName: speaker ? speaker.name : line[0], text: line[1] };
        })
      };
    }
    return {
      speakers: [pair[0].companionId, pair[1].companionId],
      lines: [
        { speakerId: pair[0].companionId, speakerName: pair[0].name, text: pick(BANTER_GENERIC, r) },
        { speakerId: pair[1].companionId, speakerName: pair[1].name, text: pick(BANTER_GENERIC, r) }
      ]
    };
  };

  // ============================================================
  // 成就系統 (56 項)
  // condition.type 對應 trackers 計數器名稱,或特殊值:
  //   level / gold / affinityMax / partySize / achievementPoints
  //   flag:<名稱> 讀 trackers.flags[名稱] (布林或數字)
  // ============================================================
  var ACHIEVEMENT_ROWS = [
    // [id, 名稱, 圖示, 分類, condition.type, 門檻, 點數, 隱藏, 說明, 稱號獎勵]
    ['first_blood', '初露鋒芒', '🗡️', 'combat', 'kills', 1, 5, false, '擊敗第一名敵人。', null],
    ['hundred_kills', '百人斬', '⚔️', 'combat', 'kills', 100, 20, false, '累計擊敗 100 名敵人。', '百人斬'],
    ['thousand_kills', '千軍辟易', '👑', 'combat', 'kills', 1000, 60, false, '累計擊敗 1,000 名敵人。', '千軍辟易'],
    ['boss_slayer', '屠龍者', '🐉', 'combat', 'bossKills', 1, 25, false, '擊敗第一名頭目。', '屠龍者'],
    ['boss_hunter', '頭目獵人', '🎯', 'combat', 'bossKills', 10, 50, false, '累計擊敗 10 名頭目。', null],
    ['elite_hunter', '精英剋星', '💀', 'combat', 'eliteKills', 25, 30, false, '累計擊敗 25 名精英敵人。', null],
    ['crit_master', '致命一擊', '💥', 'combat', 'crits', 100, 20, false, '累計造成 100 次爆擊。', null],
    ['untouchable', '身輕如燕', '🍃', 'combat', 'dodges', 100, 20, false, '累計成功閃避 100 次攻擊。', '身輕如燕'],
    ['big_hit', '一擊必殺', '🔨', 'combat', 'highestHit', 500, 30, false, '單次造成 500 點以上傷害。', null],
    ['win_streak_10', '連戰連捷', '🔥', 'combat', 'longestWinStreak', 10, 25, false, '達成 10 連勝。', null],
    ['win_streak_30', '不敗傳說', '🏆', 'combat', 'longestWinStreak', 30, 60, true, '達成 30 連勝。', '不敗傳說'],
    ['survivor', '死裡逃生', '🩹', 'combat', 'deaths', 1, 5, true, '第一次倒下……然後站起來。', null],
    ['field_medic', '戰地醫生', '💚', 'combat', 'healingDone', 5000, 25, false, '累計治療 5,000 點生命。', '戰地醫生'],
    ['guardian_angel', '守護天使', '👼', 'combat', 'revives', 10, 30, false, '累計復活隊友 10 次。', null],
    ['skill_spammer', '技能大師', '✨', 'combat', 'skillsUsed', 200, 20, false, '累計施放 200 次技能。', null],
    ['first_quest', '冒險的開始', '📜', 'quest', 'questsCompleted', 1, 5, false, '完成第一個任務。', null],
    ['quest_regular', '任務達人', '🗂️', 'quest', 'questsCompleted', 25, 25, false, '累計完成 25 個任務。', null],
    ['quest_legend', '傳說中的冒險者', '🌟', 'quest', 'questsCompleted', 100, 70, false, '累計完成 100 個任務。', '傳說中的冒險者'],
    ['story_chapter_1', '第一章完結', '📖', 'quest', 'flag:story_chapter_1', 1, 20, false, '完成主線第一章。', null],
    ['story_finale', '拯救世界', '🌍', 'quest', 'flag:story_completed', 1, 100, true, '完成主線故事,拯救噶瑪蘭大陸。', '救世主'],
    ['first_craft', '初試身手', '🔨', 'craft', 'itemsCrafted', 1, 5, false, '製作第一件物品。', null],
    ['master_crafter', '工藝大師', '🏭', 'craft', 'itemsCrafted', 100, 40, false, '累計製作 100 件物品。', '工藝大師'],
    ['legendary_craft', '傳說鑄造者', '⚒️', 'craft', 'flag:crafted_legendary', 1, 60, true, '製作出一件傳說品質的裝備。', '傳說鑄造者'],
    ['enhance_max', '極限強化', '💎', 'craft', 'flag:enhance_plus_15', 1, 50, true, '將裝備強化至 +15。', null],
    ['treasure_hunter', '尋寶獵人', '🧰', 'explore', 'chestsOpened', 50, 30, false, '累計開啟 50 個寶箱。', '尋寶獵人'],
    ['globetrotter', '走遍大陸', '🗺️', 'explore', 'zonesVisited', 16, 40, false, '造訪全部 16 個區域。', '走遍大陸的人'],
    ['secret_finder', '秘境探尋者', '🔍', 'explore', 'secretsFound', 20, 35, false, '累計發現 20 處隱藏地點。', null],
    ['marathon', '長途跋涉', '👣', 'explore', 'distanceTraveled', 100000, 25, false, '累計移動 100,000 步。', null],
    ['first_gold', '第一桶金', '🪙', 'wealth', 'goldEarned', 1000, 10, false, '累計賺取 1,000 金幣。', null],
    ['rich', '富甲一方', '💰', 'wealth', 'goldEarned', 100000, 50, false, '累計賺取 100,000 金幣。', '富甲一方'],
    ['millionaire', '百萬富翁', '🏦', 'wealth', 'gold', 1000000, 80, true, '同時持有 1,000,000 金幣。', '百萬富翁'],
    ['big_spender', '揮金如土', '🛍️', 'wealth', 'goldSpent', 50000, 30, false, '累計花費 50,000 金幣。', null],
    ['loot_goblin', '拾荒者', '🎒', 'wealth', 'itemsLooted', 500, 25, false, '累計拾取 500 件物品。', null],
    ['first_friend', '第一位夥伴', '🤝', 'social', 'companionsRecruited', 1, 10, false, '招募第一位夥伴。', null],
    ['full_party', '滿編隊伍', '👥', 'social', 'partySize', 4, 15, false, '隊伍達到 4 人滿編。', null],
    ['gift_giver', '送禮達人', '🎁', 'social', 'giftsGiven', 30, 20, false, '累計贈送 30 件禮物。', null],
    ['best_friends', '摯友', '💛', 'social', 'affinityMax', 550, 35, false, '任一夥伴好感度達到「摯友」。', null],
    ['soul_bond', '靈魂羈絆', '💎', 'social', 'affinityMax', 800, 60, true, '任一夥伴好感度達到「羈絆」。', '羈絆之人'],
    ['all_companions', '眾望所歸', '🌈', 'social', 'companionsRecruited', 12, 70, true, '招募全部 12 位夥伴 (歷程累計)。', '眾望所歸'],
    ['dungeon_first', '地城初探', '🏰', 'dungeon', 'dungeonsCleared', 1, 15, false, '首次通關一座地城。', null],
    ['dungeon_regular', '地城常客', '🕯️', 'dungeon', 'dungeonsCleared', 10, 35, false, '累計通關 10 座地城。', null],
    ['dungeon_master', '地城征服者', '👑', 'dungeon', 'dungeonsCleared', 30, 70, false, '累計通關 30 座地城。', '地城征服者'],
    ['abyss_clear', '深淵歸來', '🌀', 'dungeon', 'flag:abyss_cleared', 1, 90, true, '通關深淵之門最深層。', '深淵歸來者'],
    ['level_10', '小有成就', '⭐', 'misc', 'level', 10, 10, false, '角色達到 10 級。', null],
    ['level_30', '名震一方', '🌠', 'misc', 'level', 30, 35, false, '角色達到 30 級。', '名震一方'],
    ['level_60', '登峰造極', '☀️', 'misc', 'level', 60, 90, false, '角色達到最高等級 60 級。', '登峰造極'],
    ['potion_addict', '藥水愛好者', '🧪', 'misc', 'potionsUsed', 100, 15, true, '累計使用 100 瓶藥水。', null],
    ['coward', '三十六計', '🏃', 'misc', 'battlesFled', 20, 10, true, '累計逃離戰鬥 20 次。留得青山在。', '識時務者'],
    ['veteran', '百戰老兵', '🎖️', 'misc', 'battlesWon', 200, 40, false, '累計贏得 200 場戰鬥。', '百戰老兵'],
    ['playtime_10h', '沉浸其中', '⏰', 'misc', 'playTimeSec', 36000, 30, false, '累計遊玩 10 小時。', null],
    ['new_game_plus', '輪迴者', '♻️', 'misc', 'flag:new_game_plus', 1, 50, true, '開啟新周目 (New Game+)。', '輪迴者'],
    ['nightmare_clear', '夢魘終結者', '🌑', 'misc', 'flag:nightmare_cleared', 1, 100, true, '以夢魘難度通關主線。', '夢魘終結者'],
    ['pacifist_chapter', '和平主義者', '🕊️', 'quest', 'flag:pacifist_chapter', 1, 45, true, '以不擊殺任何敵人的方式完成一個章節。', '和平主義者'],
    ['speedrunner', '疾風傳說', '⏱️', 'misc', 'flag:speedrun_clear', 1, 60, true, '在 5 小時內通關主線。', '疾風傳說'],
    ['collector', '收藏家', '📚', 'explore', 'flag:collection_complete', 1, 55, true, '集齊圖鑑中的全部條目。', '收藏家'],
    ['whisky_connoisseur', '品酒師', '🥃', 'misc', 'flag:whisky_tasting', 1, 15, true, '在港都完成威士忌品鑑 (未滿十八歲禁止飲酒)。', '品酒師']
  ];
  var ACHIEVEMENTS = {};
  ACHIEVEMENT_ROWS.forEach(function (row) {
    ACHIEVEMENTS[row[0]] = {
      id: row[0], name: row[1], icon: row[2], category: row[3],
      condition: { type: row[4], threshold: row[5] },
      points: row[6], hidden: !!row[7], desc: row[8],
      titleReward: row[9] || null
    };
  });
  RPG.ACHIEVEMENTS = deepClone(ACHIEVEMENTS);
  var ACHIEVEMENT_CATEGORIES = {
    combat: '戰鬥', quest: '任務', craft: '製作', explore: '探索',
    wealth: '財富', social: '社交', dungeon: '地城', misc: '雜項'
  };
  RPG.ACHIEVEMENT_CATEGORIES = deepClone(ACHIEVEMENT_CATEGORIES);
  RPG.achievementIds = function () { return keys(ACHIEVEMENTS); };
  RPG.achievementDef = function (id) {
    return ACHIEVEMENTS[id] ? deepClone(ACHIEVEMENTS[id]) : null;
  };
  RPG.achievementsByCategory = function (category) {
    return keys(ACHIEVEMENTS)
      .filter(function (id) { return ACHIEVEMENTS[id].category === category; })
      .map(function (id) { return deepClone(ACHIEVEMENTS[id]); });
  };

  RPG.createAchievementState = function () {
    return {
      unlocked: {},        // id -> 解鎖時間 ISO
      unlockedOrder: [],   // 依解鎖順序
      totalPoints: 0,
      lastCheckedAt: null
    };
  };
  function normalizeAchievementState(state) {
    var out = RPG.createAchievementState();
    if (!isObj(state)) return out;
    if (isObj(state.unlocked)) {
      keys(state.unlocked).forEach(function (id) {
        if (ACHIEVEMENTS[id]) out.unlocked[id] = isoOrNull(state.unlocked[id]) || new Date(0).toISOString();
      });
    }
    if (Array.isArray(state.unlockedOrder)) {
      out.unlockedOrder = unique(state.unlockedOrder.filter(function (id) {
        return !!out.unlocked[id];
      }));
    }
    // unlockedOrder 缺漏時依 unlocked 補齊,保持兩者一致
    keys(out.unlocked).forEach(function (id) {
      if (out.unlockedOrder.indexOf(id) < 0) out.unlockedOrder.push(id);
    });
    out.totalPoints = sum(keys(out.unlocked), function (id) { return ACHIEVEMENTS[id].points; });
    out.lastCheckedAt = isoOrNull(state.lastCheckedAt);
    return out;
  }
  RPG.normalizeAchievementState = normalizeAchievementState;

  // 從 trackers (可含 level/gold/affinityMax/partySize 等附加欄位) 讀取條件值。
  // trackers 可直接傳 char (自動取 char.trackers 並補 level/gold),
  // 或傳 {trackers, char, party, state} 綜合上下文。
  function resolveTrackerContext(input) {
    var ctx = { trackers: emptyTrackers(), extra: {} };
    if (!isObj(input)) return ctx;
    var trackers = null;
    if (isObj(input.trackers) && (isObj(input.char) || isObj(input.party) || isObj(input.state))) {
      trackers = input.trackers;
    } else if (isObj(input.trackers) && isNum(input.level)) {
      trackers = input.trackers; // 傳入的是 char 本人
      ctx.extra.level = input.level;
      ctx.extra.gold = num(input.gold);
    } else {
      trackers = input;
    }
    ctx.trackers = normalizeTrackers(trackers);
    ['level', 'gold', 'affinityMax', 'partySize', 'achievementPoints'].forEach(function (k) {
      if (isNum(input[k])) ctx.extra[k] = input[k];
      else if (isObj(input.char) && isNum(input.char[k])) ctx.extra[k] = input.char[k];
    });
    if (isObj(input.party)) {
      ctx.extra.partySize = partyMembers(input.party).length;
      var companions = partyCompanions(input.party);
      if (companions.length) {
        ctx.extra.affinityMax = Math.max.apply(null,
          companions.map(function (m) { return num(m.affinity); }));
      }
      if (!isNum(ctx.extra.gold)) ctx.extra.gold = RPG.partyGold(input.party);
      if (!isNum(ctx.extra.level) && isObj(input.party.leader)) {
        ctx.extra.level = input.party.leader.level;
      }
    }
    return ctx;
  }
  function trackerValue(ctx, type) {
    if (typeof type !== 'string') return 0;
    if (type.indexOf('flag:') === 0) {
      var flagValue = ctx.trackers.flags[type.slice(5)];
      if (typeof flagValue === 'boolean') return flagValue ? 1 : 0;
      return num(flagValue, 0);
    }
    if (isNum(ctx.extra[type])) return ctx.extra[type];
    if (isNum(ctx.trackers[type])) return ctx.trackers[type];
    if (typeof ctx.trackers[type] === 'boolean') return ctx.trackers[type] ? 1 : 0;
    return 0;
  }
  RPG.trackerValue = function (trackers, type) {
    return trackerValue(resolveTrackerContext(trackers), type);
  };

  // 檢查並解鎖成就:回傳本次新解鎖的 id 陣列,同時更新 state (就地)。
  // 已解鎖者不重複回報;隱藏成就解鎖前不洩漏 (由 progress 處理顯示)。
  RPG.checkAchievements = function (state, trackers) {
    if (!isObj(state)) return [];
    if (!isObj(state.unlocked)) state.unlocked = {};
    if (!Array.isArray(state.unlockedOrder)) state.unlockedOrder = [];
    var ctx = resolveTrackerContext(trackers);
    var newly = [];
    keys(ACHIEVEMENTS).forEach(function (id) {
      if (state.unlocked[id]) return;
      var def = ACHIEVEMENTS[id];
      var value = trackerValue(ctx, def.condition.type);
      if (value >= def.condition.threshold) {
        state.unlocked[id] = new Date().toISOString();
        state.unlockedOrder.push(id);
        newly.push(id);
      }
    });
    state.totalPoints = RPG.totalAchievementPoints(state);
    state.lastCheckedAt = new Date().toISOString();
    return newly;
  };
  RPG.totalAchievementPoints = function (state) {
    if (!isObj(state) || !isObj(state.unlocked)) return 0;
    return sum(keys(state.unlocked), function (id) {
      return ACHIEVEMENTS[id] ? ACHIEVEMENTS[id].points : 0;
    });
  };
  RPG.maxAchievementPoints = function () {
    return sum(keys(ACHIEVEMENTS), function (id) { return ACHIEVEMENTS[id].points; });
  };
  // 成就進度清單:隱藏且未解鎖者以 ??? 呈現 (opts.revealHidden 可強制顯示)
  RPG.achievementProgress = function (state, trackers, opts) {
    opts = isObj(opts) ? opts : {};
    var normalized = normalizeAchievementState(state);
    var ctx = resolveTrackerContext(trackers);
    return keys(ACHIEVEMENTS).map(function (id) {
      var def = ACHIEVEMENTS[id];
      var unlocked = !!normalized.unlocked[id];
      var value = trackerValue(ctx, def.condition.type);
      var concealed = def.hidden && !unlocked && !opts.revealHidden;
      return {
        id: id,
        name: concealed ? '???' : def.name,
        icon: concealed ? '❓' : def.icon,
        desc: concealed ? '隱藏成就,達成後揭曉。' : def.desc,
        category: def.category,
        categoryName: ACHIEVEMENT_CATEGORIES[def.category] || def.category,
        progress: Math.min(value, def.condition.threshold),
        rawProgress: value,
        threshold: def.condition.threshold,
        ratio: def.condition.threshold > 0
          ? round2(clamp(value / def.condition.threshold, 0, 1)) : 1,
        unlocked: unlocked,
        unlockedAt: unlocked ? normalized.unlocked[id] : null,
        points: def.points,
        hidden: def.hidden,
        titleReward: concealed ? null : def.titleReward
      };
    });
  };
  RPG.achievementSummary = function (state, trackers) {
    var normalized = normalizeAchievementState(state);
    var total = keys(ACHIEVEMENTS).length;
    var unlockedCount = keys(normalized.unlocked).length;
    var byCategory = {};
    keys(ACHIEVEMENT_CATEGORIES).forEach(function (cat) {
      var inCat = keys(ACHIEVEMENTS).filter(function (id) {
        return ACHIEVEMENTS[id].category === cat;
      });
      byCategory[cat] = {
        name: ACHIEVEMENT_CATEGORIES[cat],
        unlocked: inCat.filter(function (id) { return normalized.unlocked[id]; }).length,
        total: inCat.length
      };
    });
    var progress = RPG.achievementProgress(state, trackers);
    var nearest = progress
      .filter(function (p) { return !p.unlocked && !p.hidden; })
      .sort(function (a, b) { return b.ratio - a.ratio; })
      .slice(0, 3);
    return {
      unlocked: unlockedCount,
      total: total,
      completionRatio: total ? round2(unlockedCount / total) : 0,
      points: RPG.totalAchievementPoints(state),
      maxPoints: RPG.maxAchievementPoints(),
      byCategory: byCategory,
      nearest: nearest,
      recentUnlocks: normalized.unlockedOrder.slice(-5).reverse().map(function (id) {
        return {
          id: id, name: ACHIEVEMENTS[id].name, icon: ACHIEVEMENTS[id].icon,
          unlockedAt: normalized.unlocked[id]
        };
      })
    };
  };
  // 成就解鎖通知文案 (UI toast 用)
  RPG.achievementUnlockMessage = function (id) {
    var def = ACHIEVEMENTS[id];
    if (!def) return '';
    var msg = def.icon + ' 成就解鎖:「' + def.name + '」(+ ' + def.points + ' 點)';
    if (def.titleReward) msg += ' 獲得稱號「' + def.titleReward + '」';
    return msg;
  };

  // ============================================================
  // 難度與設定
  // ============================================================
  var DIFFICULTIES = {
    story: {
      id: 'story', name: '故事', icon: '📖',
      enemyHpMult: 0.7, enemyAtkMult: 0.6, xpMult: 1.0, goldMult: 1.0, lootLuck: 0,
      desc: '專注劇情與探索,戰鬥寬容,適合第一次冒險或輕鬆遊玩。'
    },
    normal: {
      id: 'normal', name: '普通', icon: '⚔️',
      enemyHpMult: 1.0, enemyAtkMult: 1.0, xpMult: 1.0, goldMult: 1.0, lootLuck: 0,
      desc: '設計者預期的標準體驗,挑戰與獎勵均衡。'
    },
    hard: {
      id: 'hard', name: '困難', icon: '🔥',
      enemyHpMult: 1.35, enemyAtkMult: 1.3, xpMult: 1.25, goldMult: 1.2, lootLuck: 5,
      desc: '敵人更強更兇,但經驗、金幣與掉寶率提升。需要認真配裝。'
    },
    nightmare: {
      id: 'nightmare', name: '夢魘', icon: '🌑',
      enemyHpMult: 1.8, enemyAtkMult: 1.65, xpMult: 1.6, goldMult: 1.5, lootLuck: 12,
      desc: '給追求極限的玩家。敵人毫不留情,獎勵也最豐厚,專屬稱號等你挑戰。'
    }
  };
  RPG.DIFFICULTIES = deepClone(DIFFICULTIES);
  RPG.difficultyDef = function (difficultyId) {
    var def = DIFFICULTIES[difficultyId];
    return def ? deepClone(def) : deepClone(DIFFICULTIES.normal);
  };
  RPG.isValidDifficulty = function (difficultyId) { return hasOwn(DIFFICULTIES, difficultyId); };
  // 依難度縮放敵人數值 (回傳新物件,不改原敵人)
  RPG.applyDifficultyToEnemy = function (enemy, difficultyId, ngPlusLevel) {
    if (!isObj(enemy)) return enemy;
    var def = DIFFICULTIES[difficultyId] || DIFFICULTIES.normal;
    var ng = clampInt(ngPlusLevel, 0, 10);
    var ngMult = 1 + ng * 0.35; // 每周目敵人整體 +35%
    var out = deepClone(enemy);
    ['hp', 'maxHp'].forEach(function (k) {
      if (isNum(out[k])) out[k] = Math.max(1, Math.round(out[k] * def.enemyHpMult * ngMult));
    });
    ['attack', 'magicAttack', 'atk'].forEach(function (k) {
      if (isNum(out[k])) out[k] = Math.max(1, Math.round(out[k] * def.enemyAtkMult * ngMult));
    });
    if (isNum(out.xpReward)) out.xpReward = Math.round(out.xpReward * def.xpMult * (1 + ng * 0.2));
    if (isNum(out.goldReward)) out.goldReward = Math.round(out.goldReward * def.goldMult * (1 + ng * 0.2));
    out.difficulty = def.id;
    out.ngPlusLevel = ng;
    return out;
  };
  RPG.difficultyRewardMults = function (difficultyId, ngPlusLevel) {
    var def = DIFFICULTIES[difficultyId] || DIFFICULTIES.normal;
    var ng = clampInt(ngPlusLevel, 0, 10);
    return {
      xpMult: round2(def.xpMult * (1 + ng * 0.2)),
      goldMult: round2(def.goldMult * (1 + ng * 0.2)),
      lootLuck: def.lootLuck + ng * 3
    };
  };

  var KEYBIND_ACTIONS = [
    'up', 'down', 'left', 'right', 'attack',
    'skill1', 'skill2', 'skill3', 'skill4',
    'dodge', 'interact', 'inventory', 'map', 'questLog'
  ];
  var KEYBIND_LABELS = {
    up: '向上移動', down: '向下移動', left: '向左移動', right: '向右移動',
    attack: '普通攻擊', skill1: '技能一', skill2: '技能二',
    skill3: '技能三', skill4: '技能四', dodge: '閃避翻滾',
    interact: '互動/對話', inventory: '背包', map: '地圖', questLog: '任務日誌'
  };
  RPG.KEYBIND_ACTIONS = KEYBIND_ACTIONS.slice();
  RPG.KEYBIND_LABELS = deepClone(KEYBIND_LABELS);
  var DEFAULT_SETTINGS = {
    musicVolume: 0.7,
    sfxVolume: 0.8,
    muted: false,
    showDamageNumbers: true,
    screenShake: true,
    autoLoot: false,
    autoSave: true,
    language: 'zh-TW',
    difficulty: 'normal',
    textSpeed: 1.0,
    showMinimap: true,
    showQuestTracker: true,
    cameraFollow: true,
    particles: 'high',
    keybinds: {
      up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD',
      attack: 'Space', skill1: 'Digit1', skill2: 'Digit2',
      skill3: 'Digit3', skill4: 'Digit4', dodge: 'ShiftLeft',
      interact: 'KeyE', inventory: 'KeyI', map: 'KeyM', questLog: 'KeyQ'
    }
  };
  RPG.DEFAULT_SETTINGS = deepClone(DEFAULT_SETTINGS);
  var SUPPORTED_LANGUAGES = ['zh-TW', 'zh-CN', 'en', 'ja'];
  RPG.SUPPORTED_LANGUAGES = SUPPORTED_LANGUAGES.slice();
  var PARTICLE_LEVELS = ['off', 'low', 'high'];
  // 合法按鍵碼:字母/數字/功能鍵/方向鍵/空白/修飾鍵等 KeyboardEvent.code 形狀
  function isValidKeyCode(code) {
    if (!isStr(code) || code.length > 24) return false;
    return /^(Key[A-Z]|Digit[0-9]|Numpad[0-9]|F([1-9]|1[0-2])|Arrow(Up|Down|Left|Right)|Space|Enter|Escape|Tab|Shift(Left|Right)|Control(Left|Right)|Alt(Left|Right)|Minus|Equal|Bracket(Left|Right)|Semicolon|Quote|Comma|Period|Slash|Backslash|Backquote)$/.test(code);
  }
  RPG.isValidKeyCode = isValidKeyCode;
  RPG.keybindLabel = function (code) {
    if (!isStr(code)) return '未設定';
    var labels = {
      Space: '空白鍵', Enter: 'Enter', Escape: 'Esc', Tab: 'Tab',
      ShiftLeft: '左 Shift', ShiftRight: '右 Shift',
      ControlLeft: '左 Ctrl', ControlRight: '右 Ctrl',
      AltLeft: '左 Alt', AltRight: '右 Alt',
      ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
      Minus: '-', Equal: '=', Comma: ',', Period: '.', Slash: '/'
    };
    if (labels[code]) return labels[code];
    if (code.indexOf('Key') === 0) return code.slice(3);
    if (code.indexOf('Digit') === 0) return code.slice(5);
    return code;
  };

  // 設定淨化:型別錯誤/超範圍/未知值一律回退預設或夾範圍;
  // 按鍵衝突時保留先出現的動作,後者回退預設鍵 (預設鍵也被占用則清空為 null)。
  RPG.validateSettings = function (input) {
    var s = isObj(input) ? input : {};
    var out = deepClone(DEFAULT_SETTINGS);
    function volume(key) {
      if (isNum(s[key])) out[key] = round2(clamp(s[key], 0, 1));
    }
    volume('musicVolume');
    volume('sfxVolume');
    ['muted', 'showDamageNumbers', 'screenShake', 'autoLoot', 'autoSave',
     'showMinimap', 'showQuestTracker', 'cameraFollow'].forEach(function (k) {
      if (typeof s[k] === 'boolean') out[k] = s[k];
    });
    if (SUPPORTED_LANGUAGES.indexOf(s.language) >= 0) out.language = s.language;
    if (RPG.isValidDifficulty(s.difficulty)) out.difficulty = s.difficulty;
    if (isNum(s.textSpeed)) out.textSpeed = round2(clamp(s.textSpeed, 0.25, 4));
    if (PARTICLE_LEVELS.indexOf(s.particles) >= 0) out.particles = s.particles;
    var binds = isObj(s.keybinds) ? s.keybinds : {};
    var used = {};
    KEYBIND_ACTIONS.forEach(function (action) {
      var code = binds[action];
      if (isValidKeyCode(code) && !used[code]) {
        out.keybinds[action] = code;
        used[code] = action;
      } else if (code === null) {
        out.keybinds[action] = null; // 玩家主動解除綁定
      } else {
        var dflt = DEFAULT_SETTINGS.keybinds[action];
        if (!used[dflt]) {
          out.keybinds[action] = dflt;
          used[dflt] = action;
        } else {
          out.keybinds[action] = null;
        }
      }
    });
    return out;
  };
  // 重新綁定單一動作:與其他動作衝突時交換或拒絕 (opts.swap 預設 true)
  RPG.rebindKey = function (settings, action, code, opts) {
    opts = isObj(opts) ? opts : {};
    var out = RPG.validateSettings(settings);
    if (KEYBIND_ACTIONS.indexOf(action) < 0) {
      return { ok: false, reason: 'unknown-action', settings: out, message: '未知動作:' + String(action) };
    }
    if (code !== null && !isValidKeyCode(code)) {
      return { ok: false, reason: 'invalid-key', settings: out, message: '不支援的按鍵。' };
    }
    var conflict = null;
    KEYBIND_ACTIONS.forEach(function (other) {
      if (other !== action && out.keybinds[other] === code && code !== null) conflict = other;
    });
    if (conflict && opts.swap === false) {
      return {
        ok: false, reason: 'key-conflict', conflictWith: conflict, settings: out,
        message: '按鍵「' + RPG.keybindLabel(code) + '」已綁定「' + KEYBIND_LABELS[conflict] + '」。'
      };
    }
    var previous = out.keybinds[action];
    if (conflict) out.keybinds[conflict] = previous; // 交換
    out.keybinds[action] = code;
    return {
      ok: true, reason: conflict ? 'swapped' : 'rebound',
      conflictWith: conflict, settings: RPG.validateSettings(out),
      message: '「' + KEYBIND_LABELS[action] + '」已綁定為「' + RPG.keybindLabel(code) + '」。'
    };
  };
  RPG.settingsDiff = function (a, b) {
    var sa = RPG.validateSettings(a);
    var sb = RPG.validateSettings(b);
    var diffs = [];
    keys(DEFAULT_SETTINGS).forEach(function (k) {
      if (k === 'keybinds') {
        KEYBIND_ACTIONS.forEach(function (action) {
          if (sa.keybinds[action] !== sb.keybinds[action]) {
            diffs.push({ key: 'keybinds.' + action, from: sa.keybinds[action], to: sb.keybinds[action] });
          }
        });
      } else if (sa[k] !== sb[k]) {
        diffs.push({ key: k, from: sa[k], to: sb[k] });
      }
    });
    return diffs;
  };
  RPG.resetSettings = function () { return deepClone(DEFAULT_SETTINGS); };
  // 有效音量 (靜音時 0),音效模組直接讀取
  RPG.effectiveVolumes = function (settings) {
    var s = RPG.validateSettings(settings);
    return {
      music: s.muted ? 0 : s.musicVolume,
      sfx: s.muted ? 0 : s.sfxVolume,
      muted: s.muted
    };
  };

  // ============================================================
  // 新手教學 (16 步)
  // trigger 為遊戲事件名稱,advanceTutorial 收到對應事件才推進;
  // highlight 為 UI 元素提示 id (整合層對應實際 DOM)。
  // ============================================================
  var TUTORIAL_STEPS = [
    { id: 'move', title: '移動', trigger: 'player_moved', highlight: 'game-canvas',
      body: '使用 W/A/S/D 或方向鍵移動角色,探索噶瑪蘭鎮。' },
    { id: 'interact', title: '與人交談', trigger: 'npc_talked', highlight: 'npc-marker',
      body: '靠近頭上有驚嘆號的居民,按 E 交談,接取你的第一個任務。' },
    { id: 'quest_log', title: '任務日誌', trigger: 'quest_log_opened', highlight: 'quest-button',
      body: '按 Q 開啟任務日誌,查看目標與獎勵。追蹤中的任務會顯示在畫面右側。' },
    { id: 'attack', title: '普通攻擊', trigger: 'enemy_attacked', highlight: 'attack-button',
      body: '靠近敵人後按空白鍵攻擊。注意敵人的攻擊前搖,適時閃避。' },
    { id: 'dodge', title: '閃避翻滾', trigger: 'player_dodged', highlight: 'dodge-button',
      body: '按 Shift 翻滾閃避,翻滾期間短暫無敵。紅色範圍提示出現時立刻閃開!' },
    { id: 'skill', title: '施放技能', trigger: 'skill_used', highlight: 'skill-bar',
      body: '按 1~4 施放技能。技能消耗魔力並有冷卻時間,留意技能圖示。' },
    { id: 'loot', title: '拾取戰利品', trigger: 'item_looted', highlight: 'loot-popup',
      body: '擊敗敵人後走過掉落物即可拾取。金幣與素材會自動分類進背包。' },
    { id: 'inventory', title: '背包與裝備', trigger: 'inventory_opened', highlight: 'inventory-button',
      body: '按 I 開啟背包。點選裝備即可穿戴,比較屬性後再決定要換哪一件。' },
    { id: 'potion', title: '使用藥水', trigger: 'potion_used', highlight: 'potion-slot',
      body: '生命危急時使用藥水回復。藥水可在商店購買,也能自己製作。' },
    { id: 'map', title: '查看地圖', trigger: 'map_opened', highlight: 'map-button',
      body: '按 M 開啟地圖。已探索區域會亮起,任務目標以金色標記顯示。' },
    { id: 'party', title: '招募夥伴', trigger: 'companion_recruited', highlight: 'party-panel',
      body: '完成夥伴的招募任務後,邀請他們入隊。坦克、治療、輸出、輔助各司其職。' },
    { id: 'formation', title: '切換陣型', trigger: 'formation_changed', highlight: 'formation-button',
      body: '依戰況切換陣型:強攻速殺、堅守拖延、護衛治療保護後排。' },
    { id: 'gift', title: '贈送禮物', trigger: 'gift_given', highlight: 'affinity-panel',
      body: '把夥伴喜歡的禮物送給他們提升好感度。好感越高,被動加成越強。' },
    { id: 'craft', title: '製作裝備', trigger: 'item_crafted', highlight: 'craft-button',
      body: '收集素材後在製作介面打造裝備。稀有素材能做出更強的成品。' },
    { id: 'save', title: '儲存進度', trigger: 'game_saved', highlight: 'save-button',
      body: '在選單中手動存檔,或開啟自動存檔。建議在大戰前先存一格。' },
    { id: 'boss', title: '挑戰頭目', trigger: 'boss_defeated', highlight: 'boss-healthbar',
      body: '頭目有階段變化與大範圍技能。觀察規律、保留爆發技能,你行的!' }
  ];
  RPG.TUTORIAL_STEPS = deepClone(TUTORIAL_STEPS);
  RPG.createTutorialState = function () {
    return { stepIndex: 0, completed: [], skipped: false, finished: false, startedAt: new Date().toISOString() };
  };
  function normalizeTutorialState(state) {
    var out = RPG.createTutorialState();
    if (!isObj(state)) return out;
    out.stepIndex = clampInt(state.stepIndex, 0, TUTORIAL_STEPS.length);
    out.completed = unique(arr(state.completed).filter(function (id) {
      return TUTORIAL_STEPS.some(function (s) { return s.id === id; });
    }));
    out.skipped = !!state.skipped;
    out.finished = !!state.finished || out.stepIndex >= TUTORIAL_STEPS.length;
    if (out.finished) out.stepIndex = TUTORIAL_STEPS.length;
    out.startedAt = isoOrNull(state.startedAt) || out.startedAt;
    return out;
  }
  RPG.normalizeTutorialState = normalizeTutorialState;
  RPG.currentTutorialStep = function (state) {
    var s = normalizeTutorialState(state);
    if (s.finished || s.skipped) return null;
    var step = TUTORIAL_STEPS[s.stepIndex];
    return step ? deepClone(step) : null;
  };
  // 收到遊戲事件時推進教學:事件符合當前步驟 trigger 才前進一格。
  // 就地更新 state,回傳新的當前步驟 (完成時回 null)。
  RPG.advanceTutorial = function (state, event) {
    if (!isObj(state)) return null;
    var normalized = normalizeTutorialState(state);
    state.stepIndex = normalized.stepIndex;
    state.completed = normalized.completed;
    state.skipped = normalized.skipped;
    state.finished = normalized.finished;
    if (state.finished || state.skipped) return null;
    var step = TUTORIAL_STEPS[state.stepIndex];
    if (!step) { state.finished = true; return null; }
    if (event === step.trigger || event === 'force_advance') {
      if (state.completed.indexOf(step.id) < 0) state.completed.push(step.id);
      state.stepIndex++;
      if (state.stepIndex >= TUTORIAL_STEPS.length) {
        state.finished = true;
        return null;
      }
      return deepClone(TUTORIAL_STEPS[state.stepIndex]);
    }
    return deepClone(step);
  };
  RPG.skipTutorial = function (state) {
    if (!isObj(state)) return null;
    state.skipped = true;
    state.finished = true;
    state.stepIndex = TUTORIAL_STEPS.length;
    return null;
  };
  RPG.resetTutorial = function (state) {
    var fresh = RPG.createTutorialState();
    if (isObj(state)) {
      state.stepIndex = fresh.stepIndex;
      state.completed = fresh.completed;
      state.skipped = false;
      state.finished = false;
      state.startedAt = fresh.startedAt;
      return state;
    }
    return fresh;
  };
  RPG.tutorialProgress = function (state) {
    var s = normalizeTutorialState(state);
    return {
      current: Math.min(s.stepIndex + 1, TUTORIAL_STEPS.length),
      total: TUTORIAL_STEPS.length,
      completed: s.completed.length,
      ratio: round2(s.completed.length / TUTORIAL_STEPS.length),
      finished: s.finished,
      skipped: s.skipped,
      currentStep: RPG.currentTutorialStep(s)
    };
  };

  // ============================================================
  // 存檔系統
  // gameState 形狀:{char, party, questLog, world, reputation,
  //   achievements, settings, flags, playTimeSec, tutorial?, ngPlusLevel?}
  // 序列化格式:{version, savedAt, checksum, payload: gameState}
  // checksum 為 payload JSON 字串的雙雜湊,竄改或損毀時拒絕載入。
  // ============================================================
  RPG.SAVE_VERSION = 1;
  RPG.AUTOSAVE_SLOT = 0;
  RPG.MAX_SAVE_SLOTS = 9; // 槽位 0=自動存檔,1~9=手動槽位

  RPG.defaultGameState = function (char) {
    var leader = isObj(char) ? char : buildFallbackChar({ name: '冒險者', level: 1 });
    leader.isPlayer = true;
    return {
      char: leader,
      party: RPG.createParty(leader),
      questLog: { active: {}, completed: {}, failed: {}, trackedQuestId: null },
      world: {
        zone: str(leader.zone, 'kavalan_town'),
        day: 1, timeOfDay: 'morning', weather: 'clear',
        visitedZones: [str(leader.zone, 'kavalan_town')],
        unlockedZones: ['kavalan_town'],
        npcStates: {}, chestStates: {}, bossStates: {}
      },
      reputation: {},
      achievements: RPG.createAchievementState(),
      settings: deepClone(DEFAULT_SETTINGS),
      tutorial: RPG.createTutorialState(),
      flags: {},
      playTimeSec: 0,
      ngPlusLevel: 0,
      createdAt: new Date().toISOString()
    };
  };

  // 單一角色淨化:補齊缺欄位、夾範圍、重算衍生值。回傳新物件,不改輸入。
  function sanitizeChar(input, opts) {
    opts = isObj(opts) ? opts : {};
    var src = isObj(input) ? safeCloneForJson(input) : {};
    var level = clampInt(src.level, 1, RPG.MAX_LEVEL);
    var classId = str(src.classId, 'warrior');
    var def = isStr(src.companionId) ? COMPANIONS[src.companionId] : null;
    var computed = statsForClassLevel(classId, level, def ? def.statBias : null, null);
    var char = src;
    char.id = isStr(src.id) ? src.id : makeCharUid(def ? 'comp' : 'char', null);
    char.name = str(src.name, def ? def.name : '冒險者');
    char.icon = str(src.icon, def ? def.icon : RPG.classIcon(classId));
    char.classId = classId;
    char.level = level;
    char.xp = Math.max(0, Math.floor(num(src.xp, 0)));
    char.xpNext = xpForLevel(level);
    if (!isObj(char.stats)) char.stats = {};
    PRIMARY_STATS.forEach(function (k) {
      char.stats[k] = isNum(char.stats[k])
        ? clamp(Math.round(char.stats[k]), 1, 9999)
        : computed.stats[k];
    });
    char.maxHp = isNum(src.maxHp) && src.maxHp > 0 ? Math.round(src.maxHp) : computed.maxHp;
    char.maxMp = isNum(src.maxMp) && src.maxMp >= 0 ? Math.round(src.maxMp) : computed.maxMp;
    char.hp = isNum(src.hp) ? clamp(Math.round(src.hp), 0, char.maxHp) : char.maxHp;
    char.mp = isNum(src.mp) ? clamp(Math.round(src.mp), 0, char.maxMp) : char.maxMp;
    char.alive = char.hp > 0;
    char.gold = Math.max(0, Math.round(num(src.gold, 0)));
    char.skills = unique(arr(src.skills).filter(isStr));
    if (def && !char.skills.length) char.skills = def.skills.slice();
    if (!isObj(char.skillCooldowns)) char.skillCooldowns = {};
    if (!Array.isArray(char.statusEffects)) char.statusEffects = [];
    if (!Array.isArray(char.buffs)) char.buffs = [];
    if (!isObj(char.equipment)) char.equipment = {};
    ['weapon', 'offhand', 'head', 'chest', 'legs', 'feet', 'hands',
     'amulet', 'ring1', 'ring2'].forEach(function (slot) {
      if (!hasOwn(char.equipment, slot)) char.equipment[slot] = null;
    });
    if (!Array.isArray(char.inventory)) char.inventory = [];
    char.trackers = normalizeTrackers(src.trackers);
    char.titles = unique(arr(src.titles).filter(isStr));
    char.activeTitle = isStr(src.activeTitle) && char.titles.indexOf(src.activeTitle) >= 0
      ? src.activeTitle : (char.titles[0] || null);
    char.zone = str(src.zone, 'kavalan_town');
    if (!isObj(char.position)) char.position = { x: 0, y: 0 };
    char.position.x = num(char.position.x, 0);
    char.position.y = num(char.position.y, 0);
    char.isPlayer = !!opts.isPlayer || !!src.isPlayer;
    if (def) {
      char.companionId = def.id;
      char.role = def.role;
      char.isCompanion = true;
      char.romanceable = def.romanceable;
      char.affinity = clamp(Math.round(num(src.affinity, 0)), 0, RPG.AFFINITY_MAX);
      char.loyalty = clamp(Math.round(num(src.loyalty, 50)), 0, 100);
      char.giftsReceived = Math.max(0, Math.round(num(src.giftsReceived, 0)));
      char.lastGiftDay = isNum(src.lastGiftDay) ? Math.floor(src.lastGiftDay) : -1;
      char.giftsToday = Math.max(0, Math.round(num(src.giftsToday, 0)));
      char.aiProfile = isObj(src.aiProfile) ? src.aiProfile : deepClone(ROLE_AI[def.role]);
      char.dialogueLines = deepClone(def.dialogueLines);
    } else {
      char.role = ['tank', 'healer', 'dps', 'support'].indexOf(src.role) >= 0 ? src.role : 'dps';
      char.isCompanion = false;
    }
    return refreshDerived(char);
  }
  RPG.sanitizeChar = sanitizeChar;

  function sanitizeParty(input, leaderChar) {
    var src = isObj(input) ? input : {};
    var leader = leaderChar;
    if (!isObj(leader)) {
      leader = sanitizeChar(src.leader, { isPlayer: true });
    }
    var members = [];
    var seenCompanions = {};
    arr(src.members).forEach(function (m) {
      if (!isObj(m) || members.length >= RPG.PARTY_MAX - 1) return;
      var clean = sanitizeChar(m);
      if (clean.id === leader.id) return;
      if (isStr(clean.companionId)) {
        if (seenCompanions[clean.companionId]) return; // 同夥伴不可重複
        seenCompanions[clean.companionId] = 1;
      }
      members.push(clean);
    });
    return {
      leader: leader,
      members: members,
      formation: RPG.isValidFormation(src.formation) ? src.formation : 'balanced',
      sharedGold: src.sharedGold !== false,
      gold: Math.max(0, Math.round(num(src.gold, num(leader.gold, 0)))),
      createdAt: isoOrNull(src.createdAt) || new Date().toISOString(),
      battlesTogether: Math.max(0, Math.round(num(src.battlesTogether, 0))),
      totalXpEarned: Math.max(0, Math.round(num(src.totalXpEarned, 0))),
      totalGoldEarned: Math.max(0, Math.round(num(src.totalGoldEarned, 0)))
    };
  }
  RPG.sanitizeParty = sanitizeParty;

  // 整體 gameState 回填預設值:舊存檔/部分欄位缺失時補齊,未知欄位保留
  function backfillGameState(input) {
    var src = isObj(input) ? safeCloneForJson(input) : {};
    var defaults = RPG.defaultGameState();
    var out = deepMerge(defaults, src);
    // char 與 party.leader 必須是同一角色:以 char 為準同步 leader
    var char = sanitizeChar(src.char || (isObj(src.party) ? src.party.leader : null),
      { isPlayer: true });
    out.char = char;
    out.party = sanitizeParty(src.party, char);
    out.party.leader = char;
    if (!isObj(out.questLog)) out.questLog = deepClone(defaults.questLog);
    ['active', 'completed', 'failed'].forEach(function (k) {
      if (!isObj(out.questLog[k])) out.questLog[k] = {};
    });
    if (!isStr(out.questLog.trackedQuestId)) out.questLog.trackedQuestId = null;
    if (!isObj(out.world)) out.world = deepClone(defaults.world);
    out.world.zone = str(out.world.zone, char.zone || 'kavalan_town');
    out.world.day = Math.max(1, Math.round(num(out.world.day, 1)));
    out.world.timeOfDay = ['morning', 'noon', 'evening', 'night'].indexOf(out.world.timeOfDay) >= 0
      ? out.world.timeOfDay : 'morning';
    out.world.weather = str(out.world.weather, 'clear');
    out.world.visitedZones = unique(arr(out.world.visitedZones).filter(isStr));
    if (out.world.visitedZones.indexOf(out.world.zone) < 0) {
      out.world.visitedZones.push(out.world.zone);
    }
    out.world.unlockedZones = unique(arr(out.world.unlockedZones).filter(isStr));
    if (!out.world.unlockedZones.length) out.world.unlockedZones = ['kavalan_town'];
    ['npcStates', 'chestStates', 'bossStates'].forEach(function (k) {
      if (!isObj(out.world[k])) out.world[k] = {};
    });
    if (!isObj(out.reputation)) out.reputation = {};
    keys(out.reputation).forEach(function (faction) {
      out.reputation[faction] = clamp(Math.round(num(out.reputation[faction], 0)), -1000, 1000);
    });
    out.achievements = normalizeAchievementState(src.achievements);
    out.settings = RPG.validateSettings(src.settings);
    out.tutorial = normalizeTutorialState(src.tutorial);
    if (!isObj(out.flags)) out.flags = {};
    out.playTimeSec = Math.max(0, Math.round(num(src.playTimeSec, 0)));
    out.ngPlusLevel = clampInt(src.ngPlusLevel, 0, 10);
    out.createdAt = isoOrNull(src.createdAt) || defaults.createdAt;
    return out;
  }
  RPG.backfillGameState = backfillGameState;

  // 版本遷移鏈:v0 -> v1。v0 為早期扁平格式:
  // {version:0, character:{name,class,level,hp,gold}, gold, zone,
  //  questsDone:[ids], settings:{...}, playTime: 秒}
  // 未來版本在此串接 v1->v2 等步驟;未知高版本回傳 null 表示無法處理。
  RPG.migrateSave = function (parsed) {
    if (!isObj(parsed)) return null;
    var version = isNum(parsed.version) ? Math.floor(parsed.version) : 0;
    var current = deepClone(parsed);
    if (version > RPG.SAVE_VERSION) return null; // 未來版本,拒絕猜測
    if (version === 0) {
      var oldChar = isObj(current.character) ? current.character
        : (isObj(current.payload) && isObj(current.payload.character)
          ? current.payload.character : {});
      var oldPayload = isObj(current.payload) ? current.payload : current;
      var migratedChar = {
        name: str(oldChar.name, '冒險者'),
        classId: str(oldChar.classId || oldChar.class, 'warrior'),
        level: clampInt(oldChar.level, 1, RPG.MAX_LEVEL),
        xp: Math.max(0, Math.round(num(oldChar.xp, 0))),
        hp: isNum(oldChar.hp) ? oldChar.hp : undefined,
        maxHp: isNum(oldChar.maxHp) ? oldChar.maxHp : undefined,
        gold: Math.max(0, Math.round(num(oldChar.gold, num(oldPayload.gold, 0)))),
        zone: str(oldPayload.zone || oldChar.zone, 'kavalan_town'),
        stats: isObj(oldChar.stats) ? oldChar.stats : undefined,
        skills: arr(oldChar.skills),
        inventory: arr(oldChar.inventory || oldPayload.inventory),
        trackers: isObj(oldChar.trackers) ? oldChar.trackers : undefined
      };
      var completed = {};
      arr(oldPayload.questsDone || oldPayload.completedQuests).forEach(function (qid) {
        if (isStr(qid)) completed[qid] = { completedAt: null, migrated: true };
      });
      if (isObj(oldPayload.questLog) && isObj(oldPayload.questLog.completed)) {
        completed = deepMerge(completed, oldPayload.questLog.completed);
      }
      current = {
        version: 1,
        savedAt: isoOrNull(current.savedAt) || new Date().toISOString(),
        migratedFrom: 0,
        payload: {
          char: migratedChar,
          party: isObj(oldPayload.party) ? oldPayload.party : undefined,
          questLog: { active: {}, completed: completed, failed: {}, trackedQuestId: null },
          world: {
            zone: migratedChar.zone,
            day: Math.max(1, Math.round(num(oldPayload.day, 1))),
            visitedZones: arr(oldPayload.visitedZones),
            unlockedZones: arr(oldPayload.unlockedZones)
          },
          reputation: isObj(oldPayload.reputation) ? oldPayload.reputation : {},
          achievements: isObj(oldPayload.achievements) ? oldPayload.achievements : undefined,
          settings: isObj(oldPayload.settings) ? oldPayload.settings : undefined,
          flags: isObj(oldPayload.flags) ? oldPayload.flags : {},
          playTimeSec: Math.max(0, Math.round(num(
            oldPayload.playTimeSec, num(oldPayload.playTime, 0)))),
          ngPlusLevel: 0,
          createdAt: isoOrNull(oldPayload.createdAt) || undefined
        }
      };
      version = 1;
    }
    // 之後版本在此依序串接:if (version === 1) { ...; version = 2; }
    if (version !== RPG.SAVE_VERSION) return null;
    return current;
  };

  // 序列化:回傳 JSON 字串。payload 先經 safeClone 斷開循環/函式,
  // checksum 對 payload 的 JSON 字串計算,deserialize 時重算比對。
  RPG.serializeGame = function (gameState) {
    var payload = safeCloneForJson(isObj(gameState) ? gameState : {});
    // char 與 party.leader 若為同一物件,safeClone 後會變成兩份;
    // 載入時 backfill 會重新同步,此處不需特殊處理。
    var payloadJson = JSON.stringify(payload);
    var envelope = {
      version: RPG.SAVE_VERSION,
      savedAt: new Date().toISOString(),
      checksum: hashString(payloadJson),
      payload: payload
    };
    return JSON.stringify(envelope);
  };
  // 反序列化:驗證 JSON、版本、checksum,遷移舊版,回填預設。
  // 回傳 {ok:true, state, version, savedAt, migrated} 或 {ok:false, error, message}
  RPG.deserializeGame = function (text) {
    if (!isStr(text)) {
      return { ok: false, error: 'empty', message: '存檔內容是空的。' };
    }
    var parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      return { ok: false, error: 'invalid-json', message: '存檔不是有效的 JSON,可能已損毀。' };
    }
    if (!isObj(parsed)) {
      return { ok: false, error: 'invalid-shape', message: '存檔格式不正確。' };
    }
    var version = isNum(parsed.version) ? Math.floor(parsed.version) : 0;
    if (version > RPG.SAVE_VERSION) {
      return {
        ok: false, error: 'version-too-new',
        message: '存檔版本 v' + version + ' 比遊戲支援的 v' + RPG.SAVE_VERSION + ' 新,請更新遊戲。'
      };
    }
    var migrated = false;
    if (version < RPG.SAVE_VERSION) {
      parsed = RPG.migrateSave(parsed);
      if (!parsed) {
        return { ok: false, error: 'migration-failed', message: '舊版存檔遷移失敗。' };
      }
      migrated = true;
    }
    if (!isObj(parsed.payload)) {
      return { ok: false, error: 'missing-payload', message: '存檔缺少遊戲資料。' };
    }
    // 遷移產生的存檔沒有 checksum (v0 本來就沒有),跳過校驗;
    // 原生 v1 存檔必須通過校驗,否則視為竄改/損毀。
    if (!migrated) {
      if (!isStr(parsed.checksum)) {
        return { ok: false, error: 'missing-checksum', message: '存檔缺少校驗碼,拒絕載入。' };
      }
      var actual = hashString(JSON.stringify(parsed.payload));
      if (actual !== parsed.checksum) {
        return {
          ok: false, error: 'checksum-mismatch',
          message: '存檔校驗失敗,檔案可能已損毀或被竄改。'
        };
      }
    }
    var state;
    try {
      state = backfillGameState(parsed.payload);
    } catch (e2) {
      return { ok: false, error: 'backfill-failed', message: '存檔資料修復失敗:' + e2.message };
    }
    return {
      ok: true, state: state, version: RPG.SAVE_VERSION,
      savedAt: isoOrNull(parsed.savedAt), migrated: migrated
    };
  };
  // 快速檢查存檔字串是否可載入 (不回傳完整 state,槽位列表用)
  RPG.validateSaveText = function (text) {
    var result = RPG.deserializeGame(text);
    if (!result.ok) return { ok: false, error: result.error, message: result.message };
    return {
      ok: true, version: result.version, savedAt: result.savedAt,
      migrated: result.migrated, summary: RPG.saveSummary(result.state, result.savedAt)
    };
  };

  // 存檔槽位摘要 (UI 顯示用):接受 gameState 或 deserialize 結果的 state
  RPG.saveSummary = function (state, savedAt) {
    var s = isObj(state) ? state : {};
    var char = isObj(s.char) ? s.char : {};
    var world = isObj(s.world) ? s.world : {};
    var party = isObj(s.party) ? s.party : null;
    return {
      name: str(char.name, '冒險者'),
      icon: str(char.icon, '🧭'),
      classId: str(char.classId, 'warrior'),
      className: RPG.className(char.classId),
      level: clampInt(char.level, 1, RPG.MAX_LEVEL),
      zone: str(world.zone, str(char.zone, 'kavalan_town')),
      zoneName: RPG.zoneName(world.zone || char.zone),
      partySize: party ? partyMembers(party).length : 1,
      partyPower: party ? RPG.partyPowerScore(party) : charPowerScore(char),
      gold: party ? RPG.partyGold(party) : Math.max(0, Math.round(num(char.gold, 0))),
      playTimeSec: Math.max(0, Math.round(num(s.playTimeSec, 0))),
      playTime: formatPlayTime(s.playTimeSec),
      playClock: formatClock(s.playTimeSec),
      ngPlusLevel: clampInt(s.ngPlusLevel, 0, 10),
      achievementPoints: RPG.totalAchievementPoints(s.achievements),
      savedAt: isoOrNull(savedAt) || isoOrNull(s.savedAt) || null,
      savedAtLabel: dateLabel(isoOrNull(savedAt) || isoOrNull(s.savedAt))
    };
  };

// ============================================================
// 存檔槽位 (經 KOS.storage,鍵 'rpg:save:<slot>';0=自動存檔)
// KOS.storage 形狀容忍:get/set/remove (kernel,JSON 包裝) 或
// getItem/setItem/removeItem (localStorage 形狀)。無 storage 時
// (headless 測試) 回傳 {ok:false, reason:'storage-unavailable'}。
// ============================================================
function storageAdapter() {
var storage = null;
try { storage = KOS.storage;} catch (e) { storage = null;}
if (!storage || typeof storage!== 'object') return null;
if (typeof storage.get === 'function' && typeof storage.set === 'function') {
return {
get: function (key) {
var v = storage.get(key, null);
if (v === null || v === undefined) return null;
return typeof v === 'string'? v: JSON.stringify(v);
},
set: function (key, text) {
var ok = storage.set(key, text);
return ok!== false;
},
remove: function (key) {
if (typeof storage.remove === 'function') storage.remove(key);
else storage.set(key, null);
}
};
}
if (typeof storage.getItem === 'function' && typeof storage.setItem === 'function') {
return {
get: function (key) {
var v = storage.getItem(key);
return v === null || v === undefined? null: String(v);
},
set: function (key, text) { storage.setItem(key, text); return true;},
remove: function (key) {
if (typeof storage.removeItem === 'function') storage.removeItem(key);
}
};
}
return null;
}
function saveSlotKey(slot) { return 'rpg:save:' + slot;}
function validSlot(slot) {
return isNum(slot) && Math.floor(slot) === slot && slot >= 0 && slot <= RPG.MAX_SAVE_SLOTS;
}
RPG.isValidSaveSlot = validSlot;
RPG.saveSlotLabel = function (slot) {
if (slot === RPG.AUTOSAVE_SLOT) return '自動存檔';
return '存檔 ' + slot;
};

RPG.saveToSlot = function (slot, state) {
if (!validSlot(slot)) {
return { ok: false, reason: 'invalid-slot', message: '存檔槽位必須是 0~' + RPG.MAX_SAVE_SLOTS + '。'};
}
var adapter = storageAdapter();
if (!adapter) {
return { ok: false, reason: 'storage-unavailable', message: '儲存空間不可用 (headless 環境)。'};
}
try {
var text = RPG.serializeGame(state);
var ok = adapter.set(saveSlotKey(slot), text);
if (!ok) return { ok: false, reason: 'write-failed', message: '寫入存檔失敗,空間可能不足。'};
return {
ok: true, reason: 'saved', slot: slot,
label: RPG.saveSlotLabel(slot),
summary: RPG.saveSummary(state, new Date().toISOString()),
bytes: text.length,
message: '已儲存至「' + RPG.saveSlotLabel(slot) + '」。'
};
} catch (e) {
return { ok: false, reason: 'write-error', message: '存檔失敗:' + e.message};
}
};
RPG.loadFromSlot = function (slot) {
if (!validSlot(slot)) {
return { ok: false, reason: 'invalid-slot', message: '存檔槽位必須是 0~' + RPG.MAX_SAVE_SLOTS + '。'};
}
var adapter = storageAdapter();
if (!adapter) {
return { ok: false, reason: 'storage-unavailable', message: '儲存空間不可用 (headless 環境)。'};
}
var text;
try {
text = adapter.get(saveSlotKey(slot));
} catch (e) {
return { ok: false, reason: 'read-error', message: '讀取存檔失敗:' + e.message};
}
if (!isStr(text)) {
return { ok: false, reason: 'empty-slot', message: '「' + RPG.saveSlotLabel(slot) + '」是空的。'};
}
var result = RPG.deserializeGame(text);
if (!result.ok) {
return { ok: false, reason: result.error, message: result.message, slot: slot};
}
return {
ok: true, reason: 'loaded', slot: slot, state: result.state,
savedAt: result.savedAt, migrated: result.migrated,
summary: RPG.saveSummary(result.state, result.savedAt),
message: '已載入「' + RPG.saveSlotLabel(slot) + '」。'
};
};
RPG.deleteSlot = function (slot) {
if (!validSlot(slot)) {
return { ok: false, reason: 'invalid-slot', message: '存檔槽位必須是 0~' + RPG.MAX_SAVE_SLOTS + '。'};
}
var adapter = storageAdapter();
if (!adapter) {
return { ok: false, reason: 'storage-unavailable', message: '儲存空間不可用 (headless 環境)。'};
}
try {
adapter.remove(saveSlotKey(slot));
return { ok: true, reason: 'deleted', slot: slot, message: '已刪除「' + RPG.saveSlotLabel(slot) + '」。'};
} catch (e) {
return { ok: false, reason: 'delete-error', message: '刪除存檔失敗:' + e.message};
}
};
// 槽位列表:每槽 {slot,label,empty,summary?,error?};無 storage 時全空並標示
RPG.listSlots = function () {
var adapter = storageAdapter();
var slots = [];
for (var slot = 0; slot <= RPG.MAX_SAVE_SLOTS; slot++) {
var entry = {
slot: slot, label: RPG.saveSlotLabel(slot),
isAutosave: slot === RPG.AUTOSAVE_SLOT, empty: true, summary: null
};
if (adapter) {
var text = null;
try { text = adapter.get(saveSlotKey(slot));} catch (e) { text = null;}
if (isStr(text)) {
var checked = RPG.validateSaveText(text);
if (checked.ok) {
entry.empty = false;
entry.summary = checked.summary;
entry.savedAt = checked.savedAt;
} else {
entry.empty = false;
entry.corrupted = true;
entry.error = checked.error;
entry.message = checked.message;
}
}
}
slots.push(entry);
}
return slots;
};
RPG.hasAnySave = function () {
return RPG.listSlots().some(function (s) { return!s.empty &&!s.corrupted;});
};
// 自動存檔捷徑 (槽位 0);設定 autoSave 關閉時由呼叫端決定是否呼叫,
// 這裡也檢查 state.settings.autoSave 作為第二道防線 (opts.force 可跳過)。
RPG.autosave = function (state, opts) {
opts = isObj(opts)? opts: {};
if (!opts.force && isObj(state) && isObj(state.settings) &&
state.settings.autoSave === false) {
return { ok: false, reason: 'autosave-disabled', message: '自動存檔已關閉。'};
}
return RPG.saveToSlot(RPG.AUTOSAVE_SLOT, state);
};
// 複製存檔到另一槽 (備份用):讀原文直接寫入,保留原 savedAt/checksum
RPG.copySlot = function (fromSlot, toSlot) {
if (!validSlot(fromSlot) ||!validSlot(toSlot)) {
return { ok: false, reason: 'invalid-slot', message: '存檔槽位不合法。'};
}
var adapter = storageAdapter();
if (!adapter) return { ok: false, reason: 'storage-unavailable', message: '儲存空間不可用。'};
try {
var text = adapter.get(saveSlotKey(fromSlot));
if (!isStr(text)) return { ok: false, reason: 'empty-slot', message: '來源槽位是空的。'};
var checked = RPG.validateSaveText(text);
if (!checked.ok) return { ok: false, reason: checked.error, message: checked.message};
adapter.set(saveSlotKey(toSlot), text);
return {
ok: true, reason: 'copied', fromSlot: fromSlot, toSlot: toSlot,
summary: checked.summary,
message: '已複製到「' + RPG.saveSlotLabel(toSlot) + '」。'
};
} catch (e) {
return { ok: false, reason: 'copy-error', message: '複製存檔失敗:' + e.message};
}
};

// ============================================================
// 匯出 / 匯入 (檔案文字):加上可讀檔頭,匯入時容忍有無檔頭
// ============================================================
var EXPORT_HEADER = 'KAVALAN-EVERYTHING RPG SAVE';
RPG.exportSave = function (state) {
var summary = RPG.saveSummary(state, new Date().toISOString());
var header = [
EXPORT_HEADER + ' v' + RPG.SAVE_VERSION,
'角色:' + summary.name + ' (' + summary.className + ' Lv.' + summary.level + ')',
'地點:' + summary.zoneName + ' / 遊玩時間:' + summary.playTime,
'匯出時間:' + summary.savedAtLabel,
'--- 以下為存檔資料,請勿修改 ---'
].join('\n');
return header + '\n' + RPG.serializeGame(state);
};
RPG.importSave = function (text) {
if (!isStr(text)) return { ok: false, error: 'empty', message: '匯入內容是空的。'};
var trimmed = text.trim();
var jsonStart = trimmed.indexOf('{');
if (jsonStart < 0) {
return { ok: false, error: 'invalid-format', message: '找不到存檔資料 (JSON)。'};
}
// 檔頭存在時驗證標記,避免誤匯入其他 JSON
if (jsonStart > 0 && trimmed.indexOf(EXPORT_HEADER) < 0) {
return { ok: false, error: 'invalid-format', message: '這不是 WhiskyBoss Everything 的存檔檔。'};
}
var result = RPG.deserializeGame(trimmed.slice(jsonStart));
if (!result.ok) return result;
result.summary = RPG.saveSummary(result.state, result.savedAt);
result.message = '匯入成功:' + result.summary.name +
' (' + result.summary.className + ' Lv.' + result.summary.level + ')';
return result;
};
// 建議匯出檔名 (含角色名與日期,去除不合法字元)
RPG.exportFileName = function (state) {
var summary = RPG.saveSummary(state);
var safeName = summary.name.replace(/[\\/:*?"<>|]/g, '').trim() || 'hero';
var d = new Date();
function pad(n) { return (n < 10? '0': '') + n;}
return 'kavalan-rpg-' + safeName + '-lv' + summary.level + '-' +
d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '.json';
};

// ============================================================
// New Game+ / 統計摘要 / 稱號 / 排行榜
// ============================================================
// 開新周目:保留等級、屬性、裝備、背包、成就、好感、稱號與設定;
// 重置任務進度、世界狀態與聲望;難度與周目數提升。
RPG.createNewGamePlus = function (state, opts) {
opts = isObj(opts)? opts: {};
var old = backfillGameState(state);
var ngLevel = clampInt(old.ngPlusLevel + 1, 1, 10);
var char = sanitizeChar(old.char, { isPlayer: true});
char.hp = char.maxHp;
char.mp = char.maxMp;
char.alive = true;
char.zone = 'kavalan_town';
char.position = { x: 0, y: 0};
char.statusEffects = [];
char.buffs = [];
// 夥伴保留等級與好感,回到滿狀態;忠誠至少回復到 50
var members = old.party.members.map(function (m) {
var clean = sanitizeChar(m);
clean.hp = clean.maxHp;
clean.mp = clean.maxMp;
clean.alive = true;
clean.loyalty = Math.max(50, num(clean.loyalty, 50));
clean.statusEffects = [];
return clean;
});
var settings = RPG.validateSettings(old.settings);
if (opts.raiseDifficulty!== false) {
var order = ['story', 'normal', 'hard', 'nightmare'];
var idx = order.indexOf(settings.difficulty);
if (idx >= 0 && idx < order.length - 1) settings.difficulty = order[idx + 1];
}
if (isStr(opts.difficulty) && RPG.isValidDifficulty(opts.difficulty)) {
settings.difficulty = opts.difficulty;
}
var flags = deepClone(old.flags);
flags.new_game_plus = true;
flags['ng_plus_' + ngLevel] = true;
if (isObj(char.trackers)) char.trackers.flags.new_game_plus = true;
var fresh = RPG.defaultGameState(char);
fresh.party = {
leader: char,
members: members,
formation: old.party.formation,
sharedGold: old.party.sharedGold,
gold: old.party.gold,
createdAt: old.party.createdAt,
battlesTogether: old.party.battlesTogether,
totalXpEarned: old.party.totalXpEarned,
totalGoldEarned: old.party.totalGoldEarned
};
fresh.achievements = normalizeAchievementState(old.achievements);
fresh.settings = settings;
fresh.flags = flags;
fresh.playTimeSec = old.playTimeSec;
fresh.ngPlusLevel = ngLevel;
fresh.createdAt = old.createdAt;
fresh.tutorial = { stepIndex: TUTORIAL_STEPS.length, completed: [], skipped: true, finished: true, startedAt: old.tutorial.startedAt};
fresh.reputation = {}; // 聲望重置,重新建立名聲
return backfillGameState(fresh);
};

// 遊戲統計摘要:zh-TW 文字行陣列 (結算畫面/分享用)
RPG.gameStatsSummary = function (state) {
var s = backfillGameState(state);
var char = s.char;
var t = normalizeTrackers(char.trackers);
var summary = RPG.saveSummary(s);
var ach = RPG.achievementSummary(s.achievements, {
trackers: t, char: char, party: s.party
});
var affinity = RPG.partyAffinitySummary(s.party);
var lines = [];
lines.push('角色:' + char.name + ' / ' + summary.className + ' Lv.' + char.level +
(s.ngPlusLevel > 0? ' (第 ' + (s.ngPlusLevel + 1) + ' 周目)': ''));
lines.push('所在地:' + summary.zoneName + ' / 遊戲天數:第 ' + s.world.day + ' 天');
lines.push('遊玩時間:' + formatPlayTime(s.playTimeSec) + ' (' + formatClock(s.playTimeSec) + ')');
lines.push('隊伍:' + summary.partySize + ' 人 / 戰力 ' + formatNumber(summary.partyPower) +
' / 陣型 ' + RPG.formationDef(s.party.formation).name);
lines.push('持有金幣:' + formatNumber(summary.gold) +
' / 累計賺取 ' + formatNumber(t.goldEarned));
lines.push('戰鬥:擊敗 ' + formatNumber(t.kills) + ' 名敵人 (頭目 ' + t.bossKills +
')、勝場 ' + formatNumber(t.battlesWon) + '、最高連勝 ' + t.longestWinStreak);
lines.push('任務:完成 ' + formatNumber(t.questsCompleted) +
' / 地城通關 ' + t.dungeonsCleared + ' 座');
lines.push('探索:造訪 ' + s.world.visitedZones.length + ' 個區域、開啟 ' +
t.chestsOpened + ' 個寶箱、發現 ' + t.secretsFound + ' 處秘境');
lines.push('製作:' + formatNumber(t.itemsCrafted) + ' 件物品 / 拾取 ' +
formatNumber(t.itemsLooted) + ' 件戰利品');
if (affinity.companions > 0) {
lines.push('夥伴:平均好感 ' + affinity.averageAffinity +
'、合擊技就緒 ' + affinity.comboReady + ' 人、羈絆技就緒 ' + affinity.bondReady + ' 人');
}
lines.push('成就:' + ach.unlocked + '/' + ach.total + ' (' +
Math.round(ach.completionRatio * 100) + '%)、成就點數 ' + ach.points + '/' + ach.maxPoints);
var titles = RPG.titlesFor(s);
if (titles.length) lines.push('已獲得稱號:' + titles.join('、'));
lines.push('難度:' + RPG.difficultyDef(s.settings.difficulty).name);
return lines;
};

// 已獲得稱號:成就稱號獎勵 + 角色自身 titles,去重保序
RPG.titlesFor = function (state) {
var s = isObj(state)? state: {};
var titles = [];
if (isObj(s.char)) titles = titles.concat(arr(s.char.titles).filter(isStr));
var achState = normalizeAchievementState(s.achievements);
achState.unlockedOrder.forEach(function (id) {
var reward = ACHIEVEMENTS[id] && ACHIEVEMENTS[id].titleReward;
if (isStr(reward)) titles.push(reward);
});
// 周目與難度專屬稱號 (旗標判定,不依賴成就是否已檢查)
if (clampInt(s.ngPlusLevel, 0, 10) >= 1) titles.push('輪迴者');
if (isObj(s.flags) && s.flags.nightmare_cleared) titles.push('夢魘終結者');
return unique(titles);
};
RPG.setActiveTitle = function (state, title) {
if (!isObj(state) ||!isObj(state.char)) {
return { ok: false, reason: 'no-state', message: '遊戲狀態不存在。'};
}
var earned = RPG.titlesFor(state);
if (title!== null && earned.indexOf(title) < 0) {
return { ok: false, reason: 'title-not-earned', message: '尚未獲得稱號「' + String(title) + '」。'};
}
state.char.titles = unique(arr(state.char.titles).concat(earned));
state.char.activeTitle = title;
return {
ok: true, reason: 'set', activeTitle: title,
message: title? '稱號已設定為「' + title + '」。': '已取消顯示稱號。'
};
};
RPG.displayName = function (char) {
if (!isObj(char)) return '冒險者';
return isStr(char.activeTitle)? char.activeTitle + '・' + char.name: char.name;
};

// 本地排行榜分數:等級、成就、戰鬥、探索、好感、周目的加權總和。
// 純本地計算,不上傳;回傳含分項明細供 UI 呈現。
RPG.leaderboardEntry = function (state) {
var s = backfillGameState(state);
var char = s.char;
var t = normalizeTrackers(char.trackers);
var achPoints = RPG.totalAchievementPoints(s.achievements);
var affinity = RPG.partyAffinitySummary(s.party);
var breakdown = {
level: char.level * 1000,
achievements: achPoints * 25,
kills: Math.min(20000, t.kills * 5),
bossKills: t.bossKills * 500,
quests: t.questsCompleted * 200,
dungeons: t.dungeonsCleared * 400,
exploration: s.world.visitedZones.length * 300 + t.secretsFound * 150,
affinity: affinity.averageAffinity * 4,
wealth: Math.min(10000, Math.floor(RPG.partyGold(s.party) / 100)),
ngPlus: s.ngPlusLevel * 5000,
difficultyBonus: { story: 0, normal: 1000, hard: 3000, nightmare: 6000}[s.settings.difficulty] || 0
};
var score = sum(keys(breakdown), function (k) { return breakdown[k];});
var rank = 'E';
if (score >= 120000) rank = 'SSS';
else if (score >= 90000) rank = 'SS';
else if (score >= 65000) rank = 'S';
else if (score >= 45000) rank = 'A';
else if (score >= 30000) rank = 'B';
else if (score >= 18000) rank = 'C';
else if (score >= 8000) rank = 'D';
return {
name: char.name,
displayName: RPG.displayName(char),
classId: char.classId,
className: RPG.className(char.classId),
level: char.level,
score: Math.round(score),
rank: rank,
breakdown: breakdown,
achievementPoints: achPoints,
playTimeSec: s.playTimeSec,
playTime: formatPlayTime(s.playTimeSec),
ngPlusLevel: s.ngPlusLevel,
difficulty: s.settings.difficulty,
recordedAt: new Date().toISOString()
};
};
// 本地排行榜排序/插入 (陣列由呼叫端持久化):同名同職業保留最高分
RPG.mergeLeaderboard = function (entries, newEntry, limit) {
var list = arr(entries).filter(function (e) { return isObj(e) && isNum(e.score);});
if (isObj(newEntry) && isNum(newEntry.score)) {
var existing = -1;
for (var i = 0; i < list.length; i++) {
if (list[i].name === newEntry.name && list[i].classId === newEntry.classId) {
existing = i;
break;
}
}
if (existing >= 0) {
if (newEntry.score > list[existing].score) list[existing] = newEntry;
} else {
list.push(newEntry);
}
}
list.sort(function (a, b) { return b.score - a.score;});
var cap = clampInt(limit, 1, 100) || 20;
if (!isNum(limit)) cap = 20;
return list.slice(0, cap).map(function (e, i) {
var copy = deepClone(e);
copy.position = i + 1;
return copy;
});
};

// ============================================================
// 聲望與陣營 (存檔欄位 reputation 的操作層)
// ============================================================
var FACTIONS = {
kavalan_town: { id: 'kavalan_town', name: '噶瑪蘭鎮', icon: '🏘️'},
harbor_guild: { id: 'harbor_guild', name: '港都商會', icon: '⚓'},
forest_circle: { id: 'forest_circle', name: '森林結社', icon: '🌿'},
miners_union: { id: 'miners_union', name: '礦工工會', icon: '⛏️'},
shadow_market: { id: 'shadow_market', name: '影子市集', icon: '🌑'},
library_order: { id: 'library_order', name: '圖書館教團', icon: '📚'},
sky_pirates: { id: 'sky_pirates', name: '天空海盜', icon: '🏴‍☠️'},
frost_monastery: { id: 'frost_monastery', name: '霜峰修道院', icon: '❄️'}
};
RPG.FACTIONS = deepClone(FACTIONS);
RPG.reputationTier = function (value) {
var v = clamp(Math.round(num(value, 0)), -1000, 1000);
var tiers = [
{ min: 750, name: '崇拜', icon: '👑', shopDiscount: 0.2},
{ min: 400, name: '尊敬', icon: '🌟', shopDiscount: 0.12},
{ min: 150, name: '友好', icon: '🤝', shopDiscount: 0.06},
{ min: -149, name: '中立', icon: '·', shopDiscount: 0},
{ min: -399, name: '冷淡', icon: '🧊', shopDiscount: -0.1},
{ min: -749, name: '敵對', icon: '⚔️', shopDiscount: -0.25},
{ min: -1000, name: '死敵', icon: '💀', shopDiscount: -0.5}
];
for (var i = 0; i < tiers.length; i++) {
if (v >= tiers[i].min) {
return {
value: v, name: tiers[i].name, icon: tiers[i].icon,
shopDiscount: tiers[i].shopDiscount,
hostile: v <= -400
};
}
}
return { value: v, name: '中立', icon: '·', shopDiscount: 0, hostile: false};
};
RPG.adjustReputation = function (state, factionId, delta) {
if (!isObj(state)) return { ok: false, reason: 'no-state', message: '遊戲狀態不存在。'};
if (!isObj(state.reputation)) state.reputation = {};
var before = clamp(Math.round(num(state.reputation[factionId], 0)), -1000, 1000);
var after = clamp(before + Math.round(num(delta, 0)), -1000, 1000);
state.reputation[factionId] = after;
var factionName = FACTIONS[factionId]? FACTIONS[factionId].name: str(factionId, '陣營');
var tierBefore = RPG.reputationTier(before);
var tierAfter = RPG.reputationTier(after);
return {
ok: true, factionId: factionId, factionName: factionName,
before: before, after: after, delta: after - before,
tierBefore: tierBefore, tierAfter: tierAfter,
tierChanged: tierBefore.name!== tierAfter.name,
message: '在「' + factionName + '」的聲望' + (after >= before? '提升': '下降') +
'至 ' + after + ' (' + tierAfter.name + ')。'
};
};
RPG.reputationSummary = function (state) {
var rep = isObj(state) && isObj(state.reputation)? state.reputation: {};
return keys(FACTIONS).map(function (id) {
var tier = RPG.reputationTier(rep[id]);
return {
factionId: id, name: FACTIONS[id].name, icon: FACTIONS[id].icon,
value: tier.value, tierName: tier.name, tierIcon: tier.icon,
shopDiscount: tier.shopDiscount, hostile: tier.hostile
};
});
};
// 商店價格依聲望調整 (折扣為正、漲價為負)
RPG.reputationPrice = function (state, factionId, basePrice) {
var rep = isObj(state) && isObj(state.reputation)? state.reputation[factionId]: 0;
var tier = RPG.reputationTier(rep);
return Math.max(1, Math.round(num(basePrice, 0) * (1 - tier.shopDiscount)));
};

  // ============================================================
  // UI 快照與完整性檢查 (整合層渲染隊伍面板/存檔畫面用)
  // ============================================================
  RPG.memberSnapshot = function (member, party) {
    if (!isObj(member)) return null;
    var tier = member.isCompanion ? RPG.affinityTier(member.affinity) : null;
    return {
      id: member.id,
      companionId: member.companionId || null,
      name: member.name,
      displayName: RPG.displayName(member),
      icon: member.icon || RPG.classIcon(member.classId),
      classId: member.classId,
      className: RPG.className(member.classId),
      role: member.role,
      roleName: RPG.roleName(member.role),
      roleIcon: ROLE_ICONS[member.role] || '🧭',
      level: clampInt(member.level, 1, RPG.MAX_LEVEL),
      xp: Math.round(num(member.xp)),
      xpNext: xpForLevel(member.level),
      xpRatio: round2(clamp(num(member.xp) / Math.max(1, xpForLevel(member.level)), 0, 1)),
      hp: Math.round(num(member.hp)),
      maxHp: Math.round(num(member.maxHp, 1)),
      hpRatio: round2(clamp(num(member.hp) / Math.max(1, num(member.maxHp, 1)), 0, 1)),
      mp: Math.round(num(member.mp)),
      maxMp: Math.round(num(member.maxMp)),
      mpRatio: num(member.maxMp) > 0
        ? round2(clamp(num(member.mp) / num(member.maxMp), 0, 1)) : 0,
      alive: num(member.hp) > 0,
      isLeader: isObj(party) && party.leader === member,
      isCompanion: !!member.isCompanion,
      powerScore: charPowerScore(member),
      affinity: member.isCompanion ? Math.round(num(member.affinity)) : null,
      affinityTierName: tier ? tier.name : null,
      loyalty: member.isCompanion ? Math.round(num(member.loyalty, 50)) : null,
      skills: arr(member.skills).slice(),
      statusEffects: arr(member.statusEffects).map(function (e) {
        return isObj(e) ? str(e.id, 'unknown') : String(e);
      })
    };
  };
  RPG.partySnapshot = function (party) {
    var members = partyMembers(party);
    return {
      size: members.length,
      maxSize: RPG.PARTY_MAX,
      formation: isObj(party) ? party.formation : 'balanced',
      formationName: RPG.formationDef(isObj(party) ? party.formation : 'balanced').name,
      sharedGold: !isObj(party) || party.sharedGold !== false,
      gold: RPG.partyGold(party),
      averageLevel: RPG.partyAverageLevel(party),
      powerScore: RPG.partyPowerScore(party),
      hpRatio: RPG.partyHpRatio(party),
      aliveCount: RPG.partyAliveMembers(party).length,
      roleCounts: RPG.partyRoleCounts(party),
      advice: RPG.partyAdvice(party),
      affinity: RPG.partyAffinitySummary(party),
      members: members.map(function (m) { return RPG.memberSnapshot(m, party); })
    };
  };
  // 隊伍完整性檢查:回傳問題清單 (空陣列代表健康),供除錯與存檔修復
  RPG.validateParty = function (party) {
    var problems = [];
    if (!isObj(party)) return ['隊伍物件不存在'];
    if (!isObj(party.leader)) problems.push('缺少隊長');
    if (!Array.isArray(party.members)) problems.push('members 不是陣列');
    var members = partyMembers(party);
    if (members.length > RPG.PARTY_MAX) {
      problems.push('隊伍人數 ' + members.length + ' 超過上限 ' + RPG.PARTY_MAX);
    }
    if (!RPG.isValidFormation(party.formation)) {
      problems.push('未知陣型:' + String(party.formation));
    }
    var seenIds = {};
    var seenCompanions = {};
    members.forEach(function (m) {
      if (seenIds[m.id]) problems.push('角色 id 重複:' + m.id);
      seenIds[m.id] = 1;
      if (isStr(m.companionId)) {
        if (seenCompanions[m.companionId]) problems.push('夥伴重複入隊:' + m.companionId);
        seenCompanions[m.companionId] = 1;
        if (!COMPANIONS[m.companionId]) problems.push('未知夥伴:' + m.companionId);
      }
      if (!isNum(m.hp) || !isNum(m.maxHp) || m.maxHp <= 0) {
        problems.push(m.name + ' 的生命值不合法');
      } else if (m.hp < 0 || m.hp > m.maxHp) {
        problems.push(m.name + ' 的生命超出範圍');
      }
      if (!isNum(m.level) || m.level < 1 || m.level > RPG.MAX_LEVEL) {
        problems.push(m.name + ' 的等級不合法:' + String(m.level));
      }
    });
    return problems;
  };
  // 修復隊伍:淨化全員、去除重複、夾人數與數值,回傳修復後隊伍與問題清單
  RPG.repairParty = function (party) {
    var problems = RPG.validateParty(party);
    var leader = isObj(party) && isObj(party.leader)
      ? sanitizeChar(party.leader, { isPlayer: true })
      : buildFallbackChar({ name: '冒險者', level: 1 });
    leader.isPlayer = true;
    var repaired = sanitizeParty(party, leader);
    repaired.leader = leader;
    return { party: repaired, problems: problems, healthy: problems.length === 0 };
  };
  // 模組自我描述 (整合層/除錯面板顯示 API 面積)
  RPG.partyModuleInfo = function () {
    return {
      module: 'rpg-party',
      saveVersion: RPG.SAVE_VERSION,
      companions: keys(COMPANIONS).length,
      achievements: keys(ACHIEVEMENTS).length,
      maxAchievementPoints: RPG.maxAchievementPoints(),
      tutorialSteps: TUTORIAL_STEPS.length,
      formations: keys(FORMATIONS),
      difficulties: keys(DIFFICULTIES),
      partyMax: RPG.PARTY_MAX,
      saveSlots: RPG.MAX_SAVE_SLOTS + 1,
      storageAvailable: !!storageAdapter()
    };
  };
})();
