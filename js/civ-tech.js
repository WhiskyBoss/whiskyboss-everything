/* WhiskyBoss Everything #1002 — 文明模組：科技／市政／政府政策／文化觀光／偉人／時代
 * Headless 純邏輯。資料優先讀 civ.TECHS/CIVICS/GOVERNMENTS/POLICIES/GREAT_PEOPLE
 * （呼叫時即時查詢，其他檔案晚載入亦可）；缺席時用本檔內建精簡樹。
 * 約定：game{turn,players,cities,units,log,settings,greatPeople}
 *       player{techs,civics,currentTech,researchProgress,currentCivic,civicProgress,
 *              government,policies,science,culture,faith,gold,tourism,
 *              visitingTourists,domesticTourists,greatPeoplePoints,eurekas,inspirations}
 *       city{id,owner,buildings,districts,pop}
 * cultureTurn 已含 civicTurn（文化進度＋觀光）；主迴圈擇一呼叫即可，勿兩者都呼叫。
 */
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
'use strict';
var civ = KOS.civ || (KOS.civ = {});

/* ---------------- 基礎工具 ---------------- */
function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function isArr(v) { return Array.isArray(v); }
function num(v, d) { var n = Number(v); return isFinite(n) ? n : (d || 0); }
function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
function round2(v) { return Math.round(v * 100) / 100; }
function ceil(v) { return Math.ceil(v); }
function keys(o) { return isObj(o) ? Object.keys(o) : []; }
function has(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k) && !!o[k]; }
function uniq(a) {
  var seen = {}, out = [];
  (a || []).forEach(function (x) { if (!seen[x]) { seen[x] = 1; out.push(x); } });
  return out;
}
function clone(v) {
  if (!v || typeof v !== 'object') return v;
  try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; }
}
function asArray(v) {
  if (isArr(v)) return v.slice();
  if (isObj(v)) return keys(v).map(function (k) {
    var x = v[k];
    if (isObj(x) && !x.id) { x = clone(x); x.id = k; }
    return x;
  });
  return [];
}
function byId(list) {
  var m = {};
  (list || []).forEach(function (x) { if (x && x.id) m[x.id] = x; });
  return m;
}
function sum(a, fn) {
  var s = 0;
  (a || []).forEach(function (x, i) { s += num(fn ? fn(x, i) : x, 0); });
  return s;
}
function log(game, player, text, kind) {
  var entry = { turn: game ? num(game.turn, 0) : 0, player: player ? player.id : null,
    kind: kind || 'info', text: text };
  if (game) {
    if (!isArr(game.log)) game.log = [];
    game.log.push(entry);
    if (game.log.length > 2000) game.log.splice(0, game.log.length - 2000);
  }
  if (typeof civ.onEvent === 'function') {
    try { civ.onEvent(game, player, entry); } catch (e) { /* 掛鉤錯誤不中斷模擬 */ }
  }
  return entry;
}
function notify(title, body) {
  if (typeof document === 'undefined') return;
  if (KOS && typeof KOS.notify === 'function') {
    try { KOS.notify(title, body); } catch (e) { /* 忽略 */ }
  }
}
function playerName(p) { return (p && (p.name || p.civName || p.id)) || '未知文明'; }

/* ---------------- 時代 ---------------- */
var ERAS = [
  { id: 'ancient', name: '遠古時代', short: '遠古' },
  { id: 'classical', name: '古典時代', short: '古典' },
  { id: 'medieval', name: '中世紀', short: '中古' },
  { id: 'renaissance', name: '文藝復興', short: '文藝復興' },
  { id: 'industrial', name: '工業時代', short: '工業' },
  { id: 'modern', name: '現代', short: '現代' },
  { id: 'atomic', name: '原子時代', short: '原子' },
  { id: 'information', name: '資訊時代', short: '資訊' },
  { id: 'future', name: '未來時代', short: '未來' }
];
civ.ERAS = civ.ERAS || ERAS;
function eraIndex(era) {
  if (typeof era === 'number' && isFinite(era)) return clamp(Math.floor(era), 0, ERAS.length - 1);
  if (typeof era === 'string') {
    for (var i = 0; i < ERAS.length; i++) {
      if (ERAS[i].id === era || ERAS[i].name === era || ERAS[i].short === era) return i;
    }
    var n = parseInt(era, 10);
    if (isFinite(n)) return clamp(n, 0, ERAS.length - 1);
  }
  return 0;
}
function eraName(idx) { return ERAS[clamp(eraIndex(idx), 0, ERAS.length - 1)].name; }
civ.eraIndex = eraIndex;
civ.eraName = eraName;

/* ---------------- 內建精簡科技樹（fallback） ----------------
 * unlocks 簡寫：u=單位 b=建築 d=區域 w=奇觀 i=改良 r=資源 a=能力
 * eureka：[類型, 門檻, 說明]，類型供 checkEurekas 自動判定。 */
function T(id, name, era, cost, pre, unlock, eur) {
  return { id: id, name: name, era: era, cost: cost, prereqs: pre,
    unlocksRaw: unlock || '', eurekaRaw: eur || null };
}
var FALLBACK_TECHS = [
  T('pottery', '陶器', 0, 25, [], 'b:granary', ['city', 1, '建立一座城市']),
  T('animal_husbandry', '畜牧', 0, 25, [], 'i:pasture,r:horses', ['resource', 1, '改良一處資源']),
  T('mining', '採礦', 0, 25, [], 'i:mine,r:copper', ['improvement', 1, '建造一處改良設施']),
  T('sailing', '航行', 0, 50, [], 'u:galley,i:fishing_boats', ['coastal', 1, '擁有一座沿海城市']),
  T('astrology', '占星術', 0, 50, [], 'd:holy_site,w:stonehenge', ['natural_wonder', 1, '發現一處自然奇觀']),
  T('irrigation', '灌溉', 0, 50, ['pottery'], 'i:farm,r:rice', ['farm', 1, '建造一座農場']),
  T('writing', '文字', 0, 50, ['pottery'], 'd:campus,b:library', ['meet', 1, '遇見另一個文明']),
  T('archery', '弓術', 0, 50, ['animal_husbandry'], 'u:archer', ['kill_ranged', 1, '以遠程單位擊殺敵軍']),
  T('masonry', '石工', 0, 80, ['mining'], 'b:ancient_walls,w:pyramids,i:quarry', ['quarry', 1, '建造一座採石場']),
  T('bronze_working', '青銅器', 0, 80, ['mining'], 'u:spearman,d:encampment,r:iron', ['barbarian', 3, '擊殺三名蠻族']),
  T('wheel', '車輪', 0, 80, ['mining'], 'u:heavy_chariot,i:road', ['mine', 1, '建造一座礦場']),
  T('celestial_navigation', '天文導航', 1, 120, ['sailing', 'astrology'], 'u:quadrireme,d:harbor', ['harbor', 1, '建造一座港口區域']),
  T('currency', '貨幣', 1, 120, ['writing'], 'd:commercial_hub,b:market', ['trade_route', 1, '建立一條貿易路線']),
  T('horseback_riding', '騎術', 1, 120, ['animal_husbandry', 'archery'], 'u:horseman,b:stable', ['pasture', 1, '建造一座牧場']),
  T('iron_working', '鐵器', 1, 120, ['bronze_working'], 'u:swordsman,b:barracks', ['iron_mine', 1, '建造一座鐵礦場']),
  T('shipbuilding', '造船', 1, 200, ['sailing'], 'u:embark,b:lighthouse', ['galley', 2, '擁有兩艘槳帆船']),
  T('mathematics', '數學', 1, 200, ['currency'], 'u:catapult,d:industrial_zone', ['campus', 3, '擁有三座學院區域']),
  T('construction', '建築工程', 1, 200, ['masonry', 'horseback_riding'], 'u:military_engineer,i:bridge', ['watermill', 1, '建造一座水車坊']),
  T('engineering', '工程學', 1, 200, ['wheel'], 'u:siege_tower,b:aqueduct', ['pop', 6, '擁有一座人口 6 的城市']),
  T('military_tactics', '軍事戰術', 2, 275, ['mathematics'], 'u:pikeman', ['kill', 5, '擊殺五個敵方單位']),
  T('apprenticeship', '學徒制', 2, 275, ['currency', 'horseback_riding'], 'b:workshop,i:mine_bonus', ['mine', 3, '建造三座礦場']),
  T('machinery', '機械', 2, 275, ['engineering'], 'u:crossbowman,b:watermill', ['archer', 3, '擁有三名弓箭手']),
  T('education', '教育', 2, 335, ['mathematics', 'writing'], 'b:university', ['great_scientist', 1, '招募一位大科學家']),
  T('stirrups', '馬鐙', 2, 335, ['horseback_riding'], 'u:knight', ['feudalism', 1, '採用封建主義市政']),
  T('military_engineering', '軍事工程', 2, 335, ['construction'], 'b:armory,w:alhamra', ['walls', 2, '建造兩道城牆']),
  T('castles', '城堡', 2, 390, ['construction'], 'b:medieval_walls,u:spy', ['government', 1, '更換一次政府']),
  T('cartography', '製圖學', 3, 490, ['shipbuilding', 'celestial_navigation'], 'u:caravel', ['harbor', 2, '建造兩座港口']),
  T('mass_production', '量產', 3, 490, ['shipbuilding', 'education'], 'b:shipyard', ['production', 30, '單城產能達 30']),
  T('banking', '銀行業', 3, 490, ['education', 'currency'], 'b:bank', ['gold', 500, '國庫累積 500 金幣']),
  T('gunpowder', '火藥', 3, 550, ['apprenticeship', 'machinery'], 'u:musketman,b:armory2', ['armory', 1, '建造一座軍械庫']),
  T('printing', '印刷術', 3, 550, ['machinery'], 'b:printing_house', ['university', 2, '建造兩所大學']),
  T('square_rigging', '橫帆索具', 3, 660, ['cartography'], 'u:frigate', ['caravel', 1, '擁有一艘輕快帆船']),
  T('astronomy', '天文學', 3, 660, ['education'], 'b:observatory,w:great_library2', ['mountain', 1, '在山旁建造學院']),
  T('metal_casting', '金屬鑄造', 3, 660, ['gunpowder'], 'u:bombard,b:foundry', ['workshop', 2, '建造兩座工坊']),
  T('siege_tactics', '攻城戰術', 3, 660, ['castles', 'gunpowder'], 'u:bombard_corps', ['bombard', 1, '擁有一門射石炮']),
  T('industrialization', '工業化', 4, 845, ['mass_production', 'square_rigging'], 'b:factory,r:coal', ['workshop', 3, '建造三座工坊']),
  T('scientific_theory', '科學理論', 4, 845, ['astronomy', 'banking'], 'b:research_lab', ['university', 3, '建造三所大學']),
  T('ballistics', '彈道學', 4, 845, ['metal_casting'], 'u:field_cannon,b:military_academy', ['fort', 2, '建造兩座堡壘']),
  T('military_science', '軍事科學', 4, 845, ['siege_tactics'], 'u:cavalry', ['knight', 2, '擁有兩名騎士']),
  T('steam_power', '蒸汽動力', 4, 845, ['industrialization'], 'u:ironclad,i:railroad', ['shipyard', 2, '建造兩座造船廠']),
  T('sanitation', '衛生', 4, 845, ['scientific_theory'], 'b:sewer', ['pop', 10, '擁有一座人口 10 的城市']),
  T('economics', '經濟學', 4, 845, ['metal_casting', 'banking'], 'b:stock_exchange', ['bank', 2, '建造兩間銀行']),
  T('rifling', '膛線', 4, 970, ['ballistics'], 'u:infantry', ['musketman', 2, '擁有兩名火槍手']),
  T('flight', '飛行', 5, 1250, ['industrialization', 'scientific_theory'], 'u:biplane,d:aerodrome', ['factory', 1, '建造一座工廠']),
  T('replaceable_parts', '可替換零件', 5, 1250, ['economics'], 'u:line_infantry', ['factory', 2, '建造兩座工廠']),
  T('steel', '鋼鐵', 5, 1250, ['steam_power'], 'u:battleship,b:steel_mill', ['ironclad', 2, '擁有兩艘鐵甲艦']),
  T('refining', '精煉', 5, 1250, ['steam_power'], 'r:oil,b:oil_well', ['coal', 1, '改良一處煤礦']),
  T('electricity', '電力', 5, 1250, ['industrialization'], 'b:power_plant,u:submarine', ['stock_exchange', 2, '建造兩座證券交易所']),
  T('radio', '無線電', 5, 1250, ['electricity'], 'b:broadcast_center', ['power_plant', 1, '建造一座發電廠']),
  T('chemistry', '化學', 5, 1250, ['scientific_theory'], 'b:research_lab2', ['great_scientist', 2, '招募兩位大科學家']),
  T('combustion', '內燃機', 5, 1480, ['steel', 'rifling'], 'u:tank', ['oil', 1, '改良一處油田']),
  T('advanced_flight', '進階飛行', 6, 1480, ['flight'], 'u:fighter,b:hangar', ['biplane', 2, '擁有兩架雙翼機']),
  T('rocketry', '火箭學', 6, 1480, ['radio', 'chemistry'], 'd:spaceport,u:rocket_artillery', ['university', 4, '建造四所大學']),
  T('advanced_ballistics', '進階彈道學', 6, 1480, ['replaceable_parts'], 'u:machine_gun', ['infantry', 2, '擁有兩名步兵']),
  T('combined_arms', '諸兵種合成', 6, 1480, ['steel', 'combustion'], 'u:destroyer', ['tank', 1, '擁有一輛坦克']),
  T('plastics', '塑膠', 6, 1480, ['combustion'], 'b:research_lab3', ['oil_well', 1, '建造一口油井']),
  T('nuclear_fission', '核分裂', 6, 1740, ['combined_arms', 'advanced_ballistics'], 'u:atomic_bomb,r:uranium', ['research_lab', 1, '建造一座研究實驗室']),
  T('computers', '電腦', 7, 1740, ['radio', 'plastics'], 'b:research_lab4,a:tourism_double', ['broadcast_center', 1, '建造一座廣播中心']),
  T('telecommunications', '電信', 7, 1740, ['computers'], 'b:research_lab5', ['spy', 1, '擁有一名間諜']),
  T('satellites', '衛星', 7, 1740, ['rocketry', 'advanced_flight'], 'a:map_reveal', ['spaceport', 1, '建造一座太空港']),
  T('guidance_systems', '導引系統', 7, 1740, ['rocketry', 'advanced_ballistics'], 'u:missile_cruiser', ['rocket_artillery', 1, '擁有一門火箭炮']),
  T('lasers', '雷射', 7, 1740, ['nuclear_fission', 'computers'], 'u:modern_armor', ['uranium', 1, '改良一處鈾礦']),
  T('composites', '複合材料', 7, 1740, ['plastics', 'advanced_flight'], 'u:stealth_bomber', ['fighter', 2, '擁有兩架戰鬥機']),
  T('stealth_technology', '隱形技術', 7, 1740, ['composites', 'telecommunications'], 'u:jet_fighter', ['stealth_bomber', 1, '擁有一架隱形轟炸機']),
  T('robotics', '機器人學', 7, 1740, ['computers'], 'u:giant_death_robot', ['factory', 3, '建造三座工廠']),
  T('nanotechnology', '奈米科技', 7, 1740, ['composites'], 'b:research_lab6', ['great_scientist', 3, '招募三位大科學家']),
  T('nuclear_fusion', '核融合', 8, 2000, ['lasers', 'nanotechnology'], 'a:fusion', ['power_plant', 3, '建造三座發電廠']),
  T('future_tech', '未來科技', 8, 1500, ['nuclear_fusion', 'robotics', 'stealth_technology'],
    'a:score', ['future', 1, '進入未來時代'])
];

/* ---------------- 內建精簡市政樹（fallback） ----------------
 * unlocks 簡寫：p=政策 g=政府 b=建築 d=區域 w=奇觀 a=能力 */
function C(id, name, era, cost, pre, unlock, ins) {
  return { id: id, name: name, era: era, cost: cost, prereqs: pre,
    unlocksRaw: unlock || '', inspirationRaw: ins || null };
}
var FALLBACK_CIVICS = [
  C('code_of_laws', '法典', 0, 20, [], 'p:discipline,p:urban_planning', ['pop', 4, '首都人口達 4']),
  C('craftsmanship', '工藝', 0, 40, ['code_of_laws'], 'p:ilkum,p:agoge', ['improvement', 3, '建造三處改良設施']),
  C('foreign_trade', '對外貿易', 0, 40, ['code_of_laws'], 'p:caravansaries', ['meet', 1, '遇見另一個文明']),
  C('military_tradition', '軍事傳統', 0, 40, ['craftsmanship'], 'p:conscription', ['barbarian', 1, '清除一處蠻族營地']),
  C('state_workforce', '國家勞動力', 0, 70, ['craftsmanship'], 'p:corvee,w:pyramids_civic', ['district', 1, '建造一座特色區域']),
  C('early_empire', '早期帝國', 0, 70, ['foreign_trade'], 'p:colonization', ['pop', 6, '擁有一座人口 6 的城市']),
  C('mysticism', '神秘主義', 0, 70, ['foreign_trade'], 'p:revelation,w:oracle', ['pantheon', 1, '創立一個萬神殿']),
  C('political_philosophy', '政治哲學', 1, 110, ['state_workforce', 'early_empire', 'mysticism'],
    'g:autocracy,g:oligarchy,g:classical_republic', ['city', 3, '擁有三座城市']),
  C('drama_poetry', '戲劇與詩歌', 1, 110, ['political_philosophy'], 'd:theater_square,b:amphitheater', ['wonder', 1, '建造一座奇觀']),
  C('military_training', '軍事訓練', 1, 120, ['military_tradition'], 'p:professional_army', ['encampment', 1, '建造一座軍營區域']),
  C('defensive_tactics', '防禦戰術', 1, 120, ['military_training'], 'p:limestone', ['walls', 1, '建造一道城牆']),
  C('recorded_history', '成文歷史', 1, 120, ['political_philosophy'], 'p:charismatic_leader', ['campus', 2, '建造兩座學院']),
  C('theology', '神學', 1, 120, ['mysticism'], 'p:scripture,w:hagia_sophia', ['religion', 1, '創立一個宗教']),
  C('games_recreation', '遊戲與娛樂', 1, 120, ['defensive_tactics'], 'd:entertainment_complex', ['pop', 8, '擁有一座人口 8 的城市']),
  C('feudalism', '封建主義', 2, 275, ['defensive_tactics', 'games_recreation'],
    'p:serfdom,p:feudal_contract', ['farm', 6, '建造六座農場']),
  C('civil_service', '文官制度', 2, 275, ['recorded_history', 'theology'],
    'p:meritocracy', ['city', 5, '擁有五座城市']),
  C('mercantilism', '重商主義', 2, 335, ['feudalism'], 'p:merchant_confederation', ['trade_route', 2, '建立兩條貿易路線']),
  C('medieval_faires', '中世紀市集', 2, 335, ['feudalism'], 'p:traveling_merchants', ['market', 2, '建造兩座市場']),
  C('guilds', '行會', 2, 335, ['feudalism'], 'p:craftsmen', ['workshop', 2, '建造兩座工坊']),
  C('divine_right', '君權神授', 2, 335, ['theology', 'civil_service'],
    'g:monarchy,w:mont_saint_michel', ['temple', 2, '建造兩座神廟']),
  C('exploration', '探索', 3, 490, ['medieval_faires', 'guilds'],
    'g:merchant_republic,p:colonial_offices', ['caravel', 1, '擁有一艘輕快帆船']),
  C('humanism', '人文主義', 3, 490, ['civil_service', 'medieval_faires'],
    'p:free_market,p:literary_tradition', ['great_artist', 1, '招募一位大藝術家']),
  C('diplomatic_service', '外交事務', 3, 490, ['civil_service'], 'p:diplomatic_league', ['meet', 3, '遇見三個文明']),
  C('reformed_church', '宗教改革', 3, 490, ['divine_right'], 'p:religious_orders', ['religion_spread', 1, '將宗教傳入另一文明']),
  C('the_enlightenment', '啟蒙運動', 3, 550, ['humanism', 'diplomatic_service'],
    'p:free_inquiry,p:liberalism', ['university', 3, '建造三所大學']),
  C('colonialism', '殖民主義', 3, 550, ['exploration'], 'p:colonial_taxes', ['city_other_continent', 1, '在另一大陸建立城市']),
  C('civil_engineering', '土木工程', 3, 550, ['guilds', 'divine_right'], 'p:public_works', ['pop', 10, '擁有一座人口 10 的城市']),
  C('nationalism', '民族主義', 4, 715, ['the_enlightenment', 'colonialism'],
    'p:national_identity,a:corps', ['war', 1, '向另一個文明宣戰']),
  C('opera_ballet', '歌劇與芭蕾', 4, 715, ['humanism'], 'b:art_museum', ['theater_square', 2, '建造兩座劇院廣場']),
  C('natural_history', '自然史', 4, 715, ['colonialism'], 'b:archaeological_museum', ['wonder', 2, '建造兩座奇觀']),
  C('urbanization', '都市化', 4, 715, ['civil_engineering'], 'd:neighborhood', ['pop', 15, '擁有一座人口 15 的城市']),
  C('scorched_earth', '焦土政策', 4, 715, ['nationalism'], 'p:total_war', ['war', 2, '與兩個文明交戰']),
  C('conservation', '保育', 4, 715, ['natural_history'], 'p:naturalist', ['national_park', 1, '建立一座國家公園']),
  C('mass_media', '大眾媒體', 5, 920, ['opera_ballet', 'natural_history'],
    'p:propaganda,b:broadcast_center_civic', ['broadcast_center', 1, '建造一座廣播中心']),
  C('mobilization', '動員', 5, 920, ['nationalism', 'urbanization'],
    'p:levy_en_masse', ['army', 10, '擁有一支十單位的軍隊']),
  C('capitalism', '資本主義', 5, 920, ['mass_media'], 'p:laissez_faire', ['stock_exchange', 2, '建造兩座證券交易所']),
  C('ideology', '意識形態', 5, 920, ['mass_media', 'mobilization'],
    'g:democracy,g:communism,g:fascism', ['factory', 3, '建造三座工廠']),
  C('suffrage', '普選權', 5, 920, ['ideology'], 'p:new_deal', ['pop', 20, '擁有一座人口 20 的城市']),
  C('totalitarianism', '極權主義', 5, 920, ['ideology'], 'p:five_year_plan', ['encampment', 3, '建造三座軍營']),
  C('class_struggle', '階級鬥爭', 5, 920, ['ideology'], 'p:collectivization', ['farm', 10, '建造十座農場']),
  C('cold_war', '冷戰', 6, 1235, ['ideology', 'suffrage'], 'p:containment', ['spy', 1, '擁有一名間諜']),
  C('professional_sports', '職業運動', 6, 1235, ['mass_media'], 'b:stadium', ['entertainment_complex', 2, '建造兩座娛樂中心']),
  C('rapid_deployment', '快速部署', 6, 1235, ['mobilization'], 'p:rapid_deployment_policy', ['aerodrome', 1, '建造一座機場']),
  C('space_race', '太空競賽', 6, 1235, ['cold_war'], 'p:space_agency', ['spaceport', 1, '建造一座太空港']),
  C('globalization', '全球化', 7, 1235, ['cold_war', 'capitalism'],
    'g:corporate_libertarianism,p:ecommerce', ['trade_route', 5, '建立五條貿易路線']),
  C('social_media', '社群媒體', 7, 1235, ['globalization'], 'g:digital_democracy,p:online_communities', ['broadcast_center', 3, '建造三座廣播中心']),
  C('near_future_governance', '近未來治理', 7, 1235, ['globalization', 'social_media'],
    'g:synthetic_technocracy', ['research_lab', 2, '建造兩座研究實驗室']),
  C('future_civic', '未來市政', 8, 1200, ['near_future_governance', 'space_race'],
    'a:score', ['future', 1, '進入未來時代'])
];

/* ---------------- 內建政府（fallback） ----------------
 * slots：military/economic/diplomatic/wildcard；legacy 為執政累積的遺產加成。 */
