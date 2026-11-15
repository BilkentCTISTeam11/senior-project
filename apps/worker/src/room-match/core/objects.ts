import { capturedPermissions, detectorAxisMask, wallsOf, type DetectedHint } from '@keyif/scene-engine';
import { effectiveAnchor, matchCategoryForCaptureKey, toCaptureKey, type AnchorType, type CapturedObject, type CaptureQuality, type RoomDocument } from '@keyif/scene-schema';
import type { Dims } from './group.js';
import type { AxisMask } from './score.js';

/**
 * The room's captured objects as the matcher sees them (port of tools/m9-match/m9_match/trial/objects.py, plus the plausibility rules R1 to R4
 * of spec 3.5). Pure functions of the validated room document; nothing is read from or written to anywhere else.
 */

/** Wall-type things: width and depth are not interchangeable and they hang on a wall. */
export const WALL_PREFIXES = ['decor.mirror', 'decor.wall_art', 'appliances.range_hood', 'climate.air_conditioner', 'textiles.curtain', 'kitchen.wall_cabinet', 'textiles.blind'] as const;
export const NON_REPLACEABLE_PREFIXES = ['structure.'] as const;
export const KITCHEN_APPLIANCES = ['appliances.refrigerator', 'appliances.oven', 'appliances.dishwasher', 'appliances.hob', 'appliances.range', 'appliances.microwave', 'appliances.freezer'] as const;
export const A_KITCHEN_CATEGORIES = ['kitchen.base_cabinet', 'kitchen.wall_cabinet', 'kitchen.tall_cabinet'] as const;
export const ADJACENT_GAP_M = 0.15;
const startsWithAny = (s: string, prefixes: readonly string[]) => prefixes.some((p) => s.startsWith(p));

/** Capture category (longest prefix wins) -> [catalogue slug, compatibility 0..1]. Anything else falls back to the capture-key slug table at 1.0 (and its children at 0.6). */
export const COMPAT: Readonly<Record<string, ReadonlyArray<readonly [string, number]>>> = {
  'seating.chair': [['sandalye', 1], ['misafir-sandalyesi', 1], ['calisma-koltugu', 0.5], ['tabure', 0.4]],
  'seating.armchair': [['koltuk', 1], ['berjer', 1], ['armut-koltuk', 0.9], ['puf', 0.3]],
  'seating.lounge_chair': [['berjer', 1], ['koltuk', 0.9], ['armut-koltuk', 0.8]],
  'seating.sofa': [['kanepe', 1], ['moduler-kanepe', 0.9], ['koltuk', 0.35]],
  'seating.corner_sofa': [['moduler-kanepe', 1], ['kanepe', 0.9]],
  'tables.coffee': [['sehpa', 1], ['yan-sehpa', 0.8], ['puf', 0.3]],
  'tables.side': [['yan-sehpa', 1], ['sehpa', 0.9], ['komodin', 0.4]],
  'tables.dining': [['yemek-masasi', 1], ['calisma-masasi', 0.3]],
  'tables.console': [['konsol-dresuar', 1], ['sifonyer', 0.5], ['tv-unitesi', 0.5], ['dolap', 0.4]],
  tables: [['sehpa', 0.8], ['yan-sehpa', 0.8], ['yemek-masasi', 0.7], ['calisma-masasi', 0.4], ['puf', 0.3]],
  'decor.plant': [['bitki', 1]],
  'decor.mirror': [['ayna', 1]],
  'decor.wall_art': [['tablo', 1]],
  'lighting.chandelier': [['avize-sarkit', 1], ['plafonyer', 0.4]],
  'textiles.rug': [['hali', 1]],
  'textiles.curtain': [['perde', 1], ['stor', 0.5]],
  'storage.bookcase': [['kitaplik', 1], ['duvar-rafi', 0.5], ['dolap', 0.4]],
  'storage.tv_unit': [['tv-unitesi', 1], ['konsol-dresuar', 0.8], ['dolap', 0.4]],
  'storage.sideboard': [['konsol-dresuar', 1], ['dolap', 0.6], ['sifonyer', 0.5]],
  'storage.cabinet': [['dolap', 1], ['konsol-dresuar', 0.8], ['sifonyer', 0.8], ['tv-unitesi', 0.6], ['vitrin', 0.6], ['mutfak-dolabi', 0.6], ['kitaplik', 0.5], ['ayakkabilik-portmanto', 0.5], ['gardirop', 0.4]],
  'kitchen.wall_cabinet': [['mutfak-dolabi', 1], ['dolap', 0.4], ['duvar-rafi', 0.4]],
  'kitchen.tall_cabinet': [['mutfak-dolabi', 1], ['dolap', 0.5], ['gardirop', 0.4]],
  'kitchen.base_cabinet': [['mutfak-dolabi', 1], ['dolap', 0.5], ['konsol-dresuar', 0.4]],
  'lighting.wall_sconce': [['duvar-aplik', 1]],
  'lighting.spotlight': [['spot', 1], ['ray-spot', 0.5]],
};

