/* WhiskyBoss Everything - Voxelcraft physics (voxel-physics.js)
 *
 * Collision, movement, player controller, raycasting, projectiles,
 * item entities, falling blocks, primed TNT, boats, minecarts and
 * explosion physics. Pure logic: no DOM, no rendering, no storage.
 * Loads standalone in Node for tests and in the browser after
 * voxel-blocks / voxel-gen / voxel-world.
 *
 * Coordinate and angle conventions (shared by every voxel module):
 *   - One block is one unit. Block (x,y,z) occupies the unit cube
 *     [x,x+1] x [y,y+1] x [z,z+1]; +Y is up.
 *   - Entity {x,y,z} is the centre of the feet. `width` is the full
 *     horizontal diameter and `height` the full vertical extent, so an
 *     entity box is [x-w/2,x+w/2] x [y,y+height] x [z-w/2,z+w/2].
 *   - yaw = 0 faces -Z (north). Positive yaw turns toward -X (west):
 *     yaw = PI/2 faces -X, yaw = PI faces +Z, yaw = -PI/2 faces +X.
 *   - pitch = 0 is level, positive pitch looks up, pitch = PI/2 is
 *     straight up. Look direction is therefore
 *       dir = (-sin(yaw)*cos(pitch), sin(pitch), -cos(yaw)*cos(pitch))
 *   - Face normals use the same axes: north = -Z, south = +Z,
 *     west = -X, east = +X, down = -Y, up = +Y.
 *
 * Meta conventions used by the shapes in this file (other modules that
 * place these blocks should follow them; every reader is defensive and
 * treats unknown meta values as the plain default shape):
 *   - slab:           bit0 = 1 -> top half, 0 -> bottom half.
 *   - stairs:         bits0-1 facing (0 north,1 south,2 west,3 east:
 *                     the direction the stair ascends toward),
 *                     bit2 = 1 -> upside-down (top half).
 *   - door:           bits0-1 facing of the closed door plane
 *                     (0/1 plane runs along X at the north/south edge,
 *                     2/3 plane runs along Z at the west/east edge),
 *                     bit2 = 1 -> open (plane rotated 90 degrees),
 *                     bit3 = 1 -> upper half (shape only, same box).
 *   - ladder:         bits0-1 = wall it hangs on (0 north wall,
 *                     1 south, 2 west, 3 east).
 *   - fence / wall:   bits0-3 connection arms north/south/west/east.
 *   - snow (layer):   bits0-2 = layers-1 (height = (meta+1)/8).
 *   - bed:            bit0 = 1 -> head half, bits1-2 facing.
 *   - rail:           0 north-south, 1 east-west, 2..5 curves
 *                     (SE, SW, NW, NE), 6..9 ascending toward
 *                     north/south/west/east; bit4 = powered.
 *   - water / lava:   bits0-2 = flow level (0 source, 7 thinnest),
 *                     bit3 = falling column.
 *   - wheat_crop:     bits0-2 = growth stage (height grows with it).
 *   - pressure_plate: bit0 = 1 -> pressed (flatter).
 *   - piston:         bits0-2 facing (0 down,1 up,2 north,3 south,
 *                     4 west,5 east), bit3 = extended.
 *   - repeater:       bits0-1 facing, bits2-3 delay-1.
 *   - lever / button / redstone_torch: bits0-2 mount face
 *                     (0 floor, 1 ceiling, 2 north, 3 south, 4 west,
 *                     5 east); lever bit3 = on.
 *   - sign:           bits0-1 facing, bit2 = wall sign.
 *   - campfire:       bit0 = lit.  lantern: bit0 = hanging.
 *   - farmland:       bits0-2 moisture (shape is always lowered).
 *   - kelp / bamboo / sugar_cane: bits0-3 age/height hint.
 */