function G(id, name, tier, era, civic, slots, bonus, legacy) {
  return { id: id, name: name, tier: tier, era: era, prereqCivic: civic,
    slots: { military: slots[0], economic: slots[1], diplomatic: slots[2], wildcard: slots[3] },
    bonus: bonus || {}, legacy: legacy || {} };
}
var FALLBACK_GOVERNMENTS = [
  G('chiefdom', '酋邦', 0, 0, null, [1, 1, 0, 0], {}, {}),
  G('autocracy', '獨裁政體', 1, 1, 'political_philosophy', [2, 1, 0, 1],
    { capitalYieldPercent: 10, wonderProductionPercent: 10 },
    { type: 'wonderProductionPercent', perTurn: 0.1, desc: '奇觀產能' }),
  G('oligarchy', '寡頭政體', 1, 1, 'political_philosophy', [1, 1, 1, 1],
    { combatStrength: 4, unitExperiencePercent: 20 },
    { type: 'combatStrength', perTurn: 0.04, desc: '單位戰鬥力' }),
  G('classical_republic', '古典共和', 1, 1, 'political_philosophy', [0, 2, 1, 1],
    { amenity: 1, housing: 1, greatPersonPercent: 15 },
    { type: 'greatPersonPercent', perTurn: 0.15, desc: '偉人點數' }),
  G('monarchy', '君主制', 2, 2, 'divine_right', [3, 1, 1, 1],
    { housing: 2, wallProductionPercent: 20 },
    { type: 'housing', perTurn: 0.02, desc: '住房' }),
  G('merchant_republic', '商業共和', 2, 3, 'exploration', [1, 2, 1, 2],
    { goldPercent: 15, tradeRouteGold: 2 },
    { type: 'goldPercent', perTurn: 0.15, desc: '金幣產出' }),
  G('theocracy', '神權政體', 2, 2, 'divine_right', [2, 1, 1, 2],
    { faithPercent: 15, religiousUnitDiscountPercent: 15 },
    { type: 'faithPercent', perTurn: 0.15, desc: '信仰產出' }),
  G('democracy', '民主政體', 3, 5, 'ideology', [1, 3, 2, 2],
    { tradeRouteGold: 4, amenity: 1, districtDiscountPercent: 15 },
    { type: 'tradeRouteGold', perTurn: 0.04, desc: '貿易路線金幣' }),
  G('communism', '共產主義', 3, 5, 'ideology', [3, 3, 1, 1],
    { productionPercent: 10, sciencePercent: 10 },
    { type: 'productionPercent', perTurn: 0.1, desc: '產能' }),
  G('fascism', '法西斯主義', 3, 5, 'ideology', [4, 1, 1, 2],
    { combatStrength: 5, unitProductionPercent: 50 },
    { type: 'combatStrength', perTurn: 0.05, desc: '單位戰鬥力' }),
  G('corporate_libertarianism', '企業自由主義', 4, 7, 'globalization', [2, 4, 1, 3],
    { goldPercent: 20, tourismPercent: 10 },
    { type: 'goldPercent', perTurn: 0.2, desc: '金幣產出' }),
  G('digital_democracy', '數位民主', 4, 7, 'social_media', [1, 3, 3, 3],
    { sciencePercent: 10, culturePercent: 10, amenity: 2 },
    { type: 'culturePercent', perTurn: 0.1, desc: '文化產出' }),
  G('synthetic_technocracy', '合成技術官僚', 4, 7, 'near_future_governance', [3, 2, 2, 3],
    { sciencePercent: 20, productionPercent: 10 },
    { type: 'sciencePercent', perTurn: 0.2, desc: '科學產出' })
];

/* ---------------- 內建政策（fallback） ----------------
 * type: military/economic/diplomatic/wildcard/dark/golden
 * effects 數值鍵由 policyEffects 彙總；*Percent 為百分比加成。 */
function P(id, name, type, civic, effects, desc, obsolete) {
  return { id: id, name: name, type: type, prereqCivic: civic,
    effects: effects || {}, desc: desc || '', obsoletedBy: obsolete || null };
}
var FALLBACK_POLICIES = [
  P('discipline', '紀律', 'military', 'code_of_laws', { combatVsBarbarian: 5 }, '對蠻族戰鬥力 +5'),
  P('urban_planning', '都市規劃', 'economic', 'code_of_laws', { cityProduction: 1 }, '每座城市產能 +1'),
  P('ilkum', '伊爾庫姆', 'economic', 'craftsmanship', { builderProductionPercent: 30 }, '建造者產能 +30%'),
  P('agoge', '阿戈革', 'military', 'craftsmanship', { meleeProductionPercent: 50, rangedProductionPercent: 50 }, '近戰與遠程單位產能 +50%'),
  P('caravansaries', '商隊驛站', 'economic', 'foreign_trade', { tradeRouteGold: 2 }, '貿易路線金幣 +2'),
  P('conscription', '徵兵制', 'military', 'military_tradition', { unitMaintenanceDiscount: 1 }, '單位維護費 -1'),
  P('corvee', '勞役', 'economic', 'state_workforce', { wonderProductionPercent: 15 }, '奇觀產能 +15%', 'divine_right'),
  P('colonization', '殖民', 'economic', 'early_empire', { settlerProductionPercent: 50 }, '開拓者產能 +50%'),
  P('revelation', '啟示', 'wildcard', 'mysticism', { greatProphetPoints: 2 }, '大預言家點數 +2'),
  P('charismatic_leader', '魅力領袖', 'diplomatic', 'recorded_history', { influencePoints: 2 }, '影響力點數 +2'),
  P('scripture', '經文', 'wildcard', 'theology', { religiousPressurePercent: 50 }, '宗教壓力 +50%'),
  P('professional_army', '職業軍隊', 'military', 'military_training', { upgradeDiscountPercent: 50 }, '升級費用 -50%'),
  P('limestone', '石灰岩', 'military', 'defensive_tactics', { wallProductionPercent: 100 }, '城牆產能 +100%'),
  P('serfdom', '農奴制', 'economic', 'feudalism', { builderCharges: 2 }, '建造者使用次數 +2'),
  P('feudal_contract', '封建契約', 'military', 'feudalism', { meleeProductionPercent: 50 }, '近戰單位產能 +50%'),
  P('meritocracy', '菁英統治', 'wildcard', 'civil_service', { districtCulture: 1 }, '特色區域文化 +1'),
  P('merchant_confederation', '商人聯盟', 'economic', 'mercantilism', { tradeRouteGold: 1, tradeRouteScience: 1, tradeRouteCulture: 1 }, '貿易路線各產出 +1'),
  P('traveling_merchants', '旅行商人', 'economic', 'medieval_faires', { goldPercent: 10 }, '金幣產出 +10%'),
  P('craftsmen', '工匠', 'economic', 'guilds', { strategicProductionPercent: 100 }, '戰略資源產能 +100%'),
  P('colonial_offices', '殖民地辦公室', 'economic', 'exploration', { otherContinentGrowthPercent: 15, otherContinentLoyalty: 3 }, '異大陸城市成長與忠誠提升'),
  P('free_market', '自由市場', 'economic', 'humanism', { goldPercent: 15 }, '金幣產出 +15%'),
  P('literary_tradition', '文學傳統', 'wildcard', 'humanism', { greatWriterPoints: 2 }, '大作家點數 +2'),
  P('diplomatic_league', '外交聯盟', 'diplomatic', 'diplomatic_service', { envoyInfluencePercent: 100 }, '使節影響力翻倍'),
  P('religious_orders', '宗教修會', 'wildcard', 'reformed_church', { faithPercent: 10, religiousUnitDiscountPercent: 30 }, '信仰 +10%，宗教單位折扣'),
  P('free_inquiry', '自由探究', 'wildcard', 'the_enlightenment', { sciencePercent: 10 }, '科學產出 +10%'),
  P('liberalism', '自由主義', 'economic', 'the_enlightenment', { amenity: 1 }, '有區域的城市宜居度 +1'),
  P('colonial_taxes', '殖民地稅收', 'economic', 'colonialism', { otherContinentGoldPercent: 25 }, '異大陸城市金幣 +25%'),
  P('public_works', '公共工程', 'economic', 'civil_engineering', { builderProductionPercent: 30 }, '建造者產能 +30%'),
  P('national_identity', '民族認同', 'military', 'nationalism', { combatStrength: 2, warWearinessPercent: -25 }, '戰鬥力 +2，厭戰 -25%'),
  P('total_war', '總體戰', 'military', 'scorched_earth', { unitProductionPercent: 50 }, '軍事單位產能 +50%'),
  P('naturalist', '博物學家', 'wildcard', 'conservation', { tourismPercent: 10 }, '觀光 +10%'),
  P('propaganda', '宣傳', 'diplomatic', 'mass_media', { loyalty: 2, warWearinessPercent: -25 }, '忠誠 +2，厭戰 -25%'),
  P('levy_en_masse', '全民徵兵', 'military', 'mobilization', { unitMaintenanceDiscount: 2, upgradeDiscountPercent: 50 }, '維護費 -2，升級半價'),
  P('laissez_faire', '自由放任', 'economic', 'capitalism', { greatMerchantPoints: 2, goldPercent: 10 }, '大商人點數與金幣提升'),
  P('new_deal', '新政', 'economic', 'suffrage', { amenity: 1, housing: 2 }, '宜居度 +1，住房 +2'),
  P('five_year_plan', '五年計畫', 'economic', 'totalitarianism', { productionPercent: 10, sciencePercent: 10 }, '產能與科學 +10%'),
  P('collectivization', '集體化', 'economic', 'class_struggle', { foodPercent: 15 }, '食物產出 +15%'),
  P('containment', '圍堵', 'diplomatic', 'cold_war', { envoyInfluencePercent: 50, spyLevel: 1 }, '使節與間諜強化'),
  P('rapid_deployment_policy', '快速部署', 'military', 'rapid_deployment', { unitMovement: 1 }, '單位移動力 +1'),
  P('space_agency', '太空總署', 'wildcard', 'space_race', { spaceProductionPercent: 15 }, '太空計畫產能 +15%'),
  P('ecommerce', '電子商務', 'economic', 'globalization', { goldPercent: 20, productionPercent: 5 }, '金幣 +20%，產能 +5%'),
  P('online_communities', '線上社群', 'wildcard', 'social_media', { culturePercent: 10, tourismPercent: 10 }, '文化與觀光 +10%'),
  P('inspiration_policy', '靈感迸發', 'wildcard', 'drama_poetry', { greatArtistPoints: 2, greatMusicianPoints: 2 }, '大藝術家與大音樂家點數 +2'),
  P('god_king', '神王', 'wildcard', 'mysticism', { capitalFaith: 1, capitalGold: 1 }, '首都信仰與金幣 +1'),
  P('survey', '勘測', 'diplomatic', 'foreign_trade', { scoutExperiencePercent: 100 }, '偵察兵經驗翻倍'),
  P('strategic_air_force', '戰略空軍', 'military', 'rapid_deployment', { airProductionPercent: 50 }, '空軍單位產能 +50%'),
  P('international_space_agency', '國際太空總署', 'diplomatic', 'space_race', { sciencePercent: 10, spaceProductionPercent: 10 }, '科學與太空產能提升'),
  /* 黑暗時代政策：強力但有代價，僅黑暗時代特殊槽位可用 */
  P('isolationism', '孤立主義', 'dark', null, { domesticTradePercent: 50, internationalTradePercent: -100 }, '國內貿易強化，國際貿易歸零'),
  P('inquisition_dark', '宗教裁判', 'dark', null, { religiousCombat: 15, sciencePercent: -25 }, '宗教戰鬥強化，科學 -25%'),
  P('robber_barons', '強盜貴族', 'dark', null, { goldPercent: 25, amenity: -1 }, '金幣 +25%，宜居度 -1'),
  P('elite_forces', '菁英部隊', 'dark', null, { unitExperiencePercent: 100, unitProductionPercent: -25 }, '經驗翻倍，單位產能 -25%'),
  P('collective_activism', '集體行動主義', 'dark', null, { culturePercent: 20, goldPercent: -15 }, '文化 +20%，金幣 -15%'),
  /* 黃金時代政策：僅黃金／英雄時代特殊槽位可用 */
  P('monumentality', '紀念碑主義', 'golden', null, { settlerFaithDiscountPercent: 30, builderFaithDiscountPercent: 30 }, '以信仰購買開拓者與建造者折扣'),
  P('pen_brush_voice', '筆墨之聲', 'golden', null, { culturePercent: 15, greatWriterPoints: 2 }, '文化與大作家點數提升'),
  P('free_inquiry_golden', '自由探究（黃金）', 'golden', null, { sciencePercent: 15, greatScientistPoints: 2 }, '科學與大科學家點數提升'),
  P('heartbeat_of_steam', '蒸汽心跳', 'golden', null, { productionPercent: 15, greatEngineerPoints: 2 }, '產能與大工程師點數提升'),
  P('reform_the_coinage', '幣制改革', 'golden', null, { goldPercent: 20, tradeRouteGold: 2 }, '金幣與貿易收入提升'),
  P('to_arms', '武裝起來', 'golden', null, { unitProductionPercent: 25, combatStrength: 2 }, '單位產能與戰鬥力提升')
];

/* ---------------- 內建偉人（fallback） ----------------
 * effect.type 由 GREAT_PERSON_EFFECTS 註冊表執行。 */
function GP(id, name, type, era, effect, desc) {
  return { id: id, name: name, type: type, era: era, effect: effect, desc: desc || '' };
}
var GREAT_PERSON_TYPES = {
  general: '大將軍', admiral: '大海軍上將', engineer: '大工程師',
  merchant: '大商人', prophet: '大預言家', scientist: '大科學家',
  writer: '大作家', artist: '大藝術家', musician: '大音樂家'
};
var FALLBACK_GREAT_PEOPLE = [
  GP('gp_hannibal', '漢尼拔', 'general', 1, { type: 'unit', unit: 'general', eraScore: 2 }, '獲得大將軍單位'),
  GP('gp_sun_tzu', '孫子', 'general', 1, { type: 'eraScore', amount: 4, cultureBurst: 100 }, '時代分數與文化爆發'),
  GP('gp_caesar', '凱撒', 'general', 1, { type: 'goldBurst', amount: 400 }, '金幣爆發'),
  GP('gp_joan', '聖女貞德', 'general', 2, { type: 'faithBurst', amount: 300, eraScore: 3 }, '信仰爆發'),
  GP('gp_genghis', '成吉思汗', 'general', 2, { type: 'combatAura', amount: 5 }, '騎兵戰鬥光環'),
  GP('gp_napoleon', '拿破崙', 'general', 4, { type: 'unit', unit: 'general', eraScore: 3 }, '獲得大將軍單位'),
  GP('gp_patton', '巴頓', 'general', 6, { type: 'productionBurst', amount: 500 }, '產能爆發'),
  GP('gp_themistocles', '地米斯托克利', 'admiral', 1, { type: 'unit', unit: 'admiral', eraScore: 2 }, '獲得大海軍上將單位'),
  GP('gp_zheng_he', '鄭和', 'admiral', 3, { type: 'goldBurst', amount: 600, eraScore: 3 }, '金幣爆發'),
  GP('gp_nelson', '納爾遜', 'admiral', 4, { type: 'combatAura', amount: 5 }, '海軍戰鬥光環'),
  GP('gp_yamamoto', '山本五十六', 'admiral', 6, { type: 'unit', unit: 'admiral', eraScore: 3 }, '獲得大海軍上將單位'),
  GP('gp_imhotep', '印和闐', 'engineer', 0, { type: 'productionBurst', amount: 200 }, '奇觀產能爆發'),
  GP('gp_brunelleschi', '布魯內萊斯基', 'engineer', 3, { type: 'productionBurst', amount: 400 }, '奇觀產能爆發'),
  GP('gp_da_vinci_eng', '達文西', 'engineer', 3, { type: 'scienceBurst', amount: 300, cultureBurst: 200 }, '科學與文化爆發'),
  GP('gp_watt', '詹姆斯・瓦特', 'engineer', 4, { type: 'productionBurst', amount: 600 }, '產能爆發'),
  GP('gp_eiffel', '艾菲爾', 'engineer', 5, { type: 'productionBurst', amount: 900, tourism: 10 }, '產能爆發與觀光'),
  GP('gp_corbusier', '柯比意', 'engineer', 6, { type: 'housing', amount: 3, amenity: 2 }, '住房與宜居度'),
  GP('gp_zhang_qian', '張騫', 'merchant', 1, { type: 'goldBurst', amount: 300, eraScore: 2 }, '金幣爆發'),
  GP('gp_marco_polo', '馬可・波羅', 'merchant', 2, { type: 'tradeRoute', amount: 1, goldBurst: 300 }, '貿易路線 +1'),
  GP('gp_rockefeller', '洛克斐勒', 'merchant', 5, { type: 'goldBurst', amount: 1500 }, '金幣爆發'),
  GP('gp_jobs', '賈伯斯', 'merchant', 7, { type: 'scienceBurst', amount: 800, goldBurst: 800 }, '科學與金幣爆發'),
  GP('gp_moses', '摩西', 'prophet', 0, { type: 'foundReligion' }, '創立宗教'),
  GP('gp_buddha', '佛陀', 'prophet', 0, { type: 'foundReligion' }, '創立宗教'),
  GP('gp_confucius', '孔子', 'prophet', 1, { type: 'foundReligion', cultureBurst: 150 }, '創立宗教'),
  GP('gp_martin_luther', '馬丁・路德', 'prophet', 3, { type: 'faithBurst', amount: 600 }, '信仰爆發'),
  GP('gp_hypatia', '希帕蒂婭', 'scientist', 1, { type: 'scienceBurst', amount: 250, freeLibrary: true }, '科學爆發'),
  GP('gp_aryabhata', '阿耶波多', 'scientist', 1, { type: 'scienceBurst', amount: 200, eraScore: 2 }, '科學爆發'),
  GP('gp_newton', '牛頓', 'scientist', 3, { type: 'freeTech' }, '免費獲得一項科技'),
  GP('gp_darwin', '達爾文', 'scientist', 5, { type: 'scienceBurst', amount: 1000 }, '科學爆發'),
  GP('gp_einstein', '愛因斯坦', 'scientist', 6, { type: 'scienceBurst', amount: 1500, spaceProductionPercent: 10 }, '科學爆發'),
  GP('gp_turing', '圖靈', 'scientist', 6, { type: 'eurekaAll', count: 2 }, '觸發兩項尤里卡'),
  GP('gp_curie', '居禮夫人', 'scientist', 6, { type: 'scienceBurst', amount: 1200, eraScore: 3 }, '科學爆發'),
  GP('gp_sagan', '卡爾・薩根', 'scientist', 7, { type: 'spaceProductionBurst', amount: 1500 }, '太空計畫產能爆發'),
  GP('gp_homer', '荷馬', 'writer', 0, { type: 'greatWork', workType: 'writing', name: '伊利亞德' }, '偉大著作：伊利亞德'),
  GP('gp_li_bai', '李白', 'writer', 2, { type: 'greatWork', workType: 'writing', name: '將進酒' }, '偉大著作：將進酒'),
  GP('gp_shakespeare', '莎士比亞', 'writer', 3, { type: 'greatWork', workType: 'writing', name: '哈姆雷特' }, '偉大著作：哈姆雷特'),
  GP('gp_dickens', '狄更斯', 'writer', 4, { type: 'greatWork', workType: 'writing', name: '雙城記' }, '偉大著作：雙城記'),
  GP('gp_michelangelo', '米開朗基羅', 'artist', 3, { type: 'greatWork', workType: 'art', name: '創世紀' }, '偉大藝術品：創世紀'),
  GP('gp_rembrandt', '林布蘭', 'artist', 3, { type: 'greatWork', workType: 'art', name: '夜巡' }, '偉大藝術品：夜巡'),
  GP('gp_monet', '莫內', 'artist', 5, { type: 'greatWork', workType: 'art', name: '睡蓮' }, '偉大藝術品：睡蓮'),
  GP('gp_picasso', '畢卡索', 'artist', 6, { type: 'greatWork', workType: 'art', name: '格爾尼卡' }, '偉大藝術品：格爾尼卡'),
  GP('gp_bach', '巴哈', 'musician', 3, { type: 'greatWork', workType: 'music', name: '平均律' }, '偉大音樂：平均律'),
  GP('gp_beethoven', '貝多芬', 'musician', 4, { type: 'greatWork', workType: 'music', name: '第九號交響曲' }, '偉大音樂：第九號交響曲'),
  GP('gp_mozart', '莫札特', 'musician', 3, { type: 'greatWork', workType: 'music', name: '魔笛' }, '偉大音樂：魔笛'),
  GP('gp_armstrong', '路易・阿姆斯壯', 'musician', 6, { type: 'greatWork', workType: 'music', name: '多美好的世界' }, '偉大音樂')
];

/* 奇觀觀光（fallback 查表；其他模組有 civ.WONDERS 時優先） */
var FALLBACK_WONDER_TOURISM = {
  pyramids: 2, stonehenge: 2, oracle: 4, hanging_gardens: 2, colosseum: 4,
  great_library: 4, petra: 4, machu_picchu: 6, chichen_itza: 6,
  hagia_sophia: 6, mont_saint_michel: 8, alhamra: 6, forbidden_city: 8,
  taj_mahal: 10, eiffel_tower: 12, statue_of_liberty: 10, big_ben: 8,
  broadway: 12, sydney_opera_house: 14, christo_redentor: 12,
  golden_gate_bridge: 10, biosphere: 8, amundsen_scott: 6
};
/* 建築偉大作品槽位（fallback） */
var FALLBACK_WORK_SLOTS = {
  palace: { writing: 1 }, amphitheater: { writing: 1 },
  library: {}, temple: { relic: 1 }, art_museum: { art: 3 },
  archaeological_museum: { artifact: 3 }, broadcast_center: { music: 1 },
  cathedral: { religious_art: 1 }, bank: {}, stock_exchange: {}
};
var WORK_TOURISM = { writing: 4, art: 4, music: 6, artifact: 3, relic: 8, religious_art: 4 };
var WORK_CULTURE = { writing: 4, art: 3, music: 4, artifact: 3, relic: 4, religious_art: 3 };


/* ---------------- 資料正規化（呼叫時讀取，容忍多種外部格式） ---------------- */
var UNLOCK_KEYS = { u: 'units', b: 'buildings', d: 'districts', w: 'wonders',
  i: 'improvements', r: 'resources', p: 'policies', g: 'governments', a: 'abilities' };
function parseUnlocks(raw) {
  var out = { units: [], buildings: [], districts: [], wonders: [], improvements: [],
    resources: [], policies: [], governments: [], abilities: [] };
  if (!raw) return out;
  if (typeof raw === 'string') {
    raw.split(',').forEach(function (part) {
      var seg = part.trim().split(':');
      if (seg.length === 2 && UNLOCK_KEYS[seg[0]]) out[UNLOCK_KEYS[seg[0]]].push(seg[1]);
      else if (seg[0]) out.abilities.push(seg[0]);
    });
    return out;
  }
  if (isArr(raw)) { out.abilities = raw.slice(); return out; }
  if (isObj(raw)) {
    keys(out).forEach(function (k) { if (isArr(raw[k])) out[k] = raw[k].slice(); });
    /* 容忍單數鍵 unit/building/policy/government */
    var singular = { unit: 'units', building: 'buildings', district: 'districts',
      wonder: 'wonders', improvement: 'improvements', resource: 'resources',
      policy: 'policies', government: 'governments', ability: 'abilities' };
    keys(singular).forEach(function (k) {
      if (raw[k]) out[singular[k]] = out[singular[k]].concat(asArray(raw[k]).length ? asArray(raw[k]) : [raw[k]]);
    });
  }
  return out;
}
function parseBoost(raw, fallbackDesc) {
  if (!raw) return fallbackDesc ? { type: 'manual', threshold: 1, desc: fallbackDesc } : null;
  if (isArr(raw)) return { type: raw[0] || 'manual', threshold: num(raw[1], 1), desc: raw[2] || '' };
  if (typeof raw === 'string') return { type: 'manual', threshold: 1, desc: raw };
  if (isObj(raw)) return { type: raw.type || raw.kind || 'manual',
    threshold: num(raw.threshold != null ? raw.threshold : raw.count, 1),
    desc: raw.desc || raw.description || raw.text || '' };
  return null;
}
function normalizeNode(raw, kind) {
  if (!isObj(raw) || !raw.id) return null;
  var pre = raw.prereqs || raw.prerequisites || raw.requires || raw.pre || [];
  if (typeof pre === 'string') pre = [pre];
  var boostRaw = kind === 'tech'
    ? (raw.eurekaRaw || raw.eureka || raw.boost)
    : (raw.inspirationRaw || raw.inspiration || raw.boost);
  return {
    id: String(raw.id),
    name: raw.name || raw.title || String(raw.id),
    era: eraIndex(raw.era != null ? raw.era : 0),
    cost: Math.max(1, num(raw.cost != null ? raw.cost : raw.science, 50)),
    prereqs: uniq((pre || []).map(String)),
    unlocks: parseUnlocks(raw.unlocksRaw || raw.unlocks || raw.unlock),
    boost: parseBoost(boostRaw, raw.boostDesc),
    repeatable: !!raw.repeatable || /future_(tech|civic)/.test(String(raw.id)),
    desc: raw.desc || raw.description || '',
    raw: raw
  };
}
var _cache = { techs: null, civics: null, govs: null, policies: null, people: null,
  techSrc: null, civicSrc: null, govSrc: null, policySrc: null, peopleSrc: null };
