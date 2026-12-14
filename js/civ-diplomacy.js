// WhiskyBoss Everything #1002 — civ 外交模組（關係／議程／戰爭和平／交易／城邦／蠻族／世界議會）
// Headless 純邏輯：不碰 DOM。跨模組資料（civ.CIVS、civ.citiesOf、civ.armyStrength）一律呼叫時查閱並防護。
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var civ = KOS.civ || (KOS.civ = {});

  // ---------- 基礎工具 ----------
  function clamp(v, lo, hi) {
    v = Number(v);
    if (!isFinite(v)) v = lo;
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }
  function num(v, dflt) {
    v = Number(v);
    return isFinite(v) ? v : (dflt || 0);
  }
  function isObj(v) { return !!v && typeof v === 'object'; }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function rand(game) {
    if (game && typeof game.rng === 'function') {
      var r = Number(game.rng());
      if (isFinite(r)) return clamp(r, 0, 0.999999);
    }
    if (game && typeof game.random === 'function') {
      var r2 = Number(game.random());
      if (isFinite(r2)) return clamp(r2, 0, 0.999999);
    }
    return Math.random();
  }
  function randInt(game, lo, hi) {
    return lo + Math.floor(rand(game) * (hi - lo + 1));
  }
  function pick(game, list) {
    if (!list || !list.length) return null;
    return list[Math.floor(rand(game) * list.length)];
  }
  function turnOf(game) { return Math.max(1, Math.floor(num(game && game.turn, 1))); }
  function nextId(game, kind) {
    if (!game.nextIds || typeof game.nextIds !== 'object') game.nextIds = {};
    var cur = Math.floor(num(game.nextIds[kind], 1));
    game.nextIds[kind] = cur + 1;
    return cur;
  }
  function log(game, text, kind) {
    if (!game) return;
    if (!Array.isArray(game.log)) game.log = [];
    game.log.push({ turn: turnOf(game), text: String(text), kind: kind || 'diplomacy' });
    if (game.log.length > 2000) game.log.splice(0, game.log.length - 2000);
  }
  civ._diploLog = log;

  function players(game) { return arr(game && game.players); }
  function playerById(game, pid) {
    if (pid === null || pid === undefined) return null;
    var list = players(game);
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].id) === String(pid)) return list[i];
    }
    return null;
  }
  civ.playerById = playerById;
  function alivePlayers(game) {
    return players(game).filter(function (p) { return p && p.alive !== false; });
  }
  function isMajor(p) { return !!p && !p.isCityState && !p.isBarbarian; }
  function majorPlayers(game) { return alivePlayers(game).filter(isMajor); }
  function cityStatePlayers(game) {
    return alivePlayers(game).filter(function (p) { return p.isCityState; });
  }
  civ.majorPlayers = majorPlayers;
  civ.cityStatePlayers = cityStatePlayers;

  function citiesOf(game, pid) {
    if (typeof civ.citiesOf === 'function' && civ.citiesOf !== citiesOf) {
      try {
        var got = civ.citiesOf(game, pid);
        if (Array.isArray(got)) return got;
      } catch (e) { /* 落回內建掃描 */ }
    }
    return arr(game && game.cities).filter(function (c) {
      return c && String(c.ownerId !== undefined ? c.ownerId : c.owner) === String(pid);
    });
  }
  function cityOwner(city) {
    if (!city) return null;
    return city.ownerId !== undefined ? city.ownerId : city.owner;
  }
  function unitsOf(game, pid) {
    return arr(game && game.units).filter(function (u) {
      return u && String(u.ownerId !== undefined ? u.ownerId : u.owner) === String(pid);
    });
  }
  function armyStrength(game, pid) {
    if (typeof civ.armyStrength === 'function' && civ.armyStrength !== armyStrength) {
      try {
        var got = Number(civ.armyStrength(game, pid));
        if (isFinite(got)) return Math.max(0, got);
      } catch (e) { /* 落回內建估算 */ }
    }
    var total = 0;
    unitsOf(game, pid).forEach(function (u) {
      var s = num(u.strength, num(u.combatStrength, num(u.power, 10)));
      var hp = clamp(num(u.hp, num(u.health, 100)), 0, 100) / 100;
      total += s * (0.35 + 0.65 * hp);
      if (u.type === 'settler' || u.type === 'builder' || u.type === 'trader') total -= s * 0.8;
    });
    citiesOf(game, pid).forEach(function (c) {
      total += num(c.defense, num(c.strength, 0)) * 0.5;
      if (c.walls) total += 12;
    });
    return Math.max(0, Math.round(total));
  }
  function capitalOf(game, pid) {
    var cs = citiesOf(game, pid);
    for (var i = 0; i < cs.length; i++) if (cs[i].isCapital || cs[i].capital) return cs[i];
    return cs.length ? cs[0] : null;
  }
  function hexDist(a, b) {
    if (!a || !b) return 999;
    var aq = num(a.q, num(a.x, 0)), ar = num(a.r, num(a.y, 0));
    var bq = num(b.q, num(b.x, 0)), br = num(b.r, num(b.y, 0));
    var dq = aq - bq, dr = ar - br;
    return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
  }
  function capitalDistance(game, a, b) {
    return hexDist(capitalOf(game, a), capitalOf(game, b));
  }
  function nearestCityDistance(game, a, b) {
    var ca = citiesOf(game, a), cb = citiesOf(game, b), best = 999;
    ca.forEach(function (x) {
      cb.forEach(function (y) {
        var d = hexDist(x, y);
        if (d < best) best = d;
      });
    });
    return best;
  }
  var ERA_NAMES = ['遠古時代', '古典時代', '中世紀', '文藝復興', '工業時代',
    '現代', '原子時代', '資訊時代', '未來時代'];
  civ.ERA_NAMES = ERA_NAMES;
  function eraIndex(game, player) {
    if (player && player.era !== undefined) {
      if (typeof player.era === 'number') return clamp(Math.floor(player.era), 0, 8);
      var idx = ERA_NAMES.indexOf(String(player.era));
      if (idx >= 0) return idx;
    }
    if (game && typeof game.era === 'number') return clamp(Math.floor(game.era), 0, 8);
    if (game && typeof game.era === 'string') {
      var gi = ERA_NAMES.indexOf(game.era);
      if (gi >= 0) return gi;
    }
    var techs = player ? countKeys(player.techs) : 0;
    if (techs > 0) return clamp(Math.floor(techs / 9), 0, 8);
    return clamp(Math.floor((turnOf(game) - 1) / 55), 0, 8);
  }
  civ.eraIndex = eraIndex;
  function countKeys(v) {
    if (Array.isArray(v)) return v.length;
    if (isObj(v)) {
      return Object.keys(v).filter(function (k) { return v[k]; }).length;
    }
    return 0;
  }
  function hasKey(v, key) {
    if (!v || !key) return false;
    if (Array.isArray(v)) return v.indexOf(key) >= 0;
    if (isObj(v)) return !!v[key];
    return false;
  }
  function statOf(player, key) {
    if (!player) return 0;
    if (player.stats && player.stats[key] !== undefined) return num(player.stats[key], 0);
    if (player[key] !== undefined && typeof player[key] === 'number') return player[key];
    return 0;
  }
  function bumpStat(player, key, delta) {
    if (!player) return 0;
    if (!isObj(player.stats)) player.stats = {};
    player.stats[key] = num(player.stats[key], 0) + num(delta, 0);
    return player.stats[key];
  }
  function civDefOf(player) {
    if (!player) return null;
    var table = civ.CIVS;
    if (!table) return null;
    if (Array.isArray(table)) {
      for (var i = 0; i < table.length; i++) {
        var d = table[i];
        if (d && (String(d.id) === String(player.civId) || d.id === player.civId)) return d;
      }
      return null;
    }
    if (isObj(table)) return table[player.civId] || null;
    return null;
  }
  civ.civDefOf = civDefOf;
  function leaderName(player) {
    if (!player) return '未知領袖';
    var d = civDefOf(player);
    return player.leaderName || (d && (d.leaderName || d.leader)) || player.name || '未知領袖';
  }
  function civName(player) {
    if (!player) return '未知文明';
    var d = civDefOf(player);
    return player.civName || (d && d.name) || player.name || '未知文明';
  }
  function displayName(game, pid) {
    var p = playerById(game, pid);
    if (!p) return '玩家' + pid;
    if (p.isCityState) return (p.name || civName(p)) + '（城邦）';
    if (p.isBarbarian) return p.name || '蠻族';
    return civName(p);
  }
  civ.displayName = displayName;

  // ---------- 議程定義 ----------
  // 每個議程由 evaluateAgenda 以專屬邏輯評分；weights 供通用後備與 AI 性格生成使用。
  var AGENDA_DEFS = [
    { id: 'expansionist', name: '擴張主義者', desc: '痛恨在自家門口拓荒的鄰居，欣賞遼闊的版圖。',
      weights: { expansion: 0.9, aggression: 0.4 } },
    { id: 'religious', name: '虔誠信徒', desc: '親近同信仰者，敵視異教傳教與宗教戰爭。',
      weights: { religion: 0.95, culture: 0.3 } },
    { id: 'trader', name: '貿易巨擘', desc: '熱愛商路與開放邊界，痛恨禁運與劫掠商隊。',
      weights: { trade: 0.95, loyalty: 0.2 } },
    { id: 'environmentalist', name: '自然守護者', desc: '痛恨砍伐森林與雨林，欣賞保留原始地貌者。',
      weights: { culture: 0.5, science: 0.3 } },
    { id: 'militarist', name: '尚武者', desc: '尊敬強大的軍隊，蔑視弱小可欺的鄰國。',
      weights: { aggression: 0.9, expansion: 0.3 } },
    { id: 'wonder_builder', name: '奇觀建造者', desc: '嫉妒搶走奇觀的人，欣賞同樣熱愛奇觀的文明。',
      weights: { culture: 0.7, expansion: 0.2 } },
    { id: 'scientist', name: '科學先驅', desc: '親近科技領先者，輕視落後愚昧的國度。',
      weights: { science: 0.95, trade: 0.2 } },
    { id: 'culturalist', name: '文化宗師', desc: '欣賞文化繁榮與偉人輩出的文明。',
      weights: { culture: 0.95, religion: 0.2 } },
    { id: 'isolationist', name: '孤立主義者', desc: '討厭鄰居太靠近，也討厭被拖入外國事務。',
      weights: { loyalty: 0.4, trade: -0.4 } },
    { id: 'loyalist', name: '重諾守信者', desc: '珍視盟友與承諾，痛恨背信棄義之徒。',
      weights: { loyalty: 0.95, aggression: -0.2 } },
    { id: 'opportunist', name: '機會主義者', desc: '專挑弱者下手，對強者笑臉相迎。',
      weights: { aggression: 0.6, loyalty: -0.6 } },
    { id: 'peacemaker', name: '和平主義者', desc: '厭惡戰爭與征服，親近和平的鄰居。',
      weights: { aggression: -0.9, loyalty: 0.4 } },
    { id: 'warmonger', name: '戰爭販子', desc: '欣賞征服者，對和平的膽小鬼嗤之以鼻。',
      weights: { aggression: 0.95, expansion: 0.5 } },
    { id: 'gold_hoarder', name: '守財奴', desc: '敬佩富有的國庫，瞧不起窮困潦倒者。',
      weights: { trade: 0.7, expansion: 0.2 } },
    { id: 'city_state_patron', name: '城邦守護者', desc: '保護城邦，痛恨征服或欺壓城邦的人。',
      weights: { loyalty: 0.6, culture: 0.3 } },
    { id: 'naval_power', name: '海洋霸主', desc: '尊敬海軍強權，警惕沿海擴張的對手。',
      weights: { aggression: 0.5, trade: 0.4 } },
    { id: 'industrialist', name: '工業巨頭', desc: '欣賞產能與工業區林立的文明。',
      weights: { science: 0.5, expansion: 0.4 } },
    { id: 'spy_master', name: '諜報大師', desc: '對反間諜嚴密者心生敬意，痛恨抓到自家間諜的人。',
      weights: { science: 0.4, loyalty: -0.3 } },
    { id: 'great_people', name: '偉人收藏家', desc: '嫉妒招募走偉人的對手。',
      weights: { culture: 0.6, science: 0.4 } },
    { id: 'tourist', name: '觀光大使', desc: '喜歡開放邊界與文化交流，痛恨封閉鎖國。',
      weights: { culture: 0.6, trade: 0.5 } },
    { id: 'survivalist', name: '求生者', desc: '對任何潛在威脅都高度警戒，尤其鄰近的大軍。',
      weights: { aggression: 0.3, loyalty: 0.3 } },
    { id: 'ideologue', name: '意識形態者', desc: '親近相同政體，敵視意識形態對手。',
      weights: { culture: 0.4, loyalty: 0.4 } },
    { id: 'resource_monopolist', name: '資源壟斷者', desc: '嫉妒坐擁奢侈與戰略資源的人。',
      weights: { trade: 0.6, expansion: 0.4 } },
    { id: 'revenge_seeker', name: '記仇者', desc: '恩怨分明，舊帳記得比誰都久。',
      weights: { aggression: 0.5, loyalty: 0.5 } }
  ];
  civ.AGENDA_DEFS = AGENDA_DEFS;
  function agendaDef(id) {
    for (var i = 0; i < AGENDA_DEFS.length; i++) {
      if (AGENDA_DEFS[i].id === id) return AGENDA_DEFS[i];
    }
    return null;
  }
  civ.agendaDef = agendaDef;

  // ---------- 同盟類型 ----------
  var ALLIANCE_TYPES = {
    military: { id: 'military', name: '軍事同盟', desc: '共同作戰與軍事產能加成，含防禦協定。',
      perLevel: { unitProduction: 0.05, combatVsCommonEnemy: 2, warWearinessReduction: 0.1 } },
    economic: { id: 'economic', name: '經濟同盟', desc: '商路收益與金幣加成。',
      perLevel: { tradeRouteGold: 2, goldPercent: 0.03, tradeRouteFood: 1 } },
    cultural: { id: 'cultural', name: '文化同盟', desc: '文化與觀光加成。',
      perLevel: { culturePercent: 0.04, tourismPercent: 0.08, greatPeoplePoints: 1 } },
    research: { id: 'research', name: '科研同盟', desc: '科技值與尤里卡加成。',
      perLevel: { sciencePercent: 0.04, eurekaBonus: 0.05, researchAgreement: 1 } },
    religious: { id: 'religious', name: '宗教同盟', desc: '信仰與宗教傳播加成。',
      perLevel: { faithPercent: 0.05, religiousSpread: 0.1, apostleCharges: 1 } }
  };
  civ.ALLIANCE_TYPES = ALLIANCE_TYPES;

  // ---------- 宣戰理由 ----------
  var CASUS_BELLI = {
    none: { id: 'none', name: '無正當理由', grievance: 100, unlockEra: 0,
      desc: '師出無名，國際社會強烈譴責。' },
    surprise: { id: 'surprise', name: '突襲戰爭', grievance: 150, unlockEra: 0,
      desc: '不宣而戰，怨恨最深。' },
    formal: { id: 'formal', name: '正式戰爭', grievance: 50, unlockEra: 0,
      desc: '先譴責後宣戰，怨恨較低。' },
    territorial: { id: 'territorial', name: '領土收復戰', grievance: 25, unlockEra: 1,
      desc: '收復曾被奪走的城市。' },
    colonial: { id: 'colonial', name: '殖民戰爭', grievance: 35, unlockEra: 3,
      desc: '對科技落後文明的戰爭。' },
    religious: { id: 'religious', name: '宗教戰爭', grievance: 25, unlockEra: 2,
      desc: '對異教文明的聖戰。' },
    liberation: { id: 'liberation', name: '解放戰爭', grievance: 0, unlockEra: 2,
      desc: '解放被征服的文明或城邦，幾乎不受譴責。' },
    reconquest: { id: 'reconquest', name: '光復戰爭', grievance: 10, unlockEra: 1,
      desc: '奪回自家被佔城市。' },
    protectorate: { id: 'protectorate', name: '保護國戰爭', grievance: 15, unlockEra: 2,
      desc: '為保護宗主城邦而戰。' },
    golden_age: { id: 'golden_age', name: '黃金時代戰爭', grievance: 20, unlockEra: 3,
      desc: '黃金時代對黑暗時代文明的戰爭。' },
    emergency: { id: 'emergency', name: '緊急狀態戰爭', grievance: 0, unlockEra: 2,
      desc: '世界議會緊急決議授權的戰爭。' }
  };
  civ.CASUS_BELLI = CASUS_BELLI;

  // ---------- 城邦類型與使節門檻加成 ----------
  var CITY_STATE_TYPES = {
    science: { id: 'science', name: '科學城邦', district: 'campus', districtName: '學院區',
      tier1: { science: 2 }, tier3: { sciencePerCampus: 2 }, tier6: { sciencePerCampus: 2 },
      suzerainDesc: '宗主國學院區建築科技值加倍（示意）。' },
    culture: { id: 'culture', name: '文化城邦', district: 'theater', districtName: '劇院廣場',
      tier1: { culture: 2 }, tier3: { culturePerTheater: 2 }, tier6: { culturePerTheater: 2 },
      suzerainDesc: '宗主國劇院廣場建築文化值加倍（示意）。' },
    faith: { id: 'faith', name: '宗教城邦', district: 'holy_site', districtName: '聖地',
      tier1: { faith: 2 }, tier3: { faithPerHolySite: 2 }, tier6: { faithPerHolySite: 2 },
      suzerainDesc: '宗主國聖地建築信仰值加倍（示意）。' },
    gold: { id: 'gold', name: '商業城邦', district: 'commercial', districtName: '商業中心',
      tier1: { gold: 4 }, tier3: { goldPerCommercial: 4 }, tier6: { goldPerCommercial: 4 },
      suzerainDesc: '宗主國商業中心建築金幣加倍（示意）。' },
    military: { id: 'military', name: '軍事城邦', district: 'encampment', districtName: '軍營',
      tier1: { unitProduction: 2 }, tier3: { unitProductionPerEncampment: 2 },
      tier6: { unitProductionPerEncampment: 2 },
      suzerainDesc: '宗主國軍營建築產能加倍（示意）。' },
    industrial: { id: 'industrial', name: '工業城邦', district: 'industrial_zone', districtName: '工業區',
      tier1: { production: 2 }, tier3: { productionPerIndustrial: 2 },
      tier6: { productionPerIndustrial: 2 },
      suzerainDesc: '宗主國工業區建築產能加倍（示意）。' }
  };
  civ.CITY_STATE_TYPES = CITY_STATE_TYPES;

  // ---------- 城邦任務範本 ----------
  var QUEST_TEMPLATES = [
    { id: 'build_district', name: '建造{district}', kind: 'district',
      desc: '在任一城市完成一座{district}。', turns: 30 },
    { id: 'train_unit', name: '訓練{unit}', kind: 'unit',
      desc: '訓練一支{unit}單位。', turns: 30 },
    { id: 'clear_camp', name: '清除蠻族營地', kind: 'camp',
      desc: '清除一座蠻族營地，保境安民。', turns: 30 },
    { id: 'convert_religion', name: '皈依{religion}', kind: 'religion',
      desc: '讓你的文明改宗{religion}。', turns: 30 },
    { id: 'build_wonder', name: '建造奇觀', kind: 'wonder',
      desc: '完成一座世界奇觀。', turns: 40 },
    { id: 'send_trade_route', name: '建立商路', kind: 'trade_route',
      desc: '向本城邦派出一條商路。', turns: 30 },
    { id: 'recruit_great_person', name: '招募偉人', kind: 'great_person',
      desc: '招募任意一位偉人。', turns: 40 },
    { id: 'research_tech', name: '研究{tech}', kind: 'tech',
      desc: '完成科技「{tech}」的研究。', turns: 30 },
    { id: 'adopt_civic', name: '推行{civic}', kind: 'civic',
      desc: '完成市政「{civic}」。', turns: 30 },
    { id: 'earn_gold', name: '累積財富', kind: 'gold',
      desc: '國庫累積達到指定金幣。', turns: 30 },
    { id: 'grow_city', name: '城市成長', kind: 'population',
      desc: '讓任一城市人口達到指定規模。', turns: 30 },
    { id: 'kill_barbarians', name: '剿滅蠻族', kind: 'barbarian_kills',
      desc: '擊敗指定數量的蠻族單位。', turns: 30 }
  ];
  civ.QUEST_TEMPLATES = QUEST_TEMPLATES;

  // ---------- 世界議會決議範本 ----------
  var RESOLUTION_DEFS = [
    { id: 'trade_embargo', name: '貿易禁運', desc: '對目標文明實施禁運，商路與交易價值大減。',
      minEra: 2, target: 'player', turns: 30 },
    { id: 'military_aid', name: '軍事援助', desc: '援助目標文明軍費與單位產能。',
      minEra: 2, target: 'player', turns: 30 },
    { id: 'culture_bomb', name: '文化慶典', desc: '目標文明文化與觀光大幅提升（文化炸彈）。',
      minEra: 3, target: 'player', turns: 30 },
    { id: 'luxury_ban', name: '奢侈品禁令', desc: '禁用某種奢侈品，其交易價值歸零。',
      minEra: 2, target: 'luxury', turns: 30 },
    { id: 'nuclear_ban', name: '核武禁令', desc: '禁止建造與使用核武器，違者重罰怨恨。',
      minEra: 6, target: 'none', turns: 60 },
    { id: 'world_fair', name: '世界博覽會', desc: '全體文明文化與金幣提升，提案者獲外交勝利點。',
      minEra: 4, target: 'none', turns: 20 },
    { id: 'climate_accord', name: '氣候協定', desc: '減少碳排者獲好感，污染大戶受譴責。',
      minEra: 5, target: 'none', turns: 60 },
    { id: 'mercenary_companies', name: '傭兵公司', desc: '徵用城邦軍隊的費用減半。',
      minEra: 3, target: 'none', turns: 30 },
    { id: 'migration_pact', name: '移民協定', desc: '開放邊界的文明人口成長加速。',
      minEra: 3, target: 'none', turns: 30 },
    { id: 'religious_freedom', name: '宗教自由', desc: '宗教傳播怨恨減半，信仰產出提升。',
      minEra: 3, target: 'none', turns: 30 },
    { id: 'arms_control', name: '軍備管制', desc: '軍隊過大者外交好感下降。',
      minEra: 4, target: 'none', turns: 30 },
    { id: 'open_markets', name: '開放市場', desc: '所有商路金幣提升。',
      minEra: 3, target: 'none', turns: 30 },
    { id: 'emergency_aid', name: '緊急援助', desc: '援助遭災或戰敗的文明，捐贈者獲好感。',
      minEra: 2, target: 'player', turns: 10 },
    { id: 'condemn_aggressor', name: '譴責侵略者', desc: '目標文明承受大量怨恨與好感懲罰。',
      minEra: 2, target: 'player', turns: 30 },
    { id: 'science_fair', name: '科學博覽會', desc: '全體科技值提升，領先者獲外交勝利點。',
      minEra: 4, target: 'none', turns: 20 },
    { id: 'border_treaty', name: '邊界條約', desc: '拓荒至他人邊境的怨恨加倍。',
      minEra: 2, target: 'none', turns: 30 }
  ];
  civ.RESOLUTION_DEFS = RESOLUTION_DEFS;

  // 交易物品基礎價值（金幣等值），實際以時代與稀缺度調整。
  var ITEM_BASE_VALUE = {
    gold: 1, goldPerTurn: 22, faith: 0.6, faithPerTurn: 14,
    luxury: 180, strategic: 8, strategicPerTurn: 90,
    openBorders: 60, embassy: 40, delegation: 25,
    friendship: 120, alliance: 350, defensivePact: 220,
    jointWar: 300, city: 900, diplomaticFavor: 12,
    envoy: 160, peace: 250, ceasefire: 120,
    researchAgreement: 200, cultureExchange: 160,
    nonAggression: 180, mapShare: 70, relic: 400,
    greatWork: 450, prisonerReturn: 90, warReparations: 1
  };
  civ.ITEM_BASE_VALUE = ITEM_BASE_VALUE;

  // ---------- 關係核心 ----------
  function defaultPersonality() {
    return {
      aggression: 0.5, expansion: 0.5, religion: 0.5, trade: 0.5,
      science: 0.5, culture: 0.5, loyalty: 0.5
    };
  }
  civ.defaultPersonality = defaultPersonality;

  function ensurePlayerFields(game, p) {
    if (!p) return p;
    if (!isObj(p.relations)) p.relations = {};
    if (!isObj(p.envoys)) p.envoys = {};
    if (!isObj(p.metPlayers)) p.metPlayers = {};
    if (!isObj(p.personality)) p.personality = defaultPersonality();
    else {
      var d = defaultPersonality();
      Object.keys(d).forEach(function (k) {
        if (typeof p.personality[k] !== 'number') p.personality[k] = d[k];
        p.personality[k] = clamp(p.personality[k], 0, 1);
      });
    }
    if (typeof p.gold !== 'number') p.gold = num(p.gold, 0);
    if (typeof p.faith !== 'number') p.faith = num(p.faith, 0);
    if (typeof p.diplomaticFavor !== 'number') p.diplomaticFavor = num(p.diplomaticFavor, 0);
    if (typeof p.warWeariness !== 'number') p.warWeariness = num(p.warWeariness, 0);
    if (typeof p.envoysAvailable !== 'number') p.envoysAvailable = num(p.envoysAvailable, 0);
    if (typeof p.diplomaticVictoryPoints !== 'number') {
      p.diplomaticVictoryPoints = num(p.diplomaticVictoryPoints, 0);
    }
    if (!isObj(p.stats)) p.stats = {};
    if (!Array.isArray(p.promises)) p.promises = [];
    if (!isObj(p.leviedUntil)) p.leviedUntil = {};
    if (p.alive === undefined) p.alive = true;
    return p;
  }
  civ.ensurePlayerFields = ensurePlayerFields;

  function defaultRelation(game, a, b) {
    return {
      attitude: 0,
      state: 'peace',
      grievances: 0,
      trust: 50,
      metTurn: null,
      openBorders: false,
      embassy: false,
      delegation: false,
      allianceType: null,
      allianceLevel: 0,
      allianceSince: null,
      friendshipUntil: null,
      denouncedUntil: null,
      warStartTurn: null,
      peaceTreatyUntil: null,
      defensivePact: false,
      reasons: [],
      warStats: { kills: 0, losses: 0, captures: 0, citiesLost: 0, pillaged: 0, damageDealt: 0 },
      tradeRoutes: 0,
      lastContactTurn: null,
      promisesBroken: 0,
      giftsGiven: 0,
      giftsReceived: 0
    };
  }
  civ.defaultRelation = defaultRelation;

  function relation(game, a, b) {
    if (!game || a === null || a === undefined || b === null || b === undefined) return null;
    if (String(a) === String(b)) return null;
    var pa = playerById(game, a);
    if (!pa) return null;
    ensurePlayerFields(game, pa);
    var key = String(b);
    if (!isObj(pa.relations[key])) pa.relations[key] = defaultRelation(game, a, b);
    var rel = pa.relations[key];
    // 補齊舊存檔可能缺的欄位
    var dflt = defaultRelation(game, a, b);
    Object.keys(dflt).forEach(function (k) {
      if (rel[k] === undefined) rel[k] = dflt[k];
    });
    if (!Array.isArray(rel.reasons)) rel.reasons = [];
    if (!isObj(rel.warStats)) rel.warStats = dflt.warStats;
    return rel;
  }
  civ.relation = relation;

  function relationBoth(game, a, b) {
    return { ab: relation(game, a, b), ba: relation(game, b, a) };
  }
  civ.relationBoth = relationBoth;

  function hasMet(game, a, b) {
    var pa = playerById(game, a);
    if (!pa) return false;
    ensurePlayerFields(game, pa);
    return !!pa.metPlayers[String(b)];
  }
  civ.hasMet = hasMet;

  function initRelations(game) {
    if (!game) return game;
    if (!Array.isArray(game.deals)) game.deals = [];
    if (!isObj(game.nextIds)) game.nextIds = {};
    if (!Array.isArray(game.log)) game.log = [];
    if (!isObj(game.settings)) game.settings = {};
    if (!isObj(game.csSuzerain)) game.csSuzerain = {};
    if (!Array.isArray(game.cityStateQuests)) game.cityStateQuests = [];
    if (!Array.isArray(game.activeResolutions)) game.activeResolutions = [];
    if (!Array.isArray(game.jointWarProposals)) game.jointWarProposals = [];
    if (!Array.isArray(game.congressHistory)) game.congressHistory = [];
    if (!Array.isArray(game.barbarianClans)) game.barbarianClans = [];
    players(game).forEach(function (p) {
      ensurePlayerFields(game, p);
      if (isMajor(p) && (!p.agendaId || !p.secondaryAgendaId)) assignAgendas(game, p);
      if (p.isCityState && !p.cityStateType) p.cityStateType = 'science';
    });
    // 預先建立所有配對關係（未相遇者 metTurn 為 null）
    var list = players(game);
    list.forEach(function (a) {
      list.forEach(function (b) {
        if (String(a.id) !== String(b.id)) relation(game, a.id, b.id);
      });
    });
    return game;
  }
  civ.initRelations = initRelations;

  function firstMeetGift(game, giver, receiver) {
    // 依時代與性格決定見面禮：金幣、信仰或外交好感
    var era = eraIndex(game, giver);
    var base = 15 + era * 20;
    var trade = giver.personality ? num(giver.personality.trade, 0.5) : 0.5;
    var gold = Math.round(base * (0.6 + trade));
    if (giver.gold < gold) gold = Math.max(0, Math.floor(giver.gold * 0.25));
    return gold;
  }

  function meetPlayers(game, a, b, opts) {
    opts = opts || {};
    var pa = playerById(game, a), pb = playerById(game, b);
    if (!pa || !pb || String(a) === String(b)) return { ok: false, reason: '玩家不存在' };
    ensurePlayerFields(game, pa);
    ensurePlayerFields(game, pb);
    if (hasMet(game, a, b) && hasMet(game, b, a)) {
      return { ok: true, alreadyMet: true };
    }
    var turn = turnOf(game);
    pa.metPlayers[String(b)] = turn;
    pb.metPlayers[String(a)] = turn;
    var relAB = relation(game, a, b), relBA = relation(game, b, a);
    relAB.metTurn = turn;
    relBA.metTurn = turn;
    relAB.lastContactTurn = turn;
    relBA.lastContactTurn = turn;
    // 初始好感：性格與議程相容性
    var compat = personalityCompatibility(pa, pb);
    relAB.attitude = clamp(Math.round(compat * 20 - 5), -100, 100);
    relBA.attitude = clamp(Math.round(compat * 20 - 5), -100, 100);
    if (pa.isBarbarian || pb.isBarbarian) {
      relAB.attitude = -40;
      relBA.attitude = -40;
    }
    var gifts = [];
    if (opts.gifts !== false && isMajor(pa) && isMajor(pb)) {
      var g1 = firstMeetGift(game, pa, pb);
      var g2 = firstMeetGift(game, pb, pa);
      if (g1 > 0) {
        pa.gold -= g1; pb.gold += g1;
        relAB.giftsGiven += g1; relBA.giftsReceived += g1;
        gifts.push({ from: a, to: b, gold: g1 });
      }
      if (g2 > 0) {
        pb.gold -= g2; pa.gold += g2;
        relBA.giftsGiven += g2; relAB.giftsReceived += g2;
        gifts.push({ from: b, to: a, gold: g2 });
      }
      if (gifts.length) {
        adjustAttitude(game, a, b, 3, '初次相遇互贈見面禮');
        adjustAttitude(game, b, a, 3, '初次相遇互贈見面禮');
      }
    }
    log(game, displayName(game, a) + ' 與 ' + displayName(game, b) + ' 初次相遇。', 'meet');
    return { ok: true, alreadyMet: false, gifts: gifts, turn: turn };
  }
  civ.meetPlayers = meetPlayers;

  function personalityCompatibility(pa, pb) {
    if (!pa || !pb) return 0;
    var a = pa.personality || defaultPersonality();
    var b = pb.personality || defaultPersonality();
    var keys = ['aggression', 'expansion', 'religion', 'trade', 'science', 'culture', 'loyalty'];
    var sum = 0;
    keys.forEach(function (k) {
      sum += 1 - Math.abs(num(a[k], 0.5) - num(b[k], 0.5));
    });
    var compat = sum / keys.length; // 0..1
    // 雙方都好戰或都擴張反而更易衝突
    if (num(a.aggression, 0) > 0.7 && num(b.aggression, 0) > 0.7) compat -= 0.18;
    if (num(a.expansion, 0) > 0.7 && num(b.expansion, 0) > 0.7) compat -= 0.12;
    if (num(a.trade, 0) > 0.6 && num(b.trade, 0) > 0.6) compat += 0.1;
    if (num(a.loyalty, 0) > 0.6 && num(b.loyalty, 0) > 0.6) compat += 0.08;
    return clamp(compat, 0, 1);
  }
  civ.personalityCompatibility = personalityCompatibility;

  function addReason(rel, delta, text, game) {
    if (!rel || !text) return;
    var turn = turnOf(game);
    for (var i = 0; i < rel.reasons.length; i++) {
      if (rel.reasons[i].text === text) {
        rel.reasons[i].delta = clamp(rel.reasons[i].delta + delta, -60, 60);
        rel.reasons[i].turn = turn;
        rel.reasons[i].decayPerTurn = Math.max(0.05, Math.abs(rel.reasons[i].delta) / 40);
        return;
      }
    }
    rel.reasons.push({
      delta: delta,
      text: String(text),
      turn: turn,
      decayPerTurn: Math.max(0.05, Math.abs(delta) / 40)
    });
    if (rel.reasons.length > 24) {
      rel.reasons.sort(function (x, y) { return Math.abs(y.delta) - Math.abs(x.delta); });
      rel.reasons.length = 24;
    }
  }

  function adjustAttitude(game, a, b, delta, reason) {
    var rel = relation(game, a, b);
    if (!rel) return null;
    delta = num(delta, 0);
    var before = rel.attitude;
    rel.attitude = clamp(rel.attitude + delta, -100, 100);
    if (reason && delta !== 0) addReason(rel, delta, reason, game);
    rel.lastContactTurn = turnOf(game);
    // 信任隨正向互動緩升、負向互動快降
    if (delta > 0) rel.trust = clamp(rel.trust + delta * 0.25, 0, 100);
    else if (delta < 0) rel.trust = clamp(rel.trust + delta * 0.6, 0, 100);
    return { before: before, after: rel.attitude, delta: rel.attitude - before };
  }
  civ.adjustAttitude = adjustAttitude;

  function adjustBoth(game, a, b, deltaAB, deltaBA, reason) {
    if (deltaBA === undefined) deltaBA = deltaAB;
    return {
      ab: adjustAttitude(game, a, b, deltaAB, reason),
      ba: adjustAttitude(game, b, a, deltaBA, reason)
    };
  }
  civ.adjustBoth = adjustBoth;

  function attitudeLabel(attitudeOrRel) {
    var v = isObj(attitudeOrRel) ? num(attitudeOrRel.attitude, 0) : num(attitudeOrRel, 0);
    if (v <= -60) return '敵對';
    if (v <= -20) return '不滿';
    if (v < 20) return '中立';
    if (v < 60) return '友好';
    return '同盟';
  }
  civ.attitudeLabel = attitudeLabel;

  function attitudeFace(attitudeOrRel) {
    var label = attitudeLabel(attitudeOrRel);
    var faces = { '敵對': '😡', '不滿': '😠', '中立': '😐', '友好': '🙂', '同盟': '🤝' };
    return faces[label] || '😐';
  }
  civ.attitudeFace = attitudeFace;

  function effectiveAttitude(game, a, b) {
    var rel = relation(game, a, b);
    if (!rel) return 0;
    var v = rel.attitude;
    // 怨恨壓低有效好感（上限 -40），信任提供小幅緩衝
    v -= Math.min(40, rel.grievances * 0.25);
    v += (rel.trust - 50) * 0.08;
    if (rel.state === 'war') v = Math.min(v, -50);
    if (rel.state === 'alliance') v = Math.max(v, 45);
    if (rel.state === 'friendship') v = Math.max(v, 25);
    if (rel.state === 'denounced') v = Math.min(v, -25);
    return clamp(Math.round(v), -100, 100);
  }
  civ.effectiveAttitude = effectiveAttitude;

  function addGrievances(game, a, b, amount, reason) {
    // a 對 b 累積怨恨（b 做了壞事）
    var rel = relation(game, a, b);
    if (!rel) return null;
    amount = Math.max(0, num(amount, 0));
    var pa = playerById(game, a);
    // 記仇者怨恨放大、和平主義者略減
    if (pa && pa.agendaId === 'revenge_seeker') amount *= 1.5;
    if (pa && pa.secondaryAgendaId === 'revenge_seeker') amount *= 1.25;
    if (pa && pa.agendaId === 'peacemaker') amount *= 0.8;
    rel.grievances = clamp(rel.grievances + amount, 0, 1000);
    if (reason && amount > 0) {
      addReason(rel, -Math.min(30, amount * 0.2), reason, game);
      rel.attitude = clamp(rel.attitude - Math.min(25, amount * 0.15), -100, 100);
    }
    rel.trust = clamp(rel.trust - amount * 0.08, 0, 100);
    return rel.grievances;
  }
  civ.addGrievances = addGrievances;

  function forgiveGrievances(game, a, b, amount, reason) {
    var rel = relation(game, a, b);
    if (!rel) return null;
    var before = rel.grievances;
    rel.grievances = clamp(rel.grievances - Math.max(0, num(amount, 0)), 0, 1000);
    if (reason && before > rel.grievances) {
      adjustAttitude(game, a, b, Math.min(10, (before - rel.grievances) * 0.05), reason);
    }
    return rel.grievances;
  }
  civ.forgiveGrievances = forgiveGrievances;

  function grievanceLabel(grievances) {
    var g = num(grievances, 0);
    if (g <= 0) return '無怨恨';
    if (g < 30) return '輕微不滿';
    if (g < 80) return '心懷芥蒂';
    if (g < 150) return '怨恨深重';
    if (g < 300) return '血海深仇';
    return '不共戴天';
  }
  civ.grievanceLabel = grievanceLabel;

  function decayRelation(game, a, b) {
    var rel = relation(game, a, b);
    if (!rel) return;
    var pa = playerById(game, a);
    // 怨恨衰減：基礎 1/回合，友好/同盟更快，戰爭中幾乎不衰減，記仇者更慢
    var decay = 1;
    if (rel.state === 'friendship' || rel.state === 'alliance') decay = 2.5;
    else if (rel.state === 'war') decay = 0.1;
    else if (rel.state === 'denounced') decay = 0.5;
    if (pa && pa.agendaId === 'revenge_seeker') decay *= 0.4;
    if (pa && pa.agendaId === 'peacemaker') decay *= 1.6;
    if (rel.grievances > 0) {
      rel.grievances = Math.max(0, rel.grievances - decay);
    }
    // 理由衰減並移除歸零者
    rel.reasons = rel.reasons.filter(function (r) {
      var d = num(r.decayPerTurn, 0.1);
      if (r.delta > 0) r.delta = Math.max(0, r.delta - d);
      else r.delta = Math.min(0, r.delta + d);
      return Math.abs(r.delta) >= 0.05;
    });
    // 信任緩慢回歸 50
    if (rel.state !== 'war') {
      rel.trust += (50 - rel.trust) * 0.01;
      rel.trust = clamp(rel.trust, 0, 100);
    }
    // 好感向議程評估目標漂移（每回合最多 1 點）
    if (pa && isMajor(pa) && hasMet(game, a, b) && rel.state !== 'war') {
      var target = agendaTargetAttitude(game, a, b);
      var diff = target - rel.attitude;
      if (Math.abs(diff) > 2) {
        rel.attitude = clamp(rel.attitude + clamp(diff * 0.04, -1, 1), -100, 100);
      }
    }
    // 譴責到期
    if (rel.state === 'denounced' && rel.denouncedUntil !== null &&
        turnOf(game) >= rel.denouncedUntil) {
      rel.state = 'peace';
      rel.denouncedUntil = null;
    }
    // 友誼到期
    if (rel.state === 'friendship' && rel.friendshipUntil !== null &&
        turnOf(game) >= rel.friendshipUntil) {
      rel.state = 'peace';
      rel.friendshipUntil = null;
      log(game, displayName(game, a) + ' 與 ' + displayName(game, b) + ' 的友誼宣言到期。');
    }
  }

  function agendaTargetAttitude(game, observerId, targetId) {
    var ev = evaluateAgenda(game, observerId, targetId);
    var rel = relation(game, observerId, targetId);
    var base = ev ? ev.delta : 0;
    if (rel) {
      base -= Math.min(45, rel.grievances * 0.3);
      if (rel.openBorders) base += 5;
      if (rel.embassy) base += 4;
      else if (rel.delegation) base += 2;
      base += Math.min(12, rel.tradeRoutes * 3);
      if (rel.state === 'alliance') base += 35;
      else if (rel.state === 'friendship') base += 20;
      else if (rel.state === 'denounced') base -= 25;
    }
    return clamp(base, -100, 100);
  }
  civ.agendaTargetAttitude = agendaTargetAttitude;

  function denounce(game, a, b) {
    var pa = playerById(game, a), pb = playerById(game, b);
    if (!pa || !pb) return { ok: false, reason: '玩家不存在' };
    if (!hasMet(game, a, b)) return { ok: false, reason: '尚未相遇' };
    var rel = relation(game, a, b), relB = relation(game, b, a);
    if (rel.state === 'war') return { ok: false, reason: '交戰中無需譴責' };
    if (rel.state === 'alliance' || rel.state === 'friendship') {
      return { ok: false, reason: '不能譴責友誼／同盟對象' };
    }
    if (rel.state === 'denounced') return { ok: false, reason: '已在譴責中' };
    rel.state = 'denounced';
    rel.denouncedUntil = turnOf(game) + 30;
    adjustAttitude(game, a, b, -15, '公開譴責對方');
    adjustAttitude(game, b, a, -20, '遭到公開譴責');
    addGrievances(game, b, a, 25, '無端遭到譴責');
    // 第三方依對雙方好感表態
    majorPlayers(game).forEach(function (p) {
      if (String(p.id) === String(a) || String(p.id) === String(b)) return;
      if (!hasMet(game, p.id, a) || !hasMet(game, p.id, b)) return;
      var likeA = effectiveAttitude(game, p.id, a);
      var likeB = effectiveAttitude(game, p.id, b);
      if (likeB > 30 && likeA < likeB) {
        adjustAttitude(game, p.id, a, -6, '譴責了我們的朋友');
      } else if (likeB < -30) {
        adjustAttitude(game, p.id, a, 5, '譴責了共同的敵人');
      }
    });
    log(game, displayName(game, a) + ' 公開譴責 ' + displayName(game, b) + '！', 'denounce');
    return { ok: true, until: rel.denouncedUntil };
  }
  civ.denounce = denounce;

  function compliment(game, a, b) {
    if (!hasMet(game, a, b)) return { ok: false, reason: '尚未相遇' };
    var rel = relation(game, a, b);
    var turn = turnOf(game);
    if (rel.lastComplimentTurn && turn - rel.lastComplimentTurn < 10) {
      return { ok: false, reason: '剛稱讚過不久' };
    }
    rel.lastComplimentTurn = turn;
    var ev = evaluateAgenda(game, b, a);
    var gain = ev && ev.delta > 0 ? 4 : 2;
    adjustAttitude(game, b, a, gain, '收到外交稱讚');
    log(game, displayName(game, a) + ' 向 ' + displayName(game, b) + ' 表達敬意。');
    return { ok: true, gain: gain };
  }
  civ.compliment = compliment;

  function insult(game, a, b) {
    if (!hasMet(game, a, b)) return { ok: false, reason: '尚未相遇' };
    adjustAttitude(game, b, a, -8, '遭到外交侮辱');
    addGrievances(game, b, a, 15, '使節遭到羞辱');
    log(game, displayName(game, a) + ' 羞辱了 ' + displayName(game, b) + ' 的使節！', 'insult');
    return { ok: true };
  }
  civ.insult = insult;

  function sendGift(game, a, b, gold) {
    var pa = playerById(game, a), pb = playerById(game, b);
    if (!pa || !pb) return { ok: false, reason: '玩家不存在' };
    gold = Math.floor(num(gold, 0));
    if (gold <= 0) return { ok: false, reason: '金額必須為正' };
    if (pa.gold < gold) return { ok: false, reason: '金幣不足' };
    pa.gold -= gold;
    pb.gold += gold;
    var relAB = relation(game, a, b), relBA = relation(game, b, a);
    relAB.giftsGiven += gold;
    relBA.giftsReceived += gold;
    var era = eraIndex(game, pa);
    var gain = clamp(Math.round(gold / (30 + era * 25)), 1, 15);
    adjustAttitude(game, b, a, gain, '收到慷慨的贈禮');
    forgiveGrievances(game, b, a, gold * 0.1);
    log(game, displayName(game, a) + ' 贈送 ' + gold + ' 金幣給 ' + displayName(game, b) + '。');
    return { ok: true, gold: gold, attitudeGain: gain };
  }
  civ.sendGift = sendGift;

  // ---------- 性格與議程指派 ----------
  function generatePersonality(game, player) {
    var d = civDefOf(player);
    var base = defaultPersonality();
    var src = null;
    if (d) src = d.personality || d.traits || d.ai || null;
    if (isObj(src)) {
      Object.keys(base).forEach(function (k) {
        if (typeof src[k] === 'number') {
          // 資料可能是 0..1 或 0..10，自動正規化
          base[k] = src[k] > 1 ? clamp(src[k] / 10, 0, 1) : clamp(src[k], 0, 1);
        }
      });
    }
    // 議程權重微調性格
    var agendaId = (d && (d.agendaId || d.agenda)) || (player && player.agendaId);
    var def = agendaDef(agendaId);
    if (def && def.weights) {
      Object.keys(def.weights).forEach(function (k) {
        if (base[k] !== undefined) base[k] = clamp(base[k] + def.weights[k] * 0.18, 0, 1);
      });
    }
    // 個體隨機抖動（±0.12），讓每局領袖略有不同
    Object.keys(base).forEach(function (k) {
      base[k] = clamp(base[k] + (rand(game) - 0.5) * 0.24, 0.02, 0.98);
    });
    if (player && player.isCityState) {
      base.aggression = clamp(base.aggression * 0.4, 0, 1);
      base.expansion = 0.05;
      base.loyalty = clamp(base.loyalty + 0.2, 0, 1);
    }
    if (player && player.isBarbarian) {
      base.aggression = 0.95;
      base.loyalty = 0.05;
      base.trade = 0.15;
    }
    return base;
  }
  civ.generatePersonality = generatePersonality;

  function assignAgendas(game, player) {
    if (!player) return null;
    ensurePlayerFields(game, player);
    var d = civDefOf(player);
    var primary = player.agendaId || (d && (d.agendaId || d.agenda)) || null;
    if (!agendaDef(primary)) {
      // 依性格挑最契合的議程，否則隨機
      primary = pickAgendaByPersonality(game, player);
    }
    player.agendaId = primary;
    if (!player.secondaryAgendaId || player.secondaryAgendaId === primary) {
      var pool = AGENDA_DEFS.filter(function (x) { return x.id !== primary; });
      player.secondaryAgendaId = pick(game, pool).id;
    }
    if (!player.hiddenAgendaId) {
      var pool2 = AGENDA_DEFS.filter(function (x) {
        return x.id !== primary && x.id !== player.secondaryAgendaId;
      });
      player.hiddenAgendaId = pick(game, pool2).id;
      player.hiddenAgendaRevealed = false;
    }
    // 若性格仍是全預設值，依領袖資料重新生成
    var p = player.personality;
    var allDefault = Object.keys(p).every(function (k) { return p[k] === 0.5; });
    if (allDefault) player.personality = generatePersonality(game, player);
    return {
      agendaId: player.agendaId,
      secondaryAgendaId: player.secondaryAgendaId,
      hiddenAgendaId: player.hiddenAgendaId
    };
  }
  civ.assignAgendas = assignAgendas;

  function pickAgendaByPersonality(game, player) {
    var p = (player && player.personality) || defaultPersonality();
    var best = null, bestScore = -Infinity;
    AGENDA_DEFS.forEach(function (def) {
      var score = rand(game) * 0.35;
      Object.keys(def.weights || {}).forEach(function (k) {
        score += def.weights[k] * (num(p[k], 0.5) - 0.5);
      });
      if (score > bestScore) { bestScore = score; best = def; }
    });
    return best ? best.id : 'loyalist';
  }

  function revealHiddenAgenda(game, observerId, targetId) {
    var target = playerById(game, targetId);
    if (!target) return { ok: false, reason: '玩家不存在' };
    if (!target.hiddenAgendaId) assignAgendas(game, target);
    target.hiddenAgendaRevealed = true;
    var def = agendaDef(target.hiddenAgendaId);
    log(game, '情報顯示：' + displayName(game, targetId) + ' 的隱藏議程是「' +
      (def ? def.name : target.hiddenAgendaId) + '」。', 'intel');
    return { ok: true, agendaId: target.hiddenAgendaId, name: def ? def.name : null };
  }
  civ.revealHiddenAgenda = revealHiddenAgenda;

  // ---------- 議程評估 ----------
  function metric(game, player, key) {
    if (!player) return 0;
    switch (key) {
      case 'cities': return citiesOf(game, player.id).length;
      case 'army': return armyStrength(game, player.id);
      case 'gold': return num(player.gold, 0);
      case 'faith': return num(player.faith, 0);
      case 'science': return num(player.sciencePerTurn, countKeys(player.techs) * 4);
      case 'culture': return num(player.culturePerTurn, countKeys(player.civics) * 4);
      case 'techs': return countKeys(player.techs);
      case 'civics': return countKeys(player.civics);
      case 'wonders': return countKeys(player.wonders) + statOf(player, 'wondersBuilt');
      case 'tradeRoutes':
        return arr(player.tradeRoutes).length + statOf(player, 'tradeRoutesActive');
      case 'population': {
        var sum = 0;
        citiesOf(game, player.id).forEach(function (c) { sum += num(c.population, 1); });
        return sum;
      }
      case 'greatPeople': return statOf(player, 'greatPeopleRecruited');
      case 'districts': {
        var n = 0;
        citiesOf(game, player.id).forEach(function (c) { n += countKeys(c.districts); });
        return n + statOf(player, 'districtsBuilt');
      }
      default: return statOf(player, key);
    }
  }
  civ.diploMetric = metric;

  function religionOf(player) {
    if (!player) return null;
    return player.religionId || player.foundedReligionId || player.majorityReligionId ||
      player.religion || null;
  }
  function governmentOf(player) {
    if (!player) return null;
    return player.governmentId || player.government || null;
  }
  function settlersNear(game, ownerId, targetId, radius) {
    var targets = citiesOf(game, targetId);
    if (!targets.length) return 0;
    var count = 0;
    unitsOf(game, ownerId).forEach(function (u) {
      if (u.type !== 'settler' && u.unitType !== 'settler') return;
      for (var i = 0; i < targets.length; i++) {
        if (hexDist(u, targets[i]) <= radius) { count++; break; }
      }
    });
    return count;
  }
  function militaryNear(game, ownerId, targetId, radius) {
    var targets = citiesOf(game, targetId);
    if (!targets.length) return 0;
    var count = 0;
    unitsOf(game, ownerId).forEach(function (u) {
      if (u.type === 'settler' || u.type === 'builder' || u.type === 'trader') return;
      for (var i = 0; i < targets.length; i++) {
        if (hexDist(u, targets[i]) <= radius) { count++; break; }
      }
    });
    return count;
  }
  function coastalCities(game, pid) {
    return citiesOf(game, pid).filter(function (c) {
      return c.coastal || c.isCoastal || c.harbor;
    }).length;
  }
  function navalUnits(game, pid) {
    return unitsOf(game, pid).filter(function (u) {
      return u.domain === 'sea' || u.naval ||
        ['galley', 'quadrireme', 'caravel', 'frigate', 'battleship', 'submarine']
          .indexOf(u.type) >= 0;
    }).length;
  }
  function luxuryCount(player) {
    if (!player || !isObj(player.resources)) return 0;
    var lux = player.resources.luxury || player.resources.luxuries || {};
    return Object.keys(lux).filter(function (k) { return num(lux[k], 0) > 0; }).length;
  }
  function strategicCount(player) {
    if (!player || !isObj(player.resources)) return 0;
    var s = player.resources.strategic || player.resources.strategics || {};
    return Object.keys(s).filter(function (k) { return num(s[k], 0) > 0; }).length;
  }

  function scoreAgenda(game, observer, target, agendaId, scale) {
    var reasons = [];
    var delta = 0;
    function add(d, text) {
      if (!d) return;
      delta += d * scale;
      reasons.push({ delta: Math.round(d * scale), text: text });
    }
    var dist = nearestCityDistance(game, observer.id, target.id);
    var myCities = metric(game, observer, 'cities');
    var theirCities = metric(game, target, 'cities');
    var myArmy = metric(game, observer, 'army');
    var theirArmy = metric(game, target, 'army');
    var rel = relation(game, observer.id, target.id);
    switch (agendaId) {
      case 'expansionist': {
        var settlers = settlersNear(game, target.id, observer.id, 6);
        if (settlers > 0) add(-12 * settlers, '對方的開拓者在我們邊境徘徊');
        if (dist <= 5) add(-10, '對方城市離我們太近');
        else if (dist > 14) add(6, '彼此版圖互不侵犯');
        if (theirCities > myCities + 3) add(-8, '對方版圖擴張過快');
        break;
      }
      case 'religious': {
        var myRel = religionOf(observer), theirRel = religionOf(target);
        if (myRel && theirRel && String(myRel) === String(theirRel)) {
          add(18, '同屬一個信仰');
        } else if (myRel && theirRel) {
          add(-14, '信仰不同，異教徒');
        }
        if (statOf(target, 'citiesConverted') > 0 && myRel &&
            String(theirRel) !== String(myRel)) {
          add(-10, '對方積極向外傳教');
        }
        if (metric(game, target, 'faith') > 300) add(5, '對方信仰虔誠');
        break;
      }
      case 'trader': {
        var routes = rel ? rel.tradeRoutes : 0;
        if (routes > 0) add(6 * Math.min(3, routes), '與我們有商路往來');
        else add(-4, '未與我們通商');
        if (rel && rel.openBorders) add(8, '開放邊界促進貿易');
        if (isEmbargoed(game, target.id)) add(-10, '對方遭貿易禁運');
        if (metric(game, target, 'tradeRoutes') >= 4) add(6, '貿易網絡發達');
        break;
      }
      case 'environmentalist': {
        var chopped = statOf(target, 'featuresChopped') + statOf(target, 'forestsChopped');
        if (chopped > 0) add(-Math.min(24, chopped * 2), '對方大肆砍伐森林雨林');
        else add(8, '對方保留原始地貌');
        var co2 = statOf(target, 'co2Emissions');
        if (co2 > 100) add(-10, '對方碳排放驚人');
        break;
      }
      case 'militarist': {
        if (theirArmy > myArmy * 1.2) add(14, '尊敬對方強大的軍隊');
        else if (theirArmy < myArmy * 0.45) add(-12, '蔑視對方弱小的軍隊');
        else add(4, '軍力旗鼓相當，值得尊敬');
        if (statOf(target, 'unitsKilled') > 10) add(5, '對方戰功彪炳');
        break;
      }
      case 'wonder_builder': {
        var myW = metric(game, observer, 'wonders');
        var theirW = metric(game, target, 'wonders');
        if (theirW > myW) add(-8 - (theirW - myW) * 3, '嫉妒對方的奇觀');
        else if (theirW > 0) add(6, '同為奇觀愛好者');
        if (statOf(target, 'wondersStolenFromUs') > 0) add(-18, '對方搶走了我們想建的奇觀');
        break;
      }
      case 'scientist': {
        var diff = metric(game, target, 'techs') - metric(game, observer, 'techs');
        if (diff >= 3) add(14, '對方科技領先，值得學習');
        else if (diff <= -5) add(-10, '對方科技落後');
        else add(4, '科技水準相近');
        if (rel && rel.allianceType === 'research') add(10, '科研同盟夥伴');
        break;
      }
      case 'culturalist': {
        var cDiff = metric(game, target, 'culture') - metric(game, observer, 'culture');
        if (cDiff > 10) add(12, '對方文化繁榮');
        else if (cDiff < -15) add(-6, '對方文化貧瘠');
        if (metric(game, target, 'greatPeople') >= 3) add(6, '對方偉人輩出');
        break;
      }
      case 'isolationist': {
        if (dist <= 6) add(-16, '鄰居離得太近');
        else if (dist > 16) add(10, '距離產生美');
        if (rel && rel.tradeRoutes > 2) add(-6, '往來過於密切');
        break;
      }
      case 'loyalist': {
        if (rel && (rel.state === 'alliance' || rel.state === 'friendship')) {
          add(16, '珍視我們的盟誼');
        }
        if (statOf(target, 'alliancesBroken') > 0) add(-20, '對方曾背棄盟友');
        if (rel && rel.promisesBroken > 0) add(-14, '對方曾違背承諾');
        if (rel && rel.trust > 70) add(8, '對方值得信賴');
        break;
      }
      case 'opportunist': {
        if (theirArmy < myArmy * 0.5) add(-14, '對方弱小可欺');
        else if (theirArmy > myArmy * 1.3) add(12, '對方強大，不宜招惹');
        if (target.warWeariness > 60) add(-8, '對方厭戰情緒高漲');
        break;
      }
      case 'peacemaker': {
        if (statOf(target, 'warsDeclared') > 0) {
          add(-Math.min(24, statOf(target, 'warsDeclared') * 6), '對方屢次發動戰爭');
        } else add(10, '對方熱愛和平');
        if (statOf(target, 'citiesCaptured') > 0) {
          add(-Math.min(20, statOf(target, 'citiesCaptured') * 5), '對方征服了他人的城市');
        }
        break;
      }
      case 'warmonger': {
        if (statOf(target, 'citiesCaptured') > 0) add(12, '欣賞對方的征服戰績');
        if (theirArmy < myArmy * 0.4) add(-10, '瞧不起弱者');
        if (statOf(target, 'warsDeclared') === 0) add(-5, '對方太過膽小和平');
        break;
      }
      case 'gold_hoarder': {
        var gold = metric(game, target, 'gold');
        if (gold > 1500) add(14, '對方國庫充盈');
        else if (gold < 50) add(-10, '對方窮困潦倒');
        if (num(target.goldPerTurn, 0) > 60) add(6, '對方財源滾滾');
        break;
      }
      case 'city_state_patron': {
        if (statOf(target, 'cityStatesConquered') > 0) {
          add(-22, '對方征服了城邦');
        }
        var suz = suzerainCount(game, target.id);
        if (suz > 0) add(6 * Math.min(3, suz), '對方是城邦的宗主國');
        break;
      }
      case 'naval_power': {
        var navy = navalUnits(game, target.id);
        if (navy >= 4) add(12, '尊敬對方的海軍');
        if (coastalCities(game, target.id) > coastalCities(game, observer.id) + 2) {
          add(-8, '警惕對方的沿海擴張');
        }
        break;
      }
      case 'industrialist': {
        var ind = statOf(target, 'industrialZones') + metric(game, target, 'districts');
        if (ind >= 6) add(12, '對方工業發達');
        else if (ind <= 1 && eraIndex(game, target) >= 4) add(-8, '對方工業落後');
        break;
      }
      case 'spy_master': {
        if (statOf(target, 'spiesCaught') > 0) add(-12, '對方抓到了我們的間諜');
        if (statOf(target, 'counterSpyMissions') > 2) add(8, '對方反間諜嚴密，令人敬佩');
        break;
      }
      case 'great_people': {
        var gp = metric(game, target, 'greatPeople');
        if (gp > metric(game, observer, 'greatPeople')) add(-10, '嫉妒對方招募的偉人');
        else if (gp > 0) add(4, '同樣重視偉人');
        break;
      }
      case 'tourist': {
        if (rel && rel.openBorders) add(12, '開放邊界歡迎遊客');
        else add(-6, '邊界封閉，觀光受阻');
        if (num(target.tourismPerTurn, 0) > 40) add(6, '對方觀光業興盛');
        break;
      }
      case 'survivalist': {
        var near = militaryNear(game, target.id, observer.id, 5);
        if (near > 0) add(-8 * Math.min(3, near), '對方大軍壓境');
        if (theirArmy > myArmy * 1.5 && dist <= 10) add(-12, '強鄰在側，寢食難安');
        if (dist > 18) add(8, '威脅遙遠，稍感安心');
        break;
      }
      case 'ideologue': {
        var myGov = governmentOf(observer), theirGov = governmentOf(target);
        if (myGov && theirGov && String(myGov) === String(theirGov)) {
          add(16, '相同政體，意識形態相近');
        } else if (myGov && theirGov && eraIndex(game, observer) >= 5) {
          add(-14, '意識形態對立');
        }
        break;
      }
      case 'resource_monopolist': {
        var lux = luxuryCount(target), strat = strategicCount(target);
        if (lux >= 4) add(-10, '嫉妒對方的奢侈品');
        if (strat >= 3) add(-8, '對方壟斷戰略資源');
        if (lux === 0 && strat === 0) add(5, '對方資源貧乏，不足為懼');
        break;
      }
      case 'revenge_seeker': {
        if (rel && rel.grievances > 50) add(-18, '舊怨未了');
        else if (rel && rel.grievances > 0) add(-8, '記得對方的冒犯');
        else add(6, '彼此無冤無仇');
        break;
      }
      default: {
        var compat = personalityCompatibility(observer, target);
        add(Math.round((compat - 0.5) * 24), '性格相容程度');
        break;
      }
    }
    return { delta: Math.round(delta), reasons: reasons };
  }

  function evaluateAgenda(game, observerId, targetId) {
    var observer = playerById(game, observerId);
    var target = playerById(game, targetId);
    if (!observer || !target) return { delta: 0, reasons: [], agendaId: null };
    ensurePlayerFields(game, observer);
    ensurePlayerFields(game, target);
    if (isMajor(observer) && !observer.agendaId) assignAgendas(game, observer);
    var total = 0;
    var reasons = [];
    var primary = scoreAgenda(game, observer, target, observer.agendaId, 1);
    total += primary.delta;
    reasons = reasons.concat(primary.reasons);
    if (observer.secondaryAgendaId) {
      var secondary = scoreAgenda(game, observer, target, observer.secondaryAgendaId, 0.55);
      total += secondary.delta;
      reasons = reasons.concat(secondary.reasons);
    }
    if (observer.hiddenAgendaId && observer.hiddenAgendaRevealed) {
      var hidden = scoreAgenda(game, observer, target, observer.hiddenAgendaId, 0.4);
      total += hidden.delta;
      reasons = reasons.concat(hidden.reasons);
    } else if (observer.hiddenAgendaId) {
      // 未揭露的隱藏議程仍悄悄影響（權重更低）
      var secret = scoreAgenda(game, observer, target, observer.hiddenAgendaId, 0.3);
      total += secret.delta;
    }
    // 通用因素：距離、共同敵人、共同盟友
    var dist = nearestCityDistance(game, observerId, targetId);
    if (dist <= 4) { total -= 6; reasons.push({ delta: -6, text: '領土緊鄰，摩擦不斷' }); }
    var common = commonEnemies(game, observerId, targetId);
    if (common.length) {
      var bonus = Math.min(15, common.length * 6);
      total += bonus;
      reasons.push({ delta: bonus, text: '共同的敵人：' + common.map(function (id) {
        return displayName(game, id);
      }).join('、') });
    }
    var sharedAllies = commonAllies(game, observerId, targetId);
    if (sharedAllies.length) {
      var ab = Math.min(10, sharedAllies.length * 4);
      total += ab;
      reasons.push({ delta: ab, text: '擁有共同盟友' });
    }
    reasons.sort(function (x, y) { return Math.abs(y.delta) - Math.abs(x.delta); });
    return {
      delta: clamp(Math.round(total), -100, 100),
      reasons: reasons,
      agendaId: observer.agendaId,
      agendaName: agendaDef(observer.agendaId) ? agendaDef(observer.agendaId).name : null,
      secondaryAgendaId: observer.secondaryAgendaId
    };
  }
  civ.evaluateAgenda = evaluateAgenda;

  function commonEnemies(game, a, b) {
    var out = [];
    majorPlayers(game).forEach(function (p) {
      if (String(p.id) === String(a) || String(p.id) === String(b)) return;
      var ra = relation(game, a, p.id), rb = relation(game, b, p.id);
      if (ra && rb && ra.state === 'war' && rb.state === 'war') out.push(p.id);
    });
    return out;
  }
  civ.commonEnemies = commonEnemies;

  function commonAllies(game, a, b) {
    var out = [];
    majorPlayers(game).forEach(function (p) {
      if (String(p.id) === String(a) || String(p.id) === String(b)) return;
      var ra = relation(game, a, p.id), rb = relation(game, b, p.id);
      var allyA = ra && (ra.state === 'alliance' || ra.state === 'friendship');
      var allyB = rb && (rb.state === 'alliance' || rb.state === 'friendship');
      if (allyA && allyB) out.push(p.id);
    });
    return out;
  }
  civ.commonAllies = commonAllies;

  function alliesOf(game, pid) {
    var out = [];
    majorPlayers(game).forEach(function (p) {
      if (String(p.id) === String(pid)) return;
      var rel = relation(game, pid, p.id);
      if (rel && rel.state === 'alliance') out.push(p.id);
    });
    return out;
  }
  civ.alliesOf = alliesOf;

  function friendsOf(game, pid) {
    var out = [];
    majorPlayers(game).forEach(function (p) {
      if (String(p.id) === String(pid)) return;
      var rel = relation(game, pid, p.id);
      if (rel && (rel.state === 'friendship' || rel.state === 'alliance')) out.push(p.id);
    });
    return out;
  }
  civ.friendsOf = friendsOf;

  function enemiesOf(game, pid) {
    var out = [];
    alivePlayers(game).forEach(function (p) {
      if (String(p.id) === String(pid)) return;
      var rel = relation(game, pid, p.id);
      if (rel && rel.state === 'war') out.push(p.id);
    });
    return out;
  }
  civ.enemiesOf = enemiesOf;

  function isAtWar(game, a, b) {
    var rel = relation(game, a, b);
    return !!rel && rel.state === 'war';
  }
  civ.isAtWar = isAtWar;

  // ---------- 戰爭與和平 ----------
  function canDeclareWar(game, a, b, opts) {
    opts = opts || {};
    var pa = playerById(game, a), pb = playerById(game, b);
    if (!pa || !pb) return { ok: false, reason: '玩家不存在' };
    if (String(a) === String(b)) return { ok: false, reason: '不能向自己宣戰' };
    if (pb.alive === false) return { ok: false, reason: '對方已被消滅' };
    if (!hasMet(game, a, b) && !pb.isBarbarian) return { ok: false, reason: '尚未相遇' };
    var rel = relation(game, a, b);
    if (rel.state === 'war') return { ok: false, reason: '已經在交戰' };
    if (rel.state === 'friendship' && !opts.force) {
      return { ok: false, reason: '友誼宣言期間不能宣戰' };
    }
    if (rel.state === 'alliance' && !opts.force) {
      return { ok: false, reason: '同盟期間不能宣戰' };
    }
    var turn = turnOf(game);
    if (rel.peaceTreatyUntil !== null && turn < rel.peaceTreatyUntil && !opts.force) {
      return {
        ok: false,
        reason: '和平條約有效至第 ' + rel.peaceTreatyUntil + ' 回合',
        until: rel.peaceTreatyUntil
      };
    }
    if (opts.casusBelli && opts.casusBelli !== 'none' && opts.casusBelli !== 'surprise') {
      var cb = CASUS_BELLI[opts.casusBelli];
      if (!cb) return { ok: false, reason: '未知的宣戰理由' };
      if (eraIndex(game, pa) < cb.unlockEra) {
        return { ok: false, reason: '「' + cb.name + '」需於' + ERA_NAMES[cb.unlockEra] + '解鎖' };
      }
      if (opts.casusBelli === 'formal' && rel.state !== 'denounced' && !opts.skipDenounce) {
        return { ok: false, reason: '正式戰爭須先譴責對方滿 5 回合' };
      }
      if (opts.casusBelli === 'religious') {
        var ra = religionOf(pa), rb = religionOf(pb);
        if (!ra || !rb || String(ra) === String(rb)) {
          return { ok: false, reason: '宗教戰爭須雙方信仰不同' };
        }
      }
      if (opts.casusBelli === 'colonial') {
        if (eraIndex(game, pa) - eraIndex(game, pb) < 2) {
          return { ok: false, reason: '殖民戰爭須科技領先對方至少兩個時代' };
        }
      }
      if (opts.casusBelli === 'protectorate' && !pb.isCityState) {
        var anyCs = cityStatePlayers(game).some(function (cs) {
          return String(suzerainOf(game, cs.id)) === String(a) &&
            isAtWar(game, b, cs.id);
        });
        if (!anyCs) return { ok: false, reason: '對方並未攻擊你的宗主城邦' };
      }
    }
    return { ok: true };
  }
  civ.canDeclareWar = canDeclareWar;

  function warGrievanceCost(game, a, b, opts) {
    opts = opts || {};
    var kind = opts.casusBelli || (opts.surprise ? 'surprise' : (opts.formal ? 'formal' : 'none'));
    var cb = CASUS_BELLI[kind] || CASUS_BELLI.none;
    var cost = cb.grievance;
    var pa = playerById(game, a), pb = playerById(game, b);
    // 對城邦宣戰額外怨恨（尤其有宗主國時）
    if (pb && pb.isCityState) {
      cost += 40;
      if (suzerainOf(game, b) !== null) cost += 40;
    }
    // 背棄友誼/同盟強行宣戰：天怒人怨
    var rel = relation(game, a, b);
    if (rel && rel.state === 'friendship') cost += 150;
    if (rel && rel.state === 'alliance') cost += 250;
    if (rel && rel.peaceTreatyUntil !== null && turnOf(game) < rel.peaceTreatyUntil) {
      cost += 200;
    }
    // 已累積的對方怨恨可抵銷部分（師出有名）
    if (rel && rel.grievances > 0) cost -= Math.min(cost * 0.7, rel.grievances * 0.5);
    return { kind: kind, name: cb.name, grievance: Math.max(0, Math.round(cost)) };
  }
  civ.warGrievanceCost = warGrievanceCost;

  function declareWar(game, a, b, opts) {
    opts = opts || {};
    var check = canDeclareWar(game, a, b, opts);
    if (!check.ok) return { ok: false, reason: check.reason };
    var pa = playerById(game, a), pb = playerById(game, b);
    ensurePlayerFields(game, pa);
    ensurePlayerFields(game, pb);
    var cost = warGrievanceCost(game, a, b, opts);
    var turn = turnOf(game);
    var relAB = relation(game, a, b), relBA = relation(game, b, a);
    var wasFriendship = relAB.state === 'friendship';
    var wasAlliance = relAB.state === 'alliance';
    relAB.state = 'war';
    relBA.state = 'war';
    relAB.warStartTurn = turn;
    relBA.warStartTurn = turn;
    relAB.friendshipUntil = null;
    relBA.friendshipUntil = null;
    relAB.allianceType = null;
    relBA.allianceType = null;
    relAB.allianceLevel = 0;
    relBA.allianceLevel = 0;
    relAB.openBorders = false;
    relBA.openBorders = false;
    relAB.defensivePact = false;
    relBA.defensivePact = false;
    relAB.warStats = { kills: 0, losses: 0, captures: 0, citiesLost: 0, pillaged: 0, damageDealt: 0 };
    relBA.warStats = { kills: 0, losses: 0, captures: 0, citiesLost: 0, pillaged: 0, damageDealt: 0 };
    bumpStat(pa, 'warsDeclared', 1);
    if (wasAlliance) bumpStat(pa, 'alliancesBroken', 1);
    // 受害方怨恨與好感崩盤
    addGrievances(game, b, a, cost.grievance, '對方發動「' + cost.name + '」');
    adjustAttitude(game, b, a, -50, '遭到宣戰');
    adjustAttitude(game, a, b, -30, '向對方宣戰');
    // 第三方反應：依與受害方關係與自身議程
    var thirdParty = [];
    majorPlayers(game).forEach(function (p) {
      if (String(p.id) === String(a) || String(p.id) === String(b)) return;
      if (!hasMet(game, p.id, a)) return;
      var likeVictim = hasMet(game, p.id, b) ? effectiveAttitude(game, p.id, b) : 0;
      var g = cost.grievance * 0.45;
      if (likeVictim > 30) g *= 1.6;
      else if (likeVictim < -40) g *= 0.25;
      if (p.agendaId === 'peacemaker') g *= 1.8;
      if (p.agendaId === 'warmonger') g *= 0.4;
      if (p.agendaId === 'city_state_patron' && pb.isCityState) g *= 2.2;
      if (g >= 5) {
        addGrievances(game, p.id, a, g, displayName(game, a) + ' 發動「' + cost.name + '」');
        thirdParty.push({ id: p.id, grievances: Math.round(g) });
      }
    });
    // 取消雙方進行中的交易（和平相關除外）
    arr(game.deals).forEach(function (deal) {
      var pair = (String(deal.from) === String(a) && String(deal.to) === String(b)) ||
        (String(deal.from) === String(b) && String(deal.to) === String(a));
      if (pair && !deal.peaceDeal) deal.turnsLeft = 0;
    });
    log(game, '⚔️ ' + displayName(game, a) + ' 向 ' + displayName(game, b) +
      ' 宣戰（' + cost.name + '）！', 'war');
    var joined = [];
    if (!opts.noDefensivePact) {
      joined = triggerDefensivePacts(game, a, b);
    }
    // 城邦跟隨宗主國參戰
    if (!opts.noCityStateFollow) {
      joined = joined.concat(cityStatesFollowSuzerain(game, a, b));
    }
    return {
      ok: true, casusBelli: cost.kind, grievance: cost.grievance,
      thirdParty: thirdParty, joinedWar: joined,
      betrayedFriendship: wasFriendship, betrayedAlliance: wasAlliance
    };
  }
  civ.declareWar = declareWar;

  function triggerDefensivePacts(game, attackerId, defenderId) {
    var joined = [];
    majorPlayers(game).forEach(function (p) {
      if (String(p.id) === String(attackerId) || String(p.id) === String(defenderId)) return;
      var rel = relation(game, p.id, defenderId);
      var isAlly = rel && (rel.state === 'alliance' || rel.defensivePact);
      if (!isAlly) return;
      if (isAtWar(game, p.id, attackerId)) return;
      var res = declareWar(game, p.id, attackerId, {
        casusBelli: 'emergency', noDefensivePact: true, force: true,
        skipDenounce: true
      });
      if (res.ok) {
        joined.push(p.id);
        log(game, '🛡️ ' + displayName(game, p.id) + ' 依防禦協定向 ' +
          displayName(game, attackerId) + ' 宣戰！', 'war');
      }
    });
    return joined;
  }
  civ.triggerDefensivePacts = triggerDefensivePacts;

  function cityStatesFollowSuzerain(game, a, b) {
    var joined = [];
    cityStatePlayers(game).forEach(function (cs) {
      var suz = suzerainOf(game, cs.id);
      if (suz === null) return;
      var foe = null;
      if (String(suz) === String(a)) foe = b;
      else if (String(suz) === String(b)) foe = a;
      if (foe === null || String(foe) === String(cs.id)) return;
      if (isAtWar(game, cs.id, foe)) return;
      var relCS = relation(game, cs.id, foe);
      var relFoe = relation(game, foe, cs.id);
      relCS.state = 'war';
      relFoe.state = 'war';
      relCS.warStartTurn = turnOf(game);
      relFoe.warStartTurn = turnOf(game);
      joined.push(cs.id);
      log(game, displayName(game, cs.id) + ' 跟隨宗主國參戰，對 ' +
        displayName(game, foe) + ' 宣戰。', 'war');
    });
    return joined;
  }
  civ.cityStatesFollowSuzerain = cityStatesFollowSuzerain;

  function recordWarEvent(game, actorId, foeId, kind, amount) {
    amount = num(amount, 1);
    var rel = relation(game, actorId, foeId);
    var relFoe = relation(game, foeId, actorId);
    var actor = playerById(game, actorId);
    if (!rel) return null;
    switch (kind) {
      case 'kill':
        rel.warStats.kills += amount;
        if (relFoe) relFoe.warStats.losses += amount;
        bumpStat(actor, 'unitsKilled', amount);
        break;
      case 'loss':
        rel.warStats.losses += amount;
        if (relFoe) relFoe.warStats.kills += amount;
        break;
      case 'capture':
        rel.warStats.captures += amount;
        if (relFoe) relFoe.warStats.citiesLost += amount;
        bumpStat(actor, 'citiesCaptured', amount);
        addGrievances(game, foeId, actorId, 60 * amount, '城市被攻陷');
        break;
      case 'pillage':
        rel.warStats.pillaged += amount;
        addGrievances(game, foeId, actorId, 12 * amount, '土地遭到劫掠');
        break;
      case 'damage':
        rel.warStats.damageDealt += amount;
        break;
      case 'nuke':
        rel.warStats.damageDealt += amount;
        addGrievances(game, foeId, actorId, 300, '遭到核武攻擊');
        majorPlayers(game).forEach(function (p) {
          if (String(p.id) !== String(actorId) && hasMet(game, p.id, actorId)) {
            addGrievances(game, p.id, actorId, 120, displayName(game, actorId) + ' 使用核武');
          }
        });
        break;
      default:
        return null;
    }
    // 戰爭疲勞累積
    if (actor) actor.warWeariness = clamp(num(actor.warWeariness, 0) + amount * 0.4, 0, 200);
    var foe = playerById(game, foeId);
    if (foe) foe.warWeariness = clamp(num(foe.warWeariness, 0) + amount * 0.6, 0, 200);
    return rel.warStats;
  }
  civ.recordWarEvent = recordWarEvent;

  function warScore(game, a, b) {
    var rel = relation(game, a, b);
    if (!rel) return 0;
    var s = rel.warStats;
    var score = 0;
    score += s.captures * 35;
    score -= s.citiesLost * 35;
    score += s.kills * 4;
    score -= s.losses * 4;
    score += s.pillaged * 2;
    score += Math.min(20, s.damageDealt * 0.02);
    var armyDiff = armyStrength(game, a) - armyStrength(game, b);
    score += clamp(armyDiff * 0.05, -25, 25);
    var cityDiff = citiesOf(game, a).length - citiesOf(game, b).length;
    score += clamp(cityDiff * 3, -18, 18);
    var foe = playerById(game, b);
    if (foe) score += clamp(num(foe.warWeariness, 0) * 0.15, 0, 20);
    return clamp(Math.round(score), -100, 100);
  }
  civ.warScore = warScore;

  function warDuration(game, a, b) {
    var rel = relation(game, a, b);
    if (!rel || rel.state !== 'war' || rel.warStartTurn === null) return 0;
    return Math.max(0, turnOf(game) - rel.warStartTurn);
  }
  civ.warDuration = warDuration;

  function peaceTermsValue(game, winnerId, loserId) {
    // 依戰況估算敗方應付的賠償（金幣等值）
    var score = warScore(game, winnerId, loserId);
    var era = eraIndex(game, playerById(game, winnerId));
    var base = Math.max(0, score) * (12 + era * 8);
    var rel = relation(game, winnerId, loserId);
    if (rel) base += rel.warStats.captures * 150;
    return Math.round(base);
  }
  civ.peaceTermsValue = peaceTermsValue;

  function makePeace(game, a, b, terms) {
    terms = terms || {};
    var pa = playerById(game, a), pb = playerById(game, b);
    if (!pa || !pb) return { ok: false, reason: '玩家不存在' };
    var relAB = relation(game, a, b), relBA = relation(game, b, a);
    if (relAB.state !== 'war') return { ok: false, reason: '雙方並未交戰' };
    var turn = turnOf(game);
    var applied = [];
    // 賠償金：terms.goldFromB / goldFromA 或 {gold, payer}
    var goldFromB = num(terms.goldFromB, 0);
    var goldFromA = num(terms.goldFromA, 0);
    if (terms.gold && terms.payer !== undefined) {
      if (String(terms.payer) === String(b)) goldFromB += num(terms.gold, 0);
      else if (String(terms.payer) === String(a)) goldFromA += num(terms.gold, 0);
    }
    if (goldFromB > 0) {
      var payB = Math.min(Math.floor(goldFromB), Math.max(0, Math.floor(pb.gold)));
      pb.gold -= payB; pa.gold += payB;
      applied.push({ type: 'gold', from: b, to: a, amount: payB });
    }
    if (goldFromA > 0) {
      var payA = Math.min(Math.floor(goldFromA), Math.max(0, Math.floor(pa.gold)));
      pa.gold -= payA; pb.gold += payA;
      applied.push({ type: 'gold', from: a, to: b, amount: payA });
    }
    // 每回合賠償以交易形式登記
    if (num(terms.goldPerTurnFromB, 0) > 0) {
      registerPerTurnPayment(game, b, a, terms.goldPerTurnFromB, terms.turns || 30, '戰爭賠償');
      applied.push({ type: 'goldPerTurn', from: b, to: a, amount: terms.goldPerTurnFromB });
    }
    if (num(terms.goldPerTurnFromA, 0) > 0) {
      registerPerTurnPayment(game, a, b, terms.goldPerTurnFromA, terms.turns || 30, '戰爭賠償');
      applied.push({ type: 'goldPerTurn', from: a, to: b, amount: terms.goldPerTurnFromA });
    }
    // 割讓城市
    arr(terms.citiesToA).forEach(function (cityId) {
      var res = cedeCity(game, b, a, cityId);
      if (res.ok) applied.push({ type: 'city', from: b, to: a, cityId: cityId });
    });
    arr(terms.citiesToB).forEach(function (cityId) {
      var res = cedeCity(game, a, b, cityId);
      if (res.ok) applied.push({ type: 'city', from: a, to: b, cityId: cityId });
    });
    // 歸還被佔城市（依 originalOwner）
    if (terms.returnCities) {
      arr(game.cities).forEach(function (city) {
        var orig = city.originalOwnerId !== undefined ? city.originalOwnerId : city.originalOwner;
        if (orig === undefined || orig === null) return;
        var owner = cityOwner(city);
        if (String(owner) === String(a) && String(orig) === String(b)) {
          cedeCity(game, a, b, city.id);
          applied.push({ type: 'returnCity', from: a, to: b, cityId: city.id });
        } else if (String(owner) === String(b) && String(orig) === String(a)) {
          cedeCity(game, b, a, city.id);
          applied.push({ type: 'returnCity', from: b, to: a, cityId: city.id });
        }
      });
    }
    relAB.state = 'peace';
    relBA.state = 'peace';
    relAB.warStartTurn = null;
    relBA.warStartTurn = null;
    var treatyTurns = num(terms.treatyTurns, 30);
    relAB.peaceTreatyUntil = turn + treatyTurns;
    relBA.peaceTreatyUntil = turn + treatyTurns;
    adjustAttitude(game, a, b, 8, '簽訂和平條約');
    adjustAttitude(game, b, a, 8, '簽訂和平條約');
    pa.warWeariness = clamp(num(pa.warWeariness, 0) * 0.5, 0, 200);
    pb.warWeariness = clamp(num(pb.warWeariness, 0) * 0.5, 0, 200);
    // 城邦隨宗主國停戰
    cityStatePlayers(game).forEach(function (cs) {
      var suz = suzerainOf(game, cs.id);
      if (suz === null) return;
      var foe = null;
      if (String(suz) === String(a)) foe = b;
      else if (String(suz) === String(b)) foe = a;
      if (foe === null) return;
      var r1 = relation(game, cs.id, foe), r2 = relation(game, foe, cs.id);
      if (r1 && r1.state === 'war') {
        r1.state = 'peace'; r1.warStartTurn = null;
        r1.peaceTreatyUntil = turn + treatyTurns;
      }
      if (r2 && r2.state === 'war') {
        r2.state = 'peace'; r2.warStartTurn = null;
        r2.peaceTreatyUntil = turn + treatyTurns;
      }
    });
    log(game, '🕊️ ' + displayName(game, a) + ' 與 ' + displayName(game, b) +
      ' 簽訂和平條約（' + treatyTurns + ' 回合內不得再戰）。', 'peace');
    return { ok: true, applied: applied, peaceTreatyUntil: relAB.peaceTreatyUntil };
  }
  civ.makePeace = makePeace;

  function cedeCity(game, fromId, toId, cityId) {
    var city = null;
    arr(game.cities).forEach(function (c) {
      if (String(c.id) === String(cityId)) city = c;
    });
    if (!city) return { ok: false, reason: '城市不存在' };
    if (String(cityOwner(city)) !== String(fromId)) {
      return { ok: false, reason: '城市不屬於割讓方' };
    }
    if (city.isCapital || city.capital) {
      var remaining = citiesOf(game, fromId).length;
      if (remaining <= 1) return { ok: false, reason: '不能割讓最後的首都' };
    }
    if (city.ownerId !== undefined) city.ownerId = toId;
    else city.owner = toId;
    city.occupied = false;
    city.loyalty = 50;
    addGrievances(game, fromId, toId, 30, '被迫割讓城市「' + (city.name || cityId) + '」');
    log(game, displayName(game, fromId) + ' 將城市「' + (city.name || cityId) +
      '」割讓給 ' + displayName(game, toId) + '。', 'peace');
    return { ok: true, cityId: cityId };
  }
  civ.cedeCity = cedeCity;

  function proposeJointWar(game, proposerId, partnerId, targetId, opts) {
    opts = opts || {};
    var proposer = playerById(game, proposerId);
    var partner = playerById(game, partnerId);
    var target = playerById(game, targetId);
    if (!proposer || !partner || !target) return { ok: false, reason: '玩家不存在' };
    if (String(proposerId) === String(targetId) || String(partnerId) === String(targetId)) {
      return { ok: false, reason: '目標不能是參與者' };
    }
    if (!hasMet(game, proposerId, partnerId) || !hasMet(game, proposerId, targetId)) {
      return { ok: false, reason: '尚未與相關文明相遇' };
    }
    var proposal = {
      id: nextId(game, 'jointWar'),
      proposer: proposerId,
      partner: partnerId,
      target: targetId,
      createdTurn: turnOf(game),
      expiresTurn: turnOf(game) + num(opts.validTurns, 10),
      bribeGold: num(opts.bribeGold, 0),
      status: 'pending'
    };
    if (!Array.isArray(game.jointWarProposals)) game.jointWarProposals = [];
    game.jointWarProposals.push(proposal);
    var verdict = { accepted: false, reason: '等待回覆' };
    if (!partner.isHuman) {
      verdict = evaluateJointWar(game, proposal);
      if (verdict.accepted) executeJointWar(game, proposal.id);
      else proposal.status = 'rejected';
    }
    return { ok: true, proposal: proposal, verdict: verdict };
  }
  civ.proposeJointWar = proposeJointWar;

  function evaluateJointWar(game, proposal) {
    var partner = playerById(game, proposal.partner);
    if (!partner) return { accepted: false, reason: '玩家不存在' };
    var check = canDeclareWar(game, proposal.partner, proposal.target, { force: false });
    if (!check.ok) return { accepted: false, reason: check.reason };
    if (!isAtWar(game, proposal.proposer, proposal.target)) {
      var proposerCheck = canDeclareWar(game, proposal.proposer, proposal.target,
        { force: false });
      if (!proposerCheck.ok) {
        return { accepted: false, reason: '提案方無法宣戰：' + proposerCheck.reason };
      }
    }
    var score = 0;
    score += effectiveAttitude(game, proposal.partner, proposal.proposer) * 0.5;
    score -= effectiveAttitude(game, proposal.partner, proposal.target) * 0.7;
    score += (partner.personality.aggression - 0.5) * 60;
    score += (partner.personality.loyalty - 0.5) * 20;
    var myArmy = armyStrength(game, proposal.partner);
    var targetArmy = armyStrength(game, proposal.target);
    if (myArmy + armyStrength(game, proposal.proposer) > targetArmy * 1.2) score += 25;
    else score -= 25;
    if (nearestCityDistance(game, proposal.partner, proposal.target) > 18) score -= 20;
    score += Math.min(30, num(proposal.bribeGold, 0) / 20);
    if (enemiesOf(game, proposal.partner).length >= 2) score -= 30;
    return {
      accepted: score > 10,
      score: Math.round(score),
      reason: score > 10 ? '願意共同對敵' : '時機未到，婉拒聯合作戰'
    };
  }
  civ.evaluateJointWar = evaluateJointWar;

  function executeJointWar(game, proposalId) {
    var proposal = null;
    arr(game.jointWarProposals).forEach(function (p) {
      if (String(p.id) === String(proposalId)) proposal = p;
    });
    if (!proposal) return { ok: false, reason: '提案不存在' };
    if (proposal.status !== 'pending') return { ok: false, reason: '提案已處理' };
    if (turnOf(game) > proposal.expiresTurn) {
      proposal.status = 'expired';
      return { ok: false, reason: '提案已過期' };
    }
    proposal.status = 'accepted';
    var proposer = playerById(game, proposal.proposer);
    var partner = playerById(game, proposal.partner);
    if (proposal.bribeGold > 0 && proposer && partner) {
      var pay = Math.min(proposal.bribeGold, Math.max(0, proposer.gold));
      proposer.gold -= pay;
      partner.gold += pay;
    }
    var results = [];
    [proposal.proposer, proposal.partner].forEach(function (pid) {
      if (!isAtWar(game, pid, proposal.target)) {
        results.push(declareWar(game, pid, proposal.target, {
          casusBelli: 'formal', skipDenounce: true
        }));
      }
    });
    adjustBoth(game, proposal.proposer, proposal.partner, 12, 12, '聯合作戰的情誼');
    log(game, '⚔️ ' + displayName(game, proposal.proposer) + ' 與 ' +
      displayName(game, proposal.partner) + ' 聯手向 ' +
      displayName(game, proposal.target) + ' 宣戰！', 'war');
    return { ok: true, results: results };
  }
  civ.executeJointWar = executeJointWar;

  function warWearinessEffects(game, pid) {
    var p = playerById(game, pid);
    if (!p) return { amenityPenalty: 0, productionPenalty: 0, label: '無' };
    var w = num(p.warWeariness, 0);
    var label = '無';
    if (w >= 100) label = '民怨沸騰';
    else if (w >= 60) label = '厭戰嚴重';
    else if (w >= 30) label = '厭戰情緒蔓延';
    else if (w >= 10) label = '略有厭戰';
    return {
      warWeariness: Math.round(w),
      amenityPenalty: Math.floor(w / 25),
      productionPenalty: clamp(w / 400, 0, 0.4),
      growthPenalty: clamp(w / 500, 0, 0.3),
      label: label,
      atWarWith: enemiesOf(game, pid)
    };
  }
  civ.warWearinessEffects = warWearinessEffects;

  // ---------- 交易與協議 ----------
  // deal {id, from, to, itemsFrom:[], itemsTo:[], turnsLeft, createdTurn}
  // itemsFrom = from 付出（to 收到），itemsTo = to 付出（from 收到）。
  // item {type, amount?, resource?, cityId?, turns?, allianceType?, targetId?}
  function resourceStock(player, kind, name) {
    if (!player || !isObj(player.resources)) return 0;
    var bucket = player.resources[kind] ||
      (kind === 'luxury' ? player.resources.luxuries : player.resources.strategics) || {};
    return num(bucket[name], 0);
  }
  function addResource(player, kind, name, delta) {
    if (!player || !name) return;
    if (!isObj(player.resources)) player.resources = {};
    if (!isObj(player.resources[kind])) player.resources[kind] = {};
    player.resources[kind][name] =
      Math.max(0, num(player.resources[kind][name], 0) + delta);
  }
  function resourceScarcity(game, kind, name) {
    // 擁有者越少越稀缺，價值越高
    var owners = 0, total = 0;
    majorPlayers(game).forEach(function (p) {
      total++;
      if (resourceStock(p, kind, name) > 0) owners++;
    });
    if (!total) return 1;
    var ratio = owners / total;
    if (ratio <= 0.15) return 2.2;
    if (ratio <= 0.35) return 1.6;
    if (ratio <= 0.6) return 1.2;
    return 0.85;
  }
  civ.resourceScarcity = resourceScarcity;

  function dealValue(game, fromId, toId, item) {
    // 回傳 item 對「接收方 toId」的金幣等值（fromId 為付出方）
    if (!item || !item.type) return 0;
    var receiver = playerById(game, toId);
    var giver = playerById(game, fromId);
    var era = eraIndex(game, receiver || giver);
    var eraMul = 1 + era * 0.18;
    var amount = num(item.amount, 1);
    var turns = num(item.turns, 30);
    var base = ITEM_BASE_VALUE[item.type];
    var value;
    switch (item.type) {
      case 'gold':
      case 'warReparations':
        value = amount;
        break;
      case 'goldPerTurn':
        value = amount * turns * 0.92; // 未來付款折現
        break;
      case 'faith':
        value = amount * 0.6;
        break;
      case 'faithPerTurn':
        value = amount * turns * 0.55;
        break;
      case 'luxury': {
        var scarcity = resourceScarcity(game, 'luxury', item.resource);
        var already = receiver && resourceStock(receiver, 'luxury', item.resource) > 0;
        value = ITEM_BASE_VALUE.luxury * eraMul * scarcity * (already ? 0.25 : 1);
        if (isLuxuryBanned(game, item.resource)) value = 0;
        break;
      }
      case 'strategic': {
        var sScarcity = resourceScarcity(game, 'strategic', item.resource);
        value = amount * ITEM_BASE_VALUE.strategic * eraMul * sScarcity;
        break;
      }
      case 'strategicPerTurn':
        value = amount * turns * 2.6 * eraMul *
          resourceScarcity(game, 'strategic', item.resource);
        break;
      case 'openBorders': {
        value = ITEM_BASE_VALUE.openBorders * eraMul;
        if (receiver && receiver.personality) {
          value *= 0.6 + receiver.personality.trade + receiver.personality.culture * 0.4;
        }
        var dist = nearestCityDistance(game, fromId, toId);
        if (dist > 16) value *= 0.5;
        break;
      }
      case 'alliance': {
        value = ITEM_BASE_VALUE.alliance * eraMul;
        var relA = relation(game, toId, fromId);
        if (relA && relA.state === 'alliance') value *= 0.2;
        break;
      }
      case 'jointWar': {
        value = ITEM_BASE_VALUE.jointWar * eraMul;
        if (item.targetId !== undefined) {
          var att = effectiveAttitude(game, toId, item.targetId);
          value *= att < -30 ? 0.45 : (att > 30 ? 2.4 : 1);
          var targetArmy = armyStrength(game, item.targetId);
          var myArmy = armyStrength(game, toId);
          if (targetArmy > myArmy * 1.6) value *= 1.7;
        }
        break;
      }
      case 'city': {
        value = ITEM_BASE_VALUE.city * eraMul;
        var city = null;
        arr(game.cities).forEach(function (c) {
          if (String(c.id) === String(item.cityId)) city = c;
        });
        if (city) {
          value += num(city.population, 1) * 90;
          value += countKeys(city.districts) * 140;
          if (city.isCapital || city.capital) value *= 2.2;
          var orig = city.originalOwnerId !== undefined ?
            city.originalOwnerId : city.originalOwner;
          if (orig !== undefined && String(orig) === String(toId)) value *= 1.6;
        }
        break;
      }
      case 'peace': {
        value = ITEM_BASE_VALUE.peace * eraMul;
        var score = warScore(game, fromId, toId);
        if (score > 0) value += score * 14; // 贏家給的和平更值錢
        break;
      }
      case 'diplomaticFavor':
        value = amount * ITEM_BASE_VALUE.diplomaticFavor * (era >= 2 ? 1.3 : 0.7);
        break;
      case 'envoy':
        value = amount * ITEM_BASE_VALUE.envoy * eraMul;
        break;
      default:
        value = (base !== undefined ? base : 50) * amount * eraMul;
        break;
    }
    // 禁運使雙方交易價值大減
    if (isEmbargoed(game, fromId) || isEmbargoed(game, toId)) {
      if (item.type !== 'peace' && item.type !== 'ceasefire') value *= 0.45;
    }
    // 友好/同盟給折扣，敵對加價
    var rel = relation(game, toId, fromId);
    if (rel) {
      if (rel.state === 'alliance') value *= 0.85;
      else if (rel.state === 'friendship') value *= 0.92;
      else if (rel.state === 'denounced') value *= 1.25;
      else if (rel.state === 'war' && item.type !== 'peace') value *= 1.5;
    }
    return Math.round(Math.max(0, value));
  }
  civ.dealValue = dealValue;

  function itemsValue(game, giverId, receiverId, items) {
    var total = 0;
    var breakdown = [];
    arr(items).forEach(function (item) {
      var v = dealValue(game, giverId, receiverId, item);
      total += v;
      breakdown.push({ item: item, value: v, label: itemLabel(game, item) });
    });
    return { total: total, breakdown: breakdown };
  }

  function itemLabel(game, item) {
    if (!item) return '未知物品';
    var amount = num(item.amount, 1);
    switch (item.type) {
      case 'gold': return amount + ' 金幣';
      case 'goldPerTurn': return '每回合 ' + amount + ' 金幣（' + num(item.turns, 30) + ' 回合）';
      case 'faith': return amount + ' 信仰';
      case 'faithPerTurn': return '每回合 ' + amount + ' 信仰';
      case 'luxury': return '奢侈品「' + (item.resource || '?') + '」';
      case 'strategic': return amount + ' 單位戰略資源「' + (item.resource || '?') + '」';
      case 'strategicPerTurn': return '每回合 ' + amount + '「' + (item.resource || '?') + '」';
      case 'openBorders': return '開放邊界';
      case 'embassy': return '設立大使館';
      case 'delegation': return '派遣代表團';
      case 'friendship': return '友誼宣言';
      case 'alliance': {
        var at = ALLIANCE_TYPES[item.allianceType];
        return (at ? at.name : '同盟');
      }
      case 'defensivePact': return '防禦協定';
      case 'jointWar': return '共同向 ' + displayName(game, item.targetId) + ' 宣戰';
      case 'city': {
        var city = null;
        arr(game.cities).forEach(function (c) {
          if (String(c.id) === String(item.cityId)) city = c;
        });
        return '割讓城市「' + (city ? (city.name || item.cityId) : item.cityId) + '」';
      }
      case 'diplomaticFavor': return amount + ' 外交好感';
      case 'envoy': return amount + ' 名使節';
      case 'peace': return '和平條約';
      case 'ceasefire': return '停火協議';
      case 'researchAgreement': return '科研協定';
      case 'cultureExchange': return '文化交流';
      case 'nonAggression': return '互不侵犯條約';
      case 'mapShare': return '共享地圖';
      case 'relic': return '聖物';
      case 'greatWork': return '巨作';
      case 'prisonerReturn': return '歸還戰俘';
      case 'warReparations': return amount + ' 金幣戰爭賠償';
      default: return String(item.type);
    }
  }
  civ.itemLabel = itemLabel;

  function validateDealItems(game, giverId, items) {
    var giver = playerById(game, giverId);
    if (!giver) return { ok: false, reason: '玩家不存在' };
    var problems = [];
    arr(items).forEach(function (item) {
      switch (item.type) {
        case 'gold':
        case 'warReparations':
          if (giver.gold < num(item.amount, 0)) problems.push('金幣不足');
          break;
        case 'faith':
          if (giver.faith < num(item.amount, 0)) problems.push('信仰不足');
          break;
        case 'diplomaticFavor':
          if (giver.diplomaticFavor < num(item.amount, 0)) problems.push('外交好感不足');
          break;
        case 'envoy':
          if (num(giver.envoysAvailable, 0) < num(item.amount, 1)) problems.push('使節不足');
          break;
        case 'luxury':
          if (resourceStock(giver, 'luxury', item.resource) <= 0) {
            problems.push('沒有奢侈品「' + item.resource + '」');
          }
          break;
        case 'strategic':
          if (resourceStock(giver, 'strategic', item.resource) < num(item.amount, 1)) {
            problems.push('戰略資源「' + item.resource + '」不足');
          }
          break;
        case 'city': {
          var owned = citiesOf(game, giverId).some(function (c) {
            return String(c.id) === String(item.cityId);
          });
          if (!owned) problems.push('城市不屬於付出方');
          break;
        }
        default:
          break;
      }
    });
    return problems.length ? { ok: false, reason: problems.join('；'), problems: problems }
      : { ok: true };
  }
  civ.validateDealItems = validateDealItems;

  function evaluateDeal(game, fromId, toId, deal) {
    deal = deal || {};
    var offered = itemsValue(game, fromId, toId, deal.itemsFrom);
    var requested = itemsValue(game, toId, fromId, deal.itemsTo);
    var receiver = playerById(game, toId);
    var attitude = effectiveAttitude(game, toId, fromId);
    // AI 接受門檻：好感越高越寬鬆，貪婪/守財奴更苛刻
    var threshold = 1.0;
    threshold -= attitude * 0.0022;
    if (receiver && receiver.personality) {
      threshold += (receiver.personality.trade - 0.5) * 0.12;
      threshold -= (receiver.personality.loyalty - 0.5) * 0.1;
    }
    if (receiver && receiver.agendaId === 'gold_hoarder') threshold += 0.18;
    if (receiver && receiver.agendaId === 'trader') threshold -= 0.08;
    if (receiver && receiver.agendaId === 'loyalist') threshold -= 0.06;
    threshold = clamp(threshold, 0.55, 1.7);
    var ratio = requested.total > 0 ? offered.total / requested.total
      : (offered.total > 0 ? 99 : 1);
    var verdict = 'reject';
    if (ratio >= threshold) verdict = 'accept';
    else if (ratio >= threshold * 0.62) verdict = 'counter';
    // 純贈禮（無要求）永遠接受
    if (requested.total === 0 && offered.total > 0) verdict = 'accept';
    // 交戰中只接受含和平的交易
    var rel = relation(game, fromId, toId);
    var hasPeace = arr(deal.itemsFrom).concat(arr(deal.itemsTo)).some(function (i) {
      return i.type === 'peace' || i.type === 'ceasefire';
    });
    if (rel && rel.state === 'war' && !hasPeace) verdict = 'reject';
    return {
      offeredValue: offered.total,
      requestedValue: requested.total,
      offeredBreakdown: offered.breakdown,
      requestedBreakdown: requested.breakdown,
      ratio: Math.round(ratio * 100) / 100,
      threshold: Math.round(threshold * 100) / 100,
      verdict: verdict,
      attitude: attitude
    };
  }
  civ.evaluateDeal = evaluateDeal;

  function counterOffer(game, fromId, toId, deal) {
    var ev = evaluateDeal(game, fromId, toId, deal);
    var shortfall = Math.ceil(ev.requestedValue * ev.threshold - ev.offeredValue);
    if (shortfall <= 0) return null;
    var counter = {
      from: fromId,
      to: toId,
      itemsFrom: arr(deal.itemsFrom).slice(),
      itemsTo: arr(deal.itemsTo).slice()
    };
    var proposer = playerById(game, fromId);
    if (proposer && proposer.gold >= shortfall) {
      counter.itemsFrom.push({ type: 'gold', amount: shortfall });
    } else {
      // 改以每回合金幣補足
      var perTurn = Math.ceil(shortfall / 27);
      counter.itemsFrom.push({ type: 'goldPerTurn', amount: perTurn, turns: 30 });
    }
    return { deal: counter, shortfall: shortfall };
  }
  civ.counterOffer = counterOffer;

  function proposeDeal(game, fromId, toId, deal, opts) {
    opts = opts || {};
    var from = playerById(game, fromId), to = playerById(game, toId);
    if (!from || !to) return { ok: false, reason: '玩家不存在' };
    if (!hasMet(game, fromId, toId)) return { ok: false, reason: '尚未相遇' };
    deal = deal || {};
    var normalized = {
      from: fromId,
      to: toId,
      itemsFrom: arr(deal.itemsFrom),
      itemsTo: arr(deal.itemsTo)
    };
    var validFrom = validateDealItems(game, fromId, normalized.itemsFrom);
    if (!validFrom.ok) return { ok: false, reason: '提案方資源不足：' + validFrom.reason };
    var validTo = validateDealItems(game, toId, normalized.itemsTo);
    if (!validTo.ok) return { ok: false, reason: '對方資源不足：' + validTo.reason };
    var evaluation = evaluateDeal(game, fromId, toId, normalized);
    if (to.isHuman && !opts.forceAccept) {
      return { ok: true, status: 'pending', evaluation: evaluation, deal: normalized };
    }
    if (evaluation.verdict === 'accept' || opts.forceAccept) {
      var executed = executeDeal(game, normalized);
      if (!executed.ok) return executed;
      return { ok: true, status: 'accepted', evaluation: evaluation, deal: executed.deal };
    }
    if (evaluation.verdict === 'counter') {
      var counter = counterOffer(game, fromId, toId, normalized);
      log(game, displayName(game, toId) + ' 對 ' + displayName(game, fromId) +
        ' 的交易提出還價。');
      return { ok: true, status: 'counter', evaluation: evaluation, counter: counter };
    }
    adjustAttitude(game, toId, fromId, -2, '收到不合理的交易提案');
    log(game, displayName(game, toId) + ' 拒絕了 ' + displayName(game, fromId) + ' 的交易提案。');
    return { ok: true, status: 'rejected', evaluation: evaluation };
  }
  civ.proposeDeal = proposeDeal;

  function applyItem(game, giverId, receiverId, item, deal) {
    var giver = playerById(game, giverId);
    var receiver = playerById(game, receiverId);
    if (!giver || !receiver || !item) return { ok: false };
    var amount = num(item.amount, 1);
    switch (item.type) {
      case 'gold':
      case 'warReparations': {
        var pay = Math.min(Math.floor(amount), Math.max(0, Math.floor(giver.gold)));
        giver.gold -= pay;
        receiver.gold += pay;
        return { ok: true, applied: pay };
      }
      case 'faith': {
        var fpay = Math.min(Math.floor(amount), Math.max(0, Math.floor(giver.faith)));
        giver.faith -= fpay;
        receiver.faith += fpay;
        return { ok: true, applied: fpay };
      }
      case 'diplomaticFavor': {
        var dpay = Math.min(Math.floor(amount), Math.max(0, Math.floor(giver.diplomaticFavor)));
        giver.diplomaticFavor -= dpay;
        receiver.diplomaticFavor += dpay;
        return { ok: true, applied: dpay };
      }
      case 'envoy': {
        var epay = Math.min(Math.floor(amount), Math.max(0, Math.floor(giver.envoysAvailable)));
        giver.envoysAvailable -= epay;
        receiver.envoysAvailable = num(receiver.envoysAvailable, 0) + epay;
        return { ok: true, applied: epay };
      }
      case 'luxury':
        // 奢侈品以「存取權」形式在協議期間共享（deal 到期回收）
        addResource(receiver, 'luxury', item.resource, 1);
        if (!isObj(receiver.borrowedLuxuries)) receiver.borrowedLuxuries = {};
        receiver.borrowedLuxuries[item.resource] =
          num(receiver.borrowedLuxuries[item.resource], 0) + 1;
        return { ok: true };
      case 'strategic': {
        var have = resourceStock(giver, 'strategic', item.resource);
        var move = Math.min(amount, have);
        addResource(giver, 'strategic', item.resource, -move);
        addResource(receiver, 'strategic', item.resource, move);
        return { ok: true, applied: move };
      }
      case 'openBorders': {
        var relR = relation(game, receiverId, giverId);
        if (relR) relR.openBorders = true;
        return { ok: true };
      }
      case 'embassy':
        return sendDelegation(game, giverId, receiverId, { embassy: true, free: true });
      case 'delegation':
        return sendDelegation(game, giverId, receiverId, { free: true });
      case 'friendship':
        return declareFriendship(game, giverId, receiverId, { force: true });
      case 'alliance':
        return formAlliance(game, giverId, receiverId,
          item.allianceType || 'economic', { force: true });
      case 'defensivePact': {
        var r1 = relation(game, giverId, receiverId);
        var r2 = relation(game, receiverId, giverId);
        if (r1) r1.defensivePact = true;
        if (r2) r2.defensivePact = true;
        adjustBoth(game, giverId, receiverId, 6, 6, '簽訂防禦協定');
        return { ok: true };
      }
      case 'jointWar': {
        if (item.targetId === undefined) return { ok: false, reason: '缺少目標' };
        if (!isAtWar(game, receiverId, item.targetId)) {
          return declareWar(game, receiverId, item.targetId, {
            casusBelli: 'formal', skipDenounce: true
          });
        }
        return { ok: true, alreadyAtWar: true };
      }
      case 'city':
        return cedeCity(game, giverId, receiverId, item.cityId);
      case 'peace':
        return makePeace(game, giverId, receiverId, item.terms || {});
      case 'ceasefire': {
        var c1 = relation(game, giverId, receiverId);
        var c2 = relation(game, receiverId, giverId);
        if (c1 && c1.state === 'war') {
          c1.state = 'peace';
          c1.peaceTreatyUntil = turnOf(game) + 10;
          c1.warStartTurn = null;
        }
        if (c2 && c2.state === 'war') {
          c2.state = 'peace';
          c2.peaceTreatyUntil = turnOf(game) + 10;
          c2.warStartTurn = null;
        }
        return { ok: true };
      }
      case 'researchAgreement': {
        var boost = 40 + eraIndex(game, receiver) * 35;
        receiver.scienceStockpile = num(receiver.scienceStockpile, 0) + boost;
        giver.scienceStockpile = num(giver.scienceStockpile, 0) + boost;
        adjustBoth(game, giverId, receiverId, 5, 5, '科研協定');
        return { ok: true, science: boost };
      }
      case 'cultureExchange': {
        var cboost = 35 + eraIndex(game, receiver) * 30;
        receiver.cultureStockpile = num(receiver.cultureStockpile, 0) + cboost;
        giver.cultureStockpile = num(giver.cultureStockpile, 0) + cboost;
        adjustBoth(game, giverId, receiverId, 5, 5, '文化交流');
        return { ok: true, culture: cboost };
      }
      case 'nonAggression': {
        var n1 = relation(game, giverId, receiverId);
        var n2 = relation(game, receiverId, giverId);
        var until = turnOf(game) + num(item.turns, 30);
        if (n1) n1.peaceTreatyUntil = Math.max(num(n1.peaceTreatyUntil, 0), until);
        if (n2) n2.peaceTreatyUntil = Math.max(num(n2.peaceTreatyUntil, 0), until);
        adjustBoth(game, giverId, receiverId, 4, 4, '互不侵犯條約');
        return { ok: true, until: until };
      }
      case 'mapShare':
        if (!isObj(receiver.sharedMaps)) receiver.sharedMaps = {};
        receiver.sharedMaps[String(giverId)] = turnOf(game);
        adjustAttitude(game, receiverId, giverId, 3, '共享地圖情報');
        return { ok: true };
      case 'relic':
      case 'greatWork':
        bumpStat(receiver, item.type === 'relic' ? 'relics' : 'greatWorks', 1);
        bumpStat(giver, item.type === 'relic' ? 'relics' : 'greatWorks', -1);
        return { ok: true };
      case 'prisonerReturn':
        adjustAttitude(game, receiverId, giverId, 8, '歸還戰俘');
        forgiveGrievances(game, receiverId, giverId, 30);
        return { ok: true };
      default:
        // 每回合型物品由 processDeals 處理，此處不立即轉移
        return { ok: true, deferred: true };
    }
  }

  function isPerTurnItem(item) {
    return item && (item.type === 'goldPerTurn' || item.type === 'faithPerTurn' ||
      item.type === 'strategicPerTurn');
  }
  function isDurationItem(item) {
    return item && (item.type === 'luxury' || item.type === 'openBorders');
  }

  function executeDeal(game, deal) {
    if (!game || !deal) return { ok: false, reason: '交易不存在' };
    if (!Array.isArray(game.deals)) game.deals = [];
    var record = {
      id: nextId(game, 'deal'),
      from: deal.from,
      to: deal.to,
      itemsFrom: arr(deal.itemsFrom),
      itemsTo: arr(deal.itemsTo),
      turnsLeft: num(deal.turns, 30),
      createdTurn: turnOf(game),
      peaceDeal: arr(deal.itemsFrom).concat(arr(deal.itemsTo)).some(function (i) {
        return i.type === 'peace';
      })
    };
    var results = [];
    record.itemsFrom.forEach(function (item) {
      if (!isPerTurnItem(item)) {
        results.push(applyItem(game, record.from, record.to, item, record));
      }
    });
    record.itemsTo.forEach(function (item) {
      if (!isPerTurnItem(item)) {
        results.push(applyItem(game, record.to, record.from, item, record));
      }
    });
    var hasOngoing = record.itemsFrom.concat(record.itemsTo).some(function (i) {
      return isPerTurnItem(i) || isDurationItem(i);
    });
    if (hasOngoing) game.deals.push(record);
    else record.turnsLeft = 0;
    // 公平交易增進關係，單方面贈禮更甚
    var ev = evaluateDeal(game, record.from, record.to, record);
    if (ev.requestedValue === 0 && ev.offeredValue > 0) {
      adjustAttitude(game, record.to, record.from,
        clamp(Math.round(ev.offeredValue / 60), 2, 15), '收到慷慨贈禮');
    } else if (ev.ratio >= 1) {
      adjustBoth(game, record.from, record.to, 3, 3, '公平互利的交易');
    }
    log(game, '🤝 ' + displayName(game, record.from) + ' 與 ' +
      displayName(game, record.to) + ' 達成交易。', 'deal');
    return { ok: true, deal: record, results: results };
  }
  civ.executeDeal = executeDeal;

  function registerPerTurnPayment(game, payerId, receiverId, perTurn, turns, label) {
    if (!Array.isArray(game.deals)) game.deals = [];
    var record = {
      id: nextId(game, 'deal'),
      from: payerId,
      to: receiverId,
      itemsFrom: [{ type: 'goldPerTurn', amount: perTurn, turns: turns }],
      itemsTo: [],
      turnsLeft: turns,
      createdTurn: turnOf(game),
      label: label || '每回合付款',
      peaceDeal: true
    };
    game.deals.push(record);
    return record;
  }
  civ.registerPerTurnPayment = registerPerTurnPayment;

  function processDealTurn(game, deal) {
    var payments = [];
    function pay(giverId, receiverId, item) {
      var giver = playerById(game, giverId);
      var receiver = playerById(game, receiverId);
      if (!giver || !receiver) return;
      var amount = num(item.amount, 0);
      if (item.type === 'goldPerTurn') {
        var actual = Math.min(amount, Math.max(0, giver.gold));
        giver.gold -= actual;
        receiver.gold += actual;
        payments.push({ from: giverId, to: receiverId, type: 'gold', amount: actual });
        if (actual < amount) {
          addGrievances(game, receiverId, giverId, 10, '對方拖欠每回合付款');
        }
      } else if (item.type === 'faithPerTurn') {
        var factual = Math.min(amount, Math.max(0, giver.faith));
        giver.faith -= factual;
        receiver.faith += factual;
        payments.push({ from: giverId, to: receiverId, type: 'faith', amount: factual });
      } else if (item.type === 'strategicPerTurn') {
        var have = resourceStock(giver, 'strategic', item.resource);
        var move = Math.min(amount, have);
        addResource(giver, 'strategic', item.resource, -move);
        addResource(receiver, 'strategic', item.resource, move);
        payments.push({
          from: giverId, to: receiverId, type: 'strategic',
          resource: item.resource, amount: move
        });
      }
    }
    arr(deal.itemsFrom).forEach(function (item) {
      if (isPerTurnItem(item)) pay(deal.from, deal.to, item);
    });
    arr(deal.itemsTo).forEach(function (item) {
      if (isPerTurnItem(item)) pay(deal.to, deal.from, item);
    });
    return payments;
  }

  function expireDeal(game, deal) {
    function revoke(giverId, receiverId, item) {
      var receiver = playerById(game, receiverId);
      if (item.type === 'luxury' && receiver) {
        addResource(receiver, 'luxury', item.resource, -1);
        if (isObj(receiver.borrowedLuxuries)) {
          receiver.borrowedLuxuries[item.resource] =
            Math.max(0, num(receiver.borrowedLuxuries[item.resource], 0) - 1);
        }
      } else if (item.type === 'openBorders') {
        var rel = relation(game, receiverId, giverId);
        if (rel) rel.openBorders = false;
      }
    }
    arr(deal.itemsFrom).forEach(function (item) { revoke(deal.from, deal.to, item); });
    arr(deal.itemsTo).forEach(function (item) { revoke(deal.to, deal.from, item); });
    log(game, displayName(game, deal.from) + ' 與 ' + displayName(game, deal.to) +
      ' 的協議到期。');
  }

  function activeDeals(game, pid) {
    return arr(game && game.deals).filter(function (d) {
      if (d.turnsLeft <= 0) return false;
      if (pid === undefined) return true;
      return String(d.from) === String(pid) || String(d.to) === String(pid);
    });
  }
  civ.activeDeals = activeDeals;

  function tradeRouteDiplomacyModifier(game, fromId, toId) {
    // 供貿易模組呼叫：回傳商路收益修正與好感影響
    var rel = relation(game, fromId, toId);
    var result = { goldBonus: 0, attitudePerTurn: 0, blocked: false, reasons: [] };
    if (!rel) return result;
    if (rel.state === 'war') {
      result.blocked = true;
      result.reasons.push('交戰中商路中斷');
      return result;
    }
    if (isEmbargoed(game, fromId) || isEmbargoed(game, toId)) {
      result.goldBonus -= 6;
      result.reasons.push('貿易禁運重創商路');
    }
    if (rel.openBorders) {
      result.goldBonus += 2;
      result.reasons.push('開放邊界');
    }
    if (rel.state === 'alliance') {
      result.goldBonus += 3 + rel.allianceLevel;
      result.attitudePerTurn += 0.2;
      result.reasons.push('同盟貿易優惠');
    } else if (rel.state === 'friendship') {
      result.goldBonus += 2;
      result.attitudePerTurn += 0.1;
      result.reasons.push('友誼貿易');
    }
    var allianceBonus = allianceBonuses(game, fromId);
    if (allianceBonus.tradeRouteGold) {
      result.goldBonus += allianceBonus.tradeRouteGold;
      result.reasons.push('經濟同盟加成');
    }
    if (hasResolution(game, 'open_markets')) {
      result.goldBonus += 3;
      result.reasons.push('開放市場決議');
    }
    var from = playerById(game, fromId);
    if (from && from.agendaId === 'trader') result.attitudePerTurn += 0.1;
    return result;
  }
  civ.tradeRouteDiplomacyModifier = tradeRouteDiplomacyModifier;

  function onTradeRouteEstablished(game, fromId, toId) {
    var relAB = relation(game, fromId, toId);
    var relBA = relation(game, toId, fromId);
    if (relAB) relAB.tradeRoutes = num(relAB.tradeRoutes, 0) + 1;
    if (relBA) relBA.tradeRoutes = num(relBA.tradeRoutes, 0) + 1;
    adjustBoth(game, fromId, toId, 4, 4, '建立商路');
    var to = playerById(game, toId);
    if (to && to.isCityState) {
      completeQuestIfMatches(game, fromId, toId, 'trade_route');
    }
    log(game, displayName(game, fromId) + ' 向 ' + displayName(game, toId) + ' 開通商路。');
    return { ok: true };
  }
  civ.onTradeRouteEstablished = onTradeRouteEstablished;

  function onTradeRoutePillaged(game, ownerId, pillagerId) {
    var rel = relation(game, ownerId, pillagerId);
    if (rel) rel.tradeRoutes = Math.max(0, num(rel.tradeRoutes, 0) - 1);
    addGrievances(game, ownerId, pillagerId, 40, '商隊遭到劫掠');
    adjustAttitude(game, ownerId, pillagerId, -15, '劫掠我們的商路');
    return { ok: true };
  }
  civ.onTradeRoutePillaged = onTradeRoutePillaged;

  // ---------- 友誼與同盟 ----------
  function declareFriendship(game, a, b, opts) {
    opts = opts || {};
    var pa = playerById(game, a), pb = playerById(game, b);
    if (!pa || !pb) return { ok: false, reason: '玩家不存在' };
    if (!hasMet(game, a, b)) return { ok: false, reason: '尚未相遇' };
    var relAB = relation(game, a, b), relBA = relation(game, b, a);
    if (relAB.state === 'war') return { ok: false, reason: '交戰中不能宣告友誼' };
    if (relAB.state === 'alliance') return { ok: false, reason: '已是同盟' };
    if (relAB.state === 'friendship') return { ok: false, reason: '已宣告友誼' };
    if (!opts.force) {
      var attB = effectiveAttitude(game, b, a);
      var threshold = pb.isHuman ? -999 : 15;
      if (attB < threshold) {
        return {
          ok: false,
          reason: displayName(game, b) + ' 對你們的好感不足（' + attB + '），拒絕友誼宣言',
          attitude: attB
        };
      }
    }
    var until = turnOf(game) + num(opts.turns, 30);
    relAB.state = 'friendship';
    relBA.state = 'friendship';
    relAB.friendshipUntil = until;
    relBA.friendshipUntil = until;
    relAB.denouncedUntil = null;
    relBA.denouncedUntil = null;
    adjustBoth(game, a, b, 10, 10, '友誼宣言');
    bumpStat(pa, 'friendshipsDeclared', 1);
    bumpStat(pb, 'friendshipsDeclared', 1);
    log(game, '🤝 ' + displayName(game, a) + ' 與 ' + displayName(game, b) +
      ' 宣告友誼（至第 ' + until + ' 回合）。', 'friendship');
    return { ok: true, until: until };
  }
  civ.declareFriendship = declareFriendship;

  function formAlliance(game, a, b, allianceType, opts) {
    opts = opts || {};
    allianceType = allianceType || 'economic';
    if (!ALLIANCE_TYPES[allianceType]) return { ok: false, reason: '未知的同盟類型' };
    var pa = playerById(game, a), pb = playerById(game, b);
    if (!pa || !pb) return { ok: false, reason: '玩家不存在' };
    if (!hasMet(game, a, b)) return { ok: false, reason: '尚未相遇' };
    var relAB = relation(game, a, b), relBA = relation(game, b, a);
    if (relAB.state === 'war') return { ok: false, reason: '交戰中不能結盟' };
    if (relAB.state === 'alliance' && relAB.allianceType === allianceType) {
      return { ok: false, reason: '已是此類型同盟' };
    }
    if (!opts.force) {
      if (relAB.state !== 'friendship' && relAB.state !== 'alliance') {
        return { ok: false, reason: '結盟前須先宣告友誼' };
      }
      var attB = effectiveAttitude(game, b, a);
      if (!pb.isHuman && attB < 35) {
        return {
          ok: false,
          reason: displayName(game, b) + ' 好感不足（' + attB + '），拒絕結盟',
          attitude: attB
        };
      }
      // 同類型同盟只能與一個文明維持（軍事同盟除外放寬）
      var conflict = alliesOf(game, a).some(function (id) {
        var r = relation(game, a, id);
        return r && r.allianceType === allianceType && String(id) !== String(b);
      });
      if (conflict && allianceType !== 'military') {
        return { ok: false, reason: '已與他人維持' + ALLIANCE_TYPES[allianceType].name };
      }
    }
    var switching = relAB.state === 'alliance';
    relAB.state = 'alliance';
    relBA.state = 'alliance';
    relAB.allianceType = allianceType;
    relBA.allianceType = allianceType;
    if (!switching) {
      relAB.allianceLevel = 1;
      relBA.allianceLevel = 1;
      relAB.allianceSince = turnOf(game);
      relBA.allianceSince = turnOf(game);
    }
    relAB.friendshipUntil = null;
    relBA.friendshipUntil = null;
    if (allianceType === 'military') {
      relAB.defensivePact = true;
      relBA.defensivePact = true;
    }
    adjustBoth(game, a, b, 15, 15, '締結' + ALLIANCE_TYPES[allianceType].name);
    bumpStat(pa, 'alliancesFormed', 1);
    bumpStat(pb, 'alliancesFormed', 1);
    log(game, '🏛️ ' + displayName(game, a) + ' 與 ' + displayName(game, b) +
      ' 締結' + ALLIANCE_TYPES[allianceType].name + '！', 'alliance');
    return { ok: true, allianceType: allianceType, level: relAB.allianceLevel };
  }
  civ.formAlliance = formAlliance;

  function breakAlliance(game, a, b, opts) {
    opts = opts || {};
    var relAB = relation(game, a, b), relBA = relation(game, b, a);
    if (!relAB || relAB.state !== 'alliance') return { ok: false, reason: '並非同盟' };
    var typeName = ALLIANCE_TYPES[relAB.allianceType] ?
      ALLIANCE_TYPES[relAB.allianceType].name : '同盟';
    relAB.state = 'peace';
    relBA.state = 'peace';
    relAB.allianceType = null;
    relBA.allianceType = null;
    relAB.allianceLevel = 0;
    relBA.allianceLevel = 0;
    relAB.allianceSince = null;
    relBA.allianceSince = null;
    relAB.defensivePact = false;
    relBA.defensivePact = false;
    var pa = playerById(game, a);
    bumpStat(pa, 'alliancesBroken', 1);
    addGrievances(game, b, a, 100, '對方撕毀' + typeName);
    adjustAttitude(game, b, a, -35, '同盟遭到撕毀');
    adjustAttitude(game, a, b, -10, '撕毀同盟');
    majorPlayers(game).forEach(function (p) {
      if (String(p.id) === String(a) || String(p.id) === String(b)) return;
      if (!hasMet(game, p.id, a)) return;
      var g = p.agendaId === 'loyalist' ? 60 : 25;
      addGrievances(game, p.id, a, g, displayName(game, a) + ' 背棄盟友');
    });
    log(game, '💔 ' + displayName(game, a) + ' 撕毀了與 ' + displayName(game, b) +
      ' 的' + typeName + '！', 'alliance');
    return { ok: true };
  }
  civ.breakAlliance = breakAlliance;

  function allianceLevelForDuration(turns) {
    if (turns >= 90) return 3;
    if (turns >= 40) return 2;
    return 1;
  }
  civ.allianceLevelForDuration = allianceLevelForDuration;

  function allianceBonuses(game, pid) {
    var totals = {
      unitProduction: 0, combatVsCommonEnemy: 0, warWearinessReduction: 0,
      tradeRouteGold: 0, goldPercent: 0, tradeRouteFood: 0,
      culturePercent: 0, tourismPercent: 0, greatPeoplePoints: 0,
      sciencePercent: 0, eurekaBonus: 0, researchAgreement: 0,
      faithPercent: 0, religiousSpread: 0, apostleCharges: 0,
      alliances: []
    };
    alliesOf(game, pid).forEach(function (allyId) {
      var rel = relation(game, pid, allyId);
      var def = ALLIANCE_TYPES[rel.allianceType];
      if (!def) return;
      var level = Math.max(1, num(rel.allianceLevel, 1));
      Object.keys(def.perLevel).forEach(function (k) {
        totals[k] = num(totals[k], 0) + def.perLevel[k] * level;
      });
      totals.alliances.push({
        allyId: allyId, type: rel.allianceType,
        typeName: def.name, level: level
      });
    });
    return totals;
  }
  civ.allianceBonuses = allianceBonuses;

  function allianceReport(game, pid) {
    var bonuses = allianceBonuses(game, pid);
    var lines = [];
    if (!bonuses.alliances.length) {
      lines.push(displayName(game, pid) + ' 目前沒有同盟。');
      return lines;
    }
    bonuses.alliances.forEach(function (a) {
      lines.push(displayName(game, a.allyId) + '：' + a.typeName + ' Lv.' + a.level);
    });
    if (bonuses.sciencePercent) {
      lines.push('科技值 +' + Math.round(bonuses.sciencePercent * 100) + '%');
    }
    if (bonuses.culturePercent) {
      lines.push('文化值 +' + Math.round(bonuses.culturePercent * 100) + '%');
    }
    if (bonuses.tradeRouteGold) {
      lines.push('每條商路 +' + bonuses.tradeRouteGold + ' 金幣');
    }
    if (bonuses.unitProduction) {
      lines.push('單位產能 +' + Math.round(bonuses.unitProduction * 100) + '%');
    }
    if (bonuses.faithPercent) {
      lines.push('信仰值 +' + Math.round(bonuses.faithPercent * 100) + '%');
    }
    return lines;
  }
  civ.allianceReport = allianceReport;

  // ---------- 代表團與大使館 ----------
  function sendDelegation(game, a, b, opts) {
    opts = opts || {};
    var pa = playerById(game, a), pb = playerById(game, b);
    if (!pa || !pb) return { ok: false, reason: '玩家不存在' };
    if (!hasMet(game, a, b)) return { ok: false, reason: '尚未相遇' };
    var rel = relation(game, a, b);
    var era = eraIndex(game, pa);
    if (opts.embassy) {
      if (rel.embassy) return { ok: false, reason: '已設有大使館' };
      if (era < 2 && !opts.free) return { ok: false, reason: '大使館需中世紀後解鎖' };
      var embassyCost = opts.free ? 0 : 50 + era * 25;
      if (pa.gold < embassyCost) return { ok: false, reason: '金幣不足' };
      pa.gold -= embassyCost;
      rel.embassy = true;
      rel.delegation = true;
      adjustAttitude(game, b, a, 5, '對方設立大使館');
      log(game, displayName(game, a) + ' 在 ' + displayName(game, b) + ' 設立大使館。');
      return { ok: true, embassy: true, cost: embassyCost };
    }
    if (rel.delegation || rel.embassy) return { ok: false, reason: '已派有代表團' };
    var cost = opts.free ? 0 : 25 + era * 15;
    if (pa.gold < cost) return { ok: false, reason: '金幣不足' };
    pa.gold -= cost;
    rel.delegation = true;
    adjustAttitude(game, b, a, 3, '對方派遣代表團');
    log(game, displayName(game, a) + ' 向 ' + displayName(game, b) + ' 派遣代表團。');
    return { ok: true, delegation: true, cost: cost };
  }
  civ.sendDelegation = sendDelegation;

  function expelDelegation(game, a, b) {
    // a 驅逐 b 的代表團/大使館
    var rel = relation(game, b, a);
    if (!rel || (!rel.delegation && !rel.embassy)) {
      return { ok: false, reason: '對方未派代表團' };
    }
    var wasEmbassy = rel.embassy;
    rel.delegation = false;
    rel.embassy = false;
    adjustAttitude(game, b, a, wasEmbassy ? -20 : -12, '代表團遭到驅逐');
    addGrievances(game, b, a, wasEmbassy ? 60 : 30, '外交人員遭到驅逐');
    log(game, displayName(game, a) + ' 驅逐了 ' + displayName(game, b) + ' 的外交人員！');
    return { ok: true, wasEmbassy: wasEmbassy };
  }
  civ.expelDelegation = expelDelegation;

  function openBordersAgreement(game, a, b, opts) {
    opts = opts || {};
    var relAB = relation(game, a, b), relBA = relation(game, b, a);
    if (!relAB) return { ok: false, reason: '玩家不存在' };
    if (relAB.state === 'war') return { ok: false, reason: '交戰中不能開放邊界' };
    if (!opts.force) {
      var attB = effectiveAttitude(game, b, a);
      var pb = playerById(game, b);
      if (pb && !pb.isHuman && attB < 0) {
        return { ok: false, reason: '對方好感不足，拒絕開放邊界', attitude: attB };
      }
    }
    relAB.openBorders = true;
    relBA.openBorders = true;
    adjustBoth(game, a, b, 4, 4, '互開邊界');
    log(game, displayName(game, a) + ' 與 ' + displayName(game, b) + ' 互相開放邊界。');
    return { ok: true };
  }
  civ.openBordersAgreement = openBordersAgreement;

  function closeBorders(game, a, b) {
    var rel = relation(game, a, b);
    if (!rel || !rel.openBorders) return { ok: false, reason: '邊界未開放' };
    rel.openBorders = false;
    adjustAttitude(game, b, a, -6, '對方關閉邊界');
    log(game, displayName(game, a) + ' 對 ' + displayName(game, b) + ' 關閉邊界。');
    return { ok: true };
  }
  civ.closeBorders = closeBorders;

  // ---------- 承諾系統 ----------
  var PROMISE_TYPES = {
    stop_settling: { id: 'stop_settling', name: '停止在邊境拓荒', turns: 30,
      grievance: 60, desc: '承諾不在對方邊境附近建立新城市。' },
    stop_converting: { id: 'stop_converting', name: '停止傳教', turns: 30,
      grievance: 50, desc: '承諾不向對方城市傳播宗教。' },
    move_troops: { id: 'move_troops', name: '撤走邊境軍隊', turns: 15,
      grievance: 70, desc: '承諾將軍隊撤離對方邊境。' },
    stop_spying: { id: 'stop_spying', name: '停止間諜活動', turns: 30,
      grievance: 60, desc: '承諾不對對方進行間諜任務。' },
    stop_wonder: { id: 'stop_wonder', name: '放棄競逐奇觀', turns: 30,
      grievance: 40, desc: '承諾不競逐對方正在建造的奇觀。' },
    protect_city_state: { id: 'protect_city_state', name: '保護城邦', turns: 30,
      grievance: 80, desc: '承諾不攻擊對方的宗主城邦。' }
  };
  civ.PROMISE_TYPES = PROMISE_TYPES;

  function makePromise(game, promiserId, toId, promiseType) {
    var def = PROMISE_TYPES[promiseType];
    if (!def) return { ok: false, reason: '未知的承諾類型' };
    var promiser = playerById(game, promiserId);
    if (!promiser) return { ok: false, reason: '玩家不存在' };
    ensurePlayerFields(game, promiser);
    var existing = promiser.promises.some(function (p) {
      return p.type === promiseType && String(p.to) === String(toId) && !p.broken &&
        turnOf(game) < p.until;
    });
    if (existing) return { ok: false, reason: '已作出相同承諾' };
    var promise = {
      id: nextId(game, 'promise'),
      type: promiseType,
      from: promiserId,
      to: toId,
      createdTurn: turnOf(game),
      until: turnOf(game) + def.turns,
      broken: false,
      kept: false
    };
    promiser.promises.push(promise);
    adjustAttitude(game, toId, promiserId, 6, '對方作出承諾：' + def.name);
    log(game, displayName(game, promiserId) + ' 向 ' + displayName(game, toId) +
      ' 承諾「' + def.name + '」。');
    return { ok: true, promise: promise };
  }
  civ.makePromise = makePromise;

  function breakPromise(game, promiserId, toId, promiseType) {
    var promiser = playerById(game, promiserId);
    if (!promiser) return { ok: false, reason: '玩家不存在' };
    ensurePlayerFields(game, promiser);
    var found = null;
    promiser.promises.forEach(function (p) {
      if (p.type === promiseType && String(p.to) === String(toId) &&
          !p.broken && turnOf(game) < p.until) found = p;
    });
    if (!found) return { ok: false, reason: '沒有進行中的此類承諾' };
    found.broken = true;
    var def = PROMISE_TYPES[promiseType];
    var rel = relation(game, toId, promiserId);
    if (rel) rel.promisesBroken = num(rel.promisesBroken, 0) + 1;
    bumpStat(promiser, 'promisesBroken', 1);
    addGrievances(game, toId, promiserId, def ? def.grievance : 50,
      '對方違背承諾：' + (def ? def.name : promiseType));
    adjustAttitude(game, toId, promiserId, -18, '違背承諾');
    log(game, '⚠️ ' + displayName(game, promiserId) + ' 違背了對 ' +
      displayName(game, toId) + ' 的承諾「' + (def ? def.name : promiseType) + '」！',
      'promise');
    return { ok: true, promise: found };
  }
  civ.breakPromise = breakPromise;

  function checkPromises(game, pid) {
    var p = playerById(game, pid);
    if (!p) return [];
    ensurePlayerFields(game, p);
    var events = [];
    p.promises.forEach(function (promise) {
      if (promise.broken || promise.kept) return;
      if (turnOf(game) >= promise.until) {
        promise.kept = true;
        adjustAttitude(game, promise.to, pid, 8, '對方信守承諾');
        var rel = relation(game, promise.to, pid);
        if (rel) rel.trust = clamp(rel.trust + 10, 0, 100);
        events.push({ promise: promise, kept: true });
        log(game, displayName(game, pid) + ' 信守了對 ' +
          displayName(game, promise.to) + ' 的承諾。');
      }
    });
    return events;
  }
  civ.checkPromises = checkPromises;

  function activePromises(game, pid) {
    var p = playerById(game, pid);
    if (!p) return [];
    ensurePlayerFields(game, p);
    return p.promises.filter(function (promise) {
      return !promise.broken && !promise.kept && turnOf(game) < promise.until;
    });
  }
  civ.activePromises = activePromises;

  // ---------- 勒索與要求 ----------
  function demandTribute(game, a, b, goldAmount) {
    var pa = playerById(game, a), pb = playerById(game, b);
    if (!pa || !pb) return { ok: false, reason: '玩家不存在' };
    if (!hasMet(game, a, b)) return { ok: false, reason: '尚未相遇' };
    goldAmount = Math.floor(num(goldAmount, 100));
    var myArmy = armyStrength(game, a);
    var theirArmy = armyStrength(game, b);
    var fear = theirArmy > 0 ? myArmy / theirArmy : 3;
    var attitude = effectiveAttitude(game, b, a);
    var score = (fear - 1) * 40 - attitude * 0.4;
    if (pb.personality) score -= (pb.personality.aggression - 0.5) * 50;
    if (goldAmount > pb.gold * 0.6) score -= 35;
    addGrievances(game, b, a, 30, '遭到勒索進貢');
    adjustAttitude(game, b, a, -12, '遭到勒索');
    if (!pb.isHuman && score > 15 && pb.gold >= goldAmount) {
      pb.gold -= goldAmount;
      pa.gold += goldAmount;
      log(game, displayName(game, b) + ' 屈服於 ' + displayName(game, a) +
        ' 的勒索，繳納 ' + goldAmount + ' 金幣。', 'demand');
      return { ok: true, accepted: true, gold: goldAmount, score: Math.round(score) };
    }
    log(game, displayName(game, b) + ' 拒絕了 ' + displayName(game, a) + ' 的勒索。',
      'demand');
    return { ok: true, accepted: false, score: Math.round(score) };
  }
  civ.demandTribute = demandTribute;

  function requestAid(game, a, b, goldAmount) {
    // a 向朋友 b 請求援助
    var pa = playerById(game, a), pb = playerById(game, b);
    if (!pa || !pb) return { ok: false, reason: '玩家不存在' };
    goldAmount = Math.floor(num(goldAmount, 100));
    var rel = relation(game, b, a);
    var friendly = rel && (rel.state === 'friendship' || rel.state === 'alliance');
    var attitude = effectiveAttitude(game, b, a);
    if (!pb.isHuman && (friendly || attitude > 40) && pb.gold >= goldAmount) {
      pb.gold -= goldAmount;
      pa.gold += goldAmount;
      adjustAttitude(game, a, b, 10, '危難時伸出援手');
      log(game, displayName(game, b) + ' 援助 ' + displayName(game, a) + ' ' +
        goldAmount + ' 金幣。');
      return { ok: true, accepted: true, gold: goldAmount };
    }
    return { ok: true, accepted: false, reason: '對方婉拒援助請求' };
  }
  civ.requestAid = requestAid;

  // ---------- 城邦 ----------
  function envoysAt(game, pid, csPid) {
    var p = playerById(game, pid);
    if (!p) return 0;
    ensurePlayerFields(game, p);
    return num(p.envoys[String(csPid)], 0);
  }
  civ.envoysAt = envoysAt;

  function sendEnvoy(game, pid, csPid, count) {
    count = Math.max(1, Math.floor(num(count, 1)));
    var p = playerById(game, pid);
    var cs = playerById(game, csPid);
    if (!p || !cs) return { ok: false, reason: '玩家不存在' };
    if (!cs.isCityState) return { ok: false, reason: '目標不是城邦' };
    if (cs.alive === false) return { ok: false, reason: '城邦已被征服' };
    ensurePlayerFields(game, p);
    if (!hasMet(game, pid, csPid)) meetPlayers(game, pid, csPid, { gifts: false });
    if (num(p.envoysAvailable, 0) < count) {
      return { ok: false, reason: '可用使節不足（' + num(p.envoysAvailable, 0) + '）' };
    }
    var beforeSuzerain = suzerainOf(game, csPid);
    p.envoysAvailable -= count;
    p.envoys[String(csPid)] = envoysAt(game, pid, csPid) + count;
    bumpStat(p, 'envoysSent', count);
    adjustAttitude(game, csPid, pid, 4 * count, '派遣使節');
    var afterSuzerain = suzerainOf(game, csPid);
    var becameSuzerain = String(afterSuzerain) === String(pid) &&
      String(beforeSuzerain) !== String(pid);
    if (becameSuzerain) {
      log(game, '👑 ' + displayName(game, pid) + ' 成為 ' + displayName(game, csPid) +
        ' 的宗主國！', 'citystate');
      if (beforeSuzerain !== null && beforeSuzerain !== undefined) {
        adjustAttitude(game, beforeSuzerain, pid, -10, '奪走了我們的宗主城邦');
        addGrievances(game, beforeSuzerain, pid, 30,
          '宗主地位被奪：' + displayName(game, csPid));
      }
      // 宗主國與城邦自動開放邊界
      var relCS = relation(game, csPid, pid);
      var relP = relation(game, pid, csPid);
      if (relCS) relCS.openBorders = true;
      if (relP) relP.openBorders = true;
    } else {
      log(game, displayName(game, pid) + ' 向 ' + displayName(game, csPid) +
        ' 派遣 ' + count + ' 名使節（共 ' + p.envoys[String(csPid)] + ' 名）。',
        'citystate');
    }
    return {
      ok: true,
      envoys: p.envoys[String(csPid)],
      suzerain: afterSuzerain,
      becameSuzerain: becameSuzerain
    };
  }
  civ.sendEnvoy = sendEnvoy;

  function envoyStandings(game, csPid) {
    var standings = [];
    majorPlayers(game).forEach(function (p) {
      var n = envoysAt(game, p.id, csPid);
      if (n > 0) standings.push({ id: p.id, envoys: n });
    });
    standings.sort(function (x, y) { return y.envoys - x.envoys; });
    return standings;
  }
  civ.envoyStandings = envoyStandings;

  function suzerainOf(game, csPid) {
    var cs = playerById(game, csPid);
    if (!cs || !cs.isCityState || cs.alive === false) return null;
    var standings = envoyStandings(game, csPid);
    if (!standings.length) {
      if (isObj(game.csSuzerain)) delete game.csSuzerain[String(csPid)];
      return null;
    }
    var top = standings[0];
    var tied = standings.filter(function (s) { return s.envoys === top.envoys; });
    var incumbent = isObj(game.csSuzerain) ? game.csSuzerain[String(csPid)] : null;
    var winner = null;
    if (tied.length === 1) {
      winner = top.id;
    } else if (incumbent !== null && incumbent !== undefined &&
        tied.some(function (s) { return String(s.id) === String(incumbent); })) {
      // 平手時現任宗主國保留地位
      winner = incumbent;
    } else {
      winner = null; // 平手且無現任者：無宗主國
    }
    if (!isObj(game.csSuzerain)) game.csSuzerain = {};
    if (winner === null) delete game.csSuzerain[String(csPid)];
    else game.csSuzerain[String(csPid)] = winner;
    return winner;
  }
  civ.suzerainOf = suzerainOf;

  function suzerainCount(game, pid) {
    var n = 0;
    cityStatePlayers(game).forEach(function (cs) {
      if (String(suzerainOf(game, cs.id)) === String(pid)) n++;
    });
    return n;
  }
  civ.suzerainCount = suzerainCount;

  function suzerainCityStates(game, pid) {
    return cityStatePlayers(game).filter(function (cs) {
      return String(suzerainOf(game, cs.id)) === String(pid);
    }).map(function (cs) { return cs.id; });
  }
  civ.suzerainCityStates = suzerainCityStates;

  function countDistricts(game, pid, districtType) {
    var n = 0;
    citiesOf(game, pid).forEach(function (c) {
      if (Array.isArray(c.districts)) {
        c.districts.forEach(function (d) {
          var t = typeof d === 'string' ? d : (d && d.type);
          if (t === districtType) n++;
        });
      } else if (isObj(c.districts) && c.districts[districtType]) {
        n++;
      }
    });
    return n;
  }
  civ.countDistricts = countDistricts;

  function cityStateBonuses(game, pid) {
    var totals = {
      science: 0, culture: 0, faith: 0, gold: 0, production: 0,
      unitProduction: 0, diplomaticFavorPerTurn: 0, details: []
    };
    cityStatePlayers(game).forEach(function (cs) {
      var envoys = envoysAt(game, pid, cs.id);
      if (envoys <= 0) return;
      var typeDef = CITY_STATE_TYPES[cs.cityStateType] || CITY_STATE_TYPES.science;
      var detail = {
        csId: cs.id, csName: displayName(game, cs.id),
        type: typeDef.id, typeName: typeDef.name, envoys: envoys,
        isSuzerain: String(suzerainOf(game, cs.id)) === String(pid),
        bonuses: {}
      };
      function applyBonus(bonusObj, multiplier) {
        Object.keys(bonusObj || {}).forEach(function (k) {
          var amount = bonusObj[k] * multiplier;
          detail.bonuses[k] = num(detail.bonuses[k], 0) + amount;
          // 對應到總表欄位
          var map = {
            sciencePerCampus: 'science', culturePerTheater: 'culture',
            faithPerHolySite: 'faith', goldPerCommercial: 'gold',
            unitProductionPerEncampment: 'unitProduction',
            productionPerIndustrial: 'production'
          };
          var targetKey = map[k] || k;
          if (totals[targetKey] !== undefined) totals[targetKey] += amount;
        });
      }
      var districts = countDistricts(game, pid, typeDef.district);
      if (envoys >= 1) applyBonus(typeDef.tier1, 1);
      if (envoys >= 3) applyBonus(typeDef.tier3, Math.max(1, districts));
      if (envoys >= 6) applyBonus(typeDef.tier6, Math.max(1, districts));
      if (detail.isSuzerain) {
        totals.diplomaticFavorPerTurn += 1;
        detail.suzerainBonus = cs.suzerainBonus || typeDef.suzerainDesc;
        // 宗主國額外產出（依類型）
        var extra = { science: 4, culture: 4, faith: 4, gold: 8,
          military: 4, industrial: 4 }[typeDef.id] || 0;
        var extraKey = { science: 'science', culture: 'culture', faith: 'faith',
          gold: 'gold', military: 'unitProduction',
          industrial: 'production' }[typeDef.id];
        if (extraKey) {
          totals[extraKey] += extra;
          detail.bonuses[extraKey] = num(detail.bonuses[extraKey], 0) + extra;
        }
      }
      totals.details.push(detail);
    });
    return totals;
  }
  civ.cityStateBonuses = cityStateBonuses;

  function envoyTierLabel(envoys) {
    if (envoys >= 6) return '三階加成（6+ 使節）';
    if (envoys >= 3) return '二階加成（3+ 使節）';
    if (envoys >= 1) return '一階加成（1+ 使節）';
    return '無加成';
  }
  civ.envoyTierLabel = envoyTierLabel;

  // ---------- 城邦任務 ----------
  var QUEST_UNIT_TYPES = ['戰士', '弓箭手', '騎兵', '劍士', '弩手', '長槍兵'];
  var QUEST_TECHS = ['寫作', '貨幣', '工程學', '天文學', '火藥', '印刷術'];
  var QUEST_CIVICS = ['政治哲學', '戲劇與詩歌', '封建制度', '人文主義', '啟蒙運動'];

  function questSnapshot(game, pid) {
    var p = playerById(game, pid);
    return {
      districts: metric(game, p, 'districts'),
      units: unitsOf(game, pid).length,
      campsCleared: statOf(p, 'campsCleared'),
      wonders: metric(game, p, 'wonders'),
      greatPeople: metric(game, p, 'greatPeople'),
      techs: countKeys(p && p.techs),
      civics: countKeys(p && p.civics),
      gold: num(p && p.gold, 0),
      population: metric(game, p, 'population'),
      barbarianKills: statOf(p, 'barbarianKills'),
      religion: religionOf(p)
    };
  }

  function generateQuest(game, csPid, pid) {
    var cs = playerById(game, csPid);
    var p = playerById(game, pid);
    if (!cs || !p) return null;
    var typeDef = CITY_STATE_TYPES[cs.cityStateType] || CITY_STATE_TYPES.science;
    var template = pick(game, QUEST_TEMPLATES);
    var era = eraIndex(game, p);
    var quest = {
      id: nextId(game, 'quest'),
      csId: csPid,
      playerId: pid,
      templateId: template.id,
      kind: template.kind,
      createdTurn: turnOf(game),
      expiresTurn: turnOf(game) + template.turns,
      status: 'active',
      baseline: questSnapshot(game, pid),
      target: 1,
      rewardEnvoys: 1
    };
    var fill = {};
    switch (template.kind) {
      case 'district':
        fill.district = typeDef.districtName;
        quest.districtType = typeDef.district;
        quest.targetDistricts = countDistricts(game, pid, typeDef.district) + 1;
        break;
      case 'unit':
        fill.unit = pick(game, QUEST_UNIT_TYPES);
        quest.unitName = fill.unit;
        break;
      case 'religion': {
        var rel = religionOf(cs) || '城邦信仰';
        fill.religion = String(rel);
        quest.religionId = rel;
        break;
      }
      case 'tech':
        fill.tech = QUEST_TECHS[clamp(era, 0, QUEST_TECHS.length - 1)];
        quest.techName = fill.tech;
        break;
      case 'civic':
        fill.civic = QUEST_CIVICS[clamp(era, 0, QUEST_CIVICS.length - 1)];
        quest.civicName = fill.civic;
        break;
      case 'gold':
        quest.target = 200 + era * 250;
        break;
      case 'population':
        quest.target = 6 + era * 2;
        break;
      case 'barbarian_kills':
        quest.target = 3;
        break;
      default:
        break;
    }
    quest.name = template.name.replace(/\{(\w+)\}/g, function (m, k) {
      return fill[k] !== undefined ? fill[k] : m;
    });
    quest.desc = template.desc.replace(/\{(\w+)\}/g, function (m, k) {
      return fill[k] !== undefined ? fill[k] : m;
    });
    if (!Array.isArray(game.cityStateQuests)) game.cityStateQuests = [];
    game.cityStateQuests.push(quest);
    log(game, '📜 ' + displayName(game, csPid) + ' 向 ' + displayName(game, pid) +
      ' 發布任務：「' + quest.name + '」（' + template.turns + ' 回合內）。', 'quest');
    return quest;
  }
  civ.generateQuest = generateQuest;

  function cityStateQuests(game, pid) {
    if (!Array.isArray(game.cityStateQuests)) game.cityStateQuests = [];
    // 為已相遇但無進行中任務的城邦補發任務
    if (pid !== undefined) {
      cityStatePlayers(game).forEach(function (cs) {
        if (!hasMet(game, pid, cs.id)) return;
        var active = game.cityStateQuests.some(function (q) {
          return String(q.csId) === String(cs.id) &&
            String(q.playerId) === String(pid) && q.status === 'active';
        });
        if (!active) generateQuest(game, cs.id, pid);
      });
      return game.cityStateQuests.filter(function (q) {
        return String(q.playerId) === String(pid) && q.status === 'active';
      });
    }
    return game.cityStateQuests.filter(function (q) { return q.status === 'active'; });
  }
  civ.cityStateQuests = cityStateQuests;

  function questProgress(game, quest) {
    var p = playerById(game, quest.playerId);
    if (!p) return { current: 0, target: quest.target || 1, done: false };
    var base = quest.baseline || {};
    var current = 0, target = quest.target || 1;
    switch (quest.kind) {
      case 'district':
        current = countDistricts(game, quest.playerId, quest.districtType);
        target = quest.targetDistricts || 1;
        break;
      case 'unit':
        current = unitsOf(game, quest.playerId).length - num(base.units, 0);
        target = 1;
        break;
      case 'camp':
        current = statOf(p, 'campsCleared') - num(base.campsCleared, 0);
        target = 1;
        break;
      case 'religion':
        current = String(religionOf(p)) === String(quest.religionId) ? 1 : 0;
        target = 1;
        break;
      case 'wonder':
        current = metric(game, p, 'wonders') - num(base.wonders, 0);
        target = 1;
        break;
      case 'trade_route': {
        var rel = relation(game, quest.playerId, quest.csId);
        current = rel && rel.tradeRoutes > 0 ? 1 : 0;
        target = 1;
        break;
      }
      case 'great_person':
        current = metric(game, p, 'greatPeople') - num(base.greatPeople, 0);
        target = 1;
        break;
      case 'tech':
        current = hasKey(p.techs, quest.techName) ? 1 :
          Math.max(0, countKeys(p.techs) - num(base.techs, 0));
        target = 1;
        break;
      case 'civic':
        current = hasKey(p.civics, quest.civicName) ? 1 :
          Math.max(0, countKeys(p.civics) - num(base.civics, 0));
        target = 1;
        break;
      case 'gold':
        current = num(p.gold, 0);
        target = quest.target;
        break;
      case 'population': {
        var best = 0;
        citiesOf(game, quest.playerId).forEach(function (c) {
          best = Math.max(best, num(c.population, 1));
        });
        current = best;
        target = quest.target;
        break;
      }
      case 'barbarian_kills':
        current = statOf(p, 'barbarianKills') - num(base.barbarianKills, 0);
        target = quest.target;
        break;
      default:
        current = 0;
        target = 1;
        break;
    }
    return { current: current, target: target, done: current >= target };
  }
  civ.questProgress = questProgress;

  function completeQuest(game, quest) {
    quest.status = 'completed';
    quest.completedTurn = turnOf(game);
    var p = playerById(game, quest.playerId);
    if (p) {
      ensurePlayerFields(game, p);
      p.envoysAvailable = num(p.envoysAvailable, 0) + num(quest.rewardEnvoys, 1);
      bumpStat(p, 'questsCompleted', 1);
    }
    adjustAttitude(game, quest.csId, quest.playerId, 8, '完成城邦任務');
    log(game, '✅ ' + displayName(game, quest.playerId) + ' 完成 ' +
      displayName(game, quest.csId) + ' 的任務「' + quest.name + '」，獲得 ' +
      num(quest.rewardEnvoys, 1) + ' 名使節。', 'quest');
    return quest;
  }

  function completeQuestIfMatches(game, pid, csPid, kind) {
    var done = [];
    arr(game.cityStateQuests).forEach(function (q) {
      if (q.status === 'active' && String(q.playerId) === String(pid) &&
          String(q.csId) === String(csPid) && q.kind === kind) {
        done.push(completeQuest(game, q));
      }
    });
    return done;
  }
  civ.completeQuestIfMatches = completeQuestIfMatches;

  function checkQuests(game) {
    var events = [];
    arr(game.cityStateQuests).forEach(function (quest) {
      if (quest.status !== 'active') return;
      var cs = playerById(game, quest.csId);
      if (!cs || cs.alive === false) {
        quest.status = 'cancelled';
        events.push({ quest: quest, result: 'cancelled' });
        return;
      }
      var progress = questProgress(game, quest);
      if (progress.done) {
        completeQuest(game, quest);
        events.push({ quest: quest, result: 'completed' });
      } else if (turnOf(game) >= quest.expiresTurn) {
        quest.status = 'expired';
        events.push({ quest: quest, result: 'expired' });
        log(game, displayName(game, quest.playerId) + ' 未能完成 ' +
          displayName(game, quest.csId) + ' 的任務「' + quest.name + '」，任務過期。',
          'quest');
      }
    });
    return events;
  }
  civ.checkQuests = checkQuests;

  // ---------- 徵用城邦軍隊 ----------
  function levyCost(game, pid, csPid) {
    var units = unitsOf(game, csPid).filter(function (u) {
      return u.type !== 'settler' && u.type !== 'builder';
    });
    var era = eraIndex(game, playerById(game, pid));
    var cost = 100 + units.length * (40 + era * 18);
    if (hasResolution(game, 'mercenary_companies')) cost = Math.floor(cost / 2);
    return { cost: Math.round(cost), unitCount: units.length };
  }
  civ.levyCost = levyCost;

  function levyCityState(game, pid, csPid, opts) {
    opts = opts || {};
    var p = playerById(game, pid);
    var cs = playerById(game, csPid);
    if (!p || !cs || !cs.isCityState) return { ok: false, reason: '目標不是城邦' };
    if (String(suzerainOf(game, csPid)) !== String(pid)) {
      return { ok: false, reason: '只有宗主國能徵用城邦軍隊' };
    }
    ensurePlayerFields(game, p);
    ensurePlayerFields(game, cs);
    if (cs.leviedBy !== undefined && cs.leviedBy !== null &&
        turnOf(game) < num(cs.leviedUntil, 0)) {
      return { ok: false, reason: '城邦軍隊已被徵用中' };
    }
    var pricing = levyCost(game, pid, csPid);
    if (p.gold < pricing.cost) {
      return { ok: false, reason: '金幣不足（需 ' + pricing.cost + '）', cost: pricing.cost };
    }
    p.gold -= pricing.cost;
    cs.gold = num(cs.gold, 0) + pricing.cost;
    var turns = num(opts.turns, 30);
    cs.leviedBy = pid;
    cs.leviedUntil = turnOf(game) + turns;
    p.leviedUntil[String(csPid)] = cs.leviedUntil;
    var controlled = [];
    unitsOf(game, csPid).forEach(function (u) {
      if (u.type === 'settler' || u.type === 'builder') return;
      u.leviedFrom = csPid;
      u.controllerId = pid;
      controlled.push(u.id);
    });
    adjustAttitude(game, csPid, pid, -3, '軍隊被宗主國徵用');
    log(game, '🪖 ' + displayName(game, pid) + ' 以 ' + pricing.cost + ' 金幣徵用 ' +
      displayName(game, csPid) + ' 的軍隊（' + controlled.length + ' 支，' + turns +
      ' 回合）。', 'citystate');
    return {
      ok: true, cost: pricing.cost, units: controlled,
      until: cs.leviedUntil
    };
  }
  civ.levyCityState = levyCityState;

  function returnLeviedUnits(game, csPid) {
    var cs = playerById(game, csPid);
    if (!cs) return { ok: false };
    var returned = 0;
    arr(game.units).forEach(function (u) {
      if (String(u.leviedFrom) === String(csPid)) {
        delete u.leviedFrom;
        delete u.controllerId;
        returned++;
      }
    });
    cs.leviedBy = null;
    cs.leviedUntil = null;
    log(game, displayName(game, csPid) + ' 的徵用軍隊已歸建（' + returned + ' 支）。',
      'citystate');
    return { ok: true, returned: returned };
  }
  civ.returnLeviedUnits = returnLeviedUnits;

  function conquerCityState(game, conquerorId, csPid) {
    var cs = playerById(game, csPid);
    var conqueror = playerById(game, conquerorId);
    if (!cs || !conqueror) return { ok: false, reason: '玩家不存在' };
    var formerSuzerain = suzerainOf(game, csPid);
    bumpStat(conqueror, 'cityStatesConquered', 1);
    majorPlayers(game).forEach(function (p) {
      if (String(p.id) === String(conquerorId)) return;
      if (!hasMet(game, p.id, conquerorId)) return;
      var g = 60;
      if (p.agendaId === 'city_state_patron') g = 160;
      if (formerSuzerain !== null && String(p.id) === String(formerSuzerain)) g = 200;
      if (envoysAt(game, p.id, csPid) >= 3) g += 40;
      addGrievances(game, p.id, conquerorId, g,
        displayName(game, conquerorId) + ' 征服城邦 ' + displayName(game, csPid));
    });
    log(game, '🏴 ' + displayName(game, conquerorId) + ' 征服了城邦 ' +
      displayName(game, csPid) + '，國際社會譴責！', 'citystate');
    return { ok: true, formerSuzerain: formerSuzerain };
  }
  civ.conquerCityState = conquerCityState;

  function liberateCityState(game, liberatorId, csPid) {
    var cs = playerById(game, csPid);
    if (!cs) return { ok: false, reason: '城邦不存在' };
    cs.alive = true;
    var liberator = playerById(game, liberatorId);
    if (liberator) {
      ensurePlayerFields(game, liberator);
      liberator.envoys[String(csPid)] = envoysAt(game, liberatorId, csPid) + 3;
      bumpStat(liberator, 'cityStatesLiberated', 1);
    }
    majorPlayers(game).forEach(function (p) {
      if (String(p.id) === String(liberatorId)) return;
      if (hasMet(game, p.id, liberatorId)) {
        adjustAttitude(game, p.id, liberatorId, 8, '解放了城邦');
        forgiveGrievances(game, p.id, liberatorId, 40);
      }
    });
    adjustAttitude(game, csPid, liberatorId, 30, '解放者恩同再造');
    log(game, '🕊️ ' + displayName(game, liberatorId) + ' 解放了城邦 ' +
      displayName(game, csPid) + '！', 'citystate');
    return { ok: true, suzerain: suzerainOf(game, csPid) };
  }
  civ.liberateCityState = liberateCityState;

  // ---------- 蠻族部落互動（生成由 AI 模組負責，此處只管外交效果） ----------
  var BARBARIAN_ACTIONS = {
    bribe: { id: 'bribe', name: '賄賂', desc: '付錢讓部落暫時不劫掠你的領土。', cooldown: 20 },
    incite: { id: 'incite', name: '煽動', desc: '付錢煽動部落攻擊指定文明。', cooldown: 30 },
    ransom: { id: 'ransom', name: '贖回俘虜', desc: '贖回被部落俘虜的開拓者或建造者。', cooldown: 5 },
    hire: { id: 'hire', name: '雇傭', desc: '雇傭部落戰士加入你的軍隊。', cooldown: 25 },
    convert: { id: 'convert', name: '招安', desc: '以信仰與金幣招安部落，化為城邦雛形。', cooldown: 60 }
  };
  civ.BARBARIAN_ACTIONS = BARBARIAN_ACTIONS;

  function findClan(game, clanId) {
    var found = null;
    arr(game.barbarianClans).forEach(function (c) {
      if (String(c.id) === String(clanId)) found = c;
    });
    return found;
  }
  civ.findClan = findClan;

  function ensureClan(game, clanId) {
    if (!Array.isArray(game.barbarianClans)) game.barbarianClans = [];
    var clan = findClan(game, clanId);
    if (!clan) {
      clan = {
        id: clanId,
        name: '蠻族部落',
        strength: 30,
        hostility: {},
        bribedUntil: {},
        incitedAgainst: null,
        incitedUntil: null,
        captives: [],
        lastInteraction: {}
      };
      game.barbarianClans.push(clan);
    }
    if (!isObj(clan.hostility)) clan.hostility = {};
    if (!isObj(clan.bribedUntil)) clan.bribedUntil = {};
    if (!isObj(clan.lastInteraction)) clan.lastInteraction = {};
    if (!Array.isArray(clan.captives)) clan.captives = [];
    return clan;
  }
  civ.ensureClan = ensureClan;

  function barbarianCost(game, pid, clan, action) {
    var era = eraIndex(game, playerById(game, pid));
    var strength = num(clan && clan.strength, 30);
    switch (action) {
      case 'bribe': return Math.round(60 + era * 45 + strength * 1.2);
      case 'incite': return Math.round(120 + era * 80 + strength * 1.8);
      case 'ransom': return Math.round(80 + era * 40);
      case 'hire': return Math.round(150 + era * 90 + strength);
      case 'convert': return Math.round(300 + era * 180 + strength * 2);
      default: return 100;
    }
  }
  civ.barbarianCost = barbarianCost;

  function barbarianInteraction(game, pid, clanId, action, opts) {
    opts = opts || {};
    var p = playerById(game, pid);
    if (!p) return { ok: false, reason: '玩家不存在' };
    var def = BARBARIAN_ACTIONS[action];
    if (!def) return { ok: false, reason: '未知的蠻族互動' };
    ensurePlayerFields(game, p);
    var clan = ensureClan(game, clanId);
    var turn = turnOf(game);
    var last = num(clan.lastInteraction[String(pid) + ':' + action], -999);
    if (turn - last < def.cooldown && !opts.force) {
      return {
        ok: false,
        reason: '「' + def.name + '」冷卻中（還需 ' + (def.cooldown - (turn - last)) + ' 回合）'
      };
    }
    var cost = barbarianCost(game, pid, clan, action);
    if (action === 'convert') {
      var faithCost = Math.round(cost * 0.5);
      if (p.gold < cost || p.faith < faithCost) {
        return { ok: false, reason: '金幣或信仰不足', cost: cost, faithCost: faithCost };
      }
      p.gold -= cost;
      p.faith -= faithCost;
    } else {
      if (p.gold < cost) return { ok: false, reason: '金幣不足', cost: cost };
      p.gold -= cost;
    }
    clan.lastInteraction[String(pid) + ':' + action] = turn;
    var result = { ok: true, action: action, cost: cost, clanId: clanId };
    switch (action) {
      case 'bribe': {
        var turns = 20;
        clan.bribedUntil[String(pid)] = turn + turns;
        clan.hostility[String(pid)] = Math.max(0, num(clan.hostility[String(pid)], 50) - 40);
        result.bribedUntil = clan.bribedUntil[String(pid)];
        log(game, displayName(game, pid) + ' 賄賂蠻族部落，' + turns +
          ' 回合內免受劫掠。', 'barbarian');
        break;
      }
      case 'incite': {
        if (opts.targetId === undefined) {
          p.gold += cost; // 退費
          return { ok: false, reason: '煽動需要指定目標文明' };
        }
        clan.incitedAgainst = opts.targetId;
        clan.incitedUntil = turn + 15;
        clan.hostility[String(opts.targetId)] =
          num(clan.hostility[String(opts.targetId)], 50) + 60;
        result.targetId = opts.targetId;
        result.incitedUntil = clan.incitedUntil;
        // 若被發現，目標怨恨大增
        if (rand(game) < 0.35) {
          addGrievances(game, opts.targetId, pid, 80, '煽動蠻族攻擊我們（事跡敗露）');
          adjustAttitude(game, opts.targetId, pid, -25, '煽動蠻族');
          result.discovered = true;
          log(game, '⚠️ ' + displayName(game, pid) + ' 煽動蠻族攻擊 ' +
            displayName(game, opts.targetId) + ' 的陰謀敗露！', 'barbarian');
        } else {
          log(game, '蠻族部落突然對 ' + displayName(game, opts.targetId) +
            ' 發動猛攻，幕後黑手不明。', 'barbarian');
        }
        break;
      }
      case 'ransom': {
        var captive = null;
        clan.captives = clan.captives.filter(function (c) {
          if (!captive && String(c.ownerId) === String(pid)) {
            captive = c;
            return false;
          }
          return true;
        });
        if (!captive) {
          // 無俘虜紀錄時視為贖回一名平民單位（由呼叫端生成）
          captive = { ownerId: pid, unitType: opts.unitType || 'builder' };
        }
        result.released = captive;
        clan.hostility[String(pid)] = Math.max(0, num(clan.hostility[String(pid)], 50) - 10);
        log(game, displayName(game, pid) + ' 以 ' + cost + ' 金幣贖回被蠻族俘虜的單位。',
          'barbarian');
        break;
      }
      case 'hire': {
        result.hiredUnit = {
          type: eraIndex(game, p) >= 3 ? 'musketeer' : 'warrior',
          ownerId: pid,
          fromClan: clanId
        };
        clan.strength = Math.max(5, num(clan.strength, 30) - 8);
        log(game, displayName(game, pid) + ' 雇傭蠻族戰士加入軍隊。', 'barbarian');
        break;
      }
      case 'convert': {
        clan.converted = true;
        clan.convertedBy = pid;
        clan.hostility[String(pid)] = 0;
        bumpStat(p, 'clansConverted', 1);
        p.envoysAvailable = num(p.envoysAvailable, 0) + 1;
        result.converted = true;
        result.envoyReward = 1;
        log(game, '🕊️ ' + displayName(game, pid) +
          ' 成功招安蠻族部落，部落放下武器走向文明。', 'barbarian');
        break;
      }
      default:
        break;
    }
    return result;
  }
  civ.barbarianInteraction = barbarianInteraction;

  function clanHostilityTo(game, clanId, pid) {
    var clan = findClan(game, clanId);
    if (!clan) return 50;
    if (clan.converted) return 0;
    var turn = turnOf(game);
    if (num(clan.bribedUntil[String(pid)], 0) > turn) return 0;
    var hostility = num(clan.hostility[String(pid)], 50);
    if (String(clan.incitedAgainst) === String(pid) &&
        turn < num(clan.incitedUntil, 0)) {
      hostility += 60;
    }
    return clamp(hostility, 0, 150);
  }
  civ.clanHostilityTo = clanHostilityTo;

  // ---------- 世界議會（簡化版） ----------
  function congressInterval(game) {
    var settings = (game && game.settings) || {};
    return Math.max(10, num(settings.congressInterval, 30));
  }
  function congressDue(game) {
    var majors = majorPlayers(game);
    if (majors.length < 2) return false;
    var maxEra = 0;
    majors.forEach(function (p) { maxEra = Math.max(maxEra, eraIndex(game, p)); });
    if (maxEra < 2) return false; // 中世紀後才召開
    var last = num(game.lastCongressTurn, 0);
    return turnOf(game) - last >= congressInterval(game);
  }
  civ.congressDue = congressDue;

  function hasResolution(game, resolutionId) {
    return arr(game && game.activeResolutions).some(function (r) {
      return r.id === resolutionId && turnOf(game) < r.until;
    });
  }
  civ.hasResolution = hasResolution;

  function resolutionTarget(game, resolutionId, targetId) {
    return arr(game && game.activeResolutions).some(function (r) {
      return r.id === resolutionId && String(r.targetId) === String(targetId) &&
        turnOf(game) < r.until;
    });
  }
  function isEmbargoed(game, pid) {
    return resolutionTarget(game, 'trade_embargo', pid);
  }
  civ.isEmbargoed = isEmbargoed;
  function isLuxuryBanned(game, resource) {
    return arr(game && game.activeResolutions).some(function (r) {
      return r.id === 'luxury_ban' && String(r.targetId) === String(resource) &&
        turnOf(game) < r.until;
    });
  }
  civ.isLuxuryBanned = isLuxuryBanned;

  function generateProposals(game) {
    var majors = majorPlayers(game);
    var maxEra = 0;
    majors.forEach(function (p) { maxEra = Math.max(maxEra, eraIndex(game, p)); });
    var eligible = RESOLUTION_DEFS.filter(function (r) { return maxEra >= r.minEra; });
    var proposals = [];
    var shuffled = eligible.slice();
    for (var i = shuffled.length - 1; i > 0; i--) {
      var j = Math.floor(rand(game) * (i + 1));
      var tmp = shuffled[i]; shuffled[i] = shuffled[j]; shuffled[j] = tmp;
    }
    var count = Math.min(3, shuffled.length);
    for (var k = 0; k < count; k++) {
      var def = shuffled[k];
      var proposal = {
        id: nextId(game, 'proposal'),
        resolutionId: def.id,
        name: def.name,
        desc: def.desc,
        proposerId: pick(game, majors).id,
        targetId: null,
        votesFor: 0,
        votesAgainst: 0,
        voters: {}
      };
      if (def.target === 'player') {
        // 禁運/譴責挑怨恨最高者，援助挑最弱者，慶典挑文化最高者
        var target = null;
        if (def.id === 'trade_embargo' || def.id === 'condemn_aggressor') {
          var worst = -1;
          majors.forEach(function (p) {
            var totalGrievance = 0;
            majors.forEach(function (q) {
              if (String(q.id) !== String(p.id)) {
                var rel = relation(game, q.id, p.id);
                if (rel) totalGrievance += rel.grievances;
              }
            });
            if (totalGrievance > worst) { worst = totalGrievance; target = p; }
          });
        } else if (def.id === 'military_aid' || def.id === 'emergency_aid') {
          var weakest = Infinity;
          majors.forEach(function (p) {
            var s = armyStrength(game, p.id) + citiesOf(game, p.id).length * 20;
            if (s < weakest) { weakest = s; target = p; }
          });
        } else if (def.id === 'culture_bomb') {
          var bestCulture = -1;
          majors.forEach(function (p) {
            var c = metric(game, p, 'culture');
            if (c > bestCulture) { bestCulture = c; target = p; }
          });
        } else {
          target = pick(game, majors);
        }
        proposal.targetId = target ? target.id : null;
      } else if (def.target === 'luxury') {
        var luxuries = [];
        majors.forEach(function (p) {
          if (isObj(p.resources) && isObj(p.resources.luxury)) {
            Object.keys(p.resources.luxury).forEach(function (name) {
              if (luxuries.indexOf(name) < 0) luxuries.push(name);
            });
          }
        });
        proposal.targetId = luxuries.length ? pick(game, luxuries) : '香料';
      }
      proposals.push(proposal);
    }
    return proposals;
  }
  civ.generateProposals = generateProposals;

  function aiVoteOnProposal(game, voterId, proposal) {
    var voter = playerById(game, voterId);
    if (!voter) return { vote: 'abstain', favorSpent: 0 };
    var def = null;
    RESOLUTION_DEFS.forEach(function (r) {
      if (r.id === proposal.resolutionId) def = r;
    });
    var score = 0;
    var targetId = proposal.targetId;
    var isTarget = targetId !== null && String(targetId) === String(voterId);
    switch (proposal.resolutionId) {
      case 'trade_embargo':
      case 'condemn_aggressor':
        if (isTarget) score -= 100;
        else score += -effectiveAttitude(game, voterId, targetId) * 0.6;
        if (voter.agendaId === 'trader') score -= 15;
        break;
      case 'military_aid':
      case 'emergency_aid':
        if (isTarget) score += 80;
        else score += effectiveAttitude(game, voterId, targetId) * 0.5;
        if (voter.agendaId === 'peacemaker') score += 20;
        break;
      case 'culture_bomb':
        if (isTarget) score += 80;
        else if (voter.agendaId === 'culturalist') score -= 20;
        else score += effectiveAttitude(game, voterId, targetId) * 0.3;
        break;
      case 'luxury_ban':
        score += resourceStock(voter, 'luxury', targetId) > 0 ? -60 : 15;
        break;
      case 'nuclear_ban':
        score += voter.personality.aggression > 0.7 ? -40 : 35;
        break;
      case 'world_fair':
      case 'science_fair':
        score += 30;
        if (voter.agendaId === 'culturalist' || voter.agendaId === 'scientist') score += 20;
        break;
      case 'climate_accord':
        score += voter.agendaId === 'environmentalist' ? 60 :
          (statOf(voter, 'co2Emissions') > 100 ? -40 : 10);
        break;
      case 'mercenary_companies':
        score += suzerainCount(game, voterId) > 0 ? 40 : 0;
        break;
      case 'migration_pact':
      case 'open_markets':
        score += voter.personality.trade * 50 - 10;
        break;
      case 'religious_freedom':
        score += voter.personality.religion * 40;
        break;
      case 'arms_control':
        score += armyStrength(game, voterId) > 300 ? -35 : 25;
        break;
      case 'border_treaty':
        score += voter.agendaId === 'expansionist' ? -30 : 20;
        break;
      default:
        score += effectiveAttitude(game, voterId, proposal.proposerId) * 0.3;
        break;
    }
    score += (rand(game) - 0.5) * 16;
    // 外交好感投入：立場越強投入越多（每票 10 點好感，上限依庫存）
    var favor = Math.max(0, Math.floor(num(voter.diplomaticFavor, 0)));
    var intensity = clamp(Math.abs(score) / 50, 0, 1);
    var extraVotes = Math.min(Math.floor(favor / 10), Math.floor(intensity * 4));
    var favorSpent = extraVotes * 10;
    if (Math.abs(score) < 6) return { vote: 'abstain', favorSpent: 0, score: Math.round(score) };
    return {
      vote: score > 0 ? 'for' : 'against',
      votes: 1 + extraVotes,
      favorSpent: favorSpent,
      score: Math.round(score)
    };
  }
  civ.aiVoteOnProposal = aiVoteOnProposal;

  function applyResolution(game, proposal) {
    var def = null;
    RESOLUTION_DEFS.forEach(function (r) {
      if (r.id === proposal.resolutionId) def = r;
    });
    if (!def) return null;
    if (!Array.isArray(game.activeResolutions)) game.activeResolutions = [];
    var active = {
      id: def.id,
      name: def.name,
      targetId: proposal.targetId,
      proposerId: proposal.proposerId,
      passedTurn: turnOf(game),
      until: turnOf(game) + def.turns
    };
    game.activeResolutions.push(active);
    var target = proposal.targetId !== null ? playerById(game, proposal.targetId) : null;
    var proposer = playerById(game, proposal.proposerId);
    switch (def.id) {
      case 'trade_embargo':
        if (target) {
          majorPlayers(game).forEach(function (p) {
            if (String(p.id) === String(target.id)) return;
            var rel = relation(game, p.id, target.id);
            if (rel) rel.openBorders = false;
          });
          addGrievances(game, target.id, proposal.proposerId, 50, '主導對我們的貿易禁運');
        }
        break;
      case 'military_aid':
        if (target) {
          target.gold = num(target.gold, 0) + 300;
          target.unitProductionBoost = num(target.unitProductionBoost, 0) + 0.25;
          adjustAttitude(game, target.id, proposal.proposerId, 15, '在議會為我們爭取軍援');
        }
        break;
      case 'culture_bomb':
        if (target) {
          target.cultureStockpile = num(target.cultureStockpile, 0) + 250;
          target.tourismBoost = num(target.tourismBoost, 0) + 0.3;
        }
        break;
      case 'condemn_aggressor':
        if (target) {
          majorPlayers(game).forEach(function (p) {
            if (String(p.id) === String(target.id)) return;
            if (hasMet(game, p.id, target.id)) {
              addGrievances(game, p.id, target.id, 50, '世界議會譴責侵略者');
              adjustAttitude(game, p.id, target.id, -12, '遭到世界議會譴責');
            }
          });
        }
        break;
      case 'emergency_aid':
        if (target) {
          target.gold = num(target.gold, 0) + 250;
          target.faith = num(target.faith, 0) + 100;
          adjustAttitude(game, target.id, proposal.proposerId, 12, '緊急援助提案');
        }
        break;
      case 'world_fair':
      case 'science_fair':
        if (proposer) awardDiplomaticPoints(game, proposer.id, 1, '主辦' + def.name);
        majorPlayers(game).forEach(function (p) {
          p.cultureStockpile = num(p.cultureStockpile, 0) + 60;
          if (def.id === 'science_fair') {
            p.scienceStockpile = num(p.scienceStockpile, 0) + 60;
          }
        });
        break;
      case 'climate_accord':
        majorPlayers(game).forEach(function (p) {
          if (statOf(p, 'co2Emissions') > 120) {
            majorPlayers(game).forEach(function (q) {
              if (String(q.id) !== String(p.id) && hasMet(game, q.id, p.id)) {
                addGrievances(game, q.id, p.id, 30, '違反氣候協定，碳排大戶');
              }
            });
          }
        });
        break;
      default:
        break;
    }
    log(game, '🏛️ 世界議會通過「' + def.name + '」' +
      (target ? '（目標：' + displayName(game, target.id) + '）' :
        (def.target === 'luxury' ? '（' + proposal.targetId + '）' : '')) +
      '，有效至第 ' + active.until + ' 回合。', 'congress');
    return active;
  }
  civ.applyResolution = applyResolution;

  function congressSession(game, opts) {
    opts = opts || {};
    var majors = majorPlayers(game);
    if (majors.length < 2) return { ok: false, reason: '文明數量不足' };
    var proposals = opts.proposals || generateProposals(game);
    var results = [];
    proposals.forEach(function (proposal) {
      proposal.votesFor = 0;
      proposal.votesAgainst = 0;
      proposal.voters = {};
      majors.forEach(function (voter) {
        ensurePlayerFields(game, voter);
        var decision;
        if (voter.isHuman && opts.humanVotes && opts.humanVotes[proposal.id]) {
          var hv = opts.humanVotes[proposal.id];
          decision = {
            vote: hv.vote,
            votes: 1 + Math.floor(num(hv.favorSpent, 0) / 10),
            favorSpent: num(hv.favorSpent, 0)
          };
        } else if (voter.isHuman && !opts.aiVotesForHuman) {
          decision = { vote: 'abstain', votes: 0, favorSpent: 0 };
        } else {
          decision = aiVoteOnProposal(game, voter.id, proposal);
        }
        var spent = Math.min(num(decision.favorSpent, 0),
          Math.max(0, Math.floor(voter.diplomaticFavor)));
        voter.diplomaticFavor -= spent;
        var votes = decision.vote === 'abstain' ? 0 : num(decision.votes, 1);
        if (decision.vote === 'for') proposal.votesFor += votes;
        else if (decision.vote === 'against') proposal.votesAgainst += votes;
        proposal.voters[String(voter.id)] = {
          vote: decision.vote, votes: votes, favorSpent: spent
        };
      });
      proposal.passed = proposal.votesFor > proposal.votesAgainst;
      if (proposal.passed) {
        applyResolution(game, proposal);
        awardDiplomaticPoints(game, proposal.proposerId, 1, '議會提案通過：' + proposal.name);
      } else {
        log(game, '🏛️ 世界議會否決「' + proposal.name + '」（贊成 ' +
          proposal.votesFor + ' / 反對 ' + proposal.votesAgainst + '）。', 'congress');
      }
      results.push(proposal);
    });
    game.lastCongressTurn = turnOf(game);
    if (!Array.isArray(game.congressHistory)) game.congressHistory = [];
    game.congressHistory.push({
      turn: turnOf(game),
      proposals: results.map(function (p) {
        return {
          resolutionId: p.resolutionId, name: p.name, targetId: p.targetId,
          votesFor: p.votesFor, votesAgainst: p.votesAgainst, passed: p.passed
        };
      })
    });
    return { ok: true, proposals: results, turn: turnOf(game) };
  }
  civ.congressSession = congressSession;

  function emergencySession(game, aggressorId, victimId) {
    // 侵略事件觸發緊急議會：通過則全體可對侵略者發動緊急戰爭
    var proposal = {
      id: nextId(game, 'proposal'),
      resolutionId: 'condemn_aggressor',
      name: '緊急狀態：譴責侵略者',
      desc: '譴責侵略者並授權緊急戰爭。',
      proposerId: victimId,
      targetId: aggressorId
    };
    var result = congressSession(game, { proposals: [proposal], aiVotesForHuman: true });
    if (result.ok && result.proposals[0].passed) {
      awardDiplomaticPoints(game, victimId, 1, '緊急議會成功譴責侵略者');
      log(game, '🚨 緊急議會通過：各國可對 ' + displayName(game, aggressorId) +
        ' 發動緊急狀態戰爭。', 'congress');
    }
    return result;
  }
  civ.emergencySession = emergencySession;

  // ---------- 外交勝利 ----------
  function awardDiplomaticPoints(game, pid, points, reason) {
    var p = playerById(game, pid);
    if (!p) return null;
    ensurePlayerFields(game, p);
    p.diplomaticVictoryPoints = num(p.diplomaticVictoryPoints, 0) + num(points, 0);
    if (!Array.isArray(p.diplomaticPointLog)) p.diplomaticPointLog = [];
    p.diplomaticPointLog.push({
      turn: turnOf(game), points: points, reason: reason || '外交成就'
    });
    log(game, '🏆 ' + displayName(game, pid) + ' 獲得 ' + points +
      ' 點外交勝利點（' + (reason || '外交成就') + '），累計 ' +
      p.diplomaticVictoryPoints + ' 點。', 'victory');
    return p.diplomaticVictoryPoints;
  }
  civ.awardDiplomaticPoints = awardDiplomaticPoints;

  function diplomaticVictoryPoints(game, pid) {
    var p = playerById(game, pid);
    if (!p) return { total: 0, breakdown: {} };
    ensurePlayerFields(game, p);
    var breakdown = {
      congress: num(p.diplomaticVictoryPoints, 0),
      suzerain: suzerainCount(game, pid),
      alliances: alliesOf(game, pid).length,
      friendships: friendsOf(game, pid).length - alliesOf(game, pid).length
    };
    // 總分以議會累積點為主，宗主/同盟為即時加權（示意換算）
    var total = breakdown.congress +
      Math.floor(breakdown.suzerain / 2) +
      Math.floor(breakdown.alliances / 2);
    return {
      total: total,
      stored: breakdown.congress,
      breakdown: breakdown,
      threshold: num((game.settings || {}).diplomaticVictoryThreshold, 20),
      log: arr(p.diplomaticPointLog)
    };
  }
  civ.diplomaticVictoryPoints = diplomaticVictoryPoints;

  function diplomaticRanking(game) {
    var rows = majorPlayers(game).map(function (p) {
      var vp = diplomaticVictoryPoints(game, p.id);
      var friends = friendsOf(game, p.id).length;
      var enemies = enemiesOf(game, p.id).length;
      var avgAttitude = 0, count = 0;
      majorPlayers(game).forEach(function (q) {
        if (String(q.id) === String(p.id)) return;
        if (!hasMet(game, q.id, p.id)) return;
        avgAttitude += effectiveAttitude(game, q.id, p.id);
        count++;
      });
      if (count) avgAttitude = Math.round(avgAttitude / count);
      return {
        id: p.id,
        name: displayName(game, p.id),
        victoryPoints: vp.total,
        suzerainCount: suzerainCount(game, p.id),
        allies: alliesOf(game, p.id).length,
        friends: friends,
        enemies: enemies,
        avgAttitudeFromOthers: avgAttitude,
        diplomaticFavor: Math.floor(num(p.diplomaticFavor, 0)),
        score: vp.total * 10 + friends * 6 - enemies * 8 + avgAttitude * 0.4
      };
    });
    rows.sort(function (x, y) { return y.score - x.score; });
    rows.forEach(function (row, i) { row.rank = i + 1; });
    return rows;
  }
  civ.diplomaticRanking = diplomaticRanking;

  function diplomaticFavorPerTurn(game, pid) {
    var p = playerById(game, pid);
    if (!p || !isMajor(p)) return 0;
    var gain = 0;
    var era = eraIndex(game, p);
    if (era >= 2) gain += 1; // 中世紀後基礎外交好感
    gain += suzerainCount(game, pid);
    gain += alliesOf(game, pid).length;
    if (hasKey(p.civics, 'diplomatic_service') || hasKey(p.civics, '外交部門')) gain += 2;
    if (p.governmentId === 'democracy' || p.government === 'democracy') gain += 2;
    return gain;
  }
  civ.diplomaticFavorPerTurn = diplomaticFavorPerTurn;

  // ---------- AI 外交決策 ----------
  function aiConsiderWar(game, pid) {
    var p = playerById(game, pid);
    if (!p || p.isHuman) return null;
    var best = null;
    majorPlayers(game).forEach(function (target) {
      if (String(target.id) === String(pid)) return;
      if (!hasMet(game, pid, target.id)) return;
      var check = canDeclareWar(game, pid, target.id, {});
      if (!check.ok) return;
      var attitude = effectiveAttitude(game, pid, target.id);
      var myArmy = armyStrength(game, pid);
      var theirArmy = armyStrength(game, target.id);
      var score = 0;
      score += -attitude * 0.9;
      score += (p.personality.aggression - 0.5) * 90;
      score += (p.personality.expansion - 0.5) * 40;
      if (myArmy > theirArmy * 1.5) score += 35;
      else if (myArmy < theirArmy * 0.8) score -= 45;
      var dist = nearestCityDistance(game, pid, target.id);
      if (dist > 16) score -= 40;
      else if (dist <= 7) score += 15;
      var rel = relation(game, pid, target.id);
      if (rel) score += Math.min(40, rel.grievances * 0.35);
      if (enemiesOf(game, pid).length > 0) score -= 50;
      if (p.warWeariness > 50) score -= 40;
      if (p.agendaId === 'peacemaker') score -= 60;
      if (p.agendaId === 'warmonger') score += 30;
      if (p.agendaId === 'opportunist' && theirArmy < myArmy * 0.5) score += 35;
      var allies = alliesOf(game, target.id).length;
      score -= allies * 22;
      if (!best || score > best.score) {
        best = { targetId: target.id, score: Math.round(score) };
      }
    });
    return best;
  }
  civ.aiConsiderWar = aiConsiderWar;

  function aiConsiderPeace(game, pid) {
    var p = playerById(game, pid);
    if (!p) return [];
    var offers = [];
    enemiesOf(game, pid).forEach(function (foeId) {
      var foe = playerById(game, foeId);
      if (!foe || foe.isCityState || foe.isBarbarian) return;
      var score = warScore(game, pid, foeId);
      var duration = warDuration(game, pid, foeId);
      var wantPeace = false;
      var reason = '';
      if (score < -35) { wantPeace = true; reason = '戰況不利，尋求停戰'; }
      else if (p.warWeariness > 80) { wantPeace = true; reason = '厭戰情緒高漲'; }
      else if (duration > 40 && Math.abs(score) < 15) {
        wantPeace = true; reason = '戰爭膠著，徒耗國力';
      } else if (score > 55 && duration > 15) {
        wantPeace = true; reason = '大獲全勝，索取賠償後停戰';
      }
      if (wantPeace) {
        var terms = {};
        if (score > 20) {
          terms.goldFromB = Math.min(
            Math.floor(num(foe.gold, 0) * 0.5),
            peaceTermsValue(game, pid, foeId));
        } else if (score < -20) {
          terms.goldFromA = Math.min(
            Math.floor(num(p.gold, 0) * 0.4),
            peaceTermsValue(game, foeId, pid));
        }
        offers.push({ foeId: foeId, score: score, reason: reason, terms: terms });
      }
    });
    return offers;
  }
  civ.aiConsiderPeace = aiConsiderPeace;

  function aiAllocateEnvoys(game, pid) {
    var p = playerById(game, pid);
    if (!p || p.isHuman) return [];
    ensurePlayerFields(game, p);
    var actions = [];
    var guard = 0;
    while (num(p.envoysAvailable, 0) > 0 && guard < 12) {
      guard++;
      var bestCs = null, bestScore = -Infinity;
      cityStatePlayers(game).forEach(function (cs) {
        if (!hasMet(game, pid, cs.id)) return;
        var mine = envoysAt(game, pid, cs.id);
        var standings = envoyStandings(game, cs.id);
        var leaderEnvoys = standings.length ? standings[0].envoys : 0;
        var score = 0;
        // 優先補到門檻 1/3/6 與奪取宗主
        if (mine === 0) score += 30;
        else if (mine === 2) score += 26;
        else if (mine === 5) score += 24;
        if (mine === leaderEnvoys) score += 34; // 超越領先者奪宗主
        else if (mine === leaderEnvoys - 1) score += 18;
        var typePref = {
          science: p.personality.science, culture: p.personality.culture,
          faith: p.personality.religion, gold: p.personality.trade,
          military: p.personality.aggression, industrial: p.personality.expansion
        };
        score += num(typePref[cs.cityStateType], 0.5) * 24;
        var dist = nearestCityDistance(game, pid, cs.id);
        if (dist <= 8) score += 8;
        else if (dist > 20) score -= 10;
        if (score > bestScore) { bestScore = score; bestCs = cs; }
      });
      if (!bestCs || bestScore < 12) break;
      var res = sendEnvoy(game, pid, bestCs.id, 1);
      if (!res.ok) break;
      actions.push({ csId: bestCs.id, envoys: res.envoys, becameSuzerain: res.becameSuzerain });
    }
    return actions;
  }
  civ.aiAllocateEnvoys = aiAllocateEnvoys;

  function aiDiplomacyTurn(game, pid) {
    var p = playerById(game, pid);
    if (!p || p.isHuman || !isMajor(p) || p.alive === false) return [];
    ensurePlayerFields(game, p);
    if (!p.agendaId) assignAgendas(game, p);
    var actions = [];
    // 1. 使節分配
    aiAllocateEnvoys(game, pid).forEach(function (a) {
      actions.push({ type: 'envoy', csId: a.csId });
    });
    // 2. 對好感極差者譴責（冷卻由狀態控制）
    majorPlayers(game).forEach(function (other) {
      if (String(other.id) === String(pid)) return;
      if (!hasMet(game, pid, other.id)) return;
      var rel = relation(game, pid, other.id);
      if (!rel || rel.state !== 'peace') return;
      var att = effectiveAttitude(game, pid, other.id);
      if (att < -55 && rand(game) < 0.3) {
        var res = denounce(game, pid, other.id);
        if (res.ok) actions.push({ type: 'denounce', targetId: other.id });
      }
    });
    // 3. 友誼與同盟提議
    majorPlayers(game).forEach(function (other) {
      if (String(other.id) === String(pid)) return;
      if (!hasMet(game, pid, other.id)) return;
      var rel = relation(game, pid, other.id);
      if (!rel) return;
      var att = effectiveAttitude(game, pid, other.id);
      if (rel.state === 'peace' && att > 32 && rand(game) < 0.35) {
        var fr = declareFriendship(game, pid, other.id);
        if (fr.ok) actions.push({ type: 'friendship', targetId: other.id });
      } else if (rel.state === 'friendship' && att > 48 && rand(game) < 0.3) {
        var typeByPersonality = 'economic';
        var pers = p.personality;
        var options = [
          ['military', pers.aggression], ['economic', pers.trade],
          ['cultural', pers.culture], ['research', pers.science],
          ['religious', pers.religion]
        ];
        options.sort(function (x, y) { return y[1] - x[1]; });
        typeByPersonality = options[0][0];
        var al = formAlliance(game, pid, other.id, typeByPersonality);
        if (al.ok) actions.push({ type: 'alliance', targetId: other.id, allianceType: typeByPersonality });
      }
    });
    // 4. 代表團/大使館
    if (p.gold > 200) {
      majorPlayers(game).forEach(function (other) {
        if (String(other.id) === String(pid)) return;
        if (!hasMet(game, pid, other.id)) return;
        var rel = relation(game, pid, other.id);
        if (rel && !rel.delegation && effectiveAttitude(game, pid, other.id) > -20 &&
            rand(game) < 0.25) {
          var d = sendDelegation(game, pid, other.id);
          if (d.ok) actions.push({ type: 'delegation', targetId: other.id });
        } else if (rel && rel.delegation && !rel.embassy &&
            eraIndex(game, p) >= 2 && p.gold > 350 && rand(game) < 0.2) {
          var e = sendDelegation(game, pid, other.id, { embassy: true });
          if (e.ok) actions.push({ type: 'embassy', targetId: other.id });
        }
      });
    }
    // 5. 和平提議
    aiConsiderPeace(game, pid).forEach(function (offer) {
      var foe = playerById(game, offer.foeId);
      if (foe && !foe.isHuman) {
        var res = makePeace(game, pid, offer.foeId, offer.terms);
        if (res.ok) actions.push({ type: 'peace', targetId: offer.foeId, reason: offer.reason });
      } else if (foe && foe.isHuman) {
        if (!Array.isArray(game.peaceOffers)) game.peaceOffers = [];
        game.peaceOffers.push({
          from: pid, to: offer.foeId, terms: offer.terms,
          reason: offer.reason, turn: turnOf(game)
        });
        actions.push({ type: 'peaceOffer', targetId: offer.foeId });
      }
    });
    // 6. 宣戰考量（門檻隨性格）
    var warPlan = aiConsiderWar(game, pid);
    if (warPlan && warPlan.score > 72 && rand(game) < 0.5) {
      var relT = relation(game, pid, warPlan.targetId);
      var useFormal = relT && relT.state === 'denounced';
      var war = declareWar(game, pid, warPlan.targetId, {
        casusBelli: useFormal ? 'formal' : 'none',
        skipDenounce: true
      });
      if (war.ok) actions.push({ type: 'war', targetId: warPlan.targetId, score: warPlan.score });
    }
    // 7. 交易提議：奢侈品換金幣
    if (rand(game) < 0.3 && isObj(p.resources) && isObj(p.resources.luxury)) {
      var surplus = Object.keys(p.resources.luxury).filter(function (name) {
        return num(p.resources.luxury[name], 0) >= 2;
      });
      if (surplus.length) {
        var buyers = majorPlayers(game).filter(function (other) {
          return String(other.id) !== String(pid) && hasMet(game, pid, other.id) &&
            !isAtWar(game, pid, other.id) && num(other.gold, 0) > 200;
        });
        if (buyers.length) {
          var buyer = pick(game, buyers);
          var lux = surplus[0];
          var price = dealValue(game, pid, buyer.id, { type: 'luxury', resource: lux });
          var dealRes = proposeDeal(game, pid, buyer.id, {
            itemsFrom: [{ type: 'luxury', resource: lux }],
            itemsTo: [{ type: 'gold', amount: Math.round(price * 0.95) }]
          });
          if (dealRes.ok) {
            actions.push({ type: 'deal', targetId: buyer.id, status: dealRes.status });
          }
        }
      }
    }
    return actions;
  }
  civ.aiDiplomacyTurn = aiDiplomacyTurn;

  // ---------- 每回合外交結算 ----------
  function diplomacyTurn(game) {
    if (!game) return { ok: false };
    initRelations(game);
    var turn = turnOf(game);
    var events = {
      turn: turn, payments: [], expiredDeals: [], quests: [],
      allianceLevelUps: [], congress: null, aiActions: []
    };
    // 1. 協議付款與到期
    arr(game.deals).slice().forEach(function (deal) {
      if (deal.turnsLeft > 0) {
        events.payments = events.payments.concat(processDealTurn(game, deal));
        deal.turnsLeft -= 1;
        if (deal.turnsLeft <= 0) {
          expireDeal(game, deal);
          events.expiredDeals.push(deal.id);
        }
      }
    });
    game.deals = arr(game.deals).filter(function (d) { return d.turnsLeft > 0; });
    // 2. 關係衰減、漂移、友誼/譴責到期
    var list = alivePlayers(game);
    list.forEach(function (a) {
      list.forEach(function (b) {
        if (String(a.id) === String(b.id)) return;
        if (hasMet(game, a.id, b.id)) decayRelation(game, a.id, b.id);
      });
    });
    // 3. 同盟升級
    majorPlayers(game).forEach(function (a) {
      alliesOf(game, a.id).forEach(function (allyId) {
        if (String(a.id) > String(allyId)) return; // 每對只處理一次（字串序）
        var relAB = relation(game, a.id, allyId);
        var relBA = relation(game, allyId, a.id);
        if (!relAB || relAB.allianceSince === null) return;
        var duration = turn - relAB.allianceSince;
        var level = allianceLevelForDuration(duration);
        if (level > num(relAB.allianceLevel, 1)) {
          relAB.allianceLevel = level;
          if (relBA) relBA.allianceLevel = level;
          events.allianceLevelUps.push({ a: a.id, b: allyId, level: level });
          log(game, '🏛️ ' + displayName(game, a.id) + ' 與 ' +
            displayName(game, allyId) + ' 的同盟升至 Lv.' + level + '！', 'alliance');
          adjustBoth(game, a.id, allyId, 5, 5, '同盟深化');
        }
      });
    });
    // 4. 戰爭疲勞：交戰累積、和平消退
    alivePlayers(game).forEach(function (p) {
      ensurePlayerFields(game, p);
      var wars = enemiesOf(game, p.id).filter(function (id) {
        var foe = playerById(game, id);
        return foe && isMajor(foe);
      }).length;
      if (wars > 0) {
        p.warWeariness = clamp(num(p.warWeariness, 0) + wars * 0.7, 0, 200);
      } else {
        p.warWeariness = clamp(num(p.warWeariness, 0) - 2, 0, 200);
      }
    });
    // 5. 外交好感累積
    majorPlayers(game).forEach(function (p) {
      var gain = diplomaticFavorPerTurn(game, p.id);
      if (gain > 0) p.diplomaticFavor = num(p.diplomaticFavor, 0) + gain;
    });
    // 6. 城邦任務檢查與補發、徵用到期、宗主刷新
    events.quests = checkQuests(game);
    majorPlayers(game).forEach(function (p) {
      cityStatePlayers(game).forEach(function (cs) {
        if (!hasMet(game, p.id, cs.id)) return;
        var active = arr(game.cityStateQuests).some(function (q) {
          return q.status === 'active' && String(q.csId) === String(cs.id) &&
            String(q.playerId) === String(p.id);
        });
        if (!active && rand(game) < 0.5) generateQuest(game, cs.id, p.id);
      });
    });
    cityStatePlayers(game).forEach(function (cs) {
      suzerainOf(game, cs.id);
      if (cs.leviedBy !== null && cs.leviedBy !== undefined &&
          cs.leviedUntil !== null && turn >= num(cs.leviedUntil, 0)) {
        returnLeviedUnits(game, cs.id);
      }
    });
    // 7. 承諾到期檢查
    alivePlayers(game).forEach(function (p) { checkPromises(game, p.id); });
    // 8. 聯合戰爭提案過期
    arr(game.jointWarProposals).forEach(function (proposal) {
      if (proposal.status === 'pending' && turn > proposal.expiresTurn) {
        proposal.status = 'expired';
      }
    });
    // 9. 決議到期清理
    game.activeResolutions = arr(game.activeResolutions).filter(function (r) {
      if (turn >= r.until) {
        log(game, '🏛️ 世界議會決議「' + r.name + '」到期失效。', 'congress');
        return false;
      }
      return true;
    });
    // 10. 世界議會定期召開
    if (congressDue(game) && !(game.settings && game.settings.manualCongress)) {
      events.congress = congressSession(game, { aiVotesForHuman: false });
    }
    // 11. AI 外交（可由 settings 關閉，例如玩家回合結算時分開跑）
    if (!(game.settings && game.settings.skipAiDiplomacy)) {
      majorPlayers(game).forEach(function (p) {
        if (!p.isHuman) {
          var acts = aiDiplomacyTurn(game, p.id);
          if (acts.length) events.aiActions.push({ id: p.id, actions: acts });
        }
      });
    }
    return events;
  }
  civ.diplomacyTurn = diplomacyTurn;

  // ---------- 報告與領袖台詞 ----------
  function relationStateLabel(state) {
    var labels = {
      peace: '和平', war: '交戰中', alliance: '同盟',
      friendship: '友誼', denounced: '譴責中'
    };
    return labels[state] || state || '和平';
  }
  civ.relationStateLabel = relationStateLabel;

  function pairReport(game, a, b) {
    var pa = playerById(game, a), pb = playerById(game, b);
    if (!pa || !pb) return '玩家不存在';
    if (!hasMet(game, a, b)) return displayName(game, a) + ' 尚未與 ' +
      displayName(game, b) + ' 相遇。';
    var rel = relation(game, a, b);
    var att = effectiveAttitude(game, a, b);
    var lines = [];
    lines.push(displayName(game, a) + ' → ' + displayName(game, b) + '：' +
      attitudeFace(att) + ' ' + attitudeLabel(att) + '（' + att + '），狀態：' +
      relationStateLabel(rel.state));
    if (rel.state === 'alliance') {
      var at = ALLIANCE_TYPES[rel.allianceType];
      lines.push('  ' + (at ? at.name : '同盟') + ' Lv.' + rel.allianceLevel +
        '（自第 ' + rel.allianceSince + ' 回合）');
    }
    if (rel.state === 'friendship' && rel.friendshipUntil) {
      lines.push('  友誼宣言至第 ' + rel.friendshipUntil + ' 回合');
    }
    if (rel.state === 'war' && rel.warStartTurn !== null) {
      lines.push('  交戰 ' + warDuration(game, a, b) + ' 回合，戰況分數 ' +
        warScore(game, a, b));
    }
    if (rel.peaceTreatyUntil && turnOf(game) < rel.peaceTreatyUntil) {
      lines.push('  和平條約至第 ' + rel.peaceTreatyUntil + ' 回合');
    }
    lines.push('  怨恨：' + Math.round(rel.grievances) + '（' +
      grievanceLabel(rel.grievances) + '），信任：' + Math.round(rel.trust));
    var flags = [];
    if (rel.openBorders) flags.push('開放邊界');
    if (rel.embassy) flags.push('大使館');
    else if (rel.delegation) flags.push('代表團');
    if (rel.defensivePact) flags.push('防禦協定');
    if (rel.tradeRoutes > 0) flags.push('商路×' + rel.tradeRoutes);
    if (flags.length) lines.push('  ' + flags.join('、'));
    var ev = evaluateAgenda(game, a, b);
    if (ev.agendaName) {
      lines.push('  議程「' + ev.agendaName + '」評估：' +
        (ev.delta >= 0 ? '+' : '') + ev.delta);
    }
    rel.reasons.slice(0, 6).forEach(function (r) {
      lines.push('  ' + (r.delta >= 0 ? '＋' : '－') +
        Math.abs(Math.round(r.delta)) + ' ' + r.text);
    });
    return lines.join('\n');
  }
  civ.pairReport = pairReport;

  function diplomacyReport(game, pid) {
    var p = playerById(game, pid);
    if (!p) return '玩家不存在';
    var lines = [];
    lines.push('=== ' + displayName(game, pid) + ' 外交報告（第 ' + turnOf(game) +
      ' 回合）===');
    var vp = diplomaticVictoryPoints(game, pid);
    lines.push('外交勝利點：' + vp.total + ' / ' + vp.threshold +
      '，外交好感：' + Math.floor(num(p.diplomaticFavor, 0)) +
      '（每回合 +' + diplomaticFavorPerTurn(game, pid) + '）');
    lines.push('宗主城邦：' + suzerainCount(game, pid) + ' 座，同盟：' +
      alliesOf(game, pid).length + '，友誼：' + friendsOf(game, pid).length +
      '，交戰：' + enemiesOf(game, pid).length);
    if (num(p.warWeariness, 0) > 0) {
      lines.push('戰爭疲勞：' + warWearinessEffects(game, pid).label +
        '（' + Math.round(p.warWeariness) + '）');
    }
    lines.push('--- 與各文明關係 ---');
    majorPlayers(game).forEach(function (other) {
      if (String(other.id) === String(pid)) return;
      lines.push(pairReport(game, pid, other.id));
    });
    var css = cityStatePlayers(game).filter(function (cs) {
      return hasMet(game, pid, cs.id);
    });
    if (css.length) {
      lines.push('--- 城邦 ---');
      css.forEach(function (cs) {
        var typeDef = CITY_STATE_TYPES[cs.cityStateType];
        var suz = suzerainOf(game, cs.id);
        lines.push(displayName(game, cs.id) + '（' +
          (typeDef ? typeDef.name : cs.cityStateType) + '）：使節 ' +
          envoysAt(game, pid, cs.id) + ' 名，' +
          envoyTierLabel(envoysAt(game, pid, cs.id)) + '，宗主國：' +
          (suz === null ? '無' : displayName(game, suz)));
      });
      var bonuses = cityStateBonuses(game, pid);
      lines.push('城邦加成總計：科技 +' + bonuses.science + '、文化 +' +
        bonuses.culture + '、信仰 +' + bonuses.faith + '、金幣 +' + bonuses.gold +
        '、產能 +' + bonuses.production + '、單位產能 +' + bonuses.unitProduction);
    }
    var quests = cityStateQuests(game, pid);
    if (quests.length) {
      lines.push('--- 進行中城邦任務 ---');
      quests.forEach(function (q) {
        var progress = questProgress(game, q);
        lines.push(displayName(game, q.csId) + '：「' + q.name + '」進度 ' +
          progress.current + '/' + progress.target + '，期限第 ' +
          q.expiresTurn + ' 回合');
      });
    }
    var deals = activeDeals(game, pid);
    if (deals.length) {
      lines.push('--- 進行中協議 ---');
      deals.forEach(function (deal) {
        lines.push(displayName(game, deal.from) + ' ↔ ' + displayName(game, deal.to) +
          '：剩 ' + deal.turnsLeft + ' 回合');
      });
    }
    if (arr(game.activeResolutions).length) {
      lines.push('--- 世界議會決議 ---');
      arr(game.activeResolutions).forEach(function (r) {
        lines.push('「' + r.name + '」至第 ' + r.until + ' 回合' +
          (r.targetId !== null && r.targetId !== undefined ?
            '（目標：' + displayName(game, r.targetId) + '）' : ''));
      });
    }
    return lines.join('\n');
  }
  civ.diplomacyReport = diplomacyReport;

  var GREETINGS = {
    '敵對': [
      '你們的使節最好長話短說，我們的耐心有限。',
      '又見面了。希望這次不是來挑釁的。',
      '我國人民不會忘記你們做過的事。'
    ],
    '不滿': [
      '哼，有話快說吧。',
      '我們之間有許多未解的問題。',
      '希望這次會面能有所進展，雖然我不抱期望。'
    ],
    '中立': [
      '歡迎來到我國。願此次會面互利共贏。',
      '久仰大名。讓我們談談彼此的利益。',
      '和平與貿易，是我們共同的語言。'
    ],
    '友好': [
      '老朋友！見到你真令人高興。',
      '我國的大門永遠為你們敞開。',
      '願我們的友誼如江河長流。'
    ],
    '同盟': [
      '盟友！你的敵人就是我的敵人。',
      '我們並肩作戰，無人能敵。',
      '同盟萬歲！有什麼需要儘管開口。'
    ]
  };
  function leaderGreeting(game, speakerId, listenerId) {
    var att = effectiveAttitude(game, speakerId, listenerId);
    var label = attitudeLabel(att);
    var pool = GREETINGS[label] || GREETINGS['中立'];
    var speaker = playerById(game, speakerId);
    var agendaLine = '';
    if (speaker && speaker.agendaId) {
      var def = agendaDef(speaker.agendaId);
      if (def) agendaLine = '（議程：' + def.name + '）';
    }
    return leaderName(speaker) + agendaLine + '：「' + pick(game, pool) + '」';
  }
  civ.leaderGreeting = leaderGreeting;

  function threatAssessment(game, pid, foeId) {
    var myArmy = armyStrength(game, pid);
    var theirArmy = armyStrength(game, foeId);
    var ratio = myArmy > 0 ? theirArmy / myArmy : 3;
    var dist = nearestCityDistance(game, pid, foeId);
    var attitude = effectiveAttitude(game, foeId, pid);
    var score = 0;
    score += clamp((ratio - 1) * 45, -30, 60);
    if (dist <= 6) score += 25;
    else if (dist <= 10) score += 12;
    else if (dist > 18) score -= 18;
    score += clamp(-attitude * 0.45, -25, 45);
    var foe = playerById(game, foeId);
    if (foe && foe.personality) score += (foe.personality.aggression - 0.5) * 36;
    if (isAtWar(game, pid, foeId)) score += 40;
    score = clamp(Math.round(score), 0, 100);
    var label = '低';
    if (score >= 75) label = '極高';
    else if (score >= 55) label = '高';
    else if (score >= 35) label = '中';
    else if (score >= 18) label = '偏低';
    return {
      score: score, label: label,
      armyRatio: Math.round(ratio * 100) / 100,
      distance: dist, attitude: attitude
    };
  }
  civ.threatAssessment = threatAssessment;

  function availableDiplomaticActions(game, a, b) {
    var actions = [];
    var pa = playerById(game, a), pb = playerById(game, b);
    if (!pa || !pb) return actions;
    if (!hasMet(game, a, b)) {
      actions.push({ id: 'meet', name: '正式相遇', enabled: true });
      return actions;
    }
    var rel = relation(game, a, b);
    function push(id, name, enabled, reason) {
      actions.push({ id: id, name: name, enabled: !!enabled, reason: reason || null });
    }
    push('compliment', '稱讚', rel.state !== 'war');
    push('insult', '侮辱', true);
    push('gift', '贈禮', pa.gold > 0);
    push('deal', '提出交易', true);
    var relMine = relation(game, a, b);
    push('delegation', '派遣代表團', !relMine.delegation && !relMine.embassy);
    push('embassy', '設立大使館', !relMine.embassy && eraIndex(game, pa) >= 2,
      eraIndex(game, pa) < 2 ? '中世紀解鎖' : null);
    push('openBorders', '開放邊界', !relMine.openBorders && rel.state !== 'war');
    push('friendship', '宣告友誼',
      rel.state === 'peace' || rel.state === 'denounced');
    push('alliance', '締結同盟', rel.state === 'friendship');
    push('denounce', '譴責',
      rel.state === 'peace');
    var warCheck = canDeclareWar(game, a, b, {});
    push('declareWar', '宣戰', warCheck.ok, warCheck.ok ? null : warCheck.reason);
    push('jointWar', '提議聯合戰爭', rel.state !== 'war');
    push('makePeace', '議和', rel.state === 'war');
    push('demand', '勒索進貢', rel.state !== 'war');
    if (pb.isCityState) {
      push('sendEnvoy', '派遣使節', num(pa.envoysAvailable, 0) > 0);
      push('levy', '徵用軍隊',
        String(suzerainOf(game, b)) === String(a));
    }
    return actions;
  }
  civ.availableDiplomaticActions = availableDiplomaticActions;

  // 供其他模組查詢的便利函式
  civ.isFriendOrAlly = function (game, a, b) {
    var rel = relation(game, a, b);
    return !!rel && (rel.state === 'friendship' || rel.state === 'alliance');
  };
  civ.canEnterTerritory = function (game, a, b) {
    // a 的單位能否進入 b 的領土
    if (String(a) === String(b)) return true;
    var rel = relation(game, a, b);
    if (!rel) return false;
    if (rel.state === 'war') return true;
    if (rel.openBorders) return true;
    var pb = playerById(game, b);
    if (pb && pb.isCityState && String(suzerainOf(game, b)) === String(a)) return true;
    return false;
  };
})();