/** {catalogue slug: compatibility} for a capture category. `childrenOf` is the catalogue's slug tree (parent slug -> child slugs). */
export function compatFor(category: string, childrenOf?: ReadonlyMap<string, readonly string[]>): Record<string, number> {
  const parts = category.split('.');
  while (parts.length) {
    const key = parts.join('.');
    const hit = Object.hasOwn(COMPAT, key) ? COMPAT[key] : undefined;
    if (hit) return Object.fromEntries(hit);
    parts.pop();
  }
  const slug = matchCategoryForCaptureKey(category);
  if (!slug) return {};
  const out: Record<string, number> = { [slug]: 1 };
  for (const ch of childrenOf?.get(slug) ?? []) out[ch] ??= 0.6;
  return out;
}

export interface MatchObject {
  id: string;
  category: string;
  source: string;
  w: number; h: number; d: number;
  colorHex: string | null;
  x: number; y: number; z: number;
  rotationY: number;
  replaceable: boolean;
  skipReason: string | null;
  wallType: boolean;
  /** `effectiveAnchor` of the scanned box (M9-7a S5: a ceiling box is front-less, so the matcher may swap its w/d). Absent = FLOOR. */
  anchor?: AnchorType;
  /** M9-7b: the detector hint of this object (absent for RoomPlan, manual and uncorrectable objects, and when none was computed). */
  hint?: DetectedHint;
  /** M9-7b: the measured axes (`[w, h, d]`) of a DETECTOR box; absent = all measured. */
  axisMask?: AxisMask;
}
export const dimsOf = (o: Pick<MatchObject, 'w' | 'h' | 'd'>): Dims => [o.w, o.h, o.d];

/**
 * The visible captured objects, sorted by (category, id). Hidden objects are skipped; structure and anything the editor cannot replace is kept
 * in the list as not replaceable (it still takes part in the plausibility rules). `capped` is the number of replaceable objects dropped over
 * `maxObjects` (the largest by volume stay).
 */
/**
 * M9-7b: the axes of a DETECTOR box that were measured. A detector box carries a default depth (a flat key, such as a rug, a default height), and an
 * axis the normaliser clamped to a table bound (hint reasons `CLAMPED_W/H/D`) is a bound, not a measurement. Until S2 stores the per-axis status, this is
 * the inference; `captureQuality.size` will replace it. Other sources have every axis.
 */
export function axisMaskFor(source: string | undefined, category: string, hint?: DetectedHint, userCorrected?: boolean, quality?: CaptureQuality): AxisMask | undefined {
  // A box the user corrected has the user's own size: nothing about it is a default or a clamp.
  if (userCorrected) return undefined;
  return detectorAxisMask(source, category, hint?.reasons ?? [], quality);
}