function getTechs() {
  var src = civ.TECHS || civ.techs || null;
  if (_cache.techs && _cache.techSrc === src) return _cache.techs;
  var list = asArray(src).map(function (r) { return normalizeNode(r, 'tech'); }).filter(Boolean);
  if (!list.length) list = FALLBACK_TECHS.map(function (r) { return normalizeNode(r, 'tech'); });
  _cache.techs = list; _cache.techSrc = src;
  return list;
}
function getCivics() {
  var src = civ.CIVICS || civ.civics || null;
  if (_cache.civics && _cache.civicSrc === src) return _cache.civics;
  var list = asArray(src).map(function (r) { return normalizeNode(r, 'civic'); }).filter(Boolean);
  if (!list.length) list = FALLBACK_CIVICS.map(function (r) { return normalizeNode(r, 'civic'); });
  _cache.civics = list; _cache.civicSrc = src;
  return list;
}
function getGovernments() {
  var src = civ.GOVERNMENTS || civ.governments || null;
  if (_cache.govs && _cache.govSrc === src) return _cache.govs;
  var list = asArray(src).filter(isObj).map(function (r) {
    var slots = r.slots || {};
    return { id: String(r.id), name: r.name || String(r.id),
      tier: num(r.tier, 0), era: eraIndex(r.era || 0),
      prereqCivic: r.prereqCivic || r.civic || r.requiresCivic || null,
      slots: { military: num(slots.military, 0), economic: num(slots.economic, 0),
        diplomatic: num(slots.diplomatic, 0), wildcard: num(slots.wildcard, 0) },
      bonus: isObj(r.bonus) ? r.bonus : (isObj(r.effects) ? r.effects : {}),
      legacy: isObj(r.legacy) ? r.legacy : {}, raw: r };
  });
  if (!list.length) list = FALLBACK_GOVERNMENTS.slice();
  _cache.govs = list; _cache.govSrc = src;
  return list;
}
function getPolicies() {
  var src = civ.POLICIES || civ.policies || null;
  if (_cache.policies && _cache.policySrc === src) return _cache.policies;
  var list = asArray(src).filter(isObj).map(function (r) {
    return { id: String(r.id), name: r.name || String(r.id),
      type: r.type || r.slot || 'wildcard',
      prereqCivic: r.prereqCivic || r.civic || r.requiresCivic || null,
      effects: isObj(r.effects) ? r.effects : {},
      desc: r.desc || r.description || '',
      obsoletedBy: r.obsoletedBy || r.obsoleteBy || null,
      conflictsWith: isArr(r.conflictsWith) ? r.conflictsWith.slice() : [], raw: r };
  });
  if (!list.length) list = FALLBACK_POLICIES.slice();
  _cache.policies = list; _cache.policySrc = src;
  return list;
}
function getGreatPeople() {
  var src = civ.GREAT_PEOPLE || civ.greatPeopleData || null;
  if (_cache.people && _cache.peopleSrc === src) return _cache.people;
  var list = asArray(src).filter(isObj).map(function (r) {
    return { id: String(r.id), name: r.name || String(r.id),
      type: r.type || r.kind || 'scientist', era: eraIndex(r.era || 0),
      effect: isObj(r.effect) ? r.effect : { type: r.effectType || 'eraScore', amount: num(r.amount, 2) },
      desc: r.desc || r.description || '', raw: r };
  });
  if (!list.length) list = FALLBACK_GREAT_PEOPLE.slice();
  _cache.people = list; _cache.peopleSrc = src;
  return list;
}
civ.getTechs = getTechs;
civ.getCivics = getCivics;
civ.getGovernments = getGovernments;
civ.getPolicies = getPolicies;
civ.getGreatPeople = getGreatPeople;
civ.techById = function (id) { return byId(getTechs())[id] || null; };
civ.civicById = function (id) { return byId(getCivics())[id] || null; };
civ.governmentById = function (id) { return byId(getGovernments())[id] || null; };
civ.policyById = function (id) { return byId(getPolicies())[id] || null; };
civ.greatPersonById = function (id) { return byId(getGreatPeople())[id] || null; };

/* ---------------- 玩家／遊戲狀態補齊 ---------------- */
function ensurePlayer(player) {
  if (!isObj(player)) return player;
  if (!isObj(player.techs)) player.techs = {};
  if (!isObj(player.civics)) player.civics = {};
  if (!isObj(player.researchProgress)) player.researchProgress = {};
  if (!isObj(player.civicProgress)) player.civicProgress = {};
  if (!isArr(player.policies)) player.policies = [];
  if (!isObj(player.greatPeoplePoints)) player.greatPeoplePoints = {};
  if (!isObj(player.eurekas)) player.eurekas = {};
  if (!isObj(player.inspirations)) player.inspirations = {};
  if (!isArr(player.researchQueue)) player.researchQueue = [];
  if (!isArr(player.civicQueue)) player.civicQueue = [];
  if (!isArr(player.greatWorks)) player.greatWorks = [];
  if (!isArr(player.govHistory)) player.govHistory = [];
  if (!isObj(player.legacyBonuses)) player.legacyBonuses = {};
  if (!isObj(player.spaceProjects)) player.spaceProjects = {};
  if (!isArr(player.dedications)) player.dedications = [];
  if (player.currentTech === undefined) player.currentTech = null;
  if (player.currentCivic === undefined) player.currentCivic = null;
  if (!player.government) player.government = 'chiefdom';
  ['science', 'culture', 'faith', 'gold', 'tourism', 'visitingTourists',
   'domesticTourists', 'eraScore', 'lifetimeCulture', 'lifetimeTourism',
   'futureTechCount', 'futureCivicCount', 'anarchyTurns'].forEach(function (k) {
    if (typeof player[k] !== 'number' || !isFinite(player[k])) player[k] = num(player[k], 0);
  });
  if (!player.age) player.age = 'normal';
  return player;
}
function ensureGame(game) {
  if (!isObj(game)) return game;
  if (!isArr(game.players)) game.players = [];
  if (!isArr(game.cities)) game.cities = [];
  if (!isArr(game.units)) game.units = [];
  if (!isArr(game.log)) game.log = [];
  if (!isObj(game.settings)) game.settings = {};
  if (!isObj(game.greatPeople)) game.greatPeople = {};
  if (!isArr(game.greatPeople.claimed)) game.greatPeople.claimed = [];
  if (!isObj(game.greatPeople.points)) game.greatPeople.points = {};
  if (!isObj(game.greatPeople.passed)) game.greatPeople.passed = {};
  game.players.forEach(ensurePlayer);
  return game;
}
civ.ensurePlayer = ensurePlayer;
civ.ensureGame = ensureGame;
function playerCities(game, player) {
  if (!game || !player) return [];
  return (game.cities || []).filter(function (c) { return c && c.owner === player.id; });
}
function playerUnits(game, player) {
  if (!game || !player) return [];
  return (game.units || []).filter(function (u) { return u && u.owner === player.id; });
}
function cityHas(city, id) {
  if (!city) return false;
  var pools = [city.buildings, city.districts, city.wonders, city.improvements];
  for (var i = 0; i < pools.length; i++) {
    var p = pools[i];
    if (isArr(p) && p.indexOf(id) >= 0) return true;
    if (isObj(p) && p[id]) return true;
  }
  return false;
}
function countInCities(cities, id) {
  return cities.filter(function (c) { return cityHas(c, id); }).length;
}
function speedFactor(game) {
  var s = game && game.settings ? game.settings : {};
  var speed = s.speed || s.gameSpeed || 'standard';
  var table = { online: 0.5, quick: 0.67, standard: 1, epic: 1.5, marathon: 3 };
  if (typeof s.speedFactor === 'number') return clamp(s.speedFactor, 0.25, 4);
  return table[String(speed).toLowerCase()] || 1;
}
civ.speedFactor = speedFactor;

/* ---------------- 產出估算 ---------------- */
function yieldsFromHook(game, player) {
  if (typeof civ.playerYields === 'function') {
    try {
      var y = civ.playerYields(game, player);
      if (isObj(y)) return y;
    } catch (e) { /* 落回估算 */ }
  }
  return null;
}
function estimateYields(game, player) {
  ensurePlayer(player);
  var cities = playerCities(game, player);
  var pop = sum(cities, function (c) { return num(c.pop != null ? c.pop : c.population, 1); });
  var science = 1 + pop * 0.5;
  var culture = 1 + pop * 0.3;
  var faith = 0, gold = 0, production = 0;
  cities.forEach(function (c) {
    if (cityHas(c, 'campus')) science += 2;
    if (cityHas(c, 'library')) science += 2;
    if (cityHas(c, 'university')) science += 4;
    if (cityHas(c, 'research_lab') || cityHas(c, 'research_lab2')) science += 5;
    if (cityHas(c, 'theater_square')) culture += 2;
    if (cityHas(c, 'amphitheater')) culture += 2;
    if (cityHas(c, 'art_museum') || cityHas(c, 'archaeological_museum')) culture += 2;
    if (cityHas(c, 'broadcast_center')) culture += 4;
    if (cityHas(c, 'holy_site')) faith += 2;
    if (cityHas(c, 'shrine')) faith += 2;
    if (cityHas(c, 'temple')) faith += 4;
    if (cityHas(c, 'commercial_hub')) gold += 3;
    if (cityHas(c, 'market')) gold += 3;
    if (cityHas(c, 'bank')) gold += 5;
    if (cityHas(c, 'stock_exchange')) gold += 7;
    if (cityHas(c, 'industrial_zone')) production += 3;
    if (cityHas(c, 'workshop')) production += 2;
    if (cityHas(c, 'factory')) production += 4;
    if (cityHas(c, 'palace')) { science += 2; culture += 1; gold += 5; }
    /* 城市自帶產出欄位（其他模組可能寫入） */
    if (isObj(c.yields)) {
      science += num(c.yields.science, 0); culture += num(c.yields.culture, 0);
      faith += num(c.yields.faith, 0); gold += num(c.yields.gold, 0);
      production += num(c.yields.production, 0);
    }
  });
  /* 偉大作品文化 */
  culture += sum(allGreatWorks(game, player), function (w) {
    return WORK_CULTURE[w.type] || 2;
  });
  var fx = civ.policyEffects ? civ.policyEffects(player) : {};
  science *= 1 + num(fx.sciencePercent, 0) / 100;
  culture *= 1 + num(fx.culturePercent, 0) / 100;
  faith *= 1 + num(fx.faithPercent, 0) / 100;
  gold *= 1 + num(fx.goldPercent, 0) / 100;
  production *= 1 + num(fx.productionPercent, 0) / 100;
  if (player.anarchyTurns > 0) { science *= 0.5; culture *= 0.5; gold *= 0.5; }
  return { science: round2(Math.max(0, science)), culture: round2(Math.max(0, culture)),
    faith: round2(Math.max(0, faith)), gold: round2(gold),
    production: round2(Math.max(0, production)), population: pop, cities: cities.length,
    estimated: true };
}
function playerYields(game, player) {
  ensurePlayer(player);
  var hook = yieldsFromHook(game, player);
  if (hook) {
    return { science: num(hook.science, 0), culture: num(hook.culture, 0),
      faith: num(hook.faith, 0), gold: num(hook.gold, 0),
      production: num(hook.production, 0), tourism: num(hook.tourism, 0),
      estimated: false };
  }
  if (typeof player.sciencePerTurn === 'number' || typeof player.culturePerTurn === 'number') {
    var est = estimateYields(game, player);
    if (typeof player.sciencePerTurn === 'number') est.science = player.sciencePerTurn;
    if (typeof player.culturePerTurn === 'number') est.culture = player.culturePerTurn;
    return est;
  }
  return estimateYields(game, player);
}
civ.estimateYields = estimateYields;
civ.yieldsFor = playerYields;
function sciencePerTurn(game, player) { return Math.max(0, playerYields(game, player).science); }
function culturePerTurn(game, player) { return Math.max(0, playerYields(game, player).culture); }
civ.sciencePerTurn = sciencePerTurn;
civ.culturePerTurn = culturePerTurn;


/* ---------------- 科技：成本／可用／前置 ---------------- */
function isResearched(player, techId) {
  ensurePlayer(player);
  var t = civ.techById(techId);
  if (t && t.repeatable) return false; /* 未來科技可重複研究 */
  return has(player.techs, techId);
}
function missingPrereqs(player, node, doneMap) {
  return (node.prereqs || []).filter(function (p) { return !has(doneMap, p); });
}
function canResearch(game, player, techId) {
  ensurePlayer(player);
  var tech = civ.techById(techId);
  if (!tech) return { ok: false, reason: '未知科技：' + techId, missing: [] };
  if (has(player.techs, techId) && !tech.repeatable) {
    return { ok: false, reason: '已完成「' + tech.name + '」', missing: [] };
  }
  var missing = missingPrereqs(player, tech, player.techs);
  if (missing.length) {
    var names = missing.map(function (id) {
      var t = civ.techById(id); return t ? t.name : id;
    });
    return { ok: false, reason: '缺少前置科技：' + names.join('、'), missing: missing };
  }
  return { ok: true, reason: '', missing: [] };
}
function availableTechs(game, player) {
  ensurePlayer(player);
  return getTechs().filter(function (t) { return canResearch(game, player, t.id).ok; })
    .sort(function (a, b) { return a.era - b.era || a.cost - b.cost; });
}
function techCost(game, player, techId) {
  var tech = typeof techId === 'object' ? techId : civ.techById(techId);
  if (!tech) return Infinity;
  ensurePlayer(player);
  var cost = tech.cost * speedFactor(game);
  /* 超前時代加價、落後折扣：鼓勵追趕、抑制跳科技 */
  var world = game ? civ.worldEra(game) : tech.era;
  var diff = tech.era - world;
  if (diff > 0) cost *= 1 + 0.2 * diff;
  else if (diff < 0) cost *= Math.max(0.6, 1 + 0.1 * diff);
  /* 已知該科技的文明越多，研究越便宜（知識擴散） */
  if (game && isArr(game.players) && game.players.length > 1) {
    var knowers = game.players.filter(function (p) {
      return p !== player && p.techs && p.techs[tech.id];
    }).length;
    cost *= 1 - 0.05 * Math.min(knowers, 6);
  }
  if (tech.repeatable) cost *= 1 + 0.25 * num(player.futureTechCount, 0);
  return Math.max(1, Math.round(cost));
}
function techProgress(player, techId) {
  ensurePlayer(player);
  return num(player.researchProgress[techId], 0);
}
function turnsToTech(game, player, techId) {
  var id = techId || (player && player.currentTech);
  if (!id) return Infinity;
  var remaining = techCost(game, player, id) - techProgress(player, id);
  if (remaining <= 0) return 0;
  var per = sciencePerTurn(game, player);
  if (per <= 0) return Infinity;
  return ceil(remaining / per);
}
function setResearch(game, player, techId) {
  ensurePlayer(player);
  var check = canResearch(game, player, techId);
  if (!check.ok) return { ok: false, reason: check.reason, missing: check.missing };
  var prev = player.currentTech;
  player.currentTech = techId;
  player.researchQueue = player.researchQueue.filter(function (x) { return x !== techId; });
  if (prev && prev !== techId) {
    log(game, player, playerName(player) + ' 將研究改為「' + civ.techById(techId).name + '」', 'research');
  }
  return { ok: true, tech: civ.techById(techId), turns: turnsToTech(game, player, techId) };
}
function setResearchQueue(game, player, ids) {
  ensurePlayer(player);
  var accepted = [], rejected = [];
  (ids || []).forEach(function (id) {
    /* 佇列允許排入尚未解鎖前置者（屆時再驗證），但拒絕未知／已完成 */
    var t = civ.techById(id);
    if (!t) { rejected.push({ id: id, reason: '未知科技' }); return; }
    if (has(player.techs, id) && !t.repeatable) {
      rejected.push({ id: id, reason: '已完成' }); return;
    }
    if (accepted.indexOf(id) < 0) accepted.push(id);
  });
  player.researchQueue = accepted.slice();
  if (accepted.length && canResearch(game, player, accepted[0]).ok) {
    player.currentTech = accepted.shift();
    player.researchQueue = accepted;
  }
  return { ok: true, queue: [player.currentTech].concat(player.researchQueue).filter(Boolean),
    rejected: rejected };
}
function researchQueueOf(player) {
  ensurePlayer(player);
  return [player.currentTech].concat(player.researchQueue || []).filter(Boolean);
}
function nextResearch(game, player) {
  ensurePlayer(player);
  while (player.researchQueue.length) {
    var id = player.researchQueue.shift();
    if (canResearch(game, player, id).ok) { player.currentTech = id; return id; }
  }
  var avail = availableTechs(game, player);
  if (!avail.length) { player.currentTech = null; return null; }
  /* 自動挑選：尤里卡已觸發者優先，其次成本最低 */
  avail.sort(function (a, b) {
    var ea = player.eurekas[a.id] ? 0 : 1, eb = player.eurekas[b.id] ? 0 : 1;
    return ea - eb || techCost(game, player, a) - techCost(game, player, b);
  });
  player.currentTech = avail[0].id;
  return player.currentTech;
}

/* ---------------- 尤里卡 ---------------- */
function triggerEureka(game, player, techId, reason) {
  ensurePlayer(player);
  var tech = civ.techById(techId);
  if (!tech) return { ok: false, reason: '未知科技：' + techId };
  if (has(player.techs, techId) && !tech.repeatable) {
    return { ok: false, reason: '科技已完成，尤里卡無效' };
  }
  if (player.eurekas[techId]) return { ok: false, reason: '尤里卡已觸發過', already: true };
  player.eurekas[techId] = { turn: game ? num(game.turn, 0) : 0, reason: reason || '' };
  var boost = Math.round(techCost(game, player, tech) * 0.4);
  player.researchProgress[techId] = techProgress(player, techId) + boost;
  civ.addEraScore(game, player, 1, '尤里卡：' + tech.name);
  log(game, player, '💡 尤里卡！「' + tech.name + '」研究進度 +' + boost +
    (reason ? '（' + reason + '）' : ''), 'eureka');
  notify('尤里卡', '「' + tech.name + '」進度 +40%');
  return { ok: true, boost: boost, progress: player.researchProgress[techId],
    cost: techCost(game, player, tech) };
}
function boostMetric(game, player, type) {
  var cities = playerCities(game, player);
  var units = playerUnits(game, player);
  var stats = player.stats || {};
  switch (type) {
    case 'city': return cities.length;
    case 'pop': return cities.reduce(function (m, c) {
      return Math.max(m, num(c.pop != null ? c.pop : c.population, 0)); }, 0);
    case 'coastal': return cities.filter(function (c) { return c.coastal || c.isCoastal; }).length;
    case 'meet': return num(stats.metCivs != null ? stats.metCivs :
      (isArr(player.met) ? player.met.length : 0), 0);
    case 'barbarian': return num(stats.barbariansKilled, 0);
    case 'kill': return num(stats.unitsKilled, 0);
    case 'kill_ranged': return num(stats.rangedKills, 0);
    case 'trade_route': return num(player.tradeRoutes != null ? player.tradeRoutes :
      (isArr(player.routes) ? player.routes.length : 0), 0);
    case 'gold': return num(player.gold, 0);
    case 'wonder': return sum(cities, function (c) {
      return isArr(c.wonders) ? c.wonders.length : 0; });
    case 'district': return sum(cities, function (c) {
      return isArr(c.districts) ? c.districts.length : keys(c.districts).length; });
    case 'improvement': return sum(cities, function (c) {
      return isArr(c.improvements) ? c.improvements.length : 0; });
    case 'army': return units.length;
    case 'war': return num(stats.warsDeclared != null ? stats.warsDeclared :
      (isArr(player.atWarWith) ? player.atWarWith.length : 0), 0);
    case 'pantheon': return player.pantheon ? 1 : 0;
    case 'religion': return player.religion ? 1 : 0;
    case 'religion_spread': return num(stats.religionSpread, 0);
    case 'government': return (player.govHistory || []).length;
    case 'future': return civ.playerEra(player) >= 8 ? 1 : 0;
    case 'production': return cities.reduce(function (m, c) {
      return Math.max(m, num(c.production, 0)); }, 0);
    case 'natural_wonder': return num(stats.naturalWondersFound, 0);
    case 'resource': return num(stats.resourcesImproved, 0);
    case 'national_park': return num(player.nationalParks, 0);
    case 'city_other_continent': return cities.filter(function (c) {
      return c.otherContinent; }).length;
    case 'mountain': return cities.filter(function (c) {
      return cityHas(c, 'campus') && c.nearMountain; }).length;
    case 'manual': return 0;
    default:
      /* 其餘類型視為建築／區域／單位 id 計數 */
      var inCities = countInCities(cities, type);
      if (inCities) return inCities;
      var inUnits = units.filter(function (u) { return u.type === type || u.kind === type; }).length;
      if (inUnits) return inUnits;
      if (/^great_/.test(type)) {
        var gpType = type.replace('great_', '');
        return num((player.greatPeopleRecruited || {})[gpType], 0);
      }
      if (type === 'feudalism') return has(player.civics, 'feudalism') ? 1 : 0;
      return num(stats[type], 0);
  }
}
function checkEurekas(game, player) {
  ensurePlayer(player);
  var triggered = [];
  getTechs().forEach(function (t) {
    if (!t.boost || player.eurekas[t.id]) return;
    if (has(player.techs, t.id) && !t.repeatable) return;
    if (boostMetric(game, player, t.boost.type) >= t.boost.threshold) {
      var r = triggerEureka(game, player, t.id, t.boost.desc);
      if (r.ok) triggered.push(t.id);
    }
  });
  return triggered;
}

