// WhiskyBoss Everything #1002 — 文明模組：宗教系統（萬神殿、創教、壓力傳播、神學戰鬥、信仰購買、宗教勝利）
// 純邏輯、headless 可測；資料表優先讀 civ.PANTHEONS / civ.BELIEFS / civ.RELIGION_NAMES（call-time），缺席時用內建後備表。
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
'use strict';
var civ = KOS.civ || (KOS.civ = {});

/* ============================================================
 * 一、常數與後備資料表
 * ============================================================ */

var PANTHEON_FAITH_THRESHOLD = 25;      // 創立萬神殿所需信仰（隨已創立數遞增，見 pantheonThreshold）
var PANTHEON_THRESHOLD_STEP = 5;
var PROPHET_POINTS_REQUIRED = 60;       // 大先知點數門檻（或以信仰購買）
var PROPHET_FAITH_COST = 150;
var PRESSURE_RADIUS = 10;               // 被動壓力半徑（格）
var PRESSURE_BASE = 1.0;                // 每回合基礎壓力（多數城市）
var PRESSURE_HOLY_MULT = 2.0;           // 聖城壓力倍率
var PRESSURE_DECAY = 0.02;              // 無來源壓力每回合衰減比例
var PRESSURE_FLOOR = 0.01;              // 低於此值清除
var MAJORITY_SHARE = 0.5;               // 多數信仰門檻（壓力佔比）
var SPREAD_BURST = 200;                 // 傳教士一次傳播的壓力爆發
var APOSTLE_BURST = 320;
var HERESY_REMOVAL = 0.75;              // 宗教裁判官移除異教壓力比例
var TRADE_PRESSURE = 0.5;               // 貿易路線每回合壓力
var MAX_ROCK_BANDS = 8;

civ.RELIGION_CONSTANTS = {
  pantheonFaithThreshold: PANTHEON_FAITH_THRESHOLD,
  prophetPointsRequired: PROPHET_POINTS_REQUIRED,
  prophetFaithCost: PROPHET_FAITH_COST,
  pressureRadius: PRESSURE_RADIUS,
  pressureBase: PRESSURE_BASE,
  holyCityMultiplier: PRESSURE_HOLY_MULT,
  majorityShare: MAJORITY_SHARE,
  spreadBurst: SPREAD_BURST,
  apostleBurst: APOSTLE_BURST
};

// 後備宗教名稱（civ.RELIGION_NAMES 缺席時使用）
var FALLBACK_RELIGION_NAMES = [
  { id: 'buddhism', name: '佛教', icon: '☸' },
  { id: 'christianity', name: '基督教', icon: '✝' },
  { id: 'islam', name: '伊斯蘭教', icon: '☪' },
  { id: 'hinduism', name: '印度教', icon: '🕉' },
  { id: 'judaism', name: '猶太教', icon: '✡' },
  { id: 'taoism', name: '道教', icon: '☯' },
  { id: 'confucianism', name: '儒教', icon: '儒' },
  { id: 'shinto', name: '神道', icon: '⛩' },
  { id: 'sikhism', name: '錫克教', icon: '☬' },
  { id: 'zoroastrianism', name: '祆教', icon: '🔥' },
  { id: 'kavalan-faith', name: '噶瑪蘭信仰', icon: '🥃' },
  { id: 'whisky-cult', name: '威士忌教團', icon: '🛢' },
  { id: 'sea-mother', name: '海母信仰', icon: '🌊' },
  { id: 'mountain-spirit', name: '山靈崇拜', icon: '⛰' },
  { id: 'sun-cult', name: '太陽崇拜', icon: '☀' },
  { id: 'moon-cult', name: '月神信仰', icon: '☾' }
];

var RELIGION_COLORS = [
  '#e8b93d', '#c0392b', '#2471a3', '#229954', '#7d3c98', '#ca6f1e',
  '#148f77', '#b03a5b', '#5d6d7e', '#9a7d0a', '#1a5276', '#6c3483'
];

// 後備萬神殿：effects 鍵值語彙見 pantheonEffects 說明；tags 供 AI 評分
var FALLBACK_PANTHEONS = [
  { id: 'god-of-the-forge', name: '鍛造之神', icon: '🔨', desc: '擁有礦場的城市 +1 生產力，軍營 +1 信仰。',
    effects: { productionPerMine: 1, faithPerEncampment: 1 }, tags: ['production', 'military'] },
  { id: 'god-of-the-sea', name: '海洋之神', icon: '🌊', desc: '漁船 +1 生產力，沿海城市 +1 信仰。',
    effects: { productionPerFishingBoat: 1, faithPerCoastalCity: 1 }, tags: ['coastal', 'production'] },
  { id: 'god-of-the-open-sky', name: '蒼穹之神', icon: '🦅', desc: '牧場 +1 文化。',
    effects: { culturePerPasture: 1 }, tags: ['culture', 'pasture'] },
  { id: 'goddess-of-the-harvest', name: '豐收女神', icon: '🌾', desc: '農場 +1 信仰，城市成長 +10%。',
    effects: { faithPerFarm: 1, growthPct: 10 }, tags: ['food', 'growth', 'faith'] },
  { id: 'goddess-of-the-hunt', name: '狩獵女神', icon: '🏹', desc: '營地 +1 食物、+1 生產力。',
    effects: { foodPerCamp: 1, productionPerCamp: 1 }, tags: ['food', 'production', 'camp'] },
  { id: 'river-goddess', name: '河流女神', icon: '🏞', desc: '聖地鄰近河流時 +2 住房、+2 宜居度。',
    effects: { housingHolySiteRiver: 2, amenitiesHolySiteRiver: 2 }, tags: ['housing', 'river'] },
  { id: 'desert-folklore', name: '沙漠傳說', icon: '🏜', desc: '沙漠地格 +1 信仰。',
    effects: { faithPerDesertTile: 1 }, tags: ['faith', 'desert'] },
  { id: 'dance-of-the-aurora', name: '極光之舞', icon: '🌌', desc: '苔原地格 +1 信仰。',
    effects: { faithPerTundraTile: 1 }, tags: ['faith', 'tundra'] },
  { id: 'sacred-path', name: '神聖之路', icon: '🌳', desc: '雨林地格 +1 文化。',
    effects: { culturePerJungleTile: 1 }, tags: ['culture', 'jungle'] },
  { id: 'stone-circles', name: '巨石陣圈', icon: '🗿', desc: '採石場 +2 信仰。',
    effects: { faithPerQuarry: 2 }, tags: ['faith', 'quarry'] },
  { id: 'earth-goddess', name: '大地女神', icon: '🌍', desc: '魅力值高的地格 +1 信仰。',
    effects: { faithPerAppealingTile: 1 }, tags: ['faith', 'appeal'] },
  { id: 'fertility-rites', name: '生育儀式', icon: '👶', desc: '城市成長 +10%，開拓者生產 +25%。',
    effects: { growthPct: 10, settlerProductionPct: 25 }, tags: ['growth', 'expansion'] },
  { id: 'religious-settlements', name: '宗教聚落', icon: '🏘', desc: '邊界擴張速度 +15%。',
    effects: { borderGrowthPct: 15 }, tags: ['expansion', 'culture'] },
  { id: 'divine-spark', name: '神聖火花', icon: '✨', desc: '聖地、學院、劇院廣場 +1 大人物點數。',
    effects: { greatPersonPointsPerDistrict: 1 }, tags: ['great-people', 'science', 'culture'] },
  { id: 'initiation-rites', name: '入教儀式', icon: '🕯', desc: '清除蠻族營地 +50 信仰。',
    effects: { faithPerBarbarianCamp: 50 }, tags: ['faith', 'military'] },
  { id: 'god-of-craftsmen', name: '工匠之神', icon: '⚒', desc: '戰略資源改良 +1 生產力、+1 信仰。',
    effects: { productionPerStrategic: 1, faithPerStrategic: 1 }, tags: ['production', 'faith'] },
  { id: 'god-of-war', name: '戰爭之神', icon: '⚔', desc: '在聖地鄰近格擊殺單位獲得等同戰鬥力的信仰。',
    effects: { faithOnKillNearHolySite: 1 }, tags: ['military', 'faith'] },
  { id: 'goddess-of-festivals', name: '節慶女神', icon: '🎉', desc: '種植園 +1 文化。',
    effects: { culturePerPlantation: 1 }, tags: ['culture', 'plantation'] },
  { id: 'god-of-healing', name: '治癒之神', icon: '💚', desc: '單位在友方領土每回合 +20 生命恢復。',
    effects: { healingInTerritory: 20 }, tags: ['military', 'healing'] },
  { id: 'city-patron-goddess', name: '城市守護女神', icon: '🏛', desc: '建造第一個區域的生產力 +25%。',
    effects: { firstDistrictProductionPct: 25 }, tags: ['production', 'district'] },
  { id: 'monument-to-the-gods', name: '諸神紀念碑', icon: '🏺', desc: '遠古與古典奇觀生產力 +15%。',
    effects: { wonderProductionPct: 15 }, tags: ['wonder', 'production'] },
  { id: 'oral-tradition', name: '口述傳統', icon: '📜', desc: '種植園 +1 文化、+1 信仰。',
    effects: { culturePerPlantation: 1, faithPerPlantation: 1 }, tags: ['culture', 'faith'] },
  { id: 'religious-idols', name: '宗教偶像', icon: '🗽', desc: '礦場奢侈資源 +2 信仰。',
    effects: { faithPerMineLuxury: 2 }, tags: ['faith', 'mine'] },
  { id: 'god-of-the-sun', name: '太陽之神', icon: '☀', desc: '小麥、稻米、玉米農場 +1 信仰、+1 食物。',
    effects: { faithPerGrainFarm: 1, foodPerGrainFarm: 1 }, tags: ['faith', 'food'] }
];

// 後備信仰信條：type 為 founder/follower/worship/enhancer；effects 見 beliefEffects
var FALLBACK_BELIEFS = [
  // 創始人信條
  { id: 'tithe', name: '什一稅', type: 'founder', desc: '每座信仰此宗教的城市 +1 金幣。',
    effects: { goldPerFollowerCity: 1 }, tags: ['gold'] },
  { id: 'church-property', name: '教會財產', type: 'founder', desc: '每座信仰此宗教的城市 +2 金幣。',
    effects: { goldPerFollowerCity: 2 }, tags: ['gold'] },
  { id: 'pilgrimage', name: '朝聖', type: 'founder', desc: '每座外國信仰城市 +2 信仰。',
    effects: { faithPerForeignFollowerCity: 2 }, tags: ['faith'] },
  { id: 'world-church', name: '世界教會', type: 'founder', desc: '每 5 名外國信徒 +1 文化。',
    effects: { culturePerForeignFollowers: 0.2 }, tags: ['culture'] },
  { id: 'stewardship', name: '管家職分', type: 'founder', desc: '每座信仰城市 +1 食物、+1 生產力。',
    effects: { foodPerFollowerCity: 1, productionPerFollowerCity: 1 }, tags: ['food', 'production'] },
  { id: 'papal-primacy', name: '教宗至上', type: 'founder', desc: '城邦使者額外 +1 影響力，信仰城市 +1 信仰。',
    effects: { envoyInfluence: 1, faithPerFollowerCity: 1 }, tags: ['diplomacy', 'faith'] },
  { id: 'lay-ministry', name: '平信徒事工', type: 'founder', desc: '每座信仰城市 +1 文化。',
    effects: { culturePerFollowerCity: 1 }, tags: ['culture'] },
  { id: 'cross-cultural-dialogue', name: '跨文化對話', type: 'founder', desc: '每 10 名信徒 +1 科技。',
    effects: { sciencePerFollowers: 0.1 }, tags: ['science'] },
  // 信徒信條
  { id: 'feed-the-world', name: '餵養世界', type: 'follower', desc: '聖地建築 +3 食物、+2 住房。',
    effects: { foodPerHolySiteBuilding: 3, housingPerHolySiteBuilding: 2 }, tags: ['food', 'housing'] },
  { id: 'choral-music', name: '合唱音樂', type: 'follower', desc: '聖地建築 +2 文化。',
    effects: { culturePerHolySiteBuilding: 2 }, tags: ['culture'] },
  { id: 'religious-community', name: '宗教社群', type: 'follower', desc: '聖地建築 +2 住房、+1 宜居度。',
    effects: { housingPerHolySiteBuilding: 2, amenitiesPerHolySiteBuilding: 1 }, tags: ['housing'] },
  { id: 'work-ethic', name: '工作倫理', type: 'follower', desc: '聖地相鄰加成同時提供生產力。',
    effects: { holySiteAdjacencyProduction: 1 }, tags: ['production'] },
  { id: 'jesuit-education', name: '耶穌會教育', type: 'follower', desc: '可用信仰購買學院與劇院建築。',
    effects: { faithBuyCampusTheater: 1 }, tags: ['science', 'culture'] },
  { id: 'zen-meditation', name: '禪修', type: 'follower', desc: '聖地建築 +1 宜居度，城市 +1 住房。',
    effects: { amenitiesPerHolySiteBuilding: 1, housingPerMajorityCity: 1 }, tags: ['housing', 'amenities'] },
  { id: 'divine-inspiration', name: '神聖靈感', type: 'follower', desc: '世界奇觀 +4 信仰。',
    effects: { faithPerWonder: 4 }, tags: ['faith', 'wonder'] },
  { id: 'reliquaries', name: '聖物匣', type: 'follower', desc: '聖物 +2 信仰、+2 觀光。',
    effects: { faithPerRelic: 2, tourismPerRelic: 2 }, tags: ['faith', 'tourism'] },
  { id: 'warrior-monks', name: '武僧', type: 'follower', desc: '可用信仰購買武僧單位。',
    effects: { unlockUnit: 'warrior-monk' }, tags: ['military'] },
  { id: 'gurdwara-faith', name: '共享廚房', type: 'follower', desc: '信仰城市 +2 食物。',
    effects: { foodPerMajorityCity: 2 }, tags: ['food'] },
  // 崇拜信條（解鎖崇拜建築）
  { id: 'cathedral', name: '大教堂', type: 'worship', desc: '解鎖大教堂：+3 信仰、+1 文化、宗教藝術槽。',
    effects: { worshipBuilding: 'cathedral', faithPerWorshipBuilding: 3, culturePerWorshipBuilding: 1 },
    building: { id: 'cathedral', name: '大教堂', faithCost: 380, yields: { faith: 3, culture: 1 } }, tags: ['culture', 'faith'] },
  { id: 'mosque', name: '清真寺', type: 'worship', desc: '解鎖清真寺：+3 信仰，傳教士/使徒 +1 傳播次數。',
    effects: { worshipBuilding: 'mosque', faithPerWorshipBuilding: 3, spreadChargesBonus: 1 },
    building: { id: 'mosque', name: '清真寺', faithCost: 380, yields: { faith: 3 } }, tags: ['spread', 'faith'] },
  { id: 'pagoda', name: '寶塔', type: 'worship', desc: '解鎖寶塔：+3 信仰、+1 住房。',
    effects: { worshipBuilding: 'pagoda', faithPerWorshipBuilding: 3, housingPerWorshipBuilding: 1 },
    building: { id: 'pagoda', name: '寶塔', faithCost: 380, yields: { faith: 3 } }, tags: ['housing', 'faith'] },
  { id: 'synagogue', name: '會堂', type: 'worship', desc: '解鎖會堂：+5 信仰。',
    effects: { worshipBuilding: 'synagogue', faithPerWorshipBuilding: 5 },
    building: { id: 'synagogue', name: '會堂', faithCost: 380, yields: { faith: 5 } }, tags: ['faith'] },
  { id: 'stupa', name: '佛塔', type: 'worship', desc: '解鎖佛塔：+3 信仰、+1 宜居度。',
    effects: { worshipBuilding: 'stupa', faithPerWorshipBuilding: 3, amenitiesPerWorshipBuilding: 1 },
    building: { id: 'stupa', name: '佛塔', faithCost: 380, yields: { faith: 3 } }, tags: ['amenities', 'faith'] },
  { id: 'wat', name: '佛寺', type: 'worship', desc: '解鎖佛寺：+3 信仰、+2 科技。',
    effects: { worshipBuilding: 'wat', faithPerWorshipBuilding: 3, sciencePerWorshipBuilding: 2 },
    building: { id: 'wat', name: '佛寺', faithCost: 380, yields: { faith: 3, science: 2 } }, tags: ['science', 'faith'] },
  { id: 'meeting-house', name: '聚會所', type: 'worship', desc: '解鎖聚會所：+3 信仰、+2 生產力。',
    effects: { worshipBuilding: 'meeting-house', faithPerWorshipBuilding: 3, productionPerWorshipBuilding: 2 },
    building: { id: 'meeting-house', name: '聚會所', faithCost: 380, yields: { faith: 3, production: 2 } }, tags: ['production', 'faith'] },
  { id: 'gurdwara', name: '謁師所', type: 'worship', desc: '解鎖謁師所：+3 信仰、+2 食物。',
    effects: { worshipBuilding: 'gurdwara', faithPerWorshipBuilding: 3, foodPerWorshipBuilding: 2 },
    building: { id: 'gurdwara', name: '謁師所', faithCost: 380, yields: { faith: 3, food: 2 } }, tags: ['food', 'faith'] },
  { id: 'dar-e-mehr', name: '光明殿', type: 'worship', desc: '解鎖光明殿：+3 信仰，聖地 +1 住房。',
    effects: { worshipBuilding: 'dar-e-mehr', faithPerWorshipBuilding: 3, housingPerWorshipBuilding: 1 },
    building: { id: 'dar-e-mehr', name: '光明殿', faithCost: 380, yields: { faith: 3 } }, tags: ['housing', 'faith'] },
  // 強化信條
  { id: 'itinerant-preachers', name: '巡迴傳教士', type: 'enhancer', desc: '被動壓力傳播距離 +3 格。',
    effects: { pressureRadiusBonus: 3 }, tags: ['spread'] },
  { id: 'missionary-zeal', name: '傳教熱忱', type: 'enhancer', desc: '傳教士與使徒傳播強度 +30%。',
    effects: { spreadStrengthPct: 30 }, tags: ['spread'] },
  { id: 'holy-order', name: '神聖修會', type: 'enhancer', desc: '傳教士與使徒信仰購買費用 -30%。',
    effects: { religiousUnitCostPct: -30 }, tags: ['spread', 'faith'] },
  { id: 'defender-of-the-faith', name: '信仰捍衛者', type: 'enhancer', desc: '在信仰城市領土內戰鬥 +5 戰鬥力。',
    effects: { combatStrengthInFollowerTerritory: 5 }, tags: ['military'] },
  { id: 'crusade', name: '十字軍', type: 'enhancer', desc: '在信仰此宗教的外國城市領土內戰鬥 +10 戰鬥力。',
    effects: { combatStrengthInForeignFollowerTerritory: 10 }, tags: ['military'] },
  { id: 'just-war', name: '正義之戰', type: 'enhancer', desc: '在信仰此宗教的城市領土內戰鬥 +5 戰鬥力。',
    effects: { combatStrengthInFollowerTerritory: 5 }, tags: ['military'] },
  { id: 'burial-grounds', name: '墓園', type: 'enhancer', desc: '聖地 +1 文化、+1 信仰。',
    effects: { culturePerHolySite: 1, faithPerHolySite: 1 }, tags: ['culture', 'faith'] },
  { id: 'religious-colonization', name: '宗教殖民', type: 'enhancer', desc: '新城市自動信仰此宗教。',
    effects: { newCitiesConvert: 1 }, tags: ['spread', 'expansion'] },
  { id: 'monastic-isolation', name: '修道隔離', type: 'enhancer', desc: '城市忠誠度壓力 -50%，信仰 +1/城。',
    effects: { loyaltyPressurePct: -50, faithPerMajorityCity: 1 }, tags: ['loyalty', 'faith'] },
  { id: 'scripture', name: '經文', type: 'enhancer', desc: '被動壓力強度 +50%。',
    effects: { pressureStrengthPct: 50 }, tags: ['spread'] }
];