(function () {
  'use strict';
  var KOS = globalThis.KOS || (globalThis.KOS = {});
  var V = KOS.voxel || (KOS.voxel = {});

  /* ------------------------------------------------------------------ *
   * Shared constants (only fill in what earlier modules did not set)   *
   * ------------------------------------------------------------------ */
  if (V.CHUNK === undefined) V.CHUNK = 16;
  if (V.WORLD_H === undefined) V.WORLD_H = 64;
  if (V.SEA === undefined) V.SEA = 26;

  V.PHYSICS = {
    gravity: -32,            // blocks / s^2, tuned for game feel
    terminalVelocity: -55,   // fastest ordinary fall, blocks / s
    jumpVelocity: 8.8,       // clears ~1.25 blocks under gravity -32
    walkSpeed: 4.3,
    sprintSpeed: 5.6,
    sneakSpeed: 1.3,
    flySpeed: 10.9,
    flySprintSpeed: 21.8,
    swimSpeed: 2.2,
    swimSprintSpeed: 4.0,
    lavaSpeed: 1.1,
    climbSpeed: 2.4,
    stepHeight: 0.55,        // player auto-step (slabs, stairs, snow)
    safeFallDistance: 3,     // falls up to this many blocks are free
    tickRate: 20,            // simulation ticks per second (reference)
    maxSubstepMove: 0.35,    // blocks per collision substep
    epsilon: 1e-7
  };
  var P = V.PHYSICS;
  var EPS = P.epsilon;

  /* ------------------------------------------------------------------ *
   * Block ids. voxel-blocks owns the canonical table; this copy lets   *
   * physics load standalone and is only installed when absent.         *
   * ------------------------------------------------------------------ */
  var FALLBACK_IDS = {
    air: 0, stone: 1, grass: 2, dirt: 3, cobblestone: 4, planks: 5,
    log: 6, leaves: 7, sand: 8, gravel: 9, glass: 10, bedrock: 11,
    water: 12, lava: 13, coal_ore: 14, iron_ore: 15, gold_ore: 16,
    diamond_ore: 17, redstone_ore: 18, lapis_ore: 19, emerald_ore: 20,
    sandstone: 21, snow: 22, ice: 23, clay: 24, brick: 25,
    stone_brick: 26, bookshelf: 27, crafting_table: 28, furnace: 29,
    chest: 30, torch: 31, tnt: 32, obsidian: 33, glowstone: 34,
    wool: 35, pumpkin: 36, melon: 37, cactus: 38, sugar_cane: 39,
    tall_grass: 40, flower_red: 41, flower_yellow: 42, mushroom: 43,
    sapling: 44, wheat_crop: 45, farmland: 46, door: 47, ladder: 48,
    fence: 49, slab: 50, redstone_wire: 51, lever: 52,
    redstone_lamp: 53, piston: 54, pressure_plate: 55, button: 56,
    redstone_torch: 57, repeater: 58, bed: 59, sign: 60, rail: 61,
    cobweb: 62, sponge: 63, netherrack: 64, soul_sand: 65,
    quartz_block: 66, iron_block: 67, gold_block: 68, diamond_block: 69,
    emerald_block: 70, lapis_block: 71, coal_block: 72, mossy_cobble: 73,
    cracked_stone_brick: 74, chiseled_stone: 75, granite: 76,
    diorite: 77, andesite: 78, podzol: 79, mycelium: 80,
    terracotta: 81, concrete: 82, prismarine: 83, sea_lantern: 84,
    magma: 85, bone_block: 86, hay_bale: 87, stairs: 88,
    gravel_path: 89, coarse_dirt: 90, packed_ice: 91, blue_ice: 92,
    coral: 93, kelp: 94, bamboo: 95, lantern: 96, campfire: 97,
    barrel: 98, composter: 99, beehive: 100, honey_block: 101,
    slime_block: 102, honeycomb_block: 103, lodestone: 104,
    crying_obsidian: 105, basalt: 106, blackstone: 107,
    warped_planks: 108, crimson_planks: 109, shroomlight: 110,
    ancient_debris: 111, netherite_block: 112, copper_block: 113,
    amethyst_block: 114, calcite: 115, tuff: 116, deepslate: 117,
    dripstone: 118, moss_block: 119, azalea_leaves: 120,
    rooted_dirt: 121, mud: 122, mangrove_log: 123, cherry_log: 124,
    cherry_leaves: 125, bamboo_planks: 126, sculk: 127,
    reinforced_deepslate: 128
  };
  if (!V.IDS) V.IDS = FALLBACK_IDS;
  var ID = V.IDS;
  // Reverse lookup id -> name, built from whichever table won. Names
  // drive the shape / surface tables below, so a reordered canonical
  // table still produces correct physics.
  var NAME_BY_ID = {};
  Object.keys(ID).forEach(function (name) { NAME_BY_ID[ID[name]] = name; });
  // Fill any gaps in the reverse map from the fallback table so shape
  // lookups never see an unnamed id in the documented 0..128 range.
  Object.keys(FALLBACK_IDS).forEach(function (name) {
    var id = FALLBACK_IDS[name];
    if (NAME_BY_ID[id] === undefined && ID[name] === undefined) {
      NAME_BY_ID[id] = name;
    }
  });
  V.blockName = function (id) { return NAME_BY_ID[id] || 'air'; };
  V.blockId = function (name) {
    var id = ID[name];
    return id === undefined ? 0 : id;
  };

  /* Physics-relevant block categories. Used to synthesise a fallback
   * V.BLOCKS table and to answer surface queries even when the real
   * table omits a field. */
  var NON_SOLID = {
    air: 1, water: 1, lava: 1, torch: 1, redstone_wire: 1, lever: 1,
    button: 1, redstone_torch: 1, repeater: 1, sign: 1, rail: 1,
    cobweb: 1, sugar_cane: 1, tall_grass: 1, flower_red: 1,
    flower_yellow: 1, mushroom: 1, sapling: 1, wheat_crop: 1,
    kelp: 1, bamboo: 1, coral: 1, ladder: 1, pressure_plate: 1
  };
  var LIQUIDS = { water: 'water', lava: 'lava' };
  var CLIMBABLE = { ladder: 1, kelp: 1, bamboo: 1, sugar_cane: 0 };
  var SLIPPERY = { ice: 0.98, packed_ice: 0.98, blue_ice: 0.989 };
  var SLOW_SURFACE = { soul_sand: 0.4, honey_block: 0.4, mud: 0.7 };
  var BOUNCY = { slime_block: 1.0, honey_block: 0.0, bed: 0.66 };
  var DAMAGING = { cactus: 1, magma: 1, lava: 4, campfire: 1,
                   sweet_berry_bush: 1, dripstone: 0 };
  var FALLING = { sand: 1, gravel: 1, concrete_powder: 1, anvil: 1,
                  dripstone: 0 };
  var TRANSPARENT = {
    air: 1, glass: 1, leaves: 1, cherry_leaves: 1, azalea_leaves: 1,
    water: 1, ice: 1, packed_ice: 1, blue_ice: 1, torch: 1,
    redstone_wire: 1, ladder: 1, sign: 1, rail: 1, cobweb: 1,
    sugar_cane: 1, tall_grass: 1, flower_red: 1, flower_yellow: 1,
    mushroom: 1, sapling: 1, wheat_crop: 1, kelp: 1, bamboo: 1,
    coral: 1, lever: 1, button: 1, redstone_torch: 1, repeater: 1,
    pressure_plate: 1, door: 1, fence: 1, slab: 1, stairs: 1,
    bed: 1, chest: 1, cactus: 1, snow: 1, lantern: 1, campfire: 1
  };
  // Approximate blast resistance; -1 means effectively unbreakable.
  var BLAST_RESISTANCE = {
    bedrock: -1, obsidian: 1200, crying_obsidian: 1200,
    reinforced_deepslate: -1, ancient_debris: 1200,
    netherite_block: 1200, ender_chest: 600, enchanting_table: 600,
    anvil: 1200, water: 100, lava: 100, stone: 6, cobblestone: 6,
    stone_brick: 6, mossy_cobble: 6, cracked_stone_brick: 6,
    chiseled_stone: 6, granite: 6, diorite: 6, andesite: 6,
    deepslate: 6, tuff: 6, calcite: 0.75, dripstone: 1,
    sandstone: 0.8, brick: 6, terracotta: 4.2, concrete: 1.8,
    prismarine: 6, blackstone: 6, basalt: 4.2, quartz_block: 0.8,
    iron_block: 6, gold_block: 6, diamond_block: 6, emerald_block: 6,
    lapis_block: 3, coal_block: 6, copper_block: 6,
    amethyst_block: 1.5, lodestone: 3.5, dirt: 0.5, grass: 0.6,
    coarse_dirt: 0.5, podzol: 0.5, mycelium: 0.6, rooted_dirt: 0.5,
    mud: 0.5, moss_block: 0.1, sand: 0.5, gravel: 0.6, clay: 0.6,
    snow: 0.1, ice: 0.5, packed_ice: 0.5, blue_ice: 2.8,
    planks: 3, log: 2, mangrove_log: 2, cherry_log: 2,
    warped_planks: 3, crimson_planks: 3, bamboo_planks: 3,
    leaves: 0.2, cherry_leaves: 0.2, azalea_leaves: 0.2,
    glass: 0.3, glowstone: 0.3, sea_lantern: 0.3, shroomlight: 1,
    wool: 0.8, bookshelf: 1.5, crafting_table: 2.5, furnace: 3.5,
    chest: 2.5, barrel: 2.5, composter: 0.6, beehive: 0.6,
    honeycomb_block: 0.6, honey_block: 0, slime_block: 0,
    pumpkin: 1, melon: 1, hay_bale: 0.5, bone_block: 2,
    netherrack: 0.4, soul_sand: 0.5, magma: 0.5, sponge: 0.6,
    cactus: 0.4, farmland: 0.6, gravel_path: 0.65, sculk: 0.2,
    coral: 0.4, tnt: 0, redstone_lamp: 0.3, piston: 0.5,
    lantern: 3.5, campfire: 2, slab: 6, stairs: 3, fence: 3,
    door: 3, bed: 0.2, sign: 1, rail: 0.7, ladder: 0.4,
    torch: 0, redstone_wire: 0, lever: 0.5, button: 0.5,
    redstone_torch: 0, repeater: 0, pressure_plate: 0.5,
    cobweb: 4, sugar_cane: 0, tall_grass: 0, flower_red: 0,
    flower_yellow: 0, mushroom: 0, sapling: 0, wheat_crop: 0,
    kelp: 0, bamboo: 1, air: 0
  };
  var ORE_NAMES = {
    coal_ore: 1, iron_ore: 1, gold_ore: 1, diamond_ore: 1,
    redstone_ore: 1, lapis_ore: 1, emerald_ore: 1
  };

  function fallbackBlockProps(name) {
    var liquid = LIQUIDS[name] || null;
    return {
      name: name,
      solid: !NON_SOLID[name] && !liquid,
      liquid: liquid,
      climbable: !!CLIMBABLE[name],
      slippery: SLIPPERY[name] || 0,
      bounce: BOUNCY[name] || 0,
      damage: DAMAGING[name] || 0,
      transparent: !!TRANSPARENT[name],
      falling: !!FALLING[name],
      blastResistance: BLAST_RESISTANCE[name] !== undefined
        ? BLAST_RESISTANCE[name] : (ORE_NAMES[name] ? 3 : 1),
      renderType: liquid ? 'liquid'
        : (NON_SOLID[name] ? 'cross' : 'cube')
    };
  }
  if (!V.BLOCKS) {
    V.BLOCKS = [];
    Object.keys(FALLBACK_IDS).forEach(function (name) {
      V.BLOCKS[FALLBACK_IDS[name]] = fallbackBlockProps(name);
    });
  }

  /* blockProps(id): merged view of the canonical table (when loaded)
   * and the physics categories above. Always returns an object, so
   * callers never need null checks. Results are cached per id; the
   * cache is rebuilt if the BLOCKS array identity changes. */
  var propsCache = {};
  var propsCacheSource = null;
  V.blockProps = function (id) {
    if (propsCacheSource !== V.BLOCKS) {
      propsCache = {};
      propsCacheSource = V.BLOCKS;
    }
    var cached = propsCache[id];
    if (cached) return cached;
    var name = V.blockName(id);
    var base = fallbackBlockProps(name);
    var real = (V.BLOCKS && V.BLOCKS[id]) || null;
    var out = {};
    var k;
    for (k in base) out[k] = base[k];
    if (real) {
      for (k in real) {
        if (real[k] !== undefined && real[k] !== null) out[k] = real[k];
      }
      // A canonical table may store liquid as a boolean; normalise.
      if (out.liquid === true) out.liquid = LIQUIDS[name] || 'water';
      if (out.liquid === false) out.liquid = null;
      if (!out.name) out.name = name;
    }
    propsCache[id] = out;
    return out;
  };
  V.isLiquidId = function (id) { return !!V.blockProps(id).liquid; };
  V.liquidKindOf = function (id) { return V.blockProps(id).liquid; };
  V.isTransparentId = function (id) {
    return !!V.blockProps(id).transparent;
  };
  V.blastResistance = function (id) {
    var r = V.blockProps(id).blastResistance;
    return r === undefined ? 1 : r;
  };

  /* ------------------------------------------------------------------ *
   * Scalar math helpers                                                *
   * ------------------------------------------------------------------ */
  V.clamp = function (v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  };
  V.clamp01 = function (v) { return v < 0 ? 0 : (v > 1 ? 1 : v); };
  V.lerp = function (a, b, t) { return a + (b - a) * t; };
  V.inverseLerp = function (a, b, v) {
    if (a === b) return 0;
    return V.clamp01((v - a) / (b - a));
  };
  V.remap = function (v, a0, a1, b0, b1) {
    return b0 + (b1 - b0) * V.inverseLerp(a0, a1, v);
  };
  V.smoothstep = function (a, b, v) {
    var t = V.inverseLerp(a, b, v);
    return t * t * (3 - 2 * t);
  };
  V.smootherstep = function (a, b, v) {
    var t = V.inverseLerp(a, b, v);
    return t * t * t * (t * (t * 6 - 15) + 10);
  };
  V.sign = function (v) { return v > 0 ? 1 : (v < 0 ? -1 : 0); };
  V.approach = function (v, target, maxDelta) {
    if (v < target) return Math.min(v + maxDelta, target);
    return Math.max(v - maxDelta, target);
  };
  // Frame-rate independent exponential smoothing factor.
  V.dampFactor = function (rate, dt) {
    return 1 - Math.exp(-Math.max(0, rate) * Math.max(0, dt));
  };
  V.damp = function (v, target, rate, dt) {
    return v + (target - v) * V.dampFactor(rate, dt);
  };
  V.degToRad = function (d) { return d * Math.PI / 180; };
  V.radToDeg = function (r) { return r * 180 / Math.PI; };
  // Wrap an angle to (-PI, PI].
  V.wrapAngle = function (a) {
    var twoPi = Math.PI * 2;
    a = a % twoPi;
    if (a <= -Math.PI) a += twoPi;
    else if (a > Math.PI) a -= twoPi;
    return a;
  };
  V.wrapDegrees = function (d) {
    d = d % 360;
    if (d <= -180) d += 360;
    else if (d > 180) d -= 360;
    return d;
  };
  // Shortest signed rotation from a to b, in radians.
  V.angleDelta = function (a, b) { return V.wrapAngle(b - a); };
  V.lerpAngle = function (a, b, t) {
    return a + V.angleDelta(a, b) * t;
  };
  V.dampAngle = function (a, b, rate, dt) {
    return a + V.angleDelta(a, b) * V.dampFactor(rate, dt);
  };
  // Turn `current` toward `target` by at most maxStep radians.
  V.turnToward = function (current, target, maxStep) {
    var d = V.angleDelta(current, target);
    if (Math.abs(d) <= maxStep) return V.wrapAngle(target);
    return V.wrapAngle(current + V.sign(d) * maxStep);
  };
  V.floorDiv = function (a, b) { return Math.floor(a / b); };
  V.positiveMod = function (a, b) { return ((a % b) + b) % b; };
  V.chunkCoord = function (v) { return Math.floor(v / V.CHUNK); };
  V.localCoord = function (v) {
    return V.positiveMod(Math.floor(v), V.CHUNK);
  };
  V.distance2D = function (ax, az, bx, bz) {
    var dx = bx - ax, dz = bz - az;
    return Math.sqrt(dx * dx + dz * dz);
  };
  V.distance3D = function (ax, ay, az, bx, by, bz) {
    var dx = bx - ax, dy = by - ay, dz = bz - az;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  };
  V.entityDistance = function (a, b) {
    return V.distance3D(a.x, a.y, a.z, b.x, b.y, b.z);
  };
  V.entityDistanceSq = function (a, b) {
    var dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    return dx * dx + dy * dy + dz * dz;
  };
  // Deterministic small RNG (mulberry32) for spread / drops when the
  // caller does not supply one; keeps tests reproducible.
  V.makeRng = function (seed) {
    var state = (seed === undefined ? 0x9e3779b9 : seed) >>> 0;
    return function () {
      state = (state + 0x6d2b79f5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  V.randRange = function (rng, lo, hi) {
    return lo + (rng ? rng() : Math.random()) * (hi - lo);
  };
  V.randInt = function (rng, lo, hiInclusive) {
    return lo + Math.floor((rng ? rng() : Math.random()) *
      (hiInclusive - lo + 1));
  };

  /* ------------------------------------------------------------------ *
   * vec3 helpers. Vectors are plain {x,y,z} objects. Every operation   *
   * takes an optional `out` target so hot paths can avoid allocation.  *
   * ------------------------------------------------------------------ */
  var vec3 = {};
  V.vec3 = vec3;
  vec3.create = function (x, y, z) {
    return { x: x || 0, y: y || 0, z: z || 0 };
  };
  vec3.clone = function (a, out) {
    out = out || {};
    out.x = a.x; out.y = a.y; out.z = a.z;
    return out;
  };
  vec3.set = function (out, x, y, z) {
    out.x = x; out.y = y; out.z = z;
    return out;
  };
  vec3.add = function (a, b, out) {
    out = out || {};
    out.x = a.x + b.x; out.y = a.y + b.y; out.z = a.z + b.z;
    return out;
  };
  vec3.sub = function (a, b, out) {
    out = out || {};
    out.x = a.x - b.x; out.y = a.y - b.y; out.z = a.z - b.z;
    return out;
  };
  vec3.scale = function (a, s, out) {
    out = out || {};
    out.x = a.x * s; out.y = a.y * s; out.z = a.z * s;
    return out;
  };
  vec3.addScaled = function (a, b, s, out) {
    out = out || {};
    out.x = a.x + b.x * s; out.y = a.y + b.y * s; out.z = a.z + b.z * s;
    return out;
  };
  vec3.negate = function (a, out) { return vec3.scale(a, -1, out); };
  vec3.dot = function (a, b) {
    return a.x * b.x + a.y * b.y + a.z * b.z;
  };
  vec3.cross = function (a, b, out) {
    out = out || {};
    var ax = a.x, ay = a.y, az = a.z;
    out.x = ay * b.z - az * b.y;
    out.y = az * b.x - ax * b.z;
    out.z = ax * b.y - ay * b.x;
    return out;
  };
  vec3.lengthSq = function (a) { return vec3.dot(a, a); };
  vec3.length = function (a) { return Math.sqrt(vec3.dot(a, a)); };
  vec3.lengthXZ = function (a) {
    return Math.sqrt(a.x * a.x + a.z * a.z);
  };
  vec3.normalize = function (a, out) {
    var len = vec3.length(a);
    out = out || {};
    if (len < 1e-12) { out.x = 0; out.y = 0; out.z = 0; return out; }
    return vec3.scale(a, 1 / len, out);
  };
  vec3.normalizeXZ = function (a, out) {
    out = out || {};
    var len = vec3.lengthXZ(a);
    if (len < 1e-12) { out.x = 0; out.y = 0; out.z = 0; return out; }
    out.x = a.x / len; out.y = 0; out.z = a.z / len;
    return out;
  };
  vec3.distance = function (a, b) {
    return V.distance3D(a.x, a.y, a.z, b.x, b.y, b.z);
  };
  vec3.distanceSq = function (a, b) {
    var dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    return dx * dx + dy * dy + dz * dz;
  };
  vec3.lerp = function (a, b, t, out) {
    out = out || {};
    out.x = V.lerp(a.x, b.x, t);
    out.y = V.lerp(a.y, b.y, t);
    out.z = V.lerp(a.z, b.z, t);
    return out;
  };
  vec3.damp = function (a, b, rate, dt, out) {
    return vec3.lerp(a, b, V.dampFactor(rate, dt), out);
  };
  vec3.clampLength = function (a, maxLen, out) {
    var len = vec3.length(a);
    if (len <= maxLen || len < 1e-12) return vec3.clone(a, out);
    return vec3.scale(a, maxLen / len, out);
  };
  vec3.reflect = function (a, normal, out) {
    var d = 2 * vec3.dot(a, normal);
    out = out || {};
    out.x = a.x - d * normal.x;
    out.y = a.y - d * normal.y;
    out.z = a.z - d * normal.z;
    return out;
  };
  vec3.projectOnPlane = function (a, normal, out) {
    var d = vec3.dot(a, normal);
    out = out || {};
    out.x = a.x - d * normal.x;
    out.y = a.y - d * normal.y;
    out.z = a.z - d * normal.z;
    return out;
  };
  vec3.angleBetween = function (a, b) {
    var la = vec3.length(a), lb = vec3.length(b);
    if (la < 1e-12 || lb < 1e-12) return 0;
    return Math.acos(V.clamp(vec3.dot(a, b) / (la * lb), -1, 1));
  };
  vec3.equals = function (a, b, eps) {
    eps = eps === undefined ? 1e-9 : eps;
    return Math.abs(a.x - b.x) <= eps &&
           Math.abs(a.y - b.y) <= eps &&
           Math.abs(a.z - b.z) <= eps;
  };
  vec3.isFinite = function (a) {
    return isFinite(a.x) && isFinite(a.y) && isFinite(a.z);
  };
  vec3.floor = function (a, out) {
    out = out || {};
    out.x = Math.floor(a.x); out.y = Math.floor(a.y);
    out.z = Math.floor(a.z);
    return out;
  };
  vec3.fromEntity = function (e, out) {
    out = out || {};
    out.x = e.x; out.y = e.y; out.z = e.z;
    return out;
  };
  vec3.eyeOf = function (e, out) {
    out = out || {};
    out.x = e.x;
    out.y = e.y + (e.eyeHeight !== undefined
      ? e.eyeHeight : (e.height || 1.8) * 0.9);
    out.z = e.z;
    return out;
  };
  vec3.centerOf = function (e, out) {
    out = out || {};
    out.x = e.x;
    out.y = e.y + (e.height || 1.8) * 0.5;
    out.z = e.z;
    return out;
  };

  /* Look direction / basis from yaw+pitch (convention at top). */
  V.lookDirection = function (yaw, pitch, out) {
    out = out || {};
    var cp = Math.cos(pitch || 0);
    out.x = -Math.sin(yaw || 0) * cp;
    out.y = Math.sin(pitch || 0);
    out.z = -Math.cos(yaw || 0) * cp;
    return out;
  };
  V.forwardXZ = function (yaw, out) {
    out = out || {};
    out.x = -Math.sin(yaw || 0);
    out.y = 0;
    out.z = -Math.cos(yaw || 0);
    return out;
  };
  V.rightXZ = function (yaw, out) {
    out = out || {};
    out.x = Math.cos(yaw || 0);
    out.y = 0;
    out.z = -Math.sin(yaw || 0);
    return out;
  };
  // Full orthonormal basis {forward, right, up} for camera / aim math.
  V.lookBasis = function (yaw, pitch) {
    var forward = V.lookDirection(yaw, pitch, {});
    var right = V.rightXZ(yaw, {});
    var up = vec3.cross(right, forward, {});
    vec3.normalize(up, up);
    return { forward: forward, right: right, up: up };
  };
  // Inverse of lookDirection: yaw/pitch that face along `dir`.
  V.yawPitchFromDirection = function (dir) {
    var len = vec3.length(dir);
    if (len < 1e-12) return { yaw: 0, pitch: 0 };
    var x = dir.x / len, y = dir.y / len, z = dir.z / len;
    return {
      yaw: Math.atan2(-x, -z),
      pitch: Math.asin(V.clamp(y, -1, 1))
    };
  };
  // Yaw that faces from one point toward another (horizontal only).
  V.yawToward = function (fromX, fromZ, toX, toZ) {
    return Math.atan2(-(toX - fromX), -(toZ - fromZ));
  };
  V.pitchToward = function (from, to) {
    var dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
    var horiz = Math.sqrt(dx * dx + dz * dz);
    return Math.atan2(dy, horiz);
  };
  V.faceNames = ['down', 'up', 'north', 'south', 'west', 'east'];
  V.faceNormal = function (face, out) {
    out = out || {};
    out.x = 0; out.y = 0; out.z = 0;
    if (face === 'down') out.y = -1;
    else if (face === 'up') out.y = 1;
    else if (face === 'north') out.z = -1;
    else if (face === 'south') out.z = 1;
    else if (face === 'west') out.x = -1;
    else if (face === 'east') out.x = 1;
    return out;
  };
  V.faceFromNormal = function (nx, ny, nz) {
    if (ny < 0) return 'down';
    if (ny > 0) return 'up';
    if (nz < 0) return 'north';
    if (nz > 0) return 'south';
    if (nx < 0) return 'west';
    if (nx > 0) return 'east';
    return 'up';
  };
  V.oppositeFace = function (face) {
    var map = { down: 'up', up: 'down', north: 'south',
                south: 'north', west: 'east', east: 'west' };
    return map[face] || 'up';
  };
  // Cardinal facing index 0..3 (north, south, west, east) from yaw.
  V.facingFromYaw = function (yaw) {
    var f = V.forwardXZ(yaw, {});
    if (Math.abs(f.z) >= Math.abs(f.x)) return f.z < 0 ? 0 : 1;
    return f.x < 0 ? 2 : 3;
  };
  V.yawFromFacing = function (facing) {
    return [0, Math.PI, Math.PI / 2, -Math.PI / 2][facing & 3];
  };

  /* ------------------------------------------------------------------ *
   * AABB: axis-aligned bounding box {minX,minY,minZ,maxX,maxY,maxZ}.    *
   * Touching faces do NOT count as intersecting (strict overlap),     *
   * which is what lets entities rest exactly on a floor and slide     *
   * along walls without snagging.                                      *
   * ------------------------------------------------------------------ */
  function AABB(minX, minY, minZ, maxX, maxY, maxZ) {
    this.minX = minX; this.minY = minY; this.minZ = minZ;
    this.maxX = maxX; this.maxY = maxY; this.maxZ = maxZ;
  }
  V.AABB = AABB;
  AABB.fromEntity = function (e, out) {
    var hw = (e.width || 0.6) / 2;
    var h = e.height || 1.8;
    out = out || new AABB(0, 0, 0, 0, 0, 0);
    out.minX = e.x - hw; out.maxX = e.x + hw;
    out.minY = e.y; out.maxY = e.y + h;
    out.minZ = e.z - hw; out.maxZ = e.z + hw;
    return out;
  };
  AABB.fromBlock = function (x, y, z, out) {
    out = out || new AABB(0, 0, 0, 0, 0, 0);
    out.minX = x; out.minY = y; out.minZ = z;
    out.maxX = x + 1; out.maxY = y + 1; out.maxZ = z + 1;
    return out;
  };
  AABB.fromCenterSize = function (cx, cy, cz, sx, sy, sz, out) {
    out = out || new AABB(0, 0, 0, 0, 0, 0);
    out.minX = cx - sx / 2; out.maxX = cx + sx / 2;
    out.minY = cy - sy / 2; out.maxY = cy + sy / 2;
    out.minZ = cz - sz / 2; out.maxZ = cz + sz / 2;
    return out;
  };
  AABB.prototype.clone = function (out) {
    out = out || new AABB(0, 0, 0, 0, 0, 0);
    out.minX = this.minX; out.minY = this.minY; out.minZ = this.minZ;
    out.maxX = this.maxX; out.maxY = this.maxY; out.maxZ = this.maxZ;
    return out;
  };
  AABB.prototype.copyFrom = function (other) {
    this.minX = other.minX; this.minY = other.minY;
    this.minZ = other.minZ; this.maxX = other.maxX;
    this.maxY = other.maxY; this.maxZ = other.maxZ;
    return this;
  };
  AABB.prototype.width = function () { return this.maxX - this.minX; };
  AABB.prototype.height = function () { return this.maxY - this.minY; };
  AABB.prototype.depth = function () { return this.maxZ - this.minZ; };
  AABB.prototype.center = function (out) {
    out = out || {};
    out.x = (this.minX + this.maxX) / 2;
    out.y = (this.minY + this.maxY) / 2;
    out.z = (this.minZ + this.maxZ) / 2;
    return out;
  };
  AABB.prototype.volume = function () {
    return this.width() * this.height() * this.depth();
  };
  AABB.prototype.intersects = function (o) {
    return this.minX < o.maxX && this.maxX > o.minX &&
           this.minY < o.maxY && this.maxY > o.minY &&
           this.minZ < o.maxZ && this.maxZ > o.minZ;
  };
  AABB.prototype.containsPoint = function (x, y, z) {
    return x >= this.minX && x <= this.maxX &&
           y >= this.minY && y <= this.maxY &&
           z >= this.minZ && z <= this.maxZ;
  };
  AABB.prototype.containsBox = function (o) {
    return o.minX >= this.minX && o.maxX <= this.maxX &&
           o.minY >= this.minY && o.maxY <= this.maxY &&
           o.minZ >= this.minZ && o.maxZ <= this.maxZ;
  };
  AABB.prototype.offset = function (dx, dy, dz, out) {
    out = out || new AABB(0, 0, 0, 0, 0, 0);
    out.minX = this.minX + dx; out.maxX = this.maxX + dx;
    out.minY = this.minY + dy; out.maxY = this.maxY + dy;
    out.minZ = this.minZ + dz; out.maxZ = this.maxZ + dz;
    return out;
  };
  AABB.prototype.expand = function (dx, dy, dz, out) {
    // Grow (or shrink, with negative values) on every side.
    out = out || new AABB(0, 0, 0, 0, 0, 0);
    out.minX = this.minX - dx; out.maxX = this.maxX + dx;
    out.minY = this.minY - dy; out.maxY = this.maxY + dy;
    out.minZ = this.minZ - dz; out.maxZ = this.maxZ + dz;
    return out;
  };
  AABB.prototype.expandToward = function (dx, dy, dz, out) {
    // Swept volume: this box plus itself translated by (dx,dy,dz).
    out = out || new AABB(0, 0, 0, 0, 0, 0);
    out.minX = Math.min(this.minX, this.minX + dx);
    out.maxX = Math.max(this.maxX, this.maxX + dx);
    out.minY = Math.min(this.minY, this.minY + dy);
    out.maxY = Math.max(this.maxY, this.maxY + dy);
    out.minZ = Math.min(this.minZ, this.minZ + dz);
    out.maxZ = Math.max(this.maxZ, this.maxZ + dz);
    return out;
  };
  AABB.prototype.union = function (o, out) {
    out = out || new AABB(0, 0, 0, 0, 0, 0);
    out.minX = Math.min(this.minX, o.minX);
    out.minY = Math.min(this.minY, o.minY);
    out.minZ = Math.min(this.minZ, o.minZ);
    out.maxX = Math.max(this.maxX, o.maxX);
    out.maxY = Math.max(this.maxY, o.maxY);
    out.maxZ = Math.max(this.maxZ, o.maxZ);
    return out;
  };
  AABB.prototype.intersection = function (o, out) {
    out = out || new AABB(0, 0, 0, 0, 0, 0);
    out.minX = Math.max(this.minX, o.minX);
    out.minY = Math.max(this.minY, o.minY);
    out.minZ = Math.max(this.minZ, o.minZ);
    out.maxX = Math.min(this.maxX, o.maxX);
    out.maxY = Math.min(this.maxY, o.maxY);
    out.maxZ = Math.min(this.maxZ, o.maxZ);
    return out;
  };
  AABB.prototype.closestPoint = function (x, y, z, out) {
    out = out || {};
    out.x = V.clamp(x, this.minX, this.maxX);
    out.y = V.clamp(y, this.minY, this.maxY);
    out.z = V.clamp(z, this.minZ, this.maxZ);
    return out;
  };
  AABB.prototype.distanceToPoint = function (x, y, z) {
    var dx = Math.max(this.minX - x, 0, x - this.maxX);
    var dy = Math.max(this.minY - y, 0, y - this.maxY);
    var dz = Math.max(this.minZ - z, 0, z - this.maxZ);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  };
  AABB.prototype.penetration = function (o) {
    // Smallest-axis overlap with `o`, or null when separated. Used by
    // depenetration and entity pushing.
    if (!this.intersects(o)) return null;
    var px = Math.min(this.maxX - o.minX, o.maxX - this.minX);
    var py = Math.min(this.maxY - o.minY, o.maxY - this.minY);
    var pz = Math.min(this.maxZ - o.minZ, o.maxZ - this.minZ);
    var cx = (this.minX + this.maxX) / 2;
    var cy = (this.minY + this.maxY) / 2;
    var cz = (this.minZ + this.maxZ) / 2;
    var ox = (o.minX + o.maxX) / 2;
    var oy = (o.minY + o.maxY) / 2;
    var oz = (o.minZ + o.maxZ) / 2;
    if (px <= py && px <= pz) {
      return { axis: 'x', depth: px, sign: cx >= ox ? 1 : -1 };
    }
    if (py <= pz) {
      return { axis: 'y', depth: py, sign: cy >= oy ? 1 : -1 };
    }
    return { axis: 'z', depth: pz, sign: cz >= oz ? 1 : -1 };
  };
  AABB.prototype.toJSON = function () {
    return [this.minX, this.minY, this.minZ,
            this.maxX, this.maxY, this.maxZ];
  };
  AABB.fromJSON = function (arr) {
    return new AABB(arr[0], arr[1], arr[2], arr[3], arr[4], arr[5]);
  };

  /* Ray vs AABB (slab method). Returns {t, nx, ny, nz} for the entry
   * face, t = 0 with a zero normal when the origin is inside, or null
   * when the ray misses or the box is entirely behind / beyond maxDist.
   * `dir` need not be normalised; t is then in dir-length units. */
  V.rayIntersectAABB = function (origin, dir, box, maxDist) {
    var tMin = 0;
    var tMax = maxDist === undefined ? Infinity : maxDist;
    var nx = 0, ny = 0, nz = 0;
    var axes = [
      ['x', box.minX, box.maxX, 1, 0, 0],
      ['y', box.minY, box.maxY, 0, 1, 0],
      ['z', box.minZ, box.maxZ, 0, 0, 1]
    ];
    for (var i = 0; i < 3; i++) {
      var a = axes[i];
      var o = origin[a[0]];
      var d = dir[a[0]];
      if (Math.abs(d) < 1e-12) {
        if (o < a[1] || o > a[2]) return null;
        continue;
      }
      var inv = 1 / d;
      var t1 = (a[1] - o) * inv;
      var t2 = (a[2] - o) * inv;
      var sign = -1;
      if (t1 > t2) { var tmp = t1; t1 = t2; t2 = tmp; sign = 1; }
      if (t1 > tMin) {
        tMin = t1;
        nx = a[3] * sign; ny = a[4] * sign; nz = a[5] * sign;
      }
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return null;
    }
    return { t: tMin, nx: nx, ny: ny, nz: nz };
  };

  /* Swept AABB vs static AABB: earliest contact time in [0,1] of the
   * displacement (dx,dy,dz), with the contact normal, or null. Built
   * on the Minkowski sum so projectiles and fast entities can query a
   * whole step at once. */
  V.sweepAABB = function (box, dx, dy, dz, target) {
    if (box.intersects(target)) {
      var pen = box.penetration(target);
      return {
        t: 0,
        nx: pen.axis === 'x' ? pen.sign : 0,
        ny: pen.axis === 'y' ? pen.sign : 0,
        nz: pen.axis === 'z' ? pen.sign : 0,
        inside: true
      };
    }
    var hw = box.width() / 2, hh = box.height() / 2;
    var hd = box.depth() / 2;
    var centre = box.center({});
    var grown = new AABB(
      target.minX - hw, target.minY - hh, target.minZ - hd,
      target.maxX + hw, target.maxY + hh, target.maxZ + hd);
    var hit = V.rayIntersectAABB(centre, { x: dx, y: dy, z: dz },
                                 grown, 1);
    if (!hit) return null;
    return { t: hit.t, nx: hit.nx, ny: hit.ny, nz: hit.nz,
             inside: false };
  };

  V.entityBox = function (e, out) { return AABB.fromEntity(e, out); };
  V.entitiesOverlap = function (a, b) {
    return AABB.fromEntity(a).intersects(AABB.fromEntity(b));
  };
  V.pointInEntity = function (e, x, y, z, expand) {
    var box = AABB.fromEntity(e);
    if (expand) box = box.expand(expand, expand, expand);
    return box.containsPoint(x, y, z);
  };

  /* ------------------------------------------------------------------ *
   * Block collision shapes. blockShape(id, meta) returns an array of  *
   * AABBs in block-local coordinates ([0,1]^3). An empty array means  *
   * "walk through it". Shapes are cached per (id, meta) and must be   *
   * treated as read-only by callers.                                   *
   * ------------------------------------------------------------------ */
  function box(minX, minY, minZ, maxX, maxY, maxZ) {
    return new AABB(minX, minY, minZ, maxX, maxY, maxZ);
  }
  var FULL_CUBE = [box(0, 0, 0, 1, 1, 1)];
  var NO_SHAPE = [];
  var shapeCache = {};

  function slabShape(meta) {
    return (meta & 1)
      ? [box(0, 0.5, 0, 1, 1, 1)]
      : [box(0, 0, 0, 1, 0.5, 1)];
  }
  function stairsShape(meta) {
    // Two boxes: a half-height base plus a half-height, half-depth
    // top step on the side the stair ascends toward. Upside-down
    // stairs mirror vertically. Corner shapes are approximated by
    // the straight shape, which is generous but never traps anyone.
    var facing = meta & 3;
    var top = (meta & 4) !== 0;
    var base = top ? box(0, 0.5, 0, 1, 1, 1) : box(0, 0, 0, 1, 0.5, 1);
    var step;
    var y0 = top ? 0 : 0.5;
    var y1 = top ? 0.5 : 1;
    if (facing === 0) step = box(0, y0, 0, 1, y1, 0.5);       // north
    else if (facing === 1) step = box(0, y0, 0.5, 1, y1, 1);  // south
    else if (facing === 2) step = box(0, y0, 0, 0.5, y1, 1);  // west
    else step = box(0.5, y0, 0, 1, y1, 1);                    // east
    return [base, step];
  }
  function doorShape(meta) {
    // Closed: a 3/16 thick panel on the facing edge. Open: the panel
    // is rotated against the perpendicular edge, leaving the doorway
    // passable. Both halves share the same box.
    var facing = meta & 3;
    var open = (meta & 4) !== 0;
    var t = 3 / 16;
    if (!open) {
      if (facing === 0) return [box(0, 0, 0, 1, 1, t)];
      if (facing === 1) return [box(0, 0, 1 - t, 1, 1, 1)];
      if (facing === 2) return [box(0, 0, 0, t, 1, 1)];
      return [box(1 - t, 0, 0, 1, 1, 1)];
    }
    if (facing === 0 || facing === 1) return [box(0, 0, 0, t, 1, 1)];
    return [box(0, 0, 0, 1, 1, t)];
  }
  function ladderShape(meta) {
    // Thin panel against the wall it hangs on. Not collidable in the
    // movement sense (you climb through its cell), but the shape is
    // still reported for selection / raycast purposes by callers that
    // ask for it; blockShape itself returns [] for ladders. See
    // selectionShape below.
    var wall = meta & 3;
    var t = 0.125;
    if (wall === 0) return [box(0, 0, 0, 1, 1, t)];
    if (wall === 1) return [box(0, 0, 1 - t, 1, 1, 1)];
    if (wall === 2) return [box(0, 0, 0, t, 1, 1)];
    return [box(1 - t, 0, 0, 1, 1, 1)];
  }
  function fenceShape(meta) {
    // Centre post 1/4 wide and 1.5 tall (the extra half block is what
    // stops players jumping over fences), plus arms toward connected
    // neighbours. With no connection bits set, arms are added on all
    // four sides so an isolated fence still blocks a 1-wide gap.
    var arms = meta & 15;
    if (arms === 0) arms = 15;
    var shapes = [box(0.375, 0, 0.375, 0.625, 1.5, 0.625)];
    if (arms & 1) shapes.push(box(0.4375, 0, 0, 0.5625, 1.5, 0.5));
    if (arms & 2) shapes.push(box(0.4375, 0, 0.5, 0.5625, 1.5, 1));
    if (arms & 4) shapes.push(box(0, 0, 0.4375, 0.5, 1.5, 0.5625));
    if (arms & 8) shapes.push(box(0.5, 0, 0.4375, 1, 1.5, 0.5625));
    return shapes;
  }
  function snowShape(meta) {
    var layers = V.clamp((meta & 7) + 1, 1, 8);
    // A full 8-layer snow block is slightly less than a full cube in
    // the reference game; keep the top at 7/8 so it stays steppable.
    return [box(0, 0, 0, 1, Math.min(layers, 7) / 8, 1)];
  }
  function bedShape(meta) {
    return [box(0, 0, 0, 1, 0.5625, 1)];
  }
  function pistonShape(meta) {
    var facing = meta & 7;
    var extended = (meta & 8) !== 0;
    if (!extended) return FULL_CUBE;
    // Extended: base shrinks to 3/4 toward the back, head plate sits
    // in the neighbouring cell (handled by that cell's own block if
    // the world models a piston head; here we only shrink the base).
    if (facing === 0) return [box(0, 0.25, 0, 1, 1, 1)]; // pushes down
    if (facing === 1) return [box(0, 0, 0, 1, 0.75, 1)]; // pushes up
    if (facing === 2) return [box(0, 0, 0.25, 1, 1, 1)];
    if (facing === 3) return [box(0, 0, 0, 1, 1, 0.75)];
    if (facing === 4) return [box(0.25, 0, 0, 1, 1, 1)];
    return [box(0, 0, 0, 0.75, 1, 1)];
  }
  function chestShape() {
    return [box(0.0625, 0, 0.0625, 0.9375, 0.875, 0.9375)];
  }
  function cactusShape() {
    return [box(0.0625, 0, 0.0625, 0.9375, 1, 0.9375)];
  }
  function cropShape(meta) {
    var stage = V.clamp(meta & 7, 0, 7);
    var h = 0.125 + stage * 0.1;
    return [box(0.0625, 0, 0.0625, 0.9375, Math.min(h, 0.875), 0.9375)];
  }
  function torchShape(meta) {
    var mount = meta & 7;
    if (mount === 2) return [box(0.4, 0.2, 0, 0.6, 0.8, 0.2)];
    if (mount === 3) return [box(0.4, 0.2, 0.8, 0.6, 0.8, 1)];
    if (mount === 4) return [box(0, 0.2, 0.4, 0.2, 0.8, 0.6)];
    if (mount === 5) return [box(0.8, 0.2, 0.4, 1, 0.8, 0.6)];
    return [box(0.4, 0, 0.4, 0.6, 0.625, 0.6)];
  }
  function leverShape(meta) {
    var mount = meta & 7;
    if (mount === 1) return [box(0.25, 0.75, 0.25, 0.75, 1, 0.75)];
    if (mount === 2) return [box(0.25, 0.25, 0, 0.75, 0.75, 0.25)];
    if (mount === 3) return [box(0.25, 0.25, 0.75, 0.75, 0.75, 1)];
    if (mount === 4) return [box(0, 0.25, 0.25, 0.25, 0.75, 0.75)];
    if (mount === 5) return [box(0.75, 0.25, 0.25, 1, 0.75, 0.75)];
    return [box(0.25, 0, 0.25, 0.75, 0.25, 0.75)];
  }
  function buttonShape(meta) {
    var mount = meta & 7;
    var w0 = 0.3125, w1 = 0.6875, h0 = 0.375, h1 = 0.625;
    if (mount === 1) return [box(w0, 0.875, w0, w1, 1, w1)];
    if (mount === 2) return [box(w0, h0, 0, w1, h1, 0.125)];
    if (mount === 3) return [box(w0, h0, 0.875, w1, h1, 1)];
    if (mount === 4) return [box(0, h0, w0, 0.125, h1, w1)];
    if (mount === 5) return [box(0.875, h0, w0, 1, h1, w1)];
    return [box(w0, 0, w0, w1, 0.125, w1)];
  }
  function plantShape(height, inset) {
    var i = inset === undefined ? 0.125 : inset;
    return [box(i, 0, i, 1 - i, height, 1 - i)];
  }
  function signShape(meta) {
    if (meta & 4) { // wall sign
      var facing = meta & 3;
      if (facing === 0) return [box(0, 0.25, 0, 1, 0.75, 0.125)];
      if (facing === 1) return [box(0, 0.25, 0.875, 1, 0.75, 1)];
      if (facing === 2) return [box(0, 0.25, 0, 0.125, 0.75, 1)];
      return [box(0.875, 0.25, 0, 1, 0.75, 1)];
    }
    return [box(0.0625, 0, 0.4375, 0.9375, 0.75, 0.5625)];
  }
  function lanternShape(meta) {
    if (meta & 1) return [box(0.3125, 0.4375, 0.3125,
                              0.6875, 1, 0.6875)]; // hanging
    return [box(0.3125, 0, 0.3125, 0.6875, 0.5625, 0.6875)];
  }
  function campfireShape() {
    return [box(0, 0, 0, 1, 0.4375, 1)];
  }
  function composterShape() {
    // Hollow top approximated by a slightly lowered full box; falling
    // into the bin is not modelled.
    return [box(0, 0, 0, 1, 0.875, 1)];
  }
  function dripstoneShape(meta) {
    var hanging = (meta & 8) !== 0;
    var size = V.clamp(meta & 3, 0, 3);
    var inset = 0.35 - size * 0.07;
    if (hanging) return [box(inset, 0, inset, 1 - inset, 1, 1 - inset)];
    return [box(inset, 0, inset, 1 - inset, 0.7 + size * 0.1,
                1 - inset)];
  }
  function coralShape() {
    return [box(0.0625, 0, 0.0625, 0.9375, 0.875, 0.9375)];
  }
  function honeyShape() {
    // Slightly inset and lowered: entities sink a touch and slide.
    return [box(0.0625, 0, 0.0625, 0.9375, 0.9375, 0.9375)];
  }
  function computeBlockShape(name, meta) {
    switch (name) {
      case 'air': case 'water': case 'lava':
      case 'torch': case 'redstone_torch': case 'redstone_wire':
      case 'lever': case 'button': case 'repeater': case 'sign':
      case 'rail': case 'cobweb': case 'ladder':
      case 'sugar_cane': case 'tall_grass': case 'flower_red':
      case 'flower_yellow': case 'mushroom': case 'sapling':
      case 'wheat_crop': case 'kelp': case 'bamboo': case 'coral':
      case 'pressure_plate':
        return NO_SHAPE;
      case 'slab': return slabShape(meta);
      case 'stairs': return stairsShape(meta);
      case 'door': return doorShape(meta);
      case 'fence': return fenceShape(meta);
      case 'snow': return snowShape(meta);
      case 'bed': return bedShape(meta);
      case 'piston': return pistonShape(meta);
      case 'chest': case 'barrel': return chestShape();
      case 'cactus': return cactusShape();
      case 'farmland': return [box(0, 0, 0, 1, 0.9375, 1)];
      case 'gravel_path': return [box(0, 0, 0, 1, 0.9375, 1)];
      case 'soul_sand': return [box(0, 0, 0, 1, 0.875, 1)];
      case 'mud': return [box(0, 0, 0, 1, 0.9375, 1)];
      case 'honey_block': return honeyShape();
      case 'lantern': return lanternShape(meta);
      case 'campfire': return campfireShape();
      case 'composter': return composterShape();
      case 'dripstone': return dripstoneShape(meta);
      case 'enchanting_table': return [box(0, 0, 0, 1, 0.75, 1)];
      case 'anvil': return [box(0.0625, 0, 0.125, 0.9375, 1, 0.875)];
      case 'brewing_stand': return [box(0.25, 0, 0.25, 0.75, 0.875, 0.75)];
      case 'cauldron': return [box(0, 0, 0, 1, 0.875, 1)];
      case 'hopper': return [box(0, 0, 0, 1, 0.625, 1)];
      case 'grindstone': return [box(0.0625, 0, 0.0625,
                                     0.9375, 0.75, 0.9375)];
      case 'lectern': return [box(0.125, 0, 0.125, 0.875, 1, 0.875)];
      case 'bell': return [box(0.1875, 0.125, 0.1875,
                               0.8125, 0.8125, 0.8125)];
      case 'chain': return [box(0.4375, 0, 0.4375, 0.5625, 1, 0.5625)];
      case 'candle': return [box(0.4375, 0, 0.4375, 0.5625, 0.375, 0.5625)];
      case 'flower_pot': return [box(0.3125, 0, 0.3125,
                                     0.6875, 0.375, 0.6875)];
      case 'skull': return [box(0.25, 0, 0.25, 0.75, 0.5, 0.75)];
      case 'end_rod': return [box(0.4375, 0, 0.4375, 0.5625, 1, 0.5625)];
      case 'lightning_rod': return [box(0.4375, 0, 0.4375,
                                        0.5625, 1, 0.5625)];
      case 'sweet_berry_bush': return [box(0.0625, 0, 0.0625,
                                           0.9375, 0.875, 0.9375)];
      case 'azalea': return [box(0.0625, 0, 0.0625,
                                 0.9375, 0.875, 0.9375)];
      case 'big_dripleaf': return [box(0.0625, 0.8125, 0.0625,
                                       0.9375, 1, 0.9375)];
      case 'spore_blossom': return [box(0.0625, 0.6875, 0.0625,
                                        0.9375, 1, 0.9375)];
      case 'scaffolding': return [box(0, 0, 0, 1, 0.125, 1)];
      case 'shulker_box': return FULL_CUBE;
      default:
        // Every other named block is a plain full cube. Unknown ids
        // (name 'air' fallback) were handled above.
        return FULL_CUBE;
    }
  }
  V.blockShape = function (id, meta) {
    meta = meta || 0;
    var key = id + ':' + meta;
    var cached = shapeCache[key];
    if (cached) return cached;
    var shape = computeBlockShape(V.blockName(id), meta);
    shapeCache[key] = shape;
    return shape;
  };
  V.isCollidable = function (id, meta) {
    return V.blockShape(id, meta || 0).length > 0;
  };
  // Highest local Y of a block's collision shape (0 when walk-through).
  V.blockTopHeight = function (id, meta) {
    var shape = V.blockShape(id, meta || 0);
    var top = 0;
    for (var i = 0; i < shape.length; i++) {
      if (shape[i].maxY > top) top = shape[i].maxY;
    }
    return top;
  };
  // Lowest local Y of a block's collision shape (1 when walk-through).
  V.blockBottomHeight = function (id, meta) {
    var shape = V.blockShape(id, meta || 0);
    var bottom = 1;
    for (var i = 0; i < shape.length; i++) {
      if (shape[i].minY < bottom) bottom = shape[i].minY;
    }
    return bottom;
  };

  /* Selection shape: what a crosshair ray can hit. Includes blocks
   * with no collision (torches, crops, wire...) so they can be broken
   * and interacted with. Liquids return [] here; raycast opts decide
   * whether liquid surfaces are selectable. */
  var selectionCache = {};
  function computeSelectionShape(name, meta) {
    switch (name) {
      case 'air': case 'water': case 'lava': return NO_SHAPE;
      case 'torch': case 'redstone_torch': return torchShape(meta);
      case 'redstone_wire':
        return [box(0, 0, 0, 1, 0.0625, 1)];
      case 'lever': return leverShape(meta);
      case 'button': return buttonShape(meta);
      case 'repeater': return [box(0, 0, 0, 1, 0.125, 1)];
      case 'sign': return signShape(meta);
      case 'rail': return [box(0, 0, 0, 1, 0.125, 1)];
      case 'pressure_plate':
        return [box(0.0625, 0, 0.0625, 0.9375,
                    (meta & 1) ? 0.03125 : 0.0625, 0.9375)];
      case 'ladder': return ladderShape(meta);
      case 'cobweb': return FULL_CUBE;
      case 'wheat_crop': return cropShape(meta);
      case 'sugar_cane': return plantShape(1, 0.125);
      case 'tall_grass': return plantShape(0.875, 0.125);
      case 'flower_red': case 'flower_yellow': case 'mushroom':
        return plantShape(0.625, 0.1875);
      case 'sapling': return plantShape(0.75, 0.125);
      case 'kelp': return plantShape(1, 0.125);
      case 'bamboo': return plantShape(1, 0.3125);
      case 'coral': return coralShape();
      default: return computeBlockShape(name, meta);
    }
  }
  V.selectionShape = function (id, meta) {
    meta = meta || 0;
    var key = id + ':' + meta;
    var cached = selectionCache[key];
    if (cached) return cached;
    var shape = computeSelectionShape(V.blockName(id), meta);
    selectionCache[key] = shape;
    return shape;
  };
  V.isSelectable = function (id, meta) {
    return V.selectionShape(id, meta || 0).length > 0;
  };

  /* Surface properties for the block an entity stands on / touches.
   * friction is a velocity-decay rate (1/s) for ground movement;
   * slipperiness is the 0..1 display value other modules may show. */
  V.surfaceProps = function (id, meta) {
    var name = V.blockName(id);
    var props = V.blockProps(id);
    var slip = props.slippery || SLIPPERY[name] || 0;
    var friction;
    if (name === 'blue_ice') friction = 0.55;
    else if (slip > 0) friction = 0.9;
    else if (name === 'honey_block') friction = 7;
    else if (name === 'soul_sand') friction = 8;
    else if (name === 'slime_block') friction = 9;
    else friction = 11;
    return {
      id: id,
      name: name,
      friction: friction,
      slipperiness: slip,
      speedMultiplier: SLOW_SURFACE[name] !== undefined
        ? SLOW_SURFACE[name] : 1,
      bounce: props.bounce || BOUNCY[name] || 0,
      damage: props.damage || DAMAGING[name] || 0,
      climbable: !!props.climbable,
      liquid: props.liquid || null,
      topHeight: V.blockTopHeight(id, meta || 0)
    };
  };

  /* ------------------------------------------------------------------ *
   * World access. The world module provides getBlock / getMeta and    *
   * optionally isSolidAt / setBlock. Every read here is defensive: a  *
   * missing method, a thrown error or an out-of-range coordinate all  *
   * degrade to air instead of crashing the simulation.                 *
   * ------------------------------------------------------------------ */
  V.getBlockSafe = function (world, x, y, z) {
    if (!world || typeof world.getBlock !== 'function') return 0;
    if (y < 0 || y >= (world.height || V.WORLD_H)) {
      // Below the world is bedrock-like for collision purposes only
      // when the caller asks through isSolidAt below; a raw read is
      // air so generation / rendering logic is never fooled.
      if (y < 0) return ID.bedrock !== undefined ? ID.bedrock : 11;
      return 0;
    }
    try {
      var id = world.getBlock(x, y, z);
      return (typeof id === 'number' && isFinite(id)) ? id : 0;
    } catch (err) {
      return 0;
    }
  };
  V.getMetaSafe = function (world, x, y, z) {
    if (!world || typeof world.getMeta !== 'function') return 0;
    try {
      var meta = world.getMeta(x, y, z);
      return (typeof meta === 'number' && isFinite(meta)) ? meta : 0;
    } catch (err) {
      return 0;
    }
  };
  V.setBlockSafe = function (world, x, y, z, id, meta) {
    if (!world || typeof world.setBlock !== 'function') return false;
    try {
      world.setBlock(x, y, z, id, meta || 0);
      return true;
    } catch (err) {
      return false;
    }
  };
  V.isSolidAt = function (world, x, y, z) {
    if (world && typeof world.isSolidAt === 'function') {
      try { return !!world.isSolidAt(x, y, z); } catch (err) { /* fall */ }
    }
    return V.isCollidable(V.getBlockSafe(world, x, y, z),
                          V.getMetaSafe(world, x, y, z));
  };
  // Highest collidable surface Y at a column, scanning down from
  // `fromY` (default world top). Returns -Infinity over void.
  V.groundHeightAt = function (world, x, z, fromY) {
    var bx = Math.floor(x), bz = Math.floor(z);
    var start = fromY === undefined
      ? (world && world.height ? world.height : V.WORLD_H) - 1
      : Math.floor(fromY);
    for (var y = start; y >= 0; y--) {
      var id = V.getBlockSafe(world, bx, y, bz);
      var top = V.blockTopHeight(id, V.getMetaSafe(world, bx, y, bz));
      if (top > 0) return y + top;
    }
    return -Infinity;
  };
  // First non-air block scanning down; useful for spawn / rain checks.
  V.surfaceBlockAt = function (world, x, z, fromY) {
    var bx = Math.floor(x), bz = Math.floor(z);
    var start = fromY === undefined
      ? (world && world.height ? world.height : V.WORLD_H) - 1
      : Math.floor(fromY);
    for (var y = start; y >= 0; y--) {
      var id = V.getBlockSafe(world, bx, y, bz);
      if (id !== 0) {
        return { x: bx, y: y, z: bz, id: id,
                 meta: V.getMetaSafe(world, bx, y, bz) };
      }
    }
    return null;
  };
  V.canSeeSky = function (world, x, y, z) {
    var bx = Math.floor(x), bz = Math.floor(z);
    var top = world && world.height ? world.height : V.WORLD_H;
    for (var yy = Math.floor(y) + 1; yy < top; yy++) {
      var id = V.getBlockSafe(world, bx, yy, bz);
      if (id !== 0 && !V.isTransparentId(id)) return false;
    }
    return true;
  };

  /* Collect world-space collision boxes intersecting `region`.
   * `out` may be supplied for reuse; boxes are fresh AABBs the caller
   * may keep. Fence shapes extend above their cell, so the scan
   * starts one block below the region to catch them. */
  V.collectCollisionBoxes = function (world, region, out) {
    out = out || [];
    out.length = 0;
    var x0 = Math.floor(region.minX), x1 = Math.floor(region.maxX - EPS);
    var y0 = Math.floor(region.minY) - 1;
    var y1 = Math.floor(region.maxY - EPS);
    var z0 = Math.floor(region.minZ), z1 = Math.floor(region.maxZ - EPS);
    for (var y = y0; y <= y1; y++) {
      for (var z = z0; z <= z1; z++) {
        for (var x = x0; x <= x1; x++) {
          var id = V.getBlockSafe(world, x, y, z);
          if (id === 0) continue;
          var shape = V.blockShape(id, V.getMetaSafe(world, x, y, z));
          for (var i = 0; i < shape.length; i++) {
            var s = shape[i];
            var worldBox = new AABB(
              s.minX + x, s.minY + y, s.minZ + z,
              s.maxX + x, s.maxY + y, s.maxZ + z);
            if (worldBox.intersects(region)) out.push(worldBox);
          }
        }
      }
    }
    return out;
  };
  V.boxCollides = function (world, region) {
    var x0 = Math.floor(region.minX), x1 = Math.floor(region.maxX - EPS);
    var y0 = Math.floor(region.minY) - 1;
    var y1 = Math.floor(region.maxY - EPS);
    var z0 = Math.floor(region.minZ), z1 = Math.floor(region.maxZ - EPS);
    for (var y = y0; y <= y1; y++) {
      for (var z = z0; z <= z1; z++) {
        for (var x = x0; x <= x1; x++) {
          var id = V.getBlockSafe(world, x, y, z);
          if (id === 0) continue;
          var shape = V.blockShape(id, V.getMetaSafe(world, x, y, z));
          for (var i = 0; i < shape.length; i++) {
            var s = shape[i];
            if (s.minX + x < region.maxX && s.maxX + x > region.minX &&
                s.minY + y < region.maxY && s.maxY + y > region.minY &&
                s.minZ + z < region.maxZ && s.maxZ + z > region.minZ) {
              return true;
            }
          }
        }
      }
    }
    return false;
  };
  V.entityCollides = function (world, e) {
    return V.boxCollides(world, AABB.fromEntity(e));
  };
  // Would an entity of this size fit with its feet at (x,y,z)?
  V.spaceFreeAt = function (world, x, y, z, width, height) {
    var hw = (width || 0.6) / 2;
    return !V.boxCollides(world, new AABB(
      x - hw, y, z - hw, x + hw, y + (height || 1.8), z + hw));
  };
  /* Block directly supporting an entity: the highest collidable top
   * at or just below its feet, within the entity footprint. Returns
   * {x,y,z,id,meta,topY} or null. Drives friction, step sounds,
   * bounce and surface damage. */
  V.groundBlockUnder = function (world, e, probeDepth) {
    var depth = probeDepth === undefined ? 0.25 : probeDepth;
    var hw = (e.width || 0.6) / 2;
    var x0 = Math.floor(e.x - hw), x1 = Math.floor(e.x + hw - EPS);
    var z0 = Math.floor(e.z - hw), z1 = Math.floor(e.z + hw - EPS);
    var yTop = Math.floor(e.y + EPS);
    var yBottom = Math.floor(e.y - depth);
    var best = null;
    for (var y = yTop; y >= yBottom; y--) {
      for (var z = z0; z <= z1; z++) {
        for (var x = x0; x <= x1; x++) {
          var id = V.getBlockSafe(world, x, y, z);
          if (id === 0) continue;
          var meta = V.getMetaSafe(world, x, y, z);
          var shape = V.blockShape(id, meta);
          for (var i = 0; i < shape.length; i++) {
            var s = shape[i];
            var topY = s.maxY + y;
            if (topY > e.y + 0.01 || topY < e.y - depth) continue;
            if (s.minX + x >= e.x + hw || s.maxX + x <= e.x - hw) {
              continue;
            }
            if (s.minZ + z >= e.z + hw || s.maxZ + z <= e.z - hw) {
              continue;
            }
            if (!best || topY > best.topY) {
              best = { x: x, y: y, z: z, id: id, meta: meta,
                       topY: topY };
            }
          }
        }
      }
      if (best) break;
    }
    return best;
  };
  V.hasSupport = function (world, e, probeDepth) {
    var depth = probeDepth === undefined ? 0.08 : probeDepth;
    var probe = AABB.fromEntity(e);
    probe.minY -= depth;
    probe.maxY = e.y + EPS;
    // Shrink horizontally a hair so leaning on a wall is not support.
    probe.minX += EPS; probe.maxX -= EPS;
    probe.minZ += EPS; probe.maxZ -= EPS;
    return V.boxCollides(world, probe);
  };

  /* ------------------------------------------------------------------ *
   * Entity field normalisation. Every tick entry point calls this so  *
   * partially-initialised entities from other modules still work.     *
   * ------------------------------------------------------------------ */
  V.ensureEntity = function (e, defaults) {
    defaults = defaults || {};
    if (e.x === undefined) e.x = 0;
    if (e.y === undefined) e.y = 0;
    if (e.z === undefined) e.z = 0;
    if (e.vx === undefined) e.vx = 0;
    if (e.vy === undefined) e.vy = 0;
    if (e.vz === undefined) e.vz = 0;
    if (e.width === undefined) {
      e.width = defaults.width === undefined ? 0.6 : defaults.width;
    }
    if (e.height === undefined) {
      e.height = defaults.height === undefined ? 1.8 : defaults.height;
    }
    if (e.eyeHeight === undefined) e.eyeHeight = e.height * 0.9;
    if (e.yaw === undefined) e.yaw = 0;
    if (e.pitch === undefined) e.pitch = 0;
    if (e.onGround === undefined) e.onGround = false;
    if (e.fallDistance === undefined) e.fallDistance = 0;
    if (e.age === undefined) e.age = 0;
    if (e.prevX === undefined) e.prevX = e.x;
    if (e.prevY === undefined) e.prevY = e.y;
    if (e.prevZ === undefined) e.prevZ = e.z;
    if (e.prevYaw === undefined) e.prevYaw = e.yaw;
    if (e.prevPitch === undefined) e.prevPitch = e.pitch;
    return e;
  };
  V.snapshotEntity = function (e) {
    e.prevX = e.x; e.prevY = e.y; e.prevZ = e.z;
    e.prevYaw = e.yaw || 0; e.prevPitch = e.pitch || 0;
    return e;
  };
  // Interpolated render position between the last two physics states.
  V.interpolatedPosition = function (e, alpha, out) {
    out = out || {};
    var t = V.clamp01(alpha);
    out.x = V.lerp(e.prevX === undefined ? e.x : e.prevX, e.x, t);
    out.y = V.lerp(e.prevY === undefined ? e.y : e.prevY, e.y, t);
    out.z = V.lerp(e.prevZ === undefined ? e.z : e.prevZ, e.z, t);
    out.yaw = V.lerpAngle(e.prevYaw === undefined ? e.yaw : e.prevYaw,
                          e.yaw || 0, t);
    out.pitch = V.lerp(e.prevPitch === undefined ? e.pitch : e.prevPitch,
                       e.pitch || 0, t);
    return out;
  };
  V.horizontalSpeed = function (e) {
    return Math.sqrt((e.vx || 0) * (e.vx || 0) +
                     (e.vz || 0) * (e.vz || 0));
  };
  V.speed = function (e) {
    return Math.sqrt((e.vx || 0) * (e.vx || 0) +
                     (e.vy || 0) * (e.vy || 0) +
                     (e.vz || 0) * (e.vz || 0));
  };
  V.clampVelocity = function (e, maxHorizontal, maxVertical) {
    var hs = V.horizontalSpeed(e);
    if (maxHorizontal && hs > maxHorizontal) {
      var s = maxHorizontal / hs;
      e.vx *= s; e.vz *= s;
    }
    if (maxVertical) {
      e.vy = V.clamp(e.vy, -maxVertical, maxVertical);
    }
    return e;
  };
  V.applyImpulse = function (e, ix, iy, iz) {
    V.ensureEntity(e);
    e.vx += ix; e.vy += iy; e.vz += iz;
    if (iy > 0) e.onGround = false;
    return e;
  };
  /* Knockback away from a source direction. `dir` is the direction
   * the blow travels (attacker -> victim); power 1 is a plain hit,
   * 2 a sprint hit / Knockback I, and so on. Vertical lift is capped
   * so victims pop up but do not launch. */
  V.applyKnockback = function (e, dir, power, opts) {
    V.ensureEntity(e);
    opts = opts || {};
    var strength = (power === undefined ? 1 : power) *
      (opts.strength === undefined ? 7.5 : opts.strength);
    var len = Math.sqrt(dir.x * dir.x + dir.z * dir.z);
    var dx, dz;
    if (len < 1e-9) {
      // Straight down/up blow: fall back to the victim's facing.
      var f = V.forwardXZ(e.yaw || 0, {});
      dx = -f.x; dz = -f.z;
    } else {
      dx = dir.x / len; dz = dir.z / len;
    }
    var resistance = V.clamp01(e.knockbackResistance || 0);
    var scale = strength * (1 - resistance);
    // Existing velocity toward the attacker is halved first, matching
    // the reference game's knockback feel.
    e.vx = e.vx * 0.5 + dx * scale;
    e.vz = e.vz * 0.5 + dz * scale;
    if (e.onGround || opts.alwaysLift) {
      var lift = opts.lift === undefined ? 4.2 : opts.lift;
      e.vy = Math.max(e.vy, lift * (1 - resistance * 0.5));
      e.onGround = false;
    }
    e.knockbackTimer = 0.35;
    return e;
  };
  V.knockbackFrom = function (victim, sourceX, sourceZ, power, opts) {
    return V.applyKnockback(victim,
      { x: victim.x - sourceX, y: 0, z: victim.z - sourceZ },
      power, opts);
  };

  /* ------------------------------------------------------------------ *
   * moveEntity: axis-separated swept AABB movement.                    *
   *                                                                    *
   * The entity is moved one axis at a time (Y, then X, then Z) and   *
   * each axis displacement is clipped against every block shape it   *
   * would penetrate. Because clipping is computed from the swept     *
   * region rather than the destination, fast entities cannot tunnel  *
   * through one-block walls; substepping additionally bounds the     *
   * distance travelled between collision resolutions so corner       *
   * cases stay stable at extreme speeds.                              *
   *                                                                    *
   * opts: { stepHeight, preventFallOffEdge, bounce, maxSubsteps,     *
   *         collide (default true), onCollide(axis, info) }          *
   * Results are written onto the entity: onGround, collidedX/Y/Z,    *
   * hitWall, hitCeiling, steppedUp, groundBlock, impactSpeedY.       *
   * Returns the entity. Velocity on a collided axis is zeroed,       *
   * except for a bounce surface / opts.bounce, which reflects it.    *
   * ------------------------------------------------------------------ */
  var scratchBoxes = [];
  function clipAxis(world, e, axis, delta) {
    // Largest fraction of `delta` along `axis` the entity can move
    // without penetrating any block shape. Returns the clipped delta.
    if (delta === 0) return 0;
    var box = AABB.fromEntity(e);
    var swept = box.expandToward(
      axis === 'x' ? delta : 0,
      axis === 'y' ? delta : 0,
      axis === 'z' ? delta : 0);
    var boxes = V.collectCollisionBoxes(world, swept, scratchBoxes);
    var allowed = delta;
    for (var i = 0; i < boxes.length; i++) {
      var b = boxes[i];
      // The shape must overlap the entity on the other two axes.
      if (axis !== 'x' && (b.minX >= box.maxX - EPS ||
                           b.maxX <= box.minX + EPS)) continue;
      if (axis !== 'y' && (b.minY >= box.maxY - EPS ||
                           b.maxY <= box.minY + EPS)) continue;
      if (axis !== 'z' && (b.minZ >= box.maxZ - EPS ||
                           b.maxZ <= box.minZ + EPS)) continue;
      if (delta > 0) {
        var gapPos;
        if (axis === 'x') gapPos = b.minX - box.maxX;
        else if (axis === 'y') gapPos = b.minY - box.maxY;
        else gapPos = b.minZ - box.maxZ;
        if (gapPos >= -EPS && gapPos < allowed) {
          allowed = Math.max(0, gapPos);
        }
      } else {
        var gapNeg;
        if (axis === 'x') gapNeg = b.maxX - box.minX;
        else if (axis === 'y') gapNeg = b.maxY - box.minY;
        else gapNeg = b.maxZ - box.minZ;
        if (gapNeg <= EPS && gapNeg > allowed) {
          allowed = Math.min(0, gapNeg);
        }
      }
    }
    return allowed;
  }
  function moveAxisRaw(world, e, axis, delta) {
    var allowed = clipAxis(world, e, axis, delta);
    if (axis === 'x') e.x += allowed;
    else if (axis === 'y') e.y += allowed;
    else e.z += allowed;
    return allowed;
  }
  V.moveEntity = function (world, e, dt, opts) {
    V.ensureEntity(e);
    opts = opts || {};
    dt = Math.max(0, dt || 0);
    e.collidedX = false;
    e.collidedY = false;
    e.collidedZ = false;
    e.hitWall = false;
    e.hitCeiling = false;
    e.steppedUp = false;
    e.impactSpeedY = 0;
    e.impactSpeedX = 0;
    e.impactSpeedZ = 0;
    var wasOnGround = !!e.onGround;
    if (opts.collide === false || dt === 0) {
      e.x += e.vx * dt;
      e.y += e.vy * dt;
      e.z += e.vz * dt;
      e.onGround = false;
      e.movedDistance = V.speed(e) * dt;
      return e;
    }
    var stepHeight = opts.stepHeight === undefined
      ? (e.stepHeight || 0) : opts.stepHeight;
    var maxMove = Math.max(Math.abs(e.vx), Math.abs(e.vy),
                           Math.abs(e.vz)) * dt;
    var substeps = V.clamp(
      Math.ceil(maxMove / P.maxSubstepMove), 1,
      opts.maxSubsteps || 32);
    var subDt = dt / substeps;
    var startX = e.x, startY = e.y, startZ = e.z;
    var landedThisMove = false;

    for (var step = 0; step < substeps; step++) {
      /* ---- vertical ---- */
      var vyBefore = e.vy;
      var dy = e.vy * subDt;
      if (dy !== 0) {
        var movedY = moveAxisRaw(world, e, 'y', dy);
        if (Math.abs(movedY - dy) > 1e-9) {
          e.collidedY = true;
          if (dy < 0) {
            landedThisMove = true;
            e.impactSpeedY = Math.max(e.impactSpeedY, -vyBefore);
            var ground = V.groundBlockUnder(world, e, 0.3);
            e.groundBlock = ground;
            var bounce = opts.bounce || 0;
            if (ground) {
              var surf = V.surfaceProps(ground.id, ground.meta);
              if (surf.bounce > bounce) bounce = surf.bounce;
            }
            if (bounce > 0 && vyBefore < -2.5 && !e.sneaking) {
              e.vy = -vyBefore * bounce;
              e.onGround = false;
              e.bounced = true;
              if (opts.onCollide) {
                opts.onCollide('y', { bounce: true, ground: ground,
                                      impact: -vyBefore });
              }
            } else {
              e.vy = 0;
              if (opts.onCollide) {
                opts.onCollide('y', { ground: ground,
                                      impact: -vyBefore });
              }
            }
          } else {
            e.hitCeiling = true;
            e.vy = 0;
            if (opts.onCollide) {
              opts.onCollide('y', { ceiling: true, impact: vyBefore });
            }
          }
        }
      }
      /* ---- horizontal axes, with optional step-up ---- */
      var axes = ['x', 'z'];
      for (var a = 0; a < 2; a++) {
        var axis = axes[a];
        var vel = axis === 'x' ? e.vx : e.vz;
        var delta = vel * subDt;
        if (delta === 0) continue;
        var beforePos = axis === 'x' ? e.x : e.z;
        var beforeY = e.y;
        var moved = moveAxisRaw(world, e, axis, delta);
        var collided = Math.abs(moved - delta) > 1e-9;
        if (collided && stepHeight > 0 &&
            (wasOnGround || landedThisMove || e.onGround) &&
            e.vy <= 0.01) {
          // Retry from the pre-move position, lifted by stepHeight.
          var savedX = e.x, savedZ = e.z;
          if (axis === 'x') e.x = beforePos; else e.z = beforePos;
          e.y = beforeY;
          var lifted = moveAxisRaw(world, e, 'y', stepHeight);
          var steppedMoved = 0;
          var dropped = 0;
          if (lifted > 0.01) {
            steppedMoved = moveAxisRaw(world, e, axis, delta);
            dropped = moveAxisRaw(world, e, 'y', -lifted - 0.001);
          }
          var steppedOk = lifted > 0.01 &&
            Math.abs(steppedMoved) > Math.abs(moved) + 1e-9 &&
            !V.entityCollides(world, e);
          if (steppedOk) {
            e.steppedUp = true;
            e.stepAmount = Math.max(0, e.y - beforeY);
            collided = Math.abs(steppedMoved - delta) > 1e-9;
            landedThisMove = true;
            if (dropped === 0) e.onGround = true;
          } else {
            // Restore the plain (non-stepped) result.
            e.x = savedX; e.z = savedZ; e.y = beforeY;
          }
        }
        if (opts.preventFallOffEdge && wasOnGround && !collided) {
          // Sneak-edge guard: refuse a horizontal move that leaves
          // the entity with no support within a step-down below.
          if (!V.hasSupport(world, e, stepHeight + 0.05)) {
            if (axis === 'x') e.x = beforePos; else e.z = beforePos;
            collided = true;
            e.edgeBlocked = true;
          }
        }
        if (collided) {
          if (axis === 'x') {
            e.collidedX = true;
            e.impactSpeedX = Math.max(e.impactSpeedX, Math.abs(vel));
            // Honey / slime walls: sliding down them is slowed by
            // the environment tick; here we only record contact.
            if (!opts.keepVelocityOnCollide) e.vx = 0;
          } else {
            e.collidedZ = true;
            e.impactSpeedZ = Math.max(e.impactSpeedZ, Math.abs(vel));
            if (!opts.keepVelocityOnCollide) e.vz = 0;
          }
          e.hitWall = true;
          if (opts.onCollide) {
            opts.onCollide(axis, { impact: Math.abs(vel) });
          }
        }
      }
    }
    /* ---- ground state ---- */
    if (e.vy > 0.01 && e.bounced) {
      e.onGround = false;
    } else if (landedThisMove && e.vy <= 0) {
      e.onGround = true;
    } else if (e.vy <= 0.01 && V.hasSupport(world, e, 0.08)) {
      e.onGround = true;
      if (e.vy < 0) e.vy = 0;
    } else {
      e.onGround = false;
    }
    if (e.onGround) {
      e.groundBlock = V.groundBlockUnder(world, e, 0.3);
      // Snap tiny hovering gaps so resting entities sit exactly on
      // their support and ground friction applies consistently.
      if (e.groundBlock && e.vy <= 0 &&
          e.y - e.groundBlock.topY > 0 &&
          e.y - e.groundBlock.topY < 0.081) {
        e.y = e.groundBlock.topY;
      }
    } else if (!landedThisMove) {
      e.groundBlock = null;
    }
    e.bounced = false;
    var mdx = e.x - startX, mdy = e.y - startY, mdz = e.z - startZ;
    e.movedDistance = Math.sqrt(mdx * mdx + mdy * mdy + mdz * mdz);
    e.movedHorizontal = Math.sqrt(mdx * mdx + mdz * mdz);
    return e;
  };

  /* Push an entity out of solid geometry (spawned inside a block, a
   * piston closed on it, a door shut...). Searches upward first, then
   * expanding cardinal rings. Returns true when a free spot was found
   * (or the entity was never stuck). */
  V.resolvePenetration = function (world, e, maxRadius) {
    V.ensureEntity(e);
    if (!V.entityCollides(world, e)) return true;
    var radius = maxRadius === undefined ? 3 : maxRadius;
    var ox = e.x, oy = e.y, oz = e.z;
    var candidates = [];
    var dy, dx, dz, r;
    for (dy = 0.25; dy <= 2.01; dy += 0.25) {
      candidates.push([0, dy, 0]);
    }
    for (r = 0.5; r <= radius; r += 0.5) {
      candidates.push([r, 0, 0], [-r, 0, 0], [0, 0, r], [0, 0, -r]);
      candidates.push([r, 0.5, 0], [-r, 0.5, 0],
                      [0, 0.5, r], [0, 0.5, -r]);
      candidates.push([r, 1, 0], [-r, 1, 0], [0, 1, r], [0, 1, -r]);
      candidates.push([r, 0, r], [r, 0, -r], [-r, 0, r], [-r, 0, -r]);
    }
    for (var i = 0; i < candidates.length; i++) {
      dx = candidates[i][0]; dy = candidates[i][1]; dz = candidates[i][2];
      e.x = ox + dx; e.y = oy + dy; e.z = oz + dz;
      if (!V.entityCollides(world, e)) {
        e.vx = 0; e.vy = Math.max(e.vy, 0); e.vz = 0;
        return true;
      }
    }
    e.x = ox; e.y = oy; e.z = oz;
    return false;
  };
  // Suffocation check: is the entity's head inside a full solid cube?
  V.isSuffocating = function (world, e) {
    V.ensureEntity(e);
    var eyeY = e.y + (e.eyeHeight || e.height * 0.9);
    var id = V.getBlockSafe(world, Math.floor(e.x),
                            Math.floor(eyeY), Math.floor(e.z));
    if (id === 0) return false;
    var shape = V.blockShape(id,
      V.getMetaSafe(world, Math.floor(e.x),
                    Math.floor(eyeY), Math.floor(e.z)));
    var localY = eyeY - Math.floor(eyeY);
    var localX = e.x - Math.floor(e.x);
    var localZ = e.z - Math.floor(e.z);
    for (var i = 0; i < shape.length; i++) {
      if (shape[i].containsPoint(localX, localY, localZ)) return true;
    }
    return false;
  };

  /* ------------------------------------------------------------------ *
   * Liquids and environment sampling                                   *
   * ------------------------------------------------------------------ */
  // Surface height of a liquid cell in local coords. A source block
  // sits at 7/8; flowing levels step down; a falling column fills the
  // cell. A liquid with the same liquid above it is full height.
  V.liquidHeight = function (world, x, y, z) {
    var id = V.getBlockSafe(world, x, y, z);
    var kind = V.liquidKindOf(id);
    if (!kind) return 0;
    var above = V.getBlockSafe(world, x, y + 1, z);
    if (V.liquidKindOf(above) === kind) return 1;
    var meta = V.getMetaSafe(world, x, y, z);
    if (meta & 8) return 1;
    var level = V.clamp(meta & 7, 0, 7);
    return (8 - level) / 9;
  };
  V.liquidAtPoint = function (world, x, y, z) {
    var bx = Math.floor(x), by = Math.floor(y), bz = Math.floor(z);
    var id = V.getBlockSafe(world, bx, by, bz);
    var kind = V.liquidKindOf(id);
    if (!kind) return null;
    var surface = by + V.liquidHeight(world, bx, by, bz);
    if (y > surface) return null;
    return { kind: kind, x: bx, y: by, z: bz, id: id,
             meta: V.getMetaSafe(world, bx, by, bz),
             surfaceY: surface };
  };
  /* Detailed liquid state for an entity: which liquid, how deep the
   * feet are, what fraction of the body is submerged and whether the
   * eyes are under. entityInLiquid() below is the simple contract. */
  V.liquidInfo = function (world, e) {
    V.ensureEntity(e);
    var info = {
      kind: null, depth: 0, submergedFraction: 0,
      eyeInLiquid: false, eyeKind: null, surfaceY: null,
      headAboveSurface: true
    };
    var feet = V.liquidAtPoint(world, e.x, e.y + 0.05, e.z);
    var waist = V.liquidAtPoint(world, e.x, e.y + e.height * 0.5, e.z);
    var eyeY = e.y + (e.eyeHeight || e.height * 0.9);
    var eye = V.liquidAtPoint(world, e.x, eyeY, e.z);
    var main = feet || waist;
    if (main) {
      info.kind = main.kind;
      // Walk up through stacked liquid to find the true surface.
      var surface = main.surfaceY;
      var yy = Math.floor(surface);
      var guard = 0;
      while (guard++ < 64) {
        var cell = V.liquidAtPoint(world, e.x, yy + 0.05, e.z);
        if (!cell || cell.kind !== main.kind) break;
        surface = cell.surfaceY;
        if (surface <= yy + 0.999) break;
        yy++;
      }
      info.surfaceY = surface;
      info.depth = Math.max(0, surface - e.y);
      info.submergedFraction = V.clamp01(info.depth / e.height);
      info.headAboveSurface = eyeY > surface;
    }
    if (eye) {
      info.eyeInLiquid = true;
      info.eyeKind = eye.kind;
      if (!info.kind) info.kind = eye.kind;
    }
    return info;
  };
  V.entityInLiquid = function (world, e) {
    return V.liquidInfo(world, e).kind;
  };
  V.eyeInLiquid = function (world, e) {
    V.ensureEntity(e);
    var eyeY = e.y + (e.eyeHeight || e.height * 0.9);
    var hit = V.liquidAtPoint(world, e.x, eyeY, e.z);
    return hit ? hit.kind : null;
  };
  /* Flow direction of a liquid cell, from the level gradient of its
   * neighbours. Returns a normalised XZ vector (zero for a source
   * surrounded by sources or a falling column, which pulls down). */
  V.liquidFlow = function (world, x, y, z, out) {
    out = out || {};
    out.x = 0; out.y = 0; out.z = 0;
    var id = V.getBlockSafe(world, x, y, z);
    var kind = V.liquidKindOf(id);
    if (!kind) return out;
    var meta = V.getMetaSafe(world, x, y, z);
    if (meta & 8) { out.y = -1; return out; }
    var level = meta & 7;
    var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (var i = 0; i < dirs.length; i++) {
      var nx = x + dirs[i][0], nz = z + dirs[i][1];
      var nid = V.getBlockSafe(world, nx, y, nz);
      if (V.liquidKindOf(nid) !== kind) {
        // Flowing off an edge counts as the strongest pull.
        if (!V.isCollidable(nid, V.getMetaSafe(world, nx, y, nz)) &&
            !V.isSolidAt(world, nx, y - 1, nz)) {
          out.x += dirs[i][0] * 2;
          out.z += dirs[i][1] * 2;
        }
        continue;
      }
      var nLevel = V.getMetaSafe(world, nx, y, nz) & 7;
      var diff = nLevel - level;
      out.x += dirs[i][0] * diff;
      out.z += dirs[i][1] * diff;
    }
    var len = Math.sqrt(out.x * out.x + out.z * out.z);
    if (len > 1e-9) { out.x /= len; out.z /= len; }
    return out;
  };

  /* One-call environment snapshot used by player / mob / item ticks:
   * liquid state, climbable contact, cobweb, ground surface, contact
   * damage blocks and slow surfaces. */
  V.sampleEnvironment = function (world, e) {
    V.ensureEntity(e);
    var liquid = V.liquidInfo(world, e);
    var env = {
      liquid: liquid.kind,
      liquidDepth: liquid.depth,
      submergedFraction: liquid.submergedFraction,
      eyeInLiquid: liquid.eyeInLiquid,
      eyeLiquid: liquid.eyeKind,
      surfaceY: liquid.surfaceY,
      inWater: liquid.kind === 'water',
      inLava: liquid.kind === 'lava',
      onLadder: false,
      climbable: false,
      inCobweb: false,
      inPowderSnow: false,
      ground: null,
      groundSurface: null,
      friction: 11,
      speedMultiplier: 1,
      bounce: 0,
      contactDamage: 0,
      contactDamageKind: null,
      suffocating: false,
      onFireBlock: false
    };
    var hw = (e.width || 0.6) / 2;
    var x0 = Math.floor(e.x - hw), x1 = Math.floor(e.x + hw - EPS);
    var y0 = Math.floor(e.y), y1 = Math.floor(e.y + e.height - EPS);
    var z0 = Math.floor(e.z - hw), z1 = Math.floor(e.z + hw - EPS);
    for (var y = y0; y <= y1; y++) {
      for (var z = z0; z <= z1; z++) {
        for (var x = x0; x <= x1; x++) {
          var id = V.getBlockSafe(world, x, y, z);
          if (id === 0) continue;
          var name = V.blockName(id);
          var props = V.blockProps(id);
          if (name === 'ladder' || props.climbable) {
            env.onLadder = true;
            env.climbable = true;
          }
          if (name === 'cobweb') env.inCobweb = true;
          if (name === 'powder_snow') env.inPowderSnow = true;
          if (name === 'cactus' || name === 'sweet_berry_bush') {
            if (env.contactDamage < 1) {
              env.contactDamage = 1;
              env.contactDamageKind = name;
            }
          }
          if (name === 'campfire') {
            var meta = V.getMetaSafe(world, x, y, z);
            if ((meta & 1) && e.y < y + 0.5) {
              env.onFireBlock = true;
              if (env.contactDamage < 1) {
                env.contactDamage = 1;
                env.contactDamageKind = 'campfire';
              }
            }
          }
        }
      }
    }
    var ground = V.groundBlockUnder(world, e, 0.3);
    env.ground = ground;
    if (ground) {
      var surf = V.surfaceProps(ground.id, ground.meta);
      env.groundSurface = surf;
      env.friction = surf.friction;
      env.speedMultiplier = surf.speedMultiplier;
      env.bounce = surf.bounce;
      if (surf.name === 'magma' && e.onGround && !e.sneaking) {
        if (env.contactDamage < 1) {
          env.contactDamage = 1;
          env.contactDamageKind = 'magma';
        }
      }
      if (surf.name === 'honey_block' && e.onGround) {
        env.speedMultiplier = Math.min(env.speedMultiplier, 0.4);
      }
    }
    env.suffocating = V.isSuffocating(world, e);
    return env;
  };

  /* ------------------------------------------------------------------ *
   * Fall damage. Safe up to 3 blocks, then 1 heart-half... one point *
   * per extra block (rounded down), matching the reference game.     *
   * ------------------------------------------------------------------ */
  V.fallDamage = function (distance, opts) {
    opts = opts || {};
    var safe = opts.safeDistance === undefined
      ? P.safeFallDistance : opts.safeDistance;
    if (distance <= safe) return 0;
    var damage = Math.floor(distance - safe);
    if (opts.featherFalling) {
      damage = Math.floor(damage *
        (1 - 0.12 * V.clamp(opts.featherFalling, 0, 4)));
    }
    if (opts.reduction) {
      damage = Math.floor(damage * (1 - V.clamp01(opts.reduction)));
    }
    if (opts.hayBale) damage = Math.floor(damage * 0.2);
    if (opts.sweetBerry) damage = Math.floor(damage * 0.5);
    return Math.max(0, damage);
  };
  // Landing on soft surfaces: returns a fallDamage opts fragment.
  V.landingModifier = function (world, e) {
    var ground = V.groundBlockUnder(world, e, 0.3);
    if (!ground) return {};
    var name = V.blockName(ground.id);
    if (name === 'hay_bale') return { hayBale: true };
    if (name === 'sweet_berry_bush') return { sweetBerry: true };
    if (name === 'slime_block' || name === 'bed') {
      return { safeDistance: Infinity };
    }
    if (name === 'honey_block') return { reduction: 0.8 };
    return {};
  };
  /* Track fall distance on an entity. Call once per tick after
   * movement with the pre-move Y and current environment; returns a
   * landing descriptor {landed, fallDistance, damage} on the tick the
   * entity touches ground after falling, otherwise null. */
  V.updateFallTracking = function (e, prevY, env, opts) {
    opts = opts || {};
    var wasAirborne = !e._wasOnGround;
    var fell = Math.max(0, prevY - e.y);
    var inLiquid = env && env.liquid;
    var climbing = env && env.onLadder;
    if (e.flying || inLiquid || climbing || e.onGround) {
      if (e.onGround && wasAirborne && e.fallDistance > 0.5 &&
          !e.flying && !inLiquid) {
        var distance = e.fallDistance;
        var damage = opts.noDamage ? 0
          : V.fallDamage(distance, opts.damageOpts || {});
        e.fallDistance = 0;
        e._wasOnGround = true;
        return { landed: true, fallDistance: distance,
                 damage: damage, impactSpeed: e.impactSpeedY || 0 };
      }
      if (e.onGround || inLiquid || climbing) e.fallDistance = 0;
    } else if (e.vy < 0) {
      e.fallDistance = (e.fallDistance || 0) + fell;
    } else if (e.vy > 0) {
      // Rising resets the accumulated fall: only the drop from the
      // apex counts.
      e.fallDistance = 0;
    }
    e._wasOnGround = !!e.onGround;
    return null;
  };

  /* ------------------------------------------------------------------ *
   * Generic entity physics tick (mobs, dropped items use their own   *
   * tuned variant, falling blocks, TNT...). Applies gravity, drag,   *
   * liquid buoyancy, ladder / cobweb handling and ground friction,   *
   * then moves with collision. Horizontal velocity is the caller's   *
   * responsibility (AI steering); this tick preserves it subject to  *
   * friction and drag. Returns an events array.                       *
   *                                                                    *
   * opts: { gravity, terminalVelocity, groundFriction (multiplier),  *
   *         airDrag, liquidDrag, buoyancy, stepHeight, bounce,       *
   *         applyFallDamage (bool, mutates e.health), noGravity }    *
   * ------------------------------------------------------------------ */
  V.tickEntityPhysics = function (world, e, dt, opts) {
    V.ensureEntity(e);
    opts = opts || {};
    dt = V.clamp(dt || 0, 0, 0.25);
    var events = [];
    if (dt === 0) return events;
    V.snapshotEntity(e);
    var prevY = e.y;
    var wasOnGround = !!e.onGround;
    var env = V.sampleEnvironment(world, e);
    e.env = env;
    var gravity = opts.gravity === undefined ? P.gravity : opts.gravity;
    var terminal = opts.terminalVelocity === undefined
      ? P.terminalVelocity : opts.terminalVelocity;

    if (env.inCobweb) {
      var webFactor = Math.exp(-6 * dt);
      e.vx *= webFactor;
      e.vz *= webFactor;
      e.vy = Math.max(e.vy * webFactor, -0.6);
      e.fallDistance = 0;
    } else if (env.liquid) {
      var dragRate = env.inLava ? 5.5 : 3.2;
      if (opts.liquidDrag !== undefined) dragRate = opts.liquidDrag;
      var drag = Math.exp(-dragRate * dt);
      e.vx *= drag;
      e.vz *= drag;
      // Buoyancy: accelerate upward in proportion to submersion,
      // balanced by drag so entities bob at the surface.
      var buoyancy = opts.buoyancy === undefined
        ? (env.inLava ? 14 : 22) : opts.buoyancy;
      e.vy += (gravity * 0.35 +
               buoyancy * env.submergedFraction) * dt;
      e.vy *= Math.exp(-2.4 * dt);
      var maxSink = env.inLava ? -1.2 : -3.5;
      var maxRise = env.inLava ? 1.0 : 3.0;
      e.vy = V.clamp(e.vy, maxSink, maxRise);
      // Current pushes entities along the flow.
      var flow = V.liquidFlow(world, Math.floor(e.x),
                              Math.floor(e.y + 0.2), Math.floor(e.z),
                              {});
      var flowStrength = env.inLava ? 0.6 : 1.6;
      e.vx += flow.x * flowStrength * dt;
      e.vz += flow.z * flowStrength * dt;
      e.fallDistance = 0;
      if (!wasOnGround && !e._wasInLiquid &&
          (e.impactSpeedY || 0) > 2) {
        events.push({ type: 'splash', liquid: env.liquid,
                      speed: e.impactSpeedY });
      }
    } else if (env.onLadder && !e.flying) {
      e.vy = V.clamp(e.vy, -P.climbSpeed, P.climbSpeed);
      if (e.vy < 0 && e.sneaking) e.vy = 0;
      e.fallDistance = 0;
      var ladderDrag = Math.exp(-8 * dt);
      e.vx *= ladderDrag;
      e.vz *= ladderDrag;
    } else if (!opts.noGravity && !e.flying) {
      e.vy += gravity * dt;
      if (e.vy < terminal) e.vy = terminal;
    }
    e._wasInLiquid = !!env.liquid;

    if (!env.liquid && !env.inCobweb) {
      if (e.onGround) {
        var friction = env.friction *
          (opts.groundFriction === undefined ? 1 : opts.groundFriction);
        // Callers that steer every tick (mobs) set groundFriction low
        // or re-apply velocity after; default is a firm stop.
        if (!opts.steered) {
          var f = Math.exp(-friction * dt);
          e.vx *= f;
          e.vz *= f;
        }
      } else {
        var airDrag = opts.airDrag === undefined ? 0.12 : opts.airDrag;
        var ad = Math.exp(-airDrag * dt);
        e.vx *= ad;
        e.vz *= ad;
      }
    }
    // Honey wall slide: pressing against honey slows the fall.
    if (e.hitWall && e.vy < -1.5) {
      var wallId = V.getBlockSafe(world,
        Math.floor(e.x + V.sign(e.vx || 0) * (e.width / 2 + 0.1)),
        Math.floor(e.y + 0.5), Math.floor(e.z));
      var wallIdZ = V.getBlockSafe(world, Math.floor(e.x),
        Math.floor(e.y + 0.5),
        Math.floor(e.z + V.sign(e.vz || 0) * (e.width / 2 + 0.1)));
      if (V.blockName(wallId) === 'honey_block' ||
          V.blockName(wallIdZ) === 'honey_block') {
        e.vy = Math.max(e.vy, -1.5);
        e.fallDistance = 0;
      }
    }

    V.moveEntity(world, e, dt, {
      stepHeight: opts.stepHeight,
      bounce: opts.bounce || 0,
      preventFallOffEdge: opts.preventFallOffEdge
    });
    e.age = (e.age || 0) + dt;

    var landing = V.updateFallTracking(e, prevY, env, {
      damageOpts: V.landingModifier(world, e)
    });
    if (landing) {
      events.push({ type: 'landed',
                    fallDistance: landing.fallDistance,
                    damage: landing.damage,
                    impactSpeed: landing.impactSpeed });
      if (opts.applyFallDamage && landing.damage > 0 &&
          typeof e.health === 'number') {
        e.health -= landing.damage;
        events.push({ type: 'hurt', kind: 'fall',
                      damage: landing.damage });
      }
    }
    if (env.contactDamage > 0) {
      e._contactDamageTimer = (e._contactDamageTimer || 0) - dt;
      if (e._contactDamageTimer <= 0) {
        e._contactDamageTimer = 0.5;
        events.push({ type: 'hurt', kind: env.contactDamageKind,
                      damage: env.contactDamage });
        if (opts.applyContactDamage &&
            typeof e.health === 'number') {
          e.health -= env.contactDamage;
        }
      }
    } else {
      e._contactDamageTimer = 0;
    }
    if (env.inLava) {
      e._lavaDamageTimer = (e._lavaDamageTimer || 0) - dt;
      if (e._lavaDamageTimer <= 0) {
        e._lavaDamageTimer = 0.5;
        events.push({ type: 'hurt', kind: 'lava', damage: 4 });
        if (opts.applyContactDamage &&
            typeof e.health === 'number') {
          e.health -= 4;
        }
      }
      e.onFire = Math.max(e.onFire || 0, 8);
    }
    if (e.onFire > 0) {
      e.onFire = Math.max(0, e.onFire - dt);
      if (env.inWater) e.onFire = 0;
    }
    return events;
  };

  /* Steering helper for mobs / NPCs: accelerate horizontally toward a
   * target point at up to `speed`, with a turn-rate limit so movement
   * looks organic. Returns the desired yaw. */
  V.steerToward = function (e, targetX, targetZ, speed, dt, opts) {
    V.ensureEntity(e);
    opts = opts || {};
    var dx = targetX - e.x, dz = targetZ - e.z;
    var dist = Math.sqrt(dx * dx + dz * dz);
    var desiredYaw = V.yawToward(e.x, e.z, targetX, targetZ);
    var turnRate = opts.turnRate === undefined ? 6 : opts.turnRate;
    e.yaw = V.turnToward(e.yaw || 0, desiredYaw, turnRate * dt);
    var arrive = opts.arriveRadius === undefined ? 0.4 : opts.arriveRadius;
    var targetSpeed = dist <= arrive ? 0
      : speed * V.clamp01(dist / (opts.slowRadius || 1.5));
    if (dist > arrive) targetSpeed = Math.max(targetSpeed, speed * 0.35);
    var f = V.forwardXZ(e.yaw, {});
    var accel = opts.acceleration === undefined ? 24 : opts.acceleration;
    var currentAlong = e.vx * f.x + e.vz * f.z;
    var delta = V.clamp(targetSpeed - currentAlong, -accel * dt,
                        accel * dt);
    e.vx += f.x * delta;
    e.vz += f.z * delta;
    if (opts.jumpWhenBlocked && e.hitWall && e.onGround) {
      e.vy = P.jumpVelocity * 0.92;
      e.onGround = false;
    }
    return desiredYaw;
  };
  V.stopHorizontal = function (e, dt, rate) {
    var f = Math.exp(-(rate || 10) * dt);
    e.vx *= f;
    e.vz *= f;
    if (V.horizontalSpeed(e) < 0.01) { e.vx = 0; e.vz = 0; }
    return e;
  };
  /* Soft entity-entity separation: overlapping entities push each
   * other apart horizontally. O(n^2) is fine for mob counts here;
   * use the spatial hash below for large crowds. */
  V.separateEntities = function (entities, dt, strength) {
    var push = strength === undefined ? 3.2 : strength;
    for (var i = 0; i < entities.length; i++) {
      var a = entities[i];
      if (!a || a.dead || a.noPush) continue;
      for (var j = i + 1; j < entities.length; j++) {
        var b = entities[j];
        if (!b || b.dead || b.noPush) continue;
        var dx = b.x - a.x, dz = b.z - a.z;
        var minDist = ((a.width || 0.6) + (b.width || 0.6)) / 2;
        var distSq = dx * dx + dz * dz;
        if (distSq >= minDist * minDist) continue;
        if (Math.abs((a.y + (a.height || 1.8) / 2) -
                     (b.y + (b.height || 1.8) / 2)) >
            ((a.height || 1.8) + (b.height || 1.8)) / 2) continue;
        var dist = Math.sqrt(distSq);
        var nx, nz;
        if (dist < 1e-6) {
          var angle = (i * 2.39996 + j) % (Math.PI * 2);
          nx = Math.cos(angle); nz = Math.sin(angle);
          dist = 0;
        } else {
          nx = dx / dist; nz = dz / dist;
        }
        var overlap = minDist - dist;
        var impulse = overlap * push * dt;
        var aMass = a.mass || 1, bMass = b.mass || 1;
        var total = aMass + bMass;
        a.vx -= nx * impulse * (bMass / total) * 2;
        a.vz -= nz * impulse * (bMass / total) * 2;
        b.vx += nx * impulse * (aMass / total) * 2;
        b.vz += nz * impulse * (aMass / total) * 2;
      }
    }
  };

  /* ------------------------------------------------------------------ *
   * Player controller (pure logic). The player module owns health,   *
   * inventory and input devices; this owns how a player moves.       *
   *                                                                    *
   * input: { forward, back, left, right, jump, sneak, sprint,        *
   *          yaw, pitch, toggleFly, jumpPressed }                     *
   * Booleans or 0..1 strengths. `jumpPressed` is the edge trigger     *
   * (key went down this tick) used for jump buffering and the        *
   * double-tap fly toggle; when omitted it is derived from `jump`.   *
   *                                                                    *
   * Returns an events array (landed / splashed / step / hurt /       *
   * flyToggled / drowning...) with extra properties attached:        *
   * headBob {x,y,phase,amount}, fovKick, speed, wishSpeed, env.      *
   * ------------------------------------------------------------------ */
  V.createController = function (opts) {
    opts = opts || {};
    return {
      keys: {},
      fly: !!opts.fly,
      sprint: false,
      sneak: false,
      coyoteTimer: 0,
      jumpBufferTimer: 0,
      jumpCooldown: 0,
      lastJumpPressTime: -Infinity,
      time: 0,
      stepDistance: 0,
      headBob: { x: 0, y: 0, phase: 0, amount: 0 },
      fovKick: 0,
      wasJumpHeld: false,
      wasInLiquid: false,
      airTime: 0,
      groundTime: 0,
      exhaustion: 0
    };
  };
  V.ensurePlayer = function (player) {
    V.ensureEntity(player, { width: 0.6, height: 1.8 });
    if (player.eyeHeight === undefined ||
        player.eyeHeight === player.height * 0.9) {
      player.eyeHeight = 1.62;
    }
    if (player.stepHeight === undefined) {
      player.stepHeight = P.stepHeight;
    }
    if (!player.controller) {
      player.controller = V.createController({
        fly: !!player.flying
      });
    }
    if (player.flying === undefined) {
      player.flying = !!player.controller.fly;
    }
    if (player.air === undefined) player.air = 15;
    if (player.maxAir === undefined) player.maxAir = 15;
    return player;
  };
  V.toggleFly = function (player, controller) {
    V.ensurePlayer(player);
    controller = controller || player.controller;
    if (!player.canFly && !player.creative) return false;
    controller.fly = !controller.fly;
    player.flying = controller.fly;
    if (controller.fly) {
      player.vy = Math.max(player.vy, 0);
      player.fallDistance = 0;
    }
    return controller.fly;
  };
  // Quake-style accelerate: add velocity along the wish direction,
  // capped by the projection of current velocity onto that direction.
  // Gives crisp ground control, gentle air control and ice sliding
  // (low acceleration + low friction) from one formula.
  function accelerate(e, wishX, wishZ, wishSpeed, accel, dt) {
    if (wishSpeed <= 0) return;
    var current = e.vx * wishX + e.vz * wishZ;
    var add = wishSpeed - current;
    if (add <= 0) return;
    var accelSpeed = Math.min(accel * wishSpeed * dt, add);
    e.vx += wishX * accelSpeed;
    e.vz += wishZ * accelSpeed;
  }
  V.accelerate = accelerate;
  function applyGroundFriction(e, frictionRate, dt) {
    var speed = V.horizontalSpeed(e);
    if (speed < 1e-6) return;
    var drop = speed * frictionRate * dt;
    var newSpeed = Math.max(0, speed - drop);
    // Full stop below a crawl so resting players do not drift.
    if (newSpeed < 0.02) newSpeed = 0;
    var scale = newSpeed / speed;
    e.vx *= scale;
    e.vz *= scale;
  }
  V.applyGroundFriction = applyGroundFriction;

  V.tickPlayerMovement = function (world, player, input, dt) {
    V.ensurePlayer(player);
    input = input || {};
    var c = player.controller;
    dt = V.clamp(dt || 0, 0, 0.25);
    var events = [];
    events.headBob = c.headBob;
    events.fovKick = c.fovKick;
    events.speed = 0;
    events.wishSpeed = 0;
    if (dt === 0) return events;
    V.snapshotEntity(player);
    c.time += dt;
    var prevY = player.y;
    var prevVy = player.vy;
    var wasOnGround = !!player.onGround;

    if (input.yaw !== undefined) player.yaw = input.yaw;
    if (input.pitch !== undefined) {
      player.pitch = V.clamp(input.pitch, -Math.PI / 2, Math.PI / 2);
    }
    var forwardIn = (input.forward ? 1 : 0) - (input.back ? 1 : 0);
    if (typeof input.forward === 'number' &&
        typeof input.back === 'number') {
      forwardIn = V.clamp(input.forward - input.back, -1, 1);
    }
    var strafeIn = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    if (typeof input.right === 'number' &&
        typeof input.left === 'number') {
      strafeIn = V.clamp(input.right - input.left, -1, 1);
    }
    var jumpHeld = !!input.jump;
    var jumpPressed = input.jumpPressed !== undefined
      ? !!input.jumpPressed : (jumpHeld && !c.wasJumpHeld);
    var sneakHeld = !!input.sneak;
    var sprintHeld = !!input.sprint;
    c.sneak = sneakHeld;
    player.sneaking = sneakHeld;
    c.keys = {
      forward: forwardIn > 0, back: forwardIn < 0,
      left: strafeIn < 0, right: strafeIn > 0,
      jump: jumpHeld, sneak: sneakHeld, sprint: sprintHeld
    };

    /* Fly toggling: explicit request or double-tap jump. */
    if (input.toggleFly) {
      var before = c.fly;
      if (V.toggleFly(player, c) !== before || c.fly !== before) {
        events.push({ type: 'flyToggled', flying: c.fly });
      }
    }
    if (jumpPressed) {
      c.jumpBufferTimer = 0.12;
      if ((player.canFly || player.creative) &&
          c.time - c.lastJumpPressTime < 0.3) {
        V.toggleFly(player, c);
        events.push({ type: 'flyToggled', flying: c.fly });
        c.jumpBufferTimer = 0;
      }
      c.lastJumpPressTime = c.time;
    } else {
      c.jumpBufferTimer = Math.max(0, c.jumpBufferTimer - dt);
    }
    c.wasJumpHeld = jumpHeld;
    c.jumpCooldown = Math.max(0, c.jumpCooldown - dt);
    if (wasOnGround) {
      c.coyoteTimer = 0.1;
      c.groundTime += dt;
      c.airTime = 0;
    } else {
      c.coyoteTimer = Math.max(0, c.coyoteTimer - dt);
      c.airTime += dt;
      c.groundTime = 0;
    }

    var env = V.sampleEnvironment(world, player);
    player.env = env;
    events.env = env;

    /* Wish direction in world space. */
    var fwd = V.forwardXZ(player.yaw, {});
    var right = V.rightXZ(player.yaw, {});
    var wishX = fwd.x * forwardIn + right.x * strafeIn;
    var wishZ = fwd.z * forwardIn + right.z * strafeIn;
    var wishLen = Math.sqrt(wishX * wishX + wishZ * wishZ);
    if (wishLen > 1e-9) {
      wishX /= Math.max(1, wishLen);
      wishZ /= Math.max(1, wishLen);
      wishLen = Math.min(1, wishLen);
    }

    /* Sprint rules: forward only, not sneaking, needs hunger. */
    var hungerOk = player.hunger === undefined || player.hunger > 6 ||
                   player.creative;
    var wantSprint = sprintHeld && forwardIn > 0 && !sneakHeld &&
                     hungerOk;
    if (player.hitWall && !c.fly) wantSprint = wantSprint &&
      V.horizontalSpeed(player) > 1;
    c.sprint = wantSprint;
    player.sprinting = wantSprint;

    /* Sneak posture: shorter, lower eyes. Growing back requires
     * headroom, otherwise the player stays crouched. */
    var targetHeight = sneakHeld && !c.fly ? 1.5 : 1.8;
    if (targetHeight < player.height) {
      player.height = targetHeight;
    } else if (targetHeight > player.height) {
      var probe = {
        x: player.x, y: player.y, z: player.z,
        width: player.width, height: targetHeight
      };
      if (!V.entityCollides(world, probe)) {
        player.height = targetHeight;
      }
    }
    player.eyeHeight = player.height === 1.5 ? 1.27 : 1.62;

    var wishSpeed = 0;
    var splashed = false;

    if (c.fly) {
      /* ---- creative flight ---- */
      player.flying = true;
      wishSpeed = (wantSprint || sprintHeld)
        ? P.flySprintSpeed : P.flySpeed;
      if (sneakHeld) wishSpeed = P.flySpeed * 0.6;
      var flyTargetX = wishX * wishSpeed * wishLen;
      var flyTargetZ = wishZ * wishSpeed * wishLen;
      var flyTargetY = 0;
      if (jumpHeld) flyTargetY += wishSpeed * 0.85;
      if (sneakHeld) flyTargetY -= wishSpeed * 0.85;
      var flyDamp = V.dampFactor(9, dt);
      player.vx += (flyTargetX - player.vx) * flyDamp;
      player.vz += (flyTargetZ - player.vz) * flyDamp;
      player.vy += (flyTargetY - player.vy) * flyDamp;
      player.fallDistance = 0;
    } else if (env.inCobweb) {
      /* ---- cobweb: near-immobilised, slow sink ---- */
      player.flying = false;
      wishSpeed = P.walkSpeed * 0.25;
      var webDamp = Math.exp(-7 * dt);
      player.vx = player.vx * webDamp + wishX * wishSpeed * dt * 2;
      player.vz = player.vz * webDamp + wishZ * wishSpeed * dt * 2;
      player.vy = Math.max(player.vy * webDamp - 1.2 * dt, -0.7);
      if (jumpHeld) player.vy = Math.min(player.vy + 6 * dt, 0.8);
      player.fallDistance = 0;
    } else if (env.liquid) {
      /* ---- swimming / lava wading ---- */
      player.flying = false;
      var inLava = env.inLava;
      wishSpeed = inLava ? P.lavaSpeed
        : (wantSprint ? P.swimSprintSpeed : P.swimSpeed);
      if (sneakHeld) wishSpeed *= 0.6;
      var swimAccel = inLava ? 3.5 : 7;
      accelerate(player, wishX, wishZ, wishSpeed * wishLen,
                 swimAccel, dt);
      var liquidDrag = Math.exp(-(inLava ? 4.5 : 2.6) * dt);
      player.vx *= liquidDrag;
      player.vz *= liquidDrag;
      // Gravity vs buoyancy, tuned so holding jump surfaces and
      // releasing it sinks slowly; sprint-swim aims along look dir.
      var look = V.lookDirection(player.yaw, player.pitch, {});
      if (wantSprint && !inLava && env.submergedFraction > 0.55) {
        var targetVy = look.y * P.swimSprintSpeed;
        player.vy = V.damp(player.vy, targetVy, 6, dt);
        player.vx = V.damp(player.vx, look.x * P.swimSprintSpeed,
                           3.5, dt);
        player.vz = V.damp(player.vz, look.z * P.swimSprintSpeed,
                           3.5, dt);
      } else if (jumpHeld) {
        var rise = inLava ? 1.1 : 3.4;
        player.vy = V.damp(player.vy, rise, inLava ? 4 : 8, dt);
        // Pop out of the water at a ledge: extra lift when the head
        // is above the surface and a wall is in front.
        if (!env.eyeInLiquid && player.hitWall) {
          player.vy = Math.max(player.vy, 4.6);
        }
      } else if (sneakHeld) {
        player.vy = V.damp(player.vy, inLava ? -0.8 : -2.6, 6, dt);
      } else {
        var sink = inLava ? -0.7 : -1.1;
        // Bob at the surface instead of sinking through it.
        if (env.surfaceY !== null &&
            player.y + player.eyeHeight > env.surfaceY &&
            env.submergedFraction < 0.75) {
          sink = 0.4;
        }
        player.vy = V.damp(player.vy, sink, 3.5, dt);
      }
      player.vy = V.clamp(player.vy, inLava ? -1.6 : -4,
                          inLava ? 1.6 : 4.8);
      // Current.
      var flow = V.liquidFlow(world, Math.floor(player.x),
                              Math.floor(player.y + 0.2),
                              Math.floor(player.z), {});
      player.vx += flow.x * (inLava ? 0.5 : 1.4) * dt;
      player.vz += flow.z * (inLava ? 0.5 : 1.4) * dt;
      if (!c.wasInLiquid && prevVy < -3) splashed = true;
      player.fallDistance = 0;
    } else if (env.onLadder) {
      /* ---- ladder climbing ---- */
      player.flying = false;
      wishSpeed = P.walkSpeed * 0.55;
      accelerate(player, wishX, wishZ, wishSpeed * wishLen, 14, dt);
      applyGroundFriction(player, 6, dt);
      var facingWall = forwardIn > 0;
      if (jumpHeld || facingWall) {
        player.vy = P.climbSpeed;
      } else if (sneakHeld) {
        player.vy = 0;
      } else {
        player.vy = Math.max(player.vy + P.gravity * 0.25 * dt,
                             -P.climbSpeed);
      }
      player.fallDistance = 0;
    } else {
      /* ---- ordinary ground / air movement ---- */
      player.flying = false;
      if (sneakHeld) wishSpeed = P.sneakSpeed;
      else if (wantSprint) wishSpeed = P.sprintSpeed;
      else wishSpeed = P.walkSpeed;
      wishSpeed *= env.speedMultiplier;
      if (player.speedMultiplier) wishSpeed *= player.speedMultiplier;
      if (wasOnGround) {
        var frictionRate = env.friction;
        applyGroundFriction(player, frictionRate, dt);
        var groundAccel = env.friction < 2 ? 1.6 : 11;
        accelerate(player, wishX, wishZ, wishSpeed * wishLen,
                   groundAccel, dt);
      } else {
        var airAccel = wantSprint ? 2.6 : 2.0;
        accelerate(player, wishX, wishZ, wishSpeed * wishLen,
                   airAccel, dt);
        var airDrag = Math.exp(-0.1 * dt);
        player.vx *= airDrag;
        player.vz *= airDrag;
      }
      /* Jumping, with coyote time and input buffering. */
      var canJump = wasOnGround || c.coyoteTimer > 0;
      if (c.jumpBufferTimer > 0 && canJump && c.jumpCooldown <= 0) {
        player.vy = P.jumpVelocity;
        if (wantSprint) {
          // Sprint-jump boost along facing.
          player.vx += fwd.x * 1.7;
          player.vz += fwd.z * 1.7;
        }
        player.onGround = false;
        c.coyoteTimer = 0;
        c.jumpBufferTimer = 0;
        c.jumpCooldown = 0.08;
        events.push({ type: 'jumped', sprint: wantSprint });
        c.exhaustion += wantSprint ? 0.2 : 0.05;
      } else {
        player.vy += P.gravity * dt;
        if (player.vy < P.terminalVelocity) {
          player.vy = P.terminalVelocity;
        }
      }
    }
    c.wasInLiquid = !!env.liquid;

    /* Honey wall slide caps fall speed and cancels fall damage. */
    if (!c.fly && !env.liquid && player.hitWall &&
        player.vy < -1.5) {
      var hw = player.width / 2 + 0.08;
      var wallNames = [
        V.blockName(V.getBlockSafe(world,
          Math.floor(player.x + hw), Math.floor(player.y + 0.6),
          Math.floor(player.z))),
        V.blockName(V.getBlockSafe(world,
          Math.floor(player.x - hw), Math.floor(player.y + 0.6),
          Math.floor(player.z))),
        V.blockName(V.getBlockSafe(world,
          Math.floor(player.x), Math.floor(player.y + 0.6),
          Math.floor(player.z + hw))),
        V.blockName(V.getBlockSafe(world,
          Math.floor(player.x), Math.floor(player.y + 0.6),
          Math.floor(player.z - hw)))
      ];
      if (wallNames.indexOf('honey_block') >= 0) {
        player.vy = Math.max(player.vy, -1.5);
        player.fallDistance = 0;
        events.push({ type: 'honeySlide' });
      }
    }

    /* Move with collision. Sneaking on the ground guards edges. */
    V.moveEntity(world, player, dt, {
      stepHeight: c.fly ? 0 : P.stepHeight,
      preventFallOffEdge: sneakHeld && wasOnGround && !c.fly &&
        !env.liquid
    });
    player.age = (player.age || 0) + dt;

    /* Landing / fall damage (reported, not applied: player module
     * owns health, armour and game mode rules). */
    var landing = V.updateFallTracking(player, prevY, env, {
      damageOpts: V.landingModifier(world, player)
    });
    if (landing) {
      events.push({
        type: 'landed',
        fallDistance: landing.fallDistance,
        damage: player.creative ? 0 : landing.damage,
        impactSpeed: landing.impactSpeed,
        ground: player.groundBlock
      });
      c.headBob.amount = Math.min(1,
        c.headBob.amount + landing.fallDistance * 0.08);
    }
    if (splashed) {
      events.push({ type: 'splashed', liquid: env.liquid,
                    speed: -prevVy });
    }
    if (env.liquid && !wasOnGround && prevVy < -6 &&
        player.onGround) {
      events.push({ type: 'splashLand', liquid: env.liquid });
    }

    /* Contact / lava damage reporting, throttled to 2 per second. */
    if (env.contactDamage > 0 && !player.creative) {
      player._contactDamageTimer =
        (player._contactDamageTimer || 0) - dt;
      if (player._contactDamageTimer <= 0) {
        player._contactDamageTimer = 0.5;
        events.push({ type: 'hurt', kind: env.contactDamageKind,
                      damage: env.contactDamage });
      }
    }
    if (env.inLava && !player.creative) {
      player._lavaDamageTimer = (player._lavaDamageTimer || 0) - dt;
      if (player._lavaDamageTimer <= 0) {
        player._lavaDamageTimer = 0.5;
        events.push({ type: 'hurt', kind: 'lava', damage: 4 });
      }
      player.onFire = Math.max(player.onFire || 0, 8);
    }
    if (player.onFire > 0) {
      player.onFire = Math.max(0, player.onFire - dt);
      if (env.inWater) player.onFire = 0;
    }
    if (env.suffocating && !player.creative) {
      player._suffocateTimer = (player._suffocateTimer || 0) - dt;
      if (player._suffocateTimer <= 0) {
        player._suffocateTimer = 0.5;
        events.push({ type: 'hurt', kind: 'suffocation', damage: 1 });
      }
    }

    /* Breathing. */
    if (env.eyeInLiquid && env.eyeLiquid === 'water' &&
        !player.creative) {
      player.air -= dt;
      if (player.air <= 0) {
        player.air = 0;
        player._drownTimer = (player._drownTimer || 0) - dt;
        if (player._drownTimer <= 0) {
          player._drownTimer = 1;
          events.push({ type: 'hurt', kind: 'drowning', damage: 2 });
        }
      }
    } else {
      player.air = Math.min(player.maxAir, player.air + dt * 4);
    }

    /* Footsteps, head bob, FOV kick, exhaustion. */
    var horizSpeed = V.horizontalSpeed(player);
    var movedHoriz = player.movedHorizontal || 0;
    if (player.onGround && !c.fly && movedHoriz > 0) {
      c.stepDistance += movedHoriz;
      var stride = sneakHeld ? 1.7 : (wantSprint ? 2.7 : 2.2);
      if (c.stepDistance >= stride) {
        c.stepDistance = 0;
        events.push({
          type: 'step',
          block: player.groundBlock,
          volume: sneakHeld ? 0.25 : (wantSprint ? 1 : 0.7),
          pitch: 0.95 + ((c.time * 37) % 1) * 0.1
        });
      }
      c.exhaustion += movedHoriz * (wantSprint ? 0.02 : 0.002);
    }
    if (env.liquid && movedHoriz > 0) {
      c.exhaustion += movedHoriz * 0.01;
    }
    var bobTarget = (player.onGround && !c.fly)
      ? V.clamp01(horizSpeed / P.sprintSpeed) : 0;
    c.headBob.amount = V.damp(c.headBob.amount, bobTarget, 8, dt);
    if (player.onGround && movedHoriz > 0) {
      c.headBob.phase += movedHoriz * 1.55;
    }
    c.headBob.y = Math.sin(c.headBob.phase * 2) * 0.045 *
      c.headBob.amount;
    c.headBob.x = Math.sin(c.headBob.phase) * 0.03 * c.headBob.amount;
    var fovTarget = 0;
    if (wantSprint && horizSpeed > P.walkSpeed) fovTarget = 0.1;
    if (c.fly && sprintHeld) fovTarget = 0.14;
    if (env.eyeInLiquid) fovTarget = -0.08;
    c.fovKick = V.damp(c.fovKick, fovTarget, 7, dt);

    events.headBob = c.headBob;
    events.fovKick = c.fovKick;
    events.speed = horizSpeed;
    events.wishSpeed = wishSpeed;
    events.sprinting = wantSprint;
    events.sneaking = sneakHeld;
    events.flying = c.fly;
    return events;
  };
  /* Convenience: run the controller at a fixed timestep, splitting a
   * large frame dt into stable substeps. Events are concatenated. */
  V.tickPlayerMovementFixed = function (world, player, input, dt,
                                        stepHz) {
    var step = 1 / (stepHz || 60);
    var remaining = dt;
    var all = [];
    var guard = 0;
    while (remaining > 1e-9 && guard++ < 32) {
      var slice = Math.min(step, remaining);
      var evts = V.tickPlayerMovement(world, player, input, slice);
      for (var i = 0; i < evts.length; i++) all.push(evts[i]);
      all.headBob = evts.headBob;
      all.fovKick = evts.fovKick;
      all.speed = evts.speed;
      all.wishSpeed = evts.wishSpeed;
      all.env = evts.env;
      remaining -= slice;
      // Edge triggers only fire on the first slice.
      if (input && input.jumpPressed) {
        input = Object.assign({}, input, { jumpPressed: false,
                                          toggleFly: false });
      }
    }
    return all;
  };

  /* ------------------------------------------------------------------ *
   * Raycasting: Amanatides & Woo voxel traversal (DDA). Each cell    *
   * the ray enters is tested against the block's selection shape     *
   * (or collision shape with opts.collisionOnly), so slabs, doors,   *
   * stairs, torches and crops report their true hit point and face   *
   * instead of the full cube. A ray that slips past a partial shape  *
   * continues into the next cell.                                      *
   *                                                                    *
   * opts: { liquids: false, collisionOnly: false, ignoreIds: [],     *
   *         onlyIds: null, ignoreTransparent: false }                 *
   * Returns {x,y,z,id,meta,nx,ny,nz,face,dist,point,placeX...} or    *
   * null. `place*` is the adjacent cell a placed block would occupy. *
   * ------------------------------------------------------------------ */
  function idSet(list) {
    if (!list) return null;
    if (list instanceof Set) return list;
    var set = new Set();
    for (var i = 0; i < list.length; i++) set.add(list[i]);
    return set;
  }
  function raycastCellShape(world, bx, by, bz, origin, dir, maxDist,
                            opts, ignore, only) {
    var id = V.getBlockSafe(world, bx, by, bz);
    if (id === 0) return null;
    if (ignore && ignore.has(id)) return null;
    if (only && !only.has(id)) return null;
    var kind = V.liquidKindOf(id);
    var meta = V.getMetaSafe(world, bx, by, bz);
    var shapes;
    if (kind) {
      if (!opts.liquids) return null;
      var h = V.liquidHeight(world, bx, by, bz);
      shapes = [box(0, 0, 0, 1, h, 1)];
    } else if (opts.collisionOnly) {
      shapes = V.blockShape(id, meta);
    } else {
      shapes = V.selectionShape(id, meta);
    }
    if (!shapes.length) return null;
    if (opts.ignoreTransparent && V.isTransparentId(id) && !kind) {
      return null;
    }
    var best = null;
    for (var i = 0; i < shapes.length; i++) {
      var s = shapes[i];
      var worldBox = new AABB(s.minX + bx, s.minY + by, s.minZ + bz,
                              s.maxX + bx, s.maxY + by, s.maxZ + bz);
      var hit = V.rayIntersectAABB(origin, dir, worldBox, maxDist);
      if (!hit) continue;
      // The entry point must lie in (or on) this cell; a shape that
      // pokes into a neighbour (fence top) is claimed by its own
      // cell, which the DDA may visit later, so allow a small margin.
      if (!best || hit.t < best.t) best = hit;
    }
    if (!best) return null;
    return { id: id, meta: meta, t: best.t,
             nx: best.nx, ny: best.ny, nz: best.nz };
  }
  V.raycast = function (world, origin, dir, maxDist, opts) {
    opts = opts || {};
    maxDist = maxDist === undefined ? 6 : maxDist;
    var len = vec3.length(dir);
    if (len < 1e-12 || maxDist <= 0) return null;
    var d = { x: dir.x / len, y: dir.y / len, z: dir.z / len };
    var ignore = idSet(opts.ignoreIds);
    var only = idSet(opts.onlyIds);
    var bx = Math.floor(origin.x);
    var by = Math.floor(origin.y);
    var bz = Math.floor(origin.z);
    var stepX = d.x > 0 ? 1 : -1;
    var stepY = d.y > 0 ? 1 : -1;
    var stepZ = d.z > 0 ? 1 : -1;
    var tDeltaX = Math.abs(d.x) < 1e-12 ? Infinity : Math.abs(1 / d.x);
    var tDeltaY = Math.abs(d.y) < 1e-12 ? Infinity : Math.abs(1 / d.y);
    var tDeltaZ = Math.abs(d.z) < 1e-12 ? Infinity : Math.abs(1 / d.z);
    var tMaxX = Math.abs(d.x) < 1e-12 ? Infinity
      : ((d.x > 0 ? bx + 1 - origin.x : origin.x - bx) * tDeltaX);
    var tMaxY = Math.abs(d.y) < 1e-12 ? Infinity
      : ((d.y > 0 ? by + 1 - origin.y : origin.y - by) * tDeltaY);
    var tMaxZ = Math.abs(d.z) < 1e-12 ? Infinity
      : ((d.z > 0 ? bz + 1 - origin.z : origin.z - bz) * tDeltaZ);
    var nx = 0, ny = 0, nz = 0;
    var t = 0;
    var maxSteps = Math.ceil(maxDist * 3) + 8;
    for (var i = 0; i < maxSteps; i++) {
      var cellHit = raycastCellShape(world, bx, by, bz, origin, d,
                                     maxDist, opts, ignore, only);
      if (cellHit) {
        // Prefer the DDA entry normal when the shape test started
        // inside the shape (t=0) but we entered the cell through a
        // known face.
        var hnx = cellHit.nx, hny = cellHit.ny, hnz = cellHit.nz;
        if (hnx === 0 && hny === 0 && hnz === 0 && i > 0) {
          hnx = nx; hny = ny; hnz = nz;
        }
        var dist = Math.max(cellHit.t, i === 0 ? 0 : t - 1e-9);
        if (cellHit.t > 0) dist = cellHit.t;
        var point = {
          x: origin.x + d.x * dist,
          y: origin.y + d.y * dist,
          z: origin.z + d.z * dist
        };
        return {
          x: bx, y: by, z: bz,
          id: cellHit.id, meta: cellHit.meta,
          nx: hnx, ny: hny, nz: hnz,
          face: V.faceFromNormal(hnx, hny, hnz),
          dist: dist,
          point: point,
          placeX: bx + hnx, placeY: by + hny, placeZ: bz + hnz,
          inside: cellHit.t === 0 && i === 0
        };
      }
      // Advance to the next cell boundary.
      if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
        bx += stepX;
        t = tMaxX;
        tMaxX += tDeltaX;
        nx = -stepX; ny = 0; nz = 0;
      } else if (tMaxY <= tMaxZ) {
        by += stepY;
        t = tMaxY;
        tMaxY += tDeltaY;
        nx = 0; ny = -stepY; nz = 0;
      } else {
        bz += stepZ;
        t = tMaxZ;
        tMaxZ += tDeltaZ;
        nx = 0; ny = 0; nz = -stepZ;
      }
      if (t > maxDist) return null;
    }
    return null;
  };
  /* Every block hit along a ray, nearest first. Implemented by
   * re-casting from just past each hit, so partial shapes behave
   * exactly as in raycast(). */
  V.raycastAll = function (world, origin, dir, maxDist, opts) {
    opts = opts || {};
    var limit = opts.limit || 16;
    var hits = [];
    var len = vec3.length(dir);
    if (len < 1e-12) return hits;
    var d = { x: dir.x / len, y: dir.y / len, z: dir.z / len };
    var travelled = 0;
    var cursor = { x: origin.x, y: origin.y, z: origin.z };
    while (hits.length < limit && travelled < maxDist) {
      var hit = V.raycast(world, cursor, d, maxDist - travelled, opts);
      if (!hit) break;
      hit.dist += travelled;
      hits.push(hit);
      var advance = Math.max(hit.dist - travelled, 0) + 0.001;
      travelled += advance;
      cursor = {
        x: origin.x + d.x * travelled,
        y: origin.y + d.y * travelled,
        z: origin.z + d.z * travelled
      };
      if (hit.inside) break;
    }
    return hits;
  };
  /* Nearest entity whose (optionally expanded) box the ray enters.
   * Skips dead / spectator entities and `exclude` (entity or array).
   * Returns {entity, dist, point, nx,ny,nz, face} or null. */
  V.raycastEntity = function (entities, origin, dir, maxDist, exclude,
                              opts) {
    opts = opts || {};
    maxDist = maxDist === undefined ? 6 : maxDist;
    var len = vec3.length(dir);
    if (len < 1e-12 || !entities) return null;
    var d = { x: dir.x / len, y: dir.y / len, z: dir.z / len };
    var excluded = new Set();
    if (exclude) {
      if (Array.isArray(exclude)) {
        exclude.forEach(function (e) { excluded.add(e); });
      } else excluded.add(exclude);
    }
    var expand = opts.expand === undefined ? 0.1 : opts.expand;
    var best = null;
    for (var i = 0; i < entities.length; i++) {
      var e = entities[i];
      if (!e || excluded.has(e)) continue;
      if (e.dead || e.spectator || e.noHit) continue;
      if (opts.filter && !opts.filter(e)) continue;
      V.ensureEntity(e);
      var boxE = AABB.fromEntity(e).expand(expand, expand, expand);
      var hit = V.rayIntersectAABB(origin, d, boxE, maxDist);
      if (!hit) continue;
      if (hit.t === 0 && opts.ignoreInside) continue;
      if (!best || hit.t < best.dist) {
        best = {
          entity: e,
          dist: hit.t,
          nx: hit.nx, ny: hit.ny, nz: hit.nz,
          face: V.faceFromNormal(hit.nx, hit.ny, hit.nz),
          point: {
            x: origin.x + d.x * hit.t,
            y: origin.y + d.y * hit.t,
            z: origin.z + d.z * hit.t
          },
          headshot: (origin.y + d.y * hit.t) >
            e.y + (e.height || 1.8) * 0.82
        };
      }
    }
    return best;
  };
  V.raycastEntities = function (entities, origin, dir, maxDist,
                                exclude, opts) {
    opts = opts || {};
    var results = [];
    var remaining = (entities || []).slice();
    var guard = 0;
    while (guard++ < 64) {
      var hit = V.raycastEntity(remaining, origin, dir, maxDist,
                                exclude, opts);
      if (!hit) break;
      results.push(hit);
      remaining.splice(remaining.indexOf(hit.entity), 1);
    }
    return results;
  };
  /* Clear line of sight between two points. Transparent blocks
   * (glass, leaves...) can be ignored with opts.ignoreTransparent;
   * liquids never block sight. Endpoints inside a block count as
   * blocked unless the hit is at the very end. */
  V.lineOfSight = function (world, a, b, opts) {
    opts = opts || {};
    var dir = vec3.sub(b, a, {});
    var dist = vec3.length(dir);
    if (dist < 1e-9) return true;
    var hit = V.raycast(world, a, dir, dist, {
      collisionOnly: opts.collisionOnly !== false,
      ignoreTransparent: !!opts.ignoreTransparent,
      ignoreIds: opts.ignoreIds,
      liquids: false
    });
    if (!hit) return true;
    return hit.dist >= dist - 0.05;
  };
  V.canEntitySee = function (world, viewer, target, opts) {
    var eye = vec3.eyeOf(viewer, {});
    var centre = vec3.centerOf(target, {});
    if (!V.lineOfSight(world, eye, centre, opts)) {
      var head = { x: target.x,
                   y: target.y + (target.height || 1.8) * 0.9,
                   z: target.z };
      return V.lineOfSight(world, eye, head, opts);
    }
    return true;
  };
  /* Melee swing: entity ray from the attacker's eyes, blocked by
   * walls. Returns the raycastEntity hit or null. */
  V.meleeHit = function (world, attacker, entities, reach, opts) {
    opts = opts || {};
    reach = reach === undefined ? 3.5 : reach;
    var eye = vec3.eyeOf(attacker, {});
    var dir = V.lookDirection(attacker.yaw || 0,
                              attacker.pitch || 0, {});
    var entityHit = V.raycastEntity(entities, eye, dir, reach,
                                    attacker, opts);
    if (!entityHit) return null;
    var blockHit = V.raycast(world, eye, dir, reach,
                             { collisionOnly: true });
    if (blockHit && blockHit.dist < entityHit.dist - 0.05) {
      return null;
    }
    return entityHit;
  };
  /* Block the player is looking at, from eyes + yaw/pitch. */
  V.lookedAtBlock = function (world, player, reach, opts) {
    var eye = vec3.eyeOf(player, {});
    var dir = V.lookDirection(player.yaw || 0, player.pitch || 0, {});
    return V.raycast(world, eye, dir,
                     reach === undefined ? 5 : reach, opts);
  };
  /* Where a block would be placed from a hit, honouring the rule
   * that clicking a replaceable block (grass tuft, snow layer, wire)
   * places into its own cell. */
  V.placementCell = function (world, hit) {
    if (!hit) return null;
    var name = V.blockName(hit.id);
    var replaceable = {
      tall_grass: 1, flower_red: 1, flower_yellow: 1, mushroom: 1,
      sapling: 1, redstone_wire: 1, snow: 1, water: 1, lava: 1,
      kelp: 1, wheat_crop: 1, torch: 0, rail: 1, cobweb: 1
    };
    if (replaceable[name]) {
      return { x: hit.x, y: hit.y, z: hit.z, replace: true };
    }
    return { x: hit.placeX, y: hit.placeY, z: hit.placeZ,
             replace: false };
  };
  V.canPlaceBlockAt = function (world, x, y, z, id, meta, entities) {
    var existing = V.getBlockSafe(world, x, y, z);
    var existingName = V.blockName(existing);
    var replaceable = existing === 0 ||
      V.liquidKindOf(existing) !== null ||
      ['tall_grass', 'flower_red', 'flower_yellow', 'mushroom',
       'sapling', 'redstone_wire', 'snow', 'kelp', 'wheat_crop',
       'rail', 'cobweb'].indexOf(existingName) >= 0;
    if (!replaceable) return false;
    if (entities && V.isCollidable(id, meta || 0)) {
      var shape = V.blockShape(id, meta || 0);
      for (var i = 0; i < entities.length; i++) {
        var e = entities[i];
        if (!e || e.dead) continue;
        var eBox = AABB.fromEntity(e);
        for (var j = 0; j < shape.length; j++) {
          var s = shape[j];
          var worldBox = new AABB(s.minX + x, s.minY + y, s.minZ + z,
                                  s.maxX + x, s.maxY + y,
                                  s.maxZ + z);
          if (worldBox.intersects(eBox)) return false;
        }
      }
    }
    return true;
  };
  /* Fraction of sample points on an entity box visible from a point;
   * the occlusion term for explosions and ranged AI. */
  V.exposureFraction = function (world, from, e) {
    V.ensureEntity(e);
    var hw = e.width / 2;
    var samples = [
      [e.x, e.y + e.height * 0.9, e.z],
      [e.x, e.y + e.height * 0.5, e.z],
      [e.x, e.y + 0.1, e.z],
      [e.x - hw, e.y + e.height * 0.5, e.z],
      [e.x + hw, e.y + e.height * 0.5, e.z],
      [e.x, e.y + e.height * 0.5, e.z - hw],
      [e.x, e.y + e.height * 0.5, e.z + hw],
      [e.x - hw, e.y + 0.1, e.z - hw],
      [e.x + hw, e.y + 0.1, e.z + hw]
    ];
    var visible = 0;
    for (var i = 0; i < samples.length; i++) {
      var target = { x: samples[i][0], y: samples[i][1],
                     z: samples[i][2] };
      if (V.lineOfSight(world, from, target,
                        { collisionOnly: true })) {
        visible++;
      }
    }
    return visible / samples.length;
  };

  /* ------------------------------------------------------------------ *
   * Projectiles. A projectile is an entity-shaped object with kind,  *
   * damage fields and a stuck state. tickProjectile integrates one   *
   * step with segment tests against blocks and entities, so even a   *
   * full-power arrow (60 blocks/s) cannot tunnel. It returns events; *
   * applying damage / teleporting the pearl owner is the caller's    *
   * job, guided by the event payloads.                               *
   * ------------------------------------------------------------------ */
  V.PROJECTILE_KINDS = {
    arrow:          { gravity: -20, drag: 0.12, waterDrag: 3.2,
                      damageFactor: 0.55, baseDamage: 2,
                      knockback: 0.6, pickupable: true,
                      sticks: true, width: 0.25, height: 0.25 },
    spectral_arrow: { gravity: -20, drag: 0.12, waterDrag: 3.2,
                      damageFactor: 0.55, baseDamage: 2,
                      knockback: 0.6, pickupable: false,
                      sticks: true, width: 0.25, height: 0.25,
                      glowTicks: 200 },
    trident:        { gravity: -20, drag: 0.1, waterDrag: 0.4,
                      damageFactor: 0.62, baseDamage: 4,
                      knockback: 0.8, pickupable: true,
                      sticks: true, width: 0.3, height: 0.3 },
    snowball:       { gravity: -14, drag: 0.18, waterDrag: 3.5,
                      damageFactor: 0, baseDamage: 0,
                      knockback: 0.5, pickupable: false,
                      sticks: false, width: 0.25, height: 0.25,
                      hurtsBlaze: 3 },
    egg:            { gravity: -14, drag: 0.18, waterDrag: 3.5,
                      damageFactor: 0, baseDamage: 0,
                      knockback: 0.5, pickupable: false,
                      sticks: false, width: 0.25, height: 0.25,
                      chickenChance: 0.125 },
    ender_pearl:    { gravity: -14, drag: 0.14, waterDrag: 3.0,
                      damageFactor: 0, baseDamage: 0,
                      knockback: 0, pickupable: false,
                      sticks: false, width: 0.25, height: 0.25,
                      teleport: true, teleportDamage: 5 },
    splash_potion:  { gravity: -14, drag: 0.18, waterDrag: 3.5,
                      damageFactor: 0, baseDamage: 0,
                      knockback: 0, pickupable: false,
                      sticks: false, width: 0.25, height: 0.25,
                      splashRadius: 4 },
    lingering_potion: { gravity: -14, drag: 0.18, waterDrag: 3.5,
                      damageFactor: 0, baseDamage: 0,
                      knockback: 0, pickupable: false,
                      sticks: false, width: 0.25, height: 0.25,
                      splashRadius: 3, lingering: true },
    experience_bottle: { gravity: -14, drag: 0.18, waterDrag: 3.5,
                      damageFactor: 0, baseDamage: 0,
                      knockback: 0, pickupable: false,
                      sticks: false, width: 0.25, height: 0.25,
                      xpDrop: [3, 11] },
    fireball:       { gravity: 0, drag: 0.02, waterDrag: 1.5,
                      damageFactor: 0, baseDamage: 6,
                      knockback: 1, pickupable: false,
                      sticks: false, width: 0.6, height: 0.6,
                      explosive: 1 },
    small_fireball: { gravity: 0, drag: 0.02, waterDrag: 1.5,
                      damageFactor: 0, baseDamage: 5,
                      knockback: 0.6, pickupable: false,
                      sticks: false, width: 0.3, height: 0.3,
                      ignites: true },
    wither_skull:   { gravity: 0, drag: 0.02, waterDrag: 1.5,
                      damageFactor: 0, baseDamage: 8,
                      knockback: 1, pickupable: false,
                      sticks: false, width: 0.6, height: 0.6,
                      explosive: 1, witherEffect: true },
    dragon_fireball: { gravity: 0, drag: 0.02, waterDrag: 1.5,
                      damageFactor: 0, baseDamage: 6,
                      knockback: 1, pickupable: false,
                      sticks: false, width: 1, height: 1,
                      lingering: true },
    llama_spit:     { gravity: -10, drag: 0.16, waterDrag: 3,
                      damageFactor: 0, baseDamage: 1,
                      knockback: 0.4, pickupable: false,
                      sticks: false, width: 0.25, height: 0.25 },
    shulker_bullet: { gravity: 0, drag: 0, waterDrag: 0,
                      damageFactor: 0, baseDamage: 4,
                      knockback: 0.4, pickupable: false,
                      sticks: false, width: 0.3, height: 0.3,
                      homing: true, levitation: true },
    fishing_bobber: { gravity: -16, drag: 0.2, waterDrag: 2.5,
                      damageFactor: 0, baseDamage: 0,
                      knockback: 0, pickupable: false,
                      sticks: false, width: 0.25, height: 0.25,
                      bobber: true }
  };
  var projectileSerial = 1;
  V.createProjectile = function (kind, x, y, z, vx, vy, vz, opts) {
    opts = opts || {};
    var spec = V.PROJECTILE_KINDS[kind] || V.PROJECTILE_KINDS.arrow;
    var p = {
      id: 'proj-' + (projectileSerial++),
      kind: kind,
      isProjectile: true,
      x: x, y: y, z: z,
      vx: vx || 0, vy: vy || 0, vz: vz || 0,
      width: spec.width, height: spec.height,
      yaw: 0, pitch: 0,
      onGround: false,
      fallDistance: 0,
      age: 0,
      life: opts.life === undefined ? 60 : opts.life,
      stuck: false,
      stuckBlock: null,
      stuckTimer: 0,
      dead: false,
      owner: opts.owner || null,
      ownerId: opts.ownerId || (opts.owner && opts.owner.id) || null,
      damageBonus: opts.damageBonus || 0,
      powerLevel: opts.powerLevel || 0,
      punchLevel: opts.punchLevel || 0,
      flame: !!opts.flame,
      crit: !!opts.crit,
      pierce: opts.pierce || 0,
      hitEntities: [],
      gravityScale: opts.gravityScale === undefined
        ? 1 : opts.gravityScale,
      target: opts.target || null,
      effect: opts.effect || null,
      inWater: false
    };
    V.updateProjectileOrientation(p);
    V.snapshotEntity(p);
    return p;
  };
  V.updateProjectileOrientation = function (p) {
    var horiz = Math.sqrt(p.vx * p.vx + p.vz * p.vz);
    if (horiz > 1e-6 || Math.abs(p.vy) > 1e-6) {
      p.yaw = Math.atan2(-p.vx, -p.vz);
      p.pitch = Math.atan2(p.vy, horiz);
    }
    return p;
  };
  // Bow draw -> arrow speed multiplier (0..1, full at ~1 second).
  V.bowPower = function (chargeSeconds) {
    var t = V.clamp01(chargeSeconds / 1.0);
    return (t * t + t * 2) / 3;
  };
  V.bowArrowSpeed = function (chargeSeconds) {
    return 3 + V.bowPower(chargeSeconds) * 57;
  };
  /* Shoot from an entity's eyes along its look direction, with
   * optional spread (radians, gaussian-ish) and speed. */
  V.shootProjectile = function (kind, shooter, opts) {
    opts = opts || {};
    V.ensureEntity(shooter);
    var yaw = opts.yaw === undefined ? (shooter.yaw || 0) : opts.yaw;
    var pitch = opts.pitch === undefined
      ? (shooter.pitch || 0) : opts.pitch;
    var speed = opts.speed === undefined ? 30 : opts.speed;
    var rng = opts.rng || Math.random;
    var spread = opts.spread || 0;
    if (spread > 0) {
      yaw += (rng() + rng() + rng() - 1.5) / 1.5 * spread;
      pitch += (rng() + rng() + rng() - 1.5) / 1.5 * spread;
    }
    var dir = V.lookDirection(yaw, pitch, {});
    var eye = vec3.eyeOf(shooter, {});
    var p = V.createProjectile(
      kind,
      eye.x + dir.x * 0.4, eye.y - 0.1 + dir.y * 0.4,
      eye.z + dir.z * 0.4,
      dir.x * speed + (shooter.vx || 0),
      dir.y * speed + (shooter.vy || 0) * 0.5,
      dir.z * speed + (shooter.vz || 0),
      Object.assign({}, opts, { owner: shooter }));
    if (opts.crit || speed >= 55) p.crit = true;
    return p;
  };
  // Damage an arrow-like projectile deals at its current speed.
  V.projectileDamage = function (p) {
    var spec = V.PROJECTILE_KINDS[p.kind] ||
      V.PROJECTILE_KINDS.arrow;
    var speed = V.speed(p);
    var damage = spec.baseDamage + speed * spec.damageFactor;
    if (p.powerLevel) {
      damage *= 1 + 0.25 * (p.powerLevel + 1);
    }
    damage += p.damageBonus || 0;
    if (p.crit) damage *= 1.5;
    return Math.max(0, Math.ceil(damage));
  };
  V.tickProjectile = function (world, p, dt, entities, opts) {
    opts = opts || {};
    var events = [];
    if (p.dead) return events;
    dt = V.clamp(dt || 0, 0, 0.25);
    if (dt === 0) return events;
    V.snapshotEntity(p);
    p.age += dt;
    var spec = V.PROJECTILE_KINDS[p.kind] ||
      V.PROJECTILE_KINDS.arrow;
    if (p.age > p.life) {
      p.dead = true;
      events.push({ type: 'expired', projectile: p });
      return events;
    }
    if (p.stuck) {
      p.stuckTimer += dt;
      // Fall out if the block it stuck into was removed.
      if (p.stuckBlock) {
        var sid = V.getBlockSafe(world, p.stuckBlock.x,
                                 p.stuckBlock.y, p.stuckBlock.z);
        if (!V.isCollidable(sid,
              V.getMetaSafe(world, p.stuckBlock.x,
                            p.stuckBlock.y, p.stuckBlock.z))) {
          p.stuck = false;
          p.stuckBlock = null;
          p.vy = -1;
          events.push({ type: 'unstuck', projectile: p });
        }
      }
      if (p.stuck) {
        if (p.stuckTimer > 60) {
          p.dead = true;
          events.push({ type: 'despawned', projectile: p });
        }
        return events;
      }
    }
    var liquid = V.liquidAtPoint(world, p.x, p.y + 0.1, p.z);
    p.inWater = !!liquid && liquid.kind === 'water';
    if (liquid && liquid.kind === 'lava') {
      if (p.kind !== 'fireball' && p.kind !== 'wither_skull') {
        p.dead = true;
        events.push({ type: 'burned', projectile: p, liquid: 'lava' });
        return events;
      }
    }
    if (spec.homing && p.target && !p.target.dead) {
      var tc = vec3.centerOf(p.target, {});
      var desired = vec3.sub(tc, p, {});
      vec3.normalize(desired, desired);
      var homingSpeed = Math.max(V.speed(p), 6);
      var steer = V.dampFactor(2.2, dt);
      p.vx += (desired.x * homingSpeed - p.vx) * steer;
      p.vy += (desired.y * homingSpeed - p.vy) * steer;
      p.vz += (desired.z * homingSpeed - p.vz) * steer;
    }
    if (spec.bobber && p.inWater) {
      var surface = liquid.surfaceY;
      var targetY = surface - 0.05;
      p.vy = V.damp(p.vy, (targetY - p.y) * 4, 6, dt);
      p.vx *= Math.exp(-2.5 * dt);
      p.vz *= Math.exp(-2.5 * dt);
    } else {
      p.vy += spec.gravity * p.gravityScale * dt;
      var dragRate = p.inWater ? spec.waterDrag : spec.drag;
      var drag = Math.exp(-dragRate * dt);
      p.vx *= drag;
      p.vy *= p.inWater ? drag : Math.exp(-spec.drag * 0.4 * dt);
      p.vz *= drag;
    }
    if (p.flame && p.inWater) p.flame = false;

    /* Segment collision: split the step so each segment is short,
     * then race block raycast against entity raycast. */
    var remaining = dt;
    var guard = 0;
    while (remaining > 1e-9 && guard++ < 24 && !p.dead && !p.stuck) {
      var speed = V.speed(p);
      var slice = speed > 0
        ? Math.min(remaining, 0.4 / speed) : remaining;
      var from = { x: p.x, y: p.y, z: p.z };
      var dir = { x: p.vx, y: p.vy, z: p.vz };
      var segLen = speed * slice;
      var blockHit = null;
      var entityHit = null;
      if (segLen > 1e-9) {
        blockHit = V.raycast(world, from, dir, segLen + 0.001, {
          collisionOnly: true
        });
        if (entities && entities.length) {
          var exclude = [];
          if (p.owner && p.age < 0.25) exclude.push(p.owner);
          p.hitEntities.forEach(function (e) { exclude.push(e); });
          entityHit = V.raycastEntity(entities, from, dir,
                                      segLen + 0.001, exclude,
                                      { expand: 0.12 });
        }
      }
      var blockDist = blockHit ? blockHit.dist : Infinity;
      var entityDist = entityHit ? entityHit.dist : Infinity;
      if (entityHit && entityDist <= blockDist) {
        var hitEntity = entityHit.entity;
        p.x = entityHit.point.x;
        p.y = entityHit.point.y;
        p.z = entityHit.point.z;
        var damage = V.projectileDamage(p);
        if (spec.hurtsBlaze && hitEntity.kind === 'blaze') {
          damage = spec.hurtsBlaze;
        }
        var knockDir = vec3.normalize(dir, {});
        events.push({
          type: 'hitEntity',
          projectile: p,
          entity: hitEntity,
          damage: damage,
          knockback: spec.knockback +
            (p.punchLevel ? p.punchLevel * 0.7 : 0),
          knockDir: knockDir,
          point: entityHit.point,
          headshot: entityHit.headshot,
          flame: p.flame,
          effect: p.effect,
          levitation: !!spec.levitation,
          wither: !!spec.witherEffect,
          glowTicks: spec.glowTicks || 0
        });
        p.hitEntities.push(hitEntity);
        if (spec.teleport) {
          events.push({
            type: 'pearlTeleport',
            projectile: p,
            owner: p.owner,
            x: p.x, y: p.y, z: p.z,
            damage: spec.teleportDamage
          });
          p.dead = true;
        } else if (spec.explosive) {
          events.push({ type: 'explode', projectile: p,
                        x: p.x, y: p.y, z: p.z,
                        power: spec.explosive });
          p.dead = true;
        } else if (spec.splashRadius) {
          events.push({ type: 'splash', projectile: p,
                        x: p.x, y: p.y, z: p.z,
                        radius: spec.splashRadius,
                        effect: p.effect,
                        lingering: !!spec.lingering });
          p.dead = true;
        } else if (p.pierce > 0) {
          p.pierce--;
          // Continue through, slightly slowed.
          p.vx *= 0.85; p.vy *= 0.85; p.vz *= 0.85;
          remaining -= slice * (entityDist / Math.max(segLen, 1e-9));
          continue;
        } else if (spec.sticks) {
          // Arrows that hit an entity are spent (unless piercing).
          p.dead = true;
        } else {
          p.dead = true;
        }
        break;
      }
      if (blockHit) {
        p.x = blockHit.point.x - dir.x / Math.max(speed, 1e-9) * 0.01;
        p.y = blockHit.point.y - dir.y / Math.max(speed, 1e-9) * 0.01;
        p.z = blockHit.point.z - dir.z / Math.max(speed, 1e-9) * 0.01;
        events.push({
          type: 'hitBlock',
          projectile: p,
          block: { x: blockHit.x, y: blockHit.y, z: blockHit.z,
                   id: blockHit.id, meta: blockHit.meta },
          face: blockHit.face,
          point: blockHit.point,
          speed: speed
        });
        if (spec.teleport) {
          events.push({
            type: 'pearlTeleport',
            projectile: p,
            owner: p.owner,
            x: blockHit.placeX + 0.5,
            y: blockHit.placeY,
            z: blockHit.placeZ + 0.5,
            damage: spec.teleportDamage
          });
          p.dead = true;
        } else if (spec.explosive) {
          events.push({ type: 'explode', projectile: p,
                        x: p.x, y: p.y, z: p.z,
                        power: spec.explosive });
          p.dead = true;
        } else if (spec.splashRadius) {
          events.push({ type: 'splash', projectile: p,
                        x: p.x, y: p.y, z: p.z,
                        radius: spec.splashRadius,
                        effect: p.effect,
                        lingering: !!spec.lingering });
          p.dead = true;
        } else if (spec.xpDrop) {
          events.push({ type: 'xpBurst', projectile: p,
                        x: p.x, y: p.y, z: p.z,
                        min: spec.xpDrop[0], max: spec.xpDrop[1] });
          p.dead = true;
        } else if (spec.chickenChance) {
          var rng = opts.rng || Math.random;
          events.push({ type: 'eggBreak', projectile: p,
                        x: p.x, y: p.y, z: p.z,
                        spawnChicken: rng() < spec.chickenChance });
          p.dead = true;
        } else if (spec.ignites) {
          events.push({ type: 'ignite', projectile: p,
                        x: blockHit.placeX, y: blockHit.placeY,
                        z: blockHit.placeZ });
          p.dead = true;
        } else if (spec.sticks) {
          p.stuck = true;
          p.stuckTimer = 0;
          p.stuckBlock = { x: blockHit.x, y: blockHit.y,
                           z: blockHit.z, id: blockHit.id };
          p.vx = 0; p.vy = 0; p.vz = 0;
          p.onGround = blockHit.face === 'up';
        } else if (spec.bobber) {
          p.vx = 0; p.vy = 0; p.vz = 0;
          p.onGround = true;
        } else {
          events.push({ type: 'break', projectile: p,
                        x: p.x, y: p.y, z: p.z });
          p.dead = true;
        }
        break;
      }
      p.x += p.vx * slice;
      p.y += p.vy * slice;
      p.z += p.vz * slice;
      remaining -= slice;
      if (p.y < -16) {
        p.dead = true;
        events.push({ type: 'void', projectile: p });
        break;
      }
    }
    V.updateProjectileOrientation(p);
    return events;
  };
  V.tickProjectiles = function (world, projectiles, dt, entities,
                                opts) {
    var all = [];
    for (var i = projectiles.length - 1; i >= 0; i--) {
      var evts = V.tickProjectile(world, projectiles[i], dt,
                                  entities, opts);
      for (var j = 0; j < evts.length; j++) all.push(evts[j]);
      if (projectiles[i].dead) projectiles.splice(i, 1);
    }
    return all;
  };
  /* Deflect a projectile (shield block, ghast fireball punch). */
  V.deflectProjectile = function (p, dir, speed, newOwner) {
    var d = vec3.normalize(dir, {});
    var s = speed === undefined ? Math.max(V.speed(p), 18) : speed;
    p.vx = d.x * s;
    p.vy = d.y * s;
    p.vz = d.z * s;
    p.stuck = false;
    p.hitEntities = [];
    p.age = 0;
    if (newOwner) {
      p.owner = newOwner;
      p.ownerId = newOwner.id || null;
    }
    V.updateProjectileOrientation(p);
    return p;
  };

  /* ------------------------------------------------------------------ *
   * Item entities and experience orbs                                  *
   * ------------------------------------------------------------------ */
  var itemSerial = 1;
  function normaliseStack(stack) {
    if (stack === null || stack === undefined) {
      return { id: 0, count: 1, meta: 0 };
    }
    if (typeof stack === 'number') {
      return { id: stack, count: 1, meta: 0 };
    }
    if (typeof stack === 'string') {
      return { id: V.blockId(stack), item: stack, count: 1, meta: 0 };
    }
    var out = {
      id: stack.id !== undefined ? stack.id
        : (stack.item !== undefined && typeof stack.item === 'number'
           ? stack.item : V.blockId(stack.item || stack.name || '')),
      count: stack.count === undefined ? 1 : stack.count,
      meta: stack.meta || 0
    };
    if (stack.item && typeof stack.item === 'string') {
      out.item = stack.item;
    }
    if (stack.name) out.name = stack.name;
    if (stack.enchantments) out.enchantments = stack.enchantments;
    if (stack.durability !== undefined) {
      out.durability = stack.durability;
    }
    return out;
  }
  V.normaliseStack = normaliseStack;
  V.stacksCompatible = function (a, b) {
    a = normaliseStack(a);
    b = normaliseStack(b);
    if (a.id !== b.id) return false;
    if ((a.meta || 0) !== (b.meta || 0)) return false;
    if ((a.item || null) !== (b.item || null)) return false;
    if (a.enchantments || b.enchantments) return false;
    return true;
  };
  V.createItemEntity = function (stack, x, y, z, rng, opts) {
    opts = opts || {};
    rng = rng || Math.random;
    var item = {
      id: 'item-' + (itemSerial++),
      isItemEntity: true,
      stack: normaliseStack(stack),
      x: x, y: y, z: z,
      vx: opts.vx !== undefined ? opts.vx : (rng() - 0.5) * 2.4,
      vy: opts.vy !== undefined ? opts.vy : 2.6 + rng() * 1.6,
      vz: opts.vz !== undefined ? opts.vz : (rng() - 0.5) * 2.4,
      width: 0.25, height: 0.25,
      yaw: rng() * Math.PI * 2, pitch: 0,
      onGround: false,
      fallDistance: 0,
      age: 0,
      lifespan: opts.lifespan === undefined ? 300 : opts.lifespan,
      pickupDelay: opts.pickupDelay === undefined
        ? 0.5 : opts.pickupDelay,
      bobPhase: rng() * Math.PI * 2,
      spinSpeed: 1.6 + rng() * 1.2,
      dead: false,
      throwerId: opts.throwerId || null,
      ownerId: opts.ownerId || null,
      mergeCooldown: 0
    };
    V.snapshotEntity(item);
    return item;
  };
  // Render bob offset for a resting / floating item.
  V.itemBobOffset = function (item, time) {
    var t = time === undefined ? item.age : time;
    return Math.sin(t * 2.4 + (item.bobPhase || 0)) * 0.07 + 0.12;
  };
  V.tickItemEntity = function (world, item, dt, opts) {
    opts = opts || {};
    var events = [];
    if (item.dead) return events;
    dt = V.clamp(dt || 0, 0, 0.25);
    V.snapshotEntity(item);
    item.age += dt;
    item.pickupDelay = Math.max(0, item.pickupDelay - dt);
    item.mergeCooldown = Math.max(0, (item.mergeCooldown || 0) - dt);
    if (item.age >= item.lifespan) {
      item.dead = true;
      events.push({ type: 'despawned', item: item });
      return events;
    }
    var liquid = V.liquidAtPoint(world, item.x, item.y + 0.1, item.z);
    if (liquid && liquid.kind === 'lava') {
      var fireproof = item.stack && item.stack.fireproof;
      if (!fireproof) {
        item.dead = true;
        events.push({ type: 'burned', item: item, liquid: 'lava' });
        return events;
      }
    }
    if (liquid && liquid.kind === 'water') {
      // Float up to the surface and bob there.
      var targetY = liquid.surfaceY - 0.12;
      item.vy = V.damp(item.vy, (targetY - item.y) * 3.5, 5, dt);
      item.vx *= Math.exp(-2.2 * dt);
      item.vz *= Math.exp(-2.2 * dt);
      var flow = V.liquidFlow(world, Math.floor(item.x),
                              Math.floor(item.y + 0.1),
                              Math.floor(item.z), {});
      item.vx += flow.x * 1.1 * dt;
      item.vz += flow.z * 1.1 * dt;
    } else if (!item.onGround || Math.abs(item.vy) > 0.01) {
      item.vy += -20 * dt;
      if (item.vy < -28) item.vy = -28;
      var airDrag = Math.exp(-0.25 * dt);
      item.vx *= airDrag;
      item.vz *= airDrag;
    }
    if (item.onGround) {
      var friction = Math.exp(-9 * dt);
      item.vx *= friction;
      item.vz *= friction;
      if (V.horizontalSpeed(item) < 0.03) {
        item.vx = 0;
        item.vz = 0;
      }
    }
    // Magnet toward a nearby player when requested.
    var player = opts.player;
    if (player && item.pickupDelay <= 0) {
      var dx = player.x - item.x;
      var dy = (player.y + 0.7) - item.y;
      var dz = player.z - item.z;
      var dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dist < 2.6 && dist > 0.05) {
        var pull = (2.6 - dist) * 9 * dt;
        item.vx += dx / dist * pull;
        item.vy += dy / dist * pull * 0.7;
        item.vz += dz / dist * pull;
      }
    }
    V.moveEntity(world, item, dt, { bounce: 0.32 });
    item.yaw += item.spinSpeed * dt *
      (item.onGround ? 0.55 : 1);
    if (item.y < -16) {
      item.dead = true;
      events.push({ type: 'void', item: item });
    }
    return events;
  };
  /* Merge nearby identical stacks. Returns merge events; merged-away
   * entities are marked dead (and removed by tickItemEntities). */
  V.mergeItems = function (items, opts) {
    opts = opts || {};
    var radius = opts.radius === undefined ? 0.85 : opts.radius;
    var maxStack = opts.maxStack === undefined ? 64 : opts.maxStack;
    var events = [];
    for (var i = 0; i < items.length; i++) {
      var a = items[i];
      if (!a || a.dead || a.stack.count >= maxStack) continue;
      for (var j = i + 1; j < items.length; j++) {
        var b = items[j];
        if (!b || b.dead) continue;
        if (!V.stacksCompatible(a.stack, b.stack)) continue;
        var dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
        if (dx * dx + dy * dy + dz * dz > radius * radius) continue;
        var move = Math.min(b.stack.count,
                            maxStack - a.stack.count);
        if (move <= 0) continue;
        a.stack.count += move;
        b.stack.count -= move;
        a.age = Math.min(a.age, b.age);
        a.pickupDelay = Math.min(a.pickupDelay, b.pickupDelay);
        events.push({ type: 'merged', into: a, from: b,
                      count: move, total: a.stack.count });
        if (b.stack.count <= 0) b.dead = true;
        if (a.stack.count >= maxStack) break;
      }
    }
    return events;
  };
  V.tickItemEntities = function (world, items, dt, opts) {
    opts = opts || {};
    var all = [];
    for (var i = items.length - 1; i >= 0; i--) {
      var evts = V.tickItemEntity(world, items[i], dt, opts);
      for (var j = 0; j < evts.length; j++) all.push(evts[j]);
      if (items[i].dead) items.splice(i, 1);
    }
    if (opts.merge !== false) {
      var merges = V.mergeItems(items, opts);
      for (var k = 0; k < merges.length; k++) all.push(merges[k]);
      for (var m = items.length - 1; m >= 0; m--) {
        if (items[m].dead) items.splice(m, 1);
      }
    }
    return all;
  };
  /* Collect items a player is close enough to pick up. Mutates the
   * items array (removing collected entities) unless opts.remove is
   * false. opts.canAccept(stack) may veto / partially accept by
   * returning the number of items that fit. Returns pickup events
   * [{type:'pickup', item, stack, count}]. */
  V.tryPickup = function (world, player, items, opts) {
    opts = opts || {};
    var events = [];
    if (!player || player.dead) return events;
    var radius = opts.radius === undefined ? 1.35 : opts.radius;
    var vertical = opts.verticalRange === undefined
      ? 1.6 : opts.verticalRange;
    for (var i = items.length - 1; i >= 0; i--) {
      var item = items[i];
      if (!item || item.dead) continue;
      if (item.pickupDelay > 0) continue;
      if (item.ownerId && player.id &&
          item.ownerId !== player.id && item.age < 3) continue;
      var dx = item.x - player.x;
      var dz = item.z - player.z;
      var dy = item.y - player.y;
      if (dx * dx + dz * dz > radius * radius) continue;
      if (dy < -vertical || dy > vertical + player.height) continue;
      var accept = item.stack.count;
      if (opts.canAccept) {
        accept = opts.canAccept(item.stack, item);
        if (accept === true) accept = item.stack.count;
        if (!accept) continue;
        accept = Math.min(accept, item.stack.count);
      }
      var taken = {
        id: item.stack.id,
        count: accept,
        meta: item.stack.meta || 0
      };
      if (item.stack.item) taken.item = item.stack.item;
      if (item.stack.name) taken.name = item.stack.name;
      if (item.stack.enchantments) {
        taken.enchantments = item.stack.enchantments;
      }
      item.stack.count -= accept;
      events.push({ type: 'pickup', item: item, stack: taken,
                    count: accept, player: player });
      if (item.stack.count <= 0) {
        item.dead = true;
        if (opts.remove !== false) items.splice(i, 1);
      } else {
        item.pickupDelay = 0.4;
      }
    }
    return events;
  };
  /* Experience orbs: like items, but they home to the player and
   * merge by value. */
  V.createXpOrb = function (value, x, y, z, rng) {
    rng = rng || Math.random;
    var orb = {
      id: 'xp-' + (itemSerial++),
      isXpOrb: true,
      value: value || 1,
      x: x, y: y, z: z,
      vx: (rng() - 0.5) * 2, vy: 2 + rng() * 1.5,
      vz: (rng() - 0.5) * 2,
      width: 0.3, height: 0.3,
      yaw: 0, pitch: 0,
      onGround: false, fallDistance: 0,
      age: 0, lifespan: 300,
      pickupDelay: 0.3,
      bobPhase: rng() * Math.PI * 2,
      dead: false
    };
    V.snapshotEntity(orb);
    return orb;
  };
  V.xpOrbSize = function (value) {
    // Visual size tier 0..10 by value, reference-game thresholds.
    var tiers = [1, 3, 7, 17, 37, 73, 149, 307, 617, 1237, 2477];
    var size = 0;
    for (var i = 0; i < tiers.length; i++) {
      if (value >= tiers[i]) size = i;
    }
    return size;
  };
  V.splitXp = function (total) {
    // Split a total into orb values of decreasing size.
    var denominations = [2477, 1237, 617, 307, 149, 73, 37, 17, 7,
                         3, 1];
    var out = [];
    var remaining = Math.floor(total);
    for (var i = 0; i < denominations.length && remaining > 0; i++) {
      while (remaining >= denominations[i]) {
        out.push(denominations[i]);
        remaining -= denominations[i];
      }
    }
    return out;
  };
  V.tickXpOrbs = function (world, orbs, dt, player) {
    var events = [];
    for (var i = orbs.length - 1; i >= 0; i--) {
      var orb = orbs[i];
      if (orb.dead) { orbs.splice(i, 1); continue; }
      V.snapshotEntity(orb);
      orb.age += dt;
      orb.pickupDelay = Math.max(0, orb.pickupDelay - dt);
      if (orb.age >= orb.lifespan || orb.y < -16) {
        orbs.splice(i, 1);
        continue;
      }
      var liquid = V.liquidAtPoint(world, orb.x, orb.y + 0.1, orb.z);
      if (liquid && liquid.kind === 'lava') {
        orbs.splice(i, 1);
        events.push({ type: 'burned', orb: orb });
        continue;
      }
      if (player && orb.pickupDelay <= 0) {
        var dx = player.x - orb.x;
        var dy = (player.y + 0.8) - orb.y;
        var dz = player.z - orb.z;
        var dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist < 0.7) {
          events.push({ type: 'xpPickup', orb: orb,
                        value: orb.value, player: player });
          orbs.splice(i, 1);
          continue;
        }
        if (dist < 7.5) {
          var pull = (1 - dist / 7.5) * 26 * dt;
          orb.vx += dx / dist * pull;
          orb.vy += dy / dist * pull;
          orb.vz += dz / dist * pull;
          var drag = Math.exp(-2.8 * dt);
          orb.vx *= drag; orb.vy *= drag; orb.vz *= drag;
        } else {
          orb.vy += -12 * dt;
        }
      } else {
        orb.vy += -12 * dt;
        if (liquid) orb.vy = V.damp(orb.vy, 0.8, 4, dt);
      }
      V.moveEntity(world, orb, dt, { bounce: 0.4 });
    }
    // Merge touching orbs of equal tier.
    for (var a = 0; a < orbs.length; a++) {
      for (var b = orbs.length - 1; b > a; b--) {
        var oa = orbs[a], ob = orbs[b];
        if (V.xpOrbSize(oa.value) !== V.xpOrbSize(ob.value)) {
          continue;
        }
        if (V.entityDistanceSq(oa, ob) < 0.64) {
          oa.value += ob.value;
          oa.age = Math.min(oa.age, ob.age);
          orbs.splice(b, 1);
        }
      }
    }
    return events;
  };

  /* ------------------------------------------------------------------ *
   * Falling blocks and primed TNT                                     *
   * ------------------------------------------------------------------ */
  V.isFallingBlockId = function (id) {
    return !!V.blockProps(id).falling ||
      !!FALLING[V.blockName(id)];
  };
  V.createFallingBlock = function (id, meta, x, y, z, opts) {
    opts = opts || {};
    var e = {
      id: 'falling-' + (itemSerial++),
      isFallingBlock: true,
      blockId: id,
      meta: meta || 0,
      x: x, y: y, z: z,
      vx: opts.vx || 0, vy: opts.vy || 0, vz: opts.vz || 0,
      width: 0.98, height: 0.98,
      yaw: 0, pitch: 0,
      onGround: false, fallDistance: 0,
      age: 0, dead: false,
      hurtEntities: !!opts.hurtEntities,
      dropItem: opts.dropItem !== false
    };
    V.snapshotEntity(e);
    return e;
  };
  /* Tick a falling block. On landing it tries to place itself into
   * the cell it occupies (when the world supports setBlock and
   * opts.place is not false); if that cell is occupied by a
   * non-replaceable block it breaks into a drop event instead.
   * Landing on a torch / rail / crop breaks it the same way. */
  V.tickFallingBlock = function (world, e, dt, entities, opts) {
    opts = opts || {};
    var events = [];
    if (e.dead) return events;
    dt = V.clamp(dt || 0, 0, 0.25);
    V.snapshotEntity(e);
    var prevY = e.y;
    e.age += dt;
    var liquid = V.liquidAtPoint(world, e.x, e.y + 0.2, e.z);
    if (liquid) {
      e.vy = V.damp(e.vy, liquid.kind === 'lava' ? -0.5 : -1.6,
                    3, dt);
      e.vx *= Math.exp(-2.5 * dt);
      e.vz *= Math.exp(-2.5 * dt);
    } else {
      e.vy += -26 * dt;
      if (e.vy < -40) e.vy = -40;
    }
    V.moveEntity(world, e, dt, {});
    var fell = Math.max(0, prevY - e.y);
    if (!e.onGround) e.fallDistance += fell;
    if (e.hurtEntities && entities && e.vy < -4) {
      for (var i = 0; i < entities.length; i++) {
        var victim = entities[i];
        if (!victim || victim.dead) continue;
        if (V.entitiesOverlap(e, victim)) {
          var damage = Math.min(40,
            Math.ceil(e.fallDistance * 2));
          events.push({ type: 'hurt', kind: 'fallingBlock',
                        entity: victim, damage: damage });
        }
      }
    }
    if (e.onGround || (e.collidedY && e.impactSpeedY > 0)) {
      var bx = Math.floor(e.x);
      var by = Math.floor(e.y + 0.01);
      var bz = Math.floor(e.z);
      var existing = V.getBlockSafe(world, bx, by, bz);
      var existingName = V.blockName(existing);
      var replaceable = existing === 0 ||
        V.liquidKindOf(existing) !== null ||
        ['tall_grass', 'flower_red', 'flower_yellow', 'snow',
         'redstone_wire', 'wheat_crop', 'kelp'].indexOf(
           existingName) >= 0;
      var breakable = ['torch', 'redstone_torch', 'rail', 'lever',
                       'button', 'repeater', 'sign', 'sapling',
                       'mushroom', 'pressure_plate'].indexOf(
                         existingName) >= 0;
      e.dead = true;
      if (replaceable && opts.place !== false &&
          V.setBlockSafe(world, bx, by, bz, e.blockId, e.meta)) {
        events.push({ type: 'placed', entity: e, x: bx, y: by, z: bz,
                      id: e.blockId, meta: e.meta,
                      fallDistance: e.fallDistance });
      } else if (replaceable && opts.place === false) {
        events.push({ type: 'landed', entity: e, x: bx, y: by, z: bz,
                      id: e.blockId, meta: e.meta,
                      fallDistance: e.fallDistance });
      } else {
        events.push({
          type: 'broke', entity: e,
          x: e.x, y: e.y, z: e.z,
          stack: e.dropItem
            ? { id: e.blockId, count: 1, meta: e.meta } : null,
          reason: breakable ? 'fragileBelow' : 'occupied',
          fallDistance: e.fallDistance
        });
      }
    } else if (e.y < -16 || e.age > 30) {
      e.dead = true;
      events.push({ type: 'void', entity: e });
    }
    return events;
  };
  /* Scan a column region for unsupported falling blocks and convert
   * them to entities. World / redstone modules call this after block
   * updates; returns the created entities (blocks are removed). */
  V.checkFallingBlocks = function (world, x, y, z, radius) {
    var created = [];
    radius = radius === undefined ? 0 : radius;
    for (var bx = x - radius; bx <= x + radius; bx++) {
      for (var bz = z - radius; bz <= z + radius; bz++) {
        for (var by = y; by < y + 32; by++) {
          var id = V.getBlockSafe(world, bx, by, bz);
          if (!V.isFallingBlockId(id)) continue;
          var below = V.getBlockSafe(world, bx, by - 1, bz);
          var belowMeta = V.getMetaSafe(world, bx, by - 1, bz);
          var supported = V.isCollidable(below, belowMeta) &&
            V.blockTopHeight(below, belowMeta) >= 0.99;
          if (supported) continue;
          var meta = V.getMetaSafe(world, bx, by, bz);
          if (V.setBlockSafe(world, bx, by, bz, 0, 0)) {
            created.push(V.createFallingBlock(
              id, meta, bx + 0.5, by, bz + 0.5));
          }
        }
      }
    }
    return created;
  };

  V.createPrimedTnt = function (x, y, z, opts) {
    opts = opts || {};
    var rng = opts.rng || Math.random;
    var angle = rng() * Math.PI * 2;
    var e = {
      id: 'tnt-' + (itemSerial++),
      isPrimedTnt: true,
      blockId: ID.tnt,
      x: x, y: y, z: z,
      vx: opts.vx !== undefined ? opts.vx : Math.cos(angle) * 0.6,
      vy: opts.vy !== undefined ? opts.vy : 3.2,
      vz: opts.vz !== undefined ? opts.vz : Math.sin(angle) * 0.6,
      width: 0.98, height: 0.98,
      yaw: 0, pitch: 0,
      onGround: false, fallDistance: 0,
      age: 0,
      fuse: opts.fuse === undefined ? 4 : opts.fuse,
      maxFuse: opts.fuse === undefined ? 4 : opts.fuse,
      power: opts.power === undefined ? 4 : opts.power,
      dead: false,
      owner: opts.owner || null
    };
    V.snapshotEntity(e);
    return e;
  };
  // Flash phase for rendering: true when the TNT shows white.
  V.tntBlinking = function (e) {
    var remaining = Math.max(0, e.fuse);
    var period = remaining < 0.5 ? 0.1 : 0.25;
    return Math.floor(remaining / period) % 2 === 0;
  };
  V.tntScale = function (e) {
    // Swells slightly in the last half second.
    if (e.fuse > 0.5) return 1;
    return 1 + (0.5 - Math.max(0, e.fuse)) * 0.35;
  };
  /* Tick primed TNT. At fuse end: if V.explode exists (world module)
   * it is called with (world, x, y, z, power, opts) and owns block
   * destruction; otherwise an 'explode' event is emitted and, when
   * opts.destroyBlocks is set, the built-in explosion runs.
   * Knockback is applied to `entities` when supplied. */
  V.tickPrimedTnt = function (world, e, dt, entities, opts) {
    opts = opts || {};
    var events = [];
    if (e.dead) return events;
    dt = V.clamp(dt || 0, 0, 0.25);
    V.snapshotEntity(e);
    e.age += dt;
    e.fuse -= dt;
    var liquid = V.liquidAtPoint(world, e.x, e.y + 0.2, e.z);
    if (liquid && liquid.kind === 'water') {
      e.vy = V.damp(e.vy, 0.6, 3.5, dt);
      e.vx *= Math.exp(-2.4 * dt);
      e.vz *= Math.exp(-2.4 * dt);
    } else {
      e.vy += -26 * dt;
      if (e.vy < -40) e.vy = -40;
    }
    if (e.onGround) {
      var friction = Math.exp(-7 * dt);
      e.vx *= friction;
      e.vz *= friction;
    }
    V.moveEntity(world, e, dt, { bounce: 0.25 });
    if (e.fuse <= 0) {
      e.dead = true;
      var centre = { x: e.x, y: e.y + 0.49, z: e.z };
      var inWater = !!V.liquidAtPoint(world, centre.x, centre.y,
                                      centre.z);
      var result = null;
      if (typeof V.explode === 'function' && opts.useWorldExplode !== false) {
        try {
          result = V.explode(world, centre.x, centre.y, centre.z,
                             e.power, {
                               source: e, owner: e.owner,
                               destroyBlocks: !inWater,
                               entities: entities
                             });
        } catch (err) {
          result = null;
        }
      } else if (opts.destroyBlocks && !inWater) {
        result = V.explodeBlocks(world, centre, e.power, opts);
      }
      var knock = [];
      if (entities && entities.length &&
          !(result && result.knockbackApplied)) {
        knock = V.explosionKnockback(world, centre, entities,
                                     e.power, opts);
      }
      events.push({
        type: 'explode',
        entity: e,
        x: centre.x, y: centre.y, z: centre.z,
        power: e.power,
        inWater: inWater,
        destroyed: result && result.destroyed
          ? result.destroyed : [],
        knockback: knock
      });
    }
    return events;
  };

  /* ------------------------------------------------------------------ *
   * Explosions                                                         *
   * ------------------------------------------------------------------ */
  /* Block destruction by ray marching: 16^3 rays leave the centre,
   * each with a strength budget that block resistance eats into.
   * Returns {destroyed: [{x,y,z,id,meta}], drops: [...]}. Blocks are
   * only removed when the world supports setBlock; otherwise the
   * destroyed list is a plan for the caller. Unbreakable blocks
   * (resistance < 0) and liquids survive; TNT in the blast is
   * reported in `primed` so the caller can chain it. */
  V.explodeBlocks = function (world, centre, power, opts) {
    opts = opts || {};
    power = power === undefined ? 4 : power;
    var rng = opts.rng || Math.random;
    var destroyedMap = {};
    var destroyed = [];
    var primed = [];
    var drops = [];
    var rays = 16;
    for (var i = 0; i < rays; i++) {
      for (var j = 0; j < rays; j++) {
        for (var k = 0; k < rays; k++) {
          if (i !== 0 && i !== rays - 1 && j !== 0 &&
              j !== rays - 1 && k !== 0 && k !== rays - 1) {
            continue; // shell of the cube only
          }
          var dx = i / (rays - 1) * 2 - 1;
          var dy = j / (rays - 1) * 2 - 1;
          var dz = k / (rays - 1) * 2 - 1;
          var len = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (len < 1e-9) continue;
          dx /= len; dy /= len; dz /= len;
          var strength = power * (0.7 + rng() * 0.6);
          var px = centre.x, py = centre.y, pz = centre.z;
          var stepSize = 0.3;
          while (strength > 0) {
            var bx = Math.floor(px), by = Math.floor(py);
            var bz = Math.floor(pz);
            var id = V.getBlockSafe(world, bx, by, bz);
            if (id !== 0 && !V.liquidKindOf(id)) {
              var resistance = V.blastResistance(id);
              if (resistance < 0) {
                strength = 0;
                break;
              }
              strength -= (resistance + 0.3) * stepSize;
              if (strength > 0) {
                var key = bx + ',' + by + ',' + bz;
                if (!destroyedMap[key]) {
                  destroyedMap[key] = true;
                  destroyed.push({
                    x: bx, y: by, z: bz, id: id,
                    meta: V.getMetaSafe(world, bx, by, bz)
                  });
                }
              }
            }
            px += dx * stepSize;
            py += dy * stepSize;
            pz += dz * stepSize;
            strength -= stepSize * 0.75;
          }
        }
      }
    }
    destroyed.sort(function (a, b) {
      var da = V.distance3D(centre.x, centre.y, centre.z,
                            a.x + 0.5, a.y + 0.5, a.z + 0.5);
      var db = V.distance3D(centre.x, centre.y, centre.z,
                            b.x + 0.5, b.y + 0.5, b.z + 0.5);
      return da - db;
    });
    for (var d = 0; d < destroyed.length; d++) {
      var block = destroyed[d];
      if (V.blockName(block.id) === 'tnt') {
        primed.push({ x: block.x + 0.5, y: block.y,
                      z: block.z + 0.5,
                      fuse: 0.5 + rng() * 1.5 });
      } else if (opts.dropChance === undefined ||
                 rng() < opts.dropChance) {
        drops.push({ x: block.x + 0.5, y: block.y + 0.5,
                     z: block.z + 0.5,
                     stack: { id: block.id, count: 1,
                              meta: block.meta } });
      }
      if (opts.apply !== false) {
        V.setBlockSafe(world, block.x, block.y, block.z, 0, 0);
      }
    }
    return { destroyed: destroyed, primed: primed, drops: drops,
             power: power };
  };
  /* Damage + knockback for entities around an explosion centre.
   * Exposure is sampled (walls shield), damage follows the reference
   * curve, and velocity is added away from the centre with an upward
   * bias. Mutates entity velocities (not health) and returns a
   * report list [{entity, damage, exposure, distance}]. */
  V.explosionKnockback = function (world, centre, entities, power,
                                   opts) {
    opts = opts || {};
    power = power === undefined ? 4 : power;
    var radius = power * 2;
    var report = [];
    if (!entities) return report;
    for (var i = 0; i < entities.length; i++) {
      var e = entities[i];
      if (!e || e.dead) continue;
      V.ensureEntity(e);
      var centreE = vec3.centerOf(e, {});
      var dist = V.distance3D(centre.x, centre.y, centre.z,
                              centreE.x, centreE.y, centreE.z);
      if (dist > radius) continue;
      var exposure = opts.ignoreOcclusion
        ? 1 : V.exposureFraction(world, centre, e);
      if (exposure <= 0) {
        report.push({ entity: e, damage: 0, exposure: 0,
                      distance: dist });
        continue;
      }
      var impact = (1 - dist / radius) * exposure;
      var damage = Math.floor(
        (impact * impact + impact) / 2 * 7 * radius + 1);
      if (opts.difficultyScale !== undefined) {
        damage = Math.floor(damage * opts.difficultyScale);
      }
      var dir = vec3.sub(centreE, centre, {});
      var dirLen = vec3.length(dir);
      if (dirLen < 1e-9) {
        dir = { x: 0, y: 1, z: 0 };
        dirLen = 1;
      }
      var resistance = V.clamp01(e.explosionResistance ||
                                 e.knockbackResistance || 0);
      var knock = impact * (opts.knockbackScale === undefined
        ? 16 : opts.knockbackScale) * (1 - resistance);
      e.vx += dir.x / dirLen * knock;
      e.vy += dir.y / dirLen * knock + impact * 4;
      e.vz += dir.z / dirLen * knock;
      e.onGround = false;
      e.fallDistance = 0;
      report.push({ entity: e, damage: damage, exposure: exposure,
                    distance: dist, impact: impact });
    }
    return report;
  };
  /* Full explosion convenience: destroy blocks, knock entities back,
   * spawn primed TNT for chained blocks and item entities for drops
   * when collections are supplied. */
  V.explodeAt = function (world, centre, power, opts) {
    opts = opts || {};
    var inWater = !!V.liquidAtPoint(world, centre.x, centre.y,
                                    centre.z);
    var blocks = (opts.destroyBlocks === false || inWater)
      ? { destroyed: [], primed: [], drops: [] }
      : V.explodeBlocks(world, centre, power, opts);
    var knock = V.explosionKnockback(world, centre,
                                     opts.entities || [], power,
                                     opts);
    var primedEntities = [];
    if (opts.primedList) {
      blocks.primed.forEach(function (p) {
        var tnt = V.createPrimedTnt(p.x, p.y, p.z,
                                    { fuse: p.fuse, rng: opts.rng });
        opts.primedList.push(tnt);
        primedEntities.push(tnt);
      });
    }
    if (opts.itemList) {
      blocks.drops.forEach(function (drop) {
        opts.itemList.push(V.createItemEntity(
          drop.stack, drop.x, drop.y, drop.z, opts.rng));
      });
    }
    return {
      x: centre.x, y: centre.y, z: centre.z, power: power,
      inWater: inWater,
      destroyed: blocks.destroyed,
      primed: primedEntities,
      drops: blocks.drops,
      knockback: knock
    };
  };

  /* ------------------------------------------------------------------ *
   * Boats (lite): buoyant hull, paddle steering, land beaching.       *
   * input: { forward, back, left, right } booleans.                   *
   * ------------------------------------------------------------------ */
  V.createBoat = function (x, y, z, opts) {
    opts = opts || {};
    var boat = {
      id: 'boat-' + (itemSerial++),
      isBoat: true,
      kind: opts.kind || 'oak_boat',
      x: x, y: y, z: z,
      vx: 0, vy: 0, vz: 0,
      width: 1.375, height: 0.5625,
      yaw: opts.yaw || 0, pitch: 0,
      onGround: false, fallDistance: 0,
      age: 0, dead: false,
      passenger: null,
      turnVelocity: 0,
      paddlePhase: 0,
      health: 40
    };
    V.snapshotEntity(boat);
    return boat;
  };
  V.boatSeatPosition = function (boat, seatIndex, out) {
    out = out || {};
    var f = V.forwardXZ(boat.yaw, {});
    var offset = seatIndex === 1 ? -0.45 : 0.25;
    out.x = boat.x + f.x * offset;
    out.y = boat.y + 0.45;
    out.z = boat.z + f.z * offset;
    out.yaw = boat.yaw;
    return out;
  };
  V.tickBoat = function (world, boat, input, dt, opts) {
    opts = opts || {};
    var events = [];
    if (boat.dead) return events;
    input = input || {};
    dt = V.clamp(dt || 0, 0, 0.25);
    V.snapshotEntity(boat);
    boat.age += dt;
    var liquid = V.liquidInfo(world, boat);
    var inWater = liquid.kind === 'water';
    var inLava = liquid.kind === 'lava';
    boat.inWater = inWater;
    var forwardIn = (input.forward ? 1 : 0) - (input.back ? 1 : 0);
    var turnIn = (input.left ? 1 : 0) - (input.right ? 1 : 0);
    if (inWater || inLava) {
      // Buoyancy toward a draft line just below the surface.
      var surface = liquid.surfaceY === null
        ? boat.y : liquid.surfaceY;
      var targetY = surface - 0.32;
      var spring = (targetY - boat.y) * 14;
      boat.vy = V.damp(boat.vy, spring, 5, dt);
      boat.vy = V.clamp(boat.vy, -3, 3.5);
      // Paddling: thrust along facing, turning from paddle strokes.
      var thrust = inLava ? 2.2 : 6.5;
      var f = V.forwardXZ(boat.yaw, {});
      boat.vx += f.x * forwardIn * thrust * dt;
      boat.vz += f.z * forwardIn * thrust * dt;
      boat.turnVelocity += turnIn * 2.6 * dt;
      boat.turnVelocity *= Math.exp(-2.2 * dt);
      boat.yaw = V.wrapAngle(boat.yaw + boat.turnVelocity * dt);
      var waterDrag = Math.exp(-(inLava ? 1.6 : 0.55) * dt);
      boat.vx *= waterDrag;
      boat.vz *= waterDrag;
      // Lateral grip: boats mostly travel where they point.
      var f2 = V.forwardXZ(boat.yaw, {});
      var r2 = V.rightXZ(boat.yaw, {});
      var along = boat.vx * f2.x + boat.vz * f2.z;
      var side = boat.vx * r2.x + boat.vz * r2.z;
      side *= Math.exp(-3.2 * dt);
      var maxSpeed = inLava ? 3 : 8;
      along = V.clamp(along, -maxSpeed * 0.4, maxSpeed);
      boat.vx = f2.x * along + r2.x * side;
      boat.vz = f2.z * along + r2.z * side;
      boat.paddlePhase += dt * (Math.abs(forwardIn) * 6 +
                                Math.abs(turnIn) * 4);
      boat.fallDistance = 0;
      if (inLava) {
        boat.health -= 6 * dt;
        if (boat.health <= 0) {
          boat.dead = true;
          events.push({ type: 'burned', boat: boat });
        }
      }
    } else {
      boat.vy += P.gravity * dt;
      if (boat.vy < P.terminalVelocity) {
        boat.vy = P.terminalVelocity;
      }
      if (boat.onGround) {
        var landDrag = Math.exp(-6 * dt);
        boat.vx *= landDrag;
        boat.vz *= landDrag;
        boat.turnVelocity *= Math.exp(-6 * dt);
        // Beached boats can still be shoved around slowly.
        if (forwardIn !== 0) {
          var lf = V.forwardXZ(boat.yaw, {});
          boat.vx += lf.x * forwardIn * 2.2 * dt;
          boat.vz += lf.z * forwardIn * 2.2 * dt;
        }
        boat.yaw = V.wrapAngle(boat.yaw + turnIn * 0.7 * dt);
      }
    }
    var prevVy = boat.vy;
    V.moveEntity(world, boat, dt, { stepHeight: 0.25 });
    if (boat.hitWall && V.horizontalSpeed(boat) < 0.2 &&
        Math.abs(prevVy) < 1) {
      events.push({ type: 'bumped', boat: boat });
    }
    if (boat.onGround && boat.impactSpeedY > 14) {
      boat.health -= (boat.impactSpeedY - 14) * 2;
      events.push({ type: 'crash', boat: boat,
                    damage: (boat.impactSpeedY - 14) * 2 });
      if (boat.health <= 0) {
        boat.dead = true;
        events.push({ type: 'broken', boat: boat,
                      stack: { item: boat.kind, count: 1 } });
      }
    }
    if (boat.passenger) {
      var seat = V.boatSeatPosition(boat, 0, {});
      boat.passenger.x = seat.x;
      boat.passenger.y = seat.y;
      boat.passenger.z = seat.z;
      boat.passenger.vx = boat.vx;
      boat.passenger.vy = boat.vy;
      boat.passenger.vz = boat.vz;
      boat.passenger.fallDistance = 0;
    }
    return events;
  };

  /* ------------------------------------------------------------------ *
   * Minecarts (lite): follow rail direction, slope gravity, powered   *
   * rails, derailing onto plain physics when the track ends.         *
   * Rail meta: 0 NS, 1 EW, 2 SE curve, 3 SW, 4 NW, 5 NE,             *
   * 6..9 ascending N/S/W/E, bit4 powered (accelerates), bit5 braking.*
   * ------------------------------------------------------------------ */
  V.railInfoAt = function (world, x, y, z) {
    var bx = Math.floor(x), by = Math.floor(y), bz = Math.floor(z);
    // Rails sit on top of a block; accept the cell at feet level or
    // the one below.
    var candidates = [by, by - 1];
    for (var i = 0; i < candidates.length; i++) {
      var id = V.getBlockSafe(world, bx, candidates[i], bz);
      if (V.blockName(id) === 'rail') {
        return { x: bx, y: candidates[i], z: bz, id: id,
                 meta: V.getMetaSafe(world, bx, candidates[i], bz) };
      }
    }
    return null;
  };
  V.railDirection = function (meta, vx, vz, out) {
    out = out || {};
    var shape = meta & 15;
    var dirs;
    switch (shape) {
      case 0: dirs = [[0, -1], [0, 1]]; break;
      case 1: dirs = [[-1, 0], [1, 0]]; break;
      case 2: dirs = [[0, 1], [1, 0]]; break;   // south-east curve
      case 3: dirs = [[0, 1], [-1, 0]]; break;  // south-west
      case 4: dirs = [[0, -1], [-1, 0]]; break; // north-west
      case 5: dirs = [[0, -1], [1, 0]]; break;  // north-east
      case 6: dirs = [[0, -1]]; break;          // ascending north
      case 7: dirs = [[0, 1]]; break;           // ascending south
      case 8: dirs = [[-1, 0]]; break;          // ascending west
      case 9: dirs = [[1, 0]]; break;           // ascending east
      default: dirs = [[0, -1], [0, 1]]; break;
    }
    // Pick the exit that best matches current travel direction; for
    // curves this is what steers the cart around the bend.
    var best = dirs[0];
    var bestDot = -Infinity;
    for (var i = 0; i < dirs.length; i++) {
      var dot = dirs[i][0] * vx + dirs[i][1] * vz;
      if (dot > bestDot) {
        bestDot = dot;
        best = dirs[i];
      }
    }
    out.x = best[0];
    out.z = best[1];
    out.y = shape >= 6 && shape <= 9 ? 1 : 0;
    out.shape = shape;
    out.powered = (meta & 16) !== 0;
    out.braking = (meta & 32) !== 0;
    out.curve = shape >= 2 && shape <= 5;
    return out;
  };
  V.createMinecart = function (x, y, z, opts) {
    opts = opts || {};
    var cart = {
      id: 'cart-' + (itemSerial++),
      isMinecart: true,
      kind: opts.kind || 'minecart',
      x: x, y: y, z: z,
      vx: opts.vx || 0, vy: 0, vz: opts.vz || 0,
      width: 0.98, height: 0.7,
      yaw: opts.yaw || 0, pitch: 0,
      onGround: false, fallDistance: 0,
      age: 0, dead: false,
      passenger: null,
      onRail: false,
      railSpeed: 0,
      health: 40,
      cargo: opts.cargo || null
    };
    V.snapshotEntity(cart);
    return cart;
  };
  V.tickMinecart = function (world, cart, dt, opts) {
    opts = opts || {};
    var events = [];
    if (cart.dead) return events;
    dt = V.clamp(dt || 0, 0, 0.25);
    V.snapshotEntity(cart);
    cart.age += dt;
    var rail = V.railInfoAt(world, cart.x, cart.y + 0.25, cart.z);
    if (rail) {
      if (!cart.onRail) {
        events.push({ type: 'railed', cart: cart, rail: rail });
      }
      cart.onRail = true;
      var info = V.railDirection(rail.meta, cart.vx, cart.vz, {});
      var speed = V.horizontalSpeed(cart);
      // Signed speed along the chosen rail direction.
      var along = cart.vx * info.x + cart.vz * info.z;
      if (Math.abs(along) < 0.05 && speed > 0.05) {
        along = speed * (along < 0 ? -1 : 1);
      }
      var maxSpeed = info.curve ? 6 : 8;
      if (opts.maxSpeed) maxSpeed = opts.maxSpeed;
      if (info.powered) {
        var boostDir = along < -0.05 ? -1 : 1;
        if (Math.abs(along) < 0.05 && cart.passenger) {
          var pf = V.forwardXZ(cart.passenger.yaw || cart.yaw, {});
          boostDir = (pf.x * info.x + pf.z * info.z) < 0 ? -1 : 1;
        }
        along += boostDir * 14 * dt;
      } else if (info.braking) {
        along *= Math.exp(-4.5 * dt);
        if (Math.abs(along) < 0.4) along = 0;
      }
      // Slope gravity: ascending rails bleed speed, and a cart that
      // stalls on a slope rolls back down.
      if (info.y > 0) {
        along -= 7.5 * dt * (along >= 0 ? 1 : -1) *
          (Math.abs(along) > 0.01 ? 1 : 0);
        if (Math.abs(along) < 0.6) {
          along -= 5.5 * dt;
        }
      }
      // Rolling friction; occupied carts roll further.
      var frictionRate = cart.passenger ? 0.06 : 0.22;
      if (cart.kind === 'furnace_minecart' && cart.fuel > 0) {
        cart.fuel -= dt;
        along += (along < 0 ? -1 : 1) * 5 * dt;
        frictionRate = 0.02;
      }
      along *= Math.exp(-frictionRate * dt);
      along = V.clamp(along, -maxSpeed, maxSpeed);
      cart.railSpeed = along;
      // Steer velocity onto the rail tangent and centre the cart on
      // the track cross-axis so curves do not fling it off.
      cart.vx = info.x * along;
      cart.vz = info.z * along;
      var centreX = rail.x + 0.5;
      var centreZ = rail.z + 0.5;
      var snap = V.dampFactor(14, dt);
      if (info.x === 0) cart.x += (centreX - cart.x) * snap;
      if (info.z === 0) cart.z += (centreZ - cart.z) * snap;
      if (info.curve) {
        cart.x += (centreX - cart.x) * snap * 0.6;
        cart.z += (centreZ - cart.z) * snap * 0.6;
      }
      var railTopY = rail.y + 0.125 +
        (info.y > 0 ? 0.35 : 0);
      cart.vy = V.damp(cart.vy, (railTopY - cart.y) * 16, 18, dt);
      cart.yaw = V.dampAngle(cart.yaw,
        Math.atan2(-info.x * (along < 0 ? -1 : 1),
                   -info.z * (along < 0 ? -1 : 1)), 10, dt);
      cart.fallDistance = 0;
      V.moveEntity(world, cart, dt, { stepHeight: 0.6 });
      // Keep the cart glued to the rail height after collision.
      if (Math.abs(cart.y - railTopY) < 0.6) {
        cart.y = V.damp(cart.y, railTopY, 20, dt);
        cart.onGround = true;
      }
    } else {
      if (cart.onRail) {
        events.push({ type: 'derailed', cart: cart });
      }
      cart.onRail = false;
      cart.railSpeed = 0;
      cart.vy += P.gravity * dt;
      if (cart.vy < P.terminalVelocity) {
        cart.vy = P.terminalVelocity;
      }
      if (cart.onGround) {
        var drag = Math.exp(-5 * dt);
        cart.vx *= drag;
        cart.vz *= drag;
      }
      V.moveEntity(world, cart, dt, { stepHeight: 0.3 });
    }
    if (cart.passenger) {
      cart.passenger.x = cart.x;
      cart.passenger.y = cart.y + 0.55;
      cart.passenger.z = cart.z;
      cart.passenger.vx = cart.vx;
      cart.passenger.vy = cart.vy;
      cart.passenger.vz = cart.vz;
      cart.passenger.fallDistance = 0;
    }
    if (cart.y < -16) {
      cart.dead = true;
      events.push({ type: 'void', cart: cart });
    }
    return events;
  };
  // Link carts into a train: each follower is pulled toward the cart
  // ahead when the gap exceeds the link length.
  V.tickCartTrain = function (world, carts, dt) {
    var events = [];
    for (var i = 0; i < carts.length; i++) {
      var evts = V.tickMinecart(world, carts[i], dt);
      for (var j = 0; j < evts.length; j++) events.push(evts[j]);
    }
    for (var k = 1; k < carts.length; k++) {
      var ahead = carts[k - 1];
      var follower = carts[k];
      var dx = ahead.x - follower.x;
      var dz = ahead.z - follower.z;
      var dist = Math.sqrt(dx * dx + dz * dz);
      var linkLength = 1.6;
      if (dist > linkLength && dist > 1e-9) {
        var pull = (dist - linkLength) * 8 * dt;
        follower.vx += dx / dist * pull;
        follower.vz += dz / dist * pull;
        ahead.vx -= dx / dist * pull * 0.25;
        ahead.vz -= dz / dist * pull * 0.25;
      }
    }
    return events;
  };

  /* ------------------------------------------------------------------ *
   * Entity queries and a spatial hash for larger crowds               *
   * ------------------------------------------------------------------ */
  V.entitiesInBox = function (entities, region, filter) {
    var out = [];
    for (var i = 0; i < entities.length; i++) {
      var e = entities[i];
      if (!e || e.dead) continue;
      if (filter && !filter(e)) continue;
      if (AABB.fromEntity(e).intersects(region)) out.push(e);
    }
    return out;
  };
  V.entitiesInRadius = function (entities, x, y, z, radius, filter) {
    var out = [];
    var rSq = radius * radius;
    for (var i = 0; i < entities.length; i++) {
      var e = entities[i];
      if (!e || e.dead) continue;
      if (filter && !filter(e)) continue;
      var centre = vec3.centerOf(e, {});
      var dx = centre.x - x, dy = centre.y - y, dz = centre.z - z;
      if (dx * dx + dy * dy + dz * dz <= rSq) out.push(e);
    }
    return out;
  };
  V.nearestEntity = function (entities, x, y, z, opts) {
    opts = opts || {};
    var best = null;
    var bestDistSq = (opts.maxDistance || Infinity) *
      (opts.maxDistance || Infinity);
    for (var i = 0; i < entities.length; i++) {
      var e = entities[i];
      if (!e || e.dead || e === opts.exclude) continue;
      if (opts.filter && !opts.filter(e)) continue;
      var dx = e.x - x, dy = e.y - y, dz = e.z - z;
      var distSq = dx * dx + dy * dy + dz * dz;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        best = e;
      }
    }
    return best;
  };
  function SpatialHash(cellSize) {
    this.cellSize = cellSize || 8;
    this.cells = new Map();
    this.count = 0;
  }
  V.SpatialHash = SpatialHash;
  SpatialHash.prototype.key = function (cx, cz) {
    return cx + ',' + cz;
  };
  SpatialHash.prototype.clear = function () {
    this.cells.clear();
    this.count = 0;
  };
  SpatialHash.prototype.insert = function (e) {
    var cx = Math.floor(e.x / this.cellSize);
    var cz = Math.floor(e.z / this.cellSize);
    var key = this.key(cx, cz);
    var bucket = this.cells.get(key);
    if (!bucket) {
      bucket = [];
      this.cells.set(key, bucket);
    }
    bucket.push(e);
    this.count++;
    return this;
  };
  SpatialHash.prototype.rebuild = function (entities) {
    this.clear();
    for (var i = 0; i < entities.length; i++) {
      if (entities[i] && !entities[i].dead) this.insert(entities[i]);
    }
    return this;
  };
  SpatialHash.prototype.queryRadius = function (x, z, radius, out) {
    out = out || [];
    out.length = 0;
    var minCx = Math.floor((x - radius) / this.cellSize);
    var maxCx = Math.floor((x + radius) / this.cellSize);
    var minCz = Math.floor((z - radius) / this.cellSize);
    var maxCz = Math.floor((z + radius) / this.cellSize);
    var rSq = radius * radius;
    for (var cx = minCx; cx <= maxCx; cx++) {
      for (var cz = minCz; cz <= maxCz; cz++) {
        var bucket = this.cells.get(this.key(cx, cz));
        if (!bucket) continue;
        for (var i = 0; i < bucket.length; i++) {
          var e = bucket[i];
          var dx = e.x - x, dz = e.z - z;
          if (dx * dx + dz * dz <= rSq) out.push(e);
        }
      }
    }
    return out;
  };
  SpatialHash.prototype.queryBox = function (region, out) {
    out = out || [];
    out.length = 0;
    var minCx = Math.floor(region.minX / this.cellSize);
    var maxCx = Math.floor(region.maxX / this.cellSize);
    var minCz = Math.floor(region.minZ / this.cellSize);
    var maxCz = Math.floor(region.maxZ / this.cellSize);
    for (var cx = minCx; cx <= maxCx; cx++) {
      for (var cz = minCz; cz <= maxCz; cz++) {
        var bucket = this.cells.get(this.key(cx, cz));
        if (!bucket) continue;
        for (var i = 0; i < bucket.length; i++) {
          if (AABB.fromEntity(bucket[i]).intersects(region)) {
            out.push(bucket[i]);
          }
        }
      }
    }
    return out;
  };
  /* Pairwise separation using the hash, for crowds too large for the
   * O(n^2) version. Same push model as separateEntities. */
  V.separateEntitiesHashed = function (entities, dt, strength) {
    var hash = new SpatialHash(4).rebuild(entities);
    var neighbours = [];
    var push = strength === undefined ? 3.2 : strength;
    for (var i = 0; i < entities.length; i++) {
      var a = entities[i];
      if (!a || a.dead || a.noPush) continue;
      hash.queryRadius(a.x, a.z, 2.5, neighbours);
      for (var j = 0; j < neighbours.length; j++) {
        var b = neighbours[j];
        if (b === a || b.dead || b.noPush) continue;
        var dx = b.x - a.x, dz = b.z - a.z;
        var minDist = ((a.width || 0.6) + (b.width || 0.6)) / 2;
        var distSq = dx * dx + dz * dz;
        if (distSq >= minDist * minDist || distSq < 1e-12) continue;
        var dist = Math.sqrt(distSq);
        var overlap = minDist - dist;
        var impulse = overlap * push * dt;
        a.vx -= dx / dist * impulse;
        a.vz -= dz / dist * impulse;
      }
    }
  };

  /* ------------------------------------------------------------------ *
   * Serialisation for save files. Only physics state is stored; the   *
   * owning module merges its own fields (health, inventory...).       *
   * ------------------------------------------------------------------ */
  V.serialiseEntity = function (e) {
    return {
      x: e.x, y: e.y, z: e.z,
      vx: e.vx || 0, vy: e.vy || 0, vz: e.vz || 0,
      width: e.width, height: e.height,
      yaw: e.yaw || 0, pitch: e.pitch || 0,
      onGround: !!e.onGround,
      fallDistance: e.fallDistance || 0,
      age: e.age || 0
    };
  };
  V.deserialiseEntity = function (data, target) {
    var e = target || {};
    if (!data) return V.ensureEntity(e);
    var fields = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'width', 'height',
                  'yaw', 'pitch', 'fallDistance', 'age'];
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      if (typeof data[f] === 'number' && isFinite(data[f])) {
        e[f] = data[f];
      }
    }
    e.onGround = !!data.onGround;
    V.ensureEntity(e);
    V.snapshotEntity(e);
    return e;
  };
  V.serialiseProjectile = function (p) {
    var out = V.serialiseEntity(p);
    out.kind = p.kind;
    out.stuck = !!p.stuck;
    out.stuckBlock = p.stuckBlock;
    out.damageBonus = p.damageBonus || 0;
    out.powerLevel = p.powerLevel || 0;
    out.punchLevel = p.punchLevel || 0;
    out.flame = !!p.flame;
    out.crit = !!p.crit;
    out.pierce = p.pierce || 0;
    out.ownerId = p.ownerId || null;
    return out;
  };
  V.deserialiseProjectile = function (data) {
    if (!data) return null;
    var p = V.createProjectile(data.kind || 'arrow',
                               data.x || 0, data.y || 0, data.z || 0,
                               data.vx || 0, data.vy || 0,
                               data.vz || 0, data);
    p.age = data.age || 0;
    p.stuck = !!data.stuck;
    p.stuckBlock = data.stuckBlock || null;
    return p;
  };
  V.serialiseItemEntity = function (item) {
    var out = V.serialiseEntity(item);
    out.stack = item.stack;
    out.pickupDelay = item.pickupDelay || 0;
    out.lifespan = item.lifespan;
    out.ownerId = item.ownerId || null;
    return out;
  };
  V.deserialiseItemEntity = function (data) {
    if (!data) return null;
    var item = V.createItemEntity(data.stack, data.x || 0,
                                  data.y || 0, data.z || 0,
                                  V.makeRng(1), {
                                    vx: data.vx || 0,
                                    vy: data.vy || 0,
                                    vz: data.vz || 0,
                                    pickupDelay: data.pickupDelay || 0,
                                    lifespan: data.lifespan,
                                    ownerId: data.ownerId
                                  });
    item.age = data.age || 0;
    return item;
  };

  /* ------------------------------------------------------------------ *
   * Diagnostics: a self-contained smoke scenario other modules (and   *
   * the test suite) can run to prove the core loop works. Builds a   *
   * tiny flat world, drops an entity, jumps, raycasts, shoots and    *
   * merges items. Returns {ok, checks: [{name, pass, detail}]}.       *
   * ------------------------------------------------------------------ */
  V.physicsSelfCheck = function () {
    var checks = [];
    function check(name, pass, detail) {
      checks.push({ name: name, pass: !!pass, detail: detail });
    }
    var stoneId = ID.stone;
    var world = {
      height: V.WORLD_H,
      getBlock: function (x, y, z) {
        if (y < 10) return stoneId;
        if (x === 5 && y === 10 && z === 0) return stoneId;
        return 0;
      },
      getMeta: function () { return 0; }
    };
    // Falling and landing.
    var e = { x: 0.5, y: 16, z: 0.5, vx: 0, vy: 0, vz: 0,
              width: 0.6, height: 1.8, yaw: 0, pitch: 0 };
    var dt = 1 / 60;
    for (var i = 0; i < 240 && !e.onGround; i++) {
      e.vy += P.gravity * dt;
      V.moveEntity(world, e, dt, {});
    }
    check('entity lands on floor', e.onGround && Math.abs(e.y - 10) < 0.05,
          'y=' + e.y.toFixed(3) + ' onGround=' + e.onGround);
    // Raycast face.
    var hit = V.raycast(world, { x: 0.5, y: 10.5, z: 0.5 },
                        { x: 1, y: 0, z: 0 }, 10);
    check('raycast hits wall west face',
          hit && hit.x === 5 && hit.face === 'west',
          hit ? ('x=' + hit.x + ' face=' + hit.face +
                 ' dist=' + hit.dist.toFixed(2)) : 'no hit');
    // Jump height through the player controller.
    var player = { x: 0.5, y: 10, z: 0.5, vx: 0, vy: 0, vz: 0,
                   width: 0.6, height: 1.8, yaw: 0, pitch: 0,
                   onGround: true, creative: false };
    V.ensurePlayer(player);
    var peak = player.y;
    V.tickPlayerMovement(world, player,
                         { jump: true, jumpPressed: true }, dt);
    for (var j = 0; j < 120; j++) {
      V.tickPlayerMovement(world, player, {}, dt);
      if (player.y > peak) peak = player.y;
      if (player.onGround && j > 5) break;
    }
    check('jump clears one block', peak - 10 > 1.0,
          'peak=' + (peak - 10).toFixed(3));
    check('fall damage formula', V.fallDamage(10) > 0 &&
          V.fallDamage(3) === 0,
          'fallDamage(10)=' + V.fallDamage(10));
    // Projectile hits the ground and sticks.
    var arrow = V.createProjectile('arrow', 0.5, 14, 0.5, 6, 2, 0);
    var sawHit = false;
    for (var k = 0; k < 240 && !arrow.dead && !arrow.stuck; k++) {
      var evts = V.tickProjectile(world, arrow, dt, []);
      for (var m = 0; m < evts.length; m++) {
        if (evts[m].type === 'hitBlock') sawHit = true;
      }
    }
    check('projectile hits ground', sawHit && arrow.stuck,
          'stuck=' + arrow.stuck + ' y=' + arrow.y.toFixed(2));
    // Item merge.
    var rng = V.makeRng(42);
    var items = [
      V.createItemEntity({ id: stoneId, count: 10 },
                         0.5, 10.2, 0.5, rng, { vx: 0, vy: 0, vz: 0 }),
      V.createItemEntity({ id: stoneId, count: 15 },
                         0.7, 10.2, 0.5, rng, { vx: 0, vy: 0, vz: 0 })
    ];
    V.mergeItems(items);
    check('item stacks merge',
          items[0].stack.count === 25 && items[1].dead,
          'count=' + items[0].stack.count);
    // Look direction convention.
    var dir = V.lookDirection(0, 0, {});
    check('yaw 0 faces -Z',
          Math.abs(dir.z + 1) < 1e-9 && Math.abs(dir.x) < 1e-9,
          'dir=(' + dir.x.toFixed(2) + ',' + dir.y.toFixed(2) +
          ',' + dir.z.toFixed(2) + ')');
    // Slab shape + step-up.
    var slabWorld = {
      height: V.WORLD_H,
      getBlock: function (x, y, z) {
        if (y < 10) return stoneId;
        if (x === 2 && y === 10 && z === 0) return ID.slab;
        return 0;
      },
      getMeta: function () { return 0; }
    };
    var walker = { x: 0.5, y: 10, z: 0.5, vx: 4, vy: 0, vz: 0,
                   width: 0.6, height: 1.8, yaw: -Math.PI / 2,
                   pitch: 0, onGround: true };
    for (var s = 0; s < 90; s++) {
      walker.vx = 4;
      walker.vy += P.gravity * dt;
      V.moveEntity(slabWorld, walker, dt,
                   { stepHeight: P.stepHeight });
      if (walker.x > 2.2) break;
    }
    check('step-up onto slab', walker.x > 2.2 && walker.y >= 10.4,
          'x=' + walker.x.toFixed(2) + ' y=' + walker.y.toFixed(2));
    var ok = checks.every(function (c) { return c.pass; });
    return { ok: ok, checks: checks };
  };

  V.physicsVersion = '1.0.0';
})();