/* ---------------- 科技完成與回合推進 ---------------- */
function unlockSummary(tech) {
  var labels = { units: '單位', buildings: '建築', districts: '區域', wonders: '奇觀',
    improvements: '改良', resources: '資源', policies: '政策', governments: '政府',
    abilities: '能力' };
  var parts = [];
  keys(labels).forEach(function (k) {
    var v = tech.unlocks[k];
    if (v && v.length) parts.push(labels[k] + '：' + v.join('、'));
  });
  return parts.join('；');
}
function completeTech(game, player, tech, overflow) {
  ensurePlayer(player);
  var eraBefore = civ.playerEra(player);
  if (tech.repeatable) {
    player.futureTechCount = num(player.futureTechCount, 0) + 1;
    player.researchProgress[tech.id] = 0;
    civ.addEraScore(game, player, 5, '未來科技 #' + player.futureTechCount);
    player.score = num(player.score, 0) + 10;
  } else {
    player.techs[tech.id] = true;
    delete player.researchProgress[tech.id];
  }
  if (player.currentTech === tech.id) player.currentTech = null;
  var eraAfter = civ.playerEra(player);
  var msg = '🔬 ' + playerName(player) + ' 完成科技「' + tech.name + '」' +
    (unlockSummary(tech) ? '，解鎖 ' + unlockSummary(tech) : '');
  log(game, player, msg, 'tech');
  notify('科技完成', '「' + tech.name + '」' + (unlockSummary(tech) ? '：' + unlockSummary(tech) : ''));
  if (typeof civ.onTechComplete === 'function') {
    try { civ.onTechComplete(game, player, tech); } catch (e) { /* 忽略掛鉤錯誤 */ }
  }
  if (eraAfter > eraBefore) {
    player.eraIndex = eraAfter;
    log(game, player, '🌅 ' + playerName(player) + ' 進入' + eraName(eraAfter) + '！', 'era');
    civ.addEraScore(game, player, 2, '進入' + eraName(eraAfter));
    if (typeof civ.onEraAdvance === 'function') {
      try { civ.onEraAdvance(game, player, eraBefore, eraAfter); } catch (e) { /* 忽略 */ }
    }
  }
  return { tech: tech.id, name: tech.name, eraBefore: eraBefore, eraAfter: eraAfter,
    overflow: overflow || 0 };
}
function grantTech(game, player, techId, reason) {
  ensurePlayer(player);
  var tech = civ.techById(techId);
  if (!tech) return { ok: false, reason: '未知科技：' + techId };
  if (has(player.techs, techId) && !tech.repeatable) {
    return { ok: false, reason: '已擁有「' + tech.name + '」' };
  }
  /* 補齊前置鏈（免費科技／間諜竊取等情境） */
  var path = civ.techPath(player, techId);
  var granted = [];
  path.path.forEach(function (id) {
    if (!has(player.techs, id)) {
      completeTech(game, player, civ.techById(id), 0);
      granted.push(id);
    }
  });
  if (reason) log(game, player, '🎁 ' + playerName(player) + ' 獲得科技「' + tech.name +
    '」（' + reason + '）', 'tech');
  return { ok: true, granted: granted };
}
function techTurn(game, player) {
  ensureGame(game); ensurePlayer(player);
  var result = { science: 0, completed: [], current: player.currentTech,
    progress: 0, cost: 0, turnsLeft: Infinity, eurekas: [] };
  if (player.eliminated) return result;
  result.eurekas = checkEurekas(game, player);
  var per = sciencePerTurn(game, player);
  result.science = per;
  player.science = num(player.science, 0) + per; /* 累計科學（統計用） */
  if (!player.currentTech || !canResearch(game, player, player.currentTech).ok) {
    nextResearch(game, player);
  }
  var budget = per;
  var guard = 0;
  while (player.currentTech && guard++ < 20) {
    var tech = civ.techById(player.currentTech);
    if (!tech) { player.currentTech = null; break; }
    var cost = techCost(game, player, tech);
    var prog = techProgress(player, tech.id);
    var need = cost - prog;
    if (budget >= need) {
      budget -= need;
      result.completed.push(completeTech(game, player, tech, budget));
      nextResearch(game, player);
      if (budget <= 0) break;
    } else {
      player.researchProgress[tech.id] = prog + budget;
      budget = 0;
      break;
    }
  }
  result.current = player.currentTech;
  if (player.currentTech) {
    result.progress = techProgress(player, player.currentTech);
    result.cost = techCost(game, player, player.currentTech);
    result.turnsLeft = turnsToTech(game, player, player.currentTech);
  }
  result.overflow = budget;
  return result;
}

/* ---------------- 科技樹版面／路徑／解鎖彙總 ---------------- */
function treeLayout(nodes, doneMap, currentId, progressMap, costFn) {
  var byEra = {};
  nodes.forEach(function (n) {
    if (!byEra[n.era]) byEra[n.era] = [];
    byEra[n.era].push(n);
  });
  var pos = {}, items = [], edges = [];
  keys(byEra).forEach(function (eraKey) {
    var era = Number(eraKey);
    var col = byEra[eraKey].slice().sort(function (a, b) {
      return a.cost - b.cost || (a.id < b.id ? -1 : 1);
    });
    col.forEach(function (n, row) {
      var p = { id: n.id, name: n.name, era: n.era, eraName: eraName(n.era),
        col: era, row: row, x: era * 220 + 20, y: row * 92 + 20,
        width: 180, height: 72, cost: costFn ? costFn(n) : n.cost,
        done: has(doneMap, n.id), current: n.id === currentId,
        progress: num((progressMap || {})[n.id], 0),
        prereqs: n.prereqs.slice(), unlocks: clone(n.unlocks),
        boost: n.boost ? clone(n.boost) : null };
      pos[n.id] = p;
      items.push(p);
    });
  });
  nodes.forEach(function (n) {
    n.prereqs.forEach(function (pre) {
      if (pos[pre] && pos[n.id]) {
        edges.push({ from: pre, to: n.id,
          x1: pos[pre].x + pos[pre].width, y1: pos[pre].y + pos[pre].height / 2,
          x2: pos[n.id].x, y2: pos[n.id].y + pos[n.id].height / 2,
          satisfied: has(doneMap, pre) });
      }
    });
  });
  var maxRow = items.reduce(function (m, i) { return Math.max(m, i.row); }, 0);
  var maxCol = items.reduce(function (m, i) { return Math.max(m, i.col); }, 0);
  return { nodes: items, edges: edges, positions: pos,
    width: (maxCol + 1) * 220 + 40, height: (maxRow + 1) * 92 + 40,
    eras: ERAS.map(function (e, i) { return { index: i, id: e.id, name: e.name, x: i * 220 + 20 }; }) };
}
function techTreeLayout(game, player) {
  if (player) ensurePlayer(player);
  return treeLayout(getTechs(), player ? player.techs : {},
    player ? player.currentTech : null, player ? player.researchProgress : {},
    function (n) { return game && player ? techCost(game, player, n) : n.cost; });
}
function nodePath(nodes, doneMap, targetId, costFn) {
  var map = byId(nodes);
  if (!map[targetId]) return { ok: false, reason: '未知節點：' + targetId, path: [], totalCost: 0 };
  var needed = {}, visiting = {}, cycle = false;
  function visit(id) {
    if (needed[id]) return;
    if (visiting[id]) { cycle = true; return; }
    visiting[id] = 1;
    var node = map[id];
    if (node) node.prereqs.forEach(function (p) { if (map[p]) visit(p); });
    visiting[id] = 0;
    needed[id] = 1;
  }
  visit(targetId);
  if (cycle) return { ok: false, reason: '前置關係存在循環', path: [], totalCost: 0 };
  /* 拓撲排序：時代→成本，確保前置在前 */
  var ordered = keys(needed).map(function (id) { return map[id]; })
    .sort(function (a, b) { return a.era - b.era || a.cost - b.cost; });
  /* 修正排序使每個節點的前置都排在它之前（穩定迭代） */
  for (var pass = 0; pass < ordered.length; pass++) {
    var moved = false;
    for (var i = 0; i < ordered.length; i++) {
      var idx = {};
      ordered.forEach(function (n, j) { idx[n.id] = j; });
      var node = ordered[i];
      var late = node.prereqs.filter(function (p) { return idx[p] > i; });
      if (late.length) {
        var target = Math.max.apply(null, late.map(function (p) { return idx[p]; }));
        ordered.splice(i, 1);
        ordered.splice(target, 0, node);
        moved = true;
        break;
      }
    }
    if (!moved) break;
  }
  var remaining = ordered.filter(function (n) { return !has(doneMap, n.id) || n.repeatable; });
  var total = sum(remaining, function (n) { return costFn ? costFn(n) : n.cost; });
  return { ok: true, target: targetId,
    path: ordered.map(function (n) { return n.id; }),
    remaining: remaining.map(function (n) { return n.id; }),
    names: ordered.map(function (n) { return n.name; }),
    totalCost: total, steps: remaining.length };
}
function techPath(player, targetId, game) {
  ensurePlayer(player);
  return nodePath(getTechs(), player.techs, targetId, function (n) {
    return Math.max(0, techCost(game, player, n) - techProgress(player, n.id));
  });
}
function unlockedBy(player) {
  ensurePlayer(player);
  var out = { units: [], buildings: [], districts: [], wonders: [], improvements: [],
    resources: [], policies: [], governments: [], abilities: [] };
  function absorb(node) {
    keys(out).forEach(function (k) {
      (node.unlocks[k] || []).forEach(function (x) {
        if (out[k].indexOf(x) < 0) out[k].push(x);
      });
    });
  }
  getTechs().forEach(function (t) { if (has(player.techs, t.id)) absorb(t); });
  getCivics().forEach(function (c) { if (has(player.civics, c.id)) absorb(c); });
  out.techCount = keys(player.techs).filter(function (k) { return player.techs[k]; }).length;
  out.civicCount = keys(player.civics).filter(function (k) { return player.civics[k]; }).length;
  return out;
}
function techUnlockedBy(techId) {
  var t = civ.techById(techId);
  return t ? clone(t.unlocks) : null;
}
civ.isResearched = isResearched;
civ.canResearch = canResearch;
civ.availableTechs = availableTechs;
civ.techCost = techCost;
civ.techProgress = techProgress;
civ.turnsToTech = turnsToTech;
civ.setResearch = setResearch;
civ.setResearchQueue = setResearchQueue;
civ.researchQueueOf = researchQueueOf;
civ.nextResearch = nextResearch;
civ.triggerEureka = triggerEureka;
civ.checkEurekas = checkEurekas;
civ.completeTech = completeTech;
civ.grantTech = grantTech;
civ.techTurn = techTurn;
civ.techTreeLayout = techTreeLayout;
civ.techPath = techPath;
civ.unlockedBy = unlockedBy;
civ.techUnlockedBy = techUnlockedBy;
civ.unlockSummary = unlockSummary;
civ.boostMetric = boostMetric;


/* ---------------- 市政：鏡像科技系統 ---------------- */
function isCivicDone(player, civicId) {
  ensurePlayer(player);
  var c = civ.civicById(civicId);
  if (c && c.repeatable) return false;
  return has(player.civics, civicId);
}
function canResearchCivic(game, player, civicId) {
  ensurePlayer(player);
  var civic = civ.civicById(civicId);
  if (!civic) return { ok: false, reason: '未知市政：' + civicId, missing: [] };
  if (has(player.civics, civicId) && !civic.repeatable) {
    return { ok: false, reason: '已完成「' + civic.name + '」', missing: [] };
  }
  var missing = missingPrereqs(player, civic, player.civics);
  if (missing.length) {
    var names = missing.map(function (id) {
      var c = civ.civicById(id); return c ? c.name : id;
    });
    return { ok: false, reason: '缺少前置市政：' + names.join('、'), missing: missing };
  }
  return { ok: true, reason: '', missing: [] };
}
function availableCivics(game, player) {
  ensurePlayer(player);
  return getCivics().filter(function (c) { return canResearchCivic(game, player, c.id).ok; })
    .sort(function (a, b) { return a.era - b.era || a.cost - b.cost; });
}
function civicCost(game, player, civicId) {
  var civic = typeof civicId === 'object' ? civicId : civ.civicById(civicId);
  if (!civic) return Infinity;
  ensurePlayer(player);
  var cost = civic.cost * speedFactor(game);
  var world = game ? civ.worldEra(game) : civic.era;
  var diff = civic.era - world;
  if (diff > 0) cost *= 1 + 0.2 * diff;
  else if (diff < 0) cost *= Math.max(0.6, 1 + 0.1 * diff);
  if (game && isArr(game.players) && game.players.length > 1) {
    var knowers = game.players.filter(function (p) {
      return p !== player && p.civics && p.civics[civic.id];
    }).length;
    cost *= 1 - 0.05 * Math.min(knowers, 6);
  }
  if (civic.repeatable) cost *= 1 + 0.25 * num(player.futureCivicCount, 0);
  return Math.max(1, Math.round(cost));
}
function civicProgressOf(player, civicId) {
  ensurePlayer(player);
  return num(player.civicProgress[civicId], 0);
}
function turnsToCivic(game, player, civicId) {
  var id = civicId || (player && player.currentCivic);
  if (!id) return Infinity;
  var remaining = civicCost(game, player, id) - civicProgressOf(player, id);
  if (remaining <= 0) return 0;
  var per = culturePerTurn(game, player);
  return per <= 0 ? Infinity : ceil(remaining / per);
}
function setCivic(game, player, civicId) {
  ensurePlayer(player);
  var check = canResearchCivic(game, player, civicId);
  if (!check.ok) return { ok: false, reason: check.reason, missing: check.missing };
  player.currentCivic = civicId;
  player.civicQueue = player.civicQueue.filter(function (x) { return x !== civicId; });
  return { ok: true, civic: civ.civicById(civicId), turns: turnsToCivic(game, player, civicId) };
}
function setCivicQueue(game, player, ids) {
  ensurePlayer(player);
  var accepted = [], rejected = [];
  (ids || []).forEach(function (id) {
    var c = civ.civicById(id);
    if (!c) { rejected.push({ id: id, reason: '未知市政' }); return; }
    if (has(player.civics, id) && !c.repeatable) {
      rejected.push({ id: id, reason: '已完成' }); return;
    }
    if (accepted.indexOf(id) < 0) accepted.push(id);
  });
  player.civicQueue = accepted.slice();
  if (accepted.length && canResearchCivic(game, player, accepted[0]).ok) {
    player.currentCivic = accepted.shift();
    player.civicQueue = accepted;
  }
  return { ok: true, queue: [player.currentCivic].concat(player.civicQueue).filter(Boolean),
    rejected: rejected };
}
function nextCivic(game, player) {
  ensurePlayer(player);
  while (player.civicQueue.length) {
    var id = player.civicQueue.shift();
    if (canResearchCivic(game, player, id).ok) { player.currentCivic = id; return id; }
  }
  var avail = availableCivics(game, player);
  if (!avail.length) { player.currentCivic = null; return null; }
  avail.sort(function (a, b) {
    var ia = player.inspirations[a.id] ? 0 : 1, ib = player.inspirations[b.id] ? 0 : 1;
    return ia - ib || civicCost(game, player, a) - civicCost(game, player, b);
  });
  player.currentCivic = avail[0].id;
  return player.currentCivic;
}
function triggerInspiration(game, player, civicId, reason) {
  ensurePlayer(player);
  var civic = civ.civicById(civicId);
  if (!civic) return { ok: false, reason: '未知市政：' + civicId };
  if (has(player.civics, civicId) && !civic.repeatable) {
    return { ok: false, reason: '市政已完成，靈感無效' };
  }
  if (player.inspirations[civicId]) {
    return { ok: false, reason: '靈感已觸發過', already: true };
  }
  player.inspirations[civicId] = { turn: game ? num(game.turn, 0) : 0, reason: reason || '' };
  var boost = Math.round(civicCost(game, player, civic) * 0.4);
  player.civicProgress[civicId] = civicProgressOf(player, civicId) + boost;
  civ.addEraScore(game, player, 1, '靈感：' + civic.name);
  log(game, player, '🎭 靈感！「' + civic.name + '」市政進度 +' + boost +
    (reason ? '（' + reason + '）' : ''), 'inspiration');
  notify('靈感', '「' + civic.name + '」進度 +40%');
  return { ok: true, boost: boost, progress: player.civicProgress[civicId],
    cost: civicCost(game, player, civic) };
}
function checkInspirations(game, player) {
  ensurePlayer(player);
  var triggered = [];
  getCivics().forEach(function (c) {
    if (!c.boost || player.inspirations[c.id]) return;
    if (has(player.civics, c.id) && !c.repeatable) return;
    if (boostMetric(game, player, c.boost.type) >= c.boost.threshold) {
      var r = triggerInspiration(game, player, c.id, c.boost.desc);
      if (r.ok) triggered.push(c.id);
    }
  });
  return triggered;
}
function completeCivic(game, player, civic, overflow) {
  ensurePlayer(player);
  if (civic.repeatable) {
    player.futureCivicCount = num(player.futureCivicCount, 0) + 1;
    player.civicProgress[civic.id] = 0;
    civ.addEraScore(game, player, 5, '未來市政 #' + player.futureCivicCount);
    player.score = num(player.score, 0) + 10;
  } else {
    player.civics[civic.id] = true;
    delete player.civicProgress[civic.id];
  }
  if (player.currentCivic === civic.id) player.currentCivic = null;
  var msg = '🏛️ ' + playerName(player) + ' 完成市政「' + civic.name + '」' +
    (unlockSummary(civic) ? '，解鎖 ' + unlockSummary(civic) : '');
  log(game, player, msg, 'civic');
  notify('市政完成', '「' + civic.name + '」' +
    (unlockSummary(civic) ? '：' + unlockSummary(civic) : ''));
  if (typeof civ.onCivicComplete === 'function') {
    try { civ.onCivicComplete(game, player, civic); } catch (e) { /* 忽略 */ }
  }
  /* 新解鎖政府時提示可更換（不自動更換） */
  var newGovs = (civic.unlocks.governments || []).filter(function (g) {
    return !!civ.governmentById(g);
  });
  if (newGovs.length) {
    log(game, player, '🏛️ 可採用新政府：' + newGovs.map(function (g) {
      return civ.governmentById(g).name;
    }).join('、'), 'government');
  }
  return { civic: civic.id, name: civic.name, overflow: overflow || 0,
    newGovernments: newGovs };
}
function grantCivic(game, player, civicId, reason) {
  ensurePlayer(player);
  var civic = civ.civicById(civicId);
  if (!civic) return { ok: false, reason: '未知市政：' + civicId };
  if (has(player.civics, civicId) && !civic.repeatable) {
    return { ok: false, reason: '已擁有「' + civic.name + '」' };
  }
  var path = civ.civicPath(player, civicId, game);
  var granted = [];
  path.path.forEach(function (id) {
    if (!has(player.civics, id)) {
      completeCivic(game, player, civ.civicById(id), 0);
      granted.push(id);
    }
  });
  if (reason) log(game, player, '🎁 ' + playerName(player) + ' 獲得市政「' +
    civic.name + '」（' + reason + '）', 'civic');
  return { ok: true, granted: granted };
}
function civicTurn(game, player) {
  ensureGame(game); ensurePlayer(player);
  var result = { culture: 0, completed: [], current: player.currentCivic,
    progress: 0, cost: 0, turnsLeft: Infinity, inspirations: [] };
  if (player.eliminated) return result;
  result.inspirations = checkInspirations(game, player);
  var per = culturePerTurn(game, player);
  result.culture = per;
  player.culture = num(player.culture, 0) + per;
  player.lifetimeCulture = num(player.lifetimeCulture, 0) + per;
  if (!player.currentCivic || !canResearchCivic(game, player, player.currentCivic).ok) {
    nextCivic(game, player);
  }
  var budget = per, guard = 0;
  while (player.currentCivic && guard++ < 20) {
    var civic = civ.civicById(player.currentCivic);
    if (!civic) { player.currentCivic = null; break; }
    var cost = civicCost(game, player, civic);
    var prog = civicProgressOf(player, civic.id);
    var need = cost - prog;
    if (budget >= need) {
      budget -= need;
      result.completed.push(completeCivic(game, player, civic, budget));
      nextCivic(game, player);
      if (budget <= 0) break;
    } else {
      player.civicProgress[civic.id] = prog + budget;
      budget = 0;
      break;
    }
  }
  result.current = player.currentCivic;
  if (player.currentCivic) {
    result.progress = civicProgressOf(player, player.currentCivic);
    result.cost = civicCost(game, player, player.currentCivic);
    result.turnsLeft = turnsToCivic(game, player, player.currentCivic);
  }
  result.overflow = budget;
  return result;
}
function civicTreeLayout(game, player) {
  if (player) ensurePlayer(player);
  return treeLayout(getCivics(), player ? player.civics : {},
    player ? player.currentCivic : null, player ? player.civicProgress : {},
    function (n) { return game && player ? civicCost(game, player, n) : n.cost; });
}
function civicPath(player, targetId, game) {
  ensurePlayer(player);
  return nodePath(getCivics(), player.civics, targetId, function (n) {
    return Math.max(0, civicCost(game, player, n) - civicProgressOf(player, n.id));
  });
}
civ.isCivicDone = isCivicDone;
civ.canResearchCivic = canResearchCivic;
civ.availableCivics = availableCivics;
civ.civicCost = civicCost;
civ.civicProgressOf = civicProgressOf;
civ.turnsToCivic = turnsToCivic;
civ.setCivic = setCivic;
civ.setCivicQueue = setCivicQueue;
civ.nextCivic = nextCivic;
civ.triggerInspiration = triggerInspiration;
civ.checkInspirations = checkInspirations;
civ.completeCivic = completeCivic;
civ.grantCivic = grantCivic;
civ.civicTurn = civicTurn;
civ.civicTreeLayout = civicTreeLayout;
civ.civicPath = civicPath;


/* ---------------- 政府與政策 ---------------- */
var SLOT_TYPES = ['military', 'economic', 'diplomatic', 'wildcard'];
var POLICY_TYPE_NAMES = { military: '軍事', economic: '經濟', diplomatic: '外交',
  wildcard: '萬用', dark: '黑暗時代', golden: '黃金時代' };
civ.SLOT_TYPES = SLOT_TYPES.slice();
civ.POLICY_TYPE_NAMES = clone(POLICY_TYPE_NAMES);
function governmentUnlocked(player, gov) {
  ensurePlayer(player);
  if (!gov.prereqCivic) return true;
  return has(player.civics, gov.prereqCivic);
}
function availableGovernments(game, player) {
  ensurePlayer(player);
  return getGovernments().filter(function (g) { return governmentUnlocked(player, g); })
    .sort(function (a, b) { return a.tier - b.tier || a.era - b.era; });
}
function canChangeGovernment(game, player, govId) {
  ensurePlayer(player);
  var gov = civ.governmentById(govId);
  if (!gov) return { ok: false, reason: '未知政府：' + govId };
  if (!governmentUnlocked(player, gov)) {
    var c = civ.civicById(gov.prereqCivic);
    return { ok: false, reason: '需先完成市政「' + (c ? c.name : gov.prereqCivic) + '」' };
  }
  if (player.government === govId) return { ok: false, reason: '已是現行政府' };
  if (player.anarchyTurns > 0) {
    return { ok: false, reason: '無政府狀態中（剩 ' + player.anarchyTurns + ' 回合）' };
  }
  var returning = (player.govHistory || []).indexOf(govId) >= 0;
  return { ok: true, returning: returning,
    anarchyTurns: returning ? 2 : 0,
    warning: returning ? '重返舊政府將造成 2 回合無政府狀態' : '' };
}
function legacyOf(player, gov) {
  ensurePlayer(player);
  var turns = num((player.govTurns || {})[gov.id], 0);
  if (!gov.legacy || !gov.legacy.type) return {};
  var value = Math.min(20, turns * num(gov.legacy.perTurn, 0));
  var out = {};
  out[gov.legacy.type] = round2(value);
  return out;
}
function changeGovernment(game, player, govId) {
  ensurePlayer(player);
  var check = canChangeGovernment(game, player, govId);
  if (!check.ok) return check;
  var oldGov = civ.governmentById(player.government);
  var newGov = civ.governmentById(govId);
  /* 結算舊政府遺產加成（永久保留，取歷史最高） */
  if (oldGov) {
    var legacy = legacyOf(player, oldGov);
    keys(legacy).forEach(function (k) {
      player.legacyBonuses[k] = Math.max(num(player.legacyBonuses[k], 0), legacy[k]);
    });
    if ((player.govHistory || []).indexOf(oldGov.id) < 0) player.govHistory.push(oldGov.id);
  }
  player.government = govId;
  player.govChangedTurn = game ? num(game.turn, 0) : 0;
  player.anarchyTurns = check.anarchyTurns || 0;
  /* 政策槽位可能縮減：保留仍合法的政策，其餘卸下並回報 */
  var kept = [], dropped = [];
  var current = (player.policies || []).map(policyIdOf);
  current.forEach(function (pid) {
    var trial = kept.concat([pid]);
    if (validatePolicies(game, player, trial).ok) kept = trial;
    else dropped.push(pid);
  });
  player.policies = kept;
  civ.addEraScore(game, player, 1, '採用政府：' + newGov.name);
  log(game, player, '🏛️ ' + playerName(player) + ' 採用「' + newGov.name + '」' +
    (player.anarchyTurns ? '，陷入 ' + player.anarchyTurns + ' 回合無政府狀態' : '') +
    (dropped.length ? '；卸下政策：' + dropped.join('、') : ''), 'government');
  notify('政府更迭', '採用「' + newGov.name + '」');
  if (typeof civ.onGovernmentChange === 'function') {
    try { civ.onGovernmentChange(game, player, oldGov, newGov); } catch (e) { /* 忽略 */ }
  }
  return { ok: true, government: newGov, previous: oldGov,
    anarchyTurns: player.anarchyTurns, droppedPolicies: dropped,
    slots: civ.policySlots(player), legacyBonuses: clone(player.legacyBonuses) };
}
function policyIdOf(entry) {
  if (typeof entry === 'string') return entry;
  if (isObj(entry)) return entry.id || entry.policy || null;
  return null;
}
function extraSlots(game, player) {
  /* 奇觀／市政／時代帶來的額外槽位 */
  var extra = { military: 0, economic: 0, diplomatic: 0, wildcard: 0, dark: 0, golden: 0 };
  var cities = game ? playerCities(game, player) : [];
  if (countInCities(cities, 'forbidden_city')) extra.wildcard += 1;
  if (countInCities(cities, 'alhamra')) extra.military += 1;
  if (countInCities(cities, 'potala_palace')) extra.diplomatic += 1;
  if (countInCities(cities, 'big_ben')) extra.economic += 1;
  if (isObj(player.extraPolicySlots)) {
    keys(extra).forEach(function (k) { extra[k] += num(player.extraPolicySlots[k], 0); });
  }
  if (player.age === 'dark') extra.dark += 1;
  if (player.age === 'golden' || player.age === 'heroic') extra.golden += 1;
  return extra;
}
function policySlots(player, game) {
  ensurePlayer(player);
  var gov = civ.governmentById(player.government) || getGovernments()[0];
  var slots = { military: 0, economic: 0, diplomatic: 0, wildcard: 0, dark: 0, golden: 0 };
  if (gov) SLOT_TYPES.forEach(function (k) { slots[k] = num(gov.slots[k], 0); });
  var extra = extraSlots(game || null, player);
  keys(slots).forEach(function (k) { slots[k] += num(extra[k], 0); });
  slots.total = sum(keys(slots).filter(function (k) { return k !== 'total'; }),
    function (k) { return slots[k]; });
  slots.government = gov ? gov.id : null;
  slots.governmentName = gov ? gov.name : '';
  return slots;
}
function policyUnlocked(player, policy) {
  ensurePlayer(player);
  if (policy.type === 'dark') return player.age === 'dark';
  if (policy.type === 'golden') return player.age === 'golden' || player.age === 'heroic';
  if (!policy.prereqCivic) return true;
  if (!has(player.civics, policy.prereqCivic)) return false;
  if (policy.obsoletedBy && has(player.civics, policy.obsoletedBy)) return false;
  return true;
}
function availablePolicies(game, player, typeFilter) {
  ensurePlayer(player);
  return getPolicies().filter(function (p) {
    if (typeFilter && p.type !== typeFilter) return false;
    return policyUnlocked(player, p);
  }).sort(function (a, b) {
    return (a.type < b.type ? -1 : a.type > b.type ? 1 : 0) ||
      (a.name < b.name ? -1 : 1);
  });
}
/* 政策指派求解：回溯搜尋，將政策放入合法槽位（萬用槽可放任何一般政策；
 * dark/golden 政策只能進對應特殊槽位，一般政策不可進特殊槽位）。 */