// 宗教單位基礎資料（civ.UNITS 缺席或未含宗教單位時使用）
var RELIGIOUS_UNITS = {
  'missionary': { id: 'missionary', name: '傳教士', faithCost: 150, spreadCharges: 3, strength: 100, movement: 4, desc: '傳播宗教 3 次，無法進行神學戰鬥。' },
  'apostle': { id: 'apostle', name: '使徒', faithCost: 400, spreadCharges: 3, strength: 110, movement: 4, desc: '可傳播、宣教新信條與神學戰鬥。' },
  'inquisitor': { id: 'inquisitor', name: '宗教裁判官', faithCost: 300, spreadCharges: 3, strength: 75, movement: 4, desc: '移除己方城市的異教壓力，神學戰鬥有加成。' },
  'guru': { id: 'guru', name: '上師', faithCost: 200, spreadCharges: 3, strength: 90, movement: 4, desc: '治療鄰近宗教單位。' },
  'great-prophet': { id: 'great-prophet', name: '大先知', faithCost: 0, spreadCharges: 1, strength: 100, movement: 4, desc: '創立或強化宗教。' },
  'warrior-monk': { id: 'warrior-monk', name: '武僧', faithCost: 200, spreadCharges: 0, strength: 35, movement: 3, desc: '以信仰購買的近戰單位。' },
  'rock-band': { id: 'rock-band', name: '搖滾樂團', faithCost: 600, spreadCharges: 3, strength: 0, movement: 4, desc: '巡演產生觀光與文化壓力。' },
  'cultist': { id: 'cultist', name: '邪教徒', faithCost: 300, spreadCharges: 3, strength: 0, movement: 4, desc: '招募儀式降低城市忠誠度（示意）。' }
};

var APOSTLE_PROMOTIONS = {
  'translator': { id: 'translator', name: '翻譯者', desc: '在外國城市傳播強度三倍。', foreignSpreadMult: 3 },
  'proselytizer': { id: 'proselytizer', name: '勸誘者', desc: '傳播時移除目標城市 75% 其他宗教壓力。', purgeOthers: 0.75 },
  'debater': { id: 'debater', name: '辯論家', desc: '神學戰鬥 +20 戰鬥力。', combatBonus: 20 },
  'heathen-conversion': { id: 'heathen-conversion', name: '異教皈依', desc: '可招募相鄰蠻族單位。', convertBarbarians: true },
  'martyr': { id: 'martyr', name: '殉道者', desc: '死亡時獲得聖物，壓力爆發加倍。', relicOnDeath: true, deathBurstMult: 2 },
  'indulgence-vendor': { id: 'indulgence-vendor', name: '贖罪券販售者', desc: '傳播時獲得 100 金幣。', goldOnSpread: 100 },
  'orator': { id: 'orator', name: '演說家', desc: '傳播次數 +2。', extraCharges: 2 },
  'pilgrim': { id: 'pilgrim', name: '朝聖者', desc: '移動力 +2，傳播距離 +1。', movementBonus: 2, spreadRange: 1 },
  'chaplain': { id: 'chaplain', name: '隨軍牧師', desc: '鄰近軍事單位 +5 戰鬥力。', auraCombatBonus: 5 }
};
civ.APOSTLE_PROMOTIONS = APOSTLE_PROMOTIONS;
civ.RELIGIOUS_UNITS = RELIGIOUS_UNITS;

/* ============================================================
 * 二、通用小工具（防禦性存取，容忍各模組欄位差異）
 * ============================================================ */

