var KOS = globalThis.KOS || (globalThis.KOS = {});

/*
 * WhiskyBoss City — simulation core (pure logic, no DOM / localStorage).
 *
 * Model notes (all values are a teaching model, labelled 示意 in the UI):
 *  - One tick = one month. Year starts at 2026, month 0 = 2026 年 1 月.
 *  - Road access uses Chebyshev distance: a zone tile must have a road
 *    within distance 2 (i.e. in the 5x5 neighbourhood) to develop.
 *  - Power and water propagate by BFS from plants / pumps through
 *    conductive tiles (roads, zones, buildings and parks). Grass, forest,
 *    water and rubble do not conduct, so a district cut off by empty land
 *    stays dark even when total capacity is sufficient. Capacity is
 *    allocated in BFS order (nearest tiles first).
 *  - Deterministic: every random decision draws from a mulberry32 RNG
 *    whose state lives on the city object and is serialized, so the same
 *    seed + same actions always replay identically.
 */
(function () {
  'use strict';

  /* ---------------------------------------------------------- helpers */

  function clamp(v, lo, hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  function clampInt(v, lo, hi) {
    return Math.round(clamp(v, lo, hi));
  }

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function numOr(v, fallback) {
    return isNum(v) ? v : fallback;
  }

  function intOr(v, fallback) {
    return isNum(v) ? Math.round(v) : fallback;
  }

  /* Deterministic 2D hash -> small int, used for render variants so that
   * terrain variety does not consume the simulation RNG stream. */
  function hash2(x, y, seed) {
    var h = Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263) ^
      Math.imul(seed | 0, 974634211);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return (h ^ (h >>> 16)) >>> 0;
  }

  /* mulberry32 step. The state is a uint32 stored on the city so that
   * serialize/deserialize continues the exact same random stream. */
  function nextRandom(city) {
    city.rngState = (city.rngState + 0x6D2B79F5) >>> 0;
    var t = city.rngState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function randInt(city, lo, hi) {
    return lo + Math.floor(nextRandom(city) * (hi - lo + 1));
  }

  function chance(city, p) {
    return nextRandom(city) < p;
  }

  /* Standalone RNG for terrain generation only; terrain must not depend
   * on how many random draws gameplay has made. */
  function makeRng(seed) {
    var state = (seed >>> 0) || 1;
    return function () {
      state = (state + 0x6D2B79F5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ------------------------------------------------------ tile kinds */

  var KINDS = [
    'grass', 'water', 'forest', 'road',
    'zoneR', 'zoneC', 'zoneI',
    'powerCoal', 'powerWind', 'powerSolar', 'waterPump',
    'police', 'fire', 'hospital', 'school', 'park', 'rubble'
  ];

  var KIND_INDEX = {};
  for (var ki = 0; ki < KINDS.length; ki++) KIND_INDEX[KINDS[ki]] = ki;

  /* ------------------------------------------------------------ tools */

  var TOOLS = [
    {
      id: 'inspect', name: '檢視', icon: '🔍', cost: 0,
      desc: '點選地塊查看種類、人口、電力與地價等資訊。'
    },
    {
      id: 'road', name: '道路', icon: '🛣️', cost: 10,
      desc: '鋪設道路。分區需要距離 2 格內有道路才能發展，道路也傳導電力與自來水。'
    },
    {
      id: 'zoneR', name: '住宅區', icon: '🏠', cost: 5,
      desc: '劃設住宅區。需要電力、自來水與道路通達，居民才會遷入。'
    },
    {
      id: 'zoneC', name: '商業區', icon: '🏬', cost: 5,
      desc: '劃設商業區。人口越多，商店與辦公室的需求越高。'
    },
    {
      id: 'zoneI', name: '工業區', icon: '🏭', cost: 5,
      desc: '劃設工業區。提供大量工作機會，但會帶來污染。'
    },
    {
      id: 'powerCoal', name: '燃煤電廠', icon: '⚡', cost: 3000,
      desc: '發電量大、維護費高，且造成嚴重空氣污染。'
    },
    {
      id: 'powerWind', name: '風力發電', icon: '🌬️', cost: 1200,
      desc: '零污染的小型發電設施，適合社區供電。'
    },
    {
      id: 'powerSolar', name: '太陽能電廠', icon: '☀️', cost: 2000,
      desc: '零污染的中型發電設施，維護費適中。'
    },
    {
      id: 'waterPump', name: '抽水站', icon: '💧', cost: 800,
      desc: '供應自來水。建在水邊（相鄰水域）時供水量增加 50%。'
    },
    {
      id: 'police', name: '警察局', icon: '🚓', cost: 500,
      desc: '提升周邊治安與地價，覆蓋半徑隨經費調整。'
    },
    {
      id: 'fire', name: '消防局', icon: '🚒', cost: 500,
      desc: '降低周邊火災蔓延機率並加速滅火（示意）。'
    },
    {
      id: 'hospital', name: '醫院', icon: '🏥', cost: 1000,
      desc: '提供醫療覆蓋，提升市民幸福感與地價。'
    },
    {
      id: 'school', name: '學校', icon: '🏫', cost: 600,
      desc: '提供教育覆蓋，吸引家庭遷入並提升地價。'
    },
    {
      id: 'park', name: '公園', icon: '🌳', cost: 100,
      desc: '吸收污染、提升周邊地價與幸福感。'
    },
    {
      id: 'trees', name: '植樹', icon: '🌲', cost: 20,
      desc: '在草地上植樹成林，吸收污染並美化環境。'
    },
    {
      id: 'bulldoze', name: '拆除', icon: '🚜', cost: 5,
      desc: '拆除地塊上的建築或分區，恢復為草地。水域無法拆除。'
    }
  ];

  var TOOL_BY_ID = {};
  for (var ti = 0; ti < TOOLS.length; ti++) TOOL_BY_ID[TOOLS[ti].id] = TOOLS[ti];

  /* -------------------------------------------------------- buildings */

  /* cost = build cost per tile, upkeep = monthly maintenance per tile.
   * powerUse / waterUse are the fixed draw for non-zone tiles; zones draw
   * by development level from the tables further below. */
  var BUILDINGS = {
    grass: {
      name: '草地', cost: 0, upkeep: 0,
      powerUse: 0, waterUse: 0, pollution: 0, jobs: 0
    },
    water: {
      name: '水域', cost: 0, upkeep: 0,
      powerUse: 0, waterUse: 0, pollution: 0, jobs: 0
    },
    forest: {
      name: '森林', cost: 20, upkeep: 0,
      powerUse: 0, waterUse: 0, pollution: -6, jobs: 0
    },
    road: {
      name: '道路', cost: 10, upkeep: 1,
      powerUse: 0, waterUse: 0, pollution: 1, jobs: 0
    },
    zoneR: {
      name: '住宅區', cost: 5, upkeep: 0,
      powerUse: 0, waterUse: 0, pollution: 0, jobs: 0
    },
    zoneC: {
      name: '商業區', cost: 5, upkeep: 0,
      powerUse: 0, waterUse: 0, pollution: 2, jobs: 0
    },
    zoneI: {
      name: '工業區', cost: 5, upkeep: 0,
      powerUse: 0, waterUse: 0, pollution: 18, jobs: 0
    },
    powerCoal: {
      name: '燃煤電廠', cost: 3000, upkeep: 150,
      powerOutput: 220, powerUse: 0, waterUse: 3,
      pollution: 85, jobs: 20
    },
    powerWind: {
      name: '風力發電', cost: 1200, upkeep: 40,
      powerOutput: 45, powerUse: 0, waterUse: 0,
      pollution: 0, jobs: 4
    },
    powerSolar: {
      name: '太陽能電廠', cost: 2000, upkeep: 70,
      powerOutput: 90, powerUse: 0, waterUse: 0,
      pollution: 0, jobs: 8
    },
    waterPump: {
      name: '抽水站', cost: 800, upkeep: 50,
      waterOutput: 110, waterBonusOutput: 165,
      powerUse: 3, waterUse: 0, pollution: 0, jobs: 6
    },
    police: {
      name: '警察局', cost: 500, upkeep: 80,
      radius: 10, powerUse: 2, waterUse: 1,
      pollution: 0, jobs: 12
    },
    fire: {
      name: '消防局', cost: 500, upkeep: 80,
      radius: 10, powerUse: 2, waterUse: 2,
      pollution: 0, jobs: 12
    },
    hospital: {
      name: '醫院', cost: 1000, upkeep: 150,
      radius: 12, powerUse: 5, waterUse: 3,
      pollution: 1, jobs: 30
    },
    school: {
      name: '學校', cost: 600, upkeep: 90,
      radius: 9, powerUse: 3, waterUse: 2,
      pollution: 0, jobs: 18
    },
    park: {
      name: '公園', cost: 100, upkeep: 6,
      radius: 6, powerUse: 0, waterUse: 1,
      pollution: -10, jobs: 2
    },
    rubble: {
      name: '廢墟', cost: 0, upkeep: 0,
      powerUse: 0, waterUse: 0, pollution: 3, jobs: 0
    }
  };

  /* Development capacity per zone level (index = level 0..3).
   * zoneR capacity counts residents, zoneC / zoneI count jobs. */
  var ZONE_CAPACITY = {
    zoneR: [0, 20, 60, 150],
    zoneC: [0, 15, 40, 100],
    zoneI: [0, 25, 60, 120]
  };

  /* Utility draw per zone level. Level 0 (zoned but empty) still draws a
   * little so that `powered` / `watered` report whether the empty lot is
   * serviced and therefore able to develop. */
  var ZONE_POWER_USE = {
    zoneR: [1, 1, 3, 6],
    zoneC: [1, 2, 4, 8],
    zoneI: [1, 3, 6, 10]
  };
  var ZONE_WATER_USE = {
    zoneR: [1, 1, 2, 4],
    zoneC: [1, 1, 2, 3],
    zoneI: [1, 2, 3, 5]
  };

  /* Pollution emitted per zone level before diffusion. */
  var ZONE_POLLUTION = {
    zoneR: [0, 1, 2, 4],
    zoneC: [0, 2, 5, 9],
    zoneI: [0, 18, 40, 70]
  };

  var ZONE_KINDS = { zoneR: true, zoneC: true, zoneI: true };
  var POWER_KINDS = { powerCoal: true, powerWind: true, powerSolar: true };
  var SERVICE_KINDS = {
    police: 'police', fire: 'fire', hospital: 'health', school: 'education'
  };

  function isZone(kind) { return !!ZONE_KINDS[kind]; }
  function isPowerPlant(kind) { return !!POWER_KINDS[kind]; }
  function isService(kind) { return !!SERVICE_KINDS[kind]; }

  /* Tiles that carry the power grid / water pipes. */
  function isConductive(kind) {
    return kind === 'road' || isZone(kind) || isPowerPlant(kind) ||
      kind === 'waterPump' || isService(kind) || kind === 'park';
  }

  function isFlammable(tile) {
    if (tile.kind === 'forest' || tile.kind === 'park') return true;
    if (isZone(tile.kind)) return tile.level > 0;
    return isService(tile.kind) || isPowerPlant(tile.kind) ||
      tile.kind === 'waterPump';
  }

  function isDeveloped(tile) {
    return isZone(tile.kind) && tile.level > 0;
  }

  function tileName(kind) {
    var b = BUILDINGS[kind];
    return b ? b.name : kind;
  }

  function powerUseOf(tile) {
    if (isZone(tile.kind)) return ZONE_POWER_USE[tile.kind][tile.level] || 0;
    var b = BUILDINGS[tile.kind];
    return b ? (b.powerUse || 0) : 0;
  }

  function waterUseOf(tile) {
    if (isZone(tile.kind)) return ZONE_WATER_USE[tile.kind][tile.level] || 0;
    var b = BUILDINGS[tile.kind];
    return b ? (b.waterUse || 0) : 0;
  }

  function capacityOf(tile) {
    if (!isZone(tile.kind)) return 0;
    return ZONE_CAPACITY[tile.kind][tile.level] || 0;
  }

  /* Effective capacity after land-value adjustment: desirable land fills
   * denser. Level-1 lots always keep at least a few occupants. */
  function effectiveCapacity(tile) {
    var cap = capacityOf(tile);
    if (cap === 0) return 0;
    var factor = 0.65 + 0.35 * (clamp(tile.landValue, 0, 100) / 100);
    return Math.max(4, Math.round(cap * factor));
  }

  /* ---------------------------------------------------------- terrain */

  /* Value noise: random coarse grid, smoothstep bilinear sampling. */
  function makeNoiseField(w, h, seed, cell) {
    var rng = makeRng(seed);
    var gw = Math.ceil(w / cell) + 2;
    var gh = Math.ceil(h / cell) + 2;
    var grid = new Array(gw * gh);
    var i, x, y;
    for (i = 0; i < grid.length; i++) grid[i] = rng();
    var field = new Array(w * h);
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        var fx = x / cell;
        var fy = y / cell;
        var x0 = Math.floor(fx);
        var y0 = Math.floor(fy);
        var tx = fx - x0;
        var ty = fy - y0;
        tx = tx * tx * (3 - 2 * tx);
        ty = ty * ty * (3 - 2 * ty);
        var a = grid[y0 * gw + x0];
        var b = grid[y0 * gw + x0 + 1];
        var c = grid[(y0 + 1) * gw + x0];
        var d = grid[(y0 + 1) * gw + x0 + 1];
        var top = a + (b - a) * tx;
        var bottom = c + (d - c) * tx;
        field[y * w + x] = top + (bottom - top) * ty;
      }
    }
    return field;
  }

  function blendNoise(w, h, seed) {
    var coarse = makeNoiseField(w, h, seed, 16);
    var medium = makeNoiseField(w, h, seed + 1013, 8);
    var fine = makeNoiseField(w, h, seed + 2027, 4);
    var out = new Array(w * h);
    var min = Infinity;
    var max = -Infinity;
    var i, v;
    for (i = 0; i < out.length; i++) {
      v = coarse[i] * 0.55 + medium[i] * 0.30 + fine[i] * 0.15;
      out[i] = v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    var span = (max - min) || 1;
    for (i = 0; i < out.length; i++) out[i] = (out[i] - min) / span;
    return out;
  }

  function makeTile(kind, variant) {
    return {
      kind: kind,
      level: 0,
      pop: 0,
      jobs: 0,
      powered: false,
      watered: false,
      pollution: 0,
      landValue: 0,
      traffic: 0,
      burning: 0,
      flooded: false,
      variant: variant | 0
    };
  }

  /* Terrain from seed. Water and forest shares are chosen by quantile of
   * the noise field, which guarantees roughly 9% water and 18% forest of
   * the remaining land on every seed — mostly buildable, never a swamp
   * or a desert. Low noise = lake / river basins, so water is contiguous. */
  function generateTerrain(w, h, seed) {
    var n = w * h;
    var elevation = blendNoise(w, h, seed * 7919 + 17);
    var moisture = blendNoise(w, h, seed * 104729 + 555);
    var order = new Array(n);
    var i, x, y;
    for (i = 0; i < n; i++) order[i] = i;
    order.sort(function (a, b) { return elevation[a] - elevation[b]; });
    var waterCount = Math.round(n * 0.09);
    var isWater = new Array(n);
    for (i = 0; i < n; i++) isWater[i] = false;
    for (i = 0; i < waterCount; i++) isWater[order[i]] = true;

    var land = [];
    for (i = 0; i < n; i++) if (!isWater[i]) land.push(i);
    land.sort(function (a, b) { return moisture[b] - moisture[a]; });
    var forestCount = Math.round(land.length * 0.18);
    var isForest = new Array(n);
    for (i = 0; i < n; i++) isForest[i] = false;
    for (i = 0; i < forestCount; i++) isForest[land[i]] = true;

    var tiles = new Array(n);
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        i = y * w + x;
        var kind = isWater[i] ? 'water' : (isForest[i] ? 'forest' : 'grass');
        tiles[i] = makeTile(kind, hash2(x, y, seed) % 8);
      }
    }
    return tiles;
  }

  /* ----------------------------------------------------- city object */

  function emptyBudget() {
    return {
      incomeRes: 0, incomeCom: 0, incomeInd: 0, incomeTotal: 0,
      expPower: 0, expWater: 0, expPolice: 0, expFire: 0,
      expHealth: 0, expEducation: 0, expTransport: 0, expLoans: 0,
      expTotal: 0, net: 0
    };
  }

  function emptyHistory() {
    return {
      month: [], population: [], funds: [], jobs: [],
      demandR: [], demandC: [], demandI: []
    };
  }

  function defaultFunding() {
    return { police: 1, fire: 1, health: 1, education: 1, transport: 1 };
  }

  function makeCityShell(name, w, h, seed) {
    var city = {
      name: name,
      w: w,
      h: h,
      seed: seed,
      tiles: [],
      funds: 20000,
      population: 0,
      jobs: 0,
      workforce: 0,
      unemployment: 0,
      month: 0,
      taxRate: 0.09,
      funding: defaultFunding(),
      loans: [],
      demand: { r: 0, c: 0, i: 0 },
      budget: emptyBudget(),
      history: emptyHistory(),
      messages: [],
      powerCapacity: 0,
      powerUsed: 0,
      waterCapacity: 0,
      waterUsed: 0,
      avgLandValue: 0,
      avgPollution: 0,
      happiness: 50,
      coverage: { police: 0, fire: 0, health: 0, education: 0 },
      rngState: (Math.imul(seed | 0, 2654435761) >>> 0) || 1,
      /* Derived counters, refreshed by recompute(). */
      developedTiles: 0,
      roadTiles: 0,
      zonedTiles: { r: 0, c: 0, i: 0 },
      comJobs: 0,
      indJobs: 0,
      serviceJobs: 0,
      poweredTiles: 0,
      wateredTiles: 0,
      maxTraffic: 0,
      avgTraffic: 0,
      /* Internal scratch state (not serialized). */
      _roadDist: [],
      _cov: { police: [], fire: [], health: [], education: [], park: [] },
      _congestion: [],
      _upkeep: null,
      _floodTicks: 0,
      _disasterLog: []
    };
    attachMethods(city);
    return city;
  }

  function attachMethods(city) {
    city.tileAt = function (x, y) {
      if (!city.inBounds(x, y)) return null;
      return city.tiles[y * city.w + x];
    };
    city.inBounds = function (x, y) {
      return isNum(x) && isNum(y) &&
        Math.floor(x) === x && Math.floor(y) === y &&
        x >= 0 && y >= 0 && x < city.w && y < city.h;
    };
    city.apply = function (x, y, toolId) { return applyTool(city, x, y, toolId); };
    city.tick = function () { return tickCity(city); };
    city.takeLoan = function (amount) { return takeLoan(city, amount); };
    city.setTax = function (rate) {
      city.taxRate = clamp(numOr(rate, city.taxRate), 0, 0.25);
      return city.taxRate;
    };
    city.setFunding = function (service, value) {
      if (!Object.prototype.hasOwnProperty.call(city.funding, service)) {
        return null;
      }
      city.funding[service] = clamp(numOr(value, city.funding[service]), 0, 1.5);
      recompute(city);
      return city.funding[service];
    };
    city.triggerDisaster = function (type) { return triggerDisaster(city, type); };
    city.summary = function () { return summarize(city); };
  }

  function createCity(opts) {
    opts = opts || {};
    var w = clampInt(intOr(opts.w, 64), 16, 128);
    var h = clampInt(intOr(opts.h, 64), 16, 128);
    var seed = intOr(opts.seed, 1);
    var name = (typeof opts.name === 'string' && opts.name.trim())
      ? opts.name.trim() : '新城市';
    var city = makeCityShell(name, w, h, seed);
    city.funds = Math.round(numOr(opts.funds, 20000));
    if (isNum(opts.taxRate)) city.taxRate = clamp(opts.taxRate, 0, 0.25);
    city.tiles = generateTerrain(w, h, seed);
    recompute(city);
    city.messages = advisorMessages(city);
    return city;
  }

  function yearOf(city) {
    return 2026 + Math.floor(city.month / 12);
  }

  function monthOfYear(city) {
    return (city.month % 12) + 1;
  }

  function loanBalance(city) {
    var total = 0;
    for (var i = 0; i < city.loans.length; i++) total += city.loans[i].balance;
    return Math.round(total);
  }

  function summarize(city) {
    return {
      name: city.name,
      population: city.population,
      jobs: city.jobs,
      workforce: city.workforce,
      funds: city.funds,
      month: city.month,
      year: yearOf(city),
      monthOfYear: monthOfYear(city),
      taxRate: city.taxRate,
      funding: {
        police: city.funding.police,
        fire: city.funding.fire,
        health: city.funding.health,
        education: city.funding.education,
        transport: city.funding.transport
      },
      demand: { r: city.demand.r, c: city.demand.c, i: city.demand.i },
      budget: city.budget,
      happiness: city.happiness,
      powerCapacity: city.powerCapacity,
      powerUsed: city.powerUsed,
      waterCapacity: city.waterCapacity,
      waterUsed: city.waterUsed,
      coverage: {
        police: city.coverage.police,
        fire: city.coverage.fire,
        health: city.coverage.health,
        education: city.coverage.education
      },
      avgPollution: city.avgPollution,
      avgLandValue: city.avgLandValue,
      unemployment: city.unemployment,
      loanBalance: loanBalance(city),
      developedTiles: city.developedTiles,
      roadTiles: city.roadTiles
    };
  }

  /* ------------------------------------------------------------ apply */

  function describeTile(city, x, y) {
    var tile = city.tileAt(x, y);
    if (!tile) return '超出城市範圍。';
    var parts = [];
    parts.push(tileName(tile.kind) + '（' + x + ', ' + y + '）');
    if (isZone(tile.kind)) {
      if (tile.level === 0) {
        parts.push('尚未開發');
      } else {
        parts.push('發展等級 ' + tile.level);
      }
      if (tile.kind === 'zoneR') parts.push('居民 ' + tile.pop + ' 人');
      else parts.push('工作機會 ' + tile.jobs + ' 個');
      parts.push(tile.powered ? '有電力' : '無電力');
      parts.push(tile.watered ? '有自來水' : '無自來水');
      var dist = city._roadDist[y * city.w + x];
      parts.push(dist !== undefined && dist <= 2 ? '道路通達' : '距離道路太遠');
    } else if (isPowerPlant(tile.kind)) {
      parts.push('發電量 ' + BUILDINGS[tile.kind].powerOutput);
      parts.push('員工 ' + tile.jobs + ' 人');
    } else if (tile.kind === 'waterPump') {
      parts.push('供水量 ' + pumpOutput(city, x, y));
      parts.push(pumpAdjacentToWater(city, x, y)
        ? '鄰水加成生效中' : '未鄰水，建在水邊可增加供水');
    } else if (isService(tile.kind) || tile.kind === 'park') {
      parts.push('服務半徑 ' + BUILDINGS[tile.kind].radius + ' 格');
      parts.push(tile.powered ? '有電力' : '無電力，服務效果降低');
      parts.push('員工 ' + tile.jobs + ' 人');
    } else if (tile.kind === 'road') {
      parts.push('交通壅塞 ' + Math.round(tile.traffic) + ' / 100');
    }
    if (tile.burning > 0) parts.push('🔥 燃燒中（示意）');
    if (tile.flooded) parts.push('🌊 淹水中（示意）');
    parts.push('地價 ' + Math.round(tile.landValue));
    parts.push('污染 ' + Math.round(tile.pollution));
    return parts.join('；') + '。';
  }

  function pumpAdjacentToWater(city, x, y) {
    var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (var i = 0; i < dirs.length; i++) {
      var t = city.tileAt(x + dirs[i][0], y + dirs[i][1]);
      if (t && t.kind === 'water') return true;
    }
    return false;
  }

  function pumpOutput(city, x, y) {
    var b = BUILDINGS.waterPump;
    return pumpAdjacentToWater(city, x, y) ? b.waterBonusOutput : b.waterOutput;
  }

  /* Placement rules:
   *  - nothing may be built on water, and water cannot be bulldozed;
   *  - roads, zones and buildings replace grass / forest / rubble;
   *  - a zone may overwrite another still-empty (level 0) zone, so the
   *    player can repaint zoning without bulldozing first;
   *  - anything else already built must be bulldozed first. */
  function placementError(tile, toolId) {
    if (tile.kind === 'water') return '無法在水域上建造。';
    if (toolId === 'trees') {
      return tile.kind === 'grass' ? null : '只能在草地上植樹。';
    }
    if (tile.kind === 'grass' || tile.kind === 'forest' ||
        tile.kind === 'rubble') {
      return null;
    }
    if (isZone(toolId) && isZone(tile.kind) && tile.level === 0) return null;
    if (tile.kind === toolId) return '這裡已經是' + tileName(tile.kind) + '了。';
    return '這裡已有' + tileName(tile.kind) + '，請先拆除再建造。';
  }

  function applyTool(city, x, y, toolId) {
    var tool = TOOL_BY_ID[toolId];
    if (!tool) return { ok: false, msg: '未知工具：' + toolId };
    if (!city.inBounds(x, y)) return { ok: false, msg: '超出城市範圍。' };
    var idx = y * city.w + x;
    var tile = city.tiles[idx];

    if (toolId === 'inspect') {
      return { ok: true, msg: describeTile(city, x, y) };
    }

    if (toolId === 'bulldoze') {
      if (tile.kind === 'water') return { ok: false, msg: '水域無法拆除。' };
      if (tile.kind === 'grass') return { ok: false, msg: '這裡是空地，無需拆除。' };
      if (city.funds < tool.cost) {
        return { ok: false, msg: '資金不足，拆除需要 $' + tool.cost + '。' };
      }
      var wasName = tileName(tile.kind);
      city.funds -= tool.cost;
      city.tiles[idx] = makeTile('grass', randInt(city, 0, 7));
      recompute(city);
      return { ok: true, msg: '已拆除' + wasName + '，花費 $' + tool.cost + '。' };
    }

    var err = placementError(tile, toolId);
    if (err) return { ok: false, msg: err };
    if (city.funds < tool.cost) {
      return {
        ok: false,
        msg: '資金不足，' + tool.name + '需要 $' + tool.cost +
          '，目前資金 $' + city.funds + '。'
      };
    }

    city.funds -= tool.cost;
    var kind = toolId === 'trees' ? 'forest' : toolId;
    city.tiles[idx] = makeTile(kind, randInt(city, 0, 7));
    recompute(city);

    var msg;
    if (isZone(kind)) {
      msg = '已劃設' + tool.name + '，花費 $' + tool.cost +
        '。接通電力、自來水與道路後將開始發展。';
    } else if (kind === 'waterPump') {
      msg = pumpAdjacentToWater(city, x, y)
        ? '抽水站已建造並鄰水，供水量 ' + BUILDINGS.waterPump.waterBonusOutput + '。'
        : '抽水站已建造，供水量 ' + BUILDINGS.waterPump.waterOutput +
          '（建在水邊可提升至 ' + BUILDINGS.waterPump.waterBonusOutput + '）。';
    } else if (isPowerPlant(kind)) {
      msg = tool.name + '已建造，發電量 ' + BUILDINGS[kind].powerOutput +
        '，花費 $' + tool.cost + '。';
    } else {
      msg = tool.name + '已建造，花費 $' + tool.cost + '。';
    }
    return { ok: true, msg: msg };
  }

  /* -------------------------------------------------------- recompute */

  var DIRS4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];

  /* BFS from every source through conductive tiles, allocating capacity
   * in visit order (nearest first, ties broken by tile index so the
   * result is deterministic). `flag` is 'powered' or 'watered'. */
  function propagateUtility(city, sources, capacity, useOf, flag) {
    var w = city.w;
    var h = city.h;
    var n = w * h;
    var visited = new Array(n);
    var order = [];
    var queue = [];
    var i, idx, x, y, d;
    for (i = 0; i < n; i++) {
      visited[i] = false;
      city.tiles[i][flag] = false;
    }
    sources.sort(function (a, b) { return a - b; });
    for (i = 0; i < sources.length; i++) {
      if (!visited[sources[i]]) {
        visited[sources[i]] = true;
        queue.push(sources[i]);
      }
    }
    var head = 0;
    while (head < queue.length) {
      idx = queue[head++];
      order.push(idx);
      x = idx % w;
      y = Math.floor(idx / w);
      for (d = 0; d < 4; d++) {
        var nx = x + DIRS4[d][0];
        var ny = y + DIRS4[d][1];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        var nIdx = ny * w + nx;
        if (visited[nIdx]) continue;
        if (!isConductive(city.tiles[nIdx].kind)) continue;
        visited[nIdx] = true;
        queue.push(nIdx);
      }
    }
    var remaining = capacity;
    var used = 0;
    for (i = 0; i < order.length; i++) {
      idx = order[i];
      var need = useOf(city.tiles[idx]);
      if (need <= remaining) {
        city.tiles[idx][flag] = true;
        remaining -= need;
        used += need;
      }
    }
    return used;
  }

  function computeUtilities(city) {
    var powerSources = [];
    var waterSources = [];
    var powerCapacity = 0;
    var waterCapacity = 0;
    for (var y = 0; y < city.h; y++) {
      for (var x = 0; x < city.w; x++) {
        var idx = y * city.w + x;
        var tile = city.tiles[idx];
        if (isPowerPlant(tile.kind)) {
          powerSources.push(idx);
          if (tile.burning === 0) {
            powerCapacity += BUILDINGS[tile.kind].powerOutput;
          }
        } else if (tile.kind === 'waterPump') {
          waterSources.push(idx);
          if (tile.burning === 0) waterCapacity += pumpOutput(city, x, y);
        }
      }
    }
    city.powerCapacity = powerCapacity;
    city.waterCapacity = waterCapacity;
    city.powerUsed = propagateUtility(
      city, powerSources, powerCapacity, powerUseOf, 'powered');
    city.waterUsed = propagateUtility(
      city, waterSources, waterCapacity, waterUseOf, 'watered');
    /* A plant is trivially powered by itself and a pump by its own
     * output, even when the wider grid is overloaded. */
    var i;
    for (i = 0; i < powerSources.length; i++) {
      city.tiles[powerSources[i]].powered = true;
    }
    for (i = 0; i < waterSources.length; i++) {
      city.tiles[waterSources[i]].watered = true;
    }
  }

  /* Chebyshev distance to the nearest road, capped at 3 (3 = "far").
   * Zones need distance <= 2 to develop. */
  function computeRoadAccess(city) {
    var w = city.w;
    var h = city.h;
    var n = w * h;
    var dist = new Array(n);
    var queue = [];
    var i, idx, x, y, dx, dy;
    for (i = 0; i < n; i++) {
      if (city.tiles[i].kind === 'road') {
        dist[i] = 0;
        queue.push(i);
      } else {
        dist[i] = 99;
      }
    }
    var head = 0;
    while (head < queue.length) {
      idx = queue[head++];
      if (dist[idx] >= 3) continue;
      x = idx % w;
      y = Math.floor(idx / w);
      for (dy = -1; dy <= 1; dy++) {
        for (dx = -1; dx <= 1; dx++) {
          var nx = x + dx;
          var ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          var nIdx = ny * w + nx;
          if (dist[nIdx] > dist[idx] + 1) {
            dist[nIdx] = dist[idx] + 1;
            queue.push(nIdx);
          }
        }
      }
    }
    city._roadDist = dist;
  }

  /* Service coverage strength per tile (0..1, fading with distance).
   * Effective radius scales with sqrt(funding) and is reduced when the
   * building lacks power or water. Parks use the same machinery. */
  function computeCoverage(city) {
    var w = city.w;
    var h = city.h;
    var n = w * h;
    var cov = {
      police: new Array(n), fire: new Array(n), health: new Array(n),
      education: new Array(n), park: new Array(n)
    };
    var key, i;
    for (key in cov) {
      for (i = 0; i < n; i++) cov[key][i] = 0;
    }
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var tile = city.tiles[y * w + x];
        var serviceKey = SERVICE_KINDS[tile.kind] ||
          (tile.kind === 'park' ? 'park' : null);
        if (!serviceKey || tile.burning > 0) continue;
        var funding = serviceKey === 'park' ? 1 : city.funding[serviceKey];
        if (funding <= 0) continue;
        var factor = Math.sqrt(funding);
        if (!tile.powered) factor *= 0.6;
        if (!tile.watered) factor *= 0.8;
        var radius = BUILDINGS[tile.kind].radius * factor;
        if (radius < 0.5) continue;
        var r = Math.ceil(radius);
        var field = cov[serviceKey];
        for (var dy = -r; dy <= r; dy++) {
          for (var dx = -r; dx <= r; dx++) {
            var nx = x + dx;
            var ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            var d = Math.sqrt(dx * dx + dy * dy);
            if (d > radius) continue;
            var strength = 1 - d / (radius + 1);
            var nIdx = ny * w + nx;
            if (strength > field[nIdx]) field[nIdx] = strength;
          }
        }
      }
    }
    city._cov = cov;
  }

  /* Trips from developed zones are distributed over road tiles within
   * Chebyshev radius 4, weighted by 1/(1+distance). Congestion compares
   * the resulting load with road capacity, which transport funding
   * raises (funding 0 -> 60, 1 -> 150, 1.5 -> 195). */
  function computeTraffic(city) {
    var w = city.w;
    var h = city.h;
    var n = w * h;
    var load = new Array(n);
    var i, x, y, dx, dy;
    for (i = 0; i < n; i++) {
      load[i] = 0;
      city.tiles[i].traffic = 0;
    }
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        var tile = city.tiles[y * w + x];
        if (!isDeveloped(tile)) continue;
        var trips = (tile.pop + tile.jobs) * 0.6;
        if (trips <= 0) continue;
        var roads = [];
        var weightSum = 0;
        for (dy = -4; dy <= 4; dy++) {
          for (dx = -4; dx <= 4; dx++) {
            var nx = x + dx;
            var ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            var nIdx = ny * w + nx;
            if (city.tiles[nIdx].kind !== 'road') continue;
            var dist = Math.max(Math.abs(dx), Math.abs(dy));
            var weight = 1 / (1 + dist);
            roads.push([nIdx, weight]);
            weightSum += weight;
          }
        }
        if (!roads.length || weightSum <= 0) continue;
        for (i = 0; i < roads.length; i++) {
          load[roads[i][0]] += trips * roads[i][1] / weightSum;
        }
      }
    }
    var capacity = 60 + 90 * city.funding.transport;
    var roadCount = 0;
    var trafficSum = 0;
    var maxTraffic = 0;
    for (i = 0; i < n; i++) {
      if (city.tiles[i].kind !== 'road') continue;
      var congestion = clamp(load[i] / capacity * 100, 0, 100);
      city.tiles[i].traffic = congestion;
      roadCount++;
      trafficSum += congestion;
      if (congestion > maxTraffic) maxTraffic = congestion;
    }
    city.roadTiles = roadCount;
    city.avgTraffic = roadCount ? trafficSum / roadCount : 0;
    city.maxTraffic = maxTraffic;

    /* Nearby congestion felt by non-road tiles (for land value),
     * stamped outward from each road tile. */
    var felt = new Array(n);
    for (i = 0; i < n; i++) felt[i] = 0;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        var roadTraffic = city.tiles[y * w + x].traffic;
        if (roadTraffic <= 0) continue;
        for (dy = -2; dy <= 2; dy++) {
          for (dx = -2; dx <= 2; dx++) {
            var mx = x + dx;
            var my = y + dy;
            if (mx < 0 || my < 0 || mx >= w || my >= h) continue;
            var mIdx = my * w + mx;
            if (roadTraffic > felt[mIdx]) felt[mIdx] = roadTraffic;
          }
        }
      }
    }
    city._congestion = felt;
  }

  /* Pollution sources diffuse over the grid in a few blur passes;
   * forest and park tiles then scrub their neighbourhood. */
  function computePollution(city) {
    var w = city.w;
    var h = city.h;
    var n = w * h;
    var field = new Array(n);
    var i, x, y, dx, dy;
    for (i = 0; i < n; i++) {
      var tile = city.tiles[i];
      var source = 0;
      if (isZone(tile.kind)) {
        source = ZONE_POLLUTION[tile.kind][tile.level] || 0;
      } else if (tile.kind === 'powerCoal') {
        source = BUILDINGS.powerCoal.pollution;
      } else if (tile.kind === 'road') {
        source = tile.traffic * 0.08;
      } else if (tile.kind === 'rubble') {
        source = 4;
      } else if (tile.kind === 'hospital') {
        source = 2;
      }
      if (tile.burning > 0) source += 30;
      field[i] = source;
    }
    var pass, next;
    for (pass = 0; pass < 3; pass++) {
      next = new Array(n);
      for (y = 0; y < h; y++) {
        for (x = 0; x < w; x++) {
          var total = 0;
          var count = 0;
          for (dy = -1; dy <= 1; dy++) {
            for (dx = -1; dx <= 1; dx++) {
              var nx = x + dx;
              var ny = y + dy;
              if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
              total += field[ny * w + nx];
              count++;
            }
          }
          var idx = y * w + x;
          next[idx] = field[idx] * 0.72 + (total / count) * 0.28;
        }
      }
      field = next;
    }
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        var kind = city.tiles[y * w + x].kind;
        if (kind !== 'forest' && kind !== 'park') continue;
        var absorb = kind === 'park' ? 7 : 5;
        for (dy = -2; dy <= 2; dy++) {
          for (dx = -2; dx <= 2; dx++) {
            var mx = x + dx;
            var my = y + dy;
            if (mx < 0 || my < 0 || mx >= w || my >= h) continue;
            var mIdx = my * w + mx;
            var falloff = 1 - Math.max(Math.abs(dx), Math.abs(dy)) / 3;
            field[mIdx] = Math.max(0, field[mIdx] - absorb * falloff);
          }
        }
      }
    }
    for (i = 0; i < n; i++) {
      city.tiles[i].pollution = clamp(field[i], 0, 100);
    }
  }

  /* Land value: scenery (water / forest / park), services and utilities
   * raise it; pollution and congestion drag it down. */
  function computeLandValue(city) {
    var w = city.w;
    var h = city.h;
    var n = w * h;
    /* Scenery / density fields are stamped outward from source tiles
     * rather than scanned per tile, which keeps recompute cheap enough
     * to run after every tool application. */
    var nearWater = new Array(n);
    var nearForest = new Array(n);
    var developedNear = new Array(n);
    var i, x, y, dx, dy;
    for (i = 0; i < n; i++) {
      nearWater[i] = 0;
      nearForest[i] = 0;
      developedNear[i] = 0;
    }
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        var source = city.tiles[y * w + x];
        var isWater = source.kind === 'water';
        var isForest = source.kind === 'forest';
        var developed = isDeveloped(source);
        if (!isWater && !isForest && !developed) continue;
        var r = developed ? 3 : 2;
        for (dy = -r; dy <= r; dy++) {
          for (dx = -r; dx <= r; dx++) {
            var nx = x + dx;
            var ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            var nIdx = ny * w + nx;
            var dist = Math.max(Math.abs(dx), Math.abs(dy));
            if (isWater && dist <= 2) {
              var waterBonus = 14 - dist * 5;
              if (waterBonus > nearWater[nIdx]) nearWater[nIdx] = waterBonus;
            }
            if (isForest && dist <= 2) {
              var forestBonus = 8 - dist * 3;
              if (forestBonus > nearForest[nIdx]) {
                nearForest[nIdx] = forestBonus;
              }
            }
            if (developed) developedNear[nIdx]++;
          }
        }
      }
    }
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        var idx = y * w + x;
        var tile = city.tiles[idx];
        if (tile.kind === 'water') {
          tile.landValue = 0;
          continue;
        }
        var value = 30;
        value += nearWater[idx] + nearForest[idx];
        value += city._cov.park[idx] * 16;
        value += city._cov.police[idx] * 6;
        value += city._cov.fire[idx] * 4;
        value += city._cov.health[idx] * 7;
        value += city._cov.education[idx] * 7;
        value += Math.min(12, developedNear[idx] * 1.2);
        if (isZone(tile.kind) || isService(tile.kind)) {
          if (tile.powered) value += 5;
          if (tile.watered) value += 5;
          if (city._roadDist[idx] <= 2) value += 4;
        }
        value -= tile.pollution * 0.38;
        value -= city._congestion[idx] * 0.16;
        if (tile.kind === 'rubble') value -= 18;
        if (tile.flooded) value -= 15;
        tile.landValue = clamp(value, 0, 100);
      }
    }
  }

  /* Totals, coverage fractions, happiness and the RCI demand model.
   * Service-building jobs are (re)assigned here: full staff when powered,
   * half staff in the dark. */
  function computeTotals(city) {
    var population = 0;
    var comJobs = 0;
    var indJobs = 0;
    var serviceJobs = 0;
    var developed = 0;
    var zoned = { r: 0, c: 0, i: 0 };
    var potentialJobs = 0;
    var comCapacity = 0;
    var indCapacity = 0;
    var poweredTiles = 0;
    var wateredTiles = 0;
    var servicedDeveloped = 0;
    var pollutionSum = 0;
    var landSum = 0;
    var sampleCount = 0;
    var parkTiles = 0;
    var kindCounts = {};
    var covered = { police: 0, fire: 0, health: 0, education: 0 };
    var upkeep = {
      power: 0, water: 0, police: 0, fire: 0, health: 0,
      education: 0, transport: 0
    };

    for (var i = 0; i < city.tiles.length; i++) {
      var tile = city.tiles[i];
      var kind = tile.kind;
      kindCounts[kind] = (kindCounts[kind] || 0) + 1;
      if (tile.powered) poweredTiles++;
      if (tile.watered) wateredTiles++;
      if (kind === 'park') {
        parkTiles++;
        /* Park maintenance is folded into the transport / public-works
         * budget line so the budget object keeps its contracted shape. */
        upkeep.transport += BUILDINGS.park.upkeep;
      }
      if (kind === 'road') upkeep.transport += BUILDINGS.road.upkeep;
      if (isPowerPlant(kind)) upkeep.power += BUILDINGS[kind].upkeep;
      if (kind === 'waterPump') upkeep.water += BUILDINGS.waterPump.upkeep;
      if (isService(kind)) upkeep[SERVICE_KINDS[kind]] += BUILDINGS[kind].upkeep;

      if (!isZone(kind)) {
        var staff = BUILDINGS[kind] ? (BUILDINGS[kind].jobs || 0) : 0;
        if (staff > 0) {
          tile.jobs = tile.burning > 0 ? 0
            : (tile.powered ? staff : Math.ceil(staff / 2));
          serviceJobs += tile.jobs;
          potentialJobs += staff;
        } else {
          tile.jobs = 0;
        }
        if (kind !== 'zoneR') tile.pop = 0;
      }

      if (kind === 'zoneR') {
        zoned.r++;
        population += tile.pop;
      } else if (kind === 'zoneC' || kind === 'zoneI') {
        if (kind === 'zoneC') {
          zoned.c++;
          comJobs += tile.jobs;
        } else {
          zoned.i++;
          indJobs += tile.jobs;
        }
        /* Empty lots still advertise level-1 potential, which is what
         * attracts the first residents to a brand-new district. */
        var potential = ZONE_CAPACITY[kind][Math.max(tile.level, 1)];
        potentialJobs += potential;
        if (kind === 'zoneC') comCapacity += potential;
        else indCapacity += potential;
      }

      if (isDeveloped(tile)) {
        developed++;
        if (tile.powered && tile.watered) servicedDeveloped++;
        if (city._cov.police[i] > 0.05) covered.police++;
        if (city._cov.fire[i] > 0.05) covered.fire++;
        if (city._cov.health[i] > 0.05) covered.health++;
        if (city._cov.education[i] > 0.05) covered.education++;
      }
      if (isZone(kind)) {
        pollutionSum += tile.pollution;
        landSum += tile.landValue;
        sampleCount++;
      }
    }

    city.population = population;
    city.comJobs = comJobs;
    city.indJobs = indJobs;
    city.serviceJobs = serviceJobs;
    city.jobs = comJobs + indJobs + serviceJobs;
    city.workforce = Math.round(population * 0.52);
    city.unemployment = city.workforce > 0
      ? clamp((city.workforce - Math.min(city.jobs, city.workforce)) /
          city.workforce, 0, 1)
      : 0;
    city.developedTiles = developed;
    city.zonedTiles = zoned;
    city.poweredTiles = poweredTiles;
    city.wateredTiles = wateredTiles;
    city.avgPollution = sampleCount
      ? Math.round(pollutionSum / sampleCount * 10) / 10 : 0;
    city.avgLandValue = sampleCount
      ? Math.round(landSum / sampleCount * 10) / 10 : 0;
    city.coverage = {
      police: developed ? covered.police / developed : 0,
      fire: developed ? covered.fire / developed : 0,
      health: developed ? covered.health / developed : 0,
      education: developed ? covered.education / developed : 0
    };
    city._upkeep = upkeep;
    city._potentialJobs = potentialJobs;
    city._comCapacity = comCapacity;
    city._indCapacity = indCapacity;
    city._parkTiles = parkTiles;
    city._kindCounts = kindCounts;
    city._servicedFraction = developed ? servicedDeveloped / developed : 1;

    computeHappiness(city);
    computeDemand(city);
  }

  function computeHappiness(city) {
    if (city.developedTiles === 0) {
      city.happiness = 50;
      return;
    }
    var coverageAvg = (city.coverage.police + city.coverage.fire +
      city.coverage.health + city.coverage.education) / 4;
    var parksPerThousand = city.population > 0
      ? city._parkTiles * 1000 / city.population : 0;
    var value = 48;
    value += coverageAvg * 26;
    value += Math.min(10, parksPerThousand * 2);
    value += city._servicedFraction * 8;
    value -= city.avgPollution * 0.30;
    value -= city.unemployment * 42;
    value -= Math.max(0, city.taxRate - 0.09) * 160;
    value -= Math.max(0, city.avgTraffic - 55) * 0.18;
    city.happiness = clampInt(value, 0, 100);
  }

  /* RCI demand, each -100..100.
   *  R: pioneer baseline + job surplus - unemployment - tax + happiness.
   *  C: grows with population, saturates when shop capacity outruns it.
   *  I: external-market baseline + available labour - tax - pollution. */
  function computeDemand(city) {
    var taxPenalty = (city.taxRate - 0.09) * 350;
    var jobBalance = city._potentialJobs - city.workforce;
    var jobScale = Math.max(30, city.workforce + city._potentialJobs * 0.5);
    var r = 22;
    r += clamp(jobBalance / jobScale * 60, -50, 45);
    if (city.unemployment > 0.2) r -= (city.unemployment - 0.2) * 120;
    r -= taxPenalty;
    r += (city.happiness - 50) * 0.35;
    r -= city.avgPollution * 0.25;
    if (city.population > 0 && city._servicedFraction < 0.7) r -= 18;

    var idealCom = Math.max(20, city.population * 0.18);
    var comSaturation = city._comCapacity / idealCom;
    var c = 8;
    c += clamp(city.population / 25, 0, 45);
    c -= clamp((comSaturation - 1) * 12, 0, 35);
    c += (city.avgLandValue - 40) * 0.3;
    c -= taxPenalty * 0.8;
    c -= Math.max(0, city.avgTraffic - 60) * 0.25;
    c -= city.avgPollution * 0.15;

    var idealInd = Math.max(60, city.workforce * 0.4);
    var indSaturation = city._indCapacity / idealInd;
    var ind = 42;
    ind += city.unemployment * 35;
    ind -= clamp((indSaturation - 1) * 10, 0, 30);
    ind -= taxPenalty;
    ind -= city.avgPollution * 0.25;
    ind += (50 - city.avgLandValue) * 0.15;

    city.demand = {
      r: clampInt(r, -100, 100),
      c: clampInt(c, -100, 100),
      i: clampInt(ind, -100, 100)
    };
  }

  /* Full derived-state refresh. Pure with respect to the RNG: it never
   * draws random numbers, which is what makes serialize round-trips and
   * deserialize stable. */
  function recompute(city) {
    computeUtilities(city);
    computeRoadAccess(city);
    computeCoverage(city);
    computeTraffic(city);
    computePollution(city);
    computeLandValue(city);
    computeTotals(city);
  }

  /* ---------------------------------------------------------- advisor */

  function advisorMessages(city) {
    var msgs = [];
    var zonedTotal = city.zonedTiles.r + city.zonedTiles.c + city.zonedTiles.i;
    var counts = city._kindCounts || {};
    var plants = (counts.powerCoal || 0) + (counts.powerWind || 0) +
      (counts.powerSolar || 0);
    var pumps = counts.waterPump || 0;

    if (zonedTotal > 0 && plants === 0) {
      msgs.push('⚡ 城市尚無發電設施，分區無法發展，請先建造電廠。');
    } else if (city.powerCapacity > 0 &&
        city.powerUsed >= city.powerCapacity && zonedTotal > 0) {
      msgs.push('⚡ 電力已達供應上限，部分建築可能停電，請增建發電設施。');
    }
    if (zonedTotal > 0 && pumps === 0) {
      msgs.push('💧 城市尚無抽水站，分區需要自來水才能發展。');
    } else if (city.waterCapacity > 0 &&
        city.waterUsed >= city.waterCapacity && zonedTotal > 0) {
      msgs.push('💧 自來水已達供應上限，請增建抽水站（建在水邊供水更多）。');
    }
    if (zonedTotal > 0 && city.roadTiles === 0) {
      msgs.push('🛣️ 分區距離道路太遠將無法發展，請鋪設道路連接各區。');
    }
    if (city.funds < 0) {
      msgs.push('💸 市庫已透支（$' + city.funds +
        '），請考慮提高稅率、削減經費或申請貸款。');
    } else if (city.funds < 1000 && city.month > 0) {
      msgs.push('💰 市庫資金偏低（$' + city.funds + '），請留意每月收支平衡。');
    }
    if (city.population > 50 && city.unemployment > 0.18) {
      msgs.push('🧑‍🏭 失業率達 ' + Math.round(city.unemployment * 100) +
        '%，請劃設更多商業區或工業區創造工作機會。');
    }
    if (city.avgPollution > 40) {
      msgs.push('🏭 平均污染偏高（' + Math.round(city.avgPollution) +
        '），可植樹、建公園或改用風力／太陽能發電。');
    }
    if (city.demand.r > 40 && city.zonedTiles.r === 0) {
      msgs.push('🏠 住宅需求旺盛但尚無住宅區，請劃設住宅區吸引居民。');
    }
    if (city.demand.c > 40 && city.zonedTiles.c === 0) {
      msgs.push('🏬 商業需求旺盛但尚無商業區，商店正等待進駐。');
    }
    if (city.demand.i > 40 && city.zonedTiles.i === 0) {
      msgs.push('🏭 工業需求旺盛但尚無工業區，工廠正尋找設廠地點。');
    }
    if (city.population > 100) {
      if (city.coverage.police < 0.4) {
        msgs.push('🚓 警察覆蓋率偏低（' +
          Math.round(city.coverage.police * 100) + '%），請增建警察局。');
      }
      if (city.coverage.fire < 0.4) {
        msgs.push('🚒 消防覆蓋率偏低（' +
          Math.round(city.coverage.fire * 100) + '%），火災風險上升（示意）。');
      }
      if (city.coverage.health < 0.4) {
        msgs.push('🏥 醫療覆蓋率偏低（' +
          Math.round(city.coverage.health * 100) + '%），請增建醫院。');
      }
      if (city.coverage.education < 0.4) {
        msgs.push('🏫 教育覆蓋率偏低（' +
          Math.round(city.coverage.education * 100) + '%），請增建學校。');
      }
    }
    if (city.avgTraffic > 65) {
      msgs.push('🚗 道路平均壅塞達 ' + Math.round(city.avgTraffic) +
        '，可提高交通經費或增建平行道路。');
    }
    if (city.taxRate > 0.16 && city.population > 0) {
      msgs.push('🧾 稅率達 ' + Math.round(city.taxRate * 100) +
        '%，居民與企業負擔沉重，需求正在下滑。');
    }
    if (loanBalance(city) > 0 && city.budget.expLoans > 0 &&
        city.budget.net < 0) {
      msgs.push('🏦 每月需償還貸款 $' + city.budget.expLoans +
        '，且預算赤字中，請留意債務（餘額 $' + loanBalance(city) + '）。');
    }
    if (city.happiness < 35 && city.population > 50) {
      msgs.push('😟 市民幸福感低落（' + city.happiness +
        '），請改善服務覆蓋、污染與失業問題。');
    }
    if (!msgs.length) {
      if (city.population === 0) {
        msgs.push('🌱 歡迎來到' + city.name +
          '！先建電廠與抽水站，鋪路並劃設分區，城市就會開始成長。');
      } else {
        msgs.push('✅ 城市運作平穩：人口 ' + city.population +
          '，幸福感 ' + city.happiness + '，繼續保持！');
      }
    }
    return msgs.slice(0, 6);
  }

  /* ----------------------------------------------------------- growth */

  function demandFor(city, kind) {
    if (kind === 'zoneR') return city.demand.r;
    if (kind === 'zoneC') return city.demand.c;
    return city.demand.i;
  }

  function occupancy(tile) {
    return tile.kind === 'zoneR' ? tile.pop : tile.jobs;
  }

  function setOccupancy(tile, value) {
    value = Math.max(0, Math.round(value));
    if (tile.kind === 'zoneR') tile.pop = value;
    else tile.jobs = value;
  }

  /* Shrink a zone tile; when it empties out it drops a level, and a
   * level-1 tile that empties becomes vacant zoning again. */
  function shrinkTile(city, tile, fraction, levelDownChance) {
    var current = occupancy(tile);
    if (current > 0) {
      var loss = Math.max(1, Math.ceil(current * fraction));
      setOccupancy(tile, current - loss);
    }
    if (occupancy(tile) === 0 && tile.level > 0) {
      tile.level--;
    } else if (tile.level > 1 && chance(city, levelDownChance)) {
      var capBelow = ZONE_CAPACITY[tile.kind][tile.level - 1];
      if (occupancy(tile) <= capBelow) tile.level--;
    }
  }

  function growTile(city, tile, idx, demand) {
    var coverageAvg = (city._cov.police[idx] + city._cov.fire[idx] +
      city._cov.health[idx] + city._cov.education[idx]) / 4;
    var landFactor = 0.7 + clamp(tile.landValue, 0, 100) / 100 * 0.6;
    var serviceFactor = 0.85 + coverageAvg * 0.3;
    if (tile.level === 0) {
      var developChance = clamp(
        (0.12 + demand / 350) * landFactor * serviceFactor, 0, 0.85);
      if (chance(city, developChance)) {
        tile.level = 1;
        setOccupancy(tile, Math.ceil(effectiveCapacity(tile) * 0.3));
      }
      return;
    }
    var cap = effectiveCapacity(tile);
    var current = occupancy(tile);
    if (current < cap) {
      var rate = 0.16 + demand / 600;
      /* Shops cannot hire people who do not exist yet; industry can
       * partly rely on commuters from outside the city. */
      if (tile.kind !== 'zoneR' && city.population > 50 &&
          city.jobs > city.workforce * 1.3) {
        rate *= tile.kind === 'zoneC' ? 0.5 : 0.8;
      }
      var gain = Math.max(1, Math.ceil((cap - current) * rate));
      setOccupancy(tile, Math.min(cap, current + gain));
      current = occupancy(tile);
    } else if (current > cap) {
      /* Land value fell: the tile slowly sheds occupants above capacity. */
      setOccupancy(tile, current - Math.max(1, Math.ceil((current - cap) * 0.2)));
      current = occupancy(tile);
    }
    if (tile.level < 3 && demand > 15 &&
        current >= capacityOf(tile) * 0.8) {
      var upChance = 0.05 + demand / 800 + tile.landValue / 1000;
      if (chance(city, clamp(upChance, 0, 0.6))) tile.level++;
    }
  }

  /* One month of development. Serviced zones (power + water + road
   * access) grow when their RCI demand is positive; unserviced developed
   * tiles decay, and strongly negative demand causes abandonment. */
  function growthStep(city) {
    for (var i = 0; i < city.tiles.length; i++) {
      var tile = city.tiles[i];
      if (!isZone(tile.kind)) continue;
      if (tile.burning > 0) continue;
      if (tile.flooded) {
        if (tile.level > 0) shrinkTile(city, tile, 0.15, 0.05);
        continue;
      }
      var serviced = tile.powered && tile.watered && city._roadDist[i] <= 2;
      var demand = demandFor(city, tile.kind);
      if (!serviced) {
        if (tile.level > 0) shrinkTile(city, tile, 0.25, 0.18);
        continue;
      }
      if (demand > 0) {
        growTile(city, tile, i, demand);
      } else if (demand <= -20 && tile.level > 0) {
        shrinkTile(city, tile, 0.10, 0.08);
      }
      /* Demand between -20 and 0: stagnation, no change. */
    }
  }

  /* ----------------------------------------------------------- budget */

  /* Monthly budget. Tax income scales with taxRate, headcount and land
   * value; service expenses scale with their funding sliders; transport
   * covers road + park maintenance. Loan payments are collected here and
   * amortize the outstanding balances. All lines are integer dollars so
   * incomeTotal / expTotal / net always add up exactly. */
  function budgetStep(city) {
    var landFactor = 0.75 + city.avgLandValue / 200;
    var incomeRes = Math.round(
      city.population * city.taxRate * 14 * landFactor);
    var incomeCom = Math.round(
      city.comJobs * city.taxRate * 26 * (0.7 + city.avgLandValue / 100 * 0.6));
    var incomeInd = Math.round(
      city.indJobs * city.taxRate * 22 * 0.95);

    var upkeep = city._upkeep || {
      power: 0, water: 0, police: 0, fire: 0, health: 0,
      education: 0, transport: 0
    };
    var expPower = Math.round(upkeep.power);
    var expWater = Math.round(upkeep.water);
    var expPolice = Math.round(upkeep.police * city.funding.police);
    var expFire = Math.round(upkeep.fire * city.funding.fire);
    var expHealth = Math.round(upkeep.health * city.funding.health);
    var expEducation = Math.round(upkeep.education * city.funding.education);
    var expTransport = Math.round(upkeep.transport * city.funding.transport);

    var loanPayments = 0;
    var remainingLoans = [];
    for (var i = 0; i < city.loans.length; i++) {
      var loan = city.loans[i];
      var interest = loan.balance * loan.rate / 12;
      var payment = loan.monthly;
      if (loan.monthsLeft <= 1 || payment > loan.balance + interest) {
        payment = loan.balance + interest;
      }
      var principal = Math.min(loan.balance, payment - interest);
      loan.balance = Math.max(0, loan.balance - principal);
      loan.monthsLeft--;
      loanPayments += payment;
      if (loan.balance > 0.01 && loan.monthsLeft > 0) {
        remainingLoans.push(loan);
      }
    }
    city.loans = remainingLoans;
    var expLoans = Math.round(loanPayments);

    var incomeTotal = incomeRes + incomeCom + incomeInd;
    var expTotal = expPower + expWater + expPolice + expFire + expHealth +
      expEducation + expTransport + expLoans;
    var net = incomeTotal - expTotal;
    city.budget = {
      incomeRes: incomeRes,
      incomeCom: incomeCom,
      incomeInd: incomeInd,
      incomeTotal: incomeTotal,
      expPower: expPower,
      expWater: expWater,
      expPolice: expPolice,
      expFire: expFire,
      expHealth: expHealth,
      expEducation: expEducation,
      expTransport: expTransport,
      expLoans: expLoans,
      expTotal: expTotal,
      net: net
    };
    city.funds += net;
    return city.budget;
  }

  /* ------------------------------------------------------------ loans */

  /* Fixed-term municipal loan: 6% annual interest over 60 months.
   * Total debt is capped by a base allowance plus a per-resident limit,
   * so a tiny town cannot borrow like a metropolis. */
  function maxDebt(city) {
    return 20000 + city.population * 50;
  }

  function takeLoan(city, amount) {
    amount = Math.round(numOr(amount, 0));
    if (amount < 1000) {
      return { ok: false, msg: '貸款金額至少 $1,000。' };
    }
    if (amount > 50000) {
      return { ok: false, msg: '單筆貸款上限為 $50,000。' };
    }
    if (loanBalance(city) + amount > maxDebt(city)) {
      return {
        ok: false,
        msg: '超過債務上限（目前上限 $' + maxDebt(city) +
          '，已借 $' + loanBalance(city) + '），人口成長後上限會提高。'
      };
    }
    var rate = 0.06;
    var months = 60;
    var monthlyRate = rate / 12;
    var monthly = amount * monthlyRate /
      (1 - Math.pow(1 + monthlyRate, -months));
    var loan = {
      principal: amount,
      balance: amount,
      monthly: Math.round(monthly * 100) / 100,
      monthsLeft: months,
      rate: rate
    };
    city.loans.push(loan);
    city.funds += amount;
    return {
      ok: true,
      msg: '已核貸 $' + amount + '，年利率 6%，分 60 期，每月償還約 $' +
        Math.round(loan.monthly) + '。',
      loan: loan
    };
  }

  /* -------------------------------------------------------- disasters */

  function randomCandidate(city, predicate) {
    var candidates = [];
    for (var i = 0; i < city.tiles.length; i++) {
      if (predicate(city.tiles[i], i)) candidates.push(i);
    }
    if (!candidates.length) return -1;
    return candidates[Math.floor(nextRandom(city) * candidates.length)];
  }

  function ignite(city, idx, ticks) {
    var tile = city.tiles[idx];
    tile.burning = Math.max(tile.burning, ticks);
  }

  function triggerFire(city) {
    var idx = randomCandidate(city, function (tile) {
      return isDeveloped(tile) && tile.burning === 0;
    });
    if (idx < 0) {
      idx = randomCandidate(city, function (tile) {
        return isFlammable(tile) && tile.burning === 0;
      });
    }
    if (idx < 0) {
      return { ok: false, msg: '目前沒有可燃建築，無法引發火災（示意）。' };
    }
    ignite(city, idx, randInt(city, 3, 5));
    var x = idx % city.w;
    var y = Math.floor(idx / city.w);
    var msg = '🔥 火災！（' + x + ', ' + y + '）的' +
      tileName(city.tiles[idx].kind) + '起火燃燒（示意）。';
    city._disasterLog.push(msg);
    return { ok: true, msg: msg };
  }

  function triggerEarthquake(city) {
    var developedCount = 0;
    var i;
    for (i = 0; i < city.tiles.length; i++) {
      if (isDeveloped(city.tiles[i]) || isService(city.tiles[i].kind)) {
        developedCount++;
      }
    }
    var damage = Math.max(1, Math.round(developedCount * 0.06) +
      randInt(city, 0, 3));
    var damaged = 0;
    var guard = 0;
    while (damaged < damage && guard < damage * 30 + 30) {
      guard++;
      var idx = randomCandidate(city, function (tile) {
        return isDeveloped(tile) || isService(tile.kind) ||
          tile.kind === 'road';
      });
      if (idx < 0) break;
      var tile = city.tiles[idx];
      var variant = tile.variant;
      city.tiles[idx] = makeTile('rubble', variant);
      damaged++;
    }
    recompute(city);
    var msg = damaged > 0
      ? '🌐 地震！共有 ' + damaged + ' 處建築倒塌成為廢墟（示意）。'
      : '🌐 地震發生，但城市尚無建築受損（示意）。';
    city._disasterLog.push(msg);
    return { ok: true, msg: msg };
  }

  function triggerFlood(city) {
    var w = city.w;
    var h = city.h;
    var affected = 0;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var idx = y * w + x;
        var tile = city.tiles[idx];
        if (tile.kind === 'water') continue;
        var nearWater = false;
        for (var dy = -2; dy <= 2 && !nearWater; dy++) {
          for (var dx = -2; dx <= 2; dx++) {
            var other = city.tileAt(x + dx, y + dy);
            if (other && other.kind === 'water') {
              nearWater = true;
              break;
            }
          }
        }
        if (!nearWater) continue;
        if (!isZone(tile.kind) && tile.kind !== 'road' &&
            !isService(tile.kind)) {
          continue;
        }
        tile.flooded = true;
        if (tile.pop > 0) tile.pop = Math.floor(tile.pop * 0.7);
        if (isZone(tile.kind) && tile.jobs > 0) {
          tile.jobs = Math.floor(tile.jobs * 0.7);
        }
        affected++;
      }
    }
    if (affected === 0) {
      return { ok: false, msg: '水邊沒有建築，洪水未造成影響（示意）。' };
    }
    city._floodTicks = 3;
    recompute(city);
    var msg = '🌊 洪水！水邊 ' + affected +
      ' 處地塊淹水，居民與工作暫時受影響（示意）。';
    city._disasterLog.push(msg);
    return { ok: true, msg: msg };
  }

  function triggerDisaster(city, type) {
    if (type === 'fire') return triggerFire(city);
    if (type === 'earthquake') return triggerEarthquake(city);
    if (type === 'flood') return triggerFlood(city);
    return { ok: false, msg: '未知災害類型：' + type };
  }

  /* Burning tiles lose occupants, may spread to neighbours (new fires
   * burn for strictly fewer ticks than their source, so a fire front
   * always burns itself out), and are suppressed by fire coverage and
   * funding. Burned-out buildings become rubble; forest becomes grass. */
  function fireStep(city) {
    var w = city.w;
    var burningIdx = [];
    var i, idx;
    for (i = 0; i < city.tiles.length; i++) {
      if (city.tiles[i].burning > 0) burningIdx.push(i);
    }
    for (var b = 0; b < burningIdx.length; b++) {
      idx = burningIdx[b];
      var tile = city.tiles[idx];
      if (tile.burning <= 0) continue;
      if (tile.pop > 0) tile.pop = Math.floor(tile.pop * 0.6);
      if (isZone(tile.kind) && tile.jobs > 0) {
        tile.jobs = Math.floor(tile.jobs * 0.6);
      }
      var coverage = city._cov.fire[idx] || 0;
      var extinguishChance = coverage *
        (0.25 + city.funding.fire * 0.35);
      if (chance(city, extinguishChance)) {
        tile.burning = 0;
        continue;
      }
      tile.burning--;
      var x = idx % w;
      var y = Math.floor(idx / w);
      var spreadChance = clamp(
        0.22 * (1 - coverage * 0.7) * (1.2 - city.funding.fire * 0.4),
        0.02, 0.4);
      for (var d = 0; d < 4; d++) {
        var nx = x + DIRS4[d][0];
        var ny = y + DIRS4[d][1];
        if (!city.inBounds(nx, ny)) continue;
        var neighbour = city.tiles[ny * w + nx];
        if (neighbour.burning > 0 || !isFlammable(neighbour)) continue;
        if (chance(city, spreadChance)) {
          ignite(city, ny * w + nx, Math.max(1, tile.burning));
        }
      }
      if (tile.burning <= 0) {
        var variant = tile.variant;
        var remains = (tile.kind === 'forest' || tile.kind === 'park')
          ? 'grass' : 'rubble';
        city.tiles[idx] = makeTile(remains, variant);
      }
    }
  }

  function floodStep(city) {
    if (city._floodTicks <= 0) return;
    city._floodTicks--;
    if (city._floodTicks > 0) return;
    for (var i = 0; i < city.tiles.length; i++) {
      city.tiles[i].flooded = false;
    }
  }

  function randomDisasterStep(city) {
    if (city.month <= 3) return;
    if (!chance(city, 0.002)) return;
    var roll = nextRandom(city);
    if (roll < 0.45) triggerFire(city);
    else if (roll < 0.72) triggerEarthquake(city);
    else triggerFlood(city);
  }

  /* ------------------------------------------------------------- tick */

  function appendHistory(city) {
    var history = city.history;
    history.month.push(city.month);
    history.population.push(city.population);
    history.funds.push(city.funds);
    history.jobs.push(city.jobs);
    history.demandR.push(city.demand.r);
    history.demandC.push(city.demand.c);
    history.demandI.push(city.demand.i);
    var cap = 600;
    var keys = ['month', 'population', 'funds', 'jobs',
      'demandR', 'demandC', 'demandI'];
    for (var i = 0; i < keys.length; i++) {
      while (history[keys[i]].length > cap) history[keys[i]].shift();
    }
  }

  /* Advance one month: disasters progress, the grid is recomputed,
   * zones grow or decay, the budget settles, history and advisor
   * messages are refreshed. */
  function tickCity(city) {
    city.month++;
    fireStep(city);
    floodStep(city);
    randomDisasterStep(city);
    recompute(city);
    growthStep(city);
    recompute(city);
    var budget = budgetStep(city);
    appendHistory(city);
    city.messages = advisorMessages(city);
    var disasters = city._disasterLog.slice();
    city._disasterLog = [];
    return {
      month: city.month,
      year: yearOf(city),
      monthOfYear: monthOfYear(city),
      population: city.population,
      jobs: city.jobs,
      funds: city.funds,
      income: budget.incomeTotal,
      expenses: budget.expTotal,
      net: budget.net,
      demand: { r: city.demand.r, c: city.demand.c, i: city.demand.i },
      messages: disasters.concat(city.messages),
      disasters: disasters
    };
  }

  /* ------------------------------------------------------ serialize */

  /* .city format. Tiles are compact arrays:
   * [kindCode, level, pop, jobs, variant, burning]
   * where kindCode indexes KOS.city.KINDS. Derived fields (powered,
   * pollution, land value, ...) are recomputed on load. */
  function serializeCity(city) {
    var tiles = new Array(city.tiles.length);
    for (var i = 0; i < city.tiles.length; i++) {
      var tile = city.tiles[i];
      tiles[i] = [
        KIND_INDEX[tile.kind],
        tile.level,
        tile.pop,
        tile.jobs,
        tile.variant,
        tile.burning
      ];
    }
    var loans = [];
    for (var l = 0; l < city.loans.length; l++) {
      var loan = city.loans[l];
      loans.push({
        principal: loan.principal,
        balance: loan.balance,
        monthly: loan.monthly,
        monthsLeft: loan.monthsLeft,
        rate: loan.rate
      });
    }
    return JSON.stringify({
      app: 'kavalan-city',
      version: 1,
      name: city.name,
      w: city.w,
      h: city.h,
      seed: city.seed,
      rngState: city.rngState >>> 0,
      funds: city.funds,
      month: city.month,
      taxRate: city.taxRate,
      funding: {
        police: city.funding.police,
        fire: city.funding.fire,
        health: city.funding.health,
        education: city.funding.education,
        transport: city.funding.transport
      },
      loans: loans,
      tiles: tiles,
      history: {
        month: city.history.month.slice(),
        population: city.history.population.slice(),
        funds: city.history.funds.slice(),
        jobs: city.history.jobs.slice(),
        demandR: city.history.demandR.slice(),
        demandC: city.history.demandC.slice(),
        demandI: city.history.demandI.slice()
      }
    });
  }

  function deserializeCity(str) {
    var data = str;
    if (typeof str === 'string') {
      try {
        data = JSON.parse(str);
      } catch (e) {
        throw new Error('城市存檔損毀：無法解析 JSON。');
      }
    }
    if (!data || typeof data !== 'object') {
      throw new Error('城市存檔損毀：內容不是物件。');
    }
    if (data.app !== 'kavalan-city') {
      throw new Error('這不是 WhiskyBoss City 存檔（app 欄位不符）。');
    }
    if (data.version !== 1) {
      throw new Error('不支援的城市存檔版本：' + data.version);
    }
    var w = intOr(data.w, 0);
    var h = intOr(data.h, 0);
    if (w < 16 || w > 128 || h < 16 || h > 128) {
      throw new Error('城市存檔損毀：地圖尺寸不合理（' + w + 'x' + h + '）。');
    }
    if (!Array.isArray(data.tiles) || data.tiles.length !== w * h) {
      throw new Error('城市存檔損毀：地塊數量與地圖尺寸不符。');
    }

    var name = (typeof data.name === 'string' && data.name.trim())
      ? data.name : '新城市';
    var city = makeCityShell(name, w, h, intOr(data.seed, 1));
    city.funds = Math.round(numOr(data.funds, 20000));
    city.month = Math.max(0, intOr(data.month, 0));
    city.taxRate = clamp(numOr(data.taxRate, 0.09), 0, 0.25);
    if (isNum(data.rngState)) city.rngState = data.rngState >>> 0;
    if (data.funding && typeof data.funding === 'object') {
      var services = ['police', 'fire', 'health', 'education', 'transport'];
      for (var s = 0; s < services.length; s++) {
        var key = services[s];
        if (isNum(data.funding[key])) {
          city.funding[key] = clamp(data.funding[key], 0, 1.5);
        }
      }
    }
    city.loans = [];
    if (Array.isArray(data.loans)) {
      for (var l = 0; l < data.loans.length; l++) {
        var raw = data.loans[l] || {};
        if (!isNum(raw.balance) || raw.balance <= 0) continue;
        city.loans.push({
          principal: numOr(raw.principal, raw.balance),
          balance: raw.balance,
          monthly: numOr(raw.monthly, 0),
          monthsLeft: Math.max(1, intOr(raw.monthsLeft, 1)),
          rate: numOr(raw.rate, 0.06)
        });
      }
    }

    city.tiles = new Array(w * h);
    for (var i = 0; i < data.tiles.length; i++) {
      var entry = data.tiles[i];
      if (!Array.isArray(entry) || entry.length < 6) {
        throw new Error('城市存檔損毀：第 ' + i + ' 個地塊格式錯誤。');
      }
      var kind = KINDS[entry[0]];
      if (!kind) {
        throw new Error('城市存檔損毀：未知的地塊種類代碼 ' + entry[0] + '。');
      }
      var tile = makeTile(kind, intOr(entry[4], 0));
      tile.level = isZone(kind) ? clampInt(intOr(entry[1], 0), 0, 3) : 0;
      tile.pop = kind === 'zoneR'
        ? Math.max(0, intOr(entry[2], 0)) : 0;
      tile.jobs = Math.max(0, intOr(entry[3], 0));
      tile.burning = Math.max(0, intOr(entry[5], 0));
      city.tiles[i] = tile;
    }

    if (data.history && typeof data.history === 'object') {
      var historyKeys = ['month', 'population', 'funds', 'jobs',
        'demandR', 'demandC', 'demandI'];
      for (var k = 0; k < historyKeys.length; k++) {
        var hk = historyKeys[k];
        if (Array.isArray(data.history[hk])) {
          city.history[hk] = data.history[hk].slice(-600);
        }
      }
    }

    /* Rebuild every derived field without advancing time or consuming
     * randomness, so a round-trip preserves population/funds/month and
     * re-serializing yields the identical string. */
    recompute(city);
    city.messages = advisorMessages(city);
    return city;
  }

  /* ---------------------------------------------------- budget sheet */

  /* Export the current monthly budget as a WhiskyBoss Sheet (.sheet) JSON
   * string. Line items are numeric raw values; totals are live formulas
   * so the spreadsheet recomputes them. */
  function budgetSheet(city) {
    var budget = city.budget;
    var cells = {};
    function put(ref, raw, bold) {
      var cell = { raw: String(raw) };
      if (bold) cell.fmt = { bold: true };
      cells[ref] = cell;
    }
    put('A1', '城市預算 — ' + city.name +
      '（' + yearOf(city) + ' 年 ' + monthOfYear(city) + ' 月）', true);
    put('A2', '項目', true);
    put('B2', '金額（每月）', true);
    put('C2', '備註', true);

    put('A3', '住宅稅收');
    put('B3', budget.incomeRes);
    put('C3', '人口 ' + city.population + '，稅率 ' +
      Math.round(city.taxRate * 100) + '%');
    put('A4', '商業稅收');
    put('B4', budget.incomeCom);
    put('C4', '商業工作 ' + city.comJobs + ' 個');
    put('A5', '工業稅收');
    put('B5', budget.incomeInd);
    put('C5', '工業工作 ' + city.indJobs + ' 個');
    put('A6', '收入總計', true);
    put('B6', '=SUM(B3:B5)', true);

    put('A7', '支出', true);
    put('A8', '電力維護');
    put('B8', budget.expPower);
    put('C8', '供電 ' + city.powerUsed + ' / ' + city.powerCapacity);
    put('A9', '自來水維護');
    put('B9', budget.expWater);
    put('C9', '供水 ' + city.waterUsed + ' / ' + city.waterCapacity);
    put('A10', '警察經費');
    put('B10', budget.expPolice);
    put('C10', '經費比例 ' + Math.round(city.funding.police * 100) + '%');
    put('A11', '消防經費');
    put('B11', budget.expFire);
    put('C11', '經費比例 ' + Math.round(city.funding.fire * 100) + '%');
    put('A12', '醫療經費');
    put('B12', budget.expHealth);
    put('C12', '經費比例 ' + Math.round(city.funding.health * 100) + '%');
    put('A13', '教育經費');
    put('B13', budget.expEducation);
    put('C13', '經費比例 ' + Math.round(city.funding.education * 100) + '%');
    put('A14', '交通與公園維護');
    put('B14', budget.expTransport);
    put('C14', '道路 ' + city.roadTiles + ' 格，經費比例 ' +
      Math.round(city.funding.transport * 100) + '%');
    put('A15', '貸款償還');
    put('B15', budget.expLoans);
    put('C15', '貸款餘額 $' + loanBalance(city));
    put('A16', '支出總計', true);
    put('B16', '=SUM(B8:B15)', true);

    put('A17', '每月淨額', true);
    put('B17', '=B6-B16', true);
    put('A18', '市庫資金');
    put('B18', city.funds);
    put('A19', '人口');
    put('B19', city.population);
    put('A20', '工作機會');
    put('B20', city.jobs);
    put('A21', '市民幸福感');
    put('B21', city.happiness);

    return JSON.stringify({
      app: 'kavalan-sheet',
      version: 1,
      sheets: [{
        name: '城市預算',
        cells: cells,
        colWidths: { A: 22, B: 16, C: 16 },
        charts: []
      }]
    });
  }

  /* ----------------------------------------------------------- export */

  KOS.city = {
    createCity: createCity,
    TOOLS: TOOLS,
    BUILDINGS: BUILDINGS,
    KINDS: KINDS,
    serialize: serializeCity,
    deserialize: deserializeCity,
    budgetSheet: budgetSheet
  };
})();