function slotAccepts(slotType, policyType) {
  if (slotType === 'dark') return policyType === 'dark';
  if (slotType === 'golden') return policyType === 'golden';
  if (policyType === 'dark' || policyType === 'golden') return false;
  if (slotType === 'wildcard') return true;
  return slotType === policyType;
}
function assignPolicies(slots, policies) {
  var slotList = [];
  ['military', 'economic', 'diplomatic', 'dark', 'golden', 'wildcard'].forEach(function (t) {
    for (var i = 0; i < num(slots[t], 0); i++) slotList.push(t);
  });
  if (policies.length > slotList.length) return null;
  /* 先排限制最多的政策（特殊與專屬類型），萬用政策最後 */
  var order = policies.slice().sort(function (a, b) {
    var rank = { dark: 0, golden: 0, military: 1, economic: 1, diplomatic: 1, wildcard: 2 };
    return (rank[a.type] || 1) - (rank[b.type] || 1);
  });
  var used = slotList.map(function () { return false; });
  var assignment = {};
  function place(idx) {
    if (idx >= order.length) return true;
    var pol = order[idx];
    /* 專屬槽優先，保留萬用槽給萬用政策 */
    var candidates = slotList.map(function (t, i) { return i; })
      .filter(function (i) { return !used[i] && slotAccepts(slotList[i], pol.type); })
      .sort(function (a, b) {
        var wa = slotList[a] === 'wildcard' ? 1 : 0;
        var wb = slotList[b] === 'wildcard' ? 1 : 0;
        return wa - wb;
      });
    for (var c = 0; c < candidates.length; c++) {
      var si = candidates[c];
      used[si] = true;
      assignment[pol.id] = slotList[si];
      if (place(idx + 1)) return true;
      used[si] = false;
      delete assignment[pol.id];
    }
    return false;
  }
  return place(0) ? assignment : null;
}
function validatePolicies(game, player, entries) {
  ensurePlayer(player);
  var ids = (entries || []).map(policyIdOf);
  if (ids.some(function (x) { return !x; })) {
    return { ok: false, reason: '政策清單含無效項目' };
  }
  var seen = {};
  for (var i = 0; i < ids.length; i++) {
    if (seen[ids[i]]) return { ok: false, reason: '政策重複：' + ids[i] };
    seen[ids[i]] = 1;
  }
  var policies = [];
  for (var j = 0; j < ids.length; j++) {
    var pol = civ.policyById(ids[j]);
    if (!pol) return { ok: false, reason: '未知政策：' + ids[j] };
    if (!policyUnlocked(player, pol)) {
      var why = pol.type === 'dark' ? '僅黑暗時代可用'
        : pol.type === 'golden' ? '僅黃金／英雄時代可用'
        : '尚未解鎖（需市政 ' + (pol.prereqCivic || '') + '）';
      return { ok: false, reason: '政策「' + pol.name + '」' + why, policy: pol.id };
    }
    policies.push(pol);
  }
  /* 明確指定槽位時逐一檢查類型 */
  var explicit = (entries || []).filter(function (e) { return isObj(e) && e.slot; });
  for (var k = 0; k < explicit.length; k++) {
    var ep = civ.policyById(policyIdOf(explicit[k]));
    if (!slotAccepts(explicit[k].slot, ep.type)) {
      return { ok: false, reason: '政策「' + ep.name + '」為' +
        (POLICY_TYPE_NAMES[ep.type] || ep.type) + '政策，不能放入' +
        (POLICY_TYPE_NAMES[explicit[k].slot] || explicit[k].slot) + '槽位',
        policy: ep.id, slot: explicit[k].slot };
    }
  }
  /* 衝突政策 */
  for (var a = 0; a < policies.length; a++) {
    var conflicts = policies[a].conflictsWith || [];
    for (var b = 0; b < conflicts.length; b++) {
      if (seen[conflicts[b]]) {
        return { ok: false, reason: '政策「' + policies[a].name + '」與「' +
          conflicts[b] + '」衝突' };
      }
    }
  }
  var slots = policySlots(player, game);
  var assignment = assignPolicies(slots, policies);
  if (!assignment) {
    var counts = {};
    policies.forEach(function (p) { counts[p.type] = (counts[p.type] || 0) + 1; });
    var detail = keys(counts).map(function (t) {
      return (POLICY_TYPE_NAMES[t] || t) + ' ' + counts[t] + ' 張';
    }).join('、');
    return { ok: false, reason: '政策槽位不足或類型不符（' + detail + '；可用槽位 ' +
      SLOT_TYPES.map(function (t) {
        return (POLICY_TYPE_NAMES[t]) + ' ' + slots[t];
      }).join('、') + (slots.dark ? '、黑暗 ' + slots.dark : '') +
      (slots.golden ? '、黃金 ' + slots.golden : '') + '）', slots: slots };
  }
  return { ok: true, assignment: assignment, slots: slots, policies: policies };
}
function setPolicies(game, player, entries) {
  ensurePlayer(player);
  var check = validatePolicies(game, player, entries);
  if (!check.ok) return check;
  player.policies = (entries || []).map(policyIdOf);
  player.policyAssignment = check.assignment;
  log(game, player, '📜 ' + playerName(player) + ' 調整政策：' +
    (player.policies.length ? player.policies.map(function (id) {
      var p = civ.policyById(id); return p ? p.name : id;
    }).join('、') : '（無）'), 'policy');
  return { ok: true, policies: player.policies.slice(),
    assignment: check.assignment, effects: civ.policyEffects(player, game) };
}
function addPolicy(game, player, policyId) {
  ensurePlayer(player);
  var next = (player.policies || []).map(policyIdOf).concat([policyId]);
  return setPolicies(game, player, next);
}
function removePolicy(game, player, policyId) {
  ensurePlayer(player);
  var next = (player.policies || []).map(policyIdOf)
    .filter(function (id) { return id !== policyId; });
  return setPolicies(game, player, next);
}
function policyEffects(player, game) {
  ensurePlayer(player);
  var fx = {};
  function add(effects) {
    if (!isObj(effects)) return;
    keys(effects).forEach(function (k) {
      var v = effects[k];
      if (typeof v === 'number') fx[k] = round2(num(fx[k], 0) + v);
      else if (typeof v === 'boolean') fx[k] = fx[k] || v;
      else if (fx[k] === undefined) fx[k] = v;
    });
  }
  var gov = civ.governmentById(player.government);
  if (gov) add(gov.bonus);
  add(player.legacyBonuses);
  (player.policies || []).forEach(function (entry) {
    var pol = civ.policyById(policyIdOf(entry));
    if (pol && policyUnlocked(player, pol)) add(pol.effects);
  });
  var ageFx = civ.ageEffects ? civ.ageEffects(player) : {};
  add(ageFx.effects || {});
  if (player.anarchyTurns > 0) {
    /* 無政府：政策失效，僅保留遺產 */
    var kept = {};
    keys(player.legacyBonuses || {}).forEach(function (k) { kept[k] = player.legacyBonuses[k]; });
    kept.anarchy = true;
    return kept;
  }
  fx.government = player.government;
  fx.age = player.age;
  return fx;
}
function governmentTurn(game, player) {
  ensurePlayer(player);
  if (!isObj(player.govTurns)) player.govTurns = {};
  player.govTurns[player.government] = num(player.govTurns[player.government], 0) + 1;
  var events = [];
  if (player.anarchyTurns > 0) {
    player.anarchyTurns -= 1;
    if (player.anarchyTurns === 0) {
      events.push('無政府狀態結束');
      log(game, player, '🏛️ ' + playerName(player) + ' 無政府狀態結束', 'government');
    }
  }
  return { anarchyTurns: player.anarchyTurns, events: events,
    legacy: legacyOf(player, civ.governmentById(player.government) || {}) };
}
civ.availableGovernments = availableGovernments;
civ.canChangeGovernment = canChangeGovernment;
civ.changeGovernment = changeGovernment;
civ.policySlots = policySlots;
civ.availablePolicies = availablePolicies;
civ.validatePolicies = validatePolicies;
civ.setPolicies = setPolicies;
civ.addPolicy = addPolicy;
civ.removePolicy = removePolicy;
civ.policyEffects = policyEffects;
civ.policyUnlocked = policyUnlocked;
civ.governmentTurn = governmentTurn;
civ.assignPolicies = assignPolicies;
civ.slotAccepts = slotAccepts;


/* ---------------- 偉大作品與槽位 ---------------- */
function workSlotsForBuilding(buildingId) {
  var src = civ.BUILDING_WORK_SLOTS || civ.WORK_SLOTS || null;
  if (isObj(src) && isObj(src[buildingId])) return clone(src[buildingId]);
  return clone(FALLBACK_WORK_SLOTS[buildingId] || {});
}
function cityWorkSlots(city) {
  var slots = {};
  var buildings = isArr(city.buildings) ? city.buildings : keys(city.buildings);
  buildings.forEach(function (b) {
    var s = workSlotsForBuilding(b);
    keys(s).forEach(function (t) { slots[t] = num(slots[t], 0) + num(s[t], 0); });
  });
  if (isObj(city.workSlots)) {
    keys(city.workSlots).forEach(function (t) {
      slots[t] = num(slots[t], 0) + num(city.workSlots[t], 0);
    });
  }
  return slots;
}
function normalizeWork(w) {
  if (!isObj(w)) return null;
  return { id: w.id || ('work_' + Math.random().toString(36).slice(2, 9)),
    name: w.name || '無名作品', type: w.type || w.workType || 'writing',
    era: eraIndex(w.era || 0), creator: w.creator || null,
    originCiv: w.originCiv || w.origin || null, cityId: w.cityId || null,
    building: w.building || null,
    tourism: num(w.tourism, WORK_TOURISM[w.type || w.workType] || 4),
    culture: num(w.culture, WORK_CULTURE[w.type || w.workType] || 3) };
}
function allGreatWorks(game, player) {
  ensurePlayer(player);
  var works = (player.greatWorks || []).map(normalizeWork).filter(Boolean);
  playerCities(game, player).forEach(function (c) {
    (c.greatWorks || []).forEach(function (w) {
      var nw = normalizeWork(w);
      if (nw && !works.some(function (x) { return x.id === nw.id; })) {
        nw.cityId = nw.cityId || c.id;
        works.push(nw);
      }
    });
  });
  return works;
}
function freeWorkSlots(game, player, type) {
  var total = 0, used = 0;
  playerCities(game, player).forEach(function (c) {
    total += num(cityWorkSlots(c)[type], 0);
  });
  allGreatWorks(game, player).forEach(function (w) { if (w.type === type) used++; });
  /* 藝術品可放宗教藝術槽、反之亦然（簡化相容） */
  if (type === 'art') {
    playerCities(game, player).forEach(function (c) {
      total += num(cityWorkSlots(c).religious_art, 0);
    });
  }
  return { total: total, used: used, free: Math.max(0, total - used) };
}
function themingBonus(game, player, city) {
  /* 博物館主題化：槽位全滿且作品同類型、同時代或同來源文明 → 觀光與文化翻倍 */
  var slots = cityWorkSlots(city);
  var works = allGreatWorks(game, player).filter(function (w) { return w.cityId === city.id; });
  var bonus = { themed: false, tourism: 0, culture: 0, reason: '' };
  ['art', 'artifact'].forEach(function (type) {
    var capacity = num(slots[type], 0);
    if (capacity < 2) return;
    var inMuseum = works.filter(function (w) { return w.type === type; });
    if (inMuseum.length < capacity) return;
    var sameEra = inMuseum.every(function (w) { return w.era === inMuseum[0].era; });
    var sameOrigin = inMuseum.every(function (w) {
      return w.originCiv && w.originCiv === inMuseum[0].originCiv;
    });
    var diffOrigin = type === 'artifact' && uniq(inMuseum.map(function (w) {
      return w.originCiv;
    })).length === inMuseum.length;
    if (sameEra || sameOrigin || diffOrigin) {
      bonus.themed = true;
      bonus.tourism += sum(inMuseum, function (w) { return w.tourism; });
      bonus.culture += sum(inMuseum, function (w) { return w.culture; });
      bonus.reason = (city.name || city.id) + ' 博物館主題化（' +
        (sameEra ? '同時代' : sameOrigin ? '同來源' : '多元來源') + '）';
    }
  });
  return bonus;
}
function addGreatWork(game, player, work, cityId) {
  ensureGame(game); ensurePlayer(player);
  var w = normalizeWork(work);
  if (!w) return { ok: false, reason: '作品資料無效' };
  w.originCiv = w.originCiv || player.id;
  var cities = playerCities(game, player);
  var target = null;
  if (cityId) target = cities.filter(function (c) { return c.id === cityId; })[0] || null;
  if (!target) {
    /* 自動找有空槽的城市 */
    target = cities.filter(function (c) {
      var slots = cityWorkSlots(c);
      var usedHere = allGreatWorks(game, player)
        .filter(function (x) { return x.cityId === c.id && x.type === w.type; }).length;
      return num(slots[w.type], 0) > usedHere ||
        (w.type === 'art' && num(slots.religious_art, 0) > usedHere);
    })[0] || null;
  }
  if (!target) {
    return { ok: false, reason: '沒有可容納「' + w.type + '」作品的空槽位', work: w };
  }
  w.cityId = target.id;
  player.greatWorks.push(w);
  civ.addEraScore(game, player, 1, '偉大作品：' + w.name);
  log(game, player, '🖼️ ' + playerName(player) + ' 獲得偉大作品「' + w.name +
    '」，陳列於 ' + (target.name || target.id), 'culture');
  var theme = themingBonus(game, player, target);
  if (theme.themed) {
    log(game, player, '✨ ' + theme.reason + '，觀光與文化翻倍', 'culture');
    civ.addEraScore(game, player, 2, '博物館主題化');
  }
  return { ok: true, work: w, city: target.id, theming: theme };
}
function moveGreatWork(game, player, workId, cityId) {
  ensurePlayer(player);
  var work = (player.greatWorks || []).filter(function (w) { return w.id === workId; })[0];
  if (!work) return { ok: false, reason: '找不到作品：' + workId };
  var city = playerCities(game, player).filter(function (c) { return c.id === cityId; })[0];
  if (!city) return { ok: false, reason: '找不到城市：' + cityId };
  var slots = cityWorkSlots(city);
  var usedHere = allGreatWorks(game, player)
    .filter(function (x) { return x.cityId === city.id && x.type === work.type && x.id !== workId; })
    .length;
  if (num(slots[work.type], 0) <= usedHere) {
    return { ok: false, reason: '該城市無空槽位' };
  }
  work.cityId = cityId;
  return { ok: true, work: work, theming: themingBonus(game, player, city) };
}
civ.workSlotsForBuilding = workSlotsForBuilding;
civ.cityWorkSlots = cityWorkSlots;
civ.allGreatWorks = allGreatWorks;
civ.freeWorkSlots = freeWorkSlots;
civ.themingBonus = themingBonus;
civ.addGreatWork = addGreatWork;
civ.moveGreatWork = moveGreatWork;

/* ---------------- 觀光 ---------------- */
function wonderTourism(wonderId) {
  var src = civ.WONDERS || null;
  if (isObj(src) && isObj(src[wonderId])) return num(src[wonderId].tourism, 4);
  if (isArr(src)) {
    var found = src.filter(function (w) { return w && w.id === wonderId; })[0];
    if (found) return num(found.tourism, 4);
  }
  return num(FALLBACK_WONDER_TOURISM[wonderId], 4);
}
function tourismBreakdown(game, player) {
  ensurePlayer(player);
  var cities = playerCities(game, player);
  var parts = { wonders: 0, greatWorks: 0, theming: 0, relics: 0,
    seasideResorts: 0, nationalParks: 0, districts: 0, other: 0 };
  cities.forEach(function (c) {
    (isArr(c.wonders) ? c.wonders : []).forEach(function (w) {
      parts.wonders += wonderTourism(typeof w === 'string' ? w : w.id);
    });
    var improvements = isArr(c.improvements) ? c.improvements : [];
    parts.seasideResorts += improvements.filter(function (i) {
      return i === 'seaside_resort' || (isObj(i) && i.type === 'seaside_resort');
    }).length * 6;
    parts.nationalParks += num(c.nationalParks, 0) * 8;
    if (cityHas(c, 'theater_square')) parts.districts += 1;
    if (cityHas(c, 'entertainment_complex')) parts.districts += 1;
    if (cityHas(c, 'water_park')) parts.districts += 2;
    var theme = themingBonus(game, player, c);
    parts.theming += theme.tourism;
  });
  allGreatWorks(game, player).forEach(function (w) {
    if (w.type === 'relic') parts.relics += w.tourism;
    else parts.greatWorks += w.tourism;
  });
  parts.nationalParks += num(player.nationalParks, 0) * 8;
  parts.other += num(player.tourismBonus, 0);
  var base = sum(keys(parts), function (k) { return parts[k]; });
  var fx = civ.policyEffects(player, game);
  var multiplier = 1 + num(fx.tourismPercent, 0) / 100;
  if (has(player.techs, 'computers')) multiplier *= 2; /* 電腦使觀光翻倍 */
  if (has(player.civics, 'globalization')) multiplier *= 1.25;
  if (player.age === 'golden' || player.age === 'heroic') multiplier *= 1.1;
  return { parts: parts, base: round2(base), multiplier: round2(multiplier),
    total: round2(base * multiplier) };
}
function tourismPerTurn(game, player) {
  var hook = yieldsFromHook(game, player);
  if (hook && typeof hook.tourism === 'number' && hook.tourism > 0) return hook.tourism;
  return tourismBreakdown(game, player).total;
}
function domesticTouristsOf(player) {
  ensurePlayer(player);
  /* 國內遊客隨終身文化成長：每 100 文化 ≈ 1 名（示意模型） */
  var fromCulture = Math.floor(num(player.lifetimeCulture, 0) / 100);
  return Math.max(num(player.domesticTourists, 0), fromCulture, 1);
}
function visitingTouristsOf(game, player) {
  ensurePlayer(player);
  var others = Math.max(1, (game.players || []).filter(function (p) {
    return p !== player && !p.eliminated;
  }).length);
  /* 每 150×文明數 點累計觀光吸引 1 名外國遊客（示意模型） */
  var fromLifetime = Math.floor(num(player.lifetimeTourism, 0) / (150 * others));
  return Math.max(num(player.visitingTourists, 0), fromLifetime);
}
function tourismVs(game, player) {
  ensureGame(game); ensurePlayer(player);
  var visiting = visitingTouristsOf(game, player);
  var rows = (game.players || []).filter(function (p) {
    return p !== player && !p.eliminated;
  }).map(function (p) {
    var domestic = domesticTouristsOf(p);
    return { player: p.id, name: playerName(p), domesticTourists: domestic,
      visitingTourists: visiting, ahead: visiting > domestic,
      gap: domestic - visiting + 1 };
  });
  var leader = rows.slice().sort(function (a, b) {
    return b.domesticTourists - a.domesticTourists;
  })[0] || null;
  var won = rows.length > 0 && rows.every(function (r) { return r.ahead; });
  return { visitingTourists: visiting, tourismPerTurn: tourismPerTurn(game, player),
    lifetimeTourism: num(player.lifetimeTourism, 0), opponents: rows,
    cultureVictory: won,
    closestGap: leader ? Math.max(0, leader.domesticTourists - visiting + 1) : 0,
    summary: won ? '文化勝利條件已達成：外國遊客超越所有文明的國內遊客'
      : '外國遊客 ' + visiting + '，尚需超越最高國內遊客 ' +
        (leader ? leader.domesticTourists : 0) };
}
function cultureTurn(game, player) {
  ensureGame(game); ensurePlayer(player);
  var civic = civicTurn(game, player);
  var tourism = tourismPerTurn(game, player);
  player.tourism = num(player.tourism, 0) + tourism;
  player.lifetimeTourism = num(player.lifetimeTourism, 0) + tourism;
  player.visitingTourists = visitingTouristsOf(game, player);
  player.domesticTourists = domesticTouristsOf(player);
  var vs = tourismVs(game, player);
  if (vs.cultureVictory && !player.cultureVictoryAnnounced) {
    player.cultureVictoryAnnounced = true;
    log(game, player, '🎉 ' + playerName(player) + ' 達成文化勝利條件！', 'victory');
    if (typeof civ.onCultureVictory === 'function') {
      try { civ.onCultureVictory(game, player); } catch (e) { /* 忽略 */ }
    }
  }
  return { culture: civic.culture, civic: civic, tourism: tourism,
    visitingTourists: player.visitingTourists,
    domesticTourists: player.domesticTourists, tourismVs: vs };
}
civ.wonderTourism = wonderTourism;
civ.tourismBreakdown = tourismBreakdown;
civ.tourismPerTurn = tourismPerTurn;
civ.domesticTouristsOf = domesticTouristsOf;
civ.visitingTouristsOf = visitingTouristsOf;
civ.tourismVs = tourismVs;
civ.cultureTurn = cultureTurn;