export function objectsFromRoom(room: Pick<RoomDocument, 'capturedObjects'>, maxObjects = 64, hints?: ReadonlyMap<string, DetectedHint>): { objects: MatchObject[]; capped: number } {
  const all: MatchObject[] = [];
  for (const o of room.capturedObjects) {
    if (!o.visible) continue;
    const category = toCaptureKey(o.category, undefined, o.rawCategory);
    const structure = startsWithAny(category, NON_REPLACEABLE_PREFIXES);
    const permitted = capturedPermissions(o as CapturedObject).replace;
    all.push({
      id: o.id, category, source: o.source ?? '', w: o.width, h: o.height, d: o.depth, colorHex: o.colorHex ?? null,
      x: o.position.x, y: o.position.y, z: o.position.z, rotationY: o.rotationY,
      replaceable: !structure && permitted,
      skipReason: structure ? 'structure (never replaced)' : permitted ? null : 'not replaceable in the editor',
      wallType: startsWithAny(category, WALL_PREFIXES),
      anchor: effectiveAnchor(o as CapturedObject),
      ...(hints?.get(o.id) ? { hint: hints.get(o.id)! } : {}),
      ...(axisMaskFor(o.source, category, hints?.get(o.id), o.userCorrected, o.captureQuality) ? { axisMask: axisMaskFor(o.source, category, hints?.get(o.id), o.userCorrected, o.captureQuality)! } : {}),
    });
  }
  // Only objects the matcher can replace count toward the cap: large structure boxes (walls, beams) would win a volume sort and push furniture out.
  // Structure stays as context for the rules, bounded by the same number.
  const volume = (o: MatchObject) => o.w * o.h * o.d;
  const largest = (xs: MatchObject[]) => [...xs].sort((a, b) => volume(b) - volume(a) || (a.id < b.id ? -1 : 1)).slice(0, maxObjects);
  const replaceable = all.filter((o) => o.replaceable);
  const context = all.filter((o) => !o.replaceable);
  const kept = [...(replaceable.length > maxObjects ? largest(replaceable) : replaceable), ...(context.length > maxObjects ? largest(context) : context)];
  const capped = replaceable.length - kept.filter((o) => o.replaceable).length;
  kept.sort((a, b) => (a.category < b.category ? -1 : a.category > b.category ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { objects: kept, capped };
}

// ---------------------------------------------------------------- footprints

type Pt = [number, number];
export function footprint(o: Pick<MatchObject, 'w' | 'd' | 'x' | 'z' | 'rotationY'>, grow = 0): Pt[] {
  const c = Math.cos(o.rotationY);
  const s = Math.sin(o.rotationY);
  const hw = o.w / 2 + grow;
  const hd = o.d / 2 + grow;
  return ([[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]] as const).map(([dx, dz]) => [o.x + dx * c + dz * s, o.z - dx * s + dz * c] as Pt);
}

function segDist(p: Pt, a: Pt, b: Pt): number {
  const vx = b[0] - a[0];
  const vz = b[1] - a[1];
  const l = vx * vx + vz * vz;
  const t = l === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vz) / l));
  return Math.hypot(p[0] - (a[0] + t * vx), p[1] - (a[1] + t * vz));
}

function inside(p: Pt, poly: readonly Pt[]): boolean {
  let res = false;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i]!;
    const [x2, z2] = poly[(i + 1) % poly.length]!;
    if (z1 > p[1] !== z2 > p[1] && p[0] < ((x2 - x1) * (p[1] - z1)) / (z2 - z1) + x1) res = !res;
  }
  return res;
}

/** Metres between the two floor footprints (0 when they touch or overlap). */
export function footprintGap(a: MatchObject, b: MatchObject): number {
  const pa = footprint(a);
  const pb = footprint(b);
  if (pa.some((p) => inside(p, pb)) || pb.some((p) => inside(p, pa))) return 0;
  let best = Infinity;
  for (const [poly, other] of [[pa, pb], [pb, pa]] as const) for (const p of poly) for (let i = 0; i < 4; i++) best = Math.min(best, segDist(p, other[i]!, other[(i + 1) % 4]!));
  return best;
}

// ---------------------------------------------------------------- A-candidates (kitchen)

/** {object id: reason}: kitchen base/wall/tall cabinets, and storage boxes adjacent to a kitchen appliance. A planner flag: nothing is built from it. */
export function kitchenCandidates(objects: readonly MatchObject[], gap = ADJACENT_GAP_M): Map<string, { reason: string; adjacentTo: string[] }> {
  const out = new Map<string, { reason: string; adjacentTo: string[] }>();
  const appliances = objects.filter((o) => startsWithAny(o.category, KITCHEN_APPLIANCES));
  for (const o of objects) {
    if (!o.replaceable) continue;
    if (startsWithAny(o.category, A_KITCHEN_CATEGORIES)) out.set(o.id, { reason: `kitchen cabinet (${o.category})`, adjacentTo: [] });
    else if (o.category.startsWith('storage.cabinet')) {
      const near = appliances.filter((a) => footprintGap(o, a) <= gap).map((a) => a.id);
      if (near.length) out.set(o.id, { reason: 'storage box adjacent to a kitchen appliance', adjacentTo: near });
    }
  }
  return out;
}