function isObj(v) { return v !== null && typeof v === 'object'; }
function num(v, dflt) { var n = Number(v); return isFinite(n) ? n : (dflt || 0); }
function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
function round2(v) { return Math.round(v * 100) / 100; }
function asArray(v) {
  if (Array.isArray(v)) return v;
  if (isObj(v)) return Object.keys(v).map(function (k) { return v[k]; });
  return [];
}
function cloneEffects(src) {
  var out = {};
  if (!isObj(src)) return out;
  Object.keys(src).forEach(function (k) { out[k] = src[k]; });
  return out;
}
function addEffects(dst, src, mult) {
  if (!isObj(src)) return dst;
  var m = mult == null ? 1 : mult;
  Object.keys(src).forEach(function (k) {
    var v = src[k];
    if (typeof v === 'number') dst[k] = round2((dst[k] || 0) + v * m);
    else if (dst[k] === undefined) dst[k] = v;
  });
  return dst;
}
function ensureGame(game) {
  if (!isObj(game)) return null;
  if (!Array.isArray(game.religions)) game.religions = [];
  if (!Array.isArray(game.players)) game.players = [];
  if (!Array.isArray(game.cities)) game.cities = [];
  if (!Array.isArray(game.units)) game.units = [];
  if (!Array.isArray(game.log)) game.log = [];
  if (!isObj(game.nextIds)) game.nextIds = {};
  if (game.turn == null) game.turn = 1;
  return game;
}
function nextId(game, kind) {
  ensureGame(game);
  var cur = num(game.nextIds[kind], 0);
  // 與既有實體 id 不衝突
  var pool = kind === 'religion' ? game.religions : (kind === 'unit' ? game.units : []);
  var taken = {};
  pool.forEach(function (e) { if (e && e.id != null) taken[String(e.id)] = true; });
  do { cur += 1; } while (taken[String(cur)] || taken[kind + '-' + cur]);
  game.nextIds[kind] = cur;
  return cur;
}
function logEvent(game, text, kind) {
  if (!isObj(game)) return;
  if (!Array.isArray(game.log)) game.log = [];
  game.log.push({ turn: game.turn || 1, kind: kind || 'religion', text: text });
  if (game.log.length > 500) game.log.splice(0, game.log.length - 500);
}
function playerById(game, pid) {
  if (!isObj(game) || !Array.isArray(game.players)) return null;
  for (var i = 0; i < game.players.length; i++) {
    if (game.players[i] && String(game.players[i].id) === String(pid)) return game.players[i];
  }
  return null;
}
function cityById(game, cid) {
  if (!isObj(game) || !Array.isArray(game.cities)) return null;
  for (var i = 0; i < game.cities.length; i++) {
    if (game.cities[i] && String(game.cities[i].id) === String(cid)) return game.cities[i];
  }
  return null;
}
function unitById(game, uid) {
  if (!isObj(game) || !Array.isArray(game.units)) return null;
  for (var i = 0; i < game.units.length; i++) {
    if (game.units[i] && String(game.units[i].id) === String(uid)) return game.units[i];
  }
  return null;
}
function citiesOf(game, pid) {
  if (typeof civ.citiesOf === 'function') {
    try {
      var r = civ.citiesOf(game, pid);
      if (Array.isArray(r)) return r;
    } catch (e) { /* 落回內建實作 */ }
  }
  if (!isObj(game) || !Array.isArray(game.cities)) return [];
  return game.cities.filter(function (c) { return c && String(c.owner) === String(pid); });
}
function hexDistance(a, b) {
  if (!a || !b) return Infinity;
  if (typeof civ.hexDistance === 'function') {
    try {
      var d = civ.hexDistance(a, b);
      if (isFinite(d)) return d;
      var d2 = civ.hexDistance(a.q, a.r, b.q, b.r);
      if (isFinite(d2)) return d2;
    } catch (e) { /* 落回軸向座標公式 */ }
  }
  var dq = num(a.q) - num(b.q);
  var dr = num(a.r) - num(b.r);
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}
civ._religionHexDistance = hexDistance;
function ensureCityReligion(city) {
  if (!isObj(city)) return city;
  if (!isObj(city.religionPressure)) city.religionPressure = {};
  if (city.majorityReligion === undefined) city.majorityReligion = null;
  if (city.pop == null) city.pop = 1;
  return city;
}
function ensurePlayerReligion(player) {
  if (!isObj(player)) return player;
  if (player.faith == null) player.faith = 0;
  if (player.religionId === undefined) player.religionId = null;
  if (player.pantheonId === undefined) player.pantheonId = null;
  if (player.greatProphetPoints == null) player.greatProphetPoints = 0;
  return player;
}
function rngOf(game) {
  if (game && typeof game.rng === 'function') return game.rng;
  if (typeof civ.rng === 'function') return civ.rng;
  return Math.random;
}
function pickRandom(game, arr) {
  if (!arr || !arr.length) return null;
  return arr[Math.floor(rngOf(game)() * arr.length) % arr.length];
}
function shuffle(game, arr) {
  var a = arr.slice();
  var rnd = rngOf(game);
  for (var i = a.length - 1; i > 0; i--) {
    var j = Math.floor(rnd() * (i + 1)) % (i + 1);
    var t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

/* ============================================================
 * 三、資料表存取（call-time 讀 civ.*，正規化各種形狀）
 * ============================================================ */

function normalizeDef(raw, fallbackType) {
  if (!isObj(raw)) return null;
  var id = raw.id || raw.key || raw.name;
  if (!id) return null;
  return {
    id: String(id),
    name: raw.name || String(id),
    icon: raw.icon || '🕯',
    desc: raw.desc || raw.description || '',
    type: raw.type || raw.category || fallbackType || null,
    effects: isObj(raw.effects) ? raw.effects : {},
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    building: raw.building || null,
    aiWeight: num(raw.aiWeight, 1)
  };
}
function pantheonDefs() {
  var src = civ.PANTHEONS;
  var list = [];
  if (Array.isArray(src) && src.length) list = src;
  else if (isObj(src) && Object.keys(src).length) {
    list = Object.keys(src).map(function (k) {
      var v = src[k];
      return isObj(v) ? Object.assign({ id: k }, v) : { id: k, name: String(v) };
    });
  }
  if (!list.length) list = FALLBACK_PANTHEONS;
  return list.map(function (d) { return normalizeDef(d, 'pantheon'); }).filter(Boolean);
}
function beliefDefs() {
  var src = civ.BELIEFS;
  var list = [];
  if (Array.isArray(src) && src.length) list = src;
  else if (isObj(src) && Object.keys(src).length) {
    // 可能是 {founder:[...], follower:[...]} 分組，或 id->def 對照表
    var grouped = ['founder', 'follower', 'worship', 'enhancer'].some(function (t) {
      return Array.isArray(src[t]);
    });
    if (grouped) {
      ['founder', 'follower', 'worship', 'enhancer'].forEach(function (t) {
        asArray(src[t]).forEach(function (d) {
          list.push(isObj(d) ? Object.assign({ type: t }, d) : d);
        });
      });
    } else {
      list = Object.keys(src).map(function (k) {
        var v = src[k];
        return isObj(v) ? Object.assign({ id: k }, v) : { id: k, name: String(v) };
      });
    }
  }
  if (!list.length) list = FALLBACK_BELIEFS;
  return list.map(function (d) { return normalizeDef(d, null); }).filter(Boolean);
}
function religionNameDefs() {
  var src = civ.RELIGION_NAMES;
  var list = [];
  if (Array.isArray(src) && src.length) list = src;
  else if (isObj(src) && Object.keys(src).length) {
    list = Object.keys(src).map(function (k) {
      var v = src[k];
      return isObj(v) ? Object.assign({ id: k }, v) : { id: k, name: String(v) };
    });
  }
  if (!list.length) list = FALLBACK_RELIGION_NAMES;
  return list.map(function (d) {
    if (typeof d === 'string') return { id: d, name: d, icon: '🕯' };
    return normalizeDef(d, 'religion');
  }).filter(Boolean);
}
civ.pantheonDefs = pantheonDefs;
civ.beliefDefs = beliefDefs;
civ.religionNameDefs = religionNameDefs;

function pantheonById(id) {
  if (id == null) return null;
  var defs = pantheonDefs();
  for (var i = 0; i < defs.length; i++) if (defs[i].id === String(id)) return defs[i];
  return null;
}
function beliefById(id) {
  if (id == null) return null;
  var defs = beliefDefs();
  for (var i = 0; i < defs.length; i++) if (defs[i].id === String(id)) return defs[i];
  return null;
}
civ.pantheonById = pantheonById;
civ.beliefById = beliefById;

function beliefsOfType(type) {
  return beliefDefs().filter(function (b) { return b.type === type; });
}
civ.beliefsOfType = beliefsOfType;

function takenBeliefIds(game) {
  var taken = {};
  ensureGame(game);
  (game.religions || []).forEach(function (rel) {
    if (!rel || !isObj(rel.beliefs)) return;
    Object.keys(rel.beliefs).forEach(function (slot) {
      if (rel.beliefs[slot]) taken[String(rel.beliefs[slot])] = rel.id;
    });
  });
  return taken;
}
function availableBeliefs(game, type) {
  var taken = takenBeliefIds(game);
  return beliefDefs().filter(function (b) {
    if (type && b.type !== type) return false;
    return !taken[b.id];
  });
}
civ.availableBeliefs = availableBeliefs;
civ.takenBeliefIds = takenBeliefIds;

function takenPantheonIds(game) {
  var taken = {};
  ensureGame(game);
  (game.players || []).forEach(function (p) {
    if (p && p.pantheonId) taken[String(p.pantheonId)] = p.id;
  });
  return taken;
}
function availablePantheons(game) {
  var taken = takenPantheonIds(game);
  return pantheonDefs().filter(function (d) { return !taken[d.id]; });
}
civ.availablePantheons = availablePantheons;

/* ============================================================
 * 四、萬神殿（Pantheon）
 * ============================================================ */

function pantheonThreshold(game) {
  ensureGame(game);
  var founded = (game.players || []).filter(function (p) { return p && p.pantheonId; }).length;
  return PANTHEON_FAITH_THRESHOLD + founded * PANTHEON_THRESHOLD_STEP;
}
civ.pantheonThreshold = pantheonThreshold;

civ.canFoundPantheon = function (game, pid) {
  ensureGame(game);
  var player = playerById(game, pid);
  if (!player) return { ok: false, reason: '找不到玩家' };
  ensurePlayerReligion(player);
  if (player.pantheonId) return { ok: false, reason: '已創立萬神殿', pantheonId: player.pantheonId };
  if (player.religionId) return { ok: false, reason: '已創立宗教，無法再創萬神殿' };
  var threshold = pantheonThreshold(game);
  if (num(player.faith) < threshold) {
    return { ok: false, reason: '信仰不足（需要 ' + threshold + '，目前 ' + Math.floor(num(player.faith)) + '）',
      threshold: threshold, faith: num(player.faith), missing: threshold - num(player.faith) };
  }
  if (!availablePantheons(game).length) return { ok: false, reason: '所有萬神殿已被選走' };
  return { ok: true, threshold: threshold, faith: num(player.faith) };
};

civ.foundPantheon = function (game, pid, pantheonId) {
  ensureGame(game);
  var player = playerById(game, pid);
  if (!player) return { ok: false, reason: '找不到玩家' };
  var check = civ.canFoundPantheon(game, pid);
  if (!check.ok) return check;
  var def = pantheonId ? pantheonById(pantheonId) : civ.choosePantheonAI(game, pid);
  if (!def) return { ok: false, reason: '找不到萬神殿定義' };
  if (takenPantheonIds(game)[def.id]) return { ok: false, reason: '此萬神殿已被其他文明選走' };
  player.pantheonId = def.id;
  player.pantheonTurn = game.turn;
  // 萬神殿不消耗信仰（門檻制），但記錄創立時信仰供 UI 顯示
  logEvent(game, (player.name || ('玩家' + pid)) + ' 創立萬神殿「' + def.name + '」', 'pantheon');
  return { ok: true, pantheon: def, player: player };
};

// 萬神殿效果登記表：回傳 player 目前萬神殿的 effects（複本），供產出計算掛鉤。
// effects 語彙（節錄）：faithPerFarm / faithPerDesertTile / faithPerTundraTile /
// culturePerPasture / productionPerMine / growthPct / borderGrowthPct /
// settlerProductionPct / firstDistrictProductionPct / wonderProductionPct /
// housingHolySiteRiver / amenitiesHolySiteRiver / healingInTerritory /
// faithPerBarbarianCamp / faithOnKillNearHolySite / greatPersonPointsPerDistrict…
civ.pantheonEffects = function (player) {
  if (!isObj(player) || !player.pantheonId) return {};
  var def = pantheonById(player.pantheonId);
  return def ? cloneEffects(def.effects) : {};
};

// 依城市/地格統計估算某萬神殿對該玩家的每回合價值（AI 評分與 UI 預覽共用）
function terrainStats(game, pid) {
  var stats = {
    cities: 0, farms: 0, mines: 0, pastures: 0, camps: 0, quarries: 0,
    plantations: 0, fishingBoats: 0, desertTiles: 0, tundraTiles: 0,
    jungleTiles: 0, appealingTiles: 0, coastalCities: 0, riverHolySites: 0,
    holySites: 0, encampments: 0, campuses: 0, theaterSquares: 0,
    wonders: 0, strategicImprovements: 0, grainFarms: 0, mineLuxuries: 0,
    totalPop: 0
  };
  var cities = citiesOf(game, pid);
  stats.cities = cities.length;
  cities.forEach(function (city) {
    stats.totalPop += num(city.pop, 1);
    if (city.coastal || city.isCoastal) stats.coastalCities += 1;
    var districts = asArray(city.districts);
    districts.forEach(function (d) {
      var type = isObj(d) ? (d.type || d.id) : d;
      if (type === 'holy-site' || type === 'holy_site') {
        stats.holySites += 1;
        if (isObj(d) && (d.river || d.adjacentRiver)) stats.riverHolySites += 1;
      }
      if (type === 'encampment') stats.encampments += 1;
      if (type === 'campus') stats.campuses += 1;
      if (type === 'theater-square' || type === 'theater') stats.theaterSquares += 1;
    });
    asArray(city.buildings).forEach(function (b) {
      var bid = isObj(b) ? (b.id || b.type) : b;
      if (bid && /wonder/.test(String(bid))) stats.wonders += 1;
    });
    // 地格明細：city.tiles / city.workedTiles / game.map 皆容忍
    var tiles = asArray(city.tiles).concat(asArray(city.workedTiles));
    tiles.forEach(function (t) { tallyTile(stats, t); });
    // 城市層級計數欄位（其他模組可能直接給）
    ['farms', 'mines', 'pastures', 'camps', 'quarries', 'plantations', 'fishingBoats']
      .forEach(function (k) { if (city[k] != null) stats[k] += num(city[k]); });
  });
  // 全地圖掃描（若 game.tiles / game.map 存在且標記 owner）
  var mapTiles = asArray(game && game.tiles).concat(asArray(game && game.map && game.map.tiles));
  mapTiles.forEach(function (t) {
    if (t && String(t.owner) === String(pid)) tallyTile(stats, t);
  });
  return stats;
}
function tallyTile(stats, t) {
  if (!isObj(t)) return;
  var terrain = String(t.terrain || t.type || '').toLowerCase();
  var improvement = String(t.improvement || '').toLowerCase();
  var resource = String(t.resource || '').toLowerCase();
  if (terrain.indexOf('desert') >= 0) stats.desertTiles += 1;
  if (terrain.indexOf('tundra') >= 0 || terrain.indexOf('snow') >= 0) stats.tundraTiles += 1;
  if (terrain.indexOf('jungle') >= 0 || terrain.indexOf('rainforest') >= 0) stats.jungleTiles += 1;
  if (num(t.appeal, 0) >= 2) stats.appealingTiles += 1;
  if (improvement === 'farm') {
    stats.farms += 1;
    if (['wheat', 'rice', 'maize', 'corn'].indexOf(resource) >= 0) stats.grainFarms += 1;
  }
  if (improvement === 'mine') {
    stats.mines += 1;
    if (t.luxury || t.isLuxury) stats.mineLuxuries += 1;
  }
  if (improvement === 'pasture') stats.pastures += 1;
  if (improvement === 'camp') stats.camps += 1;
  if (improvement === 'quarry') stats.quarries += 1;
  if (improvement === 'plantation') stats.plantations += 1;
  if (improvement === 'fishing-boats' || improvement === 'fishing_boat') stats.fishingBoats += 1;
  if (t.strategic && improvement) stats.strategicImprovements += 1;
}
civ._religionTerrainStats = terrainStats;

var EFFECT_STAT_MAP = {
  faithPerFarm: ['farms', 1.2], faithPerDesertTile: ['desertTiles', 1.2],
  faithPerTundraTile: ['tundraTiles', 1.2], faithPerQuarry: ['quarries', 1.2],
  faithPerAppealingTile: ['appealingTiles', 1.2], faithPerPlantation: ['plantations', 1.2],
  faithPerGrainFarm: ['grainFarms', 1.2], faithPerMineLuxury: ['mineLuxuries', 1.2],
  faithPerStrategic: ['strategicImprovements', 1.2], faithPerCoastalCity: ['coastalCities', 1.2],
  faithPerEncampment: ['encampments', 1.2],
  culturePerPasture: ['pastures', 1.5], culturePerJungleTile: ['jungleTiles', 1.5],
  culturePerPlantation: ['plantations', 1.5],
  productionPerMine: ['mines', 1.4], productionPerFishingBoat: ['fishingBoats', 1.4],
  productionPerCamp: ['camps', 1.4], productionPerStrategic: ['strategicImprovements', 1.4],
  foodPerCamp: ['camps', 1.1], foodPerGrainFarm: ['grainFarms', 1.1],
  housingHolySiteRiver: ['riverHolySites', 2.0], amenitiesHolySiteRiver: ['riverHolySites', 1.6]
};

function scorePantheon(game, pid, def, stats) {
  var score = 0;
  var fx = def.effects || {};
  Object.keys(fx).forEach(function (k) {
    var v = num(fx[k]);
    if (EFFECT_STAT_MAP[k]) {
      var entry = EFFECT_STAT_MAP[k];
      score += v * Math.max(0, num(stats[entry[0]])) * entry[1];
    } else if (k === 'growthPct') score += v * 0.35 * Math.max(1, stats.cities);
    else if (k === 'settlerProductionPct') score += v * 0.12;
    else if (k === 'borderGrowthPct') score += v * 0.15 * Math.max(1, stats.cities);
    else if (k === 'firstDistrictProductionPct') score += v * 0.1;
    else if (k === 'wonderProductionPct') score += v * 0.1;
    else if (k === 'greatPersonPointsPerDistrict') {
      score += v * (stats.holySites + stats.campuses + stats.theaterSquares + 1) * 1.3;
    } else if (k === 'faithPerBarbarianCamp') score += v * 0.04;
    else if (k === 'faithOnKillNearHolySite') score += 2 + stats.holySites;
    else if (k === 'healingInTerritory') score += v * 0.08;
    else score += v * 0.5;
  });
  // 玩家個性偏好（leader traits / agenda）加權
  var player = playerById(game, pid);
  var prefs = []
    .concat(asArray(player && player.traits))
    .concat(asArray(player && player.agenda))
    .concat(player && player.personality ? [player.personality] : []);
  (def.tags || []).forEach(function (tag) {
    prefs.forEach(function (p) {
      if (String(p).toLowerCase().indexOf(String(tag).toLowerCase()) >= 0) score += 3;
    });
  });
  // 尚無城市資料時給信仰型萬神殿保底分，避免 AI 永遠選同一項
  if (!stats.cities && (def.tags || []).indexOf('faith') >= 0) score += 1;
  score *= num(def.aiWeight, 1);
  return round2(score);
}
civ.scorePantheon = function (game, pid, pantheonId) {
  var def = pantheonById(pantheonId);
  if (!def) return 0;
  return scorePantheon(game, pid, def, terrainStats(game, pid));
};

civ.choosePantheonAI = function (game, pid) {
  ensureGame(game);
  var options = availablePantheons(game);
  if (!options.length) return null;
  var stats = terrainStats(game, pid);
  var scored = options.map(function (def) {
    return { def: def, score: scorePantheon(game, pid, def, stats) };
  });
  scored.sort(function (a, b) { return b.score - a.score; });
  // 前三名中以分數加權隨機，保留 AI 多樣性；分數全為 0 時均勻隨機
  var top = scored.slice(0, 3);
  var total = top.reduce(function (s, x) { return s + Math.max(0, x.score); }, 0);
  if (total <= 0) return pickRandom(game, options);
  var roll = rngOf(game)() * total;
  for (var i = 0; i < top.length; i++) {
    roll -= Math.max(0, top[i].score);
    if (roll <= 0) return top[i].def;
  }
  return top[0].def;
};

civ.pantheonRanking = function (game, pid) {
  var stats = terrainStats(game, pid);
  return availablePantheons(game).map(function (def) {
    return { pantheon: def, score: scorePantheon(game, pid, def, stats) };
  }).sort(function (a, b) { return b.score - a.score; });
};

// 萬神殿每回合產出（供 civ-economy / 城市產出掛鉤）：回傳彙總 yields
civ.pantheonYields = function (game, pid) {
  var player = playerById(game, pid);
  var fx = civ.pantheonEffects(player);
  var stats = terrainStats(game, pid);
  var y = { faith: 0, culture: 0, production: 0, food: 0, gold: 0, science: 0, housing: 0, amenities: 0 };
  var direct = {
    faithPerFarm: ['faith', 'farms'], faithPerDesertTile: ['faith', 'desertTiles'],
    faithPerTundraTile: ['faith', 'tundraTiles'], faithPerQuarry: ['faith', 'quarries'],
    faithPerAppealingTile: ['faith', 'appealingTiles'], faithPerPlantation: ['faith', 'plantations'],
    faithPerGrainFarm: ['faith', 'grainFarms'], faithPerMineLuxury: ['faith', 'mineLuxuries'],
    faithPerStrategic: ['faith', 'strategicImprovements'], faithPerCoastalCity: ['faith', 'coastalCities'],
    faithPerEncampment: ['faith', 'encampments'],
    culturePerPasture: ['culture', 'pastures'], culturePerJungleTile: ['culture', 'jungleTiles'],
    culturePerPlantation: ['culture', 'plantations'],
    productionPerMine: ['production', 'mines'], productionPerFishingBoat: ['production', 'fishingBoats'],
    productionPerCamp: ['production', 'camps'], productionPerStrategic: ['production', 'strategicImprovements'],
    foodPerCamp: ['food', 'camps'], foodPerGrainFarm: ['food', 'grainFarms'],
    housingHolySiteRiver: ['housing', 'riverHolySites'],
    amenitiesHolySiteRiver: ['amenities', 'riverHolySites']
  };
  Object.keys(direct).forEach(function (k) {
    if (fx[k]) y[direct[k][0]] += num(fx[k]) * num(stats[direct[k][1]]);
  });
  Object.keys(y).forEach(function (k) { y[k] = round2(y[k]); });
  y.growthPct = num(fx.growthPct);
  y.borderGrowthPct = num(fx.borderGrowthPct);
  return y;
};

// 事件型萬神殿效果：清除蠻族營地 / 聖地旁擊殺
civ.pantheonEventFaith = function (game, pid, event) {
  var player = playerById(game, pid);
  if (!player || !event) return 0;
  var fx = civ.pantheonEffects(player);
  var gained = 0;
  if (event.type === 'barbarian-camp-cleared' && fx.faithPerBarbarianCamp) {
    gained = num(fx.faithPerBarbarianCamp);
  }
  if (event.type === 'kill-near-holy-site' && fx.faithOnKillNearHolySite) {
    gained = num(event.unitStrength, 0) * num(fx.faithOnKillNearHolySite);
  }
  if (gained > 0) {
    ensurePlayerReligion(player);
    player.faith = num(player.faith) + gained;
    logEvent(game, (player.name || ('玩家' + pid)) + ' 萬神殿效果獲得 ' + gained + ' 信仰', 'pantheon');
  }
  return gained;
};

/* ============================================================
 * 五、創立宗教（大先知、聖地、信條唯一性、宗教上限）
 * ============================================================ */

var MAP_SIZE_RELIGIONS = {
  duel: 2, tiny: 3, small: 4, standard: 5, large: 6, huge: 7,
  '決鬥': 2, '微型': 3, '小型': 4, '標準': 5, '大型': 6, '巨大': 7
};

civ.maxReligions = function (game) {
  ensureGame(game);
  if (game.maxReligions != null) return Math.max(1, Math.floor(num(game.maxReligions, 5)));
  var size = game.mapSize || (game.map && game.map.size) || (game.settings && game.settings.mapSize);
  if (size && MAP_SIZE_RELIGIONS[String(size).toLowerCase()] != null) {
    return MAP_SIZE_RELIGIONS[String(size).toLowerCase()];
  }
  if (size && MAP_SIZE_RELIGIONS[size] != null) return MAP_SIZE_RELIGIONS[size];
  var width = num(game.mapWidth || (game.map && game.map.width), 0);
  if (width > 0) {
    if (width <= 44) return 2;
    if (width <= 60) return 3;
    if (width <= 74) return 4;
    if (width <= 84) return 5;
    if (width <= 96) return 6;
    return 7;
  }
  var civCount = (game.players || []).filter(function (p) {
    return p && !p.isCityState && !p.isBarbarian;
  }).length;
  if (civCount > 0) return clamp(Math.ceil(civCount / 2) + 1, 2, 7);
  return 5;
};

function hasHolySite(city) {
  if (!isObj(city)) return false;
  if (city.holySite || city.hasHolySite) return true;
  var found = false;
  asArray(city.districts).forEach(function (d) {
    var type = isObj(d) ? (d.type || d.id) : d;
    if (type === 'holy-site' || type === 'holy_site' || type === 'holysite') {
      if (!isObj(d) || d.built !== false && d.completed !== false) found = true;
    }
  });
  asArray(city.buildings).forEach(function (b) {
    var bid = isObj(b) ? (b.id || b.type) : b;
    if (bid === 'shrine' || bid === 'temple') found = true;
  });
  return found;
}
civ.cityHasHolySite = hasHolySite;

function holySiteBuildings(city) {
  var list = [];
  asArray(city && city.buildings).forEach(function (b) {
    var bid = isObj(b) ? (b.id || b.type) : b;
    if (['shrine', 'temple', 'cathedral', 'mosque', 'pagoda', 'synagogue',
      'stupa', 'wat', 'meeting-house', 'gurdwara', 'dar-e-mehr'].indexOf(bid) >= 0) {
      list.push(bid);
    }
  });
  return list;
}
civ.holySiteBuildings = holySiteBuildings;

function bestHolyCity(game, pid) {
  var cities = citiesOf(game, pid);
  if (!cities.length) return null;
  var scored = cities.map(function (city) {
    var score = num(city.pop, 1) * 2;
    if (hasHolySite(city)) score += 50;
    score += holySiteBuildings(city).length * 10;
    if (city.isCapital || city.capital) score += 15;
    return { city: city, score: score };
  });
  scored.sort(function (a, b) { return b.score - a.score; });
  return scored[0].city;
}

civ.religionById = function (game, relId) {
  if (!isObj(game) || relId == null) return null;
  ensureGame(game);
  for (var i = 0; i < game.religions.length; i++) {
    if (game.religions[i] && String(game.religions[i].id) === String(relId)) return game.religions[i];
  }
  return null;
};

civ.playerReligion = function (game, pid) {
  var player = playerById(game, pid);
  if (player && player.religionId != null) {
    var rel = civ.religionById(game, player.religionId);
    if (rel) return rel;
  }
  ensureGame(game);
  for (var i = 0; i < game.religions.length; i++) {
    if (game.religions[i] && String(game.religions[i].founderPid) === String(pid)) {
      return game.religions[i];
    }
  }
  return null;
};

function prophetUnitOf(game, pid) {
  ensureGame(game);
  for (var i = 0; i < game.units.length; i++) {
    var u = game.units[i];
    if (u && String(u.owner) === String(pid) &&
        (u.type === 'great-prophet' || u.type === 'prophet')) return u;
  }
  return null;
}

civ.canFoundReligion = function (game, pid, opts) {
  ensureGame(game);
  opts = opts || {};
  var player = playerById(game, pid);
  if (!player) return { ok: false, reason: '找不到玩家' };
  ensurePlayerReligion(player);
  if (civ.playerReligion(game, pid)) return { ok: false, reason: '已創立宗教' };
  var max = civ.maxReligions(game);
  if (game.religions.length >= max) {
    return { ok: false, reason: '宗教數量已達上限（' + max + '）', maxReligions: max };
  }
  var cities = citiesOf(game, pid);
  if (!cities.length) return { ok: false, reason: '尚無城市' };
  var holyCity = opts.holyCityId != null ? cityById(game, opts.holyCityId) : bestHolyCity(game, pid);
  if (!holyCity || String(holyCity.owner) !== String(pid)) {
    return { ok: false, reason: '聖城必須是自己的城市' };
  }
  var withHolySite = cities.some(hasHolySite);
  if (!withHolySite && !opts.allowWithoutHolySite) {
    return { ok: false, reason: '需要先建造聖地區域', needsHolySite: true };
  }
  var prophet = prophetUnitOf(game, pid);
  var points = num(player.greatProphetPoints);
  var faith = num(player.faith);
  var viaPoints = points >= PROPHET_POINTS_REQUIRED;
  var viaFaith = faith >= PROPHET_FAITH_COST;
  if (!prophet && !viaPoints && !viaFaith && !opts.free) {
    return {
      ok: false, reason: '需要大先知（點數 ' + Math.floor(points) + '/' + PROPHET_POINTS_REQUIRED +
        '，或信仰 ' + Math.floor(faith) + '/' + PROPHET_FAITH_COST + '）',
      prophetPoints: points, prophetPointsRequired: PROPHET_POINTS_REQUIRED,
      faithCost: PROPHET_FAITH_COST
    };
  }
  return {
    ok: true, holyCity: holyCity, maxReligions: max,
    via: prophet ? 'prophet-unit' : (viaPoints ? 'prophet-points' : (viaFaith ? 'faith' : 'free')),
    faithCost: (!prophet && !viaPoints && viaFaith) ? PROPHET_FAITH_COST : 0
  };
};

function validateBeliefChoice(game, slot, beliefId, allowMissing) {
  if (beliefId == null) {
    return allowMissing ? { ok: true, belief: null } : { ok: false, reason: '缺少' + slot + '信條' };
  }
  var def = beliefById(beliefId);
  if (!def) return { ok: false, reason: '找不到信條：' + beliefId };
  if (def.type && def.type !== slot) {
    return { ok: false, reason: '信條「' + def.name + '」屬於 ' + def.type + '，不能放在 ' + slot + ' 槽位' };
  }
  var taken = takenBeliefIds(game);
  if (taken[def.id]) return { ok: false, reason: '信條「' + def.name + '」已被其他宗教選走' };
  return { ok: true, belief: def };
}

civ.foundReligion = function (game, pid, opts) {
  ensureGame(game);
  opts = opts || {};
  var player = playerById(game, pid);
  if (!player) return { ok: false, reason: '找不到玩家' };
  ensurePlayerReligion(player);
  var check = civ.canFoundReligion(game, pid, opts);
  if (!check.ok) return check;
  var beliefsIn = isObj(opts.beliefs) ? opts.beliefs : {};
  // 未指定信條時由 AI 評分代選（founder + follower 為創教必備）
  var founderId = beliefsIn.founder || (civ.chooseBeliefAI(game, pid, 'founder') || {}).id;
  var followerId = beliefsIn.follower || (civ.chooseBeliefAI(game, pid, 'follower') || {}).id;
  var worshipId = beliefsIn.worship || null;
  var enhancerId = beliefsIn.enhancer || null;
  var slots = [
    ['founder', founderId, false], ['follower', followerId, false],
    ['worship', worshipId, true], ['enhancer', enhancerId, true]
  ];
  var chosen = {};
  for (var i = 0; i < slots.length; i++) {
    var v = validateBeliefChoice(game, slots[i][0], slots[i][1], slots[i][2]);
    if (!v.ok) return v;
    chosen[slots[i][0]] = v.belief ? v.belief.id : null;
  }
  // 名稱：指定 > 未用過的預設名 > 編號
  var usedNames = {};
  game.religions.forEach(function (r) { if (r) usedNames[r.name] = true; });
  var nameDef = null;
  if (opts.nameId) {
    religionNameDefs().forEach(function (d) { if (d.id === String(opts.nameId)) nameDef = d; });
  }
  if (!nameDef && !opts.name) {
    var free = religionNameDefs().filter(function (d) { return !usedNames[d.name]; });
    nameDef = free.length ? free[0] : null;
  }
  var name = opts.name || (nameDef && nameDef.name) || ('宗教' + (game.religions.length + 1));
  if (usedNames[name] && !opts.allowDuplicateName) {
    return { ok: false, reason: '宗教名稱「' + name + '」已被使用' };
  }
  var holyCity = check.holyCity;
  ensureCityReligion(holyCity);
  var relId = nextId(game, 'religion');
  var religion = {
    id: relId,
    name: name,
    icon: opts.icon || (nameDef && nameDef.icon) || '🕯',
    founderPid: pid,
    foundedTurn: game.turn,
    beliefs: chosen,
    holyCityId: holyCity.id,
    color: opts.color || RELIGION_COLORS[(relId - 1) % RELIGION_COLORS.length],
    pantheonId: player.pantheonId || null
  };
  game.religions.push(religion);
  player.religionId = relId;
  // 消耗大先知來源
  if (check.via === 'prophet-unit') {
    var prophet = prophetUnitOf(game, pid);
    if (prophet) game.units = game.units.filter(function (u) { return u !== prophet; });
  } else if (check.via === 'prophet-points') {
    player.greatProphetPoints = Math.max(0, num(player.greatProphetPoints) - PROPHET_POINTS_REQUIRED);
  } else if (check.via === 'faith') {
    player.faith = Math.max(0, num(player.faith) - PROPHET_FAITH_COST);
  }
  // 聖城立即皈依：強力壓力注入，清除多數異教壓力
  applyPressure(game, holyCity, relId, 1000);
  Object.keys(holyCity.religionPressure).forEach(function (k) {
    if (String(k) !== String(relId)) holyCity.religionPressure[k] *= 0.1;
  });
  recalcMajority(game, holyCity);
  // 創始人其他城市獲得初始壓力
  citiesOf(game, pid).forEach(function (city) {
    if (city !== holyCity) applyPressure(game, city, relId, 120);
  });
  logEvent(game, (player.name || ('玩家' + pid)) + ' 在' + (holyCity.name || '聖城') +
    '創立宗教「' + name + '」', 'religion-founded');
  return { ok: true, religion: religion, holyCity: holyCity };
};

// 使徒宣教：為既有宗教補上 worship / enhancer（或空缺槽位）信條
civ.addBelief = function (game, pid, beliefId, opts) {
  ensureGame(game);
  opts = opts || {};
  var religion = opts.religionId != null
    ? civ.religionById(game, opts.religionId)
    : civ.playerReligion(game, pid);
  if (!religion) return { ok: false, reason: '尚未創立宗教' };
  if (String(religion.founderPid) !== String(pid) && !opts.allowForeign) {
    return { ok: false, reason: '只有創始者能為宗教新增信條' };
  }
  var def = beliefById(beliefId) ||
    civ.chooseBeliefAI(game, pid, opts.slot || (religion.beliefs.worship ? 'enhancer' : 'worship'));
  if (!def) return { ok: false, reason: '找不到可用信條' };
  var slot = opts.slot || def.type;
  if (!slot || ['founder', 'follower', 'worship', 'enhancer'].indexOf(slot) < 0) {
    return { ok: false, reason: '信條槽位不正確' };
  }
  if (religion.beliefs[slot]) {
    return { ok: false, reason: slot + ' 槽位已有信條「' +
      ((beliefById(religion.beliefs[slot]) || {}).name || religion.beliefs[slot]) + '」' };
  }
  var v = validateBeliefChoice(game, slot, def.id, false);
  if (!v.ok) return v;
  // 使徒消耗：opts.unit 指定使徒時消耗其一次傳播/宣教次數
  if (opts.unit) {
    var unit = typeof opts.unit === 'object' ? opts.unit : unitById(game, opts.unit);
    if (!unit || unit.type !== 'apostle') return { ok: false, reason: '需要使徒來宣教新信條' };
    if (num(unit.spreadCharges, 0) <= 0) return { ok: false, reason: '使徒已無宣教次數' };
    unit.spreadCharges -= 1;
    if (unit.spreadCharges <= 0) removeUnit(game, unit);
  }
  religion.beliefs[slot] = def.id;
  logEvent(game, '宗教「' + religion.name + '」新增信條「' + def.name + '」', 'religion-belief');
  return { ok: true, religion: religion, belief: def, slot: slot };
};
civ.evangelize = civ.addBelief;

function removeUnit(game, unit) {
  ensureGame(game);
  game.units = game.units.filter(function (u) { return u !== unit && String(u.id) !== String(unit.id); });
}
civ._removeReligiousUnit = removeUnit;

civ.religionBeliefs = function (game, relId) {
  var religion = typeof relId === 'object' ? relId : civ.religionById(game, relId);
  if (!religion || !isObj(religion.beliefs)) return [];
  return Object.keys(religion.beliefs).map(function (slot) {
    var def = beliefById(religion.beliefs[slot]);
    return def ? Object.assign({ slot: slot }, def) : null;
  }).filter(Boolean);
};

civ.isReligionComplete = function (game, relId) {
  var religion = typeof relId === 'object' ? relId : civ.religionById(game, relId);
  if (!religion) return false;
  var b = religion.beliefs || {};
  return !!(b.founder && b.follower && b.worship && b.enhancer);
};

/* ============================================================
 * 六、壓力與傳播（被動壓力、貿易路線、多數信仰、信徒數）
 * ============================================================ */

function applyPressure(game, city, relId, amount) {
  ensureCityReligion(city);
  var key = String(relId);
  city.religionPressure[key] = round2(Math.max(0, num(city.religionPressure[key]) + num(amount)));
  return city.religionPressure[key];
}
civ.applyReligionPressure = function (game, city, relId, amount) {
  var v = applyPressure(game, city, relId, amount);
  recalcMajority(game, city);
  return v;
};

function totalPressure(city) {
  ensureCityReligion(city);
  return Object.keys(city.religionPressure).reduce(function (s, k) {
    return s + Math.max(0, num(city.religionPressure[k]));
  }, 0);
}
// 無信仰基準壓力：人口越多越難皈依，避免微量壓力就 100% 翻轉
function baselinePressure(city) {
  return Math.max(1, num(city && city.pop, 1)) * 10;
}
civ._baselinePressure = baselinePressure;

// 信徒分布：followers = pop * 壓力佔比（最大餘數法取整，總和不超過 pop）
civ.cityFollowers = function (city) {
  ensureCityReligion(city);
  var pop = Math.max(0, Math.floor(num(city.pop, 1)));
  var total = totalPressure(city);
  var effectiveTotal = total + baselinePressure(city);
  var result = { pop: pop, totalPressure: round2(total), byReligion: {}, atheist: pop, majority: null };
  if (total <= 0 || pop === 0) return result;
  var entries = Object.keys(city.religionPressure).map(function (k) {
    var share = Math.max(0, num(city.religionPressure[k])) / effectiveTotal;
    return { relId: isNaN(Number(k)) ? k : Number(k), key: k, share: share, exact: pop * share };
  }).filter(function (e) { return e.share > 0; });
  entries.sort(function (a, b) { return b.exact - a.exact; });
  var assigned = 0;
  entries.forEach(function (e) {
    e.followers = Math.floor(e.exact);
    e.remainder = e.exact - e.followers;
    assigned += e.followers;
  });
  var leftover = pop - assigned;
  var byRemainder = entries.slice().sort(function (a, b) { return b.remainder - a.remainder; });
  for (var i = 0; i < byRemainder.length && leftover > 0; i++) {
    // 只有壓力佔比夠高才補一位，避免 1% 壓力也分到信徒
    if (byRemainder[i].exact >= 0.5) { byRemainder[i].followers += 1; leftover -= 1; }
  }
  entries.forEach(function (e) {
    result.byReligion[e.key] = {
      religionId: e.relId, followers: e.followers,
      share: round2(e.share), pressure: round2(num(city.religionPressure[e.key]))
    };
  });
  result.atheist = Math.max(0, pop - entries.reduce(function (s, e) { return s + e.followers; }, 0));
  result.majority = civ.cityMajorityReligion(city);
  return result;
};

civ.cityMajorityReligion = function (city) {
  ensureCityReligion(city);
  var total = totalPressure(city);
  if (total <= 0) return null;
  var bestKey = null;
  var best = 0;
  Object.keys(city.religionPressure).forEach(function (k) {
    var v = Math.max(0, num(city.religionPressure[k]));
    if (v > best) { best = v; bestKey = k; }
  });
  // 需超過「含無信仰基準」的半數，等同信徒過半人口
  if (bestKey == null || best / (total + baselinePressure(city)) <= MAJORITY_SHARE) return null;
  return isNaN(Number(bestKey)) ? bestKey : Number(bestKey);
};

function recalcMajority(game, city) {
  ensureCityReligion(city);
  var before = city.majorityReligion;
  var after = civ.cityMajorityReligion(city);
  city.majorityReligion = after;
  if (game && String(before) !== String(after) && after != null) {
    var rel = civ.religionById(game, after);
    logEvent(game, (city.name || ('城市' + city.id)) + ' 改信「' +
      (rel ? rel.name : after) + '」', 'religion-convert');
    city.convertedTurn = game.turn;
  }
  return after;
}
civ.recalcCityMajority = recalcMajority;

// 城市壓力來源倍率：聖地建築、崇拜建築、總督/政策掛鉤
function cityPressureMultiplier(game, city, relId) {
  var mult = 1;
  var buildings = holySiteBuildings(city);
  if (buildings.indexOf('shrine') >= 0) mult += 0.25;
  if (buildings.indexOf('temple') >= 0) mult += 0.5;
  var religion = civ.religionById(game, relId);
  if (religion && religion.beliefs && religion.beliefs.worship) {
    var worship = beliefById(religion.beliefs.worship);
    var worshipBuilding = worship && worship.effects && worship.effects.worshipBuilding;
    if (worshipBuilding && buildings.indexOf(worshipBuilding) >= 0) mult += 0.5;
  }
  if (religion && String(religion.holyCityId) === String(city.id)) mult *= PRESSURE_HOLY_MULT;
  // 外部掛鉤：政策/總督模組可提供 civ.pressureMultiplierHook
  if (typeof civ.pressureMultiplierHook === 'function') {
    try {
      var hookMult = civ.pressureMultiplierHook(game, city, relId);
      if (isFinite(hookMult) && hookMult > 0) mult *= hookMult;
    } catch (e) { /* 掛鉤失敗不影響主流程 */ }
  }
  return mult;
}
civ.cityPressureMultiplier = cityPressureMultiplier;

function religionPressureRadius(game, relId) {
  var religion = civ.religionById(game, relId);
  var radius = PRESSURE_RADIUS;
  if (religion && religion.beliefs && religion.beliefs.enhancer) {
    var enh = beliefById(religion.beliefs.enhancer);
    if (enh) radius += num(enh.effects.pressureRadiusBonus);
  }
  return radius;
}
function religionPressureStrengthPct(game, relId) {
  var religion = civ.religionById(game, relId);
  var pct = 0;
  if (religion && religion.beliefs) {
    Object.keys(religion.beliefs).forEach(function (slot) {
      var def = beliefById(religion.beliefs[slot]);
      if (def) pct += num(def.effects.pressureStrengthPct);
    });
  }
  return pct;
}

// 貿易路線壓力：讀 game.tradeRoutes（{fromCityId,toCityId,owner} 形狀容忍）
function tradeRoutePressure(game, deltas) {
  var routes = asArray(game.tradeRoutes).concat(asArray(game.routes));
  routes.forEach(function (route) {
    if (!isObj(route)) return;
    var from = cityById(game, route.fromCityId != null ? route.fromCityId : route.from);
    var to = cityById(game, route.toCityId != null ? route.toCityId : route.to);
    if (!from || !to || from === to) return;
    [[from, to], [to, from]].forEach(function (pair) {
      var src = pair[0];
      var dst = pair[1];
      var relId = civ.cityMajorityReligion(src);
      if (relId == null) return;
      var amount = TRADE_PRESSURE * cityPressureMultiplier(game, src, relId);
      var key = String(dst.id) + '|' + String(relId);
      deltas[key] = (deltas[key] || 0) + amount;
    });
  });
  // 外部掛鉤：貿易模組可直接回傳 [{cityId, religionId, amount}]
  if (typeof civ.tradePressureHook === 'function') {
    try {
      asArray(civ.tradePressureHook(game)).forEach(function (entry) {
        if (!entry || entry.cityId == null || entry.religionId == null) return;
        var key = String(entry.cityId) + '|' + String(entry.religionId);
        deltas[key] = (deltas[key] || 0) + num(entry.amount, TRADE_PRESSURE);
      });
    } catch (e) { /* 忽略掛鉤錯誤 */ }
  }
}

civ.religionTurn = function (game) {
  ensureGame(game);
  var report = { turn: game.turn, conversions: [], pressureApplied: 0, citiesUpdated: 0 };
  if (!game.religions.length) {
    // 無宗教時仍衰減殘留壓力
    game.cities.forEach(function (city) { decayCityPressure(city, {}); recalcMajority(game, city); });
    return report;
  }
  // 1) 收集被動壓力增量（先收集後套用，避免同回合連鎖放大）
  var deltas = {}; // "cityId|relId" -> amount
  var sources = game.cities.filter(function (city) {
    return city && civ.cityMajorityReligion(city) != null;
  });
  sources.forEach(function (src) {
    var relId = civ.cityMajorityReligion(src);
    var radius = religionPressureRadius(game, relId);
    var strengthPct = religionPressureStrengthPct(game, relId);
    var base = PRESSURE_BASE * cityPressureMultiplier(game, src, relId) *
      (1 + strengthPct / 100);
    game.cities.forEach(function (dst) {
      if (!dst || dst === src) return;
      var dist = hexDistance(src, dst);
      if (!isFinite(dist) || dist > radius || dist === 0) return;
      // 距離衰減：線性至半徑邊緣的 20%
      var falloff = 1 - 0.8 * (dist / radius);
      var amount = base * falloff;
      // 目標城市已有同教多數時壓力減半（維持而非無限累積）
      if (String(civ.cityMajorityReligion(dst)) === String(relId)) amount *= 0.5;
      var key = String(dst.id) + '|' + String(relId);
      deltas[key] = (deltas[key] || 0) + amount;
    });
    // 來源城市自身維持壓力（抵抗外來傳播）
    var selfKey = String(src.id) + '|' + String(relId);
    deltas[selfKey] = (deltas[selfKey] || 0) + base * 0.6;
  });
  // 2) 貿易路線壓力
  tradeRoutePressure(game, deltas);
  // 3) 套用增量 + 衰減無來源壓力 + 重算多數
  var touched = {};
  Object.keys(deltas).forEach(function (key) {
    var parts = key.split('|');
    var city = cityById(game, parts[0]);
    if (!city) return;
    applyPressure(game, city, parts[1], deltas[key]);
    report.pressureApplied = round2(report.pressureApplied + deltas[key]);
    touched[String(city.id)] = true;
  });
  game.cities.forEach(function (city) {
    if (!city) return;
    var before = city.majorityReligion;
    decayCityPressure(city, deltas);
    var after = recalcMajority(game, city);
    report.citiesUpdated += 1;
    if (String(before) !== String(after) && after != null) {
      report.conversions.push({ cityId: city.id, from: before, to: after });
    }
  });
  // 4) 大先知點數累積（聖地建築）
  game.players.forEach(function (player) {
    if (!player || civ.playerReligion(game, player.id)) return;
    ensurePlayerReligion(player);
    var points = 0;
    citiesOf(game, player.id).forEach(function (city) {
      if (hasHolySite(city)) points += 1;
      holySiteBuildings(city).forEach(function (b) {
        if (b === 'shrine') points += 1;
        if (b === 'temple') points += 2;
      });
    });
    player.greatProphetPoints = num(player.greatProphetPoints) + points;
  });
  // 5) 信仰收入（信條 + 萬神殿）入帳；外部經濟模組若已結算可設 game.religionFaithSettled 跳過
  if (!game.religionFaithSettled) {
    game.players.forEach(function (player) {
      if (!player) return;
      ensurePlayerReligion(player);
      var income = civ.faithIncome(game, player.id);
      player.faith = round2(num(player.faith) + income);
      player.faithPerTurn = income;
    });
  }
  return report;
};

function decayCityPressure(city, deltas) {
  ensureCityReligion(city);
  Object.keys(city.religionPressure).forEach(function (relId) {
    var key = String(city.id) + '|' + relId;
    var hasSource = deltas && deltas[key] > 0;
    var v = num(city.religionPressure[relId]);
    if (!hasSource) v *= (1 - PRESSURE_DECAY);
    // 上限避免單一宗教壓力無限膨脹到無法翻轉
    v = Math.min(v, 2000);
    if (v < PRESSURE_FLOOR) delete city.religionPressure[relId];
    else city.religionPressure[relId] = round2(v);
  });
}

// 傳教士/使徒主動傳播
civ.spreadReligion = function (game, unit, city) {
  ensureGame(game);
  unit = isObj(unit) ? unit : unitById(game, unit);
  city = isObj(city) ? city : cityById(game, city);
  if (!unit) return { ok: false, reason: '找不到單位' };
  if (!city) return { ok: false, reason: '找不到城市' };
  var def = RELIGIOUS_UNITS[unit.type];
  if (!def || (unit.type !== 'missionary' && unit.type !== 'apostle')) {
    return { ok: false, reason: '此單位無法傳播宗教' };
  }
  var relId = unit.religionId != null ? unit.religionId
    : (civ.playerReligion(game, unit.owner) || {}).id;
  if (relId == null) return { ok: false, reason: '單位未隸屬任何宗教' };
  var religion = civ.religionById(game, relId);
  if (!religion) return { ok: false, reason: '找不到宗教' };
  if (num(unit.spreadCharges, def.spreadCharges) <= 0) {
    return { ok: false, reason: '傳播次數已用盡' };
  }
  var promotions = asArray(unit.promotions);
  var range = 1 + promotions.reduce(function (s, p) {
    var pd = APOSTLE_PROMOTIONS[p];
    return s + (pd ? num(pd.spreadRange) : 0);
  }, 0);
  var dist = hexDistance(unit, city);
  if (isFinite(dist) && dist > range && unit.q != null && city.q != null) {
    return { ok: false, reason: '距離太遠（需在城市 ' + range + ' 格內）', distance: dist };
  }
  ensureCityReligion(city);
  var burst = unit.type === 'apostle' ? APOSTLE_BURST : SPREAD_BURST;
  // 信條強化：傳播強度 %
  var fx = civ.beliefEffects(game, playerById(game, religion.founderPid) || { id: religion.founderPid });
  burst *= 1 + num(fx.spreadStrengthPct) / 100;
  var isForeign = String(city.owner) !== String(unit.owner);
  promotions.forEach(function (p) {
    var pd = APOSTLE_PROMOTIONS[p];
    if (!pd) return;
    if (pd.foreignSpreadMult && isForeign) burst *= pd.foreignSpreadMult;
  });
  // 目標已有強勢多數宗教時效果打折（抵抗）
  var existingMajority = civ.cityMajorityReligion(city);
  if (existingMajority != null && String(existingMajority) !== String(relId)) burst *= 0.75;
  var beforeMajority = existingMajority;
  // 勸誘者：先清除其他宗教壓力
  var purged = 0;
  promotions.forEach(function (p) {
    var pd = APOSTLE_PROMOTIONS[p];
    if (pd && pd.purgeOthers) {
      Object.keys(city.religionPressure).forEach(function (k) {
        if (String(k) !== String(relId)) {
          purged += num(city.religionPressure[k]) * pd.purgeOthers;
          city.religionPressure[k] = round2(num(city.religionPressure[k]) * (1 - pd.purgeOthers));
        }
      });
    }
  });
  applyPressure(game, city, relId, burst);
  var afterMajority = recalcMajority(game, city);
  unit.spreadCharges = num(unit.spreadCharges, def.spreadCharges) - 1;
  var goldGained = 0;
  promotions.forEach(function (p) {
    var pd = APOSTLE_PROMOTIONS[p];
    if (pd && pd.goldOnSpread) goldGained += pd.goldOnSpread;
  });
  if (goldGained > 0) {
    var owner = playerById(game, unit.owner);
    if (owner) owner.gold = num(owner.gold) + goldGained;
  }
  var exhausted = unit.spreadCharges <= 0;
  if (exhausted) removeUnit(game, unit);
  logEvent(game, (unit.type === 'apostle' ? '使徒' : '傳教士') + '向' +
    (city.name || ('城市' + city.id)) + '傳播「' + religion.name + '」', 'religion-spread');
  return {
    ok: true, religionId: relId, cityId: city.id, burst: round2(burst),
    purged: round2(purged), goldGained: goldGained,
    majorityBefore: beforeMajority, majorityAfter: afterMajority,
    converted: String(beforeMajority) !== String(afterMajority) &&
      String(afterMajority) === String(relId),
    chargesLeft: Math.max(0, unit.spreadCharges), unitExhausted: exhausted,
    followers: civ.cityFollowers(city)
  };
};

// 宗教裁判官移除異教（removeHeresy）
civ.removeHeresy = function (game, unit, city) {
  ensureGame(game);
  unit = isObj(unit) ? unit : unitById(game, unit);
  city = isObj(city) ? city : cityById(game, city);
  if (!unit) return { ok: false, reason: '找不到單位' };
  if (!city) return { ok: false, reason: '找不到城市' };
  if (unit.type !== 'inquisitor') return { ok: false, reason: '只有宗教裁判官能移除異教' };
  if (String(city.owner) !== String(unit.owner)) {
    return { ok: false, reason: '只能在自己的城市移除異教' };
  }
  var relId = unit.religionId != null ? unit.religionId
    : (civ.playerReligion(game, unit.owner) || {}).id;
  if (relId == null) return { ok: false, reason: '單位未隸屬任何宗教' };
  if (num(unit.spreadCharges, RELIGIOUS_UNITS.inquisitor.spreadCharges) <= 0) {
    return { ok: false, reason: '移除次數已用盡' };
  }
  var dist = hexDistance(unit, city);
  if (isFinite(dist) && dist > 1 && unit.q != null && city.q != null) {
    return { ok: false, reason: '距離太遠（需在城市 1 格內）', distance: dist };
  }
  ensureCityReligion(city);
  var removed = {};
  Object.keys(city.religionPressure).forEach(function (k) {
    if (String(k) === String(relId)) return;
    var cut = num(city.religionPressure[k]) * HERESY_REMOVAL;
    removed[k] = round2(cut);
    city.religionPressure[k] = round2(num(city.religionPressure[k]) - cut);
    if (city.religionPressure[k] < PRESSURE_FLOOR) delete city.religionPressure[k];
  });
  // 同時強化本教壓力
  applyPressure(game, city, relId, 100);
  var majority = recalcMajority(game, city);
  unit.spreadCharges = num(unit.spreadCharges, 3) - 1;
  var exhausted = unit.spreadCharges <= 0;
  if (exhausted) removeUnit(game, unit);
  logEvent(game, '宗教裁判官在' + (city.name || ('城市' + city.id)) + '移除異教壓力', 'religion-heresy');
  return {
    ok: true, cityId: city.id, religionId: relId, removed: removed,
    majorityAfter: majority, chargesLeft: Math.max(0, unit.spreadCharges),
    unitExhausted: exhausted, followers: civ.cityFollowers(city)
  };
};

// 新城市皈依（宗教殖民信條 / 開拓者來源城市多數信仰）
civ.onCityFoundedReligion = function (game, city) {
  ensureGame(game);
  ensureCityReligion(city);
  var ownerReligion = civ.playerReligion(game, city.owner);
  if (!ownerReligion) return { ok: false, reason: '創始者尚無宗教' };
  var fx = civ.beliefEffects(game, playerById(game, city.owner) || { id: city.owner });
  if (fx.newCitiesConvert) {
    applyPressure(game, city, ownerReligion.id, 300);
    recalcMajority(game, city);
    return { ok: true, religionId: ownerReligion.id, via: 'religious-colonization' };
  }
  // 鄰近多數城市的初始壓力播種
  var seeded = 0;
  game.cities.forEach(function (other) {
    if (!other || other === city) return;
    var relId = civ.cityMajorityReligion(other);
    if (relId == null) return;
    var dist = hexDistance(other, city);
    if (isFinite(dist) && dist <= PRESSURE_RADIUS) {
      applyPressure(game, city, relId, 20 * (1 - dist / (PRESSURE_RADIUS + 1)));
      seeded += 1;
    }
  });
  recalcMajority(game, city);
  return { ok: seeded > 0, seededFrom: seeded, majority: city.majorityReligion };
};

/* ============================================================
 * 七、神學戰鬥（宗教單位戰鬥力、死亡壓力爆發）
 * ============================================================ */

civ.religiousUnitStrength = function (game, unit, context) {
  unit = isObj(unit) ? unit : unitById(game, unit);
  if (!unit) return 0;
  context = context || {};
  var def = RELIGIOUS_UNITS[unit.type];
  var strength = def ? def.strength : num(unit.strength, 0);
  if (unit.strength != null && def && unit.type === 'warrior-monk') strength = num(unit.strength);
  // 晉升加成
  asArray(unit.promotions).forEach(function (p) {
    var pd = APOSTLE_PROMOTIONS[p];
    if (pd && pd.combatBonus) strength += pd.combatBonus;
  });
  // 宗教裁判官在友方領土 +35
  var tileCity = context.city || nearestCity(game, unit, 3);
  var inOwnTerritory = context.inOwnTerritory;
  if (inOwnTerritory == null && tileCity) {
    inOwnTerritory = String(tileCity.owner) === String(unit.owner);
  }
  if (unit.type === 'inquisitor' && inOwnTerritory) strength += 35;
  // 鄰近聖地/聖城加成
  if (game && unit.q != null) {
    var nearHoly = false;
    (game.cities || []).forEach(function (city) {
      if (!city || !hasHolySite(city)) return;
      if (hexDistance(unit, city) <= 1) nearHoly = true;
    });
    if (nearHoly) strength += 5;
    var relId = unit.religionId;
    var religion = relId != null ? civ.religionById(game, relId) : null;
    if (religion) {
      var holyCity = cityById(game, religion.holyCityId);
      if (holyCity && hexDistance(unit, holyCity) <= 2) strength += 10;
    }
  }
  // 隨軍牧師光環（鄰近友方宗教單位）
  if (game) {
    (game.units || []).forEach(function (other) {
      if (!other || other === unit) return;
      if (String(other.owner) !== String(unit.owner)) return;
      if (asArray(other.promotions).indexOf('chaplain') < 0) return;
      if (hexDistance(unit, other) <= 1) strength += APOSTLE_PROMOTIONS.chaplain.auraCombatBonus;
    });
  }
  // 傷勢降低有效戰鬥力
  var hp = num(unit.hp, 100);
  if (hp < 100) strength -= Math.floor((100 - hp) / 10);
  // 政策/政府掛鉤
  if (typeof civ.religiousStrengthHook === 'function') {
    try {
      var bonus = civ.religiousStrengthHook(game, unit);
      if (isFinite(bonus)) strength += bonus;
    } catch (e) { /* 忽略 */ }
  }
  return Math.max(0, Math.round(strength));
};

function nearestCity(game, pos, maxDist) {
  if (!game || !pos) return null;
  var best = null;
  var bestDist = Infinity;
  (game.cities || []).forEach(function (city) {
    if (!city) return;
    var d = hexDistance(pos, city);
    if (d < bestDist) { bestDist = d; best = city; }
  });
  if (maxDist != null && bestDist > maxDist) return null;
  return best;
}
civ._nearestCity = nearestCity;

// 死亡壓力爆發：宗教單位陣亡時，其宗教在鄰近城市獲得壓力（殉道者加倍）
function deathPressureBurst(game, unit) {
  var relId = unit.religionId != null ? unit.religionId
    : (civ.playerReligion(game, unit.owner) || {}).id;
  if (relId == null) return { religionId: null, cities: [] };
  var mult = 1;
  var relic = false;
  asArray(unit.promotions).forEach(function (p) {
    var pd = APOSTLE_PROMOTIONS[p];
    if (pd && pd.deathBurstMult) mult *= pd.deathBurstMult;
    if (pd && pd.relicOnDeath) relic = true;
  });
  var affected = [];
  (game.cities || []).forEach(function (city) {
    if (!city) return;
    var dist = hexDistance(unit, city);
    if (!isFinite(dist) || dist > 6) return;
    var amount = 150 * mult * (1 - dist / 7);
    applyPressure(game, city, relId, amount);
    recalcMajority(game, city);
    affected.push({ cityId: city.id, amount: round2(amount), distance: dist });
  });
  if (relic) {
    var owner = playerById(game, unit.owner);
    if (owner) {
      owner.relics = num(owner.relics) + 1;
      logEvent(game, (owner.name || ('玩家' + unit.owner)) + ' 的殉道者留下聖物', 'religion-relic');
    }
  }
  return { religionId: relId, cities: affected, relic: relic };
}
civ.religiousDeathBurst = deathPressureBurst;

civ.theologicalCombat = function (game, attackerUnit, defenderUnit) {
  ensureGame(game);
  var attacker = isObj(attackerUnit) ? attackerUnit : unitById(game, attackerUnit);
  var defender = isObj(defenderUnit) ? defenderUnit : unitById(game, defenderUnit);
  if (!attacker || !defender) return { ok: false, reason: '找不到參戰單位' };
  var combatTypes = ['apostle', 'inquisitor', 'guru', 'missionary'];
  if (combatTypes.indexOf(attacker.type) < 0) {
    return { ok: false, reason: '攻擊方不是宗教單位' };
  }
  if (combatTypes.indexOf(defender.type) < 0) {
    return { ok: false, reason: '防守方不是宗教單位' };
  }
  if (attacker.type === 'missionary') {
    return { ok: false, reason: '傳教士無法發起神學戰鬥' };
  }
  if (String(attacker.owner) === String(defender.owner)) {
    return { ok: false, reason: '不能攻擊友方單位' };
  }
  var dist = hexDistance(attacker, defender);
  if (isFinite(dist) && dist > 1 && attacker.q != null && defender.q != null) {
    return { ok: false, reason: '距離太遠（需相鄰）', distance: dist };
  }
  var atkStr = civ.religiousUnitStrength(game, attacker, { isAttacker: true });
  var defStr = civ.religiousUnitStrength(game, defender, { isAttacker: false });
  var rnd = rngOf(game);
  // 傷害公式：基礎 30，依戰鬥力差指數縮放，±25% 隨機
  function damage(dealtStr, takenStr) {
    var diff = dealtStr - takenStr;
    var base = 30 * Math.exp(diff / 25);
    var variance = 0.75 + rnd() * 0.5;
    return Math.max(1, Math.round(base * variance));
  }
  var dmgToDefender = damage(atkStr, defStr);
  var dmgToAttacker = Math.round(damage(defStr, atkStr) * 0.7);
  defender.hp = num(defender.hp, 100) - dmgToDefender;
  attacker.hp = num(attacker.hp, 100) - dmgToAttacker;
  var defenderDied = defender.hp <= 0;
  var attackerDied = attacker.hp <= 0;
  var bursts = [];
  if (defenderDied) {
    bursts.push(Object.assign({ unitId: defender.id, side: 'defender' },
      deathPressureBurst(game, defender)));
    // 勝方宗教在附近城市獲得額外壓力，敗方壓力受損
    applyVictoryPressure(game, attacker, defender);
    removeUnit(game, defender);
  }
  if (attackerDied) {
    bursts.push(Object.assign({ unitId: attacker.id, side: 'attacker' },
      deathPressureBurst(game, attacker)));
    if (!defenderDied) applyVictoryPressure(game, defender, attacker);
    removeUnit(game, attacker);
  }
  logEvent(game, '神學戰鬥：' + (RELIGIOUS_UNITS[attacker.type] || {}).name +
    '（' + atkStr + '）對 ' + (RELIGIOUS_UNITS[defender.type] || {}).name +
    '（' + defStr + '）', 'theological-combat');
  return {
    ok: true,
    attacker: { unitId: attacker.id, strength: atkStr, damageTaken: dmgToAttacker,
      hpLeft: Math.max(0, attacker.hp), died: attackerDied },
    defender: { unitId: defender.id, strength: defStr, damageTaken: dmgToDefender,
      hpLeft: Math.max(0, defender.hp), died: defenderDied },
    bursts: bursts
  };
};

function applyVictoryPressure(game, winner, loser) {
  var winRel = winner.religionId != null ? winner.religionId
    : (civ.playerReligion(game, winner.owner) || {}).id;
  var loseRel = loser.religionId != null ? loser.religionId
    : (civ.playerReligion(game, loser.owner) || {}).id;
  (game.cities || []).forEach(function (city) {
    if (!city) return;
    var dist = hexDistance(winner, city);
    if (!isFinite(dist) || dist > 6) return;
    ensureCityReligion(city);
    if (winRel != null) applyPressure(game, city, winRel, 100 * (1 - dist / 7));
    if (loseRel != null && city.religionPressure[String(loseRel)] != null) {
      city.religionPressure[String(loseRel)] =
        round2(num(city.religionPressure[String(loseRel)]) * 0.75);
    }
    recalcMajority(game, city);
  });
}

// 上師治療鄰近宗教單位
civ.guruHeal = function (game, unit) {
  ensureGame(game);
  unit = isObj(unit) ? unit : unitById(game, unit);
  if (!unit || unit.type !== 'guru') return { ok: false, reason: '需要上師單位' };
  if (num(unit.spreadCharges, 3) <= 0) return { ok: false, reason: '治療次數已用盡' };
  var healed = [];
  (game.units || []).forEach(function (other) {
    if (!other || other === unit) return;
    if (String(other.owner) !== String(unit.owner)) return;
    if (!RELIGIOUS_UNITS[other.type]) return;
    if (hexDistance(unit, other) > 1) return;
    var before = num(other.hp, 100);
    other.hp = Math.min(100, before + 40);
    if (other.hp > before) healed.push({ unitId: other.id, healed: other.hp - before });
  });
  unit.spreadCharges = num(unit.spreadCharges, 3) - 1;
  if (unit.spreadCharges <= 0) removeUnit(game, unit);
  return { ok: true, healed: healed, chargesLeft: Math.max(0, unit.spreadCharges) };
};

// 使徒晉升選擇（隨機三選一或指定）
civ.apostlePromotionOptions = function (game, unit) {
  unit = isObj(unit) ? unit : unitById(game, unit);
  var owned = asArray(unit && unit.promotions);
  var pool = Object.keys(APOSTLE_PROMOTIONS).filter(function (id) {
    return owned.indexOf(id) < 0;
  });
  return shuffle(game, pool).slice(0, 3).map(function (id) { return APOSTLE_PROMOTIONS[id]; });
};
civ.promoteApostle = function (game, unit, promotionId) {
  ensureGame(game);
  unit = isObj(unit) ? unit : unitById(game, unit);
  if (!unit || unit.type !== 'apostle') return { ok: false, reason: '只有使徒能晉升' };
  var def = APOSTLE_PROMOTIONS[promotionId];
  if (!def) return { ok: false, reason: '找不到晉升：' + promotionId };
  if (!Array.isArray(unit.promotions)) unit.promotions = [];
  if (unit.promotions.indexOf(promotionId) >= 0) return { ok: false, reason: '已擁有此晉升' };
  unit.promotions.push(promotionId);
  if (def.extraCharges) unit.spreadCharges = num(unit.spreadCharges, 3) + def.extraCharges;
  logEvent(game, '使徒晉升為「' + def.name + '」', 'religion-promotion');
  return { ok: true, promotion: def, unit: unit };
};

/* ============================================================
 * 八、信條效果引擎（彙總、城市產出、信仰收入）
 * ============================================================ */

// 統計某宗教的信仰城市與信徒（創始人效果的計算基礎）
function religionStats(game, relId) {
  ensureGame(game);
  var religion = civ.religionById(game, relId);
  var stats = {
    religionId: relId, majorityCities: 0, ownMajorityCities: 0,
    foreignMajorityCities: 0, followers: 0, ownFollowers: 0,
    foreignFollowers: 0, citiesWithFollowers: 0
  };
  (game.cities || []).forEach(function (city) {
    if (!city) return;
    var f = civ.cityFollowers(city);
    var entry = f.byReligion[String(relId)];
    var followers = entry ? entry.followers : 0;
    if (followers > 0) stats.citiesWithFollowers += 1;
    stats.followers += followers;
    var isOwn = religion && String(city.owner) === String(religion.founderPid);
    if (isOwn) stats.ownFollowers += followers;
    else stats.foreignFollowers += followers;
    if (String(civ.cityMajorityReligion(city)) === String(relId)) {
      stats.majorityCities += 1;
      if (isOwn) stats.ownMajorityCities += 1;
      else stats.foreignMajorityCities += 1;
    }
  });
  return stats;
}
civ.religionStats = religionStats;

// 彙總玩家所創宗教的全部信條效果；founder 效果另附依統計換算的每回合產出。
// 回傳物件同時含原始 effects 鍵（spreadStrengthPct、worshipBuilding…）
// 與 perTurn {gold, faith, culture, science, food, production}。
civ.beliefEffects = function (game, player) {
  ensureGame(game);
  player = isObj(player) ? player : playerById(game, player);
  var out = { perTurn: { gold: 0, faith: 0, culture: 0, science: 0, food: 0, production: 0 },
    religionId: null, beliefs: [] };
  if (!player) return out;
  var religion = civ.playerReligion(game, player.id);
  if (!religion) return out;
  out.religionId = religion.id;
  var stats = religionStats(game, religion.id);
  out.stats = stats;
  civ.religionBeliefs(game, religion).forEach(function (def) {
    out.beliefs.push({ slot: def.slot, id: def.id, name: def.name });
    addEffects(out, def.effects);
  });
  var fx = out;
  out.perTurn.gold += num(fx.goldPerFollowerCity) * stats.majorityCities;
  out.perTurn.faith += num(fx.faithPerFollowerCity) * stats.majorityCities;
  out.perTurn.faith += num(fx.faithPerForeignFollowerCity) * stats.foreignMajorityCities;
  out.perTurn.faith += num(fx.faithPerMajorityCity) * stats.ownMajorityCities;
  out.perTurn.culture += num(fx.culturePerFollowerCity) * stats.majorityCities;
  out.perTurn.culture += num(fx.culturePerForeignFollowers) * stats.foreignFollowers;
  out.perTurn.science += num(fx.sciencePerFollowers) * stats.followers;
  out.perTurn.food += num(fx.foodPerFollowerCity) * stats.majorityCities;
  out.perTurn.production += num(fx.productionPerFollowerCity) * stats.majorityCities;
  Object.keys(out.perTurn).forEach(function (k) { out.perTurn[k] = round2(out.perTurn[k]); });
  return out;
};

// 某城市因其多數宗教（信徒/崇拜信條）獲得的產出；不論創始者是誰都適用
civ.cityReligionYields = function (game, city) {
  ensureGame(game);
  city = isObj(city) ? city : cityById(game, city);
  var y = { faith: 0, food: 0, production: 0, gold: 0, culture: 0, science: 0,
    housing: 0, amenities: 0, tourism: 0, religionId: null };
  if (!city) return y;
  ensureCityReligion(city);
  var relId = civ.cityMajorityReligion(city);
  y.religionId = relId;
  var buildings = holySiteBuildings(city);
  // 聖地建築本身產出（與信條無關）
  if (buildings.indexOf('shrine') >= 0) y.faith += 2;
  if (buildings.indexOf('temple') >= 0) y.faith += 4;
  if (hasHolySite(city)) y.faith += 1;
  if (relId == null) return y;
  var religion = civ.religionById(game, relId);
  if (!religion) return y;
  var holyBuildingCount = buildings.filter(function (b) {
    return b === 'shrine' || b === 'temple';
  }).length;
  civ.religionBeliefs(game, religion).forEach(function (def) {
    var fx = def.effects || {};
    if (def.slot === 'follower') {
      y.food += num(fx.foodPerHolySiteBuilding) * holyBuildingCount;
      y.housing += num(fx.housingPerHolySiteBuilding) * holyBuildingCount;
      y.culture += num(fx.culturePerHolySiteBuilding) * holyBuildingCount;
      y.amenities += num(fx.amenitiesPerHolySiteBuilding) * holyBuildingCount;
      y.housing += num(fx.housingPerMajorityCity);
      y.food += num(fx.foodPerMajorityCity);
      if (fx.holySiteAdjacencyProduction) {
        y.production += num(city.holySiteAdjacency, num(city.adjacency && city.adjacency['holy-site'], 0));
      }
      if (fx.faithPerWonder) y.faith += num(fx.faithPerWonder) * num(city.wonders, 0);
      if (fx.faithPerRelic) {
        var owner = playerById(game, city.owner);
        if (owner && city.isCapital) {
          y.faith += num(fx.faithPerRelic) * num(owner.relics);
          y.tourism += num(fx.tourismPerRelic) * num(owner.relics);
        }
      }
    }
    if (def.slot === 'worship' && fx.worshipBuilding &&
        buildings.indexOf(fx.worshipBuilding) >= 0) {
      y.faith += num(fx.faithPerWorshipBuilding);
      y.culture += num(fx.culturePerWorshipBuilding);
      y.science += num(fx.sciencePerWorshipBuilding);
      y.production += num(fx.productionPerWorshipBuilding);
      y.food += num(fx.foodPerWorshipBuilding);
      y.housing += num(fx.housingPerWorshipBuilding);
      y.amenities += num(fx.amenitiesPerWorshipBuilding);
    }
    if (def.slot === 'enhancer') {
      if (hasHolySite(city)) {
        y.culture += num(fx.culturePerHolySite);
        y.faith += num(fx.faithPerHolySite);
      }
    }
  });
  // 聖城額外信仰
  if (String(religion.holyCityId) === String(city.id)) y.faith += 2;
  Object.keys(y).forEach(function (k) {
    if (typeof y[k] === 'number') y[k] = round2(y[k]);
  });
  return y;
};

// 玩家每回合信仰收入：城市宗教產出 + 萬神殿 + 創始人信條
civ.faithIncome = function (game, pid) {
  ensureGame(game);
  var player = playerById(game, pid);
  if (!player) return 0;
  var total = 0;
  citiesOf(game, pid).forEach(function (city) {
    total += civ.cityReligionYields(game, city).faith;
  });
  total += civ.pantheonYields(game, pid).faith;
  var fx = civ.beliefEffects(game, player);
  total += num(fx.perTurn && fx.perTurn.faith);
  // 政策/政府掛鉤（如神權政體信仰加成）
  if (typeof civ.faithIncomeHook === 'function') {
    try {
      var bonus = civ.faithIncomeHook(game, pid, total);
      if (isFinite(bonus)) total += bonus;
    } catch (e) { /* 忽略 */ }
  }
  return round2(total);
};

// 戰鬥力信條加成（供軍事模組查詢）：單位所在城市領土的多數宗教
civ.beliefCombatBonus = function (game, unit, city) {
  ensureGame(game);
  unit = isObj(unit) ? unit : unitById(game, unit);
  if (!unit) return 0;
  city = isObj(city) ? city : (city != null ? cityById(game, city) : nearestCity(game, unit, 3));
  if (!city) return 0;
  var relId = civ.cityMajorityReligion(city);
  if (relId == null) return 0;
  var religion = civ.religionById(game, relId);
  if (!religion) return 0;
  var bonus = 0;
  civ.religionBeliefs(game, religion).forEach(function (def) {
    var fx = def.effects || {};
    var isOwnCity = String(city.owner) === String(unit.owner);
    var isFounder = String(religion.founderPid) === String(unit.owner);
    if (!isFounder) return;
    if (isOwnCity) bonus += num(fx.combatStrengthInFollowerTerritory);
    else bonus += num(fx.combatStrengthInForeignFollowerTerritory) +
      num(fx.combatStrengthInFollowerTerritory);
  });
  return bonus;
};

/* ============================================================
 * 九、信仰購買（宗教單位、崇拜建築、偉人、神權折扣）
 * ============================================================ */

function governmentOf(player) {
  if (!player) return null;
  return player.government || player.governmentId || null;
}
function faithDiscountPct(game, player, category) {
  var pct = 0;
  var gov = governmentOf(player);
  if (gov === 'theocracy' || gov === '神權政體') pct -= 15;
  if (gov === 'monarchy' && category === 'building') pct -= 0;
  var fx = civ.beliefEffects(game, player);
  if (category === 'unit') pct += num(fx.religiousUnitCostPct);
  // 政策掛鉤（如「宗教殖民」以外的購買折扣政策）
  if (typeof civ.faithDiscountHook === 'function') {
    try {
      var hookPct = civ.faithDiscountHook(game, player, category);
      if (isFinite(hookPct)) pct += hookPct;
    } catch (e) { /* 忽略 */ }
  }
  return clamp(pct, -60, 100);
}
civ.faithDiscountPct = faithDiscountPct;

function eraCostMultiplier(game) {
  var era = game && (game.era || (game.settings && game.settings.era));
  var table = { ancient: 1, classical: 1.2, medieval: 1.5, renaissance: 1.9,
    industrial: 2.4, modern: 3, atomic: 3.6, information: 4.3, future: 5 };
  if (era && table[String(era).toLowerCase()] != null) return table[String(era).toLowerCase()];
  var turn = num(game && game.turn, 1);
  return 1 + Math.floor(turn / 60) * 0.35;
}

function religiousUnitCost(game, player, unitType) {
  var def = RELIGIOUS_UNITS[unitType];
  if (!def) return Infinity;
  var base = def.faithCost;
  // 使徒費用隨已購買數遞增
  if (unitType === 'apostle' && player) {
    base += num(player.apostlesPurchased) * 40;
  }
  if (unitType === 'missionary' && player) {
    base += num(player.missionariesPurchased) * 10;
  }
  var pct = faithDiscountPct(game, player, 'unit');
  return Math.max(10, Math.round(base * eraCostMultiplier(game) * (1 + pct / 100)));
}
civ.religiousUnitCost = religiousUnitCost;

// 可購買清單：[{kind:'unit'|'building'|'great-person', id, name, cost, cityId?, reason?}]
civ.faithPurchaseOptions = function (game, pid, cityId) {
  ensureGame(game);
  var player = playerById(game, pid);
  if (!player) return [];
  ensurePlayerReligion(player);
  var religion = civ.playerReligion(game, pid);
  var fx = civ.beliefEffects(game, player);
  var options = [];
  var cities = citiesOf(game, pid);
  var targetCity = cityId != null ? cityById(game, cityId) : null;
  var holyCities = cities.filter(hasHolySite);
  var spawnCity = targetCity || holyCities[0] || cities[0] || null;

  // 宗教單位（需已創教且有聖地城市）
  ['missionary', 'apostle', 'inquisitor', 'guru'].forEach(function (type) {
    var def = RELIGIOUS_UNITS[type];
    var cost = religiousUnitCost(game, player, type);
    var blocked = null;
    if (!religion) blocked = '尚未創立宗教';
    else if (!holyCities.length) blocked = '需要擁有聖地的城市';
    else if (type === 'inquisitor' && !player.inquisitionLaunched) {
      blocked = '需要先以使徒發起宗教裁判';
    }
    options.push({
      kind: 'unit', id: type, name: def.name, icon: '🕯', cost: cost,
      affordable: !blocked && num(player.faith) >= cost,
      blockedReason: blocked, cityId: spawnCity && spawnCity.id,
      spreadCharges: def.spreadCharges + num(fx.spreadChargesBonus),
      desc: def.desc
    });
  });
  // 武僧（信徒信條解鎖）
  if (fx.unlockUnit === 'warrior-monk') {
    var monkCost = religiousUnitCost(game, player, 'warrior-monk');
    options.push({
      kind: 'unit', id: 'warrior-monk', name: '武僧', icon: '🥋', cost: monkCost,
      affordable: num(player.faith) >= monkCost, blockedReason: null,
      cityId: spawnCity && spawnCity.id, desc: RELIGIOUS_UNITS['warrior-monk'].desc
    });
  }
  // 崇拜建築（需宗教含崇拜信條，建於有神廟的城市）
  if (religion && religion.beliefs && religion.beliefs.worship) {
    var worship = beliefById(religion.beliefs.worship);
    var building = worship && worship.building;
    if (building) {
      var pct = faithDiscountPct(game, player, 'building');
      var cost = Math.max(10, Math.round(num(building.faithCost, 380) * (1 + pct / 100)));
      cities.forEach(function (city) {
        var buildings = asArray(city.buildings).map(function (b) {
          return isObj(b) ? (b.id || b.type) : b;
        });
        var blocked = null;
        if (buildings.indexOf(building.id) >= 0) blocked = '已建造';
        else if (buildings.indexOf('temple') < 0) blocked = '需要先建造神廟';
        options.push({
          kind: 'building', id: building.id, name: building.name, icon: '⛪',
          cost: cost, affordable: !blocked && num(player.faith) >= cost,
          blockedReason: blocked, cityId: city.id, cityName: city.name,
          yields: building.yields || {}, desc: worship.desc
        });
      });
    }
  }
  // 耶穌會教育：信仰購買學院/劇院建築
  if (fx.faithBuyCampusTheater) {
    [['library', '圖書館', 200], ['university', '大學', 400],
     ['amphitheater', '圓形劇場', 200], ['art-museum', '藝術博物館', 400]
    ].forEach(function (entry) {
      var cost = Math.round(entry[2] * eraCostMultiplier(game));
      options.push({
        kind: 'building', id: entry[0], name: entry[1], icon: '🏫', cost: cost,
        affordable: num(player.faith) >= cost, blockedReason: null,
        cityId: spawnCity && spawnCity.id, desc: '耶穌會教育：以信仰購買'
      });
    });
  }
  // 偉人信仰招募（讀 game.greatPeoplePool / civ.GREAT_PEOPLE，缺席則給示意名單）
  var pool = asArray(game.greatPeoplePool).length ? asArray(game.greatPeoplePool)
    : asArray(civ.GREAT_PEOPLE);
  if (!pool.length && num(game.turn, 1) >= 40) {
    pool = [
      { id: 'great-scientist-faith', name: '大科學家（信仰招募）', type: 'scientist', faithCost: 800 },
      { id: 'great-writer-faith', name: '大作家（信仰招募）', type: 'writer', faithCost: 700 },
      { id: 'great-merchant-faith', name: '大商人（信仰招募）', type: 'merchant', faithCost: 750 }
    ];
  }
  pool.slice(0, 6).forEach(function (gp) {
    if (!isObj(gp)) return;
    var cost = Math.round(num(gp.faithCost, 800) * (1 + faithDiscountPct(game, player, 'great-person') / 100));
    options.push({
      kind: 'great-person', id: gp.id, name: gp.name || gp.id, icon: '⭐',
      cost: cost, affordable: num(player.faith) >= cost,
      blockedReason: gp.claimedBy != null ? '已被招募' : null,
      cityId: spawnCity && spawnCity.id, greatPersonType: gp.type || null,
      desc: gp.desc || '以信仰招募偉人'
    });
  });
  // 搖滾樂團（後期）
  if (num(game.turn, 1) >= 150 || (game.era && /modern|atomic|information/.test(String(game.era)))) {
    var bandCost = religiousUnitCost(game, player, 'rock-band');
    options.push({
      kind: 'unit', id: 'rock-band', name: '搖滾樂團', icon: '🎸', cost: bandCost,
      affordable: num(player.faith) >= bandCost, blockedReason: null,
      cityId: spawnCity && spawnCity.id, desc: RELIGIOUS_UNITS['rock-band'].desc
    });
  }
  return options;
};

function spawnReligiousUnit(game, player, type, city) {
  var def = RELIGIOUS_UNITS[type] || { spreadCharges: 3, hp: 100 };
  var religion = civ.playerReligion(game, player.id);
  var fx = civ.beliefEffects(game, player);
  var unit = {
    id: nextId(game, 'unit'),
    owner: player.id,
    type: type,
    q: city ? city.q : 0,
    r: city ? city.r : 0,
    religionId: religion ? religion.id : null,
    spreadCharges: num(def.spreadCharges, 3) + num(fx.spreadChargesBonus),
    hp: 100,
    promotions: [],
    movement: def.movement || 4
  };
  // 外部 spawn 掛鉤優先（civ-ai / 單位模組可接管建立）
  if (typeof civ.spawnUnitHook === 'function') {
    try {
      var spawned = civ.spawnUnitHook(game, unit);
      if (spawned) return spawned;
    } catch (e) { /* 落回內建 */ }
  }
  game.units.push(unit);
  return unit;
}
civ.spawnReligiousUnit = spawnReligiousUnit;

civ.purchaseWithFaith = function (game, pid, option) {
  ensureGame(game);
  var player = playerById(game, pid);
  if (!player) return { ok: false, reason: '找不到玩家' };
  ensurePlayerReligion(player);
  if (!isObj(option) || !option.id) return { ok: false, reason: '購買選項不正確' };
  // 以目前清單重新驗證價格與資格，避免用舊選項繞過
  var fresh = civ.faithPurchaseOptions(game, pid, option.cityId).filter(function (o) {
    return o.kind === option.kind && String(o.id) === String(option.id) &&
      (option.cityId == null || String(o.cityId) === String(option.cityId));
  })[0];
  if (!fresh) return { ok: false, reason: '此選項目前無法購買' };
  if (fresh.blockedReason) return { ok: false, reason: fresh.blockedReason };
  if (num(player.faith) < fresh.cost) {
    return { ok: false, reason: '信仰不足（需要 ' + fresh.cost + '）', cost: fresh.cost };
  }
  player.faith = round2(num(player.faith) - fresh.cost);
  var city = fresh.cityId != null ? cityById(game, fresh.cityId) : null;
  if (fresh.kind === 'unit') {
    var unit = spawnReligiousUnit(game, player, fresh.id, city);
    if (fresh.id === 'apostle') player.apostlesPurchased = num(player.apostlesPurchased) + 1;
    if (fresh.id === 'missionary') player.missionariesPurchased = num(player.missionariesPurchased) + 1;
    logEvent(game, (player.name || ('玩家' + pid)) + ' 以 ' + fresh.cost +
      ' 信仰購買' + fresh.name, 'faith-purchase');
    return { ok: true, kind: 'unit', unit: unit, cost: fresh.cost, faithLeft: player.faith };
  }
  if (fresh.kind === 'building') {
    if (!city) { player.faith += fresh.cost; return { ok: false, reason: '找不到目標城市' }; }
    if (!Array.isArray(city.buildings)) city.buildings = [];
    city.buildings.push(fresh.id);
    logEvent(game, (city.name || ('城市' + city.id)) + ' 以信仰建造' + fresh.name, 'faith-purchase');
    return { ok: true, kind: 'building', buildingId: fresh.id, cityId: city.id,
      cost: fresh.cost, faithLeft: player.faith };
  }
  if (fresh.kind === 'great-person') {
    if (!Array.isArray(player.greatPeople)) player.greatPeople = [];
    player.greatPeople.push({ id: fresh.id, name: fresh.name, type: fresh.greatPersonType,
      recruitedTurn: game.turn, via: 'faith' });
    asArray(game.greatPeoplePool).forEach(function (gp) {
      if (gp && String(gp.id) === String(fresh.id)) gp.claimedBy = pid;
    });
    logEvent(game, (player.name || ('玩家' + pid)) + ' 以信仰招募' + fresh.name, 'faith-purchase');
    return { ok: true, kind: 'great-person', greatPersonId: fresh.id,
      cost: fresh.cost, faithLeft: player.faith };
  }
  player.faith += fresh.cost;
  return { ok: false, reason: '未知的購買種類' };
};

// 發起宗教裁判（使徒在聖地城市執行，之後可購買裁判官）
civ.launchInquisition = function (game, unit) {
  ensureGame(game);
  unit = isObj(unit) ? unit : unitById(game, unit);
  if (!unit || unit.type !== 'apostle') return { ok: false, reason: '需要使徒發起宗教裁判' };
  var player = playerById(game, unit.owner);
  if (!player) return { ok: false, reason: '找不到玩家' };
  if (player.inquisitionLaunched) return { ok: false, reason: '宗教裁判已發起' };
  var nearHolySite = citiesOf(game, unit.owner).some(function (city) {
    return hasHolySite(city) && hexDistance(unit, city) <= 1;
  });
  if (!nearHolySite && unit.q != null) return { ok: false, reason: '使徒需在己方聖地城市旁' };
  if (num(unit.spreadCharges, 3) <= 0) return { ok: false, reason: '使徒已無次數' };
  unit.spreadCharges -= 1;
  if (unit.spreadCharges <= 0) removeUnit(game, unit);
  player.inquisitionLaunched = true;
  logEvent(game, (player.name || ('玩家' + unit.owner)) + ' 發起宗教裁判', 'inquisition');
  return { ok: true, player: player };
};

/* ============================================================
 * 十、宗教勝利（各文明主導宗教、進度計算）
 * ============================================================ */

// 某文明的主導宗教：其過半城市的多數信仰為同一宗教時回傳該宗教 id
civ.dominantReligionOfCiv = function (game, pid) {
  ensureGame(game);
  var cities = citiesOf(game, pid);
  if (!cities.length) return null;
  var counts = {};
  cities.forEach(function (city) {
    var relId = civ.cityMajorityReligion(city);
    if (relId != null) counts[String(relId)] = (counts[String(relId)] || 0) + 1;
  });
  var bestKey = null;
  var best = 0;
  Object.keys(counts).forEach(function (k) {
    if (counts[k] > best) { best = counts[k]; bestKey = k; }
  });
  if (bestKey == null || best * 2 <= cities.length) return null;
  return isNaN(Number(bestKey)) ? bestKey : Number(bestKey);
};

civ.civReligionBreakdown = function (game, pid) {
  ensureGame(game);
  var cities = citiesOf(game, pid);
  var byReligion = {};
  var noMajority = 0;
  cities.forEach(function (city) {
    var relId = civ.cityMajorityReligion(city);
    if (relId == null) { noMajority += 1; return; }
    var key = String(relId);
    if (!byReligion[key]) {
      var rel = civ.religionById(game, relId);
      byReligion[key] = { religionId: relId, name: rel ? rel.name : key, cities: 0, followers: 0 };
    }
    byReligion[key].cities += 1;
    var f = civ.cityFollowers(city);
    byReligion[key].followers += (f.byReligion[key] || {}).followers || 0;
  });
  Object.keys(byReligion).forEach(function (k) {
    byReligion[k].cityShare = cities.length ? round2(byReligion[k].cities / cities.length) : 0;
  });
  return {
    playerId: pid, totalCities: cities.length, noMajorityCities: noMajority,
    byReligion: byReligion, dominant: civ.dominantReligionOfCiv(game, pid)
  };
};

// 宗教勝利進度：每個宗教在多少文明中佔主導（過半城市信仰）
civ.religionVictoryProgress = function (game) {
  ensureGame(game);
  var civs = (game.players || []).filter(function (p) {
    return p && !p.isCityState && !p.isBarbarian && citiesOf(game, p.id).length > 0;
  });
  var totalCivs = civs.length;
  var dominantByCiv = {};
  civs.forEach(function (p) {
    dominantByCiv[String(p.id)] = civ.dominantReligionOfCiv(game, p.id);
  });
  var progress = (game.religions || []).map(function (religion) {
    var dominantCivs = civs.filter(function (p) {
      return String(dominantByCiv[String(p.id)]) === String(religion.id);
    }).map(function (p) { return p.id; });
    var stats = religionStats(game, religion.id);
    // 還差多少城市翻轉才能在每個未主導文明取得主導
    var citiesNeeded = {};
    civs.forEach(function (p) {
      if (String(dominantByCiv[String(p.id)]) === String(religion.id)) return;
      var cities = citiesOf(game, p.id);
      var have = cities.filter(function (c) {
        return String(civ.cityMajorityReligion(c)) === String(religion.id);
      }).length;
      citiesNeeded[String(p.id)] = Math.max(0, Math.floor(cities.length / 2) + 1 - have);
    });
    return {
      religionId: religion.id, name: religion.name, icon: religion.icon,
      founderPid: religion.founderPid,
      dominantCivs: dominantCivs, dominantCount: dominantCivs.length,
      totalCivs: totalCivs,
      share: totalCivs ? round2(dominantCivs.length / totalCivs) : 0,
      majorityCities: stats.majorityCities, followers: stats.followers,
      citiesNeededByCiv: citiesNeeded,
      hasWon: totalCivs > 0 && dominantCivs.length === totalCivs
    };
  });
  progress.sort(function (a, b) {
    return b.dominantCount - a.dominantCount || b.followers - a.followers;
  });
  var winner = progress.filter(function (p) { return p.hasWon; })[0] || null;
  return {
    totalCivs: totalCivs, dominantByCiv: dominantByCiv,
    religions: progress, winner: winner,
    leader: progress[0] || null
  };
};

civ.checkReligionVictory = function (game) {
  var progress = civ.religionVictoryProgress(game);
  if (progress.winner) {
    logEvent(game, '宗教「' + progress.winner.name + '」成為所有文明的主導信仰，達成宗教勝利！',
      'religion-victory');
    return { won: true, winnerPid: progress.winner.founderPid, religion: progress.winner };
  }
  return { won: false, leader: progress.leader, totalCivs: progress.totalCivs };
};

/* ============================================================
 * 十一、AI 輔助（信條評分、傳教目標、防守、行動意圖）
 * ============================================================ */

function playerPreferenceTags(player) {
  var tags = [];
  if (!player) return tags;
  asArray(player.traits).concat(asArray(player.agenda)).forEach(function (t) {
    tags.push(String(t).toLowerCase());
  });
  if (player.personality) tags.push(String(player.personality).toLowerCase());
  if (player.victoryFocus) tags.push(String(player.victoryFocus).toLowerCase());
  return tags;
}

function scoreBelief(game, pid, def) {
  var player = playerById(game, pid);
  var stats = terrainStats(game, pid);
  var score = 5 * num(def.aiWeight, 1);
  var fx = def.effects || {};
  // 依效果鍵估算價值，權重與萬神殿評分一致的精神
  var weights = {
    goldPerFollowerCity: 6, faithPerFollowerCity: 7, faithPerForeignFollowerCity: 6,
    culturePerFollowerCity: 7, culturePerForeignFollowers: 25,
    sciencePerFollowers: 40, foodPerFollowerCity: 5, productionPerFollowerCity: 6,
    envoyInfluence: 8, foodPerHolySiteBuilding: 3, housingPerHolySiteBuilding: 4,
    culturePerHolySiteBuilding: 4, amenitiesPerHolySiteBuilding: 3,
    housingPerMajorityCity: 5, foodPerMajorityCity: 4, faithPerWonder: 2,
    faithPerRelic: 2, tourismPerRelic: 2, holySiteAdjacencyProduction: 9,
    faithBuyCampusTheater: 8, spreadChargesBonus: 10, pressureRadiusBonus: 6,
    spreadStrengthPct: 0.35, religiousUnitCostPct: -0.3,
    combatStrengthInFollowerTerritory: 1.6,
    combatStrengthInForeignFollowerTerritory: 1.8,
    culturePerHolySite: 4, faithPerHolySite: 4, newCitiesConvert: 9,
    loyaltyPressurePct: -0.1, faithPerMajorityCity: 5, pressureStrengthPct: 0.25,
    faithPerWorshipBuilding: 2, culturePerWorshipBuilding: 3,
    sciencePerWorshipBuilding: 3.5, productionPerWorshipBuilding: 3,
    foodPerWorshipBuilding: 2.5, housingPerWorshipBuilding: 4,
    amenitiesPerWorshipBuilding: 3
  };
  Object.keys(fx).forEach(function (k) {
    if (weights[k] != null) score += num(fx[k]) * weights[k];
    else if (typeof fx[k] === 'number') score += num(fx[k]) * 1.5;
  });
  if (fx.unlockUnit === 'warrior-monk') score += 7;
  // 局勢修正：城市多偏好 per-city 效果，聖地多偏好建築效果
  if (stats.cities >= 5 && (def.tags || []).indexOf('gold') >= 0) score += 3;
  if (stats.holySites >= 2 && def.type === 'follower') score += 3;
  if (stats.cities <= 2 && def.type === 'enhancer') score -= 2;
  // 個性標籤
  var prefs = playerPreferenceTags(player);
  (def.tags || []).forEach(function (tag) {
    prefs.forEach(function (p) {
      if (p.indexOf(String(tag).toLowerCase()) >= 0) score += 4;
    });
  });
  if (prefs.join(' ').indexOf('religion') >= 0 || prefs.join(' ').indexOf('宗教') >= 0) {
    if ((def.tags || []).indexOf('spread') >= 0) score += 5;
  }
  return round2(score);
}
civ.scoreBelief = function (game, pid, beliefId) {
  var def = beliefById(beliefId);
  return def ? scoreBelief(game, pid, def) : 0;
};

civ.chooseBeliefAI = function (game, pid, type) {
  ensureGame(game);
  var options = availableBeliefs(game, type);
  if (!options.length) return null;
  var scored = options.map(function (def) {
    return { def: def, score: scoreBelief(game, pid, def) };
  }).sort(function (a, b) { return b.score - a.score; });
  var top = scored.slice(0, 3);
  var total = top.reduce(function (s, x) { return s + Math.max(0.1, x.score); }, 0);
  var roll = rngOf(game)() * total;
  for (var i = 0; i < top.length; i++) {
    roll -= Math.max(0.1, top[i].score);
    if (roll <= 0) return top[i].def;
  }
  return top[0].def;
};

civ.beliefRanking = function (game, pid, type) {
  return availableBeliefs(game, type).map(function (def) {
    return { belief: def, score: scoreBelief(game, pid, def) };
  }).sort(function (a, b) { return b.score - a.score; });
};

// 傳教目標評分：優先未皈依、人口多、距離近、對手主導文明的關鍵城市
function spreadTargetScore(game, pid, relId, city, fromPos) {
  var majority = civ.cityMajorityReligion(city);
  if (String(majority) === String(relId)) return -Infinity;
  var score = num(city.pop, 1) * 4;
  if (majority == null) score += 25;               // 無主導宗教最好傳
  else score += 10;                                // 翻轉對手城市價值高
  if (String(city.owner) === String(pid)) score += 15; // 先鞏固自家
  var f = civ.cityFollowers(city);
  var ownShare = f.byReligion[String(relId)] ? f.byReligion[String(relId)].share : 0;
  score += ownShare * 30;                          // 已有基礎者優先補刀
  if (city.isCapital || city.capital) score += 12;
  if (hasHolySite(city)) score += 6;
  if (fromPos) {
    var dist = hexDistance(fromPos, city);
    if (isFinite(dist)) score -= dist * 1.5;
  }
  // 對手文明只差一城就失去主導時加權（宗教勝利關鍵）
  var ownerBreakdown = civ.civReligionBreakdown(game, city.owner);
  if (ownerBreakdown.dominant != null &&
      String(ownerBreakdown.dominant) !== String(relId)) score += 8;
  return round2(score);
}
civ.spreadTargetScore = spreadTargetScore;

civ.bestSpreadTargets = function (game, pid, fromPos, limit) {
  ensureGame(game);
  var religion = civ.playerReligion(game, pid);
  if (!religion) return [];
  return (game.cities || []).filter(Boolean).map(function (city) {
    return { city: city, score: spreadTargetScore(game, pid, religion.id, city, fromPos) };
  }).filter(function (x) { return isFinite(x.score); })
    .sort(function (a, b) { return b.score - a.score; })
    .slice(0, limit || 5);
};

// 威脅評估：自家城市被異教壓力侵蝕的程度
function heresyThreats(game, pid) {
  var religion = civ.playerReligion(game, pid);
  var threats = [];
  citiesOf(game, pid).forEach(function (city) {
    ensureCityReligion(city);
    var total = totalPressure(city);
    if (total <= 0) return;
    var foreign = 0;
    var worstRel = null;
    var worstVal = 0;
    Object.keys(city.religionPressure).forEach(function (k) {
      if (religion && String(k) === String(religion.id)) return;
      foreign += num(city.religionPressure[k]);
      if (num(city.religionPressure[k]) > worstVal) {
        worstVal = num(city.religionPressure[k]);
        worstRel = k;
      }
    });
    var foreignShare = foreign / total;
    if (foreignShare > 0.25) {
      threats.push({
        city: city, foreignShare: round2(foreignShare),
        worstReligionId: worstRel == null ? null
          : (isNaN(Number(worstRel)) ? worstRel : Number(worstRel)),
        majority: civ.cityMajorityReligion(city),
        severity: round2(foreignShare * num(city.pop, 1))
      });
    }
  });
  threats.sort(function (a, b) { return b.severity - a.severity; });
  return threats;
}
civ.heresyThreats = heresyThreats;

// AI 主入口：回傳行動意圖清單；opts.execute 為真時直接執行可執行項
civ.religionAI = function (game, pid, opts) {
  ensureGame(game);
  opts = opts || {};
  var player = playerById(game, pid);
  var intents = [];
  if (!player) return intents;
  ensurePlayerReligion(player);
  var execute = !!opts.execute;

  // 1) 萬神殿
  if (!player.pantheonId && civ.canFoundPantheon(game, pid).ok) {
    var pantheon = civ.choosePantheonAI(game, pid);
    intents.push({ type: 'found-pantheon', pantheonId: pantheon && pantheon.id, priority: 90 });
    if (execute && pantheon) civ.foundPantheon(game, pid, pantheon.id);
  }
  // 2) 創教
  var religion = civ.playerReligion(game, pid);
  if (!religion && civ.canFoundReligion(game, pid).ok) {
    var founder = civ.chooseBeliefAI(game, pid, 'founder');
    var follower = civ.chooseBeliefAI(game, pid, 'follower');
    intents.push({
      type: 'found-religion', priority: 95,
      beliefs: { founder: founder && founder.id, follower: follower && follower.id }
    });
    if (execute) {
      var founded = civ.foundReligion(game, pid, {
        beliefs: { founder: founder && founder.id, follower: follower && follower.id }
      });
      if (founded.ok) religion = founded.religion;
    }
  }
  if (!religion) {
    // 尚無宗教：存信仰/建聖地意圖
    if (num(player.faith) < PROPHET_FAITH_COST && !citiesOf(game, pid).some(hasHolySite)) {
      intents.push({ type: 'build-holy-site', priority: 60,
        cityId: (citiesOf(game, pid)[0] || {}).id });
    }
    return intents;
  }
  // 3) 補信條（使徒宣教）
  ['worship', 'enhancer'].forEach(function (slot) {
    if (religion.beliefs[slot]) return;
    var belief = civ.chooseBeliefAI(game, pid, slot);
    if (!belief) return;
    var apostle = (game.units || []).filter(function (u) {
      return u && String(u.owner) === String(pid) && u.type === 'apostle' &&
        num(u.spreadCharges, 3) > 0;
    })[0];
    intents.push({ type: 'add-belief', slot: slot, beliefId: belief.id,
      unitId: apostle && apostle.id, priority: 80 });
    if (execute && apostle) civ.addBelief(game, pid, belief.id, { unit: apostle });
  });
  // 4) 防守：異教威脅 -> 裁判官/使徒
  var threats = heresyThreats(game, pid);
  var inquisitors = (game.units || []).filter(function (u) {
    return u && String(u.owner) === String(pid) && u.type === 'inquisitor';
  });
  threats.slice(0, 2).forEach(function (threat) {
    var guard = inquisitors.filter(function (u) { return num(u.spreadCharges, 3) > 0; })[0];
    intents.push({ type: 'remove-heresy', cityId: threat.city.id,
      unitId: guard && guard.id, priority: 70 + threat.severity,
      foreignShare: threat.foreignShare });
    if (execute && guard && hexDistance(guard, threat.city) <= 1) {
      civ.removeHeresy(game, guard, threat.city);
    }
  });
  if (threats.length && !inquisitors.length && player.inquisitionLaunched) {
    intents.push({ type: 'purchase-unit', unitType: 'inquisitor', priority: 65 });
    if (execute) civ.purchaseWithFaith(game, pid, { kind: 'unit', id: 'inquisitor' });
  }
  if (threats.length && !player.inquisitionLaunched) {
    intents.push({ type: 'launch-inquisition', priority: 55 });
  }
  // 5) 進攻傳播：既有傳教單位指派目標
  var spreaders = (game.units || []).filter(function (u) {
    return u && String(u.owner) === String(pid) &&
      (u.type === 'missionary' || u.type === 'apostle') &&
      num(u.spreadCharges, 3) > 0;
  });
  spreaders.forEach(function (unit) {
    var targets = civ.bestSpreadTargets(game, pid, unit, 3);
    if (!targets.length) return;
    var target = targets[0];
    intents.push({
      type: 'spread', unitId: unit.id, cityId: target.city.id,
      score: target.score, priority: 60,
      moveTo: { q: target.city.q, r: target.city.r }
    });
    if (execute && hexDistance(unit, target.city) <= 1) {
      civ.spreadReligion(game, unit, target.city);
    }
  });
  // 6) 購買新傳教單位（信仰充裕且目標尚多）
  var targetsLeft = civ.bestSpreadTargets(game, pid, null, 10).length;
  var options = civ.faithPurchaseOptions(game, pid);
  var apostleOpt = options.filter(function (o) { return o.id === 'apostle'; })[0];
  var missionaryOpt = options.filter(function (o) { return o.id === 'missionary'; })[0];
  if (targetsLeft > 0 && spreaders.length < 3) {
    if (apostleOpt && apostleOpt.affordable &&
        (!religion.beliefs.worship || !religion.beliefs.enhancer || num(player.faith) > apostleOpt.cost * 2)) {
      intents.push({ type: 'purchase-unit', unitType: 'apostle', cost: apostleOpt.cost, priority: 58 });
      if (execute) civ.purchaseWithFaith(game, pid, { kind: 'unit', id: 'apostle' });
    } else if (missionaryOpt && missionaryOpt.affordable) {
      intents.push({ type: 'purchase-unit', unitType: 'missionary', cost: missionaryOpt.cost, priority: 52 });
      if (execute) civ.purchaseWithFaith(game, pid, { kind: 'unit', id: 'missionary' });
    }
  }
  // 7) 神學戰鬥：鄰近敵方宗教單位且勝算高
  var myFighters = (game.units || []).filter(function (u) {
    return u && String(u.owner) === String(pid) &&
      (u.type === 'apostle' || u.type === 'inquisitor');
  });
  myFighters.forEach(function (unit) {
    (game.units || []).forEach(function (enemy) {
      if (!enemy || String(enemy.owner) === String(pid)) return;
      if (!RELIGIOUS_UNITS[enemy.type] || enemy.type === 'warrior-monk') return;
      if (hexDistance(unit, enemy) > 1) return;
      var mine = civ.religiousUnitStrength(game, unit);
      var theirs = civ.religiousUnitStrength(game, enemy);
      if (mine >= theirs - 5) {
        intents.push({ type: 'theological-combat', unitId: unit.id,
          targetUnitId: enemy.id, strengthDiff: mine - theirs, priority: 66 });
        if (execute) civ.theologicalCombat(game, unit, enemy);
      }
    });
  });
  intents.sort(function (a, b) { return num(b.priority) - num(a.priority); });
  return intents;
};

/* ============================================================
 * 十二、後期單位：搖滾樂團與邪教徒（lite）
 * ============================================================ */

var ROCK_BAND_PROMOTIONS = {
  'album-cover-art': { id: 'album-cover-art', name: '專輯封面藝術', desc: '在有劇院廣場的城市巡演觀光加倍。', theaterMult: 2 },
  'indie': { id: 'indie', name: '獨立音樂', desc: '在自由城市巡演不會解散。', safeInFreeCities: true },
  'pop-star': { id: 'pop-star', name: '流行巨星', desc: '在有體育場的城市巡演觀光加倍。', stadiumMult: 2 },
  'rockumentary': { id: 'rockumentary', name: '搖滾紀錄片', desc: '在有電影製片廠的城市巡演觀光加倍。', filmMult: 2 },
  'surf-band': { id: 'surf-band', name: '衝浪樂團', desc: '在沿海城市巡演觀光加倍。', coastalMult: 2 },
  'reggae': { id: 'reggae', name: '雷鬼', desc: '在雨林城市巡演觀光加倍。', jungleMult: 2 },
  'curse': { id: 'curse', name: '詛咒', desc: '巡演使目標文明忠誠度下降。', loyaltyHit: 25 }
};
civ.ROCK_BAND_PROMOTIONS = ROCK_BAND_PROMOTIONS;

civ.canFormRockBand = function (game, pid) {
  ensureGame(game);
  var player = playerById(game, pid);
  if (!player) return { ok: false, reason: '找不到玩家' };
  ensurePlayerReligion(player);
  var bands = (game.units || []).filter(function (u) {
    return u && String(u.owner) === String(pid) && u.type === 'rock-band';
  }).length;
  if (bands >= MAX_ROCK_BANDS) return { ok: false, reason: '搖滾樂團數量已達上限' };
  var cost = religiousUnitCost(game, player, 'rock-band');
  if (num(player.faith) < cost) return { ok: false, reason: '信仰不足（需要 ' + cost + '）', cost: cost };
  var lateGame = num(game.turn, 1) >= 150 ||
    (game.era && /modern|atomic|information|future/.test(String(game.era)));
  if (!lateGame && !game.allowEarlyRockBands) {
    return { ok: false, reason: '需要進入現代或更晚時代', cost: cost };
  }
  return { ok: true, cost: cost };
};

civ.formRockBand = function (game, pid, opts) {
  ensureGame(game);
  opts = opts || {};
  var check = civ.canFormRockBand(game, pid);
  if (!check.ok) return check;
  var player = playerById(game, pid);
  player.faith = round2(num(player.faith) - check.cost);
  var city = opts.cityId != null ? cityById(game, opts.cityId) : citiesOf(game, pid)[0];
  var unit = spawnReligiousUnit(game, player, 'rock-band', city);
  unit.name = opts.name || pickRandom(game, ['噶瑪蘭之聲', '雪山啤酒肚', '夜市少年', '颱風眼', '珍珠奶茶熱']);
  var promoPool = Object.keys(ROCK_BAND_PROMOTIONS);
  unit.promotions = [pickRandom(game, promoPool)];
  unit.level = 1;
  unit.tourismEarned = 0;
  logEvent(game, (player.name || ('玩家' + pid)) + ' 組成搖滾樂團「' + unit.name + '」', 'rock-band');
  return { ok: true, unit: unit, cost: check.cost };
};

civ.rockBandTour = function (game, unit, city) {
  ensureGame(game);
  unit = isObj(unit) ? unit : unitById(game, unit);
  city = isObj(city) ? city : cityById(game, city);
  if (!unit || unit.type !== 'rock-band') return { ok: false, reason: '需要搖滾樂團單位' };
  if (!city) return { ok: false, reason: '找不到城市' };
  if (num(unit.spreadCharges, 3) <= 0) return { ok: false, reason: '巡演次數已用盡' };
  var dist = hexDistance(unit, city);
  if (isFinite(dist) && dist > 1 && unit.q != null && city.q != null) {
    return { ok: false, reason: '距離太遠（需在城市 1 格內）', distance: dist };
  }
  var districts = asArray(city.districts).map(function (d) {
    return isObj(d) ? (d.type || d.id) : d;
  });
  var tourism = 500 + num(unit.level, 1) * 250;
  asArray(unit.promotions).forEach(function (p) {
    var pd = ROCK_BAND_PROMOTIONS[p];
    if (!pd) return;
    if (pd.theaterMult && districts.indexOf('theater-square') >= 0) tourism *= pd.theaterMult;
    if (pd.stadiumMult && districts.indexOf('entertainment') >= 0) tourism *= pd.stadiumMult;
    if (pd.filmMult && districts.indexOf('film-studio') >= 0) tourism *= pd.filmMult;
    if (pd.coastalMult && city.coastal) tourism *= pd.coastalMult;
    if (pd.jungleMult && city.jungle) tourism *= pd.jungleMult;
  });
  // 目標文明文化防禦（示意）：文化產出越高，觀光轉化越低
  var target = playerById(game, city.owner);
  var cultureDefense = target ? num(target.culturePerTurn, 20) : 20;
  var effective = Math.round(tourism * clamp(60 / (60 + cultureDefense), 0.25, 1));
  var owner = playerById(game, unit.owner);
  if (owner) {
    owner.tourism = num(owner.tourism) + effective;
    owner.culture = num(owner.culture) + Math.round(effective * 0.1);
  }
  unit.tourismEarned = num(unit.tourismEarned) + effective;
  unit.spreadCharges = num(unit.spreadCharges, 3) - 1;
  // 解散機率：等級越高越穩；獨立音樂在自由城市免解散
  var safe = city.isFreeCity && asArray(unit.promotions).indexOf('indie') >= 0;
  var disbandChance = safe ? 0 : clamp(0.5 - num(unit.level, 1) * 0.08, 0.05, 0.5);
  var disbanded = rngOf(game)() < disbandChance || unit.spreadCharges <= 0;
  if (!disbanded && rngOf(game)() < 0.5) {
    unit.level = num(unit.level, 1) + 1;
    var newPromo = pickRandom(game, Object.keys(ROCK_BAND_PROMOTIONS).filter(function (id) {
      return asArray(unit.promotions).indexOf(id) < 0;
    }));
    if (newPromo) unit.promotions.push(newPromo);
  }
  if (disbanded) removeUnit(game, unit);
  logEvent(game, '搖滾樂團「' + (unit.name || '未命名') + '」在' +
    (city.name || ('城市' + city.id)) + '巡演，獲得 ' + effective + ' 觀光', 'rock-band');
  return { ok: true, tourism: effective, rawTourism: Math.round(tourism),
    disbanded: disbanded, level: unit.level, chargesLeft: Math.max(0, unit.spreadCharges) };
};

civ.cultistRitual = function (game, unit, city) {
  ensureGame(game);
  unit = isObj(unit) ? unit : unitById(game, unit);
  city = isObj(city) ? city : cityById(game, city);
  if (!unit || unit.type !== 'cultist') return { ok: false, reason: '需要邪教徒單位' };
  if (!city) return { ok: false, reason: '找不到城市' };
  if (num(unit.spreadCharges, 3) <= 0) return { ok: false, reason: '儀式次數已用盡' };
  var dist = hexDistance(unit, city);
  if (isFinite(dist) && dist > 1 && unit.q != null && city.q != null) {
    return { ok: false, reason: '距離太遠（需在城市 1 格內）', distance: dist };
  }
  // 忠誠度打擊（示意模型）：人口越少、宜居越差，效果越強
  var hit = 20 + Math.max(0, 10 - num(city.pop, 5));
  if (city.loyalty != null) city.loyalty = clamp(num(city.loyalty, 100) - hit, 0, 100);
  else city.loyalty = clamp(100 - hit, 0, 100);
  var owner = playerById(game, unit.owner);
  if (owner) owner.faith = num(owner.faith) + 25;
  unit.spreadCharges = num(unit.spreadCharges, 3) - 1;
  var exhausted = unit.spreadCharges <= 0;
  if (exhausted) removeUnit(game, unit);
  logEvent(game, '邪教徒在' + (city.name || ('城市' + city.id)) +
    '舉行招募儀式，忠誠度下降（示意）', 'cultist');
  return { ok: true, loyaltyHit: hit, loyaltyAfter: city.loyalty,
    faithGained: 25, chargesLeft: Math.max(0, unit.spreadCharges), unitExhausted: exhausted };
};

/* ============================================================
 * 十三、報表與壓力視覺化資料
 * ============================================================ */

civ.pressureMap = function (game, relId) {
  ensureGame(game);
  var religion = civ.religionById(game, relId);
  var cities = (game.cities || []).filter(Boolean).map(function (city) {
    ensureCityReligion(city);
    var total = totalPressure(city);
    var pressure = num(city.religionPressure[String(relId)]);
    var f = civ.cityFollowers(city);
    var entry = f.byReligion[String(relId)];
    return {
      cityId: city.id, name: city.name || ('城市' + city.id),
      owner: city.owner, q: city.q, r: city.r, pop: num(city.pop, 1),
      pressure: round2(pressure),
      share: total > 0 ? round2(pressure / (total + baselinePressure(city))) : 0,
      followers: entry ? entry.followers : 0,
      isMajority: String(civ.cityMajorityReligion(city)) === String(relId),
      isHolyCity: religion ? String(religion.holyCityId) === String(city.id) : false,
      intensity: clamp(total > 0 ? pressure / (total + baselinePressure(city)) : 0, 0, 1)
    };
  });
  cities.sort(function (a, b) { return b.share - a.share || b.pressure - a.pressure; });
  return {
    religionId: relId, name: religion ? religion.name : String(relId),
    color: religion ? religion.color : '#888888',
    cities: cities,
    majorityCount: cities.filter(function (c) { return c.isMajority; }).length,
    totalFollowers: cities.reduce(function (s, c) { return s + c.followers; }, 0)
  };
};

civ.cityReligionDetail = function (game, city) {
  ensureGame(game);
  city = isObj(city) ? city : cityById(game, city);
  if (!city) return null;
  ensureCityReligion(city);
  var followers = civ.cityFollowers(city);
  var breakdown = Object.keys(followers.byReligion).map(function (key) {
    var rel = civ.religionById(game, key);
    var entry = followers.byReligion[key];
    return {
      religionId: entry.religionId, name: rel ? rel.name : key,
      icon: rel ? rel.icon : '🕯', color: rel ? rel.color : '#888888',
      followers: entry.followers, share: entry.share, pressure: entry.pressure,
      isMajority: String(followers.majority) === String(key),
      isHolyCity: rel ? String(rel.holyCityId) === String(city.id) : false
    };
  }).sort(function (a, b) { return b.pressure - a.pressure; });
  return {
    cityId: city.id, name: city.name || ('城市' + city.id), owner: city.owner,
    pop: followers.pop, atheist: followers.atheist,
    majority: followers.majority, breakdown: breakdown,
    yields: civ.cityReligionYields(game, city),
    pressureMultiplier: round2(cityPressureMultiplier(game, city, followers.majority))
  };
};

civ.religionReport = function (game, pid) {
  ensureGame(game);
  var lines = [];
  lines.push('=== 宗教報告（第 ' + num(game.turn, 1) + ' 回合）===');
  lines.push('宗教數量：' + game.religions.length + ' / ' + civ.maxReligions(game));
  if (pid != null) {
    var player = playerById(game, pid);
    if (player) {
      ensurePlayerReligion(player);
      var pantheon = pantheonById(player.pantheonId);
      lines.push('你的萬神殿：' + (pantheon ? pantheon.name + '（' + pantheon.desc + '）' : '尚未創立'));
      lines.push('信仰：' + Math.floor(num(player.faith)) +
        '（每回合 +' + civ.faithIncome(game, pid) + '）' +
        '　大先知點數：' + Math.floor(num(player.greatProphetPoints)) +
        '/' + PROPHET_POINTS_REQUIRED);
      var own = civ.playerReligion(game, pid);
      if (own) {
        lines.push('你的宗教：「' + own.name + '」' + own.icon +
          '（第 ' + own.foundedTurn + ' 回合創立）');
        civ.religionBeliefs(game, own).forEach(function (def) {
          var slotName = { founder: '創始人', follower: '信徒', worship: '崇拜', enhancer: '強化' }[def.slot];
          lines.push('　' + slotName + '信條：' + def.name + ' — ' + def.desc);
        });
        var fx = civ.beliefEffects(game, player);
        lines.push('　信條每回合產出：金幣 ' + fx.perTurn.gold + '、信仰 ' + fx.perTurn.faith +
          '、文化 ' + fx.perTurn.culture + '、科技 ' + fx.perTurn.science);
      } else {
        var can = civ.canFoundReligion(game, pid);
        lines.push(can.ok ? '你已可創立宗教！' : '尚無法創教：' + can.reason);
      }
      var threats = heresyThreats(game, pid);
      if (threats.length) {
        lines.push('異教威脅：');
        threats.slice(0, 3).forEach(function (t) {
          lines.push('　' + (t.city.name || ('城市' + t.city.id)) +
            ' 異教壓力佔 ' + Math.round(t.foreignShare * 100) + '%');
        });
      }
    }
  }
  lines.push('--- 世界宗教 ---');
  if (!game.religions.length) lines.push('（尚無宗教被創立）');
  var progress = civ.religionVictoryProgress(game);
  (game.religions || []).forEach(function (religion) {
    var founder = playerById(game, religion.founderPid);
    var stats = religionStats(game, religion.id);
    var prog = progress.religions.filter(function (p) {
      return String(p.religionId) === String(religion.id);
    })[0];
    lines.push(religion.icon + ' 「' + religion.name + '」創始者：' +
      (founder ? (founder.name || ('玩家' + founder.id)) : religion.founderPid) +
      '　多數城市 ' + stats.majorityCities + ' 座、信徒 ' + stats.followers + ' 人' +
      (prog ? '、主導文明 ' + prog.dominantCount + '/' + prog.totalCivs : ''));
  });
  if (progress.winner) {
    lines.push('🏆 宗教勝利：「' + progress.winner.name + '」已主導所有文明');
  } else if (progress.leader) {
    lines.push('宗教勝利領先：「' + progress.leader.name + '」（主導 ' +
      progress.leader.dominantCount + '/' + progress.leader.totalCivs + ' 個文明）');
  }
  return lines.join('\n');
};

civ.religionSummaryData = function (game) {
  ensureGame(game);
  var progress = civ.religionVictoryProgress(game);
  return {
    turn: game.turn,
    maxReligions: civ.maxReligions(game),
    pantheonThreshold: pantheonThreshold(game),
    religions: (game.religions || []).map(function (religion) {
      var stats = religionStats(game, religion.id);
      var prog = progress.religions.filter(function (p) {
        return String(p.religionId) === String(religion.id);
      })[0];
      return {
        id: religion.id, name: religion.name, icon: religion.icon,
        color: religion.color, founderPid: religion.founderPid,
        foundedTurn: religion.foundedTurn, holyCityId: religion.holyCityId,
        beliefs: civ.religionBeliefs(game, religion).map(function (d) {
          return { slot: d.slot, id: d.id, name: d.name, desc: d.desc };
        }),
        majorityCities: stats.majorityCities, followers: stats.followers,
        dominantCivs: prog ? prog.dominantCount : 0,
        complete: civ.isReligionComplete(game, religion)
      };
    }),
    victory: progress
  };
};

/* ============================================================
 * 十四、序列化、驗證與修復（存檔相容）
 * ============================================================ */

civ.serializeReligion = function (game) {
  ensureGame(game);
  return {
    religions: (game.religions || []).map(function (r) {
      return {
        id: r.id, name: r.name, icon: r.icon, founderPid: r.founderPid,
        foundedTurn: r.foundedTurn, beliefs: Object.assign({}, r.beliefs),
        holyCityId: r.holyCityId, color: r.color, pantheonId: r.pantheonId || null
      };
    }),
    players: (game.players || []).map(function (p) {
      return {
        id: p.id, faith: num(p.faith), religionId: p.religionId || null,
        pantheonId: p.pantheonId || null,
        greatProphetPoints: num(p.greatProphetPoints),
        inquisitionLaunched: !!p.inquisitionLaunched,
        apostlesPurchased: num(p.apostlesPurchased),
        missionariesPurchased: num(p.missionariesPurchased),
        relics: num(p.relics)
      };
    }),
    cities: (game.cities || []).map(function (c) {
      ensureCityReligion(c);
      return {
        id: c.id, religionPressure: Object.assign({}, c.religionPressure),
        majorityReligion: c.majorityReligion
      };
    })
  };
};

civ.deserializeReligion = function (game, data) {
  ensureGame(game);
  if (!isObj(data)) return { ok: false, reason: '存檔資料不正確' };
  game.religions = asArray(data.religions).map(function (r) {
    return {
      id: r.id, name: r.name, icon: r.icon || '🕯', founderPid: r.founderPid,
      foundedTurn: r.foundedTurn, beliefs: Object.assign(
        { founder: null, follower: null, worship: null, enhancer: null }, r.beliefs),
      holyCityId: r.holyCityId, color: r.color || '#888888',
      pantheonId: r.pantheonId || null
    };
  });
  asArray(data.players).forEach(function (saved) {
    var player = playerById(game, saved.id);
    if (!player) return;
    player.faith = num(saved.faith);
    player.religionId = saved.religionId;
    player.pantheonId = saved.pantheonId;
    player.greatProphetPoints = num(saved.greatProphetPoints);
    player.inquisitionLaunched = !!saved.inquisitionLaunched;
    player.apostlesPurchased = num(saved.apostlesPurchased);
    player.missionariesPurchased = num(saved.missionariesPurchased);
    player.relics = num(saved.relics);
  });
  asArray(data.cities).forEach(function (saved) {
    var city = cityById(game, saved.id);
    if (!city) return;
    city.religionPressure = Object.assign({}, saved.religionPressure);
    recalcMajority(game, city);
  });
  return { ok: true, religions: game.religions.length };
};

civ.validateReligionState = function (game) {
  ensureGame(game);
  var problems = [];
  var beliefOwners = {};
  (game.religions || []).forEach(function (religion) {
    if (!religion.name) problems.push('宗教 ' + religion.id + ' 缺少名稱');
    if (!playerById(game, religion.founderPid)) {
      problems.push('宗教「' + religion.name + '」創始者不存在');
    }
    if (religion.holyCityId != null && !cityById(game, religion.holyCityId)) {
      problems.push('宗教「' + religion.name + '」聖城不存在');
    }
    Object.keys(religion.beliefs || {}).forEach(function (slot) {
      var beliefId = religion.beliefs[slot];
      if (!beliefId) return;
      if (beliefOwners[beliefId]) {
        problems.push('信條「' + beliefId + '」被多個宗教重複選取');
      }
      beliefOwners[beliefId] = religion.id;
      var def = beliefById(beliefId);
      if (!def) problems.push('信條「' + beliefId + '」找不到定義');
      else if (def.type && def.type !== slot) {
        problems.push('信條「' + def.name + '」槽位錯誤（' + slot + '）');
      }
    });
  });
  if (game.religions.length > civ.maxReligions(game)) {
    problems.push('宗教數量超過上限');
  }
  var pantheonOwners = {};
  (game.players || []).forEach(function (player) {
    if (player.pantheonId) {
      if (pantheonOwners[player.pantheonId]) {
        problems.push('萬神殿「' + player.pantheonId + '」被重複選取');
      }
      pantheonOwners[player.pantheonId] = player.id;
    }
    if (player.religionId != null && !civ.religionById(game, player.religionId)) {
      problems.push('玩家 ' + player.id + ' 的宗教不存在');
    }
    if (num(player.faith) < 0) problems.push('玩家 ' + player.id + ' 信仰為負數');
  });
  (game.cities || []).forEach(function (city) {
    ensureCityReligion(city);
    Object.keys(city.religionPressure).forEach(function (relId) {
      if (!civ.religionById(game, relId)) {
        problems.push('城市 ' + city.id + ' 有不存在宗教的壓力');
      }
      if (num(city.religionPressure[relId]) < 0) {
        problems.push('城市 ' + city.id + ' 壓力為負數');
      }
    });
    var expected = civ.cityMajorityReligion(city);
    if (String(expected) !== String(city.majorityReligion)) {
      problems.push('城市 ' + city.id + ' 多數宗教未同步');
    }
  });
  return { ok: problems.length === 0, problems: problems };
};

civ.repairReligionState = function (game) {
  ensureGame(game);
  var fixes = [];
  (game.cities || []).forEach(function (city) {
    ensureCityReligion(city);
    Object.keys(city.religionPressure).forEach(function (relId) {
      if (!civ.religionById(game, relId) || num(city.religionPressure[relId]) <= 0) {
        delete city.religionPressure[relId];
        fixes.push('清除城市 ' + city.id + ' 的無效壓力');
      }
    });
    var before = city.majorityReligion;
    recalcMajority(game, city);
    if (String(before) !== String(city.majorityReligion)) {
      fixes.push('同步城市 ' + city.id + ' 多數宗教');
    }
  });
  (game.players || []).forEach(function (player) {
    ensurePlayerReligion(player);
    if (num(player.faith) < 0) { player.faith = 0; fixes.push('玩家 ' + player.id + ' 信仰歸零'); }
    if (player.religionId != null && !civ.religionById(game, player.religionId)) {
      player.religionId = null;
      fixes.push('清除玩家 ' + player.id + ' 的無效宗教參照');
    }
  });
  return { ok: true, fixes: fixes };
};

/* ============================================================
 * 十五、進階工具：皈依預測、傳教路線、外交修正、大先知競逐
 * ============================================================ */

// 預測城市在目前壓力趨勢下幾回合後翻轉（不修改 game）
civ.forecastConversion = function (game, city, maxTurns) {
  ensureGame(game);
  city = isObj(city) ? city : cityById(game, city);
  if (!city) return null;
  maxTurns = maxTurns || 60;
  // 深複製最小狀態做模擬
  var sim = {
    turn: game.turn, players: game.players, religions: game.religions,
    units: [], log: [], nextIds: {}, religionFaithSettled: true,
    tradeRoutes: game.tradeRoutes,
    cities: (game.cities || []).map(function (c) {
      ensureCityReligion(c);
      return {
        id: c.id, name: c.name, owner: c.owner, q: c.q, r: c.r, pop: c.pop,
        districts: c.districts, buildings: c.buildings,
        religionPressure: Object.assign({}, c.religionPressure),
        majorityReligion: c.majorityReligion
      };
    })
  };
  var startMajority = civ.cityMajorityReligion(city);
  for (var t = 1; t <= maxTurns; t++) {
    civ.religionTurn(sim);
    var simCity = cityById(sim, city.id);
    var now = civ.cityMajorityReligion(simCity);
    if (String(now) !== String(startMajority) && now != null) {
      var rel = civ.religionById(game, now);
      return {
        cityId: city.id, willConvert: true, turns: t,
        from: startMajority, to: now, toName: rel ? rel.name : String(now)
      };
    }
  }
  return { cityId: city.id, willConvert: false, turns: null, from: startMajority, to: null };
};

// 為傳教單位規劃多站路線（貪婪最近鄰 + 目標價值）
civ.planMissionaryRoute = function (game, unit, maxStops) {
  ensureGame(game);
  unit = isObj(unit) ? unit : unitById(game, unit);
  if (!unit) return [];
  maxStops = maxStops || num(unit.spreadCharges, 3);
  var religion = civ.playerReligion(game, unit.owner);
  var relId = unit.religionId != null ? unit.religionId : (religion && religion.id);
  if (relId == null) return [];
  var remaining = (game.cities || []).filter(function (city) {
    return city && String(civ.cityMajorityReligion(city)) !== String(relId);
  });
  var route = [];
  var pos = { q: unit.q, r: unit.r };
  var charges = Math.min(maxStops, num(unit.spreadCharges, 3));
  while (route.length < charges && remaining.length) {
    var best = null;
    var bestScore = -Infinity;
    remaining.forEach(function (city) {
      var score = spreadTargetScore(game, unit.owner, relId, city, pos);
      if (score > bestScore) { bestScore = score; best = city; }
    });
    if (!best) break;
    route.push({
      cityId: best.id, name: best.name || ('城市' + best.id),
      q: best.q, r: best.r, score: bestScore,
      distanceFromPrev: Math.round(hexDistance(pos, best) * 10) / 10
    });
    pos = { q: best.q, r: best.r };
    remaining = remaining.filter(function (c) { return c !== best; });
  }
  return route;
};

// 宗教外交修正：同教友好、異教摩擦、聖城被佔的強烈敵意
civ.religionDiplomacyModifier = function (game, pidA, pidB) {
  ensureGame(game);
  var a = playerById(game, pidA);
  var b = playerById(game, pidB);
  if (!a || !b) return { modifier: 0, reasons: [] };
  var reasons = [];
  var modifier = 0;
  var domA = civ.dominantReligionOfCiv(game, pidA);
  var domB = civ.dominantReligionOfCiv(game, pidB);
  if (domA != null && domB != null) {
    if (String(domA) === String(domB)) {
      modifier += 6;
      reasons.push({ text: '信奉相同宗教', value: 6 });
    } else {
      modifier -= 4;
      reasons.push({ text: '信奉不同宗教', value: -4 });
    }
  }
  var relA = civ.playerReligion(game, pidA);
  var relB = civ.playerReligion(game, pidB);
  if (relA && domB != null && String(domB) === String(relA.id)) {
    modifier += 4;
    reasons.push({ text: '對方信奉你創立的宗教', value: 4 });
  }
  if (relB && domA != null && String(domA) === String(relB.id)) {
    modifier += 4;
    reasons.push({ text: '你信奉對方創立的宗教', value: 4 });
  }
  // 聖城被對方佔領
  [ [relA, pidB, '對方佔領你的聖城'], [relB, pidA, '你佔領對方的聖城'] ]
    .forEach(function (entry) {
      var rel = entry[0];
      if (!rel) return;
      var holyCity = cityById(game, rel.holyCityId);
      if (holyCity && String(holyCity.owner) === String(entry[1])) {
        modifier -= 12;
        reasons.push({ text: entry[2], value: -12 });
      }
    });
  // 對方傳教士在你境內活動（示意：以鄰近你城市的敵方傳教單位計）
  var foreignSpreaders = (game.units || []).filter(function (u) {
    if (!u || String(u.owner) !== String(pidB)) return false;
    if (u.type !== 'missionary' && u.type !== 'apostle') return false;
    return citiesOf(game, pidA).some(function (city) {
      return hexDistance(u, city) <= 2;
    });
  }).length;
  if (foreignSpreaders > 0) {
    var hit = -Math.min(8, foreignSpreaders * 2);
    modifier += hit;
    reasons.push({ text: '對方傳教單位在你境內活動', value: hit });
  }
  return { modifier: modifier, reasons: reasons };
};

// 大先知競逐狀態：各玩家點數進度與預估回合
civ.prophetRace = function (game) {
  ensureGame(game);
  var maxRel = civ.maxReligions(game);
  var remaining = Math.max(0, maxRel - game.religions.length);
  var contenders = (game.players || []).filter(function (p) {
    return p && !p.isCityState && !p.isBarbarian && !civ.playerReligion(game, p.id);
  }).map(function (p) {
    ensurePlayerReligion(p);
    var perTurn = 0;
    citiesOf(game, p.id).forEach(function (city) {
      if (hasHolySite(city)) perTurn += 1;
      holySiteBuildings(city).forEach(function (b) {
        if (b === 'shrine') perTurn += 1;
        if (b === 'temple') perTurn += 2;
      });
    });
    var points = num(p.greatProphetPoints);
    var needed = Math.max(0, PROPHET_POINTS_REQUIRED - points);
    return {
      playerId: p.id, name: p.name || ('玩家' + p.id),
      points: points, pointsPerTurn: perTurn,
      faith: num(p.faith),
      canBuyWithFaith: num(p.faith) >= PROPHET_FAITH_COST,
      estimatedTurns: perTurn > 0 ? Math.ceil(needed / perTurn) : null,
      hasHolySite: citiesOf(game, p.id).some(hasHolySite)
    };
  });
  contenders.sort(function (a, b) {
    var ea = a.estimatedTurns == null ? Infinity : a.estimatedTurns;
    var eb = b.estimatedTurns == null ? Infinity : b.estimatedTurns;
    return ea - eb || b.points - a.points;
  });
  return { remainingReligions: remaining, maxReligions: maxRel, contenders: contenders };
};

// 聖地相鄰加成估算（供城市規劃 UI）：讀地格鄰居資料，缺席時以城市欄位估
civ.holySiteAdjacencyEstimate = function (game, city, tile) {
  var bonus = 0;
  var detail = [];
  var neighbors = asArray(tile && tile.neighbors);
  if (neighbors.length) {
    neighbors.forEach(function (n) {
      if (!isObj(n)) return;
      var terrain = String(n.terrain || n.type || '').toLowerCase();
      if (terrain.indexOf('mountain') >= 0) { bonus += 1; detail.push('山脈 +1'); }
      if (n.naturalWonder || terrain.indexOf('wonder') >= 0) { bonus += 2; detail.push('自然奇觀 +2'); }
      if (terrain.indexOf('forest') >= 0 || terrain.indexOf('woods') >= 0) {
        bonus += 0.5; detail.push('森林 +0.5');
      }
      if (terrain.indexOf('rainforest') >= 0 || terrain.indexOf('jungle') >= 0) {
        bonus += 0.5; detail.push('雨林 +0.5');
      }
      if (n.district) { bonus += 0.5; detail.push('相鄰區域 +0.5'); }
    });
    return { bonus: Math.floor(bonus), detail: detail };
  }
  if (city && city.holySiteAdjacency != null) {
    return { bonus: num(city.holySiteAdjacency), detail: ['城市記錄值'] };
  }
  return { bonus: 0, detail: [] };
};

// 宗教單位維護與過期清理（回合結算輔助）
civ.religiousUnitsOf = function (game, pid) {
  ensureGame(game);
  return (game.units || []).filter(function (u) {
    return u && RELIGIOUS_UNITS[u.type] &&
      (pid == null || String(u.owner) === String(pid));
  }).map(function (u) {
    return {
      unitId: u.id, type: u.type,
      name: (RELIGIOUS_UNITS[u.type] || {}).name || u.type,
      owner: u.owner, religionId: u.religionId,
      spreadCharges: num(u.spreadCharges, 0), hp: num(u.hp, 100),
      strength: civ.religiousUnitStrength(game, u),
      promotions: asArray(u.promotions).slice()
    };
  });
};

civ.cleanupReligiousUnits = function (game) {
  ensureGame(game);
  var before = game.units.length;
  game.units = game.units.filter(function (u) {
    if (!u) return false;
    if (!RELIGIOUS_UNITS[u.type]) return true;
    if (num(u.hp, 100) <= 0) return false;
    if ((u.type === 'missionary' || u.type === 'apostle' ||
         u.type === 'inquisitor' || u.type === 'guru') &&
        num(u.spreadCharges, 1) <= 0) return false;
    return true;
  });
  return { removed: before - game.units.length };
};

// 初始化新局宗教狀態（供 civ 核心開局呼叫）
civ.initReligion = function (game) {
  ensureGame(game);
  if (!Array.isArray(game.religions)) game.religions = [];
  (game.players || []).forEach(ensurePlayerReligion);
  (game.cities || []).forEach(ensureCityReligion);
  return { ok: true, maxReligions: civ.maxReligions(game),
    pantheonThreshold: pantheonThreshold(game) };
};

})();