/* ---------------- 偉人 ---------------- */
civ.GREAT_PERSON_TYPES = clone(GREAT_PERSON_TYPES);
var GP_POINT_SOURCES = {
  general: [['encampment', 1], ['barracks', 1], ['armory', 1], ['military_academy', 1]],
  admiral: [['harbor', 1], ['lighthouse', 1], ['shipyard', 1], ['seaport', 1]],
  engineer: [['industrial_zone', 1], ['workshop', 1], ['factory', 1], ['power_plant', 1]],
  merchant: [['commercial_hub', 1], ['market', 1], ['bank', 1], ['stock_exchange', 1]],
  prophet: [['holy_site', 1], ['shrine', 1], ['temple', 1]],
  scientist: [['campus', 1], ['library', 1], ['university', 1], ['research_lab', 1]],
  writer: [['theater_square', 1], ['amphitheater', 2]],
  artist: [['theater_square', 1], ['art_museum', 2]],
  musician: [['theater_square', 1], ['broadcast_center', 2]]
};
function cityGreatPeoplePoints(game, player, city) {
  if (typeof civ.cityGreatPeoplePointsHook === 'function') {
    try {
      var hooked = civ.cityGreatPeoplePointsHook(game, player, city);
      if (isObj(hooked)) return hooked;
    } catch (e) { /* 落回估算 */ }
  }
  var out = {};
  keys(GP_POINT_SOURCES).forEach(function (type) {
    var pts = 0;
    GP_POINT_SOURCES[type].forEach(function (pair) {
      if (cityHas(city, pair[0])) pts += pair[1];
    });
    if (pts) out[type] = pts;
  });
  if (isObj(city.greatPeoplePoints)) {
    keys(city.greatPeoplePoints).forEach(function (t) {
      out[t] = num(out[t], 0) + num(city.greatPeoplePoints[t], 0);
    });
  }
  return out;
}
function greatPeoplePointsPerTurn(game, player) {
  ensurePlayer(player);
  var totals = {};
  playerCities(game, player).forEach(function (city) {
    var pts = cityGreatPeoplePoints(game, player, city);
    keys(pts).forEach(function (t) { totals[t] = num(totals[t], 0) + num(pts[t], 0); });
  });
  var fx = civ.policyEffects(player, game);
  var govBonus = 1 + num(fx.greatPersonPercent, 0) / 100;
  keys(totals).forEach(function (t) { totals[t] = round2(totals[t] * govBonus); });
  /* 政策直接給點數 */
  var policyPoints = { greatProphetPoints: 'prophet', greatWriterPoints: 'writer',
    greatArtistPoints: 'artist', greatMusicianPoints: 'musician',
    greatScientistPoints: 'scientist', greatEngineerPoints: 'engineer',
    greatMerchantPoints: 'merchant' };
  keys(policyPoints).forEach(function (k) {
    if (fx[k]) totals[policyPoints[k]] = round2(num(totals[policyPoints[k]], 0) + num(fx[k], 0));
  });
  return totals;
}
function greatPersonCost(game, person) {
  ensureGame(game);
  var claimedOfType = (game.greatPeople.claimed || []).filter(function (id) {
    var p = civ.greatPersonById(id);
    return p && p.type === person.type;
  }).length;
  var base = 60 + person.era * 60;
  return Math.round(base * (1 + 0.35 * claimedOfType) * speedFactor(game));
}
function patronageCost(game, player, person) {
  ensurePlayer(player);
  var cost = greatPersonCost(game, person);
  var have = num(player.greatPeoplePoints[person.type], 0);
  var remaining = Math.max(0, cost - have);
  return { points: cost, have: have, remaining: remaining,
    gold: Math.round(remaining * 15), faith: Math.round(remaining * 10) };
}
function availableGreatPeople(game, player) {
  ensureGame(game);
  var world = civ.worldEra(game);
  var claimed = game.greatPeople.claimed || [];
  var byType = {};
  getGreatPeople().forEach(function (p) {
    if (claimed.indexOf(p.id) >= 0) return;
    if (p.era > world + 1) return; /* 最多提前一個時代 */
    if (player && (game.greatPeople.passed[player.id] || []).indexOf(p.id) >= 0) return;
    if (!byType[p.type] || p.era < byType[p.type].era) byType[p.type] = p;
  });
  return keys(byType).map(function (type) {
    var p = byType[type];
    var entry = { id: p.id, name: p.name, type: p.type,
      typeName: GREAT_PERSON_TYPES[p.type] || p.type, era: p.era,
      eraName: eraName(p.era), desc: p.desc, effect: clone(p.effect),
      cost: greatPersonCost(game, p) };
    if (player) {
      ensurePlayer(player);
      entry.have = num(player.greatPeoplePoints[p.type], 0);
      entry.patronage = patronageCost(game, player, p);
      entry.canRecruit = entry.have >= entry.cost;
    }
    return entry;
  }).sort(function (a, b) { return a.era - b.era || (a.type < b.type ? -1 : 1); });
}
function nextGreatPerson(game, type, player) {
  return availableGreatPeople(game, player).filter(function (p) {
    return p.type === type;
  })[0] || null;
}
/* 偉人效果註冊表：effect.type → 執行函式(game, player, person, effect) 回傳說明 */
var GREAT_PERSON_EFFECTS = {
  scienceBurst: function (game, player, person, fx) {
    var amount = num(fx.amount, 200);
    if (player.currentTech) {
      player.researchProgress[player.currentTech] =
        techProgress(player, player.currentTech) + amount;
      return '目前研究進度 +' + amount;
    }
    player.science = num(player.science, 0) + amount;
    return '科學 +' + amount;
  },
  cultureBurst: function (game, player, person, fx) {
    var amount = num(fx.amount, 200);
    if (player.currentCivic) {
      player.civicProgress[player.currentCivic] =
        civicProgressOf(player, player.currentCivic) + amount;
    }
    player.lifetimeCulture = num(player.lifetimeCulture, 0) + amount;
    return '文化 +' + amount;
  },
  productionBurst: function (game, player, person, fx) {
    var amount = num(fx.amount, 300);
    var cities = playerCities(game, player);
    var target = cities.filter(function (c) { return c.currentProduction; })[0] || cities[0];
    if (target) {
      target.productionProgress = num(target.productionProgress, 0) + amount;
      return (target.name || target.id) + ' 產能進度 +' + amount;
    }
    player.productionBank = num(player.productionBank, 0) + amount;
    return '產能儲備 +' + amount;
  },
  spaceProductionBurst: function (game, player, person, fx) {
    var amount = num(fx.amount, 1000);
    player.spaceProductionBank = num(player.spaceProductionBank, 0) + amount;
    return '太空計畫產能儲備 +' + amount;
  },
  goldBurst: function (game, player, person, fx) {
    player.gold = num(player.gold, 0) + num(fx.amount, 300);
    return '金幣 +' + num(fx.amount, 300);
  },
  faithBurst: function (game, player, person, fx) {
    player.faith = num(player.faith, 0) + num(fx.amount, 300);
    return '信仰 +' + num(fx.amount, 300);
  },
  eraScore: function (game, player, person, fx) {
    civ.addEraScore(game, player, num(fx.amount, 3), person.name);
    return '時代分數 +' + num(fx.amount, 3);
  },
  freeTech: function (game, player, person, fx) {
    var target = fx.tech || null;
    if (!target) {
      var avail = availableTechs(game, player).sort(function (a, b) {
        return b.cost - a.cost;
      });
      target = avail.length ? avail[0].id : null;
    }
    if (!target) return '無可免費獲得的科技';
    var r = grantTech(game, player, target, person.name);
    return r.ok ? '免費獲得科技「' + civ.techById(target).name + '」' : r.reason;
  },
  freeCivic: function (game, player, person, fx) {
    var avail = availableCivics(game, player).sort(function (a, b) { return b.cost - a.cost; });
    if (!avail.length) return '無可免費獲得的市政';
    var r = grantCivic(game, player, avail[0].id, person.name);
    return r.ok ? '免費獲得市政「' + avail[0].name + '」' : r.reason;
  },
  eurekaAll: function (game, player, person, fx) {
    var count = num(fx.count, 1), done = [];
    availableTechs(game, player).forEach(function (t) {
      if (done.length >= count) return;
      if (!player.eurekas[t.id] && triggerEureka(game, player, t.id, person.name).ok) {
        done.push(t.name);
      }
    });
    return done.length ? '觸發尤里卡：' + done.join('、') : '無可觸發的尤里卡';
  },
  inspirationAll: function (game, player, person, fx) {
    var count = num(fx.count, 1), done = [];
    availableCivics(game, player).forEach(function (c) {
      if (done.length >= count) return;
      if (!player.inspirations[c.id] &&
          triggerInspiration(game, player, c.id, person.name).ok) done.push(c.name);
    });
    return done.length ? '觸發靈感：' + done.join('、') : '無可觸發的靈感';
  },
  greatWork: function (game, player, person, fx) {
    var r = addGreatWork(game, player, { name: fx.name || person.name + '之作',
      type: fx.workType || 'writing', era: person.era, creator: person.name });
    if (r.ok) return '獲得偉大作品「' + r.work.name + '」';
    /* 無槽位時先存入待陳列清單，不遺失 */
    if (!isArr(player.pendingWorks)) player.pendingWorks = [];
    player.pendingWorks.push({ name: fx.name || person.name + '之作',
      type: fx.workType || 'writing', era: person.era, creator: person.name });
    return '偉大作品「' + (fx.name || person.name) + '」待陳列（' + r.reason + '）';
  },
  unit: function (game, player, person, fx) {
    var unit = { id: 'unit_' + person.id, type: fx.unit || person.type,
      owner: player.id, name: person.name, greatPerson: person.id };
    if (game && isArr(game.units)) game.units.push(unit);
    return '獲得單位「' + person.name + '」';
  },
  combatAura: function (game, player, person, fx) {
    if (!isObj(player.permanentBonuses)) player.permanentBonuses = {};
    player.permanentBonuses.combatStrength =
      num(player.permanentBonuses.combatStrength, 0) + num(fx.amount, 5);
    return '全軍戰鬥力 +' + num(fx.amount, 5);
  },
  tradeRoute: function (game, player, person, fx) {
    player.tradeRouteCapacity = num(player.tradeRouteCapacity, 1) + num(fx.amount, 1);
    return '貿易路線容量 +' + num(fx.amount, 1);
  },
  housing: function (game, player, person, fx) {
    if (!isObj(player.permanentBonuses)) player.permanentBonuses = {};
    player.permanentBonuses.housing =
      num(player.permanentBonuses.housing, 0) + num(fx.amount, 2);
    if (fx.amenity) {
      player.permanentBonuses.amenity =
        num(player.permanentBonuses.amenity, 0) + num(fx.amenity, 0);
    }
    return '住房 +' + num(fx.amount, 2);
  },
  amenity: function (game, player, person, fx) {
    if (!isObj(player.permanentBonuses)) player.permanentBonuses = {};
    player.permanentBonuses.amenity =
      num(player.permanentBonuses.amenity, 0) + num(fx.amount, 1);
    return '宜居度 +' + num(fx.amount, 1);
  },
  policySlot: function (game, player, person, fx) {
    if (!isObj(player.extraPolicySlots)) player.extraPolicySlots = {};
    var slot = fx.slot || 'wildcard';
    player.extraPolicySlots[slot] = num(player.extraPolicySlots[slot], 0) + 1;
    return '額外' + (POLICY_TYPE_NAMES[slot] || slot) + '政策槽位 +1';
  },
  foundReligion: function (game, player, person, fx) {
    if (player.religion) {
      player.faith = num(player.faith, 0) + 200;
      return '已有宗教，改獲信仰 +200';
    }
    player.religion = fx.religion || (playerName(player) + '之教');
    player.religionFounder = person.name;
    civ.addEraScore(game, player, 3, '創立宗教');
    return '創立宗教「' + player.religion + '」';
  },
  tourism: function (game, player, person, fx) {
    player.tourismBonus = num(player.tourismBonus, 0) + num(fx.amount, 5);
    return '每回合觀光 +' + num(fx.amount, 5);
  },
  envoy: function (game, player, person, fx) {
    player.envoys = num(player.envoys, 0) + num(fx.amount, 2);
    return '使節 +' + num(fx.amount, 2);
  },
  freeLibrary: function (game, player, person, fx) {
    var cities = playerCities(game, player);
    var target = cities.filter(function (c) {
      return cityHas(c, 'campus') && !cityHas(c, 'library');
    })[0];
    if (!target) return '無可免費建造圖書館的學院';
    if (isArr(target.buildings)) target.buildings.push('library');
    else if (isObj(target.buildings)) target.buildings.library = true;
    return (target.name || target.id) + ' 免費獲得圖書館';
  }
};
civ.GREAT_PERSON_EFFECTS = GREAT_PERSON_EFFECTS;
function applyGreatPersonEffect(game, player, person) {
  ensurePlayer(player);
  var fx = isObj(person.effect) ? person.effect : {};
  var notes = [];
  var handler = GREAT_PERSON_EFFECTS[fx.type];
  if (handler) {
    try { notes.push(handler(game, player, person, fx)); }
    catch (e) { notes.push('效果執行失敗：' + e.message); }
  } else if (fx.type) {
    notes.push('未註冊的效果類型：' + fx.type);
  }
  /* 附加欄位（eraScore/cultureBurst/goldBurst 等）一併結算 */
  ['eraScore', 'cultureBurst', 'goldBurst', 'faithBurst', 'scienceBurst'].forEach(function (k) {
    if (fx[k] && fx.type !== k) {
      var h = GREAT_PERSON_EFFECTS[k];
      if (h) notes.push(h(game, player, person, { amount: fx[k] }));
    }
  });
  if (fx.tourism && fx.type !== 'tourism') {
    notes.push(GREAT_PERSON_EFFECTS.tourism(game, player, person, { amount: fx.tourism }));
  }
  return notes.filter(Boolean);
}
function recruitGreatPerson(game, player, personId, payWith) {
  ensureGame(game); ensurePlayer(player);
  var person = civ.greatPersonById(personId);
  if (!person) return { ok: false, reason: '未知偉人：' + personId };
  if ((game.greatPeople.claimed || []).indexOf(personId) >= 0) {
    return { ok: false, reason: '「' + person.name + '」已被其他文明招募' };
  }
  var current = nextGreatPerson(game, person.type, player);
  if (!current || current.id !== personId) {
    return { ok: false, reason: '「' + person.name + '」不是目前可招募的' +
      (GREAT_PERSON_TYPES[person.type] || person.type) };
  }
  var cost = patronageCost(game, player, person);
  var method = payWith || (cost.remaining <= 0 ? 'points' : 'gold');
  if (method === 'points') {
    if (cost.remaining > 0) {
      return { ok: false, reason: '偉人點數不足（' + cost.have + '／' + cost.points + '）',
        patronage: cost };
    }
    player.greatPeoplePoints[person.type] = cost.have - cost.points;
  } else if (method === 'gold') {
    if (num(player.gold, 0) < cost.gold) {
      return { ok: false, reason: '金幣不足（需 ' + cost.gold + '）', patronage: cost };
    }
    player.gold -= cost.gold;
    player.greatPeoplePoints[person.type] = 0;
  } else if (method === 'faith') {
    if (num(player.faith, 0) < cost.faith) {
      return { ok: false, reason: '信仰不足（需 ' + cost.faith + '）', patronage: cost };
    }
    player.faith -= cost.faith;
    player.greatPeoplePoints[person.type] = 0;
  } else {
    return { ok: false, reason: '未知支付方式：' + method };
  }
  game.greatPeople.claimed.push(personId);
  if (!isObj(player.greatPeopleRecruited)) player.greatPeopleRecruited = {};
  player.greatPeopleRecruited[person.type] =
    num(player.greatPeopleRecruited[person.type], 0) + 1;
  var notes = applyGreatPersonEffect(game, player, person);
  civ.addEraScore(game, player, 2, '招募' + (GREAT_PERSON_TYPES[person.type] || '偉人'));
  log(game, player, '🌟 ' + playerName(player) + ' 招募' +
    (GREAT_PERSON_TYPES[person.type] || '偉人') + '「' + person.name + '」：' +
    notes.join('；'), 'great_person');
  notify('偉人加入', '「' + person.name + '」：' + notes.join('；'));
  if (typeof civ.onGreatPerson === 'function') {
    try { civ.onGreatPerson(game, player, person); } catch (e) { /* 忽略 */ }
  }
  return { ok: true, person: person, method: method, cost: cost, effects: notes };
}
function passGreatPerson(game, player, personId) {
  ensureGame(game); ensurePlayer(player);
  var person = civ.greatPersonById(personId);
  if (!person) return { ok: false, reason: '未知偉人：' + personId };
  if (!isArr(game.greatPeople.passed[player.id])) game.greatPeople.passed[player.id] = [];
  if (game.greatPeople.passed[player.id].indexOf(personId) < 0) {
    game.greatPeople.passed[player.id].push(personId);
  }
  /* 放棄可換取少量點數保留，等待下一位 */
  log(game, player, '⏭️ ' + playerName(player) + ' 放棄招募「' + person.name + '」', 'great_person');
  return { ok: true, person: person, next: nextGreatPerson(game, person.type, player) };
}
function greatPeopleTurn(game, player) {
  ensureGame(game); ensurePlayer(player);
  var perTurn = greatPeoplePointsPerTurn(game, player);
  keys(perTurn).forEach(function (t) {
    player.greatPeoplePoints[t] = round2(num(player.greatPeoplePoints[t], 0) + perTurn[t]);
  });
  /* 待陳列作品嘗試入槽 */
  if (isArr(player.pendingWorks) && player.pendingWorks.length) {
    var still = [];
    player.pendingWorks.forEach(function (w) {
      var r = addGreatWork(game, player, w);
      if (!r.ok) still.push(w);
    });
    player.pendingWorks = still;
  }
  var ready = availableGreatPeople(game, player).filter(function (p) { return p.canRecruit; });
  ready.forEach(function (p) {
    log(game, player, '🌟 可招募' + p.typeName + '「' + p.name + '」', 'great_person');
  });
  return { pointsPerTurn: perTurn, points: clone(player.greatPeoplePoints), ready: ready };
}
civ.cityGreatPeoplePoints = cityGreatPeoplePoints;
civ.greatPeoplePointsPerTurn = greatPeoplePointsPerTurn;
civ.greatPersonCost = greatPersonCost;
civ.patronageCost = patronageCost;
civ.availableGreatPeople = availableGreatPeople;
civ.nextGreatPerson = nextGreatPerson;
civ.applyGreatPersonEffect = applyGreatPersonEffect;
civ.recruitGreatPerson = recruitGreatPerson;
civ.passGreatPerson = passGreatPerson;
civ.greatPeopleTurn = greatPeopleTurn;


/* ---------------- 時代判定 ---------------- */
function playerEra(player) {
  ensurePlayer(player);
  var maxEra = 0, weighted = 0, count = 0;
  getTechs().forEach(function (t) {
    if (has(player.techs, t.id)) {
      maxEra = Math.max(maxEra, t.era);
      weighted += t.era; count++;
    }
  });
  getCivics().forEach(function (c) {
    if (has(player.civics, c.id)) maxEra = Math.max(maxEra, c.era);
  });
  if (typeof player.eraIndex === 'number') {
    maxEra = Math.max(maxEra, clamp(player.eraIndex, 0, ERAS.length - 1));
  }
  /* 僅一項超前科技不算進入該時代：需該時代至少兩項，或已無更低時代可研究 */
  if (maxEra > 0) {
    var inEra = getTechs().filter(function (t) {
      return t.era === maxEra && has(player.techs, t.id);
    }).length + getCivics().filter(function (c) {
      return c.era === maxEra && has(player.civics, c.id);
    }).length;
    if (inEra < 2 && !(typeof player.eraIndex === 'number' && player.eraIndex >= maxEra)) {
      return Math.max(0, maxEra - 1);
    }
  }
  return maxEra;
}
function worldEra(game) {
  if (!game || !isArr(game.players) || !game.players.length) return 0;
  var eras = game.players.filter(function (p) { return !p.eliminated; })
    .map(function (p) { return playerEra(p); })
    .sort(function (a, b) { return a - b; });
  if (!eras.length) return 0;
  /* 世界時代取中位數，單一領先者不拖動全世界 */
  return eras[Math.floor(eras.length / 2)];
}
civ.playerEra = playerEra;
civ.worldEra = worldEra;

/* ---------------- 時代分數與黑暗／黃金時代 ---------------- */
var AGE_NAMES = { dark: '黑暗時代', normal: '普通時代', golden: '黃金時代', heroic: '英雄時代' };
civ.AGE_NAMES = clone(AGE_NAMES);
var DEDICATIONS = [
  { id: 'monumentality', name: '紀念碑主義', ages: ['golden', 'heroic'],
    desc: '以信仰購買開拓者與建造者，移動力提升',
    effects: { settlerFaithDiscountPercent: 30, builderFaithDiscountPercent: 30 } },
  { id: 'pen_brush_voice', name: '筆墨之聲', ages: ['golden', 'heroic'],
    desc: '文化產出與偉人點數提升', effects: { culturePercent: 15 } },
  { id: 'free_inquiry_ded', name: '自由探究', ages: ['golden', 'heroic'],
    desc: '科學產出提升', effects: { sciencePercent: 15 } },
  { id: 'heartbeat_of_steam_ded', name: '蒸汽心跳', ages: ['golden', 'heroic'],
    desc: '產能提升', effects: { productionPercent: 15 } },
  { id: 'reform_the_coinage_ded', name: '幣制改革', ages: ['golden', 'heroic'],
    desc: '金幣與貿易收入提升', effects: { goldPercent: 20, tradeRouteGold: 2 } },
  { id: 'to_arms_ded', name: '武裝起來', ages: ['golden', 'heroic'],
    desc: '軍事單位產能與戰鬥力提升', effects: { unitProductionPercent: 25, combatStrength: 2 } },
  { id: 'exodus_of_the_evangelists', name: '傳教士出走', ages: ['golden', 'heroic'],
    desc: '宗教傳播強化', effects: { faithPercent: 15, religiousPressurePercent: 50 } },
  { id: 'wish_you_were_here', name: '希望你在這裡', ages: ['golden', 'heroic'],
    desc: '觀光大幅提升', effects: { tourismPercent: 25 } },
  { id: 'dark_age_survival', name: '黑暗求生', ages: ['dark'],
    desc: '忠誠壓力減輕，等待黎明', effects: { loyalty: 3 } },
  { id: 'normal_growth', name: '穩健成長', ages: ['normal'],
    desc: '成長與住房小幅提升', effects: { growthPercent: 10, housing: 1 } }
];
civ.DEDICATIONS = clone(DEDICATIONS);
function addEraScore(game, player, points, reason) {
  ensurePlayer(player);
  var pts = num(points, 0);
  player.eraScore = num(player.eraScore, 0) + pts;
  if (!isArr(player.eraScoreLog)) player.eraScoreLog = [];
  player.eraScoreLog.push({ turn: game ? num(game.turn, 0) : 0, points: pts,
    reason: reason || '', total: player.eraScore });
  if (player.eraScoreLog.length > 300) {
    player.eraScoreLog.splice(0, player.eraScoreLog.length - 300);
  }
  return player.eraScore;
}
function ageThresholds(game, player, era) {
  var cities = game ? playerCities(game, player).length : 1;
  var e = era != null ? eraIndex(era) : playerEra(player);
  var base = 12 + e * 6 + cities * 2;
  return { dark: Math.floor(base * 0.6), golden: Math.ceil(base * 1.4), base: base };
}
function evaluateAge(game, player, newEra) {
  ensurePlayer(player);
  var era = newEra != null ? eraIndex(newEra) : playerEra(player);
  var th = ageThresholds(game, player, era);
  var score = num(player.eraScore, 0);
  var previousAge = player.age || 'normal';
  var age;
  if (score >= th.golden) age = previousAge === 'dark' ? 'heroic' : 'golden';
  else if (score < th.dark) age = 'dark';
  else age = 'normal';
  player.previousAge = previousAge;
  player.age = age;
  player.ageEra = era;
  player.eraScoreAtEvaluation = score;
  player.eraScore = 0; /* 新時代重新累積 */
  player.dedications = [];
  var choices = DEDICATIONS.filter(function (d) { return d.ages.indexOf(age) >= 0; });
  var maxChoices = age === 'heroic' ? 3 : 1;
  log(game, player, '🌗 ' + playerName(player) + ' 在' + eraName(era) + '迎來' +
    AGE_NAMES[age] + '（時代分數 ' + score + '，黃金門檻 ' + th.golden +
    '，黑暗門檻 ' + th.dark + '）', 'age');
  notify('時代更迭', playerName(player) + '：' + AGE_NAMES[age]);
  if (typeof civ.onAgeChange === 'function') {
    try { civ.onAgeChange(game, player, previousAge, age, era); } catch (e) { /* 忽略 */ }
  }
  /* 時代切換可能使現行 dark/golden 政策失效，自動卸下 */
  var kept = (player.policies || []).map(policyIdOf).filter(function (id) {
    var p = civ.policyById(id);
    return p && policyUnlocked(player, p);
  });
  if (kept.length !== (player.policies || []).length) player.policies = kept;
  return { age: age, ageName: AGE_NAMES[age], previousAge: previousAge, era: era,
    score: score, thresholds: th, dedicationChoices: choices, maxDedications: maxChoices };
}
function chooseDedication(game, player, dedicationId) {
  ensurePlayer(player);
  var ded = DEDICATIONS.filter(function (d) { return d.id === dedicationId; })[0];
  if (!ded) return { ok: false, reason: '未知專注：' + dedicationId };
  if (ded.ages.indexOf(player.age) < 0) {
    return { ok: false, reason: '「' + ded.name + '」不適用於' + (AGE_NAMES[player.age] || player.age) };
  }
  var max = player.age === 'heroic' ? 3 : 1;
  if ((player.dedications || []).indexOf(dedicationId) >= 0) {
    return { ok: false, reason: '已選擇此專注' };
  }
  if ((player.dedications || []).length >= max) {
    return { ok: false, reason: '專注名額已滿（最多 ' + max + ' 個）' };
  }
  player.dedications.push(dedicationId);
  log(game, player, '🎯 ' + playerName(player) + ' 選擇時代專注「' + ded.name + '」', 'age');
  return { ok: true, dedication: ded, effects: civ.ageEffects(player) };
}
function ageEffects(player) {
  ensurePlayer(player);
  var loyaltyByAge = { dark: -3, normal: 0, golden: 3, heroic: 5 };
  var effects = { loyalty: loyaltyByAge[player.age] || 0 };
  (player.dedications || []).forEach(function (id) {
    var ded = DEDICATIONS.filter(function (d) { return d.id === id; })[0];
    if (!ded) return;
    keys(ded.effects).forEach(function (k) {
      effects[k] = round2(num(effects[k], 0) + num(ded.effects[k], 0));
    });
  });
  return { age: player.age, ageName: AGE_NAMES[player.age] || player.age,
    loyalty: effects.loyalty, effects: effects,
    dedications: (player.dedications || []).slice(),
    extraPolicySlot: player.age === 'dark' ? 'dark'
      : (player.age === 'golden' || player.age === 'heroic') ? 'golden' : null };
}
function checkWorldEraAdvance(game) {
  ensureGame(game);
  var current = worldEra(game);
  var previous = num(game.worldEraIndex, 0);
  if (current <= previous) return { advanced: false, era: current };
  game.worldEraIndex = current;
  log(game, null, '🌍 世界進入' + eraName(current) + '！', 'era');
  var evaluations = game.players.filter(function (p) { return !p.eliminated; })
    .map(function (p) { return { player: p.id, result: evaluateAge(game, p, current) }; });
  return { advanced: true, era: current, eraName: eraName(current), evaluations: evaluations };
}
civ.addEraScore = addEraScore;
civ.ageThresholds = ageThresholds;
civ.evaluateAge = evaluateAge;
civ.chooseDedication = chooseDedication;
civ.ageEffects = ageEffects;
civ.checkWorldEraAdvance = checkWorldEraAdvance;