// ---------------------------------------------------------------- plausibility rules (spec 3.5 L1b): they only demote, never delete

export const HOB_RADIUS_M = 1.5;
export const HOB_GAP_Y = [0.5, 1.2] as const;
export const AC_NEAR_M = 0.8;
/** C4 L8 (`hoodNoCooktop`) distance: one evidence term of R1, not the rule. */
export const NO_COOKTOP_M = 1.2;
export const COOKING = ['appliances.hob', 'appliances.oven', 'appliances.range'] as const;

export interface R1Evidence { term: string; value: number }
export interface Conflict {
  rule: 'R1' | 'R2';
  /** R1: `decided` when the evidence clearly favours one side (`chosen`), else `question` (the user is asked, nothing is preselected). R2 is always a question with a default. */
  decision: 'decided' | 'question';
  chosen: string | null;
  /** The preselected answer of a question: R2 only. R1 never has one ("never a silent default"). */
  default: string | null;
  alternatives: string[];
  members: string[];
  /** R1: the evidence terms and their sum (positive favours the air conditioner, negative the hood). */
  evidence?: R1Evidence[];
  score?: number;
}

/**
 * R1 evidence weights and the margin (tuned in P1d, the calibration session): every term is positive when it favours "this box is the wall air
 * conditioner" and negative when it favours a range hood; the box is decided only when the SUM is beyond the margin, else the user is asked.
 * Not available in the room document, so not terms (yet): the detector's confidence for the box (needs the `detectionSummary` DTO of phase 3).
 */
export const R1_DECIDE_MARGIN = 3.0;
export const R1_WEIGHTS = {
  /** No cooking appliance within 1.2 m (C4 L8) / one within 1.2 m that is not under the box. */
  noCooktop: 1.0,
  /** Box centre above 2.1 m / below 1.9 m. */
  heightHigh: 0.5,
  /** The top of the box within 0.3 m of the ceiling. */
  nearCeiling: 0.5,
  /** Shallow (depth <= 0.3 m, a wall unit) / deep (>= 0.35 m, a canopy). */
  depth: 0.5,
  /** A separate air conditioner object within 0.8 m. */
  acObject: 1.0,
  /** Wall cabinets flanking the box on its wall: 0.5 for one, 1.5 for two or more (a hood sits between them). */
  cabinetsOne: 0.5,
  cabinetsFlanking: 1.5,
  /** Photo: (|best AC cosine - best hood cosine| - deadBand) / photoScale with the sign of the difference, clamped to +-photoMax. */
  photoScale: 0.05,
  photoDeadBand: 0.02,
  photoMax: 1.5,
  /** Height, ceiling distance and depth describe one fact (a high shallow box on a wall): together they count at most this much, either sign. */
  geometryCap: 1.0,
} as const;

/**
 * Vertical convention of the room document: `position.y` is the BOTTOM of the box (position is the box centre in x and z, `normalizeCapture`:
 * `y = centre.y - height / 2 - floorY`), so a box spans `y .. y + height`. Every vertical test below uses that.
 *
 * R1 (a range-hood box): a hob, oven or range within 1.5 m horizontally and 0.5 to 1.2 m below its bottom edge makes it a hood, no card. Otherwise
 * the matcher weighs evidence (`R1_WEIGHTS`): cooktop distance, height and ceiling distance, depth, a separate AC object, wall cabinets beside it, and
 * (PHOTO, when crops exist) how much the crop looks like air conditioners rather than hoods in the catalogue. Beyond `R1_DECIDE_MARGIN` it is decided;
 * otherwise a "Hangisi?" question with NO preselected answer.
 * R2 (room-only part): a ceiling fan and a chandelier whose centres are within 0.4 m or whose footprints overlap by IoU >= 0.5 are one object read twice.
 */
