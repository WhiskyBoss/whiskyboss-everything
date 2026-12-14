// WhiskyBoss Everything #1002 — civ 模組資料層（civ-data.js）
// 內容表（時代/地形/資源/科技/市政/單位/建築/區域/奇觀/政體/政策/文明/
// 城邦/宗教/偉人/晉升/自然奇觀/難度/地圖/勝利）與查詢、成本、產出、驗證邏輯。
// 純邏輯、無 DOM 依賴，可在 Node vm 以 stub KOS={} 載入；跨模組引用僅在呼叫時經 civ.*。
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var civ = KOS.civ || (KOS.civ = {});

  civ.ERAS = [
    {
      id: "ancient", name: "遠古時代", icon: "🏺", index: 0, startYear: -4000, endYear: -800,
      scoreThresholds: {darkBelow: 11, goldenAt: 24}, desc: "第一批城市在河流與海岸邊誕生，文字與農業改變了人類的生活。"
    },
    {
      id: "classical", name: "古典時代", icon: "🏛️", index: 1, startYear: -800, endYear: 500,
      scoreThresholds: {darkBelow: 14, goldenAt: 28}, desc: "帝國、哲學與貿易網絡興起，道路把遙遠的城市連在一起。"
    },
    {
      id: "medieval", name: "中世紀", icon: "🏰", index: 2, startYear: 500, endYear: 1450,
      scoreThresholds: {darkBelow: 16, goldenAt: 32}, desc: "城堡、信仰與騎士主導大地，行會與大學在城牆內萌芽。"
    },
    {
      id: "renaissance", name: "文藝復興", icon: "🎨", index: 3, startYear: 1450, endYear: 1750,
      scoreThresholds: {darkBelow: 18, goldenAt: 36}, desc: "印刷、遠洋航行與藝術復興，把世界地圖重新描繪一遍。"
    },
    {
      id: "industrial", name: "工業時代", icon: "🏭", index: 4, startYear: 1750, endYear: 1900,
      scoreThresholds: {darkBelow: 20, goldenAt: 40}, desc: "蒸汽與鋼鐵驅動工廠與鐵路，城市人口爆炸性成長。"
    },
    {
      id: "modern", name: "現代", icon: "✈️", index: 5, startYear: 1900, endYear: 1945,
      scoreThresholds: {darkBelow: 22, goldenAt: 44}, desc: "飛機、無線電與大眾媒體縮短距離，意識形態正面交鋒。"
    },
    {
      id: "atomic", name: "原子時代", icon: "☢️", index: 6, startYear: 1945, endYear: 1990,
      scoreThresholds: {darkBelow: 24, goldenAt: 48}, desc: "核能、太空競賽與冷戰格局重塑全球秩序。"
    },
    {
      id: "information", name: "資訊時代", icon: "💻", index: 7, startYear: 1990, endYear: 2050,
      scoreThresholds: {darkBelow: 26, goldenAt: 52}, desc: "網際網路與人工智慧把文明推向數位邊界。"
    },
    {
      id: "future", name: "未來時代", icon: "🚀", index: 8, startYear: 2050, endYear: 9999,
      scoreThresholds: {darkBelow: 28, goldenAt: 56}, desc: "星際航行與氣候工程決定文明的最終命運。"
    }
  ];

  civ.TERRAINS = [
    {
      id: "ocean", name: "海洋", icon: "🌊", era: 0,
      yields: {food: 1, production: 0, gold: 1, science: 0, culture: 0, faith: 0}, moveCost: 1, defenseBonus: 0,
      impassable: false, water: true, freshWater: false, appeal: 1, desc: "深邃的遠洋，早期船隻難以穿越，後期是貿易與海軍的舞台。"
    },
    {
      id: "coast", name: "海岸", icon: "🏖️", era: 0,
      yields: {food: 2, production: 0, gold: 1, science: 0, culture: 0, faith: 0}, moveCost: 1, defenseBonus: 0,
      impassable: false, water: true, freshWater: false, appeal: 2, desc: "淺海水域，漁業與港口的天然所在。"
    },
    {
      id: "grassland", name: "草原", icon: "🌿", era: 0,
      yields: {food: 2, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, moveCost: 1, defenseBonus: 0,
      impassable: false, water: false, freshWater: false, appeal: 0, desc: "肥沃平原，糧食充足，適合農耕與早期定居。"
    },
    {
      id: "plains", name: "平原", icon: "🌾", era: 0,
      yields: {food: 1, production: 1, gold: 0, science: 0, culture: 0, faith: 0}, moveCost: 1, defenseBonus: 0,
      impassable: false, water: false, freshWater: false, appeal: 0, desc: "糧食與產能兼備，是建城與生產的均衡選擇。"
    },
    {
      id: "desert", name: "沙漠", icon: "🏜️", era: 0,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, moveCost: 1, defenseBonus: 0,
      impassable: false, water: false, freshWater: false, appeal: -1, desc: "乾旱荒涼，但綠洲與礦產常藏身其中。"
    },
    {
      id: "tundra", name: "苔原", icon: "🌲", era: 0,
      yields: {food: 1, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, moveCost: 1, defenseBonus: 0,
      impassable: false, water: false, freshWater: false, appeal: -1, desc: "寒冷的北方大地，產出稀薄卻蘊藏戰略資源。"
    },
    {
      id: "snow", name: "雪原", icon: "❄️", era: 0,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, moveCost: 1, defenseBonus: 0,
      impassable: false, water: false, freshWater: false, appeal: -2, desc: "極地荒原，幾乎無法耕作，只能靠特殊資源立足。"
    },
    {
      id: "mountain", name: "山脈", icon: "⛰️", era: 0,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, moveCost: 99, defenseBonus: 0,
      impassable: true, water: false, freshWater: false, appeal: 4, desc: "不可通行的高峰，為校園與聖地提供絕佳相鄰加成。"
    }
  ];

  civ.FEATURES = [
    {
      id: "forest", name: "森林", icon: "🌲", era: 0,
      yields: {food: 0, production: 1, gold: 0, science: 0, culture: 0, faith: 0}, moveCost: 2, defenseBonus: 3,
      impassable: false, freshWater: false, appeal: 1, desc: "提供產能與防禦，砍伐可獲得一次性產能。"
    },
    {
      id: "rainforest", name: "雨林", icon: "🌴", era: 0,
      yields: {food: 1, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, moveCost: 2, defenseBonus: 3,
      impassable: false, freshWater: false, appeal: 0, desc: "食物豐富，為校園提供相鄰加成，開發需先清除。"
    },
    {
      id: "marsh", name: "沼澤", icon: "🪷", era: 0,
      yields: {food: 1, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, moveCost: 2, defenseBonus: -2,
      impassable: false, freshWater: true, appeal: 0, desc: "食物不少但不利防守，排乾後可改作農地。"
    },
    {
      id: "oasis", name: "綠洲", icon: "🌴", era: 0,
      yields: {food: 3, production: 0, gold: 1, science: 0, culture: 0, faith: 0}, moveCost: 1, defenseBonus: 0,
      impassable: false, freshWater: true, appeal: 3, desc: "沙漠中的生命之泉，提供淡水與豐厚食物。"
    },
    {
      id: "floodplains", name: "氾濫平原", icon: "🌊", era: 0,
      yields: {food: 3, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, moveCost: 1, defenseBonus: 0,
      impassable: false, freshWater: true, appeal: -1, desc: "河水定期氾濫帶來肥沃土壤，但洪水也可能造成損害。"
    },
    {
      id: "reef", name: "珊瑚礁", icon: "🪸", era: 0,
      yields: {food: 1, production: 1, gold: 1, science: 0, culture: 0, faith: 0}, moveCost: 1, defenseBonus: 0,
      impassable: false, freshWater: false, appeal: 2, desc: "海洋生態寶庫，鄰近校園可獲得科學加成。"
    },
    {
      id: "ice", name: "冰層", icon: "🧊", era: 0,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, moveCost: 99, defenseBonus: 0,
      impassable: true, freshWater: false, appeal: 0, desc: "極地海冰，船隻無法通行，暖化後可能融化。"
    },
    {
      id: "volcano", name: "火山", icon: "🌋", era: 0,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, moveCost: 99, defenseBonus: 0,
      impassable: true, freshWater: false, appeal: 3, desc: "不可通行的活火山，噴發後周邊土地變得肥沃。"
    },
    {
      id: "geothermal", name: "地熱裂縫", icon: "♨️", era: 0,
      yields: {food: 0, production: 0, gold: 0, science: 1, culture: 0, faith: 0}, moveCost: 1, defenseBonus: 0,
      impassable: false, freshWater: false, appeal: 1, desc: "地熱蒸氣提供科學產出，適合建造校園與工業區。"
    }
  ];

  civ.RESOURCES = [
    {
      id: "wheat", name: "小麥", icon: "🌾", type: "bonus", era: 0,
      yields: {food: 1, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, improvement: "farm",
      techReveal: null, terrains: ["grassland", "plains", "floodplains"], features: [], amenity: 0,
      strategicAmount: 0, desc: "小麥，加成資源提升地塊產出。"
    },
    {
      id: "rice", name: "稻米", icon: "🍚", type: "bonus", era: 0,
      yields: {food: 1, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, improvement: "farm",
      techReveal: null, terrains: ["grassland", "plains"], features: ["marsh"], amenity: 0, strategicAmount: 0,
      desc: "稻米，加成資源提升地塊產出。"
    },
    {
      id: "cattle", name: "牛群", icon: "🐄", type: "bonus", era: 0,
      yields: {food: 1, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, improvement: "pasture",
      techReveal: null, terrains: ["grassland", "plains"], features: [], amenity: 0, strategicAmount: 0,
      desc: "牛群，加成資源提升地塊產出。"
    },
    {
      id: "sheep", name: "羊群", icon: "🐑", type: "bonus", era: 0,
      yields: {food: 1, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, improvement: "pasture",
      techReveal: null, terrains: ["grassland", "plains", "tundra"], features: [], amenity: 0, strategicAmount: 0,
      desc: "羊群，加成資源提升地塊產出。"
    },
    {
      id: "deer", name: "鹿群", icon: "🦌", type: "bonus", era: 0,
      yields: {food: 0, production: 1, gold: 0, science: 0, culture: 0, faith: 0}, improvement: "camp",
      techReveal: null, terrains: ["tundra", "grassland"], features: ["forest"], amenity: 0, strategicAmount: 0,
      desc: "鹿群，加成資源提升地塊產出。"
    },
    {
      id: "fish", name: "魚群", icon: "🐟", type: "bonus", era: 0,
      yields: {food: 1, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, improvement: "fishingBoats",
      techReveal: null, terrains: ["coast", "ocean"], features: [], amenity: 0, strategicAmount: 0,
      desc: "魚群，加成資源提升地塊產出。"
    },
    {
      id: "crabs", name: "螃蟹", icon: "🦀", type: "bonus", era: 0,
      yields: {food: 0, production: 0, gold: 2, science: 0, culture: 0, faith: 0}, improvement: "fishingBoats",
      techReveal: null, terrains: ["coast"], features: [], amenity: 0, strategicAmount: 0, desc: "螃蟹，加成資源提升地塊產出。"
    },
    {
      id: "stone", name: "石材", icon: "🪨", type: "bonus", era: 0,
      yields: {food: 0, production: 1, gold: 0, science: 0, culture: 0, faith: 0}, improvement: "quarry",
      techReveal: null, terrains: ["grassland", "plains", "desert"], features: [], amenity: 0, strategicAmount: 0,
      desc: "石材，加成資源提升地塊產出。"
    },
    {
      id: "copper", name: "銅礦", icon: "🟠", type: "bonus", era: 0,
      yields: {food: 0, production: 0, gold: 2, science: 0, culture: 0, faith: 0}, improvement: "mine",
      techReveal: null, terrains: ["grassland", "plains", "desert", "tundra"], features: [], amenity: 0,
      strategicAmount: 0, desc: "銅礦，加成資源提升地塊產出。"
    },
    {
      id: "banana", name: "香蕉", icon: "🍌", type: "bonus", era: 0,
      yields: {food: 1, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, improvement: "plantation",
      techReveal: null, terrains: ["grassland", "plains"], features: ["rainforest"], amenity: 0,
      strategicAmount: 0, desc: "香蕉，加成資源提升地塊產出。"
    },
    {
      id: "maize", name: "玉米", icon: "🌽", type: "bonus", era: 0,
      yields: {food: 1, production: 0, gold: 1, science: 0, culture: 0, faith: 0}, improvement: "farm",
      techReveal: null, terrains: ["grassland", "plains"], features: [], amenity: 0, strategicAmount: 0,
      desc: "玉米，加成資源提升地塊產出。"
    },
    {
      id: "bison", name: "野牛", icon: "🦬", type: "bonus", era: 0,
      yields: {food: 1, production: 1, gold: 0, science: 0, culture: 0, faith: 0}, improvement: "camp",
      techReveal: null, terrains: ["plains", "grassland"], features: [], amenity: 0, strategicAmount: 0,
      desc: "野牛，加成資源提升地塊產出。"
    },
    {
      id: "silk", name: "絲綢", icon: "🧵", type: "luxury", era: 1,
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 1, faith: 0}, improvement: "plantation",
      techReveal: null, terrains: ["grassland", "plains"], features: ["forest"], amenity: 1, strategicAmount: 0,
      desc: "絲綢，奢侈品可為城市提供宜居度。"
    },
    {
      id: "spices", name: "香料", icon: "🌶️", type: "luxury", era: 1,
      yields: {food: 1, production: 0, gold: 1, science: 0, culture: 0, faith: 0}, improvement: "plantation",
      techReveal: null, terrains: ["grassland", "plains"], features: ["rainforest"], amenity: 1,
      strategicAmount: 0, desc: "香料，奢侈品可為城市提供宜居度。"
    },
    {
      id: "wine", name: "葡萄酒", icon: "🍷", type: "luxury", era: 1,
      yields: {food: 1, production: 0, gold: 1, science: 0, culture: 0, faith: 0}, improvement: "plantation",
      techReveal: null, terrains: ["grassland", "plains"], features: [], amenity: 1, strategicAmount: 0,
      desc: "葡萄酒，奢侈品可為城市提供宜居度。"
    },
    {
      id: "incense", name: "薰香", icon: "🪔", type: "luxury", era: 0,
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 0, faith: 1}, improvement: "plantation",
      techReveal: null, terrains: ["desert", "plains"], features: [], amenity: 1, strategicAmount: 0,
      desc: "薰香，奢侈品可為城市提供宜居度。"
    },
    {
      id: "dyes", name: "染料", icon: "🎨", type: "luxury", era: 1,
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 0, faith: 1}, improvement: "plantation",
      techReveal: null, terrains: ["grassland", "plains"], features: ["rainforest", "forest"], amenity: 1,
      strategicAmount: 0, desc: "染料，奢侈品可為城市提供宜居度。"
    },
    {
      id: "ivory", name: "象牙", icon: "🐘", type: "luxury", era: 0,
      yields: {food: 0, production: 1, gold: 1, science: 0, culture: 0, faith: 0}, improvement: "camp",
      techReveal: null, terrains: ["plains", "grassland"], features: [], amenity: 1, strategicAmount: 0,
      desc: "象牙，奢侈品可為城市提供宜居度。"
    },
    {
      id: "furs", name: "毛皮", icon: "🦊", type: "luxury", era: 0,
      yields: {food: 1, production: 0, gold: 1, science: 0, culture: 0, faith: 0}, improvement: "camp",
      techReveal: null, terrains: ["tundra", "snow"], features: ["forest"], amenity: 1, strategicAmount: 0,
      desc: "毛皮，奢侈品可為城市提供宜居度。"
    },
    {
      id: "jade", name: "玉石", icon: "💚", type: "luxury", era: 0,
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 1, faith: 0}, improvement: "mine",
      techReveal: null, terrains: ["grassland", "plains", "tundra"], features: [], amenity: 1, strategicAmount: 0,
      desc: "玉石，奢侈品可為城市提供宜居度。"
    },
    {
      id: "diamonds", name: "鑽石", icon: "💎", type: "luxury", era: 1,
      yields: {food: 0, production: 0, gold: 3, science: 0, culture: 0, faith: 0}, improvement: "mine",
      techReveal: null, terrains: ["grassland", "plains", "desert", "tundra"], features: [], amenity: 1,
      strategicAmount: 0, desc: "鑽石，奢侈品可為城市提供宜居度。"
    },
    {
      id: "goldOre", name: "金礦", icon: "🪙", type: "luxury", era: 0,
      yields: {food: 0, production: 0, gold: 3, science: 0, culture: 0, faith: 0}, improvement: "mine",
      techReveal: null, terrains: ["grassland", "plains", "desert", "tundra"], features: [], amenity: 1,
      strategicAmount: 0, desc: "金礦，奢侈品可為城市提供宜居度。"
    },
    {
      id: "silver", name: "銀礦", icon: "🥈", type: "luxury", era: 0,
      yields: {food: 0, production: 0, gold: 3, science: 0, culture: 0, faith: 0}, improvement: "mine",
      techReveal: null, terrains: ["grassland", "plains", "desert", "tundra"], features: [], amenity: 1,
      strategicAmount: 0, desc: "銀礦，奢侈品可為城市提供宜居度。"
    },
    {
      id: "pearls", name: "珍珠", icon: "🦪", type: "luxury", era: 1,
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 0, faith: 1}, improvement: "fishingBoats",
      techReveal: null, terrains: ["coast"], features: [], amenity: 1, strategicAmount: 0,
      desc: "珍珠，奢侈品可為城市提供宜居度。"
    },
    {
      id: "whales", name: "鯨魚", icon: "🐳", type: "luxury", era: 2,
      yields: {food: 1, production: 1, gold: 1, science: 0, culture: 0, faith: 0}, improvement: "fishingBoats",
      techReveal: null, terrains: ["coast", "ocean"], features: [], amenity: 1, strategicAmount: 0,
      desc: "鯨魚，奢侈品可為城市提供宜居度。"
    },
    {
      id: "turtles", name: "海龜", icon: "🐢", type: "luxury", era: 1,
      yields: {food: 0, production: 0, gold: 1, science: 1, culture: 0, faith: 0}, improvement: "fishingBoats",
      techReveal: null, terrains: ["coast"], features: [], amenity: 1, strategicAmount: 0,
      desc: "海龜，奢侈品可為城市提供宜居度。"
    },
    {
      id: "tea", name: "茶葉", icon: "🍵", type: "luxury", era: 1,
      yields: {food: 0, production: 0, gold: 1, science: 1, culture: 0, faith: 0}, improvement: "plantation",
      techReveal: null, terrains: ["grassland", "plains"], features: ["forest"], amenity: 1, strategicAmount: 0,
      desc: "茶葉，奢侈品可為城市提供宜居度。"
    },
    {
      id: "coffee", name: "咖啡", icon: "☕", type: "luxury", era: 3,
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 1, faith: 0}, improvement: "plantation",
      techReveal: null, terrains: ["grassland", "plains"], features: ["rainforest"], amenity: 1,
      strategicAmount: 0, desc: "咖啡，奢侈品可為城市提供宜居度。"
    },
    {
      id: "cocoa", name: "可可", icon: "🍫", type: "luxury", era: 3,
      yields: {food: 0, production: 0, gold: 3, science: 0, culture: 0, faith: 0}, improvement: "plantation",
      techReveal: null, terrains: ["grassland", "plains"], features: ["rainforest"], amenity: 1,
      strategicAmount: 0, desc: "可可，奢侈品可為城市提供宜居度。"
    },
    {
      id: "tobacco", name: "菸草", icon: "🍂", type: "luxury", era: 3,
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 0, faith: 1}, improvement: "plantation",
      techReveal: null, terrains: ["grassland", "plains"], features: [], amenity: 1, strategicAmount: 0,
      desc: "菸草，奢侈品可為城市提供宜居度。"
    },
    {
      id: "amber", name: "琥珀", icon: "🟡", type: "luxury", era: 0,
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 1, faith: 0}, improvement: "mine",
      techReveal: null, terrains: ["grassland", "plains", "tundra"], features: ["forest"], amenity: 1,
      strategicAmount: 0, desc: "琥珀，奢侈品可為城市提供宜居度。"
    },
    {
      id: "salt", name: "鹽礦", icon: "🧂", type: "luxury", era: 0,
      yields: {food: 1, production: 0, gold: 1, science: 0, culture: 0, faith: 0}, improvement: "mine",
      techReveal: null, terrains: ["desert", "plains", "tundra"], features: [], amenity: 1, strategicAmount: 0,
      desc: "鹽礦，奢侈品可為城市提供宜居度。"
    },
    {
      id: "marble", name: "大理石", icon: "🏛️", type: "luxury", era: 1,
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 1, faith: 0}, improvement: "quarry",
      techReveal: null, terrains: ["grassland", "plains"], features: [], amenity: 1, strategicAmount: 0,
      desc: "大理石，奢侈品可為城市提供宜居度。"
    },
    {
      id: "gypsum", name: "石膏", icon: "⚪", type: "luxury", era: 1,
      yields: {food: 0, production: 1, gold: 1, science: 0, culture: 0, faith: 0}, improvement: "mine",
      techReveal: null, terrains: ["grassland", "plains", "desert"], features: [], amenity: 1, strategicAmount: 0,
      desc: "石膏，奢侈品可為城市提供宜居度。"
    },
    {
      id: "horses", name: "馬匹", icon: "🐎", type: "strategic", era: 0,
      yields: {food: 1, production: 1, gold: 0, science: 0, culture: 0, faith: 0}, improvement: "pasture",
      techReveal: "animalHusbandry", terrains: ["grassland", "plains"], features: [], amenity: 0,
      strategicAmount: 1, desc: "馬匹，戰略資源是進階單位的命脈。"
    },
    {
      id: "iron", name: "鐵礦", icon: "⚙️", type: "strategic", era: 1,
      yields: {food: 0, production: 0, gold: 0, science: 1, culture: 0, faith: 0}, improvement: "mine",
      techReveal: "bronzeWorking", terrains: ["grassland", "plains", "desert", "tundra"], features: [],
      amenity: 0, strategicAmount: 1, desc: "鐵礦，戰略資源是進階單位的命脈。"
    },
    {
      id: "niter", name: "硝石", icon: "🧪", type: "strategic", era: 2,
      yields: {food: 1, production: 1, gold: 0, science: 0, culture: 0, faith: 0}, improvement: "mine",
      techReveal: "militaryEngineering", terrains: ["grassland", "plains", "desert", "tundra"], features: [],
      amenity: 0, strategicAmount: 1, desc: "硝石，戰略資源是進階單位的命脈。"
    },
    {
      id: "coal", name: "煤炭", icon: "⚫", type: "strategic", era: 4,
      yields: {food: 0, production: 2, gold: 0, science: 0, culture: 0, faith: 0}, improvement: "mine",
      techReveal: "industrialization", terrains: ["grassland", "plains", "tundra"], features: [], amenity: 0,
      strategicAmount: 1, desc: "煤炭，戰略資源是進階單位的命脈。"
    },
    {
      id: "oil", name: "石油", icon: "🛢️", type: "strategic", era: 5,
      yields: {food: 0, production: 3, gold: 0, science: 0, culture: 0, faith: 0}, improvement: "oilWell",
      techReveal: "refining", terrains: ["grassland", "plains", "desert", "tundra", "snow", "coast"],
      features: [], amenity: 0, strategicAmount: 1, desc: "石油，戰略資源是進階單位的命脈。"
    },
    {
      id: "aluminum", name: "鋁礦", icon: "🔩", type: "strategic", era: 5,
      yields: {food: 0, production: 0, gold: 0, science: 1, culture: 0, faith: 0}, improvement: "mine",
      techReveal: "radio", terrains: ["grassland", "plains", "desert", "tundra"], features: [], amenity: 0,
      strategicAmount: 1, desc: "鋁礦，戰略資源是進階單位的命脈。"
    },
    {
      id: "uranium", name: "鈾礦", icon: "☢️", type: "strategic", era: 6,
      yields: {food: 0, production: 2, gold: 0, science: 1, culture: 0, faith: 0}, improvement: "mine",
      techReveal: "combinedArms", terrains: ["grassland", "plains", "desert", "tundra", "snow"], features: [],
      amenity: 0, strategicAmount: 1, desc: "鈾礦，戰略資源是進階單位的命脈。"
    },
    {
      id: "lithium", name: "鋰礦", icon: "🔋", type: "strategic", era: 7,
      yields: {food: 0, production: 1, gold: 0, science: 1, culture: 0, faith: 0}, improvement: "mine",
      techReveal: "nanotechnology", terrains: ["grassland", "plains", "desert", "tundra"], features: [],
      amenity: 0, strategicAmount: 1, desc: "鋰礦，戰略資源是進階單位的命脈。"
    }
  ];

  civ.IMPROVEMENTS = [
    {
      id: "farm", name: "農場", icon: "🚜", era: 0, tech: "pottery", civic: null,
      yields: {food: 1, production: 0, gold: 0, science: 0, culture: 0, faith: 0},
      validTerrains: ["grassland", "plains"], validFeatures: ["floodplains"], housing: 0.5, appeal: 0,
      defenseBonus: 0, removesFeature: true, desc: "耕作土地提供食物，相鄰農場在封建制度後互相加成。"
    },
    {
      id: "mine", name: "礦場", icon: "⛏️", era: 0, tech: "mining", civic: null,
      yields: {food: 0, production: 1, gold: 0, science: 0, culture: 0, faith: 0},
      validTerrains: ["grassland", "plains", "desert", "tundra", "snow"], validFeatures: [], housing: 0,
      appeal: -1, defenseBonus: 0, removesFeature: false, desc: "開採礦產提供產能，工業化後產出再提升。"
    },
    {
      id: "plantation", name: "種植園", icon: "🌱", era: 1, tech: "irrigation", civic: null,
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 0, faith: 0},
      validTerrains: ["grassland", "plains", "desert"], validFeatures: [], housing: 0.5, appeal: 0,
      defenseBonus: 0, removesFeature: true, desc: "種植經濟作物提供金幣與住房。"
    },
    {
      id: "camp", name: "營地", icon: "🏕️", era: 0, tech: "animalHusbandry", civic: null,
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 0, faith: 0},
      validTerrains: ["grassland", "plains", "tundra", "snow"], validFeatures: ["forest", "rainforest"],
      housing: 0, appeal: 0, defenseBonus: 0, removesFeature: false, desc: "狩獵營地利用野生動物資源。"
    },
    {
      id: "pasture", name: "牧場", icon: "🐄", era: 0, tech: "animalHusbandry", civic: null,
      yields: {food: 0, production: 1, gold: 0, science: 0, culture: 0, faith: 0},
      validTerrains: ["grassland", "plains", "tundra"], validFeatures: [], housing: 0.5, appeal: 0,
      defenseBonus: 0, removesFeature: false, desc: "放牧牲畜提供產能與住房。"
    },
    {
      id: "quarry", name: "採石場", icon: "🪨", era: 0, tech: "mining", civic: null,
      yields: {food: 0, production: 1, gold: 0, science: 0, culture: 0, faith: 0},
      validTerrains: ["grassland", "plains", "desert", "tundra"], validFeatures: [], housing: 0, appeal: -1,
      defenseBonus: 0, removesFeature: false, desc: "開採石材與大理石。"
    },
    {
      id: "fishingBoats", name: "漁船", icon: "🎣", era: 0, tech: "sailing", civic: null,
      yields: {food: 1, production: 0, gold: 0, science: 0, culture: 0, faith: 0},
      validTerrains: ["coast", "ocean"], validFeatures: ["reef"], housing: 0.5, appeal: 0, defenseBonus: 0,
      removesFeature: false, desc: "近海漁業提供食物與住房。"
    },
    {
      id: "lumberMill", name: "伐木場", icon: "🪵", era: 2, tech: "machinery", civic: null,
      yields: {food: 0, production: 1, gold: 0, science: 0, culture: 0, faith: 0},
      validTerrains: ["grassland", "plains", "tundra"], validFeatures: ["forest", "rainforest"], housing: 0,
      appeal: 0, defenseBonus: 0, removesFeature: false, desc: "永續林業，在不砍伐森林下取得產能。"
    },
    {
      id: "oilWell", name: "油井", icon: "🛢️", era: 5, tech: "refining", civic: null,
      yields: {food: 0, production: 2, gold: 0, science: 0, culture: 0, faith: 0},
      validTerrains: ["grassland", "plains", "desert", "tundra", "snow", "coast"], validFeatures: [], housing: 0,
      appeal: -1, defenseBonus: 0, removesFeature: false, desc: "抽取石油供應現代化軍隊。"
    },
    {
      id: "windFarm", name: "風力發電場", icon: "🌬️", era: 7, tech: "electricity", civic: null,
      yields: {food: 0, production: 1, gold: 1, science: 0, culture: 0, faith: 0},
      validTerrains: ["grassland", "plains", "desert", "tundra", "coast"], validFeatures: [], housing: 0,
      appeal: 0, defenseBonus: 0, removesFeature: false, desc: "清潔能源提供產能與金幣。"
    },
    {
      id: "solarFarm", name: "太陽能電場", icon: "☀️", era: 7, tech: "nanotechnology", civic: null,
      yields: {food: 0, production: 1, gold: 0, science: 1, culture: 0, faith: 0},
      validTerrains: ["grassland", "plains", "desert", "tundra"], validFeatures: [], housing: 0, appeal: 0,
      defenseBonus: 0, removesFeature: false, desc: "太陽能板陣列提供產能與科學。"
    },
    {
      id: "geothermalPlant", name: "地熱發電廠", icon: "♨️", era: 6, tech: "electricity", civic: null,
      yields: {food: 0, production: 2, gold: 0, science: 1, culture: 0, faith: 0},
      validTerrains: ["grassland", "plains", "desert", "tundra"], validFeatures: ["geothermal"], housing: 0,
      appeal: 0, defenseBonus: 0, removesFeature: false, desc: "利用地熱裂縫發電。"
    },
    {
      id: "fort", name: "堡壘", icon: "🏯", era: 2, tech: null, civic: "feudalism",
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0},
      validTerrains: ["grassland", "plains", "desert", "tundra", "snow"], validFeatures: ["forest", "rainforest"],
      housing: 0, appeal: 0, defenseBonus: 4, removesFeature: false, desc: "駐軍防禦工事，提供防禦加成與控制區。"
    },
    {
      id: "road", name: "道路", icon: "🛣️", era: 0, tech: "wheel", civic: null,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0},
      validTerrains: ["grassland", "plains", "desert", "tundra", "snow"],
      validFeatures: ["forest", "rainforest", "marsh"], housing: 0, appeal: 0, defenseBonus: 0,
      removesFeature: false, desc: "降低移動消耗並連接城市貿易。"
    },
    {
      id: "airstrip", name: "簡易機場", icon: "🛬", era: 5, tech: "flight", civic: null,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0},
      validTerrains: ["grassland", "plains", "desert", "tundra"], validFeatures: [], housing: 0, appeal: 0,
      defenseBonus: 0, removesFeature: false, desc: "野戰機場，可部署與轉場空中單位。"
    },
    {
      id: "missileSilo", name: "飛彈發射井", icon: "🚀", era: 6, tech: "rocketry", civic: null,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0},
      validTerrains: ["grassland", "plains", "desert", "tundra", "snow"], validFeatures: [], housing: 0,
      appeal: 0, defenseBonus: 0, removesFeature: false, desc: "部署核武器的發射設施。"
    },
    {
      id: "seasideResort", name: "海濱度假村", icon: "🏖️", era: 5, tech: null, civic: "massMedia",
      yields: {food: 0, production: 0, gold: 2, science: 0, culture: 1, faith: 0},
      validTerrains: ["grassland", "plains", "desert"], validFeatures: [], housing: 0, appeal: 0, defenseBonus: 0,
      removesFeature: false, desc: "在魅力海岸吸引遊客，產生金幣與文化。"
    },
    {
      id: "skiResort", name: "滑雪度假村", icon: "🎿", era: 6, tech: null, civic: "professionalSports",
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 1, faith: 0},
      validTerrains: ["tundra", "snow", "grassland", "plains"], validFeatures: [], housing: 0, appeal: 0,
      defenseBonus: 0, removesFeature: false, desc: "在雪山旁經營滑雪場吸引遊客。"
    },
    {
      id: "nationalPark", name: "國家公園", icon: "🏞️", era: 4, tech: null, civic: "conservation",
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 2, faith: 1},
      validTerrains: ["grassland", "plains", "desert", "tundra", "snow"], validFeatures: ["forest", "rainforest"],
      housing: 0, appeal: 0, defenseBonus: 0, removesFeature: false, desc: "保護自然景觀，依魅力產生文化與信仰。"
    },
    {
      id: "tradingPost", name: "貿易站", icon: "🧭", era: 1, tech: "currency", civic: null,
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 0, faith: 0},
      validTerrains: ["grassland", "plains", "desert", "tundra"], validFeatures: ["forest", "rainforest"],
      housing: 0, appeal: 0, defenseBonus: 0, removesFeature: false, desc: "商路節點，提升經過貿易路線的收益。"
    }
  ];

  civ.TECHS = [
    {
      id: "pottery", name: "陶器", icon: "🏺", era: 0, cost: 25, prereqs: [], eureka: {desc: "在海岸邊建立城市", boost: 0.4},
      desc: "研發陶器，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: ["granary"], improvements: ["farm"], districts: [], wonders: []}
    },
    {
      id: "animalHusbandry", name: "畜牧", icon: "🐄", era: 0, cost: 25, prereqs: [],
      eureka: {desc: "改良1處牧場資源", boost: 0.4}, desc: "研發畜牧，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: ["camp", "pasture"], districts: [], wonders: []}
    },
    {
      id: "mining", name: "採礦", icon: "⛏️", era: 0, cost: 25, prereqs: [], eureka: {desc: "改良1處礦產資源", boost: 0.4},
      desc: "研發採礦，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: ["mine", "quarry"], districts: [], wonders: []}
    },
    {
      id: "sailing", name: "航海", icon: "⛵", era: 0, cost: 50, prereqs: [], eureka: {desc: "在海岸邊建立城市", boost: 0.4},
      desc: "研發航海，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["galley"], buildings: [], improvements: ["fishingBoats"], districts: [], wonders: []}
    },
    {
      id: "astrology", name: "占星術", icon: "🔭", era: 0, cost: 50, prereqs: [],
      eureka: {desc: "發現1處自然奇觀", boost: 0.4}, desc: "研發占星術，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: [], buildings: ["shrine", "groveShrine"], improvements: [], districts: ["holySite"],
        wonders: ["stonehenge"]
      }
    },
    {
      id: "irrigation", name: "灌溉", icon: "💧", era: 0, cost: 50, prereqs: ["pottery"],
      eureka: {desc: "改良1處農作物資源", boost: 0.4}, desc: "研發灌溉，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: ["plantation"], districts: [], wonders: ["hangingGardens"]}
    },
    {
      id: "writing", name: "文字", icon: "✍️", era: 0, cost: 50, prereqs: ["pottery"],
      eureka: {desc: "與另一個文明相遇", boost: 0.4}, desc: "研發文字，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: ["library", "starLibrary"], improvements: [], districts: ["campus"], wonders: []}
    },
    {
      id: "archery", name: "射箭", icon: "🏹", era: 0, cost: 50, prereqs: ["animalHusbandry"],
      eureka: {desc: "以投石兵擊殺1個單位", boost: 0.4}, desc: "研發射箭，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: ["archer", "thornArcher"], buildings: [], improvements: [], districts: [],
        wonders: ["templeOfArtemis"]
      }
    },
    {
      id: "bronzeWorking", name: "青銅器", icon: "🥉", era: 0, cost: 80, prereqs: ["mining"],
      eureka: {desc: "擊殺3個野蠻人", boost: 0.4}, desc: "研發青銅器，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: ["spearman", "emberBerserker", "tideSpear"], buildings: ["barracks", "warForge"], improvements: [],
        districts: ["encampment"], wonders: []
      }
    },
    {
      id: "masonry", name: "石工術", icon: "🧱", era: 0, cost: 80, prereqs: ["mining"],
      eureka: {desc: "建造1處採石場", boost: 0.4}, desc: "研發石工術，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["batteringRam"], buildings: ["walls"], improvements: [], districts: [], wonders: ["pyramids"]}
    },
    {
      id: "wheel", name: "車輪", icon: "🎡", era: 0, cost: 80, prereqs: ["mining"],
      eureka: {desc: "改良1處礦產資源", boost: 0.4}, desc: "研發車輪，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["heavyChariot"], buildings: ["waterMill"], improvements: ["road"], districts: [], wonders: []}
    },
    {
      id: "celestialNavigation", name: "天文導航", icon: "🧭", era: 1, cost: 120, prereqs: ["sailing", "astrology"],
      eureka: {desc: "改良2處海洋資源", boost: 0.4}, desc: "研發天文導航，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: [], buildings: ["lighthouse", "mistHarbor", "coralMarket"], improvements: [], districts: ["harbor"],
        wonders: ["greatLighthouse"]
      }
    },
    {
      id: "currency", name: "貨幣", icon: "🪙", era: 1, cost: 120, prereqs: ["writing"],
      eureka: {desc: "建立1條貿易路線", boost: 0.4}, desc: "研發貨幣，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: [], buildings: ["market", "oasisBazaar", "canalOffice"], improvements: ["tradingPost"],
        districts: ["commercialHub"], wonders: []
      }
    },
    {
      id: "horsebackRiding", name: "騎術", icon: "🐎", era: 1, cost: 120, prereqs: ["animalHusbandry"],
      eureka: {desc: "建造1處牧場", boost: 0.4}, desc: "研發騎術，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: ["horseman", "windHorseArcher"], buildings: ["stable", "yurtCamp"], improvements: [], districts: [],
        wonders: []
      }
    },
    {
      id: "ironWorking", name: "鐵器", icon: "⚔️", era: 1, cost: 120, prereqs: ["bronzeWorking"],
      eureka: {desc: "建造1座鐵礦場", boost: 0.4}, desc: "研發鐵器，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: ["swordsman", "ironLegion"], buildings: [], improvements: [], districts: [], wonders: ["jebelBarkal"]
      }
    },
    {
      id: "shipbuilding", name: "造船", icon: "🚢", era: 1, cost: 200, prereqs: ["sailing"],
      eureka: {desc: "建造2艘槳帆船", boost: 0.4}, desc: "研發造船，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: ["quadrireme", "mistRaider", "frostLongship", "riverBarge"], buildings: [], improvements: [],
        districts: [], wonders: ["colossus"]
      }
    },
    {
      id: "mathematics", name: "數學", icon: "📐", era: 1, cost: 200, prereqs: ["currency"],
      eureka: {desc: "建造3個不同區域", boost: 0.4}, desc: "研發數學，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: ["petra"]}
    },
    {
      id: "construction", name: "建築學", icon: "🏗️", era: 1, cost: 200, prereqs: ["masonry", "horsebackRiding"],
      eureka: {desc: "建造1座水磨坊", boost: 0.4}, desc: "研發建築學，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: ["siegeTower"], buildings: ["iceVault", "quarryGuild"], improvements: [], districts: [],
        wonders: ["terracottaArmy"]
      }
    },
    {
      id: "engineering", name: "工程學", icon: "⚙️", era: 1, cost: 200, prereqs: ["wheel"],
      eureka: {desc: "建造1座城牆", boost: 0.4}, desc: "研發工程學，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: ["catapult"], buildings: ["aqueductBuilding"], improvements: [], districts: ["aqueduct"],
        wonders: ["machuPicchu"]
      }
    },
    {
      id: "militaryTactics", name: "軍事戰術", icon: "♟️", era: 1, cost: 200, prereqs: ["bronzeWorking"],
      eureka: {desc: "以矛兵擊殺1個單位", boost: 0.4}, desc: "研發軍事戰術，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: ["hueyTeocalli"]}
    },
    {
      id: "siegecraft", name: "攻城術", icon: "🏰", era: 1, cost: 200, prereqs: ["mathematics"],
      eureka: {desc: "建造1座軍營", boost: 0.4}, desc: "研發攻城術，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "alchemy", name: "煉金術", icon: "⚗️", era: 1, cost: 200, prereqs: ["writing"],
      eureka: {desc: "建造1座圖書館", boost: 0.4}, desc: "研發煉金術，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "apprenticeship", name: "學徒制", icon: "🔨", era: 2, cost: 275, prereqs: ["currency", "horsebackRiding"],
      eureka: {desc: "建造3座礦場", boost: 0.4}, desc: "研發學徒制，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: ["manAtArms", "dawnGuard", "goldMercenary"], buildings: ["shipyard", "workshop", "forgeHall"],
        improvements: [], districts: ["industrialZone"], wonders: []
      }
    },
    {
      id: "stirrups", name: "馬鐙", icon: "🐴", era: 2, cost: 275, prereqs: ["horsebackRiding"],
      eureka: {desc: "擁有封建制度市政", boost: 0.4}, desc: "研發馬鐙，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: ["courser", "knight", "sandCamel", "starKnight"], buildings: [], improvements: [], districts: [],
        wonders: []
      }
    },
    {
      id: "machinery", name: "機械", icon: "⚙️", era: 2, cost: 275, prereqs: ["engineering"],
      eureka: {desc: "擁有3名弓箭手", boost: 0.4}, desc: "研發機械，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["crossbowman"], buildings: [], improvements: ["lumberMill"], districts: [], wonders: ["kilwa"]}
    },
    {
      id: "education", name: "教育", icon: "🎓", era: 2, cost: 275, prereqs: ["mathematics", "alchemy"],
      eureka: {desc: "建造1位偉人", boost: 0.4}, desc: "研發教育，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: ["university", "dawnObservatory"], improvements: [], districts: [], wonders: []}
    },
    {
      id: "militaryEngineering", name: "軍事工程", icon: "🛡️", era: 2, cost: 275, prereqs: ["construction"],
      eureka: {desc: "建造1座水渠", boost: 0.4}, desc: "研發軍事工程，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: ["pikeman", "trebuchet", "deepMiner"], buildings: ["armory"], improvements: [], districts: [],
        wonders: []
      }
    },
    {
      id: "castles", name: "城堡", icon: "🏰", era: 2, cost: 390, prereqs: ["stirrups"],
      eureka: {desc: "採用6個不同政策", boost: 0.4}, desc: "研發城堡，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["stoneGuardian"], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "cartography", name: "製圖學", icon: "🗺️", era: 2, cost: 390,
      prereqs: ["shipbuilding", "celestialNavigation"], eureka: {desc: "建造2座港口", boost: 0.4},
      desc: "研發製圖學，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["caravel"], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "metallurgy", name: "冶金學", icon: "🔩", era: 2, cost: 390, prereqs: ["ironWorking", "apprenticeship"],
      eureka: {desc: "建造1座軍械庫", boost: 0.4}, desc: "研發冶金學，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "gunpowder", name: "火藥", icon: "💥", era: 2, cost: 390, prereqs: ["apprenticeship", "alchemy"],
      eureka: {desc: "建造1座軍營與1座鐵礦場", boost: 0.4}, desc: "研發火藥，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["musketman"], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "banking", name: "銀行業", icon: "🏦", era: 3, cost: 490, prereqs: ["education", "currency"],
      eureka: {desc: "建造2座市場", boost: 0.4}, desc: "研發銀行業，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: [], buildings: ["bank", "countingHouse", "gemExchange"], improvements: [], districts: [],
        wonders: ["greatZimbabwe"]
      }
    },
    {
      id: "printing", name: "印刷術", icon: "🖨️", era: 3, cost: 490, prereqs: ["machinery", "education"],
      eureka: {desc: "建造2座大學", boost: 0.4}, desc: "研發印刷術，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "squareRigging", name: "方帆索具", icon: "⛵", era: 3, cost: 490, prereqs: ["cartography"],
      eureka: {desc: "擊殺1個單位於海洋地塊", boost: 0.4}, desc: "研發方帆索具，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["frigate"], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "astronomy", name: "天文學", icon: "🌌", era: 3, cost: 490, prereqs: ["education", "celestialNavigation"],
      eureka: {desc: "在山脈旁建造1座校園", boost: 0.4}, desc: "研發天文學，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "metalCasting", name: "金屬鑄造", icon: "🔥", era: 3, cost: 660, prereqs: ["gunpowder", "metallurgy"],
      eureka: {desc: "建造2座弩手", boost: 0.4}, desc: "研發金屬鑄造，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["pikeAndShot", "bombard"], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "siegeTactics", name: "圍城戰術", icon: "🎯", era: 3, cost: 660, prereqs: ["castles", "gunpowder"],
      eureka: {desc: "建造2座投石機", boost: 0.4}, desc: "研發圍城戰術，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "economics", name: "經濟學", icon: "📈", era: 3, cost: 660, prereqs: ["banking", "printing"],
      eureka: {desc: "建造2座銀行", boost: 0.4}, desc: "研發經濟學，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: ["stockExchange"], improvements: [], districts: [], wonders: ["bigBen"]}
    },
    {
      id: "architecture", name: "建築設計", icon: "🏛️", era: 3, cost: 660, prereqs: ["castles", "education"],
      eureka: {desc: "建造2座神廟", boost: 0.4}, desc: "研發建築設計，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "ballistics", name: "彈道學", icon: "🎯", era: 3, cost: 660, prereqs: ["metalCasting"],
      eureka: {desc: "建造2座軍械庫", boost: 0.4}, desc: "研發彈道學，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["fieldCannon", "cuirassier"], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "industrialization", name: "工業化", icon: "🏭", era: 4, cost: 930, prereqs: ["economics", "metalCasting"],
      eureka: {desc: "建造3座工坊", boost: 0.4}, desc: "研發工業化，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: ["factory"], improvements: [], districts: [], wonders: ["ruhrValley"]}
    },
    {
      id: "scientificTheory", name: "科學理論", icon: "🔬", era: 4, cost: 930, prereqs: ["astronomy", "printing"],
      eureka: {desc: "擁有啟蒙運動市政", boost: 0.4}, desc: "研發科學理論，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: ["oxfordUniversity"]}
    },
    {
      id: "militaryScience", name: "軍事科學", icon: "🎖️", era: 4, cost: 930, prereqs: ["siegeTactics", "ballistics"],
      eureka: {desc: "建造1座騎兵單位", boost: 0.4}, desc: "研發軍事科學，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: ["lineInfantry", "cavalry"], buildings: ["militaryAcademy"], improvements: [], districts: [],
        wonders: []
      }
    },
    {
      id: "steamPower", name: "蒸汽動力", icon: "🚂", era: 4, cost: 930, prereqs: ["industrialization"],
      eureka: {desc: "建造2座造船廠", boost: 0.4}, desc: "研發蒸汽動力，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["ironclad"], buildings: ["seaport"], improvements: [], districts: [], wonders: []}
    },
    {
      id: "sanitation", name: "公共衛生", icon: "🚰", era: 4, cost: 930, prereqs: ["scientificTheory"],
      eureka: {desc: "建造2個社區", boost: 0.4}, desc: "研發公共衛生，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: ["sewer"], improvements: [], districts: [], wonders: []}
    },
    {
      id: "rifling", name: "來福槍", icon: "🔫", era: 4, cost: 930, prereqs: ["ballistics"],
      eureka: {desc: "建造1座硝石礦場", boost: 0.4}, desc: "研發來福槍，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["ranger"], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "steel", name: "鋼鐵", icon: "🏗️", era: 4, cost: 1250, prereqs: ["industrialization", "rifling"],
      eureka: {desc: "建造1座煤礦場", boost: 0.4}, desc: "研發鋼鐵，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: ["artillery", "battleship"], buildings: ["ferrisWheel"], improvements: [], districts: [],
        wonders: ["eiffelTower"]
      }
    },
    {
      id: "replaceableParts", name: "可替換零件", icon: "🔧", era: 4, cost: 1250, prereqs: ["economics"],
      eureka: {desc: "建造3座線列步兵", boost: 0.4}, desc: "研發可替換零件，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["infantry"], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "chemistry", name: "化學", icon: "🧪", era: 4, cost: 1250, prereqs: ["scientificTheory"],
      eureka: {desc: "擁有同盟", boost: 0.4}, desc: "研發化學，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["antiTankCrew"], buildings: ["researchLab"], improvements: [], districts: [], wonders: []}
    },
    {
      id: "electricity", name: "電力", icon: "⚡", era: 5, cost: 1650, prereqs: ["steamPower", "scientificTheory"],
      eureka: {desc: "建造3座證券交易所", boost: 0.4}, desc: "研發電力，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: ["submarine"], buildings: ["powerPlant", "hydroelectricDam"],
        improvements: ["windFarm", "geothermalPlant"], districts: [], wonders: []
      }
    },
    {
      id: "radio", name: "無線電", icon: "📻", era: 5, cost: 1650, prereqs: ["steamPower"],
      eureka: {desc: "建造1座工業區", boost: 0.4}, desc: "研發無線電，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: ["broadcastCenter"], improvements: [], districts: [], wonders: []}
    },
    {
      id: "flight", name: "飛行", icon: "✈️", era: 5, cost: 1650,
      prereqs: ["industrialization", "scientificTheory"], eureka: {desc: "建造1座機場", boost: 0.4},
      desc: "研發飛行，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: ["biplane", "observationBalloon", "skyGlider"], buildings: ["hangar", "skyDock"],
        improvements: ["airstrip"], districts: ["aerodrome"], wonders: []
      }
    },
    {
      id: "combustion", name: "內燃機", icon: "🚗", era: 5, cost: 1650, prereqs: ["steel", "rifling"],
      eureka: {desc: "改良1處石油資源", boost: 0.4}, desc: "研發內燃機，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: ["tank", "destroyer", "supplyConvoy"], buildings: [], improvements: [], districts: [], wonders: []
      }
    },
    {
      id: "massProduction", name: "量產", icon: "🏭", era: 5, cost: 1650, prereqs: ["replaceableParts", "economics"],
      eureka: {desc: "建造1座工廠", boost: 0.4}, desc: "研發量產，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: ["venetianArsenal"]}
    },
    {
      id: "syntheticMaterials", name: "合成材料", icon: "🧬", era: 5, cost: 1650,
      prereqs: ["chemistry", "replaceableParts"], eureka: {desc: "建造2座社區", boost: 0.4},
      desc: "研發合成材料，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["helicopter"], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "refining", name: "石油精煉", icon: "🛢️", era: 5, cost: 1650, prereqs: ["chemistry"],
      eureka: {desc: "建造1座油井", boost: 0.4}, desc: "研發石油精煉，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: ["oilWell"], districts: [], wonders: []}
    },
    {
      id: "refrigeration", name: "冷凍技術", icon: "🧊", era: 5, cost: 1650, prereqs: ["electricity"],
      eureka: {desc: "建造2座下水道", boost: 0.4}, desc: "研發冷凍技術，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "advancedFlight", name: "先進飛行", icon: "🛩️", era: 6, cost: 2150, prereqs: ["flight", "radio"],
      eureka: {desc: "建造3架雙翼機", boost: 0.4}, desc: "研發先進飛行，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: ["machineGun", "aircraftCarrier", "fighter", "bomber"], buildings: ["airport"], improvements: [],
        districts: [], wonders: []
      }
    },
    {
      id: "rocketry", name: "火箭學", icon: "🚀", era: 6, cost: 2150, prereqs: ["radio", "chemistry"],
      eureka: {desc: "建造1個太空發射場", boost: 0.4}, desc: "研發火箭學，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: [], buildings: ["satelliteFactory"], improvements: ["missileSilo"], districts: ["spaceport"],
        wonders: []
      }
    },
    {
      id: "nuclearFission", name: "核分裂", icon: "☢️", era: 6, cost: 2150, prereqs: ["chemistry", "electricity"],
      eureka: {desc: "建造1座研究實驗室", boost: 0.4}, desc: "研發核分裂，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["nuclearSubmarine"], buildings: ["nuclearPlant"], improvements: [], districts: [], wonders: []}
    },
    {
      id: "computers", name: "電腦", icon: "💻", era: 6, cost: 2150, prereqs: ["electricity", "radio"],
      eureka: {desc: "採用民主、共產或法西斯政體", boost: 0.4}, desc: "研發電腦，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "telecommunications", name: "電信", icon: "📡", era: 6, cost: 2150, prereqs: ["computers"],
      eureka: {desc: "建造2座社區", boost: 0.4}, desc: "研發電信，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "satellites", name: "衛星", icon: "🛰️", era: 6, cost: 2150, prereqs: ["rocketry"],
      eureka: {desc: "建造1座太空發射場", boost: 0.4}, desc: "研發衛星，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: ["missionControl"], improvements: [], districts: [], wonders: []}
    },
    {
      id: "lasers", name: "雷射", icon: "🔦", era: 6, cost: 2150, prereqs: ["nuclearFission"],
      eureka: {desc: "建造1座核電廠", boost: 0.4}, desc: "研發雷射，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["jetFighter"], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "combinedArms", name: "聯合作戰", icon: "🎖️", era: 6, cost: 2150, prereqs: ["combustion", "advancedFlight"],
      eureka: {desc: "建造3座坦克", boost: 0.4}, desc: "研發聯合作戰，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: ["mechanizedInfantry", "mortarTeam", "modernArmor"], buildings: [], improvements: [], districts: [],
        wonders: []
      }
    },
    {
      id: "compositeMaterials", name: "複合材料", icon: "🧱", era: 6, cost: 2150, prereqs: ["syntheticMaterials"],
      eureka: {desc: "建造2座機場", boost: 0.4}, desc: "研發複合材料，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["modernAT"], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "internet", name: "網際網路", icon: "🌐", era: 7, cost: 2800, prereqs: ["telecommunications", "computers"],
      eureka: {desc: "建造2座廣播中心", boost: 0.4}, desc: "研發網際網路，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "nanotechnology", name: "奈米科技", icon: "🔬", era: 7, cost: 2800, prereqs: ["compositeMaterials"],
      eureka: {desc: "建造1座研究實驗室", boost: 0.4}, desc: "研發奈米科技，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: ["solarFarm"], districts: [], wonders: []}
    },
    {
      id: "robotics", name: "機器人學", icon: "🤖", era: 7, cost: 2800, prereqs: ["computers", "nanotechnology"],
      eureka: {desc: "擁有全球化市政", boost: 0.4}, desc: "研發機器人學，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["droneOperator"], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "guidanceSystems", name: "導引系統", icon: "🎯", era: 7, cost: 2800, prereqs: ["satellites", "lasers"],
      eureka: {desc: "擊殺1架戰鬥機", boost: 0.4}, desc: "研發導引系統，為文明開啟新的單位、建築與能力。",
      unlocks: {
        units: ["rocketArtillery", "missileCruiser"], buildings: [], improvements: [], districts: [], wonders: []
      }
    },
    {
      id: "stealthTechnology", name: "隱形科技", icon: "🛸", era: 7, cost: 2800,
      prereqs: ["advancedFlight", "compositeMaterials"], eureka: {desc: "建造1座機場並擁有噴射機", boost: 0.4},
      desc: "研發隱形科技，為文明開啟新的單位、建築與能力。",
      unlocks: {units: ["specOps", "jetBomber"], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "artificialIntelligence", name: "人工智慧", icon: "🧠", era: 7, cost: 2800,
      prereqs: ["internet", "robotics"], eureka: {desc: "建造2座研究實驗室", boost: 0.4}, desc: "研發人工智慧，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "biotechnology", name: "生物科技", icon: "🧬", era: 7, cost: 2800, prereqs: ["nanotechnology"],
      eureka: {desc: "建造2座社區與1座下水道", boost: 0.4}, desc: "研發生物科技，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "cybernetics", name: "控制論", icon: "🦾", era: 7, cost: 2800, prereqs: ["robotics"],
      eureka: {desc: "建造1座太空發射場", boost: 0.4}, desc: "研發控制論，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "fusionPower", name: "核融合", icon: "🌞", era: 8, cost: 3600, prereqs: ["lasers", "nanotechnology"],
      eureka: {desc: "建造1座核電廠", boost: 0.4}, desc: "研發核融合，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "quantumComputing", name: "量子計算", icon: "⚛️", era: 8, cost: 3600, prereqs: ["artificialIntelligence"],
      eureka: {desc: "建造3座研究實驗室", boost: 0.4}, desc: "研發量子計算，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "interstellarTravel", name: "星際航行", icon: "🌠", era: 8, cost: 3600,
      prereqs: ["guidanceSystems", "satellites"], eureka: {desc: "發射1顆衛星", boost: 0.4},
      desc: "研發星際航行，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "terraforming", name: "地形改造", icon: "🌍", era: 8, cost: 3600, prereqs: ["biotechnology", "fusionPower"],
      eureka: {desc: "建造3座太陽能電場", boost: 0.4}, desc: "研發地形改造，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "neuralInterface", name: "神經介面", icon: "🧠", era: 8, cost: 3600,
      prereqs: ["cybernetics", "artificialIntelligence"], eureka: {desc: "採用未來政體", boost: 0.4},
      desc: "研發神經介面，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "antimatter", name: "反物質", icon: "✨", era: 8, cost: 3600, prereqs: ["fusionPower", "quantumComputing"],
      eureka: {desc: "建造1座太空發射場", boost: 0.4}, desc: "研發反物質，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    },
    {
      id: "climateEngineering", name: "氣候工程", icon: "🌦️", era: 8, cost: 3600, prereqs: ["terraforming"],
      eureka: {desc: "建造3座風力發電場", boost: 0.4}, desc: "研發氣候工程，為文明開啟新的單位、建築與能力。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: []}
    }
  ];

  civ.CIVICS = [
    {
      id: "codeOfLaws", name: "法典", icon: "📜", era: 0, cost: 20, prereqs: [],
      inspiration: {desc: "發現1個新大陸", boost: 0.4}, desc: "推行法典，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: ["chiefdom"],
        policies: ["discipline", "survey", "urbanPlanning", "godKing"]
      }
    },
    {
      id: "craftsmanship", name: "工藝", icon: "🛠️", era: 0, cost: 40, prereqs: ["codeOfLaws"],
      inspiration: {desc: "改良3個地塊", boost: 0.4}, desc: "推行工藝，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["agoge", "ilkum"]
      }
    },
    {
      id: "foreignTrade", name: "對外貿易", icon: "🧭", era: 0, cost: 40, prereqs: ["codeOfLaws"],
      inspiration: {desc: "發現第二個大陸", boost: 0.4}, desc: "推行對外貿易，開啟新的政體、政策與建築。",
      unlocks: {
        units: ["trader"], buildings: [], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["caravansaries"]
      }
    },
    {
      id: "militaryTradition", name: "軍事傳統", icon: "⚔️", era: 0, cost: 40, prereqs: ["codeOfLaws"],
      inspiration: {desc: "清除1處野蠻人營地", boost: 0.4}, desc: "推行軍事傳統，開啟新的政體、政策與建築。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [], policies: []}
    },
    {
      id: "stateWorkforce", name: "國家勞力", icon: "🏗️", era: 0, cost: 70, prereqs: ["craftsmanship"],
      inspiration: {desc: "建造1個任一區域", boost: 0.4}, desc: "推行國家勞力，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["conscription", "corvee"]
      }
    },
    {
      id: "earlyEmpire", name: "早期帝國", icon: "👑", era: 0, cost: 70, prereqs: ["foreignTrade"],
      inspiration: {desc: "擁有6名市民", boost: 0.4}, desc: "推行早期帝國，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["colonization"]
      }
    },
    {
      id: "mysticism", name: "神秘主義", icon: "🔮", era: 0, cost: 70, prereqs: ["foreignTrade"],
      inspiration: {desc: "建造1座聖地", boost: 0.4}, desc: "推行神秘主義，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: ["oracle"], governments: [],
        policies: ["charismaticLeader", "revelation"]
      }
    },
    {
      id: "gamesRecreation", name: "遊戲與娛樂", icon: "🎲", era: 1, cost: 110, prereqs: ["stateWorkforce"],
      inspiration: {desc: "建造1座競技場", boost: 0.4}, desc: "推行遊戲與娛樂，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: ["arena"], improvements: [], districts: ["entertainmentComplex", "waterPark"],
        wonders: ["colosseum"], governments: [], policies: ["insulae"]
      }
    },
    {
      id: "politicalPhilosophy", name: "政治哲學", icon: "🏛️", era: 1, cost: 110, prereqs: ["earlyEmpire"],
      inspiration: {desc: "與3個城邦相遇", boost: 0.4}, desc: "推行政治哲學，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: ["apadana"],
        governments: ["autocracy", "oligarchy", "classicalRepublic"], policies: ["diplomaticLeague"]
      }
    },
    {
      id: "dramaPoetry", name: "戲劇與詩歌", icon: "🎭", era: 1, cost: 110, prereqs: ["stateWorkforce"],
      inspiration: {desc: "建造1處世界奇觀", boost: 0.4}, desc: "推行戲劇與詩歌，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: ["amphitheater", "lotusGarden"], improvements: [], districts: ["theaterSquare"],
        wonders: [], governments: [], policies: ["inspirationPolicy", "literaryTradition"]
      }
    },
    {
      id: "militaryTraining", name: "軍事訓練", icon: "🎖️", era: 1, cost: 110, prereqs: ["militaryTradition"],
      inspiration: {desc: "建造1座軍營", boost: 0.4}, desc: "推行軍事訓練，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["raid", "strategos"]
      }
    },
    {
      id: "defensiveTactics", name: "防禦戰術", icon: "🛡️", era: 1, cost: 110, prereqs: ["militaryTradition"],
      inspiration: {desc: "被宣戰", boost: 0.4}, desc: "推行防禦戰術，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: ["mausoleum"], governments: [],
        policies: []
      }
    },
    {
      id: "recordedHistory", name: "歷史記載", icon: "📚", era: 1, cost: 110, prereqs: ["politicalPhilosophy"],
      inspiration: {desc: "建造2座校園", boost: 0.4}, desc: "推行歷史記載，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: ["greatLibrary"], governments: [],
        policies: ["naturalPhilosophy"]
      }
    },
    {
      id: "theology", name: "神學", icon: "⛪", era: 1, cost: 110, prereqs: ["mysticism"],
      inspiration: {desc: "創立1個宗教", boost: 0.4}, desc: "推行神學，開啟新的政體、政策與建築。",
      unlocks: {
        units: ["missionary", "apostle", "lotusMonk"], buildings: ["temple", "pilgrimHost"], improvements: [],
        districts: [], wonders: ["mahabodhiTemple"], governments: [], policies: ["theatreSquarePrayers"]
      }
    },
    {
      id: "navalTradition", name: "海軍傳統", icon: "⚓", era: 2, cost: 200, prereqs: ["defensiveTactics"],
      inspiration: {desc: "擊殺1個單位於海岸地塊", boost: 0.4}, desc: "推行海軍傳統，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["maritimeIndustries", "navigationPolicy"]
      }
    },
    {
      id: "feudalism", name: "封建制度", icon: "🏰", era: 2, cost: 200, prereqs: ["defensiveTactics"],
      inspiration: {desc: "建造6座農場", boost: 0.4}, desc: "推行封建制度，開啟新的政體、政策與建築。",
      unlocks: {
        units: ["skirmisher"], buildings: [], improvements: ["fort"], districts: [], wonders: [], governments: [],
        policies: ["feudalContract", "serfdom"]
      }
    },
    {
      id: "civilService", name: "文官制度", icon: "🗂️", era: 2, cost: 200, prereqs: ["recordedHistory"],
      inspiration: {desc: "擁有10名市民", boost: 0.4}, desc: "推行文官制度，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: ["courthouse"], improvements: [], districts: [], wonders: [], governments: [],
        policies: []
      }
    },
    {
      id: "medievalFaires", name: "中世紀市集", icon: "🎪", era: 2, cost: 200, prereqs: ["gamesRecreation"],
      inspiration: {desc: "建立4條貿易路線", boost: 0.4}, desc: "推行中世紀市集，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["merchantConfederation"]
      }
    },
    {
      id: "guilds", name: "行會", icon: "🧵", era: 2, cost: 200, prereqs: ["medievalFaires"],
      inspiration: {desc: "建造2座市場", boost: 0.4}, desc: "推行行會，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: ["chichenItza"], governments: [],
        policies: ["craftsmen", "townCharters", "travelingMerchants"]
      }
    },
    {
      id: "divineRight", name: "君權神授", icon: "👑", era: 2, cost: 200, prereqs: ["theology"],
      inspiration: {desc: "建造2座神廟", boost: 0.4}, desc: "推行君權神授，開啟新的政體、政策與建築。",
      unlocks: {
        units: ["guru", "sunPaladin"], buildings: ["worshipHall"], improvements: [], districts: [],
        wonders: ["alhambram"], governments: ["monarchy"], policies: ["religiousOrders"]
      }
    },
    {
      id: "mercenaries", name: "傭兵", icon: "💰", era: 2, cost: 200, prereqs: ["feudalism"],
      inspiration: {desc: "擁有8個軍事單位", boost: 0.4}, desc: "推行傭兵，開啟新的政體、政策與建築。",
      unlocks: {
        units: ["shadowBlade"], buildings: ["spyDen"], improvements: [], districts: [], wonders: [],
        governments: [], policies: ["professionalArmy", "retinues"]
      }
    },
    {
      id: "exploration", name: "探索", icon: "🧭", era: 3, cost: 390, prereqs: ["navalTradition"],
      inspiration: {desc: "擁有3座沿海城市", boost: 0.4}, desc: "推行探索，開啟新的政體、政策與建築。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [], policies: []}
    },
    {
      id: "humanism", name: "人文主義", icon: "🎨", era: 3, cost: 390, prereqs: ["medievalFaires"],
      inspiration: {desc: "建造1位偉大藝術家", boost: 0.4}, desc: "推行人文主義，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: ["artMuseum"], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["aesthetics", "invention"]
      }
    },
    {
      id: "reformedChurch", name: "宗教改革", icon: "⛪", era: 3, cost: 390, prereqs: ["divineRight"],
      inspiration: {desc: "傳播宗教至6名市民", boost: 0.4}, desc: "推行宗教改革，開啟新的政體、政策與建築。",
      unlocks: {
        units: ["inquisitor"], buildings: [], improvements: [], districts: [], wonders: ["stBasils"],
        governments: ["theocracy"], policies: ["scripture"]
      }
    },
    {
      id: "mercantilism", name: "重商主義", icon: "💱", era: 3, cost: 390, prereqs: ["guilds"],
      inspiration: {desc: "建造1位偉大商人", boost: 0.4}, desc: "推行重商主義，開啟新的政體、政策與建築。",
      unlocks: {
        units: ["privateer"], buildings: [], improvements: [], districts: [], wonders: ["forbiddenCity"],
        governments: ["merchantRepublic"], policies: ["freeMarket"]
      }
    },
    {
      id: "enlightenment", name: "啟蒙運動", icon: "💡", era: 3, cost: 390, prereqs: ["humanism"],
      inspiration: {desc: "建造3座校園", boost: 0.4}, desc: "推行啟蒙運動，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["rationalism"]
      }
    },
    {
      id: "colonialism", name: "殖民主義", icon: "🌍", era: 3, cost: 390, prereqs: ["exploration"],
      inspiration: {desc: "在其他大陸建立城市", boost: 0.4}, desc: "推行殖民主義，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["raj", "gunboatDiplomacy"]
      }
    },
    {
      id: "diplomaticService", name: "外交服務", icon: "🤝", era: 3, cost: 390, prereqs: ["civilService"],
      inspiration: {desc: "與另一個文明結盟", boost: 0.4}, desc: "推行外交服務，開啟新的政體、政策與建築。",
      unlocks: {
        units: ["spy"], buildings: [], improvements: [], districts: [], wonders: ["potalaPalace"], governments: [],
        policies: ["wisselbanken"]
      }
    },
    {
      id: "nationalism", name: "民族主義", icon: "🚩", era: 4, cost: 650, prereqs: ["enlightenment"],
      inspiration: {desc: "宣布1場正義戰爭", boost: 0.4}, desc: "推行民族主義，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["nationalIdentity"]
      }
    },
    {
      id: "operaBallet", name: "歌劇與芭蕾", icon: "🩰", era: 4, cost: 650, prereqs: ["humanism"],
      inspiration: {desc: "建造1座劇院廣場", boost: 0.4}, desc: "推行歌劇與芭蕾，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: ["bolshoiTheatre"], governments: [],
        policies: ["symphonies"]
      }
    },
    {
      id: "naturalHistory", name: "博物學", icon: "🦋", era: 4, cost: 650, prereqs: ["colonialism"],
      inspiration: {desc: "建造1座考古博物館", boost: 0.4}, desc: "推行博物學，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: ["zoo", "aquarium"], improvements: [], districts: [], wonders: [], governments: [],
        policies: []
      }
    },
    {
      id: "scorchedEarth", name: "焦土政策", icon: "🔥", era: 4, cost: 650, prereqs: ["nationalism"],
      inspiration: {desc: "擁有2座軍械庫", boost: 0.4}, desc: "推行焦土政策，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["expropriation"]
      }
    },
    {
      id: "urbanization", name: "都市化", icon: "🏙️", era: 4, cost: 650, prereqs: ["civilService"],
      inspiration: {desc: "擁有1座人口15的城市", boost: 0.4}, desc: "推行都市化，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: ["foodMarket"], improvements: [], districts: ["neighborhood"], wonders: [],
        governments: [], policies: []
      }
    },
    {
      id: "civilEngineering", name: "土木工程", icon: "🌉", era: 4, cost: 650, prereqs: ["mercantilism"],
      inspiration: {desc: "建造7個不同區域", boost: 0.4}, desc: "推行土木工程，開啟新的政體、政策與建築。",
      unlocks: {
        units: ["medic"], buildings: [], improvements: [], districts: ["dam"], wonders: ["statueOfLiberty"],
        governments: [], policies: ["publicWorks"]
      }
    },
    {
      id: "conservation", name: "自然保育", icon: "🌲", era: 4, cost: 650, prereqs: ["naturalHistory"],
      inspiration: {desc: "建造1座社區", boost: 0.4}, desc: "推行自然保育，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: ["nationalPark"], districts: [], wonders: [], governments: [],
        policies: []
      }
    },
    {
      id: "massMedia", name: "大眾媒體", icon: "📺", era: 5, cost: 1060, prereqs: ["operaBallet"],
      inspiration: {desc: "建造1座廣播中心", boost: 0.4}, desc: "推行大眾媒體，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: ["seasideResort"], districts: [],
        wonders: ["cristoRedentor", "broadway"], governments: [], policies: ["avantGarde"]
      }
    },
    {
      id: "mobilization", name: "動員", icon: "🪖", era: 5, cost: 1060, prereqs: ["scorchedEarth"],
      inspiration: {desc: "建造3座軍團", boost: 0.4}, desc: "推行動員，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["leveeEnMasse"]
      }
    },
    {
      id: "capitalism", name: "資本主義", icon: "📈", era: 5, cost: 1060, prereqs: ["urbanization"],
      inspiration: {desc: "建造2座證券交易所", boost: 0.4}, desc: "推行資本主義，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: ["shoppingMall"], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["economicUnion"]
      }
    },
    {
      id: "ideology", name: "意識形態", icon: "🧭", era: 5, cost: 1060, prereqs: ["nationalism"],
      inspiration: {desc: "建造3座工廠", boost: 0.4}, desc: "推行意識形態，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["policeState", "thirdAlternative"]
      }
    },
    {
      id: "suffrage", name: "普選權", icon: "🗳️", era: 5, cost: 1060, prereqs: ["urbanization"],
      inspiration: {desc: "建造4座下水道", boost: 0.4}, desc: "推行普選權，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: ["democracy"],
        policies: ["newDeal"]
      }
    },
    {
      id: "totalitarianism", name: "極權主義", icon: "⛓️", era: 5, cost: 1060, prereqs: ["ideology"],
      inspiration: {desc: "建造3座軍事學院", boost: 0.4}, desc: "推行極權主義，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: ["fascism"],
        policies: ["lightningWarfare"]
      }
    },
    {
      id: "classStruggle", name: "階級鬥爭", icon: "✊", era: 5, cost: 1060, prereqs: ["ideology"],
      inspiration: {desc: "建造3座工廠", boost: 0.4}, desc: "推行階級鬥爭，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: ["communism"],
        policies: []
      }
    },
    {
      id: "coldWar", name: "冷戰", icon: "🧊", era: 6, cost: 1500, prereqs: ["ideology"],
      inspiration: {desc: "採用民主、共產或法西斯政體", boost: 0.4}, desc: "推行冷戰，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["cryptography", "collectiveActivism", "containment"]
      }
    },
    {
      id: "professionalSports", name: "職業運動", icon: "🏟️", era: 6, cost: 1500, prereqs: ["massMedia"],
      inspiration: {desc: "建造4座體育場", boost: 0.4}, desc: "推行職業運動，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: ["stadium", "aquaticCenter"], improvements: ["skiResort"], districts: [],
        wonders: ["maracana"], governments: [], policies: []
      }
    },
    {
      id: "rapidDeployment", name: "快速部署", icon: "🚁", era: 6, cost: 1500, prereqs: ["mobilization"],
      inspiration: {desc: "建造1座機場", boost: 0.4}, desc: "推行快速部署，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["forceModernization", "militaryResearch"]
      }
    },
    {
      id: "spaceRace", name: "太空競賽", icon: "🚀", era: 6, cost: 1500, prereqs: ["ideology"],
      inspiration: {desc: "建造1座太空發射場", boost: 0.4}, desc: "推行太空競賽，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["integratedSpaceCell", "internationalSpaceAgency"]
      }
    },
    {
      id: "environmentalism", name: "環保主義", icon: "🌿", era: 6, cost: 1500, prereqs: ["conservation"],
      inspiration: {desc: "建造2座國家公園", boost: 0.4}, desc: "推行環保主義，開啟新的政體、政策與建築。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [], policies: []}
    },
    {
      id: "nuclearProgram", name: "核武計畫", icon: "☢️", era: 6, cost: 1500, prereqs: ["coldWar"],
      inspiration: {desc: "建造1座飛彈發射井", boost: 0.4}, desc: "推行核武計畫，開啟新的政體、政策與建築。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [], policies: []}
    },
    {
      id: "socialMedia", name: "社群媒體", icon: "📱", era: 7, cost: 2000, prereqs: ["massMedia"],
      inspiration: {desc: "擁有電腦科技", boost: 0.4}, desc: "推行社群媒體，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [],
        policies: ["satelliteBroadcasts", "globalizationPolicy"]
      }
    },
    {
      id: "nearFutureGovernance", name: "近未來治理", icon: "🏛️", era: 7, cost: 2000, prereqs: ["coldWar"],
      inspiration: {desc: "採用第三階政體", boost: 0.4}, desc: "推行近未來治理，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [],
        governments: ["corporateLibertarianism"], policies: []
      }
    },
    {
      id: "optimizedMunicipality", name: "最佳化市政", icon: "🏙️", era: 7, cost: 2000, prereqs: ["urbanization"],
      inspiration: {desc: "擁有3座人口15的城市", boost: 0.4}, desc: "推行最佳化市政，開啟新的政體、政策與建築。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [], policies: []}
    },
    {
      id: "digitalDemocracy", name: "數位民主", icon: "💻", era: 7, cost: 2000, prereqs: ["socialMedia"],
      inspiration: {desc: "建造2座廣播中心", boost: 0.4}, desc: "推行數位民主，開啟新的政體、政策與建築。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [], policies: []}
    },
    {
      id: "globalWarmingMitigation", name: "全球暖化減緩", icon: "🌡️", era: 7, cost: 2000,
      prereqs: ["environmentalism"], inspiration: {desc: "建造3座太陽能電場", boost: 0.4}, desc: "推行全球暖化減緩，開啟新的政體、政策與建築。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [], policies: []}
    },
    {
      id: "culturalHeritage", name: "文化遺產", icon: "🏺", era: 7, cost: 2000, prereqs: ["professionalSports"],
      inspiration: {desc: "建造1處世界奇觀於資訊時代", boost: 0.4}, desc: "推行文化遺產，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: ["sydneyOperaHouse"], governments: [],
        policies: ["heritageTourism"]
      }
    },
    {
      id: "postScarcity", name: "後稀缺社會", icon: "♾️", era: 8, cost: 2600, prereqs: ["digitalDemocracy"],
      inspiration: {desc: "擁有核融合科技", boost: 0.4}, desc: "推行後稀缺社會，開啟新的政體、政策與建築。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [], policies: []}
    },
    {
      id: "stellarGovernance", name: "星際治理", icon: "🌌", era: 8, cost: 2600, prereqs: ["nearFutureGovernance"],
      inspiration: {desc: "發射1艘太空船", boost: 0.4}, desc: "推行星際治理，開啟新的政體、政策與建築。",
      unlocks: {
        units: [], buildings: [], improvements: [], districts: [], wonders: [],
        governments: ["syntheticTechnocracy"], policies: []
      }
    },
    {
      id: "consciousnessRights", name: "意識權利", icon: "🧠", era: 8, cost: 2600, prereqs: ["postScarcity"],
      inspiration: {desc: "擁有人工智慧科技", boost: 0.4}, desc: "推行意識權利，開啟新的政體、政策與建築。",
      unlocks: {units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [], policies: []}
    }
  ];

  civ.UNITS = [
    {
      id: "settler", name: "拓荒者", icon: "🧭", era: 0, class: "civilian", domain: "land", strength: 0,
      rangedStrength: 0, range: 0, moves: 2, cost: 80, maintenance: 0, tech: null, civic: null, resource: null,
      resourceAmount: 0, abilities: ["foundCity"], upgradeTo: null, uniqueTo: null, sight: 2, buildCharges: 0,
      religiousStrength: 0, desc: "拓荒者，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "builder", name: "建造者", icon: "🔨", era: 0, class: "civilian", domain: "land", strength: 0,
      rangedStrength: 0, range: 0, moves: 2, cost: 50, maintenance: 0, tech: null, civic: null, resource: null,
      resourceAmount: 0, abilities: ["buildImprovement", "repair"], upgradeTo: null, uniqueTo: null, sight: 2,
      buildCharges: 3, religiousStrength: 0, desc: "建造者，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "trader", name: "商人", icon: "🐫", era: 0, class: "civilian", domain: "land", strength: 0,
      rangedStrength: 0, range: 0, moves: 2, cost: 40, maintenance: 0, tech: null, civic: "foreignTrade",
      resource: null, resourceAmount: 0, abilities: ["tradeRoute"], upgradeTo: null, uniqueTo: null, sight: 2,
      buildCharges: 0, religiousStrength: 0, desc: "商人，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "spy", name: "間諜", icon: "🕵️", era: 3, class: "support", domain: "land", strength: 0, rangedStrength: 0,
      range: 0, moves: 2, cost: 200, maintenance: 0, tech: null, civic: "diplomaticService", resource: null,
      resourceAmount: 0, abilities: ["espionage", "invisible"], upgradeTo: null, uniqueTo: null, sight: 2,
      buildCharges: 0, religiousStrength: 0, desc: "間諜，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "scout", name: "斥候", icon: "🔭", era: 0, class: "recon", domain: "land", strength: 10, rangedStrength: 0,
      range: 0, moves: 3, cost: 30, maintenance: 0, tech: null, civic: null, resource: null, resourceAmount: 0,
      abilities: ["ignoreTerrainCost", "sightPlus"], upgradeTo: "skirmisher", uniqueTo: null, sight: 3,
      buildCharges: 0, religiousStrength: 0, desc: "斥候，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "skirmisher", name: "散兵", icon: "🏹", era: 2, class: "recon", domain: "land", strength: 30,
      rangedStrength: 20, range: 1, moves: 3, cost: 150, maintenance: 2, tech: null, civic: "feudalism",
      resource: null, resourceAmount: 0, abilities: ["ignoreTerrainCost", "moveAfterAttack"], upgradeTo: "ranger",
      uniqueTo: null, sight: 3, buildCharges: 0, religiousStrength: 0, desc: "散兵，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "ranger", name: "遊俠", icon: "🌲", era: 4, class: "recon", domain: "land", strength: 60,
      rangedStrength: 45, range: 1, moves: 3, cost: 430, maintenance: 4, tech: "rifling", civic: null,
      resource: null, resourceAmount: 0, abilities: ["ignoreTerrainCost", "camouflage"], upgradeTo: "specOps",
      uniqueTo: null, sight: 3, buildCharges: 0, religiousStrength: 0, desc: "遊俠，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "specOps", name: "特種部隊", icon: "🥷", era: 7, class: "recon", domain: "land", strength: 75,
      rangedStrength: 65, range: 1, moves: 3, cost: 650, maintenance: 6, tech: "stealthTechnology", civic: null,
      resource: null, resourceAmount: 0, abilities: ["paradrop", "camouflage", "ignoreZoneOfControl"],
      upgradeTo: null, uniqueTo: null, sight: 3, buildCharges: 0, religiousStrength: 0,
      desc: "特種部隊，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "warrior", name: "戰士", icon: "🪓", era: 0, class: "melee", domain: "land", strength: 20,
      rangedStrength: 0, range: 0, moves: 2, cost: 40, maintenance: 0, tech: null, civic: null, resource: null,
      resourceAmount: 0, abilities: ["melee"], upgradeTo: "swordsman", uniqueTo: null, sight: 2, buildCharges: 0,
      religiousStrength: 0, desc: "戰士，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "swordsman", name: "劍士", icon: "⚔️", era: 1, class: "melee", domain: "land", strength: 35,
      rangedStrength: 0, range: 0, moves: 2, cost: 90, maintenance: 1, tech: "ironWorking", civic: null,
      resource: "iron", resourceAmount: 1, abilities: ["melee"], upgradeTo: "manAtArms", uniqueTo: null, sight: 2,
      buildCharges: 0, religiousStrength: 0, desc: "劍士，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "manAtArms", name: "重裝步兵", icon: "🛡️", era: 2, class: "melee", domain: "land", strength: 45,
      rangedStrength: 0, range: 0, moves: 2, cost: 160, maintenance: 2, tech: "apprenticeship", civic: null,
      resource: "iron", resourceAmount: 1, abilities: ["melee"], upgradeTo: "musketman", uniqueTo: null, sight: 2,
      buildCharges: 0, religiousStrength: 0, desc: "重裝步兵，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "musketman", name: "火槍兵", icon: "🔫", era: 3, class: "melee", domain: "land", strength: 55,
      rangedStrength: 0, range: 0, moves: 2, cost: 240, maintenance: 3, tech: "gunpowder", civic: null,
      resource: "niter", resourceAmount: 1, abilities: ["melee"], upgradeTo: "lineInfantry", uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "火槍兵，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "lineInfantry", name: "線列步兵", icon: "🎖️", era: 4, class: "melee", domain: "land", strength: 65,
      rangedStrength: 0, range: 0, moves: 2, cost: 360, maintenance: 4, tech: "militaryScience", civic: null,
      resource: "niter", resourceAmount: 1, abilities: ["melee"], upgradeTo: "infantry", uniqueTo: null, sight: 2,
      buildCharges: 0, religiousStrength: 0, desc: "線列步兵，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "infantry", name: "步兵", icon: "🪖", era: 5, class: "melee", domain: "land", strength: 75,
      rangedStrength: 0, range: 0, moves: 2, cost: 430, maintenance: 5, tech: "replaceableParts", civic: null,
      resource: "oil", resourceAmount: 1, abilities: ["melee"], upgradeTo: "mechanizedInfantry", uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "步兵，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "mechanizedInfantry", name: "機械化步兵", icon: "🚙", era: 6, class: "melee", domain: "land", strength: 90,
      rangedStrength: 0, range: 0, moves: 3, cost: 620, maintenance: 7, tech: "combinedArms", civic: null,
      resource: "oil", resourceAmount: 1, abilities: ["melee", "fast"], upgradeTo: null, uniqueTo: null, sight: 2,
      buildCharges: 0, religiousStrength: 0, desc: "機械化步兵，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "slinger", name: "投石兵", icon: "🪨", era: 0, class: "ranged", domain: "land", strength: 5,
      rangedStrength: 15, range: 1, moves: 2, cost: 35, maintenance: 0, tech: null, civic: null, resource: null,
      resourceAmount: 0, abilities: ["ranged"], upgradeTo: "archer", uniqueTo: null, sight: 2, buildCharges: 0,
      religiousStrength: 0, desc: "投石兵，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "archer", name: "弓箭手", icon: "🏹", era: 0, class: "ranged", domain: "land", strength: 15,
      rangedStrength: 25, range: 2, moves: 2, cost: 60, maintenance: 1, tech: "archery", civic: null,
      resource: null, resourceAmount: 0, abilities: ["ranged"], upgradeTo: "crossbowman", uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "弓箭手，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "crossbowman", name: "弩手", icon: "🎯", era: 2, class: "ranged", domain: "land", strength: 30,
      rangedStrength: 40, range: 2, moves: 2, cost: 180, maintenance: 2, tech: "machinery", civic: null,
      resource: null, resourceAmount: 0, abilities: ["ranged"], upgradeTo: "fieldCannon", uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "弩手，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "fieldCannon", name: "野戰炮", icon: "💥", era: 4, class: "ranged", domain: "land", strength: 50,
      rangedStrength: 60, range: 2, moves: 2, cost: 330, maintenance: 4, tech: "ballistics", civic: null,
      resource: "niter", resourceAmount: 1, abilities: ["ranged"], upgradeTo: "machineGun", uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "野戰炮，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "machineGun", name: "機槍隊", icon: "🔫", era: 6, class: "ranged", domain: "land", strength: 65,
      rangedStrength: 75, range: 1, moves: 2, cost: 540, maintenance: 6, tech: "advancedFlight", civic: null,
      resource: "oil", resourceAmount: 1, abilities: ["ranged", "defensive"], upgradeTo: "mortarTeam",
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "機槍隊，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "mortarTeam", name: "迫擊炮隊", icon: "💣", era: 6, class: "ranged", domain: "land", strength: 75,
      rangedStrength: 85, range: 2, moves: 2, cost: 660, maintenance: 7, tech: "combinedArms", civic: null,
      resource: "oil", resourceAmount: 1, abilities: ["ranged", "indirectFire"], upgradeTo: null, uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "迫擊炮隊，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "spearman", name: "矛兵", icon: "🔱", era: 0, class: "antiCavalry", domain: "land", strength: 25,
      rangedStrength: 0, range: 0, moves: 2, cost: 65, maintenance: 1, tech: "bronzeWorking", civic: null,
      resource: null, resourceAmount: 0, abilities: ["antiCavalry"], upgradeTo: "pikeman", uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "矛兵，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "pikeman", name: "長矛兵", icon: "🔱", era: 2, class: "antiCavalry", domain: "land", strength: 41,
      rangedStrength: 0, range: 0, moves: 2, cost: 180, maintenance: 2, tech: "militaryEngineering", civic: null,
      resource: null, resourceAmount: 0, abilities: ["antiCavalry"], upgradeTo: "pikeAndShot", uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "長矛兵，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "pikeAndShot", name: "長矛火槍兵", icon: "⚔️", era: 3, class: "antiCavalry", domain: "land", strength: 55,
      rangedStrength: 0, range: 0, moves: 2, cost: 250, maintenance: 3, tech: "metalCasting", civic: null,
      resource: "niter", resourceAmount: 1, abilities: ["antiCavalry"], upgradeTo: "antiTankCrew", uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "長矛火槍兵，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "antiTankCrew", name: "反戰車組", icon: "🎯", era: 5, class: "antiCavalry", domain: "land", strength: 70,
      rangedStrength: 0, range: 0, moves: 2, cost: 400, maintenance: 4, tech: "chemistry", civic: null,
      resource: null, resourceAmount: 0, abilities: ["antiCavalry", "antiArmor"], upgradeTo: "modernAT",
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "反戰車組，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "modernAT", name: "現代反戰車", icon: "🚀", era: 6, class: "antiCavalry", domain: "land", strength: 80,
      rangedStrength: 0, range: 0, moves: 2, cost: 580, maintenance: 6, tech: "compositeMaterials", civic: null,
      resource: "oil", resourceAmount: 1, abilities: ["antiCavalry", "antiArmor"], upgradeTo: null,
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "現代反戰車，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "horseman", name: "騎手", icon: "🐎", era: 1, class: "lightCavalry", domain: "land", strength: 36,
      rangedStrength: 0, range: 0, moves: 4, cost: 80, maintenance: 1, tech: "horsebackRiding", civic: null,
      resource: "horses", resourceAmount: 1, abilities: ["fast", "zoneOfControl"], upgradeTo: "courser",
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "騎手，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "courser", name: "輕騎兵", icon: "🐴", era: 2, class: "lightCavalry", domain: "land", strength: 44,
      rangedStrength: 0, range: 0, moves: 5, cost: 160, maintenance: 2, tech: "stirrups", civic: null,
      resource: "horses", resourceAmount: 1, abilities: ["fast"], upgradeTo: "cavalry", uniqueTo: null, sight: 2,
      buildCharges: 0, religiousStrength: 0, desc: "輕騎兵，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "cavalry", name: "騎兵", icon: "🐎", era: 4, class: "lightCavalry", domain: "land", strength: 62,
      rangedStrength: 0, range: 0, moves: 5, cost: 330, maintenance: 4, tech: "militaryScience", civic: null,
      resource: "horses", resourceAmount: 1, abilities: ["fast"], upgradeTo: "helicopter", uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "騎兵，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "helicopter", name: "武裝直升機", icon: "🚁", era: 6, class: "lightCavalry", domain: "land", strength: 82,
      rangedStrength: 0, range: 0, moves: 4, cost: 600, maintenance: 7, tech: "syntheticMaterials", civic: null,
      resource: "aluminum", resourceAmount: 1, abilities: ["fast", "ignoreTerrainCost", "antiArmor"],
      upgradeTo: null, uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0,
      desc: "武裝直升機，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "heavyChariot", name: "重型戰車", icon: "🛞", era: 0, class: "heavyCavalry", domain: "land", strength: 28,
      rangedStrength: 0, range: 0, moves: 2, cost: 65, maintenance: 1, tech: "wheel", civic: null, resource: null,
      resourceAmount: 0, abilities: ["heavy"], upgradeTo: "knight", uniqueTo: null, sight: 2, buildCharges: 0,
      religiousStrength: 0, desc: "重型戰車，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "knight", name: "騎士", icon: "🐴", era: 2, class: "heavyCavalry", domain: "land", strength: 48,
      rangedStrength: 0, range: 0, moves: 4, cost: 220, maintenance: 3, tech: "stirrups", civic: null,
      resource: "iron", resourceAmount: 1, abilities: ["heavy", "fast"], upgradeTo: "cuirassier", uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "騎士，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "cuirassier", name: "胸甲騎兵", icon: "🐎", era: 3, class: "heavyCavalry", domain: "land", strength: 64,
      rangedStrength: 0, range: 0, moves: 4, cost: 330, maintenance: 4, tech: "ballistics", civic: null,
      resource: "horses", resourceAmount: 1, abilities: ["heavy", "fast"], upgradeTo: "tank", uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "胸甲騎兵，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "tank", name: "坦克", icon: "🛡️", era: 5, class: "heavyCavalry", domain: "land", strength: 80,
      rangedStrength: 0, range: 0, moves: 4, cost: 480, maintenance: 6, tech: "combustion", civic: null,
      resource: "oil", resourceAmount: 1, abilities: ["heavy", "armor"], upgradeTo: "modernArmor", uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "坦克，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "modernArmor", name: "現代裝甲", icon: "🛡️", era: 6, class: "heavyCavalry", domain: "land", strength: 95,
      rangedStrength: 0, range: 0, moves: 4, cost: 680, maintenance: 8, tech: "combinedArms", civic: null,
      resource: "oil", resourceAmount: 1, abilities: ["heavy", "armor"], upgradeTo: null, uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "現代裝甲，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "catapult", name: "投石機", icon: "🪨", era: 1, class: "siege", domain: "land", strength: 25,
      rangedStrength: 35, range: 2, moves: 2, cost: 120, maintenance: 2, tech: "engineering", civic: null,
      resource: null, resourceAmount: 0, abilities: ["siege", "bombardWalls"], upgradeTo: "trebuchet",
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "投石機，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "trebuchet", name: "拋石機", icon: "🏰", era: 2, class: "siege", domain: "land", strength: 35,
      rangedStrength: 45, range: 2, moves: 2, cost: 200, maintenance: 3, tech: "militaryEngineering", civic: null,
      resource: null, resourceAmount: 0, abilities: ["siege", "bombardWalls"], upgradeTo: "bombard",
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "拋石機，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "bombard", name: "射石炮", icon: "💥", era: 3, class: "siege", domain: "land", strength: 43,
      rangedStrength: 55, range: 2, moves: 2, cost: 280, maintenance: 4, tech: "metalCasting", civic: null,
      resource: "niter", resourceAmount: 1, abilities: ["siege", "bombardWalls"], upgradeTo: "artillery",
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "射石炮，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "artillery", name: "火炮", icon: "💣", era: 4, class: "siege", domain: "land", strength: 60,
      rangedStrength: 70, range: 2, moves: 2, cost: 430, maintenance: 5, tech: "steel", civic: null,
      resource: "oil", resourceAmount: 1, abilities: ["siege", "indirectFire"], upgradeTo: "rocketArtillery",
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "火炮，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "rocketArtillery", name: "火箭炮", icon: "🚀", era: 7, class: "siege", domain: "land", strength: 80,
      rangedStrength: 90, range: 3, moves: 3, cost: 680, maintenance: 8, tech: "guidanceSystems", civic: null,
      resource: "aluminum", resourceAmount: 1, abilities: ["siege", "indirectFire", "longRange"], upgradeTo: null,
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "火箭炮，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "galley", name: "槳帆船", icon: "⛵", era: 0, class: "navalMelee", domain: "sea", strength: 25,
      rangedStrength: 0, range: 0, moves: 3, cost: 65, maintenance: 1, tech: "sailing", civic: null,
      resource: null, resourceAmount: 0, abilities: ["coastal"], upgradeTo: "caravel", uniqueTo: null, sight: 2,
      buildCharges: 0, religiousStrength: 0, desc: "槳帆船，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "caravel", name: "卡拉維爾帆船", icon: "⛵", era: 3, class: "navalMelee", domain: "sea", strength: 50,
      rangedStrength: 0, range: 0, moves: 4, cost: 240, maintenance: 3, tech: "cartography", civic: null,
      resource: null, resourceAmount: 0, abilities: ["ocean"], upgradeTo: "ironclad", uniqueTo: null, sight: 2,
      buildCharges: 0, religiousStrength: 0, desc: "卡拉維爾帆船，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "ironclad", name: "鐵甲艦", icon: "🚢", era: 4, class: "navalMelee", domain: "sea", strength: 70,
      rangedStrength: 0, range: 0, moves: 4, cost: 430, maintenance: 5, tech: "steamPower", civic: null,
      resource: "coal", resourceAmount: 1, abilities: ["ocean", "armor"], upgradeTo: "destroyer", uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "鐵甲艦，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "destroyer", name: "驅逐艦", icon: "🚢", era: 5, class: "navalMelee", domain: "sea", strength: 85,
      rangedStrength: 0, range: 0, moves: 5, cost: 540, maintenance: 6, tech: "combustion", civic: null,
      resource: "oil", resourceAmount: 1, abilities: ["ocean", "antiSubmarine"], upgradeTo: null, uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "驅逐艦，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "quadrireme", name: "四列槳戰船", icon: "⛵", era: 1, class: "navalRanged", domain: "sea", strength: 20,
      rangedStrength: 25, range: 1, moves: 3, cost: 120, maintenance: 2, tech: "shipbuilding", civic: null,
      resource: null, resourceAmount: 0, abilities: ["coastal", "ranged"], upgradeTo: "frigate", uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "四列槳戰船，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "frigate", name: "巡防艦", icon: "⛵", era: 3, class: "navalRanged", domain: "sea", strength: 45,
      rangedStrength: 55, range: 2, moves: 4, cost: 280, maintenance: 4, tech: "squareRigging", civic: null,
      resource: "niter", resourceAmount: 1, abilities: ["ocean", "ranged"], upgradeTo: "battleship",
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "巡防艦，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "battleship", name: "戰艦", icon: "🚢", era: 5, class: "navalRanged", domain: "sea", strength: 70,
      rangedStrength: 80, range: 3, moves: 5, cost: 580, maintenance: 7, tech: "steel", civic: null,
      resource: "coal", resourceAmount: 1, abilities: ["ocean", "ranged", "bombard"], upgradeTo: "missileCruiser",
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "戰艦，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "missileCruiser", name: "飛彈巡洋艦", icon: "🚢", era: 7, class: "navalRanged", domain: "sea", strength: 85,
      rangedStrength: 95, range: 3, moves: 5, cost: 700, maintenance: 9, tech: "guidanceSystems", civic: null,
      resource: "oil", resourceAmount: 1, abilities: ["ocean", "ranged", "bombard"], upgradeTo: null,
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "飛彈巡洋艦，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "privateer", name: "私掠船", icon: "🏴‍☠️", era: 3, class: "navalRaider", domain: "sea", strength: 40,
      rangedStrength: 50, range: 2, moves: 4, cost: 280, maintenance: 4, tech: null, civic: "mercantilism",
      resource: null, resourceAmount: 0, abilities: ["coastalRaid", "hiddenNationality"], upgradeTo: "submarine",
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "私掠船，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "submarine", name: "潛艇", icon: "🐬", era: 5, class: "navalRaider", domain: "sea", strength: 70,
      rangedStrength: 75, range: 2, moves: 4, cost: 480, maintenance: 6, tech: "electricity", civic: null,
      resource: "oil", resourceAmount: 1, abilities: ["stealth", "torpedo"], upgradeTo: "nuclearSubmarine",
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "潛艇，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "nuclearSubmarine", name: "核潛艇", icon: "☢️", era: 6, class: "navalRaider", domain: "sea", strength: 85,
      rangedStrength: 90, range: 3, moves: 5, cost: 680, maintenance: 9, tech: "nuclearFission", civic: null,
      resource: "uranium", resourceAmount: 1, abilities: ["stealth", "torpedo", "nuclearStrike"], upgradeTo: null,
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "核潛艇，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "aircraftCarrier", name: "航空母艦", icon: "🛳️", era: 6, class: "carrier", domain: "sea", strength: 65,
      rangedStrength: 0, range: 0, moves: 5, cost: 540, maintenance: 7, tech: "advancedFlight", civic: null,
      resource: "oil", resourceAmount: 1, abilities: ["carrier", "airCapacity2"], upgradeTo: null, uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "航空母艦，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "biplane", name: "雙翼機", icon: "✈️", era: 5, class: "airFighter", domain: "air", strength: 70,
      rangedStrength: 0, range: 0, moves: 4, cost: 430, maintenance: 5, tech: "flight", civic: null,
      resource: "oil", resourceAmount: 1, abilities: ["intercept", "patrol"], upgradeTo: "fighter",
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "雙翼機，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "fighter", name: "戰鬥機", icon: "🛩️", era: 6, class: "airFighter", domain: "air", strength: 85,
      rangedStrength: 0, range: 0, moves: 5, cost: 520, maintenance: 6, tech: "advancedFlight", civic: null,
      resource: "oil", resourceAmount: 1, abilities: ["intercept", "patrol"], upgradeTo: "jetFighter",
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "戰鬥機，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "jetFighter", name: "噴射戰鬥機", icon: "🛩️", era: 6, class: "airFighter", domain: "air", strength: 100,
      rangedStrength: 0, range: 0, moves: 6, cost: 660, maintenance: 8, tech: "lasers", civic: null,
      resource: "aluminum", resourceAmount: 1, abilities: ["intercept", "patrol", "stealth"], upgradeTo: null,
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "噴射戰鬥機，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "bomber", name: "轟炸機", icon: "💣", era: 6, class: "airBomber", domain: "air", strength: 65,
      rangedStrength: 85, range: 0, moves: 6, cost: 560, maintenance: 7, tech: "advancedFlight", civic: null,
      resource: "oil", resourceAmount: 1, abilities: ["bombard", "areaDamage"], upgradeTo: "jetBomber",
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "轟炸機，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "jetBomber", name: "噴射轟炸機", icon: "💣", era: 7, class: "airBomber", domain: "air", strength: 80,
      rangedStrength: 105, range: 0, moves: 8, cost: 720, maintenance: 9, tech: "stealthTechnology", civic: null,
      resource: "aluminum", resourceAmount: 1, abilities: ["bombard", "areaDamage", "nuclearStrike"],
      upgradeTo: null, uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0,
      desc: "噴射轟炸機，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "missionary", name: "傳教士", icon: "✝️", era: 1, class: "religious", domain: "land", strength: 0,
      rangedStrength: 0, range: 0, moves: 4, cost: 100, maintenance: 0, tech: null, civic: "theology",
      resource: null, resourceAmount: 0, abilities: ["spreadReligion", "religiousStrength100"], upgradeTo: null,
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 100, desc: "傳教士，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "apostle", name: "使徒", icon: "🕊️", era: 1, class: "religious", domain: "land", strength: 0,
      rangedStrength: 0, range: 0, moves: 4, cost: 400, maintenance: 0, tech: null, civic: "theology",
      resource: null, resourceAmount: 0, abilities: ["spreadReligion", "theologicalCombat", "evangelize"],
      upgradeTo: null, uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 110,
      desc: "使徒，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "guru", name: "導師", icon: "🧘", era: 2, class: "religious", domain: "land", strength: 0,
      rangedStrength: 0, range: 0, moves: 4, cost: 240, maintenance: 0, tech: null, civic: "divineRight",
      resource: null, resourceAmount: 0, abilities: ["healReligious"], upgradeTo: null, uniqueTo: null, sight: 2,
      buildCharges: 0, religiousStrength: 100, desc: "導師，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "inquisitor", name: "異端審判官", icon: "🔥", era: 3, class: "religious", domain: "land", strength: 0,
      rangedStrength: 0, range: 0, moves: 4, cost: 200, maintenance: 0, tech: null, civic: "reformedChurch",
      resource: null, resourceAmount: 0, abilities: ["removeHeresy", "theologicalCombat"], upgradeTo: null,
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 100, desc: "異端審判官，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "batteringRam", name: "攻城槌", icon: "🪵", era: 0, class: "support", domain: "land", strength: 0,
      rangedStrength: 0, range: 0, moves: 2, cost: 65, maintenance: 1, tech: "masonry", civic: null,
      resource: null, resourceAmount: 0, abilities: ["antiWall"], upgradeTo: "siegeTower", uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "攻城槌，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "siegeTower", name: "攻城塔", icon: "🏰", era: 1, class: "support", domain: "land", strength: 0,
      rangedStrength: 0, range: 0, moves: 2, cost: 100, maintenance: 1, tech: "construction", civic: null,
      resource: null, resourceAmount: 0, abilities: ["antiWall", "bypassWalls"], upgradeTo: null, uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "攻城塔，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "medic", name: "醫療兵", icon: "🏥", era: 4, class: "support", domain: "land", strength: 0,
      rangedStrength: 0, range: 0, moves: 2, cost: 320, maintenance: 3, tech: null, civic: "civilEngineering",
      resource: null, resourceAmount: 0, abilities: ["healAdjacent"], upgradeTo: "supplyConvoy", uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "醫療兵，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "observationBalloon", name: "觀測氣球", icon: "🎈", era: 5, class: "support", domain: "land", strength: 0,
      rangedStrength: 0, range: 0, moves: 2, cost: 240, maintenance: 2, tech: "flight", civic: null,
      resource: null, resourceAmount: 0, abilities: ["sightPlus", "rangePlus"], upgradeTo: "droneOperator",
      uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0, desc: "觀測氣球，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "supplyConvoy", name: "補給車隊", icon: "🚚", era: 5, class: "support", domain: "land", strength: 0,
      rangedStrength: 0, range: 0, moves: 3, cost: 360, maintenance: 3, tech: "combustion", civic: null,
      resource: null, resourceAmount: 0, abilities: ["healAdjacent", "supply"], upgradeTo: null, uniqueTo: null,
      sight: 2, buildCharges: 0, religiousStrength: 0, desc: "補給車隊，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "droneOperator", name: "無人機操作員", icon: "🛸", era: 7, class: "support", domain: "land", strength: 0,
      rangedStrength: 0, range: 0, moves: 3, cost: 520, maintenance: 5, tech: "robotics", civic: null,
      resource: "aluminum", resourceAmount: 1, abilities: ["sightPlus", "rangePlus", "revealStealth"],
      upgradeTo: null, uniqueTo: null, sight: 2, buildCharges: 0, religiousStrength: 0,
      desc: "無人機操作員，可在滿足科技或市政需求後於城市生產。"
    },
    {
      id: "mistRaider", name: "霧潮掠襲者", icon: "🌫️", era: 1, class: "navalRaider", domain: "sea", strength: 32,
      rangedStrength: 38, range: 2, moves: 4, cost: 140, maintenance: 2, tech: "shipbuilding", civic: null,
      resource: null, resourceAmount: 0, abilities: ["coastalRaid", "fogBonus"], upgradeTo: "frigate",
      uniqueTo: "mistral", sight: 2, buildCharges: 0, religiousStrength: 0, desc: "霧潮掠襲者，文明專屬單位，戰力與特性優於同級部隊。"
    },
    {
      id: "dawnGuard", name: "曦衛禁軍", icon: "🌅", era: 2, class: "melee", domain: "land", strength: 50,
      rangedStrength: 0, range: 0, moves: 2, cost: 190, maintenance: 2, tech: "apprenticeship", civic: null,
      resource: "iron", resourceAmount: 1, abilities: ["melee", "capitalBonus"], upgradeTo: "musketman",
      uniqueTo: "dawnempire", sight: 2, buildCharges: 0, religiousStrength: 0, desc: "曦衛禁軍，文明專屬單位，戰力與特性優於同級部隊。"
    },
    {
      id: "ironLegion", name: "鐵峰軍團", icon: "⛏️", era: 1, class: "melee", domain: "land", strength: 40,
      rangedStrength: 0, range: 0, moves: 2, cost: 110, maintenance: 1, tech: "ironWorking", civic: null,
      resource: "iron", resourceAmount: 1, abilities: ["melee", "hillBonus"], upgradeTo: "manAtArms",
      uniqueTo: "ironpeak", sight: 2, buildCharges: 0, religiousStrength: 0, desc: "鐵峰軍團，文明專屬單位，戰力與特性優於同級部隊。"
    },
    {
      id: "thornArcher", name: "荊棘射手", icon: "🌿", era: 1, class: "ranged", domain: "land", strength: 20,
      rangedStrength: 32, range: 2, moves: 3, cost: 100, maintenance: 1, tech: "archery", civic: null,
      resource: null, resourceAmount: 0, abilities: ["ranged", "forestBonus"], upgradeTo: "crossbowman",
      uniqueTo: "verdant", sight: 2, buildCharges: 0, religiousStrength: 0, desc: "荊棘射手，文明專屬單位，戰力與特性優於同級部隊。"
    },
    {
      id: "sandCamel", name: "沙塔駱駝騎兵", icon: "🐪", era: 2, class: "lightCavalry", domain: "land", strength: 48,
      rangedStrength: 0, range: 0, moves: 5, cost: 190, maintenance: 2, tech: "stirrups", civic: null,
      resource: null, resourceAmount: 0, abilities: ["fast", "desertBonus"], upgradeTo: "cavalry",
      uniqueTo: "sandspire", sight: 2, buildCharges: 0, religiousStrength: 0, desc: "沙塔駱駝騎兵，文明專屬單位，戰力與特性優於同級部隊。"
    },
    {
      id: "frostLongship", name: "霜港長船", icon: "❄️", era: 1, class: "navalMelee", domain: "sea", strength: 35,
      rangedStrength: 0, range: 0, moves: 4, cost: 110, maintenance: 1, tech: "shipbuilding", civic: null,
      resource: null, resourceAmount: 0, abilities: ["coastalRaid", "ocean"], upgradeTo: "caravel",
      uniqueTo: "frosthaven", sight: 2, buildCharges: 0, religiousStrength: 0, desc: "霜港長船，文明專屬單位，戰力與特性優於同級部隊。"
    },
    {
      id: "emberBerserker", name: "燼火狂戰士", icon: "🔥", era: 1, class: "melee", domain: "land", strength: 42,
      rangedStrength: 0, range: 0, moves: 2, cost: 110, maintenance: 1, tech: "bronzeWorking", civic: null,
      resource: null, resourceAmount: 0, abilities: ["melee", "woundedBonus"], upgradeTo: "manAtArms",
      uniqueTo: "emberclan", sight: 2, buildCharges: 0, religiousStrength: 0, desc: "燼火狂戰士，文明專屬單位，戰力與特性優於同級部隊。"
    },
    {
      id: "tideSpear", name: "潮汐槍兵", icon: "🌊", era: 1, class: "antiCavalry", domain: "land", strength: 36,
      rangedStrength: 0, range: 0, moves: 2, cost: 110, maintenance: 1, tech: "bronzeWorking", civic: null,
      resource: null, resourceAmount: 0, abilities: ["antiCavalry", "coastBonus"], upgradeTo: "pikeman",
      uniqueTo: "tideborn", sight: 2, buildCharges: 0, religiousStrength: 0, desc: "潮汐槍兵，文明專屬單位，戰力與特性優於同級部隊。"
    },
    {
      id: "stoneGuardian", name: "石幕守衛", icon: "🗿", era: 2, class: "melee", domain: "land", strength: 52,
      rangedStrength: 0, range: 0, moves: 2, cost: 200, maintenance: 2, tech: "castles", civic: null,
      resource: "iron", resourceAmount: 1, abilities: ["melee", "fortifyBonus"], upgradeTo: "musketman",
      uniqueTo: "stoneveil", sight: 2, buildCharges: 0, religiousStrength: 0, desc: "石幕守衛，文明專屬單位，戰力與特性優於同級部隊。"
    },
    {
      id: "starKnight", name: "星墜騎士", icon: "⭐", era: 2, class: "heavyCavalry", domain: "land", strength: 54,
      rangedStrength: 0, range: 0, moves: 4, cost: 240, maintenance: 3, tech: "stirrups", civic: null,
      resource: "iron", resourceAmount: 1, abilities: ["heavy", "fast", "nightBonus"], upgradeTo: "cuirassier",
      uniqueTo: "starfall", sight: 2, buildCharges: 0, religiousStrength: 0, desc: "星墜騎士，文明專屬單位，戰力與特性優於同級部隊。"
    },
    {
      id: "riverBarge", name: "河灣戰駁", icon: "🛶", era: 1, class: "navalRanged", domain: "sea", strength: 28,
      rangedStrength: 34, range: 2, moves: 4, cost: 140, maintenance: 2, tech: "shipbuilding", civic: null,
      resource: null, resourceAmount: 0, abilities: ["ranged", "riverBonus"], upgradeTo: "frigate",
      uniqueTo: "riverbend", sight: 2, buildCharges: 0, religiousStrength: 0, desc: "河灣戰駁，文明專屬單位，戰力與特性優於同級部隊。"
    },
    {
      id: "goldMercenary", name: "金葉傭兵", icon: "🪙", era: 2, class: "melee", domain: "land", strength: 48,
      rangedStrength: 0, range: 0, moves: 3, cost: 60, maintenance: 4, tech: "apprenticeship", civic: null,
      resource: null, resourceAmount: 0, abilities: ["melee", "cheapPurchase"], upgradeTo: "musketman",
      uniqueTo: "goldleaf", sight: 2, buildCharges: 0, religiousStrength: 0, desc: "金葉傭兵，文明專屬單位，戰力與特性優於同級部隊。"
    },
    {
      id: "shadowBlade", name: "夜梟刺客", icon: "🦉", era: 2, class: "recon", domain: "land", strength: 46,
      rangedStrength: 38, range: 1, moves: 4, cost: 220, maintenance: 3, tech: null, civic: "mercenaries",
      resource: null, resourceAmount: 0, abilities: ["camouflage", "ignoreZoneOfControl"], upgradeTo: "ranger",
      uniqueTo: "nightowl", sight: 3, buildCharges: 0, religiousStrength: 0, desc: "夜梟刺客，文明專屬單位，戰力與特性優於同級部隊。"
    },
    {
      id: "sunPaladin", name: "日塔聖騎士", icon: "☀️", era: 2, class: "heavyCavalry", domain: "land", strength: 52,
      rangedStrength: 0, range: 0, moves: 4, cost: 240, maintenance: 3, tech: null, civic: "divineRight",
      resource: "iron", resourceAmount: 1, abilities: ["heavy", "faithAura"], upgradeTo: "cuirassier",
      uniqueTo: "sunspire", sight: 2, buildCharges: 0, religiousStrength: 0, desc: "日塔聖騎士，文明專屬單位，戰力與特性優於同級部隊。"
    },
    {
      id: "windHorseArcher", name: "風步騎射手", icon: "🏹", era: 1, class: "ranged", domain: "land", strength: 25,
      rangedStrength: 34, range: 2, moves: 4, cost: 120, maintenance: 2, tech: "horsebackRiding", civic: null,
      resource: "horses", resourceAmount: 1, abilities: ["ranged", "moveAfterAttack", "fast"],
      upgradeTo: "crossbowman", uniqueTo: "windstep", sight: 2, buildCharges: 0, religiousStrength: 0,
      desc: "風步騎射手，文明專屬單位，戰力與特性優於同級部隊。"
    },
    {
      id: "deepMiner", name: "深窟礦工兵", icon: "⛏️", era: 2, class: "siege", domain: "land", strength: 42,
      rangedStrength: 52, range: 2, moves: 2, cost: 220, maintenance: 3, tech: "militaryEngineering", civic: null,
      resource: "iron", resourceAmount: 1, abilities: ["siege", "bombardWalls", "hillBonus"],
      upgradeTo: "bombard", uniqueTo: "deepforge", sight: 2, buildCharges: 0, religiousStrength: 0,
      desc: "深窟礦工兵，文明專屬單位，戰力與特性優於同級部隊。"
    },
    {
      id: "lotusMonk", name: "蓮華武僧", icon: "🪷", era: 2, class: "melee", domain: "land", strength: 48,
      rangedStrength: 0, range: 0, moves: 3, cost: 190, maintenance: 1, tech: null, civic: "theology",
      resource: null, resourceAmount: 0, abilities: ["melee", "faithPurchase", "healSelf"],
      upgradeTo: "musketman", uniqueTo: "lotus", sight: 2, buildCharges: 0, religiousStrength: 0,
      desc: "蓮華武僧，文明專屬單位，戰力與特性優於同級部隊。"
    },
    {
      id: "skyGlider", name: "天穹滑翔兵", icon: "🪂", era: 5, class: "recon", domain: "land", strength: 68,
      rangedStrength: 55, range: 1, moves: 4, cost: 480, maintenance: 5, tech: "flight", civic: null,
      resource: null, resourceAmount: 0, abilities: ["paradrop", "ignoreTerrainCost"], upgradeTo: "specOps",
      uniqueTo: "skyward", sight: 3, buildCharges: 0, religiousStrength: 0, desc: "天穹滑翔兵，文明專屬單位，戰力與特性優於同級部隊。"
    }
  ];

  civ.BUILDINGS = [
    {
      id: "palace", name: "宮殿", icon: "👑", era: 0, cost: 0, maintenance: 0,
      yields: {food: 0, production: 2, gold: 5, science: 2, culture: 1, faith: 0}, housing: 1, amenities: 1,
      district: "cityCenter", tech: null, civic: null, prereq: null, greatPersonPoints: {}, slots: {},
      uniqueTo: null, desc: "宮殿，建於cityCenter區域，提升城市產出。"
    },
    {
      id: "monument", name: "紀念碑", icon: "🗿", era: 0, cost: 60, maintenance: 1,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 2, faith: 0}, housing: 0, amenities: 0,
      district: "cityCenter", tech: null, civic: null, prereq: null, greatPersonPoints: {}, slots: {},
      uniqueTo: null, desc: "紀念碑，建於cityCenter區域，提升城市產出。"
    },
    {
      id: "granary", name: "糧倉", icon: "🌾", era: 0, cost: 65, maintenance: 1,
      yields: {food: 1, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, housing: 2, amenities: 0,
      district: "cityCenter", tech: "pottery", civic: null, prereq: null, greatPersonPoints: {}, slots: {},
      uniqueTo: null, desc: "糧倉，建於cityCenter區域，提升城市產出。"
    },
    {
      id: "waterMill", name: "水磨坊", icon: "💧", era: 0, cost: 80, maintenance: 1,
      yields: {food: 1, production: 1, gold: 0, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "cityCenter", tech: "wheel", civic: null, prereq: null, greatPersonPoints: {}, slots: {},
      uniqueTo: null, desc: "水磨坊，建於cityCenter區域，提升城市產出。"
    },
    {
      id: "walls", name: "城牆", icon: "🧱", era: 0, cost: 80, maintenance: 0,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "cityCenter", tech: "masonry", civic: null, prereq: null, greatPersonPoints: {}, slots: {},
      uniqueTo: null, desc: "城牆，建於cityCenter區域，提升城市產出。"
    },
    {
      id: "sewer", name: "下水道", icon: "🚰", era: 4, cost: 200, maintenance: 2,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, housing: 2, amenities: 1,
      district: "cityCenter", tech: "sanitation", civic: null, prereq: null, greatPersonPoints: {}, slots: {},
      uniqueTo: null, desc: "下水道，建於cityCenter區域，提升城市產出。"
    },
    {
      id: "courthouse", name: "法院", icon: "⚖️", era: 2, cost: 150, maintenance: 1,
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 1, faith: 0}, housing: 0, amenities: 1,
      district: "cityCenter", tech: null, civic: "civilService", prereq: null, greatPersonPoints: {}, slots: {},
      uniqueTo: null, desc: "法院，建於cityCenter區域，提升城市產出。"
    },
    {
      id: "library", name: "圖書館", icon: "📚", era: 0, cost: 90, maintenance: 1,
      yields: {food: 0, production: 0, gold: 0, science: 2, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "campus", tech: "writing", civic: null, prereq: null, greatPersonPoints: {scientist: 1},
      slots: {writing: 0}, uniqueTo: null, desc: "圖書館，建於campus區域，提升城市產出。"
    },
    {
      id: "university", name: "大學", icon: "🎓", era: 2, cost: 250, maintenance: 2,
      yields: {food: 0, production: 0, gold: 0, science: 4, culture: 0, faith: 0}, housing: 1, amenities: 0,
      district: "campus", tech: "education", civic: null, prereq: "library", greatPersonPoints: {scientist: 1},
      slots: {}, uniqueTo: null, desc: "大學，建於campus區域，提升城市產出。"
    },
    {
      id: "researchLab", name: "研究實驗室", icon: "🔬", era: 6, cost: 580, maintenance: 3,
      yields: {food: 0, production: 0, gold: 0, science: 5, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "campus", tech: "chemistry", civic: null, prereq: "university", greatPersonPoints: {scientist: 1},
      slots: {}, uniqueTo: null, desc: "研究實驗室，建於campus區域，提升城市產出。"
    },
    {
      id: "shrine", name: "神龕", icon: "🕯️", era: 0, cost: 70, maintenance: 1,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 2}, housing: 0, amenities: 0,
      district: "holySite", tech: "astrology", civic: null, prereq: null, greatPersonPoints: {prophet: 1},
      slots: {}, uniqueTo: null, desc: "神龕，建於holySite區域，提升城市產出。"
    },
    {
      id: "temple", name: "神廟", icon: "⛪", era: 1, cost: 120, maintenance: 2,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 4}, housing: 0, amenities: 0,
      district: "holySite", tech: null, civic: "theology", prereq: "shrine", greatPersonPoints: {prophet: 1},
      slots: {}, uniqueTo: null, desc: "神廟，建於holySite區域，提升城市產出。"
    },
    {
      id: "worshipHall", name: "禮拜堂", icon: "🛐", era: 2, cost: 190, maintenance: 2,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 1, faith: 3}, housing: 0, amenities: 1,
      district: "holySite", tech: null, civic: "divineRight", prereq: "temple", greatPersonPoints: {prophet: 1},
      slots: {}, uniqueTo: null, desc: "禮拜堂，建於holySite區域，提升城市產出。"
    },
    {
      id: "amphitheater", name: "圓形劇場", icon: "🎭", era: 1, cost: 150, maintenance: 1,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 2, faith: 0}, housing: 0, amenities: 0,
      district: "theaterSquare", tech: null, civic: "dramaPoetry", prereq: null, greatPersonPoints: {writer: 1},
      slots: {writing: 1}, uniqueTo: null, desc: "圓形劇場，建於theaterSquare區域，提升城市產出。"
    },
    {
      id: "artMuseum", name: "美術館", icon: "🖼️", era: 3, cost: 290, maintenance: 2,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 2, faith: 0}, housing: 0, amenities: 0,
      district: "theaterSquare", tech: null, civic: "humanism", prereq: "amphitheater",
      greatPersonPoints: {artist: 1}, slots: {art: 3}, uniqueTo: null, desc: "美術館，建於theaterSquare區域，提升城市產出。"
    },
    {
      id: "broadcastCenter", name: "廣播中心", icon: "📡", era: 5, cost: 450, maintenance: 3,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 4, faith: 0}, housing: 0, amenities: 0,
      district: "theaterSquare", tech: "radio", civic: null, prereq: "artMuseum",
      greatPersonPoints: {musician: 1}, slots: {music: 1}, uniqueTo: null, desc: "廣播中心，建於theaterSquare區域，提升城市產出。"
    },
    {
      id: "market", name: "市場", icon: "🏪", era: 1, cost: 120, maintenance: 1,
      yields: {food: 0, production: 0, gold: 3, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "commercialHub", tech: "currency", civic: null, prereq: null, greatPersonPoints: {merchant: 1},
      slots: {}, uniqueTo: null, desc: "市場，建於commercialHub區域，提升城市產出。"
    },
    {
      id: "bank", name: "銀行", icon: "🏦", era: 3, cost: 290, maintenance: 2,
      yields: {food: 0, production: 0, gold: 5, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "commercialHub", tech: "banking", civic: null, prereq: "market", greatPersonPoints: {merchant: 1},
      slots: {}, uniqueTo: null, desc: "銀行，建於commercialHub區域，提升城市產出。"
    },
    {
      id: "stockExchange", name: "證券交易所", icon: "📈", era: 4, cost: 430, maintenance: 3,
      yields: {food: 0, production: 0, gold: 7, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "commercialHub", tech: "economics", civic: null, prereq: "bank", greatPersonPoints: {merchant: 1},
      slots: {}, uniqueTo: null, desc: "證券交易所，建於commercialHub區域，提升城市產出。"
    },
    {
      id: "lighthouse", name: "燈塔", icon: "🗼", era: 1, cost: 120, maintenance: 1,
      yields: {food: 1, production: 0, gold: 1, science: 0, culture: 0, faith: 0}, housing: 1, amenities: 0,
      district: "harbor", tech: "celestialNavigation", civic: null, prereq: null, greatPersonPoints: {admiral: 1},
      slots: {}, uniqueTo: null, desc: "燈塔，建於harbor區域，提升城市產出。"
    },
    {
      id: "shipyard", name: "造船廠", icon: "🚢", era: 2, cost: 290, maintenance: 2,
      yields: {food: 0, production: 2, gold: 1, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "harbor", tech: "apprenticeship", civic: null, prereq: "lighthouse",
      greatPersonPoints: {admiral: 1}, slots: {}, uniqueTo: null, desc: "造船廠，建於harbor區域，提升城市產出。"
    },
    {
      id: "seaport", name: "海港", icon: "⚓", era: 4, cost: 430, maintenance: 3,
      yields: {food: 2, production: 2, gold: 2, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "harbor", tech: "steamPower", civic: null, prereq: "shipyard", greatPersonPoints: {admiral: 1},
      slots: {}, uniqueTo: null, desc: "海港，建於harbor區域，提升城市產出。"
    },
    {
      id: "workshop", name: "工坊", icon: "🔨", era: 2, cost: 195, maintenance: 1,
      yields: {food: 0, production: 2, gold: 0, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "industrialZone", tech: "apprenticeship", civic: null, prereq: null,
      greatPersonPoints: {engineer: 1}, slots: {}, uniqueTo: null, desc: "工坊，建於industrialZone區域，提升城市產出。"
    },
    {
      id: "factory", name: "工廠", icon: "🏭", era: 4, cost: 390, maintenance: 2,
      yields: {food: 0, production: 3, gold: 0, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "industrialZone", tech: "industrialization", civic: null, prereq: "workshop",
      greatPersonPoints: {engineer: 1}, slots: {}, uniqueTo: null, desc: "工廠，建於industrialZone區域，提升城市產出。"
    },
    {
      id: "powerPlant", name: "發電廠", icon: "⚡", era: 5, cost: 580, maintenance: 3,
      yields: {food: 0, production: 4, gold: 0, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "industrialZone", tech: "electricity", civic: null, prereq: "factory",
      greatPersonPoints: {engineer: 1}, slots: {}, uniqueTo: null, desc: "發電廠，建於industrialZone區域，提升城市產出。"
    },
    {
      id: "nuclearPlant", name: "核電廠", icon: "☢️", era: 6, cost: 720, maintenance: 4,
      yields: {food: 0, production: 6, gold: 0, science: 2, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "industrialZone", tech: "nuclearFission", civic: null, prereq: "powerPlant",
      greatPersonPoints: {engineer: 1}, slots: {}, uniqueTo: null, desc: "核電廠，建於industrialZone區域，提升城市產出。"
    },
    {
      id: "barracks", name: "軍營", icon: "🪖", era: 0, cost: 90, maintenance: 1,
      yields: {food: 0, production: 1, gold: 0, science: 0, culture: 0, faith: 0}, housing: 1, amenities: 0,
      district: "encampment", tech: "bronzeWorking", civic: null, prereq: null, greatPersonPoints: {general: 1},
      slots: {}, uniqueTo: null, desc: "軍營，建於encampment區域，提升城市產出。"
    },
    {
      id: "stable", name: "馬廄", icon: "🐎", era: 1, cost: 120, maintenance: 1,
      yields: {food: 0, production: 1, gold: 0, science: 0, culture: 0, faith: 0}, housing: 1, amenities: 0,
      district: "encampment", tech: "horsebackRiding", civic: null, prereq: null, greatPersonPoints: {general: 1},
      slots: {}, uniqueTo: null, desc: "馬廄，建於encampment區域，提升城市產出。"
    },
    {
      id: "armory", name: "軍械庫", icon: "⚔️", era: 2, cost: 195, maintenance: 1,
      yields: {food: 0, production: 2, gold: 0, science: 0, culture: 0, faith: 0}, housing: 1, amenities: 0,
      district: "encampment", tech: "militaryEngineering", civic: null, prereq: "barracks",
      greatPersonPoints: {general: 1}, slots: {}, uniqueTo: null, desc: "軍械庫，建於encampment區域，提升城市產出。"
    },
    {
      id: "militaryAcademy", name: "軍事學院", icon: "🎖️", era: 4, cost: 390, maintenance: 2,
      yields: {food: 0, production: 3, gold: 0, science: 0, culture: 0, faith: 0}, housing: 1, amenities: 0,
      district: "encampment", tech: "militaryScience", civic: null, prereq: "armory",
      greatPersonPoints: {general: 1}, slots: {}, uniqueTo: null, desc: "軍事學院，建於encampment區域，提升城市產出。"
    },
    {
      id: "arena", name: "競技場", icon: "🏟️", era: 1, cost: 150, maintenance: 1,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 1, faith: 0}, housing: 0, amenities: 1,
      district: "entertainmentComplex", tech: null, civic: "gamesRecreation", prereq: null, greatPersonPoints: {},
      slots: {}, uniqueTo: null, desc: "競技場，建於entertainmentComplex區域，提升城市產出。"
    },
    {
      id: "zoo", name: "動物園", icon: "🦁", era: 4, cost: 445, maintenance: 2,
      yields: {food: 0, production: 0, gold: 0, science: 1, culture: 0, faith: 0}, housing: 0, amenities: 1,
      district: "entertainmentComplex", tech: null, civic: "naturalHistory", prereq: "arena",
      greatPersonPoints: {}, slots: {}, uniqueTo: null, desc: "動物園，建於entertainmentComplex區域，提升城市產出。"
    },
    {
      id: "stadium", name: "體育場", icon: "🏟️", era: 6, cost: 580, maintenance: 3,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 2, faith: 0}, housing: 0, amenities: 2,
      district: "entertainmentComplex", tech: null, civic: "professionalSports", prereq: "zoo",
      greatPersonPoints: {}, slots: {}, uniqueTo: null, desc: "體育場，建於entertainmentComplex區域，提升城市產出。"
    },
    {
      id: "ferrisWheel", name: "摩天輪", icon: "🎡", era: 4, cost: 290, maintenance: 2,
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 1, faith: 0}, housing: 0, amenities: 1,
      district: "waterPark", tech: "steel", civic: null, prereq: null, greatPersonPoints: {}, slots: {},
      uniqueTo: null, desc: "摩天輪，建於waterPark區域，提升城市產出。"
    },
    {
      id: "aquarium", name: "水族館", icon: "🐠", era: 5, cost: 445, maintenance: 2,
      yields: {food: 1, production: 0, gold: 0, science: 1, culture: 0, faith: 0}, housing: 0, amenities: 1,
      district: "waterPark", tech: null, civic: "naturalHistory", prereq: "ferrisWheel", greatPersonPoints: {},
      slots: {}, uniqueTo: null, desc: "水族館，建於waterPark區域，提升城市產出。"
    },
    {
      id: "aquaticCenter", name: "水上運動中心", icon: "🏊", era: 6, cost: 580, maintenance: 3,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 2, faith: 0}, housing: 0, amenities: 2,
      district: "waterPark", tech: null, civic: "professionalSports", prereq: "aquarium", greatPersonPoints: {},
      slots: {}, uniqueTo: null, desc: "水上運動中心，建於waterPark區域，提升城市產出。"
    },
    {
      id: "hangar", name: "機棚", icon: "✈️", era: 5, cost: 290, maintenance: 2,
      yields: {food: 0, production: 2, gold: 0, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "aerodrome", tech: "flight", civic: null, prereq: null, greatPersonPoints: {}, slots: {},
      uniqueTo: null, desc: "機棚，建於aerodrome區域，提升城市產出。"
    },
    {
      id: "airport", name: "機場", icon: "🛫", era: 6, cost: 450, maintenance: 3,
      yields: {food: 0, production: 0, gold: 3, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "aerodrome", tech: "advancedFlight", civic: null, prereq: "hangar", greatPersonPoints: {},
      slots: {}, uniqueTo: null, desc: "機場，建於aerodrome區域，提升城市產出。"
    },
    {
      id: "shoppingMall", name: "購物中心", icon: "🛍️", era: 5, cost: 290, maintenance: 2,
      yields: {food: 0, production: 0, gold: 3, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 1,
      district: "neighborhood", tech: null, civic: "capitalism", prereq: null, greatPersonPoints: {}, slots: {},
      uniqueTo: null, desc: "購物中心，建於neighborhood區域，提升城市產出。"
    },
    {
      id: "foodMarket", name: "美食市場", icon: "🍜", era: 5, cost: 290, maintenance: 2,
      yields: {food: 2, production: 0, gold: 1, science: 0, culture: 0, faith: 0}, housing: 1, amenities: 1,
      district: "neighborhood", tech: null, civic: "urbanization", prereq: null, greatPersonPoints: {}, slots: {},
      uniqueTo: null, desc: "美食市場，建於neighborhood區域，提升城市產出。"
    },
    {
      id: "satelliteFactory", name: "衛星工廠", icon: "🛰️", era: 6, cost: 580, maintenance: 3,
      yields: {food: 0, production: 3, gold: 0, science: 2, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "spaceport", tech: "rocketry", civic: null, prereq: null, greatPersonPoints: {engineer: 1},
      slots: {}, uniqueTo: null, desc: "衛星工廠，建於spaceport區域，提升城市產出。"
    },
    {
      id: "missionControl", name: "任務控制中心", icon: "🎛️", era: 6, cost: 720, maintenance: 4,
      yields: {food: 0, production: 0, gold: 0, science: 4, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "spaceport", tech: "satellites", civic: null, prereq: "satelliteFactory",
      greatPersonPoints: {scientist: 1}, slots: {}, uniqueTo: null, desc: "任務控制中心，建於spaceport區域，提升城市產出。"
    },
    {
      id: "hydroelectricDam", name: "水力發電壩", icon: "🌊", era: 5, cost: 450, maintenance: 2,
      yields: {food: 0, production: 4, gold: 0, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 1,
      district: "dam", tech: "electricity", civic: null, prereq: null, greatPersonPoints: {engineer: 1},
      slots: {}, uniqueTo: null, desc: "水力發電壩，建於dam區域，提升城市產出。"
    },
    {
      id: "aqueductBuilding", name: "引水道", icon: "💧", era: 1, cost: 0, maintenance: 0,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, housing: 2, amenities: 0,
      district: "aqueduct", tech: "engineering", civic: null, prereq: null, greatPersonPoints: {}, slots: {},
      uniqueTo: null, desc: "引水道，建於aqueduct區域，提升城市產出。"
    },
    {
      id: "mistHarbor", name: "霧港燈塔", icon: "🌫️", era: 1, cost: 90, maintenance: 1,
      yields: {food: 2, production: 0, gold: 2, science: 0, culture: 0, faith: 0}, housing: 1, amenities: 0,
      district: "harbor", tech: "celestialNavigation", civic: null, prereq: null, greatPersonPoints: {admiral: 1},
      slots: {}, uniqueTo: "mistral", desc: "霧港燈塔，文明專屬建築，造價更低或產出更高。"
    },
    {
      id: "dawnObservatory", name: "曦光天文台", icon: "🌅", era: 2, cost: 190, maintenance: 1,
      yields: {food: 0, production: 0, gold: 0, science: 4, culture: 0, faith: 1}, housing: 0, amenities: 0,
      district: "campus", tech: "education", civic: null, prereq: "library", greatPersonPoints: {scientist: 1},
      slots: {}, uniqueTo: "dawnempire", desc: "曦光天文台，文明專屬建築，造價更低或產出更高。"
    },
    {
      id: "forgeHall", name: "熔爐大廳", icon: "🔥", era: 2, cost: 140, maintenance: 1,
      yields: {food: 0, production: 3, gold: 0, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "industrialZone", tech: "apprenticeship", civic: null, prereq: null,
      greatPersonPoints: {engineer: 1}, slots: {}, uniqueTo: "ironpeak", desc: "熔爐大廳，文明專屬建築，造價更低或產出更高。"
    },
    {
      id: "groveShrine", name: "古林聖壇", icon: "🌳", era: 0, cost: 50, maintenance: 0,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 1, faith: 3}, housing: 0, amenities: 0,
      district: "holySite", tech: "astrology", civic: null, prereq: null, greatPersonPoints: {prophet: 1},
      slots: {}, uniqueTo: "verdant", desc: "古林聖壇，文明專屬建築，造價更低或產出更高。"
    },
    {
      id: "oasisBazaar", name: "綠洲市集", icon: "🏜️", era: 1, cost: 90, maintenance: 1,
      yields: {food: 1, production: 0, gold: 4, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 1,
      district: "commercialHub", tech: "currency", civic: null, prereq: null, greatPersonPoints: {merchant: 1},
      slots: {}, uniqueTo: "sandspire", desc: "綠洲市集，文明專屬建築，造價更低或產出更高。"
    },
    {
      id: "iceVault", name: "冰窖倉庫", icon: "🧊", era: 1, cost: 90, maintenance: 0,
      yields: {food: 2, production: 0, gold: 1, science: 0, culture: 0, faith: 0}, housing: 1, amenities: 0,
      district: "cityCenter", tech: "construction", civic: null, prereq: null, greatPersonPoints: {}, slots: {},
      uniqueTo: "frosthaven", desc: "冰窖倉庫，文明專屬建築，造價更低或產出更高。"
    },
    {
      id: "warForge", name: "戰火鍛坊", icon: "⚒️", era: 1, cost: 70, maintenance: 1,
      yields: {food: 0, production: 2, gold: 0, science: 0, culture: 0, faith: 0}, housing: 1, amenities: 0,
      district: "encampment", tech: "bronzeWorking", civic: null, prereq: null, greatPersonPoints: {general: 1},
      slots: {}, uniqueTo: "emberclan", desc: "戰火鍛坊，文明專屬建築，造價更低或產出更高。"
    },
    {
      id: "coralMarket", name: "珊瑚市場", icon: "🪸", era: 1, cost: 90, maintenance: 1,
      yields: {food: 1, production: 0, gold: 3, science: 0, culture: 0, faith: 0}, housing: 1, amenities: 0,
      district: "harbor", tech: "celestialNavigation", civic: null, prereq: null, greatPersonPoints: {admiral: 1},
      slots: {}, uniqueTo: "tideborn", desc: "珊瑚市場，文明專屬建築，造價更低或產出更高。"
    },
    {
      id: "quarryGuild", name: "採石行會", icon: "🪨", era: 1, cost: 100, maintenance: 1,
      yields: {food: 0, production: 2, gold: 1, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "industrialZone", tech: "construction", civic: null, prereq: null,
      greatPersonPoints: {engineer: 1}, slots: {}, uniqueTo: "stoneveil", desc: "採石行會，文明專屬建築，造價更低或產出更高。"
    },
    {
      id: "starLibrary", name: "星圖圖書館", icon: "⭐", era: 1, cost: 70, maintenance: 1,
      yields: {food: 0, production: 0, gold: 0, science: 3, culture: 1, faith: 0}, housing: 0, amenities: 0,
      district: "campus", tech: "writing", civic: null, prereq: null, greatPersonPoints: {scientist: 1},
      slots: {writing: 1}, uniqueTo: "starfall", desc: "星圖圖書館，文明專屬建築，造價更低或產出更高。"
    },
    {
      id: "canalOffice", name: "運河署", icon: "🚣", era: 1, cost: 90, maintenance: 1,
      yields: {food: 1, production: 0, gold: 2, science: 0, culture: 0, faith: 0}, housing: 1, amenities: 0,
      district: "commercialHub", tech: "currency", civic: null, prereq: null, greatPersonPoints: {merchant: 1},
      slots: {}, uniqueTo: "riverbend", desc: "運河署，文明專屬建築，造價更低或產出更高。"
    },
    {
      id: "countingHouse", name: "帳房總號", icon: "🧮", era: 3, cost: 150, maintenance: 1,
      yields: {food: 0, production: 0, gold: 5, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "commercialHub", tech: "banking", civic: null, prereq: "market", greatPersonPoints: {merchant: 2},
      slots: {}, uniqueTo: "goldleaf", desc: "帳房總號，文明專屬建築，造價更低或產出更高。"
    },
    {
      id: "spyDen", name: "密探巢穴", icon: "🦉", era: 2, cost: 150, maintenance: 1,
      yields: {food: 0, production: 0, gold: 1, science: 2, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "cityCenter", tech: null, civic: "mercenaries", prereq: null, greatPersonPoints: {}, slots: {},
      uniqueTo: "nightowl", desc: "密探巢穴，文明專屬建築，造價更低或產出更高。"
    },
    {
      id: "pilgrimHost", name: "朝聖者驛站", icon: "☀️", era: 1, cost: 90, maintenance: 1,
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 0, faith: 3}, housing: 0, amenities: 1,
      district: "holySite", tech: null, civic: "theology", prereq: "shrine", greatPersonPoints: {prophet: 1},
      slots: {}, uniqueTo: "sunspire", desc: "朝聖者驛站，文明專屬建築，造價更低或產出更高。"
    },
    {
      id: "yurtCamp", name: "氈帳營地", icon: "⛺", era: 1, cost: 70, maintenance: 0,
      yields: {food: 1, production: 1, gold: 0, science: 0, culture: 0, faith: 0}, housing: 1, amenities: 0,
      district: "encampment", tech: "horsebackRiding", civic: null, prereq: null, greatPersonPoints: {general: 1},
      slots: {}, uniqueTo: "windstep", desc: "氈帳營地，文明專屬建築，造價更低或產出更高。"
    },
    {
      id: "gemExchange", name: "寶石交易所", icon: "💎", era: 3, cost: 170, maintenance: 1,
      yields: {food: 0, production: 0, gold: 5, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 1,
      district: "commercialHub", tech: "banking", civic: null, prereq: "market", greatPersonPoints: {merchant: 1},
      slots: {}, uniqueTo: "deepforge", desc: "寶石交易所，文明專屬建築，造價更低或產出更高。"
    },
    {
      id: "lotusGarden", name: "蓮池庭園", icon: "🪷", era: 1, cost: 90, maintenance: 1,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 2, faith: 2}, housing: 0, amenities: 1,
      district: "theaterSquare", tech: null, civic: "dramaPoetry", prereq: null, greatPersonPoints: {artist: 1},
      slots: {art: 1}, uniqueTo: "lotus", desc: "蓮池庭園，文明專屬建築，造價更低或產出更高。"
    },
    {
      id: "skyDock", name: "天穹船塢", icon: "🛩️", era: 5, cost: 220, maintenance: 2,
      yields: {food: 0, production: 3, gold: 2, science: 0, culture: 0, faith: 0}, housing: 0, amenities: 0,
      district: "aerodrome", tech: "flight", civic: null, prereq: null, greatPersonPoints: {}, slots: {},
      uniqueTo: "skyward", desc: "天穹船塢，文明專屬建築，造價更低或產出更高。"
    }
  ];

  civ.DISTRICTS = [
    {
      id: "campus", name: "校園", icon: "🎓", era: 0, cost: 54, tech: "writing", civic: null, housing: 0,
      amenities: 0, specialistSlots: 3, greatPersonPoints: {scientist: 1},
      adjacency: [
        {source: "terrain:mountain", yieldType: "science", amount: 1, per: 1},
        {source: "feature:rainforest", yieldType: "science", amount: 1, per: 2},
        {source: "feature:geothermal", yieldType: "science", amount: 2, per: 1},
        {source: "feature:reef", yieldType: "science", amount: 2, per: 1},
        {source: "district:any", yieldType: "science", amount: 1, per: 2}
      ],
      placement: {
        terrains: ["grassland", "plains", "desert", "tundra", "snow"], requiresRiver: false, requiresCoast: false
      },
      desc: "科學核心，鄰近山脈、雨林與地熱時產出大增。"
    },
    {
      id: "holySite", name: "聖地", icon: "⛪", era: 0, cost: 54, tech: "astrology", civic: null, housing: 0,
      amenities: 0, specialistSlots: 3, greatPersonPoints: {prophet: 1},
      adjacency: [
        {source: "terrain:mountain", yieldType: "faith", amount: 1, per: 1},
        {source: "feature:forest", yieldType: "faith", amount: 1, per: 2},
        {source: "naturalWonder", yieldType: "faith", amount: 2, per: 1},
        {source: "district:any", yieldType: "faith", amount: 1, per: 2}
      ],
      placement: {
        terrains: ["grassland", "plains", "desert", "tundra", "snow"], requiresRiver: false, requiresCoast: false
      },
      desc: "信仰核心，產生偉大先知點數以創立宗教。"
    },
    {
      id: "theaterSquare", name: "劇院廣場", icon: "🎭", era: 1, cost: 54, tech: null, civic: "dramaPoetry",
      housing: 0, amenities: 0, specialistSlots: 3, greatPersonPoints: {writer: 1, artist: 1, musician: 1},
      adjacency: [
        {source: "wonder", yieldType: "culture", amount: 2, per: 1},
        {source: "district:any", yieldType: "culture", amount: 1, per: 2},
        {source: "entertainmentComplex", yieldType: "culture", amount: 1, per: 1}
      ],
      placement: {
        terrains: ["grassland", "plains", "desert", "tundra", "snow"], requiresRiver: false, requiresCoast: false
      },
      desc: "文化核心，鄰近奇觀與娛樂設施時更繁盛。"
    },
    {
      id: "commercialHub", name: "商業中心", icon: "🏪", era: 1, cost: 54, tech: "currency", civic: null, housing: 0,
      amenities: 0, specialistSlots: 3, greatPersonPoints: {merchant: 1},
      adjacency: [
        {source: "river", yieldType: "gold", amount: 2, per: 1},
        {source: "district:harbor", yieldType: "gold", amount: 2, per: 1},
        {source: "district:any", yieldType: "gold", amount: 1, per: 2}
      ],
      placement: {
        terrains: ["grassland", "plains", "desert", "tundra", "snow"], requiresRiver: false, requiresCoast: false
      },
      desc: "金幣與貿易路線核心，河畔與港口旁最佳。"
    },
    {
      id: "harbor", name: "港口", icon: "⚓", era: 1, cost: 54, tech: "celestialNavigation", civic: null, housing: 0,
      amenities: 0, specialistSlots: 3, greatPersonPoints: {admiral: 1},
      adjacency: [
        {source: "cityCenter", yieldType: "gold", amount: 2, per: 1},
        {source: "resource:sea", yieldType: "gold", amount: 1, per: 1},
        {source: "district:any", yieldType: "gold", amount: 1, per: 2}
      ],
      placement: {terrains: ["coast", "ocean"], requiresRiver: false, requiresCoast: true},
      desc: "海洋城市的經濟與海軍核心，必須建於水域。"
    },
    {
      id: "industrialZone", name: "工業區", icon: "🏭", era: 2, cost: 54, tech: "apprenticeship", civic: null,
      housing: 0, amenities: 0, specialistSlots: 3, greatPersonPoints: {engineer: 1},
      adjacency: [
        {source: "resource:mine", yieldType: "production", amount: 1, per: 1},
        {source: "district:aqueduct", yieldType: "production", amount: 2, per: 1},
        {source: "district:dam", yieldType: "production", amount: 2, per: 1},
        {source: "feature:geothermal", yieldType: "production", amount: 1, per: 1},
        {source: "district:any", yieldType: "production", amount: 1, per: 2}
      ],
      placement: {
        terrains: ["grassland", "plains", "desert", "tundra", "snow"], requiresRiver: false, requiresCoast: false
      },
      desc: "產能核心，鄰近礦場、水渠與水壩時效率驚人。"
    },
    {
      id: "encampment", name: "軍營區", icon: "🪖", era: 0, cost: 54, tech: "bronzeWorking", civic: null, housing: 0,
      amenities: 0, specialistSlots: 3, greatPersonPoints: {general: 1}, adjacency: [],
      placement: {
        terrains: ["grassland", "plains", "desert", "tundra", "snow"], requiresRiver: false, requiresCoast: false,
        notAdjacentCityCenter: true
      },
      desc: "軍事生產與防禦據點，不可緊鄰市中心。"
    },
    {
      id: "aerodrome", name: "機場區", icon: "🛫", era: 5, cost: 54, tech: "flight", civic: null, housing: 0,
      amenities: 0, specialistSlots: 1, greatPersonPoints: {}, adjacency: [],
      placement: {
        terrains: ["grassland", "plains", "desert", "tundra"], requiresRiver: false, requiresCoast: false,
        flatOnly: true
      },
      desc: "空中單位的基地，必須建於平坦地形。"
    },
    {
      id: "spaceport", name: "太空發射場", icon: "🚀", era: 6, cost: 2000, tech: "rocketry", civic: null, housing: 0,
      amenities: 0, specialistSlots: 1, greatPersonPoints: {}, adjacency: [],
      placement: {
        terrains: ["grassland", "plains", "desert", "tundra", "snow"], requiresRiver: false, requiresCoast: false,
        flatOnly: true
      },
      desc: "科學勝利的起點，發射衛星與星際飛船。"
    },
    {
      id: "entertainmentComplex", name: "娛樂中心", icon: "🎡", era: 1, cost: 54, tech: null, civic: "gamesRecreation",
      housing: 0, amenities: 1, specialistSlots: 1, greatPersonPoints: {}, adjacency: [],
      placement: {
        terrains: ["grassland", "plains", "desert", "tundra", "snow"], requiresRiver: false, requiresCoast: false
      },
      desc: "提供宜居度，後期建築影響周邊城市。"
    },
    {
      id: "waterPark", name: "水上樂園", icon: "🏖️", era: 1, cost: 54, tech: null, civic: "gamesRecreation",
      housing: 0, amenities: 1, specialistSlots: 1, greatPersonPoints: {}, adjacency: [],
      placement: {terrains: ["coast", "ocean"], requiresRiver: false, requiresCoast: true},
      desc: "海上娛樂設施，提供宜居度與旅遊吸引力。"
    },
    {
      id: "neighborhood", name: "社區", icon: "🏘️", era: 4, cost: 54, tech: null, civic: "urbanization", housing: 4,
      amenities: 0, specialistSlots: 0, greatPersonPoints: {}, adjacency: [],
      placement: {
        terrains: ["grassland", "plains", "desert", "tundra", "snow"], requiresRiver: false, requiresCoast: false
      },
      desc: "依魅力提供住房，魅力越高住房越多。"
    },
    {
      id: "aqueduct", name: "水渠", icon: "💧", era: 1, cost: 36, tech: "engineering", civic: null, housing: 2,
      amenities: 0, specialistSlots: 0, greatPersonPoints: {}, adjacency: [],
      placement: {
        terrains: ["grassland", "plains", "desert", "tundra", "snow"], requiresRiver: true, requiresCoast: false,
        adjacentCityCenter: true
      },
      desc: "引水入城提供住房，必須鄰近市中心與淡水。"
    },
    {
      id: "dam", name: "水壩", icon: "🌊", era: 4, cost: 81, tech: null, civic: "civilEngineering", housing: 0,
      amenities: 1, specialistSlots: 1, greatPersonPoints: {engineer: 1}, adjacency: [],
      placement: {
        terrains: ["grassland", "plains", "desert", "tundra", "snow"], requiresRiver: true, requiresCoast: false,
        floodplainsOnly: true
      },
      desc: "防洪並發電，必須建於氾濫平原河段。"
    }
  ];

  civ.WONDERS = [
    {
      id: "pyramids", name: "金字塔", icon: "🔺", era: 0, cost: 220, tech: "masonry", civic: null,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 2, faith: 0}, placement: {desc: "沙漠地塊"},
      effects: {desc: "建造者次數+1，免費建造者"}, slots: {}, desc: "金字塔：建造者次數+1，免費建造者。"
    },
    {
      id: "hangingGardens", name: "空中花園", icon: "🌿", era: 0, cost: 180, tech: "irrigation", civic: null,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, placement: {desc: "河流旁"},
      effects: {desc: "所有城市人口成長+15%"}, slots: {}, desc: "空中花園：所有城市人口成長+15%。"
    },
    {
      id: "oracle", name: "神諭所", icon: "🔮", era: 0, cost: 290, tech: null, civic: "mysticism",
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 1, faith: 1}, placement: {desc: "丘陵地塊"},
      effects: {desc: "偉人點數購買折扣"}, slots: {}, desc: "神諭所：偉人點數購買折扣。"
    },
    {
      id: "stonehenge", name: "巨石陣", icon: "🗿", era: 0, cost: 180, tech: "astrology", civic: null,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 2}, placement: {desc: "平坦地塊旁石材"},
      effects: {desc: "免費偉大先知"}, slots: {}, desc: "巨石陣：免費偉大先知。"
    },
    {
      id: "greatLighthouse", name: "大燈塔", icon: "🗼", era: 1, cost: 290, tech: "celestialNavigation", civic: null,
      yields: {food: 0, production: 0, gold: 3, science: 0, culture: 0, faith: 0}, placement: {desc: "海岸旁港口"},
      effects: {desc: "海軍移動+1，商人+1"}, slots: {}, desc: "大燈塔：海軍移動+1，商人+1。"
    },
    {
      id: "colosseum", name: "競技場奇觀", icon: "🏟️", era: 1, cost: 400, tech: null, civic: "gamesRecreation",
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 2, faith: 0}, placement: {desc: "娛樂中心旁"},
      effects: {desc: "周邊城市宜居度與文化"}, slots: {}, desc: "競技場奇觀：周邊城市宜居度與文化。"
    },
    {
      id: "petra", name: "佩特拉", icon: "🏜️", era: 1, cost: 400, tech: "mathematics", civic: null,
      yields: {food: 2, production: 2, gold: 2, science: 0, culture: 0, faith: 0}, placement: {desc: "沙漠地塊"},
      effects: {desc: "沙漠地塊產出大幅提升"}, slots: {}, desc: "佩特拉：沙漠地塊產出大幅提升。"
    },
    {
      id: "greatLibrary", name: "大圖書館", icon: "📚", era: 1, cost: 400, tech: null, civic: "recordedHistory",
      yields: {food: 0, production: 0, gold: 0, science: 2, culture: 0, faith: 0}, placement: {desc: "校園旁"},
      effects: {desc: "獲得所有已研發科技的尤里卡"}, slots: {}, desc: "大圖書館：獲得所有已研發科技的尤里卡。"
    },
    {
      id: "terracottaArmy", name: "兵馬俑", icon: "🗿", era: 1, cost: 400, tech: "construction", civic: null,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, placement: {desc: "軍營區旁"},
      effects: {desc: "所有單位免費晉升"}, slots: {}, desc: "兵馬俑：所有單位免費晉升。"
    },
    {
      id: "machuPicchu", name: "馬丘比丘", icon: "⛰️", era: 2, cost: 710, tech: "engineering", civic: null,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, placement: {desc: "山脈地塊"},
      effects: {desc: "山脈旁區域相鄰加成"}, slots: {}, desc: "馬丘比丘：山脈旁區域相鄰加成。"
    },
    {
      id: "chichenItza", name: "奇琴伊察", icon: "🔺", era: 2, cost: 710, tech: null, civic: "guilds",
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 2, faith: 0}, placement: {desc: "雨林地塊"},
      effects: {desc: "雨林地塊文化與產能"}, slots: {}, desc: "奇琴伊察：雨林地塊文化與產能。"
    },
    {
      id: "alhambram", name: "阿爾罕布拉宮", icon: "🏰", era: 2, cost: 710, tech: null, civic: "divineRight",
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, placement: {desc: "丘陵地塊"},
      effects: {desc: "軍事政策槽+1，宜居度"}, slots: {}, desc: "阿爾罕布拉宮：軍事政策槽+1，宜居度。"
    },
    {
      id: "kilwa", name: "基爾瓦", icon: "⚓", era: 2, cost: 710, tech: "machinery", civic: null,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, placement: {desc: "海岸地塊"},
      effects: {desc: "城邦宗主加成翻倍"}, slots: {}, desc: "基爾瓦：城邦宗主加成翻倍。"
    },
    {
      id: "forbiddenCity", name: "紫禁城", icon: "🏯", era: 3, cost: 920, tech: null, civic: "mercantilism",
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 5, faith: 0}, placement: {desc: "平坦地塊"},
      effects: {desc: "萬用政策槽+1"}, slots: {}, desc: "紫禁城：萬用政策槽+1。"
    },
    {
      id: "potalaPalace", name: "布達拉宮", icon: "🏔️", era: 3, cost: 920, tech: null, civic: "diplomaticService",
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 2, faith: 2}, placement: {desc: "丘陵地塊"},
      effects: {desc: "外交政策槽+1"}, slots: {}, desc: "布達拉宮：外交政策槽+1。"
    },
    {
      id: "bigBen", name: "大笨鐘", icon: "🕰️", era: 4, cost: 1450, tech: "economics", civic: null,
      yields: {food: 0, production: 0, gold: 6, science: 0, culture: 0, faith: 0}, placement: {desc: "河流旁商業中心"},
      effects: {desc: "金幣翻倍，經濟政策槽+1"}, slots: {}, desc: "大笨鐘：金幣翻倍，經濟政策槽+1。"
    },
    {
      id: "eiffelTower", name: "艾菲爾鐵塔", icon: "🗼", era: 4, cost: 1620, tech: "steel", civic: null,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 2, faith: 0}, placement: {desc: "平坦地塊"},
      effects: {desc: "所有地塊魅力+2"}, slots: {}, desc: "艾菲爾鐵塔：所有地塊魅力+2。"
    },
    {
      id: "statueOfLiberty", name: "自由女神像", icon: "🗽", era: 4, cost: 1620, tech: null, civic: "civilEngineering",
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, placement: {desc: "海岸旁港口"},
      effects: {desc: "免費拓荒者，忠誠度"}, slots: {}, desc: "自由女神像：免費拓荒者，忠誠度。"
    },
    {
      id: "oxfordUniversity", name: "牛津大學", icon: "🎓", era: 4, cost: 920, tech: "scientificTheory", civic: null,
      yields: {food: 0, production: 0, gold: 0, science: 3, culture: 0, faith: 0}, placement: {desc: "校園旁草原"},
      effects: {desc: "免費科技，偉大科學家點數"}, slots: {}, desc: "牛津大學：免費科技，偉大科學家點數。"
    },
    {
      id: "bolshoiTheatre", name: "大劇院", icon: "🎭", era: 4, cost: 1450, tech: null, civic: "operaBallet",
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 2, faith: 0}, placement: {desc: "劇院廣場旁"},
      effects: {desc: "免費市政，偉人點數"}, slots: {}, desc: "大劇院：免費市政，偉人點數。"
    },
    {
      id: "ruhrValley", name: "魯爾工業區", icon: "🏭", era: 4, cost: 1240, tech: "industrialization", civic: null,
      yields: {food: 0, production: 3, gold: 0, science: 0, culture: 0, faith: 0}, placement: {desc: "河流旁工業區"},
      effects: {desc: "城市產能+20%"}, slots: {}, desc: "魯爾工業區：城市產能+20%。"
    },
    {
      id: "cristoRedentor", name: "救世基督像", icon: "✝️", era: 5, cost: 1620, tech: null, civic: "massMedia",
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 4, faith: 0}, placement: {desc: "丘陵地塊"},
      effects: {desc: "海濱度假村旅遊翻倍"}, slots: {}, desc: "救世基督像：海濱度假村旅遊翻倍。"
    },
    {
      id: "broadway", name: "百老匯", icon: "🎭", era: 5, cost: 1620, tech: null, civic: "massMedia",
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 3, faith: 0}, placement: {desc: "劇院廣場旁平坦地塊"},
      effects: {desc: "免費偉大音樂家"}, slots: {}, desc: "百老匯：免費偉大音樂家。"
    },
    {
      id: "sydneyOperaHouse", name: "雪梨歌劇院", icon: "🎶", era: 7, cost: 1850, tech: null, civic: "culturalHeritage",
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 5, faith: 0}, placement: {desc: "海岸地塊"},
      effects: {desc: "偉大音樂家點數與作品槽"}, slots: {}, desc: "雪梨歌劇院：偉大音樂家點數與作品槽。"
    },
    {
      id: "maracana", name: "馬拉卡納體育場", icon: "🏟️", era: 6, cost: 1850, tech: null, civic: "professionalSports",
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 2, faith: 0}, placement: {desc: "娛樂中心旁"},
      effects: {desc: "所有城市宜居度+2"}, slots: {}, desc: "馬拉卡納體育場：所有城市宜居度+2。"
    },
    {
      id: "greatZimbabwe", name: "大辛巴威", icon: "🐄", era: 3, cost: 920, tech: "banking", civic: null,
      yields: {food: 0, production: 0, gold: 5, science: 0, culture: 0, faith: 0}, placement: {desc: "牛群資源旁商業中心"},
      effects: {desc: "貿易路線金幣大幅提升"}, slots: {}, desc: "大辛巴威：貿易路線金幣大幅提升。"
    },
    {
      id: "venetianArsenal", name: "威尼斯軍械庫", icon: "🚢", era: 5, cost: 920, tech: "massProduction", civic: null,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, placement: {desc: "海岸旁工業區"},
      effects: {desc: "海軍單位雙倍生產"}, slots: {}, desc: "威尼斯軍械庫：海軍單位雙倍生產。"
    },
    {
      id: "hueyTeocalli", name: "休伊神廟", icon: "🌊", era: 2, cost: 710, tech: "militaryTactics", civic: null,
      yields: {food: 1, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, placement: {desc: "湖泊地塊"},
      effects: {desc: "湖泊地塊產出提升"}, slots: {}, desc: "休伊神廟：湖泊地塊產出提升。"
    },
    {
      id: "jebelBarkal", name: "傑貝爾巴卡爾", icon: "⛰️", era: 1, cost: 400, tech: "ironWorking", civic: null,
      yields: {food: 0, production: 2, gold: 0, science: 0, culture: 0, faith: 4}, placement: {desc: "沙漠丘陵"},
      effects: {desc: "鐵產量與信仰"}, slots: {}, desc: "傑貝爾巴卡爾：鐵產量與信仰。"
    },
    {
      id: "mausoleum", name: "摩索拉斯陵墓", icon: "🏛️", era: 1, cost: 400, tech: null, civic: "defensiveTactics",
      yields: {food: 0, production: 0, gold: 0, science: 1, culture: 0, faith: 1}, placement: {desc: "海岸旁港口"},
      effects: {desc: "偉大工程師額外次數"}, slots: {}, desc: "摩索拉斯陵墓：偉大工程師額外次數。"
    },
    {
      id: "templeOfArtemis", name: "阿提米絲神廟", icon: "🏹", era: 0, cost: 290, tech: "archery", civic: null,
      yields: {food: 3, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, placement: {desc: "營地改良旁"},
      effects: {desc: "營地食物與宜居度"}, slots: {}, desc: "阿提米絲神廟：營地食物與宜居度。"
    },
    {
      id: "apadana", name: "阿帕達納宮", icon: "🏛️", era: 1, cost: 400, tech: null, civic: "politicalPhilosophy",
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0}, placement: {desc: "首都旁"},
      effects: {desc: "建造奇觀獲得使者"}, slots: {}, desc: "阿帕達納宮：建造奇觀獲得使者。"
    },
    {
      id: "colossus", name: "羅德島巨像", icon: "🗽", era: 1, cost: 400, tech: "shipbuilding", civic: null,
      yields: {food: 0, production: 0, gold: 3, science: 0, culture: 0, faith: 0}, placement: {desc: "海岸旁港口"},
      effects: {desc: "商人+1，海軍金幣"}, slots: {}, desc: "羅德島巨像：商人+1，海軍金幣。"
    },
    {
      id: "mahabodhiTemple", name: "摩訶菩提寺", icon: "🪷", era: 1, cost: 400, tech: null, civic: "theology",
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 4}, placement: {desc: "森林旁聖地"},
      effects: {desc: "免費使徒"}, slots: {}, desc: "摩訶菩提寺：免費使徒。"
    },
    {
      id: "stBasils", name: "聖巴西爾大教堂", icon: "⛪", era: 3, cost: 920, tech: null, civic: "reformedChurch",
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 3, faith: 0}, placement: {desc: "市中心旁"},
      effects: {desc: "宗教旅遊與作品槽"}, slots: {}, desc: "聖巴西爾大教堂：宗教旅遊與作品槽。"
    }
  ];

  civ.GOVERNMENTS = [
    {
      id: "chiefdom", name: "酋邦", icon: "🪶", era: 0, civic: "codeOfLaws",
      slots: {military: 1, economic: 1, diplomatic: 0, wildcard: 0}, bonuses: {desc: "初始政體"}, desc: "部落酋長統治的小型社會。"
    },
    {
      id: "autocracy", name: "獨裁政體", icon: "👑", era: 1, civic: "politicalPhilosophy",
      slots: {military: 2, economic: 1, diplomatic: 0, wildcard: 1},
      bonuses: {wonderProductionPct: 10, capitalYieldsPct: 1}, desc: "首都產出與奇觀建造加速。"
    },
    {
      id: "oligarchy", name: "寡頭政體", icon: "🏛️", era: 1, civic: "politicalPhilosophy",
      slots: {military: 1, economic: 1, diplomatic: 1, wildcard: 1},
      bonuses: {meleeCombatBonus: 4, unitExperiencePct: 20}, desc: "近戰單位戰力與經驗提升。"
    },
    {
      id: "classicalRepublic", name: "古典共和", icon: "🗳️", era: 1, civic: "politicalPhilosophy",
      slots: {military: 0, economic: 2, diplomatic: 1, wildcard: 1},
      bonuses: {greatPersonPointsPct: 15, amenitiesCapital: 1}, desc: "偉人點數與首都宜居度提升。"
    },
    {
      id: "monarchy", name: "君主制", icon: "🤴", era: 2, civic: "divineRight",
      slots: {military: 3, economic: 1, diplomatic: 1, wildcard: 1},
      bonuses: {housingPerWalls: 2, envoyInfluence: 50}, desc: "城牆提供住房，外交影響力提升。"
    },
    {
      id: "merchantRepublic", name: "商人共和", icon: "💱", era: 3, civic: "mercantilism",
      slots: {military: 1, economic: 2, diplomatic: 1, wildcard: 2},
      bonuses: {goldPurchaseDiscountPct: 15, tradeRouteGold: 2}, desc: "金幣購買折扣，貿易更賺錢。"
    },
    {
      id: "theocracy", name: "神權政體", icon: "⛪", era: 3, civic: "reformedChurch",
      slots: {military: 2, economic: 2, diplomatic: 0, wildcard: 2},
      bonuses: {faithPurchaseDiscountPct: 15, religiousCombatBonus: 5}, desc: "信仰購買折扣，宗教單位更強。"
    },
    {
      id: "democracy", name: "民主政體", icon: "🗽", era: 5, civic: "suffrage",
      slots: {military: 1, economic: 3, diplomatic: 2, wildcard: 2},
      bonuses: {tradeRouteYieldsPct: 20, housingDiscountPct: 50}, desc: "貿易收益與住房成本大改善。"
    },
    {
      id: "communism", name: "共產政體", icon: "☭", era: 5, civic: "classStruggle",
      slots: {military: 3, economic: 3, diplomatic: 1, wildcard: 1},
      bonuses: {productionPct: 10, defenseCombatBonus: 4}, desc: "產能提升，領土防禦更堅固。"
    },
    {
      id: "fascism", name: "法西斯政體", icon: "⚔️", era: 5, civic: "totalitarianism",
      slots: {military: 4, economic: 1, diplomatic: 1, wildcard: 2},
      bonuses: {combatBonus: 5, unitProductionPct: 50}, desc: "全軍戰力與軍事生產大幅提升。"
    },
    {
      id: "corporateLibertarianism", name: "企業自由主義", icon: "🏢", era: 7, civic: "nearFutureGovernance",
      slots: {military: 2, economic: 4, diplomatic: 1, wildcard: 3},
      bonuses: {goldPct: 10, productionPerTradeRoute: 3}, desc: "金幣與貿易產能並進的未來政體。"
    },
    {
      id: "syntheticTechnocracy", name: "合成技術官僚", icon: "🤖", era: 8, civic: "stellarGovernance",
      slots: {military: 3, economic: 3, diplomatic: 2, wildcard: 3},
      bonuses: {sciencePct: 10, powerProductionPct: 20}, desc: "以演算法治理的星際文明政體。"
    }
  ];

  civ.POLICIES = [
    {
      id: "discipline", name: "紀律", icon: "🪖", era: 0, type: "military", civic: "codeOfLaws",
      effects: {barbarianCombatBonus: 5}, desc: "對野蠻人戰力+5"
    },
    {
      id: "survey", name: "測量", icon: "🧭", era: 0, type: "military", civic: "codeOfLaws",
      effects: {reconExperiencePct: 100}, desc: "偵察單位經驗+100%"
    },
    {
      id: "agoge", name: "軍事訓練營", icon: "⚔️", era: 0, type: "military", civic: "craftsmanship",
      effects: {meleeRangedProductionPct: 50}, desc: "近戰與遠程單位產能+50%"
    },
    {
      id: "conscription", name: "徵兵", icon: "🎖️", era: 0, type: "military", civic: "stateWorkforce",
      effects: {unitMaintenanceDiscount: 1}, desc: "單位維護費-1"
    },
    {
      id: "maritimeIndustries", name: "海洋產業", icon: "⚓", era: 2, type: "military", civic: "navalTradition",
      effects: {navalProductionPct: 100}, desc: "海軍單位產能+100%"
    },
    {
      id: "raid", name: "劫掠", icon: "🏴‍☠️", era: 1, type: "military", civic: "militaryTraining",
      effects: {pillageYieldPct: 50}, desc: "掠奪收益+50%"
    },
    {
      id: "feudalContract", name: "封建契約", icon: "🏰", era: 2, type: "military", civic: "feudalism",
      effects: {cavalryProductionPct: 50}, desc: "騎兵單位產能+50%"
    },
    {
      id: "professionalArmy", name: "職業軍隊", icon: "🎖️", era: 2, type: "military", civic: "mercenaries",
      effects: {upgradeDiscountPct: 50}, desc: "單位升級金幣-50%"
    },
    {
      id: "retinues", name: "扈從", icon: "🛡️", era: 2, type: "military", civic: "mercenaries",
      effects: {upgradeResourceDiscountPct: 50}, desc: "單位升級資源-50%"
    },
    {
      id: "nationalIdentity", name: "民族認同", icon: "🚩", era: 4, type: "military", civic: "nationalism",
      effects: {corpsUnlocked: 1}, desc: "軍團與軍隊解鎖"
    },
    {
      id: "leveeEnMasse", name: "全民皆兵", icon: "🪖", era: 5, type: "military", civic: "mobilization",
      effects: {unitMaintenanceDiscount: 2}, desc: "單位維護費-2"
    },
    {
      id: "lightningWarfare", name: "閃電戰", icon: "⚡", era: 5, type: "military", civic: "totalitarianism",
      effects: {heavyCavalryMoves: 1}, desc: "重騎兵移動+1"
    },
    {
      id: "integratedSpaceCell", name: "整合太空單位", icon: "🛰️", era: 6, type: "military", civic: "spaceRace",
      effects: {spaceProductionPct: 15}, desc: "太空計畫產能+15%"
    },
    {
      id: "forceModernization", name: "軍隊現代化", icon: "🔫", era: 6, type: "military", civic: "rapidDeployment",
      effects: {upgradeDiscountPct: 50}, desc: "單位升級金幣-50%"
    },
    {
      id: "expropriation", name: "徵用", icon: "🏭", era: 4, type: "military", civic: "scorchedEarth",
      effects: {pillageYieldPct: 100}, desc: "掠奪與攻城收益提升"
    },
    {
      id: "urbanPlanning", name: "都市規劃", icon: "🏙️", era: 0, type: "economic", civic: "codeOfLaws",
      effects: {cityProduction: 1}, desc: "所有城市產能+1"
    },
    {
      id: "ilkum", name: "伊爾庫姆", icon: "🌾", era: 0, type: "economic", civic: "craftsmanship",
      effects: {builderProductionPct: 30}, desc: "建造者產能+30%"
    },
    {
      id: "caravansaries", name: "商隊驛站", icon: "🐫", era: 0, type: "economic", civic: "foreignTrade",
      effects: {tradeRouteGold: 2}, desc: "貿易路線金幣+2"
    },
    {
      id: "colonization", name: "殖民", icon: "🧭", era: 0, type: "economic", civic: "earlyEmpire",
      effects: {settlerProductionPct: 50}, desc: "拓荒者產能+50%"
    },
    {
      id: "corvee", name: "勞役", icon: "🏗️", era: 0, type: "economic", civic: "stateWorkforce",
      effects: {wonderProductionPct: 15}, desc: "奇觀產能+15%"
    },
    {
      id: "insulae", name: "集合住宅", icon: "🏘️", era: 1, type: "economic", civic: "gamesRecreation",
      effects: {neighborhoodHousing: 1}, desc: "社區住房+1"
    },
    {
      id: "serfdom", name: "農奴制", icon: "🌾", era: 2, type: "economic", civic: "feudalism",
      effects: {builderCharges: 2}, desc: "建造者次數+2"
    },
    {
      id: "craftsmen", name: "工匠", icon: "🔨", era: 2, type: "economic", civic: "guilds",
      effects: {industrialAdjacencyPct: 100}, desc: "工業區相鄰加成翻倍"
    },
    {
      id: "townCharters", name: "城鎮特許", icon: "📜", era: 2, type: "economic", civic: "guilds",
      effects: {commercialAdjacencyPct: 100}, desc: "商業中心相鄰加成翻倍"
    },
    {
      id: "naturalPhilosophy", name: "自然哲學", icon: "🔬", era: 1, type: "economic", civic: "recordedHistory",
      effects: {campusAdjacencyPct: 100}, desc: "校園相鄰加成翻倍"
    },
    {
      id: "aesthetics", name: "美學", icon: "🎨", era: 3, type: "economic", civic: "humanism",
      effects: {theaterAdjacencyPct: 100}, desc: "劇院廣場相鄰加成翻倍"
    },
    {
      id: "rationalism", name: "理性主義", icon: "💡", era: 3, type: "economic", civic: "enlightenment",
      effects: {campusBuildingSciencePct: 100}, desc: "校園建築科學翻倍"
    },
    {
      id: "freeMarket", name: "自由市場", icon: "📈", era: 3, type: "economic", civic: "mercantilism",
      effects: {commercialBuildingGoldPct: 100}, desc: "商業建築金幣翻倍"
    },
    {
      id: "publicWorks", name: "公共工程", icon: "🌉", era: 4, type: "economic", civic: "civilEngineering",
      effects: {builderProductionPct: 30}, desc: "建造者產能+30%"
    },
    {
      id: "newDeal", name: "新政", icon: "🏛️", era: 5, type: "economic", civic: "suffrage",
      effects: {districtHousing: 1, districtAmenities: 1}, desc: "區域住房與宜居度"
    },
    {
      id: "godKing", name: "神王", icon: "👑", era: 0, type: "diplomatic", civic: "codeOfLaws",
      effects: {capitalFaith: 1, capitalGold: 1}, desc: "首都信仰與金幣+1"
    },
    {
      id: "charismaticLeader", name: "魅力領袖", icon: "🤝", era: 0, type: "diplomatic", civic: "mysticism",
      effects: {influencePerTurn: 2}, desc: "外交影響力+2"
    },
    {
      id: "diplomaticLeague", name: "外交聯盟", icon: "🕊️", era: 1, type: "diplomatic", civic: "politicalPhilosophy",
      effects: {firstEnvoyDouble: 1}, desc: "首位使者算兩位"
    },
    {
      id: "merchantConfederation", name: "商人聯盟", icon: "💱", era: 2, type: "diplomatic", civic: "medievalFaires",
      effects: {tradeRouteGold: 1, merchantPoints: 1}, desc: "貿易路線金幣+1，商人點數"
    },
    {
      id: "wisselbanken", name: "匯兌銀行", icon: "🏦", era: 3, type: "diplomatic", civic: "diplomaticService",
      effects: {allyTradeYieldPct: 50}, desc: "與盟友貿易收益提升"
    },
    {
      id: "raj", name: "統治", icon: "👑", era: 3, type: "diplomatic", civic: "colonialism",
      effects: {suzerainYieldBonus: 2}, desc: "城邦宗主收益+2"
    },
    {
      id: "policeState", name: "警察國家", icon: "🚔", era: 5, type: "diplomatic", civic: "ideology",
      effects: {spyLevel: 1, loyalty: 1}, desc: "間諜等級+1，忠誠度"
    },
    {
      id: "cryptography", name: "密碼學", icon: "🔐", era: 6, type: "diplomatic", civic: "coldWar",
      effects: {enemySpyLevel: -2}, desc: "敵方間諜等級-2"
    },
    {
      id: "collectiveActivism", name: "集體行動", icon: "✊", era: 6, type: "diplomatic", civic: "coldWar",
      effects: {influencePerTurn: 3}, desc: "使者影響力提升"
    },
    {
      id: "internationalSpaceAgency", name: "國際太空總署", icon: "🚀", era: 6, type: "diplomatic", civic: "spaceRace",
      effects: {cityStateSciencePct: 5}, desc: "城邦科學加成"
    },
    {
      id: "militaryResearch", name: "軍事研究", icon: "🔬", era: 6, type: "diplomatic", civic: "rapidDeployment",
      effects: {militaryAcademyScience: 2}, desc: "軍事學院科學"
    },
    {
      id: "gunboatDiplomacy", name: "炮艦外交", icon: "🚢", era: 3, type: "diplomatic", civic: "colonialism",
      effects: {grievanceReductionPct: 25}, desc: "海軍威懾外交"
    },
    {
      id: "containment", name: "圍堵", icon: "🧊", era: 6, type: "diplomatic", civic: "coldWar",
      effects: {ideologyCombatBonus: 3}, desc: "對不同政體戰力+3"
    },
    {
      id: "heritageTourism", name: "遺產旅遊", icon: "🏺", era: 7, type: "diplomatic", civic: "culturalHeritage",
      effects: {tourismPct: 100}, desc: "旅遊吸引力+100%"
    },
    {
      id: "satelliteBroadcasts", name: "衛星廣播", icon: "📡", era: 7, type: "diplomatic", civic: "socialMedia",
      effects: {broadcastCulturePct: 100}, desc: "廣播中心文化翻倍"
    },
    {
      id: "revelation", name: "啟示", icon: "🔮", era: 0, type: "wildcard", civic: "mysticism",
      effects: {prophetPoints: 2}, desc: "偉大先知點數+2"
    },
    {
      id: "inspirationPolicy", name: "靈感", icon: "💡", era: 1, type: "wildcard", civic: "dramaPoetry",
      effects: {scientistPoints: 2}, desc: "偉大科學家點數+2"
    },
    {
      id: "literaryTradition", name: "文學傳統", icon: "📚", era: 1, type: "wildcard", civic: "dramaPoetry",
      effects: {writerPoints: 2}, desc: "偉大作家點數+2"
    },
    {
      id: "strategos", name: "將軍", icon: "🎖️", era: 1, type: "wildcard", civic: "militaryTraining",
      effects: {generalPoints: 2}, desc: "偉大將軍點數+2"
    },
    {
      id: "navigationPolicy", name: "導航", icon: "🧭", era: 2, type: "wildcard", civic: "navalTradition",
      effects: {admiralPoints: 2}, desc: "偉大海軍上將點數+2"
    },
    {
      id: "theatreSquarePrayers", name: "劇場祈禱", icon: "🎭", era: 1, type: "wildcard", civic: "theology",
      effects: {theaterFaith: 2}, desc: "劇院廣場信仰"
    },
    {
      id: "scripture", name: "經文", icon: "📖", era: 3, type: "wildcard", civic: "reformedChurch",
      effects: {religiousPressurePct: 100}, desc: "宗教傳播壓力翻倍"
    },
    {
      id: "religiousOrders", name: "宗教團體", icon: "⛪", era: 2, type: "wildcard", civic: "divineRight",
      effects: {religiousMoves: 1, religiousCombatBonus: 5}, desc: "宗教單位移動與戰力"
    },
    {
      id: "travelingMerchants", name: "旅行商人", icon: "🐫", era: 2, type: "wildcard", civic: "guilds",
      effects: {merchantPoints: 2}, desc: "偉大商人點數+2"
    },
    {
      id: "invention", name: "發明", icon: "💡", era: 3, type: "wildcard", civic: "humanism",
      effects: {engineerPoints: 2}, desc: "偉大工程師點數+2"
    },
    {
      id: "symphonies", name: "交響樂", icon: "🎼", era: 4, type: "wildcard", civic: "operaBallet",
      effects: {musicianPoints: 2}, desc: "偉大音樂家點數+2"
    },
    {
      id: "avantGarde", name: "前衛藝術", icon: "🖼️", era: 5, type: "wildcard", civic: "massMedia",
      effects: {artistPoints: 2}, desc: "偉大藝術家點數+2"
    },
    {
      id: "thirdAlternative", name: "第三條路", icon: "🧭", era: 5, type: "wildcard", civic: "ideology",
      effects: {strategicAccumulationPct: 100}, desc: "戰略資源累積+100%"
    },
    {
      id: "economicUnion", name: "經濟聯盟", icon: "💱", era: 5, type: "wildcard", civic: "capitalism",
      effects: {tradeRouteGold: 4}, desc: "貿易路線金幣+4"
    },
    {
      id: "globalizationPolicy", name: "全球化", icon: "🌐", era: 7, type: "wildcard", civic: "socialMedia",
      effects: {internationalTradePct: 25}, desc: "國際貿易收益提升"
    }
  ];

  civ.CIVS = [
    {
      id: "mistral", name: "霧海王國", icon: "🌫️", leader: "汐音女王", leaderIcon: "🌫️", agenda: "fogNavigator",
      agendaDesc: "欣賞擁有強大海軍與港口的文明",
      traits: [
        {
          id: "mistralTrait1", name: "霧海航路", desc: "沿海城市貿易路線金幣+2，海軍單位移動+1",
          effects: {tradeRouteGold: 2, navalMoves: 1}
        },
        {id: "mistralTrait2", name: "燈塔守望", desc: "港口相鄰加成翻倍", effects: {harborAdjacencyPct: 100}}
      ],
      uniqueUnit: "mistRaider", uniqueBuilding: "mistHarbor", colors: {primary: "#5b8fa8", secondary: "#e8f4f8"},
      cities: ["霧港", "潮汐城", "燈塔鎮", "鹽霧村", "帆影港", "珊瑚灣", "海鷗鎮", "霧嶼", "珍珠港", "浪花城", "靜海鎮", "遠帆港"],
      startBias: {terrains: ["coast"], features: ["reef"], resources: []}, desc: "以霧與潮汐為屏障的海上王國。"
    },
    {
      id: "dawnempire", name: "曦原帝國", icon: "🌅", leader: "曜衡皇帝", leaderIcon: "🌅", agenda: "firstLight",
      agendaDesc: "欣賞建造奇觀與擁有高文化的文明",
      traits: [
        {
          id: "dawnempireTrait1", name: "曦光天命", desc: "首都產出+10%，奇觀產能+15%",
          effects: {capitalYieldPct: 10, wonderProductionPct: 15}
        },
        {id: "dawnempireTrait2", name: "晨鐘禮制", desc: "紀念碑文化+1", effects: {monumentCulture: 1}}
      ],
      uniqueUnit: "dawnGuard", uniqueBuilding: "dawnObservatory",
      colors: {primary: "#d4a017", secondary: "#fff3d6"},
      cities: ["曦都", "朝陽城", "金穗鎮", "旭日港", "晨光城", "曜原", "東曦鎮", "日升城", "光華鎮", "晨鐘城", "曙光港", "金暉城"],
      startBias: {terrains: ["grassland", "plains"], features: [], resources: []}, desc: "自稱承接第一道曙光的古老帝國。"
    },
    {
      id: "ironpeak", name: "鐵峰聯邦", icon: "⛏️", leader: "鍛山議長", leaderIcon: "⛏️", agenda: "forgeMaster",
      agendaDesc: "欣賞擁有眾多礦場與工業區的文明",
      traits: [
        {
          id: "ironpeakTrait1", name: "鐵峰鍛造", desc: "礦場產能+1，工業區相鄰加成+50%",
          effects: {mineProduction: 1, industrialAdjacencyPct: 50}
        },
        {id: "ironpeakTrait2", name: "山民堅韌", desc: "丘陵地塊防禦+3", effects: {hillDefense: 3}}
      ],
      uniqueUnit: "ironLegion", uniqueBuilding: "forgeHall", colors: {primary: "#6b6f76", secondary: "#f0e6d2"},
      cities: ["鐵峰城", "熔爐鎮", "礦坑城", "鋼橋鎮", "鍛冶城", "鐵砧鎮", "煤山城", "銅鑼鎮", "鑄劍城", "礦工鎮", "鐵門關", "鋼心城"],
      startBias: {terrains: ["plains", "tundra"], features: [], resources: []}, desc: "由礦工與鐵匠城邦組成的聯邦。"
    },
    {
      id: "verdant", name: "翠林同盟", icon: "🌿", leader: "葉語長老", leaderIcon: "🌿", agenda: "forestKeeper",
      agendaDesc: "厭惡砍伐森林與雨林的文明",
      traits: [
        {
          id: "verdantTrait1", name: "古林庇護", desc: "森林地塊信仰+1，伐木場產能+1",
          effects: {forestFaith: 1, lumberMillProduction: 1}
        },
        {id: "verdantTrait2", name: "林間獵手", desc: "遠程單位在森林戰力+5", effects: {forestRangedBonus: 5}}
      ],
      uniqueUnit: "thornArcher", uniqueBuilding: "groveShrine",
      colors: {primary: "#2e7d32", secondary: "#e6f4ea"},
      cities: ["翠林城", "葉影鎮", "古樹城", "苔原鎮", "藤蔓城", "林間鎮", "青苔城", "樹冠鎮", "泉林城", "蕨葉鎮", "森語城", "綠蔭鎮"],
      startBias: {terrains: ["grassland"], features: ["forest", "rainforest"], resources: []},
      desc: "與古老森林共生的部落同盟。"
    },
    {
      id: "sandspire", name: "沙塔王朝", icon: "🏜️", leader: "沙嵐蘇丹", leaderIcon: "🏜️", agenda: "desertRose",
      agendaDesc: "欣賞在沙漠建立城市的文明",
      traits: [
        {id: "sandspireTrait1", name: "沙海商路", desc: "沙漠城市貿易路線金幣+3", effects: {desertTradeGold: 3}},
        {id: "sandspireTrait2", name: "綠洲守護", desc: "綠洲食物+2", effects: {oasisFood: 2}}
      ],
      uniqueUnit: "sandCamel", uniqueBuilding: "oasisBazaar", colors: {primary: "#c19a3d", secondary: "#fdf6e3"},
      cities: ["沙塔城", "綠洲鎮", "金沙城", "駱駝鎮", "塔影城", "香料港", "沙丘鎮", "月牙城", "鹽路鎮", "黃沙城", "泉眼鎮", "沙冠城"],
      startBias: {terrains: ["desert"], features: ["oasis"], resources: []}, desc: "在沙海中以商路與綠洲立國的王朝。"
    },
    {
      id: "frosthaven", name: "霜港公國", icon: "❄️", leader: "凜雪公爵", leaderIcon: "❄️", agenda: "northernSea",
      agendaDesc: "欣賞擁有強大海軍的文明",
      traits: [
        {
          id: "frosthavenTrait1", name: "北海航行", desc: "海軍單位在苔原海岸移動+1，漁船食物+1",
          effects: {navalMoves: 1, fishingBoatFood: 1}
        },
        {id: "frosthavenTrait2", name: "極地儲糧", desc: "糧倉住房+1", effects: {granaryHousing: 1}}
      ],
      uniqueUnit: "frostLongship", uniqueBuilding: "iceVault", colors: {primary: "#7fb3d5", secondary: "#eef7fb"},
      cities: ["霜港", "冰灣鎮", "雪松城", "北極港", "凜冬鎮", "冰橋城", "雪原鎮", "寒潮港", "霜葉鎮", "冰晶城", "極光鎮", "雪冠港"],
      startBias: {terrains: ["tundra", "snow", "coast"], features: [], resources: []}, desc: "在極光下航行的北方公國。"
    },
    {
      id: "emberclan", name: "燼火氏族", icon: "🔥", leader: "炎牙酋長", leaderIcon: "🔥", agenda: "warFlame",
      agendaDesc: "欣賞頻繁征戰的文明",
      traits: [
        {
          id: "emberclanTrait1", name: "燼火戰意", desc: "近戰單位戰力+3，擊殺回復生命", effects: {meleeCombatBonus: 3, killHeal: 10}
        },
        {id: "emberclanTrait2", name: "氏族鍛爐", desc: "軍營區產能+1", effects: {encampmentProduction: 1}}
      ],
      uniqueUnit: "emberBerserker", uniqueBuilding: "warForge",
      colors: {primary: "#b33a2b", secondary: "#fdecea"},
      cities: ["燼火城", "炎牙鎮", "灰燼城", "火山鎮", "熔岩城", "戰鼓鎮", "赤焰城", "燧石鎮", "火塘城", "焦土鎮", "炎心城", "燼冠鎮"],
      startBias: {terrains: ["plains", "desert"], features: [], resources: []}, desc: "以戰火淬鍊榮譽的氏族聯盟。"
    },
    {
      id: "tideborn", name: "潮生聯邦", icon: "🌊", leader: "浪平議長", leaderIcon: "🌊", agenda: "tideCaller",
      agendaDesc: "欣賞沿海城市眾多的文明",
      traits: [
        {id: "tidebornTrait1", name: "潮汐恩賜", desc: "海岸地塊食物+1", effects: {coastFood: 1}},
        {id: "tidebornTrait2", name: "珊瑚貿易", desc: "奢侈品貿易金幣+2", effects: {luxuryTradeGold: 2}}
      ],
      uniqueUnit: "tideSpear", uniqueBuilding: "coralMarket", colors: {primary: "#1f7a8c", secondary: "#e0f2f7"},
      cities: ["潮生城", "浪平港", "珊瑚鎮", "海藻城", "貝殼港", "潮汐鎮", "藍灣城", "漁火鎮", "海螺城", "波光鎮", "潮冠港", "靜浪城"],
      startBias: {terrains: ["coast"], features: ["reef"], resources: []}, desc: "生於潮汐、長於海浪的聯邦。"
    },
    {
      id: "stoneveil", name: "石幕王國", icon: "🗿", leader: "巖心國王", leaderIcon: "🗿", agenda: "stoneWall",
      agendaDesc: "欣賞建造城牆與防禦工事的文明",
      traits: [
        {id: "stoneveilTrait1", name: "石幕防線", desc: "城牆生命+50，城市防禦+3", effects: {wallHealth: 50, cityDefense: 3}},
        {id: "stoneveilTrait2", name: "採石傳統", desc: "採石場產能+1", effects: {quarryProduction: 1}}
      ],
      uniqueUnit: "stoneGuardian", uniqueBuilding: "quarryGuild",
      colors: {primary: "#5d5d5d", secondary: "#eeeeee"},
      cities: ["石幕城", "巖心鎮", "石橋城", "城牆鎮", "石塔城", "礦石鎮", "石門城", "巖壁鎮", "石冠城", "灰石鎮", "石心城", "幕牆鎮"],
      startBias: {terrains: ["plains"], features: [], resources: []}, desc: "以石牆與要塞聞名的山地王國。"
    },
    {
      id: "starfall", name: "星墜共和國", icon: "⭐", leader: "星野總統", leaderIcon: "⭐", agenda: "stargazer",
      agendaDesc: "欣賞科學領先的文明",
      traits: [
        {id: "starfallTrait1", name: "星圖學派", desc: "校園相鄰加成+50%", effects: {campusAdjacencyPct: 50}},
        {id: "starfallTrait2", name: "隕星鍛造", desc: "騎兵單位戰力+3", effects: {cavalryCombatBonus: 3}}
      ],
      uniqueUnit: "starKnight", uniqueBuilding: "starLibrary", colors: {primary: "#3b4a8c", secondary: "#e8ecfb"},
      cities: ["星墜城", "星野鎮", "隕星城", "天文鎮", "星圖城", "夜空鎮", "彗星城", "星橋鎮", "銀河城", "星冠鎮", "流星城", "天璇鎮"],
      startBias: {terrains: ["grassland"], features: [], resources: []}, desc: "以墜落星辰為國徽的學者共和國。"
    },
    {
      id: "riverbend", name: "河灣帝國", icon: "🏞️", leader: "江臨皇帝", leaderIcon: "🏞️", agenda: "riverLord",
      agendaDesc: "欣賞沿河建立城市的文明",
      traits: [
        {id: "riverbendTrait1", name: "河灣水利", desc: "農場食物+1，河流貿易金幣+2", effects: {farmFood: 1, riverTradeGold: 2}},
        {id: "riverbendTrait2", name: "運河網絡", desc: "國內貿易路線食物+1", effects: {domesticTradeFood: 1}}
      ],
      uniqueUnit: "riverBarge", uniqueBuilding: "canalOffice", colors: {primary: "#2e8b6e", secondary: "#e6f4ef"},
      cities: ["河灣城", "江臨鎮", "運河城", "水鄉鎮", "江口城", "河港鎮", "稻香城", "水車鎮", "江心城", "河冠鎮", "清流城", "灣口鎮"],
      startBias: {terrains: ["grassland", "plains"], features: ["floodplains"], resources: []},
      desc: "依大河而興的水利帝國。"
    },
    {
      id: "goldleaf", name: "金葉商盟", icon: "🪙", leader: "金穗會長", leaderIcon: "🪙", agenda: "goldenLedger",
      agendaDesc: "欣賞金幣收入高的文明",
      traits: [
        {id: "goldleafTrait1", name: "金葉帳本", desc: "商業中心相鄰加成翻倍", effects: {commercialAdjacencyPct: 100}},
        {id: "goldleafTrait2", name: "傭兵市場", desc: "金幣購買單位折扣25%", effects: {goldPurchaseDiscountPct: 25}}
      ],
      uniqueUnit: "goldMercenary", uniqueBuilding: "countingHouse",
      colors: {primary: "#b8860b", secondary: "#fff8e1"},
      cities: ["金葉城", "金穗鎮", "帳房城", "商會鎮", "金庫城", "銀票鎮", "金橋城", "市集鎮", "金冠城", "銅錢鎮", "金港城", "葉金鎮"],
      startBias: {terrains: ["grassland", "plains"], features: [], resources: []}, desc: "由商會與銀行家掌權的商業同盟。"
    },
    {
      id: "nightowl", name: "夜梟密盟", icon: "🦉", leader: "梟影首領", leaderIcon: "🦉", agenda: "shadowBroker",
      agendaDesc: "欣賞間諜活動頻繁的文明",
      traits: [
        {
          id: "nightowlTrait1", name: "夜梟網絡", desc: "間諜等級+1，間諜產能+50%", effects: {spyLevel: 1, spyProductionPct: 50}
        },
        {id: "nightowlTrait2", name: "暗影行者", desc: "偵察單位移動+1", effects: {reconMoves: 1}}
      ],
      uniqueUnit: "shadowBlade", uniqueBuilding: "spyDen", colors: {primary: "#2b2b3a", secondary: "#e6e6f0"},
      cities: ["夜梟城", "梟影鎮", "暗巷城", "月影鎮", "密語城", "夜市鎮", "梟巢城", "暗門鎮", "夜冠城", "影橋鎮", "夜語城", "梟心鎮"],
      startBias: {terrains: ["grassland"], features: ["forest"], resources: []}, desc: "在暗處編織情報網的密盟。"
    },
    {
      id: "sunspire", name: "日塔教廷", icon: "☀️", leader: "陽禱教宗", leaderIcon: "☀️", agenda: "sunFaith",
      agendaDesc: "欣賞信仰產出高的文明",
      traits: [
        {id: "sunspireTrait1", name: "日塔信仰", desc: "聖地相鄰加成翻倍", effects: {holySiteAdjacencyPct: 100}},
        {id: "sunspireTrait2", name: "朝聖之路", desc: "宗教傳播壓力+50%", effects: {religiousPressurePct: 50}}
      ],
      uniqueUnit: "sunPaladin", uniqueBuilding: "pilgrimHost", colors: {primary: "#e0a100", secondary: "#fff7e0"},
      cities: ["日塔城", "陽禱鎮", "朝聖城", "日光鎮", "塔尖城", "聖光鎮", "日冠城", "禱告鎮", "陽心城", "日門鎮", "聖塔城", "光輝鎮"],
      startBias: {terrains: ["plains", "desert"], features: [], resources: []}, desc: "以日塔為聖地的教廷國家。"
    },
    {
      id: "windstep", name: "風步遊牧", icon: "🐎", leader: "風疾可汗", leaderIcon: "🐎", agenda: "steppeWind",
      agendaDesc: "欣賞騎兵眾多的文明",
      traits: [
        {id: "windstepTrait1", name: "草原騎射", desc: "騎兵與騎射單位移動+1", effects: {cavalryMoves: 1}},
        {id: "windstepTrait2", name: "遊牧傳統", desc: "牧場食物+1，拓荒者移動+1", effects: {pastureFood: 1, settlerMoves: 1}}
      ],
      uniqueUnit: "windHorseArcher", uniqueBuilding: "yurtCamp",
      colors: {primary: "#8c6a2f", secondary: "#f7efe0"},
      cities: ["風步城", "風疾鎮", "草原城", "馬群鎮", "風橋城", "氈帳鎮", "風冠城", "牧歌鎮", "風心城", "疾風鎮", "草甸城", "風門鎮"],
      startBias: {terrains: ["plains", "grassland"], features: [], resources: []}, desc: "逐水草而居的草原遊牧帝國。"
    },
    {
      id: "deepforge", name: "深窟王國", icon: "⛏️", leader: "鎚心國王", leaderIcon: "⛏️", agenda: "deepDelver",
      agendaDesc: "欣賞擁有眾多戰略資源的文明",
      traits: [
        {
          id: "deepforgeTrait1", name: "深窟開採", desc: "戰略資源累積+50%，礦場金幣+1",
          effects: {strategicAccumulationPct: 50, mineGold: 1}
        },
        {id: "deepforgeTrait2", name: "地底要塞", desc: "城市在丘陵防禦+5", effects: {hillCityDefense: 5}}
      ],
      uniqueUnit: "deepMiner", uniqueBuilding: "gemExchange", colors: {primary: "#4a3b2a", secondary: "#f3ece2"},
      cities: ["深窟城", "鎚心鎮", "礦洞城", "寶石鎮", "深井城", "熔心鎮", "礦冠城", "地底鎮", "深鍛城", "晶洞鎮", "礦橋城", "深心鎮"],
      startBias: {terrains: ["tundra", "plains"], features: [], resources: []}, desc: "在地底深處鍛造財富的王國。"
    },
    {
      id: "lotus", name: "蓮華王朝", icon: "🪷", leader: "蓮心女皇", leaderIcon: "🪷", agenda: "lotusPeace",
      agendaDesc: "厭惡發動戰爭的文明",
      traits: [
        {id: "lotusTrait1", name: "蓮華禪心", desc: "劇院廣場文化+1，宜居度+1", effects: {theaterCulture: 1, amenities: 1}},
        {id: "lotusTrait2", name: "武僧傳承", desc: "近戰單位可用信仰購買", effects: {faithPurchaseMelee: 1}}
      ],
      uniqueUnit: "lotusMonk", uniqueBuilding: "lotusGarden", colors: {primary: "#c2185b", secondary: "#fce4ec"},
      cities: ["蓮華城", "蓮心鎮", "蓮池城", "荷香鎮", "蓮橋城", "水蓮鎮", "蓮冠城", "荷塘鎮", "蓮語城", "清蓮鎮", "蓮港城", "華蓮鎮"],
      startBias: {terrains: ["grassland"], features: ["marsh"], resources: []}, desc: "以蓮華為象徵的和平王朝。"
    },
    {
      id: "skyward", name: "天穹聯邦", icon: "🛩️", leader: "雲翔總理", leaderIcon: "🛩️", agenda: "skyPioneer",
      agendaDesc: "欣賞率先研發飛行科技的文明",
      traits: [
        {
          id: "skywardTrait1", name: "天穹工程", desc: "空中單位產能+50%，機場金幣+2",
          effects: {airProductionPct: 50, aerodromeGold: 2}
        },
        {id: "skywardTrait2", name: "雲端貿易", desc: "貿易路線距離+50%", effects: {tradeRouteRangePct: 50}}
      ],
      uniqueUnit: "skyGlider", uniqueBuilding: "skyDock", colors: {primary: "#4a90d9", secondary: "#eaf3fd"},
      cities: ["天穹城", "雲翔鎮", "飛翼城", "雲端鎮", "天橋城", "翔雲鎮", "天冠城", "雲港鎮", "飛塔城", "雲心鎮", "天門城", "翔翼鎮"],
      startBias: {terrains: ["grassland", "plains"], features: [], resources: []}, desc: "夢想征服天空的工程師聯邦。"
    }
  ];

  civ.CITY_STATE_TYPES = [
    {
      id: "scientific", name: "科學城邦", icon: "🔬", envoyBonus: {desc: "首都校園科學+2，其後每座校園建築科學+2"}, desc: "以學術聞名的獨立城邦。"
    },
    {id: "cultural", name: "文化城邦", icon: "🎭", envoyBonus: {desc: "首都劇院廣場文化+2"}, desc: "藝術與節慶之都。"},
    {id: "militaristic", name: "軍事城邦", icon: "⚔️", envoyBonus: {desc: "首都軍營區產能+2"}, desc: "傭兵與武器工匠的故鄉。"},
    {id: "religious", name: "宗教城邦", icon: "⛪", envoyBonus: {desc: "首都聖地信仰+2"}, desc: "聖地與朝聖中心。"},
    {id: "trade", name: "貿易城邦", icon: "💱", envoyBonus: {desc: "首都商業中心金幣+4"}, desc: "商路交會的自由港。"},
    {id: "industrial", name: "工業城邦", icon: "🏭", envoyBonus: {desc: "首都工業區產能+2"}, desc: "工坊與鑄造之城。"}
  ];

  civ.CITY_STATES = [
    {
      id: "lumina", name: "盧米納", icon: "🔬", type: "scientific", era: 0,
      suzerainBonus: {desc: "校園建築科學翻倍", effects: {campusBuildingSciencePct: 100}},
      envoyBonuses: [
        {envoys: 1, desc: "首都對應區域產出提升"},
        {envoys: 3, desc: "所有對應區域建築產出提升"},
        {envoys: 6, desc: "對應區域建築產出再提升"}
      ]
    },
    {
      id: "astrolabe", name: "星盤城", icon: "🔭", type: "scientific", era: 0,
      suzerainBonus: {desc: "天文台使校園相鄰加成翻倍", effects: {campusAdjacencyPct: 100}},
      envoyBonuses: [
        {envoys: 1, desc: "首都對應區域產出提升"},
        {envoys: 3, desc: "所有對應區域建築產出提升"},
        {envoys: 6, desc: "對應區域建築產出再提升"}
      ]
    },
    {
      id: "quill", name: "羽筆鎮", icon: "✍️", type: "scientific", era: 0,
      suzerainBonus: {desc: "圖書館文化+2", effects: {libraryCulture: 2}},
      envoyBonuses: [
        {envoys: 1, desc: "首都對應區域產出提升"},
        {envoys: 3, desc: "所有對應區域建築產出提升"},
        {envoys: 6, desc: "對應區域建築產出再提升"}
      ]
    },
    {
      id: "velvet", name: "絲絨城", icon: "🎭", type: "cultural", era: 0,
      suzerainBonus: {desc: "劇院廣場旅遊吸引力+50%", effects: {theaterTourismPct: 50}},
      envoyBonuses: [
        {envoys: 1, desc: "首都對應區域產出提升"},
        {envoys: 3, desc: "所有對應區域建築產出提升"},
        {envoys: 6, desc: "對應區域建築產出再提升"}
      ]
    },
    {
      id: "masque", name: "面具鎮", icon: "🎭", type: "cultural", era: 0,
      suzerainBonus: {desc: "奇觀文化+2", effects: {wonderCulture: 2}},
      envoyBonuses: [
        {envoys: 1, desc: "首都對應區域產出提升"},
        {envoys: 3, desc: "所有對應區域建築產出提升"},
        {envoys: 6, desc: "對應區域建築產出再提升"}
      ]
    },
    {
      id: "harp", name: "豎琴港", icon: "🎼", type: "cultural", era: 0,
      suzerainBonus: {desc: "偉大音樂家點數+2", effects: {musicianPoints: 2}},
      envoyBonuses: [
        {envoys: 1, desc: "首都對應區域產出提升"},
        {envoys: 3, desc: "所有對應區域建築產出提升"},
        {envoys: 6, desc: "對應區域建築產出再提升"}
      ]
    },
    {
      id: "ironhold", name: "鐵堡", icon: "⚔️", type: "militaristic", era: 0,
      suzerainBonus: {desc: "單位維護費-2", effects: {unitMaintenanceDiscount: 2}},
      envoyBonuses: [
        {envoys: 1, desc: "首都對應區域產出提升"},
        {envoys: 3, desc: "所有對應區域建築產出提升"},
        {envoys: 6, desc: "對應區域建築產出再提升"}
      ]
    },
    {
      id: "spearpoint", name: "矛尖鎮", icon: "🔱", type: "militaristic", era: 0,
      suzerainBonus: {desc: "近戰單位戰力+3", effects: {meleeCombatBonus: 3}},
      envoyBonuses: [
        {envoys: 1, desc: "首都對應區域產出提升"},
        {envoys: 3, desc: "所有對應區域建築產出提升"},
        {envoys: 6, desc: "對應區域建築產出再提升"}
      ]
    },
    {
      id: "warhaven", name: "戰港", icon: "🚢", type: "militaristic", era: 0,
      suzerainBonus: {desc: "海軍單位產能+50%", effects: {navalProductionPct: 50}},
      envoyBonuses: [
        {envoys: 1, desc: "首都對應區域產出提升"},
        {envoys: 3, desc: "所有對應區域建築產出提升"},
        {envoys: 6, desc: "對應區域建築產出再提升"}
      ]
    },
    {
      id: "sanctum", name: "聖所城", icon: "⛪", type: "religious", era: 0,
      suzerainBonus: {desc: "宗教單位戰力+5", effects: {religiousCombatBonus: 5}},
      envoyBonuses: [
        {envoys: 1, desc: "首都對應區域產出提升"},
        {envoys: 3, desc: "所有對應區域建築產出提升"},
        {envoys: 6, desc: "對應區域建築產出再提升"}
      ]
    },
    {
      id: "pilgrimRest", name: "朝聖驛", icon: "🕊️", type: "religious", era: 0,
      suzerainBonus: {desc: "信仰購買折扣15%", effects: {faithPurchaseDiscountPct: 15}},
      envoyBonuses: [
        {envoys: 1, desc: "首都對應區域產出提升"},
        {envoys: 3, desc: "所有對應區域建築產出提升"},
        {envoys: 6, desc: "對應區域建築產出再提升"}
      ]
    },
    {
      id: "candlekeep", name: "燭堡", icon: "🕯️", type: "religious", era: 0,
      suzerainBonus: {desc: "聖地信仰翻倍", effects: {holySiteFaithPct: 100}},
      envoyBonuses: [
        {envoys: 1, desc: "首都對應區域產出提升"},
        {envoys: 3, desc: "所有對應區域建築產出提升"},
        {envoys: 6, desc: "對應區域建築產出再提升"}
      ]
    },
    {
      id: "goldport", name: "金港", icon: "💱", type: "trade", era: 0,
      suzerainBonus: {desc: "貿易路線金幣+4", effects: {tradeRouteGold: 4}},
      envoyBonuses: [
        {envoys: 1, desc: "首都對應區域產出提升"},
        {envoys: 3, desc: "所有對應區域建築產出提升"},
        {envoys: 6, desc: "對應區域建築產出再提升"}
      ]
    },
    {
      id: "silkroad", name: "絲路鎮", icon: "🧵", type: "trade", era: 0,
      suzerainBonus: {desc: "奢侈品宜居度+1", effects: {luxuryAmenities: 1}},
      envoyBonuses: [
        {envoys: 1, desc: "首都對應區域產出提升"},
        {envoys: 3, desc: "所有對應區域建築產出提升"},
        {envoys: 6, desc: "對應區域建築產出再提升"}
      ]
    },
    {
      id: "coinmere", name: "錢湖城", icon: "🪙", type: "trade", era: 0,
      suzerainBonus: {desc: "金幣購買折扣20%", effects: {goldPurchaseDiscountPct: 20}},
      envoyBonuses: [
        {envoys: 1, desc: "首都對應區域產出提升"},
        {envoys: 3, desc: "所有對應區域建築產出提升"},
        {envoys: 6, desc: "對應區域建築產出再提升"}
      ]
    },
    {
      id: "forgefall", name: "鍛瀑城", icon: "🏭", type: "industrial", era: 0,
      suzerainBonus: {desc: "工業區相鄰加成翻倍", effects: {industrialAdjacencyPct: 100}},
      envoyBonuses: [
        {envoys: 1, desc: "首都對應區域產出提升"},
        {envoys: 3, desc: "所有對應區域建築產出提升"},
        {envoys: 6, desc: "對應區域建築產出再提升"}
      ]
    },
    {
      id: "gearhaven", name: "齒輪港", icon: "⚙️", type: "industrial", era: 0,
      suzerainBonus: {desc: "建造者次數+1", effects: {builderCharges: 1}},
      envoyBonuses: [
        {envoys: 1, desc: "首都對應區域產出提升"},
        {envoys: 3, desc: "所有對應區域建築產出提升"},
        {envoys: 6, desc: "對應區域建築產出再提升"}
      ]
    },
    {
      id: "smelt", name: "熔煉鎮", icon: "🔥", type: "industrial", era: 0,
      suzerainBonus: {desc: "礦場產能+1", effects: {mineProduction: 1}},
      envoyBonuses: [
        {envoys: 1, desc: "首都對應區域產出提升"},
        {envoys: 3, desc: "所有對應區域建築產出提升"},
        {envoys: 6, desc: "對應區域建築產出再提升"}
      ]
    }
  ];

  civ.RELIGION_NAMES = [
    {id: "dawnFaith", name: "曦光教", icon: "🌅", color: "#e0a100", desc: "曦光教，由偉大先知創立的宗教。"},
    {id: "tideFaith", name: "潮汐教", icon: "🌊", color: "#1f7a8c", desc: "潮汐教，由偉大先知創立的宗教。"},
    {id: "stoneFaith", name: "石心教", icon: "🗿", color: "#5d5d5d", desc: "石心教，由偉大先知創立的宗教。"},
    {id: "windFaith", name: "風語教", icon: "🌬️", color: "#8c6a2f", desc: "風語教，由偉大先知創立的宗教。"},
    {id: "flameFaith", name: "聖火教", icon: "🔥", color: "#b33a2b", desc: "聖火教，由偉大先知創立的宗教。"},
    {id: "lotusFaith", name: "蓮華教", icon: "🪷", color: "#c2185b", desc: "蓮華教，由偉大先知創立的宗教。"},
    {id: "starFaith", name: "星辰教", icon: "⭐", color: "#3b4a8c", desc: "星辰教，由偉大先知創立的宗教。"},
    {id: "forestFaith", name: "古林教", icon: "🌳", color: "#2e7d32", desc: "古林教，由偉大先知創立的宗教。"},
    {id: "moonFaith", name: "月影教", icon: "🌙", color: "#4a4a6a", desc: "月影教，由偉大先知創立的宗教。"},
    {id: "riverFaith", name: "河神教", icon: "🏞️", color: "#2e8b6e", desc: "河神教，由偉大先知創立的宗教。"},
    {id: "skyFaith", name: "天穹教", icon: "☁️", color: "#4a90d9", desc: "天穹教，由偉大先知創立的宗教。"},
    {id: "emberFaith", name: "燼火教", icon: "🕯️", color: "#8c4a2f", desc: "燼火教，由偉大先知創立的宗教。"}
  ];

  civ.PANTHEONS = [
    {id: "godOfSea", name: "海神", icon: "🌊", effects: {fishingBoatProduction: 1}, desc: "漁船產能+1"},
    {
      id: "godOfCraftsmen", name: "工匠之神", icon: "🔨", effects: {strategicImprovementProduction: 1},
      desc: "戰略資源改良產能+1"
    },
    {id: "godOfOpenSky", name: "天空之神", icon: "☁️", effects: {pastureCulture: 1}, desc: "牧場文化+1"},
    {id: "godOfWar", name: "戰神", icon: "⚔️", effects: {barbarianCampFaith: 50}, desc: "清除野蠻人營地獲得信仰"},
    {id: "goddessOfHarvest", name: "豐收女神", icon: "🌾", effects: {improvementFaith: 25}, desc: "改良資源獲得信仰"},
    {
      id: "goddessOfHunt", name: "狩獵女神", icon: "🏹", effects: {campFood: 1, campProduction: 1}, desc: "營地食物與產能+1"
    },
    {id: "riverGoddess", name: "河神", icon: "🏞️", effects: {riverHolySiteAmenities: 1}, desc: "河畔聖地宜居度與住房"},
    {id: "sacredPath", name: "聖徑", icon: "🌴", effects: {rainforestCulture: 1}, desc: "雨林地塊文化+1"},
    {id: "stoneCircles", name: "石圈", icon: "🗿", effects: {quarryFaith: 2}, desc: "採石場信仰+2"},
    {id: "desertFolklore", name: "沙漠民俗", icon: "🏜️", effects: {desertHolySiteAdjacency: 1}, desc: "沙漠聖地相鄰加成"},
    {id: "danceOfAurora", name: "極光之舞", icon: "🌌", effects: {tundraHolySiteAdjacency: 1}, desc: "苔原聖地相鄰加成"},
    {id: "earthGoddess", name: "大地女神", icon: "🌍", effects: {appealFaith: 1}, desc: "魅力地塊信仰+1"},
    {id: "fertilityRites", name: "生育儀式", icon: "👶", effects: {growthPct: 10}, desc: "城市人口成長+10%"},
    {id: "initiationRites", name: "入門儀式", icon: "🔥", effects: {barbarianCampFaith: 50}, desc: "清除營地獲得信仰"},
    {id: "ladyOfReeds", name: "蘆葦女士", icon: "🪷", effects: {marshProduction: 1}, desc: "沼澤與氾濫平原產能+1"},
    {id: "monumentToGods", name: "諸神紀念碑", icon: "🗿", effects: {wonderProductionPct: 15}, desc: "奇觀產能+15%"}
  ];

  civ.BELIEFS = [
    {
      id: "tithe", name: "什一稅", icon: "💰", category: "follower", effects: {followerGoldPer4: 1}, desc: "每4名信徒金幣+1"
    },
    {
      id: "workEthic", name: "工作倫理", icon: "🔨", category: "follower", effects: {holySiteAdjacencyProduction: 1},
      desc: "聖地相鄰加成轉為產能"
    },
    {
      id: "choralMusic", name: "合唱音樂", icon: "🎼", category: "follower", effects: {templeCulture: 2},
      desc: "神廟文化+2"
    },
    {
      id: "feedTheWorld", name: "餵養世界", icon: "🌾", category: "follower", effects: {shrineFood: 2, templeFood: 2},
      desc: "神龕與神廟食物"
    },
    {
      id: "reliquaries", name: "聖物匣", icon: "🏺", category: "follower", effects: {relicTourismPct: 100},
      desc: "聖物旅遊與信仰翻倍"
    },
    {
      id: "zenMeditation", name: "禪修", icon: "🧘", category: "follower", effects: {holySiteAmenities: 1},
      desc: "聖地宜居度+1"
    },
    {
      id: "jesuitEducation", name: "耶穌會教育", icon: "🎓", category: "follower", effects: {faithPurchaseCampus: 1},
      desc: "可用信仰購買校園建築"
    },
    {
      id: "warriorMonks", name: "武僧", icon: "🥷", category: "follower", effects: {faithPurchaseMonk: 1},
      desc: "可用信仰購買武僧單位"
    },
    {
      id: "divineInspiration", name: "神聖啟示", icon: "💡", category: "follower", effects: {wonderProductionPct: 15},
      desc: "奇觀產能+15%"
    },
    {
      id: "gurdwara", name: "謁師所", icon: "🛐", category: "follower", effects: {worshipFood: 2}, desc: "禮拜堂食物+2"
    },
    {
      id: "churchProperty", name: "教會財產", icon: "⛪", category: "founder", effects: {founderGoldPerCity: 2},
      desc: "每座信教城市金幣+2"
    },
    {
      id: "layMinistry", name: "平信徒事工", icon: "🕊️", category: "founder", effects: {founderCulturePerCity: 1},
      desc: "每座信教城市文化+1"
    },
    {
      id: "papalPrimacy", name: "教宗首席", icon: "👑", category: "founder", effects: {cityStateEnvoy: 1},
      desc: "城邦信教獲得使者"
    },
    {
      id: "pilgrimage", name: "朝聖", icon: "🧭", category: "founder", effects: {foreignCityFaith: 2},
      desc: "外國信教城市信仰+2"
    },
    {
      id: "stewardship", name: "管家職分", icon: "🏛️", category: "founder",
      effects: {districtGold: 1, districtProduction: 1}, desc: "商業與工業區金幣產能"
    },
    {
      id: "crossCulturalDialogue", name: "跨文化對話", icon: "🌐", category: "founder",
      effects: {founderSciencePerCity: 1}, desc: "每座信教城市科學+1"
    },
    {
      id: "religiousColonization", name: "宗教殖民", icon: "🧭", category: "founder", effects: {newCityReligion: 1},
      desc: "新城市自動信教"
    },
    {
      id: "defenderOfFaith", name: "信仰捍衛者", icon: "🛡️", category: "founder", effects: {faithTerritoryCombat: 5},
      desc: "信教城市領土戰力+5"
    },
    {
      id: "crusade", name: "十字軍", icon: "⚔️", category: "founder", effects: {crusadeCombat: 10},
      desc: "對異教城市戰力+10"
    },
    {
      id: "theocraticLegacy", name: "神權遺產", icon: "📜", category: "founder", effects: {holySiteFaithPct: 100},
      desc: "聖地信仰翻倍"
    },
    {
      id: "cathedral", name: "大教堂", icon: "⛪", category: "worship", effects: {worshipCulture: 3},
      desc: "禮拜堂文化與藝術槽"
    },
    {
      id: "mosque", name: "清真寺", icon: "🕌", category: "worship", effects: {missionaryCharges: 1},
      desc: "傳教士與使徒次數+1"
    },
    {
      id: "pagoda", name: "寶塔", icon: "🏯", category: "worship", effects: {worshipHousing: 1, worshipAmenities: 1},
      desc: "禮拜堂住房與宜居度"
    },
    {
      id: "synagogue", name: "會堂", icon: "🕍", category: "worship", effects: {worshipFaith: 5}, desc: "禮拜堂信仰+5"
    },
    {
      id: "meetingHouse", name: "集會所", icon: "🏠", category: "worship", effects: {worshipProduction: 2},
      desc: "禮拜堂產能+2"
    },
    {
      id: "stupa", name: "佛塔", icon: "🪷", category: "worship", effects: {worshipAmenities: 1}, desc: "禮拜堂宜居度+1"
    },
    {id: "wat", name: "寺院", icon: "🛕", category: "worship", effects: {worshipScience: 2}, desc: "禮拜堂科學+2"},
    {
      id: "darEMehr", name: "拜火神殿", icon: "🔥", category: "worship", effects: {worshipGold: 3}, desc: "禮拜堂金幣+3"
    },
    {id: "mandir", name: "曼迪爾神廟", icon: "🛕", category: "worship", effects: {worshipFood: 3}, desc: "禮拜堂食物+3"},
    {
      id: "gurdwaraWorship", name: "謁師所禮拜", icon: "🛐", category: "worship",
      effects: {worshipFood: 2, worshipHousing: 1}, desc: "禮拜堂食物與住房"
    },
    {
      id: "missionaryZeal", name: "傳教熱忱", icon: "🔥", category: "enhancer", effects: {missionaryIgnoreTerrain: 1},
      desc: "傳教士無視地形消耗"
    },
    {
      id: "monasticIsolation", name: "修道隔離", icon: "🧘", category: "enhancer", effects: {noPressureLoss: 1},
      desc: "宗教戰敗不損失壓力"
    },
    {
      id: "holyOrder", name: "聖職團體", icon: "⛪", category: "enhancer", effects: {religiousDiscountPct: 30},
      desc: "宗教單位金幣與信仰折扣"
    },
    {
      id: "itinerantPreachers", name: "巡迴傳教士", icon: "🧭", category: "enhancer", effects: {pressureRangePct: 30},
      desc: "宗教壓力距離+30%"
    },
    {
      id: "religiousUnity", name: "宗教統一", icon: "🕊️", category: "enhancer", effects: {tradeRouteReligion: 1},
      desc: "貿易路線傳播宗教"
    },
    {
      id: "burialGrounds", name: "墓地", icon: "🪦", category: "enhancer", effects: {religiousDeathFaith: 50},
      desc: "宗教單位陣亡產生信仰"
    },
    {
      id: "holyScripture", name: "聖經", icon: "📖", category: "enhancer", effects: {religiousPressurePct: 50},
      desc: "宗教壓力+50%"
    },
    {
      id: "evangelistNetwork", name: "佈道網絡", icon: "🌐", category: "enhancer", effects: {apostleCharges: 1},
      desc: "使徒次數+1"
    },
    {
      id: "sacredMusic", name: "聖樂", icon: "🎼", category: "enhancer", effects: {worshipTourism: 4},
      desc: "禮拜堂旅遊吸引力"
    },
    {
      id: "pilgrimRoads", name: "朝聖之路", icon: "🛤️", category: "enhancer", effects: {faithTradeGold: 2},
      desc: "信教城市貿易金幣+2"
    }
  ];

  civ.GREAT_PEOPLE_TYPES = [
    {id: "scientist", name: "偉大科學家", icon: "🔬", district: "campus", desc: "推動科技突破的學者。"},
    {id: "general", name: "偉大將軍", icon: "🎖️", district: "encampment", desc: "統率陸軍的名將。"},
    {id: "admiral", name: "偉大海軍上將", icon: "⚓", district: "harbor", desc: "指揮艦隊的提督。"},
    {id: "merchant", name: "偉大商人", icon: "💱", district: "commercialHub", desc: "開創商路的巨賈。"},
    {id: "engineer", name: "偉大工程師", icon: "🏗️", district: "industrialZone", desc: "建造奇觀與工程的匠人。"},
    {id: "prophet", name: "偉大先知", icon: "🕊️", district: "holySite", desc: "創立宗教的先知。"},
    {id: "artist", name: "偉大藝術家", icon: "🎨", district: "theaterSquare", desc: "創作傳世藝術作品。"},
    {id: "musician", name: "偉大音樂家", icon: "🎼", district: "theaterSquare", desc: "譜寫不朽樂章。"},
    {id: "writer", name: "偉大作家", icon: "✍️", district: "theaterSquare", desc: "寫下流傳後世的著作。"}
  ];

  civ.GREAT_PEOPLE = [
    {
      id: "hypatia", name: "希帕蒂亞", icon: "🔬", type: "scientist", era: 1, pointsCost: 120, charges: 1,
      effect: {desc: "圖書館科學+1，免費圖書館", values: {libraryScience: 1}}, desc: "希帕蒂亞：圖書館科學+1，免費圖書館。"
    },
    {
      id: "newton", name: "艾薩克·牛頓", icon: "🔬", type: "scientist", era: 3, pointsCost: 240, charges: 1,
      effect: {desc: "大學科學+2", values: {universityScience: 2}}, desc: "艾薩克·牛頓：大學科學+2。"
    },
    {
      id: "darwin", name: "查爾斯·達爾文", icon: "🔬", type: "scientist", era: 4, pointsCost: 300, charges: 1,
      effect: {desc: "發現自然奇觀獲得科學", values: {naturalWonderScience: 500}}, desc: "查爾斯·達爾文：發現自然奇觀獲得科學。"
    },
    {
      id: "einstein", name: "阿爾伯特·愛因斯坦", icon: "🔬", type: "scientist", era: 5, pointsCost: 360, charges: 1,
      effect: {desc: "大學科學+4", values: {universityScience: 4}}, desc: "阿爾伯特·愛因斯坦：大學科學+4。"
    },
    {
      id: "turing", name: "艾倫·圖靈", icon: "🔬", type: "scientist", era: 6, pointsCost: 420, charges: 1,
      effect: {desc: "免費尤里卡（資訊時代科技）", values: {freeEureka: 1}}, desc: "艾倫·圖靈：免費尤里卡（資訊時代科技）。"
    },
    {
      id: "curie", name: "瑪麗·居禮", icon: "🔬", type: "scientist", era: 5, pointsCost: 360, charges: 1,
      effect: {desc: "研究實驗室科學+3", values: {labScience: 3}}, desc: "瑪麗·居禮：研究實驗室科學+3。"
    },
    {
      id: "zhangHeng", name: "張衡", icon: "🔬", type: "scientist", era: 1, pointsCost: 120, charges: 1,
      effect: {desc: "校園相鄰加成翻倍", values: {campusAdjacencyPct: 100}}, desc: "張衡：校園相鄰加成翻倍。"
    },
    {
      id: "sunTzu", name: "孫子", icon: "🎖️", type: "general", era: 1, pointsCost: 120, charges: 1,
      effect: {desc: "免費兵法著作，陸軍戰力光環", values: {landCombatAura: 5}}, desc: "孫子：免費兵法著作，陸軍戰力光環。"
    },
    {
      id: "caesar", name: "尤利烏斯·凱撒", icon: "🎖️", type: "general", era: 1, pointsCost: 120, charges: 1,
      effect: {desc: "獲得金幣，陸軍光環", values: {gold: 200, landCombatAura: 5}}, desc: "尤利烏斯·凱撒：獲得金幣，陸軍光環。"
    },
    {
      id: "genghis", name: "成吉思汗", icon: "🎖️", type: "general", era: 2, pointsCost: 180, charges: 1,
      effect: {desc: "騎兵戰力光環", values: {cavalryCombatAura: 5}}, desc: "成吉思汗：騎兵戰力光環。"
    },
    {
      id: "napoleon", name: "拿破崙", icon: "🎖️", type: "general", era: 4, pointsCost: 300, charges: 1,
      effect: {desc: "陸軍光環，免費軍團", values: {landCombatAura: 5}}, desc: "拿破崙：陸軍光環，免費軍團。"
    },
    {
      id: "patton", name: "喬治·巴頓", icon: "🎖️", type: "general", era: 5, pointsCost: 360, charges: 1,
      effect: {desc: "裝甲單位光環", values: {armorCombatAura: 5}}, desc: "喬治·巴頓：裝甲單位光環。"
    },
    {
      id: "zhugeLiang", name: "諸葛亮", icon: "🎖️", type: "general", era: 1, pointsCost: 120, charges: 1,
      effect: {desc: "弩手戰力光環", values: {rangedCombatAura: 5}}, desc: "諸葛亮：弩手戰力光環。"
    },
    {
      id: "joan", name: "聖女貞德", icon: "🎖️", type: "general", era: 2, pointsCost: 180, charges: 1,
      effect: {desc: "宗教與陸軍光環", values: {landCombatAura: 5, religiousCombatAura: 5}}, desc: "聖女貞德：宗教與陸軍光環。"
    },
    {
      id: "zhengHe", name: "鄭和", icon: "⚓", type: "admiral", era: 3, pointsCost: 240, charges: 1,
      effect: {desc: "海軍光環，貿易路線", values: {navalCombatAura: 5}}, desc: "鄭和：海軍光環，貿易路線。"
    },
    {
      id: "nelson", name: "霍雷肖·納爾遜", icon: "⚓", type: "admiral", era: 4, pointsCost: 300, charges: 1,
      effect: {desc: "海軍光環", values: {navalCombatAura: 5}}, desc: "霍雷肖·納爾遜：海軍光環。"
    },
    {
      id: "yiSunSin", name: "李舜臣", icon: "⚓", type: "admiral", era: 3, pointsCost: 240, charges: 1,
      effect: {desc: "海軍光環，免費鐵甲艦", values: {navalCombatAura: 5}}, desc: "李舜臣：海軍光環，免費鐵甲艦。"
    },
    {
      id: "themistocles", name: "地米斯托克利", icon: "⚓", type: "admiral", era: 1, pointsCost: 120, charges: 1,
      effect: {desc: "免費四列槳戰船，海軍光環", values: {navalCombatAura: 5}}, desc: "地米斯托克利：免費四列槳戰船，海軍光環。"
    },
    {
      id: "drake", name: "法蘭西斯·德雷克", icon: "⚓", type: "admiral", era: 3, pointsCost: 240, charges: 1,
      effect: {desc: "掠奪收益，海軍光環", values: {navalCombatAura: 5, pillageYieldPct: 50}}, desc: "法蘭西斯·德雷克：掠奪收益，海軍光環。"
    },
    {
      id: "nimitz", name: "切斯特·尼米茲", icon: "⚓", type: "admiral", era: 5, pointsCost: 360, charges: 1,
      effect: {desc: "海軍光環，航母產能", values: {navalCombatAura: 5}}, desc: "切斯特·尼米茲：海軍光環，航母產能。"
    },
    {
      id: "graceHopper", name: "葛麗絲·霍普", icon: "⚓", type: "admiral", era: 6, pointsCost: 420, charges: 1,
      effect: {desc: "海軍光環，科學", values: {navalCombatAura: 5, science: 200}}, desc: "葛麗絲·霍普：海軍光環，科學。"
    },
    {
      id: "marcoPolo", name: "馬可·波羅", icon: "💱", type: "merchant", era: 2, pointsCost: 180, charges: 1,
      effect: {desc: "商人+1，貿易路線", values: {tradeRoutes: 1}}, desc: "馬可·波羅：商人+1，貿易路線。"
    },
    {
      id: "adamSmith", name: "亞當·斯密", icon: "💱", type: "merchant", era: 4, pointsCost: 300, charges: 1,
      effect: {desc: "經濟政策槽+1", values: {economicSlots: 1}}, desc: "亞當·斯密：經濟政策槽+1。"
    },
    {
      id: "rockefeller", name: "約翰·洛克斐勒", icon: "💱", type: "merchant", era: 5, pointsCost: 360, charges: 1,
      effect: {desc: "金幣與石油收益", values: {gold: 1000}}, desc: "約翰·洛克斐勒：金幣與石油收益。"
    },
    {
      id: "fanLi", name: "范蠡", icon: "💱", type: "merchant", era: 1, pointsCost: 120, charges: 1,
      effect: {desc: "金幣，商業中心相鄰加成", values: {gold: 300, commercialAdjacencyPct: 50}}, desc: "范蠡：金幣，商業中心相鄰加成。"
    },
    {
      id: "irene", name: "伊琳娜", icon: "💱", type: "merchant", era: 2, pointsCost: 180, charges: 1,
      effect: {desc: "奢侈品宜居度", values: {luxuryAmenities: 1}}, desc: "伊琳娜：奢侈品宜居度。"
    },
    {
      id: "jamsetji", name: "賈姆謝特吉", icon: "💱", type: "merchant", era: 4, pointsCost: 300, charges: 1,
      effect: {desc: "工業區產能", values: {industrialProduction: 2}}, desc: "賈姆謝特吉：工業區產能。"
    },
    {
      id: "hettyGreen", name: "海蒂·格林", icon: "💱", type: "merchant", era: 4, pointsCost: 300, charges: 1,
      effect: {desc: "金幣購買折扣", values: {goldPurchaseDiscountPct: 10}}, desc: "海蒂·格林：金幣購買折扣。"
    },
    {
      id: "imhotep", name: "印和闐", icon: "🏗️", type: "engineer", era: 0, pointsCost: 60, charges: 1,
      effect: {desc: "奇觀產能+175", values: {wonderProduction: 175}}, desc: "印和闐：奇觀產能+175。"
    },
    {
      id: "brunel", name: "伊桑巴德·布魯內爾", icon: "🏗️", type: "engineer", era: 4, pointsCost: 300, charges: 1,
      effect: {desc: "工業區產能，免費工廠", values: {industrialProduction: 2}}, desc: "伊桑巴德·布魯內爾：工業區產能，免費工廠。"
    },
    {
      id: "eiffel", name: "古斯塔夫·艾菲爾", icon: "🏗️", type: "engineer", era: 4, pointsCost: 300, charges: 1,
      effect: {desc: "奇觀產能+240", values: {wonderProduction: 240}}, desc: "古斯塔夫·艾菲爾：奇觀產能+240。"
    },
    {
      id: "liBing", name: "李冰", icon: "🏗️", type: "engineer", era: 1, pointsCost: 120, charges: 1,
      effect: {desc: "水渠與農場食物", values: {aqueductHousing: 1, farmFood: 1}}, desc: "李冰：水渠與農場食物。"
    },
    {
      id: "shahJahan", name: "沙賈汗", icon: "🏗️", type: "engineer", era: 3, pointsCost: 240, charges: 1,
      effect: {desc: "奇觀產能+200", values: {wonderProduction: 200}}, desc: "沙賈汗：奇觀產能+200。"
    },
    {
      id: "tesla", name: "尼古拉·特斯拉", icon: "🏗️", type: "engineer", era: 5, pointsCost: 360, charges: 1,
      effect: {desc: "發電廠產能翻倍", values: {powerPlantProductionPct: 100}}, desc: "尼古拉·特斯拉：發電廠產能翻倍。"
    },
    {
      id: "adaLovelace", name: "愛達·勒芙蕾絲", icon: "🏗️", type: "engineer", era: 4, pointsCost: 300, charges: 1,
      effect: {desc: "校園科學，免費尤里卡", values: {campusScience: 2, freeEureka: 1}}, desc: "愛達·勒芙蕾絲：校園科學，免費尤里卡。"
    },
    {
      id: "confucius", name: "孔子", icon: "🕊️", type: "prophet", era: 0, pointsCost: 60, charges: 1,
      effect: {desc: "創立宗教", values: {foundReligion: 1}}, desc: "孔子：創立宗教。"
    },
    {
      id: "buddha", name: "釋迦牟尼", icon: "🕊️", type: "prophet", era: 0, pointsCost: 60, charges: 1,
      effect: {desc: "創立宗教", values: {foundReligion: 1}}, desc: "釋迦牟尼：創立宗教。"
    },
    {
      id: "moses", name: "摩西", icon: "🕊️", type: "prophet", era: 0, pointsCost: 60, charges: 1,
      effect: {desc: "創立宗教", values: {foundReligion: 1}}, desc: "摩西：創立宗教。"
    },
    {
      id: "laozi", name: "老子", icon: "🕊️", type: "prophet", era: 0, pointsCost: 60, charges: 1,
      effect: {desc: "創立宗教", values: {foundReligion: 1}}, desc: "老子：創立宗教。"
    },
    {
      id: "zoroaster", name: "瑣羅亞斯德", icon: "🕊️", type: "prophet", era: 0, pointsCost: 60, charges: 1,
      effect: {desc: "創立宗教", values: {foundReligion: 1}}, desc: "瑣羅亞斯德：創立宗教。"
    },
    {
      id: "guruNanak", name: "古魯那納克", icon: "🕊️", type: "prophet", era: 3, pointsCost: 240, charges: 1,
      effect: {desc: "創立宗教", values: {foundReligion: 1}}, desc: "古魯那納克：創立宗教。"
    },
    {
      id: "bodhidharma", name: "達摩", icon: "🕊️", type: "prophet", era: 1, pointsCost: 120, charges: 1,
      effect: {desc: "創立宗教", values: {foundReligion: 1}}, desc: "達摩：創立宗教。"
    },
    {
      id: "michelangelo", name: "米開朗基羅", icon: "🎨", type: "artist", era: 3, pointsCost: 240, charges: 3,
      effect: {desc: "創作藝術作品", values: {artworks: 3}}, desc: "米開朗基羅：創作藝術作品。"
    },
    {
      id: "rembrandt", name: "林布蘭", icon: "🎨", type: "artist", era: 3, pointsCost: 240, charges: 3,
      effect: {desc: "創作藝術作品", values: {artworks: 3}}, desc: "林布蘭：創作藝術作品。"
    },
    {
      id: "hokusai", name: "葛飾北齋", icon: "🎨", type: "artist", era: 4, pointsCost: 300, charges: 3,
      effect: {desc: "創作藝術作品", values: {artworks: 3}}, desc: "葛飾北齋：創作藝術作品。"
    },
    {
      id: "monet", name: "克勞德·莫內", icon: "🎨", type: "artist", era: 4, pointsCost: 300, charges: 3,
      effect: {desc: "創作藝術作品", values: {artworks: 3}}, desc: "克勞德·莫內：創作藝術作品。"
    },
    {
      id: "frida", name: "芙烈達·卡蘿", icon: "🎨", type: "artist", era: 5, pointsCost: 360, charges: 3,
      effect: {desc: "創作藝術作品", values: {artworks: 3}}, desc: "芙烈達·卡蘿：創作藝術作品。"
    },
    {
      id: "wangXizhi", name: "王羲之", icon: "🎨", type: "artist", era: 1, pointsCost: 120, charges: 3,
      effect: {desc: "創作藝術作品", values: {artworks: 3}}, desc: "王羲之：創作藝術作品。"
    },
    {
      id: "picasso", name: "巴勃羅·畢卡索", icon: "🎨", type: "artist", era: 5, pointsCost: 360, charges: 3,
      effect: {desc: "創作藝術作品", values: {artworks: 3}}, desc: "巴勃羅·畢卡索：創作藝術作品。"
    },
    {
      id: "bach", name: "約翰·巴哈", icon: "🎼", type: "musician", era: 3, pointsCost: 240, charges: 2,
      effect: {desc: "創作音樂作品", values: {musicWorks: 2}}, desc: "約翰·巴哈：創作音樂作品。"
    },
    {
      id: "beethoven", name: "路德維希·貝多芬", icon: "🎼", type: "musician", era: 4, pointsCost: 300, charges: 2,
      effect: {desc: "創作音樂作品", values: {musicWorks: 2}}, desc: "路德維希·貝多芬：創作音樂作品。"
    },
    {
      id: "mozart", name: "沃夫岡·莫札特", icon: "🎼", type: "musician", era: 3, pointsCost: 240, charges: 2,
      effect: {desc: "創作音樂作品", values: {musicWorks: 2}}, desc: "沃夫岡·莫札特：創作音樂作品。"
    },
    {
      id: "chopin", name: "弗雷德里克·蕭邦", icon: "🎼", type: "musician", era: 4, pointsCost: 300, charges: 2,
      effect: {desc: "創作音樂作品", values: {musicWorks: 2}}, desc: "弗雷德里克·蕭邦：創作音樂作品。"
    },
    {
      id: "louisArmstrong", name: "路易斯·阿姆斯壯", icon: "🎼", type: "musician", era: 5, pointsCost: 360, charges: 2,
      effect: {desc: "創作音樂作品", values: {musicWorks: 2}}, desc: "路易斯·阿姆斯壯：創作音樂作品。"
    },
    {
      id: "caiWenji", name: "蔡文姬", icon: "🎼", type: "musician", era: 1, pointsCost: 120, charges: 2,
      effect: {desc: "創作音樂作品", values: {musicWorks: 2}}, desc: "蔡文姬：創作音樂作品。"
    },
    {
      id: "yokoOno", name: "小野洋子", icon: "🎼", type: "musician", era: 6, pointsCost: 420, charges: 2,
      effect: {desc: "創作音樂作品", values: {musicWorks: 2}}, desc: "小野洋子：創作音樂作品。"
    },
    {
      id: "homer", name: "荷馬", icon: "✍️", type: "writer", era: 0, pointsCost: 60, charges: 2,
      effect: {desc: "創作著作", values: {writings: 2}}, desc: "荷馬：創作著作。"
    },
    {
      id: "shakespeare", name: "威廉·莎士比亞", icon: "✍️", type: "writer", era: 3, pointsCost: 240, charges: 2,
      effect: {desc: "創作著作", values: {writings: 2}}, desc: "威廉·莎士比亞：創作著作。"
    },
    {
      id: "liBai", name: "李白", icon: "✍️", type: "writer", era: 2, pointsCost: 180, charges: 2,
      effect: {desc: "創作著作", values: {writings: 2}}, desc: "李白：創作著作。"
    },
    {
      id: "cervantes", name: "米格爾·塞萬提斯", icon: "✍️", type: "writer", era: 3, pointsCost: 240, charges: 2,
      effect: {desc: "創作著作", values: {writings: 2}}, desc: "米格爾·塞萬提斯：創作著作。"
    },
    {
      id: "tolstoy", name: "列夫·托爾斯泰", icon: "✍️", type: "writer", era: 4, pointsCost: 300, charges: 2,
      effect: {desc: "創作著作", values: {writings: 2}}, desc: "列夫·托爾斯泰：創作著作。"
    },
    {
      id: "murasaki", name: "紫式部", icon: "✍️", type: "writer", era: 2, pointsCost: 180, charges: 2,
      effect: {desc: "創作著作", values: {writings: 2}}, desc: "紫式部：創作著作。"
    },
    {
      id: "markTwain", name: "馬克·吐溫", icon: "✍️", type: "writer", era: 4, pointsCost: 300, charges: 2,
      effect: {desc: "創作著作", values: {writings: 2}}, desc: "馬克·吐溫：創作著作。"
    }
  ];

  civ.PROMOTIONS = {
    melee: [
      {
        id: "battlecry", name: "戰吼", icon: "📣", class: "melee", tier: 0, prereqs: [], effects: {combatBonus: 7},
        desc: "戰力+7"
      },
      {
        id: "tortoise", name: "龜甲陣", icon: "🛡️", class: "melee", tier: 0, prereqs: [], effects: {rangedDefense: 10},
        desc: "對遠程防禦+10"
      },
      {
        id: "commando", name: "突擊隊", icon: "🥷", class: "melee", tier: 1, prereqs: ["battlecry"],
        effects: {moves: 1}, desc: "移動+1，攀爬懸崖"
      },
      {
        id: "amphibious", name: "兩棲作戰", icon: "🌊", class: "melee", tier: 1, prereqs: ["tortoise"],
        effects: {amphibious: 1}, desc: "渡河與登陸無懲罰"
      },
      {
        id: "zealot", name: "狂熱者", icon: "🔥", class: "melee", tier: 2, prereqs: ["commando"],
        effects: {religiousTerritoryCombat: 10}, desc: "宗教領土戰力+10"
      },
      {
        id: "urbanWarfare", name: "城市戰", icon: "🏙️", class: "melee", tier: 2, prereqs: ["amphibious"],
        effects: {districtCombat: 10}, desc: "城市區域戰力+10"
      },
      {
        id: "eliteGuard", name: "精銳衛隊", icon: "👑", class: "melee", tier: 2, prereqs: ["zealot", "urbanWarfare"],
        effects: {combatBonus: 10, healPerTurn: 10}, desc: "戰力+10，每回合回復"
      }
    ],
    ranged: [
      {
        id: "volley", name: "齊射", icon: "🏹", class: "ranged", tier: 0, prereqs: [], effects: {combatVsLand: 5},
        desc: "對陸軍戰力+5"
      },
      {
        id: "garrison", name: "駐防", icon: "🏰", class: "ranged", tier: 0, prereqs: [],
        effects: {districtDefense: 10}, desc: "城市區域防禦+10"
      },
      {
        id: "arrowStorm", name: "箭雨", icon: "🌧️", class: "ranged", tier: 1, prereqs: ["volley"],
        effects: {combatBonus: 7}, desc: "對陸海軍戰力+7"
      },
      {
        id: "incendiaries", name: "燃燒彈", icon: "🔥", class: "ranged", tier: 1, prereqs: ["garrison"],
        effects: {districtCombat: 7}, desc: "對城市區域戰力+7"
      },
      {
        id: "suppression", name: "壓制射擊", icon: "🎯", class: "ranged", tier: 2, prereqs: ["arrowStorm"],
        effects: {districtCombat: 7}, desc: "對敵方區域戰力+7"
      },
      {
        id: "emplacement", name: "工事", icon: "🛡️", class: "ranged", tier: 2, prereqs: ["incendiaries"],
        effects: {defenseBonus: 10}, desc: "防禦+10"
      },
      {
        id: "expertMarksman", name: "神射手", icon: "🎯", class: "ranged", tier: 2,
        prereqs: ["suppression", "emplacement"], effects: {range: 1, combatBonus: 10}, desc: "射程+1，戰力+10"
      }
    ],
    cavalry: [
      {
        id: "caparison", name: "馬甲", icon: "🐎", class: "cavalry", tier: 0, prereqs: [],
        effects: {rangedDefense: 10}, desc: "對遠程防禦+10"
      },
      {
        id: "cavalryCharge", name: "騎兵衝鋒", icon: "🐴", class: "cavalry", tier: 0, prereqs: [],
        effects: {woundedCombat: 5}, desc: "對受傷單位戰力+5"
      },
      {
        id: "depredation", name: "劫掠", icon: "🏴‍☠️", class: "cavalry", tier: 1, prereqs: ["caparison"],
        effects: {freePillage: 1}, desc: "掠奪不消耗移動"
      },
      {
        id: "barding", name: "馬鎧", icon: "🛡️", class: "cavalry", tier: 1, prereqs: ["cavalryCharge"],
        effects: {defenseBonus: 7}, desc: "防禦+7"
      },
      {
        id: "marauding", name: "劫掠者", icon: "🔥", class: "cavalry", tier: 2, prereqs: ["depredation"],
        effects: {pillageYieldPct: 50}, desc: "掠奪收益+50%"
      },
      {
        id: "armorPiercing", name: "破甲", icon: "🎯", class: "cavalry", tier: 2, prereqs: ["barding"],
        effects: {heavyCavalryCombat: 7}, desc: "對重騎兵戰力+7"
      },
      {
        id: "reactiveArmor", name: "反應裝甲", icon: "🛡️", class: "cavalry", tier: 2,
        prereqs: ["marauding", "armorPiercing"], effects: {combatBonus: 10, defenseBonus: 10}, desc: "戰力+10，防禦+10"
      }
    ],
    naval: [
      {
        id: "helmsman", name: "舵手", icon: "🧭", class: "naval", tier: 0, prereqs: [], effects: {moves: 1},
        desc: "移動+1"
      },
      {
        id: "embolon", name: "撞角", icon: "⛵", class: "naval", tier: 0, prereqs: [], effects: {combatBonus: 7},
        desc: "戰力+7"
      },
      {
        id: "rutter", name: "航海圖", icon: "🗺️", class: "naval", tier: 1, prereqs: ["helmsman"],
        effects: {sight: 1, moves: 1}, desc: "視野+1，移動+1"
      },
      {
        id: "reinforcedHull", name: "強化船體", icon: "🚢", class: "naval", tier: 1, prereqs: ["embolon"],
        effects: {rangedDefense: 10}, desc: "對遠程防禦+10"
      },
      {
        id: "convoy", name: "護航", icon: "🛡️", class: "naval", tier: 2, prereqs: ["rutter"], effects: {escort: 1},
        desc: "護送平民單位"
      },
      {
        id: "auxiliaryShips", name: "輔助艦", icon: "🚢", class: "naval", tier: 2, prereqs: ["reinforcedHull"],
        effects: {healPerTurn: 10}, desc: "每回合回復+10"
      },
      {
        id: "creepingAttack", name: "潛行攻擊", icon: "🐬", class: "naval", tier: 2,
        prereqs: ["convoy", "auxiliaryShips"], effects: {combatBonus: 10}, desc: "戰力+10"
      }
    ],
    air: [
      {
        id: "airSuperiority", name: "制空權", icon: "✈️", class: "air", tier: 0, prereqs: [],
        effects: {fighterCombat: 5}, desc: "對戰鬥機戰力+5"
      },
      {
        id: "groundAttack", name: "對地攻擊", icon: "💣", class: "air", tier: 0, prereqs: [], effects: {landCombat: 5},
        desc: "對陸軍戰力+5"
      },
      {
        id: "acePilot", name: "王牌飛行員", icon: "🛩️", class: "air", tier: 1, prereqs: ["airSuperiority"],
        effects: {combatBonus: 7}, desc: "戰力+7"
      },
      {
        id: "bombardment", name: "轟炸", icon: "💥", class: "air", tier: 1, prereqs: ["groundAttack"],
        effects: {districtCombat: 7}, desc: "對城市區域戰力+7"
      },
      {
        id: "interception", name: "攔截", icon: "🎯", class: "air", tier: 2, prereqs: ["acePilot"],
        effects: {interceptRange: 1}, desc: "攔截範圍+1"
      },
      {
        id: "payload", name: "載彈量", icon: "💣", class: "air", tier: 2, prereqs: ["bombardment"],
        effects: {areaDamage: 1}, desc: "範圍傷害提升"
      },
      {
        id: "stealthOps", name: "隱形作戰", icon: "🛸", class: "air", tier: 2, prereqs: ["interception", "payload"],
        effects: {combatBonus: 10}, desc: "戰力+10，不易被攔截"
      }
    ],
    recon: [
      {
        id: "rangerPromo", name: "遊俠", icon: "🌲", class: "recon", tier: 0, prereqs: [], effects: {forestMoves: 1},
        desc: "森林雨林移動加速"
      },
      {
        id: "alpine", name: "登山者", icon: "⛰️", class: "recon", tier: 0, prereqs: [], effects: {hillMoves: 1},
        desc: "丘陵移動加速"
      },
      {
        id: "sentry", name: "哨兵", icon: "🔭", class: "recon", tier: 1, prereqs: ["rangerPromo"], effects: {sight: 1},
        desc: "視野+1"
      },
      {
        id: "guerrilla", name: "游擊", icon: "🌿", class: "recon", tier: 1, prereqs: ["alpine"],
        effects: {moveAfterAttack: 1}, desc: "攻擊後可移動"
      },
      {
        id: "spyglass", name: "望遠鏡", icon: "🔭", class: "recon", tier: 2, prereqs: ["sentry"], effects: {sight: 1},
        desc: "視野+1"
      },
      {
        id: "camouflagePromo", name: "偽裝", icon: "🥷", class: "recon", tier: 2, prereqs: ["guerrilla"],
        effects: {camouflage: 1}, desc: "僅相鄰敵軍可見"
      },
      {
        id: "ambush", name: "伏擊", icon: "🎯", class: "recon", tier: 2, prereqs: ["spyglass", "camouflagePromo"],
        effects: {combatBonus: 20}, desc: "戰力+20"
      }
    ],
    siege: [
      {
        id: "grapeShot", name: "霰彈", icon: "💥", class: "siege", tier: 0, prereqs: [], effects: {landCombat: 7},
        desc: "對陸軍戰力+7"
      },
      {
        id: "crewWeapons", name: "乘員武器", icon: "🔫", class: "siege", tier: 0, prereqs: [],
        effects: {defenseBonus: 7}, desc: "防禦+7"
      },
      {
        id: "shrapnel", name: "彈片", icon: "💣", class: "siege", tier: 1, prereqs: ["grapeShot"],
        effects: {districtCombat: 7}, desc: "對城市區域戰力+7"
      },
      {
        id: "shells", name: "炮彈", icon: "🎯", class: "siege", tier: 1, prereqs: ["crewWeapons"],
        effects: {cityCombat: 10}, desc: "對城市戰力+10"
      },
      {
        id: "advancedRangefinding", name: "先進測距", icon: "🔭", class: "siege", tier: 2, prereqs: ["shrapnel"],
        effects: {range: 1}, desc: "射程+1"
      },
      {
        id: "expertCrew", name: "專家乘員", icon: "🎖️", class: "siege", tier: 2, prereqs: ["shells"],
        effects: {moves: 1}, desc: "移動+1"
      },
      {
        id: "forwardObservers", name: "前進觀測員", icon: "🎯", class: "siege", tier: 2,
        prereqs: ["advancedRangefinding", "expertCrew"], effects: {combatBonus: 10}, desc: "戰力+10"
      }
    ],
    religious: [
      {
        id: "debater", name: "辯論者", icon: "🗣️", class: "religious", tier: 0, prereqs: [],
        effects: {theologicalCombat: 20}, desc: "神學戰鬥+20"
      },
      {
        id: "healerPromo", name: "治療者", icon: "🏥", class: "religious", tier: 0, prereqs: [],
        effects: {healAdjacent: 20}, desc: "相鄰宗教單位回復"
      },
      {
        id: "pilgrimPromo", name: "朝聖者", icon: "🧭", class: "religious", tier: 1, prereqs: ["debater"],
        effects: {moves: 2}, desc: "移動+2"
      },
      {
        id: "proselytizer", name: "改宗者", icon: "🕊️", class: "religious", tier: 1, prereqs: ["healerPromo"],
        effects: {removePressurePct: 75}, desc: "消除既有宗教壓力"
      },
      {
        id: "translator", name: "譯者", icon: "📖", class: "religious", tier: 2, prereqs: ["pilgrimPromo"],
        effects: {foreignPressurePct: 100}, desc: "異國傳播壓力+100%"
      },
      {
        id: "martyr", name: "殉道者", icon: "✝️", class: "religious", tier: 2, prereqs: ["proselytizer"],
        effects: {relicOnDeath: 1}, desc: "陣亡產生聖物"
      },
      {
        id: "indulgenceVendor", name: "贖罪券商", icon: "💰", class: "religious", tier: 2,
        prereqs: ["translator", "martyr"], effects: {spreadGold: 100}, desc: "傳播獲得金幣"
      }
    ]
  };

  civ.NATURAL_WONDERS = [
    {
      id: "craterLake", name: "火口湖", icon: "🌋", era: 0, tiles: 2,
      yields: {food: 1, production: 0, gold: 0, science: 2, culture: 0, faith: 0},
      adjacentYields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 1}, terrain: "山脈",
      effects: {desc: "火山湖水清澈，科學與信仰並存。"}, desc: "火山湖水清澈，科學與信仰並存。"
    },
    {
      id: "grandCanyon", name: "大峽谷", icon: "🏜️", era: 0, tiles: 3,
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 1, faith: 0},
      adjacentYields: {food: 0, production: 0, gold: 0, science: 0, culture: 1, faith: 0}, terrain: "沙漠",
      effects: {desc: "壯麗峽谷吸引遊客與學者。"}, desc: "壯麗峽谷吸引遊客與學者。"
    },
    {
      id: "greatBarrierReef", name: "大堡礁", icon: "🪸", era: 0, tiles: 2,
      yields: {food: 2, production: 0, gold: 1, science: 1, culture: 0, faith: 0},
      adjacentYields: {food: 0, production: 0, gold: 0, science: 1, culture: 0, faith: 0}, terrain: "海岸",
      effects: {desc: "珊瑚生態系提供食物與科學。"}, desc: "珊瑚生態系提供食物與科學。"
    },
    {
      id: "mountEverest", name: "聖母峰", icon: "🏔️", era: 0, tiles: 3,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 2},
      adjacentYields: {food: 0, production: 0, gold: 0, science: 0, culture: 1, faith: 1}, terrain: "山脈",
      effects: {desc: "世界之巔，朝聖者心中的聖山。"}, desc: "世界之巔，朝聖者心中的聖山。"
    },
    {
      id: "deadSea", name: "死海", icon: "🧂", era: 0, tiles: 2,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 2, faith: 2},
      adjacentYields: {food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 1}, terrain: "沙漠",
      effects: {desc: "鹽分極高的湖泊，單位在此回復。"}, desc: "鹽分極高的湖泊，單位在此回復。"
    },
    {
      id: "galapagos", name: "加拉巴哥群島", icon: "🐢", era: 0, tiles: 2,
      yields: {food: 0, production: 0, gold: 0, science: 2, culture: 0, faith: 0},
      adjacentYields: {food: 0, production: 0, gold: 0, science: 1, culture: 0, faith: 0}, terrain: "海洋",
      effects: {desc: "演化論的靈感來源。"}, desc: "演化論的靈感來源。"
    },
    {
      id: "auroraFalls", name: "極光瀑布", icon: "🌌", era: 0, tiles: 2,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 2, faith: 1},
      adjacentYields: {food: 0, production: 0, gold: 0, science: 0, culture: 1, faith: 0}, terrain: "苔原",
      effects: {desc: "極光下奔騰的瀑布。"}, desc: "極光下奔騰的瀑布。"
    },
    {
      id: "emeraldGrotto", name: "翡翠洞窟", icon: "💚", era: 0, tiles: 1,
      yields: {food: 0, production: 0, gold: 2, science: 0, culture: 1, faith: 0},
      adjacentYields: {food: 0, production: 0, gold: 1, science: 0, culture: 0, faith: 0}, terrain: "丘陵",
      effects: {desc: "翡翠礦脈閃耀的洞窟。"}, desc: "翡翠礦脈閃耀的洞窟。"
    },
    {
      id: "singingDunes", name: "鳴沙丘", icon: "🏜️", era: 0, tiles: 2,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 2, faith: 0},
      adjacentYields: {food: 0, production: 0, gold: 0, science: 0, culture: 1, faith: 0}, terrain: "沙漠",
      effects: {desc: "風吹沙丘發出低鳴。"}, desc: "風吹沙丘發出低鳴。"
    },
    {
      id: "crystalForest", name: "水晶森林", icon: "💎", era: 0, tiles: 2,
      yields: {food: 0, production: 0, gold: 0, science: 1, culture: 1, faith: 0},
      adjacentYields: {food: 0, production: 0, gold: 0, science: 1, culture: 0, faith: 0}, terrain: "森林",
      effects: {desc: "水晶化的古樹林。"}, desc: "水晶化的古樹林。"
    },
    {
      id: "boilingLake", name: "沸騰湖", icon: "♨️", era: 0, tiles: 1,
      yields: {food: 0, production: 0, gold: 0, science: 2, culture: 0, faith: 0},
      adjacentYields: {food: 0, production: 0, gold: 0, science: 1, culture: 0, faith: 0}, terrain: "雨林",
      effects: {desc: "地熱使湖水沸騰。"}, desc: "地熱使湖水沸騰。"
    },
    {
      id: "mirrorSaltFlat", name: "鏡面鹽原", icon: "🪞", era: 0, tiles: 2,
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 2, faith: 0},
      adjacentYields: {food: 0, production: 0, gold: 0, science: 0, culture: 1, faith: 0}, terrain: "沙漠",
      effects: {desc: "雨後如鏡的鹽原。"}, desc: "雨後如鏡的鹽原。"
    },
    {
      id: "giantCauseway", name: "巨人堤道", icon: "🪨", era: 0, tiles: 2,
      yields: {food: 0, production: 0, gold: 0, science: 0, culture: 2, faith: 0},
      adjacentYields: {food: 0, production: 0, gold: 0, science: 0, culture: 1, faith: 0}, terrain: "海岸",
      effects: {desc: "六角玄武岩柱群。"}, desc: "六角玄武岩柱群。"
    },
    {
      id: "rainbowMountains", name: "彩虹山", icon: "🌈", era: 0, tiles: 2,
      yields: {food: 0, production: 0, gold: 1, science: 0, culture: 1, faith: 0},
      adjacentYields: {food: 0, production: 0, gold: 0, science: 0, culture: 1, faith: 0}, terrain: "山脈",
      effects: {desc: "礦物層染出彩虹色山巒。"}, desc: "礦物層染出彩虹色山巒。"
    }
  ];

  civ.DIFFICULTIES = [
    {
      id: "settler", name: "開拓者", icon: "🌱", aiYieldMultiplier: 0.8, aiCombatBonus: -1,
      playerYieldMultiplier: 1.0, barbarianMultiplier: 0.8, aiStartingUnits: {settler: 1, warrior: 1},
      desc: "輕鬆學習遊戲節奏。"
    },
    {
      id: "chieftain", name: "酋長", icon: "🪶", aiYieldMultiplier: 0.9, aiCombatBonus: 0,
      playerYieldMultiplier: 1.0, barbarianMultiplier: 0.9, aiStartingUnits: {settler: 1, warrior: 1},
      desc: "稍有挑戰的入門難度。"
    },
    {
      id: "warlord", name: "軍閥", icon: "⚔️", aiYieldMultiplier: 1.0, aiCombatBonus: 0, playerYieldMultiplier: 1.0,
      barbarianMultiplier: 1.0, aiStartingUnits: {settler: 1, warrior: 1}, desc: "公平對決的標準難度。"
    },
    {
      id: "prince", name: "王子", icon: "🤴", aiYieldMultiplier: 1.1, aiCombatBonus: 1, playerYieldMultiplier: 1.0,
      barbarianMultiplier: 1.0, aiStartingUnits: {settler: 1, warrior: 1}, desc: "AI 開始享有加成。"
    },
    {
      id: "king", name: "國王", icon: "👑", aiYieldMultiplier: 1.2, aiCombatBonus: 2, playerYieldMultiplier: 1.0,
      barbarianMultiplier: 1.1, aiStartingUnits: {settler: 1, warrior: 2}, desc: "需要認真規劃的難度。"
    },
    {
      id: "emperor", name: "皇帝", icon: "🏯", aiYieldMultiplier: 1.32, aiCombatBonus: 3, playerYieldMultiplier: 1.0,
      barbarianMultiplier: 1.2, aiStartingUnits: {settler: 2, warrior: 2}, desc: "AI 雙拓荒者開局。"
    },
    {
      id: "immortal", name: "不朽", icon: "♾️", aiYieldMultiplier: 1.44, aiCombatBonus: 4,
      playerYieldMultiplier: 1.0, barbarianMultiplier: 1.3, aiStartingUnits: {settler: 2, warrior: 3, builder: 1},
      desc: "極具挑戰的高手難度。"
    },
    {
      id: "deity", name: "神祇", icon: "🌌", aiYieldMultiplier: 1.6, aiCombatBonus: 5, playerYieldMultiplier: 1.0,
      barbarianMultiplier: 1.5, aiStartingUnits: {settler: 3, warrior: 3, builder: 2}, desc: "AI 全面碾壓的最高難度。"
    }
  ];

  civ.MAP_SIZES = [
    {
      id: "duel", name: "決鬥", icon: "⚔️", width: 44, height: 26, players: 2, cityStates: 3, continents: 2,
      desc: "雙人快速對決。"
    },
    {
      id: "tiny", name: "微型", icon: "🗺️", width: 60, height: 38, players: 4, cityStates: 6, continents: 2,
      desc: "四人小地圖。"
    },
    {
      id: "small", name: "小型", icon: "🗺️", width: 74, height: 46, players: 6, cityStates: 9, continents: 2,
      desc: "六人標準小地圖。"
    },
    {
      id: "standard", name: "標準", icon: "🌍", width: 84, height: 54, players: 8, cityStates: 12, continents: 2,
      desc: "八人標準地圖。"
    },
    {
      id: "large", name: "大型", icon: "🌎", width: 96, height: 60, players: 10, cityStates: 15, continents: 3,
      desc: "十人大地圖，探索期更長。"
    },
    {
      id: "huge", name: "巨型", icon: "🌏", width: 106, height: 66, players: 12, cityStates: 18, continents: 3,
      desc: "十二人巨型地圖。"
    }
  ];

  civ.VICTORY_TYPES = [
    {
      id: "science", name: "科學勝利", icon: "🚀", desc: "發射衛星、登月並完成星際探險。",
      conditions: ["發射人造衛星", "登陸月球", "發射火星殖民船", "完成系外行星探險"]
    },
    {id: "culture", name: "文化勝利", icon: "🎭", desc: "旅遊吸引力超越所有文明的國內遊客。", conditions: ["旅遊吸引力超過各文明國內遊客"]},
    {id: "domination", name: "征服勝利", icon: "⚔️", desc: "佔領所有文明的原始首都。", conditions: ["控制所有原始首都"]},
    {id: "religious", name: "宗教勝利", icon: "⛪", desc: "讓所有文明多數城市信奉你的宗教。", conditions: ["每個文明過半城市信教"]},
    {id: "diplomatic", name: "外交勝利", icon: "🤝", desc: "累積外交勝利點數。", conditions: ["獲得20點外交勝利點數"]},
    {id: "score", name: "分數勝利", icon: "🏆", desc: "回合結束時分數最高。", conditions: ["回合上限時分數最高"]}
  ];

  civ.BARBARIAN_CLANS = [
    {
      id: "plainsRaiders", name: "草原劫掠者", icon: "🐎", unitTypes: ["horseman", "warrior"], behavior: "劫掠農場與商路",
      desc: "騎兵為主的草原氏族。"
    },
    {
      id: "forestHunters", name: "森林獵手", icon: "🏹", unitTypes: ["archer", "scout"], behavior: "伏擊偵察與建造者",
      desc: "擅長林間伏擊的獵手。"
    },
    {
      id: "seaReavers", name: "海上掠奪者", icon: "⛵", unitTypes: ["galley", "quadrireme"], behavior: "劫掠海岸與漁船",
      desc: "沿海劫掠的海盜氏族。"
    },
    {
      id: "desertNomads", name: "沙漠遊牧民", icon: "🐪", unitTypes: ["horseman", "slinger"], behavior: "劫掠綠洲城市",
      desc: "沙海中的遊牧劫掠者。"
    },
    {
      id: "mountainBandits", name: "山地匪徒", icon: "⛰️", unitTypes: ["warrior", "spearman"], behavior: "控制山口要道",
      desc: "盤踞山道的匪徒。"
    },
    {
      id: "tundraWolves", name: "苔原之狼", icon: "🐺", unitTypes: ["warrior", "scout"], behavior: "襲擊北方拓荒者",
      desc: "極地邊緣的掠食者。"
    },
    {
      id: "riverPirates", name: "河盜", icon: "🛶", unitTypes: ["galley", "archer"], behavior: "劫掠河畔貿易",
      desc: "沿河作案的水匪。"
    },
    {
      id: "jungleStalkers", name: "叢林潛行者", icon: "🌴", unitTypes: ["archer", "warrior"], behavior: "雨林伏擊",
      desc: "雨林深處的潛行者。"
    }
  ];


  // ---------- 常數 ----------
  civ.YIELD_KEYS = ['food', 'production', 'gold', 'science', 'culture', 'faith'];
  civ.YIELD_NAMES = { food: '食物', production: '產能', gold: '金幣', science: '科學', culture: '文化', faith: '信仰' };
  civ.YIELD_ICONS = { food: '🍞', production: '⚙️', gold: '🪙', science: '🔬', culture: '🎭', faith: '🕊️' };
  civ.UNIT_CLASSES = ['civilian', 'recon', 'melee', 'ranged', 'antiCavalry', 'lightCavalry',
    'heavyCavalry', 'siege', 'navalMelee', 'navalRanged', 'navalRaider', 'carrier',
    'airFighter', 'airBomber', 'religious', 'support'];
  civ.PROMOTION_CLASSES = ['melee', 'ranged', 'cavalry', 'naval', 'air', 'recon', 'siege', 'religious'];
  civ.POLICY_TYPES = ['military', 'economic', 'diplomatic', 'wildcard'];
  civ.POLICY_TYPE_NAMES = { military: '軍事', economic: '經濟', diplomatic: '外交', wildcard: '萬用' };
  civ.RESOURCE_TYPES = ['bonus', 'luxury', 'strategic'];
  civ.BELIEF_CATEGORIES = ['founder', 'follower', 'worship', 'enhancer'];
  civ.BELIEF_CATEGORY_NAMES = { founder: '創立者', follower: '信徒', worship: '禮拜', enhancer: '強化' };

  // ---------- 產出（yields）運算 ----------
  function yieldKey(k) { return k === 'prod' ? 'production' : k; }
  civ.emptyYields = function () {
    return { food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0 };
  };
  civ.normalizeYields = function (y) {
    var out = civ.emptyYields();
    if (!y) return out;
    Object.keys(y).forEach(function (k) {
      var key = yieldKey(k);
      if (key in out && typeof y[k] === 'number') out[key] = y[k];
    });
    return out;
  };
  civ.addYields = function (a, b) {
    var out = civ.normalizeYields(a), nb = civ.normalizeYields(b);
    civ.YIELD_KEYS.forEach(function (k) { out[k] += nb[k]; });
    return out;
  };
  civ.subtractYields = function (a, b) {
    var out = civ.normalizeYields(a), nb = civ.normalizeYields(b);
    civ.YIELD_KEYS.forEach(function (k) { out[k] -= nb[k]; });
    return out;
  };
  civ.scaleYields = function (y, factor) {
    var out = civ.normalizeYields(y);
    civ.YIELD_KEYS.forEach(function (k) { out[k] = out[k] * factor; });
    return out;
  };
  civ.sumYieldList = function (list) {
    var out = civ.emptyYields();
    (list || []).forEach(function (y) { out = civ.addYields(out, y); });
    return out;
  };
  civ.totalYields = function (y) {
    var n = civ.normalizeYields(y), t = 0;
    civ.YIELD_KEYS.forEach(function (k) { t += n[k]; });
    return t;
  };
  civ.dominantYield = function (y) {
    var n = civ.normalizeYields(y), best = null, bestVal = -Infinity;
    civ.YIELD_KEYS.forEach(function (k) {
      if (n[k] > bestVal) { bestVal = n[k]; best = k; }
    });
    return bestVal > 0 ? best : null;
  };
  civ.formatYields = function (y, opts) {
    var n = civ.normalizeYields(y), parts = [];
    var withIcons = !opts || opts.icons !== false;
    civ.YIELD_KEYS.forEach(function (k) {
      if (n[k] !== 0) {
        var v = Math.round(n[k] * 10) / 10;
        parts.push((withIcons ? civ.YIELD_ICONS[k] : '') + civ.YIELD_NAMES[k] + (v > 0 ? '+' : '') + v);
      }
    });
    return parts.length ? parts.join(' ') : '無產出';
  };
  civ.yieldsEqual = function (a, b) {
    var na = civ.normalizeYields(a), nb = civ.normalizeYields(b);
    return civ.YIELD_KEYS.every(function (k) { return na[k] === nb[k]; });
  };

  // ---------- 效果聚合 ----------
  civ.sumEffects = function (list) {
    var out = {};
    (list || []).forEach(function (item) {
      if (!item) return;
      var eff = item.effects && typeof item.effects === 'object' ? item.effects : item;
      if (!eff || typeof eff !== 'object') return;
      Object.keys(eff).forEach(function (k) {
        if (k === 'desc') return;
        var v = eff[k];
        if (typeof v === 'number') out[k] = (out[k] || 0) + v;
        else if (typeof v === 'boolean') out[k] = !!(out[k] || v);
        else if (out[k] === undefined) out[k] = v;
      });
    });
    return out;
  };
  civ.mergeEffects = function () {
    return civ.sumEffects(Array.prototype.slice.call(arguments));
  };
  civ.effectValue = function (effects, key, fallback) {
    if (effects && typeof effects[key] === 'number') return effects[key];
    return fallback === undefined ? 0 : fallback;
  };
  civ.percentBonus = function (base, effects, key) {
    return base * (1 + civ.effectValue(effects, key) / 100);
  };

  // ---------- 資料表註冊與索引 ----------
  civ.TABLES = {
    eras: civ.ERAS, terrains: civ.TERRAINS, features: civ.FEATURES,
    resources: civ.RESOURCES, improvements: civ.IMPROVEMENTS,
    techs: civ.TECHS, civics: civ.CIVICS, units: civ.UNITS,
    buildings: civ.BUILDINGS, districts: civ.DISTRICTS, wonders: civ.WONDERS,
    governments: civ.GOVERNMENTS, policies: civ.POLICIES, civs: civ.CIVS,
    cityStates: civ.CITY_STATES, cityStateTypes: civ.CITY_STATE_TYPES,
    religionNames: civ.RELIGION_NAMES, pantheons: civ.PANTHEONS, beliefs: civ.BELIEFS,
    greatPeople: civ.GREAT_PEOPLE, greatPeopleTypes: civ.GREAT_PEOPLE_TYPES,
    naturalWonders: civ.NATURAL_WONDERS, difficulties: civ.DIFFICULTIES,
    mapSizes: civ.MAP_SIZES, victoryTypes: civ.VICTORY_TYPES,
    barbarianClans: civ.BARBARIAN_CLANS
  };
  civ.PROMOTION_LIST = [];
  civ.PROMOTION_CLASSES.forEach(function (cls) {
    (civ.PROMOTIONS[cls] || []).forEach(function (p) { civ.PROMOTION_LIST.push(p); });
  });
  civ.TABLES.promotions = civ.PROMOTION_LIST;

  function buildIndex(table) {
    var idx = {};
    (table || []).forEach(function (item) { if (item && item.id) idx[item.id] = item; });
    return idx;
  }
  civ.buildIndexes = function () {
    var data = {};
    Object.keys(civ.TABLES).forEach(function (name) { data[name] = buildIndex(civ.TABLES[name]); });
    civ.DATA = data;
    return data;
  };
  civ.buildIndexes();

  function resolveTable(table) {
    if (Array.isArray(table)) return table;
    if (typeof table === 'string') {
      if (civ.TABLES[table]) return civ.TABLES[table];
      var lower = table.toLowerCase();
      var names = Object.keys(civ.TABLES);
      for (var i = 0; i < names.length; i++) {
        if (names[i].toLowerCase() === lower) return civ.TABLES[names[i]];
      }
      if (civ[table] && Array.isArray(civ[table])) return civ[table];
    }
    return null;
  }
  // civ.byId('techs') -> 索引物件；civ.byId('techs','mining') -> 項目；亦接受陣列
  civ.byId = function (table, id) {
    var arr = resolveTable(table);
    if (!arr) return id === undefined ? {} : null;
    if (id === undefined) return buildIndex(arr);
    for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return arr[i];
    return null;
  };
  var GETTERS = {
    eraById: 'eras', terrainById: 'terrains', featureById: 'features',
    resourceById: 'resources', improvementById: 'improvements', techById: 'techs',
    civicById: 'civics', unitById: 'units', buildingById: 'buildings',
    districtById: 'districts', wonderById: 'wonders', governmentById: 'governments',
    policyById: 'policies', civById: 'civs', cityStateById: 'cityStates',
    religionById: 'religionNames', pantheonById: 'pantheons', beliefById: 'beliefs',
    greatPersonById: 'greatPeople', naturalWonderById: 'naturalWonders',
    difficultyById: 'difficulties', mapSizeById: 'mapSizes',
    victoryTypeById: 'victoryTypes', promotionById: 'promotions',
    barbarianClanById: 'barbarianClans'
  };
  Object.keys(GETTERS).forEach(function (fn) {
    var tableName = GETTERS[fn];
    civ[fn] = function (id) {
      var idx = civ.DATA && civ.DATA[tableName];
      return (idx && idx[id]) || null;
    };
  });
  civ.itemName = function (table, id) {
    var item = civ.byId(table, id);
    return item ? item.name : id;
  };
  civ.itemsInEra = function (table, era) {
    var arr = resolveTable(table) || [];
    return arr.filter(function (item) { return item.era === era; });
  };
  civ.techsInEra = function (era) { return civ.itemsInEra('techs', era); };
  civ.civicsInEra = function (era) { return civ.itemsInEra('civics', era); };
  civ.unitsInEra = function (era) { return civ.itemsInEra('units', era); };
  civ.eraName = function (era) {
    var e = civ.ERAS[era];
    return e ? e.name : '未知時代';
  };
  civ.eraOfTech = function (id) { var t = civ.techById(id); return t ? t.era : -1; };
  civ.eraOfCivic = function (id) { var c = civ.civicById(id); return c ? c.era : -1; };
  civ.eraForYear = function (year) {
    for (var i = civ.ERAS.length - 1; i >= 0; i--) {
      if (year >= civ.ERAS[i].startYear) return civ.ERAS[i];
    }
    return civ.ERAS[0];
  };
  civ.formatYear = function (year) {
    if (year < 0) return '西元前' + Math.abs(Math.round(year)) + '年';
    return '西元' + Math.round(year) + '年';
  };
  // 時代分數 -> 時代類型（黑暗/普通/黃金/英雄）
  civ.ageType = function (score, eraIndex, wasDark) {
    var era = civ.ERAS[Math.max(0, Math.min(civ.ERAS.length - 1, eraIndex || 0))];
    var th = era.scoreThresholds;
    if (score >= th.goldenAt) {
      return wasDark
        ? { id: 'heroic', name: '英雄時代', icon: '🌟', score: score, era: era.index }
        : { id: 'golden', name: '黃金時代', icon: '☀️', score: score, era: era.index };
    }
    if (score < th.darkBelow) return { id: 'dark', name: '黑暗時代', icon: '🌑', score: score, era: era.index };
    return { id: 'normal', name: '普通時代', icon: '🌤️', score: score, era: era.index };
  };

  // ---------- 解鎖圖查詢 ----------
  civ.flattenUnlocks = function (unlocks) {
    var out = [];
    if (!unlocks) return out;
    if (Array.isArray(unlocks)) return unlocks.slice();
    Object.keys(unlocks).forEach(function (kind) {
      (unlocks[kind] || []).forEach(function (id) { out.push(id); });
    });
    return out;
  };
  civ.unlocksForTech = function (id) {
    var t = civ.techById(id);
    return t ? t.unlocks : { units: [], buildings: [], improvements: [], districts: [], wonders: [] };
  };
  civ.unlocksForCivic = function (id) {
    var c = civ.civicById(id);
    return c ? c.unlocks : { units: [], buildings: [], improvements: [], districts: [], wonders: [], governments: [], policies: [] };
  };
  // 什麼科技/市政解鎖了 X？回傳 [{sourceType:'tech'|'civic', sourceId, name, kind}]
  civ.whatUnlocks = function (itemId) {
    var out = [];
    function scan(table, sourceType) {
      table.forEach(function (src) {
        if (!src.unlocks) return;
        Object.keys(src.unlocks).forEach(function (kind) {
          if ((src.unlocks[kind] || []).indexOf(itemId) >= 0) {
            out.push({ sourceType: sourceType, sourceId: src.id, name: src.name, kind: kind });
          }
        });
      });
    }
    scan(civ.TECHS, 'tech');
    scan(civ.CIVICS, 'civic');
    return out;
  };
  civ.requirementOf = function (table, id) {
    var item = civ.byId(table, id);
    if (!item) return null;
    return { tech: item.tech || null, civic: item.civic || null };
  };
  function treeWalk(table, id, direction) {
    var seen = {}, out = [];
    function visit(curId) {
      var item = civ.byId(table, curId);
      if (!item) return;
      var next = [];
      if (direction === 'ancestors') next = item.prereqs || [];
      else {
        (resolveTable(table) || []).forEach(function (other) {
          if ((other.prereqs || []).indexOf(curId) >= 0) next.push(other.id);
        });
      }
      next.forEach(function (n) {
        if (!seen[n]) { seen[n] = true; out.push(n); visit(n); }
      });
    }
    visit(id);
    return out;
  }
  civ.techAncestors = function (id) { return treeWalk('techs', id, 'ancestors'); };
  civ.techDescendants = function (id) { return treeWalk('techs', id, 'descendants'); };
  civ.civicAncestors = function (id) { return treeWalk('civics', id, 'ancestors'); };
  civ.civicDescendants = function (id) { return treeWalk('civics', id, 'descendants'); };
  civ.isTechAncestor = function (ancestorId, id) {
    return civ.techAncestors(id).indexOf(ancestorId) >= 0;
  };
  function toSet(list) {
    var s = {};
    if (!list) return s;
    if (Array.isArray(list)) list.forEach(function (x) { s[x] = true; });
    else Object.keys(list).forEach(function (k) { if (list[k]) s[k] = true; });
    return s;
  }
  civ.availableTechs = function (researched) {
    var done = toSet(researched);
    return civ.TECHS.filter(function (t) {
      return !done[t.id] && (t.prereqs || []).every(function (p) { return done[p]; });
    });
  };
  civ.availableCivics = function (researched) {
    var done = toSet(researched);
    return civ.CIVICS.filter(function (c) {
      return !done[c.id] && (c.prereqs || []).every(function (p) { return done[p]; });
    });
  };
  civ.canResearchTech = function (id, researched) {
    var t = civ.techById(id), done = toSet(researched);
    return !!t && !done[id] && (t.prereqs || []).every(function (p) { return done[p]; });
  };
  civ.canResearchCivic = function (id, researched) {
    var c = civ.civicById(id), done = toSet(researched);
    return !!c && !done[id] && (c.prereqs || []).every(function (p) { return done[p]; });
  };
  // 已解鎖的全部項目 id（依已研發科技+市政）
  civ.unlockedItemIds = function (techsResearched, civicsResearched) {
    var out = {};
    toSet(techsResearched) && Object.keys(toSet(techsResearched)).forEach(function (id) {
      civ.flattenUnlocks(civ.unlocksForTech(id)).forEach(function (x) { out[x] = true; });
    });
    Object.keys(toSet(civicsResearched)).forEach(function (id) {
      civ.flattenUnlocks(civ.unlocksForCivic(id)).forEach(function (x) { out[x] = true; });
    });
    // 無需求的基礎項目視為已解鎖
    [civ.UNITS, civ.BUILDINGS, civ.IMPROVEMENTS].forEach(function (table) {
      table.forEach(function (item) { if (!item.tech && !item.civic) out[item.id] = true; });
    });
    return Object.keys(out);
  };
  civ.isUnlocked = function (table, id, techsResearched, civicsResearched) {
    var item = civ.byId(table, id);
    if (!item) return false;
    var techs = toSet(techsResearched), civics = toSet(civicsResearched);
    if (item.tech && !techs[item.tech]) return false;
    if (item.civic && !civics[item.civic]) return false;
    return true;
  };

  // ---------- 成本縮放 ----------
  function countOf(x) {
    if (typeof x === 'number') return x;
    if (Array.isArray(x)) return x.length;
    if (x && typeof x === 'object') return Object.keys(x).filter(function (k) { return x[k]; }).length;
    return 0;
  }
  // 區域成本隨已研發科技/市政比例成長（專門區域全額、非專門半額）
  civ.districtCost = function (districtId, techsResearched, civicsResearched, ownedOfType) {
    var d = civ.districtById(districtId);
    if (!d) return 0;
    if (districtId === 'spaceport') return d.cost;
    var techProgress = countOf(techsResearched) / Math.max(1, civ.TECHS.length);
    var civicProgress = countOf(civicsResearched) / Math.max(1, civ.CIVICS.length);
    var progress = Math.max(techProgress, civicProgress);
    var specialty = ['campus', 'holySite', 'theaterSquare', 'commercialHub', 'harbor',
      'industrialZone', 'encampment', 'entertainmentComplex', 'waterPark', 'aerodrome']
      .indexOf(districtId) >= 0;
    var factor = specialty ? 1 + 9 * progress : 1 + 4 * progress;
    var cost = d.cost * factor;
    if (ownedOfType) cost *= 1 + 0.25 * ownedOfType;
    return Math.round(cost);
  };
  civ.buildingCost = function (buildingId, opts) {
    var b = civ.buildingById(buildingId);
    if (!b) return 0;
    var discount = (opts && opts.discountPct) || 0;
    return Math.max(1, Math.round(b.cost * (1 - discount / 100)));
  };
  civ.unitCost = function (unitId, opts) {
    var u = civ.unitById(unitId);
    if (!u) return 0;
    var discount = (opts && opts.discountPct) || 0;
    return Math.max(1, Math.round(u.cost * (1 - discount / 100)));
  };
  // 金幣/信仰購買成本：金幣約為產能 4 倍、信仰 2 倍，隨時代差微調
  civ.unitPurchaseCost = function (unitId, opts) {
    var u = civ.unitById(unitId);
    if (!u || u.cost <= 0) return 0;
    opts = opts || {};
    var mult = opts.currency === 'faith' ? 2 : 4;
    var eraDiff = Math.max(0, (opts.currentEra || u.era) - u.era);
    var discount = opts.discountPct || 0;
    return Math.round(u.cost * mult * (1 + 0.1 * eraDiff) * (1 - discount / 100));
  };
  civ.buildingPurchaseCost = function (buildingId, opts) {
    var b = civ.buildingById(buildingId);
    if (!b || b.cost <= 0) return 0;
    opts = opts || {};
    var mult = opts.currency === 'faith' ? 2 : 4;
    var discount = opts.discountPct || 0;
    return Math.round(b.cost * mult * (1 - discount / 100));
  };
  civ.wonderCost = function (wonderId, opts) {
    var w = civ.wonderById(wonderId);
    if (!w) return 0;
    var discount = (opts && opts.discountPct) || 0;
    return Math.max(1, Math.round(w.cost * (1 - discount / 100)));
  };
  civ.techCost = function (techId, boosted) {
    var t = civ.techById(techId);
    if (!t) return 0;
    if (boosted && t.eureka) return Math.ceil(t.cost * (1 - t.eureka.boost));
    return t.cost;
  };
  civ.civicCost = function (civicId, inspired) {
    var c = civ.civicById(civicId);
    if (!c) return 0;
    if (inspired && c.inspiration) return Math.ceil(c.cost * (1 - c.inspiration.boost));
    return c.cost;
  };
  civ.researchTurns = function (cost, perTurn, alreadyInvested) {
    if (!perTurn || perTurn <= 0) return Infinity;
    var remain = Math.max(0, cost - (alreadyInvested || 0));
    return Math.ceil(remain / perTurn);
  };
  civ.productionTurns = function (cost, perTurn) {
    if (!perTurn || perTurn <= 0) return Infinity;
    return Math.ceil(cost / perTurn);
  };
  civ.upgradeCost = function (fromUnitId, toUnitId, opts) {
    var from = civ.unitById(fromUnitId), to = civ.unitById(toUnitId);
    if (!from || !to) return 0;
    var discount = (opts && opts.discountPct) || 0;
    return Math.max(10, Math.round(Math.max(0, to.cost - from.cost) * 2 * (1 - discount / 100)));
  };
  civ.upgradeChain = function (unitId) {
    var chain = [], seen = {}, cur = civ.unitById(unitId);
    while (cur && !seen[cur.id]) {
      seen[cur.id] = true;
      chain.push(cur.id);
      cur = cur.upgradeTo ? civ.unitById(cur.upgradeTo) : null;
    }
    return chain;
  };
  civ.finalUpgrade = function (unitId) {
    var chain = civ.upgradeChain(unitId);
    return chain.length ? chain[chain.length - 1] : null;
  };

  // ---------- 地塊 / 改良 / 區域放置 ----------
  civ.tileBaseYields = function (tile) {
    var out = civ.emptyYields();
    if (!tile) return out;
    var terrain = civ.terrainById(tile.terrain);
    if (terrain) out = civ.addYields(out, terrain.yields);
    if (tile.feature) {
      var feature = civ.featureById(tile.feature);
      if (feature) out = civ.addYields(out, feature.yields);
    }
    if (tile.resource) {
      var resource = civ.resourceById(tile.resource);
      if (resource) out = civ.addYields(out, resource.yields);
    }
    if (tile.improvement) {
      var imp = civ.improvementById(tile.improvement);
      if (imp) out = civ.addYields(out, imp.yields);
    }
    if (tile.naturalWonder) {
      var nw = civ.naturalWonderById(tile.naturalWonder);
      if (nw) out = civ.addYields(out, nw.yields);
    }
    return out;
  };
  civ.tileAppeal = function (tile, neighbors) {
    if (!tile) return 0;
    var appeal = 0;
    var terrain = civ.terrainById(tile.terrain);
    if (terrain) appeal += terrain.appeal || 0;
    if (tile.feature) {
      var f = civ.featureById(tile.feature);
      if (f) appeal += f.appeal || 0;
    }
    if (tile.improvement) {
      var imp = civ.improvementById(tile.improvement);
      if (imp) appeal += imp.appeal || 0;
    }
    (neighbors || []).forEach(function (n) {
      if (!n) return;
      if (n.terrain === 'mountain') appeal += 1;
      if (n.terrain === 'coast') appeal += 1;
      if (n.feature === 'forest' || n.feature === 'rainforest') appeal += 1;
      if (n.naturalWonder) appeal += 2;
      if (n.district === 'industrialZone' || n.district === 'encampment') appeal -= 1;
      if (n.improvement === 'mine' || n.improvement === 'quarry') appeal -= 1;
    });
    return appeal;
  };
  civ.appealLabel = function (appeal) {
    if (appeal >= 4) return '令人驚嘆';
    if (appeal >= 2) return '迷人';
    if (appeal >= 0) return '普通';
    if (appeal >= -2) return '不吸引人';
    return '令人厭惡';
  };
  civ.isWaterTile = function (tile) {
    return !!tile && (tile.terrain === 'ocean' || tile.terrain === 'coast');
  };
  civ.isImpassable = function (tile) {
    if (!tile) return true;
    var t = civ.terrainById(tile.terrain);
    if (t && t.impassable) return true;
    if (tile.feature) {
      var f = civ.featureById(tile.feature);
      if (f && f.impassable) return true;
    }
    return false;
  };
  civ.hasFreshWater = function (tile) {
    if (!tile) return false;
    if (tile.river) return true;
    if (tile.feature) {
      var f = civ.featureById(tile.feature);
      if (f && f.freshWater) return true;
    }
    return false;
  };
  civ.movementCost = function (tile, unit) {
    if (!tile) return 99;
    if (civ.isImpassable(tile)) return 99;
    var abilities = (unit && unit.abilities) || [];
    if (tile.road) return 0.5;
    if (abilities.indexOf('ignoreTerrainCost') >= 0) return 1;
    var cost = 1;
    var terrain = civ.terrainById(tile.terrain);
    if (terrain) cost = Math.max(cost, terrain.moveCost || 1);
    if (tile.feature) {
      var f = civ.featureById(tile.feature);
      if (f) cost = Math.max(cost, f.moveCost || 1);
    }
    if (tile.elevation > 0) cost = Math.max(cost, 2);
    return cost;
  };
  civ.tileDefenseBonus = function (tile) {
    if (!tile) return 0;
    var bonus = 0;
    var terrain = civ.terrainById(tile.terrain);
    if (terrain) bonus += terrain.defenseBonus || 0;
    if (tile.feature) {
      var f = civ.featureById(tile.feature);
      if (f) bonus += f.defenseBonus || 0;
    }
    if (tile.elevation > 0) bonus += 3;
    if (tile.improvement === 'fort') bonus += 4;
    if (tile.district) bonus += 2;
    if (tile.cityId) bonus += 3;
    return bonus;
  };
  civ.canPlaceImprovement = function (improvementId, tile) {
    var imp = civ.improvementById(improvementId);
    if (!imp || !tile) return false;
    if (civ.isImpassable(tile)) return false;
    if (tile.resource) {
      var res = civ.resourceById(tile.resource);
      if (res && res.improvement === improvementId) return true;
    }
    if (imp.validTerrains.indexOf(tile.terrain) < 0 &&
        !(tile.feature && imp.validFeatures.indexOf(tile.feature) >= 0)) return false;
    if (improvementId === 'farm' && tile.terrain === 'desert' && tile.feature !== 'floodplains') return false;
    if (improvementId === 'lumberMill' && tile.feature !== 'forest' && tile.feature !== 'rainforest') return false;
    if (improvementId === 'geothermalPlant' && tile.feature !== 'geothermal') return false;
    if (improvementId === 'fishingBoats' && !civ.isWaterTile(tile)) return false;
    return true;
  };
  civ.improvementsForTile = function (tile) {
    return civ.IMPROVEMENTS.filter(function (imp) { return civ.canPlaceImprovement(imp.id, tile); });
  };
  civ.canPlaceDistrict = function (districtId, tile, opts) {
    var d = civ.districtById(districtId);
    if (!d || !tile) return false;
    if (civ.isImpassable(tile)) return false;
    var p = d.placement || {};
    if (p.terrains && p.terrains.indexOf(tile.terrain) < 0) return false;
    if (p.requiresRiver && !tile.river && !(opts && opts.adjacentRiver)) return false;
    if (p.requiresCoast && !civ.isWaterTile(tile)) return false;
    if (p.floodplainsOnly && tile.feature !== 'floodplains') return false;
    if (p.flatOnly && tile.elevation > 0) return false;
    if (tile.district || tile.cityId) return false;
    return true;
  };
  function adjacencyMatch(source, tile) {
    if (!tile) return false;
    if (typeof tile === 'string') tile = { district: tile };
    if (source === 'river') return !!tile.river;
    if (source === 'wonder') return !!tile.wonder;
    if (source === 'naturalWonder') return !!tile.naturalWonder;
    if (source === 'cityCenter') return !!tile.cityId || tile.district === 'cityCenter';
    if (source === 'district:any') return !!tile.district;
    if (source.indexOf('district:') === 0) return tile.district === source.slice(9);
    if (source.indexOf('terrain:') === 0) return tile.terrain === source.slice(8);
    if (source.indexOf('feature:') === 0) return tile.feature === source.slice(8);
    if (source === 'resource:sea') {
      var r = tile.resource && civ.resourceById(tile.resource);
      return !!r && (r.terrains.indexOf('coast') >= 0 || r.terrains.indexOf('ocean') >= 0);
    }
    if (source === 'resource:mine') {
      var r2 = tile.resource && civ.resourceById(tile.resource);
      return tile.improvement === 'mine' || (!!r2 && r2.improvement === 'mine');
    }
    // 裸區域 id（如 entertainmentComplex）
    return tile.district === source;
  }
  // 鄰居陣列（地塊物件或區域 id 字串）-> 相鄰加成產出
  civ.districtAdjacencyBonus = function (districtId, neighbors) {
    var d = civ.districtById(districtId);
    var out = civ.emptyYields();
    if (!d || !d.adjacency) return out;
    var list = neighbors || [];
    d.adjacency.forEach(function (rule) {
      var count = 0;
      list.forEach(function (n) { if (adjacencyMatch(rule.source, n)) count++; });
      var groups = Math.floor(count / Math.max(1, rule.per || 1));
      if (groups > 0 && rule.yieldType in out) out[rule.yieldType] += groups * rule.amount;
    });
    return out;
  };
  civ.resourcesOnTerrain = function (terrainId) {
    return civ.RESOURCES.filter(function (r) { return r.terrains.indexOf(terrainId) >= 0; });
  };
  civ.resourcesByType = function (type) {
    return civ.RESOURCES.filter(function (r) { return r.type === type; });
  };
  civ.buildingsInDistrict = function (districtId) {
    return civ.BUILDINGS.filter(function (b) { return b.district === districtId; });
  };
  civ.unitsByClass = function (cls) {
    return civ.UNITS.filter(function (u) { return u['class'] === cls; });
  };
  civ.unitsByDomain = function (domain) {
    return civ.UNITS.filter(function (u) { return u.domain === domain; });
  };

  // ---------- 政體 / 政策 ----------
  civ.policySlotsTotal = function (governmentId) {
    var g = civ.governmentById(governmentId);
    if (!g) return 0;
    var s = g.slots;
    return (s.military || 0) + (s.economic || 0) + (s.diplomatic || 0) + (s.wildcard || 0);
  };
  civ.canSlotPolicies = function (governmentId, policyIds) {
    var g = civ.governmentById(governmentId);
    if (!g) return { ok: false, reason: '未知政體' };
    var counts = { military: 0, economic: 0, diplomatic: 0, wildcard: 0 };
    var seen = {};
    for (var i = 0; i < (policyIds || []).length; i++) {
      var p = civ.policyById(policyIds[i]);
      if (!p) return { ok: false, reason: '未知政策：' + policyIds[i] };
      if (seen[p.id]) return { ok: false, reason: '政策重複：' + p.name };
      seen[p.id] = true;
      counts[p.type]++;
    }
    var overflow = 0;
    ['military', 'economic', 'diplomatic'].forEach(function (t) {
      overflow += Math.max(0, counts[t] - (g.slots[t] || 0));
    });
    var wildcardUsed = counts.wildcard + overflow;
    if (wildcardUsed > (g.slots.wildcard || 0)) {
      return { ok: false, reason: '政策槽不足', counts: counts, wildcardUsed: wildcardUsed };
    }
    return { ok: true, counts: counts, wildcardUsed: wildcardUsed };
  };
  civ.policiesByType = function (type) {
    return civ.POLICIES.filter(function (p) { return p.type === type; });
  };
  civ.availablePolicies = function (civicsResearched) {
    var done = toSet(civicsResearched);
    return civ.POLICIES.filter(function (p) { return !p.civic || done[p.civic]; });
  };
  civ.availableGovernments = function (civicsResearched) {
    var done = toSet(civicsResearched);
    return civ.GOVERNMENTS.filter(function (g) { return !g.civic || done[g.civic]; });
  };

  // ---------- 偉人 / 晉升 ----------
  civ.greatPeopleByType = function (type, era) {
    return civ.GREAT_PEOPLE.filter(function (gp) {
      return gp.type === type && (era === undefined || gp.era === era);
    });
  };
  civ.nextGreatPerson = function (type, recruitedIds, currentEra) {
    var recruited = toSet(recruitedIds);
    var pool = civ.greatPeopleByType(type)
      .filter(function (gp) { return !recruited[gp.id]; })
      .sort(function (a, b) { return a.era - b.era || a.pointsCost - b.pointsCost; });
    if (!pool.length) return null;
    if (currentEra !== undefined) {
      var eraPool = pool.filter(function (gp) { return gp.era >= currentEra; });
      if (eraPool.length) return eraPool[0];
    }
    return pool[0];
  };
  civ.promotionClassFor = function (unitClass) {
    var map = {
      melee: 'melee', antiCavalry: 'melee', ranged: 'ranged',
      lightCavalry: 'cavalry', heavyCavalry: 'cavalry',
      navalMelee: 'naval', navalRanged: 'naval', navalRaider: 'naval', carrier: 'naval',
      airFighter: 'air', airBomber: 'air', recon: 'recon', siege: 'siege',
      religious: 'religious', civilian: null, support: null
    };
    return unitClass in map ? map[unitClass] : null;
  };
  civ.promotionsForUnit = function (unitId) {
    var u = civ.unitById(unitId);
    if (!u) return [];
    var cls = civ.promotionClassFor(u['class']);
    return cls ? (civ.PROMOTIONS[cls] || []) : [];
  };
  civ.availablePromotions = function (unitClassOrId, ownedIds) {
    var cls = civ.PROMOTIONS[unitClassOrId] ? unitClassOrId : civ.promotionClassFor(
      (civ.unitById(unitClassOrId) || {})['class'] || unitClassOrId);
    if (!cls) return [];
    var owned = toSet(ownedIds);
    return (civ.PROMOTIONS[cls] || []).filter(function (p) {
      return !owned[p.id] && (p.prereqs || []).every(function (pre) { return owned[pre]; });
    });
  };
  civ.promotionEffects = function (ownedIds) {
    var list = (ownedIds || []).map(function (id) { return civ.promotionById(id); })
      .filter(function (p) { return !!p; });
    return civ.sumEffects(list);
  };
  civ.experienceForLevel = function (level) {
    // 累計經驗門檻：15,45,90,150,225,315,420
    var thresholds = [0, 15, 45, 90, 150, 225, 315, 420];
    if (level <= 0) return 0;
    if (level < thresholds.length) return thresholds[level];
    return thresholds[thresholds.length - 1] + (level - thresholds.length + 1) * 120;
  };
  civ.levelForExperience = function (xp) {
    var level = 0;
    while (civ.experienceForLevel(level + 1) <= xp && level < 20) level++;
    return level;
  };

  // ---------- 命名 ----------
  var CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  civ.chineseNumeral = function (n) {
    n = Math.floor(Math.abs(n || 0));
    if (n < 10) return CN_DIGITS[n];
    if (n < 20) return '十' + (n % 10 ? CN_DIGITS[n % 10] : '');
    if (n < 100) return CN_DIGITS[Math.floor(n / 10)] + '十' + (n % 10 ? CN_DIGITS[n % 10] : '');
    if (n < 1000) {
      var h = CN_DIGITS[Math.floor(n / 100)] + '百';
      var rest = n % 100;
      if (!rest) return h;
      if (rest < 10) return h + '零' + CN_DIGITS[rest];
      return h + civ.chineseNumeral(rest);
    }
    return String(n);
  };
  civ.pickCityName = function (civId, usedNames, rng) {
    var c = civ.civById(civId);
    var used = toSet(usedNames);
    var pool = c ? c.cities : ['新城', '拓荒鎮', '希望城', '邊境鎮'];
    var free = pool.filter(function (name) { return !used[name]; });
    if (free.length) {
      if (rng && usedNames && usedNames.length) {
        return free[Math.floor(rng() * free.length) % free.length];
      }
      return free[0];
    }
    // 名單用完：以「新」前綴與序數生成
    for (var round = 2; round < 100; round++) {
      for (var i = 0; i < pool.length; i++) {
        var candidate = round === 2 ? '新' + pool[i] : pool[i] + '第' + civ.chineseNumeral(round) + '城';
        if (!used[candidate]) return candidate;
      }
    }
    return '新城' + Math.floor(Math.random() * 100000);
  };
  civ.nextCityName = civ.pickCityName;
  civ.unitDisplayName = function (unitId, civId, serial) {
    var u = civ.unitById(unitId);
    var c = civ.civById(civId);
    var base = u ? u.name : '部隊';
    var prefix = c ? c.name.replace(/(王國|帝國|聯邦|同盟|王朝|公國|氏族|共和國|商盟|密盟|教廷|遊牧|教廷)$/, '') : '';
    var num = serial ? '第' + civ.chineseNumeral(serial) + '軍' : '';
    return (prefix ? prefix + '·' : '') + base + (num ? '（' + num + '）' : '');
  };
  civ.randomReligionName = function (usedIds, rng) {
    var used = toSet(usedIds);
    var free = civ.RELIGION_NAMES.filter(function (r) { return !used[r.id]; });
    if (!free.length) return null;
    var r = rng || Math.random;
    return free[Math.floor(r() * free.length) % free.length];
  };

  // ---------- 隨機工具（可種子化） ----------
  civ.seededRng = function (seed) {
    var a = (seed >>> 0) || 1;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  civ.pickRandom = function (list, rng) {
    if (!list || !list.length) return null;
    var r = rng || Math.random;
    return list[Math.floor(r() * list.length) % list.length];
  };
  civ.weightedPick = function (entries, rng) {
    // entries: [{item, weight}] 或 [[item, weight], ...]
    if (!entries || !entries.length) return null;
    var total = 0;
    var norm = entries.map(function (e) {
      var item = Array.isArray(e) ? e[0] : e.item;
      var weight = Array.isArray(e) ? e[1] : e.weight;
      weight = Math.max(0, weight || 0);
      total += weight;
      return { item: item, weight: weight };
    });
    if (total <= 0) return norm[0].item;
    var roll = (rng || Math.random)() * total;
    for (var i = 0; i < norm.length; i++) {
      roll -= norm[i].weight;
      if (roll < 0) return norm[i].item;
    }
    return norm[norm.length - 1].item;
  };
  civ.shuffle = function (list, rng) {
    var out = (list || []).slice(), r = rng || Math.random;
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(r() * (i + 1)) % (i + 1);
      var tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  };

  // ---------- 搜尋 ----------
  civ.searchData = function (query, limit) {
    if (!query) return [];
    var q = String(query).toLowerCase();
    var out = [];
    Object.keys(civ.TABLES).forEach(function (tableName) {
      civ.TABLES[tableName].forEach(function (item) {
        var hay = (item.id + ' ' + (item.name || '') + ' ' + (item.desc || '')).toLowerCase();
        if (hay.indexOf(q) >= 0) out.push({ table: tableName, id: item.id, name: item.name, item: item });
      });
    });
    return limit ? out.slice(0, limit) : out;
  };
  civ.startingBiasScore = function (civId, tile) {
    var c = civ.civById(civId);
    if (!c || !tile) return 0;
    var score = 0, bias = c.startBias || {};
    if ((bias.terrains || []).indexOf(tile.terrain) >= 0) score += 3;
    if (tile.feature && (bias.features || []).indexOf(tile.feature) >= 0) score += 2;
    if (tile.resource && (bias.resources || []).indexOf(tile.resource) >= 0) score += 2;
    if (tile.river) score += 2;
    if (civ.isWaterTile(tile)) score -= 5;
    score += civ.totalYields(civ.tileBaseYields(tile));
    return score;
  };
  civ.cityStateTypeName = function (typeId) {
    var t = civ.byId('cityStateTypes', typeId);
    return t ? t.name : typeId;
  };
  civ.beliefsByCategory = function (category) {
    return civ.BELIEFS.filter(function (b) { return b.category === category; });
  };
  civ.wondersInEra = function (era) { return civ.itemsInEra('wonders', era); };
  civ.summary = function () {
    var counts = {};
    Object.keys(civ.TABLES).forEach(function (name) { counts[name] = civ.TABLES[name].length; });
    return counts;
  };

  // ---------- 資料驗證 ----------
  civ.validateData = function () {
    var errors = [];
    var idPattern = /^[a-z][a-zA-Z0-9]*$/;
    function err(msg) { errors.push(msg); }
    function checkYields(y, where) {
      if (!y) return;
      Object.keys(y).forEach(function (k) {
        if (civ.YIELD_KEYS.indexOf(k) < 0) err(where + ' 產出鍵不合法：' + k);
        else if (typeof y[k] !== 'number' || isNaN(y[k])) err(where + ' 產出非數字：' + k);
      });
    }
    // 全表：id 格式、重複、名稱、時代範圍、產出鍵
    Object.keys(civ.TABLES).forEach(function (tableName) {
      var seen = {};
      civ.TABLES[tableName].forEach(function (item) {
        var where = tableName + '/' + (item && item.id);
        if (!item || !item.id) { err(tableName + ' 有項目缺少 id'); return; }
        if (!idPattern.test(item.id)) err(where + ' id 格式不合法');
        if (seen[item.id]) err(where + ' id 重複');
        seen[item.id] = true;
        if (!item.name) err(where + ' 缺少中文名稱');
        if (item.era !== undefined && (item.era < 0 || item.era > 8)) err(where + ' era 超出 0..8');
        checkYields(item.yields, where);
        checkYields(item.adjacentYields, where);
      });
    });
    if (civ.ERAS.length !== 9) err('ERAS 應為 9 個時代');
    civ.ERAS.forEach(function (era, i) {
      if (era.index !== i) err('ERAS[' + i + '] index 不符');
      if (i > 0 && era.startYear <= civ.ERAS[i - 1].startYear) err('ERAS 年份未遞增：' + era.id);
    });
    var terrainIds = civ.byId('terrains'), featureIds = civ.byId('features');
    // 科技/市政樹：前置存在、時代不倒退、無環
    function checkTree(table, label) {
      table.forEach(function (item) {
        (item.prereqs || []).forEach(function (pre) {
          var p = civ.byId(table, pre);
          if (!p) err(label + '/' + item.id + ' 前置不存在：' + pre);
          else if (p.era > item.era) err(label + '/' + item.id + ' 前置時代較晚：' + pre);
        });
        if (!(item.cost > 0)) err(label + '/' + item.id + ' 成本應為正數');
      });
      var state = {}; // 0 未訪 1 進行中 2 完成
      function dfs(id, path) {
        if (state[id] === 2) return;
        if (state[id] === 1) { err(label + ' 存在循環：' + path.concat(id).join(' -> ')); return; }
        state[id] = 1;
        var item = civ.byId(table, id);
        ((item && item.prereqs) || []).forEach(function (pre) { dfs(pre, path.concat(id)); });
        state[id] = 2;
      }
      table.forEach(function (item) { dfs(item.id, []); });
    }
    checkTree(civ.TECHS, 'techs');
    checkTree(civ.CIVICS, 'civics');
    civ.TECHS.forEach(function (t) {
      if (!t.eureka || !t.eureka.desc) err('techs/' + t.id + ' 缺少尤里卡說明');
      else if (!(t.eureka.boost > 0 && t.eureka.boost < 1)) err('techs/' + t.id + ' 尤里卡比例不合法');
    });
    civ.CIVICS.forEach(function (c) {
      if (!c.inspiration || !c.inspiration.desc) err('civics/' + c.id + ' 缺少靈感說明');
      else if (!(c.inspiration.boost > 0 && c.inspiration.boost < 1)) err('civics/' + c.id + ' 靈感比例不合法');
    });
    // 解鎖引用必須存在於對應表
    var unlockTables = {
      units: 'units', buildings: 'buildings', improvements: 'improvements',
      districts: 'districts', wonders: 'wonders', governments: 'governments', policies: 'policies'
    };
    function checkUnlocks(src, label) {
      if (!src.unlocks) { err(label + '/' + src.id + ' 缺少 unlocks'); return; }
      Object.keys(src.unlocks).forEach(function (kind) {
        var tableName = unlockTables[kind];
        if (!tableName) { err(label + '/' + src.id + ' unlocks 種類不合法：' + kind); return; }
        (src.unlocks[kind] || []).forEach(function (id) {
          if (!civ.byId(tableName, id)) err(label + '/' + src.id + ' 解鎖不存在的' + kind + '：' + id);
        });
      });
    }
    civ.TECHS.forEach(function (t) { checkUnlocks(t, 'techs'); });
    civ.CIVICS.forEach(function (c) { checkUnlocks(c, 'civics'); });
    // 資源 / 改良
    civ.RESOURCES.forEach(function (r) {
      if (civ.RESOURCE_TYPES.indexOf(r.type) < 0) err('resources/' + r.id + ' type 不合法');
      if (!civ.improvementById(r.improvement)) err('resources/' + r.id + ' 改良不存在：' + r.improvement);
      if (r.techReveal && !civ.techById(r.techReveal)) err('resources/' + r.id + ' 揭露科技不存在：' + r.techReveal);
      (r.terrains || []).forEach(function (t) {
        if (!terrainIds[t] && !featureIds[t]) err('resources/' + r.id + ' 地形不存在：' + t);
      });
      (r.features || []).forEach(function (f) {
        if (!featureIds[f]) err('resources/' + r.id + ' 地貌不存在：' + f);
      });
    });
    civ.IMPROVEMENTS.forEach(function (imp) {
      if (imp.tech && !civ.techById(imp.tech)) err('improvements/' + imp.id + ' 科技不存在：' + imp.tech);
      if (imp.civic && !civ.civicById(imp.civic)) err('improvements/' + imp.id + ' 市政不存在：' + imp.civic);
      (imp.validTerrains || []).forEach(function (t) {
        if (!terrainIds[t]) err('improvements/' + imp.id + ' 地形不存在：' + t);
      });
      (imp.validFeatures || []).forEach(function (f) {
        if (!featureIds[f]) err('improvements/' + imp.id + ' 地貌不存在：' + f);
      });
    });
    // 單位
    civ.UNITS.forEach(function (u) {
      if (civ.UNIT_CLASSES.indexOf(u['class']) < 0) err('units/' + u.id + ' class 不合法：' + u['class']);
      if (['land', 'sea', 'air'].indexOf(u.domain) < 0) err('units/' + u.id + ' domain 不合法');
      if (u.tech && !civ.techById(u.tech)) err('units/' + u.id + ' 科技不存在：' + u.tech);
      if (u.civic && !civ.civicById(u.civic)) err('units/' + u.id + ' 市政不存在：' + u.civic);
      if (u.resource && !civ.resourceById(u.resource)) err('units/' + u.id + ' 資源不存在：' + u.resource);
      if (u.upgradeTo && !civ.unitById(u.upgradeTo)) err('units/' + u.id + ' 升級目標不存在：' + u.upgradeTo);
      if (u.uniqueTo && !civ.civById(u.uniqueTo)) err('units/' + u.id + ' 專屬文明不存在：' + u.uniqueTo);
      if (u.rangedStrength > 0 && u.range <= 0 && u.domain !== 'air') err('units/' + u.id + ' 遠程單位射程應大於 0');
      if (!(u.moves > 0)) err('units/' + u.id + ' 移動力應為正數');
    });
    // 建築 / 區域 / 奇觀
    civ.BUILDINGS.forEach(function (b) {
      if (b.district !== 'cityCenter' && !civ.districtById(b.district)) err('buildings/' + b.id + ' 區域不存在：' + b.district);
      if (b.tech && !civ.techById(b.tech)) err('buildings/' + b.id + ' 科技不存在：' + b.tech);
      if (b.civic && !civ.civicById(b.civic)) err('buildings/' + b.id + ' 市政不存在：' + b.civic);
      if (b.prereq && !civ.buildingById(b.prereq)) err('buildings/' + b.id + ' 前置建築不存在：' + b.prereq);
      if (b.uniqueTo && !civ.civById(b.uniqueTo)) err('buildings/' + b.id + ' 專屬文明不存在：' + b.uniqueTo);
      Object.keys(b.greatPersonPoints || {}).forEach(function (type) {
        if (!civ.byId('greatPeopleTypes', type)) err('buildings/' + b.id + ' 偉人類型不存在：' + type);
      });
    });
    civ.DISTRICTS.forEach(function (d) {
      if (d.tech && !civ.techById(d.tech)) err('districts/' + d.id + ' 科技不存在：' + d.tech);
      if (d.civic && !civ.civicById(d.civic)) err('districts/' + d.id + ' 市政不存在：' + d.civic);
      (d.adjacency || []).forEach(function (rule) {
        if (civ.YIELD_KEYS.indexOf(rule.yieldType) < 0) err('districts/' + d.id + ' 相鄰產出不合法：' + rule.yieldType);
        if (!(rule.amount > 0) || !(rule.per >= 1)) err('districts/' + d.id + ' 相鄰規則數值不合法');
      });
      ((d.placement && d.placement.terrains) || []).forEach(function (t) {
        if (!terrainIds[t]) err('districts/' + d.id + ' 放置地形不存在：' + t);
      });
    });
    civ.WONDERS.forEach(function (w) {
      if (w.tech && !civ.techById(w.tech)) err('wonders/' + w.id + ' 科技不存在：' + w.tech);
      if (w.civic && !civ.civicById(w.civic)) err('wonders/' + w.id + ' 市政不存在：' + w.civic);
      if (!w.tech && !w.civic) err('wonders/' + w.id + ' 應有科技或市政需求');
      if (!(w.cost > 0)) err('wonders/' + w.id + ' 成本應為正數');
    });
    // 政體 / 政策
    civ.GOVERNMENTS.forEach(function (g) {
      if (g.civic && !civ.civicById(g.civic)) err('governments/' + g.id + ' 市政不存在：' + g.civic);
      if (civ.policySlotsTotal(g.id) <= 0) err('governments/' + g.id + ' 政策槽總數應為正數');
      civ.POLICY_TYPES.forEach(function (t) {
        if (typeof g.slots[t] !== 'number' || g.slots[t] < 0) err('governments/' + g.id + ' 政策槽不合法：' + t);
      });
    });
    civ.POLICIES.forEach(function (p) {
      if (civ.POLICY_TYPES.indexOf(p.type) < 0) err('policies/' + p.id + ' type 不合法');
      if (!p.civic || !civ.civicById(p.civic)) err('policies/' + p.id + ' 市政不存在：' + p.civic);
    });
    // 文明
    civ.CIVS.forEach(function (c) {
      if (!c.leader) err('civs/' + c.id + ' 缺少領袖');
      if (!c.agenda) err('civs/' + c.id + ' 缺少議程');
      var uu = civ.unitById(c.uniqueUnit);
      if (!uu) err('civs/' + c.id + ' 專屬單位不存在：' + c.uniqueUnit);
      else if (uu.uniqueTo !== c.id) err('civs/' + c.id + ' 專屬單位 uniqueTo 不符');
      var ub = civ.buildingById(c.uniqueBuilding);
      if (!ub) err('civs/' + c.id + ' 專屬建築不存在：' + c.uniqueBuilding);
      else if (ub.uniqueTo !== c.id) err('civs/' + c.id + ' 專屬建築 uniqueTo 不符');
      if (!c.cities || c.cities.length < 10) err('civs/' + c.id + ' 城市名單少於 10 個');
      var seenCity = {};
      (c.cities || []).forEach(function (name) {
        if (seenCity[name]) err('civs/' + c.id + ' 城市名重複：' + name);
        seenCity[name] = true;
      });
      if (!c.traits || !c.traits.length) err('civs/' + c.id + ' 缺少文明特性');
      ((c.startBias && c.startBias.terrains) || []).forEach(function (t) {
        if (!terrainIds[t]) err('civs/' + c.id + ' 起始偏好地形不存在：' + t);
      });
      ((c.startBias && c.startBias.features) || []).forEach(function (f) {
        if (!featureIds[f]) err('civs/' + c.id + ' 起始偏好地貌不存在：' + f);
      });
    });
    // 城邦 / 宗教 / 信條
    civ.CITY_STATES.forEach(function (cs) {
      if (!civ.byId('cityStateTypes', cs.type)) err('cityStates/' + cs.id + ' 類型不存在：' + cs.type);
      if (!cs.suzerainBonus || !cs.suzerainBonus.desc) err('cityStates/' + cs.id + ' 缺少宗主加成');
    });
    civ.BELIEFS.forEach(function (b) {
      if (civ.BELIEF_CATEGORIES.indexOf(b.category) < 0) err('beliefs/' + b.id + ' 分類不合法');
    });
    civ.BELIEF_CATEGORIES.forEach(function (cat) {
      if (civ.beliefsByCategory(cat).length < 8) err('beliefs 分類 ' + cat + ' 數量不足');
    });
    // 偉人 / 晉升
    civ.GREAT_PEOPLE.forEach(function (gp) {
      if (!civ.byId('greatPeopleTypes', gp.type)) err('greatPeople/' + gp.id + ' 類型不存在：' + gp.type);
      if (!(gp.pointsCost > 0)) err('greatPeople/' + gp.id + ' 點數成本應為正數');
      if (!gp.effect || !gp.effect.desc) err('greatPeople/' + gp.id + ' 缺少效果說明');
    });
    civ.PROMOTION_CLASSES.forEach(function (cls) {
      var list = civ.PROMOTIONS[cls] || [];
      if (list.length < 7) err('promotions/' + cls + ' 晉升少於 7 個');
      var ids = {};
      list.forEach(function (p) { ids[p.id] = true; });
      list.forEach(function (p) {
        (p.prereqs || []).forEach(function (pre) {
          if (!ids[pre]) err('promotions/' + cls + '/' + p.id + ' 前置不在同樹：' + pre);
        });
      });
    });
    // 自然奇觀 / 難度 / 地圖 / 野蠻人
    civ.NATURAL_WONDERS.forEach(function (nw) {
      if (!(nw.tiles >= 1)) err('naturalWonders/' + nw.id + ' tiles 應至少 1');
    });
    civ.DIFFICULTIES.forEach(function (d) {
      if (!(d.aiYieldMultiplier > 0)) err('difficulties/' + d.id + ' AI 產出倍率不合法');
    });
    civ.MAP_SIZES.forEach(function (m) {
      if (!(m.width > 0 && m.height > 0 && m.players >= 2)) err('mapSizes/' + m.id + ' 尺寸不合法');
    });
    civ.BARBARIAN_CLANS.forEach(function (clan) {
      (clan.unitTypes || []).forEach(function (uid) {
        if (!civ.unitById(uid)) err('barbarianClans/' + clan.id + ' 單位不存在：' + uid);
      });
    });
    return errors;
  };
})();