/* ---------------- 太空計畫與科學勝利 ---------------- */
var SPACE_PROJECTS = [
  { id: 'launch_earth_satellite', name: '發射人造衛星', tech: 'rocketry',
    cost: 1500, requires: [], desc: '揭露全地圖，開啟太空競賽' },
  { id: 'launch_moon_landing', name: '登月計畫', tech: 'satellites',
    cost: 2500, requires: ['launch_earth_satellite'], desc: '文化爆發，時代分數提升' },
  { id: 'launch_mars_colony', name: '火星殖民', tech: 'nanotechnology',
    cost: 3000, requires: ['launch_moon_landing'], desc: '建立火星殖民地' },
  { id: 'exoplanet_expedition', name: '系外行星遠征', tech: 'nuclear_fusion',
    cost: 2000, requires: ['launch_mars_colony'], desc: '發射前往系外行星的遠征隊' },
  { id: 'terrestrial_laser_station', name: '地面雷射站', tech: 'lasers',
    cost: 1200, requires: ['exoplanet_expedition'], desc: '加速遠征隊（可重複）', repeatable: true },
  { id: 'lagrange_laser_station', name: '拉格朗日雷射站', tech: 'robotics',
    cost: 1200, requires: ['exoplanet_expedition'], desc: '加速遠征隊（可重複）', repeatable: true }
];
civ.spaceProjects = clone(SPACE_PROJECTS);
function spaceProjectById(id) {
  var src = isArr(civ.SPACE_PROJECTS) ? civ.SPACE_PROJECTS : SPACE_PROJECTS;
  return src.filter(function (p) { return p.id === id; })[0] || null;
}
function canBuildSpaceProject(game, player, projectId, cityId) {
  ensurePlayer(player);
  var project = spaceProjectById(projectId);
  if (!project) return { ok: false, reason: '未知太空計畫：' + projectId };
  if (project.tech && !has(player.techs, project.tech)) {
    var t = civ.techById(project.tech);
    return { ok: false, reason: '需先研究「' + (t ? t.name : project.tech) + '」' };
  }
  var missing = (project.requires || []).filter(function (r) {
    return !has(player.spaceProjects, r);
  });
  if (missing.length) {
    return { ok: false, reason: '需先完成：' + missing.map(function (r) {
      var p = spaceProjectById(r); return p ? p.name : r;
    }).join('、'), missing: missing };
  }
  if (has(player.spaceProjects, projectId) && !project.repeatable) {
    return { ok: false, reason: '「' + project.name + '」已完成' };
  }
  var cities = game ? playerCities(game, player) : [];
  var spaceports = cities.filter(function (c) { return cityHas(c, 'spaceport'); });
  if (cityId) {
    var city = cities.filter(function (c) { return c.id === cityId; })[0];
    if (!city) return { ok: false, reason: '找不到城市：' + cityId };
    if (!cityHas(city, 'spaceport')) {
      return { ok: false, reason: (city.name || city.id) + ' 沒有太空港區域' };
    }
    spaceports = [city];
  }
  if (!spaceports.length) return { ok: false, reason: '需要一座擁有太空港的城市' };
  var fx = civ.policyEffects(player, game);
  var cost = Math.round(project.cost * speedFactor(game) *
    (1 - Math.min(50, num(fx.spaceProductionPercent, 0)) / 100));
  return { ok: true, project: project, cost: cost, cities: spaceports.map(function (c) {
    return c.id;
  }) };
}
function completeSpaceProject(game, player, projectId) {
  ensurePlayer(player);
  var project = spaceProjectById(projectId);
  if (!project) return { ok: false, reason: '未知太空計畫：' + projectId };
  if (project.repeatable) {
    player.spaceProjects[projectId] = num(player.spaceProjects[projectId], 0) + 1;
    player.exoplanetSpeed = num(player.exoplanetSpeed, 1) + 1;
  } else {
    player.spaceProjects[projectId] = true;
  }
  civ.addEraScore(game, player, 5, '太空計畫：' + project.name);
  log(game, player, '🚀 ' + playerName(player) + ' 完成太空計畫「' + project.name + '」', 'space');
  notify('太空計畫', '完成「' + project.name + '」');
  if (projectId === 'launch_moon_landing') {
    GREAT_PERSON_EFFECTS.cultureBurst(game, player, { name: project.name }, { amount: 500 });
  }
  if (projectId === 'exoplanet_expedition') {
    player.exoplanetLaunchedTurn = game ? num(game.turn, 0) : 0;
    player.exoplanetSpeed = Math.max(1, num(player.exoplanetSpeed, 1));
    player.exoplanetDistance = 50;
  }
  return { ok: true, project: project, scienceVictoryProgress: scienceVictoryProgress(player) };
}
function scienceVictoryProgress(player) {
  ensurePlayer(player);
  var done = SPACE_PROJECTS.filter(function (p) { return has(player.spaceProjects, p.id); });
  var launched = has(player.spaceProjects, 'exoplanet_expedition');
  return { completed: done.map(function (p) { return p.id; }),
    total: SPACE_PROJECTS.length, launched: launched,
    speed: num(player.exoplanetSpeed, 0), distance: num(player.exoplanetDistance, 0),
    summary: launched ? '遠征隊已出發，速度 ' + num(player.exoplanetSpeed, 1) + ' 光年／回合'
      : '已完成 ' + done.length + '／' + SPACE_PROJECTS.length + ' 項太空計畫' };
}
function spaceTurn(game, player) {
  ensurePlayer(player);
  if (!has(player.spaceProjects, 'exoplanet_expedition')) return { traveling: false };
  var speed = Math.max(1, num(player.exoplanetSpeed, 1));
  player.exoplanetDistance = Math.max(0, num(player.exoplanetDistance, 50) - speed);
  if (player.exoplanetDistance <= 0 && !player.scienceVictoryAnnounced) {
    player.scienceVictoryAnnounced = true;
    log(game, player, '🎉 ' + playerName(player) + ' 的遠征隊抵達系外行星，科學勝利！', 'victory');
    if (typeof civ.onScienceVictory === 'function') {
      try { civ.onScienceVictory(game, player); } catch (e) { /* 忽略 */ }
    }
    return { traveling: false, arrived: true, scienceVictory: true };
  }
  return { traveling: true, distance: player.exoplanetDistance, speed: speed,
    turnsLeft: ceil(player.exoplanetDistance / speed) };
}
civ.spaceProjectById = spaceProjectById;
civ.canBuildSpaceProject = canBuildSpaceProject;
civ.completeSpaceProject = completeSpaceProject;
civ.scienceVictoryProgress = scienceVictoryProgress;
civ.spaceTurn = spaceTurn;


/* ---------------- 顧問：科技／市政評分與建議 ---------------- */
var MILITARY_UNITS = ['archer', 'spearman', 'swordsman', 'horseman', 'knight',
  'musketman', 'infantry', 'tank', 'fighter', 'battleship', 'submarine',
  'catapult', 'bombard', 'field_cannon', 'machine_gun', 'modern_armor',
  'giant_death_robot', 'atomic_bomb', 'destroyer', 'frigate', 'caravel'];
function unlockValue(node) {
  var u = node.unlocks, score = 0, reasons = [];
  score += (u.units || []).length * 8;
  if ((u.units || []).length) reasons.push('解鎖單位 ' + u.units.join('、'));
  score += (u.buildings || []).length * 6;
  if ((u.buildings || []).length) reasons.push('解鎖建築 ' + u.buildings.join('、'));
  score += (u.districts || []).length * 10;
  if ((u.districts || []).length) reasons.push('解鎖區域 ' + u.districts.join('、'));
  score += (u.wonders || []).length * 7;
  if ((u.wonders || []).length) reasons.push('可建造奇觀 ' + u.wonders.join('、'));
  score += (u.improvements || []).length * 4;
  score += (u.resources || []).length * 5;
  if ((u.resources || []).length) reasons.push('揭露資源 ' + u.resources.join('、'));
  score += (u.policies || []).length * 5;
  if ((u.policies || []).length) reasons.push('解鎖政策 ' + u.policies.length + ' 張');
  score += (u.governments || []).length * 12;
  if ((u.governments || []).length) reasons.push('解鎖新政府');
  score += (u.abilities || []).length * 6;
  return { score: score, reasons: reasons };
}
function downstreamCount(nodes, nodeId) {
  return nodes.filter(function (n) { return n.prereqs.indexOf(nodeId) >= 0; }).length;
}
function militaryNeed(game, player) {
  ensurePlayer(player);
  var units = game ? playerUnits(game, player) : [];
  var military = units.filter(function (u) {
    return u.military !== false && u.type !== 'settler' && u.type !== 'builder';
  }).length;
  var cities = game ? playerCities(game, player).length : 1;
  var atWar = isArr(player.atWarWith) && player.atWarWith.length > 0;
  var need = 0;
  if (atWar) need += 40;
  if (military < cities * 2) need += 25;
  if (military === 0) need += 20;
  return { score: need, atWar: atWar, militaryUnits: military, cities: cities,
    summary: atWar ? '正在交戰，軍事科技優先'
      : military < cities * 2 ? '軍力偏低，建議補強軍事科技' : '軍力尚可' };
}
function scoreTech(game, player, tech) {
  ensurePlayer(player);
  var value = unlockValue(tech);
  var score = value.score;
  var reasons = value.reasons.slice();
  var downstream = downstreamCount(getTechs(), tech.id);
  score += downstream * 4;
  if (downstream >= 2) reasons.push('是 ' + downstream + ' 項後續科技的前置');
  var eraGap = tech.era - playerEra(player);
  if (eraGap > 0) { score += eraGap * 6; reasons.push('推進至' + eraName(tech.era)); }
  if (player.eurekas[tech.id]) { score += 15; reasons.push('尤里卡已觸發，進度 +40%'); }
  else if (tech.boost) reasons.push('尤里卡：' + tech.boost.desc);
  var militaryUnits = (tech.unlocks.units || []).filter(function (u) {
    return MILITARY_UNITS.indexOf(u) >= 0;
  });
  var need = militaryNeed(game, player);
  if (militaryUnits.length) {
    score += need.score * 0.6;
    if (need.score >= 25) reasons.push(need.summary);
  }
  if ((tech.unlocks.districts || []).indexOf('campus') >= 0) {
    score += 12; reasons.push('學院是科學產出的核心');
  }
  if ((tech.unlocks.districts || []).indexOf('spaceport') >= 0) {
    score += 15; reasons.push('太空港是科學勝利的門檻');
  }
  var cost = techCost(game, player, tech);
  var efficiency = score / Math.max(1, cost) * 100;
  score += clamp(efficiency, 0, 20);
  var turns = turnsToTech(game, player, tech.id);
  return { id: tech.id, name: tech.name, era: tech.era, eraName: eraName(tech.era),
    score: round2(score), cost: cost, turns: turns,
    progress: techProgress(player, tech.id),
    eureka: !!player.eurekas[tech.id],
    eurekaDesc: tech.boost ? tech.boost.desc : '',
    unlocks: clone(tech.unlocks), reasons: reasons,
    recommendation: score >= 55 ? '強烈推薦' : score >= 35 ? '推薦'
      : score >= 20 ? '可考慮' : '優先度低' };
}
function techAdvice(game, player, limit) {
  ensureGame(game); ensurePlayer(player);
  var scored = availableTechs(game, player).map(function (t) {
    return scoreTech(game, player, t);
  }).sort(function (a, b) { return b.score - a.score; });
  var top = scored.slice(0, limit || 5);
  var need = militaryNeed(game, player);
  var era = playerEra(player);
  var summary;
  if (!top.length) summary = '目前沒有可研究的科技。';
  else {
    summary = '目前處於' + eraName(era) + '，每回合科學 ' +
      sciencePerTurn(game, player) + '。' + need.summary + '。首選「' +
      top[0].name + '」（約 ' + (isFinite(top[0].turns) ? top[0].turns : '∞') +
      ' 回合）：' + top[0].reasons.slice(0, 3).join('；') + '。';
  }
  /* 長期目標：太空競賽路徑 */
  var spacePath = null;
  if (!has(player.techs, 'rocketry')) {
    var p = techPath(player, 'rocketry', game);
    if (p.ok) spacePath = { target: 'rocketry', remaining: p.remaining,
      totalCost: p.totalCost,
      summary: '距離火箭學還差 ' + p.steps + ' 項科技，共需約 ' + p.totalCost + ' 科學' };
  }
  return { advice: top, all: scored, summary: summary, militaryNeed: need,
    era: era, eraName: eraName(era), sciencePerTurn: sciencePerTurn(game, player),
    current: player.currentTech, spacePath: spacePath };
}
function scoreCivic(game, player, civic) {
  ensurePlayer(player);
  var value = unlockValue(civic);
  var score = value.score;
  var reasons = value.reasons.slice();
  var downstream = downstreamCount(getCivics(), civic.id);
  score += downstream * 4;
  if (downstream >= 2) reasons.push('是 ' + downstream + ' 項後續市政的前置');
  if ((civic.unlocks.governments || []).length) {
    score += 15; reasons.push('新政府帶來更多政策槽位');
  }
  if (player.inspirations[civic.id]) { score += 15; reasons.push('靈感已觸發，進度 +40%'); }
  else if (civic.boost) reasons.push('靈感：' + civic.boost.desc);
  var cost = civicCost(game, player, civic);
  score += clamp(score / Math.max(1, cost) * 100, 0, 20);
  return { id: civic.id, name: civic.name, era: civic.era, eraName: eraName(civic.era),
    score: round2(score), cost: cost, turns: turnsToCivic(game, player, civic.id),
    progress: civicProgressOf(player, civic.id),
    inspiration: !!player.inspirations[civic.id],
    inspirationDesc: civic.boost ? civic.boost.desc : '',
    unlocks: clone(civic.unlocks), reasons: reasons,
    recommendation: score >= 55 ? '強烈推薦' : score >= 35 ? '推薦'
      : score >= 20 ? '可考慮' : '優先度低' };
}
function civicAdvice(game, player, limit) {
  ensureGame(game); ensurePlayer(player);
  var scored = availableCivics(game, player).map(function (c) {
    return scoreCivic(game, player, c);
  }).sort(function (a, b) { return b.score - a.score; });
  var top = scored.slice(0, limit || 5);
  var summary = top.length
    ? '每回合文化 ' + culturePerTurn(game, player) + '。首選市政「' + top[0].name +
      '」（約 ' + (isFinite(top[0].turns) ? top[0].turns : '∞') + ' 回合）：' +
      top[0].reasons.slice(0, 3).join('；') + '。'
    : '目前沒有可研究的市政。';
  return { advice: top, all: scored, summary: summary,
    culturePerTurn: culturePerTurn(game, player), current: player.currentCivic };
}
function policyAdvice(game, player) {
  ensurePlayer(player);
  var slots = policySlots(player, game);
  var current = (player.policies || []).map(policyIdOf);
  var candidates = availablePolicies(game, player).filter(function (p) {
    return current.indexOf(p.id) < 0;
  }).map(function (p) {
    var value = sum(keys(p.effects), function (k) {
      return Math.abs(num(p.effects[k], 0));
    });
    return { id: p.id, name: p.name, type: p.type,
      typeName: POLICY_TYPE_NAMES[p.type] || p.type, desc: p.desc,
      effects: clone(p.effects), value: round2(value),
      fits: validatePolicies(game, player, current.concat([p.id])).ok };
  }).sort(function (a, b) { return b.value - a.value; });
  var emptySlots = Math.max(0, slots.total - current.length);
  return { slots: slots, current: current, emptySlots: emptySlots,
    candidates: candidates.slice(0, 8),
    summary: emptySlots > 0
      ? '尚有 ' + emptySlots + ' 個空政策槽位，建議立即填入。'
      : '政策槽位已填滿，可考慮依局勢更換。' };
}
function governmentAdvice(game, player) {
  ensurePlayer(player);
  var current = civ.governmentById(player.government);
  var options = availableGovernments(game, player).map(function (g) {
    var slots = g.slots.military + g.slots.economic + g.slots.diplomatic + g.slots.wildcard;
    var check = canChangeGovernment(game, player, g.id);
    return { id: g.id, name: g.name, tier: g.tier, era: g.era,
      slots: clone(g.slots), totalSlots: slots, bonus: clone(g.bonus),
      legacy: clone(g.legacy), current: g.id === player.government,
      canChange: check.ok, warning: check.warning || check.reason || '' };
  }).sort(function (a, b) { return b.tier - a.tier || b.totalSlots - a.totalSlots; });
  var best = options.filter(function (o) { return o.canChange; })[0] || null;
  return { current: current ? current.id : null, options: options,
    summary: best && current && best.tier > current.tier
      ? '可升級至「' + best.name + '」（' + best.totalSlots + ' 個政策槽位）。'
      : '現行政府「' + (current ? current.name : '無') + '」尚屬合適。' };
}
civ.scoreTech = scoreTech;
civ.techAdvice = techAdvice;
civ.scoreCivic = scoreCivic;
civ.civicAdvice = civicAdvice;
civ.policyAdvice = policyAdvice;
civ.governmentAdvice = governmentAdvice;
civ.militaryNeed = militaryNeed;
civ.unlockValue = unlockValue;

/* ---------------- 每回合總入口（供主迴圈呼叫） ---------------- */
function civTechTurn(game, player) {
  ensureGame(game); ensurePlayer(player);
  var out = { player: player.id };
  out.government = governmentTurn(game, player);
  out.tech = techTurn(game, player);
  out.culture = cultureTurn(game, player);
  out.greatPeople = greatPeopleTurn(game, player);
  out.space = spaceTurn(game, player);
  out.era = playerEra(player);
  out.eraName = eraName(out.era);
  out.age = ageEffects(player);
  out.policyEffects = civ.policyEffects(player, game);
  return out;
}
function allPlayersTurn(game) {
  ensureGame(game);
  var results = game.players.filter(function (p) { return !p.eliminated; })
    .map(function (p) { return civTechTurn(game, p); });
  var eraCheck = checkWorldEraAdvance(game);
  return { results: results, worldEra: eraCheck };
}
civ.civTechTurn = civTechTurn;
civ.allPlayersTurn = allPlayersTurn;

/* ---------------- 摘要／序列化輔助（供 UI 與存檔） ---------------- */
function playerSummary(game, player) {
  ensurePlayer(player);
  var era = playerEra(player);
  var tech = player.currentTech ? civ.techById(player.currentTech) : null;
  var civic = player.currentCivic ? civ.civicById(player.currentCivic) : null;
  var gov = civ.governmentById(player.government);
  return { id: player.id, name: playerName(player), era: era, eraName: eraName(era),
    age: player.age, ageName: AGE_NAMES[player.age] || player.age,
    eraScore: num(player.eraScore, 0),
    techCount: keys(player.techs).filter(function (k) { return player.techs[k]; }).length,
    civicCount: keys(player.civics).filter(function (k) { return player.civics[k]; }).length,
    currentTech: tech ? { id: tech.id, name: tech.name,
      progress: techProgress(player, tech.id), cost: techCost(game, player, tech),
      turns: turnsToTech(game, player, tech.id) } : null,
    currentCivic: civic ? { id: civic.id, name: civic.name,
      progress: civicProgressOf(player, civic.id), cost: civicCost(game, player, civic),
      turns: turnsToCivic(game, player, civic.id) } : null,
    government: gov ? { id: gov.id, name: gov.name } : null,
    policies: (player.policies || []).map(policyIdOf),
    slots: policySlots(player, game),
    sciencePerTurn: sciencePerTurn(game, player),
    culturePerTurn: culturePerTurn(game, player),
    tourismPerTurn: tourismPerTurn(game, player),
    visitingTourists: visitingTouristsOf(game, player),
    domesticTourists: domesticTouristsOf(player),
    greatPeoplePoints: clone(player.greatPeoplePoints),
    futureTechCount: num(player.futureTechCount, 0),
    futureCivicCount: num(player.futureCivicCount, 0) };
}
function progressPercent(progress, cost) {
  if (!cost || !isFinite(cost)) return 0;
  return clamp(Math.round(progress / cost * 100), 0, 100);
}
function formatTurns(turns) {
  if (!isFinite(turns)) return '∞ 回合';
  if (turns <= 0) return '即將完成';
  return turns + ' 回合';
}
civ.playerSummary = playerSummary;
civ.progressPercent = progressPercent;
civ.formatTurns = formatTurns;