export function plausibilityRules(objects: readonly MatchObject[], ctx: { ceilingHeight?: number; photoAcMinusHood?: ReadonlyMap<string, number> } = {}): Conflict[] {
  const out: Conflict[] = [];
  // `appliances.range` is a prefix of `appliances.range_hood`: match whole keys (or their children), never the hood itself.
  const cooking = objects.filter((o) => COOKING.some((p) => o.category === p || o.category.startsWith(`${p}.`)));
  const acs = objects.filter((o) => o.category.startsWith('climate.air_conditioner'));
  const cabinets = objects.filter((o) => o.category.startsWith('kitchen.wall_cabinet'));
  const horizontal = (a: MatchObject, b: MatchObject) => Math.hypot(a.x - b.x, a.z - b.z);
  for (const hood of objects.filter((o) => o.category.startsWith('appliances.range_hood'))) {
    const supported = cooking.some((c) => {
      const gap = hood.y - (c.y + c.h);
      return horizontal(c, hood) <= HOB_RADIUS_M && gap >= HOB_GAP_Y[0] && gap <= HOB_GAP_Y[1];
    });
    if (supported) continue;
    const W = R1_WEIGHTS;
    const centreY = hood.y + hood.h / 2;
    const ac = acs.find((a) => Math.hypot(a.x - hood.x, a.y + a.h / 2 - centreY, a.z - hood.z) <= AC_NEAR_M);
    const evidence: R1Evidence[] = [];
    const add = (term: string, value: number) => { if (value !== 0) evidence.push({ term, value }); };
    add('cooktop', cooking.some((c) => horizontal(c, hood) <= NO_COOKTOP_M) ? -W.noCooktop : W.noCooktop);
    const geometry = [
      ['height', centreY > 2.1 ? W.heightHigh : centreY <= 1.9 ? -W.heightHigh : 0],
      ['ceiling', ctx.ceilingHeight !== undefined && ctx.ceilingHeight - (hood.y + hood.h) <= 0.3 ? W.nearCeiling : 0],
      ['depth', hood.d <= 0.3 ? W.depth : hood.d >= 0.35 ? -W.depth : 0],
    ] as const;
    const geometrySum = geometry.reduce((a, [, v]) => a + v, 0);
    // The three are correlated: past the cap they are scaled down together (each keeps its sign and its share).
    const shrink = Math.abs(geometrySum) > W.geometryCap ? W.geometryCap / Math.abs(geometrySum) : 1;
    for (const [term, v] of geometry) add(term, Math.round(v * shrink * 10000) / 10000);
    if (ac) add('acObject', W.acObject);
    // Wall cabinets beside the box, left and right along its wall (its width axis is (cos r, -sin r)), overlapping it vertically.
    const t = [Math.cos(hood.rotationY), -Math.sin(hood.rotationY)] as const;
    const sides = new Set<number>();
    for (const c of cabinets) {
      const dx = c.x - hood.x;
      const dz = c.z - hood.z;
      const along = dx * t[0] + dz * t[1];
      const across = Math.abs(dx * -t[1] + dz * t[0]);
      const edgeGap = Math.abs(along) - (hood.w + c.w) / 2;
      // beside it (not overlapping it), on the same wall line (its yaw within 0.3 rad of the hood's, either facing), overlapping it vertically
      const yaw = Math.abs(Math.atan2(Math.sin(c.rotationY - hood.rotationY), Math.cos(c.rotationY - hood.rotationY)));
      const sameWall = yaw <= 0.3 || Math.abs(yaw - Math.PI) <= 0.3;
      if (sameWall && across <= 0.5 && edgeGap >= -0.1 && edgeGap <= 0.3 && c.y < hood.y + hood.h && c.y + c.h > hood.y) sides.add(Math.sign(along) || 1);
    }
    if (sides.size >= 2) add('cabinets', -W.cabinetsFlanking);
    else if (sides.size === 1) add('cabinets', -W.cabinetsOne);
    const photo = ctx.photoAcMinusHood?.get(hood.id);
    if (photo !== undefined) add('photo', Math.sign(photo) * Math.min(W.photoMax, Math.max(0, Math.abs(photo) - W.photoDeadBand) / W.photoScale));
    const score = Math.round(evidence.reduce((s, e) => s + e.value, 0) * 1000) / 1000;
    const decided = Math.abs(score) >= R1_DECIDE_MARGIN;
    out.push({
      rule: 'R1', decision: decided ? 'decided' : 'question', chosen: decided ? (score > 0 ? 'climate.air_conditioner' : 'appliances.range_hood') : null, default: null,
      alternatives: ['appliances.range_hood', 'climate.air_conditioner', 'none'], members: [hood.id, ...(ac ? [ac.id] : [])], evidence, score,
    });
  }
  const fans = objects.filter((o) => o.category.startsWith('climate.ceiling_fan'));
  for (const fan of fans) {
    for (const ch of objects.filter((o) => o.category.startsWith('lighting.chandelier'))) {
      if (Math.hypot(fan.x - ch.x, fan.z - ch.z) <= 0.4 || iou(fan, ch) >= 0.5) {
        out.push({ rule: 'R2', decision: 'question', chosen: null, default: 'lighting.chandelier', alternatives: ['lighting.chandelier', 'climate.ceiling_fan', 'none'], members: [ch.id, fan.id] });
      }
    }
  }
  return out;
}