/* ---------------- 樹驗證（資料完整性，供整合測試） ---------------- */
function validateTree(nodes, label) {
  var problems = [];
  var map = byId(nodes);
  var seen = {};
  nodes.forEach(function (n) {
    if (seen[n.id]) problems.push(label + ' 重複 id：' + n.id);
    seen[n.id] = 1;
    if (!(n.cost > 0)) problems.push(label + ' ' + n.id + ' 成本異常');
    if (n.era < 0 || n.era >= ERAS.length) problems.push(label + ' ' + n.id + ' 時代異常');
    n.prereqs.forEach(function (p) {
      if (!map[p]) problems.push(label + ' ' + n.id + ' 前置不存在：' + p);
      else if (map[p].era > n.era) {
        problems.push(label + ' ' + n.id + ' 前置 ' + p + ' 時代較晚');
      }
    });
  });
  /* 循環偵測（DFS 三色標記） */
  var color = {};
  function dfs(id, stack) {
    color[id] = 1;
    var node = map[id];
    if (node) {
      for (var i = 0; i < node.prereqs.length; i++) {
        var p = node.prereqs[i];
        if (!map[p]) continue;
        if (color[p] === 1) problems.push(label + ' 循環前置：' + stack.concat([id, p]).join(' → '));
        else if (!color[p]) dfs(p, stack.concat([id]));
      }
    }
    color[id] = 2;
  }
  nodes.forEach(function (n) { if (!color[n.id]) dfs(n.id, []); });
  return problems;
}
function validateData() {
  var problems = [];
  problems = problems.concat(validateTree(getTechs(), '科技'));
  problems = problems.concat(validateTree(getCivics(), '市政'));
  var civicIds = byId(getCivics());
  getGovernments().forEach(function (g) {
    if (g.prereqCivic && !civicIds[g.prereqCivic]) {
      problems.push('政府 ' + g.id + ' 前置市政不存在：' + g.prereqCivic);
    }
    var total = g.slots.military + g.slots.economic + g.slots.diplomatic + g.slots.wildcard;
    if (total <= 0) problems.push('政府 ' + g.id + ' 無政策槽位');
  });
  getPolicies().forEach(function (p) {
    if (['military', 'economic', 'diplomatic', 'wildcard', 'dark', 'golden']
        .indexOf(p.type) < 0) problems.push('政策 ' + p.id + ' 類型異常：' + p.type);
    if (p.prereqCivic && !civicIds[p.prereqCivic]) {
      problems.push('政策 ' + p.id + ' 前置市政不存在：' + p.prereqCivic);
    }
  });
  getGreatPeople().forEach(function (p) {
    if (!GREAT_PERSON_TYPES[p.type]) problems.push('偉人 ' + p.id + ' 類型異常：' + p.type);
    if (p.effect && p.effect.type && !GREAT_PERSON_EFFECTS[p.effect.type]) {
      problems.push('偉人 ' + p.id + ' 效果未註冊：' + p.effect.type);
    }
  });
  /* 市政解鎖的政策／政府是否真實存在 */
  var policyIds = byId(getPolicies()), govIds = byId(getGovernments());
  getCivics().forEach(function (c) {
    (c.unlocks.policies || []).forEach(function (pid) {
      if (!policyIds[pid]) problems.push('市政 ' + c.id + ' 解鎖不存在的政策：' + pid);
    });
    (c.unlocks.governments || []).forEach(function (gid) {
      if (!govIds[gid]) problems.push('市政 ' + c.id + ' 解鎖不存在的政府：' + gid);
    });
  });
  return { ok: problems.length === 0, problems: problems,
    counts: { techs: getTechs().length, civics: getCivics().length,
      governments: getGovernments().length, policies: getPolicies().length,
      greatPeople: getGreatPeople().length } };
}
civ.validateData = validateData;
civ.validateTree = validateTree;

/* ---------------- AI 自動決策（供電腦文明） ---------------- */
function aiChooseResearch(game, player, personality) {
  ensurePlayer(player);
  var advice = techAdvice(game, player, 10).advice;
  if (!advice.length) return null;
  var weights = { science: 1, military: 0, culture: 0 };
  if (personality === 'warmonger') weights.military = 30;
  if (personality === 'scientist') weights.science = 2;
  var best = advice.map(function (a) {
    var tech = civ.techById(a.id);
    var military = (tech.unlocks.units || []).filter(function (u) {
      return MILITARY_UNITS.indexOf(u) >= 0;
    }).length;
    var science = (tech.unlocks.districts || []).indexOf('campus') >= 0 ||
      (tech.unlocks.buildings || []).some(function (b) {
        return /library|university|research/.test(b);
      }) ? 15 : 0;
    return { id: a.id, score: a.score + military * weights.military + science * weights.science };
  }).sort(function (a, b) { return b.score - a.score; })[0];
  return setResearch(game, player, best.id);
}
function aiChooseCivic(game, player, personality) {
  ensurePlayer(player);
  var advice = civicAdvice(game, player, 10).advice;
  if (!advice.length) return null;
  var best = advice[0];
  if (personality === 'cultural') {
    var culturePick = advice.filter(function (a) {
      var c = civ.civicById(a.id);
      return (c.unlocks.districts || []).indexOf('theater_square') >= 0 ||
        (c.unlocks.policies || []).length >= 2;
    })[0];
    if (culturePick) best = culturePick;
  }
  return setCivic(game, player, best.id);
}
function aiChooseGovernment(game, player, personality) {
  ensurePlayer(player);
  var options = availableGovernments(game, player).filter(function (g) {
    return g.id !== player.government;
  });
  if (!options.length) return null;
  var current = civ.governmentById(player.government);
  var scored = options.map(function (g) {
    var score = g.tier * 20 + g.slots.military * 3 + g.slots.economic * 3 +
      g.slots.diplomatic * 2 + g.slots.wildcard * 4;
    if (personality === 'warmonger') score += g.slots.military * 6;
    if (personality === 'trader') score += g.slots.economic * 6;
    if (personality === 'diplomat') score += g.slots.diplomatic * 6;
    if ((player.govHistory || []).indexOf(g.id) >= 0) score -= 25; /* 避免無政府 */
    return { gov: g, score: score };
  }).sort(function (a, b) { return b.score - a.score; });
  if (current && scored[0].gov.tier <= current.tier &&
      personality !== 'warmonger') return null; /* 不降級 */
  return changeGovernment(game, player, scored[0].gov.id);
}
function aiChoosePolicies(game, player, personality) {
  ensurePlayer(player);
  var slots = policySlots(player, game);
  var candidates = availablePolicies(game, player).map(function (p) {
    var value = sum(keys(p.effects), function (k) { return Math.abs(num(p.effects[k], 0)); });
    if (personality === 'warmonger' && p.type === 'military') value *= 1.8;
    if (personality === 'scientist' && p.effects.sciencePercent) value *= 1.8;
    if (personality === 'cultural' && (p.effects.culturePercent || p.effects.tourismPercent)) value *= 1.8;
    if (personality === 'trader' && p.effects.goldPercent) value *= 1.8;
    return { policy: p, value: value };
  }).sort(function (a, b) { return b.value - a.value; });
  var chosen = [];
  candidates.forEach(function (c) {
    if (chosen.length >= slots.total) return;
    var trial = chosen.concat([c.policy.id]);
    if (validatePolicies(game, player, trial).ok) chosen = trial;
  });
  return setPolicies(game, player, chosen);
}
function aiTurn(game, player, personality) {
  ensureGame(game); ensurePlayer(player);
  var actions = [];
  if (!player.currentTech) {
    var r = aiChooseResearch(game, player, personality);
    if (r && r.ok) actions.push('研究「' + r.tech.name + '」');
  }
  if (!player.currentCivic) {
    var c = aiChooseCivic(game, player, personality);
    if (c && c.ok) actions.push('市政「' + c.civic.name + '」');
  }
  var gov = aiChooseGovernment(game, player, personality);
  if (gov && gov.ok) actions.push('採用政府「' + gov.government.name + '」');
  var pol = aiChoosePolicies(game, player, personality);
  if (pol && pol.ok) actions.push('配置 ' + pol.policies.length + ' 張政策');
  var ready = availableGreatPeople(game, player).filter(function (p) { return p.canRecruit; });
  ready.forEach(function (p) {
    var rec = recruitGreatPerson(game, player, p.id, 'points');
    if (rec.ok) actions.push('招募「' + p.name + '」');
  });
  var ded = DEDICATIONS.filter(function (d) {
    return d.ages.indexOf(player.age) >= 0 &&
      (player.dedications || []).indexOf(d.id) < 0;
  })[0];
  if (ded && (player.dedications || []).length < (player.age === 'heroic' ? 3 : 1)) {
    var chosen = chooseDedication(game, player, ded.id);
    if (chosen.ok) actions.push('時代專注「' + ded.name + '」');
  }
  return { actions: actions };
}
civ.aiChooseResearch = aiChooseResearch;
civ.aiChooseCivic = aiChooseCivic;
civ.aiChooseGovernment = aiChooseGovernment;
civ.aiChoosePolicies = aiChoosePolicies;
civ.aiTurn = aiTurn;

/* ---------------- 預測與競賽分析 ---------------- */
function eraProgress(game, player) {
  ensurePlayer(player);
  var era = playerEra(player);
  var inEra = getTechs().filter(function (t) { return t.era === era; });
  var doneInEra = inEra.filter(function (t) { return has(player.techs, t.id); });
  var nextEraTechs = getTechs().filter(function (t) { return t.era === era + 1; });
  var reachable = nextEraTechs.filter(function (t) {
    return canResearch(game, player, t.id).ok;
  });
  return { era: era, eraName: eraName(era),
    techsInEra: inEra.length, doneInEra: doneInEra.length,
    percent: inEra.length ? Math.round(doneInEra.length / inEra.length * 100) : 100,
    nextEra: era + 1 < ERAS.length ? eraName(era + 1) : null,
    reachableNextEra: reachable.map(function (t) { return t.id; }) };
}
function greatPeopleRace(game, type) {
  ensureGame(game);
  var person = nextGreatPerson(game, type);
  if (!person) return { type: type, person: null, racers: [] };
  var racers = game.players.filter(function (p) { return !p.eliminated; })
    .map(function (p) {
      ensurePlayer(p);
      var have = num(p.greatPeoplePoints[type], 0);
      var per = num(greatPeoplePointsPerTurn(game, p)[type], 0);
      return { player: p.id, name: playerName(p), points: have, perTurn: per,
        turnsLeft: have >= person.cost ? 0
          : per > 0 ? ceil((person.cost - have) / per) : Infinity };
    }).sort(function (a, b) { return a.turnsLeft - b.turnsLeft || b.points - a.points; });
  return { type: type, typeName: GREAT_PERSON_TYPES[type] || type,
    person: person, racers: racers,
    leader: racers.length ? racers[0].player : null,
    summary: racers.length && isFinite(racers[0].turnsLeft)
      ? racers[0].name + ' 領先，約 ' + racers[0].turnsLeft + ' 回合招募「' + person.name + '」'
      : '尚無文明接近招募「' + person.name + '」' };
}
function tourismForecast(game, player, turns) {
  ensurePlayer(player);
  var horizon = turns || 50;
  var per = tourismPerTurn(game, player);
  var vs = tourismVs(game, player);
  var others = Math.max(1, (game.players || []).length - 1);
  var projectedLifetime = num(player.lifetimeTourism, 0) + per * horizon;
  var projectedVisiting = Math.floor(projectedLifetime / (150 * others));
  var needed = vs.closestGap;
  var turnsToVictory = Infinity;
  if (per > 0 && needed > 0) {
    var touristsNeeded = needed;
    var lifetimeNeeded = (vs.visitingTourists + touristsNeeded) * 150 * others;
    turnsToVictory = ceil(Math.max(0, lifetimeNeeded - num(player.lifetimeTourism, 0)) / per);
  } else if (needed <= 0) turnsToVictory = 0;
  return { tourismPerTurn: per, horizon: horizon,
    projectedVisiting: projectedVisiting, currentVisiting: vs.visitingTourists,
    turnsToCultureVictory: turnsToVictory,
    summary: vs.cultureVictory ? '已達成文化勝利條件'
      : per <= 0 ? '目前無觀光產出，無法靠文化取勝'
      : '以目前觀光速度，約 ' + turnsToVictory + ' 回合可達成文化勝利（示意估算）' };
}
function researchPlan(game, player, targetTechId) {
  ensurePlayer(player);
  var path = techPath(player, targetTechId, game);
  if (!path.ok) return path;
  var per = sciencePerTurn(game, player);
  var steps = path.remaining.map(function (id) {
    var t = civ.techById(id);
    var cost = Math.max(0, techCost(game, player, t) - techProgress(player, id));
    return { id: id, name: t.name, era: t.era, cost: cost,
      turns: per > 0 ? ceil(cost / per) : Infinity,
      eureka: !!player.eurekas[id], eurekaDesc: t.boost ? t.boost.desc : '' };
  });
  return { ok: true, target: targetTechId, steps: steps,
    totalCost: path.totalCost,
    totalTurns: per > 0 ? ceil(path.totalCost / per) : Infinity,
    sciencePerTurn: per,
    summary: '研究至「' + (civ.techById(targetTechId) || {}).name + '」需 ' +
      steps.length + ' 項科技、約 ' + path.totalCost + ' 科學' +
      (per > 0 ? '（約 ' + ceil(path.totalCost / per) + ' 回合）' : '') };
}
function comparePlayers(game) {
  ensureGame(game);
  return game.players.filter(function (p) { return !p.eliminated; }).map(function (p) {
    var s = playerSummary(game, p);
    s.score = num(p.score, 0) + s.techCount * 5 + s.civicCount * 4 +
      s.era * 20 + s.visitingTourists * 3;
    return s;
  }).sort(function (a, b) { return b.score - a.score; });
}
civ.eraProgress = eraProgress;
civ.greatPeopleRace = greatPeopleRace;
civ.tourismForecast = tourismForecast;
civ.researchPlan = researchPlan;
civ.comparePlayers = comparePlayers;


/* ---------------- 搜尋與篩選（供 UI） ---------------- */
function searchNodes(nodes, query) {
  var q = String(query || '').trim().toLowerCase();
  if (!q) return nodes.slice();
  return nodes.filter(function (n) {
    var hay = [n.id, n.name, eraName(n.era), unlockSummary(n),
      n.boost ? n.boost.desc : ''].join(' ').toLowerCase();
    return hay.indexOf(q) >= 0;
  });
}
function searchTechs(query) { return searchNodes(getTechs(), query); }
function searchCivics(query) { return searchNodes(getCivics(), query); }
function techsByEra(era) {
  return getTechs().filter(function (t) { return t.era === eraIndex(era); });
}
function civicsByEra(era) {
  return getCivics().filter(function (c) { return c.era === eraIndex(era); });
}
function techCard(game, player, techId) {
  ensurePlayer(player);
  var tech = civ.techById(techId);
  if (!tech) return null;
  var check = canResearch(game, player, techId);
  var cost = techCost(game, player, tech);
  var prog = techProgress(player, techId);
  return { id: tech.id, name: tech.name, era: tech.era, eraName: eraName(tech.era),
    cost: cost, progress: prog, percent: progressPercent(prog, cost),
    turns: turnsToTech(game, player, techId),
    turnsText: formatTurns(turnsToTech(game, player, techId)),
    done: has(player.techs, techId) && !tech.repeatable,
    current: player.currentTech === techId,
    available: check.ok, lockedReason: check.ok ? '' : check.reason,
    missing: check.missing || [],
    prereqs: tech.prereqs.map(function (id) {
      var p = civ.techById(id);
      return { id: id, name: p ? p.name : id, done: has(player.techs, id) };
    }),
    unlocks: clone(tech.unlocks), unlockText: unlockSummary(tech),
    eureka: { triggered: !!player.eurekas[techId],
      desc: tech.boost ? tech.boost.desc : '' },
    score: check.ok ? scoreTech(game, player, tech) : null };
}
function civicCard(game, player, civicId) {
  ensurePlayer(player);
  var civic = civ.civicById(civicId);
  if (!civic) return null;
  var check = canResearchCivic(game, player, civicId);
  var cost = civicCost(game, player, civic);
  var prog = civicProgressOf(player, civicId);
  return { id: civic.id, name: civic.name, era: civic.era, eraName: eraName(civic.era),
    cost: cost, progress: prog, percent: progressPercent(prog, cost),
    turns: turnsToCivic(game, player, civicId),
    turnsText: formatTurns(turnsToCivic(game, player, civicId)),
    done: has(player.civics, civicId) && !civic.repeatable,
    current: player.currentCivic === civicId,
    available: check.ok, lockedReason: check.ok ? '' : check.reason,
    missing: check.missing || [],
    prereqs: civic.prereqs.map(function (id) {
      var p = civ.civicById(id);
      return { id: id, name: p ? p.name : id, done: has(player.civics, id) };
    }),
    unlocks: clone(civic.unlocks), unlockText: unlockSummary(civic),
    inspiration: { triggered: !!player.inspirations[civicId],
      desc: civic.boost ? civic.boost.desc : '' },
    score: check.ok ? scoreCivic(game, player, civic) : null };
}
function policyCard(game, player, policyId) {
  ensurePlayer(player);
  var pol = civ.policyById(policyId);
  if (!pol) return null;
  var current = (player.policies || []).map(policyIdOf);
  return { id: pol.id, name: pol.name, type: pol.type,
    typeName: POLICY_TYPE_NAMES[pol.type] || pol.type, desc: pol.desc,
    effects: clone(pol.effects), unlocked: policyUnlocked(player, pol),
    active: current.indexOf(pol.id) >= 0,
    assignedSlot: (player.policyAssignment || {})[pol.id] || null,
    prereqCivic: pol.prereqCivic,
    prereqName: pol.prereqCivic && civ.civicById(pol.prereqCivic)
      ? civ.civicById(pol.prereqCivic).name : null };
}
function governmentCard(game, player, govId) {
  ensurePlayer(player);
  var gov = civ.governmentById(govId);
  if (!gov) return null;
  var check = canChangeGovernment(game, player, govId);
  return { id: gov.id, name: gov.name, tier: gov.tier, era: gov.era,
    eraName: eraName(gov.era), slots: clone(gov.slots),
    totalSlots: gov.slots.military + gov.slots.economic +
      gov.slots.diplomatic + gov.slots.wildcard,
    bonus: clone(gov.bonus), legacy: clone(gov.legacy),
    current: player.government === govId,
    unlocked: governmentUnlocked(player, gov),
    canChange: check.ok, warning: check.warning || check.reason || '',
    turnsInPower: num((player.govTurns || {})[govId], 0) };
}
civ.searchTechs = searchTechs;
civ.searchCivics = searchCivics;
civ.techsByEra = techsByEra;
civ.civicsByEra = civicsByEra;
civ.techCard = techCard;
civ.civicCard = civicCard;
civ.policyCard = policyCard;
civ.governmentCard = governmentCard;

/* ---------------- 存檔修復與一致性 ---------------- */
function sanitizePlayer(game, player) {
  ensurePlayer(player);
  var fixes = [];
  /* 移除不存在的科技／市政／政策 */
  keys(player.techs).forEach(function (id) {
    if (!civ.techById(id)) { delete player.techs[id]; fixes.push('移除未知科技 ' + id); }
  });
  keys(player.civics).forEach(function (id) {
    if (!civ.civicById(id)) { delete player.civics[id]; fixes.push('移除未知市政 ' + id); }
  });
  var beforePolicies = (player.policies || []).length;
  player.policies = (player.policies || []).map(policyIdOf).filter(function (id) {
    return id && civ.policyById(id) && policyUnlocked(player, civ.policyById(id));
  });
  if (player.policies.length !== beforePolicies) fixes.push('清理無效政策');
  var validation = validatePolicies(game, player, player.policies);
  if (!validation.ok) {
    /* 逐張保留合法者 */
    var kept = [];
    player.policies.forEach(function (id) {
      if (validatePolicies(game, player, kept.concat([id])).ok) kept.push(id);
    });
    player.policies = kept;
    fixes.push('政策槽位超限，已修剪');
  }
  if (player.currentTech && !canResearch(game, player, player.currentTech).ok) {
    fixes.push('目前研究無效，已重新挑選');
    player.currentTech = null;
    nextResearch(game, player);
  }
  if (player.currentCivic && !canResearchCivic(game, player, player.currentCivic).ok) {
    fixes.push('目前市政無效，已重新挑選');
    player.currentCivic = null;
    nextCivic(game, player);
  }
  if (!civ.governmentById(player.government)) {
    player.government = 'chiefdom';
    fixes.push('政府無效，重置為酋邦');
  }
  keys(player.researchProgress).forEach(function (id) {
    if (player.researchProgress[id] < 0) player.researchProgress[id] = 0;
  });
  keys(player.civicProgress).forEach(function (id) {
    if (player.civicProgress[id] < 0) player.civicProgress[id] = 0;
  });
  keys(player.greatPeoplePoints).forEach(function (t) {
    if (player.greatPeoplePoints[t] < 0) player.greatPeoplePoints[t] = 0;
  });
  player.eraIndex = playerEra(player);
  return { ok: true, fixes: fixes };
}
function sanitizeGame(game) {
  ensureGame(game);
  var results = game.players.map(function (p) {
    return { player: p.id, fixes: sanitizePlayer(game, p).fixes };
  });
  /* 偉人 claimed 去重並移除未知 */
  var seen = {};
  game.greatPeople.claimed = (game.greatPeople.claimed || []).filter(function (id) {
    if (seen[id] || !civ.greatPersonById(id)) return false;
    seen[id] = 1;
    return true;
  });
  return { ok: true, players: results };
}
civ.sanitizePlayer = sanitizePlayer;
civ.sanitizeGame = sanitizeGame;

/* ---------------- 勝利進度總覽 ---------------- */
function victoryProgress(game, player) {
  ensureGame(game); ensurePlayer(player);
  var tourism = tourismVs(game, player);
  var space = scienceVictoryProgress(player);
  var techTotal = getTechs().filter(function (t) { return !t.repeatable; }).length;
  var techDone = keys(player.techs).filter(function (k) { return player.techs[k]; }).length;
  var civicTotal = getCivics().filter(function (c) { return !c.repeatable; }).length;
  var civicDone = keys(player.civics).filter(function (k) { return player.civics[k]; }).length;
  return {
    science: { percent: Math.round(techDone / Math.max(1, techTotal) * 100),
      techs: techDone, totalTechs: techTotal, space: space,
      summary: space.summary },
    culture: { visiting: tourism.visitingTourists,
      opponents: tourism.opponents, won: tourism.cultureVictory,
      tourismPerTurn: tourism.tourismPerTurn, summary: tourism.summary,
      forecast: tourismForecast(game, player, 50) },
    civics: { percent: Math.round(civicDone / Math.max(1, civicTotal) * 100),
      civics: civicDone, totalCivics: civicTotal },
    era: eraProgress(game, player),
    age: ageEffects(player),
    summary: playerName(player) + '：' + eraName(playerEra(player)) + '／' +
      (AGE_NAMES[player.age] || player.age) + '，科技 ' + techDone + '／' + techTotal +
      '，市政 ' + civicDone + '／' + civicTotal + '。'
  };
}
function techHistory(player) {
  ensurePlayer(player);
  return getTechs().filter(function (t) { return has(player.techs, t.id); })
    .sort(function (a, b) { return a.era - b.era || a.cost - b.cost; })
    .map(function (t) {
      return { id: t.id, name: t.name, era: t.era, eraName: eraName(t.era),
        eureka: !!player.eurekas[t.id], unlockText: unlockSummary(t) };
    });
}
function civicHistory(player) {
  ensurePlayer(player);
  return getCivics().filter(function (c) { return has(player.civics, c.id); })
    .sort(function (a, b) { return a.era - b.era || a.cost - b.cost; })
    .map(function (c) {
      return { id: c.id, name: c.name, era: c.era, eraName: eraName(c.era),
        inspiration: !!player.inspirations[c.id], unlockText: unlockSummary(c) };
    });
}
function upcomingUnlocks(game, player, limit) {
  ensurePlayer(player);
  var items = [];
  availableTechs(game, player).forEach(function (t) {
    items.push({ kind: 'tech', id: t.id, name: t.name,
      turns: turnsToTech(game, player, t.id), unlockText: unlockSummary(t) });
  });
  availableCivics(game, player).forEach(function (c) {
    items.push({ kind: 'civic', id: c.id, name: c.name,
      turns: turnsToCivic(game, player, c.id), unlockText: unlockSummary(c) });
  });
  return items.sort(function (a, b) { return a.turns - b.turns; })
    .slice(0, limit || 6);
}
function greatPeopleSummary(game, player) {
  ensureGame(game); ensurePlayer(player);
  var perTurn = greatPeoplePointsPerTurn(game, player);
  return availableGreatPeople(game, player).map(function (p) {
    var have = num(player.greatPeoplePoints[p.type], 0);
    var rate = num(perTurn[p.type], 0);
    return { id: p.id, name: p.name, type: p.type, typeName: p.typeName,
      eraName: p.eraName, desc: p.desc, cost: p.cost, have: have,
      perTurn: rate, percent: progressPercent(have, p.cost),
      turnsLeft: have >= p.cost ? 0 : rate > 0 ? ceil((p.cost - have) / rate) : Infinity,
      patronage: patronageCost(game, player, civ.greatPersonById(p.id)) };
  });
}
civ.victoryProgress = victoryProgress;
civ.techHistory = techHistory;
civ.civicHistory = civicHistory;
civ.upcomingUnlocks = upcomingUnlocks;
civ.greatPeopleSummary = greatPeopleSummary;


/* ---------------- 模組資訊 ---------------- */
civ.techModuleInfo = function () {
  var data = validateData();
  return { name: 'civ-tech', version: '1.0.0',
    description: '科技／市政／政府政策／文化觀光／偉人／時代分數',
    usingFallback: { techs: !civ.TECHS, civics: !civ.CIVICS,
      governments: !civ.GOVERNMENTS, policies: !civ.POLICIES,
      greatPeople: !civ.GREAT_PEOPLE },
    counts: data.counts, dataValid: data.ok, problems: data.problems };
};

})();