/** Axis-aligned overlap of the two footprints' bounding squares (the detector's `detectorFootprint` is a square too). */
function iou(a: MatchObject, b: MatchObject): number {
  const ra = Math.max(a.w, a.d) / 2;
  const rb = Math.max(b.w, b.d) / 2;
  const ox = Math.max(0, Math.min(a.x + ra, b.x + rb) - Math.max(a.x - ra, b.x - rb));
  const oz = Math.max(0, Math.min(a.z + ra, b.z + rb) - Math.max(a.z - ra, b.z - rb));
  const i = ox * oz;
  const u = 4 * ra * ra + 4 * rb * rb - i;
  return u > 0 ? i / u : 0;
}

/** R3: a curtain box over an interior door (door narrower than 1.2 m, at least half of the box width over it) is a detector false positive. */
export const CURTAIN_DOOR_MAX_WIDTH = 1.2;
export const CURTAIN_DOOR_OVERLAP = 0.5;
const CURTAIN_WALL_REACH_M = 0.6;

export function curtainOverDoor(room: Pick<RoomDocument, 'floorPolygon' | 'openings'>, o: MatchObject, span = Math.max(o.w, o.d)): boolean {
  const walls = wallsOf(room.floorPolygon);
  let best: { wall: (typeof walls)[number]; dist: number } | undefined;
  for (const w of walls) {
    const dist = segDist([o.x, o.z], w.start, w.end);
    if (!best || dist < best.dist) best = { wall: w, dist };
  }
  if (!best || best.dist > CURTAIN_WALL_REACH_M) return false;
  const { wall } = best;
  const along = (o.x - wall.start[0]) * wall.dir[0] + (o.z - wall.start[1]) * wall.dir[1];
  const from = along - span / 2;
  const to = along + span / 2;
  return room.openings.some((op) => {
    if (op.type !== 'DOOR' || op.wallIndex !== wall.index || op.width >= CURTAIN_DOOR_MAX_WIDTH) return false;
    return Math.min(to, op.offset + op.width) - Math.max(from, op.offset) >= CURTAIN_DOOR_OVERLAP * span - 1e-9;
  });
}

/** R4: a detector object fully inside (grown by 0.05 m) the box of a RoomPlan object of another category is demoted (the A1c test). */
export const NESTED_GROW_M = 0.05;
export function nestedInRoomPlanBox(o: MatchObject, others: readonly MatchObject[]): string | null {
  if (o.source !== 'DETECTOR') return null;
  for (const host of others) {
    if (host.id === o.id || host.source !== 'ROOMPLAN' || host.category === o.category) continue;
    const poly = footprint(host, NESTED_GROW_M);
    if (!footprint(o).every((p) => inside(p, poly))) continue;
    if (o.y >= host.y - NESTED_GROW_M && o.y + o.h <= host.y + host.h + NESTED_GROW_M) return host.id; // y is the bottom of a box
  }
  return null;
}
